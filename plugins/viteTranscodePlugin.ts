/**
 * AI News Studio — Vite Plugin: Broadcast FFmpeg Video & Audio Transcoder
 * Provides `POST /api/transcode` supporting:
 * 1) Deterministic Frame-Sequence + WAV Audio muxing (`application/x-ainews-frame-sequence` and `application/json`)
 * 2) Direct WebM / MediaRecorder stream transcoding (`video/webm`, `video/mp4`, `application/octet-stream`)
 * Produces verified H.264 / AAC MP4 with broadcast EBU R128 loudness normalization.
 */

import { Plugin } from 'vite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const ANFS_MAGIC = 'ANFS';
const MAX_HEADER_BYTES = 65536;
const MAX_FRAME_COUNT = 18000;
const MAX_AUDIO_BYTES = 250 * 1024 * 1024;
const MAX_SINGLE_FRAME_BYTES = 20 * 1024 * 1024;
const ALLOWED_FRAME_FORMATS = new Set(['jpeg', 'png', 'webp']);

export interface FrameSequenceHeader {
  fps: number;
  width: number;
  height: number;
  frameCount: number;
  expectedDuration: number;
  frameFormat: 'jpeg' | 'png' | 'webp';
  audioByteLength: number;
}

export interface JsonFrameSequencePayload {
  fps: number;
  width: number;
  height: number;
  expectedDuration: number;
  frameFormat?: 'jpeg' | 'png' | 'webp';
  audioWavBase64: string;
  framesBase64: string[];
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
    });
    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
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

