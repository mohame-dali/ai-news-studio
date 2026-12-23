import {
  ArticleSourceData,
  BroadcastNewsCategory,
  CameraMovement,
  Config,
  EditionBroadcastStyle,
  EditionMediaDeduplicationWarning,
  EditorialBeats,
  EditorialFormatId,
  EditorialIntelligenceBundle,
  EditorialLayoutMode,
  EditorialNarrativeBeatRole,
  EditorialReasoningAnalysis,
  HybridEditorialFormatMode,
  ManuscriptType,
  MediaAsset,
  MediaAssetType,
  MediaOrientation,
  MediaProviderId,
  Mood,
  NewsCategory,
  NewsSceneSpec,
  PersistedExtractedFact,
  ResolvedStoryFormat,
  ScriptProvenance,
  ScriptQualityCheck,
  SegmentDirectorCue,
  SegmentSlotType,
  SegmentType,
  SourceAccessStatus,
  SourceTier,
  StoryFormatDecision,
  StoryVisualArchetype,
  StoryVisualPlan,
  Tab,
  TabSourceMetadata,
  TextPlacement,
} from "@/types";
import {
  ExtractedFact,
  extractFactsWithOllama,
  OLLAMA_NARRATIVE_CLIENT_TIMEOUT_MS,
  OllamaCancelledError,
  requestOllamaJsonGenerate,
  sanitizeSpokenFrenchSentence,
  synthesizeExplanatoryNarrativeWithOllama,
  UNTRUSTED_DATA_INSTRUCTION,
  wrapUntrustedData,
} from "@/services/ollamaClient";
import { extractPass1FactLedger } from "./scriptEngine/pass1FactLedger";
import { generatePass2BroadcastScript } from "./scriptEngine/pass2BroadcastScript";
import {
  buildSlotsFromSegments,
  evaluateScriptRichness,
  runPostPass2ScriptPipeline,
} from "./scriptEngine/scriptRichnessAdapter";
import {
  DURATION_PRESETS,
  EDITORIAL_RULES_PROMPT,
  WORDS_PER_SECOND,
  getSpeechWordsPerSecond,
  isSensitiveTopic,
} from "./constants";
import { resolveDefaultOllamaModel } from "@/config/ollamaConfig";
import {
  fetchMediaCollectionForSegments,
  fetchSubBeatMediaForSegments,
  MediaResult,
} from "@/services/mediaService";
import {
  buildFactGroundedFallbackScript,
  evaluateScriptQuality,
  GENERIC_BOILERPLATE_FILLER_REGEX,
  isRedundantEditorialText,
} from "@/lib/editorialVerifier";
import {
  analyzeEditorialResearch,
  buildDirectorCueForSegment,
  buildEditorialIntelligenceBundle,
  buildHighRetentionStoryBeats,
  buildTraceableResearchDossier,
  composeNaturalSpokenBeat,
  countSpokenWords,
  hasManualScriptEdits,
  recomputeTabEditorialIntelligence,
  type TraceableResearchDossier,
  validateSynthesizedNarrative,
} from "@/lib/editorialIntelligence";
import {
  extractSafeTopicTitle,
  isCompleteFrenchSentence,
  trimAtWordBoundary,
  trimFrenchSentenceSafely,
} from "@/lib/frenchSentenceUtils";
import { routeSemanticSceneForSegment } from "@/lib/mediaFit";
import {
  attachAdvisoryVisualPlanToSegments,
  buildMultiStepCausalWhiteboardScene,
  buildStoryVisualPlan,
  classifyStoryVisualArchetype,
  isGeoConflictIncidentText,
} from "@/lib/visualDirector";
import {
  extractBigNumberFromText,
  extractVerifiedChartSpec,
  extractVerifiedTimelineSpec,
  resolveGeoPairFromText,
} from "@/lib/visualExtractors";
import {
  evaluateScriptGenerationReadiness,
  type ScriptGenerationReadiness,
} from "./editorialGate.ts";
import { fnv1a64Hex, stableStringify } from "./contentHash.ts";
import { invalidateSegmentAudioDuration } from "@/lib/manuscriptProcessor";

export const PAYWALL_PARTIAL_WARNING =
  "Contenu partiel (source protégée / extrait RSS) — vérification manuelle requise";

export interface ScrapeArticleResult {
  ok: boolean;
  status: number;
  errorCode?: string;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  paywallReason?: string;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  extractionMethod?:
    | "readability"
    | "json-ld"
    | "dom-paragraphs"
    | "meta-fallback"
    | "worldnews-extract"
    | "worldnews-api";
  title?: string;
  content?: string;
  image?: string;
  publisher?: string;
  author?: string;
  pubdate?: string;
  url: string;
  message?: string;
}

/**
 * Queries /api/scrape-url without throwing on paywalls (402/403/451) or short scrapes
 * so callers (like editionBuilder.ts) can execute RSS snippet fallbacks.
 */
export async function scrapeArticleViaApi(targetUrl: string): Promise<ScrapeArticleResult> {
  const endpoint = `/api/scrape-url?url=${encodeURIComponent(targetUrl)}`;
  const response = await fetch(endpoint);

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok || (!data?.ok && !data?.success)) {
    const isPaywalled = Boolean(
      data?.isPaywalled ||
        data?.accessStatus === "paywalled" ||
        data?.errorCode === "PAYWALL_BLOCKED" ||
        response.status === 402 ||
        response.status === 403 ||
        response.status === 451
    );
    return {
      ok: false,
      status: data?.status || response.status,
      errorCode: data?.errorCode || (isPaywalled ? "PAYWALL_BLOCKED" : undefined),
      accessStatus: data?.accessStatus || (isPaywalled ? "paywalled" : undefined),
      isPaywalled,
      paywallReason: data?.paywallReason,
      canonicalPublisher: data?.canonicalPublisher,
      sourceTier: data?.sourceTier,
      url: targetUrl,
      title: data?.title,
      publisher: data?.publisher,
      pubdate: data?.pubdate,
      image: data?.image,
      message: data?.message || data?.error || `Code HTTP ${response.status} (${response.statusText})`,
    };
  }

  return {
    ok: true,
    status: response.status,
    extractionMethod: data.extractionMethod,
    accessStatus: data.accessStatus || (data.extractionMethod === "worldnews-extract" ? "api_fulltext" : "readable"),
    isPaywalled: Boolean(data.isPaywalled),
    canonicalPublisher: data.canonicalPublisher,
    sourceTier: data.sourceTier,
    title: data.title,
    content: data.content,
    image: data.image,
    publisher: data.publisher,
    author: data.author,
    pubdate: data.pubdate,
    url: data.url || targetUrl,
  };
}

/**
 * Scrapes a real web article using the Vite backend proxy /api/scrape-url
 */
async function scrapeRealArticle(targetUrl: string): Promise<{
  title: string;
  content: string;
  image?: string;
  publisher?: string;
  author?: string;
  pubdate?: string;
  url: string;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  paywallReason?: string;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  extractionMethod?:
    | "readability"
    | "json-ld"
    | "dom-paragraphs"
    | "meta-fallback"
    | "worldnews-extract"
    | "worldnews-api";
}> {
  const res = await scrapeArticleViaApi(targetUrl);
  if (!res.ok) {
    if (res.isPaywalled || res.accessStatus === "paywalled" || res.errorCode === "PAYWALL_BLOCKED") {
      throw new Error(
        `Article réservé aux abonnés (paywalled) — aucun contournement effectué. ${res.paywallReason || res.message || ""}`.trim()
      );
    }
    throw new Error(`Échec de l'extraction de l'article : ${res.message || `Code HTTP ${res.status}`}`);
  }
  if (!res.content || res.content.trim().length < 200) {
    throw new Error(
      res.message ||
        "Le texte extrait contient moins de 200 caractères. Collez manuellement le texte de l'article pour poursuivre."
    );
  }

  return {
    title: res.title || "Actualité Web",
    content: res.content,
    image: res.image,
    publisher: res.publisher,
    author: res.author,
    pubdate: res.pubdate,
    url: res.url,
    accessStatus: res.accessStatus,
    isPaywalled: res.isPaywalled,
    paywallReason: res.paywallReason,
    canonicalPublisher: res.canonicalPublisher,
    sourceTier: res.sourceTier,
    extractionMethod: res.extractionMethod,
  };
}

/**
 * Fetches real RSS items using the Vite backend proxy /api/fetch-rss
 */
async function fetchRealRss(rssUrl: string): Promise<{
  title: string;
  description: string;
  link: string;
  items: Array<{
    title: string;
    link: string;
    pubDate: string;
    content: string;
    contentSnippet: string;
    author?: string;
    image?: string;
  }>;
}> {
  const endpoint = `/api/fetch-rss?url=${encodeURIComponent(rssUrl)}`;
  const response = await fetch(endpoint);

  if (!response.ok) {
    let errorDetail = `Code HTTP ${response.status}`;
    try {
      const errJson = await response.json();
      if (errJson?.error) errorDetail = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(`Échec du chargement du flux RSS : ${errorDetail}`);
  }

  const data = await response.json();
  if (!data.success || !data.items || data.items.length === 0) {
    throw new Error(data.error || "Le flux RSS est valide mais ne contient aucun article récent.");
  }

  return data;
}

export interface GenerateManuscriptOptions {
  durationOption?: "court" | "standard" | "long";
  onProgress?: (message: string) => void;
  editorialFormat?: EditorialFormatId;
  broadcastStyle?: EditionBroadcastStyle;
  targetStoryWords?: number;
  claimsRequiringVerification?: string[];
  isFinalEditionStory?: boolean;
  storyFormatMode?: HybridEditorialFormatMode;
  storyNumber?: number;
  newsCategory?: NewsCategory;
  broadcastCategory?: BroadcastNewsCategory;
  pacingMode?: "deep-dive" | "flash" | "standard";
  includeColdOpenHook?: boolean;
  worldRoundupKicker?: string;
  isWorldRoundup?: boolean;
  worldRoundupHeadlines?: string[];
  worldRoundupDateStamp?: string;
  teaseStoryTitle?: string;
  includePunchyClosing?: boolean;
  orientation?: MediaOrientation;
  editorialLayoutMode?: EditorialLayoutMode;
  usedExactKeys?: Set<string>;
  usedNearKeys?: Set<string>;
  mediaProviders?: MediaProviderId[];
  signal?: AbortSignal;
  overrideArticle?: {
    title: string;
    content: string;
    publisher?: string;
    author?: string;
    pubdate?: string;
    eventDate?: string;
    url?: string;
    image?: string;
    extractionMethod?: ArticleSourceData["extractionMethod"];
    extractionWarning?: string;
    accessStatus?: SourceAccessStatus;
    isPaywalled?: boolean;
    paywallReason?: string;
    canonicalPublisher?: string;
    sourceTier?: SourceTier;
  };
}

const WIRE_OR_BRAND_FRANCE_RE =
  /\b(?:agence\s+france[-\s]?presse|afp|france\s*24|france\s*info|franceinfo|france\s*inter|france\s*tv|france\s*t[ée]l[ée]visions|rfi)\b/gi;

const FRANCE_MENTION_RE =
  /\b(?:france|fran[çc]ais(?:e|es)?|paris|[ée]lys[ée]e|matignon|assembl[ée]e\s+nationale|s[ée]nat|hexagone|lyon|marseille|toulouse|bordeaux|lille|nantes|strasbourg|rennes|nice|montpellier|normandie|bretagne|occitanie|[îi]le-de-france|bpi\s*france|sncf|edf|insee|banque\s+de\s+france|arcom|cnil)\b/i;

const INTERNATIONAL_GEO_RE =
  /\b(?:[ée]tats-unis|washington|maison\s+blanche|new\s+york|trump|chine|p[ée]kin|beijing|ta[ïi]wan|japon|tokyo|cor[ée]e|ukraine|kyiv|kiev|russie|moscou|kremlin|iran|t[ée]h[ée]ran|isra[ëe]l|gaza|liban|beyrouth|syrie|moyen-orient|proche-orient|afrique|asie|am[ée]rique|br[ée]sil|inde|australie|canada|royaume-uni|londres|allemagne|berlin|espagne|madrid|italie|rome|bruxelles|union\s+europ[ée]enne|otan|onu)\b/i;

export function storyInvolvesFrance(params: {
  title?: string;
  content?: string;
  facts?: Array<Pick<ExtractedFact, "fact" | "where">>;
  category?: NewsCategory | string;
  broadcastCategory?: BroadcastNewsCategory;
}): boolean {
  if (params.category === "france") return true;
  const parts = [
    params.title || "",
    params.content || "",
    ...(params.facts || []).map((f) => `${f.fact || ""} ${f.where || ""}`),
  ]
    .join(" ")
    .replace(WIRE_OR_BRAND_FRANCE_RE, " ");
  if (FRANCE_MENTION_RE.test(parts)) return true;
  if (
    params.broadcastCategory === "France" &&
    !INTERNATIONAL_GEO_RE.test(parts) &&
    params.category !== "international" &&
    params.category !== "europe"
  ) {
    return true;
  }
  return false;
}

export function resolveEffectiveBroadcastCategory(params: {
  requestedBroadcastCategory?: BroadcastNewsCategory;
  newsCategory?: NewsCategory;
  title?: string;
  content?: string;
  facts?: Array<Pick<ExtractedFact, "fact" | "where">>;
}): BroadcastNewsCategory | undefined {
  const involvesFrance = storyInvolvesFrance({
    title: params.title,
    content: params.content,
    facts: params.facts,
    category: params.newsCategory,
    broadcastCategory: params.requestedBroadcastCategory,
  });

  if (params.requestedBroadcastCategory) {
    if (params.requestedBroadcastCategory === "France" && !involvesFrance) {
      return "International";
    }
    return params.requestedBroadcastCategory;
  }

  if (params.newsCategory === "france") return involvesFrance ? "France" : "International";
  if (params.newsCategory === "europe") return "Europe";
  if (params.newsCategory === "international") return "International";
  if (params.newsCategory === "economie") return "Économie";

  if (!involvesFrance) {
    const corpus = [
      params.title || "",
      params.content || "",
      ...(params.facts || []).map((f) => `${f.fact || ""} ${f.where || ""}`),
    ]
      .join(" ")
      .replace(WIRE_OR_BRAND_FRANCE_RE, " ");
    if (INTERNATIONAL_GEO_RE.test(corpus)) {
      return "International";
    }
  } else if (params.title || params.content) {
    return "France";
  }

  return undefined;
}

function formatFrenchSourceDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }
  return trimmed;
}

function formatCategoryBadge(category?: BroadcastNewsCategory): string {
  switch (category) {
    case "France":
      return "FRANCE";
    case "Europe":
      return "EUROPE";
    case "International":
      return "INTERNATIONAL";
    case "Économie":
      return "ÉCONOMIE";
    case "À ne pas manquer":
      return "À NE PAS MANQUER";
    default:
      return "ACTU";
  }
}

function makeSlotLabel(storyNumber: number | undefined, category: BroadcastNewsCategory | undefined, slotName: string): string {
  const numStr = typeof storyNumber === "number" ? String(storyNumber).padStart(2, "0") : "01";
  return `${numStr} • ${formatCategoryBadge(category)} • ${slotName}`;
}

function estimateSpokenDuration(text: string, minSec: number, maxSec: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const estimated = words / WORDS_PER_SECOND + 0.55;
  return Math.round(Math.max(minSec, Math.min(maxSec, estimated)) * 10) / 10;
}

