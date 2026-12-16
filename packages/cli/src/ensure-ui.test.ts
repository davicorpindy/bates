import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerProject } from '@bates/core';
import { ensureUiServerRunning, resolveWorkspaceDbPath } from './ensure-ui.js';
import { resolveMcpDbPath } from './index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bates-ensure-ui-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('resolveWorkspaceDbPath', () => {
  it('prefers explicit --db path over local files and registry', async () => {
    const root = await makeTempDir();
    const localDb = path.join(root, '.bates', 'bates.db');
    await fs.mkdir(path.dirname(localDb), { recursive: true });
    await fs.writeFile(localDb, 'local', 'utf8');

    const resolved = await resolveWorkspaceDbPath(root, 'custom/explicit.db', {});
    expect(resolved).toBe(path.resolve(root, 'custom/explicit.db'));
  });

  it('walks upward from cwd to find the nearest .bates/bates.db (and recognizes legacy .bureauhaus/bureauhaus.db)', async () => {
    const root = await makeTempDir();
    const parentDb = path.join(root, '.bates', 'bates.db');
    const nested = path.join(root, 'packages', 'cli', 'src');
    await fs.mkdir(path.dirname(parentDb), { recursive: true });
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(parentDb, 'sqlite-stub', 'utf8');

    const resolved = await resolveWorkspaceDbPath(nested, undefined, {
      BATES_NO_PROJECT_REGISTRY: '1',
    });
    expect(resolved).toBe(parentDb);

    // Legacy board directory recognition when .bates/bates.db is absent
    const legacyRoot = await makeTempDir();
    const legacyParentDb = path.join(legacyRoot, '.bureauhaus', 'bureauhaus.db');
    const legacyNested = path.join(legacyRoot, 'src');
    await fs.mkdir(path.dirname(legacyParentDb), { recursive: true });
    await fs.mkdir(legacyNested, { recursive: true });
    await fs.writeFile(legacyParentDb, 'legacy-sqlite-stub', 'utf8');

    const resolvedLegacy = await resolveWorkspaceDbPath(legacyNested, undefined, {
      BATES_NO_PROJECT_REGISTRY: '1',
    });
    expect(resolvedLegacy).toBe(legacyParentDb);
  });

  it('falls back to the active project db_path in projects.json when no local DB exists', async () => {
    const workDir = await makeTempDir();
    const registryDir = await makeTempDir();
    const projectRepo = await makeTempDir();
    const registryFile = path.join(registryDir, 'projects.json');
    const expectedDbPath = path.join(projectRepo, '.bates', 'bates.db');

    await registerProject(
      {
        repoPath: projectRepo,
        name: 'Active Project',
        dbPath: expectedDbPath,
        activate: true,
      },
      registryFile,
    );

    const resolved = await resolveWorkspaceDbPath(workDir, undefined, {
      BATES_PROJECTS_FILE: registryFile,
    });
    expect(resolved).toBe(expectedDbPath);

    const skippedRegistry = await resolveWorkspaceDbPath(workDir, undefined, {
      BATES_PROJECTS_FILE: registryFile,
      BATES_NO_PROJECT_REGISTRY: '1',
    });
    expect(skippedRegistry).toBe(path.join(workDir, '.bates', 'bates.db'));
  });

  it('falls back to cwd/.bates/bates.db when no local DB or active project exists', async () => {
    const workDir = await makeTempDir();
    const emptyRegistry = path.join(workDir, 'missing-projects.json');

    const resolved = await resolveWorkspaceDbPath(workDir, undefined, {
      BATES_PROJECTS_FILE: emptyRegistry,
    });
    expect(resolved).toBe(path.join(workDir, '.bates', 'bates.db'));
  });

  it('skips $HOME/.bates/bates.db during upward walk and fails closed at $HOME or root', async () => {
    const fakeHome = await makeTempDir('bates-fake-home-');
    const orphanHomeDb = path.join(fakeHome, '.bates', 'bates.db');
    const projectDir = path.join(fakeHome, 'Projects', 'fresh-repo');
    const emptyRegistry = path.join(fakeHome, 'empty-projects.json');
    await fs.mkdir(path.dirname(orphanHomeDb), { recursive: true });
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(orphanHomeDb, 'legacy-orphan', 'utf8');

    const resolvedNested = await resolveWorkspaceDbPath(projectDir, undefined, {
      HOME: fakeHome,
      BATES_PROJECTS_FILE: emptyRegistry,
    });
    expect(resolvedNested).toBe(path.join(projectDir, '.bates', 'bates.db'));

    await expect(
      resolveWorkspaceDbPath(fakeHome, undefined, {
        HOME: fakeHome,
        BATES_PROJECTS_FILE: emptyRegistry,
      }),
    ).rejects.toThrow(/Refusing to create orphan Bates database/i);

    await expect(
      resolveWorkspaceDbPath(path.parse(fakeHome).root, undefined, {
        HOME: fakeHome,
        BATES_PROJECTS_FILE: emptyRegistry,
      }),
    ).rejects.toThrow(/Refusing to create orphan Bates database/i);
  });

  it('resolveMcpDbPath resolves explicit --db relative to cwd and walks up from --repo otherwise', async () => {
    const root = await makeTempDir();
    const repoDir = path.join(root, 'repo');
    const repoNested = path.join(repoDir, 'sub');
    const repoDb = path.join(repoDir, '.bates', 'bates.db');
    await fs.mkdir(path.dirname(repoDb), { recursive: true });
    await fs.mkdir(repoNested, { recursive: true });
    await fs.writeFile(repoDb, 'repo-db', 'utf8');

    expect(await resolveMcpDbPath(root, 'override.db', repoNested)).toBe(
      path.join(root, 'override.db'),
    );
    expect(await resolveMcpDbPath(root, undefined, repoNested)).toBe(repoDb);
  });
});

