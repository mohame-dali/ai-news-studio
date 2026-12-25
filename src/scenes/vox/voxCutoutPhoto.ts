/**
 * AI News Studio — Vox Cutout Photo & Archival Card Renderer
 */

import { wrapCanvasLines } from "../kineticTypography";
import { getSocialSafeZoneGrid } from "../renderSpec";
import { fitAttributionTextToWidth } from "../templates/framedMediaOverlay";
import type { SafeZoneRect } from "../types";
import { drawHalftoneAccentBanner } from "./voxTextures";
import { resolveVoxGraphicProgress } from "./voxTokens";

export interface VoxCutoutPhotoProps {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  image?: HTMLImageElement | null;
  caption: string;
  publisher?: string;
  /** P0-A attribution / license metadata preserved verbatim in the card footer. */
  attributionText?: string;
  license?: string;
  /** When explicitly false, blocks drawing unvalidated external imagery. */
  licenseValidated?: boolean;
  /** Graphic reveal progress (quantized at 12 fps in vox_classic when segmentTime/Duration provided). */
  progress: number;
  /** Continuous unquantized progress strictly for smooth camera push-in (never stepped). */
  cameraProgress?: number;
  presetId: string;
  safeZone?: SafeZoneRect;
  segmentTime?: number;
  segmentDuration?: number;
  fitInsideSafeZone?: boolean;
}

function truncateAtWordBoundary(text: string, maxChars: number): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, Math.max(8, maxChars));
  const lastSpace = slice.lastIndexOf(" ");
  const cutAt = lastSpace >= Math.floor(maxChars * 0.45) ? lastSpace : maxChars;
  return `${slice.slice(0, cutAt).replace(/[\s,;:·\-–—]+$/, "")}…`;
}

