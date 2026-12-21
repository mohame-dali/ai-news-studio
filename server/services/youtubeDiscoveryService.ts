import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, URLSearchParams } from 'node:url';
import { loadEnvFiles } from '../env.ts';

export type YouTubeDiscoveryInput = {
  storyId: string; // client-side correlation ID only
  storyTitle: string;
  facts: string[];
  editorialBeats?: {
    quoi?: string;
    pourquoi?: string;
    pourLaFrance?: string;
  };
  publishedAt?: string;
  windowDaysBefore?: number; // default: 7
  windowDaysAfter?: number;  // default: 3
  language?: "fr";
  maxResults?: number; // clamp to <= 10
  captionsOnly?: boolean; // default: false
};

export interface YouTubeQuotaStatus {
  configured: boolean;
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
  resetsAt: string;
  timezone: 'America/Los_Angeles';
}

export interface YouTubeResearchCandidate {
  videoId: string;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  thumbnailUrl: string;
  watchUrl: string;
  durationSeconds: number;
  durationFormatted: string;
  viewCount: number;
  hasCaptions: boolean;
  relevanceScore: number;
  matchedTerms: string[];
  researchOnly: true;
  embedAllowed: false;
  autoPublishAllowed: false;
  rightsStatus: 'reference_only_unverified';
}

export interface YouTubeDiscoveryResponse {
  success: boolean;
  storyId: string;
  configured: boolean;
  query: string;
  publishedAfter: string;
  publishedBefore: string;
  maxResults: number;
  captionsOnly: boolean;
  items: YouTubeResearchCandidate[];
  quota: YouTubeQuotaStatus;
  researchNotice: string;
  error?: string;
  statusCode?: number;
}

export interface SrtCue {
  index: number;
  startSeconds: number;
  endSeconds: number;
  startTimecode: string;
  endTimecode: string;
  text: string;
}

export interface ParsedSrtResult {
  cues: SrtCue[];
  fullText: string;
  cueCount: number;
  totalDurationSeconds: number;
}

export interface WhisperCommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type WhisperCommandRunner = (
  command: string,
  args: string[],
  options: { timeoutMs: number; cwd?: string }
) => Promise<WhisperCommandResult>;

export interface WhisperTranscriptionResult {
  success: boolean;
  storyId?: string;
  language: string;
  fileName: string;
  fileSizeBytes: number;
  transcriptText: string;
  cues: SrtCue[];
  srtRaw?: string;
  durationSeconds: number;
}

export class YouTubeValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'YouTubeValidationError';
    this.statusCode = statusCode;
  }
}

export const YOUTUBE_SEARCH_COST = 100;
export const YOUTUBE_VIDEOS_COST = 1;
export const DEFAULT_YOUTUBE_DAILY_QUOTA = 10_000;
export const DEFAULT_WHISPER_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const DEFAULT_WHISPER_TIMEOUT_MS = 120_000;

const ALLOWED_WHISPER_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.flac',
  '.webm',
  '.mp4',
  '.mov',
  '.mkv',
]);

const ALLOWED_WHISPER_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/flac',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/x-matroska',
  'application/ogg',
]);

const FRENCH_STOPWORDS = new Set([
  'les', 'des', 'une', 'est', 'sont', 'dans', 'pour', 'avec', 'par', 'sur', 'aux', 'qui', 'que',
  'quoi', 'dont', 'mais', 'donc', 'etre', 'avoir', 'fait', 'plus', 'moins', 'entre', 'vers',
  'apres', 'avant', 'selon', 'cette', 'ces', 'son', 'ses', 'leur', 'leurs', 'tout', 'tous',
  'toute', 'toutes', 'comme', 'nous', 'vous', 'ils', 'elles', 'france', 'french',
]);

// Dedicated strict SRT timing regex: requires HH:MM:SS,mmm --> HH:MM:SS,mmm (comma separator, 00-59 min/sec)
const STRICT_SRT_TIMING_REGEX =
  /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3})\s+-->\s+(\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/;

let quotaUsed = 0;
let quotaResetEpochMs = 0;

function getPacificDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second,
  };
}

/**
 * Computes the next midnight in Pacific Time (`America/Los_Angeles`),
 * accurately accounting for PST (UTC-8) and PDT (UTC-7) transitions,
 * formatted as an RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:mm:ssZ`).
 */
