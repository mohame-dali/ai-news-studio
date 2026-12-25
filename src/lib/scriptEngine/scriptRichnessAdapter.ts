/**
 * AI News Studio — Clean Script Richness Adapter
 *
 * Single thin integration point connecting:
 * - `antiRepetition.ts`
 * - `lexicalMetricsFr.ts`
 * - `frenchStyleRulesLinter.ts` (deterministic rules + optional server-routed LanguageTool)
 * - `pass3bPolish.ts` (strictly flag-gated, 1 bounded retry)
 * - `contextEnricher.ts` (strictly flag-gated, backend `safeFetch` route, `background_context` only)
 * - `scriptDriftAudit.ts`
 */

import type { FactLedgerResult } from "./pass1FactLedger";
import type { BroadcastScriptResult } from "./pass2BroadcastScript";
import {
  auditCrossSlotDuplication,
  detectNgramRepetitions,
} from "./antiRepetition";
import { analyzeFrenchLexicalMetrics } from "./lexicalMetricsFr";
import {
  checkLanguageToolViaServer,
  lintFrenchTextRules,
  type StyleLintIssue,
} from "./frenchStyleRulesLinter";
import {
  polishPass3bScriptWithReport,
  stripSpokenVigilanceInjection,
  type Pass3bPolishOutcome,
} from "./pass3bPolish";
import {
  fetchFrenchWikipediaBackground,
  type WikipediaSummaryResult,
} from "./contextEnricher";
import {
  auditScriptDriftAndCompliance,
  type ScriptDriftAuditReport,
} from "./scriptDriftAudit";
import {
  getScriptEngineFlags,
  PASS3B_POLISH_THRESHOLDS,
  type ScriptEngineFlags,
} from "./featureFlags";
import {
  auditBroadcastCraft,
  type BroadcastCraftReport,
  type BroadcastVisualBeatInput,
} from "./broadcastCraftAudit";
import type { NewsroomStyleProfile } from "./newsroomStyleRules";

export interface ScriptRichnessReport {
  wordCount: number;
  sentenceCount: number;
  mattr: number;
  mtld: number;
  kandelMoles: number;
  avgSentenceWords: number;
  lexicalRichnessScore: number;
  repeated2Grams: Array<{ ngram: string; count: number }>;
  repeated3Grams: Array<{ ngram: string; count: number }>;
  repeated4Grams: Array<{ ngram: string; count: number }>;
  repeatedOpenings: Array<{ opening: string; count: number }>;
  maxCrossSlotJaccard: number;
  flaggedCrossSlotPairs: Array<{ slotA: string; slotB: string; jaccardSimilarity: number }>;
  styleLintIssues: StyleLintIssue[];
  styleLintPassed: boolean;
  polishTriggered: boolean;
  polishApplied: boolean;
  polishRejectedReason?: string;
  factualDriftFlags: string[];
  temporalWarnings: string[];
  contradictionsDetected: string[];
  editorialNotesCount: number;
  backgroundContextUsed?: boolean;
  backgroundContext?: WikipediaSummaryResult[];
  broadcastCraft?: BroadcastCraftReport;
}

export interface EvaluateScriptRichnessOptions {
  flags?: Partial<ScriptEngineFlags>;
  driftAudit?: ScriptDriftAuditReport | null;
  polishOutcome?: Pick<Pass3bPolishOutcome, "triggered" | "applied" | "rejectedReason"> | null;
  backgroundContext?: WikipediaSummaryResult[];
  extraStyleIssues?: StyleLintIssue[];
  visualSequence?: BroadcastVisualBeatInput[];
  spokenSlots?: string[];
  hookText?: string;
  closingText?: string;
  profileId?: NewsroomStyleProfile;
}

