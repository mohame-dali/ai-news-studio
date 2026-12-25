/**
 * AI News Studio — Vox Documentary Lower-Third & Source Attribution Overlay
 *
 * Deterministic canvas renderer for French speaker identification, expert roles,
 * and source attribution bars across both 9:16 and 16:9 safe zones.
 * Strictly deterministic so preview and FFmpeg export frames stay identical.
 */

import { getSocialSafeZoneGrid } from "../renderSpec";
import type { SafeZoneRect } from "../types";
import { resolveVoxGraphicProgress } from "./voxTokens";

export interface VoxLowerThirdProps {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Primary name or source label (e.g., "Claire Martin", "Rapport INSEE 2026"). */
  title: string;
  /** Secondary role, institution, or French context line. */
  subtitle?: string;
  /** Small French category kicker (defaults to "INTERVENANT"). */
  kicker?: string;
  /** Normalized progress [0..1] when segmentTime/segmentDuration are omitted. */
  progress: number;
  presetId: string;
  safeZone?: SafeZoneRect;
  segmentTime?: number;
  segmentDuration?: number;
}

export interface VoxLowerThirdBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  visible: boolean;
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}

function clampSingleLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || maxWidth <= 0) return "";
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out}…`;
}

// Live wiring: renderFrameAtTime.ts calls this for full-frame Vox "quote"
// scenes (speaker + sourceLabel identification, anchored above the
// subtitle zone). Broadcast-split does not use it: its lower viewport
// already carries the speaker/source via the document card and the
// attribution pill, with no free band above the subtitles.
export function drawVoxLowerThird(props: VoxLowerThirdProps): VoxLowerThirdBounds {
  const { ctx, width, height, presetId } = props;
  const cleanTitle = (props.title || "").trim();
  if (!cleanTitle) {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, visible: false };
  }

  const isClassic = presetId === "vox_classic";
  const grid = getSocialSafeZoneGrid(width, height);
  const effectiveProgress =
    typeof props.segmentTime === "number" && typeof props.segmentDuration === "number"
      ? resolveVoxGraphicProgress(props.segmentTime, props.segmentDuration, presetId)
      : Math.max(0, Math.min(1, props.progress));

  // Brief entrance slide (0..0.18), steady hold, clean exit (0.88..1.0)
  const enterT = easeOutCubic(effectiveProgress / 0.18);
  const exitT = effectiveProgress > 0.88 ? easeOutCubic((1 - effectiveProgress) / 0.12) : 1;
  const visibility = Math.max(0, Math.min(1, Math.min(enterT, exitT)));

  const isVertical = height > width;
  const zoneLeft = props.safeZone?.left ?? grid.primaryStage.left;
  const zoneRight = props.safeZone?.right ?? grid.primaryStage.right;
  const availableW = Math.max(200, zoneRight - zoneLeft);
  const barMaxW = isVertical ? availableW * 0.92 : Math.min(availableW * 0.56, 860);
  const barH = Math.round(isVertical ? height * 0.068 : height * 0.095);
  const bottomLimit = Math.min(
    props.safeZone?.bottom ?? grid.subtitleZone.top,
    grid.subtitleZone.top
  );
  const anchorGap = Math.round(height * 0.018);
  const barTop = Math.max(grid.primaryStage.top, bottomLimit - anchorGap - barH);
  const barLeft = zoneLeft;
  const accentW = Math.max(6, Math.round(barH * 0.085));
  const padX = Math.round(barH * 0.22);

  const kickerText = (props.kicker || "INTERVENANT").toUpperCase();
  const kickerFontPx = Math.max(12, Math.round(barH * 0.18));
  const titleFontPx = Math.max(18, Math.round(barH * 0.31));
  const subFontPx = Math.max(13, Math.round(barH * 0.21));
  const titleFontFamily = isClassic
    ? 'Georgia, Cambria, "Times New Roman", serif'
    : 'Inter, system-ui, -apple-system, sans-serif';

  ctx.save();
  ctx.font = `700 ${titleFontPx}px ${titleFontFamily}`;
  const fittedTitle = clampSingleLine(ctx, cleanTitle, barMaxW - accentW - padX * 2);
  const measuredTitleW = ctx.measureText(fittedTitle).width;

  const cleanSub = (props.subtitle || "").trim();
  ctx.font = `500 ${subFontPx}px Inter, system-ui, -apple-system, sans-serif`;
  const fittedSub = cleanSub
    ? clampSingleLine(ctx, cleanSub, barMaxW - accentW - padX * 2)
    : "";
  const measuredSubW = fittedSub ? ctx.measureText(fittedSub).width : 0;

  ctx.font = `800 ${kickerFontPx}px Inter, system-ui, -apple-system, sans-serif`;
  const measuredKickerW = ctx.measureText(kickerText).width;

  const contentW = Math.max(measuredTitleW, measuredSubW, measuredKickerW);
  const barW = Math.min(barMaxW, Math.max(220, Math.round(contentW + accentW + padX * 2 + 8)));

  const slideOffset = Math.round((1 - enterT) * -28);
  const bg = isClassic ? "#F4F1EA" : "#0F172A";
  const border = isClassic ? "#1A2238" : "rgba(250, 204, 21, 0.55)";
  const accent = isClassic ? "#1A2238" : "#FACC15";
  const kickerColor = isClassic ? "#B45309" : "#FACC15";
  const primaryText = isClassic ? "#1A2238" : "#F8FAFC";
  const secondaryText = isClassic ? "#4B5563" : "#CBD5E1";

  ctx.globalAlpha = visibility;
  ctx.translate(slideOffset, 0);

  // Flat editorial card with 1px structural border
  ctx.fillStyle = bg;
  ctx.fillRect(barLeft, barTop, barW, barH);
  ctx.strokeStyle = border;
  ctx.lineWidth = isClassic ? 2 : 1.5;
  ctx.strokeRect(barLeft, barTop, barW, barH);

  // Leading vertical accent bar
  ctx.fillStyle = accent;
  ctx.fillRect(barLeft, barTop, accentW, barH);

  const textX = barLeft + accentW + padX;
  const line1Y = barTop + Math.round(barH * 0.14);
  const line2Y = line1Y + kickerFontPx + Math.round(barH * 0.05);
  const line3Y = line2Y + titleFontPx + Math.round(barH * 0.05);

  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  ctx.font = `800 ${kickerFontPx}px Inter, system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = kickerColor;
  ctx.fillText(kickerText, textX, line1Y);

  ctx.font = `700 ${titleFontPx}px ${titleFontFamily}`;
  ctx.fillStyle = primaryText;
  ctx.fillText(fittedTitle, textX, line2Y);

  if (fittedSub) {
    ctx.font = `500 ${subFontPx}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = secondaryText;
    ctx.fillText(fittedSub, textX, line3Y);
  }

  ctx.restore();

  return {
    left: barLeft,
    top: barTop,
    right: barLeft + barW,
    bottom: barTop + barH,
    width: barW,
    height: barH,
    visible: visibility > 0.01,
  };
}
