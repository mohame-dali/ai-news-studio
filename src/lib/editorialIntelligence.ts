import {
  ArticleSourceData,
  DirectorKeyStatCard,
  DirectorMapFocus,
  DirectorPressCard,
  DirectorPullQuote,
  DirectorRhythmPattern,
  DossierClaimEntry,
  DurationOption,
  EditionBroadcastStyle,
  EditorialCausalLink,
  EditorialEpistemicStatus,
  EditorialImpactedGroup,
  EditorialIntelligenceBundle,
  EditorialNarrativeBeatPlan,
  EditorialNarrativeBeatRole,
  EditorialQuestionEvaluation,
  EditorialReasoningAnalysis,
  EditorialValueAssessment,
  ExternalResearchSource,
  HybridEditorialFormatMode,
  PersistedExtractedFact,
  ResolvedStoryFormat,
  ScriptQualityCheck,
  SegmentDirectorCue,
  SegmentType,
  SourceTier,
  StoryFormatDecision,
  StoryFormatDecisionSignals,
  Tab,
  TranscriptDossier,
} from "@/types";
import {
  DURATION_PRESETS,
  ONE_MINUTE_BRIEF_MAX_WORDS,
  getSpeechWordsPerSecond,
} from "./constants";
import {
  computeContentWordOverlap,
  GENERIC_BOILERPLATE_FILLER_REGEX,
  isRedundantEditorialText,
  verifyScriptAgainstSource,
} from "./editorialVerifier";
import {
  extractSafeTopicTitle,
  isCompleteFrenchSentence,
  isIntroductoryOrOrphanClause,
  splitFrenchSentences,
  trimFrenchSentenceSafely,
} from "./frenchSentenceUtils";
import { resolveGeoPairFromText } from "./visualExtractors";

export interface TraceableSourceEntry {
  sourceId: string;
  title: string;
  publisher?: string;
  publishedAt?: string;
  tier: SourceTier;
  kind: "official" | "article" | "rss" | "youtube";
  priorityRank: number;
  url?: string;
  excerpt?: string;
  content?: string;
}

export interface TraceableResearchDossier {
  title: string;
  publisher: string;
  pubdate: string;
  isSensitive: boolean;
  isPartialOrPaywalled: boolean;
  sources: TraceableSourceEntry[];
  facts: PersistedExtractedFact[];
  rejectedClaims: DossierClaimEntry[];
  verifiedClaims: DossierClaimEntry[];
  opinionClaims: DossierClaimEntry[];
  contradictions: DossierClaimEntry[];
  youtubeChannelTitle?: string;
  directQuotes: Array<{ quote: string; speaker?: string; channelTitle?: string }>;
  rawSourceText: string;
}

const STOPWORDS_FR = new Set([
  "avec", "pour", "dans", "sans", "sous", "entre", "vers", "chez", "selon", "apres",
  "avant", "pendant", "depuis", "contre", "mais", "donc", "alors", "ainsi", "comme",
  "cette", "ceux", "celles", "leur", "leurs", "nous", "vous", "elles", "plus", "moins",
  "tres", "bien", "fait", "sont", "etait", "seront", "etre", "avoir", "peut", "doit",
  "faut", "reste", "france", "aujourd", "aujourdhui", "plusieurs", "tout", "tous",
  "toute", "toutes", "dont", "quand", "quel", "quelle", "quels", "quelles", "aussi",
  "encore", "meme", "autre", "autres", "fait", "faits", "etat", "pays", "nouveau",
  "nouvelle", "nouvelles", "nouveaux", "premier", "premiere",
]);

const OFFICIAL_INSTITUTION_REGEX =
  /\b(?:insee|bce|banque\s+centrale|banque\s+de\s+france|senat|assemblee\s+nationale|ministere|gouvernement|legifrance|conseil\s+constitutionnel|cour\s+des\s+comptes|commission\s+europeenne|parlement\s+europeen|eurostat|has|ansm|arcom|cnil|ademe|ofce|ocde|fmi|onu|ombudsman|prefecture)\b/i;

const FILLER_REGEX =
  /\b(?:en\s+effet|par\s+ailleurs|il\s+est\s+a\s+noter\s+que|il\s+convient\s+de\s+noter\s+que|a\s+cet\s+egard|de\s+surcroit|force\s+est\s+de\s+constater\s+que)\b/gi;

const GENERIC_EDITORIAL_FILLER_REGEX = GENERIC_BOILERPLATE_FILLER_REGEX;

