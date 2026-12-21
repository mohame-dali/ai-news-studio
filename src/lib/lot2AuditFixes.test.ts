import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { Readable } from "node:stream";
import {
  MAX_MEDIA_PRELOAD_CONCURRENCY,
  MAX_TTS_EXPORT_CONCURRENCY,
  encodeFrameSequenceBundle,
  encodeSilentWavBlob,
  isExportAbortError,
  prepareExportSession,
  runWithConcurrencyLimit,
} from "../services/videoExportRecorder.ts";
import { waitAndSeekVideoForExport } from "../scenes/videoFrameSampler.ts";
import {
  buildMuxFfmpegArgs,
  formatFfmpegFailureStderr,
  handleTranscodeRequest,
  isDigitalSilenceWav,
  parseFrameSequenceStreamToWorkDir,
  setTranscodeCommandRunnerForTesting,
  validateFrameSequenceHeader,
} from "../../server/handlers/transcodeHandler.ts";
import { createAppServer } from "../../server.ts";
import type { ProcessedManuscript } from "../types/index.ts";

function makeTestManuscript(segmentCount: number): ProcessedManuscript {
  return {
    meta: {
      title: "Édition de test Lot 2",
      voice: "fr-FR-HenriNeural",
    },
    segments: Array.from({ length: segmentCount }, (_, idx) => ({
      id: `seg-${idx + 1}`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      start: idx * 3,
      end: (idx + 1) * 3,
      text: `Voici la phrase numéro ${idx + 1} du sujet de test vérifié.`,
      texts: [
        {
          type: "text",
          line_id: idx + 1,
          text: `Voici la phrase numéro ${idx + 1} du sujet de test vérifié.`,
          displayText: `Voici la phrase numéro ${idx + 1} du sujet de test vérifié.`,
        },
      ],
      mainMedia: {
        type: "image",
        url: `https://upload.wikimedia.org/wikipedia/commons/test-${idx + 1}.jpg`,
        licenseValidated: true,
        source: "Wikimedia Commons",
        license: "CC BY 4.0",
      },
    })),
  };
}

