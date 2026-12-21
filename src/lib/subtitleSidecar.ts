import {
  chunkCaptionWords,
  type CaptionCue,
  type CaptionEmphasisContext,
} from "@/lib/captionChunker";
import {
  alignWordTimingsToDisplay,
  parsePronunciationText,
  type RawTimingInput,
} from "@/lib/captionTextProcessor";
import {
  syncManuscriptAudioTimeline,
  type AudioBufferLookup,
} from "@/lib/manuscriptProcessor";
import {
  isTimedWordsCompatibleWithText,
  rescaleSegmentAudioAlignment,
  rescaleWordTimings,
} from "@/lib/wordHighlight";
import {
  resolveCaptionSafeZoneProfile,
  resolveEffectiveEditorialLayoutMode,
  type CaptionSafeZoneProfileId,
} from "@/scenes/renderSpec";
import type { TtsWord } from "@/services/ttsService";
import type {
  EditorialLayoutMode,
  PlayerConfig,
  ProcessedManuscript,
  Tab,
} from "@/types";

export interface SubtitleSidecarCue {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
  lines: string[];
  isRtl?: boolean;
  segmentId?: string;
  tabIndex?: number;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatTimestampParts(seconds: number): {
  hours: string;
  minutes: string;
  secs: string;
  millis: string;
} {
  const safeTotalMs =
    typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? Math.round(seconds * 1000)
      : 0;
  const ms = safeTotalMs % 1000;
  const totalSec = Math.floor(safeTotalMs / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const minutes = totalMin % 60;
  const hours = Math.floor(totalMin / 60);

  return {
    hours: String(hours).padStart(2, "0"),
    minutes: String(minutes).padStart(2, "0"),
    secs: String(secs).padStart(2, "0"),
    millis: String(ms).padStart(3, "0"),
  };
}

/**
 * Formats seconds into SubRip timestamp `HH:MM:SS,mmm`.
 */
export function formatSrtTimestamp(seconds: number): string {
  const { hours, minutes, secs, millis } = formatTimestampParts(seconds);
  return `${hours}:${minutes}:${secs},${millis}`;
}

/**
 * Formats seconds into WebVTT timestamp `HH:MM:SS.mmm`.
 */
export function formatVttTimestamp(seconds: number): string {
  const { hours, minutes, secs, millis } = formatTimestampParts(seconds);
  return `${hours}:${minutes}:${secs}.${millis}`;
}

function cleanCueDisplayString(raw: string): string {
  const parsed = parsePronunciationText(raw);
  return parsed.displayText
    .replace(/\[[^\]]*\]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeMonotonicCues(
  cues: ReadonlyArray<{
    startSec: number;
    endSec: number;
    text: string;
    lines?: string[];
    isRtl?: boolean;
    segmentId?: string;
    tabIndex?: number;
  }>
): SubtitleSidecarCue[] {
  const sanitized = cues
    .map((cue, originalOrder) => {
      const cleanedLines = (cue.lines && cue.lines.length > 0 ? cue.lines : [cue.text])
        .map((ln) => cleanCueDisplayString(ln))
        .filter(Boolean);
      const cleanedText = cleanCueDisplayString(
        cleanedLines.length > 0 ? cleanedLines.join(" ") : cue.text
      );
      if (!cleanedText) return null;

      const rawStart = Number.isFinite(cue.startSec) ? Math.max(0, cue.startSec) : 0;
      const rawEnd = Number.isFinite(cue.endSec)
        ? Math.max(rawStart + 0.04, cue.endSec)
        : rawStart + 0.5;

      return {
        originalOrder,
        startSec: roundMs(rawStart),
        endSec: roundMs(rawEnd),
        text: cleanedText,
        lines: cleanedLines.length > 0 ? cleanedLines : [cleanedText],
        isRtl: Boolean(cue.isRtl),
        segmentId: cue.segmentId,
        tabIndex: cue.tabIndex,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) =>
      a.startSec !== b.startSec
        ? a.startSec - b.startSec
        : a.originalOrder - b.originalOrder
    );

  const normalized: SubtitleSidecarCue[] = [];
  for (let i = 0; i < sanitized.length; i++) {
    const item = sanitized[i];
    let startSec = Math.max(0, item.startSec);
    let endSec = Math.max(startSec + 0.04, item.endSec);

    if (normalized.length > 0) {
      const prev = normalized[normalized.length - 1];
      if (startSec < prev.endSec) {
        if (startSec >= roundMs(prev.startSec + 0.04)) {
          prev.endSec = startSec;
        } else {
          startSec = prev.endSec;
          endSec = Math.max(roundMs(startSec + 0.04), endSec);
        }
      }
    }

    normalized.push({
      index: normalized.length + 1,
      startSec: roundMs(startSec),
      endSec: roundMs(Math.max(startSec + 0.04, endSec)),
      text: item.text,
      lines: item.lines,
      ...(item.isRtl ? { isRtl: true } : {}),
      ...(item.segmentId ? { segmentId: item.segmentId } : {}),
      ...(typeof item.tabIndex === "number" ? { tabIndex: item.tabIndex } : {}),
    });
  }

  return normalized;
}

/**
 * Serializes cues into UTF-8 SubRip (`.srt`) format with 1-indexed blocks
 * and strict monotonic, non-overlapping `HH:MM:SS,mmm --> HH:MM:SS,mmm` ranges.
 */
export function serializeSrt(
  cues: ReadonlyArray<SubtitleSidecarCue | CaptionCue>
): string {
  const normalized = normalizeMonotonicCues(cues);
  if (normalized.length === 0) return "";
  return (
    normalized
      .map((cue, idx) => {
        const body = cue.lines.length > 0 ? cue.lines.join("\n") : cue.text;
        return `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${body}`;
      })
      .join("\n\n") + "\n"
  );
}

/**
 * Serializes cues into UTF-8 WebVTT (`.vtt`) format with `WEBVTT` header
 * and strict monotonic, non-overlapping `HH:MM:SS.mmm --> HH:MM:SS.mmm` ranges.
 */
export function serializeVtt(
  cues: ReadonlyArray<SubtitleSidecarCue | CaptionCue>
): string {
  const normalized = normalizeMonotonicCues(cues);
  if (normalized.length === 0) return "WEBVTT\n\n";
  const blocks = normalized
    .map((cue) => {
      const body = cue.lines.length > 0 ? cue.lines.join("\n") : cue.text;
      return `${formatVttTimestamp(cue.startSec)} --> ${formatVttTimestamp(cue.endSec)}\n${body}`;
    })
    .join("\n\n");
  return `WEBVTT\n\n${blocks}\n`;
}

function lookupRuntimeWords(
  source: Map<string, TtsWord[]> | Record<string, TtsWord[]> | undefined,
  scopedKey: string,
  segmentId: string
): TtsWord[] | undefined {
  if (!source) return undefined;
  if (source instanceof Map) {
    return source.get(scopedKey) ?? source.get(segmentId);
  }
  return source[scopedKey] ?? source[segmentId];
}

export function buildEditionCaptionCues(params: {
  manuscripts: ProcessedManuscript[];
  tabs?: Tab[];
  audioBuffersBySegmentId?: AudioBufferLookup;
  wordsBySegmentId?: Map<string, TtsWord[]> | Record<string, TtsWord[]>;
  playerConfig?: PlayerConfig;
  width?: number;
  height?: number;
  editorialLayoutMode?: EditorialLayoutMode;
  explicitProfile?: CaptionSafeZoneProfileId;
}): SubtitleSidecarCue[] {
  const {
    manuscripts,
    tabs,
    audioBuffersBySegmentId,
    wordsBySegmentId,
    playerConfig,
    width = 1080,
    height = 1920,
    editorialLayoutMode,
    explicitProfile,
  } = params;

  if (!Array.isArray(manuscripts) || manuscripts.length === 0) return [];

  const timeline = syncManuscriptAudioTimeline(manuscripts, audioBuffersBySegmentId);
  const collected: Array<{
    startSec: number;
    endSec: number;
    text: string;
    lines: string[];
    isRtl?: boolean;
    segmentId?: string;
    tabIndex?: number;
  }> = [];

  for (const slot of timeline.cues) {
    const manuscript = manuscripts[slot.tabIndex];
    const seg = manuscript?.segments?.[slot.segmentIndex];
    if (!seg) continue;

    const rawText = seg.text || seg.texts?.[0]?.displayText || "";
    const parsed = parsePronunciationText(rawText);
    const cleanDisplay = parsed.displayText.trim();
    if (!cleanDisplay) continue;

    const slotStart = Math.max(0, roundMs(slot.start));
    const slotEnd = Math.max(roundMs(slotStart + 0.1), roundMs(slot.end));
    const slotDuration = roundMs(slotEnd - slotStart);

    const hasPhoneticHints = parsed.displayToSpokenMap.some(
      (entry) => entry.hasPronunciationHint
    );
    const alignOptions = {
      displayToSpokenMap: parsed.displayToSpokenMap,
      spokenText: parsed.spokenText,
    };

    const scopedKey = `${slot.tabIndex}:${slot.segmentId}`;
    const runtimeWords = lookupRuntimeWords(
      wordsBySegmentId,
      scopedKey,
      slot.segmentId
    );
    const tabSeg = tabs?.[slot.tabIndex]?.manuscript?.segments?.[slot.segmentIndex];
    const wordTimings = seg.wordTimings ?? tabSeg?.wordTimings;
    const audioAlignment = seg.audioAlignment ?? tabSeg?.audioAlignment;

    let rawTimings: RawTimingInput[] | undefined;
    if (
      runtimeWords &&
      runtimeWords.length > 0 &&
      (isTimedWordsCompatibleWithText(runtimeWords, cleanDisplay) || hasPhoneticHints)
    ) {
      rawTimings = runtimeWords;
    } else if (
      wordTimings &&
      wordTimings.length > 0 &&
      (isTimedWordsCompatibleWithText(wordTimings, cleanDisplay) || hasPhoneticHints)
    ) {
      const lastEnd = wordTimings[wordTimings.length - 1]?.endSec ?? 0;
      rawTimings =
        lastEnd > 0 && Math.abs(lastEnd - slotDuration) > 0.02
          ? rescaleWordTimings(wordTimings, slotDuration)
          : wordTimings;
    } else if (
      audioAlignment?.words?.length &&
      (isTimedWordsCompatibleWithText(audioAlignment.words, cleanDisplay) || hasPhoneticHints)
    ) {
      rawTimings =
        audioAlignment.audioDuration > 0 &&
        Math.abs(audioAlignment.audioDuration - slotDuration) > 0.02
          ? rescaleSegmentAudioAlignment(audioAlignment, slotDuration).words
          : audioAlignment.words;
    }

    const alignedSpans = alignWordTimingsToDisplay(
      cleanDisplay,
      rawTimings,
      slotDuration,
      alignOptions
    );

    const effectiveLayout = resolveEffectiveEditorialLayoutMode({
      explicitMode: editorialLayoutMode,
      playerConfig,
      manuscript,
      segment: seg,
    });
    const profile = resolveCaptionSafeZoneProfile({
      width,
      height,
      editorialLayoutMode: effectiveLayout,
      explicitProfile,
    });

    const reasoning = manuscript?.meta?.editorialIntelligence?.reasoning;
    const extractLocTerms = (
      loc?: string | { locationLabel?: string; countryOrRegion?: string } | null
    ): string[] => {
      if (!loc) return [];
      if (typeof loc === "string") return [loc];
      return [loc.locationLabel || "", loc.countryOrRegion || ""].filter(Boolean);
    };
    const emphasisContext: CaptionEmphasisContext = {
      entities: reasoning?.centralStory?.actorsAndInstitutions,
      locations: Array.from(
        new Set([
          ...extractLocTerms(seg.directorCue?.geoAnchor),
          ...extractLocTerms(seg.directorCue?.mapFocus),
        ])
      ),
      impactTag: seg.directorCue?.impactTag,
      keyStatCard: seg.directorCue?.keyStatCard ?? null,
    };

    const language =
      (manuscript?.meta as { language?: string } | undefined)?.language ?? null;
    const cues = chunkCaptionWords(alignedSpans, undefined, profile, {
      language,
      emphasisContext,
      durationSec: slotDuration,
    });

    for (const cue of cues) {
      const absStart = Math.max(slotStart, roundMs(slotStart + cue.startSec));
      const absEnd = Math.min(
        slotEnd,
        Math.max(roundMs(absStart + 0.04), roundMs(slotStart + cue.endSec))
      );
      collected.push({
        startSec: absStart,
        endSec: absEnd,
        text: cue.text,
        lines: cue.lines,
        isRtl: cue.isRtl,
        segmentId: slot.segmentId,
        tabIndex: slot.tabIndex,
      });
    }
  }

  return normalizeMonotonicCues(collected);
}

export function sanitizeSidecarFilenameBase(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "sous-titres";
}

export function downloadSubtitleSidecar(params: {
  format: "srt" | "vtt";
  filenameBase: string;
  cues: ReadonlyArray<SubtitleSidecarCue | CaptionCue>;
}): string {
  const { format, filenameBase, cues } = params;
  const serialized = format === "vtt" ? serializeVtt(cues) : serializeSrt(cues);
  if (typeof document !== "undefined" && typeof URL !== "undefined") {
    const mimeType =
      format === "vtt"
        ? "text/vtt;charset=utf-8"
        : "application/x-subrip;charset=utf-8";
    const blob = new Blob([serialized], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${sanitizeSidecarFilenameBase(filenameBase)}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
  return serialized;
}
