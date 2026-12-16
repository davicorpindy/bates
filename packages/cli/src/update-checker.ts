import { execFile, type ExecFileException } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBatesEnv, resolveDefaultBatesStateDir } from '@bates/core';
import { parseSemver } from '@bates/release';
import { z } from 'zod';
import {
  restartBatesRuntime,
  type RestartRuntimeOptions,
  type RestartRuntimeResult,
  type ServiceExecRunner,
} from './service-cli.js';

export const DEFAULT_REPO_SLUG = 'davicorpindy/bates';
export const DEFAULT_UPDATE_TIMEOUT_MS = 3_000;
export const UPDATE_CHECK_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
export const NPM_PACKAGE_NAME = '@bates/cli';
const LOCKFILE_PATH = 'package-lock.json';
const MAX_DIRTY_FILES_SHOWN = 10;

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

export interface CommandRunnerDeps {
  platform?: NodeJS.Platform | undefined;
  execFileFn?: ExecFileFn | undefined;
}

export type ExecFileCallback = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
) => void;

export type ExecFileFn = (
  file: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; shell?: boolean | undefined },
  callback: ExecFileCallback,
) => unknown;

export type CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<RunCommandResult>;

export interface RunSelfUpdateOptions {
  checkOnly?: boolean | undefined;
  noLink?: boolean | undefined;
  noRestart?: boolean | undefined;
  cwd?: string | undefined;
  currentVersion: string;
  cachePath?: string | undefined;
  repoSlug?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  runCmd?: CommandRunner | undefined;
  restartServiceFn?: (() => Promise<boolean>) | undefined;
  restartRuntimeFn?:
    | ((options: RestartRuntimeOptions) => Promise<RestartRuntimeResult>)
    | undefined;
  allowRestartInTest?: boolean | undefined;
  nodeExecPath?: string | undefined;
  nowMs?: number | undefined;
  stdout?: ((line: string) => void) | undefined;
  stderr?: ((line: string) => void) | undefined;
}

export interface RunSelfUpdateResult {
  exitCode: number;
  mode: InstallMode;
  check: UpdateCheckResult;
  updated: boolean;
  new_version?: string | undefined;
  linked?: boolean | undefined;
  restarted?: boolean | undefined;
  warnings?: string[] | undefined;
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
  html_url: z.string().min(1).nullish(),
});

const GithubReleaseItemSchema = z.object({
  tag_name: z.string().min(1),
  html_url: z.string().min(1).nullish(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
});

const GithubReleasesListSchema = z.array(GithubReleaseItemSchema);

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
  const flag = readBatesEnv('BATES_NO_UPDATE_CHECK', 'BUREAUHAUS_NO_UPDATE_CHECK', { env })
    ?.trim()
    .toLowerCase();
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

export function resolveGlobalUpdateCachePath(
  overridePath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const trimmedOverride = overridePath?.trim();
  if (trimmedOverride) {
    return trimmedOverride;
  }
  const envPath = readBatesEnv('BATES_UPDATE_CACHE_FILE', 'BUREAUHAUS_UPDATE_CACHE_FILE', {
    env,
  })?.trim();
  if (envPath) {
    return envPath;
  }
  return path.join(resolveDefaultBatesStateDir(), 'update-check.json');
}

export function resolveUpdateCacheTtlMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = readBatesEnv('BATES_UPDATE_CHECK_TTL_MS', 'BUREAUHAUS_UPDATE_CHECK_TTL_MS', {
    env,
  })?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return UPDATE_CHECK_CACHE_TTL_MS;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return UPDATE_CHECK_CACHE_TTL_MS;
  }
  return parsed;
}

export function formatUpdateNotice(result: UpdateCheckResult): string | null {
  if (!result.update_available || !result.latest_version) {
    return null;
  }
  const latest = normalizeVersion(result.latest_version);
  return `Notice: Bates v${latest} is available (current: v${normalizeVersion(result.current_version)}). Run "b8s update" (or "bates update") to upgrade.`;
}

