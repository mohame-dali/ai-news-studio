import {
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { wrapCanvasLines } from "../kineticTypography";
import { getSocialSafeZoneGrid } from "../renderSpec";
import { drawPressClippingCard } from "./pressClippingCard";
import {
  drawFramedDocumentaryMedia,
  formatSceneMediaAttribution,
} from "./framedMediaOverlay";
import type {
  LayeredIllustrationSceneSpec,
  SceneRenderContext,
  SceneTemplateRenderer,
} from "../types";

type IllustrationLayer = LayeredIllustrationSceneSpec["layers"][number];

interface CachedLayerGeometry {
  layer: IllustrationLayer;
  depthOrder: number;
  baseX: number;
  baseY: number;
  scale: number;
  parallaxSpeed: number;
  resolvedColor: string;
  labelLines: string[];
  badgeWidth: number;
  badgeHeight: number;
  fontSize: number;
  silhouettePath: Path2D | null;
  propPath: Path2D | null;
}

interface CachedLayeredScene {
  titleLines: string[];
  titleFontSize: number;
  titleX: number;
  titleY: number;
  layers: CachedLayerGeometry[];
}

const SHAPE_DEPTH_ORDER: Record<IllustrationLayer["shape"], number> = {
  sky: 0,
  horizon: 1,
  silhouette: 2,
  prop: 3,
  badge: 4,
  "caption-tag": 5,
};

function clamp(v: number, min: number, max: number): number {
  const safe = Number.isFinite(v) ? v : min;
  return Math.max(min, Math.min(max, safe));
}

function getBackdropStops(
  spec: LayeredIllustrationSceneSpec,
  isDramaticContext: boolean,
  stylePreset?: EditorialStylePresetId
): { stops: [string, string, string]; glow: string; accent: string } {
  const theme = getEditorialStyleTokens(stylePreset).theme;
  const isE24 = stylePreset === "e24-modern";
  const tone = spec.moodTone;
  if (tone === "dramatic" || tone === "sad" || (!tone && isDramaticContext)) {
    return {
      stops: [...theme.backdrop.dramaticStops],
      glow: theme.backdrop.dramaticGlow,
      accent: isE24 ? theme.accent.alertRed : "#f87171",
    };
  }
  if (tone === "hopeful" || tone === "upbeat") {
    return {
      stops: isE24 ? ["#151158", "#3323C4", "#0A091E"] : ["#0b2545", "#134074", "#081c36"],
      glow: theme.backdrop.neutralGlow,
      accent: theme.accent.highlightYellow,
    };
  }
  if (tone === "mellow") {
    return {
      stops: isE24 ? ["#1B1663", "#4938CF", "#0D0B24"] : ["#181f38", "#232e4d", "#0e1322"],
      glow: isE24 ? "rgba(197, 185, 255, 0.24)" : "rgba(167, 139, 250, 0.22)",
      accent: theme.accent.violet,
    };
  }
  return {
    stops: [...theme.backdrop.neutralStops],
    glow: theme.backdrop.neutralGlow,
    accent: theme.accent.brightBlue,
  };
}

/**
 * Generates stylized vector SVG Path2D silhouettes anchored around (0, 0) within ~[-100..100] coords.
 */
function buildSilhouetteVectorPath(seedText: string): Path2D | null {
  try {
    const lower = seedText.toLowerCase();
    if (/parlement|assembl|palais|institution|mairie|sénat|europe|état/.test(lower)) {
      return new Path2D(
        "M -95 70 L 95 70 L 95 54 L 82 54 L 82 -12 L 90 -12 L 0 -64 L -90 -12 L -82 -12 L -82 54 L -95 54 Z M -58 54 L -40 54 L -40 -6 L -58 -6 Z M -14 54 L 14 54 L 14 -6 L -14 -6 Z M 40 54 L 58 54 L 58 -6 L 40 -6 Z"
      );
    }
    if (/ville|urbain|tour|industrie|énergie|usine|bâtiment/.test(lower)) {
      return new Path2D(
        "M -100 72 L -100 -18 L -64 -18 L -64 16 L -48 16 L -48 -68 L -4 -68 L -4 6 L 14 6 L 14 -42 L 56 -42 L 56 -4 L 74 -4 L 74 -28 L 100 -28 L 100 72 Z"
      );
    }
    return new Path2D(
      "M 0 -70 A 22 22 0 1 1 0 -26 A 22 22 0 1 1 0 -70 Z M -52 72 C -52 16 -32 -12 0 -12 C 32 -12 52 16 52 72 Z"
    );
  } catch {
    return null;
  }
}

function buildPropVectorPath(seedText: string): Path2D | null {
  try {
    const lower = seedText.toLowerCase();
    if (/globe|monde|climat|planète|territoire/.test(lower)) {
      return new Path2D(
        "M 0 -54 A 54 54 0 1 0 0 54 A 54 54 0 1 0 0 -54 Z M -52 0 L 52 0 M 0 -54 C -26 -30 -26 30 0 54 M 0 -54 C 26 -30 26 30 0 54"
      );
    }
    if (/loi|rapport|budget|document|décret|accord/.test(lower)) {
      return new Path2D(
        "M -42 -56 L 18 -56 L 42 -32 L 42 56 L -42 56 Z M 18 -56 L 18 -32 L 42 -32 M -24 -10 L 24 -10 M -24 12 L 24 12 M -24 34 L 10 34"
      );
    }
    return new Path2D(
      "M -46 -34 L 46 -34 A 12 12 0 0 1 58 -22 L 58 22 A 12 12 0 0 1 46 34 L -46 34 A 12 12 0 0 1 -58 22 L -58 -22 A 12 12 0 0 1 -46 -34 Z M -30 -8 L 14 -8 M -30 12 L 32 12"
    );
  } catch {
    return null;
  }
}

function buildCachedLayeredScene(
  ctx: CanvasRenderingContext2D,
  spec: LayeredIllustrationSceneSpec,
  context: SceneRenderContext
): CachedLayeredScene {
  const { width, height, safeZone, isVertical, isDramatic, stylePreset } = context;
  const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const palette = getBackdropStops(spec, isDramatic, stylePreset);

  const titleFontSize = Math.round(
    clamp(stage.width * (isVertical ? 0.048 : 0.032), 18, 42)
  );

  ctx.save();
  ctx.font = `800 ${titleFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const titleText = (spec.title || "").trim();
  const titleLines = titleText
    ? wrapCanvasLines(ctx, titleText, stage.width * 0.94).slice(0, 2)
    : [];

  const titleX = stage.left;
  const titleY = stage.top + 8;
  const titleBlockH = titleLines.length * titleFontSize * 1.2;

  const stageTop = titleY + titleBlockH + (titleLines.length > 0 ? 14 : 4);
  const stageHeight = Math.max(160, stage.bottom - stageTop);

  const rawLayers: IllustrationLayer[] =
    spec.layers.length > 0
      ? spec.layers
      : [
          {
            id: "default-sky",
            shape: "sky",
            xNorm: 0.5,
            yNorm: 0.25,
            scale: 1,
            parallaxSpeed: 0.25,
          },
          {
            id: "default-horizon",
            shape: "horizon",
            xNorm: 0.5,
            yNorm: 0.78,
            scale: 1,
            parallaxSpeed: 0.5,
          },
          {
            id: "default-silhouette",
            shape: "silhouette",
            label: spec.title || "Illustration éditoriale",
            xNorm: 0.5,
            yNorm: 0.58,
            scale: 1.05,
            parallaxSpeed: 0.9,
          },
        ];

  const sortedLayers = rawLayers
    .map((layer, originalIndex) => ({
      layer,
      originalIndex,
      depthOrder: SHAPE_DEPTH_ORDER[layer.shape] ?? 2,
    }))
    .sort((a, b) =>
      a.depthOrder !== b.depthOrder
        ? a.depthOrder - b.depthOrder
        : a.originalIndex - b.originalIndex
    );

  const cachedLayers: CachedLayerGeometry[] = sortedLayers.map(
    ({ layer, depthOrder }) => {
      const baseScale = clamp(layer.scale ?? 1, 0.4, 2.4);
      const speed = clamp(layer.parallaxSpeed ?? (0.25 + depthOrder * 0.25), 0, 2.5);
      const baseX = stage.left + clamp(layer.xNorm ?? 0.5, 0.05, 0.95) * stage.width;
      const baseY = stageTop + clamp(layer.yNorm ?? 0.42, 0.08, 0.94) * stageHeight;

      const resolvedColor =
        layer.color ||
        (layer.shape === "sky"
          ? palette.glow
          : layer.shape === "horizon"
          ? styleTokens.cards.cardBg
          : layer.shape === "silhouette"
          ? stylePreset === "e24-modern"
            ? "rgba(51, 35, 196, 0.78)"
            : "rgba(30, 58, 138, 0.78)"
          : layer.shape === "prop"
          ? palette.accent
          : layer.shape === "badge"
          ? styleTokens.theme.accent.primary
          : styleTokens.cards.cardBg);

      const fontSize = Math.round(
        clamp(stage.width * (isVertical ? 0.033 : 0.021), 13, 28)
      );
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

      const maxLabelW = stage.width * 0.56;
      const labelLines = layer.label
        ? wrapCanvasLines(ctx, layer.label, maxLabelW).slice(0, 2)
        : [];
      const textW =
        labelLines.length > 0
          ? Math.max(...labelLines.map((l) => ctx.measureText(l).width))
          : 0;
      const badgeWidth = Math.min(stage.width * 0.74, textW + fontSize * 1.9);
      const badgeHeight = Math.max(
        fontSize * 1.9,
        labelLines.length * fontSize * 1.25 + fontSize * 0.7
      );

      return {
        layer,
        depthOrder,
        baseX,
        baseY,
        scale: baseScale,
        parallaxSpeed: speed,
        resolvedColor,
        labelLines,
        badgeWidth,
        badgeHeight,
        fontSize,
        silhouettePath:
          layer.shape === "silhouette"
            ? buildSilhouetteVectorPath(`${layer.id} ${layer.label ?? ""}`)
            : null,
        propPath:
          layer.shape === "prop"
            ? buildPropVectorPath(`${layer.id} ${layer.label ?? ""}`)
            : null,
      };
    }
  );

  ctx.restore();

  return {
    titleLines,
    titleFontSize,
    titleX,
    titleY,
    layers: cachedLayers,
  };
}

function drawCoverPhotoBackdrop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  width: number,
  height: number,
  progress: number
): void {
  const iw = img.naturalWidth || width;
  const ih = img.naturalHeight || height;
  const imgRatio = iw / Math.max(1, ih);
  const canvasRatio = width / Math.max(1, height);

  let renderW = width;
  let renderH = height;
  if (imgRatio > canvasRatio) {
    renderW = height * imgRatio;
  } else {
    renderH = width / imgRatio;
  }

  const clampedProgress = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  const scale = 1.0 + clampedProgress * 0.07;
  const maxPanX = Math.max(0, (renderW * scale - width) / 2);
  const maxPanY = Math.max(0, (renderH * scale - height) / 2);
  const panX = (clampedProgress - 0.5) * 0.6 * maxPanX;
  const panY = (0.5 - clampedProgress) * 0.4 * maxPanY;

  ctx.save();
  ctx.translate(width / 2 + panX, height / 2 + panY);
  ctx.scale(scale, scale);
  try {
    ctx.drawImage(img, -renderW / 2, -renderH / 2, renderW, renderH);
  } catch {
    // Graceful fallback if image cannot be painted
  }
  ctx.restore();

  // Dark editorial scrim so documentary press card stays crisp
  const scrim = ctx.createLinearGradient(0, 0, 0, height);
  scrim.addColorStop(0, "rgba(7, 11, 24, 0.56)");
  scrim.addColorStop(0.5, "rgba(7, 11, 24, 0.42)");
  scrim.addColorStop(1, "rgba(7, 11, 24, 0.78)");
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, height);
}

export const layeredIllustrationRenderer: SceneTemplateRenderer<LayeredIllustrationSceneSpec> = {
  type: "layered-illustration",
  label: "Illustration 2D & Carte Presse",
  render(ctx, spec, context) {
    const {
      width,
      height,
      isVertical,
      safeZone,
      progress,
      isDramatic,
      cache,
      segmentId,
      stylePreset,
      cleanCaption,
      backgroundImage,
    } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";
    const palette = getBackdropStops(spec, isDramatic, stylePreset);

    const activePressCard = spec.pressCard || context.segment.directorCue?.pressCard;
    const hasPhoto = Boolean(backgroundImage && backgroundImage.naturalWidth > 0);
    const hasSecondaryPhoto = Boolean(
      context.secondaryBackgroundImage && context.secondaryBackgroundImage.naturalWidth > 0
    );
    const useFramedOverlay = Boolean(
      hasPhoto &&
        (spec.mediaRole || hasSecondaryPhoto || spec.mediaUrl)
    );
    const useFullBleedBackdrop = hasPhoto && !useFramedOverlay;

    // 1. Studio atmospheric gradient backdrop OR verified documentary full-bleed photo
    const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
    bgGrad.addColorStop(0, palette.stops[0]);
    bgGrad.addColorStop(0.52, palette.stops[1]);
    bgGrad.addColorStop(1, palette.stops[2]);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    if (useFullBleedBackdrop && backgroundImage) {
      drawCoverPhotoBackdrop(ctx, backgroundImage, width, height, progress);
    }

    const cacheKey = [
      "layered-illustration-v3",
      stylePreset,
      width,
      height,
      spec.moodTone ?? (isDramatic ? "dramatic" : "neutral"),
      spec.title ?? "",
      spec.layers
        .map(
          (l) =>
            `${l.id}|${l.shape}|${l.label ?? ""}|${l.xNorm}|${l.yNorm}|${l.scale ?? 1}|${l.parallaxSpeed ?? 1}|${l.color ?? ""}`
        )
        .join(";"),
    ].join("::");

    const cached = cache.get(segmentId, cacheKey, () =>
      buildCachedLayeredScene(ctx, spec, context)
    );

    // 2. Render each layer back-to-front with subtle depth parallax inside primaryStage
    const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;
    cached.layers.forEach((item) => {
      const { layer } = item;
      if (
        activePressCard &&
        (layer.shape === "badge" || layer.shape === "caption-tag")
      ) {
        return;
      }
      if (hasPhoto && (layer.shape === "horizon" || layer.shape === "silhouette")) {
        return;
      }

      const parallaxX =
        (progress - 0.5) * stage.width * 0.08 * item.parallaxSpeed;
      const parallaxY =
        Math.sin(progress * Math.PI) * stage.height * 0.014 * item.parallaxSpeed;
      const cx = item.baseX + parallaxX;
      const cy = item.baseY + parallaxY;

      ctx.save();

      if (layer.shape === "sky") {
        const radius = stage.width * 0.44 * item.scale;
        const orb = ctx.createRadialGradient(cx, cy, 8, cx, cy, radius);
        orb.addColorStop(0, item.resolvedColor);
        orb.addColorStop(0.55, "rgba(56, 189, 248, 0.14)");
        orb.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = orb;
        ctx.fillRect(0, 0, width, height);

        ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.48, 0, Math.PI * 2);
        ctx.stroke();
      } else if (layer.shape === "horizon") {
        const amp = Math.round(height * 0.055 * item.scale);
        ctx.fillStyle = item.resolvedColor;
        ctx.beginPath();
        ctx.moveTo(-40, height);
        ctx.lineTo(-40, cy);
        ctx.bezierCurveTo(
          width * 0.25 + parallaxX * 0.4,
          cy - amp,
          width * 0.55 + parallaxX * 0.6,
          cy + amp * 0.65,
          width + 40,
          cy - amp * 0.35
        );
        ctx.lineTo(width + 40, height);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (layer.shape === "silhouette" && item.silhouettePath) {
        const unitScale = stage.width * 0.0042 * item.scale;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(unitScale, unitScale);
        ctx.shadowColor = "rgba(0, 0, 0, 0.48)";
        ctx.shadowBlur = 22;
        ctx.fillStyle = item.resolvedColor;
        ctx.fill(item.silhouettePath);
        ctx.lineWidth = 2.5 / Math.max(0.5, unitScale);
        ctx.strokeStyle = "rgba(226, 232, 240, 0.38)";
        ctx.stroke(item.silhouettePath);
        ctx.restore();
      } else if (layer.shape === "prop" && item.propPath) {
        const unitScale = stage.width * 0.0028 * item.scale;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(unitScale, unitScale);
        ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = 16;
        ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
        ctx.fill(item.propPath);
        ctx.lineWidth = 3 / Math.max(0.5, unitScale);
        ctx.strokeStyle = item.resolvedColor;
        ctx.stroke(item.propPath);
        ctx.restore();
      } else if (layer.shape === "badge" && item.labelLines.length > 0) {
        const bx = clamp(
          cx - item.badgeWidth / 2,
          stage.left,
          stage.right - item.badgeWidth
        );
        const by = clamp(
          cy - item.badgeHeight / 2,
          stage.top + 8,
          stage.bottom - item.badgeHeight
        );

        ctx.shadowColor = styleTokens.cards.shadowColor;
        ctx.shadowBlur = styleTokens.cards.shadowBlur;
        ctx.fillStyle = item.resolvedColor;
        ctx.beginPath();
        ctx.roundRect(
          bx,
          by,
          item.badgeWidth,
          item.badgeHeight,
          isE24 ? styleTokens.cards.badgeRadius : item.badgeHeight / 2
        );
        ctx.fill();
        ctx.strokeStyle = styleTokens.cards.cardBorder;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.fillStyle = theme.text.primary;
        ctx.font = `800 ${item.fontSize}px ${styleTokens.subtitle.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lineH = item.fontSize * 1.22;
        const startTextY =
          by + item.badgeHeight / 2 - ((item.labelLines.length - 1) * lineH) / 2;
        item.labelLines.forEach((lineText, lIdx) => {
          ctx.fillText(lineText, bx + item.badgeWidth / 2, startTextY + lIdx * lineH);
        });
      } else if (layer.shape === "caption-tag" && item.labelLines.length > 0) {
        const bx = clamp(
          cx - item.badgeWidth / 2,
          stage.left,
          stage.right - item.badgeWidth
        );
        const by = clamp(
          cy - item.badgeHeight / 2,
          stage.top + 8,
          stage.bottom - item.badgeHeight
        );

        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, by + item.badgeHeight);
        ctx.lineTo(cx, Math.min(stage.bottom, by + item.badgeHeight + 22));
        ctx.stroke();

        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(
          cx,
          Math.min(stage.bottom, by + item.badgeHeight + 22),
          5,
          0,
          Math.PI * 2
        );
        ctx.fill();

        ctx.fillStyle = item.resolvedColor;
        ctx.beginPath();
        ctx.roundRect(
          bx,
          by,
          item.badgeWidth,
          item.badgeHeight,
          isE24 ? styleTokens.cards.smallRadius : 10
        );
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.fillStyle = theme.text.primary;
        ctx.font = `700 ${item.fontSize}px ${styleTokens.subtitle.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lineH = item.fontSize * 1.22;
        const startTextY =
          by + item.badgeHeight / 2 - ((item.labelLines.length - 1) * lineH) / 2;
        item.labelLines.forEach((lineText, lIdx) => {
          ctx.fillText(lineText, bx + item.badgeWidth / 2, startTextY + lIdx * lineH);
        });
      }

      if (
        !activePressCard &&
        (layer.shape === "silhouette" || layer.shape === "prop") &&
        item.labelLines.length > 0
      ) {
        const captionY = clamp(
          cy + stage.width * 0.14 * item.scale,
          stage.top + 16,
          stage.bottom - item.fontSize * 2.2
        );
        ctx.fillStyle = theme.text.secondary;
        ctx.font = `700 ${item.fontSize}px ${styleTokens.subtitle.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
        ctx.shadowBlur = 10;
        item.labelLines.forEach((lineText, lIdx) => {
          ctx.fillText(
            lineText,
            clamp(cx, stage.left + 80, stage.right - 80),
            captionY + lIdx * item.fontSize * 1.25
          );
        });
      }

      ctx.restore();
    });

    // 3. Documentary Press Clipping Card (with yellow keyword marker highlights) OR crisp scene title
    let framedTopY = stage.top + 8;
    if (activePressCard) {
      const topY = stage.top + 8;
      const pressCardBounds = drawPressClippingCard(ctx, {
        pressCard: activePressCard,
        safeZone: stage,
        width,
        height,
        isVertical,
        progress,
        cleanCaption,
        stylePreset,
        topY,
        compact: useFramedOverlay,
      });
      framedTopY = pressCardBounds.bottom + 14;
    } else if (cached.titleLines.length > 0) {
      ctx.save();
      ctx.fillStyle = theme.text.primary;
      ctx.font = `800 ${cached.titleFontSize}px ${styleTokens.subtitle.fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
      ctx.shadowBlur = 10;
      cached.titleLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          cached.titleX,
          cached.titleY + idx * cached.titleFontSize * 1.2
        );
      });
      ctx.restore();
      framedTopY =
        cached.titleY + cached.titleLines.length * cached.titleFontSize * 1.2 + 16;
    }

    // 4. Framed Documentary Photo / 2-Panel Split / Circular Leader Portrait Overlay
    if (useFramedOverlay && backgroundImage) {
      const attributionText = formatSceneMediaAttribution(
        spec.mediaAttribution,
        spec.mediaLicense,
        spec.sourceLabel
      );
      const isAiGenerated =
        spec.provenance === "AI_RECONSTRUCTION" ||
        Boolean(spec.isAiGenerated) ||
        Boolean(spec.aiProvenance);

      drawFramedDocumentaryMedia(ctx, {
        primaryImage: backgroundImage,
        secondaryImage: context.secondaryBackgroundImage,
        mediaRole: spec.mediaRole,
        safeZone: stage,
        canvasWidth: width,
        canvasHeight: height,
        isVertical,
        progress,
        stylePreset,
        attributionText: attributionText || undefined,
        isAiGenerated,
        aiDisclosureText:
          spec.aiProvenance?.trim() || (isAiGenerated ? "Illustration IA" : undefined),
        minTopY: framedTopY,
        maxBottomY: stage.bottom - 14,
        compactInset: Boolean(activePressCard),
        suppressAttributionPill: Boolean(
          context.suppressAttributionPill || context.editorialLayoutMode === "broadcast-split"
        ),
      });
    }
  },
};
