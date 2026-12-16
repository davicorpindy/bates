import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { classifyManualChunk } from './src/vite-chunks.ts';

const packageDir = path.dirname(fileURLToPath(import.meta.url));

const repoDir = path.resolve(packageDir, '../..');
const manifest = JSON.parse(readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as { version: string };
function buildRevision(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return process.env.GITHUB_SHA?.slice(0, 7) ?? '';
  }
}

const revision = buildRevision();
export default defineConfig({
  define: {
    __BATES_BUILD__: JSON.stringify('v' + manifest.version + (revision ? ' · ' + revision : '')),
  },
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
