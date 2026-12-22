/**
 * AI News Studio — Vox Cutout Photo & Archival Card Renderer
 */

export interface VoxCutoutPhotoProps {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  image?: HTMLImageElement | null;
  caption: string;
  publisher?: string;
  progress: number;
  presetId: string;
}

export function drawVoxCutoutPhoto(props: VoxCutoutPhotoProps) {
  const {
    ctx,
    width,
    height,
    image,
    caption,
    publisher = "Source vérifiée",
    progress,
    presetId,
  } = props;

  const isClassic = presetId === "vox_classic";
  ctx.save();

  const cardW = Math.min(width * 0.75, 780);
  const cardH = Math.min(height * 0.6, 520);
  const cardX = (width - cardW) / 2;
  const cardY = (height - cardH) / 2 - 20;

  // Deterministic tilt (-2 deg to +2 deg based on caption length)
  const tiltDeg = ((caption.length % 5) - 2) * 0.4;
  ctx.translate(width / 2, height / 2);
  ctx.rotate((tiltDeg * Math.PI) / 180);
  ctx.translate(-width / 2, -height / 2);

  // Drop shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetX = 6;
  ctx.shadowOffsetY = 12;

  // Backing paper frame
  ctx.fillStyle = isClassic ? "#FFFDF9" : "#0F172A";
  ctx.strokeStyle = isClassic ? "#1A2238" : "#38BDF8";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 10);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";

  // Image area
  const imgX = cardX + 24;
  const imgY = cardY + 24;
  const imgW = cardW - 48;
  const imgH = cardH - 110;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(imgX, imgY, imgW, imgH, 6);
  ctx.clip();

  if (image && image.complete && image.naturalWidth > 0) {
    const scale = 1 + progress * 0.04; // subtle parallax zoom
    const sw = imgW * scale;
    const sh = imgH * scale;
    const sx = imgX - (sw - imgW) / 2;
    const sy = imgY - (sh - imgH) / 2;
    ctx.drawImage(image, sx, sy, sw, sh);
  } else {
    // Fallback gradient placeholder
    const grad = ctx.createLinearGradient(imgX, imgY, imgX + imgW, imgY + imgH);
    grad.addColorStop(0, isClassic ? "#D6D1C4" : "#1E293B");
    grad.addColorStop(1, isClassic ? "#EAE4D9" : "#334155");
    ctx.fillStyle = grad;
    ctx.fillRect(imgX, imgY, imgW, imgH);

    ctx.fillStyle = isClassic ? "#1A2238" : "#94A3B8";
    ctx.font = `bold 22px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText("ARCHIVE / ILLUSTRATION VÉRIFIÉE", imgX + imgW / 2, imgY + imgH / 2);
    ctx.textAlign = "left";
  }
  ctx.restore();

  // Caption & attribution badge at bottom
  ctx.fillStyle = isClassic ? "#1A2238" : "#F8FAFC";
  ctx.font = `bold 18px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
  ctx.fillText(caption.slice(0, 85), cardX + 24, cardY + cardH - 55);

  ctx.fillStyle = isClassic ? "#64748B" : "#38BDF8";
  ctx.font = `14px ${isClassic ? 'Georgia' : 'Inter'}, sans-serif`;
  ctx.fillText(`Source : ${publisher}`, cardX + 24, cardY + cardH - 25);

  ctx.restore();
}
