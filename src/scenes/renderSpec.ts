import {
  getEditorialStyleTokens,
  getSafeZoneRect,
  motionConfig,
  resolveEditorialStylePresetId,
  type SafeZoneRect,
} from "@/config/motionConfig";
import {
  type AudioBufferLookup,
  type EditionAudioCue,
  type EditionAudioTimelineResult,
  type ManuscriptAudioTimelineResult,
  syncEditionAudioTimeline,
  syncManuscriptAudioTimeline,
} from "@/lib/manuscriptProcessor";
import { sampleAnimePreset } from "./animeMotionBridge";
import type {
  AudioCue,
  EditorialLayoutMode,
  EditorialStylePresetId,
  Hotspot,
  MediaAssetType,
  NewsSceneSpec,
  PlayerConfig,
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
  const tokens = cleaned.split(" ").filter(Boolean);
  const isWordToken = (t: string) => /[\p{L}\p{N}]/u.test(t);
  const wordCount = tokens.filter(isWordToken).length;
  if (wordCount <= maxWords) return cleaned;
  const kept: string[] = [];
  let seenWords = 0;
  for (const tok of tokens) {
    if (isWordToken(tok)) {
      if (seenWords >= maxWords) break;
      seenWords += 1;
      kept.push(tok);
    } else if (seenWords > 0 && seenWords < maxWords) {
      kept.push(tok);
    }
  }
  return kept.join(" ").replace(/[\s•·—\-|:]+$/u, "").trim();
}