describe('ensureUiServerRunning', () => {
  it('skips probe and spawn when disabled or opt-out env vars are set', async () => {
    const stateDir = await makeTempDir();
    const fetchFn = vi.fn<typeof fetch>();
    const spawnFn = vi.fn();

    const byFlag = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      disabled: true,
      env: {},
      fetchFn,
      spawnFn,
    });
    expect(byFlag).toEqual({
      status: 'skipped',
      url: 'http://127.0.0.1:8767',
      detail: 'disabled',
    });

    const byEnv = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      env: { BATES_NO_AUTO_UI: '1' },
      fetchFn,
      spawnFn,
    });
    expect(byEnv).toEqual({
      status: 'skipped',
      url: 'http://127.0.0.1:8767',
      detail: 'disabled',
    });

    const byVitest = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      env: { VITEST: 'true' },
      fetchFn,
      spawnFn,
    });
    expect(byVitest.status).toBe('skipped');

    const byNodeEnv = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      env: { NODE_ENV: 'test' },
      fetchFn,
      spawnFn,
    });
    expect(byNodeEnv.status).toBe('skipped');

    expect(fetchFn).not.toHaveBeenCalled();
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('short-circuits with already_running when /api/health returns 200', async () => {
    const stateDir = await makeTempDir();
    const fetchFn = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    });
    const spawnFn = vi.fn();

    const result = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      port: 8768,
      stateDir,
      env: {},
      fetchFn,
      spawnFn,
    });

    expect(result).toEqual({
      status: 'already_running',
      url: 'http://127.0.0.1:8768',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8768/api/health');
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('acquires lock, spawns detached unref child, writes PID, and cleans up lock', async () => {
    const stateDir = await makeTempDir();
    const dbPath = path.join(stateDir, 'board.db');
    const staticDir = path.join(stateDir, 'dist-web');
    const cliEntryPath = path.join(stateDir, 'cli.js');
    const stdoutSpy = vi.spyOn(process.stdout, 'write');

    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new Error('ECONNREFUSED');
    });
    const unrefFn = vi.fn();
    const spawnFn = vi.fn(() => ({
      pid: 42424,
      unref: unrefFn,
      on: vi.fn(),
    }));

    try {
      const result = await ensureUiServerRunning({
        dbPath,
        port: 8769,
        staticDir,
        stateDir,
        cliEntryPath,
        env: {},
        fetchFn,
        spawnFn,
      });

      expect(result).toEqual({
        status: 'started',
        pid: 42424,
        url: 'http://127.0.0.1:8769',
        logPath: path.join(stateDir, 'server.log'),
      });
      expect(spawnFn).toHaveBeenCalledTimes(1);
      expect(spawnFn).toHaveBeenCalledWith(
        process.execPath,
        [
          cliEntryPath,
          'serve',
          '--port',
          '8769',
          '--host',
          '127.0.0.1',
          '--db',
          dbPath,
          '--static-dir',
          staticDir,
        ],
        expect.objectContaining({
          detached: true,
          stdio: ['ignore', expect.any(Number), expect.any(Number)],
        }),
      );
      expect(unrefFn).toHaveBeenCalledTimes(1);

      const savedPid = await fs.readFile(path.join(stateDir, 'server.pid'), 'utf8');
      expect(savedPid.trim()).toBe('42424');

      await expect(fs.stat(path.join(stateDir, 'server.log'))).resolves.toBeDefined();
      await expect(fs.stat(path.join(stateDir, 'server.lock'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(stdoutSpy).not.toHaveBeenCalled();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it('clears stale server.lock when PID is dead and spawns once', async () => {
    const stateDir = await makeTempDir();
    const lockPath = path.join(stateDir, 'server.lock');
    await fs.writeFile(lockPath, '999999\n', 'utf8');

    const fetchFn = vi.fn<typeof fetch>(async () => new Response('', { status: 503 }));
    const unrefFn = vi.fn();
    const spawnFn = vi.fn(() => ({
      pid: 51515,
      unref: unrefFn,
      on: vi.fn(),
    }));

    const result = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      cliEntryPath: path.join(stateDir, 'cli.js'),
      env: {},
      fetchFn,
      spawnFn,
      isPidAliveFn: () => false,
    });

    expect(result).toEqual({
      status: 'started',
      pid: 51515,
      url: 'http://127.0.0.1:8767',
      logPath: path.join(stateDir, 'server.log'),
    });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not spawn a duplicate when server.lock is held by a live PID', async () => {
    const stateDir = await makeTempDir();
    const lockPath = path.join(stateDir, 'server.lock');
    await fs.writeFile(lockPath, `${String(process.pid)}\n`, 'utf8');

    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new Error('ECONNREFUSED');
    });
    const spawnFn = vi.fn();

    const result = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      env: {},
      fetchFn,
      spawnFn,
      isPidAliveFn: () => true,
    });

    expect(result).toEqual({
      status: 'locked_or_error',
      url: 'http://127.0.0.1:8767',
      detail: 'lock_held',
    });
    expect(spawnFn).not.toHaveBeenCalled();
    await expect(fs.readFile(lockPath, 'utf8')).resolves.toBe(`${String(process.pid)}\n`);
  });

  it('catches spawn errors without throwing and removes server.lock', async () => {
    const stateDir = await makeTempDir();
    const lockPath = path.join(stateDir, 'server.lock');

    const result = await ensureUiServerRunning({
      dbPath: path.join(stateDir, 'board.db'),
      stateDir,
      env: {},
      fetchFn: async () => {
        throw new Error('offline');
      },
      spawnFn: () => {
        throw new Error('spawn ENOENT');
      },
    });

    expect(result).toEqual({
      status: 'locked_or_error',
      url: 'http://127.0.0.1:8767',
      detail: 'spawn ENOENT',
    });
    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips spawning when dbPath is omitted and UI is offline, but reports already_running when healthy', async () => {
    const stateDir = await makeTempDir();
    const spawnFn = vi.fn();

    const offlineResult = await ensureUiServerRunning({
      dbPath: undefined,
      stateDir,
      env: {},
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      spawnFn,
    });
    expect(offlineResult).toEqual({
      status: 'skipped',
      url: 'http://127.0.0.1:8767',
      detail: 'no_project_db',
    });
    expect(spawnFn).not.toHaveBeenCalled();

    const onlineResult = await ensureUiServerRunning({
      dbPath: undefined,
      stateDir,
      env: {},
      fetchFn: async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
      spawnFn,
    });
    expect(onlineResult).toEqual({
      status: 'already_running',
      url: 'http://127.0.0.1:8767',
    });
    expect(spawnFn).not.toHaveBeenCalled();
  });
});
