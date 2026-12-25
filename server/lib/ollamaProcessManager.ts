import { spawn, type SpawnOptions } from 'node:child_process';

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_PROBE_TIMEOUT_MS = 1_500;
export const DEFAULT_OLLAMA_POLL_INTERVAL_MS = 300;
export const DEFAULT_OLLAMA_STARTUP_TIMEOUT_MS = 12_000;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface ChildProcessLike {
  pid?: number;
  unref(): void;
  on(event: 'error', listener: (err: Error) => void): this;
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcessLike;

export interface EnsureOllamaOptions {
  baseUrl?: string;
  binary?: string;
  env?: NodeJS.ProcessEnv;
  probeTimeoutMs?: number;
  pollIntervalMs?: number;
  startupTimeoutMs?: number;
  fetchFn?: FetchLike;
  spawnFn?: SpawnLike;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

export interface EnsureOllamaResult {
  running: boolean;
  startedByUs: boolean;
  baseUrl: string;
  error?: string;
}

const inFlightEnsureByUrl = new Map<string, Promise<EnsureOllamaResult>>();

export function resetOllamaProcessManagerForTesting(): void {
  inFlightEnsureByUrl.clear();
}

export function resolveOllamaBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw =
    env.OLLAMA_BASE_URL ||
    env.OLLAMA_URL ||
    env.OLLAMA_HOST ||
    DEFAULT_OLLAMA_BASE_URL;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_OLLAMA_BASE_URL;
}

/**
 * Returns true only when the hostname is a loopback address:
 * localhost, 127.0.0.0/8, ::1, or ::ffff:127.x.x.x (IPv4-mapped IPv6).
 * Remote hosts never trigger local spawning.
 */
export function isLoopbackOllamaHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') {
    return true;
  }
  const v4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    return v4.slice(1).every((octet) => Number(octet) <= 255);
  }
  if (host.startsWith('::ffff:')) {
    const rest = host.slice('::ffff:'.length);
    if (rest.startsWith('127.')) {
      return true;
    }
    // IPv4-mapped form in hex: ::ffff:7f00:1 == 127.0.0.1
    return /^7f[0-9a-f]{2}:/i.test(rest);
  }
  return false;
}

export function isLocalOllamaUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return isLoopbackOllamaHostname(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Hôtes non-loopback explicitement autorisés via OLLAMA_ALLOWED_HOSTS
 * (liste séparée par des virgules, noms d'hôtes exacts, sans joker ni port).
 * Vide par défaut : seul le loopback est autorisé.
 */
export function getOllamaAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.OLLAMA_ALLOWED_HOSTS ?? '';
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry !== '*');
}

export interface OllamaBaseUrlValidation {
  ok: boolean;
  baseUrl?: string;
  error?: string;
}

/**
 * Validation stricte de l'URL de base Ollama : http:/https: uniquement,
 * sans identifiants (userinfo), hôte loopback uniquement, sauf hôte
 * explicitement listé dans OLLAMA_ALLOWED_HOSTS. Ne jamais faire passer
 * Ollama par safeFetchUrl : il bloque 127.0.0.1/localhost et casserait
 * l'instance locale.
 */
export function validateOllamaBaseUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env
): OllamaBaseUrlValidation {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'URL de base Ollama manquante ou invalide.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'URL de base Ollama invalide.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL de base Ollama : protocole http: ou https: requis.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL de base Ollama : identifiants (userinfo) interdits." };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackOllamaHostname(hostname)) {
    return { ok: true, baseUrl: rawUrl.trim().replace(/\/+$/, '') || DEFAULT_OLLAMA_BASE_URL };
  }
  if (getOllamaAllowedHosts(env).includes(hostname)) {
    return { ok: true, baseUrl: rawUrl.trim().replace(/\/+$/, '') || DEFAULT_OLLAMA_BASE_URL };
  }
  return {
    ok: false,
    error: 'URL de base Ollama non autorisée : seul le loopback est autorisé (ou un hôte listé dans OLLAMA_ALLOWED_HOSTS).',
  };
}

/**
 * Allows automatic startup only when the target URL is a local loopback host
 * AND OLLAMA_AUTO_START is not explicitly disabled ("false" or "0").
 */
export function shouldAutoStartOllama(
  baseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const flag = (env.OLLAMA_AUTO_START ?? '').trim().toLowerCase();
  if (flag === 'false' || flag === '0') {
    return false;
  }
  const targetUrl = (baseUrl ?? resolveOllamaBaseUrl(env)).trim();
  return isLocalOllamaUrl(targetUrl);
}

