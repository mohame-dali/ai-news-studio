import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  buildCloudflareImagePayload,
  decodeCloudflareImageResponse,
  generateCloudflareAiImageServer,
  handleMediaRequest,
  stripUnsupportedCloudflarePayloadFields,
} from "../../server/handlers/mediaHandler.ts";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=",
  "base64"
);

// Minimal valid JPEG header + EOI marker (>= 8 bytes)
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]);

async function withMediaServer(
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(async (req, res) => {
    const handled = await handleMediaRequest(req, res);
    if (!handled) {
      res.statusCode = 404;
      res.end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind test HTTP server");
  }
  try {
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Cloudflare Workers AI image generation", () => {
  it("omits width, height, and seed for @cf/black-forest-labs/flux-1-schnell and includes them for dimension-capable models", () => {
    const prevModel = process.env.CLOUDFLARE_AI_IMAGE_MODEL;
    try {
      delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;

      const defaultPayload = buildCloudflareImagePayload({
        prompt: "  Centrale solaire   européenne  ",
        width: 1080,
        height: 1920,
        seed: 42,
      });
      assert.deepEqual(defaultPayload, {
        prompt: "Centrale solaire européenne",
      });

      process.env.CLOUDFLARE_AI_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
      const envFluxPayload = buildCloudflareImagePayload({
        prompt: "Port de Marseille",
        width: 720,
        height: 1280,
        seed: 99,
      });
      assert.deepEqual(envFluxPayload, {
        prompt: "Port de Marseille",
      });

      const sdxlPayload = buildCloudflareImagePayload({
        model: "@cf/stabilityai/stable-diffusion-xl-base-1.0",
        prompt: "Pont ferroviaire",
        width: 1080,
        height: 1920,
        seed: 123,
      });
      assert.deepEqual(sdxlPayload, {
        prompt: "Pont ferroviaire",
        width: 1080,
        height: 1920,
        seed: 123,
      });
    } finally {
      if (prevModel === undefined) delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
      else process.env.CLOUDFLARE_AI_IMAGE_MODEL = prevModel;
    }
  });

  it("retries HTTP 400 Additional or unevaluated properties by stripping unsupported root fields (width, height, seed)", async () => {
    const prevAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
    const prevToken = process.env.CLOUDFLARE_API_TOKEN;
    const prevModel = process.env.CLOUDFLARE_AI_IMAGE_MODEL;
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cf-retry-test-"));

    try {
      process.env.CLOUDFLARE_ACCOUNT_ID = "cf_acct_test_123456";
      process.env.CLOUDFLARE_API_TOKEN = "cf_secret_token_abcdef";
      process.env.CLOUDFLARE_AI_IMAGE_MODEL = "@cf/custom/experimental-image-model";

      // Direct helper check for generic unspecified error
      assert.deepEqual(
        stripUnsupportedCloudflarePayloadFields(
          { prompt: "Test", width: 1080, height: 1920, seed: 7 },
          "Additional or unevaluated properties at '/' not allowed"
        ),
        { prompt: "Test" }
      );

      const sentPayloads: Array<Record<string, unknown>> = [];
      const result = await generateCloudflareAiImageServer({
        prompt: "Réseau électrique européen",
        width: 1080,
        height: 1920,
        seed: 77,
        mediaDir: tmpDir,
        fetchImpl: (async (_url, init) => {
          const parsed = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
          sentPayloads.push(parsed);

          if (sentPayloads.length === 1) {
            return new Response(
              JSON.stringify({
                success: false,
                errors: [
                  {
                    code: 5001,
                    message:
                      "AiError: Input validation error: Additional or unevaluated properties '/width, /height' at '/' not allowed",
                  },
                ],
              }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }
          if (sentPayloads.length === 2) {
            return new Response(
              JSON.stringify({
                success: false,
                errors: [
                  {
                    code: 5001,
                    message:
                      "AiError: Input validation error: Additional or unevaluated properties '/seed' at '/' not allowed",
                  },
                ],
              }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }

          return new Response(
            JSON.stringify({
              success: true,
              result: { image: TINY_PNG.toString("base64") },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch,
      });

      assert.equal(result.ok, true);
      assert.equal(sentPayloads.length, 3);
      assert.deepEqual(sentPayloads[0], {
        prompt: "Réseau électrique européen",
        width: 1080,
        height: 1920,
        seed: 77,
      });
      assert.deepEqual(sentPayloads[1], {
        prompt: "Réseau électrique européen",
        seed: 77,
      });
      assert.deepEqual(sentPayloads[2], {
        prompt: "Réseau électrique européen",
      });
      assert.equal(result.item?.imageSha256, crypto.createHash("sha256").update(TINY_PNG).digest("hex"));
    } finally {
      if (prevAccount === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevAccount;
      if (prevToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevToken;
      if (prevModel === undefined) delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
      else process.env.CLOUDFLARE_AI_IMAGE_MODEL = prevModel;
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("decodes both JSON base64 envelopes and raw image/* binary responses into valid cached files and verified .meta.json sidecars", async () => {
    const prevAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
    const prevToken = process.env.CLOUDFLARE_API_TOKEN;
    const prevCacheDir = process.env.MEDIA_CACHE_DIR;
    const prevModel = process.env.CLOUDFLARE_AI_IMAGE_MODEL;
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cf-decode-test-"));

    try {
      process.env.CLOUDFLARE_ACCOUNT_ID = "cf_acct_test_123456";
      process.env.CLOUDFLARE_API_TOKEN = "cf_secret_token_abcdef";
      process.env.MEDIA_CACHE_DIR = tmpDir;
      delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;

      // 1) JSON base64 envelope ({ result: { image: "<base64>" } })
      const expectedPngSha = crypto.createHash("sha256").update(TINY_PNG).digest("hex");
      const jsonGen = await generateCloudflareAiImageServer({
        prompt: "Barrage hydroélectrique",
        mediaDir: tmpDir,
        fetchImpl: (async (_url, init) => {
          assert.deepEqual(JSON.parse(String(init?.body || "{}")), {
            prompt: "Barrage hydroélectrique",
          });
          return new Response(
            JSON.stringify({
              success: true,
              result: { image: TINY_PNG.toString("base64") },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch,
      });

      assert.equal(jsonGen.ok, true);
      assert.equal(jsonGen.item?.imageSha256, expectedPngSha);
      assert.ok(jsonGen.item?.url.endsWith(".png"));
      assert.ok(jsonGen.item?.provenanceSidecarUrl?.endsWith(".png.meta.json"));

      // 2) Raw image/* binary response (JPEG)
      const expectedJpegSha = crypto.createHash("sha256").update(TINY_JPEG).digest("hex");
      const binGen = await generateCloudflareAiImageServer({
        prompt: "Train à grande vitesse",
        mediaDir: tmpDir,
        fetchImpl: (async () =>
          new Response(TINY_JPEG, {
            status: 200,
            headers: { "Content-Type": "image/jpeg" },
          })) as typeof fetch,
      });

      assert.equal(binGen.ok, true);
      assert.equal(binGen.item?.imageSha256, expectedJpegSha);
      assert.ok(binGen.item?.url.endsWith(".jpg"));
      assert.ok(binGen.item?.provenanceSidecarUrl?.endsWith(".jpg.meta.json"));

      // Verify both image and .meta.json sidecar endpoints validate SHA-256 over HTTP
      await withMediaServer(async (baseUrl) => {
        for (const [item, expectedBytes, expectedSha] of [
          [jsonGen.item!, TINY_PNG, expectedPngSha],
          [binGen.item!, TINY_JPEG, expectedJpegSha],
        ] as const) {
          const metaRes = await fetch(`${baseUrl}${item.provenanceSidecarUrl}`);
          assert.equal(metaRes.status, 200);
          const metaJson = (await metaRes.json()) as {
            imageSha256: string;
            assetUrl: string;
            provenance: string;
          };
          assert.equal(metaJson.imageSha256, expectedSha);
          assert.equal(metaJson.assetUrl, item.url);
          assert.equal(metaJson.provenance, "AI_RECONSTRUCTION");

          const imgRes = await fetch(`${baseUrl}${item.url}`);
          assert.equal(imgRes.status, 200);
          const downloadedBytes = Buffer.from(await imgRes.arrayBuffer());
          assert.equal(Buffer.compare(downloadedBytes, expectedBytes), 0);
        }
      });

      // 3) Reject invalid/non-image JSON base64 or corrupt binary payloads
      const badJsonDecode = await decodeCloudflareImageResponse(
        new Response(
          JSON.stringify({
            success: true,
            result: { image: Buffer.from("not-a-valid-image-payload").toString("base64") },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
      assert.equal(badJsonDecode.ok, false);

      const badBinaryDecode = await decodeCloudflareImageResponse(
        new Response(Buffer.from("corrupt-non-image-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        })
      );
      assert.equal(badBinaryDecode.ok, false);
    } finally {
      if (prevAccount === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevAccount;
      if (prevToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevToken;
      if (prevCacheDir === undefined) delete process.env.MEDIA_CACHE_DIR;
      else process.env.MEDIA_CACHE_DIR = prevCacheDir;
      if (prevModel === undefined) delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
      else process.env.CLOUDFLARE_AI_IMAGE_MODEL = prevModel;
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
