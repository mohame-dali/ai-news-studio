import {
  motionConfig,
  type MotionPreset,
  type SafeZoneRect,
} from "@/config/motionConfig";
import {
  fitTextBoxToSafeArea,
  getWordHighlightState,
  getWordTimings,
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
): void {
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
  if (!trimmed) return;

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

/**
 * Renders the modern TV-broadcast header pill (e.g. `01 • FRANCE`) and optional
 * source/date attribution tag inside the 9:16 safe zone.
 * Returns the pixel height consumed at the top of `safeZone` so subsequent
 * badges stack cleanly without overlap.
 */
export function drawBroadcastTvChrome(
  ctx: CanvasRenderingContext2D,
  context: Pick<
    SceneRenderContext,
    "safeZone" | "width" | "isVertical" | "category" | "storyNumber" | "sourceDate"
  >
): number {
  const { safeZone, width, isVertical, category, storyNumber, sourceDate } = context;
  const catInfo = formatBroadcastCategoryLabel(category);
  const hasStoryNum = typeof storyNumber === "number" && Number.isFinite(storyNumber) && storyNumber > 0;
  const cleanDate = sourceDate?.trim();

  if (!catInfo && !hasStoryNum && !cleanDate) {
    return 0;
  }

  const tv = motionConfig.editorialTheme.tvChrome;
  const fontSize = Math.max(13, Math.round(width * (isVertical ? 0.024 : 0.0145)));
  const pillH = Math.round(fontSize * 1.95);
  const padX = Math.round(fontSize * 0.85);
  const baseY = safeZone.top + Math.round(fontSize * 0.35);
  let cursorX = safeZone.left;
  let maxRowBottom = baseY;

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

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
