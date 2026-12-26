import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  EXPORT_AUTH_HEADER,
  type ExportAuthorization,
  type ExportFrameBundleMetadata,
} from '../../src/lib/exportAuthorization.ts';
import {
  AUDIO_DUCKING,
  type AudioCueEvent,
  buildLoudnormFilter,
  buildRoomToneFilter,
  buildSfxCueFilter,
  buildSynthBedFilter,
  dbToGain,
  sanitizeAudioCueEvents,
} from '../../src/lib/audioCues.ts';
import { MP3_EXPORT_ROUTE, handleAudioMp3Export } from './mp3ExportHandler.ts';
import * as batchQueue from '../lib/batchQueue.ts';
import {
  buildBatchCacheKey,
  getCachedSegment,
  hashFileSha256,
  hashFilesSha256,
  setCachedSegment,
} from '../lib/segmentCache.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  acquireTranscodeSlot,
  constantTimeEqualStrings,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  parseExportAuthorizationHeader,
  readBoundedJsonBody,
  releaseTranscodeSlot,
  requireStudioAccessAuth,
  sendJsonError,
  verifyAndConsumeExportAuthorization,
} from '../security.ts';
import {
  getQaExportTimeoutMs,
  qaResultToHeaders,
  runExportQaAdvisory,
} from '../lib/exportQaGate.ts';

export const ANFS_MAGIC = 'ANFS';
const MAX_HEADER_BYTES = 65536;
export const MAX_FRAME_COUNT = 1_800;
const MAX_AUDIO_BYTES = 150 * 1024 * 1024;
const MAX_SINGLE_FRAME_BYTES = 20 * 1024 * 1024;
export const MAX_TRANSCODE_BODY_BYTES = 150 * 1024 * 1024;
const ALLOWED_FRAME_FORMATS = new Set(['jpeg', 'png', 'webp']);

export const DEFAULT_FFMPEG_TIMEOUT_MS = 120_000;
export const DEFAULT_SIGKILL_DELAY_MS = 2_000;
const DEFAULT_FFPROBE_TIMEOUT_MS = 20_000;
export const EXPORT_LOUDNORM_FILTER = buildLoudnormFilter(); // -14 LUFS / -1 dBTP (AUDIO_DUCKING, P6)
const BATCH_SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_BATCH_COUNT = 32;

export class TranscodeValidationError extends Error {
  statusCode = 400;
  constructor(message = 'Requête de transcodage vidéo invalide.') {
    super(message);
    this.name = 'TranscodeValidationError';
  }
}

export class TranscodeTimeoutError extends Error {
  statusCode = 504;
  constructor(message = 'Délai dépassé lors de l’encodage FFmpeg.') {
    super(message);
    this.name = 'TranscodeTimeoutError';
  }
}

export interface FrameSequenceHeader {
  fps: number;
  width: number;
  height: number;
  frameCount: number;
  expectedDuration: number;
  frameFormat: 'jpeg' | 'png' | 'webp';
  audioByteLength: number;
  backgroundMusicAsset?: string;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: AudioCueEvent[];
  synthBedEnabled?: boolean;
  generationId?: string;
  approvalFingerprint?: string;
  mediaRightsFingerprint?: string;
  aiReviewFingerprint?: string;
  nonce?: string;
  isDraft?: boolean;
}

export interface JsonFrameSequencePayload {
  fps: number;
  width: number;
  height: number;
  expectedDuration: number;
  frameFormat?: 'jpeg' | 'png' | 'webp';
  audioWavBase64: string;
  framesBase64: string[];
  backgroundMusicAsset?: string;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: AudioCueEvent[];
  synthBedEnabled?: boolean;
  generationId?: string;
  approvalFingerprint?: string;
  mediaRightsFingerprint?: string;
  aiReviewFingerprint?: string;
  nonce?: string;
  isDraft?: boolean;
}

export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: {
    timeoutMs?: number;
    sigkillDelayMs?: number;
    abortSignal?: AbortSignal;
    spawnImpl?: typeof spawn;
  }
) => Promise<CommandResult>;

function getPositiveEnvInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function runCommandWithEscalatingTimeout(
  command: string,
  args: string[],
  options: {
    timeoutMs?: number;
    sigkillDelayMs?: number;
    abortSignal?: AbortSignal;
    spawnImpl?: typeof spawn;
  } = {}
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
  const sigkillDelayMs = options.sigkillDelayMs ?? DEFAULT_SIGKILL_DELAY_MS;
  const spawnFn = options.spawnImpl || spawn;

  return new Promise((resolve, reject) => {
    if (options.abortSignal?.aborted) {
      reject(new Error('Opération vidéo annulée suite à la déconnexion du client.'));
      return;
    }

    const child = spawnFn(command, args, {
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let sigkillTimer: ReturnType<typeof setTimeout> | null = null;

    const triggerEscalation = () => {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore kill race
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          if (settled) return;
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore kill race
          }
        }, sigkillDelayMs);
      }
    };

    const sigtermTimer = setTimeout(() => {
      timedOut = true;
      triggerEscalation();
    }, timeoutMs);

    const onAbort = () => {
      triggerEscalation();
    };
    options.abortSignal?.addEventListener('abort', onAbort, { once: true });

    const cleanupListeners = () => {
      clearTimeout(sigtermTimer);
      if (sigkillTimer) {
        clearTimeout(sigkillTimer);
        sigkillTimer = null;
      }
      options.abortSignal?.removeEventListener('abort', onAbort);
    };

    child.stdout?.on('data', (data) => {
      if (stdout.length < 256 * 1024) {
        stdout += data.toString();
      }
    });
    child.stderr?.on('data', (data) => {
      if (stderr.length < 256 * 1024) {
        stderr += data.toString();
      }
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

function defaultRunCommand(
  command: string,
  args: string[],
  options: {
    timeoutMs?: number;
    sigkillDelayMs?: number;
    abortSignal?: AbortSignal;
    spawnImpl?: typeof spawn;
  } = {}
): Promise<CommandResult> {
  return runCommandWithEscalatingTimeout(command, args, options);
}

let activeCommandRunner: CommandRunner = defaultRunCommand;

export function setTranscodeCommandRunnerForTesting(runner: CommandRunner | null): void {
  activeCommandRunner = runner || defaultRunCommand;
  cachedDraftWatermarkCapabilities.clear();
}

function getFfprobePath(): string {
  if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  if (!process.env.FFMPEG_PATH) return 'ffprobe';

  const ffmpegPath = process.env.FFMPEG_PATH;
  if (!path.dirname(ffmpegPath) || path.dirname(ffmpegPath) === '.') return 'ffprobe';
  const extension = path.extname(ffmpegPath);
  const executableName = path.basename(ffmpegPath, extension);
  const probeName = executableName.replace(/ffmpeg/i, 'ffprobe');
  return probeName === executableName
    ? 'ffprobe'
    : path.join(path.dirname(ffmpegPath), `${probeName}${extension}`);
}

export function normalizeFfmpegPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function formatFfmpegConcatLine(filePath: string): string {
  const normalized = normalizeFfmpegPath(filePath).replace(/'/g, "'\\''");
  return `file '${normalized}'`;
}

const FFMPEG_ERROR_LINE_RE =
  /(?:error|invalid|conversion failed|no such|option\b|could not|failed|unable to|einval|permission denied|not found|corrupt|\bnan\b)/i;

/**
 * Formats FFmpeg stderr for thrown errors while preserving diagnostic error lines
 * that would otherwise be truncated away by trailing libx264/aac summary stats.
 */
export function formatFfmpegFailureStderr(stderr: string, maxChars = 1200): string {
  const safeStderr = String(stderr || '');
  const lines = safeStderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return safeStderr.slice(-maxChars).trim();
  }

  const matchedErrorLines = lines.filter((line) => FFMPEG_ERROR_LINE_RE.test(line));
  const tailLines = lines.slice(-6);

  const selected: string[] = [];
  const seen = new Set<string>();
  for (const line of [...matchedErrorLines, ...tailLines]) {
    if (seen.has(line)) continue;
    seen.add(line);
    selected.push(line);
  }

  const combined = selected.join('\n');
  if (combined.length <= maxChars) {
    return combined;
  }

  // Prioritize error lines first, then keep as much trailing context as fits
  const errorOnly = matchedErrorLines.join('\n');
  if (errorOnly.length >= maxChars) {
    return errorOnly.slice(0, maxChars);
  }
  const remaining = Math.max(0, maxChars - errorOnly.length - 1);
  const tailText = tailLines.join('\n');
  return errorOnly
    ? `${errorOnly}\n${tailText.slice(-remaining)}`
    : tailText.slice(-maxChars);
}

/**
 * Returns true ONLY for standard uncompressed 16-bit PCM RIFF/WAVE files whose
 * `data` chunk contains exclusively 0x0000 samples (pure digital silence).
 * Returns false for any non-WAV, compressed, malformed, or non-silent audio.
 */
export function isDigitalSilenceWav(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (stat.size <= 44 || stat.size > MAX_AUDIO_BYTES) return false;

    const headerBuf = Buffer.alloc(12);
    if (fs.readSync(fd, headerBuf, 0, 12, 0) !== 12) return false;
    if (
      headerBuf.toString('ascii', 0, 4) !== 'RIFF' ||
      headerBuf.toString('ascii', 8, 12) !== 'WAVE'
    ) {
      return false;
    }

    let audioFormat = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataLength = 0;
    let cursor = 12;
    const chunkHdr = Buffer.alloc(8);

    while (cursor + 8 <= stat.size) {
      if (fs.readSync(fd, chunkHdr, 0, 8, cursor) !== 8) break;
      const chunkId = chunkHdr.toString('ascii', 0, 4);
      const chunkSize = chunkHdr.readUInt32LE(4);
      const bodyStart = cursor + 8;

      if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= stat.size) {
        const fmtBuf = Buffer.alloc(16);
        if (fs.readSync(fd, fmtBuf, 0, 16, bodyStart) !== 16) return false;
        audioFormat = fmtBuf.readUInt16LE(0);
        bitsPerSample = fmtBuf.readUInt16LE(14);
      } else if (chunkId === 'data') {
        dataOffset = bodyStart;
        dataLength = Math.min(chunkSize, stat.size - bodyStart);
        break;
      }
      cursor = bodyStart + chunkSize + (chunkSize % 2);
    }

    if (audioFormat !== 1 || bitsPerSample !== 16 || dataOffset < 0 || dataLength < 2) {
      return false;
    }

    const sampleBuf = Buffer.alloc(Math.min(64 * 1024, dataLength));
    let remaining = dataLength;
    let pos = dataOffset;
    while (remaining > 0) {
      const toRead = Math.min(sampleBuf.length, remaining);
      const bytesRead = fs.readSync(fd, sampleBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;
      for (let i = 0; i < bytesRead; i++) {
        if (sampleBuf[i] !== 0) return false;
      }
      pos += bytesRead;
      remaining -= bytesRead;
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

export async function probeMedia(
  filePath: string,
  options: { timeoutMs?: number; abortSignal?: AbortSignal } = {}
) {
  const timeoutMs =
    options.timeoutMs ?? getPositiveEnvInt('FFPROBE_TIMEOUT_MS', DEFAULT_FFPROBE_TIMEOUT_MS);
  const normalizedFilePath = normalizeFfmpegPath(filePath);
  const result = await activeCommandRunner(
    getFfprobePath(),
    [
      '-v',
      'error',
      '-show_entries',
      'format=format_name,duration:stream=codec_type,codec_name,width,height',
      '-of',
      'json',
      normalizedFilePath,
    ],
    { timeoutMs, abortSignal: options.abortSignal }
  );
  if (result.timedOut || result.signal === 'SIGTERM' || result.signal === 'SIGKILL') {
    throw new TranscodeTimeoutError('Délai dépassé lors de la vérification ffprobe.');
  }
  if (result.code !== 0) {
    throw new Error(
      `Échec de vérification ffprobe : ${result.stderr.trim() || `code ${result.code}`}`
    );
  }

  const probe = JSON.parse(result.stdout) as {
    format?: { format_name?: string; duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
    }>;
  };
  const duration = Number(probe.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('ffprobe n’a pas retourné une durée vidéo valide.');
  }
  return {
    formatName: probe.format?.format_name || '',
    duration,
    streams: probe.streams || [],
  };
}

function assertConfinedPath(workDir: string, targetFile: string): string {
  const resolvedBase = path.resolve(workDir);
  const resolvedTarget = path.resolve(targetFile);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Chemin temporaire non autorisé.');
  }
  return resolvedTarget;
}

const ALLOWED_BUNDLED_AUDIO_EXTS = new Set(['.wav', '.mp3', '.aac', '.ogg', '.flac']);
const MAX_TRANSITION_CUES = 32;

export function resolveBundledAudioAssetPath(
  rawAsset?: string | null,
  options: { assetsDir?: string; existsImpl?: (p: string) => boolean } = {}
): string | null {
  if (typeof rawAsset !== 'string') return null;
  const trimmed = rawAsset.trim();
  if (!trimmed) return null;

  if (
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    throw new TranscodeValidationError('Chemin de musique de fond non autorisé.');
  }

  let relative = trimmed;
  if (relative.startsWith('/assets/')) {
    relative = relative.slice('/assets/'.length);
  } else if (relative.startsWith('assets/')) {
    relative = relative.slice('assets/'.length);
  }

  if (!relative || relative.includes('/') || !/^[a-zA-Z0-9._-]+$/.test(relative)) {
    throw new TranscodeValidationError('Nom de ressource audio de fond invalide.');
  }

  const ext = path.extname(relative).toLowerCase();
  if (!ALLOWED_BUNDLED_AUDIO_EXTS.has(ext)) {
    throw new TranscodeValidationError('Format de ressource audio de fond non supporté.');
  }

  const assetsDir = options.assetsDir ?? path.resolve(process.cwd(), 'public', 'assets');
  let confinedPath: string;
  try {
    confinedPath = assertConfinedPath(assetsDir, path.join(assetsDir, relative));
  } catch {
    throw new TranscodeValidationError('Chemin de musique de fond hors répertoire autorisé.');
  }

  const existsFn = options.existsImpl ?? fs.existsSync;
  if (!existsFn(confinedPath)) {
    throw new TranscodeValidationError('Ressource audio de fond introuvable.');
  }
  return confinedPath;
}

export function buildBroadcastAudioFilterGraph(params: {
  hasMusic: boolean;
  musicVolume?: number;
  expectedDuration: number;
  skipAudioLoudnorm?: boolean;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: AudioCueEvent[];
  synthBedEnabled?: boolean;
  roomToneEnabled?: boolean;
}): {
  filterComplex?: string;
  audioFilter?: string;
  audioMapLabel: string;
} {
  const safeDuration = Math.max(0.1, Number(params.expectedDuration) || 0.1);
  const rawVol = typeof params.musicVolume === 'number' ? params.musicVolume : 0;
  const clampedVol = Number.isFinite(rawVol) ? Math.max(0, Math.min(1, rawVol)) : 0;
  const validCues = (params.transitionCueTimestampsSec || [])
    .filter(
      (t) =>
        Number.isFinite(t) &&
        t > 0.05 &&
        t <= 600 &&
        t < safeDuration - 0.15
    )
    .slice(0, MAX_TRANSITION_CUES);

  // P6 — Événements SFX typés (carte AUDIO_SFX_CUES) : horodatages issus
  // exclusivement des frontières de plans / événements du render spec.
  const validTypedCues = sanitizeAudioCueEvents(params.audioCueEvents, safeDuration);
  const roomToneEnabled = params.roomToneEnabled !== false;
  const synthBedEnabled = params.synthBedEnabled === true;

  const hasMusicTrack = params.hasMusic && clampedVol > 0;
  if (
    !hasMusicTrack &&
    validCues.length === 0 &&
    validTypedCues.length === 0 &&
    !synthBedEnabled &&
    !roomToneEnabled
  ) {
    return {
      audioFilter: params.skipAudioLoudnorm ? undefined : EXPORT_LOUDNORM_FILTER,
      audioMapLabel: '1:a:0',
    };
  }

  const trimDur = safeDuration.toFixed(3);
  // P6 — Le lit musical est calé à -19 dB sous la voix (AUDIO_DUCKING) :
  // `musicVolume` (0-1) reste un trim utilisateur par-dessus ce niveau.
  const bedGain = dbToGain(AUDIO_DUCKING.bedLevelDb);
  const volStr = (clampedVol * bedGain).toFixed(4);
  const duck = AUDIO_DUCKING;

  const stages: string[] = [];
  const mixInputs: string[] = ['[narr_mix]'];

  if (hasMusicTrack) {
    stages.push(
      '[1:a]aformat=sample_rates=44100:channel_layouts=stereo,asplit=2[narr_mix][narr_sc]',
      // Creux de clarté vocale 2-4 kHz sur la musique (les consonnes restent lisibles).
      `[2:a]aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimDur},asetpts=PTS-STARTPTS,equalizer=f=${duck.vocalCarveCenterHz}:width_type=o:width=1:g=${duck.vocalCarveGainDb},volume=${volStr}[music_vol]`,
      `[music_vol][narr_sc]sidechaincompress=threshold=${duck.sidechainThreshold}:ratio=${duck.sidechainRatio}:attack=${duck.sidechainAttackMs}:release=${duck.sidechainReleaseMs}:makeup=1:level_sc=1[music_ducked]`
    );
    mixInputs.push('[music_ducked]');
  } else {
    stages.push('[1:a]aformat=sample_rates=44100:channel_layouts=stereo[narr_mix]');
  }

  // P6 — Nappe instrumentale de synthèse (désactivée par défaut) : aucun fichier externe.
  if (synthBedEnabled) {
    const bed = buildSynthBedFilter(safeDuration);
    stages.push(bed.stage);
    mixInputs.push(bed.label);
  }

  // P6 — Plancher de bruit de salle à -55 dB (graine fixe) : jamais de silence numérique mort.
  if (roomToneEnabled) {
    const room = buildRoomToneFilter(safeDuration);
    stages.push(room.stage);
    mixInputs.push(room.label);
  }

  validCues.forEach((cueSec, idx) => {
    const delayMs = Math.max(1, Math.round(cueSec * 1000));
    const pingDelayMs = delayMs + 320;
    // Soft 0.24s 110Hz->320Hz swept camera whoosh + 0.14s damped 1320Hz radar ping 0.32s later (~-22 dB / 0.08 gain)
    stages.push(
      `aevalsrc=0.08*(sin(2*PI*(110+210*(t/0.24))*t)+0.35*sin(2*PI*(220+420*(t/0.24))*t))*sin(PI*t/0.24):s=44100:c=stereo:d=0.24,adelay=${delayMs}|${delayMs}[whoosh_${idx}]`,
      `aevalsrc=0.08*sin(2*PI*1320*t)*exp(-18*t):s=44100:c=stereo:d=0.14,adelay=${pingDelayMs}|${pingDelayMs}[ping_${idx}]`,
      `[whoosh_${idx}][ping_${idx}]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[cue_${idx}]`
    );
    mixInputs.push(`[cue_${idx}]`);
  });

  // P6 — SFX typés depuis la carte AUDIO_SFX_CUES (déterministe).
  validTypedCues.forEach((event, idx) => {
    const built = buildSfxCueFilter(event, idx);
    stages.push(...built.stages);
    mixInputs.push(built.label);
  });

  if (params.skipAudioLoudnorm) {
    stages.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[aout]`
    );
  } else {
    stages.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[mixed]`
    );
    stages.push(`[mixed]${EXPORT_LOUDNORM_FILTER}[aout]`);
  }

  return {
    filterComplex: stages.join(';'),
    audioMapLabel: '[aout]',
  };
}

const ALLOWED_FFMPEG_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
]);

function getConfiguredProductionPreset(): string {
  const raw = String(process.env.FFMPEG_PRESET || '').trim().toLowerCase();
  return ALLOWED_FFMPEG_PRESETS.has(raw) ? raw : 'veryfast';
}

function getConfiguredProductionCrf(): string {
  const raw = Number(process.env.FFMPEG_CRF);
  if (!Number.isFinite(raw)) return '20';
  return String(Math.max(16, Math.min(30, Math.round(raw))));
}

function getConfiguredFfmpegThreads(): string {
  const raw = process.env.FFMPEG_THREADS;
  if (raw === undefined || raw.trim() === '') return '0';
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return '0';
  return String(Math.min(16, Math.floor(parsed)));
}

export type DraftWatermarkMode = 'drawtext' | 'drawbox-fallback';

export interface DraftWatermarkCapabilities {
  drawtextSupported: boolean;
  fontPath: string | null;
}

export interface DraftWatermarkFilterSpec {
  mode: DraftWatermarkMode;
  filter: string;
  fontPath: string | null;
}

export const DRAFT_WATERMARK_TEXT = 'BROUILLON NON CERTIFIÉ';

const DRAFT_WATERMARK_FONT_CANDIDATES = [
  'C:\\Windows\\Fonts\\arialbd.ttf',
  'C:\\Windows\\Fonts\\arial.ttf',
  'C:\\Windows\\Fonts\\segoeuib.ttf',
  'C:\\Windows\\Fonts\\segoeui.ttf',
  'C:\\Windows\\Fonts\\calibrib.ttf',
  'C:\\Windows\\Fonts\\calibri.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
];

const cachedDraftWatermarkCapabilities = new Map<string, DraftWatermarkCapabilities>();
let loggedDraftWatermarkFallback = false;

export function resetDraftWatermarkCapabilitiesCacheForTesting(): void {
  cachedDraftWatermarkCapabilities.clear();
  loggedDraftWatermarkFallback = false;
}

/**
 * Escapes file paths and text values for safe embedding inside FFmpeg filtergraph options
 * (including Windows drive-letter colons such as `C:\Windows\Fonts\arial.ttf`).
 */
export function escapeFfmpegFilterValue(raw: string): string {
  return String(raw ?? '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/%/g, '\\%');
}

function findAvailableDraftWatermarkFont(
  candidates: readonly string[] = DRAFT_WATERMARK_FONT_CANDIDATES,
  existsFn: (p: string) => boolean = fs.existsSync
): string | null {
  for (const candidate of candidates) {
    try {
      if (existsFn(candidate)) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate path
    }
  }
  return null;
}

export async function probeDraftWatermarkCapabilities(
  ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg',
  runner: CommandRunner = defaultRunCommand
): Promise<DraftWatermarkCapabilities> {
  if (runner === defaultRunCommand) {
    const cached = cachedDraftWatermarkCapabilities.get(ffmpegPath);
    if (cached) return cached;
  }

  let drawtextSupported = false;
  try {
    const result = await runner(ffmpegPath, ['-hide_banner', '-filters'], {
      timeoutMs: 5_000,
      sigkillDelayMs: 500,
    });
    if (result.code === 0) {
      drawtextSupported = /(?:^|\s)drawtext(?:\s|$)/m.test(result.stdout || '');
    }
  } catch {
    drawtextSupported = false;
  }

  const fontPath = findAvailableDraftWatermarkFont();
  const resolved: DraftWatermarkCapabilities = {
    drawtextSupported,
    fontPath,
  };
  if (runner === defaultRunCommand) {
    cachedDraftWatermarkCapabilities.set(ffmpegPath, resolved);
  }
  return resolved;
}

export function buildDraftWatermarkFilter(
  width = 540,
  height = 960,
  capabilities?: DraftWatermarkCapabilities
): DraftWatermarkFilterSpec {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 540;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 960;
  const resolvedCaps: DraftWatermarkCapabilities = capabilities ?? {
    drawtextSupported: false,
    fontPath: findAvailableDraftWatermarkFont(),
  };

  if (resolvedCaps.drawtextSupported && resolvedCaps.fontPath) {
    const fontSize = Math.max(18, Math.min(40, Math.round(Math.min(safeW, safeH) * 0.052)));
    const boxBorder = Math.max(6, Math.round(fontSize * 0.35));
    const yPos = Math.max(14, Math.round(safeH * 0.04));
    const escapedFont = escapeFfmpegFilterValue(resolvedCaps.fontPath);
    const escapedText = escapeFfmpegFilterValue(DRAFT_WATERMARK_TEXT);
    return {
      mode: 'drawtext',
      fontPath: resolvedCaps.fontPath,
      filter: `drawtext=fontfile='${escapedFont}':text='${escapedText}':fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=${boxBorder}:x=(w-text_w)/2:y=${yPos}`,
    };
  }

  if (!capabilities && !loggedDraftWatermarkFallback) {
    loggedDraftWatermarkFallback = true;
    console.warn(
      '[FFmpeg Draft Watermark] Filtre drawtext ou police système indisponible — repli sur bandeau drawbox.'
    );
  }

  const bandH = Math.max(28, Math.round(safeH * 0.055));
  const stripeH = Math.max(4, Math.round(bandH * 0.14));
  return {
    mode: 'drawbox-fallback',
    fontPath: null,
    filter: `drawbox=x=0:y=0:w=iw:h=${bandH}:color=red@0.55:t=fill,drawbox=x=0:y=${bandH - stripeH}:w=iw:h=${stripeH}:color=yellow@0.85:t=fill`,
  };
}

export const SERVER_BROADCAST_FINISH_FILTERS: Record<string, string> = {
  documentary_sober:
    'eq=contrast=1.04:brightness=-0.01:saturation=0.94,vignette=PI/5,noise=alls=4:allf=t+u,unsharp=3:3:0.35:3:3:0.0',
  archival_cinema:
    'eq=contrast=1.08:brightness=-0.02:saturation=0.82,vignette=PI/4,noise=alls=7:allf=t+u,unsharp=3:3:0.25:3:3:0.0',
  breaking_direct:
    'eq=contrast=1.06:brightness=0.00:saturation=1.03,vignette=PI/6,unsharp=5:5:0.45:5:5:0.0',
  explainer_clean:
    'eq=contrast=1.02:brightness=0.00:saturation=1.00,unsharp=3:3:0.2:3:3:0.0',
};

export function buildMuxFfmpegArgs(params: {
  framePattern: string;
  audioPath: string;
  outputPath: string;
  fps: number;
  expectedDuration: number;
  width?: number;
  height?: number;
  skipAudioLoudnorm?: boolean;
  backgroundMusicPath?: string | null;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: AudioCueEvent[];
  synthBedEnabled?: boolean;
  roomToneEnabled?: boolean;
  draftMode?: boolean;
  draftWatermarkFilter?: string | null;
  broadcastFinishPresetId?: string | null;
}): string[] {
  const normalizedFramePattern = normalizeFfmpegPath(params.framePattern);
  const normalizedAudioPath = normalizeFfmpegPath(params.audioPath);
  const normalizedOutputPath = normalizeFfmpegPath(params.outputPath);
  const hasMusic = Boolean(
    params.backgroundMusicPath &&
      typeof params.musicVolume === 'number' &&
      params.musicVolume > 0
  );
  const audioGraph = buildBroadcastAudioFilterGraph({
    hasMusic,
    musicVolume: params.musicVolume,
    expectedDuration: params.expectedDuration,
    skipAudioLoudnorm: params.skipAudioLoudnorm,
    transitionCueTimestampsSec: params.transitionCueTimestampsSec,
    audioCueEvents: params.audioCueEvents,
    synthBedEnabled: params.synthBedEnabled,
    roomToneEnabled: params.roomToneEnabled,
  });

  const musicOffset =
    typeof params.musicStartOffsetSec === 'number' &&
    Number.isFinite(params.musicStartOffsetSec) &&
    params.musicStartOffsetSec > 0
      ? params.musicStartOffsetSec
      : 0;

  const args: string[] = [
    '-y',
    '-f',
    'image2',
    '-start_number',
    '0',
    '-framerate',
    String(params.fps),
    '-i',
    normalizedFramePattern,
    '-i',
    normalizedAudioPath,
  ];

  if (hasMusic && params.backgroundMusicPath) {
    args.push('-stream_loop', '-1');
    if (musicOffset > 0) {
      args.push('-ss', musicOffset.toFixed(3));
    }
    args.push('-i', normalizeFfmpegPath(params.backgroundMusicPath));
  }

  if (audioGraph.filterComplex) {
    args.push('-filter_complex', audioGraph.filterComplex);
  }

  args.push('-map', '0:v:0', '-map', audioGraph.audioMapLabel);

  // Skip unnecessary software scale filter when both dimensions are explicitly known and even
  const hasKnownDimensions =
    typeof params.width === 'number' &&
    Number.isFinite(params.width) &&
    params.width > 0 &&
    typeof params.height === 'number' &&
    Number.isFinite(params.height) &&
    params.height > 0;
  const needsEvenScale =
    !hasKnownDimensions || params.width! % 2 !== 0 || params.height! % 2 !== 0;

  const videoFilters: string[] = [];
  if (needsEvenScale) {
    videoFilters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  const finishFilter =
    params.broadcastFinishPresetId &&
    Object.prototype.hasOwnProperty.call(
      SERVER_BROADCAST_FINISH_FILTERS,
      params.broadcastFinishPresetId
    )
      ? SERVER_BROADCAST_FINISH_FILTERS[params.broadcastFinishPresetId]
      : null;
  if (finishFilter && !params.draftMode) {
    videoFilters.push(finishFilter);
  }
  if (params.draftWatermarkFilter && params.draftWatermarkFilter.trim()) {
    videoFilters.push(params.draftWatermarkFilter.trim());
  }
  if (videoFilters.length > 0) {
    args.push('-vf', videoFilters.join(','));
  }

  args.push(
    '-c:v',
    'libx264',
    '-threads',
    getConfiguredFfmpegThreads(),
    '-crf',
    params.draftMode ? '26' : getConfiguredProductionCrf(),
    '-preset',
    params.draftMode ? 'superfast' : getConfiguredProductionPreset(),
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2'
  );

  if (audioGraph.audioFilter) {
    args.push('-af', audioGraph.audioFilter);
  }

  args.push('-shortest', '-movflags', '+faststart', normalizedOutputPath);
  return args;
}

export function validateFrameSequenceHeader(
  raw: Partial<FrameSequenceHeader>
): FrameSequenceHeader {
  const fps = Number(raw.fps);
  const width = Number(raw.width);
  const height = Number(raw.height);
  const frameCount = Number(raw.frameCount);
  const expectedDuration = Number(raw.expectedDuration);
  const audioByteLength = Number(raw.audioByteLength);
  const frameFormat = raw.frameFormat || 'jpeg';

  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new TranscodeValidationError('FPS de séquence invalide.');
  }
  if (!Number.isInteger(width) || width < 16 || width > 3840) {
    throw new TranscodeValidationError('Largeur vidéo invalide.');
  }
  if (!Number.isInteger(height) || height < 16 || height > 3840) {
    throw new TranscodeValidationError('Hauteur vidéo invalide.');
  }
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > MAX_FRAME_COUNT) {
    throw new TranscodeValidationError(
      `Nombre d’images de séquence invalide (1 à ${MAX_FRAME_COUNT} maximum).`
    );
  }
  if (!Number.isFinite(expectedDuration) || expectedDuration <= 0 || expectedDuration > 600) {
    throw new TranscodeValidationError('Durée attendue invalide.');
  }
  if (!ALLOWED_FRAME_FORMATS.has(frameFormat)) {
    throw new TranscodeValidationError('Format d’image non supporté.');
  }
  if (
    !Number.isInteger(audioByteLength) ||
    audioByteLength <= 44 ||
    audioByteLength > MAX_AUDIO_BYTES
  ) {
    throw new TranscodeValidationError('Flux audio WAV invalide.');
  }

  let musicVolume: number | undefined;
  if (raw.musicVolume !== undefined) {
    const parsedVol = Number(raw.musicVolume);
    if (!Number.isFinite(parsedVol) || parsedVol < 0 || parsedVol > 1) {
      throw new TranscodeValidationError('Volume musical invalide (0 à 1 requis).');
    }
    musicVolume = parsedVol;
  }

  let musicStartOffsetSec: number | undefined;
  if (raw.musicStartOffsetSec !== undefined) {
    const parsedOffset = Number(raw.musicStartOffsetSec);
    if (!Number.isFinite(parsedOffset) || parsedOffset < 0 || parsedOffset > 3600) {
      throw new TranscodeValidationError('Décalage musical invalide.');
    }
    musicStartOffsetSec = parsedOffset;
  }

  let backgroundMusicAsset: string | undefined;
  if (typeof raw.backgroundMusicAsset === 'string' && raw.backgroundMusicAsset.trim()) {
    backgroundMusicAsset = raw.backgroundMusicAsset.trim();
  }

  let transitionCueTimestampsSec: number[] | undefined;
  if (raw.transitionCueTimestampsSec !== undefined) {
    if (
      !Array.isArray(raw.transitionCueTimestampsSec) ||
      raw.transitionCueTimestampsSec.length > MAX_TRANSITION_CUES
    ) {
      throw new TranscodeValidationError('Liste de repères audio de transition invalide.');
    }
    const sanitizedCues: number[] = [];
    for (const item of raw.transitionCueTimestampsSec) {
      const ts = Number(item);
      if (!Number.isFinite(ts) || ts < 0 || ts > 600) {
        throw new TranscodeValidationError('Horodatage de transition audio invalide.');
      }
      sanitizedCues.push(ts);
    }
    transitionCueTimestampsSec = sanitizedCues;
  }

  // P6 — Événements SFX typés : [{ type, atSec }] ; les bornes sont
  // appliquées par sanitizeAudioCueEvents au moment du mixage.
  let audioCueEvents: AudioCueEvent[] | undefined;
  if (raw.audioCueEvents !== undefined) {
    if (!Array.isArray(raw.audioCueEvents)) {
      throw new TranscodeValidationError('Liste des événements audio invalide.');
    }
    const sanitizedEvents: AudioCueEvent[] = [];
    for (const item of raw.audioCueEvents) {
      if (typeof item !== 'object' || item === null) {
        throw new TranscodeValidationError('Événement audio invalide.');
      }
      const { type, atSec } = item as { type?: unknown; atSec?: unknown };
      if (typeof type !== 'string' || !Number.isFinite(Number(atSec))) {
        throw new TranscodeValidationError('Événement audio invalide.');
      }
      sanitizedEvents.push({ type: type as AudioCueEvent['type'], atSec: Number(atSec) });
    }
    audioCueEvents = sanitizedEvents;
  }

  let synthBedEnabled: boolean | undefined;
  if (raw.synthBedEnabled !== undefined) {
    if (typeof raw.synthBedEnabled !== 'boolean') {
      throw new TranscodeValidationError('Option de nappe de synthèse invalide.');
    }
    synthBedEnabled = raw.synthBedEnabled;
  }

  return {
    fps,
    width,
    height,
    frameCount,
    expectedDuration,
    frameFormat,
    audioByteLength,
    ...(backgroundMusicAsset ? { backgroundMusicAsset } : {}),
    ...(musicVolume !== undefined ? { musicVolume } : {}),
    ...(musicStartOffsetSec !== undefined ? { musicStartOffsetSec } : {}),
    ...(transitionCueTimestampsSec ? { transitionCueTimestampsSec } : {}),
    ...(audioCueEvents ? { audioCueEvents } : {}),
    ...(synthBedEnabled !== undefined ? { synthBedEnabled } : {}),
    ...(typeof raw.generationId === 'string' ? { generationId: raw.generationId } : {}),
    ...(typeof raw.approvalFingerprint === 'string'
      ? { approvalFingerprint: raw.approvalFingerprint }
      : {}),
    ...(typeof raw.mediaRightsFingerprint === 'string'
      ? { mediaRightsFingerprint: raw.mediaRightsFingerprint }
      : {}),
    ...(typeof raw.aiReviewFingerprint === 'string'
      ? { aiReviewFingerprint: raw.aiReviewFingerprint }
      : {}),
    ...(typeof raw.nonce === 'string' ? { nonce: raw.nonce } : {}),
    ...(raw.isDraft === true ? { isDraft: true } : {}),
  };
}

function getFrameExtension(frameFormat: 'jpeg' | 'png' | 'webp'): string {
  if (frameFormat === 'png') return 'png';
  if (frameFormat === 'webp') return 'webp';
  return 'jpg';
}

function decodeBase64Payload(raw: string): Buffer {
  const clean = raw.includes(',') ? raw.split(',')[1] : raw;
  return Buffer.from(clean, 'base64');
}

class ByteChunkQueue {
  private chunks: Buffer[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private totalBytes = 0;

  get length(): number {
    return this.totalBytes;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.totalBytes += chunk.length;
  }

  clear(): void {
    this.chunks = [];
    this.headIndex = 0;
    this.headOffset = 0;
    this.totalBytes = 0;
  }

  private compactIfNeeded(): void {
    if (this.headIndex > 64 && this.headIndex * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.headIndex);
      this.headIndex = 0;
    }
  }

  readExact(byteCount: number): Buffer | null {
    if (this.totalBytes < byteCount) return null;
    if (byteCount === 0) return Buffer.alloc(0);

    const head = this.chunks[this.headIndex];
    const availInHead = head.length - this.headOffset;
    if (availInHead >= byteCount) {
      const slice = head.subarray(this.headOffset, this.headOffset + byteCount);
      this.headOffset += byteCount;
      this.totalBytes -= byteCount;
      if (this.headOffset === head.length) {
        this.headIndex += 1;
        this.headOffset = 0;
        this.compactIfNeeded();
      }
      return slice;
    }

    const out = Buffer.allocUnsafe(byteCount);
    let written = 0;
    while (written < byteCount) {
      const cur = this.chunks[this.headIndex];
      const avail = cur.length - this.headOffset;
      const take = Math.min(avail, byteCount - written);
      cur.copy(out, written, this.headOffset, this.headOffset + take);
      written += take;
      this.headOffset += take;
      this.totalBytes -= take;
      if (this.headOffset === cur.length) {
        this.headIndex += 1;
        this.headOffset = 0;
      }
    }
    this.compactIfNeeded();
    return out;
  }

  takeUpTo(maxBytes: number): Buffer {
    if (this.totalBytes === 0 || maxBytes <= 0) return Buffer.alloc(0);
    const head = this.chunks[this.headIndex];
    const availInHead = head.length - this.headOffset;
    const take = Math.min(maxBytes, availInHead);
    const slice = head.subarray(this.headOffset, this.headOffset + take);
    this.headOffset += take;
    this.totalBytes -= take;
    if (this.headOffset === head.length) {
      this.headIndex += 1;
      this.headOffset = 0;
      this.compactIfNeeded();
    }
    return slice;
  }
}

export async function parseFrameSequenceStreamToWorkDir(
  req: AsyncIterable<Buffer | string>,
  workDir: string,
  options: { maxBodyBytes?: number; abortSignal?: AbortSignal } = {}
): Promise<{
  header: FrameSequenceHeader;
  framePattern: string;
  audioPath: string;
}> {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_TRANSCODE_BODY_BYTES;
  let totalBytesReceived = 0;
  let stage: 'magic' | 'header' | 'audio' | 'frame_len' | 'frame_data' | 'done' = 'magic';
  const queue = new ByteChunkQueue();
  let headerLen = 0;
  let header: FrameSequenceHeader | null = null;
  let audioRemaining = 0;
  let audioStream: fs.WriteStream | null = null;
  let frameIndex = 0;
  let frameRemaining = 0;
  let frameStream: fs.WriteStream | null = null;
  let audioPath = '';
  let ext = 'jpg';

  // Persistent stream-error state for the ANFS frame-sequence streams.
  // audioStream / frameStream are used strictly sequentially (audio is
  // closed before the first frame stream is created), so a single slot is
  // enough and is reset on creation and on close. One persistent listener
  // per stream (attached at creation) means an error that fires between
  // writes — e.g. disk full, file deleted — is recorded instead of being
  // emitted with no listener and crashing the process.
  let streamError: Error | null = null;
  const attachStreamErrorListener = (ws: fs.WriteStream): void => {
    streamError = null;
    ws.on('error', (err: Error) => {
      if (!streamError) streamError = err;
    });
  };

  const closeWriteStream = (ws: fs.WriteStream | null) =>
    new Promise<void>((resolve, reject) => {
      if (!ws) {
        resolve();
        return;
      }
      if (streamError) {
        const err = streamError;
        streamError = null;
        // Free the descriptor; the recorded error is the rejection reason.
        ws.destroy();
        reject(err);
        return;
      }
      const onError = (err: Error) => {
        ws.removeListener('error', onError);
        streamError = null;
        reject(err);
      };
      ws.on('error', onError);
      ws.end(() => {
        ws.removeListener('error', onError);
        streamError = null;
        resolve();
      });
    });

  const writeBufferToStream = (ws: fs.WriteStream, buf: Buffer) =>
    new Promise<void>((resolve, reject) => {
      if (buf.length === 0) {
        resolve();
        return;
      }
      // Fail fast if the persistent listener already recorded an error.
      if (streamError) {
        const err = streamError;
        streamError = null;
        reject(err);
        return;
      }
      const onError = (err: Error) => {
        ws.removeListener('error', onError);
        ws.removeListener('drain', onDrain);
        reject(err);
      };
      const onDrain = () => {
        ws.removeListener('error', onError);
        ws.removeListener('drain', onDrain);
        resolve();
      };
      // Attach the per-write 'error' listener BEFORE ws.write(buf): the
      // previous code only attached it in the back-pressure branch, so
      // the fast path (write() === true) resolved with no listener at
      // all. The listener is removed on settle, so it cannot accumulate
      // and MaxListenersExceededWarning cannot be triggered by it.
      ws.once('error', onError);
      if (ws.write(buf)) {
        ws.removeListener('error', onError);
        resolve();
      } else {
        ws.once('drain', onDrain);
      }
    });

  try {
    for await (const rawChunk of req) {
      if (options.abortSignal?.aborted) {
        throw new Error('Téléversement vidéo annulé suite à la déconnexion du client.');
      }
      const chunk = typeof rawChunk === 'string' ? Buffer.from(rawChunk) : rawChunk;
      if (chunk.length === 0) continue;
      totalBytesReceived += chunk.length;
      if (totalBytesReceived > maxBodyBytes) {
        throw new PayloadTooLargeError('Flux vidéo trop volumineux.');
      }

      queue.push(chunk);

      let keepLooping = true;
      while (keepLooping) {
        keepLooping = false;

        if (stage === 'magic') {
          const magicBuf = queue.readExact(8);
          if (!magicBuf) break;
          const magic = magicBuf.subarray(0, 4).toString('ascii');
          if (magic !== ANFS_MAGIC) {
            throw new Error('En-tête binaire de séquence d’images invalide.');
          }
          headerLen = magicBuf.readUInt32LE(4);
          if (headerLen < 10 || headerLen > MAX_HEADER_BYTES) {
            throw new Error('Taille d’en-tête JSON invalide.');
          }
          stage = 'header';
          keepLooping = true;
        } else if (stage === 'header') {
          const headerBuf = queue.readExact(headerLen);
          if (!headerBuf) break;
          const headerJson = headerBuf.toString('utf8');
          header = validateFrameSequenceHeader(JSON.parse(headerJson));
          ext = getFrameExtension(header.frameFormat);
          audioPath = assertConfinedPath(workDir, path.join(workDir, 'audio.wav'));
          audioStream = fs.createWriteStream(audioPath);
          attachStreamErrorListener(audioStream);
          audioRemaining = header.audioByteLength;
          stage = 'audio';
          keepLooping = true;
        } else if (stage === 'audio') {
          if (!audioStream || queue.length === 0) break;
          const piece = queue.takeUpTo(audioRemaining);
          await writeBufferToStream(audioStream, piece);
          audioRemaining -= piece.length;
          if (audioRemaining === 0) {
            await closeWriteStream(audioStream);
            audioStream = null;
            stage = header && header.frameCount > 0 ? 'frame_len' : 'done';
            keepLooping = true;
          } else if (queue.length > 0) {
            keepLooping = true;
          }
        } else if (stage === 'frame_len') {
          if (!header) break;
          const lenBuf = queue.readExact(4);
          if (!lenBuf) break;
          const nextFrameLen = lenBuf.readUInt32LE(0);
          if (nextFrameLen <= 0 || nextFrameLen > MAX_SINGLE_FRAME_BYTES) {
            throw new Error(`Taille d’image invalide à l’index ${frameIndex}.`);
          }
          frameRemaining = nextFrameLen;
          const frameFile = assertConfinedPath(
            workDir,
            path.join(workDir, `frame-${String(frameIndex).padStart(6, '0')}.${ext}`)
          );
          frameStream = fs.createWriteStream(frameFile);
          attachStreamErrorListener(frameStream);
          stage = 'frame_data';
          keepLooping = true;
        } else if (stage === 'frame_data') {
          if (!header || !frameStream || queue.length === 0) break;
          const piece = queue.takeUpTo(frameRemaining);
          await writeBufferToStream(frameStream, piece);
          frameRemaining -= piece.length;
          if (frameRemaining === 0) {
            await closeWriteStream(frameStream);
            frameStream = null;
            frameIndex += 1;
            stage = frameIndex >= header.frameCount ? 'done' : 'frame_len';
            keepLooping = true;
          } else if (queue.length > 0) {
            keepLooping = true;
          }
        } else if (stage === 'done') {
          queue.clear();
        }
      }
    }

    if (stage !== 'done' || !header || frameIndex !== header.frameCount) {
      throw new Error(
        `Flux de séquence d’images incomplet (${frameIndex}/${header?.frameCount ?? 0} images reçues).`
      );
    }

    return {
      header,
      framePattern: assertConfinedPath(workDir, path.join(workDir, `frame-%06d.${ext}`)),
      audioPath,
    };
  } catch (err) {
    queue.clear();
    await closeWriteStream(audioStream).catch(() => undefined);
    await closeWriteStream(frameStream).catch(() => undefined);
    throw err;
  }
}

export async function writeJsonFrameSequenceToWorkDir(
  payload: JsonFrameSequencePayload,
  workDir: string
): Promise<{
  header: FrameSequenceHeader;
  framePattern: string;
  audioPath: string;
}> {
  if (!Array.isArray(payload?.framesBase64)) {
    throw new TranscodeValidationError('Le tableau framesBase64 est requis.');
  }
  const frames = payload.framesBase64;
  // Validate frame count before decoding any base64 audio/image buffers into memory
  if (frames.length < 1 || frames.length > MAX_FRAME_COUNT) {
    throw new TranscodeValidationError(
      `Nombre d’images de séquence invalide (${frames.length}, maximum autorisé : ${MAX_FRAME_COUNT}).`
    );
  }

  const audioBuffer = decodeBase64Payload(payload.audioWavBase64 || '');
  const header = validateFrameSequenceHeader({
    fps: payload.fps,
    width: payload.width,
    height: payload.height,
    frameCount: frames.length,
    expectedDuration: payload.expectedDuration,
    frameFormat: payload.frameFormat || 'jpeg',
    audioByteLength: audioBuffer.length,
    backgroundMusicAsset: payload.backgroundMusicAsset,
    musicVolume: payload.musicVolume,
    musicStartOffsetSec: payload.musicStartOffsetSec,
    transitionCueTimestampsSec: payload.transitionCueTimestampsSec,
    audioCueEvents: payload.audioCueEvents,
    synthBedEnabled: payload.synthBedEnabled,
    generationId: payload.generationId,
    approvalFingerprint: payload.approvalFingerprint,
    mediaRightsFingerprint: payload.mediaRightsFingerprint,
    aiReviewFingerprint: payload.aiReviewFingerprint,
    nonce: payload.nonce,
    isDraft: payload.isDraft === true,
  });

  const audioPath = assertConfinedPath(workDir, path.join(workDir, 'audio.wav'));
  await fs.promises.writeFile(audioPath, audioBuffer);

  const ext = getFrameExtension(header.frameFormat);
  for (let i = 0; i < frames.length; i++) {
    const frameBuf = decodeBase64Payload(frames[i] || '');
    if (frameBuf.length === 0 || frameBuf.length > MAX_SINGLE_FRAME_BYTES) {
      throw new TranscodeValidationError(`Image JSON invalide à l’index ${i}.`);
    }
    const framePath = assertConfinedPath(
      workDir,
      path.join(workDir, `frame-${String(i).padStart(6, '0')}.${ext}`)
    );
    await fs.promises.writeFile(framePath, frameBuf);
  }

  return {
    header,
    framePattern: assertConfinedPath(workDir, path.join(workDir, `frame-%06d.${ext}`)),
    audioPath,
  };
}

export async function muxFrameSequenceToMp4(params: {
  framePattern: string;
  audioPath: string;
  outputPath: string;
  fps: number;
  expectedDuration: number;
  width?: number;
  height?: number;
  skipAudioLoudnorm?: boolean;
  backgroundMusicPath?: string | null;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: AudioCueEvent[];
  synthBedEnabled?: boolean;
  roomToneEnabled?: boolean;
  draftMode?: boolean;
  broadcastFinishPresetId?: string | null;
  timeoutMs?: number;
  sigkillDelayMs?: number;
  abortSignal?: AbortSignal;
}): Promise<{
  outputPath: string;
  probe: Awaited<ReturnType<typeof probeMedia>>;
  draftWatermarkMode?: DraftWatermarkMode;
}> {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffmpegTimeoutMs =
    params.timeoutMs ?? getPositiveEnvInt('FFMPEG_TIMEOUT_MS', DEFAULT_FFMPEG_TIMEOUT_MS);
  const sigkillDelayMs =
    params.sigkillDelayMs ?? getPositiveEnvInt('FFMPEG_SIGKILL_DELAY_MS', DEFAULT_SIGKILL_DELAY_MS);
  const hasMusic = Boolean(
    params.backgroundMusicPath &&
      typeof params.musicVolume === 'number' &&
      params.musicVolume > 0
  );
  const hasCues = Boolean(
    (params.transitionCueTimestampsSec &&
      params.transitionCueTimestampsSec.some((t) => Number.isFinite(t) && t > 0.05)) ||
      (params.audioCueEvents && params.audioCueEvents.length > 0)
  );
  // Skip loudnorm on pure all-zero digital silence (no music/cues): normalizing 0 is a no-op
  // and newer Windows FFmpeg builds (7.x/8.x) fail with EINVAL (-22) / Qavg: nan on -inf LUFS.
  const effectiveSkipAudioLoudnorm =
    Boolean(params.skipAudioLoudnorm) ||
    (!hasMusic && !hasCues && isDigitalSilenceWav(params.audioPath));

  let draftWatermark: DraftWatermarkFilterSpec | null = null;
  if (params.draftMode === true) {
    const capabilities = await probeDraftWatermarkCapabilities(ffmpegPath);
    draftWatermark = buildDraftWatermarkFilter(
      params.width ?? 540,
      params.height ?? 960,
      capabilities
    );
    if (draftWatermark.mode === 'drawbox-fallback' && !loggedDraftWatermarkFallback) {
      loggedDraftWatermarkFallback = true;
      console.warn(
        '[FFmpeg Draft Watermark] Filtre drawtext ou police système indisponible — repli sur bandeau drawbox.'
      );
    }
  }

  const ffmpegArgs = buildMuxFfmpegArgs({
    framePattern: params.framePattern,
    audioPath: params.audioPath,
    outputPath: params.outputPath,
    fps: params.fps,
    expectedDuration: params.expectedDuration,
    width: params.width,
    height: params.height,
    skipAudioLoudnorm: effectiveSkipAudioLoudnorm,
    backgroundMusicPath: params.backgroundMusicPath,
    musicVolume: params.musicVolume,
    musicStartOffsetSec: params.musicStartOffsetSec,
    transitionCueTimestampsSec: params.transitionCueTimestampsSec,
    audioCueEvents: params.audioCueEvents,
    synthBedEnabled: params.synthBedEnabled,
    roomToneEnabled: params.roomToneEnabled,
    draftMode: params.draftMode,
    draftWatermarkFilter: draftWatermark?.filter ?? null,
    broadcastFinishPresetId: params.broadcastFinishPresetId ?? null,
  });

  console.log(`[FFmpeg Frame Mux] Running: ${ffmpegPath} (${params.fps} FPS)`);
  const ffmpegResult = await activeCommandRunner(ffmpegPath, ffmpegArgs, {
    timeoutMs: ffmpegTimeoutMs,
    sigkillDelayMs,
    abortSignal: params.abortSignal,
  });

  if (
    ffmpegResult.timedOut ||
    ffmpegResult.signal === 'SIGTERM' ||
    ffmpegResult.signal === 'SIGKILL'
  ) {
    throw new TranscodeTimeoutError('Délai dépassé lors de l’encodage FFmpeg.');
  }
  if (ffmpegResult.code !== 0 || !fs.existsSync(params.outputPath)) {
    throw new Error(
      `Erreur FFmpeg (code ${ffmpegResult.code}): ${formatFfmpegFailureStderr(ffmpegResult.stderr)}`
    );
  }

  const probe = await probeMedia(params.outputPath, {
    abortSignal: params.abortSignal,
  });
  const hasH264 = probe.streams.some(
    (stream) => stream.codec_type === 'video' && stream.codec_name === 'h264'
  );
  const hasAac = probe.streams.some(
    (stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'
  );
  if (!probe.formatName.split(',').includes('mp4') || !hasH264 || !hasAac) {
    throw new Error('La sortie vérifiée n’est pas un MP4 H.264/AAC.');
  }
  if (Math.abs(probe.duration - params.expectedDuration) > 0.5) {
    throw new Error(
      `Durée MP4 invalide : ${probe.duration.toFixed(2)} s au lieu de ${params.expectedDuration.toFixed(2)} s.`
    );
  }

  return {
    outputPath: params.outputPath,
    probe,
    ...(draftWatermark ? { draftWatermarkMode: draftWatermark.mode } : {}),
  };
}

/**
 * Concatenates per-story H.264/AAC MP4 segments using FFmpeg concat demuxer
 * (forward-slash normalized Windows-safe paths) and applies unified broadcast
 * EBU R128 loudness normalization (`loudnorm=I=-14:TP=-1.5:LRA=11`).
 */
export async function concatMp4SegmentsWithLoudnorm(params: {
  segmentPaths: string[];
  concatFilePath: string;
  outputPath: string;
  expectedDuration?: number;
  timeoutMs?: number;
  sigkillDelayMs?: number;
  abortSignal?: AbortSignal;
}): Promise<{
  outputPath: string;
  concatFileContent: string;
  probe: Awaited<ReturnType<typeof probeMedia>>;
}> {
  if (!Array.isArray(params.segmentPaths) || params.segmentPaths.length === 0) {
    throw new TranscodeValidationError('Aucun segment vidéo à assembler.');
  }

  const concatFileContent =
    params.segmentPaths.map((segPath) => formatFfmpegConcatLine(segPath)).join('\n') + '\n';
  await fs.promises.writeFile(params.concatFilePath, concatFileContent, 'utf8');

  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffmpegTimeoutMs =
    params.timeoutMs ?? getPositiveEnvInt('FFMPEG_TIMEOUT_MS', DEFAULT_FFMPEG_TIMEOUT_MS);
  const sigkillDelayMs =
    params.sigkillDelayMs ?? getPositiveEnvInt('FFMPEG_SIGKILL_DELAY_MS', DEFAULT_SIGKILL_DELAY_MS);

  const ffmpegArgs = [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    normalizeFfmpegPath(params.concatFilePath),
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-af',
    EXPORT_LOUDNORM_FILTER,
    '-movflags',
    '+faststart',
    normalizeFfmpegPath(params.outputPath),
  ];

  // Narrow loudnorm-NaN detection: only NaN/+-Inf evidence triggers the
  // finite-safe retry. A generic "Error encoding a frame: Invalid
  // argument" (EINVAL) can come from unrelated encoder failures and must
  // not be misclassified as a loudnorm NaN failure.
  const isLoudnormNanFailure = (stderr: string): boolean =>
    /(?:near\)\s*NaN|NaN\/[+-]?Inf|Qavg:\s*nan|loudnorm[^\n]*NaN)/i.test(stderr);

  console.log(
    `[FFmpeg Batch Concat] Assembling ${params.segmentPaths.length} segments with ${EXPORT_LOUDNORM_FILTER}`
  );
  let ffmpegResult = await activeCommandRunner(ffmpegPath, ffmpegArgs, {
    timeoutMs: ffmpegTimeoutMs,
    sigkillDelayMs,
    abortSignal: params.abortSignal,
  });

  if (
    !ffmpegResult.timedOut &&
    ffmpegResult.signal !== 'SIGTERM' &&
    ffmpegResult.signal !== 'SIGKILL' &&
    ffmpegResult.code !== 0 &&
    isLoudnormNanFailure(ffmpegResult.stderr)
  ) {
    // Newer Windows FFmpeg builds (7.x/8.x) can emit NaN/+-Inf from single-pass loudnorm
    // on pure/near-silent concatenated segments, causing native AAC EINVAL (-22) / Qavg: nan.
    let isNearSilent = false;
    try {
      const volumeProbe = await activeCommandRunner(
        ffmpegPath,
        [
          '-nostats',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          normalizeFfmpegPath(params.concatFilePath),
          '-vn',
          '-af',
          'volumedetect',
          '-f',
          'null',
          '-',
        ],
        {
          timeoutMs: Math.min(ffmpegTimeoutMs, 30_000),
          sigkillDelayMs,
          abortSignal: params.abortSignal,
        }
      );
      const maxVolMatch = /max_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(volumeProbe.stderr);
      if (maxVolMatch) {
        const rawMax = maxVolMatch[1].toLowerCase();
        isNearSilent = rawMax === '-inf' || Number(rawMax) <= -70;
      }
    } catch {
      // Proceed with finite-safe limiter fallback if volumedetect probe fails
    }

    const fallbackFilter = isNearSilent
      ? 'aformat=sample_rates=48000:channel_layouts=stereo'
      : 'aformat=sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.841';
    const fallbackArgs = ffmpegArgs.map((arg, idx) =>
      idx > 0 && ffmpegArgs[idx - 1] === '-af' ? fallbackFilter : arg
    );
    console.warn(
      `[FFmpeg Batch Concat] loudnorm NaN/+-Inf detected; retrying with finite-safe filter: ${fallbackFilter}`
    );
    ffmpegResult = await activeCommandRunner(ffmpegPath, fallbackArgs, {
      timeoutMs: ffmpegTimeoutMs,
      sigkillDelayMs,
      abortSignal: params.abortSignal,
    });
  }

  if (
    ffmpegResult.timedOut ||
    ffmpegResult.signal === 'SIGTERM' ||
    ffmpegResult.signal === 'SIGKILL'
  ) {
    throw new TranscodeTimeoutError('Délai dépassé lors de l’assemblage final FFmpeg.');
  }
  if (ffmpegResult.code !== 0 || !fs.existsSync(params.outputPath)) {
    throw new Error(
      `Erreur d’assemblage FFmpeg (code ${ffmpegResult.code}): ${formatFfmpegFailureStderr(ffmpegResult.stderr)}`
    );
  }

  const probe = await probeMedia(params.outputPath, {
    abortSignal: params.abortSignal,
  });
  const hasH264 = probe.streams.some(
    (stream) => stream.codec_type === 'video' && stream.codec_name === 'h264'
  );
  const hasAac = probe.streams.some(
    (stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'
  );
  if (!probe.formatName.split(',').includes('mp4') || !hasH264 || !hasAac) {
    throw new Error('La sortie assemblée n’est pas un MP4 H.264/AAC.');
  }
  if (
    typeof params.expectedDuration === 'number' &&
    params.expectedDuration > 0 &&
    Math.abs(probe.duration - params.expectedDuration) > 1.5
  ) {
    throw new Error(
      `Durée MP4 finale invalide : ${probe.duration.toFixed(2)} s au lieu de ${params.expectedDuration.toFixed(2)} s.`
    );
  }

  return { outputPath: params.outputPath, concatFileContent, probe };
}

function extractFrameBundleMeta(
  header: FrameSequenceHeader
): Partial<ExportFrameBundleMetadata> {
  return {
    generationId: header.generationId,
    approvalFingerprint: header.approvalFingerprint,
    mediaRightsFingerprint: header.mediaRightsFingerprint,
    aiReviewFingerprint: header.aiReviewFingerprint,
    nonce: header.nonce,
  };
}

export function streamFileToResponse(
  filePath: string,
  res: ServerResponse,
  onCleanup?: () => Promise<void> | void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(filePath);
    let settled = false;
    let finishing = false;
    let pendingChunk: Buffer | null = null;
    let cleanupPromise: Promise<void> | null = null;

    const runCleanup = (): Promise<void> => {
      if (!onCleanup) return Promise.resolve();
      if (!cleanupPromise) {
        cleanupPromise = Promise.resolve()
          .then(() => onCleanup())
          .catch(() => undefined);
      }
      return cleanupPromise;
    };

    const detachListeners = () => {
      res.off?.('finish', onFinish);
      res.off?.('close', onClose);
      res.off?.('error', onResError);
      res.off?.('drain', onDrain);
      readStream.off?.('data', onData);
      readStream.off?.('end', onReadEnd);
      readStream.off?.('close', onReadClose);
      readStream.off?.('error', onReadError);
    };

    const settle = (err?: unknown) => {
      if (settled) return;
      settled = true;
      pendingChunk = null;
      detachListeners();
      if (!readStream.destroyed) {
        readStream.destroy();
      }
      void runCleanup().then(() => {
        if (err !== undefined) {
          reject(err);
        } else {
          resolve();
        }
      });
    };

    const completeAfterEof = () => {
      if (settled) return;
      const finalChunk = pendingChunk;
      pendingChunk = null;
      void runCleanup().then(() => {
        if (settled) return;
        settled = true;
        detachListeners();
        if (!res.writableEnded) {
          if (finalChunk && finalChunk.length > 0) {
            res.end(finalChunk);
          } else {
            res.end();
          }
        }
        resolve();
      });
    };

    const onDrain = () => {
      if (!settled && !finishing && readStream.isPaused?.()) {
        readStream.resume();
      }
    };

    const onData = (chunk: string | Buffer) => {
      if (settled || finishing) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;

      if (pendingChunk === null) {
        // Hold only the most recent chunk (<= 64 KiB) so the final byte is flushed
        // only after the fd is closed and idempotent cleanup completes.
        pendingChunk = buf;
        return;
      }

      const toWrite = pendingChunk;
      pendingChunk = buf;
      const ok = res.write(toWrite);
      if (ok === false) {
        readStream.pause();
      }
    };

    const onReadEnd = () => {
      if (settled || finishing) return;
      finishing = true;
      if (readStream.destroyed) {
        completeAfterEof();
      } else {
        readStream.destroy();
      }
    };

    const onReadClose = () => {
      if (finishing && !settled) {
        completeAfterEof();
      }
    };

    const onFinish = () => {
      if (!finishing) settle();
    };
    const onClose = () => {
      if (!finishing) settle();
    };
    const onResError = (err: unknown) => settle(err);
    const onReadError = (err: unknown) => settle(err);

    readStream.on('error', onReadError);
    readStream.on('data', onData);
    readStream.on('end', onReadEnd);
    readStream.on('close', onReadClose);
    res.on('drain', onDrain);
    res.on('finish', onFinish);
    res.on('close', onClose);
    res.on('error', onResError);
  });
}