const ROBOTIC_INTRO_REGEX =
  /^(?:bonjour(?:\s+a\s+tous)?|bienvenue|dans\s+cette\s+video|voici\s+(?:les\s+\d+\s+informations?|l['’]actualite|notre\s+sujet)|aujourd['’]hui,?\s+nous\s+allons)\b/i;

const CLICKBAIT_REGEX =
  /(?:vous\s+n['’]allez\s+pas\s+croire|ce\s+que\s+personne\s+ne\s+vous\s+dit|scandale\s+cache|la\s+verite\s+choquante)/i;

function normalizeText(value: string): string {
  return (value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function tokenizeSignificant(text: string): string[] {
  return normalizeText(text)
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 4 && !STOPWORDS_FR.has(t));
}

function computeJaccardOverlap(a: string, b: string): number {
  const ta = new Set(tokenizeSignificant(a));
  const tb = new Set(tokenizeSignificant(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const tok of ta) {
    if (tb.has(tok)) shared += 1;
  }
  const denom = ta.size + tb.size - shared;
  return denom > 0 ? shared / denom : 0;
}

function getTierPriority(tier?: SourceTier, sourceKind?: ExternalResearchSource["sourceKind"]): number {
  if (sourceKind === "official" || tier === "official") return 1;
  if (tier === "independent_press" || tier === "press" || tier === "licensed_api") return 2;
  if (sourceKind === "article" || sourceKind === "rss" || tier === "rss_feed") return 3;
  if (sourceKind === "youtube") return 4;
  return 3;
}

function inferSourceTier(
  titleOrPublisher: string,
  explicitTier?: SourceTier,
  sourceKind?: ExternalResearchSource["sourceKind"]
): SourceTier {
  if (explicitTier) return explicitTier;
  if (sourceKind === "official") return "official";
  if (OFFICIAL_INSTITUTION_REGEX.test(normalizeText(titleOrPublisher))) {
    return "official";
  }
  if (sourceKind === "article") return "press";
  if (sourceKind === "rss") return "rss_feed";
  return "press";
}

function isSentenceRejected(text: string, rejectedNorms: Set<string>): boolean {
  const norm = normalizeText(text);
  if (!norm) return true;
  for (const rej of rejectedNorms) {
    if (rej.length >= 10 && (norm.includes(rej) || rej.includes(norm))) {
      return true;
    }
  }
  return false;
}

function inferFactEpistemicStatus(text: string, sourceTier: SourceTier, fromYoutube?: boolean): EditorialEpistemicStatus {
  const clean = normalizeText(text);
  if (/\b(?:conteste|contestent|diverge|divergent|incertain|inconnue?|a\s+confirmer|enquete\s+en\s+cours|non\s+confirme)\b/.test(clean)) {
    return "disputed_or_unknown";
  }
  if (/\b(?:coincide|en\s+parallele|simultanement|tandis\s+que|sans\s+lien\s+etabli|correle)\b/.test(clean)) {
    return "correlation";
  }
  if (/\b(?:pourrait|pourraient|envisage|hypothese|eventuellement|risquerait|risque\s+de)\b/.test(clean)) {
    return "hypothesis";
  }
  if (
    /\b(?:selon\s+(?:l['’]?economiste|les\s+analystes|des\s+experts?|un\s+rapport\s+d['’]experts?)|estiment?\s+(?:des|plusieurs)\s+experts?|analysent)\b/.test(
      clean
    )
  ) {
    return "expert_interpretation";
  }
  if (
    /\b(?:selon\s+(?:le\s+ministere|le\s+gouvernement|la\s+direction|l['’]entreprise|la\s+prefecture|le\s+porte-parole)|explique\s+(?:le|la)|affirme|defend)\b/.test(
      clean
    )
  ) {
    return "official_explanation";
  }
  if (fromYoutube && sourceTier !== "official") {
    return "confirmed_fact";
  }
  return "confirmed_fact";
}

function extractInlineNumbersAndDates(text: string): { numbers: string[]; dates: string[] } {
  const numbers = Array.from(
    new Set(
      (
        text.match(
          /\b\d{1,3}(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?\s*(?:%|€|euros?|Md€|M€|milliards?(?:\s+d['’]euros)?|millions?(?:\s+d['’]euros)?|points?|pts|foyers?|personnes?|emplois?|postes?|mois|ans?|jours?)\b/gi
        ) || []
      ).map((s) => s.trim())
    )
  );
  const dates = Array.from(
    new Set(
      (
        text.match(
          /\b(?:\d{1,2}(?:er)?\s+(?:janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)(?:\s+\d{4})?|(?:janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)\s+\d{4}|(?:20\d\d|19\d\d)|T[1-4]\s+\d{4})\b/gi
        ) || []
      ).map((s) => s.trim())
    )
  );
  return { numbers, dates };
}

export function cleanSpokenClause(raw: string): string {
  const cleaned = (raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(FILLER_REGEX, " ")
    .replace(ROBOTIC_INTRO_REGEX, "")
    .replace(/^[,;:\-–—\s]+/, "")
    .replace(/\s+([.,])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  const terminal = /[.?!…]$/.test(capped) ? capped : `${capped}.`;
  return isIntroductoryOrOrphanClause(terminal) ? "" : terminal;
}

function mergeIntroductoryPart(intro: string, nextPart: string): string {
  const cleanIntro = intro.replace(/[.?!…\s]+$/g, "").replace(/[,;:\-–—]+$/g, "").trim();
  const cleanNext = nextPart.trim();
  if (!cleanIntro) return cleanNext;
  if (!cleanNext) return "";
  const firstWord = cleanNext.split(/\s+/)[0] || "";
  const keepUpper =
    /^[A-ZÀ-ÖØ-Þ]{2,}/.test(firstWord) ||
    /^(?:France|Europe|Paris|Bruxelles|Washington|Londres|Berlin|Francfort|État|États-Unis|INSEE|BCE|SNCF|EDF|CRE|DARES|PLF|PLFSS|SMIC|APL|CAF|Sénat|Assemblée|Gouvernement|Élysée|Matignon|Bercy)\b/.test(
      cleanNext
    );
  const adjustedNext = keepUpper
    ? cleanNext
    : cleanNext.charAt(0).toLowerCase() + cleanNext.slice(1);
  return `${cleanIntro}, ${adjustedNext}`;
}

/**
 * Composes natural French spoken sentences tuned for oral clarity without mid-sentence word chopping.
 * Preserves introductory clauses with their predicates and never emits standalone intro stubs.
 */
export function composeNaturalSpokenBeat(
  candidates: string[],
  maxWords: number,
  options: { maxSentenceWords?: number; ensureQuestion?: boolean } = {}
): string {
  const maxPerSentence = options.maxSentenceWords ?? 20;
  const sentences: string[] = [];
  const seenKeys = new Set<string>();
  let usedWords = 0;

  for (const candidate of candidates) {
    const rawParts = splitFrenchSentences(candidate || "")
      .map((part) => cleanSpokenClause(part))
      .filter(Boolean);

    const subParts: string[] = [];
    for (let i = 0; i < rawParts.length; i++) {
      const part = rawParts[i];
      if (isIntroductoryOrOrphanClause(part)) {
        if (i + 1 < rawParts.length) {
          rawParts[i + 1] = mergeIntroductoryPart(part, rawParts[i + 1]);
        }
        continue;
      }
      subParts.push(part);
    }

    for (const part of subParts) {
      const key = normalizeText(part).replace(/[^a-z0-9]/g, "").slice(0, 48);
      if (!key || seenKeys.has(key)) continue;

      const words = part.split(/\s+/).filter(Boolean);
      const fittedSentence =
        words.length > maxPerSentence
          ? trimFrenchSentenceSafely(part, maxPerSentence, {
              softSlack: 6,
              minWords: 7,
            })
          : part;

      if (!fittedSentence || isIntroductoryOrOrphanClause(fittedSentence)) {
        continue;
      }

      const sentenceWords = fittedSentence.split(/\s+/).filter(Boolean).length;
      if (sentences.length > 0 && usedWords + sentenceWords > maxWords + 4) {
        continue;
      }

      seenKeys.add(key);
      sentences.push(fittedSentence);
      usedWords += sentenceWords;
      if (usedWords >= Math.max(8, maxWords - 3)) break;
    }
    if (usedWords >= Math.max(8, maxWords - 3)) break;
  }

  let output = sentences.join(" ").trim();
  if (options.ensureQuestion && output && !/\?$/.test(output)) {
    output = `${output.replace(/[.!]+$/, "")} ?`;
  }
  return output;
}

const KINETIC_STOPWORDS_FR = new Set([
  ...STOPWORDS_FR,
  "dans", "pour", "sans", "avec", "sous", "entre", "vers", "chez", "selon", "apres",
  "avant", "pendant", "depuis", "contre", "mais", "donc", "alors", "ainsi", "comme",
  "cette", "ceux", "celles", "leur", "leurs", "nous", "vous", "elles", "plus", "moins",
  "tres", "bien", "fait", "sont", "etait", "seront", "etre", "avoir", "peut", "doit",
  "faut", "reste", "donner", "avoir", "cest", "deux", "trois", "quatre", "cinq",
  "apres", "suite", "point", "selon", "depuis", "toujours", "aucun", "aucune",
  "plusieurs", "encore", "meme", "autre", "autres", "dont", "quand", "quel", "quelle",
  "quels", "quelles", "aussi", "annonce", "indique", "precise", "declare", "estime",
  "affirme", "selon", "rapporter", "touche", "concerne",
]);

const GENERIC_PRESS_TITLES_RE =
  /^(?:actualite verifiee|actualite web|actualite du flux rss|actualite|article web|sans titre)$/i;
const GENERIC_PUBLISHERS_RE =
  /^(?:redaction|saisie directe redaction|source|source originale|inconnu|press|presse)$/i;
const NON_PROPER_SENTENCE_STARTERS = new Set([
  "en", "a", "au", "aux", "le", "la", "les", "un", "une", "des", "du", "de",
  "selon", "pour", "dans", "sur", "sous", "par", "avec", "sans", "mais", "or",
  "donc", "ce", "cet", "cette", "ces", "il", "elle", "ils", "elles", "nous",
  "vous", "on", "c'est", "voici", "apres", "avant", "depuis", "pendant",
  "malgre", "entre", "face", "contre", "lors", "tandis", "alors",
]);

function formatPressDateLabel(rawDate?: string): string | undefined {
  const trimmed = (rawDate || "").trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed) || /T\d{2}:\d{2}/.test(trimmed) || /^[A-Za-z]{3},/.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleDateString("fr-FR", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    }
  }
  return trimmed;
}

function extractKineticKeywords(text: string): string[] {
  const cleanText = (text || "").replace(/\s+/g, " ").trim();
  if (!cleanText) return [];

  const rawWords = cleanText.split(/\s+/).filter(Boolean);
  const candidates: Array<{ token: string; score: number; norm: string; idx: number }> = [];
  const seen = new Set<string>();

  rawWords.forEach((raw, idx) => {
    const stripped = raw.replace(/^[«»"'(\[]+|[.,!?;:»"')\]…]+$/g, "").trim();
    if (!stripped) return;
    const norm = normalizeText(stripped).replace(/[^a-z0-9]/g, "");
    if (!norm || seen.has(norm)) return;

    const hasDigit = /\d/.test(stripped);
    const isProper = /^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,}$/.test(stripped);
    const isAcronym = /^[A-ZÀ-ÖØ-Þ0-9]{2,8}$/.test(stripped);
    const isSentenceStartStop = idx === 0 && NON_PROPER_SENTENCE_STARTERS.has(norm);
    const isStop = KINETIC_STOPWORDS_FR.has(norm) || isSentenceStartStop;

    if (isStop && !hasDigit) return;
    if (!hasDigit && !isAcronym && norm.length < 4) return;

    let score = 10;
    if (hasDigit) score += 50;
    if (isAcronym) score += 35;
    else if (isProper && idx > 0) score += 30;
    else if (isProper) score += 18;
    score += Math.min(16, norm.length);

    seen.add(norm);
    candidates.push({ token: stripped, score, norm, idx });
  });

  if (candidates.length === 0) {
    const fallback = rawWords
      .map((w) => w.replace(/^[«»"'(\[]+|[.,!?;:»"')\]…]+$/g, "").trim())
      .filter((w) => w.length >= 3)
      .slice(0, 2);
    return fallback;
  }

  // Keep highest-signal tokens, then restore natural reading order for clean display
  const top = [...candidates]
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, 3)
    .sort((a, b) => a.idx - b.idx);

  return top.map((c) => c.token);
}

function extractPressHighlightWords(headline: string): string[] {
  const words = (headline || "").split(/\s+/).filter(Boolean);
  const scored: Array<{ word: string; score: number; norm: string; idx: number }> = [];
  const seen = new Set<string>();

  words.forEach((raw, idx) => {
    const clean = raw.replace(/^[«»"'(\[]+|[.,!?;:»"')\]…]+$/g, "").trim();
    if (!clean) return;
    const norm = normalizeText(clean).replace(/[^a-z0-9]/g, "");
    if (!norm || seen.has(norm)) return;
    if (KINETIC_STOPWORDS_FR.has(norm) && !/\d/.test(clean)) return;
    if (norm.length < 4 && !/\d/.test(clean) && !/^[A-Z]{2,}$/.test(clean)) return;

    let score = norm.length;
    if (/\d/.test(clean)) score += 30;
    if (/^[A-ZÀ-ÖØ-Þ]/.test(clean) && idx > 0) score += 20;
    if (/^[A-Z]{2,}$/.test(clean)) score += 22;

    seen.add(norm);
    scored.push({ word: clean, score, norm, idx });
  });

  return [...scored]
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, 5)
    .sort((a, b) => a.idx - b.idx)
    .map((s) => s.word);
}

function buildGroundedGeoAnchor(
  segmentText: string,
  primaryPlaceName: string,
  countryCode: string
): { geoAnchor: string; locationLabel: string; countryOrRegion: string } {
  const parts = primaryPlaceName.split(" · ").map((p) => p.trim()).filter(Boolean);
  const cityOrPrimary = parts[0] || primaryPlaceName;
  const countryPart = parts[1] || (countryCode === "FR" ? "France" : cityOrPrimary);

  const normText = normalizeText(segmentText);
  // Respect when text cites the country without the capital city (e.g. "En Ukraine" without "Kyiv")
  if (primaryPlaceName === "Kyiv · Ukraine" && /\bukraine\b/.test(normText) && !/\b(?:kyiv|kiev)\b/.test(normText)) {
    return {
      geoAnchor: "En Ukraine",
      locationLabel: "UKRAINE",
      countryOrRegion: "Ukraine",
    };
  }
  if (primaryPlaceName === "Moscou · Russie" && /\brussie\b/.test(normText) && !/\b(?:moscou|kremlin)\b/.test(normText)) {
    return {
      geoAnchor: "En Russie",
      locationLabel: "RUSSIE",
      countryOrRegion: "Russie",
    };
  }
  if (primaryPlaceName === "Oslo · Norvège" && /\bnorvege\b/.test(normText) && !/\boslo\b/.test(normText)) {
    return {
      geoAnchor: "En Norvège",
      locationLabel: "NORVÈGE",
      countryOrRegion: "Norvège",
    };
  }

  const leadingAnchorMatch = segmentText.match(/^\s*(En|À|Au|Aux)\s+([A-ZÀ-ÖØ-Þ][^,.:;!?]{1,26}),/i);
  let geoAnchor: string;
  if (leadingAnchorMatch) {
    const prep = leadingAnchorMatch[1].charAt(0).toUpperCase() + leadingAnchorMatch[1].slice(1).toLowerCase();
    geoAnchor = `${prep} ${leadingAnchorMatch[2].trim()}`;
  } else if (/^france$/i.test(cityOrPrimary)) {
    geoAnchor = "En France";
  } else if (/^proche-orient$/i.test(cityOrPrimary)) {
    geoAnchor = "Au Proche-Orient";
  } else if (/^le caire$/i.test(cityOrPrimary)) {
    geoAnchor = "Au Caire";
  } else {
    geoAnchor = `À ${cityOrPrimary}`;
  }

  return {
    geoAnchor,
    locationLabel: cityOrPrimary.toUpperCase(),
    countryOrRegion: countryPart,
  };
}

export type EditorialNarrativeLanguage = "fr" | "en" | "ar";

export interface GeoBridgeBeatInput {
  text?: string;
  title?: string;
  geoAnchor?: string;
  directorCue?: Pick<SegmentDirectorCue, "geoAnchor" | "mapFocus" | "impactTag">;
  facts?: PersistedExtractedFact[];
  category?: string;
}

interface LocalizedLocationEntry {
  canonical: string;
  aliases: string[];
  fr: string;
  en: string;
  ar: string;
  frFromPrep?: string;
  frToPrep?: string;
}

const MULTILINGUAL_LOCATION_ALIASES: LocalizedLocationEntry[] = [
  { canonical: "paris", aliases: ["paris", "باريس"], fr: "Paris", en: "Paris", ar: "باريس" },
  { canonical: "lyon", aliases: ["lyon"], fr: "Lyon", en: "Lyon", ar: "ليون" },
  { canonical: "marseille", aliases: ["marseille"], fr: "Marseille", en: "Marseille", ar: "مارسيليا" },
  { canonical: "bruxelles", aliases: ["bruxelles", "brussels", "بروكسل"], fr: "Bruxelles", en: "Brussels", ar: "بروكسل" },
  { canonical: "francfort", aliases: ["francfort", "frankfurt", "فرانكفورت"], fr: "Francfort", en: "Frankfurt", ar: "فرانكفورت" },
  { canonical: "berlin", aliases: ["berlin", "برلين"], fr: "Berlin", en: "Berlin", ar: "برلين" },
  { canonical: "londres", aliases: ["londres", "london", "لندن"], fr: "Londres", en: "London", ar: "لندن" },
  { canonical: "madrid", aliases: ["madrid", "مدريد"], fr: "Madrid", en: "Madrid", ar: "مدريد" },
  { canonical: "rome", aliases: ["rome", "roma", "روما"], fr: "Rome", en: "Rome", ar: "روما" },
  { canonical: "geneve", aliases: ["geneve", "genève", "geneva", "جنيف"], fr: "Genève", en: "Geneva", ar: "جنيف" },
  { canonical: "oslo", aliases: ["oslo", "أوسلو"], fr: "Oslo", en: "Oslo", ar: "أوسلو" },
  { canonical: "varsovie", aliases: ["varsovie", "warsaw", "وارسو"], fr: "Varsovie", en: "Warsaw", ar: "وارسو" },
  { canonical: "tcherniiv", aliases: ["tcherniiv", "tcherniïv", "tchernihiv", "chernihiv"], fr: "Tcherniïv", en: "Chernihiv", ar: "تشيرنيهيف" },
  { canonical: "odessa", aliases: ["odessa", "odesa", "أوديسا"], fr: "Odessa", en: "Odesa", ar: "أوديسا" },
  { canonical: "kyiv", aliases: ["kyiv", "kiev", "كييف"], fr: "Kyiv", en: "Kyiv", ar: "كييف" },
  { canonical: "ukraine", aliases: ["ukraine", "أوكرانيا"], fr: "Ukraine", en: "Ukraine", ar: "أوكرانيا", frFromPrep: "D'", frToPrep: "en " },
  { canonical: "moscou", aliases: ["moscou", "moscow", "موسكو", "kremlin"], fr: "Moscou", en: "Moscow", ar: "موسكو" },
  { canonical: "russie", aliases: ["russie", "russia", "روسيا"], fr: "Russie", en: "Russia", ar: "روسيا" },
  { canonical: "washington", aliases: ["washington", "واشنطن"], fr: "Washington", en: "Washington", ar: "واشنطن" },
  { canonical: "new-york", aliases: ["new york", "نيويورك"], fr: "New York", en: "New York", ar: "نيويورك" },
  { canonical: "etats-unis", aliases: ["etats-unis", "états-unis", "united states", "usa", "الولايات المتحدة"], fr: "États-Unis", en: "United States", ar: "الولايات المتحدة", frFromPrep: "Des ", frToPrep: "aux " },
  { canonical: "pekin", aliases: ["pekin", "pékin", "beijing", "بكين"], fr: "Pékin", en: "Beijing", ar: "بكين" },
  { canonical: "tokyo", aliases: ["tokyo", "طوكيو"], fr: "Tokyo", en: "Tokyo", ar: "طوكيو" },
  { canonical: "teheran", aliases: ["teheran", "téhéran", "tehran", "طهران"], fr: "Téhéran", en: "Tehran", ar: "طهران" },
  { canonical: "beyrouth", aliases: ["beyrouth", "beirut", "بيروت"], fr: "Beyrouth", en: "Beirut", ar: "بيروت" },
  { canonical: "gaza", aliases: ["gaza", "غزة"], fr: "Gaza", en: "Gaza", ar: "غزة" },
  { canonical: "jerusalem", aliases: ["jerusalem", "jérusalem", "القدس"], fr: "Jérusalem", en: "Jerusalem", ar: "القدس" },
  { canonical: "le-caire", aliases: ["le caire", "cairo", "القاهرة"], fr: "Caire", en: "Cairo", ar: "القاهرة", frFromPrep: "Du ", frToPrep: "au " },
  { canonical: "mer-rouge", aliases: ["mer rouge", "red sea", "البحر الأحمر"], fr: "la mer Rouge", en: "the Red Sea", ar: "البحر الأحمر" },
  { canonical: "detroit-ormuz", aliases: ["ormuz", "hormuz", "détroit d'ormuz", "strait of hormuz", "مضيق هرمز"], fr: "détroit d'Ormuz", en: "Strait of Hormuz", ar: "مضيق هرمز", frFromPrep: "Du ", frToPrep: "au " },
  { canonical: "france", aliases: ["france", "فرنسا"], fr: "France", en: "France", ar: "فرنسا" },
];

function stripGeoPreposition(raw: string): string {
  return (raw || "")
    .replace(/^\s*(?:en|à|au|aux|du|de la|de l'|des|in|at|from|to|من|في|إلى)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toHumanLocationLabel(raw: string): string {
  const clean = stripGeoPreposition(raw);
  if (!clean) return "";
  if (/^[A-ZÀ-ÖØ-Þ0-9\s.'’-]{4,}$/.test(clean) && !/^(?:USA|UE|ONU|OTAN|UAE)$/.test(clean)) {
    return clean
      .toLowerCase()
      .split(/(\s+|-)/)
      .map((part) =>
        part === " " || part === "-" || !part
          ? part
          : /^(?:de|du|des|la|le|les|l'|en|et)$/.test(part)
            ? part
            : part.charAt(0).toUpperCase() + part.slice(1)
      )
      .join("")
      .replace(/^./, (c) => c.toUpperCase());
  }
  return clean;
}

function resolveBeatGeoIdentity(beat?: GeoBridgeBeatInput | null): {
  canonical: string;
  labelFr: string;
  labelEn: string;
  labelAr: string;
  frFromPrep?: string;
  frToPrep?: string;
} | null {
  if (!beat) return null;

  const combinedRaw = [beat.text, beat.title].filter(Boolean).join(" ");
  const normCombined = normalizeText(combinedRaw);
  const rawCombined = combinedRaw.toLowerCase();

  const matchAlias = (candidate?: string): LocalizedLocationEntry | undefined => {
    const clean = stripGeoPreposition(candidate || "");
    if (!clean) return undefined;
    const normCand = normalizeText(clean);
    const rawCand = clean.toLowerCase();
    return MULTILINGUAL_LOCATION_ALIASES.find((entry) =>
      entry.aliases.some((alias) => {
        const normAlias = normalizeText(alias);
        return (
          normAlias === normCand ||
          alias.toLowerCase() === rawCand ||
          normCand.startsWith(`${normAlias} `) ||
          normCand.includes(normAlias)
        );
      })
    );
  };

  // 1. Prefer explicit geoAnchor or mapFocus locationLabel if provided
  const explicitAnchor = beat.geoAnchor || beat.directorCue?.geoAnchor;
  const explicitMapLabel = beat.directorCue?.mapFocus?.locationLabel;
  if (explicitAnchor) {
    const matched = matchAlias(explicitAnchor);
    if (matched) {
      return {
        canonical: matched.canonical,
        labelFr: matched.fr,
        labelEn: matched.en,
        labelAr: matched.ar,
        frFromPrep: matched.frFromPrep,
        frToPrep: matched.frToPrep,
      };
    }
    const label = toHumanLocationLabel(explicitAnchor);
    if (label) {
      const normKey = normalizeText(label).replace(/[^a-z0-9]/g, "");
      if (normKey) {
        return { canonical: normKey, labelFr: label, labelEn: label, labelAr: label };
      }
    }
  }

  if (explicitMapLabel) {
    const matched = matchAlias(explicitMapLabel);
    if (matched) {
      return {
        canonical: matched.canonical,
        labelFr: matched.fr,
        labelEn: matched.en,
        labelAr: matched.ar,
        frFromPrep: matched.frFromPrep,
        frToPrep: matched.frToPrep,
      };
    }
    const label = toHumanLocationLabel(explicitMapLabel);
    if (label) {
      const normKey = normalizeText(label).replace(/[^a-z0-9]/g, "");
      if (normKey) {
        return { canonical: normKey, labelFr: label, labelEn: label, labelAr: label };
      }
    }
  }

  // 2. Scan multilingual alias table against full text (supports EN/AR/FR + maritime corridors)
  if (combinedRaw) {
    for (const entry of MULTILINGUAL_LOCATION_ALIASES) {
      for (const alias of entry.aliases) {
        const isArabic = /[\u0600-\u06FF]/.test(alias);
        if (isArabic) {
          if (rawCombined.includes(alias)) {
            return {
              canonical: entry.canonical,
              labelFr: entry.fr,
              labelEn: entry.en,
              labelAr: entry.ar,
              frFromPrep: entry.frFromPrep,
              frToPrep: entry.frToPrep,
            };
          }
        } else {
          const normAlias = normalizeText(alias);
          const escaped = normAlias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (new RegExp(`\\b${escaped}\\b`, "i").test(normCombined)) {
            return {
              canonical: entry.canonical,
              labelFr: entry.fr,
              labelEn: entry.en,
              labelAr: entry.ar,
              frFromPrep: entry.frFromPrep,
              frToPrep: entry.frToPrep,
            };
          }
        }
      }
    }
  }

  // 3. Fallback to verified geo extractor
  const resolved = resolveGeoPairFromText({
    text: combinedRaw,
    facts: beat.facts,
  });
  if (resolved) {
    const city = resolved.primary.placeName.split(" · ")[0].trim();
    const matched = matchAlias(city);
    if (matched) {
      return {
        canonical: matched.canonical,
        labelFr: matched.fr,
        labelEn: matched.en,
        labelAr: matched.ar,
        frFromPrep: matched.frFromPrep,
        frToPrep: matched.frToPrep,
      };
    }
    const cleanCity = toHumanLocationLabel(city);
    if (cleanCity) {
      return {
        canonical: normalizeText(cleanCity).replace(/[^a-z0-9]/g, "") || cleanCity.toLowerCase(),
        labelFr: cleanCity,
        labelEn: cleanCity,
        labelAr: cleanCity,
      };
    }
  }

  return null;
}

/**
 * Deterministically builds a concise geographic transition bridge between two consecutive beats/stories
 * when both resolve to distinct verified locations. Returns `undefined` when locations are identical,
 * missing, or if the phrase would duplicate the opening of `currentBeat`.
 */
export function buildGeographicTransitionBridge(
  prevBeat: GeoBridgeBeatInput | null | undefined,
  currentBeat: GeoBridgeBeatInput | null | undefined,
  language: EditorialNarrativeLanguage = "fr"
): string | undefined {
  const prevGeo = resolveBeatGeoIdentity(prevBeat);
  const currGeo = resolveBeatGeoIdentity(currentBeat);
  if (!prevGeo || !currGeo) return undefined;
  if (prevGeo.canonical === currGeo.canonical) return undefined;

  let bridge: string;
  if (language === "en") {
    bridge = `From ${prevGeo.labelEn} to ${currGeo.labelEn}`;
  } else if (language === "ar") {
    bridge = `من ${prevGeo.labelAr} إلى ${currGeo.labelAr}`;
  } else {
    const fromPrep =
      prevGeo.frFromPrep ?? (/^[AEIOUYÀÂÄÉÈÊËÎÏÔÖÙÛÜ]/i.test(prevGeo.labelFr) ? "D'" : "De ");
    const toPrep = currGeo.frToPrep ?? "à ";
    bridge = `${fromPrep}${prevGeo.labelFr} ${toPrep}${currGeo.labelFr}`;
  }

  const currentOpening = splitFrenchSentences(currentBeat?.text || "")[0] || currentBeat?.text || "";
  const normBridge = normalizeText(bridge);
  const normOpening = normalizeText(currentOpening);
  if (normOpening && normBridge && normOpening.startsWith(normBridge)) {
    return undefined;
  }

  return bridge;
}

/**
 * Infers a grounded high-contrast editorial stakes badge from verified text/facts/category.
 * Returns `undefined` if no grounded stakes signal is present.
 */
export function inferEditorialImpactTag(params: {
  text: string;
  title?: string;
  category?: string;
  facts?: PersistedExtractedFact[];
  language?: EditorialNarrativeLanguage;
}): string | undefined {
  const language = params.language ?? "fr";
  const corpus = [
    params.title || "",
    params.text || "",
    ...(params.facts || []).map((f) => f.fact || ""),
  ]
    .join(" ")
    .trim();
  const norm = normalizeText(corpus);
  const rawLower = corpus.toLowerCase();
  const normCat = normalizeText(params.category || "");

  const pickLabel = (fr: string, en: string, ar: string) =>
    language === "en" ? en : language === "ar" ? ar : fr;

  // 1. Military escalation
  if (
    /\b(?:frappes?|missiles?|drones?|armee|militaire|offensives?|bombardements?|troupes?|artillerie|cessez-le-feu|defense aerienne|combats?|strikes?|military|ceasefire|bombardment)\b/.test(
      norm
    ) ||
    /(?:قصف|صاروخ|صواريخ|مسيرات|عسكري|جيش)/.test(rawLower)
  ) {
    return pickLabel("ESCALADE MILITAIRE", "MILITARY ESCALATION", "تصعيد عسكري");
  }

  // 2. Energy shock
  if (
    /\b(?:petrole|gaz|barils?|opep|opec|energie|electricite|carburant|reacteurs?|nucleaire|reseau electrique|pipeline|hydrocarbures?|oil|natural gas|energy|electricity|barrel|refinery)\b/.test(
      norm
    ) ||
    /(?:طاقة|نفط|غاز|كهرباء|برميل)/.test(rawLower)
  ) {
    return pickLabel("CHOC ÉNERGÉTIQUE", "ENERGY SHOCK", "صدمة طاقية");
  }

  // 3. Tech & defense / AI / semiconductors
  if (
    /\b(?:semi-conducteurs?|puces?|intelligence artificielle|audits?\s+de\s+securite|modeles?\s+d['’]?ia|cyber|satellites?|quantique|spatial|radar|semiconductors?|chips?|ai\s+models?|cybersecurity|quantum)\b/.test(
      norm
    ) ||
    /(?:أشباه الموصلات|ذكاء اصطناعي|سيبراني)/.test(rawLower)
  ) {
    return pickLabel("TECH & DÉFENSE", "TECH & DEFENSE", "التقنية والدفاع");
  }

  // 4. Markets / freight / central banks / economy
  if (
    /\b(?:inflation|bce|fed|banque centrale|taux directeur|taux de depot|bourse|marches?|conteneurs?|fret maritime|tarifs?\s+douaniers?|budget|deficit|pib|exportations?|subvention|credit|investissement|investissement industriel|central bank|markets?|freight|tariffs?|gdp|stocks?)\b/.test(
      norm
    ) ||
    /(?:تضخم|أسواق|بنك مركزي|ميزانية|اقتصاد)/.test(rawLower)
  ) {
    return pickLabel("MARCHÉS", "MARKETS", "الأسواق");
  }

  // 5. Political shift / legislation / sanctions / diplomacy
  if (
    /\b(?:parlement|vote|election|president|gouvernement|ministere|decret|loi|sommet|traite|sanctions?|diplomatie|coalition|assemblee|senat|commission europeenne|diete|parliament|government|treaty|summit|diplomacy)\b/.test(
      norm
    ) ||
    /(?:برلمان|انتخابات|حكومة|عقوبات|دبلوماسية)/.test(rawLower)
  ) {
    return pickLabel("BASCULE POLITIQUE", "POLITICAL SHIFT", "تحول سياسي");
  }

  // 6. Grounded category fallback only when explicit editorial category indicates sector
  if (normCat.includes("econom")) {
    return pickLabel("MARCHÉS", "MARKETS", "الأسواق");
  }
  if (normCat.includes("technolog")) {
    return pickLabel("TECH & DÉFENSE", "TECH & DEFENSE", "التقنية والدفاع");
  }

  return undefined;
}

const STAT_UNIT_PATTERN =
  /([+-]?\d{1,3}(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?\s*(?:Md€|M€|Md\$|M\$|%|€|\$|(?:pour\s+cent|percent|euros?|dollars?|milliards?(?:\s+d['’](?:euros?|dollars?)|\s+de\s+(?:dollars?|euros?))?|millions?(?:\s+d['’](?:euros?|dollars?)|\s+de\s+(?:dollars?|euros?))?|barils?|barrels?|foyers?|households?|personnes?|habitants?|victimes?|morts?|bless[ée]s?|drones?|navires?|ships?|rames?|km|kilom[èe]tres?|MW|GW|TWh|points?(?:\s+de\s+base)?|jours?|days?|semaines?|mois|ans?|years?|voix|si[èe]ges?|emplois?|postes?)\b)|\$\s*\d{1,3}(?:[,\s]\d{3})*(?:[.,]\d+)?(?:\s*(?:billion|million|B|M))?)/i;

const STAT_CLAUSE_PREFIX_RE =
  /^(?:en|à|au|aux)\s+[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ\s'’-]{1,28},\s*|^(?:selon|d'après|according to)\s+[^,]{2,36},\s*/i;

function compactStatValue(rawMatch: string): string {
  const normalized = rawMatch.replace(/[\u00a0\u202f]+/g, " ").replace(/\s+/g, " ").trim();
  const bnEur = normalized.match(/^(\d+(?:[.,]\d+)?)\s*milliards?\s+d['’]?euros?$/i);
  if (bnEur) return `${bnEur[1]} Md€`;
  const mnEur = normalized.match(/^(\d+(?:[.,]\d+)?)\s*millions?\s+d['’]?euros?$/i);
  if (mnEur) return `${mnEur[1]} M€`;
  const bnUsd = normalized.match(/^(\d+(?:[.,]\d+)?)\s*milliards?\s+de\s+dollars?$/i);
  if (bnUsd) return `${bnUsd[1]} Md$`;
  const mnUsd = normalized.match(/^(\d+(?:[.,]\d+)?)\s*millions?\s+de\s+dollars?$/i);
  if (mnUsd) return `${mnUsd[1]} M$`;
  const pct = normalized.match(/^([+-]?\d+(?:[.,]\d+)?)\s*(?:pour\s+cent|percent)$/i);
  if (pct) return `${pct[1]} %`;
  const km = normalized.match(/^(\d{1,3}(?:\s\d{3})*(?:[.,]\d+)?)\s*kilom[èe]tres?$/i);
  if (km) return `${km[1]} km`;
  const ptsBase = normalized.match(/^(\d+(?:[.,]\d+)?)\s*points?\s+de\s+base$/i);
  if (ptsBase) return `${ptsBase[1]} pts`;
  return normalized;
}

function deriveConciseStatLabel(clause: string, matchedRaw: string): string {
  const withoutStat = clause
    .replace(matchedRaw, " ")
    .replace(STAT_CLAUSE_PREFIX_RE, "")
    .replace(/\b(?:de|du|des|d'|à|au|en|pour|par|sur|from|of|by|to)\s*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[,;:\-–—\s]+|[,;:\-–—.\s]+$/g, "")
    .trim();

  const words = withoutStat.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const sliced = words.slice(0, 6).join(" ");
    const capped = sliced.charAt(0).toUpperCase() + sliced.slice(1);
    return capped.length > 44 ? `${capped.slice(0, 41).trim()}…` : capped;
  }
  const cleanClause = clause.replace(STAT_CLAUSE_PREFIX_RE, "").trim();
  const fallbackWords = cleanClause.split(/\s+/).filter(Boolean).slice(0, 5).join(" ");
  return fallbackWords || "Chiffre clé vérifié";
}

/**
 * Extracts a strictly verified "Decisive Stat" Flashcard `{ value, label, source }` from dossier/facts/text.
 * Obeys LOT-2 strict no-hallucination guarantees: returns `undefined` whenever no explicit
 * grounded numeric figure with unit/metric context exists in the source.
 */
export function extractVerifiedKeyStatCard(params: {
  text?: string;
  title?: string;
  facts?: PersistedExtractedFact[];
  sourceLabel?: string;
  dossier?: TraceableResearchDossier;
}): DirectorKeyStatCard | undefined {
  const facts = params.facts || params.dossier?.facts || [];
  const candidates: Array<{ sentence: string; fact?: PersistedExtractedFact }> = [];

  for (const fact of facts) {
    if (fact?.fact && /\d/.test(fact.fact)) {
      candidates.push({ sentence: fact.fact, fact });
    }
  }
  for (const raw of [params.text, params.title]) {
    if (!raw || !/\d/.test(raw)) continue;
    for (const sentence of splitFrenchSentences(raw)) {
      if (/\d/.test(sentence)) {
        candidates.push({ sentence });
      }
    }
  }

  for (const cand of candidates) {
    const match = cand.sentence.match(STAT_UNIT_PATTERN);
    if (!match || !match[1]) continue;
    const rawMatched = match[1].trim();
    const value = compactStatValue(rawMatched);
    if (!value || !/\d/.test(value)) continue;

    // Exclude trivial standalone 4-digit year matches that somehow matched a time suffix
    if (/^(?:19|20)\d{2}$/.test(value)) continue;

    const label = deriveConciseStatLabel(cand.sentence, rawMatched);

    const candidatePublisher = (params.dossier?.sources?.[0]?.publisher || "").trim();
    const rawSource =
      params.sourceLabel?.trim() ||
      (candidatePublisher && !GENERIC_PUBLISHERS_RE.test(normalizeText(candidatePublisher))
        ? candidatePublisher
        : undefined);

    return {
      value,
      label,
      ...(rawSource ? { source: rawSource } : {}),
    };
  }

  return undefined;
}

/**
 * Generates a crisp 1-sentence grounded closing synthesis for multi-story editions (>= 3 stories)
 * derived strictly from the editorial `impactTag` categories actually covered in the batch.
 * Zero generic filler or unverified predictions.
 */
export function buildGroundedClosingSynthesis(params: {
  impactTags: Array<string | undefined>;
  language?: EditorialNarrativeLanguage;
  storyCount?: number;
}): string | undefined {
  const language = params.language ?? "fr";
  const count = params.storyCount ?? params.impactTags.filter(Boolean).length;
  if (count < 3) return undefined;

  const uniqueTags: string[] = [];
  const seen = new Set<string>();
  for (const tag of params.impactTags) {
    const clean = (tag || "").trim();
    if (!clean) continue;
    const norm = normalizeText(clean);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    uniqueTags.push(clean);
  }
  if (uniqueTags.length === 0) return undefined;

  const shown = uniqueTags.slice(0, 4).map((t) => t.toLowerCase());
  if (language === "en") {
    const joined =
      shown.length === 1
        ? shown[0]
        : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
    return `This multi-story briefing directly connects ${joined} across today's verified reports.`;
  }
  if (language === "ar") {
    return `تربط هذه النشرة المتكاملة بين ملفات ${shown.join(" و")} استناداً إلى المعطيات الموثقة اليوم.`;
  }
  const joinedFr =
    shown.length === 1
      ? shown[0]
      : `${shown.slice(0, -1).join(", ")} et ${shown[shown.length - 1]}`;
  return `Ce journal relie directement les séquences du jour autour des enjeux vérifiés : ${joinedFr}.`;
}

export interface BuildDirectorCueParams {
  segmentText: string;
  role: EditorialNarrativeBeatRole;
  factIds?: string[];
  sourceIds?: string[];
  dossier: TraceableResearchDossier;
  facts?: PersistedExtractedFact[];
  quoteOnBeat?: { quote: string; speaker?: string; sourceLabel?: string };
  category?: string;
  previousBeat?: GeoBridgeBeatInput | null;
  language?: EditorialNarrativeLanguage;
}

/**
 * Deterministically derives structured broadcast Director Cues strictly from grounded dossier facts,
 * verified sources, and non-rejected quotes. Never hallucinates ungrounded press cards or pull quotes.
 */
export function buildDirectorCueForSegment(
  params: BuildDirectorCueParams
): SegmentDirectorCue {
  const {
    segmentText,
    role,
    factIds = [],
    sourceIds = [],
    dossier,
    facts = dossier.facts,
    quoteOnBeat,
    category,
    previousBeat,
    language = "fr",
  } = params;

  const beatFacts =
    factIds.length > 0
      ? facts.filter((f) => f.id && factIds.includes(f.id))
      : [];

  // 1. Geo anchor & map focus from verified locations only
  const primaryGeoPair = resolveGeoPairFromText({
    text: segmentText,
    facts: beatFacts,
  });
  const fallbackGeoPair =
    !primaryGeoPair && (role === "HOOK" || role === "WHAT_HAPPENED")
      ? resolveGeoPairFromText({
          text: `${segmentText} ${dossier.title}`,
          facts: beatFacts.length > 0 ? beatFacts : facts,
        })
      : null;
  const resolvedGeo = primaryGeoPair || fallbackGeoPair;

  let geoAnchor: string | undefined;
  let mapFocus: DirectorMapFocus | undefined;
  if (resolvedGeo) {
    const builtGeo = buildGroundedGeoAnchor(
      segmentText,
      resolvedGeo.primary.placeName,
      resolvedGeo.primary.countryCode
    );
    geoAnchor = builtGeo.geoAnchor;
    const routeTarget = resolvedGeo.secondary
      ? resolvedGeo.secondary.placeName.split(" · ")[0].trim().toUpperCase()
      : undefined;
    mapFocus = {
      locationLabel: builtGeo.locationLabel,
      countryOrRegion: builtGeo.countryOrRegion,
      ...(routeTarget ? { routeTarget } : {}),
    };
  }

  // 2. Kinetic words (1–3 concrete nouns/numbers/proper nouns from spoken text)
  const kineticWords = extractKineticKeywords(segmentText);

  // 3. Strictly source-grounded press card (never fabricated if headline/publisher/date missing)
  const rejectedNorms = new Set(
    (dossier.rejectedClaims || []).map((c) => normalizeText(c.claimText)).filter(Boolean)
  );
  const candidateSources: TraceableSourceEntry[] = [];
  if (sourceIds.length > 0) {
    const matched = dossier.sources.filter((s) => sourceIds.includes(s.sourceId));
    const rest = dossier.sources.filter((s) => !sourceIds.includes(s.sourceId));
    candidateSources.push(...matched, ...rest);
  } else {
    candidateSources.push(...dossier.sources);
  }

  let pressCard: DirectorPressCard | undefined;
  for (const src of candidateSources) {
    const publisher = (src.publisher || "").trim();
    const headline = (src.title || "").trim();
    const dateLabel = formatPressDateLabel(src.publishedAt);
    if (!publisher || GENERIC_PUBLISHERS_RE.test(normalizeText(publisher))) continue;
    if (
      !headline ||
      headline.length < 10 ||
      headline.split(/\s+/).filter(Boolean).length < 2 ||
      GENERIC_PRESS_TITLES_RE.test(normalizeText(headline))
    ) {
      continue;
    }
    if (!dateLabel) continue;
    const highlightWords = extractPressHighlightWords(headline);
    if (highlightWords.length < 2) continue;
    pressCard = {
      publisher,
      dateLabel,
      headline,
      highlightWords,
    };
    break;
  }

  // 4. Strictly grounded pull quote (only when verified non-rejected quote exists on beat)
  let pullQuote: DirectorPullQuote | undefined;
  const tryQuoteCandidate = (
    rawQuote?: string,
    speaker?: string,
    sourceLabel?: string
  ): DirectorPullQuote | undefined => {
    const cleanQuote = (rawQuote || "").replace(/[«»"“”]/g, "").replace(/\s+/g, " ").trim();
    if (cleanQuote.length < 8) return undefined;
    if (isSentenceRejected(cleanQuote, rejectedNorms)) return undefined;
    return {
      quote: cleanQuote,
      ...(speaker?.trim() ? { speaker: speaker.trim() } : {}),
      ...(sourceLabel?.trim() ? { sourceLabel: sourceLabel.trim() } : {}),
    };
  };

  if (quoteOnBeat) {
    pullQuote = tryQuoteCandidate(
      quoteOnBeat.quote,
      quoteOnBeat.speaker,
      quoteOnBeat.sourceLabel
    );
  }
  if (!pullQuote) {
    const factWithQuote = beatFacts.find((f) => Boolean(f.quote && f.quote.trim().length >= 8));
    if (factWithQuote?.quote) {
      pullQuote = tryQuoteCandidate(
        factWithQuote.quote,
        factWithQuote.who,
        factWithQuote.sourceTitle || pressCard?.publisher
      );
    }
  }
  if (!pullQuote) {
    const inlineQuoteMatch = segmentText.match(/[«"“]([^»"”]{8,})[»"”]/);
    if (inlineQuoteMatch?.[1]) {
      const normInline = normalizeText(inlineQuoteMatch[1]);
      const matchedDossierQuote = (dossier.directQuotes || []).find((dq) => {
        const normDq = normalizeText(dq.quote);
        return normDq && (normDq.includes(normInline) || normInline.includes(normDq));
      });
      if (matchedDossierQuote) {
        pullQuote = tryQuoteCandidate(
          matchedDossierQuote.quote,
          matchedDossierQuote.speaker || matchedDossierQuote.channelTitle,
          matchedDossierQuote.channelTitle || pressCard?.publisher
        );
      } else {
        const speakerMatch = segmentText.match(/(?:Selon|D'après)\s+([^:«"(]{2,40})/i);
        pullQuote = tryQuoteCandidate(
          inlineQuoteMatch[1],
          speakerMatch?.[1],
          pressCard?.publisher
        );
      }
    }
  }
  if (!pullQuote && role === "QUOTES" && dossier.directQuotes.length > 0) {
    const firstQuote = dossier.directQuotes[0];
    pullQuote = tryQuoteCandidate(
      firstQuote.quote,
      firstQuote.speaker || firstQuote.channelTitle,
      firstQuote.channelTitle || pressCard?.publisher
    );
  }

  // 5. Broadcast rhythm pattern
  let rhythmPattern: DirectorRhythmPattern = "fact-punch";
  if (pullQuote || role === "QUOTES") {
    rhythmPattern = "quote-proof";
  } else if (geoAnchor && (role === "HOOK" || role === "WHAT_HAPPENED")) {
    rhythmPattern = "geo-lead";
  } else if (
    role === "CONCRETE_IMPACT" ||
    role === "WHO_IS_AFFECTED" ||
    (/\d/.test(segmentText) && role !== "CONTEXT" && role !== "WHY_HOW")
  ) {
    rhythmPattern = "impact-stat";
  } else if (role === "CONTEXT" || role === "WHY_HOW" || role === "WHAT_HAPPENS_NEXT" || role === "VIGILANCE") {
    rhythmPattern = "context-bridge";
  }

  // 6. P4.2 Impact tag, geographic transition bridge, and strictly verified Key Stat Card
  const impactTag = inferEditorialImpactTag({
    text: segmentText,
    title: dossier.title,
    category,
    facts: beatFacts.length > 0 ? beatFacts : facts,
    language,
  });

  const geoBridge = previousBeat
    ? buildGeographicTransitionBridge(
        previousBeat,
        {
          text: segmentText,
          title: dossier.title,
          geoAnchor,
          directorCue: { geoAnchor, mapFocus },
          facts: beatFacts.length > 0 ? beatFacts : facts,
          category,
        },
        language
      )
    : undefined;

  const keyStatCard = extractVerifiedKeyStatCard({
    text: segmentText,
    facts: beatFacts.length > 0 ? beatFacts : undefined,
    sourceLabel: pressCard?.publisher,
    dossier,
  });

  return {
    ...(geoAnchor ? { geoAnchor } : {}),
    ...(geoBridge ? { geoBridge } : {}),
    ...(impactTag ? { impactTag } : {}),
    ...(keyStatCard ? { keyStatCard } : {}),
    kineticWords,
    ...(mapFocus ? { mapFocus } : {}),
    ...(pressCard ? { pressCard } : {}),
    ...(pullQuote ? { pullQuote } : {}),
    rhythmPattern,
  };
}

/**
 * Step 1 of P3.1: Build normalized, hierarchy-sorted traceable dossier from article + external sources + YouTube dossier.
 */
export function buildTraceableResearchDossier(input: {
  title: string;
  publisher?: string;
  pubdate?: string;
  isSensitive?: boolean;
  isPartialOrPaywalled?: boolean;
  sourceArticle?: ArticleSourceData;
  facts?: PersistedExtractedFact[];
  externalSources?: ExternalResearchSource[];
  youtubeDossier?: TranscriptDossier;
}): TraceableResearchDossier {
  const title = (input.title || input.sourceArticle?.title || "Actualité vérifiée").trim();
  const publisher = (input.publisher || input.sourceArticle?.publisher || "Rédaction").trim();
  const groundedPrimaryDate =
    (input.pubdate || input.sourceArticle?.eventDate || input.sourceArticle?.pubdate || "").trim() ||
    undefined;
  const pubdate = groundedPrimaryDate || new Date().toISOString();
  const dossier = input.youtubeDossier;
  const claims = dossier?.claims || [];
  const rejectedClaims = claims.filter((c) => c.resolution.status === "rejected");
  const verifiedClaims = claims.filter((c) => c.resolution.status === "verified");
  const opinionClaims = claims.filter((c) => c.resolution.status === "opinion_attributed");
  const contradictions = claims.filter(
    (c) => c.resolution.contradictsVerifiedSource && c.resolution.status !== "rejected"
  );
  const rejectedNorms = new Set(rejectedClaims.map((c) => normalizeText(c.claimText)).filter(Boolean));

  const sources: TraceableSourceEntry[] = [];
  const primaryTier = inferSourceTier(
    `${publisher} ${title}`,
    input.sourceArticle?.sourceTier,
    input.sourceArticle?.accessStatus === "official" ? "official" : "article"
  );
  const primarySourceId = "src-primary";
  sources.push({
    sourceId: primarySourceId,
    title,
    publisher,
    ...(groundedPrimaryDate ? { publishedAt: groundedPrimaryDate } : {}),
    tier: primaryTier,
    kind: primaryTier === "official" ? "official" : "article",
    priorityRank: getTierPriority(primaryTier, primaryTier === "official" ? "official" : "article"),
    url: input.sourceArticle?.url,
    content: input.sourceArticle?.content,
  });

  (input.externalSources || []).forEach((ext, idx) => {
    const extTier = inferSourceTier(
      `${ext.publisher || ""} ${ext.title}`,
      undefined,
      ext.sourceKind
    );
    sources.push({
      sourceId: ext.id || `src-ext-${idx + 1}`,
      title: ext.title,
      publisher: ext.publisher,
      ...(ext.publishedAt ? { publishedAt: ext.publishedAt } : {}),
      tier: extTier,
      kind: ext.sourceKind,
      priorityRank: getTierPriority(extTier, ext.sourceKind),
      url: ext.url,
      excerpt: ext.excerpt,
      content: ext.content,
    });
  });

  if (dossier) {
    sources.push({
      sourceId: `src-yt-${dossier.videoId}`,
      title: dossier.title || dossier.channelTitle,
      publisher: dossier.channelTitle,
      ...(dossier.publishedAt ? { publishedAt: dossier.publishedAt } : {}),
      tier: "press",
      kind: "youtube",
      priorityRank: 4,
      url: dossier.watchUrl,
      excerpt: dossier.fullText?.slice(0, 300),
    });
  }

  sources.sort((a, b) => a.priorityRank - b.priorityRank);

  const normalizedFacts: PersistedExtractedFact[] = [];
  const seenFactNorms = new Set<string>();

  const pushFact = (
    rawFact: Partial<PersistedExtractedFact> & { fact: string },
    sourceEntry: TraceableSourceEntry,
    fromYoutube = false
  ) => {
    const factText = (rawFact.fact || "").replace(/\s+/g, " ").trim();
    if (!factText || factText.length < 8) return;
    if (isSentenceRejected(factText, rejectedNorms)) return;
    const norm = normalizeText(factText);
    if (seenFactNorms.has(norm)) return;
    seenFactNorms.add(norm);

    const extractedMeta = extractInlineNumbersAndDates(factText);
    const id = rawFact.id || `fact-${normalizedFacts.length + 1}`;
    normalizedFacts.push({
      id,
      fact: factText,
      who: rawFact.who || sourceEntry.publisher,
      where: rawFact.where,
      when: rawFact.when || extractedMeta.dates[0],
      date: rawFact.date || extractedMeta.dates[0],
      number: rawFact.number || extractedMeta.numbers[0],
      numbers: rawFact.numbers || (extractedMeta.numbers.length > 0 ? extractedMeta.numbers : undefined),
      quote: rawFact.quote,
      sourceId: rawFact.sourceId || sourceEntry.sourceId,
      sourceTitle: rawFact.sourceTitle || sourceEntry.title,
      sourceTier: rawFact.sourceTier || sourceEntry.tier,
      epistemicStatus:
        rawFact.epistemicStatus ||
        inferFactEpistemicStatus(factText, sourceEntry.tier, fromYoutube),
    });
  };

  // Tier-ordered ingestion:
  // 1) Official external sources
  for (const ext of input.externalSources || []) {
    if (ext.sourceKind !== "official") continue;
    const entry = sources.find((s) => s.url === ext.url || s.title === ext.title) || sources[0];
    for (const f of ext.facts || []) pushFact(f, entry, false);
    if ((!ext.facts || ext.facts.length === 0) && (ext.excerpt || ext.content)) {
      const sents = (ext.content || ext.excerpt || "")
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 20);
      sents.slice(0, 4).forEach((s) => pushFact({ fact: s, who: ext.publisher }, entry, false));
    }
  }

  // 2) Primary facts + primary article sentences
  const primaryEntry = sources.find((s) => s.sourceId === primarySourceId) || sources[0];
  for (const f of input.facts || []) {
    pushFact(f, primaryEntry, false);
  }
  if (input.sourceArticle?.content) {
    const contentSents = input.sourceArticle.content
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 22 && s.length <= 260);
    for (const s of contentSents) {
      if (normalizedFacts.length >= 14) break;
      pushFact({ fact: s, who: publisher }, primaryEntry, false);
    }
  }

  // 3) Independent corroborating external sources (press/rss)
  for (const ext of input.externalSources || []) {
    if (ext.sourceKind === "official" || ext.sourceKind === "youtube") continue;
    const entry = sources.find((s) => s.url === ext.url || s.title === ext.title) || primaryEntry;
    for (const f of ext.facts || []) pushFact(f, entry, false);
    if ((!ext.facts || ext.facts.length === 0) && (ext.excerpt || ext.content)) {
      const sents = (ext.content || ext.excerpt || "")
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 20);
      sents.slice(0, 3).forEach((s) => pushFact({ fact: s, who: ext.publisher }, entry, false));
    }
  }

  // 4) Verified YouTube claims (only explicitly verified items; never raw unverified YT claims as fact)
  if (dossier) {
    const ytEntry = sources.find((s) => s.kind === "youtube") || primaryEntry;
    for (const vc of verifiedClaims) {
      pushFact(
        {
          fact: vc.claimText,
          who: vc.speaker || dossier.channelTitle,
          when: vc.timecode,
        },
        ytEntry,
        true
      );
    }
  }

  if (normalizedFacts.length === 0) {
    pushFact({ fact: title, who: publisher }, primaryEntry, false);
  }

  const directQuotes: Array<{ quote: string; speaker?: string; channelTitle?: string }> = [];
  if (dossier && dossier.reviewed === true) {
    for (const q of dossier.directQuotes || []) {
      if (directQuotes.length >= 2) break;
      if (typeof q === "string") {
        if (!isSentenceRejected(q, rejectedNorms)) {
          directQuotes.push({ quote: q, channelTitle: dossier.channelTitle });
        }
      } else if (q?.quote && !isSentenceRejected(q.quote, rejectedNorms)) {
        directQuotes.push({
          quote: q.quote,
          speaker: q.speaker,
          channelTitle: dossier.channelTitle,
        });
      }
    }
    if (directQuotes.length === 0) {
      for (const op of opinionClaims) {
        if (directQuotes.length >= 2) break;
        if (!isSentenceRejected(op.claimText, rejectedNorms)) {
          directQuotes.push({
            quote: op.claimText,
            speaker: op.speaker || dossier.channelTitle,
            channelTitle: dossier.channelTitle,
          });
        }
      }
    }
  }

  const rawSourceText = [
    title,
    input.sourceArticle?.content || "",
    ...(input.externalSources || []).map((s) => `${s.title} ${s.excerpt || ""} ${s.content || ""}`),
    ...normalizedFacts.map((f) => `${f.fact} ${f.who || ""} ${f.where || ""} ${f.when || ""} ${f.number || ""}`),
    ...directQuotes.map((q) => [q.speaker, q.channelTitle, q.quote].filter(Boolean).join(" ")),
  ]
    .filter(Boolean)
    .join(" ");

  return {
    title,
    publisher,
    pubdate,
    isSensitive: Boolean(input.isSensitive),
    isPartialOrPaywalled: Boolean(
      input.isPartialOrPaywalled ||
        input.sourceArticle?.isPaywalled ||
        input.sourceArticle?.accessStatus === "paywalled" ||
        input.sourceArticle?.accessStatus === "partial_rss" ||
        input.sourceArticle?.extractionWarning
    ),
    sources,
    facts: normalizedFacts,
    rejectedClaims,
    verifiedClaims,
    opinionClaims,
    contradictions,
    youtubeChannelTitle: dossier?.channelTitle,
    directQuotes,
    rawSourceText,
  };
}

const URGENT_BREAKING_REGEX =
  /\b(?:interrompu[es]?|alerte|incendie|seisme|tremblement|accident|evacue[es]?|en\s+cours|ce\s+matin|cet\s+apres-midi|depuis\s+\d+\s*h|panne|effondrement|depeche|derniere\s+minute|urgence|hospitalises?|bloquee?s?)\b/i;

const STRUCTURAL_EXPLAINER_CUE_REGEX =
  /\b(?:reforme|projet\s+de\s+loi|plf|plfss|bareme|indexation|tarif\s+reglemente|mecanisme|pouvoir\s+d['’]achat|cotisation|allocation|budget|retraite|fiscalite|subvention|taux\s+directeur|inflation|transition|reglementation|financement)\b/i;

export function evaluateStoryFormatDecision(params: {
  dossier: TraceableResearchDossier;
  facts: PersistedExtractedFact[];
  causalLinks: EditorialCausalLink[];
  unknownOrDisputedCauses: string[];
  priorEventsOrDecisions: string[];
  legalOrInstitutionalContext: string[];
  contextCompleteness: "complete" | "partial" | "minimal";
  affectedGroups: EditorialImpactedGroup[];
  impactFactCount: number;
  figuresAndDeadlinesCount: number;
  overlookedGrounded: boolean;
  unconfirmedPointsCount: number;
  contradictionsCount: number;
  pendingDecisionsCount: number;
  actorsCount: number;
  selectedMode?: HybridEditorialFormatMode;
}): {
  formatDecision: StoryFormatDecision;
  explanatoryPotential: number;
  isBreakingLimitedUpdate: boolean;
} {
  const {
    dossier,
    facts,
    causalLinks,
    unknownOrDisputedCauses,
    priorEventsOrDecisions,
    legalOrInstitutionalContext,
    contextCompleteness,
    affectedGroups,
    impactFactCount,
    figuresAndDeadlinesCount,
    overlookedGrounded,
    unconfirmedPointsCount,
    contradictionsCount,
    pendingDecisionsCount,
    actorsCount,
    selectedMode = "AUTO",
  } = params;

  const corpus = normalizeText(`${dossier.title} ${facts.map((f) => f.fact).join(" ")}`);
  const hasOfficial = dossier.sources.some((s) => s.tier === "official");
  const independentSources = new Set(
    dossier.sources
      .filter((s) => s.kind !== "youtube")
      .map((s) => normalizeText(s.publisher || s.title))
      .filter(Boolean)
  );
  const independentSourceCount = Math.max(1, independentSources.size);
  const independentFactCount = facts.length;

  const verifiedCausalLinks = causalLinks.filter(
    (l) => l.status !== "disputed_or_unknown"
  );
  const verifiedCausalMechanisms = verifiedCausalLinks.length;
  const affectedGroupsCount = affectedGroups.length;

  const storyImportance = clampScore(
    (hasOfficial ? 24 : 10) +
      Math.min(20, independentSourceCount * 8) +
      Math.min(20, figuresAndDeadlinesCount * 6) +
      Math.min(18, actorsCount * 4) +
      Math.min(18, affectedGroupsCount * 9)
  );

  const hasUrgentCue = URGENT_BREAKING_REGEX.test(corpus);
  const hasStructuralCue = STRUCTURAL_EXPLAINER_CUE_REGEX.test(corpus);
  const isBreakingLimitedUpdate =
    facts.length <= 2 &&
    verifiedCausalLinks.length === 0 &&
    legalOrInstitutionalContext.length === 0 &&
    (affectedGroups.length === 0 ||
      (hasUrgentCue && affectedGroups.length <= 1 && !hasStructuralCue));

  const noveltyUrgency = clampScore(
    (hasUrgentCue ? 48 : 18) +
      (isBreakingLimitedUpdate ? 32 : facts.length <= 3 ? 16 : 0) +
      (dossier.isSensitive ? 10 : 0) -
      (hasStructuralCue ? 18 : 0)
  );

  const sourceDepthReliability = clampScore(
    (hasOfficial ? 34 : 18) +
      Math.min(26, independentSourceCount * 12) +
      Math.min(25, independentFactCount * 5) +
      (dossier.verifiedClaims.length > 0 ? 10 : 0) -
      (dossier.isPartialOrPaywalled ? 18 : 0)
  );

  const usefulContextScore = clampScore(
    (contextCompleteness === "complete"
      ? 55
      : contextCompleteness === "partial"
        ? 34
        : 8) +
      Math.min(20, priorEventsOrDecisions.length * 10) +
      Math.min(15, legalOrInstitutionalContext.length * 10) +
      (overlookedGrounded ? 15 : 0)
  );

  const explanatoryComplexity = clampScore(
    Math.min(34, verifiedCausalMechanisms * 18) +
      Math.min(24, legalOrInstitutionalContext.length * 14) +
      Math.min(18, affectedGroupsCount * 9) +
      (overlookedGrounded ? 14 : 0) +
      (hasStructuralCue ? 10 : 0)
  );

  const uncertaintyCount =
    unknownOrDisputedCauses.length + unconfirmedPointsCount + contradictionsCount;
  const uncertaintyOrContradictions = clampScore(
    Math.min(50, uncertaintyCount * 18) +
      (dossier.isPartialOrPaywalled ? 20 : 0) +
      (verifiedCausalMechanisms === 0 && causalLinks.length > 0 ? 15 : 0)
  );

  const hasSufficientFacts = independentFactCount >= 4 || (independentFactCount >= 3 && verifiedCausalMechanisms >= 1 && (affectedGroupsCount >= 1 || legalOrInstitutionalContext.length >= 1));
  const hasMechanismOrContext =
    verifiedCausalMechanisms >= 1 ||
    (legalOrInstitutionalContext.length >= 1 &&
      (priorEventsOrDecisions.length >= 1 || overlookedGrounded));
  const hasPracticalOrAnalyticalDepth =
    affectedGroupsCount >= 1 ||
    impactFactCount >= 2 ||
    overlookedGrounded ||
    (contradictionsCount >= 1 && independentFactCount >= 3);

  const explanatoryPotential = clampScore(
    (independentFactCount >= 4 ? 22 : independentFactCount * 5) +
      (verifiedCausalMechanisms > 0 ? 24 : 0) +
      (legalOrInstitutionalContext.length > 0 ? 16 : 0) +
      (priorEventsOrDecisions.length > 0 ? 8 : 0) +
      (affectedGroupsCount > 0 ? 16 : 0) +
      (overlookedGrounded ? 10 : 0) +
      (pendingDecisionsCount > 0 ? 4 : 0) -
      (isBreakingLimitedUpdate ? 25 : 0)
  );

  const editorialValueFit = clampScore(
    explanatoryPotential * 0.55 +
      explanatoryComplexity * 0.25 +
      sourceDepthReliability * 0.2 -
      (uncertaintyOrContradictions >= 55 && verifiedCausalMechanisms === 0 ? 20 : 0)
  );

  const qualifiesForExplainer =
    !isBreakingLimitedUpdate &&
    hasSufficientFacts &&
    hasMechanismOrContext &&
    hasPracticalOrAnalyticalDepth &&
    explanatoryPotential >= 56 &&
    !(noveltyUrgency >= 75 && verifiedCausalMechanisms === 0 && affectedGroupsCount < 2);

  const recommendedFormat: ResolvedStoryFormat = qualifiesForExplainer
    ? "EXPLAINER"
    : "DAILY_NEWS";
  const resolvedFormat: ResolvedStoryFormat =
    selectedMode === "AUTO" ? recommendedFormat : selectedMode;

  const criteriaSummary: string[] = [];
  if (isBreakingLimitedUpdate || independentFactCount <= 2) {
    criteriaSummary.push(
      `Nombre de faits vérifiés limité (${independentFactCount}) : format concis privilégié sans remplissage.`
    );
  } else {
    criteriaSummary.push(
      `${independentFactCount} fait(s) vérifié(s) issus de ${independentSourceCount} source(s) (${hasOfficial ? "dont source officielle" : "presse/rédaction"}).`
    );
  }
  if (verifiedCausalMechanisms > 0) {
    criteriaSummary.push(
      `${verifiedCausalMechanisms} mécanisme(s) ou explication(s) causale(s) documenté(s).`
    );
  } else if (unknownOrDisputedCauses.length > 0 || contradictionsCount > 0) {
    criteriaSummary.push(
      "Causalité incertaine ou sources divergentes : exposition prudente des limites."
    );
  } else {
    criteriaSummary.push(
      "Aucun mécanisme technique approfondi requis au-delà des faits principaux."
    );
  }
  if (affectedGroupsCount > 0) {
    criteriaSummary.push(
      `${affectedGroupsCount} groupe(s) concerné(s) identifié(s) (${affectedGroups.map((g) => g.group).slice(0, 2).join(", ")}).`
    );
  }
  if (usefulContextScore >= 34) {
    criteriaSummary.push("Repères institutionnels ou antécédents disponibles pour éclairer le sujet.");
  }

  let reason: string;
  if (recommendedFormat === "EXPLAINER") {
    const reasons: string[] = [];
    if (verifiedCausalMechanisms > 0) reasons.push("un mécanisme explicatif documenté");
    if (affectedGroupsCount >= 2) {
      reasons.push(`plusieurs publics concernés (${affectedGroupsCount})`);
    } else if (affectedGroupsCount === 1 || impactFactCount >= 1) {
      reasons.push("des conséquences concrètes chiffrées");
    }
    if (usefulContextScore >= 34) reasons.push("du contexte institutionnel vérifié");
    if (contradictionsCount > 0) reasons.push("des points de divergence à démêler");
    reason = `Décryptage recommandé : ${independentFactCount} faits sourcés permettent d'expliquer ${reasons.join(", ") || "les enjeux de fond"}.`;
  } else if (isBreakingLimitedUpdate) {
    reason =
      "Brève JT recommandée : information récente ou encore partielle, à traiter de façon directe sans spéculation.";
  } else if (storyImportance >= 60 && (!hasMechanismOrContext || !hasSufficientFacts)) {
    reason =
      "Brève JT recommandée : sujet important mais à profondeur explicative limitée — l'enjeu ne justifie pas un décryptage artificiel.";
  } else if (uncertaintyOrContradictions >= 45 && verifiedCausalMechanisms === 0) {
    reason =
      "Brève JT recommandée : causalité non établie ou en cours de vérification — priorité aux faits confirmés et aux limites.";
  } else {
    reason =
      "Brève JT recommandée : les faits essentiels et leur portée immédiate se comprennent mieux dans un format court et direct.";
  }

  const confidence = clampScore(
    recommendedFormat === "EXPLAINER"
      ? 55 + Math.min(40, explanatoryPotential - 45)
      : 58 + Math.min(38, 100 - explanatoryPotential)
  );

  const signals: StoryFormatDecisionSignals = {
    storyImportance,
    noveltyUrgency,
    sourceDepthReliability,
    independentFactCount,
    explanatoryComplexity,
    verifiedCausalMechanisms,
    affectedGroupsCount,
    uncertaintyOrContradictions,
    usefulContextScore,
    editorialValueFit,
  };

  return {
    formatDecision: {
      selectedMode,
      recommendedFormat,
      resolvedFormat,
      reason,
      criteriaSummary,
      confidence,
      signals,
    },
    explanatoryPotential,
    isBreakingLimitedUpdate,
  };
}

/**
 * Detects whether a journalist manually edited segment narration relative to the captured snapshot.
 */
export function hasManualScriptEdits(tab: Tab | undefined | null): boolean {
  if (!tab) return false;
  const segments = tab.manuscript?.segments || [];
  const baseline =
    tab.originalScriptSnapshot && tab.originalScriptSnapshot.length > 0
      ? tab.originalScriptSnapshot
      : tab.approvedScriptSnapshot;
  if (!baseline || baseline.length === 0) return false;
  if (segments.length !== baseline.length) return true;
  return segments.some((seg, idx) => {
    const currentText = (seg.text || seg.texts?.[0]?.text || "").trim();
    const baseText = (baseline[idx] || "").trim();
    return currentText !== baseText;
  });
}

/**
 * Step 2 of P3.1/P3.2: Perform Sections A–F Editorial Reasoning & Hybrid Format Decision BEFORE narration synthesis.
 */
export function analyzeEditorialResearch(
  dossier: TraceableResearchDossier,
  options: {
    durationOption?: DurationOption;
    editorialFormat?: string;
    storyFormatMode?: HybridEditorialFormatMode;
    totalWordBudget?: number;
  } = {}
): EditorialReasoningAnalysis {
  const facts = dossier.facts;
  const durationOption = options.durationOption || "standard";
  const targetBudget = options.totalWordBudget || DURATION_PRESETS[durationOption].wordBudget;

  // Score each fact to find the most important verified fact
  const scoredFacts = facts.map((f, idx) => {
    const inline = extractInlineNumbersAndDates(f.fact);
    let score = 0;
    if (f.sourceTier === "official") score += 25;
    else if (f.sourceTier === "independent_press" || f.sourceTier === "press") score += 15;
    if (f.number || (f.numbers && f.numbers.length > 0) || inline.numbers.length > 0) score += 20;
    if (f.when || f.date || inline.dates.length > 0) score += 10;
    if (f.who) score += 8;
    if (f.epistemicStatus === "confirmed_fact") score += 15;
    if (idx === 0) score += 18;
    if (!/\b(?:decoule|s['’]explique|en\s+raison\s+de|parce\s+que|coincide|reste\s+indetermine)\b/i.test(normalizeText(f.fact))) {
      score += 6;
    }
    return { fact: f, score };
  });
  scoredFacts.sort((a, b) => b.score - a.score);
  const centralFact = scoredFacts[0]?.fact || facts[0];

  // Extract verified actors / institutions
  const actorSet = new Set<string>();
  for (const f of facts) {
    if (f.who && f.who.trim() && f.who.trim().length <= 60) {
      actorSet.add(f.who.trim());
    }
    const acroMatches = f.fact.match(/\b[A-Z]{2,8}\b/g) || [];
    for (const acr of acroMatches) {
      if (OFFICIAL_INSTITUTION_REGEX.test(normalizeText(acr)) || acr.length >= 3) {
        actorSet.add(acr);
      }
    }
  }
  const actorsAndInstitutions = Array.from(actorSet).slice(0, 6);

  // Key change vs prior situation
  const changeFact =
    facts.find((f) =>
      /\b(?:passe\s+de|augmente|baisse|recule|progresse|hausse|chute|remplace|supprime|instaure|entre\s+en\s+vigueur|desormais|nouveau|nouvelle|plafond|seuil|reforme|adopte)\b/i.test(
        normalizeText(f.fact)
      )
    ) || centralFact;

  const centralIssueFact =
    facts.find((f) =>
      /\b(?:debat|tension|blocage|deficit|greve|inflation|pouvoir\s+d['’]achat|conflit|desaccord|critique|opposition|arbitrage|risque|alerte|inquietude)\b/i.test(
        normalizeText(f.fact)
      )
    ) || centralFact;

  const centralStory = {
    mainEvent: dossier.title,
    mostImportantFact: centralFact.fact,
    mostImportantFactId: centralFact.id || "fact-1",
    actorsAndInstitutions,
    centralIssueOrTension:
      centralIssueFact.fact !== centralFact.fact
        ? centralIssueFact.fact
        : `Enjeu central : ${centralFact.fact}`,
    keyChangeVsPriorSituation: changeFact.fact,
  };

  // Section B: Context & Background
  const priorEventsOrDecisions: string[] = [];
  const legalOrInstitutionalContext: string[] = [];
  const contextFactIds: string[] = [];

  for (const f of facts) {
    const clean = normalizeText(f.fact);
    if (
      /\b(?:depuis|auparavant|en\s+20\d\d|precedemment|deja|rappel|suite\s+a|apres\s+le|historique|accord\s+de|crise\s+de)\b/.test(
        clean
      )
    ) {
      priorEventsOrDecisions.push(f.fact);
      if (f.id) contextFactIds.push(f.id);
    }
    if (
      /\b(?:loi|decret|ordonnance|directive|reglement|article|projet\s+de\s+loi|plf|plfss|constitution|parlement|senat|commission|tribunal|cour|convention|statut|mecanisme|bareme|plafond|indexation|insee)\b/.test(
        clean
      )
    ) {
      legalOrInstitutionalContext.push(f.fact);
      if (f.id) contextFactIds.push(f.id);
    }
  }

  const missingContextNotes: string[] = [];
  if (priorEventsOrDecisions.length === 0 && legalOrInstitutionalContext.length === 0) {
    missingContextNotes.push(
      "Les sources fournies ne détaillent pas les antécédents ni le cadre juridique antérieur."
    );
  }
  if (dossier.isPartialOrPaywalled) {
    missingContextNotes.push(
      "Source partielle ou protégée : contexte historique potentiellement incomplet."
    );
  }

  const contextCompleteness: "complete" | "partial" | "minimal" =
    priorEventsOrDecisions.length > 0 && legalOrInstitutionalContext.length > 0
      ? "complete"
      : priorEventsOrDecisions.length > 0 || legalOrInstitutionalContext.length > 0
        ? "partial"
        : "minimal";

  const backgroundSummaryParts = [
    ...legalOrInstitutionalContext.slice(0, 1),
    ...priorEventsOrDecisions.slice(0, 1),
  ];
  const contextRequiredForComprehension =
    backgroundSummaryParts.join(" ") ||
    facts[1]?.fact ||
    "Contexte limité aux éléments immédiatement confirmés par la dépêche.";

  // Section C: Causes & Mechanisms (with strict epistemic separation)
  const causalLinks: EditorialCausalLink[] = [];
  const unknownOrDisputedCauses: string[] = [];

  const sortedFactsForCausal = [...facts].sort((a, b) => {
    const strongRe =
      /\b(?:parce\s+que|en\s+raison\s+de|a\s+cause\s+de|decoule\s+d[eu']|decoulent\s+d[eu']|indexe[es]?\s+sur|repose\s+sur|reposent\s+sur|resulte\s+d[eu']|resultent\s+d[eu']|est\s+calcule[es]?\s+sur|sont\s+calcule[es]?\s+sur|explique\s+par|alimente\s+par|mecanisme|permet\s+de)\b/;
    const aStrong = strongRe.test(normalizeText(a.fact)) ? 1 : 0;
    const bStrong = strongRe.test(normalizeText(b.fact)) ? 1 : 0;
    return bStrong - aStrong;
  });

  for (const f of sortedFactsForCausal) {
    const clean = normalizeText(f.fact);
    const hasExplicitCausalCue =
      /\b(?:parce\s+que|en\s+raison\s+de|a\s+cause\s+de|suite\s+a|sous\s+l['’]effet\s+de|provoque|entraine|explique\s+par|alimente\s+par|lie\s+a|mecanisme|fonctionne|permet\s+de|decoule\s+d[eu']|decoulent\s+d[eu']|indexe[es]?\s+sur|suit\s+l['’]evolution|repose\s+sur|reposent\s+sur|resulte\s+d[eu']|resultent\s+d[eu']|est\s+calcule[es]?\s+sur|sont\s+calcule[es]?\s+sur|reduit|alourdit|compense)\b/.test(
        clean
      );
    const hasQuantitativeIncrease =
      /\b(?:augmente|augmentent)\b/.test(clean) && !/\baugmente\s+de\s+\d/.test(clean);
    const hasCausalCue = hasExplicitCausalCue || hasQuantitativeIncrease;
    const hasCorrelationCue =
      /\b(?:coincide|en\s+parallele|simultanement|tandis\s+que|dans\s+le\s+meme\s+temps|correle)\b/.test(
        clean
      );
    const hasDisputedOrUnknownCue =
      /\b(?:causes?\s+(?:[\w'’]+\s+){0,3}(?:restent?|sont|demeurent?)?\s*inconnues?|cause\s+indeterminee|origine\s+(?:du\s+sinistre\s+)?(?:inconnue|indeterminee)|enquete\s+(?:est\s+|serait\s+)?en\s+cours|a\s+determiner|reste(?:nt)?\s+a\s+determiner|n['’]est\s+pas\s+encore\s+determinee?|ne\s+sont\s+pas\s+encore\s+determinee?s?|indeterminee?s?|conteste|contestent|diverge|divergent|sans\s+preuve|pas\s+encore\s+etabli|non\s+etabli|reste\s+a\s+expliquer)\b/.test(
        clean
      );

    if (hasDisputedOrUnknownCue) {
      unknownOrDisputedCauses.push(f.fact);
      causalLinks.push({
        label: "Explication disputée ou non confirmée",
        status: "disputed_or_unknown",
        mechanism: f.fact,
        supportingFactIds: f.id ? [f.id] : [],
        sourceIds: f.sourceId ? [f.sourceId] : [],
        attributedTo: f.who,
        isPlainExplanation: true,
      });
    } else if (hasCorrelationCue) {
      causalLinks.push({
        label: "Corrélation observée (sans causalité prouvée)",
        status: "correlation",
        mechanism: f.fact,
        supportingFactIds: f.id ? [f.id] : [],
        sourceIds: f.sourceId ? [f.sourceId] : [],
        attributedTo: f.who,
        isPlainExplanation: true,
      });
    } else if (hasCausalCue || f.epistemicStatus === "official_explanation" || f.epistemicStatus === "expert_interpretation" || f.epistemicStatus === "hypothesis") {
      const status = f.epistemicStatus || "confirmed_fact";
      const labelMap: Record<EditorialEpistemicStatus, string> = {
        confirmed_fact: "Cause ou mécanisme confirmé",
        official_explanation: "Explication officielle attribuée",
        expert_interpretation: "Interprétation d'experts attribuée",
        correlation: "Corrélation observée (sans causalité prouvée)",
        hypothesis: "Hypothèse ou scénario évoqué",
        disputed_or_unknown: "Explication disputée ou inconnue",
      };
      causalLinks.push({
        label: labelMap[status],
        status,
        mechanism: f.fact,
        supportingFactIds: f.id ? [f.id] : [],
        sourceIds: f.sourceId ? [f.sourceId] : [],
        attributedTo: f.who,
        isPlainExplanation: f.fact.split(/\s+/).length <= 28,
      });
    }
  }

  for (const contr of dossier.contradictions) {
    unknownOrDisputedCauses.push(
      `Point contesté (${contr.speaker || dossier.youtubeChannelTitle || "dossier"}) : ${contr.claimText}`
    );
  }

  const plainMechanismSummary =
    causalLinks[0]?.mechanism ||
    unknownOrDisputedCauses[0] ||
    "Les sources décrivent les faits établis sans détailler davantage le mécanisme sous-jacent.";

  // Section D: Consequences & Public Impact
  const GROUP_PATTERNS: Array<{
    regex: RegExp;
    group: string;
    impactType: EditorialImpactedGroup["impactType"];
  }> = [
    { regex: /\b(?:menages?|foyers?|consommateurs?|familles?|particuliers?)\b/i, group: "Ménages et consommateurs", impactType: "economic" },
    { regex: /\b(?:salaries?|travailleurs?|employes?|agents?\s+publics?|cheminots?|soignants?)\b/i, group: "Salariés et actifs", impactType: "social" },
    { regex: /\b(?:entreprises?|pme|artisans?|commercants?|industriels?|employeurs?)\b/i, group: "Entreprises et PME", impactType: "economic" },
    { regex: /\b(?:retraites?|seniors?|pensionnes?)\b/i, group: "Retraités", impactType: "social" },
    { regex: /\b(?:usagers?|voyageurs?|patients?|etudiants?|eleves?|parents?|locataires?|proprietaires?|automobilistes?|contribuables?|epargnants?)\b/i, group: "Usagers et citoyens concernés", impactType: "practical" },
    { regex: /\b(?:communes?|collectivites?|mairies?|hopitaux?|ecoles?|universites?)\b/i, group: "Services publics et collectivités", impactType: "institutional" },
  ];

  const affectedGroups: EditorialImpactedGroup[] = [];
  const figuresAndDeadlinesSet = new Set<string>();
  const impactFactCandidates: PersistedExtractedFact[] = [];

  for (const f of facts) {
    const clean = normalizeText(f.fact);
    if (f.number) figuresAndDeadlinesSet.add(f.number);
    if (f.when) figuresAndDeadlinesSet.add(f.when);
    (f.numbers || []).forEach((n) => figuresAndDeadlinesSet.add(n));

    let matchedGroup = false;
    for (const pat of GROUP_PATTERNS) {
      if (pat.regex.test(clean)) {
        matchedGroup = true;
        if (!affectedGroups.some((g) => g.group === pat.group)) {
          const inlineMeta = extractInlineNumbersAndDates(f.fact);
          affectedGroups.push({
            group: pat.group,
            impactType: pat.impactType,
            description: f.fact,
            supported: true,
            figuresOrDates: [...inlineMeta.numbers, ...inlineMeta.dates].slice(0, 4),
            factIds: f.id ? [f.id] : [],
            sourceIds: f.sourceId ? [f.sourceId] : [],
          });
        }
      }
    }
    if (
      matchedGroup ||
      /\b(?:facture|prix|tarif|cout|budget|pouvoir\s+d['’]achat|cotisation|allocation|impot|prime|aide|indemnite|remboursement|delai|entre\s+en\s+vigueur)\b/i.test(
        clean
      )
    ) {
      impactFactCandidates.push(f);
    }
  }

  const impactLimitationsNote =
    affectedGroups.length === 0 && impactFactCandidates.length === 0
      ? "Les sources disponibles ne précisent pas encore d'impact concret chiffré pour le public."
      : undefined;

  const mechanismToPublicImpact =
    impactFactCandidates[0]?.fact ||
    affectedGroups[0]?.description ||
    impactLimitationsNote ||
    "Impact direct non encore chiffré dans les sources disponibles.";

  // Section E: Hidden or Overlooked Dimension (strictly grounded)
  let overlookedAngleType: EditorialReasoningAnalysis["overlookedDimension"]["angleType"] =
    "none_grounded";
  let overlookedAngle: string | undefined = undefined;
  let overlookedExplanation =
    "Aucun angle secondaire supplémentaire n'est suffisamment étayé au-delà des faits principaux.";
  let overlookedFactIds: string[] = [];

  const implGapFact = facts.find((f) =>
    /\b(?:decret\s+d['’]application|sous\s+reserve|reste\s+soumis|doit\s+encore\s+etre\s+vote|en\s+attente\s+de|entree\s+en\s+vigueur\s+(?:en|a)|pas\s+encore\s+applicable|mise\s+en\s+oeuvre\s+progressive)\b/i.test(
      normalizeText(f.fact)
    )
  );
  const timeSplitFact = facts.find((f) =>
    /\b(?:a\s+court\s+terme|a\s+long\s+terme|temporaire|provisoire|jusqu['’]en|des\s+20\d\d|effet\s+differe)\b/i.test(
      normalizeText(f.fact)
    )
  );
  if (dossier.contradictions.length > 0) {
    overlookedAngleType = "claims_vs_facts_gap";
    overlookedAngle = "Écart entre déclarations et données vérifiées";
    overlookedExplanation = `Divergence documentée entre une prise de position et les sources vérifiées : ${dossier.contradictions[0].claimText}`;
  } else if (implGapFact) {
    overlookedAngleType = "announcement_vs_implementation";
    overlookedAngle = "Écart entre l'annonce et la mise en application";
    overlookedExplanation = implGapFact.fact;
    overlookedFactIds = implGapFact.id ? [implGapFact.id] : [];
  } else if (timeSplitFact) {
    overlookedAngleType = "short_vs_long_term";
    overlookedAngle = "Effet immédiat vs portée à moyen terme";
    overlookedExplanation = timeSplitFact.fact;
    overlookedFactIds = timeSplitFact.id ? [timeSplitFact.id] : [];
  } else if (facts.length >= 4 && affectedGroups.length >= 2) {
    const secondaryImpact = affectedGroups[1];
    overlookedAngleType = "indirect_consequence";
    overlookedAngle = `Effet moins visible sur ${secondaryImpact.group.toLowerCase()}`;
    overlookedExplanation = secondaryImpact.description;
    overlookedFactIds = secondaryImpact.factIds;
  }

  // Section F: Uncertainty & What Happens Next
  const unconfirmedPoints: string[] = [];
  const contradictionTexts = dossier.contradictions.map((c) => c.claimText);
  const missingEvidence: string[] = [...missingContextNotes];
  if (impactLimitationsNote) missingEvidence.push(impactLimitationsNote);
  if (dossier.isPartialOrPaywalled) {
    missingEvidence.push("L'article complet n'était pas intégralement accessible sans mur payant.");
  }

  const strongPendingDeadlines: string[] = [];
  const effectiveScheduleDeadlines: string[] = [];
  for (const f of facts) {
    const clean = normalizeText(f.fact);
    if (
      /\b(?:a\s+confirmer|pas\s+encore|incertain|en\s+attente|enquete|provisoire|pourrait|devrait|reste(?:nt)?\s+a\s+determiner|a\s+determiner|n['’]est\s+pas\s+encore\s+determinee?|ne\s+sont\s+pas\s+encore\s+determinee?s?|indeterminee?s?)\b/.test(
        clean
      )
    ) {
      unconfirmedPoints.push(f.fact);
    }
    if (
      /\b(?:vote|audience|reunion|sommet|echeance|calendrier|prevu|attendu|d['’]ici|doit\s+avoir\s+lieu|doivent\s+avoir\s+lieu|doit\s+rendre\s+ses\s+conclusions|doivent\s+rendre\s+leurs?\s+conclusions|interviendra|prochaine?\s+(?:revision|etape|echeance|audience|reunion)|clause\s+de\s+revoyure)\b/.test(
        clean
      )
    ) {
      strongPendingDeadlines.push(f.fact);
    } else if (
      f !== centralFact &&
      /\b(?:a\s+partir\s+du|(?:des|en|pour)\s+(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+202[5-9])?|en\s+202[5-9]|(?:a\s+l['’])?(?:printemps|ete|automne|hiver)\s+202[5-9])\b/.test(
        clean
      )
    ) {
      effectiveScheduleDeadlines.push(f.fact);
    }
  }
  const pendingDecisionsOrDeadlines: string[] = [
    ...strongPendingDeadlines,
    ...effectiveScheduleDeadlines,
  ];

  const nextStepsSummary =
    pendingDecisionsOrDeadlines[0] ||
    (contradictionTexts.length > 0
      ? "Plusieurs points restent contestés ou en attente de confirmation officielle."
      : "Aucune prochaine échéance chiffrée n'est précisée par les sources disponibles.");

  // Evaluate High-Value Editorial Questions
  const selectedQuestions: EditorialQuestionEvaluation[] = [
    {
      questionKey: "what_happened",
      question: "Que s'est-il passé ?",
      relevant: true,
      answered: Boolean(centralFact.fact),
      reason: "Question fondamentale de tout sujet d'actualité.",
      summary: centralFact.fact,
      factIds: centralFact.id ? [centralFact.id] : [],
    },
    {
      questionKey: "why_happened",
      question: "Pourquoi cela s'est-il produit ?",
      relevant: causalLinks.length > 0 || facts.length >= 3,
      answered: causalLinks.some((c) => c.status !== "disputed_or_unknown"),
      reason:
        causalLinks.length > 0
          ? "Des éléments causaux ou explicatifs figurent dans la recherche."
          : "Peu d'éléments causaux documentés dans cette dépêche courte.",
      summary: causalLinks[0]?.mechanism,
      factIds: causalLinks[0]?.supportingFactIds || [],
    },
    {
      questionKey: "how_mechanism_works",
      question: "Comment fonctionne le mécanisme ?",
      relevant: legalOrInstitutionalContext.length > 0 || causalLinks.length > 0,
      answered: legalOrInstitutionalContext.length > 0 || causalLinks.length > 0,
      reason:
        legalOrInstitutionalContext.length > 0
          ? "Le dispositif implique une règle ou un mécanisme institutionnel à vulgariser."
          : "Aucun mécanisme technique complexe à détailler.",
      summary: legalOrInstitutionalContext[0] || causalLinks[0]?.mechanism,
      factIds: contextFactIds.slice(0, 2),
    },
    {
      questionKey: "who_is_responsible",
      question: "Qui est responsable ou impliqué ?",
      relevant: actorsAndInstitutions.length > 0,
      answered: actorsAndInstitutions.length > 0,
      reason: "Permet d'attribuer clairement les décisions et déclarations.",
      summary: actorsAndInstitutions.join(", "),
      factIds: centralFact.id ? [centralFact.id] : [],
    },
    {
      questionKey: "who_is_affected",
      question: "Qui est concerné ?",
      relevant: affectedGroups.length > 0 || facts.length >= 3,
      answered: affectedGroups.length > 0,
      reason:
        affectedGroups.length > 0
          ? "Des groupes précis de citoyens ou d'entreprises sont identifiés."
          : "Public concerné non précisé directement dans la source.",
      summary: affectedGroups.map((g) => g.group).join(", "),
      factIds: affectedGroups.flatMap((g) => g.factIds),
    },
    {
      questionKey: "practical_change",
      question: "Qu'est-ce qui change concrètement ?",
      relevant: changeFact !== centralFact || affectedGroups.length > 0,
      answered: affectedGroups.length > 0 || figuresAndDeadlinesSet.size > 0,
      reason: "Ancre le récit sur des effets concrets vérifiables.",
      summary: mechanismToPublicImpact,
      factIds: impactFactCandidates[0]?.id ? [impactFactCandidates[0].id] : [],
    },
    {
      questionKey: "why_it_matters",
      question: "Pourquoi est-ce important ?",
      relevant: true,
      answered: Boolean(centralIssueFact.fact),
      reason: "Relie le fait brut à son enjeu collectif.",
      summary: centralIssueFact.fact,
      factIds: centralIssueFact.id ? [centralIssueFact.id] : [],
    },
    {
      questionKey: "not_immediately_obvious",
      question: "Qu'est-ce qui n'est pas immédiatement évident ?",
      relevant: overlookedAngleType !== "none_grounded",
      answered: overlookedAngleType !== "none_grounded",
      reason:
        overlookedAngleType !== "none_grounded"
          ? "Un angle nuancé (délai, écart, effet indirect) ressort des faits."
          : "Aucun sous-texte supplémentaire n'est documenté dans la source.",
      summary: overlookedAngleType !== "none_grounded" ? overlookedExplanation : undefined,
      factIds: overlookedFactIds,
    },
    {
      questionKey: "what_remains_uncertain",
      question: "Qu'est-ce qui reste incertain ?",
      relevant: unconfirmedPoints.length > 0 || contradictionTexts.length > 0 || dossier.isPartialOrPaywalled,
      answered: unconfirmedPoints.length > 0 || contradictionTexts.length > 0 || missingEvidence.length > 0,
      reason: "La transparence sur les limites de la preuve renforce la fiabilité.",
      summary: contradictionTexts[0] || unconfirmedPoints[0] || missingEvidence[0],
      factIds: [],
    },
    {
      questionKey: "what_happens_next",
      question: "Quelle est la suite ?",
      relevant: pendingDecisionsOrDeadlines.length > 0,
      answered: pendingDecisionsOrDeadlines.length > 0,
      reason:
        pendingDecisionsOrDeadlines.length > 0
          ? "Des échéances ou votes à venir figurent dans la source."
          : "Aucune échéance future documentée à ce stade.",
      summary: pendingDecisionsOrDeadlines[0],
      factIds: [],
    },
  ];

  // Determine multi-signal hybrid editorial format decision (P3.2)
  const {
    formatDecision,
    explanatoryPotential: explanatorySignalScore,
    isBreakingLimitedUpdate,
  } = evaluateStoryFormatDecision({
    dossier,
    facts,
    causalLinks,
    unknownOrDisputedCauses,
    priorEventsOrDecisions,
    legalOrInstitutionalContext,
    contextCompleteness,
    affectedGroups,
    impactFactCount: impactFactCandidates.length,
    figuresAndDeadlinesCount: figuresAndDeadlinesSet.size,
    overlookedGrounded: overlookedAngleType !== "none_grounded",
    unconfirmedPointsCount: unconfirmedPoints.length,
    contradictionsCount: contradictionTexts.length,
    pendingDecisionsCount: pendingDecisionsOrDeadlines.length,
    actorsCount: actorsAndInstitutions.length,
    selectedMode: options.storyFormatMode || "AUTO",
  });
  const recommendedFormatHint: "DAILY_NEWS" | "EXPLAINER" = formatDecision.recommendedFormat;
  const resolvedFormat: ResolvedStoryFormat = formatDecision.resolvedFormat;

  // Build deduplicated NarrativePlan genuinely adapted to resolvedFormat (DAILY_NEWS vs EXPLAINER)
  const usedFactIds = new Set<string>();
  const usedFactNorms = new Set<string>();

  const markFactUsed = (f?: PersistedExtractedFact) => {
    if (!f) return;
    if (f.id) usedFactIds.add(f.id);
    const n = normalizeText(f.fact);
    if (n) usedFactNorms.add(n);
  };

  const isFactUnused = (f?: PersistedExtractedFact): boolean => {
    if (!f) return false;
    if (f.id && usedFactIds.has(f.id)) return false;
    const n = normalizeText(f.fact);
    if (n && usedFactNorms.has(n)) return false;
    return true;
  };

  const isTextUnused = (text?: string): boolean => {
    const n = normalizeText(text || "");
    return Boolean(n) && !usedFactNorms.has(n);
  };

  const pickUnusedFact = (
    preferred?: PersistedExtractedFact | Array<PersistedExtractedFact | undefined>
  ): PersistedExtractedFact => {
    const candidates = Array.isArray(preferred) ? preferred : [preferred];
    for (const cand of candidates) {
      if (cand && isFactUnused(cand)) {
        markFactUsed(cand);
        return cand;
      }
    }
    const unused = facts.find((f) => isFactUnused(f));
    if (unused) {
      markFactUsed(unused);
      return unused;
    }
    return candidates.find(Boolean) || centralFact;
  };

  // 1) HOOK
  const hookFact = centralFact;
  markFactUsed(hookFact);

  // 2) WHAT_HAPPENED (prefer distinct non-causal, non-impact, non-pending fact; otherwise state centralFact in full while HOOK teasers it)
  const causalFactTextSet = new Set(causalLinks.map((c) => normalizeText(c.mechanism)));
  const impactFactTextSet = new Set(impactFactCandidates.map((f) => normalizeText(f.fact)));
  const pendingFactTextSet = new Set(pendingDecisionsOrDeadlines.map((p) => normalizeText(p)));
  const unknownCauseTextSet = new Set(unknownOrDisputedCauses.map((u) => normalizeText(u)));
  const nonHookNonCausalFact = facts.find(
    (f) =>
      isFactUnused(f) &&
      f.fact.trim().split(/\s+/).length >= 6 &&
      isCompleteFrenchSentence(f.fact) &&
      !causalFactTextSet.has(normalizeText(f.fact)) &&
      !impactFactTextSet.has(normalizeText(f.fact)) &&
      !pendingFactTextSet.has(normalizeText(f.fact)) &&
      !unknownCauseTextSet.has(normalizeText(f.fact))
  );
  const whatHappenedFact = nonHookNonCausalFact
    ? pickUnusedFact([nonHookNonCausalFact])
    : centralFact;

  // 3) WHY_HOW (prefer unused causal link / mechanism or legal/historical context)
  const unusedCausalLink = causalLinks.find((c) => isTextUnused(c.mechanism));
  const causalUnusedFact = facts.find(
    (f) => isFactUnused(f) && causalLinks.some((c) => c.mechanism === f.fact)
  );
  const contextUnusedFact = facts.find(
    (f) =>
      isFactUnused(f) &&
      (legalOrInstitutionalContext.includes(f.fact) || priorEventsOrDecisions.includes(f.fact))
  );
  const unusedContextText =
    legalOrInstitutionalContext.find((t) => isTextUnused(t)) ||
    priorEventsOrDecisions.find((t) => isTextUnused(t)) ||
    unknownOrDisputedCauses.find((u) => isTextUnused(u));
  const whyHowHasUnused = Boolean(unusedCausalLink || causalUnusedFact || contextUnusedFact || unusedContextText);
  const whyHowFact = whyHowHasUnused ? pickUnusedFact([causalUnusedFact, contextUnusedFact]) : centralFact;
  const rawWhyHowText =
    unusedCausalLink?.mechanism ||
    unusedContextText ||
    (whyHowHasUnused ? whyHowFact.fact : undefined) ||
    unknownOrDisputedCauses.find((u) => isTextUnused(u));
  const hasGroundedWhyHow = Boolean(
    rawWhyHowText &&
      (causalLinks.length > 0 ||
        legalOrInstitutionalContext.length > 0 ||
        priorEventsOrDecisions.length > 0 ||
        unknownOrDisputedCauses.length > 0)
  );
  const whyHowSummary = rawWhyHowText || "";
  if (hasGroundedWhyHow && rawWhyHowText) {
    usedFactNorms.add(normalizeText(rawWhyHowText));
  }

  // 4) CONCRETE_IMPACT (prefer unused impact fact / affected group before falling back)
  const unusedImpactCandidate = impactFactCandidates.find((f) => isFactUnused(f));
  const unusedAffectedFact = facts.find(
    (f) => isFactUnused(f) && affectedGroups.some((g) => g.description === f.fact)
  );
  const hasAnyUnusedImpact = Boolean(
    unusedImpactCandidate ||
      unusedAffectedFact ||
      (isTextUnused(mechanismToPublicImpact) &&
        !mechanismToPublicImpact.startsWith("Les sources disponibles") &&
        !mechanismToPublicImpact.startsWith("Impact direct non"))
  );
  const impactFact = hasAnyUnusedImpact
    ? pickUnusedFact([unusedImpactCandidate, unusedAffectedFact])
    : centralFact;
  const rawImpactText =
    unusedImpactCandidate?.fact ||
    unusedAffectedFact?.fact ||
    (hasAnyUnusedImpact &&
    impactFact !== hookFact &&
    impactFact !== whatHappenedFact &&
    impactFact !== whyHowFact
      ? impactFact.fact
      : undefined) ||
    (isTextUnused(mechanismToPublicImpact) &&
    !mechanismToPublicImpact.startsWith("Les sources disponibles") &&
    !mechanismToPublicImpact.startsWith("Impact direct non")
      ? mechanismToPublicImpact
      : undefined) ||
    (overlookedAngleType !== "none_grounded" && isTextUnused(overlookedExplanation)
      ? overlookedExplanation
      : undefined);
  const hasGroundedImpact = Boolean(rawImpactText);
  const impactSummary = rawImpactText || "";
  if (hasGroundedImpact && rawImpactText) {
    usedFactNorms.add(normalizeText(rawImpactText));
  }

  // 5) WHAT_HAPPENS_NEXT (prefer unused pending decision, unconfirmed point, or overlooked dimension)
  const nextPendingFact = facts.find(
    (f) => isFactUnused(f) && pendingDecisionsOrDeadlines.includes(f.fact)
  );
  const nextUnconfirmedFact = facts.find(
    (f) => isFactUnused(f) && unconfirmedPoints.includes(f.fact)
  );
  const nextOverlookedFact = facts.find(
    (f) => isFactUnused(f) && f.fact === overlookedExplanation
  );
  const unusedPendingText = pendingDecisionsOrDeadlines.find((p) => isTextUnused(p));
  const unusedUnconfirmedText = unconfirmedPoints.find((u) => isTextUnused(u));
  const unusedOverlookedText =
    overlookedAngleType !== "none_grounded" && isTextUnused(overlookedExplanation)
      ? overlookedExplanation
      : undefined;
  const hasUnusedNextSignal = Boolean(
    nextPendingFact ||
      nextUnconfirmedFact ||
      nextOverlookedFact ||
      unusedPendingText ||
      unusedUnconfirmedText ||
      unusedOverlookedText ||
      contradictionTexts.length > 0
  );
  const nextFact = hasUnusedNextSignal
    ? pickUnusedFact([nextPendingFact, nextUnconfirmedFact, nextOverlookedFact])
    : centralFact;
  const rawNextText =
    unusedPendingText ||
    unusedUnconfirmedText ||
    unusedOverlookedText ||
    (contradictionTexts.length > 0 ? contradictionTexts[0] : undefined) ||
    (hasUnusedNextSignal &&
    nextFact !== hookFact &&
    nextFact !== whatHappenedFact &&
    nextFact !== whyHowFact &&
    nextFact !== impactFact
      ? nextFact.fact
      : undefined) ||
    pendingDecisionsOrDeadlines.find(
      (p) =>
        isTextUnused(p) &&
        p !== hookFact.fact &&
        p !== whatHappenedFact.fact
    );
  const hasGroundedNext = Boolean(rawNextText);
  const nextSummary =
    rawNextText ||
    (overlookedAngleType !== "none_grounded" && isTextUnused(overlookedExplanation)
      ? overlookedExplanation
      : "") ||
    pendingDecisionsOrDeadlines.find((p) => isTextUnused(p)) ||
    "";
  if (hasGroundedNext && rawNextText) {
    usedFactNorms.add(normalizeText(rawNextText));
  }

  // Build up to 3 distinct fact-grounded hook angles (magnitude, impact, attribution/causal) — zero generic padding
  const hookAngles: string[] = [];
  const pushHookAngle = (raw: string, similarityCutoff = 0.78) => {
    const cleaned = composeNaturalSpokenBeat([raw], 15, { maxSentenceWords: 15 });
    if (!cleaned || !isCompleteFrenchSentence(cleaned)) return;
    const normCleaned = normalizeText(cleaned);
    if (!normCleaned) return;
    if (hookAngles.some((existing) => normalizeText(existing) === normCleaned)) return;
    if (!hookAngles.some((existing) => computeJaccardOverlap(existing, cleaned) >= similarityCutoff)) {
      hookAngles.push(cleaned);
    }
  };

  // Angle 1: Magnitude / figure or headline fact
  const numericFact = facts.find((f) => Boolean(f.number || /\d/.test(f.fact)));
  pushHookAngle((numericFact || hookFact).fact);
  if (numericFact && numericFact !== hookFact) {
    pushHookAngle(hookFact.fact);
  }

  // Angle 2: Direct impact / affected group
  if (impactFact && impactFact.id !== hookFact.id) {
    pushHookAngle(impactFact.fact);
  } else if (impactFactCandidates[1]) {
    pushHookAngle(impactFactCandidates[1].fact);
  } else if (affectedGroups[0]?.description) {
    pushHookAngle(affectedGroups[0].description);
  } else if (impactFactCandidates[0]) {
    pushHookAngle(impactFactCandidates[0].fact);
  }

  // Angle 3: Causal / overlooked / attribution / deadline / other verified fact
  if (causalLinks[0]) {
    pushHookAngle(causalLinks[0].mechanism);
  } else if (overlookedAngleType !== "none_grounded") {
    pushHookAngle(overlookedExplanation);
  } else if (whatHappenedFact && whatHappenedFact !== hookFact) {
    pushHookAngle(whatHappenedFact.fact);
  } else if (pendingDecisionsOrDeadlines[0]) {
    pushHookAngle(pendingDecisionsOrDeadlines[0]);
  }
  for (const f of facts) {
    if (hookAngles.length >= 3) break;
    pushHookAngle(f.fact);
  }

  // On sparse fixtures (< 3 distinct facts), derive grounded phrasings from verified facts/metadata (never generic boilerplate)
  if (hookAngles.length < 3) {
    const safeTitle = extractSafeTopicTitle(dossier.title);
    if (safeTitle) {
      pushHookAngle(safeTitle, 0.92);
    }
    for (const f of facts) {
      if (hookAngles.length >= 3) break;
      const base = (f.fact || "").trim();
      if (!base) continue;
      if (f.who && !normalizeText(base).includes(normalizeText(f.who))) {
        pushHookAngle(
          `Selon ${f.who}, ${base.charAt(0).toLowerCase()}${base.slice(1)}`,
          0.92
        );
      }
      if (hookAngles.length < 3 && f.number && safeTitle) {
        pushHookAngle(`${safeTitle} : ${f.number}.`, 0.92);
      }
      if (hookAngles.length < 3) {
        const shortClause = trimFrenchSentenceSafely(base, 9, {
          softSlack: 2,
          minWords: 4,
        });
        if (shortClause) {
          pushHookAngle(shortClause, 0.92);
        }
      }
      if (hookAngles.length < 3 && dossier.publisher && !normalizeText(base).includes(normalizeText(dossier.publisher))) {
        pushHookAngle(
          `D'après ${dossier.publisher}, ${base.charAt(0).toLowerCase()}${base.slice(1)}`,
          0.95
        );
      }
    }
  }

  const preset = DURATION_PRESETS[durationOption];
  const scale = targetBudget / Math.max(1, preset.wordBudget);
  const w = (n: number) => Math.max(10, Math.round(n * scale));

  // If WHAT_HAPPENED states centralFact in full, make HOOK a non-overlapping teaser (< 0.72 Jaccard)
  let hookBeatSummary = hookAngles[0] || hookFact.fact;
  const sameHookAndWhatFact =
    whatHappenedFact === hookFact ||
    normalizeText(whatHappenedFact.fact) === normalizeText(hookBeatSummary) ||
    computeJaccardOverlap(hookBeatSummary, whatHappenedFact.fact) >= 0.72;
  if (sameHookAndWhatFact) {
    const safeTitle = extractSafeTopicTitle(dossier.title);
    const teaserCandidates = [
      composeNaturalSpokenBeat([safeTitle], 12, { maxSentenceWords: 12 }),
      trimFrenchSentenceSafely(hookFact.fact, 8, { softSlack: 2, minWords: 4 }),
      hookFact.number && safeTitle
        ? composeNaturalSpokenBeat([`${safeTitle} : ${hookFact.number}.`], 12, { maxSentenceWords: 12 })
        : "",
    ].filter((c): c is string => Boolean(c && isCompleteFrenchSentence(c)));
    const nonOverlappingTeaser = teaserCandidates.find(
      (c) =>
        normalizeText(c) !== normalizeText(whatHappenedFact.fact) &&
        computeJaccardOverlap(c, whatHappenedFact.fact) < 0.72
    );
    if (nonOverlappingTeaser) {
      hookBeatSummary = nonOverlappingTeaser;
    }
  }
  const canIncludeWhatHappened =
    whatHappenedFact !== hookFact
      ? computeJaccardOverlap(hookBeatSummary, whatHappenedFact.fact) < 0.72
      : normalizeText(hookBeatSummary) !== normalizeText(whatHappenedFact.fact) &&
        computeJaccardOverlap(hookBeatSummary, whatHappenedFact.fact) < 0.72;

  const enrichBeatWithCue = (beat: EditorialNarrativeBeatPlan): EditorialNarrativeBeatPlan => ({
    ...beat,
    directorCue: buildDirectorCueForSegment({
      segmentText: beat.summary,
      role: beat.role,
      factIds: beat.factIds,
      sourceIds: beat.sourceIds,
      dossier,
      facts,
    }),
  });

  const plannedBeats: EditorialNarrativeBeatPlan[] = [];
  if (resolvedFormat === "DAILY_NEWS") {
    // Concise, direct JT structure: Hook + Core Facts + immediate relevance / uncertainty if grounded (never pad artificial WHY_HOW)
    plannedBeats.push(
      enrichBeatWithCue({
        role: "HOOK",
        label: "Accroche directe",
        summary: hookBeatSummary,
        targetWords: Math.min(14, w(13)),
        factIds: hookFact.id ? [hookFact.id] : [],
        sourceIds: hookFact.sourceId ? [hookFact.sourceId] : [],
      })
    );
    if (canIncludeWhatHappened) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "WHAT_HAPPENED",
          label: "Faits essentiels",
          summary: whatHappenedFact.fact,
          targetWords: w(Math.max(16, Math.round(preset.sectionsBudget.faits_cles * 0.5))),
          factIds: whatHappenedFact.id ? [whatHappenedFact.id] : [],
          sourceIds: whatHappenedFact.sourceId ? [whatHappenedFact.sourceId] : [],
        })
      );
    }
    if (hasGroundedImpact && impactSummary) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "CONCRETE_IMPACT",
          label: "Portée immédiate",
          summary: impactSummary,
          targetWords: w(Math.max(14, Math.round(preset.sectionsBudget.impact * 0.75))),
          factIds: impactFact.id ? [impactFact.id] : [],
          sourceIds: impactFact.sourceId ? [impactFact.sourceId] : [],
        })
      );
    }
    if (
      hasGroundedNext ||
      unknownOrDisputedCauses.length > 0 ||
      unconfirmedPoints.length > 0 ||
      contradictionTexts.length > 0
    ) {
      const dailyNextText =
        (hasGroundedNext && nextSummary ? nextSummary : undefined) ||
        unknownOrDisputedCauses.find((u) => isTextUnused(u)) ||
        unconfirmedPoints.find((u) => isTextUnused(u)) ||
        contradictionTexts[0] ||
        "";
      if (dailyNextText && computeJaccardOverlap(dailyNextText, hookBeatSummary) < 0.72) {
        plannedBeats.push(
          enrichBeatWithCue({
            role: "WHAT_HAPPENS_NEXT",
            label: dossier.isSensitive || unconfirmedPoints.length > 0 ? "Incertitudes & suivi" : "Prochaine étape",
            summary: dailyNextText,
            targetWords: w(Math.max(12, Math.round(preset.sectionsBudget.suite * 0.8))),
            factIds: nextFact.id ? [nextFact.id] : [],
            sourceIds: nextFact.sourceId ? [nextFact.sourceId] : [],
            uncertaintyNote: unconfirmedPoints[0] || contradictionTexts[0],
          })
        );
      }
    }
  } else {
    // EXPLAINER structure: Editorial angle + Facts + Context/Mechanisms + Impact + Next steps (omits genuinely unsupported sections rather than padding filler)
    plannedBeats.push(
      enrichBeatWithCue({
        role: "HOOK",
        label: "Angle éditorial",
        summary: hookBeatSummary,
        targetWords: w(15),
        factIds: hookFact.id ? [hookFact.id] : [],
        sourceIds: hookFact.sourceId ? [hookFact.sourceId] : [],
      })
    );
    if (canIncludeWhatHappened) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "WHAT_HAPPENED",
          label: "Faits établis",
          summary: whatHappenedFact.fact,
          targetWords: w(Math.max(18, Math.round(preset.sectionsBudget.faits_cles * 0.6))),
          factIds: whatHappenedFact.id ? [whatHappenedFact.id] : [],
          sourceIds: whatHappenedFact.sourceId ? [whatHappenedFact.sourceId] : [],
        })
      );
    }
    if (hasGroundedWhyHow && whyHowSummary) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "WHY_HOW",
          label: "Contexte & mécanismes",
          summary: whyHowSummary,
          targetWords: w(Math.max(20, preset.sectionsBudget.contexte)),
          factIds: Array.from(
            new Set([
              ...(whyHowFact.id ? [whyHowFact.id] : []),
              ...((causalLinks.find((c) => c.mechanism === whyHowSummary)?.supportingFactIds) || []),
            ])
          ),
          sourceIds: Array.from(
            new Set([
              ...(whyHowFact.sourceId ? [whyHowFact.sourceId] : []),
              ...((causalLinks.find((c) => c.mechanism === whyHowSummary)?.sourceIds) || []),
            ])
          ),
          uncertaintyNote: unknownOrDisputedCauses[0],
        })
      );
    }
    if (hasGroundedImpact && impactSummary) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "CONCRETE_IMPACT",
          label: "Impact concret",
          summary: impactSummary,
          targetWords: w(Math.max(18, preset.sectionsBudget.impact)),
          factIds: impactFact.id ? [impactFact.id] : [],
          sourceIds: impactFact.sourceId ? [impactFact.sourceId] : [],
        })
      );
    }
    if (hasGroundedNext && nextSummary) {
      plannedBeats.push(
        enrichBeatWithCue({
          role: "WHAT_HAPPENS_NEXT",
          label: dossier.isSensitive ? "Suivi & limites" : "Suite & enjeux",
          summary: nextSummary,
          targetWords: w(Math.max(14, preset.sectionsBudget.suite)),
          factIds: nextFact.id ? [nextFact.id] : [],
          sourceIds: nextFact.sourceId ? [nextFact.sourceId] : [],
          uncertaintyNote: unconfirmedPoints[0] || contradictionTexts[0],
        })
      );
    }
  }

  const evidenceGaps = Array.from(
    new Set([
      ...missingEvidence,
      ...(causalLinks.length === 0 ? ["Mécanisme causal non détaillé dans les sources."] : []),
      ...(contradictionTexts.length > 0 ? ["Contradictions relevées entre sources à expliciter."] : []),
    ])
  );

  return {
    centralStory,
    background: {
      priorEventsOrDecisions: priorEventsOrDecisions.slice(0, 4),
      legalOrInstitutionalContext: legalOrInstitutionalContext.slice(0, 4),
      contextRequiredForComprehension,
      contextCompleteness,
      missingContextNotes,
    },
    causalAnalysis: {
      links: causalLinks.slice(0, 5),
      unknownOrDisputedCauses: Array.from(new Set(unknownOrDisputedCauses)).slice(0, 4),
      plainMechanismSummary,
    },
    consequencesAndImpact: {
      affectedGroups,
      figuresAndDeadlines: Array.from(figuresAndDeadlinesSet).slice(0, 8),
      mechanismToPublicImpact,
      ...(impactLimitationsNote ? { impactLimitationsNote } : {}),
    },
    overlookedDimension: {
      ...(overlookedAngle ? { angle: overlookedAngle } : {}),
      angleType: overlookedAngleType,
      explanation: overlookedExplanation,
      factIds: overlookedFactIds,
      grounded: overlookedAngleType !== "none_grounded",
    },
    uncertaintyAndNextSteps: {
      unconfirmedPoints: unconfirmedPoints.slice(0, 4),
      contradictions: contradictionTexts.slice(0, 4),
      missingEvidence: missingEvidence.slice(0, 4),
      pendingDecisionsOrDeadlines: pendingDecisionsOrDeadlines.slice(0, 4),
      nextStepsSummary,
    },
    selectedQuestions,
    narrativePlan: {
      recommendedAngle:
        overlookedAngle ||
        (affectedGroups[0]
          ? `${centralStory.mainEvent} — portée pour ${affectedGroups[0].group.toLowerCase()}`
          : centralStory.centralIssueOrTension),
      recommendedFormatHint,
      explanatoryPotential: explanatorySignalScore,
      isBreakingLimitedUpdate,
      formatDecision,
      beats: plannedBeats,
      hookAngles: hookAngles.slice(0, 3),
    },
    evidenceGaps,
    traceableFacts: facts,
  };
}

/**
 * Detects repetitive or near-duplicate narration segments across beats.
 */
export function detectCrossBeatRepetition(segments: SegmentType[]): Array<{
  segmentIndexA: number;
  segmentIndexB: number;
  similarity: number;
  excerpt: string;
}> {
  const texts = segments.map((s) => (s.text || s.texts?.[0]?.text || "").trim());
  const duplicates: Array<{
    segmentIndexA: number;
    segmentIndexB: number;
    similarity: number;
    excerpt: string;
  }> = [];

  for (let i = 0; i < texts.length; i++) {
    if (!texts[i] || texts[i].split(/\s+/).length < 4) continue;
    for (let j = i + 1; j < texts.length; j++) {
      if (!texts[j] || texts[j].split(/\s+/).length < 4) continue;
      const jaccardSim = computeJaccardOverlap(texts[i], texts[j]);
      const contentOverlap = computeContentWordOverlap(texts[i], texts[j]);
      const redundant =
        jaccardSim >= 0.5 ||
        isRedundantEditorialText(texts[i], texts[j], {
          overlapThreshold: 0.5,
          ngramSize: 6,
        });
      if (redundant) {
        const sim = Math.max(jaccardSim, contentOverlap);
        duplicates.push({
          segmentIndexA: i,
          segmentIndexB: j,
          similarity: Math.round(sim * 100) / 100,
          excerpt: texts[j].slice(0, 72),
        });
      }
    }
  }
  return duplicates;
}

/**
 * Step 3 of P3.1: Editorial Value Assessment Layer scoring script against EditorialReasoningAnalysis & sources.
 */
export function evaluateEditorialValue(params: {
  segments: SegmentType[];
  reasoning: EditorialReasoningAnalysis;
  sourceArticle?: ArticleSourceData;
  scriptQuality?: ScriptQualityCheck;
  rejectedClaims?: DossierClaimEntry[];
  directQuotes?: Array<{ quote: string; speaker?: string; channelTitle?: string }>;
  targetDurationSec?: number;
  broadcastStyle?: string;
  sourceCount?: number;
}): EditorialValueAssessment {
  const {
    segments,
    reasoning,
    sourceArticle,
    scriptQuality,
    rejectedClaims = [],
    directQuotes = [],
    targetDurationSec,
    broadcastStyle,
    sourceCount,
  } = params;
  const segTexts = segments.map((s) => (s.text || s.texts?.[0]?.text || "").trim()).filter(Boolean);
  const fullScript = segTexts.join(" ");
  const fullClean = normalizeText(fullScript);

  const quoteVerificationFacts: PersistedExtractedFact[] = [
    ...reasoning.traceableFacts,
    ...directQuotes.map((q, idx) => ({
      id: `quote-ctx-${idx + 1}`,
      fact: q.quote,
      who: q.speaker || q.channelTitle,
      quote: q.quote,
    })),
  ];

  const verificationReport = verifyScriptAgainstSource(
    segments,
    sourceArticle,
    quoteVerificationFacts
  );
  const unsupportedAlerts = verificationReport.alerts.filter((a) => a.severity === "warning");

  const missingInformation: string[] = [];
  const unsupportedInformation: string[] = unsupportedAlerts.map(
    (a) => `Séquence ${a.segmentIndex} : ${a.explanation}`
  );
  const unnecessaryInformation: string[] = [];
  const repetitiveInformation: string[] = [];
  const usefulExplanatoryInformation: string[] = [];

  // Check rejected claim leaks
  for (const rej of rejectedClaims) {
    const normRej = normalizeText(rej.claimText);
    if (normRej.length >= 10 && fullClean.includes(normRej)) {
      unsupportedInformation.push(`Affirmation rejetée présente dans le script : "${rej.claimText}".`);
    }
  }

  // Check robotic greetings / filler / clickbait
  segTexts.forEach((txt, idx) => {
    const clean = normalizeText(txt);
    if (ROBOTIC_INTRO_REGEX.test(clean)) {
      unnecessaryInformation.push(`Séquence ${idx + 1} : formule d'ouverture robotique.`);
    }
    if (FILLER_REGEX.test(clean)) {
      unnecessaryInformation.push(`Séquence ${idx + 1} : transition creuse ou administrative.`);
    }
    if (GENERIC_EDITORIAL_FILLER_REGEX.test(clean)) {
      unnecessaryInformation.push(
        `Séquence ${idx + 1} : formule de remplissage générique sans fait nouveau.`
      );
    }
    if (CLICKBAIT_REGEX.test(clean)) {
      unnecessaryInformation.push(`Séquence ${idx + 1} : formule sensationnaliste.`);
    }
  });

  // Check cross-beat repetition
  const reps = detectCrossBeatRepetition(segments);
  for (const r of reps) {
    repetitiveInformation.push(
      `Répétition entre séquence ${r.segmentIndexA + 1} et ${r.segmentIndexB + 1} (${Math.round(r.similarity * 100)}%) : "${r.excerpt}".`
    );
  }

  // Check whether available explanatory elements from reasoning were included
  const scriptTokenSet = new Set(tokenizeSignificant(fullScript));
  const coversFact = (factText: string) => {
    const toks = tokenizeSignificant(factText);
    if (toks.length === 0) return false;
    const matched = toks.filter((t) => scriptTokenSet.has(t)).length;
    return matched >= Math.min(2, toks.length);
  };

  if (coversFact(reasoning.centralStory.mostImportantFact)) {
    usefulExplanatoryInformation.push("Fait central vérifié mis en avant dès l'ouverture.");
  } else {
    missingInformation.push("Le fait central principal identifié par le raisonnement n'apparaît pas clairement.");
  }

  const hasContextMaterial =
    reasoning.background.priorEventsOrDecisions.length > 0 ||
    reasoning.background.legalOrInstitutionalContext.length > 0;
  if (hasContextMaterial) {
    const contextHit = [
      ...reasoning.background.legalOrInstitutionalContext,
      ...reasoning.background.priorEventsOrDecisions,
    ].some((c) => coversFact(c));
    if (contextHit) {
      usefulExplanatoryInformation.push("Contexte institutionnel ou historique intégré pour éclairer le sujet.");
    } else {
      missingInformation.push("Des repères de contexte disponibles dans les sources ne sont pas mobilisés dans le script.");
    }
  } else {
    missingInformation.push(...reasoning.background.missingContextNotes);
  }

  const hasCausalMaterial = reasoning.causalAnalysis.links.length > 0;
  if (hasCausalMaterial) {
    const causalHit = reasoning.causalAnalysis.links.some((l) => coversFact(l.mechanism));
    if (causalHit) {
      usefulExplanatoryInformation.push("Causes ou mécanismes expliqués en conservant leur statut de certitude.");
    } else {
      missingInformation.push("Les explications causales disponibles dans la recherche sont absentes du script.");
    }
  }

  const hasImpactMaterial = reasoning.consequencesAndImpact.affectedGroups.length > 0;
  if (hasImpactMaterial) {
    const impactHit = reasoning.consequencesAndImpact.affectedGroups.some((g) =>
      coversFact(g.description)
    );
    if (impactHit) {
      usefulExplanatoryInformation.push("Publics concernés et retombées concrètes identifiés avec chiffres/dates.");
    } else {
      missingInformation.push("Les publics directement concernés identifiés dans les sources manquent au script.");
    }
  }

  if (reasoning.overlookedDimension.grounded && coversFact(reasoning.overlookedDimension.explanation)) {
    usefulExplanatoryInformation.push(
      `Angle analytique nuancé : ${reasoning.overlookedDimension.angle || "dimension moins visible"}.`
    );
  }

  // Score the 7 dimensions cleanly
  const informationValue = clampScore(
    (coversFact(reasoning.centralStory.mostImportantFact) ? 55 : 25) +
      Math.min(30, (reasoning.consequencesAndImpact.figuresAndDeadlines.length || 0) * 8) +
      Math.min(15, reasoning.traceableFacts.length * 3) -
      repetitiveInformation.length * 12
  );

  const contextualValue = clampScore(
    hasContextMaterial
      ? reasoning.background.contextCompleteness === "complete"
        ? 88
        : 72
      : reasoning.narrativePlan.isBreakingLimitedUpdate
        ? 55
        : 45
  );

  const explanatoryValue = clampScore(
    hasCausalMaterial
      ? reasoning.causalAnalysis.links.some((l) => coversFact(l.mechanism))
        ? 88
        : 52
      : reasoning.narrativePlan.isBreakingLimitedUpdate
        ? 55
        : 48
  );

  const practicalValue = clampScore(
    hasImpactMaterial
      ? reasoning.consequencesAndImpact.affectedGroups.some((g) => coversFact(g.description))
        ? 88
        : 52
      : reasoning.consequencesAndImpact.figuresAndDeadlines.length > 0
        ? 68
        : 50
  );

  const analyticalValue = clampScore(
    45 +
      (reasoning.overlookedDimension.grounded ? 25 : 0) +
      (reasoning.uncertaintyAndNextSteps.contradictions.length > 0 ||
      reasoning.uncertaintyAndNextSteps.unconfirmedPoints.length > 0
        ? 15
        : 0) +
      (reasoning.causalAnalysis.links.some(
        (l) => l.status === "correlation" || l.status === "hypothesis" || l.status === "official_explanation"
      )
        ? 15
        : 0)
  );

  const clarity = clampScore(
    (scriptQuality?.readability ?? 85) -
      unnecessaryInformation.length * 14 -
      repetitiveInformation.length * 10
  );

  const evidenceQuality = clampScore(
    95 -
      unsupportedInformation.length * 22 -
      (reasoning.evidenceGaps.length > 0 ? 10 : 0) -
      (sourceArticle?.isPaywalled ? 10 : 0)
  );

  // LOT-D: duration shortfall & single-source ONE_MINUTE_BRIEF penalties
  const totalWords = fullScript.split(/\s+/).filter(Boolean).length;
  const isOneMinuteBrief = broadcastStyle === "ONE_MINUTE_BRIEF";
  const resolvedTargetSec =
    typeof targetDurationSec === "number" && targetDurationSec > 0
      ? targetDurationSec
      : isOneMinuteBrief
        ? 60
        : undefined;
  const estimatedDurationSec = totalWords / 2.4;
  const durationShortfallPenalty =
    resolvedTargetSec && estimatedDurationSec < resolvedTargetSec - 8
      ? Math.round(
          Math.max(0, Math.min(1, (resolvedTargetSec - estimatedDurationSec) / resolvedTargetSec)) *
            45
        )
      : 0;
  const hasSingleSourceBrief =
    typeof sourceCount === "number" &&
    sourceCount <= 1 &&
    (isOneMinuteBrief || (resolvedTargetSec !== undefined && resolvedTargetSec >= 50));
  const singleSourcePenalty = hasSingleSourceBrief ? 10 : 0;
  const boilerplatePenalty = unnecessaryInformation.filter((u) =>
    u.includes("remplissage générique")
  ).length * 10;

  const overallScore = clampScore(
    (informationValue +
      contextualValue +
      explanatoryValue +
      practicalValue +
      analyticalValue +
      clarity +
      evidenceQuality) /
      7 -
      durationShortfallPenalty -
      singleSourcePenalty -
      boilerplatePenalty
  );

  const depthClassification: EditorialValueAssessment["depthClassification"] =
    reasoning.narrativePlan.isBreakingLimitedUpdate
      ? "short_update_limited_depth"
      : reasoning.narrativePlan.explanatoryPotential >= 60
        ? "deep_explainer"
        : "standard_brief";

  const warnings: string[] = [];
  if (durationShortfallPenalty > 0 && resolvedTargetSec) {
    warnings.push(
      `Durée estimée nettement inférieure à la cible (~${Math.round(estimatedDurationSec)} s pour ${totalWords} mots, cible ${resolvedTargetSec} s). Enrichissez avec des sources secondaires vérifiées.`
    );
  }
  if (singleSourcePenalty > 0) {
    warnings.push(
      "Source unique détectée pour un format 60 s : ajoutez des sources indépendantes (avis & réactions sourcés)."
    );
  }
  if (reasoning.narrativePlan.isBreakingLimitedUpdate) {
    warnings.push(
      "Brève d'actualité courte : les sources disponibles ne permettent pas encore une analyse causale approfondie."
    );
  }
  if (unsupportedInformation.length > 0) {
    warnings.push(...unsupportedInformation.slice(0, 3));
  }
  if (repetitiveInformation.length > 0) {
    warnings.push(...repetitiveInformation.slice(0, 2));
  }
  if (unnecessaryInformation.length > 0) {
    warnings.push(...unnecessaryInformation.slice(0, 2));
  }
  if (reasoning.background.missingContextNotes.length > 0 && !reasoning.narrativePlan.isBreakingLimitedUpdate) {
    warnings.push(...reasoning.background.missingContextNotes);
  }

  return {
    informationValue,
    contextualValue,
    explanatoryValue,
    practicalValue,
    analyticalValue,
    clarity,
    evidenceQuality,
    overallScore,
    depthClassification,
    findings: {
      missingInformation: Array.from(new Set(missingInformation)),
      unsupportedInformation: Array.from(new Set(unsupportedInformation)),
      unnecessaryInformation: Array.from(new Set(unnecessaryInformation)),
      repetitiveInformation: Array.from(new Set(repetitiveInformation)),
      usefulExplanatoryInformation: Array.from(new Set(usefulExplanatoryInformation)),
    },
    warnings: Array.from(new Set(warnings)),
  };
}

export interface NarrativeValidationResult {
  valid: boolean;
  issues: string[];
  traceabilityCoverage: number;
}

/**
 * Strict validator for LLM-generated or edited explanatory scripts before acceptance.
 * Checks rejected claims, fabricated numbers/dates/quotes, correlation->causation upgrades,
 * cross-beat repetition, and traceability to sourceFactIds.
 */
export function validateSynthesizedNarrative(params: {
  segments: SegmentType[];
  dossier: TraceableResearchDossier;
  reasoning: EditorialReasoningAnalysis;
}): NarrativeValidationResult {
  const { segments, dossier, reasoning } = params;
  const issues: string[] = [];

  if (!segments || segments.length === 0) {
    return { valid: false, issues: ["Aucune séquence générée."], traceabilityCoverage: 0 };
  }

  const syntheticArticle: ArticleSourceData = {
    title: dossier.title,
    publisher: dossier.publisher,
    pubdate: dossier.pubdate,
    content: dossier.rawSourceText,
    importedAt: new Date().toISOString(),
    fetcherId: "editorial-intelligence",
  };

  const verification = verifyScriptAgainstSource(segments, syntheticArticle, reasoning.traceableFacts);
  for (const alert of verification.alerts) {
    if (alert.severity === "warning") {
      issues.push(`Séquence ${alert.segmentIndex} (${alert.category}) : ${alert.explanation}`);
    }
  }

  const fullText = segments.map((s) => s.text || s.texts?.[0]?.text || "").join(" ");
  const fullClean = normalizeText(fullText);

  // Reject if any explicitly rejected YouTube claim slipped in
  for (const rej of dossier.rejectedClaims) {
    const rejClean = normalizeText(rej.claimText);
    if (rejClean.length >= 10 && fullClean.includes(rejClean)) {
      issues.push(`Allégation rejetée détectée dans la synthèse : "${rej.claimText}".`);
    }
  }

  // Prevent turning correlation/hypothesis-only evidence into definitive causation
  const hasOnlyNonConfirmedCausal =
    reasoning.causalAnalysis.links.length > 0 &&
    reasoning.causalAnalysis.links.every(
      (l) => l.status === "correlation" || l.status === "hypothesis" || l.status === "disputed_or_unknown"
    );
  if (
    hasOnlyNonConfirmedCausal &&
    /\b(?:est\s+la\s+cause\s+directe|a\s+directement\s+provoque|provoque\s+directement|cause\s+directement|entraine\s+directement|demontre\s+un\s+lien\s+causal|prouve\s+que\s+.+\s+(?:entraine|provoque|cause))\b/.test(
      fullClean
    )
  ) {
    issues.push(
      "Le script transforme une corrélation ou une hypothèse en relation causale certaine."
    );
  }

  // Reject clickbait or robotic greetings
  if (ROBOTIC_INTRO_REGEX.test(fullClean) || CLICKBAIT_REGEX.test(fullClean)) {
    issues.push("Formule d'ouverture robotique ou sensationnaliste détectée.");
  }

  // Reject cross-beat repetition
  const reps = detectCrossBeatRepetition(segments);
  for (const r of reps) {
    issues.push(
      `Répétition excessive entre séquences ${r.segmentIndexA + 1} et ${r.segmentIndexB + 1}.`
    );
  }

  // Traceability check
  let tracedCount = 0;
  for (const seg of segments) {
    const segText = (seg.text || seg.texts?.[0]?.text || "").trim();
    if (!segText) continue;
    if (seg.sourceFactIds && seg.sourceFactIds.length > 0) {
      tracedCount += 1;
      continue;
    }
    const segTokens = new Set(tokenizeSignificant(segText));
    const matchesAnyFact = reasoning.traceableFacts.some((f) => {
      const ft = tokenizeSignificant(f.fact);
      return ft.some((t) => segTokens.has(t));
    });
    if (matchesAnyFact) tracedCount += 1;
  }

  const traceabilityCoverage =
    segments.length > 0 ? Math.round((tracedCount / segments.length) * 100) : 0;

  return {
    valid: issues.length === 0,
    issues,
    traceabilityCoverage,
  };
}

/**
 * Convenience helper: computes the complete P3.1 EditorialIntelligenceBundle for a set of segments + research dossier.
 */
export function buildEditorialIntelligenceBundle(params: {
  dossier: TraceableResearchDossier;
  segments: SegmentType[];
  reasoning?: EditorialReasoningAnalysis;
  generatorMode: "ollama" | "deterministic";
  fallbackUsed: boolean;
  fallbackReason?: string;
  sourceArticle?: ArticleSourceData;
  scriptQuality?: ScriptQualityCheck;
  durationOption?: DurationOption;
  targetDurationSec?: number;
  broadcastStyle?: string;
  sourceCount?: number;
}): EditorialIntelligenceBundle {
  const reasoning =
    params.reasoning ||
    analyzeEditorialResearch(params.dossier, {
      durationOption: params.durationOption,
    });

  const validation = validateSynthesizedNarrative({
    segments: params.segments,
    dossier: params.dossier,
    reasoning,
  });

  const valueAssessment = evaluateEditorialValue({
    segments: params.segments,
    reasoning,
    sourceArticle: params.sourceArticle,
    scriptQuality: params.scriptQuality,
    rejectedClaims: params.dossier.rejectedClaims,
    directQuotes: params.dossier.directQuotes,
    targetDurationSec: params.targetDurationSec,
    broadcastStyle: params.broadcastStyle,
    sourceCount: params.sourceCount ?? params.dossier.sources.length,
  });

  return {
    version: "p3.1",
    analyzedAt: new Date().toISOString(),
    sourceHierarchyUsed: params.dossier.sources.map(
      (s) => `${s.tier}:${s.publisher || s.title}`
    ),
    generatorMode: params.generatorMode,
    fallbackUsed: params.fallbackUsed,
    ...(params.fallbackReason ? { fallbackReason: params.fallbackReason } : {}),
    validationIssues: validation.issues,
    reasoning,
    valueAssessment,
  };
}

/**
 * Re-computes live EditorialIntelligenceBundle from an existing Tab when the journalist edits narration text.
 */
export function recomputeTabEditorialIntelligence(
  tab: Tab,
  scriptQuality?: ScriptQualityCheck
): EditorialIntelligenceBundle | undefined {
  const segments = tab.manuscript?.segments || [];
  if (segments.length === 0) return tab.editorialIntelligence;

  const title = tab.manuscript?.meta?.title || tab.originalArticle?.title || "Actualité";
  const facts = tab.sourceMetadata?.facts || [];
  const hasAnyEvidence =
    Boolean(tab.originalArticle?.content) ||
    facts.length > 0 ||
    (tab.externalSources && tab.externalSources.length > 0) ||
    Boolean(tab.youtubeDossier);

  if (!hasAnyEvidence && !tab.editorialIntelligence) {
    return undefined;
  }

  const dossier = buildTraceableResearchDossier({
    title,
    publisher: tab.originalArticle?.publisher || tab.sources?.[0]?.name,
    pubdate: tab.originalArticle?.pubdate || tab.manuscript?.meta?.pubdate,
    isSensitive: Boolean(tab.isSensitive || tab.manuscript?.meta?.isSensitive),
    isPartialOrPaywalled: Boolean(tab.extractionWarning || tab.originalArticle?.isPaywalled),
    sourceArticle: tab.originalArticle,
    facts,
    externalSources: tab.externalSources,
    youtubeDossier: tab.youtubeDossier,
  });

  const selectedFormatMode: HybridEditorialFormatMode =
    tab.storyFormatMode || tab.manuscript?.meta?.storyFormatMode || "AUTO";

  const reasoning = analyzeEditorialResearch(dossier, {
    durationOption: tab.durationOption || tab.manuscript?.meta?.durationOption || "standard",
    editorialFormat: tab.manuscript?.meta?.editorialFormat,
    storyFormatMode: selectedFormatMode,
  });

  const inferredBroadcastStyle =
    tab.broadcastStyle ||
    tab.manuscript?.meta?.broadcastStyle ||
    (tab.manuscript?.meta?.editorialFormat === "ACTU_60S"
      ? "ONE_MINUTE_BRIEF"
      : undefined);
  const inferredTargetDurationSec =
    inferredBroadcastStyle === "ONE_MINUTE_BRIEF"
      ? 60
      : tab.durationOption === "court" || tab.manuscript?.meta?.durationOption === "court"
        ? 45
        : undefined;
  const inferredSourceCount = Math.max(
    dossier.sources.length,
    (tab.sources?.length || 0),
    (tab.externalSources?.length || 0) + (tab.originalArticle ? 1 : 0)
  );

  return buildEditorialIntelligenceBundle({
    dossier,
    segments,
    reasoning,
    generatorMode:
      tab.editorialIntelligence?.generatorMode ||
      tab.scriptProvenance?.generatorMode ||
      "deterministic",
    fallbackUsed:
      tab.editorialIntelligence?.fallbackUsed ??
      tab.scriptProvenance?.fallbackUsed ??
      true,
    fallbackReason:
      tab.editorialIntelligence?.fallbackReason || tab.scriptProvenance?.fallbackReason,
    sourceArticle: tab.originalArticle,
    scriptQuality: scriptQuality || tab.scriptQuality,
    durationOption: tab.durationOption || tab.manuscript?.meta?.durationOption || "standard",
    broadcastStyle: inferredBroadcastStyle,
    targetDurationSec: inferredTargetDurationSec,
    sourceCount: inferredSourceCount,
  });
}

// ============================================================================
// P3.4b High-Retention Broadcast Edition Format Shaping
// ============================================================================

export const TOP_5_24H_EDITION_TITLE =
  "Les 5 infos qu'il ne fallait pas rater ces dernières 24 heures";

export const ONE_MINUTE_BRIEF_EDITION_TITLE =
  "L'actualité mondiale en 1 minute";

export const UNVERIFIED_CLAIM_DISCLOSURE_FR =
  "Cette information n'a pas été vérifiée de manière indépendante.";

const FRENCH_MONTH_INDEX: Record<string, number> = {
  janvier: 0,
  fevrier: 1,
  mars: 2,
  avril: 3,
  mai: 4,
  juin: 5,
  juillet: 6,
  aout: 7,
  septembre: 8,
  octobre: 9,
  novembre: 10,
  decembre: 11,
};

const HISTORICAL_CONTEXT_CUE_RE =
  /\b(?:en\s+(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)|l['’]an\s+dernier|l['’]ann[ée]e\s+derni[èe]re|rappel|pr[ée]c[ée]demment|d[ée]j[àa]\s+le|depuis\s+le|remontant\s+[àa]|anniversaire|il\s+y\s+a|mois\s+dernier|en\s+20[0-2]\d)\b/i;

function resolveNearestYearDate(
  day: number,
  monthIdx: number,
  anchorDate: Date
): Date {
  const anchorYear = anchorDate.getUTCFullYear();
  let best = new Date(Date.UTC(anchorYear, monthIdx, day));
  let bestDelta = Math.abs(best.getTime() - anchorDate.getTime());
  for (const offset of [-1, 1]) {
    const candidate = new Date(Date.UTC(anchorYear + offset, monthIdx, day));
    const delta = Math.abs(candidate.getTime() - anchorDate.getTime());
    if (delta < bestDelta) {
      best = candidate;
      bestDelta = delta;
    }
  }
  return best;
}

function parseAnchorOrMentionDate(raw: string, fallbackYear?: number, anchorDate?: Date): Date | null {
  if (!raw) return null;
  const isoMatch = raw.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const dt = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
  }
  const norm = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const frMatch = norm.match(
    /\b(\d{1,2})(?:er)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+(20\d{2}))?\b/
  );
  if (!frMatch) return null;
  const day = Number(frMatch[1]);
  const monthIdx = FRENCH_MONTH_INDEX[frMatch[2]];
  if (monthIdx === undefined || day < 1 || day > 31) return null;
  if (frMatch[3]) {
    return new Date(Date.UTC(Number(frMatch[3]), monthIdx, day));
  }
  if (anchorDate) {
    return resolveNearestYearDate(day, monthIdx, anchorDate);
  }
  if (!fallbackYear) return null;
  return new Date(Date.UTC(fallbackYear, monthIdx, day));
}

function extractMentionedDatesFromText(
  text: string,
  fallbackYear: number,
  anchorDate?: Date
): Array<{ label: string; date: Date; index: number }> {
  const results: Array<{ label: string; date: Date; index: number }> = [];
  const frDateRe =
    /\b(\d{1,2}(?:er)?\s+(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)(?:\s+20\d{2})?)\b/gi;
  for (const m of text.matchAll(frDateRe)) {
    const label = m[1];
    const dt = parseAnchorOrMentionDate(label, fallbackYear, anchorDate);
    if (dt) results.push({ label, date: dt, index: m.index ?? 0 });
  }
  const isoRe = /\b(20\d{2}-\d{2}-\d{2})\b/g;
  for (const m of text.matchAll(isoRe)) {
    const label = m[1];
    const dt = parseAnchorOrMentionDate(label, fallbackYear, anchorDate);
    if (dt) results.push({ label, date: dt, index: m.index ?? 0 });
  }
  return results;
}

/**
 * Deterministic date-consistency guard: flags any calendar date mentioned inside a
 * generated script beat that differs from the story's `eventDate`, headline date, or
 * `publishedAt` by more than 30 days without an explicit historical context cue.
 */
export function detectScriptDateConsistencyWarnings(params: {
  segments: Array<{ id?: string | number; text?: string; displayText?: string }>;
  publishedAt?: string | null;
  headline?: string | null;
  eventDate?: string | null;
  maxDeltaDays?: number;
}): string[] {
  const maxDeltaDays = params.maxDeltaDays ?? 30;
  const fallbackYear =
    (params.publishedAt ? parseAnchorOrMentionDate(params.publishedAt)?.getUTCFullYear() : undefined) ||
    new Date().getUTCFullYear();

  const anchorDate =
    (params.eventDate ? parseAnchorOrMentionDate(params.eventDate, fallbackYear) : null) ||
    (params.headline ? extractMentionedDatesFromText(params.headline, fallbackYear)[0]?.date : null) ||
    (params.publishedAt ? parseAnchorOrMentionDate(params.publishedAt, fallbackYear) : null);

  if (!anchorDate) return [];

  const anchorIso = anchorDate.toISOString().slice(0, 10);
  const warnings: string[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < params.segments.length; idx += 1) {
    const seg = params.segments[idx];
    const text = String(seg.text || seg.displayText || "").replace(/<[^>]+>/g, " ").trim();
    if (!text) continue;

    const mentioned = extractMentionedDatesFromText(text, anchorDate.getUTCFullYear(), anchorDate);
    for (const item of mentioned) {
      const deltaDays = Math.round(
        Math.abs(item.date.getTime() - anchorDate.getTime()) / (1000 * 60 * 60 * 24)
      );
      if (deltaDays <= maxDeltaDays) continue;

      const windowStart = Math.max(0, item.index - 120);
      const windowEnd = Math.min(text.length, item.index + item.label.length + 45);
      const localContext = text.slice(windowStart, windowEnd);
      if (HISTORICAL_CONTEXT_CUE_RE.test(localContext)) continue;

      const key = `${idx}:${item.label.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      warnings.push(
        `Séquence ${idx + 1} : la date « ${item.label} » s'écarte de ${deltaDays} jours de la date de référence (${anchorIso}) sans marqueur de rappel historique explicite.`
      );
    }
  }

  return warnings;
}

export function countSpokenWords(text: string): number {
  return (text || "")
    .replace(/<[^>]+>/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function buildGeoAnchoredOpening(
  rawText: string,
  dossier: TraceableResearchDossier,
  facts: PersistedExtractedFact[]
): string {
  const cleaned = cleanSpokenClause(rawText);
  if (!cleaned) return "";
  if (/^\s*(?:En|À|Au|Aux)\s+[A-ZÀ-ÖØ-Þ]/i.test(cleaned)) {
    return cleaned;
  }
  const cue = buildDirectorCueForSegment({
    segmentText: cleaned,
    role: "HOOK",
    dossier,
    facts,
  });
  const anchor = cue.geoAnchor?.trim();
  if (!anchor) return cleaned;
  const anchorNorm = normalizeText(anchor.replace(/^(?:En|À|Au|Aux)\s+/i, ""));
  if (anchorNorm && normalizeText(cleaned).startsWith(anchorNorm)) {
    return cleaned;
  }
  const firstToken = cleaned.split(/\s+/)[0] || "";
  const keepUpper =
    /^[A-ZÀ-ÖØ-Þ]{2,}/.test(firstToken) ||
    /^(?:France|Europe|Paris|Bruxelles|Washington|Londres|Berlin|Francfort|Ukraine|Russie|Chine|Israël|Gaza|Iran|INSEE|BCE|ONU|OTAN|UE|FMI|OMS)\b/.test(
      cleaned
    );
  const body = keepUpper ? cleaned : cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
  return `${anchor}, ${body}`;
}

export function trimTextToWordCap(
  text: string,
  maxWords: number,
  options: { preservePrefix?: string; minWords?: number } = {}
): string {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  const minW = Math.max(4, Math.min(options.minWords ?? 6, maxWords));
  const trimmed = trimFrenchSentenceSafely(text, maxWords, {
    softSlack: 0,
    minWords: minW,
  });
  if (countSpokenWords(trimmed) <= maxWords) {
    return trimmed;
  }
  const slice = words.slice(0, maxWords).join(" ").replace(/[,;:\-–—]+$/g, "").trim();
  return /[.?!…]$/.test(slice) ? slice : `${slice}.`;
}

export interface HighRetentionBeatDraft {
  role: EditorialNarrativeBeatRole;
  label: string;
  text: string;
  factIds: string[];
  sourceIds: string[];
  minSec: number;
  maxSec: number;
}

export interface HighRetentionStoryScriptResult {
  broadcastStyle: EditionBroadcastStyle;
  beats: HighRetentionBeatDraft[];
  totalWords: number;
  estimatedDurationSec: number;
  hasVerificationDisclosure: boolean;
  upcomingBeatIncluded: boolean;
}

/**
 * Deterministically builds grounded, non-overlapping spoken beats calibrated for:
 * - TOP_5_24H: [Geo-anchor + core event] -> [Exact figure/mechanism] -> [Grounded contextual multiplier or human/market stake],
 *   targeted to 40–55 spoken words per story (~18s/story, ~90s total across 5 stories).
 * - ONE_MINUTE_BRIEF: concise 1–2 beat broadcast summary tailored to its share of the 145–170 total word budget,
 *   including verbatim verification disclosure when `claimsRequiringVerification` is present and a grounded
 *   `À suivre aujourd'hui` closing beat when upcoming verified events exist.
 */
export function buildHighRetentionStoryBeats(params: {
  dossier: TraceableResearchDossier;
  reasoning: EditorialReasoningAnalysis;
  broadcastStyle: EditionBroadcastStyle;
  claimsRequiringVerification?: string[];
  targetStoryWords?: number;
  isFinalStory?: boolean;
  upcomingVerifiedEvents?: string[];
}): HighRetentionStoryScriptResult {
  const {
    dossier,
    reasoning,
    broadcastStyle,
    claimsRequiringVerification = [],
    targetStoryWords,
    isFinalStory = false,
    upcomingVerifiedEvents = [],
  } = params;

  const facts = dossier.facts;
  const usedFactNorms = new Set<string>();
  const usedTexts: string[] = [];

  const isDistinctCandidate = (cand: string): boolean => {
    const clean = cleanSpokenClause(cand);
    if (!clean) return false;
    const norm = normalizeText(clean);
    if (!norm || usedFactNorms.has(norm)) return false;
    return !usedTexts.some((prev) => computeJaccardOverlap(prev, clean) >= 0.68);
  };

  const markUsed = (text: string, sourceFactText?: string) => {
    const clean = cleanSpokenClause(text);
    if (clean) {
      usedTexts.push(clean);
      usedFactNorms.add(normalizeText(clean));
    }
    if (sourceFactText) {
      usedFactNorms.add(normalizeText(sourceFactText));
    }
  };

  if (broadcastStyle === "ONE_MINUTE_BRIEF") {
    const hasUnverifiedClaims = claimsRequiringVerification.length > 0;
    const disclosureWords = hasUnverifiedClaims
      ? countSpokenWords(UNVERIFIED_CLAIM_DISCLOSURE_FR)
      : 0;

    const upcomingCandidate = isFinalStory
      ? upcomingVerifiedEvents.find((e) => Boolean(e && e.trim().length >= 8)) ||
        reasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines[0]
      : undefined;

    const wps = getSpeechWordsPerSecond(broadcastStyle);
    const isLongSingleBrief = typeof targetStoryWords === "number" && targetStoryWords > 44;
    const storyBudget = isLongSingleBrief
      ? Math.max(45, Math.min(ONE_MINUTE_BRIEF_MAX_WORDS, Math.round(targetStoryWords)))
      : Math.max(22, Math.min(44, targetStoryWords ?? 30));
    const coreBudget = Math.max(
      14,
      storyBudget - disclosureWords - (upcomingCandidate ? 11 : 0)
    );

    const leadRaw = reasoning.centralStory.mostImportantFact || facts[0]?.fact || dossier.title;
    const anchoredLead = buildGeoAnchoredOpening(leadRaw, dossier, facts);
    const leadCap = isLongSingleBrief ? Math.min(28, coreBudget) : Math.min(22, coreBudget);
    const mainText = trimTextToWordCap(
      composeNaturalSpokenBeat([anchoredLead, leadRaw], leadCap, {
        maxSentenceWords: isLongSingleBrief ? 20 : 16,
      }) || anchoredLead,
      leadCap,
      { minWords: 8 }
    );
    markUsed(mainText, leadRaw);

    const leadWords = countSpokenWords(mainText);
    const leadMaxSec = isLongSingleBrief
      ? Math.max(8.5, Math.round((leadWords / wps + 0.6) * 10) / 10)
      : 8.5;

    const beats: HighRetentionBeatDraft[] = [
      {
        role: "WHAT_HAPPENED",
        label: "ESSENTIEL",
        text: mainText,
        factIds: reasoning.centralStory.mostImportantFactId
          ? [reasoning.centralStory.mostImportantFactId]
          : facts[0]?.id
            ? [facts[0].id]
            : [],
        sourceIds: facts[0]?.sourceId ? [facts[0].sourceId] : [],
        minSec: 4.5,
        maxSec: leadMaxSec,
      },
    ];

    let remainingCoreBudget = coreBudget - leadWords;
    if (isLongSingleBrief) {
      // Expand cleanly into distinct grounded beats from verified facts / reasoning (zero filler)
      const groundedCandidates: Array<{
        text: string;
        role: EditorialNarrativeBeatRole;
        label: string;
        fact?: PersistedExtractedFact;
      }> = [];

      const pushCandidate = (
        text: string | undefined,
        role: EditorialNarrativeBeatRole,
        label: string,
        fact?: PersistedExtractedFact
      ) => {
        const clean = (text || "").trim();
        if (clean.length < 18 || countSpokenWords(clean) < 5) return;
        groundedCandidates.push({ text: clean, role, label, fact });
      };

      const impactCand = reasoning.consequencesAndImpact.mechanismToPublicImpact;
      if (
        impactCand &&
        !impactCand.startsWith("Impact direct non") &&
        !impactCand.startsWith("Les sources disponibles")
      ) {
        pushCandidate(impactCand, "CONCRETE_IMPACT", "IMPACT");
      }

      for (const link of reasoning.causalAnalysis.links) {
        const linkText = link.mechanism || link.label;
        if (linkText) {
          pushCandidate(linkText, "WHY_HOW", "CONTEXTE");
        }
      }

      for (const fact of facts) {
        const role: EditorialNarrativeBeatRole = fact.quote
          ? "QUOTES"
          : fact.number
            ? "CONTEXT"
            : "CONCRETE_IMPACT";
        const label = fact.quote ? "DÉCLARATION" : fact.number ? "CHIFFRE CLÉ" : "FAIT VÉRIFIÉ";
        pushCandidate(fact.fact, role, label, fact);
      }

      const maxExtraBeats = 5;
      for (const cand of groundedCandidates) {
        if (beats.length - 1 >= maxExtraBeats || remainingCoreBudget < 8) break;
        if (!isDistinctCandidate(cand.text)) continue;

        const beatCap = Math.min(28, remainingCoreBudget);
        const beatText = trimTextToWordCap(
          composeNaturalSpokenBeat([cand.text], beatCap, {
            maxSentenceWords: beatCap,
          }) || cleanSpokenClause(cand.text),
          beatCap,
          { minWords: 6 }
        );
        const wc = countSpokenWords(beatText);
        if (!beatText || wc < 5 || !isDistinctCandidate(beatText)) continue;

        markUsed(beatText, cand.text);
        const estDur = Math.round((wc / wps + 0.5) * 10) / 10;
        beats.push({
          role: cand.role,
          label: cand.label,
          text: beatText,
          factIds: cand.fact?.id ? [cand.fact.id] : [],
          sourceIds: cand.fact?.sourceId ? [cand.fact.sourceId] : [],
          minSec: Math.max(3.0, Math.round((wc / wps) * 10) / 10),
          maxSec: Math.max(6.5, estDur + 1.5),
        });
        remainingCoreBudget -= wc;
      }
    } else if (remainingCoreBudget >= 8) {
      const secondaryFact =
        facts.find((f) => isDistinctCandidate(f.fact)) ||
        facts.find((f) => normalizeText(f.fact) !== normalizeText(leadRaw) && isDistinctCandidate(f.fact));
      const impactTextCand =
        (isDistinctCandidate(reasoning.consequencesAndImpact.mechanismToPublicImpact) &&
        !reasoning.consequencesAndImpact.mechanismToPublicImpact.startsWith("Impact direct non") &&
        !reasoning.consequencesAndImpact.mechanismToPublicImpact.startsWith("Les sources disponibles")
          ? reasoning.consequencesAndImpact.mechanismToPublicImpact
          : undefined) || secondaryFact?.fact;

      if (impactTextCand) {
        const secondaryLine = trimTextToWordCap(
          composeNaturalSpokenBeat([impactTextCand], remainingCoreBudget, {
            maxSentenceWords: remainingCoreBudget,
          }) || cleanSpokenClause(impactTextCand),
          remainingCoreBudget,
          { minWords: 6 }
        );
        if (secondaryLine && countSpokenWords(secondaryLine) >= 5 && isDistinctCandidate(secondaryLine)) {
          markUsed(secondaryLine, impactTextCand);
          beats.push({
            role: "CONCRETE_IMPACT",
            label: "IMPACT",
            text: secondaryLine,
            factIds: secondaryFact?.id ? [secondaryFact.id] : [],
            sourceIds: secondaryFact?.sourceId ? [secondaryFact.sourceId] : [],
            minSec: 3.0,
            maxSec: 6.5,
          });
        }
      }
    }

    if (hasUnverifiedClaims) {
      const targetIdx = beats.length > 1 ? 1 : 0;
      beats[targetIdx] = {
        ...beats[targetIdx],
        text: `${beats[targetIdx].text.replace(/\s+$/, "")} ${UNVERIFIED_CLAIM_DISCLOSURE_FR}`.trim(),
        maxSec: beats[targetIdx].maxSec + 3.5,
      };
    }

    let upcomingBeatIncluded = false;
    if (upcomingCandidate) {
      const trimmedUpcoming = trimTextToWordCap(
        cleanSpokenClause(upcomingCandidate) || upcomingCandidate.trim(),
        10,
        { minWords: 5 }
      );
      if (trimmedUpcoming) {
        const upcomingBody =
          /^[A-ZÀ-ÖØ-Þ]{2,}/.test(trimmedUpcoming)
            ? trimmedUpcoming
            : trimmedUpcoming.charAt(0).toLowerCase() + trimmedUpcoming.slice(1);
        const upcomingText = `À suivre aujourd'hui : ${upcomingBody}`;
        const upcomingFact = facts.find(
          (f) => normalizeText(f.fact) === normalizeText(upcomingCandidate)
        );
        beats.push({
          role: "WHAT_HAPPENS_NEXT",
          label: "À SUIVRE AUJOURD'HUI",
          text: upcomingText,
          factIds: upcomingFact?.id ? [upcomingFact.id] : [],
          sourceIds: upcomingFact?.sourceId ? [upcomingFact.sourceId] : [],
          minSec: 3.5,
          maxSec: 6.0,
        });
        upcomingBeatIncluded = true;
      }
    }

    const totalWords = beats.reduce((sum, b) => sum + countSpokenWords(b.text), 0);
    const estimatedDurationSec = Math.round((totalWords / wps + beats.length * 0.25) * 10) / 10;

    return {
      broadcastStyle,
      beats,
      totalWords,
      estimatedDurationSec,
      hasVerificationDisclosure: hasUnverifiedClaims,
      upcomingBeatIncluded,
    };
  }

  // TOP_5_24H or fallback structured 3-beat format (40–55 spoken words per story)
  const targetStoryMin = 40;
  const targetStoryMax = 55;

  // Beat 1: [Geo-anchor + core event]
  const rawLeadFact =
    reasoning.centralStory.mostImportantFact || facts[0]?.fact || dossier.title;
  const beat1Lead = buildGeoAnchoredOpening(rawLeadFact, dossier, facts);
  let beat1Text =
    composeNaturalSpokenBeat([beat1Lead], 17, { maxSentenceWords: 17 }) ||
    trimTextToWordCap(beat1Lead, 17);
  markUsed(beat1Text, rawLeadFact);
  const beat1Fact =
    facts.find((f) => normalizeText(f.fact) === normalizeText(rawLeadFact)) || facts[0];

  // Beat 2: [Exact figure/mechanism]
  const numericOrMechanismCandidates: Array<{ text: string; fact?: PersistedExtractedFact }> = [];
  for (const link of reasoning.causalAnalysis.links) {
    if (link.mechanism && isDistinctCandidate(link.mechanism)) {
      const fMatch = facts.find((f) => f.id && link.supportingFactIds.includes(f.id));
      numericOrMechanismCandidates.push({ text: link.mechanism, fact: fMatch });
    }
  }
  for (const f of facts) {
    if ((f.number || (f.numbers && f.numbers.length > 0) || /\d/.test(f.fact)) && isDistinctCandidate(f.fact)) {
      numericOrMechanismCandidates.push({ text: f.fact, fact: f });
    }
  }
  for (const ctx of [
    ...reasoning.background.legalOrInstitutionalContext,
    ...reasoning.background.priorEventsOrDecisions,
  ]) {
    if (isDistinctCandidate(ctx)) {
      numericOrMechanismCandidates.push({ text: ctx });
    }
  }
  for (const f of facts) {
    if (isDistinctCandidate(f.fact)) {
      numericOrMechanismCandidates.push({ text: f.fact, fact: f });
    }
  }

  const chosenBeat2 = numericOrMechanismCandidates[0];
  let beat2Text = chosenBeat2
    ? composeNaturalSpokenBeat([chosenBeat2.text], 18, { maxSentenceWords: 18 }) ||
      trimTextToWordCap(cleanSpokenClause(chosenBeat2.text), 18)
    : "";
  if (beat2Text && !isDistinctCandidate(beat2Text)) {
    beat2Text = "";
  }
  if (beat2Text) {
    markUsed(beat2Text, chosenBeat2?.text);
  }

  // Beat 3: [Grounded contextual multiplier or human/market stake]
  const stakeCandidates: Array<{ text: string; fact?: PersistedExtractedFact }> = [];
  for (const group of reasoning.consequencesAndImpact.affectedGroups) {
    if (group.description && isDistinctCandidate(group.description)) {
      const fMatch = facts.find((f) => f.id && group.factIds.includes(f.id));
      stakeCandidates.push({ text: group.description, fact: fMatch });
    }
  }
  if (
    reasoning.consequencesAndImpact.mechanismToPublicImpact &&
    !reasoning.consequencesAndImpact.mechanismToPublicImpact.startsWith("Impact direct non") &&
    !reasoning.consequencesAndImpact.mechanismToPublicImpact.startsWith("Les sources disponibles") &&
    isDistinctCandidate(reasoning.consequencesAndImpact.mechanismToPublicImpact)
  ) {
    stakeCandidates.push({ text: reasoning.consequencesAndImpact.mechanismToPublicImpact });
  }
  if (
    reasoning.overlookedDimension.grounded &&
    isDistinctCandidate(reasoning.overlookedDimension.explanation)
  ) {
    stakeCandidates.push({ text: reasoning.overlookedDimension.explanation });
  }
  for (const nextItem of reasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines) {
    if (isDistinctCandidate(nextItem)) {
      stakeCandidates.push({ text: nextItem });
    }
  }
  for (const f of facts) {
    if (isDistinctCandidate(f.fact)) {
      stakeCandidates.push({ text: f.fact, fact: f });
    }
  }

  const chosenBeat3 = stakeCandidates[0];
  let beat3Text = chosenBeat3
    ? composeNaturalSpokenBeat([chosenBeat3.text], 18, { maxSentenceWords: 18 }) ||
      trimTextToWordCap(cleanSpokenClause(chosenBeat3.text), 18)
    : "";
  if (beat3Text && !isDistinctCandidate(beat3Text)) {
    beat3Text = "";
  }
  if (beat3Text) {
    markUsed(beat3Text, chosenBeat3?.text);
  }

  const draftBeats: HighRetentionBeatDraft[] = [
    {
      role: "HOOK",
      label: "FAIT & LIEU",
      text: beat1Text,
      factIds: beat1Fact?.id ? [beat1Fact.id] : [],
      sourceIds: beat1Fact?.sourceId ? [beat1Fact.sourceId] : [],
      minSec: 4.5,
      maxSec: 6.5,
    },
  ];
  if (beat2Text) {
    draftBeats.push({
      role: "WHY_HOW",
      label: "CHIFFRES & MÉCANISME",
      text: beat2Text,
      factIds: chosenBeat2?.fact?.id ? [chosenBeat2.fact.id] : [],
      sourceIds: chosenBeat2?.fact?.sourceId ? [chosenBeat2.fact.sourceId] : [],
      minSec: 5.0,
      maxSec: 7.0,
    });
  }
  if (beat3Text) {
    draftBeats.push({
      role: "CONCRETE_IMPACT",
      label: "ENJEU & PORTÉE",
      text: beat3Text,
      factIds: chosenBeat3?.fact?.id ? [chosenBeat3.fact.id] : [],
      sourceIds: chosenBeat3?.fact?.sourceId ? [chosenBeat3.fact.sourceId] : [],
      minSec: 5.0,
      maxSec: 7.0,
    });
  }

  // Grounded expansion if under 40 words and additional unused verified facts remain (never invent filler!)
  let currentTotalWords = draftBeats.reduce((sum, b) => sum + countSpokenWords(b.text), 0);
  if (currentTotalWords < targetStoryMin) {
    for (const extraFact of facts) {
      if (currentTotalWords >= 44) break;
      if (!isDistinctCandidate(extraFact.fact)) continue;
      const needed = Math.min(18, targetStoryMax - currentTotalWords);
      if (needed < 6) break;
      const extraLine = trimTextToWordCap(cleanSpokenClause(extraFact.fact), needed, { minWords: 5 });
      if (!extraLine || !isDistinctCandidate(extraLine)) continue;
      markUsed(extraLine, extraFact.fact);
      const targetIdx = draftBeats.length > 1 ? draftBeats.length - 1 : 0;
      draftBeats[targetIdx] = {
        ...draftBeats[targetIdx],
        text: `${draftBeats[targetIdx].text} ${extraLine}`.trim(),
        factIds: Array.from(
          new Set([...draftBeats[targetIdx].factIds, ...(extraFact.id ? [extraFact.id] : [])])
        ),
      };
      currentTotalWords = draftBeats.reduce((sum, b) => sum + countSpokenWords(b.text), 0);
    }
  }

  // Tight cap if over 55 words: trim longest trailing beat cleanly while preserving complete sentences
  currentTotalWords = draftBeats.reduce((sum, b) => sum + countSpokenWords(b.text), 0);
  if (currentTotalWords > targetStoryMax) {
    let excess = currentTotalWords - targetStoryMax;
    for (let i = draftBeats.length - 1; i >= 0 && excess > 0; i--) {
      const bWords = countSpokenWords(draftBeats[i].text);
      const minKeep = i === 0 ? 11 : 10;
      if (bWords <= minKeep) continue;
      const targetCap = Math.max(minKeep, bWords - excess);
      const shortened = trimTextToWordCap(draftBeats[i].text, targetCap, { minWords: minKeep });
      const removed = bWords - countSpokenWords(shortened);
      if (removed > 0) {
        draftBeats[i] = { ...draftBeats[i], text: shortened };
        excess -= removed;
      }
    }
  }

  const finalTotalWords = draftBeats.reduce((sum, b) => sum + countSpokenWords(b.text), 0);
  const estimatedDurationSec =
    Math.round((finalTotalWords / getSpeechWordsPerSecond(broadcastStyle) + draftBeats.length * 0.35) * 10) /
    10;

  return {
    broadcastStyle,
    beats: draftBeats,
    totalWords: finalTotalWords,
    estimatedDurationSec,
    hasVerificationDisclosure: false,
    upcomingBeatIncluded: false,
  };
}

