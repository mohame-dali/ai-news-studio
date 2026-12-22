import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { URL } from 'node:url';
import type { CommandResult } from './transcodeHandler.ts';
import {
  PayloadTooLargeError,
  acquireTranscodeSlot,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedBuffer,
  releaseTranscodeSlot,
  sendJsonError,
} from '../security.ts';

export const MP3_EXPORT_ROUTE = '/api/transcode/audio-mp3';
export const MAX_MP3_WAV_BYTES = 50 * 1024 * 1024;
export const ALLOWED_MP3_BITRATES = [128, 160, 192, 256, 320] as const;

export type Mp3CommandRunner = (
  command: string,
  args: string[],
  options?: {
    timeoutMs?: number;
    sigkillDelayMs?: number;
    abortSignal?: AbortSignal;
  }
) => Promise<CommandResult>;

export interface Mp3ExportDeps {
  runCommand: Mp3CommandRunner;
  ffmpegTimeoutMs: number;
  sigkillDelayMs: number;
  loudnormFilter: string;
  normalizeFfmpegPath: (filePath: string) => string;
  formatFfmpegFailureStderr: (stderr: string, maxChars?: number) => string;
}

export function resolveMp3BitrateKbps(rawBitrateParam: string | null): number {
  const parsed = Number(rawBitrateParam || '192');
  return (ALLOWED_MP3_BITRATES as readonly number[]).includes(parsed) ? parsed : 192;
}

export function isRiffWaveBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 44 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

export function buildMp3FfmpegArgs(
  inputPath: string,
  outputPath: string,
  bitrateKbps: number,
  audioFilter: string,
  normalizePath: (filePath: string) => string = (p) => p.replace(/\\/g, '/')
): string[] {
  return [
    '-y',
    '-i',
    normalizePath(inputPath),
    '-vn',
    '-af',
    audioFilter,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-c:a',
    'libmp3lame',
    '-b:a',
    `${bitrateKbps}k`,
    normalizePath(outputPath),
  ];
}

/**
 * Handles `POST /api/transcode/audio-mp3`:
 * - Enforces per-IP hourly quota (`TRANSCODE_RATE_LIMIT_PER_HOUR`)
 * - Bounds WAV upload to 50 MB (fast-fail 413 on declared Content-Length)
 * - Validates RIFF/WAVE magic header
 * - Acquires a shared FFmpeg concurrency slot
 * - Encodes MP3 (`libmp3lame`, 48 kHz, stereo, `-14 LUFS` with NaN/Inf fallback)
 * - Cleans temporary directory prior to writing the HTTP response (and in `finally`)
 *
 * Caller (`transcodeHandler.ts`) enforces `POST` method and `requireStudioAccessAuth`
 * before delegating here.
 */
export async function handleAudioMp3Export(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: Mp3ExportDeps
): Promise<boolean> {
  const hourlyQuota = getConfiguredHourlyQuota('TRANSCODE_RATE_LIMIT_PER_HOUR', 30);
  if (!enforcePerIpRateLimit(req, res, 'transcode-mp3', hourlyQuota)) {
    return true;
  }

  let wavBuffer: Buffer;
  try {
    wavBuffer = await readBoundedBuffer(req, MAX_MP3_WAV_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    sendJsonError(res, 400, 'Lecture du flux audio WAV invalide.');
    return true;
  }

  if (!isRiffWaveBuffer(wavBuffer)) {
    sendJsonError(
      res,
      400,
      'Fichier audio invalide : format RIFF/WAVE requis pour la conversion MP3.'
    );
    return true;
  }

  if (!acquireTranscodeSlot()) {
    sendJsonError(
      res,
      429,
      'Capacité de transcodage temporairement saturée. Réessayez dans quelques instants.',
      { 'Retry-After': '5' }
    );
    return true;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainews-mp3-'));
  const inputPath = path.join(tempDir, 'input.wav');
  const outputPath = path.join(tempDir, 'output.mp3');

  const cleanupTempDir = async () => {
    try {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    } catch {
      // Ignored; retried in finally if needed
    }
  };

  try {
    await fs.promises.writeFile(inputPath, wavBuffer);
    const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    const bitrateKbps = resolveMp3BitrateKbps(url.searchParams.get('bitrateKbps'));

    let result = await deps.runCommand(
      ffmpegPath,
      buildMp3FfmpegArgs(
        inputPath,
        outputPath,
        bitrateKbps,
        deps.loudnormFilter,
        deps.normalizeFfmpegPath
      ),
      {
        timeoutMs: deps.ffmpegTimeoutMs,
        sigkillDelayMs: deps.sigkillDelayMs,
      }
    );

    if (
      !result.timedOut &&
      result.code !== 0 &&
      /(?:near\)\s*NaN|NaN\/[+-]?Inf|Invalid argument)/i.test(result.stderr || '')
    ) {
      result = await deps.runCommand(
        ffmpegPath,
        buildMp3FfmpegArgs(
          inputPath,
          outputPath,
          bitrateKbps,
          'aformat=sample_rates=48000:channel_layouts=stereo',
          deps.normalizeFfmpegPath
        ),
        {
          timeoutMs: deps.ffmpegTimeoutMs,
          sigkillDelayMs: deps.sigkillDelayMs,
        }
      );
    }

    if (result.timedOut || result.signal === 'SIGTERM' || result.signal === 'SIGKILL') {
      await cleanupTempDir();
      sendJsonError(res, 504, 'Délai dépassé lors de la conversion MP3.');
      return true;
    }

    if (result.code !== 0 || !fs.existsSync(outputPath)) {
      await cleanupTempDir();
      sendJsonError(
        res,
        500,
        `Échec de l’encodage MP3 FFmpeg (code ${result.code}): ${deps.formatFfmpegFailureStderr(result.stderr)}`
      );
      return true;
    }

    const mp3Buffer = await fs.promises.readFile(outputPath);
    if (mp3Buffer.length === 0) {
      await cleanupTempDir();
      sendJsonError(res, 500, 'Fichier MP3 généré vide.');
      return true;
    }

    await cleanupTempDir();

    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', mp3Buffer.length);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment; filename="narration.mp3"');
    res.end(mp3Buffer);
    return true;
  } catch (err) {
    await cleanupTempDir();
    sendJsonError(
      res,
      500,
      err instanceof Error ? `Erreur d’encodage MP3 : ${err.message}` : 'Erreur d’encodage MP3.'
    );
    return true;
  } finally {
    releaseTranscodeSlot();
    await cleanupTempDir();
  }
}
