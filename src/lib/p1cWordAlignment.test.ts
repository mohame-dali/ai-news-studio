import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildDefaultConfig } from "@/lib/constants";
import {
  invalidateSegmentAudioDuration,
  syncManuscriptAudioTimeline,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import {
  buildEstimatedAudioAlignment,
  reconcileTimedWordsToDisplayTokens,
  rescaleSegmentAudioAlignment,
  wordCuesToTimedWords,
} from "@/lib/wordHighlight";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import { segmentAudioAlignmentSchema, type ProcessedManuscript, type SegmentType } from "@/types";
import {
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  validateAndNormalizeWordAlignment,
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
        if (prop in target) return (target as any)[prop];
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
  resetTtsCacheForTesting();
  if (savedKokoroUrl === undefined) {
    delete process.env.KOKORO_TTS_URL;
  } else {
    process.env.KOKORO_TTS_URL = savedKokoroUrl;
  }
});

describe("P1-C Word-Level Audio Alignment", () => {
  it("1. Validates monotonic WordBoundary cues after stream completion and rejects/falls back on missing, negative, out-of-order, incomplete, or overshooting cues", () => {
    const cleanText = "L'inflation recule à 2,1 % en France.";
    const valid = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [
        { text: "L'", offsetSec: 0.05, durationSec: 0.15 },
        { text: "inflation", offsetSec: 0.22, durationSec: 0.5 },
        { text: "recule", offsetSec: 0.75, durationSec: 0.4 },
        { text: "à", offsetSec: 1.18, durationSec: 0.1 },
        { text: "2,1 %", offsetSec: 1.32, durationSec: 0.5 },
        { text: "en", offsetSec: 1.85, durationSec: 0.15 },
        { text: "France.", offsetSec: 2.02, durationSec: 0.42 },
      ],
    });

    assert.equal(valid.alignment.alignmentSource, "edge_word_boundary");
    assert.equal(valid.alignment.audioDuration, 2.5);
    assert.equal(valid.alignment.words.length, 7);
    assert.ok(valid.alignment.words.every((w) => w.start >= 0 && w.end >= w.start && w.end <= 2.5));
    assert.equal(segmentAudioAlignmentSchema.safeParse(valid.alignment).success, true);

    // Missing boundaries -> estimated fallback (never throws)
    const missing = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [],
    });
    assert.equal(missing.alignment.alignmentSource, "estimated");
    assert.ok(missing.alignment.words.length > 0);
    assert.ok(missing.alignment.words.every((w) => w.end <= 2.5));

    // Negative offset -> estimated fallback
    const negative = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [{ text: "L'inflation", offsetSec: -0.1, durationSec: 0.5 }],
    });
    assert.equal(negative.alignment.alignmentSource, "estimated");

    // Out-of-order offsets -> estimated fallback
    const outOfOrder = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [
        { text: "L'", offsetSec: 0.5, durationSec: 0.2 },
        { text: "inflation", offsetSec: 0.3, durationSec: 0.4 },
        { text: "recule", offsetSec: 0.9, durationSec: 0.3 },
        { text: "en", offsetSec: 1.3, durationSec: 0.2 },
        { text: "France", offsetSec: 1.6, durationSec: 0.4 },
      ],
    });
    assert.equal(outOfOrder.alignment.alignmentSource, "estimated");

    // Incomplete boundaries (<50% lexical coverage) -> estimated fallback
    const incomplete = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [{ text: "France", offsetSec: 1.9, durationSec: 0.4 }],
    });
    assert.equal(incomplete.alignment.alignmentSource, "estimated");

    // Overshooting audioDuration -> estimated fallback
    const overshoot = validateAndNormalizeWordAlignment({
      cleanText,
      audioDuration: 2.5,
      rawBoundaries: [
        { text: "L'", offsetSec: 0.1, durationSec: 0.2 },
        { text: "inflation", offsetSec: 0.4, durationSec: 0.5 },
        { text: "recule", offsetSec: 1.0, durationSec: 0.4 },
        { text: "en", offsetSec: 1.5, durationSec: 0.2 },
        { text: "France.", offsetSec: 2.2, durationSec: 0.7 },
      ],
    });
    assert.equal(overshoot.alignment.alignmentSource, "estimated");
  });

  it("2. Associates Edge WordBoundary alignment cleanly and populates estimated alignment on Kokoro .wav synthesis without breaking TTS", async () => {
    const edgeText = "Le Sénat adopte le budget 2026.";
    let receivedText = "";
    const edgeResult = await synthesizeSpeechServer({
      text: edgeText,
      voice: "fr-FR-RemyMultilingualNeural",
      edgeSynthesizer: async (cleanText) => {
        // Le handler envoie le texte parlé normalisé au moteur (carte
        // affichage → parlé, Milestone 2 partie C item 2c) : le faux moteur
        // doit donc renvoyer des limites sur les mots parlés, pas sur « 2026. ».
        receivedText = cleanText;
        const { alignment, words } = validateAndNormalizeWordAlignment({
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
          alignment,
          mimeType: "audio/mp3",
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts",
        };
      },
    });

    assert.equal(edgeResult.providerUsed, "msedge-tts");
    assert.equal(edgeResult.mimeType, "audio/mp3");
    assert.equal(edgeResult.alignment?.alignmentSource, "edge_word_boundary");
    assert.equal(edgeResult.alignment?.words.length, 6);

    // Le moteur a reçu le texte parlé ; le résultat porte les jetons affichés.
    assert.equal(
      receivedText,
      "Le Sénat adopte le budget deux mille vingt-six.",
    );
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

    // Kokoro .wav synthesis returns estimated alignment synchronized to .wav duration
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/synthesize";
    const wavBuf = buildTinyWavBuffer(2.4, 24000);
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      })) as typeof fetch;

    const kokoroResult = await synthesizeSpeechServer({
      text: "La réforme entre en vigueur.",
      voice: "ff_siwis",
    });
    assert.equal(kokoroResult.providerUsed, "kokoro");
    assert.equal(kokoroResult.mimeType, "audio/wav");
    assert.equal(kokoroResult.durationSec, 2.4);
    assert.equal(kokoroResult.alignment?.alignmentSource, "estimated");
    assert.equal(kokoroResult.alignment?.audioDuration, 2.4);
    assert.ok((kokoroResult.alignment?.words.length || 0) >= 4);
    assert.ok(kokoroResult.alignment!.words.every((w) => w.end <= 2.4));
  });

  it("3. Reconciles French apostrophe tokens, rescales alignment, invalidates on narration edit, and renders via persisted segment.audioAlignment", () => {
    const reconciled = reconcileTimedWordsToDisplayTokens(
      "L'État français investit aujourd'hui.",
      [
        { text: "L'", offsetSec: 0.05, durationSec: 0.15 },
        { text: "État", offsetSec: 0.2, durationSec: 0.3 },
        { text: "français", offsetSec: 0.55, durationSec: 0.5 },
        { text: "investit", offsetSec: 1.1, durationSec: 0.5 },
        { text: "aujourd'hui.", offsetSec: 1.65, durationSec: 0.6 },
      ],
      2.4
    );
    assert.equal(reconciled.length, 4);
    assert.equal(reconciled[0].text, "L'État");
    assert.equal(reconciled[0].offsetSec, 0.05);
    assert.equal(reconciled[0].durationSec, 0.45);

    const alignment = buildEstimatedAudioAlignment("Le plan climat démarre demain.", 2.0);
    const rescaled = rescaleSegmentAudioAlignment(alignment, 4.0);
    assert.equal(rescaled.audioDuration, 4.0);
    assert.equal(rescaled.words[rescaled.words.length - 1].end, 4.0);
    assert.ok(wordCuesToTimedWords(rescaled.words).length === 5);

    // Narration edit invalidates stale audioAlignment alongside audioDuration
    const seg: SegmentType = {
      id: "seg-align-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "Texte initial vérifié.",
      texts: [
        {
          type: "text",
          line_id: 1,
          text: "Texte initial vérifié.",
          displayText: "Texte initial vérifié.",
          who: "default",
          start: 0,
          end: 2.0,
        },
      ],
      audioDuration: 2.0,
      audioAlignment: alignment,
      start: 0,
      end: 2.0,
    };

    const invalidated = invalidateSegmentAudioDuration(seg);
    assert.equal(invalidated.audioDuration, undefined);
    assert.equal(invalidated.audioAlignment, undefined);

    const updated = updateSegmentNarrationText(seg, "Nouveau texte éditorial.");
    assert.equal(updated.audioDuration, undefined);
    assert.equal(updated.audioAlignment, undefined);

    // Rescaling when measured audioDuration changes in syncManuscriptAudioTimeline
    const pm: ProcessedManuscript = {
      meta: { title: "Align Test" },
      segments: [{ ...seg }],
      media: [],
      manuscriptIndex: 0,
    };
    const synced = syncManuscriptAudioTimeline([pm], { "0:seg-align-1": { duration: 3.0 } });
    assert.equal(synced.manuscripts[0].segments[0].audioDuration, 3.0);
    assert.equal(synced.manuscripts[0].segments[0].audioAlignment?.audioDuration, 3.0);

    // Rendering via persisted seg.audioAlignment alone (no ttsWordsBySegment map) succeeds cleanly
    const { timelineSpec } = buildTimelineSpecFromManuscripts(synced.manuscripts);
    const ctx = makeMockCanvasContext();
    const cache = createSceneGeometryCache();
    assert.doesNotThrow(() => {
      renderFrameAtTime(ctx, {
        timeSec: 1.2,
        manuscripts: synced.manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        playerConfig: buildDefaultConfig("p1c-test").player,
        sceneCache: cache,
      });
    });
  });
});
