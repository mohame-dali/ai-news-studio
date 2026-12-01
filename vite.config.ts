import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { viteScrapingPlugin } from './plugins/viteScrapingPlugin.ts';
import { viteTtsPlugin } from './plugins/viteTtsPlugin.ts';
import { viteMediaPlugin } from './plugins/viteMediaPlugin.ts';
import { viteTranscodePlugin } from './plugins/viteTranscodePlugin.ts';
import { viteOllamaProxyPlugin } from './plugins/viteOllamaProxyPlugin.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }

  return {
    plugins: [
      react(),
      tailwindcss(),
      viteScrapingPlugin(),
      viteTtsPlugin(),
      viteMediaPlugin(),
      viteTranscodePlugin(),
      viteOllamaProxyPlugin(),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
  };
});
