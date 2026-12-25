import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import type { ChildProcess } from "node:child_process";
import { createAppServer } from "../../server.ts";
import {
  MAX_PIPER_WAV_BYTES,
  PiperTtsError,
  probePiperAvailability,
  runPiperSubprocess,
  synthesizeWithPiperWav,
  validatePiperPythonPath,
  type PiperSpawnFn,
} from "../../server/handlers/piperTts.ts";
import {
  getTtsCacheStats,
  resetEdgeTtsCircuitForTesting,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  type TtsCacheEntry,
} from "../../server/handlers/ttsHandler.ts";

function buildMinimalValidWav(durationSec = 1.5, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const numSamples = Math.max(1, Math.round(sampleRate * durationSec));
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function withFakeModelFile(
  fileName: string,
  fn: (modelPath: string) => Promise<void> | void
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-test-"));
  const modelPath = path.join(dir, fileName);
  fs.writeFileSync(modelPath, Buffer.from("fake-onnx-model-bytes"));
  return Promise.resolve()
    .then(() => fn(modelPath))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

function createFakeChildProcess(options: {
  onSpawn?: (stdinText: string) => void;
  exitCode?: number | null;
  exitDelayMs?: number;
  stderrText?: string;
  ignoreTerm?: boolean;
}) {
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stderr: PassThrough;
    kill: (signal?: NodeJS.Signals | number) => boolean;
    signals: Array<NodeJS.Signals | number | undefined>;
  };
  proc.stdin = new PassThrough();
  proc.stderr = new PassThrough();
  proc.signals = [];

  const stdinChunks: Buffer[] = [];
  proc.stdin.on("data", (c: Buffer) => stdinChunks.push(c));
  proc.stdin.on("finish", () => {
    const text = Buffer.concat(stdinChunks).toString("utf8");
    options.onSpawn?.(text);
    if (options.stderrText) {
      proc.stderr.write(options.stderrText);
    }
    proc.stderr.end();
    if (!options.ignoreTerm) {
      const delay = options.exitDelayMs ?? 5;
      setTimeout(() => {
        proc.emit("close", options.exitCode ?? 0, null);
      }, delay);
    }
  });

  proc.kill = (sig?: NodeJS.Signals | number) => {
    proc.signals.push(sig);
    if (sig === "SIGKILL" || (sig === "SIGTERM" && !options.ignoreTerm)) {
      setTimeout(() => proc.emit("close", null, typeof sig === "string" ? sig : "SIGTERM"), 5);
    }
    return true;
  };

  return proc as unknown as ChildProcess & { signals: Array<NodeJS.Signals | number | undefined> };
}

describe("Piper local TTS hardening & integration", () => {
  it("1. Sends narration strictly over UTF-8 stdin and never in CLI arguments", async () => {
    await withFakeModelFile("fr_FR-siwis-medium.onnx", async (modelPath) => {
      const sampleText = "Bonjour Paris ! Édition spéciale — « 100 % local ».";
      let capturedArgs: string[] = [];
      let capturedStdin = "";
      let capturedShell: boolean | undefined;
      let tmpDirSeen = "";

      const fakeSpawn: PiperSpawnFn = (_cmd, args, opts) => {
        capturedArgs = args;
        capturedShell = opts.shell;
        const outIdx = args.indexOf("--output_file");
        const outWavPath = outIdx >= 0 ? args[outIdx + 1] : "";
        return createFakeChildProcess({
          onSpawn: (stdinText) => {
            capturedStdin = stdinText;
            fs.writeFileSync(outWavPath, buildMinimalValidWav(1.0));
          },
          exitCode: 0,
        });
      };

      const res = await synthesizeWithPiperWav({
        text: sampleText,
        modelPath,
        pythonPath: "C:\\Program Files\\Python312\\python.exe",
        spawnImpl: fakeSpawn,
        onTempDirCreated: (dir) => {
          tmpDirSeen = dir;
        },
      });

      assert.equal(capturedShell, false);
      assert.equal(capturedStdin, sampleText);
      assert.ok(
        capturedArgs.every((a) => !a.includes("Bonjour") && !a.includes("Paris")),
        `CLI args must never contain narration text: ${JSON.stringify(capturedArgs)}`
      );
      assert.equal(res.voiceId, "fr_FR-siwis-medium");
      assert.ok(res.wavBuffer.length > 44);
      assert.ok(tmpDirSeen && !fs.existsSync(tmpDirSeen), "Temp dir must be removed after success");
    });
  });

  it("2. Fails clearly when PIPER_MODEL is missing or unreadable without calling Edge TTS", async () => {
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    let edgeCalls = 0;

    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Test modèle absent",
          piperEnv: {
            PIPER_MODEL: path.join(os.tmpdir(), "non-existent-piper-model-xyz.onnx"),
            PIPER_PYTHON: "python",
          },
          edgeSynthesizer: async () => {
            edgeCalls += 1;
            throw new Error("Edge TTS ne doit jamais être appelé");
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof PiperTtsError);
        assert.equal(err.code, "PIPER_MODEL_MISSING");
        assert.match(err.message, /Modèle Piper introuvable/i);
        return true;
      }
    );
    assert.equal(edgeCalls, 0);

    // Also verify directory path is rejected as non-regular file
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-dir-"));
    try {
      await assert.rejects(
        () =>
          synthesizeSpeechServer({
            text: "Test dossier",
            piperEnv: {
              PIPER_MODEL: tmpDir,
              PIPER_PYTHON: "python",
            },
            edgeSynthesizer: async () => {
              edgeCalls += 1;
              throw new Error("Edge TTS ne doit jamais être appelé");
            },
          }),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_MODEL_INVALID"
      );
      assert.equal(edgeCalls, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. Rejects Windows batch/shell metacharacters in PIPER_PYTHON while allowing valid Windows paths", () => {
    const validPaths = [
      "python",
      "python3",
      "C:\\Python312\\python.exe",
      "C:\\Program Files\\Piper TTS\\python.exe",
      "/usr/bin/python3",
    ];
    for (const p of validPaths) {
      assert.equal(validatePiperPythonPath(p), p);
    }

    const maliciousPaths = [
      "python.exe & whoami",
      "python.exe | calc",
      "python.exe ^ echo",
      "python%COMSPEC%",
      'C:\\"bad"\\python.exe',
      "python.exe\r\necho pwned",
      "python.exe\nwhoami",
      "python.exe > out.txt",
      "python.exe < in.txt",
    ];
    for (const bad of maliciousPaths) {
      assert.throws(
        () => validatePiperPythonPath(bad),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_INVALID_PYTHON",
        `Expected rejection for: ${JSON.stringify(bad)}`
      );
    }
  });

  it("4. Rejects empty, non-RIFF/WAVE, and oversized outputs and cleans up temp directory", async () => {
    await withFakeModelFile("fr_FR-test.onnx", async (modelPath) => {
      // 4a. Empty file
      let emptyTmpDir = "";
      await assert.rejects(
        () =>
          synthesizeWithPiperWav({
            text: "Sortie vide",
            modelPath,
            pythonPath: "python",
            onTempDirCreated: (d) => {
              emptyTmpDir = d;
            },
            runner: async ({ outWavPath }) => {
              fs.writeFileSync(outWavPath, Buffer.alloc(0));
            },
          }),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_OUTPUT_EMPTY"
      );
      assert.ok(emptyTmpDir && !fs.existsSync(emptyTmpDir));

      // 4b. Non-RIFF/WAVE output
      let invalidTmpDir = "";
      await assert.rejects(
        () =>
          synthesizeWithPiperWav({
            text: "Sortie invalide",
            modelPath,
            pythonPath: "python",
            onTempDirCreated: (d) => {
              invalidTmpDir = d;
            },
            runner: async ({ outWavPath }) => {
              fs.writeFileSync(outWavPath, Buffer.from("<html>error page</html>"));
            },
          }),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_INVALID_WAV"
      );
      assert.ok(invalidTmpDir && !fs.existsSync(invalidTmpDir));

      // 4c. Oversized WAV rejected before read
      let oversizedTmpDir = "";
      await assert.rejects(
        () =>
          synthesizeWithPiperWav({
            text: "Sortie trop grande",
            modelPath,
            pythonPath: "python",
            maxWavBytes: 100,
            onTempDirCreated: (d) => {
              oversizedTmpDir = d;
            },
            runner: async ({ outWavPath }) => {
              fs.writeFileSync(outWavPath, Buffer.alloc(256, 1));
            },
          }),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_OUTPUT_TOO_LARGE"
      );
      assert.ok(oversizedTmpDir && !fs.existsSync(oversizedTmpDir));
      assert.equal(MAX_PIPER_WAV_BYTES, 25 * 1024 * 1024);
    });
  });

  it("5. Escalates SIGTERM to SIGKILL on subprocess timeout and cleans up temp directory", async () => {
    await withFakeModelFile("fr_FR-timeout.onnx", async (modelPath) => {
      let seenSignals: Array<NodeJS.Signals | number | undefined> = [];
      let tmpDirSeen = "";

      await assert.rejects(
        () =>
          synthesizeWithPiperWav({
            text: "Processus bloqué",
            modelPath,
            pythonPath: "python",
            timeoutMs: 30,
            killGraceMs: 50,
            onTempDirCreated: (d) => {
              tmpDirSeen = d;
            },
            spawnImpl: () => {
              const fake = createFakeChildProcess({ ignoreTerm: true });
              seenSignals = fake.signals;
              return fake;
            },
          }),
        (err: unknown) => err instanceof PiperTtsError && err.code === "PIPER_TIMEOUT"
      );

      assert.deepEqual(seenSignals, ["SIGTERM", "SIGKILL"]);
      assert.ok(tmpDirSeen && !fs.existsSync(tmpDirSeen));
    });
  });

  it("6. Valid WAV returns piper metadata, caches second call, handles empty text, and makes zero Edge calls", async () => {
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    await withFakeModelFile("fr_FR-upmc-medium.onnx", async (modelPath) => {
      let piperCalls = 0;
      let edgeCalls = 0;
      const wav = buildMinimalValidWav(1.6, 16000);
      const piperEnv = { PIPER_MODEL: modelPath, PIPER_PYTHON: "python" };

      const runner = async ({ outWavPath }: { outWavPath: string }) => {
        piperCalls += 1;
        fs.writeFileSync(outWavPath, wav);
      };

      // Empty text returns early consistently
      const emptyRes = await synthesizeSpeechServer({
        text: "   ",
        piperEnv,
        piperRunner: runner,
      });
      assert.equal(emptyRes.durationSec, 0);
      assert.equal(emptyRes.audioBase64, "");
      assert.equal(emptyRes.providerUsed, "piper");
      assert.equal(emptyRes.engineUsed, "piper");
      assert.equal(emptyRes.voice, "fr_FR-upmc-medium");
      assert.equal(piperCalls, 0);

      // First non-empty call synthesizes with Piper
      const first = await synthesizeSpeechServer({
        text: "Voici le journal du soir en français.",
        voice: "fr-FR-RemyMultilingualNeural",
        piperEnv,
        piperRunner: runner,
        edgeSynthesizer: async () => {
          edgeCalls += 1;
          throw new Error("Edge TTS ne doit jamais être appelé");
        },
      });

      assert.equal(first.providerUsed, "piper");
      assert.equal(first.engineUsed, "piper");
      assert.equal(first.mimeType, "audio/wav");
      assert.equal(first.voice, "fr_FR-upmc-medium");
      assert.notEqual(first.voice, "fr-FR-RemyMultilingualNeural");
      assert.ok(first.durationSec > 1.0, `Expected positive durationSec, got ${first.durationSec}`);
      assert.equal(first.alignment?.alignmentSource, "estimated");
      assert.ok((first.words?.length ?? 0) > 0);
      assert.ok(!first.fromCache);
      assert.equal(piperCalls, 1);
      assert.equal(edgeCalls, 0);
      assert.ok(getTtsCacheStats().totalBytes > 0);

      // Second identical call hits bounded cache
      const second = await synthesizeSpeechServer({
        text: "Voici le journal du soir en français.",
        voice: "fr-FR-RemyMultilingualNeural",
        piperEnv,
        piperRunner: runner,
        edgeSynthesizer: async () => {
          edgeCalls += 1;
          throw new Error("Edge TTS ne doit jamais être appelé");
        },
      });
      assert.equal(second.fromCache, true);
      assert.equal(second.providerUsed, "piper");
      assert.equal(second.voice, "fr_FR-upmc-medium");
      assert.equal(piperCalls, 1);
      assert.equal(edgeCalls, 0);
    });
  });

  it("7. Edge TTS word boundary mapping preserves word text (no undefined .word regression)", async () => {
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    const mp3Header = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0a, 0xff, 0xfb, 0x90, 0x00]);
    const edgeEntry: TtsCacheEntry = {
      audioBase64: `data:audio/mp3;base64,${mp3Header.toString("base64")}`,
      durationSec: 1.2,
      words: [
        { text: "Bonjour", offsetSec: 0.0, durationSec: 0.5 },
        { text: "France", offsetSec: 0.55, durationSec: 0.6 },
      ],
      mimeType: "audio/mp3",
      voice: "fr-FR-RemyMultilingualNeural",
      providerUsed: "msedge-tts",
      engineUsed: "edge",
    };

    const res = await synthesizeSpeechServer({
      text: "Bonjour France",
      voice: "fr-FR-RemyMultilingualNeural",
      piperEnv: { PIPER_MODEL: "" },
      edgeSynthesizer: async () => edgeEntry,
    });

    assert.equal(res.providerUsed, "msedge-tts");
    assert.equal(res.engineUsed, "edge");
    assert.equal(res.words.length, 2);
    assert.equal(res.words[0].text, "Bonjour");
    assert.equal(res.words[1].text, "France");
    assert.equal(res.alignment?.alignmentSource, "edge_word_boundary");
    assert.equal(res.alignment?.words[0]?.word, "Bonjour");
    assert.equal(res.alignment?.words[1]?.word, "France");
  });

  it("8. Exposes Piper status on /api/ready (auth-redacted), /api/tts/health, and /api/tts/voices", async () => {
    await withFakeModelFile("fr_FR-newsroom.onnx", async (modelPath) => {
      const prevModel = process.env.PIPER_MODEL;
      const prevPython = process.env.PIPER_PYTHON;
      const prevToken = process.env.STUDIO_ACCESS_TOKEN;

      process.env.PIPER_MODEL = modelPath;
      process.env.PIPER_PYTHON = "python";
      process.env.STUDIO_ACCESS_TOKEN = "piper-health-test-token";

      const probe = probePiperAvailability();
      assert.equal(probe.configured, true);
      assert.equal(probe.available, true);
      assert.equal(probe.voiceId, "fr_FR-newsroom");

      const server = createAppServer({ cwd: process.cwd() });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

      try {
        const addr = server.address();
        assert.ok(addr && typeof addr === "object");
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const getJson = (reqPath: string, headers: Record<string, string> = {}) =>
          new Promise<{ status: number; body: string }>((resolve, reject) => {
            http
              .get(`${baseUrl}${reqPath}`, { headers }, (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (c: Buffer) => chunks.push(c));
                res.on("end", () =>
                  resolve({
                    status: res.statusCode || 0,
                    body: Buffer.concat(chunks).toString("utf8"),
                  })
                );
              })
              .on("error", reject);
          });

        // Unauthenticated /api/ready must redact Piper status
        const unauthReady = await getJson("/api/ready");
        assert.equal(unauthReady.status, 200);
        assert.ok(!unauthReady.body.includes("piper"));
        assert.ok(!unauthReady.body.includes(modelPath));

        const authHeaders = { Authorization: "Bearer piper-health-test-token" };
        const authReady = await getJson("/api/ready", authHeaders);
        assert.equal(authReady.status, 200);
        const readyJson = JSON.parse(authReady.body);
        assert.equal(readyJson.checks.tts.piperConfigured, true);
        assert.equal(readyJson.checks.tts.piperAvailable, true);
        assert.equal(readyJson.checks.tts.piperVoice, "fr_FR-newsroom");
        assert.equal(readyJson.checks.providerStatuses.piper.status, "available");
        assert.ok(!authReady.body.includes(modelPath), "Must not leak full local model path");

        const health = await getJson("/api/tts/health", authHeaders);
        assert.equal(health.status, 200);
        const healthJson = JSON.parse(health.body);
        assert.equal(healthJson.provider, "piper");
        assert.equal(healthJson.piper.available, true);
        assert.equal(healthJson.piper.voiceId, "fr_FR-newsroom");

        const voices = await getJson("/api/tts/voices", authHeaders);
        assert.equal(voices.status, 200);
        const voicesJson = JSON.parse(voices.body);
        assert.equal(voicesJson.piperAvailable, true);
        assert.equal(voicesJson.piperVoice, "fr_FR-newsroom");
        assert.equal(voicesJson.defaultVoice, "fr_FR-newsroom");
        assert.equal(voicesJson.voices[0].provider, "piper");
      } finally {
        if (prevModel === undefined) delete process.env.PIPER_MODEL;
        else process.env.PIPER_MODEL = prevModel;
        if (prevPython === undefined) delete process.env.PIPER_PYTHON;
        else process.env.PIPER_PYTHON = prevPython;
        if (prevToken === undefined) delete process.env.STUDIO_ACCESS_TOKEN;
        else process.env.STUDIO_ACCESS_TOKEN = prevToken;
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it("9. runPiperSubprocess reports non-zero exit code with stderr tail", async () => {
    await withFakeModelFile("fr_FR-fail.onnx", async (modelPath) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-piper-err-"));
      try {
        await assert.rejects(
          () =>
            runPiperSubprocess({
              pythonPath: "python",
              modelPath,
              text: "Test échec",
              outWavPath: path.join(tmpDir, "out.wav"),
              timeoutMs: 2000,
              killGraceMs: 50,
              spawnImpl: () =>
                createFakeChildProcess({
                  exitCode: 1,
                  stderrText: "ModuleNotFoundError: No module named 'piper'",
                }),
            }),
          (err: unknown) => {
            assert.ok(err instanceof PiperTtsError);
            assert.equal(err.code, "PIPER_PROCESS_FAILED");
            assert.match(err.message, /ModuleNotFoundError/);
            return true;
          }
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
