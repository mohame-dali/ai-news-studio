import {
  getSafeZoneRect,
  motionConfig,
  type MotionPreset,
  type SafeZoneRect,
} from "@/config/motionConfig";
import {
  fitTextBoxToSafeArea,
  getWordHighlightState,
  getWordTimings,
  type SafeTextBox,
  type TimedWord,
} from "@/lib/wordHighlight";
import type { SceneProvenance } from "@/types";
import type { KineticTypeSceneSpec, SceneRenderContext } from "./types";

export interface SubtitleRenderOptions {
  text: string;
  words?: TimedWord[];
  segmentTime: number;
  segmentDuration: number;
  canvasWidth: number;
  canvasHeight: number;
  placement?: "top" | "middle" | "bottom";
  motionPreset?: MotionPreset;
  backgroundColor?: string;
  textColor?: string;
  highlightColor?: string;
}

/**
 * Wraps text into lines constrained by pixel width on the active Canvas 2D font,
 * also capping per-line character count according to motionConfig when appropriate.
 */
export function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxCharsPerLine = Number.POSITIVE_INFINITY
): string[] {
  const tokens = text.trim().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return [];

  const lines: string[] = [];
  let currentLine = "";

  for (const token of tokens) {
    const candidate = currentLine ? `${currentLine} ${token}` : token;
    const fitsWidth = ctx.measureText(candidate).width <= maxWidth;
    const fitsChars = candidate.length <= maxCharsPerLine;

    if (currentLine && (!fitsWidth || !fitsChars)) {
      lines.push(currentLine);
      currentLine = token;
    } else {
      currentLine = candidate;
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}

export function drawKineticSubtitles(
  ctx: CanvasRenderingContext2D,
  options: SubtitleRenderOptions
): SafeTextBox | null {
  const {
    text,
    words,
    segmentTime,
    segmentDuration,
    canvasWidth,
    canvasHeight,
    placement = "bottom",
    motionPreset = "Actu",
    backgroundColor = motionConfig.editorialTheme.accent.primary,
    textColor = motionConfig.editorialTheme.text.primary,
    highlightColor = motionConfig.highlightColor,
  } = options;

  const trimmed = text.trim();
  if (!trimmed) return null;

  const isVertical = canvasHeight >= canvasWidth;
  const fontSize = Math.round(
    canvasWidth *
      (isVertical
        ? motionConfig.verticalSubtitleFontRatio
        : motionConfig.horizontalSubtitleFontRatio)
  );
  const lineHeight = fontSize * motionConfig.subtitleLineHeightRatio;
  const padY = fontSize * motionConfig.subtitlePaddingVerticalRatio;
  const padX = fontSize * motionConfig.subtitlePaddingHorizontalRatio;

  ctx.save();
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
  ctx.textBaseline = "middle";

  const maxCandidateWidth = canvasWidth * 0.85;
  const allLines = wrapCanvasLines(
    ctx,
    trimmed,
    maxCandidateWidth,
    motionConfig.maxSubtitleCharactersPerLine * 2
  );
  const timedWords = getWordTimings(trimmed, words, Math.max(0.5, segmentDuration));
  const highlightState = getWordHighlightState(
    timedWords,
    Math.max(0, segmentTime),
    motionPreset
  );

  // If a sentence exceeds maxSubtitleLines, window around the currently active line
  const maxLines = motionConfig.maxSubtitleLines;
  let visibleLines = allLines;
  let wordOffsetBeforeWindow = 0;

  if (allLines.length > maxLines) {
    let activeLineIdx = 0;
    if (highlightState.wordIndex >= 0) {
      let runningWords = 0;
      for (let i = 0; i < allLines.length; i++) {
        const count = allLines[i].split(/\s+/u).filter(Boolean).length;
        if (highlightState.wordIndex < runningWords + count) {
          activeLineIdx = i;
          break;
        }
        runningWords += count;
      }
    }
    const windowStart = Math.min(
      Math.max(0, activeLineIdx - (maxLines - 1)),
      allLines.length - maxLines
    );
    for (let i = 0; i < windowStart; i++) {
      wordOffsetBeforeWindow += allLines[i].split(/\s+/u).filter(Boolean).length;
    }
    visibleLines = allLines.slice(windowStart, windowStart + maxLines);
  }

  let widestLine = 0;
  for (const line of visibleLines) {
    widestLine = Math.max(widestLine, ctx.measureText(line).width);
  }

  const desiredBoxWidth = Math.min(canvasWidth * 0.9, widestLine + padX * 2);
  const desiredBoxHeight = visibleLines.length * lineHeight + padY * 2;
  const rawX = (canvasWidth - desiredBoxWidth) / 2;
  let rawY = canvasHeight * 0.82 - desiredBoxHeight;
  if (placement === "top") {
    rawY = canvasHeight * 0.14;
  } else if (placement === "middle") {
    rawY = (canvasHeight - desiredBoxHeight) / 2;
  }

  const safeBox = fitTextBoxToSafeArea(
    {
      x: rawX,
      y: rawY,
      width: desiredBoxWidth,
      height: desiredBoxHeight,
    },
    canvasWidth,
    canvasHeight
  );

  // Rounded cartouche container
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.48)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = backgroundColor;
  ctx.beginPath();
  ctx.roundRect(safeBox.x, safeBox.y, safeBox.width, safeBox.height, 14);
  ctx.fill();
  ctx.restore();

  const outlineWidth = Math.max(
    motionConfig.subtitleOutlineWidthPx,
    fontSize * motionConfig.subtitleOutlineWidthRatio
  );

  let globalWordCursor = wordOffsetBeforeWindow;
  const centerX = safeBox.x + safeBox.width / 2;

  visibleLines.forEach((lineText, lineIdx) => {
    const lineTokens = lineText.split(/\s+/u).filter(Boolean);
    const lineY = safeBox.y + padY + lineIdx * lineHeight + lineHeight / 2;
    const lineWidth = ctx.measureText(lineText).width;
    let cursorX = centerX - lineWidth / 2;
    const spaceWidth = ctx.measureText(" ").width;

    lineTokens.forEach((token, tokenIdx) => {
      const tokenWidth = ctx.measureText(token).width;
      const tokenCenterX = cursorX + tokenWidth / 2;
      const isActiveWord = globalWordCursor === highlightState.wordIndex;
      const wordScale = isActiveWord ? highlightState.scale : 1;

      ctx.save();
      ctx.translate(tokenCenterX, lineY);
      if (wordScale !== 1) {
        ctx.scale(wordScale, wordScale);
      }

      ctx.textAlign = "center";
      ctx.lineJoin = "round";
      ctx.lineWidth = outlineWidth;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
      ctx.strokeText(token, 0, 0);

      if (isActiveWord && highlightState.highlighted) {
        ctx.fillStyle = highlightColor;
        ctx.shadowColor = "rgba(250, 204, 21, 0.65)";
        ctx.shadowBlur = 8;
      } else {
        ctx.fillStyle = textColor;
      }
      ctx.fillText(token, 0, 0);
      ctx.restore();

      cursorX += tokenWidth + (tokenIdx < lineTokens.length - 1 ? spaceWidth : 0);
      globalWordCursor += 1;
    });
  });

  ctx.restore();
  return safeBox;
}

export interface MediaAttributionLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  padX: number;
  padY: number;
}

