#!/usr/bin/env node

/**
 * AI News Studio — Zero-Dependency Production Smoke Test
 *
 * Uses Node.js built-ins + workspace server modules only.
 * Default mode is 100% offline-safe (dist/ assets, FFmpeg 3s sidechain+loudnorm+ebur128,
 * ephemeral production HTTP server, and local SSRF downgrade guard checks).
 * Pass `--live` to additionally probe Ollama, Edge TTS TCP 443 / Kokoro, and FreeNewsApi.io (<= 1 call).
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import { createAppServer } from '../server.ts';
import { loadEnvFiles } from '../server/env.ts';
import { probeKokoroAvailability } from '../server/handlers/ttsHandler.ts';
import { resolveOllamaBaseUrl } from '../server/lib/ollamaProcessManager.ts';
import { fetchWithValidatedRedirects, SafeFetchError } from '../server/safeFetch.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const LIVE_MODE = process.argv.includes('--live');

const SENSITIVE_ENV_NAMES = [
  'FREENEWSAPI_KEY',
  'STUDIO_ACCESS_TOKEN',
  'EXPORT_AUTH_SECRET',
  'UNSPLASH_ACCESS_KEY',
  'PIXABAY_API_KEY',
  'PEXELS_API_KEY',
  'EUROPEANA_API_KEY',
  'WORLDNEWS_API_KEY',
  'MEDIASTACK_API_KEY',
  'GEMINI_API_KEY',
  'NASA_API_KEY',
];

function resolveFfmpegBinaries() {
  const ffmpegBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  if (!ffmpegBin || ffmpegBin === 'ffmpeg') {
    return { ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe' };
  }
  const dir = path.dirname(ffmpegBin);
  if (!dir || dir === '.') {
    return { ffmpegBin, ffprobeBin: 'ffprobe' };
  }
  const ext = path.extname(ffmpegBin);
  return {
    ffmpegBin,
    ffprobeBin: path.join(dir, `ffprobe${ext}`),
  };
}

function assertNonEmptyFile(relPath) {
  const abs = path.resolve(ROOT, relPath);
  assert.ok(fs.existsSync(abs), `Missing required file: ${relPath}`);
  const stat = fs.statSync(abs);
  assert.ok(stat.isFile() && stat.size > 0, `Expected non-empty file: ${relPath}`);
  return stat.size;
}

function assertNoSecretsInText(label, text) {
  for (const name of SENSITIVE_ENV_NAMES) {
    const val = process.env[name]?.trim();
    if (val && val.length >= 6 && text.includes(val)) {
      throw new Error(`Security violation: ${label} exposed secret env var ${name}`);
    }
  }
}

function runCommandChecked(command, args, timeoutMs = 30_000) {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    const stderrTail = (res.stderr || '').slice(-1000);
    throw new Error(`Command failed (${command} exited ${res.status}): ${stderrTail}`);
  }
  return res;
}

function httpRequestLocal(baseUrl, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      `${baseUrl}${reqPath}`,
      { headers, timeout: 8000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP GET ${reqPath} timed out`));
    });
  });
}

function checkTcpReachable(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - start, detail });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true, 'TCP connected'));
    socket.once('timeout', () => finish(false, `TCP timeout after ${timeoutMs}ms`));
    socket.once('error', (err) => finish(false, err.message));
  });
}

function checkHttpJsonOptional(targetUrl, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      resolve({ ok: false, status: 0, error: 'Invalid URL' });
      return;
    }
    const req = http.get(
      parsed,
      { timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({
              ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
              status: res.statusCode || 0,
              data: JSON.parse(text),
            });
          } catch {
            resolve({
              ok: false,
              status: res.statusCode || 0,
              error: 'Non-JSON response',
            });
          }
        });
      }
    );
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: `Timeout after ${timeoutMs}ms` });
    });
  });
}

async function main() {
  loadEnvFiles(ROOT);

  console.log('======================================================');
  console.log(` AI NEWS STUDIO — PRODUCTION SMOKE (${LIVE_MODE ? 'LIVE' : 'OFFLINE'})`);
  console.log('======================================================');

  // 1. Verify built artifacts and brand logo assets
  const indexBytes = assertNonEmptyFile('dist/index.html');
  const publicLogoBytes = assertNonEmptyFile('public/brand-logo.svg');
  const distLogoBytes = assertNonEmptyFile('dist/brand-logo.svg');
  console.log(
    `[PASS] 1. Build & Brand Assets: dist/index.html (${indexBytes} B), public/brand-logo.svg (${publicLogoBytes} B), dist/brand-logo.svg (${distLogoBytes} B)`
  );

  // 2. Verify FFmpeg / FFprobe binaries, filters, and encoders
  const { ffmpegBin, ffprobeBin } = resolveFfmpegBinaries();
  const ffmpegVer = execFileSync(ffmpegBin, ['-version'], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  }).split(/\r?\n/)[0];
  execFileSync(ffprobeBin, ['-version'], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });

  const filtersOut = runCommandChecked(ffmpegBin, ['-hide_banner', '-filters'], 5000).stdout;
  for (const requiredFilter of ['sidechaincompress', 'loudnorm', 'ebur128']) {
    assert.ok(
      new RegExp(`\\b${requiredFilter}\\b`).test(filtersOut),
      `Missing required FFmpeg filter: ${requiredFilter}`
    );
  }

  const encodersOut = runCommandChecked(ffmpegBin, ['-hide_banner', '-encoders'], 5000).stdout;
  for (const requiredEncoder of ['libx264', 'aac']) {
    assert.ok(
      new RegExp(`\\b${requiredEncoder}\\b`).test(encodersOut),
      `Missing required FFmpeg encoder: ${requiredEncoder}`
    );
  }
  console.log(
    `[PASS] 2. FFmpeg & FFprobe Ready: ${ffmpegVer.trim()} (filters: sidechaincompress, loudnorm, ebur128; encoders: libx264, aac)`
  );

  // 3. Synthetic 3s FFmpeg transcode + ffprobe + ebur128 loudness check + temp cleanup
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainews-transcode-smoke-'));
  const outputMp4 = path.join(tempDir, 'smoke-output.mp4');
  let measuredLufs = NaN;
  let probedDuration = NaN;
  let cleanupConfirmed = false;

  try {
    runCommandChecked(
      ffmpegBin,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=#0f172a:s=320x180:d=3:r=25',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100:duration=3',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=220:sample_rate=44100:duration=3',
        '-filter_complex',
        '[1:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=0.35,asplit=2[narr_mix][narr_sc];[2:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=0.14[bed];[bed][narr_sc]sidechaincompress=threshold=0.02:ratio=6:attack=25:release=350:makeup=1:level_sc=1[bed_ducked];[narr_mix][bed_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]',
        '-map',
        '0:v',
        '-map',
        '[aout]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-t',
        '3',
        outputMp4,
      ],
      30_000
    );

    assert.ok(fs.existsSync(outputMp4) && fs.statSync(outputMp4).size > 0, 'Smoke MP4 not written');

    const probeJson = JSON.parse(
      runCommandChecked(
        ffprobeBin,
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outputMp4],
        10_000
      ).stdout
    );

    const hasVideo = (probeJson.streams || []).some(
      (s) => s.codec_type === 'video' && s.codec_name === 'h264'
    );
    const hasAudio = (probeJson.streams || []).some(
      (s) => s.codec_type === 'audio' && s.codec_name === 'aac'
    );
    assert.ok(hasVideo, 'Expected H.264 video stream in smoke MP4');
    assert.ok(hasAudio, 'Expected AAC audio stream in smoke MP4');

    probedDuration = Number(probeJson.format?.duration);
    assert.ok(
      Number.isFinite(probedDuration) && probedDuration >= 2.7 && probedDuration <= 3.3,
      `Expected ~3s smoke MP4 duration, got ${probedDuration}`
    );

    const eburRes = runCommandChecked(
      ffmpegBin,
      ['-hide_banner', '-i', outputMp4, '-af', 'ebur128', '-f', 'null', '-'],
      10_000
    );
    const lufsMatch = /Integrated loudness:\s*[\r\n]+\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i.exec(
      eburRes.stderr || ''
    );
    assert.ok(lufsMatch, 'Unable to parse Integrated loudness from ebur128 output');
    measuredLufs = Number.parseFloat(lufsMatch[1]);
    assert.ok(
      Number.isFinite(measuredLufs) && measuredLufs >= -17 && measuredLufs <= -11,
      `Measured loudness ${measuredLufs} LUFS out of target range [-17, -11]`
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    cleanupConfirmed = !fs.existsSync(tempDir);
  }

  assert.ok(cleanupConfirmed, `Failed to clean up temp smoke directory: ${tempDir}`);
  console.log(
    `[PASS] 3. Synthetic 3s FFmpeg Transcode & Cleanup: duration=${probedDuration.toFixed(2)}s, integratedLoudness=${measuredLufs.toFixed(1)} LUFS (target -14 LUFS), tempCleanup=removed`
  );

  // 4. Local SSRF & HTTPS->HTTP Redirect Downgrade Guard Probes (strictly offline)
  const publicDnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  await assert.rejects(
    fetchWithValidatedRedirects('https://news.example.com/start', {
      allowedHosts: ['news.example.com'],
      lookupImpl: publicDnsLookup,
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://news.example.com/downgraded' },
        }),
    }),
    (err) => err instanceof SafeFetchError && err.code === 'HTTPS_DOWNGRADE_BLOCKED'
  );

  await assert.rejects(
    fetchWithValidatedRedirects('https://news.example.com/start', {
      allowedHosts: ['news.example.com'],
      lookupImpl: publicDnsLookup,
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example.com/open-redirect' },
        }),
    }),
    (err) => err instanceof SafeFetchError && err.code === 'HOST_NOT_ALLOWLISTED'
  );

  await assert.rejects(
    fetchWithValidatedRedirects('https://news.example.com/start', {
      lookupImpl: publicDnsLookup,
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:8080/internal' },
        }),
    }),
    (err) => err instanceof SafeFetchError && err.code === 'HTTPS_DOWNGRADE_BLOCKED'
  );
  console.log(
    '[PASS] 4. Offline SSRF & Redirect Downgrade Guard: blocked HTTPS->HTTP downgrade, open-redirect host, and loopback target'
  );

  // 5. Boot production server on ephemeral localhost port & verify HTTP/SPA routes
  const server = createAppServer({ cwd: ROOT });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  const studioToken = process.env.STUDIO_ACCESS_TOKEN?.trim();
  const authHeaders = studioToken ? { Authorization: `Bearer ${studioToken}` } : {};

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object', 'Failed to bind ephemeral server port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await httpRequestLocal(baseUrl, '/api/health');
    assert.equal(healthRes.status, 200, `GET /api/health returned ${healthRes.status}`);
    const healthJson = JSON.parse(healthRes.body);
    assert.equal(healthJson.ok, true);

    const readyRes = await httpRequestLocal(baseUrl, '/api/ready');
    assert.equal(readyRes.status, 200, `GET /api/ready returned ${readyRes.status}`);
    assertNoSecretsInText('GET /api/ready', readyRes.body);
    const readyJson = JSON.parse(readyRes.body);
    assert.equal(readyJson.ok, true);
    assert.equal(readyJson.ready, true, `GET /api/ready reported degraded: ${readyRes.body}`);
    console.log(`[PASS] 5a. GET /api/health (200) & GET /api/ready (200): ${JSON.stringify(readyJson)}`);

    const logoRes = await httpRequestLocal(baseUrl, '/brand-logo.svg');
    assert.equal(logoRes.status, 200, `GET /brand-logo.svg returned ${logoRes.status}`);
    assert.match(String(logoRes.headers['content-type'] || ''), /image\/svg\+xml/);
    assert.match(logoRes.body, /<svg\b/i);

    const rootRes = await httpRequestLocal(baseUrl, '/');
    assert.equal(rootRes.status, 200, `GET / returned ${rootRes.status}`);
    assert.match(String(rootRes.headers['content-type'] || ''), /text\/html/);
    assert.ok(rootRes.body.includes('<div id="root"></div>'), 'GET / missing React root shell');

    const uiLabRes = await httpRequestLocal(baseUrl, '/ui-lab');
    assert.equal(uiLabRes.status, 200, `GET /ui-lab returned ${uiLabRes.status}`);
    assert.match(String(uiLabRes.headers['content-type'] || ''), /text\/html/);
    assert.ok(
      uiLabRes.body.includes('<div id="root"></div>'),
      'GET /ui-lab SPA fallback missing React root shell'
    );

    const ssrfProbeRes = await httpRequestLocal(
      baseUrl,
      `/api/scrape-url?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`,
      authHeaders
    );
    assert.equal(
      ssrfProbeRes.status,
      403,
      `Expected 403 SSRF block on /api/scrape-url, got ${ssrfProbeRes.status}`
    );

    console.log(
      '[PASS] 5b. Production Server Static & SPA Routes: /brand-logo.svg (200 SVG), / (200), /ui-lab (200), /api/scrape-url metadata SSRF blocked (403)'
    );

    // 6. Optional --live external & local runtime connectivity checks
    if (LIVE_MODE) {
      console.log('--- LIVE CONNECTIVITY CHECKS (--live) ---');
      const ollamaBase = resolveOllamaBaseUrl();
      const ollamaRes = await checkHttpJsonOptional(`${ollamaBase}/api/tags`, 2500);
      if (ollamaRes.ok) {
        const models = Array.isArray(ollamaRes.data?.models)
          ? ollamaRes.data.models.map((m) => m?.name).filter(Boolean)
          : [];
        console.log(
          `[LIVE PASS] Ollama (${ollamaBase}): reachable, models=${models.length > 0 ? models.join(', ') : 'none'}`
        );
      } else {
        console.log(
          `[LIVE INFO] Ollama (${ollamaBase}): unreachable (${ollamaRes.error || `HTTP ${ollamaRes.status}`})`
        );
      }

      const [edgeTcp, kokoro] = await Promise.all([
        checkTcpReachable('speech.platform.bing.com', 443, 2500),
        probeKokoroAvailability().catch(() => ({
          available: false,
          mode: 'none',
          defaultVoice: 'ff_siwis',
        })),
      ]);
      const kokoroConfigured =
        kokoro.mode !== 'none' ||
        Boolean(
          process.env.KOKORO_TTS_URL?.trim() ||
            process.env.KOKORO_BASE_URL?.trim() ||
            process.env.KOKORO_PYTHON_PATH?.trim()
        );
      console.log(
        `[LIVE ${edgeTcp.ok ? 'PASS' : 'INFO'}] Edge TTS TCP 443: ${edgeTcp.ok ? `reachable (${edgeTcp.latencyMs}ms)` : edgeTcp.detail} | Kokoro-82M: configured=${kokoroConfigured}, mode=${kokoro.mode}, available=${Boolean(kokoro.available)}`
      );

      if (process.env.FREENEWSAPI_KEY?.trim()) {
        const newsRes = await httpRequestLocal(
          baseUrl,
          '/api/news/search?in_title=France&limit=3',
          authHeaders
        );
        assertNoSecretsInText('GET /api/news/search', newsRes.body);
        assert.equal(newsRes.status, 200, `Live FreeNewsApi check returned HTTP ${newsRes.status}`);
        const newsJson = JSON.parse(newsRes.body);
        const items = Array.isArray(newsJson.items) ? newsJson.items : [];
        for (const item of items) {
          assert.equal(
            item?.thumbnail ?? undefined,
            undefined,
            'FreeNewsApi item leaked unverified publisher thumbnail'
          );
          assert.equal(
            item?.image ?? undefined,
            undefined,
            'FreeNewsApi item leaked unverified publisher image'
          );
        }
        console.log(
          `[LIVE PASS] FreeNewsApi.io (1 search call with in_title): returned=${items.length}, unverifiedThumbnails=0`
        );
      } else {
        console.log('[LIVE INFO] FreeNewsApi.io: FREENEWSAPI_KEY unset (skipped live search call)');
      }
    }
  } finally {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
  }

  console.log('======================================================');
  console.log(' PRODUCTION SMOKE PASSED (ALL CHECKS GREEN)');
  console.log('======================================================');
}

main().catch((err) => {
  console.error('[SMOKE FAIL]', err instanceof Error ? err.stack || err.message : String(err));
  process.exitCode = 1;
});
