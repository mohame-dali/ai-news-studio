import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { loadEnvFiles } from './env.ts';
import { handleHealthRequest } from './handlers/healthHandler.ts';
import { handleNewsRequest } from './handlers/newsHandler.ts';
import { handleScrapingRequest } from './handlers/scrapingHandler.ts';
import { handleTtsRequest } from './handlers/ttsHandler.ts';
import { handleMediaRequest } from './handlers/mediaHandler.ts';
import { handleExportAuthRequest } from './handlers/exportAuthHandler.ts';
import { handleTranscodeRequest } from './handlers/transcodeHandler.ts';
import { handleOllamaProxyRequest } from './handlers/ollamaProxyHandler.ts';
import { handleYouTubeRequest } from './handlers/youtubeHandler.ts';
import { handleFinanceRequest } from './handlers/financeHandler.ts';
import { handleScriptContextRequest } from './handlers/scriptContextHandler.ts';

/**
 * Shared Node HTTP API router used by both Vite dev middleware (`plugins/*`)
 * and the standalone production server (`server.ts`).
 */
export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  loadEnvFiles();

  const url = new URL(req.url, 'http://127.0.0.1:3000');
  if (!url.pathname.startsWith('/api/')) {
    return false;
  }

  if (await handleHealthRequest(req, res)) return true;
  if (await handleNewsRequest(req, res)) return true;
  if (await handleScrapingRequest(req, res)) return true;
  if (await handleTtsRequest(req, res)) return true;
  if (await handleMediaRequest(req, res)) return true;
  if (await handleFinanceRequest(req, res)) return true;
  if (await handleScriptContextRequest(req, res)) return true;
  if (await handleExportAuthRequest(req, res)) return true;
  if (await handleTranscodeRequest(req, res)) return true;
  if (await handleOllamaProxyRequest(req, res)) return true;
  if (await handleYouTubeRequest(req, res)) return true;

  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ success: false, error: 'Route API introuvable.' }));
  return true;
}

export function createApiMiddleware() {
  loadEnvFiles();
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    try {
      const handled = await handleApiRequest(req, res);
      if (!handled) {
        next();
      }
    } catch (err) {
      console.error('[API Router] Unhandled error:', err);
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
  };
}
