import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  EDGE_TTS_COOLDOWN_MS,
  EDGE_TTS_MAX_CONCURRENCY,
  EDGE_TTS_RETRY_DELAY_MS,
  KOKORO_COOLDOWN_MS,
  TtsUnavailableError,
  classifyEdgeTtsError,
  executeEdgeTtsWithCircuitBreaker,
  getEdgeTtsCircuitStatus,
  getKokoroCircuitStatus,
  handleTtsRequest,
  isEdgeTtsCircuitOpen,
  isKokoroCircuitOpen,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  type TtsCacheEntry,
} from "../../server/handlers/ttsHandler.ts";
import { TtsUnavailableError as ClientTtsUnavailableError } from "../services/ttsService.ts";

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

function makeEdgeOk(voice = "fr-FR-RemyMultilingualNeural", durationSec = 2.0): TtsCacheEntry {
  return {
    audioBase64: `data:audio/mp3;base64,${Buffer.from("ID3ok").toString("base64")}`,
    durationSec,
    words: [{ text: "Bonjour", offsetSec: 0, durationSec: 0.5 }],
    mimeType: "audio/mp3",
    voice,
    providerUsed: "msedge-tts",
    engineUsed: "edge",
    fallbackUsed: false,
  };
}

describe("Edge TTS Circuit Breaker, Concurrency Limiter & Automatic Kokoro-82M Fallback", () => {
  let savedKokoroUrl: string | undefined;
  let savedKokoroPython: string | undefined;
  let savedFetch: typeof globalThis.fetch;

  beforeEach(() => {
    savedKokoroUrl = process.env.KOKORO_TTS_URL;
    savedKokoroPython = process.env.KOKORO_PYTHON_PATH;
    savedFetch = globalThis.fetch;
    delete process.env.KOKORO_TTS_URL;
    delete process.env.KOKORO_PYTHON_PATH;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  afterEach(() => {
    if (savedKokoroUrl === undefined) delete process.env.KOKORO_TTS_URL;
    else process.env.KOKORO_TTS_URL = savedKokoroUrl;
    if (savedKokoroPython === undefined) delete process.env.KOKORO_PYTHON_PATH;
    else process.env.KOKORO_PYTHON_PATH = savedKokoroPython;
    globalThis.fetch = savedFetch;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  it("1. Classifies ENOTFOUND, EAI_AGAIN, ECONNRESET, ETIMEDOUT and TimeoutError accurately", () => {
    assert.equal(classifyEdgeTtsError(Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), { code: "ENOTFOUND" })), "dns");
    assert.equal(classifyEdgeTtsError({ code: "EAI_AGAIN", message: "dns lookup failed" }), "dns");
    assert.equal(classifyEdgeTtsError(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })), "reset");
    assert.equal(classifyEdgeTtsError(new Error("socket hang up")), "reset");
    assert.equal(classifyEdgeTtsError(Object.assign(new Error("connection timed out"), { code: "ETIMEDOUT" })), "timeout");
    assert.equal(classifyEdgeTtsError(Object.assign(new Error("The operation timed out"), { name: "TimeoutError" })), "timeout");
    assert.equal(classifyEdgeTtsError(new Error("HTTP 500 internal error")), "other");
  });

  it("2. Opens circuit immediately for 60s on ENOTFOUND without retrying and logs state transition once", async () => {
    let now = 1_000_000;
    let edgeCalls = 0;
    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnLogs.push(args.map(String).join(" "));
    };

    try {
      await assert.rejects(
        () =>
          executeEdgeTtsWithCircuitBreaker(
            "Premier segment test.",
            "fr-FR-RemyMultilingualNeural",
            async () => {
              edgeCalls += 1;
              throw Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), {
                code: "ENOTFOUND",
              });
            },
            { nowFn: () => now }
          ),
        /ENOTFOUND/
      );

      assert.equal(edgeCalls, 1, "DNS failure must NOT retry");
      assert.equal(isEdgeTtsCircuitOpen(now), true);
      const status = getEdgeTtsCircuitStatus(now);
      assert.equal(status.lastErrorKind, "dns");
      assert.equal(status.remainingMs, EDGE_TTS_COOLDOWN_MS);

      // Subsequent calls within 60s must fast-fail without invoking Edge TTS again
      now += 15_000;
      await assert.rejects(
        () =>
          executeEdgeTtsWithCircuitBreaker(
            "Deuxième segment test.",
            "fr-FR-RemyMultilingualNeural",
            async () => {
              edgeCalls += 1;
              return makeEdgeOk();
            },
            { nowFn: () => now }
          ),
        /circuit ouvert/i
      );
      assert.equal(edgeCalls, 1, "Cooldown must skip redundant remote waits");

      const transitionLogs = warnLogs.filter((l) =>
        l.includes("[TTS Handler] Edge TTS circuit ouvert (60s) — bascule locale vers Kokoro-82M.")
      );
      assert.equal(transitionLogs.length, 1, "State transition warning must be logged once");

      // After 60s cooldown expires, calls are allowed again and close the circuit on success
      now += EDGE_TTS_COOLDOWN_MS;
      assert.equal(isEdgeTtsCircuitOpen(now), false);
      const recovered = await executeEdgeTtsWithCircuitBreaker(
        "Segment après récupération.",
        "fr-FR-RemyMultilingualNeural",
        async () => {
          edgeCalls += 1;
          return makeEdgeOk();
        },
        { nowFn: () => now }
      );
      assert.equal(edgeCalls, 2);
      assert.equal(recovered.providerUsed, "msedge-tts");
      assert.equal(getEdgeTtsCircuitStatus(now).isOpen, false);
      assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 0);
    } finally {
      console.warn = origWarn;
    }
  });

  it("3. Allows at most 1 short backoff retry (300ms) on ECONNRESET and opens circuit on 2 consecutive failures", async () => {
    let now = 2_000_000;
    const sleepCalls: number[] = [];

    // Transient reset: fails once, retries after 300ms, succeeds
    let transientAttempts = 0;
    const recovered = await executeEdgeTtsWithCircuitBreaker(
      "Réessai transitoire réussi.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        transientAttempts += 1;
        if (transientAttempts === 1) {
          throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
        }
        return makeEdgeOk();
      },
      {
        nowFn: () => now,
        sleepImpl: async (ms) => {
          sleepCalls.push(ms);
        },
      }
    );
    assert.equal(transientAttempts, 2);
    assert.deepEqual(sleepCalls, [EDGE_TTS_RETRY_DELAY_MS]);
    assert.equal(recovered.providerUsed, "msedge-tts");
    assert.equal(isEdgeTtsCircuitOpen(now), false);

    // Persistent reset: fails attempt 1, sleeps 300ms, fails attempt 2 -> circuit opens for 60s
    let persistentAttempts = 0;
    sleepCalls.length = 0;
    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));
    try {
      await assert.rejects(
        () =>
          executeEdgeTtsWithCircuitBreaker(
            "Reset persistant.",
            "fr-FR-RemyMultilingualNeural",
            async () => {
              persistentAttempts += 1;
              throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
            },
            {
              nowFn: () => now,
              sleepImpl: async (ms) => {
                sleepCalls.push(ms);
              },
            }
          ),
        /ECONNRESET/
      );
      assert.equal(persistentAttempts, 2, "Must allow at most 1 retry on ECONNRESET");
      assert.deepEqual(sleepCalls, [EDGE_TTS_RETRY_DELAY_MS]);
      assert.equal(isEdgeTtsCircuitOpen(now), true);
      assert.equal(getEdgeTtsCircuitStatus(now).lastErrorKind, "reset");
      assert.equal(
        warnLogs.filter((l) => l.includes("Edge TTS circuit ouvert (60s)")).length,
        1
      );
    } finally {
      console.warn = origWarn;
    }

    // Timeout threshold: 2 consecutive timeouts open the circuit without retrying each call
    resetEdgeTtsCircuitForTesting();
    now += 120_000;
    let timeoutAttempts = 0;
    const timeoutErr = () =>
      Object.assign(new Error("connection timed out"), { name: "TimeoutError", code: "ETIMEDOUT" });

    await assert.rejects(
      () =>
        executeEdgeTtsWithCircuitBreaker(
          "Timeout 1",
          "fr-FR-RemyMultilingualNeural",
          async () => {
            timeoutAttempts += 1;
            throw timeoutErr();
          },
          { nowFn: () => now }
        ),
      /timed out/i
    );
    assert.equal(timeoutAttempts, 1);
    assert.equal(isEdgeTtsCircuitOpen(now), false);

    await assert.rejects(
      () =>
        executeEdgeTtsWithCircuitBreaker(
          "Timeout 2",
          "fr-FR-RemyMultilingualNeural",
          async () => {
            timeoutAttempts += 1;
            throw timeoutErr();
          },
          { nowFn: () => now }
        ),
      /timed out/i
    );
    assert.equal(timeoutAttempts, 2);
    assert.equal(isEdgeTtsCircuitOpen(now), true);
    assert.equal(getEdgeTtsCircuitStatus(now).lastErrorKind, "timeout");
  });

  it("4. Bounds concurrent Edge TTS calls to <= 2 active connections", async () => {
    let active = 0;
    let maxObserved = 0;

    const tasks = Array.from({ length: 6 }, (_, idx) =>
      executeEdgeTtsWithCircuitBreaker(
        `Segment ${idx + 1}`,
        "fr-FR-RemyMultilingualNeural",
        async () => {
          active += 1;
          if (active > maxObserved) maxObserved = active;
          await new Promise((resolve) => setTimeout(resolve, 25));
          active -= 1;
          return makeEdgeOk();
        }
      )
    );

    const results = await Promise.all(tasks);
    assert.equal(results.length, 6);
    assert.ok(
      maxObserved <= EDGE_TTS_MAX_CONCURRENCY,
      `Expected <= ${EDGE_TTS_MAX_CONCURRENCY} concurrent calls, observed ${maxObserved}`
    );
    assert.equal(maxObserved, 2);
  });

  it("5. Automatically falls back to local Kokoro-82M when Edge fails or circuit is open, preserving actual audio-duration word timings", async () => {
    let now = 5_000_000;
    let edgeCalls = 0;
    let kokoroCalls = 0;
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/v1/audio/speech";

    const wavBuf = buildPcmWav(3.2, 24000);
    const mockFetch: typeof fetch = async () => {
      kokoroCalls += 1;
      return new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    };

    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));
    try {
      const seg1 = await synthesizeSpeechServer({
        text: "Bascule automatique vers la voix locale française.",
        voice: "fr-FR-RemyMultilingualNeural",
        nowFn: () => now,
        fetchImpl: mockFetch,
        edgeSynthesizer: async () => {
          edgeCalls += 1;
          throw Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), {
            code: "ENOTFOUND",
          });
        },
      });

      assert.equal(edgeCalls, 1);
      assert.equal(kokoroCalls, 1);
      assert.equal(seg1.providerUsed, "kokoro");
      assert.equal(seg1.engineUsed, "kokoro");
      assert.equal(seg1.fallbackUsed, true);
      assert.equal(seg1.edgeCircuitOpen, true);
      assert.equal(seg1.durationSec, 3.2);
      assert.ok(seg1.wordTimings && seg1.wordTimings.length === 7);
      assert.equal(seg1.wordTimings![0].startSec, 0);
      assert.equal(seg1.wordTimings![seg1.wordTimings!.length - 1].endSec, 3.2);

      // Second segment during cooldown skips Edge TTS completely and goes straight to Kokoro
      now += 10_000;
      const seg2 = await synthesizeSpeechServer({
        text: "Deuxième phrase synthétisée immédiatement en local.",
        voice: "fr-FR-DeniseNeural",
        nowFn: () => now,
        fetchImpl: mockFetch,
        edgeSynthesizer: async () => {
          edgeCalls += 1;
          return makeEdgeOk();
        },
      });
      assert.equal(edgeCalls, 1, "Must NOT hit Edge TTS while circuit is open");
      assert.equal(kokoroCalls, 2);
      assert.equal(seg2.providerUsed, "kokoro");
      assert.equal(seg2.engineUsed, "kokoro");
      assert.equal(seg2.fallbackUsed, true);
      assert.equal(seg2.edgeCircuitOpen, true);
      assert.equal(
        warnLogs.filter((l) => l.includes("Edge TTS circuit ouvert (60s)")).length,
        1
      );
    } finally {
      console.warn = origWarn;
    }
  });

  it("6. Returns clean 503 degraded-mode notice when neither Edge TTS nor Kokoro-82M is available", async () => {
    // Direct server helper check
    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Aucun moteur disponible.",
          voice: "fr-FR-RemyMultilingualNeural",
          edgeSynthesizer: async () => {
            throw Object.assign(new Error("getaddrinfo ENOTFOUND speech.platform.bing.com"), {
              code: "ENOTFOUND",
            });
          },
        }),
      (err: unknown) =>
        err instanceof TtsUnavailableError &&
        err.statusCode === 503 &&
        err.degraded === true &&
        err.edgeCircuitOpen === true
    );

    // HTTP /api/tts & /api/tts/health degraded response check
    const server = http.createServer(async (req, res) => {
      const handled = await handleTtsRequest(req, res);
      if (!handled) {
        res.statusCode = 404;
        res.end("not found");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const healthRes = await globalThis.fetch(`${baseUrl}/api/tts/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = (await healthRes.json()) as {
        status: string;
        degraded: boolean;
        edgeCircuit: { open: boolean; lastErrorKind: string | null };
      };
      assert.equal(healthBody.status, "degraded");
      assert.equal(healthBody.degraded, true);
      assert.equal(healthBody.edgeCircuit.open, true);
      assert.equal(healthBody.edgeCircuit.lastErrorKind, "dns");

      const synthRes = await globalThis.fetch(`${baseUrl}/api/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Test mode dégradé.",
          voice: "fr-FR-RemyMultilingualNeural",
        }),
      });
      assert.equal(synthRes.status, 503);
      const synthBody = (await synthRes.json()) as {
        success: boolean;
        degraded: boolean;
        code: string;
        edgeCircuitOpen: boolean;
        kokoroAvailable: boolean;
        error: string;
      };
      assert.equal(synthBody.success, false);
      assert.equal(synthBody.degraded, true);
      assert.equal(synthBody.code, "TTS_UNAVAILABLE");
      assert.equal(synthBody.edgeCircuitOpen, true);
      assert.equal(synthBody.kokoroAvailable, false);
      assert.match(synthBody.error, /Kokoro-82M/);

      // Ensure client error class preserves degraded metadata
      const clientErr = new ClientTtsUnavailableError(synthBody.error, {
        degraded: synthBody.degraded,
        edgeCircuitOpen: synthBody.edgeCircuitOpen,
        code: synthBody.code,
      });
      assert.equal(clientErr.degraded, true);
      assert.equal(clientErr.edgeCircuitOpen, true);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
  it("7. Enforces the synthesis budget — not the 15s connection timeout — via runWithTimeout", async () => {
    let now = 7_000_000;
    // EdgeFn that needs 4 s: longer than the 3 s connection timeout but
    // inside the 8 s synthesis budget passed via the override seam.
    const started = Date.now();
    const res = await executeEdgeTtsWithCircuitBreaker(
      "Synthèse lente mais saine.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return makeEdgeOk();
      },
      { nowFn: () => now, timeoutMs: 3000, synthesisTimeoutMs: 8000 }
    );
    const elapsedMs = Date.now() - started;
    assert.equal(res.providerUsed, "msedge-tts");
    assert.ok(
      elapsedMs >= 3000,
      `Must outlive the 3s connection timeout (elapsed ${elapsedMs} ms)`
    );
    assert.ok(
      elapsedMs < 8000,
      `Must resolve before the 8s synthesis budget (elapsed ${elapsedMs} ms)`
    );
    assert.equal(isEdgeTtsCircuitOpen(now), false);
  });

  it("8. A synthesis that never resolves still times out on the synthesis budget and counts toward the threshold", async () => {
    let now = 8_000_000;
    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));
    try {
      await assert.rejects(
        () =>
          executeEdgeTtsWithCircuitBreaker(
            "Synthèse bloquée.",
            "fr-FR-RemyMultilingualNeural",
            () => new Promise<TtsCacheEntry>(() => {}),
            { nowFn: () => now, timeoutMs: 3000, synthesisTimeoutMs: 3000 }
          ),
        (err: unknown) =>
          err instanceof Error &&
          err.name === "TimeoutError" &&
          (err as { code?: string }).code === "ETIMEDOUT"
      );
      assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 1);
      assert.equal(getEdgeTtsCircuitStatus(now).lastErrorKind, "timeout");
      assert.ok(
        warnLogs.some(
          (l) => l.includes("failures=1/2") && l.includes("synthesisTimeoutMs=3000")
        ),
        `Failure log must carry the counter; got: ${warnLogs.join(" | ")}`
      );
    } finally {
      console.warn = origWarn;
    }
  });

  it("9. A stale in-flight success must NOT clear an already-open circuit", async () => {
    let now = 9_000_000;
    let releaseSlow: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const timeoutErr = () =>
      Object.assign(new Error("connection timed out"), { name: "TimeoutError", code: "ETIMEDOUT" });

    // A: slow success entered before the circuit opens (slot 1).
    const slowSuccess = executeEdgeTtsWithCircuitBreaker(
      "Succès lent en vol.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        await gate;
        return makeEdgeOk();
      },
      { nowFn: () => now }
    );
    // B then C: two immediate timeouts (slot 2, then the freed slot).
    const failB = executeEdgeTtsWithCircuitBreaker(
      "Timeout B.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        throw timeoutErr();
      },
      { nowFn: () => now }
    );
    const failC = executeEdgeTtsWithCircuitBreaker(
      "Timeout C.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        throw timeoutErr();
      },
      { nowFn: () => now }
    );

    try {
      const settled = await Promise.allSettled([failB, failC]);
      assert.equal(settled[0].status, "rejected");
      assert.equal(settled[1].status, "rejected");
      assert.match(
        String((settled[0] as PromiseRejectedResult).reason),
        /timed out/i
      );
      assert.match(
        String((settled[1] as PromiseRejectedResult).reason),
        /timed out/i
      );
      // Two consecutive failures: the circuit must be open BEFORE the
      // slow success lands.
      assert.equal(isEdgeTtsCircuitOpen(now), true);
      assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 2);

      releaseSlow!();
      const recovered = await slowSuccess;
      assert.equal(recovered.providerUsed, "msedge-tts");
      // The stale success must NOT have reopened Edge.
      assert.equal(isEdgeTtsCircuitOpen(now), true);
      assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 2);
    } finally {
      releaseSlow!();
    }
  });

  it("10. Logs the Kokoro-82M fallback success explicitly (French, [TTS Handler] prefix)", async () => {
    let now = 10_000_000;
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/v1/audio/speech";
    const wavBuf = buildPcmWav(2.5, 24000);
    const mockFetch: typeof fetch = async () =>
      new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));
    try {
      const res = await synthesizeSpeechServer({
        text: "Repli Kokoro réussi après délai Edge.",
        voice: "fr-FR-RemyMultilingualNeural",
        nowFn: () => now,
        fetchImpl: mockFetch,
        edgeSynthesizer: async () => {
          throw Object.assign(new Error("Edge TTS connection timed out (15000 ms)"), {
            name: "TimeoutError",
            code: "ETIMEDOUT",
          });
        },
      });
      assert.equal(res.providerUsed, "kokoro");
      assert.equal(res.fallbackUsed, true);
      const successLogs = warnLogs.filter((l) =>
        l.includes("Repli local Kokoro-82M réussi après échec Edge TTS")
      );
      assert.equal(
        successLogs.length,
        1,
        `Expected exactly one Kokoro fallback success log; got: ${warnLogs.join(" | ")}`
      );
    } finally {
      console.warn = origWarn;
    }
  });

  it("11. A stale in-flight success must NOT reset the failure counter before the circuit opens", async () => {
    let now = 11_000_000;
    let releaseSlow: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const timeoutErr = () =>
      Object.assign(new Error("connection timed out"), { name: "TimeoutError", code: "ETIMEDOUT" });

    // A : succès lent entré AVANT le premier échec (slot 1).
    const slowSuccess = executeEdgeTtsWithCircuitBreaker(
      "Succès lent en vol.",
      "fr-FR-RemyMultilingualNeural",
      async () => {
        await gate;
        return makeEdgeOk();
      },
      { nowFn: () => now }
    );
    // B : timeout immédiat (slot 2) -> failures=1/2, circuit fermé.
    await assert.rejects(
      () =>
        executeEdgeTtsWithCircuitBreaker(
          "Timeout B.",
          "fr-FR-RemyMultilingualNeural",
          async () => {
            throw timeoutErr();
          },
          { nowFn: () => now }
        ),
      /timed out/i
    );
    assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 1);
    assert.equal(isEdgeTtsCircuitOpen(now), false);

    // Le succès lent atterrit maintenant : il a démarré avant l'échec,
    // donc il ne doit PAS remettre le compteur à zéro.
    releaseSlow!();
    const recovered = await slowSuccess;
    assert.equal(recovered.providerUsed, "msedge-tts");
    assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 1);
    assert.equal(isEdgeTtsCircuitOpen(now), false);

    // Un timeout de plus est donc le 2e échec consécutif -> circuit ouvert.
    await assert.rejects(
      () =>
        executeEdgeTtsWithCircuitBreaker(
          "Timeout C.",
          "fr-FR-RemyMultilingualNeural",
          async () => {
            throw timeoutErr();
          },
          { nowFn: () => now }
        ),
      /timed out/i
    );
    assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 2);
    assert.equal(isEdgeTtsCircuitOpen(now), true);

    // Après expiration du cooldown, un succès FRAIS (démarré après
    // l'échec) doit de nouveau réinitialiser le compteur.
    now += EDGE_TTS_COOLDOWN_MS + 1_000;
    assert.equal(isEdgeTtsCircuitOpen(now), false);
    const fresh = await executeEdgeTtsWithCircuitBreaker(
      "Succès frais après cooldown.",
      "fr-FR-RemyMultilingualNeural",
      async () => makeEdgeOk(),
      { nowFn: () => now }
    );
    assert.equal(fresh.providerUsed, "msedge-tts");
    assert.equal(getEdgeTtsCircuitStatus(now).consecutiveFailures, 0);
    assert.equal(isEdgeTtsCircuitOpen(now), false);
  });
  it("12. Un succès Kokoro-82M en vol et périmé ne doit pas remettre à zéro le compteur d'échecs avant l'ouverture du circuit", async () => {
    let now = 12_000_000;
    process.env.KOKORO_TTS_URL = "http://127.0.0.1:8880/v1/audio/speech";
    let releaseSlow: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const wavBuf = buildPcmWav(2.5, 24000);
    let kokoroCalls = 0;
    const mockFetch: typeof fetch = async () => {
      kokoroCalls += 1;
      if (kokoroCalls === 1) {
        // Succès lent en vol : la première tentative Kokoro attend la barrière.
        await gate;
      } else if (kokoroCalls <= 3) {
        // Échecs immédiats ensuite (HTTP 500) : appels B et C.
        return new Response("Erreur interne", {
          status: 500,
          headers: { "Content-Type": "text/plain" },
        });
      }
      // Appel 4 (succès frais après cooldown) : WAV valide.
      return new Response(new Uint8Array(wavBuf), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    };
    const edgeTimeout = async () => {
      throw Object.assign(new Error("Edge TTS connection timed out (15000 ms)"), {
        name: "TimeoutError",
        code: "ETIMEDOUT",
      });
    };
    const synthesize = (text: string) =>
      synthesizeSpeechServer({
        text,
        voice: "fr-FR-RemyMultilingualNeural",
        nowFn: () => now,
        fetchImpl: mockFetch,
        edgeSynthesizer: edgeTimeout,
      });

    try {
      // A : succès Kokoro lent en vol (Edge échoue d'abord, puis Kokoro attend).
      const slowSuccess = synthesize("Succès Kokoro lent en vol.");
      // Laisser A atteindre son appel Kokoro avant de lancer B.
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(kokoroCalls, 1);

      // B : échec Kokoro immédiat -> failures=1/2, circuit fermé.
      await assert.rejects(() => synthesize("Échec Kokoro B."), /Synthèse vocale indisponible/);
      assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 1);
      assert.equal(isKokoroCircuitOpen(now), false);

      // Le succès lent atterrit maintenant : il a démarré avant l'échec,
      // donc il ne doit PAS remettre le compteur à zéro.
      releaseSlow!();
      const recovered = await slowSuccess;
      assert.equal(recovered.providerUsed, "kokoro");
      assert.equal(recovered.fallbackUsed, true);
      assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 1);
      assert.equal(isKokoroCircuitOpen(now), false);

      // Un échec de plus est donc le 2e échec consécutif -> circuit ouvert.
      await assert.rejects(() => synthesize("Échec Kokoro C."), /Synthèse vocale indisponible/);
      assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 2);
      assert.equal(isKokoroCircuitOpen(now), true);

      // Après expiration du cooldown, un succès FRAIS (démarré après
      // l'échec) doit de nouveau réinitialiser le compteur.
      now += Math.max(EDGE_TTS_COOLDOWN_MS, KOKORO_COOLDOWN_MS) + 1_000;
      assert.equal(isKokoroCircuitOpen(now), false);
      const fresh = await synthesize("Succès Kokoro frais après cooldown.");
      assert.equal(fresh.providerUsed, "kokoro");
      assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 0);
      assert.equal(isKokoroCircuitOpen(now), false);
    } finally {
      releaseSlow!();
    }
  });
});
