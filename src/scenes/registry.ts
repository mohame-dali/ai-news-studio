import {
  formatFrenchNumber,
  getSafeZoneRect,
  motionConfig,
} from "@/config/motionConfig";
import type { NewsSceneSpec, SegmentType } from "@/types";
import {
  drawKineticHeadlineStage,
  drawProvenanceDisclosureBadge,
  wrapCanvasLines,
} from "./kineticTypography";
import type {
  ActuDirectSceneSpec,
  BigNumberSceneSpec,
  D3ChartSceneSpec,
  KineticTypeSceneSpec,
  LayeredIllustrationSceneSpec,
  OfflineMapSceneSpec,
  QuoteSceneSpec,
  SceneGeometryCache,
  SceneRenderContext,
  SceneTemplateRenderer,
  SceneTemplateType,
  WhiteboardSceneSpec,
} from "./types";

const NUMBER_UNIT_REGEX =
  /\b(\d+(?:[.,]\d+)?\s*(?:%|pour cent|€|euros?|dollars?|millions?|milliards?))(?!\w)/i;
const QUOTE_REGEX = /[«"“]([^»"”]+)[»"”]/;
const DRAMATIC_REGEX =
  /mort|décès|crise|baisse|guerre|danger|chute|alerte|perte|victime|attentat|sanction/i;

export function createSceneGeometryCache(): SceneGeometryCache {
  const store = new Map<string, { cacheKey: string; value: unknown }>();

  return {
    get<T>(segmentId: string, cacheKey: string, factory: () => T): T {
      const existing = store.get(segmentId);
      if (existing && existing.cacheKey === cacheKey) {
        return existing.value as T;
      }
      const value = factory();
      store.set(segmentId, { cacheKey, value });
      return value;
    },
    has(segmentId: string, cacheKey: string): boolean {
      const existing = store.get(segmentId);
      return Boolean(existing && existing.cacheKey === cacheKey);
    },
    invalidate(segmentId?: string): void {
      if (segmentId === undefined) {
        store.clear();
        return;
      }
      store.delete(segmentId);
    },
    clear(): void {
      store.clear();
    },
    size(): number {
      return store.size;
    },
  };
}

function drawEditorialBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  isDramatic: boolean
): void {
  const theme = motionConfig.editorialTheme;
  const stops = isDramatic
    ? theme.backdrop.dramaticStops
    : theme.backdrop.neutralStops;

  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, stops[0]);
  gradient.addColorStop(0.45, stops[1]);
  gradient.addColorStop(1, stops[2]);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const radialGlow = ctx.createRadialGradient(
    width / 2,
    height * 0.38,
    10,
    width / 2,
    height * 0.38,
    width * 0.65
  );
  radialGlow.addColorStop(
    0,
    isDramatic ? theme.backdrop.dramaticGlow : theme.backdrop.neutralGlow
  );
  radialGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = radialGlow;
  ctx.fillRect(0, 0, width, height);
}

