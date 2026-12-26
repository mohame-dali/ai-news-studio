import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  invalidateSegmentAudioDuration,
  syncManuscriptAudioTimeline,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import {
  buildPhraseWindows,
  estimateProportionalWordTimings,
  rescaleWordTimings,
  selectActivePhraseWindow,
} from "@/lib/wordHighlight";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts, getSocialSafeZoneGrid } from "@/scenes/renderSpec";
import {
  segmentSchema,
  wordTimingSpanSchema,
  type ProcessedManuscript,
  type SegmentType,
} from "@/types";
import {
  estimateProportionalWordTimings as serverEstimateProportionalWordTimings,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  validateAndNormalizeWordAlignment,
} from "../../server/handlers/ttsHandler.ts";
import {
  buildBroadcastAudioFilterGraph,
  buildMuxFfmpegArgs,
  EXPORT_LOUDNORM_FILTER,
  muxFrameSequenceToMp4,
  resolveBundledAudioAssetPath,
  setTranscodeCommandRunnerForTesting,
  TranscodeValidationError,
  validateFrameSequenceHeader,
} from "../../server/handlers/transcodeHandler.ts";

const originalFetch = globalThis.fetch;
const savedKokoroUrl = process.env.KOKORO_TTS_URL;

interface RecordedSubtitleCall {
  texts: Array<{ text: string; fillStyle: string; x: number; y: number }>;
  fillColors: string[];
  calls: string[];
}

