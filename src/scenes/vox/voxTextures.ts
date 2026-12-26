/**
 * AI News Studio — Deterministic Procedural Textures for Vox Explainers (Paper grain, halftone, grid, hatch)
 */

import { createSeededRandom } from "@/lib/seededRandom";

function drawVoxPaperBackgroundProcedural(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  presetId: string
): void {
  const isClassic = presetId === "vox_classic";
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);

  ctx.save();

  if (isClassic) {
    // Warm cream editorial archival paper gradient (zero Math.random)
    const baseGrad = ctx.createLinearGradient(0, 0, safeW, safeH);
    baseGrad.addColorStop(0, "#F7F4EE");
    baseGrad.addColorStop(0.55, "#F2ECE0");
    baseGrad.addColorStop(1, "#E7DEC9");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, safeW, safeH);

    // Subtle deterministic horizontal paper fibers
    ctx.fillStyle = "rgba(26, 34, 56, 0.025)";
    const fiberStep = Math.max(6, Math.round(safeH / 160));
    for (let y = 0; y < safeH; y += fiberStep) {
      if ((y / fiberStep) % 3 === 0) {
        ctx.fillRect(0, y, safeW, 1);
      }
    }

    // Ink drafting grid scaled to canvas dimensions
    const gridSize = Math.max(24, Math.round(Math.min(safeW, safeH) * 0.04));
    ctx.strokeStyle = "rgba(26, 34, 56, 0.065)";
    ctx.lineWidth = 1;
    for (let x = 0; x < safeW; x += gridSize) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, safeH);
      ctx.stroke();
    }
    for (let y = 0; y < safeH; y += gridSize) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(safeW, y);
      ctx.stroke();
    }

    // Soft warm vignette
    const grad = ctx.createRadialGradient(
      safeW / 2,
      safeH * 0.46,
      Math.min(safeW, safeH) * 0.25,
      safeW / 2,
      safeH * 0.5,
      Math.max(safeW, safeH) * 0.78
    );
    grad.addColorStop(0, "rgba(253, 224, 71, 0.08)");
    grad.addColorStop(0.6, "rgba(0, 0, 0, 0)");
    grad.addColorStop(1, "rgba(26, 34, 56, 0.14)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, safeW, safeH);
  } else {
    // Vox Modern: layered slate-indigo editorial stage (avoids bare flat #0F172A frames)
    const baseGrad = ctx.createLinearGradient(0, 0, safeW, safeH);
    baseGrad.addColorStop(0, "#17233A");
    baseGrad.addColorStop(0.45, "#1E2D47");
    baseGrad.addColorStop(1, "#121C2E");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, safeW, safeH);

    // Subtle lemon & cyan studio light blooms for open contemporary depth
    const lemonGlow = ctx.createRadialGradient(
      safeW * 0.22,
      safeH * 0.28,
      10,
      safeW * 0.22,
      safeH * 0.28,
      Math.max(safeW, safeH) * 0.52
    );
    lemonGlow.addColorStop(0, "rgba(250, 204, 21, 0.14)");
    lemonGlow.addColorStop(1, "rgba(250, 204, 21, 0)");
    ctx.fillStyle = lemonGlow;
    ctx.fillRect(0, 0, safeW, safeH);

    const cyanGlow = ctx.createRadialGradient(
      safeW * 0.82,
      safeH * 0.72,
      10,
      safeW * 0.82,
      safeH * 0.72,
      Math.max(safeW, safeH) * 0.5
    );
    cyanGlow.addColorStop(0, "rgba(56, 189, 248, 0.12)");
    cyanGlow.addColorStop(1, "rgba(56, 189, 248, 0)");
    ctx.fillStyle = cyanGlow;
    ctx.fillRect(0, 0, safeW, safeH);

    // Resolution-scaled dot/crosshair editorial grid
    const gridSize = Math.max(28, Math.round(Math.min(safeW, safeH) * 0.048));
    ctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
    ctx.lineWidth = 1;
    for (let x = 0; x < safeW; x += gridSize) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, safeH);
      ctx.stroke();
    }
    for (let y = 0; y < safeH; y += gridSize) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(safeW, y);
      ctx.stroke();
    }

    // Crisp micro-dots at grid intersections
    ctx.fillStyle = "rgba(250, 204, 21, 0.16)";
    for (let x = gridSize; x < safeW; x += gridSize * 2) {
      for (let y = gridSize; y < safeH; y += gridSize * 2) {
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
    }
  }

  ctx.restore();
}

/**
 * Cached paper background: the texture is fully static for a given
 * (width, height, preset) — no time or random input (P0-C) — so it is
 * rendered once into an offscreen canvas and reused. renderFrameAtTime
 * calls drawVoxPaperBackground up to 3x per broadcast-split frame
 * (full canvas + upper + lower viewports); without this cache each call
 * rebuilt gradients and procedural grids. Bounded to 4 entries (FIFO);
 * a cache miss (or a non-DOM environment) falls back to the procedural
 * draw, so behaviour is identical with or without the cache.
 */
