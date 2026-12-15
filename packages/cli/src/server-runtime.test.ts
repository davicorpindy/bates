import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ServerRuntimeRecordSchema,
  isProcessAlive,
  readServerRuntime,
  removeServerRuntimeIfOwned,
  resolveServerRuntimePath,
  writeServerRuntime,
  type ServerRuntimeRecord,
} from './server-runtime.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-runtime-test-'));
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

function sampleRecord(overrides: Partial<ServerRuntimeRecord> = {}): ServerRuntimeRecord {
  return {
    pid: process.pid,
    host: '127.0.0.1',
    port: 8767,
    db_path: '/tmp/repo/.bureauhaus/bureauhaus.db',
    artifacts_dir: '/tmp/repo/.bureauhaus/artifacts',
    static_dir: '/tmp/packages/web/dist',
    cli_entry_path: '/tmp/packages/cli/dist/index.js',
    version: '0.10.0-dev',
    ui_build_id: '0123456789abcdef',
    started_at: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

describe('@bureauhaus/cli server-runtime', () => {
  it('resolves runtime path in precedence: override > BUREAUHAUS_RUNTIME_FILE > homedir default', () => {
    expect(
      resolveServerRuntimePath('/tmp/custom/runtime.json', {
        BUREAUHAUS_RUNTIME_FILE: '/tmp/env/runtime.json',
      }),
    ).toBe(path.resolve('/tmp/custom/runtime.json'));

    expect(
      resolveServerRuntimePath('   ', {
        BUREAUHAUS_RUNTIME_FILE: '/tmp/env/runtime.json',
      }),
    ).toBe(path.resolve('/tmp/env/runtime.json'));

    expect(resolveServerRuntimePath(undefined, {})).toBe(
      path.join(os.homedir(), '.bureauhaus', 'server-runtime.json'),
    );
  });

  it('writes and reads runtime record atomically with 0o600 permissions on POSIX', async () => {
    const dir = await makeTempDir();
    const runtimePath = path.join(dir, 'nested', 'server-runtime.json');
    const record = sampleRecord();

    const writtenPath = await writeServerRuntime(record, runtimePath);
    expect(writtenPath).toBe(runtimePath);

    const loaded = await readServerRuntime(runtimePath);
    expect(loaded).toEqual(record);

    if (process.platform !== 'win32') {
      const stat = await fs.stat(runtimePath);
      expect(stat.mode & 0o777).toBe(0o600);
    }

    const dirEntries = await fs.readdir(path.dirname(runtimePath));
    expect(dirEntries).toEqual(['server-runtime.json']);
  });

  it('supports optional static_dir and ui_build_id fields and rejects invalid records', async () => {
    const dir = await makeTempDir();
    const runtimePath = path.join(dir, 'server-runtime.json');
    const minimal: ServerRuntimeRecord = {
      pid: 4242,
      host: '127.0.0.1',
      port: 8767,
      db_path: '/tmp/db.sqlite',
      artifacts_dir: '/tmp/artifacts',
      cli_entry_path: '/tmp/index.js',
      version: '0.10.0',
      started_at: '2026-12-15T00:00:00.000Z',
    };
    await writeServerRuntime(minimal, runtimePath);
    expect(await readServerRuntime(runtimePath)).toEqual(minimal);

    expect(
      ServerRuntimeRecordSchema.safeParse({
        ...minimal,
        port: 70000,
      }).success,
    ).toBe(false);
  });

  it('returns null from readServerRuntime when file is missing, corrupt JSON, or fails schema', async () => {
    const dir = await makeTempDir();
    const missingPath = path.join(dir, 'missing.json');
    expect(await readServerRuntime(missingPath)).toBeNull();

    const corruptPath = path.join(dir, 'corrupt.json');
    await fs.writeFile(corruptPath, '{not valid json', 'utf8');
    expect(await readServerRuntime(corruptPath)).toBeNull();

    const invalidSchemaPath = path.join(dir, 'invalid-schema.json');
    await fs.writeFile(invalidSchemaPath, JSON.stringify({ pid: -5 }), 'utf8');
    expect(await readServerRuntime(invalidSchemaPath)).toBeNull();
  });

  it('removes runtime file only when owned by matching pid', async () => {
    const dir = await makeTempDir();
    const runtimePath = path.join(dir, 'server-runtime.json');
    await writeServerRuntime(sampleRecord({ pid: 12345 }), runtimePath);

    expect(await removeServerRuntimeIfOwned(99999, runtimePath)).toBe(false);
    expect(await readServerRuntime(runtimePath)).not.toBeNull();

    expect(await removeServerRuntimeIfOwned(-1, runtimePath)).toBe(false);
    expect(await readServerRuntime(runtimePath)).not.toBeNull();

    expect(await removeServerRuntimeIfOwned(12345, runtimePath)).toBe(true);
    expect(await readServerRuntime(runtimePath)).toBeNull();

    // Removing again returns false cleanly
    expect(await removeServerRuntimeIfOwned(12345, runtimePath)).toBe(false);
  });

  it('detects live vs dead/invalid pids in isProcessAlive', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-10)).toBe(false);
    expect(isProcessAlive(1.5)).toBe(false);
    // Very high PID unlikely to exist
    expect(isProcessAlive(99999999)).toBe(false);
  });
});
