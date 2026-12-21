import type { NewsSceneSpec } from "@/types";

export type EcbSeriesId = "EXR" | "FM" | "ICP";

export interface EcbFinanceData {
  ok: boolean;
  success: boolean;
  degraded?: boolean;
  seriesId: EcbSeriesId;
  seriesLabel: string;
  labels: string[];
  values: number[];
  unit: string;
  source: string;
  asOfDate: string;
  error?: string;
}

export type EcbD3ChartSpec = Extract<NewsSceneSpec, { type: "d3-chart" }>;
export type EcbBigNumberSpec = Extract<NewsSceneSpec, { type: "big-number" }>;

const ECB_DEFAULT_SOURCE = "Source: European Central Bank (ECB Data Portal)";

export function inferEcbSeriesIdForBeat(text: string): EcbSeriesId {
  const norm = (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (/\b(eur\/usd|euro\/dollar|dollar|taux de change|devise|devises|forex|change)\b/i.test(norm)) {
    return "EXR";
  }
  if (/\b(taux directeur|taux d'interet|bce|ecb|refinancement|politique monetaire|lagarde)\b/i.test(norm)) {
    return "FM";
  }
  return "ICP";
}

export async function fetchEcbSeriesClient(params: {
  series?: EcbSeriesId;
  lastNObservations?: number;
  signal?: AbortSignal;
}): Promise<EcbFinanceData> {
  const seriesId = params.series || "EXR";
  const lastN = Math.min(36, Math.max(2, Math.floor(params.lastNObservations ?? 10)));
  const sp = new URLSearchParams({
    series: seriesId,
    lastNObservations: String(lastN),
  });

  try {
    const res = await fetch(`/api/finance/ecb?${sp.toString()}`, {
      signal: params.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        success: false,
        degraded: true,
        seriesId,
        seriesLabel: "Données BCE",
        labels: [],
        values: [],
        unit: "",
        source: ECB_DEFAULT_SOURCE,
        asOfDate: "",
        error: `Données BCE indisponibles (HTTP ${res.status}).`,
      };
    }
    const json = (await res.json()) as Partial<EcbFinanceData>;
    const labels = Array.isArray(json.labels)
      ? json.labels.filter((l): l is string => typeof l === "string" && Boolean(l.trim()))
      : [];
    const values = Array.isArray(json.values)
      ? json.values.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      : [];

    if (!json.success || labels.length === 0 || values.length !== labels.length) {
      return {
        ok: false,
        success: false,
        degraded: true,
        seriesId,
        seriesLabel: json.seriesLabel || "Données BCE",
        labels: [],
        values: [],
        unit: json.unit || "",
        source: json.source || ECB_DEFAULT_SOURCE,
        asOfDate: "",
        error: json.error || "Aucune série BCE exploitable.",
      };
    }

    return {
      ok: true,
      success: true,
      degraded: false,
      seriesId: (json.seriesId as EcbSeriesId) || seriesId,
      seriesLabel: json.seriesLabel || `Série BCE ${seriesId}`,
      labels,
      values,
      unit: json.unit || "",
      source: json.source || ECB_DEFAULT_SOURCE,
      asOfDate: json.asOfDate || labels[labels.length - 1],
    };
  } catch (err) {
    return {
      ok: false,
      success: false,
      degraded: true,
      seriesId,
      seriesLabel: "Données BCE",
      labels: [],
      values: [],
      unit: "",
      source: ECB_DEFAULT_SOURCE,
      asOfDate: "",
      error: err instanceof Error ? err.message : "Erreur réseau BCE.",
    };
  }
}

export function buildEcbD3ChartScene(
  data: EcbFinanceData,
  options: { title?: string; variant?: "line" | "bar" | "area" } = {}
): EcbD3ChartSpec {
  const points = data.labels.slice(-10).map((label, idx, slicedLabels) => {
    const valOffset = data.values.length - slicedLabels.length + idx;
    return {
      label: label.length >= 10 ? label.slice(5) : label,
      value: Math.round((data.values[valOffset] ?? 0) * 1000) / 1000,
    };
  });

  return {
    type: "d3-chart",
    provenance: "PUBLIC_DATA",
    sourceLabel: data.source || ECB_DEFAULT_SOURCE,
    asOfDate: data.asOfDate || data.labels[data.labels.length - 1],
    chartKind: options.variant === "bar" ? "bar" : "line",
    title: options.title || data.seriesLabel,
    unit: data.unit,
    data:
      points.length >= 2
        ? points
        : [
            ...points,
            ...(points[0] ? [{ ...points[0] }] : []),
          ],
  };
}

export function buildEcbBigNumberScene(
  data: EcbFinanceData,
  options: { badgeLabel?: string; caption?: string } = {}
): EcbBigNumberSpec {
  const latestValue = data.values[data.values.length - 1] ?? 0;
  const formattedValue =
    data.seriesId === "EXR"
      ? latestValue.toFixed(4).replace(".", ",")
      : latestValue.toFixed(2).replace(".", ",");

  return {
    type: "big-number",
    provenance: "PUBLIC_DATA",
    sourceLabel: data.source || ECB_DEFAULT_SOURCE,
    asOfDate: data.asOfDate || data.labels[data.labels.length - 1],
    formattedValue,
    unit: data.unit,
    badgeLabel: options.badgeLabel || `BCE • ${data.seriesId}`,
    contextText: options.caption || data.seriesLabel,
  };
}
