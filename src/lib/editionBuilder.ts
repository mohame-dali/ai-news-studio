import {
  BroadcastNewsCategory,
  BrandOption,
  Config,
  DurationOption,
  EditionBroadcastStyle,
  EditionMetadata,
  EditorialLayoutMode,
  NewsCategory,
  RankedNewsItem,
  Tab,
  normalizeNewsCategory,
} from "@/types";
import {
  buildDefaultConfig,
  defaultBrands,
  getSpeechWordsPerSecond,
  ONE_MINUTE_BRIEF_MAX_WORDS,
  ONE_MINUTE_BRIEF_MIN_WORDS,
  ONE_MINUTE_BRIEF_TARGET_SEC,
  ONE_MINUTE_BRIEF_TARGET_WORDS,
} from "@/lib/constants";
import {
  deriveSavedProjectDisplayTitle,
  extractLeadHeadlineFromTabs,
  type GenerationRecord,
} from "@/lib/storage";
import {
  generateManuscriptFromInput,
  GenerateManuscriptOptions,
  PAYWALL_PARTIAL_WARNING,
  resolveEffectiveBroadcastCategory,
  storyInvolvesFrance,
  scrapeArticleViaApi,
} from "@/lib/articleGenerator";
import { isOllamaCancelledError, OllamaCancelledError } from "@/services/ollamaClient";
import {
  buildGeographicTransitionBridge,
  buildGroundedClosingSynthesis,
  countSpokenWords,
  inferEditorialImpactTag,
  ONE_MINUTE_BRIEF_EDITION_TITLE,
  recomputeTabEditorialIntelligence,
  TOP_5_24H_EDITION_TITLE,
  trimTextToWordCap,
  UNVERIFIED_CLAIM_DISCLOSURE_FR,
} from "@/lib/editorialIntelligence";
import { evaluateScriptQuality } from "@/lib/editorialVerifier";
import { resolveEditorialFormatPreset } from "@/config/motionConfig";
import { isCompleteFrenchSentence } from "@/lib/frenchSentenceUtils";
import { applyEditionMediaDeduplication } from "@/lib/mediaIntelligence";
import { selectPreferredClusterArticle } from "@/lib/sourceIntelligence";

export type SingleStoryGenerationResult = Awaited<ReturnType<typeof generateManuscriptFromInput>>;

export interface FailedEditionStory {
  story: RankedNewsItem;
  index: number;
  error: string;
}

export interface DailyEditionAssemblyResult {
  generationRecord: GenerationRecord | null;
  succeededCount: number;
  partialWarningCount: number;
  failedStories: FailedEditionStory[];
}

export const BROADCAST_CATEGORIES: BroadcastNewsCategory[] = [
  "France",
  "Europe",
  "International",
  "Économie",
  "À ne pas manquer",
];

const STORY_DEDUP_STOPWORDS = new Set([
  "les", "des", "une", "pour", "dans", "avec", "sur", "par", "que", "qui",
  "est", "sont", "ont", "aux", "du", "de", "la", "le", "un", "et", "en",
  "au", "ce", "ces", "cette", "plus", "apres", "avant", "selon", "face",
  "son", "ses", "leur", "leurs", "nous", "vous", "ils", "elles", "mais",
]);

function normalizeStoryTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STORY_DEDUP_STOPWORDS.has(w));
  return new Set(cleaned);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const tok of a) {
    if (b.has(tok)) inter += 1;
  }
  return inter / (a.size + b.size - inter);
}

/**
 * Selects up to `maxStories` top stories while filtering out near-duplicate
 * topics covering the same event across feeds.
 */
export function selectNonOverlappingStories(
  stories: RankedNewsItem[],
  maxStories = 5,
  similarityThreshold = 0.45
): RankedNewsItem[] {
  const chosen: RankedNewsItem[] = [];
  const seenIds = new Set<string>();
  const seenLinks = new Set<string>();
  const chosenEntries: Array<{ bodyTokens: Set<string>; titleTokens: Set<string> }> = [];

  for (const story of stories) {
    if (chosen.length >= maxStories) break;
    if (story.id && seenIds.has(story.id)) continue;
    if (story.link && seenLinks.has(story.link)) continue;

    const bodyTokens = normalizeStoryTokens(
      `${story.title || ""} ${story.summary || story.contentSnippet || story.description || ""}`
    );
    const titleTokens = normalizeStoryTokens(story.title || "");
    const overlapsExisting = chosenEntries.some((existing) => {
      if (jaccardSimilarity(bodyTokens, existing.bodyTokens) >= similarityThreshold) return true;
      if (titleTokens.size >= 3 && jaccardSimilarity(titleTokens, existing.titleTokens) >= 0.36) {
        return true;
      }
      return false;
    });
    if (overlapsExisting) continue;

    chosen.push(story);
    if (story.id) seenIds.add(story.id);
    if (story.link) seenLinks.add(story.link);
    chosenEntries.push({ bodyTokens, titleTokens });
  }

  return chosen;
}

