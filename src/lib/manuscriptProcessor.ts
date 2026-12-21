import {
  Config,
  ManuscriptType,
  ProcessedManuscript,
  SegmentType,
  Tab,
} from "@/types";
import { WORDS_PER_SECOND } from "@/lib/constants";
import {
  rescaleSegmentAudioAlignment,
  rescaleWordTimings,
} from "@/lib/wordHighlight";
import { parsePronunciationText as parsePronunciationStructured } from "@/lib/captionTextProcessor";

export interface AudioBufferLike {
  duration: number;
  sampleRate?: number;
  numberOfChannels?: number;
  length?: number;
  getChannelData?: (channel: number) => Float32Array;
}

export type AudioBufferLookup =
  | Record<string, AudioBufferLike | null | undefined>
  | Map<string, AudioBufferLike | null | undefined>;

export interface EditionAudioCue {
  tabIndex: number;
  segmentIndex: number;
  segmentId: string;
  start: number;
  end: number;
  duration: number;
  effectiveDuration: number;
  tabStart: number;
  tabEnd: number;
  audioDuration?: number;
  audioBuffer: AudioBufferLike | null;
  segment: SegmentType;
  customAudioSource?: "tab" | "segment";
  tabCustomAudioId?: string;
}

export function getTabCustomAudioLookupKey(tabIndex: number): string {
  return `__tab__:${tabIndex}`;
}

export function sliceAudioBufferLike(
  buffer: AudioBufferLike,
  offsetSec: number,
  durationSec: number
): AudioBufferLike {
  const sampleRate = buffer.sampleRate || 24000;
  const totalSamples = buffer.length ?? Math.max(0, Math.round(buffer.duration * sampleRate));
  const numberOfChannels = Math.max(1, buffer.numberOfChannels || 1);
  const startSample = Math.max(0, Math.min(totalSamples, Math.round(offsetSec * sampleRate)));
  const requestedLen = Math.max(1, Math.round(durationSec * sampleRate));
  const endSample = Math.min(totalSamples, startSample + requestedLen);
  const sliceLen = Math.max(1, endSample - startSample);

  const channels: Float32Array[] = [];
  if (typeof buffer.getChannelData === "function") {
    for (let ch = 0; ch < numberOfChannels; ch++) {
      const full = buffer.getChannelData(ch);
      const sliced = new Float32Array(sliceLen);
      const copyCount = Math.max(0, Math.min(sliceLen, full.length - startSample));
      if (copyCount > 0) {
        sliced.set(full.subarray(startSample, startSample + copyCount), 0);
      }
      channels.push(sliced);
    }
  } else {
    for (let ch = 0; ch < numberOfChannels; ch++) {
      channels.push(new Float32Array(sliceLen));
    }
  }

  return {
    duration: sliceLen / sampleRate,
    sampleRate,
    numberOfChannels,
    length: sliceLen,
    getChannelData: (ch: number) => channels[Math.min(ch, channels.length - 1)],
  };
}

export interface EditionAudioTimelineResult {
  tabs: Tab[];
  cues: EditionAudioCue[];
  totalDuration: number;
  changed: boolean;
}

export interface ManuscriptAudioTimelineResult {
  manuscripts: ProcessedManuscript[];
  cues: EditionAudioCue[];
  totalDuration: number;
  changed: boolean;
}

export const parsePronunciationText = (text: string): [string, string] => {
  const parsed = parsePronunciationStructured(text);
  return [parsed.displayText, parsed.spokenText];
};

function roundDuration(value: number): number {
  return Number(value.toFixed(3));
}

export function estimateSegmentDurationFromText(
  segment: SegmentType | undefined | null
): number {
  const rawText =
    segment?.text ||
    segment?.texts?.[0]?.text ||
    segment?.texts?.[0]?.displayText ||
    "";
  const [, ttsText] = parsePronunciationText(rawText);
  const words = ttsText.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return 4.0;
  }
  return Math.max(2.0, roundDuration(words.length / WORDS_PER_SECOND));
}

