import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { buildDefaultConfig } from "@/lib/constants";
import {
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
} from "@/lib/articleGenerator";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
  cleanSpokenClause,
  composeNaturalSpokenBeat,
  detectCrossBeatRepetition,
  evaluateEditorialValue,
  validateSynthesizedNarrative,
} from "@/lib/editorialIntelligence";
import {
  isIntroductoryOrOrphanClause,
  splitFrenchSentences,
  trimFrenchSentenceSafely,
} from "@/lib/frenchSentenceUtils";
import {
  invalidateSegmentAudioDuration,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import {
  buildEstimatedAudioAlignment,
  isTimedWordsCompatibleWithText,
} from "@/lib/wordHighlight";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import {
  enforceMaxWordsPerSentence,
  sanitizeSpokenFrenchSentence,
} from "@/services/ollamaClient";
import type { ProcessedManuscript, SegmentType, Tab } from "@/types";

const originalFetch = globalThis.fetch;

function makeMockCanvasContext(): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return new Proxy(
    {
      canvas: { width: 1080, height: 1920 },
      measureText: (t: string) => ({ width: t.length * 14 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
    } as unknown as CanvasRenderingContext2D,
    {
      get(target, prop) {
        if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
        return noop;
      },
      set() {
        return true;
      },
    }
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("P3.1.1 — Targeted Stability Fixes", () => {
  it("1. Preserves complete French grammatical sentences and rejects introductory/dangling fragments", () => {
    const stubSamples = [
      "Concrètement. Les ménages paieront 12 euros de plus dès juillet.",
      "En pratique. La mesure s'applique à partir du 1er juillet 2026.",
      "Selon le ministère des Finances. La taxe finance le rail.",
      "Jeudi à Francfort. La BCE a maintenu ses taux directeurs à 2,5 %.",
    ];

    for (const sample of stubSamples) {
      const split = splitFrenchSentences(sample);
      assert.equal(split.length, 1, `Expected repaired single sentence for: ${sample}`);
      assert.equal(isIntroductoryOrOrphanClause(split[0]), false);
    }

    const ordinalTrim = trimFrenchSentenceSafely(
      "Le décret entre en vigueur à partir du 1er juillet 2026 pour l'ensemble des foyers.",
      12
    );
    assert.ok(!ordinalTrim.endsWith("1er."));
    assert.ok(ordinalTrim.includes("1er juillet 2026"));

    const composed = composeNaturalSpokenBeat(
      [
        "Concrètement, les ménages modestes recevront une aide de 150 euros à partir du 1er juillet 2026, selon le ministère des Finances.",
      ],
      18,
      { maxSentenceWords: 16 }
    );
    assert.ok(!/^(?:Concrètement|En pratique|Selon le ministère des Finances|Jeudi à Francfort)\.$/.test(composed));
    assert.ok(!composed.endsWith("1er."));

    const enforced = enforceMaxWordsPerSentence(
      [
        "En pratique, la facture recule de 15 % dès février 2026 pour 20 millions de foyers.",
        "Jeudi à Francfort, la BCE maintient ses taux à 2,5 %.",
      ],
      12
    );
    assert.ok(enforced.length === 2);
    assert.ok(enforced.every((line) => !isIntroductoryOrOrphanClause(line)));

    const percentHook = sanitizeSpokenFrenchSentence(
      "Votre facture d'électricité au tarif bleu recule de 15 %.",
      15
    );
    assert.equal(percentHook, "Votre facture d'électricité au tarif bleu recule de 15 %.");
    assert.equal(cleanSpokenClause("Concrètement."), "");
    assert.equal(cleanSpokenClause("Selon le ministère des Finances."), "");
  });

  it("2. Validates LE_JOUR_EN_CLAIR Ollama drafts with validateSynthesizedNarrative and falls back on correlation->causation upgrades or fabricated numbers", async () => {
    const correlationArticle =
      "Selon des analystes financiers, la hausse du pétrole coïncide avec un rebond des prix alimentaires en Europe. Aucune preuve directe n'établit pour l'heure un lien de causalité automatique. Le rapport trimestriel de la Commission européenne est attendu en juin 2026.";

    // Case A: Mock Ollama draft upgrades correlation into definitive causation
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/ollama/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "jpacifico/chocolatine-2.1:q4_k_m" }] }),
          { status: 200 }
        );
      }
      if (url.includes("/api/ollama/generate")) {
        const reqBody = typeof init?.body === "string" ? init.body : "";
        if (reqBody.includes("Extrais 5 à 8 faits")) {
          return new Response(
            JSON.stringify({
              response: JSON.stringify({
                facts: [
                  { fact: "La hausse du pétrole coïncide avec un rebond des prix alimentaires en Europe.", who: "Analystes" },
                  { fact: "Aucune preuve directe n'établit pour l'heure un lien de causalité automatique.", who: "Analystes" },
                  { fact: "Le rapport trimestriel de la Commission européenne est attendu en juin 2026.", who: "Commission européenne", when: "juin 2026" },
                ],
              }),
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            response: JSON.stringify({
              hook: "Le pétrole provoque directement une flambée des prix alimentaires en Europe.",
              hookVariants: [
                "Le pétrole provoque directement une flambée des prix alimentaires en Europe.",
                "Hausse du pétrole : quel lien avec les prix alimentaires ?",
                "La Commission européenne rend son rapport en juin 2026.",
              ],
              quoi: "La hausse du pétrole est la cause directe du rebond des prix alimentaires en Europe.",
              pourquoi: "Ce lien causal automatique explique l'ensemble de la hausse observée.",
              pourLaFrance: "Le rapport trimestriel de la Commission européenne est attendu en juin 2026.",
              closing: "Les conclusions officielles sont attendues en juin 2026.",
            }),
          }),
          { status: 200 }
        );
      }
      return new Response("", { status: 503 });
    }) as typeof fetch;

    const rejectedRes = await generateManuscriptFromInput(
      "manual",
      { title: "Pétrole et prix alimentaires en Europe", body: correlationArticle },
      buildDefaultConfig("p311-ljec-reject"),
      {
        editorialFormat: "LE_JOUR_EN_CLAIR",
        pacingMode: "deep-dive",
        includeColdOpenHook: true,
        includePunchyClosing: true,
        overrideArticle: {
          title: "Pétrole et prix alimentaires en Europe",
          publisher: "Observatoire Économie",
          content: correlationArticle,
          extractionMethod: "manual",
          sourceTier: "major-media",
        },
      }
    );

    assert.equal(rejectedRes.editorialIntelligence.generatorMode, "deterministic");
    assert.equal(rejectedRes.editorialIntelligence.fallbackUsed, true);
    assert.ok(
      rejectedRes.editorialIntelligence.fallbackReason?.includes("corrélation") ||
        rejectedRes.editorialIntelligence.fallbackReason?.includes("contrôle")
    );

    // Case B: Valid grounded LE_JOUR_EN_CLAIR Ollama draft passes validation
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/ollama/tags")) {
        return new Response(
          JSON.stringify({ models: [{ name: "jpacifico/chocolatine-2.1:q4_k_m" }] }),
          { status: 200 }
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
                  { fact: "Cette diminution découle du recul des prix de gros sur le marché européen.", who: "CRE" },
                  { fact: "Environ 20 millions de ménages abonnés sont concernés par cette baisse.", number: "20 millions" },
                  { fact: "La prochaine révision semestrielle interviendra en août 2025.", when: "août 2025" },
                ],
              }),
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            response: JSON.stringify({
              hook: "Votre tarif réglementé d'électricité baisse de 15 % au 1er février 2025.",
              hookVariants: [
                "Votre tarif réglementé d'électricité baisse de 15 % au 1er février 2025.",
                "20 millions de ménages concernés par une baisse de 15 % du tarif bleu.",
                "Pourquoi la CRE réduit le tarif réglementé de 15 % en février 2025 ?",
              ],
              quoi: "La CRE confirme une diminution du tarif bleu applicable dès février 2025.",
              pourquoi: "Cette diminution découle du recul des prix de gros sur le marché européen.",
              pourLaFrance: "Environ 20 millions de ménages abonnés en France sont concernés.",
              closing: "La prochaine révision semestrielle est prévue en août 2025.",
            }),
          }),
          { status: 200 }
        );
      }
      return new Response("", { status: 503 });
    }) as typeof fetch;

    const acceptedRes = await generateManuscriptFromInput(
      "manual",
      {
        title: "Tarif réglementé d'électricité : -15 %",
        body: "La CRE confirme une baisse de 15 % du tarif réglementé au 1er février 2025. Cette diminution découle du recul des prix de gros sur le marché européen. Environ 20 millions de ménages abonnés sont concernés par cette baisse. La prochaine révision semestrielle interviendra en août 2025.",
      },
      buildDefaultConfig("p311-ljec-ok"),
      {
        editorialFormat: "LE_JOUR_EN_CLAIR",
        pacingMode: "deep-dive",
        includeColdOpenHook: true,
        includePunchyClosing: true,
        overrideArticle: {
          title: "Tarif réglementé d'électricité : -15 %",
          publisher: "CRE",
          content:
            "La CRE confirme une baisse de 15 % du tarif réglementé au 1er février 2025. Cette diminution découle du recul des prix de gros sur le marché européen. Environ 20 millions de ménages abonnés sont concernés par cette baisse. La prochaine révision semestrielle interviendra en août 2025.",
          extractionMethod: "manual",
          sourceTier: "official",
        },
      }
    );

    assert.equal(acceptedRes.editorialIntelligence.generatorMode, "ollama");
    assert.equal(acceptedRes.editorialIntelligence.fallbackUsed, false);
  });

  it("3. Validates reviewed YouTube directQuotes cleanly, eliminates '».', excludes unreviewed quotes, and assigns genuine QUOTES/VIGILANCE provenance", async () => {
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;

    const baseArticle = {
      title: "Révision trimestrielle des APL au 1er avril 2026",
      publisher: "Ministère du Logement",
      content:
        "Les aides personnalisées au logement augmentent de 1,8 % au 1er avril 2026 pour 5,6 millions de ménages allocataires en France. Cette indexation est calculée sur l'évolution de l'indice de référence des loyers publié par l'INSEE. Selon une étude parlementaire, le reste à charge des locataires varie fortement selon les zones géographiques.",
      extractionMethod: "manual" as const,
      sourceTier: "official" as const,
      importedAt: new Date().toISOString(),
      fetcherId: "manual",
    };

    const tab: Tab = {
      storyId: "p311-apl",
      articleUrl: "p311-apl",
      durationOption: "standard",
      originalArticle: baseArticle,
      externalSources: [
        {
          id: "ext-1",
          sourceKind: "official",
          title: baseArticle.title,
          publisher: baseArticle.publisher,
          facts: [
            {
              fact: "Les aides personnalisées au logement augmentent de 1,8 % au 1er avril 2026 pour 5,6 millions de ménages allocataires en France.",
              number: "1,8 %",
              when: "1er avril 2026",
            },
            {
              fact: "Cette indexation est calculée sur l'évolution de l'indice de référence des loyers publié par l'INSEE.",
              who: "INSEE",
            },
            {
              fact: "Selon une étude parlementaire, le reste à charge des locataires varie fortement selon les zones géographiques.",
              who: "Parlement",
            },
          ],
        },
      ],
      youtubeDossier: {
        videoId: "yt-apl-p311",
        channelTitle: "Observatoire Logement",
        watchUrl: "https://youtube.com/watch?v=yt-apl-p311",
        fullText: "L'indexation compense partiellement la hausse des loyers en zone tendue.",
        reviewed: true,
        claims: [
          {
            id: "cl-1",
            claimText: "Les aides personnalisées au logement concernent 5,6 millions de ménages en France.",
            speaker: "Claire Martin",
            resolution: {
              status: "verified",
              materialToCentralClaim: true,
              contradictsVerifiedSource: false,
            },
          },
          {
            id: "cl-rej",
            claimText: "Les APL sont supprimées dès juillet.",
            speaker: "Rumeur",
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
        opinionClaims: [],
      },
      manuscript: { meta: { title: baseArticle.title }, segments: [], media: [] },
    };

    const res = await generateScriptFromCombinedResearch(tab, { fetchMedia: false, includeSpokenDisclaimer: true });
    const quoteSeg = res.segments.find((s) => s.narrativeRole === "QUOTES");
    const vigilanceSeg = res.segments.find((s) => s.narrativeRole === "VIGILANCE");

    assert.ok(quoteSeg);
    assert.ok(!quoteSeg.text.includes(". »."), "Must not produce duplicate '. ».'");
    assert.ok(!quoteSeg.text.includes("».."));
    assert.ok(quoteSeg.text.includes("« L'indexation compense partiellement la hausse des loyers en zone tendue »."));
    assert.ok((quoteSeg.sourceFactIds?.length || 0) > 0, "QUOTES should reference supporting fact IDs");

    assert.ok(vigilanceSeg);
    assert.deepEqual(vigilanceSeg.sourceFactIds, []);
    assert.equal(res.validationIssues, undefined);

    const hasQuoteWarning = res.editorialIntelligence.valueAssessment.warnings.some((w) =>
      w.toLowerCase().includes("ne correspond pas exactement")
    );
    assert.equal(hasQuoteWarning, false);

    // Unreviewed dossier must NOT promote YouTube quotes into validation context
    const unreviewedDossier = buildTraceableResearchDossier({
      title: baseArticle.title,
      publisher: baseArticle.publisher,
      sourceArticle: baseArticle,
      youtubeDossier: {
        ...tab.youtubeDossier!,
        reviewed: false,
      },
    });
    assert.equal(unreviewedDossier.directQuotes.length, 0);
    const unreviewedReasoning = analyzeEditorialResearch(unreviewedDossier);
    const fakeQuoteValidation = validateSynthesizedNarrative({
      segments: [quoteSeg],
      dossier: unreviewedDossier,
      reasoning: unreviewedReasoning,
    });
    assert.equal(fakeQuoteValidation.valid, false);

    // Question mark inside quote stays clean without extra trailing period
    const evalUnreviewed = evaluateEditorialValue({
      segments: [
        {
          id: "q-only",
          type: "segment",
          mood: "neutral",
          style: "middle",
          cameraMovement: "zoom-in",
          text: "Selon Claire Martin : « L'indexation compense partiellement la hausse des loyers en zone tendue ». ",
        },
      ],
      reasoning: unreviewedReasoning,
      sourceArticle: baseArticle,
    });
    assert.ok(evalUnreviewed.findings.unsupportedInformation.length > 0);
  });

  it("4. Invalidates stale audioAlignment on edits and ignores mismatched alignments in renderFrameAtTime", () => {
    const initialText = "La Banque de France prévoit une croissance de 1,1 % en 2026.";
    const editedText = "L'inflation recule nettement en zone euro selon Eurostat.";
    const staleAlignment = buildEstimatedAudioAlignment(initialText, 3.2);

    assert.equal(isTimedWordsCompatibleWithText(staleAlignment.words, initialText), true);
    assert.equal(
      isTimedWordsCompatibleWithText(
        [
          { text: "L'", offsetSec: 0, durationSec: 0.2 },
          { text: "État", offsetSec: 0.2, durationSec: 0.4 },
        ],
        "L'État"
      ),
      true
    );
    assert.equal(isTimedWordsCompatibleWithText(staleAlignment.words, editedText), false);

    const seg: SegmentType = {
      id: "seg-stale-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: initialText,
      texts: [
        {
          type: "text",
          line_id: 1,
          text: initialText,
          displayText: initialText,
          who: "default",
          start: 0,
          end: 3.2,
        },
      ],
      audioDuration: 3.2,
      audioAlignment: staleAlignment,
      start: 0,
      end: 3.2,
    };

    const invalidated = invalidateSegmentAudioDuration(seg);
    assert.equal(invalidated.audioDuration, undefined);
    assert.equal(invalidated.audioAlignment, undefined);

    const updated = updateSegmentNarrationText(seg, editedText);
    assert.equal(updated.audioDuration, undefined);
    assert.equal(updated.audioAlignment, undefined);

    // Even if an un-invalidated stale audioAlignment lingers on disk, renderFrameAtTime ignores it
    const staleSegOnDisk: SegmentType = {
      ...seg,
      text: editedText,
      texts: [
        {
          type: "text",
          line_id: 1,
          text: editedText,
          displayText: editedText,
          who: "default",
          start: 0,
          end: 3.2,
        },
      ],
      audioAlignment: staleAlignment,
    };
    const pm: ProcessedManuscript = {
      meta: { title: "Stale Alignment Guard" },
      segments: [staleSegOnDisk],
      media: [],
      manuscriptIndex: 0,
    };
    const { timelineSpec } = buildTimelineSpecFromManuscripts([pm]);
    const ctx = makeMockCanvasContext();
    const cache = createSceneGeometryCache();
    assert.doesNotThrow(() => {
      renderFrameAtTime(ctx, {
        timeSec: 1.0,
        manuscripts: [pm],
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        playerConfig: buildDefaultConfig("p311-stale-guard").player,
        sceneCache: cache,
        ttsWordsBySegment: {
          "0:seg-stale-1": [{ text: "Ancien", offsetSec: 0, durationSec: 1.0 }],
        },
      });
    });
  });

  it("5. Prevents cross-beat repetition and detects expanded French causal, uncertainty, and pending-decision cues", async () => {
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;

    // Causal cues: découle de, repose sur, indexé sur, résulte de, est calculé sur
    const dossierCausal = buildTraceableResearchDossier({
      title: "Taxe aérienne et revalorisation",
      publisher: "Bercy",
      facts: [
        {
          id: "f1",
          fact: "La taxe aérienne augmente de 9 euros en France dès janvier 2026.",
          number: "9 euros",
          when: "janvier 2026",
        },
        {
          id: "f2",
          fact: "Cette hausse découle de l'arbitrage budgétaire et repose sur un nouveau barème.",
          who: "Bercy",
        },
        {
          id: "f3",
          fact: "La revalorisation des pensions est indexée sur l'inflation et est calculée sur l'indice INSEE.",
          who: "INSEE",
        },
        {
          id: "f4",
          fact: "Le décret résulte de la loi de finances adoptée au Parlement.",
          who: "Parlement",
        },
      ],
    });
    const causalReasoning = analyzeEditorialResearch(dossierCausal);
    assert.ok(causalReasoning.causalAnalysis.links.length >= 3);
    assert.ok(
      causalReasoning.causalAnalysis.links.some((l) => l.mechanism.includes("découle de"))
    );

    // Uncertainty & pending-decision cues: reste à déterminer, n'est pas encore déterminée, doit avoir lieu, doit rendre ses conclusions
    const dossierPending = buildTraceableResearchDossier({
      title: "Enquête industrielle à Hambourg",
      publisher: "AFP",
      isSensitive: true,
      facts: [
        {
          id: "fp1",
          fact: "Un incendie industriel à Hambourg a blessé 12 salariés vendredi matin.",
          number: "12",
          where: "Hambourg",
        },
        {
          id: "fp2",
          fact: "La cause exacte du sinistre reste à déterminer et n'est pas encore déterminée par les experts.",
        },
        {
          id: "fp3",
          fact: "Une audience publique doit avoir lieu mardi et le parquet doit rendre ses conclusions d'ici deux semaines.",
        },
      ],
    });
    const pendingReasoning = analyzeEditorialResearch(dossierPending);
    assert.ok(pendingReasoning.uncertaintyAndNextSteps.unconfirmedPoints.length >= 1);
    assert.ok(pendingReasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines.length >= 1);
    assert.ok(
      pendingReasoning.uncertaintyAndNextSteps.pendingDecisionsOrDeadlines.some((d) =>
        d.includes("doit rendre ses conclusions")
      )
    );

    // Cross-beat non-repetition across a standard social story
    const socialContent =
      "Les pensions de retraite de base progressent de 2,2 % au 1er janvier 2026 en France selon la CNAV. Cette revalorisation est indexée sur l'inflation mesurée par l'INSEE sur les douze derniers mois. Pour les 15 millions de retraités du régime général, le gain moyen atteint environ 34 euros par mois. Les syndicats réclament toutefois une clause de revoyure à l'automne 2026.";
    const socialRes = await generateManuscriptFromInput(
      "manual",
      { title: "Revalorisation des pensions de retraite en 2026", body: socialContent },
      buildDefaultConfig("p311-social"),
      {
        overrideArticle: {
          title: "Revalorisation des pensions de retraite en 2026",
          publisher: "CNAV",
          content: socialContent,
          extractionMethod: "manual",
          sourceTier: "official",
        },
      }
    );

    const reps = detectCrossBeatRepetition(socialRes.manuscript.segments);
    assert.equal(reps.length, 0, `Expected 0 cross-beat repetitions, found: ${JSON.stringify(reps)}`);
  });
});
