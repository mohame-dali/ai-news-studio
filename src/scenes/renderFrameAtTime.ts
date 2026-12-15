import {
  getEditorialStyleTokens,
  motionConfig,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
  type MotionPreset,
} from "@/config/motionConfig";
import { parsePronunciationText } from "@/lib/manuscriptProcessor";
import {
  formatMediaAttributionText,
  getRenderedMedia,
  isAiReconstructionMedia,
  isVectorOrDataScene,
} from "@/lib/renderedMedia";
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
  drawKineticSubtitles,
  drawMediaAttributionBadge,
  drawSameStoryCutComposite,
  drawStoryWipeTransition,
  getCachedChannelLogo,
  type SegmentTransitionInput,
  type SegmentTransitionState,
} from "@/scenes/kineticTypography";
import { formatSceneMediaAttribution } from "@/scenes/templates/framedMediaOverlay";
import {
  buildSceneRenderContext,
  renderBroadcastOverlayChrome,
  renderVisualSceneFrame,
  resolveSceneFromSegment,
} from "@/scenes/registry";
import {
  buildSegmentRenderSpec,
  DEFAULT_RENDER_FPS,
  getSocialSafeZoneGrid,
  sanitizeSceneForCaptionParity,
  type RenderSpec,
  type TimelineSpec,
} from "@/scenes/renderSpec";
import type { SceneGeometryCache } from "@/scenes/types";
import type { TtsWord } from "@/services/ttsService";
import type {
  BlurRegion,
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

/**
 * Shared deterministic frame renderer used identically by BOTH live preview playback
 * (VideofyPlayer) and offline export frame-sequence rendering (videoExportRecorder).
 */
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
  });

  const segDuration = Math.max(0.1, renderSpec.endAt - renderSpec.startFrom);
  const segTime = Math.max(0, clampedTime - renderSpec.startFrom);
  const progress = Math.max(0, Math.min(1, segTime / segDuration));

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
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, width, height);

  // 2. Parse caption & resolve scene vs external photo/video media
  const rawSegText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
  const [cleanCaption] = parsePronunciationText(rawSegText);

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

  const hasRealExternalMedia = Boolean(
    (videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) ||
      (imgElem && imgElem.naturalWidth > 0)
  );

  const parentManuscript = manuscripts[slot.tabIndex];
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

  const scopedKey = `${slot.tabIndex}:${slot.segmentId}`;
  const rawRuntimeWords = lookupTtsWords(ttsWordsBySegment, scopedKey, slot.segmentId);
  const runtimeWords = isTimedWordsCompatibleWithText(rawRuntimeWords, cleanCaption)
    ? rawRuntimeWords
    : undefined;
  const compatibleWordTimings =
    seg.wordTimings &&
    seg.wordTimings.length > 0 &&
    isTimedWordsCompatibleWithText(seg.wordTimings, cleanCaption)
      ? seg.wordTimings
      : undefined;
  const compatibleAudioAlignment =
    seg.audioAlignment?.words?.length &&
    isTimedWordsCompatibleWithText(seg.audioAlignment.words, cleanCaption)
      ? seg.audioAlignment
      : undefined;

  const segWords =
    runtimeWords && runtimeWords.length > 0
      ? runtimeWords
      : compatibleWordTimings
      ? wordTimingsToTimedWords(
          (() => {
            const lastEnd = compatibleWordTimings[compatibleWordTimings.length - 1]?.endSec ?? 0;
            return lastEnd > 0 && Math.abs(lastEnd - segDuration) > 0.02
              ? rescaleWordTimings(compatibleWordTimings, segDuration)
              : compatibleWordTimings;
          })()
        )
      : compatibleAudioAlignment
      ? wordCuesToTimedWords(
          compatibleAudioAlignment.audioDuration > 0 &&
            Math.abs(compatibleAudioAlignment.audioDuration - segDuration) > 0.02
            ? rescaleSegmentAudioAlignment(compatibleAudioAlignment, segDuration).words
            : compatibleAudioAlignment.words
        )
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
  });

  const isActiveAiMedia = isAiReconstructionMedia(activeMedia);
  const overlayDisclosureSpec: NewsSceneSpec | null = isActiveAiMedia
    ? {
        type: "actu-direct",
        provenance: "AI_RECONSTRUCTION",
      }
    : null;

  const hasActiveMediaRender = !resolvedScene && hasRealExternalMedia;
  const isCutTransition = transitionState.active && transitionState.kind === "cut";
  if (isCutTransition) {
    const easeOut = 1 - Math.pow(1 - transitionState.progress, 3);
    const slideX = Math.round((1 - easeOut) * width * 0.035);
    ctx.save();
    ctx.translate(slideX, 0);
  }

  // 3. Draw background media (Ken Burns + Hotspot + RGPD blur) OR unified procedural scene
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
    } catch {
      // Silent fallback if cross-origin prevents reading video pixels
    }

    ctx.restore();
    renderBroadcastOverlayChrome(ctx, sceneContext, overlayDisclosureSpec);
  } else if (hasActiveMediaRender && imgElem && imgElem.naturalWidth > 0) {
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

    const imgRatio = imgElem.naturalWidth / imgElem.naturalHeight;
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

    ctx.drawImage(imgElem, drawX, drawY, renderW, renderH);

    const imgBlurRegions =
      (activeMedia && "blurRegions" in activeMedia
        ? activeMedia.blurRegions
        : undefined) || seg.blurRegions;
    drawBlurredRegions(
      ctx,
      imgElem,
      drawX,
      drawY,
      renderW,
      renderH,
      imgBlurRegions
    );

    ctx.restore();
    renderBroadcastOverlayChrome(ctx, sceneContext, overlayDisclosureSpec);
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
        phraseWindow: subtitlePlacement === "bottom" ? { minWords: 4, maxWords: 6 } : false,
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
  };
}
