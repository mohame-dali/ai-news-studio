/**
 * AI News Studio — Modèles de graphique animé vérifié Vox (P4).
 *
 * Trois modèles déterministes rendus quand `visualType === "data_chart"` :
 * barres horizontales, compteur tabulaire et frise chronologique.
 *
 * GARDE DE VÉRIFICATION P0-A — À LIRE AVANT TOUTE MODIFICATION :
 * Les valeurs dessinées proviennent EXCLUSIVEMENT de données vérifiées
 * portant une source non vide ET une date non vide. Aucun graphique ni
 * aucune carte n'est dessiné à partir de valeurs inventées par l'IA.
 *
 * Champs VÉRIFIÉS dans les fichiers lus (ne pas inventer d'autres champs) :
 * - `evidenceBlock` de type `simple_chart` (Pass 2,
 *   `src/lib/scriptEngine/pass2BroadcastScript.ts`) ne contient QUE
 *   `{ type, claimId?, highlightSpan?, documentExcerpt?, sourcePublisher? }` :
 *   AUCUN champ numérique, AUCUNE barre, AUCUNE date. On ne peut donc
 *   construire AUCUN graphique à partir d'un `simple_chart` — sa forme
 *   ne porte pas de données structurées.
 * - Les claims Pass 1 (`numbers?: [{ value, unit?, denominator? }]`,
 *   `publisher?`) existent dans le ledger, mais le moteur de rendu
 *   (`renderFrameAtTime`) ne reçoit PAS le ledger et les segments ne
 *   portent ni `evidenceBlock` ni numéros de claim.
 * - Ce qui ATTEINT réellement le rendu avec un nombre + une source +
 *   une date : la scène `big-number` (`value?: number`,
 *   `formattedValue?`, `unit?`, `contextText?`, `asOfDate?`,
 *   `sourceLabel?`) et la carte `keyStatCard` (`value: string`,
 *   `label: string`, `source?: string`) combinée à la date du segment
 *   (`slot.sourceDate`) ou à `pressCard.dateLabel`.
 *
 * Conséquence honnête : l'adaptateur `resolveChartDataForSegment`
 * n'alimente aujourd'hui QUE le compteur, à partir de ces deux sources
 * vérifiées. Les barres et la frise sont implémentées et testées au
 * niveau des helpers purs (elles se dessinent dès qu'un appelant fournit
 * un `VerifiedChartData` validé par la garde), mais l'adaptateur ne les
 * synthétise JAMAIS à partir de faits non structurés : il faudra qu'un
 * futur adaptateur Pass 2 persiste un `chartData` structuré
 * (barres / points datés, chacun lié à un `claimId`) sur le segment
 * pour que ces deux modèles s'allument. En attendant, tout segment
 * `data_chart` sans données sourcées retombe proprement sur la carte
 * `keyStatCard` (P8), jamais sur un graphique inventé.
 *
 * Règles respectées : zéro dépendance nouvelle, zéro aléa (P0-C),
 * (jamais de `motionConfig` dans un fichier vox), français uniquement.
 */

import type { EditorialStylePresetId } from "@/config/motionConfig";
import type { SafeZoneRect } from "../types";
import { quantizeGraphicTime } from "./voxTokens";
import {
  VOX_CHART_BUILD_MAX_SECONDS,
  VOX_CHART_BUILD_MIN_SECONDS,
  VOX_CLASSIC_STEPPED_FPS,
} from "./voxTiming";

export type VoxChartKind = "bars" | "counter" | "timeline";

/** Durée du compteur animé (1,5 s, fonction d'easing cubique). */
export const VOX_CHART_COUNTER_SECONDS = 1.5;
/** Pause sur la valeur finale une fois la construction terminée. */
export const VOX_CHART_HOLD_SECONDS = 1;
/** Une seule barre n'est pas un graphique : c'est un compteur. */
export const VOX_CHART_MIN_BARS = 2;
export const VOX_CHART_MAX_BARS = 6;
export const VOX_CHART_TIMELINE_MIN_POINTS = 3;
export const VOX_CHART_TIMELINE_MAX_POINTS = 5;

export interface VerifiedChartBar {
  label: string;
  value: number;
  unit?: string;
}

export interface VerifiedChartPoint {
  dateLabel: string;
  label: string;
  value?: number;
}

