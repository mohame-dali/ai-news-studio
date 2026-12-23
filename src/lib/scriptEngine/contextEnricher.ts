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
  const cached = wikipediaCache.get(cacheKey);
  const now = Date.now();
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
    const payload = (await res.json()) as {
      ok?: boolean;
      enabled?: boolean;
      result?: {
        title?: string;
        extract?: string;
        pageUrl?: string;
        sourceType?: string;
        retrievedAt?: string;
      } | null;
    };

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
      retrievedAt: typeof raw.retrievedAt === "string" ? raw.retrievedAt : new Date(now).toISOString(),
    };

    wikipediaCache.set(cacheKey, { result, expiresAt: now + CACHE_TTL_MS });
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
