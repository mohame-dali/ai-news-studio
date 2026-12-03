import type { IncomingMessage, ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  EXPORT_AUTH_HEADER,
  type ExportFrameBundleMetadata,
} from '../../src/lib/exportAuthorization.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  acquireTranscodeSlot,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  parseExportAuthorizationHeader,
  readBoundedJsonBody,
  releaseTranscodeSlot,
  requireStudioAccessAuth,
  sendJsonError,
  verifyAndConsumeExportAuthorization,
} from '../security.ts';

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
  generationId?: string;
  approvalFingerprint?: string;
  mediaRightsFingerprint?: string;
  aiReviewFingerprint?: string;
  nonce?: string;
}

export interface JsonFrameSequencePayload {
  fps: number;
  width: number;
  height: number;
  expectedDuration: number;
  frameFormat?: 'jpeg' | 'png' | 'webp';
  audioWavBase64: string;
  framesBase64: string[];
  generationId?: string;
  approvalFingerprint?: string;
  mediaRightsFingerprint?: string;
  aiReviewFingerprint?: string;
  nonce?: string;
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

  return {
    fps,
    width,
    height,
    frameCount,
    expectedDuration,
    frameFormat,
    audioByteLength,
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

export async function parseFrameSequenceStreamToWorkDir(
  req: AsyncIterable<Buffer | string>,
  workDir: string,
  options: { maxBodyBytes?: number } = {}
): Promise<{
  header: FrameSequenceHeader;
  framePattern: string;
  audioPath: string;
}> {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_TRANSCODE_BODY_BYTES;
  let totalBytesReceived = 0;
  let stage: 'magic' | 'header' | 'audio' | 'frame_len' | 'frame_data' | 'done' = 'magic';
  let stash: Buffer = Buffer.alloc(0);
  let headerLen = 0;
  let header: FrameSequenceHeader | null = null;
  let audioRemaining = 0;
  let audioStream: fs.WriteStream | null = null;
  let frameIndex = 0;
  let frameRemaining = 0;
  let frameStream: fs.WriteStream | null = null;
  let audioPath = '';
  let ext = 'jpg';

  const closeWriteStream = (ws: fs.WriteStream | null) =>
    new Promise<void>((resolve, reject) => {
      if (!ws) {
        resolve();
        return;
      }
      ws.end(() => resolve());
      ws.on('error', reject);
    });

  const writeBufferToStream = (ws: fs.WriteStream, buf: Buffer) =>
    new Promise<void>((resolve, reject) => {
      if (buf.length === 0) {
        resolve();
        return;
      }
      if (ws.write(buf)) {
        resolve();
      } else {
        ws.once('drain', resolve);
        ws.once('error', reject);
      }
    });

  try {
    for await (const rawChunk of req) {
      const chunk = typeof rawChunk === 'string' ? Buffer.from(rawChunk) : rawChunk;
      if (chunk.length === 0) continue;
      totalBytesReceived += chunk.length;
      if (totalBytesReceived > maxBodyBytes) {
        throw new PayloadTooLargeError('Flux vidéo trop volumineux.');
      }

      stash = stash.length > 0 ? Buffer.concat([stash, chunk]) : chunk;

      let keepLooping = true;
      while (keepLooping) {
        keepLooping = false;

        if (stage === 'magic') {
          if (stash.length < 8) break;
          const magic = stash.subarray(0, 4).toString('ascii');
          if (magic !== ANFS_MAGIC) {
            throw new Error('En-tête binaire de séquence d’images invalide.');
          }
          headerLen = stash.readUInt32LE(4);
          if (headerLen < 10 || headerLen > MAX_HEADER_BYTES) {
            throw new Error('Taille d’en-tête JSON invalide.');
          }
          stash = stash.subarray(8);
          stage = 'header';
          keepLooping = true;
        } else if (stage === 'header') {
          if (stash.length < headerLen) break;
          const headerJson = stash.subarray(0, headerLen).toString('utf8');
          stash = stash.subarray(headerLen);
          header = validateFrameSequenceHeader(JSON.parse(headerJson));
          ext = getFrameExtension(header.frameFormat);
          audioPath = assertConfinedPath(workDir, path.join(workDir, 'audio.wav'));
          audioStream = fs.createWriteStream(audioPath);
          audioRemaining = header.audioByteLength;
          stage = 'audio';
          keepLooping = true;
        } else if (stage === 'audio') {
          if (!audioStream || stash.length === 0) break;
          const take = Math.min(audioRemaining, stash.length);
          await writeBufferToStream(audioStream, stash.subarray(0, take));
          stash = stash.subarray(take);
          audioRemaining -= take;
          if (audioRemaining === 0) {
            await closeWriteStream(audioStream);
            audioStream = null;
            stage = header && header.frameCount > 0 ? 'frame_len' : 'done';
            keepLooping = true;
          }
        } else if (stage === 'frame_len') {
          if (!header || stash.length < 4) break;
          const nextFrameLen = stash.readUInt32LE(0);
          if (nextFrameLen <= 0 || nextFrameLen > MAX_SINGLE_FRAME_BYTES) {
            throw new Error(`Taille d’image invalide à l’index ${frameIndex}.`);
          }
          stash = stash.subarray(4);
          frameRemaining = nextFrameLen;
          const frameFile = assertConfinedPath(
            workDir,
            path.join(workDir, `frame-${String(frameIndex).padStart(6, '0')}.${ext}`)
          );
          frameStream = fs.createWriteStream(frameFile);
          stage = 'frame_data';
          keepLooping = true;
        } else if (stage === 'frame_data') {
          if (!header || !frameStream || stash.length === 0) break;
          const take = Math.min(frameRemaining, stash.length);
          await writeBufferToStream(frameStream, stash.subarray(0, take));
          stash = stash.subarray(take);
          frameRemaining -= take;
          if (frameRemaining === 0) {
            await closeWriteStream(frameStream);
            frameStream = null;
            frameIndex += 1;
            stage = frameIndex >= header.frameCount ? 'done' : 'frame_len';
            keepLooping = true;
          }
        } else if (stage === 'done') {
          stash = Buffer.alloc(0);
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
    generationId: payload.generationId,
    approvalFingerprint: payload.approvalFingerprint,
    mediaRightsFingerprint: payload.mediaRightsFingerprint,
    aiReviewFingerprint: payload.aiReviewFingerprint,
    nonce: payload.nonce,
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
  timeoutMs?: number;
  sigkillDelayMs?: number;
  abortSignal?: AbortSignal;
}): Promise<{
  outputPath: string;
  probe: Awaited<ReturnType<typeof probeMedia>>;
}> {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffmpegTimeoutMs =
    params.timeoutMs ?? getPositiveEnvInt('FFMPEG_TIMEOUT_MS', DEFAULT_FFMPEG_TIMEOUT_MS);
  const sigkillDelayMs =
    params.sigkillDelayMs ?? getPositiveEnvInt('FFMPEG_SIGKILL_DELAY_MS', DEFAULT_SIGKILL_DELAY_MS);
  const normalizedFramePattern = normalizeFfmpegPath(params.framePattern);
  const normalizedAudioPath = normalizeFfmpegPath(params.audioPath);
  const normalizedOutputPath = normalizeFfmpegPath(params.outputPath);

  const ffmpegArgs = [
    '-y',
    '-start_number',
    '0',
    '-framerate',
    String(params.fps),
    '-i',
    normalizedFramePattern,
    '-i',
    normalizedAudioPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-preset',
    'fast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-af',
    'loudnorm=I=-14:LRA=7:TP=-1',
    '-shortest',
    '-movflags',
    '+faststart',
    normalizedOutputPath,
  ];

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
      `Erreur FFmpeg (code ${ffmpegResult.code}): ${ffmpegResult.stderr.slice(-800)}`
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

  return { outputPath: params.outputPath, probe };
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

function streamFileToResponse(filePath: string, res: ServerResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(filePath);
    readStream.on('error', (err) => reject(err));
    res.on('close', () => resolve());
    readStream.on('end', () => resolve());
    readStream.pipe(res);
  });
}

export async function handleTranscodeRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const url = new URL(req.url, 'http://127.0.0.1:3000');
  if (url.pathname !== '/api/transcode') {
    return false;
  }

  if (req.method !== 'POST') {
    sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
    return true;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  const hourlyQuota = getConfiguredHourlyQuota('TRANSCODE_RATE_LIMIT_PER_HOUR', 30);
  if (!enforcePerIpRateLimit(req, res, 'transcode', hourlyQuota)) {
    return true;
  }

  const rawExportAuthHeader = req.headers[EXPORT_AUTH_HEADER];
  const exportAuthHeader = Array.isArray(rawExportAuthHeader)
    ? rawExportAuthHeader[0]
    : rawExportAuthHeader;

  if (!parseExportAuthorizationHeader(exportAuthHeader)) {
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
  const onReqClose = () => {
    abortController.abort();
  };
  req.on('close', onReqClose);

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

    const authCheck = verifyAndConsumeExportAuthorization(
      exportAuthHeader,
      extractFrameBundleMeta(header)
    );
    if (!authCheck.ok) {
      await cleanupWorkDir();
      sendJsonError(res, authCheck.statusCode, authCheck.error);
      return true;
    }

    const expectedDuration =
      Number.isFinite(headerExpectedDuration) && headerExpectedDuration > 0
        ? headerExpectedDuration
        : header.expectedDuration;

    const { probe } = await muxFrameSequenceToMp4({
      framePattern,
      audioPath,
      outputPath,
      fps: header.fps,
      expectedDuration,
      abortSignal: abortController.signal,
    });

    const stat = await fs.promises.stat(outputPath);
    console.log(
      `[FFmpeg Frame Mux] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s, ${header.frameCount} frames @ ${header.fps}fps)`
    );

    if (!res.headersSent) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'attachment; filename="video-actualite-broadcast.mp4"');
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
    req.off('close', onReqClose);
    releaseTranscodeSlot();
    await cleanupWorkDir();
  }
}
