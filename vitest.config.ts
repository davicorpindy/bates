import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  cacheDir: path.resolve(rootDir, 'node_modules/.cache'),
  resolve: {
    alias: {
      '@bureauhaus/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@bureauhaus/export': path.resolve(rootDir, 'packages/export/src/index.ts'),
      '@bureauhaus/policy': path.resolve(rootDir, 'packages/policy/src/index.ts'),
      '@bureauhaus/release': path.resolve(rootDir, 'packages/release/src/index.ts'),
      '@bureauhaus/mcp': path.resolve(rootDir, 'packages/mcp/src/index.ts'),
      '@bureauhaus/server': path.resolve(rootDir, 'packages/server/src/index.ts'),
      '@bureauhaus/web': path.resolve(rootDir, 'packages/web/src/index.ts'),
      '@bureauhaus/cli': path.resolve(rootDir, 'packages/cli/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
  },
});