function pickHighlightWords(sentence: string): string[] {
  const tokens = sentence
    .split(/\s+/)
    .map((t) => t.replace(/[.,!?;:«»"()]/g, ""))
    .filter((t) => t.length >= 4 || /^\d+/.test(t));
  const numeric = tokens.filter((t) => /\d/.test(t));
  const longest = [...tokens].sort((a, b) => b.length - a.length);
  return Array.from(new Set([...numeric, ...longest])).slice(0, 3);
}

interface SynthesizedTikTokBeats {
  hook: string;
  hookVariants: string[];
  beats: EditorialBeats;
  flashLines: [string, string];
  closing: string;
  generatorMode: "ollama" | "deterministic";
  fallbackUsed: boolean;
  fallbackReason?: string;
}

function normalizeHookKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function isHollowDiagnosticFallbackText(text?: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return true;
  const normalized = clean
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (GENERIC_BOILERPLATE_FILLER_REGEX.test(normalized)) return true;
  return /^(?:Contexte limité aux éléments immédiatement confirmés|Les sources décrivent les faits établis|Les sources disponibles ne précisent pas|Impact direct non encore chiffré|Aucune prochaine échéance chiffrée|Aucun angle secondaire supplémentaire|Plusieurs points restent contestés ou en attente|Information vérifiée par la rédaction|Les autorités (?:poursuivent|maintiennent))/i.test(
    clean
  );
}

function buildConciseWhiteboardLabel(rawText: string, prefix?: string): string {
  const clean = (rawText || "").replace(/\s+/g, " ").trim();
  if (!clean) return prefix ? prefix.replace(/[:\s]+$/, "") : "Point clé";
  const prefixWords = prefix ? prefix.trim().split(/\s+/).filter(Boolean).length : 0;
  const maxContentWords = Math.max(2, 6 - prefixWords);
  const words = clean
    .replace(/[.?!…]+$/g, "")
    .split(/\s+/)
    .filter(Boolean);
  // Prefer a short trailing/salient slice when text is long so it never echoes the opening prefix of bottom captions
  const sliceWords =
    words.length > maxContentWords + 3
      ? words.slice(Math.max(0, words.length - maxContentWords))
      : words.slice(0, maxContentWords);
  const snippet = trimAtWordBoundary(sliceWords.join(" "), 32).replace(/…$/, "").trim();
  if (!snippet) return prefix ? prefix.replace(/[:\s]+$/, "") : "Point clé";
  return prefix ? `${prefix} ${snippet}` : snippet;
}

function jaccardBeatOverlap(a: string, b: string): number {
  const toksA = new Set(normalizeBeatOverlapKey(a));
  const toksB = new Set(normalizeBeatOverlapKey(b));
  if (toksA.size === 0 || toksB.size === 0) return 0;
  let shared = 0;
  for (const t of toksA) {
    if (toksB.has(t)) shared += 1;
  }
  const union = new Set([...toksA, ...toksB]).size;
  return union === 0 ? 0 : shared / union;
}

export function buildDeterministicHookVariants(params: {
  primaryHook: string;
  title: string;
  facts: ExtractedFact[];
  beats?: Partial<EditorialBeats>;
  teaseStoryTitle?: string;
  involvesFrance?: boolean;
}): string[] {
  const { primaryHook, title, facts, beats, teaseStoryTitle, involvesFrance = true } = params;
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (raw?: string) => {
    if (!raw || isHollowDiagnosticFallbackText(raw)) return;
    const cleaned = sanitizeSpokenFrenchSentence(raw, 15);
    if (!cleaned || !isCompleteFrenchSentence(cleaned)) return;
    const key = normalizeHookKey(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push(cleaned);
  };

  pushUnique(primaryHook);

  const safeTitle = extractSafeTopicTitle(title);

  // Angle 1: Magnitude / numeric figure
  const numberFact = facts.find((f) => f.number || /\d/.test(f.fact)) || facts[0];
  if (numberFact?.number) {
    pushUnique(
      safeTitle
        ? `${numberFact.number} : ${safeTitle}.`
        : numberFact.fact
    );
  }
  if (numberFact?.fact) {
    pushUnique(numberFact.fact);
  }

  // Angle 2: Direct impact / affected group
  if (beats?.pourLaFrance) {
    pushUnique(
      involvesFrance
        ? `En France : ${beats.pourLaFrance}`
        : beats.pourLaFrance
    );
  }

  // Angle 3: Attribution / causal / additional verified facts
  if (beats?.pourquoi) {
    pushUnique(`Pourquoi maintenant ? ${beats.pourquoi}`);
  }
  for (const fact of facts) {
    if (candidates.length >= 4) break;
    pushUnique(fact.fact);
    if (candidates.length < 4 && fact.who && !fact.fact.toLowerCase().includes(fact.who.toLowerCase())) {
      const fText = fact.fact.trim();
      pushUnique(`Selon ${fact.who}, ${fText.charAt(0).toLowerCase()}${fText.slice(1)}`);
    }
  }

  if (teaseStoryTitle) {
    const shortTopic = trimAtWordBoundary(extractSafeTopicTitle(teaseStoryTitle), 42).replace(/…$/, "");
    if (shortTopic) {
      const base = sanitizeSpokenFrenchSentence(facts[0]?.fact || title, 9).replace(/[.?!]+$/, "");
      if (base) {
        pushUnique(`${base} — et à suivre : ${shortTopic}.`);
      }
    }
  }

  // Grounded syntactic variations on sparse fixtures (never generic boilerplate)
  if (candidates.length < 3) {
    if (safeTitle) {
      pushUnique(safeTitle);
    }
    for (const fact of facts) {
      if (candidates.length >= 3) break;
      const clause = trimFrenchSentenceSafely(fact.fact, 9, { softSlack: 2, minWords: 4 });
      if (clause) pushUnique(clause);
      if (candidates.length < 3 && fact.who) {
        const fText = fact.fact.trim();
        pushUnique(`Selon ${fact.who}, ${fText.charAt(0).toLowerCase()}${fText.slice(1)}`);
      }
      if (candidates.length < 3 && fact.when && safeTitle) {
        pushUnique(`${safeTitle} (${fact.when}).`);
      }
    }
  }

  return candidates.slice(0, 3);
}

function normalizeBeatOverlapKey(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 4);
}

function isNearDuplicateBeatText(candidate: string, existingTexts: string[], threshold = 0.72): boolean {
  const candClean = (candidate || "").trim();
  if (!candClean) return false;
  const candNorm = candClean
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const candTokens = new Set(normalizeBeatOverlapKey(candClean));

  for (const prev of existingTexts) {
    const prevNorm = (prev || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (!prevNorm) continue;
    if (prevNorm === candNorm || prevNorm.includes(candNorm) || candNorm.includes(prevNorm)) {
      return true;
    }
    const prevTokens = new Set(normalizeBeatOverlapKey(prev));
    if (candTokens.size === 0 || prevTokens.size === 0) continue;
    let shared = 0;
    for (const tok of candTokens) {
      if (prevTokens.has(tok)) shared += 1;
    }
    const minTokens = Math.min(candTokens.size, prevTokens.size);
    const unionTokens = candTokens.size + prevTokens.size - shared;
    const score = minTokens >= 6 ? shared / minTokens : unionTokens > 0 ? shared / unionTokens : 0;
    if (score >= threshold) {
      return true;
    }
  }
  return false;
}

function findSupportingFactIdsForText(
  text: string,
  facts: PersistedExtractedFact[],
  maxIds = 2
): string[] {
  const cleanTokens = new Set(normalizeBeatOverlapKey(text));
  if (cleanTokens.size === 0 || facts.length === 0) return [];
  const rawNums = (text.match(/\b\d+(?:[.,]\d+)?\b/g) || []).map((n) => n.replace(",", "."));

  const scored = facts
    .map((f) => {
      if (!f.id) return { id: "", score: 0 };
      const factTokens = Array.from(
        new Set(
          normalizeBeatOverlapKey(
            [f.fact, f.who, f.where, f.quote].filter(Boolean).join(" ")
          )
        )
      );
      const tokenMatches = factTokens.filter((t) => cleanTokens.has(t)).length;
      const factNums = ([f.fact, f.number, ...(f.numbers || [])]
        .filter(Boolean)
        .join(" ")
        .match(/\b\d+(?:[.,]\d+)?\b/g) || []).map((n) => n.replace(",", "."));
      const numMatches = rawNums.filter((n) => factNums.includes(n)).length;
      const score = tokenMatches + numMatches * 2;
      const qualifies = tokenMatches >= 2 || (numMatches >= 1 && tokenMatches >= 1);
      return { id: f.id, score: qualifies ? score : 0 };
    })
    .filter((entry) => entry.id && entry.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, maxIds).map((entry) => entry.id);
}

async function synthesizeTikTokStoryBeats(params: {
  title: string;
  facts: PersistedExtractedFact[];
  sourceArticle?: ArticleSourceData;
  isSensitive: boolean;
  broadcastCategory?: BroadcastNewsCategory;
  teaseStoryTitle?: string;
  reasoning?: EditorialReasoningAnalysis;
  dossier?: TraceableResearchDossier;
  storyFormatMode?: HybridEditorialFormatMode;
  signal?: AbortSignal;
}): Promise<SynthesizedTikTokBeats> {
  const {
    title,
    facts,
    sourceArticle,
    isSensitive,
    broadcastCategory,
    teaseStoryTitle,
    reasoning,
    dossier,
    storyFormatMode = "AUTO",
    signal: externalSignal,
  } = params;

  const effectiveDossier =
    dossier ||
    buildTraceableResearchDossier({
      title,
      publisher: sourceArticle?.publisher,
      pubdate: sourceArticle?.pubdate,
      isSensitive,
      sourceArticle,
      facts,
    });
  const effectiveReasoning =
    reasoning ||
    analyzeEditorialResearch(effectiveDossier, {
      editorialFormat: "LE_JOUR_EN_CLAIR",
      storyFormatMode,
    });

  const resolvedFormat =
    effectiveReasoning.narrativePlan.formatDecision?.resolvedFormat ||
    effectiveReasoning.narrativePlan.recommendedFormatHint;

  const factsSummary = (effectiveReasoning.traceableFacts || facts)
    .map(
      (f, idx) =>
        `[${f.id || `fact-${idx + 1}`}] ${f.fact}${f.number ? ` [Chiffre: ${f.number}]` : ""}${f.where ? ` [Lieu: ${f.where}]` : ""}${f.when ? ` [Date: ${f.when}]` : ""}`
    )
    .join("\n");

  const causalLines = effectiveReasoning.causalAnalysis.links
    .map((l) => `- [${l.status}] ${l.mechanism}`)
    .join("\n");

  const reasoningContext = `\nRaisonnement éditorial vérifié :
- Format retenu : ${resolvedFormat === "EXPLAINER" ? "DÉCRYPTAGE (EXPLAINER)" : "BRÈVE JT (DAILY_NEWS — court, direct, sans développement explicatif artificiel)"}
- Fait central : ${effectiveReasoning.centralStory.mostImportantFact}
- Contexte & mécanisme (respecte le statut corrélation/hypothèse/fait) : ${effectiveReasoning.causalAnalysis.plainMechanismSummary}
${causalLines ? `- Liens causaux analysés :\n${causalLines}` : ""}
- Impact public : ${effectiveReasoning.consequencesAndImpact.mechanismToPublicImpact}
- Limites / suite : ${effectiveReasoning.uncertaintyAndNextSteps.nextStepsSummary}`;

  const teaseHint = teaseStoryTitle
    ? `Tu peux optionnellement évoquer en boucle ouverte ce sujet final : ${wrapUntrustedData("tease_title", teaseStoryTitle)}.`
    : "";

  const prompt = `Tu es rédacteur en chef et réalisateur d'un JT TikTok quotidien français ("LE JOUR EN CLAIR").
Rédige des phrases ORALES en français actif, direct, ${resolvedFormat === "EXPLAINER" ? "explicatif" : "concis et factuel"} et calibré pour la voix off.
${UNTRUSTED_DATA_INSTRUCTION}
RÈGLES STRICTES :
- N'invente AUCUN fait, chiffre, date ou conséquence absent des faits ci-dessous.
- Distingue clairement fait confirmé, explication officielle, corrélation et hypothèse : ne transforme pas une corrélation en causalité certaine.
- Ouverture géo-ancrée : lorsqu'un lieu vérifié figure dans les faits, amorce le récit par un repère géographique net ("En Ukraine, ...", "À Washington, ...", "En Israël, ...").
- Cadence broadcast (TTS) : alterne une phrase factuelle dense (10 à 16 mots) avec une phrase courte et percutante (3 à 6 mots, ex. "Sans donner de date.", "C'est une première.", "Le vote a lieu aujourd'hui."), sans subordonnées empilées.
- Zéro formule de bienvenue ou d'intro robotique ("Voici les 5 informations à retenir aujourd'hui", "Bonjour").
- Zéro transition creuse ("en effet", "par ailleurs", "il est à noter que").
- Évite toute répétition entre "hook", "quoi", "pourquoi" et "pourLaFrance".
${resolvedFormat === "DAILY_NEWS" ? '- Format BRÈVE JT : cadence 2 à 3 phrases courtes et denses (ancrage géo + fait/chiffre vérifié + conséquence ou statut net) ; laisse "pourquoi" vide ("") si aucune cause vérifiée ne figure dans les faits.' : ""}
- Accroche ("hook") : ultra-courte (8 à 12 mots maximum, ~3s à l'oral), basée sur le chiffre le plus marquant, la tension ou la conséquence directe. ${teaseHint}
- Propose aussi "hookVariants" : exactement 3 variantes distinctes d'accroche courte (<= 12 mots chacune : angle chiffre/fait, angle impact direct, angle enjeu/tension).
- Dates historiques / antérieures : si tu cites une date antérieure de plus d'un mois à la date du sujet, encadre-la explicitement comme un rappel (ex. "rappel : le 12 mars 2024, ...").
- Sujet sensible (${isSensitive ? "OUI — ton sobre, aucune question d'engagement" : "NON"}).

Catégorie : ${broadcastCategory || "Actualité"}
Titre :
${wrapUntrustedData("title", title)}
Faits vérifiés :
${wrapUntrustedData("facts_summary", factsSummary)}
${wrapUntrustedData("reasoning_context", reasoningContext)}

Réponds UNIQUEMENT en JSON strict :
{
  "hook": "...",
  "hookVariants": ["...", "...", "..."],
  "quoi": "...",
  "pourquoi": "...",
  "pourLaFrance": "...",
  "flash1": "...",
  "flash2": "...",
  "closing": "..."
}`;

  let fallbackReason = "Ollama hors ligne — synthèse explicative déterministe appliquée.";

  if (externalSignal?.aborted) {
    throw new OllamaCancelledError();
  }

  try {
    const genResult = await requestOllamaJsonGenerate<{
      hook?: string;
      hookVariants?: unknown;
      quoi?: string;
      pourquoi?: string;
      pourLaFrance?: string;
      flash1?: string;
      flash2?: string;
      closing?: string;
    }>({
      prompt,
      model: resolveDefaultOllamaModel(),
      options: { temperature: 0.2, num_predict: 720 },
      timeoutMs: OLLAMA_NARRATIVE_CLIENT_TIMEOUT_MS,
      healthCheckTimeoutMs: 2000,
      signal: externalSignal,
    });

    if (genResult.cancelled || externalSignal?.aborted) {
      throw new OllamaCancelledError();
    }

    if (genResult.ok && genResult.data) {
      const parsed = genResult.data;
          const hook = sanitizeSpokenFrenchSentence(parsed.hook || "", 15);
          const quoi = composeNaturalSpokenBeat([parsed.quoi || ""], 20, { maxSentenceWords: 16 });
          const pourquoi = composeNaturalSpokenBeat([parsed.pourquoi || ""], 24, { maxSentenceWords: 17 });
          const pourLaFrance = composeNaturalSpokenBeat([parsed.pourLaFrance || ""], 22, { maxSentenceWords: 16 });
          const flash1 = sanitizeSpokenFrenchSentence(parsed.flash1 || quoi, 16);
          const flash2 = sanitizeSpokenFrenchSentence(parsed.flash2 || pourLaFrance, 16);
          const closing = sanitizeSpokenFrenchSentence(parsed.closing || "", 15);

          const hasEnoughForFormat =
            resolvedFormat === "DAILY_NEWS"
              ? Boolean(hook && (quoi || flash1))
              : Boolean(hook && quoi && pourquoi && pourLaFrance);

          if (hasEnoughForFormat) {
            const finalClosing =
              closing && !isHollowDiagnosticFallbackText(closing) ? closing : "";
            const candidateEntries: Array<{ role: EditorialNarrativeBeatRole; text: string }> = [
              { role: "HOOK", text: hook },
              ...(quoi &&
              normalizeHookKey(quoi) !== normalizeHookKey(hook) &&
              jaccardBeatOverlap(quoi, hook) < 0.72
                ? [{ role: "WHAT_HAPPENED" as const, text: quoi }]
                : flash1 &&
                    normalizeHookKey(flash1) !== normalizeHookKey(hook) &&
                    jaccardBeatOverlap(flash1, hook) < 0.72
                  ? [{ role: "WHAT_HAPPENED" as const, text: flash1 }]
                  : []),
              ...(pourquoi ? [{ role: "WHY_HOW" as const, text: pourquoi }] : []),
              ...(pourLaFrance ? [{ role: "CONCRETE_IMPACT" as const, text: pourLaFrance }] : []),
              ...(finalClosing ? [{ role: "WHAT_HAPPENS_NEXT" as const, text: finalClosing }] : []),
            ];
            const candidateSegments: SegmentType[] = candidateEntries.map((entry, idx) => {
              const plannedIds =
                effectiveReasoning.narrativePlan.beats.find((b) => b.role === entry.role)?.factIds || [];
              const matchedIds =
                plannedIds.length > 0
                  ? plannedIds
                  : findSupportingFactIdsForText(entry.text, effectiveReasoning.traceableFacts);
              return {
                id: `cand-${idx}`,
                type: "segment",
                mood: "neutral",
                style: "bottom",
                cameraMovement: "zoom-in",
                text: entry.text,
                narrativeRole: entry.role,
                ...(matchedIds.length > 0 ? { sourceFactIds: matchedIds } : {}),
                texts: [{ type: "text", line_id: idx + 1, text: entry.text }],
              };
            });
            const qualityCheck = evaluateScriptQuality(
              candidateSegments,
              sourceArticle,
              effectiveReasoning.traceableFacts,
              { isSensitive }
            );
            const narrativeValidation = validateSynthesizedNarrative({
              segments: candidateSegments,
              dossier: effectiveDossier,
              reasoning: effectiveReasoning,
            });
            const isLowQuality =
              !narrativeValidation.valid ||
              qualityCheck.unsupportedClaims > 0 ||
              qualityCheck.hookStrength < 45 ||
              qualityCheck.factualDensity < 35;

            if (!isLowQuality) {
              const rawVariants = Array.isArray(parsed.hookVariants)
                ? parsed.hookVariants.filter((v): v is string => typeof v === "string")
                : [];
              const fallbackVariants = buildDeterministicHookVariants({
                primaryHook: hook,
                title,
                facts,
                beats: { quoi: quoi || flash1, pourquoi, pourLaFrance },
                teaseStoryTitle,
                involvesFrance: storyInvolvesFrance({
                  title,
                  content: sourceArticle?.content,
                  facts,
                  broadcastCategory,
                }),
              });
              const mergedVariants: string[] = [];
              const seenKeys = new Set<string>();
              for (const candidate of [
                hook,
                ...rawVariants,
                ...(effectiveReasoning.narrativePlan.hookAngles || []),
                ...fallbackVariants,
              ]) {
                const cleanVar = sanitizeSpokenFrenchSentence(candidate, 15);
                const k = normalizeHookKey(cleanVar);
                if (cleanVar && k && !seenKeys.has(k)) {
                  seenKeys.add(k);
                  mergedVariants.push(cleanVar);
                }
                if (mergedVariants.length >= 3) break;
              }
              return {
                hook,
                hookVariants: mergedVariants,
                beats: {
                  quoi: quoi || flash1,
                  pourquoi,
                  pourLaFrance: pourLaFrance || flash2,
                },
                flashLines: [flash1 || quoi || hook, flash2 || pourLaFrance || ""],
                closing: finalClosing,
                generatorMode: "ollama",
                fallbackUsed: false,
              };
            }
            fallbackReason =
              narrativeValidation.issues[0] ||
              "Sortie Ollama écartée par le contrôle factuel/qualité.";
          }
    } else if (genResult.httpStatus) {
      fallbackReason = `Ollama HTTP ${genResult.httpStatus} — repli déterministe appliqué.`;
    } else if (genResult.timedOut) {
      fallbackReason = `Délai Ollama dépassé (${Math.round(OLLAMA_NARRATIVE_CLIENT_TIMEOUT_MS / 1000)} s) — repli déterministe appliqué.`;
    } else if (genResult.reachable && genResult.error) {
      fallbackReason = `Ollama indisponible (${genResult.error}) — repli déterministe appliqué.`;
    }
  } catch (err) {
    if (err instanceof OllamaCancelledError || externalSignal?.aborted) {
      throw new OllamaCancelledError();
    }
    fallbackReason =
      err instanceof Error
        ? `Ollama indisponible (${err.message}) — repli déterministe appliqué.`
        : "Ollama indisponible — repli déterministe appliqué.";
    console.warn("[TikTok Scriptwriter] Repli déterministe :", err);
  }

  // Deterministic fallback grounded strictly in reasoning + extracted facts (P3.1/P3.2)
  const grounded = buildFactGroundedFallbackScript({
    title,
    facts,
    sourceArticle,
    isSensitive,
    teaseStoryTitle,
  });

  const plannedHook = effectiveReasoning.narrativePlan.beats.find((b) => b.role === "HOOK")?.summary;
  const plannedQuoi = effectiveReasoning.narrativePlan.beats.find((b) => b.role === "WHAT_HAPPENED")?.summary;
  const plannedPourquoi = effectiveReasoning.narrativePlan.beats.find((b) => b.role === "WHY_HOW")?.summary;
  const plannedFrance = effectiveReasoning.narrativePlan.beats.find((b) => b.role === "CONCRETE_IMPACT")?.summary;

  const primaryHook =
    (plannedHook && sanitizeSpokenFrenchSentence(plannedHook, 15)) ||
    (effectiveReasoning.narrativePlan.hookAngles[0] &&
      sanitizeSpokenFrenchSentence(effectiveReasoning.narrativePlan.hookAngles[0], 15)) ||
    grounded.hook;

  const chosenNonHookTexts: string[] = [];
  const canUseWhatHappened = (cand?: string): boolean => {
    if (!cand || isHollowDiagnosticFallbackText(cand)) return false;
    if (normalizeHookKey(cand) === normalizeHookKey(primaryHook)) return false;
    if (
      jaccardBeatOverlap(cand, primaryHook) >= 0.72 ||
      isRedundantEditorialText(cand, primaryHook, { overlapThreshold: 0.5, ngramSize: 6 })
    ) {
      return false;
    }
    return true;
  };

  const quoiCand = plannedQuoi
    ? composeNaturalSpokenBeat([plannedQuoi], 18, { maxSentenceWords: 16 })
    : "";
  const quoi =
    (canUseWhatHappened(quoiCand) ? quoiCand : "") ||
    (canUseWhatHappened(grounded.quoi) ? grounded.quoi : "");
  if (quoi) chosenNonHookTexts.push(quoi);

  const canUseFollowupBeat = (cand?: string): boolean => {
    if (!cand || isHollowDiagnosticFallbackText(cand)) return false;
    if (isNearDuplicateBeatText(cand, chosenNonHookTexts)) return false;
    if (
      chosenNonHookTexts.some((prev) =>
        isRedundantEditorialText(cand, prev, { overlapThreshold: 0.5, ngramSize: 4 })
      )
    ) {
      return false;
    }
    if (normalizeHookKey(cand) === normalizeHookKey(primaryHook)) return false;
    if (jaccardBeatOverlap(cand, primaryHook) >= 0.72) return false;
    return true;
  };

  const pourquoiCand =
    plannedPourquoi && !isHollowDiagnosticFallbackText(plannedPourquoi)
      ? composeNaturalSpokenBeat([plannedPourquoi], 22, { maxSentenceWords: 17 })
      : "";
  const pourquoi =
    (canUseFollowupBeat(pourquoiCand) ? pourquoiCand : "") ||
    (resolvedFormat === "EXPLAINER" && canUseFollowupBeat(grounded.pourquoi)
      ? grounded.pourquoi
      : "");
  if (pourquoi) chosenNonHookTexts.push(pourquoi);

  const franceCand =
    plannedFrance && !isHollowDiagnosticFallbackText(plannedFrance)
      ? composeNaturalSpokenBeat([plannedFrance], 20, { maxSentenceWords: 16 })
      : "";
  const pourLaFrance =
    (canUseFollowupBeat(franceCand) ? franceCand : "") ||
    (resolvedFormat === "EXPLAINER" && canUseFollowupBeat(grounded.pourLaFrance)
      ? grounded.pourLaFrance
      : "");
  if (pourLaFrance) chosenNonHookTexts.push(pourLaFrance);

  const fallbackBeats: EditorialBeats = {
    quoi,
    pourquoi,
    pourLaFrance,
  };

  const variantsPool = [
    ...(effectiveReasoning.narrativePlan.hookAngles || []),
    ...buildDeterministicHookVariants({
      primaryHook,
      title,
      facts,
      beats: fallbackBeats,
      teaseStoryTitle,
      involvesFrance: storyInvolvesFrance({
        title,
        content: sourceArticle?.content,
        facts,
        broadcastCategory,
      }),
    }),
  ];
  const dedupedVariants: string[] = [];
  const seenKeys = new Set<string>();
  for (const v of variantsPool) {
    const cleaned = sanitizeSpokenFrenchSentence(v, 15);
    const k = normalizeHookKey(cleaned);
    if (cleaned && k && !seenKeys.has(k)) {
      seenKeys.add(k);
      dedupedVariants.push(cleaned);
    }
    if (dedupedVariants.length >= 3) break;
  }

  const flash1Out =
    (fallbackBeats.quoi && composeNaturalSpokenBeat([fallbackBeats.quoi], 16)) ||
    grounded.flashLines[0] ||
    primaryHook;
  const flash2Raw = fallbackBeats.pourLaFrance || fallbackBeats.pourquoi;
  const flash2Candidate =
    (flash2Raw && composeNaturalSpokenBeat([flash2Raw], 16)) ||
    (!isNearDuplicateBeatText(grounded.flashLines[1], [flash1Out]) ? grounded.flashLines[1] : "");

  const groundedClosingOut =
    grounded.closing && canUseFollowupBeat(grounded.closing) ? grounded.closing : "";

  return {
    hook: primaryHook,
    hookVariants: dedupedVariants,
    beats: fallbackBeats,
    flashLines: [flash1Out, flash2Candidate],
    closing: groundedClosingOut,
    generatorMode: "deterministic",
    fallbackUsed: true,
    fallbackReason,
  };
}

function buildMainMediaFromOpenverse(
  openverseItem: MediaResult | null | undefined,
  index: number,
  fallbackTitle: string
): MediaAssetType | undefined {
  if (!openverseItem?.url || openverseItem.url.startsWith("data:image/svg+xml")) {
    return undefined;
  }

  return {
    type: "image",
    url: openverseItem.url,
    byline: openverseItem.attribution,
    author: openverseItem.author,
    license: openverseItem.license,
    licenseUrl: openverseItem.licenseUrl,
    licenseValidated: false,
    source: openverseItem.source || "Openverse",
    provider: openverseItem.provider || "openverse",
    ...(openverseItem.mediaId ? { mediaId: openverseItem.mediaId } : {}),
    ...(openverseItem.sourceUrl ? { sourceUrl: openverseItem.sourceUrl } : {}),
    ...(typeof openverseItem.editorialUseAllowed === "boolean"
      ? { editorialUseAllowed: openverseItem.editorialUseAllowed }
      : { editorialUseAllowed: true }),
    ...(typeof openverseItem.fitScore === "number"
      ? { fitScore: openverseItem.fitScore }
      : {}),
    ...(openverseItem.publishedAt ? { publishedAt: openverseItem.publishedAt } : {}),
    ...(openverseItem.capturedAt ? { capturedAt: openverseItem.capturedAt } : {}),
    ...(openverseItem.retrievedAt ? { retrievedAt: openverseItem.retrievedAt } : {}),
    ...(Array.isArray(openverseItem.tags) && openverseItem.tags.length > 0
      ? { tags: openverseItem.tags }
      : {}),
    ...(openverseItem.locationHint ? { locationHint: openverseItem.locationHint } : {}),
    ...(openverseItem.mediaCategory ? { mediaCategory: openverseItem.mediaCategory } : {}),
    ...(openverseItem.mediaEvaluation
      ? { mediaEvaluation: openverseItem.mediaEvaluation }
      : {}),
    description: openverseItem.description || openverseItem.title || fallbackTitle,
    imageAsset: {
      id: `img-openverse-${index}-${Date.now()}`,
      size: { width: openverseItem.width || 1200, height: openverseItem.height || 800 },
    },
    hotspot: {
      x: 200,
      y: 100,
      width: 800,
      height: 600,
      x_norm: 0.16,
      y_norm: 0.12,
      width_norm: 0.66,
      height_norm: 0.75,
    },
  };
}

function attachDocumentaryMediaToScene(
  scene: NewsSceneSpec | undefined,
  item: MediaResult | null | undefined
): NewsSceneSpec | undefined {
  if (!scene || !item?.url || item.url.startsWith("data:image/svg+xml")) {
    return scene;
  }
  if (scene.type !== "offline-map" && scene.type !== "layered-illustration") {
    return scene;
  }
  const isAi =
    item.provider === "generated" ||
    item.provenance === "AI_RECONSTRUCTION" ||
    item.generatedByAi === true;
  const structuredOpenSourceAttr =
    (item.provider === "wikimedia" || item.provider === "nasa") &&
    item.attribution?.includes("•")
      ? item.attribution.trim()
      : undefined;
  const attribution =
    structuredOpenSourceAttr ||
    item.source ||
    (item.provider === "wikimedia"
      ? "Wikimedia Commons"
      : item.provider === "nasa"
        ? "NASA"
        : item.attribution || undefined);
  return {
    ...scene,
    mediaUrl: item.url,
    photoUrl: item.url,
    ...(item.mediaRole ? { mediaRole: item.mediaRole } : {}),
    ...(attribution ? { mediaAttribution: attribution } : {}),
    ...(item.license ? { mediaLicense: item.license } : {}),
    ...(isAi ? { isAiGenerated: true, aiProvenance: "Illustration IA" } : {}),
  };
}

/**
 * Resolves the default editorial layout mode for newly generated stories.
 * Preserves explicit options/config overrides and defaults otherwise to "broadcast-split".
 * Note: low-level renderSpec fallback remains "classic-bottom" for unannotated raw manuscripts
 * tested in p41BroadcastVideoBrollAndSplitLayout.test.ts:662-684.
 */
export function resolveDefaultEditorialLayoutMode(params: {
  explicitMode?: EditorialLayoutMode;
  configMode?: EditorialLayoutMode;
  broadcastStyle?: EditionBroadcastStyle;
} = {}): EditorialLayoutMode {
  if (params.explicitMode) return params.explicitMode;
  if (params.configMode) return params.configMode;
  return "broadcast-split";
}

let deterministicProjectSequence = 0;

function buildDeterministicProjectSuffix(
  fetcherId: string,
  inputs: Record<string, string>,
  overrideArticle?: GenerateManuscriptOptions["overrideArticle"]
): string {
  deterministicProjectSequence += 1;
  const hashSuffix = fnv1a64Hex(
    stableStringify({
      fetcherId,
      inputs,
      title: overrideArticle?.title || "",
      url: overrideArticle?.url || "",
      seq: deterministicProjectSequence,
    })
  ).slice(0, 8);
  return `${hashSuffix}-${deterministicProjectSequence}`;
}

export async function generateManuscriptFromInput(
  fetcherId: string,
  inputs: Record<string, string>,
  config: Config,
  options: GenerateManuscriptOptions = {}
): Promise<{
  projectId: string;
  manuscript: ManuscriptType;
  sourceArticle?: ArticleSourceData;
  facts?: PersistedExtractedFact[];
  sourceMetadata?: TabSourceMetadata;
  editorialBeats?: EditorialBeats;
  editorialIntelligence?: EditorialIntelligenceBundle;
  visualPlan?: StoryVisualPlan;
  broadcastCategory?: BroadcastNewsCategory;
  broadcastStyle?: EditionBroadcastStyle;
  editorialLayoutMode?: EditorialLayoutMode;
  storyFormatMode?: HybridEditorialFormatMode;
  appliedStoryFormat?: ResolvedStoryFormat;
}> {
  let title = "";
  let byline = "Rédaction AI News Studio";
  let content = "";
  let publisher: string | undefined = undefined;
  let author: string | undefined = undefined;
  let sourceUrl: string | undefined = undefined;
  let pubdate = new Date().toISOString();
  let eventDate: string | undefined = undefined;
  let articleImage: string | undefined = undefined;
  let extractionMethod: ArticleSourceData["extractionMethod"] = undefined;
  let extractionWarning: string | undefined = undefined;
  let accessStatus: SourceAccessStatus | undefined = undefined;
  let isPaywalled: boolean | undefined = undefined;
  let paywallReason: string | undefined = undefined;
  let canonicalPublisher: string | undefined = undefined;
  let sourceTier: SourceTier | undefined = undefined;
  const projectSuffix = buildDeterministicProjectSuffix(fetcherId, inputs, options.overrideArticle);
  let projectId = `proj-${fetcherId}-${projectSuffix}`;

  // STEP 1 — STRICT REAL DATA ACQUISITION (NO MOCK DATA)
  if (options.overrideArticle) {
    const ov = options.overrideArticle;
    title = ov.title || "Actualité Web";
    content = ov.content;
    publisher = ov.publisher;
    author = ov.author;
    pubdate = ov.pubdate || pubdate;
    eventDate = ov.eventDate;
    sourceUrl = ov.url || inputs.url;
    articleImage = ov.image;
    extractionMethod = ov.extractionMethod;
    extractionWarning = ov.extractionWarning;
    accessStatus = ov.accessStatus;
    isPaywalled = ov.isPaywalled;
    paywallReason = ov.paywallReason;
    canonicalPublisher = ov.canonicalPublisher;
    sourceTier = ov.sourceTier;
    byline = author ? `${author} / ${publisher || "Rédaction"}` : `Rédaction / ${publisher || "Presse"}`;
    if (sourceUrl) {
      try {
        const pathnameParts = new URL(sourceUrl).pathname.split("/").filter(Boolean);
        const slug = pathnameParts[pathnameParts.length - 1] || "article";
        projectId = `web-${slug.slice(0, 30).replace(/[^a-zA-Z0-9-]/g, "") || projectSuffix}`;
      } catch {
        // keep default projectId
      }
    }
  } else if (fetcherId === "web") {
    const rawUrl = inputs.url?.trim();
    if (!rawUrl) {
      throw new Error("L'URL de l'article est obligatoire pour l'importation web.");
    }
    try {
      const parsedUrl = new URL(rawUrl);
      if (!parsedUrl.protocol.startsWith("http")) {
        throw new Error("Protocole web non supporté. L'adresse doit débuter par http:// ou https://.");
      }
    } catch (e: any) {
      throw new Error(`Format d'URL web invalide : ${e.message || rawUrl}`);
    }

    const scraped = await scrapeRealArticle(rawUrl);
    title = scraped.title || "Actualité Web";
    content = scraped.content;
    articleImage = scraped.image;
    publisher = scraped.publisher || new URL(rawUrl).hostname.replace(/^www\./, "");
    author = scraped.author;
    pubdate = scraped.pubdate || pubdate;
    sourceUrl = scraped.url || rawUrl;
    extractionMethod = scraped.extractionMethod;
    accessStatus = scraped.accessStatus;
    isPaywalled = scraped.isPaywalled;
    paywallReason = scraped.paywallReason;
    canonicalPublisher = scraped.canonicalPublisher;
    sourceTier = scraped.sourceTier;
    byline = author ? `${author} / ${publisher}` : `Rédaction Web / ${publisher}`;

    const pathnameParts = new URL(rawUrl).pathname.split("/").filter(Boolean);
    const slug = pathnameParts[pathnameParts.length - 1] || "article";
    projectId = `web-${slug.slice(0, 30).replace(/[^a-zA-Z0-9-]/g, "") || projectSuffix}`;
  } else if (fetcherId === "rss") {
    const rssUrl = inputs.rss_url?.trim();
    if (!rssUrl) {
      throw new Error("L'adresse URL du flux RSS est requise.");
    }
    try {
      const parsed = new URL(rssUrl);
      if (!parsed.protocol.startsWith("http")) {
        throw new Error("L'adresse du flux RSS doit commencer par http:// ou https://.");
      }
    } catch {
      throw new Error("Format d'URL du flux RSS invalide.");
    }

    const rssData = await fetchRealRss(rssUrl);
    const topItem = rssData.items[0];

    title = topItem.title || "Actualité du flux RSS";
    sourceUrl = topItem.link || rssUrl;
    pubdate = topItem.pubDate || pubdate;
    author = topItem.author;
    publisher = rssData.title || new URL(rssUrl).hostname.replace(/^www\./, "");
    articleImage = topItem.image;

    let itemContent = topItem.content || topItem.contentSnippet || "";
    extractionMethod = "rss-fallback";

    if (topItem.link && itemContent.length < 200) {
      try {
        const fullArticle = await scrapeRealArticle(topItem.link);
        if (fullArticle.content && fullArticle.content.length > itemContent.length) {
          itemContent = fullArticle.content;
          if (fullArticle.image && !articleImage) articleImage = fullArticle.image;
          if (fullArticle.author && !author) author = fullArticle.author;
          if (fullArticle.title) title = fullArticle.title;
          extractionMethod = fullArticle.extractionMethod;
        }
      } catch {
        extractionWarning = PAYWALL_PARTIAL_WARNING;
      }
    }

    if (!itemContent || itemContent.trim().length < 40) {
      throw new Error(
        `Le flux RSS a renvoyé l'article "${title}", mais son contenu textuel est vide ou insuffisant pour générer un sujet.`
      );
    }

    content = itemContent;
    byline = author ? `${author} / ${publisher}` : `Flux RSS / ${publisher}`;
    projectId = `rss-${publisher.slice(0, 20).replace(/[^a-zA-Z0-9-]/g, "")}-${projectSuffix}`;
  } else if (fetcherId === "reuters") {
    const ref = inputs.story_id?.trim();
    if (!ref) {
      throw new Error("L'URL, mot-clé ou identifiant de dépêche Reuters est requis.");
    }

    if (ref.startsWith("http://") || ref.startsWith("https://")) {
      const scraped = await scrapeRealArticle(ref);
      title = scraped.title || `Dépêche Reuters : ${ref}`;
      content = scraped.content;
      articleImage = scraped.image;
      publisher = "Reuters News Agency";
      author = scraped.author || "Bureau Reuters";
      sourceUrl = ref;
      pubdate = scraped.pubdate || pubdate;
      extractionMethod = scraped.extractionMethod;
      byline = author ? `${author} / Reuters` : "Fil d'Agence Reuters";
      projectId = `reuters-${(inputs.project_id || projectSuffix).toString().replace(/[^a-zA-Z0-9-]/g, "")}`;
    } else {
      const searchRssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(ref + " site:reuters.com")}&hl=fr&gl=FR&ceid=FR:fr`;
      let rssResult;
      try {
        rssResult = await fetchRealRss(searchRssUrl);
      } catch {
        const fallbackRss = `https://news.google.com/rss/search?q=${encodeURIComponent("Reuters " + ref)}&hl=en-US&gl=US&ceid=US:en`;
        rssResult = await fetchRealRss(fallbackRss);
      }

      if (!rssResult.items || rssResult.items.length === 0) {
        throw new Error(`Aucune dépêche réelle Reuters trouvée pour la recherche : "${ref}".`);
      }

      const topItem = rssResult.items[0];
      title = topItem.title;
      sourceUrl = topItem.link;
      pubdate = topItem.pubDate || pubdate;
      publisher = "Reuters News Agency";
      author = topItem.author || "Correspondants Reuters";
      byline = "Fil d'Agence Reuters";
      articleImage = topItem.image;

      let extracted = topItem.content || topItem.contentSnippet || "";
      extractionMethod = "rss-fallback";
      if (topItem.link) {
        try {
          const scraped = await scrapeRealArticle(topItem.link);
          if (scraped.content && scraped.content.length > extracted.length) {
            extracted = scraped.content;
            if (scraped.image) articleImage = scraped.image;
            if (scraped.title) title = scraped.title;
            extractionMethod = scraped.extractionMethod;
          }
        } catch {
          extractionWarning = PAYWALL_PARTIAL_WARNING;
        }
      }

      if (!extracted || extracted.length < 40) {
        throw new Error(
          `La dépêche Reuters trouvée ("${title}") ne contient aucun texte suffisant pour générer un script d'actualité.`
        );
      }

      content = extracted;
      projectId = `reuters-${ref.replace(/[^a-zA-Z0-9-]/g, "") || projectSuffix}`;
    }
  } else if (fetcherId === "ap") {
    const rawRef = inputs.article_url?.trim();
    if (!rawRef) {
      throw new Error("L'URL ou l'identifiant de la dépêche AP est requise.");
    }

    const targetUrl = rawRef.startsWith("http") ? rawRef : `https://apnews.com/article/${rawRef}`;
    const scraped = await scrapeRealArticle(targetUrl);

    title = scraped.title || "Associated Press : Dépêche d'actualité";
    content = scraped.content;
    articleImage = scraped.image;
    publisher = "Associated Press (AP)";
    author = scraped.author || "Bureau AP";
    sourceUrl = targetUrl;
    pubdate = scraped.pubdate || pubdate;
    extractionMethod = scraped.extractionMethod;
    byline = author ? `${author} / AP` : "Correspondants Bureau AP";
    projectId = `ap-${(inputs.project_id || "alerte").replace(/[^a-zA-Z0-9-]/g, "")}-${projectSuffix}`;
  } else if (fetcherId === "manual") {
    const manualTitle = inputs.title?.trim();
    const manualBody = inputs.body?.trim();
    if (!manualTitle || manualTitle.length < 3) {
      throw new Error("Le titre de l'article est requis et doit être explicite.");
    }
    if (!manualBody || manualBody.length < 20) {
      throw new Error(
        "Le corps de l'article est trop court (minimum 20 caractères). Veuillez insérer un texte d'actualité complet."
      );
    }
    title = manualTitle;
    content = manualBody;
    byline = "Rédaction AI News Studio";
    publisher = "Saisie directe rédaction";
    extractionMethod = "manual";
    projectId = `sujet-${Date.now().toString(36)}`;
  } else {
    throw new Error(`Source d'importation inconnue ou non prise en charge : ${fetcherId}`);
  }

  if (!content || content.trim().length < 30) {
    throw new Error(
      "Impossible de poursuivre : le contenu textuel extrait de la source est vide. Aucune donnée fictive autorisée."
    );
  }

  const sourceArticle: ArticleSourceData = {
    title,
    publisher,
    author,
    pubdate,
    eventDate,
    url: sourceUrl,
    ...(articleImage ? { image: articleImage, imageLicenseValidated: false as const } : {}),
    content,
    importedAt: new Date().toISOString(),
    fetcherId,
    extractionMethod,
    extractionWarning,
    ...(accessStatus ? { accessStatus } : {}),
    ...(typeof isPaywalled === "boolean" ? { isPaywalled } : {}),
    ...(paywallReason ? { paywallReason } : {}),
    ...(canonicalPublisher ? { canonicalPublisher } : {}),
    ...(sourceTier ? { sourceTier } : {}),
  };

  const durationOption = options.durationOption || "standard";
  const duration = DURATION_PRESETS[durationOption];
  const isSensitive = isSensitiveTopic(`${title} ${content}`);
  const isPartialSource = Boolean(
    extractionWarning || extractionMethod === "rss-fallback" || content.trim().length < 220
  );

  const sentenceCount = content
    .split(/(?<=[.?!])\s+|\s*;\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 22 && s.length < 240).length;

  options.onProgress?.("Extraction des faits (Pass 1 Ledger)");
  const pass1Ledger = await extractPass1FactLedger({
    title,
    content,
    publisher,
    signal: options.signal,
  }).catch(() => null);

  const facts = pass1Ledger?.persistedFacts && pass1Ledger.persistedFacts.length > 0
    ? pass1Ledger.persistedFacts
    : await extractFactsWithOllama(content, undefined, {
        allowPartialFallback: isPartialSource || sentenceCount < 5,
        signal: options.signal,
        ...(extractionMethod === "freenewsapi"
          ? {
              sourceAttribution: {
                publisher,
                originalUrl: sourceUrl,
              },
            }
          : {}),
      });

  options.onProgress?.("Génération du script broadcast (Pass 2 & Detox)");
  const pass2Script = pass1Ledger
    ? await generatePass2BroadcastScript({
        title,
        ledger: pass1Ledger,
        formatMode: options.storyFormatMode,
        signal: options.signal,
      }).catch(() => null)
    : null;

  const pass2Pipeline = pass1Ledger && pass2Script
    ? await runPostPass2ScriptPipeline({
        title,
        bodyContent: content,
        ledger: pass1Ledger,
        script: pass2Script,
        signal: options.signal,
      }).catch(() => null)
    : null;
  const auditedDrift = pass2Pipeline?.driftAudit || null;
  const pass2Richness = pass2Pipeline?.richnessReport;

  options.onProgress?.("Analyse éditoriale et raisonnement");
  const traceableDossier: TraceableResearchDossier = buildTraceableResearchDossier({
    title,
    publisher,
    pubdate: eventDate || pubdate,
    isSensitive,
    isPartialOrPaywalled: isPartialSource,
    sourceArticle,
    facts,
  });
  const normalizedFacts: PersistedExtractedFact[] = traceableDossier.facts;
  const storyFormatMode: HybridEditorialFormatMode = options.storyFormatMode || "AUTO";
  const reasoning = analyzeEditorialResearch(traceableDossier, {
    durationOption,
    editorialFormat: options.editorialFormat,
    storyFormatMode,
    totalWordBudget: duration.wordBudget,
  });
  const resolvedStoryFormat: ResolvedStoryFormat =
    reasoning.narrativePlan.formatDecision?.resolvedFormat ||
    reasoning.narrativePlan.recommendedFormatHint;

  const formattedSourceDate = formatFrenchSourceDate(eventDate || pubdate);
  const broadcastCategory = resolveEffectiveBroadcastCategory({
    requestedBroadcastCategory: options.broadcastCategory,
    newsCategory: options.newsCategory,
    title,
    content,
    facts: normalizedFacts,
  });
  const involvesFrance = storyInvolvesFrance({
    title,
    content,
    facts: normalizedFacts,
    category: options.newsCategory,
    broadcastCategory,
  });
  const storyNumber = options.storyNumber;
  const isWorldRoundup = Boolean(options.isWorldRoundup || options.worldRoundupKicker);
  const storyArchetype: StoryVisualArchetype = classifyStoryVisualArchetype({
    title,
    facts: normalizedFacts,
    category: options.newsCategory,
    broadcastCategory,
    content,
  });
  const mediaOrientation: MediaOrientation =
    options.orientation ||
    (config?.exportDefaults?.exportType === "Horizontal" ? "landscape" : "portrait");

  const broadcastStyle: EditionBroadcastStyle | undefined = options.broadcastStyle;
  const resolvedEditorialLayoutMode: EditorialLayoutMode =
    resolveDefaultEditorialLayoutMode({
      explicitMode: options.editorialLayoutMode,
      configMode: config?.player?.editorialLayoutMode,
      broadcastStyle,
    });

  // ============================================================================
  // P3.4b HIGH-RETENTION EDITION FORMATS (TOP_5_24H & ONE_MINUTE_BRIEF)
  // ============================================================================
  if (broadcastStyle === "TOP_5_24H" || broadcastStyle === "ONE_MINUTE_BRIEF") {
    options.onProgress?.(
      broadcastStyle === "TOP_5_24H"
        ? "Rédaction Top 5 · 24h (~90s)"
        : "Rédaction Brief 1 minute"
    );

    const hrResult = buildHighRetentionStoryBeats({
      dossier: traceableDossier,
      reasoning,
      broadcastStyle,
      claimsRequiringVerification: options.claimsRequiringVerification,
      targetStoryWords: options.targetStoryWords,
      isFinalStory: Boolean(options.isFinalEditionStory),
      upcomingVerifiedEvents: reasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines,
    });

    const hrRoleToSlotType: Record<EditorialNarrativeBeatRole, SegmentSlotType> = {
      HOOK: "HOOK",
      WHAT_HAPPENED: "QUOI",
      CONTEXT: "POURQUOI",
      WHY_HOW: "POURQUOI",
      QUOTES: "QUOI",
      WHO_IS_AFFECTED: "FRANCE",
      CONCRETE_IMPACT: "FRANCE",
      WHAT_HAPPENS_NEXT: "OUTRO",
      VIGILANCE: "OUTRO",
    };

    const resolveFactSourceIds = (factIds: string[] = []): string[] => {
      const resolved = new Set<string>();
      for (const fid of factIds) {
        const matched = normalizedFacts.find((f) => f.id === fid);
        if (matched?.sourceId) resolved.add(matched.sourceId);
      }
      if (resolved.size === 0 && traceableDossier.sources[0]?.sourceId) {
        resolved.add(traceableDossier.sources[0].sourceId);
      }
      return Array.from(resolved);
    };

    const sentences = hrResult.beats.map((b) => b.text);
    const draftHrSegments: SegmentType[] = hrResult.beats.map((beat, index) => {
      const segSourceIds = resolveFactSourceIds(beat.factIds);
      return {
        id: `${storyNumber || 1}-${broadcastStyle.toLowerCase()}-${index + 1}`,
        type: "segment",
        mood: index === 0 ? "dramatic" : "neutral",
        style: "bottom",
        cameraMovement: index % 2 === 0 ? "zoom-in" : "pan-right",
        text: beat.text,
        texts: [{ type: "text", line_id: index + 1, text: beat.text }],
        category: broadcastCategory,
        slotType: hrRoleToSlotType[beat.role] || "QUOI",
        narrativeRole: beat.role,
        sourceFactIds: beat.factIds,
        ...(segSourceIds.length > 0 ? { sourceIds: segSourceIds } : {}),
      };
    });

    const preliminaryHrPlan = buildStoryVisualPlan({
      segments: draftHrSegments,
      title,
      facts: normalizedFacts,
      reasoning,
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
      category: broadcastCategory,
      storyArchetype,
      isWorldRoundup,
    });

    const hrDedupWarnings: EditionMediaDeduplicationWarning[] = [];
    const skipHrIndices = new Set(
      hrResult.beats
        .map((_b, idx) => (idx === 0 ? -1 : idx))
        .filter((idx) => idx >= 0)
    );

    let hrMediaList: (MediaResult | null)[] = [];
    let hrSubBeatLists: MediaAsset[][] = [];
    if (!options.mediaProviders || options.mediaProviders.length > 0) {
      try {
        [hrMediaList, hrSubBeatLists] = await Promise.all([
          fetchMediaCollectionForSegments(title, sentences, content, {
            orientation: mediaOrientation,
            editorialLayoutMode: resolvedEditorialLayoutMode,
            providers: options.mediaProviders,
            facts: normalizedFacts,
            visualRequirements: preliminaryHrPlan.requirements,
            storyArchetype,
            usedExactKeys: options.usedExactKeys,
            usedNearKeys: options.usedNearKeys,
            skipSegmentIndices: skipHrIndices,
            storyId: projectId,
            segmentIds: draftHrSegments.map((s) => String(s.id)),
            deduplicationWarningsOut: hrDedupWarnings,
          }),
          fetchSubBeatMediaForSegments(title, sentences, content, {
            orientation: mediaOrientation,
            providers: options.mediaProviders,
            facts: normalizedFacts,
            visualRequirements: preliminaryHrPlan.requirements,
            storyArchetype,
            maxAssetsPerSegment: 4,
          }),
        ]);
      } catch (mediaErr) {
        console.warn("[ArticleGenerator] Échec media TOP_5_24H / ONE_MINUTE_BRIEF :", mediaErr);
      }
    }

    const wordsPerSec = getSpeechWordsPerSecond(broadcastStyle);
    let currentTime = 0;
    let prevHrSceneType: NewsSceneSpec["type"] | undefined;
    let prevHrBeatInput: { text: string; directorCue?: SegmentDirectorCue; category?: string } | null = null;
    const hrSegments: SegmentType[] = hrResult.beats.map((beat, index) => {
      const words = countSpokenWords(beat.text);
      const rawSec = words / wordsPerSec + 0.3;
      const segDuration = Math.max(
        beat.minSec,
        Math.min(beat.maxSec, Math.round(rawSec * 10) / 10)
      );
      const start = Math.round(currentTime * 10) / 10;
      const end = Math.round((currentTime + segDuration) * 10) / 10;
      currentTime = end;

      const slotType = hrRoleToSlotType[beat.role] || "QUOI";
      const directorCue = buildDirectorCueForSegment({
        segmentText: beat.text,
        role: beat.role,
        factIds: beat.factIds,
        sourceIds: beat.sourceIds,
        dossier: traceableDossier,
        facts: normalizedFacts,
        category: broadcastCategory,
        previousBeat: prevHrBeatInput,
      });
      prevHrBeatInput = {
        text: beat.text,
        directorCue,
        category: broadcastCategory,
      };

      const mediaItem = index === 0 ? hrMediaList[index] : null;
      const hasArchival = Boolean(mediaItem?.url);
      const mainMedia = buildMainMediaFromOpenverse(mediaItem, index, title);
      const isHrWorldRoundupOpener =
        index === 0 &&
        Boolean(options.includeColdOpenHook) &&
        (isWorldRoundup || Boolean(options.worldRoundupKicker));
      const hrRoundupBadge =
        broadcastStyle === "TOP_5_24H"
          ? "TOP 5 • MONDE"
          : broadcastStyle === "ONE_MINUTE_BRIEF"
            ? "FLASH MONDE"
            : "GÉOPOLITIQUE";
      const hrRoundupDateStamp =
        options.worldRoundupDateStamp ||
        (sourceArticle.pubdate && !Number.isNaN(Date.parse(sourceArticle.pubdate))
          ? new Date(sourceArticle.pubdate).toLocaleDateString("fr-FR")
          : undefined);
      const hrRoundupHeadlines = (options.worldRoundupHeadlines || [])
        .map((h) => h.trim())
        .filter(Boolean)
        .slice(0, 3);
      const routedScene = isHrWorldRoundupOpener
        ? {
            type: "kinetic-type" as const,
            provenance: "ORIGINAL_GRAPHIC" as const,
            kicker: options.worldRoundupKicker || beat.label,
            headline: "",
            highlightWords:
              directorCue.kineticWords.length > 0
                ? directorCue.kineticWords.slice(0, 3)
                : pickHighlightWords(beat.text),
            alignment: "center" as const,
            worldRoundup: {
              badge: hrRoundupBadge,
              accentNumber: "24",
              accentLabel: "HEURES",
              ...(hrRoundupDateStamp ? { dateStamp: hrRoundupDateStamp } : {}),
              ...(hrRoundupHeadlines.length > 0 ? { headlines: hrRoundupHeadlines } : {}),
            },
          }
        : !hasArchival
        ? routeSemanticSceneForSegment({
            caption: beat.text,
            facts: normalizedFacts,
            category: broadcastCategory,
            slotType,
            hasFittedExternalMedia: false,
            title,
            storyFormat: "DAILY_NEWS",
            isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
            causalLinks: reasoning.causalAnalysis.links,
            affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
            unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
            directorCue,
            storyArchetype,
            previousSceneType: prevHrSceneType,
            isWorldRoundup,
          }) || {
            type: "kinetic-type" as const,
            provenance: "ORIGINAL_GRAPHIC" as const,
            kicker: beat.label,
            headline: "",
            highlightWords:
              directorCue.kineticWords.length > 0
                ? directorCue.kineticWords.slice(0, 3)
                : pickHighlightWords(beat.text),
            alignment: "center" as const,
          }
        : undefined;
      const scene = isHrWorldRoundupOpener
        ? routedScene
        : attachDocumentaryMediaToScene(routedScene, mediaItem);
      prevHrSceneType = !hasArchival && scene ? scene.type : undefined;

      const subBeatsForSeg = hrSubBeatLists[index] || [];
      return {
        id: `${storyNumber || 1}-${broadcastStyle.toLowerCase()}-${index + 1}`,
        type: "segment",
        mood: index === 0 ? "dramatic" : isSensitive ? "neutral" : "hopeful",
        style: "bottom",
        cameraMovement: index % 2 === 0 ? "zoom-in" : "pan-right",
        text: beat.text,
        texts: [
          {
            type: "text",
            line_id: index + 1,
            text: beat.text,
            who: "default",
            start,
            end,
            displayText: beat.text,
          },
        ],
        ...(mainMedia ? { mainMedia, images: [mainMedia] } : {}),
        ...(subBeatsForSeg.length > 0 ? { subBeatAssets: subBeatsForSeg } : {}),
        ...(scene ? { scene } : {}),
        category: broadcastCategory,
        storyNumber,
        sourceDate: formattedSourceDate,
        slotType,
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, beat.label),
        narrativeRole: beat.role,
        sourceFactIds: beat.factIds,
        ...(resolveFactSourceIds(beat.factIds).length > 0
          ? { sourceIds: resolveFactSourceIds(beat.factIds) }
          : {}),
        directorCue,
        start,
        end,
      };
    });

    const builtHrPlan = buildStoryVisualPlan({
      segments: hrSegments,
      title,
      facts: normalizedFacts,
      reasoning,
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
      category: broadcastCategory,
      storyArchetype,
      isWorldRoundup,
    });
    const visualPlan: StoryVisualPlan =
      hrDedupWarnings.length > 0
        ? { ...builtHrPlan, editionMediaWarnings: hrDedupWarnings }
        : builtHrPlan;
    const plannedSegments = attachAdvisoryVisualPlanToSegments(hrSegments, visualPlan);

    const hrBeats: EditorialBeats = {
      quoi: hrResult.beats[0]?.text || "",
      pourquoi: hrResult.beats.find((b) => b.role === "WHY_HOW")?.text || "",
      pourLaFrance: hrResult.beats.find((b) => b.role === "CONCRETE_IMPACT")?.text || "",
    };

    const scriptQuality = evaluateScriptQuality(plannedSegments, sourceArticle, normalizedFacts, {
      isSensitive,
    });
    const editorialIntelligence = buildEditorialIntelligenceBundle({
      dossier: traceableDossier,
      segments: plannedSegments,
      reasoning,
      generatorMode: "deterministic",
      fallbackUsed: false,
      sourceArticle,
      scriptQuality,
      durationOption,
    });

    const manuscript: ManuscriptType = {
      meta: {
        title,
        pubdate: pubdate || new Date().toISOString(),
        byline,
        articleUrl: projectId,
        uniqueId: `tab-${projectId}-${Date.now()}`,
        durationOption,
        editorialFormat: options.editorialFormat,
        broadcastStyle,
        editorialLayoutMode: resolvedEditorialLayoutMode,
        storyFormatMode,
        appliedStoryFormat: "DAILY_NEWS",
        isSensitive,
        scriptQuality,
        editorialIntelligence,
        visualPlan,
        sources: sourceUrl ? [{ name: publisher || "Source originale", url: sourceUrl }] : [],
        audio: {
          src: "/assets/voice-sample.wav",
        },
      },
      segments: plannedSegments,
      media: plannedSegments.map((s) => s.mainMedia!).filter(Boolean),
    };

    const hrScriptRichness =
      pass2Richness ||
      evaluateScriptRichness(buildSlotsFromSegments(plannedSegments), {
        driftAudit: auditedDrift,
      });

    const sourceMetadata: TabSourceMetadata = {
      facts: normalizedFacts,
      extractedAt: sourceArticle.importedAt,
      sourceTitle: title,
      scriptQuality,
      editorialIntelligence,
      ...(hrScriptRichness ? { scriptRichness: hrScriptRichness } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(accessStatus ? { accessStatus } : {}),
      ...(canonicalPublisher ? { canonicalPublisher } : {}),
    };

    return {
      projectId,
      manuscript,
      sourceArticle,
      facts: normalizedFacts,
      sourceMetadata,
      editorialBeats: hrBeats,
      editorialIntelligence,
      visualPlan,
      broadcastCategory,
      broadcastStyle,
      editorialLayoutMode: resolvedEditorialLayoutMode,
      storyFormatMode,
      appliedStoryFormat: "DAILY_NEWS",
    };
  }

  // ============================================================================
  // LE JOUR EN CLAIR — High-Retention TikTok Script & Multi-Segment Pacing
  // ============================================================================
  if (options.editorialFormat === "LE_JOUR_EN_CLAIR") {
    options.onProgress?.("Rédaction TikTok (« LE JOUR EN CLAIR »)");
    const synthesized = await synthesizeTikTokStoryBeats({
      title,
      facts: normalizedFacts,
      sourceArticle,
      isSensitive,
      broadcastCategory,
      teaseStoryTitle: options.includeColdOpenHook ? options.teaseStoryTitle : undefined,
      signal: options.signal,
      reasoning,
      dossier: traceableDossier,
      storyFormatMode,
    });

    const pacingMode =
      options.pacingMode ||
      (resolvedStoryFormat === "EXPLAINER" ? "deep-dive" : "flash");

    interface PlannedSlot {
      slotType: SegmentSlotType;
      slotLabel: string;
      narrativeRole: EditorialNarrativeBeatRole;
      text: string;
      mood: Mood;
      cameraMovement: CameraMovement;
      style: TextPlacement;
      minSec: number;
      maxSec: number;
      preferArchivalMedia: boolean;
      factIds: string[];
      directorCue: SegmentDirectorCue;
      sceneFactory: (
        hasArchivalPhoto: boolean,
        previousSceneType?: NewsSceneSpec["type"]
      ) => NewsSceneSpec | undefined;
    }

    const plannedSlots: PlannedSlot[] = [];

    let prevSlotBeatInput: { text: string; directorCue?: SegmentDirectorCue; category?: string } | null = null;
    const makeSlotDirectorCue = (
      segmentText: string,
      role: EditorialNarrativeBeatRole,
      factIds: string[]
    ): SegmentDirectorCue => {
      const cue = buildDirectorCueForSegment({
        segmentText,
        role,
        factIds,
        dossier: traceableDossier,
        facts: normalizedFacts,
        category: broadcastCategory,
        previousBeat: prevSlotBeatInput,
      });
      prevSlotBeatInput = { text: segmentText, directorCue: cue, category: broadcastCategory };
      return cue;
    };

    if (options.includeColdOpenHook) {
      const hookFactIds = reasoning.narrativePlan.beats[0]?.factIds || [];
      const hookCue = makeSlotDirectorCue(synthesized.hook, "HOOK", hookFactIds);
      const coldOpenKicker =
        options.worldRoundupKicker ||
        (broadcastCategory ? `LE JOUR EN CLAIR · ${broadcastCategory.toUpperCase()}` : "LE JOUR EN CLAIR");
      const isWorldRoundupScene = Boolean(
        options.isWorldRoundup ||
          (options.worldRoundupKicker &&
            /24 heures|g[ée]opolitique|monde/i.test(options.worldRoundupKicker))
      );
      const roundupBadge =
        options.broadcastStyle === "TOP_5_24H"
          ? "TOP 5 • MONDE"
          : options.broadcastStyle === "ONE_MINUTE_BRIEF"
            ? "FLASH MONDE"
            : "GÉOPOLITIQUE";
      const roundupDateStamp =
        options.worldRoundupDateStamp ||
        (sourceArticle.pubdate && !Number.isNaN(Date.parse(sourceArticle.pubdate))
          ? new Date(sourceArticle.pubdate).toLocaleDateString("fr-FR")
          : undefined);
      const roundupHeadlines = (options.worldRoundupHeadlines || [])
        .map((h) => h.trim())
        .filter(Boolean)
        .slice(0, 3);
      plannedSlots.push({
        slotType: "HOOK",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "ACCROCHE 0-3s"),
        narrativeRole: "HOOK",
        text: synthesized.hook,
        mood: "dramatic",
        cameraMovement: "zoom-in",
        style: "bottom",
        minSec: 2.5,
        maxSec: 3.3,
        preferArchivalMedia: false,
        factIds: hookFactIds,
        directorCue: hookCue,
        sceneFactory: () => ({
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          kicker: coldOpenKicker,
          headline: "",
          highlightWords:
            hookCue.kineticWords.length > 0
              ? hookCue.kineticWords.slice(0, 3)
              : pickHighlightWords(synthesized.hook),
          alignment: "center",
          ...(isWorldRoundupScene
            ? {
                worldRoundup: {
                  badge: roundupBadge,
                  accentNumber: "24",
                  accentLabel: "HEURES",
                  ...(roundupDateStamp ? { dateStamp: roundupDateStamp } : {}),
                  ...(roundupHeadlines.length > 0 ? { headlines: roundupHeadlines } : {}),
                },
              }
            : {}),
        }),
      });
    }

    if (pacingMode === "deep-dive") {
      // 1. QUOI ? (4-5s) -> ARCHIVAL photo or semantic scene / kinetic-type fallback
      if (synthesized.beats.quoi) {
        const quoiFactIds =
          reasoning.narrativePlan.beats.find((b) => b.role === "WHAT_HAPPENED")?.factIds || [];
        const quoiCue = makeSlotDirectorCue(synthesized.beats.quoi, "WHAT_HAPPENED", quoiFactIds);
        plannedSlots.push({
          slotType: "QUOI",
          slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "QUOI"),
          narrativeRole: "WHAT_HAPPENED",
          text: synthesized.beats.quoi,
          mood: "neutral",
          cameraMovement: "zoom-in",
          style: "bottom",
          minSec: 4.0,
          maxSec: 5.5,
          preferArchivalMedia: true,
          factIds: quoiFactIds,
          directorCue: quoiCue,
          sceneFactory: (hasArchival, previousSceneType) =>
            hasArchival
              ? undefined
              : routeSemanticSceneForSegment({
                  caption: synthesized.beats.quoi,
                  facts: normalizedFacts,
                  category: broadcastCategory,
                  slotType: "QUOI",
                  hasFittedExternalMedia: false,
                  title,
                  storyFormat: resolvedStoryFormat,
                  isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
                  causalLinks: reasoning.causalAnalysis.links,
                  affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
                  unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
                  directorCue: quoiCue,
                  storyArchetype,
                  previousSceneType,
                  isWorldRoundup,
                }) || {
                  type: "kinetic-type",
                  provenance: "ORIGINAL_GRAPHIC",
                  kicker: "QUOI ?",
                  headline: "",
                  highlightWords:
                    quoiCue.kineticWords.length > 0
                      ? quoiCue.kineticWords.slice(0, 3)
                      : pickHighlightWords(synthesized.beats.quoi),
                  alignment: "left",
                },
        });
      }

      // 2. POURQUOI ? (6-8s) -> offline-map (geo) | d3-chart (comparable numbers or timeline) | whiteboard
      if (synthesized.beats.pourquoi) {
        const geoPair = resolveGeoPairFromText({
          text: `${title} ${synthesized.beats.pourquoi}`,
          facts: normalizedFacts,
          category: broadcastCategory,
        });
        const chartSpec = extractVerifiedChartSpec(
          normalizedFacts,
          title,
          synthesized.beats.pourquoi
        );
        const timelineSpec = extractVerifiedTimelineSpec(
          normalizedFacts,
          title,
          synthesized.beats.pourquoi
        );

        const whyFactIds =
          reasoning.narrativePlan.beats.find((b) => b.role === "WHY_HOW")?.factIds || [];
        const whyCue = makeSlotDirectorCue(synthesized.beats.pourquoi, "WHY_HOW", whyFactIds);
        plannedSlots.push({
          slotType: "POURQUOI",
          slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "POURQUOI"),
          narrativeRole: "WHY_HOW",
          text: synthesized.beats.pourquoi,
          mood: "dramatic",
          cameraMovement: "pan-right",
          style: "bottom",
          minSec: 6.0,
          maxSec: 8.2,
          preferArchivalMedia: false,
          factIds: whyFactIds,
          directorCue: whyCue,
          sceneFactory: (_hasArchival, previousSceneType) => {
            if (
              storyArchetype === "GEO_INCIDENT" &&
              geoPair &&
              previousSceneType !== "offline-map"
            ) {
              const primary = geoPair.primary;
              const secondary = geoPair.secondary;
              return {
                type: "offline-map",
                provenance: "PUBLIC_DATA",
                location: {
                  lat: primary.lat,
                  lon: primary.lon,
                  zoomStart: geoPair.zoomStart,
                  zoomEnd: geoPair.zoomStart + 1.2,
                },
                placeName: primary.placeName,
                countryCode: primary.countryCode,
                regionFocus: geoPair.regionFocus,
                ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
                ...(isGeoConflictIncidentText(`${title} ${synthesized.beats.pourquoi}`)
                  ? { conflictTint: true }
                  : {}),
                ...(formattedSourceDate ? { dateLabel: formattedSourceDate } : {}),
                ...(whyCue.pressCard ? { pressCard: whyCue.pressCard } : {}),
                ...(secondary
                  ? {
                      secondaryLocation: {
                        lat: secondary.lat,
                        lon: secondary.lon,
                      },
                      secondaryLabel: secondary.placeName,
                    }
                  : {}),
                ...(geoPair.sourceFactIds.length > 0
                  ? { sourceFactIds: geoPair.sourceFactIds }
                  : {}),
                title: "POURQUOI ?",
              };
            }
            if (chartSpec && previousSceneType !== "d3-chart") {
              return chartSpec;
            }
            if (timelineSpec && previousSceneType !== "d3-chart") {
              return timelineSpec;
            }
            const routedWhy = routeSemanticSceneForSegment({
              caption: synthesized.beats.pourquoi,
              facts: normalizedFacts,
              category: broadcastCategory,
              slotType: "POURQUOI",
              hasFittedExternalMedia: false,
              title,
              storyFormat: resolvedStoryFormat,
              isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
              causalLinks: reasoning.causalAnalysis.links,
              affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
              unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
              directorCue: whyCue,
              storyArchetype,
              previousSceneType,
              isWorldRoundup,
            });
            if (routedWhy && routedWhy.type !== previousSceneType) {
              return routedWhy;
            }
            if (reasoning.narrativePlan.isBreakingLimitedUpdate || previousSceneType === "whiteboard") {
              return {
                type: "kinetic-type",
                provenance: "ORIGINAL_GRAPHIC",
                kicker: "POINT DE VIGILANCE",
                headline: "",
                highlightWords:
                  whyCue.kineticWords.length > 0
                    ? whyCue.kineticWords.slice(0, 3)
                    : pickHighlightWords(synthesized.beats.pourquoi),
                alignment: "left",
              };
            }
            if (resolvedStoryFormat === "EXPLAINER") {
              const causalBoard = buildMultiStepCausalWhiteboardScene({
                title: "Comprendre les causes",
                causalLinks: reasoning.causalAnalysis.links,
                unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
              });
              if (causalBoard) return causalBoard;
            }
            return {
              type: "whiteboard",
              provenance: "ORIGINAL_GRAPHIC",
              headline: "Comprendre les causes",
              paperStyle: "grid",
              elements: [
                {
                  kind: "box",
                  label: buildConciseWhiteboardLabel(
                    synthesized.beats.quoi || synthesized.hook,
                    "Fait :"
                  ),
                  xNorm: 0.08,
                  yNorm: 0.25,
                  wNorm: 0.84,
                  hNorm: 0.16,
                },
                {
                  kind: "arrow",
                  xNorm: 0.5,
                  yNorm: 0.42,
                  toXNorm: 0.5,
                  toYNorm: 0.51,
                },
                {
                  kind: "callout",
                  label: buildConciseWhiteboardLabel(synthesized.beats.pourquoi, "Cause :"),
                  xNorm: 0.08,
                  yNorm: 0.53,
                  wNorm: 0.84,
                  hNorm: 0.18,
                },
              ],
            };
          },
        });
      }

      // 3. ET POUR LA FRANCE ? / PORTÉE & ENJEUX (5-7s) -> emitted only when distinct grounded impact exists
      const pourLaFranceText = synthesized.beats.pourLaFrance;
      if (pourLaFranceText) {
        const franceNum = extractBigNumberFromText(pourLaFranceText, normalizedFacts);
        const impactSlotName = involvesFrance ? "ET POUR LA FRANCE ?" : "PORTÉE & ENJEUX";
        const impactBadge = involvesFrance ? "🇫🇷 ET POUR LA FRANCE ?" : "🌍 PORTÉE & ENJEUX";
        const impactFactIds =
          reasoning.narrativePlan.beats.find((b) => b.role === "CONCRETE_IMPACT")?.factIds || [];
        const impactCue = makeSlotDirectorCue(pourLaFranceText, "CONCRETE_IMPACT", impactFactIds);
        plannedSlots.push({
          slotType: "FRANCE",
          slotLabel: makeSlotLabel(storyNumber, broadcastCategory, impactSlotName),
          narrativeRole: "CONCRETE_IMPACT",
          text: pourLaFranceText,
          mood: "hopeful",
          cameraMovement: "zoom-out",
          style: "bottom",
          minSec: 5.0,
          maxSec: 7.2,
          preferArchivalMedia: false,
          factIds: impactFactIds,
          directorCue: impactCue,
          sceneFactory: (_hasArchival, previousSceneType) => {
            if (franceNum && previousSceneType !== "big-number") {
              return {
                type: "big-number",
                provenance: "ORIGINAL_GRAPHIC",
                formattedValue: franceNum.formattedValue,
                unit: franceNum.unit,
                ...(franceNum.sourceFactIds.length > 0
                  ? { sourceFactIds: franceNum.sourceFactIds }
                  : {}),
                badgeLabel: impactBadge,
              };
            }
            const routedFrance = routeSemanticSceneForSegment({
              caption: pourLaFranceText,
              facts: normalizedFacts,
              category: broadcastCategory,
              slotType: "FRANCE",
              hasFittedExternalMedia: false,
              title,
              storyFormat: resolvedStoryFormat,
              isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
              causalLinks: reasoning.causalAnalysis.links,
              affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
              unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
              directorCue: impactCue,
              storyArchetype,
              previousSceneType,
              isWorldRoundup,
            });
            if (routedFrance && routedFrance.type !== previousSceneType) {
              return routedFrance;
            }
            return {
              type: "kinetic-type",
              provenance: "ORIGINAL_GRAPHIC",
              kicker: impactSlotName,
              headline: "",
              highlightWords:
                impactCue.kineticWords.length > 0
                  ? impactCue.kineticWords.slice(0, 3)
                  : pickHighlightWords(pourLaFranceText),
              alignment: "center",
            };
          },
        });
      }
    } else {
      // Rapid-Fire Flash (Stories 3, 4 & 5 — 1 Segment, ~8-10s)
      const flashText = `${synthesized.flashLines[0]} ${synthesized.flashLines[1]}`.trim();
      const flashNum = extractBigNumberFromText(flashText, normalizedFacts);
      const flashGeo = resolveGeoPairFromText({
        text: `${title} ${flashText}`,
        facts: normalizedFacts,
        category: broadcastCategory,
      });
      const flashFactIds = normalizedFacts.slice(0, 2).map((f) => f.id || "fact-1");
      const flashCue = makeSlotDirectorCue(flashText, "WHAT_HAPPENED", flashFactIds);

      plannedSlots.push({
        slotType: "FLASH",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "FLASH"),
        narrativeRole: "WHAT_HAPPENED",
        text: flashText,
        mood: isSensitive ? "neutral" : "upbeat",
        cameraMovement: "zoom-in",
        style: "bottom",
        minSec: 8.0,
        maxSec: 9.8,
        preferArchivalMedia: true,
        factIds: flashFactIds,
        directorCue: flashCue,
        sceneFactory: (hasArchival, previousSceneType) => {
          if (hasArchival) return undefined;
          const semanticFlash = routeSemanticSceneForSegment({
            caption: flashText,
            facts: normalizedFacts,
            category: broadcastCategory,
            slotType: "FLASH",
            hasFittedExternalMedia: false,
            title,
            storyFormat: resolvedStoryFormat,
            isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
            causalLinks: reasoning.causalAnalysis.links,
            affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
            unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
            directorCue: flashCue,
            storyArchetype,
            previousSceneType,
            isWorldRoundup,
          });
          if (semanticFlash && semanticFlash.type !== "kinetic-type") {
            return semanticFlash;
          }
          if (flashNum && previousSceneType !== "big-number") {
            return {
              type: "big-number",
              provenance: "ORIGINAL_GRAPHIC",
              formattedValue: flashNum.formattedValue,
              unit: flashNum.unit,
              ...(flashNum.sourceFactIds.length > 0
                ? { sourceFactIds: flashNum.sourceFactIds }
                : {}),
              badgeLabel: `FLASH · ${formatCategoryBadge(broadcastCategory)}`,
            };
          }
          if (
            storyArchetype === "GEO_INCIDENT" &&
            flashGeo &&
            previousSceneType !== "offline-map"
          ) {
            return {
              type: "offline-map",
              provenance: "PUBLIC_DATA",
              location: {
                lat: flashGeo.primary.lat,
                lon: flashGeo.primary.lon,
                zoomStart: flashGeo.zoomStart,
              },
              placeName: flashGeo.primary.placeName,
              countryCode: flashGeo.primary.countryCode,
              regionFocus: flashGeo.regionFocus,
              ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
              ...(isGeoConflictIncidentText(`${title} ${flashText}`)
                ? { conflictTint: true }
                : {}),
              ...(formattedSourceDate ? { dateLabel: formattedSourceDate } : {}),
              ...(flashCue.pressCard ? { pressCard: flashCue.pressCard } : {}),
              ...(flashGeo.secondary
                ? {
                    secondaryLocation: {
                      lat: flashGeo.secondary.lat,
                      lon: flashGeo.secondary.lon,
                    },
                    secondaryLabel: flashGeo.secondary.placeName,
                  }
                : {}),
              ...(flashGeo.sourceFactIds.length > 0
                ? { sourceFactIds: flashGeo.sourceFactIds }
                : {}),
            };
          }
          return {
            type: "kinetic-type",
            provenance: "ORIGINAL_GRAPHIC",
            kicker: formatCategoryBadge(broadcastCategory),
            headline: "",
            highlightWords:
              flashCue.kineticWords.length > 0
                ? flashCue.kineticWords.slice(0, 3)
                : pickHighlightWords(synthesized.flashLines[0]),
            alignment: "center",
          };
        },
      });
    }

    if (options.includePunchyClosing && synthesized.closing) {
      const closingFactIds =
        reasoning.narrativePlan.beats.find((b) => b.role === "WHAT_HAPPENS_NEXT")?.factIds || [];
      const closingCue = makeSlotDirectorCue(synthesized.closing, "WHAT_HAPPENS_NEXT", closingFactIds);
      plannedSlots.push({
        slotType: "OUTRO",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "CLÔTURE"),
        narrativeRole: "WHAT_HAPPENS_NEXT",
        text: synthesized.closing,
        mood: isSensitive ? "neutral" : "hopeful",
        cameraMovement: "zoom-out",
        style: "middle",
        minSec: 2.8,
        maxSec: 4.2,
        preferArchivalMedia: false,
        factIds: closingFactIds,
        directorCue: closingCue,
        sceneFactory: () => ({
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          kicker: isSensitive ? "À RETENIR" : "SUITE & ENJEUX",
          headline: "",
          highlightWords:
            closingCue.kineticWords.length > 0
              ? closingCue.kineticWords.slice(0, 3)
              : pickHighlightWords(synthesized.closing),
          alignment: "center",
        }),
      });
    }

    const sentences = plannedSlots.map((slot) => slot.text);
    const draftSegmentsForPlan: SegmentType[] = plannedSlots.map((slot, index) => ({
      id: `${storyNumber || 1}-${slot.slotType.toLowerCase()}-${index + 1}`,
      type: "segment",
      mood: slot.mood,
      style: slot.style,
      cameraMovement: slot.cameraMovement,
      text: slot.text,
      texts: [{ type: "text", line_id: index + 1, text: slot.text }],
      category: broadcastCategory,
      slotType: slot.slotType,
      narrativeRole: slot.narrativeRole,
      sourceFactIds: slot.factIds,
    }));
    const preliminaryVisualPlan = buildStoryVisualPlan({
      segments: draftSegmentsForPlan,
      title,
      facts: normalizedFacts,
      reasoning,
      storyFormat: resolvedStoryFormat,
      isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
      category: broadcastCategory,
    });
    const skipSlotIndices = new Set(
      plannedSlots
        .map((slot, idx) => (!slot.preferArchivalMedia ? idx : -1))
        .filter((idx) => idx >= 0)
    );
    const dedupWarnings: EditionMediaDeduplicationWarning[] = [];

    let openverseMediaList: (MediaResult | null)[] = [];
    let leJourSubBeatLists: MediaAsset[][] = [];
    if (!options.mediaProviders || options.mediaProviders.length > 0) {
      try {
        [openverseMediaList, leJourSubBeatLists] = await Promise.all([
          fetchMediaCollectionForSegments(title, sentences, content, {
            orientation: mediaOrientation,
            editorialLayoutMode: resolvedEditorialLayoutMode,
            providers: options.mediaProviders,
            facts: normalizedFacts,
            visualRequirements: preliminaryVisualPlan.requirements,
            storyArchetype,
            usedExactKeys: options.usedExactKeys,
            usedNearKeys: options.usedNearKeys,
            skipSegmentIndices: skipSlotIndices,
            storyId: projectId,
            segmentIds: draftSegmentsForPlan.map((s) => String(s.id)),
            deduplicationWarningsOut: dedupWarnings,
          }),
          fetchSubBeatMediaForSegments(title, sentences, content, {
            orientation: mediaOrientation,
            providers: options.mediaProviders,
            facts: normalizedFacts,
            visualRequirements: preliminaryVisualPlan.requirements,
            storyArchetype,
            maxAssetsPerSegment: 4,
          }),
        ]);
      } catch (mediaErr) {
        console.warn("[ArticleGenerator] Échec de la recherche média multi-fournisseurs :", mediaErr);
      }
    }

    let currentTime = 0;
    let previousSceneType: NewsSceneSpec["type"] | undefined;
    const segments: SegmentType[] = plannedSlots.map((slot, index) => {
      const naturalMaxSec =
        !broadcastStyle && durationOption === "standard"
          ? Math.max(
              slot.maxSec,
              Math.round((countSpokenWords(slot.text) / WORDS_PER_SECOND + 0.5) * 10) / 10
            )
          : slot.maxSec;
      const segDuration = estimateSpokenDuration(slot.text, slot.minSec, naturalMaxSec);
      const start = Math.round(currentTime * 10) / 10;
      const end = Math.round((currentTime + segDuration) * 10) / 10;
      currentTime = end;

      const openverseItem = slot.preferArchivalMedia ? openverseMediaList[index] : null;
      const hasArchival = Boolean(openverseItem?.url);
      const mainMedia = buildMainMediaFromOpenverse(openverseItem, index, title);
      const subBeatsForSeg = leJourSubBeatLists[index] || [];
      const rawScene = slot.sceneFactory(hasArchival, previousSceneType);
      const scene = attachDocumentaryMediaToScene(rawScene, openverseItem);
      previousSceneType = !hasArchival && scene ? scene.type : undefined;

      return {
        id: `${storyNumber || 1}-${slot.slotType.toLowerCase()}-${index + 1}`,
        type: "segment",
        mood: slot.mood,
        style: slot.style,
        cameraMovement: slot.cameraMovement,
        text: slot.text,
        texts: [
          {
            type: "text",
            line_id: index + 1,
            text: slot.text,
            who: "default",
            start,
            end,
            displayText: slot.text,
          },
        ],
        ...(mainMedia ? { mainMedia, images: [mainMedia] } : {}),
        ...(subBeatsForSeg.length > 0 ? { subBeatAssets: subBeatsForSeg } : {}),
        scene,
        category: broadcastCategory,
        storyNumber,
        sourceDate: formattedSourceDate,
        editorialBeats: synthesized.beats,
        slotType: slot.slotType,
        slotLabel: slot.slotLabel,
        narrativeRole: slot.narrativeRole,
        sourceFactIds: slot.factIds,
        ...(() => {
          const ids = new Set(
            (slot.factIds || [])
              .map((fid) => normalizedFacts.find((f) => f.id === fid)?.sourceId)
              .filter((sid): sid is string => Boolean(sid))
          );
          if (ids.size > 0) return { sourceIds: Array.from(ids) };
          return traceableDossier.sources[0]?.sourceId
            ? { sourceIds: [traceableDossier.sources[0].sourceId] }
            : {};
        })(),
        directorCue: slot.directorCue,
        ...(index === 0 && synthesized.hookVariants.length > 0
          ? { hookVariants: synthesized.hookVariants }
          : {}),
        start,
        end,
      };
    });

    const builtPlan = buildStoryVisualPlan({
      segments,
      title,
      facts: normalizedFacts,
      reasoning,
      storyFormat: resolvedStoryFormat,
      isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
      category: broadcastCategory,
      storyArchetype,
      isWorldRoundup,
    });
    const visualPlan: StoryVisualPlan =
      dedupWarnings.length > 0
        ? { ...builtPlan, editionMediaWarnings: dedupWarnings }
        : builtPlan;
    const plannedSegments = attachAdvisoryVisualPlanToSegments(segments, visualPlan);

    const scriptQuality = evaluateScriptQuality(plannedSegments, sourceArticle, normalizedFacts, {
      isSensitive,
    });
    const editorialIntelligence = buildEditorialIntelligenceBundle({
      dossier: traceableDossier,
      segments: plannedSegments,
      reasoning,
      generatorMode: synthesized.generatorMode,
      fallbackUsed: synthesized.fallbackUsed,
      fallbackReason: synthesized.fallbackReason,
      sourceArticle,
      scriptQuality,
      durationOption,
    });

    const manuscript: ManuscriptType = {
      meta: {
        title,
        pubdate: pubdate || new Date().toISOString(),
        byline,
        articleUrl: projectId,
        uniqueId: `tab-${projectId}-${Date.now()}`,
        durationOption,
        editorialFormat: options.editorialFormat,
        editorialLayoutMode: resolvedEditorialLayoutMode,
        storyFormatMode,
        appliedStoryFormat: resolvedStoryFormat,
        isSensitive,
        scriptQuality,
        editorialIntelligence,
        visualPlan,
        sources: sourceUrl ? [{ name: publisher || "Source originale", url: sourceUrl }] : [],
        audio: {
          src: "/assets/voice-sample.wav",
        },
      },
      segments: plannedSegments,
      media: plannedSegments.map((s) => s.mainMedia!).filter(Boolean),
    };

    const branchScriptRichness =
      pass2Richness ||
      evaluateScriptRichness(buildSlotsFromSegments(plannedSegments), {
        driftAudit: auditedDrift,
      });

    const sourceMetadata: TabSourceMetadata = {
      facts: normalizedFacts,
      extractedAt: sourceArticle.importedAt,
      sourceTitle: title,
      scriptQuality,
      editorialIntelligence,
      ...(branchScriptRichness ? { scriptRichness: branchScriptRichness } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(accessStatus ? { accessStatus } : {}),
      ...(canonicalPublisher ? { canonicalPublisher } : {}),
    };

    return {
      projectId,
      manuscript,
      sourceArticle,
      facts: normalizedFacts,
      sourceMetadata,
      editorialBeats: synthesized.beats,
      editorialIntelligence,
      visualPlan,
      broadcastCategory,
      editorialLayoutMode: resolvedEditorialLayoutMode,
      storyFormatMode,
      appliedStoryFormat: resolvedStoryFormat,
    };
  }

  // ============================================================================
  // STANDARD SINGLE-STORY GENERATION (P3.1/P3.2 Hybrid Format + Ollama + Deterministic Fallback)
  // ============================================================================
  options.onProgress?.("Synthèse éditoriale explicative");

  const customAngleDirective =
    config.manuscript?.script_prompt &&
    config.manuscript.script_prompt.trim() !== EDITORIAL_RULES_PROMPT.trim()
      ? config.manuscript.script_prompt.trim()
      : undefined;

  const synthesisAttempt = await synthesizeExplanatoryNarrativeWithOllama({
    title,
    reasoning,
    isSensitive,
    angleDirective: customAngleDirective,
  });

  const roleSlotMap: Record<
    EditorialNarrativeBeatRole,
    { role: EditorialNarrativeBeatRole; slotType: SegmentSlotType; slotName: string; mood: Mood; camera: CameraMovement; style: TextPlacement }
  > = {
    HOOK: { role: "HOOK", slotType: "HOOK", slotName: "ACCROCHE", mood: "dramatic", camera: "zoom-in", style: "bottom" },
    WHAT_HAPPENED: {
      role: "WHAT_HAPPENED",
      slotType: "QUOI",
      slotName: resolvedStoryFormat === "DAILY_NEWS" ? "ESSENTIEL" : "FAITS CLÉS",
      mood: "neutral",
      camera: "pan-right",
      style: "bottom",
    },
    CONTEXT: { role: "CONTEXT", slotType: "POURQUOI", slotName: "CONTEXTE", mood: "neutral", camera: "pan-left", style: "middle" },
    WHY_HOW: { role: "WHY_HOW", slotType: "POURQUOI", slotName: "CONTEXTE & MÉCANISMES", mood: "dramatic", camera: "zoom-out", style: "middle" },
    QUOTES: { role: "QUOTES", slotType: "QUOI", slotName: "CITATIONS", mood: "mellow", camera: "pan-left", style: "middle" },
    WHO_IS_AFFECTED: {
      role: "WHO_IS_AFFECTED",
      slotType: "FRANCE",
      slotName: "PUBLICS CONCERNÉS",
      mood: "neutral",
      camera: "pan-right",
      style: "bottom",
    },
    CONCRETE_IMPACT: {
      role: "CONCRETE_IMPACT",
      slotType: "FRANCE",
      slotName: resolvedStoryFormat === "DAILY_NEWS" ? "PORTÉE IMMÉDIATE" : "IMPACT CONCRET",
      mood: isSensitive ? "neutral" : "hopeful",
      camera: "pan-left",
      style: "bottom",
    },
    WHAT_HAPPENS_NEXT: {
      role: "WHAT_HAPPENS_NEXT",
      slotType: "OUTRO",
      slotName: isSensitive ? "SUIVI & LIMITES" : "SUITE & ENJEUX",
      mood: isSensitive ? "neutral" : "upbeat",
      camera: "zoom-out",
      style: "top",
    },
    VIGILANCE: { role: "VIGILANCE", slotType: "OUTRO", slotName: "POINT DE VIGILANCE", mood: "neutral", camera: "none", style: "bottom" },
  };

  const buildDeterministicStandardBeats = (): Array<{
    role: EditorialNarrativeBeatRole;
    slotType: SegmentSlotType;
    slotName: string;
    text: string;
    factIds: string[];
    mood: Mood;
    camera: CameraMovement;
    style: TextPlacement;
  }> => {
    const planBeats = reasoning.narrativePlan.beats;
    const grounded = buildFactGroundedFallbackScript({
      title,
      facts: normalizedFacts,
      sourceArticle,
      isSensitive,
    });

    let hookStandardText = "";
    const chosenNonHookStandardTexts: string[] = [];

    const pickDistinctBeatText = (
      candidates: Array<string | undefined>,
      targetWords: number,
      maxSentenceWords: number,
      allowHookTeaserExpansion = false
    ): string => {
      for (const rawCand of candidates) {
        const cand = (rawCand || "").trim();
        if (!cand || isHollowDiagnosticFallbackText(cand)) continue;
        if (isNearDuplicateBeatText(cand, chosenNonHookStandardTexts)) continue;
        if (
          chosenNonHookStandardTexts.some((prev) =>
            isRedundantEditorialText(cand, prev, { overlapThreshold: 0.5, ngramSize: 4 })
          )
        ) {
          continue;
        }
        if (hookStandardText) {
          if (normalizeHookKey(cand) === normalizeHookKey(hookStandardText)) continue;
          if (
            jaccardBeatOverlap(cand, hookStandardText) >= 0.72 ||
            isRedundantEditorialText(cand, hookStandardText, { overlapThreshold: 0.5, ngramSize: 6 })
          ) {
            continue;
          }
          if (!allowHookTeaserExpansion && isNearDuplicateBeatText(cand, [hookStandardText])) {
            continue;
          }
        }
        const composed = composeNaturalSpokenBeat([cand], targetWords, {
          maxSentenceWords,
        });
        if (!composed || isHollowDiagnosticFallbackText(composed)) continue;
        if (isNearDuplicateBeatText(composed, chosenNonHookStandardTexts)) continue;
        if (
          chosenNonHookStandardTexts.some((prev) =>
            isRedundantEditorialText(composed, prev, { overlapThreshold: 0.5, ngramSize: 4 })
          )
        ) {
          continue;
        }
        if (hookStandardText) {
          if (normalizeHookKey(composed) === normalizeHookKey(hookStandardText)) continue;
          if (
            jaccardBeatOverlap(composed, hookStandardText) >= 0.72 ||
            isRedundantEditorialText(composed, hookStandardText, { overlapThreshold: 0.5, ngramSize: 6 })
          ) {
            continue;
          }
          if (!allowHookTeaserExpansion && isNearDuplicateBeatText(composed, [hookStandardText])) {
            continue;
          }
        }
        chosenNonHookStandardTexts.push(composed);
        return composed;
      }
      return "";
    };

    const built: Array<{
      role: EditorialNarrativeBeatRole;
      slotType: SegmentSlotType;
      slotName: string;
      text: string;
      factIds: string[];
      mood: Mood;
      camera: CameraMovement;
      style: TextPlacement;
    }> = [];

    for (const planBeat of planBeats) {
      const slotMeta = roleSlotMap[planBeat.role] || roleSlotMap.WHAT_HAPPENED;
      let text = "";

      if (planBeat.role === "HOOK") {
        text =
          sanitizeSpokenFrenchSentence(planBeat.summary || "", 15) ||
          grounded.hook;
        if (text) hookStandardText = text;
      } else if (planBeat.role === "WHAT_HAPPENED") {
        const laterBeatFactIds = new Set(
          planBeats
            .filter((b) => b.role !== "HOOK" && b.role !== "WHAT_HAPPENED")
            .flatMap((b) => b.factIds || [])
        );
        const whatFallbackFacts = normalizedFacts
          .filter((f) => !laterBeatFactIds.has(f.id || ""))
          .map((f) => f.fact);
        text = pickDistinctBeatText(
          [
            planBeat.summary,
            reasoning.centralStory.keyChangeVsPriorSituation !==
            reasoning.centralStory.mostImportantFact
              ? reasoning.centralStory.keyChangeVsPriorSituation
              : undefined,
            grounded.quoi,
            ...whatFallbackFacts,
          ],
          planBeat.targetWords || (resolvedStoryFormat === "DAILY_NEWS" ? 20 : 28),
          resolvedStoryFormat === "DAILY_NEWS" ? 16 : 18,
          true
        );
      } else if (planBeat.role === "CONTEXT") {
        text = pickDistinctBeatText(
          [
            planBeat.summary,
            reasoning.background.contextRequiredForComprehension,
            reasoning.background.priorEventsOrDecisions[0],
          ],
          planBeat.targetWords || 24,
          18
        );
      } else if (planBeat.role === "WHY_HOW") {
        text = pickDistinctBeatText(
          [
            planBeat.summary,
            reasoning.causalAnalysis.plainMechanismSummary,
            reasoning.background.contextRequiredForComprehension,
          ],
          planBeat.targetWords || 32,
          18
        );
      } else if (planBeat.role === "WHO_IS_AFFECTED" || planBeat.role === "CONCRETE_IMPACT") {
        text = pickDistinctBeatText(
          [
            planBeat.summary,
            reasoning.consequencesAndImpact.mechanismToPublicImpact,
            reasoning.overlookedDimension.grounded ? reasoning.overlookedDimension.explanation : undefined,
          ],
          planBeat.targetWords || 28,
          18
        );
      } else if (planBeat.role === "QUOTES") {
        text = pickDistinctBeatText(
          [planBeat.summary],
          planBeat.targetWords || 20,
          16
        );
      } else if (planBeat.role === "WHAT_HAPPENS_NEXT" || planBeat.role === "VIGILANCE") {
        text = pickDistinctBeatText(
          [
            planBeat.summary,
            reasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines[0],
            reasoning.uncertaintyAndNextSteps.unconfirmedPoints[0],
            resolvedStoryFormat === "EXPLAINER" ? grounded.closing : undefined,
          ],
          planBeat.targetWords || 20,
          16
        );
      }

      if (!text) continue;
      built.push({
        role: slotMeta.role,
        slotType: slotMeta.slotType,
        slotName: slotMeta.slotName,
        text,
        factIds:
          planBeat.factIds && planBeat.factIds.length > 0
            ? planBeat.factIds
            : [reasoning.centralStory.mostImportantFactId],
        mood: slotMeta.mood,
        camera: slotMeta.camera,
        style: slotMeta.style,
      });
    }

    if (built.length === 0) {
      built.push({
        role: "HOOK",
        slotType: "HOOK",
        slotName: "ACCROCHE",
        text: grounded.hook,
        factIds: [reasoning.centralStory.mostImportantFactId],
        mood: "dramatic",
        camera: "zoom-in",
        style: "bottom",
      });
    }

    return built;
  };

  let chosenBeats = buildDeterministicStandardBeats();
  let generatorMode: "ollama" | "deterministic" = "deterministic";
  let fallbackUsed = !synthesisAttempt.ok;
  let fallbackReason = synthesisAttempt.fallbackReason;
  let llmHookVariants: string[] = [];

  if (synthesisAttempt.ok && synthesisAttempt.data) {
    const allowedRoles = new Set(reasoning.narrativePlan.beats.map((b) => b.role));
    const maxAllowedBeats =
      resolvedStoryFormat === "EXPLAINER"
        ? Math.max(5, reasoning.narrativePlan.beats.length)
        : Math.max(2, reasoning.narrativePlan.beats.length);
    const candidateBeats = synthesisAttempt.data.beats
      .slice(0, maxAllowedBeats)
      .map((b, idx) => {
        const upperRole = b.role.toUpperCase() as EditorialNarrativeBeatRole;
        const mapped =
          roleSlotMap[upperRole] ||
          roleSlotMap[reasoning.narrativePlan.beats[idx]?.role || "WHAT_HAPPENED"] ||
          roleSlotMap.WHAT_HAPPENED;
        const budget = reasoning.narrativePlan.beats.find((pb) => pb.role === mapped.role)?.targetWords || 28;
        const cleanText =
          mapped.role === "HOOK"
            ? sanitizeSpokenFrenchSentence(b.text, 15)
            : composeNaturalSpokenBeat([b.text], Math.max(18, budget), { maxSentenceWords: 18 });
        return {
          ...mapped,
          text: cleanText,
          factIds: b.factIds && b.factIds.length > 0 ? b.factIds : [reasoning.centralStory.mostImportantFactId],
        };
      })
      .filter((b) => resolvedStoryFormat === "EXPLAINER" || allowedRoles.has(b.role) || b.role === "HOOK" || b.role === "WHAT_HAPPENED");

    const candidateSegments: SegmentType[] = candidateBeats.map((b, idx) => ({
      id: idx + 1,
      type: "segment",
      mood: b.mood,
      style: b.style,
      cameraMovement: b.camera,
      text: b.text,
      sourceFactIds: b.factIds,
      texts: [{ type: "text", line_id: idx + 1, text: b.text }],
    }));

    const validation = validateSynthesizedNarrative({
      segments: candidateSegments,
      dossier: traceableDossier,
      reasoning,
    });

    if (validation.valid && candidateBeats.length >= 2 && candidateBeats.every((b) => Boolean(b.text))) {
      chosenBeats = candidateBeats;
      generatorMode = "ollama";
      fallbackUsed = false;
      fallbackReason = undefined;
      llmHookVariants = (synthesisAttempt.data.hookVariants || [])
        .map((v) => sanitizeSpokenFrenchSentence(v, 15))
        .filter(Boolean);
    } else {
      fallbackUsed = true;
      fallbackReason =
        validation.issues[0] ||
        "Sortie Ollama rejetée par le contrôle de véracité — repli déterministe appliqué.";
    }
  }

  const sentences = chosenBeats.map((b) => b.text);
  const draftStandardSegments: SegmentType[] = chosenBeats.map((beat, index) => ({
    id: index + 1,
    type: "segment",
    mood: beat.mood,
    style: beat.style,
    cameraMovement: beat.camera,
    text: beat.text,
    texts: [{ type: "text", line_id: index + 1, text: beat.text }],
    category: broadcastCategory,
    slotType: beat.slotType,
    narrativeRole: beat.role,
    sourceFactIds: beat.factIds,
  }));
  const preliminaryVisualPlan = buildStoryVisualPlan({
    segments: draftStandardSegments,
    title,
    facts: normalizedFacts,
    reasoning,
    storyFormat: resolvedStoryFormat,
    isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
    category: broadcastCategory,
  });
  const standardDedupWarnings: EditionMediaDeduplicationWarning[] = [];

  let openverseMediaList: (MediaResult | null)[] = [];
  try {
    openverseMediaList = await fetchMediaCollectionForSegments(title, sentences, content, {
      orientation: mediaOrientation,
      editorialLayoutMode: resolvedEditorialLayoutMode,
      providers: options.mediaProviders,
      facts: normalizedFacts,
      visualRequirements: preliminaryVisualPlan.requirements,
      storyArchetype,
      usedExactKeys: options.usedExactKeys,
      usedNearKeys: options.usedNearKeys,
      storyId: projectId,
      segmentIds: draftStandardSegments.map((s) => String(s.id)),
      deduplicationWarningsOut: standardDedupWarnings,
    });
  } catch (mediaErr) {
    console.warn("[ArticleGenerator] Échec de la recherche média multi-fournisseurs :", mediaErr);
  }

  const derivedBeats: EditorialBeats = {
    quoi:
      chosenBeats.find((b) => b.role === "WHAT_HAPPENED")?.text ||
      "",
    pourquoi:
      chosenBeats.find((b) => b.role === "WHY_HOW")?.text ||
      "",
    pourLaFrance:
      chosenBeats.find((b) => b.role === "CONCRETE_IMPACT")?.text ||
      "",
  };

  const mergedHookVariants: string[] = [];
  const seenHookKeys = new Set<string>();
  for (const cand of [
    sentences[0] || "",
    ...llmHookVariants,
    ...reasoning.narrativePlan.hookAngles,
    ...buildDeterministicHookVariants({
      primaryHook: sentences[0] || "",
      title,
      facts: normalizedFacts,
      beats: derivedBeats,
      involvesFrance,
    }),
  ]) {
    const cleanVar = sanitizeSpokenFrenchSentence(cand, 15);
    const k = normalizeHookKey(cleanVar);
    if (cleanVar && k && !seenHookKeys.has(k)) {
      seenHookKeys.add(k);
      mergedHookVariants.push(cleanVar);
    }
    if (mergedHookVariants.length >= 3) break;
  }

  let currentTime = 0;
  let previousStandardSceneType: NewsSceneSpec["type"] | undefined;
  const segments: SegmentType[] = chosenBeats.map((beat, index) => {
    const wordCount = beat.text.split(/\s+/).filter(Boolean).length;
    const minSec = beat.role === "HOOK" ? 2.6 : resolvedStoryFormat === "DAILY_NEWS" ? 3.4 : 4.2;
    const maxSec = durationOption === "court" ? 6.5 : durationOption === "long" ? 26 : 16;
    const segDur = Math.max(minSec, Math.min(maxSec, Math.round((wordCount / WORDS_PER_SECOND + 0.5) * 10) / 10));
    const start = Math.round(currentTime * 10) / 10;
    const end = Math.round((currentTime + segDur) * 10) / 10;
    currentTime = end;

    const prevStandardBeat =
      index > 0 && chosenBeats[index - 1]
        ? { text: chosenBeats[index - 1].text, category: broadcastCategory }
        : null;
    const beatDirectorCue = buildDirectorCueForSegment({
      segmentText: beat.text,
      role: beat.role,
      factIds: beat.factIds,
      dossier: traceableDossier,
      facts: normalizedFacts,
      category: broadcastCategory,
      previousBeat: prevStandardBeat,
    });
    const openverseItem = openverseMediaList[index];
    const hasArchival = Boolean(openverseItem?.url);
    const mainMedia = buildMainMediaFromOpenverse(openverseItem, index, title);
    const semanticScene = !hasArchival
      ? routeSemanticSceneForSegment({
          caption: beat.text,
          facts: normalizedFacts,
          category: broadcastCategory,
          slotType: beat.slotType,
          hasFittedExternalMedia: false,
          title,
          storyFormat: resolvedStoryFormat,
          isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
          causalLinks: reasoning.causalAnalysis.links,
          affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
          unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
          directorCue: beatDirectorCue,
          storyArchetype,
          previousSceneType: previousStandardSceneType,
          isWorldRoundup,
        })
      : null;
    previousStandardSceneType = !hasArchival && semanticScene ? semanticScene.type : undefined;

    return {
      id: index + 1,
      type: "segment",
      mood: beat.mood,
      style: beat.style,
      cameraMovement: beat.camera,
      text: beat.text,
      texts: [
        {
          type: "text",
          line_id: index + 1,
          text: beat.text,
          who: "default",
          start,
          end,
          displayText: beat.text,
        },
      ],
      ...(mainMedia ? { mainMedia, images: [mainMedia] } : {}),
      ...(semanticScene ? { scene: semanticScene } : {}),
      category: broadcastCategory,
      storyNumber,
      sourceDate: formattedSourceDate,
      editorialBeats: derivedBeats,
      slotType: beat.slotType,
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, beat.slotName),
      narrativeRole: beat.role,
      sourceFactIds: beat.factIds,
      ...(() => {
        const ids = new Set(
          (beat.factIds || [])
            .map((fid) => normalizedFacts.find((f) => f.id === fid)?.sourceId)
            .filter((sid): sid is string => Boolean(sid))
        );
        if (ids.size > 0) return { sourceIds: Array.from(ids) };
        return traceableDossier.sources[0]?.sourceId
          ? { sourceIds: [traceableDossier.sources[0].sourceId] }
          : {};
      })(),
      directorCue: beatDirectorCue,
      ...(index === 0 && mergedHookVariants.length > 0 ? { hookVariants: mergedHookVariants } : {}),
      start,
      end,
    };
  });

  const builtVisualPlan = buildStoryVisualPlan({
    segments,
    title,
    facts: normalizedFacts,
    reasoning,
    storyFormat: resolvedStoryFormat,
    isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
    category: broadcastCategory,
    storyArchetype,
    isWorldRoundup,
  });
  const visualPlan: StoryVisualPlan =
    standardDedupWarnings.length > 0
      ? { ...builtVisualPlan, editionMediaWarnings: standardDedupWarnings }
      : builtVisualPlan;
  const plannedSegments = attachAdvisoryVisualPlanToSegments(segments, visualPlan);

  const scriptQuality = evaluateScriptQuality(plannedSegments, sourceArticle, normalizedFacts, {
    isSensitive,
  });
  const editorialIntelligence = buildEditorialIntelligenceBundle({
    dossier: traceableDossier,
    segments: plannedSegments,
    reasoning,
    generatorMode,
    fallbackUsed,
    fallbackReason,
    sourceArticle,
    scriptQuality,
    durationOption,
  });

  const manuscript: ManuscriptType = {
    meta: {
      title,
      pubdate: pubdate || new Date().toISOString(),
      byline,
      articleUrl: projectId,
      uniqueId: `tab-${projectId}-${Date.now()}`,
      durationOption,
      editorialFormat: options.editorialFormat,
      editorialLayoutMode: resolvedEditorialLayoutMode,
      storyFormatMode,
      appliedStoryFormat: resolvedStoryFormat,
      isSensitive,
      scriptQuality,
      editorialIntelligence,
      visualPlan,
      sources: sourceUrl ? [{ name: publisher || "Source originale", url: sourceUrl }] : [],
      audio: {
        src: "/assets/voice-sample.wav",
      },
    },
    segments: plannedSegments,
    media: plannedSegments.map((s) => s.mainMedia!).filter(Boolean),
  };

  const standardScriptRichness =
    pass2Richness ||
    evaluateScriptRichness(buildSlotsFromSegments(plannedSegments), {
      driftAudit: auditedDrift,
    });

  const sourceMetadata: TabSourceMetadata = {
    facts: normalizedFacts,
    extractedAt: sourceArticle.importedAt,
    sourceTitle: title,
    scriptQuality,
    editorialIntelligence,
    ...(standardScriptRichness ? { scriptRichness: standardScriptRichness } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(accessStatus ? { accessStatus } : {}),
    ...(canonicalPublisher ? { canonicalPublisher } : {}),
  };

  return {
    projectId,
    manuscript,
    sourceArticle,
    facts: normalizedFacts,
    sourceMetadata,
    editorialBeats: derivedBeats,
    editorialIntelligence,
    visualPlan,
    broadcastCategory,
    editorialLayoutMode: resolvedEditorialLayoutMode,
    storyFormatMode,
    appliedStoryFormat: resolvedStoryFormat,
  };
}



