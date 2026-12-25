/**
 * AI News Studio — Vox Document Excerpt & Pull Quote Card Renderer
 */

import { wrapCanvasLines } from "../kineticTypography";
import { getSocialSafeZoneGrid } from "../renderSpec";
import { fitAttributionTextToWidth } from "../templates/framedMediaOverlay";
import type { SafeZoneRect } from "../types";
import { drawHighlighterSweepText } from "./highlighterSweep";
import { drawHalftoneAccentBanner } from "./voxTextures";
import { resolveVoxGraphicProgress } from "./voxTokens";
import {
  VOX_CLASSIC_STEPPED_FPS,
  highlightSweepWindowProgress,
} from "./voxTiming";

export interface VoxDocumentCardProps {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  headline: string;
  excerpt: string;
  publisher?: string;
  date?: string;
  highlightSpan?: string;
  /** Optional Pass 1 exactExcerpt; when provided, highlightSpan is rejected if absent from it. */
  exactExcerpt?: string;
  progress: number;
  presetId: string;
  /** Optional safe zone rect so cards never overlap top chrome or caption bands. */
  safeZone?: SafeZoneRect;
  /** Optional segment timing so vox_classic quantizes overlays at 12 fps while vox_modern stays continuous. */
  segmentTime?: number;
  segmentDuration?: number;
  /** When true, clamps card inside the full provided safeZone rect (e.g. broadcast-split viewport). */
  fitInsideSafeZone?: boolean;
}

/**
 * Verifies a highlightSpan is strictly grounded as a substring in both the displayed
 * excerpt AND (when supplied) the Pass 1 exactExcerpt.
 */
export function isHighlightSpanGrounded(
  highlightSpan: string | undefined,
  excerpt: string,
  exactExcerpt?: string
): boolean {
  const span = (highlightSpan || "").trim();
  if (!span) return false;
  if (!excerpt || !excerpt.includes(span)) return false;
  if (typeof exactExcerpt === "string") {
    const trimmedExact = exactExcerpt.trim();
    if (!trimmedExact || !trimmedExact.includes(span)) {
      return false;
    }
  }
  return true;
}

/**
 * Truncates text cleanly on a word/clause boundary without slicing mid-word.
 */
function truncateAtWordBoundary(text: string, maxChars: number): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, Math.max(8, maxChars));
  const lastClause = Math.max(slice.lastIndexOf(","), slice.lastIndexOf(";"), slice.lastIndexOf(":"));
  const lastSpace = slice.lastIndexOf(" ");
  const cutAt =
    lastClause >= Math.floor(maxChars * 0.55)
      ? lastClause
      : lastSpace >= Math.floor(maxChars * 0.45)
        ? lastSpace
        : maxChars;
  return `${slice.slice(0, cutAt).replace(/[\s,;:·\-–—]+$/, "")}…`;
}

