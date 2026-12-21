import * as topojson from "topojson-client";
import type { FeatureCollection, Geometry, Position } from "geojson";
import worldTopology from "@/assets/maps/world-europe-france.topo.json";
import { getEditorialStyleTokens, type EditorialStylePresetId } from "@/config/motionConfig";

export type GlobeOpenerLanguage = "fr" | "en" | "ar";

export interface GlobeProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
  lighting: number;
}

export interface GlobeOpenerConfig {
  language?: GlobeOpenerLanguage;
  dateStamp?: string;
  badge?: string;
  accentNumber?: string;
  accentLabel?: string;
  headlines?: string[];
  targetLonDeg?: number;
  targetLatDeg?: number;
  stylePreset?: EditorialStylePresetId;
  safeZone?: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
}

export interface GlobeOpenerRenderResult {
  alpha: number;
  centerLonDeg: number;
  centerLatDeg: number;
  radiusPx: number;
  cx: number;
  cy: number;
}

interface TopologyCountryProps {
  name: string;
  iso2?: string;
}

const topologyAny = worldTopology as unknown as Parameters<typeof topojson.feature>[0] & {
  objects: {
    countries: Parameters<typeof topojson.feature>[1];
  };
};

const countriesCollection = topojson.feature(
  topologyAny,
  topologyAny.objects.countries
) as unknown as FeatureCollection<Geometry, TopologyCountryProps>;

const LAND_RINGS: Position[][] = (() => {
  const rings: Position[][] = [];
  for (const feat of countriesCollection.features) {
    const geom = feat.geometry;
    if (!geom) continue;
    if (geom.type === "Polygon") {
      for (const ring of geom.coordinates) {
        if (ring.length >= 3) rings.push(ring);
      }
    } else if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates) {
        for (const ring of poly) {
          if (ring.length >= 3) rings.push(ring);
        }
      }
    }
  }
  return rings;
})();

const DEG_TO_RAD = Math.PI / 180;

// Normalized Northwest directional sunlight vector in camera space (-X left, +Y up, +Z toward viewer)
const SUN_LEN = Math.hypot(-0.54, 0.56, 0.63);
const SUN_X = -0.54 / SUN_LEN;
const SUN_Y = 0.56 / SUN_LEN;
const SUN_Z = 0.63 / SUN_LEN;

interface StarSeed {
  xNorm: number;
  yNorm: number;
  rNorm: number;
  baseAlpha: number;
  phase: number;
}

const DETERMINISTIC_STARS: StarSeed[] = Array.from({ length: 84 }, (_, idx) => {
  const s1 = Math.sin(idx * 12.9898 + 1.234) * 43758.5453;
  const s2 = Math.sin(idx * 78.233 + 4.567) * 24634.6345;
  const s3 = Math.cos(idx * 39.425 + 2.718) * 19283.4712;
  const frac1 = s1 - Math.floor(s1);
  const frac2 = s2 - Math.floor(s2);
  const frac3 = s3 - Math.floor(s3);
  return {
    xNorm: 0.02 + frac1 * 0.96,
    yNorm: 0.02 + frac2 * 0.96,
    rNorm: 0.8 + frac3 * 1.9,
    baseAlpha: 0.25 + frac3 * 0.6,
    phase: idx * 0.61,
  };
});

/**
 * Pure TypeScript + Canvas 2D orthographic spherical projection with horizon clipping
 * (`cos(c) >= 0`) and Lambertian directional sunlight shading (`lighting` in [0, 1]).
 */
export function projectGlobePoint(
  lonDeg: number,
  latDeg: number,
  centerLonDeg: number,
  centerLatDeg: number,
  radiusPx: number,
  cx: number,
  cy: number
): GlobeProjectedPoint {
  const lam = lonDeg * DEG_TO_RAD;
  const phi = latDeg * DEG_TO_RAD;
  const lam0 = centerLonDeg * DEG_TO_RAD;
  const phi0 = centerLatDeg * DEG_TO_RAD;
  const dLam = lam - lam0;

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const cosDLam = Math.cos(dLam);
  const sinDLam = Math.sin(dLam);

  const sx = cosPhi * sinDLam;
  const sy = cosPhi0 * sinPhi - sinPhi0 * cosPhi * cosDLam;
  const sz = sinPhi0 * sinPhi + cosPhi0 * cosPhi * cosDLam;

  const visible = sz >= 0;
  const x = cx + radiusPx * sx;
  const y = cy - radiusPx * sy;

  const dot = sx * SUN_X + sy * SUN_Y + sz * SUN_Z;
  const lighting = Math.max(0, Math.min(1, dot));

  return { x, y, visible, lighting };
}