function makeRecordingCanvasContext(
  width = 1080,
  height = 1920
): { ctx: CanvasRenderingContext2D; record: RecordedSubtitleCall } {
  const record: RecordedSubtitleCall = {
    texts: [],
    fillColors: [],
    calls: [],
  };
  const noop = () => {};
  const grad = { addColorStop: noop };
  const state: Record<string, unknown> = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    font: "16px sans-serif",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
  };
  let tx = 0;
  let ty = 0;
  const stack: Array<{ tx: number; ty: number; fillStyle: unknown }> = [];

  const ctx = new Proxy(
    {
      canvas: { width, height },
      save: () => {
        stack.push({ tx, ty, fillStyle: state.fillStyle });
        record.calls.push("save");
      },
      restore: () => {
        const prev = stack.pop();
        if (prev) {
          tx = prev.tx;
          ty = prev.ty;
          state.fillStyle = prev.fillStyle;
        }
        record.calls.push("restore");
      },
      translate: (dx: number, dy: number) => {
        tx += dx;
        ty += dy;
        record.calls.push(`translate(${dx.toFixed(1)},${dy.toFixed(1)})`);
      },
      scale: (sx: number, sy: number) => {
        record.calls.push(`scale(${sx.toFixed(3)},${sy.toFixed(3)})`);
      },
      rotate: (rad: number) => {
        record.calls.push(`rotate(${rad.toFixed(3)})`);
      },
      beginPath: () => {
        record.calls.push("beginPath");
      },
      roundRect: (x: number, y: number, w: number, h: number, r: number) => {
        const f = String(state.fillStyle);
        record.fillColors.push(f);
        record.calls.push(`roundRect(${f},${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)},${r})`);
      },
      rect: (x: number, y: number, w: number, h: number) => {
        record.calls.push(`rect(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const f = String(state.fillStyle);
        record.fillColors.push(f);
        record.calls.push(`fillRect(${f},${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`);
      },
      fill: () => {
        const f = String(state.fillStyle);
        record.fillColors.push(f);
        record.calls.push(`fill(${f})`);
      },
      stroke: noop,
      clip: noop,
      arc: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      drawImage: noop,
      fillText: (text: string, x: number, y: number) => {
        const fillStyle = String(state.fillStyle);
        record.fillColors.push(fillStyle);
        record.texts.push({ text, fillStyle, x: tx + x, y: ty + y });
        record.calls.push(`fillText(${text}|${fillStyle}|${(tx + x).toFixed(1)},${(ty + y).toFixed(1)})`);
      },
      strokeText: (text: string, x: number, y: number) => {
        record.calls.push(`strokeText(${text},${(tx + x).toFixed(1)},${(ty + y).toFixed(1)})`);
      },
      measureText: (t: string) => ({ width: Math.max(8, t.length * 16) }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
    } as unknown as CanvasRenderingContext2D,
    {
      get(target, prop) {
        if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
        if (prop in state) return state[prop as string];
        return noop;
      },
      set(_target, prop, value) {
        state[prop as string] = value;
        return true;
      },
    }
  );

  return { ctx, record };
}

function buildPcmWavWithTone(
  durationSec: number,
  sampleRate = 24000,
  options: { activeWindows?: Array<{ start: number; end: number; amp: number }> } = {}
): Buffer {
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = totalSamples * 2;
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

  const windows = options.activeWindows ?? [{ start: 0, end: durationSec, amp: 0.45 }];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;
    for (const w of windows) {
      if (t >= w.start && t <= w.end) {
        sample = Math.sin(2 * Math.PI * 220 * t) * w.amp;
        break;
      }
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

function build16x16ValidJpeg(tmpDir: string): Buffer {
  const samplePath = path.join(tmpDir, "_sample-16x16.jpg");
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "color=c=0x0D0D09:s=16x16", "-frames:v", "1", samplePath],
    { stdio: "ignore" }
  );
  return fs.readFileSync(samplePath);
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetTtsCacheForTesting();
  setTranscodeCommandRunnerForTesting(null);
  if (savedKokoroUrl === undefined) {
    delete process.env.KOKORO_TTS_URL;
  } else {
    process.env.KOKORO_TTS_URL = savedKokoroUrl;
  }
});

describe("P3.9 Word-Level Caption Sync & Broadcast Audio Ducking", () => {
  it("1. Extracts monotonic wordTimings from msedge-tts WordBoundary events and provides deterministic Kokoro/Piper proportional fallback", async () => {
    const text = "La Banque centrale maintient ses taux directeurs inchangés.";

    const edgeRes = await synthesizeSpeechServer({
      text,
      voice: "fr-FR-RemyMultilingualNeural",
      edgeSynthesizer: async (cleanText) => {
        const normalized = validateAndNormalizeWordAlignment({
          cleanText,
          audioDuration: 3.6,
          rawBoundaries: [
            { text: "La", offsetSec: 0.05, durationSec: 0.18 },
            { text: "Banque", offsetSec: 0.25, durationSec: 0.42 },
            { text: "centrale", offsetSec: 0.65, durationSec: 0.5 },
            { text: "maintient", offsetSec: 1.2, durationSec: 0.48 },
            { text: "ses", offsetSec: 1.72, durationSec: 0.22 },
            { text: "taux", offsetSec: 1.98, durationSec: 0.35 },
            { text: "directeurs", offsetSec: 2.38, durationSec: 0.55 },
            { text: "inchangés.", offsetSec: 2.98, durationSec: 0.58 },
          ],
        });
        return {
          audioBase64: `data:audio/mp3;base64,${Buffer.from("ID3mock").toString("base64")}`,
          durationSec: 3.6,
          words: normalized.words,
          wordTimings: normalized.wordTimings,
          alignment: normalized.alignment,
          mimeType: "audio/mp3",
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts",
        };
      },
    });

    assert.equal(edgeRes.providerUsed, "msedge-tts");
    assert.ok(Array.isArray(edgeRes.wordTimings) && edgeRes.wordTimings.length === 8);
    for (let i = 0; i < edgeRes.wordTimings!.length; i++) {
      const span = edgeRes.wordTimings![i];
      assert.equal(wordTimingSpanSchema.safeParse(span).success, true);
      assert.ok(span.startSec >= 0 && span.endSec >= span.startSec && span.endSec <= 3.6);
      if (i > 0) {
        assert.ok(
          span.startSec >= edgeRes.wordTimings![i - 1].endSec,
          "wordTimings must be monotonic and non-overlapping"
        );
      }
    }

    // Kokoro WAV synthesis produces deterministic proportional wordTimings
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/synthesize";
    const wavBuf = buildPcmWavWithTone(2.8, 24000);
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      })) as typeof fetch;

    const kokoroRes = await synthesizeSpeechServer({
      text: "Le plan ferroviaire accélère dès cet été.",
      voice: "ff_siwis",
    });
    assert.equal(kokoroRes.providerUsed, "kokoro");
    assert.equal(kokoroRes.durationSec, 2.8);
    assert.ok(kokoroRes.wordTimings && kokoroRes.wordTimings.length === 7);
    assert.equal(kokoroRes.wordTimings![0].startSec, 0);
    assert.equal(kokoroRes.wordTimings![kokoroRes.wordTimings!.length - 1].endSec, 2.8);

    // Server & client proportional estimators match deterministically and ManuscriptSegment accepts wordTimings
    const serverFallback = serverEstimateProportionalWordTimings(
      "Les ministres européens adoptent un nouveau paquet budgétaire.",
      4.0
    );
    const clientFallback = estimateProportionalWordTimings(
      "Les ministres européens adoptent un nouveau paquet budgétaire.",
      4.0
    );
    assert.deepEqual(serverFallback, clientFallback);
    assert.equal(serverFallback[0].startSec, 0);
    assert.equal(serverFallback[serverFallback.length - 1].endSec, 4.0);

    const seg: SegmentType = {
      id: "seg-p39-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "Les ministres européens adoptent un nouveau paquet budgétaire.",
      texts: [
        {
          type: "text",
          line_id: 1,
          text: "Les ministres européens adoptent un nouveau paquet budgétaire.",
          displayText: "Les ministres européens adoptent un nouveau paquet budgétaire.",
          who: "default",
          start: 0,
          end: 4.0,
        },
      ],
      audioDuration: 4.0,
      wordTimings: clientFallback,
      start: 0,
      end: 4.0,
    };
    assert.equal(segmentSchema.safeParse(seg).success, true);

    const rescaled = rescaleWordTimings(clientFallback, 6.0);
    assert.equal(rescaled[rescaled.length - 1].endSec, 6.0);

    const pm: ProcessedManuscript = {
      meta: { title: "Budget UE", pubdate: "2026-12-01", byline: "Rédaction" },
      segments: [seg],
      media: [],
    };
    const synced = syncManuscriptAudioTimeline([pm], { "0:seg-p39-1": { duration: 6.0 } });
    assert.equal(
      synced.manuscripts[0].segments[0].wordTimings?.[rescaled.length - 1].endSec,
      6.0
    );

    assert.equal(invalidateSegmentAudioDuration(seg).wordTimings, undefined);
    assert.equal(updateSegmentNarrationText(seg, "Autre phrase de test.").wordTimings, undefined);
  });

  it("2. Renders 4-6 word phrase windows inside 9:16 bottom safe zone with deterministic #FACC15 active-word highlight", () => {
    const caption =
      "Les ministres européens négocient ce soir un nouvel accord énergétique décisif pour l'hiver prochain.";
    const timings = estimateProportionalWordTimings(caption, 6.0);

    // 14 words -> cleanly partitioned into 3 phrase windows of [5, 5, 4] words (each within 4..6 words)
    const timedWords = timings.map((t) => ({
      text: t.word,
      offsetSec: t.startSec,
      durationSec: t.endSec - t.startSec,
    }));
    const windows = buildPhraseWindows(timedWords, 4, 6);
    assert.equal(windows.length, 3);
    for (const w of windows) {
      assert.ok(w.words.length >= 4 && w.words.length <= 6, `Expected 4-6 words, got ${w.words.length}`);
    }

    const midWindow = selectActivePhraseWindow(timedWords, 3.0, { minWords: 4, maxWords: 6 });
    assert.ok(midWindow && midWindow.windowIndex === 1 && midWindow.activeLocalWordIndex >= 0);

    const seg: SegmentType = {
      id: "seg-p39-sub",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: caption,
      texts: [
        {
          type: "text",
          line_id: 1,
          text: caption,
          displayText: caption,
          who: "default",
          start: 0,
          end: 6.0,
        },
      ],
      audioDuration: 6.0,
      wordTimings: timings,
      start: 0,
      end: 6.0,
    };
    const manuscript: ProcessedManuscript = {
      meta: { title: "Énergie", pubdate: "2026-12-01", byline: "Rédaction" },
      segments: [seg],
      media: [],
    };
    const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
    const grid = getSocialSafeZoneGrid(1080, 1920);

    for (const stylePreset of ["e24-modern", "le-jour-en-clair"] as const) {
      const targetWord = timings[7];
      const probeTime = (targetWord.startSec + targetWord.endSec) / 2;

      const preview = makeRecordingCanvasContext(1080, 1920);
      const exporter = makeRecordingCanvasContext(1080, 1920);

      const previewRes = renderFrameAtTime(preview.ctx, {
        timeSec: probeTime,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        stylePreset,
        sceneCache: createSceneGeometryCache(),
      });
      renderFrameAtTime(exporter.ctx, {
        timeSec: probeTime,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        stylePreset,
        sceneCache: createSceneGeometryCache(),
      });

      assert.ok(previewRes && previewRes.subtitleBox);
      assert.deepEqual(preview.record.calls, exporter.record.calls);

      // Strictly inside 9:16 bottom safe zone (y: 1520..1740)
      assert.ok(
        previewRes.subtitleBox.y >= grid.subtitleZone.top - 1 &&
          previewRes.subtitleBox.y + previewRes.subtitleBox.height <= grid.subtitleZone.bottom + 1,
        `Subtitle box [${previewRes.subtitleBox.y}..${previewRes.subtitleBox.y + previewRes.subtitleBox.height}] must stay inside [1520..1740]`
      );

      // Only the 4-6 word phrase window is displayed (first word is NOT drawn during middle window)
      assert.equal(
        preview.record.texts.some((t) => t.text === "Les"),
        false,
        "Words from earlier phrase windows must not render"
      );
      const highlightedDraws = preview.record.texts.filter(
        (t) => t.fillStyle.toUpperCase() === "#FACC15"
      );
      assert.ok(
        highlightedDraws.some((t) => t.text === targetWord.word),
        `Active spoken word '${targetWord.word}' must be highlighted in #FACC15 under ${stylePreset}`
      );
      if (stylePreset === "e24-modern") {
        assert.ok(preview.record.fillColors.some((c) => c.toUpperCase() === "#FDFAF3"));
        assert.ok(preview.record.fillColors.some((c) => c.toUpperCase() === "#0D0D09"));
      } else {
        assert.ok(preview.record.fillColors.some((c) => c.toUpperCase() === "#002664"));
      }
    }
  });

  it("3. Builds FFmpeg sidechaincompress ducking + loudnorm filtergraph, enforces asset confinement, and muxes real MP4 audio", async () => {
    // Path confinement checks on backgroundMusicAsset
    const validMusicPath = resolveBundledAudioAssetPath("/assets/ambient-news-bed.wav");
    assert.ok(validMusicPath && validMusicPath.endsWith(path.join("public", "assets", "ambient-news-bed.wav")));
    assert.throws(() => resolveBundledAudioAssetPath("../package.json"), TranscodeValidationError);
    assert.throws(() => resolveBundledAudioAssetPath("/assets/../../etc/passwd"), TranscodeValidationError);
    assert.throws(() => resolveBundledAudioAssetPath("http://evil.example/bed.wav"), TranscodeValidationError);
    assert.throws(
      () =>
        validateFrameSequenceHeader({
          fps: 30,
          width: 1080,
          height: 1920,
          frameCount: 30,
          expectedDuration: 1,
          frameFormat: "jpeg",
          audioByteLength: 1000,
          musicVolume: 2.5,
        }),
      TranscodeValidationError
    );

    // Filtergraph builder: with music vs musicVolume = 0 degradation
    // P6 : le room tone est activé par défaut et ajoute [room_tone] au mix.
    // On l'épingle à false ici pour tester le graphe musique + 1 cue seul
    // (narration + musique duckée + 1 cue = 3 entrées).
    const duckedGraph = buildBroadcastAudioFilterGraph({
      hasMusic: true,
      musicVolume: 0.35,
      expectedDuration: 8.0,
      transitionCueTimestampsSec: [4.0],
      roomToneEnabled: false,
    });
    // Comportement par défaut (P6) : le room tone ajoute une 4e entrée.
    const duckedGraphWithRoomTone = buildBroadcastAudioFilterGraph({
      hasMusic: true,
      musicVolume: 0.35,
      expectedDuration: 8.0,
      transitionCueTimestampsSec: [4.0],
    });
    assert.ok(duckedGraphWithRoomTone.filterComplex);
    assert.ok(duckedGraphWithRoomTone.filterComplex.includes("[room_tone]"));
    assert.ok(duckedGraphWithRoomTone.filterComplex.includes("amix=inputs=4:duration=first"));
    assert.ok(duckedGraph.filterComplex);
    assert.ok(duckedGraph.filterComplex.includes("sidechaincompress=threshold=0.02:ratio=6:attack=25:release=350"));
    assert.ok(duckedGraph.filterComplex.includes("amix=inputs=3:duration=first"));
    assert.ok(duckedGraph.filterComplex.includes(EXPORT_LOUDNORM_FILTER));
    assert.equal(duckedGraph.audioMapLabel, "[aout]");

    // Même épingle ici : sans elle, le room tone par défaut (P6) fait
    // émettre -filter_complex même quand la musique est muette.
    const argsMuted = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 30,
      expectedDuration: 4.0,
      backgroundMusicPath: validMusicPath,
      musicVolume: 0,
      roomToneEnabled: false,
    });
    assert.equal(argsMuted.includes("-filter_complex"), false);
    const afIdx = argsMuted.indexOf("-af");
    assert.ok(afIdx >= 0 && argsMuted[afIdx + 1] === EXPORT_LOUDNORM_FILTER);
    // Comportement par défaut (P6) : même muet, le room tone construit un
    // graphe narration + room tone, donc -filter_complex est présent.
    const argsMutedWithRoomTone = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 30,
      expectedDuration: 4.0,
      backgroundMusicPath: validMusicPath,
      musicVolume: 0,
    });
    const fcIdx = argsMutedWithRoomTone.indexOf("-filter_complex");
    assert.ok(fcIdx >= 0);
    assert.ok(argsMutedWithRoomTone[fcIdx + 1].includes("[room_tone]"));
    assert.ok(argsMutedWithRoomTone[fcIdx + 1].includes("amix=inputs=2:duration=first"));
    assert.equal(argsMutedWithRoomTone.includes("-af"), false);
    assert.ok(argsMutedWithRoomTone.includes("[aout]"));

    // Real FFmpeg verification (1.5s video + speech-level narration WAV + ambient-news-bed.wav)
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p39-ffmpeg-duck-"));
    try {
      const fps = 10;
      const durationSec = 1.5;
      const frameCount = Math.round(fps * durationSec);
      const jpegBytes = build16x16ValidJpeg(tmpDir);
      for (let i = 0; i < frameCount; i++) {
        await fs.promises.writeFile(
          path.join(tmpDir, `frame-${String(i).padStart(6, "0")}.jpg`),
          jpegBytes
        );
      }

      const wavPath = path.join(tmpDir, "audio.wav");
      await fs.promises.writeFile(
        wavPath,
        buildPcmWavWithTone(durationSec, 24000, {
          activeWindows: [{ start: 0.1, end: 0.8, amp: 0.5 }],
        })
      );

      const outDucked = path.join(tmpDir, "ducked.mp4");
      const muxedDucked = await muxFrameSequenceToMp4({
        framePattern: path.join(tmpDir, "frame-%06d.jpg"),
        audioPath: wavPath,
        outputPath: outDucked,
        fps,
        expectedDuration: durationSec,
        backgroundMusicPath: validMusicPath,
        musicVolume: 0.35,
        transitionCueTimestampsSec: [0.85],
      });
      assert.ok(muxedDucked.probe.formatName.split(",").includes("mp4"));
      assert.ok(muxedDucked.probe.streams.some((s) => s.codec_name === "h264"));
      assert.ok(muxedDucked.probe.streams.some((s) => s.codec_name === "aac"));
      assert.ok(Math.abs(muxedDucked.probe.duration - durationSec) <= 0.4);

      const outZeroVol = path.join(tmpDir, "narration-only.mp4");
      const muxedZeroVol = await muxFrameSequenceToMp4({
        framePattern: path.join(tmpDir, "frame-%06d.jpg"),
        audioPath: wavPath,
        outputPath: outZeroVol,
        fps,
        expectedDuration: durationSec,
        backgroundMusicPath: validMusicPath,
        musicVolume: 0,
      });
      assert.ok(muxedZeroVol.probe.streams.some((s) => s.codec_name === "aac"));
      assert.ok(Math.abs(muxedZeroVol.probe.duration - durationSec) <= 0.4);
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
