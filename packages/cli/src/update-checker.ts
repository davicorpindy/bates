import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSemver } from '@bureauhaus/release';
import { z } from 'zod';

export const DEFAULT_REPO_SLUG = 'davicorpindy/bureauhaus';
export const DEFAULT_UPDATE_TIMEOUT_MS = 3_000;
export const UPDATE_CHECK_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
export const NPM_PACKAGE_NAME = '@bureauhaus/cli';

export type UpdateCheckSource = 'cache' | 'network' | 'disabled' | 'error';
export type InstallMode = 'git-clone' | 'npm';

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  checked_at: string;
  source: UpdateCheckSource;
}

export interface CheckForUpdatesOptions {
  currentVersion: string;
  cachePath?: string | undefined;
  repoSlug?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  nowMs?: number | undefined;
  timeoutMs?: number | undefined;
}

export interface RunCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<RunCommandResult>;

export interface RunSelfUpdateOptions {
  checkOnly?: boolean | undefined;
  cwd?: string | undefined;
  currentVersion: string;
  cachePath?: string | undefined;
  repoSlug?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  runCmd?: CommandRunner | undefined;
  stdout?: ((line: string) => void) | undefined;
  stderr?: ((line: string) => void) | undefined;
}

export interface RunSelfUpdateResult {
  exitCode: number;
  mode: InstallMode;
  check: UpdateCheckResult;
  updated: boolean;
}

const UpdateCacheSchema = z.object({
  current_version: z.string().min(1),
  latest_version: z.string().min(1).nullable(),
  update_available: z.boolean(),
  release_url: z.string().min(1).nullable(),
  checked_at: z.string().min(1),
});

const GithubLatestReleaseSchema = z.object({
  tag_name: z.string().min(1),
  html_url: z.string().min(1).optional(),
});

function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

function comparePrereleaseIdentifiers(a: string, b: string): number {
  const aParts = a.split('.');
  const bParts = b.split('.');
  const len = Math.max(aParts.length, bParts.length);

  for (let i = 0; i < len; i += 1) {
    const aPart = aParts[i];
    const bPart = bParts[i];
    if (aPart === undefined) {
      return -1;
    }
    if (bPart === undefined) {
      return 1;
    }
    if (aPart === bPart) {
      continue;
    }

    const aNum = /^\d+$/.test(aPart);
    const bNum = /^\d+$/.test(bPart);
    if (aNum && bNum) {
      return Number(aPart) - Number(bPart);
    }
    if (aNum !== bNum) {
      // SemVer 2.0.0: numeric identifiers always have lower precedence than non-numeric
      return aNum ? -1 : 1;
    }
    return aPart < bPart ? -1 : 1;
  }

  return 0;
}

/**
 * Returns true when `candidate` is strictly newer than `current` under SemVer 2.0.0.
 * Invalid version strings fail closed by returning false.
 */
export function isNewerSemver(current: string, candidate: string): boolean {
  try {
    const curr = parseSemver(current);
    const cand = parseSemver(candidate);

    if (cand.major !== curr.major) {
      return cand.major > curr.major;
    }
    if (cand.minor !== curr.minor) {
      return cand.minor > curr.minor;
    }
    if (cand.patch !== curr.patch) {
      return cand.patch > curr.patch;
    }
    if (curr.prerelease === cand.prerelease) {
      return false;
    }
    if (curr.prerelease !== null && cand.prerelease === null) {
      return true;
    }
    if (curr.prerelease === null && cand.prerelease !== null) {
      return false;
    }
    return comparePrereleaseIdentifiers(cand.prerelease!, curr.prerelease!) > 0;
  } catch {
    return false;
  }
}

export function isUpdateCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.BUREAUHAUS_NO_UPDATE_CHECK?.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

export function shouldSkipBackgroundUpdateNotice(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    isUpdateCheckDisabled(env) ||
    env.VITEST === 'true' ||
    env.NODE_ENV === 'test'
  );
}

export function formatUpdateNotice(result: UpdateCheckResult): string | null {
  if (!result.update_available || !result.latest_version) {
    return null;
  }
  const latest = normalizeVersion(result.latest_version);
  return `Notice: Bureauhaus v${latest} is available (current: v${normalizeVersion(result.current_version)}). Run "bureauhaus update" to upgrade.`;
}

