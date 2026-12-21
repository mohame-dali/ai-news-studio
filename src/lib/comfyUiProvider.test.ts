import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createAppServer } from "../../server.ts";
import {
  COMFYUI_DEFAULT_HEIGHT,
  COMFYUI_DEFAULT_WIDTH,
  COMFYUI_HISTORY_TIMEOUT_MS,
  buildComfyUiTextToImageWorkflow,
  generateComfyUiImageServer,
  resolveComfyUiCheckpoint,
  resolveComfyUiUrl,
  validateLocalComfyUiUrl,
} from "../../server/handlers/mediaHandler.ts";

const ENV_KEYS = [
  "COMFYUI_URL",
  "COMFYUI_BASE_URL",
  "COMFYUI_CHECKPOINT",
  "COMFYUI_MEDIA_DIR",
  "MEDIA_CACHE_DIR",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) {
  savedEnv[k] = process.env[k];
}

afterEach(() => {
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

describe("ComfyUI Local Windows LOW_VRAM Provider Integration", () => {
  it("reads COMFYUI_URL (defaulting to http://127.0.0.1:8188), enforces P0-2 localhost-only rules, and marks comfyui available when /system_stats returns 200", async () => {
    delete process.env.COMFYUI_URL;
    delete process.env.COMFYUI_BASE_URL;
    assert.equal(resolveComfyUiUrl(), "http://127.0.0.1:8188");
    assert.equal(COMFYUI_DEFAULT_WIDTH, 768);
    assert.equal(COMFYUI_DEFAULT_HEIGHT, 1344);
    assert.equal(COMFYUI_HISTORY_TIMEOUT_MS, 120_000);

    // P0-2 validation rejects remote hosts, link-local metadata, non-HTTP schemes, and embedded credentials
    assert.throws(() => validateLocalComfyUiUrl("https://remote.example.com:8188"));
    assert.throws(() => validateLocalComfyUiUrl("http://169.254.169.254:8188"));
    assert.throws(() => validateLocalComfyUiUrl("http://user:pass@127.0.0.1:8188"));
    assert.throws(() => validateLocalComfyUiUrl("file:///etc/passwd"));
    assert.equal(validateLocalComfyUiUrl("http://127.0.0.1:8188/").host, "127.0.0.1:8188");

    const comfyServer = http.createServer((req, res) => {
      if (req.url === "/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            system: { os: "nt", comfyui_version: "0.3.26" },
            devices: [{ name: "RTX 4060 8GB", vram_total: 8589934592 }],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => comfyServer.listen(0, "127.0.0.1", () => resolve()));
    const cAddr = comfyServer.address();
    assert.ok(cAddr && typeof cAddr === "object");

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "comfy-health-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.COMFYUI_URL = `http://127.0.0.1:${cAddr.port}`;
    const { server, baseUrl } = await makeServer(tmpDir);

    try {
      const providersRes = await fetch(`${baseUrl}/api/media/ai-providers`);
      assert.equal(providersRes.status, 200);
      const providersJson = (await providersRes.json()) as {
        success: boolean;
        providers: {
          comfyui: {
            configured: boolean;
            available: boolean;
            comfyVersion?: string;
          };
        };
      };
      assert.equal(providersJson.success, true);
      assert.equal(providersJson.providers.comfyui.configured, true);
      assert.equal(providersJson.providers.comfyui.available, true);
      assert.equal(providersJson.providers.comfyui.comfyVersion, "0.3.26");
    } finally {
      await closeServer(server);
      await closeServer(comfyServer);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves COMFYUI_CHECKPOINT when installed, auto-selects first checkpoint otherwise, and returns HTTP 400 when models/checkpoints is empty", async () => {
    const installedCkpts = [
      "juggernautXL_v9Rundiffusionphoto2.safetensors",
      "dreamshaper_8.safetensors",
    ];

    const makeMockCheckpointFetch = (ckpts: string[]) =>
      (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.endsWith("/object_info/CheckpointLoaderSimple")) {
          return new Response(
            JSON.stringify({
              CheckpointLoaderSimple: {
                input: { required: { ckpt_name: [ckpts] } },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

    // 1. COMFYUI_CHECKPOINT unset -> picks first checkpoint
    delete process.env.COMFYUI_CHECKPOINT;
    const autoPicked = await resolveComfyUiCheckpoint({
      origin: "http://127.0.0.1:8188",
      fetchImpl: makeMockCheckpointFetch(installedCkpts),
    });
    assert.equal(autoPicked.ok, true);
    assert.equal(autoPicked.checkpoint, "juggernautXL_v9Rundiffusionphoto2.safetensors");

    // 2. COMFYUI_CHECKPOINT set and present -> picks configured checkpoint
    process.env.COMFYUI_CHECKPOINT = "dreamshaper_8.safetensors";
    const envPicked = await resolveComfyUiCheckpoint({
      origin: "http://127.0.0.1:8188",
      fetchImpl: makeMockCheckpointFetch(installedCkpts),
    });
    assert.equal(envPicked.ok, true);
    assert.equal(envPicked.checkpoint, "dreamshaper_8.safetensors");

    // 3. COMFYUI_CHECKPOINT set to nonexistent file -> falls back to first available checkpoint
    process.env.COMFYUI_CHECKPOINT = "nonexistent-model.safetensors";
    const fallbackFirst = await resolveComfyUiCheckpoint({
      origin: "http://127.0.0.1:8188",
      fetchImpl: makeMockCheckpointFetch(installedCkpts),
    });
    assert.equal(fallbackFirst.ok, true);
    assert.equal(fallbackFirst.checkpoint, "juggernautXL_v9Rundiffusionphoto2.safetensors");

    // 4. Zero checkpoints in models/checkpoints -> clear HTTP 400 error & /prompt never queued
    let promptCalled = false;
    const emptyComfyServer = http.createServer((req, res) => {
      if (req.url === "/object_info/CheckpointLoaderSimple") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            CheckpointLoaderSimple: {
              input: { required: { ckpt_name: [[]] } },
            },
          })
        );
        return;
      }
      if (req.url === "/prompt") {
        promptCalled = true;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      emptyComfyServer.listen(0, "127.0.0.1", () => resolve())
    );
    const ecAddr = emptyComfyServer.address();
    assert.ok(ecAddr && typeof ecAddr === "object");

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "comfy-empty-ckpt-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.COMFYUI_URL = `http://127.0.0.1:${ecAddr.port}`;
    const { server, baseUrl } = await makeServer(tmpDir);

    try {
      const genAiRes = await fetch(`${baseUrl}/api/media/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "comfyui",
          prompt: "Assemblée parlementaire européenne",
          seed: 4242,
        }),
      });
      assert.equal(genAiRes.status, 400);
      const genAiJson = (await genAiRes.json()) as { success: boolean; error?: string };
      assert.equal(genAiJson.success, false);
      assert.match(genAiJson.error || "", /models\/checkpoints/i);

      const genDirectRes = await fetch(`${baseUrl}/api/media/comfyui/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Assemblée parlementaire européenne",
          seed: 4242,
        }),
      });
      assert.equal(genDirectRes.status, 400);
      const genDirectJson = (await genDirectRes.json()) as { success: boolean; error?: string };
      assert.equal(genDirectJson.success, false);
      assert.match(genDirectJson.error || "", /models\/checkpoints/i);
      assert.equal(promptCalled, false);
    } finally {
      await closeServer(server);
      await closeServer(emptyComfyServer);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("constructs clean 768x1344 9:16 txt2img workflow with seed propagation and stores output with SHA-256 .meta.json sidecar", async () => {
    const workflow = buildComfyUiTextToImageWorkflow({
      prompt: "Centrales solaires dans les Alpes françaises au lever du soleil",
      seed: 987654321,
      checkpoint: "flux1-schnell-fp8.safetensors",
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;

    assert.equal(workflow["4"].class_type, "CheckpointLoaderSimple");
    assert.equal(workflow["4"].inputs.ckpt_name, "flux1-schnell-fp8.safetensors");
    assert.equal(workflow["5"].class_type, "EmptyLatentImage");
    assert.equal(workflow["5"].inputs.width, 768);
    assert.equal(workflow["5"].inputs.height, 1344);
    assert.equal(workflow["6"].class_type, "CLIPTextEncode");
    assert.match(String(workflow["6"].inputs.text), /Centrales solaires/);
    assert.equal(workflow["7"].class_type, "CLIPTextEncode");
    assert.match(String(workflow["7"].inputs.text), /watermark/i);
    assert.match(String(workflow["7"].inputs.text), /text/i);
    assert.equal(workflow["3"].class_type, "KSampler");
    assert.equal(workflow["3"].inputs.seed, 987654321);
    assert.equal(workflow["8"].class_type, "VAEDecode");
    assert.equal(workflow["9"].class_type, "SaveImage");

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=",
      "base64"
    );
    const expectedSha256 = crypto.createHash("sha256").update(tinyPng).digest("hex").toLowerCase();

    let capturedPromptPayload: Record<string, unknown> | null = null;
    let historyPolls = 0;

    const comfyServer = http.createServer((req, res) => {
      if (req.url === "/object_info/CheckpointLoaderSimple") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            CheckpointLoaderSimple: {
              input: {
                required: {
                  ckpt_name: [["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]],
                },
              },
            },
          })
        );
        return;
      }
      if (req.url === "/prompt" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
          capturedPromptPayload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
            string,
            unknown
          >;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "win-lowvram-job-1" }));
        });
        return;
      }
      if (req.url === "/history/win-lowvram-job-1") {
        historyPolls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (historyPolls === 1) {
          res.end(JSON.stringify({}));
          return;
        }
        res.end(
          JSON.stringify({
            "win-lowvram-job-1": {
              status: { status_str: "success", completed: true },
              outputs: {
                "9": {
                  images: [{ filename: "ainews_reconstruction_00001.png", subfolder: "", type: "output" }],
                },
              },
            },
          })
        );
        return;
      }
      if (req.url?.startsWith("/view?")) {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(tinyPng);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => comfyServer.listen(0, "127.0.0.1", () => resolve()));
    const cAddr = comfyServer.address();
    assert.ok(cAddr && typeof cAddr === "object");

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "comfy-e2e-"));
    const cacheDir = path.join(tmpDir, "cached-media");
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.COMFYUI_URL = `http://127.0.0.1:${cAddr.port}`;
    process.env.COMFYUI_CHECKPOINT = "v1-5-pruned-emaonly.safetensors";
    process.env.MEDIA_CACHE_DIR = cacheDir;

    const { server, baseUrl } = await makeServer(tmpDir);

    try {
      const genRes = await generateComfyUiImageServer({
        prompt: "Salle des marchés financiers à Paris",
        width: 1080,
        height: 1920,
        seed: 777123,
        pollIntervalMs: 30,
        mediaDir: cacheDir,
      });

      assert.equal(genRes.ok, true, genRes.error);
      assert.ok(genRes.item);
      assert.equal(genRes.item.width, 768);
      assert.equal(genRes.item.height, 1344);
      assert.equal(genRes.item.seed, 777123);
      assert.equal(genRes.item.imageSha256, expectedSha256);
      assert.ok(historyPolls >= 2);

      const sentGraph = (capturedPromptPayload as { prompt?: Record<string, { inputs: Record<string, unknown> }> })
        ?.prompt;
      assert.ok(sentGraph);
      assert.equal(sentGraph["4"].inputs.ckpt_name, "v1-5-pruned-emaonly.safetensors");
      assert.equal(sentGraph["5"].inputs.width, 768);
      assert.equal(sentGraph["5"].inputs.height, 1344);
      assert.equal(sentGraph["3"].inputs.seed, 777123);

      // Verify cached image and SHA-256 .meta.json sidecar endpoints
      const imgRes = await fetch(`${baseUrl}${genRes.item.url}`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get("x-content-type-options"), "nosniff");

      const sidecarRes = await fetch(`${baseUrl}${genRes.item.provenanceSidecarUrl}`);
      assert.equal(sidecarRes.status, 200);
      const sidecar = (await sidecarRes.json()) as {
        imageSha256: string;
        seed?: number;
        width?: number;
        height?: number;
        generatorProvider?: string;
      };
      assert.equal(sidecar.imageSha256, expectedSha256);
      assert.equal(sidecar.seed, 777123);
      assert.equal(sidecar.width, 768);
      assert.equal(sidecar.height, 1344);
      assert.equal(sidecar.generatorProvider, "comfyui");
    } finally {
      await closeServer(server);
      await closeServer(comfyServer);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
