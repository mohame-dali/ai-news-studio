/**
 * AI News Studio — Optional Keyless Background Context Enricher (Wikipedia FR & Multi-Source Clustering)
 */

export interface WikipediaSummaryResult {
  title: string;
  extract: string;
  pageUrl: string;
  sourceType: "background_context";
  retrievedAt: string;
}

const wikipediaCache = new Map<string, { result: WikipediaSummaryResult; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache
const MAX_WIKIPEDIA_RESPONSE_BYTES = 512 * 1024;
const WIKIPEDIA_USER_AGENT = "AINewsStudio/2.0 (French Editorial Background Enricher)";

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
  const contentLength = res.headers?.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  if (!res.body) {
    const text = await res.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";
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

/**
 * Fetches background summary from French Wikipedia REST API for a certified named entity / subject.
 * Uses in-memory cache, short timeout with finally cleanup, bounded response reads, and descriptive User-Agent.
 * Fails open (returns null) on timeout, oversized response, network error, or 404.
 */
export async function fetchFrenchWikipediaBackground(subjectQuery: string): Promise<WikipediaSummaryResult | null> {
  const query = subjectQuery?.trim();
  if (!query || query.length < 3) return null;

  const cacheKey = query.toLowerCase();
  const cached = wikipediaCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500); // 2.5s timeout
  try {
    const encoded = encodeURIComponent(query.replace(/\s+/g, "_"));
    const url = `https://fr.wikipedia.org/api/rest_v1/page/summary/${encoded}`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": WIKIPEDIA_USER_AGENT,
      },
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const rawBody = await readBoundedResponseText(res, MAX_WIKIPEDIA_RESPONSE_BYTES);
    if (!rawBody) return null;

    const data = JSON.parse(rawBody) as { title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };

    if (!data.extract || data.extract.length < 30) return null;

    const result: WikipediaSummaryResult = {
      title: data.title || query,
      extract: data.extract,
      pageUrl: data.content_urls?.desktop?.page || `https://fr.wikipedia.org/wiki/${encoded}`,
      sourceType: "background_context",
      retrievedAt: new Date().toISOString(),
    };

    wikipediaCache.set(cacheKey, { result, expiresAt: now + CACHE_TTL_MS });
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