export function getNextPacificMidnightUtcIso(now: Date = new Date()): string {
  const pacificNow = getPacificDateParts(now);
  const nextLocalDateUtc = new Date(
    Date.UTC(pacificNow.year, pacificNow.month - 1, pacificNow.day + 1, 0, 0, 0)
  );
  const targetYear = nextLocalDateUtc.getUTCFullYear();
  const targetMonth = nextLocalDateUtc.getUTCMonth() + 1;
  const targetDay = nextLocalDateUtc.getUTCDate();

  // Midnight in America/Los_Angeles is either 07:00:00Z (PDT) or 08:00:00Z (PST).
  // Probe exact UTC candidates and verify formatted LA wall-clock time is 00:00:00 on target date.
  for (const utcHour of [7, 8, 6, 9]) {
    const candidateMs = Date.UTC(targetYear, targetMonth - 1, targetDay, utcHour, 0, 0);
    const candidateDate = new Date(candidateMs);
    const laParts = getPacificDateParts(candidateDate);
    if (
      laParts.year === targetYear &&
      laParts.month === targetMonth &&
      laParts.day === targetDay &&
      laParts.hour === 0 &&
      laParts.minute === 0 &&
      laParts.second === 0
    ) {
      return candidateDate.toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
  }

  // Fallback offset convergence if rules ever shift outside UTC-6..UTC-9
  const approxUtcMs = Date.UTC(targetYear, targetMonth - 1, targetDay, 8, 0, 0);
  const approxParts = getPacificDateParts(new Date(approxUtcMs));
  const renderedLocalAsUtcMs = Date.UTC(
    approxParts.year,
    approxParts.month - 1,
    approxParts.day,
    approxParts.hour,
    approxParts.minute,
    approxParts.second
  );
  const targetLocalAsUtcMs = Date.UTC(targetYear, targetMonth - 1, targetDay, 0, 0, 0);
  const exactMs = approxUtcMs + (targetLocalAsUtcMs - renderedLocalAsUtcMs);
  return new Date(exactMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function resolveYouTubeApiKey(): string | undefined {
  loadEnvFiles();
  const key = process.env.YOUTUBE_API_KEY?.trim();
  return key || undefined;
}

export function getYouTubeDailyQuotaLimit(): number {
  loadEnvFiles();
  const parsed = Number(process.env.YOUTUBE_DAILY_QUOTA_LIMIT);
  return Number.isFinite(parsed) && parsed >= 100
    ? Math.floor(parsed)
    : DEFAULT_YOUTUBE_DAILY_QUOTA;
}

export function sanitizeYouTubeError(raw: string, apiKey?: string): string {
  let clean = raw || 'Erreur YouTube Data API v3.';
  const secret = apiKey || process.env.YOUTUBE_API_KEY?.trim();
  if (secret) {
    clean = clean.split(secret).join('[REDACTED]');
    clean = clean.split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return clean
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(AIza[0-9A-Za-z_-]{10,})/g, '[REDACTED]');
}

function refreshQuotaWindow(now: Date = new Date()): string {
  const nextResetIso = getNextPacificMidnightUtcIso(now);
  const nextResetMs = Date.parse(nextResetIso);
  if (quotaResetEpochMs === 0 || now.getTime() >= quotaResetEpochMs) {
    quotaUsed = 0;
    quotaResetEpochMs = nextResetMs;
  }
  return nextResetIso;
}

export function resetYouTubeQuotaForTesting(): void {
  quotaUsed = 0;
  quotaResetEpochMs = 0;
}

export function getYouTubeQuotaStatus(now: Date = new Date()): YouTubeQuotaStatus {
  const resetsAt = refreshQuotaWindow(now);
  const limit = getYouTubeDailyQuotaLimit();
  const used = Math.min(limit, Math.max(0, quotaUsed));
  const remaining = Math.max(0, limit - used);
  return {
    configured: Boolean(resolveYouTubeApiKey()),
    used,
    limit,
    remaining,
    exhausted: remaining < YOUTUBE_SEARCH_COST + YOUTUBE_VIDEOS_COST,
    resetsAt,
    timezone: 'America/Los_Angeles',
  };
}

function recordQuotaUsage(units: number, now: Date = new Date()): void {
  refreshQuotaWindow(now);
  quotaUsed += Math.max(0, Math.floor(units));
}

function tokenizeTerms(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !FRENCH_STOPWORDS.has(token));
}

export function buildYouTubeSearchQuery(input: YouTubeDiscoveryInput): string {
  const cleanTitle = (input.storyTitle || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[«»"'`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const seen = new Set(tokenizeTerms(cleanTitle));
  const extraTerms: string[] = [];

  const candidateTexts = [
    ...(Array.isArray(input.facts) ? input.facts : []),
    input.editorialBeats?.quoi || '',
    input.editorialBeats?.pourquoi || '',
    input.editorialBeats?.pourLaFrance || '',
  ];

  for (const text of candidateTexts) {
    for (const token of tokenizeTerms(text)) {
      if (!seen.has(token)) {
        seen.add(token);
        extraTerms.push(token);
        if (extraTerms.length >= 5) break;
      }
    }
    if (extraTerms.length >= 5) break;
  }

  const combined = [cleanTitle, ...extraTerms].filter(Boolean).join(' ').trim();
  return combined.slice(0, 140).trim();
}

export function computeYouTubeSearchWindow(
  input: Pick<YouTubeDiscoveryInput, 'publishedAt' | 'windowDaysBefore' | 'windowDaysAfter'>,
  now: Date = new Date()
): { publishedAfter: string; publishedBefore: string } {
  const parsedAnchor = input.publishedAt ? Date.parse(input.publishedAt) : NaN;
  const anchorMs = Number.isFinite(parsedAnchor) ? parsedAnchor : now.getTime();

  const rawBefore =
    typeof input.windowDaysBefore === 'number' && Number.isFinite(input.windowDaysBefore)
      ? input.windowDaysBefore
      : 7;
  const rawAfter =
    typeof input.windowDaysAfter === 'number' && Number.isFinite(input.windowDaysAfter)
      ? input.windowDaysAfter
      : 3;

  const daysBefore = Math.max(0, Math.min(90, Math.floor(rawBefore)));
  const daysAfter = Math.max(0, Math.min(30, Math.floor(rawAfter)));

  const dayMs = 24 * 60 * 60 * 1000;
  const publishedAfter = new Date(anchorMs - daysBefore * dayMs)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');
  const publishedBefore = new Date(anchorMs + daysAfter * dayMs)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');

  return { publishedAfter, publishedBefore };
}

export function validateYouTubeDiscoveryInput(raw: unknown): YouTubeDiscoveryInput {
  if (!raw || typeof raw !== 'object') {
    throw new YouTubeValidationError('Requête YouTube invalide : objet JSON attendu.');
  }
  const obj = raw as Record<string, unknown>;

  const storyId = typeof obj.storyId === 'string' ? obj.storyId.trim() : '';
  if (!storyId || storyId.length > 200) {
    throw new YouTubeValidationError(
      'Le champ `storyId` (identifiant de corrélation client) est obligatoire.'
    );
  }

  const storyTitle = typeof obj.storyTitle === 'string' ? obj.storyTitle.trim() : '';
  if (!storyTitle || storyTitle.length < 3) {
    throw new YouTubeValidationError('Le titre du sujet (`storyTitle`) est obligatoire.');
  }

  const facts = Array.isArray(obj.facts)
    ? obj.facts
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 20)
    : [];

  let editorialBeats: YouTubeDiscoveryInput['editorialBeats'];
  if (obj.editorialBeats && typeof obj.editorialBeats === 'object') {
    const beats = obj.editorialBeats as Record<string, unknown>;
    editorialBeats = {
      ...(typeof beats.quoi === 'string' && beats.quoi.trim() ? { quoi: beats.quoi.trim() } : {}),
      ...(typeof beats.pourquoi === 'string' && beats.pourquoi.trim()
        ? { pourquoi: beats.pourquoi.trim() }
        : {}),
      ...(typeof beats.pourLaFrance === 'string' && beats.pourLaFrance.trim()
        ? { pourLaFrance: beats.pourLaFrance.trim() }
        : {}),
    };
  }

  const rawMax =
    typeof obj.maxResults === 'number' && Number.isFinite(obj.maxResults)
      ? Math.floor(obj.maxResults)
      : 6;
  const maxResults = Math.max(1, Math.min(10, rawMax));

  const windowDaysBefore =
    typeof obj.windowDaysBefore === 'number' && Number.isFinite(obj.windowDaysBefore)
      ? Math.max(0, Math.min(90, Math.floor(obj.windowDaysBefore)))
      : 7;

  const windowDaysAfter =
    typeof obj.windowDaysAfter === 'number' && Number.isFinite(obj.windowDaysAfter)
      ? Math.max(0, Math.min(30, Math.floor(obj.windowDaysAfter)))
      : 3;

  const publishedAt =
    typeof obj.publishedAt === 'string' && obj.publishedAt.trim()
      ? obj.publishedAt.trim()
      : undefined;

  return {
    storyId,
    storyTitle,
    facts,
    editorialBeats,
    publishedAt,
    windowDaysBefore,
    windowDaysAfter,
    language: 'fr',
    maxResults,
    captionsOnly: obj.captionsOnly === true,
  };
}

export function parseIso8601DurationSeconds(isoDuration?: string | null): number {
  if (!isoDuration || typeof isoDuration !== 'string') return 0;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(isoDuration.trim());
  if (!match) return 0;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  return hours * 3600 + minutes * 60 + seconds;
}

export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function isSafeYouTubeVideoId(videoId: string): boolean {
  return /^[A-Za-z0-9_-]{6,32}$/.test(videoId);
}

function sanitizeHttpThumbnail(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export async function discoverYouTubeResearchVideos(
  rawInput: unknown,
  options: {
    fetchImpl?: typeof fetch;
    now?: Date;
    apiKeyOverride?: string;
  } = {}
): Promise<YouTubeDiscoveryResponse> {
  const input = validateYouTubeDiscoveryInput(rawInput);
  const now = options.now ?? new Date();
  const apiKey = options.apiKeyOverride?.trim() || resolveYouTubeApiKey();
  const query = buildYouTubeSearchQuery(input);
  const { publishedAfter, publishedBefore } = computeYouTubeSearchWindow(input, now);
  const maxResults = Math.max(1, Math.min(10, input.maxResults ?? 6));
  const captionsOnly = input.captionsOnly === true;

  if (!apiKey) {
    return {
      success: false,
      storyId: input.storyId,
      configured: false,
      query,
      publishedAfter,
      publishedBefore,
      maxResults,
      captionsOnly,
      items: [],
      quota: getYouTubeQuotaStatus(now),
      researchNotice:
        'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
      error: 'Clé YouTube Data API v3 (`YOUTUBE_API_KEY`) non configurée côté serveur.',
      statusCode: 503,
    };
  }

  const quotaBefore = getYouTubeQuotaStatus(now);
  if (quotaBefore.remaining < YOUTUBE_SEARCH_COST + YOUTUBE_VIDEOS_COST) {
    return {
      success: false,
      storyId: input.storyId,
      configured: true,
      query,
      publishedAfter,
      publishedBefore,
      maxResults,
      captionsOnly,
      items: [],
      quota: quotaBefore,
      researchNotice:
        'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
      error: `Quota journalier YouTube Data API v3 épuisé. Réinitialisation à minuit heure du Pacifique (${quotaBefore.resetsAt}).`,
      statusCode: 429,
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;

  const searchParams = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    q: query,
    publishedAfter,
    publishedBefore,
    relevanceLanguage: input.language || 'fr',
    maxResults: String(maxResults),
    safeSearch: 'moderate',
    key: apiKey,
  });
  if (captionsOnly) {
    searchParams.set('videoCaption', 'closedCaption');
  }

  const searchUrl = `https://www.googleapis.com/youtube/v3/search?${searchParams.toString()}`;
  let searchData: {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        title?: string;
        description?: string;
        channelId?: string;
        channelTitle?: string;
        publishedAt?: string;
        thumbnails?: {
          high?: { url?: string };
          medium?: { url?: string };
          default?: { url?: string };
        };
      };
    }>;
  };

  try {
    const searchRes = await fetchImpl(searchUrl, {
      headers: { Accept: 'application/json' },
    });
    recordQuotaUsage(YOUTUBE_SEARCH_COST, now);

    if (!searchRes.ok) {
      const errText = await searchRes.text().catch(() => '');
      const cleanErr = sanitizeYouTubeError(errText, apiKey);
      const isQuota = searchRes.status === 403 && /quota/i.test(cleanErr);
      if (isQuota) {
        quotaUsed = getYouTubeDailyQuotaLimit();
      }
      return {
        success: false,
        storyId: input.storyId,
        configured: true,
        query,
        publishedAfter,
        publishedBefore,
        maxResults,
        captionsOnly,
        items: [],
        quota: getYouTubeQuotaStatus(now),
        researchNotice:
          'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
        error: isQuota
          ? `Quota YouTube Data API v3 dépassé. Réinitialisation prévue le ${getNextPacificMidnightUtcIso(now)}.`
          : `Erreur YouTube search.list (HTTP ${searchRes.status}) : ${cleanErr.slice(0, 220)}`,
        statusCode: isQuota ? 429 : 502,
      };
    }

    searchData = (await searchRes.json()) as typeof searchData;
  } catch (err) {
    return {
      success: false,
      storyId: input.storyId,
      configured: true,
      query,
      publishedAfter,
      publishedBefore,
      maxResults,
      captionsOnly,
      items: [],
      quota: getYouTubeQuotaStatus(now),
      researchNotice:
        'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
      error: `Impossible de joindre YouTube Data API v3 : ${sanitizeYouTubeError(
        err instanceof Error ? err.message : String(err),
        apiKey
      )}`,
      statusCode: 502,
    };
  }

  const candidateIds: string[] = [];
  const searchSnippetMap = new Map<
    string,
    NonNullable<NonNullable<typeof searchData.items>[number]['snippet']>
  >();

  for (const entry of searchData.items || []) {
    const vid = entry?.id?.videoId?.trim() || '';
    if (vid && isSafeYouTubeVideoId(vid) && !searchSnippetMap.has(vid)) {
      candidateIds.push(vid);
      if (entry.snippet) {
        searchSnippetMap.set(vid, entry.snippet);
      }
    }
  }

  if (candidateIds.length === 0) {
    return {
      success: true,
      storyId: input.storyId,
      configured: true,
      query,
      publishedAfter,
      publishedBefore,
      maxResults,
      captionsOnly,
      items: [],
      quota: getYouTubeQuotaStatus(now),
      researchNotice:
        'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
    };
  }

  // Single batched videos.list call to enrich all search candidates
  const videosParams = new URLSearchParams({
    part: 'snippet,contentDetails,statistics',
    id: candidateIds.join(','),
    key: apiKey,
  });
  const videosUrl = `https://www.googleapis.com/youtube/v3/videos?${videosParams.toString()}`;

  type EnrichedVideoItem = {
    id?: string;
    snippet?: {
      title?: string;
      description?: string;
      channelId?: string;
      channelTitle?: string;
      publishedAt?: string;
      thumbnails?: {
        high?: { url?: string };
        medium?: { url?: string };
        default?: { url?: string };
      };
    };
    contentDetails?: {
      duration?: string;
      caption?: string;
    };
    statistics?: {
      viewCount?: string;
    };
  };

  let videosMap = new Map<string, EnrichedVideoItem>();

  try {
    const videosRes = await fetchImpl(videosUrl, {
      headers: { Accept: 'application/json' },
    });
    recordQuotaUsage(YOUTUBE_VIDEOS_COST, now);

    if (!videosRes.ok) {
      const errText = await videosRes.text().catch(() => '');
      return {
        success: false,
        storyId: input.storyId,
        configured: true,
        query,
        publishedAfter,
        publishedBefore,
        maxResults,
        captionsOnly,
        items: [],
        quota: getYouTubeQuotaStatus(now),
        researchNotice:
          'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
        error: `Erreur YouTube videos.list (HTTP ${videosRes.status}) : ${sanitizeYouTubeError(errText, apiKey).slice(0, 220)}`,
        statusCode: videosRes.status === 403 ? 429 : 502,
      };
    }

    const videosJson = (await videosRes.json()) as { items?: EnrichedVideoItem[] };
    for (const v of videosJson.items || []) {
      const id = v.id?.trim() || '';
      if (id && isSafeYouTubeVideoId(id)) {
        videosMap.set(id, v);
      }
    }
  } catch (err) {
    return {
      success: false,
      storyId: input.storyId,
      configured: true,
      query,
      publishedAfter,
      publishedBefore,
      maxResults,
      captionsOnly,
      items: [],
      quota: getYouTubeQuotaStatus(now),
      researchNotice:
        'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique.',
      error: `Échec de l’enrichissement YouTube videos.list : ${sanitizeYouTubeError(
        err instanceof Error ? err.message : String(err),
        apiKey
      )}`,
      statusCode: 502,
    };
  }

  const queryTokens = Array.from(
    new Set([
      ...tokenizeTerms(input.storyTitle),
      ...input.facts.flatMap((f) => tokenizeTerms(f)),
      ...tokenizeTerms(input.editorialBeats?.quoi || ''),
      ...tokenizeTerms(input.editorialBeats?.pourquoi || ''),
      ...tokenizeTerms(input.editorialBeats?.pourLaFrance || ''),
    ])
  );

  const items: YouTubeResearchCandidate[] = [];
  for (const videoId of candidateIds) {
    const searchSnippet = searchSnippetMap.get(videoId);
    const enriched = videosMap.get(videoId);
    const snippet = enriched?.snippet || searchSnippet || {};
    const hasCaptions = enriched?.contentDetails?.caption === 'true';

    if (captionsOnly && !hasCaptions) {
      continue;
    }

    const title = (snippet.title || 'Vidéo sans titre').trim();
    const description = (snippet.description || '').trim().slice(0, 500);
    const channelTitle = (snippet.channelTitle || 'Chaîne inconnue').trim();
    const channelId = (snippet.channelId || '').trim();
    const videoPublishedAt = (snippet.publishedAt || '').trim();
    const durationSeconds = parseIso8601DurationSeconds(enriched?.contentDetails?.duration);
    const viewCountRaw = Number(enriched?.statistics?.viewCount);
    const viewCount = Number.isFinite(viewCountRaw) && viewCountRaw >= 0 ? Math.floor(viewCountRaw) : 0;

    const hayTokens = new Set([...tokenizeTerms(title), ...tokenizeTerms(description)]);
    const matchedTerms = queryTokens.filter((token) => hayTokens.has(token));
    const overlapScore =
      queryTokens.length > 0 ? Math.min(70, (matchedTerms.length / Math.min(8, queryTokens.length)) * 70) : 35;
    const captionBonus = hasCaptions ? 15 : 0;
    const durationBonus = durationSeconds >= 45 && durationSeconds <= 1800 ? 15 : 5;
    const relevanceScore = Math.round(Math.min(100, overlapScore + captionBonus + durationBonus));

    const thumbUrl = sanitizeHttpThumbnail(
      snippet.thumbnails?.high?.url ||
        snippet.thumbnails?.medium?.url ||
        snippet.thumbnails?.default?.url
    );

    items.push({
      videoId,
      title,
      description,
      channelId,
      channelTitle,
      publishedAt: videoPublishedAt,
      thumbnailUrl: thumbUrl,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      durationSeconds,
      durationFormatted: formatDurationCompact(durationSeconds),
      viewCount,
      hasCaptions,
      relevanceScore,
      matchedTerms: matchedTerms.slice(0, 8),
      researchOnly: true,
      embedAllowed: false,
      autoPublishAllowed: false,
      rightsStatus: 'reference_only_unverified',
    });
  }

  items.sort((a, b) => b.relevanceScore - a.relevanceScore);

  return {
    success: true,
    storyId: input.storyId,
    configured: true,
    query,
    publishedAfter,
    publishedBefore,
    maxResults,
    captionsOnly,
    items: items.slice(0, maxResults),
    quota: getYouTubeQuotaStatus(now),
    researchNotice:
      'Recherche documentaire uniquement : aucun téléchargement, aucune intégration ni publication automatique sans certification explicite des droits.',
  };
}

function srtTimestampToSeconds(
  hoursStr: string,
  minutesStr: string,
  secondsStr: string,
  millisStr: string
): number {
  const hours = Number(hoursStr);
  const minutes = Number(minutesStr);
  const seconds = Number(secondsStr);
  const millis = Number(millisStr);
  return Number((hours * 3600 + minutes * 60 + seconds + millis / 1000).toFixed(3));
}

/**
 * Dedicated strict SubRip (.srt) parser.
 * - Requires numeric cue index line
 * - Requires strict `HH:MM:SS,mmm --> HH:MM:SS,mmm` timing line (comma milliseconds only)
 * - Rejects WebVTT headers/dot-timestamps and malformed timing lines with clear French errors
 * - Preserves original cue text lines verbatim
 */
export function parseSrtTranscript(rawSrt: string): ParsedSrtResult {
  if (typeof rawSrt !== 'string' || rawSrt.trim().length === 0) {
    throw new YouTubeValidationError('Le contenu SRT fourni est vide.');
  }

  const withoutBom = rawSrt.charCodeAt(0) === 0xfeff ? rawSrt.slice(1) : rawSrt;
  const normalizedLineEndings = withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmedLeading = normalizedLineEndings.trimStart();

  if (/^WEBVTT\b/i.test(trimmedLeading)) {
    throw new YouTubeValidationError(
      'Format WebVTT détecté : seul le format SRT strict (`HH:MM:SS,mmm --> HH:MM:SS,mmm` avec virgule) est accepté.'
    );
  }

  const blocks = normalizedLineEndings
    .trim()
    .split(/\n{2,}/)
    .filter((block) => block.trim().length > 0);

  if (blocks.length === 0) {
    throw new YouTubeValidationError('Aucun sous-titre SRT valide détecté.');
  }

  const cues: SrtCue[] = [];

  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
    const lines = blocks[blockIdx].split('\n');
    if (lines.length < 3) {
      throw new YouTubeValidationError(
        `Bloc SRT #${blockIdx + 1} incomplet : index numérique, ligne de minutage et texte sont requis.`
      );
    }

    const indexLine = lines[0].trim();
    if (!/^\d+$/.test(indexLine) || Number(indexLine) < 1) {
      throw new YouTubeValidationError(
        `Bloc SRT #${blockIdx + 1} invalide : numéro de séquence attendu (« ${indexLine} »).`
      );
    }
    const cueIndex = Number(indexLine);

    const timingLine = lines[1].trim();
    const timingMatch = STRICT_SRT_TIMING_REGEX.exec(timingLine);
    if (!timingMatch) {
      throw new YouTubeValidationError(
        `Ligne de minutage SRT invalide au bloc #${blockIdx + 1} (« ${timingLine} ») : le format strict attendu est HH:MM:SS,mmm --> HH:MM:SS,mmm avec une virgule.`
      );
    }

    const startTimecode = `${timingMatch[1]}:${timingMatch[2]}:${timingMatch[3]},${timingMatch[4]}`;
    const endTimecode = `${timingMatch[5]}:${timingMatch[6]}:${timingMatch[7]},${timingMatch[8]}`;
    const startSeconds = srtTimestampToSeconds(
      timingMatch[1],
      timingMatch[2],
      timingMatch[3],
      timingMatch[4]
    );
    const endSeconds = srtTimestampToSeconds(
      timingMatch[5],
      timingMatch[6],
      timingMatch[7],
      timingMatch[8]
    );

    if (endSeconds <= startSeconds) {
      throw new YouTubeValidationError(
        `Minutage SRT invalide au bloc #${blockIdx + 1} : la fin (${endTimecode}) doit être strictement postérieure au début (${startTimecode}).`
      );
    }

    // Preserve original text lines verbatim without trimming or altering text content
    const originalText = lines.slice(2).join('\n');
    if (originalText.trim().length === 0) {
      throw new YouTubeValidationError(
        `Bloc SRT #${blockIdx + 1} sans texte de sous-titre.`
      );
    }

    cues.push({
      index: cueIndex,
      startSeconds,
      endSeconds,
      startTimecode,
      endTimecode,
      text: originalText,
    });
  }

  const totalDurationSeconds = cues.reduce(
    (max, cue) => Math.max(max, cue.endSeconds),
    0
  );

  return {
    cues,
    fullText: cues.map((c) => c.text).join('\n'),
    cueCount: cues.length,
    totalDurationSeconds: Number(totalDurationSeconds.toFixed(3)),
  };
}

export function getWhisperConfig() {
  loadEnvFiles();
  const maxBytesEnv = Number(process.env.WHISPER_MAX_UPLOAD_BYTES);
  const timeoutEnv = Number(process.env.WHISPER_TIMEOUT_MS);
  const cliPath = process.env.WHISPER_CLI_PATH?.trim() || '';
  return {
    cliPath: cliPath || 'whisper',
    explicitCliPath: cliPath || undefined,
    maxUploadBytes:
      Number.isFinite(maxBytesEnv) && maxBytesEnv >= 1024
        ? Math.floor(maxBytesEnv)
        : DEFAULT_WHISPER_MAX_UPLOAD_BYTES,
    timeoutMs:
      Number.isFinite(timeoutEnv) && timeoutEnv >= 1000
        ? Math.floor(timeoutEnv)
        : DEFAULT_WHISPER_TIMEOUT_MS,
  };
}

export function isLocalWhisperAvailable(): boolean {
  const cfg = getWhisperConfig();
  if (cfg.explicitCliPath) {
    return fs.existsSync(cfg.explicitCliPath);
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const bin of ['whisper', 'whisper-cli']) {
      if (fs.existsSync(path.join(dir, bin))) {
        return true;
      }
    }
  }
  return false;
}

