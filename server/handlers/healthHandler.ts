import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { resolveOllamaBaseUrl } from '../lib/ollamaProcessManager.ts';
import { checkStudioAccessAuth } from '../security.ts';
import {
  getEdgeTtsCircuitStatus,
  getKokoroCircuitStatus,
  probeKokoroAvailability,
  resolveKokoroConfiguredUrl,
} from './ttsHandler.ts';
import { probePiperAvailability } from './piperTts.ts';

function resolveFfprobeExecutable(ffmpegPath: string): string {
  if (!ffmpegPath || ffmpegPath === 'ffmpeg') return 'ffprobe';
  const dir = path.dirname(ffmpegPath);
  if (!dir || dir === '.') return 'ffprobe';
  const ext = path.extname(ffmpegPath);
  return path.join(dir, `ffprobe${ext}`);
}

function checkBinaryAvailable(command: string, args: string[], timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { timeout: timeoutMs }, (err) => {
        resolve(!err);
      });
    } catch {
      resolve(false);
    }
  });
}

// Cache ffmpeg/ffprobe -version probes for 45 s: /api/ready is called
// unauthenticated (and by the Docker healthcheck), and must not spawn
// binaries on every request. Keyed by the resolved binary paths.
const HEALTH_BINARY_PROBE_TTL_MS = 45_000;
let cachedBinaryProbe: {
  ffmpegBin: string;
  ffprobeBin: string;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  checkedAt: number;
} | null = null;

async function getCachedBinaryAvailability(
  ffmpegBin: string,
  ffprobeBin: string
): Promise<{ ffmpegAvailable: boolean; ffprobeAvailable: boolean }> {
  const now = Date.now();
  if (
    cachedBinaryProbe &&
    cachedBinaryProbe.ffmpegBin === ffmpegBin &&
    cachedBinaryProbe.ffprobeBin === ffprobeBin &&
    now - cachedBinaryProbe.checkedAt < HEALTH_BINARY_PROBE_TTL_MS
  ) {
    return {
      ffmpegAvailable: cachedBinaryProbe.ffmpegAvailable,
      ffprobeAvailable: cachedBinaryProbe.ffprobeAvailable,
    };
  }
  const [ffmpegAvailable, ffprobeAvailable] = await Promise.all([
    checkBinaryAvailable(ffmpegBin, ['-version']),
    checkBinaryAvailable(ffprobeBin, ['-version']),
  ]);
  cachedBinaryProbe = { ffmpegBin, ffprobeBin, ffmpegAvailable, ffprobeAvailable, checkedAt: now };
  return { ffmpegAvailable, ffprobeAvailable };
}

function sanitizeUrlForStatus(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return 'invalid-url';
  }
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, statusCode: number, method: string, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

