import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnvFiles } from '../server/env.ts';
import { handleScrapingRequest } from '../server/handlers/scrapingHandler.ts';

export {
  NEWS_CATEGORIES,
  type NewsCategory,
  normalizeNewsCategory,
  type NewsSourceConfig,
  type BroadcastNewsCategory,
  type NewsSourceProvider,
  type WorldNewsQuotaStatus,
  type ClusterArticle,
  type RawNewsItem,
  type NewsGroupItem,
  extractEventDateHint,
  groupSimilarNews,
  getCustomSourcesFilePath,
  loadCustomSources,
  saveCustomSource,
  resolveWorldNewsApiKey,
  getWorldNewsQuotaStatus,
  mapWorldNewsCategory,
  loadConfiguredSources,
  fetchFeedLimited,
} from '../server/handlers/scrapingHandler.ts';

export function viteScrapingPlugin(): Plugin {
  return {
    name: 'vite-scraping-plugin',
    configureServer(server) {
      loadEnvFiles();
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        try {
          const handled = await handleScrapingRequest(req, res);
          if (!handled) next();
        } catch (err) {
          console.error('[vite-scraping-plugin] Error:', err);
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
