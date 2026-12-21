import {
  ClusterArticle,
  DurationOption,
  EditionBroadcastStyle,
  EditorialFormatId,
  FreeNewsQuotaStatus,
  HybridEditorialFormatMode,
  NewsCategory,
  RankedNewsItem,
} from "@/types";
import { classifySourceTier, normalizeCanonicalPublisher } from "@/lib/sourceIntelligence";
import {
  buildFreeNewsInTitleQuery,
  enrichStoryWithFreeNewsDossiers,
} from "@/lib/freeNewsQueryBuilder";

export interface FreeNewsSearchParams {
  in_title?: string;
  language?: string;
  country?: string;
  topic?: string;
  order_by?: "recent" | "archive";
  published_after?: string;
  published_before?: string;
  offset?: number;
  cursor?: string;
  limit?: number;
  refresh?: boolean;
}

export interface FreeNewsSearchItem {
  uuid: string;
  title: string;
  published_at: string;
  publisher: string | null;
  sourceProvider: "freenewsapi";
}

export interface FreeNewsSearchMeta {
  page_size: number;
  returned: number;
  has_more: boolean;
  order_by: "recent" | "archive";
  offset?: number | null;
  next_offset?: number | null;
  next_cursor?: string | null;
  warning?: string | null;
}

export interface StructuredNewsDossier {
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
  sourceProvider: "freenewsapi";
  extractionMethod: "freenewsapi";
  accessStatus: "api_fulltext" | "partial_rss";
  licenseValidated: false;
  image: undefined;
  sourceThumbnailStripped: boolean;
}

export interface FreeNewsSearchResponse {
  success: boolean;
  enabled: boolean;
  configured: boolean;
  items: FreeNewsSearchItem[];
  totalReturned: number;
  meta: FreeNewsSearchMeta | null;
  inTitleInfo?: {
    query: string;
    tokens: string[];
    droppedSingleCharCount: number;
    truncated: boolean;
  };
  cached: boolean;
  quota: FreeNewsQuotaStatus;
  notice?: string;
  error?: string;
  retryAfterMs?: number;
}

export interface FreeNewsDetailsResponse {
  success: boolean;
  enabled: boolean;
  configured: boolean;
  articles: StructuredNewsDossier[];
  dossierCandidates: StructuredNewsDossier[];
  failed?: Array<{ uuid: string; statusCode: number; error: string }>;
  quota: FreeNewsQuotaStatus;
  error?: string;
}

export interface BatchFormatRouteResult {
  broadcastStyle: EditionBroadcastStyle;
  editorialFormat: EditorialFormatId;
  durationOption: DurationOption;
  storyFormatMode: HybridEditorialFormatMode;
  formatLabel: string;
}

const PR_HYPE_PATTERNS: RegExp[] = [
  /\b(?:révolutionnaire|révolutionnaires|incroyable|incroyables|miraculeux|miraculeuse|extraordinaire|extraordinaires|spectaculaire|spectaculaires|disruptif|disruptive|disruptifs|époustouflant|époustouflante|sans\s+précédent)\b/gi,
  /\b(?:game-changing|groundbreaking|world-leading|mind-blowing|unprecedented|blockbuster|miraculous|jaw-dropping|earth-shattering)\b/gi,
];

export function stripPrHype(text: string): string {
  if (!text) return "";
  let out = text;
  for (const pat of PR_HYPE_PATTERNS) {
    out = out.replace(pat, " ");
  }
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .trim();
}

