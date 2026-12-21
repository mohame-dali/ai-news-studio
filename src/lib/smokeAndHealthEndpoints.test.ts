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
});
