import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The browser only talks to the API gateway; Vite proxies /api to it in development.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true } } },
});