export interface CombinedResearchScriptResult {
  tab: Tab;
  readiness: ScriptGenerationReadiness;
  segments: SegmentType[];
  editorialBeats: EditorialBeats;
  editorialIntelligence: EditorialIntelligenceBundle;
  visualPlan?: StoryVisualPlan;
  scriptProvenance: ScriptProvenance;
  scriptQuality: ScriptQualityCheck;
}

function formatAttributedQuoteLine(params: {
  quote: string;
  speaker?: string;
  channelTitle?: string;
}): string {
  const cleanQuote = params.quote.replace(/[«»"“”]/g, "").replace(/\s+/g, " ").trim();
  const speaker = (params.speaker || params.channelTitle || "un intervenant").trim();
  const channel = params.channelTitle?.trim();
  const prefix =
    channel && !speaker.toLowerCase().includes(channel.toLowerCase())
      ? `Selon ${speaker} (${channel}) : `
      : `Selon ${speaker} : `;
  const trimmedQuote = trimFrenchSentenceSafely(cleanQuote, 18, {
    softSlack: 6,
    minWords: 6,
  });
  if (/[?!…]$/.test(trimmedQuote)) {
    return `${prefix}« ${trimmedQuote} »`;
  }
  const body = trimmedQuote.replace(/\.+$/g, "").trim();
  return `${prefix}« ${body} ».`;
}

export async function generateScriptFromCombinedResearch(
  tab: Tab,
  options: {
    teaseStoryTitle?: string;
    includeOpinionQuotes?: boolean;
    includeSpokenDisclaimer?: boolean;
    fetchMedia?: boolean;
    storyFormatMode?: HybridEditorialFormatMode;
    orientation?: MediaOrientation;
    usedExactKeys?: Set<string>;
    usedNearKeys?: Set<string>;
    mediaProviders?: MediaProviderId[];
    signal?: AbortSignal;
  } = {}
): Promise<CombinedResearchScriptResult> {
  const mediaOrientation: MediaOrientation = options.orientation || "portrait";
  const readiness = evaluateScriptGenerationReadiness(tab);
  if (!readiness.canGenerate) {
    throw new Error(
      readiness.blockingReasons[0] ||
        "Génération bloquée : vérifiez les sources externes et le dossier YouTube."
    );
  }

  const title = (
    tab.originalArticle?.title ||
    tab.manuscript?.meta?.title ||
    tab.externalSources?.[0]?.title ||
    "Actualité vérifiée"
  ).trim();
  const publisher =
    tab.originalArticle?.publisher ||
    tab.externalSources?.find((s) => s.sourceKind !== "youtube")?.publisher ||
    tab.sources?.[0]?.name ||
    "Rédaction";
  const pubdate =
    tab.originalArticle?.pubdate ||
    tab.manuscript?.meta?.pubdate ||
    new Date().toISOString();
  const formattedSourceDate = formatFrenchSourceDate(tab.eventDate || pubdate);
  const broadcastCategory = resolveEffectiveBroadcastCategory({
    requestedBroadcastCategory: tab.broadcastCategory,
    newsCategory: tab.category,
    title,
    content: tab.originalArticle?.content,
    facts: tab.sourceMetadata?.facts,
  });
  const storyNumber = tab.storyOrder;
  const durationOption = tab.durationOption || tab.manuscript?.meta?.durationOption || "standard";
  const isSensitive = Boolean(
    tab.isSensitive ||
      tab.manuscript?.meta?.isSensitive ||
      isSensitiveTopic(`${title} ${tab.originalArticle?.content || ""}`)
  );

  const dossier = tab.youtubeDossier;
  const isPaywalledOrPartial =
    tab.accessStatus === "paywalled" ||
    tab.accessStatus === "partial_rss" ||
    Boolean(tab.originalArticle?.isPaywalled) ||
    Boolean(tab.extractionWarning);

  const traceableDossier = buildTraceableResearchDossier({
    title,
    publisher,
    pubdate,
    isSensitive,
    isPartialOrPaywalled: isPaywalledOrPartial,
    sourceArticle: tab.originalArticle,
    facts: tab.sourceMetadata?.facts,
    externalSources: tab.externalSources,
    youtubeDossier: dossier,
  });

  const combinedFacts = traceableDossier.facts;
  const rejectedClaims = traceableDossier.rejectedClaims;
  const verifiedClaims = traceableDossier.verifiedClaims;
  const opinionClaims = traceableDossier.opinionClaims;

  const syntheticSourceArticle: ArticleSourceData = tab.originalArticle || {
    title,
    publisher,
    pubdate,
    url: tab.articleUrl,
    content: traceableDossier.rawSourceText,
    importedAt: new Date().toISOString(),
    fetcherId: "combined-research",
  };

  const effectiveFormatMode: HybridEditorialFormatMode =
    options.storyFormatMode ||
    tab.storyFormatMode ||
    tab.manuscript?.meta?.storyFormatMode ||
    "AUTO";

  const reasoning = analyzeEditorialResearch(traceableDossier, {
    durationOption,
    editorialFormat: tab.manuscript?.meta?.editorialFormat,
    storyFormatMode: effectiveFormatMode,
  });
  const resolvedStoryFormat: ResolvedStoryFormat =
    reasoning.narrativePlan.formatDecision?.resolvedFormat ||
    reasoning.narrativePlan.recommendedFormatHint;

  const fallback = buildFactGroundedFallbackScript({
    title,
    facts: combinedFacts,
    sourceArticle: syntheticSourceArticle,
    isSensitive,
    teaseStoryTitle: options.teaseStoryTitle,
  });

  // Deterministic baseline from P3.1/P3.2 reasoning
  const plannedHook = reasoning.narrativePlan.beats.find((b) => b.role === "HOOK");
  const plannedWhat = reasoning.narrativePlan.beats.find((b) => b.role === "WHAT_HAPPENED");
  const plannedWhy = reasoning.narrativePlan.beats.find((b) => b.role === "WHY_HOW");
  const plannedImpact = reasoning.narrativePlan.beats.find((b) => b.role === "CONCRETE_IMPACT");

  let hookText =
    (plannedHook?.summary && sanitizeSpokenFrenchSentence(plannedHook.summary, 15)) ||
    sanitizeSpokenFrenchSentence(fallback.hook, 15) ||
    fallback.hook;

  const chosenCombinedTexts: string[] = [];
  const pickDistinctCombinedBeat = (
    candidates: Array<string | undefined>,
    budgetWords: number,
    fallbackLine?: string,
    allowHookTeaserExpansion = false
  ): string => {
    for (const rawCand of candidates) {
      const cand = (rawCand || "").trim();
      if (!cand || isHollowDiagnosticFallbackText(cand)) continue;
      if (isNearDuplicateBeatText(cand, chosenCombinedTexts)) continue;
      if (
        chosenCombinedTexts.some((prev) =>
          isRedundantEditorialText(cand, prev, { overlapThreshold: 0.5, ngramSize: 4 })
        )
      ) {
        continue;
      }
      if (hookText) {
        if (normalizeHookKey(cand) === normalizeHookKey(hookText)) continue;
        if (jaccardBeatOverlap(cand, hookText) >= 0.72) continue;
        if (
          !allowHookTeaserExpansion &&
          (isNearDuplicateBeatText(cand, [hookText]) ||
            isRedundantEditorialText(cand, hookText, { overlapThreshold: 0.5, ngramSize: 6 }))
        ) {
          continue;
        }
      }
      const composed = composeNaturalSpokenBeat([cand], budgetWords, {
        maxSentenceWords: 18,
      });
      if (!composed || isHollowDiagnosticFallbackText(composed)) continue;
      if (isNearDuplicateBeatText(composed, chosenCombinedTexts)) continue;
      if (
        chosenCombinedTexts.some((prev) =>
          isRedundantEditorialText(composed, prev, { overlapThreshold: 0.5, ngramSize: 4 })
        )
      ) {
        continue;
      }
      if (hookText) {
        if (normalizeHookKey(composed) === normalizeHookKey(hookText)) continue;
        if (jaccardBeatOverlap(composed, hookText) >= 0.72) continue;
        if (
          !allowHookTeaserExpansion &&
          (isNearDuplicateBeatText(composed, [hookText]) ||
            isRedundantEditorialText(composed, hookText, { overlapThreshold: 0.5, ngramSize: 6 }))
        ) {
          continue;
        }
      }
      chosenCombinedTexts.push(composed);
      return composed;
    }
    if (
      fallbackLine &&
      !isHollowDiagnosticFallbackText(fallbackLine) &&
      !isNearDuplicateBeatText(fallbackLine, chosenCombinedTexts) &&
      !chosenCombinedTexts.some((prev) =>
        isRedundantEditorialText(fallbackLine, prev, { overlapThreshold: 0.5, ngramSize: 4 })
      ) &&
      normalizeHookKey(fallbackLine) !== normalizeHookKey(hookText) &&
      jaccardBeatOverlap(fallbackLine, hookText) < 0.72 &&
      (allowHookTeaserExpansion ||
        (!isNearDuplicateBeatText(fallbackLine, [hookText]) &&
          !isRedundantEditorialText(fallbackLine, hookText, { overlapThreshold: 0.5, ngramSize: 6 })))
    ) {
      chosenCombinedTexts.push(fallbackLine);
      return fallbackLine;
    }
    return "";
  };

  let factsEstablishedText = pickDistinctCombinedBeat(
    [
      verifiedClaims[0]?.claimText,
      plannedWhat?.summary,
      combinedFacts[0]?.fact,
      ...combinedFacts.slice(1).map((f) => f.fact),
    ],
    24,
    fallback.quoi,
    false
  );

  const hasReviewedDossierSynthesis = Boolean(dossier) && effectiveFormatMode !== "DAILY_NEWS";

  let contextText =
    plannedWhy || hasReviewedDossierSynthesis
      ? pickDistinctCombinedBeat(
          [
            plannedWhy?.summary,
            reasoning.causalAnalysis.plainMechanismSummary,
            reasoning.background.contextRequiredForComprehension,
            reasoning.centralStory.keyChangeVsPriorSituation,
            ...combinedFacts.slice(1).map((f) => f.fact),
          ],
          28,
          resolvedStoryFormat === "EXPLAINER" || hasReviewedDossierSynthesis
            ? fallback.pourquoi
            : undefined
        )
      : "";

  let impactText =
    plannedImpact || resolvedStoryFormat === "EXPLAINER" || hasReviewedDossierSynthesis
      ? pickDistinctCombinedBeat(
          [
            plannedImpact?.summary,
            reasoning.consequencesAndImpact.mechanismToPublicImpact,
            reasoning.overlookedDimension.grounded ? reasoning.overlookedDimension.explanation : undefined,
            ...combinedFacts.slice(2).map((f) => f.fact),
          ],
          26,
          resolvedStoryFormat === "EXPLAINER" || hasReviewedDossierSynthesis
            ? fallback.pourLaFrance
            : undefined
        )
      : "";

  // Optional Ollama synthesis grounded in EditorialReasoningAnalysis (strictly validated)
  let generatorMode: "ollama" | "deterministic" = "deterministic";
  let fallbackUsed = true;
  let fallbackReason: string | undefined = "Ollama non sollicité ou hors ligne — mode déterministe appliqué.";

  const cappedQuotes =
    options.includeOpinionQuotes === false ? [] : traceableDossier.directQuotes.slice(0, 2);

  const ollamaCombined = await synthesizeExplanatoryNarrativeWithOllama({
    title,
    reasoning,
    isSensitive,
    directQuotes: cappedQuotes,
    signal: options.signal,
  });

  if (ollamaCombined.cancelled || options.signal?.aborted) {
    throw new OllamaCancelledError();
  }

  if (ollamaCombined.ok && ollamaCombined.data) {
    const findBeat = (role: string) =>
      ollamaCombined.data!.beats.find((b) => b.role.toUpperCase() === role)?.text;

    const llmHook = findBeat("HOOK");
    const llmWhat = findBeat("WHAT_HAPPENED");
    const llmWhy = findBeat("WHY_HOW");
    const llmImpact = findBeat("CONCRETE_IMPACT");

    const candHook = llmHook ? sanitizeSpokenFrenchSentence(llmHook, 15) : hookText;
    const candWhat = llmWhat
      ? composeNaturalSpokenBeat([llmWhat], 24, { maxSentenceWords: 18 })
      : factsEstablishedText;
    const candWhy = llmWhy
      ? composeNaturalSpokenBeat([llmWhy], 28, { maxSentenceWords: 18 })
      : contextText;
    const candImpact = llmImpact
      ? composeNaturalSpokenBeat([llmImpact], 26, { maxSentenceWords: 18 })
      : impactText;

    const testSegments: SegmentType[] = [candHook, candWhat, candWhy, candImpact]
      .filter((txt): txt is string => Boolean(txt && txt.trim()))
      .map((txt, idx) => ({
        id: `comb-cand-${idx}`,
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: txt,
        texts: [{ type: "text", line_id: idx + 1, text: txt }],
      }));

    const llmValidation = validateSynthesizedNarrative({
      segments: testSegments,
      dossier: traceableDossier,
      reasoning,
    });

    const hasRequiredLlmBeats =
      resolvedStoryFormat === "DAILY_NEWS"
        ? Boolean(candHook && candWhat)
        : Boolean(candHook && candWhat && candWhy && candImpact);

    if (llmValidation.valid && hasRequiredLlmBeats) {
      hookText = candHook;
      factsEstablishedText = candWhat;
      contextText = resolvedStoryFormat === "DAILY_NEWS" && !hasReviewedDossierSynthesis ? "" : candWhy;
      impactText = candImpact;
      generatorMode = "ollama";
      fallbackUsed = false;
      fallbackReason = undefined;
    } else {
      fallbackUsed = true;
      fallbackReason =
        llmValidation.issues[0] ||
        "Synthèse Ollama écartée par les garde-fous de véracité — repli déterministe appliqué.";
    }
  } else {
    fallbackUsed = true;
    fallbackReason = ollamaCombined.fallbackReason;
  }

  // 4. CITATIONS & POINTS DE VUE (only when explicit attributed quotes exist; capped at 1–2)
  const quotesBeatText =
    cappedQuotes.length > 0
      ? cappedQuotes.map((q) => formatAttributedQuoteLine(q)).join(" ")
      : "";

  // 6. POINT DE VIGILANCE (conditional triggers preserved; text specific to actual trigger)
  const hasContradiction = traceableDossier.contradictions.length > 0;
  const needsVigilanceBeat =
    hasContradiction ||
    isPaywalledOrPartial ||
    isSensitive ||
    opinionClaims.length > 0 ||
    rejectedClaims.length > 0;

  let vigilanceText = "";
  if (needsVigilanceBeat) {
    if (hasContradiction) {
      const contr = traceableDossier.contradictions[0];
      const contrSource = contr?.speaker || traceableDossier.youtubeChannelTitle;
      vigilanceText = contrSource
        ? `Point de vigilance : certaines déclarations attribuées à ${contrSource} divergent des bilans publics vérifiés.`
        : "Point de vigilance : certaines déclarations divergent des bilans publics vérifiés.";
    } else if (isPaywalledOrPartial) {
      vigilanceText =
        "Point de vigilance : le texte source n'est disponible que partiellement.";
    } else if (opinionClaims.length > 0) {
      const opSource =
        opinionClaims[0]?.speaker || traceableDossier.youtubeChannelTitle;
      vigilanceText = opSource
        ? `Point de vigilance : les analyses de ${opSource} reflètent un point de vue éditorial et non un fait établi.`
        : "Point de vigilance : les analyses citées reflètent un point de vue et non un fait établi.";
    } else if (rejectedClaims.length > 0) {
      const rejSource = traceableDossier.youtubeChannelTitle || publisher;
      vigilanceText = `Point de vigilance : une affirmation relayée par ${rejSource} a été écartée faute de vérification.`;
    } else {
      vigilanceText = `Point de vigilance : sujet sensible limité aux seuls faits confirmés par ${publisher}.`;
    }
  }

  let prevCombinedBeatInput: { text: string; directorCue?: SegmentDirectorCue; category?: string } | null = null;
  const makeCombinedCue = (
    segmentText: string,
    role: EditorialNarrativeBeatRole,
    factIds: string[],
    quoteOnBeat?: { quote: string; speaker?: string; sourceLabel?: string }
  ): SegmentDirectorCue => {
    const cue = buildDirectorCueForSegment({
      segmentText,
      role,
      factIds,
      dossier: traceableDossier,
      facts: combinedFacts,
      quoteOnBeat,
      category: broadcastCategory,
      previousBeat: prevCombinedBeatInput,
    });
    prevCombinedBeatInput = { text: segmentText, directorCue: cue, category: broadcastCategory };
    return cue;
  };

  const combinedStoryArchetype = classifyStoryVisualArchetype({
    title,
    facts: combinedFacts,
    category: tab.category,
    broadcastCategory,
    content: syntheticSourceArticle.content,
  });

  const hookCombinedFactIds = plannedHook?.factIds || [reasoning.centralStory.mostImportantFactId];
  const hookCombinedCue = makeCombinedCue(hookText, "HOOK", hookCombinedFactIds);
  const whatCombinedFactIds = plannedWhat?.factIds || [];
  const whatCombinedCue = factsEstablishedText
    ? makeCombinedCue(factsEstablishedText, "WHAT_HAPPENED", whatCombinedFactIds)
    : undefined;

  const hookCombinedScene: NewsSceneSpec = {
    type: "kinetic-type",
    provenance: "ORIGINAL_GRAPHIC",
    kicker: "LE JOUR EN CLAIR",
    headline: "",
    highlightWords:
      hookCombinedCue.kineticWords.length > 0
        ? hookCombinedCue.kineticWords.slice(0, 3)
        : pickHighlightWords(hookText),
    alignment: "center",
  };

  let prevCombinedSceneType: NewsSceneSpec["type"] | undefined = hookCombinedScene.type;

  const whatCombinedScene =
    factsEstablishedText && whatCombinedCue
      ? routeSemanticSceneForSegment({
          caption: factsEstablishedText,
          facts: combinedFacts,
          category: broadcastCategory,
          slotType: "QUOI",
          hasFittedExternalMedia: false,
          title,
          storyFormat: resolvedStoryFormat,
          isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
          causalLinks: reasoning.causalAnalysis.links,
          affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
          unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
          directorCue: whatCombinedCue,
          storyArchetype: combinedStoryArchetype,
          previousSceneType: prevCombinedSceneType,
        }) || {
          type: "kinetic-type" as const,
          provenance: "ORIGINAL_GRAPHIC" as const,
          kicker: "FAITS ÉTABLIS",
          headline: "",
          highlightWords:
            whatCombinedCue.kineticWords.length > 0
              ? whatCombinedCue.kineticWords.slice(0, 3)
              : pickHighlightWords(factsEstablishedText),
          alignment: "left" as const,
        }
      : undefined;
  if (whatCombinedScene) {
    prevCombinedSceneType = whatCombinedScene.type;
  }

  const beatsSpec: Array<{
    slotType: SegmentSlotType;
    slotLabel: string;
    narrativeRole: EditorialNarrativeBeatRole;
    factIds: string[];
    text: string;
    mood: Mood;
    cameraMovement: CameraMovement;
    style: TextPlacement;
    minSec: number;
    maxSec: number;
    directorCue: SegmentDirectorCue;
    scene?: NewsSceneSpec;
  }> = [
    {
      slotType: "HOOK",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "ACCROCHE 0-3s"),
      narrativeRole: "HOOK",
      factIds: hookCombinedFactIds,
      text: hookText,
      mood: "dramatic",
      cameraMovement: "zoom-in",
      style: "bottom",
      minSec: 2.6,
      maxSec: 3.4,
      directorCue: hookCombinedCue,
      scene: hookCombinedScene,
    },
    ...(factsEstablishedText && whatCombinedCue
      ? [
          {
            slotType: "QUOI" as const,
            slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "FAITS ÉTABLIS"),
            narrativeRole: "WHAT_HAPPENED" as const,
            factIds: whatCombinedFactIds,
            text: factsEstablishedText,
            mood: "neutral" as const,
            cameraMovement: "zoom-in" as const,
            style: "bottom" as const,
            minSec: 4.5,
            maxSec: 6.5,
            directorCue: whatCombinedCue,
            scene: whatCombinedScene,
          },
        ]
      : []),
  ];

  if (contextText) {
    const useWhyHowRole = resolvedStoryFormat === "EXPLAINER" || Boolean(plannedWhy);
    const contextFactIds = plannedWhy?.factIds || [];
    const contextRole = useWhyHowRole ? "WHY_HOW" : "CONTEXT";
    const contextCue = makeCombinedCue(contextText, contextRole, contextFactIds);
    const contextChart =
      prevCombinedSceneType !== "d3-chart"
        ? extractVerifiedChartSpec(combinedFacts, title, contextText) ||
          extractVerifiedTimelineSpec(combinedFacts, title, contextText)
        : null;
    const contextSemantic = !contextChart
      ? routeSemanticSceneForSegment({
          caption: contextText,
          facts: combinedFacts,
          category: broadcastCategory,
          slotType: "POURQUOI",
          hasFittedExternalMedia: false,
          title,
          storyFormat: resolvedStoryFormat,
          isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
          causalLinks: reasoning.causalAnalysis.links,
          affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
          unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
          directorCue: contextCue,
          storyArchetype: combinedStoryArchetype,
          previousSceneType: prevCombinedSceneType,
        })
      : null;
    const contextScene: NewsSceneSpec =
      contextChart ||
      (contextSemantic && contextSemantic.type !== prevCombinedSceneType
        ? contextSemantic
        : null) ||
      (reasoning.narrativePlan.isBreakingLimitedUpdate || prevCombinedSceneType === "whiteboard"
        ? {
            type: "kinetic-type",
            provenance: "ORIGINAL_GRAPHIC",
            kicker: "POINT DE VIGILANCE",
            headline: "",
            highlightWords:
              contextCue.kineticWords.length > 0
                ? contextCue.kineticWords.slice(0, 3)
                : pickHighlightWords(contextText),
            alignment: "left",
          }
        : (resolvedStoryFormat === "EXPLAINER" &&
            buildMultiStepCausalWhiteboardScene({
              title: "Contexte et mécanismes",
              causalLinks: reasoning.causalAnalysis.links,
              unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
            })) || {
            type: "whiteboard",
            provenance: "ORIGINAL_GRAPHIC",
            headline: "Contexte et mécanismes",
            paperStyle: "grid",
            elements: [
              {
                kind: "box",
                label: buildConciseWhiteboardLabel(
                  factsEstablishedText || hookText,
                  "Fait :"
                ),
                xNorm: 0.08,
                yNorm: 0.25,
                wNorm: 0.84,
                hNorm: 0.16,
              },
              {
                kind: "arrow",
                xNorm: 0.5,
                yNorm: 0.42,
                toXNorm: 0.5,
                toYNorm: 0.51,
              },
              {
                kind: "callout",
                label: buildConciseWhiteboardLabel(contextText, "Repère :"),
                xNorm: 0.08,
                yNorm: 0.53,
                wNorm: 0.84,
                hNorm: 0.18,
              },
            ],
          });
    prevCombinedSceneType = contextScene.type;
    beatsSpec.push({
      slotType: "POURQUOI",
      slotLabel: makeSlotLabel(
        storyNumber,
        broadcastCategory,
        useWhyHowRole ? "CONTEXTE & MÉCANISMES" : "CONTEXTE & REPÈRES"
      ),
      narrativeRole: contextRole,
      factIds: contextFactIds,
      text: contextText,
      mood: "dramatic",
      cameraMovement: "pan-right",
      style: "bottom",
      minSec: 5.5,
      maxSec: 8.5,
      directorCue: contextCue,
      scene: contextScene,
    });
  }

  if (cappedQuotes.length > 0 && quotesBeatText) {
    const quoteFactIds = findSupportingFactIdsForText(
      cappedQuotes.map((q) => `${q.speaker || ""} ${q.quote}`).join(" "),
      combinedFacts
    );
    const quoteCue = makeCombinedCue(quotesBeatText, "QUOTES", quoteFactIds, {
      quote: cappedQuotes[0].quote,
      speaker: cappedQuotes[0].speaker || cappedQuotes[0].channelTitle || publisher,
      sourceLabel: cappedQuotes[0].channelTitle || publisher,
    });
    beatsSpec.push({
      slotType: "QUOI",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "CITATIONS & POINTS DE VUE"),
      narrativeRole: "QUOTES",
      factIds: quoteFactIds,
      text: quotesBeatText,
      mood: "mellow",
      cameraMovement: "pan-left",
      style: "middle",
      minSec: 4.5,
      maxSec: 6.8,
      directorCue: quoteCue,
      scene: {
        type: "quote",
        provenance: "VERIFIED_PRESS",
        quote: cappedQuotes[0].quote,
        speaker: cappedQuotes[0].speaker || cappedQuotes[0].channelTitle || publisher,
        badgeLabel: "CITATION ATTRIBUÉE",
      },
    });
    prevCombinedSceneType = "quote";
  }

  if (impactText) {
    const impactFactIds = (() => {
      const matched = findSupportingFactIdsForText(impactText, combinedFacts);
      if (matched.length > 0) return matched;
      return plannedImpact?.summary && impactText.includes(plannedImpact.summary.slice(0, 24))
        ? plannedImpact.factIds
        : [];
    })();
    const impactCue = makeCombinedCue(impactText, "CONCRETE_IMPACT", impactFactIds);
    const impactScene: NewsSceneSpec = (() => {
      const num = extractBigNumberFromText(impactText, combinedFacts);
      if (num && prevCombinedSceneType !== "big-number") {
        return {
          type: "big-number" as const,
          provenance: "ORIGINAL_GRAPHIC" as const,
          formattedValue: num.formattedValue,
          unit: num.unit,
          ...(num.sourceFactIds.length > 0 ? { sourceFactIds: num.sourceFactIds } : {}),
          badgeLabel: "IMPACT CONCRET",
        };
      }
      const routedImpact = routeSemanticSceneForSegment({
        caption: impactText,
        facts: combinedFacts,
        category: broadcastCategory,
        slotType: "FRANCE",
        hasFittedExternalMedia: false,
        title,
        storyFormat: resolvedStoryFormat,
        isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
        causalLinks: reasoning.causalAnalysis.links,
        affectedGroups: reasoning.consequencesAndImpact.affectedGroups,
        unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
        directorCue: impactCue,
        storyArchetype: combinedStoryArchetype,
        previousSceneType: prevCombinedSceneType,
      });
      if (routedImpact && routedImpact.type !== prevCombinedSceneType) {
        return routedImpact;
      }
      if (prevCombinedSceneType === "kinetic-type") {
        return {
          type: "actu-direct" as const,
          provenance: "ORIGINAL_GRAPHIC" as const,
          watermark: "IMPACT CONCRET",
        };
      }
      return {
        type: "kinetic-type" as const,
        provenance: "ORIGINAL_GRAPHIC" as const,
        kicker: "IMPACT CONCRET",
        headline: "",
        highlightWords:
          impactCue.kineticWords.length > 0
            ? impactCue.kineticWords.slice(0, 3)
            : pickHighlightWords(impactText),
        alignment: "center" as const,
      };
    })();
    prevCombinedSceneType = impactScene.type;
    beatsSpec.push({
      slotType: "FRANCE",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "IMPACT CONCRET"),
      narrativeRole: "CONCRETE_IMPACT",
      factIds: impactFactIds,
      text: impactText,
      mood: isSensitive ? "neutral" : "hopeful",
      cameraMovement: "zoom-out",
      style: "bottom",
      minSec: 4.5,
      maxSec: 7.0,
      directorCue: impactCue,
      scene: impactScene,
    });
  }

  const editorialNotes: Array<{
    id: string;
    kind: "sensitivity" | "contradiction" | "partial_source" | "rejected_claim" | "opinion_attribution";
    severity: "info" | "warning";
    message: string;
    sourceRef?: string;
    createdAt: string;
  }> = [];

  if (needsVigilanceBeat && vigilanceText) {
    const noteKind = hasContradiction
      ? "contradiction"
      : isPaywalledOrPartial
      ? "partial_source"
      : opinionClaims.length > 0
      ? "opinion_attribution"
      : rejectedClaims.length > 0
      ? "rejected_claim"
      : "sensitivity";

    editorialNotes.push({
      id: `note-${Date.now()}-${Math.abs(Math.sin(Date.now())).toString(36).slice(2, 6)}`,
      kind: noteKind,
      severity: hasContradiction || rejectedClaims.length > 0 ? "warning" : "info",
      message: vigilanceText,
      createdAt: new Date().toISOString(),
    });

    if (options.includeSpokenDisclaimer === true) {
      const isRejectedOnlyTrigger =
        !hasContradiction &&
        !isPaywalledOrPartial &&
        opinionClaims.length === 0 &&
        rejectedClaims.length > 0;
      const vigilanceSupportContext = isRejectedOnlyTrigger
        ? ""
        : [
            vigilanceText,
            ...traceableDossier.contradictions.map((c) => c.claimText),
            ...opinionClaims.map((c) => c.claimText),
            ...reasoning.uncertaintyAndNextSteps.unconfirmedPoints,
          ].join(" ");
      const matchedVigilanceFactIds = isRejectedOnlyTrigger
        ? []
        : findSupportingFactIdsForText(vigilanceSupportContext, combinedFacts);
      const partialPrimaryIds =
        !isRejectedOnlyTrigger && matchedVigilanceFactIds.length === 0 && isPaywalledOrPartial
          ? combinedFacts
              .filter((f) => f.sourceId === "src-primary" && f.id)
              .slice(0, 1)
              .map((f) => f.id!)
          : [];
      const vigilanceFactIds =
        matchedVigilanceFactIds.length > 0 ? matchedVigilanceFactIds : partialPrimaryIds;
      const vigilanceCue = makeCombinedCue(vigilanceText, "VIGILANCE", vigilanceFactIds);
      const vigilanceScene: NewsSceneSpec =
        prevCombinedSceneType === "kinetic-type"
          ? routeSemanticSceneForSegment({
              caption: vigilanceText,
              facts: combinedFacts,
              category: broadcastCategory,
              slotType: "OUTRO",
              hasFittedExternalMedia: false,
              title,
              storyFormat: resolvedStoryFormat,
              isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
              directorCue: vigilanceCue,
              storyArchetype: combinedStoryArchetype,
              previousSceneType: prevCombinedSceneType,
            }) || {
              type: "actu-direct",
              provenance: "ORIGINAL_GRAPHIC",
              watermark: "POINT DE VIGILANCE",
            }
          : {
              type: "kinetic-type",
              provenance: "ORIGINAL_GRAPHIC",
              kicker: "POINT DE VIGILANCE",
              headline: "",
              highlightWords:
                vigilanceCue.kineticWords.length > 0
                  ? vigilanceCue.kineticWords.slice(0, 3)
                  : pickHighlightWords(vigilanceText),
              alignment: "center",
            };
      prevCombinedSceneType = vigilanceScene.type;
      beatsSpec.push({
        slotType: "OUTRO",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "POINT DE VIGILANCE"),
        narrativeRole: "VIGILANCE",
        factIds: vigilanceFactIds,
        text: vigilanceText,
        mood: "neutral",
        cameraMovement: "none",
        style: "bottom",
        minSec: 3.2,
        maxSec: 4.8,
        directorCue: vigilanceCue,
        scene: vigilanceScene,
      });
    }
  }

  const derivedBeats: EditorialBeats = {
    quoi: factsEstablishedText,
    pourquoi: contextText,
    pourLaFrance: impactText,
  };

  const combinedDedupWarnings: EditionMediaDeduplicationWarning[] = [];
  let openverseMediaList: (MediaResult | null)[] = [];
  if (options.fetchMedia) {
    const draftCombinedSegments: SegmentType[] = beatsSpec.map((beat, index) => ({
      id: `${storyNumber || 1}-research-${beat.slotType.toLowerCase()}-${index + 1}`,
      type: "segment",
      mood: beat.mood,
      style: beat.style,
      cameraMovement: beat.cameraMovement,
      text: beat.text,
      texts: [{ type: "text", line_id: index + 1, text: beat.text }],
      category: broadcastCategory,
      slotType: beat.slotType,
      narrativeRole: beat.narrativeRole,
      sourceFactIds: beat.factIds,
    }));
    const preliminaryCombinedPlan = buildStoryVisualPlan({
      segments: draftCombinedSegments,
      title,
      facts: combinedFacts,
      reasoning,
      storyFormat: resolvedStoryFormat,
      isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
      category: broadcastCategory,
    });
    const skipCombinedIndices = new Set(
      beatsSpec
        .map((beat, idx) =>
          beat.scene && !(beat.slotType === "QUOI" && beat.narrativeRole === "WHAT_HAPPENED")
            ? idx
            : -1
        )
        .filter((idx) => idx >= 0)
    );
    try {
      openverseMediaList = await fetchMediaCollectionForSegments(
        title,
        beatsSpec.map((b) => b.text),
        syntheticSourceArticle.content,
        {
          orientation: mediaOrientation,
          providers: options.mediaProviders,
          facts: combinedFacts,
          visualRequirements: preliminaryCombinedPlan.requirements,
          storyArchetype: combinedStoryArchetype,
          usedExactKeys: options.usedExactKeys,
          usedNearKeys: options.usedNearKeys,
          skipSegmentIndices: skipCombinedIndices,
          storyId: tab.storyId,
          segmentIds: draftCombinedSegments.map((s) => String(s.id)),
          deduplicationWarningsOut: combinedDedupWarnings,
        }
      );
    } catch {
      openverseMediaList = [];
    }
  }

  const combinedHookVariants = reasoning.narrativePlan.hookAngles.slice(0, 3);

  let currentTime = 0;
  const segments: SegmentType[] = beatsSpec.map((beat, index) => {
    const segDuration = estimateSpokenDuration(beat.text, beat.minSec, beat.maxSec);
    const start = Math.round(currentTime * 10) / 10;
    const end = Math.round((currentTime + segDuration) * 10) / 10;
    currentTime = end;

    const openverseItem = openverseMediaList[index] || null;
    const hasArchival = Boolean(openverseItem?.url);
    const mainMedia = buildMainMediaFromOpenverse(
      openverseItem,
      index,
      title
    );
    const shouldOmitShadowingScene =
      hasArchival && beat.slotType === "QUOI" && beat.narrativeRole === "WHAT_HAPPENED";
    const resolvedCombinedScene =
      !shouldOmitShadowingScene && beat.scene
        ? attachDocumentaryMediaToScene(beat.scene, openverseItem)
        : undefined;

    return {
      id: `${storyNumber || 1}-research-${beat.slotType.toLowerCase()}-${index + 1}`,
      type: "segment",
      mood: beat.mood,
      style: beat.style,
      cameraMovement: beat.cameraMovement,
      text: beat.text,
      texts: [
        {
          type: "text",
          line_id: index + 1,
          text: beat.text,
          who: "default",
          start,
          end,
          displayText: beat.text,
        },
      ],
      ...(mainMedia ? { mainMedia, images: [mainMedia] } : {}),
      ...(resolvedCombinedScene ? { scene: resolvedCombinedScene } : {}),
      category: broadcastCategory,
      storyNumber,
      sourceDate: formattedSourceDate,
      editorialBeats: derivedBeats,
      slotType: beat.slotType,
      slotLabel: beat.slotLabel,
      narrativeRole: beat.narrativeRole,
      sourceFactIds: beat.factIds,
      ...(() => {
        const ids = new Set(
          (beat.factIds || [])
            .map((fid) => combinedFacts.find((f) => f.id === fid)?.sourceId)
            .filter((sid): sid is string => Boolean(sid))
        );
        if (ids.size > 0) return { sourceIds: Array.from(ids) };
        return traceableDossier.sources[0]?.sourceId
          ? { sourceIds: [traceableDossier.sources[0].sourceId] }
          : {};
      })(),
      directorCue: beat.directorCue,
      ...(index === 0 && combinedHookVariants.length > 0
        ? { hookVariants: combinedHookVariants }
        : {}),
      start,
      end,
    };
  });

  const builtCombinedPlan = buildStoryVisualPlan({
    segments,
    title,
    facts: combinedFacts,
    reasoning,
    storyFormat: resolvedStoryFormat,
    isBreakingLimitedUpdate: reasoning.narrativePlan.isBreakingLimitedUpdate,
    category: broadcastCategory,
    storyArchetype: combinedStoryArchetype,
  });
  const visualPlan: StoryVisualPlan =
    combinedDedupWarnings.length > 0
      ? { ...builtCombinedPlan, editionMediaWarnings: combinedDedupWarnings }
      : builtCombinedPlan;
  const plannedSegments = attachAdvisoryVisualPlanToSegments(segments, visualPlan);

  const quoteVerificationFacts: PersistedExtractedFact[] = [
    ...combinedFacts,
    ...cappedQuotes.map((q, idx) => ({
      id: `quote-ctx-${idx + 1}`,
      fact: q.quote,
      who: q.speaker || q.channelTitle,
      quote: q.quote,
    })),
  ];

  const scriptQuality = evaluateScriptQuality(
    plannedSegments,
    syntheticSourceArticle,
    quoteVerificationFacts,
    { isSensitive }
  );

  const editorialIntelligence = buildEditorialIntelligenceBundle({
    dossier: traceableDossier,
    segments: plannedSegments,
    reasoning,
    generatorMode,
    fallbackUsed,
    fallbackReason,
    sourceArticle: syntheticSourceArticle,
    scriptQuality,
    durationOption,
  });

  const finalValidation = validateSynthesizedNarrative({
    segments: plannedSegments,
    dossier: traceableDossier,
    reasoning,
  });

  const allSegmentFactIds = Array.from(
    new Set(plannedSegments.flatMap((s) => s.sourceFactIds || []))
  );

  const generatedAt = new Date().toISOString();
  const scriptProvenance: ScriptProvenance = {
    fingerprintAlgorithm: "fnv1a64",
    externalSourcesFingerprint: readiness.externalSourcesFingerprint,
    dossierFingerprint: readiness.dossierFingerprint,
    combinedFingerprint: readiness.combinedFingerprint,
    generatedAt,
    generatorMode,
    fallbackUsed,
    ...(fallbackReason ? { fallbackReason } : {}),
    sourceCount:
      1 +
      (tab.externalSources?.length || 0) +
      (dossier ? 1 : 0),
    verifiedClaimIds: verifiedClaims.map((c) => c.id),
    rejectedClaimIds: rejectedClaims.map((c) => c.id),
    sourceFactIds: allSegmentFactIds,
    traceabilityCoverage: finalValidation.traceabilityCoverage,
    quotedCount: cappedQuotes.length,
    attributionNotes: cappedQuotes.map((q) =>
      q.speaker ? `${q.speaker} (${q.channelTitle || publisher})` : q.channelTitle || publisher
    ),
  };

  const nextTab: Tab = {
    ...tab,
    editorialStatus: "script_generated",
    approvedFingerprint: undefined,
    approvedAt: undefined,
    approval: undefined,
    storyFormatMode: effectiveFormatMode,
    appliedStoryFormat: resolvedStoryFormat,
    editorialBeats: derivedBeats,
    scriptQuality,
    editorialIntelligence,
    visualPlan,
    ...(combinedDedupWarnings.length > 0
      ? { editionMediaWarnings: combinedDedupWarnings }
      : {}),
    scriptProvenance,
    originalScriptSnapshot: plannedSegments.map((s) => s.text || ""),
    researchState: {
      ...tab.researchState,
      dossierReviewed: readiness.dossierReviewed,
      externalSourcesFingerprint: readiness.externalSourcesFingerprint,
      dossierFingerprint: readiness.dossierFingerprint,
      combinedFingerprint: readiness.combinedFingerprint,
      lastUpdatedAt: generatedAt,
    },
    sourceMetadata: {
      ...tab.sourceMetadata,
      facts: combinedFacts,
      extractedAt: tab.sourceMetadata?.extractedAt || tab.originalArticle?.importedAt || generatedAt,
      sourceTitle: tab.sourceMetadata?.sourceTitle || title,
      ...(tab.sourceMetadata?.sourceUrl || tab.originalArticle?.url || tab.articleUrl
        ? { sourceUrl: tab.sourceMetadata?.sourceUrl || tab.originalArticle?.url || tab.articleUrl }
        : {}),
      ...(tab.sourceMetadata?.canonicalPublisher || tab.originalArticle?.canonicalPublisher
        ? { canonicalPublisher: tab.sourceMetadata?.canonicalPublisher || tab.originalArticle?.canonicalPublisher }
        : {}),
      ...(tab.sourceMetadata?.accessStatus || tab.originalArticle?.accessStatus
        ? { accessStatus: tab.sourceMetadata?.accessStatus || tab.originalArticle?.accessStatus }
        : {}),
      scriptQuality,
      editorialIntelligence,
    },
    editorialNotes,
    manuscript: {
      ...tab.manuscript,
      meta: {
        ...tab.manuscript.meta,
        title: tab.manuscript?.meta?.title || title,
        pubdate: tab.manuscript?.meta?.pubdate || pubdate,
        byline: tab.manuscript?.meta?.byline || publisher,
        storyFormatMode: effectiveFormatMode,
        appliedStoryFormat: resolvedStoryFormat,
        isSensitive,
        editorialNotes,
        scriptQuality,
        editorialIntelligence,
        visualPlan,
      },
      segments: plannedSegments,
      media: plannedSegments.map((s) => s.mainMedia!).filter(Boolean),
    },
  };

  return {
    tab: nextTab,
    readiness,
    segments: plannedSegments,
    editorialBeats: derivedBeats,
    editorialIntelligence,
    visualPlan,
    scriptProvenance,
    scriptQuality,
  };
}

