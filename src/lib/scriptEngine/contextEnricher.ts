/**
 * AI News Studio — Optional Keyless Background Context Enricher (Wikipedia FR via backend safeFetch route)
 *
 * All retrieved excerpts are strictly tagged `sourceType: "background_context"` and are never merged
 * into breaking-news claims.
 */

import { getScriptEngineFlags } from "./featureFlags";

export interface WikipediaSummaryResult {
  title: string;
  extract: string;
  pageUrl: string;
  sourceType: "background_context";
  retrievedAt: string;
}

export interface FetchWikipediaBackgroundOptions {
  /** Overrides `VITE_SCRIPT_ENGINE_WIKIPEDIA_CONTEXT` (defaults to `false`). */
  enabled?: boolean;
  /** Optional base URL (e.g. `http://127.0.0.1:3000`) for Node tests calling a local server. */
  apiBase?: string;
  /** Optional fetch implementation injection for testing. */
  fetchImpl?: typeof fetch;
}

const wikipediaCache = new Map<string, { result: WikipediaSummaryResult; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache
const MAX_WIKIPEDIA_CACHE_ENTRIES = 50;
const MAX_WIKIPEDIA_RESPONSE_BYTES = 512 * 1024; // même plafond que le backend

function pruneWikipediaCache(now: number): void {
  for (const [key, entry] of wikipediaCache) {
    if (entry.expiresAt <= now) wikipediaCache.delete(key);
  }
  while (wikipediaCache.size >= MAX_WIKIPEDIA_CACHE_ENTRIES) {
    const oldestKey = wikipediaCache.keys().next().value;
    if (!oldestKey) break;
    wikipediaCache.delete(oldestKey);
  }
}

/**
 * Lit une réponse JSON en appliquant le plafond d'octets côté client : flux
 * borné quand res.body est disponible, sinon Content-Length vérifié. Les
 * doubles de test sans flux ni en-tête passent par res.json() (chemin
 * fail-open, jamais en production avec une Response réelle).
 */
async function readBoundedJsonPayload(res: Response): Promise<unknown> {
  const contentLength = res.headers?.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > MAX_WIKIPEDIA_RESPONSE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  const body = res.body as unknown as { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let totalBytes = 0;
    let result = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          totalBytes += value.byteLength;
          if (totalBytes > MAX_WIKIPEDIA_RESPONSE_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          result += decoder.decode(value, { stream: true });
        }
      }
      result += decoder.decode();
      return JSON.parse(result) as unknown;
    } finally {
      reader.releaseLock();
    }
  }
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    return (await res.json()) as unknown;
  }
  // Double de test sans flux : pas de plafond applicable, fail-open.
  return (await res.json()) as unknown;
}

export function resetWikipediaClientCacheForTesting(): void {
  wikipediaCache.clear();
}

/**
 * Fetches background summary from the backend `/api/context/wikipedia` endpoint (which enforces
 * `server/safeFetch.ts` DNS pinning, SSRF guards, User-Agent, timeout, and 512 KB byte cap).
 * Disabled by default unless feature flag or `options.enabled` is true.
 * Fails open (returns null) on disabled flag, timeout, network error, or 404.
 */
export async function fetchFrenchWikipediaBackground(
  subjectQuery: string,
  options?: FetchWikipediaBackgroundOptions
): Promise<WikipediaSummaryResult | null> {
  const flags = getScriptEngineFlags(
    typeof options?.enabled === "boolean"
      ? { enableWikipediaContextEnrichment: options.enabled }
      : undefined
  );
  if (!flags.enableWikipediaContextEnrichment) {
    return null;
  }

  const query = subjectQuery?.trim();
  if (!query || query.length < 3 || query.length > 120) return null;

  const cacheKey = query.toLowerCase();
  const now = Date.now();
  pruneWikipediaCache(now);
  const cached = wikipediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }

  const fetchFn = options?.fetchImpl || (typeof fetch === "function" ? fetch : undefined);
  if (!fetchFn) return null;

  const base = (options?.apiBase || "").replace(/\/+$/, "");
  const endpoint = `${base}/api/context/wikipedia?q=${encodeURIComponent(query)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetchFn(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const payload = (await readBoundedJsonPayload(res)) as {
      ok?: boolean;
      enabled?: boolean;
      result?: {
        title?: string;
        extract?: string;
        pageUrl?: string;
        sourceType?: string;
        retrievedAt?: string;
      } | null;
    } | null;
    if (!payload) return null;
    // Le backend peut désactiver explicitement l'enrichissement : respecter
    // ok / enabled au lieu de les ignorer.
    if (payload.ok === false || payload.enabled === false) return null;

    const raw = payload?.result;
    if (!raw || typeof raw.extract !== "string" || raw.extract.trim().length < 30) {
      return null;
    }

    const result: WikipediaSummaryResult = {
      title: String(raw.title || query).trim(),
      extract: raw.extract.trim(),
      pageUrl:
        typeof raw.pageUrl === "string" && raw.pageUrl.startsWith("https://fr.wikipedia.org/")
          ? raw.pageUrl
          : `https://fr.wikipedia.org/wiki/${encodeURIComponent(query.replace(/\s+/g, "_"))}`,
      sourceType: "background_context",
      retrievedAt: typeof raw.retrievedAt === "string" ? raw.retrievedAt : new Date().toISOString(),
    };

    const storedAt = Date.now();
    pruneWikipediaCache(storedAt);
    wikipediaCache.set(cacheKey, { result, expiresAt: storedAt + CACHE_TTL_MS });
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
