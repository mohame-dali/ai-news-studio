/**
 * AI News Studio — Tests P8 : variété des familles de mise en scène dans
 * l'audit de réalisation (`broadcastCraftAudit.ts`).
 *
 * Depuis 69836d38, la mise en page de l'édition est autoritaire pour tous
 * les `visualType` : l'audit ne prédit plus la mise en page. Le contrôle
 * P8 porte sur l'alternance des familles de mise en scène (« graphique »
 * vs « documentaire »), pas sur la mise en page.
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

describe("P8 — variété des familles de mise en scène", () => {
  it("signale deux plans consécutifs de la même famille de mise en scène", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("map", 3), beat("map", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousStagingRun, true);
    assert.equal(report.directing.maxConsecutiveSameStaging, 2);
    assert.equal(report.directing.repeatedStagingFamily, "graphique");
    assert.ok(
      report.directives.some((d) => d.message.includes("famille de mise en scène")),
      "aucun avertissement de famille de mise en scène émis"
    );
  });

  it("signale une famille de mise en scène persistante plus de 5 s dans les 15 premières secondes", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("quote_card", 6), beat("documentary", 3)],
    });
    assert.equal(report.directing.longStagingRunInFirst15Sec, true);
    assert.equal(report.directing.longStagingRunType, "graphique");
  });

  it("ne signale rien quand les familles de mise en scène alternent", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [
        beat("map", 3),
        beat("documentary", 3),
        beat("quote_card", 3),
        beat("documentary", 3),
      ],
    });
    assert.equal(report.directing.monotonousStagingRun, false);
    assert.equal(report.directing.longStagingRunInFirst15Sec, false);
  });

  it("signale deux plans documentaires consécutifs, quelle que soit l'édition", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("documentary", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousStagingRun, true);
    assert.equal(report.directing.repeatedStagingFamily, "documentaire");
  });

  it("ne prédit plus de mise en page : un plan carte en édition broadcast-split n'est pas classic-bottom", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("map", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousStagingRun, false);
    assert.equal("repeatedLayoutType" in report.directing, false);
    assert.equal("monotonousLayoutRun" in report.directing, false);
    assert.equal("longLayoutRunInFirst15Sec" in report.directing, false);
    assert.ok(
      report.directives.every(
        (d) => !d.message.includes("mise en page") && !d.message.includes("classic-bottom") && !d.message.includes("plein écran")
      ),
      "l'audit prédit encore une mise en page"
    );
  });

  it("signale deux supports graphiques différents consécutifs (carte puis citation)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      visualSequence: [beat("map", 3), beat("quote_card", 3), beat("documentary", 3)],
    });
    assert.equal(report.directing.monotonousStagingRun, true);
    assert.equal(report.directing.maxConsecutiveSameStaging, 2);
    assert.equal(report.directing.repeatedStagingFamily, "graphique");
    assert.ok(
      report.directives.some((d) => d.message.includes("supports graphiques")),
      "la consigne ne recommande pas d'alterner supports graphiques et plans documentaires"
    );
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

describe("Audio QC — mesures loudnorm de l'export (qa-export)", () => {
  const audioQcDirectives = (report: ReturnType<typeof auditBroadcastCraft>) =>
    report.directives.filter((d) => d.message.includes("LUFS") || d.message.includes("dBTP"));

  it("n'émet aucune consigne audio quand audioQc est absent", () => {
    const report = auditBroadcastCraft({ spokenSlots: SLOTS });
    assert.equal(audioQcDirectives(report).length, 0);
  });

  it("n'émet rien à −14,0 LUFS (cible exacte)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { integratedLufs: -14 },
    });
    assert.equal(audioQcDirectives(report).length, 0);
  });

  it("signale un niveau trop fort (−12,5 LUFS)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { integratedLufs: -12.5 },
    });
    const found = audioQcDirectives(report);
    assert.equal(found.length, 1);
    assert.equal(found[0].category, "realisation");
    assert.equal(found[0].severity, "warning");
    assert.ok(found[0].message.includes("-12.5"), "valeur mesurée absente du message");
    assert.ok(found[0].message.includes("−14 LUFS"), "cible absente du message");
  });

  it("signale un niveau trop faible (−16,0 LUFS)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { integratedLufs: -16 },
    });
    const found = audioQcDirectives(report);
    assert.equal(found.length, 1);
    assert.ok(found[0].message.includes("-16"), "valeur mesurée absente du message");
  });

  it("signale une crête vraie au-dessus du plafond (−0,5 dBTP)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { truePeakDbtp: -0.5 },
    });
    const found = audioQcDirectives(report);
    assert.equal(found.length, 1);
    assert.equal(found[0].category, "realisation");
    assert.equal(found[0].severity, "warning");
    assert.ok(found[0].message.includes("-0.5"), "valeur mesurée absente du message");
    assert.ok(found[0].message.includes("−1 dBTP"), "plafond absent du message");
  });

  it("n'émet rien à −1,0 dBTP (plafond exact, ≤ −1 accepté)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { truePeakDbtp: -1 },
    });
    assert.equal(audioQcDirectives(report).length, 0);
  });

  it("émet deux consignes quand niveau et crête sont hors cible", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { integratedLufs: -12.5, truePeakDbtp: -0.5 },
    });
    const found = audioQcDirectives(report);
    assert.equal(found.length, 2);
    assert.ok(found.some((d) => d.message.includes("LUFS")), "consigne LUFS absente");
    assert.ok(found.some((d) => d.message.includes("dBTP")), "consigne dBTP absente");
  });

  it("ignore lra seul (accepté, sans consigne pour l'instant)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { lra: 8 },
    });
    assert.equal(audioQcDirectives(report).length, 0);
  });

  it("ignore un LUFS NaN (mesure indisponible, pas d'alerte)", () => {
    const report = auditBroadcastCraft({
      spokenSlots: SLOTS,
      audioQc: { integratedLufs: NaN },
    });
    assert.equal(audioQcDirectives(report).length, 0);
  });
});
