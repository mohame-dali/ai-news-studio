import {
  getEditorialStyleTokens,
  motionConfig,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
  type EditorialStyleTokens,
  type MotionPreset,
} from "@/config/motionConfig";
import {
  alignTimedWordsToDisplay,
  parsePronunciationText,
} from "@/lib/captionTextProcessor";
import type { CaptionEmphasisContext } from "@/lib/captionChunker";
import {
  formatMediaAttributionText,
  getRenderedMedia,
  isAiReconstructionMedia,
  isVectorOrDataScene,
} from "@/lib/renderedMedia";
import { resolveNonRedundantLowerCardText } from "@/lib/editorialVerifier";
import { resolveGeoPairFromText } from "@/lib/visualExtractors";
import { classifyStoryVisualArchetype } from "@/lib/visualDirector";
import {
  estimateProportionalWordTimings,
  isTimedWordsCompatibleWithText,
  rescaleSegmentAudioAlignment,
  rescaleWordTimings,
  wordCuesToTimedWords,
  wordTimingsToTimedWords,
  type SafeTextBox,
} from "@/lib/wordHighlight";
import {
  computeSegmentTransitionState,
  drawBroadcastTvChrome,
  drawKeyStatFlashcard,
  drawKineticSubtitles,
  drawMediaAttributionBadge,
  drawProvenanceDisclosureBadge,
  drawSameStoryCutComposite,
  drawStoryWipeTransition,
  getCachedChannelLogo,
  type SegmentTransitionInput,
  type SegmentTransitionState,
} from "@/scenes/kineticTypography";
import {
  fitAttributionTextToWidth,
  formatSceneMediaAttribution,
  truncateAttributionText,
} from "@/scenes/templates/framedMediaOverlay";
import { render3DGlobeOpener } from "@/scenes/globeOpener";
import { offlineMapRenderer } from "@/scenes/templates/OfflineMapScene";
import {
  buildSceneRenderContext,
  renderBroadcastOverlayChrome,
  renderVisualSceneFrame,
  resolveSceneFromSegment,
} from "@/scenes/registry";
import { sampleAnimePreset } from "@/scenes/animeMotionBridge";
import {
  buildSegmentRenderSpec,
  computeKeyStatFlashcardMotion,
  DEFAULT_RENDER_FPS,
  getBroadcastSplitGrid,
  getKeyStatFlashcardRect,
  getSocialSafeZoneGrid,
  resolveEffectiveEditorialLayoutMode,
  sanitizeSceneForCaptionParity,
  type KeyStatFlashcardRect,
  type RenderSpec,
  type TimelineSpec,
} from "@/scenes/renderSpec";
import { resolveSubBeatState } from "@/scenes/subBeatTimeline";
import { seekVideoDeterministically } from "@/scenes/videoFrameSampler";
import { drawVoxChart, resolveChartDataForSegment, type VoxChartKind } from "@/scenes/vox/voxChart";
import { drawVoxCutoutPhoto } from "@/scenes/vox/voxCutoutPhoto";
import { drawVoxDocumentCard } from "@/scenes/vox/voxDocumentCard";
import { drawVoxLowerThird } from "@/scenes/vox/voxLowerThird";
import { drawVoxPaperBackground } from "@/scenes/vox/voxTextures";
import {
  isVoxStylePreset,
  quantizeGraphicTime,
  resolveHookTitleText,
  resolveHookTitleTokens,
  resolveVoxGraphicProgress,
  VOX_HOOK_TITLE_DURATION_SEC,
  VOX_HOOK_TITLE_FADE_SEC,
  VOX_HOOK_TITLE_PUNCH_SEC,
  type HookTitleTokens,
} from "@/scenes/vox/voxTokens";
import { drawBroadcastFinishOverlays } from "@/scenes/broadcastFinish";
import type { OfflineMapSceneSpec, SceneGeometryCache, SceneRenderContext } from "@/scenes/types";
import type { TtsWord } from "@/services/ttsService";
import type {
  BlurRegion,
  BroadcastNewsCategory,
  EditorialLayoutMode,
  MediaAsset,
  MediaAssetType,
  NewsSceneSpec,
  PlayerConfig,
  ProcessedManuscript,
  SegmentType,
} from "@/types";

export interface RenderFrameAtTimeOptions {
  timeSec: number;
  manuscripts: ProcessedManuscript[];
  timelineSpec: TimelineSpec;
  width: number;
  height: number;
  fps?: number;
  transitionDuration?: number;
  motionPreset?: MotionPreset;
  stylePreset?: EditorialStylePresetId;
  playerConfig?: PlayerConfig;
  showLogo?: boolean;
  ttsWordsBySegment?: Map<string, TtsWord[]> | Record<string, TtsWord[]>;
  loadedImages?: Map<string, HTMLImageElement | null>;
  loadedVideos?: Map<string, HTMLVideoElement | null>;
  brandLogoImage?: HTMLImageElement | null;
  channelLogoImage?: HTMLImageElement | null;
  sceneCache: SceneGeometryCache;
  outgoingCanvas?: HTMLCanvasElement | null;
  syncVideoElementTime?: boolean;
  editorialLayoutMode?: EditorialLayoutMode;
}

export interface RenderFrameResult {
  segmentIndex: number;
  segmentId: string;
  tabIndex: number;
  timeSec: number;
  progress: number;
  renderSpec: RenderSpec;
  resolvedScene: NewsSceneSpec | null;
  hasActiveMediaRender: boolean;
  attributionText: string;
  subtitleBox: SafeTextBox | null;
  transitionState: SegmentTransitionState;
  keyStatCardRender?: {
    rendered: boolean;
    alpha: number;
    rect: KeyStatFlashcardRect | null;
  };
  voxChartRender?: {
    rendered: boolean;
    kind: VoxChartKind | null;
  };
}

interface ResolvedTimelineSlot {
  tabIndex: number;
  segmentIndex: number;
  segmentId: string;
  globalStart: number;
  globalEnd: number;
  segment: SegmentType;
  storyNumber?: number;
  sourceDate?: string;
}

export function getMediaAssetUrl(media?: MediaAssetType): string | undefined {
  if (!media) return undefined;
  if ("url" in media && typeof media.url === "string") {
    return media.url;
  }
  return undefined;
}

function lookupTtsWords(
  wordsLookup: Map<string, TtsWord[]> | Record<string, TtsWord[]> | undefined,
  scopedKey: string,
  segmentId: string
): TtsWord[] | undefined {
  if (!wordsLookup) return undefined;
  if (wordsLookup instanceof Map) {
    return wordsLookup.get(scopedKey) ?? wordsLookup.get(segmentId);
  }
  return wordsLookup[scopedKey] ?? wordsLookup[segmentId];
}

function resolveTimelineSlots(
  manuscripts: ProcessedManuscript[],
  timelineSpec: TimelineSpec
): ResolvedTimelineSlot[] {
  const safeManuscripts = Array.isArray(manuscripts) ? manuscripts : [];
  const isMultiStory = safeManuscripts.length > 1;

  if (timelineSpec.audioCues.length > 0) {
    const slots: ResolvedTimelineSlot[] = [];
    for (const cue of timelineSpec.audioCues) {
      const m = safeManuscripts[cue.tabIndex];
      const seg = m?.segments?.[cue.segmentIndex];
      if (!seg) continue;
      const storySourceDate =
        m?.meta?.pubdate && !Number.isNaN(Date.parse(m.meta.pubdate))
          ? new Date(m.meta.pubdate).toLocaleDateString("fr-FR")
          : undefined;
      slots.push({
        tabIndex: cue.tabIndex,
        segmentIndex: cue.segmentIndex,
        segmentId: cue.segmentId,
        globalStart: cue.start,
        globalEnd: cue.end,
        segment: seg,
        storyNumber: seg.storyNumber ?? (isMultiStory ? cue.tabIndex + 1 : undefined),
        sourceDate: seg.sourceDate ?? storySourceDate,
      });
    }
    if (slots.length > 0) {
      return slots;
    }
  }

  // Fallback mapping using timelineSpec.segments matched sequentially against manuscripts
  const slots: ResolvedTimelineSlot[] = [];
  let flatIdx = 0;
  for (let tabIndex = 0; tabIndex < safeManuscripts.length; tabIndex++) {
    const m = safeManuscripts[tabIndex];
    const storySourceDate =
      m?.meta?.pubdate && !Number.isNaN(Date.parse(m.meta.pubdate))
        ? new Date(m.meta.pubdate).toLocaleDateString("fr-FR")
        : undefined;
    const segs = m?.segments || [];
    for (let segmentIndex = 0; segmentIndex < segs.length; segmentIndex++) {
      const seg = segs[segmentIndex];
      const segmentId = String(seg?.id ?? `tab-${tabIndex}-seg-${segmentIndex}`);
      const tl = timelineSpec.segments[flatIdx];
      const start = tl?.start ?? seg.start ?? 0;
      const end = tl?.end ?? seg.end ?? start + 4;
      slots.push({
        tabIndex,
        segmentIndex,
        segmentId,
        globalStart: start,
        globalEnd: end,
        segment: seg,
        storyNumber: seg.storyNumber ?? (isMultiStory ? tabIndex + 1 : undefined),
        sourceDate: seg.sourceDate ?? storySourceDate,
      });
      flatIdx += 1;
    }
  }
  return slots;
}

export function findActiveSlotIndex(
  slots: Pick<ResolvedTimelineSlot, "globalStart" | "globalEnd">[],
  timeSec: number
): number {
  if (slots.length === 0) return -1;
  const clamped = Math.max(0, timeSec);
  const found = slots.findIndex(
    (slot) => clamped >= slot.globalStart && clamped < slot.globalEnd
  );
  if (found !== -1) return found;
  if (clamped < slots[0].globalStart) return 0;
  return slots.length - 1;
}

function drawBlurredRegions(
  ctx: CanvasRenderingContext2D,
  mediaElem: HTMLImageElement | HTMLVideoElement,
  drawX: number,
  drawY: number,
  renderW: number,
  renderH: number,
  blurRegions?: BlurRegion[]
): void {
  if (!blurRegions || blurRegions.length === 0) return;
  for (const r of blurRegions) {
    const rx = drawX + r.x * renderW;
    const ry = drawY + r.y * renderH;
    const rw = r.w * renderW;
    const rh = r.h * renderH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, rw, rh);
    ctx.clip();
    ctx.filter = "blur(18px)";
    try {
      ctx.drawImage(mediaElem, drawX, drawY, renderW, renderH);
    } catch {
      // Ignore cross-origin draw failures gracefully
    }
    ctx.restore();
  }
}

function drawCoverElementInRect(
  ctx: CanvasRenderingContext2D,
  elem: HTMLImageElement | HTMLVideoElement,
  rect: { x: number; y: number; width: number; height: number },
  options: {
    kenBurnsScale?: number;
    hotspot?: { x: number; y: number };
    blurRegions?: BlurRegion[];
  }
): boolean {
  const isVideo = "videoWidth" in elem;
  const mediaW = isVideo ? (elem as HTMLVideoElement).videoWidth : (elem as HTMLImageElement).naturalWidth;
  const mediaH = isVideo ? (elem as HTMLVideoElement).videoHeight : (elem as HTMLImageElement).naturalHeight;
  if (!mediaW || !mediaH || mediaW <= 0 || mediaH <= 0) {
    return false;
  }

  const kbScale = Math.max(1, options.kenBurnsScale ?? 1.03);
  const mediaRatio = mediaW / mediaH;
  const rectRatio = rect.width / Math.max(1, rect.height);
  let baseW = rect.width;
  let baseH = rect.height;
  if (mediaRatio > rectRatio) {
    baseW = rect.height * mediaRatio;
  } else {
    baseH = rect.width / mediaRatio;
  }
  const renderW = baseW * kbScale;
  const renderH = baseH * kbScale;
  const hsX = options.hotspot?.x ?? 0.5;
  const hsY = options.hotspot?.y ?? 0.5;
  const anchorX = (hsX - 0.5) * renderW;
  const anchorY = (hsY - 0.5) * renderH;
  const drawX = rect.x + rect.width / 2 - renderW / 2 - anchorX * 0.3;
  const drawY = rect.y + rect.height / 2 - renderH / 2 - anchorY * 0.3;

  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  try {
    ctx.drawImage(elem, drawX, drawY, renderW, renderH);
    if (options.blurRegions?.length) {
      drawBlurredRegions(ctx, elem, drawX, drawY, renderW, renderH, options.blurRegions);
    }
  } catch {
    ctx.restore();
    return false;
  }
  ctx.restore();
  return true;
}

function drawSubBeatAssetInRect(
  ctx: CanvasRenderingContext2D,
  asset: MediaAsset,
  rect: { x: number; y: number; width: number; height: number },
  params: {
    localTimeSec: number;
    kenBurnsScale: number;
    syncVideoElementTime: boolean;
    loadedImages?: Map<string, HTMLImageElement | null>;
    loadedVideos?: Map<string, HTMLVideoElement | null>;
    blurRegions?: BlurRegion[];
  }
): boolean {
  const url = asset.url?.trim();
  if (!url || url.startsWith("data:image/svg+xml")) {
    return false;
  }
  const isVideo =
    asset.mediaType === "video" || url.includes(".mp4") || url.includes(".webm");
  if (isVideo) {
    const vid = params.loadedVideos?.get(url) ?? null;
    if (vid && (vid.readyState >= 2 || vid.videoWidth > 0)) {
      seekVideoDeterministically(vid, params.localTimeSec, {
        durationSec: asset.durationSec,
        syncCurrentTime: params.syncVideoElementTime,
      });
      if (
        drawCoverElementInRect(ctx, vid, rect, {
          kenBurnsScale: params.kenBurnsScale,
          blurRegions: params.blurRegions,
        })
      ) {
        return true;
      }
    }
    const posterUrl = asset.posterUrl?.trim();
    if (posterUrl) {
      const posterImg = params.loadedImages?.get(posterUrl) ?? null;
      if (
        posterImg &&
        posterImg.naturalWidth > 0 &&
        drawCoverElementInRect(ctx, posterImg, rect, {
          kenBurnsScale: params.kenBurnsScale,
          blurRegions: params.blurRegions,
        })
      ) {
        return true;
      }
    }
    return false;
  }

  const img = params.loadedImages?.get(url) ?? null;
  if (img && img.naturalWidth > 0) {
    return drawCoverElementInRect(ctx, img, rect, {
      kenBurnsScale: params.kenBurnsScale,
      blurRegions: params.blurRegions,
    });
  }
  return false;
}

