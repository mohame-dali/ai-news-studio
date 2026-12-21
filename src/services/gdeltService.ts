import type { GdeltCoverageContext, NewsSceneSpec } from "../types";

export type GdeltD3ChartSpec = Extract<NewsSceneSpec, { type: "d3-chart" }>;

export interface FetchGdeltContextParams {
  query: string;
  timespan?: "24h" | "7d" | "30d";
  mode?: "timelinevol" | "timelinetone";
  refresh?: boolean;
}

export async function fetchGdeltCoverageContextClient(
  params: FetchGdeltContextParams
): Promise<GdeltCoverageContext> {
  const query = params.query.trim();
  if (!query) {
    return {
      success: false,
      degraded: true,
      query: "",
      timespan: params.timespan || "7d",
      mode: params.mode || "timelinevol",
      windowLabel: "7 derniers jours",
      subtitle: "Couverture médiatique mondiale — GDELT",
      sourceLabel: "Couverture médiatique mondiale — GDELT",
      unit: "% vol.",
      fetchedAt: new Date().toISOString(),
      isCached: false,
      points: [],
      error: "Mot-clé requis pour interroger GDELT.",
    };
  }

  const sp = new URLSearchParams({
    query,
    timespan: params.timespan || "7d",
    mode: params.mode || "timelinevol",
  });
  if (params.refresh) {
    sp.set("refresh", "1");
  }

  try {
    const res = await fetch(`/api/news/gdelt-context?${sp.toString()}`);
    if (!res.ok) {
      return {
        success: false,
        degraded: true,
        query,
        timespan: params.timespan || "7d",
        mode: params.mode || "timelinevol",
        windowLabel:
          params.timespan === "24h"
            ? "Dernières 24 heures"
            : params.timespan === "30d"
              ? "30 derniers jours"
              : "7 derniers jours",
        subtitle: "Couverture médiatique mondiale — GDELT",
        sourceLabel: "Couverture médiatique mondiale — GDELT",
        unit: "% vol.",
        fetchedAt: new Date().toISOString(),
        isCached: false,
        points: [],
        error: `Service GDELT indisponible (HTTP ${res.status}).`,
      };
    }
    return (await res.json()) as GdeltCoverageContext;
  } catch (err) {
    return {
      success: false,
      degraded: true,
      query,
      timespan: params.timespan || "7d",
      mode: params.mode || "timelinevol",
      windowLabel: "7 derniers jours",
      subtitle: "Couverture médiatique mondiale — GDELT",
      sourceLabel: "Couverture médiatique mondiale — GDELT",
      unit: "% vol.",
      fetchedAt: new Date().toISOString(),
      isCached: false,
      points: [],
      error: `Erreur réseau GDELT : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function formatGdeltTimestampFr(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Downsamples GDELT points to at most ~10 legible chart points while preserving peak & latest.
 */
export function buildGdeltD3ChartScene(
  context: GdeltCoverageContext,
  options: { title?: string; maxPoints?: number } = {}
): GdeltD3ChartSpec {
  const rawPoints = context.points || [];
  const maxPoints = Math.max(4, Math.min(14, options.maxPoints ?? 10));
  let selected = rawPoints;

  if (rawPoints.length > maxPoints) {
    const step = (rawPoints.length - 1) / (maxPoints - 1);
    const indices = new Set<number>();
    for (let i = 0; i < maxPoints; i++) {
      indices.add(Math.round(i * step));
    }
    let peakIdx = 0;
    rawPoints.forEach((pt, idx) => {
      if (pt.value > rawPoints[peakIdx].value) peakIdx = idx;
    });
    indices.add(peakIdx);
    indices.add(rawPoints.length - 1);
    selected = Array.from(indices)
      .sort((a, b) => a - b)
      .slice(0, maxPoints)
      .map((idx) => rawPoints[idx]);
  }

  let peakVal = -Infinity;
  selected.forEach((pt) => {
    if (pt.value > peakVal) peakVal = pt.value;
  });

  const windowMap: Record<string, string> = {
    "24h": "24h",
    "7d": "7 jours",
    "30d": "30 jours",
  };
  const windowShort = windowMap[context.timespan] || context.windowLabel || context.timespan;
  const formattedTs = formatGdeltTimestampFr(context.fetchedAt);

  return {
    type: "d3-chart",
    provenance: "PUBLIC_DATA",
    chartKind: "line",
    title: options.title?.trim() || `Attention médiatique : ${context.query}`,
    subtitle: "Couverture médiatique mondiale — GDELT",
    sourceLabel: "Couverture médiatique mondiale — GDELT",
    unit: context.unit || "% vol.",
    data: selected.map((pt) => ({
      label: pt.label,
      value: Number(pt.value.toFixed(3)),
      formattedValue: `${pt.value.toFixed(2)}${context.mode === "timelinetone" ? "" : "%"}`,
      highlight: pt.value === peakVal,
    })),
    note: `Part du volume médiatique (${windowShort}) · Requête « ${context.query} » · Relevé GDELT du ${formattedTs}`,
  };
}
