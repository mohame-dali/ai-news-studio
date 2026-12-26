#!/usr/bin/env node

/**
 * AI News Studio — Contrôle qualité d'un export MP4 (mesure seule, zéro dépendance).
 *
 * Mesure un fichier MP4 déjà exporté avec les filtres FFmpeg intégrés et émet
 * un rapport JSON structuré. Ne modifie ni le fichier, ni la chaîne d'encodage,
 * ni les cibles audio du studio.
 *
 * Cibles (inchangées) : -14 LUFS intégrés (±1 LU), crête vraie ≤ -1 dBTP,
 * LRA 11 (rapportée, non bloquante), audio 48 kHz.
 *
 * Filtres utilisés (mesure seule, sortie `-f null -`) :
 *   ebur128 (peak=true), loudnorm (print_format=json, mesure seule),
 *   silencedetect, blackdetect, freezedetect.
 * Si un filtre est absent du build FFmpeg installé, la métrique est marquée
 * `UNAVAILABLE` au lieu de faire échouer le script.
 *
 * Sortie : JSON sur stdout ; résumé humain sur stderr.
 * Code de sortie : 0 = PASS (toutes les portes disponibles passent),
 *   1 = FAIL (au moins une porte échoue), 2 = usage / FFmpeg indisponible.
 *
 * Usage : node scripts/qa-export.mjs <fichier.mp4> [--max-silence-gap 1]
 *         [--max-black-sec 0.5] [--max-freeze-sec 0.5] [--ffmpeg <chemin>] [--quiet]
 * Chemin FFmpeg : --ffmpeg, sinon la variable FFMPEG_PATH, sinon `ffmpeg` du PATH.
 *
 * Contrat JSON compatible avec `broadcastCraftAudit.ts` : le tableau `directives`
 * reprend la forme `BroadcastCraftDirective` (category `realisation`,
 * severity `warning`, message en français) pour un branchement futur.
 * `broadcastCraftAudit.ts` n'est pas modifié par ce script.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// --- Cibles du studio (ne pas modifier sans décision explicite) ---
const TARGET_LUFS = -14;
const TARGET_LUFS_TOLERANCE = 1;
const TARGET_TRUE_PEAK_DBTP = -1;
const TARGET_LRA = 11;
const TARGET_SAMPLE_RATE = 48000;
const DEFAULT_MAX_SILENCE_GAP_SEC = 1.0;
const DEFAULT_MAX_BLACK_SEC = 0.5;
const DEFAULT_MAX_FREEZE_SEC = 0.5;
const PASS_TIMEOUT_MS = 300_000;
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

const FILTERS = ['ebur128', 'loudnorm', 'silencedetect', 'blackdetect', 'freezedetect'];

function printUsage() {
  process.stderr.write(
    'Usage : node scripts/qa-export.mjs <fichier.mp4> [--max-silence-gap 1] [--max-black-sec 0.5] [--max-freeze-sec 0.5] [--ffmpeg <chemin>] [--quiet]\n'
  );
}

function parseArgs(argv) {
  const opts = {
    file: null,
    maxSilenceGapSec: DEFAULT_MAX_SILENCE_GAP_SEC,
    maxBlackSec: DEFAULT_MAX_BLACK_SEC,
    maxFreezeSec: DEFAULT_MAX_FREEZE_SEC,
    ffmpegBin: (process.env.FFMPEG_PATH || '').trim() || 'ffmpeg',
    quiet: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--max-silence-gap') {
      opts.maxSilenceGapSec = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--max-black-sec') {
      opts.maxBlackSec = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--max-freeze-sec') {
      opts.maxFreezeSec = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--ffmpeg') {
      opts.ffmpegBin = argv[i + 1];
      i += 1;
    } else if (arg === '--quiet') {
      opts.quiet = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(2);
    } else if (!arg.startsWith('--') && opts.file === null) {
      opts.file = arg;
    } else {
      process.stderr.write(`Argument inconnu : ${arg}\n`);
      printUsage();
      process.exit(2);
    }
  }
  if (
    opts.file === null ||
    !Number.isFinite(opts.maxSilenceGapSec) ||
    !Number.isFinite(opts.maxBlackSec) ||
    !Number.isFinite(opts.maxFreezeSec)
  ) {
    printUsage();
    process.exit(2);
  }
  return opts;
}

function runChecked(bin, args, timeoutMs) {
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: MAX_BUFFER_BYTES,
  });
  if (res.error) {
    return { ok: false, stdout: '', stderr: '', error: res.error };
  }
  return { ok: res.status === 0, stdout: res.stdout || '', stderr: res.stderr || '', error: null };
}

function availableFilters(ffmpegBin) {
  const res = runChecked(ffmpegBin, ['-hide_banner', '-filters'], 30_000);
  if (!res.ok) return null;
  const out = res.stdout;
  const available = new Set();
  for (const filter of FILTERS) {
    if (new RegExp(`\\b${filter}\\b`).test(out)) available.add(filter);
  }
  return available;
}

function parseEbur128(stderr) {
  // Même expression que scripts/smoke-production.mjs (ne pas diverger).
  const lufsMatch = /Integrated loudness:\s*[\r\n]+\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i.exec(stderr);
  // La crête vraie est étiquetée dBTP ou dBFS selon la version de FFmpeg
  // (dBFS sur FFmpeg 9.1) ; la valeur est la même estimation de crête vraie.
  const peakMatch = /True peak:\s*[\r\n]+\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dB(?:TP|FS)/i.exec(stderr);
  const lraMatch = /Loudness range:\s*[\r\n]+\s*LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/i.exec(stderr);
  if (!lufsMatch) return null;
  return {
    integratedLufs: Number.parseFloat(lufsMatch[1]),
    truePeakDbtp: peakMatch ? Number.parseFloat(peakMatch[1]) : null,
    lra: lraMatch ? Number.parseFloat(lraMatch[1]) : null,
  };
}

function parseLoudnormJson(stderr) {
  const jsonMatch = /\{[\s\S]*\}/.exec(stderr);
  if (!jsonMatch) return null;
  try {
    const parsed = JSON.parse(jsonMatch[0]);
    if (parsed.input_i === undefined) return null;
    return {
      inputI: Number.parseFloat(parsed.input_i),
      inputTp: parsed.input_tp !== undefined ? Number.parseFloat(parsed.input_tp) : null,
      inputLra: parsed.input_lra !== undefined ? Number.parseFloat(parsed.input_lra) : null,
      inputThresh: parsed.input_thresh !== undefined ? Number.parseFloat(parsed.input_thresh) : null,
    };
  } catch {
    return null;
  }
}

function parseRangedEvents(stderr, startKey, endKey, durationKey) {
  const events = [];
  const startRe = new RegExp(`${startKey}:\\s*([\\d.]+)`, 'g');
  const endRe = new RegExp(`${endKey}:\\s*([\\d.]+)\\s*(?:\\|\\s*)?${durationKey}:\\s*([\\d.]+)`, 'g');
  const starts = [...stderr.matchAll(startRe)].map((m) => Number.parseFloat(m[1]));
  const ends = [...stderr.matchAll(endRe)].map((m) => ({
    end: Number.parseFloat(m[1]),
    duration: Number.parseFloat(m[2]),
  }));
  const count = Math.min(starts.length, ends.length);
  for (let i = 0; i < count; i += 1) {
    events.push({ startSec: starts[i], endSec: ends[i].end, durationSec: ends[i].duration });
  }
  return events;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const file = path.resolve(opts.file);

  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    process.stderr.write(`Fichier introuvable : ${opts.file}\n`);
    printUsage();
    process.exit(2);
  }

  const ffmpegBin = opts.ffmpegBin;
  const ffprobeBin =
    ffmpegBin === 'ffmpeg' ? 'ffprobe' : path.join(path.dirname(ffmpegBin), `ffprobe${path.extname(ffmpegBin)}`);

  const versionRes = runChecked(ffmpegBin, ['-version'], 10_000);
  if (!versionRes.ok) {
    process.stderr.write(`FFmpeg introuvable ou inutilisable : ${ffmpegBin}\n`);
    process.exit(2);
  }
  const ffmpegVersion = (versionRes.stdout.split(/\r?\n/)[0] || '').trim();

  const available = availableFilters(ffmpegBin);
  if (available === null) {
    process.stderr.write(`Impossible de lister les filtres FFmpeg (${ffmpegBin} -filters).\n`);
    process.exit(2);
  }

  // --- ffprobe : durée, flux, fréquence d'échantillonnage ---
  const probeRes = runChecked(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file],
    30_000
  );
  if (!probeRes.ok) {
    process.stderr.write(`ffprobe a échoué sur ${opts.file}\n`);
    process.exit(2);
  }
  let probe = null;
  try {
    probe = JSON.parse(probeRes.stdout);
  } catch {
    process.stderr.write(`Sortie ffprobe illisible pour ${opts.file}\n`);
    process.exit(2);
  }
  const durationSec = Number(probe.format?.duration);
  const streams = probe.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video') || null;
  const audioStream = streams.find((s) => s.codec_type === 'audio') || null;
  const audioSampleRate = audioStream?.sample_rate ? Number(audioStream.sample_rate) : null;

  const directives = [];
  const unavailable = [];
  const metrics = {};

  // --- ebur128 (mesure seule) ---
  if (!audioStream) {
    metrics.ebur128 = { status: 'UNAVAILABLE', reason: 'aucun flux audio' };
    unavailable.push('ebur128 (aucun flux audio)');
  } else if (!available.has('ebur128')) {
    metrics.ebur128 = { status: 'UNAVAILABLE', reason: 'filtre ebur128 absent du build FFmpeg' };
    unavailable.push('ebur128');
  } else {
    const res = runChecked(
      ffmpegBin,
      ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
      PASS_TIMEOUT_MS
    );
    const parsed = parseEbur128(res.stderr);
    if (!parsed) {
      metrics.ebur128 = { status: 'UNAVAILABLE', reason: 'sortie ebur128 illisible' };
      unavailable.push('ebur128 (sortie illisible)');
    } else {
      const lufsOk =
        Number.isFinite(parsed.integratedLufs) &&
        Math.abs(parsed.integratedLufs - TARGET_LUFS) <= TARGET_LUFS_TOLERANCE;
      const peakOk =
        parsed.truePeakDbtp === null || parsed.truePeakDbtp <= TARGET_TRUE_PEAK_DBTP;
      metrics.ebur128 = {
        status: 'ok',
        integratedLufs: parsed.integratedLufs,
        truePeakDbtp: parsed.truePeakDbtp,
        lra: parsed.lra,
        gate: lufsOk && peakOk ? 'pass' : 'fail',
      };
      if (!lufsOk) {
        directives.push({
          category: 'realisation',
          severity: 'warning',
          message: `Niveau intégré mesuré ${parsed.integratedLufs} LUFS, cible ${TARGET_LUFS} LUFS (±${TARGET_LUFS_TOLERANCE} LU).`,
        });
      }
      if (!peakOk) {
        directives.push({
          category: 'realisation',
          severity: 'warning',
          message: `Crête vraie mesurée ${parsed.truePeakDbtp} dBTP, plafond ${TARGET_TRUE_PEAK_DBTP} dBTP.`,
        });
      }
    }
  }

  // --- loudnorm (mesure seule, print_format=json ; sortie jetée) ---
  if (!audioStream) {
    metrics.loudnorm = { status: 'UNAVAILABLE', reason: 'aucun flux audio' };
    unavailable.push('loudnorm (aucun flux audio)');
  } else if (!available.has('loudnorm')) {
    metrics.loudnorm = { status: 'UNAVAILABLE', reason: 'filtre loudnorm absent du build FFmpeg' };
    unavailable.push('loudnorm');
  } else {
    const res = runChecked(
      ffmpegBin,
      [
        '-hide_banner',
        '-nostats',
        '-i',
        file,
        '-af',
        `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_TRUE_PEAK_DBTP}:LRA=${TARGET_LRA}:print_format=json`,
        '-f',
        'null',
        '-',
      ],
      PASS_TIMEOUT_MS
    );
    const parsed = parseLoudnormJson(res.stderr);
    if (!parsed) {
      metrics.loudnorm = { status: 'UNAVAILABLE', reason: 'sortie loudnorm illisible' };
      unavailable.push('loudnorm (sortie illisible)');
    } else {
      const lufsOk = Math.abs(parsed.inputI - TARGET_LUFS) <= TARGET_LUFS_TOLERANCE;
      const peakOk = parsed.inputTp === null || parsed.inputTp <= TARGET_TRUE_PEAK_DBTP;
      metrics.loudnorm = {
        status: 'ok',
        inputI: parsed.inputI,
        inputTp: parsed.inputTp,
        inputLra: parsed.inputLra,
        inputThresh: parsed.inputThresh,
        gate: lufsOk && peakOk ? 'pass' : 'fail',
      };
      if (!lufsOk || !peakOk) {
        directives.push({
          category: 'realisation',
          severity: 'warning',
          message: `Mesure loudnorm : ${parsed.inputI} LUFS / crête ${parsed.inputTp} dBTP, cible ${TARGET_LUFS} LUFS / ${TARGET_TRUE_PEAK_DBTP} dBTP.`,
        });
      }
    }
  }

  // --- silencedetect (gaps intérieurs uniquement ; début/fin tolérés) ---
  if (!audioStream) {
    metrics.silence = { status: 'UNAVAILABLE', reason: 'aucun flux audio' };
    unavailable.push('silencedetect (aucun flux audio)');
  } else if (!available.has('silencedetect')) {
    metrics.silence = { status: 'UNAVAILABLE', reason: 'filtre silencedetect absent du build FFmpeg' };
    unavailable.push('silencedetect');
  } else {
    const res = runChecked(
      ffmpegBin,
      ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-50dB:d=1', '-f', 'null', '-'],
      PASS_TIMEOUT_MS
    );
    const gaps = parseRangedEvents(res.stderr, 'silence_start', 'silence_end', 'silence_duration');
    const interior = gaps.filter(
      (g) => g.startSec > 0.5 && Number.isFinite(durationSec) && g.endSec < durationSec - 0.5
    );
    const longestInterior = interior.reduce((max, g) => Math.max(max, g.durationSec), 0);
    const gate = longestInterior <= opts.maxSilenceGapSec ? 'pass' : 'fail';
    metrics.silence = {
      status: 'ok',
      gaps,
      longestInteriorGapSec: longestInterior,
      maxAllowedGapSec: opts.maxSilenceGapSec,
      gate,
    };
    if (gate === 'fail') {
      directives.push({
        category: 'realisation',
        severity: 'warning',
        message: `Silence intérieur de ${longestInterior.toFixed(2)} s détecté (plafond ${opts.maxSilenceGapSec} s) dans la voix off.`,
      });
    }
  }

  // --- blackdetect ---
  if (!videoStream) {
    metrics.black = { status: 'UNAVAILABLE', reason: 'aucun flux vidéo' };
    unavailable.push('blackdetect (aucun flux vidéo)');
  } else if (!available.has('blackdetect')) {
    metrics.black = { status: 'UNAVAILABLE', reason: 'filtre blackdetect absent du build FFmpeg' };
    unavailable.push('blackdetect');
  } else {
    const res = runChecked(
      ffmpegBin,
      ['-hide_banner', '-nostats', '-i', file, '-vf', 'blackdetect=d=0.5:pix_th=0.10', '-f', 'null', '-'],
      PASS_TIMEOUT_MS
    );
    const segments = parseRangedEvents(res.stderr, 'black_start', 'black_end', 'black_duration');
    const longest = segments.reduce((max, s) => Math.max(max, s.durationSec), 0);
    const gate = longest <= opts.maxBlackSec ? 'pass' : 'fail';
    metrics.black = { status: 'ok', segments, longestSec: longest, maxAllowedSec: opts.maxBlackSec, gate };
    if (gate === 'fail') {
      directives.push({
        category: 'realisation',
        severity: 'warning',
        message: `Image noire de ${longest.toFixed(2)} s détectée (plafond ${opts.maxBlackSec} s).`,
      });
    }
  }

  // --- freezedetect (sémantique du seuil à confirmer sur le build 8.1.1 ; voir rapport) ---
  if (!videoStream) {
    metrics.freeze = { status: 'UNAVAILABLE', reason: 'aucun flux vidéo' };
    unavailable.push('freezedetect (aucun flux vidéo)');
  } else if (!available.has('freezedetect')) {
    metrics.freeze = { status: 'UNAVAILABLE', reason: 'filtre freezedetect absent du build FFmpeg' };
    unavailable.push('freezedetect');
  } else {
    const res = runChecked(
      ffmpegBin,
      ['-hide_banner', '-nostats', '-i', file, '-vf', 'freezedetect=n=0.001:d=0.5', '-f', 'null', '-'],
      PASS_TIMEOUT_MS
    );
    const segments = parseRangedEvents(res.stderr, 'freeze_start', 'freeze_end', 'freeze_duration');
    const longest = segments.reduce((max, s) => Math.max(max, s.durationSec), 0);
    const gate = longest <= opts.maxFreezeSec ? 'pass' : 'fail';
    metrics.freeze = { status: 'ok', segments, longestSec: longest, maxAllowedSec: opts.maxFreezeSec, gate };
    if (gate === 'fail') {
      directives.push({
        category: 'realisation',
        severity: 'warning',
        message: `Image figée de ${longest.toFixed(2)} s détectée (plafond ${opts.maxFreezeSec} s).`,
      });
    }
  }

  // --- Fréquence d'échantillonnage (avertissement, non bloquant) ---
  if (audioStream && audioSampleRate !== null && audioSampleRate !== TARGET_SAMPLE_RATE) {
    directives.push({
      category: 'realisation',
      severity: 'warning',
      message: `Fréquence d'échantillonnage audio ${audioSampleRate} Hz, cible ${TARGET_SAMPLE_RATE} Hz.`,
    });
  }

  const failedGates = Object.values(metrics).filter((m) => m.gate === 'fail').length;
  const verdict = failedGates === 0 ? 'PASS' : 'FAIL';

  const report = {
    tool: 'qa-export',
    version: 1,
    file,
    ffmpeg: ffmpegVersion,
    durationSec: Number.isFinite(durationSec) ? durationSec : null,
    streams: {
      video: videoStream
        ? { codec: videoStream.codec_name, width: videoStream.width, height: videoStream.height, fps: videoStream.r_frame_rate }
        : null,
      audio: audioStream
        ? { codec: audioStream.codec_name, sampleRateHz: audioSampleRate, channels: audioStream.channels }
        : null,
    },
    targets: {
      integratedLufs: TARGET_LUFS,
      integratedLufsTolerance: TARGET_LUFS_TOLERANCE,
      truePeakDbtp: TARGET_TRUE_PEAK_DBTP,
      lra: TARGET_LRA,
      sampleRateHz: TARGET_SAMPLE_RATE,
      maxSilenceGapSec: opts.maxSilenceGapSec,
      maxBlackSec: opts.maxBlackSec,
      maxFreezeSec: opts.maxFreezeSec,
    },
    metrics,
    directives,
    unavailable,
    verdict,
  };

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!opts.quiet) {
    const ebur = metrics.ebur128?.integratedLufs;
    process.stderr.write(
      `[qa-export] ${verdict} — ${path.basename(file)}` +
        (typeof ebur === 'number' ? ` — ${ebur} LUFS` : '') +
        (unavailable.length > 0 ? ` — indisponible : ${unavailable.join(', ')}` : '') +
        '\n'
    );
  }
  process.exit(verdict === 'PASS' ? 0 : 1);
}

main();
