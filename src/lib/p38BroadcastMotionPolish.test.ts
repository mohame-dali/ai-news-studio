import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { getSafeZoneRect } from "@/config/motionConfig";
import { assembleDailyEdition } from "@/lib/editionBuilder";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import {
  buildTimelineSpecFromManuscripts,
  getSocialSafeZoneGrid,
  sanitizeSceneForCaptionParity,
} from "@/scenes/renderSpec";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { computeFlagTerrainDissolveAlpha } from "@/scenes/templates/OfflineMapScene";
import { computeHighlighterSweepProgress } from "@/scenes/templates/pressClippingCard";
import { computeLeaderLineProgress } from "@/scenes/templates/framedMediaOverlay";
import type { NewsSceneSpec, ProcessedManuscript, RankedNewsItem, SegmentType } from "@/types";

interface RecordedOperation {
  op: string;
  args: unknown[];
  fillStyle?: unknown;
  strokeStyle?: unknown;
  globalAlpha?: number;
  lineWidth?: number;
}

interface RecordingCanvasBundle {
  ctx: CanvasRenderingContext2D;
  ops: RecordedOperation[];
  texts: Array<{ text: string; x: number; y: number; fillStyle: unknown; alpha: number }>;
  rects: Array<{ x: number; y: number; w: number; h: number; fillStyle: unknown; alpha: number }>;
  arcs: Array<{ x: number; y: number; r: number; strokeStyle: unknown; alpha: number }>;
  lines: Array<{ x1: number; y1: number; x2: number; y2: number; strokeStyle: unknown; lineWidth: number; alpha: number }>;
  images: Array<{ x: number; y: number; w: number; h: number }>;
  scaleCalls: Array<[number, number]>;
}

