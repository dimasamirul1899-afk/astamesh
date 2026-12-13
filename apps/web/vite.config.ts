import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Proxy dev/preview ke engine agar UI same-origin (engine tidak mengirim CORS).
// Di produksi, engine menyajikan SPA dari origin yang sama atau proxy setara.
const engineTarget = process.env.VITE_ENGINE_PROXY ?? 'http://127.0.0.1:8787';
const proxy = {
  '/api': { target: engineTarget, changeOrigin: true },
  '/ws': { target: engineTarget, ws: true, changeOrigin: true },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, host: true, proxy },
  preview: { port: 4173, host: true, proxy },
});
