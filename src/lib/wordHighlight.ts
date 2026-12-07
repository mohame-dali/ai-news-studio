import { motionConfig, type MotionPreset } from "@/config/motionConfig";
import type { SegmentAudioAlignment, WordCue } from "@/types";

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
  const tokens = getSubtitleTokens(text);
  const characterCount = [...text.replace(/\s+/gu, "")].length;
  if (!tokens.length || safeDuration <= 0 || characterCount === 0) {
    return {
      audioDuration: safeDuration,
      alignmentSource: "estimated",
      words: [],
    };
  }
  let consumedCharacters = 0;
  const words: WordCue[] = tokens.map((token, idx) => {
    const tokenCharacters = [...token].length;
    const start = Math.min(
      safeDuration,
      Math.max(0, roundMs((consumedCharacters / characterCount) * safeDuration))
    );
    consumedCharacters += tokenCharacters;
    const end =
      idx === tokens.length - 1
        ? safeDuration
        : Math.min(
            safeDuration,
            Math.max(start, roundMs((consumedCharacters / characterCount) * safeDuration))
          );
    return {
      word: token,
      start,
      end,
      confidence: 0.5,
    };
  });

  return {
    audioDuration: safeDuration,
    alignmentSource: "estimated",
    words,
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

export function getWordHighlightState(
  words: TimedWord[],
  timeSeconds: number,
  preset: MotionPreset,
  popScaleOverride?: number,
): WordHighlightState {
  const index = words.findIndex(
    (word) => timeSeconds >= word.offsetSec && timeSeconds < word.offsetSec + word.durationSec,
  );
  const settings = motionConfig.presets[preset];
  const targetPopScale =
    typeof popScaleOverride === "number" && Number.isFinite(popScaleOverride)
      ? popScaleOverride
      : motionConfig.popScale;
  if (index < 0 || !settings.pop) {
    return { wordIndex: index, scale: 1, highlighted: index >= 0 && settings.colourHighlight };
  }
  const elapsed = timeSeconds - words[index].offsetSec;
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
