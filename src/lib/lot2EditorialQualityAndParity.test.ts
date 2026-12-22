import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  buildDeterministicHookVariants,
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
} from "./articleGenerator";
import { buildDefaultConfig } from "./constants";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
  detectCrossBeatRepetition,
} from "./editorialIntelligence";
import { buildFactGroundedFallbackScript } from "./editorialVerifier";
import { extractSafeTopicTitle } from "./frenchSentenceUtils";
import { routeSemanticSceneForSegment } from "./mediaFit";
import { sanitizeSceneForCaptionParity } from "@/scenes/renderSpec";
import type { NewsSceneSpec, Tab } from "@/types";

const HOLLOW_FILLERS_RE =
  /Information vérifiée par la rédaction|Les autorités (?:poursuivent|maintiennent) (?:le|leur) suivi|Les retombées directes restent à confirmer|Contexte limité aux éléments immédiatement confirmés|Les sources disponibles ne précisent pas davantage d'impact concret|Point de vigilance : dossier suivi avec prudence|ces éléments restent encadrés par les vérifications officielles|quel impact vous concerne le plus|Quel point vous semble le plus décisif|Quelle conséquence vous paraît la plus décisive|Quel impact concret retenez-vous|ce qui change dès aujourd'hui|Ce que révèle l'actualité sur|ce qui évolue concrètement|Les points clés vérifiés sur/i;

