import {
  estimateProportionalWordTimings,
  getSubtitleTokens,
} from "@/lib/wordHighlight";
// La carte affichage → parlé est définie une seule fois, dans
// frenchTtsNormalizer.ts (le normaliseur en est l'autre producteur) ;
// ce module la ré-exporte pour ses consommateurs historiques.
import type { DisplaySpokenTokenMapping } from "./frenchTtsNormalizer";
import type { WordCue, WordTimingSpan } from "@/types";
import type { TimedWord } from "@/lib/wordHighlight";

export type { DisplaySpokenTokenMapping };

export interface ParsedPronunciationText {
  displayText: string;
  spokenText: string;
  displayToSpokenMap: DisplaySpokenTokenMapping[];
}

export type RawTimingInput = WordTimingSpan | TimedWord | WordCue;

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function normalizeSpacingAroundPunctuation(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .replace(/\s+([,.;:!?،؛؟])/gu, (match, punct: string) => {
      // Keep standard French spacing before ; : ! ? when originally preceded by word? Only clean doubled spaces;
      // wait: in French, "Oslo , le" -> collapse space only for comma/period to stay clean.
      return punct === "," || punct === "." || punct === "،" ? punct : match;
    })
    .replace(/\s+([,.،])/gu, "$1")
    .trim();
}

function normalizeLexicalChars(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Splits spoken/written text with optional inline phonetic markup `Word [Phonetic]`
 * into:
 * - `displayText`: clean canonical caption text with `[...]` annotations removed
 * - `spokenText`: text prepared for TTS (`msedge-tts` / `Kokoro-82M`) with phonetic overrides substituted
 * - `displayToSpokenMap`: deterministic token correspondence mapping TTS `WordBoundary` tokens back to display words
 */
export function parsePronunciationText(rawText: string): ParsedPronunciationText {
  const input = typeof rawText === "string" ? rawText : "";
  if (!input.trim()) {
    return {
      displayText: "",
      spokenText: "",
      displayToSpokenMap: [],
    };
  }

  const normalized = input.replace(/\s+/gu, " ").trim();
  const displayTokens: string[] = [];
  const spokenTokensAll: string[] = [];
  const displayToSpokenMap: DisplaySpokenTokenMapping[] = [];

  // Match either `word [phonetic]trailing`, standalone `[orphan]`, or plain non-bracket token
  const tokenPattern =
    /([^\s[\]]+)\s*\[([^\]]+)\]([^\s[\]]*)|\[([^\]]+)\]|([^\s[\]]+)/gu;

  for (const match of normalized.matchAll(tokenPattern)) {
    const baseWord = match[1];
    const phoneticHint = match[2];
    const trailingPunct = match[3] ?? "";
    const orphanBracket = match[4];
    const plainToken = match[5];

    if (orphanBracket !== undefined) {
      // Strip standalone bracketed editorial/SSML notes from both display and spoken text
      continue;
    }

    if (baseWord !== undefined && phoneticHint !== undefined) {
      const displayToken = `${baseWord}${trailingPunct}`.trim();
      const hintWords = phoneticHint
        .replace(/\s+/gu, " ")
        .trim()
        .split(/\s+/u)
        .filter(Boolean);

      if (!displayToken) continue;

      const spokenTokens =
        hintWords.length > 0
          ? hintWords.map((w, idx) =>
              idx === hintWords.length - 1 ? `${w}${trailingPunct}` : w
            )
          : [displayToken];

      const spokenStartIndex = spokenTokensAll.length;
      spokenTokensAll.push(...spokenTokens);
      const spokenEndIndex = spokenTokensAll.length;

      const displayIndex = displayTokens.length;
      displayTokens.push(displayToken);
      displayToSpokenMap.push({
        displayIndex,
        displayToken,
        spokenStartIndex,
        spokenEndIndex,
        spokenTokens,
        hasPronunciationHint: hintWords.length > 0,
      });
      continue;
    }

    if (plainToken !== undefined) {
      const cleanToken = plainToken.trim();
      if (!cleanToken) continue;

      // If punctuation directly follows a previously stripped orphan note, keep spacing tidy
      const spokenStartIndex = spokenTokensAll.length;
      spokenTokensAll.push(cleanToken);
      const spokenEndIndex = spokenTokensAll.length;

      const displayIndex = displayTokens.length;
      displayTokens.push(cleanToken);
      displayToSpokenMap.push({
        displayIndex,
        displayToken: cleanToken,
        spokenStartIndex,
        spokenEndIndex,
        spokenTokens: [cleanToken],
        hasPronunciationHint: false,
      });
    }
  }

  return {
    displayText: normalizeSpacingAroundPunctuation(displayTokens.join(" ")),
    spokenText: normalizeSpacingAroundPunctuation(spokenTokensAll.join(" ")),
    displayToSpokenMap,
  };
}

