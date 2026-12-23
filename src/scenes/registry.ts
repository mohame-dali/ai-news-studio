import {
  formatFrenchNumber,
  getEditorialStyleTokens,
  getSafeZoneRect,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import type {
  EditorialCausalLink,
  EditorialImpactedGroup,
  EditorialLayoutMode,
  NewsSceneSpec,
  PersistedExtractedFact,
  ResolvedStoryFormat,
  SegmentType,
  StoryVisualArchetype,
} from "@/types";
import { routeSemanticSceneForSegment } from "@/lib/mediaFit";
import {
  drawBroadcastTvChrome,
  drawKineticHeadlineStage,
  drawProvenanceDisclosureBadge,
  wrapCanvasLines,
} from "./kineticTypography";
import {
  getSocialSafeZoneGrid,
  isDuplicateOrPrefixOverlay,
  sanitizeSceneForCaptionParity,
} from "./renderSpec";
import { offlineMapRenderer } from "./templates/OfflineMapScene";
import { d3ChartRenderer } from "./templates/D3ChartScene";
import { whiteboardRenderer } from "./templates/WhiteboardScene";
import { layeredIllustrationRenderer } from "./templates/LayeredIllustrationScene";
import { drawVoxPaperBackground } from "./vox/voxTextures";
import { isVoxStylePreset } from "./vox/voxTokens";
import type {
  ActuDirectSceneSpec,
  BigNumberSceneSpec,
  KineticTypeSceneSpec,
  QuoteSceneSpec,
  SceneGeometryCache,
  SceneRenderContext,
  SceneTemplateRenderer,
  SceneTemplateType,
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
  isDramatic: boolean,
  stylePreset?: EditorialStylePresetId
): void {
  if (isVoxStylePreset(stylePreset)) {
    drawVoxPaperBackground(ctx, width, height, stylePreset);
    return;
  }
  const theme = getEditorialStyleTokens(stylePreset).theme;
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
      stylePreset,
    } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";
    const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;

    drawEditorialBackdrop(ctx, width, height, isDramatic, stylePreset);

    const formattedNumber =
      spec.formattedValue ||
      (typeof spec.value === "number"
        ? `${formatFrenchNumber(spec.value)}${spec.unit ? ` ${spec.unit}` : ""}`
        : cleanCaption.match(NUMBER_UNIT_REGEX)?.[1] || "100 %");

    const pulse = 1.0 + Math.sin(progress * Math.PI) * (isE24 ? 0.025 : 0.04);
    const centerX = stage.left + stage.width / 2;
    const centerY = stage.top + stage.height * 0.44;

    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.scale(pulse, pulse);

    const tagFontSize = Math.round(isVertical ? width * 0.03 : width * 0.02);
    const tagText =
      spec.badgeLabel || (isDramatic ? "⚠️ CHIFFRE MARQUANT" : "📊 LE CHIFFRE CLÉ");
    ctx.font = `800 ${tagFontSize}px ${styleTokens.subtitle.fontFamily}`;
    const tagW = Math.min(stage.width * 0.9, ctx.measureText(tagText).width + tagFontSize * 2);
    const tagH = tagFontSize * 1.8;
    const rawTagY = -(isVertical ? width * 0.16 : width * 0.1);
    const minLocalTagY = (stage.top + 16 - centerY) / pulse;
    const tagY = Math.max(minLocalTagY, rawTagY);
    const tagRadius = isE24 ? styleTokens.cards.badgeRadius : tagH / 2;

    ctx.fillStyle = isE24
      ? isDramatic
        ? theme.accent.alertRed
        : theme.tvChrome.pillBg
      : isDramatic
      ? "rgba(185, 28, 28, 0.6)"
      : "rgba(30, 58, 138, 0.6)";
    ctx.beginPath();
    ctx.roundRect(-tagW / 2, tagY, tagW, tagH, tagRadius);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isE24
      ? theme.tvChrome.pillBorder
      : isDramatic
      ? "rgba(252, 165, 165, 0.4)"
      : "rgba(147, 197, 253, 0.4)";
    ctx.stroke();

    ctx.fillStyle = theme.text.primary;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, 0, tagY + tagH / 2, tagW - 16);

    const numFontSize = Math.round(isVertical ? width * 0.19 : width * 0.13);
    ctx.font = `900 ${numFontSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.round(width * 0.024);
    ctx.strokeStyle = "#000000";
    ctx.strokeText(formattedNumber, 0, 0, stage.width * 0.92);
    ctx.fillStyle = spec.accentColor || (isE24 ? "#FDFAF3" : theme.accent.highlightYellow);
    ctx.fillText(formattedNumber, 0, 0, stage.width * 0.92);
    ctx.restore();

    const rawContextBody = spec.contextText || spec.subtitle || "";
    const contextBody =
      rawContextBody && !isDuplicateOrPrefixOverlay(rawContextBody, cleanCaption)
        ? rawContextBody
        : "";
    if (contextBody) {
      ctx.save();
      const ctxFontSize = Math.round(isVertical ? width * 0.04 : width * 0.024);
      ctx.font = `700 ${ctxFontSize}px ${styleTokens.subtitle.fontFamily}`;
      ctx.fillStyle = theme.text.secondary;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = 10;

      const contextLines = cache.get(
        segmentId,
        `big-number-lines:${stylePreset}:${contextBody}:${width}x${height}`,
        () => wrapCanvasLines(ctx, contextBody, stage.width * 0.94).slice(0, 2)
      );
      const lineH = ctxFontSize * 1.35;
      const maxStartY = stage.bottom - contextLines.length * lineH - 12;
      const startY = Math.min(
        maxStartY,
        centerY + Math.round(isVertical ? width * 0.12 : width * 0.09)
      );
      contextLines.forEach((line, idx) => {
        ctx.fillText(line, centerX, startY + idx * lineH, stage.width * 0.96);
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
      stylePreset,
    } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";
    const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;

    drawEditorialBackdrop(ctx, width, height, isDramatic, stylePreset);

    const centerX = stage.left + stage.width / 2;
    const topAnchor = stage.top + stage.height * 0.14;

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
    ctx.font = `800 ${tagFontSize}px ${styleTokens.subtitle.fontFamily}`;
    const tagW = Math.min(stage.width * 0.9, ctx.measureText(tagText).width + tagFontSize * 2);
    const tagH = tagFontSize * 1.8;
    const tagY = topAnchor;
    const tagRadius = isE24 ? styleTokens.cards.badgeRadius : tagH / 2;

    ctx.fillStyle = isE24 ? theme.tvChrome.pillBg : "rgba(15, 23, 42, 0.8)";
    ctx.beginPath();
    ctx.roundRect(centerX - tagW / 2, tagY, tagW, tagH, tagRadius);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isE24 ? theme.tvChrome.pillBorder : "rgba(56, 189, 248, 0.5)";
    ctx.stroke();

    ctx.fillStyle = spec.accentColor || theme.accent.brightBlue;
    ctx.fillText(tagText, centerX, tagY + tagH / 2, tagW - 16);

    const qFontSize = Math.round(isVertical ? width * 0.046 : width * 0.028);
    ctx.font = `italic 700 ${qFontSize}px ${isE24 ? styleTokens.subtitle.fontFamily : "Georgia, -apple-system, sans-serif"}`;
    ctx.fillStyle = theme.text.primary;
    ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
    ctx.shadowBlur = 12;

    const qLines = cache.get(
      segmentId,
      `quote-lines:${stylePreset}:${spec.quote}:${width}x${height}`,
      () => wrapCanvasLines(ctx, `« ${spec.quote} »`, stage.width * 0.94).slice(0, 4)
    );
    const qLineH = qFontSize * 1.4;
    const qStartY = tagY + tagH + qFontSize * 1.2;
    qLines.forEach((line, idx) => {
      ctx.fillText(line, centerX, qStartY + idx * qLineH, stage.width * 0.96);
    });

    if (spec.speaker) {
      const attrFontSize = Math.round(qFontSize * 0.65);
      ctx.font = `700 ${attrFontSize}px ${styleTokens.subtitle.fontFamily}`;
      ctx.fillStyle = theme.text.muted;
      const attrText = spec.role ? `${spec.speaker} · ${spec.role}` : spec.speaker;
      const attrY = Math.min(stage.bottom - attrFontSize - 10, qStartY + qLines.length * qLineH + attrFontSize);
      ctx.fillText(attrText, centerX, attrY, stage.width * 0.94);
    }

    ctx.restore();
  },
};

// offlineMapRenderer, d3ChartRenderer, whiteboardRenderer, and layeredIllustrationRenderer
// are imported from ./templates/*

const kineticTypeRenderer: SceneTemplateRenderer<KineticTypeSceneSpec> = {
  type: "kinetic-type",
  label: "Typographie Cinétique",
  render: drawKineticHeadlineStage,
};

const actuDirectRenderer: SceneTemplateRenderer<ActuDirectSceneSpec> = {
  type: "actu-direct",
  label: "Carte Éditoriale Actu Direct",
  render(ctx, spec, context) {
    const { width, height, isDramatic, safeZone, stylePreset } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;
    drawEditorialBackdrop(ctx, width, height, isDramatic, stylePreset);

    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.font = `900 ${Math.round(width * 0.11)}px ${styleTokens.subtitle.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      spec.watermark || "ACTU DIRECT",
      stage.left + stage.width / 2,
      stage.top + stage.height * 0.45,
      stage.width * 0.95
    );
    ctx.restore();
  },
};