function formatSubBeatAttributionText(asset?: MediaAsset | null): string {
  if (!asset) return "";
  const prefix = asset.mediaType === "video" ? "Vidéo" : "Photo";
  const rawAttr = (asset.attribution || asset.provider || "Archive")
    .replace(/\s+/g, " ")
    .trim();
  const hasPrefix = /^(?:photo|vid[ée]o)\s*:/i.test(rawAttr);
  const credit = truncateAttributionText(rawAttr, 42);
  const license = asset.license?.trim();
  const withPrefix = hasPrefix ? credit : `${prefix} : ${credit}`;
  return license && !withPrefix.toLowerCase().includes(license.toLowerCase())
    ? `${withPrefix} (${license})`
    : withPrefix;
}

export type BroadcastSplitTier1Mode = "map" | "scene" | "media" | "editorial-card";

/**
 * Decides the deterministic Tier 1 (upper stage) visual mode in `broadcast-split`.
 * Never forces a France map on non-GEO_INCIDENT stories without a verified anchor.
 */
export function resolveBroadcastSplitTier1Mode(params: {
  resolvedSceneType?: NewsSceneSpec["type"] | null;
  storyArchetype?: string | null;
  hasVerifiedGeoAnchor: boolean;
  hasDocumentaryMedia: boolean;
}): BroadcastSplitTier1Mode {
  if (params.resolvedSceneType === "offline-map") return "map";
  if (params.storyArchetype === "GEO_INCIDENT" && params.hasVerifiedGeoAnchor) return "map";
  if (params.resolvedSceneType) return "scene";
  if (params.hasDocumentaryMedia) return "media";
  return "editorial-card";
}
/**
 * P8 — Vocabulaire visuel Pass 2, partagé par le moteur de rendu.
 * Les valeurs sont celles émises par `generatePass2BroadcastScript`
 * (`visualCue.visualType`) ; le rendu ne les invente pas.
 */
export type Pass2VisualType =
  | "documentary"
  | "vector_scene"
  | "data_chart"
  | "map"
  | "quote_card"
  | "kinetic_typography";

const PASS2_VISUAL_TYPES: ReadonlySet<string> = new Set([
  "documentary",
  "vector_scene",
  "data_chart",
  "map",
  "quote_card",
  "kinetic_typography",
]);

/**
 * P8 — Re-dérive le `visualType` Pass 2 d'un segment au moment du rendu.
 * Le `visualType` n'est pas persisté sur les segments aujourd'hui : on le
 * re-dérive des signaux dont le rendu dispose déjà (type de scène résolue
 * + `directorCue`). Si un pipeline futur persiste `visualType` sur le
 * segment, il est lu en priorité (lecture défensive, aucun champ nouveau
 * n'est exigé). Fonction pure et déterministe (P0-C).
 */
export function resolveSegmentVisualType(params: {
  segment?: SegmentType | null;
  resolvedSceneType?: NewsSceneSpec["type"] | null;
  directorCue?: SegmentType["directorCue"];
}): Pass2VisualType {
  const explicit = (params.segment as { visualType?: unknown } | null | undefined)
    ?.visualType;
  if (typeof explicit === "string" && PASS2_VISUAL_TYPES.has(explicit)) {
    return explicit as Pass2VisualType;
  }
  switch (params.resolvedSceneType) {
    case "offline-map":
      return "map";
    case "quote":
      return "quote_card";
    case "kinetic-type":
      return "kinetic_typography";
    case "big-number":
      return "data_chart";
    case "layered-illustration":
      return "vector_scene";
    default:
      break;
  }
  const cue = params.directorCue;
  if (cue?.keyStatCard) return "data_chart";
  if (cue?.pullQuote) return "quote_card";
  if (cue?.mapFocus || cue?.geoAnchor) return "map";
  return "documentary";
}

/**
 * P8 — Mise en page par plan (`visualType` -> `EditorialLayoutMode`).
 * La mise en page de l’édition est désormais autoritaire pour tous les
 * `visualType` : l’ancienne bascule forcée vers `classic-bottom` pour
 * `map`, `quote_card`, `data_chart`, `kinetic_typography` et `vector_scene`
 * détournait un rendu `broadcast-split` demandé (explicite ou dérivé de
 * `TOP_5_24H`) vers le chemin classique — sous-titres en bas
 * [1590.2..1728] au lieu de la zone centrale [905..1035], et carte
 * décisive jamais dessinée dans son rectangle partagé — rendant
 * inatteignables le Tier 1 carte du `broadcast-split` et la flashcard
 * partagée P4.2. Le rendu partagé met déjà en scène ces plans
 * (Tier 1 carte / scène, Tier 3 viewport documentaire, flashcard).
 * `visualType` reste utilisé pour le routage interne (graphique
 * vérifié `data_chart` en `classic-bottom`), jamais pour changer la
 * mise en page. Déterministe (P0-C). Suivi fermé (M2C) : l'audit
 * (`broadcastCraftAudit.ts`) ne prédit plus la mise en page ; le
 * contrôle de variété porte désormais sur la famille de mise en
 * scène (`resolveBeatStagingFamily` : « graphique » vs
 * « documentaire »).
 */
export function resolveSegmentLayoutMode(
  _visualType: Pass2VisualType,
  editionLayoutMode: EditorialLayoutMode
): EditorialLayoutMode {
  return editionLayoutMode;
}


export interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function doSimpleRectsOverlap(a: SimpleRect, b: SimpleRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Computes a bounded, disjoint attribution pill rect strictly inside `viewport`.
 */
export function computeBroadcastSplitAttributionRect(params: {
  textWidth: number;
  fontSize: number;
  pos: { x: number; y: number };
  viewport: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  avoidRects?: Array<SimpleRect | null | undefined>;
}): { x: number; y: number; width: number; height: number; left: number; top: number; right: number; bottom: number } {
  const { textWidth, fontSize, pos, viewport, avoidRects = [] } = params;
  const padX = Math.round(fontSize * 0.8);
  const padY = Math.round(fontSize * 0.42);
  const pillH = fontSize + padY * 2;
  const minLeft = viewport.left + 12;
  const maxRight = viewport.right - 16;
  const minTop = viewport.top + 8;
  const maxBottom = viewport.bottom - 8;

  let pillX = Math.max(minLeft, Math.min(pos.x, maxRight - Math.min(120, Math.max(1, maxRight - minLeft))));
  const maxW = Math.max(80, maxRight - pillX);
  let pillW = Math.min(maxW, Math.max(fontSize * 4, Math.ceil(textWidth) + padX * 2));
  let pillY = Math.min(maxBottom - pillH, Math.max(minTop, pos.y - pillH / 2));

  for (const avoid of avoidRects) {
    if (!avoid) continue;
    const candidate: SimpleRect = {
      left: pillX,
      top: pillY,
      right: pillX + pillW,
      bottom: pillY + pillH,
    };
    if (!doSimpleRectsOverlap(candidate, avoid)) continue;

    // Prefer narrowing to the left of the obstacle if enough space remains.
    const leftAvailable = avoid.left - 8 - pillX;
    if (leftAvailable >= fontSize * 6) {
      pillW = Math.min(pillW, Math.floor(leftAvailable));
      continue;
    }
    // Otherwise lift cleanly above the obstacle if still inside viewport bounds.
    const liftedY = avoid.top - pillH - 8;
    if (liftedY >= minTop) {
      pillY = liftedY;
      continue;
    }
    // Fallback: shift right of the obstacle if room exists.
    const shiftedX = avoid.right + 8;
    if (shiftedX + fontSize * 4 <= maxRight) {
      pillX = shiftedX;
      pillW = Math.min(pillW, maxRight - pillX);
    }
  }

  return {
    x: pillX,
    y: pillY,
    width: pillW,
    height: pillH,
    left: pillX,
    top: pillY,
    right: pillX + pillW,
    bottom: pillY + pillH,
  };
}

function wrapEditorialTitleLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      if (lines.length === maxLines - 1) {
        current = word;
        break;
      }
      current = word;
    }
  }
  if (current) {
    if (lines.length >= maxLines) {
      lines[maxLines - 1] = truncateAttributionText(
        `${lines[maxLines - 1]} ${current}`,
        Math.max(12, Math.floor(maxWidth / 12))
      );
    } else {
      lines.push(current);
    }
  }
  return lines.slice(0, maxLines);
}

function drawDeterministicSplitEditorialCard(
  ctx: CanvasRenderingContext2D,
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  params: {
    category?: string;
    headline: string;
    subtitle?: string;
    sourceLabel?: string;
    safeRight?: number;
    segTime?: number;
  }
): void {
  const grad = ctx.createLinearGradient(rect.left, rect.top, rect.right, rect.bottom);
  grad.addColorStop(0, "#0F172A");
  grad.addColorStop(0.55, "#1E293B");
  grad.addColorStop(1, "#0B1120");
  ctx.fillStyle = grad;
  ctx.fillRect(rect.left, rect.top, rect.width, rect.height);

  // Subtle deterministic editorial grid lines (no randomness)
  ctx.save();
  ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
  ctx.lineWidth = 1;
  const step = Math.max(48, Math.round(rect.width * 0.08));
  for (let x = rect.left + step; x < rect.right; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, rect.top);
    ctx.lineTo(x, rect.bottom);
    ctx.stroke();
  }
  for (let y = rect.top + step; y < rect.bottom; y += step) {
    ctx.beginPath();
    ctx.moveTo(rect.left, y);
    ctx.lineTo(rect.right, y);
    ctx.stroke();
  }
  ctx.restore();

  const padX = Math.max(28, Math.round(rect.width * 0.06));
  const contentLeft = rect.left + padX;
  const contentRight = Math.min(rect.right - padX, params.safeRight ?? rect.right - padX);
  const contentW = Math.max(160, contentRight - contentLeft);
  const accentColor = "#EF4444";

  // Accent bar driven deterministically by animeMotionBridge broadcast-slide-up
  const cardMotion = sampleAnimePreset(
    "broadcast-slide-up",
    typeof params.segTime === "number" ? params.segTime : 0.45,
    0.45
  );
  const barY = rect.top + Math.round(rect.height * 0.24);
  ctx.save();
  ctx.fillStyle = accentColor;
  const accentBarW = Math.max(14, Math.round(56 * cardMotion.clipProgress));
  ctx.fillRect(contentLeft, barY, accentBarW, 6);

  const catText = (params.category || "ACTUALITÉ").toUpperCase();
  const catFont = Math.max(14, Math.round(rect.width * 0.022));
  ctx.font = `800 ${catFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = "#CBD5E1";
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(catText, contentLeft + 70, barY + 10);

  const titleFont = Math.max(24, Math.min(54, Math.round(rect.width * 0.048)));
  const lineH = Math.round(titleFont * 1.18);
  ctx.font = `800 ${titleFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = "#F8FAFC";
  ctx.textBaseline = "top";
  const titleLines = wrapEditorialTitleLines(
    ctx,
    params.headline || "Point d'actualité vérifié",
    contentW,
    3
  );
  let cursorY = barY + 32;
  for (const line of titleLines) {
    ctx.fillText(line, contentLeft, cursorY);
    cursorY += lineH;
  }

  if (params.subtitle) {
    const subFont = Math.max(16, Math.min(26, Math.round(rect.width * 0.024)));
    ctx.font = `500 ${subFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = "#94A3B8";
    const subLines = wrapEditorialTitleLines(ctx, params.subtitle, contentW, 2);
    cursorY += 16;
    for (const line of subLines) {
      if (cursorY + subFont > rect.bottom - 54) break;
      ctx.fillText(line, contentLeft, cursorY);
      cursorY += Math.round(subFont * 1.32);
    }
  }

  if (params.sourceLabel) {
    const srcFont = Math.max(13, Math.round(rect.width * 0.019));
    ctx.font = `600 ${srcFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = "#CBD5E1";
    ctx.fillText(
      fitAttributionTextToWidth(ctx, params.sourceLabel, contentW),
      contentLeft,
      rect.bottom - 38
    );
  }
  ctx.restore();
}

function drawBroadcastSplitAttributionPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  pos: { x: number; y: number },
  viewport: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  avoidRects?: Array<SimpleRect | null | undefined>
): SimpleRect | null {
  const clean = text.trim();
  if (!clean) return null;
  const fontSize = Math.max(12, Math.round(viewport.width * 0.019));
  const padX = Math.round(fontSize * 0.8);

  ctx.save();
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const rawMaxW = Math.max(120, viewport.right - Math.max(viewport.left + 12, pos.x) - 16);
  const display = fitAttributionTextToWidth(ctx, clean, Math.max(24, rawMaxW - padX * 2));
  const textW = ctx.measureText(display).width;
  const rect = computeBroadcastSplitAttributionRect({
    textWidth: textW,
    fontSize,
    pos,
    viewport,
    avoidRects,
  });

  const fittedDisplay = fitAttributionTextToWidth(
    ctx,
    clean,
    Math.max(24, rect.width - padX * 2)
  );

  ctx.fillStyle = "rgba(11, 15, 25, 0.86)";
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.width, rect.height, 8);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(rect.x, rect.y, Math.max(8, rect.width - padX * 0.4), rect.height);
  ctx.clip();
  ctx.fillStyle = "#F8FAFC";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(fittedDisplay, rect.x + padX, rect.y + rect.height / 2 + 0.5);
  ctx.restore();
  return rect;
}

