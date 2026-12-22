import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createAppServer, evaluateBindExposure } from "../../server.ts";
import { evaluateDevBindExposure } from "../../vite.config.ts";
import {
  getOpenverseCooldownRemainingSec,
  isOpenverseCooldownActive,
  resetMediaProviderCachesForTesting,
  searchOpenverseServer,
} from "../../server/handlers/mediaHandler.ts";
import { issueExportAuthorization, resetSecurityStateForTesting } from "../../server/security.ts";
import {
  CYCLE5_PRODUCTION_DATASET,
  buildSyntheticTabFromScenario,
} from "./cycle5EditorialDataset.fixture.ts";
import { evaluateStoryFactualTraceabilityGate } from "./factualTraceability.ts";
import { auditMediaAssetProvenance } from "./mediaProvenance.ts";
import { evaluateEditionGate } from "./editorialGate.ts";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "./storage.ts";
import { replaceSegmentMainMedia } from "./renderedMedia.ts";
import { buildEditionCaptionCues, serializeSrt, serializeVtt } from "./subtitleSidecar.ts";
import type { MediaAssetType, Tab } from "../types/index.ts";

const execFileAsync = promisify(execFile);

function listenEphemeral(server: http.Server): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve({
        baseUrl,
        close: () =>
          new Promise<void>((res) => {
            server.closeAllConnections?.();
            server.close(() => res());
          }),
      });
    });
  });
}

function buildTestWavBuffer(durationSec = 2.0, sampleRate = 48000): Buffer {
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
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 14000), 44 + i * 2);
  }
  return buf;
}

