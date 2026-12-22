import type {
  EditorialEpistemicStatus,
  PersistedExtractedFact,
  SegmentType,
  Tab,
} from "../types/index.ts";
import { splitFrenchSentences } from "./frenchSentenceUtils.ts";

export type FiveWayEpistemicCategory =
  | "explicit_source_fact"
  | "source_derived_summary"
  | "editorial_interpretation"
  | "generated_or_inferred"
  | "unverified";

export const FIVE_WAY_EPISTEMIC_LABELS_FR: Record<FiveWayEpistemicCategory, string> = {
  explicit_source_fact: "Fait explicite issu des sources",
  source_derived_summary: "Synthèse dérivée des sources",
  editorial_interpretation: "Interprétation éditoriale",
  generated_or_inferred: "Contenu généré ou inféré",
  unverified: "Non vérifié",
};

export interface TraceableClaimRecord {
  text: string;
  groundedInSource: boolean;
  epistemicCategory: FiveWayEpistemicCategory;
  matchedFactId?: string;
  matchedSourceId?: string;
}

export interface TraceableValueRecord {
  value: string;
  normalizedValue: string;
  groundedInSource: boolean;
  matchedFactId?: string;
}

export interface SceneFactualTraceability {
  sceneId: string;
  segmentIndex: number;
  segmentTitle: string;
  originalSourceUrl: string | null;
  publisher: string | null;
  articleTitle: string | null;
  publishedAt: string | null;
  extractedAt: string | null;
  relevantSourceText: string | null;
  sourceIds: string[];
  sourceFactIds: string[];
  hasExplicitSceneAttribution: boolean;
  claimsUsed: TraceableClaimRecord[];
  numericalValues: TraceableValueRecord[];
  dates: TraceableValueRecord[];
  unverifiedNumbers: string[];
  unverifiedDates: string[];
  epistemicCategory: FiveWayEpistemicCategory;
  epistemicLabelFr: string;
  attributionLabel: string;
  hasCompleteProvenance: boolean;
  missingProvenanceFields: string[];
}

export interface StoryFactualTraceabilityReport {
  storyId: string;
  originalSourceUrl: string | null;
  publisher: string | null;
  articleTitle: string | null;
  publishedAt: string | null;
  extractedAt: string | null;
  relevantSourceText: string | null;
  claimsUsed: TraceableClaimRecord[];
  numericalValues: TraceableValueRecord[];
  dates: TraceableValueRecord[];
  scenes: SceneFactualTraceability[];
  epistemicCounts: Record<FiveWayEpistemicCategory, number>;
  unverifiedSceneCount: number;
  hasCompleteStoryProvenance: boolean;
  missingStoryProvenanceFields: string[];
}

const MONTH_EXPANSIONS: Array<[RegExp, string]> = [
  [/\bjanv\.?/gi, "janvier"],
  [/\bfevr?\.?/gi, "fevrier"],
  [/\bfévr\.?/gi, "fevrier"],
  [/\bavr\.?/gi, "avril"],
  [/\bjuill?\.?/gi, "juillet"],
  [/\bsept\.?/gi, "septembre"],
  [/\boct\.?/gi, "octobre"],
  [/\bnov\.?/gi, "novembre"],
  [/\bdec\.?/gi, "decembre"],
  [/\bdéc\.?/gi, "decembre"],
];

function normalizeForComparison(raw: string): string {
  let s = (raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u00a0\u202f]/g, " ");
  for (const [re, full] of MONTH_EXPANSIONS) {
    s = s.replace(re, full);
  }
  return s.replace(/\s+/g, " ").trim();
}

