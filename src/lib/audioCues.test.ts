/**
 * AI News Studio — Tests du mixage audio déterministe (ducking, SFX, lit).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { motionConfig } from "../config/motionConfig";
import {
  AUDIO_DUCKING,
  AUDIO_SFX_CUES,
  MAX_AUDIO_CUE_EVENTS,
  buildLoudnormFilter,
  buildRoomToneFilter,
  buildSfxCueFilter,
  buildSynthBedFilter,
  dbToGain,
  sanitizeAudioCueEvents,
} from "./audioCues";

const approx = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) < eps;

describe("ducking : source unique de vérité", () => {
  it("cale le lit à -19 dB, le ducking sidechain à 9 dB, le loudnorm à -14 / -1", () => {
    assert.equal(AUDIO_DUCKING.bedLevelDb, -19);
    assert.ok(AUDIO_DUCKING.bedLevelDb >= -20 && AUDIO_DUCKING.bedLevelDb <= -18);
    assert.equal(AUDIO_DUCKING.sidechainDuckDb, 9);
    assert.ok(AUDIO_DUCKING.sidechainDuckDb >= 6 && AUDIO_DUCKING.sidechainDuckDb <= 12);
    assert.equal(AUDIO_DUCKING.sidechainThreshold, 0.02);
    assert.equal(AUDIO_DUCKING.sidechainRatio, 6);
    assert.equal(AUDIO_DUCKING.sidechainAttackMs, 25);
    assert.equal(AUDIO_DUCKING.sidechainReleaseMs, 350);
    assert.equal(AUDIO_DUCKING.vocalCarveCenterHz, 3000);
    assert.ok(AUDIO_DUCKING.vocalCarveGainDb < 0);
    assert.equal(AUDIO_DUCKING.roomToneDb, -55);
    assert.equal(AUDIO_DUCKING.loudnormIntegratedLufs, -14);
    assert.equal(AUDIO_DUCKING.loudnormTruePeakDb, -1);
    assert.equal(AUDIO_DUCKING.loudnormLra, 11);
    assert.equal(buildLoudnormFilter(), "loudnorm=I=-14:TP=-1:LRA=11");
  });

  it("motionConfig.ducking reprend les mêmes valeurs (pas de seconde source)", () => {
    assert.equal(motionConfig.ducking.bedLevelDb, AUDIO_DUCKING.bedLevelDb);
    assert.equal(motionConfig.ducking.sidechainDuckDb, AUDIO_DUCKING.sidechainDuckDb);
    assert.equal(motionConfig.ducking.sidechainThreshold, AUDIO_DUCKING.sidechainThreshold);
    assert.equal(motionConfig.ducking.roomToneDb, AUDIO_DUCKING.roomToneDb);
    assert.equal(motionConfig.ducking.loudnormTruePeakDb, AUDIO_DUCKING.loudnormTruePeakDb);
  });

  it("convertit les dB en gain linéaire", () => {
    assert.ok(approx(dbToGain(-19), 0.1122));
    assert.ok(approx(dbToGain(-55), 0.00178));
    assert.ok(approx(dbToGain(0), 1));
  });
});

describe("carte événement -> SFX", () => {
  it("définit les cinq SFX avec leurs durées de référence", () => {
    assert.equal(AUDIO_SFX_CUES.highlightSweep.durationMs, 180);
    assert.equal(AUDIO_SFX_CUES.mapZoom.durationMs, 450);
    assert.equal(AUDIO_SFX_CUES.mapZoom.preCutMs, 15);
    assert.equal(AUDIO_SFX_CUES.statReveal.durationMs, 370);
    assert.equal(AUDIO_SFX_CUES.cardPop.durationMs, 90);
    assert.equal(AUDIO_SFX_CUES.documentOpen.durationMs, 300);
  });

  it("est déterministe : même événement, mêmes étages", () => {
    const event = { type: "mapZoom" as const, atSec: 2 };
    assert.deepEqual(buildSfxCueFilter(event, 0), buildSfxCueFilter(event, 0));
    assert.ok(!JSON.stringify(buildSfxCueFilter(event, 0)).includes("random"));
  });

  it("démarre le whoosh de carte 15 ms avant la coupe", () => {
    const { stages } = buildSfxCueFilter({ type: "mapZoom", atSec: 2 }, 0);
    assert.ok(stages[0].includes("adelay=1985|1985"));
    assert.ok(stages[0].includes("d=0.450"));
  });

  it("compose tick puis impact pour la révélation de chiffre", () => {
    const { stages, label } = buildSfxCueFilter({ type: "statReveal", atSec: 5 }, 1);
    assert.equal(stages.length, 3);
    assert.ok(stages[0].includes("adelay=5000|5000"));
    assert.ok(stages[1].includes("adelay=5120|5120"));
    assert.ok(stages[2].includes("[sfx_1]"));
    assert.equal(label, "[sfx_1]");
  });

  it("utilise une graine fixe pour le froissement de document", () => {
    const { stages } = buildSfxCueFilter({ type: "documentOpen", atSec: 1 }, 0);
    assert.ok(stages[0].includes("anoisesrc"));
    assert.ok(stages[0].includes("seed=7"));
  });
});

describe("validation des événements SFX", () => {
  it("rejette les types inconnus et les horodatages hors bornes", () => {
    const cleaned = sanitizeAudioCueEvents(
      [
        { type: "mapZoom", atSec: 2 },
        { type: "explosion", atSec: 3 },
        { type: "cardPop", atSec: 0.01 },
        { type: "cardPop", atSec: 601 },
        { type: "cardPop", atSec: 59.9 },
        { type: "highlightSweep", atSec: 5 },
      ],
      60
    );
    assert.deepEqual(cleaned, [
      { type: "mapZoom", atSec: 2 },
      { type: "highlightSweep", atSec: 5 },
    ]);
  });

  it("plafonne à 32 événements et conserve l'ordre", () => {
    const events = Array.from({ length: 40 }, (_, i) => ({ type: "cardPop" as const, atSec: 1 + i }));
    const cleaned = sanitizeAudioCueEvents(events, 600);
    assert.equal(cleaned.length, MAX_AUDIO_CUE_EVENTS);
    assert.equal(cleaned[0].atSec, 1);
  });

  it("retourne [] sans liste", () => {
    assert.deepEqual(sanitizeAudioCueEvents(undefined, 60), []);
  });
});

describe("lit de fond", () => {
  it("synthétise un bruit de salle à -55 dB, graine fixe, durée exacte", () => {
    const { stage, label } = buildRoomToneFilter(60);
    assert.ok(stage.includes("anoisesrc=color=pink:d=60.000:seed=7"));
    assert.ok(stage.includes("volume=0.00178"));
    assert.equal(label, "[room_tone]");
  });

  it("synthétise une nappe douce au niveau du lit, désactivée par défaut (test du filtre seul)", () => {
    const { stage } = buildSynthBedFilter(60);
    assert.ok(stage.includes("110"));
    assert.ok(stage.includes("164.81"));
    assert.ok(stage.includes("lowpass=f=400"));
    assert.ok(stage.includes("volume=0.1122"));
  });
});