export interface TabFormatChangePlan {
  hasManualEdits: boolean;
  currentAppliedFormat: ResolvedStoryFormat;
  targetMode: HybridEditorialFormatMode;
  targetResolvedFormat: ResolvedStoryFormat;
  recommendedFormat: ResolvedStoryFormat;
  wouldChangeStructure: boolean;
  requiresConfirmation: boolean;
  reason: string;
  decision?: StoryFormatDecision;
}

/**
 * Inspects how changing a story's hybrid format mode affects its script structure & manual edits.
 */
export function planTabFormatModeChange(
  tab: Tab,
  targetMode: HybridEditorialFormatMode
): TabFormatChangePlan {
  const liveBundle = recomputeTabEditorialIntelligence(tab);
  const decision =
    liveBundle?.reasoning?.narrativePlan?.formatDecision ||
    tab.editorialIntelligence?.reasoning?.narrativePlan?.formatDecision;

  const recommendedFormat: ResolvedStoryFormat =
    decision?.recommendedFormat ||
    liveBundle?.reasoning?.narrativePlan?.recommendedFormatHint ||
    tab.editorialIntelligence?.reasoning?.narrativePlan?.recommendedFormatHint ||
    "DAILY_NEWS";

  const currentAppliedFormat: ResolvedStoryFormat =
    tab.appliedStoryFormat ||
    tab.manuscript?.meta?.appliedStoryFormat ||
    decision?.resolvedFormat ||
    recommendedFormat;

  const targetResolvedFormat: ResolvedStoryFormat =
    targetMode === "AUTO" ? recommendedFormat : targetMode;

  const manualEdited = hasManualScriptEdits(tab);
  const wouldChangeStructure = targetResolvedFormat !== currentAppliedFormat;

  return {
    hasManualEdits: manualEdited,
    currentAppliedFormat,
    targetMode,
    targetResolvedFormat,
    recommendedFormat,
    wouldChangeStructure,
    requiresConfirmation: manualEdited || wouldChangeStructure,
    reason:
      decision?.reason ||
      (recommendedFormat === "EXPLAINER"
        ? "Décryptage recommandé selon les faits disponibles."
        : "Brève JT recommandée selon les faits disponibles."),
    decision,
  };
}

