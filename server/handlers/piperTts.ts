import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadEnvFiles } from '../env.ts';

export const MAX_PIPER_WAV_BYTES = 25 * 1024 * 1024;
export const PIPER_DEFAULT_TIMEOUT_MS = 60_000;
export const PIPER_KILL_GRACE_MS = 1_500;
export const PIPER_STDERR_TAIL_MAX_CHARS = 500;
export const PIPER_WINDOWS_SHELL_METACHAR_RE = /["&|<>^%\r\n]/;

export type PiperErrorCode =
  | 'PIPER_INVALID_PYTHON'
  | 'PIPER_MODEL_MISSING'
  | 'PIPER_MODEL_INVALID'
  | 'PIPER_TIMEOUT'
  | 'PIPER_SPAWN_ERROR'
  | 'PIPER_PROCESS_FAILED'
  | 'PIPER_OUTPUT_EMPTY'
  | 'PIPER_OUTPUT_TOO_LARGE'
  | 'PIPER_INVALID_WAV';

export class PiperTtsError extends Error {
  readonly code: PiperErrorCode;
  readonly statusCode: number;

  constructor(code: PiperErrorCode, message: string, statusCode = 503) {
    super(message);
    this.name = 'PiperTtsError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface PiperEnvConfig {
  modelPath?: string;
  pythonPath: string;
}

export interface PiperAvailability {
  configured: boolean;
  available: boolean;
  voiceId: string | null;
  reason?: string;
}

export interface PiperSpawnResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

export type PiperSpawnFn = (
  command: string,
  args: string[],
  options: {
    stdio: ['pipe', 'ignore', 'pipe'];
    shell: false;
    windowsHide: boolean;
  }
) => ChildProcess;

export type PiperRunnerFn = (params: {
  pythonPath: string;
  modelPath: string;
  text: string;
  outWavPath: string;
  timeoutMs: number;
  killGraceMs: number;
}) => Promise<void>;

export function getPiperEnvConfig(env: NodeJS.ProcessEnv = process.env): PiperEnvConfig {
  if (env === process.env) {
    loadEnvFiles();
  }
  const modelPath = env.PIPER_MODEL?.trim() || undefined;
  const pythonPath = env.PIPER_PYTHON?.trim() || 'python';
  return { modelPath, pythonPath };
}

export function getPiperModelVoiceId(modelPath: string): string {
  const base = path.basename(modelPath.trim(), '.onnx').trim();
  return base || 'piper-local';
}

/**
 * Rejects Windows cmd/batch metacharacters while permitting standard Windows
 * executable paths (drive letters, backslashes, spaces, dots, hyphens).
 */
export function validatePiperPythonPath(rawPython: string): string {
  const pythonPath = rawPython.trim();
  if (!pythonPath) {
    throw new PiperTtsError(
      'PIPER_INVALID_PYTHON',
      'Chemin PIPER_PYTHON vide. Indiquez un exécutable Python valide (ex. python ou C:\\Python312\\python.exe).'
    );
  }
  if (PIPER_WINDOWS_SHELL_METACHAR_RE.test(pythonPath) || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(pythonPath)) {
    throw new PiperTtsError(
      'PIPER_INVALID_PYTHON',
      'Chemin PIPER_PYTHON invalide : les caractères spéciaux shell Windows (&, |, <, >, ^, %, ", retours ligne) sont interdits.'
    );
  }
  return pythonPath;
}

/**
 * Verifies that PIPER_MODEL points to an existing, readable, non-empty regular file.
 */
export function validatePiperModelFile(modelPath: string): string {
  const trimmed = modelPath.trim();
  if (!trimmed) {
    throw new PiperTtsError(
      'PIPER_MODEL_MISSING',
      'Variable PIPER_MODEL vide. Configurez le chemin complet vers votre fichier modèle .onnx.'
    );
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(trimmed);
  } catch {
    throw new PiperTtsError(
      'PIPER_MODEL_MISSING',
      `Modèle Piper introuvable : vérifiez que le fichier configuré dans PIPER_MODEL (${getPiperModelVoiceId(trimmed)}) existe.`
    );
  }
  if (!stat.isFile()) {
    throw new PiperTtsError(
      'PIPER_MODEL_INVALID',
      `Le chemin PIPER_MODEL ne désigne pas un fichier régulier (${getPiperModelVoiceId(trimmed)}).`
    );
  }
  if (stat.size <= 0) {
    throw new PiperTtsError(
      'PIPER_MODEL_INVALID',
      `Le modèle Piper (${getPiperModelVoiceId(trimmed)}) est vide (0 octet).`
    );
  }
  try {
    fs.accessSync(trimmed, fs.constants.R_OK);
  } catch {
    throw new PiperTtsError(
      'PIPER_MODEL_MISSING',
      `Le modèle Piper (${getPiperModelVoiceId(trimmed)}) n'est pas lisible par le serveur. Vérifiez les permissions du fichier.`
    );
  }
  return trimmed;
}

export function isValidRiffWaveBuffer(buf: Buffer | Uint8Array): boolean {
  if (!buf || buf.byteLength < 44) return false;
  const bytes = Buffer.isBuffer(buf)
    ? buf
    : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  return (
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

/**
 * Lightweight readiness probe for `/api/ready`, `/api/tts/health`, and `/api/tts/voices`.
 * Does not leak full local filesystem paths; only exposes the basename voice identifier.
 */
export function probePiperAvailability(env: NodeJS.ProcessEnv = process.env): PiperAvailability {
  const { modelPath, pythonPath } = getPiperEnvConfig(env);
  if (!modelPath) {
    return { configured: false, available: false, voiceId: null };
  }
  const voiceId = getPiperModelVoiceId(modelPath);
  try {
    validatePiperPythonPath(pythonPath);
    validatePiperModelFile(modelPath);
    return { configured: true, available: true, voiceId };
  } catch (err) {
    const reason =
      err instanceof PiperTtsError
        ? err.code
        : 'PIPER_UNAVAILABLE';
    return { configured: true, available: false, voiceId, reason };
  }
}

export function runPiperSubprocess(params: {
  pythonPath: string;
  modelPath: string;
  text: string;
  outWavPath: string;
  timeoutMs: number;
  killGraceMs: number;
  spawnImpl?: PiperSpawnFn;
}): Promise<void> {
  const { pythonPath, modelPath, text, outWavPath, timeoutMs, killGraceMs } = params;
  const spawnFn: PiperSpawnFn = params.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));

  // Text is NEVER passed as a CLI argument; it travels strictly over UTF-8 stdin.
  const args = ['-m', 'piper', '--model', modelPath, '--output_file', outWavPath];

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let stderrTail = '';
    let timeoutHandle: NodeJS.Timeout | undefined;
    let killHandle: NodeJS.Timeout | undefined;

    const clearTimers = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (killHandle) {
        clearTimeout(killHandle);
        killHandle = undefined;
      }
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    let child: ChildProcess;
    try {
      child = spawnFn(pythonPath, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish(
        new PiperTtsError(
          'PIPER_SPAWN_ERROR',
          `Impossible de démarrer Piper TTS (${msg}). Vérifiez PIPER_PYTHON et l'installation du module Python piper.`
        )
      );
      return;
    }

    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // Process may have already exited
        }
        killHandle = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process may have already exited
          }
        }, Math.max(50, killGraceMs));
      }, timeoutMs);
    }

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrTail = (stderrTail + str).slice(-PIPER_STDERR_TAIL_MAX_CHARS);
    });

    child.on('error', (err) => {
      finish(
        new PiperTtsError(
          'PIPER_SPAWN_ERROR',
          `Échec du lancement de Piper TTS (${err.message}). Vérifiez PIPER_PYTHON.`
        )
      );
    });

    child.on('close', (code, signal) => {
      if (timedOut) {
        finish(
          new PiperTtsError(
            'PIPER_TIMEOUT',
            `Piper TTS a dépassé le délai maximal (${Math.round(timeoutMs / 1000)} s) et a été interrompu.`,
            504
          )
        );
        return;
      }
      if (code !== 0) {
        const detail = stderrTail.trim()
          ? ` (${stderrTail.trim().slice(0, 220)})`
          : signal
            ? ` (signal ${signal})`
            : ` (code ${code ?? 'inconnu'})`;
        finish(
          new PiperTtsError(
            'PIPER_PROCESS_FAILED',
            `Piper TTS a échoué lors de la synthèse${detail}.`
          )
        );
        return;
      }
      finish();
    });

    // Write narration strictly via UTF-8 stdin and swallow EPIPE if Python exits early.
    if (child.stdin) {
      child.stdin.on('error', () => {
        // Handled by 'close' / 'error' on child process
      });
      child.stdin.end(text, 'utf8');
    } else {
      finish(
        new PiperTtsError(
          'PIPER_SPAWN_ERROR',
          'Flux stdin indisponible pour transmettre le texte à Piper TTS.'
        )
      );
    }
  });
}

