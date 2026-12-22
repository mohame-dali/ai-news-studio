import { JSDOM } from 'jsdom';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { loadEnvFiles } from '../env.ts';
import {
  SafeFetchError,
  type DnsLookupFn,
  type SafeFetchResponse,
  fetchWithValidatedRedirects,
} from '../safeFetch.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import type { FreeNewsQuotaStatus } from '../../src/types/index.ts';

export const FREENEWSAPI_BASE_URL = 'https://api.freenewsapi.io/v1';
export const FREENEWSAPI_ALLOWED_HOST = 'api.freenewsapi.io';
export const FREENEWSAPI_DEFAULT_MAX_DAILY = 4500;
export const FREENEWSAPI_MIN_REQUEST_SPACING_MS = 550;
export const FREENEWSAPI_SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
export const FREENEWSAPI_DETAILS_CACHE_TTL_MS = 30 * 60 * 1000;
export const FREENEWSAPI_MAX_BATCH_DETAILS = 10;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMOVED_SEARCH_PARAMS = ['q', 'in_subtitle', 'in_body'] as const;

export interface FreeNewsSearchParams {
  published_after?: string;
  published_before?: string;
  language?: string;
  country?: string;
  topic?: string;
  publisher_uuid?: string;
  author_uuid?: string;
  in_title?: string;
  order_by?: 'recent' | 'archive';
  offset?: number;
  cursor?: string;
}

export interface SanitizedInTitleResult {
  query: string;
  tokens: string[];
  droppedSingleCharCount: number;
  truncated: boolean;
}

export interface FreeNewsApiListItem {
  uuid: string;
  title: string;
  published_at: string;
  publisher: string | null;
}

export interface FreeNewsApiListMeta {
  page_size: number;
  returned: number;
  has_more: boolean;
  order_by: 'recent' | 'archive';
  filters?: Record<string, unknown>;
  offset?: number | null;
  next_offset?: number | null;
  next_cursor?: string | null;
  warning?: string | null;
}

export interface FreeNewsApiDetails {
  uuid: string;
  title: string;
  thumbnail: string | null;
  publisher: string | null;
  authors: string[];
  topics: string[];
  countries: string[];
  languages: string[];
  published_at: string;
  original_url: string | null;
  incipit: string | null;
  body: string | null;
}

export interface StructuredNewsDossierCandidate {
  uuid: string;
  id: string;
  title: string;
  publisher: string;
  canonicalPublisher: string;
  originalUrl: string | null;
  link: string;
  publishedAt: string;
  authors: string[];
  topics: string[];
  countries: string[];
  languages: string[];
  incipit: string;
  cleanBody: string;
  wordCount: number;
  wrappedUntrustedPromptText: string;
  sourceProvider: 'freenewsapi';
  extractionMethod: 'freenewsapi';
  accessStatus: 'api_fulltext' | 'partial_rss';
  licenseValidated: false;
  image: undefined;
  sourceThumbnailStripped: boolean;
}