function projectToHorizonClamped(
  lonDeg: number,
  latDeg: number,
  centerLonDeg: number,
  centerLatDeg: number,
  radiusPx: number,
  cx: number,
  cy: number
): GlobeProjectedPoint {
  const p = projectGlobePoint(lonDeg, latDeg, centerLonDeg, centerLatDeg, radiusPx, cx, cy);
  if (p.visible) return p;

  const dx = p.x - cx;
  const dy = p.y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4) {
    return { x: cx, y: cy - radiusPx, visible: false, lighting: p.lighting };
  }
  const scale = radiusPx / dist;
  return {
    x: cx + dx * scale,
    y: cy + dy * scale,
    visible: false,
    lighting: p.lighting,
  };
}

function computeRingCentroid(ring: Position[]): { lon: number; lat: number } {
  let sumLon = 0;
  let sumLat = 0;
  const step = ring.length > 24 ? 2 : 1;
  let count = 0;
  for (let i = 0; i < ring.length; i += step) {
    sumLon += ring[i][0];
    sumLat += ring[i][1];
    count += 1;
  }
  return {
    lon: count > 0 ? sumLon / count : 0,
    lat: count > 0 ? sumLat / count : 0,
  };
}

function getLocalizedHeaderParts(language: GlobeOpenerLanguage): {
  prefix: string;
  accent: string;
  suffix: string;
} {
  switch (language) {
    case "en":
      return { prefix: "LAST", accent: "24", suffix: "HOURS" };
    case "ar":
      return { prefix: "آخر", accent: "24", suffix: "ساعة" };
    case "fr":
    default:
      return { prefix: "DERNIÈRES", accent: "24", suffix: "HEURES" };
  }
}

/**
 * Deterministic 3D orthographic globe broadcast opener (`[0, openerDurationSec)`).
 * Renders deep space backdrop + starfield, shaded orthographic sphere with landmass silhouettes,
 * atmospheric blue rim glow, localized header + date badge, and smooth `0.45s` tail crossfade.
 */