async function withOfflineFetch<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("Offline LOT-2 unit test");
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("LOT-2 Editorial Repetition, Hollow Fallbacks, and Caption Parity", () => {
  test("A.4 Rich combined research (>= 4 distinct facts + 1 quote) produces 5-6 beats with CITATIONS at expected index", async () => {
    const richTab: Tab = {
      storyId: "lot2-rich-combined-1",
      articleUrl: "https://www.lemonde.fr/economie/article/lot2-rich-livret.html",
      editorialStatus: "under_review",
      accessStatus: "readable",
      researchState: { dossierReviewed: true },
      originalArticle: {
        title: "Livret A : baisse du taux à 2,4 % dès le 1er février 2026",
        publisher: "Le Monde",
        pubdate: "2026-01-15T08:00:00Z",
        url: "https://www.lemonde.fr/economie/article/lot2-rich-livret.html",
        content:
          "La Banque de France abaisse le taux du Livret A à 2,4 % au 1er février 2026. Cette baisse découle de la formule réglementaire indexée sur l'inflation hors tabac. Environ 55 millions de détenteurs en France verront leurs intérêts ajustés. Le financement du logement social bénéficie en parallèle d'une baisse de coût d'emprunt.",
        importedAt: "2026-01-15T08:10:00Z",
        sourceTier: "verified_press",
      },
      externalSources: [
        {
          id: "ext-bdf",
          sourceKind: "official",
          title: "Décision semestrielle sur les taux d'épargne réglementée",
          publisher: "Banque de France",
          verified: true,
          facts: [
            {
              id: "f-1",
              fact: "La Banque de France abaisse le taux du Livret A à 2,4 % à partir du 1er février 2026.",
              who: "Banque de France",
              number: "2,4 %",
              when: "1er février 2026",
            },
            {
              id: "f-2",
              fact: "Cette révision découle de la formule de calcul indexée sur le recul de l'inflation hors tabac.",
              who: "Banque de France",
            },
            {
              id: "f-3",
              fact: "Environ 55 millions d'épargnants français sont concernés par ce nouveau taux d'intérêt.",
              number: "55 millions",
              where: "France",
            },
            {
              id: "f-4",
              fact: "Le coût de financement des bailleurs du logement social diminue grâce à cette révision semestrielle.",
            },
          ],
        },
      ],
      sourceMetadata: {
        facts: [
          {
            id: "f-1",
            fact: "La Banque de France abaisse le taux du Livret A à 2,4 % à partir du 1er février 2026.",
            who: "Banque de France",
            number: "2,4 %",
            when: "1er février 2026",
          },
          {
            id: "f-2",
            fact: "Cette révision découle de la formule de calcul indexée sur le recul de l'inflation hors tabac.",
            who: "Banque de France",
          },
          {
            id: "f-3",
            fact: "Environ 55 millions d'épargnants français sont concernés par ce nouveau taux d'intérêt.",
            number: "55 millions",
            where: "France",
          },
          {
            id: "f-4",
            fact: "Le coût de financement des bailleurs du logement social diminue grâce à cette révision semestrielle.",
          },
        ],
      },
      youtubeDossier: {
        videoId: "yt-rich-1",
        channelTitle: "Éco Décryptage",
        watchUrl: "https://youtube.com/watch?v=yt-rich-1",
        fullText: "Ce recul suit la désinflation constatée au second semestre.",
        reviewed: true,
        claims: [
          {
            id: "cl-ok",
            claimText: "Le taux du Livret A passe à 2,4 % en février 2026.",
            speaker: "Hélène Durand",
            resolution: {
              status: "verified",
              materialToCentralClaim: true,
              contradictsVerifiedSource: false,
            },
          },
          {
            id: "cl-rej",
            claimText: "Le plafond du Livret A est réduit de 85 % dès mars.",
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
            quote: "Ce recul suit la désinflation constatée au second semestre.",
            speaker: "Hélène Durand",
          },
        ],
        opinions: [],
      },
      manuscript: {
        meta: { title: "Livret A : baisse à 2,4 %" },
        segments: [],
        media: [],
      },
    };

    const res = await withOfflineFetch(() => generateScriptFromCombinedResearch(richTab));
    assert.ok(
      res.segments.length >= 5 && res.segments.length <= 6,
      `Expected 5-6 segments for rich 4-fact dossier, got ${res.segments.length}`
    );
    assert.match(res.segments[3].slotLabel || "", /CITATIONS/i);
    assert.match(res.segments[3].text || "", /^Selon\s+Hélène Durand(?:\s*\([^)]+\))?\s*:\s*«/i);
    assert.equal(res.scriptProvenance.quotedCount, 1);
    assert.equal(res.segments.map((s) => s.text).join(" ").includes("85 %"), false);
    assert.equal(detectCrossBeatRepetition(res.segments).length, 0);
  });

  test("Tasks 1, 2, 3, 5: Thin fixture omits unsupported beats, empty CITATIONS, hollow fillers, and generic closing questions", async () => {
    const thinTab: Tab = {
      storyId: "lot2-thin-1",
      articleUrl: "https://www.lemonde.fr/article/thin-lot2.html",
      editorialStatus: "under_review",
      accessStatus: "readable",
      researchState: { dossierReviewed: true },
      originalArticle: {
        title: "La mairie de Lyon rénove trois lignes de bus",
        publisher: "Le Progrès",
        pubdate: "2026-03-01T08:00:00Z",
        url: "https://www.lemonde.fr/article/thin-lot2.html",
        content: "La métropole de Lyon rénove trois lignes de bus électriques cette année.",
        importedAt: "2026-03-01T08:10:00Z",
      },
      externalSources: [
        {
          id: "ext-thin",
          sourceKind: "rss",
          title: "Rénovation de trois lignes de bus à Lyon",
          publisher: "Le Progrès",
          verified: true,
          facts: [
            {
              id: "f-thin-1",
              fact: "La métropole de Lyon rénove trois lignes de bus électriques cette année.",
              where: "Lyon",
            },
          ],
        },
      ],
      sourceMetadata: {
        facts: [
          {
            id: "f-thin-1",
            fact: "La métropole de Lyon rénove trois lignes de bus électriques cette année.",
            where: "Lyon",
          },
        ],
      },
      youtubeDossier: {
        videoId: "yt-thin-1",
        channelTitle: "Mobilités Rhône",
        watchUrl: "https://youtube.com/watch?v=yt-thin-1",
        fullText: "Trois lignes sont concernées à Lyon.",
        reviewed: true,
        claims: [
          {
            id: "cl-v",
            claimText: "La métropole de Lyon rénove trois lignes de bus électriques cette année.",
            resolution: {
              status: "verified",
              materialToCentralClaim: true,
              contradictsVerifiedSource: false,
            },
          },
        ],
        claimsRequiringVerification: [],
        directQuotes: [],
        opinions: [],
      },
      manuscript: {
        meta: { title: "La mairie de Lyon rénove trois lignes de bus" },
        segments: [],
        media: [],
      },
    };

    const res = await withOfflineFetch(() => generateScriptFromCombinedResearch(thinTab));
    assert.equal(
      res.segments.some((s) => s.narrativeRole === "QUOTES" || /CITATIONS/i.test(s.slotLabel || "")),
      false
    );
    assert.equal(res.scriptProvenance.quotedCount, 0);
    assert.equal(detectCrossBeatRepetition(res.segments).length, 0);
    for (const seg of res.segments) {
      assert.equal(HOLLOW_FILLERS_RE.test(seg.text || ""), false, `Hollow filler leaked: ${seg.text}`);
    }

    // Standard single-story thin fixture should also emit zero hollow fillers or generic closing questions
    const std = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: "La métropole de Lyon rénove trois lignes de bus",
          body: "La métropole de Lyon rénove trois lignes de bus électriques cette année sur l'ensemble de l'agglomération.",
        },
        buildDefaultConfig("lot2-std-thin"),
        {
          overrideArticle: {
            title: "La métropole de Lyon rénove trois lignes de bus",
            publisher: "Le Progrès",
            content:
              "La métropole de Lyon rénove trois lignes de bus électriques cette année sur l'ensemble de l'agglomération.",
            extractionMethod: "manual",
          },
        }
      )
    );
    assert.equal(detectCrossBeatRepetition(std.manuscript.segments).length, 0);
    for (const seg of std.manuscript.segments) {
      assert.equal(HOLLOW_FILLERS_RE.test(seg.text || ""), false, `Hollow filler in std: ${seg.text}`);
    }

    const fallback = buildFactGroundedFallbackScript({
      title: "La métropole de Lyon rénove trois lignes de bus",
      facts: thinTab.sourceMetadata!.facts!,
      isSensitive: false,
    });
    assert.equal(fallback.closing, "");
    assert.equal(fallback.pourquoi, "");
    assert.equal(fallback.pourLaFrance, "");
  });

  test("Task 3: POINT DE VIGILANCE emits specific trigger wording without leaking rejected claim numbers", async () => {
    const baseFacts = [
      {
        id: "f1",
        fact: "Le ministère maintient le dispositif d'aide au logement en 2026.",
        who: "Ministère",
      },
      {
        id: "f2",
        fact: "Le barème suit l'indice national des prix publié chaque trimestre.",
      },
    ];
    const makeTabForTrigger = (overrides: Partial<Tab>): Tab => ({
      storyId: "lot2-vigilance",
      articleUrl: "https://example.org/vigilance",
      editorialStatus: "under_review",
      accessStatus: "readable",
      researchState: { dossierReviewed: true },
      originalArticle: {
        title: "Aides au logement maintenues en 2026",
        publisher: "AFP",
        pubdate: "2026-02-01T08:00:00Z",
        url: "https://example.org/vigilance",
        content: "Le ministère maintient le dispositif d'aide au logement en 2026.",
        importedAt: "2026-02-01T08:05:00Z",
      },
      externalSources: [
        {
          id: "ext-1",
          sourceKind: "official",
          title: "Communiqué logement",
          publisher: "AFP",
          verified: true,
          facts: baseFacts,
        },
      ],
      sourceMetadata: { facts: baseFacts },
      manuscript: { meta: { title: "Aides au logement maintenues en 2026" }, segments: [], media: [] },
      ...overrides,
    });

    // 1. Paywalled / partial trigger
    const partialRes = await withOfflineFetch(() =>
      generateScriptFromCombinedResearch(
        makeTabForTrigger({
          accessStatus: "partial_rss",
          youtubeDossier: {
            videoId: "yt-p",
            channelTitle: "Info Éco",
            watchUrl: "https://youtube.com/watch?v=yt-p",
            fullText: "Aide maintenue.",
            reviewed: true,
            claims: [
              {
                id: "c1",
                claimText: "Le ministère maintient le dispositif d'aide au logement en 2026.",
                resolution: { status: "verified", materialToCentralClaim: true, contradictsVerifiedSource: false },
              },
            ],
            claimsRequiringVerification: [],
            directQuotes: [],
            opinions: [],
          },
        }),
        { includeSpokenDisclaimer: true }
      )
    );
    const partialVig = partialRes.segments.find((s) => s.narrativeRole === "VIGILANCE");
    assert.ok(partialVig);
    assert.match(partialVig.text, /disponible que partiellement/i);

    // 2. Rejected claim trigger (without contradiction flag in contradictions) keeps sourceFactIds = [] and hides rejected numbers
    const rejectedRes = await withOfflineFetch(() =>
      generateScriptFromCombinedResearch(
        makeTabForTrigger({
          youtubeDossier: {
            videoId: "yt-r",
            channelTitle: "Chaîne Test",
            watchUrl: "https://youtube.com/watch?v=yt-r",
            fullText: "Aide maintenue.",
            reviewed: true,
            claims: [
              {
                id: "c1",
                claimText: "Le ministère maintient le dispositif d'aide au logement en 2026.",
                resolution: { status: "verified", materialToCentralClaim: true, contradictsVerifiedSource: false },
              },
              {
                id: "c-rej",
                claimText: "Les aides chutent de 72 % dès septembre.",
                resolution: { status: "rejected", materialToCentralClaim: true, contradictsVerifiedSource: false },
              },
            ],
            claimsRequiringVerification: [],
            directQuotes: [],
            opinions: [],
          },
        }),
        { includeSpokenDisclaimer: true }
      )
    );
    const rejVig = rejectedRes.segments.find((s) => s.narrativeRole === "VIGILANCE");
    assert.ok(rejVig);
    assert.match(rejVig.text, /affirmation relayée par Chaîne Test a été écartée/i);
    assert.equal(rejVig.text.includes("72 %"), false);
    assert.equal(rejVig.text.includes("septembre"), false);
    assert.deepEqual(rejVig.sourceFactIds, []);
  });

  test("Task 4: extractSafeTopicTitle preserves digits, currencies, % and absent proper nouns; hook variants have zero generic templates", () => {
    assert.equal(
      extractSafeTopicTitle("Électricité : hausse de 15 % dès juillet"),
      "Électricité : hausse de 15 % dès juillet"
    );
    assert.equal(
      extractSafeTopicTitle("Hausse du SMIC : 20 euros de plus"),
      "Hausse du SMIC : 20 euros de plus"
    );
    assert.equal(
      extractSafeTopicTitle("Tensions commerciales : Washington taxe l'acier européen"),
      "Tensions commerciales : Washington taxe l'acier européen"
    );
    assert.equal(
      extractSafeTopicTitle("Réforme des retraites : les points clés"),
      "Réforme des retraites"
    );

    const dossier = buildTraceableResearchDossier({
      title: "Tarif de l'électricité : hausse de 15 % dès juillet",
      publisher: "CRE",
      facts: [
        {
          id: "f1",
          fact: "La CRE confirme une hausse de 15 % du tarif réglementé dès juillet.",
          who: "CRE",
          number: "15 %",
        },
      ],
    });
    const reasoning = analyzeEditorialResearch(dossier);
    for (const angle of reasoning.narrativePlan.hookAngles) {
      assert.equal(HOLLOW_FILLERS_RE.test(angle), false, `Generic hookAngle: ${angle}`);
    }

    const variants = buildDeterministicHookVariants({
      primaryHook: reasoning.narrativePlan.hookAngles[0] || dossier.title,
      title: dossier.title,
      facts: dossier.facts,
    });
    assert.equal(variants.length, 3);
    for (const v of variants) {
      assert.equal(HOLLOW_FILLERS_RE.test(v), false, `Generic hookVariant: ${v}`);
    }
  });

  test("Task 6: sanitizeSceneForCaptionParity strips overlapping labels on whiteboard, quote (preserving attribution), and layered-illustration", () => {
    const spoken = "La Banque de France abaisse le taux du Livret A à 2,4 % dès février.";

    // 1. Whiteboard with TAG : <spoken text prefix>
    const wbScene: NewsSceneSpec = {
      type: "whiteboard",
      provenance: "ORIGINAL_GRAPHIC",
      headline: "La Banque de France abaisse le taux du Livret A",
      elements: [
        {
          kind: "box",
          label: "FAIT : La Banque de France abaisse le taux du Livret A à 2,4 %",
          xNorm: 0.1,
          yNorm: 0.2,
          wNorm: 0.8,
          hNorm: 0.2,
        },
        {
          kind: "callout",
          label: "Cause : recul de l'inflation",
          xNorm: 0.1,
          yNorm: 0.55,
          wNorm: 0.8,
          hNorm: 0.2,
        },
      ],
    };
    const sanitizedWb = sanitizeSceneForCaptionParity(wbScene, spoken);
    assert.equal(sanitizedWb.type, "whiteboard");
    if (sanitizedWb.type === "whiteboard") {
      assert.equal(sanitizedWb.headline, undefined);
      const boxLabel = sanitizedWb.elements[0].label;
      assert.ok(!boxLabel || boxLabel.split(/\s+/).length <= 6);
      assert.ok(!boxLabel || !boxLabel.includes("Banque de France abaisse"));
      // Distinct non-overlapping callout stays intact
      assert.equal(sanitizedWb.elements[1].label, "Cause : recul de l'inflation");
    }

    // 2. Quote keeps quote, speaker, role, sourceLabel completely untouched while sanitizing auxiliary title/subtitle
    const quoteScene: NewsSceneSpec = {
      type: "quote",
      provenance: "VERIFIED_PRESS",
      quote: "Ce recul suit la désinflation constatée.",
      speaker: "Claire Martin",
      role: "Économiste",
      sourceLabel: "Le Monde",
      title: "La Banque de France abaisse le taux du Livret A à 2,4 %",
      subtitle: "La Banque de France abaisse le taux",
      badgeLabel: "CITATION ATTRIBUÉE",
    };
    const sanitizedQuote = sanitizeSceneForCaptionParity(quoteScene, spoken);
    assert.equal(sanitizedQuote.type, "quote");
    if (sanitizedQuote.type === "quote") {
      assert.equal(sanitizedQuote.quote, "Ce recul suit la désinflation constatée.");
      assert.equal(sanitizedQuote.speaker, "Claire Martin");
      assert.equal(sanitizedQuote.role, "Économiste");
      assert.equal(sanitizedQuote.sourceLabel, "Le Monde");
      assert.equal(sanitizedQuote.title, undefined);
      assert.equal(sanitizedQuote.subtitle, undefined);
      assert.equal(sanitizedQuote.badgeLabel, "CITATION ATTRIBUÉE");
    }

    // 3. Layered-illustration strips overlapping title/subtitle/layer labels
    const layeredScene: NewsSceneSpec = {
      type: "layered-illustration",
      provenance: "ORIGINAL_GRAPHIC",
      title: "La Banque de France abaisse le taux du Livret A",
      subtitle: "abaisse le taux du Livret A dès février",
      layers: [
        {
          id: "badge-dup",
          shape: "badge",
          label: "TAG : La Banque de France abaisse le taux du Livret A",
          xNorm: 0.2,
          yNorm: 0.2,
        },
        {
          id: "badge-distinct",
          shape: "caption-tag",
          label: "55 millions d'épargnants",
          xNorm: 0.5,
          yNorm: 0.6,
        },
      ],
    };
    const sanitizedLayered = sanitizeSceneForCaptionParity(layeredScene, spoken);
    assert.equal(sanitizedLayered.type, "layered-illustration");
    if (sanitizedLayered.type === "layered-illustration") {
      assert.equal(sanitizedLayered.title, undefined);
      assert.equal(sanitizedLayered.subtitle, undefined);
      assert.notEqual(
        sanitizedLayered.layers[0].label,
        "TAG : La Banque de France abaisse le taux du Livret A"
      );
      assert.equal(sanitizedLayered.layers[1].label, "55 millions d'épargnants");
    }

    // 4. routeSemanticSceneForSegment whiteboard produces concise <= 6 word box/callout labels
    const routedWb = routeSemanticSceneForSegment({
      caption: "Cette baisse découle du recul des prix de gros sur le marché européen.",
      facts: [{ fact: "Cette baisse découle du recul des prix de gros.", number: "15 %" }],
      category: "Économie",
      slotType: "POURQUOI",
      hasFittedExternalMedia: false,
      title: "Tarif de l'électricité : baisse de 15 % dès juillet",
      storyFormat: "EXPLAINER",
      isBreakingLimitedUpdate: false,
    });
    if (routedWb?.type === "whiteboard") {
      for (const el of routedWb.elements) {
        if (el.label) {
          assert.ok(el.label.split(/\s+/).filter(Boolean).length <= 6, `Whiteboard label > 6 words: ${el.label}`);
        }
      }
    }
  });
});
