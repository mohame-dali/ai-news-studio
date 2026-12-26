/**
 * Tests ciblés — fichier de provenance lisible par machine (P11),
 * sidecar `provenance.json` (src/lib/provenanceManifest.ts).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeAiActDisclosure } from "./aiActDisclosure";
import type { SegmentMediaRightsEvaluation } from "./renderedMedia";
import {
  buildProvenanceFilename,
  buildProvenanceManifest,
  normalizeProvenanceMediaTopic,
  resolveEditionDigitalSourceType,
  resolveSegmentDigitalSourceType,
  resolveSegmentProvenanceDate,
  resolveSegmentProvenanceType,
  resolveTtsEngineForVoice,
  toProvenanceClaimReview,
  type ProvenanceManifestInput,
} from "./provenanceManifest";

function rightsSegment(
  overrides: Partial<SegmentMediaRightsEvaluation>
): SegmentMediaRightsEvaluation {
  return {
    tabIndex: 0,
    storyId: "story-1",
    storyOrder: 1,
    storyTitle: "Titre du sujet",
    segmentIndex: 0,
    globalSegmentIndex: 0,
    segmentId: "seg-1",
    segmentTitle: "Séquence 1",
    status: "licensed",
    requiresCertification: false,
    isBlocked: false,
    renderedMedia: null,
    mediaType: "image",
    assetId: "asset-1",
    mediaUrl: "https://exemple.fr/image.jpg",
    source: "Agence Exemple",
    author: "Photographe Exemple",
    license: "Licence Exemple",
    licenseUrl: "https://exemple.fr/licence",
    expectedHash: null,
    audit: null,
    unusedMedia: [],
    blurRegionsCount: 0,
    ...overrides,
  } as SegmentMediaRightsEvaluation;
}

function manifestInput(
  overrides: Partial<ProvenanceManifestInput> = {}
): ProvenanceManifestInput {
  return {
    editionId: "edition-1",
    title: "Édition du soir",
    exportedAt: "2026-12-26T00:30:00.000Z",
    review: {
      status: "approved",
      canExport: true,
      approvedCount: 1,
      totalCount: 1,
      approvals: [
        { storyId: "story-1", approvedBy: "Rédaction", approvedAt: "2026-12-26T00:00:00.000Z" },
      ],
    },
    segments: [rightsSegment({})],
    tts: { engine: "msedge-tts", voice: "fr-FR-RemyMultilingualNeural" },
    aiActDisclosure: computeAiActDisclosure({
      hasSyntheticVoice: true,
      hasAiVisuals: true,
      aiVisualCount: 1,
      humanReviewComplete: true,
    }),
    ...overrides,
  };
}

describe("buildProvenanceManifest — sidecar non signé", () => {
  it("déclare explicitement c2paSigned: false et aucune signature", () => {
    const manifest = buildProvenanceManifest(manifestInput());
    assert.equal(manifest.c2paSigned, false);
    assert.deepEqual(manifest.signature, {
      signed: false,
      method: null,
      note: "Sidecar de provenance local non signé : aucune signature cryptographique C2PA n'est appliquée à ce fichier.",
    });
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.format, "ai-news-studio-provenance");
  });

  it("reprend la mention article 50 calculée par computeAiActDisclosure, sans la reformuler", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: true,
      hasAiVisuals: true,
      aiVisualCount: 2,
      humanReviewComplete: true,
    });
    const manifest = buildProvenanceManifest(
      manifestInput({ aiActDisclosure: disclosure })
    );
    assert.deepEqual(manifest.aiActDisclosure, disclosure);
    assert.match(
      manifest.aiActDisclosure.text ?? "",
      /Contenu généré par IA \(article 50 du règlement \(UE\) 2024\/1689\)/
    );
    assert.match(manifest.aiActDisclosure.text ?? "", /Reconstitutions visuelles générées par IA \(2 visuels\)/);
    assert.match(manifest.aiActDisclosure.text ?? "", /vérifié par la rédaction/);
  });

  it("reprend la mention nulle quand aucun contenu de synthèse n'est détecté", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: false,
      hasAiVisuals: false,
      humanReviewComplete: false,
    });
    const manifest = buildProvenanceManifest(
      manifestInput({ aiActDisclosure: disclosure })
    );
    assert.equal(manifest.aiActDisclosure.text, null);
    assert.deepEqual(manifest.aiActDisclosure.clauses, []);
  });

  it("reflète l'état de la relecture P0-A et le libellé de la personne ayant validé", () => {
    const approved = buildProvenanceManifest(manifestInput());
    assert.equal(approved.review.status, "approved");
    assert.equal(approved.review.canExport, true);
    assert.equal(approved.review.approved, true);
    assert.equal(approved.review.approvedBy, "Rédaction");
    assert.equal(approved.review.approvedAt, "2026-12-26T00:00:00.000Z");
    assert.equal(approved.review.approvedCount, 1);
    assert.equal(approved.review.totalCount, 1);

    const draft = buildProvenanceManifest(
      manifestInput({
        review: {
          status: "under_review",
          canExport: false,
          approvedCount: 0,
          totalCount: 1,
          approvals: [],
        },
      })
    );
    assert.equal(draft.review.status, "under_review");
    assert.equal(draft.review.canExport, false);
    assert.equal(draft.review.approved, false);
    assert.equal(draft.review.approvedBy, null);
    assert.equal(draft.review.approvedAt, null);
    assert.deepEqual(draft.review.approvals, []);
  });

  it("porte l'identifiant de l'édition, l'horodatage et la voix TTS", () => {
    const manifest = buildProvenanceManifest(manifestInput());
    assert.equal(manifest.editionId, "edition-1");
    assert.equal(manifest.title, "Édition du soir");
    assert.equal(manifest.exportedAt, "2026-12-26T00:30:00.000Z");
    assert.deepEqual(manifest.tts, {
      engine: "msedge-tts",
      voice: "fr-FR-RemyMultilingualNeural",
    });
  });
});

describe("provenance des segments", () => {
  it("classe chaque segment : ARCHIVAL, AI_RECONSTRUCTION, MAP, CHART", () => {
    const segments = [
      rightsSegment({ segmentId: "seg-archive", mediaType: "image" }),
      rightsSegment({
        segmentId: "seg-ia",
        mediaType: "image",
        isAiReconstruction: true,
        license: "AI Reconstruction (Local ComfyUI)",
      }),
      rightsSegment({ segmentId: "seg-carte", mediaType: "map", renderedMedia: { type: "map" } as never }),
      rightsSegment({ segmentId: "seg-graphique", mediaType: "graphic-number", renderedMedia: null }),
    ];
    const manifest = buildProvenanceManifest(manifestInput({ segments }));
    assert.deepEqual(
      manifest.segments.map((s) => [s.segmentId, s.type]),
      [
        ["seg-archive", "ARCHIVAL"],
        ["seg-ia", "AI_RECONSTRUCTION"],
        ["seg-carte", "MAP"],
        ["seg-graphique", "CHART"],
      ]
    );
    assert.deepEqual(manifest.counts, {
      totalSegments: 4,
      aiReconstructionCount: 1,
      mapCount: 1,
      chartCount: 1,
      archivalCount: 1,
    });
    const aiSegment = manifest.segments.find((s) => s.segmentId === "seg-ia");
    assert.equal(aiSegment?.isAiReconstruction, true);
    assert.equal(aiSegment?.source, "Agence Exemple");
  });

  it("la reconstruction IA prime sur le type de média", () => {
    assert.equal(
      resolveSegmentProvenanceType(
        rightsSegment({ mediaType: "video", isAiReconstruction: true })
      ),
      "AI_RECONSTRUCTION"
    );
    assert.equal(
      resolveSegmentProvenanceType(rightsSegment({ mediaType: "offline-map" })),
      "MAP"
    );
    assert.equal(
      resolveSegmentProvenanceType(rightsSegment({ mediaType: "graphic-map" })),
      "MAP"
    );
  });

  it("reprend la date de l'actif (publishedAt, puis capturedAt, puis retrievedAt), null sinon", () => {
    const withDates = rightsSegment({
      renderedMedia: {
        type: "image",
        publishedAt: "2026-12-20T10:00:00.000Z",
        capturedAt: "2026-12-19T10:00:00.000Z",
        retrievedAt: "2026-12-21T10:00:00.000Z",
      } as never,
    });
    assert.equal(resolveSegmentProvenanceDate(withDates), "2026-12-20T10:00:00.000Z");
    const capturedOnly = rightsSegment({
      renderedMedia: { type: "video", capturedAt: "2026-12-19T10:00:00.000Z" } as never,
    });
    assert.equal(resolveSegmentProvenanceDate(capturedOnly), "2026-12-19T10:00:00.000Z");
    assert.equal(
      resolveSegmentProvenanceDate(rightsSegment({ renderedMedia: null })),
      null
    );
    assert.equal(
      resolveSegmentProvenanceDate(
        rightsSegment({ renderedMedia: { type: "map" } as never })
      ),
      null
    );
  });
});

describe("resolveTtsEngineForVoice", () => {
  it("reconnaît la voix Kokoro par défaut et les voix Edge Neural, sans deviner le reste", () => {
    assert.equal(resolveTtsEngineForVoice("ff_siwis", "ff_siwis"), "kokoro");
    assert.equal(
      resolveTtsEngineForVoice("fr-FR-RemyMultilingualNeural"),
      "msedge-tts"
    );
    assert.equal(resolveTtsEngineForVoice("fr-FR-DeniseNeural"), "msedge-tts");
    assert.equal(resolveTtsEngineForVoice("voix-inconnue"), null);
    assert.equal(resolveTtsEngineForVoice(""), null);
    assert.equal(resolveTtsEngineForVoice(null), null);
  });
});

describe("buildProvenanceFilename", () => {
  it("construit un nom de fichier horodaté, avec suffixe _BROUILLON pour le brouillon", () => {
    assert.equal(
      buildProvenanceFilename("Édition du soir", {
        exportedAt: "2026-12-26T00:30:00.000Z",
        isApproved: true,
      }),
      "Édition-du-soir-provenance-2026-12-26T00-30-00-000Z.json"
    );
    assert.equal(
      buildProvenanceFilename("Édition du soir", {
        exportedAt: "2026-12-26T00:30:00.000Z",
        isApproved: false,
      }),
      "Édition-du-soir-provenance-2026-12-26T00-30-00-000Z_BROUILLON.json"
    );
    assert.equal(
      buildProvenanceFilename(null, { exportedAt: "2026-12-26T00:30:00.000Z" }),
      "edition-provenance-2026-12-26T00-30-00-000Z.json"
    );
  });
});

describe("buildProvenanceManifest — compatibilité ascendante (1e)", () => {
  it("construit un manifeste sans claims ni iptc : tableaux vides, source inconnue", () => {
    const manifest = buildProvenanceManifest(manifestInput());
    assert.deepEqual(manifest.claimReviews, []);
    assert.deepEqual(manifest.iptc, {
      mediaTopics: [],
      digitalSourceType: null,
    });
    // L'ancien appelant (sans claims / iptc) garde la même forme pour le reste.
    assert.equal(manifest.c2paSigned, false);
    assert.equal(manifest.segments[0]?.digitalSourceType, null);
  });
});

describe("claimReviews — ClaimReview JSON-LD (1e)", () => {
  it("mappe une affirmation complète : texte, auteur, note, date, URL source", () => {
    const manifest = buildProvenanceManifest(
      manifestInput({
        claims: [
          {
            claim: "La France a remporté la compétition.",
            claimant: "Chaîne Exemple",
            rating: "false",
            date: "2026-12-20T10:00:00.000Z",
            sourceUrl: "https://exemple.fr/article",
            reviewer: "Cellule vérification",
          },
        ],
      })
    );
    assert.equal(manifest.claimReviews.length, 1);
    assert.deepEqual(manifest.claimReviews[0], {
      "@context": "https://schema.org",
      "@type": "ClaimReview",
      claimReviewed: "La France a remporté la compétition.",
      author: { "@type": "Organization", name: "Cellule vérification" },
      reviewRating: {
        "@type": "Rating",
        ratingValue: 1,
        bestRating: 5,
        worstRating: 1,
        alternateName: "Faux",
      },
      datePublished: "2026-12-20T10:00:00.000Z",
      url: "https://exemple.fr/article",
      itemReviewed: {
        "@type": "Claim",
        author: { "@type": "Organization", name: "Chaîne Exemple" },
        datePublished: "2026-12-20T10:00:00.000Z",
        appearance: "https://exemple.fr/article",
      },
    });
  });

  it("mappe l'échelle d'évaluation (5 points, libellés français)", () => {
    const cases = [
      ["true", 5, "Vrai"],
      ["mostly-true", 4, "Plutôt vrai"],
      ["mixture", 3, "Partiellement vrai"],
      ["mostly-false", 2, "Plutôt faux"],
      ["false", 1, "Faux"],
    ] as const;
    for (const [rating, ratingValue, alternateName] of cases) {
      const entry = toProvenanceClaimReview({ claim: "Affirmation.", rating });
      assert.deepEqual(entry?.reviewRating, {
        "@type": "Rating",
        ratingValue,
        bestRating: 5,
        worstRating: 1,
        alternateName,
      });
    }
    // Libellé personnalisé prioritaire.
    const custom = toProvenanceClaimReview({
      claim: "Affirmation.",
      rating: "mixture",
      ratingLabel: "Contexte manquant",
    });
    assert.equal(custom?.reviewRating?.alternateName, "Contexte manquant");
  });

  it("n'émet aucune note pour une affirmation non vérifiée, et ignore les affirmations vides", () => {
    const unverified = toProvenanceClaimReview({ claim: "Affirmation.", rating: "unverified" });
    assert.equal(unverified?.reviewRating, null);
    assert.equal(unverified?.claimReviewed, "Affirmation.");
    assert.equal(toProvenanceClaimReview({ claim: "   " }), null);
    assert.equal(toProvenanceClaimReview({ claim: "" }), null);

    const manifest = buildProvenanceManifest(
      manifestInput({
        claims: [
          { claim: "   " },
          { claim: "Affirmation gardée.", rating: "unverified" },
        ],
      })
    );
    assert.equal(manifest.claimReviews.length, 1);
    assert.equal(manifest.claimReviews[0]?.claimReviewed, "Affirmation gardée.");
    assert.equal(manifest.claimReviews[0]?.reviewRating, null);
    assert.equal(manifest.claimReviews[0]?.author, null);
    assert.equal(manifest.claimReviews[0]?.url, null);
  });
});

describe("iptc — Video Metadata Hub (1e)", () => {
  it("normalise un sujet média : code -> URI canonique et QCode medtop", () => {
    assert.deepEqual(
      normalizeProvenanceMediaTopic({ code: "11000000", name: "politics and government" }),
      {
        code: "medtop:11000000",
        name: "politics and government",
        uri: "http://cv.iptc.org/newscodes/mediatopic/11000000",
      }
    );
    // URI complète acceptée telle quelle, code déduit.
    assert.deepEqual(
      normalizeProvenanceMediaTopic({
        uri: "http://cv.iptc.org/newscodes/mediatopic/20000574",
        name: "election",
      }),
      {
        code: "medtop:20000574",
        name: "election",
        uri: "http://cv.iptc.org/newscodes/mediatopic/20000574",
      }
    );
    // Entrée invalide : aucun sujet inventé.
    assert.equal(normalizeProvenanceMediaTopic({ code: "abc" }), null);
    assert.equal(normalizeProvenanceMediaTopic({}), null);
    assert.equal(
      normalizeProvenanceMediaTopic({ uri: "https://exemple.fr/sujet" }),
      null
    );
  });

  it("porte les sujets médias du manifeste, en ne gardant que les entrées valides", () => {
    const manifest = buildProvenanceManifest(
      manifestInput({
        iptc: {
          mediaTopics: [
            { code: "11000000", name: "politics and government" },
            { code: "invalide" },
          ],
        },
      })
    );
    assert.deepEqual(manifest.iptc.mediaTopics, [
      {
        code: "medtop:11000000",
        name: "politics and government",
        uri: "http://cv.iptc.org/newscodes/mediatopic/11000000",
      },
    ]);
  });

  it("dérive le type de source numérique par segment, sans deviner l'archive", () => {
    assert.equal(resolveSegmentDigitalSourceType("AI_RECONSTRUCTION"), "trainedAlgorithmicMedia");
    assert.equal(resolveSegmentDigitalSourceType("MAP"), "algorithmicMedia");
    assert.equal(resolveSegmentDigitalSourceType("CHART"), "algorithmicMedia");
    assert.equal(resolveSegmentDigitalSourceType("ARCHIVAL"), null);

    const manifest = buildProvenanceManifest(
      manifestInput({
        segments: [
          rightsSegment({ segmentId: "seg-ia", isAiReconstruction: true }),
          rightsSegment({ segmentId: "seg-carte", mediaType: "map", renderedMedia: { type: "map" } as never }),
          rightsSegment({ segmentId: "seg-archive", mediaType: "image" }),
        ],
      })
    );
    assert.deepEqual(
      manifest.segments.map((s) => [s.segmentId, s.digitalSourceType]),
      [
        ["seg-ia", "trainedAlgorithmicMedia"],
        ["seg-carte", "algorithmicMedia"],
        ["seg-archive", null],
      ]
    );
    // Édition hétérogène : aucun type unique au niveau de l'édition.
    assert.equal(manifest.iptc.digitalSourceType, null);
  });

  it("résume le type de source de l'édition quand il est uniforme, sinon null", () => {
    assert.deepEqual(resolveEditionDigitalSourceType(["algorithmicMedia", "algorithmicMedia"]), "algorithmicMedia");
    assert.equal(
      resolveEditionDigitalSourceType(["trainedAlgorithmicMedia", "algorithmicMedia"]),
      null
    );
    // Un seul segment connu ne suffit pas : un segment à la source
    // inconnue (archive) empêche tout résumé au niveau de l'édition.
    assert.equal(
      resolveEditionDigitalSourceType(["trainedAlgorithmicMedia", null]),
      null
    );
    assert.equal(resolveEditionDigitalSourceType([null, null]), null);
    assert.equal(resolveEditionDigitalSourceType([]), null);

    const uniform = buildProvenanceManifest(
      manifestInput({
        segments: [
          rightsSegment({ segmentId: "seg-carte", mediaType: "map", renderedMedia: { type: "map" } as never }),
          rightsSegment({ segmentId: "seg-graphique", mediaType: "graphic-number", renderedMedia: null }),
        ],
      })
    );
    assert.deepEqual(uniform.iptc.digitalSourceType, {
      code: "algorithmicMedia",
      uri: "http://cv.iptc.org/newscodes/digitalsourcetype/algorithmicMedia",
    });

    // La surcharge explicite de l'appelant est prioritaire sur le résumé.
    const override = buildProvenanceManifest(
      manifestInput({ iptc: { digitalSourceType: "digitalCapture" } })
    );
    assert.deepEqual(override.iptc.digitalSourceType, {
      code: "digitalCapture",
      uri: "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture",
    });
  });
});