const sceneRegistry = new Map<SceneTemplateType, SceneTemplateRenderer<any>>([
  ["big-number", bigNumberRenderer],
  ["quote", quoteRenderer],
  ["offline-map", offlineMapRenderer],
  ["d3-chart", d3ChartRenderer],
  ["whiteboard", whiteboardRenderer],
  ["layered-illustration", layeredIllustrationRenderer],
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
  title?: string;
  facts?: PersistedExtractedFact[];
  storyFormat?: ResolvedStoryFormat;
  isBreakingLimitedUpdate?: boolean;
  causalLinks?: EditorialCausalLink[];
  affectedGroups?: EditorialImpactedGroup[];
  unknownOrDisputedCauses?: string[];
  storyArchetype?: StoryVisualArchetype;
  previousSceneType?: NewsSceneSpec["type"];
  isWorldRoundup?: boolean;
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
    } else if (
      (!options.facts || options.facts.length === 0) &&
      !options.storyFormat
    ) {
      if (NUMBER_UNIT_REGEX.test(cleanCaption)) {
        effectiveMode = "number";
      } else if (QUOTE_REGEX.test(cleanCaption)) {
        effectiveMode = "quote";
      }
    }
  }

  if (effectiveMode === "number") {
    const match = cleanCaption.match(NUMBER_UNIT_REGEX);
    return {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: match ? match[1] : "100 %",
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
    if (explicitMode !== "none" && cleanCaption.trim().length > 0) {
      const semanticScene = routeSemanticSceneForSegment({
        caption: cleanCaption,
        facts: options.facts,
        title: options.title,
        category: segment.category as any,
        slotType: segment.slotType,
        hasFittedExternalMedia: false,
        explicitGraphicMode: segment.graphicMode,
        storyFormat: options.storyFormat,
        isBreakingLimitedUpdate: options.isBreakingLimitedUpdate,
        causalLinks: options.causalLinks,
        affectedGroups: options.affectedGroups,
        unknownOrDisputedCauses: options.unknownOrDisputedCauses,
        directorCue: segment.directorCue,
        storyArchetype: options.storyArchetype,
        previousSceneType: options.previousSceneType,
        isWorldRoundup: options.isWorldRoundup,
      });
      if (semanticScene) {
        return semanticScene;
      }
    }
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
  category?: SceneRenderContext["category"];
  storyNumber?: number;
  sourceDate?: string;
  editorialBeats?: SceneRenderContext["editorialBeats"];
  showChannelLogo?: boolean;
  channelLogoUrl?: string;
  channelLogoImage?: HTMLImageElement | null;
  backgroundImage?: HTMLImageElement | null;
  secondaryBackgroundImage?: HTMLImageElement | null;
  totalStories?: number;
  activeStoryIndex?: number;
  activeStoryProgress?: number;
  worldRoundupHeadlines?: string[];
  worldRoundupDate?: string;
  stylePreset?: EditorialStylePresetId;
  editorialLayoutMode?: EditorialLayoutMode;
  mapViewportRect?: SceneRenderContext["mapViewportRect"];
  brandLogoLeftX?: number;
}): SceneRenderContext {
  const segmentDuration = Math.max(0.1, params.segmentEnd - params.segmentStart);
  const segmentTime = Math.max(0, params.currentTime - params.segmentStart);
  const progress = Math.max(0, Math.min(1, segmentTime / segmentDuration));
  const stylePreset = resolveEditorialStylePresetId(
    params.stylePreset,
    params.playerConfig
  );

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
    cleanCaption: params.cleanCaption || params.segment.text || "",
    words: params.words || [],
    motionPreset: params.motionPreset || "Actu",
    stylePreset,
    safeZone: getSafeZoneRect(params.width, params.height),
    isDramatic:
      params.segment.mood === "dramatic" || DRAMATIC_REGEX.test(params.cleanCaption),
    cache: params.cache,
    playerConfig: params.playerConfig,
    category: params.category ?? params.segment.category,
    storyNumber: params.storyNumber ?? params.segment.storyNumber,
    sourceDate: params.sourceDate ?? params.segment.sourceDate,
    editorialBeats: params.editorialBeats ?? params.segment.editorialBeats,
    showChannelLogo: params.showChannelLogo,
    channelLogoUrl: params.channelLogoUrl ?? params.playerConfig?.channelLogoUrl,
    channelLogoImage: params.channelLogoImage,
    backgroundImage: params.backgroundImage,
    secondaryBackgroundImage: params.secondaryBackgroundImage,
    totalStories: params.totalStories,
    activeStoryIndex: params.activeStoryIndex,
    activeStoryProgress: params.activeStoryProgress,
    worldRoundupHeadlines: params.worldRoundupHeadlines,
    worldRoundupDate: params.worldRoundupDate,
    editorialLayoutMode: params.editorialLayoutMode ?? params.playerConfig?.editorialLayoutMode,
    mapViewportRect: params.mapViewportRect,
    brandLogoLeftX: params.brandLogoLeftX,
  };
}