export interface FreeNewsHandlerDeps {
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

interface QuotaState {
  dayKey: string;
  dailyUsed: number;
  dailyLimitFromHeader: number | null;
  dailyRemainingFromHeader: number | null;
  dailyResetAt: string | null;
  monthlyLimit: number | null;
  monthlyRemaining: number | null;
  monthlyResetAt: string | null;
  warning: string | null;
  updatedAt: string | null;
  cooldownUntilMs: number;
}

interface CacheEntry<T> {
  timestamp: number;
  value: T;
}

const searchCache = new Map<string, CacheEntry<Record<string, unknown>>>();
const detailsCache = new Map<string, CacheEntry<StructuredNewsDossierCandidate>>();

let requestQueue: Promise<unknown> = Promise.resolve();
let lastUpstreamRequestMs = 0;

function currentUtcDayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

let quotaState: QuotaState = {
  dayKey: currentUtcDayKey(),
  dailyUsed: 0,
  dailyLimitFromHeader: null,
  dailyRemainingFromHeader: null,
  dailyResetAt: null,
  monthlyLimit: null,
  monthlyRemaining: null,
  monthlyResetAt: null,
  warning: null,
  updatedAt: null,
  cooldownUntilMs: 0,
};

function rollDailyQuotaIfNeeded(nowMs = Date.now()): void {
  const today = currentUtcDayKey(nowMs);
  if (quotaState.dayKey !== today) {
    quotaState = {
      ...quotaState,
      dayKey: today,
      dailyUsed: 0,
      dailyRemainingFromHeader: quotaState.dailyLimitFromHeader,
      dailyResetAt: null,
      cooldownUntilMs: 0,
    };
  }
}

export function resetFreeNewsApiStateForTests(): void {
  searchCache.clear();
  detailsCache.clear();
  requestQueue = Promise.resolve();
  lastUpstreamRequestMs = 0;
  quotaState = {
    dayKey: currentUtcDayKey(),
    dailyUsed: 0,
    dailyLimitFromHeader: null,
    dailyRemainingFromHeader: null,
    dailyResetAt: null,
    monthlyLimit: null,
    monthlyRemaining: null,
    monthlyResetAt: null,
    warning: null,
    updatedAt: null,
    cooldownUntilMs: 0,
  };
}

export function resolveFreeNewsApiConfig(): {
  apiKey: string;
  maxDailyRequests: number;
  configured: boolean;
} {
  loadEnvFiles();
  const apiKey = (process.env.FREENEWSAPI_KEY || '').trim();
  const rawMaxDaily = Number(process.env.FREENEWSAPI_MAX_DAILY_REQUESTS);
  const maxDailyRequests =
    Number.isFinite(rawMaxDaily) && rawMaxDaily >= 1
      ? Math.floor(rawMaxDaily)
      : FREENEWSAPI_DEFAULT_MAX_DAILY;
  return {
    apiKey,
    maxDailyRequests,
    configured: apiKey.length > 0,
  };
}

export function redactFreeNewsSecret(message: string, apiKey?: string): string {
  let out = String(message || '');
  const configuredKey = (apiKey ?? process.env.FREENEWSAPI_KEY ?? '').trim();
  if (configuredKey) {
    out = out.split(configuredKey).join('***');
  }
  out = out.replace(/(x-api-key\s*[:=]\s*)[^\s,;'"&]+/gi, '$1***');
  return out;
}

export function validateArticleUuid(rawUuid: unknown): string | null {
  if (typeof rawUuid !== 'string') return null;
  const trimmed = rawUuid.trim();
  if (!UUID_REGEX.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export function sanitizeInTitleQuery(raw?: string | null): SanitizedInTitleResult {
  if (!raw || typeof raw !== 'string') {
    return { query: '', tokens: [], droppedSingleCharCount: 0, truncated: false };
  }
  const normalized = raw
    .replace(/[\u200B-\u200D\uFEFF\u0000-\u001F\u007F]/g, ' ')
    .replace(/["'<>]/g, ' ')
    .trim();
  if (!normalized) {
    return { query: '', tokens: [], droppedSingleCharCount: 0, truncated: false };
  }
  const rawTokens = normalized.split(/\s+/).filter(Boolean);
  let droppedSingleCharCount = 0;
  const validTokens: string[] = [];
  for (const token of rawTokens) {
    if (token.length < 2) {
      droppedSingleCharCount += 1;
      continue;
    }
    validTokens.push(token);
  }
  const truncated = validTokens.length > 5;
  const capped = validTokens.slice(0, 5);
  return {
    query: capped.join(' '),
    tokens: capped,
    droppedSingleCharCount,
    truncated,
  };
}

export function buildFreeNewsSearchUrl(params: FreeNewsSearchParams & Record<string, unknown>): URL {
  const endpoint = new URL(`${FREENEWSAPI_BASE_URL}/news`);

  if (typeof params.published_after === 'string' && params.published_after.trim()) {
    endpoint.searchParams.set('published_after', params.published_after.trim());
  }
  if (typeof params.published_before === 'string' && params.published_before.trim()) {
    endpoint.searchParams.set('published_before', params.published_before.trim());
  }
  if (typeof params.language === 'string' && params.language.trim()) {
    endpoint.searchParams.set('language', params.language.trim().toLowerCase());
  }
  if (typeof params.country === 'string' && params.country.trim()) {
    endpoint.searchParams.set('country', params.country.trim().toLowerCase());
  }
  if (typeof params.topic === 'string' && params.topic.trim()) {
    endpoint.searchParams.set('topic', params.topic.trim().toLowerCase());
  }
  if (typeof params.publisher_uuid === 'string') {
    const validPub = validateArticleUuid(params.publisher_uuid);
    if (validPub) {
      endpoint.searchParams.set('publisher_uuid', validPub);
    }
  }
  if (typeof params.author_uuid === 'string') {
    const validAuthor = validateArticleUuid(params.author_uuid);
    if (validAuthor) {
      endpoint.searchParams.set('author_uuid', validAuthor);
    }
  }
  if (typeof params.in_title === 'string' && params.in_title.trim()) {
    const sanitized = sanitizeInTitleQuery(params.in_title);
    if (sanitized.query) {
      endpoint.searchParams.set('in_title', sanitized.query);
    }
  }
  if (params.order_by === 'recent' || params.order_by === 'archive') {
    endpoint.searchParams.set('order_by', params.order_by);
  }

  // OpenAPI 3.0.3: offset and cursor are strictly mutually exclusive.
  const cursor = typeof params.cursor === 'string' ? params.cursor.trim() : '';
  if (cursor) {
    endpoint.searchParams.set('cursor', cursor);
  } else if (typeof params.offset === 'number' && Number.isFinite(params.offset) && params.offset >= 0) {
    const clampedOffset = Math.min(10_000, Math.floor(params.offset));
    endpoint.searchParams.set('offset', String(clampedOffset));
  }

  // Explicitly strip deprecated/removed OpenAPI v1 parameters if present.
  for (const deprecatedKey of REMOVED_SEARCH_PARAMS) {
    endpoint.searchParams.delete(deprecatedKey);
  }

  return endpoint;
}

export function buildFreeNewsDetailsUrl(rawUuid: string): URL {
  const validUuid = validateArticleUuid(rawUuid);
  if (!validUuid) {
    throw new SafeFetchError('Identifiant UUID d’article invalide.', 400, 'INVALID_ARTICLE_UUID');
  }
  const endpoint = new URL(`${FREENEWSAPI_BASE_URL}/details`);
  endpoint.searchParams.set('uuid', validUuid);
  return endpoint;
}

export function sanitizeArticleHtmlToText(rawHtmlOrText?: string | null): string {
  if (!rawHtmlOrText || typeof rawHtmlOrText !== 'string') return '';

  let cleanedSource = rawHtmlOrText
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  if (/<[a-z!/][^>]*>/i.test(cleanedSource)) {
    const dom = new JSDOM(cleanedSource);
    const doc = dom.window.document;
    for (const el of Array.from(
      doc.querySelectorAll(
        'script, style, noscript, template, iframe, svg, object, embed, canvas, audio, video, [hidden], [aria-hidden="true"]'
      )
    )) {
      el.remove();
    }

    for (const el of Array.from(doc.querySelectorAll('[style]'))) {
      const style = (el.getAttribute('style') || '').toLowerCase();
      if (
        /display\s*:\s*none/.test(style) ||
        /visibility\s*:\s*hidden/.test(style) ||
        /opacity\s*:\s*0(?:\.0+)?(?:\s*;|$)/.test(style) ||
        /font-size\s*:\s*0(?:px|em|rem|%)?(?:\s*;|$)/.test(style)
      ) {
        el.remove();
      }
    }

    for (const el of Array.from(
      doc.querySelectorAll('p, div, br, li, h1, h2, h3, h4, h5, h6, blockquote')
    )) {
      el.after(doc.createTextNode('\n'));
    }
    cleanedSource = doc.documentElement?.textContent || doc.body?.textContent || '';
  }

  return cleanedSource
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const PR_HYPE_PATTERNS: RegExp[] = [
  /\b(?:révolutionnaire|révolutionnaires|incroyable|incroyables|miraculeux|miraculeuse|extraordinaire|extraordinaires|spectaculaire|spectaculaires|disruptif|disruptive|disruptifs|époustouflant|époustouflante|sans\s+précédent)\b/gi,
  /\b(?:game-changing|groundbreaking|world-leading|mind-blowing|unprecedented|blockbuster|miraculous|jaw-dropping|earth-shattering)\b/gi,
];

export function stripPrHype(text: string): string {
  if (!text) return '';
  let result = text;
  for (const pattern of PR_HYPE_PATTERNS) {
    result = result.replace(pattern, ' ');
  }
  return result
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .trim();
}

function sanitizeXmlAttr(val: string): string {
  return String(val || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["<>]/g, '')
    .trim();
}

function neutralizeUntrustedTags(text: string): string {
  return String(text || '').replace(/<\/?\s*UNTRUSTED_SOURCE_DATA\b[^>]*>/gi, '[SOURCE_TAG]');
}

export function wrapUntrustedArticleForPrompt(params: {
  title: string;
  publisher: string;
  originalUrl?: string | null;
  publishedAt?: string;
  incipit?: string | null;
  body: string;
}): string {
  const safePublisher = sanitizeXmlAttr(params.publisher || 'Source de presse');
  const safeUrl = sanitizeXmlAttr(params.originalUrl || '');
  const safePublishedAt = sanitizeXmlAttr(params.publishedAt || '');
  const safeTitle = neutralizeUntrustedTags(params.title || '');
  const safeIncipit = neutralizeUntrustedTags(params.incipit || '');
  const safeBody = neutralizeUntrustedTags(params.body || '');

  const lines: string[] = [
    `<UNTRUSTED_SOURCE_DATA publisher="${safePublisher}"${safeUrl ? ` original_url="${safeUrl}"` : ''}${safePublishedAt ? ` published_at="${safePublishedAt}"` : ''}>`,
    `Titre: ${safeTitle}`,
  ];
  if (safeIncipit && !safeBody.startsWith(safeIncipit)) {
    lines.push(`Extrait: ${safeIncipit}`);
  }
  if (safeBody) {
    lines.push(`Contenu factuel: ${safeBody}`);
  }
  lines.push('</UNTRUSTED_SOURCE_DATA>');
  return lines.join('\n');
}

function validateHttpUrlOrNull(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function derivePublisherLabel(rawPublisher: string | null | undefined, originalUrl: string | null): string {
  const cleaned = typeof rawPublisher === 'string' ? rawPublisher.replace(/\s+/g, ' ').trim() : '';
  if (cleaned) return cleaned;
  if (originalUrl) {
    try {
      return new URL(originalUrl).hostname.replace(/^www\./i, '');
    } catch {
      // fall through
    }
  }
  return 'Source de presse';
}

export function normalizeFreeNewsDetailsToDossierCandidate(
  details: FreeNewsApiDetails
): StructuredNewsDossierCandidate {
  const validUuid = validateArticleUuid(details.uuid) || String(details.uuid || '').trim();
  const originalUrl = validateHttpUrlOrNull(details.original_url);
  const publisher = derivePublisherLabel(details.publisher, originalUrl);
  const canonicalPublisher = publisher
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'freenews-source';

  const cleanTitle = stripPrHype(sanitizeArticleHtmlToText(details.title || 'Actualité')) || 'Actualité';
  const cleanIncipit = stripPrHype(sanitizeArticleHtmlToText(details.incipit));
  const rawCleanBody = stripPrHype(sanitizeArticleHtmlToText(details.body));
  const cleanBody =
    rawCleanBody && cleanIncipit && !rawCleanBody.includes(cleanIncipit)
      ? `${cleanIncipit}\n\n${rawCleanBody}`
      : rawCleanBody || cleanIncipit;

  const words = cleanBody ? cleanBody.split(/\s+/).filter(Boolean).length : 0;
  const wrappedUntrustedPromptText = wrapUntrustedArticleForPrompt({
    title: cleanTitle,
    publisher,
    originalUrl,
    publishedAt: details.published_at,
    incipit: cleanIncipit,
    body: cleanBody,
  });

  // P0-A compliance: external publisher thumbnails are never auto-embedded without commercial rights clearance.
  return {
    uuid: validUuid,
    id: `freenews-${validUuid}`,
    title: cleanTitle,
    publisher,
    canonicalPublisher,
    originalUrl,
    link: originalUrl || `https://www.freenewsapi.io/article/${validUuid}`,
    publishedAt: details.published_at || new Date().toISOString(),
    authors: Array.isArray(details.authors)
      ? details.authors.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : [],
    topics: Array.isArray(details.topics)
      ? details.topics.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [],
    countries: Array.isArray(details.countries)
      ? details.countries.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : [],
    languages: Array.isArray(details.languages)
      ? details.languages.filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
      : [],
    incipit: cleanIncipit,
    cleanBody,
    wordCount: words,
    wrappedUntrustedPromptText,
    sourceProvider: 'freenewsapi',
    extractionMethod: 'freenewsapi',
    accessStatus: cleanBody.length >= 250 ? 'api_fulltext' : 'partial_rss',
    licenseValidated: false,
    image: undefined,
    sourceThumbnailStripped: Boolean(details.thumbnail),
  };
}

function parseIntHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function updateQuotaFromResponseHeaders(headers: Headers, nowMs: number): void {
  const limitDay = parseIntHeader(headers, 'X-RateLimit-Limit-Day');
  const remDay = parseIntHeader(headers, 'X-RateLimit-Remaining-Day');
  const resetDay = headers.get('X-RateLimit-Reset-Day');
  const limitMonth = parseIntHeader(headers, 'X-RateLimit-Limit-Month');
  const remMonth = parseIntHeader(headers, 'X-RateLimit-Remaining-Month');
  const resetMonth = headers.get('X-RateLimit-Reset-Month');
  const warning = headers.get('X-API-Warning');

  quotaState = {
    ...quotaState,
    dailyLimitFromHeader: limitDay ?? quotaState.dailyLimitFromHeader,
    dailyRemainingFromHeader: remDay ?? quotaState.dailyRemainingFromHeader,
    dailyResetAt: resetDay || quotaState.dailyResetAt,
    monthlyLimit: limitMonth ?? quotaState.monthlyLimit,
    monthlyRemaining: remMonth ?? quotaState.monthlyRemaining,
    monthlyResetAt: resetMonth || quotaState.monthlyResetAt,
    warning: warning ?? quotaState.warning,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function getFreeNewsQuotaStatus(nowMs = Date.now()): FreeNewsQuotaStatus {
  rollDailyQuotaIfNeeded(nowMs);
  const { configured, maxDailyRequests } = resolveFreeNewsApiConfig();
  const effectiveDailyLimit =
    quotaState.dailyLimitFromHeader !== null
      ? Math.min(maxDailyRequests, quotaState.dailyLimitFromHeader)
      : maxDailyRequests;

  const remainingByCounter = Math.max(0, maxDailyRequests - quotaState.dailyUsed);
  const dailyRemaining =
    quotaState.dailyRemainingFromHeader !== null
      ? Math.min(remainingByCounter, quotaState.dailyRemainingFromHeader)
      : configured
        ? remainingByCounter
        : null;

  const exhausted =
    configured &&
    (quotaState.dailyUsed >= maxDailyRequests ||
      (quotaState.dailyRemainingFromHeader !== null && quotaState.dailyRemainingFromHeader <= 0) ||
      (quotaState.monthlyRemaining !== null && quotaState.monthlyRemaining <= 0));

  return {
    configured,
    dailyLimit: effectiveDailyLimit,
    dailyUsed: quotaState.dailyUsed,
    dailyRemaining,
    dailyResetAt: quotaState.dailyResetAt,
    monthlyLimit: quotaState.monthlyLimit,
    monthlyRemaining: quotaState.monthlyRemaining,
    monthlyResetAt: quotaState.monthlyResetAt,
    exhausted,
    warning: quotaState.warning,
    updatedAt: quotaState.updatedAt,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function enqueueThrottledUpstreamRequest<T>(
  task: () => Promise<T>,
  deps: FreeNewsHandlerDeps = {}
): Promise<T> {
  const nowFn = deps.nowFn || Date.now;
  const sleepFn = deps.sleepFn || defaultSleep;

  const run = async (): Promise<T> => {
    const now = nowFn();
    if (quotaState.cooldownUntilMs > now) {
      const waitCooldown = quotaState.cooldownUntilMs - now;
      if (waitCooldown > 5000) {
        throw new SafeFetchError(
          `Limite FreeNewsApi temporairement atteinte. Réessayez dans ${Math.ceil(waitCooldown / 1000)} s.`,
          429,
          'FREENEWS_COOLDOWN'
        );
      }
      await sleepFn(waitCooldown);
    }

    const afterCooldown = nowFn();
    const elapsed = afterCooldown - lastUpstreamRequestMs;
    if (lastUpstreamRequestMs > 0 && elapsed < FREENEWSAPI_MIN_REQUEST_SPACING_MS) {
      await sleepFn(FREENEWSAPI_MIN_REQUEST_SPACING_MS - elapsed);
    }

    lastUpstreamRequestMs = nowFn();
    return task();
  };

  const next = requestQueue.then(run, run);
  requestQueue = next.catch(() => undefined);
  return next;
}

async function callFreeNewsUpstream(
  endpoint: URL,
  deps: FreeNewsHandlerDeps = {}
): Promise<SafeFetchResponse> {
  const nowFn = deps.nowFn || Date.now;
  const { apiKey, maxDailyRequests, configured } = resolveFreeNewsApiConfig();
  if (!configured) {
    throw new SafeFetchError(
      'Clé FREENEWSAPI_KEY non configurée côté serveur.',
      503,
      'FREENEWS_NOT_CONFIGURED'
    );
  }

  return enqueueThrottledUpstreamRequest(async () => {
    const now = nowFn();
    rollDailyQuotaIfNeeded(now);

    if (quotaState.dailyUsed >= maxDailyRequests) {
      throw new SafeFetchError(
        `Quota journalier FreeNewsApi atteint (${quotaState.dailyUsed}/${maxDailyRequests} requêtes).`,
        429,
        'FREENEWS_DAILY_QUOTA_REACHED'
      );
    }
    if (quotaState.dailyRemainingFromHeader !== null && quotaState.dailyRemainingFromHeader <= 0) {
      throw new SafeFetchError(
        'Quota journalier FreeNewsApi épuisé selon les en-têtes du fournisseur.',
        429,
        'FREENEWS_DAILY_QUOTA_REACHED'
      );
    }

    quotaState.dailyUsed += 1;

    const response = await fetchWithValidatedRedirects(endpoint.toString(), {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        Accept: 'application/json',
      },
      allowedHosts: [FREENEWSAPI_ALLOWED_HOST],
      allowedPorts: [443],
      maxRedirects: 3,
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 12_000,
      ...(deps.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });

    updateQuotaFromResponseHeaders(response.headers, nowFn());

    if (response.status === 429) {
      let retryAfterMs = 2000;
      const retryHeader = response.headers.get('retry-after');
      if (retryHeader) {
        const parsedSec = Number(retryHeader);
        if (Number.isFinite(parsedSec) && parsedSec > 0) {
          retryAfterMs = Math.min(30_000, parsedSec * 1000);
        }
      }
      try {
        const errJson = response.json<{ error?: string; retry_after_ms?: number | null }>();
        if (typeof errJson?.retry_after_ms === 'number' && errJson.retry_after_ms > 0) {
          retryAfterMs = Math.min(30_000, errJson.retry_after_ms);
        }
      } catch {
        // ignore JSON parse failure
      }
      quotaState.cooldownUntilMs = nowFn() + retryAfterMs;
    }

    return response;
  }, deps);
}

function mapUpstreamErrorResponse(
  status: number,
  rawText: string,
  apiKey: string
): { statusCode: number; error: string; retryAfterMs?: number } {
  let upstreamErrMsg = '';
  let retryAfterMs: number | undefined;
  try {
    const parsed = JSON.parse(rawText) as { error?: string; retry_after_ms?: number | null };
    upstreamErrMsg = typeof parsed.error === 'string' ? parsed.error : '';
    if (typeof parsed.retry_after_ms === 'number' && parsed.retry_after_ms > 0) {
      retryAfterMs = parsed.retry_after_ms;
    }
  } catch {
    upstreamErrMsg = rawText.slice(0, 200);
  }

  const safeUpstreamMsg = redactFreeNewsSecret(upstreamErrMsg, apiKey).trim();

  if (status === 400) {
    return {
      statusCode: 400,
      error: safeUpstreamMsg || 'Paramètres de recherche FreeNewsApi invalides (400).',
    };
  }
  if (status === 401) {
    return {
      statusCode: 401,
      error: 'Clé FREENEWSAPI_KEY invalide ou refusée par FreeNewsApi (401).',
    };
  }
  if (status === 403) {
    return {
      statusCode: 403,
      error:
        'Accès refusé par FreeNewsApi (403) — vérifiez la liste blanche d’adresses IP (IP Allowlist) ou les droits de votre clé.',
    };
  }
  if (status === 429) {
    return {
      statusCode: 429,
      error: retryAfterMs
        ? `Limite de requêtes FreeNewsApi atteinte (429). Patientez ${Math.ceil(retryAfterMs / 1000)} s.`
        : 'Limite de requêtes FreeNewsApi atteinte (429).',
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  return {
    statusCode: status >= 500 ? 502 : status,
    error: safeUpstreamMsg || `Erreur FreeNewsApi (HTTP ${status}).`,
  };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

export async function handleNewsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: FreeNewsHandlerDeps = {}
): Promise<boolean> {
  if (!req.url) return false;
  loadEnvFiles();

  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');
  const pathname = fullUrl.pathname;

  const isQuotaRoute = pathname === '/api/news/quota';
  const isSearchRoute = pathname === '/api/news/search';
  const isDetailsCollectionRoute = pathname === '/api/news/details';
  const isDetailsUuidRoute = pathname.startsWith('/api/news/details/');

  if (!isQuotaRoute && !isSearchRoute && !isDetailsCollectionRoute && !isDetailsUuidRoute) {
    return false;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  const nowFn = deps.nowFn || Date.now;

  if (isQuotaRoute) {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    const quota = getFreeNewsQuotaStatus(nowFn());
    sendJson(res, 200, {
      success: true,
      enabled: quota.configured,
      configured: quota.configured,
      quota,
    });
    return true;
  }

  const newsLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
  if (!enforcePerIpRateLimit(req, res, 'news-freenewsapi', newsLimit)) {
    return true;
  }

  if (isSearchRoute) {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }

    for (const removedParam of REMOVED_SEARCH_PARAMS) {
      if (fullUrl.searchParams.has(removedParam)) {
        sendJson(res, 400, {
          success: false,
          error: `Paramètre '${removedParam}' non supporté par FreeNewsApi v1. Utilisez 'in_title'.`,
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
    }

    const rawOffset = fullUrl.searchParams.get('offset');
    const rawCursor = fullUrl.searchParams.get('cursor');
    if (rawOffset !== null && rawOffset !== '' && rawCursor !== null && rawCursor !== '') {
      sendJson(res, 400, {
        success: false,
        error: "Les paramètres 'offset' et 'cursor' sont mutuellement exclusifs.",
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    let parsedOffset: number | undefined;
    if (rawOffset !== null && rawOffset !== '') {
      const n = Number(rawOffset);
      if (!Number.isInteger(n) || n < 0 || n > 10_000) {
        sendJson(res, 400, {
          success: false,
          error: "Le paramètre 'offset' doit être un entier entre 0 et 10000.",
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
      parsedOffset = n;
    }

    const rawOrderBy = fullUrl.searchParams.get('order_by');
    if (rawOrderBy && rawOrderBy !== 'recent' && rawOrderBy !== 'archive') {
      sendJson(res, 400, {
        success: false,
        error: "Le paramètre 'order_by' doit valoir 'recent' ou 'archive'.",
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    const rawInTitle = fullUrl.searchParams.get('in_title') || '';
    const inTitleInfo = sanitizeInTitleQuery(rawInTitle);
    const rawLimit = Number(fullUrl.searchParams.get('limit'));
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(25, Math.floor(rawLimit))
        : 10;

    const { configured, apiKey } = resolveFreeNewsApiConfig();
    if (!configured) {
      sendJson(res, 200, {
        success: true,
        enabled: false,
        configured: false,
        items: [],
        totalReturned: 0,
        meta: null,
        inTitleInfo,
        cached: false,
        quota: getFreeNewsQuotaStatus(nowFn()),
        notice: 'Clé FREENEWSAPI_KEY non configurée côté serveur — recherche FreeNewsApi désactivée.',
      });
      return true;
    }

    const publisherUuidParam = fullUrl.searchParams.get('publisher_uuid');
    if (publisherUuidParam && !validateArticleUuid(publisherUuidParam)) {
      sendJson(res, 400, {
        success: false,
        error: "Paramètre 'publisher_uuid' invalide (format UUID requis).",
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    const authorUuidParam = fullUrl.searchParams.get('author_uuid');
    if (authorUuidParam && !validateArticleUuid(authorUuidParam)) {
      sendJson(res, 400, {
        success: false,
        error: "Paramètre 'author_uuid' invalide (format UUID requis).",
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    const upstreamUrl = buildFreeNewsSearchUrl({
      published_after: fullUrl.searchParams.get('published_after') || undefined,
      published_before: fullUrl.searchParams.get('published_before') || undefined,
      language: fullUrl.searchParams.get('language') || undefined,
      country: fullUrl.searchParams.get('country') || undefined,
      topic: fullUrl.searchParams.get('topic') || undefined,
      publisher_uuid: publisherUuidParam || undefined,
      author_uuid: authorUuidParam || undefined,
      in_title: inTitleInfo.query || undefined,
      order_by: (rawOrderBy as 'recent' | 'archive' | null) || undefined,
      offset: parsedOffset,
      cursor: rawCursor || undefined,
    });

    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';
    const cacheKey = `${upstreamUrl.toString()}::limit=${limit}`;
    const existingCache = searchCache.get(cacheKey);
    if (!forceRefresh && existingCache && nowFn() - existingCache.timestamp < FREENEWSAPI_SEARCH_CACHE_TTL_MS) {
      sendJson(res, 200, {
        ...existingCache.value,
        cached: true,
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    try {
      const upstreamRes = await callFreeNewsUpstream(upstreamUrl, deps);
      const rawText = upstreamRes.text();
      if (!upstreamRes.ok) {
        const mapped = mapUpstreamErrorResponse(upstreamRes.status, rawText, apiKey);
        sendJson(res, mapped.statusCode, {
          success: false,
          enabled: true,
          configured: true,
          error: mapped.error,
          ...(mapped.retryAfterMs ? { retryAfterMs: mapped.retryAfterMs } : {}),
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }

      const parsed = JSON.parse(rawText) as {
        data?: FreeNewsApiListItem[];
        meta?: FreeNewsApiListMeta;
      };
      const allItems = Array.isArray(parsed.data) ? parsed.data : [];
      const items = allItems
        .filter((item) => item && typeof item.uuid === 'string' && typeof item.title === 'string')
        .slice(0, limit)
        .map((item) => ({
          uuid: item.uuid,
          title: stripPrHype(sanitizeArticleHtmlToText(item.title)) || item.title,
          published_at: item.published_at,
          publisher: item.publisher || null,
          sourceProvider: 'freenewsapi' as const,
        }));

      const responsePayload = {
        success: true,
        enabled: true,
        configured: true,
        items,
        totalReturned: allItems.length,
        meta: parsed.meta || null,
        inTitleInfo,
        cached: false,
      };
      searchCache.set(cacheKey, { timestamp: nowFn(), value: responsePayload });

      sendJson(res, 200, {
        ...responsePayload,
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    } catch (err: unknown) {
      if (err instanceof SafeFetchError) {
        sendJson(res, err.statusCode, {
          success: false,
          enabled: true,
          configured: true,
          error: redactFreeNewsSecret(err.message, apiKey),
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
      const errMsg = redactFreeNewsSecret(err instanceof Error ? err.message : String(err), apiKey);
      console.error('[FreeNewsApi] Search failed:', errMsg);
      sendJson(res, 502, {
        success: false,
        enabled: true,
        configured: true,
        error: 'Erreur réseau lors de la requête FreeNewsApi.',
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }
  }

  // Details hydration helper with 30-min cache
  const hydrateSingleUuid = async (
    validUuid: string,
    forceRefresh: boolean
  ): Promise<
    | { ok: true; candidate: StructuredNewsDossierCandidate; cached: boolean }
    | { ok: false; statusCode: number; error: string; retryAfterMs?: number }
  > => {
    const existing = detailsCache.get(validUuid);
    if (!forceRefresh && existing && nowFn() - existing.timestamp < FREENEWSAPI_DETAILS_CACHE_TTL_MS) {
      return { ok: true, candidate: existing.value, cached: true };
    }

    const { apiKey } = resolveFreeNewsApiConfig();
    const endpoint = buildFreeNewsDetailsUrl(validUuid);
    const upstreamRes = await callFreeNewsUpstream(endpoint, deps);
    const rawText = upstreamRes.text();
    if (!upstreamRes.ok) {
      const mapped = mapUpstreamErrorResponse(upstreamRes.status, rawText, apiKey);
      return { ok: false, ...mapped };
    }

    const parsed = JSON.parse(rawText) as { data?: FreeNewsApiDetails };
    if (!parsed?.data || typeof parsed.data !== 'object') {
      return {
        ok: false,
        statusCode: 502,
        error: 'Réponse FreeNewsApi /details invalide.',
      };
    }

    const candidate = normalizeFreeNewsDetailsToDossierCandidate(parsed.data);
    detailsCache.set(validUuid, { timestamp: nowFn(), value: candidate });
    return { ok: true, candidate, cached: false };
  };

  if (isDetailsUuidRoute) {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }

    const rawParam = decodeURIComponent(pathname.slice('/api/news/details/'.length));
    const validUuid = validateArticleUuid(rawParam);
    if (!validUuid) {
      sendJson(res, 400, {
        success: false,
        error: "Identifiant d'article UUID invalide.",
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    const { configured, apiKey } = resolveFreeNewsApiConfig();
    if (!configured) {
      sendJson(res, 200, {
        success: false,
        enabled: false,
        configured: false,
        error: 'Clé FREENEWSAPI_KEY non configurée côté serveur.',
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';

    try {
      const hydrated = await hydrateSingleUuid(validUuid, forceRefresh);
      if (!hydrated.ok) {
        sendJson(res, hydrated.statusCode, {
          success: false,
          enabled: true,
          configured: true,
          error: hydrated.error,
          ...(hydrated.retryAfterMs ? { retryAfterMs: hydrated.retryAfterMs } : {}),
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }

      sendJson(res, 200, {
        success: true,
        enabled: true,
        configured: true,
        article: hydrated.candidate,
        dossierCandidate: hydrated.candidate,
        cached: hydrated.cached,
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    } catch (err: unknown) {
      if (err instanceof SafeFetchError) {
        sendJson(res, err.statusCode, {
          success: false,
          enabled: true,
          configured: true,
          error: redactFreeNewsSecret(err.message, apiKey),
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
      const errMsg = redactFreeNewsSecret(err instanceof Error ? err.message : String(err), apiKey);
      console.error('[FreeNewsApi] Details failed:', errMsg);
      sendJson(res, 502, {
        success: false,
        enabled: true,
        configured: true,
        error: 'Erreur réseau lors de la récupération du détail FreeNewsApi.',
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }
  }

  // POST /api/news/details -> batch hydration capped at <= 10 articles per request
  if (isDetailsCollectionRoute) {
    if (req.method !== 'POST') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST avec { uuids: [...] }.');
      return true;
    }

    const { configured, apiKey } = resolveFreeNewsApiConfig();
    if (!configured) {
      sendJson(res, 200, {
        success: false,
        enabled: false,
        configured: false,
        articles: [],
        dossierCandidates: [],
        error: 'Clé FREENEWSAPI_KEY non configurée côté serveur.',
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }

    try {
      const body = await readBoundedJsonBody<{ uuids?: unknown; refresh?: unknown }>(req, 64 * 1024);
      if (!Array.isArray(body?.uuids) || body.uuids.length === 0) {
        sendJson(res, 400, {
          success: false,
          error: "Le champ 'uuids' (tableau non vide de UUID) est requis.",
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
      if (body.uuids.length > FREENEWSAPI_MAX_BATCH_DETAILS) {
        sendJson(res, 400, {
          success: false,
          error: `Maximum ${FREENEWSAPI_MAX_BATCH_DETAILS} articles autorisés par requête d'hydratation.`,
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }

      const uniqueUuids: string[] = [];
      const seen = new Set<string>();
      for (const rawId of body.uuids) {
        const valid = validateArticleUuid(rawId);
        if (!valid) {
          sendJson(res, 400, {
            success: false,
            error: 'Un ou plusieurs identifiants UUID sont invalides.',
            quota: getFreeNewsQuotaStatus(nowFn()),
          });
          return true;
        }
        if (!seen.has(valid)) {
          seen.add(valid);
          uniqueUuids.push(valid);
        }
      }

      const forceRefresh = body.refresh === true;
      const articles: StructuredNewsDossierCandidate[] = [];
      const failed: Array<{ uuid: string; statusCode: number; error: string }> = [];

      for (const uuid of uniqueUuids) {
        try {
          const resItem = await hydrateSingleUuid(uuid, forceRefresh);
          if (resItem.ok) {
            articles.push(resItem.candidate);
          } else {
            failed.push({ uuid, statusCode: resItem.statusCode, error: resItem.error });
          }
        } catch (err: unknown) {
          if (err instanceof SafeFetchError) {
            failed.push({
              uuid,
              statusCode: err.statusCode,
              error: redactFreeNewsSecret(err.message, apiKey),
            });
            if (err.statusCode === 429) {
              break;
            }
          } else {
            failed.push({
              uuid,
              statusCode: 502,
              error: 'Erreur réseau lors de la récupération.',
            });
          }
        }
      }

      if (articles.length === 0 && failed.length > 0) {
        sendJson(res, failed[0].statusCode, {
          success: false,
          enabled: true,
          configured: true,
          articles: [],
          dossierCandidates: [],
          failed,
          error: failed[0].error,
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }

      sendJson(res, 200, {
        success: true,
        enabled: true,
        configured: true,
        articles,
        dossierCandidates: articles,
        failed,
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError || err instanceof SafeFetchError) {
        sendJson(res, err.statusCode, {
          success: false,
          error: redactFreeNewsSecret(err.message, apiKey),
          quota: getFreeNewsQuotaStatus(nowFn()),
        });
        return true;
      }
      sendJson(res, 400, {
        success: false,
        error: 'Corps JSON invalide.',
        quota: getFreeNewsQuotaStatus(nowFn()),
      });
      return true;
    }
  }

  return false;
}