export function computeMediaAttributionLayout(params: {
  canvasWidth: number;
  canvasHeight: number;
  textWidth: number;
  subtitleBox?: SafeTextBox | null;
  subtitlePlacement?: "top" | "middle" | "bottom";
  topChromeBottomY?: number;
}): MediaAttributionLayout {
  const {
    canvasWidth,
    canvasHeight,
    textWidth,
    subtitleBox,
    subtitlePlacement = "bottom",
    topChromeBottomY,
  } = params;

  const safeZone = getSafeZoneRect(canvasWidth, canvasHeight);
  const isVertical = canvasHeight >= canvasWidth;
  const fontSize = Math.max(
    13,
    Math.round(isVertical ? canvasWidth * 0.017 : canvasWidth * 0.0125)
  );
  const padX = Math.round(fontSize * 0.8);
  const padY = Math.round(fontSize * 0.45);
  const height = fontSize + padY * 2;
  const maxBadgeW = Math.min(
    safeZone.width * 0.82,
    canvasWidth * motionConfig.sourceBadgeMaxWidthSafeAreaRatio
  );
  const width = Math.min(maxBadgeW, Math.max(fontSize * 4, Math.ceil(textWidth) + padX * 2));
  const x = safeZone.left;

  const gap = Math.round(canvasHeight * 0.012);
  const minY = Math.max(safeZone.top, topChromeBottomY ?? safeZone.top);

  let y: number;
  if (subtitleBox && subtitlePlacement === "bottom") {
    y = Math.max(minY, subtitleBox.y - gap - height);
  } else {
    y = Math.max(minY, safeZone.bottom - height);
  }

  return {
    x,
    y,
    width,
    height,
    fontSize,
    padX,
    padY,
  };
}

export function drawMediaAttributionBadge(
  ctx: CanvasRenderingContext2D,
  options: {
    canvasWidth: number;
    canvasHeight: number;
    text: string;
    subtitleBox?: SafeTextBox | null;
    subtitlePlacement?: "top" | "middle" | "bottom";
    topChromeBottomY?: number;
  }
): MediaAttributionLayout | null {
  const cleanText = options.text.trim();
  if (!cleanText) return null;

  const isVertical = options.canvasHeight >= options.canvasWidth;
  const fontSize = Math.max(
    13,
    Math.round(isVertical ? options.canvasWidth * 0.017 : options.canvasWidth * 0.0125)
  );

  ctx.save();
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const measuredWidth = ctx.measureText(cleanText).width;
  const layout = computeMediaAttributionLayout({
    canvasWidth: options.canvasWidth,
    canvasHeight: options.canvasHeight,
    textWidth: measuredWidth,
    subtitleBox: options.subtitleBox,
    subtitlePlacement: options.subtitlePlacement,
    topChromeBottomY: options.topChromeBottomY,
  });

  ctx.fillStyle = "rgba(0, 0, 0, 0.82)";
  ctx.beginPath();
  ctx.roundRect(layout.x, layout.y, layout.width, layout.height, 6);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(layout.x, layout.y, layout.width - layout.padX * 0.5, layout.height);
  ctx.clip();

  ctx.fillStyle = "#f3f4f6";
  ctx.fillText(cleanText, layout.x + layout.padX, layout.y + layout.height / 2);
  ctx.restore();

  return layout;
}