/**
 * Clears cached TTS audioDuration immediately when a segment's narration text is edited.
 */
export function invalidateSegmentAudioDuration(segment: SegmentType): SegmentType {
  if (
    segment.audioDuration === undefined &&
    segment.audioAlignment === undefined &&
    segment.wordTimings === undefined
  ) {
    return segment;
  }
  return {
    ...segment,
    audioDuration: undefined,
    audioAlignment: undefined,
    wordTimings: undefined,
  };
}

/**
 * Updates a segment's narration text and invalidates stale audioDuration when text changed.
 */
export function updateSegmentNarrationText(
  segment: SegmentType,
  nextText: string
): SegmentType {
  const prevText = segment.text || "";
  if (prevText === nextText) {
    return segment;
  }
  const [displayText, ttsText] = parsePronunciationText(nextText);
  const existingTexts = Array.isArray(segment.texts) ? segment.texts : [];
  const nextTexts =
    existingTexts.length > 0
      ? [
          {
            ...existingTexts[0],
            text: ttsText,
            displayText,
          },
          ...existingTexts.slice(1),
        ]
      : [
          {
            type: "text",
            line_id: 1,
            text: ttsText,
            displayText,
            who: "default",
            start: segment.start ?? 0,
            end: segment.end ?? 4,
          },
        ];

  return {
    ...segment,
    text: nextText,
    texts: nextTexts,
    audioDuration: undefined,
    audioAlignment: undefined,
    wordTimings: undefined,
  };
}

function lookupAudioBuffer(
  lookup: AudioBufferLookup | undefined,
  tabIndex: number,
  segmentId: string
): AudioBufferLike | null {
  if (!lookup) return null;
  const scopedKey = `${tabIndex}:${segmentId}`;
  if (lookup instanceof Map) {
    return lookup.get(scopedKey) ?? lookup.get(segmentId) ?? null;
  }
  return lookup[scopedKey] ?? lookup[segmentId] ?? null;
}

