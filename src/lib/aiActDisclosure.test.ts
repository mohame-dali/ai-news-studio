/**
 * Tests ciblés — mention de transparence article 50 (UE) 2024/1689
 * et pack réseaux sociaux (src/lib/aiActDisclosure.ts).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSocialMetadataPack,
  buildSourceAttribution,
  computeAiActDisclosure,
  detectAiVisuals,
  detectSyntheticVoice,
  extractFirstSentence,
} from "./aiActDisclosure";
import type { ProcessedManuscript } from "../types/index.ts";

function manuscriptsWithSegments(
  segments: Array<Record<string, unknown>>
): ProcessedManuscript[] {
  return [
    {
      segments: segments as unknown as ProcessedManuscript["segments"],
    } as unknown as ProcessedManuscript,
  ];
}

describe("computeAiActDisclosure", () => {
  it("ne mentionne rien quand aucun contenu de synthèse n'est détecté", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: false,
      hasAiVisuals: false,
      humanReviewComplete: true,
    });
    assert.equal(disclosure.text, null);
    assert.deepEqual(disclosure.clauses, []);
  });

  it("mentionne la voix de synthèse seule, sans visuels ni vérification non terminée", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: true,
      hasAiVisuals: false,
      humanReviewComplete: false,
    });
    assert.ok(disclosure.text);
    assert.match(disclosure.text, /Voix de synthèse générée par IA/);
    assert.doesNotMatch(disclosure.text, /Reconstitution/);
    assert.doesNotMatch(disclosure.text, /vérifié par la rédaction/);
  });

  it("mentionne les visuels IA avec leur nombre, sans voix", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: false,
      hasAiVisuals: true,
      aiVisualCount: 2,
      humanReviewComplete: false,
    });
    assert.ok(disclosure.text);
    assert.match(disclosure.text, /Reconstitutions visuelles générées par IA \(2 visuels\)/);
    assert.doesNotMatch(disclosure.text, /Voix de synthèse/);
  });

  it("n'affirme la vérification rédactionnelle qu'après relecture humaine P0-A", () => {
    const disclosure = computeAiActDisclosure({
      hasSyntheticVoice: true,
      hasAiVisuals: true,
      aiVisualCount: 1,
      humanReviewComplete: true,
    });
    assert.ok(disclosure.text);
    assert.match(disclosure.text, /Voix de synthèse générée par IA/);
    assert.match(disclosure.text, /Reconstitution visuelle générée par IA/);
    assert.match(disclosure.text, /vérifié par la rédaction avant publication/);
  });
});

describe("detectSyntheticVoice", () => {
  it("détecte une piste TTS mesurée (audioDuration)", () => {
    assert.equal(
      detectSyntheticVoice(
        manuscriptsWithSegments([{ text: "Bonjour.", audioDuration: 3.2 }])
      ),
      true
    );
  });

  it("détecte une piste TTS via l'alignement audio", () => {
    assert.equal(
      detectSyntheticVoice(
        manuscriptsWithSegments([
          {
            text: "Bonjour.",
            audioAlignment: {
              audioDuration: 2.5,
              alignmentSource: "edge_word_boundary",
              words: [{ word: "Bonjour", startSec: 0, endSec: 0.5, confidence: 1 }],
            },
          },
        ])
      ),
      true
    );
  });

  it("exclut une voix humaine enregistrée (customAudio)", () => {
    assert.equal(
      detectSyntheticVoice(
        manuscriptsWithSegments([
          {
            text: "Bonjour.",
            audioDuration: 3.2,
            customAudio: { audioUrl: "blob:voix-humaine" },
          },
        ])
      ),
      false
    );
  });

  it("retourne false sans manuscrit ni piste audio", () => {
    assert.equal(detectSyntheticVoice([]), false);
    assert.equal(detectSyntheticVoice(undefined), false);
    assert.equal(
      detectSyntheticVoice(manuscriptsWithSegments([{ text: "Bonjour." }])),
      false
    );
  });
});

describe("detectAiVisuals", () => {
  it("compte les segments signalés isAiReconstruction", () => {
    assert.deepEqual(
      detectAiVisuals([
        { isAiReconstruction: true },
        { isAiReconstruction: false },
        { isAiReconstruction: true },
        {},
      ]),
      { hasAiVisuals: true, aiVisualCount: 2 }
    );
    assert.deepEqual(detectAiVisuals([]), { hasAiVisuals: false, aiVisualCount: 0 });
    assert.deepEqual(detectAiVisuals(undefined), {
      hasAiVisuals: false,
      aiVisualCount: 0,
    });
  });
});

describe("extractFirstSentence et buildSourceAttribution", () => {
  it("extrait la première phrase et tronque proprement", () => {
    assert.equal(
      extractFirstSentence("La France vote demain. Les bureaux ouvrent à 8 h.", 140),
      "La France vote demain."
    );
    assert.equal(extractFirstSentence("", 140), "");
    const long = extractFirstSentence("Une très longue phrase sans ponctuation finale qui dépasse la limite", 20);
    assert.ok(long.length <= 21);
    assert.ok(long.endsWith("…"));
  });

  it("compose l'attribution source/date et omet les champs vides", () => {
    assert.equal(
      buildSourceAttribution(["AFP", "Le Monde"], ["12 décembre 2026"]),
      "Sources : AFP, Le Monde — 12 décembre 2026"
    );
    assert.equal(buildSourceAttribution([], []), "");
    assert.equal(buildSourceAttribution(["AFP"], []), "Sources : AFP");
  });
});

describe("buildSocialMetadataPack", () => {
  it("assemble le pack français copiable et omet les champs vides", () => {
    const pack = buildSocialMetadataPack({
      title: "Le chiffre du jour",
      hook: "La France vote demain.",
      summary: "Les dates de l'élection changent.",
      caption: "Tout comprendre en 60 secondes.",
      hashtags: ["#Actualités", "#France"],
      sourceAttribution: "Sources : AFP — 12 décembre 2026",
      disclosureText: "Contenu généré par IA (article 50 du règlement (UE) 2024/1689) : Voix de synthèse générée par IA.",
    });
    assert.match(pack, /^Titre : Le chiffre du jour$/m);
    assert.match(pack, /^Accroche : La France vote demain\.$/m);
    assert.match(pack, /^Résumé : Les dates de l'élection changent\.$/m);
    assert.match(pack, /^Hashtags : #Actualités #France$/m);
    assert.match(pack, /^Source : Sources : AFP — 12 décembre 2026$/m);
    assert.match(pack, /^Mention IA \(article 50\) : Contenu généré par IA/m);
  });

  it("omet la mention IA quand aucune n'est requise", () => {
    const pack = buildSocialMetadataPack({
      title: "Titre",
      hashtags: [],
      disclosureText: null,
    });
    assert.doesNotMatch(pack, /Mention IA/);
    assert.doesNotMatch(pack, /Hashtags/);
    assert.match(pack, /^Titre : Titre$/m);
  });
});
