import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  EDGE_TTS_TIMEOUT_DEFAULT_MS,
  EDGE_TTS_TIMEOUT_MAX_MS,
  EDGE_TTS_TIMEOUT_MIN_MS,
  KokoroSubprocessError,
  TtsInvalidAudioError,
  TtsUnavailableError,
  buildKokoroWorkerEnv,
  classifyEdgeTtsFailureStage,
  createEdgeTtsIpv4Agent,
  getKokoroConcurrencyStats,
  handleTtsRequest,
  isKokoroCircuitOpen,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetKokoroConcurrencyStatsForTesting,
  resetTtsCacheForTesting,
  resolveEdgeTtsTimeoutMs,
  shutdownKokoroWorkerForTesting,
  synthesizeSpeechServer,
  validateAndDetectAudioPayload,
} from "../../server/handlers/ttsHandler.ts";
import {
  OPENVERSE_MAX_CONCURRENCY,
  OPENVERSE_MIN_INTERVAL_MS,
  isOpenverseCooldownActive,
  resetMediaProviderCachesForTesting,
  resetOpenverseCooldownForTesting,
  searchOpenverseServer,
} from "../../server/handlers/mediaHandler.ts";
import {
  TtsUnavailableError as ClientTtsUnavailableError,
  clearClientTtsCaches,
  fetchEdgeTts,
  getClientTtsDegradedStats,
  resetClientTtsDegradedStateForTesting,
} from "../services/ttsService.ts";

function buildPcmWav(durationSec: number, sampleRate = 24000): Buffer {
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
  return buf;
}