interface TranscodeBatchSession {
  batchId: string;
  workDir: string;
  totalBatches: number;
  expectedTotalDuration: number;
  isDraft: boolean;
  authorization: ExportAuthorization | null;
  draftWidth?: number;
  draftHeight?: number;
  draftWatermarkMode?: DraftWatermarkMode;
  segments: Map<number, { path: string; duration: number; draftWatermarkMode?: DraftWatermarkMode }>;
  createdAt: number;
  expiresAt: number;
  finalized: boolean;
}

const activeBatchSessions = new Map<string, TranscodeBatchSession>();

async function destroyBatchSession(batchId: string): Promise<void> {
  const session = activeBatchSessions.get(batchId);
  if (!session) return;
  activeBatchSessions.delete(batchId);
  await fs.promises.rm(session.workDir, { recursive: true, force: true }).catch(() => undefined);
}

async function pruneExpiredBatchSessions(nowMs = Date.now()): Promise<void> {
  for (const [batchId, session] of activeBatchSessions.entries()) {
    if (session.expiresAt <= nowMs) {
      await destroyBatchSession(batchId);
      await batchQueue
        .updateJobStatus(batchId, 'failed', { lastError: 'Session d’export expirée.' })
        .catch(() => undefined);
    }
  }
}

// Periodic pruning so abandoned batch sessions do not accumulate in
// %TEMP% when no further transcode request arrives to trigger the
// request-driven prune in handleTranscodeRequest(). Unref'd so the
// interval never keeps the server (or a test process) alive on its own.
const BATCH_SESSION_PRUNE_INTERVAL_MS = 5 * 60 * 1000;
let batchSessionPruneRunning = false;
const batchSessionPruneInterval = setInterval(() => {
  if (batchSessionPruneRunning) return;
  batchSessionPruneRunning = true;
  void pruneExpiredBatchSessions()
    .catch(() => undefined)
    .finally(() => {
      batchSessionPruneRunning = false;
    });
}, BATCH_SESSION_PRUNE_INTERVAL_MS);
batchSessionPruneInterval.unref();