export async function probeMedia(filePath: string) {
  const result = await runCommand(getFfprobePath(), [
    '-v',
    'error',
    '-show_entries',
    'format=format_name,duration:stream=codec_type,codec_name,width,height',
    '-of',
    'json',
    filePath,
  ]);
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
    throw new Error('FPS de séquence invalide.');
  }
  if (!Number.isInteger(width) || width < 16 || width > 3840) {
    throw new Error('Largeur vidéo invalide.');
  }
  if (!Number.isInteger(height) || height < 16 || height > 3840) {
    throw new Error('Hauteur vidéo invalide.');
  }
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > MAX_FRAME_COUNT) {
    throw new Error('Nombre d’images de séquence invalide.');
  }
  if (!Number.isFinite(expectedDuration) || expectedDuration <= 0 || expectedDuration > 600) {
    throw new Error('Durée attendue invalide.');
  }
  if (!ALLOWED_FRAME_FORMATS.has(frameFormat)) {
    throw new Error('Format d’image non supporté.');
  }
  if (
    !Number.isInteger(audioByteLength) ||
    audioByteLength <= 44 ||
    audioByteLength > MAX_AUDIO_BYTES
  ) {
    throw new Error('Flux audio WAV invalide.');
  }

  return {
    fps,
    width,
    height,
    frameCount,
    expectedDuration,
    frameFormat,
    audioByteLength,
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

/**
 * Streams an incoming `application/x-ainews-frame-sequence` request directly into
 * isolated files (`audio.wav` and `frame-000000.<ext>`) inside `workDir`.
 */
export async function parseFrameSequenceStreamToWorkDir(
  req: AsyncIterable<Buffer | string>,
  workDir: string
): Promise<{
  header: FrameSequenceHeader;
  framePattern: string;
  audioPath: string;
}> {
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
  const frames = Array.isArray(payload.framesBase64) ? payload.framesBase64 : [];
  const audioBuffer = decodeBase64Payload(payload.audioWavBase64 || '');
  const header = validateFrameSequenceHeader({
    fps: payload.fps,
    width: payload.width,
    height: payload.height,
    frameCount: frames.length,
    expectedDuration: payload.expectedDuration,
    frameFormat: payload.frameFormat || 'jpeg',
    audioByteLength: audioBuffer.length,
  });

  const audioPath = assertConfinedPath(workDir, path.join(workDir, 'audio.wav'));
  await fs.promises.writeFile(audioPath, audioBuffer);

  const ext = getFrameExtension(header.frameFormat);
  for (let i = 0; i < frames.length; i++) {
    const frameBuf = decodeBase64Payload(frames[i] || '');
    if (frameBuf.length === 0 || frameBuf.length > MAX_SINGLE_FRAME_BYTES) {
      throw new Error(`Image JSON invalide à l’index ${i}.`);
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

/**
 * Muxes a deterministic frame sequence (`frame-%06d.<ext>`) + WAV audio (`audio.wav`)
 * into a verified H.264 / AAC MP4 with broadcast EBU R128 loudness normalization.
 */
export async function muxFrameSequenceToMp4(params: {
  framePattern: string;
  audioPath: string;
  outputPath: string;
  fps: number;
  expectedDuration: number;
}): Promise<{
  outputPath: string;
  probe: Awaited<ReturnType<typeof probeMedia>>;
}> {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffmpegArgs = [
    '-y',
    '-start_number',
    '0',
    '-framerate',
    String(params.fps),
    '-i',
    params.framePattern,
    '-i',
    params.audioPath,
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
    params.outputPath,
  ];

  console.log(
    `[FFmpeg Frame Mux] Running: ${ffmpegPath} ${ffmpegArgs.join(' ')}`
  );
  const ffmpegResult = await runCommand(ffmpegPath, ffmpegArgs);
  if (ffmpegResult.code !== 0 || !fs.existsSync(params.outputPath)) {
    throw new Error(
      `Erreur FFmpeg (code ${ffmpegResult.code}): ${ffmpegResult.stderr.slice(-800)}`
    );
  }

  const probe = await probeMedia(params.outputPath);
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

export function viteTranscodePlugin(): Plugin {
  return {
    name: 'vite-plugin-ffmpeg-transcode',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);

        if (url.pathname === '/api/transcode') {
          if (req.method !== 'POST') {
            res.statusCode = 405;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: false,
                error: 'Méthode non autorisée. Utilisez POST.',
              })
            );
            return;
          }

          const workDir = await fs.promises.mkdtemp(
            path.join(os.tmpdir(), 'ainews-transcode-')
          );
          const outputPath = assertConfinedPath(workDir, path.join(workDir, 'output.mp4'));
          const cleanup = async () => {
            await fs.promises
              .rm(workDir, { recursive: true, force: true })
              .catch(() => undefined);
          };

          try {
            const contentType = String(req.headers['content-type'] || '').toLowerCase();
            const headerExpectedDuration = Number(req.headers['x-expected-duration']);

            if (contentType.includes('application/x-ainews-frame-sequence')) {
              console.log(
                '[FFmpeg Frame Mux] Receiving deterministic ANFS frame sequence...'
              );
              const { header, framePattern, audioPath } =
                await parseFrameSequenceStreamToWorkDir(req, workDir);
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
              });

              const stat = await fs.promises.stat(outputPath);
              console.log(
                `[FFmpeg Frame Mux] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s, ${header.frameCount} frames @ ${header.fps}fps)`
              );
              res.statusCode = 200;
              res.setHeader('Content-Type', 'video/mp4');
              res.setHeader('Content-Length', stat.size);
              res.setHeader(
                'Content-Disposition',
                'attachment; filename="video-actualite-broadcast.mp4"'
              );

              const readStream = fs.createReadStream(outputPath);
              readStream.on('close', () => void cleanup());
              readStream.on('error', (err) => {
                console.error('[FFmpeg Frame Mux Stream Error]:', err);
                if (!res.headersSent) {
                  res.statusCode = 500;
                  res.end(
                    JSON.stringify({
                      success: false,
                      error: 'Erreur lors de l’envoi du MP4 vérifié.',
                    })
                  );
                }
                void cleanup();
              });
              readStream.pipe(res);
              return;
            }

            if (contentType.includes('application/json')) {
              const chunks: Buffer[] = [];
              for await (const chunk of req) {
                chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
              }
              const payload = JSON.parse(
                Buffer.concat(chunks).toString('utf8')
              ) as JsonFrameSequencePayload;
              const { header, framePattern, audioPath } =
                await writeJsonFrameSequenceToWorkDir(payload, workDir);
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
              });

              const stat = await fs.promises.stat(outputPath);
              console.log(
                `[FFmpeg JSON Frame Mux] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s)`
              );
              res.statusCode = 200;
              res.setHeader('Content-Type', 'video/mp4');
              res.setHeader('Content-Length', stat.size);
              res.setHeader(
                'Content-Disposition',
                'attachment; filename="video-actualite-broadcast.mp4"'
              );

              const readStream = fs.createReadStream(outputPath);
              readStream.on('close', () => void cleanup());
              readStream.on('error', () => void cleanup());
              readStream.pipe(res);
              return;
            }

            // Legacy direct WebM / MP4 transcoding fallback
            console.log('[FFmpeg Transcode] Receiving video stream for processing...');
            const inputPath = assertConfinedPath(workDir, path.join(workDir, 'input.webm'));
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
            }
            const inputBuffer = Buffer.concat(chunks);

            if (inputBuffer.length < 100) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  success: false,
                  error: 'Flux vidéo reçu vide ou invalide.',
                })
              );
              await cleanup();
              return;
            }

            await fs.promises.writeFile(inputPath, inputBuffer);

            const ffmpegArgs = [
              '-y',
              '-i',
              inputPath,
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
              '-movflags',
              '+faststart',
              outputPath,
            ];

            const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
            const ffmpegResult = await runCommand(ffmpegPath, ffmpegArgs);
            if (ffmpegResult.code !== 0 || !fs.existsSync(outputPath)) {
              throw new Error(
                `Erreur FFmpeg (code ${ffmpegResult.code}): ${ffmpegResult.stderr.slice(-800)}`
              );
            }

            if (!Number.isFinite(headerExpectedDuration) || headerExpectedDuration <= 0) {
              throw new Error(
                'Durée attendue absente ou invalide pour vérifier la vidéo exportée.'
              );
            }
            const probe = await probeMedia(outputPath);
            const hasH264 = probe.streams.some(
              (stream) => stream.codec_type === 'video' && stream.codec_name === 'h264'
            );
            const hasAac = probe.streams.some(
              (stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'
            );
            if (!probe.formatName.split(',').includes('mp4') || !hasH264 || !hasAac) {
              throw new Error('La sortie vérifiée n’est pas un MP4 H.264/AAC.');
            }
            if (Math.abs(probe.duration - headerExpectedDuration) > 0.5) {
              throw new Error(
                `Durée MP4 invalide : ${probe.duration.toFixed(2)} s au lieu de ${headerExpectedDuration.toFixed(2)} s.`
              );
            }

            const stat = await fs.promises.stat(outputPath);
            console.log(
              `[FFmpeg Transcode] Verified MP4 H.264/AAC (${probe.duration.toFixed(2)} s)`
            );
            res.statusCode = 200;
            res.setHeader('Content-Type', 'video/mp4');
            res.setHeader('Content-Length', stat.size);
            res.setHeader(
              'Content-Disposition',
              'attachment; filename="video-actualite-broadcast.mp4"'
            );

            const readStream = fs.createReadStream(outputPath);
            readStream.on('close', () => void cleanup());
            readStream.on('error', (err) => {
              console.error('[FFmpeg Transcode Stream Error]:', err);
              if (!res.headersSent) {
                res.statusCode = 500;
                res.end(
                  JSON.stringify({
                    success: false,
                    error: 'Erreur lors de l’envoi du MP4 vérifié.',
                  })
                );
              }
              void cleanup();
            });
            readStream.pipe(res);
          } catch (err: any) {
            console.error('[FFmpeg Handler Error]:', err);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: false,
                error: err?.message || 'Erreur lors du traitement du flux vidéo.',
              })
            );
            await cleanup();
          }
          return;
        }

        next();
      });
    },
  };
}