function syncManuscriptListCore(
  manuscripts: ManuscriptType[],
  audioBuffersBySegmentId?: AudioBufferLookup
): {
  manuscripts: ManuscriptType[];
  cues: EditionAudioCue[];
  totalDuration: number;
  changed: boolean;
} {
  let editionCursor = 0;
  let anyChanged = false;
  const cues: EditionAudioCue[] = [];

  const nextManuscripts = manuscripts.map((manuscript, tabIndex) => {
    const segments = manuscript?.segments || [];
    let tabCursor = 0;
    let manuscriptChanged = false;

    const tabCustomAudio = manuscript?.meta?.customAudio;
    const hasTabCustomAudio = Boolean(
      tabCustomAudio &&
        (tabCustomAudio.id ||
          tabCustomAudio.src ||
          (typeof tabCustomAudio.duration === "number" && tabCustomAudio.duration > 0))
    );
    const tabCustomAudioId =
      tabCustomAudio?.id || tabCustomAudio?.src || (hasTabCustomAudio ? `tab-audio-${tabIndex}` : undefined);

    let tabCustomBuffer: AudioBufferLike | null = null;
    if (hasTabCustomAudio && audioBuffersBySegmentId) {
      const tabKey = getTabCustomAudioLookupKey(tabIndex);
      if (audioBuffersBySegmentId instanceof Map) {
        tabCustomBuffer = audioBuffersBySegmentId.get(tabKey) ?? null;
      } else {
        tabCustomBuffer = audioBuffersBySegmentId[tabKey] ?? null;
      }
    }

    const segmentHasOwnCustomAudio = segments.map((seg) =>
      Boolean(
        seg?.customAudio &&
          (seg.customAudio.id ||
            seg.customAudio.src ||
            (typeof seg.customAudio.duration === "number" && seg.customAudio.duration > 0))
      )
    );

    // Precompute proportional durations for segments covered by tab.customAudio
    const tabCoveredDurations = new Map<number, number>();
    const tabCoveredOffsets = new Map<number, number>();
    if (hasTabCustomAudio) {
      const coveredIndices = segments
        .map((_, idx) => idx)
        .filter((idx) => !segmentHasOwnCustomAudio[idx]);

      const tabTotalDurationRaw =
        tabCustomBuffer &&
        typeof tabCustomBuffer.duration === "number" &&
        Number.isFinite(tabCustomBuffer.duration) &&
        tabCustomBuffer.duration > 0
          ? tabCustomBuffer.duration
          : typeof tabCustomAudio?.duration === "number" &&
            Number.isFinite(tabCustomAudio.duration) &&
            tabCustomAudio.duration > 0
          ? tabCustomAudio.duration
          : undefined;

      if (coveredIndices.length > 0 && tabTotalDurationRaw !== undefined) {
        const totalTarget = Math.max(0.1 * coveredIndices.length, roundDuration(tabTotalDurationRaw));
        const weights = coveredIndices.map((idx) =>
          Math.max(0.5, estimateSegmentDurationFromText(segments[idx]))
        );
        const totalWeight = weights.reduce((acc, w) => acc + w, 0) || coveredIndices.length;

        let allocated = 0;
        let tabAudioOffset = 0;
        coveredIndices.forEach((segIdx, pos) => {
          let segDur: number;
          if (pos === coveredIndices.length - 1) {
            segDur = Math.max(0.1, roundDuration(totalTarget - allocated));
          } else {
            segDur = Math.max(0.1, roundDuration((totalTarget * weights[pos]) / totalWeight));
            allocated += segDur;
          }
          tabCoveredDurations.set(segIdx, segDur);
          tabCoveredOffsets.set(segIdx, tabAudioOffset);
          tabAudioOffset += segDur;
        });
      }
    }

    const nextSegments: SegmentType[] = segments.map((seg, segmentIndex) => {
      const segmentId = String(seg?.id ?? `tab-${tabIndex}-seg-${segmentIndex}`);
      const hasOwnCustom = segmentHasOwnCustomAudio[segmentIndex];
      const coveredByTabCustom = hasTabCustomAudio && !hasOwnCustom;

      let audioBuffer = lookupAudioBuffer(
        audioBuffersBySegmentId,
        tabIndex,
        segmentId
      );

      let customAudioSource: "tab" | "segment" | undefined = hasOwnCustom
        ? "segment"
        : coveredByTabCustom
        ? "tab"
        : undefined;

      if (coveredByTabCustom && tabCustomBuffer && tabCoveredDurations.has(segmentIndex)) {
        const offset = tabCoveredOffsets.get(segmentIndex) ?? 0;
        const dur = tabCoveredDurations.get(segmentIndex) ?? estimateSegmentDurationFromText(seg);
        audioBuffer = sliceAudioBufferLike(tabCustomBuffer, offset, dur);
      }

      const measuredBufferDuration =
        audioBuffer &&
        typeof audioBuffer.duration === "number" &&
        Number.isFinite(audioBuffer.duration) &&
        audioBuffer.duration > 0
          ? audioBuffer.duration
          : undefined;

      const segmentCustomDeclaredDuration =
        hasOwnCustom &&
        typeof seg?.customAudio?.duration === "number" &&
        Number.isFinite(seg.customAudio.duration) &&
        seg.customAudio.duration > 0
          ? roundDuration(seg.customAudio.duration)
          : undefined;

      const tabCoveredAllocatedDuration = coveredByTabCustom
        ? tabCoveredDurations.get(segmentIndex)
        : undefined;

      const measuredDuration =
        tabCoveredAllocatedDuration ??
        measuredBufferDuration ??
        segmentCustomDeclaredDuration;

      const existingAudioDuration =
        typeof seg?.audioDuration === "number" &&
        Number.isFinite(seg.audioDuration) &&
        seg.audioDuration > 0
          ? roundDuration(seg.audioDuration)
          : undefined;

      const spanDuration =
        typeof seg?.start === "number" &&
        typeof seg?.end === "number" &&
        Number.isFinite(seg.end - seg.start) &&
        seg.end - seg.start > 0
          ? roundDuration(seg.end - seg.start)
          : undefined;

      const fallbackDuration = estimateSegmentDurationFromText(seg);
      const declaredDuration =
        existingAudioDuration ?? spanDuration ?? fallbackDuration;

      let nextAudioDuration = existingAudioDuration;
      if (measuredDuration !== undefined) {
        if (
          customAudioSource !== undefined ||
          existingAudioDuration === undefined ||
          Math.abs(declaredDuration - measuredDuration) > 0.5
        ) {
          nextAudioDuration = roundDuration(measuredDuration);
        }
      }

      const effectiveDuration = Math.max(
        0.1,
        roundDuration(
          measuredDuration ??
            nextAudioDuration ??
            spanDuration ??
            fallbackDuration
        )
      );

      const tabStart = roundDuration(tabCursor);
      const tabEnd = roundDuration(tabStart + effectiveDuration);
      tabCursor = tabEnd;

      const editionStart = roundDuration(editionCursor);
      const editionEnd = roundDuration(editionStart + effectiveDuration);
      editionCursor = editionEnd;

      const firstText = seg.texts?.[0];
      const textTimingChanged = Boolean(
        firstText && (firstText.start !== tabStart || firstText.end !== tabEnd)
      );
      const segTimingChanged =
        seg.audioDuration !== nextAudioDuration ||
        seg.start !== tabStart ||
        seg.end !== tabEnd ||
        textTimingChanged;

      const nextTexts =
        seg.texts && seg.texts.length > 0 && textTimingChanged
          ? [
              {
                ...seg.texts[0],
                start: tabStart,
                end: tabEnd,
              },
              ...seg.texts.slice(1),
            ]
          : seg.texts;

      const nextAudioAlignment =
        seg.audioAlignment &&
        nextAudioDuration !== undefined &&
        Math.abs(seg.audioAlignment.audioDuration - nextAudioDuration) > 0.005
          ? rescaleSegmentAudioAlignment(seg.audioAlignment, nextAudioDuration)
          : seg.audioAlignment;

      const prevWordTimingsDuration =
        seg.wordTimings && seg.wordTimings.length > 0
          ? seg.wordTimings[seg.wordTimings.length - 1].endSec
          : 0;
      const nextWordTimings =
        seg.wordTimings &&
        seg.wordTimings.length > 0 &&
        nextAudioDuration !== undefined &&
        Math.abs(prevWordTimingsDuration - nextAudioDuration) > 0.005
          ? rescaleWordTimings(seg.wordTimings, nextAudioDuration)
          : seg.wordTimings;

      const updatedSegment: SegmentType = segTimingChanged
        ? {
            ...seg,
            ...(nextAudioDuration !== undefined
              ? { audioDuration: nextAudioDuration }
              : {}),
            ...(nextAudioAlignment ? { audioAlignment: nextAudioAlignment } : {}),
            ...(nextWordTimings ? { wordTimings: nextWordTimings } : {}),
            start: tabStart,
            end: tabEnd,
            texts: nextTexts,
          }
        : seg;

      if (segTimingChanged) {
        manuscriptChanged = true;
        anyChanged = true;
      }

      cues.push({
        tabIndex,
        segmentIndex,
        segmentId,
        start: editionStart,
        end: editionEnd,
        duration: effectiveDuration,
        effectiveDuration,
        tabStart,
        tabEnd,
        audioDuration: nextAudioDuration,
        audioBuffer,
        segment: updatedSegment,
        ...(customAudioSource ? { customAudioSource } : {}),
        ...(customAudioSource === "tab" && tabCustomAudioId ? { tabCustomAudioId } : {}),
      });

      return updatedSegment;
    });

    if (!manuscriptChanged) {
      return manuscript;
    }

    return {
      ...manuscript,
      segments: nextSegments,
    };
  });

  return {
    manuscripts: nextManuscripts,
    cues,
    totalDuration: roundDuration(editionCursor),
    changed: anyChanged,
  };
}

