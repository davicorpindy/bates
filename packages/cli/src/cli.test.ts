import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DefaultDagEngine, GitReceiptVerifier, SqliteStore } from '@bates/core';
import { createStatelessHttpMcpHandler } from '@bates/mcp';
import { createBatesServer } from '@bates/server';
import { BATES_CLI_VERSION, runCli } from './index.js';
import { readServerRuntime } from './server-runtime.js';
import { resolveInstalledVersion } from './update-checker.js';

const tempDirs: string[] = [];
const originalProjectsFile = process.env.BATES_PROJECTS_FILE;
const originalAuthTokenDir = process.env.BATES_AUTH_TOKEN_DIR;

beforeEach(async () => {
  const regDir = await makeTempDir('bates-cli-reg-');
  process.env.BATES_PROJECTS_FILE = path.join(regDir, 'projects.json');
  process.env.BATES_AUTH_TOKEN_DIR = path.join(regDir, 'auth');
});

afterEach(async () => {
  if (originalProjectsFile === undefined) {
    delete process.env.BATES_PROJECTS_FILE;
  } else {
    process.env.BATES_PROJECTS_FILE = originalProjectsFile;
  }
  if (originalAuthTokenDir === undefined) {
    delete process.env.BATES_AUTH_TOKEN_DIR;
  } else {
    process.env.BATES_AUTH_TOKEN_DIR = originalAuthTokenDir;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bates-cli-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function execCli(
  argv: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    signal,
  });
  return { code, stdout, stderr };
}

describe('@bates/cli', () => {
  it('supports init, status, export, and directory import end-to-end', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, '.bates', 'bates.db');

    // 1. bates init
    const initRes = await execCli(
      ['init', '--dir', workDir, '--name', 'CLI Test Board'],
      workDir,
    );
    expect(initRes.code).toBe(0);
    expect(initRes.stderr).toEqual([]);
    expect(initRes.stdout.join('\n')).toContain('CLI Test Board');

    const dbStat = await fs.stat(dbPath);
    expect(dbStat.isFile()).toBe(true);

    // Seed a ready card and claim it so status reports both counts and active lease
    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    try {
      await store.createCard(
        { id: 'c_1', title: 'First card', column: 'ready', priority: 'P0' },
        { actor_type: 'user', actor_id: 'operator' },
      );
      await store.claimCard(
        {
          card_id: 'c_1',
          agent_id: 'agent_cli_test',
          session_id: 'sess_cli_test',
          lease_ttl_seconds: 120,
        },
        { actor_type: 'agent', actor_id: 'agent_cli_test' },
      );
      await store.createCard(
        { id: 'c_2', title: 'Second card', column: 'backlog', priority: 'P1' },
        { actor_type: 'user', actor_id: 'operator' },
      );
    } finally {
      await store.close();
    }

    // 2. bates status
    const statusRes = await execCli(['status', '--db', dbPath], workDir);
    expect(statusRes.code).toBe(0);
    const statusOut = statusRes.stdout.join('\n');
    expect(statusOut).toContain('Board: CLI Test Board');
    expect(statusOut).toContain('backlog=1 ready=0 in_progress=1');
    expect(statusOut).toContain('Active leases: 1');
    expect(statusOut).toContain('c_1 -> agent_cli_test');

    // 3. bates export
    const exportDir = path.join(workDir, 'exported');
    const exportRes = await execCli(
      ['export', '--out', exportDir, '--db', dbPath],
      workDir,
    );
    expect(exportRes.code).toBe(0);
    expect(exportRes.stdout.join('\n')).toContain('Exported');
    await expect(fs.stat(path.join(exportDir, 'board.json'))).resolves.toBeDefined();
    await expect(fs.stat(path.join(exportDir, 'cards', 'c_1.md'))).resolves.toBeDefined();

    // 4. bates import <dir> into a fresh DB
    const importedDbPath = path.join(workDir, 'reimported.db');
    const importRes = await execCli(
      ['import', exportDir, '--db', importedDbPath],
      workDir,
    );
    expect(importRes.code).toBe(0);
    expect(importRes.stdout.join('\n')).toContain('Imported 2 cards');

    const importedStatus = await execCli(['status', '--db', importedDbPath], workDir);
    expect(importedStatus.code).toBe(0);
    expect(importedStatus.stdout.join('\n')).toContain('Board: CLI Test Board');
    expect(importedStatus.stdout.join('\n')).toContain('backlog=1');
  });

  it('supports import --from-project-kanban and reflects migrated cards in status', async () => {
    const workDir = await makeTempDir();
    const kanbanPath = path.join(workDir, 'board.json');
    const dbPath = path.join(workDir, 'migrated.db');

    await fs.writeFile(
      kanbanPath,
      JSON.stringify({
        project: 'Bates Dogfood',
        decisions: ['Use SQLite STRICT WAL'],
        versioning: {
          release_train: [
            { version: '0.1.0', bump: 'minor', theme: 'Wave 1', status: 'planned', cards: ['pk_1'] },
          ],
        },
        cards: [
          {
            id: 'pk_1',
            title: 'Foundation',
            column: 'done',
            priority: 'P0',
            track: 'core',
          },
          {
            id: 'pk_2',
            title: 'Build CLI',
            column: 'todo',
            priority: 'P1',
            track: 'cli',
            depends_on: ['pk_1'],
          },
        ],
      }),
      'utf8',
    );

    const importRes = await execCli(
      ['import', '--from-project-kanban', kanbanPath, '--db', dbPath],
      workDir,
    );
    expect(importRes.code).toBe(0);
    expect(importRes.stdout.join('\n')).toContain(
      'Imported 2 cards, 1 decisions, 1 releases, 2 departments (0 drifts)',
    );

    const statusRes = await execCli(['status', '--db', dbPath], workDir);
    expect(statusRes.code).toBe(0);
    const statusOut = statusRes.stdout.join('\n');
    expect(statusOut).toContain('Board: Bates Dogfood');
    expect(statusOut).toContain('ready=1');
    expect(statusOut).toContain('done=1');
  });

  it('supports export --board / --kanvas and import <path> --board / --kanvas', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, '.bates', 'bates.db');

    await execCli(['init', '--dir', workDir, '--name', 'Board JSON CLI'], workDir);
    const store = new SqliteStore(dbPath, { dag_engine: new DefaultDagEngine() });
    try {
      await store.createGroup(
        { id: 'GR', name: 'Graph', prefix: 'GR' },
        { actor_type: 'user', actor_id: 'cli-test' },
      );
      await store.createCard(
        { id: 'GR-1', title: 'Wire graph', group_id: 'GR', column: 'ready' },
        { actor_type: 'user', actor_id: 'cli-test' },
      );
    } finally {
      await store.close();
    }

    const batesExport = await execCli(['export', '--board', '--db', dbPath], workDir);
    expect(batesExport.code).toBe(0);
    expect(batesExport.stdout.join('\n')).toContain('Exported 1 tasks (1 groups)');
    const defaultBoardJson = path.join(workDir, 'bates-board.json');
    expect(await fs.readFile(defaultBoardJson, 'utf8')).toContain('"bates": 1');

    const kanvasPath = path.join(workDir, 'custom-kanvas.json');
    const kanvasExport = await execCli(['export', '--kanvas', kanvasPath, '--db', dbPath], workDir);
    expect(kanvasExport.code).toBe(0);
    expect(await fs.readFile(kanvasPath, 'utf8')).toContain('"kanvas": 1');

    const batesDbPath = path.join(workDir, 'reimported-bates.db');
    const batesImport = await execCli(
      ['import', defaultBoardJson, '--board', '--db', batesDbPath],
      workDir,
    );
    expect(batesImport.code).toBe(0);
    expect(batesImport.stdout.join('\n')).toContain('Imported bates board JSON: 1 new/0 updated groups, 1 new/0 updated cards');

    const kanvasDbPath = path.join(workDir, 'reimported-kanvas.db');
    const kanvasImport = await execCli(
      ['import', kanvasPath, '--kanvas', '--db', kanvasDbPath],
      workDir,
    );
    expect(kanvasImport.code).toBe(0);
    expect(kanvasImport.stdout.join('\n')).toContain('Imported kanvas board JSON: 1 new/0 updated groups, 1 new/0 updated cards');
  });

  it('respects --quiet on serve and shuts down cleanly on AbortSignal', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, 'serve.db');
    const artifactsDir = path.join(workDir, 'artifacts');

    const controller = new AbortController();
    const servePromise = execCli(
      [
        'serve',
        '--port',
        '0',
        '--db',
        dbPath,
        '--artifacts',
        artifactsDir,
        '--token',
        'super-secret-token',
        '--quiet',
      ],
      workDir,
      controller.signal,
    );

    // Allow server startup before aborting
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();

    const serveRes = await servePromise;
    expect(serveRes.code).toBe(0);
    expect(serveRes.stderr).toEqual([]);
    expect(serveRes.stdout).toEqual([]);
  });

  it('serves static SPA directory when --static-dir is passed to serve', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, 'serve-ui.db');
    const artifactsDir = path.join(workDir, 'artifacts');
    const staticDir = path.join(workDir, 'dist-web');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>CLI Served UI</body></html>',
      'utf8',
    );

    const stdout: string[] = [];
    const stderr: string[] = [];
    const controller = new AbortController();
    let resolveListening!: (url: string) => void;
    const listeningPromise = new Promise<string>((resolve) => {
      resolveListening = resolve;
    });

    const servePromise = runCli(
      [
        'serve',
        '--port',
        '0',
        '--db',
        dbPath,
        '--artifacts',
        artifactsDir,
        '--static-dir',
        staticDir,
        '--token',
        'cli-ui-token',
      ],
      {
        cwd: workDir,
        stdout: (line) => {
          stdout.push(line);
          const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(line);
          if (match?.[1]) {
            resolveListening(match[1]);
          }
        },
        stderr: (line) => stderr.push(line),
        signal: controller.signal,
      },
    );

    const baseUrl = await listeningPromise;
    const uiRes = await fetch(`${baseUrl}/`);
    expect(uiRes.status).toBe(200);
    expect(await uiRes.text()).toContain('CLI Served UI');

    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);

    controller.abort();
    const code = await servePromise;
    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain(`ui: ${baseUrl}/ (${staticDir})`);
  });

  it('writes BATES_RUNTIME_FILE on serve startup and exits cleanly on POST /api/system/shutdown', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, 'serve-shutdown.db');
    const artifactsDir = path.join(workDir, 'artifacts');
    const staticDir = path.join(workDir, 'dist-web');
    const runtimeFile = path.join(workDir, 'server-runtime.json');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>Shutdown Runtime Test</body></html>',
      'utf8',
    );

    const prevRuntimeFile = process.env.BATES_RUNTIME_FILE;
    process.env.BATES_RUNTIME_FILE = runtimeFile;

    const controller = new AbortController();
    let resolveListening!: (url: string) => void;
    const listeningPromise = new Promise<string>((resolve) => {
      resolveListening = resolve;
    });

    try {
      const servePromise = runCli(
        [
          'serve',
          '--port',
          '0',
          '--db',
          dbPath,
          '--artifacts',
          artifactsDir,
          '--static-dir',
          staticDir,
          '--token',
          'shutdown-test-token',
        ],
        {
          cwd: workDir,
          stdout: (line) => {
            const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(line);
            if (match?.[1]) {
              resolveListening(match[1]);
            }
          },
          stderr: () => undefined,
          signal: controller.signal,
        },
      );

      const baseUrl = await listeningPromise;
      const runtime = await readServerRuntime(runtimeFile);
      expect(runtime).not.toBeNull();
      expect(runtime?.pid).toBe(process.pid);
      expect(runtime?.static_dir).toBe(staticDir);
      expect(typeof runtime?.ui_build_id).toBe('string');

      const shutdownRes = await fetch(`${baseUrl}/api/system/shutdown`, {
        method: 'POST',
        headers: { Authorization: 'Bearer shutdown-test-token' },
      });
      expect(shutdownRes.status).toBe(200);

      const code = await servePromise;
      expect(code).toBe(0);
      expect(await readServerRuntime(runtimeFile)).toBeNull();
    } finally {
      controller.abort();
      if (prevRuntimeFile === undefined) {
        delete process.env.BATES_RUNTIME_FILE;
      } else {
        process.env.BATES_RUNTIME_FILE = prevRuntimeFile;
      }
    }
  });

  it('persists and reuses global auth-token across init, serve restarts, and bates token', async () => {
    const workDir = await makeTempDir();
    const stateDir = path.join(workDir, '.bates');
    const dbPath = path.join(stateDir, 'bates.db');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const globalAuthDir = process.env.BATES_AUTH_TOKEN_DIR!;

    const prevEnvToken = process.env.BATES_TOKEN;
    delete process.env.BATES_TOKEN;

    try {
      const initRes = await execCli(['init', '--dir', workDir], workDir);
      expect(initRes.code).toBe(0);
      const initTokenLine =
        initRes.stdout.find((line) => line.trim().startsWith('token:')) ?? '';

      const tokenPath = path.join(globalAuthDir, 'auth-token');
      const tokenStat = await fs.stat(tokenPath);
      expect(tokenStat.mode & 0o777).toBe(0o600);
      const persistedToken = (await fs.readFile(tokenPath, 'utf8')).trim();
      expect(persistedToken).toMatch(/^[0-9a-f]{64}$/);
      expect(initTokenLine).toContain(persistedToken);

      const startOnce = async (): Promise<string> => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        const controller = new AbortController();
        let resolveListening!: () => void;
        const listeningPromise = new Promise<void>((resolve) => {
          resolveListening = resolve;
        });

        const servePromise = runCli(
          [
            'serve',
            '--port',
            '0',
            '--db',
            dbPath,
            '--artifacts',
            artifactsDir,
          ],
          {
            cwd: workDir,
            stdout: (line) => {
              stdout.push(line);
              if (line.trim().startsWith('token:')) {
                resolveListening();
              }
            },
            stderr: (line) => stderr.push(line),
            signal: controller.signal,
          },
        );

        try {
          await listeningPromise;
        } finally {
          controller.abort();
        }
        const code = await servePromise;
        expect(code).toBe(0);
        expect(stderr).toEqual([]);
        return stdout.find((line) => line.trim().startsWith('token:')) ?? '';
      };

      const firstTokenLine = await startOnce();
      expect(firstTokenLine).toContain(persistedToken);

      const secondTokenLine = await startOnce();
      expect(secondTokenLine).toContain(persistedToken);

      const cliTokenRes = await execCli(['token'], workDir);
      expect(cliTokenRes.code).toBe(0);
      expect(cliTokenRes.stdout).toEqual([persistedToken]);
    } finally {
      if (prevEnvToken !== undefined) {
        process.env.BATES_TOKEN = prevEnvToken;
      } else {
        delete process.env.BATES_TOKEN;
      }
    }
  });

  it('infers project name on init when --name is omitted', async () => {
    const root = await makeTempDir();
    const pkgRepo = path.join(root, 'scoped-repo');
    const plainRepo = path.join(root, 'plain-folder-name');
    await fs.mkdir(pkgRepo, { recursive: true });
    await fs.mkdir(plainRepo, { recursive: true });
    await fs.writeFile(
      path.join(pkgRepo, 'package.json'),
      JSON.stringify({ name: '@acme/widget-app' }),
      'utf8',
    );

    const pkgInit = await execCli(['init', '--dir', pkgRepo], pkgRepo);
    expect(pkgInit.code).toBe(0);
    expect(pkgInit.stdout.join('\n')).toContain('Initialized Bates board "widget-app"');

    const plainInit = await execCli(['init', '--dir', plainRepo], plainRepo);
    expect(plainInit.code).toBe(0);
    expect(plainInit.stdout.join('\n')).toContain('Initialized Bates board "plain-folder-name"');
  });

  it('supports bates token [--rotate] [--json] and respects BATES_TOKEN', async () => {
    const workDir = await makeTempDir();
    const prevEnvToken = process.env.BATES_TOKEN;
    delete process.env.BATES_TOKEN;

    try {
      const firstJson = await execCli(['token', '--json'], workDir);
      expect(firstJson.code).toBe(0);
      const parsedFirst = JSON.parse(firstJson.stdout.join('\n')) as {
        token: string;
        source: string;
        rotated: boolean;
        token_path: string;
      };
      expect(parsedFirst.token).toMatch(/^[0-9a-f]{64}$/);
      expect(parsedFirst.source).toBe('file');
      expect(parsedFirst.rotated).toBe(false);
      expect(parsedFirst.token_path).toBe(
        path.join(process.env.BATES_AUTH_TOKEN_DIR!, 'auth-token'),
      );

      process.env.BATES_TOKEN = 'env-override-token';
      const envRes = await execCli(['token', '--json'], workDir);
      expect(envRes.code).toBe(0);
      const parsedEnv = JSON.parse(envRes.stdout.join('\n')) as {
        token: string;
        source: string;
        rotated: boolean;
      };
      expect(parsedEnv).toMatchObject({
        token: 'env-override-token',
        source: 'env',
        rotated: false,
      });

      const rotatedPlain = await execCli(['token', '--rotate'], workDir);
      expect(rotatedPlain.code).toBe(0);
      expect(rotatedPlain.stdout[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(rotatedPlain.stdout[0]).not.toBe(parsedFirst.token);

      delete process.env.BATES_TOKEN;
      const afterRotate = await execCli(['token'], workDir);
      expect(afterRotate.code).toBe(0);
      expect(afterRotate.stdout).toEqual([rotatedPlain.stdout[0]]);

      const badPos = await execCli(['token', 'extra'], workDir);
      expect(badPos.code).toBe(1);
      expect(badPos.stderr.join('\n')).toContain('Unexpected positional arguments');
    } finally {
      if (prevEnvToken !== undefined) {
        process.env.BATES_TOKEN = prevEnvToken;
      } else {
        delete process.env.BATES_TOKEN;
      }
    }
  });

  it('supports mcp --project fail-closed validation and dynamic registry routing without creating orphan DBs', async () => {
    const workDir = await makeTempDir();
    const emptyDir = await makeTempDir('bates-mcp-empty-');

    const missingProject = await execCli(['mcp', '--project', 'ghost'], workDir);
    expect(missingProject.code).toBe(1);
    expect(missingProject.stderr.join('\n')).toContain('not registered');

    const conflictFlags = await execCli(
      ['mcp', '--db', path.join(workDir, 'a.db'), '--project', 'ghost'],
      workDir,
    );
    expect(conflictFlags.code).toBe(1);
    expect(conflictFlags.stderr.join('\n')).toContain('Cannot specify both --db and --project');

    const repoDir = path.join(workDir, 'registered-proj');
    await fs.mkdir(repoDir, { recursive: true });
    const initRes = await execCli(['init', '--dir', repoDir, '--name', 'MCP Target'], repoDir);
    expect(initRes.code).toBe(0);

    const projectController = new AbortController();
    const projectMcpPromise = execCli(
      ['mcp', '--project', 'registered-proj', '--no-ui'],
      emptyDir,
      projectController.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    projectController.abort();
    const projectMcpRes = await projectMcpPromise;
    expect(projectMcpRes.code).toBe(0);
    expect(projectMcpRes.stderr).toEqual([]);

    const dynamicController = new AbortController();
    const dynamicMcpPromise = execCli(
      ['mcp', '--no-ui'],
      emptyDir,
      dynamicController.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    dynamicController.abort();
    const dynamicMcpRes = await dynamicMcpPromise;
    expect(dynamicMcpRes.code).toBe(0);
    expect(dynamicMcpRes.stderr).toEqual([]);
    await expect(
      fs.stat(path.join(emptyDir, '.bates', 'bates.db')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('handles help, version, and invalid arguments cleanly', async () => {
    const workDir = await makeTempDir();

    const helpRes = await execCli(['--help'], workDir);
    expect(helpRes.code).toBe(0);
    expect(helpRes.stdout.join('\n')).toContain('Usage: bates (or b8s) <command> [options]');

    const verRes = await execCli(['--version'], workDir);
    expect(verRes.code).toBe(0);
    expect(verRes.stdout[0]).toBe(BATES_CLI_VERSION);
    expect(verRes.stdout[0]).toBe(resolveInstalledVersion());
    expect(verRes.stdout[0]).toBe((JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version);

    const missingOut = await execCli(['export'], workDir);
    expect(missingOut.code).toBe(1);
    expect(missingOut.stderr.join('\n')).toContain('--out');

    const unknownCmd = await execCli(['nope'], workDir);
    expect(unknownCmd.code).toBe(1);
    expect(unknownCmd.stderr.join('\n')).toContain('Unknown command: nope');
  });

  it('supports policy write and policy check including drift and budget failure', async () => {
    const workDir = await makeTempDir();
    const repoDir = path.join(workDir, 'repo');
    await fs.mkdir(repoDir, { recursive: true });
    const dbPath = path.join(workDir, '.bates', 'bates.db');

    const initRes = await execCli(['init', '--dir', workDir, '--db', dbPath], workDir);
    expect(initRes.code).toBe(0);

    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator-1' } as const;
    try {
      const proposed = await store.proposeDecision(
        {
          id: 'dec_cli_policy_1',
          title: 'Require tests before done',
          rationale: 'Keep verification proof-of-work mandatory.',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'tests_before_done',
          rule_value: 'true',
        },
        actor,
      );
      await store.updateDecision(
        {
          id: proposed.decision.id,
          expected_version: proposed.decision.version,
          status: 'active',
          approved_by: actor.actor_id,
          approved_at: new Date().toISOString(),
        },
        actor,
      );
    } finally {
      await store.close();
    }

    // 1. policy check fails before files are written
    const missingCheck = await execCli(
      ['policy', 'check', '--repo', repoDir, '--db', dbPath],
      workDir,
    );
    expect(missingCheck.code).toBe(1);
    expect(missingCheck.stderr.join('\n')).toContain('missing_on_disk');

    // 2. policy write emits AGENTS.md, CLAUDE.md, GEMINI.md and exits 0
    const writeRes = await execCli(
      ['policy', 'write', '--repo', repoDir, '--db', dbPath],
      workDir,
    );
    expect(writeRes.code).toBe(0);
    expect(writeRes.stderr).toEqual([]);
    expect(writeRes.stdout.join('\n')).toContain('3 written');

    const agentsContent = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
    expect(agentsContent).toContain('tests_before_done');

    // 3. policy check passes cleanly after write
    const cleanCheck = await execCli(
      ['policy', 'check', '--repo', repoDir, '--db', dbPath],
      workDir,
    );
    expect(cleanCheck.code).toBe(0);
    expect(cleanCheck.stderr).toEqual([]);
    expect(cleanCheck.stdout.join('\n')).toContain('Policy check passed');

    // 4. Hand-editing AGENTS.md causes policy check to exit 1 without overwriting
    const edited = `${agentsContent}\n<!-- hand edit -->\n`;
    await fs.writeFile(path.join(repoDir, 'AGENTS.md'), edited, 'utf8');

    const driftCheck = await execCli(
      ['policy', 'check', '--repo', repoDir, '--db', dbPath],
      workDir,
    );
    expect(driftCheck.code).toBe(1);
    expect(driftCheck.stderr.join('\n')).toContain('modified_on_disk');
    expect(await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8')).toBe(edited);

    // 5. Exceeding the 32 KiB budget causes policy check to exit non-zero
    const oversizedStore = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    try {
      for (let i = 0; i < 260; i += 1) {
        const p = await oversizedStore.proposeDecision(
          {
            id: `dec_cli_over_${String(i).padStart(3, '0')}`,
            title: `Enforce invariant rule number ${String(i)} across all repository worktrees`,
            rationale:
              'Long detailed rationale explaining why this policy rule is mandatory for safe multi-agent coordination.',
            scope: 'global',
            rule_kind: 'invariant',
            rule_key: `cli_rule_${String(i).padStart(3, '0')}`,
            rule_value: `value_${String(i).padStart(3, '0')}`,
          },
          actor,
        );
        await oversizedStore.updateDecision(
          {
            id: p.decision.id,
            expected_version: p.decision.version,
            status: 'active',
            approved_by: actor.actor_id,
            approved_at: new Date().toISOString(),
          },
          actor,
        );
      }
    } finally {
      await oversizedStore.close();
    }

    const budgetCheck = await execCli(
      ['policy', 'check', '--repo', repoDir, '--db', dbPath],
      workDir,
    );
    expect(budgetCheck.code).toBe(1);
    expect(budgetCheck.stderr.join('\n')).toContain('exceeds budget');
  });

  it('supports policy preview in human and --json modes across all compression styles', async () => {
    const workDir = await makeTempDir();
    const projDir = path.join(workDir, 'preview-proj');
    await fs.mkdir(projDir, { recursive: true });
    const dbPath = path.join(projDir, '.bates', 'bates.db');

    const initRes = await execCli(
      ['init', '--dir', projDir, '--db', dbPath, '--name', 'Preview Project'],
      projDir,
    );
    expect(initRes.code).toBe(0);

    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator-1' } as const;
    try {
      const verboseRules = [
        {
          id: 'dec_preview_verbose_1',
          title: 'Please note that you should always run tests prior to completion',
          rationale:
            'In order to utilize the CI pipeline for the purpose of verification, it is recommended that you make sure to run the full test suite as well as typecheck if needed in the future.',
          scope: 'global' as const,
          rule_kind: 'require' as const,
          rule_key: 'tests_before_done',
          rule_value: 'true',
        },
        {
          id: 'dec_preview_verbose_2',
          title: 'Feel free to keep diffs minimal for future extensibility',
          rationale:
            'Additionally, it is best to make sure that you implement a solution for any failure in order to keep the repository clean, as a best practice, just in case.',
          scope: 'repo' as const,
          rule_kind: 'require' as const,
          rule_key: 'minimal_diffs',
          rule_value: 'true',
        },
        {
          id: 'dec_preview_verbose_3',
          title: 'It is important to verify all migrations prior to release',
          rationale:
            'Whenever you are updating the schema, please make sure that you utilize the deterministic test fixtures in order to confirm backwards compatibility later.',
          scope: 'global' as const,
          rule_kind: 'require' as const,
          rule_key: 'verify_migrations',
          rule_value: 'true',
        },
        {
          id: 'dec_preview_verbose_4',
          title: 'You should utilize existing helpers in the repository',
          rationale:
            'For the purpose of reducing a large number of duplicate utilities, it is recommended that you reuse the shared validation helpers where appropriate.',
          scope: 'department' as const,
          scope_target: 'core',
          rule_kind: 'require' as const,
          rule_key: 'reuse_helpers',
          rule_value: 'true',
        },
        {
          id: 'dec_preview_verbose_5',
          title: 'Please make sure to keep documentation accurate at all times',
          rationale:
            'In the event that an endpoint changes, you may want to update the corresponding README and API guide for clarity and maintainability.',
          scope: 'repo' as const,
          rule_kind: 'require' as const,
          rule_key: 'docs_accuracy',
          rule_value: 'true',
        },
      ];

      for (const rule of verboseRules) {
        const proposed = await store.proposeDecision(rule, actor);
        await store.updateDecision(
          {
            id: proposed.decision.id,
            expected_version: proposed.decision.version,
            status: 'active',
            approved_by: actor.actor_id,
            approved_at: new Date().toISOString(),
          },
          actor,
        );
      }
    } finally {
      await store.close();
    }

    // 1. Human-readable preview (defaults to active style 'both')
    const humanRes = await execCli(
      ['policy', 'preview', '--db', dbPath],
      workDir,
    );
    expect(humanRes.code).toBe(0);
    expect(humanRes.stderr).toEqual([]);
    const humanOut = humanRes.stdout.join('\n');
    expect(humanOut).toContain('style: both');
    expect(humanOut).toContain('raw_bytes:');
    expect(humanOut).toContain('compressed_bytes:');
    expect(humanOut).toContain('saved_bytes:');
    expect(humanOut).toContain('estimated_raw_tokens:');
    expect(humanOut).toContain('estimated_compressed_tokens:');
    expect(humanOut).toContain('saved_tokens:');
    expect(humanOut).toContain('savings_percent:');
    expect(humanOut).toContain('Codex budget:');
    expect(humanOut).toContain('/ 32768 bytes');
    expect(humanOut).toContain('--- AGENTS.md ---');
    expect(humanOut).toContain('tests_before_done');

    // 2. --json preview across all 4 styles ('off', 'caveman', 'ponytail', 'both')
    const payloads = new Map<
      string,
      {
        style: string;
        active_style: string;
        raw_bytes: number;
        compressed_bytes: number;
        saved_bytes: number;
        estimated_raw_tokens: number;
        estimated_compressed_tokens: number;
        saved_tokens: number;
        savings_percent: number;
        bytes_used: number;
        budget_bytes: number;
        over_budget: boolean;
        decision_count: number;
        agents_md: string;
        harness_contract_md: string;
        comparisons: Array<{ style: string }>;
      }
    >();

    for (const style of ['off', 'caveman', 'ponytail', 'both'] as const) {
      const jsonRes = await execCli(
        ['policy', 'preview', '--style', style, '--project', 'preview-proj', '--json'],
        workDir,
      );
      expect(jsonRes.code).toBe(0);
      expect(jsonRes.stderr).toEqual([]);
      const parsed = JSON.parse(jsonRes.stdout.join('\n')) as {
        style: string;
        active_style: string;
        raw_bytes: number;
        compressed_bytes: number;
        saved_bytes: number;
        estimated_raw_tokens: number;
        estimated_compressed_tokens: number;
        saved_tokens: number;
        savings_percent: number;
        bytes_used: number;
        budget_bytes: number;
        over_budget: boolean;
        decision_count: number;
        agents_md: string;
        harness_contract_md: string;
        comparisons: Array<{ style: string }>;
      };
      expect(parsed.style).toBe(style);
      expect(parsed.active_style).toBe('both');
      expect(parsed.budget_bytes).toBe(32768);
      expect(parsed.bytes_used).toBeGreaterThan(0);
      expect(parsed.over_budget).toBe(false);
      expect(parsed.decision_count).toBe(5);
      expect(parsed.agents_md).toContain('tests_before_done');
      expect(parsed.harness_contract_md).toContain('Bates Agent Operating Contract');
      expect(parsed.comparisons.map((c) => c.style)).toEqual([
        'off',
        'caveman',
        'ponytail',
        'both',
      ]);
      payloads.set(style, parsed);
    }

    const offPayload = payloads.get('off')!;
    const bothPayload = payloads.get('both')!;
    expect(offPayload.saved_bytes).toBe(0);
    expect(offPayload.saved_tokens).toBe(0);
    expect(offPayload.savings_percent).toBe(0);
    expect(bothPayload.compressed_bytes).toBeLessThan(bothPayload.raw_bytes);
    expect(bothPayload.saved_bytes).toBeGreaterThan(0);
    expect(bothPayload.saved_tokens).toBeGreaterThan(0);
    expect(bothPayload.savings_percent).toBeGreaterThan(0);

    // 3. Invalid style and conflicting --db/--project fail closed
    const badStyleRes = await execCli(
      ['policy', 'preview', '--style', 'bogus', '--db', dbPath],
      workDir,
    );
    expect(badStyleRes.code).toBe(1);
    expect(badStyleRes.stderr.join('\n')).toContain('Invalid compression style');

    const conflictRes = await execCli(
      ['policy', 'preview', '--db', dbPath, '--project', 'preview-proj'],
      workDir,
    );
    expect(conflictRes.code).toBe(1);
    expect(conflictRes.stderr.join('\n')).toContain('Cannot specify both --db and --project');
  });

  it('supports config <client> and outputs valid Antigravity JSON with serverUrl', async () => {
    const workDir = await makeTempDir();

    const cfgRes = await execCli(
      [
        'config',
        'antigravity',
        '--server-url',
        'http://127.0.0.1:8767/mcp',
        '--token',
        'cli-cfg-token',
      ],
      workDir,
    );
    expect(cfgRes.code).toBe(0);
    expect(cfgRes.stderr).toEqual([]);

    const parsed = JSON.parse(cfgRes.stdout.join('\n')) as {
      mcpServers: {
        bates: {
          serverUrl?: string;
          headers?: Record<string, string>;
        };
      };
    };
    expect(parsed.mcpServers.bates).toEqual({
      serverUrl: 'http://127.0.0.1:8767/mcp',
      headers: {
        Authorization: 'Bearer cli-cfg-token',
      },
    });

    const invalidClient = await execCli(['config', 'unknown'], workDir);
    expect(invalidClient.code).toBe(1);
    expect(invalidClient.stderr.join('\n')).toContain('Unsupported client');
  });

  it('supports config --use-node, --cli-entry, --name, --write, --out and service --dry-run via runCli', async () => {
    const workDir = await makeTempDir();

    const useNodeRes = await execCli(['config', 'antigravity', '--use-node'], workDir);
    expect(useNodeRes.code).toBe(0);
    expect(useNodeRes.stderr).toEqual([]);
    const useNodeParsed = JSON.parse(useNodeRes.stdout.join('\n')) as {
      mcpServers: { bates: { command: string; args: string[] } };
    };
    expect(useNodeParsed.mcpServers.bates.command).toBe('node');
    expect(useNodeParsed.mcpServers.bates.args[0]).toMatch(/packages\/cli\/dist\/index\.js$/);
    expect(useNodeParsed.mcpServers.bates.args[1]).toBe('mcp');

    const customOutPath = path.join(workDir, 'custom-mcp.json');
    await fs.writeFile(
      customOutPath,
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2),
      'utf8',
    );
    const writeRes = await execCli(
      [
        'config',
        'claude',
        '--write',
        '--out',
        customOutPath,
        '--name',
        'bates-test',
        '--cli-entry',
        '/opt/bates/dist/index.js',
        '--repo',
        '/tmp/demo-repo',
      ],
      workDir,
    );
    expect(writeRes.code).toBe(0);
    expect(writeRes.stdout.join('\n')).toContain(`Updated claude MCP config at ${customOutPath}`);
    const writtenJson = JSON.parse(await fs.readFile(customOutPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(writtenJson.mcpServers.existing).toEqual({ command: 'echo' });
    expect(writtenJson.mcpServers['bates-test']).toEqual({
      command: 'node',
      args: ['/opt/bates/dist/index.js', 'mcp', '--repo', '/tmp/demo-repo'],
    });

    const badOutRes = await execCli(['config', 'claude', '--out', customOutPath], workDir);
    expect(badOutRes.code).toBe(1);
    expect(badOutRes.stderr.join('\n')).toContain('--out requires --write');

    const serviceHelp = await execCli(['service', '--help'], workDir);
    expect(serviceHelp.code).toBe(0);
    expect(serviceHelp.stdout.join('\n')).toContain('Usage: bates (or b8s) service <subcommand> [options]');

    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = workDir;
    process.env.USERPROFILE = workDir;
    let serviceDryInstall: Awaited<ReturnType<typeof execCli>>;
    try {
      serviceDryInstall = await execCli(['service', 'install', '--dry-run'], workDir);
    } finally {
      if (prevHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = prevHome;
      }
      if (prevUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = prevUserProfile;
      }
    }
    expect(serviceDryInstall.code).toBe(0);
    expect(serviceDryInstall.stderr).toEqual([]);
    expect(serviceDryInstall.stdout.join('\n')).toContain('Dry run: would write');
    expect(serviceDryInstall.stdout.join('\n')).toContain('serve');
  });

  it('exposes bates and b8s binaries in package.json (retiring bureauhaus) and mentions b8s in --help', async () => {
    const pkgPath = path.resolve(import.meta.dirname, '..', 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as {
      bin?: Record<string, string>;
    };
    expect(pkg.bin?.bates).toBe('./dist/index.js');
    expect(pkg.bin?.b8s).toBe('./dist/index.js');
    expect(pkg.bin?.bureauhaus).toBeUndefined();

    const workDir = await makeTempDir();
    const helpRes = await execCli(['--help'], workDir);
    expect(helpRes.code).toBe(0);
    expect(helpRes.stdout.join('\n')).toContain('b8s');
  });

  it('supports update --check --json --no-link --no-restart via runCli and broadcasts update.available SSE', async () => {
    const workDir = await makeTempDir();
    const cachePath = path.join(workDir, 'global-update-cache.json');
    await fs.writeFile(
      cachePath,
      JSON.stringify({
        current_version: BATES_CLI_VERSION,
        latest_version: '99.0.0-rc.1',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bates/releases/tag/v99.0.0-rc.1',
        checked_at: new Date().toISOString(),
      }),
      'utf8',
    );

    const prevDisable = process.env.BATES_NO_UPDATE_CHECK;
    const prevCacheFile = process.env.BATES_UPDATE_CACHE_FILE;
    delete process.env.BATES_NO_UPDATE_CHECK;
    process.env.BATES_UPDATE_CACHE_FILE = cachePath;
    try {
      const jsonRes = await execCli(
        ['update', '--check', '--no-link', '--no-restart', '--json'],
        workDir,
      );
      expect(jsonRes.code).toBe(0);
      expect(jsonRes.stderr).toEqual([]);
      const parsed = JSON.parse(jsonRes.stdout.join('\n')) as {
        exitCode: number;
        updated: boolean;
        check: {
          current_version: string;
          latest_version: string | null;
          update_available: boolean;
          source: string;
        };
      };
      expect(parsed.exitCode).toBe(0);
      expect(parsed.updated).toBe(false);
      expect(parsed.check.current_version).toBe(BATES_CLI_VERSION);
      expect(parsed.check.latest_version).toBe('99.0.0-rc.1');
      expect(parsed.check.update_available).toBe(true);
      expect(parsed.check.source).toBe('cache');
    } finally {
      if (prevDisable !== undefined) {
        process.env.BATES_NO_UPDATE_CHECK = prevDisable;
      } else {
        delete process.env.BATES_NO_UPDATE_CHECK;
      }
      if (prevCacheFile !== undefined) {
        process.env.BATES_UPDATE_CACHE_FILE = prevCacheFile;
      } else {
        delete process.env.BATES_UPDATE_CACHE_FILE;
      }
    }

    // Verify BatesServer.broadcastCustomEvent emits `update.available` over /api/events SSE
    const dbPath = path.join(workDir, '.bates', 'bates.db');
    const artifactsDir = path.join(workDir, '.bates', 'artifacts');
    await fs.mkdir(artifactsDir, { recursive: true });
    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const server = createBatesServer({
      store,
      artifactsDir,
      port: 0,
      bearerToken: 'sse-update-token',
      version: BATES_CLI_VERSION,
      enableProjectRegistry: false,
    });
    const sseAbort = new AbortController();
    try {
      const addr = await server.start();
      const healthRes = await fetch(`${addr.url}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({ ok: true, version: (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version });

      const sseRes = await fetch(`${addr.url}/api/events`, {
        headers: { Authorization: 'Bearer sse-update-token' },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      let buffer = '';
      // Wait for initial `: connected` / `hello` frame before broadcasting custom event
      while (!buffer.includes('event: hello')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }

      server.broadcastCustomEvent('update.available', {
        current_version: '0.9.5-dev',
        latest_version: '0.10.0',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bates/releases/tag/v0.10.0',
        checked_at: new Date().toISOString(),
        source: 'network',
      });

      while (!buffer.includes('event: update.available')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      expect(buffer).toContain('event: update.available');
      expect(buffer).toContain('"latest_version":"0.10.0"');
    } finally {
      sseAbort.abort();
      await Promise.allSettled([server.stop(), store.close()]);
    }
  });

  it('supports serve hosted network flags and BATES_* env var fallbacks', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, 'hosted.db');
    const artifactsDir = path.join(workDir, 'artifacts');

    const sendHostRequest = (
      port: number,
      urlPath: string,
      hostHeader: string,
      auth?: string,
    ): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            method: 'GET',
            path: urlPath,
            headers: {
              Host: hostHeader,
              ...(auth ? { Authorization: auth } : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

    // 1. CLI flags: --host 0.0.0.0 --allow-non-loopback --allow-host lan,vps.example.com --allow-origin same-host --trust-proxy --require-auth-read
    const flagController = new AbortController();
    let resolveFlagPort!: (port: number) => void;
    const flagPortPromise = new Promise<number>((resolve) => {
      resolveFlagPort = resolve;
    });

    const flagServePromise = runCli(
      [
        'serve',
        '--port',
        '0',
        '--host',
        '0.0.0.0',
        '--allow-non-loopback',
        '--allow-host',
        'lan,vps.example.com',
        '--allow-origin',
        'same-host',
        '--trust-proxy',
        '--require-auth-read',
        '--db',
        dbPath,
        '--artifacts',
        artifactsDir,
        '--token',
        'cli-hosted-token',
      ],
      {
        cwd: workDir,
        stdout: (line) => {
          const m = /listening on http:\/\/0\.0\.0\.0:(\d+)/.exec(line);
          if (m?.[1]) {
            resolveFlagPort(Number(m[1]));
          }
        },
        stderr: () => undefined,
        signal: flagController.signal,
      },
    );

    try {
      const port = await flagPortPromise;
      const vpsHealth = await sendHostRequest(port, '/api/health', 'vps.example.com');
      expect(vpsHealth.status).toBe(200);
      expect(JSON.parse(vpsHealth.body)).toMatchObject({
        ok: true,
        hosted: {
          non_loopback: true,
          require_auth_read: true,
        },
      });

      const evilHost = await sendHostRequest(port, '/api/health', 'evil.attacker');
      expect(evilHost.status).toBe(403);

      const unauthBoard = await sendHostRequest(port, '/api/board', '100.80.1.5:' + String(port));
      expect(unauthBoard.status).toBe(401);

      const authBoard = await sendHostRequest(
        port,
        '/api/board',
        '100.80.1.5:' + String(port),
        'Bearer cli-hosted-token',
      );
      expect(authBoard.status).toBe(200);
    } finally {
      flagController.abort();
    }
    expect(await flagServePromise).toBe(0);

    // 2. Env fallbacks: BATES_HOST, BATES_ALLOW_NON_LOOPBACK, BATES_ALLOWED_HOSTS, BATES_ALLOWED_ORIGINS, BATES_TRUST_PROXY, BATES_REQUIRE_AUTH_READ
    const envKeys = [
      'BATES_HOST',
      'BATES_ALLOW_NON_LOOPBACK',
      'BATES_ALLOWED_HOSTS',
      'BATES_ALLOWED_ORIGINS',
      'BATES_TRUST_PROXY',
      'BATES_REQUIRE_AUTH_READ',
    ] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

    process.env.BATES_HOST = '0.0.0.0';
    process.env.BATES_ALLOW_NON_LOOPBACK = '1';
    process.env.BATES_ALLOWED_HOSTS = 'lan,env.example.com';
    process.env.BATES_ALLOWED_ORIGINS = 'same-host';
    process.env.BATES_TRUST_PROXY = 'true';
    process.env.BATES_REQUIRE_AUTH_READ = '1';

    const envController = new AbortController();
    let resolveEnvPort!: (port: number) => void;
    const envPortPromise = new Promise<number>((resolve) => {
      resolveEnvPort = resolve;
    });

    const envServePromise = runCli(
      [
        'serve',
        '--port',
        '0',
        '--db',
        dbPath,
        '--artifacts',
        artifactsDir,
        '--token',
        'env-hosted-token',
      ],
      {
        cwd: workDir,
        stdout: (line) => {
          const m = /listening on http:\/\/0\.0\.0\.0:(\d+)/.exec(line);
          if (m?.[1]) {
            resolveEnvPort(Number(m[1]));
          }
        },
        stderr: () => undefined,
        signal: envController.signal,
      },
    );

    try {
      const port = await envPortPromise;
      const envHealth = await sendHostRequest(port, '/api/health', 'env.example.com');
      expect(envHealth.status).toBe(200);
      expect(JSON.parse(envHealth.body)).toMatchObject({
        ok: true,
        hosted: {
          non_loopback: true,
          require_auth_read: true,
        },
      });
      const unauthBoard = await sendHostRequest(port, '/api/board', 'env.example.com');
      expect(unauthBoard.status).toBe(401);
    } finally {
      envController.abort();
      for (const k of envKeys) {
        const prev = savedEnv[k];
        if (prev === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prev;
        }
      }
    }
    expect(await envServePromise).toBe(0);
  });

  it('supports config --bridge and mcp --remote with --sync-policy against a live HTTP server', async () => {
    const workDir = await makeTempDir();
    const localRepo = path.join(workDir, 'local-workstation-repo');
    await fs.mkdir(localRepo, { recursive: true });

    // 1. config --bridge generates stdio mcp --remote command
    const cfgBridge = await execCli(
      [
        'config',
        'claude',
        '--server-url',
        'https://b8s.example.com',
        '--bridge',
        '--repo',
        localRepo,
        '--project',
        'demo-proj',
        '--token',
        'bridge-tok',
        '--sync-policy',
        '--use-node',
      ],
      workDir,
    );
    expect(cfgBridge.code).toBe(0);
    expect(cfgBridge.stderr).toEqual([]);
    const cfgParsed = JSON.parse(cfgBridge.stdout.join('\n')) as {
      mcpServers: { bates: { command: string; args: string[] } };
    };
    expect(cfgParsed.mcpServers.bates.command).toBe('node');
    expect(cfgParsed.mcpServers.bates.args.slice(1)).toEqual([
      'mcp',
      '--remote',
      'https://b8s.example.com/mcp',
      '--repo',
      localRepo,
      '--project',
      'demo-proj',
      '--token',
      'bridge-tok',
      '--sync-policy',
    ]);

    // 2. config --bridge and mcp --remote fail closed on conflicting/missing flags
    const badBridge = await execCli(['config', 'claude', '--bridge'], workDir);
    expect(badBridge.code).toBe(1);
    expect(badBridge.stderr.join('\n')).toContain('--bridge requires --server-url');

    const badRemoteMix = await execCli(
      ['mcp', '--db', path.join(workDir, 'a.db'), '--remote', 'https://b8s.example.com'],
      workDir,
    );
    expect(badRemoteMix.code).toBe(1);
    expect(badRemoteMix.stderr.join('\n')).toContain('Cannot specify both --db and --remote');

    const badSyncNoRemote = await execCli(['mcp', '--sync-policy'], workDir);
    expect(badSyncNoRemote.code).toBe(1);
    expect(badSyncNoRemote.stderr.join('\n')).toContain('require --remote');

    // 3. mcp --remote --sync-policy syncs remote active policy to local repo
    const dbPath = path.join(workDir, 'remote-server.db');
    const artifactsDir = path.join(workDir, 'remote-artifacts');
    await fs.mkdir(artifactsDir, { recursive: true });
    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'cli-remote-op' } as const;
    const proposed = await store.proposeDecision(
      {
        id: 'dec_cli_remote_sync',
        title: 'Sync remote policy over bridge',
        rationale: 'Local workstation AGENTS.md stays aligned with remote server.',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'remote_policy_sync',
        rule_value: 'enabled',
      },
      actor,
    );
    await store.updateDecision(
      {
        id: proposed.decision.id,
        expected_version: proposed.decision.version,
        status: 'active',
        approved_by: actor.actor_id,
        approved_at: new Date().toISOString(),
      },
      actor,
    );

    const server = createBatesServer({
      store,
      artifactsDir,
      port: 0,
      bearerToken: 'cli-remote-bearer',
      enableProjectRegistry: false,
      mcpHandler: createStatelessHttpMcpHandler(store),
    });
    try {
      const addr = await server.start();
      const mcpController = new AbortController();
      const bridgePromise = execCli(
        [
          'mcp',
          '--remote',
          addr.url,
          '--repo',
          localRepo,
          '--token',
          'cli-remote-bearer',
          '--sync-policy',
        ],
        workDir,
        mcpController.signal,
      );

      // Wait for AGENTS.md to be written by --sync-policy, then abort cleanly
      const deadline = Date.now() + 3_000;
      let agentsSynced = false;
      while (Date.now() < deadline) {
        try {
          const content = await fs.readFile(path.join(localRepo, 'AGENTS.md'), 'utf8');
          if (content.includes('remote_policy_sync')) {
            agentsSynced = true;
            break;
          }
        } catch {
          // Not written yet
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      mcpController.abort();
      const bridgeRes = await bridgePromise;

      expect(agentsSynced).toBe(true);
      expect(bridgeRes.code).toBe(0);
      expect(bridgeRes.stderr).toEqual([]);
    } finally {
      await Promise.allSettled([server.stop(), store.close()]);
    }
  });

  it('exports a self-contained HTML snapshot via `export --html`', async () => {
    const workDir = await makeTempDir('bates-cli-html-');
    const dbPath = path.join(workDir, '.bates', 'bates.db');
    const artifactsDir = path.join(workDir, '.bates', 'artifacts');

    const initRes = await execCli(
      ['init', '--dir', workDir, '--name', 'HTML CLI Board'],
      workDir,
    );
    expect(initRes.code).toBe(0);

    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    try {
      const { group } = await store.createGroup(
        { id: 'grp_cli', name: 'CLI Group', prefix: 'CG', position: 0 },
        { actor_type: 'user', actor_id: 'operator' },
      );
      const cardRes = await store.createCard(
        {
          id: 'c_html_1',
          title: 'Verify HTML snapshot export',
          column: 'ready',
          group_id: group.id,
          display_id: 'CG-01',
          display_seq: 1,
        },
        { actor_type: 'user', actor_id: 'operator' },
      );

      // Attach a PNG via CLI attach verb to exercise default artifactsDir resolution
      const tinyPng = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
        'hex',
      );
      const imgPath = path.join(workDir, 'shot.png');
      await fs.writeFile(imgPath, tinyPng);

      const attachRes = await execCli(
        ['attach', cardRes.card.id, imgPath, '--db', dbPath, '--artifacts', artifactsDir],
        workDir,
      );
      expect(attachRes.code).toBe(0);

      const outHtmlPath = path.join(workDir, 'dist-snapshot', 'board.html');
      const exportRes = await execCli(
        [
          'export',
          '--html',
          outHtmlPath,
          '--db',
          dbPath,
          '--title',
          'Custom Snapshot Title',
          '--json',
        ],
        workDir,
      );
      expect(exportRes.code).toBe(0);
      expect(exportRes.stderr).toEqual([]);

      const cliSummary = JSON.parse(exportRes.stdout.join('\n')) as {
        file_path: string;
        written: boolean;
        title: string;
        task_count: number;
        group_count: number;
        embedded_image_count: number;
      };
      expect(cliSummary.written).toBe(true);
      expect(cliSummary.file_path).toBe(path.resolve(outHtmlPath));
      expect(cliSummary.title).toBe('Custom Snapshot Title');
      expect(cliSummary.task_count).toBe(1);
      expect(cliSummary.group_count).toBe(1);
      expect(cliSummary.embedded_image_count).toBe(1);

      const html = await fs.readFile(outHtmlPath, 'utf8');
      expect(html).toContain('Copyright (c) 2026 XMihura');
      expect(html).toContain(`data:image/png;base64,${tinyPng.toString('base64')}`);
      expect(html).toContain('Verify HTML snapshot export');
      expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);

      // Default output path when omitting positional path
      const defaultRes = await execCli(['export', '--html', '--db', dbPath], workDir);
      expect(defaultRes.code).toBe(0);
      expect(defaultRes.stdout.join('\n')).toContain('bates-snapshot.html');
      const defaultStat = await fs.stat(path.join(workDir, 'bates-snapshot.html'));
      expect(defaultStat.isFile()).toBe(true);
    } finally {
      await store.close();
    }
  });

  it('supports workers list/set (and dept alias) with numeric/unlimited limits, --json, and --project', async () => {
    const workDir = await makeTempDir('bates-cli-workers-');
    const projDir = path.join(workDir, 'workers-proj');
    await fs.mkdir(projDir, { recursive: true });
    const dbPath = path.join(projDir, '.bates', 'bates.db');

    const initRes = await execCli(
      ['init', '--dir', projDir, '--name', 'Workers CLI Board'],
      projDir,
    );
    expect(initRes.code).toBe(0);

    // Empty initial list
    const emptyList = await execCli(['workers', 'list', '--db', dbPath], projDir);
    expect(emptyList.code).toBe(0);
    expect(emptyList.stdout.join('\n')).toContain('No departments configured.');

    // Set core=1 and qa=unlimited (alias dept also works)
    const setCore = await execCli(
      ['workers', 'set', 'core', '1', '--db', dbPath, '--json'],
      projDir,
    );
    expect(setCore.code).toBe(0);
    const setCoreJson = JSON.parse(setCore.stdout.join('\n')) as {
      department: { id: string; wip_limit: number; active_count: number; at_capacity: boolean };
    };
    expect(setCoreJson.department).toMatchObject({
      id: 'core',
      wip_limit: 1,
      active_count: 0,
      at_capacity: false,
    });

    const setQa = await execCli(
      ['dept', 'set', 'qa', 'unlimited', '--db', dbPath],
      projDir,
    );
    expect(setQa.code).toBe(0);
    expect(setQa.stdout.join('\n')).toContain('limit=unlimited');

    // Claim a card in core so active_count=1 and at_capacity=true
    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    try {
      await store.createCard(
        { id: 'c_w1', title: 'Worker task', column: 'ready', department: 'core' },
        { actor_type: 'user', actor_id: 'operator' },
      );
      await store.claimCard(
        { card_id: 'c_w1', agent_id: 'w_agent', session_id: 'sess_w' },
        { actor_type: 'agent', actor_id: 'w_agent', session_id: 'sess_w' },
      );
    } finally {
      await store.close();
    }

    // List via --project and --json
    const listJsonRes = await execCli(
      ['workers', 'list', '--project', 'workers-proj', '--json'],
      workDir,
    );
    expect(listJsonRes.code).toBe(0);
    const listJson = JSON.parse(listJsonRes.stdout.join('\n')) as {
      departments: Array<{
        id: string;
        wip_limit: number;
        active_count: number;
        at_capacity: boolean;
      }>;
    };
    expect(listJson.departments.find((d) => d.id === 'core')).toMatchObject({
      wip_limit: 1,
      active_count: 1,
      at_capacity: true,
    });
    expect(listJson.departments.find((d) => d.id === 'qa')).toMatchObject({
      wip_limit: 0,
      active_count: 0,
      at_capacity: false,
    });

    // Bulk set all -> 3
    const setAll = await execCli(
      ['workers', 'set', 'all', '3', '--db', dbPath, '--json'],
      workDir,
    );
    expect(setAll.code).toBe(0);
    const setAllJson = JSON.parse(setAll.stdout.join('\n')) as {
      updated_count: number;
      wip_limit: number;
      departments: Array<{ id: string; wip_limit: number; at_capacity: boolean }>;
    };
    expect(setAllJson.updated_count).toBe(2);
    expect(setAllJson.wip_limit).toBe(3);
    expect(setAllJson.departments.every((d) => d.wip_limit === 3 && !d.at_capacity)).toBe(true);

    // Invalid limit fails cleanly
    const badTextLimit = await execCli(
      ['workers', 'set', 'core', 'abc', '--db', dbPath],
      projDir,
    );
    expect(badTextLimit.code).toBe(1);
    expect(badTextLimit.stderr.join('\n')).toContain('Invalid worker limit');

    const badNegLimit = await execCli(
      ['workers', 'set', 'core', '--db', dbPath, '--', '-1'],
      projDir,
    );
    expect(badNegLimit.code).toBe(1);
    expect(badNegLimit.stderr.join('\n')).toContain('Invalid worker limit');
  });
});
