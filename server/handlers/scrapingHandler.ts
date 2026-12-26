import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import Parser from 'rss-parser';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFiles } from '../env.ts';
import {
  SafeFetchError,
  type DnsLookupFn,
  type SafeFetchResponse,
  BLOCKED_INGESTION_HOSTNAMES,
  fetchWithValidatedRedirects,
  isBlockedIngestionUrl,
  isUrlForbidden,
  validateOutboundUrl,
} from '../safeFetch.ts';

export {
  BLOCKED_INGESTION_HOSTNAMES,
  fetchWithValidatedRedirects,
  isBlockedIngestionUrl,
  isUrlForbidden,
  validateOutboundUrl,
};
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import type { SourceAccessStatus, SourceTier } from '../../src/types/index.ts';
import {
  analyzeClusterIndependence,
  classifySourceTier,
  detectPaywallSignals,
  detectWireSyndication,
  isAggregatorSource,
  normalizeCanonicalPublisher,
  selectPreferredClusterArticle,
} from '../../src/lib/sourceIntelligence.ts';
import { stripPrHype } from './newsHandler.ts';

const HIDDEN_STYLE_RE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i;

/**
 * Cleans structural chrome and hidden elements from untrusted HTML before extracting
 * visible article paragraphs, applying stripPrHype while preserving numbers, quotes,
 * and factual attribution.
 */
export function extractCleanDomParagraphs(html: string): string[] {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  for (const el of Array.from(
    doc.querySelectorAll(
      'script, style, noscript, iframe, svg, nav, header, footer, aside, .ad, .ads, .advertisement, .cookie-banner, .social-share, .share-buttons, .newsletter, .subscription-box'
    )
  )) {
    el.remove();
  }

  // Strip explicitly hidden DOM nodes without removing valid visible elements
  // (e.g., aria-hidden="false" or style="display: block").
  for (const el of Array.from(doc.querySelectorAll('[hidden]'))) {
    el.remove();
  }
  for (const el of Array.from(doc.querySelectorAll('[aria-hidden]'))) {
    const val = (el.getAttribute('aria-hidden') || '').trim().toLowerCase();
    if (val === 'true') {
      el.remove();
    }
  }
  for (const el of Array.from(doc.querySelectorAll('[style]'))) {
    const styleAttr = el.getAttribute('style') || '';
    if (HIDDEN_STYLE_RE.test(styleAttr)) {
      el.remove();
    }
  }

  const domParagraphs: string[] = [];
  const isBoilerplate = (text: string) => {
    const lower = text.toLowerCase();
    return (
      lower.includes('cookie') ||
      lower.includes('droits réservés') ||
      lower.includes('abonn') ||
      lower.includes('newsletter') ||
      lower.includes('accepter et continuer') ||
      lower.includes('politique de confidentialité')
    );
  };

  const articleContainers = [
    'article',
    'main',
    '[role="main"]',
    '.article-body',
    '.story-body',
    '.post-content',
    '.content-body',
    '#article-body',
    '.entry-content',
  ];

  for (const selector of articleContainers) {
    const containers = Array.from(doc.querySelectorAll(selector));
    if (containers.length > 0) {
      for (const container of containers) {
        for (const el of Array.from(container.querySelectorAll('p'))) {
          const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
          const text = stripPrHype(rawText);
          if (text.length > 25 && !isBoilerplate(text) && !domParagraphs.includes(text)) {
            domParagraphs.push(text);
          }
        }
      }
      if (domParagraphs.join('\n\n').length >= 200) break;
    }
  }

  return domParagraphs;
}

export const NEWS_CATEGORIES = [
  'france',
  'europe',
  'international',
  'economie',
  'technologie',
  'societe',
] as const;

export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export function normalizeNewsCategory(raw?: string | null): NewsCategory {
  if (!raw) return 'france';
  const normalized = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (normalized === 'monde') return 'international';
  if ((NEWS_CATEGORIES as readonly string[]).includes(normalized)) {
    return normalized as NewsCategory;
  }
  return 'france';
}

export interface NewsSourceConfig {
  id: string;
  name: string;
  url: string;
  region: NewsCategory | 'monde';
  category?: NewsCategory;
  sourceTier?: SourceTier;
  enabled: boolean;
  notes?: string;
  custom?: boolean;
}

export type BroadcastNewsCategory =
  | 'France'
  | 'Europe'
  | 'International'
  | 'Économie'
  | 'À ne pas manquer';

export type NewsSourceProvider = 'rss' | 'worldnews' | 'mediastack';

export interface WorldNewsQuotaStatus {
  configured: boolean;
  quotaUsed: number | null;
  quotaLeft: number | null;
  quotaRequest: number | null;
  exhausted: boolean;
  updatedAt: string | null;
}

export interface MediastackQuotaStatus {
  configured: boolean;
  month: string;
  requestsUsed: number;
  monthlyLimit: number;
  requestsRemaining: number;
  exhausted: boolean;
  delayedNotice: string;
  updatedAt: string | null;
}

export interface ClusterArticle {
  id?: string;
  title: string;
  link: string;
  source: string;
  sourceId?: string;
  sourceProvider?: NewsSourceProvider;
  pubDate: string;
  eventDate?: string;
  category?: NewsCategory;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  isSyndicated?: boolean;
}

export interface RawNewsItem {
  id: string;
  title: string;
  link: string;
  pubDate: string;
  eventDate?: string;
  source: string;
  sourceId: string;
  sourceProvider?: NewsSourceProvider;
  region: NewsCategory;
  category?: NewsCategory;
  broadcastCategory?: BroadcastNewsCategory;
  contentSnippet?: string;
  description?: string;
  text?: string;
  summary?: string;
  authors?: string[];
  publish_date?: string;
  source_country?: string;
  image?: string;
  licenseValidated?: false;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
}

export interface NewsGroupItem {
  id: string;
  title: string;
  link: string;
  source: string;
  sourceId: string;
  sourceProvider?: NewsSourceProvider;
  pubDate: string;
  eventDate?: string;
  region: NewsCategory;
  category: NewsCategory;
  broadcastCategory?: BroadcastNewsCategory;
  contentSnippet?: string;
  description?: string;
  text?: string;
  summary?: string;
  authors?: string[];
  publish_date?: string;
  source_country?: string;
  image?: string;
  licenseValidated?: false;
  relatedSources: string[];
  sourceCount: number;
  clusterArticles: ClusterArticle[];
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  independentSourceCount?: number;
  independenceScore?: number;
  hasOfficialSource?: boolean;
  wireEchoCount?: number;
}

export function extractEventDateHint(text: string): string | undefined {
  if (!text) return undefined;
  const monthDateMatch = text.match(
    /\b(\d{1,2}(?:er)?\s+(?:janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)(?:\s+20\d{2})?)\b/i
  );
  if (monthDateMatch) return monthDateMatch[1];

  const numericDateMatch = text.match(/\b(\d{2}\/\d{2}\/20\d{2})\b/);
  if (numericDateMatch) return numericDateMatch[1];

  return undefined;
}

function isAggregatorUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'news.google.com' || host.endsWith('.news.google.com');
  } catch {
    return false;
  }
}

function normalizeTitleTokens(t: string): string[] {
  const stopwords = new Set([
    'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'en', 'a', 'au', 'aux',
    'par', 'pour', 'sur', 'dans', 'avec', 'et', 'ou', 'ce', 'cette', 'ces', 'est',
    'sont', 'direct', 'live', 'video', 'info', 'fil', 'actualite', 'france', 'alerte',
    'apres', 'selon', 'vers', 'contre', 'entre', 'sans', 'sous', 'chez',
  ]);
  return t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopwords.has(w));
}

function computeTokenSimilarity(tokens1: string[], tokens2: string[]): number {
  if (!tokens1.length || !tokens2.length) return 0;
  const set1 = new Set(tokens1);
  const set2 = new Set(tokens2);
  let intersection = 0;
  for (const t of set1) {
    if (set2.has(t)) intersection++;
  }
  return intersection / Math.min(set1.size, set2.size);
}

export function groupSimilarNews(rawItems: RawNewsItem[], threshold = 0.4): NewsGroupItem[] {
  const groups: {
    representative: RawNewsItem;
    clusterArticles: ClusterArticle[];
    tokens: string[];
  }[] = [];

  for (const item of rawItems) {
    const normalizedCategory = normalizeNewsCategory(item.category || item.region);
    const canonicalPublisher =
      item.canonicalPublisher ||
      normalizeCanonicalPublisher(item.source, item.link, item.sourceId);
    const sourceTier =
      item.sourceTier ||
      classifySourceTier({
        sourceName: item.source,
        link: item.link,
        sourceId: item.sourceId,
        sourceProvider: item.sourceProvider,
      });
    const wireSignal = detectWireSyndication(`${item.title} ${item.contentSnippet || ''}`);
    const paywallSignal = detectPaywallSignals({
      status: 200,
      extractedText: item.text || item.contentSnippet || item.title,
      url: item.link,
    });
    const isPaywalled = Boolean(item.isPaywalled || paywallSignal.isPaywalled);
    const accessStatus: SourceAccessStatus =
      item.accessStatus ||
      (isPaywalled
        ? 'paywalled'
        : sourceTier === 'official'
          ? 'official'
          : (item.text || '').trim().length >= 250 || item.sourceProvider === 'worldnews'
            ? 'api_fulltext'
            : 'partial_rss');

    const normalizedItem: RawNewsItem = {
      ...item,
      region: normalizedCategory,
      category: normalizedCategory,
      eventDate: item.eventDate || extractEventDateHint(item.title),
      canonicalPublisher,
      sourceTier,
      accessStatus,
      isPaywalled,
    };
    const tokens = normalizeTitleTokens(normalizedItem.title);
    let matchedGroup: (typeof groups)[0] | null = null;

    for (const g of groups) {
      if (normalizedItem.link && g.clusterArticles.some((a) => a.link === normalizedItem.link)) {
        matchedGroup = g;
        break;
      }
      const sim = computeTokenSimilarity(tokens, g.tokens);
      if (sim >= threshold) {
        matchedGroup = g;
        break;
      }
    }

    const clusterEntry: ClusterArticle = {
      id: normalizedItem.id,
      title: normalizedItem.title,
      link: normalizedItem.link,
      source: normalizedItem.source,
      sourceId: normalizedItem.sourceId,
      sourceProvider: normalizedItem.sourceProvider || 'rss',
      pubDate: normalizedItem.pubDate,
      eventDate: normalizedItem.eventDate,
      category: normalizedCategory,
      accessStatus,
      isPaywalled,
      canonicalPublisher,
      sourceTier,
      isSyndicated: wireSignal.isWireEcho,
    };

    if (matchedGroup) {
      const alreadyIncluded = matchedGroup.clusterArticles.some(
        (existing) => existing.link === clusterEntry.link && existing.sourceId === clusterEntry.sourceId
      );
      if (!alreadyIncluded) {
        matchedGroup.clusterArticles.push(clusterEntry);
      }
      const repHasFullText = (matchedGroup.representative.text || '').trim().length >= 250;
      const incomingHasFullText = (normalizedItem.text || '').trim().length >= 250;
      const repIsAgg =
        isAggregatorUrl(matchedGroup.representative.link) ||
        isAggregatorSource(matchedGroup.representative.source, matchedGroup.representative.link);
      const incomingIsAgg =
        isAggregatorUrl(normalizedItem.link) ||
        isAggregatorSource(normalizedItem.source, normalizedItem.link);
      const repIsPaywalled = Boolean(matchedGroup.representative.isPaywalled);

      if ((repIsAgg && !incomingIsAgg) || (repIsPaywalled && !isPaywalled && !incomingIsAgg)) {
        const preservedFullText = repHasFullText && !incomingHasFullText ? matchedGroup.representative : null;
        matchedGroup.representative = {
          ...normalizedItem,
          ...(preservedFullText
            ? {
                text: preservedFullText.text,
                summary: normalizedItem.summary || preservedFullText.summary,
                image: normalizedItem.image || preservedFullText.image,
                licenseValidated:
                  normalizedItem.image || preservedFullText.image ? false : undefined,
              }
            : {}),
        };
      } else {
        if (!matchedGroup.representative.eventDate && normalizedItem.eventDate) {
          matchedGroup.representative.eventDate = normalizedItem.eventDate;
        }
        if (!repHasFullText && incomingHasFullText) {
          matchedGroup.representative = {
            ...matchedGroup.representative,
            text: normalizedItem.text,
            summary: normalizedItem.summary || matchedGroup.representative.summary,
            authors: normalizedItem.authors?.length
              ? normalizedItem.authors
              : matchedGroup.representative.authors,
            publish_date: normalizedItem.publish_date || matchedGroup.representative.publish_date,
            source_country:
              normalizedItem.source_country || matchedGroup.representative.source_country,
            image: normalizedItem.image || matchedGroup.representative.image,
            licenseValidated:
              normalizedItem.image || matchedGroup.representative.image ? false : undefined,
            broadcastCategory:
              normalizedItem.broadcastCategory || matchedGroup.representative.broadcastCategory,
            sourceProvider:
              normalizedItem.sourceProvider || matchedGroup.representative.sourceProvider,
          };
        } else {
          if (!matchedGroup.representative.summary && normalizedItem.summary) {
            matchedGroup.representative.summary = normalizedItem.summary;
          }
          if (!matchedGroup.representative.authors?.length && normalizedItem.authors?.length) {
            matchedGroup.representative.authors = normalizedItem.authors;
          }
          if (!matchedGroup.representative.image && normalizedItem.image) {
            matchedGroup.representative.image = normalizedItem.image;
            matchedGroup.representative.licenseValidated = false;
          }
          if (
            !matchedGroup.representative.broadcastCategory &&
            normalizedItem.broadcastCategory
          ) {
            matchedGroup.representative.broadcastCategory = normalizedItem.broadcastCategory;
          }
        }
      }
    } else {
      groups.push({
        representative: { ...normalizedItem },
        clusterArticles: [clusterEntry],
        tokens,
      });
    }
  }

  return groups.map((g, idx) => {
    let rep = g.representative;
    const preferred = selectPreferredClusterArticle(g.clusterArticles);
    if (
      preferred &&
      preferred.link &&
      preferred.link !== rep.link &&
      (isAggregatorSource(rep.source, rep.link) || rep.isPaywalled) &&
      !preferred.isPaywalled &&
      preferred.sourceTier !== 'aggregator'
    ) {
      rep = {
        ...rep,
        title: preferred.title || rep.title,
        link: preferred.link,
        source: preferred.source,
        sourceId: preferred.sourceId || rep.sourceId,
        canonicalPublisher: preferred.canonicalPublisher,
        sourceTier: preferred.sourceTier,
        accessStatus: preferred.accessStatus,
        isPaywalled: preferred.isPaywalled,
      };
    }

    const repCat = normalizeNewsCategory(rep.category || rep.region);
    const uniqueSources = Array.from(
      new Set(g.clusterArticles.map((a) => a.source).filter(Boolean))
    );
    const related = uniqueSources.filter((s) => s !== rep.source);
    const analysis = analyzeClusterIndependence(g.clusterArticles, rep);

    return {
      id: `group-${idx + 1}-${rep.id.slice(0, 12)}`,
      title: rep.title,
      link: rep.link,
      source: rep.source,
      sourceId: rep.sourceId,
      sourceProvider: rep.sourceProvider || 'rss',
      pubDate: rep.pubDate,
      eventDate: rep.eventDate || g.clusterArticles.find((a) => a.eventDate)?.eventDate,
      region: repCat,
      category: repCat,
      ...(rep.broadcastCategory ? { broadcastCategory: rep.broadcastCategory } : {}),
      contentSnippet: rep.contentSnippet,
      description: rep.description,
      ...(rep.text ? { text: rep.text } : {}),
      ...(rep.summary ? { summary: rep.summary } : {}),
      ...(rep.authors?.length ? { authors: rep.authors } : {}),
      ...(rep.publish_date ? { publish_date: rep.publish_date } : {}),
      ...(rep.source_country ? { source_country: rep.source_country } : {}),
      ...(rep.image ? { image: rep.image, licenseValidated: false as const } : {}),
      relatedSources: related,
      sourceCount: Math.max(1, uniqueSources.length),
      clusterArticles: g.clusterArticles,
      accessStatus: analysis.accessStatus,
      isPaywalled: analysis.isPaywalled,
      canonicalPublisher: analysis.canonicalPublisher,
      sourceTier: analysis.sourceTier,
      independentSourceCount: analysis.independentSourceCount,
      independenceScore: analysis.independenceScore,
      hasOfficialSource: analysis.hasOfficialSource,
      wireEchoCount: analysis.wireEchoCount,
    };
  });
}