describe("LOT-E: Serialized Kokoro Worker, Edge TTS IPv4 Hardening, Structured Errors & Openverse Throttle", () => {
  let savedKokoroUrl: string | undefined;
  let savedKokoroPython: string | undefined;
  let savedEdgeTimeout: string | undefined;
  let savedFetch: typeof globalThis.fetch;

  beforeEach(() => {
    savedKokoroUrl = process.env.KOKORO_TTS_URL;
    savedKokoroPython = process.env.KOKORO_PYTHON_PATH;
    savedEdgeTimeout = process.env.EDGE_TTS_TIMEOUT_MS;
    savedFetch = globalThis.fetch;
    delete process.env.KOKORO_TTS_URL;
    delete process.env.KOKORO_PYTHON_PATH;
    delete process.env.EDGE_TTS_TIMEOUT_MS;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
    resetKokoroConcurrencyStatsForTesting();
    clearClientTtsCaches();
    resetClientTtsDegradedStateForTesting();
    resetMediaProviderCachesForTesting();
    resetOpenverseCooldownForTesting();
  });

  afterEach(async () => {
    if (savedKokoroUrl === undefined) delete process.env.KOKORO_TTS_URL;
    else process.env.KOKORO_TTS_URL = savedKokoroUrl;
    if (savedKokoroPython === undefined) delete process.env.KOKORO_PYTHON_PATH;
    else process.env.KOKORO_PYTHON_PATH = savedKokoroPython;
    if (savedEdgeTimeout === undefined) delete process.env.EDGE_TTS_TIMEOUT_MS;
    else process.env.EDGE_TTS_TIMEOUT_MS = savedEdgeTimeout;
    globalThis.fetch = savedFetch;
    await shutdownKokoroWorkerForTesting();
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
    resetKokoroConcurrencyStatsForTesting();
    clearClientTtsCaches();
    resetClientTtsDegradedStateForTesting();
    resetMediaProviderCachesForTesting();
    resetOpenverseCooldownForTesting();
  });

  it("1. Serializes 4 concurrent Kokoro fallback calls (concurrency = 1) and fails queued requests fast once circuit opens", async () => {
    process.env.KOKORO_PYTHON_PATH = "/mock/python-kokoro";
    let active = 0;
    let maxObserved = 0;
    let spawnCount = 0;

    // 1a. Four concurrent successful calls must run strictly one at a time
    const okTasks = Array.from({ length: 4 }, (_, idx) =>
      synthesizeSpeechServer({
        text: `Phrase parallèle numéro ${idx + 1}.`,
        voice: "ff_siwis",
        pythonRunner: async () => {
          active += 1;
          spawnCount += 1;
          if (active > maxObserved) maxObserved = active;
          await new Promise((r) => setTimeout(r, 20));
          active -= 1;
          return buildPcmWav(1.0);
        },
      })
    );
    const okResults = await Promise.all(okTasks);
    assert.equal(okResults.length, 4);
    assert.equal(maxObserved, 1, "Kokoro mutex must cap active executions at 1");
    assert.equal(getKokoroConcurrencyStats().maxObservedActive, 1);
    assert.equal(spawnCount, 4);

    // 1b. Four concurrent failing calls where call #1 opens circuit (missing_module) must fail queued calls fast without extra spawns
    resetKokoroCircuitForTesting();
    resetTtsCacheForTesting();
    spawnCount = 0;
    active = 0;
    maxObserved = 0;

    const failTasks = Array.from({ length: 4 }, (_, idx) =>
      synthesizeSpeechServer({
        text: `Échec en rafale numéro ${idx + 1}.`,
        voice: "fr-FR-RemyMultilingualNeural",
        edgeSynthesizer: async () => {
          throw Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), {
            code: "ENOTFOUND",
          });
        },
        pythonRunner: async () => {
          active += 1;
          spawnCount += 1;
          if (active > maxObserved) maxObserved = active;
          await new Promise((r) => setTimeout(r, 25));
          active -= 1;
          throw new KokoroSubprocessError("ModuleNotFoundError: No module named 'kokoro'", {
            code: null,
            exitCode: 1,
            signal: null,
            killed: false,
            stderrTail: "ModuleNotFoundError: No module named 'kokoro'",
            kind: "missing_module",
          });
        },
      })
    );
    const settled = await Promise.allSettled(failTasks);
    assert.equal(settled.every((s) => s.status === "rejected"), true);
    assert.equal(isKokoroCircuitOpen(), true);
    assert.equal(maxObserved, 1, "Must never run > 1 Kokoro process concurrently");
    assert.equal(
      spawnCount,
      1,
      "Queued requests must re-check circuit after mutex and fail fast without spawning extra processes"
    );
  });

  it("2. Sets offline Hugging Face & UTF-8 worker env vars by default and preserves explicit overrides", () => {
    const defaultEnv = buildKokoroWorkerEnv({});
    assert.equal(defaultEnv.HF_HUB_OFFLINE, "1");
    assert.equal(defaultEnv.TRANSFORMERS_OFFLINE, "1");
    assert.equal(defaultEnv.HF_HUB_DISABLE_TELEMETRY, "1");
    assert.equal(defaultEnv.PYTHONUTF8, "1");

    const overrideEnv = buildKokoroWorkerEnv({
      HF_HUB_OFFLINE: "0",
      TRANSFORMERS_OFFLINE: "0",
      PYTHONUTF8: "0",
    });
    assert.equal(overrideEnv.HF_HUB_OFFLINE, "0");
    assert.equal(overrideEnv.TRANSFORMERS_OFFLINE, "0");
    assert.equal(overrideEnv.PYTHONUTF8, "0");

    // Verify repo-local persistent worker script exists and includes eSpeak NG guards
    const workerPath = path.resolve("server/scripts/kokoro_worker.py");
    assert.equal(fs.existsSync(workerPath), true);
    const src = fs.readFileSync(workerPath, "utf8");
    assert.match(src, /preparer_espeak/);
    assert.match(src, /reposer_espeak/);
    assert.match(src, /HF_HUB_OFFLINE/);
    assert.match(src, /TRANSFORMERS_OFFLINE/);
    assert.match(src, /EspeakWrapper/);
  });

  it("3. Validates audio magic bytes (WAV, MP3 ID3 & frame syncs, OGG, FLAC) and returns structured 502/503 JSON from /api/tts", async () => {
    assert.equal(validateAndDetectAudioPayload(buildPcmWav(0.5)).mimeType, "audio/wav");
    assert.equal(validateAndDetectAudioPayload(Buffer.from("ID3\x04\x00\x00")).mimeType, "audio/mp3");
    assert.equal(validateAndDetectAudioPayload(Buffer.from([0xff, 0xfb, 0x90, 0x00])).mimeType, "audio/mp3");
    assert.equal(validateAndDetectAudioPayload(Buffer.from([0xff, 0xf3, 0x90, 0x00])).mimeType, "audio/mp3");
    assert.equal(validateAndDetectAudioPayload(Buffer.from([0xff, 0xf2, 0x90, 0x00])).mimeType, "audio/mp3");

    const ogg = Buffer.alloc(32);
    ogg.write("OggS", 0, "ascii");
    assert.equal(validateAndDetectAudioPayload(ogg).mimeType, "audio/ogg");

    const flac = Buffer.alloc(48);
    flac.write("fLaC", 0, "ascii");
    assert.equal(validateAndDetectAudioPayload(flac).mimeType, "audio/flac");

    assert.equal(validateAndDetectAudioPayload(Buffer.alloc(0)).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from('{"error":"boom"}')).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from("<html>502</html>")).ok, false);
    assert.equal(validateAndDetectAudioPayload(Buffer.from("random garbage bytes")).ok, false);

    // Direct invalid audio rejection never resolves cleanly
    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Test rejet audio JSON.",
          voice: "fr-FR-RemyMultilingualNeural",
          edgeSynthesizer: async () => ({
            audioBase64: `data:audio/mp3;base64,${Buffer.from('{"error":"corrupt"}').toString("base64")}`,
            durationSec: 1,
            words: [],
            mimeType: "audio/mp3",
            voice: "fr-FR-RemyMultilingualNeural",
            providerUsed: "msedge-tts",
          }),
        }),
      (err: unknown) => err instanceof TtsUnavailableError || err instanceof TtsInvalidAudioError
    );

    // HTTP /api/tts returns structured 503 with edgeError & kokoroError metadata
    process.env.KOKORO_PYTHON_PATH = "/nonexistent/kokoro-python";
    const server = http.createServer(async (req, res) => {
      const handled = await handleTtsRequest(req, res);
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Trigger failure via handleTtsRequest when Edge is forced open
      await assert.rejects(
        () =>
          synthesizeSpeechServer({
            text: "Forcer circuit ouvert.",
            voice: "fr-FR-RemyMultilingualNeural",
            edgeSynthesizer: async () => {
              throw Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), {
                code: "ENOTFOUND",
              });
            },
            pythonRunner: async () => {
              throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
            },
          }),
        (err: unknown) => {
          assert.ok(err instanceof TtsUnavailableError);
          assert.equal(err.edgeError?.code, "DNS");
          assert.equal(err.kokoroError?.code, "ENOENT");
          return true;
        }
      );

      const res = await savedFetch(`${baseUrl}/api/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Test erreur structurée.", voice: "fr-FR-RemyMultilingualNeural" }),
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as {
        success: boolean;
        code: string;
        error: string;
        edgeCircuitOpen: boolean;
        edgeError?: { code: string; summary: string };
        kokoroError?: { code: string; summary: string };
      };
      assert.equal(body.success, false);
      assert.equal(body.code, "TTS_UNAVAILABLE");
      assert.equal(body.edgeCircuitOpen, true);
      assert.ok(body.edgeError?.code);
      assert.ok(body.kokoroError?.code);
      assert.ok(!body.error.includes("/nonexistent/kokoro-python"), "Must sanitize paths");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it("4. Client surfaces structured backend TTS error and serializes fallback calls when Edge circuit is open", async () => {
    const detailedMessage =
      "Synthèse vocale indisponible : circuit Edge TTS ouvert (EDGE_TTS_CIRCUIT_OPEN) et Kokoro-82M local indisponible (ENOENT).";

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          degraded: true,
          code: "TTS_UNAVAILABLE",
          edgeCircuitOpen: true,
          edgeError: { code: "EDGE_TTS_CIRCUIT_OPEN", summary: "circuit ouvert" },
          kokoroError: { code: "ENOENT", summary: "python introuvable" },
          error: detailedMessage,
        }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    await assert.rejects(
      () => fetchEdgeTts("Phrase de test client.", "fr-FR-RemyMultilingualNeural"),
      (err: unknown) => {
        assert.ok(err instanceof ClientTtsUnavailableError);
        assert.equal(err.message, detailedMessage);
        assert.equal(err.message.includes("non décodable"), false);
        assert.equal(err.edgeCircuitOpen, true);
        assert.equal(err.edgeError?.code, "EDGE_TTS_CIRCUIT_OPEN");
        assert.equal(err.kokoroError?.code, "ENOENT");
        return true;
      }
    );

    // Since edgeCircuitOpen was set, concurrent client requests for distinct texts must serialize (max 1 active)
    let activeFetches = 0;
    let maxConcurrent = 0;
    const validWavB64 = `data:audio/wav;base64,${buildPcmWav(0.5).toString("base64")}`;
    globalThis.fetch = (async () => {
      activeFetches += 1;
      if (activeFetches > maxConcurrent) maxConcurrent = activeFetches;
      await new Promise((r) => setTimeout(r, 20));
      activeFetches -= 1;
      return new Response(
        JSON.stringify({
          success: true,
          audioBase64: validWavB64,
          durationSec: 0.5,
          words: [],
          mimeType: "audio/wav",
          voice: "ff_siwis",
          providerUsed: "kokoro",
          engineUsed: "kokoro",
          fallbackUsed: true,
          edgeCircuitOpen: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    await Promise.all([
      fetchEdgeTts("Segment dégradé un.", "fr-FR-RemyMultilingualNeural"),
      fetchEdgeTts("Segment dégradé deux.", "fr-FR-RemyMultilingualNeural"),
      fetchEdgeTts("Segment dégradé trois.", "fr-FR-RemyMultilingualNeural"),
    ]);
    assert.equal(maxConcurrent, 1, "Degraded client mode must cap concurrent /api/tts calls at 1");
    assert.equal(getClientTtsDegradedStats().maxObserved, 1);
  });

  it("5. Clamps EDGE_TTS_TIMEOUT_MS safely, configures IPv4 agent, and classifies failure stages", () => {
    assert.equal(resolveEdgeTtsTimeoutMs(undefined), EDGE_TTS_TIMEOUT_DEFAULT_MS);
    assert.equal(EDGE_TTS_TIMEOUT_DEFAULT_MS, 15_000);
    assert.equal(resolveEdgeTtsTimeoutMs("invalid"), EDGE_TTS_TIMEOUT_DEFAULT_MS);
    assert.equal(resolveEdgeTtsTimeoutMs("500"), EDGE_TTS_TIMEOUT_MIN_MS);
    assert.equal(resolveEdgeTtsTimeoutMs("22000"), 22_000);
    assert.equal(resolveEdgeTtsTimeoutMs("999999"), EDGE_TTS_TIMEOUT_MAX_MS);

    const agent = createEdgeTtsIpv4Agent({ timeoutMs: 12_000 });
    try {
      const opts = agent.options as { family?: number; keepAlive?: boolean; lookup?: unknown };
      assert.equal(opts.family, 4);
      assert.equal(opts.keepAlive, false);
      assert.equal(typeof opts.lookup, "function");
    } finally {
      agent.destroy();
    }

    assert.equal(classifyEdgeTtsFailureStage(new Error("getaddrinfo ENOTFOUND host")), "dns");
    assert.equal(classifyEdgeTtsFailureStage(new Error("Unexpected server response: 403")), "ws_upgrade");
    assert.equal(classifyEdgeTtsFailureStage(new Error("UNABLE_TO_VERIFY_LEAF_SIGNATURE")), "tls");
    assert.equal(classifyEdgeTtsFailureStage(new Error("read ECONNRESET")), "tcp");
    assert.equal(classifyEdgeTtsFailureStage(new Error("Edge TTS connection timed out (15000 ms)")), "timeout");
    assert.equal(classifyEdgeTtsFailureStage(new Error("No audio data received")), "protocol");
  });

  it("6. Deduplicates identical concurrent Openverse requests, enforces throttling bounds, and honors cooldown", async () => {
    assert.ok(OPENVERSE_MAX_CONCURRENCY <= 2);
    assert.ok(OPENVERSE_MIN_INTERVAL_MS >= 1_000);

    const publicLookup = (async () => [
      { address: "93.184.216.34", family: 4 },
    ]) as unknown as NonNullable<Parameters<typeof searchOpenverseServer>[2]>["lookupImpl"];

    let fetchCount = 0;
    const delayedOkFetch = (async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "ov-1",
              url: "https://images.example.org/dakar.jpg",
              title: "Dakar artisan",
              license: "by",
              width: 1200,
              height: 800,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const [a, b, c] = await Promise.all([
      searchOpenverseServer("Dakar artisans", 5, { lookupImpl: publicLookup, fetchImpl: delayedOkFetch }),
      searchOpenverseServer("  dakar   artisans  ", 5, { lookupImpl: publicLookup, fetchImpl: delayedOkFetch }),
      searchOpenverseServer("DAKAR ARTISANS", 5, { lookupImpl: publicLookup, fetchImpl: delayedOkFetch }),
    ]);
    assert.equal(fetchCount, 1, "Identical concurrent Openverse queries must share 1 upstream call");
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(c.ok, true);
    assert.equal(a.items.length, 1);

    // 429 triggers cooldown so follow-up query short-circuits without hitting upstream
    resetMediaProviderCachesForTesting();
    let calls429 = 0;
    const fetch429 = (async () => {
      calls429 += 1;
      return new Response("Too Many Requests", { status: 429 });
    }) as typeof fetch;

    const first = await searchOpenverseServer("Queue test one", 5, {
      lookupImpl: publicLookup,
      fetchImpl: fetch429,
    });
    assert.equal(first.degraded, true);
    assert.equal(isOpenverseCooldownActive(), true);

    const second = await searchOpenverseServer("Queue test two", 5, {
      lookupImpl: publicLookup,
      fetchImpl: fetch429,
    });
    assert.equal(second.degraded, true);
    assert.equal(calls429, 1, "Openverse cooldown must prevent additional HTTP 429 bursts");
  });
});
