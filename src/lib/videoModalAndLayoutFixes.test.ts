import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import {
  ALLOWLISTED_MEDIA_PROXY_HOSTS,
  buildAppliedVideoSegmentUpdate,
  buildMediaProxyUrl,
  clampPreviewTimestamp,
  clampVideoTrimBounds,
  resolveInitialVideoModalState,
} from "@/lib/videoModalUtils";
import type { Config, ProcessedManuscript, SegmentType } from "@/types";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { createSceneGeometryCache } from "@/scenes/registry";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import { createAppServer } from "../../server.ts";

const ROOT = process.cwd();

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|css|mjs|cjs)$/.test(entry.name)) {
      // Skip this test file itself when scanning for forbidden strings
      if (full.endsWith("videoModalAndLayoutFixes.test.ts")) continue;
      results.push(full);
    }
  }
  return results;
}

async function startTestServer() {
  const server = createAppServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

describe("Video trim modal, hardcoded sample removal, Accroche CSS containment & preview tail clamp", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((resolve) => s.close(() => resolve()));
      }
    }
  });

  it("contains zero occurrences of ForBiggerBlazes.mp4 or commondatastorage.googleapis.com across src/ and server/", () => {
    const files = [
      ...collectSourceFiles(path.join(ROOT, "src")),
      ...collectSourceFiles(path.join(ROOT, "server")),
    ];
    assert.ok(files.length > 0, "Expected source files to scan");

    const offending: string[] = [];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      if (
        content.includes("ForBiggerBlazes.mp4") ||
        content.includes("commondatastorage.googleapis.com")
      ) {
        offending.push(path.relative(ROOT, filePath));
      }
    }
    assert.deepEqual(
      offending,
      [],
      `Dummy video fallback references must be completely removed, found in: ${offending.join(", ")}`
    );
  });

  it("pre-fills EditVideo modal strictly from real segment media and returns empty URL + null duration when none exists (no 15.0s fallback)", () => {
    const emptySeg: SegmentType = {
      id: 1,
      text: "Analyse géopolitique de la mer Rouge.",
      duration: 6,
      mainMedia: {
        type: "image",
        url: "https://images.unsplash.com/photo-1500000000000",
        source: "Unsplash",
        license: "Unsplash License",
      },
    };

    const emptyInit = resolveInitialVideoModalState({
      video: undefined,
      segment: emptySeg,
    });
    assert.equal(emptyInit.url, "");
    assert.equal(emptyInit.durationSec, null);
    assert.equal(emptyInit.endAt, undefined);
    assert.equal(emptyInit.startFrom, 0);

    const realVideoSeg: SegmentType = {
      id: 2,
      text: "Vue satellite de l'Atlantique Nord.",
      duration: 8,
      mainMedia: {
        type: "video",
        url: "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~orig.mp4",
        posterUrl: "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~thumb.jpg",
        startFrom: 2.5,
        endAt: 9.5,
        durationSec: 22.4,
        source: "NASA",
        license: "Public domain",
        byline: "NASA / GSFC",
        licenseValidated: true,
      },
      subBeatAssets: [
        {
          provider: "nasa",
          mediaId: "nhq-1",
          url: "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~orig.mp4",
          posterUrl: "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~thumb.jpg",
          mediaType: "video",
          durationSec: 22.4,
          license: "Public domain",
          attribution: "NASA / GSFC",
        },
      ],
    };

    const populatedInit = resolveInitialVideoModalState({
      segment: realVideoSeg,
    });
    assert.equal(
      populatedInit.url,
      "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~orig.mp4"
    );
    assert.equal(populatedInit.durationSec, 22.4);
    assert.equal(populatedInit.startFrom, 2.5);
    assert.equal(populatedInit.endAt, 9.5);
    assert.equal(populatedInit.source, "NASA");
    assert.equal(populatedInit.license, "Public domain");
  });

  it("clamps video trim bounds cleanly to real [0, durationSec] with startSec < endSec and rejects unknown durations", () => {
    assert.equal(clampVideoTrimBounds({ startSec: 0, endSec: 5, durationSec: null }), null);
    assert.equal(clampVideoTrimBounds({ startSec: 0, endSec: 5, durationSec: 0 }), null);
    assert.equal(clampVideoTrimBounds({ startSec: 0, endSec: 5, durationSec: Number.NaN }), null);

    const shortClip = clampVideoTrimBounds({
      startSec: 9,
      endSec: 25,
      durationSec: 6.4,
    });
    assert.ok(shortClip);
    assert.equal(shortClip.durationSec, 6.4);
    assert.ok(shortClip.startSec >= 0 && shortClip.startSec < shortClip.endSec);
    assert.ok(shortClip.endSec <= 6.4);

    const normalClip = clampVideoTrimBounds({
      startSec: -2,
      endSec: 120,
      durationSec: 18.5,
    });
    assert.deepEqual(normalClip, {
      startSec: 0,
      endSec: 18.5,
      durationSec: 18.5,
    });
  });

  it("updates segment mainMedia, subBeatAssets, clears blocking internal scene, and activates Carte de Droits on video apply", () => {
    const baseSegment: SegmentType = {
      id: 42,
      text: "La banquise arctique atteint un niveau historique.",
      duration: 6,
      graphicMode: "map",
      scene: {
        type: "offline-map",
        locationLabel: "Arctique",
        provenance: "ORIGINAL_GRAPHIC",
      },
      subBeatAssets: [],
    };

    const openCommonsResult = buildAppliedVideoSegmentUpdate({
      segment: baseSegment,
      videoPayload: {
        type: "video",
        url: "https://images-assets.nasa.gov/video/NHQ_2024_001/NHQ_2024_001~orig.mp4",
        startFrom: 1,
        endAt: 7,
        durationSec: 14.2,
        provider: "nasa",
        source: "NASA",
        license: "Public domain",
        byline: "NASA / GSFC",
      },
    });

    assert.equal(openCommonsResult.missingSourceOrLicense, false);
    assert.equal(openCommonsResult.rightsStatus, "licensed");
    assert.equal(openCommonsResult.segment.scene, undefined);
    assert.equal(openCommonsResult.segment.mainMedia?.type, "video");
    assert.equal(openCommonsResult.segment.mainMedia?.startFrom, 1);
    assert.equal(openCommonsResult.segment.mainMedia?.endAt, 7);
    assert.equal(openCommonsResult.segment.subBeatAssets?.length, 1);
    assert.equal(openCommonsResult.segment.subBeatAssets?.[0].mediaType, "video");

    const stockPendingResult = buildAppliedVideoSegmentUpdate({
      segment: baseSegment,
      videoPayload: {
        type: "video",
        url: "https://videos.pexels.com/video-files/855564/855564-hd_1280_720_24fps.mp4",
        startFrom: 0,
        endAt: 6,
        durationSec: 12,
        provider: "pexels",
        source: "Pexels",
        license: "Pexels License",
      },
    });
    assert.equal(stockPendingResult.missingSourceOrLicense, false);
    assert.equal(stockPendingResult.rightsStatus, "pendingValidation");
    assert.notEqual(stockPendingResult.rightsStatus, "unused");
    assert.equal(stockPendingResult.segment.scene, undefined);

    const missingRightsResult = buildAppliedVideoSegmentUpdate({
      segment: baseSegment,
      videoPayload: {
        type: "video",
        url: "https://videos.pexels.com/video-files/999/999.mp4",
        startFrom: 0,
        endAt: 5,
        durationSec: 10,
      },
    });

    assert.equal(missingRightsResult.missingSourceOrLicense, true);
    assert.equal(missingRightsResult.rightsStatus, "unlicensed");
    assert.equal(missingRightsResult.segment.licenseValidated, false);
    assert.equal(missingRightsResult.segment.scene, undefined);
  });

  it("clamps preview timestamp safely away from dead tail frame and validates media proxy allowlist", () => {
    assert.equal(clampPreviewTimestamp(12, 12), 11.95);
    assert.equal(clampPreviewTimestamp(15, 12), 11.95);
    assert.equal(clampPreviewTimestamp(-2, 12), 0);
    assert.equal(clampPreviewTimestamp(4.2, 12), 4.2);
    assert.equal(clampPreviewTimestamp(3, 0), 0);

    assert.equal(
      buildMediaProxyUrl("https://videos.pexels.com/video-files/855564/855564.mp4"),
      "/api/media/proxy?url=https%3A%2F%2Fvideos.pexels.com%2Fvideo-files%2F855564%2F855564.mp4"
    );
    assert.equal(buildMediaProxyUrl("http://videos.pexels.com/foo.mp4"), null);
    assert.equal(buildMediaProxyUrl("http://127.0.0.1:3000/foo.mp4"), null);
    assert.equal(buildMediaProxyUrl("https://evil.example.com/foo.mp4"), null);
    assert.ok(ALLOWLISTED_MEDIA_PROXY_HOSTS.has("upload.wikimedia.org"));
  });

  it("preserves CSS horizontal overflow containment guards on Variantes d'accroche A/B and editor grid", () => {
    const css = fs.readFileSync(path.join(ROOT, "src/index.css"), "utf8");
    const editorialWorkspace = fs.readFileSync(
      path.join(ROOT, "src/components/EditPage/EditorialWorkspace.tsx"),
      "utf8"
    );
    const editPage = fs.readFileSync(
      path.join(ROOT, "src/components/EditPage/EditPage.tsx"),
      "utf8"
    );
    const editConfig = fs.readFileSync(
      path.join(ROOT, "src/components/EditPage/EditConfig.tsx"),
      "utf8"
    );

    assert.match(css, /\.hook-variant-card/);
    assert.match(css, /\.hook-variant-btn/);
    assert.match(css, /overflow-wrap:\s*anywhere/);
    assert.match(editorialWorkspace, /hook-variant-card/);
    assert.match(editorialWorkspace, /hook-variant-btn/);
    assert.match(editPage, /lg:col-span-7[^\n]*min-w-0/);
    assert.match(editConfig, /min-w-0 max-w-full overflow-hidden/);
  });

  it("renders a valid documentary frame at clamped end timestamp and never crashes on unready external video", () => {
    const drawOps: string[] = [];
    const mockCtx = new Proxy(
      {
        canvas: { width: 1080, height: 1920 },
        fillStyle: "#000000",
        strokeStyle: "#000000",
        font: "24px sans-serif",
        lineWidth: 1,
        globalAlpha: 1,
        shadowColor: "transparent",
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        textAlign: "left",
        textBaseline: "alphabetic",
        save() {},
        restore() {},
        scale() {},
        translate() {},
        rotate() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {
          drawOps.push("fill");
        },
        stroke() {
          drawOps.push("stroke");
        },
        fillRect() {
          drawOps.push("fillRect");
        },
        strokeRect() {},
        clearRect() {},
        fillText() {
          drawOps.push("fillText");
        },
        strokeText() {},
        measureText(text: string) {
          return { width: text.length * 12 };
        },
        drawImage() {
          drawOps.push("drawImage");
        },
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
      },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
          return () => {};
        },
      }
    ) as unknown as CanvasRenderingContext2D;

    const manuscript: ProcessedManuscript = {
      meta: {
        title: "Test Preview Frame",
        category: "Monde",
        author: "Rédaction",
        pubdate: new Date().toISOString(),
        articleUrl: "https://example.com/article",
        summary: "Résumé de test.",
        editorialLayoutMode: "classic-bottom",
      },
      segments: [
        {
          id: 1,
          text: "Point de situation sur le corridor maritime.",
          duration: 12,
          cameraMovement: "zoom-in",
          mainMedia: {
            type: "video",
            url: "https://videos.pexels.com/video-files/855564/855564.mp4",
            source: "Pexels",
            license: "Pexels License",
            licenseValidated: true,
          },
        },
      ],
    };

    const config: Config = {
      theme: {
        text: { text: "#FFFFFF", background: "#0F172A" },
        progress: {
          active: { background: "#ED1C24", text: "#FFFFFF" },
          inactive: { background: "rgba(0,0,0,0.5)", text: "#CBD5E1" },
        },
      },
      transition: "cut",
      defaultAudio: true,
      defaultVoice: "fr-FR-RemyMultilingualNeural",
      defaultDuration: "standard",
      openaiApiKey: "",
      groqApiKey: "",
      pexelsApiKey: "",
      people: {
        default: {
          name: "Rédaction",
          voice: "fr-FR-RemyMultilingualNeural",
          image: "",
        },
      },
    };

    const { timelineSpec, rawTimeline } = buildTimelineSpecFromManuscripts([manuscript], {});
    const safeT = clampPreviewTimestamp(rawTimeline.totalDuration, rawTimeline.totalDuration);
    assert.ok(safeT < rawTimeline.totalDuration);

    renderFrameAtTime(mockCtx, {
      timeSec: safeT,
      manuscripts: rawTimeline.manuscripts,
      timelineSpec,
      width: 1080,
      height: 1920,
      fps: 30,
      playerConfig: config.player,
      showLogo: false,
      loadedImages: new Map(),
      loadedVideos: new Map(),
      sceneCache: createSceneGeometryCache(),
    });

    assert.ok(drawOps.includes("fillText"), "Expected visible caption/chrome text drawn at clamped tail time");
  });

  it("enforces HTTPS + allowlist SSRF validation on GET /api/media/proxy", async () => {
    const { server, baseUrl } = await startTestServer();
    servers.push(server);

    const httpTarget = await fetch(
      `${baseUrl}/api/media/proxy?url=${encodeURIComponent("http://videos.pexels.com/foo.mp4")}`
    );
    assert.equal(httpTarget.status, 403);

    const localhostTarget = await fetch(
      `${baseUrl}/api/media/proxy?url=${encodeURIComponent("https://127.0.0.1:8443/secret.mp4")}`
    );
    assert.equal(localhostTarget.status, 403);

    const unallowlistedTarget = await fetch(
      `${baseUrl}/api/media/proxy?url=${encodeURIComponent("https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4")}`
    );
    assert.equal(unallowlistedTarget.status, 403);

    const missingParam = await fetch(`${baseUrl}/api/media/proxy`);
    assert.equal(missingParam.status, 400);
  });
});
