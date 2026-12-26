import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { loadEnvFiles } from '../env.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import {
  SafeFetchError,
  fetchWithValidatedRedirects,
  type DnsLookupFn,
  type SafeFetchResponse,
} from '../safeFetch.ts';

export type MediaProviderId =
  | 'pixabay'
  | 'unsplash'
  | 'europeana'
  | 'openverse'
  | 'wikimedia'
  | 'nasa'
  | 'pexels'
  | 'internet_archive'
  | 'eu_av_portal'
  | 'generated';

export const OPEN_SOURCE_MEDIA_ALLOWED_HOSTS = [
  'fr.wikipedia.org',
  'en.wikipedia.org',
  'commons.wikimedia.org',
  'upload.wikimedia.org',
  'images-api.nasa.gov',
  'images-assets.nasa.gov',
  'api.pexels.com',
  'api.unsplash.com',
  'pixabay.com',
  'archive.org',
  'audiovisual.ec.europa.eu',
  'data.europa.eu',
] as const;

export const MEDIA_PROXY_ALLOWED_HOSTS = [
  ...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS,
  'videos.pexels.com',
  'images.pexels.com',
  'cdn.pixabay.com',
  'pixabay.com',
  'vod-progressive.akamaized.net',
  'images.unsplash.com',
  'api.openverse.org',
] as const;

export function isAllowedArchiveMediaHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (clean === 'archive.org') return true;
  return /^[a-z0-9-]+\.(?:us\.)?archive\.org$/.test(clean);
}

export function isAllowedMediaProxyHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (
    MEDIA_PROXY_ALLOWED_HOSTS.includes(clean as (typeof MEDIA_PROXY_ALLOWED_HOSTS)[number])
  ) {
    return true;
  }
  return isAllowedArchiveMediaHost(clean);
}

const MEDIA_PROXY_MAX_BYTES = 40 * 1024 * 1024;

/** SVG is rejected by /api/media/proxy with 415 — never return it from search. */
export function isSvgMediaUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  const clean = rawUrl.split('?')[0].split('#')[0].trim().toLowerCase();
  return clean.endsWith('.svg') || clean.endsWith('.svgz');
}

export function isSvgMimeType(mimeType: unknown): boolean {
  if (typeof mimeType !== 'string' || !mimeType) return false;
  return mimeType.toLowerCase().split(';')[0].trim().startsWith('image/svg');
}

/**
 * Write an already-fetched (safeFetch, byte-capped) body to the client in
 * 64 KiB chunks, enforcing the byte cap on the bytes actually sent.
 * safeFetch.ts still buffers the upstream body (SafeFetchResponse.body is a
 * Buffer); true end-to-end streaming would need a streaming safeFetch API,
 * which is outside this change. This removes the single res.end(body) write
 * and guarantees no more than maxBytes is ever sent.
 */
function streamBufferedBodyToResponse(
  res: ServerResponse,
  body: Buffer,
  maxBytes: number
): boolean {
  if (body.byteLength > maxBytes) return false;
  let offset = 0;
  while (offset < body.byteLength) {
    const chunk = body.subarray(offset, Math.min(body.byteLength, offset + 64 * 1024));
    offset += chunk.byteLength;
    res.write(chunk);
  }
  res.end();
  return true;
}

/** Atomic sync write: temp file (wx, 0600) + rename, temp removed on failure. */
function writeFileAtomicSync(
  targetPath: string,
  data: Buffer | string,
  encoding: BufferEncoding = 'utf8'
): void {
  const tmpPath = `${targetPath}.${crypto.randomUUID()}.tmp`;
  try {
    if (typeof data === 'string') {
      fs.writeFileSync(tmpPath, data, { encoding, flag: 'wx', mode: 0o600 });
    } else {
      fs.writeFileSync(tmpPath, data, { flag: 'wx', mode: 0o600 });
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure for a temp file that may not exist
    }
    throw err;
  }
}

export const DEFAULT_PIXABAY_MEDIA_HOSTS = [
  'cdn.pixabay.com',
  'pixabay.com',
  'vod-progressive.akamaized.net',
  'i.vimeocdn.com',
] as const;

export function getPixabayAllowedMediaHosts(): Set<string> {
  const allowed = new Set<string>(DEFAULT_PIXABAY_MEDIA_HOSTS);
  const envAllowlist = process.env.PIXABAY_MEDIA_HOST_ALLOWLIST || '';
  for (const rawHost of envAllowlist.split(',')) {
    const clean = rawHost.trim().toLowerCase();
    if (!clean || clean.includes('/') || clean.includes('*') || clean.includes(' ')) continue;
    if (/^[a-z0-9.-]+$/.test(clean) && !clean.endsWith('.local') && clean !== 'localhost') {
      allowed.add(clean);
    }
  }
  return allowed;
}

export type MediaProvenance =
  | 'VERIFIED_PRESS'
  | 'PUBLIC_DATA'
  | 'ORIGINAL_GRAPHIC'
  | 'AI_RECONSTRUCTION';

export interface MediaAsset {
  provider: MediaProviderId;
  mediaId: string;
  url: string;
  localPath?: string;
  license: string;
  attribution: string;
  sourceUrl: string;
  mediaType?: 'image' | 'video';
  durationSec?: number;
  posterUrl?: string;
  editorialUseAllowed: boolean;
  provenance?: MediaProvenance;
  generatedByAi?: boolean;
  visualStatus?: 'pending_review' | 'approved' | 'rejected';
}

export interface NormalizedMediaItem extends MediaAsset {
  id: string | number;
  type: 'image' | 'video';
  thumbnail: string;
  author: string;
  artist?: string;
  authorUrl?: string;
  width?: number;
  height?: number;
  duration?: number;
  durationSec?: number;
  posterUrl?: string;
  licenseUrl: string;
  source: string;
  title?: string;
  description?: string;
  downloadLocation?: string;
  downloadLocationUrl?: string;
  isGenericStock?: boolean;
  provenanceSidecarUrl?: string;
  imageSha256?: string;
  sidecarImageSha256?: string;
  promptSummary?: string;
  aiGeneratorProvider?: string;
  seed?: number;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  tags?: string[];
  locationHint?: string;
  mediaCategory?:
    | 'documentary_archival'
    | 'thematic_stock'
    | 'explanatory_illustration'
    | 'map_or_data_viz'
    | 'ai_reconstruction';
  mediaRole?: 'documentary-photo' | 'split-comparison' | 'leader-portrait';
}

export type OpenverseMediaItem = NormalizedMediaItem;

export interface MediaProviderStatus {
  openverse: boolean;
  wikimedia: boolean;
  nasa?: boolean;
  pexels?: boolean;
  internet_archive?: boolean;
  eu_av_portal?: boolean;
  pixabay: boolean;
  unsplash: boolean;
  europeana: boolean;
  generated?: boolean;
}

const PROVIDER_CACHE_TTL_MS = 15 * 60 * 1000;
const PIXABAY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PROVIDER_CACHE_ENTRIES = 256;
const providerSearchCache = new Map<
  string,
  {
    items: NormalizedMediaItem[];
    timestamp: number;
    ttlMs?: number;
  }
>();

export const OPENVERSE_TIMEOUT_MS = 8_000;
export const OPENVERSE_COOLDOWN_MS = 60_000;
export const OPENVERSE_MIN_INTERVAL_MS = 1_200;
export const OPENVERSE_MAX_CONCURRENCY = 2;
export const OPENVERSE_NEGATIVE_CACHE_TTL_MS = 30_000;
export const OPENVERSE_MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

type OpenverseSearchResult = {
  ok: boolean;
  degraded?: boolean;
  items: NormalizedMediaItem[];
  results?: NormalizedMediaItem[];
  status?: number;
  error?: string;
};

let openversePacingChain: Promise<void> = Promise.resolve();
let openverseActiveCount = 0;
const openverseWaitQueue: Array<() => void> = [];
const openverseInFlightRequests = new Map<string, Promise<OpenverseSearchResult>>();
let lastOpenverseRequestAt = 0;
let openverseCooldownUntil = 0;
let openverseCooldownWarned = false;

export function getOpenverseConcurrencyStats(): {
  active: number;
  queued: number;
  inFlightKeys: number;
} {
  return {
    active: openverseActiveCount,
    queued: openverseWaitQueue.length,
    inFlightKeys: openverseInFlightRequests.size,
  };
}

export function isOpenverseCooldownActive(now = Date.now()): boolean {
  return now < openverseCooldownUntil;
}

export function getOpenverseCooldownRemainingSec(now = Date.now()): number {
  return Math.max(0, Math.ceil((openverseCooldownUntil - now) / 1000));
}

export function resetOpenverseCooldownForTesting(): void {
  openverseCooldownUntil = 0;
  openverseCooldownWarned = false;
}

/**
 * Parse un en-tête HTTP `Retry-After` (RFC 9110 §10.2.3) : délai en secondes
 * ou date HTTP. Retourne le délai en millisecondes, plafonné à
 * OPENVERSE_MAX_RETRY_AFTER_MS, ou `null` si l'en-tête est absent, invalide
 * ou désigne un instant passé (l'appelant retombe alors sur le cooldown
 * fixe OPENVERSE_COOLDOWN_MS).
 */
export function parseOpenverseRetryAfterMs(
  raw: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  const asSeconds = Number(value);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(Math.floor(asSeconds * 1000), OPENVERSE_MAX_RETRY_AFTER_MS);
  }
  const asDateMs = Date.parse(value);
  if (Number.isFinite(asDateMs)) {
    const delayMs = asDateMs - nowMs;
    if (delayMs <= 0) return null;
    return Math.min(delayMs, OPENVERSE_MAX_RETRY_AFTER_MS);
  }
  return null;
}

function activateOpenverseCooldown(reason: string, waitMs: number = OPENVERSE_COOLDOWN_MS): void {
  const now = Date.now();
  const alreadyActive = now < openverseCooldownUntil;
  const effectiveWaitMs = Math.min(
    Math.max(0, Math.floor(waitMs)),
    OPENVERSE_MAX_RETRY_AFTER_MS
  );
  // Ne jamais raccourcir un refroidissement déjà actif : une 5xx ne doit
  // pas lever un ban 429 de 23 h.
  openverseCooldownUntil = Math.max(openverseCooldownUntil, now + effectiveWaitMs);
  if (!alreadyActive || !openverseCooldownWarned) {
    openverseCooldownWarned = true;
    console.warn(`[Openverse] Fast-fail (${reason}) — mode dégradé activé pour ${Math.ceil(effectiveWaitMs / 1000)} s.`);
  }
}

function sanitizeMediaError(raw: string, secrets: Array<string | undefined>): string {
  let clean = raw;
  for (const secret of secrets) {
    if (!secret) continue;
    clean = clean.split(secret).join('[REDACTED]');
    clean = clean.split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return clean
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key[:\s=]+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/(api-key[:\s=]+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|wskey|access_key|client_id|token)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function resolveMediaProviderKeys() {
  loadEnvFiles();
  return {
    pixabay: process.env.PIXABAY_API_KEY?.trim() || undefined,
    unsplash: process.env.UNSPLASH_ACCESS_KEY?.trim() || undefined,
    europeana: process.env.EUROPEANA_API_KEY?.trim() || undefined,
    pexels: process.env.PEXELS_API_KEY?.trim() || undefined,
  };
}

export const DEFAULT_AZURE_MAI_MODEL = 'MAI-Image-2.6-Flash';

export function resolveAiProviderKeys() {
  loadEnvFiles();
  return {
    cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined,
    cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN?.trim() || undefined,
    pollinationsApiKey: process.env.POLLINATIONS_API_KEY?.trim() || undefined,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    azureMaiEndpoint: process.env.AZURE_MAI_ENDPOINT?.trim() || undefined,
    azureMaiApiKey: process.env.AZURE_MAI_API_KEY?.trim() || undefined,
    azureMaiModel: process.env.AZURE_MAI_MODEL?.trim() || DEFAULT_AZURE_MAI_MODEL,
  };
}

export function getMediaProvidersStatus(): MediaProviderStatus {
  const keys = resolveMediaProviderKeys();
  return {
    openverse: true,
    wikimedia: true,
    nasa: true,
    internet_archive: true,
    eu_av_portal: true,
    pixabay: Boolean(keys.pixabay),
    unsplash: Boolean(keys.unsplash),
    europeana: Boolean(keys.europeana),
    ...(keys.pexels ? { pexels: true } : {}),
  };
}

export function resetMediaProviderCachesForTesting(): void {
  providerSearchCache.clear();
  openverseInFlightRequests.clear();
  lastOpenverseRequestAt = 0;
  resetOpenverseCooldownForTesting();
}

function getCachedProviderResults(cacheKey: string): NormalizedMediaItem[] | null {
  const entry = providerSearchCache.get(cacheKey);
  if (!entry) return null;
  const effectiveTtl = entry.ttlMs ?? PROVIDER_CACHE_TTL_MS;
  if (Date.now() - entry.timestamp > effectiveTtl) {
    providerSearchCache.delete(cacheKey);
    return null;
  }
  return entry.items;
}

function setCachedProviderResults(
  cacheKey: string,
  items: NormalizedMediaItem[],
  ttlMs: number = PROVIDER_CACHE_TTL_MS
): void {
  // Plafond FIFO — même motif que setCachedNegativeScrape() dans
  // scrapingHandler.ts : la Map est sinon non bornée.
  if (!providerSearchCache.has(cacheKey) && providerSearchCache.size >= MAX_PROVIDER_CACHE_ENTRIES) {
    const oldestKey = providerSearchCache.keys().next().value;
    if (oldestKey !== undefined) providerSearchCache.delete(oldestKey);
  }
  providerSearchCache.set(cacheKey, { items, timestamp: Date.now(), ttlMs });
}

export interface OpenverseServerOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
}

function isOpenverseTimeoutOrAbortError(err: unknown): boolean {
  if (err instanceof SafeFetchError) {
    return err.code === 'TIMEOUT' || err.statusCode === 504;
  }
  if (err instanceof Error) {
    return (
      err.name === 'TimeoutError' ||
      err.name === 'AbortError' ||
      /timeout|timed out|aborted/i.test(err.message)
    );
  }
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    return name === 'TimeoutError' || name === 'AbortError';
  }
  return false;
}

async function acquireOpenverseSlot(): Promise<void> {
  if (openverseActiveCount >= OPENVERSE_MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      openverseWaitQueue.push(resolve);
    });
  }
  openverseActiveCount += 1;
}

function releaseOpenverseSlot(): void {
  openverseActiveCount = Math.max(0, openverseActiveCount - 1);
  const next = openverseWaitQueue.shift();
  if (next) next();
}

async function waitForOpenversePacing(): Promise<boolean> {
  let allowed = true;
  const step = openversePacingChain.then(async () => {
    if (isOpenverseCooldownActive()) {
      allowed = false;
      return;
    }
    if (lastOpenverseRequestAt > 0) {
      const delay = Math.max(0, OPENVERSE_MIN_INTERVAL_MS - (Date.now() - lastOpenverseRequestAt));
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (isOpenverseCooldownActive()) {
        allowed = false;
        return;
      }
    }
    lastOpenverseRequestAt = Date.now();
  });
  openversePacingChain = step.then(() => undefined, () => undefined);
  await step;
  return allowed;
}

