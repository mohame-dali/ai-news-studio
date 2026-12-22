import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  analyzeEditorialResearch,
  buildEditorialIntelligenceBundle,
  buildTraceableResearchDossier,
  composeNaturalSpokenBeat,
  detectCrossBeatRepetition,
  evaluateEditorialValue,
  recomputeTabEditorialIntelligence,
  validateSynthesizedNarrative,
} from "./editorialIntelligence";
import { verifyScriptAgainstSource } from "./editorialVerifier";
import {
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
} from "./articleGenerator";
import { buildStoryTabFromResult } from "./editionBuilder";
import { buildDefaultConfig } from "./constants";
import {
  computeTabApprovalFingerprint,
  isTabApprovalValid,
} from "./scriptFingerprint";
import { invalidateSegmentAudioDuration } from "./manuscriptProcessor";
import type {
  RankedNewsItem,
  SegmentType,
  Tab,
  TranscriptDossier,
} from "@/types";

function makeSegment(id: string | number, text: string, sourceFactIds?: string[]): SegmentType {
  return {
    id,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    ...(sourceFactIds ? { sourceFactIds } : {}),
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

describe("P3.1 Editorial Intelligence Core Upgrade", () => {
  test("1. Economy / Public Finance: reasons Sections A-F, implementation gap, affected groups, and EXPLAINER hint", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Projet de loi de finances 2026 : hausse ciblée de la taxe sur les billets d'avion",
      publisher: "Ministère de l'Économie",
      pubdate: "2026-03-12T08:00:00Z",
      facts: [
        {
          fact: "Le projet de loi de finances 2026 augmente de 9 euros la taxe de solidarité sur les billets d'avion intérieurs à compter du 1er juillet 2026.",
          who: "Ministère de l'Économie",
          when: "1er juillet 2026",
          number: "9 euros",
        },
        {
          fact: "Cette mesure doit rapporter 450 millions d'euros au budget des transports ferroviaires selon Bercy.",
          who: "Bercy",
          number: "450 millions d'euros",
        },
        {
          fact: "Les compagnies aériennes expliquent que les voyageurs et les ménages supporteront cette hausse sur le prix final des billets.",
          who: "Fédération aérienne",
        },
        {
          fact: "Le décret d'application reste toutefois soumis au vote définitif du Sénat prévu en mai 2026.",
          when: "mai 2026",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { durationOption: "standard" });

    assert.equal(reasoning.centralStory.mostImportantFactId, "fact-1");
    assert.ok(reasoning.background.legalOrInstitutionalContext.length >= 1);
    assert.ok(reasoning.consequencesAndImpact.affectedGroups.length >= 1);
    assert.equal(reasoning.overlookedDimension.grounded, true);
    assert.equal(reasoning.overlookedDimension.angleType, "announcement_vs_implementation");
    assert.equal(reasoning.narrativePlan.recommendedFormatHint, "EXPLAINER");
    assert.ok(reasoning.narrativePlan.explanatoryPotential >= 60);
    assert.equal(reasoning.narrativePlan.hookAngles.length, 3);
    assert.ok(reasoning.selectedQuestions.some((q) => q.questionKey === "what_happens_next" && q.answered));
  });

  test("2. Employment / Economics: keeps correlation strictly distinct from confirmed causation and rejects causal overreach", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Télétravail et productivité dans les PME françaises",
      publisher: "DARES",
      facts: [
        {
          fact: "L'adoption du télétravail trois jours par semaine coïncide avec une hausse de 4 % du turnover dans les PME en 2025.",
          who: "DARES",
          when: "2025",
          number: "4 %",
        },
        {
          fact: "En parallèle, les salaires d'entrée ont progressé de 3,2 % dans le secteur numérique.",
          number: "3,2 %",
        },
        {
          fact: "Pour les salariés, la flexibilité reste le premier critère d'embauche selon l'enquête annuelle.",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier);
    assert.ok(reasoning.causalAnalysis.links.some((l) => l.status === "correlation"));
    assert.ok(reasoning.causalAnalysis.links.every((l) => l.status !== "confirmed_fact"));

    // An overreaching LLM draft claiming direct causation must be rejected
    const overreachingSegments = [
      makeSegment(1, "4 % de rotation du personnel dans les PME en 2025."),
      makeSegment(2, "Le télétravail est la cause directe de cette hausse des départs."),
    ];
    const validation = validateSynthesizedNarrative({
      segments: overreachingSegments,
      dossier,
      reasoning,
    });
    assert.equal(validation.valid, false);
    assert.ok(validation.issues.some((i) => i.includes("corrélation")));
  });

  test("3. Source hierarchy: prioritizes Official -> Verified Press -> RSS -> YouTube and excludes rejected/unverified claims", () => {
    const youtubeDossier: TranscriptDossier = {
      videoId: "yt-budget-99",
      channelTitle: "Décryptage Éco",
      watchUrl: "https://youtube.com/watch?v=yt-budget-99",
      fullText: "Extrait complet vérifié.",
      reviewed: true,
      claims: [
        {
          id: "c-verified",
          claimText: "Le déficit public a atteint 5,8 % du PIB en 2024 selon l'INSEE.",
          speaker: "Marc Lefèvre",
          resolution: {
            status: "verified",
            materialToCentralClaim: true,
            contradictsVerifiedSource: false,
          },
        },
        {
          id: "c-rejected",
          claimText: "La TVA passera automatiquement à 28 % dès janvier.",
          speaker: "Marc Lefèvre",
          resolution: {
            status: "rejected",
            materialToCentralClaim: true,
            contradictsVerifiedSource: true,
            reason: "Débunké par Bercy.",
          },
        },
        {
          id: "c-contradict",
          claimText: "La dette n'a pas augmenté en 2024.",
          speaker: "Marc Lefèvre",
          resolution: {
            status: "opinion_attributed",
            materialToCentralClaim: false,
            contradictsVerifiedSource: true,
          },
        },
      ],
      claimsRequiringVerification: [],
      directQuotes: [
        {
          quote: "Les collectivités locales attendent des précisions sur les dotations.",
          speaker: "Marc Lefèvre",
        },
      ],
      opinions: [],
    };

    const dossier = buildTraceableResearchDossier({
      title: "Comptes publics 2024 : les chiffres publiés",
      publisher: "Journal Économique",
      externalSources: [
        {
          id: "ext-rss",
          sourceKind: "rss",
          title: "Dépêche RSS Budget",
          publisher: "Fil Presse",
          facts: [{ fact: "La Cour des comptes examine l'exécution budgétaire 2024." }],
        },
        {
          id: "ext-insee",
          sourceKind: "official",
          title: "Comptes nationaux INSEE",
          publisher: "INSEE",
          facts: [{ fact: "Le déficit public s'établit à 5,8 % du PIB en 2024.", number: "5,8 %" }],
        },
      ],
      youtubeDossier,
    });

    assert.equal(dossier.sources[0].tier, "official");
    assert.equal(dossier.facts[0].sourceTier, "official");
    assert.ok(dossier.facts.every((f) => !f.fact.includes("28 %")));
    assert.equal(dossier.contradictions.length, 1);

    const reasoning = analyzeEditorialResearch(dossier);
    assert.ok(reasoning.uncertaintyAndNextSteps.contradictions.length >= 1);
  });

  test("4. Sensitive international event: stays neutral, respects unknown causes, avoids engagement questions and fabricated impact", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Incendie dans un entrepôt industriel à Hambourg : deux blessés hospitalisés",
      publisher: "Agence Presse",
      isSensitive: true,
      facts: [
        {
          fact: "Un incendie s'est déclaré mardi à 6 heures dans un entrepôt du port de Hambourg, faisant deux blessés légers.",
          where: "Hambourg",
          when: "mardi",
          number: "2 blessés",
        },
        {
          fact: "Les causes du sinistre restent inconnues à ce stade et une enquête est en cours.",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier);
    assert.ok(reasoning.causalAnalysis.unknownOrDisputedCauses.length >= 1);
    assert.ok(Boolean(reasoning.consequencesAndImpact.impactLimitationsNote));
    assert.equal(reasoning.consequencesAndImpact.affectedGroups.length, 0);
  });

  test("5. Short breaking update: distinguishes limited source depth without false failure penalties", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Trafic interrompu sur la ligne TGV Sud-Est",
      publisher: "SNCF Info",
      facts: [
        {
          fact: "La circulation des TGV est interrompue entre Lyon et Valence depuis 14 h 30 en raison d'une panne électrique.",
          where: "Lyon",
          number: "14 h 30",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier);
    assert.equal(reasoning.narrativePlan.isBreakingLimitedUpdate, true);
    assert.equal(reasoning.narrativePlan.recommendedFormatHint, "DAILY_NEWS");

    const value = evaluateEditorialValue({
      segments: [
        makeSegment(1, "Trafic TGV interrompu entre Lyon et Valence depuis 14 h 30.", ["fact-1"]),
      ],
      reasoning,
    });
    assert.equal(value.depthClassification, "short_update_limited_depth");
    assert.ok(value.warnings.some((w) => /Brève d'actualité courte/i.test(w)));
  });

  test("6. Editorial Value Layer: detects missing, unsupported, unnecessary, and repetitive beats across all 7 dimensions", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Revalorisation des retraites de base de 2,2 % au 1er janvier 2026",
      publisher: "Assurance Retraite",
      facts: [
        {
          fact: "Les pensions de retraite de base progressent de 2,2 % au 1er janvier 2026 selon la formule légale d'indexation sur l'inflation.",
          number: "2,2 %",
          when: "1er janvier 2026",
        },
        {
          fact: "Pour les 15 millions de retraités, cette hausse représente environ 30 euros par mois sur une pension moyenne.",
          number: "30 euros",
        },
      ],
    });
    const reasoning = analyzeEditorialResearch(dossier);

    const flawedSegments = [
      makeSegment(1, "Bonjour à tous, voici les 5 informations sur un choc massif sans précédent !"),
      makeSegment(2, "En effet, les pensions progressent de 12 % selon un expert."),
      makeSegment(3, "En effet, les pensions progressent de 12 % selon un expert."),
    ];

    const value = evaluateEditorialValue({
      segments: flawedSegments,
      reasoning,
      sourceArticle: {
        title: dossier.title,
        content: dossier.rawSourceText,
        importedAt: new Date().toISOString(),
        fetcherId: "test",
      },
    });

    assert.ok(value.findings.unsupportedInformation.length >= 1);
    assert.ok(value.findings.unnecessaryInformation.length >= 2);
    assert.ok(value.findings.repetitiveInformation.length >= 1);
    assert.ok(value.clarity < 75);
    assert.ok(value.evidenceQuality < 80);
  });

  test("7. French spoken composer & compound number verifier: clean multi-sentence pacing without filler and compound word accuracy", () => {
    const composed = composeNaturalSpokenBeat(
      [
        "Bonjour à tous, en effet, la taxe augmente de 9 euros le 1er juillet 2026.",
        "Par ailleurs, cette recette de 450 millions d'euros finance le rail.",
      ],
      40
    );
    assert.ok(!/bonjour|en effet|par ailleurs/i.test(composed));
    assert.ok(composed.includes("9 euros"));
    assert.ok(composed.includes("450 millions d'euros"));

    const reportOk = verifyScriptAgainstSource(
      [makeSegment(1, "Soixante-dix pour cent des communes ont voté le budget.")],
      {
        title: "Budgets locaux",
        content: "Selon le ministère, 70 % des communes ont adopté leur budget.",
        importedAt: new Date().toISOString(),
        fetcherId: "test",
      }
    );
    assert.equal(reportOk.totalAlerts, 0);

    const reportBad = verifyScriptAgainstSource(
      [makeSegment(1, "Quatre-vingt-douze communes refusent le texte.")],
      {
        title: "Budgets locaux",
        content: "Selon le ministère, 70 % des communes ont adopté leur budget.",
        importedAt: new Date().toISOString(),
        fetcherId: "test",
      }
    );
    assert.ok(reportBad.totalAlerts >= 1);
  });

  test("8. Cross-beat repetition detector catches duplicated beats without false positives on distinct facts", () => {
    const dupSegments = [
      makeSegment(1, "Le SMIC horaire brut augmente de 2 % au 1er novembre."),
      makeSegment(2, "Le SMIC horaire brut augmente de 2 % dès le 1er novembre."),
      makeSegment(3, "Cette hausse concerne 2,5 millions de salariés selon la DARES."),
    ];
    const reps = detectCrossBeatRepetition(dupSegments);
    assert.equal(reps.length, 1);
    assert.equal(reps[0].segmentIndexA, 0);
    assert.equal(reps[0].segmentIndexB, 1);
  });

  test("9. generateManuscriptFromInput integrates Ollama explanatory synthesis when reachable and stamps editorialIntelligence", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/ollama/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "jpacifico/chocolatine-2.1:q4_k_m" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/ollama/generate")) {
        const reqBody = typeof init?.body === "string" ? init.body : "";
        if (reqBody.includes("Extrais 5 à 8 faits")) {
          return new Response(
            JSON.stringify({
              response: JSON.stringify({
                facts: [
                  { fact: "La CRE confirme une baisse de 15 % du tarif réglementé au 1er février 2025.", who: "CRE", when: "1er février 2025", number: "15 %" },
                  { fact: "Cette diminution s'explique par le recul des prix de gros sur le marché européen.", who: "CRE" },
                  { fact: "La hausse de la production nucléaire a contribué à détendre les prix de gros.", who: "CRE" },
                  { fact: "Environ 20 millions de ménages abonnés au tarif bleu sont concernés par cette baisse.", number: "20 millions" },
                  { fact: "La prochaine révision semestrielle du tarif réglementé interviendra en août 2025.", when: "août 2025" },
                ],
              }),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            response: JSON.stringify({
              beats: [
                { role: "HOOK", text: "Votre facture d'électricité au tarif bleu recule de 15 %.", factIds: ["fact-1"] },
                { role: "WHAT_HAPPENED", text: "La Commission de régulation de l'énergie confirme cette diminution au 1er février 2025.", factIds: ["fact-1"] },
                { role: "WHY_HOW", text: "Les prix de gros sur le marché européen ont reculé avec la hausse de la production nucléaire.", factIds: ["fact-2", "fact-3"] },
                { role: "CONCRETE_IMPACT", text: "Environ 20 millions de ménages abonnés sont directement concernés.", factIds: ["fact-4"] },
                { role: "WHAT_HAPPENS_NEXT", text: "La prochaine révision semestrielle interviendra en août 2025.", factIds: ["fact-5"] },
              ],
              hookVariants: [
                "Votre facture d'électricité au tarif bleu recule de 15 %.",
                "20 millions de ménages concernés par une baisse de 15 % de leur facture.",
                "Pourquoi le tarif de l'électricité baisse de 15 % en février 2025 ?",
              ],
            }),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const res = await generateManuscriptFromInput(
        "manual",
        {
          title: "Tarif de l'électricité : baisse de 15 % en février 2025",
          body: "La Commission de régulation de l'énergie (CRE) confirme une baisse de 15 % du tarif réglementé au 1er février 2025. Cette diminution s'explique par le recul des prix de gros sur le marché européen et la hausse de la production nucléaire. Environ 20 millions de ménages abonnés au tarif bleu sont concernés par cette baisse de facture. La prochaine révision semestrielle interviendra en août 2025.",
        },
        buildDefaultConfig("editorial-fr"),
        {
          overrideArticle: {
            title: "Tarif de l'électricité : baisse de 15 % en février 2025",
            publisher: "CRE",
            content:
              "La Commission de régulation de l'énergie (CRE) confirme une baisse de 15 % du tarif réglementé au 1er février 2025. Cette diminution s'explique par le recul des prix de gros sur le marché européen et la hausse de la production nucléaire. Environ 20 millions de ménages abonnés au tarif bleu sont concernés par cette baisse de facture. La prochaine révision semestrielle interviendra en août 2025.",
            extractionMethod: "manual",
            sourceTier: "official",
          },
        }
      );

      assert.ok(res.editorialIntelligence);
      assert.equal(res.editorialIntelligence.generatorMode, "ollama");
      assert.equal(res.editorialIntelligence.fallbackUsed, false);
      assert.equal(res.manuscript.segments.length, 5);
      assert.ok(res.manuscript.segments[0].hookVariants?.length === 3);
      assert.ok(res.manuscript.segments.every((s) => Boolean(s.narrativeRole)));
      assert.ok(res.editorialIntelligence.valueAssessment.overallScore >= 65);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("10. Rejects hallucinated Ollama draft and transparently triggers deterministic fallback with reason", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/ollama/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "jpacifico/chocolatine-2.1:q4_k_m" }] }), { status: 200 });
      }
      if (url.includes("/api/ollama/generate")) {
        return new Response(
          JSON.stringify({
            response: JSON.stringify({
              beats: [
                { role: "HOOK", text: "La facture chute de 89 % dès demain selon notre enquête exclusive.", factIds: ["fact-1"] },
                { role: "WHAT_HAPPENED", text: "Tout le monde économise 9 999 euros par an.", factIds: ["fact-1"] },
                { role: "WHY_HOW", text: "Un décret secret entre en vigueur.", factIds: ["fact-2"] },
                { role: "CONCRETE_IMPACT", text: "Impact massif immédiat.", factIds: ["fact-3"] },
                { role: "WHAT_HAPPENS_NEXT", text: "Suite demain.", factIds: ["fact-3"] },
              ],
            }),
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const res = await generateManuscriptFromInput(
        "manual",
        {
          title: "Tarif du gaz : hausse modérée au 1er mars",
          body: "La CRE publie un relèvement de 1,4 % du prix repère du gaz au 1er mars 2026 pour les 10 millions de foyers concernés.",
        },
        buildDefaultConfig("editorial-fr"),
        {
          overrideArticle: {
            title: "Tarif du gaz : hausse modérée au 1er mars",
            publisher: "CRE",
            content:
              "La CRE publie un relèvement de 1,4 % du prix repère du gaz au 1er mars 2026 pour les 10 millions de foyers concernés. Cette évolution suit les coûts d'approvisionnement hivernaux.",
            extractionMethod: "manual",
          },
        }
      );

      assert.ok(res.editorialIntelligence);
      assert.equal(res.editorialIntelligence.generatorMode, "deterministic");
      assert.equal(res.editorialIntelligence.fallbackUsed, true);
      assert.ok(Boolean(res.editorialIntelligence.fallbackReason));
      const fullText = res.manuscript.segments.map((s) => s.text).join(" ");
      assert.ok(!fullText.includes("89 %"));
      assert.ok(!fullText.includes("9 999"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("11. Works 100% offline with deterministic fallback in both single-story and LE_JOUR_EN_CLAIR formats", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Network offline");
    }) as typeof fetch;

    try {
      const res = await generateManuscriptFromInput(
        "manual",
        {
          title: "Plan rail : 4 milliards d'euros pour les trains régionaux",
          body: "Le ministère des Transports débloque 4 milliards d'euros d'ici 2028 pour moderniser 12 lignes régionales. Les travaux visent à réduire les retards de 25 % pour 800 000 usagers quotidiens.",
        },
        buildDefaultConfig("editorial-fr"),
        {
          editorialFormat: "LE_JOUR_EN_CLAIR",
          pacingMode: "deep-dive",
          includeColdOpenHook: true,
          includePunchyClosing: true,
          overrideArticle: {
            title: "Plan rail : 4 milliards d'euros pour les trains régionaux",
            publisher: "Ministère des Transports",
            content:
              "Le ministère des Transports débloque 4 milliards d'euros d'ici 2028 pour moderniser 12 lignes régionales. Les travaux visent à réduire les retards de 25 % pour 800 000 usagers quotidiens. Un appel d'offres sera lancé en septembre 2026.",
            extractionMethod: "manual",
          },
        }
      );

      assert.ok(res.editorialIntelligence);
      assert.equal(res.editorialIntelligence.generatorMode, "deterministic");
      assert.equal(res.editorialIntelligence.fallbackUsed, true);

      const story: RankedNewsItem = {
        id: "st-1",
        title: "Plan rail : 4 milliards d'euros pour les trains régionaux",
        link: "https://example.org/rail",
        source: "Ministère des Transports",
        sourceId: "min-transports",
        pubDate: "2026-04-01T08:00:00Z",
        region: "france",
        category: "france",
        relatedSources: [],
        sourceCount: 1,
        score: 9,
        reason: "Plan rail",
        isAiRanked: false,
      };
      const builtTab = buildStoryTabFromResult(story, res, 0, "standard", "France");
      assert.ok(builtTab.editorialIntelligence);
      assert.equal(builtTab.editorialIntelligence.version, "p3.1");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("12. generateScriptFromCombinedResearch upgrades beats with P3.1 reasoning while keeping quote/vigilance/provenance contracts", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Ollama offline");
    }) as typeof fetch;

    try {
      const tab: Tab = {
        storyId: "comb-1",
        articleUrl: "comb-1",
        durationOption: "standard",
        manuscript: {
          meta: {
            title: "Réforme des aides au logement 2026",
            pubdate: "2026-05-01T10:00:00Z",
            byline: "Rédaction",
          },
          segments: [],
        },
        externalSources: [
          {
            id: "ext-1",
            sourceKind: "official",
            title: "Communiqué Logement",
            publisher: "Ministère du Logement",
            facts: [
              {
                fact: "Le barème des APL est ajusté de 3,1 % pour 5,6 millions de ménages locataires à partir d'octobre 2026.",
                number: "3,1 %",
                when: "octobre 2026",
              },
              {
                fact: "Cette indexation suit l'évolution de l'indice de référence des loyers publié par l'INSEE.",
              },
            ],
          },
        ],
        youtubeDossier: {
          videoId: "yt-apl-1",
          channelTitle: "Observatoire Logement",
          watchUrl: "https://youtube.com/watch?v=yt-apl-1",
          fullText: "Analyse complète.",
          reviewed: true,
          claims: [
            {
              id: "cl-1",
              claimText: "Les étudiants boursiers restent éligibles sans changement de plafond.",
              speaker: "Claire Martin",
              resolution: {
                status: "verified",
                materialToCentralClaim: true,
                contradictsVerifiedSource: false,
              },
            },
            {
              id: "cl-rej",
              claimText: "Les APL sont supprimées pour 45 % des locataires.",
              resolution: {
                status: "rejected",
                materialToCentralClaim: true,
                contradictsVerifiedSource: true,
              },
            },
          ],
          claimsRequiringVerification: [],
          directQuotes: [
            {
              quote: "L'indexation compense partiellement la hausse des loyers en zone tendue.",
              speaker: "Claire Martin",
            },
          ],
          opinions: [],
        },
      };

      const res = await generateScriptFromCombinedResearch(tab, { includeSpokenDisclaimer: true });
      assert.ok(res.segments.length >= 3 && res.segments.length <= 6);
      assert.equal(res.scriptProvenance.fingerprintAlgorithm, "fnv1a64");
      assert.equal(res.scriptProvenance.fallbackUsed, true);
      assert.ok((res.scriptProvenance.traceabilityCoverage ?? 0) >= 60);
      assert.ok(res.editorialIntelligence);
      assert.ok(!res.segments.map((s) => s.text).join(" ").includes("45 %"));
      const quotesSeg = res.segments.find((s) => /CITATIONS/i.test(s.slotLabel || ""));
      assert.ok(quotesSeg, "Expected CITATIONS segment by slotLabel");
      assert.match(quotesSeg.text || "", /^Selon\s+.+\s*:\s*«/i);
      assert.ok(res.segments.some((s) => /POINT DE VIGILANCE/i.test(s.slotLabel || "")));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("13. Manual edits invalidate segment audioDuration, revoke approval fingerprint, and recompute live editorial intelligence cleanly", () => {
    const seg1 = makeSegment(1, "La taxe augmente de 9 euros le 1er juillet 2026.");
    seg1.audioDuration = 4.2;
    seg1.audioAlignment = {
      source: "tts",
      audioDuration: 4.2,
      textDigest: "old",
    };

    const approvedTab: Tab = {
      storyId: "tab-app-1",
      articleUrl: "tab-app-1",
      editorialStatus: "approved",
      manuscript: {
        meta: {
          title: "Taxe transport 2026",
          pubdate: "2026-03-12T08:00:00Z",
          byline: "Rédaction",
        },
        segments: [seg1],
      },
      originalArticle: {
        title: "Taxe transport 2026",
        content: "La taxe augmente de 9 euros le 1er juillet 2026 pour financer le ferroviaire.",
        importedAt: "2026-03-12T08:00:00Z",
        fetcherId: "manual",
      },
    };

    const fp = computeTabApprovalFingerprint(approvedTab);
    approvedTab.approvedFingerprint = fp;
    approvedTab.approval = {
      approvedAt: "2026-03-12T09:00:00Z",
      approvedBy: "Rédacteur en chef",
      approvalFingerprint: fp,
    };

    assert.equal(isTabApprovalValid(approvedTab).valid, true);

    const invalidatedSeg = invalidateSegmentAudioDuration({
      ...seg1,
      text: "La taxe augmente de 50 % dès demain.",
      texts: [{ ...seg1.texts[0], text: "La taxe augmente de 50 % dès demain." }],
    });
    assert.equal(invalidatedSeg.audioDuration, undefined);
    assert.equal(invalidatedSeg.audioAlignment, undefined);

    const editedTab: Tab = {
      ...approvedTab,
      manuscript: {
        ...approvedTab.manuscript,
        segments: [invalidatedSeg],
      },
    };

    assert.equal(isTabApprovalValid(editedTab).valid, false);
    const liveBundle = recomputeTabEditorialIntelligence(editedTab);
    assert.ok(liveBundle);
    assert.ok(liveBundle.valueAssessment.findings.unsupportedInformation.some((msg) => msg.includes("50")));
  });

  test("14. Backward compatibility: legacy tabs without editorialIntelligence recompute gracefully without crashing", () => {
    const legacyTab: Tab = {
      storyId: "legacy-1",
      articleUrl: "legacy-1",
      manuscript: {
        meta: {
          title: "Ancien projet",
          pubdate: "2025-01-10T08:00:00Z",
          byline: "Rédaction",
        },
        segments: [makeSegment(1, "Information vérifiée d'archives sans champs P3.1.")],
      },
    };
    const res = recomputeTabEditorialIntelligence(legacyTab);
    assert.equal(res, undefined);

    const dossier = buildTraceableResearchDossier({
      title: "Ancien projet",
      facts: [{ fact: "Un ancien projet reste compatible sans champs sourceFactIds." }],
    });
    const bundle = buildEditorialIntelligenceBundle({
      dossier,
      segments: legacyTab.manuscript.segments,
      generatorMode: "deterministic",
      fallbackUsed: true,
    });
    assert.equal(bundle.version, "p3.1");
  });
});
