import { spawn, type SpawnOptions } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadProjectsRegistry,
  readBatesEnv,
  resolveDefaultBatesStateDir,
  resolveProjectLocalPaths,
} from '@bates/core';

export const DEFAULT_UI_HOST = '127.0.0.1';
export const DEFAULT_UI_PORT = 8767;
export const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 200;

export type EnsureUiStatus =
  | 'skipped'
  | 'already_running'
  | 'started'
  | 'locked_or_error';

export interface SpawnedChildLike {
  pid?: number | undefined;
  unref?: (() => unknown) | undefined;
  on?: ((event: 'error', listener: (err: Error) => void) => unknown) | undefined;
}

export type SpawnUiFn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => SpawnedChildLike;

export interface EnsureUiOptions {
  dbPath?: string | undefined;
  port?: number | undefined;
  host?: string | undefined;
  staticDir?: string | undefined;
  stateDir?: string | undefined;
  cliEntryPath?: string | undefined;
  disabled?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  spawnFn?: SpawnUiFn | undefined;
  isPidAliveFn?: ((pid: number) => boolean) | undefined;
  probeTimeoutMs?: number | undefined;
}

export interface EnsureUiResult {
  status: EnsureUiStatus;
  url: string;
  pid?: number | undefined;
  logPath?: string | undefined;
  detail?: string | undefined;
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  return typeof error.code === 'string' ? error.code : undefined;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return getErrnoCode(error) === 'EPERM';
  }
}

function parseLockPid(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'pid' in parsed &&
      typeof parsed.pid === 'number' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return parsed.pid;
    }
  } catch {
    // Ignore non-JSON lock payload
  }
  return undefined;
}

function resolveDefaultCliEntryPath(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const sibling = path.join(selfDir, 'index.js');
  if (fsSync.existsSync(sibling)) {
    return sibling;
  }
  const distEntry = path.resolve(selfDir, '..', 'dist', 'index.js');
  if (fsSync.existsSync(distEntry)) {
    return distEntry;
  }
  return sibling;
}

