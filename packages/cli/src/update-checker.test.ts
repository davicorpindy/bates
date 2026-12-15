import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUREAUHAUS_CLI_VERSION, runCli } from './index.js';
import {
  UPDATE_CHECK_CACHE_TTL_MS,
  checkForUpdates,
  createDefaultCommandRunner,
  defaultRestartViaBuiltCli,
  detectInstallMode,
  formatUpdateNotice,
  hasUnsafeShellMetacharacters,
  isBureauhausGitDir,
  isNewerSemver,
  needsWindowsShell,
  resolveGlobalUpdateCachePath,
  resolveInstalledVersion,
  resolveUpdateCacheTtlMs,
  resolveUpdateRepoCwd,
  runSelfUpdate,
  type CommandRunner,
  type ExecFileFn,
} from './update-checker.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'bureauhaus-update-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bureauhaus/cli update-checker', () => {
  it('compares SemVer versions accurately across prerelease, stable, and v-prefixed tags', () => {
    expect(isNewerSemver('0.1.0-dev', '0.1.0')).toBe(true);
    expect(isNewerSemver('0.1.0', '0.6.0')).toBe(true);
    expect(isNewerSemver('0.5.0-dev', 'v0.6.0')).toBe(true);
    expect(isNewerSemver('v0.6.0-alpha.2', 'v0.6.0-alpha.10')).toBe(true);
    expect(isNewerSemver('0.6.0-alpha.10', '0.6.0-rc.1')).toBe(true);
    expect(isNewerSemver('0.6.0-rc.1', '0.6.0')).toBe(true);

    expect(isNewerSemver('0.1.0', '0.1.0-dev')).toBe(false);
    expect(isNewerSemver('0.6.0', '0.6.0')).toBe(false);
    expect(isNewerSemver('v0.6.0', '0.6.0')).toBe(false);
    expect(isNewerSemver('0.6.0', '0.5.9')).toBe(false);
    expect(isNewerSemver('invalid', '0.6.0')).toBe(false);
    expect(isNewerSemver('0.1.0', 'not-a-version')).toBe(false);
  });

  it('honors BUREAUHAUS_NO_UPDATE_CHECK=1 without touching network or cache', async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, '.bureauhaus', 'update-check.json');
    const fetchMock = vi.fn<typeof fetch>();

    const result = await checkForUpdates({
      currentVersion: '0.1.0-dev',
      cachePath,
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      fetchFn: fetchMock,
      nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      current_version: '0.1.0-dev',
      latest_version: null,
      update_available: false,
      release_url: null,
      checked_at: '2026-12-14T12:00:00.000Z',
      source: 'disabled',
    });
  });

  it('returns fresh 24h cache without network fetch and refreshes once expired', async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, '.bureauhaus', 'update-check.json');
    const t0 = Date.parse('2026-12-14T00:00:00.000Z');

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.6.0',
          html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const first = await checkForUpdates({
      currentVersion: '0.5.0-dev',
      cachePath,
      env: {},
      fetchFn: fetchMock,
      nowMs: t0,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)['User-Agent']).toBe('bureauhaus-cli');
    expect(first).toEqual({
      current_version: '0.5.0-dev',
      latest_version: '0.6.0',
      update_available: true,
      release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
      checked_at: '2026-12-14T00:00:00.000Z',
      source: 'network',
    });

    // Within 24h -> cache hit, zero network calls
    const cached = await checkForUpdates({
      currentVersion: '0.5.0-dev',
      cachePath,
      env: {},
      fetchFn: fetchMock,
      nowMs: t0 + UPDATE_CHECK_CACHE_TTL_MS - 1_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cached.source).toBe('cache');
    expect(cached.update_available).toBe(true);
    expect(cached.latest_version).toBe('0.6.0');

    // After upgrade to 0.6.0 with same fresh cache, update_available flips to false
    const postUpgradeCached = await checkForUpdates({
      currentVersion: '0.6.0',
      cachePath,
      env: {},
      fetchFn: fetchMock,
      nowMs: t0 + 60_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postUpgradeCached.source).toBe('cache');
    expect(postUpgradeCached.update_available).toBe(false);

    // At 24h boundary -> expired, triggers network refresh
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tag_name: 'v0.7.0',
          html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.7.0',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const refreshed = await checkForUpdates({
      currentVersion: '0.6.0',
      cachePath,
      env: {},
      fetchFn: fetchMock,
      nowMs: t0 + UPDATE_CHECK_CACHE_TTL_MS,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(refreshed.source).toBe('network');
    expect(refreshed.latest_version).toBe('0.7.0');
    expect(refreshed.update_available).toBe(true);
  });

  it('fails silently on offline errors, timeouts, and non-200 responses', async () => {
    const offlineFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('ENOTFOUND'));
    const offline = await checkForUpdates({
      currentVersion: '0.1.0-dev',
      env: {},
      fetchFn: offlineFetch,
      nowMs: Date.parse('2026-12-14T12:00:00.000Z'),
    });
    expect(offline).toEqual({
      current_version: '0.1.0-dev',
      latest_version: null,
      update_available: false,
      release_url: null,
      checked_at: '2026-12-14T12:00:00.000Z',
      source: 'error',
    });

    const rateLimitedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('rate limit', { status: 403 }));
    const rateLimited = await checkForUpdates({
      currentVersion: '0.1.0-dev',
      env: {},
      fetchFn: rateLimitedFetch,
    });
    expect(rateLimited.source).toBe('error');
    expect(rateLimited.update_available).toBe(false);
    expect(rateLimited.latest_version).toBeNull();
  });

  it('detects git-clone vs npm install mode and gates dirty git working trees', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus' }),
      'utf8',
    );
    expect(detectInstallMode(gitCloneDir)).toBe('git-clone');

    const npmDir = await makeTempDir('bureauhaus-npm-');
    expect(detectInstallMode(npmDir)).toBe('npm');

    const unrelatedGitDir = await makeTempDir('other-git-');
    await fs.mkdir(path.join(unrelatedGitDir, '.git'));
    await fs.writeFile(
      path.join(unrelatedGitDir, 'package.json'),
      JSON.stringify({ name: 'unrelated-app' }),
      'utf8',
    );
    expect(detectInstallMode(unrelatedGitDir)).toBe('npm');

    // Dirty working tree fails closed
    const dirtyCalls: string[] = [];
    const dirtyRunner: CommandRunner = async (cmd, args) => {
      dirtyCalls.push(`${cmd} ${args.join(' ')}`);
      return { exitCode: 0, stdout: ' M packages/cli/src/index.ts\n', stderr: '' };
    };
    const dirtyStderr: string[] = [];
    const dirtyRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.5.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: dirtyRunner,
      stdout: () => undefined,
      stderr: (line) => dirtyStderr.push(line),
    });
    expect(dirtyRes.exitCode).toBe(1);
    expect(dirtyRes.updated).toBe(false);
    expect(dirtyCalls).toEqual(['git status --porcelain']);
    expect(dirtyStderr.join('\n')).toContain('dirty working tree');

    // Clean git-clone runs pull, npm install, build, build:web, and best-effort npm link
    const cleanCalls: string[] = [];
    const cleanStdout: string[] = [];
    const cleanCachePath = path.join(gitCloneDir, 'update-check.json');
    await fs.writeFile(
      cleanCachePath,
      JSON.stringify({
        current_version: '0.5.0-dev',
        latest_version: '0.6.0',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        checked_at: new Date().toISOString(),
      }),
      'utf8',
    );
    const cleanRunner: CommandRunner = async (cmd, args) => {
      cleanCalls.push(`${cmd} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const cleanRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.5.0-dev',
      cachePath: cleanCachePath,
      env: {},
      fetchFn: vi.fn<typeof fetch>(),
      runCmd: cleanRunner,
      stdout: (line) => cleanStdout.push(line),
      stderr: () => undefined,
    });
    expect(cleanRes.exitCode).toBe(0);
    expect(cleanRes.updated).toBe(true);
    expect(cleanRes.linked).toBe(true);
    expect(cleanCalls).toEqual([
      'git status --porcelain',
      'git pull --ff-only',
      'npm install',
      'npm run build',
      'npm run build:web',
      'npm link --workspace=@bureauhaus/cli',
    ]);
    expect(cleanStdout.join('\n')).toContain(
      'Updated to v0.6.0. Restart any open MCP or serve sessions to load the new build.',
    );

    // Cache is refreshed with update_available: false so stale notices vanish
    const refreshedCache = JSON.parse(await fs.readFile(cleanCachePath, 'utf8')) as {
      update_available: boolean;
      current_version: string;
      latest_version: string;
    };
    expect(refreshedCache.update_available).toBe(false);
    expect(refreshedCache.current_version).toBe('0.6.0');
    expect(refreshedCache.latest_version).toBe('0.6.0');

    // npm mode runs npm install -g @bureauhaus/cli@latest
    const npmCalls: string[] = [];
    const npmRunner: CommandRunner = async (cmd, args) => {
      npmCalls.push(`${cmd} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const npmRes = await runSelfUpdate({
      cwd: npmDir,
      currentVersion: '0.5.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: npmRunner,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(npmRes.exitCode).toBe(0);
    expect(npmRes.mode).toBe('npm');
    expect(npmCalls).toEqual(['npm install -g @bureauhaus/cli@latest']);
  });

  it('restores package-lock.json when it is the only dirty file and lists offending files on real dirt', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-lock-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.9.5-dev' }),
      'utf8',
    );

    // 1. Lockfile-only dirt restores package-lock.json before git pull --ff-only
    const lockCalls: string[] = [];
    const lockStdout: string[] = [];
    const lockStderr: string[] = [];
    const lockRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.5-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        const line = `${cmd} ${args.join(' ')}`;
        lockCalls.push(line);
        if (line === 'git status --porcelain') {
          return { exitCode: 0, stdout: ' M package-lock.json\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: (line) => lockStdout.push(line),
      stderr: (line) => lockStderr.push(line),
    });
    expect(lockRes.exitCode).toBe(0);
    expect(lockRes.updated).toBe(true);
    expect(lockStderr).toEqual([]);
    expect(lockCalls).toEqual([
      'git status --porcelain',
      'git checkout -- package-lock.json',
      'git pull --ff-only',
      'npm install',
      'npm run build',
      'npm run build:web',
      'npm link --workspace=@bureauhaus/cli',
    ]);
    expect(lockStdout.join('\n')).toContain('package-lock.json');

    // 2. Real dirt alongside lockfile refuses and lists only the non-lockfile paths
    const mixedCalls: string[] = [];
    const mixedStderr: string[] = [];
    const mixedRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.5-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        mixedCalls.push(`${cmd} ${args.join(' ')}`);
        return {
          exitCode: 0,
          stdout: ' M package-lock.json\n M packages/cli/src/index.ts\n?? notes.txt\n',
          stderr: '',
        };
      },
      stdout: () => undefined,
      stderr: (line) => mixedStderr.push(line),
    });
    expect(mixedRes.exitCode).toBe(1);
    expect(mixedRes.updated).toBe(false);
    expect(mixedCalls).toEqual(['git status --porcelain']);
    const mixedErr = mixedStderr.join('\n');
    expect(mixedErr).toContain('dirty working tree');
    expect(mixedErr).toContain('packages/cli/src/index.ts');
    expect(mixedErr).toContain('notes.txt');
    expect(mixedErr).not.toContain('package-lock.json');

    // 3. More than 10 dirty files caps the displayed list at 10 and appends "...and N more"
    const manyLines = Array.from({ length: 12 }, (_, idx) => ` M src/file-${String(idx + 1)}.ts`).join(
      '\n',
    );
    const manyStderr: string[] = [];
    const manyRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.5-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async () => ({ exitCode: 0, stdout: `${manyLines}\n`, stderr: '' }),
      stdout: () => undefined,
      stderr: (line) => manyStderr.push(line),
    });
    expect(manyRes.exitCode).toBe(1);
    expect(manyRes.updated).toBe(false);
    const manyErr = manyStderr.join('\n');
    expect(manyErr).toContain('src/file-1.ts');
    expect(manyErr).toContain('src/file-10.ts');
    expect(manyErr).not.toContain('src/file-11.ts');
    expect(manyErr).not.toContain('src/file-12.ts');
    expect(manyErr).toContain('...and 2 more');
  });

  it('supports prerelease-aware GitHub releases fallback, ignoring drafts, and error fallback on 404', async () => {
    const dir = await makeTempDir();
    const cachePath = path.join(dir, 'update-check.json');

    // 1. /releases/latest returns 404 -> falls back to /releases?per_page=10
    const prereleaseFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return new Response(
        JSON.stringify([
          {
            tag_name: 'v0.10.0',
            draft: true,
            prerelease: false,
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.10.0',
          },
          {
            tag_name: 'v0.9.0-alpha.5',
            draft: false,
            prerelease: true,
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.0-alpha.5',
          },
          {
            tag_name: 'v0.9.0-rc.1',
            draft: false,
            prerelease: true,
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.0-rc.1',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const preResult = await checkForUpdates({
      currentVersion: '0.9.0-dev',
      cachePath,
      env: {},
      fetchFn: prereleaseFetch,
    });
    expect(prereleaseFetch).toHaveBeenCalledTimes(2);
    expect(preResult.source).toBe('network');
    expect(preResult.latest_version).toBe('0.9.0-rc.1');
    expect(preResult.update_available).toBe(true);
    expect(preResult.release_url).toBe(
      'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.0-rc.1',
    );

    // 2. Prerelease currentVersion with older stable on /releases/latest still discovers newer prerelease
    const olderLatestFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.8.0',
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.8.0',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          {
            tag_name: 'v0.9.0-rc.2',
            draft: false,
            prerelease: true,
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.0-rc.2',
          },
          {
            tag_name: 'v0.8.0',
            draft: false,
            prerelease: false,
            html_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.8.0',
          },
        ]),
        { status: 200 },
      );
    });
    const newerPre = await checkForUpdates({
      currentVersion: '0.9.0-dev',
      env: {},
      fetchFn: olderLatestFetch,
    });
    expect(olderLatestFetch).toHaveBeenCalledTimes(2);
    expect(newerPre.latest_version).toBe('0.9.0-rc.2');
    expect(newerPre.update_available).toBe(true);

    // 3. Both endpoints returning 404 fail cleanly as source: 'error'
    const both404Fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }));
    const errRes = await checkForUpdates({
      currentVersion: '0.9.0-dev',
      env: {},
      fetchFn: both404Fetch,
    });
    expect(errRes.source).toBe('error');
    expect(errRes.update_available).toBe(false);
    expect(errRes.latest_version).toBeNull();
  });

  it('supports --no-link, --no-restart, best-effort npm link warning, and restartServiceFn', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-opts-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.9.0-dev' }),
      'utf8',
    );

    // Best-effort npm link failure emits warning without aborting update
    const linkFailStderr: string[] = [];
    const linkFailRestart = vi.fn(async () => true);
    const linkFailStdout: string[] = [];
    const linkFailRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        if (cmd === 'npm' && args[0] === 'link') {
          return { exitCode: 13, stdout: '', stderr: 'EACCES permission denied' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      restartServiceFn: linkFailRestart,
      stdout: (line) => linkFailStdout.push(line),
      stderr: (line) => linkFailStderr.push(line),
    });
    expect(linkFailRes.exitCode).toBe(0);
    expect(linkFailRes.updated).toBe(true);
    expect(linkFailRes.linked).toBe(false);
    expect(linkFailRes.restarted).toBe(true);
    expect(linkFailRestart).toHaveBeenCalledTimes(1);
    expect(linkFailStderr.join('\n')).toContain(
      'Warning: npm link --workspace=@bureauhaus/cli exited 13',
    );
    expect(linkFailStdout.join('\n')).toContain(
      'Restarted Bureauhaus server & UI (v0.9.0-dev) — open browser tabs will auto-refresh.',
    );
    expect(linkFailStdout.join('\n')).toContain(
      'Updated to v0.9.0-dev. Restart any open MCP stdio sessions if needed.',
    );

    // noLink + noRestart skip both npm link and restartServiceFn
    const skipCalls: string[] = [];
    const skipRestart = vi.fn(async () => true);
    const skipRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      noLink: true,
      noRestart: true,
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        skipCalls.push(`${cmd} ${args.join(' ')}`);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      restartServiceFn: skipRestart,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(skipRes.exitCode).toBe(0);
    expect(skipRes.updated).toBe(true);
    expect(skipRes.linked).toBe(false);
    expect(skipRes.restarted).toBe(false);
    expect(skipRestart).not.toHaveBeenCalled();
    expect(skipCalls).toEqual([
      'git status --porcelain',
      'git pull --ff-only',
      'npm install',
      'npm run build',
      'npm run build:web',
    ]);
  });

  it('resolves installed version, global cache path, and configurable TTL', async () => {
    expect(resolveInstalledVersion('0.1.0-dev')).toBe('0.11.0-dev');

    const pkgDir = await makeTempDir('bureauhaus-ver-');
    await fs.writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: 'v1.4.0-rc.2' }),
      'utf8',
    );
    expect(resolveInstalledVersion('0.1.0-dev', pkgDir)).toBe('1.4.0-rc.2');

    const emptyDir = await makeTempDir('bureauhaus-no-pkg-');
    expect(resolveInstalledVersion('0.1.0-fallback', emptyDir)).toBe('0.1.0-fallback');

    expect(resolveGlobalUpdateCachePath('/custom/cache.json', { BUREAUHAUS_UPDATE_CACHE_FILE: '/env/cache.json' })).toBe('/custom/cache.json');
    expect(resolveGlobalUpdateCachePath(undefined, { BUREAUHAUS_UPDATE_CACHE_FILE: '/env/cache.json' })).toBe('/env/cache.json');
    expect(resolveGlobalUpdateCachePath(undefined, {})).toBe(
      path.join(os.homedir(), '.bureauhaus', 'update-check.json'),
    );

    expect(resolveUpdateCacheTtlMs({})).toBe(6 * 60 * 60 * 1_000);
    expect(resolveUpdateCacheTtlMs({ BUREAUHAUS_UPDATE_CHECK_TTL_MS: '120000' })).toBe(120_000);
    expect(resolveUpdateCacheTtlMs({ BUREAUHAUS_UPDATE_CHECK_TTL_MS: 'invalid' })).toBe(
      6 * 60 * 60 * 1_000,
    );
  });

  it('prefers root bureauhaus package.json over workspace @bureauhaus/cli in .git-less monorepo layouts and falls back to @bureauhaus/cli for npm installs', async () => {
    const monorepoRoot = await makeTempDir('bureauhaus-docker-monorepo-');
    const cliDistDir = path.join(monorepoRoot, 'packages', 'cli', 'dist');
    await fs.mkdir(cliDistDir, { recursive: true });
    await fs.writeFile(
      path.join(monorepoRoot, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.11.0-dev' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(monorepoRoot, 'packages', 'cli', 'package.json'),
      JSON.stringify({ name: '@bureauhaus/cli', version: '0.1.0-dev' }),
      'utf8',
    );

    expect(resolveInstalledVersion('0.0.0-dev', cliDistDir)).toBe('0.11.0-dev');

    const standalonePkgDir = await makeTempDir('bureauhaus-standalone-npm-');
    const standaloneDistDir = path.join(standalonePkgDir, 'dist');
    await fs.mkdir(standaloneDistDir, { recursive: true });
    await fs.writeFile(
      path.join(standalonePkgDir, 'package.json'),
      JSON.stringify({ name: '@bureauhaus/cli', version: '0.11.0' }),
      'utf8',
    );

    expect(resolveInstalledVersion('0.0.0-dev', standaloneDistDir)).toBe('0.11.0');
  });

  it('supports `bureauhaus update --check` through CLI using cached release metadata', async () => {
    const workDir = await makeTempDir('bureauhaus-cli-upd-');
    const cachePath = path.join(workDir, '.bureauhaus', 'update-check.json');
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(
      cachePath,
      JSON.stringify({
        current_version: BUREAUHAUS_CLI_VERSION,
        latest_version: '0.11.0',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.11.0',
        checked_at: new Date().toISOString(),
      }),
      'utf8',
    );

    const stdout: string[] = [];
    const stderr: string[] = [];
    const prevDisable = process.env.BUREAUHAUS_NO_UPDATE_CHECK;
    const prevCacheFile = process.env.BUREAUHAUS_UPDATE_CACHE_FILE;
    delete process.env.BUREAUHAUS_NO_UPDATE_CHECK;
    process.env.BUREAUHAUS_UPDATE_CACHE_FILE = cachePath;
    try {
      const code = await runCli(['update', '--check'], {
        cwd: workDir,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      });
      expect(code).toBe(0);
      expect(stderr).toEqual([]);
      expect(stdout.join('\n')).toContain(
        `Update available: v${BUREAUHAUS_CLI_VERSION} -> v0.11.0`,
      );
    } finally {
      if (prevDisable !== undefined) {
        process.env.BUREAUHAUS_NO_UPDATE_CHECK = prevDisable;
      } else {
        delete process.env.BUREAUHAUS_NO_UPDATE_CHECK;
      }
      if (prevCacheFile !== undefined) {
        process.env.BUREAUHAUS_UPDATE_CACHE_FILE = prevCacheFile;
      } else {
        delete process.env.BUREAUHAUS_UPDATE_CACHE_FILE;
      }
    }

    const notice = formatUpdateNotice({
      current_version: '0.9.0-dev',
      latest_version: '0.10.0',
      update_available: true,
      release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.10.0',
      checked_at: new Date().toISOString(),
      source: 'cache',
    });
    expect(notice).toContain('Bureauhaus v0.10.0 is available');
    expect(notice).toContain('b8s update');
    expect(notice).toContain('bureauhaus update');
  });

  it('needsWindowsShell detects Windows .cmd/.bat/npm/npx shims while keeping git and POSIX direct', () => {
    expect(needsWindowsShell('npm', 'win32')).toBe(true);
    expect(needsWindowsShell('npm.cmd', 'win32')).toBe(true);
    expect(needsWindowsShell('NPM.CMD', 'win32')).toBe(true);
    expect(needsWindowsShell('npx', 'win32')).toBe(true);
    expect(needsWindowsShell('npx.cmd', 'win32')).toBe(true);
    expect(needsWindowsShell('C:\\Program Files\\nodejs\\npm.cmd', 'win32')).toBe(true);
    expect(needsWindowsShell('script.bat', 'win32')).toBe(true);

    expect(needsWindowsShell('git', 'win32')).toBe(false);
    expect(needsWindowsShell('git.exe', 'win32')).toBe(false);
    expect(needsWindowsShell('schtasks.exe', 'win32')).toBe(false);
    expect(needsWindowsShell('', 'win32')).toBe(false);

    for (const posixPlatform of ['darwin', 'linux'] as const) {
      expect(needsWindowsShell('npm', posixPlatform)).toBe(false);
      expect(needsWindowsShell('npm.cmd', posixPlatform)).toBe(false);
      expect(needsWindowsShell('npx', posixPlatform)).toBe(false);
      expect(needsWindowsShell('npx.cmd', posixPlatform)).toBe(false);
      expect(needsWindowsShell('script.bat', posixPlatform)).toBe(false);
      expect(needsWindowsShell('git', posixPlatform)).toBe(false);
    }
  });

  it('passes shell: true only on win32 shim commands and rejects shell metacharacters fail-closed', async () => {
    const calls: Array<{
      file: string;
      args: ReadonlyArray<string>;
      options: { cwd: string; shell?: boolean | undefined };
    }> = [];

    const fakeExecFile: ExecFileFn = (file, args, options, callback) => {
      calls.push({ file, args, options });
      callback(null, 'ok', '');
      return {};
    };

    const winRunner = createDefaultCommandRunner({
      platform: 'win32',
      execFileFn: fakeExecFile,
    });

    const npmRes = await winRunner('npm.cmd', ['install'], 'C:\\repo');
    expect(npmRes.exitCode).toBe(0);
    const gitRes = await winRunner('git', ['status', '--porcelain'], 'C:\\repo');
    expect(gitRes.exitCode).toBe(0);
    const linkRes = await winRunner(
      'npm.cmd',
      ['link', '--workspace=@bureauhaus/cli'],
      'C:\\repo',
    );
    expect(linkRes.exitCode).toBe(0);

    expect(calls).toHaveLength(3);
    expect(calls[0]!.options).toEqual({ cwd: 'C:\\repo', shell: true });
    expect(calls[1]!.options).toEqual({ cwd: 'C:\\repo' });
    expect('shell' in calls[1]!.options).toBe(false);
    expect(calls[2]!.options).toEqual({ cwd: 'C:\\repo', shell: true });

    const darwinRunner = createDefaultCommandRunner({
      platform: 'darwin',
      execFileFn: fakeExecFile,
    });
    await darwinRunner('npm', ['install'], '/tmp/repo');
    expect(calls[3]!.options).toEqual({ cwd: '/tmp/repo' });
    expect('shell' in calls[3]!.options).toBe(false);

    // Reject shell metacharacters on the win32 shell path without calling execFile
    const unsafeSamples = [
      'install & calc',
      'install | whoami',
      'install < in',
      'install > out',
      'install^foo',
      '%COMSPEC%',
      '!VAR!',
      '"quoted"',
      "'single'",
      'install;whoami',
      '`id`',
      'install\ncalc',
      'install\rcalc',
    ];
    for (const badArg of unsafeSamples) {
      expect(hasUnsafeShellMetacharacters(badArg)).toBe(true);
      const beforeCount = calls.length;
      const rejected = await winRunner('npm.cmd', [badArg], 'C:\\repo');
      expect(rejected.exitCode).toBe(1);
      expect(rejected.stderr).toContain('disallowed shell metacharacters');
      expect(calls.length).toBe(beforeCount);
    }

    // Preserves EINVAL / ENOENT codes in stderr when execFile fails with ErrnoException
    const failingExecFile: ExecFileFn = (_file, _args, _options, callback) => {
      const err = Object.assign(new Error('spawn failed'), { code: 'EINVAL' });
      callback(err, '', '');
      return {};
    };
    const failingRunner = createDefaultCommandRunner({
      platform: 'win32',
      execFileFn: failingExecFile,
    });
    const einvalRes = await failingRunner('npm.cmd', ['install'], 'C:\\repo');
    expect(einvalRes.exitCode).toBe(1);
    expect(einvalRes.stderr).toContain('EINVAL');
  });

  it('prints manual fallback hint when an update step fails with EINVAL or ENOENT', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-einval-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.9.0-dev' }),
      'utf8',
    );

    const einvalStderr: string[] = [];
    const einvalRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd) => {
        if (cmd === 'npm') {
          return { exitCode: 1, stdout: '', stderr: 'spawn npm.cmd EINVAL' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: (line) => einvalStderr.push(line),
    });
    expect(einvalRes.exitCode).toBe(1);
    expect(einvalRes.updated).toBe(false);
    expect(einvalStderr.join('\n')).toContain('EINVAL');
    expect(einvalStderr.join('\n')).toContain(
      'npm install && npm run build && npm run build:web && npm link --workspace=@bureauhaus/cli',
    );

    const enoentStderr: string[] = [];
    const enoentRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd) => {
        if (cmd === 'npm') {
          return { exitCode: 1, stdout: '', stderr: 'spawn npm ENOENT' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: (line) => enoentStderr.push(line),
    });
    expect(enoentRes.exitCode).toBe(1);
    expect(enoentStderr.join('\n')).toContain(
      'npm install && npm run build && npm run build:web && npm link --workspace=@bureauhaus/cli',
    );

    const npmModeDir = await makeTempDir('bureauhaus-npm-enoent-');
    const npmEnoentStderr: string[] = [];
    const npmEnoentRes = await runSelfUpdate({
      cwd: npmModeDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async () => ({ exitCode: 1, stdout: '', stderr: 'spawn npm ENOENT' }),
      stdout: () => undefined,
      stderr: (line) => npmEnoentStderr.push(line),
    });
    expect(npmEnoentRes.exitCode).toBe(1);
    expect(npmEnoentStderr.join('\n')).toContain('npm install -g @bureauhaus/cli@latest');
  });

  it('delegates git-clone post-pull steps to scripts/update-steps.mjs when present and propagates failures', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-bootstrap-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.mkdir(path.join(gitCloneDir, 'scripts'));
    const scriptPath = path.join(gitCloneDir, 'scripts', 'update-steps.mjs');
    await fs.writeFile(scriptPath, '// bootstrap script placeholder\n', 'utf8');
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.9.4-dev' }),
      'utf8',
    );

    // (a) Delegates to process.execPath + scripts/update-steps.mjs (not npm directly)
    const delegatedCalls: Array<{ cmd: string; args: string[]; cwd: string }> = [];
    const delegatedRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.3-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args, cwd) => {
        delegatedCalls.push({ cmd, args, cwd });
        if (cmd === process.execPath) {
          return { exitCode: 0, stdout: 'Running: npm install\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(delegatedRes.exitCode).toBe(0);
    expect(delegatedRes.updated).toBe(true);
    expect(delegatedRes.linked).toBe(true);
    expect(delegatedRes.new_version).toBe('0.9.4-dev');
    expect(delegatedCalls).toEqual([
      { cmd: 'git', args: ['status', '--porcelain'], cwd: gitCloneDir },
      { cmd: 'git', args: ['pull', '--ff-only'], cwd: gitCloneDir },
      {
        cmd: process.execPath,
        args: [scriptPath, '--repo', gitCloneDir],
        cwd: gitCloneDir,
      },
    ]);
    expect(delegatedCalls.some((c) => c.cmd === 'npm' || c.cmd === 'npm.cmd')).toBe(false);

    // Passes --no-link when requested
    const noLinkCalls: Array<{ cmd: string; args: string[] }> = [];
    const noLinkRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.3-dev',
      noLink: true,
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        noLinkCalls.push({ cmd, args });
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(noLinkRes.exitCode).toBe(0);
    expect(noLinkRes.linked).toBe(false);
    expect(noLinkCalls[2]).toEqual({
      cmd: process.execPath,
      args: [scriptPath, '--repo', gitCloneDir, '--no-link'],
    });

    // (c) Failing script exit code is propagated and manual fallback hint is shown
    const failStderr: string[] = [];
    const failRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.3-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd) => {
        if (cmd === process.execPath) {
          return { exitCode: 2, stdout: '', stderr: 'npm run build exited with status 2' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: (line) => failStderr.push(line),
    });
    expect(failRes.exitCode).toBe(2);
    expect(failRes.updated).toBe(false);
    const failErrText = failStderr.join('\n');
    expect(failErrText).toContain('npm run build exited with status 2');
    expect(failErrText).toContain(
      'npm install && npm run build && npm run build:web && npm link --workspace=@bureauhaus/cli',
    );

    // (b) Falls back to in-process steps when scripts/update-steps.mjs is missing
    await fs.rm(scriptPath);
    const fallbackCalls: string[] = [];
    const fallbackRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.3-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: async (cmd, args) => {
        fallbackCalls.push(`${cmd} ${args.join(' ')}`);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(fallbackRes.exitCode).toBe(0);
    expect(fallbackRes.updated).toBe(true);
    expect(fallbackCalls).toEqual([
      'git status --porcelain',
      'git pull --ff-only',
      'npm install',
      'npm run build',
      'npm run build:web',
      'npm link --workspace=@bureauhaus/cli',
    ]);
  });

  it('executes scripts/update-steps.mjs --dry-run and prints expected Running: steps without running npm', async () => {
    const execFileAsync = promisify(execFile);
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const scriptPath = path.join(repoRoot, 'scripts', 'update-steps.mjs');
    const tmpRepo = await makeTempDir('bureauhaus-dry-run-');

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [scriptPath, '--repo', tmpRepo, '--dry-run'],
      { cwd: repoRoot },
    );
    expect(stderr).toBe('');
    const lines = stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^Running: npm(?:\.cmd)? install$/);
    expect(lines[1]).toMatch(/^Running: npm(?:\.cmd)? run build$/);
    expect(lines[2]).toMatch(/^Running: npm(?:\.cmd)? run build:web$/);
    expect(lines[3]).toMatch(/^Running: npm(?:\.cmd)? link --workspace=@bureauhaus\/cli$/);

    const noLinkResult = await execFileAsync(
      process.execPath,
      [scriptPath, '--repo', tmpRepo, '--no-link', '--dry-run'],
      { cwd: repoRoot },
    );
    expect(noLinkResult.stderr).toBe('');
    const noLinkLines = noLinkResult.stdout.trim().split(/\r?\n/);
    expect(noLinkLines).toHaveLength(3);
  });

  it('invokes built CLI service restart --if-running --json in git-clone mode and falls back to restartRuntimeFn when missing or non-JSON', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-restart-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.10.0' }),
      'utf8',
    );
    const builtCliEntry = path.join(gitCloneDir, 'packages', 'cli', 'dist', 'index.js');
    await fs.mkdir(path.dirname(builtCliEntry), { recursive: true });
    await fs.writeFile(builtCliEntry, '// built cli entry\n', 'utf8');

    // 1. Built CLI entry exists and returns JSON { restarted: true, strategy: 'standalone', warnings: [] }
    const calls: Array<{ cmd: string; args: string[]; cwd: string }> = [];
    const out: string[] = [];
    const err: string[] = [];
    const res = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      nodeExecPath: '/custom/node',
      runCmd: async (cmd, args, cwd) => {
        calls.push({ cmd, args, cwd });
        if (
          cmd === '/custom/node' &&
          args[0] === builtCliEntry &&
          args[1] === 'service' &&
          args[2] === 'restart'
        ) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              restarted: true,
              strategy: 'standalone',
              warnings: [],
            }),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });

    expect(res.exitCode).toBe(0);
    expect(res.updated).toBe(true);
    expect(res.restarted).toBe(true);
    expect(err).toEqual([]);
    expect(calls).toContainEqual({
      cmd: '/custom/node',
      args: [
        builtCliEntry,
        'service',
        'restart',
        '--if-running',
        '--json',
        '--expected-version',
        '0.10.0',
      ],
      cwd: gitCloneDir,
    });
    const outText = out.join('\n');
    expect(outText).toContain(`Repository: ${gitCloneDir}`);
    expect(outText).toContain(
      'Restarted Bureauhaus server & UI (v0.10.0) — open browser tabs will auto-refresh.',
    );
    expect(outText).toContain(
      'Updated to v0.10.0. Restart any open MCP stdio sessions if needed.',
    );

    // 2. When built CLI entry is missing (or restartRuntimeFn is provided), calls fallback runtime restart with ifRunning: true
    await fs.rm(builtCliEntry);
    const runtimeCalls: Array<{ cwd?: string | undefined; cliEntryPath?: string | undefined; ifRunning?: boolean | undefined }> = [];
    const fallbackOut: string[] = [];
    const fallbackRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      runCmd: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      restartRuntimeFn: async (opts) => {
        runtimeCalls.push({
          cwd: opts.cwd,
          cliEntryPath: opts.cliEntryPath,
          ifRunning: opts.ifRunning,
        });
        return {
          restarted: false,
          strategy: 'none',
          platform: 'darwin',
          installed: false,
          healthy: false,
          healthUrl: 'http://127.0.0.1:8767/api/health',
          host: '127.0.0.1',
          port: 8767,
          warnings: [],
        };
      },
      stdout: (line) => fallbackOut.push(line),
      stderr: () => undefined,
    });
    expect(fallbackRes.exitCode).toBe(0);
    expect(fallbackRes.restarted).toBe(false);
    expect(runtimeCalls).toEqual([
      {
        cwd: gitCloneDir,
        cliEntryPath: builtCliEntry,
        ifRunning: true,
      },
    ]);
    expect(fallbackOut.join('\n')).toContain(
      'Updated to v0.10.0. Restart any open MCP or serve sessions to load the new build.',
    );

    // 3. When built CLI entry exists but returns non-JSON stdout, falls back to restartRuntimeFn
    await fs.mkdir(path.dirname(builtCliEntry), { recursive: true });
    await fs.writeFile(builtCliEntry, '// built cli entry\n', 'utf8');
    const nonJsonFallbackCalls: number[] = [];
    const nonJsonRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      runCmd: async (_cmd, args) => {
        if (args[1] === 'service' && args[2] === 'restart') {
          return { exitCode: 0, stdout: 'not-json\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      restartRuntimeFn: async () => {
        nonJsonFallbackCalls.push(1);
        return {
          restarted: true,
          strategy: 'standalone',
          platform: 'darwin',
          installed: false,
          healthy: true,
          healthUrl: 'http://127.0.0.1:8767/api/health',
          host: '127.0.0.1',
          port: 8767,
          warnings: [],
        };
      },
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(nonJsonRes.exitCode).toBe(0);
    expect(nonJsonRes.restarted).toBe(true);
    expect(nonJsonFallbackCalls).toEqual([1]);
  });

  it('invokes service restart --if-running --json in npm mode and falls back cleanly', async () => {
    const npmDir = await makeTempDir('bureauhaus-npm-restart-');
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const out: string[] = [];
    const expectedBin = process.platform === 'win32' ? 'bureauhaus.cmd' : 'bureauhaus';

    const res = await runSelfUpdate({
      cwd: npmDir,
      currentVersion: '0.9.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      runCmd: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === expectedBin) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              restarted: true,
              strategy: 'service',
              warnings: [],
            }),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: (line) => out.push(line),
      stderr: () => undefined,
    });

    expect(res.exitCode).toBe(0);
    expect(res.mode).toBe('npm');
    expect(res.restarted).toBe(true);
    expect(calls).toEqual([
      { cmd: 'npm', args: ['install', '-g', '@bureauhaus/cli@latest'] },
      { cmd: expectedBin, args: ['service', 'restart', '--if-running', '--json'] },
    ]);
    expect(out.join('\n')).toContain(
      'Restarted Bureauhaus server & UI (v0.9.0-dev) — open browser tabs will auto-refresh.',
    );
  });

  it('prints pid on restart success, fails closed on stale-version restart errors, and resolves repo cwd when invoked outside clone', async () => {
    const gitCloneDir = await makeTempDir('bureauhaus-git-ver-');
    await fs.mkdir(path.join(gitCloneDir, '.git'));
    await fs.writeFile(
      path.join(gitCloneDir, 'package.json'),
      JSON.stringify({ name: 'bureauhaus', version: '0.10.2' }),
      'utf8',
    );
    const builtCliEntry = path.join(gitCloneDir, 'packages', 'cli', 'dist', 'index.js');
    await fs.mkdir(path.dirname(builtCliEntry), { recursive: true });
    await fs.writeFile(builtCliEntry, '// built cli entry\n', 'utf8');

    // 1. Prints (v<version>, pid <pid>) when JSON stdout includes both
    const okOut: string[] = [];
    const okErr: string[] = [];
    const okRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.10.1',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      nodeExecPath: '/custom/node',
      runCmd: async (cmd, args) => {
        if (cmd === '/custom/node' && args[1] === 'service') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              restarted: true,
              strategy: 'service',
              version: '0.10.2',
              pid: 12345,
              warnings: [],
            }),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: (line) => okOut.push(line),
      stderr: (line) => okErr.push(line),
    });
    expect(okRes.restarted).toBe(true);
    expect(okErr).toEqual([]);
    expect(okOut.join('\n')).toContain(
      'Restarted Bureauhaus server & UI (v0.10.2, pid 12345) — open browser tabs will auto-refresh.',
    );

    // 2. Stale-version or non-zero restart failure emits warning and NEVER prints fake restart success
    const failOut: string[] = [];
    const failErr: string[] = [];
    const failRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.10.1',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      allowRestartInTest: true,
      nodeExecPath: '/custom/node',
      runCmd: async (cmd, args) => {
        if (cmd === '/custom/node' && args[1] === 'service') {
          return {
            exitCode: 1,
            stdout: JSON.stringify({
              restarted: false,
              strategy: 'service',
              version: '0.10.0',
              pid: 9999,
              error:
                'Server at http://127.0.0.1:8767 is still serving v0.10.0 instead of expected v0.10.2. If an OS service points to a different Bureauhaus clone, run `b8s service install` from this repo and retry.',
              warnings: ['Previous server reported stale version.'],
            }),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: (line) => failOut.push(line),
      stderr: (line) => failErr.push(line),
    });
    expect(failRes.exitCode).toBe(0);
    expect(failRes.updated).toBe(true);
    expect(failRes.restarted).toBe(false);
    expect(failRes.warnings).toEqual([
      'Warning: Previous server reported stale version.',
      'Warning: Server at http://127.0.0.1:8767 is still serving v0.10.0 instead of expected v0.10.2. If an OS service points to a different Bureauhaus clone, run `b8s service install` from this repo and retry.',
    ]);
    expect(failErr.join('\n')).toContain('still serving v0.10.0 instead of expected v0.10.2');
    expect(failOut.join('\n')).not.toContain('Restarted Bureauhaus server & UI');
    expect(failOut.join('\n')).toContain(
      'Updated to v0.10.2. Restart any open MCP or serve sessions to load the new build.',
    );

    // 3. resolveUpdateRepoCwd & isBureauhausGitDir resolve git-clone repo even from unrelated cwd
    const unrelatedDir = await makeTempDir('unrelated-project-');
    expect(isBureauhausGitDir(gitCloneDir)).toBe(true);
    expect(isBureauhausGitDir(unrelatedDir)).toBe(false);
    expect(resolveUpdateRepoCwd(gitCloneDir)).toBe(gitCloneDir);

    const expectedModuleRepo = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      '..',
    );
    expect(resolveUpdateRepoCwd(unrelatedDir)).toBe(expectedModuleRepo);

    // 4. defaultRestartViaBuiltCli surfaces errors cleanly
    const directWarnings: string[] = [];
    const directAttempt = await defaultRestartViaBuiltCli({
      runCmd: async () => ({
        exitCode: 1,
        stdout: JSON.stringify({
          restarted: true,
          error: 'Simulated error',
          warnings: ['Warn one'],
        }),
        stderr: '',
      }),
      cwd: gitCloneDir,
      command: '/custom/node',
      args: [builtCliEntry, 'service', 'restart', '--if-running', '--json'],
      onWarning: (w) => directWarnings.push(w),
    });
    expect(directAttempt).toMatchObject({
      handled: true,
      restarted: false,
      error: 'Simulated error',
    });
    expect(directWarnings).toEqual(['Warn one', 'Simulated error']);
  });
});
