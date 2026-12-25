/**
 * AI News Studio — Deterministic Broadcast Finish Engine
 *
 * Inspired by open-source video-as-code & broadcast graphics toolkits
 * (Motion Canvas, Opus Motion Library, Amazing HTML Graphics):
 * - Seeded deterministic film grain & handheld micro-drift via `simplex-noise` (zero randomness per frame)
 * - Perceptual OKLCH vignette & editorial grade tints via `culori`
 * - Documentary overlays: chapter progress rail, source/provenance stamp, compact ticker strip
 * - Matching FFmpeg 4.4.2-compatible post-grade filter chain for preview/export parity
 */

import { createNoise2D, type NoiseFunction2D } from "simplex-noise";
import { formatRgb, oklch } from "culori";
import type { BroadcastFinishConfig, BroadcastFinishPresetId } from "@/types";

export interface BroadcastFinishPresetSpec {
  id: BroadcastFinishPresetId;
  label: string;
  description: string;
  /** Subtle analog film grain opacity (0..0.12) */
  grainOpacity: number;
  /** Edge darkening vignette intensity (0..0.55) */
  vignetteStrength: number;
  /** Micro handheld drift amplitude in pixels (at 1080p) */
  driftPx: number;
  /** Slight scale cushion to prevent edge reveal during drift */
  driftScale: number;
  /** Perceptual OKLCH shadow tint */
  tintOklch: { l: number; c: number; h: number; alpha: number };
  /** Accent bar color for chapter rail / source marker */
  accentHex: string;
  /** Default overlays enabled by this preset */
  defaults: {
    showChapterRail: boolean;
    showSourceStamp: boolean;
    showTickerStrip: boolean;
    enableFilmGrain: boolean;
    enableMicroDrift: boolean;
  };
  /** FFmpeg 4.4.2-safe post-grade parameters */
  ffmpeg: {
    contrast: number;
    brightness: number;
    saturation: number;
    vignetteAngle: string | null;
    noiseStrength: number;
    unsharp: string | null;
  };
}

export const BROADCAST_FINISH_PRESETS: Record<
  BroadcastFinishPresetId,
  BroadcastFinishPresetSpec
> = {
  documentary_sober: {
    id: "documentary_sober",
    label: "Documentaire Sobre",
    description: "Grain léger, vignette douce, teinte ardoise naturelle et micro-mouvement discret.",
    grainOpacity: 0.045,
    vignetteStrength: 0.28,
    driftPx: 4,
    driftScale: 1.012,
    tintOklch: { l: 0.22, c: 0.025, h: 245, alpha: 0.14 },
    accentHex: "#FACC15",
    defaults: {
      showChapterRail: true,
      showSourceStamp: true,
      showTickerStrip: false,
      enableFilmGrain: true,
      enableMicroDrift: true,
    },
    ffmpeg: {
      contrast: 1.04,
      brightness: -0.01,
      saturation: 0.94,
      vignetteAngle: "PI/5",
      noiseStrength: 4,
      unsharp: "3:3:0.35:3:3:0.0",
    },
  },
  archival_cinema: {
    id: "archival_cinema",
    label: "Archive Cinéma",
    description: "Rendu argentique doux pour images d'archive, contraste chaud et vignette marquée.",
    grainOpacity: 0.075,
    vignetteStrength: 0.4,
    driftPx: 5.5,
    driftScale: 1.016,
    tintOklch: { l: 0.26, c: 0.04, h: 72, alpha: 0.16 },
    accentHex: "#EAB308",
    defaults: {
      showChapterRail: true,
      showSourceStamp: true,
      showTickerStrip: false,
      enableFilmGrain: true,
      enableMicroDrift: true,
    },
    ffmpeg: {
      contrast: 1.08,
      brightness: -0.02,
      saturation: 0.82,
      vignetteAngle: "PI/4",
      noiseStrength: 7,
      unsharp: "3:3:0.25:3:3:0.0",
    },
  },
  breaking_direct: {
    id: "breaking_direct",
    label: "Journal Direct",
    description: "Couleurs franches, netteté élevée, rail de progression et bandeau d'actualité.",
    grainOpacity: 0.02,
    vignetteStrength: 0.18,
    driftPx: 2,
    driftScale: 1.006,
    tintOklch: { l: 0.18, c: 0.03, h: 255, alpha: 0.08 },
    accentHex: "#DC2626",
    defaults: {
      showChapterRail: true,
      showSourceStamp: true,
      showTickerStrip: true,
      enableFilmGrain: false,
      enableMicroDrift: false,
    },
    ffmpeg: {
      contrast: 1.06,
      brightness: 0.0,
      saturation: 1.03,
      vignetteAngle: "PI/6",
      noiseStrength: 0,
      unsharp: "5:5:0.45:5:5:0.0",
    },
  },
  explainer_clean: {
    id: "explainer_clean",
    label: "Explainer Net",
    description: "Image claire sans grain, pensée pour les graphiques, cartes et documents surlignés.",
    grainOpacity: 0.0,
    vignetteStrength: 0.12,
    driftPx: 0,
    driftScale: 1.0,
    tintOklch: { l: 0.25, c: 0.02, h: 230, alpha: 0.04 },
    accentHex: "#0284C7",
    defaults: {
      showChapterRail: true,
      showSourceStamp: true,
      showTickerStrip: false,
      enableFilmGrain: false,
      enableMicroDrift: false,
    },
    ffmpeg: {
      contrast: 1.02,
      brightness: 0.0,
      saturation: 1.0,
      vignetteAngle: null,
      noiseStrength: 0,
      unsharp: "3:3:0.2:3:3:0.0",
    },
  },
};