async function fetchOpenverseQueued(
  url: string,
  options: OpenverseServerOptions = {}
): Promise<{ degraded: true; reason: string } | { degraded: false; response: SafeFetchResponse }> {
  if (isOpenverseCooldownActive()) {
    return { degraded: true, reason: 'cooldown actif' };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : OPENVERSE_TIMEOUT_MS;

  await acquireOpenverseSlot();
  try {
    if (isOpenverseCooldownActive()) {
      return { degraded: true, reason: 'cooldown actif' };
    }
    const pacedOk = await waitForOpenversePacing();
    if (!pacedOk || isOpenverseCooldownActive()) {
      return { degraded: true, reason: 'cooldown actif' };
    }

    try {
      const response = await fetchWithValidatedRedirects(url, {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 5,
        allowedPorts: [443],
        allowedHosts: ['api.openverse.org'],
        headers: {
          'User-Agent': 'AINewsStudio/1.0 (contact@example.com)',
          Accept: 'application/json',
        },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });

      if (response.status === 429 || response.status >= 500) {
        const reason = `HTTP ${response.status}`;
        // 429 : honorer Retry-After (secondes ou date HTTP) au lieu du
        // cooldown fixe de 60 s. Sans en-tête (ou en-tête invalide), on
        // retombe sur OPENVERSE_COOLDOWN_MS. Jamais de sleep synchrone :
        // les appels suivants fast-fail sur openverseCooldownUntil.
        const retryAfterMs =
          response.status === 429
            ? parseOpenverseRetryAfterMs(response.headers.get('retry-after'))
            : null;
        activateOpenverseCooldown(reason, retryAfterMs ?? OPENVERSE_COOLDOWN_MS);
        return { degraded: true, reason };
      }

      return { degraded: false, response };
    } catch (err) {
      if (isOpenverseTimeoutOrAbortError(err)) {
        const reason =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
            ? err.name
            : 'TimeoutError';
        activateOpenverseCooldown(reason);
        return { degraded: true, reason };
      }
      throw err;
    }
  } finally {
    releaseOpenverseSlot();
  }
}

export function cleanWikimediaHtml(htmlStr: string): string {
  if (!htmlStr) return '';
  return htmlStr
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/&lt;\/?[a-z][^&]*?&gt;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const cleanHtml = cleanWikimediaHtml;

export function classifyEuropeanaRights(rawRights?: string | null): {
  license: string;
  licenseUrl: string;
  editorialUseAllowed: boolean;
} {
  const uri = (rawRights || '').trim();
  const lower = uri.toLowerCase();

  if (!uri) {
    return {
      license: 'Non spécifiée',
      licenseUrl: 'https://www.europeana.eu/en/rights',
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('publicdomain/zero')) {
    return {
      license: 'CC0 1.0',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('publicdomain/mark')) {
    return {
      license: 'Public Domain Mark 1.0',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/licenses/by-sa/')) {
    return {
      license: 'CC-BY-SA',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/licenses/by-nc')) {
    return {
      license: lower.includes('by-nc-nd')
        ? 'CC-BY-NC-ND'
        : lower.includes('by-nc-sa')
          ? 'CC-BY-NC-SA'
          : 'CC-BY-NC',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/licenses/by-nd')) {
    return {
      license: 'CC-BY-ND',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/licenses/by/')) {
    return {
      license: 'CC-BY',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/vocab/inc/') || lower.includes('in-copyright')) {
    return {
      license: 'In Copyright',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/cne/')) {
    return {
      license: 'Copyright Not Evaluated',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/noc-oklr/')) {
    return {
      license: 'No Copyright - Non-Commercial',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/noc-nc/')) {
    return {
      license: 'No Copyright - Non-Commercial',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('creativecommons.org') || lower.includes('publicdomain')) {
    return {
      license: 'Creative Commons',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }

  return {
    license: 'Rights Reserved / Restricted',
    licenseUrl: uri,
    editorialUseAllowed: false,
  };
}

export function isCommercialSafeWikimediaLicense(
  license: string,
  options: { commercialSafe?: boolean } = {}
): boolean {
  const commercialSafe = options.commercialSafe !== false;
  const normalized = cleanWikimediaHtml(license || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!normalized) return false;
  if (
    /\b(unknown|inconnue?|copyright|copyrighted|fair\s*use|rights\s*reserved|all\s*rights\s*reserved|non-?commercial|no-?derivatives?|sans\s*modification)\b/i.test(
      normalized
    )
  ) {
    return false;
  }
  if (
    commercialSafe &&
    (/(?:^|[\s-])(?:nc|nd)(?:$|[\s-])|(?:by-nc|by-nd|nc-nd|nc-sa)/i.test(normalized))
  ) {
    return false;
  }
  return /^(cc[\s-]?(?:0|zero|by(?:\s|$|-sa|[\s\d.])|sa)|creative\s+commons(?:\s+(?:cc0|zero|by|attribution))?|public\s*domain|domaine\s*public|pd(?:-|\b)|pdm|gfdl|fal|mit|bsd|apache|etalab|licence\s*ouverte)/i.test(
    normalized
  );
}

export function isWikimediaEditorialAllowed(license: string): boolean {
  return isCommercialSafeWikimediaLicense(license, { commercialSafe: true });
}

export interface ParsedWikimediaExtMetadata {
  artist: string;
  license: string;
  licenseUrl: string;
  description: string;
  capturedAt?: string;
  publishedAt?: string;
  tags: string[];
  locationHint?: string;
}

export function parseWikimediaExtMetadata(
  extmetadata: Record<string, { value?: string }> | undefined,
  fallbackTitle = ''
): ParsedWikimediaExtMetadata {
  const meta = extmetadata || {};
  const rawArtist = meta.Artist?.value || meta.Credit?.value || '';
  const artist = cleanHtml(rawArtist) || 'Contributeur Wikimedia Commons';
  const license =
    cleanHtml(
      meta.LicenseShortName?.value ||
        meta.License?.value ||
        meta.UsageTerms?.value ||
        ''
    ) || 'Unknown';
  const rawLicenseUrl = (meta.LicenseUrl?.value || '').trim();
  const licenseUrl = /^https?:\/\//i.test(rawLicenseUrl)
    ? rawLicenseUrl
    : 'https://creativecommons.org/licenses/';
  const description = cleanHtml(
    meta.ImageDescription?.value ||
      meta.ObjectName?.value ||
      fallbackTitle.replace(/^File:/i, '') ||
      ''
  );
  const capturedAt = cleanHtml(meta.DateTimeOriginal?.value || '') || undefined;
  const publishedAt = cleanHtml(meta.DateTime?.value || '') || undefined;
  const tags = cleanHtml(meta.Categories?.value || '')
    .split('|')
    .map((c) => c.trim())
    .filter(Boolean);
  const locationParts = [
    cleanHtml(meta.Location?.value || ''),
    cleanHtml(meta.City?.value || ''),
    cleanHtml(meta.Country?.value || ''),
  ].filter(Boolean);
  const locationHint =
    locationParts.length > 0 ? Array.from(new Set(locationParts)).join(', ') : undefined;

  return {
    artist,
    license,
    licenseUrl,
    description,
    capturedAt,
    publishedAt,
    tags,
    locationHint,
  };
}

export async function searchOpenverseServer(
  query: string,
  limit = 5,
  options: OpenverseServerOptions = {}
): Promise<OpenverseSearchResult> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const normalizedQuery = query.trim().replace(/\s+/g, ' ').toLowerCase();
  const cacheKey = `openverse::${safeLimit}::${normalizedQuery}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached, results: cached };
  }

  if (isOpenverseCooldownActive()) {
    return {
      ok: false,
      degraded: true,
      items: [],
      results: [],
      status: 200,
      error: 'Openverse temporairement en refroidissement (mode dégradé).',
    };
  }

  // Deduplicate identical concurrent Openverse requests
  const inFlight = openverseInFlightRequests.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license=cc0,pdm,by&license_type=commercial,modification&page_size=${safeLimit}&filter_dead=true`;
  const runRequest = (async (): Promise<OpenverseSearchResult> => {
  let queuedResult: Awaited<ReturnType<typeof fetchOpenverseQueued>>;
  try {
    queuedResult = await fetchOpenverseQueued(endpoint, options);
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return {
        ok: false,
        degraded: false,
        items: [],
        results: [],
        status: err.statusCode,
        error: err.message,
      };
    }
    const reason = err instanceof Error ? err.name || 'NetworkError' : 'NetworkError';
    activateOpenverseCooldown(reason);
    return {
      ok: false,
      degraded: true,
      items: [],
      results: [],
      status: 200,
      error: `Openverse indisponible (${reason}).`,
    };
  }

  if (queuedResult.degraded) {
    return {
      ok: false,
      degraded: true,
      items: [],
      results: [],
      status: 200,
      error: `Openverse indisponible (${queuedResult.reason}).`,
    };
  }

  const openverseRes = queuedResult.response;
  if (!openverseRes.ok) {
    return {
      ok: false,
      items: [],
      results: [],
      status: openverseRes.status === 429 ? 429 : 502,
      error: `Erreur API Openverse : HTTP ${openverseRes.status}`,
    };
  }

  const retrievedAt = new Date().toISOString();
  const data = (await openverseRes.json()) as {
    results?: Array<{
      id?: string;
      url?: string;
      foreign_landing_url?: string;
      thumbnail?: string;
      creator?: string;
      creator_url?: string;
      license?: string;
      license_url?: string;
      title?: string;
      width?: number;
      height?: number;
      source?: string;
      category?: string;
      tags?: Array<{ name?: string } | string>;
    }>;
  };

  const items: NormalizedMediaItem[] = (data.results || [])
    .filter((item) => typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
    .map((item): NormalizedMediaItem => {
      const author = item.creator?.trim() || 'Créateur non indiqué';
      const rawLicense = item.license?.trim();
      const hasExplicitLicense = Boolean(rawLicense);
      const license = hasExplicitLicense ? rawLicense!.toUpperCase() : 'Unknown';
      const licenseUrl = hasExplicitLicense
        ? item.license_url?.trim() || 'https://creativecommons.org/licenses/'
        : '';
      const hasRestrictedCommercial =
        hasExplicitLicense &&
        /\b(?:nc|non-?commercial|in copyright|all rights reserved|tous droits reserves|restricted)\b|(?:^|[\s-])(?:by-nc|cc-by-nc|by-nc-sa|by-nc-nd)\b/i.test(
          license
        );
      const editorialUseAllowed = hasExplicitLicense && !hasRestrictedCommercial;
      const mediaId = String(item.id || item.url!);
      const sourceUrl =
        (typeof item.foreign_landing_url === 'string' && /^https?:\/\//i.test(item.foreign_landing_url)
          ? item.foreign_landing_url
          : item.creator_url) || item.url!;
      const rawTags = Array.isArray(item.tags)
        ? item.tags
            .map((t) => (typeof t === 'string' ? t.trim() : typeof t?.name === 'string' ? t.name.trim() : ''))
            .filter(Boolean)
        : [];
      const inferredCategory =
        item.category === 'illustration'
          ? 'explanatory_illustration'
          : item.source === 'wikimedia' || item.source === 'europeana'
            ? 'documentary_archival'
            : undefined;

      return {
        provider: 'openverse',
        mediaId,
        id: mediaId,
        type: 'image',
        mediaType: 'image',
        url: item.url!,
        thumbnail: item.thumbnail || item.url!,
        author,
        authorUrl: item.creator_url,
        license,
        licenseUrl,
        attribution: hasExplicitLicense
          ? `Photo : ${author} / ${license} / Openverse`
          : `Photo : ${author} / Licence non renseignée / Openverse`,
        sourceUrl,
        editorialUseAllowed,
        width: item.width,
        height: item.height,
        title: item.title,
        source: 'Openverse',
        retrievedAt,
        ...(rawTags.length > 0 ? { tags: Array.from(new Set(rawTags)) } : {}),
        ...(inferredCategory ? { mediaCategory: inferredCategory } : {}),
      };
    })
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));

  setCachedProviderResults(
    cacheKey,
    items,
    items.length > 0 ? PROVIDER_CACHE_TTL_MS : OPENVERSE_NEGATIVE_CACHE_TTL_MS
  );
  return { ok: true, items, results: items };
  })();

  openverseInFlightRequests.set(cacheKey, runRequest);
  try {
    return await runRequest;
  } finally {
    if (openverseInFlightRequests.get(cacheKey) === runRequest) {
      openverseInFlightRequests.delete(cacheKey);
    }
  }
}

export function mapWikimediaPageToMediaItem(
  page: any,
  retrievedAt: string,
  options: { commercialSafeOnly?: boolean; mediaRole?: NormalizedMediaItem['mediaRole'] } = {}
): NormalizedMediaItem | null {
  const info = page?.imageinfo?.[0];
  if (!info || !info.url) return null;

  const cleanUrl = String(info.url).split('?')[0].toLowerCase();
  // SVG is rejected by /api/media/proxy (415): never surface it as a result,
  // whether it arrives via the file extension, the MIME type, or the title.
  if (
    isSvgMediaUrl(info.url) ||
    isSvgMimeType(typeof info.mime === 'string' ? info.mime : undefined) ||
    (typeof page.title === 'string' && page.title.toLowerCase().endsWith('.svg'))
  ) {
    return null;
  }
  const isSupported =
    cleanUrl.endsWith('.jpg') ||
    cleanUrl.endsWith('.jpeg') ||
    cleanUrl.endsWith('.png') ||
    cleanUrl.endsWith('.webp') ||
    cleanUrl.endsWith('.mp4') ||
    cleanUrl.endsWith('.webm');
  if (!isSupported) return null;

  const parsed = parseWikimediaExtMetadata(info.extmetadata, page.title || '');
  const commercialSafe = isCommercialSafeWikimediaLicense(parsed.license, { commercialSafe: true });
  if (options.commercialSafeOnly !== false && !commercialSafe) {
    return null;
  }

  const cleanTitle = cleanHtml(String(page.title || 'Média Wikimedia').replace(/^File:/i, ''));
  const isVideo = cleanUrl.endsWith('.mp4') || cleanUrl.endsWith('.webm');
  const mediaId = String(page.pageid || info.url);
  const sourceUrl =
    (typeof info.descriptionurl === 'string' && /^https?:\/\//i.test(info.descriptionurl)
      ? info.descriptionurl
      : info.url) || info.url;
  const width = typeof info.width === 'number' ? info.width : undefined;
  const height = typeof info.height === 'number' ? info.height : undefined;
  const isPortraitRatio = Boolean(width && height && height > width * 1.05);
  const resolvedRole: NormalizedMediaItem['mediaRole'] | undefined =
    options.mediaRole || (isPortraitRatio ? 'leader-portrait' : undefined);

  return {
    provider: 'wikimedia',
    mediaId,
    id: mediaId,
    title: cleanTitle,
    type: isVideo ? 'video' : 'image',
    mediaType: isVideo ? 'video' : 'image',
    url: info.url,
    thumbnail: info.thumburl || info.url,
    author: parsed.artist,
    license: parsed.license,
    licenseUrl: parsed.licenseUrl,
    attribution: `Wikimedia Commons • ${parsed.artist} • ${parsed.license}`,
    sourceUrl,
    editorialUseAllowed: commercialSafe,
    description: parsed.description,
    width,
    height,
    source: 'Wikimedia Commons',
    retrievedAt,
    mediaCategory: 'documentary_archival',
    ...(resolvedRole ? { mediaRole: resolvedRole } : {}),
    ...(parsed.capturedAt ? { capturedAt: parsed.capturedAt } : {}),
    ...(parsed.publishedAt ? { publishedAt: parsed.publishedAt } : {}),
    ...(parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
    ...(parsed.locationHint ? { locationHint: parsed.locationHint } : {}),
  };
}

export async function searchWikimediaServer(
  query: string,
  limit = 10,
  options: OpenverseServerOptions & { commercialSafeOnly?: boolean } = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const commercialSafeOnly = options.commercialSafeOnly !== false;
  const cacheKey = `wikimedia::${commercialSafeOnly ? 'cs' : 'all'}::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1000&gsrlimit=${safeLimit}&format=json`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  let wikiRes: SafeFetchResponse;
  try {
    wikiRes = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return {
        ok: false,
        items: [],
        status: err.statusCode,
        error: err.message,
      };
    }
    return {
      ok: false,
      items: [],
      status: 502,
      error: `Erreur réseau Wikimedia : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!wikiRes.ok) {
    return {
      ok: false,
      items: [],
      status: wikiRes.status >= 400 && wikiRes.status < 600 ? wikiRes.status : 502,
      error: `Erreur API Wikimedia : HTTP ${wikiRes.status}`,
    };
  }

  const retrievedAt = new Date().toISOString();
  const data = (await wikiRes.json()) as { query?: { pages?: Record<string, any> } };
  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];

  const items: NormalizedMediaItem[] = pages
    .map((page: any) => mapWikimediaPageToMediaItem(page, retrievedAt, { commercialSafeOnly }))
    .filter((item): item is NormalizedMediaItem => Boolean(item))
    .filter((item) => !isSvgMediaUrl(item.url) && !isSvgMediaUrl(item.thumbnail || ''));

  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

function pickWikimediaVideoDerivative(
  info: any
): { url: string; width?: number; height?: number } | null {
  const derivatives = Array.isArray(info?.derivatives) ? info.derivatives : [];
  const candidates: Array<{
    url: string;
    ext: string;
    width?: number;
    height?: number;
  }> = [];

  for (const d of derivatives) {
    const src = typeof d?.src === 'string' ? d.src.trim() : '';
    if (!src || !/^https?:\/\//i.test(src)) continue;
    const clean = src.split('?')[0].toLowerCase();
    const mime = typeof d?.type === 'string' ? d.type.toLowerCase() : '';
    const isMp4 = clean.endsWith('.mp4') || mime.includes('video/mp4');
    const isWebm = clean.endsWith('.webm') || mime.includes('video/webm');
    if (!isMp4 && !isWebm) continue;
    candidates.push({
      url: src,
      ext: isMp4 ? 'mp4' : 'webm',
      width: typeof d?.width === 'number' ? d.width : undefined,
      height: typeof d?.height === 'number' ? d.height : undefined,
    });
  }

  const rawUrl = typeof info?.url === 'string' ? info.url.trim() : '';
  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    const clean = rawUrl.split('?')[0].toLowerCase();
    if (clean.endsWith('.mp4') || clean.endsWith('.webm')) {
      candidates.push({
        url: rawUrl,
        ext: clean.endsWith('.mp4') ? 'mp4' : 'webm',
        width: typeof info?.width === 'number' ? info.width : undefined,
        height: typeof info?.height === 'number' ? info.height : undefined,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const aUnder = (a.width ?? 720) <= 1280 ? 1 : 0;
    const bUnder = (b.width ?? 720) <= 1280 ? 1 : 0;
    if (aUnder !== bUnder) return bUnder - aUnder;
    if (a.ext !== b.ext) return a.ext === 'mp4' ? -1 : 1;
    const aW = a.width ?? 0;
    const bW = b.width ?? 0;
    if (aUnder === 1) return bW - aW;
    return aW - bW;
  });

  const best = candidates[0];
  return { url: best.url, width: best.width, height: best.height };
}

export function parseWikimediaVideosPayload(
  payload: { query?: { pages?: Record<string, any> } } | null | undefined,
  retrievedAt: string,
  options: { commercialSafeOnly?: boolean } = {}
): NormalizedMediaItem[] {
  const pages = payload?.query?.pages ? Object.values(payload.query.pages) : [];
  const items: NormalizedMediaItem[] = [];

  for (const page of pages) {
    const info = page?.videoinfo?.[0] || page?.imageinfo?.[0];
    if (!info) continue;

    const chosen = pickWikimediaVideoDerivative(info);
    if (!chosen) continue;

    const parsed = parseWikimediaExtMetadata(info.extmetadata, page.title || '');
    const commercialSafe = isCommercialSafeWikimediaLicense(parsed.license, {
      commercialSafe: true,
    });
    if (options.commercialSafeOnly !== false && !commercialSafe) {
      continue;
    }

    const cleanTitle = cleanHtml(String(page.title || 'Vidéo Wikimedia').replace(/^File:/i, ''));
    const mediaId = String(page.pageid || chosen.url);
    const posterUrl =
      typeof info.thumburl === 'string' && /^https?:\/\//i.test(info.thumburl)
        ? info.thumburl
        : undefined;
    const sourceUrl =
      (typeof info.descriptionurl === 'string' && /^https?:\/\//i.test(info.descriptionurl)
        ? info.descriptionurl
        : chosen.url) || chosen.url;
    const durationSec =
      typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0
        ? Math.round(info.duration * 10) / 10
        : undefined;

    items.push({
      provider: 'wikimedia',
      mediaId: `wikimedia-vid-${mediaId}`,
      id: `wikimedia-vid-${mediaId}`,
      title: cleanTitle,
      type: 'video',
      mediaType: 'video',
      url: chosen.url,
      thumbnail: posterUrl || chosen.url,
      ...(posterUrl ? { posterUrl } : {}),
      ...(durationSec !== undefined ? { duration: durationSec, durationSec } : {}),
      author: parsed.artist,
      license: parsed.license,
      licenseUrl: parsed.licenseUrl,
      attribution: `Wikimedia Commons • ${parsed.artist} • ${parsed.license}`,
      sourceUrl,
      editorialUseAllowed: commercialSafe,
      description: parsed.description,
      width: chosen.width ?? (typeof info.width === 'number' ? info.width : undefined),
      height: chosen.height ?? (typeof info.height === 'number' ? info.height : undefined),
      source: 'Wikimedia Commons',
      retrievedAt,
      mediaCategory: 'documentary_archival',
      ...(parsed.capturedAt ? { capturedAt: parsed.capturedAt } : {}),
      ...(parsed.publishedAt ? { publishedAt: parsed.publishedAt } : {}),
      ...(parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
      ...(parsed.locationHint ? { locationHint: parsed.locationHint } : {}),
    });
  }

  return items;
}

export async function searchWikimediaVideosServer(
  query: string,
  limit = 8,
  options: OpenverseServerOptions & { commercialSafeOnly?: boolean } = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const safeLimit = Math.min(20, Math.max(1, limit));
  const commercialSafeOnly = options.commercialSafeOnly !== false;
  const cacheKey = `wikimedia-videos::${commercialSafeOnly ? 'cs' : 'all'}::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(`filetype:video ${cleanQuery}`)}&prop=videoinfo|imageinfo&viprop=url|size|extmetadata|derivatives&iiprop=url|size|extmetadata&iiurlwidth=1000&gsrlimit=${safeLimit}&format=json`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  let wikiRes: SafeFetchResponse;
  try {
    wikiRes = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return { ok: false, items: [], status: err.statusCode, error: err.message };
    }
    return {
      ok: false,
      items: [],
      status: 502,
      error: `Erreur réseau Wikimedia Vidéo : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!wikiRes.ok) {
    return {
      ok: false,
      items: [],
      status: wikiRes.status >= 400 && wikiRes.status < 600 ? wikiRes.status : 502,
      error: `Erreur API Wikimedia Vidéo : HTTP ${wikiRes.status}`,
    };
  }

  const retrievedAt = new Date().toISOString();
  const data = (await wikiRes.json()) as { query?: { pages?: Record<string, any> } };
  const items = parseWikimediaVideosPayload(data, retrievedAt, { commercialSafeOnly }).filter(
    (item) => !isSvgMediaUrl(item.url) && !isSvgMediaUrl(item.thumbnail || '')
  );

  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

export interface WikipediaEntityMediaOptions extends OpenverseServerOptions {
  lang?: 'fr' | 'en' | 'auto';
  entityKind?: 'who' | 'where' | 'auto';
  commercialSafeOnly?: boolean;
}

export async function searchWikipediaEntityMediaServer(
  entityName: string,
  options: WikipediaEntityMediaOptions = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const cleanEntity = entityName.replace(/\s+/g, ' ').trim();
  if (!cleanEntity) {
    return { ok: false, items: [], status: 400, error: "Nom d'entité manquant." };
  }

  const langMode = options.lang || 'auto';
  const commercialSafeOnly = options.commercialSafeOnly !== false;
  const entityKind = options.entityKind || 'auto';
  const cacheKey = `wiki-entity::${langMode}::${entityKind}::${commercialSafeOnly ? 'cs' : 'all'}::${cleanEntity.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 9_000;
  const langs: Array<'fr' | 'en'> =
    langMode === 'fr' ? ['fr'] : langMode === 'en' ? ['en'] : ['fr', 'en'];

  const retrievedAt = new Date().toISOString();
  const collected: NormalizedMediaItem[] = [];

  for (const wikiLang of langs) {
    const wpUrl = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(cleanEntity)}&redirects=1&prop=pageimages|pageprops&piprop=original|thumbnail&pithumbsize=1000&format=json`;
    let wpRes: SafeFetchResponse;
    try {
      wpRes = await fetchWithValidatedRedirects(wpUrl, {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 5,
        allowedPorts: [443],
        allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
        headers: {
          'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
          Accept: 'application/json',
        },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });
    } catch (err) {
      if (err instanceof SafeFetchError) {
        return { ok: false, items: [], status: err.statusCode, error: err.message };
      }
      continue;
    }

    if (!wpRes.ok) continue;
    const wpData = (await wpRes.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            pageid?: number;
            title?: string;
            missing?: unknown;
            pageimage?: string;
            original?: { source?: string; width?: number; height?: number };
            thumbnail?: { source?: string; width?: number; height?: number };
          }
        >;
      };
    };

    const wpPages = wpData?.query?.pages ? Object.values(wpData.query.pages) : [];
    const matchedPage = wpPages.find((p) => p && p.missing === undefined && (p.pageimage || p.original?.source));
    if (!matchedPage) continue;

    const rawFile = (matchedPage.pageimage || '').trim();
    if (rawFile) {
      const fileTitle = rawFile.startsWith('File:') ? rawFile : `File:${rawFile}`;
      const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(fileTitle)}&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1000&format=json`;
      try {
        const commonsRes = await fetchWithValidatedRedirects(commonsUrl, {
          timeoutMs: effectiveTimeoutMs,
          perHopTimeoutMs: effectiveTimeoutMs,
          maxBytes: 2 * 1024 * 1024,
          maxRedirects: 5,
          allowedPorts: [443],
          allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
          headers: {
            'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
            Accept: 'application/json',
          },
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
        });
        if (commonsRes.ok) {
          const commonsJson = (await commonsRes.json()) as { query?: { pages?: Record<string, any> } };
          const commonsPages = commonsJson?.query?.pages ? Object.values(commonsJson.query.pages) : [];
          for (const cp of commonsPages) {
            const mapped = mapWikimediaPageToMediaItem(cp, retrievedAt, {
              commercialSafeOnly,
              mediaRole: entityKind === 'who' ? 'leader-portrait' : undefined,
            });
            if (mapped) {
              collected.push({
                ...mapped,
                title: matchedPage.title || mapped.title || cleanEntity,
                description: mapped.description || `${matchedPage.title || cleanEntity} (${wikiLang}.wikipedia.org)`,
                tags: Array.from(new Set([...(mapped.tags || []), cleanEntity])),
              });
            }
          }
        }
      } catch (err) {
        if (err instanceof SafeFetchError) {
          return { ok: false, items: [], status: err.statusCode, error: err.message };
        }
      }
    }

    if (collected.length > 0) break;
  }

  setCachedProviderResults(cacheKey, collected);
  return { ok: true, items: collected };
}

export async function searchNasaImagesServer(
  query: string,
  limit = 8,
  options: OpenverseServerOptions = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const cacheKey = `nasa::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://images-api.nasa.gov/search?q=${encodeURIComponent(cleanQuery)}&media_type=image&page_size=${safeLimit}`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  let nasaRes: SafeFetchResponse;
  try {
    nasaRes = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return { ok: false, items: [], status: err.statusCode, error: err.message };
    }
    return {
      ok: false,
      items: [],
      status: 502,
      error: `Erreur réseau NASA : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!nasaRes.ok) {
    return {
      ok: false,
      items: [],
      status: nasaRes.status >= 400 && nasaRes.status < 600 ? nasaRes.status : 502,
      error: `Erreur API NASA : HTTP ${nasaRes.status}`,
    };
  }

  const retrievedAt = new Date().toISOString();
  const payload = (await nasaRes.json()) as {
    collection?: {
      items?: Array<{
        href?: string;
        data?: Array<{
          nasa_id?: string;
          title?: string;
          description?: string;
          center?: string;
          photographer?: string;
          date_created?: string;
          keywords?: string[];
          location?: string;
          media_type?: string;
        }>;
        links?: Array<{
          href?: string;
          rel?: string;
          render?: string;
          width?: number;
          height?: number;
        }>;
      }>;
    };
  };

  const items: NormalizedMediaItem[] = (payload.collection?.items || [])
    .map((entry): NormalizedMediaItem | null => {
      const meta = entry.data?.[0];
      const previewLink =
        entry.links?.find((l) => l.rel === 'preview' && typeof l.href === 'string') ||
        entry.links?.find((l) => l.render === 'image' && typeof l.href === 'string');
      const rawPreviewHref = previewLink?.href?.trim() || '';
      const rawImgUrl = rawPreviewHref.replace(/^http:\/\/images-assets\.nasa\.gov\//i, 'https://images-assets.nasa.gov/');
      if (!rawImgUrl || !/^https?:\/\//i.test(rawImgUrl)) return null;

      const nasaId = (meta?.nasa_id || rawImgUrl).trim();
      const title = cleanHtml(meta?.title || 'Archive NASA');
      const description = cleanHtml(meta?.description || title);
      const author = cleanHtml(meta?.photographer || meta?.center || 'NASA') || 'NASA';
      const tags = Array.isArray(meta?.keywords)
        ? meta.keywords.map((k) => cleanHtml(String(k))).filter(Boolean)
        : [];
      const width = typeof previewLink?.width === 'number' ? previewLink.width : 1280;
      const height = typeof previewLink?.height === 'number' ? previewLink.height : 853;

      return {
        provider: 'nasa',
        mediaId: `nasa-${nasaId}`,
        id: `nasa-${nasaId}`,
        title,
        description,
        type: 'image',
        mediaType: 'image',
        url: rawImgUrl,
        thumbnail: rawImgUrl,
        author,
        license: 'Public Domain',
        licenseUrl: 'https://www.nasa.gov/multimedia/guidelines/index.html',
        attribution: 'NASA • Public Domain',
        sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}`,
        editorialUseAllowed: true,
        width,
        height,
        source: 'NASA',
        retrievedAt,
        mediaCategory: 'documentary_archival',
        ...(meta?.date_created ? { capturedAt: meta.date_created, publishedAt: meta.date_created } : {}),
        ...(tags.length > 0 ? { tags: Array.from(new Set(tags)) } : {}),
        ...(meta?.location ? { locationHint: cleanHtml(meta.location) } : {}),
      };
    })
    .filter((item): item is NormalizedMediaItem => Boolean(item));

  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

function normalizeNasaAssetUrl(raw: string): string {
  return raw
    .trim()
    .replace(/^http:\/\/images-assets\.nasa\.gov\//i, 'https://images-assets.nasa.gov/');
}

function pickPreferredNasaVideoUrl(urls: string[]): string | undefined {
  const clean = urls
    .map(normalizeNasaAssetUrl)
    .filter((u) => /^https?:\/\//i.test(u) && /\.(?:mp4|webm)(?:\?|$)/i.test(u));
  if (clean.length === 0) return undefined;

  const rankUrl = (u: string): number => {
    const lower = u.toLowerCase();
    if (lower.includes('~medium.mp4')) return 0;
    if (lower.includes('~small.mp4')) return 1;
    if (lower.includes('~mobile.mp4')) return 2;
    if (lower.includes('~orig.mp4')) return 3;
    if (lower.endsWith('.mp4')) return 4;
    if (lower.includes('~medium.webm')) return 5;
    if (lower.endsWith('.webm')) return 6;
    return 10;
  };

  return clean.slice().sort((a, b) => rankUrl(a) - rankUrl(b))[0];
}

export function parseNasaVideosPayload(
  payload: {
    collection?: {
      items?: Array<{
        href?: string;
        data?: Array<{
          nasa_id?: string;
          title?: string;
          description?: string;
          center?: string;
          photographer?: string;
          date_created?: string;
          keywords?: string[];
          location?: string;
          media_type?: string;
        }>;
        links?: Array<{
          href?: string;
          rel?: string;
          render?: string;
          width?: number;
          height?: number;
        }>;
      }>;
    };
  } | null | undefined,
  retrievedAt: string,
  resolvedCollectionAssets: Record<string, string[]> = {}
): NormalizedMediaItem[] {
  const items: NormalizedMediaItem[] = [];

  for (const entry of payload?.collection?.items || []) {
    const meta = entry.data?.[0];
    const directVideoUrls = (entry.links || [])
      .map((l) => (typeof l.href === 'string' ? l.href : ''))
      .filter((u) => /\.(?:mp4|webm)(?:\?|$)/i.test(u));
    const collectionUrls = entry.href ? resolvedCollectionAssets[entry.href] || [] : [];
    const videoUrl = pickPreferredNasaVideoUrl([...directVideoUrls, ...collectionUrls]);
    if (!videoUrl) continue;

    const previewLink =
      entry.links?.find((l) => l.rel === 'preview' && typeof l.href === 'string') ||
      entry.links?.find((l) => l.render === 'image' && typeof l.href === 'string');
    const rawPreviewHref = previewLink?.href?.trim() || '';
    const posterUrl = rawPreviewHref ? normalizeNasaAssetUrl(rawPreviewHref) : undefined;
    const validPoster = posterUrl && /^https?:\/\//i.test(posterUrl) ? posterUrl : undefined;

    const nasaId = (meta?.nasa_id || videoUrl).trim();
    const title = cleanHtml(meta?.title || 'Vidéo NASA');
    const description = cleanHtml(meta?.description || title);
    const author = cleanHtml(meta?.photographer || meta?.center || 'NASA') || 'NASA';
    const tags = Array.isArray(meta?.keywords)
      ? meta.keywords.map((k) => cleanHtml(String(k))).filter(Boolean)
      : [];
    const width = typeof previewLink?.width === 'number' ? previewLink.width : 1280;
    const height = typeof previewLink?.height === 'number' ? previewLink.height : 720;

    items.push({
      provider: 'nasa',
      mediaId: `nasa-vid-${nasaId}`,
      id: `nasa-vid-${nasaId}`,
      title,
      description,
      type: 'video',
      mediaType: 'video',
      url: videoUrl,
      thumbnail: validPoster || videoUrl,
      ...(validPoster ? { posterUrl: validPoster } : {}),
      author,
      license: 'Public Domain',
      licenseUrl: 'https://www.nasa.gov/multimedia/guidelines/index.html',
      attribution: 'NASA • Public Domain',
      sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}`,
      editorialUseAllowed: true,
      width,
      height,
      source: 'NASA',
      retrievedAt,
      mediaCategory: 'documentary_archival',
      ...(meta?.date_created ? { capturedAt: meta.date_created, publishedAt: meta.date_created } : {}),
      ...(tags.length > 0 ? { tags: Array.from(new Set(tags)) } : {}),
      ...(meta?.location ? { locationHint: cleanHtml(meta.location) } : {}),
    });
  }

  return items;
}

export async function searchInternetArchiveVideosServer(
  query: string,
  limit = 6,
  options: OpenverseServerOptions = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(12, Math.max(1, limit));
  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const cacheKey = `internet-archive-videos::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const luceneQuery = `mediatype:movies AND format:"MPEG4" AND (${cleanQuery.replace(/[()[\]{}"\\]/g, ' ').trim()})`;
  const searchParams = new URLSearchParams();
  searchParams.set('q', luceneQuery);
  searchParams.append('fl[]', 'identifier');
  searchParams.append('fl[]', 'title');
  searchParams.append('fl[]', 'description');
  searchParams.append('fl[]', 'creator');
  searchParams.append('fl[]', 'date');
  searchParams.append('fl[]', 'licenseurl');
  searchParams.append('fl[]', 'subject');
  searchParams.set('rows', String(safeLimit));
  searchParams.set('page', '1');
  searchParams.set('output', 'json');
  const endpoint = `https://archive.org/advancedsearch.php?${searchParams.toString()}`;

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  let searchRes: SafeFetchResponse;
  try {
    searchRes = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
  } catch (err) {
    const safeMsg = err instanceof Error ? sanitizeMediaError(err.message, []) : 'Erreur réseau';
    return { ok: false, items: [], status: 502, error: `Internet Archive indisponible : ${safeMsg}` };
  }

  if (!searchRes.ok) {
    return { ok: false, items: [], status: searchRes.status, error: `Internet Archive HTTP ${searchRes.status}` };
  }

  let docs: Array<Record<string, any>> = [];
  try {
    const payload = searchRes.json<{ response?: { docs?: Array<Record<string, any>> } }>();
    docs = Array.isArray(payload?.response?.docs) ? payload.response!.docs! : [];
  } catch {
    return { ok: false, items: [], status: 502, error: 'Réponse JSON Internet Archive invalide.' };
  }

  const maxMetadataLookups = Math.min(docs.length, safeLimit, 5);
  const items: NormalizedMediaItem[] = [];

  await Promise.all(
    docs.slice(0, maxMetadataLookups).map(async (doc) => {
      const identifier = typeof doc.identifier === 'string' ? doc.identifier.trim() : '';
      if (!identifier || !/^[A-Za-z0-9._-]+$/.test(identifier)) return;

      const metaUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
      let metaRes: SafeFetchResponse;
      try {
        metaRes = await fetchWithValidatedRedirects(metaUrl, {
          timeoutMs: Math.min(effectiveTimeoutMs, 8_000),
          perHopTimeoutMs: Math.min(effectiveTimeoutMs, 8_000),
          maxBytes: 2 * 1024 * 1024,
          maxRedirects: 5,
          allowedPorts: [443],
          allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
          headers: {
            'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
            Accept: 'application/json',
          },
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
        });
      } catch {
        return;
      }
      if (!metaRes.ok) return;

      let meta: Record<string, any> | null = null;
      try {
        meta = metaRes.json<Record<string, any>>();
      } catch {
        return;
      }

      const files = Array.isArray(meta?.files) ? (meta.files as Array<Record<string, any>>) : [];
      const candidateFiles = files
        .filter((f) => {
          const name = typeof f?.name === 'string' ? f.name.toLowerCase() : '';
          const sizeBytes = Number(f?.size || 0);
          return name.endsWith('.mp4') && (sizeBytes === 0 || sizeBytes <= 80 * 1024 * 1024);
        })
        .sort((a, b) => {
          const aScore = (String(a.name || '').toLowerCase().includes('512kb') ? 2 : 0) + (Number(a.size || 0) > 0 && Number(a.size || 0) <= 25 * 1024 * 1024 ? 1 : 0);
          const bScore = (String(b.name || '').toLowerCase().includes('512kb') ? 2 : 0) + (Number(b.size || 0) > 0 && Number(b.size || 0) <= 25 * 1024 * 1024 ? 1 : 0);
          return bScore - aScore;
        });

      const chosen = candidateFiles[0];
      if (!chosen || typeof chosen.name !== 'string') return;

      const hostCandidate = typeof meta?.d1 === 'string' && isAllowedArchiveMediaHost(meta.d1)
        ? meta.d1.trim().toLowerCase()
        : 'archive.org';
      const rawDir = typeof meta?.dir === 'string' && meta.dir.startsWith('/') ? meta.dir : `/download/${identifier}`;
      const encodedName = chosen.name.split('/').map((seg: string) => encodeURIComponent(seg)).join('/');
      const videoUrl =
        hostCandidate !== 'archive.org' && typeof meta?.dir === 'string'
          ? `https://${hostCandidate}${rawDir}/${encodedName}`
          : `https://archive.org/download/${encodeURIComponent(identifier)}/${encodedName}`;

      const posterUrl = `https://archive.org/services/img/${encodeURIComponent(identifier)}`;
      const titleText = Array.isArray(doc.title) ? String(doc.title[0] || identifier) : String(doc.title || identifier);
      const creatorText = Array.isArray(doc.creator)
        ? doc.creator.map(String).filter(Boolean).join(', ')
        : typeof doc.creator === 'string'
          ? doc.creator.trim()
          : 'Archive ouverte';
      const descriptionText = Array.isArray(doc.description)
        ? String(doc.description[0] || '')
        : typeof doc.description === 'string'
          ? doc.description
          : '';
      const rawLicenseUrl =
        (typeof doc.licenseurl === 'string' && doc.licenseurl.trim()) ||
        (typeof meta?.metadata?.licenseurl === 'string' && meta.metadata.licenseurl.trim()) ||
        '';
      const isPublicDomain = /publicdomain|zero\/1\.0|mark\/1\.0/i.test(rawLicenseUrl);
      const isCc = /creativecommons\.org\/licenses\//i.test(rawLicenseUrl);
      const licenseLabel = isPublicDomain
        ? 'Domaine public (Archive.org)'
        : isCc
          ? 'Creative Commons (Archive.org)'
          : 'Licence archive à vérifier';
      const durationSecRaw = Number(chosen.length);
      const durationSec =
        Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? Math.round(durationSecRaw) : undefined;
      const width = Number(chosen.width);
      const height = Number(chosen.height);

      items.push({
        id: `ia-${identifier}`,
        mediaId: `ia-${identifier}`,
        provider: 'internet_archive',
        type: 'video',
        mediaType: 'video',
        url: videoUrl,
        thumbnail: posterUrl,
        posterUrl,
        author: creatorText || 'Archive ouverte',
        artist: creatorText || undefined,
        source: 'Internet Archive',
        sourceUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
        title: titleText.slice(0, 140),
        description: descriptionText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 260),
        license: licenseLabel,
        licenseUrl: rawLicenseUrl || `https://archive.org/details/${encodeURIComponent(identifier)}`,
        attribution: `Archive vidéo : ${creatorText || 'Internet Archive'} · ${licenseLabel} · Internet Archive`,
        editorialUseAllowed: true,
        provenance: 'PUBLIC_DATA',
        ...(durationSec ? { duration: durationSec, durationSec } : {}),
        ...(Number.isFinite(width) && width > 0 ? { width } : {}),
        ...(Number.isFinite(height) && height > 0 ? { height } : {}),
        ...(typeof doc.date === 'string' && doc.date.trim() ? { publishedAt: doc.date.trim() } : {}),
        retrievedAt: new Date().toISOString(),
        mediaCategory: 'documentary_archival',
        isGenericStock: false,
      });
    })
  );

  setCachedProviderResults(cacheKey, items, PROVIDER_CACHE_TTL_MS);
  return { ok: true, items };
}

export async function searchEuAvPortalVideosServer(
  query: string,
  limit = 6,
  options: OpenverseServerOptions = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(10, Math.max(1, limit));
  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const cacheKey = `eu-av-portal::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  // Path 1: Direct EU AV Portal reference lookup (e.g. I-276445 or audiovisual.ec.europa.eu URL)
  const refMatch = cleanQuery.match(/\b(I-\d{4,10})\b/i);
  if (refMatch) {
    const reference = refMatch[1].toUpperCase();
    const embedUrl = `https://audiovisual.ec.europa.eu/corporateplayer/embed/${reference}`;
    const oembedUrl = `https://audiovisual.ec.europa.eu/oembed?url=${encodeURIComponent(embedUrl)}`;
    try {
      const oembedRes = await fetchWithValidatedRedirects(oembedUrl, {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 512 * 1024,
        maxRedirects: 5,
        allowedPorts: [443],
        allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
        headers: {
          'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
          Accept: 'application/json',
        },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });
      if (!oembedRes.ok) {
        return {
          ok: false,
          items: [],
          status: oembedRes.status,
          error: `AV Portal UE HTTP ${oembedRes.status} pour ${reference}`,
        };
      }
      const data = oembedRes.json<Record<string, any>>();
      const thumb =
        typeof data?.thumbnail_url === 'string' && /^https:\/\//i.test(data.thumbnail_url)
          ? data.thumbnail_url
          : '';
      const title = typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : `AV Portal ${reference}`;
      const author = typeof data?.author_name === 'string' && data.author_name.trim()
        ? data.author_name.trim()
        : 'Commission européenne';
      const item: NormalizedMediaItem = {
        id: `eu-av-${reference}`,
        mediaId: `eu-av-${reference}`,
        provider: 'eu_av_portal',
        type: 'video',
        mediaType: 'video',
        url: embedUrl,
        thumbnail: thumb,
        posterUrl: thumb || undefined,
        author,
        source: 'Commission européenne (AV Portal)',
        sourceUrl: `https://audiovisual.ec.europa.eu/en/video/${reference}`,
        title: title.slice(0, 140),
        description: `Référence audiovisuelle officielle UE (${reference}). Utilisez le lecteur/lien source pour vérification et téléchargement autorisé.`,
        license: 'Avis institutionnel UE (à vérifier)',
        licenseUrl: 'https://ec.europa.eu/info/legal-notice_fr',
        attribution: `Source : ${author} (${reference}) · Commission européenne AV Portal`,
        editorialUseAllowed: true,
        provenance: 'PUBLIC_DATA',
        retrievedAt: new Date().toISOString(),
        mediaCategory: 'documentary_archival',
        isGenericStock: false,
      };
      setCachedProviderResults(cacheKey, [item], PROVIDER_CACHE_TTL_MS);
      return { ok: true, items: [item] };
    } catch (err) {
      const safeMsg = err instanceof Error ? sanitizeMediaError(err.message, []) : 'Erreur réseau';
      return { ok: false, items: [], status: 502, error: `AV Portal UE indisponible : ${safeMsg}` };
    }
  }

  // Path 2: Official EU Open Data Hub catalog search (honest open institutional references)
  const hubUrl = `https://data.europa.eu/api/hub/search/search?q=${encodeURIComponent(cleanQuery)}&filter=dataset&limit=${safeLimit}`;
  try {
    const hubRes = await fetchWithValidatedRedirects(hubUrl, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 1 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
    if (!hubRes.ok) {
      return { ok: false, items: [], status: hubRes.status, error: `data.europa.eu HTTP ${hubRes.status}` };
    }
    const payload = hubRes.json<{ result?: { results?: Array<Record<string, any>> } }>();
    const results = Array.isArray(payload?.result?.results) ? payload.result!.results! : [];
    const items: NormalizedMediaItem[] = [];
    for (const r of results) {
      const id = typeof r?.id === 'string' ? r.id.trim() : '';
      if (!id) continue;
      const titleObj = r?.title;
      const title =
        (titleObj && typeof titleObj === 'object' ? titleObj.fr || titleObj.en || Object.values(titleObj)[0] : titleObj) ||
        id;
      const descObj = r?.description;
      const desc =
        descObj && typeof descObj === 'object' ? descObj.fr || descObj.en || Object.values(descObj)[0] : descObj || '';
      const publisher =
        typeof r?.publisher?.name === 'string' && r.publisher.name.trim()
          ? r.publisher.name.trim()
          : 'Union européenne (data.europa.eu)';
      const pageUrl = `https://data.europa.eu/data/datasets/${encodeURIComponent(id)}`;
      items.push({
        id: `eu-data-${id}`,
        mediaId: `eu-data-${id}`,
        provider: 'eu_av_portal',
        type: 'image',
        mediaType: 'image',
        url: pageUrl,
        thumbnail: '',
        author: publisher,
        source: 'Commission européenne (AV Portal)',
        sourceUrl: pageUrl,
        title: String(title).slice(0, 140),
        description: String(desc).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240),
        license: 'Données publiques UE (licence source à vérifier)',
        licenseUrl: 'https://data.europa.eu/en/about',
        attribution: `Source : ${publisher} · data.europa.eu`,
        editorialUseAllowed: true,
        provenance: 'PUBLIC_DATA',
        retrievedAt: new Date().toISOString(),
        mediaCategory: 'documentary_archival',
        isGenericStock: false,
      });
    }
    setCachedProviderResults(cacheKey, items, PROVIDER_CACHE_TTL_MS);
    return { ok: true, items };
  } catch (err) {
    const safeMsg = err instanceof Error ? sanitizeMediaError(err.message, []) : 'Erreur réseau';
    return { ok: false, items: [], status: 502, error: `Portail UE indisponible : ${safeMsg}` };
  }
}

export async function searchNasaVideosServer(
  query: string,
  limit = 8,
  options: OpenverseServerOptions = {}
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const cacheKey = `nasa-videos::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://images-api.nasa.gov/search?q=${encodeURIComponent(cleanQuery)}&media_type=video&page_size=${safeLimit}`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 10_000;

  let nasaRes: SafeFetchResponse;
  try {
    nasaRes = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return { ok: false, items: [], status: err.statusCode, error: err.message };
    }
    return {
      ok: false,
      items: [],
      status: 502,
      error: `Erreur réseau NASA Vidéo : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!nasaRes.ok) {
    return {
      ok: false,
      items: [],
      status: nasaRes.status >= 400 && nasaRes.status < 600 ? nasaRes.status : 502,
      error: `Erreur API NASA Vidéo : HTTP ${nasaRes.status}`,
    };
  }

  const retrievedAt = new Date().toISOString();
  const payload = (await nasaRes.json()) as {
    collection?: {
      items?: Array<{
        href?: string;
        data?: Array<Record<string, any>>;
        links?: Array<{ href?: string; rel?: string; render?: string; width?: number; height?: number }>;
      }>;
    };
  };

  const resolvedCollectionAssets: Record<string, string[]> = {};
  const rawEntries = (payload.collection?.items || []).slice(0, safeLimit);
  await Promise.all(
    rawEntries.map(async (entry) => {
      const hasDirectVideo = (entry.links || []).some(
        (l) => typeof l.href === 'string' && /\.(?:mp4|webm)(?:\?|$)/i.test(l.href)
      );
      if (hasDirectVideo || !entry.href || !/^https?:\/\//i.test(entry.href)) return;
      const collectionUrl = normalizeNasaAssetUrl(entry.href);
      try {
        const colRes = await fetchWithValidatedRedirects(collectionUrl, {
          timeoutMs: Math.min(effectiveTimeoutMs, 6_000),
          perHopTimeoutMs: Math.min(effectiveTimeoutMs, 6_000),
          maxBytes: 512 * 1024,
          maxRedirects: 3,
          allowedPorts: [443],
          allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
          headers: { Accept: 'application/json' },
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
        });
        if (colRes.ok) {
          const list = (await colRes.json()) as unknown;
          if (Array.isArray(list)) {
            resolvedCollectionAssets[entry.href] = list.filter(
              (u): u is string => typeof u === 'string'
            );
          }
        }
      } catch {
        // Non-blocking fallback per NASA collection entry
      }
    })
  );

  const items = parseNasaVideosPayload(payload, retrievedAt, resolvedCollectionAssets);
  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

export function parsePexelsVideosPayload(
  payload: { videos?: Array<Record<string, any>> } | null | undefined,
  retrievedAt: string
): NormalizedMediaItem[] {
  const items: NormalizedMediaItem[] = [];
  for (const video of payload?.videos || []) {
    const files = Array.isArray(video.video_files) ? video.video_files : [];
    const mp4Files = files
      .filter(
        (f: any) =>
          typeof f?.link === 'string' &&
          /^https?:\/\//i.test(f.link) &&
          (String(f.file_type || '').includes('mp4') || f.link.split('?')[0].toLowerCase().endsWith('.mp4'))
      )
      .sort((a: any, b: any) => {
        const aUnder = (a.width ?? 720) <= 1280 ? 1 : 0;
        const bUnder = (b.width ?? 720) <= 1280 ? 1 : 0;
        if (aUnder !== bUnder) return bUnder - aUnder;
        return aUnder === 1 ? (b.width ?? 0) - (a.width ?? 0) : (a.width ?? 0) - (b.width ?? 0);
      });

    const chosen = mp4Files[0];
    if (!chosen?.link) continue;

    const mediaId = String(video.id || chosen.link);
    const author =
      (typeof video.user?.name === 'string' && video.user.name.trim()) || 'Contributeur Pexels';
    const posterUrl =
      typeof video.image === 'string' && /^https?:\/\//i.test(video.image) ? video.image : undefined;
    const durationSec =
      typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : undefined;
    const sourceUrl =
      typeof video.url === 'string' && /^https?:\/\//i.test(video.url)
        ? video.url
        : 'https://www.pexels.com/';

    items.push({
      provider: 'pexels',
      mediaId: `pexels-vid-${mediaId}`,
      id: `pexels-vid-${mediaId}`,
      type: 'video',
      mediaType: 'video',
      url: chosen.link,
      thumbnail: posterUrl || chosen.link,
      ...(posterUrl ? { posterUrl } : {}),
      ...(durationSec !== undefined ? { duration: durationSec, durationSec } : {}),
      author,
      license: 'Pexels License',
      licenseUrl: 'https://www.pexels.com/license/',
      attribution: `Vidéo : ${author} / Pexels License / Pexels`,
      sourceUrl,
      editorialUseAllowed: true,
      width: typeof chosen.width === 'number' ? chosen.width : video.width,
      height: typeof chosen.height === 'number' ? chosen.height : video.height,
      title: `Vidéo Pexels (${mediaId})`,
      description: `Vidéo Pexels (${mediaId})`,
      source: 'Pexels',
      retrievedAt,
      mediaCategory: 'thematic_stock',
    });
  }
  return items;
}

export async function searchPexelsVideosServer(
  query: string,
  limit = 8,
  options: OpenverseServerOptions = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { pexels: apiKey } = resolveMediaProviderKeys();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'PEXELS_API_KEY non configurée sur le serveur.',
    };
  }

  const cleanQuery = query.replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { ok: false, configured: true, items: [], status: 400, error: "Le paramètre 'query' est requis." };
  }

  const safeLimit = Math.min(20, Math.max(1, limit));
  const cacheKey = `pexels-videos::${safeLimit}::${cleanQuery.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  const endpoint = `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleanQuery)}&per_page=${safeLimit}`;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 8_000;

  try {
    const res = await fetchWithValidatedRedirects(endpoint, {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 3,
      allowedPorts: [443],
      allowedHosts: [...OPEN_SOURCE_MEDIA_ALLOWED_HOSTS],
      headers: {
        Authorization: apiKey,
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });

    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: res.status === 429 ? 429 : 502,
        error: sanitizeMediaError(`Erreur API Pexels : HTTP ${res.status}`, [apiKey]),
      };
    }

    const retrievedAt = new Date().toISOString();
    const data = (await res.json()) as { videos?: Array<Record<string, any>> };
    const items = parsePexelsVideosPayload(data, retrievedAt);
    setCachedProviderResults(cacheKey, items);
    return { ok: true, configured: true, items };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Pexels : ${err instanceof Error ? err.message : String(err)}`,
        [apiKey]
      ),
    };
  }
}

interface LocalEntityVaultManifestEntry {
  key: string;
  label: string;
  aliases: string[];
  entityType?: 'who' | 'where';
  mediaRole?: 'documentary-photo' | 'leader-portrait';
  url: string;
  thumbnail?: string;
  width?: number;
  height?: number;
  provider?: MediaProviderId;
  author?: string;
  license?: string;
  licenseUrl?: string;
  source?: string;
  sourceUrl?: string;
  attribution?: string;
}

function normalizeEntityKeyServer(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lookupLocalEntityVaultServer(
  entityName: string,
  manifestPath = path.resolve(process.cwd(), 'public', 'assets', 'entities', 'manifest.json')
): NormalizedMediaItem[] {
  const normQuery = normalizeEntityKeyServer(entityName);
  if (!normQuery || !fs.existsSync(manifestPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      entities?: LocalEntityVaultManifestEntry[];
    };
    const entries = Array.isArray(raw.entities) ? raw.entities : [];
    const retrievedAt = new Date().toISOString();
    const matched: NormalizedMediaItem[] = [];
    for (const entry of entries) {
      const candidates = [entry.key, entry.label, ...(entry.aliases || [])]
        .map(normalizeEntityKeyServer)
        .filter(Boolean);
      const isHit = candidates.some(
        (c) => c === normQuery || (normQuery.length >= 4 && (c.includes(normQuery) || normQuery.includes(c)))
      );
      if (!isHit) continue;
      const provider: MediaProviderId = entry.provider || 'wikimedia';
      const rawEntryLicense = entry.license?.trim();
      const license = rawEntryLicense || 'Unknown';
      const author = entry.author || 'Archives institutionnelles';
      const source = entry.source || 'Wikimedia Commons';
      matched.push({
        provider,
        mediaId: `local-vault-${entry.key}`,
        id: `local-vault-${entry.key}`,
        title: entry.label,
        description: `${entry.label} — référentiel local vérifié`,
        type: 'image',
        mediaType: 'image',
        url: entry.url,
        thumbnail: entry.thumbnail || entry.url,
        author,
        license,
        licenseUrl: rawEntryLicense
          ? entry.licenseUrl || 'https://creativecommons.org/publicdomain/zero/1.0/'
          : '',
        attribution: entry.attribution || `${source} • ${author} • ${license}`,
        sourceUrl: entry.sourceUrl || entry.url,
        editorialUseAllowed: Boolean(rawEntryLicense),
        width: entry.width || 1200,
        height: entry.height || 800,
        source,
        retrievedAt,
        mediaCategory: 'documentary_archival',
        mediaRole: entry.mediaRole || (entry.entityType === 'who' ? 'leader-portrait' : 'documentary-photo'),
        tags: [entry.label, ...(entry.aliases || [])],
      });
    }
    return matched;
  } catch {
    return [];
  }
}

function isAllowedPixabayAssetUrl(rawUrl: unknown, allowedHosts: Set<string>): rawUrl is string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return allowedHosts.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isUnsplashPlusOrPremiumAsset(photo: Record<string, any> | null | undefined): boolean {
  if (!photo || typeof photo !== 'object') return true;
  if (
    photo.plus === true ||
    photo.premium === true ||
    photo.is_plus === true ||
    photo.sponsored === true ||
    String(photo.asset_type || '').toLowerCase() === 'plus' ||
    String(photo.license || '').toLowerCase().includes('plus')
  ) {
    return true;
  }
  const urlsToCheck = [
    photo.urls?.raw,
    photo.urls?.full,
    photo.urls?.regular,
    photo.urls?.small,
    photo.links?.html,
  ];
  for (const rawUrl of urlsToCheck) {
    if (typeof rawUrl !== 'string') continue;
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      if (host === 'plus.unsplash.com' || host.endsWith('.plus.unsplash.com')) {
        return true;
      }
      if (host === 'unsplash.com' && /\/plus(?:\/|$)/i.test(parsed.pathname)) {
        return true;
      }
    } catch {
      // ignore invalid secondary URL fields
    }
  }
  return false;
}

export function parsePixabayImagesPayload(
  data: { hits?: Array<Record<string, any>> } | null | undefined,
  retrievedAt: string,
  allowedHosts: Set<string> = getPixabayAllowedMediaHosts()
): NormalizedMediaItem[] {
  const items: NormalizedMediaItem[] = [];
  for (const hit of data?.hits || []) {
    const rawUrl = hit.largeImageURL || hit.webformatURL;
    if (!isAllowedPixabayAssetUrl(rawUrl, allowedHosts)) continue;
    // Pixabay vector/SVG assets are rejected by /api/media/proxy (415).
    if (hit.type === 'vector/svg' || hit.type === 'vector' || isSvgMediaUrl(rawUrl)) continue;

    const width = typeof hit.imageWidth === 'number' ? hit.imageWidth : hit.webformatWidth;
    const height = typeof hit.imageHeight === 'number' ? hit.imageHeight : hit.webformatHeight;
    if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 && width <= height) {
      continue;
    }

    const author = (typeof hit.user === 'string' && hit.user.trim()) || 'Contributeur Pixabay';
    const mediaId = String(hit.id);
    const rawTagStr = typeof hit.tags === 'string' ? hit.tags.trim() : '';
    const tags = rawTagStr
      ? rawTagStr.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
    const title = rawTagStr || 'Photographie Pixabay';
    const pixCategory =
      hit.type === 'illustration' ? 'explanatory_illustration' : 'thematic_stock';
    const rawThumb = hit.previewURL || hit.webformatURL;
    const thumbnail =
      isAllowedPixabayAssetUrl(rawThumb, allowedHosts) && !isSvgMediaUrl(rawThumb)
        ? rawThumb
        : rawUrl;
    const sourceUrl =
      typeof hit.pageURL === 'string' && /^https?:\/\//i.test(hit.pageURL)
        ? hit.pageURL
        : 'https://pixabay.com/';

    items.push({
      provider: 'pixabay',
      mediaId,
      id: `pixabay-img-${mediaId}`,
      type: 'image',
      mediaType: 'image',
      url: rawUrl,
      thumbnail,
      author,
      artist: author,
      license: 'Pixabay Content License',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      attribution: `Photo : ${author} / Pixabay Content License / Pixabay`,
      sourceUrl,
      editorialUseAllowed: true,
      isGenericStock: true,
      width: typeof width === 'number' ? width : undefined,
      height: typeof height === 'number' ? height : undefined,
      title,
      description: title,
      source: 'Pixabay',
      retrievedAt,
      mediaCategory: pixCategory,
      ...(tags.length > 0 ? { tags } : {}),
    });
  }
  return items;
}

export function parsePixabayVideosPayload(
  data: { hits?: Array<Record<string, any>> } | null | undefined,
  retrievedAt: string,
  allowedHosts: Set<string> = getPixabayAllowedMediaHosts()
): NormalizedMediaItem[] {
  const items: NormalizedMediaItem[] = [];
  const preferenceOrder = ['medium', 'small', 'large', 'tiny'] as const;

  for (const hit of data?.hits || []) {
    const videos = (hit.videos || {}) as Record<string, any>;
    const candidates = preferenceOrder
      .map((tier) => ({ tier, obj: videos[tier] }))
      .filter(({ obj }) => {
        if (!obj || !isAllowedPixabayAssetUrl(obj.url, allowedHosts)) return false;
        if (typeof obj.size === 'number' && obj.size === 0) return false;
        if (
          typeof obj.width === 'number' &&
          typeof obj.height === 'number' &&
          obj.width > 0 &&
          obj.height > 0 &&
          obj.width <= obj.height
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aUrl = String(a.obj.url || '').split('?')[0].toLowerCase();
        const bUrl = String(b.obj.url || '').split('?')[0].toLowerCase();
        const aMp4 = aUrl.endsWith('.mp4') ? 1 : 0;
        const bMp4 = bUrl.endsWith('.mp4') ? 1 : 0;
        if (aMp4 !== bMp4) return bMp4 - aMp4;

        const aWidth = typeof a.obj.width === 'number' ? a.obj.width : 0;
        const bWidth = typeof b.obj.width === 'number' ? b.obj.width : 0;
        const aIdeal = aWidth > 0 && aWidth <= 1280 ? 1 : 0;
        const bIdeal = bWidth > 0 && bWidth <= 1280 ? 1 : 0;
        if (aIdeal !== bIdeal) return bIdeal - aIdeal;
        return aIdeal === 1 ? bWidth - aWidth : aWidth - bWidth;
      });

    const chosen = candidates[0]?.obj;
    if (!chosen?.url) continue;

    const url = String(chosen.url);
    const author = (typeof hit.user === 'string' && hit.user.trim()) || 'Contributeur Pixabay';
    const mediaId = String(hit.id);
    const rawTagStr = typeof hit.tags === 'string' ? hit.tags.trim() : '';
    const tags = rawTagStr
      ? rawTagStr.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
    const title = rawTagStr || 'Vidéo Pixabay';
    const rawThumb =
      chosen?.thumbnail ||
      (typeof hit.picture_id === 'string' && hit.picture_id.trim()
        ? `https://i.vimeocdn.com/video/${hit.picture_id.trim()}_640x360.jpg`
        : '');
    const thumbnail = isAllowedPixabayAssetUrl(rawThumb, allowedHosts) ? rawThumb : url;
    const sourceUrl =
      typeof hit.pageURL === 'string' && /^https?:\/\//i.test(hit.pageURL)
        ? hit.pageURL
        : 'https://pixabay.com/';

    items.push({
      provider: 'pixabay',
      mediaId,
      id: `pixabay-vid-${mediaId}`,
      type: 'video',
      mediaType: 'video',
      url,
      thumbnail,
      ...(thumbnail !== url ? { posterUrl: thumbnail } : {}),
      author,
      artist: author,
      license: 'Pixabay Content License',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      attribution: `Vidéo : ${author} / Pixabay Content License / Pixabay`,
      sourceUrl,
      editorialUseAllowed: true,
      isGenericStock: true,
      width: typeof chosen?.width === 'number' ? chosen.width : undefined,
      height: typeof chosen?.height === 'number' ? chosen.height : undefined,
      duration: typeof hit.duration === 'number' ? hit.duration : undefined,
      durationSec: typeof hit.duration === 'number' ? hit.duration : undefined,
      title,
      description: title,
      source: 'Pixabay',
      retrievedAt,
      mediaCategory: 'thematic_stock',
      ...(tags.length > 0 ? { tags } : {}),
    });
  }
  return items;
}

export function parseUnsplashPhotosPayload(
  data: { results?: Array<Record<string, any>> } | null | undefined,
  retrievedAt: string
): NormalizedMediaItem[] {
  const items: NormalizedMediaItem[] = [];
  for (const photo of data?.results || []) {
    if (isUnsplashPlusOrPremiumAsset(photo)) continue;
    const url = photo.urls?.regular || photo.urls?.full;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;

    let parsedImgUrl: URL;
    try {
      parsedImgUrl = new URL(url);
    } catch {
      continue;
    }
    if (parsedImgUrl.hostname.toLowerCase() !== 'images.unsplash.com') {
      continue;
    }

    const author =
      (typeof photo.user?.name === 'string' && photo.user.name.trim()) ||
      (typeof photo.user?.username === 'string' && photo.user.username.trim()) ||
      'Photographe Unsplash';
    const rawHtmlUrl =
      typeof photo.links?.html === 'string' && /^https?:\/\//i.test(photo.links.html)
        ? photo.links.html
        : 'https://unsplash.com/';
    const sourceUrlObj = new URL(rawHtmlUrl);
    sourceUrlObj.searchParams.set('utm_source', 'ai_news_studio');
    sourceUrlObj.searchParams.set('utm_medium', 'referral');

    const downloadLocation =
      typeof photo.links?.download_location === 'string' &&
      photo.links.download_location.startsWith('https://api.unsplash.com/')
        ? photo.links.download_location
        : undefined;
    const title =
      (typeof photo.description === 'string' && photo.description.trim()) ||
      (typeof photo.alt_description === 'string' && photo.alt_description.trim()) ||
      `Photo Unsplash (${photo.id})`;
    const publishedAt =
      typeof photo.created_at === 'string' && photo.created_at.trim()
        ? photo.created_at.trim()
        : undefined;
    const tags = Array.isArray(photo.tags)
      ? photo.tags
          .map((t: any) =>
            typeof t === 'string' ? t.trim() : typeof t?.title === 'string' ? t.title.trim() : ''
          )
          .filter(Boolean)
      : [];
    const locationParts = [
      typeof photo.location?.name === 'string' ? photo.location.name.trim() : '',
      typeof photo.location?.city === 'string' ? photo.location.city.trim() : '',
      typeof photo.location?.country === 'string' ? photo.location.country.trim() : '',
    ].filter(Boolean);
    const locationHint =
      locationParts.length > 0 ? Array.from(new Set(locationParts)).join(', ') : undefined;

    items.push({
      provider: 'unsplash',
      mediaId: String(photo.id),
      id: `unsplash-${photo.id}`,
      type: 'image',
      mediaType: 'image',
      url,
      thumbnail: photo.urls?.small || photo.urls?.thumb || url,
      author,
      artist: author,
      authorUrl: photo.user?.links?.html,
      license: 'Unsplash License',
      licenseUrl: 'https://unsplash.com/license',
      attribution: `Photo : ${author} / Unsplash`,
      sourceUrl: sourceUrlObj.toString(),
      editorialUseAllowed: true,
      isGenericStock: true,
      width: typeof photo.width === 'number' ? photo.width : undefined,
      height: typeof photo.height === 'number' ? photo.height : undefined,
      title,
      description: title,
      source: 'Unsplash',
      retrievedAt,
      mediaCategory: 'thematic_stock',
      ...(publishedAt ? { publishedAt } : {}),
      ...(tags.length > 0 ? { tags: Array.from(new Set(tags)) } : {}),
      ...(locationHint ? { locationHint } : {}),
      ...(downloadLocation ? { downloadLocation, downloadLocationUrl: downloadLocation } : {}),
    });
  }
  return items;
}

export async function searchPixabayServer(
  query: string,
  options: { type?: 'image' | 'video' | 'all'; limit?: number } & OpenverseServerOptions = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { pixabay: apiKey } = resolveMediaProviderKeys();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'PIXABAY_API_KEY non configurée sur le serveur.',
    };
  }

  const mediaFilter = options.type || 'image';
  const safeLimit = Math.min(20, Math.max(3, options.limit || 10));
  const cacheKey = `pixabay::${mediaFilter}::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  const allowedMediaHosts = getPixabayAllowedMediaHosts();
  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 12_000;

  try {
    const collected: NormalizedMediaItem[] = [];

    if (mediaFilter === 'image' || mediaFilter === 'all') {
      const imgUrl = new URL('https://pixabay.com/api/');
      imgUrl.searchParams.set('key', apiKey);
      imgUrl.searchParams.set('q', query);
      imgUrl.searchParams.set('lang', 'fr');
      imgUrl.searchParams.set('per_page', String(safeLimit));
      imgUrl.searchParams.set('safesearch', 'true');
      imgUrl.searchParams.set('image_type', 'photo');
      imgUrl.searchParams.set('orientation', 'horizontal');

      const res = await fetchWithValidatedRedirects(imgUrl.toString(), {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 3,
        allowedPorts: [443],
        allowedHosts: ['pixabay.com'],
        headers: { Accept: 'application/json' },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });

      if (!res.ok) {
        return {
          ok: false,
          configured: true,
          items: [],
          status: res.status === 429 ? 429 : 502,
          error: sanitizeMediaError(`Erreur API Pixabay : HTTP ${res.status}`, [apiKey]),
        };
      }

      const retrievedAt = new Date().toISOString();
      const data = res.json<{ hits?: Array<Record<string, any>> }>();
      collected.push(...parsePixabayImagesPayload(data, retrievedAt, allowedMediaHosts));
    }

    if (mediaFilter === 'video' || mediaFilter === 'all') {
      const vidUrl = new URL('https://pixabay.com/api/videos/');
      vidUrl.searchParams.set('key', apiKey);
      vidUrl.searchParams.set('q', query);
      vidUrl.searchParams.set('lang', 'fr');
      vidUrl.searchParams.set(
        'per_page',
        String(mediaFilter === 'all' ? Math.max(3, Math.floor(safeLimit / 2)) : safeLimit)
      );
      vidUrl.searchParams.set('safesearch', 'true');

      const res = await fetchWithValidatedRedirects(vidUrl.toString(), {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 3,
        allowedPorts: [443],
        allowedHosts: ['pixabay.com'],
        headers: { Accept: 'application/json' },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });

      if (res.ok) {
        const retrievedAt = new Date().toISOString();
        const data = res.json<{ hits?: Array<Record<string, any>> }>();
        collected.push(...parsePixabayVideosPayload(data, retrievedAt, allowedMediaHosts));
      } else if (mediaFilter === 'video') {
        return {
          ok: false,
          configured: true,
          items: [],
          status: res.status === 429 ? 429 : 502,
          error: sanitizeMediaError(`Erreur API Pixabay Vidéo : HTTP ${res.status}`, [apiKey]),
        };
      }
    }

    setCachedProviderResults(cacheKey, collected, PIXABAY_CACHE_TTL_MS);
    return { ok: true, configured: true, items: collected };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: err.statusCode,
        error: sanitizeMediaError(err.message, [apiKey]),
      };
    }
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Pixabay : ${err instanceof Error ? err.message : String(err)}`,
        [apiKey]
      ),
    };
  }
}

export async function searchUnsplashServer(
  query: string,
  limit = 10,
  options: OpenverseServerOptions = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { unsplash: accessKey } = resolveMediaProviderKeys();
  if (!accessKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'UNSPLASH_ACCESS_KEY non configurée sur le serveur.',
    };
  }

  const safeLimit = Math.min(10, Math.max(1, limit));
  const cacheKey = `unsplash::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 12_000;

  try {
    const endpoint = new URL('https://api.unsplash.com/search/photos');
    endpoint.searchParams.set('query', query);
    endpoint.searchParams.set('per_page', String(safeLimit));
    endpoint.searchParams.set('orientation', 'landscape');
    endpoint.searchParams.set('lang', 'fr');

    const res = await fetchWithValidatedRedirects(endpoint.toString(), {
      timeoutMs: effectiveTimeoutMs,
      perHopTimeoutMs: effectiveTimeoutMs,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 3,
      allowedPorts: [443],
      allowedHosts: ['api.unsplash.com'],
      headers: {
        Authorization: `Client-ID ${accessKey}`,
        'Accept-Version': 'v1',
        Accept: 'application/json',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });

    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: res.status === 429 ? 429 : 502,
        error: sanitizeMediaError(`Erreur API Unsplash : HTTP ${res.status}`, [accessKey]),
      };
    }

    const retrievedAt = new Date().toISOString();
    const data = res.json<{ results?: Array<Record<string, any>> }>();
    const items = parseUnsplashPhotosPayload(data, retrievedAt);

    setCachedProviderResults(cacheKey, items, PROVIDER_CACHE_TTL_MS);
    return { ok: true, configured: true, items };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: err.statusCode,
        error: sanitizeMediaError(err.message, [accessKey]),
      };
    }
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Unsplash : ${err instanceof Error ? err.message : String(err)}`,
        [accessKey]
      ),
    };
  }
}

export async function searchEuropeanaServer(
  query: string,
  options: { limit?: number; reusability?: 'open' | 'all' } & OpenverseServerOptions = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { europeana: apiKey } = resolveMediaProviderKeys();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'EUROPEANA_API_KEY non configurée sur le serveur.',
    };
  }

  const safeLimit = Math.min(20, Math.max(1, options.limit || 10));
  const reusability = options.reusability || 'open';
  const cacheKey = `europeana::${reusability}::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  try {
    const endpoint = new URL('https://api.europeana.eu/record/v2/search.json');
    endpoint.searchParams.set('wskey', apiKey);
    endpoint.searchParams.set('query', query);
    endpoint.searchParams.set('rows', String(safeLimit));
    endpoint.searchParams.set('media', 'true');
    if (reusability === 'open') {
      endpoint.searchParams.set('reusability', 'open');
    }

    const res = await fetchWithValidatedRedirects(endpoint.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      allowedHosts: ['api.europeana.eu'],
      allowedPorts: [443],
      maxRedirects: 3,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 12_000,
      perHopTimeoutMs: 12_000,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });

    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: res.status === 429 ? 429 : 502,
        error: sanitizeMediaError(`Erreur API Europeana : HTTP ${res.status}`, [apiKey]),
      };
    }

    const retrievedAt = new Date().toISOString();
    const data = (await res.json()) as { items?: Array<Record<string, any>> };
    const items: NormalizedMediaItem[] = (data.items || [])
      .map((item): NormalizedMediaItem | null => {
        const rawShownBy = Array.isArray(item.edmIsShownBy) ? item.edmIsShownBy[0] : item.edmIsShownBy;
        const rawPreview = Array.isArray(item.edmPreview) ? item.edmPreview[0] : item.edmPreview;
        const url =
          typeof rawShownBy === 'string' && /^https?:\/\//i.test(rawShownBy)
            ? rawShownBy
            : typeof rawPreview === 'string' && /^https?:\/\//i.test(rawPreview)
              ? rawPreview
              : '';
        if (!url) return null;

        const recordType = typeof item.type === 'string' ? item.type.toUpperCase() : 'IMAGE';
        if (recordType !== 'IMAGE' && recordType !== 'VIDEO') return null;

        const rightsUri = Array.isArray(item.rights) ? item.rights[0] : item.rights;
        const { license, licenseUrl, editorialUseAllowed } = classifyEuropeanaRights(rightsUri);
        const creator = Array.isArray(item.dcCreator)
          ? item.dcCreator[0]
          : typeof item.dcCreator === 'string'
            ? item.dcCreator
            : undefined;
        const dataProvider = Array.isArray(item.dataProvider)
          ? item.dataProvider[0]
          : typeof item.dataProvider === 'string'
            ? item.dataProvider
            : undefined;
        const author =
          (typeof creator === 'string' && creator.trim()) ||
          (typeof dataProvider === 'string' && dataProvider.trim()) ||
          'Institution Europeana';
        const rawTitle = Array.isArray(item.title) ? item.title[0] : item.title;
        const title =
          (typeof rawTitle === 'string' && rawTitle.trim()) || 'Archive culturelle Europeana';
        const mediaId = String(item.id || url);
        const sourceUrl =
          typeof item.guid === 'string' && /^https?:\/\//i.test(item.guid)
            ? item.guid
            : `https://www.europeana.eu/item${mediaId.startsWith('/') ? mediaId : `/${mediaId}`}`;
        const thumbnail =
          typeof rawPreview === 'string' && /^https?:\/\//i.test(rawPreview) ? rawPreview : url;
        const mediaType = recordType === 'VIDEO' ? 'video' : 'image';
        const rawYear = Array.isArray(item.year) ? item.year[0] : item.year;
        const rawDcDate = Array.isArray(item.dcDate) ? item.dcDate[0] : item.dcDate;
        const capturedAt =
          (typeof rawDcDate === 'string' && rawDcDate.trim()) ||
          (rawYear ? String(rawYear).trim() : '') ||
          undefined;
        const publishedAt =
          typeof item.timestamp_created === 'string' && item.timestamp_created.trim()
            ? item.timestamp_created.trim()
            : undefined;
        const rawCountries = Array.isArray(item.country) ? item.country : [];
        const rawPlaces = Array.isArray(item.edmPlaceLabel)
          ? item.edmPlaceLabel.map((p: any) => (typeof p === 'string' ? p : p?.def || ''))
          : [];
        const locationParts = [...rawPlaces, ...rawCountries]
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter(Boolean);
        const locationHint =
          locationParts.length > 0 ? Array.from(new Set(locationParts)).join(', ') : undefined;
        const rawTags = [
          ...(Array.isArray(item.dcSubject) ? item.dcSubject : []),
          ...(Array.isArray(item.edmConceptPrefLabel)
            ? item.edmConceptPrefLabel.map((c: any) => (typeof c === 'string' ? c : c?.def || ''))
            : []),
        ]
          .map((t) => (typeof t === 'string' ? t.trim() : ''))
          .filter(Boolean);

        return {
          provider: 'europeana',
          mediaId,
          id: `europeana-${mediaId}`,
          type: mediaType,
          mediaType,
          url,
          thumbnail,
          author,
          license,
          licenseUrl,
          attribution:
            dataProvider && dataProvider !== author
              ? `Archive : ${author} (${dataProvider}) / ${license} / Europeana`
              : `Archive : ${author} / ${license} / Europeana`,
          sourceUrl,
          editorialUseAllowed,
          title,
          description: title,
          source: 'Europeana',
          retrievedAt,
          mediaCategory: 'documentary_archival',
          ...(capturedAt ? { capturedAt } : {}),
          ...(publishedAt ? { publishedAt } : {}),
          ...(rawTags.length > 0 ? { tags: Array.from(new Set(rawTags)) } : {}),
          ...(locationHint ? { locationHint } : {}),
        };
      })
      .filter((item): item is NormalizedMediaItem => Boolean(item));

    setCachedProviderResults(cacheKey, items);
    return { ok: true, configured: true, items };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Europeana : ${err instanceof Error ? err.message : String(err)}`,
        [apiKey]
      ),
    };
  }
}

export async function handleMediaRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    proxyFetch?: typeof fetchWithValidatedRedirects;
    fetchImpl?: typeof fetch;
    lookupImpl?: DnsLookupFn;
  } = {}
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname === '/api/media/providers') {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, providers: getMediaProvidersStatus() }));
    return true;
  }

  if (fullUrl.pathname === '/api/media/proxy') {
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
        'media-proxy',
        getConfiguredHourlyQuota('MEDIA_PROXY_RATE_LIMIT_PER_HOUR', 240)
      )
    ) {
      return true;
    }

    const rawTarget = (fullUrl.searchParams.get('url') || '').trim();
    if (!rawTarget) {
      sendJsonError(res, 400, 'Paramètre url manquant.');
      return true;
    }

    let parsedTarget: URL;
    try {
      parsedTarget = new URL(rawTarget);
    } catch {
      sendJsonError(res, 400, 'URL média invalide.');
      return true;
    }

    if (parsedTarget.protocol !== 'https:') {
      sendJsonError(res, 403, 'Seules les URL HTTPS autorisées sont relayées.');
      return true;
    }

    if (!isAllowedMediaProxyHost(parsedTarget.hostname.toLowerCase())) {
      sendJsonError(
        res,
        403,
        'Domaine média non autorisé sur le proxy sécurisé.'
      );
      return true;
    }

    const proxyAllowedHosts = isAllowedArchiveMediaHost(parsedTarget.hostname.toLowerCase())
      ? Array.from(new Set([...MEDIA_PROXY_ALLOWED_HOSTS, parsedTarget.hostname.toLowerCase()]))
      : [...MEDIA_PROXY_ALLOWED_HOSTS];

    try {
      const rangeHeader =
        typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/i.test(req.headers.range.trim())
          ? req.headers.range.trim()
          : undefined;
      const proxyFetchImpl = deps.proxyFetch || fetchWithValidatedRedirects;
      const upstream = await proxyFetchImpl(parsedTarget.toString(), {
        method: 'GET',
        allowedPorts: [443],
        allowedHosts: proxyAllowedHosts,
        maxRedirects: 5,
        maxBytes: MEDIA_PROXY_MAX_BYTES,
        timeoutMs: 25_000,
        perHopTimeoutMs: 10_000,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
        headers: rangeHeader
          ? { Range: rangeHeader, Accept: 'video/*,image/*,*/*' }
          : { Accept: 'video/*,image/*,*/*' },
      });

      if (!upstream.ok && upstream.status !== 206) {
        sendJsonError(res, 502, `Flux média distant indisponible (HTTP ${upstream.status}).`);
        return true;
      }

      const contentType = (upstream.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (contentType.startsWith('image/svg')) {
        sendJsonError(res, 415, 'Les fichiers SVG ne sont pas autorisés sur le proxy média.');
        return true;
      }
      if (
        !contentType.startsWith('video/') &&
        !contentType.startsWith('image/') &&
        contentType !== 'application/ogg'
      ) {
        sendJsonError(res, 415, 'Type MIME distant non pris en charge par le proxy média.');
        return true;
      }

      res.statusCode = upstream.status === 206 ? 206 : 200;
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
      res.setHeader('Cache-Control', 'public, max-age=3600');
      if (upstream.body.byteLength > MEDIA_PROXY_MAX_BYTES) {
        sendJsonError(res, 502, 'Média distant trop volumineux.');
        return true;
      }
      res.setHeader('Content-Length', String(upstream.body.byteLength));
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) {
        res.setHeader('Accept-Ranges', acceptRanges);
      }
      if (!streamBufferedBodyToResponse(res, upstream.body, MEDIA_PROXY_MAX_BYTES)) {
        // Headers were set above but not yet sent; drop the stale length
        // before sending the JSON error body.
        res.removeHeader('Content-Length');
        sendJsonError(res, 502, 'Média distant trop volumineux.');
      }
      return true;
    } catch (err) {
      if (err instanceof SafeFetchError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(res, 502, 'Erreur de récupération sécurisée du média distant.');
      return true;
    }
  }

  if (fullUrl.pathname === '/api/media/unsplash/download') {
    if (req.method !== 'POST') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
    try {
      const body = await readBoundedJsonBody<{ downloadLocation?: string }>(req, 64 * 1024);
      const rawLoc = typeof body?.downloadLocation === 'string' ? body.downloadLocation.trim() : '';
      let parsedLoc: URL;
      try {
        parsedLoc = new URL(rawLoc);
      } catch {
        sendJsonError(res, 400, 'downloadLocation invalide.');
        return true;
      }

      // Strict SSRF allowlist: only Unsplash download_location endpoints
      if (
        parsedLoc.protocol !== 'https:' ||
        parsedLoc.hostname !== 'api.unsplash.com' ||
        !parsedLoc.pathname.startsWith('/photos/')
      ) {
        sendJsonError(res, 400, 'URL Unsplash non autorisée.');
        return true;
      }

      const { unsplash: accessKey } = resolveMediaProviderKeys();
      if (!accessKey) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, configured: false }));
        return true;
      }

      const dlRes = await fetchWithValidatedRedirects(parsedLoc.toString(), {
        method: 'GET',
        allowedHosts: ['api.unsplash.com'],
        allowedPorts: [443],
        maxRedirects: 2,
        timeoutMs: 8_000,
        perHopTimeoutMs: 8_000,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
        headers: {
          Authorization: `Client-ID ${accessKey}`,
          'Accept-Version': 'v1',
          Accept: 'application/json',
        },
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: dlRes.ok, configured: true }));
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError || err instanceof SafeFetchError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(res, 400, 'Requête invalide.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/openverse') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '5', 10)));
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }

    try {
      const result = await searchOpenverseServer(query, limit, {
        fetchImpl: deps.fetchImpl,
        lookupImpl: deps.lookupImpl,
      });
      if (result.degraded) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            success: true,
            degraded: true,
            error:
              result.error ||
              `Openverse temporairement indisponible (mode dégradé ${getOpenverseCooldownRemainingSec()} s).`,
            cooldownRemainingSec: getOpenverseCooldownRemainingSec(),
            query,
            count: 0,
            item: null,
            items: [],
            results: [],
          })
        );
        return true;
      }
      if (!result.ok) {
        sendJsonError(res, result.status || 502, result.error || 'Erreur API Openverse.');
        return true;
      }
      const item = result.items[0] || null;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          query,
          count: result.items.length,
          item,
          items: result.items,
          results: result.items,
        })
      );
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Erreur réseau Openverse';
      console.warn(`[Openverse Proxy] Fast-fail (${errMsg})`);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          degraded: true,
          query,
          count: 0,
          item: null,
          items: [],
          results: [],
        })
      );
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/wikimedia/videos') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '8', 10)));
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }

    try {
      const result = await searchWikimediaVideosServer(query, limit);
      if (!result.ok) {
        sendJsonError(res, result.status || 502, result.error || 'Erreur API Wikimedia Vidéo.');
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, query, count: result.items.length, items: result.items }));
    } catch (err: unknown) {
      console.error('[Wikimedia Video Search] Error:', err);
      sendJsonError(res, 502, 'Erreur lors de la recherche vidéo Wikimedia.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/wikimedia') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));
    const mediaTypeParam = (fullUrl.searchParams.get('mediaType') || fullUrl.searchParams.get('type') || '').trim().toLowerCase();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }

    try {
      const result =
        mediaTypeParam === 'video'
          ? await searchWikimediaVideosServer(query, limit, {
              fetchImpl: deps.fetchImpl,
              lookupImpl: deps.lookupImpl,
            })
          : await searchWikimediaServer(query, limit, {
              fetchImpl: deps.fetchImpl,
              lookupImpl: deps.lookupImpl,
            });
      if (!result.ok) {
        sendJsonError(res, result.status || 502, result.error || 'Erreur API Wikimedia.');
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, query, count: result.items.length, items: result.items }));
    } catch (err: unknown) {
      console.error('[Wikimedia Search] Error:', err);
      sendJsonError(res, 502, 'Erreur lors de la recherche Wikimedia.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/pixabay') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }
    const rawType = fullUrl.searchParams.get('type');
    const type: 'image' | 'video' | 'all' =
      rawType === 'video' || rawType === 'all' ? rawType : 'image';
    const limit = Math.min(20, Math.max(3, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));

    const result = await searchPixabayServer(query, {
      type,
      limit,
      fetchImpl: deps.fetchImpl,
      lookupImpl: deps.lookupImpl,
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/unsplash') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }
    const limit = Math.min(10, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));

    const result = await searchUnsplashServer(query, limit, {
      fetchImpl: deps.fetchImpl,
      lookupImpl: deps.lookupImpl,
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/europeana') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));
    const reusability = fullUrl.searchParams.get('reusability') === 'all' ? 'all' : 'open';

    const result = await searchEuropeanaServer(query, {
      limit,
      reusability,
      fetchImpl: deps.fetchImpl,
      lookupImpl: deps.lookupImpl,
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/nasa') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '8', 10)));
    const mediaTypeParam = (fullUrl.searchParams.get('mediaType') || fullUrl.searchParams.get('type') || '').trim().toLowerCase();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }

    try {
      const result =
        mediaTypeParam === 'video'
          ? await searchNasaVideosServer(query, limit)
          : await searchNasaImagesServer(query, limit);
      if (!result.ok) {
        sendJsonError(res, result.status || 502, result.error || 'Erreur API NASA.');
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, query, count: result.items.length, items: result.items }));
    } catch (err: unknown) {
      console.error('[NASA Search] Error:', err);
      sendJsonError(res, 502, 'Erreur lors de la recherche NASA.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/search') {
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
        'media-search',
        getConfiguredHourlyQuota('MEDIA_SEARCH_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    const entityParam = (fullUrl.searchParams.get('entity') || '').trim();
    const archetypeParam = (fullUrl.searchParams.get('archetype') || '').trim().toUpperCase();
    if (!query && !entityParam) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis.");
      return true;
    }

    const rawProviders = (fullUrl.searchParams.get('providers') || '')
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p): p is MediaProviderId =>
        p === 'pixabay' ||
        p === 'unsplash' ||
        p === 'europeana' ||
        p === 'openverse' ||
        p === 'wikimedia' ||
        p === 'nasa' ||
        p === 'pexels' ||
        p === 'internet_archive' ||
        p === 'eu_av_portal'
      );

    const isSpaceOrScienceQuery =
      archetypeParam === 'TECH_SCIENCE_SOCIETY' ||
      /\b(nasa|espace|spatial|fus[eé]e|satellite|orbite|climat|m[eé]t[eé]o|ast[eé]ro[iï]de|lune|mars|t[eé]lescope|aviation|a[eé]ronautique|astronomie|soleil|oc[eé]an|atmosphere)\b/i.test(
        query
      );

    const rawType = fullUrl.searchParams.get('type');
    const mediaTypeFilter: 'image' | 'video' | 'all' =
      rawType === 'image' || rawType === 'video' ? rawType : 'all';

    const baseProviders: MediaProviderId[] =
      rawProviders.length > 0
        ? Array.from(new Set(rawProviders))
        : mediaTypeFilter === 'video'
          ? ['wikimedia', 'internet_archive', 'nasa', 'eu_av_portal', 'pexels', 'pixabay']
          : ['pixabay', 'unsplash', 'europeana', 'openverse', 'wikimedia', ...(isSpaceOrScienceQuery ? (['nasa'] as const) : [])];
    const requestedProviders: MediaProviderId[] =
      rawProviders.length > 0 && isSpaceOrScienceQuery && !baseProviders.includes('nasa')
        ? [...baseProviders, 'nasa']
        : baseProviders;

    const limitPerProvider = Math.min(
      12,
      Math.max(3, parseInt(fullUrl.searchParams.get('limit') || '6', 10))
    );

    const status = getMediaProvidersStatus();
    const activeProviders = requestedProviders.filter(
      (p) => p === 'nasa' || p === 'internet_archive' || p === 'eu_av_portal' || status[p]
    );

    const providerStatus: Record<
      string,
      { configured: boolean; ok: boolean; degraded?: boolean; count: number; error?: string }
    > = {};
    for (const p of requestedProviders) {
      if (p !== 'nasa' && p !== 'internet_archive' && p !== 'eu_av_portal' && !status[p]) {
        providerStatus[p] = {
          configured: false,
          ok: false,
          count: 0,
          error: 'Clé API non configurée sur le serveur.',
        };
      }
    }

    const entityVaultItems = entityParam ? lookupLocalEntityVaultServer(entityParam) : [];
    let wikiEntityItems: NormalizedMediaItem[] = [];
    const providerItemsMap = new Map<MediaProviderId, NormalizedMediaItem[]>();

    await Promise.all([
      ...(entityParam && mediaTypeFilter !== 'video'
        ? [
            searchWikipediaEntityMediaServer(entityParam).then((r) => {
              if (r.items.length > 0) wikiEntityItems = r.items;
            }),
          ]
        : []),
      ...activeProviders.map(async (provider) => {
        if (!query) return;
        if (provider === 'pixabay') {
          const r = await searchPixabayServer(query, {
            type: mediaTypeFilter,
            limit: limitPerProvider,
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          providerStatus.pixabay = {
            configured: r.configured,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('pixabay', r.items);
        } else if (provider === 'unsplash') {
          if (mediaTypeFilter === 'video') {
            providerStatus.unsplash = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchUnsplashServer(query, limitPerProvider, {
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          providerStatus.unsplash = {
            configured: r.configured,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('unsplash', r.items);
        } else if (provider === 'europeana') {
          const r = await searchEuropeanaServer(query, {
            limit: limitPerProvider,
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          const filtered =
            mediaTypeFilter === 'all'
              ? r.items
              : r.items.filter((it) => it.mediaType === mediaTypeFilter);
          providerStatus.europeana = {
            configured: r.configured,
            ok: r.ok,
            count: filtered.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (filtered.length > 0) providerItemsMap.set('europeana', filtered);
        } else if (provider === 'openverse') {
          if (mediaTypeFilter === 'video') {
            providerStatus.openverse = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchOpenverseServer(query, limitPerProvider, {
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          providerStatus.openverse = {
            configured: true,
            ok: !r.degraded && r.ok,
            ...(r.degraded
              ? { degraded: true, cooldownRemainingSec: getOpenverseCooldownRemainingSec() }
              : {}),
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('openverse', r.items);
        } else if (provider === 'wikimedia') {
          const r =
            mediaTypeFilter === 'video'
              ? await searchWikimediaVideosServer(query, limitPerProvider, {
                  fetchImpl: deps.fetchImpl,
                  lookupImpl: deps.lookupImpl,
                })
              : await searchWikimediaServer(query, limitPerProvider, {
                  fetchImpl: deps.fetchImpl,
                  lookupImpl: deps.lookupImpl,
                });
          const filtered =
            mediaTypeFilter === 'all'
              ? r.items
              : r.items.filter((it) => it.mediaType === mediaTypeFilter);
          providerStatus.wikimedia = {
            configured: true,
            ok: r.ok,
            count: filtered.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (filtered.length > 0) providerItemsMap.set('wikimedia', filtered);
        } else if (provider === 'nasa') {
          const r =
            mediaTypeFilter === 'video'
              ? await searchNasaVideosServer(query, limitPerProvider)
              : await searchNasaImagesServer(query, limitPerProvider);
          providerStatus.nasa = {
            configured: true,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('nasa', r.items);
        } else if (provider === 'pexels') {
          if (mediaTypeFilter === 'image') {
            providerStatus.pexels = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchPexelsVideosServer(query, limitPerProvider);
          providerStatus.pexels = {
            configured: r.configured,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('pexels', r.items);
        } else if (provider === 'internet_archive') {
          if (mediaTypeFilter === 'image') {
            providerStatus.internet_archive = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchInternetArchiveVideosServer(query, limitPerProvider, {
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          providerStatus.internet_archive = {
            configured: true,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) providerItemsMap.set('internet_archive', r.items);
        } else if (provider === 'eu_av_portal') {
          const r = await searchEuAvPortalVideosServer(query, limitPerProvider, {
            fetchImpl: deps.fetchImpl,
            lookupImpl: deps.lookupImpl,
          });
          const filtered =
            mediaTypeFilter === 'all'
              ? r.items
              : r.items.filter((it) => it.mediaType === mediaTypeFilter);
          providerStatus.eu_av_portal = {
            configured: true,
            ok: r.ok,
            count: filtered.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (filtered.length > 0) providerItemsMap.set('eu_av_portal', filtered);
        }
      }),
    ]);

    if (mediaTypeFilter === 'video' && status.pexels && !providerItemsMap.has('pexels') && query) {
      const openSourceVideoCount =
        (providerItemsMap.get('wikimedia')?.length || 0) +
        (providerItemsMap.get('nasa')?.length || 0);
      if (openSourceVideoCount < 3) {
        const pex = await searchPexelsVideosServer(query, limitPerProvider);
        providerStatus.pexels = {
          configured: pex.configured,
          ok: pex.ok,
          count: pex.items.length,
          ...(pex.error ? { error: pex.error } : {}),
        };
        if (pex.items.length > 0) providerItemsMap.set('pexels', pex.items);
      }
    }

    const perProviderLists: NormalizedMediaItem[][] = [];
    if (entityVaultItems.length > 0) perProviderLists.push(entityVaultItems);
    if (wikiEntityItems.length > 0) perProviderLists.push(wikiEntityItems);
    for (const provider of activeProviders) {
      const itemsForProvider = providerItemsMap.get(provider);
      if (itemsForProvider && itemsForProvider.length > 0) {
        perProviderLists.push(itemsForProvider);
      }
    }
    if (!activeProviders.includes('pexels') && providerItemsMap.has('pexels')) {
      perProviderLists.push(providerItemsMap.get('pexels')!);
    }

    // Round-robin interleave across providers for visual diversity
    const interleaved: NormalizedMediaItem[] = [];
    const seenUrls = new Set<string>();
    const maxLen = perProviderLists.reduce((m, list) => Math.max(m, list.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const list of perProviderLists) {
        const item = list[i];
        if (!item || seenUrls.has(item.url)) continue;
        seenUrls.add(item.url);
        interleaved.push(item);
      }
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        query: query || entityParam,
        count: interleaved.length,
        items: interleaved,
        providers: status,
        providerStatus,
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/ai-providers' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const providers = await getAiProvidersStatusServer();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, providers }));
    return true;
  }

  if (fullUrl.pathname === '/api/media/ai/generate') {
    if (req.method !== 'POST') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'ai-media-gen',
        getConfiguredHourlyQuota('AI_MEDIA_RATE_LIMIT_PER_HOUR', 10)
      )
    ) {
      return true;
    }

    try {
      const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, 256 * 1024);
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
      if (!prompt) {
        sendJsonError(res, 400, 'Un prompt descriptif est requis pour la reconstitution visuelle.');
        return true;
      }

      const rawProvider = typeof parsed.provider === 'string' ? parsed.provider.trim().toLowerCase() : 'comfyui';
      if (
        rawProvider !== 'comfyui' &&
        rawProvider !== 'cloudflare-ai' &&
        rawProvider !== 'pollinations' &&
        rawProvider !== 'google-ai-studio' &&
        rawProvider !== 'azure_mai'
      ) {
        sendJsonError(
          res,
          400,
          'Fournisseur IA inconnu. Valeurs autorisées : comfyui, cloudflare-ai, pollinations, google-ai-studio, azure_mai.'
        );
        return true;
      }

      const result = await generateAiImageServer({
        provider: rawProvider,
        prompt,
        negativePrompt:
          typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt : undefined,
        width: typeof parsed.width === 'number' ? parsed.width : undefined,
        height: typeof parsed.height === 'number' ? parsed.height : undefined,
        aspectRatio:
          typeof parsed.aspectRatio === 'string' ? parsed.aspectRatio : undefined,
        orientation:
          typeof parsed.orientation === 'string' ? parsed.orientation : undefined,
        steps: typeof parsed.steps === 'number' ? parsed.steps : undefined,
        seed: typeof parsed.seed === 'number' ? parsed.seed : undefined,
        checkpoint: typeof parsed.checkpoint === 'string' ? parsed.checkpoint : undefined,
      });

      res.statusCode = result.ok ? 200 : (result.statusCode || 503);
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: result.ok,
          ...(typeof result.configured === 'boolean' ? { configured: result.configured } : {}),
          item: result.item || null,
          ...(result.error ? { error: result.error } : {}),
        })
      );
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[Media AI Generate] Error:', err);
      sendJsonError(res, 400, 'Requête invalide pour la génération visuelle IA.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/comfyui/health' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const health = await checkComfyUiHealthServer();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(health));
    return true;
  }

  if (fullUrl.pathname === '/api/media/comfyui/generate') {
    if (req.method !== 'POST') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'ai-media-gen',
        getConfiguredHourlyQuota('AI_MEDIA_RATE_LIMIT_PER_HOUR', 10)
      )
    ) {
      return true;
    }

    try {
      const parsed = await readBoundedJsonBody<Record<string, unknown>>(req, 256 * 1024);
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
      if (!prompt) {
        sendJsonError(res, 400, 'Un prompt descriptif est requis pour la reconstitution visuelle.');
        return true;
      }

      const result = await generateComfyUiImageServer({
        prompt,
        negativePrompt:
          typeof parsed.negativePrompt === 'string' ? parsed.negativePrompt : undefined,
        width: typeof parsed.width === 'number' ? parsed.width : undefined,
        height: typeof parsed.height === 'number' ? parsed.height : undefined,
        steps: typeof parsed.steps === 'number' ? parsed.steps : undefined,
        seed: typeof parsed.seed === 'number' ? parsed.seed : undefined,
        checkpoint: typeof parsed.checkpoint === 'string' ? parsed.checkpoint : undefined,
      });

      res.statusCode = result.ok ? 200 : (result.statusCode || 503);
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: result.ok,
          item: result.item || null,
          ...(result.error ? { error: result.error } : {}),
        })
      );
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[ComfyUI Generate] Error:', err);
      sendJsonError(res, 400, 'Requête invalide pour la génération ComfyUI.');
    }
    return true;
  }

  if (fullUrl.pathname.startsWith('/api/media/cached/') && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const rawName = fullUrl.pathname.slice('/api/media/cached/'.length);
    serveCachedMediaFile(rawName, res);
    return true;
  }

  if (fullUrl.pathname.startsWith('/api/media/generated/') && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const rawName = fullUrl.pathname.slice('/api/media/generated/'.length);
    serveCachedMediaFile(rawName, res);
    return true;
  }

  return false;
}

const DEFAULT_COMFYUI_BASE_URL = 'http://127.0.0.1:8188';
export const COMFYUI_DEFAULT_WIDTH = 768;
export const COMFYUI_DEFAULT_HEIGHT = 1344;
export const COMFYUI_HISTORY_TIMEOUT_MS = 120_000;
const ALLOWED_LOCAL_COMFY_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SAFE_CACHED_MEDIA_NAME_RE =
  /^(?:comfy|ai-cf|ai-azure|ai-pollinations|ai-google|ai)-[a-z0-9-]+\.(png|jpg|jpeg|webp)$/i;
const SAFE_CACHED_SIDECAR_NAME_RE =
  /^(?:comfy|ai-cf|ai-azure|ai-pollinations|ai-google|ai)-[a-z0-9-]+\.(png|jpg|jpeg|webp)\.meta\.json$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function getCachedMediaDir(): string {
  loadEnvFiles();
  const custom =
    process.env.MEDIA_CACHE_DIR?.trim() || process.env.COMFYUI_MEDIA_DIR?.trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), 'data', 'cached-media');
}

export function getComfyUiMediaDir(): string {
  return getCachedMediaDir();
}

function sendCachedMediaError(
  res: ServerResponse,
  statusCode: number,
  error: string,
  extra?: Record<string, unknown>
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify({ success: false, error, ...extra }));
}

function isPathWithinBaseDir(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(baseDir, candidatePath);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

function isRealPathWithinBaseDir(realBaseDir: string, realCandidate: string): boolean {
  const normBase = process.platform === 'win32' ? realBaseDir.toLowerCase() : realBaseDir;
  const normCandidate = process.platform === 'win32' ? realCandidate.toLowerCase() : realCandidate;
  const sep = path.sep;
  const baseWithSep = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
  return normCandidate.startsWith(baseWithSep);
}

const MAX_CACHED_MEDIA_READ_BYTES = 25 * 1024 * 1024;
const MAX_CACHED_SIDECAR_READ_BYTES = 1 * 1024 * 1024;

function resolveConfinedRealFile(
  realBaseDir: string,
  candidatePath: string,
  res: ServerResponse,
  missingMessage: string
): { realPath: string; stat: fs.Stats } | null {
  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidatePath);
  } catch {
    sendCachedMediaError(res, 404, missingMessage);
    return null;
  }

  if (!isRealPathWithinBaseDir(realBaseDir, realTarget)) {
    sendCachedMediaError(res, 403, 'Accès média interdit hors du répertoire autorisé.');
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    sendCachedMediaError(res, 404, missingMessage);
    return null;
  }

  if (!stat.isFile()) {
    sendCachedMediaError(res, 403, 'La cible média doit être un fichier régulier.');
    return null;
  }

  return { realPath: realTarget, stat };
}

export function serveCachedMediaFile(rawName: string, res: ServerResponse): void {
  if (
    !rawName ||
    rawName.includes('..') ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    rawName.includes('\0') ||
    /%2e|%2f|%5c|%00/i.test(rawName)
  ) {
    sendCachedMediaError(res, 400, 'Chemin média non autorisé.');
    return;
  }

  let decodedName = '';
  try {
    decodedName = decodeURIComponent(rawName);
  } catch {
    sendCachedMediaError(res, 400, 'Nom de fichier média mal formé.');
    return;
  }

  if (
    !decodedName ||
    decodedName.includes('..') ||
    decodedName.includes('/') ||
    decodedName.includes('\\') ||
    decodedName.includes('\0')
  ) {
    sendCachedMediaError(res, 400, 'Chemin média non autorisé.');
    return;
  }

  const isSidecar = SAFE_CACHED_SIDECAR_NAME_RE.test(decodedName);
  const isImage = !isSidecar && SAFE_CACHED_MEDIA_NAME_RE.test(decodedName);
  if (!isSidecar && !isImage) {
    sendCachedMediaError(res, 400, 'Nom de fichier média invalide.');
    return;
  }

  const baseDir = getCachedMediaDir();
  const resolved = path.resolve(baseDir, decodedName);
  if (!isPathWithinBaseDir(baseDir, resolved)) {
    sendCachedMediaError(res, 400, 'Chemin média hors répertoire autorisé.');
    return;
  }

  let realBaseDir: string;
  try {
    realBaseDir = fs.realpathSync(baseDir);
  } catch {
    sendCachedMediaError(res, 404, 'Répertoire de cache média introuvable.');
    return;
  }

  if (isSidecar) {
    const imageFilename = decodedName.slice(0, -'.meta.json'.length);
    const resolvedImage = path.resolve(baseDir, imageFilename);
    if (!isPathWithinBaseDir(baseDir, resolvedImage)) {
      sendCachedMediaError(res, 400, 'Chemin média associé hors répertoire autorisé.');
      return;
    }

    const sidecarEntry = resolveConfinedRealFile(
      realBaseDir,
      resolved,
      res,
      'Sidecar ou image générée introuvable.'
    );
    if (!sidecarEntry) return;

    const imageEntry = resolveConfinedRealFile(
      realBaseDir,
      resolvedImage,
      res,
      'Sidecar ou image générée introuvable.'
    );
    if (!imageEntry) return;

    if (sidecarEntry.stat.size > MAX_CACHED_SIDECAR_READ_BYTES) {
      sendCachedMediaError(res, 413, 'Fichier sidecar IA trop volumineux.');
      return;
    }
    if (imageEntry.stat.size > MAX_CACHED_MEDIA_READ_BYTES) {
      sendCachedMediaError(res, 413, 'Image générée trop volumineuse pour vérification.');
      return;
    }

    let sidecarJson: Record<string, unknown>;
    try {
      // Enforce the cap on the bytes actually read, not only on the earlier
      // stat() — a file grown between stat() and read() is caught here.
      const sidecarBytes = fs.readFileSync(sidecarEntry.realPath);
      if (sidecarBytes.byteLength > MAX_CACHED_SIDECAR_READ_BYTES) {
        sendCachedMediaError(res, 413, 'Fichier sidecar IA trop volumineux.');
        return;
      }
      sidecarJson = JSON.parse(sidecarBytes.toString('utf8')) as Record<string, unknown>;
    } catch {
      sendCachedMediaError(res, 409, 'Métadonnées sidecar IA illisibles ou corrompues.');
      return;
    }

    const declaredSha =
      typeof sidecarJson.imageSha256 === 'string'
        ? sidecarJson.imageSha256.trim().toLowerCase()
        : '';
    let imageBytes: Buffer;
    try {
      imageBytes = fs.readFileSync(imageEntry.realPath);
    } catch {
      sendCachedMediaError(res, 404, 'Sidecar ou image générée introuvable.');
      return;
    }
    // Same TOCTOU guard as above: cap the bytes actually read.
    if (imageBytes.byteLength > MAX_CACHED_MEDIA_READ_BYTES) {
      sendCachedMediaError(res, 413, 'Image générée trop volumineuse pour vérification.');
      return;
    }
    const actualSha = crypto.createHash('sha256').update(imageBytes).digest('hex').toLowerCase();

    if (!SHA256_HEX_RE.test(declaredSha) || declaredSha !== actualSha) {
      sendCachedMediaError(
        res,
        409,
        'Intégrité du visuel IA compromise : empreinte SHA-256 non concordante.',
        {
          expectedSha256: declaredSha || null,
          actualSha256: actualSha,
        }
      );
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(sidecarJson));
    return;
  }

  const imageEntry = resolveConfinedRealFile(
    realBaseDir,
    resolved,
    res,
    'Image générée introuvable.'
  );
  if (!imageEntry) return;

  if (imageEntry.stat.size > MAX_CACHED_MEDIA_READ_BYTES) {
    sendCachedMediaError(res, 413, 'Image générée trop volumineuse.');
    return;
  }

  const ext = path.extname(decodedName).toLowerCase();
  const mime =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/png';
  res.statusCode = 200;
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(imageEntry.stat.size));
  res.setHeader('Cache-Control', 'public, max-age=86400');

  // Re-check size just before streaming (the stat() above may be stale).
  // Content-Length was already set above: drop it before any JSON error.
  try {
    if (fs.statSync(imageEntry.realPath).size > MAX_CACHED_MEDIA_READ_BYTES) {
      res.removeHeader('Content-Length');
      sendCachedMediaError(res, 413, 'Image générée trop volumineuse.');
      return;
    }
  } catch {
    res.removeHeader('Content-Length');
    sendCachedMediaError(res, 404, 'Image générée introuvable.');
    return;
  }
  const stream = fs.createReadStream(imageEntry.realPath);
  let streamedBytes = 0;
  stream.on('data', (chunk: Buffer | string) => {
    streamedBytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk);
    if (streamedBytes > MAX_CACHED_MEDIA_READ_BYTES) {
      stream.destroy();
      if (!res.headersSent) {
        res.removeHeader('Content-Length');
        sendCachedMediaError(res, 413, 'Image générée trop volumineuse.');
      } else {
        res.destroy();
      }
    }
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      sendCachedMediaError(res, 500, 'Erreur de lecture du média en cache.');
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

export function validateLocalComfyUiUrl(rawUrl?: string): URL {
  const candidate = (rawUrl || DEFAULT_COMFYUI_BASE_URL).trim();
  const parsed = new URL(candidate);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocole ComfyUI non autorisé.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Authentification intégrée dans l’URL ComfyUI interdite.');
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!ALLOWED_LOCAL_COMFY_HOSTS.has(cleanHost)) {
    throw new Error(
      "L'URL ComfyUI doit rester strictement locale (127.0.0.1 ou localhost)."
    );
  }
  return parsed;
}

export function resolveComfyUiUrl(): string {
  loadEnvFiles();
  return (
    process.env.COMFYUI_URL?.trim() ||
    process.env.COMFYUI_BASE_URL?.trim() ||
    DEFAULT_COMFYUI_BASE_URL
  );
}

function getValidatedComfyUiOrigin(): string {
  const parsed = validateLocalComfyUiUrl(resolveComfyUiUrl());
  return `${parsed.protocol}//${parsed.host}`;
}

