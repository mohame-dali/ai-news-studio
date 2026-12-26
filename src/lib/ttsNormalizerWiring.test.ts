/**
 * ttsNormalizerWiring.test.ts — Câblage de la carte affichage → parlé
 * (Milestone 2 partie C, item 2c).
 *
 * Prouve, sur le vrai `synthesizeSpeechServer` (main b82fc58f, miroir hors
 * ligne) avec des moteurs simulés, que :
 * - le texte parlé normalisé est envoyé aux moteurs (Edge, Kokoro estimé) ;
 * - le texte affiché (mots, timings, alignement) est inchangé ;
 * - les timings Edge réels survivent, ré-exprimés sur les jetons affichés ;
 * - des limites moteur incohérentes avec le texte parlé retombent sur une
 *   estimation sur le texte affiché, jamais sur des timings parlés divergents ;
 * - un texte sans transformation se comporte exactement comme avant.
 *
 * Aucune synthèse réelle n'est exécutée hors ligne : Edge est simulé par
 * `edgeSynthesizer`, Kokoro par un `fetch` qui renvoie un WAV synthétique.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { normalizeFrenchForTtsWithMap } from "./frenchTtsNormalizer";
import { isTimedWordsCompatibleWithText } from "./wordHighlight";
import {
  realignSpokenTimingsToDisplay,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  validateAndNormalizeWordAlignment,
  type WordTimingSpan,
} from "../../server/handlers/ttsHandler.ts";

const originalFetch = globalThis.fetch;
const savedKokoroUrl = process.env.KOKORO_TTS_URL;

function buildTinyWavBuffer(durationSec = 2.0, sampleRate = 24000): Buffer {
  const numSamples = Math.round(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetTtsCacheForTesting();
  if (savedKokoroUrl === undefined) {
    delete process.env.KOKORO_TTS_URL;
  } else {
    process.env.KOKORO_TTS_URL = savedKokoroUrl;
  }
});

describe("realignSpokenTimingsToDisplay", () => {
  it("ré-exprime des limites Edge parlées sur les jetons affichés", () => {
    const { displayToSpokenMap } =
      normalizeFrenchForTtsWithMap("Le 12 mars 2026.");
    const spokenSpans: WordTimingSpan[] = [
      { word: "Le", startSec: 0.1, endSec: 0.3 },
      { word: "douze", startSec: 0.3, endSec: 0.5 },
      { word: "mars", startSec: 0.5, endSec: 0.7 },
      { word: "deux", startSec: 0.7, endSec: 0.9 },
      { word: "mille", startSec: 0.9, endSec: 1.1 },
      { word: "vingt-six.", startSec: 1.1, endSec: 1.3 },
    ];
    const realigned = realignSpokenTimingsToDisplay(
      displayToSpokenMap,
      spokenSpans,
      1.3,
    );
    assert.deepEqual(realigned, [
      { word: "Le", startSec: 0.1, endSec: 0.3 },
      { word: "12", startSec: 0.3, endSec: 0.5 },
      { word: "mars", startSec: 0.5, endSec: 0.7 },
      { word: "2026.", startSec: 0.7, endSec: 1.3 },
    ]);
  });

  it("fusionne les coupures d'apostrophe du moteur", () => {
    const { displayToSpokenMap } =
      normalizeFrenchForTtsWithMap("L'État investit 3 €.");
    const spokenSpans: WordTimingSpan[] = [
      { word: "L'", startSec: 0.1, endSec: 0.25 },
      { word: "État", startSec: 0.25, endSec: 0.55 },
      { word: "investit", startSec: 0.55, endSec: 1.05 },
      { word: "trois", startSec: 1.05, endSec: 1.35 },
      { word: "euros.", startSec: 1.35, endSec: 1.65 },
    ];
    const realigned = realignSpokenTimingsToDisplay(
      displayToSpokenMap,
      spokenSpans,
      1.65,
    );
    assert.deepEqual(
      realigned?.map((s) => s.word),
      ["L'État", "investit", "3", "€."],
    );
    assert.deepEqual(
      realigned?.map((s) => [s.startSec, s.endSec]),
      [
        [0.1, 0.55],
        [0.55, 1.05],
        [1.05, 1.35],
        [1.35, 1.65],
      ],
    );
  });

  it("renvoie null quand les limites ne correspondent pas au texte parlé", () => {
    const { displayToSpokenMap } =
      normalizeFrenchForTtsWithMap("Le 12 mars 2026.");
    assert.equal(
      realignSpokenTimingsToDisplay(
        displayToSpokenMap,
        [
          { word: "n'importe", startSec: 0.1, endSec: 0.5 },
          { word: "quoi", startSec: 0.5, endSec: 0.9 },
        ],
        0.9,
      ),
      null,
    );
    assert.equal(realignSpokenTimingsToDisplay([], [], 1), null);
    assert.equal(
      realignSpokenTimingsToDisplay(displayToSpokenMap, [], 1),
      null,
    );
    assert.equal(
      realignSpokenTimingsToDisplay(
        displayToSpokenMap,
        [{ word: "Le", startSec: 0, endSec: 0.2 }],
        0,
      ),
      null,
    );
  });
});

describe("synthesizeSpeechServer — texte parlé normalisé, affiché inchangé", () => {
  it("Edge : le moteur reçoit le texte parlé, le résultat porte les jetons affichés", async () => {
    const displayText = "Le Sénat adopte le budget 2026.";
    let receivedText = "";
    const edgeResult = await synthesizeSpeechServer({
      text: displayText,
      voice: "fr-FR-RemyMultilingualNeural",
      edgeSynthesizer: async (cleanText) => {
        receivedText = cleanText;
        const { alignment, words, wordTimings } =
          validateAndNormalizeWordAlignment({
            cleanText,
            audioDuration: 2.2,
            rawBoundaries: [
              { text: "Le", offsetSec: 0.02, durationSec: 0.2 },
              { text: "Sénat", offsetSec: 0.25, durationSec: 0.4 },
              { text: "adopte", offsetSec: 0.7, durationSec: 0.45 },
              { text: "le", offsetSec: 1.18, durationSec: 0.15 },
              { text: "budget", offsetSec: 1.35, durationSec: 0.4 },
              { text: "deux", offsetSec: 1.78, durationSec: 0.12 },
              { text: "mille", offsetSec: 1.9, durationSec: 0.12 },
              { text: "vingt-six.", offsetSec: 2.02, durationSec: 0.18 },
            ],
          });
        return {
          audioBase64: `data:audio/mp3;base64,${Buffer.from("ID3mockmp3").toString("base64")}`,
          durationSec: 2.2,
          words,
          wordTimings,
          alignment,
          mimeType: "audio/mp3",
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts",
        };
      },
    });

    // Le moteur a reçu le texte parlé normalisé…
    assert.equal(
      receivedText,
      "Le Sénat adopte le budget deux mille vingt-six.",
    );
    // …mais le résultat porte les jetons affichés, avec les timings Edge réels.
    assert.equal(edgeResult.alignment?.alignmentSource, "edge_word_boundary");
    assert.deepEqual(
      edgeResult.words.map((w) => w.text),
      ["Le", "Sénat", "adopte", "le", "budget", "2026."],
    );
    assert.deepEqual(
      edgeResult.wordTimings?.map((s) => [s.word, s.startSec, s.endSec]),
      [
        ["Le", 0.02, 0.22],
        ["Sénat", 0.25, 0.65],
        ["adopte", 0.7, 1.15],
        ["le", 1.18, 1.33],
        ["budget", 1.35, 1.75],
        ["2026.", 1.78, 2.2],
      ],
    );
    assert.equal(edgeResult.alignment?.words.length, 6);
    assert.equal(edgeResult.alignment?.words[5].word, "2026.");
    assert.equal(
      isTimedWordsCompatibleWithText(edgeResult.wordTimings, displayText),
      true,
    );
  });

  it("Kokoro (estimation) : les timings estimés sur le parlé se réalignent sur l'affiché", async () => {
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/synthesize";
    const wavBuf = buildTinyWavBuffer(2.4, 24000);
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      })) as typeof fetch;

    const displayText = "Hausse de 12,5 % en 2026.";
    const kokoroResult = await synthesizeSpeechServer({
      text: displayText,
      voice: "ff_siwis",
    });
    assert.equal(kokoroResult.providerUsed, "kokoro");
    assert.equal(kokoroResult.alignment?.alignmentSource, "estimated");
    assert.equal(kokoroResult.durationSec, 2.4);
    assert.deepEqual(
      kokoroResult.words.map((w) => w.text),
      ["Hausse", "de", "12,5", "%", "en", "2026."],
    );
    assert.deepEqual(
      kokoroResult.wordTimings?.map((s) => s.word),
      ["Hausse", "de", "12,5", "%", "en", "2026."],
    );
    assert.equal(
      isTimedWordsCompatibleWithText(kokoroResult.wordTimings, displayText),
      true,
    );
    // La carte dit que « 2026. » couvre trois mots parlés : sa durée est la
    // somme des trois estimations, pas celle d'un seul mot.
    const last = kokoroResult.wordTimings![5];
    const spoken = normalizeFrenchForTtsWithMap(displayText);
    assert.equal(spoken.displayToSpokenMap[5].spokenTokens.length, 3);
    assert.ok(last.endSec - last.startSec > 0.3);
  });

  it("limites incohérentes : repli sur une estimation sur le texte affiché", async () => {
    const displayText = "Le Sénat adopte le budget 2026.";
    const edgeResult = await synthesizeSpeechServer({
      text: displayText,
      voice: "fr-FR-RemyMultilingualNeural",
      edgeSynthesizer: async (cleanText) => {
        const { alignment, words, wordTimings } =
          validateAndNormalizeWordAlignment({
            cleanText,
            audioDuration: 2.2,
            rawBoundaries: [
              { text: "Le", offsetSec: 0.02, durationSec: 0.2 },
              { text: "Sénat", offsetSec: 0.25, durationSec: 0.4 },
              { text: "adopte", offsetSec: 0.7, durationSec: 0.45 },
              { text: "le", offsetSec: 1.18, durationSec: 0.15 },
              { text: "budget", offsetSec: 1.35, durationSec: 0.4 },
              // Le faux moteur renvoie le jeton affiché au lieu des mots parlés :
              // incohérent avec le texte parlé, le réalignement échoue.
              { text: "2026.", offsetSec: 1.78, durationSec: 0.4 },
            ],
          });
        return {
          audioBase64: `data:audio/mp3;base64,${Buffer.from("ID3mockmp3").toString("base64")}`,
          durationSec: 2.2,
          words,
          wordTimings,
          alignment,
          mimeType: "audio/mp3",
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts",
        };
      },
    });

    assert.equal(edgeResult.alignment?.alignmentSource, "estimated");
    assert.deepEqual(
      edgeResult.words.map((w) => w.text),
      ["Le", "Sénat", "adopte", "le", "budget", "2026."],
    );
    assert.equal(
      isTimedWordsCompatibleWithText(edgeResult.wordTimings, displayText),
      true,
    );
  });

  it("texte sans transformation : comportement inchangé, mise en cache affichée", async () => {
    const displayText = "La Banque centrale maintient ses taux.";
    let calls = 0;
    const opts = {
      text: displayText,
      voice: "fr-FR-RemyMultilingualNeural",
      edgeSynthesizer: async (cleanText: string) => {
        calls += 1;
        const { alignment, words, wordTimings } =
          validateAndNormalizeWordAlignment({
            cleanText,
            audioDuration: 2.0,
            rawBoundaries: [
              { text: "La", offsetSec: 0.05, durationSec: 0.2 },
              { text: "Banque", offsetSec: 0.3, durationSec: 0.4 },
              { text: "centrale", offsetSec: 0.75, durationSec: 0.45 },
              { text: "maintient", offsetSec: 1.25, durationSec: 0.4 },
              { text: "ses", offsetSec: 1.7, durationSec: 0.15 },
              { text: "taux.", offsetSec: 1.85, durationSec: 0.15 },
            ],
          });
        return {
          audioBase64: `data:audio/mp3;base64,${Buffer.from("ID3mock").toString("base64")}`,
          durationSec: 2.0,
          words,
          wordTimings,
          alignment,
          mimeType: "audio/mp3",
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts" as const,
        };
      },
    };
    const first = await synthesizeSpeechServer(opts);
    assert.equal(calls, 1);
    assert.equal(first.alignment?.alignmentSource, "edge_word_boundary");
    assert.deepEqual(
      first.words.map((w) => w.text),
      ["La", "Banque", "centrale", "maintient", "ses", "taux."],
    );
    // Deuxième appel : servi par le cache (clé = texte affiché), sans
    // nouvelle synthèse, avec les mêmes jetons affichés.
    const second = await synthesizeSpeechServer(opts);
    assert.equal(calls, 1);
    assert.equal(second.fromCache, true);
    assert.deepEqual(
      second.words.map((w) => w.text),
      ["La", "Banque", "centrale", "maintient", "ses", "taux."],
    );
  });
});
