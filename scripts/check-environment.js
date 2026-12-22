#!/usr/bin/env node

/**
 * AI News Studio — Diagnostic d'Environnement & Vérification Prérequis (Windows / Mac / Linux)
 */

import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';

const isWindows = process.platform === 'win32';

console.log('\n======================================================');
console.log('   AI NEWS STUDIO — DIAGNOSTIC ENVIRONNEMENT SYSTÈME  ');
console.log('======================================================\n');

console.log(`Système d'exploitation : ${os.type()} ${os.release()} (${os.arch()})`);
console.log(`Plateforme Node.js     : ${process.version} (Platform: ${process.platform})`);
console.log(`Répertoire de travail  : ${process.cwd()}\n`);

const checks = [];

// 1. Vérification Node.js Version
const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
if (nodeMajor >= 20) {
  checks.push({ name: 'Node.js Version (>= 20)', status: 'PASS', details: `v${process.versions.node}` });
} else {
  checks.push({ name: 'Node.js Version (>= 20)', status: 'WARN', details: `v${process.versions.node} détecté, 20+ recommandé` });
}

// 2. Détection de FFmpeg
const ffmpegBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
try {
  const ffmpegOutput = execFileSync(ffmpegBin, ['-version'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 3000,
    windowsHide: true,
  }).toString();
  const firstLine = ffmpegOutput.split(/\r?\n/)[0];
  checks.push({ name: 'FFmpeg (Moteur de rendu vidéo)', status: 'PASS', details: firstLine.slice(0, 50) });
} catch {
  checks.push({
    name: 'FFmpeg (Moteur de rendu vidéo)',
    status: isWindows ? 'WARN' : 'INFO',
    details: isWindows
      ? 'FFmpeg non trouvé dans PATH. (Sous Windows: winget install Gyan.FFmpeg ou choco install ffmpeg)'
      : 'FFmpeg non présent dans le PATH (optionnel pour la prévisualisation navigateur).'
  });
}

// 3. Détection d'Ollama Local
function checkOllama() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:11434/api/tags', { timeout: 2000 }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          const models = (parsed.models || []).map(m => m.name).join(', ');
          resolve({
            name: 'Ollama Serveur Local (Port 11434)',
            status: 'PASS',
            details: models ? `En ligne. Modèles installés: ${models}` : 'En ligne (aucun modèle listé)'
          });
        } catch {
          resolve({ name: 'Ollama Serveur Local (Port 11434)', status: 'PASS', details: 'En ligne' });
        }
      });
    });

    req.on('error', () => {
      resolve({
        name: 'Ollama Serveur Local (Port 11434)',
        status: 'INFO',
        details: 'Serveur Ollama éteint ou non joignable. Lancez "ollama serve" pour la Phase 4.'
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ name: 'Ollama Serveur Local (Port 11434)', status: 'INFO', details: 'Délai dépassé (timeout)' });
    });
  });
}

// 4. Diagnostic Synthèse Vocale (Edge TTS / Kokoro-82M)
function checkTtsConfig() {
  const kokoroUrl = (process.env.KOKORO_TTS_URL || process.env.KOKORO_BASE_URL || '').trim();
  const kokoroPython = (process.env.KOKORO_PYTHON_PATH || '').trim();
  if (kokoroUrl || kokoroPython) {
    return {
      name: 'Synthèse vocale (Edge TTS + Kokoro-82M)',
      status: 'PASS',
      details: `Edge TTS actif par défaut ; repli local Kokoro-82M configuré (${kokoroUrl ? 'HTTP' : 'Python'}).`,
    };
  }
  return {
    name: 'Synthèse vocale (Edge TTS + Kokoro-82M)',
    status: 'INFO',
    details: 'Edge TTS (msedge-tts) actif par défaut. Kokoro-82M local optionnel non configuré (KOKORO_TTS_URL / KOKORO_PYTHON_PATH).',
  };
}

// 5. Test Port 3000
function checkPort3000() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        resolve({ name: 'Port 3000 (Serveur Studio)', status: 'WARN', details: 'Le port 3000 est déjà occupé (par le studio ou un autre service)' });
      } else {
        resolve({ name: 'Port 3000 (Serveur Studio)', status: 'PASS', details: 'Libre et disponible' });
      }
    });
    server.once('listening', () => {
      server.close();
      resolve({ name: 'Port 3000 (Serveur Studio)', status: 'PASS', details: 'Libre et disponible' });
    });
    server.listen(3000, '0.0.0.0');
  });
}

async function run() {
  checks.push(checkTtsConfig());
  checks.push(await checkOllama());
  checks.push(await checkPort3000());

  console.log('Résultats des vérifications :\n');
  for (const c of checks) {
    const badge = c.status === 'PASS' ? '✅ [PASS]' : c.status === 'WARN' ? '⚠️  [WARN]' : 'ℹ️  [INFO]';
    console.log(`${badge} ${c.name}`);
    console.log(`   Détails: ${c.details}\n`);
  }

  console.log('------------------------------------------------------');
  console.log('Pour lancer AI News Studio :');
  console.log('   npm run dev              # ou npm run start:studio');
  if (isWindows) {
    console.log('   .\\scripts\\start-studio.ps1 # Lanceur PowerShell Windows');
  }
  console.log('======================================================\n');
}

run();
