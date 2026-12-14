import {
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import type { DirectorPressCard } from "@/types";
import { wrapCanvasLines } from "../kineticTypography";
import {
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

function drawHighlightedTextLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  x: number,
  y: number,
  lineHeight: number,
  highlightTokens: Set<string>,
  markerAlpha: number,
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
      ctx.save();
      ctx.globalAlpha = markerAlpha;
      ctx.fillStyle = "#FACC15";
      const padX = Math.max(2, lineHeight * 0.08);
      const markerH = lineHeight * 0.84;
      const markerY = y - markerH * 0.04;
      ctx.beginPath();
      ctx.roundRect(
        cursorX - padX,
        markerY,
        tokenW + padX * 2,
        markerH,
        Math.max(3, lineHeight * 0.16)
      );
      ctx.fill();
      ctx.restore();
    }

    ctx.fillStyle = textColor;
    ctx.fillText(token, cursorX, y);
    cursorX += tokenW;
  }
}

/**
 * Draws a crisp documentary white press clipping card in the upper safe zone with
 * publisher badge, date stamp, non-duplicated headline/excerpt, and soft #FACC15
 * highlighter marks behind `pressCard.highlightWords`.
 */
export function drawPressClippingCard(
  ctx: CanvasRenderingContext2D,
  options: DrawPressClippingCardOptions
): PressClippingCardBounds {
  const {
    pressCard,
    safeZone,
    width,
    isVertical,
    progress,
    cleanCaption,
    stylePreset,
    topY,
    maxWidthRatio,
    compact = false,
  } = options;

  const styleTokens = getEditorialStyleTokens(stylePreset);
  const fontFamily = styleTokens.subtitle.fontFamily;
  const eased = 1 - Math.pow(1 - Math.max(0, Math.min(1, progress * 2.4)), 3);
  const entranceAlpha = Math.max(0.18, eased);
  const slideY = Math.round((1 - eased) * 14);

  const defaultTopOffset = Math.round(
    isVertical ? Math.max(108, safeZone.height * 0.145) : Math.max(76, safeZone.height * 0.15)
  );
  const cardTop = (topY ?? safeZone.top + defaultTopOffset) + slideY;
  const targetRatio = maxWidthRatio ?? (isVertical ? 0.94 : 0.72);
  const cardW = Math.min(safeZone.width, Math.round(safeZone.width * targetRatio));
  const cardX = Math.round(safeZone.left + (safeZone.width - cardW) / 2);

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

  ctx.globalAlpha = entranceAlpha;
  ctx.shadowColor = "rgba(2, 6, 23, 0.34)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;

  const radius = stylePreset === "e24-modern" ? 14 : 16;
  ctx.fillStyle = "#FAF8F5";
  ctx.beginPath();
  ctx.roundRect(cardX, cardTop, cardW, cardH, radius);
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(15, 23, 42, 0.16)";
  ctx.stroke();

  // Top crimson editorial rule
  ctx.fillStyle = "#D92B2B";
  ctx.beginPath();
  ctx.roundRect(cardX + padX, cardTop + 4, Math.min(84, innerW * 0.28), 4, 2);
  ctx.fill();

  // Header Row: Publisher Pill + Date Stamp
  const headerY = cardTop + padY;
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
  const markerAlpha = Math.min(0.68, Math.max(0.25, progress * 2.2));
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
        markerAlpha,
        "#0F172A"
      );
    });
    cursorY += headlineLines.length * headlineLineH;
  } else if (fallbackTags.length > 0) {
    ctx.font = `800 ${pubFontSize}px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let tagX = cardX + padX;
    for (const tag of fallbackTags) {
      const cleanTag = tag.trim();
      if (!cleanTag) continue;
      const tW = ctx.measureText(cleanTag).width + pubFontSize * 1.2;
      if (tagX + tW > cardX + cardW - padX) break;
      ctx.fillStyle = "#FACC15";
      ctx.beginPath();
      ctx.roundRect(tagX, cursorY, tW, tagsRowH * 0.85, 6);
      ctx.fill();
      ctx.fillStyle = "#0F172A";
      ctx.fillText(cleanTag, tagX + pubFontSize * 0.6, cursorY + tagsRowH * 0.43);
      tagX += tW + 8;
    }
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
        markerAlpha,
        "#334155"
      );
    });
  }

  ctx.restore();

  return {
    x: cardX,
    y: cardTop,
    width: cardW,
    height: cardH,
    bottom: cardTop + cardH,
  };
}
