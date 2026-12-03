import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ plugins: [react()], base: '/', server: { host: '127.0.0.1', port: 5176, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4320', '/mcp': { target: 'http://127.0.0.1:4320', changeOrigin: true } } }, build: { outDir: 'dist-tasks', rollupOptions: { input: 'tasks.html' }, chunkSizeWarningLimit: 1500 } });