export interface ComfyUiHealthResult {
  configured: boolean;
  available: boolean;
  comfyVersion?: string;
  devicesCount?: number;
  error?: string;
}

export async function checkComfyUiHealthServer(options: {
  fetchImpl?: typeof fetch;
} = {}): Promise<ComfyUiHealthResult> {
  const fetchFn = options.fetchImpl || fetch;
  let origin: string;
  try {
    origin = getValidatedComfyUiOrigin();
  } catch (err) {
    return {
      configured: false,
      available: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    const res = await fetchFn(`${origin}/system_stats`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      return {
        configured: true,
        available: false,
        error: `ComfyUI local a répondu HTTP ${res.status}.`,
      };
    }
    const stats = (await res.json().catch(() => ({}))) as {
      system?: { comfyui_version?: string };
      devices?: unknown[];
    };
    return {
      configured: true,
      available: true,
      comfyVersion: stats?.system?.comfyui_version,
      devicesCount: Array.isArray(stats?.devices) ? stats.devices.length : undefined,
    };
  } catch {
    return {
      configured: true,
      available: false,
      error: 'Instance ComfyUI locale hors ligne.',
    };
  }
}

export interface ResolveComfyUiCheckpointResult {
  ok: boolean;
  checkpoint?: string;
  availableCheckpoints?: string[];
  statusCode?: number;
  error?: string;
}

export async function resolveComfyUiCheckpoint(options: {
  origin: string;
  requestedCheckpoint?: string;
  envCheckpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<ResolveComfyUiCheckpointResult> {
  loadEnvFiles();
  const fetchFn = options.fetchImpl || fetch;
  const requested = options.requestedCheckpoint?.trim() || '';
  const envCkpt =
    options.envCheckpoint !== undefined
      ? options.envCheckpoint.trim()
      : process.env.COMFYUI_CHECKPOINT?.trim() || '';

  try {
    const infoRes = await fetchFn(`${options.origin}/object_info/CheckpointLoaderSimple`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });

    if (infoRes.status === 404) {
      return {
        ok: true,
        checkpoint: requested || envCkpt || 'v1-5-pruned-emaonly.safetensors',
      };
    }

    if (!infoRes.ok) {
      return {
        ok: false,
        statusCode: 503,
        error: `Impossible de lire les checkpoints ComfyUI (HTTP ${infoRes.status}).`,
      };
    }

    const info = (await infoRes.json().catch(() => null)) as {
      CheckpointLoaderSimple?: {
        input?: { required?: { ckpt_name?: unknown[] } };
      };
    } | null;

    const rawList = info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
    const availableCheckpoints = Array.isArray(rawList)
      ? rawList
          .map((item) => (typeof item === 'string' ? item.trim() : String(item || '').trim()))
          .filter((name) => Boolean(name) && !name.includes('\0') && !name.includes('..'))
      : [];

    if (availableCheckpoints.length === 0) {
      return {
        ok: false,
        availableCheckpoints: [],
        statusCode: 400,
        error:
          "Aucun checkpoint installé dans ComfyUI (models/checkpoints est vide). Ajoutez un modèle dans models/checkpoints puis réessayez.",
      };
    }

    if (requested && availableCheckpoints.includes(requested)) {
      return { ok: true, checkpoint: requested, availableCheckpoints };
    }
    if (envCkpt && availableCheckpoints.includes(envCkpt)) {
      return { ok: true, checkpoint: envCkpt, availableCheckpoints };
    }
    return { ok: true, checkpoint: availableCheckpoints[0], availableCheckpoints };
  } catch (err) {
    return {
      ok: false,
      statusCode: 503,
      error: `ComfyUI local indisponible lors de la lecture des checkpoints : ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

export function buildComfyUiTextToImageWorkflow(params: {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  seed: number;
  checkpoint: string;
}): Record<string, unknown> {
  const neg =
    params.negativePrompt?.trim() ||
    'text, watermark, signature, blurry, deformed, low quality, photorealistic news camera timestamp';
  const width = params.width ?? COMFYUI_DEFAULT_WIDTH;
  const height = params.height ?? COMFYUI_DEFAULT_HEIGHT;
  const steps = params.steps ?? 20;
  return {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed,
        steps,
        cfg: 7.0,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: {
        ckpt_name: params.checkpoint,
      },
    },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: {
        width,
        height,
        batch_size: 1,
      },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['4', 1],
      },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: neg,
        clip: ['4', 1],
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['3', 0],
        vae: ['4', 2],
      },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: 'ainews_reconstruction',
        images: ['8', 0],
      },
    },
  };
}

export async function generateComfyUiImageServer(options: {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  steps?: number;
  seed?: number;
  checkpoint?: string;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; statusCode?: number; item?: NormalizedMediaItem; error?: string }> {
  const fetchFn = options.fetchImpl || fetch;
  let origin: string;
  try {
    origin = getValidatedComfyUiOrigin();
  } catch (err) {
    return {
      ok: false,
      statusCode: 400,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return { ok: false, statusCode: 400, error: 'Prompt vide.' };
  }

  const resolvedGeo = resolveAiProviderGeometry({
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
    maxWidth: 1344,
    maxHeight: 1344,
    minDim: 512,
    alignMultiple: 8,
    standardVertical: { width: COMFYUI_DEFAULT_WIDTH, height: COMFYUI_DEFAULT_HEIGHT },
    standardLandscape: { width: 1280, height: 720 },
  });
  const width = resolvedGeo.width;
  const height = resolvedGeo.height;
  const steps = Math.min(40, Math.max(4, Math.round(options.steps ?? 20)));
  const seed =
    typeof options.seed === 'number' && Number.isFinite(options.seed)
      ? Math.max(0, Math.floor(options.seed))
      : Math.floor(Math.random() * 2_000_000_000);

  const resolvedCkpt = await resolveComfyUiCheckpoint({
    origin,
    requestedCheckpoint: options.checkpoint,
    fetchImpl: fetchFn,
  });
  if (!resolvedCkpt.ok || !resolvedCkpt.checkpoint) {
    return {
      ok: false,
      statusCode: resolvedCkpt.statusCode || 400,
      error:
        resolvedCkpt.error ||
        "Aucun checkpoint installé dans ComfyUI (models/checkpoints est vide).",
    };
  }
  const checkpoint = resolvedCkpt.checkpoint;

  const clientId = crypto.randomUUID();
  const workflow = buildComfyUiTextToImageWorkflow({
    prompt,
    negativePrompt: options.negativePrompt,
    width,
    height,
    steps,
    seed,
    checkpoint,
  });

  try {
    const promptRes = await fetchFn(`${origin}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });

    if (!promptRes.ok) {
      return {
        ok: false,
        statusCode: promptRes.status === 400 ? 400 : 503,
        error: `ComfyUI local a refusé le workflow (HTTP ${promptRes.status}).`,
      };
    }

    const queued = (await promptRes.json()) as { prompt_id?: string };
    const promptId = queued?.prompt_id;
    if (!promptId) {
      return {
        ok: false,
        statusCode: 503,
        error: 'Identifiant prompt_id manquant dans la réponse ComfyUI.',
      };
    }

    const timeoutMs = Math.max(1000, options.timeoutMs ?? COMFYUI_HISTORY_TIMEOUT_MS);
    const pollIntervalMs = Math.max(25, options.pollIntervalMs ?? 750);
    const deadline = Date.now() + timeoutMs;

    let outputImageMeta: { filename: string; subfolder?: string; type?: string } | null = null;

    while (Date.now() < deadline) {
      const histRes = await fetchFn(`${origin}/history/${encodeURIComponent(promptId)}`, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      if (histRes.ok) {
        const histPayload = (await histRes.json()) as Record<
          string,
          {
            status?: { status_str?: string; completed?: boolean };
            outputs?: Record<
              string,
              { images?: Array<{ filename?: string; subfolder?: string; type?: string }> }
            >;
          }
        >;
        const entry = histPayload?.[promptId];
        if (entry?.status?.status_str === 'error') {
          return {
            ok: false,
            statusCode: 503,
            error: 'Erreur d’exécution du workflow ComfyUI local.',
          };
        }
        if (entry?.outputs) {
          for (const nodeOut of Object.values(entry.outputs)) {
            const firstImg = nodeOut?.images?.[0];
            if (firstImg?.filename) {
              outputImageMeta = {
                filename: firstImg.filename,
                subfolder: firstImg.subfolder || '',
                type: firstImg.type || 'output',
              };
              break;
            }
          }
        }
        if (outputImageMeta) break;
        if (entry?.status?.completed === true) {
          return {
            ok: false,
            statusCode: 503,
            error: 'Workflow ComfyUI terminé sans image en sortie.',
          };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    if (!outputImageMeta) {
      return {
        ok: false,
        statusCode: 504,
        error: 'Délai dépassé lors de la génération locale ComfyUI.',
      };
    }

    const viewUrl = new URL(`${origin}/view`);
    viewUrl.searchParams.set('filename', outputImageMeta.filename);
    viewUrl.searchParams.set('subfolder', outputImageMeta.subfolder || '');
    viewUrl.searchParams.set('type', outputImageMeta.type || 'output');

    const imgRes = await fetchFn(viewUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (!imgRes.ok) {
      return {
        ok: false,
        statusCode: 503,
        error: `Impossible de récupérer l'image générée (HTTP ${imgRes.status}).`,
      };
    }

    const MAX_AI_IMAGE_BYTES = 16 * 1024 * 1024;
    const imgLen = imgRes.headers?.get('content-length');
    if (imgLen && /^\d+$/.test(imgLen.trim()) && Number(imgLen.trim()) > MAX_AI_IMAGE_BYTES) {
      await imgRes.body?.cancel().catch(() => undefined);
      return { ok: false, statusCode: 502, error: 'Image ComfyUI générée trop volumineuse.' };
    }
    let bytes: Buffer;
    if (imgRes.body && typeof imgRes.body.getReader === 'function') {
      const reader = imgRes.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_AI_IMAGE_BYTES) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, statusCode: 502, error: 'Image ComfyUI générée trop volumineuse.' };
          }
          chunks.push(value);
        }
        bytes = Buffer.concat(
          chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
          total
        );
      } finally {
        reader.releaseLock();
      }
    } else {
      const ab = await imgRes.arrayBuffer();
      if (ab.byteLength > MAX_AI_IMAGE_BYTES) {
        return { ok: false, statusCode: 502, error: 'Image ComfyUI générée trop volumineuse.' };
      }
      bytes = Buffer.from(ab);
    }
    if (bytes.length === 0) {
      return { ok: false, statusCode: 503, error: 'Image ComfyUI générée vide.' };
    }

    const rawExt = path.extname(outputImageMeta.filename).toLowerCase();
    const ext =
      rawExt === '.jpg' || rawExt === '.jpeg' || rawExt === '.webp' ? rawExt : '.png';
    const mediaId = `comfy-${crypto.randomUUID()}`;
    const saved = saveCachedAiImageBuffer({
      bytes,
      mediaId,
      ext,
      mediaDir: options.mediaDir,
      promptSummary: prompt,
      generatorProvider: 'comfyui',
      width,
      height,
      seed,
    });

    const item: NormalizedMediaItem = {
      id: mediaId,
      mediaId,
      provider: 'generated',
      provenance: 'AI_RECONSTRUCTION',
      generatedByAi: true,
      visualStatus: 'pending_review',
      type: 'image',
      mediaType: 'image',
      url: saved.publicUrl,
      thumbnail: saved.publicUrl,
      author: 'IA locale ComfyUI',
      width,
      height,
      license: 'AI Reconstruction (Local ComfyUI)',
      licenseUrl: '',
      source: 'ComfyUI (Reconstitution visuelle)',
      sourceUrl: saved.publicUrl,
      attribution: 'ⓘ Reconstitution visuelle · IA locale ComfyUI',
      editorialUseAllowed: true,
      title: `Reconstitution visuelle : ${prompt.slice(0, 72)}`,
      description: prompt,
      provenanceSidecarUrl: saved.sidecarUrl,
      imageSha256: saved.imageSha256,
      sidecarImageSha256: saved.imageSha256,
      promptSummary: prompt.slice(0, 500),
      aiGeneratorProvider: 'comfyui',
      seed,
    };

    return { ok: true, item };
  } catch (err) {
    return {
      ok: false,
      statusCode: 503,
      error: `ComfyUI local indisponible : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export type AiGeneratorId =
  | 'comfyui'
  | 'cloudflare-ai'
  | 'pollinations'
  | 'google-ai-studio'
  | 'azure_mai';

export interface AiProvidersStatusMap {
  comfyui: {
    configured: boolean;
    available: boolean;
    label: string;
    comfyVersion?: string;
    error?: string;
  };
  'cloudflare-ai': {
    configured: boolean;
    available: boolean;
    label: string;
  };
  pollinations: {
    configured: boolean;
    available: boolean;
    label: string;
  };
  'google-ai-studio': {
    configured: boolean;
    available: boolean;
    label: string;
  };
  azure_mai: {
    configured: boolean;
    available: boolean;
    label: string;
  };
}

export async function getAiProvidersStatusServer(options: {
  fetchImpl?: typeof fetch;
} = {}): Promise<AiProvidersStatusMap> {
  const [comfyHealth, aiKeys] = await Promise.all([
    checkComfyUiHealthServer({ fetchImpl: options.fetchImpl }),
    Promise.resolve(resolveAiProviderKeys()),
  ]);
  const cloudflareReady = Boolean(aiKeys.cloudflareAccountId && aiKeys.cloudflareApiToken);
  const geminiReady = Boolean(aiKeys.geminiApiKey);
  const azureMaiReady = Boolean(aiKeys.azureMaiEndpoint && aiKeys.azureMaiApiKey);
  return {
    comfyui: {
      configured: comfyHealth.configured,
      available: comfyHealth.available,
      label: 'ComfyUI (Local)',
      ...(comfyHealth.comfyVersion ? { comfyVersion: comfyHealth.comfyVersion } : {}),
      ...(comfyHealth.error ? { error: comfyHealth.error } : {}),
    },
    'cloudflare-ai': {
      configured: cloudflareReady,
      available: cloudflareReady,
      label: 'Cloudflare Workers AI (FLUX)',
    },
    pollinations: {
      configured: Boolean(aiKeys.pollinationsApiKey),
      available: true,
      label: 'Pollinations (FLUX)',
    },
    'google-ai-studio': {
      configured: geminiReady,
      available: geminiReady,
      label: 'Google AI Studio',
    },
    azure_mai: {
      configured: azureMaiReady,
      available: azureMaiReady,
      label: `Microsoft Foundry (${aiKeys.azureMaiModel})`,
    },
  };
}

function detectMagicRasterExtension(bytes: Buffer): '.png' | '.jpg' | '.webp' | null {
  if (bytes.length < 8) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return '.png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return '.jpg';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  return null;
}

function detectSafeRasterExtension(
  bytes: Buffer,
  contentType?: string | null
): '.png' | '.jpg' | '.webp' | null {
  const magicExt = detectMagicRasterExtension(bytes);
  if (magicExt) return magicExt;
  if (bytes.length < 8) return null;
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';
  if (ct.includes('image/webp')) return '.webp';
  return null;
}

function saveCachedAiImageBuffer(params: {
  bytes: Buffer;
  mediaId: string;
  ext: '.png' | '.jpg' | '.jpeg' | '.webp';
  mediaDir?: string;
  promptSummary?: string;
  generatorProvider?: string;
  width?: number;
  height?: number;
  seed?: number;
  aiTypeLabel?: string;
}): { safeFilename: string; publicUrl: string; sidecarUrl: string; imageSha256: string } {
  const safeFilename = `${params.mediaId}${params.ext}`;
  const mediaDir = params.mediaDir ? path.resolve(params.mediaDir) : getCachedMediaDir();
  fs.mkdirSync(mediaDir, { recursive: true });
  const resolved = path.resolve(mediaDir, safeFilename);
  if (!resolved.startsWith(mediaDir + path.sep)) {
    throw new Error('Chemin de stockage média non autorisé.');
  }
  const imageSha256 = crypto.createHash('sha256').update(params.bytes).digest('hex').toLowerCase();

  const publicUrl = `/api/media/cached/${safeFilename}`;
  const sidecarUrl = `/api/media/cached/${safeFilename}.meta.json`;
  const sidecarPayload = {
    schemaVersion: '1.0',
    mediaId: params.mediaId,
    provider: 'generated',
    assetUrl: publicUrl,
    sidecarUrl,
    provenance: 'AI_RECONSTRUCTION',
    generatedByAi: true,
    visualStatus: 'pending_review',
    disclosureLabel: params.aiTypeLabel || 'Reconstitution visuelle',
    digitalSourceType:
      'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    imageSha256,
    promptSummary: (params.promptSummary || '').slice(0, 500),
    generatorProvider: params.generatorProvider || 'unknown',
    ...(typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? { seed: Math.floor(params.seed) }
      : {}),
    ...(typeof params.width === 'number' ? { width: params.width } : {}),
    ...(typeof params.height === 'number' ? { height: params.height } : {}),
    editorialUseAllowed: true,
    documentaryCertificationAllowed: false,
    createdAt: new Date().toISOString(),
  };
  // Sidecar first (temp file + rename), then the image (temp file + rename):
  // a crash before the image rename leaves at most a sidecar pointing at a
  // not-yet-visible image (404), never a visible image without provenance.
  writeFileAtomicSync(`${resolved}.meta.json`, JSON.stringify(sidecarPayload, null, 2), 'utf8');
  writeFileAtomicSync(resolved, params.bytes);

  return {
    safeFilename,
    publicUrl,
    sidecarUrl,
    imageSha256,
  };
}

export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const SAFE_CLOUDFLARE_MODEL_RE = /^@[a-z0-9-]+\/[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/i;
const CLOUDFLARE_MODELS_WITHOUT_DIMENSIONS = new Set([
  '@cf/black-forest-labs/flux-1-schnell',
]);
const CLOUDFLARE_OPTIONAL_ROOT_FIELDS = ['width', 'height', 'seed'] as const;

export function resolveCloudflareImageModel(explicitModel?: string): string {
  loadEnvFiles();
  const candidate =
    explicitModel?.trim() ||
    process.env.CLOUDFLARE_AI_IMAGE_MODEL?.trim() ||
    DEFAULT_CLOUDFLARE_IMAGE_MODEL;
  if (!SAFE_CLOUDFLARE_MODEL_RE.test(candidate) || candidate.includes('..')) {
    return DEFAULT_CLOUDFLARE_IMAGE_MODEL;
  }
  return candidate;
}

export function cloudflareModelSupportsDimensions(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (
    CLOUDFLARE_MODELS_WITHOUT_DIMENSIONS.has(normalized) ||
    normalized.endsWith('/flux-1-schnell')
  ) {
    return false;
  }
  return true;
}

export function cloudflareModelSupportsSeed(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (
    CLOUDFLARE_MODELS_WITHOUT_DIMENSIONS.has(normalized) ||
    normalized.endsWith('/flux-1-schnell')
  ) {
    return false;
  }
  return true;
}

export type SupportedAiAspectRatio =
  | '9:16'
  | '16:9'
  | '1:1'
  | '4:3'
  | '3:4'
  | '3:2'
  | '2:3';

const SUPPORTED_AI_ASPECT_RATIOS = new Set<SupportedAiAspectRatio>([
  '9:16',
  '16:9',
  '1:1',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
]);

function inferAspectRatioFromDimensions(
  width: number,
  height: number
): SupportedAiAspectRatio {
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 16 / 9) <= 0.16) return '16:9';
  if (Math.abs(ratio - 9 / 16) <= 0.12) return '9:16';
  if (Math.abs(ratio - 4 / 3) <= 0.12) return '4:3';
  if (Math.abs(ratio - 3 / 4) <= 0.12) return '3:4';
  if (Math.abs(ratio - 3 / 2) <= 0.12) return '3:2';
  if (Math.abs(ratio - 2 / 3) <= 0.12) return '2:3';
  if (Math.abs(ratio - 1) <= 0.12) return '1:1';
  return width > height ? '16:9' : '9:16';
}

function defaultDimsForAspectRatio(ratio: SupportedAiAspectRatio): {
  width: number;
  height: number;
} {
  switch (ratio) {
    case '16:9':
      return { width: 1920, height: 1080 };
    case '1:1':
      return { width: 1024, height: 1024 };
    case '4:3':
      return { width: 1200, height: 900 };
    case '3:4':
      return { width: 900, height: 1200 };
    case '3:2':
      return { width: 1200, height: 800 };
    case '2:3':
      return { width: 800, height: 1200 };
    case '9:16':
    default:
      return { width: 1080, height: 1920 };
  }
}

export function resolveAiProviderGeometry(options: {
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  maxWidth: number;
  maxHeight: number;
  minDim?: number;
  alignMultiple?: number;
  standardVertical?: { width: number; height: number };
  standardLandscape?: { width: number; height: number };
}): {
  aspectRatio: SupportedAiAspectRatio;
  orientation: 'portrait' | 'landscape';
  width: number;
  height: number;
  targetWidth: number;
  targetHeight: number;
} {
  const minDim = options.minDim ?? 256;
  const alignMultiple = options.alignMultiple ?? 1;
  const hasWidth =
    typeof options.width === 'number' && Number.isFinite(options.width) && options.width > 0;
  const hasHeight =
    typeof options.height === 'number' && Number.isFinite(options.height) && options.height > 0;

  const rawRatio = (options.aspectRatio || '').trim() as SupportedAiAspectRatio;
  const rawOrientation = (options.orientation || '').trim().toLowerCase();

  let aspectRatio: SupportedAiAspectRatio;
  if (SUPPORTED_AI_ASPECT_RATIOS.has(rawRatio)) {
    aspectRatio = rawRatio;
  } else if (rawOrientation === 'landscape') {
    aspectRatio = '16:9';
  } else if (rawOrientation === 'portrait') {
    aspectRatio = '9:16';
  } else if (hasWidth && hasHeight) {
    aspectRatio = inferAspectRatioFromDimensions(options.width!, options.height!);
  } else {
    aspectRatio = '9:16';
  }

  const orientation: 'portrait' | 'landscape' =
    aspectRatio === '16:9' || aspectRatio === '4:3' || aspectRatio === '3:2'
      ? 'landscape'
      : rawOrientation === 'landscape' && aspectRatio === '1:1'
        ? 'landscape'
        : 'portrait';

  const defaults = defaultDimsForAspectRatio(aspectRatio);
  const targetWidth = hasWidth ? Math.round(options.width!) : defaults.width;
  const targetHeight = hasHeight ? Math.round(options.height!) : defaults.height;

  const isStandard916 =
    aspectRatio === '9:16' &&
    ((!hasWidth && !hasHeight) || (targetWidth === 1080 && targetHeight === 1920));
  const isStandard169 =
    aspectRatio === '16:9' &&
    ((!hasWidth && !hasHeight) || (targetWidth === 1920 && targetHeight === 1080));

  if (isStandard916 && options.standardVertical) {
    return {
      aspectRatio,
      orientation: 'portrait',
      width: options.standardVertical.width,
      height: options.standardVertical.height,
      targetWidth: 1080,
      targetHeight: 1920,
    };
  }
  if (isStandard169 && options.standardLandscape) {
    return {
      aspectRatio,
      orientation: 'landscape',
      width: options.standardLandscape.width,
      height: options.standardLandscape.height,
      targetWidth: 1920,
      targetHeight: 1080,
    };
  }

  let scaledW = targetWidth;
  let scaledH = targetHeight;
  if (scaledW > options.maxWidth || scaledH > options.maxHeight) {
    const downScale = Math.min(options.maxWidth / scaledW, options.maxHeight / scaledH);
    scaledW = scaledW * downScale;
    scaledH = scaledH * downScale;
  }
  if (scaledW < minDim || scaledH < minDim) {
    const upScale = Math.max(minDim / Math.max(1, scaledW), minDim / Math.max(1, scaledH));
    scaledW = Math.min(options.maxWidth, scaledW * upScale);
    scaledH = Math.min(options.maxHeight, scaledH * upScale);
  }

  const snap = (val: number, maxVal: number) => {
    const stepped = Math.round(val / alignMultiple) * alignMultiple;
    return Math.min(
      Math.floor(maxVal / alignMultiple) * alignMultiple,
      Math.max(Math.ceil(minDim / alignMultiple) * alignMultiple, stepped)
    );
  };

  return {
    aspectRatio,
    orientation,
    width: snap(scaledW, options.maxWidth),
    height: snap(scaledH, options.maxHeight),
    targetWidth,
    targetHeight,
  };
}

export function buildCloudflareImagePayload(options: {
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  seed?: number;
}): Record<string, unknown> {
  const model = resolveCloudflareImageModel(options.model);
  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  const payload: Record<string, unknown> = { prompt };

  if (cloudflareModelSupportsDimensions(model)) {
    const resolved = resolveAiProviderGeometry({
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      maxWidth: 1344,
      maxHeight: 1920,
      minDim: 256,
    });
    payload.width = resolved.width;
    payload.height = resolved.height;
  }

  if (
    cloudflareModelSupportsSeed(model) &&
    typeof options.seed === 'number' &&
    Number.isFinite(options.seed)
  ) {
    payload.seed = Math.max(0, Math.floor(options.seed));
  }

  return payload;
}

export function isCloudflareAdditionalPropertiesError(
  status: number,
  errBody: string
): boolean {
  return (
    status === 400 &&
    /additional\s+or\s+unevaluated\s+properties/i.test(errBody)
  );
}

export function stripUnsupportedCloudflarePayloadFields(
  payload: Record<string, unknown>,
  errBody: string
): Record<string, unknown> | null {
  const nextPayload: Record<string, unknown> = { ...payload };
  let stripped = false;

  for (const field of CLOUDFLARE_OPTIONAL_ROOT_FIELDS) {
    if (!(field in nextPayload)) continue;
    const fieldPattern = new RegExp(`(?:/|\\b)${field}\\b`, 'i');
    if (fieldPattern.test(errBody)) {
      delete nextPayload[field];
      stripped = true;
    }
  }

  if (!stripped) {
    for (const field of CLOUDFLARE_OPTIONAL_ROOT_FIELDS) {
      if (field in nextPayload) {
        delete nextPayload[field];
        stripped = true;
      }
    }
  }

  return stripped ? nextPayload : null;
}

export async function decodeCloudflareImageResponse(
  res: Response,
  secrets: Array<string | undefined> = []
): Promise<
  | { ok: true; bytes: Buffer; ext: '.png' | '.jpg' | '.webp' }
  | { ok: false; error: string }
> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawBuffer = Buffer.from(await res.arrayBuffer());
  if (rawBuffer.length === 0) {
    return {
      ok: false,
      error: 'Flux image retourné par Cloudflare Workers AI invalide ou vide.',
    };
  }

  const looksLikeJson =
    contentType.includes('application/json') ||
    contentType.includes('+json') ||
    (!contentType.startsWith('image/') &&
      rawBuffer.subarray(0, 16).toString('utf8').trimStart().startsWith('{'));

  if (looksLikeJson) {
    let json: {
      success?: boolean;
      result?: { image?: string } | string;
      errors?: Array<{ message?: string }>;
    };
    try {
      json = JSON.parse(rawBuffer.toString('utf8')) as {
        success?: boolean;
        result?: { image?: string } | string;
        errors?: Array<{ message?: string }>;
      };
    } catch {
      return {
        ok: false,
        error: 'Réponse JSON Cloudflare Workers AI invalide.',
      };
    }

    if (json.success === false) {
      const msg = json.errors?.[0]?.message || 'Échec Cloudflare Workers AI.';
      return {
        ok: false,
        error: sanitizeMediaError(msg, secrets),
      };
    }

    const rawImage =
      typeof json.result === 'string'
        ? json.result
        : typeof json.result?.image === 'string'
          ? json.result.image
          : '';
    const cleanB64 = rawImage
      .replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
      .replace(/\s+/g, '');
    if (!cleanB64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanB64)) {
      return {
        ok: false,
        error: 'Réponse JSON Cloudflare Workers AI sans image.',
      };
    }

    const bytes = Buffer.from(cleanB64, 'base64');
    const ext = detectMagicRasterExtension(bytes);
    if (!ext || bytes.length === 0) {
      return {
        ok: false,
        error: 'Flux image retourné par Cloudflare Workers AI invalide ou vide.',
      };
    }
    return { ok: true, bytes, ext };
  }

  const ext = detectMagicRasterExtension(rawBuffer);
  if (!ext) {
    return {
      ok: false,
      error: 'Flux image retourné par Cloudflare Workers AI invalide ou vide.',
    };
  }
  return { ok: true, bytes: rawBuffer, ext };
}

async function readBoundedErrorText(res: Response, maxBytes = 64 * 1024): Promise<string> {
  try {
    if (!res.body) {
      const txt = await res.text();
      return txt.slice(0, maxBytes);
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const remaining = maxBytes - total;
          chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
          total += Math.min(value.byteLength, remaining);
        }
      }
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
  } catch {
    return '';
  }
}

export async function generateCloudflareAiImageServer(options: {
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  seed?: number;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
}): Promise<{ ok: boolean; configured?: boolean; item?: NormalizedMediaItem; error?: string }> {
  const { cloudflareAccountId, cloudflareApiToken } = resolveAiProviderKeys();
  if (!cloudflareAccountId || !cloudflareApiToken) {
    return {
      ok: false,
      configured: false,
      error:
        'Cloudflare Workers AI non configuré sur le serveur (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN requis).',
    };
  }
  if (!/^[a-zA-Z0-9_-]{6,128}$/.test(cloudflareAccountId)) {
    return {
      ok: false,
      configured: false,
      error: 'Format de CLOUDFLARE_ACCOUNT_ID invalide.',
    };
  }

  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return { ok: false, configured: true, error: 'Prompt vide.' };
  }

  const model = resolveCloudflareImageModel(options.model);
  const fetchFn = options.fetchImpl || fetch;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccountId}/ai/run/${model}`;

  const postCloudflare = (requestPayload: Record<string, unknown>) =>
    fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cloudflareApiToken}`,
        'Content-Type': 'application/json',
        Accept: 'image/png, image/jpeg, image/webp, application/json',
      },
      body: JSON.stringify(requestPayload),
      signal: AbortSignal.timeout(45_000),
    });

  try {
    let payload = buildCloudflareImagePayload({
      prompt,
      model,
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      seed: options.seed,
    });

    let res = await postCloudflare(payload);
    let errBody = '';
    for (let retry = 0; retry < 2 && !res.ok; retry++) {
      errBody = await readBoundedErrorText(res);
      if (!isCloudflareAdditionalPropertiesError(res.status, errBody)) {
        break;
      }
      const strippedPayload = stripUnsupportedCloudflarePayloadFields(payload, errBody);
      if (!strippedPayload) {
        break;
      }
      payload = strippedPayload;
      res = await postCloudflare(payload);
      errBody = '';
    }

    if (!res.ok) {
      if (!errBody) {
        errBody = await readBoundedErrorText(res);
      }
      return {
        ok: false,
        configured: true,
        error: sanitizeMediaError(
          `Cloudflare Workers AI HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`,
          [cloudflareAccountId, cloudflareApiToken]
        ),
      };
    }

    const decoded = await decodeCloudflareImageResponse(res, [
      cloudflareAccountId,
      cloudflareApiToken,
    ]);
    if (!decoded.ok) {
      return {
        ok: false,
        configured: true,
        error: decoded.error,
      };
    }

    const effectiveWidth = typeof payload.width === 'number' ? payload.width : undefined;
    const effectiveHeight = typeof payload.height === 'number' ? payload.height : undefined;
    const effectiveSeed = typeof payload.seed === 'number' ? payload.seed : undefined;

    const mediaId = `ai-cf-${crypto.randomUUID()}`;
    const saved = saveCachedAiImageBuffer({
      bytes: decoded.bytes,
      mediaId,
      ext: decoded.ext,
      mediaDir: options.mediaDir,
      promptSummary: prompt,
      generatorProvider: 'cloudflare-ai',
      width: effectiveWidth,
      height: effectiveHeight,
      seed: effectiveSeed,
    });

    const item: NormalizedMediaItem = {
      id: mediaId,
      mediaId,
      provider: 'generated',
      provenance: 'AI_RECONSTRUCTION',
      generatedByAi: true,
      visualStatus: 'pending_review',
      type: 'image',
      mediaType: 'image',
      url: saved.publicUrl,
      thumbnail: saved.publicUrl,
      author: 'Cloudflare Workers AI (FLUX)',
      ...(typeof effectiveWidth === 'number' ? { width: effectiveWidth } : {}),
      ...(typeof effectiveHeight === 'number' ? { height: effectiveHeight } : {}),
      license: 'AI Reconstruction (Cloudflare Workers AI · FLUX)',
      licenseUrl: '',
      source: 'Cloudflare Workers AI (FLUX)',
      sourceUrl: saved.publicUrl,
      attribution: 'ⓘ Reconstitution visuelle · Cloudflare Workers AI (FLUX)',
      editorialUseAllowed: true,
      title: `Reconstitution visuelle : ${prompt.slice(0, 72)}`,
      description: prompt,
      provenanceSidecarUrl: saved.sidecarUrl,
      imageSha256: saved.imageSha256,
      sidecarImageSha256: saved.imageSha256,
      promptSummary: prompt.slice(0, 500),
      aiGeneratorProvider: 'cloudflare-ai',
      ...(typeof effectiveSeed === 'number' ? { seed: effectiveSeed } : {}),
    };

    return { ok: true, configured: true, item };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      error: sanitizeMediaError(
        `Cloudflare Workers AI indisponible : ${err instanceof Error ? err.message : String(err)}`,
        [cloudflareAccountId, cloudflareApiToken]
      ),
    };
  }
}

export async function generatePollinationsImageServer(options: {
  prompt: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  seed?: number;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
}): Promise<{ ok: boolean; configured?: boolean; item?: NormalizedMediaItem; error?: string }> {
  const { pollinationsApiKey } = resolveAiProviderKeys();
  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return {
      ok: false,
      configured: Boolean(pollinationsApiKey),
      error: 'Prompt vide.',
    };
  }

  const resolvedGeo = resolveAiProviderGeometry({
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
    maxWidth: 1344,
    maxHeight: 1920,
    minDim: 256,
  });
  const width = resolvedGeo.width;
  const height = resolvedGeo.height;

  const fetchFn = options.fetchImpl || fetch;
  const seedParam =
    typeof options.seed === 'number' && Number.isFinite(options.seed)
      ? `&seed=${Math.max(0, Math.floor(options.seed))}`
      : '';
  const endpoint = `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=flux&width=${width}&height=${height}&nologo=true${seedParam}`;
  const headers: Record<string, string> = {
    Accept: 'image/png, image/jpeg, image/webp',
  };
  if (pollinationsApiKey) {
    headers.Authorization = `Bearer ${pollinationsApiKey}`;
  }

  try {
    const res = await fetchFn(endpoint, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(45_000),
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        configured: Boolean(pollinationsApiKey),
        error: `Redirection Pollinations refusée (HTTP ${res.status}).`,
      };
    }

    if (!res.ok) {
      const authHint =
        (res.status === 401 || res.status === 403) && !pollinationsApiKey
          ? 'Clé POLLINATIONS_API_KEY requise ou manquante sur le serveur.'
          : `Pollinations HTTP ${res.status}.`;
      return {
        ok: false,
        configured: Boolean(pollinationsApiKey),
        error: sanitizeMediaError(authHint, [pollinationsApiKey]),
      };
    }

    const contentType = res.headers.get('content-type') || '';
    const MAX_POLLINATIONS_BYTES = 16 * 1024 * 1024;
    const polLen = res.headers?.get('content-length');
    if (polLen && /^\d+$/.test(polLen.trim()) && Number(polLen.trim()) > MAX_POLLINATIONS_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        configured: Boolean(pollinationsApiKey),
        error: 'Image retournée par Pollinations trop volumineuse.',
      };
    }
    let bytes: Buffer;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_POLLINATIONS_BYTES) {
            await reader.cancel().catch(() => undefined);
            return {
              ok: false,
              configured: Boolean(pollinationsApiKey),
              error: 'Image retournée par Pollinations trop volumineuse.',
            };
          }
          chunks.push(value);
        }
        bytes = Buffer.concat(
          chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
          total
        );
      } finally {
        reader.releaseLock();
      }
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_POLLINATIONS_BYTES) {
        return {
          ok: false,
          configured: Boolean(pollinationsApiKey),
          error: 'Image retournée par Pollinations trop volumineuse.',
        };
      }
      bytes = Buffer.from(ab);
    }
    const ext = detectSafeRasterExtension(bytes, contentType);
    if (!ext || bytes.length === 0) {
      return {
        ok: false,
        configured: Boolean(pollinationsApiKey),
        error: 'Flux image retourné par Pollinations invalide ou vide.',
      };
    }

    const mediaId = `ai-pollinations-${crypto.randomUUID()}`;
    const saved = saveCachedAiImageBuffer({
      bytes,
      mediaId,
      ext,
      mediaDir: options.mediaDir,
      promptSummary: prompt,
      generatorProvider: 'pollinations',
      width,
      height,
      seed: options.seed,
    });

    const item: NormalizedMediaItem = {
      id: mediaId,
      mediaId,
      provider: 'generated',
      provenance: 'AI_RECONSTRUCTION',
      generatedByAi: true,
      visualStatus: 'pending_review',
      type: 'image',
      mediaType: 'image',
      url: saved.publicUrl,
      thumbnail: saved.publicUrl,
      author: 'Pollinations (FLUX)',
      width,
      height,
      license: 'AI Reconstruction (Pollinations · FLUX)',
      licenseUrl: '',
      source: 'Pollinations (FLUX)',
      sourceUrl: saved.publicUrl,
      attribution: 'ⓘ Reconstitution visuelle · Pollinations (FLUX)',
      editorialUseAllowed: true,
      title: `Reconstitution visuelle : ${prompt.slice(0, 72)}`,
      description: prompt,
      provenanceSidecarUrl: saved.sidecarUrl,
      imageSha256: saved.imageSha256,
      sidecarImageSha256: saved.imageSha256,
      promptSummary: prompt.slice(0, 500),
      aiGeneratorProvider: 'pollinations',
      ...(typeof options.seed === 'number' && Number.isFinite(options.seed)
        ? { seed: Math.max(0, Math.floor(options.seed)) }
        : {}),
    };

    return { ok: true, configured: Boolean(pollinationsApiKey), item };
  } catch (err) {
    return {
      ok: false,
      configured: Boolean(pollinationsApiKey),
      error: sanitizeMediaError(
        `Pollinations indisponible : ${err instanceof Error ? err.message : String(err)}`,
        [pollinationsApiKey]
      ),
    };
  }
}

export async function generateGoogleAiStudioImageServer(options: {
  prompt: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  seed?: number;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
}): Promise<{
  ok: boolean;
  configured?: boolean;
  statusCode?: number;
  item?: NormalizedMediaItem;
  error?: string;
}> {
  const { geminiApiKey } = resolveAiProviderKeys();
  if (!geminiApiKey) {
    return {
      ok: false,
      configured: false,
      statusCode: 503,
      error: 'Google AI Studio non configuré sur le serveur (GEMINI_API_KEY requis).',
    };
  }

  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return { ok: false, configured: true, statusCode: 400, error: 'Prompt vide.' };
  }

  const resolvedGeo = resolveAiProviderGeometry({
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
    maxWidth: 1920,
    maxHeight: 1920,
    minDim: 256,
  });
  const width = resolvedGeo.targetWidth;
  const height = resolvedGeo.targetHeight;

  const fetchFn = options.fetchImpl || fetch;
  const endpoint =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent';

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiApiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ['IMAGE'],
          imageConfig: {
            aspectRatio: resolvedGeo.aspectRatio,
          },
        },
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (res.status === 429) {
      return {
        ok: false,
        configured: true,
        statusCode: 429,
        error: sanitizeMediaError(
          'Quota Google AI Studio dépassé (HTTP 429). Réessayez plus tard ou sélectionnez un autre générateur.',
          [geminiApiKey]
        ),
      };
    }

    if (!res.ok) {
      const errBody = await readBoundedErrorText(res);
      return {
        ok: false,
        configured: true,
        statusCode: 503,
        error: sanitizeMediaError(
          `Google AI Studio HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`,
          [geminiApiKey]
        ),
      };
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { mimeType?: string; data?: string };
            inline_data?: { mime_type?: string; data?: string };
          }>;
        };
      }>;
      error?: { message?: string };
    };

    if (json.error?.message) {
      return {
        ok: false,
        configured: true,
        statusCode: 503,
        error: sanitizeMediaError(json.error.message, [geminiApiKey]),
      };
    }

    const parts = json.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find(
      (part) =>
        Boolean(part?.inlineData?.data && part.inlineData.data.trim()) ||
        Boolean(part?.inline_data?.data && part.inline_data.data.trim())
    );
    const rawBase64 = imgPart?.inlineData?.data || imgPart?.inline_data?.data || '';
    const mimeType =
      imgPart?.inlineData?.mimeType || imgPart?.inline_data?.mime_type || 'image/png';

    const cleanB64 = rawBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
    if (!cleanB64) {
      return {
        ok: false,
        configured: true,
        statusCode: 503,
        error: 'Réponse Google AI Studio sans image exploitable.',
      };
    }

    const bytes = Buffer.from(cleanB64, 'base64');
    const ext = detectSafeRasterExtension(bytes, mimeType);
    if (!ext || bytes.length === 0) {
      return {
        ok: false,
        configured: true,
        statusCode: 503,
        error: 'Flux image retourné par Google AI Studio invalide ou vide.',
      };
    }

    const mediaId = `ai-google-${crypto.randomUUID()}`;
    const saved = saveCachedAiImageBuffer({
      bytes,
      mediaId,
      ext,
      mediaDir: options.mediaDir,
      promptSummary: prompt,
      generatorProvider: 'google-ai-studio',
      width,
      height,
      seed: options.seed,
    });

    const item: NormalizedMediaItem = {
      id: mediaId,
      mediaId,
      provider: 'generated',
      provenance: 'AI_RECONSTRUCTION',
      generatedByAi: true,
      visualStatus: 'pending_review',
      type: 'image',
      mediaType: 'image',
      url: saved.publicUrl,
      thumbnail: saved.publicUrl,
      author: 'Google AI Studio (Gemini 2.5 Flash Image)',
      width,
      height,
      license: 'AI Reconstruction (Google AI Studio · Gemini 2.5 Flash Image)',
      licenseUrl: '',
      source: 'Google AI Studio',
      sourceUrl: saved.publicUrl,
      attribution: 'ⓘ Reconstitution visuelle · Google AI Studio',
      editorialUseAllowed: true,
      title: `Reconstitution visuelle : ${prompt.slice(0, 72)}`,
      description: prompt,
      provenanceSidecarUrl: saved.sidecarUrl,
      imageSha256: saved.imageSha256,
      sidecarImageSha256: saved.imageSha256,
      promptSummary: prompt.slice(0, 500),
      aiGeneratorProvider: 'google-ai-studio',
      ...(typeof options.seed === 'number' && Number.isFinite(options.seed)
        ? { seed: Math.max(0, Math.floor(options.seed)) }
        : {}),
    };

    return { ok: true, configured: true, item };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      statusCode: 503,
      error: sanitizeMediaError(
        `Google AI Studio indisponible : ${err instanceof Error ? err.message : String(err)}`,
        [geminiApiKey]
      ),
    };
  }
}

export function validateAzureMaiEndpoint(rawEndpoint?: string): URL {
  const candidate = (rawEndpoint || '').trim();
  if (!candidate) {
    throw new Error('AZURE_MAI_ENDPOINT non configuré sur le serveur.');
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Format d'URL AZURE_MAI_ENDPOINT invalide.");
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('AZURE_MAI_ENDPOINT doit utiliser le protocole HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Authentification intégrée dans AZURE_MAI_ENDPOINT interdite.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Port personnalisé non autorisé pour AZURE_MAI_ENDPOINT.');
  }
  const cleanHost = parsed.hostname.replace(/\.$/, '').toLowerCase();
  const safeHostRe = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.services\.ai\.azure\.com$/;
  if (!cleanHost.endsWith('.services.ai.azure.com') || !safeHostRe.test(cleanHost)) {
    throw new Error(
      'AZURE_MAI_ENDPOINT doit être un domaine https://*.services.ai.azure.com valide.'
    );
  }
  return new URL(`https://${cleanHost}`);
}

export function buildAzureMaiImagePayload(options: {
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
}): { model: string; prompt: string; width: number; height: number } {
  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  const model = options.model?.trim() || resolveAiProviderKeys().azureMaiModel;
  const resolvedGeo = resolveAiProviderGeometry({
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
    maxWidth: 1536,
    maxHeight: 1536,
    minDim: 256,
    alignMultiple: 8,
    standardVertical: { width: 768, height: 1344 },
    standardLandscape: { width: 1280, height: 720 },
  });
  return {
    model,
    prompt,
    width: resolvedGeo.width,
    height: resolvedGeo.height,
  };
}

export async function decodeAzureMaiImageResponse(
  res: Response,
  secrets: Array<string | undefined> = []
): Promise<
  | { ok: true; bytes: Buffer; ext: '.png' | '.jpg' | '.webp' }
  | { ok: false; error: string }
> {
  let json: {
    data?: Array<{ b64_json?: string; url?: string }>;
    b64_json?: string;
    error?: { message?: string };
  };
  try {
    json = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
      b64_json?: string;
      error?: { message?: string };
    };
  } catch {
    return {
      ok: false,
      error: 'Réponse JSON Microsoft Foundry (MAI-Image) invalide.',
    };
  }

  if (json?.error?.message) {
    return {
      ok: false,
      error: sanitizeMediaError(json.error.message, secrets),
    };
  }

  const rawBase64 = json?.data?.[0]?.b64_json || json?.b64_json || '';
  const cleanB64 = rawBase64
    .replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!cleanB64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanB64)) {
    return {
      ok: false,
      error: 'Réponse Microsoft Foundry sans champ b64_json exploitable.',
    };
  }

  const bytes = Buffer.from(cleanB64, 'base64');
  const ext = detectMagicRasterExtension(bytes);
  if (!ext || bytes.length === 0) {
    return {
      ok: false,
      error: 'Flux image b64_json retourné par Microsoft Foundry invalide ou vide.',
    };
  }
  return { ok: true, bytes, ext };
}

