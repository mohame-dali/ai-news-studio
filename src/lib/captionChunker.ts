import {
  getSubtitleTokens,
  type TimedWord,
} from "@/lib/wordHighlight";
import {
  alignWordTimingsToDisplay,
  parsePronunciationText,
  type RawTimingInput,
} from "@/lib/captionTextProcessor";
import {
  getCaptionSafeZoneProfile,
  type CaptionSafeZoneProfile,
  type CaptionSafeZoneProfileId,
} from "@/scenes/renderSpec";
import type { WordTimingSpan } from "@/types";

export type CaptionTokenEmphasis =
  | "normal"
  | "entity"
  | "location"
  | "stat"
  | "impact";

export interface CaptionToken {
  index: number;
  text: string;
  startSec: number;
  endSec: number;
  emphasis: CaptionTokenEmphasis;
  accentColor?: string;
}

export interface CaptionCue {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
  lines: string[];
  tokens: CaptionToken[];
  isRtl: boolean;
}

export interface CaptionEmphasisContext {
  entities?: string[];
  locations?: string[];
  impactTag?: string;
  keyStatValue?: string;
  keyStatCard?: { value?: string; label?: string } | null;
}

const WEAK_TRAILING_WORDS = new Set([
  // French function words & clitics
  "de",
  "du",
  "des",
  "le",
  "la",
  "les",
  "et",
  "à",
  "a",
  "au",
  "aux",
  "en",
  "un",
  "une",
  "ou",
  "où",
  "ce",
  "cet",
  "cette",
  "ces",
  "son",
  "sa",
  "ses",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "tes",
  "leur",
  "leurs",
  "nos",
  "vos",
  "qui",
  "que",
  "qu",
  "ne",
  "dans",
  "sur",
  "sous",
  "par",
  "pour",
  "avec",
  "sans",
  "chez",
  "vers",
  "entre",
  "si",
  "ni",
  // English function words
  "the",
  "an",
  "of",
  "to",
  "in",
  "on",
  "and",
  "or",
  "for",
  "with",
  "at",
  "by",
  "from",
  "as",
  "is",
  "are",
  // Arabic prepositions & particles
  "من",
  "في",
  "على",
  "إلى",
  "عن",
  "و",
  "أو",
  "أن",
  "إن",
  "هذا",
  "هذه",
  "التي",
  "الذي",
]);

const CLAUSE_CONJUNCTIONS = new Set([
  "et",
  "mais",
  "donc",
  "or",
  "car",
  "puis",
  "puisque",
  "lorsque",
  "quand",
  "tandis",
  "alors",
  "cependant",
  "pourquoi",
  "comment",
  "and",
  "but",
  "yet",
  "so",
  "while",
  "because",
  "although",
  "whereas",
  "لكن",
  "بينما",
  "لأن",
  "و",
]);

