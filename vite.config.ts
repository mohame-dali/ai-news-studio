import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { loadEnvFiles } from './server/env.ts';
import { createApiMiddleware } from './server/apiRouter.ts';

function viteSharedApiPlugin(): Plugin {
  return {
    name: 'vite-shared-api-router',
    configureServer(server) {
      loadEnvFiles(process.cwd());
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
    plugins: [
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
      host: '0.0.0.0',
      port: 3000,
      strictPort: true,
      allowedHosts: true as const,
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
