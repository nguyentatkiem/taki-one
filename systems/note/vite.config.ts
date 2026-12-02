import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Cho phép vỏ TAKI ONE nhúng khung khi có TAKI_ONE_ORIGIN (BRIDGE_CONTRACT §3); không có thì chặn nhúng.
const origins = (process.env.TAKI_ONE_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const frameHeaders = { 'Content-Security-Policy': `frame-ancestors 'self'${origins.length ? ' ' + origins.join(' ') : ''}`, ...(origins.length ? {} : { 'X-Frame-Options': 'SAMEORIGIN' }) };
export default defineConfig({
  plugins: [react()],
  server: { headers: frameHeaders },
  preview: { headers: frameHeaders },
  test: { globals: true, environment: 'node', include: ['test/unit/**/*.test.ts'] },
} as any);