/**
 * Updates the selected format mode preference on a Tab while preserving manual script edits
 * and existing approvals intact (does NOT rewrite segments).
 */
export function applyFormatModePreferenceOnly(
  tab: Tab,
  targetMode: HybridEditorialFormatMode
): Tab {
  const draftTab: Tab = {
    ...tab,
    storyFormatMode: targetMode,
    manuscript: {
      ...tab.manuscript,
      meta: {
        ...tab.manuscript.meta,
        storyFormatMode: targetMode,
      },
    },
  };
  const updatedIntelligence = recomputeTabEditorialIntelligence(draftTab, tab.scriptQuality);
  return {
    ...draftTab,
    ...(updatedIntelligence ? { editorialIntelligence: updatedIntelligence } : {}),
    manuscript: {
      ...draftTab.manuscript,
      meta: {
        ...draftTab.manuscript.meta,
        ...(updatedIntelligence ? { editorialIntelligence: updatedIntelligence } : {}),
      },
    },
  };
}

/**
 * Restructures a story's script into the resolved target format (AUTO / DAILY_NEWS / EXPLAINER).
 * Refuses to silently overwrite manually edited scripts unless `confirmOverwriteManualEdits` is true.
 */
export async function regenerateTabScriptForFormat(
  tab: Tab,
  targetMode: HybridEditorialFormatMode,
  options: {
    confirmOverwriteManualEdits?: boolean;
    teaseStoryTitle?: string;
    includeOpinionQuotes?: boolean;
    fetchMedia?: boolean;
  } = {}
): Promise<Tab> {
  if (hasManualScriptEdits(tab) && !options.confirmOverwriteManualEdits) {
    throw new Error(
      "Ce script contient des retouches manuelles : confirmez explicitement avant de le restructurer."
    );
  }

  const nowIso = new Date().toISOString();
  const formatLabel = (fmt: ResolvedStoryFormat) =>
    fmt === "EXPLAINER" ? "Décryptage (EXPLAINER)" : "Brève JT (DAILY_NEWS)";

  const readiness = evaluateScriptGenerationReadiness(tab);
  if (
    (tab.youtubeDossier || (tab.externalSources && tab.externalSources.length > 0)) &&
    readiness.canGenerate
  ) {
    const combined = await generateScriptFromCombinedResearch(tab, {
      storyFormatMode: targetMode,
      teaseStoryTitle: options.teaseStoryTitle,
      includeOpinionQuotes: options.includeOpinionQuotes,
      fetchMedia: options.fetchMedia,
    });
    const cleanedSegs = (combined.tab.manuscript.segments || []).map((seg) =>
      invalidateSegmentAudioDuration(seg)
    );
    const appliedFmt =
      combined.tab.appliedStoryFormat ||
      combined.tab.manuscript.meta.appliedStoryFormat ||
      "DAILY_NEWS";
    const snapshot = cleanedSegs.map((s) => s.text || "");
    return {
      ...combined.tab,
      originalScriptSnapshot: snapshot,
      revisions: [
        ...(tab.revisions || []),
        {
          timestamp: nowIso,
          status: "script_generated",
          note: `Restructuration éditoriale en ${formatLabel(appliedFmt)} (mode ${targetMode})`,
          snapshotTexts: snapshot,
        },
      ],
      manuscript: {
        ...combined.tab.manuscript,
        segments: cleanedSegs,
      },
    };
  }

  const fallbackBody = [
    tab.originalArticle?.content || "",
    ...(tab.sourceMetadata?.facts || []).map((f) => f.fact),
    ...(tab.manuscript?.segments || []).map((s) => s.text || ""),
  ]
    .filter((s) => s && s.trim().length > 0)
    .join(" ")
    .trim();

  const title = (
    tab.originalArticle?.title ||
    tab.manuscript?.meta?.title ||
    "Actualité"
  ).trim();

  if (!fallbackBody || fallbackBody.length < 30) {
    throw new Error(
      "Contenu source insuffisant pour restructurer ce sujet dans un autre format éditorial."
    );
  }

  const rebuilt = await generateManuscriptFromInput(
    "manual",
    { title, body: fallbackBody },
    {
      player: {},
      manuscript: {},
      people: {},
    } as Config,
    {
      durationOption: tab.durationOption || tab.manuscript?.meta?.durationOption || "standard",
      editorialFormat: tab.manuscript?.meta?.editorialFormat,
      storyFormatMode: targetMode,
      storyNumber: tab.storyOrder,
      newsCategory: tab.category,
      broadcastCategory: tab.broadcastCategory,
      includeColdOpenHook: tab.manuscript?.meta?.editorialFormat === "LE_JOUR_EN_CLAIR" && (tab.storyOrder || 1) === 1,
      teaseStoryTitle: options.teaseStoryTitle,
      overrideArticle: {
        title,
        content: fallbackBody,
        publisher: tab.originalArticle?.publisher || tab.sources?.[0]?.name || "Rédaction",
        author: tab.originalArticle?.author,
        pubdate: tab.originalArticle?.pubdate || tab.manuscript?.meta?.pubdate,
        eventDate: tab.eventDate || tab.originalArticle?.eventDate,
        url: tab.originalArticle?.url || tab.articleUrl,
        image: tab.originalArticle?.image,
        extractionMethod: tab.originalArticle?.extractionMethod || "manual",
        extractionWarning: tab.extractionWarning || tab.originalArticle?.extractionWarning,
        accessStatus: tab.accessStatus || tab.originalArticle?.accessStatus,
        isPaywalled: tab.originalArticle?.isPaywalled,
        canonicalPublisher: tab.originalArticle?.canonicalPublisher,
        sourceTier: tab.originalArticle?.sourceTier,
      },
    }
  );

  const cleanedSegs = (rebuilt.manuscript.segments || []).map((seg) =>
    invalidateSegmentAudioDuration(seg)
  );
  const appliedFmt =
    rebuilt.appliedStoryFormat ||
    rebuilt.manuscript.meta.appliedStoryFormat ||
    "DAILY_NEWS";
  const snapshot = cleanedSegs.map((s) => s.text || "");

  return {
    ...tab,
    editorialStatus: "script_generated",
    approvedFingerprint: undefined,
    approvedAt: undefined,
    approval: undefined,
    storyFormatMode: targetMode,
    appliedStoryFormat: appliedFmt,
    editorialBeats: rebuilt.editorialBeats,
    editorialIntelligence: rebuilt.editorialIntelligence,
    ...(rebuilt.visualPlan ? { visualPlan: rebuilt.visualPlan } : {}),
    scriptQuality: rebuilt.manuscript.meta.scriptQuality,
    sourceMetadata: {
      ...tab.sourceMetadata,
      facts:
        tab.sourceMetadata?.facts && tab.sourceMetadata.facts.length > 0
          ? tab.sourceMetadata.facts
          : rebuilt.facts || [],
      extractedAt: tab.sourceMetadata?.extractedAt || nowIso,
      sourceTitle: tab.sourceMetadata?.sourceTitle || title,
      scriptQuality: rebuilt.manuscript.meta.scriptQuality,
      editorialIntelligence: rebuilt.editorialIntelligence,
    },
    originalScriptSnapshot: snapshot,
    revisions: [
      ...(tab.revisions || []),
      {
        timestamp: nowIso,
        status: "script_generated",
        note: `Restructuration éditoriale en ${formatLabel(appliedFmt)} (mode ${targetMode})`,
        snapshotTexts: snapshot,
      },
    ],
    manuscript: {
      ...tab.manuscript,
      meta: {
        ...tab.manuscript.meta,
        storyFormatMode: targetMode,
        appliedStoryFormat: appliedFmt,
        scriptQuality: rebuilt.manuscript.meta.scriptQuality,
        editorialIntelligence: rebuilt.editorialIntelligence,
        ...(rebuilt.visualPlan ? { visualPlan: rebuilt.visualPlan } : {}),
      },
      segments: cleanedSegs,
      media: cleanedSegs.map((s) => s.mainMedia!).filter(Boolean),
    },
  };
}