const bigNumberRenderer: SceneTemplateRenderer<BigNumberSceneSpec> = {
  type: "big-number",
  label: "Grand Chiffre Clé",
  render(ctx, spec, context) {
    const {
      width,
      height,
      isVertical,
      progress,
      isDramatic,
      cleanCaption,
      safeZone,
      cache,
      segmentId,
    } = context;
    const theme = motionConfig.editorialTheme;

    drawEditorialBackdrop(ctx, width, height, isDramatic);

    const formattedNumber =
      spec.formattedValue ||
      (typeof spec.value === "number"
        ? `${formatFrenchNumber(spec.value)}${spec.unit ? ` ${spec.unit}` : ""}`
        : cleanCaption.match(NUMBER_UNIT_REGEX)?.[1] || "100 %");

    const pulse = 1.0 + Math.sin(progress * Math.PI) * 0.04;
    const centerX = safeZone.left + safeZone.width / 2;
    const centerY = safeZone.top + safeZone.height * 0.42;

    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.scale(pulse, pulse);

    const tagFontSize = Math.round(isVertical ? width * 0.03 : width * 0.02);
    const tagText =
      spec.badgeLabel || (isDramatic ? "⚠️ CHIFFRE MARQUANT" : "📊 LE CHIFFRE CLÉ");
    ctx.font = `800 ${tagFontSize}px sans-serif`;
    const tagW = Math.min(safeZone.width * 0.9, ctx.measureText(tagText).width + tagFontSize * 2);
    const tagH = tagFontSize * 1.8;
    const tagY = -(isVertical ? width * 0.16 : width * 0.1);

    ctx.fillStyle = isDramatic ? "rgba(185, 28, 28, 0.6)" : "rgba(30, 58, 138, 0.6)";
    ctx.beginPath();
    ctx.roundRect(-tagW / 2, tagY, tagW, tagH, tagH / 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isDramatic
      ? "rgba(252, 165, 165, 0.4)"
      : "rgba(147, 197, 253, 0.4)";
    ctx.stroke();

    ctx.fillStyle = theme.text.primary;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, 0, tagY + tagH / 2);

    const numFontSize = Math.round(isVertical ? width * 0.19 : width * 0.13);
    ctx.font = `900 ${numFontSize}px -apple-system, BlinkMacSystemFont, "Impact", "Arial Black", sans-serif`;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.round(width * 0.024);
    ctx.strokeStyle = "#000000";
    ctx.strokeText(formattedNumber, 0, 0);
    ctx.fillStyle = spec.accentColor || theme.accent.highlightYellow;
    ctx.fillText(formattedNumber, 0, 0);
    ctx.restore();

    const contextBody = spec.contextText || spec.subtitle || cleanCaption;
    if (contextBody) {
      ctx.save();
      const ctxFontSize = Math.round(isVertical ? width * 0.04 : width * 0.024);
      ctx.font = `700 ${ctxFontSize}px sans-serif`;
      ctx.fillStyle = theme.text.secondary;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = 10;

      const contextLines = cache.get(
        segmentId,
        `big-number-lines:${contextBody}:${width}x${height}`,
        () => wrapCanvasLines(ctx, contextBody, safeZone.width * 0.94).slice(0, 2)
      );
      const lineH = ctxFontSize * 1.35;
      const startY = centerY + Math.round(isVertical ? width * 0.12 : width * 0.09);
      contextLines.forEach((line, idx) => {
        ctx.fillText(line, centerX, startY + idx * lineH);
      });
      ctx.restore();
    }
  },
};

const quoteRenderer: SceneTemplateRenderer<QuoteSceneSpec> = {
  type: "quote",
  label: "Citation Déclarative",
  render(ctx, spec, context) {
    const {
      width,
      height,
      isVertical,
      isDramatic,
      safeZone,
      cache,
      segmentId,
    } = context;
    const theme = motionConfig.editorialTheme;

    drawEditorialBackdrop(ctx, width, height, isDramatic);

    const centerX = safeZone.left + safeZone.width / 2;
    const topAnchor = safeZone.top + safeZone.height * 0.18;

    ctx.save();
    ctx.font = `bold ${Math.round(width * 0.32)}px Georgia, serif`;
    ctx.fillStyle = isDramatic
      ? "rgba(248, 113, 113, 0.18)"
      : "rgba(56, 189, 248, 0.22)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("“", centerX, topAnchor + height * 0.04);

    const tagFontSize = Math.round(isVertical ? width * 0.03 : width * 0.02);
    const tagText = spec.badgeLabel || "💬 DÉCLARATION";
    ctx.font = `800 ${tagFontSize}px sans-serif`;
    const tagW = Math.min(safeZone.width * 0.9, ctx.measureText(tagText).width + tagFontSize * 2);
    const tagH = tagFontSize * 1.8;
    const tagY = topAnchor;

    ctx.fillStyle = "rgba(15, 23, 42, 0.8)";
    ctx.beginPath();
    ctx.roundRect(centerX - tagW / 2, tagY, tagW, tagH, tagH / 2);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
    ctx.stroke();

    ctx.fillStyle = spec.accentColor || theme.accent.brightBlue;
    ctx.fillText(tagText, centerX, tagY + tagH / 2);

    const qFontSize = Math.round(isVertical ? width * 0.046 : width * 0.028);
    ctx.font = `italic 700 ${qFontSize}px Georgia, -apple-system, sans-serif`;
    ctx.fillStyle = theme.text.primary;
    ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
    ctx.shadowBlur = 12;

    const qLines = cache.get(
      segmentId,
      `quote-lines:${spec.quote}:${width}x${height}`,
      () => wrapCanvasLines(ctx, `« ${spec.quote} »`, safeZone.width * 0.94).slice(0, 4)
    );
    const qLineH = qFontSize * 1.4;
    const qStartY = tagY + tagH + qFontSize * 1.2;
    qLines.forEach((line, idx) => {
      ctx.fillText(line, centerX, qStartY + idx * qLineH);
    });

    if (spec.speaker) {
      const attrFontSize = Math.round(qFontSize * 0.65);
      ctx.font = `700 ${attrFontSize}px sans-serif`;
      ctx.fillStyle = theme.text.muted;
      const attrText = spec.role ? `${spec.speaker} · ${spec.role}` : spec.speaker;
      ctx.fillText(attrText, centerX, qStartY + qLines.length * qLineH + attrFontSize);
    }

    ctx.restore();
  },
};