export function getCustomSourcesFilePath(): string {
  return process.env.NEWS_CUSTOM_SOURCES_FILE
    ? path.resolve(process.env.NEWS_CUSTOM_SOURCES_FILE)
    : path.resolve(process.cwd(), 'data/custom-sources.json');
}

export function loadCustomSources(filePath = getCustomSourcesFilePath()): NewsSourceConfig[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.url === 'string' && typeof item.name === 'string')
      .map((item) => {
        const category = normalizeNewsCategory(item.category || item.region);
        return {
          ...item,
          region: category,
          category,
          custom: true,
          enabled: item.enabled !== false,
        };
      });
  } catch (err) {
    console.warn('[NewsSources] Error reading custom-sources.json:', err);
    return [];
  }
}

export function saveCustomSource(
  newSource: NewsSourceConfig,
  filePath = getCustomSourcesFilePath()
): NewsSourceConfig[] {
  const existing = loadCustomSources(filePath);
  const category = normalizeNewsCategory(newSource.category || newSource.region);
  const normalizedSource: NewsSourceConfig = {
    ...newSource,
    region: category,
    category,
    custom: true,
    enabled: newSource.enabled !== false,
  };
  const filtered = existing.filter(
    (s) => s.url !== normalizedSource.url && s.id !== normalizedSource.id
  );
  const updated = [...filtered, normalizedSource];
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(updated, null, 2), 'utf-8');
  return updated;
}

const CUSTOM_SOURCE_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

