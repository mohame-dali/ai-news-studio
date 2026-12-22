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
}

export function drawHighlighterSweepText(params: HighlighterSweepParams) {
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
  } = params;

  ctx.save();
  ctx.font = `bold ${fontSize}px ${fontFamily}`;
  ctx.textBaseline = "middle";

  const metrics = ctx.measureText(text);
  const textWidth = metrics.width;
  const textHeight = fontSize * 1.2;

  // Bezier ease-in-snap-settle curve for marker wipe
  const easeProgress = Math.max(0, Math.min(1, progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2));
  const sweepWidth = textWidth * easeProgress;

  // Draw highlighter bar behind text
  ctx.fillStyle = highlightColor;
  ctx.fillRect(x - 6, y - textHeight / 2 - 2, sweepWidth + 12, textHeight + 4);

  // Draw text over highlight
  ctx.fillStyle = textColor;
  ctx.fillText(text, x, y);

  ctx.restore();
}