function mapNewsCategoryToBroadcast(cat: NewsCategory): BroadcastNewsCategory {
  switch (cat) {
    case "france":
      return "France";
    case "europe":
      return "Europe";
    case "international":
      return "International";
    case "economie":
      return "Économie";
    case "technologie":
    case "societe":
    default:
      return "À ne pas manquer";
  }
}

export function assignBroadcastCategories(stories: RankedNewsItem[]): BroadcastNewsCategory[] {
  const used = new Set<BroadcastNewsCategory>();
  const assigned: Array<BroadcastNewsCategory | null> = stories.map(() => null);
  const storyInvolvesFr = stories.map((story) =>
    storyInvolvesFrance({
      title: story.title,
      content: story.text || story.summary || story.contentSnippet || story.description,
      category: normalizeNewsCategory(story.category || story.region),
      broadcastCategory: story.broadcastCategory,
    })
  );

  // First pass: assign stories whose natural category maps to an unused broadcast slot
  stories.forEach((story, idx) => {
    const rawCat = normalizeNewsCategory(story.category || story.region);
    const natural =
      story.broadcastCategory ||
      mapNewsCategoryToBroadcast(rawCat);
    const preferred =
      natural === "France" && !storyInvolvesFr[idx] ? "International" : natural;
    if (!used.has(preferred)) {
      assigned[idx] = preferred;
      used.add(preferred);
    }
  });

  // Second pass: fill remaining stories without ever forcing a non-France story into "France"
  const remaining = BROADCAST_CATEGORIES.filter((c) => !used.has(c));
  stories.forEach((story, idx) => {
    if (assigned[idx] !== null) return;
    const allowsFrance = storyInvolvesFr[idx];
    const candidateIdx = remaining.findIndex((c) => allowsFrance || c !== "France");
    let nextCat: BroadcastNewsCategory;
    if (candidateIdx >= 0) {
      nextCat = remaining.splice(candidateIdx, 1)[0];
    } else {
      const natural = mapNewsCategoryToBroadcast(normalizeNewsCategory(story.category || story.region));
      if (natural === "France" && !allowsFrance) {
        nextCat = "International";
      } else {
        const fallbackPool = allowsFrance
          ? BROADCAST_CATEGORIES
          : BROADCAST_CATEGORIES.filter((c) => c !== "France");
        nextCat = fallbackPool[idx % fallbackPool.length] || "International";
      }
    }
    assigned[idx] = nextCat;
  });

  return assigned.map((c, idx) => c || (storyInvolvesFr[idx] ? "France" : "International"));
}