export function formatBroadcastCategoryLabel(
  category?: string
): { label: string; accent: string } | null {
  if (!category) return null;
  const trimmed = category.trim();
  if (!trimmed) return null;

  const accents = motionConfig.editorialTheme.tvChrome.categoryAccents;
  const normalized = trimmed.toLowerCase();

  if (normalized === "france") {
    return { label: "FRANCE", accent: accents.France };
  }
  if (normalized === "europe") {
    return { label: "EUROPE", accent: accents.Europe };
  }
  if (normalized === "international") {
    return { label: "INTERNATIONAL", accent: accents.International };
  }
  if (normalized === "economie" || normalized === "économie") {
    return { label: "ÉCONOMIE", accent: accents.Économie };
  }
  if (normalized === "à ne pas manquer" || normalized === "a ne pas manquer") {
    return { label: "À NE PAS MANQUER", accent: accents["À ne pas manquer"] };
  }
  if (normalized === "technologie") {
    return { label: "TECH", accent: accents.Europe };
  }
  if (normalized === "societe" || normalized === "société") {
    return { label: "SOCIÉTÉ", accent: accents.France };
  }

  return { label: trimmed.toUpperCase(), accent: accents.France };
}

type ChannelLogoEntry = {
  status: "loading" | "loaded" | "error";
  img: HTMLImageElement | null;
  listeners: Set<() => void>;
};

const channelLogoCache = new Map<string, ChannelLogoEntry>();

/**
 * Loads and caches an optional channel logo image (e.g. /brand-logo.png or a
 * configured URL/data-URI) without triggering per-frame reloads or errors.
 */
export function getCachedChannelLogo(
  url?: string,
  onLoad?: () => void
): HTMLImageElement | null {
  const cleanUrl = url?.trim();
  if (!cleanUrl || typeof window === "undefined" || typeof Image === "undefined") {
    return null;
  }

  const existing = channelLogoCache.get(cleanUrl);
  if (existing) {
    if (existing.status === "loaded" && existing.img && existing.img.naturalWidth > 0) {
      return existing.img;
    }
    if (existing.status === "loading" && onLoad) {
      existing.listeners.add(onLoad);
    }
    return null;
  }

  const entry: ChannelLogoEntry = {
    status: "loading",
    img: null,
    listeners: new Set(onLoad ? [onLoad] : []),
  };
  channelLogoCache.set(cleanUrl, entry);

  const loadWithCrossOrigin = (useCors: boolean) => {
    const img = new Image();
    if (useCors && !cleanUrl.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      if (img.naturalWidth > 0) {
        entry.status = "loaded";
        entry.img = img;
        entry.listeners.forEach((cb) => cb());
        entry.listeners.clear();
      } else {
        entry.status = "error";
        entry.listeners.clear();
      }
    };
    img.onerror = () => {
      if (useCors && !cleanUrl.startsWith("data:")) {
        loadWithCrossOrigin(false);
        return;
      }
      entry.status = "error";
      entry.listeners.clear();
    };
    img.src = cleanUrl;
  };

  loadWithCrossOrigin(true);
  return null;
}

export interface StoryProgressSegmentRect {
  storyNumber: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  state: "completed" | "active" | "upcoming";
  progress: number;
}

export interface StoryProgressIndicatorLayout {
  container: { x: number; y: number; width: number; height: number };
  segments: StoryProgressSegmentRect[];
  fontSize: number;
}

export function computeStoryProgressIndicatorLayout(params: {
  safeZone: SafeZoneRect;
  canvasWidth: number;
  isVertical: boolean;
  totalStories: number;
  activeStoryIndex: number;
  storyProgress?: number;
  leftOccupiedRightX?: number;
  rowY?: number;
  rowHeight?: number;
}): StoryProgressIndicatorLayout | null {
  const count = Math.min(8, Math.max(0, Math.floor(params.totalStories)));
  if (count < 2) return null;

  const {
    safeZone,
    canvasWidth,
    isVertical,
    activeStoryIndex,
    storyProgress = 0,
    leftOccupiedRightX,
    rowY,
    rowHeight,
  } = params;

  const baseFont = Math.max(10, Math.round(canvasWidth * (isVertical ? 0.0155 : 0.0105)));
  const pillH = Math.max(22, Math.round((rowHeight ?? baseFont * 2.1) * 0.84));
  const minGapFromLeftChrome = Math.round(baseFont * 0.8);
  const minLeftX =
    typeof leftOccupiedRightX === "number"
      ? leftOccupiedRightX + minGapFromLeftChrome
      : safeZone.left;

  const availableW = Math.floor(safeZone.right - minLeftX);
  if (availableW < count * 20) {
    return null;
  }

  const outerPadX = Math.max(4, Math.round(baseFont * 0.45));
  const outerPadY = Math.max(3, Math.round(pillH * 0.14));
  const segGap = Math.max(3, Math.round(baseFont * 0.3));
  const desiredSegW = Math.round(baseFont * (isVertical ? 2.5 : 2.7));
  const maxContainerW = Math.min(availableW, Math.round(safeZone.width * 0.46));
  const segW = Math.max(
    18,
    Math.min(
      desiredSegW,
      Math.floor((maxContainerW - outerPadX * 2 - segGap * (count - 1)) / count)
    )
  );
  const containerW = outerPadX * 2 + segW * count + segGap * (count - 1);
  const containerH = pillH;
  const containerX = Math.max(minLeftX, safeZone.right - containerW);
  const baseRowY = typeof rowY === "number" ? rowY : safeZone.top + Math.round(baseFont * 0.2);
  const containerY =
    typeof rowHeight === "number"
      ? Math.max(safeZone.top, baseRowY + (rowHeight - containerH) / 2)
      : Math.max(safeZone.top, baseRowY);

  const clampedActive = Math.max(0, Math.min(count - 1, Math.floor(activeStoryIndex)));
  const clampedProgress = Math.max(0, Math.min(1, storyProgress));
  const segH = Math.max(14, containerH - outerPadY * 2);
  const segY = containerY + outerPadY;

  const segments: StoryProgressSegmentRect[] = [];
  for (let i = 0; i < count; i++) {
    const state: StoryProgressSegmentRect["state"] =
      i < clampedActive ? "completed" : i === clampedActive ? "active" : "upcoming";
    segments.push({
      storyNumber: i + 1,
      label: String(i + 1).padStart(2, "0"),
      x: containerX + outerPadX + i * (segW + segGap),
      y: segY,
      width: segW,
      height: segH,
      state,
      progress: state === "completed" ? 1 : state === "active" ? clampedProgress : 0,
    });
  }

  return {
    container: {
      x: containerX,
      y: containerY,
      width: containerW,
      height: containerH,
    },
    segments,
    fontSize: Math.max(9, Math.min(baseFont, Math.round(segH * 0.56))),
  };
}

