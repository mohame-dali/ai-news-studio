import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { describe } from "node:test";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
} from "./editorialIntelligence";
import {
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
} from "./articleGenerator";
import { assembleDailyEdition } from "./editionBuilder";
import { buildDefaultConfig } from "./constants";
import { getRenderedMedia } from "./renderedMedia";
import { routeSemanticSceneForSegment } from "./mediaFit";
import {
  computeTabApprovalFingerprint,
  isTabApprovalValid,
} from "./scriptFingerprint";
import { applyTabEditorialStatus } from "./storage";
import {
  attachAdvisoryVisualPlanToSegments,
  buildAffectedGroupsLayeredScene,
  buildComparisonWhiteboardScene,
  buildMultiStepCausalWhiteboardScene,
  buildSegmentVisualRequirement,
  buildStoryVisualPlan,
} from "./visualDirector";
import { resolveSceneFromSegment } from "@/scenes/registry";
import {
  layeredIllustrationSceneSchema,
  segmentVisualRequirementSchema,
  storyVisualPlanSchema,
  whiteboardSceneSchema,
  type EditorialCausalLink,
  type EditorialImpactedGroup,
  type RankedNewsItem,
  type SegmentType,
  type Tab,
  type TranscriptDossier,
} from "@/types";

function makeSegment(
  id: string | number,
  text: string,
  extra: Partial<SegmentType> = {}
): SegmentType {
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
    ...extra,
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

describe("P3.3-B1 Visual Requirement Planner & Editorial Scene Mapping", () => {
  test("1. Multi-step causal WhiteboardScene preserves epistemic labels for every causal link", () => {
    const links: EditorialCausalLink[] = [
      {
        label: "Hausse des coûts de gros",
        status: "official_explanation",
        mechanism: "Le régulateur relie la révision du barème aux prix de gros hivernaux.",
        supportingFactIds: ["fact-1"],
        sourceIds: ["src-1"],
        attributedTo: "CRE",
        isPlainExplanation: true,
      },
      {
        label: "Baisse de consommation",
        status: "correlation",
        mechanism: "Ce recul coïncide avec la sobriété énergétique des ménages.",
        supportingFactIds: ["fact-2"],
        sourceIds: ["src-1"],
        isPlainExplanation: true,
      },
      {
        label: "Effet sur les marges",
        status: "hypothesis",
        mechanism: "Des analystes estiment que les fournisseurs ajusteront leurs offres.",
        supportingFactIds: ["fact-3"],
        sourceIds: ["src-2"],
        attributedTo: "Observatoire Énergie",
        isPlainExplanation: true,
      },
    ];

    const scene = buildMultiStepCausalWhiteboardScene({
      title: "Comprendre le mécanisme tarifaire",
      causalLinks: links,
      unknownOrDisputedCauses: ["L'ampleur exacte sur les contrats fixes reste discutée."],
    });
    assert.ok(scene);
    whiteboardSceneSchema.parse(scene);
    assert.equal(scene.type, "whiteboard");
    assert.deepEqual(scene.sourceFactIds, ["fact-1", "fact-2", "fact-3"]);

    const labels = scene.elements.map((e) => e.label || "").join("\n");
    assert.ok(labels.includes("[Explication officielle]"));
    assert.ok(labels.includes("[Corrélation relevée]"));
    assert.ok(labels.includes("[Hypothèse avancée]"));
    assert.equal(labels.includes("[Fait confirmé]"), false);
    assert.equal(scene.callout?.term, "Zone d'incertitude");
  });

  test("2. Comparison WhiteboardScene and Affected-Groups LayeredIllustrationScene conform strictly to Zod schemas", () => {
    const comparison = buildComparisonWhiteboardScene({
      headline: "Annonce vs application",
      leftTitle: "Annonce",
      leftBody: "Le décret vise 1,8 milliard d'euros d'économies.",
      rightTitle: "Constat",
      rightBody: "La clause de revoyure est reportée à l'automne 2026.",
      callout: { term: "Écart vérifié", definition: "Calendrier confirmé au JO." },
      sourceFactIds: ["f-comp-1"],
    });
    whiteboardSceneSchema.parse(comparison);
    assert.equal(comparison.elements.filter((e) => e.kind === "box" || e.kind === "callout").length, 2);

    const groups: EditorialImpactedGroup[] = [
      {
        group: "Ménages locataires",
        impactType: "social",
        description: "Revalorisation de 3,1 % des aides au logement en octobre.",
        supported: true,
        figuresOrDates: ["3,1 %"],
        factIds: ["f-grp-1"],
        sourceIds: ["src-1"],
      },
      {
        group: "Collectivités locales",
        impactType: "institutional",
        description: "Adaptation des barèmes par les caisses publiques.",
        supported: true,
        figuresOrDates: ["octobre 2026"],
        factIds: ["f-grp-2"],
        sourceIds: ["src-1"],
      },
    ];

    const layered = buildAffectedGroupsLayeredScene({
      title: "Publics concernés",
      affectedGroups: groups,
      periodOrDate: "Octobre 2026",
    });
    assert.ok(layered);
    layeredIllustrationSceneSchema.parse(layered);
    assert.equal(layered.type, "layered-illustration");
    assert.ok(layered.layers.some((l) => l.shape === "silhouette" && l.id.includes("citoyens")));
    assert.ok(layered.layers.some((l) => l.shape === "silhouette" && l.id.includes("institution")));
    assert.ok(layered.layers.some((l) => l.shape === "badge"));
    assert.ok(layered.layers.some((l) => l.shape === "caption-tag"));
    assert.deepEqual(layered.sourceFactIds, ["f-grp-1", "f-grp-2"]);
  });

  test("3. DAILY_NEWS stays concise (no causal diagrams) while EXPLAINER plans diverse visual templates", () => {
    const dailyDossier = buildTraceableResearchDossier({
      title: "Incendie maîtrisé sur un entrepôt à Lyon",
      content: "Un incendie s'est déclaré à Lyon ce jeudi matin. Les pompiers indiquent que le feu est maîtrisé sans victime.",
      publisher: "AFP",
      facts: [
        { id: "f1", fact: "Un incendie s'est déclaré à Lyon jeudi matin sur un entrepôt.", where: "Lyon", when: "jeudi" },
        { id: "f2", fact: "Les pompiers ont maîtrisé le sinistre sans faire de blessé.", who: "Pompiers" },
      ],
    });
    const dailyReasoning = analyzeEditorialResearch(dailyDossier, { storyFormatMode: "DAILY_NEWS" });
    const dailySegs = [
      makeSegment("d-1", "Un incendie industriel a été maîtrisé à Lyon ce matin.", { slotType: "HOOK", narrativeRole: "HOOK" }),
      makeSegment("d-2", "Les secours confirment aucun blessé sur le site.", { slotType: "QUOI", narrativeRole: "WHAT_HAPPENED" }),
    ];
    const dailyPlan = buildStoryVisualPlan({
      segments: dailySegs,
      title: dailyDossier.title,
      facts: dailyDossier.facts,
      reasoning: dailyReasoning,
      storyFormat: "DAILY_NEWS",
    });
    storyVisualPlanSchema.parse(dailyPlan);
    assert.equal(dailyPlan.resolvedFormat, "DAILY_NEWS");
    assert.ok(dailyPlan.requirements.every((r) => r.visualIntent !== "causal_diagram"));
    assert.ok(dailyPlan.requirements.every((r) => r.suggestedSceneType !== "whiteboard"));

    const explainerDossier = buildTraceableResearchDossier({
      title: "Livret A : pourquoi le taux passe de 3 % à 2,4 % en février 2026",
      content:
        "La Banque de France abaisse le taux du Livret A de 3 % à 2,4 % le 1er février 2026. Ce mécanisme réglementaire résulte de la baisse de l'inflation et des taux interbancaires. Environ 55 millions d'épargnants et les bailleurs sociaux sont concernés.",
      publisher: "Banque de France",
      sourceTier: "official",
      facts: [
        { id: "e1", fact: "Le taux du Livret A était fixé à 3 % en 2024.", number: "3 %", when: "2024", sourceTier: "official" },
        { id: "e2", fact: "Le taux passe à 2,4 % au 1er février 2026.", number: "2,4 %", when: "1er février 2026", sourceTier: "official" },
        { id: "e3", fact: "Cette révision découle de la formule indexée sur l'inflation hors tabac.", sourceTier: "official" },
        { id: "e4", fact: "Ce recul résulte de la détente des taux interbancaires en Europe.", sourceTier: "official" },
        { id: "e5", fact: "55 millions de ménages épargnants sont directement concernés.", number: "55 millions", sourceTier: "official" },
      ],
    });
    const explainerReasoning = analyzeEditorialResearch(explainerDossier, { storyFormatMode: "EXPLAINER" });
    const explainerSegs = [
      makeSegment("e-1", "Pourquoi le taux du Livret A baisse-t-il au 1er février 2026 ?", { slotType: "HOOK", narrativeRole: "HOOK" }),
      makeSegment("e-2", "La Banque de France fixe le nouveau taux à 2,4 % contre 3 %.", { slotType: "QUOI", narrativeRole: "WHAT_HAPPENED", sourceFactIds: ["e1", "e2"] }),
      makeSegment("e-3", "Cette formule repose sur l'inflation et les taux interbancaires.", { slotType: "POURQUOI", narrativeRole: "WHY_HOW", sourceFactIds: ["e3", "e4"] }),
      makeSegment("e-4", "55 millions de détenteurs et les bailleurs sociaux sont concernés.", { slotType: "FRANCE", narrativeRole: "CONCRETE_IMPACT", sourceFactIds: ["e5"] }),
    ];
    const explainerPlan = buildStoryVisualPlan({
      segments: explainerSegs,
      title: explainerDossier.title,
      facts: explainerDossier.facts,
      reasoning: explainerReasoning,
      storyFormat: "EXPLAINER",
    });
    storyVisualPlanSchema.parse(explainerPlan);
    assert.equal(explainerPlan.resolvedFormat, "EXPLAINER");
    assert.ok(explainerPlan.diversitySummary.uniqueVisualTypes >= 3);
    assert.equal(explainerPlan.diversitySummary.consecutiveRepeatWarnings.length, 0);
    assert.ok(explainerPlan.requirements.some((r) => r.suggestedSceneType === "whiteboard"));
    assert.ok(
      explainerPlan.requirements.some(
        (r) => r.suggestedSceneType === "layered-illustration" || r.suggestedSceneType === "big-number"
      )
    );
  });

  test("4. Breaking limited updates block speculative causal diagrams and surface epistemic caution", () => {
    const breakingDossier = buildTraceableResearchDossier({
      title: "Alerte : panne électrique dans le centre de Lyon",
      content:
        "Une coupure d'électricité touche 12 000 foyers à Lyon depuis 8h15. Enedis précise que la cause reste indéterminée et qu'une enquête est en cours.",
      publisher: "AFP",
      facts: [
        { id: "b1", fact: "Une coupure d'électricité touche 12 000 foyers à Lyon depuis 8h15.", where: "Lyon", number: "12 000" },
        { id: "b2", fact: "La cause de la panne reste indéterminée selon Enedis.", who: "Enedis" },
      ],
    });
    const reasoning = analyzeEditorialResearch(breakingDossier, { storyFormatMode: "AUTO" });
    assert.equal(reasoning.narrativePlan.isBreakingLimitedUpdate, true);

    const req = buildSegmentVisualRequirement({
      segment: makeSegment(
        "brk-why",
        "Les causes exactes de la panne restent indéterminées à ce stade.",
        { slotType: "POURQUOI", narrativeRole: "WHY_HOW" }
      ),
      title: breakingDossier.title,
      facts: breakingDossier.facts,
      reasoning,
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: true,
    });

    segmentVisualRequirementSchema.parse(req);
    assert.equal(req.visualIntent, "epistemic_caution");
    assert.equal(req.epistemicStatus, "disputed_or_unknown");
    assert.ok(req.confidenceOrLimitations && req.confidenceOrLimitations.length > 10);

    const routed = routeSemanticSceneForSegment({
      caption: "Pourquoi cette panne s'est-elle produite ? Les causes restent inconnues.",
      facts: breakingDossier.facts,
      slotType: "POURQUOI",
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: true,
      unknownOrDisputedCauses: reasoning.causalAnalysis.unknownOrDisputedCauses,
    });
    assert.ok(routed);
    assert.notEqual(routed.type, "whiteboard");
  });

  test("5. Advisory planner never overwrites manual scene or validated media and records explicit conflicts", () => {
    const manualScene: SegmentType["scene"] = {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: "42 %",
    };
    const shadowedPhotoSeg = makeSegment(
      "conf-1",
      "Les faits se déroulent à Marseille devant le port.",
      {
        slotType: "QUOI",
        narrativeRole: "WHAT_HAPPENED",
        scene: manualScene,
        mainMedia: {
          type: "image",
          url: "https://cdn.example.org/marseille-port.jpg",
          license: "CC BY 4.0",
          licenseValidated: true,
          imageAsset: { id: "img-m-1", size: { width: 1200, height: 800 } },
        },
      }
    );
    const manualMediaSeg = makeSegment(
      "conf-2",
      "Le mécanisme repose sur deux hausses successives en 2024 et 2025.",
      {
        slotType: "POURQUOI",
        narrativeRole: "WHY_HOW",
        licenseValidated: true,
        mainMedia: {
          type: "image",
          url: "https://cdn.example.org/photo-validee.jpg",
          license: "CC BY 4.0",
          licenseValidated: true,
          imageAsset: { id: "img-v-2", size: { width: 1080, height: 1920 } },
        },
      }
    );

    const plan = buildStoryVisualPlan({
      segments: [shadowedPhotoSeg, manualMediaSeg],
      title: "Marseille · Port",
      storyFormat: "EXPLAINER",
      facts: [
        { id: "cf-1", fact: "En 2024, le trafic atteignait 10 millions de tonnes.", number: "10 millions", when: "2024" },
        { id: "cf-2", fact: "En 2025, le trafic atteint 12 millions de tonnes.", number: "12 millions", when: "2025" },
      ],
    });
    const attached = attachAdvisoryVisualPlanToSegments([shadowedPhotoSeg, manualMediaSeg], plan);

    assert.deepEqual(attached[0].scene, manualScene);
    assert.equal(attached[0].mainMedia?.url, "https://cdn.example.org/marseille-port.jpg");
    assert.equal(attached[0].visualRequirement?.conflict?.kind, "media_shadowed_by_scene");
    assert.equal(attached[0].visualRequirement?.advisoryOnly, true);

    assert.equal(attached[1].mainMedia?.url, "https://cdn.example.org/photo-validee.jpg");
    assert.equal(attached[1].licenseValidated, true);
    assert.equal(attached[1].visualRequirement?.conflict?.kind, "manual_media_differs");
    assert.ok(plan.diversitySummary.conflictsCount >= 2);
  });

  test("6. resolveSceneFromSegment forwards facts, title, and storyFormat through existing registry path", () => {
    const seg = makeSegment("reg-1", "Comparaison chiffrée des budgets 2024 et 2025.", {
      slotType: "POURQUOI",
    });
    const resolved = resolveSceneFromSegment(seg, {
      cleanCaption: "Comparaison chiffrée des budgets 2024 et 2025.",
      hasRealExternalMedia: false,
      title: "Budget universitaire",
      storyFormat: "EXPLAINER",
      facts: [
        { id: "r1", fact: "En 2024, les crédits s'élevaient à 14 milliards d'euros.", number: "14 milliards d'euros", when: "2024" },
        { id: "r2", fact: "En 2025, les crédits atteignent 16 milliards d'euros.", number: "16 milliards d'euros", when: "2025" },
      ],
    });
    assert.ok(resolved);
    assert.equal(resolved.type, "d3-chart");
  });

  test("7. Standard, LE_JOUR_EN_CLAIR, and assembleDailyEdition populate independent per-story visualPlans", async () => {
    const single = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: "Livret A : baisse du taux à 2,4 % en février 2026",
          body: "La Banque de France annonce la baisse du Livret A à 2,4 % le 1er février 2026. Ce mécanisme découle du recul de l'inflation et des taux interbancaires. Environ 55 millions de ménages épargnants sont concernés.",
        },
        buildDefaultConfig("p33b1-single"),
        {
          editorialFormat: "LE_JOUR_EN_CLAIR",
          storyFormatMode: "AUTO",
          includeColdOpenHook: true,
        }
      )
    );

    assert.ok(single.visualPlan);
    storyVisualPlanSchema.parse(single.visualPlan);
    assert.equal(single.manuscript.meta.visualPlan?.resolvedFormat, single.appliedStoryFormat);
    assert.ok(single.manuscript.segments.every((s) => Boolean(s.visualRequirement?.advisoryOnly)));

    const stories: RankedNewsItem[] = [
      {
        id: "ed-brk-1",
        title: "Alerte : perturbation sur le réseau TGV Nord",
        link: "https://example.org/tgv",
        source: "SNCF",
        sourceId: "sncf",
        pubDate: "2026-05-10T07:00:00Z",
        region: "france",
        category: "france",
        relatedSources: [],
        sourceCount: 1,
        score: 9,
        reason: "Trafic",
        isAiRanked: false,
        text: "Le trafic des TGV Nord est fortement ralenti depuis 7h00 ce matin près de Lille à la suite d'une avarie de signalisation survenue sur la ligne à grande vitesse. La SNCF indique que des équipes techniques interviennent sur place et que l'origine exacte de l'incident reste en cours de vérification.",
      },
      {
        id: "ed-exp-2",
        title: "Électricité : pourquoi le tarif réglementé recule de 15 % au 1er février",
        link: "https://example.org/edf",
        source: "CRE",
        sourceId: "cre",
        pubDate: "2026-05-10T06:00:00Z",
        region: "economie",
        category: "economie",
        relatedSources: [],
        sourceCount: 2,
        score: 8.8,
        reason: "Économie",
        isAiRanked: false,
        sourceTier: "official",
        text: "La Commission de régulation de l'énergie abaisse le tarif réglementé de 15 % au 1er février. Cette baisse résulte du repli des prix de gros européens et de la reprise du parc nucléaire. Vingt millions de ménages abonnés en bénéficient ainsi que les artisans et petites entreprises.",
      },
    ];

    const edition = await withOfflineFetch(() =>
      assembleDailyEdition({ stories, durationOption: "standard" })
    );
    assert.equal(edition.succeededCount, 2);
    const tabs = edition.generationRecord!.data;
    assert.equal(tabs[0].visualPlan?.resolvedFormat, "DAILY_NEWS");
    assert.equal(tabs[1].visualPlan?.resolvedFormat, "EXPLAINER");
    assert.ok(tabs[0].manuscript.segments.every((s) => Boolean(s.visualRequirement)));
    assert.ok(tabs[1].manuscript.segments.every((s) => Boolean(s.visualRequirement)));
  });

  test("8. Combined Research does not shadow fetched documentary photo on QUOI with a placeholder scene", async () => {
    const dossier: TranscriptDossier = {
      videoId: "yt-p33b1-1",
      title: "Point budget",
      channelTitle: "Public Sénat",
      watchUrl: "https://youtube.com/watch?v=yt-p33b1-1",
      fullText: "L'exécutif confirme 12 milliards d'euros d'économies.",
      reviewed: true,
      claims: [
        {
          id: "c1",
          claimText: "Le gouvernement acte 12 milliards d'euros d'économies en 2026.",
          speaker: "Ministère des Finances",
          resolution: {
            status: "verified",
            materialToCentralClaim: true,
            contradictsVerifiedSource: false,
          },
        },
      ],
      claimsRequiringVerification: [],
      directQuotes: [
        { id: "q1", quote: "Chaque ministère réduira ses dépenses courantes.", speaker: "Ministre" },
      ],
      opinions: [],
    };

    const tab: Tab = {
      storyId: "comb-p33b1",
      articleUrl: "https://www.lemonde.fr/budget.html",
      originalArticle: {
        title: "Budget 2026 : 12 milliards d'euros d'économies en France",
        publisher: "Le Monde",
        content: "Le gouvernement annonce 12 milliards d'euros d'économies pour le budget 2026 à Paris.",
        importedAt: "2026-03-10T08:00:00Z",
        fetcherId: "web",
      },
      youtubeDossier: dossier,
      manuscript: { meta: { title: "Budget 2026" }, segments: [] },
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      if (urlStr.includes("/api/media/openverse")) {
        return new Response(
          JSON.stringify({
            success: true,
            items: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/test-bercy.jpg",
                title: "Bercy Paris économie budget 2026",
                description: "Ministère des Finances Paris budget 2026",
                author: "Studio Test",
                attribution: "Studio Test · CC BY 4.0",
                license: "CC BY 4.0",
                source: "Wikimedia Commons",
                provider: "wikimedia",
                width: 1080,
                height: 1920,
                editorialUseAllowed: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Offline test mode");
    }) as typeof fetch;

    try {
      const res = await generateScriptFromCombinedResearch(tab, { fetchMedia: true });
      assert.ok(res.visualPlan);
      storyVisualPlanSchema.parse(res.visualPlan);

      const quoiSeg = res.segments.find(
        (s) => s.slotType === "QUOI" && s.narrativeRole === "WHAT_HAPPENED"
      );
      assert.ok(quoiSeg);
      assert.equal(quoiSeg.mainMedia?.url, "https://upload.wikimedia.org/wikipedia/commons/test-bercy.jpg");
      assert.equal(quoiSeg.scene, undefined);
      const renderedMedia = getRenderedMedia(quoiSeg);
      assert.equal(renderedMedia.length, 1);
      assert.equal(renderedMedia[0].url, "https://upload.wikimedia.org/wikipedia/commons/test-bercy.jpg");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("9. Attaching advisory visualPlan and visualRequirement preserves existing v3 approval fingerprints", () => {
    const cfg = buildDefaultConfig("p33b1-fp");
    const baseTab: Tab = {
      storyId: "fp-tab-1",
      articleUrl: "fp-tab-1",
      manuscript: {
        meta: { title: "Sommet européen à Bruxelles", pubdate: "2026-05-10T09:00:00Z", byline: "AFP" },
        segments: [
          makeSegment("s-1", "Les dirigeants européens se réunissent à Bruxelles ce jeudi."),
        ],
      },
    };
    const fp = computeTabApprovalFingerprint(baseTab, cfg);
    const [approvedTab] = applyTabEditorialStatus([baseTab], "fp-tab-1", "approved", "OK", undefined, {
      productionContext: cfg,
    });
    assert.equal(approvedTab.approvedFingerprint, fp);
    assert.equal(isTabApprovalValid(approvedTab, cfg).valid, true);

    const plan = buildStoryVisualPlan({
      segments: approvedTab.manuscript.segments,
      title: approvedTab.manuscript.meta.title,
      storyFormat: "DAILY_NEWS",
    });
    const hydratedTab: Tab = {
      ...approvedTab,
      visualPlan: plan,
      manuscript: {
        ...approvedTab.manuscript,
        meta: { ...approvedTab.manuscript.meta, visualPlan: plan },
        segments: attachAdvisoryVisualPlanToSegments(approvedTab.manuscript.segments, plan),
      },
    };

    assert.equal(isTabApprovalValid(hydratedTab, cfg).valid, true);
    assert.equal(computeTabApprovalFingerprint(hydratedTab, cfg), fp);
  });

  test("10. visualDirector.ts remains strictly browser-safe without Node crypto/fs imports", () => {
    const sourceCode = fs
      .readFileSync(path.resolve(process.cwd(), "src/lib/visualDirector.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.equal(
      /node:crypto|node:fs|from\s+["'](?:crypto|fs|path)["']|require\(["'](?:node:)?(?:crypto|fs|path)["']\)/.test(
        sourceCode
      ),
      false
    );
  });
});