/**
 * Single deterministic timeline & audio-cue synchronizer across all tabs in an edition.
 * - Persists measured AudioBuffer.duration onto `segment.audioDuration` when unset or drifted > 0.5s.
 * - Recalculates per-tab sequential `start`/`end` with zero gaps and zero overlaps.
 * - Emits flattened edition playback/export cues in exact segment order.
 */
export function syncEditionAudioTimeline(
  tabs: Tab[],
  audioBuffersBySegmentId?: AudioBufferLookup
): EditionAudioTimelineResult {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  // Ensure tab-level customAudio propagates onto manuscript.meta.customAudio during sync
  const manuscriptsWithTabAudio = safeTabs.map((t) =>
    t.customAudio
      ? {
          ...t.manuscript,
          meta: {
            ...t.manuscript.meta,
            customAudio: t.customAudio,
          },
        }
      : t.manuscript
  );
  const core = syncManuscriptListCore(
    manuscriptsWithTabAudio,
    audioBuffersBySegmentId
  );

  if (!core.changed) {
    return {
      tabs: safeTabs,
      cues: core.cues,
      totalDuration: core.totalDuration,
      changed: false,
    };
  }

  const nextTabs = safeTabs.map((tab, idx) =>
    core.manuscripts[idx] === tab.manuscript
      ? tab
      : {
          ...tab,
          manuscript: core.manuscripts[idx],
        }
  );

  return {
    tabs: nextTabs,
    cues: core.cues,
    totalDuration: core.totalDuration,
    changed: true,
  };
}

