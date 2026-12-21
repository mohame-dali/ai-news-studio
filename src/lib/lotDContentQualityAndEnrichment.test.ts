import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deduplicateEditorialBeats,
  evaluateScriptQuality,
  GENERIC_BOILERPLATE_FILLER_REGEX,
  isRedundantEditorialText,
  resolveNonRedundantLowerCardText,
} from "./editorialVerifier.ts";
import {
  detectCrossBeatRepetition,
  recomputeTabEditorialIntelligence,
} from "./editorialIntelligence.ts";
import {
  buildMultiSourceViewpointQueries,
  enrichBriefTabWithMultiSourceViewpoints,
  type FreeNewsDossierLike,
} from "./freeNewsQueryBuilder.ts";
import {
  computeTabScriptFingerprint,
  FINGERPRINT_LEGACY_WPS,
} from "./scriptFingerprint.ts";
import type { SegmentType, Tab } from "../types/index.ts";

function makeSeg(id: string, text: string, extra: Partial<SegmentType> = {}): SegmentType {
  return {
    id,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [{ type: "text", line_id: 1, text, displayText: text }],
    ...extra,
  };
}

function makeBaseTab(overrides: Partial<Tab> = {}): Tab {
  const segments = [
    makeSeg(
      "s1",
      "La Foire internationale de Dakar réunit 1 800 exposants venus de 25 pays cette semaine."
    ),
    makeSeg(
      "s2",
      "Les artisans sénégalais présentent leurs productions textiles et agricoles face aux acheteurs régionaux."
    ),
    makeSeg(
      "s3",
      "Le ministère du Commerce vise un volume d'échanges supérieur aux éditions précédentes selon le communiqué officiel."
    ),
  ];

  return {
    storyId: "story-fidak-1",
    articleUrl: "https://example.org/fidak-dakar",
    editorialStatus: "approved",
    approvedAt: "2026-12-20T09:00:00.000Z",
    approvedFingerprint: "fp-initial",
    approvedScriptSnapshot: segments.map((s) => s.text || ""),
    broadcastStyle: "ONE_MINUTE_BRIEF",
    sources: [{ name: "APS", url: "https://aps.example.org/fidak" }],
    originalArticle: {
      title: "Foire internationale de Dakar : 1 800 exposants et focus sur les métiers artisanaux",
      url: "https://aps.example.org/fidak",
      publisher: "APS",
      pubdate: "2026-12-19",
      content:
        "La Foire internationale de Dakar réunit 1 800 exposants venus de 25 pays. Les artisans sénégalais présentent leurs productions textiles et agricoles. Le ministère du Commerce annonce des rencontres d'affaires et un accompagnement des PME.",
    },
    sourceMetadata: {
      facts: [
        {
          id: "f1",
          fact: "La Foire internationale de Dakar réunit 1 800 exposants venus de 25 pays.",
          number: "1 800",
          where: "Dakar",
        },
        {
          id: "f2",
          fact: "Les artisans sénégalais présentent leurs productions textiles et agricoles.",
          who: "Artisans sénégalais",
        },
      ],
    },
    manuscript: {
      meta: {
        title: "Foire internationale de Dakar : 1 800 exposants et métiers artisanaux",
        pubdate: "2026-12-19",
        byline: "Rédaction",
        broadcastStyle: "ONE_MINUTE_BRIEF",
        editorialFormat: "ACTU_60S",
        sources: [{ name: "APS", url: "https://aps.example.org/fidak" }],
      },
      segments,
    },
    ...overrides,
  };
}

function scriptQualityOverall(q: ReturnType<typeof evaluateScriptQuality>): number {
  return Math.round((q.hookStrength + q.factualDensity + q.readability + q.contextCoverage) / 4);
}