async function probeHealth(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetchFn(`${url}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function tryCreateLock(lockPath: string): Promise<boolean> {
  try {
    await fs.writeFile(lockPath, `${String(process.pid)}\n`, {
      flag: 'wx',
      encoding: 'utf8',
    });
    return true;
  } catch (error) {
    if (getErrnoCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

async function acquireLock(
  lockPath: string,
  isPidAliveFn: (pid: number) => boolean,
): Promise<{ acquired: true } | { acquired: false; detail: string }> {
  if (await tryCreateLock(lockPath)) {
    return { acquired: true };
  }

  let rawLock: string;
  try {
    rawLock = await fs.readFile(lockPath, 'utf8');
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return (await tryCreateLock(lockPath))
        ? { acquired: true }
        : { acquired: false, detail: 'lock_held' };
    }
    throw error;
  }

  const existingPid = parseLockPid(rawLock);
  if (existingPid !== undefined && !isPidAliveFn(existingPid)) {
    await fs.unlink(lockPath).catch(() => undefined);
    if (await tryCreateLock(lockPath)) {
      return { acquired: true };
    }
  }

  return { acquired: false, detail: 'lock_held' };
}

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  const envHome = env.HOME?.trim();
  if (envHome && envHome.length > 0) {
    return path.resolve(envHome);
  }
  return path.resolve(os.homedir());
}

/**
 * Resolves the target Bates SQLite database path for a workspace:
 * 1. Explicit `--db` path (resolved relative to `cwd`)
 * 2. Nearest `.bates/bates.db` (or legacy `.bureauhaus/bureauhaus.db`) walking upward from `cwd` (excluding `$HOME`)
 * 3. Active project's `db_path` from the global projects registry
 * 4. Default `.bates/bates.db` inside `cwd` (failing closed for `$HOME` or `/`)
 */
export async function resolveWorkspaceDbPath(
  cwd: string,
  explicitDb?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (explicitDb !== undefined && explicitDb.trim().length > 0) {
    return path.resolve(cwd, explicitDb);
  }

  const resolvedCwd = path.resolve(cwd);
  const homeDir = resolveHomeDir(env);

  let dir = resolvedCwd;
  while (true) {
    if (dir !== homeDir) {
      for (const candidate of [
        path.join(dir, '.bates', 'bates.db'),
        path.join(dir, '.bureauhaus', 'bureauhaus.db'),
      ]) {
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile()) {
            return candidate;
          }
        } catch {
          // Ignore missing candidate and continue walking upward
        }
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  if (readBatesEnv('BATES_NO_PROJECT_REGISTRY', 'BUREAUHAUS_NO_PROJECT_REGISTRY', { env }) !== '1') {
    try {
      const registry = await loadProjectsRegistry(
        readBatesEnv('BATES_PROJECTS_FILE', 'BUREAUHAUS_PROJECTS_FILE', { env }),
      );
      if (registry.active_project_id !== null) {
        const active = registry.projects.find(
          (entry) => entry.id === registry.active_project_id,
        );
        if (active) {
          return path.resolve(active.db_path);
        }
      }
    } catch {
      // Ignore invalid or unreadable global registry and fall back to cwd default
    }
  }

  if (resolvedCwd === homeDir || path.dirname(resolvedCwd) === resolvedCwd) {
    throw new Error(
      `Refusing to create orphan Bates database in "${resolvedCwd}". Pass --db, --project, or run inside an initialized project.`,
    );
  }

  return resolveProjectLocalPaths(resolvedCwd).dbPath;
}

/**
 * Ensures a detached Bates UI/HTTP server is running on `127.0.0.1:<port>`,
 * using an atomic lockfile to prevent duplicate spawns. Never throws and never
 * writes to stdout so stdio MCP transports stay pure JSON-RPC.
 */
export async function ensureUiServerRunning(
  options: EnsureUiOptions,
): Promise<EnsureUiResult> {
  const host = options.host ?? DEFAULT_UI_HOST;
  const port = options.port ?? DEFAULT_UI_PORT;
  const url = `http://${host}:${String(port)}`;
  const env = options.env ?? process.env;

  if (
    options.disabled === true ||
    readBatesEnv('BATES_NO_AUTO_UI', 'BUREAUHAUS_NO_AUTO_UI', { env }) === '1' ||
    env.VITEST === 'true' ||
    env.NODE_ENV === 'test'
  ) {
    return {
      status: 'skipped',
      url,
      detail: 'disabled',
    };
  }

  try {
    const fetchFn = options.fetchFn ?? fetch;
    const probeTimeoutMs =
      options.probeTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS;

    if (await probeHealth(fetchFn, url, probeTimeoutMs)) {
      return {
        status: 'already_running',
        url,
      };
    }

    const dbPath = options.dbPath?.trim();
    if (!dbPath) {
      return {
        status: 'skipped',
        url,
        detail: 'no_project_db',
      };
    }

    const stateDir = options.stateDir ?? resolveDefaultBatesStateDir();
    const lockPath = path.join(stateDir, 'server.lock');
    const pidPath = path.join(stateDir, 'server.pid');
    const logPath = path.join(stateDir, 'server.log');
    const isPidAliveFn = options.isPidAliveFn ?? defaultIsPidAlive;

    await fs.mkdir(stateDir, { recursive: true });
    const lockOutcome = await acquireLock(lockPath, isPidAliveFn);
    if (!lockOutcome.acquired) {
      return {
        status: 'locked_or_error',
        url,
        detail: lockOutcome.detail,
      };
    }

    let logHandle: fs.FileHandle | undefined;
    try {
      logHandle = await fs.open(logPath, 'a');
      const cliEntryPath = options.cliEntryPath ?? resolveDefaultCliEntryPath();
      const spawnArgs = [
        cliEntryPath,
        'serve',
        '--port',
        String(port),
        '--host',
        host,
        '--db',
        dbPath,
        ...(options.staticDir ? ['--static-dir', options.staticDir] : []),
      ];
      const spawnFn = options.spawnFn ?? spawn;
      const child = spawnFn(process.execPath, spawnArgs, {
        detached: true,
        stdio: ['ignore', logHandle.fd, logHandle.fd],
        env,
      });
      child.on?.('error', () => undefined);
      child.unref?.();

      const pid = child.pid;
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
        return {
          status: 'locked_or_error',
          url,
          logPath,
          detail: 'spawn_missing_pid',
        };
      }

      await fs.writeFile(pidPath, `${String(pid)}\n`, 'utf8');
      return {
        status: 'started',
        pid,
        url,
        logPath,
      };
    } finally {
      if (logHandle !== undefined) {
        await logHandle.close().catch(() => undefined);
      }
      await fs.unlink(lockPath).catch(() => undefined);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: 'locked_or_error',
      url,
      detail: message,
    };
  }
}
