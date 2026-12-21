import { area, curveMonotoneX, line, scaleBand, scaleLinear } from "d3";
import {
  formatFrenchCurrency,
  formatFrenchNumber,
  formatFrenchPercent,
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { wrapCanvasLines } from "../kineticTypography";
import { getSocialSafeZoneGrid } from "../renderSpec";
import type {
  D3ChartSceneSpec,
  SceneRenderContext,
  SceneTemplateRenderer,
} from "../types";

interface CachedBarItem {
  label: string;
  wrappedLabelLines: string[];
  rawValue: number;
  absValue: number;
  formattedValue?: string;
  highlight: boolean;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  valueRatio: number;
}

interface CachedLinePoint {
  x: number;
  y: number;
  label: string;
  rawValue: number;
  formattedValue?: string;
  highlight: boolean;
  color: string;
}

interface CachedTimelineNode {
  x: number;
  y: number;
  label: string;
  rawValue: number;
  formattedValue?: string;
  highlight: boolean;
  color: string;
  ratio: number;
}

interface CachedD3ChartGeometry {
  titleLines: string[];
  subtitleLines: string[];
  noteLines: string[];
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  titleFontSize: number;
  subtitleFontSize: number;
  labelFontSize: number;
  valueFontSize: number;
  noteFontSize: number;
  titleStartY: number;
  subtitleStartY: number;
  noteStartY: number;
  layoutMode: "vertical-bars" | "horizontal-bars" | "line" | "comparison" | "timeline";
  maxVal: number;
  minVal: number;
  gridTicks: Array<{ value: number; pos: number; label: string }>;
  bars: CachedBarItem[];
  linePoints: CachedLinePoint[];
  baselineY: number;
  timelineNodes: CachedTimelineNode[];
  calloutTerm: string;
  calloutLines: string[];
  calloutFontSize: number;
  calloutY: number;
  calloutH: number;
  calloutPadX: number;
  calloutPadY: number;
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatChartValue(
  value: number,
  unit?: string,
  fractionDigits?: number
): string {
  const cleanUnit = (unit || "").trim();
  const digits =
    typeof fractionDigits === "number"
      ? fractionDigits
      : Number.isInteger(value)
      ? 0
      : 1;

  if (
    cleanUnit === "%" ||
    cleanUnit.toLowerCase() === "pour cent" ||
    cleanUnit.toLowerCase() === "pct"
  ) {
    return formatFrenchPercent(value, digits === 0 ? 0 : 1);
  }

  if (cleanUnit === "€" || cleanUnit.toUpperCase() === "EUR") {
    return formatFrenchCurrency(value, "EUR", digits);
  }

  if (cleanUnit === "$" || cleanUnit.toUpperCase() === "USD") {
    return formatFrenchCurrency(value, "USD", digits);
  }

  const numStr = formatFrenchNumber(value, {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits > 0 && !Number.isInteger(value) ? 1 : 0,
  });
  return cleanUnit ? `${numStr} ${cleanUnit}` : numStr;
}

function drawChartBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  isDramatic: boolean,
  stylePreset?: EditorialStylePresetId
): void {
  const theme = getEditorialStyleTokens(stylePreset).theme;
  const stops = isDramatic
    ? theme.backdrop.dramaticStops
    : theme.backdrop.neutralStops;

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(0.5, stops[1]);
  grad.addColorStop(1, stops[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(
    width * 0.5,
    height * 0.42,
    12,
    width * 0.5,
    height * 0.42,
    Math.max(width, height) * 0.62
  );
  glow.addColorStop(
    0,
    isDramatic ? theme.backdrop.dramaticGlow : theme.backdrop.neutralGlow
  );
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);
}

function buildD3ChartGeometry(
  ctx: CanvasRenderingContext2D,
  spec: D3ChartSceneSpec,
  context: SceneRenderContext
): CachedD3ChartGeometry {
  const { width, height, safeZone, isVertical, stylePreset } = context;
  const stage = getSocialSafeZoneGrid(width, height, safeZone).primaryStage;
  const theme = getEditorialStyleTokens(stylePreset).theme;
  const items = spec.data.length > 0 ? spec.data : [{ label: "Donnée", value: 100 }];

  const titleFontSize = Math.round(
    clamp(stage.width * (isVertical ? 0.052 : 0.034), 20, 48)
  );
  const subtitleFontSize = Math.round(titleFontSize * 0.64);
  const labelFontSize = Math.round(
    clamp(stage.width * (isVertical ? 0.032 : 0.022), 13, 28)
  );
  const valueFontSize = Math.round(labelFontSize * 1.05);
  const noteFontSize = Math.round(Math.max(12, labelFontSize * 0.78));

  ctx.save();
  ctx.font = `800 ${titleFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const titleLines = spec.title
    ? wrapCanvasLines(ctx, spec.title, stage.width * 0.96).slice(0, 2)
    : [];

  ctx.font = `600 ${subtitleFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const subtitleLines = spec.subtitle
    ? wrapCanvasLines(ctx, spec.subtitle, stage.width * 0.96).slice(0, 2)
    : [];

  ctx.font = `600 ${noteFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const noteLines = spec.note
    ? wrapCanvasLines(ctx, spec.note, stage.width * 0.96).slice(0, 2)
    : [];

  const titleStartY = stage.top + 8;
  const titleBlockH = titleLines.length * titleFontSize * 1.2;
  const subtitleStartY = titleStartY + titleBlockH + (titleLines.length > 0 ? 6 : 0);
  const subtitleBlockH = subtitleLines.length * subtitleFontSize * 1.25;

  const noteBlockH =
    noteLines.length > 0 ? noteLines.length * noteFontSize * 1.28 + 12 : 0;
  const noteStartY = stage.bottom - noteBlockH - 4;

  const calloutTerm = spec.callout?.term?.trim() || "";
  const calloutDef = spec.callout?.definition?.trim() || "";
  const hasCallout = Boolean(calloutTerm || calloutDef);
  const calloutFontSize = Math.max(12, Math.round(labelFontSize * 0.84));
  const calloutPadX = Math.round(calloutFontSize * 0.85);
  const calloutPadY = Math.round(calloutFontSize * 0.55);
  const plotX = stage.left + Math.round(stage.width * 0.02);
  const plotW = Math.max(120, stage.width * 0.96);

  let calloutLines: string[] = [];
  let calloutH = 0;
  let calloutY = noteStartY;
  if (hasCallout) {
    const combinedCallout = calloutTerm && calloutDef
      ? `${calloutTerm} : ${calloutDef}`
      : calloutTerm || calloutDef;
    ctx.font = `600 ${calloutFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    calloutLines = wrapCanvasLines(ctx, combinedCallout, Math.max(80, plotW - calloutPadX * 2 - 10)).slice(0, 2);
    calloutH = calloutPadY * 2 + Math.max(1, calloutLines.length) * calloutFontSize * 1.28;
    calloutY = noteStartY - calloutH - 8;
  }

  const topPadding =
    (titleLines.length > 0 || subtitleLines.length > 0 ? 18 : 8) +
    titleBlockH +
    subtitleBlockH;
  const plotY = titleStartY + topPadding;
  const plotBottomLimit = hasCallout ? calloutY - 10 : noteStartY - 12;
  const plotH = Math.max(120, plotBottomLimit - plotY);

  const values = items.map((d) => (Number.isFinite(d.value) ? d.value : 0));
  const rawMax = Math.max(0, ...values);
  const rawMin = Math.min(0, ...values);
  const domainMax = rawMax === rawMin ? Math.max(1, rawMax + 1) : rawMax * 1.14;
  const domainMin = rawMin < 0 ? rawMin * 1.12 : 0;

  let layoutMode: CachedD3ChartGeometry["layoutMode"] = "vertical-bars";
  if (spec.chartKind === "line") {
    layoutMode = "line";
  } else if (spec.chartKind === "comparison") {
    layoutMode = "comparison";
  } else if (spec.chartKind === "timeline") {
    layoutMode = "timeline";
  } else if (items.length > 5 || (isVertical && items.length >= 5)) {
    layoutMode = "horizontal-bars";
  }

  const getSeriesColor = (datum: (typeof items)[number], idx: number): string =>
    datum.color ||
    (datum.highlight
      ? spec.accentColor || theme.accent.highlightYellow
      : theme.chartSeriesColors[idx % theme.chartSeriesColors.length]);

  const bars: CachedBarItem[] = [];
  const linePoints: CachedLinePoint[] = [];
  const timelineNodes: CachedTimelineNode[] = [];
  let gridTicks: Array<{ value: number; pos: number; label: string }> = [];
  let baselineY = plotY + plotH;

  if (layoutMode === "vertical-bars") {
    const axisBottomReserve = Math.round(labelFontSize * 2.5);
    const axisTopReserve = Math.round(valueFontSize * 1.5);
    const yAxisLeftReserve = Math.round(
      clamp(plotW * 0.13, 48, 86)
    );
    const innerX = plotX + yAxisLeftReserve;
    const innerW = Math.max(80, plotW - yAxisLeftReserve - 8);
    const innerY = plotY + axisTopReserve;
    const innerH = Math.max(80, plotH - axisBottomReserve - axisTopReserve);

    const xScale = scaleBand<string>()
      .domain(items.map((d, i) => `${i}:${d.label}`))
      .range([innerX, innerX + innerW])
      .paddingInner(0.28)
      .paddingOuter(0.14);

    const yScale = scaleLinear()
      .domain([domainMin, domainMax])
      .nice(4)
      .range([innerY + innerH, innerY]);

    baselineY = yScale(0);
    gridTicks = yScale.ticks(4).map((t) => ({
      value: t,
      pos: yScale(t),
      label: formatChartValue(t, spec.unit, Number.isInteger(t) ? 0 : 1),
    }));

    ctx.font = `700 ${labelFontSize}px sans-serif`;
    const bandwidth = xScale.bandwidth();
    items.forEach((d, idx) => {
      const bandX = xScale(`${idx}:${d.label}`) ?? innerX;
      const val = Number.isFinite(d.value) ? d.value : 0;
      const yVal = yScale(val);
      const topY = Math.min(yVal, baselineY);
      const barH = Math.max(4, Math.abs(baselineY - yVal));
      bars.push({
        label: d.label,
        wrappedLabelLines: wrapCanvasLines(
          ctx,
          d.label,
          Math.max(bandwidth * 1.18, 56)
        ).slice(0, 2),
        rawValue: val,
        absValue: Math.abs(val),
        formattedValue: d.formattedValue,
        highlight: Boolean(d.highlight),
        color: getSeriesColor(d, idx),
        x: bandX,
        y: topY,
        width: bandwidth,
        height: barH,
        valueRatio: domainMax > 0 ? Math.abs(val) / domainMax : 0,
      });
    });
  } else if (layoutMode === "horizontal-bars" || layoutMode === "comparison") {
    const innerX = plotX;
    const innerW = plotW;
    const yBand = scaleBand<string>()
      .domain(items.map((d, i) => `${i}:${d.label}`))
      .range([plotY + 8, plotY + plotH - 8])
      .paddingInner(layoutMode === "comparison" ? 0.26 : 0.22);

    const xMax = Math.max(1, ...values.map((v) => Math.abs(v))) * 1.08;
    const xScale = scaleLinear().domain([0, xMax]).range([0, innerW]);

    gridTicks = xScale.ticks(3).map((t) => ({
      value: t,
      pos: innerX + xScale(t),
      label: formatChartValue(t, spec.unit, Number.isInteger(t) ? 0 : 1),
    }));

    const bandH = yBand.bandwidth();
    const barH = clamp(
      bandH * (layoutMode === "comparison" ? 0.46 : 0.44),
      18,
      48
    );

    items.forEach((d, idx) => {
      const rowY = yBand(`${idx}:${d.label}`) ?? plotY;
      const val = Number.isFinite(d.value) ? d.value : 0;
      const targetW = Math.max(10, xScale(Math.abs(val)));
      bars.push({
        label: d.label,
        wrappedLabelLines: [d.label],
        rawValue: val,
        absValue: Math.abs(val),
        formattedValue: d.formattedValue,
        highlight: Boolean(d.highlight),
        color: getSeriesColor(d, idx),
        x: innerX,
        y: rowY + bandH - barH,
        width: targetW,
        height: barH,
        valueRatio: xMax > 0 ? Math.abs(val) / xMax : 0,
      });
    });
  } else if (layoutMode === "line") {
    const axisBottomReserve = Math.round(labelFontSize * 2.4);
    const axisTopReserve = Math.round(valueFontSize * 1.6);
    const yAxisLeftReserve = Math.round(clamp(plotW * 0.14, 52, 92));
    const innerX = plotX + yAxisLeftReserve;
    const innerW = Math.max(80, plotW - yAxisLeftReserve - 16);
    const innerY = plotY + axisTopReserve;
    const innerH = Math.max(80, plotH - axisBottomReserve - axisTopReserve);

    const xScale = scaleLinear()
      .domain([0, Math.max(1, items.length - 1)])
      .range([innerX, innerX + innerW]);

    const niceMin = rawMin < 0 ? rawMin * 1.1 : Math.max(0, rawMin * 0.85);
    const niceMax = rawMax <= niceMin ? niceMin + 1 : rawMax * 1.12;
    const yScale = scaleLinear()
      .domain([niceMin, niceMax])
      .nice(4)
      .range([innerY + innerH, innerY]);

    baselineY = innerY + innerH;
    gridTicks = yScale.ticks(4).map((t) => ({
      value: t,
      pos: yScale(t),
      label: formatChartValue(t, spec.unit, Number.isInteger(t) ? 0 : 1),
    }));

    items.forEach((d, idx) => {
      const val = Number.isFinite(d.value) ? d.value : 0;
      const ptX = items.length === 1 ? innerX + innerW / 2 : xScale(idx);
      const ptY = yScale(val);
      linePoints.push({
        x: ptX,
        y: ptY,
        label: d.label,
        rawValue: val,
        formattedValue: d.formattedValue,
        highlight: Boolean(d.highlight),
        color: getSeriesColor(d, idx),
      });
    });
  } else if (layoutMode === "timeline") {
    const spineX = plotX + Math.round(plotW * 0.14);
    const yScale = scaleLinear()
      .domain([0, Math.max(1, items.length - 1)])
      .range([plotY + 28, plotY + plotH - 28]);

    const maxAbs = Math.max(1, ...values.map((v) => Math.abs(v)));
    items.forEach((d, idx) => {
      const val = Number.isFinite(d.value) ? d.value : 0;
      const ny = items.length === 1 ? plotY + plotH / 2 : yScale(idx);
      timelineNodes.push({
        x: spineX,
        y: ny,
        label: d.label,
        rawValue: val,
        formattedValue: d.formattedValue,
        highlight: Boolean(d.highlight),
        color: getSeriesColor(d, idx),
        ratio: Math.abs(val) / maxAbs,
      });
    });
  }

  ctx.restore();

  return {
    titleLines,
    subtitleLines,
    noteLines,
    plotX,
    plotY,
    plotW,
    plotH,
    titleFontSize,
    subtitleFontSize,
    labelFontSize,
    valueFontSize,
    noteFontSize,
    titleStartY,
    subtitleStartY,
    noteStartY,
    layoutMode,
    maxVal: domainMax,
    minVal: domainMin,
    gridTicks,
    bars,
    linePoints,
    baselineY,
    timelineNodes,
    calloutTerm,
    calloutLines,
    calloutFontSize,
    calloutY,
    calloutH,
    calloutPadX,
    calloutPadY,
  };
}

export const d3ChartRenderer: SceneTemplateRenderer<D3ChartSceneSpec> = {
  type: "d3-chart",
  label: "Graphique Animé (D3)",
  render(ctx, spec, context) {
    const { width, height, progress, isDramatic, cache, segmentId, stylePreset } = context;
    const styleTokens = getEditorialStyleTokens(stylePreset);
    const theme = styleTokens.theme;
    const isE24 = stylePreset === "e24-modern";
    const cardRadius = styleTokens.cards.smallRadius;

    drawChartBackdrop(ctx, width, height, isDramatic, stylePreset);

    const cacheKey = [
      "d3-chart-v3",
      stylePreset,
      width,
      height,
      spec.chartKind,
      spec.title ?? "",
      spec.subtitle ?? "",
      spec.unit ?? "",
      spec.note ?? "",
      spec.accentColor ?? "",
      spec.callout?.term ?? "",
      spec.callout?.definition ?? "",
      spec.data
        .map((d) => `${d.label}=${d.value}|${d.formattedValue ?? ""}|${d.highlight ? 1 : 0}|${d.color ?? ""}`)
        .join(";"),
    ].join("::");

    const geom = cache.get(segmentId, cacheKey, () =>
      buildD3ChartGeometry(ctx, spec, context)
    );

    const eased = easeOutCubic(progress * 1.38);

    ctx.save();

    // 1. Editorial header & subtitle
    if (geom.titleLines.length > 0) {
      ctx.font = `800 ${geom.titleFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillStyle = theme.text.primary;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      geom.titleLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          geom.plotX,
          geom.titleStartY + idx * geom.titleFontSize * 1.2
        );
      });
    }

    if (geom.subtitleLines.length > 0) {
      ctx.font = `600 ${geom.subtitleFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillStyle = theme.text.muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      geom.subtitleLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          geom.plotX,
          geom.subtitleStartY + idx * geom.subtitleFontSize * 1.25
        );
      });
    }

    // 2. Render chartKind layout
    if (geom.layoutMode === "vertical-bars") {
      // Grid lines & Y-axis ticks
      const axisFont = Math.max(11, Math.round(geom.labelFontSize * 0.78));
      const barMinX =
        geom.bars.length > 0 ? geom.bars[0].x - 10 : geom.plotX + 60;
      const barMaxX =
        geom.bars.length > 0
          ? geom.bars[geom.bars.length - 1].x +
            geom.bars[geom.bars.length - 1].width +
            10
          : geom.plotX + geom.plotW;

      ctx.font = `600 ${axisFont}px sans-serif`;
      geom.gridTicks.forEach((tick) => {
        ctx.strokeStyle =
          tick.value === 0
            ? "rgba(226, 232, 240, 0.35)"
            : "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = tick.value === 0 ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(barMinX, tick.pos);
        ctx.lineTo(barMaxX, tick.pos);
        ctx.stroke();

        ctx.fillStyle = theme.text.muted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(tick.label, barMinX - 8, tick.pos, Math.max(40, barMinX - geom.plotX - 8));
      });

      geom.bars.forEach((bar, idx) => {
        const stagger = clamp((progress * 1.45 - idx * 0.08) / 0.55, 0, 1);
        const barEase = easeOutCubic(stagger);
        const animH = Math.max(4, bar.height * barEase);
        const isNegative = bar.rawValue < 0;
        const animY = isNegative ? geom.baselineY : geom.baselineY - animH;

        ctx.save();
        ctx.fillStyle = bar.color;
        if (bar.highlight) {
          ctx.shadowColor = bar.color;
          ctx.shadowBlur = styleTokens.cards.glowBlur;
        }
        ctx.beginPath();
        ctx.roundRect(
          bar.x,
          animY,
          bar.width,
          animH,
          isE24 ? [cardRadius, cardRadius, 2, 2] : [8, 8, 2, 2]
        );
        ctx.fill();
        ctx.restore();

        // Count-up French value label above/below bar
        const valText =
          barEase >= 0.96 && bar.formattedValue
            ? bar.formattedValue
            : formatChartValue(bar.rawValue * barEase, spec.unit);
        ctx.font = `800 ${geom.valueFontSize}px sans-serif`;
        ctx.fillStyle = bar.highlight
          ? theme.accent.highlightYellow
          : theme.text.primary;
        ctx.textAlign = "center";
        ctx.textBaseline = isNegative ? "top" : "bottom";
        ctx.fillText(
          valText,
          bar.x + bar.width / 2,
          isNegative ? animY + animH + 6 : animY - 6,
          bar.width * 1.45
        );

        // Category label below axis
        ctx.font = `700 ${geom.labelFontSize}px sans-serif`;
        ctx.fillStyle = bar.highlight ? theme.text.primary : theme.text.secondary;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        bar.wrappedLabelLines.forEach((lblLine, lIdx) => {
          ctx.fillText(
            lblLine,
            bar.x + bar.width / 2,
            geom.baselineY + 10 + lIdx * geom.labelFontSize * 1.18,
            bar.width * 1.25
          );
        });
      });
    } else if (
      geom.layoutMode === "horizontal-bars" ||
      geom.layoutMode === "comparison"
    ) {
      const trackMaxW = geom.plotW;

      geom.bars.forEach((bar, idx) => {
        const stagger = clamp((progress * 1.45 - idx * 0.08) / 0.55, 0, 1);
        const barEase = easeOutCubic(stagger);
        const animW = Math.max(8, bar.width * barEase);

        // Label above track
        ctx.font = `700 ${geom.labelFontSize}px sans-serif`;
        ctx.fillStyle = bar.highlight ? theme.text.primary : theme.text.secondary;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(bar.label, bar.x, bar.y - 6, trackMaxW * 0.65);

        // French value label right-aligned
        const valText =
          barEase >= 0.96 && bar.formattedValue
            ? bar.formattedValue
            : formatChartValue(bar.rawValue * barEase, spec.unit);
        ctx.font = `800 ${geom.valueFontSize}px sans-serif`;
        ctx.fillStyle = bar.highlight
          ? theme.accent.highlightYellow
          : theme.text.primary;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(valText, bar.x + trackMaxW, bar.y - 6, trackMaxW * 0.34);

        // Track background
        ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
        ctx.beginPath();
        ctx.roundRect(bar.x, bar.y, trackMaxW, bar.height, isE24 ? cardRadius : 9);
        ctx.fill();

        if (bar.highlight) {
          ctx.strokeStyle = isE24 ? theme.accent.alertRed : "rgba(250, 204, 21, 0.45)";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        // Animated bar fill
        ctx.save();
        ctx.fillStyle = bar.color;
        if (bar.highlight) {
          ctx.shadowColor = bar.color;
          ctx.shadowBlur = styleTokens.cards.glowBlur;
        }
        ctx.beginPath();
        ctx.roundRect(bar.x, bar.y, Math.min(trackMaxW, animW), bar.height, isE24 ? cardRadius : 9);
        ctx.fill();
        ctx.restore();
      });

      // Comparison delta summary pill when exactly 2 comparison bars exist
      if (geom.layoutMode === "comparison" && geom.bars.length === 2 && eased > 0.45) {
        const [first, second] = geom.bars;
        const delta = second.rawValue - first.rawValue;
        const pctDiff =
          first.rawValue !== 0
            ? ((second.rawValue - first.rawValue) / Math.abs(first.rawValue)) * 100
            : null;
        const deltaPrefix = delta >= 0 ? "+" : "";
        const deltaText = `Écart : ${deltaPrefix}${formatChartValue(delta, spec.unit)}${
          pctDiff !== null && !spec.unit?.includes("%")
            ? ` (${deltaPrefix}${formatFrenchPercent(pctDiff, 1)})`
            : ""
        }`;

        const badgeFont = Math.max(13, Math.round(geom.labelFontSize * 0.88));
        ctx.save();
        ctx.globalAlpha = clamp((eased - 0.45) / 0.35, 0, 1);
        ctx.font = `800 ${badgeFont}px sans-serif`;
        const textW = ctx.measureText(deltaText).width;
        const pillW = Math.min(geom.plotW, textW + badgeFont * 2);
        const pillH = badgeFont * 1.9;
        const pillX = geom.plotX;
        const pillY = Math.min(
          geom.noteStartY - pillH - 8,
          second.y + second.height + 16
        );

        ctx.fillStyle = styleTokens.cards.cardBg;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, isE24 ? styleTokens.cards.badgeRadius : pillH / 2);
        ctx.fill();
        ctx.strokeStyle = spec.accentColor || theme.accent.brightBlue;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = theme.accent.highlightYellow;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(deltaText, pillX + pillW / 2, pillY + pillH / 2, pillW - 16);
        ctx.restore();
      }
    } else if (geom.layoutMode === "line" && geom.linePoints.length > 0) {
      const firstPt = geom.linePoints[0];
      const lastPt = geom.linePoints[geom.linePoints.length - 1];
      const lineLeft = Math.min(firstPt.x, lastPt.x) - 16;
      const lineRight = Math.max(firstPt.x, lastPt.x) + 16;
      const strokeColor = spec.accentColor || theme.accent.brightBlue;
      const axisFont = Math.max(11, Math.round(geom.labelFontSize * 0.78));

      // Y-axis gridlines
      ctx.font = `600 ${axisFont}px sans-serif`;
      geom.gridTicks.forEach((tick) => {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lineLeft, tick.pos);
        ctx.lineTo(lineRight, tick.pos);
        ctx.stroke();

        ctx.fillStyle = theme.text.muted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(
          tick.label,
          lineLeft - 8,
          tick.pos,
          Math.max(40, lineLeft - geom.plotX - 8)
        );
      });

      // Progressive horizontal clip reveal using d3.area().context(ctx) and d3.line().context(ctx)
      const sweepX = lineLeft + (lineRight - lineLeft) * eased;
      ctx.save();
      ctx.beginPath();
      ctx.rect(lineLeft - 4, geom.plotY, Math.max(1, sweepX - lineLeft + 4), geom.plotH);
      ctx.clip();

      if (geom.linePoints.length > 1) {
        const areaGen = area<CachedLinePoint>()
          .x((d) => d.x)
          .y0(geom.baselineY)
          .y1((d) => d.y)
          .curve(curveMonotoneX)
          .context(ctx);

        const areaFill = ctx.createLinearGradient(0, geom.plotY, 0, geom.baselineY);
        areaFill.addColorStop(0, isE24 ? "rgba(197, 185, 255, 0.34)" : "rgba(56, 189, 248, 0.34)");
        areaFill.addColorStop(1, isE24 ? "rgba(197, 185, 255, 0.02)" : "rgba(56, 189, 248, 0.02)");

        ctx.beginPath();
        areaGen(geom.linePoints);
        ctx.fillStyle = areaFill;
        ctx.fill();

        const lineGen = line<CachedLinePoint>()
          .x((d) => d.x)
          .y((d) => d.y)
          .curve(curveMonotoneX)
          .context(ctx);

        ctx.beginPath();
        lineGen(geom.linePoints);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 4.5;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      }
      ctx.restore();

      // Points, values, and X labels
      const maxXLabels = geom.linePoints.length > 6 ? 4 : geom.linePoints.length;
      const labelStep = Math.max(1, Math.ceil(geom.linePoints.length / maxXLabels));

      geom.linePoints.forEach((pt, idx) => {
        const threshold =
          geom.linePoints.length <= 1
            ? 0.2
            : idx / Math.max(1, geom.linePoints.length - 1);
        const pointReveal = clamp((eased - threshold * 0.85) / 0.15, 0, 1);

        if (pointReveal > 0) {
          ctx.save();
          ctx.globalAlpha = pointReveal;
          ctx.fillStyle = pt.highlight ? theme.accent.highlightYellow : strokeColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.highlight ? 7.5 : 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = theme.backdrop.neutralStops[0];
          ctx.stroke();

          const isKeyPoint =
            pt.highlight ||
            idx === 0 ||
            idx === geom.linePoints.length - 1 ||
            geom.linePoints.length <= 5;
          if (isKeyPoint) {
            const valLabel =
              pt.formattedValue || formatChartValue(pt.rawValue, spec.unit);
            ctx.font = `800 ${Math.round(geom.valueFontSize * 0.9)}px sans-serif`;
            ctx.fillStyle = pt.highlight
              ? theme.accent.highlightYellow
              : theme.text.primary;
            ctx.textAlign = "center";
            ctx.textBaseline = "bottom";
            ctx.fillText(valLabel, pt.x, pt.y - 12);
          }
          ctx.restore();
        }

        if (
          idx % labelStep === 0 ||
          idx === geom.linePoints.length - 1
        ) {
          ctx.font = `700 ${Math.round(geom.labelFontSize * 0.86)}px sans-serif`;
          ctx.fillStyle = theme.text.secondary;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(pt.label, pt.x, geom.baselineY + 10, 96);
        }
      });
    } else if (geom.layoutMode === "timeline" && geom.timelineNodes.length > 0) {
      const firstNode = geom.timelineNodes[0];
      const lastNode = geom.timelineNodes[geom.timelineNodes.length - 1];
      const spineX = firstNode.x;
      const spineEndY =
        firstNode.y + (lastNode.y - firstNode.y) * Math.min(1, eased * 1.05);

      // Base spine guide
      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(spineX, firstNode.y);
      ctx.lineTo(spineX, lastNode.y);
      ctx.stroke();

      // Animated active spine
      if (geom.timelineNodes.length > 1) {
        ctx.strokeStyle = spec.accentColor || theme.accent.brightBlue;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(spineX, firstNode.y);
        ctx.lineTo(spineX, spineEndY);
        ctx.stroke();
      }

      const cardLeft = spineX + 26;
      const cardW = Math.max(120, geom.plotX + geom.plotW - cardLeft);
      const cardH = clamp(
        (geom.plotH / Math.max(1, geom.timelineNodes.length)) * 0.72,
        42,
        68
      );

      geom.timelineNodes.forEach((node, idx) => {
        const stagger = clamp((progress * 1.45 - idx * 0.1) / 0.45, 0, 1);
        const nodeEase = easeOutCubic(stagger);
        if (nodeEase <= 0) return;

        ctx.save();
        ctx.globalAlpha = nodeEase;

        // Node circle
        ctx.fillStyle = node.highlight
          ? theme.accent.highlightYellow
          : node.color;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.highlight ? 10 : 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = theme.backdrop.neutralStops[0];
        ctx.stroke();

        // Milestone card
        const slideOffset = (1 - nodeEase) * 18;
        const cardY = node.y - cardH / 2;
        ctx.fillStyle = node.highlight
          ? isE24
            ? "rgba(51, 35, 196, 0.65)"
            : "rgba(30, 58, 138, 0.68)"
          : styleTokens.cards.cardBg;
        ctx.beginPath();
        ctx.roundRect(cardLeft + slideOffset, cardY, cardW, cardH, cardRadius);
        ctx.fill();
        ctx.strokeStyle = node.highlight
          ? theme.accent.highlightYellow
          : styleTokens.cards.cardBorder;
        ctx.lineWidth = node.highlight ? 2 : 1;
        ctx.stroke();

        ctx.font = `700 ${geom.labelFontSize}px sans-serif`;
        ctx.fillStyle = theme.text.primary;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          node.label,
          cardLeft + slideOffset + 14,
          node.y,
          cardW * 0.54
        );

        const valLabel =
          node.formattedValue
            ? node.formattedValue
            : formatChartValue(node.rawValue * nodeEase, spec.unit);
        ctx.font = `800 ${geom.valueFontSize}px sans-serif`;
        ctx.fillStyle = node.highlight
          ? theme.accent.highlightYellow
          : node.color;
        ctx.textAlign = "right";
        ctx.fillText(
          valLabel,
          cardLeft + slideOffset + cardW - 14,
          node.y,
          cardW * 0.36
        );

        ctx.restore();
      });
    }

    // 3. Optional micro-context term callout inside safeZone
    if (geom.calloutLines.length > 0 && geom.calloutH > 0) {
      const calloutAlpha = clamp((progress - 0.1) / 0.25, 0, 1);
      ctx.save();
      ctx.globalAlpha = calloutAlpha;
      ctx.fillStyle = styleTokens.cards.cardBg;
      ctx.beginPath();
      ctx.roundRect(geom.plotX, geom.calloutY, geom.plotW, geom.calloutH, cardRadius);
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = styleTokens.cards.cardBorder;
      ctx.stroke();

      // Left accent strip
      ctx.fillStyle = spec.accentColor || (isE24 ? theme.accent.alertRed : theme.accent.highlightYellow);
      ctx.beginPath();
      ctx.roundRect(geom.plotX + 8, geom.calloutY + 8, 4, geom.calloutH - 16, 2);
      ctx.fill();

      ctx.font = `600 ${geom.calloutFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillStyle = theme.text.secondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      geom.calloutLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          geom.plotX + geom.calloutPadX + 10,
          geom.calloutY + geom.calloutPadY + idx * geom.calloutFontSize * 1.28,
          geom.plotW - geom.calloutPadX * 2 - 12
        );
      });
      ctx.restore();
    }

    // 4. Optional source/methodology note at bottom of safeZone
    if (geom.noteLines.length > 0) {
      ctx.font = `600 ${geom.noteFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillStyle = theme.text.muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      geom.noteLines.forEach((lineText, idx) => {
        ctx.fillText(
          lineText,
          geom.plotX,
          geom.noteStartY + idx * geom.noteFontSize * 1.25
        );
      });
    }

    ctx.restore();
  },
};