export function normalizeCustomSourceUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${cleanPath}${parsed.search}`;
  } catch {
    return null;
  }
}

function isValidSourceId(rawId: unknown): rawId is string {
  return typeof rawId === 'string' && CUSTOM_SOURCE_ID_RE.test(rawId.trim());
}

function matchesSourceIdentifier(
  source: NewsSourceConfig,
  targetId?: string,
  targetNormalizedUrl?: string | null
): boolean {
  if (targetId && source.id === targetId) return true;
  if (targetNormalizedUrl) {
    const srcNorm = normalizeCustomSourceUrl(source.url);
    if (srcNorm && srcNorm === targetNormalizedUrl) return true;
  }
  return false;
}

export function deleteCustomSource(
  target: { id?: string; url?: string },
  filePath = getCustomSourcesFilePath()
): {
  deleted: NewsSourceConfig | null;
  remaining: NewsSourceConfig[];
  builtinConflict: boolean;
} {
  const targetId = target.id?.trim() || undefined;
  const targetNormalizedUrl = target.url ? normalizeCustomSourceUrl(target.url) : null;
  const existing = loadCustomSources(filePath);
  const idx = existing.findIndex((s) =>
    matchesSourceIdentifier(s, targetId, targetNormalizedUrl)
  );
  if (idx === -1) {
    const builtInSources = loadConfiguredSources(filePath).filter((s) => !s.custom);
    const matchesBuiltIn = builtInSources.some((s) =>
      matchesSourceIdentifier(s, targetId, targetNormalizedUrl)
    );
    return {
      deleted: null,
      remaining: existing,
      builtinConflict: matchesBuiltIn,
    };
  }
  const [deleted] = existing.splice(idx, 1);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(existing, null, 2), 'utf-8');
  return {
    deleted,
    remaining: existing,
    builtinConflict: false,
  };
}

export function updateCustomSourceEnabled(
  target: { id?: string; url?: string; enabled: boolean },
  filePath = getCustomSourcesFilePath()
): {
  updated: NewsSourceConfig | null;
  sources: NewsSourceConfig[];
  builtinConflict: boolean;
} {
  const targetId = target.id?.trim() || undefined;
  const targetNormalizedUrl = target.url ? normalizeCustomSourceUrl(target.url) : null;
  const existing = loadCustomSources(filePath);
  const idx = existing.findIndex((s) =>
    matchesSourceIdentifier(s, targetId, targetNormalizedUrl)
  );
  if (idx === -1) {
    const builtInSources = loadConfiguredSources(filePath).filter((s) => !s.custom);
    const matchesBuiltIn = builtInSources.some((s) =>
      matchesSourceIdentifier(s, targetId, targetNormalizedUrl)
    );
    return {
      updated: null,
      sources: existing,
      builtinConflict: matchesBuiltIn,
    };
  }
  const nextSource: NewsSourceConfig = {
    ...existing[idx],
    custom: true,
    enabled: Boolean(target.enabled),
  };
  existing[idx] = nextSource;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(existing, null, 2), 'utf-8');
  return {
    updated: nextSource,
    sources: existing,
    builtinConflict: false,
  };
}

let rssTrendingCache: {
  data: {
    rawItems: RawNewsItem[];
    sources: Array<{
      id: string;
      name: string;
      region: string;
      category: NewsCategory;
      ok: boolean;
      count: number;
      error?: string;
    }>;
    cachedAt: string;
  };
  timestamp: number;
} | null = null;
const CACHE_DURATION_MS = 15 * 60 * 1000;

const WORLD_NEWS_BASE_URL = 'https://api.worldnewsapi.com';
const WORLD_NEWS_CACHE_TTL_MS = 45 * 60 * 1000;
const WORLD_NEWS_MIN_INTERVAL_MS = 1100;

const EUROPEAN_NEIGHBOR_COUNTRIES = new Set([
  'be', 'ch', 'de', 'es', 'it', 'gb', 'uk', 'nl', 'pt', 'pl',
  'se', 'dk', 'fi', 'at', 'ie', 'gr', 'eu', 'lu', 'cz', 'ro', 'hu', 'no',
]);

// World News 402 is a daily-quota signal, not a permanent state: after this
// cooldown the handler probes again instead of requiring a server restart.
export const WORLD_NEWS_EXHAUSTED_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_PROVIDER_CACHE_ENTRIES = 256;

let worldNewsQuotaState: {
  quotaUsed: number | null;
  quotaLeft: number | null;
  quotaRequest: number | null;
  exhausted: boolean;
  exhaustedAt: number | null;
  updatedAt: string | null;
} = {
  quotaUsed: null,
  quotaLeft: null,
  quotaRequest: null,
  exhausted: false,
  exhaustedAt: null,
  updatedAt: null,
};

/** True while the World News quota is exhausted; auto-clears after the cooldown. */
function isWorldNewsQuotaExhausted(nowMs: number = Date.now()): boolean {
  if (!worldNewsQuotaState.exhausted) return false;
  if (
    worldNewsQuotaState.exhaustedAt !== null &&
    nowMs - worldNewsQuotaState.exhaustedAt >= WORLD_NEWS_EXHAUSTED_COOLDOWN_MS
  ) {
    worldNewsQuotaState = {
      ...worldNewsQuotaState,
      exhausted: false,
      exhaustedAt: null,
      quotaLeft: null,
      updatedAt: new Date(nowMs).toISOString(),
    };
    return false;
  }
  return true;
}

/** Evict the oldest entry when a provider cache is at its cap (FIFO). */
function setCappedCacheEntry<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number = MAX_PROVIDER_CACHE_ENTRIES
): void {
  if (!cache.has(key) && cache.size >= maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

const worldNewsSearchCache = new Map<
  string,
  {
    items: RawNewsItem[];
    cachedAt: string;
    timestamp: number;
  }
>();

let worldNewsLastCallAt = 0;
let worldNewsRateLimitQueue: Promise<unknown> = Promise.resolve();

export function resolveWorldNewsApiKey(): string | undefined {
  loadEnvFiles();
  const fromEnv = process.env.WORLD_NEWS_API_KEY?.trim();
  return fromEnv || undefined;
}

export function getWorldNewsQuotaStatus(): WorldNewsQuotaStatus {
  return {
    configured: Boolean(resolveWorldNewsApiKey()),
    quotaUsed: worldNewsQuotaState.quotaUsed,
    quotaLeft: worldNewsQuotaState.quotaLeft,
    quotaRequest: worldNewsQuotaState.quotaRequest,
    exhausted: worldNewsQuotaState.exhausted,
    updatedAt: worldNewsQuotaState.updatedAt,
  };
}

function parseOptionalQuotaHeader(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function updateQuotaFromHeaders(headers: Headers, status?: number) {
  const quotaRequest = parseOptionalQuotaHeader(headers.get('X-API-Quota-Request'));
  const quotaUsed = parseOptionalQuotaHeader(headers.get('X-API-Quota-Used'));
  const quotaLeft = parseOptionalQuotaHeader(headers.get('X-API-Quota-Left'));

  const hasHeaderUpdate = quotaRequest !== null || quotaUsed !== null || quotaLeft !== null;
  if (hasHeaderUpdate || status === 402) {
    const nextExhausted =
      status === 402
        ? true
        : quotaLeft !== null
          ? quotaLeft < 1
          : worldNewsQuotaState.exhausted;
    worldNewsQuotaState = {
      quotaRequest: quotaRequest ?? worldNewsQuotaState.quotaRequest,
      quotaUsed: quotaUsed ?? worldNewsQuotaState.quotaUsed,
      quotaLeft: quotaLeft ?? (status === 402 ? 0 : worldNewsQuotaState.quotaLeft),
      exhausted: nextExhausted,
      // The first 402 starts the cooldown clock; later 402s do not extend it.
      exhaustedAt:
        nextExhausted && !worldNewsQuotaState.exhausted
          ? Date.now()
          : worldNewsQuotaState.exhaustedAt,
      updatedAt: new Date().toISOString(),
    };
    if (!nextExhausted) {
      worldNewsQuotaState.exhaustedAt = null;
    }
  }
}

async function waitUntilWorldNewsDispatchAllowed(): Promise<void> {
  if (worldNewsLastCallAt <= 0) return;
  const nextAllowedAt = worldNewsLastCallAt + WORLD_NEWS_MIN_INTERVAL_MS;
  while (true) {
    const remaining = nextAllowedAt - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

async function fetchWorldNewsRateLimited(
  url: string,
  apiKey: string,
  timeoutMs = 12000,
  networkDeps?: { fetchImpl?: typeof fetch; lookupImpl?: DnsLookupFn }
): Promise<SafeFetchResponse> {
  const run = worldNewsRateLimitQueue.then(async () => {
    await waitUntilWorldNewsDispatchAllowed();
    let dispatched = false;
    const response = await fetchWithValidatedRedirects(url, {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        Accept: 'application/json',
      },
      allowedHosts: ['api.worldnewsapi.com'],
      allowedPorts: [443],
      maxRedirects: 3,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs,
      perHopTimeoutMs: timeoutMs,
      ...(networkDeps?.fetchImpl ? { fetchImpl: networkDeps.fetchImpl } : {}),
      ...(networkDeps?.lookupImpl ? { lookupImpl: networkDeps.lookupImpl } : {}),
      onBeforeDispatch: async () => {
        if (dispatched) return;
        await waitUntilWorldNewsDispatchAllowed();
        dispatched = true;
        worldNewsLastCallAt = Date.now();
      },
    });
    updateQuotaFromHeaders(response.headers, response.status);
    return response;
  });

  worldNewsRateLimitQueue = run.catch(() => undefined);
  return run;
}

export function mapWorldNewsCategory(
  rawCategory?: string | string[] | null,
  sourceCountry?: string | null
): { category: NewsCategory; broadcastCategory: BroadcastNewsCategory } {
  const firstCat = Array.isArray(rawCategory) ? rawCategory[0] : rawCategory;
  const normalizedCat = (firstCat || '').toLowerCase().trim();
  const country = (sourceCountry || '').toLowerCase().trim();

  if (normalizedCat === 'business' || normalizedCat === 'economy' || normalizedCat === 'finance') {
    return { category: 'economie', broadcastCategory: 'Économie' };
  }
  if (normalizedCat === 'technology' || normalizedCat === 'science') {
    return { category: 'technologie', broadcastCategory: 'À ne pas manquer' };
  }
  if (
    normalizedCat === 'health' ||
    normalizedCat === 'environment' ||
    normalizedCat === 'education' ||
    normalizedCat === 'culture' ||
    normalizedCat === 'lifestyle' ||
    normalizedCat === 'sports' ||
    normalizedCat === 'entertainment'
  ) {
    return { category: 'societe', broadcastCategory: 'À ne pas manquer' };
  }
  if (normalizedCat === 'world') {
    return { category: 'international', broadcastCategory: 'International' };
  }

  if (country === 'fr') {
    return { category: 'france', broadcastCategory: 'France' };
  }
  if (EUROPEAN_NEIGHBOR_COUNTRIES.has(country)) {
    return { category: 'europe', broadcastCategory: 'Europe' };
  }
  if (country) {
    return { category: 'international', broadcastCategory: 'International' };
  }
  return { category: 'france', broadcastCategory: 'France' };
}

function deriveWorldNewsSourceName(url?: string, country?: string): string {
  if (url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./i, '');
      if (host) return host;
    } catch {
      // ignore invalid URL
    }
  }
  return country ? `World News (${country.toUpperCase()})` : 'World News API';
}

interface WorldNewsSearchOptions {
  language?: string;
  categories?: string;
  sourceCountry?: string;
  number?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
}

async function fetchWorldNewsSearch(options: WorldNewsSearchOptions = {}): Promise<{
  ok: boolean;
  configured: boolean;
  items: RawNewsItem[];
  cachedAt: string | null;
  isCached: boolean;
  status?: number;
  exhausted?: boolean;
  rateLimited?: boolean;
  error?: string;
}> {
  const apiKey = resolveWorldNewsApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      cachedAt: null,
      isCached: false,
      error: 'WORLD_NEWS_API_KEY non configurée sur le serveur.',
    };
  }

  const language = (options.language || 'fr').trim();
  const categories = (options.categories || '').trim();
  const sourceCountry = (options.sourceCountry || '').trim();
  const count = Math.min(50, Math.max(1, Number(options.number) || 25));
  const cacheKey = `lang=${language}|cat=${categories}|country=${sourceCountry}|n=${count}`;

  const cached = worldNewsSearchCache.get(cacheKey);
  const now = Date.now();
  if (!options.forceRefresh && cached && now - cached.timestamp < WORLD_NEWS_CACHE_TTL_MS) {
    return {
      ok: true,
      configured: true,
      items: cached.items,
      cachedAt: cached.cachedAt,
      isCached: true,
    };
  }

  if (
    isWorldNewsQuotaExhausted(now) ||
    (worldNewsQuotaState.quotaLeft !== null && worldNewsQuotaState.quotaLeft < 2)
  ) {
    return {
      ok: false,
      configured: true,
      items: cached?.items || [],
      cachedAt: cached?.cachedAt || null,
      isCached: Boolean(cached),
      status: 402,
      exhausted: true,
      error: 'Quota quotidien World News API insuffisant (< 2 pts restants).',
    };
  }

  const searchUrl = new URL(`${WORLD_NEWS_BASE_URL}/search-news`);
  searchUrl.searchParams.set('language', language);
  searchUrl.searchParams.set('sort', 'publish-time');
  searchUrl.searchParams.set('sort-direction', 'DESC');
  searchUrl.searchParams.set('number', String(count));
  if (categories) searchUrl.searchParams.set('categories', categories);
  if (sourceCountry) searchUrl.searchParams.set('source-country', sourceCountry);

  try {
    const response = await fetchWorldNewsRateLimited(searchUrl.toString(), apiKey, 12000, {
      fetchImpl: options.fetchImpl,
      lookupImpl: options.lookupImpl,
    });

    if (response.status === 402) {
      return {
        ok: false,
        configured: true,
        items: cached?.items || [],
        cachedAt: cached?.cachedAt || null,
        isCached: Boolean(cached),
        status: 402,
        exhausted: true,
        error: 'Quota quotidien World News API épuisé (HTTP 402).',
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        configured: true,
        items: cached?.items || [],
        cachedAt: cached?.cachedAt || null,
        isCached: Boolean(cached),
        status: 429,
        rateLimited: true,
        error:
          'Limite de requêtes World News API atteinte (HTTP 429). Réessayez dans quelques secondes.',
      };
    }

    if (!response.ok) {
      let errText = '';
      try {
        errText = response.text();
      } catch {
        errText = '';
      }
      return {
        ok: false,
        configured: true,
        items: cached?.items || [],
        cachedAt: cached?.cachedAt || null,
        isCached: Boolean(cached),
        status: response.status,
        error: `World News API HTTP ${response.status}${errText ? ` : ${errText.slice(0, 140)}` : ''}`,
      };
    }

    const payload = (await response.json()) as { news?: Array<Record<string, any>> };
    const newsList = Array.isArray(payload?.news) ? payload.news : [];

    const mappedItems: RawNewsItem[] = newsList
      .filter((art) => art && typeof art.title === 'string' && typeof art.url === 'string')
      .map((art, idx) => {
        const title = String(art.title).replace(/\s+/g, ' ').trim();
        const text = typeof art.text === 'string' ? art.text.trim() : undefined;
        const summary = typeof art.summary === 'string' ? art.summary.trim() : undefined;
        const authors = Array.isArray(art.authors)
          ? art.authors.filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0)
          : typeof art.author === 'string' && art.author.trim()
            ? [art.author.trim()]
            : undefined;
        const publishDate =
          typeof art.publish_date === 'string' ? art.publish_date : new Date().toISOString();
        const sourceCountryCode =
          typeof art.source_country === 'string' ? art.source_country.toLowerCase().trim() : undefined;
        const rawCategory =
          typeof art.category === 'string'
            ? art.category
            : Array.isArray(art.categories)
              ? art.categories
              : undefined;
        const { category, broadcastCategory } = mapWorldNewsCategory(rawCategory, sourceCountryCode);
        const snippet = summary || (text ? text.slice(0, 260) : undefined);
        const publisherName = deriveWorldNewsSourceName(art.url, sourceCountryCode);
        const image =
          typeof art.image === 'string' && /^https?:\/\//i.test(art.image) ? art.image : undefined;

        return {
          id: `worldnews-${art.id ?? idx}-${Date.now().toString(36)}`,
          title,
          link: art.url,
          pubDate: publishDate,
          publish_date: publishDate,
          eventDate: extractEventDateHint(`${title} ${snippet || ''}`),
          source: publisherName,
          sourceId: `worldnews-${sourceCountryCode || 'intl'}`,
          sourceProvider: 'worldnews',
          region: category,
          category,
          broadcastCategory,
          contentSnippet: snippet,
          description: snippet,
          ...(text ? { text } : {}),
          ...(summary ? { summary } : {}),
          ...(authors?.length ? { authors } : {}),
          ...(sourceCountryCode ? { source_country: sourceCountryCode } : {}),
          ...(image ? { image, licenseValidated: false as const } : {}),
        };
      });

    const cachedAt = new Date().toISOString();
    setCappedCacheEntry(worldNewsSearchCache, cacheKey, {
      items: mappedItems,
      cachedAt,
      timestamp: Date.now(),
    });

    return {
      ok: true,
      configured: true,
      items: mappedItems,
      cachedAt,
      isCached: false,
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      items: cached?.items || [],
      cachedAt: cached?.cachedAt || null,
      isCached: Boolean(cached),
      error: `World News API indisponible : ${err?.message || String(err)}`,
    };
  }
}

function canUseWorldNewsExtract(): boolean {
  if (!resolveWorldNewsApiKey()) return false;
  if (isWorldNewsQuotaExhausted()) return false;
  if (worldNewsQuotaState.quotaLeft !== null && worldNewsQuotaState.quotaLeft < 5) return false;
  return true;
}

async function extractArticleWithWorldNews(
  targetUrl: string,
  networkDeps?: { fetchImpl?: typeof fetch; lookupImpl?: DnsLookupFn }
): Promise<{
  ok: boolean;
  title?: string;
  text?: string;
  image?: string;
  author?: string;
  pubdate?: string;
  publisher?: string;
}> {
  // Point de passage obligé de l'extraction tierce : la blocklist n'est
  // jamais contrôlée côté World News (l'URL cible n'est qu'un ?url=),
  // donc c'est ici qu'elle doit être appliquée, pour chaque appelant.
  if (isBlockedIngestionUrl(targetUrl)) {
    return { ok: false };
  }

  const apiKey = resolveWorldNewsApiKey();
  if (!apiKey || !canUseWorldNewsExtract()) {
    return { ok: false };
  }

  const endpoint = new URL(`${WORLD_NEWS_BASE_URL}/extract-news`);
  endpoint.searchParams.set('url', targetUrl);
  endpoint.searchParams.set('analyze', 'false');

  try {
    const response = await fetchWorldNewsRateLimited(endpoint.toString(), apiKey, 15000, networkDeps);
    if (!response.ok) {
      console.warn(`[WorldNews Extract] HTTP ${response.status} for ${redactUrlForLog(targetUrl)}`);
      return { ok: false };
    }
    const data = (await response.json()) as Record<string, any>;
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    if (!text || text.length < 50) {
      return { ok: false };
    }
    const authors = Array.isArray(data?.authors)
      ? data.authors.filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0)
      : [];
    const author =
      authors[0] ||
      (typeof data?.author === 'string' && data.author.trim() ? data.author.trim() : undefined);
    const image =
      typeof data?.image === 'string' && /^https?:\/\//i.test(data.image) ? data.image : undefined;
    const publisher = deriveWorldNewsSourceName(targetUrl, data?.source_country);

    return {
      ok: true,
      title: typeof data?.title === 'string' ? data.title.trim() : undefined,
      text,
      image,
      author,
      pubdate: typeof data?.publish_date === 'string' ? data.publish_date : undefined,
      publisher,
    };
  } catch (err) {
    console.warn('[WorldNews Extract] Error:', sanitizeApiKeyLeak(String(err), apiKey));
    return { ok: false };
  }
}

// Successful /extract-news fallbacks are cached briefly: re-scraping the
// same paywalled URL must not repeat both the origin fetch and the extract
// fetch every time. The cache never bypasses the quota gate — callers check
// canUseWorldNewsExtract() before consulting it.
const WORLD_NEWS_EXTRACT_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_WORLD_NEWS_EXTRACT_CACHE_ENTRIES = 64;
type WorldNewsExtractResult = Awaited<ReturnType<typeof extractArticleWithWorldNews>>;
const worldNewsExtractCache = new Map<
  string,
  { result: WorldNewsExtractResult; timestamp: number }
>();

function getCachedWorldNewsExtract(cacheKey: string): WorldNewsExtractResult | null {
  const entry = worldNewsExtractCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.timestamp >= WORLD_NEWS_EXTRACT_CACHE_TTL_MS) {
    worldNewsExtractCache.delete(cacheKey);
    return null;
  }
  return entry.result;
}

function setCachedWorldNewsExtract(cacheKey: string, result: WorldNewsExtractResult): void {
  if (!result.ok || !result.text) return;
  setCappedCacheEntry(
    worldNewsExtractCache,
    cacheKey,
    { result, timestamp: Date.now() },
    MAX_WORLD_NEWS_EXTRACT_CACHE_ENTRIES
  );
}

const MEDIASTACK_BASE_URL = 'https://api.mediastack.com/v1/news';
const MEDIASTACK_CACHE_TTL_MS = 4 * 60 * 60 * 1000;
const MEDIASTACK_MONTHLY_LIMIT = 100;
const MEDIASTACK_DELAYED_NOTICE = 'données différées • non commercial';

interface MediastackMonthUsage {
  count: number;
  updatedAt: string | null;
}

const mediastackSearchCache = new Map<
  string,
  {
    items: RawNewsItem[];
    cachedAt: string;
    timestamp: number;
  }
>();

function sanitizeApiKeyLeak(text: string, secret?: string): string {
  let clean = text;
  if (secret) {
    clean = clean.split(secret).join('[REDACTED]');
    clean = clean.split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return clean.replace(/([?&](?:access_key|apiKey|wskey|key)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function resolveMediastackApiKey(): string | undefined {
  loadEnvFiles();
  const fromEnv = process.env.MEDIASTACK_API_KEY?.trim();
  return fromEnv || undefined;
}

export function getMediastackUsageFilePath(): string {
  return process.env.MEDIASTACK_USAGE_FILE
    ? path.resolve(process.env.MEDIASTACK_USAGE_FILE)
    : path.resolve(process.cwd(), 'data/mediastack-usage.json');
}

export function getCurrentYearMonthKey(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function readMediastackUsageStore(
  filePath = getMediastackUsageFilePath()
): Record<string, MediastackMonthUsage> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const store: Record<string, MediastackMonthUsage> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        store[key] = { count: Math.max(0, Math.floor(val)), updatedAt: null };
      } else if (val && typeof val === 'object') {
        const obj = val as { count?: unknown; updatedAt?: unknown };
        const count = typeof obj.count === 'number' && Number.isFinite(obj.count)
          ? Math.max(0, Math.floor(obj.count))
          : 0;
        const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : null;
        store[key] = { count, updatedAt };
      }
    }
    return store;
  } catch (err) {
    console.warn('[Mediastack] Error reading usage file:', err);
    return {};
  }
}

function incrementMediastackUsage(
  filePath = getMediastackUsageFilePath(),
  monthKey = getCurrentYearMonthKey()
): MediastackMonthUsage {
  const store = readMediastackUsageStore(filePath);
  const prev = store[monthKey]?.count || 0;
  const next: MediastackMonthUsage = {
    count: prev + 1,
    updatedAt: new Date().toISOString(),
  };
  store[monthKey] = next;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(store, null, 2), 'utf-8');
  return next;
}

export function getMediastackQuotaStatus(
  filePath = getMediastackUsageFilePath(),
  monthKey = getCurrentYearMonthKey()
): MediastackQuotaStatus {
  const store = readMediastackUsageStore(filePath);
  const current = store[monthKey] || { count: 0, updatedAt: null };
  const used = Math.max(0, current.count);
  const remaining = Math.max(0, MEDIASTACK_MONTHLY_LIMIT - used);
  return {
    configured: Boolean(resolveMediastackApiKey()),
    month: monthKey,
    requestsUsed: used,
    monthlyLimit: MEDIASTACK_MONTHLY_LIMIT,
    requestsRemaining: remaining,
    exhausted: used >= MEDIASTACK_MONTHLY_LIMIT,
    delayedNotice: MEDIASTACK_DELAYED_NOTICE,
    updatedAt: current.updatedAt,
  };
}

export async function fetchMediastackNews(options: {
  languages?: string;
  limit?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
} = {}): Promise<{
  ok: boolean;
  configured: boolean;
  items: RawNewsItem[];
  cachedAt: string | null;
  isCached: boolean;
  exhausted?: boolean;
  status?: number;
  error?: string;
}> {
  const apiKey = resolveMediastackApiKey();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      cachedAt: null,
      isCached: false,
      error: 'MEDIASTACK_API_KEY non configurée sur le serveur.',
    };
  }

  const languages = (options.languages || 'fr').trim() || 'fr';
  const limit = Math.min(50, Math.max(1, Number(options.limit) || 50));
  const cacheKey = `lang=${languages}|limit=${limit}`;
  const cached = mediastackSearchCache.get(cacheKey);
  const now = Date.now();

  if (!options.forceRefresh && cached && now - cached.timestamp < MEDIASTACK_CACHE_TTL_MS) {
    return {
      ok: true,
      configured: true,
      items: cached.items,
      cachedAt: cached.cachedAt,
      isCached: true,
    };
  }

  const quotaBefore = getMediastackQuotaStatus();
  if (quotaBefore.exhausted) {
    return {
      ok: false,
      configured: true,
      items: cached?.items || [],
      cachedAt: cached?.cachedAt || null,
      isCached: Boolean(cached),
      status: 429,
      exhausted: true,
      error: `Limite mensuelle Mediastack atteinte (${quotaBefore.requestsUsed}/${MEDIASTACK_MONTHLY_LIMIT} req/mois).`,
    };
  }

  const endpoint = new URL(MEDIASTACK_BASE_URL);
  endpoint.searchParams.set('access_key', apiKey);
  endpoint.searchParams.set('languages', languages);
  endpoint.searchParams.set('limit', String(limit));
  endpoint.searchParams.set('sort', 'published_desc');

  try {
    const response = await fetchWithValidatedRedirects(endpoint.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      allowedHosts: ['api.mediastack.com'],
      allowedPorts: [443],
      maxRedirects: 3,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 12_000,
      perHopTimeoutMs: 12_000,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
    });

    // Record every outbound authenticated Mediastack call against the monthly quota
    incrementMediastackUsage();

    if (!response.ok) {
      let errText = '';
      try {
        errText = response.text();
      } catch {
        errText = '';
      }
      return {
        ok: false,
        configured: true,
        items: cached?.items || [],
        cachedAt: cached?.cachedAt || null,
        isCached: Boolean(cached),
        status: response.status,
        error: sanitizeApiKeyLeak(
          `Mediastack HTTP ${response.status}${errText ? ` : ${errText.slice(0, 140)}` : ''}`,
          apiKey
        ),
      };
    }

    const payload = (await response.json()) as {
      data?: Array<Record<string, unknown>>;
      error?: { code?: string; message?: string };
    };

    if (payload?.error) {
      return {
        ok: false,
        configured: true,
        items: cached?.items || [],
        cachedAt: cached?.cachedAt || null,
        isCached: Boolean(cached),
        status: 502,
        error: sanitizeApiKeyLeak(
          `Mediastack API (${payload.error.code || 'error'}) : ${payload.error.message || 'Erreur inconnue'}`,
          apiKey
        ),
      };
    }

    const rawList = Array.isArray(payload?.data) ? payload.data : [];
    const mappedItems: RawNewsItem[] = rawList
      .filter((art) => art && typeof art.title === 'string' && typeof art.url === 'string')
      .map((art, idx) => {
        const title = String(art.title).replace(/\s+/g, ' ').trim();
        const link = String(art.url).trim();
        const description =
          typeof art.description === 'string'
            ? art.description.replace(/\s+/g, ' ').trim()
            : undefined;
        const author =
          typeof art.author === 'string' && art.author.trim() ? art.author.trim() : undefined;
        const publishDate =
          typeof art.published_at === 'string' ? art.published_at : new Date().toISOString();
        const countryCode =
          typeof art.country === 'string' ? art.country.toLowerCase().trim() : undefined;
        const rawCategory = typeof art.category === 'string' ? art.category : undefined;
        const { category, broadcastCategory } = mapWorldNewsCategory(rawCategory, countryCode);
        const sourceName =
          typeof art.source === 'string' && art.source.trim()
            ? art.source.trim()
            : deriveWorldNewsSourceName(link, countryCode);
        const image =
          typeof art.image === 'string' && /^https?:\/\//i.test(art.image)
            ? art.image.trim()
            : undefined;

        return {
          id: `mediastack-${idx}-${Date.now().toString(36)}`,
          title,
          link,
          pubDate: publishDate,
          publish_date: publishDate,
          eventDate: extractEventDateHint(`${title} ${description || ''}`),
          source: sourceName,
          sourceId: `mediastack-${countryCode || 'fr'}`,
          sourceProvider: 'mediastack',
          region: category,
          category,
          broadcastCategory,
          contentSnippet: description,
          description,
          summary: description,
          ...(author ? { authors: [author] } : {}),
          ...(countryCode ? { source_country: countryCode } : {}),
          ...(image ? { image, licenseValidated: false as const } : {}),
        };
      });

    const cachedAt = new Date().toISOString();
    setCappedCacheEntry(mediastackSearchCache, cacheKey, {
      items: mappedItems,
      cachedAt,
      timestamp: Date.now(),
    });

    return {
      ok: true,
      configured: true,
      items: mappedItems,
      cachedAt,
      isCached: false,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: cached?.items || [],
      cachedAt: cached?.cachedAt || null,
      isCached: Boolean(cached),
      error: `Mediastack indisponible : ${sanitizeApiKeyLeak(
        err instanceof Error ? err.message : String(err),
        apiKey
      )}`,
    };
  }
}

const GDELT_DOC_BASE_URL = 'https://api.gdeltproject.org/api/v2/doc/doc';
const GDELT_CACHE_TTL_MS = 60 * 60 * 1000;
const GDELT_MIN_INTERVAL_MS = 5200;
export const GDELT_REQUEST_TIMEOUT_MS = 22_000;
export const GDELT_RETRY_DELAY_MS = 1_000;
export const GDELT_DEFAULT_MAX_RECORDS = 10;

export type GdeltTimespan = '24h' | '7d' | '30d';
export type GdeltMode = 'timelinevol' | 'timelinetone';

export interface GdeltContextPoint {
  date: string;
  label: string;
  value: number;
}

export interface GdeltCoverageResult {
  success: boolean;
  degraded?: boolean;
  query: string;
  timespan: GdeltTimespan;
  mode: GdeltMode;
  windowLabel: string;
  subtitle: string;
  sourceLabel: string;
  unit: string;
  fetchedAt: string;
  isCached: boolean;
  points: GdeltContextPoint[];
  summary?: {
    latestValue: number;
    peakValue: number;
    peakLabel: string;
    averageValue: number;
  };
  error?: string;
}

const gdeltContextCache = new Map<
  string,
  {
    result: GdeltCoverageResult;
    timestamp: number;
  }
>();

let gdeltRequestQueue: Promise<void> = Promise.resolve();
let gdeltLastRequestAt = 0;

function normalizeGdeltTimespan(raw?: string | null): GdeltTimespan {
  if (raw === '24h' || raw === '7d' || raw === '30d') return raw;
  return '7d';
}

function normalizeGdeltMode(raw?: string | null): GdeltMode {
  if (raw === 'timelinetone' || raw === 'timelinevol') return raw;
  return 'timelinevol';
}

function getGdeltWindowLabel(timespan: GdeltTimespan): string {
  switch (timespan) {
    case '24h':
      return 'Dernières 24 heures';
    case '30d':
      return '30 derniers jours';
    case '7d':
    default:
      return '7 derniers jours';
  }
}

function formatGdeltDateLabel(rawDate: string, timespan: GdeltTimespan): string {
  const clean = rawDate.trim();
  const compactMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/);
  let dateObj: Date | null = null;
  if (compactMatch) {
    const [, y, m, d, hh, mm, ss] = compactMatch;
    dateObj = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)));
  } else {
    const parsed = new Date(clean);
    if (!Number.isNaN(parsed.getTime())) {
      dateObj = parsed;
    }
  }
  if (!dateObj) return clean.slice(0, 10);
  if (timespan === '24h') {
    const day = String(dateObj.getUTCDate()).padStart(2, '0');
    const hour = String(dateObj.getUTCHours()).padStart(2, '0');
    return `${day} · ${hour}h`;
  }
  const day = String(dateObj.getUTCDate()).padStart(2, '0');
  const month = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  return `${day}/${month}`;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueGdeltCall<T>(task: () => Promise<T>, minIntervalMs = GDELT_MIN_INTERVAL_MS): Promise<T> {
  const run = gdeltRequestQueue.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, minIntervalMs - (now - gdeltLastRequestAt));
    if (waitMs > 0) {
      await sleepMs(waitMs);
    }
    gdeltLastRequestAt = Date.now();
    return task();
  });
  gdeltRequestQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function buildGdeltDocUrl(options: {
  query: string;
  timespan?: string | null;
  mode?: string | null;
  maxRecords?: number | string | null;
}): URL {
  const endpoint = new URL(GDELT_DOC_BASE_URL);
  const timespan = normalizeGdeltTimespan(options.timespan);
  const mode = normalizeGdeltMode(options.mode);
  const parsedMax =
    options.maxRecords !== undefined && options.maxRecords !== null && String(options.maxRecords).trim() !== ''
      ? Number(options.maxRecords)
      : GDELT_DEFAULT_MAX_RECORDS;
  const boundedMax =
    Number.isFinite(parsedMax) && parsedMax > 0
      ? Math.min(250, Math.max(1, Math.floor(parsedMax)))
      : GDELT_DEFAULT_MAX_RECORDS;

  endpoint.searchParams.set('query', options.query);
  endpoint.searchParams.set('mode', mode);
  if (!endpoint.searchParams.has('timespan')) {
    endpoint.searchParams.set('timespan', timespan);
  }
  if (!endpoint.searchParams.has('maxrecords')) {
    endpoint.searchParams.set('maxrecords', String(boundedMax));
  }
  endpoint.searchParams.set('format', 'json');
  return endpoint;
}

function isGdeltRetryableTimeoutError(err: unknown): boolean {
  if (err instanceof SafeFetchError && err.code === 'TIMEOUT') {
    return true;
  }
  if (err && typeof err === 'object') {
    const name = (err as { name?: unknown }).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return true;
    }
    const message = (err as { message?: unknown }).message;
    if (
      typeof message === 'string' &&
      /timeout|timed out|aborted due to timeout|délai dépassé/i.test(message)
    ) {
      return true;
    }
  }
  return false;
}

export async function fetchGdeltCoverageContext(options: {
  query: string;
  timespan?: string;
  mode?: string;
  maxRecords?: number | string;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
  minIntervalMs?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
}): Promise<GdeltCoverageResult> {
  const cleanQuery = (options.query || '').replace(/\s+/g, ' ').trim();
  const timespan = normalizeGdeltTimespan(options.timespan);
  const mode = normalizeGdeltMode(options.mode);
  const windowLabel = getGdeltWindowLabel(timespan);
  const subtitle = 'Couverture médiatique mondiale — GDELT';
  const unit = mode === 'timelinetone' ? 'ton' : '% vol.';
  const nowIso = new Date().toISOString();

  if (!cleanQuery) {
    return {
      success: false,
      degraded: true,
      query: '',
      timespan,
      mode,
      windowLabel,
      subtitle,
      sourceLabel: subtitle,
      unit,
      fetchedAt: nowIso,
      isCached: false,
      points: [],
      error: 'Requête éditoriale vide pour le contexte GDELT.',
    };
  }

  const endpoint = buildGdeltDocUrl({
    query: cleanQuery,
    timespan,
    mode,
    maxRecords: options.maxRecords,
  });
  const effectiveMaxRecords = endpoint.searchParams.get('maxrecords') || String(GDELT_DEFAULT_MAX_RECORDS);
  const cacheKey = `${mode}::${timespan}::${effectiveMaxRecords}::${cleanQuery.toLowerCase()}`;
  const cached = gdeltContextCache.get(cacheKey);
  if (!options.forceRefresh && cached && Date.now() - cached.timestamp < GDELT_CACHE_TTL_MS) {
    return {
      ...cached.result,
      isCached: true,
    };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : GDELT_REQUEST_TIMEOUT_MS;
  const retryDelayMs =
    typeof options.retryDelayMs === 'number' &&
    Number.isFinite(options.retryDelayMs) &&
    options.retryDelayMs >= 0
      ? Math.floor(options.retryDelayMs)
      : GDELT_RETRY_DELAY_MS;

  try {
    const result = await enqueueGdeltCall(async () => {
      let response: SafeFetchResponse | null = null;
      const maxAttempts = 2;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          if (retryDelayMs > 0) {
            await sleepMs(retryDelayMs);
          }
          gdeltLastRequestAt = Date.now();
        }

        try {
          const candidate = await fetchWithValidatedRedirects(endpoint.toString(), {
            timeoutMs: effectiveTimeoutMs,
            perHopTimeoutMs: effectiveTimeoutMs,
            maxBytes: 2 * 1024 * 1024,
            maxRedirects: 5,
            allowedPorts: [443],
            allowedHosts: ['api.gdeltproject.org'],
            headers: {
              Accept: 'application/json',
              'User-Agent': 'AINewsStudio/1.0',
            },
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
          });

          if (candidate.status === 429 && attempt === 0) {
            continue;
          }
          response = candidate;
          break;
        } catch (err) {
          if (attempt === 0 && isGdeltRetryableTimeoutError(err)) {
            continue;
          }
          throw err;
        }
      }

      if (!response) {
        return {
          success: false,
          degraded: true,
          query: cleanQuery,
          timespan,
          mode,
          windowLabel,
          subtitle,
          sourceLabel: subtitle,
          unit,
          fetchedAt: new Date().toISOString(),
          isCached: false,
          points: [],
          error: 'GDELT indisponible après nouvelle tentative.',
        } satisfies GdeltCoverageResult;
      }

      if (!response.ok) {
        return {
          success: false,
          degraded: true,
          query: cleanQuery,
          timespan,
          mode,
          windowLabel,
          subtitle,
          sourceLabel: subtitle,
          unit,
          fetchedAt: new Date().toISOString(),
          isCached: false,
          points: [],
          error:
            response.status === 429
              ? 'GDELT temporairement limité (HTTP 429). Réessayez dans quelques secondes.'
              : `GDELT indisponible (HTTP ${response.status}).`,
        } satisfies GdeltCoverageResult;
      }

      const rawText = response.text();
      let payload: {
        timeline?: Array<{
          series?: string;
          data?: Array<{ date?: string; value?: number }>;
        }>;
      };
      try {
        payload = JSON.parse(rawText);
      } catch {
        return {
          success: false,
          degraded: true,
          query: cleanQuery,
          timespan,
          mode,
          windowLabel,
          subtitle,
          sourceLabel: subtitle,
          unit,
          fetchedAt: new Date().toISOString(),
          isCached: false,
          points: [],
          error: 'Réponse GDELT non JSON ou requête trop générale.',
        } satisfies GdeltCoverageResult;
      }

      const firstSeries = Array.isArray(payload?.timeline) ? payload.timeline[0] : undefined;
      const rawPoints = Array.isArray(firstSeries?.data) ? firstSeries.data : [];
      const points: GdeltContextPoint[] = rawPoints
        .filter((pt) => pt && typeof pt.date === 'string' && typeof pt.value === 'number' && Number.isFinite(pt.value))
        .map((pt) => {
          const rounded = Math.round(pt.value! * 1000) / 1000;
          return {
            date: pt.date!,
            label: formatGdeltDateLabel(pt.date!, timespan),
            value: rounded,
          };
        });

      const fetchedAt = new Date().toISOString();
      if (points.length === 0) {
        return {
          success: false,
          degraded: true,
          query: cleanQuery,
          timespan,
          mode,
          windowLabel,
          subtitle,
          sourceLabel: subtitle,
          unit,
          fetchedAt,
          isCached: false,
          points: [],
          error: 'Aucune série temporelle GDELT retournée pour cette requête.',
        } satisfies GdeltCoverageResult;
      }

      let peak = points[0];
      let sum = 0;
      for (const p of points) {
        sum += p.value;
        if (p.value > peak.value) peak = p;
      }
      const latest = points[points.length - 1];
      const averageValue = Math.round((sum / points.length) * 1000) / 1000;

      const built: GdeltCoverageResult = {
        success: true,
        degraded: false,
        query: cleanQuery,
        timespan,
        mode,
        windowLabel,
        subtitle,
        sourceLabel: subtitle,
        unit,
        fetchedAt,
        isCached: false,
        points,
        summary: {
          latestValue: latest.value,
          peakValue: peak.value,
          peakLabel: peak.label,
          averageValue,
        },
      };

      setCappedCacheEntry(gdeltContextCache, cacheKey, {
        result: built,
        timestamp: Date.now(),
      });
      return built;
    }, options.minIntervalMs ?? GDELT_MIN_INTERVAL_MS);

    return result;
  } catch (err) {
    return {
      success: false,
      degraded: true,
      query: cleanQuery,
      timespan,
      mode,
      windowLabel,
      subtitle,
      sourceLabel: subtitle,
      unit,
      fetchedAt: new Date().toISOString(),
      isCached: false,
      points: [],
      error: `Contexte GDELT indisponible : ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function resetGdeltCacheForTesting(): void {
  gdeltContextCache.clear();
  gdeltLastRequestAt = 0;
  gdeltRequestQueue = Promise.resolve();
}

