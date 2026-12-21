import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TtsInvalidAudioError,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  validateAndDetectAudioPayload,
} from "../../server/handlers/ttsHandler.ts";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
  detectScriptDateConsistencyWarnings,
  evaluateEditorialValue,
} from "./editorialIntelligence";
import { evaluateScriptQuality } from "./editorialVerifier";
import { evaluateMediaCandidateEvidence } from "./mediaIntelligence";
import type { SegmentType } from "@/types";

function makeValidWavBuffer(): Buffer {
  const buf = Buffer.alloc(64);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(56, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24);
  buf.writeUInt32LE(48000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(20, 40);
  return buf;
}

describe("Live Blockers Fix (edition-mxv021yu)", () => {
  it("1. validateAndDetectAudioPayload accepts valid audio magic bytes and rejects empty/HTML/JSON/truncated payloads", () => {
    // Valid WAV
    const wavRes = validateAndDetectAudioPayload(makeValidWavBuffer());
    assert.equal(wavRes.ok, true);
    assert.equal(wavRes.mimeType, "audio/wav");

    // Valid MP3 ID3 header
    const id3Res = validateAndDetectAudioPayload(Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00"));
    assert.equal(id3Res.ok, true);
    assert.equal(id3Res.mimeType, "audio/mp3");

    // Valid MP3 MPEG1 Layer III frame sync (0xFF 0xFB 0x90 0x00)
    const mpegRes = validateAndDetectAudioPayload(Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00]));
    assert.equal(mpegRes.ok, true);
    assert.equal(mpegRes.mimeType, "audio/mp3");

    // Valid OGG
    const oggBuf = Buffer.alloc(32);
    oggBuf.write("OggS", 0, "ascii");
    const oggRes = validateAndDetectAudioPayload(oggBuf);
    assert.equal(oggRes.ok, true);
    assert.equal(oggRes.mimeType, "audio/ogg");

    // Valid FLAC
    const flacBuf = Buffer.alloc(48);
    flacBuf.write("fLaC", 0, "ascii");
    const flacRes = validateAndDetectAudioPayload(flacBuf);
    assert.equal(flacRes.ok, true);
    assert.equal(flacRes.mimeType, "audio/flac");

    // Invalid payloads
    assert.equal(validateAndDetectAudioPayload(Buffer.alloc(0)).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from("<html><body>502 Bad Gateway</body></html>")).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from('{"error":"kokoro failed"}')).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from("RIFF1234WAVEshort")).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from("WARNING: python warning on stdout")).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from([0xff, 0xff, 0xff, 0xff])).ok, false);
  });

  it("2. synthesizeSpeechServer rejects invalid/empty Edge TTS audio instead of caching or returning HTTP 200", async () => {
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
    resetTtsCacheForTesting();

    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Test audio vide",
          voice: "fr-FR-RemyMultilingualNeural",
          edgeSynthesizer: async () => ({
            audioBase64: "data:audio/mp3;base64,",
            durationSec: 1,
            words: [],
            mimeType: "audio/mp3",
            voice: "fr-FR-RemyMultilingualNeural",
            providerUsed: "msedge-tts",
          }),
        }),
      (err: unknown) => err instanceof Error
    );

    // Direct HTML error payload disguised with data URI must throw TtsInvalidAudioError when Kokoro fallback is absent
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
    resetTtsCacheForTesting();
    const htmlB64 = Buffer.from("<html>error</html>").toString("base64");
    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Test HTML déguisé",
          voice: "fr-FR-RemyMultilingualNeural",
          edgeSynthesizer: async () => {
            throw new TtsInvalidAudioError("réponse HTML inattendue");
          },
          pythonRunner: async () => Buffer.from(htmlB64, "base64"),
        }),
      (err: unknown) => err instanceof Error
    );
  });

  it("3. evaluateScriptQuality & evaluateEditorialValue penalize hollow filler and verbatim repetition", () => {
    const segments: SegmentType[] = [
      {
        id: "s1",
        type: "segment",
        style: "bottom",
        mood: "neutral",
        cameraMovement: "zoom-in",
        text: "À Dakar, la foire FIDAK met la politique économique au service des métiers traditionnels.",
      },
      {
        id: "s2",
        type: "segment",
        style: "bottom",
        mood: "neutral",
        cameraMovement: "zoom-out",
        text: "Un exemple concret de politique économique au service des métiers traditionnels.",
      },
    ];
    const source = {
      title: "Dakar : la FIDAK soutient les artisans",
      content: "À Dakar, la foire FIDAK réunit des artisans pour une politique économique dédiée aux métiers traditionnels.",
      publisher: "APS",
      pubdate: "2026-12-19T08:00:00Z",
    };

    const sq = evaluateScriptQuality(segments, source, [
      { fact: "À Dakar, la foire FIDAK met la politique économique au service des métiers traditionnels." },
    ]);
    assert.ok(sq.readability < 80, `Expected penalized readability < 80, got ${sq.readability}`);
    assert.ok(
      sq.warnings.some((w) => /r[eé]p[eé]tition/i.test(w)),
      `Expected repetition warning, got: ${sq.warnings.join(" | ")}`
    );

    const dossier = buildTraceableResearchDossier({
      title: source.title,
      publisher: source.publisher,
      pubdate: source.pubdate,
      facts: [
        { fact: "À Dakar, la foire FIDAK met la politique économique au service des métiers traditionnels." },
      ],
      sourceArticle: source,
    });
    const reasoning = analyzeEditorialResearch(dossier);
    const ev = evaluateEditorialValue({
      segments,
      reasoning,
      sourceArticle: source,
      scriptQuality: sq,
    });
    assert.ok(
      ev.findings.unnecessaryInformation.some((msg) => /remplissage g[eé]n[eé]rique/i.test(msg)),
      `Expected generic filler flag, got: ${ev.findings.unnecessaryInformation.join(" | ")}`
    );
  });

  it("4. detectScriptDateConsistencyWarnings resolves yearless Dec dates cleanly near Jan anchor (no false 344-day drift)", () => {
    const warnings = detectScriptDateConsistencyWarnings({
      segments: [
        {
          id: "seg-date",
          text: "Ouverte depuis le 19 décembre à Dakar, la foire se poursuit jusqu'au 10 janvier 2027.",
        },
      ],
      headline: "Foire de Dakar jusqu'au 9 janvier 2027",
      eventDate: "2027-01-09",
      publishedAt: "2026-12-19T09:00:00Z",
    });
    assert.equal(
      warnings.length,
      0,
      `Expected zero false-positive wraparound warnings, got: ${warnings.join(" | ")}`
    );
  });

  it("5. evaluateMediaCandidateEvidence rejects off-topic autumn leaves stock B-roll on Dakar artisans story", () => {
    const offTopic = evaluateMediaCandidateEvidence(
      {
        provider: "pixabay",
        url: "https://cdn.pixabay.com/video/autumn-leaves.mp4",
        title: "Golden autumn leaves falling in forest",
        tags: ["autumn", "leaves", "forest", "nature"],
        license: "Pixabay License",
        width: 1280,
        height: 720,
      },
      {
        articleTitle: "À Dakar, la FIDAK met les artisans à l'honneur",
        segmentText: "La foire internationale rassemble les métiers traditionnels à Dakar.",
        queryTokens: ["dakar", "fidak", "artisans", "metiers"],
        aspectRatio: "16:9",
      }
    );
    assert.equal(offTopic.accepted, false);
    assert.ok(
      offTopic.reasons.some((r) => /hors sujet/i.test(r)),
      `Expected off-topic seasonal rejection reason, got: ${offTopic.reasons.join(" | ")}`
    );
  });
});
