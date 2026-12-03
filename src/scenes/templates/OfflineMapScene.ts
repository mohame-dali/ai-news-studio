import * as d3 from "d3";
import * as topojson from "topojson-client";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import worldTopology from "@/assets/maps/world-europe-france.topo.json";
import {
  formatFrenchNumber,
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import type { OfflineMapSceneSpec, SceneRenderContext, SceneTemplateRenderer } from "../types";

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
  highlightedRegionPath: Path2D | null;
  highlightedName: string | null;
  primaryPt: [number, number];
  secondaryPt: [number, number] | null;
  routePts: Array<[number, number]>;
  showFranceRegions: boolean;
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
  context: SceneRenderContext
): CachedMapGeometry {
  const { width, height, safeZone } = context;
  const regionFocus = inferRegionFocus(spec);
  const { lat, lon } = spec.location;

  const centerLon = spec.secondaryLocation
    ? (lon + spec.secondaryLocation.lon) / 2
    : lon;
  const centerLat = spec.secondaryLocation
    ? (lat + spec.secondaryLocation.lat) / 2
    : lat;

  const baseDim = Math.min(safeZone.width, safeZone.height);
  const zoomStart = Math.max(1, spec.location.zoomStart ?? (regionFocus === "france" ? 6 : regionFocus === "europe" ? 4 : 2));

  let projection: d3.GeoProjection;
  if (regionFocus === "world" && zoomStart <= 2.4 && !spec.secondaryLocation) {
    projection = d3
      .geoNaturalEarth1()
      .scale(baseDim * 0.34 * Math.min(2.2, zoomStart * 0.7))
      .center([centerLon * 0.35, centerLat * 0.35])
      .translate([width / 2, height * 0.46]);
  } else {
    const scaleFactor =
      regionFocus === "france"
        ? baseDim * (1.8 + (zoomStart - 4) * 0.38)
        : regionFocus === "europe"
        ? baseDim * (0.82 + (zoomStart - 3) * 0.25)
        : baseDim * (0.38 + zoomStart * 0.18);

    projection = d3
      .geoMercator()
      .center([centerLon, centerLat])
      .scale(Math.max(baseDim * 0.28, scaleFactor))
      .translate([width / 2, height * 0.46]);
  }

  const pathGenerator = d3.geoPath(projection);
  const highlightedCountry = findMatchingCountry(spec);
  const highlightedRegion =
    regionFocus === "france" || highlightedCountry?.properties?.iso2 === "FR"
      ? findMatchingFranceRegion(lon, lat)
      : undefined;

  const primaryPt = (projection([lon, lat]) as [number, number] | null) || [
    width / 2,
    height * 0.46,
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
  stylePreset?: EditorialStylePresetId
): void {
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const isE24 = stylePreset === "e24-modern";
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
  const preferredY = y - boxH - fontSize * 1.1;
  const boxY =
    preferredY >= safeZone.top + fontSize * 2.2
      ? preferredY
      : Math.min(safeZone.bottom - boxH - 12, y + fontSize * 1.2);
  const boxRadius = isE24 ? styleTokens.cards.smallRadius : 10;

  ctx.shadowColor = styleTokens.cards.shadowColor;
  ctx.shadowBlur = styleTokens.cards.shadowBlur;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = isE24 ? styleTokens.theme.tvChrome.pillBg : "rgba(8, 19, 41, 0.92)";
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
  ctx.fillStyle = styleTokens.theme.text.primary;
  ctx.font = `800 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.fillText(label, boxX + padX, boxY + padY * 0.85, boxW - padX * 2);

  if (sublabel) {
    ctx.fillStyle = styleTokens.theme.text.secondary;
    ctx.font = `600 ${subFontSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.fillText(
      sublabel,
      boxX + padX,
      boxY + padY * 0.85 + fontSize * 1.18,
      boxW - padX * 2
    );
  }
  ctx.restore();
}

export const offlineMapRenderer: SceneTemplateRenderer<OfflineMapSceneSpec> = {
  type: "offline-map",
  label: "Carte Vectorielle Hors-Ligne (d3-geo)",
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
    } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";

    const cacheKey = [
      "offline-map-v1",
      stylePreset,
      width,
      height,
      spec.location.lat.toFixed(4),
      spec.location.lon.toFixed(4),
      spec.location.zoomStart ?? 6,
      spec.regionFocus ?? "auto",
      spec.countryCode ?? "",
      spec.secondaryLocation
        ? `${spec.secondaryLocation.lat.toFixed(4)},${spec.secondaryLocation.lon.toFixed(4)}`
        : "",
    ].join(":");

    const cached = cache.get(segmentId, cacheKey, () =>
      buildCachedMapGeometry(spec, context)
    );

    // 1. Deep ocean backdrop
    const oceanGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.44,
      width * 0.08,
      width * 0.5,
      height * 0.46,
      Math.max(width, height) * 0.72
    );
    oceanGrad.addColorStop(0, isE24 ? "#1E1968" : "#0f274a");
    oceanGrad.addColorStop(0.55, isE24 ? "#120F3F" : "#08152b");
    oceanGrad.addColorStop(1, isE24 ? "#070617" : "#030812");
    ctx.fillStyle = oceanGrad;
    ctx.fillRect(0, 0, width, height);

    // 2. Smooth interpolated camera pan & zoom using pre-projected Path2D geometry
    const eased =
      progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;

    const zoomStart = spec.location.zoomStart ?? 6;
    const zoomEnd = spec.location.zoomEnd ?? zoomStart * 1.12;
    const relZoom = Math.max(0.75, Math.min(1.6, 1 + ((zoomEnd - zoomStart) / Math.max(1, zoomStart)) * eased));

    const anchorX = cached.primaryPt[0];
    const anchorY = cached.primaryPt[1];
    const panDriftX = (0.5 - eased) * width * 0.025;
    const panDriftY = (0.5 - eased) * height * 0.015;

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.scale(relZoom, relZoom);
    ctx.translate(-anchorX + panDriftX, -anchorY + panDriftY);

    if (cached.graticulePath) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.11)";
      ctx.lineWidth = 1 / relZoom;
      ctx.stroke(cached.graticulePath);
    }

    if (cached.countriesPath) {
      ctx.fillStyle = "#162d4d";
      ctx.fill(cached.countriesPath);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
      ctx.lineWidth = 1.25 / relZoom;
      ctx.stroke(cached.countriesPath);
    }

    if (cached.franceRegionsPath) {
      ctx.fillStyle = "rgba(30, 58, 138, 0.35)";
      ctx.fill(cached.franceRegionsPath);
      ctx.strokeStyle = "rgba(147, 197, 253, 0.35)";
      ctx.lineWidth = 1 / relZoom;
      ctx.stroke(cached.franceRegionsPath);
    }

    if (cached.highlightedCountryPath) {
      ctx.fillStyle = isE24 ? "rgba(51, 35, 196, 0.48)" : "rgba(44, 79, 227, 0.42)";
      ctx.fill(cached.highlightedCountryPath);
      ctx.strokeStyle = theme.accent.brightBlue;
      ctx.lineWidth = 2.2 / relZoom;
      ctx.stroke(cached.highlightedCountryPath);
    }

    if (cached.highlightedRegionPath) {
      ctx.fillStyle = isE24 ? "rgba(255, 41, 68, 0.25)" : "rgba(250, 204, 21, 0.25)";
      ctx.fill(cached.highlightedRegionPath);
      ctx.strokeStyle = isE24 ? theme.accent.alertRed : theme.accent.highlightYellow;
      ctx.lineWidth = 2.2 / relZoom;
      ctx.stroke(cached.highlightedRegionPath);
    }

    // 3. Animated route arc (if secondaryLocation provided)
    if (cached.routePts.length > 1) {
      const revealCount = Math.max(
        2,
        Math.ceil(cached.routePts.length * Math.min(1, eased * 1.2))
      );
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cached.routePts[0][0], cached.routePts[0][1]);
      for (let i = 1; i < revealCount; i++) {
        ctx.lineTo(cached.routePts[i][0], cached.routePts[i][1]);
      }
      ctx.strokeStyle = spec.accentColor || (isE24 ? theme.accent.alertRed : theme.accent.highlightYellow);
      ctx.lineWidth = 3.2 / relZoom;
      ctx.setLineDash([8 / relZoom, 6 / relZoom]);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Compute screen-space coordinates for pins after camera transform
    const toScreen = (pt: [number, number]): [number, number] => [
      anchorX + (pt[0] - anchorX + panDriftX) * relZoom,
      anchorY + (pt[1] - anchorY + panDriftY) * relZoom,
    ];

    const [sx, sy] = toScreen(cached.primaryPt);
    const pinAccent = spec.accentColor || (isE24 ? theme.accent.alertRed : theme.accent.highlightYellow);

    // 4. Pulsing location marker
    const pulse = (progress * 2) % 1;
    ctx.save();
    ctx.strokeStyle = isE24
      ? `rgba(255, 41, 68, ${(1 - pulse) * 0.85})`
      : `rgba(250, 204, 21, ${(1 - pulse) * 0.85})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sx, sy, 12 + pulse * 38, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = isE24 ? "rgba(255, 41, 68, 0.25)" : "rgba(250, 204, 21, 0.25)";
    ctx.beginPath();
    ctx.arc(sx, sy, 18, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = pinAccent;
    ctx.beginPath();
    ctx.arc(sx, sy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.backdrop.neutralStops[0];
    ctx.stroke();

    // Optional secondary endpoint pin
    if (cached.secondaryPt && eased > 0.25) {
      const [dx, dy] = toScreen(cached.secondaryPt);
      ctx.fillStyle = theme.accent.brightBlue;
      ctx.beginPath();
      ctx.arc(dx, dy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();

      if (spec.secondaryLabel) {
        const sFont = Math.max(12, Math.round(safeZone.width * 0.028));
        ctx.font = `700 ${sFont}px sans-serif`;
        ctx.fillStyle = theme.text.secondary;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(spec.secondaryLabel, dx, dy + 12);
      }
    }
    ctx.restore();

    // 5. Place callout card inside safeZone
    const primaryLabel =
      spec.placeName || spec.title || cached.highlightedName || "Repère géographique";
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
      spec.subtitle || `${latStr}° ${latDir} · ${lonStr}° ${lonDir}`;

    drawCalloutPill(
      ctx,
      sx,
      sy,
      primaryLabel,
      coordSub,
      pinAccent,
      safeZone,
      isVertical,
      stylePreset
    );
  },
};
