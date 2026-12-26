import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import type {
  SegmentAudioAlignment,
  WordCue,
  WordTimingSpan,
} from '../../src/types/index.ts';
import {
  normalizeFrenchForTtsWithMap,
  type DisplaySpokenTokenMapping,
} from '../../src/lib/frenchTtsNormalizer.ts';
import { loadEnvFiles } from '../env.ts';
import {
  PiperTtsError,
  getPiperEnvConfig,
  getPiperModelVoiceId,
  probePiperAvailability,
  synthesizeWithPiperWav,
  type PiperRunnerFn,
  type PiperSpawnFn,
} from './piperTts.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';

export type { SegmentAudioAlignment, WordCue, WordTimingSpan };

export interface TtsWord {
  text: string;
  offsetSec: number;
  durationSec: number;
}

export interface RawEdgeWordBoundary {
  text?: string;
  word?: string;
  offsetSec: number;
  durationSec: number;
}

export interface TtsVoiceOption {
  id: string;
  name: string;
  label: string;
  gender: 'Female' | 'Male';
  provider: 'msedge-tts' | 'kokoro' | 'piper';
  langCode?: string;
  available: boolean;
}

export interface TtsCacheEntry {
  audioBase64: string;
  durationSec: number;
  words: TtsWord[];
  wordTimings?: WordTimingSpan[];
  alignment?: SegmentAudioAlignment;
  mimeType: string;
  voice: string;
  providerUsed: 'msedge-tts' | 'kokoro' | 'piper';
  engineUsed?: 'edge' | 'kokoro' | 'piper';
  fallbackUsed?: boolean;
  fallbackReason?: string;
  edgeCircuitOpen?: boolean;
}

export type EdgeTtsErrorKind = 'dns' | 'reset' | 'timeout' | 'other';

export interface EdgeTtsCircuitStatus {
  isOpen: boolean;
  openUntil: number;
  remainingMs: number;
  consecutiveFailures: number;
  lastErrorKind: EdgeTtsErrorKind | null;
  lastErrorReason: string | null;
  activeConnections: number;
  queuedConnections: number;
}

export class EdgeTtsCircuitOpenError extends Error {
  readonly code = 'EDGE_TTS_CIRCUIT_OPEN';
  readonly degraded = true;
  readonly remainingMs: number;

  constructor(remainingMs: number) {
    super(`Edge TTS circuit ouvert (${Math.ceil(remainingMs / 1000)} s restantes).`);
    this.name = 'EdgeTtsCircuitOpenError';
    this.remainingMs = remainingMs;
  }
}

export type EdgeTtsFailureStage =
  | 'dns'
  | 'tcp'
  | 'tls'
  | 'ws_upgrade'
  | 'timeout'
  | 'protocol'
  | 'unknown';

export interface TtsEngineErrorDetail {
  code: string;
  summary: string;
}

export class TtsUnavailableError extends Error {
  readonly code = 'TTS_UNAVAILABLE';
  readonly statusCode = 503;
  readonly degraded = true;
  readonly edgeCircuitOpen: boolean;
  readonly kokoroAvailable = false;
  readonly edgeError?: TtsEngineErrorDetail;
  readonly kokoroError?: TtsEngineErrorDetail;

  constructor(
    message: string,
    edgeCircuitOpen: boolean,
    details: { edgeError?: TtsEngineErrorDetail; kokoroError?: TtsEngineErrorDetail } = {}
  ) {
    super(message);
    this.name = 'TtsUnavailableError';
    this.edgeCircuitOpen = edgeCircuitOpen;
    this.edgeError = details.edgeError;
    this.kokoroError = details.kokoroError;
  }
}

export class TtsInvalidAudioError extends Error {
  readonly code = 'TTS_INVALID_AUDIO';
  readonly statusCode = 502;
  readonly reason: string;

  constructor(reason: string) {
    super(`La réponse TTS ne contient pas d'audio valide (${reason}).`);
    this.name = 'TtsInvalidAudioError';
    this.reason = reason;
  }
}

export type ValidatedAudioMimeType = 'audio/wav' | 'audio/mp3' | 'audio/ogg' | 'audio/flac';

export interface AudioMagicValidationResult {
  ok: boolean;
  mimeType: ValidatedAudioMimeType | null;
  reason?: string;
}

/**
 * Verifies decoded TTS audio bytes against known container/frame magic headers:
 * - WAV: `RIFF....WAVE` (>= 44 bytes)
 * - MP3: `ID3` tag header (>= 3 bytes) or valid MPEG audio frame sync (`0xFF` + `0xE0` mask, >= 4 bytes)
 * - OGG: `OggS` (>= 27 bytes)
 * - FLAC: `fLaC` (>= 42 bytes)
 * Rejects empty buffers, HTML/JSON error pages, and plain-text stdout warnings.
 */
export function validateAndDetectAudioPayload(buf: Buffer | Uint8Array | null | undefined): AudioMagicValidationResult {
  if (!buf || buf.byteLength === 0) {
    return { ok: false, mimeType: null, reason: 'flux audio vide' };
  }
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);

  // WAV (RIFF....WAVE)
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') {
    if (bytes.length < 44) {
      return { ok: false, mimeType: null, reason: 'en-tête WAV tronqué (< 44 octets)' };
    }
    return { ok: true, mimeType: 'audio/wav' };
  }

  // MP3 with ID3v2 header
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return { ok: true, mimeType: 'audio/mp3' };
  }

  // MP3 raw MPEG audio frame sync (avoid matching random 0xFF 0xFF non-audio garbage)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    (bytes[1] & 0xe0) === 0xe0 &&
    (bytes[1] & 0x18) !== 0x08 && // MPEG version != reserved
    (bytes[1] & 0x06) !== 0x00 && // Layer != reserved
    (bytes[2] & 0xf0) !== 0xf0 && // Bitrate index != invalid
    (bytes[2] & 0x0c) !== 0x0c    // Sample rate index != reserved
  ) {
    return { ok: true, mimeType: 'audio/mp3' };
  }

  // OGG container
  if (bytes.length >= 27 && bytes.subarray(0, 4).toString('ascii') === 'OggS') {
    return { ok: true, mimeType: 'audio/ogg' };
  }

  // FLAC container
  if (bytes.length >= 42 && bytes.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { ok: true, mimeType: 'audio/flac' };
  }

  const head = bytes.subarray(0, 32).toString('utf8').trimStart();
  if (head.startsWith('<')) {
    return { ok: false, mimeType: null, reason: 'réponse HTML inattendue' };
  }
  if (head.startsWith('{') || head.startsWith('[')) {
    return { ok: false, mimeType: null, reason: 'réponse JSON inattendue' };
  }
  return { ok: false, mimeType: null, reason: 'signature audio non reconnue' };
}

function validateAudioDataUri(audioBase64: string): AudioMagicValidationResult {
  if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
    return { ok: false, mimeType: null, reason: 'audioBase64 manquant' };
  }
  const stripped = audioBase64.includes(',')
    ? audioBase64.slice(audioBase64.indexOf(',') + 1).trim()
    : audioBase64.trim();
  if (!stripped) {
    return { ok: false, mimeType: null, reason: 'données base64 vides' };
  }
  let decoded: Buffer;
  try {
    decoded = Buffer.from(stripped, 'base64');
  } catch {
    return { ok: false, mimeType: null, reason: 'base64 invalide' };
  }
  return validateAndDetectAudioPayload(decoded);
}

export interface KokoroAvailability {
  available: boolean;
  mode: 'http' | 'python' | 'none';
  defaultVoice: 'ff_siwis';
}

export type KokoroErrorKind =
  | 'enoent'
  | 'missing_module'
  | 'timeout'
  | 'crash'
  | 'http'
  | 'other';

export interface KokoroCircuitStatus {
  isOpen: boolean;
  openUntil: number;
  remainingMs: number;
  consecutiveFailures: number;
  lastErrorKind: KokoroErrorKind | null;
  lastErrorReason: string | null;
}

export class KokoroCircuitOpenError extends Error {
  readonly code = 'KOKORO_CIRCUIT_OPEN';
  readonly degraded = true;
  readonly remainingMs: number;

  constructor(remainingMs: number) {
    super(`Kokoro-82M circuit ouvert (${Math.ceil(remainingMs / 1000)} s restantes).`);
    this.name = 'KokoroCircuitOpenError';
    this.remainingMs = remainingMs;
  }
}

export interface KokoroSubprocessFailureMeta {
  code: string | null;
  exitCode: number | null;
  signal: string | null;
  killed: boolean;
  stderrTail: string;
  kind: KokoroErrorKind;
}

export class KokoroSubprocessError extends Error {
  readonly code: string | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly killed: boolean;
  readonly stderrTail: string;
  readonly kind: KokoroErrorKind;

  constructor(message: string, meta: KokoroSubprocessFailureMeta) {
    super(message);
    this.name = 'KokoroSubprocessError';
    this.code = meta.code;
    this.exitCode = meta.exitCode;
    this.signal = meta.signal;
    this.killed = meta.killed;
    this.stderrTail = meta.stderrTail;
    this.kind = meta.kind;
  }
}

const EDGE_VOICES: TtsVoiceOption[] = [
  {
    id: 'fr-FR-RemyMultilingualNeural',
    name: 'Rémy (Multilingue)',
    label: 'Rémy (Multilingue)',
    gender: 'Male',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-DeniseNeural',
    name: 'Denise (Française - Naturelle)',
    label: 'Denise (Française - Naturelle)',
    gender: 'Female',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-HenriNeural',
    name: 'Henri (Français - Posé)',
    label: 'Henri (Français - Posé)',
    gender: 'Male',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-EloiseNeural',
    name: 'Eloise (Française - Dynamique)',
    label: 'Eloise (Française - Dynamique)',
    gender: 'Female',
    provider: 'msedge-tts',
    available: true,
  },
];

const KOKORO_VOICE_OPTION: TtsVoiceOption = {
  id: 'ff_siwis',
  name: 'Siwis (Française - Kokoro 82M locale)',
  label: 'Siwis (Française - Kokoro 82M locale)',
  gender: 'Female',
  provider: 'kokoro',
  langCode: 'f',
  available: false,
};

const KOKORO_PYTHON_SCRIPT = `
import base64
import io
import json
import sys
import wave
import numpy as np

def main():
    raw = sys.stdin.read()
    payload = json.loads(raw or "{}")
    text = (payload.get("text") or "").strip()
    voice = payload.get("voice") or "ff_siwis"
    lang_code = payload.get("lang_code") or "f"
    if not text:
        sys.exit(1)
    from kokoro import KPipeline
    pipeline = KPipeline(lang_code=lang_code)
    chunks = []
    for _, _, audio in pipeline(text, voice=voice, speed=1.0):
        chunks.append(np.asarray(audio, dtype=np.float32))
    if not chunks:
        sys.exit(2)
    pcm = np.clip(np.concatenate(chunks), -1.0, 1.0)
    int16 = (pcm * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(24000)
        wf.writeframes(int16.tobytes())
    sys.stdout.write(base64.b64encode(buf.getvalue()).decode("ascii"))

if __name__ == "__main__":
    main()
`.trim();

const TTS_CACHE_MAX_ENTRIES = 150;
const TTS_CACHE_MAX_BYTES = 64 * 1024 * 1024;
// TTL du cache TTS : 1 heure. La TTL est ancrée à l'insertion (pas glissante) ;
// la lecture ne fait que rafraîchir l'ordre LRU, pas l'échéance.
const TTS_CACHE_TTL_MS = 60 * 60 * 1000;
const ttsCache = new Map<string, TtsCacheEntry>();
const ttsCacheEntryBytes = new Map<string, number>();
const ttsCacheEntryAt = new Map<string, number>();
let ttsCacheTotalBytes = 0;

function estimateTtsCacheEntryBytes(entry: TtsCacheEntry): number {
  const jsonBytes = (value: unknown): number => {
    try {
      return Buffer.byteLength(JSON.stringify(value ?? []), 'utf8');
    } catch {
      return 0;
    }
  };
  // L'audio domine, mais les métadonnées de synchronisation (mots, timings,
  // alignement) comptent aussi : sinon le plafond de 64 Mo est sous-estimé.
  return (
    Buffer.byteLength(entry.audioBase64 || '', 'utf8') +
    jsonBytes(entry.words) +
    jsonBytes(entry.wordTimings) +
    jsonBytes(entry.alignment) +
    Buffer.byteLength(`${entry.voice || ''}${entry.mimeType || ''}`, 'utf8') +
    1024
  );
}

function pruneExpiredTtsCacheEntries(nowMs: number): void {
  for (const [key, cachedAt] of ttsCacheEntryAt) {
    if (nowMs - cachedAt > TTS_CACHE_TTL_MS) {
      ttsCacheTotalBytes -= ttsCacheEntryBytes.get(key) ?? 0;
      ttsCache.delete(key);
      ttsCacheEntryBytes.delete(key);
      ttsCacheEntryAt.delete(key);
    }
  }
}

function getTtsCacheEntry(key: string, nowMs: number = Date.now()): TtsCacheEntry | undefined {
  const cachedAt = ttsCacheEntryAt.get(key);
  if (cachedAt === undefined) return undefined;
  const entry = ttsCache.get(key);
  if (!entry || nowMs - cachedAt > TTS_CACHE_TTL_MS) {
    if (entry) ttsCacheTotalBytes -= ttsCacheEntryBytes.get(key) ?? 0;
    ttsCache.delete(key);
    ttsCacheEntryBytes.delete(key);
    ttsCacheEntryAt.delete(key);
    return undefined;
  }
  // LRU : rafraîchir l'ordre d'insertion à la lecture (la TTL reste ancrée
  // à l'insertion, elle n'est pas prolongée ici).
  ttsCache.delete(key);
  ttsCache.set(key, entry);
  return entry;
}