export async function handleHealthRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const url = new URL(req.url, 'http://127.0.0.1:3000');
  const method = req.method || 'GET';

  if (url.pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, method, { success: false, error: 'Méthode non autorisée.' });
      return true;
    }
    sendJson(res, 200, method, {
      ok: true,
      status: 'ok',
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
    return true;
  }

  if (url.pathname === '/api/ready') {
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, method, { success: false, error: 'Méthode non autorisée.' });
      return true;
    }

    const cwd = process.cwd();
    const distIndexExists = isNonEmptyFile(path.resolve(cwd, 'dist', 'index.html'));
    const distLogoExists = isNonEmptyFile(path.resolve(cwd, 'dist', 'brand-logo.svg'));
    const publicLogoExists = isNonEmptyFile(path.resolve(cwd, 'public', 'brand-logo.svg'));

    const ffmpegBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    const ffprobeBin = resolveFfprobeExecutable(ffmpegBin);

    const [{ ffmpegAvailable, ffprobeAvailable }, kokoro] = await Promise.all([
      getCachedBinaryAvailability(ffmpegBin, ffprobeBin),
      probeKokoroAvailability().catch(() => ({
        available: false,
        mode: 'none' as const,
        defaultVoice: 'ff_siwis' as const,
      })),
    ]);

    const edgeCircuit = getEdgeTtsCircuitStatus();
    const kokoroCircuit = getKokoroCircuitStatus();
    const distReady = distIndexExists && distLogoExists;
    const ready = distReady && ffmpegAvailable && ffprobeAvailable;
    const isAuthorized = checkStudioAccessAuth(req).ok;

    if (!isAuthorized) {
      sendJson(res, 200, method, {
        ok: ready,
        ready,
        status: ready ? 'ready' : 'degraded',
        timestamp: new Date().toISOString(),
      });
      return true;
    }

    const piper = probePiperAvailability();
    const kokoroConfigured =
      kokoro.mode !== 'none' ||
      Boolean(resolveKokoroConfiguredUrl() || process.env.KOKORO_PYTHON_PATH?.trim());

    sendJson(res, 200, method, {
      ok: true,
      ready,
      status: ready ? 'ready' : 'degraded',
      checks: {
        dist: {
          ready: distReady,
          indexHtml: distIndexExists,
          distBrandLogo: distLogoExists,
          publicBrandLogo: publicLogoExists,
        },
        ffmpeg: {
          available: ffmpegAvailable,
          ffprobeAvailable,
        },
        tts: {
          defaultProvider: piper.configured ? 'piper' : 'msedge-tts',
          edgeCircuitOpen: edgeCircuit.isOpen,
          piperConfigured: piper.configured,
          piperAvailable: piper.available,
          piperVoice: piper.voiceId,
          ...(piper.reason ? { piperReason: piper.reason } : {}),
          kokoroConfigured,
          kokoroMode: kokoro.mode,
          kokoroAvailable: Boolean(kokoro.available),
          kokoroCircuitOpen: kokoroCircuit.isOpen,
        },
        ollama: {
          baseUrl: sanitizeUrlForStatus(resolveOllamaBaseUrl()),
        },
        providers: {
          freeNewsApiConfigured: Boolean(process.env.FREENEWSAPI_KEY?.trim()),
          unsplashConfigured: Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim()),
          pixabayConfigured: Boolean(process.env.PIXABAY_API_KEY?.trim()),
          pexelsConfigured: Boolean(process.env.PEXELS_API_KEY?.trim()),
          europeanaConfigured: Boolean(process.env.EUROPEANA_API_KEY?.trim()),
          worldNewsConfigured: Boolean(process.env.WORLD_NEWS_API_KEY?.trim()),
          mediastackConfigured: Boolean(process.env.MEDIASTACK_API_KEY?.trim()),
          youtubeConfigured: Boolean(process.env.YOUTUBE_API_KEY?.trim()),
          dvidsConfigured: Boolean(process.env.DVIDS_API_KEY?.trim()),
          aiImageConfigured: Boolean(
            (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
              process.env.CLOUDFLARE_API_TOKEN?.trim()) ||
              (process.env.AZURE_MAI_API_KEY?.trim() &&
                process.env.AZURE_MAI_ENDPOINT?.trim()) ||
              process.env.POLLINATIONS_API_KEY?.trim() ||
              process.env.COMFYUI_BASE_URL?.trim() ||
              process.env.COMFYUI_URL?.trim()
          ),
          studioAuthEnabled: Boolean(process.env.STUDIO_ACCESS_TOKEN?.trim()),
        },
        providerStatuses: {
          freeNewsApi: {
            configured: Boolean(process.env.FREENEWSAPI_KEY?.trim()),
            status: process.env.FREENEWSAPI_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          worldNews: {
            configured: Boolean(process.env.WORLD_NEWS_API_KEY?.trim()),
            status: process.env.WORLD_NEWS_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          mediastack: {
            configured: Boolean(process.env.MEDIASTACK_API_KEY?.trim()),
            status: process.env.MEDIASTACK_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          youtube: {
            configured: Boolean(process.env.YOUTUBE_API_KEY?.trim()),
            status: process.env.YOUTUBE_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          pexels: {
            configured: Boolean(process.env.PEXELS_API_KEY?.trim()),
            status: process.env.PEXELS_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          unsplash: {
            configured: Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim()),
            status: process.env.UNSPLASH_ACCESS_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          pixabay: {
            configured: Boolean(process.env.PIXABAY_API_KEY?.trim()),
            status: process.env.PIXABAY_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          europeana: {
            configured: Boolean(process.env.EUROPEANA_API_KEY?.trim()),
            status: process.env.EUROPEANA_API_KEY?.trim() ? 'not_tested' : 'disabled',
          },
          nasa: { configured: true, status: 'not_tested' },
          openverse: { configured: true, status: 'not_tested' },
          wikimedia: { configured: true, status: 'not_tested' },
          ecb: { configured: true, status: 'not_tested' },
          dvids: {
            configured: Boolean(process.env.DVIDS_API_KEY?.trim()),
            implemented: false,
            status: 'disabled',
          },
          aiImage: {
            configured: Boolean(
              (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
                process.env.CLOUDFLARE_API_TOKEN?.trim()) ||
                (process.env.AZURE_MAI_API_KEY?.trim() &&
                  process.env.AZURE_MAI_ENDPOINT?.trim()) ||
                process.env.POLLINATIONS_API_KEY?.trim() ||
                process.env.COMFYUI_BASE_URL?.trim() ||
                process.env.COMFYUI_URL?.trim()
            ),
            status:
              (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
                process.env.CLOUDFLARE_API_TOKEN?.trim()) ||
              (process.env.AZURE_MAI_API_KEY?.trim() &&
                process.env.AZURE_MAI_ENDPOINT?.trim()) ||
              process.env.POLLINATIONS_API_KEY?.trim() ||
              process.env.COMFYUI_BASE_URL?.trim() ||
              process.env.COMFYUI_URL?.trim()
              ? 'not_tested'
              : 'disabled',
            providers: {
              cloudflare: Boolean(
                process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
                  process.env.CLOUDFLARE_API_TOKEN?.trim()
              ),
              azureMai: Boolean(
                process.env.AZURE_MAI_API_KEY?.trim() &&
                  process.env.AZURE_MAI_ENDPOINT?.trim()
              ),
              pollinations: Boolean(process.env.POLLINATIONS_API_KEY?.trim()),
              comfyui: Boolean(
                process.env.COMFYUI_BASE_URL?.trim() || process.env.COMFYUI_URL?.trim()
              ),
            },
          },
          ollama: {
            configured: true,
            status: 'not_tested',
          },
          edgeTts: {
            configured: true,
            status: edgeCircuit.isOpen ? 'unavailable' : 'not_tested',
          },
          piper: {
            configured: piper.configured,
            status: !piper.configured
              ? 'disabled'
              : piper.available
                ? 'available'
                : 'unavailable',
            ...(piper.voiceId ? { voice: piper.voiceId } : {}),
            ...(piper.reason ? { reason: piper.reason } : {}),
          },
          kokoro: {
            configured: kokoroConfigured,
            status: !kokoroConfigured
              ? 'disabled'
              : kokoro.available && !kokoroCircuit.isOpen
                ? 'available'
                : 'unavailable',
          },
        },
      },
      timestamp: new Date().toISOString(),
    });
    return true;
  }

  return false;
}