/**
 * Synchronizes already-processed manuscripts using the exact same timeline rules.
 */
export function syncManuscriptAudioTimeline(
  manuscripts: ProcessedManuscript[],
  audioBuffersBySegmentId?: AudioBufferLookup
): ManuscriptAudioTimelineResult {
  const safeList = Array.isArray(manuscripts) ? manuscripts : [];
  return syncManuscriptListCore(safeList, audioBuffersBySegmentId);
}

export async function processManuscriptLocally(
  manuscript: ManuscriptType,
  _config: Config
): Promise<ProcessedManuscript> {
  const safeManuscript = manuscript || ({} as ManuscriptType);
  const safeMeta = safeManuscript.meta || ({} as ManuscriptType["meta"]);
  const fallbackId = safeMeta.uniqueId || safeMeta.uniquId || `gen-${Date.now()}`;

  const preparedSegments: SegmentType[] = (safeManuscript.segments || []).map(
    (seg, segIdx) => {
      const rawText = seg?.text || (seg?.texts && seg?.texts[0]?.text) || "";
      const [displayText, ttsText] = parsePronunciationText(rawText);
      const mainMedia = seg?.mainMedia || (seg?.images && seg?.images[0]);

      const texts = [
        {
          type: "text" as const,
          text: ttsText,
          displayText,
          line_id: segIdx + 1,
          who: "default",
          start: seg?.start ?? 0,
          end: seg?.end ?? 4,
        },
      ];

      return {
        ...seg,
        id: seg?.id ?? `seg-${segIdx + 1}`,
        text: rawText,
        texts,
        mainMedia,
        images: mainMedia ? [mainMedia] : [],
      };
    }
  );

  const normalized = syncManuscriptAudioTimeline([
    {
      meta: {
        ...safeMeta,
        title: safeMeta.title || "Sujet d'actualité",
        pubdate: safeMeta.pubdate || new Date().toISOString(),
        byline: safeMeta.byline || "Rédaction AI News Studio",
        uniqueId: fallbackId,
        uniquId: fallbackId,
        audio: safeMeta.audio || {
          src: "/assets/voice-sample.wav",
        },
      },
      uniqueId: fallbackId,
      uniquId: fallbackId,
      segments: preparedSegments,
      media: preparedSegments.map((s) => s.mainMedia!).filter(Boolean),
    },
  ]);

  return normalized.manuscripts[0];
}