export function resetNewsDiscoveryCachesForTesting(): void {
  rssTrendingCache = null;
  worldNewsSearchCache.clear();
  mediastackSearchCache.clear();
  resetGdeltCacheForTesting();
  worldNewsLastCallAt = 0;
  worldNewsQuotaState = {
    quotaUsed: null,
    quotaLeft: null,
    quotaRequest: null,
    exhausted: false,
    exhaustedAt: null,
    updatedAt: null,
  };
}

export function loadConfiguredSources(
  customFilePath = getCustomSourcesFilePath()
): NewsSourceConfig[] {
  const custom = loadCustomSources(customFilePath);
  try {
    const configPath = path.resolve(process.cwd(), 'src/config/newsSources.json');
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const normalizedBase: NewsSourceConfig[] = parsed.map((src) => {
          const category = normalizeNewsCategory(src.category || src.region);
          return {
            ...src,
            region: category,
            category,
          };
        });
        return [...normalizedBase, ...custom];
      }
    }
  } catch (err) {
    console.warn('[NewsSources] Error loading newsSources.json, using defaults:', err);
  }
  return [
    {
      id: 'lemonde-une',
      name: 'Le Monde (La Une)',
      url: 'https://www.lemonde.fr/rss/une.xml',
      region: 'france',
      category: 'france',
      enabled: false, // Ingestion automatisée interdite (ToS) : référence humaine uniquement, voir BLOCKED_INGESTION_HOSTNAMES dans server/safeFetch.ts.
    },
    {
      id: 'bfmtv-news',
      name: 'BFMTV (Fil Continu)',
      url: 'https://www.bfmtv.com/rss/news-24-7/',
      region: 'france',
      category: 'france',
      enabled: true,
    },
    {
      id: 'google-news-fr',
      name: 'Google Actualités France',
      url: 'https://news.google.com/rss?hl=fr&gl=FR&ceid=FR:fr',
      region: 'france',
      category: 'france',
      enabled: true,
    },
    {
      id: 'touteleurope',
      name: "Toute l'Europe",
      url: 'https://www.touteleurope.eu/feed/',
      region: 'europe',
      category: 'europe',
      enabled: true,
    },
    ...custom,
  ];
}

