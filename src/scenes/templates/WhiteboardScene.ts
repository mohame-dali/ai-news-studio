import rough from "roughjs";
import type { Drawable, Options as RoughOptions } from "roughjs/bin/core";
import {
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { wrapCanvasLines } from "../kineticTypography";
import { getSocialSafeZoneGrid } from "../renderSpec";
import type {
  SceneRenderContext,
  SceneTemplateRenderer,
  WhiteboardSceneSpec,
} from "../types";

interface CachedWhiteboardElement {
  kind: WhiteboardSceneSpec["elements"][number]["kind"];
  drawables: Drawable[];
  labelLines: string[];
  labelX: number;
  labelY: number;
  labelMaxWidth: number;
  labelAlign: CanvasTextAlign;
  textColor: string;
}

interface CachedWhiteboardScene {
  paperStyle: "warm" | "grid" | "blueprint";
  headlineLines: string[];
  headlineX: number;
  headlineY: number;
  headlineFontSize: number;
  headlineUnderline: Drawable[];
  labelFontSize: number;
  frameDrawables: Drawable[];
  elements: CachedWhiteboardElement[];
  calloutFrame: Drawable | null;
  calloutLines: string[];
  calloutFontSize: number;
  calloutX: number;
  calloutY: number;
  calloutW: number;
  calloutH: number;
  calloutPadX: number;
  calloutPadY: number;
}

function hashSegmentSeed(segmentId: string, explicitSeed?: number): number {
  if (typeof explicitSeed === "number" && Number.isFinite(explicitSeed)) {
    return Math.max(1, Math.abs(Math.floor(explicitSeed)) || 1);
  }
  let hash = 2166136261;
  for (let i = 0; i < segmentId.length; i++) {
    hash ^= segmentId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
}

function clamp(v: number, min: number, max: number): number {
  const safe = Number.isFinite(v) ? v : min;
  return Math.max(min, Math.min(max, safe));
}

function easeOutBack(t: number): number {
  const c = clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 3);
}

function getPaperPalette(
  paperStyle: "warm" | "grid" | "blueprint",
  stylePreset?: EditorialStylePresetId
) {
  const wb = getEditorialStyleTokens(stylePreset).theme.whiteboard;
  const isE24 = stylePreset === "e24-modern";
  if (paperStyle === "blueprint") {
    return {
      bg: isE24 ? "#151158" : "#0b1f3b",
      bgSecondary: isE24 ? "#2B1FA8" : "#102b52",
      grid: isE24 ? "rgba(197, 185, 255, 0.16)" : "rgba(125, 211, 252, 0.14)",
      inkPrimary: "#FDFAF3",
      inkSecondary: "#C5B9FF",
      inkAccent: isE24 ? "#C5B9FF" : "#38bdf8",
      inkHighlight: isE24 ? "#FF2944" : "#facc15",
      cardFill: isE24 ? "rgba(51, 35, 196, 0.34)" : "rgba(30, 58, 138, 0.34)",
      calloutFill: isE24 ? "rgba(255, 41, 68, 0.18)" : "rgba(250, 204, 21, 0.16)",
    };
  }
  return {
    bg: wb.paperBg,
    bgSecondary: wb.paperSecondary,
    grid: wb.gridLine,
    inkPrimary: wb.inkPrimary,
    inkSecondary: wb.inkSecondary,
    inkAccent: wb.inkAccent,
    inkHighlight: wb.inkHighlight,
    cardFill: isE24 ? "rgba(51, 35, 196, 0.08)" : "rgba(29, 78, 216, 0.08)",
    calloutFill: isE24 ? "rgba(255, 41, 68, 0.12)" : "rgba(217, 119, 6, 0.14)",
  };
}

function buildWhiteboardScene(
  ctx: CanvasRenderingContext2D,
  spec: WhiteboardSceneSpec,
  context: SceneRenderContext
): CachedWhiteboardScene {
  const { width, height, safeZone, isVertical, segmentId, stylePreset } = context;
  const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;
  const paperStyle = spec.paperStyle ?? "grid";
  const palette = getPaperPalette(paperStyle, stylePreset);
  const baseSeed = hashSegmentSeed(segmentId, spec.seed);
  const gen = rough.generator();

  const headlineText = (spec.headline || spec.title || "").trim();
  const headlineFontSize = Math.round(
    clamp(stage.width * (isVertical ? 0.056 : 0.038), 22, 52)
  );
  const labelFontSize = Math.round(
    clamp(stage.width * (isVertical ? 0.036 : 0.024), 14, 30)
  );

  ctx.save();
  ctx.font = `800 ${headlineFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const headlineLines = headlineText
    ? wrapCanvasLines(ctx, headlineText, stage.width * 0.94).slice(0, 2)
    : [];

  const headlineX = stage.left;
  const headlineY = stage.top + 12;
  const headlineBlockH = headlineLines.length * headlineFontSize * 1.2;

  const headlineUnderline: Drawable[] = [];
  if (headlineLines.length > 0) {
    const underlineWidth = Math.min(
      stage.width * 0.88,
      Math.max(...headlineLines.map((l) => ctx.measureText(l).width)) + 16
    );
    const uy = headlineY + headlineBlockH + 4;
    headlineUnderline.push(
      gen.line(headlineX, uy, headlineX + underlineWidth, uy, {
        seed: baseSeed + 3,
        stroke: spec.accentColor || palette.inkHighlight,
        strokeWidth: 4,
        roughness: 1.4,
        bowing: 1.5,
      })
    );
  }

  // Subtle decorative hand-drawn corner frame inside primaryStage
  const frameDrawables: Drawable[] = [
    gen.rectangle(
      stage.left - 8,
      headlineY - 12,
      stage.width + 16,
      stage.bottom - (headlineY - 12),
      {
        seed: baseSeed + 7,
        stroke:
          paperStyle === "blueprint"
            ? "rgba(125, 211, 252, 0.25)"
            : "rgba(51, 65, 85, 0.18)",
        strokeWidth: 1.5,
        roughness: 0.9,
      }
    ),
  ];

  const calloutTerm = spec.callout?.term?.trim() || "";
  const calloutDef = spec.callout?.definition?.trim() || "";
  const hasCallout = Boolean(calloutTerm || calloutDef);
  const calloutFontSize = Math.max(12, Math.round(labelFontSize * 0.84));
  const calloutPadX = Math.round(calloutFontSize * 0.85);
  const calloutPadY = Math.round(calloutFontSize * 0.55);
  const calloutX = stage.left + 4;
  const calloutW = Math.max(100, stage.width - 8);

  let calloutLines: string[] = [];
  let calloutH = 0;
  let calloutY = stage.bottom - 10;
  let calloutFrame: Drawable | null = null;
  if (hasCallout) {
    const combinedCallout = calloutTerm && calloutDef
      ? `${calloutTerm} : ${calloutDef}`
      : calloutTerm || calloutDef;
    ctx.font = `700 ${calloutFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    calloutLines = wrapCanvasLines(ctx, combinedCallout, Math.max(80, calloutW - calloutPadX * 2)).slice(0, 2);
    calloutH = calloutPadY * 2 + Math.max(1, calloutLines.length) * calloutFontSize * 1.26;
    calloutY = stage.bottom - calloutH - 8;
    calloutFrame = gen.rectangle(calloutX, calloutY, calloutW, calloutH, {
      seed: baseSeed + 19,
      stroke: spec.accentColor || palette.inkHighlight,
      strokeWidth: 2.5,
      fill: palette.calloutFill,
      fillStyle: "hachure",
      fillWeight: 1.0,
      hachureGap: 10,
      roughness: 1.2,
    });
  }

  // Sketch plot box below headline (and above optional callout inside primaryStage)
  const sketchTop = headlineY + headlineBlockH + (headlineLines.length > 0 ? 28 : 8);
  const sketchBottom = hasCallout ? calloutY - 12 : stage.bottom - 10;
  const sketchH = Math.max(140, sketchBottom - sketchTop);
  const sketchLeft = stage.left;
  const sketchW = stage.width;

  const rawElements =
    spec.elements.length > 0
      ? spec.elements
      : [
          {
            kind: "callout" as const,
            label: "Point clé",
            xNorm: 0.06,
            yNorm: 0.16,
            wNorm: 0.88,
            hNorm: 0.26,
          },
        ];

  ctx.font = `700 ${labelFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

  const elements: CachedWhiteboardElement[] = rawElements.map((el, idx) => {
    const itemSeed = baseSeed + (idx + 1) * 97;
    const strokeColor = el.color || (el.kind === "callout" ? palette.inkHighlight : palette.inkAccent);

    const wNorm = clamp(el.wNorm ?? (el.kind === "circle" ? 0.26 : 0.42), 0.12, 0.94);
    const hNorm = clamp(el.hNorm ?? 0.18, 0.08, 0.6);
    const w = wNorm * sketchW;
    const h = hNorm * sketchH;
    const x = clamp(
      sketchLeft + clamp(el.xNorm, 0, 0.95) * sketchW,
      sketchLeft + 4,
      sketchLeft + sketchW - w - 4
    );
    const y = clamp(
      sketchTop + clamp(el.yNorm, 0, 0.95) * sketchH,
      sketchTop + 4,
      sketchTop + sketchH - h - 4
    );

    const baseOpts: RoughOptions = {
      seed: itemSeed,
      roughness: 1.45,
      bowing: 1.25,
      stroke: strokeColor,
      strokeWidth: 3.2,
    };

    const drawables: Drawable[] = [];
    let labelAlign: CanvasTextAlign = "center";
    let labelX = x + w / 2;
    let labelY = y + h / 2;
    let labelMaxWidth = Math.max(60, w - 20);

    if (el.kind === "box") {
      drawables.push(
        gen.rectangle(x, y, w, h, {
          ...baseOpts,
          fill: palette.cardFill,
          fillStyle: "hachure",
          fillWeight: 1.2,
          hachureGap: 10,
        })
      );
    } else if (el.kind === "callout") {
      drawables.push(
        gen.rectangle(x, y, w, h, {
          ...baseOpts,
          strokeWidth: 3.6,
          fill: palette.calloutFill,
          fillStyle: "zigzag",
          fillWeight: 1.4,
          hachureGap: 9,
        })
      );
      drawables.push(
        gen.circle(x + 14, y + 14, 10, {
          seed: itemSeed + 5,
          stroke: strokeColor,
          fill: strokeColor,
          fillStyle: "solid",
          roughness: 0.9,
        })
      );
    } else if (el.kind === "circle") {
      const cx = x + w / 2;
      const cy = y + h / 2;
      drawables.push(
        gen.ellipse(cx, cy, w, h, {
          ...baseOpts,
          fill: palette.cardFill,
          fillStyle: "cross-hatch",
          fillWeight: 1.1,
          hachureGap: 11,
        })
      );
      labelMaxWidth = Math.max(56, w * 0.78);
    } else if (el.kind === "arrow") {
      const startX = sketchLeft + clamp(el.xNorm, 0.04, 0.96) * sketchW;
      const startY = sketchTop + clamp(el.yNorm, 0.04, 0.96) * sketchH;
      const endX =
        typeof el.toXNorm === "number"
          ? sketchLeft + clamp(el.toXNorm, 0.04, 0.96) * sketchW
          : clamp(startX + w * 0.85, sketchLeft + 20, sketchLeft + sketchW - 12);
      const endY =
        typeof el.toYNorm === "number"
          ? sketchTop + clamp(el.toYNorm, 0.04, 0.96) * sketchH
          : clamp(startY + h * 0.35, sketchTop + 20, sketchTop + sketchH - 12);

      drawables.push(
        gen.line(startX, startY, endX, endY, {
          ...baseOpts,
          strokeWidth: 3.5,
        })
      );

      const angle = Math.atan2(endY - startY, endX - startX);
      const headLen = Math.max(14, Math.round(sketchW * 0.028));
      const barb1: [number, number] = [
        endX - headLen * Math.cos(angle - Math.PI / 6),
        endY - headLen * Math.sin(angle - Math.PI / 6),
      ];
      const barb2: [number, number] = [
        endX - headLen * Math.cos(angle + Math.PI / 6),
        endY - headLen * Math.sin(angle + Math.PI / 6),
      ];
      drawables.push(
        gen.linearPath([barb1, [endX, endY], barb2], {
          ...baseOpts,
          seed: itemSeed + 11,
          strokeWidth: 3.5,
        })
      );

      labelX = (startX + endX) / 2;
      labelY = Math.min(startY, endY) - labelFontSize * 0.9;
      labelMaxWidth = Math.max(120, Math.abs(endX - startX) + 80);
    } else if (el.kind === "underline") {
      const lineY = y + h * 0.72;
      drawables.push(
        gen.line(x, lineY, x + w, lineY, {
          ...baseOpts,
          strokeWidth: 4.5,
          roughness: 1.6,
        })
      );
      drawables.push(
        gen.line(x + 6, lineY + 7, x + w - 4, lineY + 5, {
          ...baseOpts,
          seed: itemSeed + 19,
          strokeWidth: 2.5,
          roughness: 1.8,
        })
      );
      labelAlign = "left";
      labelX = x + 6;
      labelY = lineY - labelFontSize * 1.1;
      labelMaxWidth = Math.max(80, w - 12);
    }

    const labelLines = el.label
      ? wrapCanvasLines(ctx, el.label, labelMaxWidth).slice(0, 3)
      : [];

    return {
      kind: el.kind,
      drawables,
      labelLines,
      labelX,
      labelY,
      labelMaxWidth,
      labelAlign,
      textColor: palette.inkPrimary,
    };
  });

  ctx.restore();

  return {
    paperStyle,
    headlineLines,
    headlineX,
    headlineY,
    headlineFontSize,
    headlineUnderline,
    labelFontSize,
    frameDrawables,
    elements,
    calloutFrame,
    calloutLines,
    calloutFontSize,
    calloutX,
    calloutY,
    calloutW,
    calloutH,
    calloutPadX,
    calloutPadY,
  };
}

function drawPaperBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  paperStyle: "warm" | "grid" | "blueprint",
  stylePreset?: EditorialStylePresetId
): void {
  const palette = getPaperPalette(paperStyle, stylePreset);

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, palette.bg);
  grad.addColorStop(1, palette.bgSecondary);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const step = Math.max(28, Math.round(width * 0.055));
  ctx.save();
  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;

  if (paperStyle === "warm") {
    // Ruled notebook lines
    for (let y = step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  } else {
    // Grid / Blueprint graph paper
    for (let x = 0; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export const whiteboardRenderer: SceneTemplateRenderer<WhiteboardSceneSpec> = {
  type: "whiteboard",
  label: "Tableau Blanc (Whiteboard)",
  render(ctx, spec, context) {
    const { width, height, progress, cache, segmentId, cleanCaption, stylePreset } = context;
    const paperStyle = spec.paperStyle ?? "grid";
    const palette = getPaperPalette(paperStyle, stylePreset);

    drawPaperBackdrop(ctx, width, height, paperStyle, stylePreset);

    const cacheKey = [
      "whiteboard-v3",
      stylePreset,
      width,
      height,
      segmentId,
      spec.seed ?? "auto",
      paperStyle,
      spec.headline ?? "",
      spec.title ?? "",
      spec.accentColor ?? "",
      spec.callout?.term ?? "",
      spec.callout?.definition ?? "",
      spec.elements.length > 0
        ? spec.elements
            .map(
              (el) =>
                `${el.kind}|${el.label ?? ""}|${el.xNorm}|${el.yNorm}|${el.wNorm ?? ""}|${el.hNorm ?? ""}|${el.toXNorm ?? ""}|${el.toYNorm ?? ""}|${el.color ?? ""}`
            )
            .join(";")
        : cleanCaption.slice(0, 80),
    ].join("::");

    const cached = cache.get(segmentId, cacheKey, () =>
      buildWhiteboardScene(ctx, spec, context)
    );

    const rc = rough.canvas(ctx.canvas);

    // Subtle paper frame
    ctx.save();
    cached.frameDrawables.forEach((d) => rc.draw(d));

    // Headline + sketch underline
    if (cached.headlineLines.length > 0) {
      const headAlpha = easeOutBack(progress / 0.16);
      ctx.save();
      ctx.globalAlpha = headAlpha;
      ctx.fillStyle = palette.inkPrimary;
      ctx.font = `800 ${cached.headlineFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      cached.headlineLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          cached.headlineX,
          cached.headlineY + idx * cached.headlineFontSize * 1.2
        );
      });
      cached.headlineUnderline.forEach((d) => rc.draw(d));
      ctx.restore();
    }

    // Progressive reveal across precomputed Drawables (no per-frame geometry recomputation)
    const count = Math.max(1, cached.elements.length);
    cached.elements.forEach((item, idx) => {
      const startThreshold = (idx / count) * 0.62;
      const reveal = easeOutBack((progress - startThreshold) / 0.24);
      if (reveal <= 0.01) return;

      ctx.save();
      ctx.globalAlpha = reveal;
      const liftY = (1 - reveal) * 14;
      if (liftY !== 0) {
        ctx.translate(0, liftY);
      }

      item.drawables.forEach((drawable) => rc.draw(drawable));

      if (item.labelLines.length > 0) {
        ctx.fillStyle = item.textColor;
        ctx.font = `700 ${cached.labelFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.textAlign = item.labelAlign;
        ctx.textBaseline = "middle";

        const lineH = cached.labelFontSize * 1.24;
        const totalH = item.labelLines.length * lineH;
        const startTextY = item.labelY - totalH / 2 + lineH / 2;

        item.labelLines.forEach((lineText, lineIdx) => {
          ctx.fillText(
            lineText,
            item.labelX,
            startTextY + lineIdx * lineH,
            item.labelMaxWidth
          );
        });
      }

      ctx.restore();
    });

    // Optional micro-context term callout card inside safeZone
    if (cached.calloutFrame && cached.calloutLines.length > 0) {
      const calloutReveal = easeOutBack((progress - 0.14) / 0.24);
      if (calloutReveal > 0.01) {
        ctx.save();
        ctx.globalAlpha = calloutReveal;
        rc.draw(cached.calloutFrame);
        ctx.fillStyle = palette.inkPrimary;
        ctx.font = `700 ${cached.calloutFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        cached.calloutLines.forEach((lineText, idx) => {
          ctx.fillText(
            lineText,
            cached.calloutX + cached.calloutPadX,
            cached.calloutY + cached.calloutPadY + idx * cached.calloutFontSize * 1.26,
            cached.calloutW - cached.calloutPadX * 2
          );
        });
        ctx.restore();
      }
    }

    ctx.restore();
  },
};
