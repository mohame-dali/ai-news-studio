import { motionConfig, type MotionPreset } from "@/config/motionConfig";
import type { SegmentAudioAlignment, WordCue, WordTimingSpan } from "@/types";

export type { WordTimingSpan };

export interface TimedWord {
  text: string;
  offsetSec: number;
  durationSec: number;
}

export interface WordHighlightState {
  wordIndex: number;
  scale: number;
  highlighted: boolean;
}

export interface PhraseWindow {
  windowIndex: number;
  startIndex: number;
  endIndex: number;
  words: TimedWord[];
  text: string;
  startSec: number;
  endSec: number;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function getSubtitleTokens(text: string): string[] {
  return text.trim().split(/\s+/u).filter(Boolean);
}

export function wordCuesToTimedWords(cues?: WordCue[] | null): TimedWord[] {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  return cues.map((cue) => ({
    text: cue.word,
    offsetSec: Math.max(0, roundMs(cue.start)),
    durationSec: Math.max(0, roundMs(cue.end - cue.start)),
  }));
}

export function wordTimingsToTimedWords(timings?: WordTimingSpan[] | null): TimedWord[] {
  if (!Array.isArray(timings) || timings.length === 0) return [];
  return timings.map((t) => {
    const startSec = Math.max(0, roundMs(t.startSec));
    const endSec = Math.max(startSec, roundMs(t.endSec));
    return {
      text: t.word,
      offsetSec: startSec,
      durationSec: roundMs(Math.max(0, endSec - startSec)),
    };
  });
}

export function timedWordsToWordTimings(
  words?: TimedWord[] | null,
  maxDurationSec?: number
): WordTimingSpan[] {
  if (!Array.isArray(words) || words.length === 0) return [];
  const cap =
    typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? roundMs(maxDurationSec)
      : undefined;
  let prevEnd = 0;
  return words.map((w) => {
    const rawStart = Math.max(prevEnd, roundMs(w.offsetSec));
    const rawEnd = Math.max(rawStart, roundMs(w.offsetSec + Math.max(0, w.durationSec)));
    const startSec = cap !== undefined ? Math.min(cap, rawStart) : rawStart;
    const endSec = cap !== undefined ? Math.min(cap, Math.max(startSec, rawEnd)) : rawEnd;
    prevEnd = endSec;
    return {
      word: w.text,
      startSec,
      endSec,
    };
  });
}

export function wordCuesToWordTimings(
  cues?: WordCue[] | null,
  maxDurationSec?: number
): WordTimingSpan[] {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const cap =
    typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? roundMs(maxDurationSec)
      : undefined;
  let prevEnd = 0;
  return cues.map((cue) => {
    const rawStart = Math.max(prevEnd, roundMs(cue.start));
    const rawEnd = Math.max(rawStart, roundMs(cue.end));
    const startSec = cap !== undefined ? Math.min(cap, rawStart) : rawStart;
    const endSec = cap !== undefined ? Math.min(cap, Math.max(startSec, rawEnd)) : rawEnd;
    prevEnd = endSec;
    return {
      word: cue.word,
      startSec,
      endSec,
    };
  });
}

/**
 * Deterministic proportional fallback word-timing estimator for segments
 * synthesized by Kokoro, Piper, custom recordings, or browser speech.
 * Guarantees monotonic, non-overlapping spans covering [0, safeDuration].
 */
export function estimateProportionalWordTimings(
  text: string,
  durationSeconds: number
): WordTimingSpan[] {
  const safeDuration =
    typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? roundMs(durationSeconds)
      : 0;
  const tokens = getSubtitleTokens(text);
  if (!tokens.length || safeDuration <= 0) return [];

  const weights = tokens.map((tok) => {
    const lexLen = tok.replace(/[^\p{L}\p{N}]/gu, "").length;
    return Math.max(2, lexLen || [...tok].length);
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || tokens.length;

  let cursor = 0;
  let prevEnd = 0;
  return tokens.map((token, idx) => {
    const share = (weights[idx] / totalWeight) * safeDuration;
    const startSec = Math.min(safeDuration, Math.max(prevEnd, roundMs(cursor)));
    cursor += share;
    const endSec =
      idx === tokens.length - 1
        ? safeDuration
        : Math.min(safeDuration, Math.max(startSec, roundMs(cursor)));
    prevEnd = endSec;
    return {
      word: token,
      startSec,
      endSec,
    };
  });
}

export function rescaleWordTimings(
  timings: WordTimingSpan[],
  targetDurationSec: number
): WordTimingSpan[] {
  if (!Array.isArray(timings) || timings.length === 0) return [];
  const target =
    typeof targetDurationSec === "number" && Number.isFinite(targetDurationSec) && targetDurationSec > 0
      ? roundMs(targetDurationSec)
      : 0;
  if (target <= 0) {
    return timings.map((w) => ({ word: w.word, startSec: 0, endSec: 0 }));
  }
  const baseDuration = timings[timings.length - 1]?.endSec || 0;
  if (baseDuration <= 0) {
    return estimateProportionalWordTimings(
      timings.map((w) => w.word).join(" "),
      target
    );
  }
  const scale = target / baseDuration;
  let prevEnd = 0;
  return timings.map((w, idx) => {
    const startSec = Math.min(target, Math.max(prevEnd, roundMs(w.startSec * scale)));
    const scaledEnd =
      idx === timings.length - 1 && w.endSec >= baseDuration - 0.05
        ? target
        : roundMs(w.endSec * scale);
    const endSec = Math.min(target, Math.max(startSec, scaledEnd));
    prevEnd = endSec;
    return {
      word: w.word,
      startSec,
      endSec,
    };
  });
}

export function timedWordsToWordCues(
  words?: TimedWord[] | null,
  confidence = 0.5,
  maxDurationSec?: number
): WordCue[] {
  if (!Array.isArray(words) || words.length === 0) return [];
  const cap =
    typeof maxDurationSec === "number" && Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? roundMs(maxDurationSec)
      : undefined;
  return words.map((w) => {
    const rawStart = Math.max(0, roundMs(w.offsetSec));
    const rawEnd = Math.max(rawStart, roundMs(w.offsetSec + Math.max(0, w.durationSec)));
    const start = cap !== undefined ? Math.min(cap, rawStart) : rawStart;
    const end = cap !== undefined ? Math.min(cap, Math.max(start, rawEnd)) : rawEnd;
    return {
      word: w.text,
      start,
      end,
      confidence,
    };
  });
}

export function buildEstimatedAudioAlignment(
  text: string,
  durationSeconds: number
): SegmentAudioAlignment {
  const safeDuration =
    typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? roundMs(durationSeconds)
      : 0;
  const spans = estimateProportionalWordTimings(text, safeDuration);
  return {
    audioDuration: safeDuration,
    alignmentSource: "estimated",
    words: spans.map((s) => ({
      word: s.word,
      start: s.startSec,
      end: s.endSec,
      confidence: 0.5,
    })),
  };
}

export function rescaleSegmentAudioAlignment(
  alignment: SegmentAudioAlignment,
  targetDurationSec: number
): SegmentAudioAlignment {
  const target =
    typeof targetDurationSec === "number" && Number.isFinite(targetDurationSec) && targetDurationSec > 0
      ? roundMs(targetDurationSec)
      : alignment.audioDuration;
  if (!alignment.words.length || target <= 0) {
    return {
      ...alignment,
      audioDuration: Math.max(0, target),
      words: [],
    };
  }
  const baseDuration =
    alignment.audioDuration > 0
      ? alignment.audioDuration
      : alignment.words[alignment.words.length - 1].end;
  if (baseDuration <= 0) {
    return {
      ...alignment,
      audioDuration: target,
      words: alignment.words.map((w) => ({ ...w, start: 0, end: 0 })),
    };
  }
  const scale = target / baseDuration;
  let prevStart = 0;
  const words: WordCue[] = alignment.words.map((cue, idx) => {
    const start = Math.min(target, Math.max(prevStart, roundMs(cue.start * scale)));
    prevStart = start;
    const scaledEnd =
      idx === alignment.words.length - 1 && cue.end >= baseDuration - 0.05
        ? target
        : roundMs(cue.end * scale);
    const end = Math.min(target, Math.max(start, scaledEnd));
    return {
      word: cue.word,
      start,
      end,
      confidence: cue.confidence,
    };
  });

  return {
    audioDuration: target,
    alignmentSource: alignment.alignmentSource,
    words,
  };
}

function normalizeLexicalChars(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function isTimedWordsCompatibleWithText(
  words: Array<{ word?: string; text?: string }> | undefined | null,
  text: string
): boolean {
  if (!Array.isArray(words) || words.length === 0) return false;
  const captionLex = normalizeLexicalChars(text);
  const wordsLex = normalizeLexicalChars(
    words
      .map((w) =>
        typeof w?.text === "string"
          ? w.text
          : typeof w?.word === "string"
          ? w.word
          : ""
      )
      .join("")
  );
  if (!captionLex || !wordsLex) return false;
  return captionLex === wordsLex;
}

/**
 * Reconciles Edge-TTS WordBoundary tokens (which may split French apostrophes like "L'" + "État")
 * onto whitespace-separated display tokens used by `drawKineticSubtitles`.
 */
export function reconcileTimedWordsToDisplayTokens(
  displayText: string,
  receivedWords: TimedWord[] | undefined,
  durationSeconds: number
): TimedWord[] {
  const displayTokens = getSubtitleTokens(displayText);
  if (!displayTokens.length) return [];
  if (!receivedWords || receivedWords.length === 0) {
    return getWordTimings(displayText, undefined, durationSeconds);
  }
  if (receivedWords.length === displayTokens.length) {
    return receivedWords;
  }

  // Attempt sequential lexical merge (e.g. ["L'", "État"] -> "L'État")
  const reconciled: TimedWord[] = [];
  let wIdx = 0;

  for (let dIdx = 0; dIdx < displayTokens.length; dIdx++) {
    const token = displayTokens[dIdx];
    const targetLex = normalizeLexicalChars(token);

    if (wIdx >= receivedWords.length) {
      return getWordTimings(displayText, undefined, durationSeconds);
    }

    if (!targetLex) {
      const w = receivedWords[wIdx];
      reconciled.push({
        text: token,
        offsetSec: w.offsetSec,
        durationSec: w.durationSec,
      });
      wIdx += 1;
      continue;
    }

    const startOffset = receivedWords[wIdx].offsetSec;
    let endTime = startOffset + receivedWords[wIdx].durationSec;
    let combinedLex = normalizeLexicalChars(receivedWords[wIdx].text);
    wIdx += 1;

    while (
      combinedLex.length < targetLex.length &&
      wIdx < receivedWords.length &&
      targetLex.startsWith(combinedLex)
    ) {
      endTime = Math.max(endTime, receivedWords[wIdx].offsetSec + receivedWords[wIdx].durationSec);
      combinedLex += normalizeLexicalChars(receivedWords[wIdx].text);
      wIdx += 1;
    }

    reconciled.push({
      text: token,
      offsetSec: startOffset,
      durationSec: Math.max(0.01, roundMs(endTime - startOffset)),
    });
  }

  if (reconciled.length === displayTokens.length) {
    return reconciled;
  }
  return getWordTimings(displayText, undefined, durationSeconds);
}

export function getWordTimings(
  text: string,
  receivedWords: TimedWord[] | undefined,
  durationSeconds: number,
): TimedWord[] {
  if (receivedWords?.length) {
    return receivedWords.map((word) => ({
      text: word.text,
      offsetSec: word.offsetSec,
      durationSec: word.durationSec,
    }));
  }
  const tokens = getSubtitleTokens(text);
  const characterCount = [...text.replace(/\s+/gu, "")].length;
  if (!tokens.length || durationSeconds <= 0 || characterCount === 0) return [];
  let consumedCharacters = 0;
  return tokens.map((token) => {
    const tokenCharacters = [...token].length;
    const offsetSec = (consumedCharacters / characterCount) * durationSeconds;
    const durationSec = (tokenCharacters / characterCount) * durationSeconds;
    consumedCharacters += tokenCharacters;
    return { text: token, offsetSec, durationSec };
  });
}

export function resolveActiveWordIndex(
  words: TimedWord[],
  timeSeconds: number,
  maxHoldGapSec = 0.35
): number {
  if (!Array.isArray(words) || words.length === 0) return -1;
  const t = Math.max(0, timeSeconds);
  const exact = words.findIndex(
    (word) => t >= word.offsetSec && t < word.offsetSec + word.durationSec
  );
  if (exact >= 0) return exact;

  // Hold the previous word smoothly across brief inter-word breath gaps
  for (let i = words.length - 1; i >= 0; i--) {
    const endSec = words[i].offsetSec + words[i].durationSec;
    if (t >= endSec) {
      const nextStart = i + 1 < words.length ? words[i + 1].offsetSec : endSec + maxHoldGapSec;
      if (t - endSec <= maxHoldGapSec && t < nextStart) {
        return i;
      }
      break;
    }
  }
  return -1;
}

export function buildPhraseWindows(
  words: TimedWord[],
  minWords = 4,
  maxWords = 6
): PhraseWindow[] {
  if (!Array.isArray(words) || words.length === 0) return [];
  const safeMin = Math.max(2, Math.floor(minWords));
  const safeMax = Math.max(safeMin, Math.floor(maxWords));
  const total = words.length;

  const pushWindow = (acc: PhraseWindow[], start: number, end: number) => {
    const slice = words.slice(start, end);
    if (slice.length === 0) return;
    const first = slice[0];
    const last = slice[slice.length - 1];
    acc.push({
      windowIndex: acc.length,
      startIndex: start,
      endIndex: end,
      words: slice,
      text: slice.map((w) => w.text).join(" "),
      startSec: first.offsetSec,
      endSec: roundMs(last.offsetSec + last.durationSec),
    });
  };

  const windows: PhraseWindow[] = [];
  if (total <= safeMax) {
    pushWindow(windows, 0, total);
    return windows;
  }

  // Choose balanced chunk count targeting ~5 words per window while keeping chunks in [4..6] for total >= 8
  const minChunks = Math.ceil(total / safeMax);
  const maxChunks = Math.max(minChunks, Math.floor(total / safeMin));
  const idealChunks = Math.ceil(total / 5);
  const chunkCount = Math.min(maxChunks, Math.max(minChunks, idealChunks));

  const baseSize = Math.floor(total / chunkCount);
  const remainder = total % chunkCount;
  let cursor = 0;
  for (let i = 0; i < chunkCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    const nextCursor = Math.min(total, cursor + size);
    pushWindow(windows, cursor, nextCursor);
    cursor = nextCursor;
  }
  return windows;
}

export function selectActivePhraseWindow(
  words: TimedWord[],
  timeSeconds: number,
  options: { minWords?: number; maxWords?: number } = {}
): (PhraseWindow & { activeGlobalWordIndex: number; activeLocalWordIndex: number }) | null {
  const windows = buildPhraseWindows(words, options.minWords ?? 4, options.maxWords ?? 6);
  if (windows.length === 0) return null;

  const activeWordIdx = resolveActiveWordIndex(words, timeSeconds);
  let chosen = windows[0];

  if (activeWordIdx >= 0) {
    const match = windows.find(
      (w) => activeWordIdx >= w.startIndex && activeWordIdx < w.endIndex
    );
    if (match) chosen = match;
  } else if (timeSeconds >= windows[windows.length - 1].startSec) {
    chosen = windows[windows.length - 1];
  } else {
    const t = Math.max(0, timeSeconds);
    for (let i = windows.length - 1; i >= 0; i--) {
      if (t >= windows[i].startSec) {
        chosen = windows[i];
        break;
      }
    }
  }

  const activeLocalWordIndex =
    activeWordIdx >= chosen.startIndex && activeWordIdx < chosen.endIndex
      ? activeWordIdx - chosen.startIndex
      : -1;

  return {
    ...chosen,
    activeGlobalWordIndex: activeWordIdx,
    activeLocalWordIndex,
  };
}

export function getWordHighlightState(
  words: TimedWord[],
  timeSeconds: number,
  preset: MotionPreset,
  popScaleOverride?: number,
): WordHighlightState {
  const index = resolveActiveWordIndex(words, timeSeconds);
  const settings = motionConfig.presets[preset];
  const targetPopScale =
    typeof popScaleOverride === "number" && Number.isFinite(popScaleOverride)
      ? popScaleOverride
      : motionConfig.popScale;
  if (index < 0 || !settings.pop) {
    return { wordIndex: index, scale: 1, highlighted: index >= 0 && settings.colourHighlight };
  }
  const elapsed = Math.max(0, timeSeconds - words[index].offsetSec);
  const progress = Math.min(elapsed / motionConfig.popDurationSeconds, 1);
  const pop = Math.sin(progress * Math.PI);
  return {
    wordIndex: index,
    scale: 1 + (targetPopScale - 1) * pop,
    highlighted: settings.colourHighlight,
  };
}

export interface SafeTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function fitTextBoxToSafeArea(
  box: SafeTextBox,
  canvasWidth: number,
  canvasHeight: number,
): SafeTextBox {
  const zones = motionConfig.safeZones;
  const left = (canvasWidth * zones.leftPercent) / 100;
  const top = (canvasHeight * zones.topPercent) / 100;
  const right = canvasWidth * (1 - zones.rightPercent / 100);
  const bottom = canvasHeight * (1 - zones.bottomPercent / 100);
  const width = Math.min(box.width, right - left);
  const height = Math.min(box.height, bottom - top);
  return {
    x: Math.max(left, Math.min(box.x, right - width)),
    y: Math.max(top, Math.min(box.y, bottom - height)),
    width,
    height,
  };
}
