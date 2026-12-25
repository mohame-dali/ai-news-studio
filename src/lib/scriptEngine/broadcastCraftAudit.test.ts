/**
 * AI News Studio — Tests P8 : variété de mise en page dans l'audit de
 * réalisation (`broadcastCraftAudit.ts`).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/scriptEngine/broadcastCraftAudit.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditBroadcastCraft } from "./broadcastCraftAudit";

const SLOTS = [
  "Le fait du jour est confirmé par les sources officielles.",
  "La suite concerne les ménages et leur facture mensuelle.",
];

function beat(visualType: string, durationSec: number) {
  return { visualType, durationSec, wordCount: Math.round(durationSec * 2.5) };
}

describe("P8 — variété de mise en page", () => {
  it("signale deux plans consécutifs avec la même mise en page", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("map", 3), beat("map", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousLayoutRun, true);
    assert.equal(report.directing.maxConsecutiveSameLayout, 2);
    assert.equal(report.directing.repeatedLayoutType, "classic-bottom");
    assert.ok(
      report.directives.some((d) => d.message.includes("mise en page")),
      "aucun avertissement de mise en page émis"
    );
  });

  it("signale une mise en page persistante plus de 5 s dans les 15 premières secondes", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("quote_card", 6), beat("documentary", 3)],
    });
    assert.equal(report.directing.longLayoutRunInFirst15Sec, true);
    assert.equal(report.directing.longLayoutRunType, "classic-bottom");
  });

  it("ne signale rien quand les mises en page alternent", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [
        beat("map", 3),
        beat("documentary", 3),
        beat("quote_card", 3),
        beat("documentary", 3),
      ],
    });
    assert.equal(report.directing.monotonousLayoutRun, false);
    assert.equal(report.directing.longLayoutRunInFirst15Sec, false);
  });

  it("respecte la mise en page de l'édition pour les plans documentaires", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      editionLayoutMode: "classic-bottom",
      visualSequence: [beat("documentary", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousLayoutRun, true);
    assert.equal(report.directing.repeatedLayoutType, "classic-bottom");
  });
});

describe("P5 — débit TTS mesuré", () => {
  it("signale un plan au-delà de 150 mots/min mesurés", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [
        { visualType: "documentary", wordCount: 30, durationSec: 12, measuredDurationSec: 10, label: "Plan 1" },
      ],
    });
    assert.equal(report.directing.rushedBeatsCount, 1);
    assert.equal(report.directing.maxMeasuredWpm, 180);
    assert.ok(
      report.directives.some((d) => d.message.includes("150 mots/min")),
      "aucun avertissement de débit émis"
    );
  });

  it("ne signale rien à 150 mots/min ou moins", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [
        { visualType: "documentary", wordCount: 25, durationSec: 10, measuredDurationSec: 10 },
      ],
    });
    assert.equal(report.directing.rushedBeatsCount, 0);
    assert.equal(report.directing.maxMeasuredWpm, 150);
  });

  it("ignore les plans sans durée TTS mesurée", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("map", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.rushedBeatsCount, 0);
    assert.equal(report.directing.maxMeasuredWpm, undefined);
  });
});
