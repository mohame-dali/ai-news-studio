import {
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import type { DirectorPressCard } from "@/types";
import { wrapCanvasLines } from "../kineticTypography";
import {
  getSocialSafeZoneGrid,
  isDuplicateOrPrefixOverlay,
  isOverlayOverlappingSpoken,
} from "../renderSpec";
import type { SafeZoneRect } from "../types";

export interface DrawPressClippingCardOptions {
  pressCard: DirectorPressCard;
  safeZone: SafeZoneRect;
  width: number;
  height: number;
  isVertical: boolean;
  progress: number;
  cleanCaption: string;
  stylePreset?: EditorialStylePresetId;
  topY?: number;
  maxWidthRatio?: number;
  compact?: boolean;
}

export interface PressClippingCardBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

/**
 * Deterministic left-to-right highlighter sweep across segment progress 0.15 -> 0.65.
 * Each matched highlight word sweeps sequentially across that 0.50 progress window.
 */
export function computeHighlighterSweepProgress(
  progress: number,
  tokenIndex = 0,
  totalTokens = 1
): number {
  const p = clamp01(progress);
  if (p < 0.15) return 0;
  const globalSweep = clamp01((p - 0.15) / 0.5);
  const count = Math.max(1, totalTokens);
  const idx = Math.max(0, Math.min(count - 1, tokenIndex));
  return clamp01(globalSweep * count - idx);
}

function normalizeHighlightToken(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,!?;:«»"'’`()[\]]/g, "")
    .trim();
}

function buildHighlightTokenSet(highlightWords: string[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const item of highlightWords || []) {
    const cleanItem = normalizeHighlightToken(item);
    if (!cleanItem) continue;
    set.add(cleanItem);
    for (const part of cleanItem.split(/\s+/)) {
      if (part.length >= 2) {
        set.add(part);
      }
    }
  }
  return set;
}

function countMatchedTokensInLines(
  lines: string[],
  highlightTokens: Set<string>
): number {
  if (highlightTokens.size === 0) return 0;
  let count = 0;
  for (const line of lines) {
    for (const token of line.split(/(\s+)/)) {
      if (!token || /^\s+$/.test(token)) continue;
      const norm = normalizeHighlightToken(token);
      if (norm && highlightTokens.has(norm)) {
        count += 1;
      }
    }
  }
  return count;
}

function drawHighlightedTextLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  x: number,
  y: number,
  lineHeight: number,
  highlightTokens: Set<string>,
  progress: number,
  entranceAlpha: number,
  tokenCursorRef: { index: number; total: number },
  textColor: string
): void {
  const tokens = line.split(/(\s+)/);
  let cursorX = x;

  for (const token of tokens) {
    if (!token) continue;
    const tokenW = ctx.measureText(token).width;
    if (/^\s+$/.test(token)) {
      cursorX += tokenW;
      continue;
    }

    const norm = normalizeHighlightToken(token);
    if (norm && highlightTokens.has(norm)) {
      const localSweep = computeHighlighterSweepProgress(
        progress,
        tokenCursorRef.index,
        tokenCursorRef.total
      );
      tokenCursorRef.index += 1;

      const padX = Math.max(2, lineHeight * 0.08);
      const markerH = lineHeight * 0.84;
      const markerY = y - markerH * 0.04;
      const fullW = tokenW + padX * 2;
      const radius = Math.max(3, lineHeight * 0.16);

      ctx.save();
      ctx.fillStyle = "#FACC15";
      if (localSweep > 0.005) {
        ctx.globalAlpha = 0.55 * entranceAlpha;
        const sweepW = Math.max(4, fullW * localSweep);
        ctx.beginPath();
        ctx.roundRect(cursorX - padX, markerY, sweepW, markerH, radius);
        ctx.fill();
      } else {
        // Subtle lead-in tip prior to the 0.15->0.65 sweep window
        ctx.globalAlpha = 0.2 * entranceAlpha;
        ctx.beginPath();
        ctx.roundRect(
          cursorX - padX,
          markerY + markerH * 0.72,
          Math.max(4, fullW * 0.08),
          Math.max(3, markerH * 0.24),
          radius
        );
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.fillStyle = textColor;
    ctx.fillText(token, cursorX, y);
    cursorX += tokenW;
  }
}

/**
 * Draws a crisp documentary white press clipping card in the primary visual stage with
 * publisher badge, date stamp, non-duplicated headline/excerpt, and left-to-right animated
 * yellow highlighter sweep (`rgba(250, 204, 21, 0.55)`) behind `pressCard.highlightWords`.
 */
export function drawPressClippingCard(
  ctx: CanvasRenderingContext2D,
  options: DrawPressClippingCardOptions
): PressClippingCardBounds {
  const {
    pressCard,
    safeZone,
    width,
    height,
    isVertical,
    progress,
    cleanCaption,
    stylePreset,
    topY,
    maxWidthRatio,
    compact = false,
  } = options;

  const grid = getSocialSafeZoneGrid(width, height, safeZone);
  const stage = grid.primaryStage;
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const fontFamily = styleTokens.subtitle.fontFamily;
  const clampedProgress = clamp01(progress);
  const eased = 1 - Math.pow(1 - Math.min(1, clampedProgress * 2.4), 3);
  const entranceAlpha = Math.max(0.18, eased);
  const slideY = Math.round((1 - eased) * 14);

  const cardTop = Math.max(stage.top, topY ?? stage.top + Math.round(stage.height * 0.015)) + slideY;
  const targetRatio = maxWidthRatio ?? (isVertical ? 0.94 : 0.72);
  const cardW = Math.min(stage.width, Math.round(stage.width * targetRatio));
  const cardX = Math.round(stage.left + (stage.width - cardW) / 2);

  const padX = Math.round(
    Math.max(16, Math.min(28, width * (isVertical ? 0.024 : 0.015)))
  );
  const padY = Math.round(padX * (compact ? 0.72 : 0.85));
  const innerW = Math.max(120, cardW - padX * 2);

  const pubFontSize = Math.max(
    11,
    Math.round(width * (isVertical ? 0.021 : 0.0125))
  );
  const headlineFontSize = Math.max(
    16,
    Math.round(width * (isVertical ? (compact ? 0.032 : 0.038) : compact ? 0.02 : 0.023))
  );
  const excerptFontSize = Math.max(13, Math.round(headlineFontSize * 0.76));

  const pubLabel = (pressCard.publisher || "PRESSE").trim().toUpperCase();
  const dateLabel = (pressCard.dateLabel || "").trim();

  const suppressHeadline =
    !pressCard.headline?.trim() ||
    isDuplicateOrPrefixOverlay(pressCard.headline, cleanCaption) ||
    isOverlayOverlappingSpoken(pressCard.headline, cleanCaption);

  const showExcerpt =
    Boolean(pressCard.excerpt?.trim()) &&
    !isOverlayOverlappingSpoken(pressCard.excerpt, cleanCaption);

  ctx.save();
  ctx.font = `800 ${headlineFontSize}px ${fontFamily}`;
  const headlineLines = suppressHeadline
    ? []
    : wrapCanvasLines(ctx, pressCard.headline.trim(), innerW).slice(0, compact ? 2 : 3);

  ctx.font = `500 ${excerptFontSize}px ${fontFamily}`;
  const excerptLines =
    showExcerpt && pressCard.excerpt
      ? wrapCanvasLines(ctx, pressCard.excerpt.trim(), innerW).slice(0, compact ? 2 : 3)
      : [];

  const headerH = Math.round(pubFontSize * 1.9);
  const headlineLineH = Math.round(headlineFontSize * 1.28);
  const excerptLineH = Math.round(excerptFontSize * 1.32);

  const fallbackTags =
    headlineLines.length === 0 ? (pressCard.highlightWords || []).slice(0, 4) : [];
  const tagsRowH = fallbackTags.length > 0 ? Math.round(pubFontSize * 2.1) : 0;

  const headlineBlockH = headlineLines.length * headlineLineH;
  const excerptBlockH =
    excerptLines.length > 0 ? excerptLines.length * excerptLineH + Math.round(padY * 0.45) : 0;

  const cardH = Math.round(
    padY * 2 +
      headerH +
      (headlineBlockH > 0 ? Math.round(padY * 0.6) + headlineBlockH : 0) +
      excerptBlockH +
      (tagsRowH > 0 ? Math.round(padY * 0.6) + tagsRowH : 0)
  );
  const clampedCardTop = Math.max(
    stage.top,
    Math.min(cardTop, Math.max(stage.top, stage.bottom - cardH - 12))
  );

  ctx.globalAlpha = entranceAlpha;
  ctx.shadowColor = "rgba(2, 6, 23, 0.34)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;

  const radius = stylePreset === "e24-modern" ? 14 : 16;
  ctx.fillStyle = "#FAF8F5";
  ctx.beginPath();
  ctx.roundRect(cardX, clampedCardTop, cardW, cardH, radius);
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
  ctx.stroke();

  // Top crimson editorial rule
  ctx.fillStyle = "#D92B2B";
  ctx.beginPath();
  ctx.roundRect(cardX + padX, clampedCardTop + 4, Math.min(84, innerW * 0.28), 4, 2);
  ctx.fill();

  // Header Row: Publisher Pill + Date Stamp
  const headerY = clampedCardTop + padY;
  ctx.font = `800 ${pubFontSize}px ${fontFamily}`;
  const pubTextW = ctx.measureText(pubLabel).width;
  const pubPadX = Math.round(pubFontSize * 0.72);
  const pubPillW = Math.min(innerW * 0.62, pubTextW + pubPadX * 2);

  ctx.fillStyle = "#0F172A";
  ctx.beginPath();
  ctx.roundRect(cardX + padX, headerY, pubPillW, headerH, 6);
  ctx.fill();

  ctx.fillStyle = "#FFFFFF";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(
    pubLabel,
    cardX + padX + pubPadX,
    headerY + headerH / 2 + 0.5,
    pubPillW - pubPadX * 2
  );

  if (dateLabel) {
    ctx.font = `700 ${pubFontSize}px ${fontFamily}`;
    const dateW = ctx.measureText(dateLabel).width;
    const datePillW = Math.min(innerW - pubPillW - 10, dateW + pubPadX * 1.8);
    if (datePillW > 36) {
      const dateX = cardX + cardW - padX - datePillW;
      ctx.fillStyle = "#E2E8F0";
      ctx.beginPath();
      ctx.roundRect(dateX, headerY, datePillW, headerH, 6);
      ctx.fill();

      ctx.fillStyle = "#334155";
      ctx.textAlign = "center";
      ctx.fillText(
        dateLabel,
        dateX + datePillW / 2,
        headerY + headerH / 2 + 0.5,
        datePillW - pubPadX
      );
    }
  }

  const highlightTokens = buildHighlightTokenSet(pressCard.highlightWords);
  const totalHighlightTokens =
    countMatchedTokensInLines(headlineLines, highlightTokens) +
    countMatchedTokensInLines(excerptLines, highlightTokens);
  const tokenCursorRef = {
    index: 0,
    total: Math.max(1, totalHighlightTokens),
  };

  let cursorY = headerY + headerH + Math.round(padY * 0.6);

  if (headlineLines.length > 0) {
    ctx.font = `800 ${headlineFontSize}px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    headlineLines.forEach((line, idx) => {
      drawHighlightedTextLine(
        ctx,
        line,
        cardX + padX,
        cursorY + idx * headlineLineH,
        headlineFontSize,
        highlightTokens,
        clampedProgress,
        entranceAlpha,
        tokenCursorRef,
        "#0F172A"
      );
    });
    cursorY += headlineLines.length * headlineLineH;
  } else if (fallbackTags.length > 0) {
    ctx.font = `800 ${pubFontSize}px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let tagX = cardX + padX;
    fallbackTags.forEach((tag, tagIdx) => {
      const cleanTag = tag.trim();
      if (!cleanTag) return;
      const tW = ctx.measureText(cleanTag).width + pubFontSize * 1.2;
      if (tagX + tW > cardX + cardW - padX) return;
      const localSweep = computeHighlighterSweepProgress(
        clampedProgress,
        tagIdx,
        fallbackTags.length
      );
      ctx.save();
      ctx.fillStyle = "#FACC15";
      if (localSweep > 0.005) {
        ctx.globalAlpha = 0.55 * entranceAlpha;
        ctx.beginPath();
        ctx.roundRect(tagX, cursorY, Math.max(6, tW * localSweep), tagsRowH * 0.85, 6);
        ctx.fill();
      } else {
        ctx.globalAlpha = 0.2 * entranceAlpha;
        ctx.beginPath();
        ctx.roundRect(tagX, cursorY + tagsRowH * 0.65, Math.max(6, tW * 0.1), 4, 2);
        ctx.fill();
      }
      ctx.restore();
      ctx.fillStyle = "#0F172A";
      ctx.fillText(cleanTag, tagX + pubFontSize * 0.6, cursorY + tagsRowH * 0.43);
      tagX += tW + 8;
    });
    cursorY += tagsRowH;
  }

  if (excerptLines.length > 0) {
    cursorY += Math.round(padY * 0.45);
    ctx.font = `500 ${excerptFontSize}px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    excerptLines.forEach((line, idx) => {
      drawHighlightedTextLine(
        ctx,
        line,
        cardX + padX,
        cursorY + idx * excerptLineH,
        excerptFontSize,
        highlightTokens,
        clampedProgress,
        entranceAlpha,
        tokenCursorRef,
        "#334155"
      );
    });
  }

  ctx.restore();

  return {
    x: cardX,
    y: clampedCardTop,
    width: cardW,
    height: cardH,
    bottom: clampedCardTop + cardH,
  };
}