export function stripLeadingTagPrefix(raw?: string | null): string {
  return (raw || "")
    .replace(/^\s*(?:\[[^\]]{1,24}\]\s*|[A-ZÀ-ÖØ-Þ0-9][A-ZÀ-ÖØ-Þ0-9\s/&'-]{1,22}\s*:\s*)/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isOverlayOverlappingSpoken(
  overlay?: string | null,
  spokenText?: string | null
): boolean {
  if (!overlay || !spokenText) return false;
  if (isDuplicateOrPrefixOverlay(overlay, spokenText)) return true;

  const stripped = stripLeadingTagPrefix(overlay);
  if (stripped && stripped !== overlay.trim()) {
    if (isDuplicateOrPrefixOverlay(stripped, spokenText)) return true;
  }

  const candidate = stripped || overlay;
  const normCand = normalizeOverlayComparisonText(candidate);
  const normSpoken = normalizeOverlayComparisonText(spokenText);
  if (!normCand || !normSpoken) return false;

  const candSigWords = normCand.split(" ").filter((w) => w.length >= 3);
  const spokenSigSet = new Set(normSpoken.split(" ").filter((w) => w.length >= 3));
  if (candSigWords.length >= 5 && spokenSigSet.size > 0) {
    let shared = 0;
    for (const w of candSigWords) {
      if (spokenSigSet.has(w)) shared += 1;
    }
    if (shared / candSigWords.length >= 0.7) {
      return true;
    }
  }
  return false;
}

function sanitizeLabelOrUndefined(
  raw?: string | null,
  spokenText?: string | null,
  maxWords = 6
): string | undefined {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  if (!isOverlayOverlappingSpoken(clean, spokenText)) {
    return clean;
  }
  const stripped = stripLeadingTagPrefix(clean);
  const tagMatch = clean.match(
    /^\s*(\[[^\]]{1,24}\]|[A-ZÀ-ÖØ-Þ0-9][A-ZÀ-ÖØ-Þ0-9\s/&'-]{1,22})\s*:/
  );
  if (tagMatch && tagMatch[1]) {
    const tagOnly = tagMatch[1].replace(/^\[|\]$/g, "").trim();
    const numericToken = (stripped || clean).match(
      /[+-]?\d+(?:[.,]\d+)?\s*(?:%|euros?|€|milliards?|millions?|ans?)/i
    )?.[0];
    if (numericToken) {
      const numericLabel = clampConciseKickerWords(`${tagOnly} : ${numericToken}`, maxWords);
      if (numericLabel && !isOverlayOverlappingSpoken(numericLabel, spokenText)) {
        return numericLabel;
      }
    }
    const cleanTag = clampConciseKickerWords(tagOnly, maxWords);
    if (cleanTag && !isOverlayOverlappingSpoken(cleanTag, spokenText)) {
      return cleanTag;
    }
  }
  return undefined;
}

/**
 * Ensures the active visual scene overlay never duplicates or prefixes the bottom spoken subtitle.
 * Keeps concise <= 6 word kickers, badges, and key numeric metrics intact, and preserves quote metadata.
 */
export function sanitizeSceneForCaptionParity(
  scene: NewsSceneSpec,
  spokenText?: string | null
): NewsSceneSpec {
  if (!spokenText || !spokenText.trim()) return scene;

  switch (scene.type) {
    case "kinetic-type": {
      const duplicateHeadline = isOverlayOverlappingSpoken(scene.headline, spokenText);
      const conciseKicker = clampConciseKickerWords(scene.kicker, 6);
      const nextHeadline = duplicateHeadline ? "" : scene.headline;
      const rawHighlights = scene.highlightWords;
      let nextHighlightWords = rawHighlights;
      let highlightsChanged = false;
      if (Array.isArray(rawHighlights)) {
        const sanitizedHighlights = rawHighlights
          .map((item) => (item || "").replace(/\s+/g, " ").trim())
          .filter((item) => {
            if (!item) return false;
            if (isOverlayOverlappingSpoken(item, spokenText)) return false;
            const tokenWords = item.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
            return tokenWords.length >= 1 && tokenWords.length <= 2;
          })
          .slice(0, 3);
        if (
          sanitizedHighlights.length !== rawHighlights.length ||
          sanitizedHighlights.some((w, idx) => w !== rawHighlights[idx])
        ) {
          nextHighlightWords = sanitizedHighlights;
          highlightsChanged = true;
        }
      }
      let nextWorldRoundup = scene.worldRoundup;
      let roundupChanged = false;
      if (scene.worldRoundup?.headlines) {
        const filteredTickers = scene.worldRoundup.headlines
          .map((item) => (item || "").replace(/\s+/g, " ").trim())
          .filter(
            (item) =>
              item.length > 0 &&
              !isDuplicateOrPrefixOverlay(item, spokenText) &&
              !isOverlayOverlappingSpoken(item, spokenText)
          )
          .slice(0, 3);
        if (
          filteredTickers.length !== scene.worldRoundup.headlines.length ||
          filteredTickers.some((t, idx) => t !== scene.worldRoundup?.headlines?.[idx])
        ) {
          nextWorldRoundup = {
            ...scene.worldRoundup,
            headlines: filteredTickers,
          };
          roundupChanged = true;
        }
      }
      if (
        nextHeadline !== scene.headline ||
        conciseKicker !== scene.kicker ||
        highlightsChanged ||
        roundupChanged
      ) {
        return {
          ...scene,
          kicker: conciseKicker,
          headline: nextHeadline,
          ...(nextHighlightWords !== undefined ? { highlightWords: nextHighlightWords } : {}),
          ...(nextWorldRoundup !== undefined ? { worldRoundup: nextWorldRoundup } : {}),
        };
      }
      return scene;
    }
    case "big-number": {
      const nextContext =
        scene.contextText && !isOverlayOverlappingSpoken(scene.contextText, spokenText)
          ? scene.contextText
          : undefined;
      const nextSubtitle =
        scene.subtitle && !isOverlayOverlappingSpoken(scene.subtitle, spokenText)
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
        scene.subtitle && !isOverlayOverlappingSpoken(scene.subtitle, spokenText)
          ? scene.subtitle
          : undefined;
      const nextTitle =
        scene.title && isOverlayOverlappingSpoken(scene.title, spokenText)
          ? sanitizeLabelOrUndefined(scene.title, spokenText, 6)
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
        scene.subtitle && !isOverlayOverlappingSpoken(scene.subtitle, spokenText)
          ? scene.subtitle
          : undefined;
      const nextTitle =
        scene.title && isOverlayOverlappingSpoken(scene.title, spokenText)
          ? undefined
          : scene.title;
      const nextPressCard =
        scene.pressCard &&
        scene.pressCard.excerpt &&
        isOverlayOverlappingSpoken(scene.pressCard.excerpt, spokenText)
          ? { ...scene.pressCard, excerpt: undefined }
          : scene.pressCard;
      if (
        nextSubtitle !== scene.subtitle ||
        nextTitle !== scene.title ||
        nextPressCard !== scene.pressCard
      ) {
        return {
          ...scene,
          title: nextTitle,
          subtitle: nextSubtitle,
          pressCard: nextPressCard,
        };
      }
      return scene;
    }
    case "whiteboard": {
      const nextHeadline =
        scene.headline && isOverlayOverlappingSpoken(scene.headline, spokenText)
          ? sanitizeLabelOrUndefined(scene.headline, spokenText, 6)
          : scene.headline;
      const nextTitle =
        scene.title && isOverlayOverlappingSpoken(scene.title, spokenText)
          ? sanitizeLabelOrUndefined(scene.title, spokenText, 6)
          : scene.title;
      const nextSubtitle =
        scene.subtitle && isOverlayOverlappingSpoken(scene.subtitle, spokenText)
          ? undefined
          : scene.subtitle;
      const nextCallout =
        scene.callout &&
        (isOverlayOverlappingSpoken(scene.callout.definition, spokenText) ||
          isOverlayOverlappingSpoken(scene.callout.term, spokenText))
          ? undefined
          : scene.callout;
      let elementsChanged = false;
      const nextElements = scene.elements.map((el) => {
        if (!el.label || !isOverlayOverlappingSpoken(el.label, spokenText)) {
          return el;
        }
        elementsChanged = true;
        return {
          ...el,
          label: sanitizeLabelOrUndefined(el.label, spokenText, 6),
        };
      });
      if (
        nextHeadline !== scene.headline ||
        nextTitle !== scene.title ||
        nextSubtitle !== scene.subtitle ||
        nextCallout !== scene.callout ||
        elementsChanged
      ) {
        return {
          ...scene,
          headline: nextHeadline,
          title: nextTitle,
          subtitle: nextSubtitle,
          callout: nextCallout,
          elements: elementsChanged ? nextElements : scene.elements,
        };
      }
      return scene;
    }
    case "quote": {
      // Keep quote, speaker, role, and sourceLabel completely untouched; sanitize auxiliary title/subtitle/badgeLabel only
      const nextTitle =
        scene.title && isOverlayOverlappingSpoken(scene.title, spokenText)
          ? sanitizeLabelOrUndefined(scene.title, spokenText, 6)
          : scene.title;
      const nextSubtitle =
        scene.subtitle && isOverlayOverlappingSpoken(scene.subtitle, spokenText)
          ? undefined
          : scene.subtitle;
      const nextBadgeLabel =
        scene.badgeLabel && isOverlayOverlappingSpoken(scene.badgeLabel, spokenText)
          ? sanitizeLabelOrUndefined(scene.badgeLabel, spokenText, 6)
          : scene.badgeLabel;
      if (
        nextTitle !== scene.title ||
        nextSubtitle !== scene.subtitle ||
        nextBadgeLabel !== scene.badgeLabel
      ) {
        return {
          ...scene,
          title: nextTitle,
          subtitle: nextSubtitle,
          badgeLabel: nextBadgeLabel,
        };
      }
      return scene;
    }
    case "layered-illustration": {
      const nextTitle =
        scene.title && isOverlayOverlappingSpoken(scene.title, spokenText)
          ? sanitizeLabelOrUndefined(scene.title, spokenText, 6)
          : scene.title;
      const nextSubtitle =
        scene.subtitle && isOverlayOverlappingSpoken(scene.subtitle, spokenText)
          ? undefined
          : scene.subtitle;
      let layersChanged = false;
      const nextLayers = scene.layers.map((layer) => {
        if (!layer.label || !isOverlayOverlappingSpoken(layer.label, spokenText)) {
          return layer;
        }
        layersChanged = true;
        return {
          ...layer,
          label: sanitizeLabelOrUndefined(layer.label, spokenText, 6),
        };
      });
      const nextPressCard =
        scene.pressCard &&
        scene.pressCard.excerpt &&
        isOverlayOverlappingSpoken(scene.pressCard.excerpt, spokenText)
          ? { ...scene.pressCard, excerpt: undefined }
          : scene.pressCard;
      if (
        nextTitle !== scene.title ||
        nextSubtitle !== scene.subtitle ||
        layersChanged ||
        nextPressCard !== scene.pressCard
      ) {
        return {
          ...scene,
          title: nextTitle,
          subtitle: nextSubtitle,
          layers: layersChanged ? nextLayers : scene.layers,
          pressCard: nextPressCard,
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

export interface SocialSafeZoneGrid {
  safeZone: SafeZoneRect;
  topHeader: SafeZoneRect;
  primaryStage: SafeZoneRect;
  subtitleZone: SafeZoneRect;
  maxContentRightX: number;
}

function makeZoneRect(left: number, top: number, right: number, bottom: number): SafeZoneRect {
  const safeRight = Math.max(left + 1, right);
  const safeBottom = Math.max(top + 1, bottom);
  return {
    left,
    top,
    right: safeRight,
    bottom: safeBottom,
    width: safeRight - left,
    height: safeBottom - top,
  };
}

/**
 * Computes the strict 9:16 social safe-zone vertical grid (scaled proportionally
 * for any canvas dimension, keeping x <= 960px on 1080x1920):
 * - topHeader:    y 90..280   (channel badge, story/category pill, disclosure)
 * - primaryStage: y 300..1480 (maps, framed media, press cards, charts, big-number, opener)
 * - subtitleZone: y 1520..1740 (exclusively reserved for spoken subtitles)
 */
export function getSocialSafeZoneGrid(
  canvasWidth: number,
  canvasHeight: number,
  safeZoneOverride?: SafeZoneRect
): SocialSafeZoneGrid {
  const safeZone = safeZoneOverride ?? getSafeZoneRect(canvasWidth, canvasHeight);
  const isVertical = canvasHeight >= canvasWidth;

  const maxSocialRightX = isVertical
    ? Math.round(canvasWidth * (960 / 1080))
    : safeZone.right;
  const maxContentRightX = Math.min(safeZone.right, maxSocialRightX);
  const left = safeZone.left;

  if (isVertical) {
    const headerTop = Math.max(safeZone.top, Math.round(canvasHeight * (90 / 1920)));
    const headerBottom = Math.min(safeZone.bottom, Math.round(canvasHeight * (280 / 1920)));

    const stageTop = Math.max(safeZone.top, Math.round(canvasHeight * (300 / 1920)));
    const stageBottom = Math.min(safeZone.bottom, Math.round(canvasHeight * (1480 / 1920)));

    const subTop = Math.max(stageBottom + 16, Math.round(canvasHeight * (1520 / 1920)));
    const subBottom = Math.max(
      subTop + 40,
      Math.min(safeZone.bottom, Math.round(canvasHeight * (1740 / 1920)))
    );

    return {
      safeZone: makeZoneRect(left, safeZone.top, maxContentRightX, safeZone.bottom),
      topHeader: makeZoneRect(left, headerTop, maxContentRightX, headerBottom),
      primaryStage: makeZoneRect(left, stageTop, maxContentRightX, stageBottom),
      subtitleZone: makeZoneRect(left, subTop, maxContentRightX, subBottom),
      maxContentRightX,
    };
  }

  // Landscape 16:9 proportional bands intersected with safeZone
  const headerTop = safeZone.top;
  const headerBottom = Math.min(
    safeZone.bottom,
    Math.max(headerTop + 60, Math.round(canvasHeight * 0.21))
  );
  const stageTop = Math.max(safeZone.top, headerBottom + Math.round(canvasHeight * 0.015));
  const stageBottom = Math.min(safeZone.bottom, Math.round(canvasHeight * 0.78));
  const subTop = Math.max(stageBottom + 12, Math.round(canvasHeight * 0.79));
  const subBottom = Math.max(subTop + 40, safeZone.bottom);

  return {
    safeZone: makeZoneRect(left, safeZone.top, maxContentRightX, safeZone.bottom),
    topHeader: makeZoneRect(left, headerTop, maxContentRightX, headerBottom),
    primaryStage: makeZoneRect(left, stageTop, maxContentRightX, stageBottom),
    subtitleZone: makeZoneRect(left, subTop, maxContentRightX, subBottom),
    maxContentRightX,
  };
}

export interface BroadcastSplitGrid {
  safeZone: SafeZoneRect;
  upperMapZone: SafeZoneRect;
  subtitleZone: SafeZoneRect;
  lowerViewportZone: SafeZoneRect;
  lowerViewportRadius: number;
  lowerViewportBorderWidth: number;
  attributionPos: { x: number; y: number };
  bottomClearTopY: number;
}

/**
 * Computes the strict 3-tier "broadcast-split" 9:16 social safe-zone grid
 * (scaled proportionally for any canvas dimension):
 * - Tier 1 (upperMapZone):      y 120..890  (upper map stage)
 * - Tier 2 (subtitleZone):      y 905..1035 (center 3-5 word high-contrast subtitles, 47%-54%)
 * - Tier 3 (lowerViewportZone): y 1055..1675 (centered 960px documentary B-roll viewport)
 * - Clear bottom zone:          y 1700..1920 completely free of UI/subtitles/frames
 */
export function getBroadcastSplitGrid(
  canvasWidth: number,
  canvasHeight: number,
  safeZoneOverride?: SafeZoneRect
): BroadcastSplitGrid {
  const safeZone = safeZoneOverride ?? getSafeZoneRect(canvasWidth, canvasHeight);
  const scaleX = canvasWidth / 1080;
  const scaleY = canvasHeight / 1920;

  if (canvasHeight >= canvasWidth) {
    const upperTop = Math.round(120 * scaleY);
    const upperBottom = Math.round(890 * scaleY);
    const subTop = Math.round(905 * scaleY);
    const subBottom = Math.round(1035 * scaleY);
    const lowerTop = Math.round(1055 * scaleY);
    const lowerBottom = Math.round(1675 * scaleY);
    const lowerW = Math.round(960 * scaleX);
    const lowerLeft = Math.round((canvasWidth - lowerW) / 2);
    const lowerRight = lowerLeft + lowerW;
    // Honor TikTok/Reels/Shorts right safe-zone rail (15% => xMax <= 918 on 1080px)
    // while keeping lowerViewportZone centered at 960px wide (intentional asymmetry).
    const maxSubRight = Math.min(
      lowerRight,
      safeZone.right,
      Math.round(canvasWidth * (1 - motionConfig.safeZones.rightPercent / 100))
    );
    const subRight = Math.max(lowerLeft + 1, maxSubRight);

    return {
      safeZone,
      upperMapZone: makeZoneRect(0, upperTop, canvasWidth, upperBottom),
      subtitleZone: makeZoneRect(lowerLeft, subTop, subRight, subBottom),
      lowerViewportZone: makeZoneRect(lowerLeft, lowerTop, lowerRight, lowerBottom),
      lowerViewportRadius: Math.max(8, Math.round(18 * Math.min(scaleX, scaleY))),
      lowerViewportBorderWidth: Math.max(1.5, Math.round(3 * Math.min(scaleX, scaleY))),
      attributionPos: {
        x: Math.round(84 * scaleX),
        y: Math.round(1625 * scaleY),
      },
      bottomClearTopY: Math.round(1700 * scaleY),
    };
  }

  const padX = Math.round(canvasWidth * 0.05);
  const upperTop = Math.round(canvasHeight * 0.08);
  const upperBottom = Math.round(canvasHeight * 0.46);
  const subTop = Math.round(canvasHeight * 0.475);
  const subBottom = Math.round(canvasHeight * 0.565);
  const lowerTop = Math.round(canvasHeight * 0.58);
  const lowerBottom = Math.round(canvasHeight * 0.89);

  return {
    safeZone,
    upperMapZone: makeZoneRect(0, upperTop, canvasWidth, upperBottom),
    subtitleZone: makeZoneRect(padX, subTop, canvasWidth - padX, subBottom),
    lowerViewportZone: makeZoneRect(padX, lowerTop, canvasWidth - padX, lowerBottom),
    lowerViewportRadius: 14,
    lowerViewportBorderWidth: 3,
    attributionPos: {
      x: padX + 24,
      y: Math.max(lowerTop + 24, lowerBottom - 36),
    },
    bottomClearTopY: Math.round(canvasHeight * 0.91),
  };
}

export type CaptionSafeZoneProfileId =
  | "vertical-broadcast-split"
  | "vertical-classic-bottom"
  | "landscape-full-broadcast";

export interface CaptionSafeZoneProfile {
  id: CaptionSafeZoneProfileId;
  aspect: "9:16" | "16:9";
  minWordsPerChunk: number;
  maxWordsPerChunk: number;
  maxLines: number;
  minCharsPerLine: number;
  maxCharsPerLine: number;
  targetCharsPerSecMin: number;
  targetCharsPerSecMax: number;
  bottomTitleSafeMarginRatio: number;
  rect: SafeZoneRect;
}

/**
 * Returns the strict safe-zone caption profile scaled to `canvasWidth` x `canvasHeight`:
 * - `vertical-broadcast-split` (9:16): 3-5 words, center seam y 905..1035
 * - `vertical-classic-bottom`  (9:16): 3-5 words, bottom band y 1520..1740
 * - `landscape-full-broadcast` (16:9): max 2 lines (32-42 chars/line), 8%-10% bottom title-safe margin, 15-20 chars/sec
 */
export function getCaptionSafeZoneProfile(
  profileId: CaptionSafeZoneProfileId,
  canvasWidth?: number,
  canvasHeight?: number
): CaptionSafeZoneProfile {
  if (profileId === "vertical-broadcast-split") {
    const w = canvasWidth ?? 1080;
    const h = canvasHeight ?? 1920;
    const splitGrid = getBroadcastSplitGrid(w, h);
    return {
      id: "vertical-broadcast-split",
      aspect: "9:16",
      minWordsPerChunk: 3,
      maxWordsPerChunk: 5,
      maxLines: 2,
      minCharsPerLine: 12,
      maxCharsPerLine: 26,
      targetCharsPerSecMin: 14,
      targetCharsPerSecMax: 22,
      bottomTitleSafeMarginRatio: Number(
        Math.max(0, (h - splitGrid.subtitleZone.bottom) / Math.max(1, h)).toFixed(4)
      ),
      rect: splitGrid.subtitleZone,
    };
  }

  if (profileId === "vertical-classic-bottom") {
    const w = canvasWidth ?? 1080;
    const h = canvasHeight ?? 1920;
    const socialGrid = getSocialSafeZoneGrid(w, h);
    return {
      id: "vertical-classic-bottom",
      aspect: "9:16",
      minWordsPerChunk: 3,
      maxWordsPerChunk: 5,
      maxLines: 2,
      minCharsPerLine: 14,
      maxCharsPerLine: 30,
      targetCharsPerSecMin: 14,
      targetCharsPerSecMax: 22,
      bottomTitleSafeMarginRatio: Number(
        Math.max(0, (h - socialGrid.subtitleZone.bottom) / Math.max(1, h)).toFixed(4)
      ),
      rect: socialGrid.subtitleZone,
    };
  }

  const w = canvasWidth ?? 1920;
  const h = canvasHeight ?? 1080;
  const safeZone = getSafeZoneRect(w, h);
  const sideMargin = Math.round(w * 0.08);
  const left = Math.max(safeZone.left, sideMargin);
  const right = Math.min(safeZone.right, w - sideMargin);
  const bottomMarginRatio = 0.09375; // strictly within 8%-10% bottom title-safe band (979px on 1080p)
  const subBottom = Math.min(safeZone.bottom, Math.round(h * (1 - bottomMarginRatio)));
  const subTop = Math.max(
    Math.round(h * 0.74),
    subBottom - Math.max(96, Math.round(h * 0.16))
  );

  return {
    id: "landscape-full-broadcast",
    aspect: "16:9",
    minWordsPerChunk: 4,
    maxWordsPerChunk: 14,
    maxLines: 2,
    minCharsPerLine: 32,
    maxCharsPerLine: 42,
    targetCharsPerSecMin: 15,
    targetCharsPerSecMax: 20,
    bottomTitleSafeMarginRatio: bottomMarginRatio,
    rect: makeZoneRect(left, subTop, Math.max(left + 120, right), Math.max(subTop + 48, subBottom)),
  };
}

export function resolveCaptionSafeZoneProfile(params: {
  width: number;
  height: number;
  editorialLayoutMode?: EditorialLayoutMode;
  explicitProfile?: CaptionSafeZoneProfileId;
}): CaptionSafeZoneProfile {
  if (params.explicitProfile) {
    return getCaptionSafeZoneProfile(
      params.explicitProfile,
      params.width,
      params.height
    );
  }
  if (params.width > params.height) {
    return getCaptionSafeZoneProfile(
      "landscape-full-broadcast",
      params.width,
      params.height
    );
  }
  if (params.editorialLayoutMode === "broadcast-split") {
    return getCaptionSafeZoneProfile(
      "vertical-broadcast-split",
      params.width,
      params.height
    );
  }
  return getCaptionSafeZoneProfile(
    "vertical-classic-bottom",
    params.width,
    params.height
  );
}

export interface KeyStatFlashcardRect {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface KeyStatFlashcardMotion {
  visible: boolean;
  alpha: number;
  slideOffsetY: number;
  scale?: number;
  phase: "hidden" | "enter" | "hold" | "exit";
}

/**
 * Computes deterministic 3-second "Decisive Stat" Flashcard opacity, slide, and pop scale curve
 * purely from segment `progress` in `[0, 1]` via `animeMotionBridge` (`stat-pop`).
 * Active strictly within `[0.30, 0.70]`:
 * - `[0.30..0.36]`: smooth `stat-pop` enter (`alpha` 0 -> 1)
 * - `[0.36..0.64]`: steady hold (`alpha === 1`, `slideOffsetY === 0`, `scale === 1`)
 * - `[0.64..0.70]`: smooth `stat-pop` exit (`alpha` 1 -> 0)
 * - Outside `[0.30, 0.70]`: strictly `visible: false, alpha: 0`
 */
export function computeKeyStatFlashcardMotion(progress: number): KeyStatFlashcardMotion {
  if (!Number.isFinite(progress) || progress <= 0.30 || progress >= 0.70) {
    return {
      visible: false,
      alpha: 0,
      slideOffsetY: 0,
      scale: 1,
      phase: "hidden",
    };
  }
  if (progress < 0.36) {
    const enterSample = sampleAnimePreset("stat-pop", progress - 0.30, 0.06);
    return {
      visible: true,
      alpha: Math.round(enterSample.opacity * 1000) / 1000,
      slideOffsetY: Math.round(enterSample.translateY),
      scale: Math.round(enterSample.scale * 1000) / 1000,
      phase: "enter",
    };
  }
  if (progress <= 0.64) {
    return {
      visible: true,
      alpha: 1,
      slideOffsetY: 0,
      scale: 1,
      phase: "hold",
    };
  }
  const exitSample = sampleAnimePreset("stat-pop", 0.70 - progress, 0.06);
  return {
    visible: true,
    alpha: Math.round(exitSample.opacity * 1000) / 1000,
    slideOffsetY: Math.round(exitSample.translateY * 0.8),
    scale: Math.round(exitSample.scale * 1000) / 1000,
    phase: "exit",
  };
}

/**
 * Returns the deterministic non-overlapping bounding box for the "Decisive Stat" HUD card
 * scaled proportionally from the 1080x1920 reference:
 * - `"broadcast-split"`: top-right corner of lower documentary viewport (`x: 610..1005`, `y: 1075..1235`)
 * - `"classic-bottom"`:  upper-left stage (`x: 64..460`, `y: 315..475`), strictly above subtitleZone
 */
export function getKeyStatFlashcardRect(
  canvasWidth: number,
  canvasHeight: number,
  layoutMode: EditorialLayoutMode
): KeyStatFlashcardRect {
  if (canvasHeight >= canvasWidth) {
    const scaleX = canvasWidth / 1080;
    const scaleY = canvasHeight / 1920;
    if (layoutMode === "broadcast-split") {
      const x = Math.round(610 * scaleX);
      const y = Math.round(1075 * scaleY);
      const right = Math.round(1005 * scaleX);
      const bottom = Math.round(1235 * scaleY);
      return {
        x,
        y,
        width: Math.max(40, right - x),
        height: Math.max(32, bottom - y),
        right,
        bottom,
      };
    }
    const x = Math.round(64 * scaleX);
    const y = Math.round(315 * scaleY);
    const right = Math.round(460 * scaleX);
    const bottom = Math.round(475 * scaleY);
    return {
      x,
      y,
      width: Math.max(40, right - x),
      height: Math.max(32, bottom - y),
      right,
      bottom,
    };
  }

  // Landscape 16:9 proportional placement
  if (layoutMode === "broadcast-split") {
    const splitGrid = getBroadcastSplitGrid(canvasWidth, canvasHeight);
    const cardW = Math.round(Math.min(380, splitGrid.lowerViewportZone.width * 0.36));
    const cardH = Math.round(Math.min(140, splitGrid.lowerViewportZone.height * 0.48));
    const right = splitGrid.lowerViewportZone.right - 16;
    const x = Math.max(splitGrid.lowerViewportZone.left + 16, right - cardW);
    const y = splitGrid.lowerViewportZone.top + 14;
    return {
      x,
      y,
      width: right - x,
      height: cardH,
      right,
      bottom: y + cardH,
    };
  }

  const stage = getSocialSafeZoneGrid(canvasWidth, canvasHeight).primaryStage;
  const cardW = Math.round(Math.min(380, stage.width * 0.36));
  const cardH = Math.round(Math.min(140, stage.height * 0.32));
  const x = stage.left + 12;
  const y = stage.top + 14;
  return {
    x,
    y,
    width: cardW,
    height: cardH,
    right: x + cardW,
    bottom: y + cardH,
  };
}

export function resolveEffectiveEditorialLayoutMode(params: {
  explicitMode?: EditorialLayoutMode;
  playerConfig?: PlayerConfig;
  manuscript?: ProcessedManuscript;
  segment?: SegmentType;
}): EditorialLayoutMode {
  if (params.explicitMode) return params.explicitMode;
  if (params.segment?.renderSpec?.editorialLayoutMode) {
    return params.segment.renderSpec.editorialLayoutMode;
  }
  if (params.playerConfig?.editorialLayoutMode) {
    return params.playerConfig.editorialLayoutMode;
  }
  if (params.manuscript?.meta?.editorialLayoutMode) {
    return params.manuscript.meta.editorialLayoutMode;
  }
  const style = params.manuscript?.meta?.broadcastStyle;
  if (style === "TOP_5_24H" || style === "ONE_MINUTE_BRIEF") {
    return "broadcast-split";
  }
  return "classic-bottom";
}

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
  editorialLayoutMode?: EditorialLayoutMode;
}): RenderSpec {
  const existing = params.segment?.renderSpec;
  const resolvedMedia =
    params.media ?? params.segment?.mainMedia ?? params.segment?.images?.[0] ?? null;
  const resolvedPreset = resolveEditorialStylePresetId(
    params.stylePreset ?? existing?.stylePreset
  );
  const styleTokens = getEditorialStyleTokens(resolvedPreset);
  const resolvedLayoutMode = params.editorialLayoutMode ?? existing?.editorialLayoutMode;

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
    ...(resolvedLayoutMode ? { editorialLayoutMode: resolvedLayoutMode } : {}),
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