/**
 * Shared deterministic frame renderer used identically by BOTH live preview playback
 * (VideofyPlayer) and offline export frame-sequence rendering (videoExportRecorder).
 */
function extractVoxMediaRights(media?: MediaAssetType): {
  license?: string;
  licenseValidated?: boolean;
  attributionText?: string;
  publisher?: string;
} {
  if (!media) return {};
  const m = media as {
    license?: string;
    licenseValidated?: boolean;
    byline?: string;
    attributionText?: string;
    credit?: string;
    source?: string;
  };
  return {
    license: typeof m.license === "string" ? m.license : undefined,
    licenseValidated: typeof m.licenseValidated === "boolean" ? m.licenseValidated : undefined,
    attributionText:
      formatMediaAttributionText(media) ||
      (typeof m.attributionText === "string" ? m.attributionText : undefined),
    publisher:
      (typeof m.byline === "string" && m.byline.trim()) ||
      (typeof m.credit === "string" && m.credit.trim()) ||
      (typeof m.source === "string" && m.source.trim()) ||
      undefined,
  };
}

function resolveVoxDocumentProps(params: {
  segment: SegmentType;
  parentManuscript?: ProcessedManuscript;
  cleanCaption: string;
  sourceDate?: string;
  quoteOverride?: string;
  publisherOverride?: string;
}): {
  headline: string;
  excerpt: string;
  exactExcerpt?: string;
  highlightSpan?: string;
  publisher: string;
  date?: string;
} {
  const pressCard = params.segment.directorCue?.pressCard;
  const pullQuote = params.segment.directorCue?.pullQuote;
  const firstFact = params.parentManuscript?.meta?.editorialIntelligence?.reasoning?.traceableFacts?.[0];
  const firstSourceName = params.parentManuscript?.meta?.sources?.[0]?.name;
  const excerpt =
    params.quoteOverride ||
    pressCard?.excerpt ||
    pullQuote?.quote ||
    firstFact?.fact ||
    params.cleanCaption;
  const exactExcerpt =
    firstFact?.fact ||
    pressCard?.excerpt ||
    pullQuote?.quote;
  const candidateSpan =
    pressCard?.highlightWords?.[0] ||
    (pullQuote?.quote && pullQuote.quote.length <= 48 ? pullQuote.quote : undefined);

  return {
    headline:
      pressCard?.headline ||
      params.parentManuscript?.meta?.title ||
      params.cleanCaption ||
      "Repère documentaire",
    excerpt,
    exactExcerpt,
    highlightSpan: candidateSpan,
    publisher:
      params.publisherOverride ||
      pressCard?.publisher ||
      pullQuote?.sourceLabel ||
      firstSourceName ||
      "Source officielle",
    date: pressCard?.dateLabel || params.sourceDate || undefined,
  };
}

/**
 * P1 — Hook Title Card (first beat only, 0–3.0 s).
 * Draws the Pass 2 `onScreenHook` (max 6 words) as a full-width title band
 * inside the safe zone, with a deterministic 0.28 s ease-out scale punch
 * (1.06 -> 1.00), a hold, and a 0.4 s crossfade that completes before
 * t = 3.0 s. The band sits in the upper zone (safeZone.top + 10% of height)
 * so it never overlaps the middle captions (broadcast-split, y ~0.47–0.54h)
 * or the bottom-anchored captions (full-frame). Returns false (draws nothing)
 * when the hook text is empty, when the time is outside 0 to 3.0 s, when the
 * globe opener owns the opening frame, or when the text cannot be fitted.
 * Fully deterministic: no Math.random, no wall-clock, no layout jitter —
 * the same (timeSec, hookText, canvas) always renders the same pixels.
 */
interface HookTitleCardOptions {
  hookText: string;
  timeSec: number;
  width: number;
  height: number;
  presetId: EditorialStylePresetId | undefined;
  styleTokens: EditorialStyleTokens;
  safeZone: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  isVoxClassic: boolean;
  skipWhenGlobeOpener: boolean;
}

