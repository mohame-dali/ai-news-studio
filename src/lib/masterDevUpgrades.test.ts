import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  clearStudioAccessToken,
  getStudioAccessToken,
  getStudioAuthState,
  installStudioAuthFetchInterceptor,
  isSameOriginApiRequest,
  resetStudioAuthStateForTesting,
  setStudioAccessToken,
  studioFetch,
  verifyAndSetStudioAccessToken,
} from "@/lib/studioApiClient";
import { isBlockedCommercialAutoDomain as isBlockedFromLeaf } from "@/lib/mediaDomainRules";
import {
  PLANNED_EXTERNAL_RANKER_PROVIDERS,
  isBlockedCommercialAutoDomain as isBlockedFromRanker,
} from "@/lib/visualRanker";
import {
  buildEcbBigNumberScene,
  buildEcbD3ChartScene,
} from "@/services/financeService";
import { handleHealthRequest } from "../../server/handlers/healthHandler.ts";
import { handleTranscodeRequest } from "../../server/handlers/transcodeHandler.ts";
import { resetSecurityStateForTesting } from "../../server/security.ts";

function buildSilentWaveBuffer(durationSec = 1, sampleRate = 48000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  // Subtle 440Hz tone so loudnorm & MP3 encoder exercise real PCM signal
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

describe("Master Development Upgrades (R-02, R-03, R-05, R-06, R-08/B, R-09, R-10C)", () => {
  it("R-02: removes cheerio dependency and uses JSDOM across scrapingHandler & newsHandler", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as {
      dependencies?: Record<string, string>;
    };
    assert.equal(pkg.dependencies?.cheerio, undefined);
    const scrapingSrc = fs.readFileSync("server/handlers/scrapingHandler.ts", "utf8");
    const newsSrc = fs.readFileSync("server/handlers/newsHandler.ts", "utf8");
    assert.equal(/from ['"]cheerio['"]/.test(scrapingSrc), false);
    assert.equal(/from ['"]cheerio['"]/.test(newsSrc), false);
  });

  it("R-03: studioApiClient keeps Bearer token strictly in memory and handles 401/verify/logout", async () => {
    resetStudioAuthStateForTesting();
    const src = fs.readFileSync("src/lib/studioApiClient.ts", "utf8");
    assert.equal(/localStorage|sessionStorage|indexedDB/i.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "")), false);

    // 401 without token opens modal
    const mock401 = async () =>
      new Response(JSON.stringify({ error: "Authentification requise" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    const res401 = await studioFetch("/api/news/sources", undefined, mock401);
    assert.equal(res401.status, 401);
    assert.equal(getStudioAuthState().modalOpen, true);
    assert.equal(getStudioAuthState().authRequiredDetected, true);

    // Invalid token rejected and not stored
    const badVerify = await verifyAndSetStudioAccessToken("wrong", mock401);
    assert.equal(badVerify.ok, false);
    assert.equal(getStudioAccessToken(), null);

    // Valid token verified, attached to /api/* calls, and NOT to external URLs
    let seenHeaders: Headers | null = null;
    const mockOk = async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const okVerify = await verifyAndSetStudioAccessToken("secret-token-123", mockOk);
    assert.equal(okVerify.ok, true);
    assert.equal(getStudioAccessToken(), "secret-token-123");
    assert.equal(getStudioAuthState().modalOpen, false);

    await studioFetch("/api/tts/voices", undefined, mockOk);
    assert.equal(seenHeaders!.get("Authorization"), "Bearer secret-token-123");

    await studioFetch("https://example.org/public", undefined, mockOk);
    assert.equal(seenHeaders!.get("Authorization"), null);

    clearStudioAccessToken();
    assert.equal(getStudioAccessToken(), null);
    setStudioAccessToken("temp");
    clearStudioAccessToken();
    assert.equal(getStudioAccessToken(), null);
  });

  it("R-05: breaks runtime circular dependency mediaIntelligence.ts <-> visualRanker.ts while preserving API", () => {
    const miSrc = fs.readFileSync("src/lib/mediaIntelligence.ts", "utf8");
    assert.equal(/from ["']@\/lib\/visualRanker["']/.test(miSrc), false);
    assert.match(miSrc, /from ["']@\/lib\/mediaDomainRules["']/);
    assert.equal(isBlockedFromLeaf, isBlockedFromRanker);
    assert.equal(isBlockedFromRanker("https://www.cgtn.com/news"), true);
    assert.equal(isBlockedFromRanker("https://commons.wikimedia.org/wiki/File:Test.jpg"), false);
  });

  it("R-06: marks ecb implemented, wires SceneConfigPanel, and builds d3-chart & big-number specs", () => {
    assert.equal(PLANNED_EXTERNAL_RANKER_PROVIDERS.ecb.implemented, true);
    const panelSrc = fs.readFileSync("src/components/EditPage/SceneConfigPanel.tsx", "utf8");
    assert.match(panelSrc, /fetchEcbSeriesClient/);
    assert.match(panelSrc, /buildEcbD3ChartScene/);
    assert.match(panelSrc, /buildEcbBigNumberScene/);

    const sampleData = {
      ok: true,
      success: true,
      seriesId: "EXR" as const,
      seriesLabel: "Taux de change EUR/USD",
      labels: ["2026-12-01", "2026-12-02"],
      values: [1.0812, 1.0845],
      unit: "USD",
      source: "Source: European Central Bank (ECB Data Portal)",
      asOfDate: "2026-12-02",
    };
    const chart = buildEcbD3ChartScene(sampleData);
    assert.equal(chart.type, "d3-chart");
    assert.equal(chart.provenance, "PUBLIC_DATA");
    assert.equal(chart.data.length, 2);

    const kpi = buildEcbBigNumberScene(sampleData);
    assert.equal(kpi.type, "big-number");
    assert.equal(kpi.formattedValue, "1,0845");
    assert.equal(kpi.unit, "USD");
  });

  it("R-08 & R-08B: exposes structured EditConfig controls and interactive MapComponent/EditMap", () => {
    const configSrc = fs.readFileSync("src/components/EditPage/EditConfig.tsx", "utf8");
    assert.match(configSrc, /Identité visuelle, couleurs & logo/);
    assert.match(configSrc, /Audio, musique de fond & rythme/);
    assert.match(configSrc, /Préférences d’export par défaut/);

    const mapSrc = fs.readFileSync("src/components/Map/MapComponent.tsx", "utf8");
    assert.match(mapSrc, /geoMercator/);
    assert.match(mapSrc, /onLocationChange/);
    assert.match(mapSrc, /onPointerDown/);

    const editMapSrc = fs.readFileSync("src/components/EditPage/EditMap.tsx", "utf8");
    assert.match(editMapSrc, /interactive/);
    assert.match(editMapSrc, /QUICK_MAP_PRESETS/);
  });

  it("R-09: GET /api/ready reports explicit providerStatuses across all studio providers", async () => {
    const prevKey = process.env.CLOUDFLARE_API_TOKEN;
    const prevAcct = process.env.CLOUDFLARE_ACCOUNT_ID;
    // Partial credential must NOT mark aiImageConfigured true
    process.env.CLOUDFLARE_API_TOKEN = "token-only";
    delete process.env.CLOUDFLARE_ACCOUNT_ID;

    const server = http.createServer(async (req, res) => {
      const handled = await handleHealthRequest(req, res);
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/ready`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        checks: {
          providers: Record<string, boolean>;
          providerStatuses: Record<string, { configured: boolean; status: string }>;
        };
      };
      assert.equal(body.checks.providers.aiImageConfigured, false);
      for (const name of [
        "freeNewsApi",
        "worldNews",
        "mediastack",
        "youtube",
        "pexels",
        "unsplash",
        "pixabay",
        "europeana",
        "nasa",
        "openverse",
        "wikimedia",
        "ecb",
        "dvids",
        "aiImage",
        "ollama",
        "edgeTts",
        "kokoro",
      ]) {
        assert.ok(body.checks.providerStatuses[name], `Missing providerStatuses.${name}`);
      }
    } finally {
      if (prevKey === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevKey;
      if (prevAcct === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevAcct;
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("R-10C: POST /api/transcode/audio-mp3 enforces auth/validation and encodes real FFmpeg MP3 verified by ffprobe", async () => {
    const prevToken = process.env.STUDIO_ACCESS_TOKEN;
    process.env.STUDIO_ACCESS_TOKEN = "mp3-test-secret";
    resetSecurityStateForTesting();

    const server = http.createServer(async (req, res) => {
      const handled = await handleTranscodeRequest(req, res);
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp3-verify-"));

    try {
      // 1. Missing Bearer -> 401
      const unauthRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3`, {
        method: "POST",
        body: Buffer.from("not-wav"),
      });
      assert.equal(unauthRes.status, 401);

      // 2. Invalid non-WAV -> 400
      const badRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3`, {
        method: "POST",
        headers: { Authorization: "Bearer mp3-test-secret" },
        body: Buffer.from("not-a-valid-wave-file-payload-at-all-1234567890"),
      });
      assert.equal(badRes.status, 400);

      // 3. Valid 1s WAV -> real FFmpeg libmp3lame MP3
      const wavBuf = buildSilentWaveBuffer(1, 48000);
      const okRes = await fetch(
        `http://127.0.0.1:${addr.port}/api/transcode/audio-mp3?bitrateKbps=192`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer mp3-test-secret",
            "Content-Type": "audio/wav",
          },
          body: new Uint8Array(wavBuf),
        }
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("content-type"), "audio/mpeg");
      assert.equal(okRes.headers.get("cache-control"), "no-store");

      const mp3Bytes = Buffer.from(await okRes.arrayBuffer());
      assert.ok(mp3Bytes.length > 4000, `Expected real MP3 bytes, got ${mp3Bytes.length}`);

      const mp3Path = path.join(tmpDir, "out.mp3");
      fs.writeFileSync(mp3Path, mp3Bytes);
      const probeJson = JSON.parse(
        execFileSync(
          "ffprobe",
          ["-v", "error", "-show_format", "-show_streams", "-of", "json", mp3Path],
          { encoding: "utf8" }
        )
      ) as {
        streams: Array<{ codec_name: string; sample_rate: string; channels: number }>;
        format: { duration: string };
      };
      const stream = probeJson.streams[0];
      assert.equal(stream.codec_name, "mp3");
      assert.equal(stream.sample_rate, "48000");
      assert.equal(stream.channels, 2);
      const duration = Number(probeJson.format.duration);
      assert.ok(duration >= 0.9 && duration <= 1.3, `Unexpected MP3 duration: ${duration}`);

      // 4. Corrupt payload with RIFF/WAVE magic header -> clean 500 error & zero temp dir leak
      const beforeTmp = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("ainews-mp3-"));
      const corruptHeader = Buffer.alloc(64);
      corruptHeader.write("RIFF", 0, "ascii");
      corruptHeader.writeUInt32LE(56, 4);
      corruptHeader.write("WAVE", 8, "ascii");
      const corruptRes = await fetch(`http://127.0.0.1:${addr.port}/api/transcode/audio-mp3`, {
        method: "POST",
        headers: {
          Authorization: "Bearer mp3-test-secret",
          "Content-Type": "audio/wav",
        },
        body: new Uint8Array(corruptHeader),
      });
      assert.ok(corruptRes.status >= 400 && corruptRes.status < 600);
      const afterTmp = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("ainews-mp3-"));
      assert.equal(afterTmp.length, beforeTmp.length, "Temp directory must be cleaned up on FFmpeg failure");
    } finally {
      if (prevToken === undefined) delete process.env.STUDIO_ACCESS_TOKEN;
      else process.env.STUDIO_ACCESS_TOKEN = prevToken;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("Cycle 2 regressions: auth dot-segment guard, ECB default visibility, AntD v6 & modal title polish", () => {
    assert.equal(isSameOriginApiRequest("/api/tts/voices"), true);
    assert.equal(isSameOriginApiRequest("/api/foo/../../other"), false);
    assert.equal(isSameOriginApiRequest("//evil.com/api/tts/voices"), false);

    const sceneSrc = fs.readFileSync("src/components/EditPage/SceneConfigPanel.tsx", "utf8");
    assert.match(
      sceneSrc,
      /\(selectedType === "none" \|\|\s*selectedType === "d3-chart" \|\|\s*selectedType === "big-number"\)/
    );

    const authModalSrc = fs.readFileSync("src/components/Auth/StudioAuthModal.tsx", "utf8");
    assert.doesNotMatch(authModalSrc, /`STUDIO_ACCESS_TOKEN`\)/);

    const uiLabSrc = fs.readFileSync("src/components/UiLab/UiLabPage.tsx", "utf8");
    assert.doesNotMatch(uiLabSrc, /<Space[^>]*direction="vertical"/);

    const dockerfileSrc = fs.readFileSync("Dockerfile", "utf8");
    assert.match(dockerfileSrc, /bun\.lock/);
    assert.match(dockerfileSrc, /bun install --frozen-lockfile/);
  });

  it("installStudioAuthFetchInterceptor handles getter-only configurable and non-configurable window.fetch without throwing", () => {
    const mockFetch = (async () => new Response("ok")) as typeof globalThis.fetch;

    // 1. Getter-only configurable descriptor (e.g., instrumented preview iframe)
    const configurableHost: { fetch?: typeof globalThis.fetch } = {};
    Object.defineProperty(configurableHost, "fetch", {
      get: () => mockFetch,
      configurable: true,
      enumerable: true,
    });
    assert.equal(installStudioAuthFetchInterceptor(configurableHost), true);
    assert.notEqual(configurableHost.fetch, mockFetch);

    // 2. Getter-only non-configurable descriptor (must degrade gracefully, never throw)
    const lockedHost: { fetch?: typeof globalThis.fetch } = {};
    Object.defineProperty(lockedHost, "fetch", {
      get: () => mockFetch,
      configurable: false,
      enumerable: true,
    });
    assert.doesNotThrow(() => {
      assert.equal(installStudioAuthFetchInterceptor(lockedHost), false);
    });
    assert.equal(lockedHost.fetch, mockFetch);

    // 3. Prototype getter-only descriptor (window.fetch defined on Window.prototype)
    const proto = {};
    Object.defineProperty(proto, "fetch", {
      get: () => mockFetch,
      configurable: true,
      enumerable: true,
    });
    const protoHost = Object.create(proto) as { fetch?: typeof globalThis.fetch };
    assert.doesNotThrow(() => {
      assert.equal(installStudioAuthFetchInterceptor(protoHost), true);
    });
    assert.notEqual(protoHost.fetch, mockFetch);
  });
});