export async function resetTranscodeBatchSessionsForTesting(): Promise<void> {
  const ids = Array.from(activeBatchSessions.keys());
  for (const id of ids) {
    await destroyBatchSession(id);
  }
}

/**
 * Rattache une session de lot interrompue à partir de son journal persisté
 * (`server/lib/batchQueue.ts`). Vérifie que le journal correspond à la
 * demande de démarrage (nombre de lots, mode brouillon/certifié, durée) et
 * reconstruit la carte des segments terminés à partir des fichiers MP4
 * encore présents sur disque. Retourne les index reçus/manquant pour que
 * le client ne renvoie que les segments manquants.
 */
async function restoreBatchSessionFromJournal(
  resumeBatchId: string,
  totalBatches: number,
  expectedTotalDuration: number,
  isDraft: boolean
): Promise<
  | {
      ok: true;
      workDir: string;
      segments: Map<number, { path: string; duration: number; draftWatermarkMode?: DraftWatermarkMode }>;
      receivedIndices: number[];
      missingIndices: number[];
    }
  | { ok: false; statusCode: number; error: string }
> {
  const resumed = await batchQueue
    .resumeJob(resumeBatchId, { validateSegmentFiles: true })
    .catch(() => null);
  if (!resumed || !resumed.resumable || !resumed.job) {
    return {
      ok: false,
      statusCode: 410,
      error: `Session d’export multi-lots introuvable ou non reprenable (${resumed?.reason ?? 'introuvable'}). Relancez l’export depuis le début.`,
    };
  }
  const { job } = resumed;
  if (
    job.context.totalItems !== totalBatches ||
    job.context.isDraft !== isDraft ||
    Math.abs(job.context.expectedTotalDurationSec - expectedTotalDuration) > 0.001
  ) {
    return {
      ok: false,
      statusCode: 409,
      error: 'La session à reprendre ne correspond pas à la demande de démarrage (nombre de lots, mode ou durée).',
    };
  }
  const segments = new Map<number, { path: string; duration: number; draftWatermarkMode?: DraftWatermarkMode }>();
  const receivedIndices: number[] = [];
  for (const item of job.items) {
    if (item.status !== 'done' || !item.result?.segmentPath || item.result.durationSec === undefined) continue;
    // Le journal conserve le mode en texte libre ; seuls les deux modes
    // connus sont repris (tout autre mode est ignoré, la finalisation
    // retombe alors sur 'drawbox-fallback').
    const storedMode = item.result.draftWatermarkMode;
    const draftWatermarkMode =
      storedMode === 'drawtext' || storedMode === 'drawbox-fallback' ? storedMode : undefined;
    segments.set(item.index, {
      path: item.result.segmentPath,
      duration: item.result.durationSec,
      ...(draftWatermarkMode ? { draftWatermarkMode } : {}),
    });
    receivedIndices.push(item.index);
  }
  receivedIndices.sort((a, b) => a - b);
  const received = new Set(receivedIndices);
  const missingIndices: number[] = [];
  for (let i = 0; i < totalBatches; i++) {
    if (!received.has(i)) missingIndices.push(i);
  }
  return { ok: true, workDir: job.context.workDir, segments, receivedIndices, missingIndices };
}

