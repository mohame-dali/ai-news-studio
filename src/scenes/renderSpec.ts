import {
  getEditorialStyleTokens,
  resolveEditorialStylePresetId,
} from "@/config/motionConfig";
import {
  type AudioBufferLookup,
  type EditionAudioCue,
  type EditionAudioTimelineResult,
  type ManuscriptAudioTimelineResult,
  syncEditionAudioTimeline,
  syncManuscriptAudioTimeline,
} from "@/lib/manuscriptProcessor";
import type {
  AudioCue,
  EditorialStylePresetId,
  Hotspot,
  MediaAssetType,
  NewsSceneSpec,
  ProcessedManuscript,
  RenderSpec,
  SegmentTimeline,
  SegmentType,
  Tab,
  TimelineSpec,
} from "@/types";

export type {
  AudioCue,
  Hotspot,
  RenderSpec,
  SegmentTimeline,
  TimelineSpec,
};

export function normalizeOverlayComparisonText(raw?: string | null): string {
  return (raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[«»"'’`“”]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isDuplicateOrPrefixOverlay(
  overlay?: string | null,
  spokenText?: string | null
): boolean {
  const normOverlay = normalizeOverlayComparisonText(overlay);
  const normSpoken = normalizeOverlayComparisonText(spokenText);
  if (!normOverlay || !normSpoken) return false;
  if (normOverlay === normSpoken) return true;

  const overlayWords = normOverlay.split(" ").filter(Boolean);
  const spokenWords = normSpoken.split(" ").filter(Boolean);
  if (
    overlayWords.length >= 4 &&
    (normSpoken.startsWith(normOverlay) || normOverlay.startsWith(normSpoken))
  ) {
    return true;
  }
  if (
    overlayWords.length >= 5 &&
    (normSpoken.includes(normOverlay) || normOverlay.includes(normSpoken))
  ) {
    return true;
  }
  if (overlayWords.length >= 5 && spokenWords.length >= 5) {
    const minLen = Math.min(overlayWords.length, spokenWords.length);
    let samePrefix = 0;
    for (let i = 0; i < minLen; i++) {
      if (overlayWords[i] === spokenWords[i]) samePrefix += 1;
      else break;
    }
    if (samePrefix >= Math.max(4, Math.floor(minLen * 0.75))) {
      return true;
    }
  }
  return false;
}

export function clampConciseKickerWords(
  raw?: string | null,
  maxWords = 6
): string | undefined {
  const cleaned = (raw || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  const words = cleaned.split(" ").filter(Boolean);
  if (words.length <= maxWords) return cleaned;
  return words.slice(0, maxWords).join(" ");
}

/**
 * Ensures the active visual scene overlay never duplicates or prefixes the bottom spoken subtitle.
 * Keeps concise <= 6 word kickers, badges, and key numeric metrics intact.
 */
export function sanitizeSceneForCaptionParity(
  scene: NewsSceneSpec,
  spokenText?: string | null
): NewsSceneSpec {
  if (!spokenText || !spokenText.trim()) return scene;

  switch (scene.type) {
    case "kinetic-type": {
      const duplicateHeadline = isDuplicateOrPrefixOverlay(scene.headline, spokenText);
      const conciseKicker = clampConciseKickerWords(scene.kicker, 6);
      if (duplicateHeadline) {
        return {
          ...scene,
          kicker: conciseKicker,
          headline: "",
        };
      }
      if (conciseKicker !== scene.kicker) {
        return {
          ...scene,
          kicker: conciseKicker,
        };
      }
      return scene;
    }
    case "big-number": {
      const nextContext =
        scene.contextText && !isDuplicateOrPrefixOverlay(scene.contextText, spokenText)
          ? scene.contextText
          : undefined;
      const nextSubtitle =
        scene.subtitle && !isDuplicateOrPrefixOverlay(scene.subtitle, spokenText)
          ? scene.subtitle
          : undefined;
      if (nextContext !== scene.contextText || nextSubtitle !== scene.subtitle) {
        return {
          ...scene,
          contextText: nextContext,
          subtitle: nextSubtitle,
        };
      }
      return scene;
    }
    case "d3-chart": {
      const nextSubtitle =
        scene.subtitle && !isDuplicateOrPrefixOverlay(scene.subtitle, spokenText)
          ? scene.subtitle
          : undefined;
      const nextTitle =
        scene.title && isDuplicateOrPrefixOverlay(scene.title, spokenText)
          ? clampConciseKickerWords(scene.title, 6)
          : scene.title;
      if (nextSubtitle !== scene.subtitle || nextTitle !== scene.title) {
        return {
          ...scene,
          title: nextTitle,
          subtitle: nextSubtitle,
        };
      }
      return scene;
    }
    case "offline-map": {
      const nextSubtitle =
        scene.subtitle && !isDuplicateOrPrefixOverlay(scene.subtitle, spokenText)
          ? scene.subtitle
          : undefined;
      const nextTitle =
        scene.title && isDuplicateOrPrefixOverlay(scene.title, spokenText)
          ? undefined
          : scene.title;
      if (nextSubtitle !== scene.subtitle || nextTitle !== scene.title) {
        return {
          ...scene,
          title: nextTitle,
          subtitle: nextSubtitle,
        };
      }
      return scene;
    }
    default:
      return scene;
  }
}

export const DEFAULT_RENDER_FPS = 30;
export const DEFAULT_HOTSPOT: Hotspot = { x: 0.5, y: 0.5, scale: 1 };

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

/**
 * Resolves a normalized focal Hotspot { x, y, scale } from an image media asset
 * or explicit override, safely defaulting to centered framing { x: 0.5, y: 0.5, scale: 1 }.
 */
export function resolveSegmentHotspot(
  media?: MediaAssetType | null,
  override?: Partial<Hotspot> | null
): Hotspot {
  let x = 0.5;
  let y = 0.5;
  let scale = 1;

  if (media && media.type === "image" && media.hotspot) {
    const hs = media.hotspot;
    if (typeof hs.x_norm === "number" && Number.isFinite(hs.x_norm)) {
      x = hs.x_norm;
    } else if (
      typeof hs.x === "number" &&
      media.imageAsset?.size?.width > 0
    ) {
      const boxW = typeof hs.width === "number" ? hs.width : 0;
      x = (hs.x + boxW / 2) / media.imageAsset.size.width;
    }

    if (typeof hs.y_norm === "number" && Number.isFinite(hs.y_norm)) {
      y = hs.y_norm;
    } else if (
      typeof hs.y === "number" &&
      media.imageAsset?.size?.height > 0
    ) {
      const boxH = typeof hs.height === "number" ? hs.height : 0;
      y = (hs.y + boxH / 2) / media.imageAsset.size.height;
    }
  }

  if (override) {
    if (typeof override.x === "number" && Number.isFinite(override.x)) {
      x = override.x;
    }
    if (typeof override.y === "number" && Number.isFinite(override.y)) {
      y = override.y;
    }
    if (
      typeof override.scale === "number" &&
      Number.isFinite(override.scale) &&
      override.scale > 0
    ) {
      scale = override.scale;
    }
  }

  return {
    x: clamp01(x),
    y: clamp01(y),
    scale: Math.max(0.5, Math.min(3, scale)),
  };
}

/**
 * Builds the deterministic RenderSpec shared identically by preview playback and export rendering.
 */
export function buildSegmentRenderSpec(params: {
  segment?: SegmentType | null;
  startFrom: number;
  endAt: number;
  width: number;
  height: number;
  fps?: number;
  transitionDuration?: number;
  media?: MediaAssetType | null;
  stylePreset?: EditorialStylePresetId;
}): RenderSpec {
  const existing = params.segment?.renderSpec;
  const resolvedMedia =
    params.media ?? params.segment?.mainMedia ?? params.segment?.images?.[0] ?? null;
  const resolvedPreset = resolveEditorialStylePresetId(
    params.stylePreset ?? existing?.stylePreset
  );
  const styleTokens = getEditorialStyleTokens(resolvedPreset);

  const startFrom =
    typeof existing?.startFrom === "number" && Number.isFinite(existing.startFrom)
      ? existing.startFrom
      : params.startFrom;
  const rawEndAt =
    typeof existing?.endAt === "number" && Number.isFinite(existing.endAt)
      ? existing.endAt
      : params.endAt;
  const endAt = Math.max(startFrom + 0.1, rawEndAt);

  return {
    startFrom,
    endAt,
    hotspot: resolveSegmentHotspot(resolvedMedia, existing?.hotspot),
    fps:
      typeof params.fps === "number" && params.fps > 0
        ? params.fps
        : typeof existing?.fps === "number" && existing.fps > 0
        ? existing.fps
        : DEFAULT_RENDER_FPS,
    width: Math.max(16, Math.round(params.width)),
    height: Math.max(16, Math.round(params.height)),
    transitionDuration:
      typeof params.transitionDuration === "number" && params.transitionDuration >= 0
        ? params.transitionDuration
        : typeof existing?.transitionDuration === "number" &&
          existing.transitionDuration >= 0
        ? existing.transitionDuration
        : styleTokens.transitionDurationSeconds,
    stylePreset: resolvedPreset,
  };
}

/**
 * Converts synchronized P0-B EditionAudioCues into the shared TimelineSpec contract.
 */
export function buildTimelineSpecFromCues(cues: EditionAudioCue[]): TimelineSpec {
  const segments: SegmentTimeline[] = cues.map((cue) => ({
    segmentId: cue.segmentId,
    start: cue.start,
    end: cue.end,
    ...(typeof cue.audioDuration === "number"
      ? { audioDuration: cue.audioDuration }
      : {}),
    effectiveDuration: cue.effectiveDuration ?? cue.duration,
  }));

  const audioCues: AudioCue[] = cues.map((cue) => ({
    tabIndex: cue.tabIndex,
    segmentIndex: cue.segmentIndex,
    segmentId: cue.segmentId,
    start: cue.start,
    end: cue.end,
    duration: cue.duration,
    effectiveDuration: cue.effectiveDuration ?? cue.duration,
    ...(typeof cue.audioDuration === "number"
      ? { audioDuration: cue.audioDuration }
      : {}),
    ...(cue.customAudioSource ? { customAudioSource: cue.customAudioSource } : {}),
    ...(cue.tabCustomAudioId ? { tabCustomAudioId: cue.tabCustomAudioId } : {}),
  }));

  return {
    segments,
    audioCues,
  };
}

/**
 * Builds TimelineSpec directly from ProcessedManuscript[] using P0-B's deterministic timeline sync.
 */
export function buildTimelineSpecFromManuscripts(
  manuscripts: ProcessedManuscript[],
  audioBuffersBySegmentId?: AudioBufferLookup
): {
  timelineSpec: TimelineSpec;
  rawTimeline: ManuscriptAudioTimelineResult;
} {
  const rawTimeline = syncManuscriptAudioTimeline(
    manuscripts,
    audioBuffersBySegmentId
  );
  return {
    timelineSpec: buildTimelineSpecFromCues(rawTimeline.cues),
    rawTimeline,
  };
}

/**
 * Builds TimelineSpec directly from edition Tab[] using P0-B's deterministic timeline sync.
 */
export function buildTimelineSpecFromTabs(
  tabs: Tab[],
  audioBuffersBySegmentId?: AudioBufferLookup
): {
  timelineSpec: TimelineSpec;
  rawTimeline: EditionAudioTimelineResult;
} {
  const rawTimeline = syncEditionAudioTimeline(tabs, audioBuffersBySegmentId);
  return {
    timelineSpec: buildTimelineSpecFromCues(rawTimeline.cues),
    rawTimeline,
  };
}
