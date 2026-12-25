/**
 * AI News Studio — Vox Explainer Modes, Wiring & Invariant Regression Tests
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { suggestVoxModeForStory } from "@/lib/scriptEngine/newsroomStyleRules";
import {
  voxClassicTokens,
  voxModernTokens,
  quantizeGraphicTime,
  isVoxStylePreset,
  resolveVoxGraphicProgress,
} from "@/scenes/vox/voxTokens";
import { drawVoxDocumentCard, isHighlightSpanGrounded } from "@/scenes/vox/voxDocumentCard";
import { drawVoxCutoutPhoto } from "@/scenes/vox/voxCutoutPhoto";
import { drawVoxLowerThird } from "@/scenes/vox/voxLowerThird";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { createSceneGeometryCache } from "@/scenes/registry";
import { getSocialSafeZoneGrid } from "@/scenes/renderSpec";
import { editorialStylePresets } from "@/config/motionConfig";
import type { ProcessedManuscript } from "@/types";

function createRecordingCtx() {
  const ops: string[] = [];
  const drawnTexts: string[] = [];
  let imageDrawCount = 0;
  let fillStyle: unknown = "#000000";
  let strokeStyle: unknown = "#000000";
  const makeGrad = () => ({ addColorStop: () => {} });
  const ctx = {
    get fillStyle() { return fillStyle; },
    set fillStyle(v: unknown) { fillStyle = v; ops.push(`fillStyle:${String(v)}`); },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: unknown) { strokeStyle = v; },
    font: "16px sans-serif",
    lineWidth: 1,
    lineJoin: "miter",
    lineCap: "butt",
    textAlign: "left",
    textBaseline: "top",
    globalAlpha: 1,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: () => { ops.push("save"); },
    restore: () => { ops.push("restore"); },
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => { ops.push("fill"); },
    stroke: () => { ops.push("stroke"); },
    translate: (x: number, y: number) => { ops.push(`translate:${x.toFixed(1)},${y.toFixed(1)}`); },
    rotate: (r: number) => { ops.push(`rotate:${r.toFixed(4)}`); },
    scale: (sx: number, sy: number) => { ops.push(`scale:${sx.toFixed(4)},${sy.toFixed(4)}`); },
    fillRect: (x: number, y: number, w: number, h: number) => {
      ops.push(`fillRect:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}`);
    },
    strokeRect: () => {},
    clearRect: () => {},
    setLineDash: () => {},
    createLinearGradient: makeGrad,
    createRadialGradient: makeGrad,
    measureText: (t: string) => ({ width: t.length * 8.5 }),
    fillText: (t: string) => { drawnTexts.push(t); ops.push(`text:${t}`); },
    strokeText: () => {},
    drawImage: () => { imageDrawCount += 1; ops.push("drawImage"); },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, ops, drawnTexts, getImageDrawCount: () => imageDrawCount };
}

test("Vox Explainer Modes — suggestVoxModeForStory rule validation", () => {
  const crimeResult = suggestVoxModeForStory(
    "Faits divers : violent accident sur le périphérique",
    "Un dramatique accident s'est produit ce matin sans analyse ni profondeur.",
    "France"
  );
  assert.equal(crimeResult, null);

  const explainerResult = suggestVoxModeForStory(
    "Pourquoi l'inflation énergétique pèse sur le pouvoir d'achat en France",
    "Une étude détaillée de l'Insee montre que selon les secteurs, la hausse atteint 14% en 2024. Analyse des mécanismes macroéconomiques.",
    "Économie"
  );
  assert.ok(explainerResult === "vox_classic" || explainerResult === "vox_modern");
});

test("Vox Explainer Modes — token & stepping invariants", () => {
  assert.ok(editorialStylePresets["vox_classic"]);
  assert.ok(editorialStylePresets["vox_modern"]);
  assert.equal(isVoxStylePreset("vox_classic"), true);
  assert.equal(isVoxStylePreset("vox_modern"), true);
  assert.equal(isVoxStylePreset("e24-modern"), false);

  assert.equal(voxClassicTokens.subtitle.fontFamily.includes("Georgia"), true);
  assert.equal(voxModernTokens.subtitle.uppercase, true);

  const t = 1.27;
  const quantized = quantizeGraphicTime(t, 12);
  assert.equal(quantized, Math.floor(t * 12) / 12);
  assert.equal(quantizeGraphicTime(t, 0), t);

  // vox_classic steps graphic overlays at 12 fps (two times in same 1/12s bucket match)
  const gA = resolveVoxGraphicProgress(1.01, 5, "vox_classic");
  const gB = resolveVoxGraphicProgress(1.07, 5, "vox_classic");
  assert.equal(gA, gB);

  // vox_modern never steps (two close times differ)
  const mA = resolveVoxGraphicProgress(1.01, 5, "vox_modern");
  const mB = resolveVoxGraphicProgress(1.07, 5, "vox_modern");
  assert.notEqual(mA, mB);
});

test("Vox Explainer Modes — deterministic seek parity & ungrounded highlight rejection", () => {
  const exactExcerpt = "L'indice des prix à la consommation a progressé de 2,3 % sur un an selon l'Insee.";
  assert.equal(isHighlightSpanGrounded("progressé de 2,3 %", exactExcerpt, exactExcerpt), true);
  assert.equal(isHighlightSpanGrounded("chiffre inventé", exactExcerpt, exactExcerpt), false);
  // Present in drifted excerpt, absent from Pass 1 exactExcerpt => rejected
  assert.equal(
    isHighlightSpanGrounded("hausse record", "Une hausse record selon le rapport.", exactExcerpt),
    false
  );

  // Zero Math.random across all src/scenes/vox/*.ts modules
  const voxDir = path.resolve("src/scenes/vox");
  for (const file of fs.readdirSync(voxDir)) {
    if (!file.endsWith(".ts")) continue;
    const content = fs.readFileSync(path.join(voxDir, file), "utf8");
    assert.equal(/Math\.random\s*\(/.test(content), false, `Math.random found in ${file}`);
  }

  // Pure function parity
  const q1 = quantizeGraphicTime(2.456, 12);
  const q2 = quantizeGraphicTime(2.456, 12);
  assert.equal(q1, q2);
});

test("Vox Explainer Modes — non-test wiring of all scenes/vox modules", () => {
  const renderFrameSrc = fs.readFileSync(path.resolve("src/scenes/renderFrameAtTime.ts"), "utf8");
  const registrySrc = fs.readFileSync(path.resolve("src/scenes/registry.ts"), "utf8");
  const docCardSrc = fs.readFileSync(path.resolve("src/scenes/vox/voxDocumentCard.ts"), "utf8");
  const motionConfigSrc = fs.readFileSync(path.resolve("src/config/motionConfig.ts"), "utf8");

  assert.match(motionConfigSrc, /scenes\/vox\/voxTokens/);
  assert.match(registrySrc, /vox\/voxTextures/);
  assert.match(renderFrameSrc, /scenes\/vox\/voxTokens/);
  assert.match(renderFrameSrc, /scenes\/vox\/voxTextures/);
  assert.match(renderFrameSrc, /scenes\/vox\/voxDocumentCard/);
  assert.match(renderFrameSrc, /scenes\/vox\/voxCutoutPhoto/);
  assert.match(docCardSrc, /highlighterSweep/);
});

test("Vox Explainer Modes — 9:16 & 16:9 safe zones, P0-A cutout guard & renderFrameAtTime wiring", () => {
  const viewports = [
    { name: "9:16", width: 1080, height: 1920, layout: "broadcast-split" as const },
    { name: "9:16-classic", width: 1080, height: 1920, layout: "classic-bottom" as const },
    { name: "16:9", width: 1920, height: 1080, layout: "classic-bottom" as const },
  ];

  const sampleManuscript: ProcessedManuscript = {
    meta: {
      title: "Comprendre l'évolution des prix de l'énergie en France",
      pubdate: "2026-12-20T09:00:00Z",
      sources: [{ name: "Insee" }],
      editorialIntelligence: {
        reasoning: {
          traceableFacts: [
            {
              id: "f1",
              fact: "L'indice des prix à la consommation a progressé de 2,3 % sur un an selon l'Insee.",
            },
          ],
        },
      },
    } as ProcessedManuscript["meta"],
    segments: [
      {
        id: "seg-vox-1",
        text: "Selon l'Insee, les prix ont progressé de 2,3 % sur un an.",
        category: "Économie",
        mood: "neutral",
        graphicMode: "none",
        directorCue: {
          pressCard: {
            publisher: "Insee",
            dateLabel: "20 décembre 2026",
            headline: "Inflation énergétique annuelle",
            excerpt: "L'indice des prix à la consommation a progressé de 2,3 % sur un an selon l'Insee.",
            highlightWords: ["progressé de 2,3 %"],
          },
        },
      },
    ],
    media: [],
  } as unknown as ProcessedManuscript;

  const timelineSpec = {
    totalDuration: 6,
    fps: 30,
    segments: [{ id: "seg-vox-1", start: 0, end: 6 }],
    audioCues: [{ tabIndex: 0, segmentIndex: 0, segmentId: "seg-vox-1", start: 0, end: 6 }],
  };

  for (const presetId of ["vox_classic", "vox_modern"] as const) {
    for (const vp of viewports) {
      const grid = getSocialSafeZoneGrid(vp.width, vp.height);

      // Card bounds stay strictly above caption band
      const recCard = createRecordingCtx();
      const docBounds = drawVoxDocumentCard({
        ctx: recCard.ctx,
        width: vp.width,
        height: vp.height,
        headline: "Inflation énergétique",
        excerpt: "L'indice a progressé de 2,3 % sur un an.",
        exactExcerpt: "L'indice a progressé de 2,3 % sur un an.",
        highlightSpan: "progressé de 2,3 %",
        progress: 0.5,
        presetId,
      });
      assert.equal(docBounds.highlightApplied, true);
      assert.ok(
        docBounds.bottom <= grid.subtitleZone.top,
        `Document card overlapped subtitleZone in ${presetId} ${vp.name}`
      );

      // Cutout refuses unvalidated media (P0-A) and preserves attribution when validated
      const mockImg = { complete: true, naturalWidth: 1600, naturalHeight: 900 } as HTMLImageElement;
      const recBlocked = createRecordingCtx();
      const blockedCutout = drawVoxCutoutPhoto({
        ctx: recBlocked.ctx,
        width: vp.width,
        height: vp.height,
        image: mockImg,
        caption: "Photo d'archive vérifiée",
        attributionText: "Wikimedia Commons",
        license: "CC BY 4.0",
        licenseValidated: false,
        progress: 0.4,
        presetId,
      });
      assert.equal(blockedCutout.drewImage, false);
      assert.equal(recBlocked.getImageDrawCount(), 0);
      assert.ok(blockedCutout.bottom <= grid.subtitleZone.top);

      const recValid = createRecordingCtx();
      const validCutout = drawVoxCutoutPhoto({
        ctx: recValid.ctx,
        width: vp.width,
        height: vp.height,
        image: mockImg,
        caption: "Photo d'archive vérifiée",
        attributionText: "Wikimedia Commons",
        license: "CC BY 4.0",
        licenseValidated: true,
        progress: 0.4,
        cameraProgress: 0.43,
        presetId,
      });
      assert.equal(validCutout.drewImage, true);
      assert.equal(recValid.getImageDrawCount(), 1);
      assert.match(validCutout.attributionDisplayed, /CC BY 4\.0/);

      // Full renderFrameAtTime determinism & Vox background parity
      const cacheA = createSceneGeometryCache();
      const cacheB = createSceneGeometryCache();
      const rA = createRecordingCtx();
      const rB = createRecordingCtx();
      const resA = renderFrameAtTime(rA.ctx, {
        timeSec: 2.1,
        manuscripts: [sampleManuscript],
        timelineSpec,
        width: vp.width,
        height: vp.height,
        stylePreset: presetId,
        editorialLayoutMode: vp.layout,
        sceneCache: cacheA,
        syncVideoElementTime: false,
      });
      const resB = renderFrameAtTime(rB.ctx, {
        timeSec: 2.1,
        manuscripts: [sampleManuscript],
        timelineSpec,
        width: vp.width,
        height: vp.height,
        stylePreset: presetId,
        editorialLayoutMode: vp.layout,
        sceneCache: cacheB,
        syncVideoElementTime: false,
      });
      assert.ok(resA && resB);
      assert.deepEqual(rA.ops, rB.ops, `Non-deterministic frame in ${presetId} ${vp.name}`);
      // Document card rendered (not bare flat #0F172A empty screen)
      assert.ok(
        rA.drawnTexts.some((t) => t.includes("DOCUMENT ·")),
        `Expected Vox document card in ${presetId} ${vp.name}, saw: ${rA.drawnTexts.slice(0, 8).join(" | ")}`
      );
    }
  }
});

test("Vox Explainer Modes — French lower-third safe-zone containment & localized disclosure badge", () => {
  assert.equal(voxModernTokens.theme.disclosureBadge.text, "Vérifié & sourcé");

  // Empty title returns invisible empty bounds
  const emptyRec = createRecordingCtx();
  const emptyBounds = drawVoxLowerThird({
    ctx: emptyRec.ctx,
    width: 1080,
    height: 1920,
    title: "   ",
    progress: 0.5,
    presetId: "vox_modern",
  });
  assert.equal(emptyBounds.visible, false);

  for (const presetId of ["vox_classic", "vox_modern"] as const) {
    for (const vp of [
      { width: 1080, height: 1920, label: "9:16" },
      { width: 1920, height: 1080, label: "16:9" },
    ]) {
      const grid = getSocialSafeZoneGrid(vp.width, vp.height);
      const recA = createRecordingCtx();
      const recB = createRecordingCtx();
      const args = {
        width: vp.width,
        height: vp.height,
        title: "Claire Martin",
        subtitle: "Économiste — Observatoire des prix",
        kicker: "Analyse",
        progress: 0.45,
        presetId,
      };
      const bA = drawVoxLowerThird({ ctx: recA.ctx, ...args });
      const bB = drawVoxLowerThird({ ctx: recB.ctx, ...args });
      assert.equal(bA.visible, true);
      assert.ok(
        bA.bottom <= grid.subtitleZone.top,
        `Lower-third overlapped subtitleZone in ${presetId} ${vp.label}`
      );
      assert.deepEqual(bA, bB, `Non-deterministic lower-third bounds in ${presetId} ${vp.label}`);
      assert.deepEqual(recA.ops, recB.ops, `Non-deterministic lower-third in ${presetId} ${vp.label}`);
      assert.ok(recA.drawnTexts.some((t) => t.includes("ANALYSE")));
    }
  }
});

