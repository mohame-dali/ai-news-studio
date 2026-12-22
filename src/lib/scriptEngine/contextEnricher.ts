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

/**
 * Fetches background summary from French Wikipedia REST API for a certified named entity / subject.
 * Fails open (returns null) on timeout, network error, or 404.
 */
export async function fetchFrenchWikipediaBackground(subjectQuery: string): Promise<WikipediaSummaryResult | null> {
  const query = subjectQuery?.trim();
  if (!query || query.length < 3) return null;

  try {
    const encoded = encodeURIComponent(query.replace(/\s+/g, "_"));
    const url = `https://fr.wikipedia.org/api/rest_v1/page/summary/${encoded}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000); // 2s timeout

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "AINewsStudio/1.0 (Editorial Enrichment Engine)",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };

    if (!data.extract || data.extract.length < 30) return null;

    return {
      title: data.title || query,
      extract: data.extract,
      pageUrl: data.content_urls?.desktop?.page || `https://fr.wikipedia.org/wiki/${encoded}`,
      sourceType: "background_context",
      retrievedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}
