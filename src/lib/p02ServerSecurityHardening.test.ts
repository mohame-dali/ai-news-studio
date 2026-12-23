import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Tab } from "@/types";
import { applyTabEditorialStatus } from "@/lib/storage";
import { applySegmentLicenseCertification } from "@/lib/renderedMedia";
import { EXPORT_AUTH_HEADER, type ExportAuthorization } from "@/lib/exportAuthorization";
import { createAppServer } from "../../server.ts";
import { issueExportAuthorization, resetSecurityStateForTesting } from "../../server/security.ts";
import {
  MAX_OLLAMA_BODY_BYTES,
  isAllowedOllamaProxyRequest,
  normalizeOllamaSubPath,
} from "../../server/handlers/ollamaProxyHandler.ts";
import {
  SafeFetchError,
  fetchWithValidatedRedirects,
  isUrlForbidden,
  validateOutboundUrl,
} from "../../server/safeFetch.ts";
import {
  DEFAULT_FFMPEG_TIMEOUT_MS,
  MAX_FRAME_COUNT,
  MAX_TRANSCODE_BODY_BYTES,
  formatFfmpegConcatLine,
  runCommandWithEscalatingTimeout,
  setTranscodeCommandRunnerForTesting,
  writeJsonFrameSequenceToWorkDir,
} from "../../server/handlers/transcodeHandler.ts";
import {
  handleMediaRequest,
  mapWikimediaPageToMediaItem,
  serveCachedMediaFile,
} from "../../server/handlers/mediaHandler.ts";
import {
  checkLanguageToolOptional,
  isLoopbackUrl,
} from "./scriptEngine/frenchStyleRulesLinter";
import {
  KokoroSubprocessError,
  spawnPersistentKokoroWorker,
} from "../../server/handlers/ttsHandler.ts";

const originalFetch = globalThis.fetch;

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

function encodeExportAuthHeader(auth: ExportAuthorization): string {
  return Buffer.from(JSON.stringify(auth), "utf8").toString("base64url");
}

