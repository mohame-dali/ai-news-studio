import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  parseNasaVideosPayload,
  parseWikimediaVideosPayload,
} from "../../server/handlers/mediaHandler";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  getBroadcastSplitGrid,
  getSocialSafeZoneGrid,
  resolveEffectiveEditorialLayoutMode,
} from "@/scenes/renderSpec";
import { resolveSubBeatState } from "@/scenes/subBeatTimeline";
import { seekVideoDeterministically } from "@/scenes/videoFrameSampler";
import type { MediaAsset, ProcessedManuscript, SegmentType } from "@/types";

interface RecordedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  radius?: number;
  fillStyle?: unknown;
  strokeStyle?: unknown;
  lineWidth?: number;
}

interface RecordedText {
  op: "fillText" | "strokeText";
  text: string;
  x: number;
  y: number;
  fillStyle?: unknown;
  strokeStyle?: unknown;
}

interface RecordedLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeStyle: unknown;
  lineWidth: number;
}

function makeMockCanvas(width = 1080, height = 1920) {
  const rects: RecordedRect[] = [];
  const strokes: RecordedRect[] = [];
  const texts: RecordedText[] = [];
  const lines: RecordedLine[] = [];
  const ops: string[] = [];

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

  let curMove: [number, number] | null = null;
  let pendingRect: RecordedRect | null = null;
  let pendingLine: { x1: number; y1: number; x2: number; y2: number } | null = null;

  const transformX = (x: number) => state.tx + x * state.sx;
  const transformY = (y: number) => state.ty + y * state.sy;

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
      state.sx *= sx;
      state.sy *= sy;
    },
    rotate: () => undefined,
    setLineDash: () => undefined,
    beginPath: () => {
      curMove = null;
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
    arc: () => undefined,
    rect: (x: number, y: number, w: number, h: number) => {
      pendingRect = {
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
      };
    },
    roundRect: (x: number, y: number, w: number, h: number, radius?: number) => {
      pendingRect = {
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
        radius,
      };
    },
    clip: () => undefined,
    fill: () => {
      if (pendingRect) {
        rects.push({
          ...pendingRect,
          fillStyle: typeof state.fillStyle === "object" ? "<grad>" : state.fillStyle,
        });
      }
      ops.push("fill");
    },
    stroke: () => {
      if (pendingRect) {
        strokes.push({
          ...pendingRect,
          strokeStyle: typeof state.strokeStyle === "object" ? "<grad>" : state.strokeStyle,
          lineWidth: state.lineWidth,
        });
      }
      if (pendingLine) {
        lines.push({
          ...pendingLine,
          strokeStyle: state.strokeStyle,
          lineWidth: state.lineWidth,
        });
      }
      ops.push("stroke");
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
        fillStyle: typeof state.fillStyle === "object" ? "<grad>" : state.fillStyle,
      });
      ops.push("fillRect");
    },
    strokeRect: () => undefined,
    clearRect: () => undefined,
    drawImage: () => {
      ops.push("drawImage");
    },
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    measureText: (txt: string) => {
      const m = String(state.font || "").match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 28;
      return { width: String(txt || "").length * px * 0.56 } as TextMetrics;
    },
    fillText: (txt: string, x: number, y: number) => {
      const tx = transformX(x);
      const ty = transformY(y);
      texts.push({
        op: "fillText",
        text: String(txt),
        x: tx,
        y: ty,
        fillStyle: state.fillStyle,
      });
      ops.push(`fillText:${txt}`);
    },
    strokeText: (txt: string, x: number, y: number) => {
      texts.push({
        op: "strokeText",
        text: String(txt),
        x: transformX(x),
        y: transformY(y),
        strokeStyle: state.strokeStyle,
      });
      ops.push(`strokeText:${txt}`);
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, rects, strokes, texts, lines, ops };
}

function makeFakeImage(w = 1280, h = 720): HTMLImageElement {
  return {
    naturalWidth: w,
    naturalHeight: h,
    width: w,
    height: h,
    complete: true,
  } as unknown as HTMLImageElement;
}

