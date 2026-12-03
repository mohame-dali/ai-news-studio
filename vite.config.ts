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
      server.httpServer?.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          console.error(
            `[AI News Studio] Erreur : le port 3000 est déjà utilisé (EADDRINUSE). ` +
              `Arrêtez l'autre serveur en cours d'exécution (ex. \`npm start\` ou une autre instance \`npm run dev\`) puis réessayez.`
          );
        }
      });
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
  };
});