export async function generateAzureMaiImageServer(options: {
  prompt: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  seed?: number;
  model?: string;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
}): Promise<{
  ok: boolean;
  configured?: boolean;
  statusCode?: number;
  item?: NormalizedMediaItem;
  error?: string;
}> {
  const { azureMaiEndpoint, azureMaiApiKey, azureMaiModel } = resolveAiProviderKeys();
  if (!azureMaiEndpoint || !azureMaiApiKey) {
    return {
      ok: false,
      configured: false,
      statusCode: 503,
      error:
        'Microsoft Foundry non configuré sur le serveur (AZURE_MAI_ENDPOINT / AZURE_MAI_API_KEY requis).',
    };
  }

  let validatedOrigin: URL;
  try {
    validatedOrigin = validateAzureMaiEndpoint(azureMaiEndpoint);
  } catch (err) {
    return {
      ok: false,
      configured: false,
      statusCode: 400,
      error: err instanceof Error ? err.message : 'AZURE_MAI_ENDPOINT invalide.',
    };
  }

  const prompt = options.prompt.replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return { ok: false, configured: true, statusCode: 400, error: 'Prompt vide.' };
  }

  const activeModel = options.model?.trim() || azureMaiModel || DEFAULT_AZURE_MAI_MODEL;
  const payload = buildAzureMaiImagePayload({
    prompt,
    model: activeModel,
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
  });

  const fetchFn = options.fetchImpl || fetch;
  const endpoint = `${validatedOrigin.origin}/mai/v1/images/generations`;

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': azureMaiApiKey,
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    });

    if (res.status === 429) {
      return {
        ok: false,
        configured: true,
        statusCode: 429,
        error: sanitizeMediaError(
          'Quota Microsoft Foundry dépassé (HTTP 429). Réessayez plus tard ou sélectionnez un autre générateur.',
          [azureMaiApiKey, azureMaiEndpoint]
        ),
      };
    }

    if (!res.ok) {
      const errBody = await readBoundedErrorText(res);
      return {
        ok: false,
        configured: true,
        statusCode: res.status === 400 ? 400 : 503,
        error: sanitizeMediaError(
          `Microsoft Foundry HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`,
          [azureMaiApiKey, azureMaiEndpoint]
        ),
      };
    }

    const decoded = await decodeAzureMaiImageResponse(res, [azureMaiApiKey, azureMaiEndpoint]);
    if (!decoded.ok) {
      return {
        ok: false,
        configured: true,
        statusCode: 503,
        error: decoded.error,
      };
    }

    const mediaId = `ai-azure-${crypto.randomUUID()}`;
    const saved = saveCachedAiImageBuffer({
      bytes: decoded.bytes,
      mediaId,
      ext: decoded.ext,
      mediaDir: options.mediaDir,
      promptSummary: prompt,
      generatorProvider: 'azure_mai',
      width: payload.width,
      height: payload.height,
      seed: options.seed,
    });

    const item: NormalizedMediaItem = {
      id: mediaId,
      mediaId,
      provider: 'generated',
      provenance: 'AI_RECONSTRUCTION',
      generatedByAi: true,
      visualStatus: 'pending_review',
      type: 'image',
      mediaType: 'image',
      url: saved.publicUrl,
      thumbnail: saved.publicUrl,
      author: `Microsoft Foundry (${activeModel})`,
      width: payload.width,
      height: payload.height,
      license: `AI Reconstruction (Microsoft Foundry · ${activeModel})`,
      licenseUrl: '',
      source: `Microsoft Foundry (${activeModel})`,
      sourceUrl: saved.publicUrl,
      attribution: `ⓘ Reconstitution visuelle · Microsoft Foundry (${activeModel})`,
      editorialUseAllowed: true,
      title: `Reconstitution visuelle : ${prompt.slice(0, 72)}`,
      description: prompt,
      provenanceSidecarUrl: saved.sidecarUrl,
      imageSha256: saved.imageSha256,
      sidecarImageSha256: saved.imageSha256,
      promptSummary: prompt.slice(0, 500),
      aiGeneratorProvider: 'azure_mai',
      ...(typeof options.seed === 'number' && Number.isFinite(options.seed)
        ? { seed: Math.max(0, Math.floor(options.seed)) }
        : {}),
    };

    return { ok: true, configured: true, item };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      statusCode: 503,
      error: sanitizeMediaError(
        `Microsoft Foundry indisponible : ${err instanceof Error ? err.message : String(err)}`,
        [azureMaiApiKey, azureMaiEndpoint]
      ),
    };
  }
}

