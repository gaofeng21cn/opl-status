import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: __dirname,
  base: '/autocast/pixel/',
  resolve: {
    alias: {
      '@factory-sdk': path.resolve(__dirname, '../factory-sdk'),
    },
  },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5185,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(__dirname, '../dist/public-assets/autocast/pixel'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          pixi: ['pixi.js'],
        },
      },
    },
  },
});
