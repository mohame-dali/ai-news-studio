import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedBuffer,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import {
  ensureOllamaRunning,
  resolveOllamaBaseUrl,
  shouldAutoStartOllama,
  validateOllamaBaseUrl,
  type EnsureOllamaOptions,
  type EnsureOllamaResult,
} from '../lib/ollamaProcessManager.ts';

export const MAX_OLLAMA_BODY_BYTES = 1_048_576; // 1 MB
export const MIN_OLLAMA_UPSTREAM_TIMEOUT_MS = 1_000;
export const LIGHT_OLLAMA_TIMEOUT_MS = 60_000;
export const DEFAULT_OLLAMA_UPSTREAM_TIMEOUT_MS = 180_000;
export const MAX_OLLAMA_UPSTREAM_TIMEOUT_MS = 240_000;
export const OLLAMA_UPSTREAM_TIMEOUT_MS = DEFAULT_OLLAMA_UPSTREAM_TIMEOUT_MS;
export const DEFAULT_OLLAMA_TAGS_PROBE_TIMEOUT_MS = 2_500;
export const MIN_OLLAMA_MAX_RESPONSE_BYTES = 64 * 1024; // 64 KB
export const DEFAULT_OLLAMA_MAX_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MB
export const MAX_OLLAMA_MAX_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MB

export class OllamaResponseTooLargeError extends Error {
  statusCode = 502;
  code = 'OLLAMA_RESPONSE_TOO_LARGE';
  maxBytes: number;

  constructor(maxBytes: number) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(maxBytes % (1024 * 1024) === 0 ? 0 : 2);
    super(`Réponse Ollama trop volumineuse (maximum autorisé : ${maxMb} Mo).`);
    this.name = 'OllamaResponseTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export function resolveOllamaUpstreamTimeoutMs(
  subPath: string,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.OLLAMA_UPSTREAM_TIMEOUT_MS;
  const parsed = typeof raw === 'string' && raw.trim() ? Number.parseInt(raw.trim(), 10) : Number.NaN;
  const configuredHeavy = Number.isFinite(parsed)
    ? Math.min(MAX_OLLAMA_UPSTREAM_TIMEOUT_MS, Math.max(MIN_OLLAMA_UPSTREAM_TIMEOUT_MS, parsed))
    : DEFAULT_OLLAMA_UPSTREAM_TIMEOUT_MS;

  if (subPath === '/api/tags') {
    return Math.min(DEFAULT_OLLAMA_TAGS_PROBE_TIMEOUT_MS, configuredHeavy, LIGHT_OLLAMA_TIMEOUT_MS);
  }
  if (subPath === '/api/version') {
    return Math.min(configuredHeavy, LIGHT_OLLAMA_TIMEOUT_MS);
  }
  return configuredHeavy;
}

export function resolveOllamaMaxResponseBytes(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.OLLAMA_MAX_RESPONSE_BYTES;
  const parsed = typeof raw === 'string' && raw.trim() ? Number.parseInt(raw.trim(), 10) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return DEFAULT_OLLAMA_MAX_RESPONSE_BYTES;
  }
  return Math.min(MAX_OLLAMA_MAX_RESPONSE_BYTES, Math.max(MIN_OLLAMA_MAX_RESPONSE_BYTES, parsed));
}

/**
 * Reads an upstream Response body with a strict byte ceiling, cancelling the stream
 * immediately on overflow so a runaway Ollama payload cannot exhaust server RAM.
 * When readTimeoutMs is provided, each reader.read() is raced against that
 * timeout (derived from the request deadline by callers), so a stalled body
 * cannot hang the handler even if the fetch AbortSignal fails to abort it.
 */
async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  readTimeoutMs?: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!readTimeoutMs || !Number.isFinite(readTimeoutMs) || readTimeoutMs <= 0) {
    return reader.read();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const err = new Error('Délai dépassé lors de la lecture de la réponse Ollama.');
          err.name = 'TimeoutError';
          reject(err);
        }, readTimeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readBoundedResponseBuffer(
  upstreamRes: Response,
  maxBytes: number,
  readTimeoutMs?: number
): Promise<Buffer> {
  const clHeader = upstreamRes.headers?.get?.('content-length');
  if (typeof clHeader === 'string' && clHeader.trim()) {
    const contentLength = Number.parseInt(clHeader, 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      if (upstreamRes.body && typeof upstreamRes.body.cancel === 'function') {
        await upstreamRes.body.cancel().catch(() => undefined);
      }
      throw new OllamaResponseTooLargeError(maxBytes);
    }
  }

  if (upstreamRes.body && typeof upstreamRes.body.getReader === 'function') {
    const reader = upstreamRes.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await readWithTimeout(reader, readTimeoutMs);
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel('Response exceeded maximum allowed size').catch(() => undefined);
          throw new OllamaResponseTooLargeError(maxBytes);
        }
        chunks.push(value);
      }
    } catch (err) {
      await reader.cancel('Lecture de la réponse Ollama annulée.').catch(() => undefined);
      throw err;
    } finally {
      reader.releaseLock();
    }

    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)), totalBytes);
  }

  const fallbackBuffer = Buffer.from(await upstreamRes.arrayBuffer());
  if (fallbackBuffer.byteLength > maxBytes) {
    throw new OllamaResponseTooLargeError(maxBytes);
  }
  return fallbackBuffer;
}

