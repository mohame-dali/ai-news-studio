/**
 * AI News Studio — Tests P10 : preset EXPLICATION_150S (explication
 * approfondie 120–180 s) et son résolveur.
 *
 * Vérification locale en attente : `npx tsx --test src/lib/explicationPreset.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getPresetRehookIntervalSec,
  motionConfig,
  resolveEditorialFormatPreset,
} from "@/config/motionConfig";
import { editorialFormatIdEnum } from "@/types";

describe("P10 — EXPLICATION_150S", () => {
  it("définit le preset 120–180 s en vox_classic avec re-accroche 30 s", () => {
    const preset = motionConfig.editorialFormatPresets.EXPLICATION_150S;
    assert.equal(preset.targetDurationSec, 150);
    assert.equal(preset.minDurationSec, 120);
    assert.equal(preset.maxDurationSec, 180);
    assert.equal(preset.defaultMotionPreset, "vox_classic");
    assert.equal(preset.rehookIntervalSec, 30);
    // Informatif uniquement : jamais un blocage d'export.
    assert.equal(preset.tiktokRewardsMinDurationSec, 60);
    assert.equal(preset.maxWordsPerSegment, 24);
  });

  it("ne modifie pas ACTU_65S (65 s, plafond dur 75 s)", () => {
    const preset = motionConfig.editorialFormatPresets.ACTU_65S;
    assert.equal(preset.targetDurationSec, 65);
    assert.equal(preset.minDurationSec, 60);
    assert.equal(preset.maxDurationSec, 75);
    assert.equal(preset.hardCeilingSec, 75);
  });

  it("resolveEditorialFormatPreset retourne le preset demandé", () => {
    const preset = resolveEditorialFormatPreset("EXPLICATION_150S");
    assert.equal(preset.id, "EXPLICATION_150S");
    assert.equal(preset.targetDurationSec, 150);
    assert.equal(resolveEditorialFormatPreset("ACTU_60S").targetDurationSec, 60);
    assert.equal(resolveEditorialFormatPreset("LE_JOUR_EN_CLAIR").targetDurationSec, 105);
  });

  it("resolveEditorialFormatPreset replie sur ACTU_65S pour un identifiant inconnu", () => {
    assert.equal(resolveEditorialFormatPreset("INCONNU").id, "ACTU_65S");
    assert.equal(resolveEditorialFormatPreset(undefined).id, "ACTU_65S");
    assert.equal(resolveEditorialFormatPreset("  ").id, "ACTU_65S");
  });

  it("getPresetRehookIntervalSec : 30 s pour EXPLICATION_150S, undefined sinon", () => {
    assert.equal(getPresetRehookIntervalSec("EXPLICATION_150S"), 30);
    assert.equal(
      getPresetRehookIntervalSec(motionConfig.editorialFormatPresets.EXPLICATION_150S),
      30
    );
    assert.equal(getPresetRehookIntervalSec("ACTU_65S"), undefined);
    assert.equal(getPresetRehookIntervalSec(undefined), undefined);
  });

  it("editorialFormatIdEnum accepte EXPLICATION_150S et ACTU_65S", () => {
    assert.equal(editorialFormatIdEnum.safeParse("EXPLICATION_150S").success, true);
    assert.equal(editorialFormatIdEnum.safeParse("ACTU_65S").success, true);
    assert.equal(editorialFormatIdEnum.safeParse("ACTU_60S").success, true);
    assert.equal(editorialFormatIdEnum.safeParse("INCONNU").success, false);
  });
});
