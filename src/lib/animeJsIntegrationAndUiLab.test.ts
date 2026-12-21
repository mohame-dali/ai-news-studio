import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ANIME_MOTION_PRESET_IDS,
  clearAnimeMotionBridgeCacheForTesting,
  getAnimeJsVersion,
  getAnimeMotionCacheSize,
  sampleAnimePreset,
} from "../scenes/animeMotionBridge.ts";

describe("Anime.js v5 deterministic Canvas bridge & lazy-loaded /ui-lab route", () => {
  it("1. Clamps bounds at t <= 0 and t >= durationSec across all presets with zero NaN or Infinity", () => {
    clearAnimeMotionBridgeCacheForTesting();
    assert.ok(getAnimeJsVersion().startsWith("5."));

    for (const presetId of ANIME_MOTION_PRESET_IDS) {
      const atZero = sampleAnimePreset(presetId, 0, 1.0);
      const atNeg = sampleAnimePreset(presetId, -2.5, 1.0);
      assert.deepEqual(atNeg, atZero, `${presetId}: negative time must clamp identically to t=0`);

      const atEnd = sampleAnimePreset(presetId, 1.0, 1.0);
      const atOver = sampleAnimePreset(presetId, 99.0, 1.0);
      assert.deepEqual(atOver, atEnd, `${presetId}: t > duration must clamp identically to t=duration`);

      const atNan = sampleAnimePreset(presetId, Number.NaN, 1.0);
      const atInf = sampleAnimePreset(presetId, Number.POSITIVE_INFINITY, 1.0);
      for (const sample of [atZero, atNeg, atEnd, atOver, atNan, atInf]) {
        for (const [key, val] of Object.entries(sample)) {
          assert.equal(
            Number.isFinite(val),
            true,
            `${presetId}.${key} must be finite, got ${String(val)}`
          );
        }
        assert.ok(sample.opacity >= 0 && sample.opacity <= 1);
        assert.ok(sample.clipProgress >= 0 && sample.clipProgress <= 1);
      }
    }
  });

  it("2. Guarantees out-of-order seek determinism and reuses cached paused animation instances", () => {
    clearAnimeMotionBridgeCacheForTesting();

    for (const presetId of ANIME_MOTION_PRESET_IDS) {
      const seq120 = sampleAnimePreset(presetId, 0.12, 1.0);
      const seq800 = sampleAnimePreset(presetId, 0.8, 1.0);

      // Jump backward and forward out of order
      const jump800 = sampleAnimePreset(presetId, 0.8, 1.0);
      const jump120 = sampleAnimePreset(presetId, 0.12, 1.0);
      const jump0 = sampleAnimePreset(presetId, 0, 1.0);
      const jump800Again = sampleAnimePreset(presetId, 0.8, 1.0);

      assert.deepEqual(jump800, seq800, `${presetId} 800ms must match`);
      assert.deepEqual(jump120, seq120, `${presetId} 120ms backward seek must match`);
      assert.deepEqual(jump800Again, seq800, `${presetId} 800ms re-seek must match`);
      assert.ok(Number.isFinite(jump0.opacity));
    }

    // Reusing same (presetId, durationMs) does not grow the cache on repeated seeks
    assert.equal(getAnimeMotionCacheSize(), ANIME_MOTION_PRESET_IDS.length);
  });

  it("3. Keeps animeMotionBridge.ts and uiMotion.ts free of Math.random() and node:crypto", () => {
    const bridgeSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/scenes/animeMotionBridge.ts"),
      "utf8"
    );
    const uiMotionSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/uiMotion.ts"),
      "utf8"
    );

    assert.equal(bridgeSrc.includes("Math.random"), false);
    assert.equal(bridgeSrc.includes("node:crypto"), false);
    assert.match(bridgeSrc, /autoplay:\s*false/);

    assert.equal(uiMotionSrc.includes("Math.random"), false);
    assert.equal(uiMotionSrc.includes("node:crypto"), false);
    assert.match(uiMotionSrc, /prefers-reduced-motion:\s*reduce/);
  });

  it("4. Lazy-loads /ui-lab route via React.lazy dynamic import in App.tsx", () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
    assert.match(appSrc, /lazy\(\s*\(\)\s*=>\s*import\(["']\.\/components\/UiLab\/UiLabPage["']\)\s*\)/);
    assert.match(appSrc, /ui-lab/);
  });
});