export interface VerifiedChartData {
  kind: VoxChartKind;
  title: string;
  /** Éditeur / source non vide — obligatoire (P0-A). */
  source: string;
  /** Libellé de date non vide — obligatoire (P0-A). */
  dateLabel: string;
  unit?: string;
  bars?: VerifiedChartBar[];
  counter?: { value: number; unit?: string; label: string };
  points?: VerifiedChartPoint[];
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Easing de sortie cubique : 1 - (1 - p)^3. */
export function easeOutCubic(progress: number): number {
  const p = clamp01(progress);
  return 1 - Math.pow(1 - p, 3);
}

function asNonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function truncateClean(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(8, maxChars - 1)).trimEnd()}…`;
}

/**
 * Formate un nombre en français (espaces de groupement, virgule décimale).
 * Les valeurs sont alignées à droite dans une colonne fixe au rendu, ce qui
 * donne la lecture tabulaire exigée (chiffres de largeur égale en colonne).
 */
export function formatFrenchNumber(
  value: number,
  maximumFractionDigits = 2
): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits }).format(value);
}

/**
 * Analyse stricte d'une valeur de carte (`keyStatCard.value`, chaîne libre)
 * en un nombre français unique. Accepte `42`, `12,5 %`, `1 234`,
 * `1,2 Md€`. REFUSE tout ce qui n'est pas un nombre unique et non ambigu :
 * fourchettes (`12-15`), approximations (`environ 12`), plusieurs nombres
 * (`12 et 15`), fractions (`12/100`), décimales à points multiples.
 * Aucune mise à l'échelle d'unité (un `Md` reste affiché tel quel) : mettre
 * une valeur à l'échelle inventerait une sémantique.
 */
export function parseFrenchChartNumber(
  rawValue: string
): { value: number; unit: string } | null {
  const compact = rawValue
    .replace(/[  ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return null;
  const match =
    /^([+-]?\d(?:[\d ]*\d)?(?:[.,]\d+)?)\s*([A-Za-zÀ-ÿ%€$°²³]+(?:[/·-][A-Za-zÀ-ÿ%€$°²³]+)?)?$/.exec(
      compact
    );
  if (!match) return null;
  const digits = match[1].replace(/ /g, "").replace(",", ".");
  const value = Number(digits);
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) return null;
  return { value, unit: match[2] ? match[2].trim() : "" };
}

/**
 * GARDE P0-A : valide un `VerifiedChartData` brut (tout appelant confondu)
 * et renvoie une copie normalisée, ou `null` si quoi que ce soit manque.
 * Refuse : source ou date vide, nombre non fini (NaN / Infini), barres
 * hors de [2, 6], frise hors de [3, 5] points, libellés vides, et toute
 * incohérence entre `kind` et les données fournies. Un nombre sans source
 * ne dessine jamais de graphique.
 */
export function resolveVerifiedChartData(input: unknown): VerifiedChartData | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== "bars" && kind !== "counter" && kind !== "timeline") return null;
  const title = truncateClean(asNonEmptyString(raw.title), 120);
  const source = truncateClean(asNonEmptyString(raw.source), 80);
  const dateLabel = truncateClean(asNonEmptyString(raw.dateLabel), 40);
  if (!title || !source || !dateLabel) return null;
  const unit = asNonEmptyString(raw.unit);
  const data: VerifiedChartData = {
    kind,
    title,
    source,
    dateLabel,
    ...(unit ? { unit } : {}),
  };

  if (kind === "bars") {
    const bars = raw.bars;
    if (!Array.isArray(bars)) return null;
    if (bars.length < VOX_CHART_MIN_BARS || bars.length > VOX_CHART_MAX_BARS) {
      return null;
    }
    const cleanBars: VerifiedChartBar[] = [];
    let maxAbs = 0;
    for (const entry of bars) {
      if (!entry || typeof entry !== "object") return null;
      const bar = entry as Record<string, unknown>;
      const label = truncateClean(asNonEmptyString(bar.label), 40);
      const value = bar.value;
      if (!label || typeof value !== "number" || !Number.isFinite(value)) {
        return null;
      }
      maxAbs = Math.max(maxAbs, Math.abs(value));
      const barUnit = asNonEmptyString(bar.unit);
      cleanBars.push({
        label,
        value,
        ...(barUnit ? { unit: barUnit } : {}),
      });
    }
    if (maxAbs <= 0) return null;
    data.bars = cleanBars;
    return data;
  }

  if (kind === "counter") {
    const counter = raw.counter;
    if (!counter || typeof counter !== "object") return null;
    const entry = counter as Record<string, unknown>;
    const value = entry.value;
    const label = truncateClean(asNonEmptyString(entry.label), 80);
    if (typeof value !== "number" || !Number.isFinite(value) || !label) {
      return null;
    }
    const counterUnit = asNonEmptyString(entry.unit);
    data.counter = {
      value,
      ...(counterUnit ? { unit: counterUnit } : {}),
      label,
    };
    return data;
  }

  const points = raw.points;
  if (!Array.isArray(points)) return null;
  if (
    points.length < VOX_CHART_TIMELINE_MIN_POINTS ||
    points.length > VOX_CHART_TIMELINE_MAX_POINTS
  ) {
    return null;
  }
  const cleanPoints: VerifiedChartPoint[] = [];
  for (const entry of points) {
    if (!entry || typeof entry !== "object") return null;
    const point = entry as Record<string, unknown>;
    const pointDate = truncateClean(asNonEmptyString(point.dateLabel), 24);
    const label = truncateClean(asNonEmptyString(point.label), 60);
    if (!pointDate || !label) return null;
    const value = point.value;
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isFinite(value))
    ) {
      return null;
    }
    cleanPoints.push({
      dateLabel: pointDate,
      label,
      ...(typeof value === "number" ? { value } : {}),
    });
  }
  data.points = cleanPoints;
  return data;
}

/**
 * Durée de construction des barres / de la frise, bornée par
 * VOX_CHART_BUILD_MIN_SECONDS..MAX_SECONDS (1 à 2 s) et plafonnée à 40 %
 * de la durée du segment pour laisser la place à la pause de 1 s sur la
 * valeur finale (`VOX_CHART_HOLD_SECONDS`) et à la lecture.
 */
export function resolveChartBuildSeconds(segmentDurationSeconds: number): number {
  const safeDuration =
    Number.isFinite(segmentDurationSeconds) && segmentDurationSeconds > 0
      ? segmentDurationSeconds
      : 1;
  const buildSeconds = Math.min(
    VOX_CHART_BUILD_MAX_SECONDS,
    Math.max(VOX_CHART_BUILD_MIN_SECONDS, safeDuration * 0.4)
  );
  // Arrondi à la milliseconde : évite les artefacts binaires (3 * 0,4).
  return Math.round(buildSeconds * 1000) / 1000;
}

/**
 * Temps segment quantifié : en `vox_classic`, les graphismes avancent par
 * pas de 12 i/s (`VOX_CLASSIC_STEPPED_FPS`) ; en `vox_modern`, continu.
 */
export function quantizedChartTime(segmentTime: number, presetId?: string | null): number {
  const safeTime =
    Number.isFinite(segmentTime) && segmentTime > 0 ? segmentTime : 0;
  return presetId === "vox_classic"
    ? quantizeGraphicTime(safeTime, VOX_CLASSIC_STEPPED_FPS)
    : safeTime;
}

/** Progression de construction (0..1) des barres et de la frise. */
export function chartBuildProgress(
  segmentTime: number,
  segmentDuration: number,
  presetId?: string | null
): number {
  return clamp01(
    quantizedChartTime(segmentTime, presetId) /
      resolveChartBuildSeconds(segmentDuration)
  );
}

/** Valeur affichée par le compteur à l'instant `segmentTime` (easing cubique). */
export function counterValueAt(
  target: number,
  segmentTime: number,
  presetId?: string | null
): number {
  const progress = clamp01(
    quantizedChartTime(segmentTime, presetId) / VOX_CHART_COUNTER_SECONDS
  );
  return target * easeOutCubic(progress);
}

/**
 * Nombre de points de frise révélés : un point par battement, réparti sur
 * la fenêtre de construction. 0 au départ, tous les points à la fin.
 */
export function revealedTimelinePointCount(
  buildProgress: number,
  totalPoints: number
): number {
  if (totalPoints <= 0) return 0;
  if (buildProgress <= 0) return 0;
  if (buildProgress >= 1) return totalPoints;
  return Math.min(totalPoints, Math.floor(buildProgress * totalPoints) + 1);
}

/** Forme minimale de la scène `big-number` lue par l'adaptateur. */
export interface VoxChartBigNumberScene {
  type?: unknown;
  value?: unknown;
  unit?: unknown;
  contextText?: unknown;
  badgeLabel?: unknown;
  asOfDate?: unknown;
  sourceLabel?: unknown;
}

/** Forme minimale de `keyStatCard` / `pressCard` lue par l'adaptateur. */
export interface VoxChartDirectorCueInput {
  keyStatCard?: {
    value?: unknown;
    label?: unknown;
    source?: unknown;
  } | null;
  pressCard?: { dateLabel?: unknown } | null;
  sourceDate?: unknown;
  resolvedScene?: VoxChartBigNumberScene | null;
}

/**
 * Adaptateur rendu : construit un `VerifiedChartData` UNIQUEMENT à partir
 * des champs vérifiés qui atteignent le rendu. Ordre de priorité :
 * 1. Scène `big-number` : nombre réel + `sourceLabel` + `asOfDate`.
 * 2. `keyStatCard` : valeur analysée strictement (`parseFrenchChartNumber`)
 *    + `source` non vide + date du segment (`pressCard.dateLabel` puis
 *    `slot.sourceDate`).
 * Barres et frise : AUCUNE source vérifiée multi-points n'atteint le rendu
 * aujourd'hui (voir l'en-tête du module) — l'adaptateur ne les synthétise
 * pas et renvoie `null`, ce qui laisse le rendu retomber sur `keyStatCard`.
 */
export function resolveChartDataForSegment(
  params: VoxChartDirectorCueInput
): VerifiedChartData | null {
  const dateLabel =
    asNonEmptyString(params.pressCard?.dateLabel) ||
    asNonEmptyString(params.sourceDate);

  const scene = params.resolvedScene;
  if (scene && scene.type === "big-number" && typeof scene.value === "number") {
    const source = asNonEmptyString(scene.sourceLabel);
    const sceneDate = asNonEmptyString(scene.asOfDate) || dateLabel;
    const title =
      asNonEmptyString(scene.contextText) ||
      asNonEmptyString(scene.badgeLabel) ||
      "Chiffre clé";
    if (Number.isFinite(scene.value) && source && sceneDate) {
      const unit = asNonEmptyString(scene.unit);
      return resolveVerifiedChartData({
        kind: "counter",
        title,
        source,
        dateLabel: sceneDate,
        counter: {
          value: scene.value,
          ...(unit ? { unit } : {}),
          label: title,
        },
      });
    }
  }

  const card = params.keyStatCard;
  if (card) {
    const parsed = parseFrenchChartNumber(asNonEmptyString(card.value));
    const source = asNonEmptyString(card.source);
    const label = asNonEmptyString(card.label) || "Chiffre clé";
    if (parsed && source && dateLabel) {
      return resolveVerifiedChartData({
        kind: "counter",
        title: label,
        source,
        dateLabel,
        counter: {
          value: parsed.value,
          ...(parsed.unit ? { unit: parsed.unit } : {}),
          label,
        },
      });
    }
  }

  return null;
}

export interface VoxChartDrawProps {
  ctx: CanvasRenderingContext2D;
  data: VerifiedChartData;
  rect: SafeZoneRect;
  segmentTime: number;
  segmentDuration: number;
  presetId: string;
  stylePreset?: EditorialStylePresetId;
  alpha?: number;
}

/**
 * Découpe un texte en lignes de largeur bornée, sans couper un mot
 * (repli local déterministe : ce module feuille n'importe pas
 * `kineticTypography`, dont la chaîne d'imports est lourde pour les tests).
 */
function wrapTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (const word of words.slice(1)) {
    const candidate = `${current} ${word}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      if (lines.length >= maxLines) return lines;
      current = word;
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || ctx.measureText(clean).width <= maxWidth) return clean;
  let low = 0;
  let high = clean.length;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (ctx.measureText(`${clean.slice(0, mid).trimEnd()}…`).width <= maxWidth) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return `${clean.slice(0, Math.max(0, low)).trimEnd()}…`;
}

