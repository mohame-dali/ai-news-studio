import * as d3 from "d3";
import * as topojson from "topojson-client";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import worldTopology from "@/assets/maps/world-europe-france.topo.json";
import {
  formatFrenchNumber,
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import {
  drawClippedCountryFlagFill,
  getFlagPaletteForCountry,
} from "./geoFlagPalettes";
import { drawPressClippingCard } from "./pressClippingCard";
import {
  drawFramedDocumentaryMedia,
  formatSceneMediaAttribution,
  computeLeaderLineProgress,
} from "./framedMediaOverlay";
import { getSocialSafeZoneGrid } from "../renderSpec";
import type { OfflineMapSceneSpec, SceneRenderContext, SceneTemplateRenderer } from "../types";

/**
 * Deterministic Flag-to-Terrain dissolve curve on segment `progress`:
 * - [0.00 -> 0.35]: full crisp flag/accent opacity (0.88)
 * - [0.35 -> 0.75]: smooth dissolve (0.88 -> 0.28) revealing underlying terrain
 * - [0.75 -> 1.00]: settled terrain translucency (0.28) with crisp #FFFFFF outline
 */
export function computeFlagTerrainDissolveAlpha(progress: number): number {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  if (p <= 0.35) return 0.88;
  if (p >= 0.75) return 0.28;
  const t = (p - 0.35) / 0.4;
  return 0.88 - t * (0.88 - 0.28);
}

function normalizeDatePillToken(raw?: string | null): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Suppresses the standalone top-right map date stamp pill when the top-left
 * broadcast TV chrome already displays the same date (e.g. "18 décembre").
 */
export function shouldRenderMapDateStampPill(params: {
  dateLabel?: string | null;
  sourceDate?: string | null;
  hasBroadcastChromeDate?: boolean;
}): boolean {
  const effective = String(params.dateLabel || params.sourceDate || "").trim();
  if (!effective) return false;

  const chromeDate = params.hasBroadcastChromeDate
    ? String(params.sourceDate || "").trim()
    : "";
  if (!chromeDate) return true;

  const normEffective = normalizeDatePillToken(effective);
  const normChrome = normalizeDatePillToken(chromeDate);
  if (!normEffective) return false;
  if (normEffective === normChrome) return false;

  // Treat "18 decembre 2025" vs "18 decembre" as duplicates
  const dayMonthRe = /^(\d{1,2}\s+[a-z]+)/;
  const effDm = normEffective.match(dayMonthRe)?.[1];
  const chromeDm = normChrome.match(dayMonthRe)?.[1];
  if (effDm && chromeDm && effDm === chromeDm) {
    return false;
  }

  return true;
}

/**
 * Determines whether a dual-entity/opponent `VS` map overlay should render.
 * Strictly returns `false` for single-country domestic beats (e.g., France / Paris)
 * and `true` only when framing a genuine confrontation between two distinct actors/countries.
 */
export function shouldShowVsMapOverlay(params: {
  isDualPerspective?: boolean;
  comparisonMode?: string;
  countryCodes?: string[];
  countries?: string[];
  headline?: string;
  entities?: string[];
}): boolean {
  const uniqueCountries = new Set(
    [...(params.countryCodes || []), ...(params.countries || [])]
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean)
  );
  if (uniqueCountries.size >= 2) {
    return Boolean(
      params.isDualPerspective ||
        params.comparisonMode === "dual" ||
        params.comparisonMode === "DUAL_PERSPECTIVE" ||
        params.comparisonMode === "versus"
    );
  }
  const uniqueEntities = new Set(
    (params.entities || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  if (
    uniqueEntities.size >= 2 &&
    (params.isDualPerspective ||
      params.comparisonMode === "DUAL_PERSPECTIVE" ||
      params.comparisonMode === "dual")
  ) {
    return true;
  }
  if (
    params.headline &&
    /\b(?:vs\.?|contre|face\s+[àa]|affrontement|duel)\b/i.test(params.headline) &&
    uniqueCountries.size >= 2
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministic easeInOutCubic camera `flyTo` zoom curve on segment `progress`:
 * - [0.00 -> 0.45]: smooth zoom from `0.86` wide tactical context into `1.16` target lock
 * - [0.45 -> 1.00]: settled at `1.16` while pulsing beacon and leader line lock on city pin
 */
export function computeMapFlyToZoom(progress: number): number {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const t = Math.min(1, p / 0.45);
  const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  return 0.86 + (1.16 - 0.86) * eased;
}

interface CountryProps {
  name: string;
  iso2?: string;
}

interface FranceRegionProps {
  name: string;
  code?: string;
}

const topologyAny = worldTopology as unknown as Parameters<typeof topojson.feature>[0] & {
  objects: {
    countries: Parameters<typeof topojson.feature>[1];
    franceRegions: Parameters<typeof topojson.feature>[1];
  };
};

const countriesCollection = topojson.feature(
  topologyAny,
  topologyAny.objects.countries
) as unknown as FeatureCollection<Geometry, CountryProps>;

const franceRegionsCollection = topojson.feature(
  topologyAny,
  topologyAny.objects.franceRegions
) as unknown as FeatureCollection<Geometry, FranceRegionProps>;

const graticuleGeo = d3.geoGraticule10();

interface CachedMapGeometry {
  graticulePath: Path2D | null;
  countriesPath: Path2D | null;
  franceRegionsPath: Path2D | null;
  highlightedCountryPath: Path2D | null;
  highlightedCountryBounds: { x: number; y: number; w: number; h: number } | null;
  highlightedCountryIso2: string | null;
  highlightedRegionPath: Path2D | null;
  highlightedName: string | null;
  primaryPt: [number, number];
  secondaryPt: [number, number] | null;
  routePts: Array<[number, number]>;
  showFranceRegions: boolean;
  isGlobeMode: boolean;
}

function toPath2D(svgPath: string | null | undefined): Path2D | null {
  if (!svgPath || !svgPath.trim()) return null;
  try {
    return new Path2D(svgPath);
  } catch {
    return null;
  }
}

function inferRegionFocus(
  spec: OfflineMapSceneSpec
): "france" | "europe" | "world" {
  if (spec.regionFocus) return spec.regionFocus;

  const { lat, lon } = spec.location;
  const zoom = spec.location.zoomStart ?? 6;
  if (lat >= 41 && lat <= 51.5 && lon >= -5.5 && lon <= 10 && zoom >= 5) {
    return "france";
  }
  if (lat >= 34 && lat <= 71 && lon >= -12 && lon <= 42 && zoom >= 3.5) {
    return "europe";
  }
  return "world";
}

function findMatchingCountry(
  spec: OfflineMapSceneSpec
): Feature<Geometry, CountryProps> | undefined {
  const code = spec.countryCode?.trim().toUpperCase();
  if (code) {
    const byCode = countriesCollection.features.find(
      (f) =>
        String(f.id || "").toUpperCase() === code ||
        f.properties?.iso2?.toUpperCase() === code
    );
    if (byCode) return byCode;
  }

  const coords: [number, number] = [spec.location.lon, spec.location.lat];
  return countriesCollection.features.find((f) => d3.geoContains(f, coords));
}

function findMatchingFranceRegion(
  lon: number,
  lat: number
): Feature<Geometry, FranceRegionProps> | undefined {
  const coords: [number, number] = [lon, lat];
  return franceRegionsCollection.features.find((f) => d3.geoContains(f, coords));
}

function buildCachedMapGeometry(
  spec: OfflineMapSceneSpec,
  context: SceneRenderContext,
  hasPressCard: boolean
): CachedMapGeometry {
  const { width, height, safeZone, mapViewportRect } = context;
  const regionFocus = inferRegionFocus(spec);
  const { lat, lon } = spec.location;

  const centerLon = spec.secondaryLocation
    ? (lon + spec.secondaryLocation.lon) / 2
    : lon;
  const centerLat = spec.secondaryLocation
    ? (lat + spec.secondaryLocation.lat) / 2
    : lat;

  const baseDim = mapViewportRect
    ? Math.min(mapViewportRect.width, mapViewportRect.height) * 1.12
    : Math.min(safeZone.width, safeZone.height);
  const zoomStart = Math.max(
    1,
    spec.location.zoomStart ?? (regionFocus === "france" ? 6 : regionFocus === "europe" ? 4 : 2)
  );
  const isMiddleSubtitle = context.segment.style === "middle";
  const mapCenterX = mapViewportRect
    ? mapViewportRect.left + mapViewportRect.width / 2
    : width / 2;
  const mapCenterY = mapViewportRect
    ? mapViewportRect.top + mapViewportRect.height * 0.56
    : hasPressCard
    ? height * 0.54
    : isMiddleSubtitle
    ? height * 0.28
    : height * 0.45;

  // Globe overview framing ONLY when explicitly marked as a multi-story world roundup
  const isGlobeMode =
    spec.isWorldRoundup === true &&
    regionFocus === "world" &&
    zoomStart <= 2.4 &&
    !spec.secondaryLocation;

  let projection: d3.GeoProjection;
  if (isGlobeMode) {
    projection = d3
      .geoNaturalEarth1()
      .scale(baseDim * 0.34 * Math.min(2.2, zoomStart * 0.7))
      .center([centerLon * 0.35, centerLat * 0.35])
      .translate([mapCenterX, mapCenterY]);
  } else {
    const scaleFactor =
      regionFocus === "france"
        ? baseDim * (1.8 + (zoomStart - 4) * 0.38)
        : regionFocus === "europe"
        ? baseDim * (0.82 + (zoomStart - 3) * 0.25)
        : baseDim * (0.42 + zoomStart * 0.18);

    projection = d3
      .geoMercator()
      .center([centerLon, centerLat])
      .scale(Math.max(baseDim * 0.28, scaleFactor))
      .translate([mapCenterX, mapCenterY]);
  }

  const pathGenerator = d3.geoPath(projection);
  const highlightedCountry = findMatchingCountry(spec);
  const highlightedRegion =
    regionFocus === "france" || highlightedCountry?.properties?.iso2 === "FR"
      ? findMatchingFranceRegion(lon, lat)
      : undefined;

  let highlightedCountryBounds: { x: number; y: number; w: number; h: number } | null = null;
  if (highlightedCountry) {
    const b = pathGenerator.bounds(highlightedCountry);
    if (
      Number.isFinite(b[0][0]) &&
      Number.isFinite(b[0][1]) &&
      Number.isFinite(b[1][0]) &&
      Number.isFinite(b[1][1])
    ) {
      highlightedCountryBounds = {
        x: b[0][0],
        y: b[0][1],
        w: Math.max(12, b[1][0] - b[0][0]),
        h: Math.max(12, b[1][1] - b[0][1]),
      };
    }
  }

  const primaryPt = (projection([lon, lat]) as [number, number] | null) || [
    mapCenterX,
    mapCenterY,
  ];
  const secondaryPt = spec.secondaryLocation
    ? ((projection([
        spec.secondaryLocation.lon,
        spec.secondaryLocation.lat,
      ]) as [number, number] | null) ?? null)
    : null;

  const routePts: Array<[number, number]> = [];
  if (spec.secondaryLocation) {
    const interp = d3.geoInterpolate(
      [lon, lat],
      [spec.secondaryLocation.lon, spec.secondaryLocation.lat]
    );
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const pt = projection(interp(i / steps)) as [number, number] | null;
      if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        routePts.push(pt);
      }
    }
  }

  return {
    graticulePath: toPath2D(pathGenerator(graticuleGeo)),
    countriesPath: toPath2D(pathGenerator(countriesCollection)),
    franceRegionsPath:
      regionFocus === "france" || highlightedCountry?.properties?.iso2 === "FR"
        ? toPath2D(pathGenerator(franceRegionsCollection))
        : null,
    highlightedCountryPath: highlightedCountry
      ? toPath2D(pathGenerator(highlightedCountry))
      : null,
    highlightedCountryBounds,
    highlightedCountryIso2:
      highlightedCountry?.properties?.iso2 || spec.countryCode || null,
    highlightedRegionPath: highlightedRegion
      ? toPath2D(pathGenerator(highlightedRegion))
      : null,
    highlightedName:
      highlightedRegion?.properties?.name ||
      highlightedCountry?.properties?.name ||
      null,
    primaryPt,
    secondaryPt,
    routePts,
    showFranceRegions:
      regionFocus === "france" || highlightedCountry?.properties?.iso2 === "FR",
    isGlobeMode,
  };
}

function drawCalloutPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  sublabel: string | undefined,
  accentColor: string,
  safeZone: SceneRenderContext["safeZone"],
  isVertical: boolean,
  stylePreset?: EditorialStylePresetId,
  minTopY?: number,
  maxBottomY?: number
): { x: number; y: number; width: number; height: number } {
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const fontSize = Math.max(15, Math.round(safeZone.width * (isVertical ? 0.036 : 0.022)));
  const subFontSize = Math.max(12, Math.round(fontSize * 0.72));
  ctx.save();

  ctx.font = `800 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  const titleW = ctx.measureText(label).width;
  ctx.font = `600 ${subFontSize}px ${styleTokens.subtitle.fontFamily}`;
  const subW = sublabel ? ctx.measureText(sublabel).width : 0;

  const padX = fontSize * 0.85;
  const padY = fontSize * 0.55;
  const boxW = Math.min(safeZone.width * 0.78, Math.max(titleW, subW) + padX * 2);
  const boxH = sublabel
    ? fontSize * 1.15 + subFontSize * 1.2 + padY * 1.9
    : fontSize * 1.2 + padY * 1.6;

  const boxX = Math.max(
    safeZone.left,
    Math.min(x - boxW / 2, safeZone.right - boxW)
  );
  const minAllowedTop = minTopY ?? safeZone.top + fontSize * 2.2;
  const maxAllowedTop = (maxBottomY ?? safeZone.bottom - 12) - boxH;
  const preferredY = y - boxH - fontSize * 1.1;
  const rawBoxY =
    preferredY >= minAllowedTop
      ? preferredY
      : Math.min(maxAllowedTop, Math.max(minAllowedTop, y + fontSize * 1.2));
  const boxY = Math.max(minAllowedTop, Math.min(rawBoxY, Math.max(minAllowedTop, maxAllowedTop)));
  const boxRadius = 10;

  ctx.shadowColor = "rgba(2, 6, 23, 0.55)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, boxRadius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = accentColor;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, boxRadius);
  ctx.stroke();

  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#F8FAFC";
  ctx.font = `800 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.fillText(label, boxX + padX, boxY + padY * 0.85, boxW - padX * 2);

  if (sublabel) {
    ctx.fillStyle = "#CBD5E1";
    ctx.font = `600 ${subFontSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.fillText(
      sublabel,
      boxX + padX,
      boxY + padY * 0.85 + fontSize * 1.18,
      boxW - padX * 2
    );
  }
  ctx.restore();
  return { x: boxX, y: boxY, width: boxW, height: boxH };
}

function drawDateStampPill(
  ctx: CanvasRenderingContext2D,
  dateLabel: string,
  stage: SceneRenderContext["safeZone"],
  width: number,
  isVertical: boolean,
  stylePreset?: EditorialStylePresetId
): void {
  const clean = dateLabel.trim();
  if (!clean) return;
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const fontSize = Math.max(12, Math.round(width * (isVertical ? 0.022 : 0.014)));
  const padX = Math.round(fontSize * 0.8);
  const pillH = Math.round(fontSize * 1.85);

  ctx.save();
  ctx.font = `700 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  const pillW = Math.min(stage.width * 0.45, ctx.measureText(clean).width + padX * 2);
  const pillX = stage.right - pillW;
  const pillY = stage.top + 8;

  ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 8);
  ctx.fill();

  ctx.lineWidth = 1.25;
  ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
  ctx.stroke();

  ctx.fillStyle = "#F8FAFC";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(clean, pillX + pillW / 2, pillY + pillH / 2 + 0.5, pillW - padX);
  ctx.restore();
}

export const offlineMapRenderer: SceneTemplateRenderer<OfflineMapSceneSpec> = {
  type: "offline-map",
  label: "Carte Relief & Drapeau Hors-Ligne (d3-geo)",
  render(ctx, spec, context) {
    const {
      width,
      height,
      isVertical,
      progress,
      safeZone,
      cache,
      segmentId,
      stylePreset,
      cleanCaption,
    } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";

    const isBroadcastSplit =
      context.editorialLayoutMode === "broadcast-split" ||
      Boolean(context.mapViewportRect);
    const mapViewport = context.mapViewportRect;
    const activePressCard = isBroadcastSplit
      ? undefined
      : spec.pressCard || context.segment.directorCue?.pressCard;
    const hasPressCard = Boolean(activePressCard);

    const cacheKey = [
      "offline-map-v3",
      stylePreset,
      width,
      height,
      mapViewport
        ? `vp-${mapViewport.left},${mapViewport.top},${mapViewport.width}x${mapViewport.height}`
        : "vp-full",
      spec.location.lat.toFixed(4),
      spec.location.lon.toFixed(4),
      spec.location.zoomStart ?? 6,
      spec.regionFocus ?? "auto",
      spec.isWorldRoundup ? "world-roundup" : "regional",
      hasPressCard ? "with-press" : "map-only",
      context.segment.style === "middle" ? "sub-middle" : "sub-edge",
      spec.countryCode ?? "",
      spec.secondaryLocation
        ? `${spec.secondaryLocation.lat.toFixed(4)},${spec.secondaryLocation.lon.toFixed(4)}`
        : "",
    ].join(":");

    const cached = cache.get(segmentId, cacheKey, () =>
      buildCachedMapGeometry(spec, context, hasPressCard)
    );

    if (mapViewport) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(mapViewport.left, mapViewport.top, mapViewport.width, mapViewport.height);
      ctx.clip();
    }

    // 1. Tactical deep-navy ocean relief backdrop (#06101D -> #0B1D36)
    const oceanCenterX = mapViewport
      ? mapViewport.left + mapViewport.width * 0.5
      : width * 0.5;
    const oceanCenterY = mapViewport
      ? mapViewport.top + mapViewport.height * 0.52
      : height * (hasPressCard ? 0.56 : 0.44);
    const oceanRadius = mapViewport
      ? Math.max(mapViewport.width, mapViewport.height) * 0.78
      : Math.max(width, height) * 0.78;
    const oceanGrad = ctx.createRadialGradient(
      oceanCenterX,
      oceanCenterY,
      (mapViewport ? mapViewport.width : width) * 0.08,
      oceanCenterX,
      oceanCenterY,
      oceanRadius
    );
    oceanGrad.addColorStop(0, "#0B1D36");
    oceanGrad.addColorStop(0.65, "#081629");
    oceanGrad.addColorStop(1, "#06101D");
    ctx.fillStyle = oceanGrad;
    if (mapViewport) {
      ctx.fillRect(mapViewport.left, mapViewport.top, mapViewport.width, mapViewport.height);
    } else {
      ctx.fillRect(0, 0, width, height);
    }

    // 2. Deterministic easeInOutCubic camera `flyTo` zoom/pan curve (0.86 -> 1.16 over [0..0.45])
    const clampedP = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    const flyT = Math.min(1, clampedP / 0.45);
    const flyEase =
      flyT < 0.5
        ? 4 * flyT * flyT * flyT
        : 1 - Math.pow(-2 * flyT + 2, 3) / 2;

    const flyToScale = computeMapFlyToZoom(clampedP);
    const anchorX = cached.primaryPt[0];
    const anchorY = cached.primaryPt[1];
    const panDriftX = (1 - flyEase) * width * 0.032;
    const panDriftY = (1 - flyEase) * height * 0.022;

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.scale(flyToScale, flyToScale);
    ctx.translate(-anchorX + panDriftX, -anchorY + panDriftY);

    if (cached.graticulePath) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
      ctx.lineWidth = 1 / flyToScale;
      ctx.stroke(cached.graticulePath);
    }

    // Multi-layer warm-ochre/copper directional terrain relief hillshade
    if (cached.countriesPath) {
      // Southeast drop-shadow terrain relief offset
      ctx.save();
      ctx.translate(3 / flyToScale, 3 / flyToScale);
      ctx.fillStyle = "rgba(12, 8, 4, 0.52)";
      ctx.fill(cached.countriesPath);
      ctx.restore();

      // Northwest sunlit copper/ochre bevel highlight offset
      ctx.save();
      ctx.translate(-2.2 / flyToScale, -2.2 / flyToScale);
      ctx.fillStyle = "#5C4D3A";
      ctx.fill(cached.countriesPath);
      ctx.restore();

      // Main warm-ochre landmass base
      ctx.save();
      ctx.fillStyle = "#3D3426";
      ctx.fill(cached.countriesPath);
      ctx.restore();

      ctx.strokeStyle = "rgba(214, 195, 165, 0.34)";
      ctx.lineWidth = 1.25 / flyToScale;
      ctx.stroke(cached.countriesPath);
    }

    if (cached.franceRegionsPath) {
      ctx.fillStyle = "rgba(92, 77, 58, 0.36)";
      ctx.fill(cached.franceRegionsPath);
      ctx.strokeStyle = "rgba(226, 208, 178, 0.34)";
      ctx.lineWidth = 1 / flyToScale;
      ctx.stroke(cached.franceRegionsPath);
    }

    // Clipped country polygon with national flag dissolve (0.88 -> 0.28) + glowing 3px #FFFFFF border
    if (cached.highlightedCountryPath) {
      const flagPalette = getFlagPaletteForCountry(
        cached.highlightedCountryIso2 ?? undefined
      );
      const flagAlpha = computeFlagTerrainDissolveAlpha(progress);

      if (flagPalette && cached.highlightedCountryBounds) {
        ctx.save();
        ctx.clip(cached.highlightedCountryPath);
        drawClippedCountryFlagFill(
          ctx,
          flagPalette,
          cached.highlightedCountryBounds,
          flagAlpha
        );
        if (spec.conflictTint) {
          ctx.fillStyle = "rgba(217, 43, 43, 0.30)";
          ctx.fillRect(
            cached.highlightedCountryBounds.x - 4,
            cached.highlightedCountryBounds.y - 4,
            cached.highlightedCountryBounds.w + 8,
            cached.highlightedCountryBounds.h + 8
          );
        }
        ctx.restore();
      } else {
        ctx.save();
        ctx.globalAlpha = flagAlpha;
        ctx.fillStyle = spec.conflictTint
          ? "#D92B2B"
          : isE24
          ? "#3323C4"
          : "#2C4FE3";
        ctx.fill(cached.highlightedCountryPath);
        ctx.restore();
      }

      // Crisp 3px glowing #FFFFFF country border
      ctx.save();
      ctx.shadowColor = "rgba(255, 255, 255, 0.65)";
      ctx.shadowBlur = 10;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 3 / flyToScale;
      ctx.stroke(cached.highlightedCountryPath);
      ctx.restore();
    }

    if (cached.highlightedRegionPath) {
      ctx.fillStyle = spec.conflictTint
        ? "rgba(217, 43, 43, 0.32)"
        : "rgba(250, 204, 21, 0.24)";
      ctx.fill(cached.highlightedRegionPath);
      ctx.strokeStyle = spec.conflictTint ? "#D92B2B" : "#FFFFFF";
      ctx.lineWidth = 2.2 / flyToScale;
      ctx.stroke(cached.highlightedRegionPath);
    }

    // 3. Curved geodesic/Bezier trajectory arc (if secondaryLocation provided)
    if (cached.routePts.length > 1) {
      const revealCount = Math.max(
        2,
        Math.ceil(cached.routePts.length * Math.min(1, flyEase * 1.1))
      );
      const arcColor = spec.accentColor || "#D92B2B";
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cached.routePts[0][0], cached.routePts[0][1]);
      for (let i = 1; i < revealCount; i++) {
        ctx.lineTo(cached.routePts[i][0], cached.routePts[i][1]);
      }
      ctx.shadowColor = "rgba(217, 43, 43, 0.55)";
      ctx.shadowBlur = 10;
      ctx.strokeStyle = arcColor;
      ctx.lineWidth = 3.6 / flyToScale;
      ctx.setLineDash([10 / flyToScale, 6 / flyToScale]);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Subtle radial edge dimming over the terrain canvas
    const edgeDim = ctx.createRadialGradient(
      oceanCenterX,
      oceanCenterY,
      Math.min(mapViewport ? mapViewport.width : width, mapViewport ? mapViewport.height : height) * 0.25,
      oceanCenterX,
      oceanCenterY,
      oceanRadius * 0.92
    );
    edgeDim.addColorStop(0, "rgba(0, 0, 0, 0)");
    edgeDim.addColorStop(1, "rgba(2, 6, 23, 0.42)");
    ctx.fillStyle = edgeDim;
    if (mapViewport) {
      ctx.fillRect(mapViewport.left, mapViewport.top, mapViewport.width, mapViewport.height);
    } else {
      ctx.fillRect(0, 0, width, height);
    }

    // Compute screen-space coordinates for pins after camera transform
    const toScreen = (pt: [number, number]): [number, number] => [
      anchorX + (pt[0] - anchorX + panDriftX) * flyToScale,
      anchorY + (pt[1] - anchorY + panDriftY) * flyToScale,
    ];

    const [sx, sy] = toScreen(cached.primaryPt);
    const beaconRed = "#D92B2B";
    const pinAccent = spec.accentColor || beaconRed;

    // 4. Deterministic dual pulsing radar rings + white-ringed red beacon marker
    const stageGrid = getSocialSafeZoneGrid(width, height, safeZone);
    const stage = mapViewport
      ? {
          left: Math.max(mapViewport.left + 32, stageGrid.primaryStage.left),
          top: mapViewport.top + Math.round(mapViewport.height * 0.18),
          right: Math.min(mapViewport.right - 32, stageGrid.primaryStage.right),
          bottom: mapViewport.bottom - 12,
          width: Math.max(120, Math.min(mapViewport.width - 64, stageGrid.primaryStage.width)),
          height: Math.max(80, mapViewport.height - Math.round(mapViewport.height * 0.18) - 12),
        }
      : stageGrid.primaryStage;
    const clampedProgress = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    const pulse1 = (clampedProgress * 2.2) % 1;
    const pulse2 = (clampedProgress * 2.2 + 0.5) % 1;

    ctx.save();
    ctx.strokeStyle = `rgba(217, 43, 43, ${(1 - pulse1) * 0.85})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sx, sy, 12 + pulse1 * 42, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = `rgba(255, 255, 255, ${(1 - pulse2) * 0.52})`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(sx, sy, 12 + pulse2 * 42, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "rgba(217, 43, 43, 0.28)";
    ctx.beginPath();
    ctx.arc(sx, sy, 18, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = beaconRed;
    ctx.beginPath();
    ctx.arc(sx, sy, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#FFFFFF";
    ctx.stroke();

    // Optional secondary endpoint pin + dark city pill inside primaryStage
    if (cached.secondaryPt && flyEase > 0.2) {
      const [dx, dy] = toScreen(cached.secondaryPt);
      ctx.fillStyle = spec.conflictTint ? beaconRed : theme.accent.brightBlue;
      ctx.beginPath();
      ctx.arc(dx, dy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();

      if (spec.secondaryLabel) {
        const sFont = Math.max(12, Math.round(stage.width * 0.026));
        const secText = spec.secondaryLabel.toUpperCase();
        ctx.font = `800 ${sFont}px ${styleTokens.subtitle.fontFamily}`;
        const secW = ctx.measureText(secText).width + sFont * 1.3;
        const secH = sFont * 1.7;
        const secX = Math.max(
          stage.left,
          Math.min(dx - secW / 2, stage.right - secW)
        );
        const secY = Math.max(
          stage.top,
          Math.min(stage.bottom - secH - 8, dy + 12)
        );
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.beginPath();
        ctx.roundRect(secX, secY, secW, secH, 8);
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
        ctx.stroke();
        ctx.fillStyle = "#F8FAFC";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(secText, secX + secW / 2, secY + secH / 2 + 0.5);
      }
    }
    ctx.restore();

    // 5. Documentary Press Clipping Card (upper primaryStage) + animated leader line + Date Stamp
    let minPillTopY = stage.top + 8;
    const hasBackdropPhoto = Boolean(
      context.backgroundImage && context.backgroundImage.naturalWidth > 0
    );
    if (activePressCard) {
      const cardBounds = drawPressClippingCard(ctx, {
        pressCard: activePressCard,
        safeZone: stage,
        width,
        height,
        isVertical,
        progress: clampedProgress,
        cleanCaption,
        stylePreset,
        topY: stage.top + 8,
        compact: true,
      });
      minPillTopY = cardBounds.bottom + 14;

      if (!hasBackdropPhoto) {
        const lineT = computeLeaderLineProgress(clampedProgress);
        const lineEase = 1 - Math.pow(1 - lineT, 2);
        if (lineEase > 0.01) {
          const targetX = Math.max(
            cardBounds.x + 24,
            Math.min(sx, cardBounds.x + cardBounds.width - 24)
          );
          const targetY = cardBounds.bottom;
          const endX = sx + (targetX - sx) * lineEase;
          const endY = sy + (targetY - sy) * lineEase;

          ctx.save();
          ctx.shadowColor = "rgba(2, 6, 23, 0.7)";
          ctx.shadowBlur = 6;
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(endX, endY);
          ctx.stroke();

          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.arc(endX, endY, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    } else {
      const effectiveDate = spec.dateLabel || context.sourceDate;
      if (
        effectiveDate &&
        shouldRenderMapDateStampPill({
          dateLabel: spec.dateLabel,
          sourceDate: context.sourceDate,
          hasBroadcastChromeDate: Boolean(context.sourceDate && context.sourceDate.trim()),
        })
      ) {
        drawDateStampPill(
          ctx,
          effectiveDate,
          stage,
          width,
          isVertical,
          stylePreset
        );
      }
    }

    // 6. Dark rounded primary city pill inside primaryStage
    const primaryLabel = (
      spec.placeName ||
      spec.title ||
      cached.highlightedName ||
      "Repère géographique"
    ).toUpperCase();
    const latStr = formatFrenchNumber(Math.abs(spec.location.lat), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const lonStr = formatFrenchNumber(Math.abs(spec.location.lon), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const latDir = spec.location.lat >= 0 ? "N" : "S";
    const lonDir = spec.location.lon >= 0 ? "E" : "O";
    const coordSub =
      spec.conflictLabel ||
      spec.subtitle ||
      `${latStr}° ${latDir} · ${lonStr}° ${lonDir}`;

    const maxPillBottomY =
      context.segment.style === "middle"
        ? Math.min(stage.bottom - 12, Math.round(height * 0.37))
        : stage.bottom - 12;

    const calloutRect = drawCalloutPill(
      ctx,
      sx,
      sy,
      primaryLabel,
      coordSub,
      pinAccent,
      stage,
      isVertical,
      stylePreset,
      minPillTopY,
      maxPillBottomY
    );

    // 7. Framed Documentary Photo / 2-Panel Split / Circular Leader Portrait with leader line to map pin
    if (!isBroadcastSplit && hasBackdropPhoto && context.backgroundImage) {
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
        primaryImage: context.backgroundImage,
        secondaryImage: context.secondaryBackgroundImage,
        mediaRole: spec.mediaRole,
        safeZone: stage,
        canvasWidth: width,
        canvasHeight: height,
        isVertical,
        progress: clampedProgress,
        stylePreset,
        pinPt: [sx, sy],
        attributionText: attributionText || undefined,
        isAiGenerated,
        aiDisclosureText:
          spec.aiProvenance?.trim() || (isAiGenerated ? "Illustration IA" : undefined),
        minTopY: minPillTopY,
        maxBottomY: maxPillBottomY,
        avoidRect: calloutRect,
        compactInset: true,
        suppressAttributionPill: Boolean(context.suppressAttributionPill || isBroadcastSplit),
      });
    }

    if (mapViewport) {
      ctx.restore();
    }
  },
};