export async function fetchFeedLimited(
  url: string,
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 8000,
  networkDeps?: { fetchImpl?: typeof fetch; lookupImpl?: DnsLookupFn }
): Promise<string> {
  const res = await fetchWithValidatedRedirects(url, {
    maxBytes,
    timeoutMs,
    maxRedirects: 5,
    ...(networkDeps?.fetchImpl ? { fetchImpl: networkDeps.fetchImpl } : {}),
    ...(networkDeps?.lookupImpl ? { lookupImpl: networkDeps.lookupImpl } : {}),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'application/rss+xml, application/xml, text/xml, */*',
      'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText})`);
  }

  return res.text();
}

const SCRAPE_NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SCRAPE_NEGATIVE_CACHE_ENTRIES = 256;

interface CachedScrapePaywallOutcome {
  status: number;
  payload: Record<string, unknown>;
  expiresAt: number;
}

interface ScrapeFetchOutcome {
  kind: 'response';
  status: number;
  body: string;
  currentUrl: string;
  statusText: string;
  ok: boolean;
}

interface ScrapingHandlerDeps {
  fetchUrlFn?: typeof fetchWithValidatedRedirects;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
  nowFn?: () => number;
  canUseWorldNewsExtractFn?: () => boolean;
  worldNewsExtractFn?: typeof extractArticleWithWorldNews;
}

const scrapeNegativeCache = new Map<string, CachedScrapePaywallOutcome>();
const inFlightScrapes = new Map<string, Promise<ScrapeFetchOutcome>>();

export function resetScrapingCachesForTesting(): void {
  scrapeNegativeCache.clear();
  inFlightScrapes.clear();
}

export function getScrapingCacheStatsForTesting(): {
  negativeCacheSize: number;
  inFlightCount: number;
} {
  return {
    negativeCacheSize: scrapeNegativeCache.size,
    inFlightCount: inFlightScrapes.size,
  };
}

function redactUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}${parsed.search ? '?[redacted]' : ''}`;
  } catch {
    return '[invalid-url]';
  }
}

function normalizeScrapeUrlKey(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = '';
  const cleanParams = new URLSearchParams(parsed.searchParams);
  cleanParams.sort();
  parsed.search = cleanParams.toString();
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }
  return parsed.toString();
}

function getCachedNegativeScrape(
  cacheKey: string,
  nowMs: number
): CachedScrapePaywallOutcome | null {
  const entry = scrapeNegativeCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    scrapeNegativeCache.delete(cacheKey);
    return null;
  }
  return entry;
}

function setCachedNegativeScrape(
  cacheKey: string,
  status: number,
  payload: Record<string, unknown>,
  nowMs: number
): void {
  for (const [k, v] of scrapeNegativeCache.entries()) {
    if (v.expiresAt <= nowMs) {
      scrapeNegativeCache.delete(k);
    }
  }
  if (scrapeNegativeCache.size >= MAX_SCRAPE_NEGATIVE_CACHE_ENTRIES) {
    const oldestKey = scrapeNegativeCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      scrapeNegativeCache.delete(oldestKey);
    }
  }
  scrapeNegativeCache.set(cacheKey, {
    status,
    payload,
    expiresAt: nowMs + SCRAPE_NEGATIVE_CACHE_TTL_MS,
  });
}

export async function handleScrapingRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps?: ScrapingHandlerDeps
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname === '/api/scrape-url' || fullUrl.pathname === '/api/scrape') {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const scrapeLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-scrape', scrapeLimit)) {
      return true;
    }

    const targetUrl = fullUrl.searchParams.get('url');
    if (!targetUrl) {
      sendJsonError(res, 400, "Le paramètre 'url' est obligatoire.");
      return true;
    }

    // Domaines exclus de l'ingestion automatisée (AFP Factuel / Le Monde) :
    // arrêt immédiat, avant tout fetch et avant tout repli — y compris
    // l'extracteur tiers World News, qui ne voit jamais l'URL cible
    // autrement que comme paramètre ?url= et ne la valide donc pas.
    if (isBlockedIngestionUrl(targetUrl)) {
      sendJsonError(
        res,
        403,
        'Domaine exclu de l’ingestion automatisée (AFP Factuel / Le Monde : référence humaine uniquement).'
      );
      return true;
    }

    try {
      const parsedTarget = new URL(targetUrl);
      const cacheKey = normalizeScrapeUrlKey(targetUrl);
      const nowMs = deps?.nowFn ? deps.nowFn() : Date.now();
      const safeLogUrl = redactUrlForLog(targetUrl);

      const cachedNegative = getCachedNegativeScrape(cacheKey, nowMs);
      if (cachedNegative) {
        res.statusCode = cachedNegative.status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ...cachedNegative.payload, cached: true }));
        return true;
      }

      const fetchUrlFn = deps?.fetchUrlFn || fetchWithValidatedRedirects;
      let scrapePromise = inFlightScrapes.get(cacheKey);
      if (!scrapePromise) {
        console.log('[Scraper] Fetching:', safeLogUrl);
        scrapePromise = fetchUrlFn(targetUrl, {
          maxBytes: 5 * 1024 * 1024,
          timeoutMs: 15000,
          maxRedirects: 5,
          ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps?.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
            'sec-ch-ua': '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': '"Windows"',
            'sec-fetch-dest': 'document',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-site': 'none',
            'sec-fetch-user': '?1',
            'upgrade-insecure-requests': '1',
            'Cache-Control': 'no-cache',
          },
        }).then((resp): ScrapeFetchOutcome => ({
          kind: 'response',
          status: resp.status,
          body: resp.ok ? resp.text() : '',
          currentUrl: resp.url,
          statusText: resp.statusText,
          ok: resp.ok,
        }));
        inFlightScrapes.set(cacheKey, scrapePromise);
        scrapePromise.finally(() => {
          if (inFlightScrapes.get(cacheKey) === scrapePromise) {
            inFlightScrapes.delete(cacheKey);
          }
        }).catch(() => undefined);
      }

      const response = await scrapePromise;
      const currentUrl = response.currentUrl;

      if (!response.ok) {
        if ([402, 403, 451].includes(response.status)) {
          const canFallback = deps?.canUseWorldNewsExtractFn
            ? deps.canUseWorldNewsExtractFn()
            : canUseWorldNewsExtract();
          const extractFn = deps?.worldNewsExtractFn || extractArticleWithWorldNews;
          // Défense en profondeur : même si le fetch a renvoyé 402/403/451
          // au lieu de lever BLOCKED_INGESTION_HOST, un domaine exclu ne
          // doit jamais être confié à l'extracteur tiers.
          if (canFallback && !isBlockedIngestionUrl(targetUrl)) {
            console.log(
              `[Scraper] HTTP ${response.status} on ${safeLogUrl} — attempting World News /extract-news fallback`
            );
            let wnExtract = getCachedWorldNewsExtract(cacheKey);
            if (!wnExtract) {
              wnExtract = await extractFn(targetUrl, {
                fetchImpl: deps?.fetchImpl,
                lookupImpl: deps?.lookupImpl,
              });
              if (wnExtract.ok && wnExtract.text && wnExtract.text.length >= 200) {
                setCachedWorldNewsExtract(cacheKey, wnExtract);
              }
            }
            if (wnExtract.ok && wnExtract.text && wnExtract.text.length >= 200) {
              const wnParagraphs = wnExtract.text.split(/\n\s*\n/).filter(Boolean);
              const wnPublisher = wnExtract.publisher || parsedTarget.hostname.replace(/^www\./, '');
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  ok: true,
                  success: true,
                  extractionMethod: 'worldnews-extract',
                  accessStatus: 'api_fulltext',
                  isPaywalled: false,
                  canonicalPublisher: normalizeCanonicalPublisher(wnPublisher, targetUrl),
                  sourceTier: classifySourceTier({
                    sourceName: wnPublisher,
                    link: targetUrl,
                    sourceProvider: 'worldnews',
                  }),
                  url: targetUrl,
                  title: wnExtract.title || parsedTarget.hostname.replace(/^www\./, ''),
                  content: wnExtract.text,
                  image: wnExtract.image,
                  imageLicenseValidated: false,
                  publisher: wnPublisher,
                  author: wnExtract.author,
                  pubdate: wnExtract.pubdate || new Date().toISOString(),
                  paragraphCount: wnParagraphs.length,
                })
              );
              return true;
            }
          }

          const paywallReason = `Accès restreint par l'éditeur (HTTP ${response.status}). Aucun contournement effectué.`;
          const message = `Source protégée ou paywall (HTTP ${response.status}).`;
          const paywallPayload: Record<string, unknown> = {
            ok: false,
            success: false,
            errorCode: 'PAYWALL_BLOCKED',
            accessStatus: 'paywalled',
            isPaywalled: true,
            paywallReason,
            status: response.status,
            message,
            error: message,
          };
          setCachedNegativeScrape(
            cacheKey,
            response.status,
            paywallPayload,
            deps?.nowFn ? deps.nowFn() : Date.now()
          );
          res.statusCode = response.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(paywallPayload));
          return true;
        }
        res.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
        res.setHeader('Content-Type', 'application/json');
        const message = `Échec d'accès au site web (HTTP ${response.status} : ${response.statusText}).`;
        res.end(
          JSON.stringify({
            ok: false,
            success: false,
            status: response.status,
            message,
            error: message,
          })
        );
        return true;
      }

      const html = response.body;
      const pageDom = new JSDOM(html, { url: targetUrl });
      const pageDoc = pageDom.window.document;
      const getAttr = (sel: string, attr: string): string | undefined =>
        pageDoc.querySelector(sel)?.getAttribute(attr) || undefined;
      const getText = (sel: string): string =>
        (pageDoc.querySelector(sel)?.textContent || '').trim();

      let title =
        getAttr('meta[property="og:title"]', 'content') ||
        getAttr('meta[name="twitter:title"]', 'content') ||
        getText('h1') ||
        getText('title') ||
        '';
      title = title.replace(/\s+/g, ' ').trim();

      let image =
        getAttr('meta[property="og:image"]', 'content') ||
        getAttr('meta[name="twitter:image"]', 'content') ||
        getAttr('meta[property="og:image:url"]', 'content') ||
        getAttr('article img', 'src') ||
        getAttr('main img', 'src');

      if (image && !image.startsWith('http://') && !image.startsWith('https://')) {
        try {
          image = new URL(image, targetUrl).toString();
        } catch {
          image = undefined;
        }
      }

      const publisher =
        getAttr('meta[property="og:site_name"]', 'content') ||
        getAttr('meta[name="application-name"]', 'content') ||
        parsedTarget.hostname.replace(/^www\./, '');

      let author: string | undefined =
        getAttr('meta[name="author"]', 'content') ||
        getAttr('meta[property="article:author"]', 'content') ||
        getText('[rel="author"]') ||
        getText('.author, .byline') ||
        undefined;

      const pubdate =
        getAttr('meta[property="article:published_time"]', 'content') ||
        getAttr('meta[name="publish-date"]', 'content') ||
        getAttr('time', 'datetime') ||
        getText('time') ||
        new Date().toISOString();

      const metaFallbackDescription = (
        getAttr('meta[property="og:description"]', 'content') ||
        getAttr('meta[name="description"]', 'content') ||
        getAttr('meta[name="twitter:description"]', 'content') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();

      type ExtractionMethod = 'readability' | 'json-ld' | 'dom-paragraphs' | 'meta-fallback';
      let content = '';
      let paragraphs: string[] = [];
      let extractionMethod: ExtractionMethod = 'readability';
      let bestCandidate: { method: ExtractionMethod; text: string; paragraphs: string[] } | null = null;

      const recordCandidate = (method: ExtractionMethod, text: string, pList: string[]) => {
        const cleaned = text.trim();
        if (!cleaned) return;
        if (!bestCandidate || cleaned.length > bestCandidate.text.length) {
          bestCandidate = { method, text: cleaned, paragraphs: pList };
        }
      };

      try {
        const dom = new JSDOM(html, { url: targetUrl });
        const reader = new Readability(dom.window.document);
        const article = reader.parse();

        if (article && article.textContent && article.textContent.trim().length > 50) {
          if (article.title && (!title || title.length < 5)) {
            title = article.title.replace(/\s+/g, ' ').trim();
          }
          if (article.byline && !author) {
            author = article.byline.trim();
          }

          let rParagraphs: string[] = [];
          if (article.content) {
            const artDom = new JSDOM(article.content);
            rParagraphs = Array.from(artDom.window.document.querySelectorAll('p'))
              .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
              .filter(
                (p) =>
                  p.length > 25 &&
                  !p.toLowerCase().includes('cookie') &&
                  !p.toLowerCase().includes('droits réservés') &&
                  !p.toLowerCase().includes('abonn')
              );
          }

          if (rParagraphs.length < 2) {
            rParagraphs = article.textContent
              .split(/\n\s*\n/)
              .map((p) => p.replace(/\s+/g, ' ').trim())
              .filter((p) => p.length > 25);
          }

          const rText =
            rParagraphs.length > 0 ? rParagraphs.join('\n\n').trim() : article.textContent.trim();
          if (rText.length >= 200) {
            content = rText;
            paragraphs = rParagraphs;
            extractionMethod = 'readability';
          } else {
            recordCandidate('readability', rText, rParagraphs);
          }
        }
      } catch (readabilityError) {
        console.warn('[Scraper] Readability parsing error, running fallback chain:', readabilityError);
      }

      if (content.length < 200) {
        const jsonLdTexts: string[] = [];
        const collectJsonLdText = (node: unknown) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) {
            node.forEach(collectJsonLdText);
            return;
          }
          const obj = node as Record<string, unknown>;
          if (typeof obj.articleBody === 'string' && obj.articleBody.trim().length > 30) {
            jsonLdTexts.push(obj.articleBody.replace(/\s+/g, ' ').trim());
          } else if (typeof obj.description === 'string' && obj.description.trim().length > 30) {
            jsonLdTexts.push(obj.description.replace(/\s+/g, ' ').trim());
          }
          if (obj['@graph']) {
            collectJsonLdText(obj['@graph']);
          }
        };

        for (const el of Array.from(
          pageDoc.querySelectorAll('script[type="application/ld+json"]')
        )) {
          const rawJson = el.innerHTML;
          if (!rawJson) continue;
          try {
            collectJsonLdText(JSON.parse(rawJson));
          } catch {
            // ignore malformed JSON-LD blocks
          }
        }

        const jsonLdCombined = Array.from(new Set(jsonLdTexts))
          .map((t) => stripPrHype(t))
          .filter(Boolean)
          .join('\n\n')
          .trim();
        if (jsonLdCombined.length >= 200) {
          content = jsonLdCombined;
          paragraphs = jsonLdCombined.split(/\n\s*\n/).filter(Boolean);
          extractionMethod = 'json-ld';
        } else {
          recordCandidate('json-ld', jsonLdCombined, jsonLdTexts);
        }
      }

      if (content.length < 200) {
        const domParagraphs = extractCleanDomParagraphs(html);

        const domCombined = domParagraphs.join('\n\n').trim();
        if (domCombined.length >= 200) {
          content = domCombined;
          paragraphs = domParagraphs;
          extractionMethod = 'dom-paragraphs';
        } else {
          recordCandidate('dom-paragraphs', domCombined, domParagraphs);
        }
      }

      if (content.length < 200 && metaFallbackDescription) {
        recordCandidate('meta-fallback', metaFallbackDescription, [metaFallbackDescription]);
      }

      if (content.length < 200 && bestCandidate) {
        const chosen = bestCandidate as {
          method: ExtractionMethod;
          text: string;
          paragraphs: string[];
        };
        content = chosen.text;
        paragraphs = chosen.paragraphs;
        extractionMethod = chosen.method;
      }

      const contentTierMeta =
        getAttr('meta[property="article:content_tier"]', 'content') ||
        getAttr('meta[name="article:content_tier"]', 'content') ||
        getAttr('meta[name="paywall"]', 'content') ||
        null;

      let isAccessibleForFree: boolean | null = null;
      const inspectAccessibleForFree = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(inspectAccessibleForFree);
          return;
        }
        const obj = node as Record<string, unknown>;
        if (obj.isAccessibleForFree === false || obj.isAccessibleForFree === 'false') {
          isAccessibleForFree = false;
        }
        if (obj['@graph']) {
          inspectAccessibleForFree(obj['@graph']);
        }
      };
      for (const el of Array.from(
        pageDoc.querySelectorAll('script[type="application/ld+json"]')
      )) {
        const rawJson = el.innerHTML;
        if (!rawJson) continue;
        try {
          inspectAccessibleForFree(JSON.parse(rawJson));
        } catch {
          // ignore malformed JSON-LD blocks
        }
      }

      const localPaywallCheck = detectPaywallSignals({
        status: response.status,
        html,
        extractedText: content,
        url: currentUrl || targetUrl,
        isAccessibleForFree,
        contentTierMeta,
      });

      if (localPaywallCheck.isPaywalled) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        const message =
          localPaywallCheck.reason ||
          "Article réservé aux abonnés (paywalled) : aucun contournement effectué.";
        res.end(
          JSON.stringify({
            ok: false,
            success: false,
            errorCode: 'PAYWALL_BLOCKED',
            accessStatus: 'paywalled',
            isPaywalled: true,
            paywallReason: localPaywallCheck.reason,
            status: 403,
            url: targetUrl,
            title,
            publisher,
            pubdate,
            ...(image ? { image } : {}),
            canonicalPublisher: normalizeCanonicalPublisher(publisher, targetUrl),
            sourceTier: classifySourceTier({ sourceName: publisher, link: targetUrl }),
            message,
            error: message,
          })
        );
        return true;
      }

      type AllExtractionMethod = ExtractionMethod | 'worldnews-extract';
      let finalExtractionMethod: AllExtractionMethod = extractionMethod;

      const canFallbackThin = deps?.canUseWorldNewsExtractFn
        ? deps.canUseWorldNewsExtractFn()
        : canUseWorldNewsExtract();
      const extractFnThin = deps?.worldNewsExtractFn || extractArticleWithWorldNews;
      if (content.length < 200 && !isBlockedIngestionUrl(targetUrl) && canFallbackThin) {
        console.log(
          `[Scraper] Local extraction < 200 chars (${content.length}) — trying World News /extract-news fallback`
        );
        let wnExtract = getCachedWorldNewsExtract(cacheKey);
        if (!wnExtract) {
          wnExtract = await extractFnThin(targetUrl, {
            fetchImpl: deps?.fetchImpl,
            lookupImpl: deps?.lookupImpl,
          });
          if (wnExtract.ok && wnExtract.text) {
            setCachedWorldNewsExtract(cacheKey, wnExtract);
          }
        }
        if (
          wnExtract.ok &&
          wnExtract.text &&
          (wnExtract.text.length >= 200 || wnExtract.text.length > content.length)
        ) {
          content = wnExtract.text;
          paragraphs = wnExtract.text.split(/\n\s*\n/).filter(Boolean);
          finalExtractionMethod = 'worldnews-extract';
          if (wnExtract.title && (!title || title.length < 5)) {
            title = wnExtract.title;
          }
          if (wnExtract.image && !image) {
            image = wnExtract.image;
          }
          if (wnExtract.author && !author) {
            author = wnExtract.author;
          }
        }
      }

      if (!content || content.length < 50) {
        res.statusCode = 422;
        res.setHeader('Content-Type', 'application/json');
        const message =
          "Aucun corps de texte substantiel n'a pu être extrait de cette page (possible mur d'abonnement, paywall ou rendu dynamique non accessible).";
        res.end(
          JSON.stringify({
            ok: false,
            success: false,
            errorCode: 'EXTRACTION_INSUFFICIENT',
            message,
            error: message,
          })
        );
        return true;
      }

      const finalAccessStatus: SourceAccessStatus =
        finalExtractionMethod === 'worldnews-extract'
          ? 'api_fulltext'
          : localPaywallCheck.accessStatus;

      console.log(
        `[Scraper] Extraction successful (${finalExtractionMethod}, ${content.length} chars, status=${finalAccessStatus})`
      );

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          success: true,
          extractionMethod: finalExtractionMethod,
          accessStatus: finalAccessStatus,
          isPaywalled: false,
          canonicalPublisher: normalizeCanonicalPublisher(publisher, targetUrl),
          sourceTier: classifySourceTier({
            sourceName: publisher,
            link: targetUrl,
            sourceProvider: finalExtractionMethod === 'worldnews-extract' ? 'worldnews' : undefined,
          }),
          url: targetUrl,
          title,
          content,
          image,
          ...(image ? { imageLicenseValidated: false } : {}),
          publisher,
          author,
          pubdate,
          paragraphCount: paragraphs.length,
        })
      );
    } catch (err: unknown) {
      if (err instanceof SafeFetchError) {
        console.warn(`[SSRF Blocked] ${err.code}: ${redactUrlForLog(targetUrl)}`);
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error(
        '[Scraper] Unexpected scrape error:',
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
      sendJsonError(res, 500, "Erreur d'extraction web sur le serveur.");
    }
    return true;
  }

  if (fullUrl.pathname === '/api/fetch-rss') {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const scrapeLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-scrape', scrapeLimit)) {
      return true;
    }

    const rssUrl = fullUrl.searchParams.get('url');
    if (!rssUrl) {
      sendJsonError(res, 400, "Le paramètre 'url' du flux RSS est requis.");
      return true;
    }

    try {
      console.log('[Scraper] Fetching RSS:', redactUrlForLog(rssUrl));
      const xmlText = await fetchFeedLimited(rssUrl, 2 * 1024 * 1024, 15000);
      const parser = new Parser();
      const feed = await parser.parseString(xmlText);

      if (!feed.items || feed.items.length === 0) {
        sendJsonError(res, 404, 'Le flux RSS est valide mais ne comporte aucun article récent.');
        return true;
      }

      const items = feed.items.map((item) => {
        const rawContent =
          (item as any)['content:encoded'] ||
          item.content ||
          item.summary ||
          item.contentSnippet ||
          '';
        let cleanContent = rawContent;
        if (typeof cleanContent === 'string' && cleanContent.includes('<')) {
          const cleanDom = new JSDOM(cleanContent);
          cleanContent = (cleanDom.window.document.body?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
        }

        let image: string | undefined = undefined;
        if (item.enclosure?.url && item.enclosure.type?.startsWith('image')) {
          image = item.enclosure.url;
        } else if (typeof rawContent === 'string' && rawContent.includes('<img')) {
          const match = rawContent.match(/<img[^>]+src=["']([^"']+)["']/i);
          if (match && match[1]) {
            image = match[1];
          }
        }

        return {
          title: item.title || 'Actualité sans titre',
          link: item.link || '',
          pubDate: item.pubDate || item.isoDate || new Date().toISOString(),
          content: cleanContent,
          contentSnippet:
            item.contentSnippet ||
            (typeof cleanContent === 'string' ? cleanContent.slice(0, 250) : ''),
          author: item.creator || (item as any).author,
          image,
        };
      });

      console.log('[Scraper] RSS Extraction successful');

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          title: feed.title || 'Flux RSS',
          description: feed.description || '',
          link: feed.link || rssUrl,
          items,
        })
      );
    } catch (err: unknown) {
      if (err instanceof SafeFetchError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[Scraper] RSS error:', err);
      sendJsonError(res, 502, 'Impossible de récupérer le flux RSS.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/news/sources' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const allSources = loadConfiguredSources();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, sources: allSources }));
    return true;
  }

  if (fullUrl.pathname === '/api/news/sources' && req.method === 'POST') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const scrapeLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-scrape', scrapeLimit)) {
      return true;
    }
    try {
      const body = await readBoundedJsonBody<{ url?: string; category?: string; region?: string; name?: string }>(
        req,
        64 * 1024
      );
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';

      if (!rawUrl) {
        sendJsonError(res, 400, "L'adresse URL du flux RSS est requise.");
        return true;
      }

      const parser = new Parser();
      const xml = await fetchFeedLimited(rawUrl, 2 * 1024 * 1024, 8000);
      const parsedFeed = await parser.parseString(xml);

      if (!parsedFeed || !parsedFeed.items || parsedFeed.items.length === 0) {
        sendJsonError(res, 400, 'Le flux RSS est valide mais ne comporte aucun article récent.');
        return true;
      }

      const category = normalizeNewsCategory(body.category || body.region);
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : parsedFeed.title || 'Flux personnalisé';

      const newSource: NewsSourceConfig = {
        id: `custom-${Date.now()}`,
        name,
        url: rawUrl,
        region: category,
        category,
        enabled: true,
        notes: `Ajouté manuellement par la rédaction (${parsedFeed.items.length} articles)`,
        custom: true,
      };

      saveCustomSource(newSource);
      rssTrendingCache = null;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          source: newSource,
          itemCount: parsedFeed.items.length,
        })
      );
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError || err instanceof SafeFetchError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[NewsSources] Custom RSS validation error:', err);
      sendJsonError(res, 400, 'Impossible de valider ce flux RSS.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/news/sources' && req.method === 'DELETE') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const scrapeLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-scrape', scrapeLimit)) {
      return true;
    }
    try {
      let rawId: unknown = fullUrl.searchParams.get('id') || undefined;
      let rawUrl: unknown = fullUrl.searchParams.get('url') || undefined;

      if (rawId === undefined && rawUrl === undefined) {
        const body = await readBoundedJsonBody<{ id?: unknown; url?: unknown }>(req, 16 * 1024);
        rawId = body?.id;
        rawUrl = body?.url;
      }

      const hasId = rawId !== undefined && rawId !== null && String(rawId).trim() !== '';
      const hasUrl = rawUrl !== undefined && rawUrl !== null && String(rawUrl).trim() !== '';

      if (!hasId && !hasUrl) {
        sendJsonError(res, 400, "L'identifiant 'id' ou l'URL 'url' du flux RSS est requis.");
        return true;
      }

      if (hasId && !isValidSourceId(rawId)) {
        sendJsonError(res, 400, "Format d'identifiant de flux RSS invalide.");
        return true;
      }

      if (hasUrl && (typeof rawUrl !== 'string' || !normalizeCustomSourceUrl(rawUrl))) {
        sendJsonError(res, 400, "Format d'URL de flux RSS invalide (http/https requis).");
        return true;
      }

      const result = deleteCustomSource({
        id: hasId ? (rawId as string).trim() : undefined,
        url: hasUrl ? (rawUrl as string).trim() : undefined,
      });

      if (result.builtinConflict) {
        sendJsonError(res, 403, 'Les flux RSS intégrés par défaut ne peuvent pas être supprimés.');
        return true;
      }

      if (!result.deleted) {
        sendJsonError(res, 404, 'Flux RSS personnalisé introuvable.');
        return true;
      }

      rssTrendingCache = null;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          deleted: result.deleted,
          sources: loadConfiguredSources(),
        })
      );
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[NewsSources] Custom RSS delete error:', err);
      sendJsonError(res, 400, 'Impossible de supprimer ce flux RSS.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/news/sources' && req.method === 'PATCH') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const scrapeLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-scrape', scrapeLimit)) {
      return true;
    }
    try {
      const body = await readBoundedJsonBody<{
        id?: unknown;
        url?: unknown;
        enabled?: unknown;
      }>(req, 16 * 1024);

      if (typeof body?.enabled !== 'boolean') {
        sendJsonError(res, 400, "Le champ booléen 'enabled' est requis.");
        return true;
      }

      const hasId = body.id !== undefined && body.id !== null && String(body.id).trim() !== '';
      const hasUrl = body.url !== undefined && body.url !== null && String(body.url).trim() !== '';

      if (!hasId && !hasUrl) {
        sendJsonError(res, 400, "L'identifiant 'id' ou l'URL 'url' du flux RSS est requis.");
        return true;
      }

      if (hasId && !isValidSourceId(body.id)) {
        sendJsonError(res, 400, "Format d'identifiant de flux RSS invalide.");
        return true;
      }

      if (hasUrl && (typeof body.url !== 'string' || !normalizeCustomSourceUrl(body.url))) {
        sendJsonError(res, 400, "Format d'URL de flux RSS invalide (http/https requis).");
        return true;
      }

      const result = updateCustomSourceEnabled({
        id: hasId ? (body.id as string).trim() : undefined,
        url: hasUrl ? (body.url as string).trim() : undefined,
        enabled: body.enabled,
      });

      if (result.builtinConflict) {
        sendJsonError(
          res,
          403,
          'Les flux RSS intégrés par défaut ne peuvent pas être modifiés via cette route.'
        );
        return true;
      }

      if (!result.updated) {
        sendJsonError(res, 404, 'Flux RSS personnalisé introuvable.');
        return true;
      }

      rssTrendingCache = null;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          source: result.updated,
          sources: loadConfiguredSources(),
        })
      );
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      console.error('[NewsSources] Custom RSS toggle error:', err);
      sendJsonError(res, 400, 'Impossible de modifier ce flux RSS.');
    }
    return true;
  }

  if (fullUrl.pathname === '/api/news/worldnews-quota' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(getWorldNewsQuotaStatus()));
    return true;
  }

  if (fullUrl.pathname === '/api/news/worldnews' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const newsLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-discovery', newsLimit)) {
      return true;
    }
    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';
    const categories = fullUrl.searchParams.get('categories') || undefined;
    const sourceCountry =
      fullUrl.searchParams.get('source-country') ||
      fullUrl.searchParams.get('sourceCountry') ||
      undefined;
    const language = fullUrl.searchParams.get('language') || 'fr';
    const numberParam = fullUrl.searchParams.get('number');
    const count = numberParam ? Number(numberParam) : 25;

    const wnResult = await fetchWorldNewsSearch({
      language,
      categories,
      sourceCountry,
      number: count,
      forceRefresh,
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps?.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
    });

    const groupedItems = wnResult.items.length > 0 ? groupSimilarNews(wnResult.items, 0.4) : [];
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: wnResult.ok,
        configured: wnResult.configured,
        items: wnResult.items,
        groupedItems,
        cachedAt: wnResult.cachedAt,
        isCached: wnResult.isCached,
        exhausted: wnResult.exhausted || false,
        rateLimited: wnResult.rateLimited || false,
        quota: getWorldNewsQuotaStatus(),
        ...(wnResult.error ? { error: wnResult.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/news/mediastack-quota' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(getMediastackQuotaStatus()));
    return true;
  }

  if (fullUrl.pathname === '/api/news/mediastack' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const newsLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-discovery', newsLimit)) {
      return true;
    }
    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';
    const languages = fullUrl.searchParams.get('languages') || 'fr';
    const limitParam = fullUrl.searchParams.get('limit');
    const limit = limitParam ? Number(limitParam) : 50;

    const msResult = await fetchMediastackNews({
      languages,
      limit,
      forceRefresh,
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps?.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
    });

    const groupedItems = msResult.items.length > 0 ? groupSimilarNews(msResult.items, 0.4) : [];
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: msResult.ok,
        configured: msResult.configured,
        items: msResult.items,
        groupedItems,
        cachedAt: msResult.cachedAt,
        isCached: msResult.isCached,
        exhausted: msResult.exhausted || false,
        quota: getMediastackQuotaStatus(),
        ...(msResult.error ? { error: msResult.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/news/gdelt-context') {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const newsLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-discovery', newsLimit)) {
      return true;
    }
    const query = (
      fullUrl.searchParams.get('query') ||
      fullUrl.searchParams.get('q') ||
      ''
    ).trim();
    if (!query) {
      sendJsonError(res, 400, "Le paramètre 'query' est requis pour interroger GDELT DOC 2.0.");
      return true;
    }
    const timespan = fullUrl.searchParams.get('timespan') || '7d';
    const mode = fullUrl.searchParams.get('mode') || 'timelinevol';
    const maxRecords = fullUrl.searchParams.get('maxrecords') || undefined;
    const rawTimeout = fullUrl.searchParams.get('timeoutMs');
    const parsedTimeout = rawTimeout ? Number(rawTimeout) : NaN;
    const gdeltTimeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 30_000
        ? Math.floor(parsedTimeout)
        : GDELT_REQUEST_TIMEOUT_MS;
    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';

    const gdeltRes = await fetchGdeltCoverageContext({
      query,
      timespan,
      mode,
      ...(maxRecords ? { maxRecords } : {}),
      timeoutMs: gdeltTimeoutMs,
      forceRefresh,
      ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps?.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
    });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(gdeltRes));
    return true;
  }

  if (fullUrl.pathname === '/api/news/trending' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const newsLimit = getConfiguredHourlyQuota('NEWS_SCRAPE_RATE_LIMIT_PER_HOUR', 120);
    if (!enforcePerIpRateLimit(req, res, 'news-discovery', newsLimit)) {
      return true;
    }
    const forceRefresh =
      fullUrl.searchParams.get('refresh') === 'true' || fullUrl.searchParams.get('refresh') === '1';

    let rssRawItems: RawNewsItem[];
    let rssSourcesReport: Array<{
      id: string;
      name: string;
      region: string;
      category: NewsCategory;
      ok: boolean;
      count: number;
      error?: string;
    }>;
    let cachedAt: string;
    let cacheAgeMinutes = 0;
    let isCached = false;

    if (!forceRefresh && rssTrendingCache && Date.now() - rssTrendingCache.timestamp < CACHE_DURATION_MS) {
      rssRawItems = rssTrendingCache.data.rawItems;
      rssSourcesReport = rssTrendingCache.data.sources;
      cachedAt = rssTrendingCache.data.cachedAt;
      cacheAgeMinutes = Math.floor((Date.now() - rssTrendingCache.timestamp) / 60000);
      isCached = true;
    } else {
      const allSources = loadConfiguredSources();
      const enabledSources = allSources.filter((s) => s.enabled);
      const parser = new Parser();

      const feedResults = await Promise.allSettled(
        enabledSources.map(async (src) => {
          const xml = await fetchFeedLimited(src.url, 2 * 1024 * 1024, 8000, {
            fetchImpl: deps?.fetchImpl,
            lookupImpl: deps?.lookupImpl,
          });
          const feed = await parser.parseString(xml);
          const srcCategory = normalizeNewsCategory(src.category || src.region);
          const items: RawNewsItem[] = (feed.items || []).map((item, idx) => {
            const title = (item.title || 'Actualité sans titre').replace(/\s+/g, ' ').trim();
            const rawDesc =
              (item as { description?: string }).description ||
              item.summary ||
              item.contentSnippet ||
              '';
            const cleanSnippet = rawDesc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            const itemLink = item.link || '';
            return {
              id: `${src.id}-${idx}-${Date.now().toString(36)}`,
              title,
              link: itemLink,
              pubDate: item.pubDate || item.isoDate || new Date().toISOString(),
              eventDate: extractEventDateHint(`${title} ${cleanSnippet}`),
              source: src.name,
              sourceId: src.id,
              sourceProvider: 'rss',
              region: srcCategory,
              category: srcCategory,
              contentSnippet: cleanSnippet || undefined,
              description: cleanSnippet || undefined,
              ...(src.sourceTier ? { sourceTier: src.sourceTier } : {}),
              canonicalPublisher: normalizeCanonicalPublisher(src.name, itemLink || src.url, src.id),
            };
          });

          return { source: src, items };
        })
      );

      rssSourcesReport = [];
      rssRawItems = [];

      feedResults.forEach((resItem, i) => {
        const src = enabledSources[i];
        const srcCategory = normalizeNewsCategory(src.category || src.region);
        if (resItem.status === 'fulfilled') {
          rssSourcesReport.push({
            id: src.id,
            name: src.name,
            region: srcCategory,
            category: srcCategory,
            ok: true,
            count: resItem.value.items.length,
          });
          rssRawItems.push(...resItem.value.items);
        } else {
          rssSourcesReport.push({
            id: src.id,
            name: src.name,
            region: srcCategory,
            category: srcCategory,
            ok: false,
            count: 0,
            error: resItem.reason instanceof Error ? resItem.reason.message : String(resItem.reason),
          });
        }
      });

      cachedAt = new Date().toISOString();
      rssTrendingCache = {
        data: {
          rawItems: rssRawItems,
          sources: rssSourcesReport,
          cachedAt,
        },
        timestamp: Date.now(),
      };
    }

    const sourcesReport = [...rssSourcesReport];
    let mergedRawItems = [...rssRawItems];

    if (resolveWorldNewsApiKey()) {
      const wnRes = await fetchWorldNewsSearch({
        language: 'fr',
        number: 25,
        forceRefresh: false,
        ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps?.lookupImpl ? { lookupImpl: deps.lookupImpl } : {}),
      });
      if (wnRes.items.length > 0) {
        mergedRawItems = [...rssRawItems, ...wnRes.items];
      }
      sourcesReport.push({
        id: 'worldnews-api',
        name: 'World News API (FR)',
        region: 'france',
        category: 'france',
        ok: wnRes.ok || wnRes.items.length > 0,
        count: wnRes.items.length,
        ...(wnRes.error ? { error: wnRes.error } : {}),
      });
    }

    const groupedItems = groupSimilarNews(mergedRawItems, 0.4);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        items: groupedItems,
        sources: sourcesReport,
        cachedAt,
        cacheAgeMinutes,
        isCached,
        worldNewsQuota: getWorldNewsQuotaStatus(),
      })
    );
    return true;
  }

  return false;
}