describe("Lot 2 — Fiabilisation E2, parallélisation bornée E1 et optimisation FFmpeg/ANFS E3", () => {
  it("1. E2 regression: PreviewOutput avoids stale tabs closure and removes redundant updatePreview() before opening DownloadModal", () => {
    const previewPath = path.resolve(
      process.cwd(),
      "src/components/EditPage/Preview/PreviewOutput.tsx"
    );
    const previewSrc = fs.readFileSync(previewPath, "utf8");

    const updateStart = previewSrc.indexOf("const updatePreview");
    const downloadClickStart = previewSrc.indexOf("const handleDownloadClick");
    const useEffectStart = previewSrc.indexOf("useEffect(() =>", downloadClickStart);
    assert.ok(updateStart > 0 && downloadClickStart > updateStart && useEffectStart > downloadClickStart);

    const updateBody = previewSrc.slice(updateStart, downloadClickStart);
    const downloadClickBody = previewSrc.slice(downloadClickStart, useEffectStart);

    assert.match(
      updateBody,
      /useGlobalState\.getState\(\)\.tabs/,
      "updatePreview must read fresh store tabs instead of persisting a stale closure"
    );
    assert.doesNotMatch(
      downloadClickBody,
      /updatePreview\s*\(/,
      "handleDownloadClick must not call updatePreview() redundantly before DownloadModal"
    );
    assert.match(
      downloadClickBody,
      /revalidateApprovedTabs\s*\(/,
      "handleDownloadClick must still revalidate approved tabs"
    );
    assert.match(
      downloadClickBody,
      /useGlobalState\.getState\(\)\.tabs/,
      "handleDownloadClick must read latest tabs from store"
    );

    const modalPath = path.resolve(
      process.cwd(),
      "src/components/EditPage/Preview/DownloadModal.tsx"
    );
    const modalSrc = fs.readFileSync(modalPath, "utf8");
    assert.match(modalSrc, /handleCancelExport/, "DownloadModal must provide explicit cancel handler");
    assert.match(modalSrc, /new AbortController\(\)/, "DownloadModal must create an AbortController per export");
    assert.match(modalSrc, /Annuler l&apos;export/, "DownloadModal must expose explicit cancel button during processing");
    assert.match(modalSrc, /EXPORT_PHASE_LABELS/, "DownloadModal must display explicit export phase labels");
    assert.match(modalSrc, /useGlobalState\.getState\(\)/, "DownloadModal must read fresh validated state on export start");
  });

  it("2. E1 concurrency: caps Edge-TTS at <= 2 simultaneous calls and media preload at <= 4", async () => {
    assert.equal(MAX_TTS_EXPORT_CONCURRENCY, 2);
    assert.equal(MAX_MEDIA_PRELOAD_CONCURRENCY, 4);

    let activeTts = 0;
    let maxActiveTts = 0;
    let activePreload = 0;
    let maxActivePreload = 0;

    const manuscript = makeTestManuscript(6);
    const session = await prepareExportSession(
      [manuscript],
      undefined,
      {
        title: "test-lot2",
        exportType: "Vertical",
        logo: false,
        audio: true,
        voice: true,
        music: false,
      },
      undefined,
      {
        preloadImageImpl: async () => {
          activePreload += 1;
          maxActivePreload = Math.max(maxActivePreload, activePreload);
          await new Promise((r) => setTimeout(r, 15));
          activePreload -= 1;
          return null;
        },
        fetchTts: async (text, voice) => {
          activeTts += 1;
          maxActiveTts = Math.max(maxActiveTts, activeTts);
          await new Promise((r) => setTimeout(r, 20));
          activeTts -= 1;
          return {
            audioBase64: "data:audio/mp3;base64,SUQz",
            durationSec: 2.0,
            words: [],
            wordTimings: [],
            mimeType: "audio/mp3",
            voice: voice || "fr-FR-HenriNeural",
            alignment: {
              audioDuration: 2.0,
              alignmentSource: "estimated",
              words: [{ word: text.split(" ")[0], start: 0, end: 0.5, confidence: 1 }],
            },
          };
        },
        decodeAudio: async () => ({
          duration: 2.0,
          numberOfChannels: 1,
          sampleRate: 24000,
          length: 48000,
          getChannelData: () => new Float32Array(48000),
        }),
      }
    );

    assert.equal(maxActiveTts, 2, `Expected exactly 2 concurrent TTS calls, got ${maxActiveTts}`);
    assert.ok(maxActiveTts <= 2, `TTS concurrency exceeded 2 (got ${maxActiveTts})`);
    assert.ok(
      maxActivePreload >= 2 && maxActivePreload <= MAX_MEDIA_PRELOAD_CONCURRENCY,
      `Expected bounded media preload concurrency 2..4, got ${maxActivePreload}`
    );
    assert.equal(session.cues.length, 6);
  });

  it("3. E1 cancellation & seek optimization: aborts cleanly and avoids 120ms wait when video is unready/aligned", async () => {
    const controller = new AbortController();
    let started = 0;

    await assert.rejects(
      () =>
        runWithConcurrencyLimit(
          [1, 2, 3, 4, 5, 6],
          2,
          async (n) => {
            started += 1;
            if (n === 2) {
              controller.abort();
            }
            await new Promise((r) => setTimeout(r, 15));
            return n;
          },
          controller.signal
        ),
      (err: unknown) => isExportAbortError(err)
    );
    assert.ok(started <= 3, `Expected remaining tasks not to start after abort (started=${started})`);

    // waitAndSeekVideoForExport must return immediately (well below 120ms) when unready or already aligned
    const t0 = Date.now();
    const unreadyResult = await waitAndSeekVideoForExport(
      { readyState: 0, duration: 10, currentTime: 0, error: null } as unknown as HTMLVideoElement,
      4.5
    );
    const alignedResult = await waitAndSeekVideoForExport(
      { readyState: 2, duration: 10, currentTime: 4.5, error: null } as unknown as HTMLVideoElement,
      4.505
    );
    const elapsedMs = Date.now() - t0;

    assert.equal(unreadyResult.sought, false);
    assert.equal(unreadyResult.fallbackToPoster, true);
    assert.equal(alignedResult.sought, false);
    assert.ok(elapsedMs < 60, `Expected immediate return without 120ms wait (took ${elapsedMs}ms)`);
  });

  it("4. E3 FFmpeg args: skips -vf scale on even dimensions, keeps on odd, uses veryfast/crf20 defaults, and preserves draft & Windows guards", () => {
    const evenArgs = buildMuxFfmpegArgs({
      framePattern: "C:\\tmp\\frame-%06d.jpg",
      audioPath: "C:\\tmp\\audio.wav",
      outputPath: "C:\\tmp\\out.mp4",
      fps: 30,
      expectedDuration: 10,
      width: 1080,
      height: 1920,
    });
    assert.equal(evenArgs.includes("-vf"), false, "Even 1080x1920 must skip unnecessary -vf scale");
    assert.equal(evenArgs[evenArgs.indexOf("-preset") + 1], "veryfast");
    assert.equal(evenArgs[evenArgs.indexOf("-crf") + 1], "20");
    assert.ok(evenArgs.includes("-threads"));
    assert.ok(evenArgs.includes("-f") && evenArgs.includes("image2"));
    assert.ok(evenArgs.includes("-ar") && evenArgs.includes("48000"));
    assert.ok(evenArgs.includes("-ac") && evenArgs.includes("2"));

    const draftEvenArgs = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 30,
      expectedDuration: 10,
      width: 540,
      height: 960,
      draftMode: true,
    });
    assert.equal(draftEvenArgs.includes("-vf"), false, "Even 540x960 draft must skip -vf scale");
    assert.equal(draftEvenArgs[draftEvenArgs.indexOf("-preset") + 1], "superfast");
    assert.equal(draftEvenArgs[draftEvenArgs.indexOf("-crf") + 1], "26");

    const oddArgs = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 30,
      expectedDuration: 10,
      width: 1081,
      height: 1920,
    });
    assert.ok(oddArgs.includes("-vf"), "Odd dimension must include even-scaling -vf");
    assert.equal(oddArgs[oddArgs.indexOf("-vf") + 1], "scale=trunc(iw/2)*2:trunc(ih/2)*2");

    // Verify bounded env configuration for preset/crf
    const prevPreset = process.env.FFMPEG_PRESET;
    const prevCrf = process.env.FFMPEG_CRF;
    try {
      process.env.FFMPEG_PRESET = "invalid_preset";
      process.env.FFMPEG_CRF = "99";
      const clampedArgs = buildMuxFfmpegArgs({
        framePattern: "/tmp/frame-%06d.jpg",
        audioPath: "/tmp/audio.wav",
        outputPath: "/tmp/out.mp4",
        fps: 30,
        expectedDuration: 5,
        width: 1920,
        height: 1080,
      });
      assert.equal(clampedArgs[clampedArgs.indexOf("-preset") + 1], "veryfast");
      assert.equal(clampedArgs[clampedArgs.indexOf("-crf") + 1], "30");
    } finally {
      if (prevPreset === undefined) delete process.env.FFMPEG_PRESET;
      else process.env.FFMPEG_PRESET = prevPreset;
      if (prevCrf === undefined) delete process.env.FFMPEG_CRF;
      else process.env.FFMPEG_CRF = prevCrf;
    }

    assert.match(
      formatFfmpegFailureStderr("frame=1\nInvalid argument (EINVAL)\nQavg: nan"),
      /Invalid argument/i
    );
  });

  it("5. E3 ANFS chunk queue parser handles fragmented chunks identically and preserves isDraft + server timeouts", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lot2-anfs-test-"));
    try {
      const audioBlob = encodeSilentWavBlob(0.5, 24000);
      const audioExpected = Buffer.from(await audioBlob.arrayBuffer());
      const frame0 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
      const frame1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8, 9, 10, 0xff, 0xd9]);

      const bundle = encodeFrameSequenceBundle({
        fps: 30,
        width: 540,
        height: 960,
        expectedDuration: 0.5,
        frameFormat: "jpeg",
        audioWavBlob: audioBlob,
        frameBlobs: [new Blob([frame0]), new Blob([frame1])],
        isDraft: true,
      });
      const rawBytes = Buffer.from(await bundle.arrayBuffer());

      // Feed deliberately awkward 7-byte chunks splitting every header/length boundary
      async function* fragmented() {
        for (let offset = 0; offset < rawBytes.length; offset += 7) {
          yield rawBytes.subarray(offset, Math.min(rawBytes.length, offset + 7));
        }
      }

      const parsed = await parseFrameSequenceStreamToWorkDir(
        Readable.from(fragmented()),
        tmpDir
      );
      assert.equal(parsed.header.isDraft, true, "validateFrameSequenceHeader must preserve isDraft: true");
      assert.equal(parsed.header.frameCount, 2);
      assert.deepEqual(await fs.promises.readFile(parsed.audioPath), audioExpected);
      assert.deepEqual(await fs.promises.readFile(path.join(tmpDir, "frame-000000.jpg")), frame0);
      assert.deepEqual(await fs.promises.readFile(path.join(tmpDir, "frame-000001.jpg")), frame1);
      assert.equal(isDigitalSilenceWav(parsed.audioPath), true);

      // Verify /api/transcode/draft accepts valid isDraft: true + 540x960 and passes through mux runner
      let capturedArgs: string[] = [];
      setTranscodeCommandRunnerForTesting(async (cmd, args) => {
        if (cmd.includes("ffprobe")) {
          return {
            code: 0,
            signal: null,
            stdout: JSON.stringify({
              format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "1.0" },
              streams: [
                { codec_type: "video", codec_name: "h264", width: 540, height: 960 },
                { codec_type: "audio", codec_name: "aac" },
              ],
            }),
            stderr: "",
          };
        }
        capturedArgs = args;
        const outPath = args[args.length - 1];
        await fs.promises.writeFile(outPath, Buffer.from("fake-mp4-bytes"));
        return { code: 0, signal: null, stdout: "", stderr: "" };
      });

      const validDraftBody = JSON.stringify({
        fps: 30,
        width: 540,
        height: 960,
        expectedDuration: 1,
        isDraft: true,
        audioWavBase64: audioExpected.toString("base64"),
        framesBase64: [frame0.toString("base64")],
      });
      const req = Readable.from([Buffer.from(validDraftBody, "utf8")]) as unknown as http.IncomingMessage;
      req.method = "POST";
      req.url = "/api/transcode/draft";
      req.headers = { "content-type": "application/json", host: "127.0.0.1:3000" };
      (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: "127.0.0.1" };
      const headersSentMap = new Map<string, string | number>();
      const outChunks: Buffer[] = [];
      const { Writable } = await import("node:stream");
      const mockWritable = new Writable({
        write(chunk, _enc, cb) {
          outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        },
      });
      const res = Object.assign(mockWritable, {
        statusCode: 200,
        headersSent: false,
        setHeader: (k: string, v: string | number) => {
          headersSentMap.set(k.toLowerCase(), v);
        },
        getHeader: (k: string) => headersSentMap.get(k.toLowerCase()),
      }) as unknown as http.ServerResponse;

      await handleTranscodeRequest(req, res);
      assert.equal(res.statusCode, 200, "Valid draft request with isDraft=true and 540x960 must succeed");
      assert.equal(headersSentMap.get("x-export-mode"), "draft-non-certified");
      const watermarkHeader = headersSentMap.get("x-draft-watermark");
      assert.ok(
        watermarkHeader === "drawtext" || watermarkHeader === "drawbox-fallback",
        `Expected X-Draft-Watermark header, got ${String(watermarkHeader)}`
      );
      const vfCount = capturedArgs.filter((arg) => arg === "-vf").length;
      assert.equal(vfCount, 1, "Draft route must emit a single -vf flag for the server-side watermark");
      const vfExpr = capturedArgs[capturedArgs.indexOf("-vf") + 1] || "";
      assert.equal(vfExpr.includes("scale=trunc("), false, "Even 540x960 draft must not add unnecessary scale filter");
      assert.ok(
        vfExpr.includes("drawtext=") || vfExpr.includes("drawbox="),
        `Expected draft watermark filter in -vf, got: ${vfExpr}`
      );
      assert.equal(capturedArgs[capturedArgs.indexOf("-preset") + 1], "superfast");
      assert.equal(Buffer.concat(outChunks).toString("utf8"), "fake-mp4-bytes");

      // Verify server.ts explicit HTTP timeouts
      const srv = createAppServer();
      try {
        assert.ok(srv.requestTimeout >= 300_000);
        assert.ok(srv.headersTimeout > srv.keepAliveTimeout);
        assert.ok(srv.keepAliveTimeout >= 60_000);
      } finally {
        srv.close();
      }
    } finally {
      setTranscodeCommandRunnerForTesting(null);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
