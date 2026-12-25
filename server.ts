import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL, pathToFileURL } from 'node:url';
import { loadEnvFiles } from './server/env.ts';
import { handleApiRequest } from './server/apiRouter.ts';
import type { DnsLookupFn } from './server/safeFetch.ts';
import { shutdownKokoroWorkerForTesting } from './server/handlers/ttsHandler.ts';
import { ensureOllamaRunning } from './server/lib/ollamaProcessManager.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

export interface AppServerOptions {
  distDir?: string;
  cwd?: string;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
}

function sendFileResponse(
  res: ServerResponse,
  filePath: string,
  mimeType: string,
  method: string,
  cacheControl: string
): void {
  const stat = fs.statSync(filePath);
  res.statusCode = 200;
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Length', stat.size);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', cacheControl);

  if (method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Erreur de lecture du fichier statique.' }));
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

/**
 * Creates the standalone Node HTTP server mounting all `/api/*` handlers
 * plus static asset serving & SPA fallback from `dist/`.
 */
export function createAppServer(options: AppServerOptions = {}): http.Server {
  const cwd = options.cwd || process.cwd();
  loadEnvFiles(cwd);

  const resolvedDistDir = path.resolve(options.distDir || path.resolve(cwd, 'dist'));

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");

      const handledApi = await handleApiRequest(
        req,
        res,
        options.fetchImpl || options.lookupImpl
          ? { fetchImpl: options.fetchImpl, lookupImpl: options.lookupImpl }
          : undefined
      );
      if (handledApi) return;

      const method = req.method || 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée.' }));
        return;
      }

      const rawUrl = req.url || '/';
      const rawPathOnly = rawUrl.split('?')[0].split('#')[0];

      let rawDecodedPath = '/';
      try {
        rawDecodedPath = decodeURIComponent(rawPathOnly);
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Chemin URL invalide.' }));
        return;
      }

      if (rawDecodedPath.includes('\0') || rawDecodedPath.includes('\\')) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Chemin non autorisé.' }));
        return;
      }

      if (rawDecodedPath.split('/').some((segment) => segment === '..')) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Accès interdit hors du dossier public.' }));
        return;
      }

      const parsedUrl = new URL(rawUrl, 'http://127.0.0.1:3000');

      let decodedPathname = '/';
      try {
        decodedPathname = decodeURIComponent(parsedUrl.pathname);
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Chemin URL invalide.' }));
        return;
      }

      if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Chemin non autorisé.' }));
        return;
      }

      const safeRelativePath = decodedPathname.replace(/^\/+/, '');
      const candidatePath = path.resolve(resolvedDistDir, safeRelativePath);
      const isInsideDist =
        candidatePath === resolvedDistDir ||
        candidatePath.startsWith(resolvedDistDir + path.sep);

      if (!isInsideDist) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Accès interdit hors du dossier public.' }));
        return;
      }

      let targetFile = candidatePath;
      if (fs.existsSync(targetFile) && fs.statSync(targetFile).isDirectory()) {
        targetFile = path.resolve(targetFile, 'index.html');
      }

      if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
        const realDist = fs.realpathSync(resolvedDistDir);
        const realTarget = fs.realpathSync(targetFile);
        if (realTarget !== realDist && !realTarget.startsWith(realDist + path.sep)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: 'Accès interdit hors du dossier public.' }));
          return;
        }
        const ext = path.extname(targetFile).toLowerCase();
        if (ext === '.map') {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: 'Ressource introuvable.' }));
          return;
        }
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
        const isHtml = ext === '.html';
        const cacheControl = isHtml
          ? 'no-cache'
          : targetFile.includes(`${path.sep}assets${path.sep}`)
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600';
        sendFileResponse(res, targetFile, mimeType, method, cacheControl);
        return;
      }

      // If the requested path looks like a concrete static asset with an extension, return 404
      if (path.extname(decodedPathname)) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'Ressource introuvable.' }));
        return;
      }

      // SPA fallback to dist/index.html
      const indexHtmlPath = path.resolve(resolvedDistDir, 'index.html');
      if (fs.existsSync(indexHtmlPath) && fs.statSync(indexHtmlPath).isFile()) {
        sendFileResponse(res, indexHtmlPath, 'text/html; charset=utf-8', method, 'no-cache');
        return;
      }

      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          error: 'Build frontend absent (`dist/index.html`). Exécutez `npm run build`.',
        })
      );
    } catch (err) {
      console.error('[Production Server] Error:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            error: 'Erreur serveur interne.',
          })
        );
      }
    }
  });

  // Allow long-running 60s video uploads and FFmpeg muxing without premature socket cutoff
  server.requestTimeout = 300_000;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 60_000;
  server.timeout = 0;

  return server;
}

export interface BindExposureEvaluation {
  normalizedHost: string;
  isLoopback: boolean;
  authConfigured: boolean;
  exposedWithoutAuth: boolean;
  warning?: string;
}

/**
 * Evaluates whether binding the standalone HTTP server to `host` with the given
 * `accessToken` exposes API routes beyond loopback without authentication.
 * Never includes the secret token value in the returned object or warning.
 */
