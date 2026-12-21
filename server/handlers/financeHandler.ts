import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import {
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import {
  SafeFetchError,
  fetchWithValidatedRedirects,
  type DnsLookupFn,
} from '../safeFetch.ts';

export const ECB_ALLOWED_HOSTS = [
  'data-api.ecb.europa.eu',
  'data.ecb.europa.eu',
] as const;

export const ECB_SOURCE_ATTRIBUTION =
  'Source: European Central Bank (ECB Data Portal)';

export type EcbSeriesId = 'EXR' | 'FM' | 'ICP';

export interface EcbSeriesConfig {
  id: EcbSeriesId;
  dataflow: string;
  key: string;
  unit: string;
  title: string;
  defaultObservations: number;
}

export const ECB_SERIES_PRESETS: Record<EcbSeriesId, EcbSeriesConfig> = {
  EXR: {
    id: 'EXR',
    dataflow: 'EXR',
    key: 'D.USD.EUR.SP00.A',
    unit: 'USD/EUR',
    title: 'Taux de change EUR/USD (BCE)',
    defaultObservations: 10,
  },
  FM: {
    id: 'FM',
    dataflow: 'FM',
    key: 'M.U2.EUR.4F.KR.MRR_FR.LEV',
    unit: '%',
    title: 'Taux directeur BCE (Zone euro)',
    defaultObservations: 10,
  },
  ICP: {
    id: 'ICP',
    dataflow: 'ICP',
    key: 'M.U2.N.000000.4.ANR',
    unit: '%',
    title: 'Inflation annuelle zone euro (IPCH)',
    defaultObservations: 10,
  },
};

export interface EcbSeriesResult {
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

const ECB_CACHE_TTL_MS = 5 * 60 * 1000;
const ecbSeriesCache = new Map<
  string,
  { result: EcbSeriesResult; timestamp: number }
>();

export function resetFinanceCachesForTesting(): void {
  ecbSeriesCache.clear();
}

export function resolveEcbSeriesId(raw?: string | null): EcbSeriesId | null {
  const norm = (raw || '').trim().toUpperCase();
  if (norm === 'EXR' || norm === 'EURUSD' || norm === 'FX') return 'EXR';
  if (norm === 'FM' || norm === 'POLICY_RATE' || norm === 'RATES') return 'FM';
  if (norm === 'ICP' || norm === 'HICP' || norm === 'INFLATION') return 'ICP';
  return null;
}

function isValidObservationDateLabel(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ||
    /^\d{4}-\d{2}$/.test(trimmed) ||
    /^\d{4}-Q[1-4]$/i.test(trimmed) ||
    /^\d{4}$/.test(trimmed)
  );
}

export function parseEcbSdmxPayload(
  payload: unknown,
  seriesId: EcbSeriesId
):
  | {
      ok: true;
      labels: string[];
      values: number[];
      unit: string;
      source: string;
      asOfDate: string;
      seriesLabel: string;
    }
  | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Réponse SDMX BCE vide ou invalide.' };
  }

  const preset = ECB_SERIES_PRESETS[seriesId];
  const root = payload as Record<string, any>;
  const dataSets = Array.isArray(root.dataSets) ? root.dataSets : [];
  const dataSet = dataSets[0];
  if (!dataSet || typeof dataSet !== 'object') {
    return { ok: false, error: 'Jeu de données SDMX BCE absent.' };
  }

  const obsDimensions = Array.isArray(root.structure?.dimensions?.observation)
    ? root.structure.dimensions.observation
    : [];
  const timeDimension =
    obsDimensions.find(
      (d: any) =>
        String(d?.id || '').toUpperCase() === 'TIME_PERIOD' ||
        String(d?.role || '').toUpperCase() === 'TIME_PERIOD'
    ) || obsDimensions[0];
  const timeValues = Array.isArray(timeDimension?.values) ? timeDimension.values : [];
  if (timeValues.length === 0) {
    return { ok: false, error: 'Dimension temporelle SDMX BCE absente.' };
  }

  let rawObsEntries: Array<[number, unknown]> = [];

  if (dataSet.series && typeof dataSet.series === 'object') {
    const seriesList = Object.values(dataSet.series) as Array<Record<string, any>>;
    const firstSeries = seriesList.find(
      (s) => s && typeof s.observations === 'object' && s.observations !== null
    );
    if (!firstSeries) {
      return { ok: false, error: 'Série statistique BCE introuvable.' };
    }
    rawObsEntries = Object.entries(firstSeries.observations).map(([idxStr, arr]) => [
      Number(idxStr),
      Array.isArray(arr) ? arr[0] : arr,
    ]);
  } else if (dataSet.observations && typeof dataSet.observations === 'object') {
    rawObsEntries = Object.entries(dataSet.observations).map(([key, arr]) => {
      const lastPart = key.split(':').pop() || '';
      return [Number(lastPart), Array.isArray(arr) ? arr[0] : arr];
    });
  } else {
    return { ok: false, error: 'Aucune observation SDMX trouvée.' };
  }

  if (rawObsEntries.length === 0) {
    return { ok: false, error: 'Aucune observation disponible pour cette série BCE.' };
  }

  rawObsEntries.sort((a, b) => a[0] - b[0]);

  const labels: string[] = [];
  const values: number[] = [];

  for (const [idx, rawVal] of rawObsEntries) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= timeValues.length) {
      return { ok: false, error: 'Index temporel SDMX BCE invalide.' };
    }
    const labelRaw = String(timeValues[idx]?.id || timeValues[idx]?.name || '').trim();
    if (!isValidObservationDateLabel(labelRaw)) {
      return { ok: false, error: `Date d'observation BCE invalide : ${labelRaw || 'vide'}.` };
    }
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
      return {
        ok: false,
        error: `Valeur statistique BCE non finie ou manquante pour ${labelRaw}.`,
      };
    }
    labels.push(labelRaw);
    values.push(Math.round(rawVal * 10_000) / 10_000);
  }

  if (labels.length === 0 || values.length !== labels.length) {
    return { ok: false, error: 'Série BCE vide après validation.' };
  }

  return {
    ok: true,
    labels,
    values,
    unit: preset.unit,
    source: ECB_SOURCE_ATTRIBUTION,
    asOfDate: labels[labels.length - 1],
    seriesLabel: preset.title,
  };
}