async function readFreshCache(
  cachePath: string,
  currentVersion: string,
  nowMs: number,
): Promise<UpdateCheckResult | null> {
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = UpdateCacheSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return null;
    }

    const checkedAtMs = Date.parse(parsed.data.checked_at);
    if (
      Number.isNaN(checkedAtMs) ||
      nowMs - checkedAtMs < 0 ||
      nowMs - checkedAtMs >= UPDATE_CHECK_CACHE_TTL_MS
    ) {
      return null;
    }

    const normalizedCurrent = normalizeVersion(currentVersion);
    const latestVersion = parsed.data.latest_version
      ? normalizeVersion(parsed.data.latest_version)
      : null;

    return {
      current_version: normalizedCurrent,
      latest_version: latestVersion,
      update_available:
        latestVersion !== null && isNewerSemver(normalizedCurrent, latestVersion),
      release_url: parsed.data.release_url,
      checked_at: parsed.data.checked_at,
      source: 'cache',
    };
  } catch {
    return null;
  }
}

async function writeCacheAtomically(
  cachePath: string,
  result: UpdateCheckResult,
): Promise<void> {
  const dir = path.dirname(cachePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(cachePath)}.tmp-${String(process.pid)}-${String(Date.now())}`,
  );
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      tmpPath,
      `${JSON.stringify(
        {
          current_version: result.current_version,
          latest_version: result.latest_version,
          update_available: result.update_available,
          release_url: result.release_url,
          checked_at: result.checked_at,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    await fs.rename(tmpPath, cachePath);
  } catch {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
  }
}

/**
 * Checks GitHub Releases for a newer Bureauhaus version with a 24h file cache,
 * strict timeout, and fail-silent offline handling.
 */
export async function checkForUpdates(
  options: CheckForUpdatesOptions,
): Promise<UpdateCheckResult> {
  const nowMs = options.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const normalizedCurrent = normalizeVersion(options.currentVersion);
  const env = options.env ?? process.env;

  if (isUpdateCheckDisabled(env)) {
    return {
      current_version: normalizedCurrent,
      latest_version: null,
      update_available: false,
      release_url: null,
      checked_at: checkedAt,
      source: 'disabled',
    };
  }

  if (options.cachePath) {
    const cached = await readFreshCache(options.cachePath, normalizedCurrent, nowMs);
    if (cached !== null) {
      return cached;
    }
  }

  const repoSlug = options.repoSlug ?? DEFAULT_REPO_SLUG;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
  const url = `https://api.github.com/repos/${repoSlug}/releases/latest`;

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'bureauhaus-cli',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return {
        current_version: normalizedCurrent,
        latest_version: null,
        update_available: false,
        release_url: null,
        checked_at: checkedAt,
        source: 'error',
      };
    }

    const payload: unknown = await response.json();
    const parsed = GithubLatestReleaseSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        current_version: normalizedCurrent,
        latest_version: null,
        update_available: false,
        release_url: null,
        checked_at: checkedAt,
        source: 'error',
      };
    }

    const latestVersion = normalizeVersion(parsed.data.tag_name);
    const result: UpdateCheckResult = {
      current_version: normalizedCurrent,
      latest_version: latestVersion,
      update_available: isNewerSemver(normalizedCurrent, latestVersion),
      release_url: parsed.data.html_url ?? null,
      checked_at: checkedAt,
      source: 'network',
    };

    if (options.cachePath) {
      await writeCacheAtomically(options.cachePath, result);
    }

    return result;
  } catch {
    return {
      current_version: normalizedCurrent,
      latest_version: null,
      update_available: false,
      release_url: null,
      checked_at: checkedAt,
      source: 'error',
    };
  }
}

function isBureauhausGitDir(dir: string): boolean {
  const gitPath = path.join(dir, '.git');
  if (!fsSync.existsSync(gitPath)) {
    return false;
  }
  const pkgPath = path.join(dir, 'package.json');
  if (!fsSync.existsSync(pkgPath)) {
    return true;
  }
  try {
    const pkg = JSON.parse(fsSync.readFileSync(pkgPath, 'utf8')) as {
      name?: unknown;
    };
    return pkg.name === 'bureauhaus' || pkg.name === NPM_PACKAGE_NAME;
  } catch {
    return false;
  }
}

function findBureauhausRepoFromModule(): string | null {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (isBureauhausGitDir(cursor)) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return null;
}

/**
 * Detects whether Bureauhaus is running from a git-clone workspace or an npm install.
 */