export function buildStoryTabFromResult(
  story: RankedNewsItem,
  result: SingleStoryGenerationResult,
  orderIndex: number,
  durationOption: DurationOption,
  broadcastCategory?: BroadcastNewsCategory
): Tab {
  const category = normalizeNewsCategory(story.category || story.region);
  const resolvedBroadcastCategory = resolveEffectiveBroadcastCategory({
    requestedBroadcastCategory:
      result.broadcastCategory === "International" && broadcastCategory === "France"
        ? "International"
        : broadcastCategory || result.broadcastCategory,
    newsCategory: category,
    title: result.sourceArticle?.title || story.title,
    content: result.sourceArticle?.content || story.text || story.summary || story.description,
    facts: result.facts,
  });
  const eventDate = story.eventDate;
  const clusterArticles =
    story.clusterArticles && story.clusterArticles.length > 0
      ? story.clusterArticles
      : [
          {
            id: story.id,
            title: story.title,
            link: story.link,
            source: story.source,
            sourceId: story.sourceId,
            pubDate: story.pubDate,
            eventDate: story.eventDate,
            category,
          },
        ];

  const resolvedStoryFormatMode =
    result.storyFormatMode || result.manuscript.meta.storyFormatMode || "AUTO";
  const resolvedAppliedFormat =
    result.appliedStoryFormat || result.manuscript.meta.appliedStoryFormat;
  const resolvedBroadcastStyle =
    result.broadcastStyle || result.manuscript.meta.broadcastStyle;
  const resolvedEditorialLayoutMode: EditorialLayoutMode | undefined =
    result.editorialLayoutMode ||
    result.manuscript.meta.editorialLayoutMode ||
    (resolvedBroadcastStyle === "TOP_5_24H" || resolvedBroadcastStyle === "ONE_MINUTE_BRIEF"
      ? "broadcast-split"
      : undefined);

  const uniqueId = `tab-${result.projectId}-${orderIndex}-${Date.now()}`;
  const cleanedManuscript = {
    ...result.manuscript,
    meta: {
      ...result.manuscript.meta,
      articleUrl: result.projectId,
      uniqueId,
      storyFormatMode: resolvedStoryFormatMode,
      ...(resolvedAppliedFormat ? { appliedStoryFormat: resolvedAppliedFormat } : {}),
      ...(resolvedBroadcastStyle ? { broadcastStyle: resolvedBroadcastStyle } : {}),
      ...(resolvedEditorialLayoutMode ? { editorialLayoutMode: resolvedEditorialLayoutMode } : {}),
      sources: [
        ...(result.manuscript.meta.sources || []),
        ...clusterArticles
          .filter(
            (c) =>
              c.link &&
              !(result.manuscript.meta.sources || []).some((existing) => existing.url === c.link)
          )
          .map((c) => ({ name: c.source, url: c.link })),
      ],
    },
  };

  const enrichedSource = result.sourceArticle
    ? {
        ...result.sourceArticle,
        eventDate: result.sourceArticle.eventDate || eventDate,
        category,
        corroboratingSources: clusterArticles,
      }
    : undefined;

  const extractionWarning = result.sourceArticle?.extractionWarning;

  const accessStatus = result.sourceArticle?.accessStatus ?? story.accessStatus;
  const canonicalPublisher = result.sourceArticle?.canonicalPublisher ?? story.canonicalPublisher;

  const sourceMetadata =
    result.sourceMetadata ??
    (Array.isArray((result as { facts?: unknown[] }).facts)
      ? {
          facts: (result as { facts?: any[] }).facts,
          extractedAt: new Date().toISOString(),
          sourceTitle: cleanedManuscript.meta.title,
          ...(story.link ? { sourceUrl: story.link } : {}),
          ...(accessStatus ? { accessStatus } : {}),
          ...(canonicalPublisher ? { canonicalPublisher } : {}),
          ...(typeof story.independentSourceCount === "number"
            ? { independentSourceCount: story.independentSourceCount }
            : {}),
        }
      : undefined);

  return {
    storyId: uniqueId,
    articleUrl: result.projectId,
    projectId: result.projectId,
    manuscript: cleanedManuscript,
    editorialStatus: "script_generated",
    originalArticle: enrichedSource,
    ...(sourceMetadata
      ? {
          sourceMetadata: {
            ...sourceMetadata,
            ...(accessStatus && !sourceMetadata.accessStatus ? { accessStatus } : {}),
            ...(canonicalPublisher && !sourceMetadata.canonicalPublisher
              ? { canonicalPublisher }
              : {}),
            ...(typeof story.independentSourceCount === "number" &&
            sourceMetadata.independentSourceCount === undefined
              ? { independentSourceCount: story.independentSourceCount }
              : {}),
          },
        }
      : {}),
    durationOption,
    isSensitive: cleanedManuscript.meta.isSensitive,
    sources: cleanedManuscript.meta.sources,
    category,
    broadcastCategory: resolvedBroadcastCategory,
    eventDate,
    clusterArticles,
    ...(accessStatus ? { accessStatus } : {}),
    storyOrder: orderIndex + 1,
    storyFormatMode: resolvedStoryFormatMode,
    ...(resolvedAppliedFormat ? { appliedStoryFormat: resolvedAppliedFormat } : {}),
    ...(resolvedBroadcastStyle ? { broadcastStyle: resolvedBroadcastStyle } : {}),
    editorialBeats: result.editorialBeats,
    ...(result.editorialIntelligence
      ? { editorialIntelligence: result.editorialIntelligence }
      : {}),
    ...(result.visualPlan ? { visualPlan: result.visualPlan } : {}),
    ...(result.visualPlan?.editionMediaWarnings &&
    result.visualPlan.editionMediaWarnings.length > 0
      ? { editionMediaWarnings: result.visualPlan.editionMediaWarnings }
      : {}),
    extractionWarning,
    originalScriptSnapshot: cleanedManuscript.segments.map((s) => s.text || ""),
    revisions: [
      {
        timestamp: new Date().toISOString(),
        status: "script_generated",
        note: extractionWarning
          ? `Sujet #${orderIndex + 1} importé (${story.source}) — ${extractionWarning}`
          : `Sujet #${orderIndex + 1} importé dans l'édition du jour (${story.source})`,
        snapshotTexts: cleanedManuscript.segments.map((s) => s.text || ""),
      },
    ],
  };
}