async function readFreshCache(
  cachePath: string,
  currentVersion: string,
  nowMs: number,
  env: NodeJS.ProcessEnv,
): Promise<UpdateCheckResult | null> {
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = UpdateCacheSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return null;
    }

    const ttlMs = resolveUpdateCacheTtlMs(env);
    const checkedAtMs = Date.parse(parsed.data.checked_at);
    if (
      Number.isNaN(checkedAtMs) ||
      nowMs - checkedAtMs < 0 ||
      nowMs - checkedAtMs >= ttlMs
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
 * Checks GitHub Releases for a newer Bates version with a configurable
 * file cache (default 6h), prerelease fallback, strict timeout, and fail-silent handling.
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
    const cached = await readFreshCache(options.cachePath, normalizedCurrent, nowMs, env);
    if (cached !== null) {
      return cached;
    }
  }

  const repoSlug = options.repoSlug ?? DEFAULT_REPO_SLUG;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
  const baseUrl = `https://api.github.com/repos/${repoSlug}`;
  const requestHeaders = {
    'User-Agent': 'bates-cli',
    Accept: 'application/vnd.github+json',
  };

  const makeErrorResult = (): UpdateCheckResult => ({
    current_version: normalizedCurrent,
    latest_version: null,
    update_available: false,
    release_url: null,
    checked_at: checkedAt,
    source: 'error',
  });

  try {
    const response = await fetchFn(`${baseUrl}/releases/latest`, {
      method: 'GET',
      headers: requestHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });

    let latestCandidate: { version: string; releaseUrl: string | null } | null = null;
    if (response.ok) {
      const payload: unknown = await response.json();
      const parsed = GithubLatestReleaseSchema.safeParse(payload);
      if (!parsed.success) {
        return makeErrorResult();
      }
      latestCandidate = {
        version: normalizeVersion(parsed.data.tag_name),
        releaseUrl: parsed.data.html_url ?? null,
      };
    } else if (response.status !== 404) {
      return makeErrorResult();
    }

    const isPrereleaseCurrent = normalizedCurrent.includes('-');
    const shouldQueryReleasesList =
      latestCandidate === null ||
      (isPrereleaseCurrent && !isNewerSemver(normalizedCurrent, latestCandidate.version));

    if (shouldQueryReleasesList) {
      try {
        const listResponse = await fetchFn(`${baseUrl}/releases?per_page=10`, {
          method: 'GET',
          headers: requestHeaders,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!listResponse.ok) {
          if (latestCandidate === null) {
            return makeErrorResult();
          }
        } else {
          const listPayload: unknown = await listResponse.json();
          const parsedList = GithubReleasesListSchema.safeParse(listPayload);
          if (!parsedList.success) {
            if (latestCandidate === null) {
              return makeErrorResult();
            }
          } else {
            let best: { version: string; releaseUrl: string | null } | null = latestCandidate;
            for (const item of parsedList.data) {
              if (item.draft === true) {
                continue;
              }
              const tagVersion = normalizeVersion(item.tag_name);
              try {
                parseSemver(tagVersion);
              } catch {
                continue;
              }
              if (best === null || isNewerSemver(best.version, tagVersion)) {
                best = {
                  version: tagVersion,
                  releaseUrl: item.html_url ?? null,
                };
              }
            }
            latestCandidate = best;
          }
        }
      } catch {
        if (latestCandidate === null) {
          return makeErrorResult();
        }
      }
    }

    const latestVersion = latestCandidate?.version ?? null;
    const result: UpdateCheckResult = {
      current_version: normalizedCurrent,
      latest_version: latestVersion,
      update_available:
        latestVersion !== null && isNewerSemver(normalizedCurrent, latestVersion),
      release_url: latestCandidate?.releaseUrl ?? null,
      checked_at: checkedAt,
      source: 'network',
    };

    if (options.cachePath) {
      await writeCacheAtomically(options.cachePath, result);
    }

    return result;
  } catch {
    return makeErrorResult();
  }
}

export function isBatesGitDir(dir: string): boolean {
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
    return pkg.name === 'bates' || pkg.name === NPM_PACKAGE_NAME;
  } catch {
    return false;
  }
}

/**
 * Resolves the Bates repository root for `b8s update`: prefers `cwd` when it is
 * a Bates git checkout, otherwise falls back to the git clone containing the CLI module.
 */
export function resolveUpdateRepoCwd(cwd?: string): string | undefined {
  if (cwd !== undefined && isBatesGitDir(path.resolve(cwd))) {
    return path.resolve(cwd);
  }
  return findBatesRepoFromModule() ?? cwd;
}