function makeRecordingCanvas(width = 1080, height = 1920): RecordingCanvasBundle {
  const ops: RecordedOperation[] = [];
  const texts: Array<{ text: string; x: number; y: number; fillStyle: unknown; alpha: number }> = [];
  const rects: Array<{ x: number; y: number; w: number; h: number; fillStyle: unknown; alpha: number }> = [];
  const arcs: Array<{ x: number; y: number; r: number; strokeStyle: unknown; alpha: number }> = [];
  const lines: Array<{ x1: number; y1: number; x2: number; y2: number; strokeStyle: unknown; lineWidth: number; alpha: number }> = [];
  const images: Array<{ x: number; y: number; w: number; h: number }> = [];
  const scaleCalls: Array<[number, number]> = [];

  type CanvasState = {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    globalAlpha: number;
    font: string;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  };

  const stack: CanvasState[] = [];
  let state: CanvasState = {
    fillStyle: "#ffffff",
    strokeStyle: "#ffffff",
    lineWidth: 1,
    globalAlpha: 1,
    font: "700 32px sans-serif",
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
  };

  let curMove: [number, number] | null = null;
  let pendingArc: { x: number; y: number; r: number } | null = null;
  let pendingRect: { x: number; y: number; w: number; h: number } | null = null;
  let pendingLine: { x1: number; y1: number; x2: number; y2: number } | null = null;

  const transformX = (x: number) => state.tx + x * state.sx;
  const transformY = (y: number) => state.ty + y * state.sy;

  const ctx = {
    canvas: {
      width,
      height,
      getContext: () => ctx,
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    get font() {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    lineJoin: "round",
    lineCap: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    filter: "none",
    save: () => {
      stack.push({ ...state });
    },
    restore: () => {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    translate: (x: number, y: number) => {
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale: (sx: number, sy: number) => {
      scaleCalls.push([sx, sy]);
      state.sx *= sx;
      state.sy *= sy;
    },
    rotate: () => undefined,
    setLineDash: () => undefined,
    beginPath: () => {
      curMove = null;
      pendingArc = null;
      pendingRect = null;
      pendingLine = null;
    },
    closePath: () => undefined,
    moveTo: (x: number, y: number) => {
      curMove = [transformX(x), transformY(y)];
    },
    lineTo: (x: number, y: number) => {
      const nx = transformX(x);
      const ny = transformY(y);
      if (curMove) {
        pendingLine = { x1: curMove[0], y1: curMove[1], x2: nx, y2: ny };
      }
      curMove = [nx, ny];
    },
    quadraticCurveTo: () => undefined,
    bezierCurveTo: () => undefined,
    arc: (x: number, y: number, r: number) => {
      pendingArc = { x: transformX(x), y: transformY(y), r: r * Math.abs(state.sx) };
    },
    rect: (x: number, y: number, w: number, h: number) => {
      pendingRect = {
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
      };
    },
    roundRect: (x: number, y: number, w: number, h: number) => {
      pendingRect = {
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
      };
    },
    clip: () => undefined,
    fill: () => {
      const fs =
        typeof state.fillStyle === "object" && state.fillStyle !== null
          ? "<gradient>"
          : state.fillStyle;
      if (pendingRect) {
        rects.push({
          ...pendingRect,
          fillStyle: fs,
          alpha: state.globalAlpha,
        });
      }
      ops.push({
        op: "fill",
        args: [],
        fillStyle: fs,
        globalAlpha: state.globalAlpha,
      });
    },
    stroke: () => {
      const ss =
        typeof state.strokeStyle === "object" && state.strokeStyle !== null
          ? "<gradient>"
          : state.strokeStyle;
      if (pendingArc) {
        arcs.push({
          ...pendingArc,
          strokeStyle: ss,
          alpha: state.globalAlpha,
        });
      }
      if (pendingLine) {
        lines.push({
          ...pendingLine,
          strokeStyle: ss,
          lineWidth: state.lineWidth,
          alpha: state.globalAlpha,
        });
      }
      ops.push({
        op: "stroke",
        args: [],
        strokeStyle: ss,
        lineWidth: state.lineWidth,
        globalAlpha: state.globalAlpha,
      });
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      const fs =
        typeof state.fillStyle === "object" && state.fillStyle !== null
          ? "<gradient>"
          : state.fillStyle;
      const r = {
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
      };
      rects.push({ ...r, fillStyle: fs, alpha: state.globalAlpha });
      ops.push({
        op: "fillRect",
        args: [r.x, r.y, r.w, r.h],
        fillStyle: fs,
        globalAlpha: state.globalAlpha,
      });
    },
    strokeRect: () => undefined,
    clearRect: () => undefined,
    drawImage: (_img: unknown, ...rest: number[]) => {
      const [dx = 0, dy = 0, dw = 0, dh = 0] = rest;
      images.push({
        x: transformX(dx),
        y: transformY(dy),
        w: dw * state.sx,
        h: dh * state.sy,
      });
      ops.push({ op: "drawImage", args: rest });
    },
    createLinearGradient: () => ({ addColorStop: () => undefined, _kind: "linearGradient" }),
    createRadialGradient: () => ({ addColorStop: () => undefined, _kind: "radialGradient" }),
    measureText: (txt: string) => {
      const m = String(state.font || "").match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 28;
      return { width: String(txt || "").length * px * 0.56 } as TextMetrics;
    },
    fillText: (txt: string, x: number, y: number) => {
      const tx = transformX(x);
      const ty = transformY(y);
      const fs =
        typeof state.fillStyle === "object" && state.fillStyle !== null
          ? "<gradient>"
          : state.fillStyle;
      texts.push({
        text: String(txt),
        x: tx,
        y: ty,
        fillStyle: fs,
        alpha: state.globalAlpha,
      });
      ops.push({
        op: "fillText",
        args: [String(txt), tx, ty],
        fillStyle: fs,
        globalAlpha: state.globalAlpha,
      });
    },
    strokeText: () => undefined,
  } as unknown as CanvasRenderingContext2D;

  return { ctx, ops, texts, rects, arcs, lines, images, scaleCalls };
}

function makeFakeImage(w = 640, h = 400): HTMLImageElement {
  return {
    naturalWidth: w,
    naturalHeight: h,
    width: w,
    height: h,
    complete: true,
  } as unknown as HTMLImageElement;
}

async function withOfflineFetch<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("offline", { status: 503 })) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("P3.8 Broadcast Motion Polish (Flag Dissolve, Press Highlighter, Radar Beacons & 9:16 Safe Grid)", () => {
  it("1. Flag-to-Terrain dissolve, dual pulsing radar beacon rings & animated 2px white leader line are deterministic across preview/export", () => {
    // Pure progress dissolve curve: 0.88 on [0..0.35], smooth transition [0.35..0.75], 0.28 on [0.75..1]
    assert.equal(computeFlagTerrainDissolveAlpha(0), 0.88);
    assert.equal(computeFlagTerrainDissolveAlpha(0.35), 0.88);
    const midDissolve = computeFlagTerrainDissolveAlpha(0.55);
    assert.ok(midDissolve > 0.28 && midDissolve < 0.88, `Expected midpoint dissolve in (0.28, 0.88), got ${midDissolve}`);
    assert.ok(Math.abs(midDissolve - 0.58) < 1e-6);
    assert.equal(computeFlagTerrainDissolveAlpha(0.75), 0.28);
    assert.equal(computeFlagTerrainDissolveAlpha(1), 0.28);

    // Leader line draw curve: 0 -> 1 over [0.0..0.25]
    assert.equal(computeLeaderLineProgress(0), 0);
    assert.ok(Math.abs(computeLeaderLineProgress(0.125) - 0.5) < 1e-6);
    assert.equal(computeLeaderLineProgress(0.25), 1);
    assert.equal(computeLeaderLineProgress(0.9), 1);

    const mapSeg: SegmentType = {
      id: "seg-map-p38",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "À Kiev, les défenses aériennes protègent les infrastructures énergétiques.",
      category: "International",
      storyNumber: 1,
      start: 0,
      end: 4,
      scene: {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 50.45, lon: 30.52, zoomStart: 5.5 },
        placeName: "KIEV",
        countryCode: "UA",
        regionFocus: "europe",
        pressCard: {
          publisher: "Reuters",
          dateLabel: "18 mars 2026",
          headline: "Ukraine : protection renforcée des sous-stations",
          highlightWords: ["protection", "sous-stations"],
        },
      },
    };
    const manuscript: ProcessedManuscript = {
      meta: { title: "Kiev : réseau électrique", pubdate: "2026-03-18T10:00:00Z", category: "international" },
      segments: [mapSeg],
      media: [],
    };
    const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);

    // Render at early progress (0.12 -> t = 0.48s) vs late progress (0.85 -> t = 3.4s)
    const earlyPreview = makeRecordingCanvas(1080, 1920);
    const earlyExport = makeRecordingCanvas(1080, 1920);
    renderFrameAtTime(earlyPreview.ctx, {
      timeSec: 0.48,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
      stylePreset: "e24-modern",
    });
    renderFrameAtTime(earlyExport.ctx, {
      timeSec: 0.48,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
      stylePreset: "e24-modern",
    });

    // Strict P0-C preview vs export parity
    assert.deepEqual(earlyPreview.ops, earlyExport.ops);
    assert.deepEqual(earlyPreview.lines, earlyExport.lines);
    assert.deepEqual(earlyPreview.arcs, earlyExport.arcs);

    // Animated 2px #FFFFFF leader line present during entry
    const earlyLeaderLines = earlyPreview.lines.filter(
      (l) => String(l.strokeStyle).toUpperCase() === "#FFFFFF" && l.lineWidth === 2
    );
    assert.ok(earlyLeaderLines.length >= 1, "Expected 2px #FFFFFF leader line connecting pin to press card");

    // Dual pulsing radar beacon rings around pin
    const earlyRadarArcs = earlyPreview.arcs.filter((a) => a.r > 8 && a.r <= 80);
    assert.ok(earlyRadarArcs.length >= 2, `Expected >=2 radar rings, got ${earlyRadarArcs.length}`);

    // Late frame: leader line finishes full length and flag alpha settles at 0.28 while #FFFFFF country outline remains
    const latePreview = makeRecordingCanvas(1080, 1920);
    renderFrameAtTime(latePreview.ctx, {
      timeSec: 3.4,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
      stylePreset: "e24-modern",
    });
    const lateLeaderLines = latePreview.lines.filter(
      (l) => String(l.strokeStyle).toUpperCase() === "#FFFFFF" && l.lineWidth === 2
    );
    assert.ok(lateLeaderLines.length >= 1);
    const earlyLen = Math.hypot(
      earlyLeaderLines[0].x2 - earlyLeaderLines[0].x1,
      earlyLeaderLines[0].y2 - earlyLeaderLines[0].y1
    );
    const lateLen = Math.hypot(
      lateLeaderLines[0].x2 - lateLeaderLines[0].x1,
      lateLeaderLines[0].y2 - lateLeaderLines[0].y1
    );
    assert.ok(lateLen > earlyLen, `Expected leader line to grow from ${earlyLen} to ${lateLen}`);
    assert.ok(
      latePreview.ops.some((o) => o.op === "stroke" && String(o.strokeStyle).toUpperCase() === "#FFFFFF"),
      "Crisp #FFFFFF country outline must remain after dissolve"
    );
  });

  it("2. Press clipping card animates left-to-right #FACC15 highlighter sweep (0.55 alpha across 0.15->0.65) in OfflineMapScene & LayeredIllustrationScene", () => {
    assert.equal(computeHighlighterSweepProgress(0.1, 0, 2), 0);
    assert.ok(computeHighlighterSweepProgress(0.4, 0, 2) >= 0.99);
    const secondTokenMid = computeHighlighterSweepProgress(0.525, 1, 2);
    assert.ok(secondTokenMid > 0.4 && secondTokenMid < 0.6, `Expected 0.5, got ${secondTokenMid}`);
    assert.equal(computeHighlighterSweepProgress(0.65, 1, 2), 1);

    const safeZone = getSafeZoneRect(1080, 1920);
    const pressCard = {
      publisher: "Financial Times",
      dateLabel: "18 mars 2026",
      headline: "Tarifs douaniers : négociations européennes sous pression",
      highlightWords: ["Tarifs", "négociations"],
    };

    // OfflineMapScene with pressCard at t=0.10 (lead-in) vs t=0.45 (active sweep) vs t=0.80 (complete)
    const mapSpec: NewsSceneSpec = {
      type: "offline-map",
      provenance: "PUBLIC_DATA",
      location: { lat: 50.85, lon: 4.35, zoomStart: 5.5 },
      placeName: "BRUXELLES",
      countryCode: "BE",
      regionFocus: "europe",
      pressCard,
    };

    const seg: SegmentType = {
      id: "seg-press-p38",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "La Commission examine les mesures tarifaires.",
      start: 0,
      end: 4,
      scene: mapSpec,
    };

    const midMap = makeRecordingCanvas(1080, 1920);
    const fullMap = makeRecordingCanvas(1080, 1920);
    renderVisualSceneFrame(
      midMap.ctx,
      mapSpec,
      buildSceneRenderContext({
        segment: seg,
        width: 1080,
        height: 1920,
        currentTime: 1.4, // progress = 0.35 (token 0 sweeping)
        segmentStart: 0,
        segmentEnd: 4,
        cleanCaption: seg.text || "",
        safeZone,
        cache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      })
    );
    renderVisualSceneFrame(
      fullMap.ctx,
      mapSpec,
      buildSceneRenderContext({
        segment: seg,
        width: 1080,
        height: 1920,
        currentTime: 3.0, // progress = 0.75 (all tokens swept)
        segmentStart: 0,
        segmentEnd: 4,
        cleanCaption: seg.text || "",
        safeZone,
        cache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      })
    );

    const midHighlights = midMap.rects.filter((r) => String(r.fillStyle).toUpperCase() === "#FACC15");
    const fullHighlights = fullMap.rects.filter((r) => String(r.fillStyle).toUpperCase() === "#FACC15");
    assert.ok(midHighlights.length >= 2);
    assert.ok(fullHighlights.length >= 2);
    assert.ok(Math.abs(fullHighlights[0].alpha - 0.55) < 0.01, `Expected 0.55 alpha, got ${fullHighlights[0].alpha}`);
    // Second token grows from lead-in width at p=0.35 to full width at p=0.75
    assert.ok(fullHighlights[1].w > midHighlights[1].w, "Second highlight token must sweep left-to-right");

    // Dark ink contrast on press card
    assert.ok(
      fullMap.texts.some(
        (t) => t.text.includes("Tarifs") && String(t.fillStyle).toUpperCase() === "#0F172A"
      ),
      "Press card headline must use crisp #0F172A ink"
    );

    // LayeredIllustrationScene with pressCard also animates #FACC15 sweep deterministically
    const layeredSpec: NewsSceneSpec = {
      type: "layered-illustration",
      provenance: "VERIFIED_PRESS",
      sourceLabel: "Financial Times",
      layers: [
        { id: "l-1", shape: "badge", label: "Financial Times · 18 mars 2026", xNorm: 0.5, yNorm: 0.2 },
        { id: "l-2", shape: "prop", label: "Tarifs douaniers", xNorm: 0.5, yNorm: 0.55 },
      ],
      pressCard,
    };
    const layeredA = makeRecordingCanvas(1080, 1920);
    const layeredB = makeRecordingCanvas(1080, 1920);
    for (const target of [layeredA, layeredB]) {
      renderVisualSceneFrame(
        target.ctx,
        layeredSpec,
        buildSceneRenderContext({
          segment: { ...seg, scene: layeredSpec },
          width: 1080,
          height: 1920,
          currentTime: 2.6, // progress = 0.65
          segmentStart: 0,
          segmentEnd: 4,
          cleanCaption: seg.text || "",
          safeZone,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
        })
      );
    }
    assert.deepEqual(layeredA.ops, layeredB.ops);
    assert.ok(
      layeredA.rects.some(
        (r) => String(r.fillStyle).toUpperCase() === "#FACC15" && Math.abs(r.alpha - 0.55) < 0.01
      )
    );
  });

  it("3. Enforces strict 1080x1920 9:16 social safe-zone grid across all scene templates, corner logos, and subtitles", () => {
    const grid = getSocialSafeZoneGrid(1080, 1920);
    assert.ok(grid.topHeader.top >= 90 && grid.topHeader.bottom <= 280);
    assert.ok(grid.primaryStage.top >= 300 && grid.primaryStage.bottom <= 1480);
    assert.ok(grid.subtitleZone.top >= 1520 && grid.subtitleZone.bottom <= 1740);
    assert.ok(grid.maxContentRightX <= 960, `maxContentRightX must stay <= 960px, got ${grid.maxContentRightX}`);

    const brandLogo = makeFakeImage(240, 80);
    const docPhoto = makeFakeImage(800, 600);
    const specs: NewsSceneSpec[] = [
      {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 48.8566, lon: 2.3522, zoomStart: 6 },
        placeName: "PARIS",
        countryCode: "FR",
        regionFocus: "france",
        pressCard: {
          publisher: "Le Monde",
          dateLabel: "18 mars 2026",
          headline: "Plan d'investissement ferroviaire national",
          highlightWords: ["ferroviaire"],
        },
      },
      {
        type: "layered-illustration",
        provenance: "VERIFIED_PRESS",
        sourceLabel: "Reuters",
        mediaUrl: "https://example.org/doc.jpg",
        layers: [
          { id: "l-badge", shape: "badge", label: "ÉCONOMIE", xNorm: 0.28, yNorm: 0.22 },
          { id: "l-prop", shape: "prop", label: "Export", xNorm: 0.52, yNorm: 0.56 },
        ],
      },
      {
        type: "d3-chart",
        provenance: "PUBLIC_DATA",
        chartKind: "bar",
        title: "ÉVOLUTION TARIFAIRE",
        data: [
          { label: "2024", value: 112 },
          { label: "2025", value: 128 },
          { label: "2026", value: 145 },
        ],
        unit: "M€",
        sourceLabel: "Eurostat",
      },
      {
        type: "whiteboard",
        provenance: "ORIGINAL_GRAPHIC",
        title: "MÉCANISME BUDGÉTAIRE",
        elements: [
          { kind: "box", label: "Recettes fiscales", xNorm: 0.08, yNorm: 0.14, wNorm: 0.38, hNorm: 0.22 },
          { kind: "box", label: "Réserve d'urgence", xNorm: 0.54, yNorm: 0.14, wNorm: 0.38, hNorm: 0.22 },
        ],
      },
      {
        type: "big-number",
        provenance: "ORIGINAL_GRAPHIC",
        formattedValue: "42,5 Md€",
        badgeLabel: "FINANCES PUBLIQUES",
        contextText: "Enveloppe pluriannuelle dédiée aux réseaux.",
      },
      {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "GÉOPOLITIQUE",
        headline: "SOMMET EUROPÉEN À BRUXELLES",
        highlightWords: ["SOMMET"],
        alignment: "center",
      },
    ];

    const loadedImages = new Map<string, HTMLImageElement | null>([
      ["https://example.org/doc.jpg", docPhoto],
    ]);

    for (const scene of specs) {
      const seg: SegmentType = {
        id: `seg-grid-${scene.type}`,
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Analyse complète des mesures annoncées cette semaine.",
        category: "Europe",
        storyNumber: 2,
        start: 0,
        end: 4,
        scene,
      };
      const manuscript: ProcessedManuscript = {
        meta: { title: "Sujet Europe", pubdate: "2026-03-18T10:00:00Z" },
        segments: [seg],
        media: [],
      };
      const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
      const rec = makeRecordingCanvas(1080, 1920);
      const res = renderFrameAtTime(rec.ctx, {
        timeSec: 2.0,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        brandLogoImage: brandLogo,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      });

      assert.ok(res && res.subtitleBox, `Subtitle box expected for ${scene.type}`);
      const subBox = res.subtitleBox;
      assert.ok(
        subBox.y >= grid.subtitleZone.top - 1 && subBox.y + subBox.height <= grid.subtitleZone.bottom + 1,
        `Subtitle box for ${scene.type} must stay inside [${grid.subtitleZone.top}..${grid.subtitleZone.bottom}], got [${subBox.y}..${subBox.y + subBox.height}]`
      );
      assert.ok(
        subBox.x + subBox.width <= grid.maxContentRightX + 0.5,
        `Subtitle box right edge must stay <= ${grid.maxContentRightX}`
      );

      // Corner logos & framed images stay strictly <= 960px and never mirrored
      assert.ok(rec.images.length >= 1);
      for (const imgRect of rec.images) {
        assert.ok(imgRect.w > 0 && imgRect.h > 0, "Logo/image must never be mirrored");
        assert.ok(
          imgRect.x + imgRect.w <= grid.maxContentRightX + 1,
          `Image/logo right edge (${imgRect.x + imgRect.w}) must stay <= ${grid.maxContentRightX} on ${scene.type}`
        );
      }
      assert.ok(
        rec.scaleCalls.every(([sx, sy]) => sx > 0 && sy > 0),
        "All canvas scale calls must remain positive (non-mirrored)"
      );

      // Every foreground text draw stays <= 960px on x and does not collide into the bottom subtitle box
      for (const t of rec.texts) {
        assert.ok(
          t.x <= grid.maxContentRightX + 2,
          `Text '${t.text}' at x=${t.x} exceeded maxContentRightX=${grid.maxContentRightX} on ${scene.type}`
        );
      }
    }
  });

  it("4. Renders Dynamic World-Roundup Opener Card across multi-story international editions without duplicating spoken text", async () => {
    const stories: RankedNewsItem[] = [
      {
        id: "wr-1",
        title: "Ukraine : la défense aérienne intercepte des drones sur Odessa",
        link: "https://example.org/ukraine-odessa",
        source: "Reuters",
        pubDate: "2026-03-18T08:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 96,
        text:
          "En Ukraine, les batteries antiaériennes ont intercepté quatorze drones nocturnes au-dessus du port d'Odessa ce matin. " +
          "Les autorités portuaires confirment le maintien des chargements céréaliers sans interruption majeure. " +
          "Les partenaires européens évaluent un renfort de munitions dès avril.",
      },
      {
        id: "wr-2",
        title: "Japon : Tokyo accélère le redémarrage de ses réacteurs côtiers",
        link: "https://example.org/japon-reacteurs",
        source: "AFP",
        pubDate: "2026-03-18T09:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 93,
        text:
          "À Tokyo, l'autorité de sûreté nucléaire autorise la remise en service progressive de deux réacteurs supplémentaires pour réduire les importations de gaz. " +
          "Le ministère de l'Industrie prévoit une baisse de 12 % de la facture électrique industrielle d'ici l'automne.",
      },
      {
        id: "wr-3",
        title: "Brésil : sommet amazonien sur la surveillance satellitaire des forêts",
        link: "https://example.org/bresil-amazonie",
        source: "AP",
        pubDate: "2026-03-18T10:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 90,
        text:
          "À Brasilia, huit pays amazoniens adoptent un système partagé d'imagerie radar pour repérer les coupes illégales en temps réel. " +
          "L'agence spatiale brésilienne coordonne la mise en ligne des alertes quotidiennes avec un budget commun de 45 millions d'euros sur trois ans.",
      },
    ];

    for (const style of [undefined, "TOP_5_24H", "ONE_MINUTE_BRIEF"] as const) {
      const edition = await withOfflineFetch(() =>
        assembleDailyEdition({
          stories,
          durationOption: "standard",
          broadcastStyle: style,
          editionTitle: `Édition ${style || "LE_JOUR_EN_CLAIR"}`,
        })
      );

      assert.equal(edition.succeededCount, 3);
      assert.ok(edition.generationRecord);
      const tabs = edition.generationRecord.data;
      const hookSeg =
        tabs[0].manuscript.segments.find((s) => s.slotType === "HOOK") ||
        tabs[0].manuscript.segments[0];
      assert.ok(hookSeg?.scene && hookSeg.scene.type === "kinetic-type");
      assert.ok(hookSeg.scene.worldRoundup, `Expected worldRoundup opener metadata for ${style || "LE_JOUR_EN_CLAIR"}`);
      assert.equal(hookSeg.scene.worldRoundup?.accentNumber, "24");
      assert.equal(hookSeg.scene.worldRoundup?.accentLabel, "HEURES");
      assert.ok((hookSeg.scene.worldRoundup?.headlines?.length ?? 0) === 3);

      // Render the opener frame at t=1.8s (progress ~0.6) and verify badge, 24, HEURES, date, and tickers
      const manuscripts = tabs.map((t) => t.manuscript);
      const { timelineSpec } = buildTimelineSpecFromManuscripts(manuscripts);
      const rec = makeRecordingCanvas(1080, 1920);
      renderFrameAtTime(rec.ctx, {
        timeSec: 1.8,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
      });

      const allText = rec.texts.map((t) => t.text).join(" ");
      assert.ok(allText.includes("24"), "World-roundup opener must render bold '24'");
      assert.ok(allText.includes("HEURES"), "World-roundup opener must render 'HEURES'");
      assert.ok(
        allText.includes("GÉOPOLITIQUE") || allText.includes("TOP 5") || allText.includes("FLASH MONDE"),
        "World-roundup opener must render editorial badge"
      );
      assert.ok(allText.includes("02") && allText.includes("03"), "World-roundup opener must render story ticker indices");
    }

    // sanitizeSceneForCaptionParity strips any roundup ticker duplicating the spoken caption
    const spoken = "En Ukraine, la défense aérienne intercepte des drones sur Odessa ce matin.";
    const sanitized = sanitizeSceneForCaptionParity(
      {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE",
        headline: "",
        worldRoundup: {
          badge: "GÉOPOLITIQUE",
          accentNumber: "24",
          accentLabel: "HEURES",
          dateStamp: "18/03/2026",
          headlines: [
            "Ukraine : la défense aérienne intercepte des drones sur Odessa",
            "Japon : Tokyo accélère le redémarrage de ses réacteurs côtiers",
          ],
        },
      },
      spoken
    );
    assert.equal(sanitized.type, "kinetic-type");
    if (sanitized.type === "kinetic-type") {
      assert.deepEqual(sanitized.worldRoundup?.headlines, [
        "Japon : Tokyo accélère le redémarrage de ses réacteurs côtiers",
      ]);
    }
  });
});