export interface ResolvedBroadcastFinishConfig {
  preset: BroadcastFinishPresetSpec;
  showChapterRail: boolean;
  showSourceStamp: boolean;
  showTickerStrip: boolean;
  enableFilmGrain: boolean;
  enableMicroDrift: boolean;
  tickerHeadline: string;
}

export function resolveBroadcastFinishConfig(
  config?: Partial<BroadcastFinishConfig> | null
): ResolvedBroadcastFinishConfig {
  const presetId: BroadcastFinishPresetId =
    config?.presetId && config.presetId in BROADCAST_FINISH_PRESETS
      ? config.presetId
      : "documentary_sober";
  const preset = BROADCAST_FINISH_PRESETS[presetId];
  return {
    preset,
    showChapterRail: config?.showChapterRail ?? preset.defaults.showChapterRail,
    showSourceStamp: config?.showSourceStamp ?? preset.defaults.showSourceStamp,
    showTickerStrip: config?.showTickerStrip ?? preset.defaults.showTickerStrip,
    enableFilmGrain: config?.enableFilmGrain ?? preset.defaults.enableFilmGrain,
    enableMicroDrift: config?.enableMicroDrift ?? preset.defaults.enableMicroDrift,
    tickerHeadline: (config?.tickerHeadline || "").trim(),
  };
}

/** Deterministic FNV-1a 32-bit string hash for seeding simplex-noise purely deterministically. */
function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic Mulberry32 PRNG strictly derived from an integer seed. */
function createSeededPrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const noiseCache = new Map<string, NoiseFunction2D>();
function getNoise2D(seedKey: string): NoiseFunction2D {
  const existing = noiseCache.get(seedKey);
  if (existing) return existing;
  const fn = createNoise2D(createSeededPrng(hashSeed(seedKey)));
  if (noiseCache.size > 64) {
    noiseCache.clear();
  }
  noiseCache.set(seedKey, fn);
  return fn;
}

export interface CameraMicroDrift {
  dx: number;
  dy: number;
  rotRad: number;
  scale: number;
}

/**
 * Computes subtle, deterministic documentary handheld camera micro-drift
 * strictly from segment seed and timestamp (preview/export seek-invariant).
 */
export function sampleCameraMicroDrift(params: {
  seedKey: string;
  timeSec: number;
  config?: Partial<BroadcastFinishConfig> | null;
  frameWidth?: number;
}): CameraMicroDrift {
  const resolved = resolveBroadcastFinishConfig(params.config);
  if (!resolved.enableMicroDrift || resolved.preset.driftPx <= 0) {
    return { dx: 0, dy: 0, rotRad: 0, scale: 1 };
  }
  const scaleFactor = (params.frameWidth ?? 1080) / 1080;
  const noise = getNoise2D(`drift:${resolved.preset.id}:${params.seedKey}`);
  const t = Math.max(0, params.timeSec) * 0.42;
  const dx = Number((noise(t, 0.37) * resolved.preset.driftPx * scaleFactor).toFixed(3));
  const dy = Number((noise(t, 7.13) * resolved.preset.driftPx * 0.72 * scaleFactor).toFixed(3));
  const rotRad = Number((noise(t, 19.7) * 0.0028).toFixed(6));
  return { dx, dy, rotRad, scale: resolved.preset.driftScale };
}