const offlineMapFallbackRenderer: SceneTemplateRenderer<OfflineMapSceneSpec> = {
  type: "offline-map",
  label: "Repère Cartographique",
  render(ctx, spec, context) {
    const { width, height, safeZone, progress, isDramatic } = context;
    const theme = motionConfig.editorialTheme;

    drawEditorialBackdrop(ctx, width, height, isDramatic);

    const centerX = safeZone.left + safeZone.width / 2;
    const centerY = safeZone.top + safeZone.height * 0.45;
    const pulseOffset = (progress * 1.5) % 1;

    ctx.save();
    ctx.fillStyle = theme.text.primary;
    ctx.font = `bold ${Math.round(width * 0.04)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      spec.title || "📍 REPÈRE GÉOGRAPHIQUE",
      centerX,
      safeZone.top + safeZone.height * 0.22
    );

    ctx.strokeStyle = "rgba(59, 130, 246, 0.32)";
    ctx.lineWidth = 2;
    [0.14, 0.24, 0.34].forEach((r) => {
      ctx.beginPath();
      ctx.arc(centerX, centerY, width * r, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Subtle radar pulse ring
    ctx.strokeStyle = `rgba(250, 204, 21, ${(1 - pulseOffset) * 0.65})`;
    ctx.beginPath();
    ctx.arc(centerX, centerY, width * (0.05 + pulseOffset * 0.2), 0, Math.PI * 2);
    ctx.stroke();

    ctx.font = `bold ${Math.round(width * 0.046)}px sans-serif`;
    ctx.fillStyle = spec.accentColor || theme.accent.highlightYellow;
    ctx.fillText(spec.placeName || "Localisation", centerX, centerY - width * 0.02);

    ctx.font = `${Math.round(width * 0.024)}px monospace`;
    ctx.fillStyle = theme.text.muted;
    const latLabel = formatFrenchNumber(spec.location.lat, {
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    });
    const lonLabel = formatFrenchNumber(spec.location.lon, {
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    });
    ctx.fillText(
      `Coordonnées : ${latLabel}° N, ${lonLabel}° E`,
      centerX,
      centerY + width * 0.045
    );
    ctx.restore();
  },
};

const d3ChartPreviewFallbackRenderer: SceneTemplateRenderer<D3ChartSceneSpec> = {
  type: "d3-chart",
  label: "Graphique Animé (D3)",
  render(ctx, spec, context) {
    const { width, height, safeZone, progress, isDramatic, cache, segmentId } = context;
    const theme = motionConfig.editorialTheme;

    drawEditorialBackdrop(ctx, width, height, isDramatic);

    const maxValue = cache.get(
      segmentId,
      `d3-chart-max:${spec.data.map((d) => d.value).join(",")}`,
      () => Math.max(1, ...spec.data.map((d) => Math.abs(d.value)))
    );

    const eased = 1 - Math.pow(1 - Math.min(1, progress * 1.45), 3);
    const barCount = Math.max(1, spec.data.length);
    const plotTop = safeZone.top + safeZone.height * 0.22;
    const plotHeight = safeZone.height * 0.56;
    const rowStep = plotHeight / barCount;
    const barHeight = Math.min(48, rowStep * 0.52);
    const labelSize = Math.round(safeZone.width * 0.036);

    ctx.save();
    if (spec.title) {
      ctx.font = `800 ${Math.round(safeZone.width * 0.052)}px sans-serif`;
      ctx.fillStyle = theme.text.primary;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(spec.title, safeZone.left, safeZone.top + safeZone.height * 0.1);
    }

    spec.data.forEach((datum, idx) => {
      const y = plotTop + idx * rowStep;
      const barRatio = (Math.abs(datum.value) / maxValue) * eased;
      const barMaxW = safeZone.width * 0.92;
      const fillColor =
        datum.color ||
        (datum.highlight
          ? theme.accent.highlightYellow
          : theme.chartSeriesColors[idx % theme.chartSeriesColors.length]);

      ctx.font = `700 ${labelSize}px sans-serif`;
      ctx.fillStyle = theme.text.secondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(datum.label, safeZone.left, y + barHeight * 0.15);

      ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
      ctx.beginPath();
      ctx.roundRect(safeZone.left, y + barHeight * 0.28, barMaxW, barHeight, 8);
      ctx.fill();

      ctx.fillStyle = fillColor;
      ctx.beginPath();
      ctx.roundRect(
        safeZone.left,
        y + barHeight * 0.28,
        Math.max(8, barMaxW * barRatio),
        barHeight,
        8
      );
      ctx.fill();

      const valueLabel =
        datum.formattedValue ||
        `${formatFrenchNumber(datum.value * eased, {
          maximumFractionDigits: Number.isInteger(datum.value) ? 0 : 1,
        })}${spec.unit ? ` ${spec.unit}` : ""}`;
      ctx.fillStyle = theme.text.primary;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(valueLabel, safeZone.left + barMaxW, y + barHeight * 0.15);
    });
    ctx.restore();
  },
};

const whiteboardFallbackRenderer: SceneTemplateRenderer<WhiteboardSceneSpec> = {
  type: "whiteboard",
  label: "Tableau Blanc (Whiteboard)",
  render(ctx, spec, context) {
    const { width, height, safeZone, progress } = context;
    const wb = motionConfig.editorialTheme.whiteboard;

    ctx.save();
    ctx.fillStyle = wb.paperBg;
    ctx.fillRect(0, 0, width, height);

    if (spec.paperStyle !== "warm") {
      ctx.strokeStyle = wb.gridLine;
      ctx.lineWidth = 1;
      const step = Math.round(width * 0.06);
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

    if (spec.headline || spec.title) {
      ctx.fillStyle = wb.inkPrimary;
      ctx.font = `800 ${Math.round(safeZone.width * 0.06)}px sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(spec.headline || spec.title || "", safeZone.left, safeZone.top + 36);
    }

    spec.elements.forEach((el, idx) => {
      const threshold = idx / Math.max(1, spec.elements.length);
      const alpha = Math.max(0, Math.min(1, (progress - threshold * 0.6) / 0.25));
      if (alpha <= 0) return;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = el.color || wb.inkAccent;
      ctx.fillStyle = wb.inkPrimary;
      ctx.lineWidth = 4;

      const x = safeZone.left + el.xNorm * safeZone.width;
      const y = safeZone.top + el.yNorm * safeZone.height;
      const w = (el.wNorm ?? 0.32) * safeZone.width;
      const h = (el.hNorm ?? 0.12) * safeZone.height;

      if (el.kind === "box" || el.kind === "callout") {
        ctx.strokeRect(x, y, w, h);
      } else if (el.kind === "circle") {
        ctx.beginPath();
        ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (el.label) {
        ctx.font = `700 ${Math.round(safeZone.width * 0.036)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(el.label, x + w / 2, y + h / 2);
      }
      ctx.restore();
    });

    ctx.restore();
  },
};

const layeredIllustrationFallbackRenderer: SceneTemplateRenderer<LayeredIllustrationSceneSpec> = {
  type: "layered-illustration",
  label: "Illustration 2D Multicouche",
  render(ctx, spec, context) {
    const { width, height, safeZone, progress, isDramatic } = context;
    drawEditorialBackdrop(ctx, width, height, isDramatic);

    spec.layers.forEach((layer) => {
      const speed = layer.parallaxSpeed ?? 1;
      const driftX = (progress - 0.5) * 28 * speed;
      const x = safeZone.left + layer.xNorm * safeZone.width + driftX;
      const y = safeZone.top + layer.yNorm * safeZone.height;

      ctx.save();
      ctx.fillStyle = layer.color || "rgba(56, 189, 248, 0.28)";
      ctx.beginPath();
      ctx.arc(x, y, safeZone.width * 0.14 * (layer.scale ?? 1), 0, Math.PI * 2);
      ctx.fill();
      if (layer.label) {
        ctx.fillStyle = motionConfig.editorialTheme.text.primary;
        ctx.font = `700 ${Math.round(safeZone.width * 0.034)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(layer.label, x, y);
      }
      ctx.restore();
    });
  },
};

const kineticTypeRenderer: SceneTemplateRenderer<KineticTypeSceneSpec> = {
  type: "kinetic-type",
  label: "Typographie Cinétique",
  render: drawKineticHeadlineStage,
};

const actuDirectRenderer: SceneTemplateRenderer<ActuDirectSceneSpec> = {
  type: "actu-direct",
  label: "Carte Éditoriale Actu Direct",
  render(ctx, spec, context) {
    const { width, height, isDramatic, safeZone } = context;
    drawEditorialBackdrop(ctx, width, height, isDramatic);

    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.font = `900 ${Math.round(width * 0.11)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      spec.watermark || "ACTU DIRECT",
      safeZone.left + safeZone.width / 2,
      safeZone.top + safeZone.height * 0.42
    );
    ctx.restore();
  },
};

const sceneRegistry = new Map<SceneTemplateType, SceneTemplateRenderer<any>>([
  ["big-number", bigNumberRenderer],
  ["quote", quoteRenderer],
  ["offline-map", offlineMapFallbackRenderer],
  ["d3-chart", d3ChartPreviewFallbackRenderer],
  ["whiteboard", whiteboardFallbackRenderer],
  ["layered-illustration", layeredIllustrationFallbackRenderer],
  ["kinetic-type", kineticTypeRenderer],
  ["actu-direct", actuDirectRenderer],
]);

export function registerSceneTemplate<TSpec extends NewsSceneSpec>(
  renderer: SceneTemplateRenderer<TSpec>
): void {
  sceneRegistry.set(renderer.type, renderer);
}

export function getRegisteredSceneTemplates(): SceneTemplateRenderer[] {
  return Array.from(sceneRegistry.values());
}

export function getSceneTemplateRenderer<T extends SceneTemplateType>(
  type: T
): SceneTemplateRenderer<Extract<NewsSceneSpec, { type: T }>> | undefined {
  return sceneRegistry.get(type);
}

export interface ResolveSceneOptions {
  cleanCaption: string;
  hasRealExternalMedia: boolean;
}

/**
 * Resolves the effective NewsSceneSpec for a segment while preserving full
 * backward compatibility with legacy graphicMode ("auto" | "number" | "quote" | "map" | "none").
 */
export function resolveSceneFromSegment(
  segment: SegmentType,
  options: ResolveSceneOptions
): NewsSceneSpec | null {
  if (segment.scene) {
    return segment.scene;
  }

  const { cleanCaption, hasRealExternalMedia } = options;
  const media = segment.mainMedia || segment.images?.[0];
  const explicitMode = segment.graphicMode;

  let effectiveMode: "none" | "number" | "quote" | "map" = "none";
  if (explicitMode && explicitMode !== "auto") {
    effectiveMode = explicitMode;
  } else if (!hasRealExternalMedia) {
    if (media?.type === "map") {
      effectiveMode = "map";
    } else if (NUMBER_UNIT_REGEX.test(cleanCaption)) {
      effectiveMode = "number";
    } else if (QUOTE_REGEX.test(cleanCaption)) {
      effectiveMode = "quote";
    }
  }

  if (effectiveMode === "number") {
    const match = cleanCaption.match(NUMBER_UNIT_REGEX);
    return {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: match ? match[1] : "100 %",
      contextText: cleanCaption,
    };
  }

  if (effectiveMode === "quote") {
    const match = cleanCaption.match(QUOTE_REGEX);
    return {
      type: "quote",
      provenance: "VERIFIED_PRESS",
      quote: match ? match[1] : cleanCaption,
    };
  }

  if (effectiveMode === "map" || (!hasRealExternalMedia && media?.type === "map")) {
    const location =
      media?.type === "map" && media.location
        ? media.location
        : { lat: 48.8566, lon: 2.3522, zoomStart: 6 };
    return {
      type: "offline-map",
      provenance: "PUBLIC_DATA",
      location,
    };
  }

  if (!hasRealExternalMedia) {
    return {
      type: "actu-direct",
      provenance: "ORIGINAL_GRAPHIC",
    };
  }

  return null;
}

export function buildSceneRenderContext(params: {
  segmentId: string;
  segment: SegmentType;
  width: number;
  height: number;
  currentTime: number;
  segmentStart: number;
  segmentEnd: number;
  cleanCaption: string;
  words?: SceneRenderContext["words"];
  motionPreset?: SceneRenderContext["motionPreset"];
  cache: SceneGeometryCache;
  playerConfig?: SceneRenderContext["playerConfig"];
}): SceneRenderContext {
  const segmentDuration = Math.max(0.1, params.segmentEnd - params.segmentStart);
  const segmentTime = Math.max(0, params.currentTime - params.segmentStart);
  const progress = Math.max(0, Math.min(1, segmentTime / segmentDuration));

  return {
    segmentId: params.segmentId,
    segment: params.segment,
    width: params.width,
    height: params.height,
    isVertical: params.height >= params.width,
    currentTime: params.currentTime,
    segmentTime,
    segmentDuration,
    progress,
    cleanCaption: params.cleanCaption,
    words: params.words || [],
    motionPreset: params.motionPreset || "Actu",
    safeZone: getSafeZoneRect(params.width, params.height),
    isDramatic:
      params.segment.mood === "dramatic" || DRAMATIC_REGEX.test(params.cleanCaption),
    cache: params.cache,
    playerConfig: params.playerConfig,
  };
}

/**
 * Renders any registered NewsSceneSpec onto a Canvas 2D context and enforces
 * the mandatory "Reconstitution visuelle" disclosure pill when provenance === "AI_RECONSTRUCTION".
 */
export function renderVisualSceneFrame(
  ctx: CanvasRenderingContext2D,
  spec: NewsSceneSpec,
  context: SceneRenderContext
): void {
  const renderer = sceneRegistry.get(spec.type) as
    | SceneTemplateRenderer<NewsSceneSpec>
    | undefined;

  if (renderer) {
    renderer.render(ctx, spec, context);
  } else {
    actuDirectRenderer.render(
      ctx,
      {
        type: "actu-direct",
        provenance: spec.provenance,
        sourceLabel: spec.sourceLabel,
      },
      context
    );
  }

  drawProvenanceDisclosureBadge(
    ctx,
    spec.provenance,
    context.safeZone,
    context.width,
    spec.sourceLabel
  );
}
