import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readBatesEnv, resolveDefaultBatesStateDir } from '@bates/core';
import { z } from 'zod';

export const ServerRuntimeRecordSchema = z.object({
  pid: z.number().int().positive(),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  db_path: z.string().min(1),
  artifacts_dir: z.string().min(1),
  static_dir: z.string().min(1).optional(),
  cli_entry_path: z.string().min(1),
  version: z.string().min(1),
  ui_build_id: z.string().min(1).optional(),
  started_at: z.string().min(1),
});

export type ServerRuntimeRecord = z.infer<typeof ServerRuntimeRecordSchema>;

/**
 * Resolves the server runtime metadata file path from an explicit override,
 * `BATES_RUNTIME_FILE` (with `BUREAUHAUS_RUNTIME_FILE` fallback), or `~/.bates/server-runtime.json`.
 */
export function resolveServerRuntimePath(
  overridePath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = overridePath?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }
  const envPath = readBatesEnv('BATES_RUNTIME_FILE', 'BUREAUHAUS_RUNTIME_FILE', { env })?.trim();
  if (envPath !== undefined && envPath.length > 0) {
    return path.resolve(envPath);
  }
  return path.join(resolveDefaultBatesStateDir(), 'server-runtime.json');
}

/**
 * Atomically writes the validated server runtime metadata JSON file with
 * restrictive permissions (`0o600` on POSIX).
 */
export async function writeServerRuntime(
  record: ServerRuntimeRecord,
  runtimePath?: string,
): Promise<string> {
  const validated = ServerRuntimeRecordSchema.parse(record);
  const targetPath = resolveServerRuntimePath(runtimePath);
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${String(process.pid)}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );

  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      await fs.chmod(tmpPath, 0o600);
    }
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }

  return targetPath;
}

/**
 * Reads and validates the server runtime metadata file, returning `null` when
 * missing, unreadable, malformed JSON, or invalid against `ServerRuntimeRecordSchema`.
 */
export async function readServerRuntime(
  runtimePath?: string,
): Promise<ServerRuntimeRecord | null> {
  const targetPath = resolveServerRuntimePath(runtimePath);
  let raw: string;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const result = ServerRuntimeRecordSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * Removes the server runtime metadata file only if it currently belongs to `pid`.
 * Returns `true` when unlinked, `false` otherwise.
 */
export async function removeServerRuntimeIfOwned(
  pid: number,
  runtimePath?: string,
): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  const targetPath = resolveServerRuntimePath(runtimePath);
  const record = await readServerRuntime(targetPath);
  if (record === null || record.pid !== pid) {
    return false;
  }

  try {
    await fs.unlink(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/**
 * Checks whether a process with `pid` is currently alive (treats `EPERM` as alive).
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}
