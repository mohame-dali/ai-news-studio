import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function viteOllamaProxyPlugin(): Plugin {
  return {
    name: 'vite-ollama-proxy-plugin',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (!req.url) return next();

        const reqUrl = new URL(req.url, 'http://127.0.0.1:3000');
        if (!reqUrl.pathname.startsWith('/api/ollama')) {
          return next();
        }

        const baseUrl = (
          process.env.OLLAMA_BASE_URL ||
          process.env.OLLAMA_URL ||
          process.env.OLLAMA_HOST ||
          'http://127.0.0.1:11434'
        ).replace(/\/+$/, '');

        if (reqUrl.pathname === '/api/ollama/health') {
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
                  baseUrl,
                  error: `Ollama HTTP ${healthRes.status}`,
                  checkedAt,
                })
              );
              return;
            }
            const data = (await healthRes.json()) as { models?: Array<{ name?: string }> };
            const models = Array.isArray(data?.models)
              ? data.models.map((m) => m?.name).filter((n): n is string => typeof n === 'string' && n.length > 0)
              : [];
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: true,
                reachable: true,
                status: 'active',
                models,
                baseUrl,
                checkedAt,
              })
            );
          } catch (err) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: false,
                reachable: false,
                status: 'offline',
                models: [],
                baseUrl,
                error: err instanceof Error ? err.message : `Ollama hors ligne sur ${baseUrl}`,
                checkedAt,
              })
            );
          }
          return;
        }

        const subPath = reqUrl.pathname.replace(/^\/api\/ollama/, '/api') + reqUrl.search;
        const targetUrl = `${baseUrl}${subPath}`;
        const isTagsProbe = reqUrl.pathname === '/api/ollama/tags';
        const timeoutMs = isTagsProbe ? 2500 : 300_000;

        try {
          const method = req.method || 'GET';
          const hasBody = method !== 'GET' && method !== 'HEAD';
          const bodyBuffer = hasBody ? await readRequestBody(req) : undefined;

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
        } catch {
          if (isTagsProbe) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                reachable: false,
                models: [],
                error: `Ollama non démarré sur ${baseUrl}`,
              })
            );
            return;
          }

          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: `Le serveur Ollama est inaccessible sur ${baseUrl}`,
            })
          );
        }
      });
    },
  };
}
