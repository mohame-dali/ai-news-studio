import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import {
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import {
  fetchWithValidatedRedirects,
  type DnsLookupFn,
} from '../safeFetch.ts';
import { isLoopbackUrl } from '../../src/lib/scriptEngine/frenchStyleRulesLinter.ts';

export const WIKIPEDIA_FR_ALLOWED_HOSTS = ['fr.wikipedia.org'] as const;
export const WIKIPEDIA_USER_AGENT =
  'AINewsStudio/2.0 (French Editorial Background Enricher)';
const WIKIPEDIA_CACHE_TTL_MS = 10 * 60 * 1000;
const WIKIPEDIA_MAX_CACHE_ENTRIES = 200;
const WIKIPEDIA_TIMEOUT_MS = 2500;
const MAX_EXTERNAL_RESPONSE_BYTES = 512 * 1024;
const LANGUAGETOOL_TIMEOUT_MS = 1200;
const MAX_LANGUAGETOOL_TEXT_CHARS = 20_000;
const MAX_LANGUAGETOOL_REQUEST_BYTES = 64 * 1024;

export interface ServerWikipediaBackgroundResult {
  title: string;
  extract: string;
  pageUrl: string;
  sourceType: 'background_context';
  retrievedAt: string;
}

export interface ServerStyleLintIssue {
  ruleId: string;
  message: string;
  severity: 'error' | 'warning' | 'info';
  snippet?: string;
}

export interface ScriptContextHandlerDeps {
  wikipediaEnabled?: boolean;
  languageToolUrl?: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  now?: () => number;
}

const wikipediaCache = new Map<
  string,
  { result: ServerWikipediaBackgroundResult; expiresAt: number }
>();

export function resetScriptContextCachesForTesting(): void {
  wikipediaCache.clear();
}

function isServerFlagEnabled(raw: string | undefined): boolean {
  if (!raw) return false;
  const norm = raw.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on';
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string | null> {
  const contentLength = res.headers?.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  if (!res.body) {
    const text = await res.text();
    return Buffer.byteLength(text, 'utf8') <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let result = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

function pruneWikipediaCache(nowMs: number): void {
  for (const [key, entry] of wikipediaCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      wikipediaCache.delete(key);
    }
  }
  if (wikipediaCache.size >= WIKIPEDIA_MAX_CACHE_ENTRIES) {
    const oldestKey = wikipediaCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      wikipediaCache.delete(oldestKey);
    }
  }
}

async function handleWikipediaContext(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps?: ScriptContextHandlerDeps
): Promise<void> {
  if (req.method !== 'GET') {
    sendJsonError(res, 405, 'Méthode non autorisée.');
    return;
  }

  const enabled =
    typeof deps?.wikipediaEnabled === 'boolean'
      ? deps.wikipediaEnabled
      : isServerFlagEnabled(process.env.SCRIPT_CONTEXT_WIKIPEDIA_ENABLED);

  if (!enabled) {
    sendJson(res, 200, {
      ok: true,
      enabled: false,
      sourceType: 'background_context',
      result: null,
    });
    return;
  }

  const rawQuery = url.searchParams.get('q') || '';
  const query = rawQuery.trim();
  if (query.length < 3 || query.length > 120 || /[\r\n\0]/.test(query)) {
    sendJsonError(res, 400, 'Paramètre q invalide (3 à 120 caractères requis).');
    return;
  }

  const nowMs = deps?.now ? deps.now() : Date.now();
  const cacheKey = query.toLowerCase();
  const cached = wikipediaCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    sendJson(res, 200, {
      ok: true,
      enabled: true,
      cached: true,
      sourceType: 'background_context',
      result: cached.result,
    });
    return;
  }

  const encoded = encodeURIComponent(query.replace(/\s+/g, '_'));
  const targetUrl = `https://fr.wikipedia.org/api/rest_v1/page/summary/${encoded}`;

  try {
    const safeRes = await fetchWithValidatedRedirects(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': WIKIPEDIA_USER_AGENT,
      },
      allowedHosts: [...WIKIPEDIA_FR_ALLOWED_HOSTS],
      maxRedirects: 3,
      timeoutMs: WIKIPEDIA_TIMEOUT_MS,
      maxBytes: MAX_EXTERNAL_RESPONSE_BYTES,
      fetchImpl: deps?.fetchImpl,
      lookupImpl: deps?.dnsLookup,
    });

    if (!safeRes.ok || safeRes.body.byteLength > MAX_EXTERNAL_RESPONSE_BYTES) {
      sendJson(res, 200, {
        ok: true,
        enabled: true,
        cached: false,
        sourceType: 'background_context',
        result: null,
      });
      return;
    }

    const data = safeRes.json<{
      title?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    }>();

    if (!data.extract || data.extract.trim().length < 30) {
      sendJson(res, 200, {
        ok: true,
        enabled: true,
        cached: false,
        sourceType: 'background_context',
        result: null,
      });
      return;
    }

    const pageUrlCandidate = data.content_urls?.desktop?.page;
    const safePageUrl =
      typeof pageUrlCandidate === 'string' && pageUrlCandidate.startsWith('https://fr.wikipedia.org/')
        ? pageUrlCandidate
        : `https://fr.wikipedia.org/wiki/${encoded}`;

    const result: ServerWikipediaBackgroundResult = {
      title: String(data.title || query).trim(),
      extract: data.extract.trim(),
      pageUrl: safePageUrl,
      sourceType: 'background_context',
      retrievedAt: new Date(nowMs).toISOString(),
    };

    pruneWikipediaCache(nowMs);
    wikipediaCache.set(cacheKey, { result, expiresAt: nowMs + WIKIPEDIA_CACHE_TTL_MS });

    sendJson(res, 200, {
      ok: true,
      enabled: true,
      cached: false,
      sourceType: 'background_context',
      result,
    });
  } catch {
    // Fail-open on network error, timeout, SSRF rejection, or oversized payload
    sendJson(res, 200, {
      ok: true,
      enabled: true,
      cached: false,
      sourceType: 'background_context',
      result: null,
    });
  }
}

