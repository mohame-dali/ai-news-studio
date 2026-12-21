import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
  recomputeTabEditorialIntelligence,
} from "./editorialIntelligence";
import {
  applyFormatModePreferenceOnly,
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
  planTabFormatModeChange,
  regenerateTabScriptForFormat,
} from "./articleGenerator";
import { assembleDailyEdition } from "./editionBuilder";
import { buildDefaultConfig } from "./constants";
import {
  computeTabApprovalFingerprint,
  isTabApprovalValid,
} from "./scriptFingerprint";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "./storage";
import type { RankedNewsItem, SegmentType, Tab } from "@/types";

function makeSegment(id: string | number, text: string): SegmentType {
  return {
    id,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        who: "default",
        start: 0,
        end: 4,
        displayText: text,
      },
    ],
    start: 0,
    end: 4,
  };
}

async function withOfflineFetch<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("Offline test mode");
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("P3.2 Hybrid Editorial Format System", () => {
  test("1. Strong breaking news with limited evidence resolves to DAILY_NEWS with concise structure and no WHY_HOW padding", async () => {
    const dossier = buildTraceableResearchDossier({
      title: "Alerte : panne électrique majeure dans le centre de Lyon",
      content:
        "Une coupure d'électricité touche 12 000 foyers à Lyon depuis 8h15 ce jeudi. Enedis annonce que l'origine de l'incident reste indéterminée et qu'une enquête est en cours.",
      publisher: "AFP",
      facts: [
        {
          id: "fact-1",
          fact: "Une coupure d'électricité touche 12 000 foyers dans le centre de Lyon ce jeudi à 8h15.",
          who: "Enedis",
          number: "12 000",
          when: "jeudi 8h15",
          sourceTier: "independent_press",
        },
        {
          id: "fact-2",
          fact: "Selon Enedis, la cause de la panne reste indéterminée et les équipes interviennent sur place.",
          who: "Enedis",
          sourceTier: "independent_press",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { storyFormatMode: "AUTO" });
    const decision = reasoning.narrativePlan.formatDecision!;
    assert.equal(decision.recommendedFormat, "DAILY_NEWS");
    assert.equal(decision.resolvedFormat, "DAILY_NEWS");
    assert.equal(decision.selectedMode, "AUTO");
    assert.ok(reasoning.narrativePlan.beats.every((b) => b.role !== "WHY_HOW"));

    const generated = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: dossier.title,
          body: dossier.rawSourceText,
        },
        buildDefaultConfig("p32-breaking"),
        {
          storyFormatMode: "AUTO",
          overrideArticle: {
            title: dossier.title,
            publisher: "AFP",
            content: dossier.rawSourceText,
            extractionMethod: "manual",
            sourceTier: "independent_press",
          },
        }
      )
    );

    assert.equal(generated.storyFormatMode, "AUTO");
    assert.equal(generated.appliedStoryFormat, "DAILY_NEWS");
    assert.equal(generated.manuscript.meta.appliedStoryFormat, "DAILY_NEWS");
    assert.ok(generated.manuscript.segments.length >= 2 && generated.manuscript.segments.length <= 4);
    assert.ok(generated.manuscript.segments.every((s) => s.narrativeRole !== "WHY_HOW"));
  });

  test("2. Important economic story explaining mechanism with strong evidence resolves to EXPLAINER", async () => {
    const dossier = buildTraceableResearchDossier({
      title: "Livret A : pourquoi le taux baisse à 2,4 % au 1er février 2026",
      content:
        "La Banque de France abaisse le taux du Livret A à 2,4 % à partir du 1er février 2026. Cette révision découle de la formule de calcul indexée sur l'inflation hors tabac et les taux interbancaires. Environ 55 millions de détenteurs et les ménages épargnants sont concernés, tout comme le financement du logement social. Le prochain réexamen semestriel interviendra en août 2026.",
      publisher: "Banque de France",
      sourceTier: "official",
      facts: [
        {
          id: "fact-1",
          fact: "La Banque de France abaisse le taux du Livret A à 2,4 % à partir du 1er février 2026.",
          who: "Banque de France",
          number: "2,4 %",
          when: "1er février 2026",
          sourceTier: "official",
        },
        {
          id: "fact-2",
          fact: "Cette révision découle du mécanisme réglementaire indexé sur l'inflation hors tabac et les taux interbancaires.",
          who: "Banque de France",
          sourceTier: "official",
        },
        {
          id: "fact-3",
          fact: "Environ 55 millions de ménages épargnants sont directement concernés par cette baisse de rémunération.",
          number: "55 millions",
          sourceTier: "official",
        },
        {
          id: "fact-4",
          fact: "Le coût de financement des bailleurs sociaux diminue en parallèle grâce à ce barème.",
          sourceTier: "official",
        },
        {
          id: "fact-5",
          fact: "La prochaine révision semestrielle du taux interviendra en août 2026.",
          when: "août 2026",
          sourceTier: "official",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { storyFormatMode: "AUTO" });
    const decision = reasoning.narrativePlan.formatDecision!;
    assert.equal(decision.recommendedFormat, "EXPLAINER");
    assert.equal(decision.resolvedFormat, "EXPLAINER");
    assert.ok(decision.signals.verifiedCausalMechanisms >= 1);
    assert.ok(reasoning.narrativePlan.beats.some((b) => b.role === "WHY_HOW"));
    assert.ok(reasoning.narrativePlan.beats.some((b) => b.role === "CONCRETE_IMPACT"));
    assert.ok(reasoning.narrativePlan.beats.some((b) => b.role === "WHAT_HAPPENS_NEXT"));

    const generated = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: dossier.title,
          body: dossier.rawSourceText,
        },
        buildDefaultConfig("p32-econ"),
        {
          storyFormatMode: "AUTO",
          overrideArticle: {
            title: dossier.title,
            publisher: "Banque de France",
            content: dossier.rawSourceText,
            extractionMethod: "manual",
            sourceTier: "official",
          },
        }
      )
    );

    assert.equal(generated.appliedStoryFormat, "EXPLAINER");
    assert.ok(generated.manuscript.segments.some((s) => s.narrativeRole === "WHY_HOW"));
    assert.ok(generated.manuscript.segments.some((s) => s.narrativeRole === "CONCRETE_IMPACT"));
  });

  test("3. Social issue with multiple affected groups resolves to EXPLAINER highlighting impacted groups", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Réforme du remboursement des médicaments et des consultations en 2026",
      content:
        "Un décret publié par le ministère de la Santé modifie la prise en charge des soins courants à partir d'avril 2026. Ce mécanisme vise à réduire le déficit de l'Assurance maladie de 1,8 milliard d'euros.",
      publisher: "Ministère de la Santé",
      sourceTier: "official",
      facts: [
        {
          id: "fact-1",
          fact: "Le décret relève le ticket modérateur de 5 % sur les consultations médicales à partir d'avril 2026.",
          who: "Ministère de la Santé",
          number: "5 %",
          when: "avril 2026",
          sourceTier: "official",
        },
        {
          id: "fact-2",
          fact: "Cette mesure découle du projet de loi de financement de la Sécurité sociale pour contenir un déficit de 1,8 milliard d'euros.",
          number: "1,8 milliard d'euros",
          sourceTier: "official",
        },
        {
          id: "fact-3",
          fact: "Les patients et les ménages devront compter sur une hausse moyenne des cotisations des complémentaires santé.",
          sourceTier: "official",
        },
        {
          id: "fact-4",
          fact: "Les retraités aux revenus modestes bénéficient toutefois d'un plafond d'exonération maintenu par la convention.",
          sourceTier: "official",
        },
        {
          id: "fact-5",
          fact: "Une clause de revoyure est prévue à l'automne 2026 au Parlement.",
          when: "automne 2026",
          sourceTier: "official",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { storyFormatMode: "AUTO" });
    const decision = reasoning.narrativePlan.formatDecision!;
    assert.equal(decision.recommendedFormat, "EXPLAINER");
    assert.ok(decision.signals.affectedGroupsCount >= 2);
    assert.ok(reasoning.consequencesAndImpact.affectedGroups.length >= 2);
  });

  test("4. Conflicting sources & uncertain causality: cautious DAILY_NEWS when thin vs balanced EXPLAINER when rich", () => {
    // 4a. Thin breaking report with unknown/disputed cause -> DAILY_NEWS with cautious framing
    const thinUncertain = buildTraceableResearchDossier({
      title: "Incident ferroviaire sur la ligne Paris-Lyon : trafic interrompu",
      content:
        "Le trafic des TGV entre Paris et Lyon est interrompu ce matin. Les causes de l'avarie électrique restent inconnues et une enquête est en cours.",
      publisher: "SNCF",
      facts: [
        {
          id: "fact-1",
          fact: "Le trafic des TGV entre Paris et Lyon est interrompu depuis 7h00 ce matin.",
          who: "SNCF",
          when: "7h00",
        },
        {
          id: "fact-2",
          fact: "Les causes de l'incident technique restent inconnues à ce stade et une enquête est en cours.",
          who: "SNCF",
        },
      ],
    });

    const thinReasoning = analyzeEditorialResearch(thinUncertain, { storyFormatMode: "AUTO" });
    assert.equal(thinReasoning.narrativePlan.formatDecision?.recommendedFormat, "DAILY_NEWS");
    assert.ok(thinReasoning.causalAnalysis.unknownOrDisputedCauses.length >= 1);

    // 4b. Rich multi-source policy controversy with documented mechanism + contradiction -> EXPLAINER without causal overreach
    const richDisputed = buildTraceableResearchDossier({
      title: "Zone à faibles émissions : bilan contrasté après deux ans d'application",
      content:
        "Une étude publique évalue l'effet de la ZFE sur la qualité de l'air et les déplacements.",
      publisher: "Cerema",
      sourceTier: "official",
      facts: [
        {
          id: "fact-1",
          fact: "Les relevés officiels montrent une baisse de 14 % du dioxyde d'azote depuis l'entrée en vigueur du règlement ZFE.",
          number: "14 %",
          sourceTier: "official",
        },
        {
          id: "fact-2",
          fact: "Cette évolution coïncide avec le renouvellement du parc automobile, sans établir la part exacte liée à la ZFE seule.",
          epistemicStatus: "correlation",
          sourceTier: "official",
        },
        {
          id: "fact-3",
          fact: "Le dispositif repose sur les vignettes Crit'Air qui limitent la circulation des véhicules anciens.",
          sourceTier: "official",
        },
        {
          id: "fact-4",
          fact: "Les ménages modestes et les artisans sont directement concernés par les restrictions d'accès.",
          sourceTier: "independent_press",
        },
      ],
      youtubeDossier: {
        videoId: "yt-zfe",
        channelTitle: "Collectif Mobilité",
        watchUrl: "https://youtube.com/watch?v=yt-zfe",
        fullText: "Débat ZFE",
        reviewed: true,
        claims: [
          {
            id: "cl-contr",
            claimText: "Une association d'automobilistes conteste l'efficacité de la ZFE sur les particules fines.",
            speaker: "Association Mobilité",
            resolution: {
              status: "verified",
              materialToCentralClaim: true,
              contradictsVerifiedSource: true,
            },
          },
        ],
        claimsRequiringVerification: [],
        directQuotes: [],
        opinions: [],
      },
    });

    const richReasoning = analyzeEditorialResearch(richDisputed, { storyFormatMode: "AUTO" });
    assert.equal(richReasoning.narrativePlan.formatDecision?.recommendedFormat, "EXPLAINER");
    assert.ok(richReasoning.causalAnalysis.links.some((l) => l.status === "correlation"));
    assert.ok(richReasoning.uncertaintyAndNextSteps.contradictions.length >= 1);
  });

  test("5. High-importance story without deep mechanism/context stays DAILY_NEWS (not forced EXPLAINER)", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Visite officielle du Premier ministre à Bruxelles pour le sommet européen",
      content:
        "Le Premier ministre rencontre les dirigeants européens à Bruxelles ce jeudi 14 mai 2026 pour un sommet de deux jours. Quatre chefs de gouvernement participent aux entretiens diplomatiques. Aucun nouvel accord chiffré ni texte législatif n'a été publié à l'issue de la première journée.",
      publisher: "Matignon",
      sourceArticle: {
        title: "Visite officielle du Premier ministre à Bruxelles pour le sommet européen",
        publisher: "Matignon",
        content:
          "Le Premier ministre rencontre les dirigeants européens à Bruxelles ce jeudi 14 mai 2026 pour un sommet de deux jours.",
        importedAt: "2026-05-14T08:00:00Z",
        fetcherId: "rss",
        sourceTier: "official",
      },
      externalSources: [
        {
          id: "src-matignon",
          sourceKind: "official",
          title: "Communiqué Matignon",
          publisher: "Matignon",
        },
        {
          id: "src-afp",
          sourceKind: "press",
          title: "Dépêche sommet Bruxelles",
          publisher: "AFP",
        },
      ],
      facts: [
        {
          id: "fact-1",
          fact: "Le Premier ministre participe au sommet européen de Bruxelles ce jeudi 14 mai 2026 pour deux jours d'entretiens.",
          who: "Matignon",
          when: "14 mai 2026",
          sourceTier: "official",
        },
        {
          id: "fact-2",
          fact: "Quatre chefs de gouvernement tiennent des réunions bilatérales sur l'agenda diplomatique.",
          who: "Conseil européen",
          number: "4",
          sourceTier: "official",
        },
        {
          id: "fact-3",
          fact: "La délégation française a confirmé la tenue d'un point presse conjoint vendredi matin.",
          who: "Matignon",
          when: "vendredi matin",
          sourceTier: "official",
        },
        {
          id: "fact-4",
          fact: "Aucun communiqué final n'est encore publié à l'issue de la première séance.",
          sourceTier: "independent_press",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { storyFormatMode: "AUTO" });
    const decision = reasoning.narrativePlan.formatDecision!;
    assert.ok(decision.signals.storyImportance >= 50);
    assert.equal(decision.recommendedFormat, "DAILY_NEWS");
    assert.equal(decision.resolvedFormat, "DAILY_NEWS");
  });

  test("6. Manual format override (AUTO -> EXPLAINER / DAILY_NEWS) and return to AUTO preserve independent recommendation", async () => {
    const dossier = buildTraceableResearchDossier({
      title: "Alerte météo : vigilance orange vents violents sur 6 départements",
      content:
        "Météo-France place 6 départements de l'Ouest en vigilance orange pour vents violents ce vendredi jusqu'à minuit. Des rafales à 110 km/h sont attendues sur le littoral.",
      publisher: "Météo-France",
      sourceTier: "official",
      facts: [
        {
          id: "fact-1",
          fact: "Météo-France place 6 départements de l'Ouest en vigilance orange pour vents violents ce vendredi.",
          who: "Météo-France",
          number: "6",
          sourceTier: "official",
        },
        {
          id: "fact-2",
          fact: "Des rafales atteignant 110 km/h sont attendues sur le littoral jusqu'à minuit.",
          number: "110 km/h",
          sourceTier: "official",
        },
      ],
    });

    const forcedExplainer = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        { title: dossier.title, body: dossier.rawSourceText },
        buildDefaultConfig("p32-override"),
        {
          storyFormatMode: "EXPLAINER",
          overrideArticle: {
            title: dossier.title,
            publisher: "Météo-France",
            content: dossier.rawSourceText,
            extractionMethod: "manual",
            sourceTier: "official",
          },
        }
      )
    );

    const decision = forcedExplainer.editorialIntelligence?.reasoning.narrativePlan.formatDecision;
    assert.ok(decision);
    assert.equal(decision.selectedMode, "EXPLAINER");
    assert.equal(decision.recommendedFormat, "DAILY_NEWS");
    assert.equal(decision.resolvedFormat, "EXPLAINER");
    assert.equal(forcedExplainer.storyFormatMode, "EXPLAINER");
    assert.equal(forcedExplainer.appliedStoryFormat, "EXPLAINER");

    const draftTab: Tab = {
      storyId: "tab-override-1",
      articleUrl: "tab-override-1",
      manuscript: forcedExplainer.manuscript,
      originalArticle: forcedExplainer.sourceArticle,
      sourceMetadata: forcedExplainer.sourceMetadata,
      editorialIntelligence: forcedExplainer.editorialIntelligence,
      storyFormatMode: "EXPLAINER",
      appliedStoryFormat: "EXPLAINER",
      originalScriptSnapshot: forcedExplainer.manuscript.segments.map((s) => s.text || ""),
    };

    const planToAuto = planTabFormatModeChange(draftTab, "AUTO");
    assert.equal(planToAuto.recommendedFormat, "DAILY_NEWS");
    assert.equal(planToAuto.targetResolvedFormat, "DAILY_NEWS");
    assert.equal(planToAuto.wouldChangeStructure, true);

    const backToAuto = await withOfflineFetch(() =>
      regenerateTabScriptForFormat(draftTab, "AUTO")
    );
    assert.equal(backToAuto.storyFormatMode, "AUTO");
    assert.equal(backToAuto.appliedStoryFormat, "DAILY_NEWS");
    assert.equal(backToAuto.manuscript.meta.appliedStoryFormat, "DAILY_NEWS");
  });

  test("7. Manual edits are preserved unless confirmed, and preference-only updates keep existing approvals valid", async () => {
    const baseGenerated = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: "Tarif du gaz : hausse de 1,4 % en mars 2026",
          body: "La CRE publie un relèvement de 1,4 % du prix repère du gaz au 1er mars 2026 pour 10 millions de foyers.",
        },
        buildDefaultConfig("p32-manual"),
        {
          storyFormatMode: "AUTO",
          overrideArticle: {
            title: "Tarif du gaz : hausse de 1,4 % en mars 2026",
            publisher: "CRE",
            content:
              "La CRE publie un relèvement de 1,4 % du prix repère du gaz au 1er mars 2026 pour 10 millions de foyers. Cette hausse reflète le coût hivernal d'approvisionnement.",
            extractionMethod: "manual",
            sourceTier: "official",
          },
        }
      )
    );

    const cfg = buildDefaultConfig("p32-manual");
    const baseTab: Tab = {
      storyId: "tab-manual-1",
      articleUrl: "tab-manual-1",
      manuscript: baseGenerated.manuscript,
      originalArticle: baseGenerated.sourceArticle,
      sourceMetadata: baseGenerated.sourceMetadata,
      editorialIntelligence: baseGenerated.editorialIntelligence,
      storyFormatMode: baseGenerated.storyFormatMode,
      appliedStoryFormat: baseGenerated.appliedStoryFormat,
      originalScriptSnapshot: baseGenerated.manuscript.segments.map((s) => s.text || ""),
    };

    // Journalist edits segment 0 manually, then approves the story
    const editedSegments = baseTab.manuscript.segments.map((seg, idx) =>
      idx === 0
        ? {
            ...seg,
            text: "Le prix repère du gaz augmente de 1,4 % au 1er mars 2026 (retouche rédaction).",
          }
        : seg
    );
    const editedTab: Tab = {
      ...baseTab,
      manuscript: { ...baseTab.manuscript, segments: editedSegments },
    };
    const [approvedTab] = applyTabEditorialStatus([editedTab], "tab-manual-1", "approved", "Validé", undefined, {
      productionContext: cfg,
    });
    assert.equal(isTabApprovalValid(approvedTab, cfg).valid, true);

    const plan = planTabFormatModeChange(approvedTab, "EXPLAINER");
    assert.equal(plan.hasManualEdits, true);
    assert.equal(plan.requiresConfirmation, true);

    // Unconfirmed restructure MUST refuse to overwrite manual edits
    await assert.rejects(
      () => regenerateTabScriptForFormat(approvedTab, "EXPLAINER"),
      /retouches manuelles/i
    );

    // Preference-only preserves both the manually edited text AND the valid approval fingerprint
    const prefOnlyTab = applyFormatModePreferenceOnly(approvedTab, "EXPLAINER");
    assert.equal(prefOnlyTab.storyFormatMode, "EXPLAINER");
    assert.equal(prefOnlyTab.appliedStoryFormat, baseTab.appliedStoryFormat);
    assert.equal(
      prefOnlyTab.manuscript.segments[0].text,
      "Le prix repère du gaz augmente de 1,4 % au 1er mars 2026 (retouche rédaction)."
    );
    assert.equal(isTabApprovalValid(prefOnlyTab, cfg).valid, true);

    // Confirmed restructure rewrites the script and cleanly revokes stale approval
    const restructured = await withOfflineFetch(() =>
      regenerateTabScriptForFormat(approvedTab, "EXPLAINER", {
        confirmOverwriteManualEdits: true,
      })
    );
    assert.equal(restructured.storyFormatMode, "EXPLAINER");
    assert.equal(restructured.appliedStoryFormat, "EXPLAINER");
    assert.equal(restructured.editorialStatus, "script_generated");
    assert.equal(restructured.approvedFingerprint, undefined);
  });

  test("8. Daily edition (LE_JOUR_EN_CLAIR) assigns formats independently per story rather than by slot index", async () => {
    const stories: RankedNewsItem[] = [
      {
        // Index 0 (previously hardcoded deep-dive!): short breaking update -> MUST resolve DAILY_NEWS
        id: "st-breaking-1",
        title: "Alerte : fermeture temporaire de l'autoroute A7 après un accident",
        link: "https://example.org/a7",
        source: "Bison Futé",
        sourceId: "bison-fute",
        pubDate: "2026-05-10T07:30:00Z",
        region: "france",
        category: "france",
        relatedSources: [],
        sourceCount: 1,
        score: 9,
        reason: "Urgence trafic",
        isAiRanked: false,
        text:
          "L'autoroute A7 est fermée en direction de Marseille depuis 7h00 ce matin après un accident impliquant deux poids lourds près de Valence dans la Drôme. Une déviation locale est active et l'origine exacte de la collision reste en cours de vérification par les équipes d'intervention.",
      },
      {
        // Index 1: rich economic mechanism -> EXPLAINER
        id: "st-econ-2",
        title: "Électricité : pourquoi le tarif réglementé baisse de 15 % au 1er février",
        link: "https://example.org/elec",
        source: "CRE",
        sourceId: "cre",
        pubDate: "2026-05-10T06:00:00Z",
        region: "economie",
        category: "economie",
        relatedSources: [],
        sourceCount: 2,
        score: 8.8,
        reason: "Mécanisme énergie",
        isAiRanked: false,
        sourceTier: "official",
        text:
          "La Commission de régulation de l'énergie confirme une baisse de 15 % du tarif réglementé au 1er février. Cette diminution découle du recul des prix de gros sur le marché européen grâce à la hausse de la production nucléaire. Environ 20 millions de ménages abonnés au tarif bleu sont concernés par cette révision réglementaire. Les entreprises artisanales aux compteurs de faible puissance en bénéficient également. La prochaine révision semestrielle du barème interviendra en août.",
      },
      {
        // Index 2 (previously hardcoded flash!): rich social mechanism -> EXPLAINER
        id: "st-social-3",
        title: "Aide au logement : comment fonctionne la revalorisation de 3,1 % des APL",
        link: "https://example.org/apl",
        source: "Ministère du Logement",
        sourceId: "logement",
        pubDate: "2026-05-10T05:30:00Z",
        region: "france",
        category: "societe",
        relatedSources: [],
        sourceCount: 2,
        score: 8.5,
        reason: "Impact social",
        isAiRanked: false,
        sourceTier: "official",
        text:
          "Le barème des APL est revalorisé de 3,1 % à partir du 1er octobre pour 5,6 millions de ménages locataires. Cette revalorisation réglementaire découle du mécanisme légal d'indexation sur l'indice de référence des loyers publié par l'INSEE. Les étudiants boursiers et les familles modestes restent éligibles sans changement de plafond. Le versement automatique sera effectif dès l'échéance d'octobre.",
      },
    ];

    const edition = await withOfflineFetch(() =>
      assembleDailyEdition({
        stories,
        durationOption: "standard",
      })
    );

    assert.equal(edition.succeededCount, 3);
    assert.ok(edition.generationRecord);
    const tabs = edition.generationRecord.data;
    assert.equal(tabs[0].appliedStoryFormat, "DAILY_NEWS");
    assert.equal(tabs[1].appliedStoryFormat, "EXPLAINER");
    assert.equal(tabs[2].appliedStoryFormat, "EXPLAINER");
    assert.ok(tabs.every((t) => t.storyFormatMode === "AUTO"));
  });

  test("9. Backward compatibility: legacy tabs missing format metadata load cleanly without invalidating approval fingerprints", () => {
    const legacyTab: Tab = {
      storyId: "legacy-tab-1",
      articleUrl: "legacy-tab-1",
      manuscript: {
        meta: {
          title: "Budget 2026 : mesure adoptée",
          pubdate: "2026-01-15T10:00:00Z",
          byline: "Rédaction",
        },
        segments: [
          makeSegment(1, "Le Sénat adopte une hausse de 2 % des crédits universitaires."),
          makeSegment(2, "Environ 1,6 million d'étudiants sont concernés dès septembre 2026."),
        ],
      },
      originalArticle: {
        title: "Budget 2026 : mesure adoptée",
        publisher: "Sénat",
        content:
          "Le Sénat adopte une hausse de 2 % des crédits universitaires. Environ 1,6 million d'étudiants sont concernés dès septembre 2026.",
        importedAt: "2026-01-15T10:00:00Z",
        fetcherId: "rss",
      },
    };

    const cfg = buildDefaultConfig("legacy-proj");
    const preFingerprint = computeTabApprovalFingerprint(legacyTab, cfg);
    const [approvedLegacy] = applyTabEditorialStatus([legacyTab], "legacy-tab-1", "approved", "OK", undefined, {
      productionContext: cfg,
    });
    assert.equal(approvedLegacy.approvedFingerprint, preFingerprint);
    assert.equal(isTabApprovalValid(approvedLegacy, cfg).valid, true);

    // Diagnostic recomputation adds P3.1/P3.2 formatDecision inside editorialIntelligence only
    const recomputedIntelligence = recomputeTabEditorialIntelligence(approvedLegacy);
    assert.ok(recomputedIntelligence?.reasoning.narrativePlan.formatDecision);

    const hydratedLegacy: Tab = {
      ...approvedLegacy,
      editorialIntelligence: recomputedIntelligence,
    };
    assert.equal(isTabApprovalValid(hydratedLegacy, cfg).valid, true);
    const revalidation = revalidateApprovedTabs([hydratedLegacy], cfg);
    assert.equal(revalidation.invalidatedStories.length, 0);
    assert.equal(revalidation.tabs[0].editorialStatus, "approved");

    // And generateScriptFromCombinedResearch still handles legacy tabs cleanly
    assert.doesNotThrow(() => planTabFormatModeChange(legacyTab, "AUTO"));
  });

  test("10. Combined Research respects EXPLAINER vs DAILY_NEWS without forcing unsupported sections", async () => {
    const combinedTab: Tab = {
      storyId: "comb-p32-1",
      articleUrl: "comb-p32-1",
      durationOption: "standard",
      manuscript: {
        meta: {
          title: "Panne de signalisation sur le RER B : reprise progressive",
          pubdate: "2026-05-12T08:00:00Z",
          byline: "Rédaction",
        },
        segments: [],
      },
      externalSources: [
        {
          id: "ext-rer",
          sourceKind: "official",
          title: "Bulletin trafic RATP",
          publisher: "RATP",
          facts: [
            {
              fact: "Un défaut de signalisation perturbe le RER B entre Gare du Nord et Châtelet depuis 7h30.",
              when: "7h30",
            },
            {
              fact: "L'origine technique du dysfonctionnement reste en cours de diagnostic.",
            },
          ],
        },
      ],
    };

    const res = await withOfflineFetch(() =>
      generateScriptFromCombinedResearch(combinedTab, {
        storyFormatMode: "DAILY_NEWS",
      })
    );

    assert.equal(res.tab.storyFormatMode, "DAILY_NEWS");
    assert.equal(res.tab.appliedStoryFormat, "DAILY_NEWS");
    assert.ok(res.segments.every((s) => s.narrativeRole !== "WHY_HOW"));
  });
});