export function drawStoryProgressIndicator(
  ctx: CanvasRenderingContext2D,
  layout: StoryProgressIndicatorLayout
): void {
  const { container, segments, fontSize } = layout;
  const accentBlue = motionConfig.editorialTheme.accent.brightBlue;

  ctx.save();
  ctx.fillStyle = "rgba(10, 18, 36, 0.86)";
  ctx.beginPath();
  ctx.roundRect(container.x, container.y, container.width, container.height, 8);
  ctx.fill();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
  ctx.stroke();

  ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const seg of segments) {
    ctx.fillStyle =
      seg.state === "active"
        ? "rgba(56, 189, 248, 0.22)"
        : seg.state === "completed"
        ? "rgba(37, 99, 235, 0.55)"
        : "rgba(255, 255, 255, 0.08)";
    ctx.beginPath();
    ctx.roundRect(seg.x, seg.y, seg.width, seg.height, 4);
    ctx.fill();

    if (seg.progress > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(seg.x, seg.y, seg.width, seg.height, 4);
      ctx.clip();
      ctx.fillStyle =
        seg.state === "completed"
          ? "rgba(37, 99, 235, 0.85)"
          : "rgba(237, 28, 36, 0.78)";
      ctx.fillRect(seg.x, seg.y, seg.width * seg.progress, seg.height);
      ctx.restore();
    }

    if (seg.state === "active") {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = accentBlue;
      ctx.beginPath();
      ctx.roundRect(seg.x, seg.y, seg.width, seg.height, 4);
      ctx.stroke();
    }

    ctx.fillStyle =
      seg.state === "active"
        ? "#ffffff"
        : seg.state === "completed"
        ? "#e2e8f0"
        : "rgba(226, 232, 240, 0.58)";
    ctx.fillText(seg.label, seg.x + seg.width / 2, seg.y + seg.height / 2 + 0.5);
  }

  ctx.restore();
}

/**
 * Renders the custom channel logo + "LE JOUR EN CLAIR" broadcast badge and the
 * story header pill (e.g. `01 • FRANCE`) + optional source/date tag inside the
 * top-left 9:16 safe zone.
 * Returns the pixel height consumed at the top of `safeZone` so subsequent
 * badges stack cleanly without overlap.
 */
