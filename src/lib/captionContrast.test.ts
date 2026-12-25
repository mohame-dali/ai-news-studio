/**
 * AI News Studio — Tests du contraste WCAG des sous-titres (P13).
 * Fonctions pures : aucun DOM, aucun accès réseau.
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CAPTION_CONTRAST_MIN_RATIO,
  buildCaptionContrastWarning,
  getCaptionContrastReport,
  getCaptionContrastWarning,
  getContrastRatio,
  parseCssColor,
  type CaptionContrastReport,
} from "./captionContrast";
import { resolveSubtitleLimits } from "../config/motionConfig";

describe("parseCssColor", () => {
  it("lit les hexadécimaux courts et longs", () => {
    assert.deepEqual(parseCssColor("#fff"), { r: 255, g: 255, b: 255 });
    assert.deepEqual(parseCssColor("#0B0F19"), { r: 11, g: 15, b: 25 });
  });

  it("lit rgb()/rgba() en composant l'alpha sur du blanc", () => {
    assert.deepEqual(parseCssColor("rgb(1, 2, 3)"), { r: 1, g: 2, b: 3 });
    assert.deepEqual(parseCssColor("rgba(0, 0, 0, 0)"), { r: 255, g: 255, b: 255 });
  });

  it("retourne null pour une valeur illisible", () => {
    assert.equal(parseCssColor("pas-une-couleur"), null);
    assert.equal(parseCssColor(null), null);
    assert.equal(parseCssColor(""), null);
  });
});

describe("getContrastRatio (WCAG)", () => {
  it("noir sur blanc vaut 21:1", () => {
    assert.equal(getContrastRatio("#000000", "#ffffff"), 21);
  });

  it("une couleur sur elle-même vaut 1:1", () => {
    assert.equal(getContrastRatio("#3323C4", "#3323C4"), 1);
  });

  it("l'ordre avant-plan / arrière-plan n'a pas d'importance", () => {
    assert.equal(
      getContrastRatio("#ffffff", "#000000"),
      getContrastRatio("#000000", "#ffffff")
    );
  });

  it("un gris moyen sur blanc est sous le seuil AA", () => {
    const ratio = getContrastRatio("#777777", "#ffffff");
    assert.ok(ratio !== null && ratio < CAPTION_CONTRAST_MIN_RATIO);
  });

  it("retourne null si une couleur est illisible", () => {
    assert.equal(getContrastRatio("#ffffff", "inconnue"), null);
  });
});

describe("getCaptionContrastReport", () => {
  it("les quatre presets du studio respectent WCAG AA (4,5:1)", () => {
    for (const preset of ["le-jour-en-clair", "e24-modern", "vox_classic", "vox_modern"] as const) {
      const report = getCaptionContrastReport(preset);
      assert.equal(report.passes, true, preset);
      assert.ok(
        report.minRatio !== null && report.minRatio >= CAPTION_CONTRAST_MIN_RATIO,
        preset
      );
      assert.equal(getCaptionContrastWarning(preset), null);
    }
  });

  it("un preset inconnu retombe sur le preset par défaut", () => {
    assert.equal(getCaptionContrastReport("inexistant").presetId, "le-jour-en-clair");
    assert.equal(getCaptionContrastReport().presetId, "le-jour-en-clair");
  });
});

describe("buildCaptionContrastWarning", () => {
  it("formule un avertissement français non bloquant pour un rapport en échec", () => {
    const failing: CaptionContrastReport = {
      presetId: "e24-modern",
      presetLabel: "E24 Modern (Éditorial)",
      pairs: [
        {
          label: "Texte / fond du cartouche",
          foreground: "#777777",
          background: "#ffffff",
          ratio: getContrastRatio("#777777", "#ffffff"),
          passes: false,
        },
      ],
      minRatio: getContrastRatio("#777777", "#ffffff"),
      passes: false,
    };
    const warning = buildCaptionContrastWarning(failing);
    assert.ok(warning !== null);
    assert.match(warning, /4,5:1/);
    assert.match(warning, /illisible en sourdine/);
    assert.match(warning, /l'export reste autorisé/);
  });

  it("retourne null quand le rapport est conforme", () => {
    assert.equal(buildCaptionContrastWarning(getCaptionContrastReport("vox_classic")), null);
  });
});

describe("resolveSubtitleLimits (P13)", () => {
  it("les valeurs par preset priment sur les globales", () => {
    assert.deepEqual(resolveSubtitleLimits("e24-modern"), { maxLines: 5, maxCharsPerLine: 26 });
    assert.deepEqual(resolveSubtitleLimits("vox_classic"), { maxLines: 2, maxCharsPerLine: 50 });
    assert.deepEqual(resolveSubtitleLimits("vox_modern"), { maxLines: 2, maxCharsPerLine: 45 });
    // le-jour-en-clair définit maxCharsPerLine à 2x la globale (60) :
    // valeur du preset, conservée telle quelle par le résolveur.
    assert.deepEqual(resolveSubtitleLimits("le-jour-en-clair"), { maxLines: 2, maxCharsPerLine: 60 });
  });

  it("un preset inconnu retombe sur le preset par défaut (le-jour-en-clair)", () => {
    // resolveEditorialStylePresetId renvoie le preset par défaut pour un
    // identifiant inconnu : on obtient donc ses valeurs (2 / 60), pas les
    // globales. Les globales ne servent que si un preset ne définit pas de
    // valeur finie (cas non atteignable via l'API publique actuelle).
    assert.deepEqual(resolveSubtitleLimits("inexistant"), { maxLines: 2, maxCharsPerLine: 60 });
    assert.deepEqual(resolveSubtitleLimits(), { maxLines: 2, maxCharsPerLine: 60 });
  });
});