async function handleLanguageToolCheck(
  req: IncomingMessage,
  res: ServerResponse,
  deps?: ScriptContextHandlerDeps
): Promise<void> {
  if (req.method !== 'POST') {
    sendJsonError(res, 405, 'Méthode non autorisée.');
    return;
  }

  const configuredUrl =
    typeof deps?.languageToolUrl === 'string'
      ? deps.languageToolUrl.trim()
      : (process.env.LANGUAGETOOL_URL || '').trim();

  if (!configuredUrl) {
    sendJson(res, 200, {
      ok: true,
      enabled: false,
      issues: [],
    });
    return;
  }

  if (!isLoopbackUrl(configuredUrl)) {
    sendJson(res, 200, {
      ok: true,
      enabled: false,
      issues: [],
      rejectedNonLoopback: true,
    });
    return;
  }

  let text = '';
  try {
    const body = await readBoundedJsonBody<{ text?: unknown }>(req, MAX_LANGUAGETOOL_REQUEST_BYTES);
    text = typeof body?.text === 'string' ? body.text.trim() : '';
  } catch {
    sendJsonError(res, 400, 'Corps JSON invalide ou trop volumineux.');
    return;
  }

  if (!text || text.length > MAX_LANGUAGETOOL_TEXT_CHARS) {
    sendJson(res, 200, {
      ok: true,
      enabled: true,
      issues: [],
    });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LANGUAGETOOL_TIMEOUT_MS);
  const fetchFn = deps?.fetchImpl || globalThis.fetch;

  try {
    const formBody = new URLSearchParams({
      text,
      language: 'fr',
    });
    const upstream = await fetchFn(configuredUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody,
      redirect: 'manual',
      signal: controller.signal,
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      sendJson(res, 200, { ok: true, enabled: true, issues: [] });
      return;
    }
    if (!upstream.ok) {
      sendJson(res, 200, { ok: true, enabled: true, issues: [] });
      return;
    }

    const rawBody = await readBoundedText(upstream, MAX_EXTERNAL_RESPONSE_BYTES);
    if (!rawBody) {
      sendJson(res, 200, { ok: true, enabled: true, issues: [] });
      return;
    }

    const data = JSON.parse(rawBody) as {
      matches?: Array<{ message?: string; rule?: { id?: string } }>;
    };
    const issues: ServerStyleLintIssue[] = Array.isArray(data.matches)
      ? data.matches
          .filter((m) => typeof m?.message === 'string' && m.message.trim().length > 0)
          .slice(0, 50)
          .map((m) => ({
            ruleId: m.rule?.id || 'languagetool-rule',
            message: String(m.message),
            severity: 'warning',
          }))
      : [];

    sendJson(res, 200, { ok: true, enabled: true, issues });
  } catch {
    // Fail-open when local LanguageTool is offline or times out
    sendJson(res, 200, { ok: true, enabled: true, issues: [] });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleScriptContextRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps?: ScriptContextHandlerDeps
): Promise<boolean> {
  if (!req.url) return false;
  const url = new URL(req.url, 'http://127.0.0.1:3000');

  if (url.pathname !== '/api/context/wikipedia' && url.pathname !== '/api/context/languagetool') {
    return false;
  }

  if (!requireStudioAccessAuth(req, res)) return true;

  const limit = getConfiguredHourlyQuota('SCRIPT_CONTEXT_HOURLY_QUOTA', 120);
  if (!enforcePerIpRateLimit(req, res, 'script-context', limit)) return true;

  if (url.pathname === '/api/context/wikipedia') {
    await handleWikipediaContext(req, res, url, deps);
    return true;
  }

  await handleLanguageToolCheck(req, res, deps);
  return true;
}
