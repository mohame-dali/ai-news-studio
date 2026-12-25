import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { getDefaultTtsVoice, getSafeZoneRect, motionConfig } from "@/config/motionConfig";
import { buildDeterministicHookVariants } from "@/lib/articleGenerator";
import { buildDefaultConfig } from "@/lib/constants";
import {
  applySegmentAiVisualReview,
  applySegmentLicenseCertification,
  evaluateSegmentMediaRights,
  formatMediaAttributionText,
  isAiReconstructionMedia,
  isDocumentaryPhotoCertificationAllowed,
} from "@/lib/renderedMedia";
import { computeStoryProgressIndicatorLayout } from "@/scenes/kineticTypography";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import { d3ChartRenderer } from "@/scenes/templates/D3ChartScene";
import { whiteboardRenderer } from "@/scenes/templates/WhiteboardScene";
import { buildGdeltD3ChartScene } from "@/services/gdeltService";
import {
  buildSynchronizedAudioOnlyExport,
  clearClientTtsCaches,
  resolveEffectiveVoice,
  setCachedTtsAudioBuffer,
  type AudioBufferLike,
} from "@/services/ttsService";
import type { ProcessedManuscript, SegmentType, Tab } from "@/types";
import { createAppServer } from "../../server.ts";
import {
  resetGdeltCacheForTesting,
  resetNewsDiscoveryCachesForTesting,
} from "../../server/handlers/scrapingHandler.ts";
import {
  generateCloudflareAiImageServer,
  generatePollinationsImageServer,
  resetMediaProviderCachesForTesting,
  validateLocalComfyUiUrl,
} from "../../server/handlers/mediaHandler.ts";
import {
  normalizeEdgeVoiceId,
  normalizeKokoroVoiceId,
  parseWavDurationSeconds,
  probeKokoroAvailability,
  resetTtsCacheForTesting,
  shutdownKokoroWorkerForTesting,
  synthesizeSpeechServer,
} from "../../server/handlers/ttsHandler.ts";

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  "KOKORO_TTS_URL",
  "KOKORO_PYTHON_PATH",
  "COMFYUI_BASE_URL",
  "COMFYUI_MEDIA_DIR",
  "COMFYUI_OUTPUT_DIR",
  "MEDIA_CACHE_DIR",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "POLLINATIONS_API_KEY",
  "GEMINI_API_KEY",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) {
  savedEnv[k] = process.env[k];
}

const publicDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function makeServer(
  cwd: string,
  opts?: { fetchImpl?: typeof fetch }
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({
    distDir: path.join(cwd, "dist"),
    cwd,
    ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl, lookupImpl: publicDnsLookup } : {}),
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  server.closeIdleConnections?.();
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

function buildTestWavBuffer(durationSec = 1.25, sampleRate = 24000): Buffer {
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

function makeRecordingCanvasContext() {
  const texts: Array<{ text: string; x: number; y: number }> = [];
  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
  const noop = () => {};
  const grad = { addColorStop: noop };

  const canvasStub = {
    width: 1080,
    height: 1920,
    getContext: () => ctx,
  };

  const ctx = {
    canvas: canvasStub,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "top",
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
    filter: "none",
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clip: noop,
    clearRect: noop,
    setLineDash: noop,
    getLineDash: () => [],
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    fill: noop,
    stroke: noop,
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (txt: string) => ({ width: txt.length * 8 }),
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
    },
    rect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
    },
    roundRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
    },
    fillText: (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x, y });
    },
    strokeText: (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x, y });
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts, rects };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  return {
    id: overrides.id ?? "seg-p3",
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text: "Séquence de test éditorial P3.",
    texts: [
      {
        type: "text",
        line_id: 1,
        text: "Séquence de test éditorial P3.",
        displayText: "Séquence de test éditorial P3.",
        who: "default",
        start: 0,
        end: 4,
      },
    ],
    start: 0,
    end: 4,
    ...overrides,
  };
}

afterEach(async () => {
  await shutdownKokoroWorkerForTesting();
  globalThis.fetch = originalFetch;
  clearClientTtsCaches();
  resetGdeltCacheForTesting();
  resetNewsDiscoveryCachesForTesting();
  resetMediaProviderCachesForTesting();
  resetTtsCacheForTesting();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
});

