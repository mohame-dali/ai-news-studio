import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_EDITORIAL_STYLE_PRESET,
  editorialStylePresets,
  getEditorialStyleTokens,
  getSafeZoneRect,
  resolveEditorialStylePresetId,
} from "@/config/motionConfig";
import { buildDefaultConfig, defaultBrands } from "@/lib/constants";
import { formatMediaAttributionText } from "@/lib/renderedMedia";
import {
  computeMediaAttributionLayout,
  drawBroadcastTvChrome,
  drawKineticSubtitles,
} from "@/scenes/kineticTypography";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildSegmentRenderSpec,
  buildTimelineSpecFromManuscripts,
} from "@/scenes/renderSpec";
import {
  playerSchema,
  renderSpecSchema,
  type ImageType,
  type NewsSceneSpec,
  type ProcessedManuscript,
  type SegmentType,
} from "@/types";

function makeAudioBuffer(durationSec: number, sampleRate = 24000): AudioBuffer {
  const length = Math.round(durationSec * sampleRate);
  const data = new Float32Array(length);
  data.fill(0.1);
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
    length,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

function makeCertifiedImage(overrides: Partial<ImageType> = {}): ImageType {
  return {
    type: "image",
    url: "https://upload.wikimedia.org/wikipedia/commons/e24-test-photo.jpg",
    source: "AFP / NTB",
    author: "Thomas Samson",
    license: "CC-BY-4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    licenseValidated: true,
    imageAsset: {
      id: "e24-img-1",
      size: { width: 1200, height: 800 },
    },
    hotspot: {
      x_norm: 0.5,
      y_norm: 0.45,
      scale: 1,
    },
    ...overrides,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const id = overrides.id ?? "seg-1";
  const text =
    overrides.text ??
    "Le prix du pétrole dépasse 119 dollars le baril ce matin avant de reculer légèrement.";
  return {
    id,
    type: "segment",
    style: "bottom",
    mood: "neutral",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        displayText: text,
        who: "default",
        start: 0,
        end: 3.2,
      },
    ],
    start: 0,
    end: 3.2,
    ...overrides,
  };
}

function createRecordingCanvasContext(
  width = 1080,
  height = 1920
): {
  ctx: CanvasRenderingContext2D;
  calls: string[];
  scaleOps: Array<{ sx: number; sy: number }>;
  fillColors: string[];
} {
  const calls: string[] = [];
  const scaleOps: Array<{ sx: number; sy: number }> = [];
  const fillColors: string[] = [];

  const noop =
    (name: string) =>
    (...args: unknown[]) => {
      if (name === "scale" && typeof args[0] === "number" && typeof args[1] === "number") {
        scaleOps.push({ sx: Number(args[0].toFixed(4)), sy: Number(args[1].toFixed(4)) });
      }
      if (name === "fill" || name === "fillRect" || name === "fillText") {
        fillColors.push(String(ctx.fillStyle));
      }
      calls.push(
        `${name}:${JSON.stringify(
          args.map((a) =>
            typeof a === "number"
              ? Number(a.toFixed(3))
              : typeof a === "object"
              ? "[obj]"
              : a
          )
        )}`
      );
    };

  const ctx = {
    canvas: { width, height },
    font: "16px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineJoin: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    filter: "none",
    save: noop("save"),
    restore: noop("restore"),
    beginPath: noop("beginPath"),
    closePath: noop("closePath"),
    moveTo: noop("moveTo"),
    lineTo: noop("lineTo"),
    rect: noop("rect"),
    roundRect: noop("roundRect"),
    clip: noop("clip"),
    fill: noop("fill"),
    stroke: noop("stroke"),
    arc: noop("arc"),
    arcTo: noop("arcTo"),
    ellipse: noop("ellipse"),
    bezierCurveTo: noop("bezierCurveTo"),
    quadraticCurveTo: noop("quadraticCurveTo"),
    setLineDash: noop("setLineDash"),
    translate: noop("translate"),
    scale: noop("scale"),
    rotate: noop("rotate"),
    fillText: noop("fillText"),
    strokeText: noop("strokeText"),
    fillRect: noop("fillRect"),
    clearRect: noop("clearRect"),
    drawImage: noop("drawImage"),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (text: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = match ? Number(match[1]) : 16;
      return { width: text.length * px * 0.56 } as TextMetrics;
    },
  };
  (ctx.canvas as unknown as { getContext: () => unknown }).getContext = () => ctx;

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
    scaleOps,
    fillColors,
  };
}