/**
 * Renders Broadcast TV Chrome overlay on top of photo/video segments when no
 * procedural scene background is drawn.
 */
export function renderBroadcastOverlayChrome(
  ctx: CanvasRenderingContext2D,
  context: SceneRenderContext,
  spec?: NewsSceneSpec | null
): void {
  const chromeOffset = drawBroadcastTvChrome(ctx, context);
  if (spec) {
    drawProvenanceDisclosureBadge(
      ctx,
      spec.provenance,
      context.safeZone,
      context.width,
      spec.sourceLabel,
      chromeOffset,
      context.stylePreset
    );
  }
}

/**
 * Renders any registered NewsSceneSpec onto a Canvas 2D context, adds Broadcast
 * TV Chrome when category/storyNumber/sourceDate are present, and enforces
 * the mandatory "Reconstitution visuelle" disclosure pill when provenance === "AI_RECONSTRUCTION".
 */
export function renderVisualSceneFrame(
  ctx: CanvasRenderingContext2D,
  spec: NewsSceneSpec,
  context: SceneRenderContext,
  options?: { skipBroadcastChrome?: boolean }
): void {
  const sanitizedSpec = sanitizeSceneForCaptionParity(spec, context.cleanCaption);
  const renderer = sceneRegistry.get(sanitizedSpec.type) as
    | SceneTemplateRenderer<NewsSceneSpec>
    | undefined;

  if (renderer) {
    renderer.render(ctx, sanitizedSpec, context);
  } else {
    actuDirectRenderer.render(
      ctx,
      {
        type: "actu-direct",
        provenance: sanitizedSpec.provenance,
        sourceLabel: sanitizedSpec.sourceLabel,
      },
      context
    );
  }

  if (options?.skipBroadcastChrome) {
    return;
  }

  const chromeOffset = drawBroadcastTvChrome(ctx, context);
  const effectiveProvenance =
    spec.provenance === "AI_RECONSTRUCTION" ||
    ("isAiGenerated" in spec && spec.isAiGenerated) ||
    ("aiProvenance" in spec && Boolean(spec.aiProvenance))
      ? "AI_RECONSTRUCTION"
      : spec.provenance;
  drawProvenanceDisclosureBadge(
    ctx,
    effectiveProvenance,
    context.safeZone,
    context.width,
    spec.sourceLabel,
    chromeOffset,
    context.stylePreset
  );
}