describe("P3 GDELT Context, Local Kokoro/ComfyUI Engines & Retention Controls", () => {
  it("1. Serves GDELT DOC 2.0 context with 60m cache, >=5.2s rate spacing, graceful degradation, and D3 chart mapping", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p3-gdelt-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });

    const gdeltCalls: Array<{ url: string; at: number }> = [];
    let shouldDegrade = false;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      if (urlStr.startsWith("https://api.gdeltproject.org/api/v2/doc/doc")) {
        gdeltCalls.push({ url: urlStr, at: Date.now() });
        if (shouldDegrade) {
          return new Response("Please limit requests to one every 5 seconds.", { status: 429 });
        }
        return new Response(
          JSON.stringify({
            timeline: [
              {
                series: "Volume Intensity",
                data: [
                  { date: "20261201T000000Z", value: 1.24 },
                  { date: "20261202T000000Z", value: 3.85 },
                  { date: "20261203T000000Z", value: 2.1 },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });
    try {
      // 1a. Initial query hits GDELT DOC 2.0
      const res1 = await originalFetch(
        `${baseUrl}/api/news/gdelt-context?query=inflation&timespan=7d&mode=timelinevol`
      );
      assert.equal(res1.status, 200);
      const data1 = await res1.json();
      assert.equal(data1.success, true);
      assert.equal(data1.degraded, false);
      assert.equal(data1.subtitle, "Couverture médiatique mondiale — GDELT");
      assert.equal(data1.points.length, 3);
      assert.equal(gdeltCalls.length, 1);

      // 1b. Second identical request hits 60-min server cache
      const res2 = await originalFetch(
        `${baseUrl}/api/news/gdelt-context?query=inflation&timespan=7d&mode=timelinevol`
      );
      const data2 = await res2.json();
      assert.equal(data2.isCached, true);
      assert.equal(gdeltCalls.length, 1);

      // 1c. Build D3 chart scene helper sets explicit GDELT source label & query window
      const chartSpec = buildGdeltD3ChartScene(data1, { title: "Attention : Inflation" });
      assert.equal(chartSpec.type, "d3-chart");
      assert.equal(chartSpec.provenance, "PUBLIC_DATA");
      assert.equal(chartSpec.subtitle, "Couverture médiatique mondiale — GDELT");
      assert.equal(chartSpec.sourceLabel, "Couverture médiatique mondiale — GDELT");
      assert.match(chartSpec.note || "", /7 jours/);
      assert.match(chartSpec.note || "", /inflation/);

      // 1d. Refresh / second uncached call enforces >= 5.2s interval and degrades gracefully on 429
      shouldDegrade = true;
      const res3 = await originalFetch(
        `${baseUrl}/api/news/gdelt-context?query=climat&timespan=30d&mode=timelinetone`
      );
      assert.equal(res3.status, 200);
      const data3 = await res3.json();
      assert.equal(data3.success, false);
      assert.equal(data3.degraded, true);
      assert.equal(gdeltCalls.length, 3);
      assert.ok(
        gdeltCalls[1].at - gdeltCalls[0].at >= 5000,
        `Expected >=5s spacing, got ${gdeltCalls[1].at - gdeltCalls[0].at}ms`
      );
      assert.ok(
        gdeltCalls[2].at - gdeltCalls[1].at >= 950,
        `Expected >=1000ms retry delay, got ${gdeltCalls[2].at - gdeltCalls[1].at}ms`
      );
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. Supports local Kokoro-82M (ff_siwis) WAV TTS, Edge-TTS fallback, secret redaction, and voice propagation in audio-only export", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p3-kokoro-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });

    const wavBuf = buildTestWavBuffer(1.5, 24000);
    assert.equal(parseWavDurationSeconds(wavBuf), 1.5);

    const kokoroServer = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if ((req.url === "/v1/audio/speech" || req.url === "/tts") && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
          assert.equal(body.voice, "ff_siwis");
          assert.equal(body.lang_code, "f");
          res.writeHead(200, { "Content-Type": "audio/wav" });
          res.end(wavBuf);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => kokoroServer.listen(0, "127.0.0.1", () => resolve()));
    const kAddr = kokoroServer.address();
    assert.ok(kAddr && typeof kAddr === "object");
    const secretKokoroUrl = `http://127.0.0.1:${kAddr.port}`;
    process.env.KOKORO_TTS_URL = secretKokoroUrl;
    process.env.KOKORO_PYTHON_PATH = "/private/internal/venv/bin/python3";

    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const avail = await probeKokoroAvailability();
      assert.equal(avail.available, true);
      assert.equal(avail.mode, "http");

      // /api/tts/health and /api/tts/voices must NEVER leak local paths or URLs
      const healthText = await (await originalFetch(`${baseUrl}/api/tts/health`)).text();
      assert.equal(healthText.includes(secretKokoroUrl), false);
      assert.equal(healthText.includes("/private/internal/venv"), false);

      const voicesJson = await (await originalFetch(`${baseUrl}/api/tts/voices`)).json();
      assert.equal(voicesJson.kokoroAvailable, true);
      assert.equal(voicesJson.defaultVoice, "fr-FR-RemyMultilingualNeural");
      assert.equal(voicesJson.voices[0].id, "fr-FR-RemyMultilingualNeural");
      assert.equal(voicesJson.voices[0].label, "Rémy (Multilingue)");
      assert.equal(voicesJson.voices[0].provider, "msedge-tts");
      assert.ok(voicesJson.voices.some((v: { id: string }) => v.id === "ff_siwis"));

      // Direct Kokoro synthesis produces WAV and exact duration
      const kokoroRes = await synthesizeSpeechServer({
        text: "Bonjour la France.",
        voice: "ff_siwis",
      });
      assert.equal(kokoroRes.providerUsed, "kokoro");
      assert.equal(kokoroRes.mimeType, "audio/wav");
      assert.equal(kokoroRes.durationSec, 1.5);
      assert.ok(kokoroRes.words.length === 3);

      // Explicit Edge-TTS neural voices route directly to msedge-tts even when Kokoro is active
      for (const explicitEdgeVoice of ["fr-FR-RemyMultilingualNeural", "fr-FR-DeniseNeural"]) {
        let routedEdgeVoice = "";
        const explicitEdgeRes = await synthesizeSpeechServer({
          text: `Test explicite ${explicitEdgeVoice}.`,
          voice: explicitEdgeVoice,
          edgeSynthesizer: async (_text, voice) => {
            routedEdgeVoice = voice;
            return {
              audioBase64: Buffer.from("ID3").toString("base64"),
              durationSec: 1.25,
              words: [{ text: "Test", offsetSec: 0, durationSec: 0.4 }],
              mimeType: "audio/mpeg",
              voice,
              providerUsed: "msedge-tts",
            };
          },
        });
        assert.equal(explicitEdgeRes.providerUsed, "msedge-tts");
        assert.equal(routedEdgeVoice, explicitEdgeVoice);
        assert.equal(explicitEdgeRes.voice, explicitEdgeVoice);
      }

      // Voice resolution honors tab override -> config.people.default.voice -> Remy fallback
      assert.equal(
        resolveEffectiveVoice({ tabVoice: "ff_siwis", configVoice: "fr-FR-HenriNeural" }),
        "ff_siwis"
      );
      assert.equal(
        resolveEffectiveVoice({ configVoice: "fr-FR-HenriNeural" }),
        "fr-FR-HenriNeural"
      );
      assert.equal(
        resolveEffectiveVoice({ configVoice: "fr-FR-RemyMultilingualNeural", kokoroActive: true }),
        "fr-FR-RemyMultilingualNeural"
      );

      // Synchronized audio export queries per-tab / global voice rather than hardcoded Denise
      const requestedVoices: string[] = [];
      const tab1: Tab = {
        storyId: "story-1",
        voice: "ff_siwis",
        manuscript: {
          meta: { title: "Sujet 1", pubdate: "2026-12-03", byline: "Rédaction" },
          segments: [makeSegment({ id: "s1", text: "Texte un avec Kokoro." })],
        },
      };
      const tab2: Tab = {
        storyId: "story-2",
        manuscript: {
          meta: { title: "Sujet 2", pubdate: "2026-12-03", byline: "Rédaction" },
          segments: [makeSegment({ id: "s2", text: "Texte deux voix globale." })],
        },
      };
      const fakeBuf = (dur: number): AudioBufferLike => ({
        duration: dur,
        numberOfChannels: 1,
        sampleRate: 24000,
        length: Math.round(dur * 24000),
        getChannelData: () => new Float32Array(Math.round(dur * 24000)),
      });
      setCachedTtsAudioBuffer("Texte un avec Kokoro.", "ff_siwis", fakeBuf(2.0) as AudioBuffer);
      setCachedTtsAudioBuffer("Texte deux voix globale.", "fr-FR-HenriNeural", fakeBuf(3.0) as AudioBuffer);

      const audioExport = await buildSynchronizedAudioOnlyExport([tab1, tab2], {
        voice: "fr-FR-HenriNeural",
        fetcher: async (_text, voice) => {
          requestedVoices.push(voice);
          return {
            audioBase64: "",
            durationSec: voice === "ff_siwis" ? 2.0 : 3.0,
            words: [],
            voice,
          };
        },
      });
      assert.deepEqual(requestedVoices, ["ff_siwis", "fr-FR-HenriNeural"]);
      assert.equal(audioExport.synced.cues.length, 2);
      assert.equal(audioExport.synced.totalDuration, 5.0);
      assert.equal(audioExport.wav.blob.type, "audio/wav");
    } finally {
      await closeServer(server);
      await closeServer(kokoroServer);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }

    // Fallback when KOKORO_TTS_URL is offline (must redact secret URL if any error occurs)
    delete process.env.KOKORO_PYTHON_PATH;
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:19999";
    resetTtsCacheForTesting();
    let fallbackReason = "";
    const fbRes = await synthesizeSpeechServer({
      text: "Test de repli.",
      voice: "ff_siwis",
      edgeSynthesizer: async (_text, voice) => ({
        audioBase64: Buffer.from("ID3").toString("base64"),
        durationSec: 1.1,
        words: [{ text: "Test", offsetSec: 0, durationSec: 0.4 }],
        mimeType: "audio/mpeg",
        voice,
        providerUsed: "msedge-tts",
      }),
    });
    fallbackReason = fbRes.fallbackReason || "";
    assert.equal(fbRes.providerUsed, "msedge-tts");
    assert.equal(fbRes.fallbackUsed, true);
    assert.equal(fbRes.voice, "fr-FR-RemyMultilingualNeural");
    assert.equal(fallbackReason.includes("127.0.0.1:19999"), false);

    // Voice normalization & legacy 'fr-FR-standard' migration checks
    assert.equal(motionConfig.tts.defaultVoice, "fr-FR-RemyMultilingualNeural");
    assert.equal(getDefaultTtsVoice(false), "fr-FR-RemyMultilingualNeural");
    assert.equal(getDefaultTtsVoice(true), "ff_siwis");
    assert.equal(buildDefaultConfig().people.default.voice, "fr-FR-RemyMultilingualNeural");
    assert.equal(resolveEffectiveVoice({ configVoice: "fr-FR-standard" }), "fr-FR-RemyMultilingualNeural");
    assert.equal(
      resolveEffectiveVoice({ configVoice: "fr-FR-standard", kokoroActive: true }),
      "ff_siwis"
    );

    assert.equal(normalizeKokoroVoiceId("fr-FR-standard"), "ff_siwis");
    assert.equal(normalizeKokoroVoiceId(""), "ff_siwis");
    assert.equal(normalizeKokoroVoiceId("unknown-voice"), "ff_siwis");
    assert.equal(normalizeKokoroVoiceId("kokoro:ff_siwis"), "ff_siwis");

    assert.equal(normalizeEdgeVoiceId("fr-FR-standard"), "fr-FR-RemyMultilingualNeural");
    assert.equal(normalizeEdgeVoiceId(""), "fr-FR-RemyMultilingualNeural");
    assert.equal(normalizeEdgeVoiceId("unknown-voice"), "fr-FR-RemyMultilingualNeural");
    assert.equal(normalizeEdgeVoiceId("ff_siwis"), "fr-FR-RemyMultilingualNeural");
    assert.equal(normalizeEdgeVoiceId("fr-FR-HenriNeural"), "fr-FR-HenriNeural");
    assert.equal(normalizeEdgeVoiceId("fr-FR-DeniseNeural"), "fr-FR-DeniseNeural");

    // Legacy 'fr-FR-standard' sent to synthesizeSpeechServer normalizes to fr-FR-RemyMultilingualNeural before Edge-TTS
    resetTtsCacheForTesting();
    let seenEdgeVoice = "";
    const legacyRes = await synthesizeSpeechServer({
      text: "Voix héritée normalisée.",
      voice: "fr-FR-standard",
      edgeSynthesizer: async (_text, voice) => {
        seenEdgeVoice = voice;
        return {
          audioBase64: Buffer.from("ID3").toString("base64"),
          durationSec: 1.0,
          words: [],
          mimeType: "audio/mpeg",
          voice,
          providerUsed: "msedge-tts",
        };
      },
    });
    assert.equal(seenEdgeVoice, "fr-FR-RemyMultilingualNeural");
    assert.equal(legacyRes.voice, "fr-FR-RemyMultilingualNeural");

    // Local Python Kokoro non-zero exit / missing espeak-ng logs stderr reason and falls back cleanly to Edge-TTS
    delete process.env.KOKORO_TTS_URL;
    const pyTmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p3-py-espeak-"));
    const isWin = process.platform === "win32";
    const fakePyPath = path.join(pyTmpDir, isWin ? "mock-python.cmd" : "fake-python.sh");
    await fs.promises.writeFile(
      fakePyPath,
      isWin
        ? "@echo off\r\necho RuntimeError: espeak-ng not installed on system 1>&2\r\nexit /b 1\r\n"
        : "#!/bin/sh\necho 'RuntimeError: espeak-ng not installed on system' >&2\nexit 1\n",
      isWin ? "utf8" : { mode: 0o755 }
    );
    process.env.KOKORO_PYTHON_PATH = fakePyPath;
    resetTtsCacheForTesting();

    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnLogs.push(args.map(String).join(" "));
    };
    try {
      const espeakFbRes = await synthesizeSpeechServer({
        text: "Test repli espeak-ng.",
        voice: "ff_siwis",
        edgeSynthesizer: async (_text, voice) => ({
          audioBase64: Buffer.from("ID3").toString("base64"),
          durationSec: 1.2,
          words: [{ text: "Test", offsetSec: 0, durationSec: 0.4 }],
          mimeType: "audio/mpeg",
          voice,
          providerUsed: "msedge-tts",
        }),
      });
      assert.equal(espeakFbRes.providerUsed, "msedge-tts");
      assert.equal(espeakFbRes.fallbackUsed, true);
      assert.equal(espeakFbRes.voice, "fr-FR-RemyMultilingualNeural");
      assert.ok(
        warnLogs.some((msg) => msg.includes("espeak-ng")),
        `Expected stderr warn mentioning espeak-ng, got: ${warnLogs.join(" | ")}`
      );
      assert.equal(
        warnLogs.some((msg) => msg.includes(fakePyPath)),
        false,
        "Python path must be redacted from logs"
      );
    } finally {
      console.warn = origWarn;
      await fs.promises.rm(pyTmpDir, { recursive: true, force: true });
    }
  });

  it("3. Enforces localhost-only ComfyUI generation, path confinement, documentary certification ban, and Canvas Reconstitution visuelle badge", async () => {
    // 3a. SSRF host validation
    assert.equal(validateLocalComfyUiUrl("http://127.0.0.1:8188").hostname, "127.0.0.1");
    assert.equal(validateLocalComfyUiUrl("http://localhost:8188").hostname, "localhost");
    assert.throws(() => validateLocalComfyUiUrl("https://evil.example.com:8188"));
    assert.throws(() => validateLocalComfyUiUrl("http://192.168.1.50:8188"));
    assert.throws(() => validateLocalComfyUiUrl("http://169.254.169.254/latest"));

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p3-comfy-"));
    const genDir = path.join(tmpDir, "generated-media");
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.COMFYUI_MEDIA_DIR = genDir;

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=",
      "base64"
    );

    const comfyServer = http.createServer((req, res) => {
      if (req.url === "/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ system: { os: "linux" } }));
        return;
      }
      if (req.url === "/prompt" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "prompt-p3-1" }));
        return;
      }
      if (req.url === "/history/prompt-p3-1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "prompt-p3-1": {
              outputs: {
                "9": {
                  images: [{ filename: "reconst_00001.png", subfolder: "", type: "output" }],
                },
              },
            },
          })
        );
        return;
      }
      if (req.url?.startsWith("/view?")) {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(tinyPng);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => comfyServer.listen(0, "127.0.0.1", () => resolve()));
    const cAddr = comfyServer.address();
    assert.ok(cAddr && typeof cAddr === "object");
    process.env.COMFYUI_BASE_URL = `http://127.0.0.1:${cAddr.port}`;

    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const health = await (await originalFetch(`${baseUrl}/api/media/comfyui/health`)).json();
      assert.equal(health.available, true);
      assert.equal(JSON.stringify(health).includes(genDir), false);

      const genRes = await originalFetch(`${baseUrl}/api/media/comfyui/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Hémicycle parlementaire de nuit" }),
      });
      assert.equal(genRes.status, 200);
      const genJson = await genRes.json();
      assert.equal(genJson.success, true);
      assert.equal(genJson.item.provider, "generated");
      assert.equal(genJson.item.provenance, "AI_RECONSTRUCTION");
      assert.equal(genJson.item.license, "AI Reconstruction (Local ComfyUI)");
      assert.match(genJson.item.attribution, /^ⓘ Reconstitution visuelle/);
      assert.equal(JSON.stringify(genJson).includes(genDir), false);

      // Generated file is served cleanly with nosniff and traversal is rejected
      const servedRes = await originalFetch(`${baseUrl}${genJson.item.url}`);
      assert.equal(servedRes.status, 200);
      assert.equal(servedRes.headers.get("x-content-type-options"), "nosniff");

      const traversalRes = await originalFetch(`${baseUrl}/api/media/generated/..%2Fpackage.json`);
      assert.ok(traversalRes.status === 400 || traversalRes.status === 404);

      // Documentary certification is strictly refused
      const aiSegment = makeSegment({
        id: "seg-ai",
        mainMedia: {
          type: "image",
          provider: "generated",
          provenance: "AI_RECONSTRUCTION",
          generatedByAi: true,
          visualStatus: "pending_review",
          url: genJson.item.url,
          license: "AI Reconstruction (Local ComfyUI)",
          licenseValidated: false,
          author: "ComfyUI Local",
          source: "ComfyUI IA",
          imageAsset: { id: "gen-1", size: { width: 1024, height: 1024 } },
        },
      });
      assert.equal(isAiReconstructionMedia(aiSegment.mainMedia), true);
      assert.equal(isDocumentaryPhotoCertificationAllowed(aiSegment.mainMedia), false);
      const certAttempt = applySegmentLicenseCertification(aiSegment, true);
      assert.equal(certAttempt.ok, false);

      // Unreviewed AI asset stays blocked until human visual review approves it
      const unreviewedEval = evaluateSegmentMediaRights(aiSegment);
      assert.equal(unreviewedEval.isAiReconstruction, true);
      assert.equal(unreviewedEval.aiVisualStatus, "pending_review");
      assert.equal(unreviewedEval.isBlocked, true);

      const aiReviewed = applySegmentAiVisualReview(aiSegment, "approved", "Éditeur Chef");
      assert.equal(aiReviewed.ok, true);
      const rightsEval = evaluateSegmentMediaRights(aiReviewed.segment);
      assert.equal(rightsEval.isAiReconstruction, true);
      assert.equal(rightsEval.aiVisualStatus, "approved");
      assert.equal(rightsEval.isBlocked, false);
      assert.equal(rightsEval.requiresCertification, false);
      assert.match(
        formatMediaAttributionText(aiReviewed.segment.mainMedia),
        /^ⓘ Reconstitution visuelle/
      );

      // Stripping provenance on a generated image triggers hard block
      const spoofedSeg = makeSegment({
        id: "seg-ai-spoof",
        mainMedia: {
          type: "image",
          provider: "generated",
          url: genJson.item.url,
          license: "CC-BY 4.0",
          licenseValidated: true,
          imageAsset: { id: "gen-2", size: { width: 1024, height: 1024 } },
        },
      });
      assert.equal(evaluateSegmentMediaRights(spoofedSeg).isBlocked, true);

      // Canvas frame renderer ALWAYS draws "Reconstitution visuelle" disclosure badge on ComfyUI image
      const manuscript: ProcessedManuscript = {
        meta: { title: "Reconstitution", pubdate: "2026-12-03", byline: "Rédaction" },
        segments: [aiReviewed.segment],
      };
      const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
      const { ctx, texts } = makeRecordingCanvasContext();
      const loadedImages = new Map<string, HTMLImageElement | null>([
        [genJson.item.url, { naturalWidth: 1024, naturalHeight: 1024 } as HTMLImageElement],
      ]);
      renderFrameAtTime(ctx, {
        timeSec: 1.0,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
        showLogo: false,
      });
      assert.ok(
        texts.some((t) => t.text.includes("Reconstitution visuelle")),
        "Canvas frame must render 'Reconstitution visuelle' disclosure badge for ComfyUI image"
      );
    } finally {
      await closeServer(server);
      await closeServer(comfyServer);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. Generates 3 A/B hook variants, renders safeZone callouts on D3Chart & Whiteboard, and keeps 5-story progress indicator clear of chrome", () => {
    // 4a. Deterministic 3 A/B hook variants
    const variants = buildDeterministicHookVariants({
      primaryHook: "42 milliards d'euros bloqués au budget européen cette semaine.",
      title: "Budget européen : bras de fer à Bruxelles",
      facts: [
        { fact: "42 milliards d'euros sont concernés par le gel budgétaire.", number: "42 milliards €" },
        { fact: "La France pourrait voir 4 milliards d'euros suspendus en 2027." },
        { fact: "Le vote décisif aura lieu jeudi au Parlement européen." },
      ],
      beats: {
        quoi: "Gel de 42 milliards d'euros de crédits européens.",
        pourquoi: "Désaccord sur les règles de déficit.",
        pourLaFrance: "4 milliards d'euros d'aides régionales menacés.",
      },
    });
    assert.equal(variants.length, 3);
    assert.equal(new Set(variants).size, 3);

    // 4b. Micro-context callout on D3Chart & Whiteboard renders inside safeZone & invalidates cache
    const safeZone = getSafeZoneRect(1080, 1920);
    const cache = createSceneGeometryCache();
    const { ctx: d3Ctx, texts: d3Texts } = makeRecordingCanvasContext();
    const d3Spec = {
      type: "d3-chart" as const,
      provenance: "PUBLIC_DATA" as const,
      chartKind: "bar" as const,
      title: "Déficit public",
      unit: "%",
      data: [
        { label: "2024", value: 5.5 },
        { label: "2025", value: 6.1, highlight: true },
      ],
      callout: {
        term: "PIB",
        definition: "Produit intérieur brut mesurant la richesse produite.",
      },
    };
    const baseCtx = {
      segmentId: "seg-callout",
      segment: makeSegment(),
      width: 1080,
      height: 1920,
      isVertical: true,
      currentTime: 2.0,
      segmentTime: 2.0,
      segmentDuration: 4.0,
      progress: 0.5,
      cleanCaption: "Test",
      words: [],
      motionPreset: "Actu" as const,
      safeZone,
      isDramatic: false,
      cache,
    };
    d3ChartRenderer.render(d3Ctx, d3Spec, baseCtx);
    const d3CalloutTexts = d3Texts.filter((t) => t.text.includes("PIB") || t.text.includes("Produit intérieur"));
    assert.ok(d3CalloutTexts.length > 0);
    d3CalloutTexts.forEach((t) => {
      assert.ok(t.x >= safeZone.left && t.x <= safeZone.right);
      assert.ok(t.y >= safeZone.top && t.y <= safeZone.bottom);
    });

    // Mutating callout definition invalidates cache and reflects updated text
    const { ctx: d3Ctx2, texts: d3Texts2 } = makeRecordingCanvasContext();
    d3ChartRenderer.render(
      d3Ctx2,
      { ...d3Spec, callout: { term: "BCE", definition: "Banque centrale européenne." } },
      baseCtx
    );
    assert.ok(d3Texts2.some((t) => t.text.includes("BCE")));

    const { ctx: wbCtx, texts: wbTexts } = makeRecordingCanvasContext();
    whiteboardRenderer.render(
      wbCtx,
      {
        type: "whiteboard",
        provenance: "ORIGINAL_GRAPHIC",
        headline: "Mécanisme budgétaire",
        paperStyle: "grid",
        elements: [{ kind: "box", label: "Étape 1", xNorm: 0.1, yNorm: 0.1, wNorm: 0.8, hNorm: 0.2 }],
        callout: { term: "OQTF", definition: "Obligation de quitter le territoire français." },
      },
      baseCtx
    );
    const wbCallout = wbTexts.filter((t) => t.text.includes("OQTF") || t.text.includes("Obligation"));
    assert.ok(wbCallout.length > 0);
    wbCallout.forEach((t) => {
      assert.ok(t.x >= safeZone.left && t.x <= safeZone.right);
      assert.ok(t.y >= safeZone.top && t.y <= safeZone.bottom);
    });

    // 4c. 5-story segmented progress indicator geometry stays strictly inside safeZone & clear of chrome/logo/subtitles
    const leftChromeRightX = safeZone.left + 260;
    const layout = computeStoryProgressIndicatorLayout({
      safeZone,
      canvasWidth: 1080,
      isVertical: true,
      totalStories: 5,
      activeStoryIndex: 2,
      storyProgress: 0.5,
      leftOccupiedRightX: leftChromeRightX,
      rowY: safeZone.top + 4,
      rowHeight: 40,
    });
    assert.ok(layout !== null);
    assert.equal(layout!.segments.length, 5);
    assert.deepEqual(
      layout!.segments.map((s) => s.label),
      ["01", "02", "03", "04", "05"]
    );
    assert.equal(layout!.segments[0].state, "completed");
    assert.equal(layout!.segments[2].state, "active");
    assert.equal(layout!.segments[4].state, "upcoming");
    assert.ok(layout!.container.x > leftChromeRightX);
    assert.ok(layout!.container.x + layout!.container.width <= safeZone.right);
    assert.ok(layout!.container.y >= safeZone.top);
    assert.ok(layout!.container.y + layout!.container.height < safeZone.bottom);
  });

  it("5. Supports cloudflare-ai, pollinations & google-ai-studio AI reconstruction providers, /api/media/cached storage, missing-key/429 guards, and mandatory Reconstitution visuelle badge", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p3-cloud-ai-"));
    const cacheDir = path.join(tmpDir, "cached-media");
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.MEDIA_CACHE_DIR = cacheDir;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.POLLINATIONS_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.COMFYUI_BASE_URL = "http://127.0.0.1:19888";

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=",
      "base64"
    );

    const outboundCalls: Array<{
      url: string;
      method: string;
      authHeader: string | null;
      googApiKey: string | null;
      bodyText: string;
    }> = [];

    let pollinationsRequireAuth = true;
    let geminiForce429 = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      const headersObj = new Headers(init?.headers || {});
      const authHeader = headersObj.get("authorization");
      const googApiKey = headersObj.get("x-goog-api-key");
      const bodyText = typeof init?.body === "string" ? init.body : "";
      outboundCalls.push({
        url: urlStr,
        method: init?.method || "GET",
        authHeader,
        googApiKey,
        bodyText,
      });

      if (urlStr.startsWith("https://api.cloudflare.com/client/v4/accounts/")) {
        return new Response(tinyPng, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }

      if (urlStr.startsWith("https://gen.pollinations.ai/image/")) {
        if (pollinationsRequireAuth && !authHeader) {
          return new Response("Unauthorized", { status: 401 });
        }
        return new Response(tinyPng, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }

      if (
        urlStr ===
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent"
      ) {
        if (geminiForce429) {
          return new Response(
            JSON.stringify({ error: { code: 429, message: "Resource exhausted" } }),
            { status: 429, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: "image/png",
                        data: tinyPng.toString("base64"),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      // 5a. Missing credentials status & guards
      const statusMissing = await (
        await originalFetch(`${baseUrl}/api/media/ai-providers`)
      ).json();
      assert.equal(statusMissing.success, true);
      assert.equal(statusMissing.providers["cloudflare-ai"].configured, false);
      assert.equal(statusMissing.providers["cloudflare-ai"].available, false);
      assert.equal(statusMissing.providers.pollinations.configured, false);
      assert.equal(statusMissing.providers["google-ai-studio"].configured, false);
      assert.equal(statusMissing.providers["google-ai-studio"].available, false);

      const cfMissingRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "cloudflare-ai",
          prompt: "Architecture solaire européenne",
        }),
      });
      assert.equal(cfMissingRes.status, 503);
      const cfMissingJson = await cfMissingRes.json();
      assert.equal(cfMissingJson.success, false);
      assert.equal(cfMissingJson.configured, false);
      assert.equal(outboundCalls.length, 0);

      const geminiMissingRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google-ai-studio",
          prompt: "Réseau ferroviaire européen",
        }),
      });
      assert.equal(geminiMissingRes.status, 503);
      const geminiMissingJson = await geminiMissingRes.json();
      assert.equal(geminiMissingJson.success, false);
      assert.equal(geminiMissingJson.configured, false);
      assert.match(geminiMissingJson.error, /GEMINI_API_KEY/);
      assert.equal(outboundCalls.length, 0);

      // Missing Pollinations key omits Authorization header and handles 401 cleanly
      const polMissingRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pollinations",
          prompt: "Pont ferroviaire européen",
        }),
      });
      assert.equal(polMissingRes.status, 503);
      const polMissingJson = await polMissingRes.json();
      assert.equal(polMissingJson.success, false);
      assert.equal(polMissingJson.configured, false);
      assert.match(polMissingJson.error, /POLLINATIONS_API_KEY/);
      assert.equal(outboundCalls[0].authHeader, null);

      // 5b. Configure credentials and test all cloud providers via HTTP endpoints
      const cfAccount = "cf_acct_test_123456";
      const cfToken = "cf_secret_token_abcdef";
      const polKey = "pol_secret_key_xyz789";
      const geminiKey = "AIzaGeminiTestSecret987654";
      process.env.CLOUDFLARE_ACCOUNT_ID = cfAccount;
      process.env.CLOUDFLARE_API_TOKEN = cfToken;
      process.env.POLLINATIONS_API_KEY = polKey;
      process.env.GEMINI_API_KEY = geminiKey;
      pollinationsRequireAuth = false;

      const statusConfigured = await (
        await originalFetch(`${baseUrl}/api/media/ai-providers`)
      ).json();
      assert.equal(statusConfigured.providers["cloudflare-ai"].configured, true);
      assert.equal(statusConfigured.providers["cloudflare-ai"].available, true);
      assert.equal(statusConfigured.providers.pollinations.configured, true);
      assert.equal(statusConfigured.providers.pollinations.available, true);
      assert.equal(statusConfigured.providers["google-ai-studio"].configured, true);
      assert.equal(statusConfigured.providers["google-ai-studio"].available, true);

      // Cloudflare Workers AI route -> binary PNG -> /api/media/cached/...
      const cfRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "cloudflare-ai",
          prompt: "Réseau électrique européen",
        }),
      });
      assert.equal(cfRes.status, 200);
      const cfJson = await cfRes.json();
      assert.equal(cfJson.success, true);
      assert.equal(cfJson.item.provider, "generated");
      assert.equal(cfJson.item.provenance, "AI_RECONSTRUCTION");
      assert.equal(cfJson.item.editorialUseAllowed, true);
      assert.ok(cfJson.item.url.startsWith("/api/media/cached/ai-cf-"));
      assert.equal(JSON.stringify(cfJson).includes(cfAccount), false);
      assert.equal(JSON.stringify(cfJson).includes(cfToken), false);
      assert.equal(JSON.stringify(cfJson).includes(cacheDir), false);

      const cfOutbound = outboundCalls.find((c) =>
        c.url.includes("/ai/run/@cf/black-forest-labs/flux-1-schnell")
      );
      assert.ok(cfOutbound);
      assert.equal(
        cfOutbound.url,
        `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/@cf/black-forest-labs/flux-1-schnell`
      );
      assert.equal(cfOutbound.authHeader, `Bearer ${cfToken}`);
      assert.deepEqual(JSON.parse(cfOutbound.bodyText), {
        prompt: "Réseau électrique européen",
      });

      // Verify Cloudflare JSON base64 envelope decoding too
      const cfJsonEnvelope = await generateCloudflareAiImageServer({
        prompt: "Éolienne en mer du Nord",
        mediaDir: cacheDir,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              success: true,
              result: { image: tinyPng.toString("base64") },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )) as typeof fetch,
      });
      assert.equal(cfJsonEnvelope.ok, true);
      assert.ok(cfJsonEnvelope.item?.url.startsWith("/api/media/cached/ai-cf-"));
      assert.equal(cfJsonEnvelope.item?.provenance, "AI_RECONSTRUCTION");

      // Pollinations route -> GET https://gen.pollinations.ai/image/... -> /api/media/cached/...
      const polRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "pollinations",
          prompt: "Câble sous-marin Atlantique",
        }),
      });
      assert.equal(polRes.status, 200);
      const polJson = await polRes.json();
      assert.equal(polJson.success, true);
      assert.equal(polJson.item.provider, "generated");
      assert.equal(polJson.item.provenance, "AI_RECONSTRUCTION");
      assert.equal(polJson.item.editorialUseAllowed, true);
      assert.ok(polJson.item.url.startsWith("/api/media/cached/ai-pollinations-"));
      assert.equal(JSON.stringify(polJson).includes(polKey), false);
      assert.equal(JSON.stringify(polJson).includes(cacheDir), false);

      const polOutbound = outboundCalls.find((c) =>
        c.url.startsWith(
          `https://gen.pollinations.ai/image/${encodeURIComponent("Câble sous-marin Atlantique")}`
        )
      );
      assert.ok(polOutbound);
      assert.equal(
        polOutbound.url,
        `https://gen.pollinations.ai/image/${encodeURIComponent("Câble sous-marin Atlantique")}?model=flux&width=1080&height=1920&nologo=true`
      );
      assert.equal(polOutbound.authHeader, `Bearer ${polKey}`);

      // Google AI Studio route -> POST gemini-2.5-flash-image:generateContent -> /api/media/cached/ai-google-*
      const geminiRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google-ai-studio",
          prompt: "Hémicycle parlementaire européen",
          width: 1080,
          height: 1920,
        }),
      });
      assert.equal(geminiRes.status, 200);
      const geminiJson = await geminiRes.json();
      assert.equal(geminiJson.success, true);
      assert.equal(geminiJson.item.provider, "generated");
      assert.equal(geminiJson.item.provenance, "AI_RECONSTRUCTION");
      assert.equal(geminiJson.item.editorialUseAllowed, true);
      assert.ok(geminiJson.item.url.startsWith("/api/media/cached/ai-google-"));
      assert.equal(JSON.stringify(geminiJson).includes(geminiKey), false);
      assert.equal(JSON.stringify(geminiJson).includes(cacheDir), false);

      const geminiOutbound = outboundCalls.find((c) =>
        c.url.includes("gemini-2.5-flash-image:generateContent")
      );
      assert.ok(geminiOutbound);
      assert.equal(geminiOutbound.googApiKey, geminiKey);
      assert.deepEqual(JSON.parse(geminiOutbound.bodyText), {
        contents: [{ parts: [{ text: "Hémicycle parlementaire européen" }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "9:16" },
        },
      });

      // Verify Google AI Studio HTTP 429 quota error is sanitized and returned clearly
      geminiForce429 = true;
      const gemini429Res = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google-ai-studio",
          prompt: "Test quota",
        }),
      });
      assert.equal(gemini429Res.status, 429);
      const gemini429Json = await gemini429Res.json();
      assert.equal(gemini429Json.success, false);
      assert.match(gemini429Json.error, /Quota Google AI Studio/i);
      assert.equal(JSON.stringify(gemini429Json).includes(geminiKey), false);
      geminiForce429 = false;

      // Verify /api/media/cached/:filename serves with nosniff and blocks traversal
      const cachedCfRes = await originalFetch(`${baseUrl}${cfJson.item.url}`);
      assert.equal(cachedCfRes.status, 200);
      assert.equal(cachedCfRes.headers.get("x-content-type-options"), "nosniff");

      const cachedPolRes = await originalFetch(`${baseUrl}${polJson.item.url}`);
      assert.equal(cachedPolRes.status, 200);
      assert.equal(cachedPolRes.headers.get("x-content-type-options"), "nosniff");

      const cachedGeminiRes = await originalFetch(`${baseUrl}${geminiJson.item.url}`);
      assert.equal(cachedGeminiRes.status, 200);
      assert.equal(cachedGeminiRes.headers.get("x-content-type-options"), "nosniff");

      const cachedTraversal = await originalFetch(
        `${baseUrl}/api/media/cached/..%2Fpackage.json`
      );
      assert.ok(cachedTraversal.status === 400 || cachedTraversal.status === 404);

      // Rejects HTML/SVG payload spoofing via Pollinations
      const polHtmlReject = await generatePollinationsImageServer({
        prompt: "Test HTML reject",
        mediaDir: cacheDir,
        fetchImpl: (async () =>
          new Response("<svg><script>alert(1)</script></svg>", {
            status: 200,
            headers: { "Content-Type": "image/svg+xml" },
          })) as typeof fetch,
      });
      assert.equal(polHtmlReject.ok, false);

      // 5c. Enforce documentary certification ban, AI visual review gate & Canvas "Reconstitution visuelle" badge for all providers
      for (const item of [cfJson.item, polJson.item, geminiJson.item]) {
        const seg = makeSegment({
          id: `seg-${item.id}`,
          mainMedia: {
            type: "image",
            provider: "generated",
            provenance: "AI_RECONSTRUCTION",
            generatedByAi: true,
            visualStatus: "pending_review",
            url: item.url,
            license: item.license,
            licenseValidated: false,
            author: item.author,
            source: item.source,
            editorialUseAllowed: true,
            imageAsset: { id: item.id, size: { width: 1080, height: 1920 } },
          },
        });
        assert.equal(isAiReconstructionMedia(seg.mainMedia), true);
        assert.equal(isDocumentaryPhotoCertificationAllowed(seg.mainMedia), false);
        assert.equal(applySegmentLicenseCertification(seg, true).ok, false);

        // Unreviewed AI reconstruction must stay blocked until human visual review approves it
        const unreviewedEval = evaluateSegmentMediaRights(seg);
        assert.equal(unreviewedEval.isBlocked, true);
        assert.equal(unreviewedEval.aiVisualStatus, "pending_review");

        const reviewed = applySegmentAiVisualReview(seg, "approved", "Éditeur Chef");
        assert.equal(reviewed.ok, true);
        const evalRes = evaluateSegmentMediaRights(reviewed.segment);
        assert.equal(evalRes.isBlocked, false);
        assert.equal(evalRes.isAiReconstruction, true);
        assert.equal(evalRes.aiVisualStatus, "approved");
        assert.match(
          formatMediaAttributionText(reviewed.segment.mainMedia),
          /^ⓘ Reconstitution visuelle/
        );

        const manuscript: ProcessedManuscript = {
          meta: { title: "Reconstitution Cloud", pubdate: "2026-12-03", byline: "Rédaction" },
          segments: [reviewed.segment],
        };
        const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
        const { ctx, texts } = makeRecordingCanvasContext();
        const loadedImages = new Map<string, HTMLImageElement | null>([
          [item.url, { naturalWidth: 1080, naturalHeight: 1920 } as HTMLImageElement],
        ]);
        renderFrameAtTime(ctx, {
          timeSec: 1.0,
          manuscripts: [manuscript],
          timelineSpec,
          width: 1080,
          height: 1920,
          loadedImages,
          sceneCache: createSceneGeometryCache(),
          showLogo: false,
        });
        assert.ok(
          texts.some((t) => t.text.includes("Reconstitution visuelle")),
          `Canvas must render 'Reconstitution visuelle' badge for ${item.source}`
        );
      }
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
