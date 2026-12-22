import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
  formatFfmpegConcatLine,
  handleTranscodeRequest,
  normalizeFfmpegPath,
} from "../../server/handlers/transcodeHandler.ts";
import {
  resetSecurityStateForTesting,
  signExportAuthorization,
  verifyAndConsumeExportAuthorization,
} from "../../server/security.ts";

function buildMinimalToneWav(durationSec = 0.3, sampleRate = 48000): Buffer {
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
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

describe("Cycle 3 — Security & Cross-Platform Regression Tests", () => {
  it("1. Enforces per-IP rate limiting (429) and zero secret leakage on POST /api/transcode/audio-mp3", async () => {
    const prevToken = process.env.STUDIO_ACCESS_TOKEN;
    const prevLimit = process.env.TRANSCODE_RATE_LIMIT_PER_HOUR;
    const secret = "c3-super-secret-bearer-token";
    process.env.STUDIO_ACCESS_TOKEN = secret;
    process.env.TRANSCODE_RATE_LIMIT_PER_HOUR = "1";
    resetSecurityStateForTesting();

    const server = http.createServer(async (req, res) => {
      if (!(await handleTranscodeRequest(req, res))) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/api/transcode/audio-mp3?bitrateKbps=192`;

    try {
      // Unauthenticated 401 must never leak configured secret
      const unauth = await fetch(url, { method: "POST", body: Buffer.from("invalid") });
      assert.equal(unauth.status, 401);
      const unauthText = await unauth.text();
      assert.equal(unauthText.includes(secret), false);

      // Invalid token 401 must never leak configured secret
      const badToken = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
        body: Buffer.from("invalid"),
      });
      assert.equal(badToken.status, 401);
      const badTokenText = await badToken.text();
      assert.equal(badTokenText.includes(secret), false);

      // First authorized request succeeds (quota = 1/hour)
      const wav = buildMinimalToneWav(0.3, 48000);
      const first = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
      });
      assert.equal(first.status, 200);
      assert.equal(first.headers.get("cache-control"), "no-store");
      await first.arrayBuffer();

      // Second request within the same hour must be rate-limited (429)
      const second = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
      });
      assert.equal(second.status, 429);
      const secondText = await second.text();
      assert.equal(secondText.includes(secret), false);
    } finally {
      if (prevToken === undefined) delete process.env.STUDIO_ACCESS_TOKEN;
      else process.env.STUDIO_ACCESS_TOKEN = prevToken;
      if (prevLimit === undefined) delete process.env.TRANSCODE_RATE_LIMIT_PER_HOUR;
      else process.env.TRANSCODE_RATE_LIMIT_PER_HOUR = prevLimit;
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("2. Rejects oversized (>50 MB) payloads on POST /api/transcode/audio-mp3 with HTTP 413", async () => {
    const prevToken = process.env.STUDIO_ACCESS_TOKEN;
    const prevLimit = process.env.TRANSCODE_RATE_LIMIT_PER_HOUR;
    delete process.env.STUDIO_ACCESS_TOKEN;
    process.env.TRANSCODE_RATE_LIMIT_PER_HOUR = "10";
    resetSecurityStateForTesting();

    const server = http.createServer(async (req, res) => {
      if (!(await handleTranscodeRequest(req, res))) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };

    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: addr.port,
            path: "/api/transcode/audio-mp3",
            method: "POST",
            headers: {
              "Content-Type": "audio/wav",
              "Content-Length": String(50 * 1024 * 1024 + 1024),
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode || 0);
          }
        );
        req.on("error", reject);
        req.write(Buffer.alloc(1024));
        req.end();
      });
      assert.equal(status, 413);
    } finally {
      if (prevToken !== undefined) process.env.STUDIO_ACCESS_TOKEN = prevToken;
      if (prevLimit === undefined) delete process.env.TRANSCODE_RATE_LIMIT_PER_HOUR;
      else process.env.TRANSCODE_RATE_LIMIT_PER_HOUR = prevLimit;
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("3. Enforces HMAC export authorization integrity, secret mismatch, expiry, and single-use nonce replay rejection", () => {
    const secret = "c3-hmac-export-secret";
    const nowMs = Date.now();
    const basePayload = {
      generationId: "gen-c3-security",
      approvalFingerprint: "a".repeat(64),
      mediaRightsFingerprint: "b".repeat(64),
      aiReviewFingerprint: "c".repeat(64),
      issuedAt: nowMs - 1_000,
      expiresAt: nowMs + 60_000,
      nonce: "nonce-unique-cycle3-001",
    };
    const signed = signExportAuthorization(basePayload, secret);
    const frameMeta = {
      generationId: basePayload.generationId,
      approvalFingerprint: basePayload.approvalFingerprint,
      mediaRightsFingerprint: basePayload.mediaRightsFingerprint,
      aiReviewFingerprint: basePayload.aiReviewFingerprint,
      nonce: basePayload.nonce,
    };
    const nonceStore = new Map<string, number>();

    // Mismatched nonce in frame metadata must fail
    const badNonceMeta = verifyAndConsumeExportAuthorization(
      JSON.stringify(signed),
      { ...frameMeta, nonce: "different-nonce" },
      { secret, nowMs, nonceStore }
    );
    assert.equal(badNonceMeta.ok, false);

    // Wrong secret must fail
    const badSecret = verifyAndConsumeExportAuthorization(JSON.stringify(signed), frameMeta, {
      secret: "different-secret",
      nowMs,
      nonceStore,
    });
    assert.equal(badSecret.ok, false);
    if (!badSecret.ok) assert.equal(badSecret.statusCode, 403);

    // Tampered signature must fail
    const tampered = { ...signed, signature: "0".repeat(signed.signature.length) };
    const badSig = verifyAndConsumeExportAuthorization(JSON.stringify(tampered), frameMeta, {
      secret,
      nowMs,
      nonceStore,
    });
    assert.equal(badSig.ok, false);

    // Valid token succeeds once
    const valid = verifyAndConsumeExportAuthorization(JSON.stringify(signed), frameMeta, {
      secret,
      nowMs,
      nonceStore,
    });
    assert.equal(valid.ok, true);

    // Replaying the exact same nonce MUST fail
    const replay = verifyAndConsumeExportAuthorization(JSON.stringify(signed), frameMeta, {
      secret,
      nowMs,
      nonceStore,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.statusCode, 403);

    // Expired token must fail
    const expiredSigned = signExportAuthorization(
      { ...basePayload, nonce: "nonce-expired-002", issuedAt: nowMs - 120_000, expiresAt: nowMs - 60_000 },
      secret
    );
    const expired = verifyAndConsumeExportAuthorization(JSON.stringify(expiredSigned), frameMeta, {
      secret,
      nowMs,
      nonceStore,
    });
    assert.equal(expired.ok, false);
  });

  it("4. Normalizes Windows backslashes and escapes accented French concat paths safely", () => {
    const winPath = "C:\\Vidéos\\Édition spéciale\\l'extrait_01.mp4";
    assert.equal(
      normalizeFfmpegPath(winPath),
      "C:/Vidéos/Édition spéciale/l'extrait_01.mp4"
    );
    assert.equal(
      formatFfmpegConcatLine(winPath),
      "file 'C:/Vidéos/Édition spéciale/l'\\''extrait_01.mp4'"
    );
  });
});