export function evaluateScriptRichness(
  slots: Record<string, string>,
  options: EvaluateScriptRichnessOptions = {}
): ScriptRichnessReport | undefined {
  const flags = getScriptEngineFlags(options.flags);
  if (!flags.enableRichnessDiagnostics) {
    return undefined;
  }

  const slotTexts = Object.values(slots)
    .map((t) => (t || "").trim())
    .filter(Boolean);
  const combinedText = slotTexts.join(" ");

  const lexical = analyzeFrenchLexicalMetrics(combinedText);
  const ngrams = detectNgramRepetitions(slotTexts);
  const duplication = auditCrossSlotDuplication(slots, PASS3B_POLISH_THRESHOLDS.crossSlotJaccard);
  const maxCrossSlotJaccard =
    duplication.length > 0
      ? Math.max(...duplication.map((d) => d.jaccardSimilarity))
      : 0;
  const flaggedCrossSlotPairs = duplication
    .filter((d) => d.isFlagged)
    .map(({ slotA, slotB, jaccardSimilarity }) => ({
      slotA,
      slotB,
      jaccardSimilarity,
    }));

  const deterministicLint = lintFrenchTextRules(combinedText);
  const styleLintIssues = [
    ...deterministicLint.issues,
    ...(options.extraStyleIssues || []),
  ];

  const drift = options.driftAudit || null;
  const polish = options.polishOutcome || null;
  const backgroundContext =
    options.backgroundContext && options.backgroundContext.length > 0
      ? options.backgroundContext.map((item) => ({
          ...item,
          sourceType: "background_context" as const,
        }))
      : undefined;

  const broadcastCraft = auditBroadcastCraft({
    spokenSlots: options.spokenSlots ?? slotTexts,
    hookText: options.hookText,
    closingText: options.closingText,
    visualSequence: options.visualSequence,
    profileId: options.profileId,
  });

  return {
    wordCount: lexical.wordCount,
    sentenceCount: lexical.sentenceCount,
    mattr: lexical.mattr,
    mtld: lexical.mtld,
    kandelMoles: lexical.kandelMoles,
    avgSentenceWords: lexical.avgSentenceWords,
    lexicalRichnessScore: lexical.lexicalRichnessScore,
    repeated2Grams: ngrams.repeated2Grams,
    repeated3Grams: ngrams.repeated3Grams,
    repeated4Grams: ngrams.repeated4Grams,
    repeatedOpenings: ngrams.repeatedOpenings,
    maxCrossSlotJaccard: Number(maxCrossSlotJaccard.toFixed(3)),
    flaggedCrossSlotPairs,
    styleLintIssues,
    styleLintPassed: styleLintIssues.filter((i) => i.severity === "error").length === 0,
    polishTriggered: Boolean(polish?.triggered),
    polishApplied: Boolean(polish?.applied),
    ...(polish?.rejectedReason ? { polishRejectedReason: polish.rejectedReason } : {}),
    factualDriftFlags: drift?.factualDriftFlags || [],
    temporalWarnings: drift?.temporalWarnings || [],
    contradictionsDetected: drift?.contradictionsDetected || [],
    editorialNotesCount: drift?.editorialNotes.length || 0,
    ...(backgroundContext
      ? { backgroundContextUsed: true, backgroundContext }
      : {}),
    broadcastCraft,
  };
}

export function buildSlotsFromBroadcastScript(
  script: BroadcastScriptResult
): Record<string, string> {
  const slots: Record<string, string> = {};
  const hook = script.hooks[script.selectedHookIndex]?.text;
  if (hook) slots.hook = hook;
  script.beats.forEach((b, idx) => {
    slots[`beat_${idx}_onScreen`] = b.onScreenHook;
    slots[`beat_${idx}_spoken`] = b.spokenText;
  });
  if (script.closingSynthesis) slots.closing = script.closingSynthesis;
  return slots;
}

export function buildSlotsFromSegments(
  segments: Array<{ id?: string | number; slotType?: string; text?: string; texts?: Array<{ text?: string; displayText?: string }> }>
): Record<string, string> {
  const slots: Record<string, string> = {};
  segments.forEach((seg, idx) => {
    const spoken = (seg.text || seg.texts?.[0]?.displayText || seg.texts?.[0]?.text || "").trim();
    if (!spoken) return;
    const key = seg.slotType ? `${String(seg.slotType).toLowerCase()}_${idx}` : `seg_${idx}`;
    slots[key] = spoken;
  });
  return slots;
}

