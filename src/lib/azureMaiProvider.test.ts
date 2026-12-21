import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createAppServer } from "../../server.ts";
import {
  DEFAULT_AZURE_MAI_MODEL,
  buildAzureMaiImagePayload,
  decodeAzureMaiImageResponse,
  generateAzureMaiImageServer,
  validateAzureMaiEndpoint,
} from "../../server/handlers/mediaHandler.ts";

const originalFetch = globalThis.fetch;

const ENV_KEYS = [
  "AZURE_MAI_ENDPOINT",
  "AZURE_MAI_API_KEY",
  "AZURE_MAI_MODEL",
  "MEDIA_CACHE_DIR",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) {
  savedEnv[k] = process.env[k];
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
});

function makeServer(cwd: string): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({ distDir: path.join(cwd, "dist"), cwd });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("Microsoft Foundry (azure_mai / MAI-Image-2.6-Flash) AI Provider", () => {
  it("validates strict https://*.services.ai.azure.com endpoints and rejects arbitrary or insecure URLs", () => {
    assert.equal(DEFAULT_AZURE_MAI_MODEL, "MAI-Image-2.6-Flash");

    assert.equal(
      validateAzureMaiEndpoint("https://my-news-foundry.services.ai.azure.com/").origin,
      "https://my-news-foundry.services.ai.azure.com"
    );

    assert.throws(() => validateAzureMaiEndpoint("http://my-news-foundry.services.ai.azure.com"));
    assert.throws(() => validateAzureMaiEndpoint("https://services.ai.azure.com"));
    assert.throws(() => validateAzureMaiEndpoint("https://evil.example.com"));
    assert.throws(() => validateAzureMaiEndpoint("https://169.254.169.254/latest/meta-data/"));
    assert.throws(() =>
      validateAzureMaiEndpoint("https://user:secret@my-news-foundry.services.ai.azure.com")
    );
    assert.throws(() =>
      validateAzureMaiEndpoint("https://my-news-foundry.services.ai.azure.com:8443")
    );
  });

  it("constructs 768x1344 payload, exposes azure_mai in /api/media/ai-providers, decodes b64_json PNG, and persists SHA-256 .meta.json sidecar", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "azure-mai-test-"));
    const cacheDir = path.join(tmpDir, "cached-media");
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.MEDIA_CACHE_DIR = cacheDir;
    delete process.env.AZURE_MAI_ENDPOINT;
    delete process.env.AZURE_MAI_API_KEY;
    delete process.env.AZURE_MAI_MODEL;

    // Payload construction defaults to 768x1344 and MAI-Image-2.6-Flash
    const defaultPayload = buildAzureMaiImagePayload({
      prompt: "Port industriel européen au crépuscule",
    });
    assert.equal(defaultPayload.width, 768);
    assert.equal(defaultPayload.height, 1344);
    assert.equal(defaultPayload.model, "MAI-Image-2.6-Flash");
    assert.equal(defaultPayload.prompt, "Port industriel européen au crépuscule");

    // 1080x1920 request from UI maps cleanly to 768x1344 for MAI-Image
    const uiNormalizedPayload = buildAzureMaiImagePayload({
      prompt: "Ligne ferroviaire à grande vitesse",
      width: 1080,
      height: 1920,
    });
    assert.equal(uiNormalizedPayload.width, 768);
    assert.equal(uiNormalizedPayload.height, 1344);

    // Direct b64_json decoder unit check
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=",
      "base64"
    );
    const expectedSha = crypto.createHash("sha256").update(tinyPng).digest("hex").toLowerCase();

    const decodedDirect = await decodeAzureMaiImageResponse(
      new Response(JSON.stringify({ data: [{ b64_json: tinyPng.toString("base64") }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    assert.equal(decodedDirect.ok, true);
    if (decodedDirect.ok) {
      assert.equal(decodedDirect.ext, ".png");
      assert.equal(Buffer.compare(decodedDirect.bytes, tinyPng), 0);
    }

    const { server, baseUrl } = await makeServer(tmpDir);

    try {
      // Unconfigured status in GET /api/media/ai-providers
      const unconfiguredRes = await originalFetch(`${baseUrl}/api/media/ai-providers`);
      assert.equal(unconfiguredRes.status, 200);
      const unconfiguredJson = (await unconfiguredRes.json()) as {
        providers: { azure_mai: { configured: boolean; available: boolean } };
      };
      assert.equal(unconfiguredJson.providers.azure_mai.configured, false);
      assert.equal(unconfiguredJson.providers.azure_mai.available, false);

      // Missing env vars return HTTP 503
      const missingRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "azure_mai",
          prompt: "Éoliennes en mer du Nord",
        }),
      });
      assert.equal(missingRes.status, 503);

      // Configured with invalid non-Azure endpoint -> HTTP 400 SSRF block
      process.env.AZURE_MAI_ENDPOINT = "https://attacker.example.com";
      process.env.AZURE_MAI_API_KEY = "azure-secret-key-999";
      const badEndpointRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "azure_mai",
          prompt: "Éoliennes en mer du Nord",
        }),
      });
      assert.equal(badEndpointRes.status, 400);

      // Configure valid Microsoft Foundry endpoint & secret key
      process.env.AZURE_MAI_ENDPOINT = "https://studio-eu.services.ai.azure.com/";
      process.env.AZURE_MAI_API_KEY = "azure-secret-key-999";
      process.env.AZURE_MAI_MODEL = "MAI-Image-2.6-Flash";

      const configuredRes = await originalFetch(`${baseUrl}/api/media/ai-providers`);
      assert.equal(configuredRes.status, 200);
      const configuredJson = (await configuredRes.json()) as {
        providers: { azure_mai: { configured: boolean; available: boolean; label: string } };
      };
      assert.equal(configuredJson.providers.azure_mai.configured, true);
      assert.equal(configuredJson.providers.azure_mai.available, true);
      assert.match(configuredJson.providers.azure_mai.label, /MAI-Image-2\.6-Flash/);

      // Mock outbound Foundry endpoint; user-supplied URL fields in request body must be ignored
      const outboundCalls: Array<{
        url: string;
        apiKeyHeader: string | null;
        body: Record<string, unknown>;
      }> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : String(input);
        if (urlStr.startsWith("http://127.0.0.1:")) {
          return originalFetch(input, init);
        }
        const headers = new Headers(init?.headers || {});
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        outboundCalls.push({
          url: urlStr,
          apiKeyHeader: headers.get("api-key"),
          body,
        });
        return new Response(
          JSON.stringify({
            created: 1733240000,
            data: [{ b64_json: tinyPng.toString("base64") }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const genRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "azure_mai",
          endpoint: "https://malicious.override.example.com",
          prompt: "Centrale géothermique en Islande",
          width: 1080,
          height: 1920,
          seed: 551122,
        }),
      });
      assert.equal(genRes.status, 200);
      const genJson = (await genRes.json()) as {
        success: boolean;
        item: {
          url: string;
          provenanceSidecarUrl: string;
          imageSha256: string;
          width: number;
          height: number;
          aiGeneratorProvider: string;
        };
      };
      assert.equal(genJson.success, true);
      assert.ok(genJson.item.url.startsWith("/api/media/cached/ai-azure-"));
      assert.equal(genJson.item.imageSha256, expectedSha);
      assert.equal(genJson.item.width, 768);
      assert.equal(genJson.item.height, 1344);
      assert.equal(genJson.item.aiGeneratorProvider, "azure_mai");

      assert.equal(outboundCalls.length, 1);
      assert.equal(
        outboundCalls[0].url,
        "https://studio-eu.services.ai.azure.com/mai/v1/images/generations"
      );
      assert.equal(outboundCalls[0].apiKeyHeader, "azure-secret-key-999");
      assert.equal(outboundCalls[0].body.width, 768);
      assert.equal(outboundCalls[0].body.height, 1344);
      assert.equal(outboundCalls[0].body.prompt, "Centrale géothermique en Islande");

      // Verify cached image + SHA-256 sidecar route
      const sidecarRes = await originalFetch(`${baseUrl}${genJson.item.provenanceSidecarUrl}`);
      assert.equal(sidecarRes.status, 200);
      const sidecar = (await sidecarRes.json()) as {
        imageSha256: string;
        generatorProvider: string;
        width: number;
        height: number;
      };
      assert.equal(sidecar.imageSha256, expectedSha);
      assert.equal(sidecar.generatorProvider, "azure_mai");
      assert.equal(sidecar.width, 768);
      assert.equal(sidecar.height, 1344);

      // Verify HTTP 429 error sanitizes secret API key
      const rateLimitRes = await generateAzureMaiImageServer({
        prompt: "Test quota",
        fetchImpl: (async () =>
          new Response("Quota exceeded for azure-secret-key-999", { status: 429 })) as typeof fetch,
      });
      assert.equal(rateLimitRes.ok, false);
      assert.equal(rateLimitRes.statusCode, 429);
      assert.equal(
        (rateLimitRes.error || "").includes("azure-secret-key-999"),
        false,
        "Azure API key must never appear in error strings"
      );
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