const VOX_PAPER_CACHE_MAX_ENTRIES = 4;
const voxPaperBackgroundCache = new Map<string, HTMLCanvasElement>();

function getCachedVoxPaperBackgroundCanvas(
  width: number,
  height: number,
  presetId: string
): HTMLCanvasElement | null {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const key = `${safeW}x${safeH}:${presetId}`;
  const cached = voxPaperBackgroundCache.get(key);
  if (cached) {
    // Refresh recency so the most-used sizes survive eviction.
    voxPaperBackgroundCache.delete(key);
    voxPaperBackgroundCache.set(key, cached);
    return cached;
  }
  try {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = safeW;
    canvas.height = safeH;
    const offCtx = canvas.getContext("2d");
    if (!offCtx) return null;
    drawVoxPaperBackgroundProcedural(offCtx, safeW, safeH, presetId);
    voxPaperBackgroundCache.set(key, canvas);
    while (voxPaperBackgroundCache.size > VOX_PAPER_CACHE_MAX_ENTRIES) {
      const oldest = voxPaperBackgroundCache.keys().next().value;
      if (oldest === undefined) break;
      voxPaperBackgroundCache.delete(oldest);
    }
    return canvas;
  } catch {
    return null;
  }
}

/**
 * Grain de papier déterministe (pilote Milestone 2 Part B, item 3b).
 *
 * Le fond papier de Vox était déjà déterministe mais statique : aucun
 * `Math.random()` ni `Date.now()` n'existe dans `src/scenes/vox/` ni dans
 * les rendus de `src/scenes/` sur main 80509563 (vérifié par recherche) —
 * il n'y avait donc rien à remplacer. Ce pilote AJOUTE un consommateur
 * déterministe : positions, tailles et alphas des points de grain
 * proviennent de `createSeededRandom(seed)` — même graine et mêmes
 * dimensions donnent la même séquence de points, dans tous les processus.
 * Le grain n'est jamais mis en cache : il est dessiné après le fond.
 */
export function drawSeededFilmGrain(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  seed: string,
): void {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  if (!seed) return;
  const rng = createSeededRandom(seed);
  const count = Math.max(
    24,
    Math.min(320, Math.round((safeW * safeH) / 12000)),
  );
  ctx.save();
  for (let i = 0; i < count; i++) {
    const x = Math.floor(rng.nextRange(0, safeW));
    const y = Math.floor(rng.nextRange(0, safeH));
    const alpha = rng.nextRange(0.02, 0.07);
    const size = rng.pick([1, 1, 2]);
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha.toFixed(3)})`;
    ctx.fillRect(x, y, size, size);
  }
  ctx.restore();
}

export interface VoxPaperBackgroundOptions {
  /**
   * Graine explicite du grain de papier (par ex. identifiant de segment).
   * Absente : aucun grain n'est dessiné et les images sont identiques à
   * avant ce changement. Présente : un grain déterministe est dessiné
   * APRÈS le fond (jamais dans le cache partagé, dont la clé ne contient
   * pas la graine) — même graine + mêmes dimensions = mêmes pixels.
   * Activer le grain sur un site d'appel : passer
   * `{ grainSeed: segmentId }` en 5e argument de drawVoxPaperBackground.
   */
  grainSeed?: string;
}

export function drawVoxPaperBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  presetId: string,
  options?: VoxPaperBackgroundOptions
): void {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const cached = getCachedVoxPaperBackgroundCanvas(safeW, safeH, presetId);
  if (cached) {
    ctx.save();
    ctx.drawImage(cached, 0, 0, safeW, safeH);
    ctx.restore();
  } else {
    drawVoxPaperBackgroundProcedural(ctx, safeW, safeH, presetId);
  }
  // Grain déterministe en option, hors cache : voir drawSeededFilmGrain.
  if (options?.grainSeed) {
    drawSeededFilmGrain(ctx, safeW, safeH, options.grainSeed);
  }
}

export function drawHalftoneAccentBanner(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
): void {
  if (w <= 0 || h <= 0) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);

  // Deterministic halftone dot overlay
  ctx.fillStyle = "rgba(0,0,0,0.16)";
  const dotSpacing = Math.max(6, Math.min(10, Math.round(h * 0.55)));
  const dotRadius = Math.max(1, Math.min(1.8, dotSpacing * 0.18));
  for (let dx = x + dotSpacing / 2; dx < x + w; dx += dotSpacing) {
    for (let dy = y + dotSpacing / 2; dy < y + h; dy += dotSpacing) {
      ctx.beginPath();
      ctx.arc(dx, dy, dotRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