export function drawVoxDocumentCard(props: VoxDocumentCardProps): {
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
  highlightApplied: boolean;
} {
  const {
    ctx,
    width,
    height,
    headline,
    excerpt,
    publisher = "Source officielle",
    date,
    highlightSpan,
    exactExcerpt,
    progress,
    presetId,
    safeZone,
    segmentTime,
    segmentDuration,
    fitInsideSafeZone = false,
  } = props;

  const isClassic = presetId === "vox_classic";
  const fontFamily = isClassic
    ? 'Georgia, Cambria, "Times New Roman", serif'
    : 'Inter, system-ui, -apple-system, sans-serif';

  // Quantize graphic overlay strictly at VOX_CLASSIC_STEPPED_FPS for vox_classic; keep vox_modern continuous
  const graphicProgress =
    typeof segmentTime === "number" && typeof segmentDuration === "number"
      ? resolveVoxGraphicProgress(segmentTime, segmentDuration, presetId)
      : isClassic
        ? Math.floor(Math.max(0, Math.min(1, progress)) * VOX_CLASSIC_STEPPED_FPS) /
          VOX_CLASSIC_STEPPED_FPS
        : Math.max(0, Math.min(1, progress));

  // Position strictly inside safe stage so captions and top chrome never overlap in 9:16 or 16:9
  const stage = fitInsideSafeZone && safeZone
    ? safeZone
    : getSocialSafeZoneGrid(width, height, safeZone).primaryStage;

  const isCompact = stage.height < 420 || stage.width < 520;
  const maxCardW = Math.min(stage.width * 0.94, isCompact ? stage.width * 0.96 : 920);
  const maxCardH = Math.min(stage.height * 0.9, isCompact ? stage.height * 0.92 : 560);
  // Minimum floors are clamped to the stage itself: on a stage smaller
  // than 180x140 the old Math.max floors overflowed the stage. Normal
  // stages (wider/taller than the floors) are unaffected.
  const cardW = Math.max(Math.min(180, stage.width), Math.min(maxCardW, stage.width));
  const cardH = Math.max(Math.min(140, stage.height), Math.min(maxCardH, stage.height));
  const cardX = stage.left + (stage.width - cardW) / 2;
  const cardY = stage.top + (stage.height - cardH) / 2;

  const padX = Math.max(18, Math.round(cardW * 0.05));
  const innerW = Math.max(100, cardW - padX * 2);
  const radius = isClassic ? 10 : 8;
  const bannerH = Math.max(8, Math.min(16, Math.round(cardH * 0.032)));

  // Deterministic subtle card slide-in on first 0.25 of graphicProgress
  const enterT = Math.max(0, Math.min(1, graphicProgress / 0.25));
  const easeEnter = 1 - Math.pow(1 - enterT, 3);
  const slideOffsetY = (1 - easeEnter) * (isCompact ? 12 : 22);

  ctx.save();
  ctx.translate(0, slideOffsetY);

  // Drop shadow
  ctx.shadowColor = isClassic ? "rgba(26, 34, 56, 0.28)" : "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = isCompact ? 16 : 26;
  ctx.shadowOffsetX = isClassic ? 4 : 0;
  ctx.shadowOffsetY = isCompact ? 5 : 10;

  // Card background surface (non-flat layered surface for vox_modern)
  if (isClassic) {
    ctx.fillStyle = "#FDFBF7";
  } else {
    const cardGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    cardGrad.addColorStop(0, "#1E293B");
    cardGrad.addColorStop(1, "#162033");
    ctx.fillStyle = cardGrad;
  }
  ctx.strokeStyle = isClassic ? "#1A2238" : "#FACC15";
  ctx.lineWidth = isClassic ? 3 : 2.5;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, radius);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";

  // Clip interior to rounded card
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, radius);
  ctx.clip();

  // Signature Vox halftone accent strip across top edge
  drawHalftoneAccentBanner(
    ctx,
    cardX,
    cardY,
    cardW,
    bannerH,
    isClassic ? "#FDE047" : "#FACC15"
  );

  // Masthead header
  const metaFontSize = Math.max(11, Math.min(18, Math.round(cardW * 0.021)));
  ctx.fillStyle = isClassic ? "#1A2238" : "#FACC15";
  ctx.font = `800 ${metaFontSize}px ${fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const mastheadRaw = `DOCUMENT · ${publisher.toUpperCase()}${date ? ` · ${date}` : ""}`;
  const mastheadY = cardY + bannerH + Math.max(12, Math.round(cardH * 0.045));
  ctx.fillText(
    fitAttributionTextToWidth(ctx, mastheadRaw, innerW),
    cardX + padX,
    mastheadY,
    innerW
  );

  // Divider line
  const dividerY = mastheadY + metaFontSize + Math.max(8, Math.round(cardH * 0.025));
  ctx.strokeStyle = isClassic ? "rgba(26, 34, 56, 0.22)" : "rgba(250, 204, 21, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cardX + padX, dividerY);
  ctx.lineTo(cardX + cardW - padX, dividerY);
  ctx.stroke();

  // Headline (wrapped strictly inside innerW, never mid-word sliced)
  const headlineFontSize = Math.max(
    16,
    Math.min(isCompact ? 26 : 34, Math.round(cardW * 0.038))
  );
  const headlineLineH = Math.round(headlineFontSize * 1.24);
  ctx.fillStyle = isClassic ? "#1A2238" : "#F8FAFC";
  ctx.font = `800 ${headlineFontSize}px ${fontFamily}`;
  const safeHeadline = truncateAtWordBoundary(headline || "Repère documentaire", 120);
  const maxHeadlineLines = isCompact ? 2 : 3;
  const headlineLines = wrapCanvasLines(ctx, safeHeadline, innerW).slice(0, maxHeadlineLines);

  let cursorY = dividerY + Math.max(10, Math.round(cardH * 0.035));
  for (const line of headlineLines) {
    if (cursorY + headlineFontSize > cardY + cardH - 18) break;
    ctx.fillText(line, cardX + padX, cursorY, innerW);
    cursorY += headlineLineH;
  }

  // Excerpt / body text with strictly grounded highlightSpan sweep
  const excerptClean = (excerpt || "").replace(/\s+/g, " ").trim();
  const excerptFontSize = Math.max(
    13,
    Math.min(isCompact ? 18 : 22, Math.round(cardW * 0.025))
  );
  const excerptLineH = Math.round(excerptFontSize * 1.42);
  ctx.font = `500 ${excerptFontSize}px ${fontFamily}`;
  const bottomLimit = cardY + cardH - Math.max(16, Math.round(cardH * 0.06));
  cursorY += Math.max(8, Math.round(cardH * 0.03));

  const grounded = isHighlightSpanGrounded(highlightSpan, excerptClean, exactExcerpt);
  // Balayage de surlignage Vox : 0,3 s (VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS),
  // converti en unités de progression via la durée du segment ; sans durée
  // connue, highlightSweepWindowProgress conserve la fenêtre historique de 0,5.
  const sweepProgress = Math.max(
    0,
    Math.min(1, (graphicProgress - 0.15) / highlightSweepWindowProgress(segmentDuration)),
  );
  let highlightApplied = false;

  if (excerptClean && cursorY + excerptFontSize <= bottomLimit) {
    if (grounded && highlightSpan) {
      const cleanSpan = highlightSpan.trim();
      const idx = excerptClean.indexOf(cleanSpan);
      const before = excerptClean.slice(0, idx);
      const after = excerptClean.slice(idx + cleanSpan.length);
      const displayLines = wrapCanvasLines(ctx, excerptClean, innerW);

      for (const line of displayLines) {
        if (cursorY + excerptFontSize > bottomLimit) break;
        const spanInLine = line.indexOf(cleanSpan);
        if (spanInLine >= 0) {
          const lineBefore = line.slice(0, spanInLine);
          const lineAfter = line.slice(spanInLine + cleanSpan.length);
          let curX = cardX + padX;
          ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
          if (lineBefore) {
            ctx.fillText(lineBefore, curX, cursorY);
            curX += ctx.measureText(lineBefore).width;
          }
          curX += drawHighlighterSweepText({
            ctx,
            text: cleanSpan,
            x: curX,
            y: cursorY + excerptFontSize * 0.5,
            fontSize: excerptFontSize,
            fontFamily,
            fontWeight: 700,
            progress: sweepProgress,
            highlightColor: isClassic ? "#FDE047" : "#FACC15",
            textColor: isClassic ? "#1A2238" : "#0F172A",
            maxWidth: Math.max(20, cardX + cardW - padX - curX),
          });
          if (lineAfter) {
            ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
            ctx.fillText(lineAfter, curX, cursorY, Math.max(10, cardX + cardW - padX - curX));
          }
          highlightApplied = true;
        } else {
          // Check if this line overlaps a multi-line span substring
          const overlapStart = Math.max(0, excerptClean.indexOf(line));
          const overlapEnd = overlapStart + line.length;
          const spanEnd = idx + cleanSpan.length;
          const intersects =
            before.length < overlapEnd && spanEnd > overlapStart && idx >= 0 && after !== undefined;
          if (intersects && !highlightApplied) {
            const localStart = Math.max(0, idx - overlapStart);
            const localEnd = Math.min(line.length, spanEnd - overlapStart);
            const pre = line.slice(0, localStart);
            const mid = line.slice(localStart, localEnd);
            const post = line.slice(localEnd);
            let curX = cardX + padX;
            ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
            if (pre) {
              ctx.fillText(pre, curX, cursorY);
              curX += ctx.measureText(pre).width;
            }
            if (mid) {
              curX += drawHighlighterSweepText({
                ctx,
                text: mid,
                x: curX,
                y: cursorY + excerptFontSize * 0.5,
                fontSize: excerptFontSize,
                fontFamily,
                fontWeight: 700,
                progress: sweepProgress,
                highlightColor: isClassic ? "#FDE047" : "#FACC15",
                textColor: isClassic ? "#1A2238" : "#0F172A",
                maxWidth: Math.max(20, cardX + cardW - padX - curX),
              });
              highlightApplied = true;
            }
            if (post) {
              ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
              ctx.fillText(post, curX, cursorY, Math.max(10, cardX + cardW - padX - curX));
            }
          } else {
            ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
            ctx.fillText(line, cardX + padX, cursorY, innerW);
          }
        }
        cursorY += excerptLineH;
      }
    } else {
      // No valid grounded highlightSpan: render clean wrapped excerpt without sweep
      const displayLines = wrapCanvasLines(
        ctx,
        truncateAtWordBoundary(excerptClean, isCompact ? 160 : 260),
        innerW
      );
      ctx.fillStyle = isClassic ? "#334155" : "#CBD5E1";
      for (const line of displayLines) {
        if (cursorY + excerptFontSize > bottomLimit) break;
        ctx.fillText(line, cardX + padX, cursorY, innerW);
        cursorY += excerptLineH;
      }
    }
  }

  ctx.restore(); // inner clip
  ctx.restore(); // slide transform

  return {
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    bottom: cardY + cardH,
    highlightApplied,
  };
}