function calibrateOneMinuteBriefTabs(tabs: Tab[]): Tab[] {
  const MIN_WORDS = ONE_MINUTE_BRIEF_MIN_WORDS;
  const MAX_WORDS = ONE_MINUTE_BRIEF_MAX_WORDS;
  const wps = getSpeechWordsPerSecond("ONE_MINUTE_BRIEF");
  const updated = tabs.map((tab) => ({
    ...tab,
    manuscript: {
      ...tab.manuscript,
      segments: tab.manuscript.segments.map((seg) => ({
        ...seg,
        texts: seg.texts ? seg.texts.map((t) => ({ ...t })) : seg.texts,
      })),
    },
  }));

  const countTotal = () =>
    updated.reduce(
      (sum, tab) =>
        sum +
        tab.manuscript.segments.reduce(
          (sSum, seg) => sSum + countSpokenWords(seg.text || ""),
          0
        ),
      0
    );

  const isProtectedSegment = (text: string) =>
    text.includes(UNVERIFIED_CLAIM_DISCLOSURE_FR) ||
    text.startsWith("À suivre aujourd'hui");

  const syncTabSnapshots = (tab: Tab) => {
    const newTexts = tab.manuscript.segments.map((s) => s.text || "");
    tab.originalScriptSnapshot = newTexts;
    if (tab.revisions && tab.revisions.length > 0) {
      tab.revisions = [
        {
          ...tab.revisions[0],
          snapshotTexts: newTexts,
        },
        ...tab.revisions.slice(1),
      ];
    }
    const facts = tab.sourceMetadata?.facts || [];
    const tabBroadcastStyle =
      tab.broadcastStyle ||
      tab.manuscript?.meta?.broadcastStyle ||
      (tab.manuscript?.meta?.editorialFormat === "ACTU_60S"
        ? "ONE_MINUTE_BRIEF"
        : undefined);
  // P10 — Durée cible du preset de format (EXPLICATION_150S : 150 s) au lieu
  // d'un `60` codé en dur ; sans format, pas de cible (comportement inchangé).
  const tabFormatPreset = tab.manuscript?.meta?.editorialFormat
    ? resolveEditorialFormatPreset(tab.manuscript.meta.editorialFormat)
    : undefined;
    const tabSourceCount = Math.max(
      tab.sources?.length || 0,
      (tab.externalSources?.length || 0) + (tab.originalArticle ? 1 : 0)
    );
    const quality = evaluateScriptQuality(
      tab.manuscript.segments,
      tab.originalArticle,
      facts,
      {
        isSensitive: Boolean(tab.isSensitive),
        broadcastStyle: tabBroadcastStyle,
        targetDurationSec:
          tabBroadcastStyle === "ONE_MINUTE_BRIEF" ? 60 : tabFormatPreset?.targetDurationSec,
        sourceCount: tabSourceCount,
      }
    );
    tab.manuscript.meta = {
      ...tab.manuscript.meta,
      scriptQuality: quality,
    };
    if (tab.sourceMetadata) {
      tab.sourceMetadata = {
        ...tab.sourceMetadata,
        scriptQuality: quality,
      };
    }
    const ei = recomputeTabEditorialIntelligence(tab);
    if (ei) {
      tab.editorialIntelligence = ei;
      tab.manuscript.meta.editorialIntelligence = ei;
    }
  };

  // Trim gently if total spoken words exceed MAX_WORDS
  let total = countTotal();
  const touchedTabs = new Set<number>();
  let guard = 0;
  while (total > MAX_WORDS && guard < 40) {
    guard += 1;
    let bestTabIdx = -1;
    let bestSegIdx = -1;
    let bestWords = 0;

    updated.forEach((tab, tIdx) => {
      tab.manuscript.segments.forEach((seg, sIdx) => {
        const txt = seg.text || "";
        if (isProtectedSegment(txt)) return;
        const wc = countSpokenWords(txt);
        if (wc > 10 && wc > bestWords) {
          bestWords = wc;
          bestTabIdx = tIdx;
          bestSegIdx = sIdx;
        }
      });
    });

    if (bestTabIdx < 0 || bestSegIdx < 0) break;

    const seg = updated[bestTabIdx].manuscript.segments[bestSegIdx];
    const currentText = seg.text || "";
    const targetCap = Math.max(9, bestWords - Math.min(4, total - MAX_WORDS));
    let shortened = trimTextToWordCap(currentText, targetCap, { minWords: 9 });
    if (shortened === currentText && targetCap > 9) {
      shortened = trimTextToWordCap(currentText, targetCap - 2, { minWords: 8 });
    }
    const newWords = countSpokenWords(shortened);
    if (newWords >= bestWords || !isCompleteFrenchSentence(shortened)) break;

    seg.text = shortened;
    if (seg.texts && seg.texts[0]) {
      seg.texts[0].text = shortened;
      seg.texts[0].displayText = shortened;
    }
    const duration = Math.max(3.2, Math.round((newWords / wps + 0.3) * 10) / 10);
    const start = seg.start ?? 0;
    seg.end = Math.round((start + duration) * 10) / 10;
    touchedTabs.add(bestTabIdx);
    total = countTotal();
  }

  // Expand cleanly from grounded unused facts if under MIN_WORDS (zero invented filler)
  guard = 0;
  while (total < MIN_WORDS && guard < 25) {
    guard += 1;
    let expandedOne = false;
    for (let tIdx = 0; tIdx < updated.length && total < MIN_WORDS; tIdx++) {
      const tab = updated[tIdx];
      const facts = tab.sourceMetadata?.facts || [];
      if (facts.length === 0) continue;
      const existingJoined = tab.manuscript.segments
        .map((s) => (s.text || "").toLowerCase())
        .join(" ");

      const unusedFact = facts.find((f) => {
        const cleanFact = (f.fact || "").trim();
        if (countSpokenWords(cleanFact) < 5) return false;
        const factWords = normalizeStoryTokens(cleanFact);
        if (factWords.size === 0) return false;
        const existingWords = normalizeStoryTokens(existingJoined);
        return jaccardSimilarity(factWords, existingWords) < 0.45;
      });
      if (!unusedFact) continue;

      const maxAdd = Math.min(14, 165 - total);
      if (maxAdd < 6) break;
      const addon = trimTextToWordCap(unusedFact.fact, maxAdd, { minWords: 5 });
      if (!addon || !isCompleteFrenchSentence(addon)) continue;

      // For short editions (1–3 stories), prefer adding grounded facts to the shortest non-protected segment
      const candidateIndices = tab.manuscript.segments
        .map((s, idx) => ({ idx, protected: isProtectedSegment(s.text || ""), words: countSpokenWords(s.text || "") }))
        .filter((item) => !item.protected);
      if (candidateIndices.length === 0) continue;
      const targetSegIdx =
        updated.length <= 3
          ? candidateIndices.sort((a, b) => a.words - b.words)[0].idx
          : candidateIndices[0].idx;
      const seg = tab.manuscript.segments[targetSegIdx];
      const base = (seg.text || "").trim();
      const baseWithoutClosure = base.startsWith(UNVERIFIED_CLAIM_DISCLOSURE_FR)
        ? base
        : base.replace(UNVERIFIED_CLAIM_DISCLOSURE_FR, "").trim();
      const combined = base.includes(UNVERIFIED_CLAIM_DISCLOSURE_FR)
        ? `${baseWithoutClosure} ${addon} ${UNVERIFIED_CLAIM_DISCLOSURE_FR}`.trim()
        : `${base} ${addon}`.trim();
      seg.text = combined;
      if (seg.texts && seg.texts[0]) {
        seg.texts[0].text = combined;
        seg.texts[0].displayText = combined;
      }
      const newSegWords = countSpokenWords(combined);
      const start = seg.start ?? 0;
      seg.end = Math.round((start + Math.max(3.2, newSegWords / wps + 0.3)) * 10) / 10;
      if (unusedFact.id) {
        seg.sourceFactIds = Array.from(new Set([...(seg.sourceFactIds || []), unusedFact.id]));
      }
      touchedTabs.add(tIdx);
      total = countTotal();
      expandedOne = true;
    }
    if (!expandedOne) break;
  }

  // Re-anchor sequential start/end times on touched tabs
  for (const tIdx of touchedTabs) {
    let cursor = 0;
    for (const seg of updated[tIdx].manuscript.segments) {
      const segWords = countSpokenWords(seg.text || "");
      const segDur = Math.max(3.2, Math.round((segWords / wps + 0.3) * 10) / 10);
      seg.start = Math.round(cursor * 10) / 10;
      seg.end = Math.round((cursor + segDur) * 10) / 10;
      if (seg.texts && seg.texts[0]) {
        seg.texts[0].start = seg.start;
        seg.texts[0].end = seg.end;
      }
      cursor = seg.end;
    }
    syncTabSnapshots(updated[tIdx]);
  }

  // Zero-hallucination safeguard: if grounded source facts are insufficient to reach 60s target,
  // keep the factual script untouched and attach an explicit editorial duration warning.
  const finalTotalWords = countTotal();
  if (finalTotalWords < MIN_WORDS && updated.length > 0) {
    const estimatedSec = Math.round(finalTotalWords / wps);
    const shortfallMsg = `Durée estimée insuffisante (${estimatedSec} s estimées / ${ONE_MINUTE_BRIEF_TARGET_SEC} s cible) : matière source factuelle limitée, aucun fait inventé.`;
    const leadTab = updated[0];
    if (!leadTab.extractionWarning?.includes("Durée estimée insuffisante")) {
      leadTab.extractionWarning = leadTab.extractionWarning
        ? `${leadTab.extractionWarning} ${shortfallMsg}`
        : shortfallMsg;
    }
    const ei = leadTab.editorialIntelligence || leadTab.manuscript.meta.editorialIntelligence;
    if (ei && !ei.valueAssessment.warnings.includes(shortfallMsg)) {
      const updatedEi = {
        ...ei,
        valueAssessment: {
          ...ei.valueAssessment,
          warnings: [...ei.valueAssessment.warnings, shortfallMsg],
        },
      };
      leadTab.editorialIntelligence = updatedEi;
      leadTab.manuscript.meta.editorialIntelligence = updatedEi;
    }
  }

  return updated;
}