function setTtsCacheEntry(key: string, entry: TtsCacheEntry): void {
  const nowMs = Date.now();
  pruneExpiredTtsCacheEntries(nowMs);
  const prevBytes = ttsCacheEntryBytes.get(key) ?? 0;
  if (prevBytes > 0) {
    ttsCacheTotalBytes -= prevBytes;
    ttsCache.delete(key);
    ttsCacheEntryBytes.delete(key);
    ttsCacheEntryAt.delete(key);
  }
  const entryBytes = estimateTtsCacheEntryBytes(entry);
  if (entryBytes > TTS_CACHE_MAX_BYTES) {
    return;
  }
  while (
    ttsCache.size >= TTS_CACHE_MAX_ENTRIES ||
    (ttsCache.size > 0 && ttsCacheTotalBytes + entryBytes > TTS_CACHE_MAX_BYTES)
  ) {
    const oldestKey = ttsCache.keys().next().value;
    if (!oldestKey) break;
    ttsCacheTotalBytes -= ttsCacheEntryBytes.get(oldestKey) ?? 0;
    ttsCache.delete(oldestKey);
    ttsCacheEntryBytes.delete(oldestKey);
    ttsCacheEntryAt.delete(oldestKey);
  }
  ttsCache.set(key, entry);
  ttsCacheEntryBytes.set(key, entryBytes);
  ttsCacheEntryAt.set(key, nowMs);
  ttsCacheTotalBytes += entryBytes;
}

export function getTtsCacheStats(): { entries: number; totalBytes: number; maxBytes: number } {
  return {
    entries: ttsCache.size,
    totalBytes: ttsCacheTotalBytes,
    maxBytes: TTS_CACHE_MAX_BYTES,
  };
}

export const EDGE_TTS_COOLDOWN_MS = 60_000;
export const EDGE_TTS_MAX_CONCURRENCY = 2;
export const EDGE_TTS_RETRY_DELAY_MS = 300;
export const EDGE_TTS_TIMEOUT_MIN_MS = 3_000;
export const EDGE_TTS_TIMEOUT_DEFAULT_MS = 15_000;
export const EDGE_TTS_TIMEOUT_MAX_MS = 60_000;
export const EDGE_TTS_TIMEOUT_MS = EDGE_TTS_TIMEOUT_DEFAULT_MS;
export const EDGE_TTS_SYNTHESIS_TIMEOUT_MS = 30_000;
export const EDGE_TTS_FAILURE_THRESHOLD = 2;

export const KOKORO_COOLDOWN_MS = 60_000;
export const KOKORO_FAILURE_THRESHOLD = 2;
export const KOKORO_PYTHON_TIMEOUT_MIN_MS = 5_000;
export const KOKORO_PYTHON_TIMEOUT_DEFAULT_MS = 90_000;
export const KOKORO_PYTHON_TIMEOUT_MAX_MS = 180_000;
export const KOKORO_WARM_TIMEOUT_MIN_MS = 5_000;
export const KOKORO_WARM_TIMEOUT_DEFAULT_MS = 30_000;
export const KOKORO_WARM_TIMEOUT_MAX_MS = 120_000;
export const KOKORO_STDERR_TAIL_MAX_CHARS = 500;
export const KOKORO_WORKER_STDOUT_MAX_CHARS = 1024 * 1024;

const edgeCircuitState: {
  openUntil: number;
  consecutiveFailures: number;
  lastFailureSeq: number;
  lastErrorKind: EdgeTtsErrorKind | null;
  lastErrorReason: string | null;
  warnedOpen: boolean;
} = {
  openUntil: 0,
  consecutiveFailures: 0,
  lastFailureSeq: 0,
  lastErrorKind: null,
  lastErrorReason: null,
  warnedOpen: false,
};

const kokoroCircuitState: {
  openUntil: number;
  consecutiveFailures: number;
  lastFailureSeq: number;
  lastErrorKind: KokoroErrorKind | null;
  lastErrorReason: string | null;
  warnedOpen: boolean;
} = {
  openUntil: 0,
  consecutiveFailures: 0,
  lastFailureSeq: 0,
  lastErrorKind: null,
  lastErrorReason: null,
  warnedOpen: false,
};

let edgeActiveConnections = 0;
const edgeWaitQueue: Array<() => void> = [];
let edgeAttemptSeq = 0;

let kokoroActiveCount = 0;
let kokoroMaxObservedActive = 0;
const kokoroWaitQueue: Array<() => void> = [];
let kokoroAttemptSeq = 0;

export function getKokoroConcurrencyStats(): {
  active: number;
  queued: number;
  maxObservedActive: number;
} {
  return {
    active: kokoroActiveCount,
    queued: kokoroWaitQueue.length,
    maxObservedActive: kokoroMaxObservedActive,
  };
}

export function resetKokoroConcurrencyStatsForTesting(): void {
  kokoroMaxObservedActive = 0;
}

async function runWithKokoroMutex<T>(fn: () => Promise<T>): Promise<T> {
  if (kokoroActiveCount >= 1) {
    await new Promise<void>((resolve) => {
      kokoroWaitQueue.push(resolve);
    });
  }
  kokoroActiveCount += 1;
  if (kokoroActiveCount > kokoroMaxObservedActive) {
    kokoroMaxObservedActive = kokoroActiveCount;
  }
  try {
    return await fn();
  } finally {
    kokoroActiveCount -= 1;
    const next = kokoroWaitQueue.shift();
    if (next) next();
  }
}

export function resetTtsCacheForTesting(): void {
  ttsCache.clear();
  ttsCacheEntryBytes.clear();
  ttsCacheEntryAt.clear();
  ttsCacheTotalBytes = 0;
}

export function resetEdgeTtsCircuitForTesting(): void {
  edgeCircuitState.openUntil = 0;
  edgeCircuitState.consecutiveFailures = 0;
  edgeCircuitState.lastFailureSeq = 0;
  edgeAttemptSeq = 0;
  edgeCircuitState.lastErrorKind = null;
  edgeCircuitState.lastErrorReason = null;
  edgeCircuitState.warnedOpen = false;
}

export function resetKokoroCircuitForTesting(): void {
  kokoroCircuitState.openUntil = 0;
  kokoroCircuitState.consecutiveFailures = 0;
  kokoroCircuitState.lastFailureSeq = 0;
  kokoroAttemptSeq = 0;
  kokoroCircuitState.lastErrorKind = null;
  kokoroCircuitState.lastErrorReason = null;
  kokoroCircuitState.warnedOpen = false;
}

export function getEdgeTtsCircuitStatus(now = Date.now()): EdgeTtsCircuitStatus {
  const remainingMs = Math.max(0, edgeCircuitState.openUntil - now);
  return {
    isOpen: remainingMs > 0,
    openUntil: edgeCircuitState.openUntil,
    remainingMs,
    consecutiveFailures: edgeCircuitState.consecutiveFailures,
    lastErrorKind: edgeCircuitState.lastErrorKind,
    lastErrorReason: edgeCircuitState.lastErrorReason,
    activeConnections: edgeActiveConnections,
    queuedConnections: edgeWaitQueue.length,
  };
}

export function isEdgeTtsCircuitOpen(now = Date.now()): boolean {
  return now < edgeCircuitState.openUntil;
}

export function getKokoroCircuitStatus(now = Date.now()): KokoroCircuitStatus {
  const remainingMs = Math.max(0, kokoroCircuitState.openUntil - now);
  return {
    isOpen: remainingMs > 0,
    openUntil: kokoroCircuitState.openUntil,
    remainingMs,
    consecutiveFailures: kokoroCircuitState.consecutiveFailures,
    lastErrorKind: kokoroCircuitState.lastErrorKind,
    lastErrorReason: kokoroCircuitState.lastErrorReason,
  };
}

export function isKokoroCircuitOpen(now = Date.now()): boolean {
  return now < kokoroCircuitState.openUntil;
}

export function classifyKokoroError(err: unknown): KokoroErrorKind {
  if (err instanceof KokoroSubprocessError) {
    return err.kind;
  }
  const rawCode =
    err && typeof err === 'object'
      ? (err as { code?: unknown }).code
      : undefined;
  const killed =
    err && typeof err === 'object'
      ? Boolean((err as { killed?: unknown }).killed)
      : false;
  const signal =
    err && typeof err === 'object'
      ? (err as { signal?: unknown }).signal
      : undefined;
  const detail = extractErrorDetails(err);

  if (rawCode === 'ENOENT' || /\bENOENT\b/i.test(detail)) {
    return 'enoent';
  }
  if (
    /ModuleNotFoundError[^\n]*\bkokoro\b|No module named ['"]?kokoro['"]?|ImportError:[^\n]*\bkokoro\b/i.test(
      detail
    )
  ) {
    return 'missing_module';
  }
  if (
    killed ||
    signal === 'SIGTERM' ||
    signal === 'SIGKILL' ||
    rawCode === 'ETIMEDOUT' ||
    /\bETIMEDOUT\b|TimeoutError|timed out|timeout|killed=true/i.test(detail)
  ) {
    return 'timeout';
  }
  if (/Kokoro HTTP \d+/i.test(detail)) {
    return 'http';
  }
  if (typeof rawCode === 'number' || /Sous-processus Kokoro échoué|exitCode=/i.test(detail)) {
    return 'crash';
  }
  return 'other';
}

function openKokoroCircuit(kind: KokoroErrorKind, reason: string, now = Date.now()): void {
  const alreadyOpen = now < kokoroCircuitState.openUntil;
  kokoroCircuitState.openUntil = now + KOKORO_COOLDOWN_MS;
  kokoroCircuitState.lastErrorKind = kind;
  kokoroCircuitState.lastErrorReason = reason;
  if (!alreadyOpen || !kokoroCircuitState.warnedOpen) {
    kokoroCircuitState.warnedOpen = true;
    console.warn(
      `[TTS Handler] Kokoro-82M circuit ouvert (60s) — ${kind} (${reason}).`
    );
  }
}

function recordKokoroSuccess(now = Date.now(), attemptSeq = Number.POSITIVE_INFINITY): void {
  // Un succès en vol, entré avant l'ouverture du circuit, ne doit pas
  // refermer un circuit déjà ouvert : seule l'expiration du cooldown
  // (60 s) ou un succès après sa fermeture réinitialise le compteur.
  if (now < kokoroCircuitState.openUntil) {
    return;
  }
  // Un succès dont la tentative a démarré avant le dernier échec ne prouve
  // pas la santé actuelle du service : il ne doit pas effacer la série
  // d'échecs en cours, sinon des délais répétés n'ouvrent jamais le circuit
  // sous charge concurrente. Le numéro de séquence (et non l'horloge, figée
  // dans les tests) ordonne les tentatives de façon causale.
  if (attemptSeq <= kokoroCircuitState.lastFailureSeq) {
    return;
  }
  kokoroCircuitState.openUntil = 0;
  kokoroCircuitState.consecutiveFailures = 0;
  kokoroCircuitState.lastErrorKind = null;
  kokoroCircuitState.lastErrorReason = null;
  kokoroCircuitState.warnedOpen = false;
}

function recordKokoroFailure(
  kind: KokoroErrorKind,
  reason: string,
  now = Date.now(),
  attemptSeq = 0
): { openedCircuit: boolean } {
  kokoroCircuitState.consecutiveFailures += 1;
  kokoroCircuitState.lastFailureSeq = Math.max(kokoroCircuitState.lastFailureSeq, attemptSeq);
  kokoroCircuitState.lastErrorKind = kind;
  kokoroCircuitState.lastErrorReason = reason;

  if (
    kind === 'enoent' ||
    kind === 'missing_module' ||
    kokoroCircuitState.consecutiveFailures >= KOKORO_FAILURE_THRESHOLD
  ) {
    openKokoroCircuit(kind, reason, now);
    return { openedCircuit: true };
  }
  return { openedCircuit: false };
}

function clampKokoroTimeoutMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return KOKORO_PYTHON_TIMEOUT_DEFAULT_MS;
  }
  return Math.min(
    KOKORO_PYTHON_TIMEOUT_MAX_MS,
    Math.max(KOKORO_PYTHON_TIMEOUT_MIN_MS, Math.round(value))
  );
}

export function resolveKokoroPythonTimeoutMs(
  rawValue = process.env.KOKORO_PYTHON_TIMEOUT_MS?.trim()
    ? process.env.KOKORO_PYTHON_TIMEOUT_MS
    : process.env.KOKORO_TIMEOUT_MS
): number {
  if (!rawValue || !rawValue.trim()) {
    return KOKORO_PYTHON_TIMEOUT_DEFAULT_MS;
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return KOKORO_PYTHON_TIMEOUT_DEFAULT_MS;
  }
  return clampKokoroTimeoutMs(parsed);
}

function extractErrorDetails(err: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || depth > 3) return;
    if (typeof value === 'string') {
      parts.push(value);
      return;
    }
    if (typeof value === 'object') {
      const obj = value as {
        name?: unknown;
        code?: unknown;
        message?: unknown;
        errno?: unknown;
        cause?: unknown;
        error?: unknown;
      };
      if (typeof obj.name === 'string') parts.push(obj.name);
      if (typeof obj.code === 'string' || typeof obj.code === 'number') parts.push(String(obj.code));
      if (typeof obj.message === 'string') parts.push(obj.message);
      if (obj.cause) visit(obj.cause, depth + 1);
      if (obj.error) visit(obj.error, depth + 1);
    }
  };
  visit(err, 0);
  if (parts.length === 0) {
    parts.push(String(err));
  }
  return parts.join(' ');
}

function clampEdgeTimeoutMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return EDGE_TTS_TIMEOUT_DEFAULT_MS;
  }
  return Math.min(
    EDGE_TTS_TIMEOUT_MAX_MS,
    Math.max(EDGE_TTS_TIMEOUT_MIN_MS, Math.round(value))
  );
}

export function resolveEdgeTtsTimeoutMs(
  rawValue = process.env.EDGE_TTS_TIMEOUT_MS
): number {
  if (!rawValue || !rawValue.trim()) {
    return EDGE_TTS_TIMEOUT_DEFAULT_MS;
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return EDGE_TTS_TIMEOUT_DEFAULT_MS;
  }
  return clampEdgeTimeoutMs(parsed);
}

function clampKokoroWarmTimeoutMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return KOKORO_WARM_TIMEOUT_DEFAULT_MS;
  }
  return Math.min(
    KOKORO_WARM_TIMEOUT_MAX_MS,
    Math.max(KOKORO_WARM_TIMEOUT_MIN_MS, Math.round(value))
  );
}

export function resolveKokoroWarmTimeoutMs(
  rawValue = process.env.KOKORO_WARM_TIMEOUT_MS
): number {
  if (!rawValue || !rawValue.trim()) {
    return KOKORO_WARM_TIMEOUT_DEFAULT_MS;
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return KOKORO_WARM_TIMEOUT_DEFAULT_MS;
  }
  return clampKokoroWarmTimeoutMs(parsed);
}

export function buildKokoroWorkerEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    HF_HUB_OFFLINE: baseEnv.HF_HUB_OFFLINE?.trim() || '1',
    TRANSFORMERS_OFFLINE: baseEnv.TRANSFORMERS_OFFLINE?.trim() || '1',
    HF_HUB_DISABLE_TELEMETRY: baseEnv.HF_HUB_DISABLE_TELEMETRY?.trim() || '1',
    PYTHONUTF8: baseEnv.PYTHONUTF8?.trim() || '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
  };
}

export function createEdgeTtsIpv4Agent(
  options: { timeoutMs?: number } = {}
): https.Agent {
  const timeoutMs = options.timeoutMs ?? resolveEdgeTtsTimeoutMs();
  const ipv4Lookup: typeof dns.lookup = ((
    hostname: string,
    lookupOptions: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
  ) => {
    if (typeof lookupOptions === 'function') {
      return dns.lookup(hostname, { family: 4 }, lookupOptions);
    }
    const cb = callback!;
    const merged: dns.LookupOptions = {
      ...lookupOptions,
      family: 4,
    };
    return dns.lookup(hostname, merged, cb);
  }) as typeof dns.lookup;

  return new https.Agent({
    family: 4,
    keepAlive: false,
    timeout: timeoutMs,
    lookup: ipv4Lookup,
  });
}

export function classifyEdgeTtsFailureStage(err: unknown): EdgeTtsFailureStage {
  const detail = extractErrorDetails(err);
  if (/\b(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME)\b|getaddrinfo/i.test(detail)) {
    return 'dns';
  }
  if (/Unexpected server response:\s*\d{3}|statusCode/i.test(detail)) {
    return 'ws_upgrade';
  }
  if (/\b(?:CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|ERR_TLS|SSL)/i.test(detail)) {
    return 'tls';
  }
  if (/\b(?:ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE)\b|socket hang up/i.test(detail)) {
    return 'tcp';
  }
  if (/\bETIMEDOUT\b|TimeoutError|connection timed out|timed out|timeout|AbortError/i.test(detail)) {
    return 'timeout';
  }
  if (/closed before initialization|No audio data received|turn\.end|WebSocket error|protocol/i.test(detail)) {
    return 'protocol';
  }
  return 'unknown';
}

export function classifyEdgeTtsError(err: unknown): EdgeTtsErrorKind {
  const detail = extractErrorDetails(err);
  if (/\b(?:ENOTFOUND|EAI_AGAIN)\b/i.test(detail)) {
    return 'dns';
  }
  if (/\bECONNRESET\b|socket hang up/i.test(detail)) {
    return 'reset';
  }
  if (
    /\bETIMEDOUT\b|TimeoutError|connection timed out|timed out|timeout|AbortError/i.test(detail)
  ) {
    return 'timeout';
  }
  return 'other';
}

function openEdgeTtsCircuit(kind: EdgeTtsErrorKind, reason: string, now = Date.now()): void {
  const alreadyOpen = now < edgeCircuitState.openUntil;
  edgeCircuitState.openUntil = now + EDGE_TTS_COOLDOWN_MS;
  edgeCircuitState.lastErrorKind = kind;
  edgeCircuitState.lastErrorReason = reason;
  if (!alreadyOpen || !edgeCircuitState.warnedOpen) {
    edgeCircuitState.warnedOpen = true;
    console.warn(
      '[TTS Handler] Edge TTS circuit ouvert (60s) — bascule locale vers Kokoro-82M.'
    );
  }
}

function recordEdgeTtsSuccess(now = Date.now(), attemptSeq = Number.POSITIVE_INFINITY): void {
  // Un succès en vol, entré avant l'ouverture du circuit, ne doit pas
  // refermer un circuit déjà ouvert : seule l'expiration du cooldown
  // (60 s) ou un succès après sa fermeture réinitialise le compteur.
  if (now < edgeCircuitState.openUntil) {
    return;
  }
  // Un succès dont la tentative a démarré avant le dernier échec ne prouve
  // pas la santé actuelle du service : il ne doit pas effacer la série
  // d'échecs en cours, sinon des délais répétés n'ouvrent jamais le circuit
  // sous charge concurrente. Le numéro de séquence (et non l'horloge, figée
  // dans les tests) ordonne les tentatives de façon causale.
  if (attemptSeq <= edgeCircuitState.lastFailureSeq) {
    return;
  }
  edgeCircuitState.openUntil = 0;
  edgeCircuitState.consecutiveFailures = 0;
  edgeCircuitState.lastErrorKind = null;
  edgeCircuitState.lastErrorReason = null;
  edgeCircuitState.warnedOpen = false;
}

function recordEdgeTtsFailure(
  kind: EdgeTtsErrorKind,
  reason: string,
  now = Date.now(),
  attemptSeq = 0
): { openedCircuit: boolean } {
  edgeCircuitState.consecutiveFailures += 1;
  edgeCircuitState.lastFailureSeq = Math.max(edgeCircuitState.lastFailureSeq, attemptSeq);
  edgeCircuitState.lastErrorKind = kind;
  edgeCircuitState.lastErrorReason = reason;

  if (kind === 'dns' || edgeCircuitState.consecutiveFailures >= EDGE_TTS_FAILURE_THRESHOLD) {
    openEdgeTtsCircuit(kind, reason, now);
    return { openedCircuit: true };
  }
  return { openedCircuit: false };
}

async function runWithEdgeConcurrencyLimit<T>(
  fn: () => Promise<T>,
  maxConcurrency = EDGE_TTS_MAX_CONCURRENCY
): Promise<T> {
  if (edgeActiveConnections >= maxConcurrency) {
    await new Promise<void>((resolve) => {
      edgeWaitQueue.push(resolve);
    });
  }
  edgeActiveConnections += 1;
  try {
    return await fn();
  } finally {
    edgeActiveConnections -= 1;
    const next = edgeWaitQueue.shift();
    if (next) next();
  }
}

function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        onTimeout?.();
      } catch {
        // ignore cleanup errors on timeout
      }
      const timeoutErr = new Error(`Edge TTS connection timed out (${timeoutMs} ms)`) as Error & {
        code?: string;
      };
      timeoutErr.name = 'TimeoutError';
      timeoutErr.code = 'ETIMEDOUT';
      reject(timeoutErr);
    }, timeoutMs);
    if (typeof (timer as NodeJS.Timeout).unref === 'function') {
      (timer as NodeJS.Timeout).unref();
    }
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof (timer as NodeJS.Timeout).unref === 'function') {
      (timer as NodeJS.Timeout).unref();
    }
  });
}

export async function executeEdgeTtsWithCircuitBreaker(
  cleanText: string,
  voice: string,
  edgeFn: (
    cleanText: string,
    voice: string,
    context?: { timeoutMs: number; onCleanupReady: (fn: () => void) => void }
  ) => Promise<TtsCacheEntry>,
  options: {
    nowFn?: () => number;
    timeoutMs?: number;
    synthesisTimeoutMs?: number;
    retryDelayMs?: number;
    sleepImpl?: (ms: number) => Promise<void>;
    maxConcurrency?: number;
  } = {}
): Promise<TtsCacheEntry> {
  const nowFn = options.nowFn || Date.now;
  const timeoutMs =
    options.timeoutMs !== undefined
      ? clampEdgeTimeoutMs(options.timeoutMs)
      : resolveEdgeTtsTimeoutMs();
  // Délai effectif de synthèse : celui de msedge-tts (synthesisTimeoutMs,
  // 30 s minimum), et non le délai de connexion (15 s par défaut). Le même
  // budget borne runWithTimeout : sinon le minuteur externe tue toute
  // synthèse lente mais saine avant que msedge-tts n'ait pu aboutir.
  const synthesisTimeoutMs =
    options.synthesisTimeoutMs !== undefined
      ? clampEdgeTimeoutMs(options.synthesisTimeoutMs)
      : Math.max(timeoutMs, EDGE_TTS_SYNTHESIS_TIMEOUT_MS);
  const retryDelayMs = options.retryDelayMs ?? EDGE_TTS_RETRY_DELAY_MS;
  const sleepFn = options.sleepImpl || sleep;
  const maxConcurrency = options.maxConcurrency ?? EDGE_TTS_MAX_CONCURRENCY;

  const initialNow = nowFn();
  if (initialNow < edgeCircuitState.openUntil) {
    throw new EdgeTtsCircuitOpenError(edgeCircuitState.openUntil - initialNow);
  }

  return runWithEdgeConcurrencyLimit(async () => {
    const slotNow = nowFn();
    if (slotNow < edgeCircuitState.openUntil) {
      throw new EdgeTtsCircuitOpenError(edgeCircuitState.openUntil - slotNow);
    }

    let attempt = 0;
    while (true) {
      const attemptSeq = ++edgeAttemptSeq;
      let cleanupFn: (() => void) | null = null;
      const runCleanup = () => {
        if (!cleanupFn) return;
        const fn = cleanupFn;
        cleanupFn = null;
        try {
          fn();
        } catch {
          // ignore socket cleanup error
        }
      };
      try {
        const res = await runWithTimeout(
          edgeFn(cleanText, voice, {
            timeoutMs,
            onCleanupReady: (fn) => {
              cleanupFn = fn;
            },
          }),
          synthesisTimeoutMs,
          runCleanup
        );
        recordEdgeTtsSuccess(nowFn(), attemptSeq);
        return res;
      } catch (err) {
        runCleanup();
        const kind = classifyEdgeTtsError(err);
        const stage = classifyEdgeTtsFailureStage(err);
        const reason = sanitizeLocalServiceError(err, []);
        const { openedCircuit } = recordEdgeTtsFailure(kind, `[${stage}] ${reason}`, nowFn(), attemptSeq);
        const failures = getEdgeTtsCircuitStatus(nowFn()).consecutiveFailures;
        console.warn(
          `[TTS Handler] Edge TTS échec (stage=${stage}, kind=${kind}, timeoutMs=${timeoutMs}, synthesisTimeoutMs=${synthesisTimeoutMs}, failures=${failures}/${EDGE_TTS_FAILURE_THRESHOLD}${openedCircuit ? ', circuit=OPEN' : ''}): ${reason}`
        );

        if (kind === 'reset' && attempt === 0 && !openedCircuit) {
          attempt += 1;
          await sleepFn(retryDelayMs);
          if (nowFn() < edgeCircuitState.openUntil) {
            throw new EdgeTtsCircuitOpenError(edgeCircuitState.openUntil - nowFn());
          }
          continue;
        }
        throw err;
      }
    }
  }, maxConcurrency);
}

const DEFAULT_EDGE_VOICE = 'fr-FR-RemyMultilingualNeural';
const DEFAULT_KOKORO_VOICE = 'ff_siwis';
const KNOWN_KOKORO_VOICES = new Set(['ff_siwis']);
const KNOWN_EDGE_VOICE_MAP = new Map(
  EDGE_VOICES.map((v) => [v.id.toLowerCase(), v.id])
);

export function isKokoroVoiceId(voice?: string | null): boolean {
  const clean = (voice || '').trim().toLowerCase();
  return clean === 'ff_siwis' || clean === 'kokoro' || clean.startsWith('kokoro:');
}

export function normalizeKokoroVoiceId(voice?: string | null): string {
  const clean = (voice || '').trim();
  if (!clean) return DEFAULT_KOKORO_VOICE;
  const stripped = clean.toLowerCase().startsWith('kokoro:')
    ? clean.slice('kokoro:'.length).trim()
    : clean;
  const normalized = stripped.toLowerCase();
  if (!normalized || normalized === 'kokoro') {
    return DEFAULT_KOKORO_VOICE;
  }
  return KNOWN_KOKORO_VOICES.has(normalized) ? normalized : DEFAULT_KOKORO_VOICE;
}

export function normalizeEdgeVoiceId(voice?: string | null): string {
  const clean = (voice || '').trim();
  if (!clean) return DEFAULT_EDGE_VOICE;
  const matched = KNOWN_EDGE_VOICE_MAP.get(clean.toLowerCase());
  return matched || DEFAULT_EDGE_VOICE;
}

