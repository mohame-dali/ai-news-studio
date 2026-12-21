import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleTtsRequest } from '../server/handlers/ttsHandler.ts';

export function viteTtsPlugin(): Plugin {
  return {
    name: 'vite-tts-plugin',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        try {
          const handled = await handleTtsRequest(req, res);
          if (!handled) next();
        } catch (err) {
          console.error('[vite-tts-plugin] Error:', err);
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