export function normalizeRawTimingSpans(
  rawTimings: RawTimingInput[] | null | undefined,
  audioDurationSec?: number
): WordTimingSpan[] {
  if (!Array.isArray(rawTimings) || rawTimings.length === 0) return [];
  const cap =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec > 0
      ? roundMs(audioDurationSec)
      : undefined;

  let prevEnd = 0;
  const spans: WordTimingSpan[] = [];

  for (const item of rawTimings) {
    if (!item || typeof item !== "object") continue;
    const rawWord =
      "word" in item && typeof item.word === "string"
        ? item.word
        : "text" in item && typeof item.text === "string"
          ? item.text
          : "";
    const word = rawWord.trim();
    if (!word) continue;

    let rawStart = 0;
    let rawEnd = 0;
    if ("startSec" in item && typeof item.startSec === "number") {
      rawStart = item.startSec;
      rawEnd =
        "endSec" in item && typeof item.endSec === "number"
          ? item.endSec
          : rawStart;
    } else if ("offsetSec" in item && typeof item.offsetSec === "number") {
      rawStart = item.offsetSec;
      const dur =
        "durationSec" in item && typeof item.durationSec === "number"
          ? Math.max(0, item.durationSec)
          : 0;
      rawEnd = rawStart + dur;
    } else if ("start" in item && typeof item.start === "number") {
      rawStart = item.start;
      rawEnd =
        "end" in item && typeof item.end === "number" ? item.end : rawStart;
    }

    if (!Number.isFinite(rawStart)) rawStart = prevEnd;
    if (!Number.isFinite(rawEnd)) rawEnd = rawStart;

    const safeStart = Math.max(prevEnd, roundMs(Math.max(0, rawStart)));
    const safeEnd = Math.max(safeStart, roundMs(Math.max(safeStart, rawEnd)));
    const clampedStart = cap !== undefined ? Math.min(cap, safeStart) : safeStart;
    const clampedEnd =
      cap !== undefined ? Math.min(cap, Math.max(clampedStart, safeEnd)) : safeEnd;
    prevEnd = clampedEnd;

    spans.push({
      word,
      startSec: clampedStart,
      endSec: clampedEnd,
    });
  }

  return spans;
}

function tryLexicalMergeTimings(
  targetTokens: string[],
  rawSpans: WordTimingSpan[]
): WordTimingSpan[] | null {
  if (targetTokens.length === 0 || rawSpans.length === 0) return null;

  const merged: WordTimingSpan[] = [];
  let rIdx = 0;

  for (let tIdx = 0; tIdx < targetTokens.length; tIdx++) {
    const token = targetTokens[tIdx];
    const targetLex = normalizeLexicalChars(token);

    if (rIdx >= rawSpans.length) {
      return null;
    }

    if (!targetLex) {
      const span = rawSpans[rIdx];
      merged.push({
        word: token,
        startSec: span.startSec,
        endSec: span.endSec,
      });
      rIdx += 1;
      continue;
    }

    const firstSpan = rawSpans[rIdx];
    const startSec = firstSpan.startSec;
    let endSec = firstSpan.endSec;
    let combinedLex = normalizeLexicalChars(firstSpan.word);
    rIdx += 1;

    while (
      combinedLex.length < targetLex.length &&
      rIdx < rawSpans.length &&
      targetLex.startsWith(combinedLex)
    ) {
      endSec = Math.max(endSec, rawSpans[rIdx].endSec);
      combinedLex += normalizeLexicalChars(rawSpans[rIdx].word);
      rIdx += 1;
    }

    if (combinedLex !== targetLex) {
      return null;
    }

    merged.push({
      word: token,
      startSec,
      endSec: Math.max(startSec, roundMs(endSec)),
    });
  }

  if (rIdx !== rawSpans.length || merged.length !== targetTokens.length) {
    return null;
  }
  return merged;
}