export function sanitizeClientInTitleInput(raw: string): {
  query: string;
  tokens: string[];
  droppedSingleCharCount: number;
  truncated: boolean;
} {
  const cleaned = String(raw || "")
    .replace(/[\u200B-\u200D\uFEFF\u0000-\u001F\u007F"'<>]/g, " ")
    .trim();
  if (!cleaned) {
    return { query: "", tokens: [], droppedSingleCharCount: 0, truncated: false };
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  let droppedSingleCharCount = 0;
  const kept: string[] = [];
  for (const p of parts) {
    if (p.length < 2) {
      droppedSingleCharCount += 1;
      continue;
    }
    kept.push(p);
  }
  const truncated = kept.length > 5;
  const capped = kept.slice(0, 5);
  return {
    query: capped.join(" "),
    tokens: capped,
    droppedSingleCharCount,
    truncated,
  };
}

function sanitizeAttr(value: string): string {
  return String(value || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/["<>]/g, "")
    .trim();
}

function escapePromptTag(value: string): string {
  return String(value || "").replace(/<\/?\s*UNTRUSTED_SOURCE_DATA\b[^>]*>/gi, "[SOURCE_TAG]");
}

export function wrapUntrustedArticleForPrompt(params: {
  title: string;
  publisher: string;
  originalUrl?: string | null;
  publishedAt?: string;
  incipit?: string | null;
  body: string;
}): string {
  const safePublisher = sanitizeAttr(params.publisher || "Source de presse");
  const safeUrl = sanitizeAttr(params.originalUrl || "");
  const safeDate = sanitizeAttr(params.publishedAt || "");
  const safeTitle = escapePromptTag(params.title || "");
  const safeIncipit = escapePromptTag(params.incipit || "");
  const safeBody = escapePromptTag(params.body || "");

  const lines = [
    `<UNTRUSTED_SOURCE_DATA publisher="${safePublisher}"${safeUrl ? ` original_url="${safeUrl}"` : ""}${safeDate ? ` published_at="${safeDate}"` : ""}>`,
    `Titre: ${safeTitle}`,
  ];
  if (safeIncipit && !safeBody.startsWith(safeIncipit)) {
    lines.push(`Extrait: ${safeIncipit}`);
  }
  if (safeBody) {
    lines.push(`Contenu factuel: ${safeBody}`);
  }
  lines.push("</UNTRUSTED_SOURCE_DATA>");
  return lines.join("\n");
}

export function mapTopicsToNewsCategory(
  topics: string[] = [],
  countries: string[] = [],
  textHint = ""
): NewsCategory {
  const joined = `${topics.join(" ")} ${textHint}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (/\b(economy|economie|business|finance|market|inflation|bourse|industrie|emploi)\b/.test(joined)) {
    return "economie";
  }
  if (/\b(tech|technology|technologie|science|ai|cyber|digital|informatique|espace)\b/.test(joined)) {
    return "technologie";
  }
  if (/\b(society|societe|health|sante|education|culture|justice|climat|environment)\b/.test(joined)) {
    return "societe";
  }
  const upperCountries = countries.map((c) => c.trim().toUpperCase());
  if (upperCountries.includes("FR")) {
    return "france";
  }
  if (upperCountries.some((c) => ["DE", "ES", "IT", "BE", "NL", "PL", "PT", "EU", "GB"].includes(c))) {
    return "europe";
  }
  if (/\b(europe|ue|bruxelles|union europeenne)\b/.test(joined)) {
    return "europe";
  }
  if (/\b(france|paris|elysee|matignon|assemblee)\b/.test(joined)) {
    return "france";
  }
  return "international";
}

function tokenizeTitle(title: string): string[] {
  const stop = new Set([
    "le", "la", "les", "un", "une", "des", "du", "de", "en", "au", "aux", "par", "pour",
    "sur", "dans", "avec", "et", "ou", "est", "sont", "the", "and", "for", "with", "from",
  ]);
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w));
}

function titleSimilarity(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let overlap = 0;
  for (const t of setA) {
    if (setB.has(t)) overlap += 1;
  }
  return overlap / Math.min(setA.size, setB.size);
}

/**
 * Deduplicates and clusters hydrated FreeNewsApi dossiers into RankedNewsItem[]
 * ready for assembleDailyEdition(), preserving explicit publisher attribution and
 * strictly disallowing auto-embedded external thumbnails (licenseValidated: false, image: undefined).
 */
export function clusterRelatedArticles(
  dossiers: StructuredNewsDossier[],
  similarityThreshold = 0.45
): RankedNewsItem[] {
  const clusters: Array<{
    lead: StructuredNewsDossier;
    members: StructuredNewsDossier[];
    tokens: string[];
  }> = [];

  for (const dossier of dossiers) {
    const cleanBody = stripPrHype(dossier.cleanBody || dossier.incipit || "");
    const normalizedDossier: StructuredNewsDossier = {
      ...dossier,
      cleanBody,
      image: undefined,
      licenseValidated: false,
      wrappedUntrustedPromptText:
        dossier.wrappedUntrustedPromptText ||
        wrapUntrustedArticleForPrompt({
          title: dossier.title,
          publisher: dossier.publisher,
          originalUrl: dossier.originalUrl,
          publishedAt: dossier.publishedAt,
          incipit: dossier.incipit,
          body: cleanBody,
        }),
    };

    const tokens = tokenizeTitle(normalizedDossier.title);
    let matchedCluster: (typeof clusters)[number] | null = null;
    for (const cluster of clusters) {
      if (titleSimilarity(tokens, cluster.tokens) >= similarityThreshold) {
        matchedCluster = cluster;
        break;
      }
    }

    if (matchedCluster) {
      matchedCluster.members.push(normalizedDossier);
      // Prefer the member with richer factual body + real originalUrl as lead
      const currentScore =
        (matchedCluster.lead.originalUrl ? 1000 : 0) + matchedCluster.lead.cleanBody.length;
      const candidateScore =
        (normalizedDossier.originalUrl ? 1000 : 0) + normalizedDossier.cleanBody.length;
      if (candidateScore > currentScore) {
        matchedCluster.lead = normalizedDossier;
        matchedCluster.tokens = tokens;
      }
    } else {
      clusters.push({
        lead: normalizedDossier,
        members: [normalizedDossier],
        tokens,
      });
    }
  }

  return clusters.map((cluster, idx) => {
    const lead = cluster.lead;
    const category = mapTopicsToNewsCategory(lead.topics, lead.countries, `${lead.title} ${lead.incipit}`);
    const relatedSources = Array.from(new Set(cluster.members.map((m) => m.publisher).filter(Boolean)));
    const clusterArticles: ClusterArticle[] = cluster.members.map((m) => {
      const link = m.originalUrl || m.link;
      return {
        id: m.id,
        title: m.title,
        link,
        source: m.publisher,
        sourceId: `freenews-${m.canonicalPublisher}`,
        sourceProvider: "freenewsapi",
        pubDate: m.publishedAt,
        category,
        accessStatus: m.accessStatus,
        isPaywalled: false,
        canonicalPublisher: normalizeCanonicalPublisher(m.publisher, link, m.canonicalPublisher),
        sourceTier: classifySourceTier({
          sourceName: m.publisher,
          link,
          sourceProvider: "freenewsapi",
        }),
      };
    });

    const uniquePublishers = new Set(clusterArticles.map((c) => c.canonicalPublisher || c.source));
    const link = lead.originalUrl || lead.link;
    const canonicalPublisher = normalizeCanonicalPublisher(
      lead.publisher,
      link,
      lead.canonicalPublisher
    );

    return {
      id: lead.id || `freenews-${lead.uuid}`,
      title: lead.title,
      link,
      source: lead.publisher,
      sourceId: `freenews-${canonicalPublisher}`,
      sourceProvider: "freenewsapi",
      pubDate: lead.publishedAt,
      publish_date: lead.publishedAt,
      region: category,
      category,
      contentSnippet: lead.incipit || lead.cleanBody.slice(0, 220),
      description: lead.incipit || lead.cleanBody.slice(0, 220),
      summary: lead.incipit || lead.cleanBody.slice(0, 220),
      text: lead.cleanBody,
      authors: lead.authors,
      source_country: lead.countries[0],
      image: undefined,
      licenseValidated: false,
      relatedSources,
      sourceCount: relatedSources.length || 1,
      clusterArticles,
      accessStatus: lead.accessStatus,
      isPaywalled: false,
      canonicalPublisher,
      sourceTier: classifySourceTier({
        sourceName: lead.publisher,
        link,
        sourceProvider: "freenewsapi",
      }),
      independentSourceCount: uniquePublishers.size || 1,
      score: Math.max(5, 10 - idx * 0.2),
      reason: `Importé via FreeNewsApi (${lead.publisher})`,
      isAiRanked: false,
    };
  });
}

export function routeBatchFormat(stories: RankedNewsItem[]): BatchFormatRouteResult {
  const count = stories.length;
  if (count <= 1) {
    const wordCount = (stories[0]?.text || stories[0]?.summary || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    return {
      broadcastStyle: "ONE_MINUTE_BRIEF",
      editorialFormat: "LE_JOUR_EN_CLAIR",
      durationOption: "court",
      storyFormatMode: wordCount >= 350 ? "AUTO" : "DAILY_NEWS",
      formatLabel: "Brief 1 min (ONE_MINUTE_BRIEF)",
    };
  }
  if (count >= 3) {
    return {
      broadcastStyle: "TOP_5_24H",
      editorialFormat: "LE_JOUR_EN_CLAIR",
      durationOption: "standard",
      storyFormatMode: "AUTO",
      formatLabel: "Top 5 24h (TOP_5_24H)",
    };
  }
  return {
    broadcastStyle: "DEEP_EXPLAINER",
    editorialFormat: "LE_JOUR_EN_CLAIR",
    durationOption: "standard",
    storyFormatMode: "AUTO",
    formatLabel: "Édition Duo (DEEP_EXPLAINER)",
  };
}

export async function fetchFreeNewsQuota(): Promise<{
  success: boolean;
  enabled: boolean;
  configured: boolean;
  quota: FreeNewsQuotaStatus;
}> {
  const response = await fetch("/api/news/quota");
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || `Erreur quota FreeNewsApi (${response.status})`);
  }
  return data;
}

export async function searchFreeNews(params: FreeNewsSearchParams): Promise<FreeNewsSearchResponse> {
  const url = new URL("/api/news/search", window.location.origin);
  if (params.in_title) url.searchParams.set("in_title", params.in_title);
  if (params.language) url.searchParams.set("language", params.language);
  if (params.country) url.searchParams.set("country", params.country);
  if (params.topic) url.searchParams.set("topic", params.topic);
  if (params.order_by) url.searchParams.set("order_by", params.order_by);
  if (params.published_after) url.searchParams.set("published_after", params.published_after);
  if (params.published_before) url.searchParams.set("published_before", params.published_before);
  if (params.cursor) {
    url.searchParams.set("cursor", params.cursor);
  } else if (typeof params.offset === "number") {
    url.searchParams.set("offset", String(params.offset));
  }
  if (typeof params.limit === "number") {
    url.searchParams.set("limit", String(params.limit));
  }
  if (params.refresh) {
    url.searchParams.set("refresh", "true");
  }

  const response = await fetch(url.pathname + url.search);
  const data = (await response.json()) as FreeNewsSearchResponse;
  if (!response.ok || !data.success) {
    throw new Error(data?.error || `Erreur de recherche FreeNewsApi (HTTP ${response.status}).`);
  }
  return data;
}

export async function hydrateFreeNewsDetails(
  uuids: string[],
  refresh = false
): Promise<FreeNewsDetailsResponse> {
  const cleanUuids = uuids.map((u) => u.trim()).filter(Boolean).slice(0, 10);
  if (cleanUuids.length === 0) {
    throw new Error("Sélectionnez au moins un article FreeNewsApi à importer.");
  }

  const response = await fetch("/api/news/details", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ uuids: cleanUuids, refresh }),
  });
  const data = (await response.json()) as FreeNewsDetailsResponse;
  if (!response.ok || !data.success) {
    throw new Error(data?.error || `Erreur d'hydratation FreeNewsApi (HTTP ${response.status}).`);
  }
  return data;
}

export interface FreeNewsStoryEnrichActionResult {
  success: boolean;
  queryResult: ReturnType<typeof buildFreeNewsInTitleQuery>;
  enrichedStory: RankedNewsItem;
  dossiers: StructuredNewsDossier[];
  quota: FreeNewsQuotaStatus | null;
  mergedSourcesCount: number;
  corroboratingFacts: string[];
  verifiedDates: string[];
  verifiedNumericSpans: string[];
  whoWhatWhySummary: string;
  excludedThumbnailsCount: number;
  notice?: string;
}

/**
 * Enriches an existing RSS story with up to 3 corroborating FreeNewsApi dossiers
 * using a deterministic `in_title` query (<= 5 tokens, > 1 char), respecting server
 * throttling, TTL cache, `<UNTRUSTED_SOURCE_DATA>` quarantine, and P0-A thumbnail stripping.
 */
export async function enrichRssStoryWithFreeNews(
  story: RankedNewsItem,
  options: {
    language?: string;
    maxCorroborating?: number;
    refresh?: boolean;
  } = {}
): Promise<FreeNewsStoryEnrichActionResult> {
  const maxCorroborating = Math.min(3, Math.max(1, Math.floor(options.maxCorroborating ?? 3)));
  const queryResult = buildFreeNewsInTitleQuery(story.title, {
    maxTokens: 5,
    stripStopWords: true,
    excludedThumbnailsCount: story.image ? 1 : 0,
  });

  if (!queryResult.query) {
    return {
      success: false,
      queryResult,
      enrichedStory: { ...story, image: undefined, licenseValidated: false },
      dossiers: [],
      quota: null,
      mergedSourcesCount: 0,
      corroboratingFacts: [],
      verifiedDates: [],
      verifiedNumericSpans: [],
      whoWhatWhySummary: "",
      excludedThumbnailsCount: queryResult.excludedThumbnailsCount,
      notice: "Titre insuffisant pour construire une requête in_title pertinente.",
    };
  }

  const searchRes = await searchFreeNews({
    in_title: queryResult.query,
    language: options.language || "fr",
    order_by: "recent",
    limit: 6,
    refresh: options.refresh,
  });

  if (!searchRes.configured) {
    return {
      success: false,
      queryResult,
      enrichedStory: { ...story, image: undefined, licenseValidated: false },
      dossiers: [],
      quota: searchRes.quota,
      mergedSourcesCount: 0,
      corroboratingFacts: [],
      verifiedDates: [],
      verifiedNumericSpans: [],
      whoWhatWhySummary: "",
      excludedThumbnailsCount: queryResult.excludedThumbnailsCount,
      notice: "FreeNewsApi non configuré — ajoutez FREENEWSAPI_KEY dans .env.",
    };
  }

  const candidateUuids = searchRes.items
    .map((item) => item.uuid)
    .filter(Boolean)
    .slice(0, maxCorroborating);

  if (candidateUuids.length === 0) {
    return {
      success: true,
      queryResult,
      enrichedStory: { ...story, image: undefined, licenseValidated: false },
      dossiers: [],
      quota: searchRes.quota,
      mergedSourcesCount: 0,
      corroboratingFacts: [],
      verifiedDates: [],
      verifiedNumericSpans: [],
      whoWhatWhySummary: "",
      excludedThumbnailsCount: queryResult.excludedThumbnailsCount,
      notice: `Aucun article corroborant trouvé pour « ${queryResult.query} ».`,
    };
  }

  const detailsRes = await hydrateFreeNewsDetails(candidateUuids, Boolean(options.refresh));
  const dossiers = detailsRes.dossierCandidates || detailsRes.articles || [];
  const merged = enrichStoryWithFreeNewsDossiers({
    story,
    dossiers,
    excludedThumbnailsCount: queryResult.excludedThumbnailsCount,
  });

  return {
    success: true,
    queryResult: {
      ...queryResult,
      excludedThumbnailsCount: merged.excludedThumbnailsCount,
    },
    enrichedStory: merged.enrichedStory,
    dossiers,
    quota: detailsRes.quota || searchRes.quota,
    mergedSourcesCount: merged.mergedSourcesCount,
    corroboratingFacts: merged.corroboratingFacts,
    verifiedDates: merged.verifiedDates,
    verifiedNumericSpans: merged.verifiedNumericSpans,
    whoWhatWhySummary: merged.whoWhatWhySummary,
    excludedThumbnailsCount: merged.excludedThumbnailsCount,
    notice: `${merged.mergedSourcesCount} source(s) FreeNewsApi intégrée(s) (miniatures éditeur retirées : ${merged.excludedThumbnailsCount}).`,
  };
}