type PackageNameMatch = 'any' | 'root-only' | 'root-or-cli';

function readBatesPackageVersion(
  pkgPath: string,
  nameMatch: PackageNameMatch,
): string | null {
  try {
    if (!fsSync.existsSync(pkgPath)) {
      return null;
    }
    const pkg = JSON.parse(fsSync.readFileSync(pkgPath, 'utf8')) as {
      name?: unknown;
      version?: unknown;
    };
    if (nameMatch === 'root-only' && pkg.name !== 'bates') {
      return null;
    }
    if (
      nameMatch === 'root-or-cli' &&
      pkg.name !== 'bates' &&
      pkg.name !== NPM_PACKAGE_NAME
    ) {
      return null;
    }
    if (typeof pkg.version === 'string' && pkg.version.trim().length > 0) {
      return normalizeVersion(pkg.version);
    }
    return null;
  } catch {
    return null;
  }
}

function findPackageVersionInParents(
  startDir: string,
  nameMatch: 'root-only' | 'root-or-cli',
): string | null {
  let cursor = startDir;
  for (let i = 0; i < 6; i += 1) {
    const version = readBatesPackageVersion(
      path.join(cursor, 'package.json'),
      nameMatch,
    );
    if (version !== null) {
      return version;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return null;
}

function findBatesRepoFromModule(): string | null {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (isBatesGitDir(cursor)) {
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
 * Resolves the installed Bates version from the repository root (or packaged
 * `package.json`), falling back to `fallback` if unavailable.
 */
export function resolveInstalledVersion(
  fallback = '0.0.0-dev',
  startDir?: string,
): string {
  if (startDir === undefined) {
    const repoDir = findBatesRepoFromModule();
    if (repoDir !== null) {
      const repoVersion = readBatesPackageVersion(
        path.join(repoDir, 'package.json'),
        'any',
      );
      if (repoVersion !== null) {
        return repoVersion;
      }
    }
  }

  const walkStart = startDir ?? path.dirname(fileURLToPath(import.meta.url));
  const rootVersion = findPackageVersionInParents(walkStart, 'root-only');
  if (rootVersion !== null) {
    return rootVersion;
  }

  return findPackageVersionInParents(walkStart, 'root-or-cli') ?? fallback;
}

/**
 * Detects whether Bates is running from a git-clone workspace or an npm install.
 */
export function detectInstallMode(cwd?: string): InstallMode {
  if (cwd !== undefined) {
    return isBatesGitDir(path.resolve(cwd)) ? 'git-clone' : 'npm';
  }
  if (findBatesRepoFromModule() !== null) {
    return 'git-clone';
  }
  return isBatesGitDir(process.cwd()) ? 'git-clone' : 'npm';
}

const UNSAFE_WINDOWS_SHELL_ARG_PATTERN = /[&|<>^%!"';`\r\n]/;
const UPDATE_STEPS_SCRIPT_RELATIVE_PATH = path.join('scripts', 'update-steps.mjs');
const MANUAL_GIT_CLONE_UPDATE_HINT =
  'Manual fallback: run `npm install && npm run build && npm run build:web && npm link --workspace=@bates/cli`.';

/**
 * Returns true when Node requires `shell: true` to spawn a `.cmd`/`.bat` shim on Windows
 * (CVE-2024-27980 / EINVAL guard), while keeping real binaries like `git` on the direct path.
 */
export function needsWindowsShell(
  command: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') {
    return false;
  }
  const normalized = command.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  const base = path.win32.basename(normalized);
  return (
    base === 'npm' ||
    base === 'npm.cmd' ||
    base === 'npx' ||
    base === 'npx.cmd' ||
    base.endsWith('.cmd') ||
    base.endsWith('.bat')
  );
}

/**
 * Returns true if an argument contains Windows shell metacharacters that could alter command parsing.
 */
export function hasUnsafeShellMetacharacters(arg: string): boolean {
  return UNSAFE_WINDOWS_SHELL_ARG_PATTERN.test(arg);
}

function isSpawnFailureDetail(detail: string): boolean {
  return /\b(?:EINVAL|ENOENT)\b/i.test(detail);
}

export function createDefaultCommandRunner(
  deps: CommandRunnerDeps = {},
): CommandRunner {
  const platform = deps.platform ?? process.platform;
  const execFileFn: ExecFileFn = deps.execFileFn ?? execFile;

  return (command: string, args: string[], cwd: string): Promise<RunCommandResult> => {
    const useShell = needsWindowsShell(command, platform);
    if (useShell && args.some((arg) => hasUnsafeShellMetacharacters(arg))) {
      return Promise.resolve({
        exitCode: 1,
        stdout: '',
        stderr: `Refused to invoke "${command}" via Windows shell: argument contains disallowed shell metacharacters.`,
      });
    }

    return new Promise((resolve) => {
      const execOptions = useShell ? { cwd, shell: true } : { cwd };
      execFileFn(command, args, execOptions, (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout, stderr });
          return;
        }
        const rawCode = error.code;
        const code = typeof rawCode === 'number' ? rawCode || 1 : 1;
        const errCode =
          typeof rawCode === 'string' && rawCode.length > 0 ? rawCode : null;
        const fallbackMessage =
          errCode && !error.message.includes(errCode)
            ? `${error.message} (${errCode})`
            : error.message;
        resolve({
          exitCode: code,
          stdout,
          stderr: stderr || fallbackMessage,
        });
      });
    });
  };
}

export const defaultCommandRunner: CommandRunner = createDefaultCommandRunner();

function adaptCommandRunnerToExecRunner(
  runCmd: CommandRunner,
  defaultCwd: string,
): ServiceExecRunner {
  return (command, args, options) => runCmd(command, args, options?.cwd ?? defaultCwd);
}

interface RestartJsonPayload {
  restarted: boolean;
  strategy?: string | undefined;
  version?: string | undefined;
  pid?: number | undefined;
  error?: string | undefined;
  warnings?: string[] | undefined;
}

export interface DefaultRestartViaBuiltCliOptions {
  runCmd: CommandRunner;
  cwd: string;
  command: string;
  args: string[];
  fallbackOnSpawnError?: boolean | undefined;
  onWarning?: ((warning: string) => void) | undefined;
}

export type RestartViaCliAttempt =
  | {
      handled: true;
      restarted: boolean;
      strategy?: string | undefined;
      version?: string | undefined;
      pid?: number | undefined;
      error?: string | undefined;
      warnings: string[];
    }
  | {
      handled: false;
      warnings: string[];
    };

function parseRestartJsonOutput(stdoutText: string): RestartJsonPayload | null {
  const trimmed = stdoutText.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object') {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.restarted !== 'boolean') {
      return null;
    }
    const strategy =
      typeof record.strategy === 'string' && record.strategy.trim().length > 0
        ? record.strategy.trim()
        : undefined;
    const version =
      typeof record.version === 'string' && record.version.trim().length > 0
        ? record.version.trim()
        : undefined;
    const pid =
      typeof record.pid === 'number' && Number.isInteger(record.pid) && record.pid > 0
        ? record.pid
        : undefined;
    const error =
      typeof record.error === 'string' && record.error.trim().length > 0
        ? record.error.trim()
        : undefined;
    const warnings = Array.isArray(record.warnings)
      ? record.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
      : undefined;
    return {
      restarted: record.restarted,
      ...(strategy !== undefined ? { strategy } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(pid !== undefined ? { pid } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(warnings !== undefined ? { warnings } : {}),
    };
  } catch {
    return null;
  }
}

export async function defaultRestartViaBuiltCli(
  options: DefaultRestartViaBuiltCliOptions,
): Promise<RestartViaCliAttempt> {
  const { runCmd, command, args, cwd, onWarning, fallbackOnSpawnError } = options;
  const restartRes = await runCmd(command, args, cwd);
  const parsed = parseRestartJsonOutput(restartRes.stdout);
  const collectedWarnings: string[] = [];
  const emitWarning = (warning: string): void => {
    collectedWarnings.push(warning);
    onWarning?.(warning);
  };

  if (parsed !== null) {
    for (const w of parsed.warnings ?? []) {
      emitWarning(w);
    }
    if (parsed.error) {
      emitWarning(parsed.error);
      return {
        handled: true,
        restarted: false,
        ...(parsed.strategy !== undefined ? { strategy: parsed.strategy } : {}),
        ...(parsed.version !== undefined ? { version: parsed.version } : {}),
        ...(parsed.pid !== undefined ? { pid: parsed.pid } : {}),
        error: parsed.error,
        warnings: collectedWarnings,
      };
    }
    if (restartRes.exitCode !== 0) {
      const detail = restartRes.stderr.trim() || restartRes.stdout.trim();
      const errMsg = `failed to restart Bates server: ${detail || `exited ${String(restartRes.exitCode)}`}`;
      emitWarning(errMsg);
      return {
        handled: true,
        restarted: false,
        ...(parsed.strategy !== undefined ? { strategy: parsed.strategy } : {}),
        ...(parsed.version !== undefined ? { version: parsed.version } : {}),
        ...(parsed.pid !== undefined ? { pid: parsed.pid } : {}),
        error: errMsg,
        warnings: collectedWarnings,
      };
    }
    return {
      handled: true,
      restarted: parsed.restarted,
      ...(parsed.strategy !== undefined ? { strategy: parsed.strategy } : {}),
      ...(parsed.version !== undefined ? { version: parsed.version } : {}),
      ...(parsed.pid !== undefined ? { pid: parsed.pid } : {}),
      warnings: collectedWarnings,
    };
  }

  if (restartRes.exitCode !== 0) {
    const detail = restartRes.stderr.trim() || restartRes.stdout.trim();
    if (fallbackOnSpawnError && isSpawnFailureDetail(detail)) {
      return { handled: false, warnings: collectedWarnings };
    }
    const errMsg = `failed to restart Bates server: ${detail || `exited ${String(restartRes.exitCode)}`}`;
    emitWarning(errMsg);
    return {
      handled: true,
      restarted: false,
      error: errMsg,
      warnings: collectedWarnings,
    };
  }

  return { handled: false, warnings: collectedWarnings };
}

function emitPostUpdateVersionMessages(
  stdout: (line: string) => void,
  newVersion: string,
  restartInfo: {
    restarted: boolean;
    version?: string | undefined;
    pid?: number | undefined;
  },
): void {
  if (restartInfo.restarted) {
    const displayVersion = normalizeVersion(restartInfo.version ?? newVersion);
    const pidSuffix =
      restartInfo.pid !== undefined ? `, pid ${String(restartInfo.pid)}` : '';
    stdout(
      `Restarted Bates server & UI (v${displayVersion}${pidSuffix}) — open browser tabs will auto-refresh.`,
    );
    stdout(
      `Updated to v${newVersion}. Restart any open MCP stdio sessions if needed.`,
    );
    return;
  }
  stdout(
    `Updated to v${newVersion}. Restart any open MCP or serve sessions to load the new build.`,
  );
}

function parsePorcelainStatusPaths(stdout: string): string[] {
  const paths: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.trim().length === 0) {
      continue;
    }
    const filePath = /^.{2} /.test(rawLine) ? rawLine.slice(3).trim() : rawLine.trim();
    if (filePath.length > 0) {
      paths.push(filePath);
    }
  }
  return paths;
}

