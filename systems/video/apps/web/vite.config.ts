import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = process.env.VITE_API_TARGET || 'http://127.0.0.1:8995';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 3995,
    proxy: { '/api': { target: API, changeOrigin: false } },
  },
  preview: { proxy: { '/api': { target: API } } },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
