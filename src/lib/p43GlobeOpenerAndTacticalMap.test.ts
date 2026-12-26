import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  EXPORT_LOUDNORM_FILTER,
  TranscodeValidationError,
  buildBroadcastAudioFilterGraph,
  muxFrameSequenceToMp4,
  validateFrameSequenceHeader,
} from "../../server/handlers/transcodeHandler";
import { getSafeZoneRect } from "@/config/motionConfig";
import {
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import { projectGlobePoint, render3DGlobeOpener } from "@/scenes/globeOpener";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  getSocialSafeZoneGrid,
} from "@/scenes/renderSpec";
import {
  computeFlagTerrainDissolveAlpha,
  computeMapFlyToZoom,
} from "@/scenes/templates/OfflineMapScene";
import type { ProcessedManuscript, SegmentType } from "@/types";

if (typeof globalThis.Path2D === "undefined") {
  class MockPath2D {
    commands: string;
    constructor(d = "") {
      this.commands = d;
    }
    addPath() {}
    moveTo() {}
    lineTo() {}
    closePath() {}
    rect() {}
    roundRect() {}
    arc() {}
  }
  (globalThis as unknown as { Path2D: typeof MockPath2D }).Path2D = MockPath2D;
}

interface RecordedText {
  text: string;
  x: number;
  y: number;
  fillStyle: unknown;
}

interface RecordedOp {
  op: string;
  fillStyle?: unknown;
  strokeStyle?: unknown;
  lineWidth?: number;
  alpha?: number;
  gradientStops?: Array<{ offset: number; color: string }>;
}

