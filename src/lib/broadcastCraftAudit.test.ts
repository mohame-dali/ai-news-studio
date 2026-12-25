import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  auditBroadcastCraft,
  splitFrenchBroadcastSentences,
} from "./scriptEngine/broadcastCraftAudit";
import {
  BROADCAST_WRITING_CORE_RULES,
  NEWSROOM_STYLE_PROFILES,
} from "./scriptEngine/newsroomStyleRules";
import {
  buildVisualSequenceFromSegments,
  evaluateScriptRichness,
  runPostPass2ScriptPipeline,
} from "./scriptEngine/scriptRichnessAdapter";
import type { FactLedgerResult } from "./scriptEngine/pass1FactLedger";
import type { BroadcastScriptResult } from "./scriptEngine/pass2BroadcastScript";

describe("broadcastCraftAudit — French newsroom craft standards", () => {
  it("passes a crisp vertical French script with zero directives", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [
        "Votre facture d'électricité grimpe dès lundi.",
        "Le tarif réglementé augmente de 4 %. Deux millions de ménages paient la hausse.",
        "Les familles chauffées à l'électrique subissent l'impact le plus fort dès le mois prochain.",
        "Un nouveau barème sera publié avant l'été.",
      ],
      hookText: "Votre facture d'électricité grimpe dès lundi.",
      closingText: "Un nouveau barème est publié avant l'été.",
      visualSequence: [
        { visualType: "kinetic_typography", durationSec: 3.2 },
        { visualType: "data_chart", durationSec: 4.0 },
        { visualType: "documentary", durationSec: 4.5 },
        { visualType: "quote_card", durationSec: 3.5 },
      ],
      profileId: "vox_modern",
    });

    assert.equal(report.oralWriting.shortSentenceRatio, 1);
    assert.equal(report.oralWriting.longSentencesCount, 0);
    assert.equal(report.oralWriting.passiveVoiceMatches.length, 0);
    assert.equal(report.oralWriting.bannedIntroHits.length, 0);
    assert.equal(report.oralWriting.bannedOutroHits.length, 0);
    assert.equal(report.humanAngle.hasConcreteHumanAnchor, true);
    assert.equal(report.humanAngle.institutionalOnlyRisk, false);
    assert.equal(report.directing.hookTooSlow, false);
    assert.equal(report.directing.monotonousVisualRun, false);
    assert.equal(report.directing.longStaticBeatsCount, 0);
    assert.equal(report.directing.weakOutroDetected, false);
    assert.equal(report.directives.length, 0);
  });

  it("flags stiff press-release French, passive voice, and institutional-only prose", () => {
    const stiffText =
      "Dans un contexte particulièrement tendu qui mobilise depuis plusieurs semaines les représentants du ministère et du gouvernement ainsi que les membres de la commission réunis autour d'un protocole officiel, un nouveau décret a été adopté par le parlement et il a été annoncé que les administrations publieront un rapport complémentaire.";

    const report = auditBroadcastCraft({
      spokenSlots: [stiffText],
      profileId: "neutre_jt",
    });

    assert.equal(report.oralWriting.shortSentenceRatio, 0);
    assert.equal(report.oralWriting.longSentencesCount, 1);
    assert.ok(report.oralWriting.passiveVoiceMatches.length >= 2);
    assert.equal(report.humanAngle.hasConcreteHumanAnchor, false);
    assert.equal(report.humanAngle.institutionalOnlyRisk, true);
    assert.ok(report.directives.some((d) => d.category === "oralite" && d.severity === "warning"));
    assert.ok(report.directives.some((d) => d.category === "humain" && d.severity === "warning"));
  });

  it("avoids false positives on active past-tense verbs and handles French abbreviations/decimals", () => {
    const sentences = splitFrenchBroadcastSentences(
      "M. Dupont est arrivé à 14 h. La croissance atteint 1.5 % selon Mme. Martin, etc. Le train est parti !"
    );
    assert.equal(sentences.length, 3);

    const report = auditBroadcastCraft({
      spokenSlots: [
        "Le ministre est arrivé ce matin. Le texte est devenu applicable pour les voyageurs.",
      ],
    });
    assert.equal(report.oralWriting.passiveVoiceMatches.length, 0);
    assert.equal(report.humanAngle.hasConcreteHumanAnchor, true);
  });

  it("detects banned intros, weak outros, slow hooks, visual monotony, and long static beats", () => {
    const report = auditBroadcastCraft({
      spokenSlots: [
        "Bonjour à tous, aujourd'hui nous allons voir en détail pourquoi cette mesure fiscale modifie l'équilibre global des finances.",
        "Voici les faits principaux.",
        "En conclusion, affaire à suivre.",
      ],
      visualSequence: [
        { visualType: "documentary", wordCount: 20 },
        { visualType: "documentary", wordCount: 10 },
        { visualType: "data_chart", wordCount: 8 },
      ],
      profileId: "economie_precise",
    });

    assert.ok(report.oralWriting.bannedIntroHits.includes("bonjour à tous"));
    assert.ok(report.oralWriting.bannedOutroHits.includes("en conclusion"));
    assert.equal(report.directing.hookTooSlow, true);
    assert.equal(report.directing.monotonousVisualRun, true);
    assert.equal(report.directing.repeatedVisualType, "documentary");
    assert.equal(report.directing.longStaticBeatsCount, 1);
    assert.equal(report.directing.weakOutroDetected, true);
  });

  it("handles empty inputs gracefully without NaN", () => {
    const report = auditBroadcastCraft({ spokenSlots: [] });
    assert.equal(report.oralWriting.totalSentences, 0);
    assert.equal(report.oralWriting.shortSentenceRatio, 0);
    assert.equal(report.oralWriting.avgSentenceWords, 0);
    assert.equal(report.directing.hookWordCount, 0);
    assert.equal(report.directing.hookEstimatedSec, 0);
    assert.equal(report.directing.maxConsecutiveSameVisual, 0);
  });

  it("populates aiSlopCatalog on all newsroom style profiles and exposes core craft rules", () => {
    for (const [id, spec] of Object.entries(NEWSROOM_STYLE_PROFILES)) {
      assert.ok(
        spec.aiSlopCatalog.length >= 10,
        `Expected populated aiSlopCatalog for profile ${id}`
      );
    }
    assert.ok(BROADCAST_WRITING_CORE_RULES.includes("écrire pour l'oreille"));
    assert.ok(BROADCAST_WRITING_CORE_RULES.includes("pattern interrupts"));
    assert.ok(BROADCAST_WRITING_CORE_RULES.includes("anti-climax outro"));
  });

  it("integrates with evaluateScriptRichness, buildVisualSequenceFromSegments, and runPostPass2ScriptPipeline", async () => {
    const visualSeq = buildVisualSequenceFromSegments([
      { type: "photo", text: "Le loyer baisse dans trois villes.", scene: { type: "big_number" } },
      { type: "photo", text: "Les étudiants gagnent 50 euros par mois.", audioDuration: 3.4 },
    ]);
    assert.equal(visualSeq[0].visualType, "big_number");
    assert.equal(visualSeq[1].visualType, "photo");
    assert.equal(visualSeq[1].durationSec, 3.4);

    const directReport = evaluateScriptRichness(
      {
        seg_0: "Le loyer baisse dans trois villes.",
        seg_1: "Les étudiants gagnent 50 euros par mois.",
      },
      { visualSequence: visualSeq }
    );
    assert.ok(directReport?.broadcastCraft);
    assert.equal(directReport.broadcastCraft.humanAngle.hasConcreteHumanAnchor, true);
    assert.equal(directReport.broadcastCraft.directing.monotonousVisualRun, false);

    const ledger: FactLedgerResult = {
      claims: [
        {
          id: "c1",
          text: "Le tarif du métro reste stable pour les usagers.",
          category: "confirmed_fact",
          sourceQuote: "Le tarif du métro reste stable.",
          confidence: 0.95,
        } as FactLedgerResult["claims"][number],
      ],
      entities: [],
      numbers: [],
      dates: [],
      warnings: [],
    };

    const script: BroadcastScriptResult = {
      hooks: [{ variant: "concrete_number_or_fact", text: "Votre ticket de métro ne bouge pas." }],
      selectedHookIndex: 0,
      beats: [
        {
          role: "WHAT_HAPPENED",
          onScreenHook: "TARIF GELÉ",
          spokenText: "Les usagers gardent le même tarif cet hiver.",
          usedClaimIds: ["c1"],
          visualCue: { subjectKeywords: ["metro"], visualType: "documentary" },
        },
        {
          role: "CLOSING",
          onScreenHook: "PROCHAINE ÉTAPE",
          spokenText: "La région réexamine la grille en juin.",
          usedClaimIds: ["c1"],
          visualCue: { subjectKeywords: ["calendrier"], visualType: "data_chart" },
        },
      ],
      closingSynthesis: "La région réexamine la grille en juin.",
    };

    const pipelineRes = await runPostPass2ScriptPipeline({
      title: "Tarif du métro",
      bodyContent: "Le tarif du métro reste stable pour les usagers.",
      ledger,
      script,
      flags: {
        enableRichnessDiagnostics: true,
        enablePass3bPolish: false,
        enableLanguageToolCheck: false,
        enableWikipediaContextEnrichment: false,
      },
    });

    const bc = pipelineRes.richnessReport?.broadcastCraft;
    assert.ok(bc);
    // Only spoken slots (hook + 2 beats + closing = 4 sentences), NOT the 2 onScreenHooks
    assert.equal(bc.oralWriting.totalSentences, 4);
    assert.equal(bc.humanAngle.hasConcreteHumanAnchor, true);
    assert.equal(bc.directing.monotonousVisualRun, false);
  });
});
