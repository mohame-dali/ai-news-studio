import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { loadEnvFiles } from './server/env.ts';
import { createApiMiddleware } from './server/apiRouter.ts';
import dyadComponentTagger from '@dyad-sh/react-vite-component-tagger';

export function evaluateDevBindExposure(
  host: string | boolean | undefined,
  accessToken?: string | null
): {
  normalizedHost: string;
  isLoopback: boolean;
  authConfigured: boolean;
  exposedWithoutAuth: boolean;
  warning?: string;
} {
  const rawHost = typeof host === 'string' ? host.trim().toLowerCase() : host === true ? '0.0.0.0' : '127.0.0.1';
  const normalizedHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1).trim() : rawHost || '127.0.0.1';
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
            `[AI News Studio] AVERTISSEMENT SÉCURITÉ (dev) : Vite écoute sur "${normalizedHost}" ` +
            `(non-loopback) sans STUDIO_ACCESS_TOKEN défini. Configurez STUDIO_ACCESS_TOKEN ` +
            `ou utilisez "npm run dev:local" (127.0.0.1) pour un accès strictement local.`,
        }
      : {}),
  };
}

function warnIfDevBindExposed(host: string | boolean | undefined, accessToken?: string): void {
  const evaluation = evaluateDevBindExposure(host, accessToken);
  if (evaluation.exposedWithoutAuth && evaluation.warning) {
    console.warn(evaluation.warning);
  }
}

function viteSharedApiPlugin(): Plugin {
  return {
    name: 'vite-shared-api-router',
    configureServer(server) {
      loadEnvFiles(process.cwd());
      warnIfDevBindExposed(server.config.server.host, process.env.STUDIO_ACCESS_TOKEN);
      server.middlewares.use(createApiMiddleware());
      if (server.httpServer) {
        if ('requestTimeout' in server.httpServer) {
          server.httpServer.requestTimeout = 300_000;
          server.httpServer.headersTimeout = 65_000;
          server.httpServer.keepAliveTimeout = 60_000;
          server.httpServer.timeout = 0;
        }
        server.httpServer.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') {
            console.error(
              `[AI News Studio] Erreur : le port 3000 est déjà utilisé (EADDRINUSE). ` +
                `Arrêtez l'autre serveur en cours d'exécution (ex. \`npm start\` ou une autre instance \`npm run dev\`) puis réessayez.`
            );
          }
        });
      }
    },
  };
}

export default defineConfig(() => {
  loadEnvFiles(process.cwd(), true);

  return {
    plugins: [dyadComponentTagger(), 
      react(),
      tailwindcss(),
      viteSharedApiPlugin(),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: process.env.HOST?.trim() || '127.0.0.1',
      port: 3000,
      strictPort: true,
      allowedHosts: process.env.VITE_ALLOWED_HOSTS ? process.env.VITE_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean) : undefined,
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                priority: 40,
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              },
              {
                name: 'vendor-icons',
                priority: 35,
                test: /[\\/]node_modules[\\/](@ant-design[\\/]icons(-svg)?|@heroicons[\\/]react)[\\/]/,
              },
              {
                name: 'vendor-rc',
                priority: 32,
                test: /[\\/]node_modules[\\/](@rc-component|rc-|@ant-design[\\/](cssinjs|cssinjs-utils|fast-color|colors|react-slick)|@ctrl[\\/]tinycolor|@emotion|stylis|compute-scroll-into-view|scroll-into-view-if-needed|throttle-debounce|classnames)[\\/]/,
              },
              {
                name: 'vendor-antd',
                priority: 30,
                test: /[\\/]node_modules[\\/](antd|@ant-design)[\\/]/,
              },
              {
                name: 'vendor-viz',
                priority: 25,
                test: /([\\/]node_modules[\\/](d3|d3-.*|topojson-client|roughjs|path-data-parser|points-on-curve|points-on-path)[\\/]|world-europe-france\.topo\.json)/,
              },
              {
                name: 'vendor-animejs',
                priority: 25,
                test: /[\\/]node_modules[\\/]animejs[\\/]/,
              },
              {
                name: 'vendor-dnd',
                priority: 25,
                test: /[\\/]node_modules[\\/]@dnd-kit[\\/]/,
              },
              {
                name: 'vendor-core',
                priority: 20,
                test: /[\\/]node_modules[\\/](zustand|zod)[\\/]/,
              },
            ],
          },
        },
      },
    },
  };
});
