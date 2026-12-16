import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { classifyManualChunk } from './src/vite-chunks.ts';

const packageDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: packageDir,
  cacheDir: path.resolve(packageDir, '../../node_modules/.cache/vite-web'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@bates/core/qr': path.resolve(packageDir, '../core/src/qr.ts'),
      '@bates/core': path.resolve(packageDir, '../core/src/index.ts'),
      '@bates/graph': path.resolve(packageDir, '../graph/src/index.ts'),
    },
  },
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: classifyManualChunk,
      },
    },
  },
});
