import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_TARGET = process.env.LANDROP_SERVER ?? 'http://localhost:7420';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 7421,
    // Same-origin in production (the server serves dist), so the dev server
    // proxies rather than the client knowing two different base URLs.
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/healthz': { target: API_TARGET, changeOrigin: true },
      // Realtime is not optional in dev: job progress, fs.changed and every
      // screen frame arrive over this socket, so without it the dev client
      // looks connected and silently never updates.
      '/ws': { target: API_TARGET, changeOrigin: true, ws: true },
      // The trailing slash matters: a bare '/s' prefix also matches '/src/…',
      // so every dev module request was proxied to the API server, which
      // answered with its SPA fallback and broke `npm run dev:web` entirely.
      '/s/': { target: API_TARGET, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          // Both are large and only needed once a preview opens.
          codemirror: ['codemirror', '@codemirror/state', '@codemirror/view'],
          pdf: ['pdfjs-dist'],
        },
      },
    },
  },
});