describe("P4.1 — Open-Source Video B-Roll, 4.5s Sub-Beat Switcher, 2-Up Split & Broadcast Center Subtitles", () => {
  it("1. parseWikimediaVideosPayload picks <= 1280px MP4/WebM derivative, extracts posterUrl & durationSec, strips HTML, and rejects NC/ND", () => {
    const payload = {
      query: {
        pages: {
          "101": {
            pageid: 101,
            title: "File:Bruxelles_Parlement_Europeen.webm",
            videoinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/a/a0/Bruxelles.webm",
                thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a0/Bruxelles.jpg",
                descriptionurl: "https://commons.wikimedia.org/wiki/File:Bruxelles.webm",
                duration: 18.4,
                width: 1920,
                height: 1080,
                derivatives: [
                  {
                    src: "https://upload.wikimedia.org/wikipedia/commons/transcoded/a/a0/Bruxelles.720p.mp4",
                    type: "video/mp4",
                    width: 1280,
                    height: 720,
                  },
                  {
                    src: "https://upload.wikimedia.org/wikipedia/commons/transcoded/a/a0/Bruxelles.480p.webm",
                    type: "video/webm",
                    width: 854,
                    height: 480,
                  },
                ],
                extmetadata: {
                  Artist: { value: '<a href="https://commons.wikimedia.org/wiki/User:Jean">Jean Dupont</a>' },
                  LicenseShortName: { value: "CC BY-SA 4.0" },
                  ImageDescription: { value: "<p>Session plénière à Bruxelles</p>" },
                },
              },
            ],
          },
          "102": {
            pageid: 102,
            title: "File:NonCommercialClip.webm",
            videoinfo: [
              {
                url: "https://upload.wikimedia.org/wikipedia/commons/b/b0/Blocked.mp4",
                width: 720,
                height: 480,
                duration: 10,
                extmetadata: {
                  Artist: { value: "Restricted Studio" },
                  LicenseShortName: { value: "CC BY-NC-ND 4.0" },
                },
              },
            ],
          },
        },
      },
    };

    const items = parseWikimediaVideosPayload(payload, "2026-12-16T00:00:00Z");
    assert.equal(items.length, 1);
    assert.equal(items[0].mediaType, "video");
    assert.equal(items[0].type, "video");
    assert.equal(items[0].width, 1280);
    assert.ok(items[0].url.endsWith("720p.mp4"));
    assert.equal(items[0].posterUrl, "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a0/Bruxelles.jpg");
    assert.equal(items[0].durationSec, 18.4);
    assert.equal(items[0].author, "Jean Dupont");
    assert.ok(!items[0].author?.includes("<a"));
    assert.equal(items[0].license, "CC BY-SA 4.0");
  });

  it("2. parseNasaVideosPayload normalizes public-domain MP4 video URLs and preview posterUrl", () => {
    const payload = {
      collection: {
        items: [
          {
            href: "https://images-assets.nasa.gov/video/NHQ_2026_Launch/collection.json",
            data: [
              {
                nasa_id: "NHQ_2026_Launch",
                title: "Ariane & NASA Orbital Launch",
                description: "Décollage orbital observé en direct.",
                center: "KSC",
                media_type: "video",
              },
            ],
            links: [
              {
                href: "https://images-assets.nasa.gov/video/NHQ_2026_Launch/NHQ_2026_Launch~thumb.jpg",
                rel: "preview",
                render: "image",
                width: 1280,
                height: 720,
              },
            ],
          },
        ],
      },
    };

    const resolvedAssets = {
      "https://images-assets.nasa.gov/video/NHQ_2026_Launch/collection.json": [
        "http://images-assets.nasa.gov/video/NHQ_2026_Launch/NHQ_2026_Launch~medium.mp4",
        "http://images-assets.nasa.gov/video/NHQ_2026_Launch/NHQ_2026_Launch~orig.mp4",
      ],
    };

    const items = parseNasaVideosPayload(payload, "2026-12-16T00:00:00Z", resolvedAssets);
    assert.equal(items.length, 1);
    assert.equal(items[0].provider, "nasa");
    assert.equal(items[0].mediaType, "video");
    assert.equal(items[0].license, "Public Domain");
    assert.ok(items[0].url.startsWith("https://"));
    assert.ok(items[0].url.includes("~medium.mp4"));
    assert.equal(
      items[0].posterUrl,
      "https://images-assets.nasa.gov/video/NHQ_2026_Launch/NHQ_2026_Launch~thumb.jpg"
    );
  });

  it("3. resolveSubBeatState partitions 18s deterministically into single -> 2-up-split (0.25s slide, 3px divider) -> single", () => {
    const assets: MediaAsset[] = [
      {
        provider: "wikimedia",
        mediaId: "v-1",
        url: "https://example.org/clip1.mp4",
        posterUrl: "https://example.org/poster1.jpg",
        mediaType: "video",
        durationSec: 12,
        license: "CC BY 4.0",
        attribution: "Wikimedia Commons • Jean • CC BY 4.0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Clip1.webm",
        editorialUseAllowed: true,
      },
      {
        provider: "nasa",
        mediaId: "i-2",
        url: "https://example.org/still2.jpg",
        mediaType: "image",
        license: "Public Domain",
        attribution: "NASA • Public Domain",
        sourceUrl: "https://images.nasa.gov/details/test",
        editorialUseAllowed: true,
      },
      {
        provider: "wikimedia",
        mediaId: "i-3",
        url: "https://example.org/still3.jpg",
        mediaType: "image",
        license: "CC0",
        attribution: "Wikimedia Commons • CC0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Still3.jpg",
        editorialUseAllowed: true,
      },
      {
        provider: "wikimedia",
        mediaId: "i-4",
        url: "https://example.org/still4.jpg",
        mediaType: "image",
        license: "CC BY 4.0",
        attribution: "Wikimedia Commons • CC BY 4.0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Still4.jpg",
        editorialUseAllowed: true,
      },
    ];

    const seg: SegmentType = {
      id: "seg-subbeat",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "À Bruxelles, le conseil valide l'accord énergétique européen.",
      start: 0,
      end: 18,
      subBeatAssets: assets,
    };

    const w0 = resolveSubBeatState(seg, 1.0);
    const w0Again = resolveSubBeatState(seg, 1.0);
    assert.deepEqual(w0, w0Again);
    assert.equal(w0.windowIndex, 0);
    assert.equal(w0.totalWindows, 4);
    assert.equal(w0.mode, "single");
    assert.equal(w0.primaryAsset?.mediaId, "v-1");

    // Window 1 [4.5s..9.0s]: 2-up-split with 0.25s slide-in and 3px divider
    const w1Early = resolveSubBeatState(seg, 4.625);
    assert.equal(w1Early.windowIndex, 1);
    assert.equal(w1Early.mode, "2-up-split");
    assert.equal(w1Early.primaryAsset?.mediaId, "v-1");
    assert.equal(w1Early.secondaryAsset?.mediaId, "i-2");
    assert.equal(w1Early.dividerWidthPx, 3);
    assert.ok(w1Early.slideInProgress > 0.45 && w1Early.slideInProgress < 0.55);

    const w1Settled = resolveSubBeatState(seg, 5.0);
    assert.equal(w1Settled.slideInProgress, 1);

    // Window 2 & Window 3 return cleanly to single
    const w2 = resolveSubBeatState(seg, 10.0);
    assert.equal(w2.windowIndex, 2);
    assert.equal(w2.mode, "single");
    assert.equal(w2.primaryAsset?.mediaId, "i-3");

    const w3 = resolveSubBeatState(seg, 15.0);
    assert.equal(w3.windowIndex, 3);
    assert.equal(w3.mode, "single");
    assert.equal(w3.primaryAsset?.mediaId, "i-4");
  });

  it("4. seekVideoDeterministically is headless-Node safe, wraps modulo duration, and flags poster fallback when unready", () => {
    const nullSample = seekVideoDeterministically(null, 5.2);
    assert.equal(nullSample.sought, false);
    assert.equal(nullSample.fallbackToPoster, true);
    assert.equal(nullSample.ready, false);

    const mockVideo = {
      duration: 6,
      currentTime: 0,
      readyState: 4,
      videoWidth: 1280,
    } as unknown as HTMLVideoElement;

    const wrapped = seekVideoDeterministically(mockVideo, 8.5);
    assert.equal(wrapped.sought, true);
    assert.ok(Math.abs(wrapped.targetTimeSec - 2.5) < 1e-6);
    assert.equal(wrapped.fallbackToPoster, false);
    assert.equal(wrapped.ready, true);
    assert.ok(Math.abs(mockVideo.currentTime - 2.5) < 1e-6);

    const unreadyVideo = {
      duration: NaN,
      currentTime: 0,
      readyState: 0,
      videoWidth: 0,
    } as unknown as HTMLVideoElement;
    const fallbackRes = seekVideoDeterministically(unreadyVideo, 3.2, { durationSec: 4 });
    assert.equal(fallbackRes.fallbackToPoster, true);
    assert.equal(fallbackRes.ready, false);
    assert.ok(Math.abs(fallbackRes.targetTimeSec - 3.2) < 1e-6);
  });

  it("5. broadcast-split renders 3 non-overlapping 9:16 tiers, center subtitles (y:905..1035), 2-up divider, attribution pill & clear bottom while preserving classic-bottom", () => {
    const splitGrid = getBroadcastSplitGrid(1080, 1920);
    assert.equal(splitGrid.upperMapZone.top, 120);
    assert.equal(splitGrid.upperMapZone.bottom, 890);
    assert.equal(splitGrid.subtitleZone.top, 905);
    assert.equal(splitGrid.subtitleZone.bottom, 1035);
    assert.equal(splitGrid.lowerViewportZone.top, 1055);
    assert.equal(splitGrid.lowerViewportZone.bottom, 1675);
    assert.equal(splitGrid.lowerViewportZone.width, 960);
    assert.deepEqual(splitGrid.attributionPos, { x: 84, y: 1625 });
    assert.equal(splitGrid.bottomClearTopY, 1700);
    assert.ok(splitGrid.upperMapZone.bottom < splitGrid.subtitleZone.top);
    assert.ok(splitGrid.subtitleZone.bottom < splitGrid.lowerViewportZone.top);
    assert.ok(splitGrid.lowerViewportZone.bottom < splitGrid.bottomClearTopY);

    const assets: MediaAsset[] = [
      {
        provider: "wikimedia",
        mediaId: "clip-fr",
        url: "https://example.org/paris-clip.mp4",
        posterUrl: "https://example.org/paris-poster.jpg",
        mediaType: "video",
        durationSec: 10,
        license: "CC BY 4.0",
        attribution: "Wikimedia Commons • France Presse Archive • CC BY 4.0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Paris.webm",
        editorialUseAllowed: true,
      },
      {
        provider: "nasa",
        mediaId: "img-eu",
        url: "https://example.org/bruxelles.jpg",
        mediaType: "image",
        license: "Public Domain",
        attribution: "European Archive • Public Domain",
        sourceUrl: "https://example.org/bruxelles.jpg",
        editorialUseAllowed: true,
      },
    ];

    const seg: SegmentType = {
      id: "seg-split-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      category: "France",
      storyNumber: 1,
      text: "À Paris, le gouvernement dévoile un nouveau plan ferroviaire national.",
      start: 0,
      end: 10,
      subBeatAssets: assets,
      scene: {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 48.8566, lon: 2.3522, zoomStart: 6 },
        placeName: "PARIS",
        countryCode: "FR",
        regionFocus: "france",
      },
    };

    const splitManuscript: ProcessedManuscript = {
      meta: {
        title: "Plan ferroviaire à Paris",
        pubdate: "2026-12-16T08:00:00Z",
        broadcastStyle: "TOP_5_24H",
      },
      segments: [seg],
      media: [],
    };
    assert.equal(
      resolveEffectiveEditorialLayoutMode({ manuscript: splitManuscript, segment: seg }),
      "broadcast-split"
    );

    const { timelineSpec } = buildTimelineSpecFromManuscripts([splitManuscript]);
    const loadedImages = new Map<string, HTMLImageElement | null>([
      ["https://example.org/paris-poster.jpg", makeFakeImage(1280, 720)],
      ["https://example.org/bruxelles.jpg", makeFakeImage(1280, 720)],
    ]);

    // Render inside Window 1 (t=5.5s -> 2-up-split with vertical 3px #FFFFFF divider)
    const previewRec = makeMockCanvas(1080, 1920);
    const exportRec = makeMockCanvas(1080, 1920);
    const previewRes = renderFrameAtTime(previewRec.ctx, {
      timeSec: 5.5,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    const exportRes = renderFrameAtTime(exportRec.ctx, {
      timeSec: 5.5,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });

    assert.deepEqual(previewRec.ops, exportRec.ops);
    assert.ok(previewRes && previewRes.subtitleBox);
    assert.ok(
      previewRes.subtitleBox.y >= splitGrid.subtitleZone.top &&
        previewRes.subtitleBox.y + previewRes.subtitleBox.height <= splitGrid.subtitleZone.bottom,
      `Center subtitles must stay inside [${splitGrid.subtitleZone.top}..${splitGrid.subtitleZone.bottom}], got [${previewRes.subtitleBox.y}..${previewRes.subtitleBox.y + previewRes.subtitleBox.height}]`
    );

    // 3px #FFFFFF rounded lower border AND 3px vertical 2-up split divider
    assert.ok(
      previewRec.strokes.some(
        (s) =>
          Math.abs(s.x - splitGrid.lowerViewportZone.left) <= 1 &&
          Math.abs(s.y - splitGrid.lowerViewportZone.top) <= 1 &&
          Math.abs(s.w - 960) <= 1 &&
          String(s.strokeStyle).toUpperCase() === "#FFFFFF" &&
          s.lineWidth === 3
      ),
      "Lower documentary viewport must have 960px width and 3px #FFFFFF rounded border"
    );
    assert.ok(
      previewRec.lines.some(
        (l) =>
          Math.abs(l.x1 - 540) <= 1 &&
          Math.abs(l.x2 - 540) <= 1 &&
          Math.abs(l.y1 - 1055) <= 1 &&
          Math.abs(l.y2 - 1675) <= 1 &&
          String(l.strokeStyle).toUpperCase() === "#FFFFFF" &&
          l.lineWidth === 3
      ),
      "2-up split mode must draw a crisp 3px vertical white divider at x=540"
    );

    // Outlined center subtitle text + attribution pill present + bottom 1700..1920 untouched by text
    assert.ok(
      previewRec.texts.some((t) => t.op === "strokeText" && String(t.strokeStyle).toUpperCase() === "#0B0F19"),
      "Center subtitles must stroke with thick #0B0F19 outline"
    );
    assert.ok(
      previewRec.texts.some((t) => t.text.includes("Vidéo :") && t.y >= 1590 && t.y <= 1665),
      "Attribution pill must appear inside bottom-left of lower viewport"
    );
    assert.ok(
      previewRec.texts.every((t) => t.y < splitGrid.bottomClearTopY),
      "Bottom safe zone y>=1700 must remain completely free of text"
    );

    // Verify classic-bottom mode stays completely intact on standard single-story manuscripts
    const classicManuscript: ProcessedManuscript = {
      meta: { title: "Sujet classique", pubdate: "2026-12-16T08:00:00Z" },
      segments: [{ ...seg, subBeatAssets: undefined }],
      media: [],
    };
    const classicTimeline = buildTimelineSpecFromManuscripts([classicManuscript]).timelineSpec;
    const classicGrid = getSocialSafeZoneGrid(1080, 1920);
    const classicRec = makeMockCanvas(1080, 1920);
    const classicRes = renderFrameAtTime(classicRec.ctx, {
      timeSec: 1.5,
      manuscripts: [classicManuscript],
      timelineSpec: classicTimeline,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
    });
    assert.ok(classicRes && classicRes.subtitleBox);
    assert.ok(
      classicRes.subtitleBox.y >= classicGrid.subtitleZone.top - 1 &&
        classicRes.subtitleBox.y + classicRes.subtitleBox.height <= classicGrid.subtitleZone.bottom + 1
    );
  });
});
