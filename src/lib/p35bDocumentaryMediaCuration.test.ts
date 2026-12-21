import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
} from "@/lib/indexedDbStorage";
import {
  evaluateMediaCandidateEvidence,
  inferDocumentaryMediaRole,
  rankMediaCandidatesWithEvidence,
} from "@/lib/mediaIntelligence";
import { generateManuscriptFromInput } from "@/lib/articleGenerator";
import { renderVisualSceneFrame, createSceneGeometryCache, buildSceneRenderContext } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import type { Config, NewsSceneSpec, ProcessedManuscript, SegmentType } from "@/types";
import { createAppServer } from "../../server.ts";
import {
  OPENVERSE_COOLDOWN_MS,
  OPENVERSE_TIMEOUT_MS,
  isOpenverseCooldownActive,
  resetMediaProviderCachesForTesting,
  resetOpenverseCooldownForTesting,
  searchOpenverseServer,
} from "../../server/handlers/mediaHandler.ts";

const originalFetch = globalThis.fetch;

function makeDefaultConfig(): Config {
  return {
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
    defaultMotionPreset: "Actu",
    defaultStylePreset: "e24-modern",
  } as unknown as Config;
}

interface RecordedDrawCall {
  op: string;
  args?: unknown[];
}

function createRecordingCanvasContext() {
  const log: RecordedDrawCall[] = [];
  const state = {
    fillStyles: [] as string[],
    strokeStyles: [] as string[],
    lineWidths: [] as number[],
    texts: [] as string[],
    drawImageCount: 0,
    arcCount: 0,
    clipCount: 0,
    lineToCount: 0,
  };

  let currentFill: unknown = "#000000";
  let currentStroke: unknown = "#000000";
  let currentLineWidth = 1;

  const ctx = {
    canvas: { width: 1080, height: 1920 },
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(val: unknown) {
      currentFill = val;
      if (typeof val === "string") state.fillStyles.push(val);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(val: unknown) {
      currentStroke = val;
      if (typeof val === "string") state.strokeStyles.push(val);
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(val: number) {
      currentLineWidth = val;
      state.lineWidths.push(val);
    },
    font: "700 24px sans-serif",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    save() {
      log.push({ op: "save" });
    },
    restore() {
      log.push({ op: "restore" });
    },
    translate(x: number, y: number) {
      log.push({ op: "translate", args: [Math.round(x), Math.round(y)] });
    },
    scale(x: number, y: number) {
      log.push({ op: "scale", args: [Number(x.toFixed(3)), Number(y.toFixed(3))] });
    },
    rotate(a: number) {
      log.push({ op: "rotate", args: [Number(a.toFixed(4))] });
    },
    beginPath() {
      log.push({ op: "beginPath" });
    },
    closePath() {
      log.push({ op: "closePath" });
    },
    rect(x: number, y: number, w: number, h: number) {
      log.push({ op: "rect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    roundRect(x: number, y: number, w: number, h: number, r?: number) {
      log.push({ op: "roundRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h), r ?? 0] });
    },
    arc(x: number, y: number, r: number) {
      state.arcCount += 1;
      log.push({ op: "arc", args: [Math.round(x), Math.round(y), Math.round(r)] });
    },
    moveTo(x: number, y: number) {
      log.push({ op: "moveTo", args: [Math.round(x), Math.round(y)] });
    },
    lineTo(x: number, y: number) {
      state.lineToCount += 1;
      log.push({ op: "lineTo", args: [Math.round(x), Math.round(y)] });
    },
    bezierCurveTo() {
      log.push({ op: "bezierCurveTo" });
    },
    quadraticCurveTo() {
      log.push({ op: "quadraticCurveTo" });
    },
    clip() {
      state.clipCount += 1;
      log.push({ op: "clip" });
    },
    fill() {
      log.push({ op: "fill", args: [typeof currentFill === "string" ? currentFill : "grad"] });
    },
    stroke() {
      log.push({
        op: "stroke",
        args: [typeof currentStroke === "string" ? currentStroke : "grad", currentLineWidth],
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "fillRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "strokeRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    clearRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "clearRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    setLineDash() {},
    drawImage(_img: unknown, x: number, y: number, w?: number, h?: number) {
      state.drawImageCount += 1;
      log.push({
        op: "drawImage",
        args: [Math.round(x), Math.round(y), w ? Math.round(w) : 0, h ? Math.round(h) : 0],
      });
    },
    fillText(text: string, x: number, y: number) {
      state.texts.push(text);
      log.push({ op: "fillText", args: [text, Math.round(x), Math.round(y)] });
    },
    strokeText(text: string, x: number, y: number) {
      state.texts.push(text);
      log.push({ op: "strokeText", args: [text, Math.round(x), Math.round(y)] });
    },
    measureText(text: string) {
      const match = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const px = match ? Number(match[1]) : 20;
      return { width: text.length * px * 0.56 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, log, state };
}

class MockPath2D {
  constructor(_path?: string) {}
}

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

afterEach(() => {
  globalThis.fetch = originalFetch;
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetMediaProviderCachesForTesting();
  resetOpenverseCooldownForTesting();
});

describe("P3.5b Documentary Image Curation, Split-Frame & Leader Portrait Overlays, and Openverse Fast-Fail", () => {
  it("1. Enforces Openverse 8s timeout, SSRF redirect protection, and 60s cooldown returning degraded HTTP 200 across parallel queries with a single concise warning", async () => {
    assert.equal(OPENVERSE_TIMEOUT_MS, 8_000);
    assert.equal(OPENVERSE_COOLDOWN_MS, 60_000);

    const publicLookup = (async () => [
      { address: "93.184.216.34", family: 4 },
    ]) as unknown as NonNullable<Parameters<typeof searchOpenverseServer>[2]>["lookupImpl"];

    // 1a. SSRF redirect to disallowed/private host is rejected with 403
    const ssrfRes = await searchOpenverseServer("Paris budget", 5, {
      lookupImpl: publicLookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://127.0.0.1/secret" },
        })) as typeof fetch,
    });
    assert.equal(ssrfRes.ok, false);
    assert.equal(ssrfRes.status, 403);
    assert.equal(isOpenverseCooldownActive(), false);

    // 1b. TimeoutError triggers 60s cooldown, logs only ONE concise warning without stack trace,
    //     and short-circuits subsequent parallel segment calls immediately
    const originalWarn = console.warn;
    const warnLines: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnLines.push(args.map((a) => String(a)).join(" "));
    };

    try {
      let fetchCalls = 0;
      const timeoutFetch = (async () => {
        fetchCalls += 1;
        const err = new Error("The operation timed out");
        err.name = "TimeoutError";
        throw err;
      }) as typeof fetch;

      const firstTimeout = await searchOpenverseServer("Sommet Paris", 5, {
        lookupImpl: publicLookup,
        fetchImpl: timeoutFetch,
      });
      assert.equal(firstTimeout.ok, false);
      assert.equal(firstTimeout.degraded, true);
      assert.deepEqual(firstTimeout.results, []);
      assert.equal(isOpenverseCooldownActive(), true);
      assert.equal(fetchCalls, 1);

      // Parallel segment queries during cooldown must immediately return degraded without calling fetch again
      const parallel = await Promise.all([
        searchOpenverseServer("Segment un", 5, { lookupImpl: publicLookup, fetchImpl: timeoutFetch }),
        searchOpenverseServer("Segment deux", 5, { lookupImpl: publicLookup, fetchImpl: timeoutFetch }),
        searchOpenverseServer("Segment trois", 5, { lookupImpl: publicLookup, fetchImpl: timeoutFetch }),
      ]);
      assert.equal(fetchCalls, 1, "Cooldown must short-circuit parallel Openverse calls");
      for (const res of parallel) {
        assert.equal(res.degraded, true);
        assert.deepEqual(res.results, []);
      }

      assert.equal(warnLines.length, 1, "Must log exactly ONE concise warning across parallel cooldown");
      assert.match(warnLines[0], /Openverse.*60\s*s|refroidissement|Fast-fail/i);
      assert.doesNotMatch(warnLines[0], /\n\s*at\s+/);

      // 1c. HTTP 429 & HTTP 503 also activate cooldown
      resetMediaProviderCachesForTesting();
      const res429 = await searchOpenverseServer("Taxe carbone", 5, {
        lookupImpl: publicLookup,
        fetchImpl: (async () => new Response("Too Many Requests", { status: 429 })) as typeof fetch,
      });
      assert.equal(res429.degraded, true);
      assert.equal(isOpenverseCooldownActive(), true);

      resetMediaProviderCachesForTesting();
      const res503 = await searchOpenverseServer("Crise energie", 5, {
        lookupImpl: publicLookup,
        fetchImpl: (async () => new Response("Unavailable", { status: 503 })) as typeof fetch,
      });
      assert.equal(res503.degraded, true);
      assert.equal(isOpenverseCooldownActive(), true);
    } finally {
      console.warn = originalWarn;
    }

    // 1d. HTTP route /api/media/openverse returns HTTP 200 { degraded: true, results: [] } during cooldown
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p35b-openverse-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const httpRes = await originalFetch(`${baseUrl}/api/media/openverse?query=Ukraine`);
      assert.equal(httpRes.status, 200);
      const body = (await httpRes.json()) as {
        success?: boolean;
        degraded?: boolean;
        results?: unknown[];
        items?: unknown[];
      };
      assert.equal(body.success, true);
      assert.equal(body.degraded, true);
      assert.deepEqual(body.results, []);
      assert.deepEqual(body.items, []);
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. Prioritizes Wikimedia documentary photos, rejects generic abstract/office/handshake/<640px/zero-overlap stock, and leaves mainMedia unset without dummy SVG", async () => {
    const context = {
      articleTitle: "Sommet diplomatique sur l'énergie à Bruxelles avec Emmanuel Macron",
      segmentText: "Emmanuel Macron rencontre les dirigeants européens à Bruxelles pour signer l'accord énergétique.",
      facts: [
        {
          id: "f-1",
          fact: "Emmanuel Macron participe au sommet européen à Bruxelles sur l'accord énergétique.",
          who: "Emmanuel Macron",
          where: "Bruxelles",
        },
      ],
    };

    const wikimediaLeader = {
      id: "wm-macron",
      provider: "wikimedia",
      url: "https://upload.wikimedia.org/wikipedia/commons/macron-bruxelles.jpg",
      source: "Wikimedia Commons",
      title: "Portrait officiel d'Emmanuel Macron au sommet de Bruxelles",
      description: "Le président Emmanuel Macron à Bruxelles.",
      license: "CC BY 4.0",
      width: 900,
      height: 1200,
      locationHint: "Bruxelles, Belgique",
      editorialUseAllowed: true,
    };

    const genericHandshake = {
      id: "pix-handshake",
      provider: "pixabay",
      url: "https://cdn.pixabay.com/photo/business-handshake.jpg",
      source: "Pixabay",
      title: "Business handshake corporate office meeting",
      description: "Two people shaking hands in an office meeting",
      license: "Pixabay License",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };

    const genericStockZeroOverlap = {
      id: "uns-random",
      provider: "unsplash",
      url: "https://images.unsplash.com/coffee-desk",
      source: "Unsplash",
      title: "Morning coffee workspace desk",
      description: "Minimalist wooden table with cup",
      license: "Unsplash License",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };

    const smallPhoto = {
      id: "wm-small",
      provider: "wikimedia",
      url: "https://upload.wikimedia.org/wikipedia/commons/tiny-bruxelles.jpg",
      source: "Wikimedia Commons",
      title: "Emmanuel Macron Bruxelles sommet",
      license: "CC BY 4.0",
      width: 520,
      height: 780,
      editorialUseAllowed: true,
    };

    const alignedStock = {
      id: "uns-bruxelles",
      provider: "unsplash",
      url: "https://images.unsplash.com/bruxelles-eu-building",
      source: "Unsplash",
      title: "Bâtiment européen à Bruxelles lors du sommet",
      description: "Accord énergétique au quartier européen de Bruxelles.",
      license: "Unsplash License",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };

    assert.equal(evaluateMediaCandidateEvidence(genericHandshake, context).accepted, false);
    assert.equal(evaluateMediaCandidateEvidence(genericStockZeroOverlap, context).accepted, false);
    assert.equal(evaluateMediaCandidateEvidence(smallPhoto, context).accepted, false);

    const ranked = rankMediaCandidatesWithEvidence(
      [alignedStock, genericHandshake, genericStockZeroOverlap, smallPhoto, wikimediaLeader],
      context
    );
    assert.ok(ranked.length >= 1);
    assert.equal(ranked[0].item.id, "wm-macron");
    assert.equal(
      inferDocumentaryMediaRole(wikimediaLeader, context.facts, context.segmentText),
      "leader-portrait"
    );

    // When only rejected generic stock is returned by unified media search, generated script leaves mainMedia unset (never data:image/svg+xml)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      if (urlStr.includes("/api/media/search")) {
        return new Response(
          JSON.stringify({
            success: true,
            items: [genericHandshake, genericStockZeroOverlap, smallPhoto],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (urlStr.includes("/api/media/openverse")) {
        return new Response(
          JSON.stringify({ success: true, degraded: true, items: [], results: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error("Offline test");
    }) as typeof fetch;

    const generated = await generateManuscriptFromInput(
      "manual",
      {
        title: "Tension énergétique et coupure d'électricité en Ukraine",
        body:
          "Les frappes de missiles à Kyiv endommagent le réseau électrique ukrainien en décembre 2026 selon les autorités locales. Plus de quatre cent mille foyers subissent des coupures prolongées alors que la température baisse fortement.",
      },
      makeDefaultConfig(),
      { storyFormatMode: "DAILY_NEWS" }
    );

    assert.ok(generated.manuscript.segments.length >= 2);
    for (const seg of generated.manuscript.segments) {
      assert.equal(seg.mainMedia, undefined, "Rejected generic stock must leave mainMedia unset");
      if (seg.mainMedia && "url" in seg.mainMedia) {
        assert.ok(!seg.mainMedia.url.startsWith("data:image/svg+xml"));
      }
    }
    const hasGroundedScene = generated.manuscript.segments.some((s) => Boolean(s.scene));
    assert.equal(hasGroundedScene, true, "Segments without accepted photos must carry grounded graphic scenes");
  });

  it("3. Renders white-bordered documentary frame, 2-panel split, circular leader portrait with connector line, attribution pill, AI disclosure, and deterministic preview/export parity", () => {
    const originalPath2D = globalThis.Path2D;
    globalThis.Path2D = MockPath2D as unknown as typeof Path2D;

    try {
      const mockPrimary = { naturalWidth: 1600, naturalHeight: 1000 } as unknown as HTMLImageElement;
      const mockSecondary = { naturalWidth: 1400, naturalHeight: 1000 } as unknown as HTMLImageElement;

      // 3a. Circular leader portrait badge on OfflineMapScene with thin white leader line + attribution
      const portraitRec = createRecordingCanvasContext();
      const mapPortraitScene: NewsSceneSpec = {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        sourceLabel: "France 24",
        location: { lat: 48.8566, lon: 2.3522, zoomStart: 6 },
        placeName: "Paris",
        countryCode: "FR",
        regionFocus: "france",
        mediaUrl: "https://upload.wikimedia.org/commons/leader-portrait.jpg",
        mediaRole: "leader-portrait",
        mediaAttribution: "France 24",
      };
      const portraitSeg: SegmentType = {
        id: "seg-portrait",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Le chef de l'État s'exprime depuis Paris.",
        start: 0,
        end: 4,
        scene: mapPortraitScene,
      };
      renderVisualSceneFrame(
        portraitRec.ctx,
        mapPortraitScene,
        buildSceneRenderContext({
          segmentId: "seg-portrait",
          segment: portraitSeg,
          width: 1080,
          height: 1920,
          currentTime: 1.5,
          segmentStart: 0,
          segmentEnd: 4,
          cleanCaption: portraitSeg.text,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          backgroundImage: mockPrimary,
        })
      );
      assert.ok(portraitRec.state.drawImageCount >= 1);
      assert.ok(portraitRec.state.lineWidths.includes(3), "Circular portrait must draw 3px white border");
      assert.ok(portraitRec.state.strokeStyles.includes("#FFFFFF"));
      assert.ok(portraitRec.state.texts.includes("France 24"));
      assert.ok(
        portraitRec.log.some(
          (entry) =>
            entry.op === "stroke" &&
            Array.isArray(entry.args) &&
            entry.args[0] === "#FFFFFF" &&
            entry.args[1] === 2
        ),
        "Map pin connector must draw thin 2px white leader line"
      );

      // 3b. 2-panel side-by-side split photo + mandatory AI disclosure badge on LayeredIllustrationScene
      const splitRec = createRecordingCanvasContext();
      const splitAiScene: NewsSceneSpec = {
        type: "layered-illustration",
        provenance: "VERIFIED_PRESS",
        sourceLabel: "Wikimedia Commons",
        title: "Comparatif des deux sites",
        mediaUrl: "https://upload.wikimedia.org/commons/site-a.jpg",
        secondaryMediaUrl: "https://upload.wikimedia.org/commons/site-b.jpg",
        mediaRole: "split-comparison",
        mediaAttribution: "Wikimedia Commons",
        mediaLicense: "CC BY 4.0",
        isAiGenerated: true,
        aiProvenance: "Illustration IA",
        layers: [{ id: "sky-1", shape: "sky", xNorm: 0.5, yNorm: 0.25, scale: 1 }],
      };
      const splitSeg: SegmentType = {
        id: "seg-split",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Comparaison visuelle des deux infrastructures.",
        start: 4,
        end: 8,
        scene: splitAiScene,
      };
      renderVisualSceneFrame(
        splitRec.ctx,
        splitAiScene,
        buildSceneRenderContext({
          segmentId: "seg-split",
          segment: splitSeg,
          width: 1080,
          height: 1920,
          currentTime: 5.5,
          segmentStart: 4,
          segmentEnd: 8,
          cleanCaption: splitSeg.text,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          backgroundImage: mockPrimary,
          secondaryBackgroundImage: mockSecondary,
        })
      );
      assert.ok(splitRec.state.drawImageCount >= 2, "2-panel split must draw both primary and secondary images");
      assert.ok(splitRec.state.lineWidths.includes(3));
      assert.ok(splitRec.state.texts.some((t) => /Wikimedia Commons/i.test(t)));
      assert.ok(splitRec.state.texts.some((t) => /Illustration IA/i.test(t)));
      assert.ok(splitRec.state.texts.some((t) => /Reconstitution visuelle/i.test(t)));

      // 3c. Deterministic preview vs export renderFrameAtTime parity
      const manuscript: ProcessedManuscript = {
        meta: { title: "Dossier Paris" },
        segments: [portraitSeg, splitSeg],
        media: [],
      };
      const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
      const loadedImages = new Map<string, HTMLImageElement | null>([
        ["https://upload.wikimedia.org/commons/leader-portrait.jpg", mockPrimary],
        ["https://upload.wikimedia.org/commons/site-a.jpg", mockPrimary],
        ["https://upload.wikimedia.org/commons/site-b.jpg", mockSecondary],
      ]);

      const previewRec = createRecordingCanvasContext();
      const exportRec = createRecordingCanvasContext();
      const resA = renderFrameAtTime(previewRec.ctx, {
        timeSec: 5.5,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      });
      const resB = renderFrameAtTime(exportRec.ctx, {
        timeSec: 5.5,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      });
      assert.ok(resA && resB);
      assert.deepEqual(previewRec.log, exportRec.log);
      assert.match(resA.attributionText, /Wikimedia Commons/i);
    } finally {
      globalThis.Path2D = originalPath2D;
    }
  });
});