const ALLOWED_OLLAMA_SUBPATHS: Record<string, Set<string>> = {
  '/api/tags': new Set(['GET']),
  '/api/version': new Set(['GET']),
  '/api/generate': new Set(['POST']),
  '/api/chat': new Set(['POST']),
};

const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00)/i;

export class OllamaProxyValidationError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 403, code = 'OLLAMA_ROUTE_FORBIDDEN') {
    super(message);
    this.name = 'OllamaProxyValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Normalizes and validates an incoming Ollama proxy URL/path before allowlist checking.
 * Rejects malformed URL encoding with HTTP 400 and traversal/query-smuggling with HTTP 403.
 */
export function normalizeOllamaSubPath(rawInput: string): string {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new OllamaProxyValidationError('Chemin Ollama manquant ou invalide.', 400, 'INVALID_PATH');
  }

  const trimmed = rawInput.trim();
  const withoutOrigin = trimmed.replace(/^https?:\/\/[^/?#]+/i, '');

  const queryIdx = withoutOrigin.indexOf('?');
  const hashIdx = withoutOrigin.indexOf('#');
  let splitIdx = -1;
  if (queryIdx !== -1 && hashIdx !== -1) {
    splitIdx = Math.min(queryIdx, hashIdx);
  } else {
    splitIdx = Math.max(queryIdx, hashIdx);
  }

  const rawPath = splitIdx === -1 ? withoutOrigin : withoutOrigin.slice(0, splitIdx);
  const rawSuffix = splitIdx === -1 ? '' : withoutOrigin.slice(splitIdx);

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    throw new OllamaProxyValidationError(
      'Encodage URL malformé sur la requête Ollama.',
      400,
      'MALFORMED_URL_ENCODING'
    );
  }

  if (hashIdx !== -1) {
    throw new OllamaProxyValidationError(
      'Fragments URL non autorisés sur le proxy Ollama.',
      403,
      'FRAGMENT_NOT_ALLOWED'
    );
  }

  if (queryIdx !== -1) {
    const rawQuery = rawSuffix.slice(1);
    try {
      decodeURIComponent(rawQuery);
    } catch {
      throw new OllamaProxyValidationError(
        'Encodage URL malformé dans la chaîne de requête Ollama.',
        400,
        'MALFORMED_QUERY_ENCODING'
      );
    }
    throw new OllamaProxyValidationError(
      'Paramètres de requête non autorisés sur le proxy Ollama.',
      403,
      'QUERY_SMUGGLING_BLOCKED'
    );
  }

  if (
    rawPath.includes('\0') ||
    rawPath.includes('\\') ||
    rawPath.includes('..') ||
    ENCODED_TRAVERSAL_RE.test(rawPath) ||
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    decodedPath.includes('..') ||
    ENCODED_TRAVERSAL_RE.test(decodedPath)
  ) {
    throw new OllamaProxyValidationError(
      'Séquence de traversée ou caractère interdit dans le chemin Ollama.',
      403,
      'PATH_TRAVERSAL_BLOCKED'
    );
  }

  let collapsed = decodedPath.replace(/\/{2,}/g, '/');
  if (!collapsed.startsWith('/')) {
    collapsed = `/${collapsed}`;
  }

  if (collapsed === '/api/ollama') {
    return '/api';
  }
  if (collapsed.startsWith('/api/ollama/')) {
    return `/api/${collapsed.slice('/api/ollama/'.length)}`;
  }

  return collapsed;
}

export interface OllamaProxyAllowlistResult {
  allowed: boolean;
  statusCode: number;
  subPath?: string;
  code?: string;
  error?: string;
}

export function isAllowedOllamaProxyRequest(
  method: string,
  rawPathOrUrl: string
): OllamaProxyAllowlistResult {
  let subPath: string;
  try {
    subPath = normalizeOllamaSubPath(rawPathOrUrl);
  } catch (err) {
    if (err instanceof OllamaProxyValidationError) {
      return {
        allowed: false,
        statusCode: err.statusCode,
        code: err.code,
        error: err.message,
      };
    }
    return {
      allowed: false,
      statusCode: 400,
      code: 'INVALID_PATH',
      error: 'Chemin Ollama invalide.',
    };
  }

  const allowedMethods = ALLOWED_OLLAMA_SUBPATHS[subPath];
  if (!allowedMethods) {
    return {
      allowed: false,
      statusCode: 403,
      subPath,
      code: 'ROUTE_NOT_ALLOWED',
      error: 'Route Ollama non autorisée.',
    };
  }

  const upperMethod = (method || 'GET').toUpperCase();
  if (!allowedMethods.has(upperMethod)) {
    return {
      allowed: false,
      statusCode: 405,
      subPath,
      code: 'METHOD_NOT_ALLOWED',
      error: 'Méthode HTTP non autorisée pour cette route Ollama.',
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    subPath,
  };
}

export interface OllamaProxyDependencies {
  ensureOllamaFn?: (options?: EnsureOllamaOptions) => Promise<EnsureOllamaResult>;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  maxResponseBytes?: number;
}

function sendOllamaUnavailableJson(
  res: ServerResponse,
  baseUrl: string,
  reason?: string
): void {
  if (res.headersSent) return;
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      success: false,
      code: 'OLLAMA_UNAVAILABLE',
      error: reason
        ? `Le serveur Ollama local n'est pas en cours d'exécution et n'a pas pu démarrer automatiquement : ${reason}`
        : "Le serveur Ollama local n'est pas en cours d'exécution et n'a pas pu démarrer automatiquement.",
      autoStartAttempted: shouldAutoStartOllama(baseUrl),
      baseUrl,
      details: reason || null,
    })
  );
}

function isConnectionFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = (err as { cause?: { code?: string } }).cause;
  const code = (err as NodeJS.ErrnoException).code || cause?.code || '';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH') {
    return true;
  }
  const msg = err.message.toLowerCase();
  return msg.includes('econnrefused') || msg.includes('fetch failed') || msg.includes('connect');
}

export async function handleOllamaProxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: OllamaProxyDependencies = {}
): Promise<boolean> {
  if (!req.url) return false;

  const roughCollapsedPath = req.url.split(/[?#]/)[0].replace(/\/{2,}/g, '/');
  if (
    roughCollapsedPath !== '/api/ollama' &&
    !roughCollapsedPath.startsWith('/api/ollama/')
  ) {
    return false;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  const env = deps.env ?? process.env;
  const baseUrlValidation = validateOllamaBaseUrl(resolveOllamaBaseUrl(env), env);
  if (!baseUrlValidation.ok || !baseUrlValidation.baseUrl) {
    sendJsonError(res, 403, baseUrlValidation.error || 'URL de base Ollama non autorisée.');
    return true;
  }
  const baseUrl = baseUrlValidation.baseUrl;
  const ensureOllamaFn = deps.ensureOllamaFn ?? ensureOllamaRunning;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  let normalizedSubPath: string;
  try {
    normalizedSubPath = normalizeOllamaSubPath(req.url);
  } catch (err) {
    if (err instanceof OllamaProxyValidationError) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    sendJsonError(res, 400, 'Requête Ollama invalide.');
    return true;
  }

  const maxResponseBytes =
    typeof deps.maxResponseBytes === 'number' && Number.isFinite(deps.maxResponseBytes) && deps.maxResponseBytes > 0
      ? Math.floor(deps.maxResponseBytes)
      : resolveOllamaMaxResponseBytes(env);

  const method = (req.method || 'GET').toUpperCase();

  // Internal Studio pre-flight health check (never proxies arbitrary paths).
  // Contrat de santé : HTTP 200 est conservé même hors ligne, avec
  // { ok: false, reachable: false, status: 'offline' } dans le corps.
  // Les appelants existants (UI, smoke) testent ok/reachable, pas le statut
  // HTTP ; passer à 503 casserait ces appelants. Ne pas changer sans eux.
  if (normalizedSubPath === '/api/health') {
    if (method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    const checkedAt = new Date().toISOString();
    try {
      const healthRes = await fetchFn(`${baseUrl}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(1500),
      });
      if (!healthRes.ok) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: false,
            reachable: false,
            status: 'offline',
            models: [],
            error: `Ollama HTTP ${healthRes.status}`,
            checkedAt,
          })
        );
        return true;
      }
      const healthBuf = await readBoundedResponseBuffer(
        healthRes,
        Math.min(maxResponseBytes, 512 * 1024),
        1500
      );
      const data = JSON.parse(healthBuf.toString('utf8')) as {
        models?: Array<{ name?: string }>;
      };
      const models = Array.isArray(data?.models)
        ? data.models
            .map((m) => m?.name)
            .filter((n): n is string => typeof n === 'string' && n.length > 0)
        : [];
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          reachable: true,
          status: 'active',
          models,
          checkedAt,
        })
      );
    } catch {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: false,
          reachable: false,
          status: 'offline',
          models: [],
          error: 'Ollama hors ligne.',
          checkedAt,
        })
      );
    }
    return true;
  }

  const check = isAllowedOllamaProxyRequest(method, req.url);
  if (!check.allowed || !check.subPath) {
    sendJsonError(res, check.statusCode, check.error || 'Route Ollama non autorisée.');
    return true;
  }

  const resolveQuota = (envKey: string, defaultLimit: number): number => {
    const raw = env[envKey];
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 1) {
        return Math.floor(parsed);
      }
    }
    return getConfiguredHourlyQuota(envKey, defaultLimit);
  };

  if (method === 'GET') {
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'ollama-proxy-read',
        resolveQuota('OLLAMA_READ_RATE_LIMIT_PER_HOUR', 600)
      )
    ) {
      return true;
    }
  } else if (method === 'POST') {
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'ollama-proxy',
        resolveQuota('OLLAMA_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }

    const clHeader = req.headers['content-length'];
    if (typeof clHeader === 'string' && clHeader.trim()) {
      const contentLength = Number.parseInt(clHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > MAX_OLLAMA_BODY_BYTES) {
        sendJsonError(
          res,
          413,
          'Charge utile Ollama trop volumineuse (maximum autorisé : 1 Mo).'
        );
        return true;
      }
    }
  }

  const subPath = check.subPath;
  const targetUrl = `${baseUrl}${subPath}`;
  const timeoutMs = resolveOllamaUpstreamTimeoutMs(subPath, env);

  try {
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const bodyBuffer = hasBody ? await readBoundedBuffer(req, MAX_OLLAMA_BODY_BYTES) : undefined;

    if (hasBody && bodyBuffer && bodyBuffer.length > 0) {
      try {
        JSON.parse(bodyBuffer.toString('utf8'));
      } catch {
        sendJsonError(res, 400, 'Corps JSON Ollama invalide.');
        return true;
      }
    }

    const headers: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') {
      headers['content-type'] = req.headers['content-type'];
    }
    if (typeof req.headers['accept'] === 'string') {
      headers['accept'] = req.headers['accept'];
    }

    const ensureResult = await ensureOllamaFn({ baseUrl });
    if (!ensureResult.running) {
      sendOllamaUnavailableJson(res, baseUrl, ensureResult.error);
      return true;
    }

    const requestInit: RequestInit = {
      method,
      headers,
      body: bodyBuffer && bodyBuffer.length > 0 ? new Uint8Array(bodyBuffer) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    };

    let upstreamRes: Response;
    try {
      upstreamRes = await fetchFn(targetUrl, requestInit);
    } catch (upstreamErr) {
      // Seules les requêtes GET idempotentes sont rejouées : rejouer un
      // POST /api/generate ou /api/chat exécuterait la génération deux fois.
      if (isConnectionFailure(upstreamErr) && method === 'GET') {
        const recovery = await ensureOllamaFn({ baseUrl });
        if (!recovery.running) {
          sendOllamaUnavailableJson(res, baseUrl, recovery.error);
          return true;
        }
        upstreamRes = await fetchFn(targetUrl, {
          ...requestInit,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } else {
        throw upstreamErr;
      }
    }

    const contentType = upstreamRes.headers.get('content-type') || 'application/json';
    const responseBuffer = await readBoundedResponseBuffer(upstreamRes, maxResponseBytes, timeoutMs);

    res.statusCode = upstreamRes.status;
    res.setHeader('Content-Type', contentType);
    res.end(responseBuffer);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    if (err instanceof OllamaResponseTooLargeError) {
      sendJsonError(res, 502, err.message);
      return true;
    }
    if (
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError')
    ) {
      sendJsonError(
        res,
        504,
        `Délai dépassé lors de la requête vers Ollama (${Math.round(timeoutMs / 1000)} s).`
      );
      return true;
    }

    const fallbackMsg = err instanceof Error ? err.message : undefined;
    sendOllamaUnavailableJson(res, baseUrl, fallbackMsg);
  }
  return true;
}