describe("E24 Modern Editorial Style Preset & Safe-Zone Compliance", () => {
  it("1. Preserves backward compatibility by defaulting legacy configs & RenderSpecs to le-jour-en-clair", () => {
    assert.equal(DEFAULT_EDITORIAL_STYLE_PRESET, "le-jour-en-clair");
    assert.equal(defaultBrands[0].id, "french-news");
    assert.ok(defaultBrands.some((b) => b.id === "e24-modern"));

    const defaultCfg = buildDefaultConfig("test-proj");
    assert.equal(resolveEditorialStylePresetId(undefined, defaultCfg.player), "le-jour-en-clair");

    const parsedPlayer = playerSchema.parse(defaultCfg.player);
    assert.equal(parsedPlayer.stylePreset, undefined);

    const seg = makeSegment({ id: "seg-legacy", mainMedia: makeCertifiedImage() });
    const legacySpec = buildSegmentRenderSpec({
      segment: seg,
      startFrom: 0,
      endAt: 3.2,
      width: 1080,
      height: 1920,
    });
    assert.equal(legacySpec.stylePreset, "le-jour-en-clair");
    assert.equal(legacySpec.transitionDuration, 0.33);
    assert.equal(renderSpecSchema.parse(legacySpec).stylePreset, "le-jour-en-clair");
  });

  it("2. Exposes E24 design tokens, builds 0.28s transition RenderSpec, and applies restrained Ken Burns zoom", () => {
    const tokens = getEditorialStyleTokens("e24-modern");
    assert.equal(tokens.id, "e24-modern");
    assert.equal(tokens.transitionDurationSeconds, 0.28);
    assert.equal(tokens.subtitle.layoutMode, "per-line-pills");
    assert.equal(tokens.subtitle.backgroundColor, "#FDFAF3");
    assert.equal(tokens.subtitle.textColor, "#0D0D09");
    assert.equal(tokens.subtitle.highlightColor, "#3323C4");
    assert.equal(tokens.wipe.leadingAccent, "#FF2944");

    const img = makeCertifiedImage();
    const seg = makeSegment({ id: "seg-kb", cameraMovement: "zoom-in", mainMedia: img });
    const e24Spec = buildSegmentRenderSpec({
      segment: seg,
      startFrom: 0,
      endAt: 3.2,
      width: 1080,
      height: 1920,
      stylePreset: "e24-modern",
    });
    assert.equal(e24Spec.stylePreset, "e24-modern");
    assert.equal(e24Spec.transitionDuration, 0.28);

    const manuscripts: ProcessedManuscript[] = [
      {
        meta: { title: "Énergie", pubdate: "2026-12-01", byline: "E24" },
        segments: [seg],
      },
    ];
    const { timelineSpec } = buildTimelineSpecFromManuscripts(manuscripts, {
      "0:seg-kb": makeAudioBuffer(3.2),
    });
    const loadedImages = new Map<string, HTMLImageElement | null>([
      [img.url, { naturalWidth: 1200, naturalHeight: 800 } as unknown as HTMLImageElement],
    ]);

    const classicCtx = createRecordingCanvasContext();
    const e24Ctx = createRecordingCanvasContext();

    renderFrameAtTime(classicCtx.ctx, {
      timeSec: 3.0,
      manuscripts,
      timelineSpec,
      width: 1080,
      height: 1920,
      stylePreset: "le-jour-en-clair",
      loadedImages,
      sceneCache: createSceneGeometryCache(),
    });
    renderFrameAtTime(e24Ctx.ctx, {
      timeSec: 3.0,
      manuscripts,
      timelineSpec,
      width: 1080,
      height: 1920,
      stylePreset: "e24-modern",
      loadedImages,
      sceneCache: createSceneGeometryCache(),
    });

    const maxClassicScale = Math.max(...classicCtx.scaleOps.map((s) => s.sx));
    const maxE24Scale = Math.max(...e24Ctx.scaleOps.map((s) => s.sx));
    assert.ok(
      maxE24Scale < maxClassicScale,
      `Expected E24 restrained Ken Burns scale (${maxE24Scale}) < Classic (${maxClassicScale})`
    );
    assert.ok(
      e24Ctx.fillColors.some((c) => c.toUpperCase() === "#FDFAF3"),
      "Expected E24 off-white paper pill fill (#FDFAF3) in subtitle output"
    );
  });

  it("3. Guarantees deterministic renderFrameAtTime parity, E24 wipe transition, and Reconstitution visuelle badge", () => {
    const imgMedia = makeCertifiedImage();
    const loadedImages = new Map<string, HTMLImageElement | null>([
      [imgMedia.url, { naturalWidth: 1200, naturalHeight: 800 } as unknown as HTMLImageElement],
    ]);

    const manuscripts: ProcessedManuscript[] = [
      {
        meta: { title: "Marchés", pubdate: "2026-12-01", byline: "Rédaction" },
        segments: [
          makeSegment({
            id: "seg-e24-1",
            category: "Économie",
            mainMedia: imgMedia,
          }),
        ],
      },
      {
        meta: { title: "Simulation", pubdate: "2026-12-01", byline: "Rédaction" },
        segments: [
          makeSegment({
            id: "seg-e24-2",
            category: "Économie",
            scene: {
              type: "big-number",
              provenance: "AI_RECONSTRUCTION",
              formattedValue: "119 $",
              contextText: "Pic du baril de Brent",
            },
          }),
        ],
      },
    ];

    const { timelineSpec } = buildTimelineSpecFromManuscripts(manuscripts, {
      "0:seg-e24-1": makeAudioBuffer(3.2),
      "1:seg-e24-2": makeAudioBuffer(3.2),
    });

    for (const timeSec of [1.1, 3.3, 4.8]) {
      const previewCtx = createRecordingCanvasContext();
      const exportCtx = createRecordingCanvasContext();

      const previewRes = renderFrameAtTime(previewCtx.ctx, {
        timeSec,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        stylePreset: "e24-modern",
        showLogo: true,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
      });

      const exportRes = renderFrameAtTime(exportCtx.ctx, {
        timeSec,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        stylePreset: "e24-modern",
        showLogo: true,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
      });

      assert.ok(previewRes && exportRes);
      assert.equal(previewRes.renderSpec.stylePreset, "e24-modern");
      assert.equal(previewRes.renderSpec.transitionDuration, 0.28);
      assert.deepEqual(previewRes.renderSpec, exportRes.renderSpec);
      assert.deepEqual(
        previewCtx.calls,
        exportCtx.calls,
        `Deterministic draw-call parity required at t=${timeSec}s`
      );

      if (timeSec === 3.3) {
        assert.equal(previewRes.transitionState.active, true);
        assert.equal(previewRes.transitionState.kind, "story-wipe");
        assert.ok(
          previewCtx.fillColors.some((c) => c.toUpperCase() === "#FF2944"),
          "Expected E24 #FF2944 transition wipe color"
        );
      }
      if (timeSec === 4.8) {
        assert.ok(
          previewCtx.calls.some((c) => c.includes("Reconstitution visuelle")),
          "Mandatory AI_RECONSTRUCTION badge must render under e24-modern"
        );
      }
    }
  });

  it("4. Invalidates SceneGeometryCache across all graphic templates when switching stylePreset", () => {
    const specs: Array<{ id: string; scene: NewsSceneSpec }> = [
      {
        id: "tpl-d3",
        scene: {
          type: "d3-chart",
          chartKind: "bar",
          provenance: "PUBLIC_DATA",
          title: "Inflation",
          data: [
            { label: "2024", value: 2.3 },
            { label: "2025", value: 1.9 },
          ],
        },
      },
      {
        id: "tpl-wb",
        scene: {
          type: "whiteboard",
          provenance: "ORIGINAL_GRAPHIC",
          headline: "Mécanisme des taux",
          paperStyle: "warm",
          elements: [
            { kind: "box", label: "Coûts", xNorm: 0.25, yNorm: 0.45, wNorm: 0.3, hNorm: 0.14 },
            { kind: "arrow", label: "Impact", xNorm: 0.4, yNorm: 0.45, toXNorm: 0.65, toYNorm: 0.45 },
          ],
        },
      },
      {
        id: "tpl-layer",
        scene: {
          type: "layered-illustration",
          provenance: "ORIGINAL_GRAPHIC",
          title: "Approvisionnement énergétique",
          layers: [
            { id: "l1", shape: "horizon", label: "Offre", xNorm: 0.3, yNorm: 0.55 },
            { id: "l2", shape: "badge", label: "Volatilité", xNorm: 0.65, yNorm: 0.42 },
          ],
        },
      },
      {
        id: "tpl-map",
        scene: {
          type: "offline-map",
          provenance: "PUBLIC_DATA",
          placeName: "Paris",
          location: { lat: 48.8566, lon: 2.3522 },
        },
      },
      {
        id: "tpl-num",
        scene: {
          type: "big-number",
          provenance: "PUBLIC_DATA",
          formattedValue: "4,5 %",
          contextText: "Taux directeur",
        },
      },
      {
        id: "tpl-quote",
        scene: {
          type: "quote",
          provenance: "ORIGINAL_GRAPHIC",
          quote: "La stabilité financière reste prioritaire.",
          speaker: "Christine Lagarde",
          role: "Présidente BCE",
        },
      },
      {
        id: "tpl-kinetic",
        scene: {
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          headline: "Choc énergétique en Europe",
          kicker: "MARCHÉS",
        },
      },
    ];

    const sharedCache = createSceneGeometryCache();
    for (const item of specs) {
      const seg = makeSegment({ id: item.id, scene: item.scene });
      const ctxClassic = createRecordingCanvasContext(1080, 1920);
      const ctxE24 = createRecordingCanvasContext(1080, 1920);

      const classicRenderCtx = buildSceneRenderContext({
        segment: seg,
        segmentId: item.id,
        width: 1080,
        height: 1920,
        timeInSegment: 1.0,
        duration: 3.2,
        isDramatic: false,
        cleanCaption: seg.text || "",
        cache: sharedCache,
        stylePreset: "le-jour-en-clair",
      });
      renderVisualSceneFrame(ctxClassic.ctx, item.scene, classicRenderCtx);

      const e24RenderCtx = buildSceneRenderContext({
        segment: seg,
        segmentId: item.id,
        width: 1080,
        height: 1920,
        timeInSegment: 1.0,
        duration: 3.2,
        isDramatic: false,
        cleanCaption: seg.text || "",
        cache: sharedCache,
        stylePreset: "e24-modern",
      });
      renderVisualSceneFrame(ctxE24.ctx, item.scene, e24RenderCtx);

      assert.notDeepEqual(
        ctxClassic.calls,
        ctxE24.calls,
        `Expected style preset toggle to re-render ${item.scene.type} with updated geometry/colors`
      );
    }
  });

  it("5. Keeps top chrome, bottom-left attribution, and E24 per-line subtitle pills inside safeZone without overlap (9:16 & 16:9)", () => {
    const caption =
      "Les cours du pétrole brut s'envolent au-dessus de 119 dollars le baril avant de se stabiliser en fin de séance.";
    const attrText = formatMediaAttributionText(makeCertifiedImage());

    for (const dims of [
      { width: 1080, height: 1920 },
      { width: 1920, height: 1080 },
    ]) {
      const rec = createRecordingCanvasContext();
      const safeZone = getSafeZoneRect(dims.width, dims.height);

      const chromeHeight = drawBroadcastTvChrome(rec.ctx, {
        safeZone,
        width: dims.width,
        isVertical: dims.height >= dims.width,
        category: "Économie",
        storyNumber: 2,
        sourceDate: "03/12/2026",
        showChannelLogo: true,
        channelLogoUrl: "/brand-logo.svg",
        channelLogoImage: null,
        stylePreset: "e24-modern",
      });
      const topChromeBottomY = safeZone.top + chromeHeight;

      const subtitleBox = drawKineticSubtitles(rec.ctx, {
        text: caption,
        segmentTime: 1.2,
        segmentDuration: 3.2,
        canvasWidth: dims.width,
        canvasHeight: dims.height,
        placement: "bottom",
        stylePreset: "e24-modern",
      });
      assert.ok(subtitleBox, "Expected E24 subtitle bounding box");
      assert.ok(
        subtitleBox.x >= safeZone.left - 0.5,
        `E24 subtitle x (${subtitleBox.x}) inside left safe zone (${safeZone.left})`
      );
      assert.ok(
        subtitleBox.x + subtitleBox.width <= safeZone.right + 0.5,
        `E24 subtitle right (${subtitleBox.x + subtitleBox.width}) inside right safe zone (${safeZone.right})`
      );
      assert.ok(
        subtitleBox.y + subtitleBox.height <= safeZone.bottom + 0.5,
        `E24 subtitle bottom (${subtitleBox.y + subtitleBox.height}) inside bottom safe zone (${safeZone.bottom})`
      );

      rec.ctx.font = `600 ${dims.height >= dims.width ? 18 : 24}px sans-serif`;
      const attrLayout = computeMediaAttributionLayout({
        canvasWidth: dims.width,
        canvasHeight: dims.height,
        textWidth: rec.ctx.measureText(attrText).width,
        subtitleBox,
        subtitlePlacement: "bottom",
        topChromeBottomY,
      });

      assert.ok(attrLayout.x >= safeZone.left, "Attribution x inside left safe zone");
      assert.ok(
        attrLayout.x + attrLayout.width <= safeZone.right,
        "Attribution stays clear of right TikTok safe margin"
      );
      assert.ok(
        attrLayout.y >= topChromeBottomY,
        `Attribution y (${attrLayout.y}) below top chrome (${topChromeBottomY})`
      );
      assert.ok(
        attrLayout.y + attrLayout.height < subtitleBox.y,
        `Attribution bottom (${attrLayout.y + attrLayout.height}) strictly above E24 subtitle top (${subtitleBox.y})`
      );
    }

    assert.equal(editorialStylePresets["e24-modern"].theme.accent.alertRed, "#FF2944");
  });
});
