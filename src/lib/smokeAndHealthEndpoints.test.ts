import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createAppServer } from "../../server.ts";

const ROOT = process.cwd();

describe("Production Smoke Script & /api/health + /api/ready Endpoints", () => {
  it("1. Exposes GET /api/health and GET /api/ready without leaking secrets", async () => {
    const server = createAppServer({ cwd: ROOT });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const getJson = (reqPath: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          http
            .get(`${baseUrl}${reqPath}`, (res) => {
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

      const healthRes = await getJson("/api/health");
      assert.equal(healthRes.status, 200);
      const healthData = JSON.parse(healthRes.body);
      assert.equal(healthData.ok, true);
      assert.equal(healthData.status, "ok");

      const readyRes = await getJson("/api/ready");
      assert.equal(readyRes.status, 200);
      const readyData = JSON.parse(readyRes.body);
      assert.equal(readyData.ok, true);
      assert.ok(readyData.checks?.dist);
      assert.ok(readyData.checks?.ffmpeg);
      assert.ok(readyData.checks?.tts);
      assert.ok(readyData.checks?.providers);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("2. Wires zero-dependency scripts/smoke-production.mjs to npm scripts smoke and smoke:live", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    assert.equal(pkg.scripts?.smoke, "node scripts/smoke-production.mjs");
    assert.equal(pkg.scripts?.["smoke:live"], "node scripts/smoke-production.mjs --live");

    const smokeSrc = fs.readFileSync(path.join(ROOT, "scripts/smoke-production.mjs"), "utf8");
    // Ensure only node:* built-ins and relative server modules are imported (zero third-party npm packages)
    for (const m of smokeSrc.matchAll(/import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      assert.ok(
        spec.startsWith("node:") || spec.startsWith("../server"),
        `Unexpected external dependency import in smoke-production.mjs: ${spec}`
      );
    }
    assert.ok(smokeSrc.includes("ainews-transcode-smoke-"));
    assert.ok(smokeSrc.includes("ebur128"));
    assert.ok(smokeSrc.includes("sidechaincompress"));
    assert.ok(smokeSrc.includes("HTTPS_DOWNGRADE_BLOCKED"));
  });

  it("3. Gates /api/ready diagnostic details behind STUDIO_ACCESS_TOKEN when configured", async () => {
    const previousToken = process.env.STUDIO_ACCESS_TOKEN;
    process.env.STUDIO_ACCESS_TOKEN = "test-ready-secret-token";
    const server = createAppServer({ cwd: ROOT });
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

      const unauthRes = await getJson("/api/ready");
      assert.equal(unauthRes.status, 200);
      const unauthData = JSON.parse(unauthRes.body);
      assert.equal(unauthData.ok, unauthData.ready);
      assert.ok(unauthData.status === "ready" || unauthData.status === "degraded");
      assert.equal(typeof unauthData.timestamp, "string");
      assert.equal(unauthData.checks, undefined, "Unauthenticated /api/ready must not leak checks");
      assert.ok(!unauthRes.body.includes("ollama"), "Unauthenticated /api/ready must not leak Ollama URL");
      assert.ok(!unauthRes.body.includes("providers"), "Unauthenticated /api/ready must not leak provider config");
      assert.ok(!unauthRes.body.includes("studioAuthEnabled"), "Unauthenticated /api/ready must not leak auth config");

      const authRes = await getJson("/api/ready", {
        Authorization: "Bearer test-ready-secret-token",
      });
      assert.equal(authRes.status, 200);
      const authData = JSON.parse(authRes.body);
      assert.ok(authData.checks?.dist);
      assert.ok(authData.checks?.ffmpeg);
      assert.ok(authData.checks?.tts);
      assert.ok(authData.checks?.ollama);
      assert.ok(authData.checks?.providers);
    } finally {
      if (previousToken === undefined) {
        delete process.env.STUDIO_ACCESS_TOKEN;
      } else {
        process.env.STUDIO_ACCESS_TOKEN = previousToken;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