function cleanTextForTts(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[\+[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseWavDurationSeconds(wavBuffer: Buffer): number {
  if (!wavBuffer || wavBuffer.length < 44) return 0;
  if (
    wavBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    wavBuffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return 0;
  }

  let offset = 12;
  let byteRate = 0;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(dataStart + 2) || 1;
      sampleRate = wavBuffer.readUInt32LE(dataStart + 4) || 24000;
      byteRate = wavBuffer.readUInt32LE(dataStart + 8);
      bitsPerSample = wavBuffer.readUInt16LE(dataStart + 14) || 16;
      if (!byteRate) {
        byteRate = sampleRate * channels * (bitsPerSample / 8);
      }
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, Math.max(0, wavBuffer.length - dataStart));
      break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (dataSize > 0 && byteRate > 0) {
    return Math.round((dataSize / byteRate) * 1000) / 1000;
  }
  return 0;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function toWordTimingSpans(
  words: Array<{ text?: string; word?: string; offsetSec?: number; durationSec?: number; start?: number; end?: number }>,
  totalDurationSec?: number
): WordTimingSpan[] {
  if (!Array.isArray(words) || words.length === 0) return [];
  const cap =
    typeof totalDurationSec === 'number' && Number.isFinite(totalDurationSec) && totalDurationSec > 0
      ? roundMs(totalDurationSec)
      : undefined;
  let prevEnd = 0;
  return words.map((w) => {
    const label = typeof w.text === 'string' ? w.text : typeof w.word === 'string' ? w.word : '';
    const rawStart =
      typeof w.start === 'number'
        ? w.start
        : typeof w.offsetSec === 'number'
          ? w.offsetSec
          : 0;
    const rawEnd =
      typeof w.end === 'number'
        ? w.end
        : rawStart + (typeof w.durationSec === 'number' ? Math.max(0, w.durationSec) : 0);
    const clampedStart = Math.max(prevEnd, roundMs(rawStart));
    const clampedEnd = Math.max(clampedStart, roundMs(rawEnd));
    const startSec = cap !== undefined ? Math.min(cap, clampedStart) : clampedStart;
    const endSec = cap !== undefined ? Math.min(cap, Math.max(startSec, clampedEnd)) : clampedEnd;
    prevEnd = endSec;
    return {
      word: label,
      startSec,
      endSec,
    };
  });
}

export function estimateProportionalWordTimings(
  text: string,
  totalDurationSec: number
): WordTimingSpan[] {
  const tokens = text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const safeDuration =
    Number.isFinite(totalDurationSec) && totalDurationSec > 0
      ? roundMs(totalDurationSec)
      : 0;
  if (tokens.length === 0 || safeDuration <= 0) return [];

  const weights = tokens.map((tok) => {
    const lexLen = tok.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length;
    return Math.max(2, lexLen || tok.length);
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || tokens.length;

  const spans: WordTimingSpan[] = [];
  let cursor = 0;
  let prevEnd = 0;
  tokens.forEach((tok, idx) => {
    const share = (weights[idx] / totalWeight) * safeDuration;
    const startSec = Math.min(safeDuration, Math.max(prevEnd, roundMs(cursor)));
    cursor += share;
    const endSec =
      idx === tokens.length - 1
        ? safeDuration
        : Math.min(safeDuration, Math.max(startSec, roundMs(cursor)));
    prevEnd = endSec;
    spans.push({
      word: tok,
      startSec,
      endSec,
    });
  });
  return spans;
}

export function estimateWordTimings(text: string, totalDurationSec: number): TtsWord[] {
  return estimateProportionalWordTimings(text, totalDurationSec).map((span) => ({
    text: span.word,
    offsetSec: span.startSec,
    durationSec: roundMs(Math.max(0, span.endSec - span.startSec)),
  }));
}

export function buildEstimatedSegmentAlignment(
  cleanText: string,
  audioDuration: number
): { alignment: SegmentAudioAlignment; words: TtsWord[]; wordTimings: WordTimingSpan[] } {
  const safeDuration =
    Number.isFinite(audioDuration) && audioDuration > 0 ? roundMs(audioDuration) : 0;
  const wordTimings = safeDuration > 0 ? estimateProportionalWordTimings(cleanText, safeDuration) : [];
  const words: TtsWord[] = wordTimings.map((span) => ({
    text: span.word,
    offsetSec: span.startSec,
    durationSec: roundMs(Math.max(0, span.endSec - span.startSec)),
  }));
  const cues: WordCue[] = wordTimings.map((span) => ({
    word: span.word,
    start: span.startSec,
    end: span.endSec,
    confidence: 0.5,
  }));
  return {
    alignment: {
      audioDuration: safeDuration,
      alignmentSource: 'estimated',
      words: cues,
    },
    words,
    wordTimings,
  };
}

export function validateAndNormalizeWordAlignment(options: {
  rawBoundaries: RawEdgeWordBoundary[];
  cleanText: string;
  audioDuration: number;
}): { alignment: SegmentAudioAlignment; words: TtsWord[]; wordTimings: WordTimingSpan[] } {
  const { rawBoundaries, cleanText, audioDuration } = options;
  const safeDuration =
    Number.isFinite(audioDuration) && audioDuration > 0 ? roundMs(audioDuration) : 0;

  if (safeDuration <= 0 || !Array.isArray(rawBoundaries) || rawBoundaries.length === 0) {
    return buildEstimatedSegmentAlignment(cleanText, safeDuration);
  }

  // Completeness & lexical consistency check
  const spokenLexicalTokens = (cleanText.match(/[\p{L}\p{N}]+/gu) || []).length;
  let boundaryLexicalTokens = 0;
  let prevOffset = -1;
  const validatedCues: WordCue[] = [];

  for (const raw of rawBoundaries) {
    // Accepter `.word` comme repli de `.text` (comme toWordTimingSpans) :
    // une liste de limites au format `.word` seul ne doit pas perdre
    // silencieusement tous les timings réels.
    const rawText = typeof raw?.text === 'string' ? raw.text : typeof raw?.word === 'string' ? raw.word : undefined;
    if (!rawText) {
      return buildEstimatedSegmentAlignment(cleanText, safeDuration);
    }
    const word = rawText.trim();
    if (!word) {
      return buildEstimatedSegmentAlignment(cleanText, safeDuration);
    }
    if (
      !Number.isFinite(raw.offsetSec) ||
      !Number.isFinite(raw.durationSec) ||
      raw.offsetSec < 0 ||
      raw.durationSec < 0
    ) {
      return buildEstimatedSegmentAlignment(cleanText, safeDuration);
    }
    if (raw.offsetSec < prevOffset) {
      return buildEstimatedSegmentAlignment(cleanText, safeDuration);
    }
    prevOffset = raw.offsetSec;

    const rawEnd = raw.offsetSec + raw.durationSec;
    // Allow 2ms float rounding variance, reject genuine overshoots beyond audioDuration
    if (rawEnd > safeDuration + 0.002) {
      return buildEstimatedSegmentAlignment(cleanText, safeDuration);
    }

    const start = Math.min(safeDuration, Math.max(0, roundMs(raw.offsetSec)));
    const end = Math.min(safeDuration, Math.max(start, roundMs(rawEnd)));
    boundaryLexicalTokens += (word.match(/[\p{L}\p{N}]+/gu) || []).length;

    validatedCues.push({
      word,
      start,
      end,
      confidence: 0.95,
    });
  }

  if (
    spokenLexicalTokens >= 3 &&
    validatedCues.length < Math.max(1, Math.floor(spokenLexicalTokens * 0.5))
  ) {
    return buildEstimatedSegmentAlignment(cleanText, safeDuration);
  }

  if (spokenLexicalTokens > 0 && boundaryLexicalTokens === 0) {
    return buildEstimatedSegmentAlignment(cleanText, safeDuration);
  }

  const normalizedWords: TtsWord[] = validatedCues.map((cue) => ({
    text: cue.word,
    offsetSec: cue.start,
    durationSec: roundMs(Math.max(0, cue.end - cue.start)),
  }));
  const wordTimings = toWordTimingSpans(validatedCues, safeDuration);

  return {
    alignment: {
      audioDuration: safeDuration,
      alignmentSource: 'edge_word_boundary',
      words: validatedCues,
    },
    words: normalizedWords,
    wordTimings,
  };
}

/**
 * Normalise des caractères lexicaux (minuscules, sans accents, sans ponctuation)
 * pour comparer des mots parlés et affichés — même règle que
 * `normalizeLexicalChars` dans `captionTextProcessor.ts`. Dupliqué ici
 * parce que le serveur tourne sous `node` brut (`npm start` : `node server.ts`)
 * où l'alias `@/` est irrésolu : `ttsHandler.ts` ne peut pas importer
 * `captionTextProcessor.ts`.
 */
function normalizeSpokenLexicalChars(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function normalizeSpokenTimingSpans(
  spans: WordTimingSpan[],
  audioDuration: number,
): WordTimingSpan[] {
  if (!Array.isArray(spans) || spans.length === 0) return [];
  const cap = roundMs(audioDuration);
  let prevEnd = 0;
  const out: WordTimingSpan[] = [];
  for (const span of spans) {
    if (!span || typeof span.word !== "string") continue;
    const word = span.word.trim();
    if (!word) continue;
    const safeStart = Math.max(prevEnd, roundMs(Math.max(0, span.startSec)));
    const safeEnd = Math.max(safeStart, roundMs(Math.max(safeStart, span.endSec)));
    const startSec = Math.min(cap, safeStart);
    const endSec = Math.min(cap, Math.max(startSec, safeEnd));
    prevEnd = endSec;
    out.push({ word, startSec, endSec });
  }
  return out;
}

function tryLexicalMergeSpokenTimings(
  targetTokens: string[],
  rawSpans: WordTimingSpan[],
): WordTimingSpan[] | null {
  if (targetTokens.length === 0 || rawSpans.length === 0) return null;
  const merged: WordTimingSpan[] = [];
  let rIdx = 0;
  for (let tIdx = 0; tIdx < targetTokens.length; tIdx++) {
    const token = targetTokens[tIdx];
    const targetLex = normalizeSpokenLexicalChars(token);
    if (rIdx >= rawSpans.length) return null;
    if (!targetLex) {
      const span = rawSpans[rIdx];
      merged.push({ word: token, startSec: span.startSec, endSec: span.endSec });
      rIdx += 1;
      continue;
    }
    const firstSpan = rawSpans[rIdx];
    const startSec = firstSpan.startSec;
    let endSec = firstSpan.endSec;
    let combinedLex = normalizeSpokenLexicalChars(firstSpan.word);
    rIdx += 1;
    while (
      combinedLex.length < targetLex.length &&
      rIdx < rawSpans.length &&
      targetLex.startsWith(combinedLex)
    ) {
      endSec = Math.max(endSec, rawSpans[rIdx].endSec);
      combinedLex += normalizeSpokenLexicalChars(rawSpans[rIdx].word);
      rIdx += 1;
    }
    if (combinedLex !== targetLex) return null;
    merged.push({ word: token, startSec, endSec: Math.max(startSec, roundMs(endSec)) });
  }
  if (rIdx !== rawSpans.length || merged.length !== targetTokens.length) return null;
  return merged;
}

function mergeSpokenApostropheSplits(spans: WordTimingSpan[]): WordTimingSpan[] {
  const result: WordTimingSpan[] = [];
  for (let i = 0; i < spans.length; i++) {
    const curr = spans[i];
    if (
      i + 1 < spans.length &&
      /[\p{L}\p{N}]['’-]$/u.test(curr.word)
    ) {
      const next = spans[i + 1];
      result.push({
        word: `${curr.word}${next.word}`,
        startSec: curr.startSec,
        endSec: Math.max(curr.endSec, next.endSec),
      });
      i += 1;
    } else {
      result.push(curr);
    }
  }
  return result;
}

/**
 * Ré-exprime des timings parlés (limites Edge réelles ou estimation) sur les
 * jetons affichés, via la carte affichage → parlé du normaliseur
 * (`normalizeFrenchForTtsWithMap`). Renvoie `null` quand les timings ne se
 * laissent pas réaligner sur la carte : l'appelant retombe alors sur une
 * estimation sur le texte affiché, jamais sur des timings parlés divergents.
 * Miroir du chemin 1 de `alignWordTimingsToDisplay` (`captionTextProcessor.ts`),
 * dupliqué ici pour la même raison que `normalizeSpokenLexicalChars` : le
 * serveur ne peut pas importer ce module (alias `@/` irrésolu sous `node` brut).
 */
export function realignSpokenTimingsToDisplay(
  displayToSpokenMap: DisplaySpokenTokenMapping[],
  spokenSpans: WordTimingSpan[],
  audioDuration: number,
): WordTimingSpan[] | null {
  if (!Array.isArray(displayToSpokenMap) || displayToSpokenMap.length === 0) {
    return null;
  }
  if (!Array.isArray(spokenSpans) || spokenSpans.length === 0) return null;
  const safeDuration =
    Number.isFinite(audioDuration) && audioDuration > 0
      ? roundMs(audioDuration)
      : 0;
  if (safeDuration <= 0) return null;
  const flatSpokenTokens = displayToSpokenMap.flatMap((m) => m.spokenTokens);
  if (flatSpokenTokens.length === 0) return null;

  const normalized = normalizeSpokenTimingSpans(spokenSpans, safeDuration);
  if (normalized.length === 0) return null;
  const merged =
    tryLexicalMergeSpokenTimings(flatSpokenTokens, normalized) ??
    (normalized.length === flatSpokenTokens.length ? normalized : null) ??
    (() => {
      const apostropheMerged = mergeSpokenApostropheSplits(normalized);
      return apostropheMerged.length === flatSpokenTokens.length
        ? apostropheMerged
        : null;
    })();
  if (!merged || merged.length !== flatSpokenTokens.length) return null;

  const out: WordTimingSpan[] = [];
  for (const entry of displayToSpokenMap) {
    const slice = merged.slice(entry.spokenStartIndex, entry.spokenEndIndex);
    if (slice.length === 0) return null;
    const first = slice[0];
    const last = slice[slice.length - 1];
    out.push({
      word: entry.displayToken,
      startSec: first.startSec,
      endSec: Math.max(first.startSec, last.endSec),
    });
  }
  return out;
}

export function resolveKokoroConfiguredUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.KOKORO_TTS_URL?.trim() || env.KOKORO_BASE_URL?.trim() || undefined;
}

function getKokoroEnvConfig(): { ttsUrl?: string; pythonPath?: string } {
  loadEnvFiles();
  return {
    ttsUrl: resolveKokoroConfiguredUrl(),
    pythonPath: process.env.KOKORO_PYTHON_PATH?.trim() || undefined,
  };
}

function validateSafeLocalEndpoint(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocole Kokoro TTS non autorisé.');
  }
  return parsed;
}

export function sanitizeLocalServiceError(err: unknown, secrets: Array<string | undefined>): string {
  let msg = err instanceof Error ? err.message : String(err);
  for (const s of secrets) {
    if (!s) continue;
    msg = msg.split(s).join('[LOCAL_ENGINE]');
  }
  if (msg.includes(KOKORO_PYTHON_SCRIPT)) {
    msg = msg.split(KOKORO_PYTHON_SCRIPT).join('[SCRIPT_OMITTED]');
  }
  // Never dump inline Python `-c ...` command bodies into logs or error payloads
  msg = msg.replace(
    /(Command failed:\s*(?:"[^"]*"|'[^']*'|\S+)\s+-c\s+)[\s\S]*/i,
    '$1[SCRIPT_OMITTED]'
  );
  msg = msg.replace(
    /(?:\s|^)-c\s+(?:import\s+base64|def\s+main\()[\s\S]*/i,
    ' -c [SCRIPT_OMITTED]'
  );
  const homeDir = os.homedir();
  if (homeDir && homeDir.length >= 4) {
    msg = msg.split(homeDir).join('[HOME]');
  }
  const tmpDir = os.tmpdir();
  if (tmpDir && tmpDir.length >= 4) {
    msg = msg.split(tmpDir).join('[TMP]');
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(
    /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)([^\s,;'"&]+)/gi,
    '$1[REDACTED]'
  );
  return msg;
}

export async function probeKokoroAvailability(options: {
  fetchImpl?: typeof fetch;
  existsSyncImpl?: (p: string) => boolean;
} = {}): Promise<KokoroAvailability> {
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();
  const fetchFn = options.fetchImpl || fetch;
  const existsFn = options.existsSyncImpl || fs.existsSync;

  if (ttsUrl) {
    try {
      const parsed = validateSafeLocalEndpoint(ttsUrl);
      const baseOrigin = `${parsed.protocol}//${parsed.host}`;
      const probeUrls = parsed.pathname && parsed.pathname !== '/'
        ? [parsed.toString(), `${baseOrigin}/health`]
        : [`${baseOrigin}/health`, `${baseOrigin}/v1/audio/models`];

      for (const probeUrl of probeUrls) {
        try {
          const res = await fetchFn(probeUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(1200),
          });
          if (res.ok || res.status === 405) {
            return { available: true, mode: 'http', defaultVoice: 'ff_siwis' };
          }
        } catch {
          // Try next probe candidate
        }
      }
    } catch {
      // Invalid URL or unreachable
    }
  }

  if (pythonPath) {
    try {
      if (existsFn(pythonPath)) {
        return { available: true, mode: 'python', defaultVoice: 'ff_siwis' };
      }
    } catch {
      // ignore
    }
  }

  return { available: false, mode: 'none', defaultVoice: 'ff_siwis' };
}

export function runKokoroPythonSubprocess(
  pythonPath: string,
  text: string,
  voice: string,
  options: { timeoutMs?: number } = {}
): Promise<Buffer> {
  const normalizedVoice = normalizeKokoroVoiceId(voice);
  const timeoutMs =
    options.timeoutMs !== undefined
      ? clampKokoroTimeoutMs(options.timeoutMs)
      : resolveKokoroPythonTimeoutMs();

  return new Promise((resolve, reject) => {
    const isWindowsBatch =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(pythonPath);
    let tempPyScriptDir: string | null = null;
    let tempPyScriptPath: string | null = null;
    let command = pythonPath;
    let args = ['-c', KOKORO_PYTHON_SCRIPT];

    const cleanupTempScript = () => {
      if (tempPyScriptDir) {
        try {
          fs.rmSync(tempPyScriptDir, { recursive: true, force: true });
        } catch {
          // ignore temp cleanup failure
        }
        tempPyScriptDir = null;
        tempPyScriptPath = null;
      } else if (tempPyScriptPath) {
        try {
          fs.rmSync(tempPyScriptPath, { force: true });
        } catch {
          // ignore temp cleanup failure
        }
        tempPyScriptPath = null;
      }
    };

    let useVerbatimArgs = false;
    if (isWindowsBatch) {
      if (/["&|<>^%\r\n]/.test(pythonPath)) {
        reject(
          new KokoroSubprocessError(
            'Sous-processus Kokoro refusé : caractères non autorisés dans le chemin batch.',
            {
              code: null,
              exitCode: null,
              signal: null,
              killed: false,
              stderrTail: '',
              kind: 'crash',
            }
          )
        );
        return;
      }
      try {
        tempPyScriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoro-tts-'));
        tempPyScriptPath = path.join(tempPyScriptDir, 'synth.py');
        fs.writeFileSync(tempPyScriptPath, KOKORO_PYTHON_SCRIPT, {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
      } catch (writeErr) {
        cleanupTempScript();
        reject(writeErr);
        return;
      }
      command = process.env.ComSpec || 'cmd.exe';
      args = ['/d', '/s', '/c', `""${pythonPath}" "${tempPyScriptPath}""`];
      useVerbatimArgs = true;
    }

    const child = execFile(
      command,
      args,
      {
        shell: false,
        windowsVerbatimArguments: useVerbatimArgs,
        timeout: timeoutMs,
        maxBuffer: 25 * 1024 * 1024,
        env: buildKokoroWorkerEnv(),
      },
      (error, stdout, stderr) => {
        const secretsToRedact = [pythonPath, tempPyScriptPath ?? undefined];
        cleanupTempScript();
        const rawStderr = (typeof stderr === 'string' ? stderr : String(stderr || '')).trim();
        const sanitizedStderr = rawStderr
          ? sanitizeLocalServiceError(rawStderr, secretsToRedact)
          : '';
        const stderrTail =
          sanitizedStderr.length > KOKORO_STDERR_TAIL_MAX_CHARS
            ? sanitizedStderr.slice(-KOKORO_STDERR_TAIL_MAX_CHARS)
            : sanitizedStderr;

        if (error) {
          const execErr = error as NodeJS.ErrnoException & {
            code?: number | string | null;
            signal?: NodeJS.Signals | null;
            killed?: boolean;
          };
          const errCode = typeof execErr.code === 'string' ? execErr.code : null;
          const exitCode =
            errCode !== null
              ? null
              : typeof execErr.code === 'number'
                ? execErr.code
                : typeof child.exitCode === 'number'
                  ? child.exitCode
                  : null;
          const signal = execErr.signal ?? child.signalCode ?? null;
          const killed = Boolean(execErr.killed || child.killed);

          const missingEspeak = /espeak(?:-ng)?/i.test(sanitizedStderr);
          const missingModule =
            /ModuleNotFoundError[^\n]*\bkokoro\b|No module named ['"]?kokoro['"]?|ImportError:[^\n]*\bkokoro\b/i.test(
              sanitizedStderr
            );

          let kind: KokoroErrorKind;
          if (errCode === 'ENOENT') {
            kind = 'enoent';
          } else if (missingModule) {
            kind = 'missing_module';
          } else if (killed || signal === 'SIGTERM' || signal === 'SIGKILL' || errCode === 'ETIMEDOUT') {
            kind = 'timeout';
          } else {
            kind = 'crash';
          }

          const metaParts = [
            `code=${errCode ?? 'null'}`,
            `exitCode=${exitCode ?? 'null'}`,
            `signal=${signal ?? 'null'}`,
            `killed=${killed}`,
          ];
          if (killed) metaParts.push(`timeoutMs=${timeoutMs}`);
          if (missingEspeak) metaParts.push('espeak-ng unavailable');
          if (missingModule) metaParts.push('module kokoro missing');
          const metaSummary = metaParts.join(', ');

          if (stderrTail) {
            console.warn(`[Kokoro-TTS] Subprocess failed (${metaSummary}): ${stderrTail}`);
          } else {
            console.warn(`[Kokoro-TTS] Subprocess failed (${metaSummary})`);
          }

          const detail = missingEspeak
            ? 'espeak-ng introuvable ou indisponible'
            : missingModule
              ? 'ModuleNotFoundError: module kokoro introuvable'
              : errCode === 'ENOENT'
                ? 'exécutable Python introuvable (ENOENT)'
                : killed
                  ? `délai dépassé (${timeoutMs} ms)`
                  : stderrTail || `échec du sous-processus (${metaSummary})`;

          reject(
            new KokoroSubprocessError(`Sous-processus Kokoro échoué (${metaSummary}) : ${detail}`, {
              code: errCode,
              exitCode,
              signal,
              killed,
              stderrTail,
              kind,
            })
          );
          return;
        }
        const b64 = (stdout || '').trim();
        if (!b64) {
          if (stderrTail) {
            console.warn(`[Kokoro-TTS] Python empty stdout; stderr: ${stderrTail}`);
          }
          reject(new Error('Sortie Kokoro Python vide.'));
          return;
        }
        try {
          const wavBuf = Buffer.from(b64, 'base64');
          resolve(wavBuf);
        } catch {
          reject(new Error('Décodage WAV Kokoro impossible.'));
        }
      }
    );
    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if Python exits immediately (e.g. missing espeak-ng or module)
      });
      child.stdin.write(JSON.stringify({ text, voice: normalizedVoice, lang_code: 'f' }));
      child.stdin.end();
    }
  });
}

function resolveKokoroWorkerScriptPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const siblingScript = path.resolve(currentDir, '..', 'scripts', 'kokoro_worker.py');
  if (fs.existsSync(siblingScript)) {
    return siblingScript;
  }
  return path.resolve(process.cwd(), 'server', 'scripts', 'kokoro_worker.py');
}

function killProcessTreeBestEffort(pid: number | undefined, child?: ChildProcess | null): void {
  if (child && !child.killed) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  if (process.platform === 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      const killer = execFile(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { shell: false, timeout: 5000 },
        () => {
          // ignore taskkill errors if process already exited
        }
      );
      if (typeof killer.unref === 'function') {
        killer.unref();
      }
    } catch {
      // ignore
    }
  }
}

interface KokoroWorkerResponse {
  id?: string | number | null;
  ok?: boolean;
  path?: string;
  duration?: number;
  sampleRate?: number;
  error?: string;
  kind?: string;
}

interface ActiveKokoroWorker {
  pythonPath: string;
  scriptPath: string;
  child: ChildProcess;
  warm: boolean;
  stdoutBuffer: string;
  stderrTail: string;
  pending: {
    id: string;
    timer: NodeJS.Timeout;
    resolve: (res: KokoroWorkerResponse) => void;
    reject: (err: Error) => void;
  } | null;
  reqSeq: number;
  closed: boolean;
}

let activeKokoroWorker: ActiveKokoroWorker | null = null;
let kokoroExitHookRegistered = false;

export function getKokoroWorkerStatus(): {
  running: boolean;
  warm: boolean;
  pid: number | null;
  active: number;
  queued: number;
  maxObservedActive: number;
} {
  return {
    running: Boolean(activeKokoroWorker && !activeKokoroWorker.closed),
    warm: Boolean(activeKokoroWorker && !activeKokoroWorker.closed && activeKokoroWorker.warm),
    pid: activeKokoroWorker?.child.pid ?? null,
    active: kokoroActiveCount,
    queued: kokoroWaitQueue.length,
    maxObservedActive: kokoroMaxObservedActive,
  };
}

function rejectPendingWorkerRequest(worker: ActiveKokoroWorker, err: Error): void {
  const pending = worker.pending;
  if (!pending) return;
  worker.pending = null;
  clearTimeout(pending.timer);
  pending.reject(err);
}

function destroyKokoroWorker(worker: ActiveKokoroWorker | null, reason = 'worker terminated'): void {
  if (!worker || worker.closed) return;
  worker.closed = true;
  if (activeKokoroWorker === worker) {
    activeKokoroWorker = null;
  }
  const pid = worker.child.pid;
  try {
    if (worker.child.stdin && !worker.child.stdin.destroyed) {
      worker.child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n');
      worker.child.stdin.end();
    }
  } catch {
    // ignore broken pipe on shutdown
  }
  rejectPendingWorkerRequest(
    worker,
    new KokoroSubprocessError(`Sous-processus Kokoro interrompu : ${reason}`, {
      code: null,
      exitCode: worker.child.exitCode,
      signal: worker.child.signalCode,
      killed: true,
      stderrTail: worker.stderrTail,
      kind: 'timeout',
    })
  );
  killProcessTreeBestEffort(pid, worker.child);
}

function ensureKokoroExitHook(): void {
  if (kokoroExitHookRegistered) return;
  kokoroExitHookRegistered = true;
  process.once('exit', () => {
    destroyKokoroWorker(activeKokoroWorker, 'process exit');
  });
}

export async function shutdownKokoroWorkerForTesting(): Promise<void> {
  const worker = activeKokoroWorker;
  if (!worker) return;
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    worker.child.once('exit', done);
    worker.child.once('close', done);
    destroyKokoroWorker(worker, 'test shutdown');
    const guard = setTimeout(done, 800);
    if (typeof guard.unref === 'function') guard.unref();
  });
}

export function spawnPersistentKokoroWorker(
  pythonPath: string,
  scriptPath: string,
  options?: { platform?: NodeJS.Platform }
): ActiveKokoroWorker {
  ensureKokoroExitHook();
  const effectivePlatform = options?.platform ?? process.platform;
  const isWindowsBatch = effectivePlatform === 'win32' && /\.(cmd|bat)$/i.test(pythonPath);
  if (isWindowsBatch && /["&|<>^%\r\n]/.test(pythonPath)) {
    throw new KokoroSubprocessError(
      'Worker Kokoro refusé : caractères non autorisés dans le chemin batch.',
      {
        code: null,
        exitCode: null,
        signal: null,
        killed: false,
        stderrTail: '',
        kind: 'crash',
      }
    );
  }
  const command = isWindowsBatch ? process.env.ComSpec || 'cmd.exe' : pythonPath;
  // Même forme d'appel que le chemin one-shot : '/d', '/s', '/c' avec les
  // chemins entre guillemets et windowsVerbatimArguments, sinon un chemin
  // contenant un espace (ex. `C:\Program Files\...`) est découpé par cmd.exe.
  const args = isWindowsBatch ? ['/d', '/s', '/c', `""${pythonPath}" "${scriptPath}""`] : [scriptPath];

  const child = spawn(command, args, {
    shell: false,
    windowsVerbatimArguments: isWindowsBatch,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: buildKokoroWorkerEnv(),
  });
  if (typeof child.unref === 'function') {
    child.unref();
  }

  const worker: ActiveKokoroWorker = {
    pythonPath,
    scriptPath,
    child,
    warm: false,
    stdoutBuffer: '',
    stderrTail: '',
    pending: null,
    reqSeq: 0,
    closed: false,
  };

  child.stdin?.on('error', () => {
    // ignore EPIPE if Python exits immediately
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    const sanitized = sanitizeLocalServiceError(text, [pythonPath, scriptPath]);
    const combined = (worker.stderrTail + sanitized).trim();
    worker.stderrTail =
      combined.length > KOKORO_STDERR_TAIL_MAX_CHARS
        ? combined.slice(-KOKORO_STDERR_TAIL_MAX_CHARS)
        : combined;
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    worker.stdoutBuffer += chunk.toString('utf8');
    if (worker.stdoutBuffer.length > KOKORO_WORKER_STDOUT_MAX_CHARS) {
      // Une ligne sans fin démesurée ne doit pas faire croître le tampon
      // sans borne : on ne garde que la queue, comme pour stderrTail.
      worker.stdoutBuffer = worker.stdoutBuffer.slice(-KOKORO_WORKER_STDOUT_MAX_CHARS);
    }
    let newlineIdx = worker.stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = worker.stdoutBuffer.slice(0, newlineIdx).trim();
      worker.stdoutBuffer = worker.stdoutBuffer.slice(newlineIdx + 1);
      newlineIdx = worker.stdoutBuffer.indexOf('\n');
      if (!line) continue;
      let parsed: KokoroWorkerResponse;
      try {
        parsed = JSON.parse(line) as KokoroWorkerResponse;
      } catch {
        continue;
      }
      const pending = worker.pending;
      if (pending && (parsed.id === undefined || parsed.id === null || String(parsed.id) === pending.id)) {
        worker.pending = null;
        clearTimeout(pending.timer);
        pending.resolve(parsed);
      }
    }
  });

  child.on('error', (err: NodeJS.ErrnoException) => {
    worker.closed = true;
    if (activeKokoroWorker === worker) activeKokoroWorker = null;
    const isEnoent = err.code === 'ENOENT';
    const detail = isEnoent
      ? 'exécutable Python introuvable (ENOENT)'
      : sanitizeLocalServiceError(err, [pythonPath, scriptPath]);
    rejectPendingWorkerRequest(
      worker,
      new KokoroSubprocessError(`Sous-processus Kokoro échoué (${detail})`, {
        code: err.code || null,
        exitCode: null,
        signal: null,
        killed: false,
        stderrTail: worker.stderrTail,
        kind: isEnoent ? 'enoent' : 'crash',
      })
    );
  });

  child.on('exit', (exitCode, signal) => {
    const wasClosed = worker.closed;
    worker.closed = true;
    if (activeKokoroWorker === worker) activeKokoroWorker = null;
    if (worker.pending) {
      const stderr = worker.stderrTail;
      const missingModule =
        /ModuleNotFoundError[^\n]*\bkokoro\b|No module named ['"]?kokoro['"]?|ImportError:[^\n]*\bkokoro\b/i.test(
          stderr
        );
      const missingEspeak = /espeak(?:-ng)?/i.test(stderr);
      const kind: KokoroErrorKind = missingModule
        ? 'missing_module'
        : wasClosed || signal === 'SIGTERM' || signal === 'SIGKILL'
          ? 'timeout'
          : 'crash';
      const detail = missingEspeak
        ? 'espeak-ng introuvable ou indisponible'
        : missingModule
          ? 'ModuleNotFoundError: module kokoro introuvable'
          : stderr || `exitCode=${exitCode ?? 'null'}, signal=${signal ?? 'null'}`;
      rejectPendingWorkerRequest(
        worker,
        new KokoroSubprocessError(`Sous-processus Kokoro arrêté : ${detail}`, {
          code: null,
          exitCode: exitCode ?? null,
          signal: signal ?? null,
          killed: wasClosed,
          stderrTail: stderr,
          kind,
        })
      );
    }
  });

  activeKokoroWorker = worker;
  return worker;
}

export async function runKokoroWorkerRequest(
  pythonPath: string,
  text: string,
  voice: string,
  options: { timeoutMs?: number; warmTimeoutMs?: number } = {}
): Promise<Buffer> {
  const scriptPath = resolveKokoroWorkerScriptPath();
  if (!fs.existsSync(scriptPath)) {
    return runKokoroPythonSubprocess(pythonPath, text, voice, {
      timeoutMs: options.timeoutMs,
    });
  }

  let worker = activeKokoroWorker;
  if (!worker || worker.closed || worker.pythonPath !== pythonPath || worker.scriptPath !== scriptPath) {
    if (worker) {
      destroyKokoroWorker(worker, 'worker config changed');
    }
    worker = spawnPersistentKokoroWorker(pythonPath, scriptPath);
  }

  const isWarm = worker.warm;
  const timeoutMs = isWarm
    ? options.warmTimeoutMs !== undefined
      ? clampKokoroWarmTimeoutMs(options.warmTimeoutMs)
      : resolveKokoroWarmTimeoutMs()
    : options.timeoutMs !== undefined
      ? clampKokoroTimeoutMs(options.timeoutMs)
      : resolveKokoroPythonTimeoutMs();

  worker.reqSeq += 1;
  const reqId = String(worker.reqSeq);
  const normalizedVoice = normalizeKokoroVoiceId(voice);

  const response = await new Promise<KokoroWorkerResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      destroyKokoroWorker(worker, `délai dépassé (${timeoutMs} ms, warm=${isWarm})`);
      reject(
        new KokoroSubprocessError(
          `Sous-processus Kokoro échoué (killed=true, timeoutMs=${timeoutMs}, warm=${isWarm}) : délai dépassé (${timeoutMs} ms)`,
          {
            code: 'ETIMEDOUT',
            exitCode: null,
            signal: 'SIGTERM',
            killed: true,
            stderrTail: worker!.stderrTail,
            kind: 'timeout',
          }
        )
      );
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    worker!.pending = { id: reqId, timer, resolve, reject };
    try {
      worker!.child.stdin?.write(
        JSON.stringify({ id: reqId, text, voice: normalizedVoice, lang_code: 'f', speed: 1.0 }) + '\n'
      );
    } catch (writeErr) {
      worker!.pending = null;
      clearTimeout(timer);
      reject(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
    }
  });

  if (!response.ok) {
    const rawKind = String(response.kind || 'crash');
    const kind: KokoroErrorKind =
      rawKind === 'missing_module'
        ? 'missing_module'
        : rawKind === 'timeout'
          ? 'timeout'
          : 'crash';
    const detail = sanitizeLocalServiceError(
      response.error || 'échec du worker Kokoro',
      [pythonPath, scriptPath]
    );
    throw new KokoroSubprocessError(`Sous-processus Kokoro échoué (${detail})`, {
      code: null,
      exitCode: null,
      signal: null,
      killed: false,
      stderrTail: worker.stderrTail,
      kind,
    });
  }

  worker.warm = true;
  if (!response.path || typeof response.path !== 'string') {
    throw new TtsInvalidAudioError('chemin WAV Kokoro manquant');
  }

  // Confine worker temp WAV path strictly inside os.tmpdir()
  const resolvedTmp = path.resolve(os.tmpdir());
  const resolvedWav = path.resolve(response.path);
  const tmpPrefix = resolvedTmp.endsWith(path.sep) ? resolvedTmp : `${resolvedTmp}${path.sep}`;
  const isInsideTmp =
    process.platform === 'win32'
      ? resolvedWav.toLowerCase().startsWith(tmpPrefix.toLowerCase())
      : resolvedWav.startsWith(tmpPrefix);
  if (!isInsideTmp) {
    throw new TtsInvalidAudioError('chemin WAV Kokoro hors dossier temporaire');
  }

  try {
    return await fs.promises.readFile(resolvedWav);
  } finally {
    fs.promises.rm(resolvedWav, { force: true }).catch(() => {
      // ignore temp WAV cleanup error
    });
  }
}

const MAX_KOKORO_RESPONSE_BYTES = 16 * 1024 * 1024;

async function readBoundedTtsBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = res.headers?.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`Réponse Kokoro trop volumineuse (> ${maxBytes} octets).`);
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Réponse Kokoro trop volumineuse (> ${maxBytes} octets).`);
    }
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Réponse Kokoro trop volumineuse (> ${maxBytes} octets).`);
      }
      chunks.push(value);
    }
    return Buffer.concat(
      chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
      totalBytes
    );
  } finally {
    reader.releaseLock();
  }
}

