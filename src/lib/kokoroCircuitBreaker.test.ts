import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  KOKORO_COOLDOWN_MS,
  KOKORO_PYTHON_TIMEOUT_DEFAULT_MS,
  KOKORO_PYTHON_TIMEOUT_MAX_MS,
  KOKORO_PYTHON_TIMEOUT_MIN_MS,
  KokoroSubprocessError,
  TtsUnavailableError,
  classifyKokoroError,
  getKokoroCircuitStatus,
  isKokoroCircuitOpen,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetTtsCacheForTesting,
  resolveKokoroPythonTimeoutMs,
  runKokoroPythonSubprocess,
  synthesizeSpeechServer,
} from "../../server/handlers/ttsHandler.ts";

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

describe("Kokoro-82M Fallback Diagnostics, Timeout Config & 60s Circuit Breaker", () => {
  let savedKokoroUrl: string | undefined;
  let savedKokoroPython: string | undefined;
  let savedKokoroTimeout: string | undefined;

  beforeEach(() => {
    savedKokoroUrl = process.env.KOKORO_TTS_URL;
    savedKokoroPython = process.env.KOKORO_PYTHON_PATH;
    savedKokoroTimeout = process.env.KOKORO_PYTHON_TIMEOUT_MS;
    delete process.env.KOKORO_TTS_URL;
    delete process.env.KOKORO_PYTHON_PATH;
    delete process.env.KOKORO_PYTHON_TIMEOUT_MS;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  afterEach(() => {
    if (savedKokoroUrl === undefined) delete process.env.KOKORO_TTS_URL;
    else process.env.KOKORO_TTS_URL = savedKokoroUrl;
    if (savedKokoroPython === undefined) delete process.env.KOKORO_PYTHON_PATH;
    else process.env.KOKORO_PYTHON_PATH = savedKokoroPython;
    if (savedKokoroTimeout === undefined) delete process.env.KOKORO_PYTHON_TIMEOUT_MS;
    else process.env.KOKORO_PYTHON_TIMEOUT_MS = savedKokoroTimeout;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  it("1. Classifies ENOENT, missing kokoro module, timeouts, HTTP errors, and crashes", () => {
    assert.equal(classifyKokoroError(Object.assign(new Error("spawn missing ENOENT"), { code: "ENOENT" })), "enoent");
    assert.equal(classifyKokoroError(new Error("ModuleNotFoundError: No module named 'kokoro'")), "missing_module");
    assert.equal(classifyKokoroError(new Error("ImportError: cannot import name KPipeline from kokoro")), "missing_module");
    assert.equal(classifyKokoroError(Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" })), "timeout");
    assert.equal(classifyKokoroError(new Error("Kokoro HTTP 503")), "http");
    assert.equal(classifyKokoroError(Object.assign(new Error("exit 1"), { code: 1 })), "crash");
  });

  it("2. Resolves and bounds KOKORO_PYTHON_TIMEOUT_MS safely", () => {
    assert.equal(resolveKokoroPythonTimeoutMs(undefined), KOKORO_PYTHON_TIMEOUT_DEFAULT_MS);
    assert.equal(resolveKokoroPythonTimeoutMs(""), KOKORO_PYTHON_TIMEOUT_DEFAULT_MS);
    assert.equal(resolveKokoroPythonTimeoutMs("abc"), KOKORO_PYTHON_TIMEOUT_DEFAULT_MS);
    assert.equal(resolveKokoroPythonTimeoutMs("-100"), KOKORO_PYTHON_TIMEOUT_DEFAULT_MS);
    assert.equal(resolveKokoroPythonTimeoutMs("100"), KOKORO_PYTHON_TIMEOUT_MIN_MS);
    assert.equal(resolveKokoroPythonTimeoutMs("120000"), 120_000);
    assert.equal(resolveKokoroPythonTimeoutMs("999999"), KOKORO_PYTHON_TIMEOUT_MAX_MS);
  });

  it("3. Logs structured metadata without dumping inline Python source and sanitizes paths/secrets", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "kokoro-diag-"));
    const isWin = process.platform === "win32";
    const fakePyPath = path.join(tmpDir, isWin ? "mock-py.cmd" : "mock-py.sh");
    const longPrefix = "X".repeat(650);
    const scriptBody = isWin
      ? `@echo off\r\necho ${longPrefix} Bearer super-secret-token ModuleNotFoundError: No module named 'kokoro' from ${fakePyPath} 1>&2\r\nexit /b 1\r\n`
      : `#!/bin/sh\necho "${longPrefix} Bearer super-secret-token ModuleNotFoundError: No module named 'kokoro' from ${fakePyPath}" >&2\nexit 1\n`;

    await fs.promises.writeFile(fakePyPath, scriptBody, isWin ? "utf8" : { mode: 0o755 });
    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));

    try {
      await assert.rejects(
        () => runKokoroPythonSubprocess(fakePyPath, "Bonjour", "ff_siwis"),
        (err: unknown) => {
          assert.ok(err instanceof KokoroSubprocessError);
          assert.equal(err.kind, "missing_module");
          assert.equal(err.exitCode, 1);
          assert.equal(err.killed, false);
          assert.ok(err.stderrTail.length <= 500, "stderrTail must be capped to 500 chars");
          assert.ok(err.stderrTail.includes("ModuleNotFoundError"));
          assert.equal(err.stderrTail.includes(fakePyPath), false);
          assert.equal(err.stderrTail.includes("super-secret-token"), false);
          assert.equal(err.message.includes("import base64"), false);
          return true;
        }
      );
      assert.equal(warnLogs.some((l) => l.includes("import base64")), false);
      assert.equal(warnLogs.some((l) => l.includes("super-secret-token")), false);
      assert.equal(warnLogs.some((l) => l.includes(fakePyPath)), false);
      assert.ok(warnLogs.some((l) => l.includes("module kokoro missing")));
      assert.ok(warnLogs.some((l) => l.includes("exitCode=1")));
    } finally {
      console.warn = origWarn;
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }

    // ENOENT check
    const missingBin = path.join(os.tmpdir(), `does-not-exist-kokoro-py-${Date.now()}`);
    await assert.rejects(
      () => runKokoroPythonSubprocess(missingBin, "Bonjour", "ff_siwis"),
      (err: unknown) => {
        assert.ok(err instanceof KokoroSubprocessError);
        assert.equal(err.kind, "enoent");
        assert.equal(err.code, "ENOENT");
        assert.equal(err.exitCode, null);
        assert.equal(err.killed, false);
        assert.equal(err.message.includes("import base64"), false);
        return true;
      }
    );
  });

  it("4. Opens Kokoro circuit immediately for 60s on ENOENT or ModuleNotFoundError and skips repeated spawns", async () => {
    let now = 1_000_000;
    let pyCalls = 0;
    process.env.KOKORO_PYTHON_PATH = "/nonexistent/python-kokoro";

    const warnLogs: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnLogs.push(args.map(String).join(" "));
    try {
      await assert.rejects(
        () =>
          synthesizeSpeechServer({
            text: "Premier essai ENOENT.",
            voice: "ff_siwis",
            nowFn: () => now,
            pythonRunner: async () => {
              pyCalls += 1;
              throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
            },
            edgeSynthesizer: async () => {
              throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
            },
          }),
        (err: unknown) => err instanceof TtsUnavailableError && err.statusCode === 503
      );

      assert.equal(pyCalls, 1);
      assert.equal(isKokoroCircuitOpen(now), true);
      assert.equal(getKokoroCircuitStatus(now).lastErrorKind, "enoent");
      assert.equal(getKokoroCircuitStatus(now).remainingMs, KOKORO_COOLDOWN_MS);

      // Next call within 60s must fast-fail without invoking pythonRunner again
      now += 10_000;
      await assert.rejects(
        () =>
          synthesizeSpeechServer({
            text: "Deuxième essai pendant cooldown.",
            voice: "ff_siwis",
            nowFn: () => now,
            pythonRunner: async () => {
              pyCalls += 1;
              return buildPcmWav(1.0);
            },
            edgeSynthesizer: async () => {
              throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
            },
          }),
        (err: unknown) => err instanceof TtsUnavailableError
      );
      assert.equal(pyCalls, 1, "Cooldown must prevent repeated failing Python spawns");
      assert.equal(
        warnLogs.filter((l) => l.includes("Kokoro-82M circuit ouvert (60s)")).length,
        1
      );

      // After 60s cooldown expires, Kokoro recovers on success
      now += KOKORO_COOLDOWN_MS;
      assert.equal(isKokoroCircuitOpen(now), false);
      const recovered = await synthesizeSpeechServer({
        text: "Récupération Kokoro après cooldown.",
        voice: "ff_siwis",
        nowFn: () => now,
        pythonRunner: async () => {
          pyCalls += 1;
          return buildPcmWav(1.5);
        },
      });
      assert.equal(pyCalls, 2);
      assert.equal(recovered.providerUsed, "kokoro");
      assert.equal(getKokoroCircuitStatus(now).isOpen, false);
      assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 0);
    } finally {
      console.warn = origWarn;
    }
  });

  it("5. Opens Kokoro circuit after 2 consecutive crashes/timeouts", async () => {
    let now = 2_000_000;
    let pyCalls = 0;
    process.env.KOKORO_PYTHON_PATH = "/mock/python-kokoro";

    // Failure 1: circuit remains closed
    await assert.rejects(() =>
      synthesizeSpeechServer({
        text: "Crash un.",
        voice: "ff_siwis",
        nowFn: () => now,
        pythonRunner: async () => {
          pyCalls += 1;
          throw new KokoroSubprocessError("Sous-processus Kokoro échoué", {
            code: null,
            exitCode: 1,
            signal: null,
            killed: false,
            stderrTail: "RuntimeError: boom",
            kind: "crash",
          });
        },
        edgeSynthesizer: async () => {
          throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
        },
      })
    );
    assert.equal(pyCalls, 1);
    assert.equal(isKokoroCircuitOpen(now), false);

    // Failure 2: circuit opens for 60s
    await assert.rejects(() =>
      synthesizeSpeechServer({
        text: "Timeout deux.",
        voice: "ff_siwis",
        nowFn: () => now,
        pythonRunner: async () => {
          pyCalls += 1;
          throw new KokoroSubprocessError("Sous-processus Kokoro échoué", {
            code: null,
            exitCode: null,
            signal: "SIGTERM",
            killed: true,
            stderrTail: "",
            kind: "timeout",
          });
        },
        edgeSynthesizer: async () => {
          throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
        },
      })
    );
    assert.equal(pyCalls, 2);
    assert.equal(isKokoroCircuitOpen(now), true);
    assert.equal(getKokoroCircuitStatus(now).lastErrorKind, "timeout");
    assert.equal(getKokoroCircuitStatus(now).consecutiveFailures, 2);

    // Call 3 within cooldown skips spawn completely
    now += 20_000;
    await assert.rejects(() =>
      synthesizeSpeechServer({
        text: "Troisième appel ignoré.",
        voice: "ff_siwis",
        nowFn: () => now,
        pythonRunner: async () => {
          pyCalls += 1;
          return buildPcmWav(1.0);
        },
        edgeSynthesizer: async () => {
          throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
        },
      })
    );
    assert.equal(pyCalls, 2, "Open circuit must fast-fail without spawning Python");
  });
});
