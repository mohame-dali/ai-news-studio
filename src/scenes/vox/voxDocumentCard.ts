/**
 * AI News Studio — Vox Document Excerpt & Pull Quote Card Renderer
 */

import { drawHighlighterSweepText } from "./highlighterSweep";

export interface VoxDocumentCardProps {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  headline: string;
  excerpt: string;
  publisher?: string;
  date?: string;
  highlightSpan?: string;
  progress: number;
  presetId: string;
}

export function drawVoxDocumentCard(props: VoxDocumentCardProps) {
  const {
    ctx,
    width,
    height,
    headline,
    excerpt,
    publisher = "Source officielle",
    date,
    highlightSpan,
    progress,
    presetId,
  } = props;

  const isClassic = presetId === "vox_classic";
  ctx.save();

  const cardW = Math.min(width * 0.82, 850);
  const cardH = Math.min(height * 0.55, 480);
  const cardX = (width - cardW) / 2;
  const cardY = (height - cardH) / 2;

  // Drop shadow
  ctx.shadowColor = isClassic ? "rgba(26, 34, 56, 0.3)" : "rgba(0, 0, 0, 0.6)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 8;

  // Card background
  ctx.fillStyle = isClassic ? "#FDFBF7" : "#1E293B";
  ctx.strokeStyle = isClassic ? "#1A2238" : "#FACC15";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 12);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent"; // reset shadow

  // Masthead header
  ctx.fillStyle = isClassic ? "#1A2238" : "#FACC15";
  ctx.font = `bold 18px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
  ctx.fillText(`DOCUMENT OFFICIEL · ${publisher.toUpperCase()}${date ? ` · ${date}` : ""}`, cardX + 36, cardY + 48);

  // Divider line
  ctx.strokeStyle = isClassic ? "rgba(26, 34, 56, 0.2)" : "rgba(250, 204, 21, 0.3)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cardX + 36, cardY + 74);
  ctx.lineTo(cardX + cardW - 36, cardY + 74);
  ctx.stroke();

  // Headline
  ctx.fillStyle = isClassic ? "#1A2238" : "#F8FAFC";
  ctx.font = `bold 28px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
  ctx.fillText(headline.slice(0, 75), cardX + 36, cardY + 124);

  // Excerpt / body text with optional highlighter sweep on highlightSpan
  ctx.font = `20px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
  ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";

  const textY = cardY + 185;
  if (highlightSpan && excerpt.includes(highlightSpan)) {
    const parts = excerpt.split(highlightSpan);
    ctx.fillText(parts[0], cardX + 36, textY);
    const part0Width = ctx.measureText(parts[0]).width;
    
    drawHighlighterSweepText({
      ctx,
      text: highlightSpan,
      x: cardX + 36 + part0Width + ctx.measureText(" ").width,
      y: textY,
      fontSize: 20,
      fontFamily: isClassic ? 'Georgia' : 'Inter',
      progress,
      highlightColor: isClassic ? "#FDE047" : "#FACC15",
      textColor: isClassic ? "#1A2238" : "#0F172A",
    });
  } else {
    ctx.fillText(excerpt.slice(0, 160), cardX + 36, textY);
  }

  ctx.restore();
}