export async function probeOllamaTags(
  baseUrl: string,
  fetchFn: FetchLike = globalThis.fetch,
  timeoutMs = DEFAULT_OLLAMA_PROBE_TIMEOUT_MS
): Promise<boolean> {
  try {
    const response = await fetchFn(`${baseUrl}/api/tags`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status === 200;
  } catch {
    return false;
  }
}

function formatSpawnError(binary: string, err: Error): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') {
    return `Ollama executable "${binary}" was not found (ENOENT). Install Ollama or set OLLAMA_BIN.`;
  }
  return `Failed to start Ollama (${binary}): ${err.message || String(err)}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runEnsureOllamaSequence(
  baseUrl: string,
  options: EnsureOllamaOptions
): Promise<EnsureOllamaResult> {
  const env = options.env ?? process.env;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_OLLAMA_PROBE_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_OLLAMA_POLL_INTERVAL_MS;
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_OLLAMA_STARTUP_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const spawnFn = options.spawnFn ?? (spawn as unknown as SpawnLike);
  const sleepFn = options.sleepFn ?? defaultSleep;
  const nowFn = options.nowFn ?? Date.now;

  // 1. Fast path: already running
  if (await probeOllamaTags(baseUrl, fetchFn, probeTimeoutMs)) {
    return {
      running: true,
      startedByUs: false,
      baseUrl,
    };
  }

  // 2. Guardrail: never spawn for remote hosts or when opted out
  if (!shouldAutoStartOllama(baseUrl, env)) {
    const reason = isLocalOllamaUrl(baseUrl)
      ? 'Automatic Ollama startup is disabled via OLLAMA_AUTO_START.'
      : `Refusing to auto-start Ollama for non-local URL (${baseUrl}).`;
    return {
      running: false,
      startedByUs: false,
      baseUrl,
      error: reason,
    };
  }

  // 3. Resolve executable safely (no shell)
  const binary = (options.binary ?? env.OLLAMA_BIN ?? 'ollama').trim() || 'ollama';
  if (binary.includes('\0')) {
    return {
      running: false,
      startedByUs: false,
      baseUrl,
      error: 'Invalid OLLAMA_BIN path.',
    };
  }

  let spawnError: Error | null = null;
  let resolveSpawnError: ((err: Error) => void) | null = null;
  const spawnErrorPromise = new Promise<Error>((resolve) => {
    resolveSpawnError = resolve;
  });

  let child: ChildProcessLike;
  try {
    child = spawnFn(binary, ['serve'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
    });
  } catch (err) {
    const errObj = err instanceof Error ? err : new Error(String(err));
    return {
      running: false,
      startedByUs: false,
      baseUrl,
      error: formatSpawnError(binary, errObj),
    };
  }

  child.on('error', (err: Error) => {
    spawnError = err;
    resolveSpawnError?.(err);
  });

  try {
    child.unref();
  } catch {
    // Ignore unref failures on mocked or non-standard child handles
  }

  // 4. Poll until Ollama responds HTTP 200 or startup timeout / spawn error occurs
  const deadline = nowFn() + startupTimeoutMs;
  while (true) {
    await Promise.race([sleepFn(pollIntervalMs), spawnErrorPromise]);

    if (spawnError) {
      return {
        running: false,
        startedByUs: false,
        baseUrl,
        error: formatSpawnError(binary, spawnError),
      };
    }

    if (await probeOllamaTags(baseUrl, fetchFn, probeTimeoutMs)) {
      return {
        running: true,
        startedByUs: true,
        baseUrl,
      };
    }

    if (nowFn() >= deadline) {
      return {
        running: false,
        startedByUs: false,
        baseUrl,
        error: `Timed out waiting for Ollama at ${baseUrl} to become ready within ${startupTimeoutMs}ms.`,
      };
    }
  }
}

/**
 * Probes local Ollama and spawns `ollama serve` in the background if offline.
 * Concurrent callers for the same baseUrl share a single in-flight startup promise.
 */
export function ensureOllamaRunning(
  options: EnsureOllamaOptions = {}
): Promise<EnsureOllamaResult> {
  const env = options.env ?? process.env;
  const baseUrl = (options.baseUrl ?? resolveOllamaBaseUrl(env)).trim().replace(/\/+$/, '') || DEFAULT_OLLAMA_BASE_URL;

  const validation = validateOllamaBaseUrl(baseUrl, env);
  if (!validation.ok) {
    return Promise.resolve({
      running: false,
      startedByUs: false,
      baseUrl,
      error: validation.error,
    });
  }

  const existing = inFlightEnsureByUrl.get(baseUrl);
  if (existing) {
    return existing;
  }

  const runPromise = runEnsureOllamaSequence(baseUrl, options).finally(() => {
    if (inFlightEnsureByUrl.get(baseUrl) === runPromise) {
      inFlightEnsureByUrl.delete(baseUrl);
    }
  });

  inFlightEnsureByUrl.set(baseUrl, runPromise);
  return runPromise;
}
