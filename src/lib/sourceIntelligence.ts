import type {
  ClusterArticle,
  NewsGroupItem,
  SourceAccessStatus,
  SourceTier,
} from "../types/index.ts";

const AGGREGATOR_HOSTS = new Set([
  "news.google.com",
  "news.yahoo.com",
  "fr.news.yahoo.com",
  "flipboard.com",
  "msn.com",
  "www.msn.com",
]);

const OFFICIAL_DOMAIN_SUFFIXES = [
  ".gouv.fr",
  ".europa.eu",
];

const OFFICIAL_DOMAINS = new Set([
  "vie-publique.fr",
  "service-public.fr",
  "insee.fr",
  "banque-france.fr",
  "assemblee-nationale.fr",
  "senat.fr",
  "conseil-constitutionnel.fr",
  "elysee.fr",
  "arcom.fr",
  "cnil.fr",
  "ansm.sante.fr",
  "courdescomptes.fr",
  "legifrance.gouv.fr",
  "ec.europa.eu",
  "europarl.europa.eu",
  "ecb.europa.eu", // Audit note: institutional press/RSS host tiering only (live ECB Data Portal API not implemented yet)
  "consilium.europa.eu",
]);

const INDEPENDENT_PRESS_HOSTS = new Set([
  "lemonde.fr",
  "francetvinfo.fr",
  "franceinfo.fr",
  "france24.com",
  "bfmtv.com",
  "lefigaro.fr",
  "liberation.fr",
  "lesechos.fr",
  "latribune.fr",
  "mediapart.fr",
  "la-croix.com",
  "ouest-france.fr",
  "rfi.fr",
  "touteleurope.eu",
  "numerama.com",
  "next.ink",
  "contexte.com",
  "publicsenat.fr",
  "lcp.fr",
  "arte.tv",
  "afp.com",
  "reuters.com",
]);

const PAYWALL_TEXT_PATTERNS: RegExp[] = [
  /cet article est r[ée]serv[ée] aux abonn[ée]s/i,
  /contenu r[ée]serv[ée] aux abonn[ée]s/i,
  /lecture r[ée]serv[ée]e aux abonn[ée]s/i,
  /d[ée]j[àa]\s+abonn[ée]\s*\?/i,
  /abonnez-vous pour lire la suite/i,
  /pour lire la suite.*abonne/i,
  /article payant/i,
  /subscribe to read the full/i,
  /subscribers only/i,
  /\[abonn[ée]s\]/i,
];

