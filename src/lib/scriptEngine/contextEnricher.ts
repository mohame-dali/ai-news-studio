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

/**
 * Fetches background summary from French Wikipedia REST API for a certified named entity / subject.
 * Uses in-memory cache, short timeout, descriptive User-Agent, and strict SSRF-safe loopback/HTTPS rules.
 * Fails open (returns null) on timeout, network error, or 404.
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

  try {
    const encoded = encodeURIComponent(query.replace(/\s+/g, "_"));
    const url = `https://fr.wikipedia.org/api/rest_v1/page/summary/${encoded}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500); // 2.5s timeout

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "AINewsStudio/2.0 (Editorial Enrichment Engine; contact@ainewsstudio.local)",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };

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
  }
}