export async function assembleDailyEdition(params: {
  stories: RankedNewsItem[];
  brand?: BrandOption;
  prompt?: string;
  durationOption?: DurationOption;
  editionTitle?: string;
  broadcastStyle?: EditionBroadcastStyle;
  generateStory?: (
    story: RankedNewsItem,
    config: Config,
    index: number,
    total: number,
    storyOptions?: GenerateManuscriptOptions
  ) => Promise<SingleStoryGenerationResult>;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}): Promise<DailyEditionAssemblyResult> {
  const {
    stories,
    brand = defaultBrands[0],
    prompt,
    durationOption = "standard",
    editionTitle,
    broadcastStyle,
    generateStory,
    onProgress,
    signal,
  } = params;

  const editionId = `edition-${Date.now().toString(36)}`;
  const baseConfig = buildDefaultConfig(editionId);
  if (brand.config?.player) {
    baseConfig.player = {
      ...baseConfig.player,
      ...brand.config.player,
    };
  }
  const editionLayoutMode: EditorialLayoutMode | undefined =
    baseConfig.player?.editorialLayoutMode ||
    (broadcastStyle === "TOP_5_24H" || broadcastStyle === "ONE_MINUTE_BRIEF"
      ? "broadcast-split"
      : undefined);
  baseConfig.manuscript.script_prompt = prompt || brand.scriptPrompt || baseConfig.manuscript.script_prompt;

  const targetStories =
    broadcastStyle === "TOP_5_24H" || broadcastStyle === "ONE_MINUTE_BRIEF"
      ? selectNonOverlappingStories(stories, 5)
      : stories;

  const basePerStoryWords =
    broadcastStyle === "ONE_MINUTE_BRIEF"
      ? targetStories.length >= 4
        ? Math.max(24, Math.min(42, Math.floor(ONE_MINUTE_BRIEF_TARGET_WORDS / Math.max(1, targetStories.length))))
        : Math.max(
            24,
            Math.min(
              ONE_MINUTE_BRIEF_TARGET_WORDS,
              Math.floor(ONE_MINUTE_BRIEF_TARGET_WORDS / Math.max(1, targetStories.length))
            )
          )
      : broadcastStyle === "TOP_5_24H"
        ? 48
        : undefined;

  const broadcastCategories = assignBroadcastCategories(targetStories);
  const internationalCount = targetStories.filter((story, idx) => {
    if (broadcastCategories[idx] === "International") return true;
    const rawCat = normalizeNewsCategory(story.category || story.region);
    return story.broadcastCategory === "International" || rawCat === "international";
  }).length;
  const worldRoundupKicker =
    broadcastStyle === "TOP_5_24H"
      ? "TOP 5 • 24 HEURES DANS LE MONDE"
      : broadcastStyle === "ONE_MINUTE_BRIEF"
        ? "MONDE EN 1 MINUTE"
        : internationalCount >= 2
          ? "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE"
          : undefined;
  const succeededTabs: Tab[] = [];
  const failedStories: FailedEditionStory[] = [];
  const selectedCategories: NewsCategory[] = [];
  let partialWarningCount = 0;
  const usedExactKeys = new Set<string>();
  const usedNearKeys = new Set<string>();

  const teaseStoryTitle =
    targetStories.length >= 2 ? targetStories[targetStories.length - 1]?.title : undefined;

  for (let i = 0; i < targetStories.length; i++) {
    const story = targetStories[i];
    const storyNumber = i + 1;
    const broadcastCategory = broadcastCategories[i];

    onProgress?.(
      `Sujet ${storyNumber}/${targetStories.length} (${broadcastCategory}) : ${story.title.slice(0, 52)}...`
    );

    if (!story.link) {
      failedStories.push({
        story,
        index: i,
        error: "URL de l'article manquante.",
      });
      continue;
    }

    try {
      // Stage 1: Full-text pass-through for World News / FreeNewsApi stories,
      // otherwise attempt article scrape with deterministic paywall / <200 char RSS fallback
      const preloadedFullText = (story.text || "").trim();
      const isFreeNewsStory = story.sourceProvider === "freenewsapi";
      let overrideArticle: GenerateManuscriptOptions["overrideArticle"];

      if (preloadedFullText.length >= 250 || (isFreeNewsStory && preloadedFullText.length >= 80)) {
        overrideArticle = {
          title: story.title,
          content: preloadedFullText,
          publisher: story.source,
          author: story.authors?.[0],
          pubdate: story.publish_date || story.pubDate,
          eventDate: story.eventDate,
          url: story.link,
          image: isFreeNewsStory ? undefined : story.image,
          extractionMethod: isFreeNewsStory ? "freenewsapi" : "worldnews-api",
          accessStatus: story.accessStatus || "api_fulltext",
          isPaywalled: false,
          canonicalPublisher: story.canonicalPublisher,
          sourceTier: story.sourceTier,
        };
      } else {
        const scrape = await scrapeArticleViaApi(story.link);
        const scrapedText = (scrape.content || "").trim();

        if (scrape.ok && scrapedText.length >= 200) {
          overrideArticle = {
            title: scrape.title || story.title,
            content: scrapedText,
            publisher: scrape.publisher || story.source,
            author: scrape.author || story.authors?.[0],
            pubdate: scrape.pubdate || story.publish_date || story.pubDate,
            eventDate: story.eventDate,
            url: scrape.url || story.link,
            image: isFreeNewsStory ? undefined : scrape.image || story.image,
            extractionMethod: scrape.extractionMethod,
            accessStatus: scrape.accessStatus || "readable",
            isPaywalled: false,
            canonicalPublisher: scrape.canonicalPublisher || story.canonicalPublisher,
            sourceTier: scrape.sourceTier || story.sourceTier,
          };
        } else {
          // If primary URL is paywalled or short, try an independent non-paywalled cluster source (zero bypass)
          const alternativeCandidates = (story.clusterArticles || []).filter(
            (c) =>
              c.link &&
              c.link !== story.link &&
              !c.isPaywalled &&
              c.accessStatus !== "paywalled" &&
              c.sourceTier !== "aggregator"
          );
          const preferredAlt = selectPreferredClusterArticle(alternativeCandidates);
          if (preferredAlt?.link) {
            const altScrape = await scrapeArticleViaApi(preferredAlt.link);
            const altText = (altScrape.content || "").trim();
            if (altScrape.ok && altText.length >= 200) {
              overrideArticle = {
                title: altScrape.title || preferredAlt.title || story.title,
                content: altText,
                publisher: altScrape.publisher || preferredAlt.source,
                author: altScrape.author || story.authors?.[0],
                pubdate: altScrape.pubdate || preferredAlt.pubDate || story.pubDate,
                eventDate: story.eventDate || preferredAlt.eventDate,
                url: altScrape.url || preferredAlt.link,
                image: isFreeNewsStory ? undefined : altScrape.image || story.image,
                extractionMethod: altScrape.extractionMethod,
                accessStatus: altScrape.accessStatus || "readable",
                isPaywalled: false,
                canonicalPublisher: altScrape.canonicalPublisher || preferredAlt.canonicalPublisher,
                sourceTier: altScrape.sourceTier || preferredAlt.sourceTier,
              };
            }
          }

          if (!overrideArticle) {
            const rssSnippet = (story.summary || story.contentSnippet || story.description || "").trim();
            if (rssSnippet.length >= 80) {
              overrideArticle = {
                title: scrape.title || story.title,
                content: rssSnippet,
                publisher: scrape.publisher || story.source,
                author: story.authors?.[0],
                pubdate: scrape.pubdate || story.publish_date || story.pubDate,
                eventDate: story.eventDate,
                url: story.link,
                image: isFreeNewsStory ? undefined : scrape.image || story.image,
                extractionMethod: "rss-fallback",
                extractionWarning: PAYWALL_PARTIAL_WARNING,
                accessStatus: scrape.isPaywalled ? "paywalled" : "partial_rss",
                isPaywalled: Boolean(scrape.isPaywalled),
                paywallReason: scrape.paywallReason,
                canonicalPublisher: scrape.canonicalPublisher || story.canonicalPublisher,
                sourceTier: scrape.sourceTier || story.sourceTier,
              };
              partialWarningCount += 1;
            } else {
              const reason =
                scrape.errorCode === "PAYWALL_BLOCKED" || scrape.isPaywalled
                  ? `Source protégée / paywalled (HTTP ${scrape.status}) et extrait RSS insuffisant (< 80 caractères).`
                  : scrape.message || "Contenu extrait inférieur à 200 caractères et aucun extrait RSS exploitable.";
              throw new Error(reason);
            }
          }
        }
      }

      const editionDateStamp = new Date().toLocaleDateString("fr-FR");
      const worldRoundupHeadlines =
        i === 0 && internationalCount >= 2 && targetStories.length >= 2
          ? targetStories
              .slice(0, 3)
              .map((s) => s.title)
              .filter(Boolean)
          : undefined;
      const storyOptions: GenerateManuscriptOptions = {
        durationOption,
        editorialFormat: "LE_JOUR_EN_CLAIR",
        ...(broadcastStyle ? { broadcastStyle } : {}),
        ...(editionLayoutMode ? { editorialLayoutMode: editionLayoutMode } : {}),
        ...(typeof basePerStoryWords === "number" ? { targetStoryWords: basePerStoryWords } : {}),
        ...(story.claimsRequiringVerification && story.claimsRequiringVerification.length > 0
          ? { claimsRequiringVerification: story.claimsRequiringVerification }
          : {}),
        isFinalEditionStory: i === targetStories.length - 1,
        storyFormatMode: "AUTO",
        storyNumber,
        broadcastCategory,
        includeColdOpenHook: i === 0,
        worldRoundupKicker: i === 0 ? worldRoundupKicker : undefined,
        isWorldRoundup: internationalCount >= 2,
        ...(worldRoundupHeadlines ? { worldRoundupHeadlines, worldRoundupDateStamp: editionDateStamp } : {}),
        teaseStoryTitle: i === 0 ? teaseStoryTitle : undefined,
        includePunchyClosing: i === targetStories.length - 1,
        usedExactKeys,
        usedNearKeys,
        overrideArticle,
        signal,
        onProgress: (stepMsg) => {
          onProgress?.(`Sujet ${storyNumber}/${targetStories.length} : ${stepMsg}`);
        },
      };

      if (signal?.aborted) {
        throw new OllamaCancelledError();
      }

      const result = generateStory
        ? await generateStory(story, baseConfig, i, targetStories.length, storyOptions)
        : await generateManuscriptFromInput("web", { url: story.link }, baseConfig, storyOptions);

      const tab = buildStoryTabFromResult(
        story,
        result,
        succeededTabs.length,
        durationOption,
        broadcastCategory
      );
      succeededTabs.push(tab);
      if (tab.category && !selectedCategories.includes(tab.category)) {
        selectedCategories.push(tab.category);
      }
    } catch (err) {
      if (isOllamaCancelledError(err) || signal?.aborted) {
        throw new OllamaCancelledError();
      }
      failedStories.push({
        story,
        index: i,
        error: err instanceof Error ? err.message : "Échec de génération du sujet",
      });
    }
  }

  if (succeededTabs.length === 0) {
    return {
      generationRecord: null,
      succeededCount: 0,
      partialWarningCount,
      failedStories,
    };
  }

  const deduplicated = applyEditionMediaDeduplication(succeededTabs);
  const calibratedTabs =
    broadcastStyle === "ONE_MINUTE_BRIEF"
      ? calibrateOneMinuteBriefTabs(deduplicated.tabs)
      : deduplicated.tabs;

  // P4.2: Attach cross-story geographic transition bridges (`directorCue.geoBridge`) and
  // derive grounded multi-story closingSynthesis from covered editorial impactTag categories
  const collectedImpactTags: Array<string | undefined> = [];
  const finalTabs: Tab[] = calibratedTabs.map((tab, tabIdx) => {
    const segs = [...tab.manuscript.segments];
    if (segs.length > 0 && tabIdx > 0) {
      const prevTab = calibratedTabs[tabIdx - 1];
      const prevAnchorSeg =
        prevTab.manuscript.segments[prevTab.manuscript.segments.length - 1] ||
        prevTab.manuscript.segments[0];
      const curLeadSeg = segs[0];
      const bridge = buildGeographicTransitionBridge(
        prevAnchorSeg
          ? {
              text: prevAnchorSeg.text,
              title: prevTab.manuscript.meta.title,
              directorCue: prevAnchorSeg.directorCue,
              facts: prevTab.sourceMetadata?.facts,
            }
          : null,
        {
          text: curLeadSeg.text,
          title: tab.manuscript.meta.title,
          directorCue: curLeadSeg.directorCue,
          facts: tab.sourceMetadata?.facts,
        },
        "fr"
      );
      if (bridge && curLeadSeg.directorCue) {
        segs[0] = {
          ...curLeadSeg,
          directorCue: {
            ...curLeadSeg.directorCue,
            geoBridge: bridge,
          },
        };
      }
    }

    for (const seg of segs) {
      const tag =
        seg.directorCue?.impactTag ||
        inferEditorialImpactTag({
          text: seg.text || "",
          title: tab.manuscript.meta.title,
          category: String(seg.category || tab.broadcastCategory || tab.category || ""),
          facts: tab.sourceMetadata?.facts,
        });
      if (tag) collectedImpactTags.push(tag);
    }

    if (segs === tab.manuscript.segments) {
      return tab;
    }
    return {
      ...tab,
      manuscript: {
        ...tab.manuscript,
        segments: segs,
      },
    };
  });

  const closingSynthesis = buildGroundedClosingSynthesis({
    impactTags: collectedImpactTags,
    language: "fr",
    storyCount: finalTabs.length,
  });

  if (closingSynthesis && finalTabs.length > 0) {
    const lastIdx = finalTabs.length - 1;
    finalTabs[lastIdx] = {
      ...finalTabs[lastIdx],
      manuscript: {
        ...finalTabs[lastIdx].manuscript,
        meta: {
          ...finalTabs[lastIdx].manuscript.meta,
          closingSynthesis,
        },
      },
    };
  }

  const nowIso = new Date().toISOString();
  const formattedDate = new Date().toLocaleDateString("fr-FR");
  const defaultTitle =
    broadcastStyle === "TOP_5_24H"
      ? TOP_5_24H_EDITION_TITLE
      : broadcastStyle === "ONE_MINUTE_BRIEF"
        ? ONE_MINUTE_BRIEF_EDITION_TITLE
        : `Édition du ${formattedDate}`;
  const finalTitle = editionTitle?.trim() || defaultTitle;
  const leadHeadline = extractLeadHeadlineFromTabs(finalTabs);
  const displayProjectName = deriveSavedProjectDisplayTitle({
    rawTitle: finalTitle,
    tabs: finalTabs,
    broadcastStyle,
    createdDate: nowIso,
    updatedAt: nowIso,
  });

  const editionMeta: EditionMetadata = {
    isDailyEdition: true,
    editionDate: nowIso,
    editionTitle: finalTitle,
    editorialFormat: "LE_JOUR_EN_CLAIR",
    ...(broadcastStyle ? { broadcastStyle } : {}),
    ...(editionLayoutMode ? { editorialLayoutMode: editionLayoutMode } : {}),
    storyCount: finalTabs.length,
    selectedCategories,
    ...(worldRoundupKicker ? { worldRoundupKicker } : {}),
    ...(closingSynthesis ? { closingSynthesis } : {}),
    createdAt: nowIso,
  };

  const generationRecord: GenerationRecord = {
    id: editionId,
    projectId: editionId,
    brandId: brand.id,
    config: baseConfig,
    project: {
      id: editionId,
      name: displayProjectName,
      isUserSaved: true,
      isDailyEdition: true,
      storyCount: finalTabs.length,
      editionDate: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(broadcastStyle ? { broadcastStyle } : {}),
      ...(leadHeadline ? { leadHeadline } : {}),
    },
    edition: editionMeta,
    data: finalTabs,
    editorialStatus: "script_generated",
    originalArticle: finalTabs[0]?.originalArticle,
    createdDate: nowIso,
    updatedAt: nowIso,
  };

  return {
    generationRecord,
    succeededCount: finalTabs.length,
    partialWarningCount,
    failedStories,
  };
}
