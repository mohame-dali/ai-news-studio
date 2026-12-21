import flagPalettesData from "../../assets/geo/flag-palettes.json";

export interface GeoFlagPalette {
  layout:
    | "vertical"
    | "vertical-split"
    | "vertical-weighted"
    | "horizontal"
    | "horizontal-weighted"
    | "nordic-cross"
    | "union-cross"
    | "swiss-cross"
    | "canton"
    | "stripes-canton"
    | "emblem-disc";
  colors: string[];
  accent: string;
}

const FLAG_PALETTES = flagPalettesData as Record<string, GeoFlagPalette>;

export function getFlagPaletteForCountry(iso2?: string): GeoFlagPalette | null {
  const key = (iso2 || "").trim().toUpperCase();
  if (!key) return null;
  return FLAG_PALETTES[key] || null;
}

/**
 * Renders a national flag inside the caller's already-clipped country polygon
 * (`ctx.clip()`), using a bounding box [x, y, w, h] so it works deterministically
 * in both browser Canvas 2D and headless Node Canvas tests.
 */
export function drawClippedCountryFlagFill(
  ctx: CanvasRenderingContext2D,
  palette: GeoFlagPalette,
  bounds: { x: number; y: number; w: number; h: number },
  alpha = 0.72
): void {
  const { x, y } = bounds;
  const w = Math.max(12, bounds.w);
  const h = Math.max(12, bounds.h);
  const colors = palette.colors;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  switch (palette.layout) {
    case "vertical": {
      const stripeW = w / Math.max(1, colors.length);
      colors.forEach((col, i) => {
        ctx.fillStyle = col;
        ctx.fillRect(x + i * stripeW, y, stripeW + 0.8, h);
      });
      break;
    }
    case "vertical-split": {
      const splitRatio = colors.length === 3 ? 0.5 : 0.4;
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w * splitRatio, h);
      ctx.fillStyle = colors[1] || colors[0];
      ctx.fillRect(x + w * splitRatio, y, w * (1 - splitRatio), h);
      if (colors[2]) {
        ctx.fillStyle = colors[2];
        ctx.beginPath();
        ctx.arc(x + w * splitRatio, y + h / 2, Math.min(w, h) * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "vertical-weighted": {
      const widths = [0.25, 0.5, 0.25];
      let cx = x;
      widths.forEach((ratio, i) => {
        ctx.fillStyle = colors[i] || colors[0];
        ctx.fillRect(cx, y, w * ratio + 0.8, h);
        cx += w * ratio;
      });
      break;
    }
    case "horizontal": {
      const stripeH = h / Math.max(1, colors.length);
      colors.forEach((col, i) => {
        ctx.fillStyle = col;
        ctx.fillRect(x, y + i * stripeH, w, stripeH + 0.8);
      });
      break;
    }
    case "horizontal-weighted": {
      const heights = [0.25, 0.5, 0.25];
      let cy = y;
      heights.forEach((ratio, i) => {
        ctx.fillStyle = colors[i] || colors[0];
        ctx.fillRect(x, cy, w, h * ratio + 0.8);
        cy += h * ratio;
      });
      break;
    }
    case "nordic-cross": {
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w, h);
      const outerT = Math.min(w, h) * 0.22;
      const innerT = outerT * 0.55;
      const crossX = x + w * 0.34;
      const crossY = y + h * 0.5;
      ctx.fillStyle = colors[1] || "#FFFFFF";
      ctx.fillRect(crossX - outerT / 2, y, outerT, h);
      ctx.fillRect(x, crossY - outerT / 2, w, outerT);
      if (colors[2] && colors[2] !== colors[1]) {
        ctx.fillStyle = colors[2];
        ctx.fillRect(crossX - innerT / 2, y, innerT, h);
        ctx.fillRect(x, crossY - innerT / 2, w, innerT);
      }
      break;
    }
    case "union-cross": {
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w, h);
      const diagW = Math.min(w, h) * 0.16;
      ctx.strokeStyle = colors[1] || "#FFFFFF";
      ctx.lineWidth = diagW;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h);
      ctx.moveTo(x + w, y);
      ctx.lineTo(x, y + h);
      ctx.stroke();

      const crossOuter = Math.min(w, h) * 0.24;
      const crossInner = crossOuter * 0.58;
      ctx.fillStyle = colors[1] || "#FFFFFF";
      ctx.fillRect(x + w / 2 - crossOuter / 2, y, crossOuter, h);
      ctx.fillRect(x, y + h / 2 - crossOuter / 2, w, crossOuter);
      ctx.fillStyle = colors[2] || "#C8102E";
      ctx.fillRect(x + w / 2 - crossInner / 2, y, crossInner, h);
      ctx.fillRect(x, y + h / 2 - crossInner / 2, w, crossInner);
      break;
    }
    case "swiss-cross": {
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w, h);
      const arm = Math.min(w, h) * 0.52;
      const thick = arm * 0.34;
      ctx.fillStyle = colors[1] || "#FFFFFF";
      ctx.fillRect(x + w / 2 - thick / 2, y + h / 2 - arm / 2, thick, arm);
      ctx.fillRect(x + w / 2 - arm / 2, y + h / 2 - thick / 2, arm, thick);
      break;
    }
    case "canton": {
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = colors[1] || "#FFDE00";
      ctx.beginPath();
      ctx.arc(x + w * 0.26, y + h * 0.28, Math.min(w, h) * 0.14, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "stripes-canton": {
      const stripes = 7;
      const sh = h / stripes;
      for (let i = 0; i < stripes; i++) {
        ctx.fillStyle = i % 2 === 0 ? colors[0] : colors[1] || "#FFFFFF";
        ctx.fillRect(x, y + i * sh, w, sh + 0.8);
      }
      ctx.fillStyle = colors[2] || "#3C3B6E";
      ctx.fillRect(x, y, w * 0.44, sh * 4);
      break;
    }
    case "emblem-disc":
    default: {
      ctx.fillStyle = colors[0];
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = colors[1] || "#FFFFFF";
      ctx.beginPath();
      ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.24, 0, Math.PI * 2);
      ctx.fill();
      if (colors[2]) {
        ctx.fillStyle = colors[2];
        ctx.beginPath();
        ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }

  ctx.restore();
}