export function detectInstallMode(cwd?: string): InstallMode {
  if (cwd !== undefined) {
    return isBureauhausGitDir(path.resolve(cwd)) ? 'git-clone' : 'npm';
  }
  if (findBureauhausRepoFromModule() !== null) {
    return 'git-clone';
  }
  return isBureauhausGitDir(process.cwd()) ? 'git-clone' : 'npm';
}

export const defaultCommandRunner: CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
): Promise<RunCommandResult> =>
  new Promise((resolve) => {
    execFile(command, args, { cwd }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ exitCode: 0, stdout, stderr });
        return;
      }
      const code =
        typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
          ? ((error as { code: number }).code || 1)
          : 1;
      resolve({
        exitCode: code,
        stdout,
        stderr: stderr || error.message,
      });
    });
  });

/**
 * Runs `bureauhaus update [--check]` across git-clone and npm installs.
 */
export async function runSelfUpdate(
  options: RunSelfUpdateOptions,
): Promise<RunSelfUpdateResult> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const stdout = options.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const runCmd = options.runCmd ?? defaultCommandRunner;
  const mode = detectInstallMode(options.cwd);

  const check = await checkForUpdates({
    currentVersion: options.currentVersion,
    cachePath: options.cachePath,
    repoSlug: options.repoSlug,
    env: options.env,
    fetchFn: options.fetchFn,
  });

  if (options.checkOnly) {
    if (check.source === 'disabled') {
      stdout(
        `Update check disabled (BUREAUHAUS_NO_UPDATE_CHECK=1). Current version: v${check.current_version}`,
      );
    } else if (check.source === 'error') {
      stdout(
        `Unable to reach GitHub Releases (current version: v${check.current_version}).`,
      );
    } else if (check.update_available && check.latest_version) {
      const releaseSuffix = check.release_url ? ` (${check.release_url})` : '';
      stdout(
        `Update available: v${check.current_version} -> v${check.latest_version}${releaseSuffix}`,
      );
    } else {
      stdout(`Bureauhaus is up to date (v${check.current_version}).`);
    }
    return {
      exitCode: 0,
      mode,
      check,
      updated: false,
    };
  }

  if (mode === 'git-clone') {
    const repoCwd =
      options.cwd !== undefined ? cwd : (findBureauhausRepoFromModule() ?? cwd);

    const statusRes = await runCmd('git', ['status', '--porcelain'], repoCwd);
    if (statusRes.exitCode !== 0) {
      stderr(
        `Failed to inspect git working tree: ${statusRes.stderr.trim() || 'git status failed'}`,
      );
      return { exitCode: statusRes.exitCode || 1, mode, check, updated: false };
    }
    if (statusRes.stdout.trim().length > 0) {
      stderr(
        'Cannot update git-clone installation with dirty working tree. Commit or stash changes first.',
      );
      return { exitCode: 1, mode, check, updated: false };
    }

    const steps: ReadonlyArray<[string, string[]]> = [
      ['git', ['pull', '--ff-only']],
      ['npm', ['install']],
      ['npm', ['run', 'build']],
      ['npm', ['run', 'build:web']],
    ];

    for (const [cmd, args] of steps) {
      stdout(`Running: ${cmd} ${args.join(' ')}`);
      const res = await runCmd(cmd, args, repoCwd);
      if (res.exitCode !== 0) {
        const detail = res.stderr.trim() || res.stdout.trim() || 'command failed';
        stderr(`Update step failed (${cmd} ${args.join(' ')}): ${detail}`);
        return { exitCode: res.exitCode || 1, mode, check, updated: false };
      }
    }

    stdout('Bureauhaus git-clone installation updated and rebuilt.');
    return { exitCode: 0, mode, check, updated: true };
  }

  stdout(`Running: npm install -g ${NPM_PACKAGE_NAME}@latest`);
  const npmRes = await runCmd(
    'npm',
    ['install', '-g', `${NPM_PACKAGE_NAME}@latest`],
    cwd,
  );
  if (npmRes.exitCode !== 0) {
    const detail = npmRes.stderr.trim() || npmRes.stdout.trim() || 'npm install failed';
    stderr(`Update failed: ${detail}`);
    return { exitCode: npmRes.exitCode || 1, mode, check, updated: false };
  }

  stdout(`Updated ${NPM_PACKAGE_NAME} to latest.`);
  return { exitCode: 0, mode, check, updated: true };
}