export function drawBroadcastTvChrome(
  ctx: CanvasRenderingContext2D,
  context: Pick<
    SceneRenderContext,
    | "safeZone"
    | "width"
    | "isVertical"
    | "category"
    | "storyNumber"
    | "sourceDate"
    | "showChannelLogo"
    | "channelLogoUrl"
    | "channelLogoImage"
    | "totalStories"
    | "activeStoryIndex"
    | "activeStoryProgress"
    | "progress"
  >
): number {
  const {
    safeZone,
    width,
    isVertical,
    category,
    storyNumber,
    sourceDate,
    showChannelLogo,
    channelLogoUrl,
    channelLogoImage,
    totalStories,
    activeStoryIndex,
    activeStoryProgress,
    progress,
  } = context;
  const catInfo = formatBroadcastCategoryLabel(category);
  const hasStoryNum = typeof storyNumber === "number" && Number.isFinite(storyNumber) && storyNumber > 0;
  const cleanDate = sourceDate?.trim();
  const branding = motionConfig.editorialTheme.channelBranding;
  const resolvedLogoUrl = channelLogoUrl?.trim() || branding.logoUrl;
  const logoImg =
    showChannelLogo === false
      ? null
      : channelLogoImage && channelLogoImage.naturalWidth > 0
      ? channelLogoImage
      : getCachedChannelLogo(resolvedLogoUrl);

  const fontSize = Math.max(13, Math.round(width * (isVertical ? 0.023 : 0.014)));
  const brandFontSize = Math.max(11, Math.round(width * (isVertical ? 0.0195 : 0.012)));
  const brandPillH = Math.round(brandFontSize * 1.9);
  const brandPadX = Math.round(brandFontSize * 0.78);
  const row1Y = safeZone.top + Math.round(brandFontSize * 0.2);

  let maxRowBottom = safeZone.top;

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  // Row 1 (Top-Left 9:16 Safe Zone): Optional local/configured Channel Logo + "LE JOUR EN CLAIR" broadcast badge
  let row1CursorX = safeZone.left;
  if (logoImg && logoImg.naturalWidth > 0 && logoImg.naturalHeight > 0) {
    const maxLogoW = safeZone.width * motionConfig.logoMaxWidthSafeAreaRatio;
    const rawLogoW = (logoImg.naturalWidth / logoImg.naturalHeight) * brandPillH;
    const logoW = Math.min(maxLogoW, rawLogoW);
    const logoH =
      rawLogoW > maxLogoW
        ? (logoImg.naturalHeight / logoImg.naturalWidth) * logoW
        : brandPillH;
    const logoY = row1Y + (brandPillH - logoH) / 2;

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 8;
    ctx.drawImage(logoImg, row1CursorX, logoY, logoW, logoH);
    ctx.restore();

    row1CursorX += logoW + Math.round(brandFontSize * 0.6);
  }

  let row1RightOccupiedX = row1CursorX;
  const broadcastTitle = branding.broadcastLabel;
  if (broadcastTitle) {
    ctx.font = `900 ${brandFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const accentW = Math.max(3, Math.round(brandFontSize * 0.28));
    const accentH = Math.round(brandPillH * 0.54);
    const accentGap = Math.round(brandFontSize * 0.52);
    const titleW = ctx.measureText(broadcastTitle).width;
    const maxRemainingW = Math.max(60, safeZone.right - row1CursorX);
    const badgeW = Math.min(maxRemainingW, brandPadX * 2 + accentW + accentGap + titleW);

    ctx.fillStyle = branding.badgeBg;
    ctx.beginPath();
    ctx.roundRect(row1CursorX, row1Y, badgeW, brandPillH, 6);
    ctx.fill();

    ctx.lineWidth = 1.25;
    ctx.strokeStyle = branding.badgeBorder;
    ctx.stroke();

    // Red broadcast bar
    ctx.fillStyle = branding.badgeAccent;
    ctx.beginPath();
    ctx.roundRect(
      row1CursorX + brandPadX,
      row1Y + (brandPillH - accentH) / 2,
      accentW,
      accentH,
      accentW / 2
    );
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(row1CursorX, row1Y, badgeW - brandPadX * 0.4, brandPillH);
    ctx.clip();
    ctx.fillStyle = branding.badgeText;
    ctx.fillText(
      broadcastTitle,
      row1CursorX + brandPadX + accentW + accentGap,
      row1Y + brandPillH / 2 + 0.5
    );
    ctx.restore();

    row1RightOccupiedX = row1CursorX + badgeW;
  }

  // Row 1 Right (inside Safe Zone): 5-story segmented broadcast progress indicator
  if (typeof totalStories === "number" && totalStories > 1) {
    const storyLayout = computeStoryProgressIndicatorLayout({
      safeZone,
      canvasWidth: width,
      isVertical,
      totalStories,
      activeStoryIndex:
        typeof activeStoryIndex === "number"
          ? activeStoryIndex
          : Math.max(0, (storyNumber ?? 1) - 1),
      storyProgress: activeStoryProgress ?? progress ?? 0,
      leftOccupiedRightX: row1RightOccupiedX,
      rowY: row1Y,
      rowHeight: brandPillH,
    });
    if (storyLayout) {
      drawStoryProgressIndicator(ctx, storyLayout);
    }
  }

  maxRowBottom = row1Y + brandPillH;

  if (!catInfo && !hasStoryNum && !cleanDate) {
    ctx.restore();
    return Math.max(0, maxRowBottom - safeZone.top + Math.round(fontSize * 0.4));
  }

  const tv = motionConfig.editorialTheme.tvChrome;
  const pillH = Math.round(fontSize * 1.9);
  const padX = Math.round(fontSize * 0.85);
  const baseY = maxRowBottom + Math.round(fontSize * 0.36);
  let cursorX = safeZone.left;
  maxRowBottom = baseY;

  if (catInfo || hasStoryNum) {
    const numPart = hasStoryNum ? String(storyNumber).padStart(2, "0") : "";
    const textPart =
      numPart && catInfo
        ? `${numPart} • ${catInfo.label}`
        : numPart
        ? `SUJET ${numPart}`
        : catInfo!.label;

    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const dotSize = Math.round(fontSize * 0.45);
    const dotGap = Math.round(fontSize * 0.55);
    const textW = ctx.measureText(textPart).width;
    const pillW = Math.min(safeZone.width * 0.82, padX * 2 + dotSize + dotGap + textW);

    ctx.fillStyle = tv.pillBg;
    ctx.beginPath();
    ctx.roundRect(cursorX, baseY, pillW, pillH, pillH / 2);
    ctx.fill();

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = tv.pillBorder;
    ctx.stroke();

    // Accent indicator dot
    ctx.fillStyle = catInfo?.accent || tv.storyNumberBg;
    ctx.beginPath();
    ctx.arc(cursorX + padX + dotSize / 2, baseY + pillH / 2, dotSize / 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(cursorX, baseY, pillW - padX * 0.5, pillH);
    ctx.clip();
    ctx.fillStyle = tv.pillText;
    ctx.fillText(textPart, cursorX + padX + dotSize + dotGap, baseY + pillH / 2 + 0.5);
    ctx.restore();

    cursorX += pillW + Math.round(fontSize * 0.6);
    maxRowBottom = Math.max(maxRowBottom, baseY + pillH);
  }

  if (cleanDate) {
    const dateFontSize = Math.max(11, Math.round(fontSize * 0.82));
    const datePadX = Math.round(dateFontSize * 0.75);
    const datePillH = Math.round(dateFontSize * 1.85);
    ctx.font = `600 ${dateFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const dateW = Math.min(safeZone.width * 0.65, ctx.measureText(cleanDate).width + datePadX * 2);

    const fitsSameRow = cursorX + dateW <= safeZone.right;
    const dateX = fitsSameRow ? cursorX : safeZone.left;
    const dateY = fitsSameRow
      ? baseY + (pillH - datePillH) / 2
      : maxRowBottom + Math.round(fontSize * 0.45);

    ctx.fillStyle = tv.sourceDateBg;
    ctx.beginPath();
    ctx.roundRect(dateX, dateY, dateW, datePillH, datePillH / 2);
    ctx.fill();

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(dateX, dateY, dateW - datePadX * 0.4, datePillH);
    ctx.clip();
    ctx.fillStyle = tv.sourceDateText;
    ctx.fillText(cleanDate, dateX + datePadX, dateY + datePillH / 2 + 0.5);
    ctx.restore();

    maxRowBottom = Math.max(maxRowBottom, dateY + datePillH);
  }

  ctx.restore();
  return Math.max(0, maxRowBottom - safeZone.top + Math.round(fontSize * 0.45));
}

/**
 * Mandatory editorial disclosure pill rendered inside the 9:16 safe zone
 * whenever a scene uses AI-assisted visual reconstruction.
 */
export function drawProvenanceDisclosureBadge(
  ctx: CanvasRenderingContext2D,
  provenance: SceneProvenance,
  safeZone: SafeZoneRect,
  canvasWidth: number,
  sourceLabel?: string,
  topOffsetPx = 0
): void {
  const isAi = provenance === "AI_RECONSTRUCTION";
  const label = isAi
    ? motionConfig.editorialTheme.disclosureBadge.text
    : sourceLabel?.trim();

  if (!label) return;

  const isVertical = canvasWidth <= 1200;
  const fontSize = Math.max(13, Math.round(canvasWidth * (isVertical ? 0.022 : 0.014)));
  const padX = fontSize * 0.85;
  const padY = fontSize * 0.45;

  ctx.save();
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const displayLabel = isAi ? `ⓘ ${label}` : label;
  const textWidth = ctx.measureText(displayLabel).width;
  const badgeW = Math.min(safeZone.width * 0.86, textWidth + padX * 2);
  const badgeH = fontSize + padY * 2;
  const badgeX = safeZone.left;
  const badgeY = safeZone.top + Math.max(Math.round(fontSize * 0.4), topOffsetPx);

  ctx.fillStyle = isAi
    ? motionConfig.editorialTheme.disclosureBadge.background
    : "rgba(15, 23, 42, 0.8)";
  ctx.beginPath();
  ctx.roundRect(badgeX, badgeY, badgeW, badgeH, badgeH / 2);
  ctx.fill();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = isAi
    ? motionConfig.editorialTheme.disclosureBadge.border
    : "rgba(148, 163, 184, 0.45)";
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(badgeX, badgeY, badgeW - padX * 0.5, badgeH);
  ctx.clip();

  ctx.fillStyle = isAi
    ? motionConfig.editorialTheme.disclosureBadge.foreground
    : "#e2e8f0";
  ctx.fillText(displayLabel, badgeX + padX, badgeY + badgeH / 2);
  ctx.restore();
}

/**
 * Full-frame kinetic typography stage ("kinetic-type" template) constrained to safeZone.
 */
export function drawKineticHeadlineStage(
  ctx: CanvasRenderingContext2D,
  spec: KineticTypeSceneSpec,
  context: SceneRenderContext
): void {
  const { width, height, safeZone, progress, isDramatic, cache, segmentId } = context;
  const theme = motionConfig.editorialTheme;

  const stops = isDramatic ? theme.backdrop.dramaticStops : theme.backdrop.neutralStops;
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, stops[0]);
  bg.addColorStop(0.5, stops[1]);
  bg.addColorStop(1, stops[2]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const fontSize = Math.round(
    safeZone.width * (context.isVertical ? 0.088 : 0.056)
  );
  const kickerSize = Math.round(fontSize * 0.34);

  ctx.save();
  ctx.font = `900 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

  const cachedLines = cache.get(
    segmentId,
    `kinetic-type:${spec.headline}:${width}x${height}`,
    () => wrapCanvasLines(ctx, spec.headline, safeZone.width * 0.94)
  );

  const highlightSet = new Set(
    (spec.highlightWords || []).map((w) => w.toLowerCase().trim())
  );

  const lineHeight = fontSize * 1.18;
  const blockHeight = cachedLines.length * lineHeight;
  const startY = safeZone.top + Math.max(0, (safeZone.height - blockHeight) * 0.44);
  const align = spec.alignment ?? "center";

  if (spec.kicker) {
    ctx.font = `800 ${kickerSize}px sans-serif`;
    ctx.fillStyle = spec.accentColor || theme.accent.brightBlue;
    ctx.textAlign = align === "left" ? "left" : "center";
    ctx.textBaseline = "bottom";
    const kx = align === "left" ? safeZone.left : safeZone.left + safeZone.width / 2;
    ctx.fillText(spec.kicker.toUpperCase(), kx, startY - kickerSize * 0.6);
  }

  ctx.font = `900 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = "middle";

  cachedLines.forEach((line, idx) => {
    const appearStart = (idx / Math.max(1, cachedLines.length)) * 0.45;
    const localProgress = Math.max(0, Math.min(1, (progress - appearStart) / 0.35));
    const eased = 1 - Math.pow(1 - localProgress, 3);

    const lineY = startY + idx * lineHeight + lineHeight / 2 + (1 - eased) * 24;
    const tokens = line.split(/\s+/u).filter(Boolean);
    const totalLineW = ctx.measureText(line).width;
    let cursorX =
      align === "left"
        ? safeZone.left
        : safeZone.left + (safeZone.width - totalLineW) / 2;
    const spaceW = ctx.measureText(" ").width;

    ctx.globalAlpha = eased;
    tokens.forEach((token, tIdx) => {
      const normalized = token.toLowerCase().replace(/[.,!?;:«»"()]/g, "");
      const isHighlighted = highlightSet.has(normalized);
      const tokenW = ctx.measureText(token).width;

      ctx.fillStyle = isHighlighted
        ? spec.accentColor || theme.accent.highlightYellow
        : theme.text.primary;
      ctx.textAlign = "left";
      ctx.fillText(token, cursorX, lineY);
      cursorX += tokenW + (tIdx < tokens.length - 1 ? spaceW : 0);
    });
  });

  ctx.restore();
}

// ============================================================================
// SHARED 10-FRAME (0.33s) BROADCAST SCENE & STORY TRANSITIONS
// ============================================================================

export interface SegmentTransitionInput {
  storyNumber?: number;
  manuscriptIndex?: number;
  category?: string;
  globalStart: number;
  globalEnd: number;
}

export interface SegmentTransitionState {
  active: boolean;
  progress: number;
  kind: "cut" | "story-wipe";
  fromStoryNumber?: number;
  toStoryNumber?: number;
  toCategory?: string;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

/**
 * Computes whether the current playback timestamp falls within the 10-frame
 * (0.33s) entry transition of `allSegments[segIdx]`, distinguishing between
 * same-story cuts ("cut") and multi-story transitions ("story-wipe").
 */
export function computeSegmentTransitionState(
  allSegments: SegmentTransitionInput[],
  segIdx: number,
  currentTime: number,
  transitionDurationSeconds: number = motionConfig.transitionDurationSeconds
): SegmentTransitionState {
  if (segIdx <= 0 || segIdx >= allSegments.length) {
    return { active: false, progress: 1, kind: "cut" };
  }

  const seg = allSegments[segIdx];
  const prev = allSegments[segIdx - 1];
  const duration = Math.max(0, transitionDurationSeconds);
  const segTime = currentTime - seg.globalStart;

  if (duration <= 0 || segTime < 0 || segTime >= duration) {
    return { active: false, progress: 1, kind: "cut" };
  }

  const hasExplicitStoryChange =
    typeof prev.storyNumber === "number" &&
    typeof seg.storyNumber === "number" &&
    prev.storyNumber !== seg.storyNumber;
  const hasManuscriptChange =
    typeof prev.manuscriptIndex === "number" &&
    typeof seg.manuscriptIndex === "number" &&
    prev.manuscriptIndex !== seg.manuscriptIndex;
  const isStoryChange = hasExplicitStoryChange || hasManuscriptChange;

  return {
    active: true,
    progress: clamp01(segTime / duration),
    kind: isStoryChange ? "story-wipe" : "cut",
    fromStoryNumber:
      typeof prev.storyNumber === "number"
        ? prev.storyNumber
        : typeof prev.manuscriptIndex === "number"
        ? prev.manuscriptIndex + 1
        : undefined,
    toStoryNumber:
      typeof seg.storyNumber === "number"
        ? seg.storyNumber
        : typeof seg.manuscriptIndex === "number"
        ? seg.manuscriptIndex + 1
        : undefined,
    toCategory: seg.category,
  };
}

/**
 * Composites a smooth 10-frame (0.33s) crossfade + subtle horizontal slide
 * between `outgoingCanvas` and the incoming frame already drawn on `ctx`.
 */
export function drawSameStoryCutComposite(
  ctx: CanvasRenderingContext2D,
  outgoingCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  progress: number
): void {
  const eased = easeOutCubic(progress);
  const outgoingAlpha = Math.max(0, 1 - eased);
  if (outgoingAlpha <= 0.005) return;

  const slideShift = Math.round(eased * width * 0.035);
  ctx.save();
  ctx.globalAlpha = outgoingAlpha;
  ctx.drawImage(outgoingCanvas, -slideShift, 0, width, height);
  ctx.restore();
}

export interface StoryWipeTransitionOptions {
  width: number;
  height: number;
  safeZone: SafeZoneRect;
  progress: number;
  fromStoryNumber?: number;
  toStoryNumber?: number;
  toCategory?: string;
  outgoingCanvas?: HTMLCanvasElement | null;
}

/**
 * Renders the 10-frame (0.33s) branded directional wipe + rolling story number
 * bump (`01` -> `05`) when transitioning to a new story.
 */
export function drawStoryWipeTransition(
  ctx: CanvasRenderingContext2D,
  options: StoryWipeTransitionOptions
): void {
  const {
    width,
    height,
    safeZone,
    progress,
    fromStoryNumber,
    toStoryNumber,
    toCategory,
    outgoingCanvas,
  } = options;

  const p = clamp01(progress);
  const skew = Math.round(width * 0.09);
  const catInfo = formatBroadcastCategoryLabel(toCategory);
  const accentColor = catInfo?.accent || motionConfig.editorialTheme.accent.alertRed;

  // Phase 1 [0..0.46]: Directional wipe sweeps left -> right over outgoing frame
  // Phase 2 [0.46..1.0]: Trailing edge sweeps off right, revealing incoming story
  let curtainLeft = 0;
  let curtainRight = 0;

  if (p < 0.46) {
    const enterT = easeOutCubic(p / 0.46);
    curtainLeft = -skew;
    curtainRight = enterT * (width + skew * 2);

    if (outgoingCanvas && enterT < 0.98) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(curtainRight, 0);
      ctx.lineTo(width + skew, 0);
      ctx.lineTo(width + skew, height);
      ctx.lineTo(curtainRight - skew, height);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(outgoingCanvas, 0, 0, width, height);
      ctx.restore();
    }
  } else {
    const exitT = easeInOutCubic((p - 0.46) / 0.54);
    curtainLeft = -skew + exitT * (width + skew * 2);
    curtainRight = width + skew * 2;
  }

  // Branded diagonal wipe ribbon
  if (curtainRight > curtainLeft) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(curtainLeft, 0);
    ctx.lineTo(curtainRight, 0);
    ctx.lineTo(curtainRight - skew, height);
    ctx.lineTo(curtainLeft - skew, height);
    ctx.closePath();

    const grad = ctx.createLinearGradient(curtainLeft, 0, curtainRight, height);
    grad.addColorStop(0, "#081329");
    grad.addColorStop(0.55, "#002664");
    grad.addColorStop(1, "#1e3a8a");
    ctx.fillStyle = grad;
    ctx.fill();

    // Cobalt trailing edge stripe
    const stripeW = Math.max(10, Math.round(width * 0.018));
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.moveTo(curtainRight - stripeW, 0);
    ctx.lineTo(curtainRight, 0);
    ctx.lineTo(curtainRight - skew, height);
    ctx.lineTo(curtainRight - skew - stripeW, height);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#ED1C24";
    ctx.beginPath();
    ctx.moveTo(curtainLeft, 0);
    ctx.lineTo(curtainLeft + stripeW, 0);
    ctx.lineTo(curtainLeft + stripeW - skew, height);
    ctx.lineTo(curtainLeft - skew, height);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Story Number Bump Card (e.g. 01 -> 02 ... 05)
  if (typeof toStoryNumber === "number" && toStoryNumber > 0) {
    let badgeAlpha = 1;
    if (p < 0.14) {
      badgeAlpha = clamp01(p / 0.14);
    } else if (p > 0.72) {
      badgeAlpha = clamp01((1 - p) / 0.28);
    }

    if (badgeAlpha > 0.02) {
      const isVertical = height >= width;
      const centerX = safeZone.left + safeZone.width / 2;
      const centerY = safeZone.top + safeZone.height * 0.44;
      const numSize = Math.round(isVertical ? width * 0.17 : width * 0.11);
      const cardW = Math.min(safeZone.width * 0.72, numSize * 2.9);
      const cardH = Math.round(numSize * 1.95);
      const bumpT = clamp01((p - 0.16) / 0.56);
      const popScale = 1 + Math.sin(bumpT * Math.PI) * 0.14;
      const rollEase = easeOutBack(bumpT);

      ctx.save();
      ctx.globalAlpha = badgeAlpha;
      ctx.translate(centerX, centerY);
      ctx.scale(popScale, popScale);

      // Broadcast shield container
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 24;
      ctx.fillStyle = "rgba(8, 19, 41, 0.94)";
      ctx.beginPath();
      ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, 18);
      ctx.fill();

      ctx.lineWidth = 3;
      ctx.strokeStyle = accentColor;
      ctx.stroke();

      // Clip interior for vertical number roll
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, 18);
      ctx.clip();

      const nextStr = String(toStoryNumber).padStart(2, "0");
      const prevStr =
        typeof fromStoryNumber === "number" && fromStoryNumber > 0
          ? String(fromStoryNumber).padStart(2, "0")
          : null;

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `900 ${numSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

      const numCenterY = catInfo ? -numSize * 0.14 : 0;
      const travelY = numSize * 1.15;

      if (prevStr && prevStr !== nextStr && bumpT < 0.7) {
        ctx.save();
        ctx.globalAlpha = badgeAlpha * clamp01(1 - bumpT * 1.6);
        ctx.fillStyle = "#94a3b8";
        ctx.fillText(prevStr, 0, numCenterY - rollEase * travelY);
        ctx.restore();
      }

      ctx.fillStyle = "#ffffff";
      ctx.fillText(nextStr, 0, numCenterY + (1 - rollEase) * travelY);

      if (catInfo) {
        const catSize = Math.max(14, Math.round(numSize * 0.2));
        ctx.font = `800 ${catSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = accentColor;
        ctx.fillText(catInfo.label, 0, cardH * 0.31);
      }

      ctx.restore();
      ctx.restore();
    }
  }
}
