import {
  Config,
  ManuscriptType,
  ProcessedManuscript,
  SegmentType,
  Tab,
} from "@/types";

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
  const displayText = text.replace(/\s*\[[^\]]+\]/g, "");
  const ttsText = text.replace(/([\p{L}0-9_-]+)\s*\[([^\]]+)\]/gu, "$2");
  return [displayText, ttsText];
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
  return Math.max(2.0, roundDuration(words.length * 0.42));
}

/**
 * Clears cached TTS audioDuration immediately when a segment's narration text is edited.
 */
export function invalidateSegmentAudioDuration(segment: SegmentType): SegmentType {
  if (segment.audioDuration === undefined) {
    return segment;
  }
  return {
    ...segment,
    audioDuration: undefined,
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

    const nextSegments: SegmentType[] = segments.map((seg, segmentIndex) => {
      const segmentId = String(seg?.id ?? `tab-${tabIndex}-seg-${segmentIndex}`);
      const audioBuffer = lookupAudioBuffer(
        audioBuffersBySegmentId,
        tabIndex,
        segmentId
      );

      const measuredDuration =
        audioBuffer &&
        typeof audioBuffer.duration === "number" &&
        Number.isFinite(audioBuffer.duration) &&
        audioBuffer.duration > 0
          ? audioBuffer.duration
          : undefined;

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

      const updatedSegment: SegmentType = segTimingChanged
        ? {
            ...seg,
            ...(nextAudioDuration !== undefined
              ? { audioDuration: nextAudioDuration }
              : {}),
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
  const core = syncManuscriptListCore(
    safeTabs.map((t) => t.manuscript),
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
