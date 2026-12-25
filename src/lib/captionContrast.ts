/**
 * AI News Studio — Contraste des sous-titres (WCAG AA).
 *
 * Fonctions pures et déterministes : aucun accès DOM, aucun état global,
 * aucun appel réseau. Le ratio de contraste est calculé selon WCAG 2.1
 * (luminance relative, seuil AA 4,5:1 pour le texte normal).
 *
 * Paires évaluées pour un preset éditorial :
 * - texte / fond du cartouche (sous-titres en cartouche ou en capsules) ;
 * - mot actif (surligné) / fond du cartouche ;
 * - texte / contour sombre en mode broadcast-split (le texte blanc y est
 *   dessiné avec un contour #0B0F19 — voir drawKineticSubtitles — le ratio
 *   est donc une approximation prudente, pas une mesure sur la vidéo).
 * L'avertissement est informatif uniquement : il ne bloque jamais l'export.
 */
import {
  getEditorialStyleTokens,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
} from "@/config/motionConfig";

/** Seuil WCAG AA pour le texte normal. */
export const CAPTION_CONTRAST_MIN_RATIO = 4.5;

export interface ParsedColor {
  r: number;
  g: number;
  b: number;
}

/**
 * Analyse une couleur CSS hexadécimale (#rgb / #rrggbb) ou rgb()/rgba().
 * Une couleur rgba() est composée sur du blanc (hypothèse documentée :
 * les fonds de cartouche du studio sont opaques en pratique).
 * Retourne null si la valeur est illisible.
 */
export function parseCssColor(raw: string | null | undefined): ParsedColor | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1];
    const expanded =
      digits.length === 3
        ? digits.split("").map((d) => d + d).join("")
        : digits;
    return {
      r: parseInt(expanded.slice(0, 2), 16),
      g: parseInt(expanded.slice(2, 4), 16),
      b: parseInt(expanded.slice(4, 6), 16),
    };
  }
  const rgb = /^rgba?\(\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)(?:\s*,\s*([0-9]+(?:\.[0-9]+)?))?\s*\)$/i.exec(value);
  if (!rgb) return null;
  const alpha = rgb[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(rgb[4])));
  const blend = (channel: number): number =>
    Math.round(channel * alpha + 255 * (1 - alpha));
  return {
    r: blend(Math.max(0, Math.min(255, Number(rgb[1])))),
    g: blend(Math.max(0, Math.min(255, Number(rgb[2])))),
    b: blend(Math.max(0, Math.min(255, Number(rgb[3])))),
  };
}

/** Luminance relative WCAG 2.1 (canaux sRGB linéarisés). */
export function getRelativeLuminance(color: ParsedColor): number {
  const linear = (channel: number): number => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/**
 * Ratio de contraste WCAG entre deux couleurs CSS (1:1 à 21:1).
 * Retourne null si l'une des deux couleurs est illisible.
 */
export function getContrastRatio(
  foreground: string | null | undefined,
  background: string | null | undefined
): number | null {
  const fg = parseCssColor(foreground);
  const bg = parseCssColor(background);
  if (!fg || !bg) return null;
  const lumFg = getRelativeLuminance(fg);
  const lumBg = getRelativeLuminance(bg);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface CaptionContrastPair {
  label: string;
  foreground: string;
  background: string;
  ratio: number | null;
  passes: boolean;
}

export interface CaptionContrastReport {
  presetId: EditorialStylePresetId;
  presetLabel: string;
  pairs: CaptionContrastPair[];
  minRatio: number | null;
  passes: boolean;
}

function formatRatioFr(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "illisible";
  return `${ratio.toFixed(2).replace(".", ",")}:1`;
}

/**
 * Rapport de contraste des sous-titres pour un preset éditorial.
 * Le preset inconnu ou absent retombe sur le preset par défaut
 * (le-jour-en-clair), comme getEditorialStyleTokens.
 */
export function getCaptionContrastReport(
  preset?: EditorialStylePresetId | string | null
): CaptionContrastReport {
  const presetId = resolveEditorialStylePresetId(preset);
  const tokens = getEditorialStyleTokens(presetId);
  const sub = tokens.subtitle;
  const rawPairs: Array<{ label: string; foreground: string; background: string }> = [
    {
      label: "Texte / fond du cartouche",
      foreground: sub.textColor,
      background: sub.backgroundColor,
    },
    {
      label: "Mot actif / fond du cartouche",
      foreground: sub.highlightColor,
      background: sub.backgroundColor,
    },
    {
      // Chemin broadcast-split : texte #FFFFFF avec contour #0B0F19
      // (voir drawKineticSubtitles dans src/scenes/kineticTypography.ts).
      label: "Texte / contour (split broadcast)",
      foreground: "#FFFFFF",
      background: "#0B0F19",
    },
  ];
  const pairs: CaptionContrastPair[] = rawPairs.map((pair) => {
    const ratio = getContrastRatio(pair.foreground, pair.background);
    return {
      ...pair,
      ratio,
      passes: ratio !== null && ratio >= CAPTION_CONTRAST_MIN_RATIO,
    };
  });
  const ratios = pairs
    .map((pair) => pair.ratio)
    .filter((ratio): ratio is number => ratio !== null);
  return {
    presetId,
    presetLabel: tokens.label,
    pairs,
    minRatio: ratios.length > 0 ? Math.min(...ratios) : null,
    passes: pairs.every((pair) => pair.passes),
  };
}

/**
 * Formate l'avertissement français pour un rapport de contraste.
 * Séparé de getCaptionContrastWarning pour rester testable sans preset.
 */
export function buildCaptionContrastWarning(report: CaptionContrastReport): string | null {
  if (report.passes) return null;
  const failing = report.pairs.filter((pair) => !pair.passes);
  const detail = failing
    .map((pair) => `${pair.label} : ${formatRatioFr(pair.ratio)}`)
    .join(" ; ");
  return `Contraste des sous-titres insuffisant pour le style « ${report.presetLabel} » (${detail}, minimum requis 4,5:1). Le texte risque d'être illisible en sourdine ; l'export reste autorisé.`;
}

/**
 * Avertissement français non bloquant pour le preset donné, ou null si le
 * contraste des sous-titres respecte WCAG AA (4,5:1) sur toutes les paires.
 */
export function getCaptionContrastWarning(
  preset?: EditorialStylePresetId | string | null
): string | null {
  return buildCaptionContrastWarning(getCaptionContrastReport(preset));
}