function makeRecordingCanvas(width = 1080, height = 1920) {
  const ops: RecordedOp[] = [];
  const texts: RecordedText[] = [];
  const scales: Array<{ sx: number; sy: number }> = [];
  const clips: string[] = [];
  const gradientColors: string[] = [];
  const fills: string[] = [];
  const strokes: Array<{ strokeStyle: string; lineWidth: number }> = [];

  type State = {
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
  const stack: State[] = [];
  let state: State = {
    fillStyle: "#ffffff",
    strokeStyle: "#ffffff",
    lineWidth: 1,
    globalAlpha: 1,
    font: "700 28px sans-serif",
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
  };

  const makeGrad = () => {
    const stops: Array<{ offset: number; color: string }> = [];
    return {
      __stops: stops,
      addColorStop(offset: number, color: string) {
        stops.push({ offset, color });
        gradientColors.push(color.toUpperCase());
      },
    };
  };

  const ctx = {
    canvas: { width, height },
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
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    filter: "none",
    save() {
      stack.push({ ...state });
    },
    restore() {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    translate(x: number, y: number) {
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale(sx: number, sy: number) {
      state.sx *= sx;
      state.sy *= sy;
      scales.push({ sx: Number(sx.toFixed(6)), sy: Number(sy.toFixed(6)) });
    },
    rotate() {},
    setLineDash() {},
    createLinearGradient() {
      return makeGrad();
    },
    createRadialGradient() {
      return makeGrad();
    },
    measureText(text: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(state.font);
      const px = m ? Number(m[1]) : 24;
      return { width: text.length * px * 0.56 };
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {
      ops.push({ op: "arc", alpha: Number(state.globalAlpha.toFixed(4)) });
    },
    rect() {},
    roundRect() {},
    clip(arg?: unknown) {
      clips.push(arg ? "path-clip" : "current-clip");
      ops.push({ op: arg ? "clip(path)" : "clip" });
    },
    fill(arg?: unknown) {
      const fsVal = typeof state.fillStyle === "string" ? state.fillStyle : "gradient";
      if (typeof state.fillStyle === "string") {
        fills.push(state.fillStyle.toUpperCase());
      }
      ops.push({
        op: arg ? "fill(path)" : "fill",
        fillStyle: fsVal,
        alpha: Number(state.globalAlpha.toFixed(4)),
      });
    },
    stroke(arg?: unknown) {
      const ssVal = typeof state.strokeStyle === "string" ? state.strokeStyle : "gradient";
      const actualWidth = Number((state.lineWidth * state.sx).toFixed(2));
      if (typeof state.strokeStyle === "string") {
        strokes.push({ strokeStyle: state.strokeStyle.toUpperCase(), lineWidth: actualWidth });
      }
      ops.push({
        op: arg ? "stroke(path)" : "stroke",
        strokeStyle: ssVal,
        lineWidth: actualWidth,
        alpha: Number(state.globalAlpha.toFixed(4)),
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      if (typeof state.fillStyle === "string") {
        fills.push(state.fillStyle.toUpperCase());
      }
      ops.push({
        op: `fillRect:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}`,
        fillStyle: typeof state.fillStyle === "string" ? state.fillStyle : "gradient",
        alpha: Number(state.globalAlpha.toFixed(4)),
      });
    },
    strokeRect() {},
    clearRect() {},
    fillText(text: string, x: number, y: number) {
      texts.push({
        text,
        x: Math.round(state.tx + x * state.sx),
        y: Math.round(state.ty + y * state.sy),
        fillStyle: state.fillStyle,
      });
      ops.push({
        op: `fillText:${text}`,
        fillStyle: typeof state.fillStyle === "string" ? state.fillStyle : "gradient",
        alpha: Number(state.globalAlpha.toFixed(4)),
      });
    },
    strokeText() {},
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;

  return { ctx, ops, texts, scales, clips, gradientColors, fills, strokes };
}

function build16x16ValidJpeg(tmpDir: string): Buffer {
  // Valid minimal JFIF SOI..EOI not needed when FFmpeg builds real test assets; create tiny PPM -> MJPEG bytes via ffmpeg not needed if we use minimal valid JPEG bytes
  void tmpDir;
  // Valid 1x1 baseline JPEG bytes
  return Buffer.from(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
    "base64"
  );
}

function buildPcmWavTone(durationSec: number, sampleRate = 24000): Buffer {
  const numSamples = Math.max(100, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.round(Math.sin(2 * Math.PI * 220 * t) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

describe("P4.3 — 3D Orthographic Globe Opener, Tactical Relief Cartography & Spatial Audio Cues", () => {
  it("1. projectGlobePoint computes exact orthographic projection, horizon clipping (cos(c)>=0) & Lambertian directional sunlight", () => {
    const center = projectGlobePoint(15, 30, 15, 30, 260, 540, 620);
    assert.ok(Math.abs(center.x - 540) < 1e-6);
    assert.ok(Math.abs(center.y - 620) < 1e-6);
    assert.equal(center.visible, true);
    assert.ok(center.lighting > 0.4 && center.lighting <= 1);

    // Opposite hemisphere (antipode) must clip behind horizon
    const antipode = projectGlobePoint(-165, -30, 15, 30, 260, 540, 620);
    assert.equal(antipode.visible, false);

    // Quadrant points: Northwest sunlit hemisphere must be brighter than Southeast limb
    const nwLit = projectGlobePoint(-15, 52, 15, 30, 260, 540, 620);
    const seShadow = projectGlobePoint(60, 0, 15, 30, 260, 540, 620);
    assert.equal(nwLit.visible, true);
    assert.equal(seShadow.visible, true);
    assert.ok(nwLit.x < 540 && nwLit.y < 620);
    assert.ok(seShadow.x > 540 && seShadow.y > 620);
    assert.ok(
      nwLit.lighting > seShadow.lighting,
      `Expected NW lighting (${nwLit.lighting}) > SE lighting (${seShadow.lighting})`
    );
  });

  it("2. render3DGlobeOpener draws deep-space backdrop, deterministic starfield, shaded globe, localized headers (fr/en/ar), date pill & 0.45s tail fade", () => {
    const languages: Array<{
      lang: "fr" | "en" | "ar";
      expectPrefix: string;
      expectSuffix: string;
    }> = [
      { lang: "fr", expectPrefix: "DERNIÈRES", expectSuffix: "HEURES" },
      { lang: "en", expectPrefix: "LAST", expectSuffix: "HOURS" },
      { lang: "ar", expectPrefix: "آخر", expectSuffix: "ساعة" },
    ];

    for (const item of languages) {
      const recA = makeRecordingCanvas(1080, 1920);
      const recB = makeRecordingCanvas(1080, 1920);
      const resA = render3DGlobeOpener(recA.ctx, 1080, 1920, 1.2, 3.0, {
        language: item.lang,
        dateStamp: "16/12/2026",
        badge: "GÉOPOLITIQUE",
        targetLonDeg: 30.5,
        targetLatDeg: 50.45,
        stylePreset: "e24-modern",
      });
      render3DGlobeOpener(recB.ctx, 1080, 1920, 1.2, 3.0, {
        language: item.lang,
        dateStamp: "16/12/2026",
        badge: "GÉOPOLITIQUE",
        targetLonDeg: 30.5,
        targetLatDeg: 50.45,
        stylePreset: "e24-modern",
      });

      assert.deepEqual(recA.ops, recB.ops, `Starfield and globe render must be 100% deterministic for ${item.lang}`);
      assert.equal(resA.alpha, 1);
      assert.ok(recA.fills.includes("#040812"), "Must render deep-space #040812 backdrop");
      assert.ok(recA.gradientColors.includes("#0A2547"), "Must include #0A2547 illuminated ocean stop");
      assert.ok(recA.gradientColors.includes("#051124"), "Must include #051124 ocean limb stop");
      assert.ok(
        recA.strokes.some((s) => s.strokeStyle === "#38BDF8"),
        "Must stroke crisp #38BDF8 atmospheric globe rim"
      );

      const joined = recA.texts.map((t) => t.text).join(" ");
      assert.ok(joined.includes(item.expectPrefix));
      assert.ok(joined.includes("24"));
      assert.ok(joined.includes(item.expectSuffix));
      assert.ok(joined.includes("16/12/2026"));

      const accentDraw = recA.texts.find((t) => t.text === "24");
      assert.ok(accentDraw && String(accentDraw.fillStyle).toUpperCase() === "#EF4444");
      assert.ok(accentDraw.y >= 170 && accentDraw.y <= 340, "Header must sit inside upper safe zone y: 170..340");
    }

    // Final 0.45s tail crossfade check
    const midOpener = render3DGlobeOpener(makeRecordingCanvas().ctx, 1080, 1920, 2.4, 3.0);
    const tailOpener = render3DGlobeOpener(makeRecordingCanvas().ctx, 1080, 1920, 2.775, 3.0);
    const endOpener = render3DGlobeOpener(makeRecordingCanvas().ctx, 1080, 1920, 3.0, 3.0);
    assert.equal(midOpener.alpha, 1);
    assert.ok(Math.abs(tailOpener.alpha - 0.5) < 0.02, `Expected ~0.5 crossfade alpha at 2.775s, got ${tailOpener.alpha}`);
    assert.equal(endOpener.alpha, 0);
  });

  it("3. OfflineMapScene renders tactical deep-navy ocean, warm-ochre hillshade, glowing 3px #FFFFFF flag clip & easeInOutCubic flyTo zoom (0.86->1.16)", () => {
    assert.equal(computeMapFlyToZoom(0), 0.86);
    const midFly = computeMapFlyToZoom(0.225);
    assert.ok(Math.abs(midFly - 1.01) < 1e-4, `Expected midpoint flyTo scale ~1.01, got ${midFly}`);
    assert.equal(computeMapFlyToZoom(0.45), 1.16);
    assert.equal(computeMapFlyToZoom(0.85), 1.16);
    assert.equal(computeFlagTerrainDissolveAlpha(0.2), 0.88);
    assert.equal(computeFlagTerrainDissolveAlpha(0.9), 0.28);

    const mapSeg: SegmentType = {
      id: "seg-tactical-p43",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "À Kiev, les défenses aériennes surveillent le secteur énergétique.",
      category: "International",
      start: 0,
      end: 6,
      scene: {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 50.45, lon: 30.52, zoomStart: 5.5 },
        placeName: "KIEV",
        countryCode: "UA",
        regionFocus: "europe",
      },
    };

    const earlyRec = makeRecordingCanvas(1080, 1920);
    const settledRecA = makeRecordingCanvas(1080, 1920);
    const settledRecB = makeRecordingCanvas(1080, 1920);

    const safeZone = getSafeZoneRect(1080, 1920);
    const renderAt = (rec: ReturnType<typeof makeRecordingCanvas>, timeSec: number) =>
      renderVisualSceneFrame(
        rec.ctx,
        mapSeg.scene!,
        {
          segmentId: mapSeg.id,
          segment: mapSeg,
          width: 1080,
          height: 1920,
          isVertical: true,
          currentTime: timeSec,
          progress: timeSec / 6,
          cleanCaption: mapSeg.text!,
          safeZone,
          motionPreset: "dynamic",
          stylePreset: "e24-modern",
          cache: createSceneGeometryCache(),
          isDramatic: false,
          category: "International",
        }
      );

    renderAt(earlyRec, 0);
    renderAt(settledRecA, 3.6); // progress = 0.60 (>= 0.45)
    renderAt(settledRecB, 3.6);

    assert.deepEqual(settledRecA.ops, settledRecB.ops);
    assert.ok(earlyRec.scales.some((s) => Math.abs(s.sx - 0.86) < 1e-4));
    assert.ok(settledRecA.scales.some((s) => Math.abs(s.sx - 1.16) < 1e-4));

    // Tactical colors & relief hillshade layers
    assert.ok(settledRecA.gradientColors.includes("#06101D"));
    assert.ok(settledRecA.gradientColors.includes("#0B1D36"));
    assert.ok(settledRecA.strokes.some((s) => s.strokeStyle === "RGBA(148, 163, 184, 0.12)"));
    assert.ok(settledRecA.fills.includes("#3D3426"), "Must render #3D3426 warm-ochre landmass fill");
    assert.ok(settledRecA.fills.includes("#5C4D3A"), "Must render #5C4D3A NW copper hillshade pass");
    assert.ok(settledRecA.clips.includes("path-clip"), "Must clip active country polygon for flag dissolve");

    // 3px glowing #FFFFFF country outline
    assert.ok(
      settledRecA.strokes.some((s) => s.strokeStyle === "#FFFFFF" && s.lineWidth >= 2.8 && s.lineWidth <= 3.2),
      `Expected ~3px glowing #FFFFFF outline, got strokes: ${JSON.stringify(settledRecA.strokes.filter((s) => s.strokeStyle === "#FFFFFF"))}`
    );
  });

  it("4. P0-C multi-story renderFrameAtTime parity: transitions deterministically from 3D globe opener (t<3.0s) into Story 0 stage (t>=3.0s)", () => {
    const seg1: SegmentType = {
      id: "seg-p43-s1",
      type: "segment",
      mood: "neutral",
      style: "middle",
      cameraMovement: "zoom-in",
      text: "À Kiev, la protection des réseaux électriques est renforcée dès aujourd'hui.",
      category: "International",
      storyNumber: 1,
      start: 0,
      end: 5,
      scene: {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 50.45, lon: 30.52, zoomStart: 5.5 },
        placeName: "KIEV",
        countryCode: "UA",
        regionFocus: "europe",
      },
    };
    const seg2: SegmentType = {
      id: "seg-p43-s2",
      type: "segment",
      mood: "neutral",
      style: "middle",
      cameraMovement: "zoom-in",
      text: "À Bruxelles, les discussions énergétiques reprennent ce matin.",
      category: "Europe",
      storyNumber: 2,
      start: 0,
      end: 5,
      scene: {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 50.85, lon: 4.35, zoomStart: 5.5 },
        placeName: "BRUXELLES",
        countryCode: "BE",
        regionFocus: "europe",
      },
    };
    const manuscripts: ProcessedManuscript[] = [
      {
        meta: {
          title: "Kiev : réseaux sous protection",
          pubdate: "2026-12-16T08:00:00Z",
          broadcastStyle: "TOP_5_24H",
          visualPlan: { isWorldRoundup: true },
        },
        segments: [seg1],
        media: [],
      },
      {
        meta: {
          title: "Bruxelles : sommet énergétique",
          pubdate: "2026-12-16T08:30:00Z",
          broadcastStyle: "TOP_5_24H",
        },
        segments: [seg2],
        media: [],
      },
    ];
    const { timelineSpec } = buildTimelineSpecFromManuscripts(manuscripts);
    const grid = getSocialSafeZoneGrid(1080, 1920);

    for (const sampleTime of [1.2, 2.8, 3.4]) {
      const preview = makeRecordingCanvas(1080, 1920);
      const exporter = makeRecordingCanvas(1080, 1920);

      renderFrameAtTime(preview.ctx, {
        timeSec: sampleTime,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
        editorialLayoutMode: "broadcast-split",
      });
      renderFrameAtTime(exporter.ctx, {
        timeSec: sampleTime,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        sceneCache: createSceneGeometryCache(),
        stylePreset: "e24-modern",
        editorialLayoutMode: "broadcast-split",
      });

      assert.deepEqual(preview.ops, exporter.ops, `Preview/export mismatch at t=${sampleTime}s`);
      assert.ok(preview.texts.every((t) => t.x <= grid.maxContentRightX + 2));

      if (sampleTime < 3.0) {
        assert.ok(preview.strokes.some((s) => s.strokeStyle === "#38BDF8"));
      } else {
        assert.ok(preview.fills.includes("#3D3426"), "After 3.0s opener, tactical offline-map relief must render");
      }
    }
  });

  it("5. buildBroadcastAudioFilterGraph synthesizes paired whoosh (110->320Hz, 0.24s) + radar-ping (1320Hz, +0.32s, 0.14s), enforces 32-cue/600s bounds & preserves muted fallback", async () => {
    // P6 : le room tone est activé par défaut et ajoute [room_tone] au mix.
    // On l'épingle à false ici pour tester le graphe musique + 2 cues seul
    // (narration + musique duckée + 2 cues = 4 entrées).
    const graph = buildBroadcastAudioFilterGraph({
      hasMusic: true,
      musicVolume: 0.28,
      expectedDuration: 20,
      transitionCueTimestampsSec: [3.0, 9.5],
      roomToneEnabled: false,
    });
    // Comportement par défaut (P6) : le room tone ajoute une 5e entrée.
    const graphWithRoomTone = buildBroadcastAudioFilterGraph({
      hasMusic: true,
      musicVolume: 0.28,
      expectedDuration: 20,
      transitionCueTimestampsSec: [3.0, 9.5],
    });
    assert.ok(graphWithRoomTone.filterComplex);
    assert.ok(graphWithRoomTone.filterComplex.includes("[room_tone]"));
    assert.ok(graphWithRoomTone.filterComplex.includes("amix=inputs=5:duration=first"));
    assert.ok(graph.filterComplex);
    assert.ok(graph.filterComplex.includes("aevalsrc=0.08*(sin(2*PI*(110+210*(t/0.24))*t)"));
    assert.ok(graph.filterComplex.includes(":d=0.24,adelay=3000|3000[whoosh_0]"));
    assert.ok(graph.filterComplex.includes("aevalsrc=0.08*sin(2*PI*1320*t)*exp(-18*t):s=44100:c=stereo:d=0.14,adelay=3320|3320[ping_0]"));
    assert.ok(graph.filterComplex.includes("[whoosh_0][ping_0]amix=inputs=2"));
    assert.ok(graph.filterComplex.includes("amix=inputs=4:duration=first"));
    assert.ok(graph.filterComplex.includes(EXPORT_LOUDNORM_FILTER));
    assert.equal(graph.audioMapLabel, "[aout]");

    // Muted + no cues MUST preserve exact narration-only fallback
    // Même épingle ici : sans elle, le room tone par défaut (P6) construit
    // un graphe narration + room tone au lieu du repli narration seule.
    const mutedFallback = buildBroadcastAudioFilterGraph({
      hasMusic: false,
      musicVolume: 0,
      expectedDuration: 12,
      roomToneEnabled: false,
    });
    // Comportement par défaut (P6) : muet + sans cue = narration + room tone.
    const mutedWithRoomTone = buildBroadcastAudioFilterGraph({
      hasMusic: false,
      musicVolume: 0,
      expectedDuration: 12,
    });
    assert.ok(mutedWithRoomTone.filterComplex);
    assert.ok(mutedWithRoomTone.filterComplex.includes("[room_tone]"));
    assert.ok(mutedWithRoomTone.filterComplex.includes("amix=inputs=2:duration=first"));
    assert.equal(mutedWithRoomTone.audioFilter, undefined);
    assert.equal(mutedWithRoomTone.audioMapLabel, "[aout]");
    assert.equal(mutedFallback.filterComplex, undefined);
    assert.equal(mutedFallback.audioFilter, EXPORT_LOUDNORM_FILTER);
    assert.equal(mutedFallback.audioMapLabel, "1:a:0");

    // Bounds enforcement: <= 32 cues and <= 600s
    assert.throws(
      () =>
        validateFrameSequenceHeader({
          fps: 30,
          width: 1080,
          height: 1920,
          frameCount: 60,
          expectedDuration: 2,
          frameFormat: "jpeg",
          audioByteLength: 2048,
          transitionCueTimestampsSec: Array.from({ length: 33 }, (_, i) => i + 1),
        }),
      TranscodeValidationError
    );
    assert.throws(
      () =>
        validateFrameSequenceHeader({
          fps: 30,
          width: 1080,
          height: 1920,
          frameCount: 60,
          expectedDuration: 2,
          frameFormat: "jpeg",
          audioByteLength: 2048,
          transitionCueTimestampsSec: [601],
        }),
      TranscodeValidationError
    );

    // Real FFmpeg end-to-end verification with whoosh + radar-ping filtergraph
    const validMusicPath = path.resolve(process.cwd(), "public/assets/audio/ambient-news-bed.wav");
    if (fs.existsSync(validMusicPath)) {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p43-ffmpeg-cues-"));
      try {
        const jpegBytes = build16x16ValidJpeg(tmpDir);
        const fps = 10;
        const dur = 1.6;
        for (let i = 0; i < Math.round(fps * dur); i++) {
          await fs.promises.writeFile(
            path.join(tmpDir, `frame-${String(i).padStart(6, "0")}.jpg`),
            jpegBytes
          );
        }
        const wavPath = path.join(tmpDir, "narr.wav");
        await fs.promises.writeFile(wavPath, buildPcmWavTone(dur));
        const outPath = path.join(tmpDir, "out.mp4");
        const muxed = await muxFrameSequenceToMp4({
          framePattern: path.join(tmpDir, "frame-%06d.jpg"),
          audioPath: wavPath,
          outputPath: outPath,
          fps,
          expectedDuration: dur,
          backgroundMusicPath: validMusicPath,
          musicVolume: 0.3,
          transitionCueTimestampsSec: [0.6],
        });
        assert.ok(muxed.probe.streams.some((s) => s.codec_name === "aac"));
        assert.ok(muxed.probe.streams.some((s) => s.codec_name === "h264"));
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    }
  });
});
