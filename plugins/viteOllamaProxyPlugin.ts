import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnvFiles } from '../server/env.ts';
import { handleOllamaProxyRequest } from '../server/handlers/ollamaProxyHandler.ts';

export function viteOllamaProxyPlugin(): Plugin {
  return {
    name: 'vite-ollama-proxy-plugin',
    configureServer(server) {
      loadEnvFiles();
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        try {
          const handled = await handleOllamaProxyRequest(req, res);
          if (!handled) next();
        } catch (err) {
          console.error('[vite-ollama-proxy-plugin] Error:', err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: false,
                error: err instanceof Error ? err.message : String(err),
              })
            );
          }
        }
      });
    },
  };
}
