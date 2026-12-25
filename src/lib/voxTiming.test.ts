/**
 * AI News Studio — Tests de non-dérive du rythme Vox : le rendu doit
 * utiliser les constantes VOX_TIMING, pas des nombres magiques recopiés.
 * Toute dérive future (constante modifiée sans le rendu, ou rendu recopié
 * sans la constante) fait échouer ces tests.
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  VOX_TIMING as VOX_TIMING_VIA_MOTION_CONFIG,
  VOX_CLASSIC_STEPPED_FPS as VOX_CLASSIC_STEPPED_FPS_VIA_MOTION_CONFIG,
} from "../config/motionConfig";
import {
  VOX_CLASSIC_STEPPED_FPS,
  VOX_CHART_BUILD_MAX_SECONDS,
  VOX_CHART_BUILD_MIN_SECONDS,
  VOX_DOCUMENT_ZOOM_MAX_SECONDS,
  VOX_DOCUMENT_ZOOM_MIN_SECONDS,
  VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS,
  VOX_HIGHLIGHT_SWEEP_FRAMES_MAX,
  VOX_HIGHLIGHT_SWEEP_FRAMES_MIN,
  VOX_LABEL_MIN_DISPLAY_SECONDS,
  VOX_MAP_MOVE_MAX_SECONDS,
  VOX_MAP_MOVE_MIN_SECONDS,
  VOX_MAX_MAP_MOVES_PER_SHOT,
  VOX_TIMING,
  highlightSweepWindowProgress,
} from "../scenes/vox/voxTiming";
import {
  quantizeGraphicTime,
  resolveVoxGraphicProgress,
} from "../scenes/vox/voxTokens";

describe("VOX_TIMING : valeurs de référence inchangées", () => {
  it("expose les constantes Vox attendues", () => {
    assert.equal(VOX_CLASSIC_STEPPED_FPS, 12);
    assert.equal(VOX_HIGHLIGHT_SWEEP_FRAMES_MIN, 6);
    assert.equal(VOX_HIGHLIGHT_SWEEP_FRAMES_MAX, 8);
    assert.equal(VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS, 0.3);
    assert.equal(VOX_DOCUMENT_ZOOM_MIN_SECONDS, 2);
    assert.equal(VOX_DOCUMENT_ZOOM_MAX_SECONDS, 4);
    assert.equal(VOX_MAP_MOVE_MIN_SECONDS, 2);
    assert.equal(VOX_MAP_MOVE_MAX_SECONDS, 5);
    assert.equal(VOX_MAX_MAP_MOVES_PER_SHOT, 1);
    assert.equal(VOX_LABEL_MIN_DISPLAY_SECONDS, 1.5);
    assert.equal(VOX_CHART_BUILD_MIN_SECONDS, 1);
    assert.equal(VOX_CHART_BUILD_MAX_SECONDS, 2);
  });

  it("regroupe les constantes dans VOX_TIMING sans dérive", () => {
    assert.equal(VOX_TIMING.classicSteppedFps, VOX_CLASSIC_STEPPED_FPS);
    assert.equal(
      VOX_TIMING.highlightSweepDurationSeconds,
      VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS,
    );
    assert.equal(VOX_TIMING.highlightSweepFramesMin, VOX_HIGHLIGHT_SWEEP_FRAMES_MIN);
    assert.equal(VOX_TIMING.highlightSweepFramesMax, VOX_HIGHLIGHT_SWEEP_FRAMES_MAX);
    assert.equal(VOX_TIMING.documentZoomMinSeconds, VOX_DOCUMENT_ZOOM_MIN_SECONDS);
    assert.equal(VOX_TIMING.documentZoomMaxSeconds, VOX_DOCUMENT_ZOOM_MAX_SECONDS);
    assert.equal(VOX_TIMING.mapMoveMinSeconds, VOX_MAP_MOVE_MIN_SECONDS);
    assert.equal(VOX_TIMING.mapMoveMaxSeconds, VOX_MAP_MOVE_MAX_SECONDS);
    assert.equal(VOX_TIMING.maxMapMovesPerShot, VOX_MAX_MAP_MOVES_PER_SHOT);
    assert.equal(VOX_TIMING.labelMinDisplaySeconds, VOX_LABEL_MIN_DISPLAY_SECONDS);
    assert.equal(VOX_TIMING.chartBuildMinSeconds, VOX_CHART_BUILD_MIN_SECONDS);
    assert.equal(VOX_TIMING.chartBuildMaxSeconds, VOX_CHART_BUILD_MAX_SECONDS);
  });

  it("reste ré-exporté par motionConfig (même référence, pas une copie)", () => {
    assert.equal(VOX_TIMING_VIA_MOTION_CONFIG, VOX_TIMING);
    assert.equal(VOX_CLASSIC_STEPPED_FPS_VIA_MOTION_CONFIG, VOX_CLASSIC_STEPPED_FPS);
  });
});

describe("quantification graphique vox_classic", () => {
  it("quantifie par défaut à VOX_CLASSIC_STEPPED_FPS", () => {
    assert.equal(
      quantizeGraphicTime(0.13),
      Math.floor(0.13 * VOX_CLASSIC_STEPPED_FPS) / VOX_CLASSIC_STEPPED_FPS,
    );
    assert.equal(quantizeGraphicTime(1 / VOX_CLASSIC_STEPPED_FPS), 1 / VOX_CLASSIC_STEPPED_FPS);
    assert.equal(
      quantizeGraphicTime(0.999),
      Math.floor(0.999 * VOX_CLASSIC_STEPPED_FPS) / VOX_CLASSIC_STEPPED_FPS,
    );
  });

  it("quantifie la progression pour vox_classic, continue pour vox_modern", () => {
    assert.equal(
      resolveVoxGraphicProgress(0.13, 1, "vox_classic"),
      quantizeGraphicTime(0.13),
    );
    assert.equal(resolveVoxGraphicProgress(0.13, 1, "vox_modern"), 0.13);
    assert.equal(resolveVoxGraphicProgress(0.13, 1, undefined), 0.13);
  });
});

describe("fenêtre du balayage de surlignage", () => {
  it("vaut VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS / durée du segment", () => {
    assert.equal(highlightSweepWindowProgress(3), VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS / 3);
    assert.equal(highlightSweepWindowProgress(4), VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS / 4);
  });

  it("le balayage se termine 0,3 s après son début (segment de 3 s)", () => {
    const debut = 0.15;
    const fenetre = highlightSweepWindowProgress(3);
    const progression = (graphicProgress: number) =>
      Math.max(0, Math.min(1, (graphicProgress - debut) / fenetre));
    assert.equal(progression(debut), 0);
    assert.equal(progression(debut + fenetre / 2), 0.5);
    assert.equal(progression(debut + fenetre), 1);
    // 0,3 s sur un segment de 3 s = 0,1 en unités de progression.
    assert.equal(fenetre, 0.1);
  });

  it("conserve la fenêtre historique de 0,5 sans durée connue", () => {
    assert.equal(highlightSweepWindowProgress(undefined), 0.5);
    assert.equal(highlightSweepWindowProgress(0), 0.5);
    assert.equal(highlightSweepWindowProgress(-2), 0.5);
    assert.equal(highlightSweepWindowProgress(Number.NaN), 0.5);
  });
});
