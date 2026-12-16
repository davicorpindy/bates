import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  cacheDir: path.resolve(rootDir, 'node_modules/.cache'),
  resolve: {
    alias: {
      '@bates/core/qr': path.resolve(rootDir, 'packages/core/src/qr.ts'),
      '@bates/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@bates/graph': path.resolve(rootDir, 'packages/graph/src/index.ts'),
      '@bates/export': path.resolve(rootDir, 'packages/export/src/index.ts'),
      '@bates/policy': path.resolve(rootDir, 'packages/policy/src/index.ts'),
      '@bates/release': path.resolve(rootDir, 'packages/release/src/index.ts'),
      '@bates/mcp': path.resolve(rootDir, 'packages/mcp/src/index.ts'),
      '@bates/server': path.resolve(rootDir, 'packages/server/src/index.ts'),
      '@bates/web': path.resolve(rootDir, 'packages/web/src/index.ts'),
      '@bates/cli': path.resolve(rootDir, 'packages/cli/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
  },
});