export interface SynthesizePiperWavResult {
  wavBuffer: Buffer;
  voiceId: string;
}

/**
 * Synthesizes French narration into a validated RIFF/WAVE buffer via local Piper CLI.
 * Guarantees temp directory removal on every success, failure, and timeout path.
 */
export async function synthesizeWithPiperWav(options: {
  text: string;
  modelPath: string;
  pythonPath: string;
  timeoutMs?: number;
  killGraceMs?: number;
  maxWavBytes?: number;
  spawnImpl?: PiperSpawnFn;
  runner?: PiperRunnerFn;
  onTempDirCreated?: (tmpDir: string) => void;
}): Promise<SynthesizePiperWavResult> {
  const safePython = validatePiperPythonPath(options.pythonPath);
  const safeModel = validatePiperModelFile(options.modelPath);
  const voiceId = getPiperModelVoiceId(safeModel);
  const timeoutMs = options.timeoutMs ?? PIPER_DEFAULT_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? PIPER_KILL_GRACE_MS;
  const maxWavBytes = options.maxWavBytes ?? MAX_PIPER_WAV_BYTES;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainews-piper-'));
  options.onTempDirCreated?.(tmpDir);
  const outWavPath = path.join(tmpDir, 'out.wav');

  try {
    if (options.runner) {
      await options.runner({
        pythonPath: safePython,
        modelPath: safeModel,
        text: options.text,
        outWavPath,
        timeoutMs,
        killGraceMs,
      });
    } else {
      await runPiperSubprocess({
        pythonPath: safePython,
        modelPath: safeModel,
        text: options.text,
        outWavPath,
        timeoutMs,
        killGraceMs,
        spawnImpl: options.spawnImpl,
      });
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(outWavPath);
    } catch {
      throw new PiperTtsError(
        'PIPER_OUTPUT_EMPTY',
        'Piper TTS n’a produit aucun fichier audio out.wav.',
        502
      );
    }

    if (!stat.isFile() || stat.size <= 0) {
      throw new PiperTtsError(
        'PIPER_OUTPUT_EMPTY',
        'Le fichier audio généré par Piper TTS est vide (0 octet).',
        502
      );
    }

    if (stat.size > maxWavBytes) {
      throw new PiperTtsError(
        'PIPER_OUTPUT_TOO_LARGE',
        `Le fichier WAV généré par Piper dépasse la taille maximale autorisée (${Math.round(maxWavBytes / (1024 * 1024))} Mo).`,
        502
      );
    }

    const wavBuffer = fs.readFileSync(outWavPath);
    if (!isValidRiffWaveBuffer(wavBuffer)) {
      throw new PiperTtsError(
        'PIPER_INVALID_WAV',
        'Le fichier généré par Piper TTS n’est pas un WAV RIFF/WAVE valide.',
        502
      );
    }

    return { wavBuffer, voiceId };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}