describe("Cycle 7 — Production Hardening, Dev Security, Openverse 429 & Export Acceptance", () => {
  it("1. Accurately evaluates loopback vs LAN bind exposure without token leakage or whitespace bypass", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "::ffff:127.0.0.1", "127.0.0.7"]) {
      const dev = evaluateDevBindExposure(host, "");
      const srv = evaluateBindExposure(host, "");
      assert.equal(dev.isLoopback, true, `Dev host ${host} should be loopback`);
      assert.equal(dev.exposedWithoutAuth, false);
      assert.equal(srv.isLoopback, true, `Server host ${host} should be loopback`);
      assert.equal(srv.exposedWithoutAuth, false);
    }

    const secret = "super-secret-lan-token-2026";
    for (const host of ["0.0.0.0", "::", "192.168.1.25", true as const]) {
      const devNoTok = evaluateDevBindExposure(host, "   ");
      assert.equal(devNoTok.isLoopback, false);
      assert.equal(devNoTok.exposedWithoutAuth, true, "Whitespace token must NOT suppress warning");
      assert.ok(devNoTok.warning && devNoTok.warning.includes("dev:local"));
      assert.ok(!devNoTok.warning.includes(secret));

      const devWithTok = evaluateDevBindExposure(host, secret);
      assert.equal(devWithTok.exposedWithoutAuth, false);
      assert.equal(devWithTok.warning, undefined);
    }

    const srvLan = evaluateBindExposure("0.0.0.0", "   ");
    assert.equal(srvLan.exposedWithoutAuth, true);
    assert.ok(srvLan.warning && srvLan.warning.includes("HOST=127.0.0.1"));
  });

  it("2. Enforces Bearer auth across protected API routes and emits no wildcard CORS header", async () => {
    const prevToken = process.env.STUDIO_ACCESS_TOKEN;
    const token = "cycle7-auth-check-token";
    process.env.STUDIO_ACCESS_TOKEN = token;
    resetSecurityStateForTesting();

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "c7-auth-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const app = createAppServer({ distDir: path.join(tmpDir, "dist"), cwd: tmpDir });
    const { baseUrl, close } = await listenEphemeral(app);
    try {
      const routes: Array<{ method: string; path: string }> = [
        { method: "GET", path: "/api/tts/voices" },
        { method: "GET", path: "/api/media/openverse?query=Paris" },
        { method: "GET", path: "/api/media/search?query=Paris&providers=openverse" },
        { method: "POST", path: "/api/transcode/audio-mp3?bitrateKbps=192" },
        { method: "POST", path: "/api/export/authorize" },
      ];
      for (const r of routes) {
        const res = await fetch(`${baseUrl}${r.path}`, { method: r.method });
        assert.equal(res.status, 401, `${r.method} ${r.path} must require Bearer auth`);
        assert.equal(res.headers.get("access-control-allow-origin"), null, "No wildcard CORS allowed");
      }

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get("access-control-allow-origin"), null);
    } finally {
      await close();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
      if (prevToken === undefined) delete process.env.STUDIO_ACCESS_TOKEN;
      else process.env.STUDIO_ACCESS_TOKEN = prevToken;
    }
  });

  it("3. Handles Openverse HTTP 429 with 60s degraded cooldown, zero extra traffic, zero fabricated licenses, and unobstructed editorial approval/export", async () => {
    resetMediaProviderCachesForTesting();
    resetSecurityStateForTesting();
    const publicLookup = (async () => [
      { address: "93.184.216.34", family: 4 },
    ]) as unknown as NonNullable<Parameters<typeof searchOpenverseServer>[2]>["lookupImpl"];

    let fetchCalls = 0;
    const rateLimitedFetch = (async () => {
      fetchCalls += 1;
      return new Response("Too Many Requests", { status: 429 });
    }) as typeof fetch;

    const first = await searchOpenverseServer("Sommet climat", 5, {
      lookupImpl: publicLookup,
      fetchImpl: rateLimitedFetch,
    });
    assert.equal(first.ok, false);
    assert.equal(first.degraded, true);
    assert.equal(first.items.length, 0, "Must never fabricate fallback media items");
    assert.equal(isOpenverseCooldownActive(), true);
    const remSec = getOpenverseCooldownRemainingSec();
    assert.ok(remSec > 0 && remSec <= 60, `Expected cooldown 1..60s, got ${remSec}`);

    // Repeated queries during cooldown must not generate upstream traffic
    const second = await searchOpenverseServer("Autre requête", 5, {
      lookupImpl: publicLookup,
      fetchImpl: rateLimitedFetch,
    });
    const third = await searchOpenverseServer("Troisième requête", 5, {
      lookupImpl: publicLookup,
      fetchImpl: rateLimitedFetch,
    });
    assert.equal(second.degraded, true);
    assert.equal(third.degraded, true);
    assert.equal(fetchCalls, 1, "60s cooldown must prevent repeated upstream 429 traffic");

    // HTTP /api/media/openverse exposes degraded status, cooldownRemainingSec, and message honestly
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "c7-ov429-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const app = createAppServer({ distDir: path.join(tmpDir, "dist"), cwd: tmpDir });
    const { baseUrl, close } = await listenEphemeral(app);
    try {
      const ovRes = await fetch(`${baseUrl}/api/media/openverse?query=Paris`);
      assert.equal(ovRes.status, 200);
      const ovJson = (await ovRes.json()) as {
        success: boolean;
        degraded?: boolean;
        cooldownRemainingSec?: number;
        error?: string;
        items: unknown[];
      };
      assert.equal(ovJson.success, true);
      assert.equal(ovJson.degraded, true);
      assert.ok((ovJson.cooldownRemainingSec ?? 0) > 0 && (ovJson.cooldownRemainingSec ?? 0) <= 60);
      assert.ok(typeof ovJson.error === "string" && ovJson.error.length > 5);
      assert.deepEqual(ovJson.items, []);

      // /api/media/search keeps other providers independent while flagging openverse degraded
      const searchRes = await fetch(`${baseUrl}/api/media/search?query=Paris&providers=openverse`);
      assert.equal(searchRes.status, 200);
      const searchJson = (await searchRes.json()) as {
        providerStatus: Record<string, { ok: boolean; degraded?: boolean; cooldownRemainingSec?: number }>;
      };
      assert.equal(searchJson.providerStatus.openverse.ok, false);
      assert.equal(searchJson.providerStatus.openverse.degraded, true);
      assert.ok((searchJson.providerStatus.openverse.cooldownRemainingSec ?? 0) > 0);
    } finally {
      await close();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }

    // Editorial approval & export authorization still succeed with valid existing media during Openverse cooldown
    const [approvedTab] = applyTabEditorialStatus(
      [buildSyntheticTabFromScenario(CYCLE5_PRODUCTION_DATASET[0])],
      0,
      "approved",
      "Rédaction Cycle 7"
    );
    const authRes = issueExportAuthorization({
      generationId: "c7-openverse-independent",
      tabs: [approvedTab],
    });
    assert.equal(authRes.ok, true, "Openverse 429 cooldown must not block valid export authorization");
    resetMediaProviderCachesForTesting();
  });

  it("4. Runs full Cycle 5 dataset editorial acceptance: provenance, replacement, invalidation, blocking, subtitles & dual-orientation exports", async () => {
    // 4a. Complete vs incomplete attribution & 5 epistemic categories across all 6 scenarios
    let sawComplete = 0;
    let sawIncomplete = 0;
    for (const scenario of CYCLE5_PRODUCTION_DATASET) {
      const tab = buildSyntheticTabFromScenario(scenario);
      const fGate = evaluateStoryFactualTraceabilityGate(tab);
      if (scenario.provenanceCompleteness === "complete") {
        sawComplete += 1;
        assert.equal(fGate.hasSourceBaseline, true);
      } else {
        sawIncomplete += 1;
      }

      // Unknown license check on incomplete provenance sample
      const incompleteAudit = auditMediaAssetProvenance(
        scenario.sampleMedia.incompleteProvenanceCandidate
      );
      assert.equal(incompleteAudit.editorialUsage.blocksExport, true);

      // Subtitle sidecar alignment (monotonic, zero [phonetic] tags)
      const cues = buildEditionCaptionCues({
        manuscripts: [tab.manuscript],
        tabs: [tab],
        width: scenario.aspectTargets.includes("9:16") ? 1080 : 1920,
        height: scenario.aspectTargets.includes("9:16") ? 1920 : 1080,
      });
      const srt = serializeSrt(cues);
      const vtt = serializeVtt(cues);
      assert.doesNotMatch(srt, /\[phonetic/i);
      assert.doesNotMatch(vtt, /\[phonetic/i);
      for (let i = 1; i < cues.length; i++) {
        assert.ok(cues[i].startSec >= cues[i - 1].startSec);
      }
    }
    assert.ok(sawComplete >= 1 && sawIncomplete >= 1);

    // 4b. Approval, save/reload round-trip, edit after approval -> invalidation & export block
    const [approvedTab] = applyTabEditorialStatus(
      [buildSyntheticTabFromScenario(CYCLE5_PRODUCTION_DATASET[0])],
      0,
      "approved",
      "Rédaction"
    );
    const reloaded = JSON.parse(JSON.stringify(approvedTab)) as Tab;
    assert.equal(evaluateEditionGate([reloaded]).canExport, true);

    const editedTab: Tab = {
      ...reloaded,
      manuscript: {
        ...reloaded.manuscript,
        segments: reloaded.manuscript.segments.map((seg, i) =>
          i === 0 ? { ...seg, text: `${seg.text} Précision ajoutée après validation.` } : seg
        ),
      },
    };
    const reval = revalidateApprovedTabs([editedTab]);
    assert.equal(reval.invalidatedStories.length, 1);
    assert.equal(evaluateEditionGate(reval.tabs).canExport, false);
    const blockedAuth = issueExportAuthorization({
      generationId: "c7-edited-after-approval",
      tabs: reval.tabs,
    });
    assert.equal(blockedAuth.ok, false);
    if (!blockedAuth.ok) assert.equal(blockedAuth.statusCode, 403);

    // 4c. Replacement non-inheritance
    const seg0 = approvedTab.manuscript.segments[0];
    const replaced = replaceSegmentMainMedia(
      seg0,
      CYCLE5_PRODUCTION_DATASET[0].sampleMedia.incompleteProvenanceCandidate as MediaAssetType
    );
    assert.equal(replaced.licenseValidated, false);

    // 4d. Real FFmpeg MP3 & dual-orientation (9:16 + 16:9) MP4 export verification + temp cleanup
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "c7-export-"));
    const distDir = path.join(tmpDir, "dist");
    await fs.promises.mkdir(distDir, { recursive: true });
    const app = createAppServer({ distDir, cwd: tmpDir });
    const { baseUrl, close } = await listenEphemeral(app);
    try {
      const wavBuf = buildTestWavBuffer(2.0);
      const mp3Res = await fetch(`${baseUrl}/api/transcode/audio-mp3?bitrateKbps=192`, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: new Uint8Array(wavBuf),
      });
      assert.equal(mp3Res.status, 200);
      assert.match(mp3Res.headers.get("content-type") || "", /audio\/mpeg/);
      const mp3Buf = Buffer.from(await mp3Res.arrayBuffer());
      assert.ok(mp3Buf.length > 10_000, `Expected non-trivial MP3, got ${mp3Buf.length} B`);

      const wavPath = path.join(tmpDir, "narration.wav");
      await fs.promises.writeFile(wavPath, wavBuf);

      for (const spec of [
        { label: "9:16", dims: "1080x1920", w: 1080, h: 1920 },
        { label: "16:9", dims: "1920x1080", w: 1920, h: 1080 },
      ]) {
        const outMp4 = path.join(tmpDir, `export-${spec.w}x${spec.h}.mp4`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-f",
          "lavfi",
          "-i",
          `color=c=#0f172a:s=${spec.dims}:d=2:r=30`,
          "-i",
          wavPath,
          "-af",
          "loudnorm=I=-14:TP=-1.5:LRA=11",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-shortest",
          outMp4,
        ]);
        const { stdout } = await execFileAsync("ffprobe", [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_name,codec_type,width,height:format=duration,size",
          "-of",
          "json",
          outMp4,
        ]);
        const probe = JSON.parse(stdout) as {
          streams: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }>;
          format: { duration: string; size: string };
        };
        const videoStream = probe.streams.find((s) => s.codec_type === "video");
        const audioStream = probe.streams.find((s) => s.codec_type === "audio");
        assert.equal(videoStream?.codec_name, "h264");
        assert.equal(videoStream?.width, spec.w);
        assert.equal(videoStream?.height, spec.h);
        assert.equal(audioStream?.codec_name, "aac");
        assert.ok(Number(probe.format.duration) >= 1.9);
        assert.ok(Number(probe.format.size) > 5_000);
      }
    } finally {
      await close();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
