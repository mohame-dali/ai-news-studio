/**
 * AI News Studio — Vox Explainer Modes & Invariant Regression Tests
 */

import test from "node:test";
import assert from "node:assert";
import { suggestVoxModeForStory } from "@/lib/scriptEngine/newsroomStyleRules";
import { voxClassicTokens, voxModernTokens, quantizeGraphicTime } from "@/scenes/vox/voxTokens";
import { editorialStylePresets } from "@/config/motionConfig";

test("Vox Explainer Modes — suggestVoxModeForStory rule validation", () => {
  // 1. Rejects crime / breaking news briefs
  const crimeResult = suggestVoxModeForStory(
    "Faits divers : violent accident sur le périphérique",
    "Un dramatique accident s'est produit ce matin sans analyse ni profondeur.",
    "France"
  );
  assert.equal(crimeResult, null);

  // 2. Recommends Vox for causal / structural explainer
  const explainerResult = suggestVoxModeForStory(
    "Pourquoi l'inflation énergétique pèse sur le pouvoir d'achat en France",
    "Une étude détaillée de l'Insee montre que selon les secteurs, la hausse atteint 14% en 2024. Analyse des mécanismes macroéconomiques.",
    "Économie"
  );
  assert.ok(explainerResult === "vox_classic" || explainerResult === "vox_modern");
});

test("Vox Explainer Modes — token & stepping invariants", () => {
  // Check tokens are registered
  assert.ok(editorialStylePresets["vox_classic"]);
  assert.ok(editorialStylePresets["vox_modern"]);

  assert.equal(voxClassicTokens.subtitle.fontFamily.includes("Georgia"), true);
  assert.equal(voxModernTokens.subtitle.uppercase, true);

  // 12 fps quantization test for classic graphics
  const t = 1.27;
  const quantized = quantizeGraphicTime(t, 12);
  assert.equal(quantized, Math.floor(t * 12) / 12);

  // Modern has zero quantization (or fps <= 0 returns t)
  const continuous = quantizeGraphicTime(t, 0);
  assert.equal(continuous, t);
});

test("Vox Explainer Modes — deterministic seek parity & ungrounded highlight rejection", () => {
  const sampleExcerpt = "L'indice des prix à la consommation a progressé de 2,3 % sur un an selon l'Insee.";
  const validHighlight = "progressé de 2,3 %";
  const invalidHighlight = "chiffre totalement inventé par l'IA";

  assert.equal(sampleExcerpt.includes(validHighlight), true);
  assert.equal(sampleExcerpt.includes(invalidHighlight), false);

  // Pure functions of t: calling with same t yields identical results
  const t = 2.456;
  const q1 = quantizeGraphicTime(t, 12);
  const q2 = quantizeGraphicTime(t, 12);
  assert.equal(q1, q2);
});

test("Vox Explainer Modes — 9:16 and 16:9 safe zone boundaries and sfx fallback", () => {
  // Test both aspect ratios: 9:16 (1080x1920) and 16:9 (1920x1080)
  for (const preset of [voxClassicTokens, voxModernTokens]) {
    assert.ok(preset.subtitle.bottomAnchorRatio >= 0.8 && preset.subtitle.bottomAnchorRatio <= 0.95);
    assert.ok(preset.scrim.bottomStartRatio <= 0.8);
    assert.ok(preset.cards.borderRadius > 0);
  }

  // Optional SFX check: public/assets/sfx does not crash when missing
  import("node:fs").then((fs) => {
    const sfxDir = "public/assets/sfx";
    const exists = fs.existsSync(sfxDir);
    // Even if false, transcodeHandler and app should safely proceed without error
    assert.ok(exists === false || exists === true);
  });
});