function buildValidEncodedWavBase64(): string {
  // Valid 44-byte RIFF/WAVE header + 100 bytes PCM = 144 bytes (> 44 bytes required)
  const buf = Buffer.alloc(144, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(136, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24);
  buf.writeUInt32LE(48000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(100, 40);
  return buf.toString("base64");
}

function makeApprovedExportContext() {
  const seg = applySegmentLicenseCertification(
    {
      id: "seg-sec-1",
      type: "segment",
      style: "bottom",
      mood: "neutral",
      cameraMovement: "zoom-in",
      text: "La production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
      texts: [
        {
          type: "text",
          line_id: 1,
          text: "La production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
          displayText: "La production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
          who: "default",
          start: 0,
          end: 2,
        },
      ],
      start: 0,
      end: 2,
    },
    true,
    "Éditeur Chef"
  ).segment;

  const baseTab: Tab = {
    storyId: "p02-sec-story",
    articleUrl: "https://www.insee.fr/fr/statistiques/test",
    projectId: "p02-sec-story",
    editorialStatus: "under_review",
    accessStatus: "official",
    sourceMetadata: {
      accessStatus: "official",
      independentSourceCount: 1,
      sourceTitle: "Production industrielle",
      sourceUrl: "https://www.insee.fr/fr/statistiques/test",
      facts: [{ fact: "La production industrielle progresse de 2 % ce trimestre selon l'INSEE." }],
    },
    manuscript: {
      meta: {
        title: "Production industrielle",
        articleUrl: "https://www.insee.fr/fr/statistiques/test",
        pubdate: "2026-12-01T08:00:00Z",
        byline: "Rédaction",
        sources: [{ name: "INSEE", url: "https://www.insee.fr" }],
      },
      segments: [seg],
    },
  };

  const approvedTabs = applyTabEditorialStatus([baseTab], "p02-sec-story", "approved", "OK");
  const issued = issueExportAuthorization({
    generationId: "gen-p02-sec",
    tabs: approvedTabs,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) {
    throw new Error(issued.error);
  }
  return issued.authorization;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  setTranscodeCommandRunnerForTesting(null);
  resetSecurityStateForTesting();
});

describe("P0-2 Server Security & Resource Hardening + P2-1 Cleanup Verification", () => {
  it("1. Normalizes Ollama proxy paths before allowlisting, blocks traversal/smuggling/disallowed routes, enforces 405 & 1 MB limits", async () => {
    // Allowlisted sub-paths + double-slash normalization (both /api/ollama/<route> and /api/<route>)
    assert.equal(normalizeOllamaSubPath("/api/ollama/tags"), "/api/tags");
    assert.equal(normalizeOllamaSubPath("//api/ollama//tags"), "/api/tags");
    assert.equal(normalizeOllamaSubPath("/api/tags"), "/api/tags");
    assert.equal(isAllowedOllamaProxyRequest("GET", "/api/ollama/tags").allowed, true);
    assert.equal(isAllowedOllamaProxyRequest("GET", "/api/ollama/version").allowed, true);
    assert.equal(isAllowedOllamaProxyRequest("POST", "/api/ollama/generate").allowed, true);
    assert.equal(isAllowedOllamaProxyRequest("POST", "/api/ollama/chat").allowed, true);
    assert.equal(isAllowedOllamaProxyRequest("GET", "//api/ollama//tags").allowed, true);

    // Wrong HTTP methods -> 405
    const wrongPostTags = isAllowedOllamaProxyRequest("POST", "/api/ollama/tags");
    assert.equal(wrongPostTags.allowed, false);
    assert.equal(wrongPostTags.statusCode, 405);

    const wrongGetGenerate = isAllowedOllamaProxyRequest("GET", "/api/ollama/generate");
    assert.equal(wrongGetGenerate.allowed, false);
    assert.equal(wrongGetGenerate.statusCode, 405);

    // Disallowed Ollama routes -> 403
    for (const badRoute of [
      "/api/ollama/delete",
      "/api/ollama/pull",
      "/api/ollama/push",
      "/api/ollama/create",
      "/api/ollama/copy",
      "/api/ollama/blobs/sha256:deadbeef",
      "/api/ollama/show",
      "/api/ollama/ps",
      "/api/ollama/v1/chat/completions",
      "/api/ollama/health",
    ]) {
      const check = isAllowedOllamaProxyRequest("POST", badRoute);
      assert.equal(check.allowed, false, `Expected ${badRoute} to be rejected`);
      assert.equal(check.statusCode, 403, `Expected 403 for ${badRoute}`);
    }

    // Traversal, encoded slashes/dots, backslashes, null bytes, query/fragment smuggling
    for (const smugglingPath of [
      "/api/ollama/../delete",
      "/api/ollama/%2e%2e/delete",
      "/api/ollama/%252e%252e/tags",
      "/api/ollama/tags%2f..%2fdelete",
      "/api/ollama\\tags",
      "/api/ollama%5ctags",
      "/api/ollama/tags%00.json",
      "/api/ollama/tags?model=llama3",
      "/api/ollama/generate#frag",
    ]) {
      const check = isAllowedOllamaProxyRequest("GET", smugglingPath);
      assert.equal(check.allowed, false, `Expected ${smugglingPath} to be blocked`);
      assert.equal(check.statusCode, 403, `Expected 403 for ${smugglingPath}`);
    }

    // Malformed percent encoding -> 400
    const malformed = isAllowedOllamaProxyRequest("GET", "/api/ollama/%E0%A4%A");
    assert.equal(malformed.allowed, false);
    assert.equal(malformed.statusCode, 400);

    // Live HTTP server integration check
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p02-ollama-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    let upstreamHitCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:") && !urlStr.includes(":11434")) {
        return originalFetch(input, init);
      }
      upstreamHitCount += 1;
      return new Response(JSON.stringify({ response: "OK" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const delRes = await originalFetch(`${baseUrl}/api/ollama/delete`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "llama3" }),
      });
      assert.equal(delRes.status, 403);

      const queryRes = await originalFetch(`${baseUrl}/api/ollama/tags?smuggle=1`);
      assert.equal(queryRes.status, 403);

      const oversizedPayload = JSON.stringify({
        model: "llama3",
        prompt: "x".repeat(MAX_OLLAMA_BODY_BYTES + 1024),
      });
      const bigRes = await originalFetch(`${baseUrl}/api/ollama/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversizedPayload,
      });
      assert.equal(bigRes.status, 413);
      assert.equal(upstreamHitCount, 0, "Blocked/oversized requests must never reach upstream Ollama");

      // Internal studio health endpoint remains reachable
      const healthRes = await originalFetch(`${baseUrl}/api/ollama/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { status?: string };
      assert.ok(healthJson.status === "active" || healthJson.status === "offline");
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. Blocks private/loopback/encoded/IPv4-mapped/DNS-rebinding SSRF targets and unsafe redirects with HTTP 403", async () => {
    const forbiddenTargets = [
      "http://localhost/admin",
      "http://127.0.0.1:8080/secret",
      "http://0.0.0.0/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://172.16.4.2/internal",
      "http://192.168.1.10/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://0177.0.0.1/",
      "http://127.1/",
      "http://service.internal/",
      "http://printer.local/",
      "file:///etc/passwd",
      "http://user:pass@example.com/",
    ];

    for (const target of forbiddenTargets) {
      assert.equal(isUrlForbidden(target), true, `Expected isUrlForbidden('${target}') === true`);
    }
    assert.equal(isUrlForbidden("https://www.lemonde.fr/politique/article.html"), false);

    // DNS rebinding validation
    await assert.rejects(
      () =>
        validateOutboundUrl("https://rebind.example.com/news", {
          lookupImpl: async () => [{ address: "169.254.169.254", family: 4 }],
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403
    );

    await assert.rejects(
      () =>
        validateOutboundUrl("https://v6map.example.com/news", {
          lookupImpl: async () => [{ address: "::ffff:127.0.0.1", family: 6 }],
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403
    );

    const publicLookup = async (host: string) => {
      if (host === "rebind-target.example.org") {
        return [{ address: "10.0.0.99", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    };

    // Valid <= 5 hop public redirect chain succeeds
    const validRes = await fetchWithValidatedRedirects("https://public.example.com/start", {
      lookupImpl: publicLookup,
      maxRedirects: 5,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u === "https://public.example.com/start") {
          return new Response(null, { status: 302, headers: { location: "/step-1" } });
        }
        if (u === "https://public.example.com/step-1") {
          return new Response(null, {
            status: 301,
            headers: { location: "https://cdn.example.org/final" },
          });
        }
        if (u === "https://cdn.example.org/final") {
          return new Response("<article>Contenu public vérifié</article>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch,
    });
    assert.equal(validRes.status, 200);
    assert.equal(validRes.url, "https://cdn.example.org/final");
    assert.match(validRes.text(), /Contenu public vérifié/);

    // Redirect to internal metadata IP -> blocked with 403
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://public.example.com/redir-meta", {
          lookupImpl: publicLookup,
          fetchImpl: (async () =>
            new Response(null, {
              status: 302,
              headers: { location: "http://169.254.169.254/latest/meta-data/" },
            })) as typeof fetch,
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403
    );

    // Redirect to DNS-rebinding domain -> blocked with 403
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://public.example.com/redir-rebind", {
          lookupImpl: publicLookup,
          fetchImpl: (async () =>
            new Response(null, {
              status: 302,
              headers: { location: "https://rebind-target.example.org/internal" },
            })) as typeof fetch,
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403
    );

    // Redirect loop -> blocked with 403 REDIRECT_LOOP
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://public.example.com/loop-a", {
          lookupImpl: publicLookup,
          fetchImpl: (async (input: RequestInfo | URL) => {
            const u = String(input);
            return new Response(null, {
              status: 302,
              headers: {
                location: u.endsWith("/loop-a")
                  ? "https://public.example.com/loop-b"
                  : "https://public.example.com/loop-a",
              },
            });
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403 && err.code === "REDIRECT_LOOP"
    );

    // > 5 redirects -> blocked with 403 TOO_MANY_REDIRECTS
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://public.example.com/hop-0", {
          lookupImpl: publicLookup,
          maxRedirects: 5,
          fetchImpl: (async (input: RequestInfo | URL) => {
            const match = /hop-(\d+)/.exec(String(input));
            const next = match ? Number(match[1]) + 1 : 1;
            return new Response(null, {
              status: 302,
              headers: { location: `https://public.example.com/hop-${next}` },
            });
          }) as typeof fetch,
        }),
      (err: unknown) =>
        err instanceof SafeFetchError && err.statusCode === 403 && err.code === "TOO_MANY_REDIRECTS"
    );

    // Live /api/scrape-url & /api/fetch-rss HTTP 403 SSRF enforcement
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p02-ssrf-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const scrapeSsrf = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("http://169.254.169.254/latest/meta-data/")}`
      );
      assert.equal(scrapeSsrf.status, 403);

      const rssSsrf = await originalFetch(
        `${baseUrl}/api/fetch-rss?url=${encodeURIComponent("http://127.0.0.1:8080/feed.xml")}`
      );
      assert.equal(rssSsrf.status, 403);
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. Enforces 150 MB & 1,800-frame limits pre-decode, escalates SIGTERM->SIGKILL, and cleans tmpdir before 504", async () => {
    assert.equal(MAX_FRAME_COUNT, 1_800);
    assert.equal(MAX_TRANSCODE_BODY_BYTES, 150 * 1024 * 1024);
    assert.equal(DEFAULT_FFMPEG_TIMEOUT_MS, 120_000);

    // Windows forward-slash concat normalization remains intact
    assert.equal(
      formatFfmpegConcatLine("C:\\Users\\Studio\\Temp\\seg 01's\\frame.png"),
      "file 'C:/Users/Studio/Temp/seg 01'\\''s/frame.png'"
    );

    // Pre-decode rejection for > 1,800 frames: audioWavBase64 is intentionally never decoded
    const emptyWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p02-predecode-"));
    try {
      const tooManyFrames = Array.from<string>({ length: MAX_FRAME_COUNT + 1 }, () => "AAAA");
      await assert.rejects(
        () =>
          writeJsonFrameSequenceToWorkDir(
            {
              fps: 30,
              width: 320,
              height: 180,
              expectedDuration: 61,
              audioWavBase64: "INVALID_AUDIO_NOT_DECODED",
              framesBase64: tooManyFrames,
            },
            emptyWorkDir
          ),
        (err: unknown) =>
          err instanceof Error &&
          err.name === "TranscodeValidationError" &&
          err.message.includes("1800")
      );
      const writtenFiles = await fs.promises.readdir(emptyWorkDir);
      assert.equal(writtenFiles.length, 0, "No audio/frame files may be written when frameCount > 1800");
    } finally {
      await fs.promises.rm(emptyWorkDir, { recursive: true, force: true });
    }

    // Escalating timeout: SIGTERM first, then SIGKILL if ignored
    const receivedSignals: Array<NodeJS.Signals | number | undefined> = [];
    const mockSpawnEscalation = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: (sig?: NodeJS.Signals | number) => boolean;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = (sig?: NodeJS.Signals | number) => {
        receivedSignals.push(sig);
        if (sig === "SIGKILL") {
          queueMicrotask(() => child.emit("close", null, "SIGKILL"));
        }
        return true;
      };
      return child as unknown as ReturnType<typeof import("node:child_process").spawn>;
    }) as unknown as typeof import("node:child_process").spawn;

    const escalatedResult = await runCommandWithEscalatingTimeout("ffmpeg", ["-version"], {
      timeoutMs: 25,
      sigkillDelayMs: 30,
      spawnImpl: mockSpawnEscalation,
    });
    assert.deepEqual(receivedSignals, ["SIGTERM", "SIGKILL"]);
    assert.equal(escalatedResult.timedOut, true);
    assert.equal(escalatedResult.signal, "SIGKILL");

    // Clean exit on SIGTERM does not escalate to SIGKILL
    const cleanSignals: Array<NodeJS.Signals | number | undefined> = [];
    const mockSpawnGraceful = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: (sig?: NodeJS.Signals | number) => boolean;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = (sig?: NodeJS.Signals | number) => {
        cleanSignals.push(sig);
        if (sig === "SIGTERM") {
          queueMicrotask(() => child.emit("close", null, "SIGTERM"));
        }
        return true;
      };
      return child as unknown as ReturnType<typeof import("node:child_process").spawn>;
    }) as unknown as typeof import("node:child_process").spawn;

    const gracefulResult = await runCommandWithEscalatingTimeout("ffmpeg", ["-version"], {
      timeoutMs: 25,
      sigkillDelayMs: 60,
      spawnImpl: mockSpawnGraceful,
    });
    assert.deepEqual(cleanSignals, ["SIGTERM"]);
    assert.equal(gracefulResult.timedOut, true);
    assert.equal(gracefulResult.signal, "SIGTERM");

    // HTTP /api/transcode checks: Content-Length > 150 MB -> 413, and FFmpeg timeout -> 504 after tmpdir cleanup
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p02-transcode-http-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const authForOversize = makeApprovedExportContext();
      const oversizedAuthHeader = encodeExportAuthHeader(authForOversize);
      const res413 = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          `${baseUrl}/api/transcode`,
          {
            method: "POST",
            headers: {
              [EXPORT_AUTH_HEADER]: oversizedAuthHeader,
              "Content-Type": "application/json",
              "Content-Length": String(MAX_TRANSCODE_BODY_BYTES + 1),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(Buffer.from(c)));
            res.on("end", () =>
              resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") })
            );
          }
        );
        req.on("error", () => {
          // Connection reset after immediate 413 response before body completes is expected
        });
        // Send small chunk then end immediately; server rejects via Content-Length pre-check
        req.end("{}");
        req.on("close", () => {
          // handled by response listener
        });
        setTimeout(() => reject(new Error("Timed out waiting for 413")), 3000).unref();
      });
      assert.equal(res413.status, 413);

      // Timeout -> 504 after workDir cleanup
      const beforeTmpEntries = new Set(
        (await fs.promises.readdir(os.tmpdir())).filter((e) => e.startsWith("ainews-transcode-"))
      );
      setTranscodeCommandRunnerForTesting(async () => ({
        code: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "timed out",
        timedOut: true,
      }));

      const authForTimeout = makeApprovedExportContext();
      const validJpgBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
      const timeoutRes = await originalFetch(`${baseUrl}/api/transcode`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [EXPORT_AUTH_HEADER]: encodeExportAuthHeader(authForTimeout),
        },
        body: JSON.stringify({
          fps: 30,
          width: 320,
          height: 180,
          expectedDuration: 1.0,
          frameFormat: "jpeg",
          audioWavBase64: buildValidEncodedWavBase64(),
          framesBase64: [validJpgBase64, validJpgBase64],
          generationId: authForTimeout.generationId,
          approvalFingerprint: authForTimeout.approvalFingerprint,
          mediaRightsFingerprint: authForTimeout.mediaRightsFingerprint,
          aiReviewFingerprint: authForTimeout.aiReviewFingerprint,
          nonce: authForTimeout.nonce,
        }),
      });
      assert.equal(timeoutRes.status, 504);

      const afterTmpEntries = (await fs.promises.readdir(os.tmpdir())).filter(
        (e) => e.startsWith("ainews-transcode-") && !beforeTmpEntries.has(e)
      );
      assert.equal(afterTmpEntries.length, 0, "Transcode workDir must be cleaned before returning 504");
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. Confirms legacy folders (cms, player, fetchers) remain unreferenced while retaining referenced directories and aligned AGENTS.md", () => {
    const root = process.cwd();
    const activeConfigFiles = ["package.json", "tsconfig.json", "vite.config.ts", "server.ts"]
      .map((rel) => path.join(root, rel))
      .filter((p) => fs.existsSync(p));
    const legacyDirRefRe = /(?:from|import\s*\(?|require\()\s*['"`](?:\.\.?\/)+(?:cms|player|fetchers)(?:\/|['"`])/;
    for (const cfgPath of activeConfigFiles) {
      assert.equal(
        legacyDirRefRe.test(fs.readFileSync(cfgPath, "utf8")),
        false,
        `${path.basename(cfgPath)} must not reference legacy cms/, player/, or fetchers/ folders`
      );
    }

    // Retained due to active references in tests/*.py, tsconfig.json, and p0cRenderParity.test.ts
    assert.equal(fs.existsSync(path.join(root, "api")), true);
    assert.equal(fs.existsSync(path.join(root, "plugins")), true);

    const agentsContent = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.match(agentsContent, /<!-- LOVABLE:BEGIN -->/);
    assert.match(agentsContent, /<!-- LOVABLE:END -->/);
    assert.match(agentsContent, /server\.ts/);
    assert.match(agentsContent, /npx tsx --test src\/lib\/\*\.test\.ts/);
    assert.match(agentsContent, /180 s/);
  });

  it("5. Filters SVG from Wikimedia results and enforces 415/CSP sandbox on /api/media/proxy", async () => {
    const retrievedAt = new Date().toISOString();
    const svgItem = mapWikimediaPageToMediaItem(
      {
        pageid: 1,
        title: "File:Vector_diagram.svg",
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Vector_diagram.svg",
            extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" } },
          },
        ],
      },
      retrievedAt
    );
    assert.equal(svgItem, null, "Wikimedia .svg assets must be filtered out");

    const pngItem = mapWikimediaPageToMediaItem(
      {
        pageid: 2,
        title: "File:Photo.png",
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.png",
            width: 1200,
            height: 800,
            extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" } },
          },
        ],
      },
      retrievedAt
    );
    assert.ok(pngItem, "Wikimedia .png assets should remain accepted");

    const invokeProxy = async (contentType: string, bodyBytes: Buffer) => {
      const req = Readable.from([]) as unknown as IncomingMessage;
      req.method = "GET";
      req.url = `/api/media/proxy?url=${encodeURIComponent(
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.png"
      )}`;
      req.headers = { host: "127.0.0.1:3000" };
      req.socket = { remoteAddress: "127.0.0.1" } as IncomingMessage["socket"];

      let statusCode = 200;
      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const res = {
        headersSent: false,
        get statusCode() {
          return statusCode;
        },
        set statusCode(val: number) {
          statusCode = val;
        },
        setHeader(name: string, value: string | number | readonly string[]) {
          headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        },
        getHeader(name: string) {
          return headers[name.toLowerCase()];
        },
        end(chunk?: string | Buffer | Uint8Array) {
          if (chunk) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          this.headersSent = true;
          return this;
        },
      } as unknown as ServerResponse;

      await handleMediaRequest(req, res, {
        proxyFetch: async (url) => ({
          ok: true,
          status: 200,
          statusText: "OK",
          url,
          headers: new Headers({ "content-type": contentType }),
          body: bodyBytes,
          text: () => bodyBytes.toString("utf8"),
        }),
      });

      return { statusCode, headers, body: Buffer.concat(chunks) };
    };

    const svgProxyRes = await invokeProxy("image/svg+xml", Buffer.from("<svg/>", "utf8"));
    assert.equal(svgProxyRes.statusCode, 415);

    const octetProxyRes = await invokeProxy("application/octet-stream", Buffer.from([1, 2, 3]));
    assert.equal(octetProxyRes.statusCode, 415);

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const pngProxyRes = await invokeProxy("image/png", pngBytes);
    assert.equal(pngProxyRes.statusCode, 200);
    assert.equal(pngProxyRes.headers["x-content-type-options"], "nosniff");
    assert.equal(pngProxyRes.headers["content-security-policy"], "sandbox; default-src 'none'");
    assert.deepEqual(pngProxyRes.body, pngBytes);
  });

  it("6. Rejects symlinks escaping MEDIA_CACHE_DIR (403) and broken symlinks (404) in serveCachedMediaFile", () => {
    const prevCacheDir = process.env.MEDIA_CACHE_DIR;
    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "p02-cache-sym-"));
    const cacheDir = path.join(baseTmp, "cache");
    const outsideFile = path.join(baseTmp, "secret.png");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(outsideFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const escapeLink = path.join(cacheDir, "ai-escape-123.png");
    const brokenLink = path.join(cacheDir, "ai-broken-456.png");
    fs.symlinkSync(outsideFile, escapeLink);
    fs.symlinkSync(path.join(baseTmp, "does-not-exist.png"), brokenLink);

    process.env.MEDIA_CACHE_DIR = cacheDir;

    const invokeServe = (filename: string) => {
      let statusCode = 200;
      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const res = {
        headersSent: false,
        get statusCode() {
          return statusCode;
        },
        set statusCode(val: number) {
          statusCode = val;
        },
        setHeader(name: string, value: string | number | readonly string[]) {
          headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        },
        end(chunk?: string | Buffer | Uint8Array) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          this.headersSent = true;
          return this;
        },
      } as unknown as ServerResponse;
      serveCachedMediaFile(filename, res);
      return { statusCode, headers, body: Buffer.concat(chunks).toString("utf8") };
    };

    try {
      const escapeRes = invokeServe("ai-escape-123.png");
      assert.equal(escapeRes.statusCode, 403);

      const brokenRes = invokeServe("ai-broken-456.png");
      assert.equal(brokenRes.statusCode, 404);
    } finally {
      if (prevCacheDir === undefined) {
        delete process.env.MEDIA_CACHE_DIR;
      } else {
        process.env.MEDIA_CACHE_DIR = prevCacheDir;
      }
      fs.rmSync(baseTmp, { recursive: true, force: true });
    }
  });

  it("7. Refuses to start server.ts on HOST=0.0.0.0 without STUDIO_ACCESS_TOKEN (exit code 1)", () => {
    const result = spawnSync(process.execPath, ["server.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: "0.0.0.0",
        PORT: "0",
        STUDIO_ACCESS_TOKEN: "",
        ALLOW_UNAUTHENTICATED_NETWORK_BIND: "",
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 1, `Expected exit code 1, got ${result.status} (stderr: ${result.stderr})`);
    assert.match(result.stderr || "", /REFUS DE DÉMARRAGE|STUDIO_ACCESS_TOKEN/);
  });

  it("8. Hardens frenchStyleRulesLinter isLoopbackUrl, rejects redirects and >512 KB responses", async () => {
    assert.equal(isLoopbackUrl("http://127.0.0.1:8010/v2/check"), true);
    assert.equal(isLoopbackUrl("http://127.0.0.2:8010/v2/check"), true);
    assert.equal(isLoopbackUrl("http://localhost:8010/v2/check"), true);
    assert.equal(isLoopbackUrl("http://[::1]:8010/v2/check"), true);
    assert.equal(isLoopbackUrl("http://[::ffff:127.0.0.1]:8010/v2/check"), true);

    assert.equal(isLoopbackUrl("file:///etc/passwd"), false);
    assert.equal(isLoopbackUrl("ftp://127.0.0.1/check"), false);
    assert.equal(isLoopbackUrl("http://user:pass@127.0.0.1:8010/v2/check"), false);
    assert.equal(isLoopbackUrl("https://evil.example.com/v2/check"), false);
    assert.equal(isLoopbackUrl("http://192.168.1.10:8010/v2/check"), false);

    // Reject 3xx redirects without following
    let redirectSeenInit: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      redirectSeenInit = init;
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/steal" },
      });
    }) as typeof fetch;
    const redirIssues = await checkLanguageToolOptional("Bonjour", "http://127.0.0.1:8010/v2/check");
    assert.deepEqual(redirIssues, []);
    assert.equal(redirectSeenInit?.redirect, "manual");

    // Reject oversized > 512 KB responses fail-open
    let cancelCalled = false;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(256 * 1024));
          },
          cancel() {
            cancelCalled = true;
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as typeof fetch;
    const bigIssues = await checkLanguageToolOptional("Bonjour", "http://127.0.0.1:8010/v2/check");
    assert.deepEqual(bigIssues, []);
    assert.equal(cancelCalled, true);
  });

  it("9. Aborts stalled chunked reader.read() in safeFetch past deadline with 504 TIMEOUT", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    let stalledCancelCalled = false;

    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://public.example.com/stalled", {
          lookupImpl: publicLookup,
          timeoutMs: 80,
          perHopTimeoutMs: 80,
          fetchImpl: (async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array([65, 66, 67]));
                  // Intentionally never close or enqueue more chunks
                },
                cancel() {
                  stalledCancelCalled = true;
                },
              }),
              { status: 200, headers: { "content-type": "text/plain" } }
            )) as typeof fetch,
        }),
      (err: unknown) =>
        err instanceof SafeFetchError && err.statusCode === 504 && err.code === "TIMEOUT"
    );
    assert.equal(stalledCancelCalled, true);
  });

  it("10. Rejects oversized cached media (> 25 MB) and sidecar (> 1 MB) with HTTP 413 and zero stream errors", () => {
    const prevCacheDir = process.env.MEDIA_CACHE_DIR;
    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "p02-cache-cap-"));
    const mediaPath = path.join(baseTmp, "ai-huge-001.png");
    const sidecarPath = `${mediaPath}.meta.json`;
    const smallMediaPath = path.join(baseTmp, "ai-small-002.png");
    const bigSidecarPath = `${smallMediaPath}.meta.json`;

    // Sparse files keep test instant while reporting real stat.size above caps
    const mediaFd = fs.openSync(mediaPath, "w");
    fs.ftruncateSync(mediaFd, 25 * 1024 * 1024 + 1);
    fs.closeSync(mediaFd);
    fs.writeFileSync(sidecarPath, JSON.stringify({ imageSha256: "0".repeat(64) }));

    fs.writeFileSync(smallMediaPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const sidecarFd = fs.openSync(bigSidecarPath, "w");
    fs.ftruncateSync(sidecarFd, 1 * 1024 * 1024 + 1);
    fs.closeSync(sidecarFd);

    process.env.MEDIA_CACHE_DIR = baseTmp;

    const invokeServe = (filename: string) => {
      let statusCode = 200;
      const chunks: Buffer[] = [];
      const res = {
        headersSent: false,
        get statusCode() {
          return statusCode;
        },
        set statusCode(val: number) {
          statusCode = val;
        },
        setHeader() {
          // noop
        },
        end(chunk?: string | Buffer | Uint8Array) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          this.headersSent = true;
          return this;
        },
      } as unknown as ServerResponse;
      serveCachedMediaFile(filename, res);
      return { statusCode, body: Buffer.concat(chunks).toString("utf8") };
    };

    try {
      const hugeMediaRes = invokeServe("ai-huge-001.png");
      assert.equal(hugeMediaRes.statusCode, 413);

      const hugeSidecarRes = invokeServe("ai-small-002.png.meta.json");
      assert.equal(hugeSidecarRes.statusCode, 413);
    } finally {
      if (prevCacheDir === undefined) {
        delete process.env.MEDIA_CACHE_DIR;
      } else {
        process.env.MEDIA_CACHE_DIR = prevCacheDir;
      }
      fs.rmSync(baseTmp, { recursive: true, force: true });
    }
  });

  it("11. Allows non-loopback bind without STUDIO_ACCESS_TOKEN when ALLOW_UNAUTHENTICATED_NETWORK_BIND=1 and logs warning", async () => {
    const freePort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(0, "0.0.0.0", () => {
        const addr = probe.address();
        const port = addr && typeof addr === "object" ? addr.port : 0;
        probe.close(() => resolve(port));
      });
    });
    assert.ok(freePort > 0, "Expected a valid ephemeral TCP port");

    const child = spawn(process.execPath, ["server.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOST: "0.0.0.0",
        PORT: String(freePort),
        STUDIO_ACCESS_TOKEN: "",
        ALLOW_UNAUTHENTICATED_NETWORK_BIND: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill("SIGKILL");
          reject(new Error(`Timed out waiting for server startup (stdout=${stdout}, stderr=${stderr})`));
        }
      }, 10_000);

      const checkReady = () => {
        if (settled) return;
        if (stdout.includes("Standalone server listening") && stderr.includes("ALLOW_UNAUTHENTICATED_NETWORK_BIND=1")) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        checkReady();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
        checkReady();
      });
      child.once("exit", (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Server exited early with code ${code} (stdout=${stdout}, stderr=${stderr})`));
        }
      });
    });

    assert.match(stderr, /AVERTISSEMENT SÉCURITÉ/);
    assert.match(stderr, /ALLOW_UNAUTHENTICATED_NETWORK_BIND=1/);

    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
        resolve();
      }, 4_000).unref();
    });
  });

  it("12. Rejects batch metacharacters in spawnPersistentKokoroWorker on Windows batch pythonPath", () => {
    const badBatchPaths = [
      "C:\\kokoro\\run&calc.cmd",
      "C:\\kokoro\\run|whoami.bat",
      "C:\\kokoro\\run^evil.cmd",
      "C:\\kokoro\\run\"evil.cmd",
      "C:\\kokoro\\run<in>.bat",
      "C:\\kokoro\\run%PATH%.cmd",
      "C:\\kokoro\\run\nevil.cmd",
      "C:\\kokoro\\run\revil.bat",
    ];

    for (const badPath of badBatchPaths) {
      assert.throws(
        () => spawnPersistentKokoroWorker(badPath, "synth.py", { platform: "win32" }),
        (err: unknown) =>
          err instanceof KokoroSubprocessError &&
          err.kind === "crash" &&
          /caractères non autorisés/i.test(err.message),
        `Expected rejection for ${JSON.stringify(badPath)}`
      );
    }
  });
});
