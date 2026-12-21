import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeBroadcastSplitAttributionRect,
  renderFrameAtTime,
  resolveBroadcastSplitTier1Mode,
} from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  getBroadcastSplitGrid,
  getKeyStatFlashcardRect,
} from "@/scenes/renderSpec";
import { createSceneGeometryCache } from "@/scenes/registry";
import {
  computeFramedAttributionPillRect,
  truncateAttributionText,
} from "@/scenes/templates/framedMediaOverlay";
import { resolveGeoPairFromText } from "@/lib/visualExtractors";
import {
  buildDraftFilename,
  buildExportFilenameSlug,
  shouldResetEditionSwitchState,
  shouldResetModalMetadata,
} from "@/lib/exportBlockers";
import { offlineMapRenderer } from "@/scenes/templates/OfflineMapScene";
import { layeredIllustrationRenderer } from "@/scenes/templates/LayeredIllustrationScene";
import { motionConfig } from "@/config/motionConfig";
import type { ProcessedManuscript, SegmentType } from "@/types";

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number }
): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeFakeImage(w: number, h: number): HTMLImageElement {
  return {
    naturalWidth: w,
    naturalHeight: h,
    width: w,
    height: h,
    complete: true,
  } as unknown as HTMLImageElement;
}

function makeRecordingCanvas(width: number, height: number) {
  const ops: string[] = [];
  const texts: string[] = [];
  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];

  const grad = { addColorStop: () => {} };
  const ctx = {
    canvas: { width, height },
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    direction: "ltr",
    globalAlpha: 1,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: () => ops.push("save"),
    restore: () => ops.push("restore"),
    beginPath: () => ops.push("beginPath"),
    closePath: () => ops.push("closePath"),
    moveTo: (x: number, y: number) => ops.push(`moveTo:${x.toFixed(1)},${y.toFixed(1)}`),
    lineTo: (x: number, y: number) => ops.push(`lineTo:${x.toFixed(1)},${y.toFixed(1)}`),
    quadraticCurveTo: () => ops.push("quadraticCurveTo"),
    bezierCurveTo: () => ops.push("bezierCurveTo"),
    arc: () => ops.push("arc"),
    arcTo: () => ops.push("arcTo"),
    rect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
      ops.push(`rect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    roundRect: (x: number, y: number, w: number, h: number, r?: number) => {
      rects.push({ x, y, w, h });
      ops.push(
        `roundRect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)},${String(r ?? 0)}`
      );
    },
    clip: () => ops.push("clip"),
    fill: () => ops.push("fill"),
    stroke: () => ops.push("stroke"),
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
      ops.push(`fillRect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h });
      ops.push(`strokeRect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    clearRect: () => ops.push("clearRect"),
    translate: (x: number, y: number) => ops.push(`translate:${x.toFixed(1)},${y.toFixed(1)}`),
    scale: (x: number, y: number) => ops.push(`scale:${x.toFixed(2)},${y.toFixed(2)}`),
    rotate: () => ops.push("rotate"),
    setLineDash: () => {},
    measureText: (txt: string) => ({ width: txt.length * 8.5 }),
    fillText: (txt: string, x: number, y: number) => {
      texts.push(txt);
      ops.push(`fillText:${txt}@${x.toFixed(1)},${y.toFixed(1)}`);
    },
    strokeText: (txt: string) => {
      ops.push(`strokeText:${txt}`);
    },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    drawImage: () => ops.push("drawImage"),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, ops, texts, rects };
}

describe("LOT-3 — Visual, Geo-Routing, Attribution, Safe-Zone, Modal CSS & Edition-Switch Resets", () => {
  it("Task 1: broadcast-split Tier 1 skips forced France map on economy/telecom stories and renders deterministic fallback (P0-C)", () => {
    assert.equal(
      resolveBroadcastSplitTier1Mode({
        resolvedSceneType: "big-number",
        storyArchetype: "ECONOMY_MARKETS",
        hasVerifiedGeoAnchor: false,
        hasDocumentaryMedia: false,
      }),
      "scene"
    );
    assert.equal(
      resolveBroadcastSplitTier1Mode({
        resolvedSceneType: null,
        storyArchetype: "ECONOMY_MARKETS",
        hasVerifiedGeoAnchor: true,
        hasDocumentaryMedia: true,
      }),
      "media"
    );
    assert.equal(
      resolveBroadcastSplitTier1Mode({
        resolvedSceneType: null,
        storyArchetype: "ECONOMY_MARKETS",
        hasVerifiedGeoAnchor: false,
        hasDocumentaryMedia: false,
      }),
      "editorial-card"
    );
    assert.equal(
      resolveBroadcastSplitTier1Mode({
        resolvedSceneType: null,
        storyArchetype: "GEO_INCIDENT",
        hasVerifiedGeoAnchor: true,
        hasDocumentaryMedia: false,
      }),
      "map"
    );

    const seg: SegmentType = {
      id: "lot3-econ-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      category: "Économie",
      storyNumber: 1,
      text: "Bouygues Telecom, Iliad et Orange signent un accord engageant en vue de la vente de SFR.",
      start: 0,
      end: 8,
    };

    const manuscript: ProcessedManuscript = {
      meta: {
        title: "Vente de SFR : accord engageant entre opérateurs télécoms",
        pubdate: "2026-12-18T09:00:00Z",
        broadcastStyle: "TOP_5_24H",
        visualPlan: {
          storyArchetype: "ECONOMY_MARKETS",
          requiredEntities: [],
          mediaBudget: { photoCount: 0, graphicCount: 1 },
          beats: [],
        } as unknown as ProcessedManuscript["meta"]["visualPlan"],
      },
      segments: [seg],
      media: [],
    };

    const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
    const recA = makeRecordingCanvas(1080, 1920);
    const recB = makeRecordingCanvas(1080, 1920);

    const resA = renderFrameAtTime(recA.ctx, {
      timeSec: 2.0,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    const resB = renderFrameAtTime(recB.ctx, {
      timeSec: 2.0,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });

    assert.ok(resA && resB);
    assert.deepEqual(recA.ops, recB.ops, "Tier 1 fallback must be strictly deterministic (P0-C)");
    assert.ok(recA.texts.length > 0, "Tier 1 fallback must render non-empty editorial content");
    assert.equal(
      recA.texts.some((t) => /48[.,]86°\s*N/.test(t) || t === "FRANCE"),
      false,
      "Non-geo economy/telecom story must never fall back to the forced France (48.8566, 2.3522) map"
    );
  });

  it("Task 2: BILATERAL_OR_ROUTE_CUE_RE rejects generic 'et'/'accord' and prevents false FRANCE -> PÉKIN/CHINE route", () => {
    const headline =
      'Bouygues Telecom, Iliad, Orange et Altice signent un "accord engageant" en vue de la vente de SFR, toujours soumise à autorisation';
    const pair = resolveGeoPairFromText({
      text: `${headline}. Un fournisseur chinois est évoqué en Chine pour des équipements réseau.`,
      facts: [
        {
          id: "f1",
          fact: "En France, les opérateurs signent un accord engageant et mentionnent la Chine dans un contexte de chaîne d'approvisionnement.",
        },
      ],
      category: "Économie",
    });

    assert.equal(
      pair?.secondary,
      undefined,
      `Expected no bilateral route on telecom headline with incidental Chine/accord/et, got ${pair?.secondary?.placeName}`
    );

    // Explicit bilateral / route cues must still work
    const explicitRoute = resolveGeoPairFromText({
      text: "Nouvel accord ferroviaire entre Paris et Berlin sur la ligne à grande vitesse.",
      facts: [{ id: "f2", fact: "L'axe Paris - Berlin renforce le corridor européen." }],
    });
    assert.ok(explicitRoute?.secondary);
    assert.equal(explicitRoute.primary.placeName, "Paris");
    assert.match(explicitRoute.secondary.placeName, /^Berlin\b/);
  });

  it("Task 3: keeps attribution pills strictly disjoint, single-owned in broadcast-split, and truncates on word boundaries keeping license tags", () => {
    const splitGrid = getBroadcastSplitGrid(1080, 1920);
    const lv = splitGrid.lowerViewportZone;
    const keyStatRect = getKeyStatFlashcardRect(1080, 1920, "broadcast-split");

    const attrRect = computeBroadcastSplitAttributionRect({
      textWidth: 640,
      fontSize: 18,
      pos: splitGrid.attributionPos,
      viewport: lv,
      avoidRects: [
        {
          left: keyStatRect.x,
          top: keyStatRect.y,
          right: keyStatRect.right,
          bottom: keyStatRect.bottom,
        },
      ],
    });
    assert.ok(attrRect.bottom <= lv.bottom - 8, "Attribution pill must stay inside lowerViewportZone.bottom");
    assert.ok(attrRect.left >= lv.left + 12, "Attribution pill must stay inside lowerViewportZone.left");
    assert.ok(attrRect.right <= lv.right - 16, "Attribution pill must stay inside lowerViewportZone.right");
    assert.equal(
      rectsOverlap(attrRect, {
        left: keyStatRect.x,
        top: keyStatRect.y,
        right: keyStatRect.right,
        bottom: keyStatRect.bottom,
      }),
      false,
      "Attribution pill must not overlap keyStatRect"
    );

    // Even when forced directly over an obstacle, it nudges into a disjoint rect
    const forcedOverlapRect = computeBroadcastSplitAttributionRect({
      textWidth: 420,
      fontSize: 18,
      pos: { x: 200, y: 1500 },
      viewport: lv,
      avoidRects: [{ left: 180, top: 1475, right: 660, bottom: 1545 }],
    });
    assert.equal(
      rectsOverlap(forcedOverlapRect, { left: 180, top: 1475, right: 660, bottom: 1545 }),
      false,
      "Attribution pill must resolve overlap against avoidRects"
    );

    // Framed overlay pill bounds strictly stay inside stage
    const framedBounds = computeFramedAttributionPillRect({
      frame: { x: 100, y: 320, width: 520, height: 340 },
      stage: { left: 86, top: 300, right: 918, bottom: 1480, width: 832, height: 1180 },
      topBound: 308,
      bottomBound: 1468,
      pillH: 30,
      maxAttrW: 420,
      isLeaderPortrait: false,
    });
    assert.ok(framedBounds.y >= 308 && framedBounds.y + 30 <= 1468);
    assert.ok(framedBounds.x >= 86 && framedBounds.x + framedBounds.maxWidth <= 918);

    // Word-boundary truncation preserves license tag
    const longParen =
      "Wikimedia Commons • Ministère de l'Économie et des Finances Archive Photographique Nationale (CC BY 4.0)";
    const truncParen = truncateAttributionText(longParen, 52);
    assert.ok(truncParen.length <= 52, `Expected <= 52 chars, got ${truncParen.length}: "${truncParen}"`);
    assert.ok(truncParen.endsWith("(CC BY 4.0)"), `Expected license tag intact, got "${truncParen}"`);
    assert.ok(!truncParen.includes("Photographiqu…"), "Must not slice mid-word");

    const longBullet =
      "Archive Internationale des Télécommunications et des Réseaux Européens · CC BY-SA 4.0";
    const truncBullet = truncateAttributionText(longBullet, 50);
    assert.ok(truncBullet.length <= 50);
    assert.ok(truncBullet.endsWith("· CC BY-SA 4.0"), `Expected bullet license intact, got "${truncBullet}"`);

    // Suppress attribution pill inside OfflineMapScene and LayeredIllustrationScene when flagged
    const fakeImg = makeFakeImage(1280, 720);
    const mapRec = makeRecordingCanvas(1080, 1920);
    const seg: SegmentType = {
      id: "lot3-attr-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      category: "Monde",
      text: "À Paris, réunion internationale.",
      start: 0,
      end: 8,
    };
    offlineMapRenderer.render(
      mapRec.ctx,
      {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 48.8566, lon: 2.3522, zoomStart: 5.5 },
        placeName: "Paris",
        countryCode: "FR",
        regionFocus: "france",
        mediaAttribution: "UniqueTestCredit123",
        mediaLicense: "CC BY 4.0",
      },
      {
        segmentId: "lot3-map",
        segment: seg,
        width: 1080,
        height: 1920,
        isVertical: true,
        currentTime: 2,
        segmentTime: 2,
        segmentDuration: 8,
        progress: 0.25,
        cleanCaption: seg.text,
        words: [],
        motionPreset: "Actu",
        stylePreset: "e24-modern",
        safeZone: { left: 86, top: 96, right: 918, bottom: 1740, width: 832, height: 1644 },
        isDramatic: false,
        cache: createSceneGeometryCache(),
        backgroundImage: fakeImg,
        suppressAttributionPill: true,
      }
    );
    assert.equal(
      mapRec.texts.some((t) => t.includes("UniqueTestCredit123")),
      false,
      "OfflineMapScene must suppress its internal attribution pill when suppressAttributionPill is true"
    );

    const layeredRec = makeRecordingCanvas(1080, 1920);
    layeredIllustrationRenderer.render(
      layeredRec.ctx,
      {
        type: "layered-illustration",
        provenance: "DOCUMENTARY_MEDIA",
        title: "Télécoms",
        subtitle: "Analyse",
        mediaUrl: "https://example.org/photo.jpg",
        mediaAttribution: "UniqueLayeredCredit456",
        mediaLicense: "CC BY 4.0",
        layers: [{ id: "bg", shape: "sky", xNorm: 0.5, yNorm: 0.25, scale: 1 }],
      },
      {
        segmentId: "lot3-layered",
        segment: seg,
        width: 1080,
        height: 1920,
        isVertical: true,
        currentTime: 2,
        segmentTime: 2,
        segmentDuration: 8,
        progress: 0.25,
        cleanCaption: seg.text,
        words: [],
        motionPreset: "Actu",
        stylePreset: "e24-modern",
        safeZone: { left: 86, top: 96, right: 918, bottom: 1740, width: 832, height: 1644 },
        isDramatic: false,
        cache: createSceneGeometryCache(),
        backgroundImage: fakeImg,
        suppressAttributionPill: true,
      }
    );
    assert.equal(
      layeredRec.texts.some((t) => t.includes("UniqueLayeredCredit456")),
      false,
      "LayeredIllustrationScene must suppress its internal attribution pill when suppressAttributionPill is true"
    );
  });

  it("Task 4: portrait 9:16 broadcast-split subtitleZone honors safeZones.rightPercent = 15% (xMax <= 918 on 1080px)", () => {
    const splitGrid = getBroadcastSplitGrid(1080, 1920);
    const maxExpectedRight = Math.round(1080 * (1 - motionConfig.safeZones.rightPercent / 100));
    assert.equal(maxExpectedRight, 918);
    assert.ok(
      splitGrid.subtitleZone.right <= 918,
      `Expected subtitleZone.right <= 918, got ${splitGrid.subtitleZone.right}`
    );
    assert.ok(
      1080 - splitGrid.subtitleZone.right >= 162,
      "Right margin must be >= 162px (15% of 1080px)"
    );
    // lowerViewportZone width stays 960px per P4.1 contract (intentional asymmetry documented)
    assert.equal(splitGrid.lowerViewportZone.width, 960);
  });

  it("Task 5: buildExportFilenameSlug truncates on word/hyphen boundaries and reserves space for _BROUILLON", () => {
    const longHeadline =
      'Bouygues Telecom, Iliad, Orange et Altice signent un "accord engageant" en vue de la vente de SFR';
    const prodSlug = buildExportFilenameSlug({ leadHeadline: longHeadline, storyCount: 1 });
    assert.ok(prodSlug.length <= 72, `Expected prod slug <= 72, got ${prodSlug.length}`);
    assert.ok(!prodSlug.endsWith("-en-v"), `Must not cut mid-word: ${prodSlug}`);
    assert.ok(
      "bouygues-telecom-iliad-orange-et-altice-signent-un-accord-engageant-en-vue-de-la-vente-de-sfr"
        .split("-")
        .includes(prodSlug.split("-").pop()!),
      `Last token must be a complete word in "${prodSlug}"`
    );

    const draftSlug = buildExportFilenameSlug({
      leadHeadline: longHeadline,
      storyCount: 1,
      isDraft: true,
    });
    const draftFilename = buildDraftFilename(draftSlug, "mp4");
    const baseWithoutExt = draftFilename.replace(/\.mp4$/, "");
    assert.ok(baseWithoutExt.endsWith("_BROUILLON"));
    assert.ok(
      baseWithoutExt.length <= 72,
      `Draft base "${baseWithoutExt}" exceeded 72 chars (${baseWithoutExt.length})`
    );
    assert.ok(
      "bouygues-telecom-iliad-orange-et-altice-signent-un-accord-engageant-en-vue-de-la-vente-de-sfr"
        .split("-")
        .includes(draftSlug.split("-").pop()!),
      `Draft last token must be a complete word in "${draftSlug}"`
    );

    const modalSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/Preview/DownloadModal.tsx"),
      "utf8"
    );
    const radioClassMatches = modalSrc.match(/className="w-full !mr-0 flex items-start/g) || [];
    assert.ok(
      radioClassMatches.length >= 2,
      "Both production and draft <Radio> cards must have uniform w-full !mr-0 flex items-start classes"
    );
  });

  it("Task 6: cross-edition state resets for DownloadModal tiktokMetadata and EditPage targetId switches", () => {
    assert.equal(
      shouldResetModalMetadata({
        prevGenerationId: "ed-1",
        nextGenerationId: "ed-2",
        prevOpen: true,
        nextOpen: true,
      }),
      true
    );
    assert.equal(
      shouldResetModalMetadata({
        prevGenerationId: "ed-1",
        nextGenerationId: "ed-2",
        prevOpen: false,
        nextOpen: true,
      }),
      true
    );
    assert.equal(
      shouldResetModalMetadata({
        prevGenerationId: "ed-1",
        nextGenerationId: "ed-1",
        prevOpen: false,
        nextOpen: true,
      }),
      false
    );

    assert.equal(shouldResetEditionSwitchState("ed-1", "ed-2"), true);
    assert.equal(shouldResetEditionSwitchState("ed-1", "ed-1"), false);
    assert.equal(shouldResetEditionSwitchState(null, "ed-1"), false);

    const editPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/EditPage.tsx"),
      "utf8"
    );
    assert.match(editPageSrc, /shouldResetEditionSwitchState\(loadedTargetIdRef\.current,\s*targetId\)/);
    assert.match(editPageSrc, /flushPendingSave\(\);/);
    assert.match(editPageSrc, /combinedGenAbortRef\.current\?\.abort\(\);/);
    assert.match(editPageSrc, /setRevocationNotice\(null\);/);
    assert.match(editPageSrc, /setCombinedCancelNotice\(null\);/);
    assert.match(editPageSrc, /setEditTheme\(false\);/);
  });
});
