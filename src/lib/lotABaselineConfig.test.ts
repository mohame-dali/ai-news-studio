import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { evaluateBindExposure } from "../../server.ts";
import { handleHealthRequest } from "../../server/handlers/healthHandler.ts";
import { resolveKokoroConfiguredUrl } from "../../server/handlers/ttsHandler.ts";

describe("LOT-A — Baseline & Config", () => {
  describe("evaluateBindExposure", () => {
    it("defaults empty/missing host to loopback 127.0.0.1 without warning", () => {
      for (const host of [undefined, null, "", "   "]) {
        const res = evaluateBindExposure(host, undefined);
        assert.equal(res.normalizedHost, "127.0.0.1");
        assert.equal(res.isLoopback, true);
        assert.equal(res.authConfigured, false);
        assert.equal(res.exposedWithoutAuth, false);
        assert.equal(res.warning, undefined);
      }
    });

    it("normalizes host case, whitespace, and bracketed IPv6 loopback", () => {
      for (const host of ["127.0.0.1", "  LOCALHOST  ", "::1", "[::1]", "  [::1]  ", "::ffff:127.0.0.1", "127.0.1.1"]) {
        const res = evaluateBindExposure(host, "   ");
        assert.equal(res.isLoopback, true, `Expected ${host} to be recognized as loopback`);
        assert.equal(res.authConfigured, false);
        assert.equal(res.exposedWithoutAuth, false);
        assert.equal(res.warning, undefined);
      }
    });

    it("flags non-loopback hosts with missing or whitespace-only token", () => {
      for (const host of ["0.0.0.0", "  0.0.0.0 ", "::", "[::]", "192.168.1.42"]) {
        for (const token of [undefined, "", "   \t\n  "]) {
          const res = evaluateBindExposure(host, token);
          assert.equal(res.isLoopback, false, `Expected ${host} to be non-loopback`);
          assert.equal(res.authConfigured, false);
          assert.equal(res.exposedWithoutAuth, true);
          assert.ok(res.warning && res.warning.includes("STUDIO_ACCESS_TOKEN"));
        }
      }
    });

    it("clears exposure warning when a real token is configured and never leaks the token", () => {
      const secret = "super-secret-token-value-should-never-appear";
      const res = evaluateBindExposure("0.0.0.0", `  ${secret}  `);
      assert.equal(res.isLoopback, false);
      assert.equal(res.authConfigured, true);
      assert.equal(res.exposedWithoutAuth, false);
      assert.equal(res.warning, undefined);
      assert.equal(JSON.stringify(res).includes(secret), false);
    });
  });

  describe("resolveKokoroConfiguredUrl & /api/ready parity", () => {
    let savedTtsUrl: string | undefined;
    let savedBaseUrl: string | undefined;
    let savedPythonPath: string | undefined;
    let savedSkipDotenv: string | undefined;

    beforeEach(() => {
      savedTtsUrl = process.env.KOKORO_TTS_URL;
      savedBaseUrl = process.env.KOKORO_BASE_URL;
      savedPythonPath = process.env.KOKORO_PYTHON_PATH;
      savedSkipDotenv = process.env.STUDIO_SKIP_DOTENV;
      process.env.STUDIO_SKIP_DOTENV = "1";
      delete process.env.KOKORO_TTS_URL;
      delete process.env.KOKORO_BASE_URL;
      delete process.env.KOKORO_PYTHON_PATH;
    });

    afterEach(() => {
      if (savedTtsUrl === undefined) delete process.env.KOKORO_TTS_URL;
      else process.env.KOKORO_TTS_URL = savedTtsUrl;
      if (savedBaseUrl === undefined) delete process.env.KOKORO_BASE_URL;
      else process.env.KOKORO_BASE_URL = savedBaseUrl;
      if (savedPythonPath === undefined) delete process.env.KOKORO_PYTHON_PATH;
      else process.env.KOKORO_PYTHON_PATH = savedPythonPath;
      if (savedSkipDotenv === undefined) delete process.env.STUDIO_SKIP_DOTENV;
      else process.env.STUDIO_SKIP_DOTENV = savedSkipDotenv;
    });

    it("prioritizes KOKORO_TTS_URL over legacy KOKORO_BASE_URL and ignores whitespace", () => {
      assert.equal(resolveKokoroConfiguredUrl({}), undefined);
      assert.equal(
        resolveKokoroConfiguredUrl({ KOKORO_TTS_URL: "  ", KOKORO_BASE_URL: "http://127.0.0.1:8880" }),
        "http://127.0.0.1:8880"
      );
      assert.equal(
        resolveKokoroConfiguredUrl({
          KOKORO_TTS_URL: "http://127.0.0.1:9999",
          KOKORO_BASE_URL: "http://127.0.0.1:8880",
        }),
        "http://127.0.0.1:9999"
      );
    });

    async function callReady(): Promise<{ checks: { tts: { kokoroConfigured: boolean } } }> {
      const server = http.createServer((req, res) => {
        void handleHealthRequest(req, res).then((handled) => {
          if (!handled) {
            res.statusCode = 404;
            res.end();
          }
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      try {
        const addr = server.address();
        assert.ok(addr && typeof addr === "object");
        const body = await new Promise<string>((resolve, reject) => {
          http
            .get(`http://127.0.0.1:${addr.port}/api/ready`, (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (c: Buffer) => chunks.push(c));
              res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
            })
            .on("error", reject);
        });
        return JSON.parse(body);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    it("reports kokoroConfigured=true for KOKORO_TTS_URL and legacy KOKORO_BASE_URL", async () => {
      const noneRes = await callReady();
      assert.equal(noneRes.checks.tts.kokoroConfigured, false);

      process.env.KOKORO_TTS_URL = "http://127.0.0.1:19991";
      const ttsUrlRes = await callReady();
      assert.equal(ttsUrlRes.checks.tts.kokoroConfigured, true);

      delete process.env.KOKORO_TTS_URL;
      process.env.KOKORO_BASE_URL = "http://127.0.0.1:19992";
      const baseUrlRes = await callReady();
      assert.equal(baseUrlRes.checks.tts.kokoroConfigured, true);
    });

    it("smoke-production.mjs checks canonical KOKORO_TTS_URL before legacy KOKORO_BASE_URL", () => {
      const smokeSrc = fs.readFileSync(
        path.join(process.cwd(), "scripts", "smoke-production.mjs"),
        "utf8"
      );
      assert.match(smokeSrc, /process\.env\.KOKORO_TTS_URL\?\.trim\(\)/);
      assert.match(smokeSrc, /process\.env\.KOKORO_BASE_URL\?\.trim\(\)/);
    });
  });
});
