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

describe("P7 — verrouillage SEO et rappel de l'accroche", () => {
  const HOOK = "Pourquoi le prix du pain augmente-t-il ?";
  const BODY = "Les ménages paient leur facture chaque mois.";

  it("signale un plan qui répète l'accroche mot pour mot", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [HOOK, BODY, HOOK],
      hookText: HOOK,
      closingText: "Le prix du pain restera donc sous surveillance.",
    });
    assert.equal(report.directing.repeatedHookBeat, true);
    assert.ok(
      report.directives.some((d) => d.message.includes("mot pour mot")),
      "aucun avertissement de répétition émis"
    );
  });

  it("ne signale rien quand aucun plan ne répète l'accroche", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [HOOK, BODY, "Le prix du pain restera donc sous surveillance."],
      hookText: HOOK,
      closingText: "Le prix du pain restera donc sous surveillance.",
    });
    assert.equal(report.directing.repeatedHookBeat, false);
  });

  it("signale une conclusion sans aucun mot porteur de l'accroche", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [HOOK, BODY],
      hookText: HOOK,
      closingText: "Merci d'avoir regardé cette vidéo, à demain.",
    });
    assert.equal(report.directing.missingHookCallback, true);
    assert.ok(
      report.directives.some((d) => d.message.includes("aucun mot porteur")),
      "aucun avertissement de rappel émis"
    );
  });

  it("ne signale rien quand la conclusion reprend un mot de l'accroche", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [HOOK, BODY],
      hookText: HOOK,
      closingText: "Le prix du pain restera donc sous surveillance.",
    });
    assert.equal(report.directing.missingHookCallback, false);
  });
});

describe("P10 — re-accroche (EXPLICATION_150S, 30 s)", () => {
  it("signale un intervalle sans re-accroche au-delà de 30 s", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      rehookIntervalSec: 30,
      visualSequence: [
        { ...beat("documentary", 5), role: "HOOK" },
        beat("documentary", 20),
        beat("documentary", 20),
      ],
    });
    assert.equal(report.directing.missingRehook, true);
    assert.equal(report.directing.maxHookGapSec, 45);
    assert.ok(
      report.directives.some((d) => d.message.includes("re-accroche")),
      "aucun avertissement de re-accroche émis"
    );
  });

  it("ne signale rien quand un RE_HOOK relance avant 30 s", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      rehookIntervalSec: 30,
      visualSequence: [
        { ...beat("documentary", 5), role: "HOOK" },
        beat("documentary", 20),
        { ...beat("documentary", 5), role: "RE_HOOK" },
        beat("documentary", 20),
      ],
    });
    assert.equal(report.directing.missingRehook, false);
    assert.equal(report.directing.maxHookGapSec, 25);
  });

  it("reste silencieux sans rehookIntervalSec ou sans rôle de plan", () => {
    const withoutInterval = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [
        { ...beat("documentary", 5), role: "HOOK" },
        beat("documentary", 40),
      ],
    });
    assert.equal(withoutInterval.directing.missingRehook, false);
    assert.equal(withoutInterval.directing.maxHookGapSec, undefined);

    const withoutRoles = auditBroadcastCraft({
      spokenSlots: SLOTS,
      rehookIntervalSec: 30,
      visualSequence: [beat("documentary", 5), beat("documentary", 40)],
    });
    assert.equal(withoutRoles.directing.missingRehook, false);
    assert.equal(withoutRoles.directing.maxHookGapSec, undefined);
  });
});