export function buildVisualSequenceFromSegments(
  segments: Array<{
    type?: string;
    graphicMode?: string;
    text?: string;
    texts?: Array<{ text?: string; displayText?: string }>;
    audioDuration?: number;
    start?: number;
    end?: number;
    slotType?: string;
    scene?: { type?: string };
    visualRequirement?: { recommendedScene?: { type?: string } };
  }>
): BroadcastVisualBeatInput[] {
  return segments.map((seg) => {
    const spoken = (seg.text || seg.texts?.[0]?.displayText || seg.texts?.[0]?.text || "").trim();
    const wordCount = spoken ? (spoken.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0) : 0;
    const computedDuration =
      typeof seg.audioDuration === "number" && seg.audioDuration > 0
        ? seg.audioDuration
        : typeof seg.end === "number" && typeof seg.start === "number" && seg.end > seg.start
          ? seg.end - seg.start
          : undefined;
    const visualType =
      seg.scene?.type ||
      seg.visualRequirement?.recommendedScene?.type ||
      (seg.graphicMode && seg.graphicMode !== "none" ? seg.graphicMode : undefined) ||
      seg.type ||
      "documentary";

    return {
      visualType,
      wordCount,
      durationSec: computedDuration,
      label: seg.slotType,
    };
  });
}

export async function runPostPass2ScriptPipeline(params: {
  title: string;
  bodyContent: string;
  ledger: FactLedgerResult;
  script: BroadcastScriptResult;
  flags?: Partial<ScriptEngineFlags>;
  signal?: AbortSignal;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  polishGenerateFn?: Parameters<typeof polishPass3bScriptWithReport>[0]["generateFn"];
}): Promise<{
  script: BroadcastScriptResult;
  driftAudit: ScriptDriftAuditReport;
  richnessReport?: ScriptRichnessReport;
  polishOutcome: Pass3bPolishOutcome;
}> {
  const flags = getScriptEngineFlags(params.flags);

  // Never allow "Point de vigilance" to slip into spoken output from LLM output
  const sanitizedInput: BroadcastScriptResult = {
    ...params.script,
    beats: params.script.beats.map((b) => ({
      ...b,
      spokenText: stripSpokenVigilanceInjection(b.spokenText),
    })),
    closingSynthesis: stripSpokenVigilanceInjection(params.script.closingSynthesis),
  };

  let polishOutcome: Pass3bPolishOutcome = {
    script: sanitizedInput,
    triggered: false,
    applied: false,
  };

  if (flags.enablePass3bPolish) {
    polishOutcome = await polishPass3bScriptWithReport({
      title: params.title,
      script: sanitizedInput,
      ledger: params.ledger,
      bodyContent: params.bodyContent,
      signal: params.signal,
      generateFn: params.polishGenerateFn,
    });
  }

  const finalScript = polishOutcome.script;
  const driftAudit = auditScriptDriftAndCompliance({
    title: params.title,
    bodyContent: params.bodyContent,
    ledger: params.ledger,
    script: finalScript,
  });

  const slots = buildSlotsFromBroadcastScript(finalScript);
  const combinedSpoken = Object.values(slots).join(" ");

  const extraStyleIssues = flags.enableLanguageToolCheck
    ? await checkLanguageToolViaServer(combinedSpoken, {
        enabled: true,
        apiBase: params.apiBase,
        fetchImpl: params.fetchImpl,
      })
    : [];

  let backgroundContext: WikipediaSummaryResult[] | undefined;
  if (flags.enableWikipediaContextEnrichment && params.title.trim().length >= 3) {
    const wiki = await fetchFrenchWikipediaBackground(params.title, {
      enabled: true,
      apiBase: params.apiBase,
      fetchImpl: params.fetchImpl,
    });
    if (wiki) {
      backgroundContext = [wiki];
    }
  }

  const spokenOnlySlots = [
    finalScript.hooks[finalScript.selectedHookIndex]?.text,
    ...finalScript.beats.map((b) => b.spokenText),
    finalScript.closingSynthesis,
  ].filter((t): t is string => Boolean(t && t.trim()));

  const visualSequence: BroadcastVisualBeatInput[] = finalScript.beats.map((b) => ({
    visualType: b.visualCue?.visualType || "documentary",
    wordCount: b.spokenText ? (b.spokenText.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0) : 0,
    label: b.role,
  }));

  const richnessReport = evaluateScriptRichness(slots, {
    flags,
    driftAudit,
    polishOutcome,
    extraStyleIssues,
    backgroundContext,
    spokenSlots: spokenOnlySlots,
    visualSequence,
    hookText: finalScript.hooks[finalScript.selectedHookIndex]?.text || spokenOnlySlots[0],
    closingText: finalScript.closingSynthesis || spokenOnlySlots[spokenOnlySlots.length - 1],
  });

  return {
    script: finalScript,
    driftAudit,
    richnessReport,
    polishOutcome,
  };
}