function mergeApostropheSplits(spans: WordTimingSpan[]): WordTimingSpan[] {
  const result: WordTimingSpan[] = [];
  for (let i = 0; i < spans.length; i++) {
    const curr = spans[i];
    if (
      i + 1 < spans.length &&
      /[\p{L}\p{N}]['’-]$/u.test(curr.word)
    ) {
      const next = spans[i + 1];
      result.push({
        word: `${curr.word}${next.word}`,
        startSec: curr.startSec,
        endSec: Math.max(curr.endSec, next.endSec),
      });
      i += 1;
    } else {
      result.push(curr);
    }
  }
  return result;
}

/**
 * Aligns TTS engine `WordBoundary` timings (which may reflect spoken phonetic overrides
 * or apostrophe splits) onto canonical `displayText` tokens.
 * Derives deterministic proportional word timings from `audioDurationSec` ONLY when
 * native `WordBoundary` timings are missing/empty.
 */
export function alignWordTimingsToDisplay(
  displayText: string,
  rawTimings: RawTimingInput[] | null | undefined,
  audioDurationSec: number,
  options?: {
    displayToSpokenMap?: DisplaySpokenTokenMapping[];
    spokenText?: string;
  }
): WordTimingSpan[] {
  const cleanDisplay = parsePronunciationText(displayText).displayText;
  const displayTokens = getSubtitleTokens(cleanDisplay);
  if (displayTokens.length === 0) return [];

  const safeDuration =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec > 0
      ? roundMs(audioDurationSec)
      : 0;

  const normalizedRaw = normalizeRawTimingSpans(
    rawTimings,
    safeDuration > 0 ? safeDuration : undefined
  );

  // Only estimate proportionally when native WordBoundary timings are missing
  if (normalizedRaw.length === 0) {
    return safeDuration > 0
      ? estimateProportionalWordTimings(cleanDisplay, safeDuration)
      : [];
  }

  // 1. Try explicit displayToSpokenMap alignment (preserves multi-word phonetic overrides cleanly)
  const tokenMap = options?.displayToSpokenMap;
  if (tokenMap && tokenMap.length === displayTokens.length) {
    const flatSpokenTokens = tokenMap.flatMap((m) => m.spokenTokens);
    const spokenAligned =
      tryLexicalMergeTimings(flatSpokenTokens, normalizedRaw) ??
      (normalizedRaw.length === flatSpokenTokens.length
        ? normalizedRaw
        : mergeApostropheSplits(normalizedRaw).length === flatSpokenTokens.length
          ? mergeApostropheSplits(normalizedRaw)
          : null);

    if (spokenAligned && spokenAligned.length === flatSpokenTokens.length) {
      return tokenMap.map((entry) => {
        const slice = spokenAligned.slice(
          entry.spokenStartIndex,
          entry.spokenEndIndex
        );
        const first = slice[0];
        const last = slice[slice.length - 1];
        return {
          word: entry.displayToken,
          startSec: first.startSec,
          endSec: Math.max(first.startSec, last.endSec),
        };
      });
    }
  }

  // 2. Try direct lexical merge onto displayTokens (handles apostrophe splits like "L'" + "État")
  const lexicalDirect = tryLexicalMergeTimings(displayTokens, normalizedRaw);
  if (lexicalDirect) {
    return lexicalDirect;
  }

  // 3. Try after merging apostrophe splits in raw boundaries
  const mergedApostrophes = mergeApostropheSplits(normalizedRaw);
  if (mergedApostrophes.length === displayTokens.length) {
    return displayTokens.map((tok, idx) => ({
      word: tok,
      startSec: mergedApostrophes[idx].startSec,
      endSec: mergedApostrophes[idx].endSec,
    }));
  }

  // 4. Exact 1:1 count match without phonetic map (e.g. caller stripped hints separately)
  if (normalizedRaw.length === displayTokens.length) {
    return displayTokens.map((tok, idx) => ({
      word: tok,
      startSec: normalizedRaw[idx].startSec,
      endSec: normalizedRaw[idx].endSec,
    }));
  }

  // 5. Fallback span projection preserving actual speech bounds [firstStart..lastEnd]
  const speechStart = normalizedRaw[0].startSec;
  const speechEnd = Math.max(
    speechStart + 0.05,
    safeDuration > 0
      ? Math.min(safeDuration, normalizedRaw[normalizedRaw.length - 1].endSec)
      : normalizedRaw[normalizedRaw.length - 1].endSec
  );
  const subSpans = estimateProportionalWordTimings(
    cleanDisplay,
    roundMs(speechEnd - speechStart)
  );
  return subSpans.map((span) => ({
    word: span.word,
    startSec: roundMs(speechStart + span.startSec),
    endSec: roundMs(speechStart + span.endSec),
  }));
}

export function alignTimedWordsToDisplay(
  displayText: string,
  rawTimings: RawTimingInput[] | null | undefined,
  audioDurationSec: number,
  options?: {
    displayToSpokenMap?: DisplaySpokenTokenMapping[];
    spokenText?: string;
  }
): TimedWord[] {
  return alignWordTimingsToDisplay(
    displayText,
    rawTimings,
    audioDurationSec,
    options
  ).map((span) => ({
    text: span.word,
    offsetSec: span.startSec,
    durationSec: roundMs(Math.max(0, span.endSec - span.startSec)),
  }));
}