export async function generateAiImageServer(options: {
  provider?: AiGeneratorId;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  orientation?: string;
  steps?: number;
  seed?: number;
  checkpoint?: string;
  fetchImpl?: typeof fetch;
  mediaDir?: string;
}): Promise<{
  ok: boolean;
  configured?: boolean;
  statusCode?: number;
  item?: NormalizedMediaItem;
  error?: string;
}> {
  const provider: AiGeneratorId = options.provider || 'comfyui';
  if (provider === 'cloudflare-ai') {
    return generateCloudflareAiImageServer({
      prompt: options.prompt,
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      seed: options.seed,
      fetchImpl: options.fetchImpl,
      mediaDir: options.mediaDir,
    });
  }
  if (provider === 'pollinations') {
    return generatePollinationsImageServer({
      prompt: options.prompt,
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      seed: options.seed,
      fetchImpl: options.fetchImpl,
      mediaDir: options.mediaDir,
    });
  }
  if (provider === 'google-ai-studio') {
    return generateGoogleAiStudioImageServer({
      prompt: options.prompt,
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      seed: options.seed,
      fetchImpl: options.fetchImpl,
      mediaDir: options.mediaDir,
    });
  }
  if (provider === 'azure_mai') {
    return generateAzureMaiImageServer({
      prompt: options.prompt,
      width: options.width,
      height: options.height,
      aspectRatio: options.aspectRatio,
      orientation: options.orientation,
      seed: options.seed,
      fetchImpl: options.fetchImpl,
      mediaDir: options.mediaDir,
    });
  }
  return generateComfyUiImageServer({
    prompt: options.prompt,
    negativePrompt: options.negativePrompt,
    width: options.width,
    height: options.height,
    aspectRatio: options.aspectRatio,
    orientation: options.orientation,
    steps: options.steps,
    seed: options.seed,
    checkpoint: options.checkpoint,
    fetchImpl: options.fetchImpl,
    mediaDir: options.mediaDir,
  });
}