function matchesBatchAuthorization(
  rawHeader: string | undefined,
  sessionAuth: ExportAuthorization,
  bundleMeta?: Partial<ExportFrameBundleMetadata>
): { ok: true } | { ok: false; statusCode: number; error: string } {
  const token = parseExportAuthorizationHeader(rawHeader);
  if (!token) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Jeton d’autorisation d’export manquant ou malformé.',
    };
  }
  const tokenMatchesSession =
    constantTimeEqualStrings(token.signature, sessionAuth.signature) &&
    constantTimeEqualStrings(token.nonce, sessionAuth.nonce) &&
    constantTimeEqualStrings(token.generationId, sessionAuth.generationId) &&
    constantTimeEqualStrings(token.approvalFingerprint, sessionAuth.approvalFingerprint) &&
    constantTimeEqualStrings(token.mediaRightsFingerprint, sessionAuth.mediaRightsFingerprint) &&
    constantTimeEqualStrings(token.aiReviewFingerprint, sessionAuth.aiReviewFingerprint);

  if (!tokenMatchesSession) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Le jeton d’autorisation ne correspond pas à la session d’export active.',
    };
  }

  if (bundleMeta) {
    const metaMatches =
      typeof bundleMeta.generationId === 'string' &&
      typeof bundleMeta.approvalFingerprint === 'string' &&
      typeof bundleMeta.mediaRightsFingerprint === 'string' &&
      typeof bundleMeta.aiReviewFingerprint === 'string' &&
      typeof bundleMeta.nonce === 'string' &&
      constantTimeEqualStrings(sessionAuth.generationId, bundleMeta.generationId) &&
      constantTimeEqualStrings(
        sessionAuth.approvalFingerprint,
        bundleMeta.approvalFingerprint.toLowerCase()
      ) &&
      constantTimeEqualStrings(
        sessionAuth.mediaRightsFingerprint,
        bundleMeta.mediaRightsFingerprint.toLowerCase()
      ) &&
      constantTimeEqualStrings(
        sessionAuth.aiReviewFingerprint,
        bundleMeta.aiReviewFingerprint.toLowerCase()
      ) &&
      constantTimeEqualStrings(sessionAuth.nonce, bundleMeta.nonce);

    if (!metaMatches) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Les empreintes du lot vidéo ne correspondent pas au jeton d’autorisation signé.',
      };
    }
  }

  return { ok: true };
}

