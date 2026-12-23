/**
 * AI News Studio — Vox Highlighter Sweep Animation
 */

export interface HighlighterSweepParams {
  ctx: CanvasRenderingContext2D;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  fontFamily: string;
  progress: number; // 0 to 1
  highlightColor: string;
  textColor: string;
  maxChars?: number;
  maxWidth?: number;
  fontWeight?: string | number;
}

export function drawHighlighterSweepText(params: HighlighterSweepParams): number {
  const {
    ctx,
    text,
    x,
    y,
    fontSize,
    fontFamily,
    progress,
    highlightColor,
    textColor,
    maxWidth,
    fontWeight = "bold",
  } = params;

  if (!text) return 0;

  ctx.save();
  ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const rawWidth = ctx.measureText(text).width;
  const textWidth =
    typeof maxWidth === "number" && maxWidth > 0 ? Math.min(rawWidth, maxWidth) : rawWidth;
  const textHeight = fontSize * 1.18;

  // Deterministic ease-in-snap-settle curve for marker wipe
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const easeProgress =
    clamped < 0.5
      ? 2 * clamped * clamped
      : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
  const padX = Math.max(3, Math.round(fontSize * 0.22));
  const sweepWidth = textWidth * easeProgress;

  // Draw highlighter bar behind text only once sweep starts
  if (sweepWidth > 0.5) {
    ctx.fillStyle = highlightColor;
    ctx.fillRect(x - padX, y - textHeight / 2, sweepWidth + padX * 2, textHeight);
  }

  // Draw text over highlight
  ctx.fillStyle = textColor;
  if (typeof maxWidth === "number" && maxWidth > 0) {
    ctx.fillText(text, x, y, maxWidth);
  } else {
    ctx.fillText(text, x, y);
  }

  ctx.restore();
  return textWidth;
}