async function runFallbackGitClonePostPullSteps(params: {
  runCmd: CommandRunner;
  npmCmd: string;
  repoCwd: string;
  noLink: boolean;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  warnings: string[];
}): Promise<{ exitCode: number; linked: boolean }> {
  const { runCmd, npmCmd, repoCwd, noLink, stdout, stderr, warnings } = params;
  const steps: ReadonlyArray<[string, string[]]> = [
    [npmCmd, ['install']],
    [npmCmd, ['run', 'build']],
    [npmCmd, ['run', 'build:web']],
  ];

  for (const [cmd, args] of steps) {
    stdout(`Running: ${cmd} ${args.join(' ')}`);
    const res = await runCmd(cmd, args, repoCwd);
    if (res.exitCode !== 0) {
      const detail = res.stderr.trim() || res.stdout.trim() || 'command failed';
      stderr(`Update step failed (${cmd} ${args.join(' ')}): ${detail}`);
      if (isSpawnFailureDetail(detail)) {
        stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
      }
      return { exitCode: res.exitCode || 1, linked: false };
    }
  }

  let linked = false;
  if (!noLink) {
    stdout(`Running: ${npmCmd} link --workspace=${NPM_PACKAGE_NAME}`);
    const linkRes = await runCmd(
      npmCmd,
      ['link', `--workspace=${NPM_PACKAGE_NAME}`],
      repoCwd,
    );
    if (linkRes.exitCode !== 0) {
      const warning = `Warning: npm link --workspace=${NPM_PACKAGE_NAME} exited ${String(linkRes.exitCode)}; run it manually if b8s/bates shims need refreshing.`;
      warnings.push(warning);
      stderr(warning);
      const linkDetail = linkRes.stderr.trim() || linkRes.stdout.trim();
      if (isSpawnFailureDetail(linkDetail)) {
        warnings.push(MANUAL_GIT_CLONE_UPDATE_HINT);
        stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
      }
    } else {
      linked = true;
    }
  }

  return { exitCode: 0, linked };
}