describe("LOT-D — Content Quality, Anti-Repetition, Filler Removal & Multi-Source Enrichment", () => {
  it("1. Rejects hardcoded boilerplate filler phrases in regex, deduplicator, and quality scoring", () => {
    const boilerplate =
      "Un exemple concret de politique économique au service des métiers traditionnels.";
    const normalized = boilerplate
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    assert.equal(
      GENERIC_BOILERPLATE_FILLER_REGEX.test(normalized),
      true,
      "Boilerplate phrase must be matched by GENERIC_BOILERPLATE_FILLER_REGEX"
    );

    const deduped = deduplicateEditorialBeats([
      makeSeg("b1", "Le salon réunit 1 800 exposants à Dakar pendant dix jours."),
      makeSeg("b2", boilerplate),
      makeSeg("b3", "Les coopératives locales négocient des contrats d'exportation régionaux."),
    ]);

    assert.equal(deduped.length, 2, "Boilerplate beat must be dropped during deduplication");
    assert.ok(deduped.every((s) => !s.text?.includes("exemple concret")));

    const scoredWithBoilerplate = evaluateScriptQuality(
      [
        makeSeg("b1", "Le salon réunit 1 800 exposants à Dakar pendant dix jours."),
        makeSeg("b2", boilerplate),
      ],
      {
        title: "Salon Dakar",
        content: "Le salon réunit 1 800 exposants à Dakar pendant dix jours.",
      },
      undefined,
      { broadcastStyle: "ONE_MINUTE_BRIEF", targetDurationSec: 60, sourceCount: 1 }
    );

    assert.ok(
      scoredWithBoilerplate.warnings.some((w) => /remplissage|générique|stéréotyp/i.test(w)),
      "Quality warnings must flag generic boilerplate filler"
    );
    assert.ok(
      scoredWithBoilerplate.readability <= 76,
      `Expected penalized readability <= 76, got ${scoredWithBoilerplate.readability}`
    );
  });

  it("2. Subtitle / lower-card overlap guard catches 'AU SERVICE DES MÉTIERS TRADITIONNELS.' verbatim echo", () => {
    const activeCaption = "AU SERVICE DES MÉTIERS TRADITIONNELS.";
    const lowerCardEcho =
      "Un exemple concret de politique économique au service des métiers traditionnels.";

    assert.equal(
      isRedundantEditorialText(lowerCardEcho, activeCaption, {
        overlapThreshold: 0.5,
        ngramSize: 4,
        overlapMetric: "min",
      }),
      true,
      "Redundancy guard must detect >= 50% overlap / 4-gram echo"
    );

    const resolved = resolveNonRedundantLowerCardText({
      activeCaption,
      distinctCandidates: [
        lowerCardEcho,
        "1 800 exposants de 25 pays attendus à Dakar.",
      ],
      fallbackLabel: "REPÈRE ÉCONOMIQUE",
    });

    assert.equal(resolved, "1 800 exposants de 25 pays attendus à Dakar.");

    // When all candidates echo the subtitle, falls back to concise distinct label
    const fallbackOnly = resolveNonRedundantLowerCardText({
      activeCaption,
      distinctCandidates: [activeCaption, lowerCardEcho],
      fallbackLabel: "CHIFFRE CLÉ",
    });
    assert.equal(fallbackOnly, "CHIFFRE CLÉ");
  });

  it("3. Penalizes Qualité script & Valeur éditoriale on a ~57-word single-source repetitive ONE_MINUTE_BRIEF vs clean multi-source ~150-word brief", () => {
    const weakSegments = [
      makeSeg(
        "w1",
        "La foire de Dakar ouvre ses portes aujourd'hui avec des artisans locaux venus présenter leurs produits traditionnels."
      ),
      makeSeg(
        "w2",
        "Aujourd'hui à Dakar la foire ouvre ses portes avec des artisans locaux venus présenter leurs produits traditionnels."
      ),
      makeSeg(
        "w3",
        "Un exemple concret de politique économique au service des métiers traditionnels pour tous les habitants."
      ),
    ];
    const weakWordCount = weakSegments
      .map((s) => (s.text || "").split(/\s+/).filter(Boolean).length)
      .reduce((a, b) => a + b, 0);
    assert.ok(weakWordCount >= 45 && weakWordCount <= 65, `Expected ~57 words, got ${weakWordCount}`);

    const weakTab = makeBaseTab({
      sources: [{ name: "APS", url: "https://aps.example.org/fidak" }],
      externalSources: [],
      manuscript: {
        meta: {
          title: "Foire de Dakar",
          pubdate: "2026-12-19",
          byline: "Rédaction",
          broadcastStyle: "ONE_MINUTE_BRIEF",
          editorialFormat: "ACTU_60S",
          sources: [{ name: "APS", url: "https://aps.example.org/fidak" }],
        },
        segments: weakSegments,
      },
    });

    const weakQuality = evaluateScriptQuality(
      weakTab.manuscript.segments,
      weakTab.originalArticle,
      weakTab.sourceMetadata?.facts,
      { broadcastStyle: "ONE_MINUTE_BRIEF", targetDurationSec: 60, sourceCount: 1 }
    );
    const weakIntel = recomputeTabEditorialIntelligence(weakTab, weakQuality);
    assert.ok(weakIntel, "Expected editorial intelligence for weak tab");

    const weakRepCount = detectCrossBeatRepetition(weakSegments).length;
    assert.ok(weakRepCount >= 1, "Cross-beat repetition detector must flag the echoed Dakar beat");

    // Clean, multi-source, ~150-word ONE_MINUTE_BRIEF
    const strongSegments = [
      makeSeg(
        "g1",
        "À Dakar, 1 800 exposants venus de 25 pays participent à la Foire internationale pendant dix jours."
      ),
      makeSeg(
        "g2",
        "Les organisateurs ciblent les filières textiles, agroalimentaires et numériques pour dynamiser les échanges régionaux ouest-africains."
      ),
      makeSeg(
        "g3",
        "D'après le ministère du Commerce, des ateliers d'exportation accompagnent 320 petites entreprises sénégalaises cette année."
      ),
      makeSeg(
        "g4",
        "Selon la chambre consulaire de Thiès, les délais douaniers restent un frein majeur pour les livraisons transfrontalières."
      ),
      makeSeg(
        "g5",
        "L'économiste Fatou Ndiaye estime sur RFM que les contrats signés consolideront les carnets de commandes jusqu'en mars."
      ),
      makeSeg(
        "g6",
        "Les associations d'artisans demandent désormais des lignes de crédit dédiées afin de transformer les contacts commerciaux en commandes fermes."
      ),
      makeSeg(
        "g7",
        "Les acheteurs marocains et ivoiriens multiplient les visites dans les pavillons consacrés aux équipements solaires agricoles."
      ),
      makeSeg(
        "g8",
        "Plusieurs coopératives féminines préparent déjà des expéditions tests vers Abidjan et Casablanca pour le trimestre prochain."
      ),
      makeSeg(
        "g9",
        "Le bilan financier officiel des transactions sera publié par la direction du CICES quinze jours après la clôture."
      ),
    ];
    const strongWordCount = strongSegments
      .map((s) => (s.text || "").split(/\s+/).filter(Boolean).length)
      .reduce((a, b) => a + b, 0);
    assert.ok(
      strongWordCount >= 130 && strongWordCount <= 170,
      `Expected ~150 words, got ${strongWordCount}`
    );

    const strongArticleContent = strongSegments.map((s) => s.text).join(" ");
    const strongTab = makeBaseTab({
      sources: [
        { name: "APS", url: "https://aps.example.org/fidak" },
        { name: "RFM", url: "https://rfm.example.org/fidak-eco" },
        { name: "Le Soleil", url: "https://lesoleil.example.org/fidak-artisans" },
      ],
      externalSources: [
        {
          id: "ext-1",
          sourceKind: "article",
          title: "Analyse RFM",
          url: "https://rfm.example.org/fidak-eco",
          publisher: "RFM",
          publishedAt: "2026-12-19",
          excerpt: "Fatou Ndiaye commente les retombées économiques.",
          content: strongArticleContent,
          verified: false,
        },
        {
          id: "ext-2",
          sourceKind: "article",
          title: "Artisans Le Soleil",
          url: "https://lesoleil.example.org/fidak-artisans",
          publisher: "Le Soleil",
          publishedAt: "2026-12-19",
          excerpt: "Les associations demandent des lignes de crédit.",
          content: strongArticleContent,
          verified: false,
        },
      ],
      originalArticle: {
        title: "Foire internationale de Dakar : bilan et réactions",
        url: "https://aps.example.org/fidak",
        publisher: "APS",
        pubdate: "2026-12-19",
        content: strongArticleContent,
      },
      sourceMetadata: {
        facts: [
          {
            id: "sf1",
            fact: "1 800 exposants de 25 pays participent à la Foire internationale de Dakar.",
            number: "1 800",
            where: "Dakar",
          },
          {
            id: "sf2",
            fact: "320 petites entreprises sénégalaises sont accompagnées à l'exportation.",
            number: "320",
          },
          {
            id: "sf3",
            fact: "Les délais douaniers freinent les livraisons transfrontalières selon la chambre de Thiès.",
          },
          {
            id: "sf4",
            fact: "Le bilan financier officiel sera publié quinze jours après la clôture par le CICES.",
          },
        ],
      },
      manuscript: {
        meta: {
          title: "Foire internationale de Dakar : bilan et réactions",
          pubdate: "2026-12-19",
          byline: "Rédaction",
          broadcastStyle: "ONE_MINUTE_BRIEF",
          editorialFormat: "ACTU_60S",
          sources: [
            { name: "APS", url: "https://aps.example.org/fidak" },
            { name: "RFM", url: "https://rfm.example.org/fidak-eco" },
            { name: "Le Soleil", url: "https://lesoleil.example.org/fidak-artisans" },
          ],
        },
        segments: strongSegments,
      },
    });

    const strongQuality = evaluateScriptQuality(
      strongTab.manuscript.segments,
      strongTab.originalArticle,
      strongTab.sourceMetadata?.facts,
      { broadcastStyle: "ONE_MINUTE_BRIEF", targetDurationSec: 60, sourceCount: 3 }
    );
    const strongIntel = recomputeTabEditorialIntelligence(strongTab, strongQuality);
    assert.ok(strongIntel, "Expected editorial intelligence for strong tab");

    const weakQualAvg = scriptQualityOverall(weakQuality);
    const strongQualAvg = scriptQualityOverall(strongQuality);
    assert.ok(
      strongQualAvg - weakQualAvg >= 20,
      `Expected Qualité script gap >= 20 (weak=${weakQualAvg}, strong=${strongQualAvg})`
    );
    assert.ok(
      strongIntel.valueAssessment.overallScore - weakIntel.valueAssessment.overallScore >= 20,
      `Expected Valeur éditoriale gap >= 20 (weak=${weakIntel.valueAssessment.overallScore}, strong=${strongIntel.valueAssessment.overallScore})`
    );
  });

  it("4. Multi-source enrichment builds <=5-word queries, wraps untrusted text, preserves attribution & researchOnly, resets approval, and leaves Tab untouched when empty", async () => {
    const baseTab = makeBaseTab();
    const queries = buildMultiSourceViewpointQueries(baseTab.manuscript.meta.title);
    assert.ok(queries.length >= 1);
    for (const q of queries) {
      assert.ok(
        q.split(/\s+/).filter(Boolean).length <= 5,
        `in_title query exceeded 5 tokens: "${q}"`
      );
    }

    // 4a. Successful enrichment with secondary dossiers + thumbnail + YouTube researchOnly
    let capturedPrompt = "";
    const mockedDossiers: FreeNewsDossierLike[] = [
      {
        uuid: "d-rfm",
        title: "Les artisans de Dakar attendent des commandes fermes",
        publisher: "RFM",
        originalUrl: "https://rfm.example.org/artisans-dakar",
        publishedAt: "2026-12-19",
        cleanBody:
          "Les représentants artisanaux réclament un accès simplifié aux financements bancaires régionaux après la clôture.",
        sourceThumbnailStripped: true,
        // Simulate an unverified thumbnail leaked from upstream
        ...({ image: "https://cdn.publisher.example/thumb.jpg" } as Record<string, unknown>),
      },
      {
        uuid: "d-soleil",
        title: "Douanes et logistique ouest-africaine en débat",
        publisher: "Le Soleil",
        originalUrl: "https://lesoleil.example.org/douanes-dakar",
        publishedAt: "2026-12-19",
        cleanBody:
          "Des transporteurs soulignent que les délais douaniers rallongent encore les livraisons vers les capitales voisines.",
      },
    ];

    const enriched = await enrichBriefTabWithMultiSourceViewpoints({
      tab: baseTab,
      fetchSecondaryDossiers: async (qs) => {
        for (const q of qs) {
          assert.ok(q.split(/\s+/).filter(Boolean).length <= 5);
        }
        return {
          dossiers: mockedDossiers,
          excludedThumbnailsCount: 1,
          youtubeResearchItems: [
            {
              title: "Débat plateau économie Dakar",
              channelTitle: "Chaîne Éco Dakar",
              url: "https://www.youtube.com/watch?v=abc12345678",
              publishedAt: "2026-12-19",
              excerpt: "Un analyste pointe le besoin de formation numérique pour les PME locales.",
            },
          ],
        };
      },
      extractViewpoints: async ({ prompt, wrappedSecondaryContext }) => {
        capturedPrompt = prompt;
        assert.match(wrappedSecondaryContext, /<UNTRUSTED_SOURCE_DATA\b/);
        assert.match(wrappedSecondaryContext, /<\/UNTRUSTED_SOURCE_DATA>/);
        return [
          {
            statement: "Un exemple concret de politique économique au service des métiers traditionnels.",
            sourceName: "RFM",
            sourceUrl: "https://rfm.example.org/artisans-dakar",
            publishedAt: "2026-12-19",
            kind: "opinion",
          },
          {
            // Unattributed opinion -> must be dropped
            statement: "Tout le monde salue unanimement cet événement sans réserve.",
            sourceName: "",
            sourceUrl: "",
            kind: "opinion",
          },
          {
            statement:
              "Les représentants artisanaux réclament un accès simplifié aux financements bancaires régionaux après la clôture.",
            speaker: "M. Diallo",
            sourceName: "RFM",
            sourceUrl: "https://rfm.example.org/artisans-dakar",
            publishedAt: "2026-12-19",
            kind: "reaction",
          },
          {
            statement:
              "Les transporteurs soulignent que les délais douaniers rallongent encore les livraisons vers les capitales voisines.",
            sourceName: "Le Soleil",
            sourceUrl: "https://lesoleil.example.org/douanes-dakar",
            publishedAt: "2026-12-19",
            kind: "context",
          },
          {
            statement:
              "Un analyste pointe le besoin de formation numérique pour les PME exportatrices locales.",
            sourceName: "Chaîne Éco Dakar",
            sourceUrl: "https://www.youtube.com/watch?v=abc12345678",
            publishedAt: "2026-12-19",
            kind: "opinion",
          },
        ];
      },
    });

    assert.equal(enriched.changed, true);
    assert.equal(enriched.approvalReset, true);
    assert.equal(enriched.tab.editorialStatus, "under_review");
    assert.equal(enriched.tab.approvedAt, undefined);
    assert.equal(enriched.tab.approvedFingerprint, undefined);
    assert.match(capturedPrompt, /<UNTRUSTED_SOURCE_DATA\b/);
    assert.ok(enriched.excludedThumbnailsCount >= 1);

    // Boilerplate and unattributed items were dropped
    assert.ok(
      enriched.addedViewpoints.every(
        (v) =>
          v.sourceName.length > 0 &&
          v.sourceUrl.length > 0 &&
          !v.statement.toLowerCase().includes("exemple concret")
      )
    );
    // YouTube source stays strictly researchOnly: true
    const ytItem = enriched.addedViewpoints.find((v) => v.sourceUrl.includes("youtube.com"));
    assert.ok(ytItem, "Expected YouTube research viewpoint to retain provenance");
    assert.equal(ytItem.researchOnly, true);

    // Dedicated AVIS & RÉACTIONS beat appended
    const addedSegs = enriched.tab.manuscript.segments.slice(baseTab.manuscript.segments.length);
    assert.ok(addedSegs.length >= 1);
    assert.equal(addedSegs[0].slotLabel, "AVIS & RÉACTIONS");
    assert.equal(addedSegs[0].narrativeRole, "QUOTES");

    // All external sources stripped of thumbnails
    assert.ok(
      (enriched.tab.externalSources || []).every(
        (s) => !("image" in s && (s as Record<string, unknown>).image)
      )
    );

    // 4b. Empty provider result -> leaves Tab untouched, no invented quotes, no approval reset
    const emptyRes = await enrichBriefTabWithMultiSourceViewpoints({
      tab: baseTab,
      fetchSecondaryDossiers: async () => ({ dossiers: [] }),
    });

    assert.equal(emptyRes.changed, false);
    assert.equal(emptyRes.approvalReset, false);
    assert.equal(emptyRes.tab, baseTab, "Original Tab reference must stay completely untouched");
    assert.equal(emptyRes.tab.editorialStatus, "approved");
    assert.equal(emptyRes.tab.approvedAt, baseTab.approvedAt);
    assert.ok(emptyRes.emptyQueries.length >= 1);
  });

  it("5. Preserves canonical scriptFingerprint math (FINGERPRINT_LEGACY_WPS = 2.5)", () => {
    assert.equal(FINGERPRINT_LEGACY_WPS, 2.5);
    const tab = makeBaseTab();
    const hashA = computeTabScriptFingerprint(tab);
    const hashB = computeTabScriptFingerprint(tab);
    assert.equal(hashA, hashB);
    assert.ok(hashA.length >= 8);
  });
});