function oklchToRgba(
  tint: { l: number; c: number; h: number },
  alpha: number
): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const rgb = formatRgb(oklch({ mode: "oklch", l: tint.l, c: tint.c, h: tint.h }));
  if (!rgb) return `rgba(15, 23, 42, ${clamped.toFixed(3)})`;
  const m = rgb.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/i);
  if (!m) return `rgba(15, 23, 42, ${clamped.toFixed(3)})`;
  return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${clamped.toFixed(3)})`;
}

let cachedGrainCanvas: HTMLCanvasElement | null = null;
function getDeterministicGrainTile(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (cachedGrainCanvas) return cachedGrainCanvas;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const gctx = canvas.getContext("2d");
  if (!gctx) return null;
  const img = gctx.createImageData(size, size);
  const grainNoise = getNoise2D("broadcast-grain-tile-v1");
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = grainNoise(x * 0.65, y * 0.65);
      const v = Math.max(0, Math.min(255, Math.round(128 + n * 62)));
      const idx = (y * size + x) * 4;
      img.data[idx] = v;
      img.data[idx + 1] = v;
      img.data[idx + 2] = v;
      img.data[idx + 3] = 255;
    }
  }
  gctx.putImageData(img, 0, 0);
  cachedGrainCanvas = canvas;
  return canvas;
}

export interface BroadcastFinishOverlayMeta {
  /** Normalized progress across the entire video/edition (0..1) */
  globalProgress: number;
  /** Time in seconds for deterministic grain offset & ticker scroll */
  timeSec: number;
  /** Current frame index for deterministic grain stepping */
  frameIndex: number;
  /** Optional source attribution label shown in safe corner stamp */
  sourceLabel?: string;
  /** Whether the frame is vertical 9:16 */
  isVertical: boolean;
}

/**
 * Renders deterministic broadcast finish overlays onto the target 2D canvas context.
 */
export function drawBroadcastFinishOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: Partial<BroadcastFinishConfig> | null | undefined,
  meta: BroadcastFinishOverlayMeta
): void {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const resolved = resolveBroadcastFinishConfig(config);
  const { preset } = resolved;

  ctx.save();

  // 1. Perceptual OKLCH vignette & subtle editorial color wash
  if (preset.vignetteStrength > 0.01) {
    const outerRadius = Math.max(safeW, safeH) * 0.78;
    const innerRadius = Math.min(safeW, safeH) * 0.28;
    const vig = ctx.createRadialGradient(
      safeW / 2,
      safeH * 0.46,
      innerRadius,
      safeW / 2,
      safeH * 0.5,
      outerRadius
    );
    vig.addColorStop(0, "rgba(0, 0, 0, 0)");
    vig.addColorStop(0.65, oklchToRgba(preset.tintOklch, preset.tintOklch.alpha * 0.45));
    vig.addColorStop(1, oklchToRgba(preset.tintOklch, Math.min(0.65, preset.vignetteStrength + 0.12)));
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, safeW, safeH);
  }

  // 2. Deterministic seeded film grain tile (zero flicker randomness)
  if (resolved.enableFilmGrain && preset.grainOpacity > 0.005) {
    const tile = getDeterministicGrainTile();
    if (tile) {
      const offsetX = Math.floor((meta.frameIndex * 37) % tile.width);
      const offsetY = Math.floor((meta.frameIndex * 53) % tile.height);
      const prevAlpha = ctx.globalAlpha;
      const prevOp = ctx.globalCompositeOperation;
      ctx.globalAlpha = preset.grainOpacity;
      ctx.globalCompositeOperation = "overlay";
      const pattern = ctx.createPattern(tile, "repeat");
      if (pattern) {
        ctx.save();
        ctx.translate(-offsetX, -offsetY);
        ctx.fillStyle = pattern;
        ctx.fillRect(offsetX, offsetY, safeW, safeH);
        ctx.restore();
      }
      ctx.globalAlpha = prevAlpha;
      ctx.globalCompositeOperation = prevOp;
    }
  }

  // 3. Minimal hairline chapter progress rail along safe top edge
  if (resolved.showChapterRail) {
    const railH = Math.max(3, Math.round(safeH * 0.004));
    const railY = meta.isVertical ? Math.round(safeH * 0.012) : 0;
    const clamped = Math.max(0, Math.min(1, meta.globalProgress));
    ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
    ctx.fillRect(0, railY, safeW, railH);
    ctx.fillStyle = preset.accentHex;
    ctx.fillRect(0, railY, Math.round(safeW * clamped), railH);
  }

  // 4. Compact source / archive provenance stamp inside safe zone with measured contrast scrim
  if (resolved.showSourceStamp && meta.sourceLabel && meta.sourceLabel.trim()) {
    const label = meta.sourceLabel.trim().slice(0, 42);
    const fontSize = Math.max(11, Math.min(20, Math.round(safeW * (meta.isVertical ? 0.022 : 0.012))));
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    const padX = Math.round(fontSize * 0.65);
    const padY = Math.round(fontSize * 0.35);
    const textW = ctx.measureText(label).width;
    const boxW = Math.ceil(textW + padX * 2);
    const boxH = Math.ceil(fontSize + padY * 2);
    const marginX = Math.round(safeW * 0.04);
    const marginY = meta.isVertical ? Math.round(safeH * 0.055) : Math.round(safeH * 0.04);
    const boxX = safeW - marginX - boxW;
    const boxY = marginY;

    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.fillStyle = preset.accentHex;
    ctx.fillRect(boxX, boxY, 3, boxH);
    ctx.fillStyle = "#F8FAFC";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(label, boxX + padX + 1, boxY + boxH / 2);
  }

  // 5. Optional broadcast ticker strip (horizontal news crawl, strictly grounded headline text)
  if (resolved.showTickerStrip && resolved.tickerHeadline) {
    const stripH = Math.max(28, Math.round(safeH * (meta.isVertical ? 0.036 : 0.05)));
    const stripY = meta.isVertical ? safeH - Math.round(safeH * 0.145) : safeH - stripH;
    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.fillRect(0, stripY, safeW, stripH);
    ctx.fillStyle = preset.accentHex;
    ctx.fillRect(0, stripY, safeW, 2);

    const fontSize = Math.max(12, Math.round(stripH * 0.46));
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    const phrase = `${resolved.tickerHeadline}   ·   `;
    const phraseW = Math.max(120, ctx.measureText(phrase).width);
    const speedPxPerSec = meta.isVertical ? 95 : 120;
    const offset = (Math.max(0, meta.timeSec) * speedPxPerSec) % phraseW;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, stripY, safeW, stripH);
    ctx.clip();
    ctx.fillStyle = "#F8FAFC";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    let x = -offset;
    while (x < safeW + phraseW) {
      ctx.fillText(phrase, x, stripY + stripH / 2 + 1);
      x += phraseW;
    }
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Generates an FFmpeg 4.4.2-compatible video filter string matching the selected
 * Broadcast Finish preset (no dynamic user strings interpolated — strictly static constants).
 */
export function buildFfmpegBroadcastFinishFilter(
  config?: Partial<BroadcastFinishConfig> | null
): string | null {
  const resolved = resolveBroadcastFinishConfig(config);
  const { ffmpeg } = resolved.preset;
  const parts: string[] = [];

  if (
    ffmpeg.contrast !== 1 ||
    ffmpeg.brightness !== 0 ||
    ffmpeg.saturation !== 1
  ) {
    parts.push(
      `eq=contrast=${ffmpeg.contrast.toFixed(2)}:brightness=${ffmpeg.brightness.toFixed(2)}:saturation=${ffmpeg.saturation.toFixed(2)}`
    );
  }
  if (ffmpeg.vignetteAngle) {
    parts.push(`vignette=${ffmpeg.vignetteAngle}`);
  }
  if (resolved.enableFilmGrain && ffmpeg.noiseStrength > 0) {
    parts.push(`noise=alls=${Math.round(ffmpeg.noiseStrength)}:allf=t+u`);
  }
  if (ffmpeg.unsharp) {
    parts.push(`unsharp=${ffmpeg.unsharp}`);
  }

  return parts.length > 0 ? parts.join(",") : null;
}
