import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import {
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedBuffer,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';

const ALLOWED_OLLAMA_ROUTES: Record<string, Set<string>> = {
  '/api/ollama/tags': new Set(['GET']),
  '/api/ollama/version': new Set(['GET']),
  '/api/ollama/generate': new Set(['POST']),
  '/api/ollama/chat': new Set(['POST']),
};

export async function handleOllamaProxyRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;

  const reqUrl = new URL(req.url, 'http://127.0.0.1:3000');
  if (!reqUrl.pathname.startsWith('/api/ollama')) {
    return false;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  const baseUrl = (
    process.env.OLLAMA_BASE_URL ||
    process.env.OLLAMA_URL ||
    process.env.OLLAMA_HOST ||
    'http://127.0.0.1:11434'
  ).replace(/\/+$/, '');

  if (reqUrl.pathname === '/api/ollama/health') {
    if (req.method !== 'GET') {
      sendJsonError(res, 405, 'Méthode non autorisée. Utilisez GET.');
      return true;
    }
    const checkedAt = new Date().toISOString();
    try {
      const healthRes = await fetch(`${baseUrl}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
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
      const data = (await healthRes.json()) as { models?: Array<{ name?: string }> };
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

  const allowedMethods = ALLOWED_OLLAMA_ROUTES[reqUrl.pathname];
  if (!allowedMethods) {
    sendJsonError(res, 403, 'Route Ollama non autorisée.');
    return true;
  }

  const method = (req.method || 'GET').toUpperCase();
  if (!allowedMethods.has(method)) {
    sendJsonError(res, 405, 'Méthode non autorisée pour cette route Ollama.');
    return true;
  }

  if (method === 'POST') {
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'ollama-proxy',
        getConfiguredHourlyQuota('OLLAMA_RATE_LIMIT_PER_HOUR', 120)
      )
    ) {
      return true;
    }
  }

  const subPath = reqUrl.pathname.replace(/^\/api\/ollama/, '/api');
  const targetUrl = `${baseUrl}${subPath}`;
  const isTagsProbe = reqUrl.pathname === '/api/ollama/tags';
  const timeoutMs = isTagsProbe ? 2500 : 300_000;

  try {
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const bodyBuffer = hasBody ? await readBoundedBuffer(req, 2 * 1024 * 1024) : undefined;

    const headers: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') {
      headers['content-type'] = req.headers['content-type'];
    }
    if (typeof req.headers['accept'] === 'string') {
      headers['accept'] = req.headers['accept'];
    }

    const upstreamRes = await fetch(targetUrl, {
      method,
      headers,
      body: bodyBuffer && bodyBuffer.length > 0 ? new Uint8Array(bodyBuffer) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = upstreamRes.headers.get('content-type') || 'application/json';
    const responseBuffer = Buffer.from(await upstreamRes.arrayBuffer());

    res.statusCode = upstreamRes.status;
    res.setHeader('Content-Type', contentType);
    res.end(responseBuffer);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    if (isTagsProbe) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          reachable: false,
          models: [],
          error: 'Ollama non démarré.',
        })
      );
      return true;
    }

    sendJsonError(res, 503, 'Le serveur Ollama local est inaccessible.');
  }
  return true;
}
