import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = process.env.VITE_API_TARGET || 'http://127.0.0.1:8995';

// Cầu nối TAKI ONE: khi có TAKI_ONE_ORIGIN cho phép vỏ nhúng khung (dev và preview); không có biến thì giữ nguyên.
const origins = (process.env.TAKI_ONE_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
const embedHeaders = origins.length ? { 'Content-Security-Policy': `frame-ancestors 'self' ${origins.join(' ')}` } : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 3995,
    proxy: { '/api': { target: API, changeOrigin: false } },
    headers: embedHeaders,
  },
  preview: { proxy: { '/api': { target: API } }, headers: embedHeaders },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