export interface FetchEcbSeriesOptions {
  series?: string;
  lastNObservations?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
}

export async function fetchEcbSeriesServer(
  options: FetchEcbSeriesOptions = {}
): Promise<EcbSeriesResult> {
  const seriesId = resolveEcbSeriesId(options.series || 'EXR');
  if (!seriesId) {
    return {
      ok: false,
      success: false,
      degraded: false,
      seriesId: 'EXR',
      seriesLabel: ECB_SERIES_PRESETS.EXR.title,
      labels: [],
      values: [],
      unit: ECB_SERIES_PRESETS.EXR.unit,
      source: ECB_SOURCE_ATTRIBUTION,
      asOfDate: '',
      error: "Série BCE non prise en charge (valeurs autorisées : EXR, FM, ICP).",
    };
  }

  const preset = ECB_SERIES_PRESETS[seriesId];
  const lastN = Math.min(
    36,
    Math.max(
      2,
      Math.floor(options.lastNObservations ?? preset.defaultObservations)
    )
  );
  const cacheKey = `ecb::${seriesId}::${lastN}`;
  const cached = ecbSeriesCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp <= ECB_CACHE_TTL_MS) {
    return cached.result;
  }

  const endpoint = `https://data-api.ecb.europa.eu/service/data/${preset.dataflow}/${preset.key}?format=jsondata&lastNObservations=${lastN}`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  try {
    const res = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...ECB_ALLOWED_HOSTS],
      headers: {
        Accept: 'application/vnd.sdmx.data+json;version=1.0.0-wd,application/json',
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });

    if (!res.ok) {
      return {
        ok: false,
        success: false,
        degraded: true,
        seriesId,
        seriesLabel: preset.title,
        labels: [],
        values: [],
        unit: preset.unit,
        source: ECB_SOURCE_ATTRIBUTION,
        asOfDate: '',
        error: `Portail BCE indisponible (HTTP ${res.status}).`,
      };
    }

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch {
      return {
        ok: false,
        success: false,
        degraded: true,
        seriesId,
        seriesLabel: preset.title,
        labels: [],
        values: [],
        unit: preset.unit,
        source: ECB_SOURCE_ATTRIBUTION,
        asOfDate: '',
        error: 'JSON SDMX BCE malformé.',
      };
    }

    const parsed = parseEcbSdmxPayload(rawJson, seriesId);
    if (!parsed.ok) {
      return {
        ok: false,
        success: false,
        degraded: true,
        seriesId,
        seriesLabel: preset.title,
        labels: [],
        values: [],
        unit: preset.unit,
        source: ECB_SOURCE_ATTRIBUTION,
        asOfDate: '',
        error: parsed.error,
      };
    }

    const result: EcbSeriesResult = {
      ok: true,
      success: true,
      seriesId,
      seriesLabel: parsed.seriesLabel,
      labels: parsed.labels,
      values: parsed.values,
      unit: parsed.unit,
      source: parsed.source,
      asOfDate: parsed.asOfDate,
    };
    ecbSeriesCache.set(cacheKey, { result, timestamp: Date.now() });
    return result;
  } catch (err) {
    return {
      ok: false,
      success: false,
      degraded: true,
      seriesId,
      seriesLabel: preset.title,
      labels: [],
      values: [],
      unit: preset.unit,
      source: ECB_SOURCE_ATTRIBUTION,
      asOfDate: '',
      error:
        err instanceof SafeFetchError
          ? err.message
          : `Erreur réseau BCE : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function handleFinanceRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname !== '/api/finance/ecb') {
    return false;
  }

  if (req.method !== 'GET') {
    sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
    return true;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  if (
    !enforcePerIpRateLimit(
      req,
      res,
      'finance-ecb',
      getConfiguredHourlyQuota('FINANCE_RATE_LIMIT_PER_HOUR', 120)
    )
  ) {
    return true;
  }

  const rawSeries = (fullUrl.searchParams.get('series') || 'EXR').trim();
  const resolved = resolveEcbSeriesId(rawSeries);
  if (!resolved) {
    sendJsonError(
      res,
      400,
      "Série BCE invalide. Valeurs prises en charge : EXR, FM, ICP."
    );
    return true;
  }

  const rawLastN = parseInt(
    fullUrl.searchParams.get('lastNObservations') || '10',
    10
  );
  const lastNObservations = Number.isFinite(rawLastN) ? rawLastN : 10;

  const result = await fetchEcbSeriesServer({
    series: resolved,
    lastNObservations,
  });

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(result));
  return true;
}
