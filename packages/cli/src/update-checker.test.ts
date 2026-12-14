import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './index.js';
import {
  UPDATE_CHECK_CACHE_TTL_MS,
  checkForUpdates,
  detectInstallMode,
  formatUpdateNotice,
  isNewerSemver,
  runSelfUpdate,
  type CommandRunner,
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

    // Clean git-clone runs pull, npm install, build, build:web
    const cleanCalls: string[] = [];
    const cleanRunner: CommandRunner = async (cmd, args) => {
      cleanCalls.push(`${cmd} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const cleanRes = await runSelfUpdate({
      cwd: gitCloneDir,
      currentVersion: '0.5.0-dev',
      env: { BUREAUHAUS_NO_UPDATE_CHECK: '1' },
      runCmd: cleanRunner,
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(cleanRes.exitCode).toBe(0);
    expect(cleanRes.updated).toBe(true);
    expect(cleanCalls).toEqual([
      'git status --porcelain',
      'git pull --ff-only',
      'npm install',
      'npm run build',
      'npm run build:web',
    ]);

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

  it('supports `bureauhaus update --check` through CLI using cached release metadata', async () => {
    const workDir = await makeTempDir('bureauhaus-cli-upd-');
    const cachePath = path.join(workDir, '.bureauhaus', 'update-check.json');
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(
      cachePath,
      JSON.stringify({
        current_version: '0.1.0-dev',
        latest_version: '0.6.0',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        checked_at: new Date().toISOString(),
      }),
      'utf8',
    );

    const stdout: string[] = [];
    const stderr: string[] = [];
    const prevDisable = process.env.BUREAUHAUS_NO_UPDATE_CHECK;
    delete process.env.BUREAUHAUS_NO_UPDATE_CHECK;
    try {
      const code = await runCli(['update', '--check'], {
        cwd: workDir,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      });
      expect(code).toBe(0);
      expect(stderr).toEqual([]);
      expect(stdout.join('\n')).toContain('Update available: v0.1.0-dev -> v0.6.0');
    } finally {
      if (prevDisable !== undefined) {
        process.env.BUREAUHAUS_NO_UPDATE_CHECK = prevDisable;
      }
    }

    const notice = formatUpdateNotice({
      current_version: '0.1.0-dev',
      latest_version: '0.6.0',
      update_available: true,
      release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
      checked_at: new Date().toISOString(),
      source: 'cache',
    });
    expect(notice).toContain('Bureauhaus v0.6.0 is available');
    expect(notice).toContain('bureauhaus update');
  });
});