/**
 * Runs `bates update [--check] [--no-link] [--no-restart]` across git-clone and npm installs.
 */
export async function runSelfUpdate(
  options: RunSelfUpdateOptions,
): Promise<RunSelfUpdateResult> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const stdout = options.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const runCmd = options.runCmd ?? defaultCommandRunner;
  const env = options.env ?? process.env;
  const mode = detectInstallMode(options.cwd);
  const npmCmd =
    options.runCmd === undefined && process.platform === 'win32' ? 'npm.cmd' : 'npm';

  const check = await checkForUpdates({
    currentVersion: options.currentVersion,
    cachePath: options.cachePath,
    repoSlug: options.repoSlug,
    env,
    fetchFn: options.fetchFn,
    nowMs: options.nowMs,
  });

  if (options.checkOnly) {
    if (check.source === 'disabled') {
      stdout(
        `Update check disabled (BATES_NO_UPDATE_CHECK=1). Current version: v${check.current_version}`,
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
      stdout(`Bates is up to date (v${check.current_version}).`);
    }
    return {
      exitCode: 0,
      mode,
      check,
      updated: false,
    };
  }

  const warnings: string[] = [];
  const normalizedCurrent = normalizeVersion(options.currentVersion);
  const isTestEnv =
    env.VITEST === 'true' ||
    env.NODE_ENV === 'test' ||
    process.env.VITEST === 'true' ||
    process.env.NODE_ENV === 'test';

  interface RestartOutcome {
    restarted: boolean;
    version?: string | undefined;
    pid?: number | undefined;
  }

  const maybeRestartService = async (
    serviceCwd: string,
    restartMode: InstallMode,
    expectedVersion?: string,
  ): Promise<RestartOutcome> => {
    if (options.noRestart) {
      return { restarted: false };
    }
    if (
      options.restartServiceFn === undefined &&
      options.restartRuntimeFn === undefined &&
      !options.allowRestartInTest &&
      isTestEnv
    ) {
      return { restarted: false };
    }
    const pushWarning = (rawWarning: string): void => {
      const text = rawWarning.startsWith('Warning:') ? rawWarning : `Warning: ${rawWarning}`;
      warnings.push(text);
      stderr(text);
    };
    try {
      if (options.restartServiceFn) {
        return { restarted: await options.restartServiceFn() };
      }

      const restartRuntime = options.restartRuntimeFn ?? restartBatesRuntime;
      const execRunner = adaptCommandRunnerToExecRunner(runCmd, serviceCwd);
      const nodeExecPath = options.nodeExecPath ?? process.execPath;
      const restartSubArgs = [
        'service',
        'restart',
        '--if-running',
        '--json',
        ...(expectedVersion !== undefined ? ['--expected-version', expectedVersion] : []),
      ];

      let cliEntryPath: string | undefined;
      let staticDir: string | undefined;
      let cliCommand: string | undefined;
      let cliArgs: string[] | undefined;
      let fallbackOnSpawnError = false;

      if (restartMode === 'git-clone') {
        const builtCliEntry = path.join(serviceCwd, 'packages', 'cli', 'dist', 'index.js');
        const builtStaticDir = path.join(serviceCwd, 'packages', 'web', 'dist-web');
        cliEntryPath = builtCliEntry;
        staticDir = fsSync.existsSync(builtStaticDir) ? builtStaticDir : undefined;
        if (fsSync.existsSync(builtCliEntry)) {
          cliCommand = nodeExecPath;
          cliArgs = [builtCliEntry, ...restartSubArgs];
        }
      } else if (options.restartRuntimeFn === undefined) {
        cliCommand = process.platform === 'win32' ? 'bates.cmd' : 'bates';
        cliArgs = restartSubArgs;
        fallbackOnSpawnError = true;
      }

      if (cliCommand !== undefined && cliArgs !== undefined) {
        const cliAttempt = await defaultRestartViaBuiltCli({
          runCmd,
          command: cliCommand,
          args: cliArgs,
          cwd: serviceCwd,
          onWarning: pushWarning,
          fallbackOnSpawnError,
        });
        if (cliAttempt.handled) {
          return {
            restarted: cliAttempt.restarted && !cliAttempt.error,
            ...(cliAttempt.version !== undefined ? { version: cliAttempt.version } : {}),
            ...(cliAttempt.pid !== undefined ? { pid: cliAttempt.pid } : {}),
          };
        }
      }

      const runtimeRes = await restartRuntime({
        cwd: serviceCwd,
        ...(cliEntryPath !== undefined ? { cliEntryPath } : {}),
        ...(staticDir !== undefined ? { staticDir } : {}),
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        execRunner,
        ifRunning: true,
        env,
        nodeExecPath,
      });
      for (const w of runtimeRes.warnings) {
        pushWarning(w);
      }
      if (runtimeRes.error) {
        pushWarning(runtimeRes.error);
        return { restarted: false };
      }
      return {
        restarted: runtimeRes.restarted,
        ...(runtimeRes.version !== undefined ? { version: runtimeRes.version } : {}),
        ...(runtimeRes.pid !== undefined ? { pid: runtimeRes.pid } : {}),
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      pushWarning(`failed to restart Bates OS service: ${detail}`);
      return { restarted: false };
    }
  };

  const refreshCacheAfterUpdate = async (newVersion: string): Promise<void> => {
    if (!options.cachePath) {
      return;
    }
    await writeCacheAtomically(options.cachePath, {
      current_version: newVersion,
      latest_version: newVersion,
      update_available: false,
      release_url: check.release_url,
      checked_at: new Date(options.nowMs ?? Date.now()).toISOString(),
      source: 'network',
    });
  };

  if (mode === 'git-clone') {
    const repoCwd =
      options.cwd !== undefined ? cwd : (findBatesRepoFromModule() ?? cwd);

    const statusRes = await runCmd('git', ['status', '--porcelain'], repoCwd);
    if (statusRes.exitCode !== 0) {
      const detail = statusRes.stderr.trim() || 'git status failed';
      stderr(`Failed to inspect git working tree: ${detail}`);
      if (isSpawnFailureDetail(detail)) {
        stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
      }
      return { exitCode: statusRes.exitCode || 1, mode, check, updated: false };
    }
    const changedPaths = parsePorcelainStatusPaths(statusRes.stdout);
    const dirtyPaths = changedPaths.filter((filePath) => filePath !== LOCKFILE_PATH);
    if (dirtyPaths.length > 0) {
      const shown = dirtyPaths.slice(0, MAX_DIRTY_FILES_SHOWN);
      const remaining = dirtyPaths.length - shown.length;
      const moreSuffix = remaining > 0 ? `, ...and ${String(remaining)} more` : '';
      stderr(
        `Cannot update git-clone installation with dirty working tree. Commit or stash changes first. Dirty files: ${shown.join(', ')}${moreSuffix}`,
      );
      return { exitCode: 1, mode, check, updated: false };
    }

    if (changedPaths.length > 0) {
      stdout(`Note: restoring modified ${LOCKFILE_PATH} before updating.`);
      const restoreRes = await runCmd(
        'git',
        ['checkout', '--', LOCKFILE_PATH],
        repoCwd,
      );
      if (restoreRes.exitCode !== 0) {
        const detail =
          restoreRes.stderr.trim() || restoreRes.stdout.trim() || 'git checkout failed';
        stderr(`Failed to restore ${LOCKFILE_PATH}: ${detail}`);
        if (isSpawnFailureDetail(detail)) {
          stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
        }
        return { exitCode: restoreRes.exitCode || 1, mode, check, updated: false };
      }
    }

    stdout(`Repository: ${repoCwd}`);
    stdout('Running: git pull --ff-only');
    const pullRes = await runCmd('git', ['pull', '--ff-only'], repoCwd);
    if (pullRes.exitCode !== 0) {
      const detail = pullRes.stderr.trim() || pullRes.stdout.trim() || 'command failed';
      stderr(`Update step failed (git pull --ff-only): ${detail}`);
      if (isSpawnFailureDetail(detail)) {
        stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
      }
      return { exitCode: pullRes.exitCode || 1, mode, check, updated: false };
    }

    let linked = false;
    const updateStepsScript = path.join(repoCwd, UPDATE_STEPS_SCRIPT_RELATIVE_PATH);
    if (fsSync.existsSync(updateStepsScript)) {
      const scriptArgs = [updateStepsScript, '--repo', repoCwd];
      if (options.noLink) {
        scriptArgs.push('--no-link');
      }
      stdout(`Running: ${process.execPath} ${scriptArgs.join(' ')}`);
      const scriptRes = await runCmd(process.execPath, scriptArgs, repoCwd);
      if (scriptRes.stdout.trim().length > 0) {
        stdout(scriptRes.stdout.trimEnd());
      }
      if (scriptRes.exitCode !== 0) {
        const detail =
          scriptRes.stderr.trim() || scriptRes.stdout.trim() || 'update script failed';
        stderr(
          `Update step failed (${process.execPath} ${scriptArgs.join(' ')}): ${detail}`,
        );
        if (!detail.includes(MANUAL_GIT_CLONE_UPDATE_HINT)) {
          stderr(MANUAL_GIT_CLONE_UPDATE_HINT);
        }
        return { exitCode: scriptRes.exitCode || 1, mode, check, updated: false };
      }
      const scriptStderr = scriptRes.stderr.trim();
      if (scriptStderr.length > 0) {
        stderr(scriptStderr);
      }
      if (!options.noLink) {
        if (scriptStderr.includes('Warning: npm link')) {
          warnings.push(scriptStderr);
        } else {
          linked = true;
        }
      }
    } else {
      const fallbackRes = await runFallbackGitClonePostPullSteps({
        runCmd,
        npmCmd,
        repoCwd,
        noLink: Boolean(options.noLink),
        stdout,
        stderr,
        warnings,
      });
      if (fallbackRes.exitCode !== 0) {
        return { exitCode: fallbackRes.exitCode, mode, check, updated: false };
      }
      linked = fallbackRes.linked;
    }

    const diskVersion = readBatesPackageVersion(
      path.join(repoCwd, 'package.json'),
      'any',
    );
    const newVersion =
      diskVersion && (diskVersion !== normalizedCurrent || !check.update_available)
        ? diskVersion
        : (check.latest_version ?? diskVersion ?? normalizedCurrent);

    await refreshCacheAfterUpdate(newVersion);
    const restartInfo = await maybeRestartService(repoCwd, 'git-clone', newVersion);

    stdout('Bates git-clone installation updated and rebuilt.');
    emitPostUpdateVersionMessages(stdout, newVersion, restartInfo);
    return {
      exitCode: 0,
      mode,
      check,
      updated: true,
      new_version: newVersion,
      linked,
      restarted: restartInfo.restarted,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  stdout(`Running: ${npmCmd} install -g ${NPM_PACKAGE_NAME}@latest`);
  const npmRes = await runCmd(
    npmCmd,
    ['install', '-g', `${NPM_PACKAGE_NAME}@latest`],
    cwd,
  );
  if (npmRes.exitCode !== 0) {
    const detail = npmRes.stderr.trim() || npmRes.stdout.trim() || 'npm install failed';
    stderr(`Update failed: ${detail}`);
    if (isSpawnFailureDetail(detail)) {
      stderr(`Manual fallback: run \`npm install -g ${NPM_PACKAGE_NAME}@latest\`.`);
    }
    return { exitCode: npmRes.exitCode || 1, mode, check, updated: false };
  }

  const newVersion = check.latest_version ?? normalizedCurrent;
  await refreshCacheAfterUpdate(newVersion);
  const restartInfo = await maybeRestartService(
    cwd,
    'npm',
    check.latest_version ?? undefined,
  );

  stdout(`Updated ${NPM_PACKAGE_NAME} to latest.`);
  emitPostUpdateVersionMessages(stdout, newVersion, restartInfo);
  return {
    exitCode: 0,
    mode,
    check,
    updated: true,
    new_version: newVersion,
    restarted: restartInfo.restarted,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