const EMPHASIS_STOPWORDS = new Set([
  ...WEAK_TRAILING_WORDS,
  ...CLAUSE_CONJUNCTIONS,
  "plus",
  "moins",
  "très",
  "bien",
  "tout",
  "tous",
  "toute",
  "toutes",
  "être",
  "avoir",
  "fait",
  "faire",
  "selon",
  "contre",
  "après",
  "avant",
  "depuis",
  "pendant",
  "cette",
  "more",
  "very",
  "that",
  "this",
  "these",
  "those",
]);

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function stripTokenEdgePunctuation(raw: string): string {
  return raw
    .replace(/^[\s.,;:!?«»"'()[\]{}—–\-،؛؟]+|[\s.,;:!?«»"'()[\]{}—–\-،؛؟]+$/gu, "")
    .trim();
}

function normalizeMatchToken(raw: string): string {
  return stripTokenEdgePunctuation(raw)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function extractSubTokens(raw: string): string[] {
  const clean = stripTokenEdgePunctuation(raw);
  if (!clean) return [];
  // Handle French apostrophes cleanly: l'OTAN -> ["lotan", "otan"]
  const normFull = normalizeMatchToken(clean);
  const apostropheSplit = normFull.split(/['’]/u).filter(Boolean);
  return Array.from(new Set([normFull, ...apostropheSplit].filter(Boolean)));
}

/**
 * Checks whether `token` is a weak grammatical tail word (`de`, `le`, `the`, `في`, etc.)
 * that should NOT be stranded alone at the end of a line or subtitle chunk.
 */
export function isWeakTrailingWord(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return true;
  if (/[\p{L}\p{N}]['’]$/u.test(trimmed)) return true;
  const cleaned = stripTokenEdgePunctuation(trimmed)
    .toLowerCase()
    .normalize("NFC");
  if (!cleaned) return true;
  return WEAK_TRAILING_WORDS.has(cleaned);
}

function endsWithSentencePunctuation(token: string): boolean {
  // « ; » et « : » sont des pauses en typographie française, pas des fins de
  // phrase : elles gardent le bonus de pause (endsWithPausePunctuation), pas
  // le bonus de fin de phrase (+130/+140).
  return /[.!?—–؟]$/u.test(token.trim());
}

function endsWithPausePunctuation(token: string): boolean {
  return /[.,;:!?—–،؛؟]$/u.test(token.trim());
}

function startsClauseConjunction(token: string): boolean {
  const cleaned = stripTokenEdgePunctuation(token).toLowerCase();
  return CLAUSE_CONJUNCTIONS.has(cleaned);
}

/**
 * Detects RTL directionality: true when explicit `language` begins with `"ar"`
 * or text is predominantly Arabic / Hebrew RTL script.
 */
export function isArabicOrRtlText(text: string, language?: string | null): boolean {
  const lang = (language || "").trim().toLowerCase();
  if (lang === "ar" || lang.startsWith("ar-") || lang.startsWith("ar_") || lang === "arabic") {
    return true;
  }
  const clean = text.trim();
  if (!clean) return false;
  const rtlMatches = clean.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0590-\u05FF]/gu) || [];
  if (rtlMatches.length === 0) return false;
  const latinMatches = clean.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/gu) || [];
  return rtlMatches.length >= latinMatches.length;
}

function buildContextTermSet(
  items: Array<string | undefined | null> | undefined,
  options: { allowNumericShort?: boolean } = {}
): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(items)) return set;

  for (const entry of items) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    const parts = entry.trim().split(/[\s/()+,]+/u).filter(Boolean);
    for (const part of parts) {
      for (const candidate of extractSubTokens(part)) {
        const hasDigit = /\d/u.test(candidate);
        if (options.allowNumericShort && hasDigit) {
          set.add(candidate);
          // Also index pure digit core (e.g. "42%" -> "42")
          const numericCore = candidate.replace(/[^\d.,]/g, "");
          if (numericCore) set.add(numericCore);
          continue;
        }
        if (candidate.length >= 3 && !EMPHASIS_STOPWORDS.has(candidate)) {
          set.add(candidate);
        }
      }
    }
  }
  return set;
}

/**
 * Deterministically classifies whether a subtitle token merits broadcast accent styling
 * (`#EF4444` for impact alerts or `#FACC15` for entities, locations, and decisive statistics).
 * Zero randomness — strictly grounded against editorial metadata.
 */
export function classifyCaptionTokenEmphasis(
  token: string,
  context?: CaptionEmphasisContext | null
): { emphasis: CaptionTokenEmphasis; accentColor?: string } {
  if (!context || !token.trim()) {
    return { emphasis: "normal" };
  }

  const tokenCandidates = extractSubTokens(token);
  if (tokenCandidates.length === 0) {
    return { emphasis: "normal" };
  }

  const numericCore = normalizeMatchToken(token).replace(/[^\d.,]/g, "");
  const allCandidates = numericCore
    ? Array.from(new Set([...tokenCandidates, numericCore]))
    : tokenCandidates;

  // 1. Impact tag (#EF4444)
  const impactTerms = buildContextTermSet([context.impactTag]);
  for (const cand of tokenCandidates) {
    if (impactTerms.has(cand)) {
      return { emphasis: "impact", accentColor: "#EF4444" };
    }
  }

  // 2. Key stat value (#FACC15)
  const statTerms = buildContextTermSet(
    [context.keyStatValue, context.keyStatCard?.value],
    { allowNumericShort: true }
  );
  if (statTerms.size > 0) {
    for (const cand of allCandidates) {
      if (statTerms.has(cand)) {
        return { emphasis: "stat", accentColor: "#FACC15" };
      }
    }
  }

  // 3. Locations (#FACC15)
  const locationTerms = buildContextTermSet(context.locations);
  for (const cand of tokenCandidates) {
    if (locationTerms.has(cand)) {
      return { emphasis: "location", accentColor: "#FACC15" };
    }
  }

  // 4. Entities (#FACC15)
  const entityTerms = buildContextTermSet(context.entities);
  for (const cand of tokenCandidates) {
    if (entityTerms.has(cand)) {
      return { emphasis: "entity", accentColor: "#FACC15" };
    }
  }

  return { emphasis: "normal" };
}

function splitLandscapeLines(
  tokens: string[],
  maxLines: number,
  maxCharsPerLine: number
): { lines: string[]; fits: boolean } {
  if (tokens.length === 0) return { lines: [], fits: true };
  const joined = tokens.join(" ");
  if (maxLines <= 1 || joined.length <= Math.min(36, maxCharsPerLine)) {
    return {
      lines: [joined],
      fits: joined.length <= maxCharsPerLine,
    };
  }

  let bestScore = Number.NEGATIVE_INFINITY;
  let bestLines: string[] = [joined];
  let foundValid = false;

  for (let k = 1; k < tokens.length; k++) {
    const l1 = tokens.slice(0, k).join(" ");
    const l2 = tokens.slice(k).join(" ");
    if (l1.length > maxCharsPerLine || l2.length > maxCharsPerLine) {
      continue;
    }
    foundValid = true;
    let score = 0;
    if (endsWithSentencePunctuation(tokens[k - 1])) score += 120;
    else if (endsWithPausePunctuation(tokens[k - 1])) score += 80;
    if (startsClauseConjunction(tokens[k])) score += 45;
    if (isWeakTrailingWord(tokens[k - 1])) score -= 180;
    const balanceDiff = Math.abs(l1.length - l2.length);
    score -= balanceDiff * 1.4;
    if (l1.length >= 16 && l2.length >= 12) score += 20;

    if (score > bestScore) {
      bestScore = score;
      bestLines = [l1, l2];
    }
  }

  if (foundValid) {
    return { lines: bestLines, fits: true };
  }

  if (joined.length <= maxCharsPerLine) {
    return { lines: [joined], fits: true };
  }

  // Fallback greedy wrap across <= maxLines
  const wrapped: string[] = [];
  let cur = "";
  for (const tok of tokens) {
    const next = cur ? `${cur} ${tok}` : tok;
    if (cur && next.length > maxCharsPerLine) {
      wrapped.push(cur);
      cur = tok;
    } else {
      cur = next;
    }
  }
  if (cur) wrapped.push(cur);

  // Ne jamais tronquer silencieusement : si le texte déborde, renvoyer
  // toutes les lignes avec fits: false pour que l'appelant ne prenne pas
  // ce découpage comme valide — les mots restent visibles dans cue.text.
  return {
    lines: wrapped,
    fits:
      wrapped.length <= maxLines &&
      wrapped.every((ln) => ln.length <= maxCharsPerLine),
  };
}

function resolveProfileObject(
  profile: CaptionSafeZoneProfile | CaptionSafeZoneProfileId
): CaptionSafeZoneProfile {
  return typeof profile === "string"
    ? getCaptionSafeZoneProfile(profile)
    : profile;
}

function normalizeWordsAndTimings(
  wordsInput: string | string[] | TimedWord[] | WordTimingSpan[],
  timingsInput: RawTimingInput[] | null | undefined,
  fallbackDurationSec?: number
): WordTimingSpan[] {
  let cleanWords: string[];
  let derivedRawTimings: RawTimingInput[] | null | undefined = timingsInput;

  if (typeof wordsInput === "string") {
    const parsed = parsePronunciationText(wordsInput);
    cleanWords = getSubtitleTokens(parsed.displayText);
  } else if (Array.isArray(wordsInput) && wordsInput.length > 0) {
    const first = wordsInput[0];
    if (typeof first === "string") {
      const joined = (wordsInput as string[]).join(" ");
      cleanWords = getSubtitleTokens(parsePronunciationText(joined).displayText);
    } else {
      const timedList = wordsInput as Array<TimedWord | WordTimingSpan>;
      const joined = timedList
        .map((item) => ("text" in item ? item.text : item.word))
        .join(" ");
      cleanWords = getSubtitleTokens(parsePronunciationText(joined).displayText);
      if (!derivedRawTimings || derivedRawTimings.length === 0) {
        derivedRawTimings = timedList;
      }
    }
  } else {
    cleanWords = [];
  }

  if (cleanWords.length === 0) return [];

  const displayText = cleanWords.join(" ");
  const inferredDuration =
    typeof fallbackDurationSec === "number" &&
    Number.isFinite(fallbackDurationSec) &&
    fallbackDurationSec > 0
      ? fallbackDurationSec
      : Math.max(1.5, roundMs(cleanWords.length / 2.6));

  return alignWordTimingsToDisplay(
    displayText,
    derivedRawTimings,
    inferredDuration
  );
}

/**
 * Chunks caption words on semantic phrase boundaries (punctuation & clause conjunctions)
 * without stranding orphaned weak trailing words, obeying the target safe-zone profile:
 * - `vertical-broadcast-split` & `vertical-classic-bottom` (9:16): 3-5 words/chunk
 * - `landscape-full-broadcast` (16:9): <= 2 lines, 32-42 chars/line, ~15-20 chars/sec reading speed
 */
export function chunkCaptionWords(
  words: string | string[] | TimedWord[] | WordTimingSpan[],
  timings?: RawTimingInput[] | null,
  profile: CaptionSafeZoneProfile | CaptionSafeZoneProfileId = "vertical-classic-bottom",
  options?: {
    language?: string | null;
    emphasisContext?: CaptionEmphasisContext | null;
    durationSec?: number;
  }
): CaptionCue[] {
  const resolvedProfile = resolveProfileObject(profile);
  const alignedSpans = normalizeWordsAndTimings(
    words,
    timings,
    options?.durationSec
  );
  if (alignedSpans.length === 0) return [];

  const fullText = alignedSpans.map((s) => s.word).join(" ");
  const rtl = isArabicOrRtlText(fullText, options?.language);
  const emphasisCtx = options?.emphasisContext;

  const isLandscape = resolvedProfile.aspect === "16:9";
  const N = alignedSpans.length;
  const minWords = resolvedProfile.minWordsPerChunk;
  const maxWords = resolvedProfile.maxWordsPerChunk;

  const chunkRanges: Array<{ start: number; end: number; lines: string[] }> = [];
  let start = 0;

  while (start < N) {
    const remaining = N - start;

    if (!isLandscape) {
      // 9:16 Vertical safe-zone chunking (3-5 words)
      if (remaining <= maxWords) {
        const text = alignedSpans
          .slice(start, N)
          .map((s) => s.word)
          .join(" ");
        chunkRanges.push({ start, end: N, lines: [text] });
        break;
      }

      const candMin = Math.min(N, start + Math.max(2, minWords));
      const candMax = Math.min(N, start + maxWords);

      let bestEnd = candMax;
      let bestScore = Number.NEGATIVE_INFINITY;

      // Allow breaking at 2 words ONLY if sentence punctuation occurs right there and >= minWords remains
      const scanFrom =
        start + 2 < N &&
        endsWithSentencePunctuation(alignedSpans[start + 1].word) &&
        N - (start + 2) >= minWords
          ? start + 2
          : candMin;

      for (let end = scanFrom; end <= candMax; end++) {
        const size = end - start;
        const tailRemaining = N - end;
        const lastTok = alignedSpans[end - 1].word;
        const nextTok = end < N ? alignedSpans[end].word : "";

        let score = 0;
        if (size >= minWords && size <= maxWords) score += 20;
        if (endsWithSentencePunctuation(lastTok)) score += 130;
        else if (endsWithPausePunctuation(lastTok)) score += 85;
        if (nextTok && startsClauseConjunction(nextTok)) score += 50;
        if (isWeakTrailingWord(lastTok)) score -= 180;
        if (tailRemaining > 0 && tailRemaining < minWords) {
          score -= tailRemaining === 1 ? 220 : 120;
        }
        // Prefer balanced ~4 words when other factors tie
        score += 10 - Math.abs(size - 4) * 3;

        if (score > bestScore) {
          bestScore = score;
          bestEnd = end;
        }
      }

      const chunkTokens = alignedSpans.slice(start, bestEnd).map((s) => s.word);
      chunkRanges.push({
        start,
        end: bestEnd,
        lines: [chunkTokens.join(" ")],
      });
      start = bestEnd;
      continue;
    }

    // 16:9 Landscape Broadcast chunking (max 2 lines, <= 42 chars/line, ~15-20 chars/sec)
    const maxCharsLine = resolvedProfile.maxCharsPerLine; // 42
    const maxLines = resolvedProfile.maxLines; // 2

    const allRemainingTokens = alignedSpans.slice(start, N).map((s) => s.word);
    const fullRemainingFit = splitLandscapeLines(
      allRemainingTokens,
      maxLines,
      maxCharsLine
    );
    const fullRemainingChars = allRemainingTokens.join(" ").length;
    const fullRemainingDur = Math.max(
      0.5,
      alignedSpans[N - 1].endSec - alignedSpans[start].startSec
    );
    const fullRemainingCps = fullRemainingChars / fullRemainingDur;

    if (fullRemainingFit.fits && fullRemainingCps <= resolvedProfile.targetCharsPerSecMax + 4) {
      chunkRanges.push({
        start,
        end: N,
        lines: fullRemainingFit.lines,
      });
      break;
    }

    let bestEnd = start + 1;
    let bestLines: string[] = [alignedSpans[start].word];
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let end = start + 1; end <= N; end++) {
      const candidateTokens = alignedSpans.slice(start, end).map((s) => s.word);
      const fit = splitLandscapeLines(candidateTokens, maxLines, maxCharsLine);
      if (!fit.fits) {
        if (end > start + 1) break;
        // Single overly long token fallback
        bestEnd = end;
        bestLines = fit.lines;
        break;
      }

      const charCount = candidateTokens.join(" ").length;
      const dur = Math.max(
        0.35,
        alignedSpans[end - 1].endSec - alignedSpans[start].startSec
      );
      const cps = charCount / dur;
      const lastTok = candidateTokens[candidateTokens.length - 1];
      const nextTok = end < N ? alignedSpans[end].word : "";
      const tailRemaining = N - end;

      let score = 0;
      if (charCount >= 28 && charCount <= maxCharsLine * 2) score += 25;
      if (fit.lines.length === 2) {
        const line1Ok =
          fit.lines[0].length >= resolvedProfile.minCharsPerLine &&
          fit.lines[0].length <= maxCharsLine;
        const line2Ok = fit.lines[1].length <= maxCharsLine;
        if (line1Ok && line2Ok) score += 20;
      }
      if (
        cps >= resolvedProfile.targetCharsPerSecMin &&
        cps <= resolvedProfile.targetCharsPerSecMax
      ) {
        score += 30;
      } else if (cps > resolvedProfile.targetCharsPerSecMax && candidateTokens.length > 4) {
        score -= (cps - resolvedProfile.targetCharsPerSecMax) * 6;
      }

      if (endsWithSentencePunctuation(lastTok)) score += 140;
      else if (endsWithPausePunctuation(lastTok)) score += 90;
      if (nextTok && startsClauseConjunction(nextTok)) score += 50;
      if (isWeakTrailingWord(lastTok)) score -= 180;
      if (tailRemaining > 0 && tailRemaining < 3) {
        score -= tailRemaining === 1 ? 200 : 90;
      }
      // Also penalize breaking right after a single short word unless forced
      if (candidateTokens.length < 3 && tailRemaining > 0) score -= 95;

      // Même règle de départage que la branche verticale (>) : à score
      // égal, le candidat le plus court / le plus tôt gagne.
      if (score > bestScore) {
        bestScore = score;
        bestEnd = end;
        bestLines = fit.lines;
      }
    }

    chunkRanges.push({
      start,
      end: bestEnd,
      lines: bestLines,
    });
    start = bestEnd;
  }

  return chunkRanges.map((range, cueIndex) => {
    const spanSlice = alignedSpans.slice(range.start, range.end);
    const tokens: CaptionToken[] = spanSlice.map((span, localIdx) => {
      const { emphasis, accentColor } = classifyCaptionTokenEmphasis(
        span.word,
        emphasisCtx
      );
      return {
        index: range.start + localIdx,
        text: span.word,
        startSec: span.startSec,
        endSec: span.endSec,
        emphasis,
        ...(accentColor ? { accentColor } : {}),
      };
    });

    const first = spanSlice[0];
    const last = spanSlice[spanSlice.length - 1];
    return {
      index: cueIndex,
      startSec: first.startSec,
      endSec: Math.max(first.startSec, last.endSec),
      text: spanSlice.map((s) => s.word).join(" "),
      lines: range.lines,
      tokens,
      isRtl: rtl,
    };
  });
}