function defaultWhisperCommandRunner(
  command: string,
  args: string[],
  options: { timeoutMs: number; cwd?: string }
): Promise<WhisperCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore race
      }
    }, options.timeoutMs + 250);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

export function validateWhisperUploadMeta(params: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  maxUploadBytes?: number;
}): { ext: string; normalizedMime: string } {
  const maxBytes = params.maxUploadBytes ?? getWhisperConfig().maxUploadBytes;
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    throw new YouTubeValidationError('Le fichier audio/vidéo téléversé est vide.', 400);
  }
  if (params.sizeBytes > maxBytes) {
    throw new YouTubeValidationError(
      `Fichier trop volumineux (${Math.round(params.sizeBytes / (1024 * 1024))} Mo). Limite maximale autorisée : ${Math.round(maxBytes / (1024 * 1024))} Mo.`,
      413
    );
  }

  const baseName = path.basename(params.filename || '');
  const ext = path.extname(baseName).toLowerCase();
  if (!ext || !ALLOWED_WHISPER_EXTENSIONS.has(ext)) {
    throw new YouTubeValidationError(
      `Extension de fichier non autorisée (« ${ext || 'absente'} »). Formats acceptés : mp3, wav, m4a, aac, ogg, opus, flac, webm, mp4, mov, mkv.`,
      415
    );
  }

  const normalizedMime = (params.mimeType || '').split(';')[0].trim().toLowerCase();
  if (!normalizedMime || !ALLOWED_WHISPER_MIME_TYPES.has(normalizedMime)) {
    throw new YouTubeValidationError(
      `Type MIME non autorisé (« ${normalizedMime || 'inconnu'} ») pour la transcription locale Whisper.`,
      415
    );
  }

  return { ext, normalizedMime };
}

