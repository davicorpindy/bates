import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const WORKSPACE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

const WORKSPACE_PACKAGES = [
  'core',
  'export',
  'policy',
  'release',
  'mcp',
  'server',
  'web',
  'cli',
] as const;

async function readRepoFile(relPath: string): Promise<string> {
  return fs.readFile(path.join(WORKSPACE_ROOT, relPath), 'utf8');
}

function getStageBlock(dockerfile: string, stageName: string): string {
  const escaped = stageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startRegex = new RegExp(`^FROM\\s+[^\\n]+\\s+AS\\s+${escaped}\\b`, 'm');
  const startMatch = startRegex.exec(dockerfile);
  if (!startMatch) {
    throw new Error(`Stage "${stageName}" not found in Dockerfile`);
  }
  const rest = dockerfile.slice(startMatch.index);
  const nextFrom = /^FROM\s+/m.exec(rest.slice(startMatch[0].length));
  return nextFrom
    ? rest.slice(0, startMatch[0].length + nextFrom.index)
    : rest;
}

describe('Docker BuildKit & Compose configuration', () => {
  it('excludes non-runtime, build outputs, docs, tests, and secrets in .dockerignore', async () => {
    const dockerignore = await readRepoFile('.dockerignore');
    const lines = dockerignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    const requiredEntries = [
      '.git',
      '.worktrees',
      '.bureauhaus',
      'node_modules',
      '**/node_modules',
      '**/dist',
      '**/dist-web',
      '**/*.tsbuildinfo',
      'docs',
      '*.md',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      'coverage',
      '.env',
      '.env.*',
      '!.env.docker.example',
      '*.log',
      '.DS_Store',
      'docker/',
    ];

    for (const entry of requiredEntries) {
      expect(lines).toContain(entry);
    }
  });

  it('defines a BuildKit multi-stage Dockerfile with isolated parallel backend/web DAG and cache mounts', async () => {
    const dockerfile = await readRepoFile('Dockerfile');
    expect(dockerfile.startsWith('# syntax=docker/dockerfile:1.7')).toBe(true);
    expect(dockerfile).toContain('ARG NODE_IMAGE=node:24-slim');

    const baseStage = getStageBlock(dockerfile, 'base');
    expect(baseStage).toContain('FROM ${NODE_IMAGE} AS base');
    expect(baseStage).toContain('WORKDIR /app');

    for (const depStageName of ['deps', 'prod-deps'] as const) {
      const stage = getStageBlock(dockerfile, depStageName);
      expect(stage).toContain('FROM base AS ' + depStageName);
      expect(stage).toContain('COPY package.json package-lock.json ./');
      for (const pkg of WORKSPACE_PACKAGES) {
        expect(stage).toContain(
          `COPY packages/${pkg}/package.json ./packages/${pkg}/package.json`,
        );
      }
      expect(stage).toContain('--mount=type=cache,target=/root/.npm');
    }

    const depsStage = getStageBlock(dockerfile, 'deps');
    expect(depsStage).toContain('npm ci --no-audit --no-fund');
    expect(depsStage).not.toContain('--omit=dev');

    const prodDepsStage = getStageBlock(dockerfile, 'prod-deps');
    expect(prodDepsStage).toContain('npm ci --omit=dev --no-audit --no-fund');

    const buildCore = getStageBlock(dockerfile, 'build-core');
    expect(buildCore).toContain('FROM deps AS build-core');
    expect(buildCore).toContain('COPY tsconfig.base.json tsconfig.json ./');
    expect(buildCore).toContain('COPY packages/core ./packages/core');
    expect(buildCore).toContain('RUN npx tsc -b packages/core');

    const buildBackend = getStageBlock(dockerfile, 'build-backend');
    expect(buildBackend).toContain('FROM build-core AS build-backend');
    for (const pkg of ['export', 'policy', 'release', 'mcp', 'server', 'cli'] as const) {
      expect(buildBackend).toContain(`COPY packages/${pkg} ./packages/${pkg}`);
    }
    expect(buildBackend).not.toContain('packages/web');
    expect(buildBackend).toContain('RUN npx tsc -b packages/cli');

    const buildWeb = getStageBlock(dockerfile, 'build-web');
    expect(buildWeb).toContain('FROM build-core AS build-web');
    expect(buildWeb).toContain('COPY packages/web ./packages/web');
    for (const pkg of ['export', 'policy', 'release', 'mcp', 'server', 'cli'] as const) {
      expect(buildWeb).not.toContain(`packages/${pkg}`);
    }
    expect(buildWeb).toContain('RUN npm run build:web');
  });

  it('hardens the runtime stage with least-volatile COPY order, node user, tini, and curl-free Node HEALTHCHECK', async () => {
    const dockerfile = await readRepoFile('Dockerfile');
    const runtime = getStageBlock(dockerfile, 'runtime');

    expect(runtime).toContain('FROM ${NODE_IMAGE} AS runtime');
    expect(runtime).toContain('git tini ca-certificates');
    expect(runtime).not.toContain('curl');
    expect(runtime).toContain('NODE_ENV=production');
    expect(runtime).toContain('BUREAUHAUS_HOST=0.0.0.0');
    expect(runtime).toContain('BUREAUHAUS_ALLOW_NON_LOOPBACK=1');
    expect(runtime).toContain('BUREAUHAUS_ALLOWED_HOSTS=lan');
    expect(runtime).toContain('BUREAUHAUS_ALLOWED_ORIGINS=same-host');
    expect(runtime).toContain('BUREAUHAUS_AUTH_TOKEN_DIR=/data/.bureauhaus');
    expect(runtime).toContain('BUREAUHAUS_PROJECTS_FILE=/data/.bureauhaus/projects.json');
    expect(runtime).toContain('BUREAUHAUS_NO_AUTO_UI=1');

    const expectedCopyOrder = [
      'COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules',
      'COPY --from=prod-deps --chown=node:node /app/package.json ./package.json',
      ...WORKSPACE_PACKAGES.map(
        (pkg) =>
          `COPY --from=prod-deps --chown=node:node /app/packages/${pkg}/package.json ./packages/${pkg}/package.json`,
      ),
      'COPY --from=build-core --chown=node:node /app/packages/core/dist ./packages/core/dist',
      ...(['export', 'policy', 'release', 'mcp', 'server', 'cli'] as const).map(
        (pkg) =>
          `COPY --from=build-backend --chown=node:node /app/packages/${pkg}/dist ./packages/${pkg}/dist`,
      ),
      'COPY --from=build-web --chown=node:node /app/packages/web/dist-web ./packages/web/dist-web',
    ];

    let previousIdx = -1;
    for (const copyLine of expectedCopyOrder) {
      const idx = runtime.indexOf(copyLine);
      expect(idx, `Missing runtime COPY line: ${copyLine}`).toBeGreaterThan(previousIdx);
      previousIdx = idx;
    }

    expect(runtime).toContain('USER node');
    expect(runtime).toContain('VOLUME ["/data"]');
    expect(runtime).toContain('EXPOSE 8767');
    expect(runtime).toContain(
      "HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3",
    );
    expect(runtime).toContain("fetch('http://127.0.0.1:8767/api/health')");
    expect(runtime).toContain('ENTRYPOINT ["/usr/bin/tini", "--"]');
    expect(runtime).toContain(
      'CMD ["node", "/app/packages/cli/dist/index.js", "serve", "--host", "0.0.0.0", "--port", "8767", "--db", "/data/.bureauhaus/bureauhaus.db", "--artifacts", "/data/.bureauhaus/artifacts", "--static-dir", "/app/packages/web/dist-web"]',
    );
  });

  it('copies vendored pstack skills into runtime and preserves vendor/pstack/**/*.md in .dockerignore', async () => {
    const [dockerfile, dockerignore] = await Promise.all([
      readRepoFile('Dockerfile'),
      readRepoFile('.dockerignore'),
    ]);
    const runtime = getStageBlock(dockerfile, 'runtime');
    expect(runtime).toContain('COPY --chown=node:node vendor/pstack ./vendor/pstack');

    const lines = dockerignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    const mdIgnoreIdx = lines.indexOf('*.md');
    const pstackIncludeIdx = lines.indexOf('!vendor/pstack/**/*.md');
    expect(mdIgnoreIdx).toBeGreaterThanOrEqual(0);
    expect(pstackIncludeIdx).toBeGreaterThan(mdIgnoreIdx);
    expect(lines).not.toContain('vendor/pstack');
    expect(lines).not.toContain('vendor/pstack/');
    expect(lines).not.toContain('vendor/pstack/LICENSE');
    expect(lines).not.toContain('vendor/pstack/lock.json');
  });

  it('provides valid LAN and Caddy HTTPS VPS Compose configurations and no hardcoded secrets', async () => {
    const [lanRaw, vpsRaw, caddyRaw, envRaw] = await Promise.all([
      readRepoFile('docker-compose.yml'),
      readRepoFile('docker/docker-compose.vps.yml'),
      readRepoFile('docker/Caddyfile.example'),
      readRepoFile('.env.docker.example'),
    ]);

    const lan = parseYaml(lanRaw) as {
      services: {
        bureauhaus: {
          ports: string[];
          volumes: string[];
          environment: Record<string, string>;
        };
      };
      volumes: Record<string, unknown>;
    };
    expect(lan.services.bureauhaus.ports).toEqual(['${BUREAUHAUS_PORT:-8767}:8767']);
    expect(lan.services.bureauhaus.volumes).toContain('bureauhaus_data:/data');
    expect(lan.services.bureauhaus.environment.BUREAUHAUS_ALLOW_NON_LOOPBACK).toBe('1');
    expect(lan.volumes).toHaveProperty('bureauhaus_data');

    // Strip Compose `!reset` YAML tag for standard YAML parsing while asserting it is present
    expect(vpsRaw).toContain('ports: !reset []');
    const vps = parseYaml(vpsRaw.replace('!reset ', '')) as {
      services: {
        bureauhaus: {
          ports: unknown[];
          expose: string[];
          environment: Record<string, string>;
        };
        caddy: {
          image: string;
          ports: string[];
          volumes: string[];
        };
      };
    };
    expect(vps.services.bureauhaus.ports).toEqual([]);
    expect(vps.services.bureauhaus.expose).toContain('8767');
    expect(vps.services.bureauhaus.environment.BUREAUHAUS_TRUST_PROXY).toContain('1');
    expect(vps.services.bureauhaus.environment.BUREAUHAUS_REQUIRE_AUTH_READ).toContain('1');
    expect(vps.services.caddy.image).toBe('caddy:2-alpine');
    expect(vps.services.caddy.ports).toEqual(['80:80', '443:443']);
    expect(vps.services.caddy.volumes).toContain('./docker/Caddyfile:/etc/caddy/Caddyfile:ro');

    expect(caddyRaw).toContain('reverse_proxy bureauhaus:8767');
    expect(caddyRaw).toContain('flush_interval -1');

    // Ensure no hardcoded tokens or 32+ char hex secrets exist in any Docker/env config
    const secretHexPattern = /BUREAUHAUS_TOKEN\s*[:=]\s*["']?[0-9a-f]{16,}/i;
    for (const content of [lanRaw, vpsRaw, caddyRaw, envRaw]) {
      expect(content).not.toMatch(secretHexPattern);
    }
    expect(envRaw).toContain('BUREAUHAUS_TOKEN=\n');
  });
});