export function drawVoxCutoutPhoto(props: VoxCutoutPhotoProps): {
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
  drewImage: boolean;
  attributionDisplayed: string;
} {
  const {
    ctx,
    width,
    height,
    image,
    caption,
    publisher,
    attributionText,
    license,
    licenseValidated,
    progress,
    cameraProgress,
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

  // Camera push-in stays strictly continuous (never quantized)
  const continuousCamP = Math.max(
    0,
    Math.min(1, Number.isFinite(cameraProgress) ? (cameraProgress as number) : progress)
  );
  // Graphic overlay frame reveal is quantized at 12 fps ONLY for vox_classic
  const graphicProgress =
    typeof segmentTime === "number" && typeof segmentDuration === "number"
      ? resolveVoxGraphicProgress(segmentTime, segmentDuration, presetId)
      : isClassic
        ? Math.floor(Math.max(0, Math.min(1, progress)) * 12) / 12
        : Math.max(0, Math.min(1, progress));

  const stage = fitInsideSafeZone && safeZone
    ? safeZone
    : getSocialSafeZoneGrid(width, height, safeZone).primaryStage;

  const isCompact = stage.height < 420 || stage.width < 520;
  // Minimum floors are clamped to the stage itself (see voxDocumentCard):
  // a stage narrower than 180px / shorter than 160px no longer overflows.
  const cardW = Math.max(Math.min(180, stage.width), Math.min(stage.width * 0.92, isCompact ? stage.width * 0.96 : 900));
  const cardH = Math.max(Math.min(160, stage.height), Math.min(stage.height * 0.92, isCompact ? stage.height * 0.94 : 620));
  const cardX = stage.left + (stage.width - cardW) / 2;
  const cardY = stage.top + (stage.height - cardH) / 2;

  const pad = Math.max(12, Math.round(Math.min(cardW, cardH) * 0.036));
  const footerH = Math.max(58, Math.min(98, Math.round(cardH * 0.2)));
  const bannerH = Math.max(6, Math.min(12, Math.round(cardH * 0.02)));
  const radius = isClassic ? 10 : 8;

  // Deterministic slight archival tilt for vox_classic (straight crisp alignment for vox_modern)
  const tiltDeg = isClassic ? ((caption.length % 5) - 2) * 0.35 : 0;
  const enterT = Math.max(0, Math.min(1, graphicProgress / 0.2));
  const easeEnter = 1 - Math.pow(1 - enterT, 3);
  const frameSlideY = (1 - easeEnter) * (isCompact ? 10 : 18);

  const centerX = cardX + cardW / 2;
  const centerY = cardY + cardH / 2;

  ctx.save();
  ctx.translate(centerX, centerY + frameSlideY);
  if (tiltDeg !== 0) {
    ctx.rotate((tiltDeg * Math.PI) / 180);
  }
  ctx.translate(-centerX, -centerY);

  // Drop shadow
  ctx.shadowColor = isClassic ? "rgba(26, 34, 56, 0.32)" : "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = isCompact ? 16 : 28;
  ctx.shadowOffsetX = isClassic ? 5 : 0;
  ctx.shadowOffsetY = isCompact ? 6 : 12;

  // Backing frame
  if (isClassic) {
    ctx.fillStyle = "#FFFDF9";
  } else {
    const bgGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    bgGrad.addColorStop(0, "#1E293B");
    bgGrad.addColorStop(1, "#162033");
    ctx.fillStyle = bgGrad;
  }
  ctx.strokeStyle = isClassic ? "#1A2238" : "#38BDF8";
  ctx.lineWidth = isClassic ? 3.5 : 2.5;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, radius);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";

  // Top halftone tab accent
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, radius);
  ctx.clip();
  drawHalftoneAccentBanner(
    ctx,
    cardX,
    cardY,
    cardW,
    bannerH,
    isClassic ? "#FDE047" : "#FACC15"
  );
  ctx.restore();

  // Image area with aspect-ratio-preserving cover crop
  const imgX = cardX + pad;
  const imgY = cardY + bannerH + pad;
  const imgW = Math.max(80, cardW - pad * 2);
  const imgH = Math.max(60, cardH - bannerH - pad - footerH);

  let drewImage = false;
  const canDrawImage =
    Boolean(image && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0) &&
    licenseValidated !== false;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(imgX, imgY, imgW, imgH, 6);
  ctx.clip();

  if (canDrawImage && image) {
    const imgRatio = image.naturalWidth / image.naturalHeight;
    const boxRatio = imgW / imgH;
    let baseW = imgW;
    let baseH = imgH;
    if (imgRatio > boxRatio) {
      baseW = imgH * imgRatio;
    } else {
      baseH = imgW / imgRatio;
    }
    const scale = 1 + continuousCamP * 0.055; // smooth continuous push-in
    const sw = baseW * scale;
    const sh = baseH * scale;
    const sx = imgX + (imgW - sw) / 2;
    const sy = imgY + (imgH - sh) / 2;
    ctx.drawImage(image, sx, sy, sw, sh);
    drewImage = true;
  } else {
    const grad = ctx.createLinearGradient(imgX, imgY, imgX + imgW, imgY + imgH);
    if (isClassic) {
      grad.addColorStop(0, "#E5DEC9");
      grad.addColorStop(1, "#D6CEB8");
    } else {
      grad.addColorStop(0, "#24344D");
      grad.addColorStop(1, "#182336");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(imgX, imgY, imgW, imgH);

    ctx.fillStyle = isClassic ? "#1A2238" : "#E2E8F0";
    ctx.font = `700 ${Math.max(13, Math.min(20, Math.round(imgW * 0.028)))}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const placeholderLabel =
      licenseValidated === false
        ? "DROITS MÉDIA À VÉRIFIER"
        : "VISUEL DOCUMENTAIRE NON LIÉ";
    ctx.fillText(placeholderLabel, imgX + imgW / 2, imgY + imgH / 2, imgW - 24);
    ctx.textAlign = "left";
  }
  ctx.restore();

  // Footer caption & P0-A attribution/license line
  const innerW = Math.max(80, cardW - pad * 2);
  const capFont = Math.max(12, Math.min(18, Math.round(cardW * 0.022)));
  const capY = imgY + imgH + Math.max(8, Math.round(footerH * 0.14));
  ctx.fillStyle = isClassic ? "#1A2238" : "#F8FAFC";
  ctx.font = `700 ${capFont}px ${fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  const safeCaption = truncateAtWordBoundary(caption || "", 110);
  const capLines = wrapCanvasLines(ctx, safeCaption, innerW).slice(0, 1);
  if (capLines[0]) {
    ctx.fillText(capLines[0], cardX + pad, capY, innerW);
  }

  // Preserve real P0-A attribution/license metadata without inventing unverified claims
  const rawAttribution = (attributionText || "").trim();
  const rawLicense = (license || "").trim();
  const rawPublisher = (publisher || "").trim();
  let footerAttribution = "";
  if (licenseValidated === false) {
    footerAttribution = "Licence non validée — vérification requise";
  } else if (rawAttribution) {
    footerAttribution =
      rawLicense && !rawAttribution.toLowerCase().includes(rawLicense.toLowerCase())
        ? `${rawAttribution} (${rawLicense})`
        : rawAttribution;
  } else if (rawPublisher && rawLicense) {
    footerAttribution = `Source : ${rawPublisher} (${rawLicense})`;
  } else if (rawPublisher) {
    footerAttribution = `Source : ${rawPublisher}`;
  } else if (rawLicense) {
    footerAttribution = `Licence : ${rawLicense}`;
  } else if (drewImage) {
    footerAttribution = "Crédit média non renseigné";
  }

  if (footerAttribution) {
    const attrFont = Math.max(11, Math.min(14, Math.round(cardW * 0.017)));
    ctx.fillStyle =
      licenseValidated === false
        ? isClassic
          ? "#B91C1C"
          : "#FCA5A5"
        : isClassic
          ? "#475569"
          : "#38BDF8";
    ctx.font = `600 ${attrFont}px ${fontFamily}`;
    const attrY = cardY + cardH - pad - attrFont;
    ctx.fillText(
      fitAttributionTextToWidth(ctx, footerAttribution, innerW),
      cardX + pad,
      attrY,
      innerW
    );
  }

  ctx.restore();

  return {
    x: cardX,
    y: cardY,
    width: cardW,
    height: cardH,
    bottom: cardY + cardH,
    drewImage,
    attributionDisplayed: footerAttribution,
  };
}
