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

  it("5. Integrates sampleAnimePreset deterministically into production scenes without Math.random()", async () => {
    const productionFiles = [
      "src/scenes/renderSpec.ts",
      "src/scenes/kineticTypography.ts",
      "src/scenes/subBeatTimeline.ts",
      "src/scenes/renderFrameAtTime.ts",
    ];
    for (const rel of productionFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      assert.match(codeOnly, /sampleAnimePreset/, `${rel} must invoke sampleAnimePreset`);
      assert.equal(/Math\.random\s*\(/.test(codeOnly), false, `${rel} must stay deterministic`);
    }

    const { computeKeyStatFlashcardMotion } = await import("../scenes/renderSpec.ts");
    const { resolveSubBeatState } = await import("../scenes/subBeatTimeline.ts");

    clearAnimeMotionBridgeCacheForTesting();

    // KeyStat enter phase uses stat-pop scale/alpha cleanly and matches backward seeks
    const enterEarly = computeKeyStatFlashcardMotion(0.32);
    const enterMid = computeKeyStatFlashcardMotion(0.33);
    const hold = computeKeyStatFlashcardMotion(0.5);
    const enterEarlyReSeek = computeKeyStatFlashcardMotion(0.32);
    assert.equal(enterEarly.phase, "enter");
    assert.ok(typeof enterEarly.scale === "number" && enterEarly.scale !== 1);
    assert.ok(enterMid.alpha >= enterEarly.alpha);
    assert.deepEqual(enterEarlyReSeek, enterEarly);
    assert.deepEqual(hold, {
      visible: true,
      alpha: 1,
      slideOffsetY: 0,
      scale: 1,
      phase: "hold",
    });

    // Sub-beat split reveal & Ken Burns drift stay seek-deterministic
    const seg = {
      id: "anime-prod-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "À Paris, les tarifs ferroviaires évoluent ce trimestre.",
      start: 0,
      end: 9,
      subBeatAssets: [
        {
          provider: "wikimedia",
          mediaId: "a1",
          url: "https://example.org/a1.jpg",
          mediaType: "image",
          license: "CC BY 4.0",
          attribution: "Archive 1",
          sourceUrl: "https://example.org/a1",
          editorialUseAllowed: true,
        },
        {
          provider: "wikimedia",
          mediaId: "a2",
          url: "https://example.org/a2.jpg",
          mediaType: "image",
          license: "CC BY 4.0",
          attribution: "Archive 2",
          sourceUrl: "https://example.org/a2",
          editorialUseAllowed: true,
        },
      ],
    } as const;

    const splitInit = resolveSubBeatState(seg as never, 4.55);
    const splitSettled = resolveSubBeatState(seg as never, 5.2);
    const splitReSeek = resolveSubBeatState(seg as never, 4.55);
    assert.equal(splitInit.mode, "2-up-split");
    assert.ok(splitInit.slideInProgress > 0 && splitInit.slideInProgress < 1);
    assert.equal(splitSettled.slideInProgress, 1);
    assert.deepEqual(splitReSeek, splitInit);
  });
});