/**
 * Dessine un graphique vérifié dans `rect` (scène principale, au-dessus
 * des sous-titres). Renvoie `false` sans rien dessiner quand les données
 * ne passent pas la garde P0-A ou quand la scène est trop petite : l'appelant
 * retombe alors proprement sur la carte `keyStatCard`.
 */
export function drawVoxChart(props: VoxChartDrawProps): boolean {
  const {
    ctx,
    segmentTime,
    segmentDuration,
    presetId,
    alpha = 1,
  } = props;
  const data = resolveVerifiedChartData(props.data);
  if (!data) return false;
  const stage = props.rect;
  if (!stage || stage.width < 200 || stage.height < 140) return false;

  const isClassic = presetId === "vox_classic";
  const fontFamily = isClassic
    ? 'Georgia, Cambria, "Times New Roman", serif'
    : 'Inter, system-ui, -apple-system, sans-serif';
  const ink = isClassic ? "#1A2238" : "#F8FAFC";
  const muted = isClassic ? "#334155" : "#CBD5E1";
  const accent = isClassic ? "#1A2238" : "#FACC15";
  const cardBg = isClassic ? "#FDFBF7" : "#0F172A";
  const trackBg = isClassic ? "rgba(26, 34, 56, 0.14)" : "rgba(248, 250, 252, 0.16)";

  const isCompact = stage.height < 420 || stage.width < 520;
  const maxCardW = Math.min(stage.width * 0.94, isCompact ? stage.width * 0.96 : 920);
  const maxCardH = Math.min(stage.height * 0.9, isCompact ? stage.height * 0.92 : 560);
  const cardW = Math.max(Math.min(180, stage.width), Math.min(maxCardW, stage.width));
  const cardH = Math.max(Math.min(140, stage.height), Math.min(maxCardH, stage.height));
  const cardX = stage.left + (stage.width - cardW) / 2;
  const cardY = stage.top + (stage.height - cardH) / 2;
  if (cardW < 200 || cardH < 140) return false;

  const padX = Math.max(18, Math.round(cardW * 0.05));
  const padY = Math.max(14, Math.round(cardH * 0.045));
  const innerX = cardX + padX;
  const innerW = Math.max(100, cardW - padX * 2);
  const innerRight = innerX + innerW;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, ctx.globalAlpha * clamp01(alpha)));

  // Fond de carte opaque (lisibilité sur n'importe quel média).
  const radius = Math.max(8, Math.round(cardH * 0.04));
  ctx.fillStyle = cardBg;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, radius);
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = accent;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, ctx.globalAlpha * 0.55));
  ctx.stroke();
  ctx.restore();

  // Titre.
  const titleSize = Math.max(16, Math.round(cardH * 0.055));
  ctx.font = `800 ${titleSize}px ${fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = ink;
  const titleY = cardY + padY + titleSize * 0.6;
  ctx.fillText(
    truncateToWidth(ctx, data.title.toUpperCase(), innerW),
    innerX,
    titleY,
    innerW
  );

  // Ligne de source et de date, toujours affichée (P0-A).
  const sourceSize = Math.max(11, Math.round(cardH * 0.034));
  ctx.font = `600 ${sourceSize}px ${fontFamily}`;
  ctx.fillStyle = muted;
  const sourceY = cardY + cardH - padY - sourceSize * 0.5;
  ctx.fillText(
    truncateToWidth(ctx, `Source : ${data.source} • ${data.dateLabel}`, innerW),
    innerX,
    sourceY,
    innerW
  );

  const contentTop = titleY + titleSize * 0.9;
  const contentBottom = sourceY - sourceSize;
  const contentH = Math.max(40, contentBottom - contentTop);

  if (data.kind === "bars" && data.bars) {
    const bars = data.bars;
    const maxValue = Math.max(...bars.map((bar) => Math.abs(bar.value)), 0);
    const build = easeOutCubic(
      chartBuildProgress(segmentTime, segmentDuration, presetId)
    );
    const rowH = contentH / bars.length;
    const labelW = Math.min(innerW * 0.34, 220);
    const valueW = Math.min(innerW * 0.22, 150);
    const trackX = innerX + labelW + 12;
    const trackW = Math.max(40, innerRight - valueW - 12 - trackX);
    bars.forEach((bar, index) => {
      const rowCenterY = contentTop + rowH * (index + 0.5);
      const labelSize = Math.max(11, Math.round(Math.min(rowH * 0.34, cardH * 0.038)));
      ctx.font = `600 ${labelSize}px ${fontFamily}`;
      ctx.textAlign = "left";
      ctx.fillStyle = ink;
      ctx.fillText(
        truncateToWidth(ctx, bar.label, labelW),
        innerX,
        rowCenterY,
        labelW
      );
      const barH = Math.max(10, Math.round(rowH * 0.42));
      const barY = rowCenterY - barH / 2;
      ctx.fillStyle = trackBg;
      ctx.beginPath();
      ctx.roundRect(trackX, barY, trackW, barH, barH / 2);
      ctx.fill();
      const fillW = Math.max(
        bar.value === 0 ? 0 : 4,
        (Math.abs(bar.value) / maxValue) * trackW * build
      );
      if (fillW > 0) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.roundRect(trackX, barY, Math.min(trackW, fillW), barH, barH / 2);
        ctx.fill();
      }
      const shownValue = bar.value * build;
      const valueSize = Math.max(12, Math.round(Math.min(rowH * 0.36, cardH * 0.04)));
      ctx.font = `800 ${valueSize}px ${fontFamily}`;
      ctx.textAlign = "right";
      ctx.fillStyle = ink;
      const unit = bar.unit || data.unit || "";
      ctx.fillText(
        truncateToWidth(
          ctx,
          `${formatFrenchNumber(shownValue, bar.value % 1 === 0 ? 0 : 2)}${unit ? ` ${unit}` : ""}`,
          valueW
        ),
        innerRight,
        rowCenterY,
        valueW
      );
    });
  } else if (data.kind === "counter" && data.counter) {
    const counter = data.counter;
    const value = counterValueAt(counter.value, segmentTime, presetId);
    const valueSize = Math.max(34, Math.round(cardH * 0.24));
    ctx.font = `900 ${valueSize}px ${fontFamily}`;
    ctx.textAlign = "left";
    ctx.fillStyle = accent;
    const unit = counter.unit || data.unit || "";
    const valueText = `${formatFrenchNumber(value, counter.value % 1 === 0 ? 0 : 2)}${unit ? ` ${unit}` : ""}`;
    const valueY = contentTop + contentH * 0.42;
    ctx.fillText(truncateToWidth(ctx, valueText, innerW), innerX, valueY, innerW);
    const labelSize = Math.max(12, Math.round(cardH * 0.042));
    ctx.font = `600 ${labelSize}px ${fontFamily}`;
    ctx.fillStyle = muted;
    const labelLines = wrapTextToWidth(ctx, counter.label, innerW, 2);
    const lineH = Math.round(labelSize * 1.3);
    const labelStartY = valueY + valueSize * 0.62;
    labelLines.forEach((line, index) => {
      ctx.fillText(line, innerX, labelStartY + index * lineH, innerW);
    });
  } else if (data.kind === "timeline" && data.points) {
    const points = data.points;
    const build = chartBuildProgress(segmentTime, segmentDuration, presetId);
    const revealed = revealedTimelinePointCount(build, points.length);
    // Année du coin : date du dernier point révélé.
    const cornerYear = revealed > 0 ? points[revealed - 1].dateLabel : "";
    if (cornerYear) {
      const cornerSize = Math.max(13, Math.round(cardH * 0.04));
      ctx.font = `800 ${cornerSize}px ${fontFamily}`;
      ctx.textAlign = "right";
      ctx.fillStyle = accent;
      ctx.fillText(
        truncateToWidth(ctx, cornerYear, innerW * 0.4),
        innerRight,
        titleY,
        innerW * 0.4
      );
    }
    const axisY = contentTop + contentH * 0.42;
    const axisLeft = innerX + 8;
    const axisRight = innerRight - 8;
    ctx.strokeStyle = muted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(axisLeft, axisY);
    ctx.lineTo(axisRight, axisY);
    ctx.stroke();
    const step = points.length > 1 ? (axisRight - axisLeft) / (points.length - 1) : 0;
    points.forEach((point, index) => {
      const x = axisLeft + step * index;
      const isRevealed = index < revealed;
      const dotR = isRevealed ? 9 : 6;
      ctx.beginPath();
      ctx.arc(x, axisY, dotR, 0, Math.PI * 2);
      if (isRevealed) {
        ctx.fillStyle = accent;
        ctx.fill();
      } else {
        ctx.fillStyle = cardBg;
        ctx.fill();
        ctx.strokeStyle = muted;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (!isRevealed) return;
      const dateSize = Math.max(11, Math.round(cardH * 0.036));
      ctx.font = `800 ${dateSize}px ${fontFamily}`;
      ctx.textAlign = "center";
      ctx.fillStyle = ink;
      ctx.fillText(point.dateLabel, x, axisY - dotR - dateSize * 0.7, 140);
      const labelSize = Math.max(11, Math.round(cardH * 0.034));
      ctx.font = `600 ${labelSize}px ${fontFamily}`;
      ctx.fillStyle = muted;
      const labelLines = wrapTextToWidth(ctx, point.label, 150, 2);
      const lineH = Math.round(labelSize * 1.25);
      labelLines.forEach((line, lineIndex) => {
        ctx.fillText(line, x, axisY + dotR + labelSize + lineIndex * lineH, 150);
      });
    });
  }

  ctx.restore();
  return true;
}
