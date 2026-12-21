import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnvFiles } from '../server/env.ts';
import { handleTranscodeRequest } from '../server/handlers/transcodeHandler.ts';

export {
  ANFS_MAGIC,
  type FrameSequenceHeader,
  type JsonFrameSequencePayload,
  probeMedia,
  validateFrameSequenceHeader,
  parseFrameSequenceStreamToWorkDir,
  writeJsonFrameSequenceToWorkDir,
  muxFrameSequenceToMp4,
} from '../server/handlers/transcodeHandler.ts';

export function viteTranscodePlugin(): Plugin {
  return {
    name: 'vite-plugin-ffmpeg-transcode',
    configureServer(server) {
      loadEnvFiles();
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        try {
          const handled = await handleTranscodeRequest(req, res);
          if (!handled) next();
        } catch (err) {
          console.error('[vite-plugin-ffmpeg-transcode] Error:', err);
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