export function render3DGlobeOpener(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  localTimeSec: number,
  openerDurationSec = 3.0,
  config: GlobeOpenerConfig = {}
): GlobeOpenerRenderResult {
  const safeDur = Math.max(0.2, Number.isFinite(openerDurationSec) ? openerDurationSec : 3.0);
  const t = Math.max(0, Math.min(safeDur, Number.isFinite(localTimeSec) ? localTimeSec : 0));
  const progress = Math.max(0, Math.min(1, t / safeDur));

  const fadeOutSec = Math.min(0.45, safeDur * 0.35);
  const remaining = safeDur - t;
  const alpha = remaining < fadeOutSec ? Math.max(0, Math.min(1, remaining / fadeOutSec)) : 1;

  const language: GlobeOpenerLanguage = config.language ?? "fr";
  const styleTokens = getEditorialStyleTokens(config.stylePreset);
  const fontFamily = styleTokens.subtitle.fontFamily;
  const hasTickers = Boolean(config.headlines && config.headlines.length > 0);
  const isVertical = height >= width;

  const safeLeft = config.safeZone?.left ?? Math.round(width * 0.06);
  const safeMaxRight = Math.min(
    width * (isVertical ? 960 / 1080 : 0.94),
    config.safeZone?.right ?? width * 0.888
  );
  const safeWidth = Math.max(240, safeMaxRight - safeLeft);
  const centerX = Math.round(width * 0.5);

  const yScale = height / 1920;
  const globeCenterY = hasTickers
    ? Math.round(625 * yScale)
    : Math.round(height * (isVertical ? 0.5 : 0.54));
  const radiusPx = Math.round(
    Math.min(width, height) * (isVertical ? (hasTickers ? 0.22 : 0.31) : 0.27)
  );

  // Smooth deterministic rotation sweeping eastward toward the active region
  const targetLon = Number.isFinite(config.targetLonDeg) ? (config.targetLonDeg as number) : 16;
  const targetLat = Number.isFinite(config.targetLatDeg) ? (config.targetLatDeg as number) : 28;
  const easeOut = 1 - Math.pow(1 - progress, 2.2);
  const centerLonDeg = targetLon - 46 * (1 - easeOut) + progress * 8;
  const centerLatDeg = Math.max(-55, Math.min(55, targetLat * 0.68 + Math.sin(progress * Math.PI) * 5));

  ctx.save();
  ctx.globalAlpha = alpha;

  // 1. Deep-space backdrop (#040812)
  ctx.fillStyle = "#040812";
  ctx.fillRect(0, 0, width, height);

  // Subtle deep atmospheric nebula glow behind globe
  const nebulaGrad = ctx.createRadialGradient(
    centerX,
    globeCenterY,
    radiusPx * 0.4,
    centerX,
    globeCenterY,
    radiusPx * 2.2
  );
  nebulaGrad.addColorStop(0, "rgba(14, 116, 144, 0.16)");
  nebulaGrad.addColorStop(0.55, "rgba(10, 37, 71, 0.12)");
  nebulaGrad.addColorStop(1, "rgba(4, 8, 18, 0)");
  ctx.fillStyle = nebulaGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Deterministic procedural starfield (zero Math.random)
  for (const star of DETERMINISTIC_STARS) {
    const twinkle = 0.72 + 0.28 * Math.sin(t * 2.6 + star.phase);
    ctx.fillStyle = `rgba(226, 232, 240, ${(star.baseAlpha * twinkle).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(star.xNorm * width, star.yNorm * height, star.rNorm, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Outer atmospheric blue rim glow (#38BDF8)
  const atmoRimGrad = ctx.createRadialGradient(
    centerX,
    globeCenterY,
    radiusPx * 0.92,
    centerX,
    globeCenterY,
    radiusPx * 1.18
  );
  atmoRimGrad.addColorStop(0, "rgba(56, 189, 248, 0)");
  atmoRimGrad.addColorStop(0.45, "rgba(56, 189, 248, 0.38)");
  atmoRimGrad.addColorStop(0.75, "rgba(56, 189, 248, 0.12)");
  atmoRimGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
  ctx.fillStyle = atmoRimGrad;
  ctx.beginPath();
  ctx.arc(centerX, globeCenterY, radiusPx * 1.18, 0, Math.PI * 2);
  ctx.fill();

  // 4. Shaded 3D sphere ocean body clipped to horizon circle
  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, globeCenterY, radiusPx, 0, Math.PI * 2);
  ctx.clip();

  const oceanGrad = ctx.createRadialGradient(
    centerX - radiusPx * 0.36,
    globeCenterY - radiusPx * 0.36,
    radiusPx * 0.08,
    centerX,
    globeCenterY,
    radiusPx * 1.05
  );
  oceanGrad.addColorStop(0, "#0A2547");
  oceanGrad.addColorStop(0.62, "#071A34");
  oceanGrad.addColorStop(1, "#051124");
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(centerX - radiusPx - 2, globeCenterY - radiusPx - 2, radiusPx * 2 + 4, radiusPx * 2 + 4);

  // Subtle spherical latitude/longitude graticule arcs
  ctx.strokeStyle = "rgba(56, 189, 248, 0.16)";
  ctx.lineWidth = 1;
  for (let lon = -150; lon <= 180; lon += 30) {
    ctx.beginPath();
    let penDown = false;
    for (let lat = -84; lat <= 84; lat += 6) {
      const pt = projectGlobePoint(lon, lat, centerLonDeg, centerLatDeg, radiusPx, centerX, globeCenterY);
      if (pt.visible) {
        if (!penDown) {
          ctx.moveTo(pt.x, pt.y);
          penDown = true;
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      } else {
        penDown = false;
      }
    }
    ctx.stroke();
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    ctx.beginPath();
    let penDown = false;
    for (let lon = -180; lon <= 180; lon += 6) {
      const pt = projectGlobePoint(lon, lat, centerLonDeg, centerLatDeg, radiusPx, centerX, globeCenterY);
      if (pt.visible) {
        if (!penDown) {
          ctx.moveTo(pt.x, pt.y);
          penDown = true;
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      } else {
        penDown = false;
      }
    }
    ctx.stroke();
  }

  // 5. Projected continental landmass silhouettes with Lambertian shading
  const stepStride = 2;
  for (const ring of LAND_RINGS) {
    const centroid = computeRingCentroid(ring);
    const centProj = projectGlobePoint(
      centroid.lon,
      centroid.lat,
      centerLonDeg,
      centerLatDeg,
      radiusPx,
      centerX,
      globeCenterY
    );

    let anyVisible = centProj.visible;
    if (!anyVisible) {
      for (let i = 0; i < ring.length; i += stepStride * 2) {
        const test = projectGlobePoint(
          ring[i][0],
          ring[i][1],
          centerLonDeg,
          centerLatDeg,
          radiusPx,
          centerX,
          globeCenterY
        );
        if (test.visible) {
          anyVisible = true;
          break;
        }
      }
    }
    if (!anyVisible) continue;

    ctx.beginPath();
    let started = false;
    for (let i = 0; i < ring.length; i += stepStride) {
      const pt = projectToHorizonClamped(
        ring[i][0],
        ring[i][1],
        centerLonDeg,
        centerLatDeg,
        radiusPx,
        centerX,
        globeCenterY
      );
      if (!started) {
        ctx.moveTo(pt.x, pt.y);
        started = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    ctx.closePath();

    const shade = 0.35 + 0.65 * centProj.lighting;
    const r = Math.round(32 + 54 * shade);
    const g = Math.round(52 + 64 * shade);
    const b = Math.round(78 + 56 * shade);
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fill();

    ctx.strokeStyle = `rgba(147, 197, 253, ${(0.22 + 0.25 * centProj.lighting).toFixed(2)})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Day/night terminator + directional specular finish inside globe sphere
  const terminatorGrad = ctx.createRadialGradient(
    centerX - radiusPx * 0.42,
    globeCenterY - radiusPx * 0.42,
    radiusPx * 0.1,
    centerX + radiusPx * 0.25,
    globeCenterY + radiusPx * 0.25,
    radiusPx * 1.25
  );
  terminatorGrad.addColorStop(0, "rgba(255, 255, 255, 0.12)");
  terminatorGrad.addColorStop(0.55, "rgba(5, 17, 36, 0.04)");
  terminatorGrad.addColorStop(1, "rgba(2, 6, 23, 0.64)");
  ctx.fillStyle = terminatorGrad;
  ctx.fillRect(centerX - radiusPx - 2, globeCenterY - radiusPx - 2, radiusPx * 2 + 4, radiusPx * 2 + 4);

  ctx.restore();

  // Sharp #38BDF8 atmospheric sphere limb stroke
  ctx.save();
  ctx.strokeStyle = "#38BDF8";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(centerX, globeCenterY, radiusPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 6. Localized Upper Header & Date Stamp Pill inside safe top zone (y: 170..340 on 1080x1920)
  const headerTopY = Math.round(174 * yScale);
  const badgeLabel = (config.badge || "GÉOPOLITIQUE").toUpperCase();
  const badgeFontSize = Math.max(13, Math.round(22 * yScale));
  ctx.font = `900 ${badgeFontSize}px ${fontFamily}`;
  const badgePadX = Math.round(badgeFontSize * 0.85);
  const badgeH = Math.round(badgeFontSize * 1.72);
  const badgeW = Math.min(safeWidth * 0.64, ctx.measureText(badgeLabel).width + badgePadX * 2);
  const badgeX = Math.max(safeLeft, Math.min(centerX - badgeW / 2, safeMaxRight - badgeW));

  ctx.fillStyle = styleTokens.theme.accent.primary || "#1D4ED8";
  ctx.beginPath();
  ctx.roundRect(badgeX, headerTopY, badgeW, badgeH, 6);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = "#FFFFFF";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeLabel, badgeX + badgeW / 2, headerTopY + badgeH / 2 + 0.5, badgeW - badgePadX);

  const parts = getLocalizedHeaderParts(language);
  const accentNum = (config.accentNumber || parts.accent).trim();
  const accentWord =
    language === "fr"
      ? (config.accentLabel || parts.suffix).toUpperCase()
      : parts.suffix;

  const titleFontSize = Math.max(22, Math.round(44 * yScale));
  const titleY = Math.round(headerTopY + badgeH + 34 * yScale);
  ctx.font = `900 ${titleFontSize}px ${fontFamily}`;
  const preW = ctx.measureText(parts.prefix).width;
  const numW = ctx.measureText(accentNum).width;
  const sufW = ctx.measureText(accentWord).width;
  const gapW = Math.round(titleFontSize * 0.28);
  const totalTitleW = preW + numW + sufW + gapW * 2;
  const fitScale = Math.min(1, (safeWidth * 0.94) / Math.max(1, totalTitleW));
  const drawTitleW = totalTitleW * fitScale;
  const startTitleX = Math.max(
    safeLeft,
    Math.min(centerX - drawTitleW / 2, safeMaxRight - drawTitleW)
  );

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let curX = startTitleX;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillText(parts.prefix, curX, titleY, preW * fitScale);
  curX += (preW + gapW) * fitScale;

  ctx.fillStyle = "#EF4444";
  ctx.fillText(accentNum, curX, titleY, numW * fitScale);
  curX += (numW + gapW) * fitScale;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillText(accentWord, curX, titleY, sufW * fitScale);

  const dateText = (config.dateStamp || "").trim();
  if (dateText) {
    const dateFontSize = Math.max(12, Math.round(20 * yScale));
    ctx.font = `700 ${dateFontSize}px ${fontFamily}`;
    const dPadX = Math.round(dateFontSize * 0.85);
    const dH = Math.round(dateFontSize * 1.68);
    const dW = Math.min(safeWidth * 0.56, ctx.measureText(dateText).width + dPadX * 2);
    const dX = Math.max(safeLeft, Math.min(centerX - dW / 2, safeMaxRight - dW));
    const dY = Math.min(Math.round(340 * yScale) - dH, Math.round(titleY + titleFontSize * 0.62));

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.beginPath();
    ctx.roundRect(dX, dY, dW, dH, 8);
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    ctx.stroke();

    ctx.fillStyle = "#E2E8F0";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(dateText, dX + dW / 2, dY + dH / 2 + 0.5, dW - dPadX);
  }

  // 7. Compact story headline tickers below center subtitle zone (y: 1085..1470 on 1080x1920)
  const tickers = (config.headlines || []).slice(0, 3);
  if (tickers.length > 0) {
    const tickerTopY = Math.round(1085 * yScale);
    const tickerH = Math.round(102 * yScale);
    const tickerGap = Math.round(18 * yScale);
    const tickerW = Math.min(safeWidth, Math.round(875 * (width / 1080)));
    const tickerX = Math.max(safeLeft, Math.min(centerX - tickerW / 2, safeMaxRight - tickerW));
    const tickerFontSize = Math.max(14, Math.round(23 * yScale));
    const numSize = Math.max(26, Math.round(46 * yScale));

    tickers.forEach((headlineText, idx) => {
      const boxY = tickerTopY + idx * (tickerH + tickerGap);
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.beginPath();
      ctx.roundRect(tickerX, boxY, tickerW, tickerH, 10);
      ctx.fill();

      ctx.strokeStyle = "rgba(56, 189, 248, 0.3)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const badgeSqX = tickerX + 14;
      const badgeSqY = boxY + Math.round((tickerH - numSize) / 2);
      ctx.fillStyle = "#EF4444";
      ctx.beginPath();
      ctx.roundRect(badgeSqX, badgeSqY, numSize, numSize, 8);
      ctx.fill();

      ctx.fillStyle = "#FFFFFF";
      ctx.font = `900 ${Math.round(numSize * 0.48)}px ${fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`0${idx + 1}`, badgeSqX + numSize / 2, badgeSqY + numSize / 2 + 0.5);

      ctx.fillStyle = "#F8FAFC";
      ctx.font = `700 ${tickerFontSize}px ${fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const textX = badgeSqX + numSize + 14;
      const maxTextW = Math.max(60, tickerX + tickerW - textX - 14);
      ctx.fillText(headlineText, textX, boxY + tickerH / 2, maxTextW);
    });
  }

  ctx.restore();

  return {
    alpha,
    centerLonDeg,
    centerLatDeg,
    radiusPx,
    cx: centerX,
    cy: globeCenterY,
  };
}
