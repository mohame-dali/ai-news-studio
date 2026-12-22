import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { URL } from "node:url";
import {
  createGracefulShutdownHandler,
  resolveListenPort,
} from "../../server.ts";
import {
  ALLOWED_MP3_BITRATES,
  buildMp3FfmpegArgs,
  handleAudioMp3Export,
  isRiffWaveBuffer,
  resolveMp3BitrateKbps,
} from "../../server/handlers/mp3ExportHandler.ts";
import {
  EXPORT_LOUDNORM_FILTER,
  formatFfmpegFailureStderr,
  normalizeFfmpegPath,
} from "../../server/handlers/transcodeHandler.ts";
import { resetSecurityStateForTesting } from "../../server/security.ts";

function buildToneWav(durationSec = 0.5, sampleRate = 48000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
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
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 9000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

describe("Cycle 4 — Operational Readiness & Extracted mp3ExportHandler", () => {
  it("1. mp3ExportHandler helpers allowlist bitrates, validate RIFF/WAVE, and normalize FFmpeg paths", () => {
    assert.deepEqual([...ALLOWED_MP3_BITRATES], [128, 160, 192, 256, 320]);
    assert.equal(resolveMp3BitrateKbps("320"), 320);
    assert.equal(resolveMp3BitrateKbps("999"), 192);
    assert.equal(resolveMp3BitrateKbps("NaN;rm -rf"), 192);
    assert.equal(resolveMp3BitrateKbps(null), 192);

    assert.equal(isRiffWaveBuffer(Buffer.from("not-wave")), false);
    assert.equal(isRiffWaveBuffer(buildToneWav(0.2)), true);

    const args = buildMp3FfmpegArgs(
      "C:\\Temp Dir\\input.wav",
      "C:\\Temp Dir\\out.mp3",
      256,
      EXPORT_LOUDNORM_FILTER,
      normalizeFfmpegPath
    );
    assert.ok(args.includes("C:/Temp Dir/input.wav"));
    assert.ok(args.includes("C:/Temp Dir/out.mp3"));
    assert.ok(args.includes("libmp3lame"));
    assert.ok(args.includes("256k"));
  });

  it("2. Extracted mp3ExportHandler produces valid FFprobe-verified MP3, retries NaN loudnorm fallback, and returns 504 on timeout", async () => {
    resetSecurityStateForTesting();
    let mode: "real" | "nan-fallback" | "timeout" = "real";
    let nanAttempts = 0;

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/api/transcode/audio-mp3") {
        await handleAudioMp3Export(req, res, url, {
          ffmpegTimeoutMs: 20_000,
          sigkillDelayMs: 500,
          loudnormFilter: EXPORT_LOUDNORM_FILTER,
          normalizeFfmpegPath,
          formatFfmpegFailureStderr,
          runCommand: async (cmd, args) => {
            if (mode === "timeout") {
              return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true };
            }
            if (mode === "nan-fallback") {
              nanAttempts += 1;
              if (nanAttempts === 1) {
                return {
                  code: 1,
                  signal: null,
                  stdout: "",
                  stderr: "[aac] Input contains (near) NaN/+-Inf; Invalid argument",
                  timedOut: false,
                };
              }
            }
            // Invoke real ffmpeg for actual MP3 verification
            execFileSync(cmd, args, { stdio: "ignore" });
            return { code: 0, signal: null, stdout: "", stderr: "", timedOut: false };
          },
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-mp3-"));

    try {
      const wav = buildToneWav(0.6, 48000);

      // A. Normal real FFmpeg path + ffprobe check
      const okRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3?bitrateKbps=256`, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("cache-control"), "no-store");
      const mp3Path = path.join(tmpDir, "check.mp3");
      fs.writeFileSync(mp3Path, Buffer.from(await okRes.arrayBuffer()));
      const probe = JSON.parse(
        execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", mp3Path], {
          encoding: "utf8",
        })
      ) as { streams: Array<{ codec_name: string; bit_rate: string }> };
      assert.equal(probe.streams[0].codec_name, "mp3");
      assert.equal(probe.streams[0].bit_rate, "256000");

      // B. NaN/Inf loudnorm fallback retries cleanly with stereo aformat filter
      mode = "nan-fallback";
      nanAttempts = 0;
      const fallbackRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3`, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
      });
      assert.equal(fallbackRes.status, 200);
      assert.equal(nanAttempts, 2);
      await fallbackRes.arrayBuffer();

      // C. FFmpeg timeout returns HTTP 504 cleanly and leaves zero temp dirs
      mode = "timeout";
      const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("ainews-mp3-")).length;
      const toRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3`, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
      });
      assert.equal(toRes.status, 504);
      const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("ainews-mp3-")).length;
      assert.equal(after, before);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("3. resolveListenPort validates bounds and createGracefulShutdownHandler closes cleanly once", async () => {
    assert.equal(resolveListenPort(undefined), 3000);
    assert.equal(resolveListenPort("4123"), 4123);
    assert.equal(resolveListenPort("0"), 3000);
    assert.equal(resolveListenPort("99999"), 3000);
    assert.equal(resolveListenPort("abc"), 3000);

    const server = http.createServer((_req, res) => {
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    let cleanupCalls = 0;
    const exitCodes: number[] = [];
    const logs: string[] = [];

    const shutdown = createGracefulShutdownHandler(server, {
      forceTimeoutMs: 2000,
      onBeforeExit: async () => {
        cleanupCalls += 1;
      },
      exitFn: (code) => exitCodes.push(code),
      logFn: (msg) => logs.push(msg),
    });

    await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);
    assert.equal(cleanupCalls, 1);
    assert.deepEqual(exitCodes, [0]);
    assert.equal(server.listening, false);
    assert.ok(logs.some((l) => l.includes("SIGTERM")));
  });
});