function normalizeNumericToken(raw: string): string {
  return normalizeForComparison(raw)
    .replace(/(\d)\s+(?=\d{3}\b)/g, "$1")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/md\s*€|milliards?\s+d['’]euros?/gi, "mdeur")
    .replace(/m\s*€|millions?\s+d['’]euros?/gi, "meur")
    .replace(/\beuros?\b/gi, "€")
    .replace(/\s+/g, " ")
    .trim();
}

function extractNumbersFromText(text: string): string[] {
  const matches =
    (text || "").match(
      /\b\d{1,3}(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?\s*(?:%|€|euros?|Md€|M€|milliards?(?:\s+d['’]euros)?|millions?(?:\s+d['’]euros)?|points?|pts|foyers?|personnes?|emplois?|postes?|mois|ans?|jours?|km|GW|MW|TWh|tonnes?)\b|\b\d+(?:[.,]\d+)?\s*%/gi
    ) || [];
  return Array.from(new Set(matches.map((m) => m.replace(/[\u00a0\u202f]/g, " ").trim())));
}

function extractDatesFromText(text: string): string[] {
  const matches =
    (text || "").match(
      /\b(?:\d{1,2}(?:er|e)?\s+(?:janvier|février|fevrier|janv\.?|févr\.?|fevr\.?|mars|avril|avr\.?|mai|juin|juillet|juill\.?|août|aout|septembre|sept\.?|octobre|oct\.?|novembre|nov\.?|décembre|decembre|déc\.?|dec\.?)(?:\s+\d{4})?|(?:janvier|février|fevrier|janv\.?|févr\.?|fevr\.?|mars|avril|avr\.?|mai|juin|juillet|juill\.?|août|aout|septembre|sept\.?|octobre|oct\.?|novembre|nov\.?|décembre|decembre|déc\.?|dec\.?)\s+\d{4}|T[1-4]\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}|(?:19|20)\d{2})\b/gi
    ) || [];
  return Array.from(new Set(matches.map((m) => m.trim())));
}

function buildSourceCorpusNormalized(tab: Tab): {
  rawCorpus: string;
  normalizedCorpus: string;
  numericCorpus: string;
} {
  const chunks: string[] = [];
  if (tab.originalArticle?.title) chunks.push(tab.originalArticle.title);
  if (tab.originalArticle?.pubdate) chunks.push(tab.originalArticle.pubdate);
  if (tab.originalArticle?.eventDate) chunks.push(tab.originalArticle.eventDate);
  if (tab.originalArticle?.content) chunks.push(tab.originalArticle.content);
  for (const fact of tab.sourceMetadata?.facts || []) {
    if (fact.fact) chunks.push(fact.fact);
    if (fact.when) chunks.push(fact.when);
    if (fact.date) chunks.push(fact.date);
    if (fact.number) chunks.push(fact.number);
    for (const n of fact.numbers || []) chunks.push(n);
    if (fact.quote) chunks.push(fact.quote);
  }
  for (const ext of tab.externalSources || []) {
    if (ext.sourceKind === "youtube" && !tab.youtubeDossier?.reviewed) continue;
    if (ext.title) chunks.push(ext.title);
    if (ext.publishedAt) chunks.push(ext.publishedAt);
    if (ext.excerpt) chunks.push(ext.excerpt);
    if (ext.content) chunks.push(ext.content);
    for (const f of ext.facts || []) {
      if (f.fact) chunks.push(f.fact);
      if (f.when) chunks.push(f.when);
      if (f.date) chunks.push(f.date);
      if (f.number) chunks.push(f.number);
      for (const n of f.numbers || []) chunks.push(n);
    }
  }
  for (const ca of tab.clusterArticles || []) {
    if (ca.title) chunks.push(ca.title);
    if (ca.pubDate) chunks.push(ca.pubDate);
    if (ca.eventDate) chunks.push(ca.eventDate);
  }
  if (tab.youtubeDossier?.reviewed) {
    for (const claim of tab.youtubeDossier.claims || []) {
      if (
        claim.resolution.status === "verified" ||
        claim.resolution.status === "opinion_attributed"
      ) {
        chunks.push(claim.claimText);
      }
    }
  }
  const rawCorpus = chunks.join(" \n ").trim();
  return {
    rawCorpus,
    normalizedCorpus: normalizeForComparison(rawCorpus),
    numericCorpus: normalizeNumericToken(rawCorpus),
  };
}

function significantTokens(text: string): string[] {
  return normalizeForComparison(text)
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 4);
}

function tokenOverlapRatio(a: string, b: string): number {
  const ta = new Set(significantTokens(a));
  const tb = new Set(significantTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared += 1;
  }
  return shared / ta.size;
}

export function mapEditorialStatusToFiveWayEpistemic(
  status?: EditorialEpistemicStatus
): FiveWayEpistemicCategory {
  switch (status) {
    case "confirmed_fact":
    case "official_explanation":
      return "explicit_source_fact";
    case "expert_interpretation":
      return "editorial_interpretation";
    case "correlation":
    case "hypothesis":
      return "generated_or_inferred";
    case "disputed_or_unknown":
      return "unverified";
    default:
      return "source_derived_summary";
  }
}

function isValueGrounded(
  rawValue: string,
  corpus: { normalizedCorpus: string; numericCorpus: string },
  facts: PersistedExtractedFact[]
): { grounded: boolean; matchedFactId?: string } {
  const normVal = normalizeNumericToken(rawValue);
  const normDate = normalizeForComparison(rawValue);
  const bareNumMatch = normVal.match(/\d+(?:\.\d+)?/);
  const bareNum = bareNumMatch ? bareNumMatch[0] : "";

  for (const fact of facts) {
    const factBlob = [
      fact.fact,
      fact.when,
      fact.date,
      fact.number,
      ...(fact.numbers || []),
      fact.quote,
    ]
      .filter(Boolean)
      .join(" ");
    const factNorm = normalizeForComparison(factBlob);
    const factNumeric = normalizeNumericToken(factBlob);
    if (
      (normVal && factNumeric.includes(normVal)) ||
      (normDate && factNorm.includes(normDate)) ||
      (bareNum && bareNum.length >= 2 && new RegExp(`(?:^|\\D)${bareNum.replace(".", "\\.")}(?:\\D|$)`).test(factNumeric))
    ) {
      return { grounded: true, matchedFactId: fact.id };
    }
  }

  if (normVal && corpus.numericCorpus.includes(normVal)) {
    return { grounded: true };
  }
  if (normDate && corpus.normalizedCorpus.includes(normDate)) {
    return { grounded: true };
  }
  if (
    bareNum &&
    bareNum.length >= 2 &&
    new RegExp(`(?:^|\\D)${bareNum.replace(".", "\\.")}(?:\\D|$)`).test(corpus.numericCorpus)
  ) {
    return { grounded: true };
  }
  return { grounded: false };
}

function findBestMatchingFact(
  sentence: string,
  linkedFacts: PersistedExtractedFact[],
  allFacts: PersistedExtractedFact[]
): { fact: PersistedExtractedFact; score: number } | null {
  const candidates = linkedFacts.length > 0 ? linkedFacts : allFacts;
  let best: { fact: PersistedExtractedFact; score: number } | null = null;
  for (const fact of candidates) {
    const score = tokenOverlapRatio(sentence, fact.fact);
    if (!best || score > best.score) {
      best = { fact, score };
    }
  }
  return best && best.score >= 0.25 ? best : null;
}

function splitClaimsFrench(text: string): string[] {
  const sentences = splitFrenchSentences(text || "")
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  if (sentences.length > 0) return sentences;
  const trimmed = (text || "").trim();
  return trimmed.length >= 12 ? [trimmed] : [];
}

function classifySegmentEpistemic(params: {
  segment: SegmentType;
  linkedFacts: PersistedExtractedFact[];
  claimsUsed: TraceableClaimRecord[];
  unverifiedNumbers: string[];
  unverifiedDates: string[];
  hasSourceBaseline: boolean;
}): FiveWayEpistemicCategory {
  if (!params.hasSourceBaseline) {
    return "unverified";
  }
  if (params.unverifiedNumbers.length > 0 || params.unverifiedDates.length > 0) {
    return "unverified";
  }
  if (params.claimsUsed.some((c) => c.epistemicCategory === "unverified")) {
    return "unverified";
  }
  if (
    params.segment.narrativeRole === "CONTEXT" ||
    params.segment.narrativeRole === "CONCRETE_IMPACT" ||
    params.segment.narrativeRole === "WHAT_HAPPENS_NEXT" ||
    params.segment.slotType === "POURQUOI"
  ) {
    if (params.linkedFacts.some((f) => f.epistemicStatus === "expert_interpretation")) {
      return "editorial_interpretation";
    }
    if (params.claimsUsed.some((c) => c.epistemicCategory === "editorial_interpretation")) {
      return "editorial_interpretation";
    }
  }
  if (params.claimsUsed.length > 0) {
    if (params.claimsUsed.every((c) => c.epistemicCategory === "explicit_source_fact")) {
      return "explicit_source_fact";
    }
    if (params.claimsUsed.some((c) => c.epistemicCategory === "editorial_interpretation")) {
      return "editorial_interpretation";
    }
    if (params.claimsUsed.some((c) => c.epistemicCategory === "source_derived_summary")) {
      return "source_derived_summary";
    }
    if (params.claimsUsed.some((c) => c.epistemicCategory === "generated_or_inferred")) {
      return "generated_or_inferred";
    }
  }
  if (params.linkedFacts.length > 0) {
    const statuses = params.linkedFacts.map((f) =>
      mapEditorialStatusToFiveWayEpistemic(f.epistemicStatus)
    );
    if (statuses.includes("unverified")) return "unverified";
    if (statuses.includes("explicit_source_fact")) return "source_derived_summary";
    return statuses[0];
  }
  return "generated_or_inferred";
}

export function buildStoryFactualTraceabilityReport(
  tab: Tab
): StoryFactualTraceabilityReport {
  const storyId = tab.storyId || tab.projectId || tab.manuscript?.meta?.uniqueId || tab.articleUrl || "story";
  const originalSourceUrl =
    (tab.originalArticle?.url ||
      tab.sourceMetadata?.sourceUrl ||
      tab.manuscript?.meta?.sources?.find((s) => s.url)?.url ||
      (/^https?:\/\//i.test(tab.articleUrl || "") ? tab.articleUrl : "") ||
      ""
    ).trim() || null;

  const publisher =
    (tab.originalArticle?.publisher ||
      tab.originalArticle?.canonicalPublisher ||
      tab.sourceMetadata?.canonicalPublisher ||
      tab.manuscript?.meta?.sources?.[0]?.name ||
      tab.sources?.[0]?.name ||
      tab.manuscript?.meta?.byline ||
      ""
    ).trim() || null;

  const articleTitle =
    (tab.originalArticle?.title ||
      tab.sourceMetadata?.sourceTitle ||
      tab.manuscript?.meta?.title ||
      ""
    ).trim() || null;

  const publishedAt =
    (tab.originalArticle?.eventDate ||
      tab.originalArticle?.pubdate ||
      tab.eventDate ||
      tab.manuscript?.meta?.pubdate ||
      ""
    ).trim() || null;

  const extractedAt =
    (tab.sourceMetadata?.extractedAt || tab.originalArticle?.importedAt || "").trim() || null;

  const facts = tab.sourceMetadata?.facts || [];
  const corpus = buildSourceCorpusNormalized(tab);
  const relevantSourceText =
    (tab.originalArticle?.content ||
      facts.map((f) => f.fact).join(" ") ||
      tab.externalSources?.map((s) => s.content || s.excerpt || "").join(" ") ||
      ""
    ).trim() || null;

  const hasSourceBaseline = Boolean(originalSourceUrl || publisher || relevantSourceText || facts.length > 0);
  const factById = new Map<string, PersistedExtractedFact>();
  for (const f of facts) {
    if (f.id) factById.set(f.id, f);
  }

  const missingStoryProvenanceFields: string[] = [];
  if (!originalSourceUrl) missingStoryProvenanceFields.push("originalSourceUrl");
  if (!publisher) missingStoryProvenanceFields.push("publisher");
  if (!articleTitle) missingStoryProvenanceFields.push("articleTitle");
  if (!publishedAt) missingStoryProvenanceFields.push("publishedAt");
  if (!extractedAt) missingStoryProvenanceFields.push("extractedAt");
  if (!relevantSourceText) missingStoryProvenanceFields.push("relevantSourceText");

  const epistemicCounts: Record<FiveWayEpistemicCategory, number> = {
    explicit_source_fact: 0,
    source_derived_summary: 0,
    editorial_interpretation: 0,
    generated_or_inferred: 0,
    unverified: 0,
  };

  const allStoryClaims: TraceableClaimRecord[] = [];
  const allStoryNumbers: TraceableValueRecord[] = [];
  const allStoryDates: TraceableValueRecord[] = [];

  const scenes: SceneFactualTraceability[] = (tab.manuscript?.segments || []).map(
    (segment, segmentIndex) => {
      const segText = (segment.text || segment.texts?.map((t) => t.text).join(" ") || "").trim();
      const sourceFactIds = Array.isArray(segment.sourceFactIds) ? segment.sourceFactIds : [];
      const explicitSourceIds = Array.isArray(segment.sourceIds) ? segment.sourceIds : [];
      const linkedFacts = sourceFactIds
        .map((id) => factById.get(id))
        .filter((f): f is PersistedExtractedFact => Boolean(f));

      const hasExplicitSceneAttribution =
        sourceFactIds.length > 0 || explicitSourceIds.length > 0;
      const derivedSourceIds = Array.from(
        new Set([
          ...explicitSourceIds,
          ...linkedFacts.map((f) => f.sourceId).filter((id): id is string => Boolean(id)),
          ...(originalSourceUrl || publisher ? ["src-primary"] : []),
        ])
      );

      const rawNumbers = extractNumbersFromText(segText);
      const rawDates = extractDatesFromText(segText);
      const numericalValues: TraceableValueRecord[] = rawNumbers.map((val) => {
        const res = isValueGrounded(val, corpus, facts);
        const rec: TraceableValueRecord = {
          value: val,
          normalizedValue: normalizeNumericToken(val),
          groundedInSource: res.grounded,
          ...(res.matchedFactId ? { matchedFactId: res.matchedFactId } : {}),
        };
        allStoryNumbers.push(rec);
        return rec;
      });

      const dates: TraceableValueRecord[] = rawDates.map((val) => {
        const res = isValueGrounded(val, corpus, facts);
        const rec: TraceableValueRecord = {
          value: val,
          normalizedValue: normalizeForComparison(val),
          groundedInSource: res.grounded,
          ...(res.matchedFactId ? { matchedFactId: res.matchedFactId } : {}),
        };
        allStoryDates.push(rec);
        return rec;
      });

      const unverifiedNumbers = numericalValues
        .filter((n) => !n.groundedInSource)
        .map((n) => n.value);
      const unverifiedDates = dates
        .filter((d) => !d.groundedInSource)
        .map((d) => d.value);

      const sentences = splitClaimsFrench(segText);
      const claimsUsed: TraceableClaimRecord[] = (sentences.length > 0 ? sentences : segText ? [segText] : []).map(
        (sentence) => {
          const sentNums = extractNumbersFromText(sentence);
          const sentDates = extractDatesFromText(sentence);
          const hasUngroundedToken =
            sentNums.some((n) => !isValueGrounded(n, corpus, facts).grounded) ||
            sentDates.some((d) => !isValueGrounded(d, corpus, facts).grounded);

          const matched = findBestMatchingFact(sentence, linkedFacts, facts);
          const normSent = normalizeForComparison(sentence);
          const directInCorpus =
            hasSourceBaseline &&
            normSent.length >= 16 &&
            corpus.normalizedCorpus.includes(normSent.slice(0, Math.min(normSent.length, 48)));

          let epistemicCategory: FiveWayEpistemicCategory;
          if (!hasSourceBaseline || hasUngroundedToken) {
            epistemicCategory = "unverified";
          } else if (matched) {
            const factCat = mapEditorialStatusToFiveWayEpistemic(matched.fact.epistemicStatus);
            if (factCat === "unverified") {
              epistemicCategory = "unverified";
            } else if (factCat === "generated_or_inferred") {
              epistemicCategory = "generated_or_inferred";
            } else if (factCat === "editorial_interpretation") {
              epistemicCategory = "editorial_interpretation";
            } else if (directInCorpus || matched.score >= 0.65) {
              epistemicCategory = "explicit_source_fact";
            } else {
              epistemicCategory = "source_derived_summary";
            }
          } else if (
            segment.narrativeRole === "CONTEXT" ||
            segment.narrativeRole === "CONCRETE_IMPACT" ||
            segment.narrativeRole === "WHAT_HAPPENS_NEXT" ||
            /\b(?:selon\s+(?:des|les)\s+(?:experts?|analystes?|economistes?)|enjeu|consequence)\b/i.test(
              normSent
            )
          ) {
            epistemicCategory = "editorial_interpretation";
          } else if (tokenOverlapRatio(sentence, corpus.rawCorpus) >= 0.45) {
            epistemicCategory = "source_derived_summary";
          } else {
            epistemicCategory = "generated_or_inferred";
          }

          const claimRec: TraceableClaimRecord = {
            text: sentence,
            groundedInSource:
              epistemicCategory !== "unverified" && epistemicCategory !== "generated_or_inferred",
            epistemicCategory,
            ...(matched?.fact.id ? { matchedFactId: matched.fact.id } : {}),
            ...(matched?.fact.sourceId ? { matchedSourceId: matched.fact.sourceId } : {}),
          };
          allStoryClaims.push(claimRec);
          return claimRec;
        }
      );

      const epistemicCategory = classifySegmentEpistemic({
        segment,
        linkedFacts,
        claimsUsed,
        unverifiedNumbers,
        unverifiedDates,
        hasSourceBaseline,
      });
      epistemicCounts[epistemicCategory] += 1;

      const sceneRelevantText =
        linkedFacts.length > 0
          ? linkedFacts.map((f) => f.fact).join(" ")
          : relevantSourceText
            ? relevantSourceText.slice(0, 280)
            : null;

      const missingProvenanceFields: string[] = [...missingStoryProvenanceFields];
      if (!hasExplicitSceneAttribution && derivedSourceIds.length === 0) {
        missingProvenanceFields.push("sceneAttribution");
      } else if (!hasExplicitSceneAttribution) {
        missingProvenanceFields.push("explicitSceneAttribution");
      }

      const attributionLabel = publisher
        ? publishedAt
          ? `${publisher} (${publishedAt})`
          : publisher
        : "Source non attribuée";

      return {
        sceneId: String(segment.id ?? segmentIndex + 1),
        segmentIndex,
        segmentTitle: segment.slotLabel || `Scène ${segmentIndex + 1}`,
        originalSourceUrl,
        publisher,
        articleTitle,
        publishedAt,
        extractedAt,
        relevantSourceText: sceneRelevantText,
        sourceIds: derivedSourceIds,
        sourceFactIds,
        hasExplicitSceneAttribution,
        claimsUsed,
        numericalValues,
        dates,
        unverifiedNumbers,
        unverifiedDates,
        epistemicCategory,
        epistemicLabelFr: FIVE_WAY_EPISTEMIC_LABELS_FR[epistemicCategory],
        attributionLabel,
        hasCompleteProvenance: missingProvenanceFields.length === 0,
        missingProvenanceFields,
      };
    }
  );

  return {
    storyId,
    originalSourceUrl,
    publisher,
    articleTitle,
    publishedAt,
    extractedAt,
    relevantSourceText,
    claimsUsed: allStoryClaims,
    numericalValues: allStoryNumbers,
    dates: allStoryDates,
    scenes,
    epistemicCounts,
    unverifiedSceneCount: epistemicCounts.unverified,
    hasCompleteStoryProvenance: missingStoryProvenanceFields.length === 0,
    missingStoryProvenanceFields,
  };
}

export interface StoryFactualGateAssessment {
  hasSourceBaseline: boolean;
  hasVerifiableSourceText: boolean;
  hasExplicitDisputedFact: boolean;
  hasUngroundedNumbersOrDates: boolean;
  hasBlockingUnverifiedClaims: boolean;
  missingAttributionSceneIndices: number[];
  blockingReasons: string[];
  warnings: string[];
  report: StoryFactualTraceabilityReport;
}

/**
 * Evaluate whether a story's factual traceability contains blocking unverified claims
 * (ungrounded numbers/dates or disputed facts when a verifiable source baseline exists)
 * versus non-blocking epistemic/provenance warnings (interpretations, inferred summaries,
 * or incomplete optional metadata such as missing URL/extractedAt).
 */
export function evaluateStoryFactualTraceabilityGate(
  tab: Tab,
  existingReport?: StoryFactualTraceabilityReport
): StoryFactualGateAssessment {
  const report = existingReport ?? buildStoryFactualTraceabilityReport(tab);
  const facts = tab.sourceMetadata?.facts || [];
  const hasVerifiableSourceText = Boolean(
    (tab.originalArticle?.content || "").trim() ||
      facts.some((f) => Boolean(f?.fact?.trim())) ||
      (tab.externalSources || []).some(
        (s) =>
          s.sourceKind !== "youtube" &&
          Boolean((s.content || s.excerpt || "").trim())
      )
  );
  const hasSourceBaseline = Boolean(
    hasVerifiableSourceText || report.originalSourceUrl || report.publisher
  );

  const factById = new Map<string, PersistedExtractedFact>();
  for (const f of facts) {
    if (f.id) factById.set(f.id, f);
  }

  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  let hasExplicitDisputedFact = false;
  let hasUngroundedNumbersOrDates = false;

  if (hasVerifiableSourceText) {
    for (const scene of report.scenes) {
      const hasLinkedDisputed = scene.sourceFactIds.some(
        (id) => factById.get(id)?.epistemicStatus === "disputed_or_unknown"
      );
      if (hasLinkedDisputed) {
        hasExplicitDisputedFact = true;
      }
      if (scene.unverifiedNumbers.length > 0 || scene.unverifiedDates.length > 0) {
        hasUngroundedNumbersOrDates = true;
        const missingTokens = [
          ...scene.unverifiedNumbers,
          ...scene.unverifiedDates,
        ].join(", ");
        blockingReasons.push(
          `Séquence ${scene.segmentIndex + 1} : chiffre ou date non corroboré(e) par les sources (${missingTokens}).`
        );
      } else if (scene.epistemicCategory === "unverified" || hasLinkedDisputed) {
        blockingReasons.push(
          `Séquence ${scene.segmentIndex + 1} : affirmation classée non vérifiée ou contestée par les sources.`
        );
      }
    }
  } else {
    warnings.push(
      "Aucune dépêche complète ou liste de faits attachée : les affirmations restent classées « Non vérifié » par absence de source de référence."
    );
  }

  if (!report.hasCompleteStoryProvenance && report.missingStoryProvenanceFields.length > 0) {
    warnings.push(
      `Métadonnées source incomplètes (${report.missingStoryProvenanceFields.join(", ")}) : vérifiez l'URL et l'horodatage avant diffusion.`
    );
  }

  if (report.epistemicCounts.editorial_interpretation > 0) {
    warnings.push(
      `${report.epistemicCounts.editorial_interpretation} séquence(s) relèvent d'une interprétation éditoriale (analyse à distinguer d'un fait brut).`
    );
  }

  if (report.epistemicCounts.generated_or_inferred > 0) {
    warnings.push(
      `${report.epistemicCounts.generated_or_inferred} séquence(s) contiennent du texte généré ou inféré sans correspondance factuelle directe.`
    );
  }

  const missingAttributionScenes = report.scenes.filter(
    (s) => !s.hasExplicitSceneAttribution
  );
  const missingAttributionSceneIndices = missingAttributionScenes.map(
    (s) => s.segmentIndex
  );
  if (missingAttributionScenes.length > 0) {
    warnings.push(
      `${missingAttributionScenes.length} séquence(s) sans identifiant sourceIds / sourceFactIds rattaché (${missingAttributionSceneIndices.map((i) => `#${i + 1}`).join(", ")}).`
    );
  }

  return {
    hasSourceBaseline,
    hasVerifiableSourceText,
    hasExplicitDisputedFact,
    hasUngroundedNumbersOrDates,
    hasBlockingUnverifiedClaims: blockingReasons.length > 0,
    missingAttributionSceneIndices,
    blockingReasons: Array.from(new Set(blockingReasons)),
    warnings: Array.from(new Set(warnings)),
    report,
  };
}

