/**
 * AI News Studio — Deterministic Procedural Textures for Vox Explainers (Paper grain, halftone, grid, hatch)
 */

export function drawVoxPaperBackground(ctx: CanvasRenderingContext2D, width: number, height: number, presetId: string) {
  const isClassic = presetId === "vox_classic";
  
  // Base background fill
  ctx.fillStyle = isClassic ? "#F4F1EA" : "#0F172A";
  ctx.fillRect(0, 0, width, height);

  // Subtle cross grid / dot pattern (deterministic, zero random)
  ctx.save();
  ctx.strokeStyle = isClassic ? "rgba(26, 34, 56, 0.06)" : "rgba(255, 255, 255, 0.04)";
  ctx.lineWidth = 1;

  const gridSize = 40;
  for (let x = 0; x < width; x += gridSize) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 0; y < height; y += gridSize) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Soft vignette
  const grad = ctx.createRadialGradient(width / 2, height / 2, width * 0.3, width / 2, height / 2, width * 0.8);
  grad.addColorStop(0, "rgba(0,0,0,0)");
  grad.addColorStop(1, isClassic ? "rgba(26, 34, 56, 0.12)" : "rgba(0, 0, 0, 0.45)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  ctx.restore();
}

export function drawHalftoneAccentBanner(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);

  // Halftone dot overlay
  ctx.fillStyle = "rgba(0,0,0,0.15)";
  const dotSpacing = 8;
  for (let dx = x + 4; dx < x + w; dx += dotSpacing) {
    for (let dy = y + 4; dy < y + h; dy += dotSpacing) {
      ctx.beginPath();
      ctx.arc(dx, dy, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