interface BatchStartPayload extends Partial<ExportFrameBundleMetadata> {
  totalBatches?: number;
  expectedTotalDuration?: number;
  /** Reprise d'un lot interrompu : `batchId` d'un journal persisté. */
  resumeBatchId?: string;
  isDraft?: boolean;
  width?: number;
  height?: number;
}

interface BatchFinalizePayload {
  batchId?: string;
  isDraft?: boolean;
}

export async function handleTranscodeRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const url = new URL(req.url, 'http://127.0.0.1:3000');
  const isSinglePass = url.pathname === '/api/transcode';
  const isDraftTranscode = url.pathname === '/api/transcode/draft';
  const isBatchStart = url.pathname === '/api/transcode/batch/start';
  const isBatchSegment = url.pathname === '/api/transcode/batch/segment';
  const isBatchFinalize = url.pathname === '/api/transcode/batch/finalize';
  const isBatchAbort = url.pathname === '/api/transcode/batch/abort';
  const isDraftBatchStart = url.pathname === '/api/transcode/draft/batch/start';
  const isDraftBatchSegment = url.pathname === '/api/transcode/draft/batch/segment';
  const isDraftBatchFinalize = url.pathname === '/api/transcode/draft/batch/finalize';
  const isDraftBatchAbort = url.pathname === '/api/transcode/draft/batch/abort';

  const isAudioMp3 = url.pathname === MP3_EXPORT_ROUTE;

  if (
    !isAudioMp3 &&
    !isSinglePass &&
    !isDraftTranscode &&
    !isBatchStart &&
    !isBatchSegment &&
    !isBatchFinalize &&
    !isBatchAbort &&
    !isDraftBatchStart &&
    !isDraftBatchSegment &&
    !isDraftBatchFinalize &&
    !isDraftBatchAbort
  ) {
    return false;
  }

  if (req.method !== 'POST') {
    sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
    return true;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  if (isAudioMp3) {
    return handleAudioMp3Export(req, res, url, {
      runCommand: activeCommandRunner,
      ffmpegTimeoutMs: getConfiguredHourlyQuota('FFMPEG_TIMEOUT_MS', DEFAULT_FFMPEG_TIMEOUT_MS),
      sigkillDelayMs: DEFAULT_SIGKILL_DELAY_MS,
      loudnormFilter: EXPORT_LOUDNORM_FILTER,
      normalizeFfmpegPath,
      formatFfmpegFailureStderr,
    });
  }

  await pruneExpiredBatchSessions();

  const rawExportAuthHeader = req.headers[EXPORT_AUTH_HEADER];
  const exportAuthHeader = Array.isArray(rawExportAuthHeader)
    ? rawExportAuthHeader[0]
    : rawExportAuthHeader;

  if (isBatchStart || isDraftBatchStart) {
    const isDraftRoute = isDraftBatchStart;
    const hourlyQuota = getConfiguredHourlyQuota('TRANSCODE_RATE_LIMIT_PER_HOUR', 30);
    if (!enforcePerIpRateLimit(req, res, 'transcode', hourlyQuota)) {
      return true;
    }
    if (!isDraftRoute && !parseExportAuthorizationHeader(exportAuthHeader)) {
      sendJsonError(
        res,
        403,
        'Export vidéo refusé : jeton d’autorisation d’export manquant ou invalide.'
      );
      return true;
    }
    let payload: BatchStartPayload;
    try {
      payload = await readBoundedJsonBody<BatchStartPayload>(req, 65_536);
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(res, 400, 'Corps JSON de session multi-lots invalide.');
      return true;
    }

    if (isDraftRoute) {
      if (payload.isDraft !== true) {
        sendJsonError(
          res,
          400,
          'En-tête brouillon invalide : la route brouillon exige isDraft=true.'
        );
        return true;
      }
      if (
        payload.width !== undefined ||
        payload.height !== undefined
      ) {
        const w = Number(payload.width);
        const h = Number(payload.height);
        if (
          !Number.isInteger(w) ||
          !Number.isInteger(h) ||
          w < 16 ||
          h < 16 ||
          Math.max(w, h) > 960
        ) {
          sendJsonError(
            res,
            400,
            'Résolution brouillon non autorisée : maximum 960 px sur le grand côté (ex. 540×960 ou 960×540).'
          );
          return true;
        }
      }
    } else if (payload.isDraft === true) {
      sendJsonError(
        res,
        403,
        'Une session brouillon (isDraft=true) est refusée sur la route certifiée.'
      );
      return true;
    }

    const totalBatches = Number(payload.totalBatches);
    const expectedTotalDuration = Number(payload.expectedTotalDuration);
    if (
      !Number.isInteger(totalBatches) ||
      totalBatches < 1 ||
      totalBatches > MAX_BATCH_COUNT
    ) {
      sendJsonError(res, 400, `Nombre de lots invalide (1 à ${MAX_BATCH_COUNT}).`);
      return true;
    }
    if (
      !Number.isFinite(expectedTotalDuration) ||
      expectedTotalDuration <= 0 ||
      expectedTotalDuration > 600
    ) {
      sendJsonError(res, 400, 'Durée totale attendue invalide.');
      return true;
    }

    // Reprise d'un lot interrompu (crash serveur) : résolue avant la
    // consommation du jeton d'autorisation pour ne pas le brûler sur une
    // reprise impossible. Le journal rattache le `workDir` et les segments
    // déjà reçus au lieu de repartir de zéro.
    const rawResumeBatchId = typeof payload.resumeBatchId === 'string' ? payload.resumeBatchId.trim() : '';
    const resumedBatch = rawResumeBatchId
      ? await restoreBatchSessionFromJournal(
          rawResumeBatchId,
          totalBatches,
          expectedTotalDuration,
          isDraftRoute
        )
      : null;
    if (resumedBatch && !resumedBatch.ok) {
      sendJsonError(res, resumedBatch.statusCode, resumedBatch.error);
      return true;
    }

    let authorizedToken: ExportAuthorization | null = null;
    if (!isDraftRoute) {
      const authCheck = verifyAndConsumeExportAuthorization(exportAuthHeader, {
        generationId: payload.generationId,
        approvalFingerprint: payload.approvalFingerprint,
        mediaRightsFingerprint: payload.mediaRightsFingerprint,
        aiReviewFingerprint: payload.aiReviewFingerprint,
        nonce: payload.nonce,
      });
      if (!authCheck.ok) {
        sendJsonError(res, authCheck.statusCode, authCheck.error);
        return true;
      }
      authorizedToken = authCheck.authorization;
    }

    const batchId = resumedBatch?.ok ? rawResumeBatchId : crypto.randomUUID();
    const workDir = resumedBatch?.ok
      ? resumedBatch.workDir
      : await fs.promises.mkdtemp(
          path.join(os.tmpdir(), isDraftRoute ? 'ainews-transcode-draft-batch-' : 'ainews-transcode-batch-')
        );
    const nowMs = Date.now();
    activeBatchSessions.set(batchId, {
      batchId,
      workDir,
      totalBatches,
      expectedTotalDuration,
      isDraft: isDraftRoute,
      authorization: authorizedToken,
      ...(isDraftRoute && typeof payload.width === 'number' ? { draftWidth: payload.width } : {}),
      ...(isDraftRoute && typeof payload.height === 'number' ? { draftHeight: payload.height } : {}),
      segments: resumedBatch?.ok ? resumedBatch.segments : new Map(),
      createdAt: nowMs,
      expiresAt: nowMs + BATCH_SESSION_TTL_MS,
      finalized: false,
    });
    if (!resumedBatch?.ok) {
      // Persistance best-effort : un échec du journal ne doit jamais faire
      // échouer un export (la session en mémoire reste la référence).
      await batchQueue
        .createJob({
          jobId: batchId,
          totalItems: totalBatches,
          context: {
            workDir,
            totalItems: totalBatches,
            isDraft: isDraftRoute,
            expectedTotalDurationSec: expectedTotalDuration,
          },
        })
        .catch((err) => {
          console.error('[File de lots] Échec de persistance à la création du lot :', err);
        });
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      JSON.stringify({
        success: true,
        batchId,
        totalBatches,
        ...(isDraftRoute ? { isDraft: true } : {}),
        ...(resumedBatch?.ok
          ? {
              resumed: true,
              receivedIndices: resumedBatch.receivedIndices,
              missingIndices: resumedBatch.missingIndices,
            }
          : {}),
      })
    );
    return true;
  }

  if (isBatchAbort || isDraftBatchAbort) {
    const isDraftRoute = isDraftBatchAbort;
    const headerBatchId = req.headers['x-transcode-batch-id'];
    let batchId = Array.isArray(headerBatchId) ? headerBatchId[0] : headerBatchId;
    if (!batchId) {
      try {
        const body = await readBoundedJsonBody<{ batchId?: string }>(req, 16_384);
        batchId = body.batchId;
      } catch {
        // ignore invalid body on abort
      }
    }
    if (batchId && activeBatchSessions.has(batchId)) {
      const session = activeBatchSessions.get(batchId)!;
      if (session.isDraft !== isDraftRoute) {
        sendJsonError(
          res,
          403,
          'Incompatibilité de mode (brouillon / certifié) pour cette session d’export.'
        );
        return true;
      }
      if (!isDraftRoute) {
        if (!session.authorization) {
          sendJsonError(res, 403, 'Session certifiée sans autorisation.');
          return true;
        }
        const check = matchesBatchAuthorization(exportAuthHeader, session.authorization);
        if (!check.ok) {
          sendJsonError(res, check.statusCode, check.error);
          return true;
        }
      }
      await destroyBatchSession(batchId);
      await batchQueue.deleteJob(batchId).catch(() => undefined);
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (isBatchSegment || isDraftBatchSegment) {
    const isDraftRoute = isDraftBatchSegment;
    const rawBatchId = req.headers['x-transcode-batch-id'];
    const batchId = (Array.isArray(rawBatchId) ? rawBatchId[0] : rawBatchId)?.trim();
    const rawBatchIdx = req.headers['x-transcode-batch-index'];
    const batchIndex = Number(Array.isArray(rawBatchIdx) ? rawBatchIdx[0] : rawBatchIdx);

    const session = batchId ? activeBatchSessions.get(batchId) : undefined;
    if (!session || session.finalized) {
      sendJsonError(res, 404, 'Session d’export multi-lots introuvable ou expirée.');
      return true;
    }
    if (session.isDraft !== isDraftRoute) {
      sendJsonError(
        res,
        403,
        isDraftRoute
          ? 'Cette session appartient à un export certifié et ne peut pas recevoir de lot brouillon.'
          : 'Cette session est un brouillon et ne peut pas être utilisée sur la route certifiée.'
      );
      return true;
    }
    if (!isDraftRoute) {
      if (!session.authorization) {
        sendJsonError(res, 403, 'Session certifiée sans autorisation.');
        return true;
      }
      const authMatch = matchesBatchAuthorization(exportAuthHeader, session.authorization);
      if (!authMatch.ok) {
        sendJsonError(res, authMatch.statusCode, authMatch.error);
        return true;
      }
    }
    if (
      !Number.isInteger(batchIndex) ||
      batchIndex < 0 ||
      batchIndex >= session.totalBatches
    ) {
      await destroyBatchSession(session.batchId);
      sendJsonError(res, 400, 'Index de lot vidéo invalide.');
      return true;
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const isAnfs = contentType.includes('application/x-ainews-frame-sequence');
    const isJson = contentType.includes('application/json');
    if (!isAnfs && !isJson) {
      await destroyBatchSession(session.batchId);
      sendJsonError(
        res,
        403,
        'Format de flux non autorisé : seul un paquet vérifié avec empreintes d’approbation est accepté.'
      );
      return true;
    }

    const maxBodyBytes = Math.min(
      MAX_TRANSCODE_BODY_BYTES,
      getPositiveEnvInt(
        isAnfs ? 'TRANSCODE_MAX_BODY_BYTES' : 'TRANSCODE_MAX_JSON_BYTES',
        MAX_TRANSCODE_BODY_BYTES
      )
    );
    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim()) {
      const parsedCl = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(parsedCl) && parsedCl > maxBodyBytes) {
        await destroyBatchSession(session.batchId);
        sendJsonError(
          res,
          413,
          'Charge utile de transcodage trop volumineuse (maximum autorisé : 150 Mo).'
        );
        return true;
      }
    }

    if (!acquireTranscodeSlot()) {
      sendJsonError(
        res,
        429,
        'Trop de conversions vidéo simultanées (maximum 2). Veuillez patienter avant de relancer.'
      );
      return true;
    }

    const segSubDir = assertConfinedPath(
      session.workDir,
      path.join(session.workDir, `seg-work-${String(batchIndex).padStart(4, '0')}`)
    );
    await fs.promises.mkdir(segSubDir, { recursive: true });
    const segmentMp4Path = assertConfinedPath(
      session.workDir,
      path.join(session.workDir, `segment-${String(batchIndex).padStart(4, '0')}.mp4`)
    );

    // Journal best-effort : marque la tentative (attempts + 1) pour que la
    // reprise après crash sache que ce segment a été interrompu, pas terminé.
    await batchQueue
      .updateItemStatus(session.batchId, batchQueue.formatBatchItemId(batchIndex), 'running')
      .catch((err) => {
        console.error('[File de lots] Échec de persistance du segment :', err);
      });

    const abortController = new AbortController();
    const onClientDisconnect = () => {
      if (!res.writableEnded && !res.writableFinished) {
        abortController.abort();
      }
    };
    req.on('aborted', onClientDisconnect);
    res.on?.('close', onClientDisconnect);

    const cleanupSegmentWorkDir = async () => {
      await fs.promises.rm(segSubDir, { recursive: true, force: true }).catch(() => undefined);
    };

    try {
      const headerExpectedDuration = Number(req.headers['x-expected-duration']);
      let header: FrameSequenceHeader;
      let framePattern: string;
      let audioPath: string;

      if (isAnfs) {
        const parsed = await parseFrameSequenceStreamToWorkDir(req, segSubDir, {
          maxBodyBytes,
          abortSignal: abortController.signal,
        });
        header = parsed.header;
        framePattern = parsed.framePattern;
        audioPath = parsed.audioPath;
      } else {
        const payload = await readBoundedJsonBody<JsonFrameSequencePayload>(req, maxBodyBytes);
        const written = await writeJsonFrameSequenceToWorkDir(payload, segSubDir);
        header = written.header;
        framePattern = written.framePattern;
        audioPath = written.audioPath;
      }

      if (isDraftRoute) {
        if (header.isDraft !== true) {
          await cleanupSegmentWorkDir();
          await destroyBatchSession(session.batchId);
          sendJsonError(
            res,
            400,
            'En-tête brouillon invalide : la session brouillon verrouillée exige isDraft=true sur chaque lot.'
          );
          return true;
        }
        if (Math.max(header.width, header.height) > 960) {
          await cleanupSegmentWorkDir();
          await destroyBatchSession(session.batchId);
          sendJsonError(
            res,
            400,
            'Résolution brouillon non autorisée : maximum 960 px sur le grand côté (ex. 540×960 ou 960×540).'
          );
          return true;
        }
        if (
          session.draftWidth !== undefined &&
          session.draftHeight !== undefined &&
          (header.width !== session.draftWidth || header.height !== session.draftHeight)
        ) {
          await cleanupSegmentWorkDir();
          await destroyBatchSession(session.batchId);
          sendJsonError(
            res,
            400,
            'Dimensions de lot brouillon incohérentes au sein de la même session.'
          );
          return true;
        }
        session.draftWidth = header.width;
        session.draftHeight = header.height;
      } else {
        if (header.isDraft === true) {
          await cleanupSegmentWorkDir();
          await destroyBatchSession(session.batchId);
          sendJsonError(
            res,
            403,
            'Un lot brouillon (isDraft=true) est refusé sur la route certifiée.'
          );
          return true;
        }
        const bundleCheck = matchesBatchAuthorization(
          exportAuthHeader,
          session.authorization!,
          extractFrameBundleMeta(header)
        );
        if (!bundleCheck.ok) {
          await cleanupSegmentWorkDir();
          await destroyBatchSession(session.batchId);
          sendJsonError(res, bundleCheck.statusCode, bundleCheck.error);
          return true;
        }
      }

      const expectedDuration =
        Number.isFinite(headerExpectedDuration) && headerExpectedDuration > 0
          ? headerExpectedDuration
          : header.expectedDuration;

      // Pilote cache de segments — HUNK TRANSCODEHANDLER-COLLISION.
      // À appliquer UNIQUEMENT après la piste export (t4), jamais avec
      // le lot principal : une autre piste possède le câblage
      // d’achèvement d’export dans ce fichier. Mémoire seule ici : un
      // re-téléversement identique du même lot (ex. reprise après
      // coupure réseau) saute le mux FFmpeg. La réutilisation entre
      // sessions exige un stockage propre au cache (suivi distinct).
      const batchSegmentId = `${session.batchId}:${batchIndex}`;
      const frameFiles = (await fs.promises.readdir(segSubDir))
        .filter((name) => /^frame-\d+\.(?:jpe?g|png|webp)$/i.test(name))
        .sort()
        .map((name) => path.join(segSubDir, name));
      const batchCacheKey = buildBatchCacheKey({
        batchId: batchSegmentId,
        approvalFingerprint: header.approvalFingerprint,
        mediaRightsFingerprint: header.mediaRightsFingerprint,
        aiReviewFingerprint: header.aiReviewFingerprint,
        fps: header.fps,
        width: header.width,
        height: header.height,
        frameCount: header.frameCount,
        expectedDuration,
        frameFormat: header.frameFormat,
        backgroundMusicAsset: header.backgroundMusicAsset,
        musicVolume: header.musicVolume,
        musicStartOffsetSec: header.musicStartOffsetSec,
        transitionCueTimestampsSec: header.transitionCueTimestampsSec,
        audioCueEvents: header.audioCueEvents,
        synthBedEnabled: header.synthBedEnabled,
        isDraft: isDraftRoute,
        audioSha256: await hashFileSha256(audioPath),
        framesSha256: await hashFilesSha256(frameFiles),
      });
      // Le raccourci hit ne s’applique pas aux brouillons : le chemin
      // brouillon exige le `draftWatermarkMode` vivant du mux.
      if (!isDraftRoute) {
        const cachedBatch = getCachedSegment(batchCacheKey);
        if (cachedBatch && fs.existsSync(cachedBatch.outputPath)) {
          await fs.promises.copyFile(cachedBatch.outputPath, segmentMp4Path);
          const cachedProbe = await probeMedia(segmentMp4Path);
          session.segments.set(batchIndex, {
            path: segmentMp4Path,
            duration: cachedProbe.duration,
          });
          session.expiresAt = Date.now() + BATCH_SESSION_TTL_MS;
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({
              success: true,
              batchIndex,
              duration: cachedProbe.duration,
              receivedCount: session.segments.size,
              totalBatches: session.totalBatches,
              cached: true,
            })
          );
          return true;
        }
      }

      const backgroundMusicPath = resolveBundledAudioAssetPath(header.backgroundMusicAsset);

      const { probe, draftWatermarkMode } = await muxFrameSequenceToMp4({
        framePattern,
        audioPath,
        outputPath: segmentMp4Path,
        fps: header.fps,
        expectedDuration,
        width: header.width,
        height: header.height,
        skipAudioLoudnorm: true,
        backgroundMusicPath,
        musicVolume: header.musicVolume,
        musicStartOffsetSec: header.musicStartOffsetSec,
        transitionCueTimestampsSec: header.transitionCueTimestampsSec,
        audioCueEvents: header.audioCueEvents,
        synthBedEnabled: header.synthBedEnabled,
        draftMode: isDraftRoute,
        abortSignal: abortController.signal,
      });

      session.segments.set(batchIndex, {
        path: segmentMp4Path,
        duration: probe.duration,
        ...(draftWatermarkMode ? { draftWatermarkMode } : {}),
      });
      await batchQueue
        .updateItemStatus(session.batchId, batchQueue.formatBatchItemId(batchIndex), 'done', {
          result: {
            durationSec: probe.duration,
            segmentPath: segmentMp4Path,
            ...(draftWatermarkMode ? { draftWatermarkMode } : {}),
          },
        })
        .catch((err) => {
          console.error('[File de lots] Échec de persistance du segment :', err);
        });
      if (isDraftRoute && draftWatermarkMode && !session.draftWatermarkMode) {
        session.draftWatermarkMode = draftWatermarkMode;
      }
      // Mémorise le lot muxé pour un éventuel re-téléversement identique.
      // Un échec de mémorisation ne doit jamais faire échouer l’export.
      try {
        const segmentBytes = (await fs.promises.stat(segmentMp4Path)).size;
        setCachedSegment({
          key: batchCacheKey,
          segmentId: batchSegmentId,
          outputPath: segmentMp4Path,
          bytes: segmentBytes,
          durationSec: probe.duration,
        });
      } catch {
        // Cache best-effort : l’export a déjà réussi à ce stade.
      }
      session.expiresAt = Date.now() + BATCH_SESSION_TTL_MS;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        JSON.stringify({
          success: true,
          batchIndex,
          duration: probe.duration,
          receivedCount: session.segments.size,
          totalBatches: session.totalBatches,
          ...(isDraftRoute ? { isDraft: true } : {}),
        })
      );
      return true;
    } catch (err) {
      console.error('[FFmpeg Batch Segment Error]:', err);
      await batchQueue
        .updateJobStatus(session.batchId, 'failed', {
          lastError: err instanceof Error ? err.message : 'Échec de la conversion du lot vidéo.',
        })
        .catch(() => undefined);
      await cleanupSegmentWorkDir();
      await destroyBatchSession(session.batchId);
      if (
        err instanceof PayloadTooLargeError ||
        err instanceof BadJsonBodyError ||
        err instanceof TranscodeValidationError ||
        err instanceof TranscodeTimeoutError
      ) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      if (!res.headersSent) {
        sendJsonError(
          res,
          500,
          'Échec de la conversion du lot vidéo sur le serveur.'
        );
      } else {
        res.destroy();
      }
      return true;
    } finally {
      req.off?.('aborted', onClientDisconnect);
      res.off?.('close', onClientDisconnect);
      releaseTranscodeSlot();
      await cleanupSegmentWorkDir();
    }
  }

  if (isBatchFinalize || isDraftBatchFinalize) {
    const isDraftRoute = isDraftBatchFinalize;
    const rawHeaderBatchId = req.headers['x-transcode-batch-id'];
    let batchId = (Array.isArray(rawHeaderBatchId) ? rawHeaderBatchId[0] : rawHeaderBatchId)?.trim();
    let finalizeBody: BatchFinalizePayload = {};
    const finalizeContentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!batchId || isDraftRoute || finalizeContentType.includes('application/json')) {
      try {
        finalizeBody = await readBoundedJsonBody<BatchFinalizePayload>(req, 16_384);
        if (!batchId && typeof finalizeBody.batchId === 'string') {
          batchId = finalizeBody.batchId.trim();
        }
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJsonError(res, err.statusCode, err.message);
          return true;
        }
        if (err instanceof BadJsonBodyError && (!batchId || isDraftRoute)) {
          sendJsonError(res, err.statusCode, err.message);
          return true;
        }
      }
    }

    const session = batchId ? activeBatchSessions.get(batchId) : undefined;
    if (!session) {
      sendJsonError(res, 404, 'Session d’export multi-lots introuvable ou expirée.');
      return true;
    }
    if (session.isDraft !== isDraftRoute) {
      sendJsonError(
        res,
        403,
        isDraftRoute
          ? 'Cette session appartient à un export certifié et ne peut pas être finalisée en brouillon.'
          : 'Cette session est un brouillon et ne peut pas être finalisée sur la route certifiée.'
      );
      return true;
    }

    if (isDraftRoute) {
      if (finalizeBody.isDraft !== true) {
        sendJsonError(
          res,
          400,
          'En-tête brouillon invalide : la finalisation brouillon verrouillée exige isDraft=true.'
        );
        return true;
      }
    } else {
      if (finalizeBody.isDraft === true) {
        sendJsonError(
          res,
          403,
          'Une finalisation brouillon (isDraft=true) est refusée sur la route certifiée.'
        );
        return true;
      }
      if (!session.authorization) {
        sendJsonError(res, 403, 'Session certifiée sans autorisation.');
        return true;
      }
      const authMatch = matchesBatchAuthorization(exportAuthHeader, session.authorization);
      if (!authMatch.ok) {
        sendJsonError(res, authMatch.statusCode, authMatch.error);
        return true;
      }
    }

    if (session.finalized) {
      sendJsonError(res, 409, 'Session d’export déjà finalisée.');
      return true;
    }

    const orderedSegmentPaths: string[] = [];
    for (let i = 0; i < session.totalBatches; i++) {
      const segInfo = session.segments.get(i);
      if (!segInfo || !fs.existsSync(segInfo.path)) {
        await destroyBatchSession(session.batchId);
        sendJsonError(
          res,
          400,
          `Lot vidéo manquant (${i + 1}/${session.totalBatches}) lors de l’assemblage final.`
        );
        return true;
      }
      orderedSegmentPaths.push(segInfo.path);
    }

    if (!acquireTranscodeSlot()) {
      sendJsonError(
        res,
        429,
        'Trop de conversions vidéo simultanées (maximum 2). Veuillez patienter avant de relancer.'
      );
      return true;
    }

    session.finalized = true;
    const concatFilePath = assertConfinedPath(
      session.workDir,
      path.join(session.workDir, 'concat.txt')
    );
    const finalOutputPath = assertConfinedPath(
      session.workDir,
      path.join(session.workDir, isDraftRoute ? 'final-draft-edition.mp4' : 'final-edition.mp4')
    );
    const abortController = new AbortController();
    const onClientDisconnect = () => {
      if (!res.writableEnded && !res.writableFinished) {
        abortController.abort();
      }
    };
    req.on('aborted', onClientDisconnect);
    res.on?.('close', onClientDisconnect);

    try {
      const { probe } = await concatMp4SegmentsWithLoudnorm({
        segmentPaths: orderedSegmentPaths,
        concatFilePath,
        outputPath: finalOutputPath,
        expectedDuration: session.expectedTotalDuration,
        abortSignal: abortController.signal,
      });

      if (isDraftRoute) {
        const videoStream = probe.streams.find((s) => s.codec_type === 'video');
        if (
          videoStream &&
          typeof videoStream.width === 'number' &&
          typeof videoStream.height === 'number' &&
          Math.max(videoStream.width, videoStream.height) > 960
        ) {
          throw new TranscodeValidationError(
            'Résolution brouillon non autorisée : maximum 960 px sur le grand côté (ex. 540×960 ou 960×540).'
          );
        }
      }

      const resolvedDraftWatermarkMode =
        session.draftWatermarkMode ||
        session.segments.get(0)?.draftWatermarkMode ||
        'drawbox-fallback';

      const stat = await fs.promises.stat(finalOutputPath);
      console.log(
        `[FFmpeg ${isDraftRoute ? 'Draft ' : ''}Batch Concat] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s, ${orderedSegmentPaths.length} segments)`
      );
      await batchQueue.updateJobStatus(session.batchId, 'done').catch((err) => {
        console.error('[File de lots] Échec de persistance de la finalisation :', err);
      });

      // Contrôle qualité consultatif (1f) : mesure seule sur le MP4 final,
      // jamais bloquante. Un échec du contrôle ne change pas la sortie.
      const exportQa = await runExportQaAdvisory(finalOutputPath, {
        runCommand: activeCommandRunner,
        timeoutMs: getQaExportTimeoutMs(),
        abortSignal: abortController.signal,
      });
      const exportQaHeaders = qaResultToHeaders(exportQa);
      console.log(
        `[QA Export] ${exportQa.status}${exportQa.reasons.length > 0 ? ` — ${exportQa.reasons.join(' ; ')}` : ''}`
      );

      if (!res.headersSent) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Qa-Status', exportQaHeaders['X-Qa-Status']);
        res.setHeader('X-Qa-Reasons', exportQaHeaders['X-Qa-Reasons']);
        res.setHeader(
          'X-Export-Mode',
          isDraftRoute ? 'draft-non-certified' : 'certified'
        );
        if (isDraftRoute) {
          res.setHeader('X-Draft-Watermark', resolvedDraftWatermarkMode);
        }
        res.setHeader(
          'Content-Disposition',
          isDraftRoute
            ? 'attachment; filename="video-actualite_BROUILLON.mp4"'
            : 'attachment; filename="video-actualite-broadcast.mp4"'
        );
      }
      await streamFileToResponse(finalOutputPath, res, () =>
        destroyBatchSession(session.batchId)
      );
      return true;
    } catch (err) {
      console.error('[FFmpeg Batch Finalize Error]:', err);
      await batchQueue
        .updateJobStatus(session.batchId, 'failed', {
          lastError: err instanceof Error ? err.message : 'Échec de l’assemblage final MP4.',
        })
        .catch(() => undefined);
      await destroyBatchSession(session.batchId);
      if (
        err instanceof PayloadTooLargeError ||
        err instanceof BadJsonBodyError ||
        err instanceof TranscodeValidationError ||
        err instanceof TranscodeTimeoutError
      ) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      if (!res.headersSent) {
        sendJsonError(
          res,
          500,
          'Échec de l’assemblage final MP4 sur le serveur. Réessayez après vérification du projet.'
        );
      } else {
        res.destroy();
      }
      return true;
    } finally {
      req.off?.('aborted', onClientDisconnect);
      res.off?.('close', onClientDisconnect);
      releaseTranscodeSlot();
      await destroyBatchSession(session.batchId);
    }
  }

  const hourlyQuota = getConfiguredHourlyQuota('TRANSCODE_RATE_LIMIT_PER_HOUR', 30);
  if (!enforcePerIpRateLimit(req, res, 'transcode', hourlyQuota)) {
    return true;
  }

  if (!isDraftTranscode && !parseExportAuthorizationHeader(exportAuthHeader)) {
    sendJsonError(
      res,
      403,
      'Export vidéo refusé : jeton d’autorisation d’export manquant ou invalide.'
    );
    return true;
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  const isAnfs = contentType.includes('application/x-ainews-frame-sequence');
  const isJson = contentType.includes('application/json');
  if (!isAnfs && !isJson) {
    sendJsonError(
      res,
      403,
      'Format de flux non autorisé : seul un paquet vérifié avec empreintes d’approbation est accepté.'
    );
    return true;
  }

  const maxBodyBytes = isAnfs
    ? Math.min(
        MAX_TRANSCODE_BODY_BYTES,
        getPositiveEnvInt('TRANSCODE_MAX_BODY_BYTES', MAX_TRANSCODE_BODY_BYTES)
      )
    : Math.min(
        MAX_TRANSCODE_BODY_BYTES,
        getPositiveEnvInt('TRANSCODE_MAX_JSON_BYTES', MAX_TRANSCODE_BODY_BYTES)
      );

  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim()) {
    const parsedCl = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(parsedCl) && parsedCl > maxBodyBytes) {
      sendJsonError(
        res,
        413,
        'Charge utile de transcodage trop volumineuse (maximum autorisé : 150 Mo).'
      );
      return true;
    }
  }

  if (!acquireTranscodeSlot()) {
    sendJsonError(
      res,
      429,
      'Trop de conversions vidéo simultanées (maximum 2). Veuillez patienter avant de relancer.'
    );
    return true;
  }

  const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ainews-transcode-'));
  const outputPath = assertConfinedPath(workDir, path.join(workDir, 'output.mp4'));
  const abortController = new AbortController();
  const onClientDisconnect = () => {
    if (!res.writableEnded && !res.writableFinished) {
      abortController.abort();
    }
  };
  req.on('aborted', onClientDisconnect);
  res.on?.('close', onClientDisconnect);

  let workDirCleaned = false;
  const cleanupWorkDir = async () => {
    if (workDirCleaned) return;
    workDirCleaned = true;
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    const headerExpectedDuration = Number(req.headers['x-expected-duration']);
    let header: FrameSequenceHeader;
    let framePattern: string;
    let audioPath: string;

    if (isAnfs) {
      const parsed = await parseFrameSequenceStreamToWorkDir(req, workDir, {
        maxBodyBytes,
        abortSignal: abortController.signal,
      });
      header = parsed.header;
      framePattern = parsed.framePattern;
      audioPath = parsed.audioPath;
    } else {
      const payload = await readBoundedJsonBody<JsonFrameSequencePayload>(req, maxBodyBytes);
      const written = await writeJsonFrameSequenceToWorkDir(payload, workDir);
      header = written.header;
      framePattern = written.framePattern;
      audioPath = written.audioPath;
    }

    if (isDraftTranscode) {
      if (header.isDraft !== true) {
        await cleanupWorkDir();
        sendJsonError(
          res,
          400,
          'En-tête brouillon invalide : la route brouillon exige isDraft=true.'
        );
        return true;
      }
      if (Math.max(header.width, header.height) > 960) {
        await cleanupWorkDir();
        sendJsonError(
          res,
          400,
          'Résolution brouillon non autorisée : maximum 960 px sur le grand côté (ex. 540×960 ou 960×540).'
        );
        return true;
      }
    } else {
      const authCheck = verifyAndConsumeExportAuthorization(
        exportAuthHeader,
        extractFrameBundleMeta(header)
      );
      if (!authCheck.ok) {
        await cleanupWorkDir();
        sendJsonError(res, authCheck.statusCode, authCheck.error);
        return true;
      }
    }

    const expectedDuration =
      Number.isFinite(headerExpectedDuration) && headerExpectedDuration > 0
        ? headerExpectedDuration
        : header.expectedDuration;

    const backgroundMusicPath = resolveBundledAudioAssetPath(header.backgroundMusicAsset);

    const { probe, draftWatermarkMode } = await muxFrameSequenceToMp4({
      framePattern,
      audioPath,
      outputPath,
      fps: header.fps,
      expectedDuration,
      width: header.width,
      height: header.height,
      backgroundMusicPath,
      musicVolume: header.musicVolume,
      musicStartOffsetSec: header.musicStartOffsetSec,
      transitionCueTimestampsSec: header.transitionCueTimestampsSec,
      audioCueEvents: header.audioCueEvents,
      synthBedEnabled: header.synthBedEnabled,
      draftMode: isDraftTranscode,
      abortSignal: abortController.signal,
    });

    const stat = await fs.promises.stat(outputPath);
    console.log(
      `[FFmpeg ${isDraftTranscode ? 'Draft' : 'Frame'} Mux] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s, ${header.frameCount} frames @ ${header.fps}fps)`
    );

    // Contrôle qualité consultatif (1f) : mesure seule sur le MP4 final,
    // jamais bloquante. Un échec du contrôle ne change pas la sortie.
    const exportQa = await runExportQaAdvisory(outputPath, {
      runCommand: activeCommandRunner,
      timeoutMs: getQaExportTimeoutMs(),
      abortSignal: abortController.signal,
    });
    const exportQaHeaders = qaResultToHeaders(exportQa);
    console.log(
      `[QA Export] ${exportQa.status}${exportQa.reasons.length > 0 ? ` — ${exportQa.reasons.join(' ; ')}` : ''}`
    );

    if (!res.headersSent) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Qa-Status', exportQaHeaders['X-Qa-Status']);
      res.setHeader('X-Qa-Reasons', exportQaHeaders['X-Qa-Reasons']);
      res.setHeader(
        'X-Export-Mode',
        isDraftTranscode ? 'draft-non-certified' : 'certified'
      );
      if (isDraftTranscode && draftWatermarkMode) {
        res.setHeader('X-Draft-Watermark', draftWatermarkMode);
      }
      res.setHeader(
        'Content-Disposition',
        isDraftTranscode
          ? 'attachment; filename="video-actualite_BROUILLON.mp4"'
          : 'attachment; filename="video-actualite-broadcast.mp4"'
      );
    }

    await streamFileToResponse(outputPath, res);
    return true;
  } catch (err) {
    console.error('[FFmpeg Handler Error]:', err);
    await cleanupWorkDir();
    if (
      err instanceof PayloadTooLargeError ||
      err instanceof BadJsonBodyError ||
      err instanceof TranscodeValidationError ||
      err instanceof TranscodeTimeoutError
    ) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    if (!res.headersSent) {
      sendJsonError(
        res,
        500,
        'Échec de la conversion vidéo MP4 sur le serveur. Réessayez après vérification du projet.'
      );
    } else {
      res.destroy();
    }
    return true;
  } finally {
    req.off?.('aborted', onClientDisconnect);
    res.off?.('close', onClientDisconnect);
    releaseTranscodeSlot();
    await cleanupWorkDir();
  }
}
