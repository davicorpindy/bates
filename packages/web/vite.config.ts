import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const packageDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: packageDir,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@bureauhaus/core': path.resolve(packageDir, '../core/src/index.ts'),
    },
  },
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
  },
});