export async function transcribeUploadedMediaWithWhisper(
  params: {
    fileBuffer: Buffer;
    originalFilename: string;
    mimeType: string;
    language?: string;
    storyId?: string;
  },
  options: {
    commandRunner?: WhisperCommandRunner;
    cliPath?: string;
    maxUploadBytes?: number;
    timeoutMs?: number;
    tempRoot?: string;
  } = {}
): Promise<WhisperTranscriptionResult> {
  const cfg = getWhisperConfig();
  const maxUploadBytes = options.maxUploadBytes ?? cfg.maxUploadBytes;
  const timeoutMs = options.timeoutMs ?? cfg.timeoutMs;
  const cliPath = options.cliPath || cfg.cliPath;

  const { ext } = validateWhisperUploadMeta({
    filename: params.originalFilename,
    mimeType: params.mimeType,
    sizeBytes: params.fileBuffer.length,
    maxUploadBytes,
  });

  const language =
    typeof params.language === 'string' && /^[a-z]{2,3}$/i.test(params.language.trim())
      ? params.language.trim().toLowerCase()
      : 'fr';

  const tempRoot = options.tempRoot || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'anfs-whisper-'));
  const resolvedWorkDir = path.resolve(workDir);
  const randomStem = crypto.randomUUID();
  const tempMediaPath = path.resolve(resolvedWorkDir, `${randomStem}${ext}`);

  if (!tempMediaPath.startsWith(resolvedWorkDir + path.sep)) {
    fs.rmSync(resolvedWorkDir, { recursive: true, force: true });
    throw new YouTubeValidationError('Chemin temporaire invalide.', 400);
  }

  const runner = options.commandRunner ?? defaultWhisperCommandRunner;

  try {
    fs.writeFileSync(tempMediaPath, params.fileBuffer);

    const args = [
      tempMediaPath,
      '--language',
      language,
      '--output_format',
      'srt',
      '--output_dir',
      resolvedWorkDir,
    ];

    let cmdRes: WhisperCommandResult;
    try {
      cmdRes = await runner(cliPath, args, {
        timeoutMs,
        cwd: resolvedWorkDir,
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        throw new YouTubeValidationError(
          'Whisper local introuvable sur le serveur (`whisper` / `WHISPER_CLI_PATH`). Configurez Whisper local ou importez un fichier SRT.',
          503
        );
      }
      throw new YouTubeValidationError(
        `Échec d’exécution de Whisper local : ${err instanceof Error ? err.message : String(err)}`,
        500
      );
    }

    if (cmdRes.timedOut) {
      throw new YouTubeValidationError(
        `La transcription locale Whisper a expiré après ${Math.round(timeoutMs / 1000)} secondes.`,
        504
      );
    }

    if (cmdRes.code !== 0) {
      throw new YouTubeValidationError(
        `Whisper local a retourné une erreur (code ${cmdRes.code ?? 'null'}) : ${(cmdRes.stderr || cmdRes.stdout || 'erreur inconnue').trim().slice(0, 300)}`,
        500
      );
    }

    const expectedSrtPath = path.resolve(resolvedWorkDir, `${randomStem}.srt`);
    let srtRaw: string | undefined;

    if (
      expectedSrtPath.startsWith(resolvedWorkDir + path.sep) &&
      fs.existsSync(expectedSrtPath)
    ) {
      srtRaw = fs.readFileSync(expectedSrtPath, 'utf8');
    } else {
      const producedSrt = fs
        .readdirSync(resolvedWorkDir)
        .find((name) => name.toLowerCase().endsWith('.srt'));
      if (producedSrt) {
        const candidatePath = path.resolve(resolvedWorkDir, producedSrt);
        if (candidatePath.startsWith(resolvedWorkDir + path.sep)) {
          srtRaw = fs.readFileSync(candidatePath, 'utf8');
        }
      }
    }

    if (srtRaw && srtRaw.trim().length > 0) {
      const parsed = parseSrtTranscript(srtRaw);
      return {
        success: true,
        ...(params.storyId ? { storyId: params.storyId } : {}),
        language,
        fileName: path.basename(params.originalFilename || `${randomStem}${ext}`),
        fileSizeBytes: params.fileBuffer.length,
        transcriptText: parsed.fullText,
        cues: parsed.cues,
        srtRaw,
        durationSeconds: parsed.totalDurationSeconds,
      };
    }

    const stdoutText = (cmdRes.stdout || '').trim();
    if (!stdoutText) {
      throw new YouTubeValidationError(
        'Whisper local n’a produit aucune transcription exploitable.',
        422
      );
    }

    return {
      success: true,
      ...(params.storyId ? { storyId: params.storyId } : {}),
      language,
      fileName: path.basename(params.originalFilename || `${randomStem}${ext}`),
      fileSizeBytes: params.fileBuffer.length,
      transcriptText: stdoutText,
      cues: [],
      durationSeconds: 0,
    };
  } finally {
    try {
      fs.rmSync(resolvedWorkDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