const WIRE_ECHO_PATTERNS: Array<{ agency: string; pattern: RegExp }> = [
  { agency: "AFP", pattern: /(?:avec|d['’]apr[eè]s|selon|source\s*:)\s*afp|\(\s*afp\s*\)/i },
  { agency: "Reuters", pattern: /(?:avec|d['’]apr[eè]s|selon|source\s*:)\s*reuters|\(\s*reuters\s*\)/i },
];

export function extractNormalizedHost(rawUrl?: string | null): string {
  if (!rawUrl) return "";
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.replace(/^(?:www|m|amp|rss|feeds)\./, "");
  } catch {
    return "";
  }
}

export function isOfficialInstitutionalDomain(rawUrlOrHost?: string | null): boolean {
  if (!rawUrlOrHost) return false;
  const host = rawUrlOrHost.includes("://")
    ? extractNormalizedHost(rawUrlOrHost)
    : rawUrlOrHost.toLowerCase().replace(/^(?:www|m|amp)\./, "");
  if (!host) return false;
  if (OFFICIAL_DOMAINS.has(host)) return true;
  if (OFFICIAL_DOMAIN_SUFFIXES.some((suffix) => host.endsWith(suffix) || `.${host}`.endsWith(suffix))) {
    return true;
  }
  for (const domain of OFFICIAL_DOMAINS) {
    if (host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export function isAggregatorSource(sourceName?: string | null, link?: string | null): boolean {
  const host = extractNormalizedHost(link);
  if (host && (AGGREGATOR_HOSTS.has(host) || host.endsWith(".news.google.com"))) {
    return true;
  }
  const cleanName = (sourceName || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return (
    cleanName.includes("google actualites") ||
    cleanName.includes("google news") ||
    cleanName.includes("yahoo actualites") ||
    cleanName === "msn"
  );
}

export function normalizeCanonicalPublisher(
  sourceName?: string | null,
  link?: string | null,
  sourceId?: string | null
): string {
  const host = extractNormalizedHost(link);
  if (isAggregatorSource(sourceName, link)) {
    return "google-news";
  }

  if (host) {
    if (host === "lemonde.fr" || host.endsWith(".lemonde.fr")) return "lemonde";
    if (
      host === "francetvinfo.fr" ||
      host.endsWith(".francetvinfo.fr") ||
      host === "franceinfo.fr" ||
      host.endsWith(".franceinfo.fr")
    ) {
      return "franceinfo";
    }
    if (host === "bfmtv.com" || host.endsWith(".bfmtv.com")) return "bfmtv";
    if (host === "france24.com" || host.endsWith(".france24.com")) return "france24";
    if (host === "touteleurope.eu" || host.endsWith(".touteleurope.eu")) return "touteleurope";
    if (host === "numerama.com" || host.endsWith(".numerama.com")) return "numerama";
    if (isOfficialInstitutionalDomain(host)) {
      return host;
    }
    return host;
  }

  const clean = (sourceName || sourceId || "unknown")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .trim();

  if (clean.includes("le monde")) return "lemonde";
  if (clean.includes("franceinfo") || clean.includes("france info")) return "franceinfo";
  if (clean.includes("bfm")) return "bfmtv";
  if (clean.includes("france 24") || clean.includes("france24")) return "france24";
  if (clean.includes("toute l'europe") || clean.includes("touteleurope")) return "touteleurope";
  if (clean.includes("numerama")) return "numerama";
  if (clean.includes("vie publique") || clean.includes("vie-publique")) return "vie-publique.fr";
  if (clean.includes("insee")) return "insee.fr";
  if (clean.includes("banque de france")) return "banque-france.fr";

  const slug = clean
    .replace(/\b(la une|fil continu|economie|eco|conso|tech|web|pixels|societe|international|europe|france|rss|feed)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return slug || "unknown";
}

export function classifySourceTier(params: {
  sourceName?: string | null;
  link?: string | null;
  sourceId?: string | null;
  sourceProvider?: string | null;
  explicitTier?: SourceTier;
}): SourceTier {
  if (params.explicitTier) return params.explicitTier;

  if (isAggregatorSource(params.sourceName, params.link)) {
    return "aggregator";
  }

  const host = extractNormalizedHost(params.link);
  const canonical = normalizeCanonicalPublisher(params.sourceName, params.link, params.sourceId);

  if (
    isOfficialInstitutionalDomain(host) ||
    isOfficialInstitutionalDomain(canonical) ||
    /^(vie-publique|insee|service-public|banque-france|assemblee-nationale|senat)/i.test(
      params.sourceId || ""
    )
  ) {
    return "official";
  }

  if (
    INDEPENDENT_PRESS_HOSTS.has(host) ||
    ["lemonde", "franceinfo", "france24", "bfmtv", "touteleurope", "numerama"].includes(canonical)
  ) {
    return "independent_press";
  }

  if (
    params.sourceProvider === "worldnews" ||
    params.sourceProvider === "mediastack" ||
    params.sourceProvider === "freenewsapi"
  ) {
    return "licensed_api";
  }

  if (params.sourceProvider === "rss") {
    return "rss_feed";
  }

  return "press";
}

export function detectWireSyndication(text?: string | null): {
  isWireEcho: boolean;
  wireAgency?: string;
} {
  if (!text) return { isWireEcho: false };
  for (const entry of WIRE_ECHO_PATTERNS) {
    if (entry.pattern.test(text)) {
      return { isWireEcho: true, wireAgency: entry.agency };
    }
  }
  return { isWireEcho: false };
}

export function detectPaywallSignals(params: {
  status?: number;
  html?: string;
  extractedText?: string;
  url?: string;
  isAccessibleForFree?: boolean | null;
  contentTierMeta?: string | null;
}): {
  isPaywalled: boolean;
  accessStatus: SourceAccessStatus;
  reason?: string;
} {
  const status = params.status ?? 200;
  const extractedLen = (params.extractedText || "").trim().length;

  if (status === 402 || status === 403 || status === 451) {
    return {
      isPaywalled: true,
      accessStatus: "paywalled",
      reason: `Accès restreint par l'éditeur (HTTP ${status})`,
    };
  }

  if (params.isAccessibleForFree === false) {
    return {
      isPaywalled: true,
      accessStatus: "paywalled",
      reason: "Métadonnée JSON-LD isAccessibleForFree=false",
    };
  }

  const tier = (params.contentTierMeta || "").trim().toLowerCase();
  if (tier === "locked" || tier === "subscribers" || tier === "subscriber" || tier === "metered") {
    return {
      isPaywalled: true,
      accessStatus: "paywalled",
      reason: `Balise éditeur article:content_tier=${tier}`,
    };
  }

  const html = params.html || "";
  if (/"isAccessibleForFree"\s*:\s*(?:false|"false")/i.test(html)) {
    return {
      isPaywalled: true,
      accessStatus: "paywalled",
      reason: "Déclaration structurée isAccessibleForFree=false",
    };
  }

  const matchedText = `${params.extractedText || ""}\n${html.replace(/<[^>]+>/g, " ").slice(0, 6000)}`;
  const hasPaywallCopy = PAYWALL_TEXT_PATTERNS.some((re) => re.test(matchedText));
  if (hasPaywallCopy && extractedLen < 900) {
    return {
      isPaywalled: true,
      accessStatus: "paywalled",
      reason: "Mur d'abonnement détecté dans le contenu public (aucun contournement effectué)",
    };
  }

  if (isOfficialInstitutionalDomain(params.url)) {
    return {
      isPaywalled: false,
      accessStatus: "official",
    };
  }

  return {
    isPaywalled: false,
    accessStatus: "readable",
  };
}

function jaccardTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2)
  );
}

function isNearVerbatimDuplicate(aText: string, bText: string): boolean {
  const aSet = jaccardTokens(aText);
  const bSet = jaccardTokens(bText);
  if (aSet.size < 4 || bSet.size < 4) return false;
  let intersection = 0;
  for (const token of aSet) {
    if (bSet.has(token)) intersection += 1;
  }
  const union = aSet.size + bSet.size - intersection;
  return union > 0 && intersection / union >= 0.88;
}

export interface ClusterIndependenceAnalysis {
  independentSourceCount: number;
  independentPublishers: string[];
  hasOfficialSource: boolean;
  wireEchoCount: number;
  paywalledCount: number;
  readableCount: number;
  independenceScore: number;
  accessStatus: SourceAccessStatus;
  isPaywalled: boolean;
  canonicalPublisher: string;
  sourceTier: SourceTier;
}

export function analyzeClusterIndependence(
  cluster: ClusterArticle[],
  representative?: {
    source?: string;
    link?: string;
    sourceId?: string;
    sourceProvider?: string;
    title?: string;
    contentSnippet?: string;
    text?: string;
    accessStatus?: SourceAccessStatus;
    isPaywalled?: boolean;
  }
): ClusterIndependenceAnalysis {
  const entries = cluster.length > 0
    ? cluster
    : representative
      ? [
          {
            title: representative.title || "",
            link: representative.link || "",
            source: representative.source || "Inconnu",
            sourceId: representative.sourceId,
            sourceProvider: (representative.sourceProvider as ClusterArticle["sourceProvider"]) || "rss",
            pubDate: new Date().toISOString(),
            accessStatus: representative.accessStatus,
            isPaywalled: representative.isPaywalled,
          },
        ]
      : [];

  const independentPublishersSet = new Set<string>();
  const nonAggregatorTexts: string[] = [];
  let hasOfficialSource = false;
  let wireEchoCount = 0;
  let paywalledCount = 0;
  let readableCount = 0;

  for (const entry of entries) {
    const canonical =
      entry.canonicalPublisher ||
      normalizeCanonicalPublisher(entry.source, entry.link, entry.sourceId);
    const tier =
      entry.sourceTier ||
      classifySourceTier({
        sourceName: entry.source,
        link: entry.link,
        sourceId: entry.sourceId,
        sourceProvider: entry.sourceProvider,
      });

    if (tier === "official") {
      hasOfficialSource = true;
    }

    const entryPaywalled = Boolean(
      entry.isPaywalled ||
        entry.accessStatus === "paywalled" ||
        PAYWALL_TEXT_PATTERNS.some((re) => re.test(entry.title || ""))
    );
    if (entryPaywalled) {
      paywalledCount += 1;
    } else if (tier !== "aggregator") {
      readableCount += 1;
    }

    if (tier === "aggregator") {
      continue;
    }

    const combinedEntryText = entry.title || "";
    const wire = detectWireSyndication(combinedEntryText);
    const isVerbatim =
      nonAggregatorTexts.length > 0 &&
      nonAggregatorTexts.some((prev) => isNearVerbatimDuplicate(prev, combinedEntryText));

    if (entry.isSyndicated || wire.isWireEcho || isVerbatim) {
      if (independentPublishersSet.size > 0 && !independentPublishersSet.has(canonical)) {
        wireEchoCount += 1;
        continue;
      }
    }

    independentPublishersSet.add(canonical);
    nonAggregatorTexts.push(combinedEntryText);
  }

  // Fallback if cluster contained only aggregators
  const independentPublishers = Array.from(independentPublishersSet);
  const independentSourceCount = Math.max(1, independentPublishers.length);

  const repCanonical = normalizeCanonicalPublisher(
    representative?.source || entries[0]?.source,
    representative?.link || entries[0]?.link,
    representative?.sourceId || entries[0]?.sourceId
  );
  const repTier = classifySourceTier({
    sourceName: representative?.source || entries[0]?.source,
    link: representative?.link || entries[0]?.link,
    sourceId: representative?.sourceId || entries[0]?.sourceId,
    sourceProvider: representative?.sourceProvider || entries[0]?.sourceProvider,
  });

  const repTextLen = (representative?.text || "").trim().length;
  const repPaywallSignal = detectPaywallSignals({
    status: 200,
    extractedText: representative?.text || representative?.contentSnippet || representative?.title || "",
    url: representative?.link || entries[0]?.link,
  });
  const isPaywalled = Boolean(
    representative?.isPaywalled ||
      representative?.accessStatus === "paywalled" ||
      (readableCount === 0 && paywalledCount > 0) ||
      (repPaywallSignal.isPaywalled && readableCount === 0)
  );

  let accessStatus: SourceAccessStatus = "partial_rss";
  if (isPaywalled) {
    accessStatus = "paywalled";
  } else if (hasOfficialSource || repTier === "official") {
    accessStatus = "official";
  } else if (repTextLen >= 250 || representative?.sourceProvider === "worldnews") {
    accessStatus = "api_fulltext";
  } else if (readableCount > 0) {
    accessStatus = "readable";
  }

  const independenceScore = Number(
    Math.min(
      10,
      independentSourceCount * 2 +
        (hasOfficialSource ? 1.5 : 0) +
        (readableCount > 0 ? 0.5 : 0) -
        (isPaywalled ? 1.25 : 0) -
        Math.min(1, wireEchoCount * 0.25)
    ).toFixed(2)
  );

  return {
    independentSourceCount,
    independentPublishers,
    hasOfficialSource,
    wireEchoCount,
    paywalledCount,
    readableCount,
    independenceScore,
    accessStatus,
    isPaywalled,
    canonicalPublisher: repCanonical,
    sourceTier: repTier,
  };
}

export function selectPreferredClusterArticle(
  cluster: ClusterArticle[],
  fallback?: ClusterArticle
): ClusterArticle | undefined {
  const candidates = cluster.length > 0 ? cluster : fallback ? [fallback] : [];
  if (candidates.length === 0) return undefined;

  const scoreCandidate = (art: ClusterArticle): number => {
    const tier =
      art.sourceTier ||
      classifySourceTier({
        sourceName: art.source,
        link: art.link,
        sourceId: art.sourceId,
        sourceProvider: art.sourceProvider,
      });
    const isAgg = tier === "aggregator";
    const isPay = Boolean(art.isPaywalled || art.accessStatus === "paywalled");
    let score = 0;
    if (tier === "official") score += 40;
    else if (tier === "independent_press") score += 25;
    else if (tier === "licensed_api" || tier === "press") score += 20;
    else if (tier === "rss_feed") score += 15;
    if (!isAgg) score += 20;
    if (!isPay) score += 30;
    if (art.isSyndicated) score -= 5;
    return score;
  };

  return [...candidates].sort((a, b) => scoreCandidate(b) - scoreCandidate(a))[0];
}

export function buildCorroborationSummaryFr(item: Pick<
  NewsGroupItem,
  "sourceCount" | "independentSourceCount" | "hasOfficialSource" | "accessStatus" | "isPaywalled" | "wireEchoCount"
>): string {
  const independent = item.independentSourceCount ?? item.sourceCount ?? 1;
  const parts: string[] = [];
  if (item.hasOfficialSource || item.accessStatus === "official") {
    parts.push("Source officielle incluse");
  }
  if (independent > 1) {
    parts.push(`Corroboré par ${independent} médias indépendants`);
  } else {
    parts.push("Source unique (à recouper si sensible)");
  }
  if ((item.wireEchoCount ?? 0) > 0) {
    parts.push(`${item.wireEchoCount} reprise(s) d'agence`);
  }
  if (item.accessStatus === "paywalled" || item.isPaywalled) {
    parts.push("Accès abonnés (paywalled)");
  }
  return parts.join(" · ");
}