async function synthesizeWithKokoro(
  cleanText: string,
  requestedVoice: string,
  options: {
    fetchImpl?: typeof fetch;
    pythonRunner?: (pythonPath: string, text: string, voice: string) => Promise<Buffer>;
    nowFn?: () => number;
    pythonTimeoutMs?: number;
  } = {}
): Promise<TtsCacheEntry> {
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();
  const nowFn = options.nowFn || Date.now;
  const voice = normalizeKokoroVoiceId(requestedVoice);
  const fetchFn = options.fetchImpl || fetch;

  const initialNow = nowFn();
  if (initialNow < kokoroCircuitState.openUntil) {
    throw new KokoroCircuitOpenError(kokoroCircuitState.openUntil - initialNow);
  }

  const attemptSeq = ++kokoroAttemptSeq;

  if (ttsUrl) {
    try {
      const parsed = validateSafeLocalEndpoint(ttsUrl);
      const endpoint =
        parsed.pathname && parsed.pathname !== '/'
          ? parsed.toString()
          : `${parsed.protocol}//${parsed.host}/v1/audio/speech`;

      const response = await fetchFn(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'audio/wav, application/json',
        },
        body: JSON.stringify({
          model: 'kokoro',
          input: cleanText,
          text: cleanText,
          voice,
          lang_code: 'f',
          response_format: 'wav',
        }),
        signal: AbortSignal.timeout(25000),
      });

      if (response.status >= 300 && response.status < 400) {
        throw new Error(`Redirection Kokoro refusée (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        throw new Error(`Kokoro HTTP ${response.status}`);
      }

      const contentType = response.headers.get('content-type') || '';
      const rawBuffer = await readBoundedTtsBuffer(response, MAX_KOKORO_RESPONSE_BYTES);
      let wavBuffer: Buffer;
      let explicitDuration = 0;

      if (contentType.includes('application/json')) {
        const json = JSON.parse(rawBuffer.toString('utf8')) as {
          audioBase64?: string;
          audio_base64?: string;
          durationSec?: number;
        };
        const rawB64 = (json.audioBase64 || json.audio_base64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!rawB64) {
          throw new Error('Réponse JSON Kokoro sans audio.');
        }
        wavBuffer = Buffer.from(rawB64, 'base64');
        explicitDuration = typeof json.durationSec === 'number' ? json.durationSec : 0;
      } else {
        wavBuffer = rawBuffer;
      }

      const audioCheck = validateAndDetectAudioPayload(wavBuffer);
      if (!audioCheck.ok || !audioCheck.mimeType) {
        throw new TtsInvalidAudioError(audioCheck.reason || 'flux Kokoro HTTP invalide');
      }
      const detectedMime = audioCheck.mimeType;

      const parsedDuration = detectedMime === 'audio/wav' ? parseWavDurationSeconds(wavBuffer) : 0;
      const durationSec =
        explicitDuration > 0
          ? explicitDuration
          : parsedDuration > 0
            ? parsedDuration
            : Math.max(1, Math.round((wavBuffer.length / (detectedMime === 'audio/wav' ? 48000 : 6000)) * 100) / 100);
      const estimated = buildEstimatedSegmentAlignment(cleanText, durationSec);

      recordKokoroSuccess(nowFn(), attemptSeq);
      return {
        audioBase64: `data:${detectedMime};base64,${wavBuffer.toString('base64')}`,
        durationSec: estimated.alignment.audioDuration,
        words: estimated.words,
        wordTimings: estimated.wordTimings,
        alignment: estimated.alignment,
        mimeType: detectedMime,
        voice,
        providerUsed: 'kokoro',
        engineUsed: 'kokoro',
        fallbackUsed: false,
      };
    } catch (err) {
      const kind = classifyKokoroError(err);
      const reason = sanitizeLocalServiceError(err, [ttsUrl, pythonPath]);
      recordKokoroFailure(kind, reason, nowFn(), attemptSeq);
      throw err;
    }
  }

  if (pythonPath) {
    return runWithKokoroMutex(async () => {
      // Re-check circuit breaker AFTER acquiring the mutex so queued callers fail fast
      const slotNow = nowFn();
      if (slotNow < kokoroCircuitState.openUntil) {
        throw new KokoroCircuitOpenError(kokoroCircuitState.openUntil - slotNow);
      }
      try {
        const wavBuffer = options.pythonRunner
          ? await options.pythonRunner(pythonPath, cleanText, voice)
          : await runKokoroWorkerRequest(pythonPath, cleanText, voice, {
              timeoutMs: options.pythonTimeoutMs,
            });
        const audioCheck = validateAndDetectAudioPayload(wavBuffer);
        if (!audioCheck.ok || !audioCheck.mimeType) {
          throw new TtsInvalidAudioError(audioCheck.reason || 'flux Kokoro Python invalide');
        }
        const detectedMime = audioCheck.mimeType;
        const parsedDuration = detectedMime === 'audio/wav' ? parseWavDurationSeconds(wavBuffer) : 0;
        const durationSec =
          parsedDuration > 0
            ? parsedDuration
            : Math.max(1, Math.round((wavBuffer.length / (detectedMime === 'audio/wav' ? 48000 : 6000)) * 100) / 100);
        const estimated = buildEstimatedSegmentAlignment(cleanText, durationSec);

        recordKokoroSuccess(nowFn(), attemptSeq);
        return {
          audioBase64: `data:${detectedMime};base64,${wavBuffer.toString('base64')}`,
          durationSec: estimated.alignment.audioDuration,
          words: estimated.words,
          wordTimings: estimated.wordTimings,
          alignment: estimated.alignment,
          mimeType: detectedMime,
          voice,
          providerUsed: 'kokoro',
          engineUsed: 'kokoro',
          fallbackUsed: false,
        };
      } catch (err) {
        const kind = classifyKokoroError(err);
        const reason = sanitizeLocalServiceError(err, [ttsUrl, pythonPath]);
        recordKokoroFailure(kind, reason, nowFn(), attemptSeq);
        throw err;
      }
    });
  }

  throw new Error('Aucun moteur local Kokoro-82M configuré.');
}

async function synthesizeWithEdgeTts(
  cleanText: string,
  voice: string,
  context?: { timeoutMs: number; onCleanupReady: (fn: () => void) => void }
): Promise<TtsCacheEntry> {
  const effectiveEdgeVoice = normalizeEdgeVoiceId(voice);
  const timeoutMs = context?.timeoutMs ?? resolveEdgeTtsTimeoutMs();
  const ipv4Agent = createEdgeTtsIpv4Agent({ timeoutMs });
  const tts = new MsEdgeTTS({
    agent: ipv4Agent,
    connectionTimeoutMs: timeoutMs,
    synthesisTimeoutMs: Math.max(timeoutMs, EDGE_TTS_SYNTHESIS_TIMEOUT_MS),
  });
  let audioStreamRef: NodeJS.ReadableStream | null = null;
  let metadataStreamRef: NodeJS.ReadableStream | null = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      (audioStreamRef as { destroy?: () => void } | null)?.destroy?.();
    } catch {
      // ignore
    }
    try {
      (metadataStreamRef as { destroy?: () => void } | null)?.destroy?.();
    } catch {
      // ignore
    }
    try {
      tts.close();
    } catch {
      // ignore
    }
    try {
      ipv4Agent.destroy();
    } catch {
      // ignore
    }
  };
  context?.onCleanupReady(cleanup);

  try {
    await tts.setMetadata(effectiveEdgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
      wordBoundaryEnabled: true,
      sentenceBoundaryEnabled: true,
    });

    const resStream = await tts.toStream(cleanText);
    audioStreamRef = resStream.audioStream;
    metadataStreamRef = resStream.metadataStream || null;
  const audioChunks: Buffer[] = [];
  const rawBoundaries: RawEdgeWordBoundary[] = [];
  let maxTimeSec = 0;

  if (resStream.metadataStream) {
    resStream.metadataStream.on('data', (chunk) => {
      try {
        const parsed = JSON.parse(chunk.toString('utf-8'));
        for (const item of parsed.Metadata || []) {
          if (item.Type === 'WordBoundary' && item.Data) {
            const rawOffset = Number(item.Data.Offset ?? 0);
            const rawDuration = Number(item.Data.Duration ?? 0);
            const offsetSec = rawOffset / 10000000;
            const durationSec = rawDuration / 10000000;
            const wordText = String(item.Data.text?.Text ?? '');
            rawBoundaries.push({
              text: wordText,
              offsetSec,
              durationSec,
            });
            if (Number.isFinite(offsetSec) && Number.isFinite(durationSec)) {
              const endSec = offsetSec + durationSec;
              if (endSec > maxTimeSec) maxTimeSec = endSec;
            }
          } else if (item.Type === 'SentenceBoundary' && item.Data) {
            const sEnd = (Number(item.Data.Offset ?? 0) + Number(item.Data.Duration ?? 0)) / 10000000;
            if (Number.isFinite(sEnd) && sEnd > maxTimeSec) maxTimeSec = sEnd;
          }
        }
      } catch {
        // Ignore transient parsing errors on chunks
      }
    });
  }

  resStream.audioStream.on('data', (chunk: Buffer) => {
    audioChunks.push(chunk);
  });

  await Promise.all([
    new Promise<void>((resolve, reject) => {
      resStream.audioStream.on('end', () => resolve());
      // 'close' : destroy() sur timeout n'émet ni 'end' ni 'error' ; sans
      // lui la promesse en vol ne se résout jamais après le nettoyage.
      resStream.audioStream.on('close', () => resolve());
      resStream.audioStream.on('error', reject);
    }),
    resStream.metadataStream
      ? new Promise<void>((resolve) => {
          resStream.metadataStream!.on('close', () => resolve());
          resStream.metadataStream!.on('end', () => resolve());
          resStream.metadataStream!.on('error', () => resolve());
        })
      : Promise.resolve(),
  ]);

  // Associate WordBoundary events with the synthesized audio buffer only after the stream completes
  const totalBuffer = Buffer.concat(audioChunks);
  const edgeAudioCheck = validateAndDetectAudioPayload(totalBuffer);
  if (!edgeAudioCheck.ok || !edgeAudioCheck.mimeType) {
    throw new TtsInvalidAudioError(edgeAudioCheck.reason || 'flux Edge TTS vide ou invalide');
  }
  const mimeType = edgeAudioCheck.mimeType;
  const audioBase64 = `data:${mimeType};base64,${totalBuffer.toString('base64')}`;

  let durationSec = maxTimeSec;
  if (durationSec <= 0) {
    durationSec = Math.max(1, Math.round((totalBuffer.length / 6000) * 10) / 10);
  }
  const resolvedDuration = roundMs(durationSec);
  const { alignment, words, wordTimings } = validateAndNormalizeWordAlignment({
    rawBoundaries,
    cleanText,
    audioDuration: resolvedDuration,
  });

    return {
      audioBase64,
      durationSec: alignment.audioDuration,
      words,
      wordTimings,
      alignment,
      mimeType,
      voice: effectiveEdgeVoice,
      providerUsed: 'msedge-tts',
      engineUsed: 'edge',
      fallbackUsed: false,
    };
  } finally {
    cleanup();
  }
}

export async function synthesizeSpeechServer(options: {
  text: string;
  voice?: string;
  fetchImpl?: typeof fetch;
  pythonRunner?: (pythonPath: string, text: string, voice: string) => Promise<Buffer>;
  edgeSynthesizer?: (cleanText: string, voice: string) => Promise<TtsCacheEntry>;
  piperRunner?: PiperRunnerFn;
  piperSpawnImpl?: PiperSpawnFn;
  piperTimeoutMs?: number;
  piperEnv?: NodeJS.ProcessEnv;
  nowFn?: () => number;
  edgeTimeoutMs?: number;
  edgeRetryDelayMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  maxEdgeConcurrency?: number;
  kokoroTimeoutMs?: number;
}): Promise<TtsCacheEntry & { fromCache?: boolean }> {
  const cleanText = cleanTextForTts(options.text || '');
  // Carte affichage → parlé : le texte parlé normalisé est envoyé aux moteurs,
  // le texte affiché (sous-titres, timings) ne change pas. Sans transformation
  // (aucun nombre, date, devise, pourcentage, sigle), le texte parlé est
  // identique au texte affiché et le reste du code est inchangé. La clé de
  // cache reste le texte affiché : la normalisation est déterministe, donc un
  // même texte affiché donne toujours le même texte parlé.
  const spokenMap = normalizeFrenchForTtsWithMap(cleanText);
  const spokenText = spokenMap.spokenText;
  const hasSpokenMap = spokenMap.displayToSpokenMap.some(
    (m) => m.hasPronunciationHint,
  );
  const rawVoice = (options.voice || '').trim();
  const useKokoro = isKokoroVoiceId(rawVoice);
  const piperConfig = getPiperEnvConfig(options.piperEnv);
  const usePiper = Boolean(piperConfig.modelPath && !useKokoro);
  const piperVoiceId = piperConfig.modelPath ? getPiperModelVoiceId(piperConfig.modelPath) : null;
  const canonicalVoice = useKokoro
    ? normalizeKokoroVoiceId(rawVoice)
    : usePiper && piperVoiceId
      ? piperVoiceId
      : normalizeEdgeVoiceId(rawVoice);

  if (!cleanText) {
    return {
      audioBase64: '',
      durationSec: 0,
      words: [],
      wordTimings: [],
      alignment: {
        audioDuration: 0,
        alignmentSource: 'estimated',
        words: [],
      },
      mimeType: useKokoro || usePiper ? 'audio/wav' : 'audio/mp3',
      voice: canonicalVoice,
      providerUsed: useKokoro ? 'kokoro' : usePiper ? 'piper' : 'msedge-tts',
      engineUsed: useKokoro ? 'kokoro' : usePiper ? 'piper' : 'edge',
    };
  }

  const cacheKey = usePiper ? `piper:${canonicalVoice}:${cleanText}` : `${canonicalVoice}:${cleanText}`;
  const cached = getTtsCacheEntry(cacheKey);
  if (cached) {
    return { ...cached, fromCache: true };
  }

  const edgeFn = options.edgeSynthesizer || synthesizeWithEdgeTts;
  const edgeExecOptions = {
    nowFn: options.nowFn,
    timeoutMs: options.edgeTimeoutMs,
    retryDelayMs: options.edgeRetryDelayMs,
    sleepImpl: options.sleepImpl,
    maxConcurrency: options.maxEdgeConcurrency,
  };
  const nowFn = options.nowFn || Date.now;
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();

  const normalizeEdgePayload = (
    edgeRes: TtsCacheEntry,
    extra: Partial<TtsCacheEntry> = {}
  ): TtsCacheEntry => {
    const ensured =
      edgeRes.alignment ??
      validateAndNormalizeWordAlignment({
        rawBoundaries: (edgeRes.words || []).map((w) => ({
          text: w.text,
          word: (w as { word?: string }).word,
          offsetSec: w.offsetSec,
          durationSec: w.durationSec,
        })),
        cleanText: spokenText,
        audioDuration: edgeRes.durationSec,
      }).alignment;
    const ensuredTimings =
      edgeRes.wordTimings && edgeRes.wordTimings.length > 0
        ? edgeRes.wordTimings
        : toWordTimingSpans(ensured.words, ensured.audioDuration);
    return {
      ...edgeRes,
      wordTimings: ensuredTimings,
      alignment: ensured,
      providerUsed: 'msedge-tts',
      engineUsed: 'edge',
      ...extra,
    };
  };

  let resultPayload: TtsCacheEntry;
  let shouldCache = true;
  if (usePiper && piperConfig.modelPath) {
    // Do NOT silently fall back to cloud Edge TTS when PIPER_MODEL is pinned.
    // CLI Piper emits no word boundaries (`rawBoundaries: []`), so estimated timings
    // drive captions and Vox highlighterSweep synchronization.
    const { wavBuffer, voiceId } = await synthesizeWithPiperWav({
      text: spokenText,
      modelPath: piperConfig.modelPath,
      pythonPath: piperConfig.pythonPath,
      timeoutMs: options.piperTimeoutMs,
      spawnImpl: options.piperSpawnImpl,
      runner: options.piperRunner,
    });
    const parsedDuration = parseWavDurationSeconds(wavBuffer);
    const durationSec =
      parsedDuration > 0
        ? parsedDuration
        : Math.max(0.5, Math.round((wavBuffer.length / 44100) * 100) / 100);
    const estimated = validateAndNormalizeWordAlignment({
      rawBoundaries: [],
      cleanText: spokenText,
      audioDuration: durationSec,
    });
    resultPayload = {
      audioBase64: `data:audio/wav;base64,${wavBuffer.toString('base64')}`,
      durationSec: estimated.alignment.audioDuration,
      words: estimated.words,
      wordTimings: estimated.wordTimings,
      alignment: estimated.alignment,
      mimeType: 'audio/wav',
      voice: voiceId,
      providerUsed: 'piper',
      engineUsed: 'piper',
      fallbackUsed: false,
    };
  } else if (useKokoro) {
    try {
      resultPayload = await synthesizeWithKokoro(spokenText, canonicalVoice, {
        fetchImpl: options.fetchImpl,
        pythonRunner: options.pythonRunner,
        nowFn,
        pythonTimeoutMs: options.kokoroTimeoutMs,
      });
    } catch (kokoroErr) {
      if (!(kokoroErr instanceof KokoroCircuitOpenError)) {
        const safeReason = sanitizeLocalServiceError(kokoroErr, [ttsUrl, pythonPath]);
        console.warn(
          `[Kokoro-TTS] Unavailable (${safeReason}), falling back to Edge-TTS (${DEFAULT_EDGE_VOICE}).`
        );
      }
      try {
        const fallback = await executeEdgeTtsWithCircuitBreaker(
          spokenText,
          DEFAULT_EDGE_VOICE,
          edgeFn,
          edgeExecOptions
        );
        // Comme pour le repli Edge -> Kokoro : ne pas mettre en cache l'audio
        // Edge sous la clé de voix Kokoro, sinon les requêtes suivantes pour
        // cette voix Kokoro renverraient de l'audio Edge sans réessayer Kokoro.
        shouldCache = false;
        resultPayload = normalizeEdgePayload(fallback, {
          voice: normalizeEdgeVoiceId(fallback.voice),
          fallbackUsed: true,
          fallbackReason: 'Kokoro-82M indisponible localement, repli Edge-TTS effectué.',
        });
      } catch (edgeErr) {
        const edgeOpen =
          edgeErr instanceof EdgeTtsCircuitOpenError || isEdgeTtsCircuitOpen(nowFn());
        const edgeCode =
          edgeErr instanceof EdgeTtsCircuitOpenError
            ? edgeErr.code
            : classifyEdgeTtsFailureStage(edgeErr).toUpperCase();
        const edgeSummary = sanitizeLocalServiceError(edgeErr, [ttsUrl, pythonPath]);
        const kokoroCode =
          kokoroErr instanceof KokoroCircuitOpenError
            ? kokoroErr.code
            : classifyKokoroError(kokoroErr).toUpperCase();
        const kokoroSummary = sanitizeLocalServiceError(kokoroErr, [ttsUrl, pythonPath]);
        throw new TtsUnavailableError(
          `Synthèse vocale indisponible : Kokoro-82M (${kokoroCode}) et Edge TTS (${edgeCode}) sont tous deux inaccessibles.`,
          edgeOpen,
          {
            edgeError: { code: edgeCode, summary: edgeSummary },
            kokoroError: { code: kokoroCode, summary: kokoroSummary },
          }
        );
      }
    }
  } else {
    try {
      const edgeRes = await executeEdgeTtsWithCircuitBreaker(
        spokenText,
        canonicalVoice,
        edgeFn,
        edgeExecOptions
      );
      resultPayload = normalizeEdgePayload(edgeRes);
    } catch (edgeErr) {
      const circuitOpen =
        edgeErr instanceof EdgeTtsCircuitOpenError || isEdgeTtsCircuitOpen(nowFn());
      const edgeFailures = getEdgeTtsCircuitStatus(nowFn()).consecutiveFailures;
      console.warn(
        `[TTS Handler] Edge TTS indisponible (circuitOpen=${circuitOpen}, failures=${edgeFailures}/${EDGE_TTS_FAILURE_THRESHOLD}), tentative de repli local Kokoro-82M (${DEFAULT_KOKORO_VOICE}).`
      );
      try {
        const kokoroFallback = await synthesizeWithKokoro(spokenText, DEFAULT_KOKORO_VOICE, {
          fetchImpl: options.fetchImpl,
          pythonRunner: options.pythonRunner,
          nowFn,
          pythonTimeoutMs: options.kokoroTimeoutMs,
        });
        shouldCache = false;
        resultPayload = {
          ...kokoroFallback,
          providerUsed: 'kokoro',
          engineUsed: 'kokoro',
          fallbackUsed: true,
          fallbackReason: circuitOpen
            ? 'Edge TTS temporairement indisponible (circuit ouvert 60 s), bascule locale vers Kokoro-82M.'
            : 'Edge TTS indisponible, bascule locale automatique vers Kokoro-82M.',
          edgeCircuitOpen: circuitOpen,
        };
        console.warn(
          `[TTS Handler] Repli local Kokoro-82M réussi après échec Edge TTS (circuitOpen=${circuitOpen}, durée=${kokoroFallback.durationSec} s).`
        );
      } catch (kokoroErr) {
        const safeKokoro =
          kokoroErr instanceof KokoroCircuitOpenError
            ? kokoroErr.message
            : sanitizeLocalServiceError(kokoroErr, [ttsUrl, pythonPath]);
        const safeEdge =
          edgeErr instanceof EdgeTtsCircuitOpenError
            ? edgeErr.message
            : sanitizeLocalServiceError(edgeErr, [ttsUrl, pythonPath]);
        const edgeCode =
          edgeErr instanceof EdgeTtsCircuitOpenError
            ? edgeErr.code
            : classifyEdgeTtsFailureStage(edgeErr).toUpperCase();
        const kokoroCode =
          kokoroErr instanceof KokoroCircuitOpenError
            ? kokoroErr.code
            : classifyKokoroError(kokoroErr).toUpperCase();
        if (
          !(edgeErr instanceof EdgeTtsCircuitOpenError) &&
          !(kokoroErr instanceof KokoroCircuitOpenError)
        ) {
          console.warn(
            `[TTS Handler] Fallback Kokoro-82M indisponible (${safeKokoro}) après erreur Edge TTS (${safeEdge}).`
          );
        }
        throw new TtsUnavailableError(
          circuitOpen
            ? `Synthèse vocale indisponible : circuit Edge TTS ouvert (${edgeCode}) et Kokoro-82M local indisponible (${kokoroCode}).`
            : `Synthèse vocale indisponible : Edge TTS inaccessible (${edgeCode}) et Kokoro-82M local indisponible (${kokoroCode}).`,
          circuitOpen,
          {
            edgeError: { code: edgeCode, summary: safeEdge },
            kokoroError: { code: kokoroCode, summary: safeKokoro },
          }
        );
      }
    }
  }

  // Carte affichage → parlé : les timings du moteur portent sur les mots parlés ;
  // on les ré-exprime sur les jetons affichés avant de mettre en cache et de
  // répondre. Si la carte ne permet pas de réaligner (limites moteur
  // incohérentes avec le texte parlé), on retombe sur une estimation sur le
  // texte affiché : jamais de timings parlés divergents stockés.
  if (hasSpokenMap) {
    const spokenTimings =
      resultPayload.wordTimings && resultPayload.wordTimings.length > 0
        ? resultPayload.wordTimings
        : toWordTimingSpans(resultPayload.words, resultPayload.durationSec);
    const realigned = realignSpokenTimingsToDisplay(
      spokenMap.displayToSpokenMap,
      spokenTimings,
      resultPayload.durationSec,
    );
    if (realigned) {
      const sourceIsEdge =
        resultPayload.alignment?.alignmentSource === 'edge_word_boundary';
      resultPayload = {
        ...resultPayload,
        words: realigned.map((span) => ({
          text: span.word,
          offsetSec: span.startSec,
          durationSec: roundMs(Math.max(0, span.endSec - span.startSec)),
        })),
        wordTimings: realigned,
        alignment: resultPayload.alignment
          ? {
              ...resultPayload.alignment,
              words: realigned.map((span) => ({
                word: span.word,
                start: span.startSec,
                end: span.endSec,
                confidence: sourceIsEdge ? 0.95 : 0.5,
              })),
            }
          : undefined,
      };
    } else {
      const estimated = buildEstimatedSegmentAlignment(
        cleanText,
        resultPayload.durationSec,
      );
      resultPayload = {
        ...resultPayload,
        words: estimated.words,
        wordTimings: estimated.wordTimings,
        alignment: estimated.alignment,
      };
    }
  }

  const finalAudioCheck = validateAudioDataUri(resultPayload.audioBase64);
  if (!finalAudioCheck.ok) {
    throw new TtsInvalidAudioError(finalAudioCheck.reason || 'payload audio TTS invalide');
  }

  if (shouldCache) {
    setTtsCacheEntry(cacheKey, resultPayload);
  }

  return resultPayload;
}

export async function handleTtsRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname === '/api/tts/health' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const kokoro = await probeKokoroAvailability();
    const piper = probePiperAvailability();
    const edgeCircuit = getEdgeTtsCircuitStatus();
    const kokoroCircuit = getKokoroCircuitStatus();
    const degraded =
      !piper.available && edgeCircuit.isOpen && (!kokoro.available || kokoroCircuit.isOpen);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: degraded ? 'degraded' : 'ok',
        degraded,
        provider: piper.configured ? 'piper' : 'msedge-tts',
        defaultVoice: piper.configured && piper.voiceId ? piper.voiceId : DEFAULT_EDGE_VOICE,
        kokoro,
        piper,
        edgeCircuit: {
          open: edgeCircuit.isOpen,
          remainingMs: edgeCircuit.remainingMs,
          consecutiveFailures: edgeCircuit.consecutiveFailures,
          lastErrorKind: edgeCircuit.lastErrorKind,
        },
        kokoroCircuit: {
          open: kokoroCircuit.isOpen,
          remainingMs: kokoroCircuit.remainingMs,
          consecutiveFailures: kokoroCircuit.consecutiveFailures,
          lastErrorKind: kokoroCircuit.lastErrorKind,
        },
        kokoroWorker: getKokoroWorkerStatus(),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/tts/voices' && req.method === 'GET') {
    if (!requireStudioAccessAuth(req, res)) {
      return true;
    }
    const kokoro = await probeKokoroAvailability();
    const piper = probePiperAvailability();
    const kokoroCircuit = getKokoroCircuitStatus();
    const kokoroReady = kokoro.available && !kokoroCircuit.isOpen;
    const kokoroOption: TtsVoiceOption = {
      ...KOKORO_VOICE_OPTION,
      available: kokoroReady,
    };
    const piperOption: TtsVoiceOption | null =
      piper.configured && piper.voiceId
        ? {
            id: piper.voiceId,
            name: `Piper (${piper.voiceId})`,
            label: `Piper Local — ${piper.voiceId}`,
            gender: 'Female',
            provider: 'piper',
            langCode: 'fr',
            available: piper.available,
          }
        : null;
    const voices = [
      ...(piperOption && piperOption.available ? [piperOption] : []),
      ...EDGE_VOICES,
      ...(kokoroReady ? [kokoroOption] : []),
    ];
    const allVoices = [
      ...(piperOption ? [piperOption] : []),
      ...EDGE_VOICES,
      kokoroOption,
    ];
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        defaultVoice: piperOption && piperOption.available ? piperOption.id : DEFAULT_EDGE_VOICE,
        voices,
        allVoices,
        piperAvailable: piper.available,
        piperConfigured: piper.configured,
        piperVoice: piper.voiceId,
        piperReason: piper.reason ?? null,
        kokoroAvailable: kokoroReady,
        kokoroConfigured: kokoro.available,
        kokoroMode: kokoro.mode,
        kokoroCircuit: {
          open: kokoroCircuit.isOpen,
          remainingMs: kokoroCircuit.remainingMs,
          consecutiveFailures: kokoroCircuit.consecutiveFailures,
          lastErrorKind: kokoroCircuit.lastErrorKind,
        },
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/tts') {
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
        'tts',
        getConfiguredHourlyQuota('TTS_RATE_LIMIT_PER_HOUR', 180)
      )
    ) {
      return true;
    }

    try {
      const parsedBody = await readBoundedJsonBody<{
        text?: string;
        voice?: string;
        rate?: string | number;
      }>(req, 512 * 1024);

      const resultPayload = await synthesizeSpeechServer({
        text: typeof parsedBody.text === 'string' ? parsedBody.text : '',
        voice: typeof parsedBody.voice === 'string' ? parsedBody.voice : undefined,
      });

      if (resultPayload.audioBase64) {
        const wireCheck = validateAudioDataUri(resultPayload.audioBase64);
        if (!wireCheck.ok) {
          throw new TtsInvalidAudioError(wireCheck.reason || 'flux audio invalide');
        }
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, ...resultPayload }));
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      if (err instanceof PiperTtsError) {
        res.statusCode = err.statusCode;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            code: err.code,
            error: err.message,
          })
        );
        return true;
      }
      if (err instanceof TtsInvalidAudioError) {
        res.statusCode = err.statusCode;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            code: err.code,
            error: err.message,
          })
        );
        return true;
      }
      if (err instanceof TtsUnavailableError) {
        res.statusCode = err.statusCode;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            degraded: true,
            code: err.code,
            error: err.message,
            edgeCircuitOpen: err.edgeCircuitOpen,
            kokoroAvailable: false,
            ...(err.edgeError ? { edgeError: err.edgeError } : {}),
            ...(err.kokoroError ? { kokoroError: err.kokoroError } : {}),
          })
        );
        return true;
      }
      const { ttsUrl, pythonPath } = getKokoroEnvConfig();
      const safeMsg = sanitizeLocalServiceError(err, [ttsUrl, pythonPath]);
      console.error('[TTS Handler] Synthesis error:', safeMsg);
      sendJsonError(res, 500, 'Erreur lors de la synthèse vocale sur le serveur.');
    }

    return true;
  }

  return false;
}