export function evaluateBindExposure(
  host?: string | null,
  accessToken?: string | null
): BindExposureEvaluation {
  const rawTrimmed = typeof host === 'string' ? host.trim() : '';
  const lower = rawTrimmed.toLowerCase();
  const unwrapped =
    lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1).trim() : lower;
  const normalizedHost = unwrapped || '127.0.0.1';

  const isLoopback =
    normalizedHost === '127.0.0.1' ||
    normalizedHost === 'localhost' ||
    normalizedHost === '::1' ||
    normalizedHost === '::ffff:127.0.0.1' ||
    /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(normalizedHost);

  const authConfigured = typeof accessToken === 'string' && accessToken.trim().length > 0;
  const exposedWithoutAuth = !isLoopback && !authConfigured;

  return {
    normalizedHost,
    isLoopback,
    authConfigured,
    exposedWithoutAuth,
    ...(exposedWithoutAuth
      ? {
          warning:
            `[AI News Studio] AVERTISSEMENT SÉCURITÉ : le serveur écoute sur "${normalizedHost}" ` +
            `(non-loopback) sans STUDIO_ACCESS_TOKEN défini. Configurez STUDIO_ACCESS_TOKEN ` +
            `ou utilisez HOST=127.0.0.1 pour limiter l'accès au poste local.`,
        }
      : {}),
  };
}

export function resolveListenPort(rawPort?: string | null): number {
  const trimmed = typeof rawPort === 'string' ? rawPort.trim() : '';
  if (!trimmed) return 3000;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return 3000;
  }
  return parsed;
}

export function createGracefulShutdownHandler(
  server: http.Server,
  options: {
    forceTimeoutMs?: number;
    onBeforeExit?: () => Promise<void>;
    exitFn?: (code: number) => void;
    logFn?: (msg: string) => void;
  } = {}
): (signal: string) => Promise<void> {
  let shuttingDown = false;
  const forceTimeoutMs = options.forceTimeoutMs ?? 5_000;
  const exitFn = options.exitFn ?? ((code: number) => process.exit(code));
  const logFn = options.logFn ?? ((msg: string) => console.log(msg));

  return async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logFn(`[AI News Studio] Arrêt gracieux suite au signal ${signal}...`);

    const forceTimer = setTimeout(() => {
      server.closeAllConnections?.();
      exitFn(0);
    }, forceTimeoutMs);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }

    try {
      await options.onBeforeExit?.();
    } catch {
      // Best-effort worker cleanup before closing HTTP server
    }

    server.closeIdleConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    clearTimeout(forceTimer);
    exitFn(0);
  };
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  loadEnvFiles();
  const port = resolveListenPort(process.env.PORT);
  const rawHost = process.env.HOST?.trim();
  const host = rawHost || '127.0.0.1';
  const exposure = evaluateBindExposure(host, process.env.STUDIO_ACCESS_TOKEN);
  const listenHost =
    exposure.normalizedHost === '::1' ? '::1' : exposure.normalizedHost;
  if (exposure.exposedWithoutAuth) {
    if (process.env.ALLOW_UNAUTHENTICATED_NETWORK_BIND === '1') {
      console.warn(
        `${exposure.warning || '[AI News Studio] AVERTISSEMENT SÉCURITÉ : exposition réseau sans authentification.'} ` +
          `(autorisé explicitement via ALLOW_UNAUTHENTICATED_NETWORK_BIND=1)`
      );
    } else {
      console.error(
        `[AI News Studio] REFUS DE DÉMARRAGE : le serveur ne peut pas écouter sur "${exposure.normalizedHost}" ` +
          `(non-loopback) sans STUDIO_ACCESS_TOKEN défini. Définissez STUDIO_ACCESS_TOKEN, ` +
          `utilisez HOST=127.0.0.1, ou définissez explicitement ALLOW_UNAUTHENTICATED_NETWORK_BIND=1.`
      );
      process.exit(1);
    }
  }
  const server = createAppServer();
  const handleShutdown = createGracefulShutdownHandler(server, {
    onBeforeExit: () => shutdownKokoroWorkerForTesting(),
  });
  process.once('SIGTERM', () => void handleShutdown('SIGTERM'));
  process.once('SIGINT', () => void handleShutdown('SIGINT'));

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[AI News Studio] Erreur : le port ${port} sur ${listenHost} est déjà utilisé (EADDRINUSE). ` +
          `Arrêtez le processus existant (ex. \`npm run dev\` ou un autre serveur sur le port ${port}) ` +
          `ou spécifiez un autre port via \`PORT=3001 npm start\`.`
      );
      process.exit(1);
    }
    console.error('[AI News Studio] Erreur au démarrage du serveur :', err);
    process.exit(1);
  });
  const displayHost = listenHost.includes(':') ? `[${listenHost}]` : listenHost;
  server.listen(port, listenHost, () => {
    console.log(`[AI News Studio] Standalone server listening on http://${displayHost}:${port}`);
    void ensureOllamaRunning()
      .then((result) => {
        if (result.running) {
          console.log(
            result.startedByUs
              ? `[ollama] Ready (auto-started at ${result.baseUrl})`
              : `[ollama] Ready (${result.baseUrl})`
          );
        } else {
          console.warn(
            `[ollama] Auto-start skipped/unavailable: ${result.error || 'unknown reason'}`
          );
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[ollama] Auto-start skipped/unavailable: ${message}`);
      });
  });
}
