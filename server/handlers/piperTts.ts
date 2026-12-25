import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadEnvFiles } from '../env.ts';

export const MAX_PIPER_WAV_BYTES = 25 * 1024 * 1024;
export const PIPER_DEFAULT_TIMEOUT_MS = 60_000;
export const PIPER_KILL_GRACE_MS = 1_500;
export const PIPER_STDERR_TAIL_MAX_CHARS = 500;
export const PIPER_WINDOWS_SHELL_METACHAR_RE = /["&|<>^%\r\n]/;
// Persistent worker: stdout is JSON-lines only, capped like Kokoro's worker.
export const PIPER_WORKER_STDOUT_MAX_CHARS = 1024 * 1024;
export const PIPER_WORKER_WARM_TIMEOUT_MS = 30_000;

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

/**
 * Persistent Piper worker (JSON-lines over stdin/stdout), mirroring
 * `server/scripts/kokoro_worker.py`. The .onnx model is loaded ONCE at
 * startup via `PiperVoice.load()` + `synthesize_wav()`, so multi-segment
 * exports no longer reload the model on every sentence. The script is
 * written to a fresh temp file at worker spawn (flag 'wx') and removed
 * when the worker is destroyed; it is never executed from a user path.
 * Protocol — request: {"id": "1", "text": "...", "out": "<wav path>"}
 * ping: {"id": "0", "cmd": "ping"} · shutdown: {"id": "9", "cmd": "shutdown"}
 * Response: {"id": "1", "ok": true, "path": "<wav path>"} or
 * {"id": "1", "ok": false, "error": "...", "kind": "missing_module|crash|invalid_input"}
 * Stdout is reserved strictly for JSON-lines; library output goes to stderr.
 */
export const PIPER_WORKER_SCRIPT = `
import json
import sys
import wave


def _emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\\n")
    sys.stdout.flush()


def main():
    try:
        sys.stdin.reconfigure(encoding="utf-8")
    except Exception:
        pass
    try:
        from piper import PiperVoice
    except Exception as exc:
        _emit({"ok": False, "error": "ImportError: " + str(exc), "kind": "missing_module"})
        return
    model_path = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        voice = PiperVoice.load(model_path)
    except Exception as exc:
        _emit({"ok": False, "error": type(exc).__name__ + ": " + str(exc), "kind": "missing_module"})
        return
    # No startup message: stdout is reserved for request responses, so the
    # first JSON line the host reads is always the answer to its request.
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            if not isinstance(payload, dict):
                _emit({"ok": False, "error": "Invalid request payload", "kind": "invalid_input"})
                continue
            req_id = payload.get("id")
            cmd = str(payload.get("cmd") or "").strip().lower()
            if cmd == "ping":
                _emit({"id": req_id, "ok": True, "ready": True})
                continue
            if cmd == "shutdown":
                _emit({"id": req_id, "ok": True, "shutdown": True})
                return
            text = str(payload.get("text") or "").strip()
            out = str(payload.get("out") or "").strip()
            if not text:
                _emit({"id": req_id, "ok": False, "error": "Empty text", "kind": "invalid_input"})
                continue
            if not out:
                _emit({"id": req_id, "ok": False, "error": "Empty output path", "kind": "invalid_input"})
                continue
            with wave.open(out, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file)
            _emit({"id": req_id, "ok": True, "path": out})
        except Exception as exc:
            err_text = (type(exc).__name__ + ": " + str(exc)).strip()
            if len(err_text) > 400:
                err_text = err_text[:400]
            _emit({"id": req_id, "ok": False, "error": err_text, "kind": "crash"})


if __name__ == "__main__":
    main()
`.trim();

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

export interface PiperWorkerResponse {
  id?: string | number | null;
  ok?: boolean;
  ready?: boolean;
  shutdown?: boolean;
  path?: string;
  error?: string;
  kind?: string;
}

export type PiperWorkerSpawnFn = (
  command: string,
  args: string[],
  options: {
    stdio: ['pipe', 'pipe', 'pipe'];
    shell: false;
    windowsHide: boolean;
    windowsVerbatimArguments?: boolean;
  }
) => ChildProcess;

export interface ActivePiperWorker {
  pythonPath: string;
  modelPath: string;
  scriptPath: string;
  scriptDir: string;
  child: ChildProcess;
  warm: boolean;
  stdoutBuffer: string;
  stderrTail: string;
  pending: {
    id: string;
    timer: NodeJS.Timeout;
    resolve: (res: PiperWorkerResponse) => void;
    reject: (err: Error) => void;
  } | null;
  reqSeq: number;
  closed: boolean;
}

let activePiperWorker: ActivePiperWorker | null = null;
let piperExitHookRegistered = false;

export function getPiperWorkerStatus(): {
  running: boolean;
  warm: boolean;
  pid: number | null;
} {
  return {
    running: Boolean(activePiperWorker && !activePiperWorker.closed),
    warm: Boolean(activePiperWorker && !activePiperWorker.closed && activePiperWorker.warm),
    pid: activePiperWorker?.child.pid ?? null,
  };
}

function rejectPendingPiperWorkerRequest(worker: ActivePiperWorker, err: Error): void {
  const pending = worker.pending;
  if (!pending) return;
  worker.pending = null;
  clearTimeout(pending.timer);
  pending.reject(err);
}

function killPiperProcessTreeBestEffort(pid: number | undefined, child?: ChildProcess | null): void {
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

function destroyPiperWorker(worker: ActivePiperWorker | null, reason = 'worker terminated'): void {
  if (!worker || worker.closed) return;
  worker.closed = true;
  if (activePiperWorker === worker) {
    activePiperWorker = null;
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
  rejectPendingPiperWorkerRequest(
    worker,
    new PiperTtsError(`Worker Piper interrompu : ${reason}`, 'PIPER_PROCESS_FAILED')
  );
  killPiperProcessTreeBestEffort(pid, worker.child);
  try {
    fs.rmSync(worker.scriptDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of the temp worker script
  }
}

function ensurePiperExitHook(): void {
  if (piperExitHookRegistered) return;
  piperExitHookRegistered = true;
  process.once('exit', () => {
    destroyPiperWorker(activePiperWorker, 'process exit');
  });
}

export async function shutdownPiperWorkerForTesting(): Promise<void> {
  const worker = activePiperWorker;
  if (!worker) return;
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    worker.child.once('exit', done);
    worker.child.once('close', done);
    destroyPiperWorker(worker, 'test shutdown');
    const guard = setTimeout(done, 800);
    if (typeof guard.unref === 'function') guard.unref();
  });
}

/**
 * Spawns the persistent Piper worker (same pattern as Kokoro's
 * `spawnPersistentKokoroWorker`): the .onnx model is loaded once, then
 * each request is a JSON line on stdin. The worker script is written to a
 * fresh temp file (flag 'wx', mode 0o600) and removed on destroy.
 * One-shot `python -m piper` remains the fallback in `synthesizeWithPiperWav`.
 */
export function spawnPersistentPiperWorker(
  pythonPath: string,
  modelPath: string,
  options?: { platform?: NodeJS.Platform; spawnImpl?: PiperWorkerSpawnFn }
): ActivePiperWorker {
  const safePython = validatePiperPythonPath(pythonPath);
  const safeModel = validatePiperModelFile(modelPath);
  ensurePiperExitHook();
  const effectivePlatform = options?.platform ?? process.platform;
  const isWindowsBatch = effectivePlatform === 'win32' && /\.(cmd|bat)$/i.test(safePython);
  if (isWindowsBatch && PIPER_WINDOWS_SHELL_METACHAR_RE.test(safePython)) {
    throw new PiperTtsError(
      'PIPER_INVALID_PYTHON',
      'Chemin PIPER_PYTHON invalide : les caractères spéciaux shell Windows sont interdits.'
    );
  }

  const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainews-piper-worker-'));
  const scriptPath = path.join(scriptDir, 'piper_worker.py');
  try {
    fs.writeFileSync(scriptPath, PIPER_WORKER_SCRIPT, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (err) {
    try {
      fs.rmSync(scriptDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new PiperTtsError(
      'PIPER_SPAWN_ERROR',
      `Impossible de préparer le worker Piper (${msg}).`
    );
  }

  // Same Windows quoting shape as Kokoro's worker: '/d', '/s', '/c' with
  // quoted paths and windowsVerbatimArguments, otherwise a path containing
  // a space (ex. `C:\Program Files\...`) is split by cmd.exe.
  const command = isWindowsBatch ? process.env.ComSpec || 'cmd.exe' : safePython;
  const args = isWindowsBatch
    ? ['/d', '/s', '/c', `""${safePython}" "${scriptPath}" "${safeModel}""`]
    : [scriptPath, safeModel];
  const spawnFn: PiperWorkerSpawnFn =
    options?.spawnImpl ?? ((cmd, spawnArgs, opts) => spawn(cmd, spawnArgs, opts));

  let child: ChildProcess;
  try {
    child = spawnFn(command, args, {
      shell: false,
      windowsVerbatimArguments: isWindowsBatch,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    try {
      fs.rmSync(scriptDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new PiperTtsError(
      'PIPER_SPAWN_ERROR',
      `Impossible de démarrer le worker Piper (${msg}). Vérifiez PIPER_PYTHON et l'installation du module Python piper.`
    );
  }
  if (typeof child.unref === 'function') {
    child.unref();
  }

  const worker: ActivePiperWorker = {
    pythonPath: safePython,
    modelPath: safeModel,
    scriptPath,
    scriptDir,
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
    const combined = (worker.stderrTail + text).trim();
    worker.stderrTail =
      combined.length > PIPER_STDERR_TAIL_MAX_CHARS
        ? combined.slice(-PIPER_STDERR_TAIL_MAX_CHARS)
        : combined;
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    worker.stdoutBuffer += chunk.toString('utf8');
    if (worker.stdoutBuffer.length > PIPER_WORKER_STDOUT_MAX_CHARS) {
      // Une ligne sans fin démesurée ne doit pas faire croître le tampon
      // sans borne : on ne garde que la queue, comme pour stderrTail.
      worker.stdoutBuffer = worker.stdoutBuffer.slice(-PIPER_WORKER_STDOUT_MAX_CHARS);
    }
    let newlineIdx = worker.stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = worker.stdoutBuffer.slice(0, newlineIdx).trim();
      worker.stdoutBuffer = worker.stdoutBuffer.slice(newlineIdx + 1);
      newlineIdx = worker.stdoutBuffer.indexOf('\n');
      if (!line) continue;
      let parsed: PiperWorkerResponse;
      try {
        parsed = JSON.parse(line) as PiperWorkerResponse;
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
    if (activePiperWorker === worker) activePiperWorker = null;
    const isEnoent = err.code === 'ENOENT';
    const detail = isEnoent ? 'exécutable Python introuvable (ENOENT)' : err.message;
    rejectPendingPiperWorkerRequest(
      worker,
      new PiperTtsError(
        'PIPER_SPAWN_ERROR',
        `Échec du lancement du worker Piper (${detail}). Vérifiez PIPER_PYTHON.`
      )
    );
  });

  child.on('exit', (exitCode, signal) => {
    worker.closed = true;
    if (activePiperWorker === worker) activePiperWorker = null;
    if (worker.pending) {
      const stderr = worker.stderrTail;
      const missingModule = /ModuleNotFoundError[^\n]*\bpiper\b|No module named ['"]?piper['"]?/i.test(stderr);
      const detail = missingModule
        ? 'ModuleNotFoundError: module piper introuvable'
        : stderr || `exitCode=${exitCode ?? 'null'}, signal=${signal ?? 'null'}`;
      rejectPendingPiperWorkerRequest(
        worker,
        new PiperTtsError('PIPER_PROCESS_FAILED', `Worker Piper arrêté : ${detail}.`)
      );
    }
  });

  activePiperWorker = worker;
  return worker;
}

/**
 * Synthesizes one segment through the persistent worker (single-flight:
 * at most one pending request, like Kokoro's worker). The model stays
 * loaded across segments; `synthesizeWithPiperWav` falls back to the
 * one-shot CLI when this throws.
 */
export async function runPiperWorkerRequest(
  pythonPath: string,
  modelPath: string,
  text: string,
  outWavPath: string,
  options: { timeoutMs?: number; warmTimeoutMs?: number; spawnImpl?: PiperWorkerSpawnFn } = {}
): Promise<void> {
  const safePython = validatePiperPythonPath(pythonPath);
  const safeModel = validatePiperModelFile(modelPath);

  let worker = activePiperWorker;
  if (!worker || worker.closed || worker.pythonPath !== safePython || worker.modelPath !== safeModel) {
    if (worker) {
      destroyPiperWorker(worker, 'worker config changed');
    }
    worker = spawnPersistentPiperWorker(safePython, safeModel, { spawnImpl: options.spawnImpl });
  }
  if (worker.pending) {
    throw new PiperTtsError(
      'PIPER_PROCESS_FAILED',
      'Une synthèse Piper est déjà en cours sur le worker persistant.'
    );
  }

  const isWarm = worker.warm;
  const timeoutMs = isWarm
    ? options.warmTimeoutMs ?? PIPER_WORKER_WARM_TIMEOUT_MS
    : options.timeoutMs ?? PIPER_DEFAULT_TIMEOUT_MS;

  worker.reqSeq += 1;
  const reqId = String(worker.reqSeq);

  const response = await new Promise<PiperWorkerResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      // Détacher d'abord la requête en attente : destroyPiperWorker()
      // rejette sinon avec PIPER_PROCESS_FAILED, ce qui masquerait
      // le code PIPER_TIMEOUT attendu ici.
      worker!.pending = null;
      destroyPiperWorker(worker, `délai dépassé (${timeoutMs} ms, warm=${isWarm})`);
      reject(
        new PiperTtsError(
          'PIPER_TIMEOUT',
          `Worker Piper : délai dépassé (${Math.round(timeoutMs / 1000)} s) et worker interrompu.`,
          504
        )
      );
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    worker!.pending = { id: reqId, timer, resolve, reject };
    try {
      worker!.child.stdin?.write(JSON.stringify({ id: reqId, text, out: outWavPath }) + '\n');
    } catch (writeErr) {
      worker!.pending = null;
      clearTimeout(timer);
      reject(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
    }
  });

  if (!response.ok) {
    const detail = (response.error || 'échec du worker Piper')
      .split(safeModel)
      .join('[modèle]')
      .split(safePython)
      .join('[python]');
    throw new PiperTtsError('PIPER_PROCESS_FAILED', `Worker Piper : ${detail}.`);
  }
  if (response.path && response.path !== outWavPath) {
    throw new PiperTtsError(
      'PIPER_PROCESS_FAILED',
      'Worker Piper : chemin WAV inattendu.'
    );
  }
  worker.warm = true;
}

export interface SynthesizePiperWavResult {
  wavBuffer: Buffer;
  voiceId: string;
}

/**
 * Synthesizes French narration into a validated RIFF/WAVE buffer via local Piper.
 * Tries the persistent worker first (model loaded once), then falls back to
 * the one-shot `python -m piper` CLI when the worker is unavailable or fails.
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
  /** Set false to force the one-shot CLI (worker disabled). Default: true. */
  useWorker?: boolean;
  workerSpawnImpl?: PiperWorkerSpawnFn;
  warmTimeoutMs?: number;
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
    } else if (options.useWorker === false) {
      await runPiperSubprocess({
        pythonPath: safePython,
        modelPath: safeModel,
        text: options.text,
        outWavPath,
        timeoutMs,
        killGraceMs,
        spawnImpl: options.spawnImpl,
      });
    } else {
      // Persistent worker first (no .onnx reload per segment); on any
      // worker failure, fall back to the one-shot CLI so a stale or
      // crashed worker never blocks synthesis outright.
      try {
        await runPiperWorkerRequest(safePython, safeModel, options.text, outWavPath, {
          timeoutMs,
          warmTimeoutMs: options.warmTimeoutMs,
          spawnImpl: options.workerSpawnImpl,
        });
      } catch {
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