function drawHookTitleCard(ctx: CanvasRenderingContext2D, opts: HookTitleCardOptions): boolean {
  const hookText = opts.hookText.trim();
  if (!hookText) return false;
  if (opts.skipWhenGlobeOpener) return false;
  const t = opts.timeSec;
  if (!Number.isFinite(t) || t < 0 || t >= VOX_HOOK_TITLE_DURATION_SEC) return false;

  const tokens: HookTitleTokens = resolveHookTitleTokens(opts.presetId, opts.styleTokens);
  // vox_classic steps graphic animation at 12 fps (camera stays continuous);
  // the punch scale follows the same quantization so the card feels printed.
  const animTime = opts.isVoxClassic ? quantizeGraphicTime(t, 12) : t;
  const punchProgress = Math.max(0, Math.min(1, animTime / VOX_HOOK_TITLE_PUNCH_SEC));
  const punchEase = 1 - Math.pow(1 - punchProgress, 3);
  const scale = 1.06 - 0.06 * punchEase;
  const fadeStart = VOX_HOOK_TITLE_DURATION_SEC - VOX_HOOK_TITLE_FADE_SEC;
  const alpha = t < fadeStart ? 1 : Math.max(0, 1 - (t - fadeStart) / VOX_HOOK_TITLE_FADE_SEC);
  if (alpha <= 0) return false;

  const displayText = tokens.uppercase ? hookText.toUpperCase() : hookText;
  const padX = opts.width * 0.04;
  const maxTextWidth = Math.max(40, opts.safeZone.width - padX * 2);
  // Font size scales with canvas width (both 9:16 and 16:9), capped by height
  // so a wide landscape canvas does not get an oversized title.
  const baseFontSize = Math.min(opts.width * tokens.fontRatio, opts.height * 0.085);
  const minFontSize = Math.max(12, opts.width * tokens.minFontRatio);
  const words = displayText.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;

  const wrapLines = (fontSize: number): string[] | null => {
    ctx.font = `${tokens.fontWeight} ${fontSize}px ${tokens.fontFamily}`;
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxTextWidth) {
        current = candidate;
      } else if (!current) {
        return null; // single word wider than the safe zone even at this size
      } else {
        lines.push(current);
        current = word;
        if (lines.length >= tokens.maxLines) return null;
      }
    }
    if (current) lines.push(current);
    return lines.length > 0 && lines.length <= tokens.maxLines ? lines : null;
  };

  let fontSize = baseFontSize;
  let lines = wrapLines(fontSize);
  while (!lines && fontSize > minFontSize) {
    fontSize = Math.max(minFontSize, fontSize * 0.92);
    lines = wrapLines(fontSize);
  }
  if (!lines) return false;

  const lineHeight = fontSize * 1.15;
  const underlineHeight = Math.max(4, opts.width * 0.006);
  const underlineGap = fontSize * 0.35;
  const bandPadY = fontSize * 0.45;
  const bandHeight = lines.length * lineHeight + bandPadY * 2 + underlineGap + underlineHeight;
  const bandWidth = opts.safeZone.width;
  const bandX = opts.safeZone.left;
  // Upper zone: below the top chrome, above the middle/bottom caption zones.
  const bandTop = opts.safeZone.top + opts.height * 0.1;
  // Never let the band reach the caption area (middle of the frame or lower).
  if (bandTop + bandHeight > opts.height * 0.55) return false;
  const centerX = bandX + bandWidth / 2;
  const centerY = bandTop + bandHeight / 2;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(centerX, centerY);
  ctx.scale(scale, scale);
  ctx.translate(-centerX, -centerY);
  ctx.fillStyle = tokens.bandColor;
  ctx.beginPath();
  ctx.roundRect(bandX, bandTop, bandWidth, bandHeight, 10);
  ctx.fill();
  ctx.fillStyle = tokens.textColor;
  ctx.font = `${tokens.fontWeight} ${fontSize}px ${tokens.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const firstLineCenterY = bandTop + bandPadY + lineHeight / 2;
  lines.forEach((line, idx) => {
    ctx.fillText(line, centerX, firstLineCenterY + idx * lineHeight);
  });
  const underlineWidth = bandWidth * 0.22;
  const underlineY = bandTop + bandPadY + lines.length * lineHeight + underlineGap;
  ctx.fillStyle = tokens.accentColor;
  ctx.beginPath();
  ctx.roundRect(centerX - underlineWidth / 2, underlineY, underlineWidth, underlineHeight, underlineHeight / 2);
  ctx.fill();
  ctx.restore();
  return true;
}
export function renderFrameAtTime(
  ctx: CanvasRenderingContext2D,
  options: RenderFrameAtTimeOptions
): RenderFrameResult | null {
  const {
    timeSec,
    manuscripts,
    timelineSpec,
    width,
    height,
    fps = DEFAULT_RENDER_FPS,
    transitionDuration,
    motionPreset = "Actu",
    stylePreset,
    playerConfig,
    showLogo = true,
    ttsWordsBySegment,
    loadedImages,
    loadedVideos,
    brandLogoImage,
    channelLogoImage,
    sceneCache,
    outgoingCanvas,
    syncVideoElementTime = true,
  } = options;

  const effectiveStylePreset = resolveEditorialStylePresetId(stylePreset, playerConfig);
  const styleTokens = getEditorialStyleTokens(effectiveStylePreset);
  const isE24Style = effectiveStylePreset === "e24-modern";
  const isVoxStyle = isVoxStylePreset(effectiveStylePreset);
  const socialGrid = getSocialSafeZoneGrid(width, height);

  const slots = resolveTimelineSlots(manuscripts, timelineSpec);
  const segIdx = findActiveSlotIndex(slots, timeSec);
  if (segIdx < 0) {
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, width, height);
    return null;
  }

  const slot = slots[segIdx];
  const seg = slot.segment;
  const parentManuscript = manuscripts[slot.tabIndex];
  const effectiveLayoutMode = resolveEffectiveEditorialLayoutMode({
    explicitMode: options.editorialLayoutMode,
    playerConfig,
    manuscript: parentManuscript,
    segment: seg,
  });
  const clampedTime = Math.max(0, timeSec);

  const activeMedia =
    getRenderedMedia(seg)[0] ??
    (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);

  const renderSpec = buildSegmentRenderSpec({
    segment: seg,
    startFrom: slot.globalStart,
    endAt: slot.globalEnd,
    width,
    height,
    fps,
    transitionDuration,
    stylePreset: effectiveStylePreset,
    media: activeMedia,
    editorialLayoutMode: effectiveLayoutMode,
  });

  const segDuration = Math.max(0.1, renderSpec.endAt - renderSpec.startFrom);
  const segTime = Math.max(0, clampedTime - renderSpec.startFrom);
  const progress = Math.max(0, Math.min(1, segTime / segDuration));
  // Only graphic overlays step at 12 fps in vox_classic; camera push-in (`progress`) stays continuous
  const voxGraphicProgress = isVoxStyle
    ? resolveVoxGraphicProgress(segTime, segDuration, effectiveStylePreset)
    : progress;

  const transitionInputs: SegmentTransitionInput[] = slots.map((s) => ({
    storyNumber: s.storyNumber,
    manuscriptIndex: s.tabIndex,
    category: s.segment.category,
    globalStart: s.globalStart,
    globalEnd: s.globalEnd,
  }));

  const transitionState = computeSegmentTransitionState(
    transitionInputs,
    segIdx,
    clampedTime,
    renderSpec.transitionDuration
  );

  // 1. Clear frame background
  if (isVoxStyle) {
    drawVoxPaperBackground(ctx, width, height, effectiveStylePreset);
  } else {
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, width, height);
  }

  // 2. Parse caption & resolve scene vs external photo/video media
  const rawSegText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
  const parsedCaption = parsePronunciationText(rawSegText);
  const cleanCaption = parsedCaption.displayText;

  const mediaUrl = getMediaAssetUrl(activeMedia);
  const isVideoMedia =
    activeMedia?.type === "video" ||
    Boolean(mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));
  const isFallbackDataUrl = Boolean(
    mediaUrl && mediaUrl.startsWith("data:image/svg+xml")
  );
  const videoElem =
    isVideoMedia && mediaUrl ? loadedVideos?.get(mediaUrl) ?? null : null;
  const imgElem =
    !isVideoMedia && mediaUrl && !isFallbackDataUrl
      ? loadedImages?.get(mediaUrl) ?? null
      : null;
  const mainMediaPosterUrl =
    isVideoMedia &&
    activeMedia &&
    "posterUrl" in activeMedia &&
    typeof activeMedia.posterUrl === "string"
      ? activeMedia.posterUrl.trim()
      : "";
  const posterImgElem =
    mainMediaPosterUrl && !mainMediaPosterUrl.startsWith("data:image/svg+xml")
      ? loadedImages?.get(mainMediaPosterUrl) ?? null
      : null;
  const effectiveImgElem = imgElem ?? posterImgElem;

  const hasRealExternalMedia = Boolean(
    (videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) ||
      (effectiveImgElem && effectiveImgElem.naturalWidth > 0)
  );

  const parentReasoning = parentManuscript?.meta?.editorialIntelligence?.reasoning;
  const rawResolvedScene = resolveSceneFromSegment(seg, {
    cleanCaption,
    hasRealExternalMedia,
    title: parentManuscript?.meta?.title,
    facts: parentReasoning?.traceableFacts,
    storyFormat: parentManuscript?.meta?.appliedStoryFormat,
    isBreakingLimitedUpdate: parentReasoning?.narrativePlan?.isBreakingLimitedUpdate,
    causalLinks: parentReasoning?.causalAnalysis?.links,
    affectedGroups: parentReasoning?.consequencesAndImpact?.affectedGroups,
    unknownOrDisputedCauses: parentReasoning?.causalAnalysis?.unknownOrDisputedCauses,
    storyArchetype: parentManuscript?.meta?.visualPlan?.storyArchetype,
    isWorldRoundup: parentManuscript?.meta?.visualPlan?.isWorldRoundup,
  });
  const resolvedScene = rawResolvedScene
    ? sanitizeSceneForCaptionParity(rawResolvedScene, cleanCaption)
    : null;
  // P8 — Mise en page par plan : la mise en page de l’édition fait foi pour
  // tous les visualType (69836d38) ; le visualType ne décide plus de la mise en page.
  const segmentVisualType = resolveSegmentVisualType({
    segment: seg,
    resolvedSceneType: resolvedScene?.type ?? null,
    directorCue: seg.directorCue,
  });
  const segmentLayoutMode = resolveSegmentLayoutMode(
    segmentVisualType,
    effectiveLayoutMode
  );
  const sceneMediaSpec =
    resolvedScene?.type === "offline-map" || resolvedScene?.type === "layered-illustration"
      ? resolvedScene
      : null;
  const scenePrimaryUrl = sceneMediaSpec
    ? sceneMediaSpec.mediaUrl || sceneMediaSpec.photoUrl
    : undefined;
  const sceneSecondaryUrl = sceneMediaSpec?.secondaryMediaUrl;
  const scenePrimaryImg = scenePrimaryUrl
    ? loadedImages?.get(scenePrimaryUrl) ?? (mediaUrl === scenePrimaryUrl ? imgElem : null)
    : null;
  const sceneSecondaryImg = sceneSecondaryUrl
    ? loadedImages?.get(sceneSecondaryUrl) ?? null
    : null;

  const hasPhoneticHints = parsedCaption.displayToSpokenMap.some(
    (entry) => entry.hasPronunciationHint
  );
  const alignDisplayOptions = {
    displayToSpokenMap: parsedCaption.displayToSpokenMap,
    spokenText: parsedCaption.spokenText,
  };
  const scopedKey = `${slot.tabIndex}:${slot.segmentId}`;
  const rawRuntimeWords = lookupTtsWords(ttsWordsBySegment, scopedKey, slot.segmentId);
  const runtimeWords =
    rawRuntimeWords &&
    rawRuntimeWords.length > 0 &&
    (isTimedWordsCompatibleWithText(rawRuntimeWords, cleanCaption) || hasPhoneticHints)
      ? hasPhoneticHints
        ? alignTimedWordsToDisplay(
            cleanCaption,
            rawRuntimeWords,
            segDuration,
            alignDisplayOptions
          )
        : rawRuntimeWords
      : undefined;
  const compatibleWordTimings =
    seg.wordTimings &&
    seg.wordTimings.length > 0 &&
    (isTimedWordsCompatibleWithText(seg.wordTimings, cleanCaption) || hasPhoneticHints)
      ? seg.wordTimings
      : undefined;
  const compatibleAudioAlignment =
    seg.audioAlignment?.words?.length &&
    (isTimedWordsCompatibleWithText(seg.audioAlignment.words, cleanCaption) || hasPhoneticHints)
      ? seg.audioAlignment
      : undefined;

  const segWords =
    runtimeWords && runtimeWords.length > 0
      ? runtimeWords
      : compatibleWordTimings
      ? (() => {
          const lastEnd = compatibleWordTimings[compatibleWordTimings.length - 1]?.endSec ?? 0;
          const spans =
            lastEnd > 0 && Math.abs(lastEnd - segDuration) > 0.02
              ? rescaleWordTimings(compatibleWordTimings, segDuration)
              : compatibleWordTimings;
          return hasPhoneticHints
            ? alignTimedWordsToDisplay(cleanCaption, spans, segDuration, alignDisplayOptions)
            : wordTimingsToTimedWords(spans);
        })()
      : compatibleAudioAlignment
      ? (() => {
          const cues =
            compatibleAudioAlignment.audioDuration > 0 &&
            Math.abs(compatibleAudioAlignment.audioDuration - segDuration) > 0.02
              ? rescaleSegmentAudioAlignment(compatibleAudioAlignment, segDuration).words
              : compatibleAudioAlignment.words;
          return hasPhoneticHints
            ? alignTimedWordsToDisplay(cleanCaption, cues, segDuration, alignDisplayOptions)
            : wordCuesToTimedWords(cues);
        })()
      : cleanCaption.trim()
      ? wordTimingsToTimedWords(estimateProportionalWordTimings(cleanCaption, segDuration))
      : undefined;

  const resolvedChannelLogoUrl =
    playerConfig?.channelLogoUrl?.trim() ||
    motionConfig.editorialTheme.channelBranding.logoUrl;
  const effectiveChannelLogo = showLogo
    ? channelLogoImage ?? getCachedChannelLogo(resolvedChannelLogoUrl)
    : null;

  const enrichedSegment: SegmentType = {
    ...seg,
    storyNumber: slot.storyNumber,
    sourceDate: slot.sourceDate,
  };

  const distinctTabIndices = Array.from(new Set(slots.map((s) => s.tabIndex)));
  const distinctStoryNumbers = Array.from(
    new Set(
      slots
        .map((s) => s.storyNumber)
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    )
  );
  const useTabGrouping = distinctTabIndices.length > 1;
  const totalStories = useTabGrouping
    ? distinctTabIndices.length
    : distinctStoryNumbers.length > 1
    ? distinctStoryNumbers.length
    : 1;
  const activeStoryIndex = useTabGrouping
    ? Math.max(0, distinctTabIndices.indexOf(slot.tabIndex))
    : typeof slot.storyNumber === "number" && distinctStoryNumbers.length > 1
    ? Math.max(0, distinctStoryNumbers.indexOf(slot.storyNumber))
    : 0;
  const currentStorySlots = useTabGrouping
    ? slots.filter((s) => s.tabIndex === slot.tabIndex)
    : typeof slot.storyNumber === "number" && distinctStoryNumbers.length > 1
    ? slots.filter((s) => s.storyNumber === slot.storyNumber)
    : [slot];
  const storyStart = currentStorySlots[0]?.globalStart ?? slot.globalStart;
  const storyEnd =
    currentStorySlots[currentStorySlots.length - 1]?.globalEnd ?? slot.globalEnd;
  const activeStoryProgress = Math.max(
    0,
    Math.min(1, (clampedTime - storyStart) / Math.max(0.1, storyEnd - storyStart))
  );

  const internationalStoriesCount = manuscripts.filter(
    (m) =>
      /international/i.test(String(m?.segments?.[0]?.category || "")) ||
      Boolean(m?.meta?.visualPlan?.isWorldRoundup)
  ).length;
  const isOpenerWorldRoundup =
    slot.tabIndex === 0 &&
    slot.segmentIndex === 0 &&
    manuscripts.length >= 2 &&
    (internationalStoriesCount >= 2 ||
      Boolean(parentManuscript?.meta?.visualPlan?.isWorldRoundup) ||
      (resolvedScene?.type === "kinetic-type" && Boolean(resolvedScene.worldRoundup)));
  const worldRoundupHeadlines = isOpenerWorldRoundup
    ? manuscripts
        .slice(0, 3)
        .map((m) => (m?.meta?.title || "").trim())
        .filter(Boolean)
    : undefined;
  const worldRoundupDate = isOpenerWorldRoundup
    ? slot.sourceDate ||
      (parentManuscript?.meta?.pubdate && !Number.isNaN(Date.parse(parentManuscript.meta.pubdate))
        ? new Date(parentManuscript.meta.pubdate).toLocaleDateString("fr-FR")
        : undefined)
    : undefined;

  const computedBrandLogoLeftX =
    showLogo && brandLogoImage && brandLogoImage.naturalWidth > 0 && brandLogoImage.naturalHeight > 0
      ? (() => {
          const headerZone = socialGrid.topHeader;
          const maxLogoH = Math.min(height * 0.045, headerZone.height * 0.48);
          const rawLogoW = (brandLogoImage.naturalWidth / brandLogoImage.naturalHeight) * maxLogoH;
          const maxLogoW = headerZone.width * 0.28;
          const logoW = Math.min(maxLogoW, rawLogoW);
          return headerZone.right - logoW;
        })()
      : undefined;

  const sceneContext = buildSceneRenderContext({
    segmentId: slot.segmentId,
    segment: enrichedSegment,
    width,
    height,
    currentTime: clampedTime,
    segmentStart: renderSpec.startFrom,
    segmentEnd: renderSpec.endAt,
    cleanCaption,
    words: segWords,
    motionPreset,
    stylePreset: effectiveStylePreset,
    cache: sceneCache,
    playerConfig,
    category: enrichedSegment.category,
    storyNumber: slot.storyNumber,
    sourceDate: slot.sourceDate,
    editorialBeats: enrichedSegment.editorialBeats,
    showChannelLogo: showLogo,
    channelLogoUrl: resolvedChannelLogoUrl,
    channelLogoImage: effectiveChannelLogo,
    backgroundImage: scenePrimaryImg,
    secondaryBackgroundImage: sceneSecondaryImg,
    totalStories,
    activeStoryIndex,
    activeStoryProgress,
    worldRoundupHeadlines,
    worldRoundupDate,
    editorialLayoutMode: segmentLayoutMode,
    brandLogoLeftX: computedBrandLogoLeftX,
  });

  const keyStatCard = enrichedSegment.directorCue?.keyStatCard;
  const keyStatMotion = computeKeyStatFlashcardMotion(progress);
  const keyStatRect = getKeyStatFlashcardRect(width, height, segmentLayoutMode);
  const captionLanguage =
    (parentManuscript?.meta as { language?: string } | undefined)?.language ?? null;
  const extractLocationTerms = (
    loc?: string | { locationLabel?: string; countryOrRegion?: string } | null
  ): string[] => {
    if (!loc) return [];
    if (typeof loc === "string") return [loc];
    return [loc.locationLabel || "", loc.countryOrRegion || ""].filter(Boolean);
  };
  const captionEmphasisContext: CaptionEmphasisContext = {
    entities: Array.from(
      new Set([
        ...(parentReasoning?.centralStory?.actorsAndInstitutions || []),
        ...((parentReasoning?.traceableFacts || [])
          .map((f) => f.who || "")
          .filter(Boolean)),
      ])
    ),
    locations: Array.from(
      new Set([
        ...extractLocationTerms(enrichedSegment.directorCue?.geoAnchor),
        ...extractLocationTerms(enrichedSegment.directorCue?.mapFocus),
        ...((parentReasoning?.traceableFacts || [])
          .map((f) => f.where || "")
          .filter(Boolean)),
      ])
    ),
    impactTag: enrichedSegment.directorCue?.impactTag,
    keyStatValue:
      resolvedScene?.type === "big-number" && resolvedScene.value !== undefined
        ? String(resolvedScene.value)
        : undefined,
    keyStatCard: keyStatCard ?? null,
  };

  const isActiveAiMedia = isAiReconstructionMedia(activeMedia);
  const overlayDisclosureSpec: NewsSceneSpec | null = isActiveAiMedia
    ? {
        type: "actu-direct",
        provenance: "AI_RECONSTRUCTION",
      }
    : null;

  const hasActiveMediaRender = !resolvedScene && hasRealExternalMedia;

  const GLOBE_OPENER_DURATION_SEC = 3.0;
  const GLOBE_OPENER_CROSSFADE_SEC = 0.45;
  const broadcastStyle = parentManuscript?.meta?.broadcastStyle;
  const isMultiStoryRoundupEdition =
    manuscripts.length >= 2 &&
    (isOpenerWorldRoundup ||
      broadcastStyle === "TOP_5_24H" ||
      broadcastStyle === "ONE_MINUTE_BRIEF");
  const isGlobeOpenerActive =
    isMultiStoryRoundupEdition && clampedTime < GLOBE_OPENER_DURATION_SEC;
  const isGlobeOpenerCrossfading =
    isGlobeOpenerActive &&
    clampedTime >= GLOBE_OPENER_DURATION_SEC - GLOBE_OPENER_CROSSFADE_SEC;

  const drawGlobeOpenerOverlay = () => {
    const firstMapSpec =
      resolvedScene?.type === "offline-map"
        ? resolvedScene
        : resolveGeoPairFromText({
            text: `${parentManuscript?.meta?.title || ""} ${cleanCaption}`,
            facts: parentReasoning?.traceableFacts,
            category: seg.category as BroadcastNewsCategory,
          });
    const targetLonDeg = firstMapSpec
      ? "location" in firstMapSpec
        ? firstMapSpec.location.lon
        : firstMapSpec.primary.lon
      : undefined;
    const targetLatDeg = firstMapSpec
      ? "location" in firstMapSpec
        ? firstMapSpec.location.lat
        : firstMapSpec.primary.lat
      : undefined;

    const roundupSpec =
      resolvedScene?.type === "kinetic-type" ? resolvedScene.worldRoundup : undefined;
    const openerBadge =
      roundupSpec?.badge ||
      (broadcastStyle === "TOP_5_24H"
        ? "TOP 5"
        : broadcastStyle === "ONE_MINUTE_BRIEF"
        ? "FLASH MONDE"
        : "GÉOPOLITIQUE");
    const rawLang = (parentManuscript?.meta as { language?: string } | undefined)?.language;
    const openerLanguage: "fr" | "en" | "ar" =
      rawLang === "en" || rawLang === "ar" ? rawLang : "fr";

    render3DGlobeOpener(
      ctx,
      width,
      height,
      clampedTime,
      GLOBE_OPENER_DURATION_SEC,
      {
        language: openerLanguage,
        dateStamp: roundupSpec?.dateStamp || worldRoundupDate || slot.sourceDate,
        badge: openerBadge,
        accentNumber: roundupSpec?.accentNumber || "24",
        accentLabel: roundupSpec?.accentLabel || "HEURES",
        headlines: roundupSpec?.headlines ?? worldRoundupHeadlines,
        targetLonDeg,
        targetLatDeg,
        stylePreset: effectiveStylePreset,
        safeZone: sceneContext.safeZone,
      }
    );
  };

  if (segmentLayoutMode === "broadcast-split") {
    const splitGrid = getBroadcastSplitGrid(width, height, sceneContext.safeZone);
    const subBeat = resolveSubBeatState(seg, segTime, { durationSec: segDuration });

    if (isVoxStyle) {
      drawVoxPaperBackground(ctx, width, height, effectiveStylePreset);
    } else {
      ctx.fillStyle = "#0B0F19";
      ctx.fillRect(0, 0, width, height);
    }

    const isCutTransition = transitionState.active && transitionState.kind === "cut";
    if (isCutTransition) {
      const easeOut = 1 - Math.pow(1 - transitionState.progress, 3);
      const slideX = Math.round((1 - easeOut) * width * 0.035);
      ctx.save();
      ctx.translate(slideX, 0);
    }

    let drewSplitPrimary = false;
    let activeAttrText = "";
    let effectiveSplitAttr = "";
    let splitStatRendered = false;

    if (!isGlobeOpenerActive || isGlobeOpenerCrossfading) {
    // Tier 1: Upper Stage (y: 120..890) — respect P3.5a (no forced France map on non-geo stories)
    const effectiveArchetype =
      parentManuscript?.meta?.visualPlan?.storyArchetype ||
      classifyStoryVisualArchetype({
        title: parentManuscript?.meta?.title,
        facts: parentReasoning?.traceableFacts,
        category: seg.category as BroadcastNewsCategory,
        text: cleanCaption,
        directorCue: seg.directorCue,
      });
    const isGeoArchetype = effectiveArchetype === "GEO_INCIDENT";
    const fallbackGeo =
      resolvedScene?.type === "offline-map" || !isGeoArchetype
        ? null
        : resolveGeoPairFromText({
            text: `${parentManuscript?.meta?.title || ""} ${cleanCaption}`,
            facts: parentReasoning?.traceableFacts,
            category: seg.category as BroadcastNewsCategory,
          });
    const hasDocumentaryMedia = Boolean(
      subBeat.primaryAsset ||
        (videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) ||
        (effectiveImgElem && effectiveImgElem.naturalWidth > 0) ||
        (scenePrimaryImg && scenePrimaryImg.naturalWidth > 0)
    );
    const tier1Mode = resolveBroadcastSplitTier1Mode({
      resolvedSceneType: resolvedScene?.type ?? null,
      storyArchetype: effectiveArchetype,
      hasVerifiedGeoAnchor: Boolean(fallbackGeo),
      hasDocumentaryMedia,
    });
    const um = splitGrid.upperMapZone;
    const upperRect = { x: um.left, y: um.top, width: um.width, height: um.height };
    let tier1RenderedSceneType: NewsSceneSpec["type"] | null = null;

    if (tier1Mode === "map") {
      const tier1MapSpec: OfflineMapSceneSpec | null =
        resolvedScene?.type === "offline-map"
          ? resolvedScene
          : fallbackGeo
          ? {
              type: "offline-map",
              provenance: "PUBLIC_DATA",
              location: {
                lat: fallbackGeo.primary.lat,
                lon: fallbackGeo.primary.lon,
                zoomStart: fallbackGeo.zoomStart,
              },
              ...(fallbackGeo.secondary
                ? {
                    secondaryLocation: {
                      lat: fallbackGeo.secondary.lat,
                      lon: fallbackGeo.secondary.lon,
                    },
                    secondaryLabel: fallbackGeo.secondary.placeName,
                  }
                : {}),
              placeName: fallbackGeo.primary.placeName,
              countryCode: fallbackGeo.primary.countryCode,
              regionFocus: fallbackGeo.regionFocus,
            }
          : null;

      if (tier1MapSpec) {
        const tier1Context: SceneRenderContext = {
          ...sceneContext,
          editorialLayoutMode: "broadcast-split",
          mapViewportRect: um,
          suppressAttributionPill: true,
        };
        offlineMapRenderer.render(
          ctx,
          sanitizeSceneForCaptionParity(tier1MapSpec, cleanCaption) as OfflineMapSceneSpec,
          tier1Context
        );
        tier1RenderedSceneType = "offline-map";
      }
    } else if (tier1Mode === "scene" && resolvedScene && resolvedScene.type !== "offline-map") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(um.left, um.top, um.width, um.height);
      ctx.clip();
      ctx.fillStyle = "#0F172A";
      ctx.fillRect(um.left, um.top, um.width, um.height);
      ctx.translate(um.left, um.top);
      const t1PadX = Math.max(24, Math.round(um.width * 0.045));
      const t1PadY = Math.max(18, Math.round(um.height * 0.04));
      const tier1SceneContext: SceneRenderContext = {
        ...sceneContext,
        segmentId: `${sceneContext.segmentId}:split-t1`,
        editorialLayoutMode: "broadcast-split",
        width: um.width,
        height: um.height,
        isVertical: false,
        suppressAttributionPill: true,
        safeZone: {
          left: t1PadX,
          top: t1PadY,
          right: Math.min(um.width - t1PadX, sceneContext.safeZone.right - um.left),
          bottom: um.height - t1PadY,
          width: Math.max(
            120,
            Math.min(um.width - t1PadX, sceneContext.safeZone.right - um.left) - t1PadX
          ),
          height: um.height - t1PadY * 2,
        },
      };
      renderVisualSceneFrame(ctx, resolvedScene, tier1SceneContext, { skipBroadcastChrome: true });
      ctx.restore();
      tier1RenderedSceneType = resolvedScene.type;
    } else if (tier1Mode === "media") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(um.left, um.top, um.width, um.height);
      ctx.clip();
      ctx.fillStyle = "#0F172A";
      ctx.fillRect(um.left, um.top, um.width, um.height);
      let drewUpperMedia = false;
      if (subBeat.primaryAsset) {
        drewUpperMedia = drawSubBeatAssetInRect(ctx, subBeat.primaryAsset, upperRect, {
          localTimeSec: subBeat.localTimeSec,
          kenBurnsScale: subBeat.kenBurnsScale,
          syncVideoElementTime,
          loadedImages,
          loadedVideos,
          blurRegions: seg.blurRegions,
        });
      }
      if (!drewUpperMedia && videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) {
        seekVideoDeterministically(videoElem, segTime, { syncCurrentTime: syncVideoElementTime });
        drewUpperMedia = drawCoverElementInRect(ctx, videoElem, upperRect, {
          kenBurnsScale: subBeat.kenBurnsScale,
          hotspot: renderSpec.hotspot,
          blurRegions: seg.blurRegions,
        });
      }
      if (!drewUpperMedia && effectiveImgElem && effectiveImgElem.naturalWidth > 0) {
        drewUpperMedia = drawCoverElementInRect(ctx, effectiveImgElem, upperRect, {
          kenBurnsScale: subBeat.kenBurnsScale,
          hotspot: renderSpec.hotspot,
          blurRegions: seg.blurRegions,
        });
      }
      if (!drewUpperMedia && scenePrimaryImg && scenePrimaryImg.naturalWidth > 0) {
        drewUpperMedia = drawCoverElementInRect(ctx, scenePrimaryImg, upperRect, {
          kenBurnsScale: subBeat.kenBurnsScale,
          blurRegions: seg.blurRegions,
        });
      }
      if (drewUpperMedia) {
        const scrim = ctx.createLinearGradient(0, um.top, 0, um.bottom);
        scrim.addColorStop(0, "rgba(11, 15, 25, 0.45)");
        scrim.addColorStop(0.5, "rgba(11, 15, 25, 0.12)");
        scrim.addColorStop(1, "rgba(11, 15, 25, 0.65)");
        ctx.fillStyle = scrim;
        ctx.fillRect(um.left, um.top, um.width, um.height);
      } else if (isVoxStyle) {
        ctx.save();
        ctx.translate(um.left, um.top);
        drawVoxPaperBackground(ctx, um.width, um.height, effectiveStylePreset);
        const docProps = resolveVoxDocumentProps({
          segment: enrichedSegment,
          parentManuscript,
          cleanCaption,
          sourceDate: slot.sourceDate,
        });
        drawVoxDocumentCard({
          ctx,
          width: um.width,
          height: um.height,
          ...docProps,
          progress: voxGraphicProgress,
          segmentTime: segTime,
          segmentDuration: segDuration,
          presetId: effectiveStylePreset,
          safeZone: { left: 16, top: 12, right: um.width - 16, bottom: um.height - 12, width: Math.max(120, um.width - 32), height: Math.max(100, um.height - 24) },
          fitInsideSafeZone: true,
        });
        ctx.restore();
      } else {
        drawDeterministicSplitEditorialCard(ctx, um, {
          category: enrichedSegment.category,
          headline: parentManuscript?.meta?.title || cleanCaption,
          subtitle: slot.sourceDate || undefined,
          safeRight: sceneContext.safeZone.right,
          segTime,
        });
      }
      ctx.restore();
    } else if (isVoxStyle) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(um.left, um.top, um.width, um.height);
      ctx.clip();
      ctx.translate(um.left, um.top);
      drawVoxPaperBackground(ctx, um.width, um.height, effectiveStylePreset);
      const docProps = resolveVoxDocumentProps({
        segment: enrichedSegment,
        parentManuscript,
        cleanCaption,
        sourceDate: slot.sourceDate,
      });
      drawVoxDocumentCard({
        ctx,
        width: um.width,
        height: um.height,
        ...docProps,
        progress: voxGraphicProgress,
        segmentTime: segTime,
        segmentDuration: segDuration,
        presetId: effectiveStylePreset,
        safeZone: { left: 16, top: 12, right: um.width - 16, bottom: um.height - 12, width: Math.max(120, um.width - 32), height: Math.max(100, um.height - 24) },
        fitInsideSafeZone: true,
      });
      ctx.restore();
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.rect(um.left, um.top, um.width, um.height);
      ctx.clip();
      const firstFactSource = parentManuscript?.meta?.sources?.[0]?.name;
      drawDeterministicSplitEditorialCard(ctx, um, {
        category: enrichedSegment.category,
        headline: parentManuscript?.meta?.title || cleanCaption,
        subtitle:
          parentManuscript?.meta?.title && cleanCaption !== parentManuscript.meta.title
            ? cleanCaption
            : slot.sourceDate || undefined,
        sourceLabel: firstFactSource || slot.sourceDate || undefined,
        safeRight: sceneContext.safeZone.right,
        segTime,
      });
      ctx.restore();
    }

    // Subtle crisp horizon divider at bottom edge of Tier 1 map stage
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, splitGrid.upperMapZone.bottom);
    ctx.lineTo(width, splitGrid.upperMapZone.bottom);
    ctx.stroke();
    ctx.restore();

    // Tier 3: Lower Documentary Viewport (y: 1055..1675, 960px wide, 18px radius, 3px #FFFFFF border)
    const lv = splitGrid.lowerViewportZone;
    const viewportRect = {
      x: lv.left,
      y: lv.top,
      width: lv.width,
      height: lv.height,
    };

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(lv.left, lv.top, lv.width, lv.height, splitGrid.lowerViewportRadius);
    ctx.clip();

    if (isVoxStyle) {
      ctx.save();
      ctx.translate(lv.left, lv.top);
      drawVoxPaperBackground(ctx, lv.width, lv.height, effectiveStylePreset);
      ctx.restore();
    } else {
      ctx.fillStyle = "#0F172A";
      ctx.fillRect(lv.left, lv.top, lv.width, lv.height);
    }

    const primaryBlurRegions = seg.blurRegions;

    if (
      subBeat.mode === "2-up-split" &&
      subBeat.primaryAsset &&
      subBeat.secondaryAsset
    ) {
      const halfW = lv.width / 2;
      const leftRect = { x: lv.left, y: lv.top, width: halfW, height: lv.height };
      const rightRect = { x: lv.left + halfW, y: lv.top, width: halfW, height: lv.height };

      const leftOk = drawSubBeatAssetInRect(ctx, subBeat.primaryAsset, leftRect, {
        localTimeSec: subBeat.localTimeSec,
        kenBurnsScale: subBeat.kenBurnsScale,
        syncVideoElementTime,
        loadedImages,
        loadedVideos,
        blurRegions: primaryBlurRegions,
      });

      const slideOffsetX = (1 - subBeat.slideInProgress) * halfW;
      ctx.save();
      ctx.beginPath();
      ctx.rect(rightRect.x, rightRect.y, rightRect.width, rightRect.height);
      ctx.clip();
      ctx.translate(slideOffsetX, 0);
      const rightOk = drawSubBeatAssetInRect(ctx, subBeat.secondaryAsset, rightRect, {
        localTimeSec: subBeat.localTimeSec,
        kenBurnsScale: 1 + (subBeat.kenBurnsScale - 1) * 0.85,
        syncVideoElementTime,
        loadedImages,
        loadedVideos,
      });
      if (!rightOk && leftOk) {
        drawSubBeatAssetInRect(ctx, subBeat.primaryAsset, rightRect, {
          localTimeSec: subBeat.localTimeSec,
          kenBurnsScale: subBeat.kenBurnsScale + 0.03,
          syncVideoElementTime,
          loadedImages,
          loadedVideos,
        });
      }
      ctx.restore();

      if (leftOk || rightOk) {
        ctx.save();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = subBeat.dividerWidthPx;
        ctx.beginPath();
        ctx.moveTo(lv.left + halfW, lv.top);
        ctx.lineTo(lv.left + halfW, lv.bottom);
        ctx.stroke();
        ctx.restore();
        drewSplitPrimary = true;
        activeAttrText = formatSubBeatAttributionText(
          leftOk ? subBeat.primaryAsset : subBeat.secondaryAsset
        );
      }
    }

    if (!drewSplitPrimary && subBeat.primaryAsset) {
      drewSplitPrimary = drawSubBeatAssetInRect(ctx, subBeat.primaryAsset, viewportRect, {
        localTimeSec: subBeat.localTimeSec,
        kenBurnsScale: subBeat.kenBurnsScale,
        syncVideoElementTime,
        loadedImages,
        loadedVideos,
        blurRegions: primaryBlurRegions,
      });
      if (drewSplitPrimary) {
        activeAttrText = formatSubBeatAttributionText(subBeat.primaryAsset);
      }
    }

    if (!drewSplitPrimary && videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) {
      seekVideoDeterministically(videoElem, segTime, { syncCurrentTime: syncVideoElementTime });
      drewSplitPrimary = drawCoverElementInRect(ctx, videoElem, viewportRect, {
        kenBurnsScale: subBeat.kenBurnsScale,
        hotspot: renderSpec.hotspot,
        blurRegions: primaryBlurRegions,
      });
      if (drewSplitPrimary) {
        activeAttrText = formatMediaAttributionText(activeMedia);
      }
    }

    if (!drewSplitPrimary && effectiveImgElem && effectiveImgElem.naturalWidth > 0) {
      if (isVoxStyle) {
        const rights = extractVoxMediaRights(activeMedia);
        const cutout = drawVoxCutoutPhoto({
          ctx,
          width: lv.width,
          height: lv.height,
          image: effectiveImgElem,
          caption: parentManuscript?.meta?.title || cleanCaption,
          publisher: rights.publisher,
          attributionText: rights.attributionText,
          license: rights.license,
          licenseValidated: rights.licenseValidated,
          progress: voxGraphicProgress,
          cameraProgress: progress,
          presetId: effectiveStylePreset,
          segmentTime: segTime,
          segmentDuration: segDuration,
          safeZone: {
            left: lv.left + 12,
            top: lv.top + 12,
            right: lv.right - 12,
            bottom: lv.bottom - 12,
            width: Math.max(120, lv.width - 24),
            height: Math.max(100, lv.height - 24),
          },
          fitInsideSafeZone: true,
        });
        drewSplitPrimary = cutout.drewImage;
        if (cutout.drewImage) {
          activeAttrText = cutout.attributionDisplayed || formatMediaAttributionText(activeMedia);
        }
      } else {
        drewSplitPrimary = drawCoverElementInRect(ctx, effectiveImgElem, viewportRect, {
          kenBurnsScale: subBeat.kenBurnsScale,
          hotspot: renderSpec.hotspot,
          blurRegions: primaryBlurRegions,
        });
        if (drewSplitPrimary) {
          activeAttrText = formatMediaAttributionText(activeMedia);
        }
      }
    }

    if (!drewSplitPrimary && scenePrimaryImg && scenePrimaryImg.naturalWidth > 0) {
      if (isVoxStyle) {
        const cutout = drawVoxCutoutPhoto({
          ctx,
          width: lv.width,
          height: lv.height,
          image: scenePrimaryImg,
          caption: parentManuscript?.meta?.title || cleanCaption,
          publisher: sceneMediaSpec?.sourceLabel,
          attributionText: sceneMediaSpec?.mediaAttribution,
          license: sceneMediaSpec?.mediaLicense,
          progress: voxGraphicProgress,
          cameraProgress: progress,
          presetId: effectiveStylePreset,
          segmentTime: segTime,
          segmentDuration: segDuration,
          safeZone: {
            left: lv.left + 12,
            top: lv.top + 12,
            right: lv.right - 12,
            bottom: lv.bottom - 12,
            width: Math.max(120, lv.width - 24),
            height: Math.max(100, lv.height - 24),
          },
          fitInsideSafeZone: true,
        });
        drewSplitPrimary = cutout.drewImage;
        if (cutout.drewImage && sceneMediaSpec) {
          activeAttrText =
            cutout.attributionDisplayed ||
            formatSceneMediaAttribution(
              sceneMediaSpec.mediaAttribution,
              sceneMediaSpec.mediaLicense,
              sceneMediaSpec.sourceLabel
            );
        }
      } else {
        drewSplitPrimary = drawCoverElementInRect(ctx, scenePrimaryImg, viewportRect, {
          kenBurnsScale: subBeat.kenBurnsScale,
          blurRegions: primaryBlurRegions,
        });
        if (drewSplitPrimary && sceneMediaSpec) {
          activeAttrText = formatSceneMediaAttribution(
            sceneMediaSpec.mediaAttribution,
            sceneMediaSpec.mediaLicense,
            sceneMediaSpec.sourceLabel
          );
        }
      }
    }

    if (
      !drewSplitPrimary &&
      resolvedScene &&
      resolvedScene.type !== "offline-map" &&
      tier1RenderedSceneType !== resolvedScene.type
    ) {
      ctx.save();
      ctx.translate(lv.left, lv.top);
      const padX = Math.max(16, Math.round(lv.width * 0.028));
      const padY = Math.max(12, Math.round(lv.height * 0.03));
      const splitSceneContext: SceneRenderContext = {
        ...sceneContext,
        segmentId: `${sceneContext.segmentId}:split-lv`,
        width: lv.width,
        height: lv.height,
        isVertical: false,
        suppressAttributionPill: true,
        safeZone: {
          left: padX,
          top: padY,
          right: lv.width - padX,
          bottom: lv.height - padY,
          width: lv.width - padX * 2,
          height: lv.height - padY * 2,
        },
      };
      renderVisualSceneFrame(ctx, resolvedScene, splitSceneContext, { skipBroadcastChrome: true });
      ctx.restore();
      if ("sourceLabel" in resolvedScene && resolvedScene.sourceLabel) {
        activeAttrText = resolvedScene.sourceLabel;
      }
    } else if (!drewSplitPrimary && tier1RenderedSceneType && tier1RenderedSceneType === resolvedScene?.type) {
      const firstFactSource = parentManuscript?.meta?.sources?.[0]?.name;
      const resolvedCardHeadline =
        resolveNonRedundantLowerCardText({
          activeCaption: cleanCaption,
          distinctCandidates: [
            parentManuscript?.meta?.title,
            enrichedSegment.directorCue?.pressCard?.headline,
            enrichedSegment.directorCue?.keyStatCard?.label,
            slot.sourceDate ? `Date clé : ${slot.sourceDate}` : undefined,
            firstFactSource ? `Source : ${firstFactSource}` : undefined,
          ],
          fallbackLabel: enrichedSegment.slotLabel || enrichedSegment.category || "Repère éditorial",
        }) || (enrichedSegment.category || "Repère éditorial");
      if (isVoxStyle) {
        const docProps = resolveVoxDocumentProps({
          segment: enrichedSegment,
          parentManuscript,
          cleanCaption,
          sourceDate: slot.sourceDate,
        });
        drawVoxDocumentCard({
          ctx,
          width: lv.width,
          height: lv.height,
          ...docProps,
          headline: resolvedCardHeadline,
          progress: voxGraphicProgress,
          segmentTime: segTime,
          segmentDuration: segDuration,
          presetId: effectiveStylePreset,
          safeZone: {
            left: lv.left + 12,
            top: lv.top + 12,
            right: lv.right - 12,
            bottom: lv.bottom - 12,
            width: Math.max(120, lv.width - 24),
            height: Math.max(100, lv.height - 24),
          },
          fitInsideSafeZone: true,
        });
      } else {
        drawDeterministicSplitEditorialCard(ctx, lv, {
          category: enrichedSegment.category || "SYNTHÈSE",
          headline: resolvedCardHeadline,
          sourceLabel:
            (resolvedScene && "sourceLabel" in resolvedScene && resolvedScene.sourceLabel) ||
            firstFactSource ||
            slot.sourceDate ||
            undefined,
          segTime,
        });
      }
      if (resolvedScene && "sourceLabel" in resolvedScene && resolvedScene.sourceLabel) {
        activeAttrText = resolvedScene.sourceLabel;
      }
    } else if (!drewSplitPrimary) {
      const firstFactSource = parentManuscript?.meta?.sources?.[0]?.name;
      const resolvedCardHeadline =
        resolveNonRedundantLowerCardText({
          activeCaption: cleanCaption,
          distinctCandidates: [
            parentManuscript?.meta?.title,
            enrichedSegment.directorCue?.pressCard?.headline,
            enrichedSegment.directorCue?.keyStatCard?.label,
            slot.sourceDate ? `Date clé : ${slot.sourceDate}` : undefined,
            firstFactSource ? `Source : ${firstFactSource}` : undefined,
          ],
          fallbackLabel: enrichedSegment.slotLabel || enrichedSegment.category || "Point d'actualité",
        }) || (enrichedSegment.category || "Point d'actualité");
      if (isVoxStyle) {
        const docProps = resolveVoxDocumentProps({
          segment: enrichedSegment,
          parentManuscript,
          cleanCaption,
          sourceDate: slot.sourceDate,
        });
        drawVoxDocumentCard({
          ctx,
          width: lv.width,
          height: lv.height,
          ...docProps,
          headline: resolvedCardHeadline,
          progress: voxGraphicProgress,
          segmentTime: segTime,
          segmentDuration: segDuration,
          presetId: effectiveStylePreset,
          safeZone: {
            left: lv.left + 12,
            top: lv.top + 12,
            right: lv.right - 12,
            bottom: lv.bottom - 12,
            width: Math.max(120, lv.width - 24),
            height: Math.max(100, lv.height - 24),
          },
          fitInsideSafeZone: true,
        });
      } else {
        drawDeterministicSplitEditorialCard(ctx, lv, {
          category: enrichedSegment.category,
          headline: resolvedCardHeadline,
          sourceLabel: slot.sourceDate || firstFactSource || undefined,
          segTime,
        });
      }
    }

    ctx.restore();

    // 3px crisp #FFFFFF rounded container border around Tier 3 viewport
    ctx.save();
    ctx.lineWidth = splitGrid.lowerViewportBorderWidth;
    ctx.strokeStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.roundRect(lv.left, lv.top, lv.width, lv.height, splitGrid.lowerViewportRadius);
    ctx.stroke();
    ctx.restore();

    const keyStatActive = Boolean(
      !isGlobeOpenerActive &&
        keyStatCard &&
        keyStatMotion.visible &&
        keyStatMotion.alpha > 0
    );
    const fallbackLegal = formatMediaAttributionText(activeMedia);
    effectiveSplitAttr = activeAttrText || (drewSplitPrimary ? fallbackLegal : "");
    if (effectiveSplitAttr) {
      drawBroadcastSplitAttributionPill(
        ctx,
        effectiveSplitAttr,
        splitGrid.attributionPos,
        lv,
        keyStatActive
          ? [
              {
                left: keyStatRect.x,
                top: keyStatRect.y,
                right: keyStatRect.right,
                bottom: keyStatRect.bottom,
              },
            ]
          : undefined
      );
    }

    // P4.2 3-second Decisive Stat Flashcard in broadcast-split lower documentary viewport (x: 610..1005, y: 1075..1235)
    splitStatRendered =
      !isGlobeOpenerActive &&
      keyStatCard &&
      keyStatMotion.visible &&
      keyStatMotion.alpha > 0
        ? drawKeyStatFlashcard(ctx, {
            card: keyStatCard,
            rect: keyStatRect,
            motion: keyStatMotion,
            stylePreset: effectiveStylePreset,
            impactTag: enrichedSegment.directorCue?.impactTag,
            isDramatic: sceneContext.isDramatic,
          })
        : false;
    }

    if (isGlobeOpenerActive) {
      drawGlobeOpenerOverlay();
    }

    if (isCutTransition) {
      ctx.restore();
    }

    // Top scrim + Broadcast Chrome + Progress Bars + Brand Logo (leaving y 1700..1920 clear)
    const topScrimH = Math.min(splitGrid.upperMapZone.top + 80, height * styleTokens.scrim.topHeightRatio);
    const topGrad = ctx.createLinearGradient(0, 0, 0, topScrimH);
    topGrad.addColorStop(0, `rgba(0,0,0,${styleTokens.scrim.topStartAlpha})`);
    topGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, width, topScrimH);

    const chromeOffset = drawBroadcastTvChrome(ctx, sceneContext);
    const disclosureSpec =
      overlayDisclosureSpec ||
      (resolvedScene &&
      (resolvedScene.provenance === "AI_RECONSTRUCTION" ||
        ("isAiGenerated" in resolvedScene && resolvedScene.isAiGenerated) ||
        ("aiProvenance" in resolvedScene && Boolean(resolvedScene.aiProvenance)))
        ? resolvedScene
        : null);
    if (disclosureSpec) {
      drawProvenanceDisclosureBadge(
        ctx,
        disclosureSpec.provenance === "AI_RECONSTRUCTION" ||
          ("isAiGenerated" in disclosureSpec && disclosureSpec.isAiGenerated) ||
          ("aiProvenance" in disclosureSpec && Boolean(disclosureSpec.aiProvenance))
          ? "AI_RECONSTRUCTION"
          : disclosureSpec.provenance,
        sceneContext.safeZone,
        width,
        disclosureSpec.sourceLabel,
        chromeOffset,
        effectiveStylePreset
      );
    }

    // Tier 2: Center High-Contrast Active-Word Subtitles (y: 905..1035)
    const renderedSplitSubBox = cleanCaption.trim()
      ? drawKineticSubtitles(ctx, {
          text: cleanCaption,
          words: segWords,
          segmentTime: segTime,
          segmentDuration: segDuration,
          canvasWidth: width,
          canvasHeight: height,
          placement: "middle",
          motionPreset,
          stylePreset: effectiveStylePreset,
          editorialLayoutMode: "broadcast-split",
          textColor: "#FFFFFF",
          highlightColor: "#EF4444",
          phraseWindow: { minWords: 3, maxWords: 5 },
          language: captionLanguage,
          emphasisContext: captionEmphasisContext,
          captionProfile:
            width > height ? "landscape-full-broadcast" : "vertical-broadcast-split",
        })
      : null;

    if (transitionState.active) {
      if (transitionState.kind === "cut" && outgoingCanvas) {
        drawSameStoryCutComposite(ctx, outgoingCanvas, width, height, transitionState.progress);
      } else if (transitionState.kind === "story-wipe") {
        drawStoryWipeTransition(ctx, {
          width,
          height,
          safeZone: sceneContext.safeZone,
          progress: transitionState.progress,
          fromStoryNumber: transitionState.fromStoryNumber,
          toStoryNumber: transitionState.toStoryNumber,
          toCategory: transitionState.toCategory,
          outgoingCanvas,
          stylePreset: effectiveStylePreset,
        });
      }
      drawBroadcastTvChrome(ctx, sceneContext);
    }

    // Top progress bars
    const progressActiveBg = isE24Style
      ? styleTokens.theme.accent.alertRed
      : playerConfig?.colors?.progress?.active?.background || styleTokens.theme.accent.alertRed;
    const progressInactiveBg = isE24Style
      ? "rgba(2, 2, 6, 0.55)"
      : playerConfig?.colors?.progress?.inactive?.background || "rgba(0,0,0,0.5)";

    const barMargin = width * 0.04;
    const barTop = height * 0.025;
    const barHeight = height * 0.006;
    const availableW = width - barMargin * 2;
    const barCount = Math.max(1, slots.length);
    const barGap = width * 0.012;
    const barW = (availableW - barGap * (barCount - 1)) / barCount;

    slots.forEach((s, idx) => {
      const sDur = Math.max(0.1, s.globalEnd - s.globalStart);
      const isDone = clampedTime >= s.globalEnd;
      const isCur = clampedTime >= s.globalStart && clampedTime < s.globalEnd;
      const fill = isDone ? 1 : isCur ? (clampedTime - s.globalStart) / sDur : 0;
      const barX = barMargin + idx * (barW + barGap);

      ctx.fillStyle = progressInactiveBg;
      ctx.beginPath();
      ctx.roundRect(barX, barTop, barW, barHeight, barHeight / 2);
      ctx.fill();

      if (fill > 0) {
        ctx.fillStyle = progressActiveBg;
        ctx.beginPath();
        ctx.roundRect(barX, barTop, barW * Math.min(1, fill), barHeight, barHeight / 2);
        ctx.fill();
      }
    });

    if (showLogo && brandLogoImage && brandLogoImage.naturalWidth > 0 && brandLogoImage.naturalHeight > 0) {
      const headerZone = socialGrid.topHeader;
      const maxLogoH = Math.min(height * 0.045, headerZone.height * 0.48);
      const rawLogoW = (brandLogoImage.naturalWidth / brandLogoImage.naturalHeight) * maxLogoH;
      const maxLogoW = headerZone.width * 0.28;
      const logoW = Math.min(maxLogoW, rawLogoW);
      const logoH =
        rawLogoW > maxLogoW
          ? (brandLogoImage.naturalHeight / brandLogoImage.naturalWidth) * logoW
          : maxLogoH;
      const logoX = headerZone.right - logoW;
      const logoY = Math.max(
        headerZone.top,
        Math.min(headerZone.bottom - logoH, barTop + barHeight + height * 0.02)
      );
      ctx.drawImage(brandLogoImage, logoX, logoY, logoW, logoH);
    }

    if (playerConfig?.broadcastFinish) {
      const lastSegEnd =
        timelineSpec.segments[timelineSpec.segments.length - 1]?.end ?? 1;
      const totalDur = Math.max(0.001, lastSegEnd);
      const fpsSafe = Math.max(1, fps || DEFAULT_RENDER_FPS);
      drawBroadcastFinishOverlays(ctx, width, height, playerConfig.broadcastFinish, {
        globalProgress: Math.max(0, Math.min(1, clampedTime / totalDur)),
        timeSec: clampedTime,
        frameIndex: Math.round(clampedTime * fpsSafe),
        sourceLabel: effectiveSplitAttr || undefined,
        isVertical: height > width,
      });
    }

    // P1 — Hook Title Card on the first beat only (0–3.0 s); skipped when
    // the hook text is empty or the globe opener owns the opening frame.
    drawHookTitleCard(ctx, {
      hookText: resolveHookTitleText(seg),
      timeSec: clampedTime,
      width,
      height,
      presetId: effectiveStylePreset,
      styleTokens,
      safeZone: sceneContext.safeZone,
      isVoxClassic: effectiveStylePreset === "vox_classic",
      skipWhenGlobeOpener: isGlobeOpenerActive,
    });
    return {
      segmentIndex: segIdx,
      segmentId: slot.segmentId,
      tabIndex: slot.tabIndex,
      timeSec: clampedTime,
      progress,
      renderSpec,
      resolvedScene,
      hasActiveMediaRender: drewSplitPrimary,
      attributionText: effectiveSplitAttr,
      subtitleBox: renderedSplitSubBox,
      transitionState,
      keyStatCardRender: {
        rendered: splitStatRendered,
        alpha: splitStatRendered ? keyStatMotion.alpha : 0,
        rect: splitStatRendered ? keyStatRect : null,
      },
      voxChartRender: { rendered: false, kind: null },
    };
  }

  const isCutTransition = transitionState.active && transitionState.kind === "cut";
  if (isCutTransition) {
    const easeOut = 1 - Math.pow(1 - transitionState.progress, 3);
    const slideX = Math.round((1 - easeOut) * width * 0.035);
    ctx.save();
    ctx.translate(slideX, 0);
  }

  // 3. Draw background media (Ken Burns + Hotspot + RGPD blur) OR unified procedural scene
  if (isGlobeOpenerActive && !isGlobeOpenerCrossfading) {
    drawGlobeOpenerOverlay();
  } else {
    let drewClassicMedia = false;

    if (
      hasActiveMediaRender &&
      videoElem &&
      (videoElem.readyState >= 2 || videoElem.videoWidth > 0)
    ) {
      ctx.save();

      let scale = styleTokens.kenBurns.baseScale + 0.01;
      let transX = 0;
      let transY = 0;
      const vZoom = styleTokens.kenBurns.videoZoomDelta;
      const vPan = styleTokens.kenBurns.videoPanRatio;

      switch (seg.cameraMovement) {
        case "zoom-in":
          scale = 1.0 + progress * vZoom;
          break;
        case "zoom-out":
          scale = 1.0 + vZoom - progress * vZoom;
          break;
        case "pan-left":
          scale = 1.0 + vZoom * 0.67;
          transX = (0.5 - progress) * (width * vPan);
          break;
        case "pan-right":
          scale = 1.0 + vZoom * 0.67;
          transX = -(0.5 - progress) * (width * vPan);
          break;
        case "pan-up":
          scale = 1.0 + vZoom * 0.67;
          transY = (0.5 - progress) * (height * vPan);
          break;
        case "pan-down":
          scale = 1.0 + vZoom * 0.67;
          transY = -(0.5 - progress) * (height * vPan);
          break;
        default:
          scale = styleTokens.kenBurns.baseScale;
      }

      const totalScale = scale * renderSpec.hotspot.scale;
      ctx.translate(width / 2 + transX, height / 2 + transY);
      ctx.scale(totalScale, totalScale);

      if (
        syncVideoElementTime &&
        videoElem.duration &&
        Number.isFinite(videoElem.duration) &&
        videoElem.duration > 0
      ) {
        const targetVideoTime = segTime % videoElem.duration;
        if (Math.abs(videoElem.currentTime - targetVideoTime) > 0.02) {
          videoElem.currentTime = targetVideoTime;
        }
      }

      const vW = videoElem.videoWidth || 1080;
      const vH = videoElem.videoHeight || 1920;
      const vidRatio = vW / vH;
      const canvasRatio = width / height;
      let renderW = width;
      let renderH = height;

      if (vidRatio > canvasRatio) {
        renderW = height * vidRatio;
      } else {
        renderH = width / vidRatio;
      }

      const anchorX = (renderSpec.hotspot.x - 0.5) * renderW;
      const anchorY = (renderSpec.hotspot.y - 0.5) * renderH;
      const drawX = -renderW / 2 - anchorX * 0.35;
      const drawY = -renderH / 2 - anchorY * 0.35;

      try {
        ctx.drawImage(videoElem, drawX, drawY, renderW, renderH);
        const videoBlurRegions =
          (activeMedia && "blurRegions" in activeMedia
            ? activeMedia.blurRegions
            : undefined) || seg.blurRegions;
        drawBlurredRegions(
          ctx,
          videoElem,
          drawX,
          drawY,
          renderW,
          renderH,
          videoBlurRegions
        );
        drewClassicMedia = true;
      } catch {
        drewClassicMedia = false;
      }

      ctx.restore();
      if (drewClassicMedia) {
        renderBroadcastOverlayChrome(ctx, sceneContext, overlayDisclosureSpec);
      }
    }

    if (
      !drewClassicMedia &&
      hasActiveMediaRender &&
      effectiveImgElem &&
      effectiveImgElem.naturalWidth > 0
    ) {
      if (isVoxStyle) {
        drawVoxPaperBackground(ctx, width, height, effectiveStylePreset);
        const rights = extractVoxMediaRights(activeMedia);
        const cutout = drawVoxCutoutPhoto({
          ctx,
          width,
          height,
          image: effectiveImgElem,
          caption: parentManuscript?.meta?.title || cleanCaption,
          publisher: rights.publisher,
          attributionText: rights.attributionText,
          license: rights.license,
          licenseValidated: rights.licenseValidated,
          progress: voxGraphicProgress,
          cameraProgress: progress,
          presetId: effectiveStylePreset,
          segmentTime: segTime,
          segmentDuration: segDuration,
          safeZone: sceneContext.safeZone,
          fitInsideSafeZone: true,
        });
        drewClassicMedia = cutout.drewImage;
        if (drewClassicMedia) {
          renderBroadcastOverlayChrome(ctx, sceneContext, overlayDisclosureSpec);
        }
      } else {
        ctx.save();

        let scale = styleTokens.kenBurns.baseScale + 0.02;
        let transX = 0;
        let transY = 0;
        let rotateRad = 0;
        const iZoom = styleTokens.kenBurns.zoomDelta;
        const iPan = styleTokens.kenBurns.panRatio;
        const iRot = styleTokens.kenBurns.rotateDeg;

        switch (seg.cameraMovement) {
          case "zoom-in":
            scale = 1.0 + progress * iZoom;
            break;
          case "zoom-out":
            scale = 1.0 + iZoom - progress * iZoom;
            break;
          case "pan-left":
            scale = 1.0 + iZoom * 0.67;
            transX = (0.5 - progress) * (width * iPan);
            break;
          case "pan-right":
            scale = 1.0 + iZoom * 0.67;
            transX = -(0.5 - progress) * (width * iPan);
            break;
          case "pan-up":
            scale = 1.0 + iZoom * 0.67;
            transY = (0.5 - progress) * (height * iPan);
            break;
          case "pan-down":
            scale = 1.0 + iZoom * 0.67;
            transY = -(0.5 - progress) * (height * iPan);
            break;
          case "zoom-rotate-left":
            scale = 1.0 + progress * (iZoom * 0.8);
            rotateRad = (-progress * iRot * Math.PI) / 180;
            break;
          case "zoom-rotate-right":
            scale = 1.0 + progress * (iZoom * 0.8);
            rotateRad = (progress * iRot * Math.PI) / 180;
            break;
          default:
            scale = styleTokens.kenBurns.baseScale;
        }

        const totalScale = scale * renderSpec.hotspot.scale;
        ctx.translate(width / 2 + transX, height / 2 + transY);
        if (rotateRad !== 0) {
          ctx.rotate(rotateRad);
        }
        ctx.scale(totalScale, totalScale);

        const imgRatio = effectiveImgElem.naturalWidth / effectiveImgElem.naturalHeight;
        const canvasRatio = width / height;
        let renderW = width;
        let renderH = height;

        if (imgRatio > canvasRatio) {
          renderW = height * imgRatio;
        } else {
          renderH = width / imgRatio;
        }

        const anchorX = (renderSpec.hotspot.x - 0.5) * renderW;
        const anchorY = (renderSpec.hotspot.y - 0.5) * renderH;
        const drawX = -renderW / 2 - anchorX * 0.35;
        const drawY = -renderH / 2 - anchorY * 0.35;

        ctx.drawImage(effectiveImgElem, drawX, drawY, renderW, renderH);

        const imgBlurRegions =
          (activeMedia && "blurRegions" in activeMedia
            ? activeMedia.blurRegions
            : undefined) || seg.blurRegions;
        drawBlurredRegions(
          ctx,
          effectiveImgElem,
          drawX,
          drawY,
          renderW,
          renderH,
          imgBlurRegions
        );

        ctx.restore();
        drewClassicMedia = true;
        renderBroadcastOverlayChrome(ctx, sceneContext, overlayDisclosureSpec);
      }
    }

    if (!drewClassicMedia) {
      if (
        isVoxStyle &&
        (!resolvedScene ||
          resolvedScene.type === "actu-direct" ||
          resolvedScene.type === "quote")
      ) {
        drawVoxPaperBackground(ctx, width, height, effectiveStylePreset);
        const docProps = resolveVoxDocumentProps({
          segment: enrichedSegment,
          parentManuscript,
          cleanCaption,
          sourceDate: slot.sourceDate,
          quoteOverride: resolvedScene?.type === "quote" ? resolvedScene.quote : undefined,
          publisherOverride:
            resolvedScene?.type === "quote"
              ? resolvedScene.speaker || resolvedScene.sourceLabel
              : undefined,
        });
        drawVoxDocumentCard({
          ctx,
          width,
          height,
          ...docProps,
          progress: voxGraphicProgress,
          segmentTime: segTime,
          segmentDuration: segDuration,
          presetId: effectiveStylePreset,
          safeZone: sceneContext.safeZone,
          fitInsideSafeZone: true,
        });
        renderBroadcastOverlayChrome(
          ctx,
          sceneContext,
          overlayDisclosureSpec ||
            resolvedScene || {
              type: "actu-direct",
              provenance: isActiveAiMedia ? "AI_RECONSTRUCTION" : "ORIGINAL_GRAPHIC",
            }
        );
        // Vox lower third: only for "quote" scenes, where the speaker is a
        // real person to identify (title = speaker, subtitle = source).
        // The bar anchors itself above the subtitle zone, so it never
        // covers the kinetic subtitles drawn later. Other Vox scenes
        // already carry their identification on the document card /
        // cutout footer, so no lower third is drawn for them; the
        // broadcast-split layout is intentionally not wired either —
        // its lower viewport already shows the document card and the
        // attribution pill, with no free band above the subtitles.
        if (
          isVoxStyle &&
          resolvedScene?.type === "quote" &&
          resolvedScene.speaker
        ) {
          drawVoxLowerThird({
            ctx,
            width,
            height,
            title: resolvedScene.speaker,
            subtitle:
              resolvedScene.sourceLabel && resolvedScene.sourceLabel !== resolvedScene.speaker
                ? resolvedScene.sourceLabel
                : undefined,
            kicker: "CITATION",
            progress: voxGraphicProgress,
            presetId: effectiveStylePreset,
            safeZone: sceneContext.safeZone,
            segmentTime: segTime,
            segmentDuration: segDuration,
          });
        }
      } else {
        renderVisualSceneFrame(
          ctx,
          resolvedScene || {
            type: "actu-direct",
            provenance: isActiveAiMedia ? "AI_RECONSTRUCTION" : "ORIGINAL_GRAPHIC",
          },
          sceneContext
        );
      }
    }
  }

  if (isGlobeOpenerCrossfading) {
    drawGlobeOpenerOverlay();
  }

  if (isCutTransition) {
    ctx.restore();
  }

  // 4. Vignette gradients for legibility
  const topScrimH = height * styleTokens.scrim.topHeightRatio;
  const topGrad = ctx.createLinearGradient(0, 0, 0, topScrimH);
  topGrad.addColorStop(0, `rgba(0,0,0,${styleTokens.scrim.topStartAlpha})`);
  topGrad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, width, topScrimH);

  const botScrimY = height * styleTokens.scrim.bottomStartRatio;
  const botScrimH = height - botScrimY;
  const botGrad = ctx.createLinearGradient(0, botScrimY, 0, height);
  botGrad.addColorStop(0, "rgba(0,0,0,0)");
  botGrad.addColorStop(1, `rgba(0,0,0,${styleTokens.scrim.bottomEndAlpha})`);
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, botScrimY, width, botScrimH);

  // P4 — data_chart : graphique animé vérifié (voxChart) quand les données
  // sourcées existent ; sinon repli sur keyStatCard (P8). Sans keyStatCard,
  // le plan reste un plein écran classique.
  const verifiedChartData =
    segmentVisualType === "data_chart"
      ? resolveChartDataForSegment({
          keyStatCard: keyStatCard ?? null,
          pressCard: enrichedSegment.directorCue?.pressCard ?? null,
          sourceDate: slot.sourceDate ?? null,
          resolvedScene,
        })
      : null;
  // P4.2 — Le compteur Vox est une seconde présentation de la même valeur que
  // la carte `keyStatCard` : le dessiner ici afficherait la valeur à tout
  // instant (hors fenêtre [0,30..0,70] de la carte) et `!classicChartRendered`
  // empêcherait ensuite la carte décisive de jamais se dessiner en
  // `classic-bottom`. Quand une carte existe, le compteur s’efface devant
  // elle ; les barres / la frise (données structurées, sans carte) et le
  // compteur sans carte continuent de se dessiner.
  const chartIsKeyStatCounter =
    verifiedChartData?.kind === "counter" && Boolean(keyStatCard);
  const classicChartRendered =
    verifiedChartData && !chartIsKeyStatCounter
    ? drawVoxChart({
        ctx,
        data: verifiedChartData,
        rect: socialGrid.primaryStage,
        segmentTime: segTime,
        segmentDuration: segDuration,
        presetId: effectiveStylePreset,
        stylePreset: effectiveStylePreset,
      })
    : false;
  // P4.2 3-second Decisive Stat Flashcard in classic-bottom upper-left stage (x: 64..460, y: 315..475)
  const classicStatRendered =
    !classicChartRendered &&
    keyStatCard && keyStatMotion.visible && keyStatMotion.alpha > 0
      ? drawKeyStatFlashcard(ctx, {
          card: keyStatCard,
          rect: keyStatRect,
          motion: keyStatMotion,
          stylePreset: effectiveStylePreset,
          impactTag: enrichedSegment.directorCue?.impactTag,
          isDramatic: sceneContext.isDramatic,
        })
      : false;

  // 5. Kinetic Subtitles (identical across preview & export)
  const textBgColor = isE24Style
    ? styleTokens.subtitle.backgroundColor
    : playerConfig?.colors?.text?.background || styleTokens.subtitle.backgroundColor;
  const textColor = isE24Style
    ? styleTokens.subtitle.textColor
    : playerConfig?.colors?.text?.text || styleTokens.subtitle.textColor;
  const subtitlePlacement = seg.style || "bottom";
  const renderedSubtitleBox = cleanCaption.trim()
    ? drawKineticSubtitles(ctx, {
        text: cleanCaption,
        words: segWords,
        segmentTime: segTime,
        segmentDuration: segDuration,
        canvasWidth: width,
        canvasHeight: height,
        placement: subtitlePlacement,
        motionPreset,
        stylePreset: effectiveStylePreset,
        backgroundColor: textBgColor,
        textColor,
        highlightColor: motionConfig.editorialTheme.accent.highlightYellow.toUpperCase(),
        phraseWindow:
          subtitlePlacement === "bottom"
            ? width > height
              ? { minWords: 4, maxWords: 14 }
              : { minWords: 3, maxWords: 5 }
            : false,
        language: captionLanguage,
        emphasisContext: captionEmphasisContext,
        captionProfile:
          width > height ? "landscape-full-broadcast" : "vertical-classic-bottom",
      })
    : null;

  // 6. 10-frame animated cut or directional story wipe transition
  if (transitionState.active) {
    if (transitionState.kind === "cut" && outgoingCanvas) {
      drawSameStoryCutComposite(
        ctx,
        outgoingCanvas,
        width,
        height,
        transitionState.progress
      );
    } else if (transitionState.kind === "story-wipe") {
      drawStoryWipeTransition(ctx, {
        width,
        height,
        safeZone: sceneContext.safeZone,
        progress: transitionState.progress,
        fromStoryNumber: transitionState.fromStoryNumber,
        toStoryNumber: transitionState.toStoryNumber,
        toCategory: transitionState.toCategory,
        outgoingCanvas,
        stylePreset: effectiveStylePreset,
      });
    }
    drawBroadcastTvChrome(ctx, sceneContext);
  }

  // 7. Top segment progress bars
  const progressActiveBg = isE24Style
    ? styleTokens.theme.accent.alertRed
    : playerConfig?.colors?.progress?.active?.background || styleTokens.theme.accent.alertRed;
  const progressInactiveBg = isE24Style
    ? "rgba(2, 2, 6, 0.55)"
    : playerConfig?.colors?.progress?.inactive?.background || "rgba(0,0,0,0.5)";

  const barMargin = width * 0.04;
  const barTop = height * 0.025;
  const barHeight = height * 0.006;
  const availableW = width - barMargin * 2;
  const barCount = Math.max(1, slots.length);
  const barGap = width * 0.012;
  const barW = (availableW - barGap * (barCount - 1)) / barCount;

  slots.forEach((s, idx) => {
    const sDur = Math.max(0.1, s.globalEnd - s.globalStart);
    const isDone = clampedTime >= s.globalEnd;
    const isCur = clampedTime >= s.globalStart && clampedTime < s.globalEnd;
    const fill = isDone ? 1 : isCur ? (clampedTime - s.globalStart) / sDur : 0;
    const barX = barMargin + idx * (barW + barGap);

    ctx.fillStyle = progressInactiveBg;
    ctx.beginPath();
    ctx.roundRect(barX, barTop, barW, barHeight, barHeight / 2);
    ctx.fill();

    if (fill > 0) {
      ctx.fillStyle = progressActiveBg;
      ctx.beginPath();
      ctx.roundRect(barX, barTop, barW * Math.min(1, fill), barHeight, barHeight / 2);
      ctx.fill();
    }
  });

  // 8. Top-right brand logo (clamped inside strict 9:16 topHeader social safe zone, never mirrored)
  if (showLogo && brandLogoImage && brandLogoImage.naturalWidth > 0 && brandLogoImage.naturalHeight > 0) {
    const headerZone = socialGrid.topHeader;
    const maxLogoH = Math.min(height * 0.045, headerZone.height * 0.48);
    const rawLogoW = (brandLogoImage.naturalWidth / brandLogoImage.naturalHeight) * maxLogoH;
    const maxLogoW = headerZone.width * 0.28;
    const logoW = Math.min(maxLogoW, rawLogoW);
    const logoH =
      rawLogoW > maxLogoW
        ? (brandLogoImage.naturalHeight / brandLogoImage.naturalWidth) * logoW
        : maxLogoH;
    const logoX = headerZone.right - logoW;
    const logoY = Math.max(
      headerZone.top,
      Math.min(headerZone.bottom - logoH, barTop + barHeight + height * 0.02)
    );
    ctx.drawImage(brandLogoImage, logoX, logoY, logoW, logoH);
  }

  // 9. Bottom-left legal attribution badge (preserving P0-A safe-area separation)
  const legalBadge = formatMediaAttributionText(activeMedia);
  const sceneHasFramedOverlay = Boolean(
    sceneMediaSpec &&
      scenePrimaryImg &&
      scenePrimaryImg.naturalWidth > 0 &&
      (sceneMediaSpec.type === "offline-map" ||
        sceneMediaSpec.mediaRole ||
        (sceneSecondaryImg && sceneSecondaryImg.naturalWidth > 0) ||
        sceneMediaSpec.mediaUrl)
  );
  const isLegacyPhotoBackdrop = Boolean(
    !sceneHasFramedOverlay &&
      resolvedScene?.type === "layered-illustration" &&
      scenePrimaryImg &&
      scenePrimaryImg.naturalWidth > 0
  );
  const sceneAttributionText =
    sceneMediaSpec && scenePrimaryImg && scenePrimaryImg.naturalWidth > 0
      ? formatSceneMediaAttribution(
          sceneMediaSpec.mediaAttribution,
          sceneMediaSpec.mediaLicense,
          sceneMediaSpec.sourceLabel
        )
      : "";
  const hasPhotoAttribution = hasActiveMediaRender || isLegacyPhotoBackdrop;
  if (legalBadge && hasPhotoAttribution) {
    drawMediaAttributionBadge(ctx, {
      canvasWidth: width,
      canvasHeight: height,
      text: legalBadge,
      subtitleBox: renderedSubtitleBox,
      subtitlePlacement: seg.style || "bottom",
    });
  }

  if (playerConfig?.broadcastFinish) {
    const lastSegEnd =
      timelineSpec.segments[timelineSpec.segments.length - 1]?.end ?? 1;
    const totalDur = Math.max(0.001, lastSegEnd);
    const fpsSafe = Math.max(1, fps || DEFAULT_RENDER_FPS);
    const stampLabel = hasPhotoAttribution
      ? legalBadge
      : sceneHasFramedOverlay
        ? legalBadge || sceneAttributionText
        : "";
    drawBroadcastFinishOverlays(ctx, width, height, playerConfig.broadcastFinish, {
      globalProgress: Math.max(0, Math.min(1, clampedTime / totalDur)),
      timeSec: clampedTime,
      frameIndex: Math.round(clampedTime * fpsSafe),
      sourceLabel: stampLabel || undefined,
      isVertical: height > width,
    });
  }

  // P1 — Hook Title Card on the first beat only (0–3.0 s); skipped when
  // the hook text is empty or the globe opener owns the opening frame.
  drawHookTitleCard(ctx, {
    hookText: resolveHookTitleText(seg),
    timeSec: clampedTime,
    width,
    height,
    presetId: effectiveStylePreset,
    styleTokens,
    safeZone: sceneContext.safeZone,
    isVoxClassic: effectiveStylePreset === "vox_classic",
    skipWhenGlobeOpener: isGlobeOpenerActive,
  });
  return {
    segmentIndex: segIdx,
    segmentId: slot.segmentId,
    tabIndex: slot.tabIndex,
    timeSec: clampedTime,
    progress,
    renderSpec,
    resolvedScene,
    hasActiveMediaRender,
    attributionText: hasPhotoAttribution
      ? legalBadge
      : sceneHasFramedOverlay
        ? legalBadge || sceneAttributionText
        : "",
    subtitleBox: renderedSubtitleBox,
    transitionState,
    keyStatCardRender: {
      rendered: classicStatRendered,
      alpha: classicStatRendered ? keyStatMotion.alpha : 0,
      rect: classicStatRendered ? keyStatRect : null,
    },
    voxChartRender: {
      rendered: classicChartRendered,
      kind:
        classicChartRendered && verifiedChartData ? verifiedChartData.kind : null,
    },
  };
}
