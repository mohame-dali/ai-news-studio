import { animate, version as animeJsPackageVersion, type JSAnimation } from "animejs";

export const ANIME_MOTION_PRESET_IDS = [
  "broadcast-slide-up",
  "lower-third-wipe",
  "stat-pop",
  "ken-burns-drift",
  "split-curtain-in",
  "headline-reveal",
] as const;

export type AnimeMotionPresetId = (typeof ANIME_MOTION_PRESET_IDS)[number];

export interface AnimeMotionSample {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
  clipProgress: number;
}

interface CachedAnimePresetEntry {
  animation: JSAnimation;
  target: AnimeMotionSample;
  durationMs: number;
}

const MAX_CACHE_ENTRIES = 120;
const presetCache = new Map<string, CachedAnimePresetEntry>();

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function buildPresetAnimationSpec(
  presetId: AnimeMotionPresetId,
  durationMs: number
): { initial: AnimeMotionSample; params: Record<string, unknown> } {
  const halfMs = Math.max(1, Math.round(durationMs * 0.55));
  const restMs = Math.max(1, durationMs - halfMs);

  switch (presetId) {
    case "broadcast-slide-up":
      return {
        initial: {
          opacity: 0,
          translateX: 0,
          translateY: 28,
          scale: 0.98,
          clipProgress: 0,
        },
        params: {
          opacity: [0, 1],
          translateX: [0, 0],
          translateY: [28, 0],
          scale: [0.98, 1],
          clipProgress: [0, 1],
          duration: durationMs,
          ease: "outCubic",
          autoplay: false,
        },
      };

    case "lower-third-wipe":
      return {
        initial: {
          opacity: 0,
          translateX: -36,
          translateY: 0,
          scale: 1,
          clipProgress: 0,
        },
        params: {
          opacity: [0, 1],
          translateX: [-36, 0],
          translateY: [0, 0],
          scale: [1, 1],
          clipProgress: [0, 1],
          duration: durationMs,
          ease: "outExpo",
          autoplay: false,
        },
      };

    case "stat-pop":
      return {
        initial: {
          opacity: 0,
          translateX: 0,
          translateY: 14,
          scale: 0.78,
          clipProgress: 0,
        },
        params: {
          opacity: { to: 1, duration: halfMs, ease: "outCubic" },
          translateX: [0, 0],
          translateY: [14, 0],
          scale: [
            { to: 1.06, duration: halfMs, ease: "outCubic" },
            { to: 1, duration: restMs, ease: "inOutQuad" },
          ],
          clipProgress: [0, 1],
          duration: durationMs,
          ease: "outCubic",
          autoplay: false,
        },
      };

    case "ken-burns-drift":
      return {
        initial: {
          opacity: 1,
          translateX: 0,
          translateY: 0,
          scale: 1,
          clipProgress: 1,
        },
        params: {
          opacity: [1, 1],
          translateX: [0, -14],
          translateY: [0, -8],
          scale: [1, 1.08],
          clipProgress: [1, 1],
          duration: durationMs,
          ease: "linear",
          autoplay: false,
        },
      };

    case "split-curtain-in":
      return {
        initial: {
          opacity: 0,
          translateX: 24,
          translateY: 0,
          scale: 0.96,
          clipProgress: 0,
        },
        params: {
          opacity: [0, 1],
          translateX: [24, 0],
          translateY: [0, 0],
          scale: [0.96, 1],
          clipProgress: [0, 1],
          duration: durationMs,
          ease: "inOutCubic",
          autoplay: false,
        },
      };

    case "headline-reveal":
    default:
      return {
        initial: {
          opacity: 0,
          translateX: 0,
          translateY: 18,
          scale: 0.99,
          clipProgress: 0,
        },
        params: {
          opacity: [0, 1],
          translateX: [0, 0],
          translateY: [18, 0],
          scale: [0.99, 1],
          clipProgress: [0, 1],
          duration: durationMs,
          ease: "outQuart",
          autoplay: false,
        },
      };
  }
}

function getOrCreateCachedPreset(
  presetId: AnimeMotionPresetId,
  durationMs: number
): CachedAnimePresetEntry {
  const safeDurationMs = Math.max(1, Math.round(finiteOr(durationMs, 600)));
  const cacheKey = `${presetId}::${safeDurationMs}`;
  const existing = presetCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  if (presetCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = presetCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = presetCache.get(oldestKey);
      evicted?.animation.revert(false);
      presetCache.delete(oldestKey);
    }
  }

  const spec = buildPresetAnimationSpec(presetId, safeDurationMs);
  const target: AnimeMotionSample = { ...spec.initial };
  const animation = animate(target, {
    ...spec.params,
    duration: safeDurationMs,
    autoplay: false,
  });

  const entry: CachedAnimePresetEntry = {
    animation,
    target,
    durationMs: safeDurationMs,
  };
  presetCache.set(cacheKey, entry);
  return entry;
}

/**
 * Deterministic seek-driven Canvas 2D motion sampler backed by `animejs` (`autoplay: false`).
 * - Clamps `localTimeSec` strictly to `[0, durationSec]`.
 * - Reuses paused `JSAnimation` instances keyed by `(presetId, durationMs)`.
 * - Guarantees identical output across arbitrary out-of-order seeks with zero `NaN` or `Infinity`.
 */
export function sampleAnimePreset(
  presetId: AnimeMotionPresetId,
  localTimeSec: number,
  durationSec: number
): AnimeMotionSample {
  const safeDurationSec =
    Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const safeDurationMs = Math.max(1, Math.round(safeDurationSec * 1000));
  const entry = getOrCreateCachedPreset(presetId, safeDurationMs);

  let seekMs = 0;
  if (safeDurationSec <= 0) {
    seekMs = Number.isFinite(localTimeSec) && localTimeSec > 0 ? safeDurationMs : 0;
  } else {
    const safeLocalSec = Number.isFinite(localTimeSec) ? localTimeSec : 0;
    const clampedSec = Math.max(0, Math.min(safeDurationSec, safeLocalSec));
    seekMs = Math.max(0, Math.min(safeDurationMs, (clampedSec / safeDurationSec) * safeDurationMs));
  }

  entry.animation.seek(seekMs);

  return {
    opacity: clamp01(entry.target.opacity),
    translateX: finiteOr(entry.target.translateX, 0),
    translateY: finiteOr(entry.target.translateY, 0),
    scale: Math.max(0.01, finiteOr(entry.target.scale, 1)),
    clipProgress: clamp01(entry.target.clipProgress),
  };
}

export function getAnimeJsVersion(): string {
  return typeof animeJsPackageVersion === "string" && animeJsPackageVersion
    ? animeJsPackageVersion
    : "5.1.0";
}

export function getAnimeMotionCacheSize(): number {
  return presetCache.size;
}

export function clearAnimeMotionBridgeCacheForTesting(): void {
  for (const entry of presetCache.values()) {
    entry.animation.revert(false);
  }
  presetCache.clear();
}
