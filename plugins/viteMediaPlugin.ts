import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleMediaRequest } from '../server/handlers/mediaHandler.ts';

export type { OpenverseMediaItem } from '../server/handlers/mediaHandler.ts';

export function viteMediaPlugin(): Plugin {
  return {
    name: 'vite-media-plugin',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        try {
          const handled = await handleMediaRequest(req, res);
          if (!handled) next();
        } catch (err) {
          console.error('[vite-media-plugin] Error:', err);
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
