import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readBatesEnv,
  resetLegacyWarningsForTests,
  resolveDefaultBatesStateDir,
  resolveLegacyBureauhausStateDir,
  resolveProjectLocalPaths,
  warnLegacyMigrationOnce,
} from './env.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'bates-env-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  resetLegacyWarningsForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/core env & legacy path helpers', () => {
  it('prefers BATES_* over legacy BUREAUHAUS_* without emitting warnings', () => {
    const warnings: string[] = [];
    const value = readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN', {
      env: {
        BATES_TOKEN: 'bates-secret',
        BUREAUHAUS_TOKEN: 'legacy-secret',
      },
      warn: (msg) => warnings.push(msg),
    });

    expect(value).toBe('bates-secret');
    expect(warnings).toEqual([]);
  });

  it('falls back to legacy BUREAUHAUS_* when BATES_* is unset or blank and warns once per var', () => {
    const warnings: string[] = [];
    const env = {
      BATES_TOKEN: '   ',
      BUREAUHAUS_TOKEN: 'legacy-secret',
      BUREAUHAUS_ALLOWED_HOSTS: 'lan',
    };

    expect(readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN', { env, warn: (m) => warnings.push(m) })).toBe(
      'legacy-secret',
    );
    expect(readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN', { env, warn: (m) => warnings.push(m) })).toBe(
      'legacy-secret',
    );
    expect(readBatesEnv('BATES_ALLOWED_HOSTS', undefined, { env, warn: (m) => warnings.push(m) })).toBe(
      'lan',
    );

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('BUREAUHAUS_TOKEN');
    expect(warnings[0]).toContain('BATES_TOKEN');
    expect(warnings[1]).toContain('BUREAUHAUS_ALLOWED_HOSTS');
    expect(warnings[1]).toContain('BATES_ALLOWED_HOSTS');
  });

  it('writes default stderr deprecation warning once when warn callback is omitted', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const env = { BUREAUHAUS_MIRRORS_DIR: '/data/mirrors' };
      expect(readBatesEnv('BATES_MIRRORS_DIR', 'BUREAUHAUS_MIRRORS_DIR', { env })).toBe(
        '/data/mirrors',
      );
      expect(readBatesEnv('BATES_MIRRORS_DIR', 'BUREAUHAUS_MIRRORS_DIR', { env })).toBe(
        '/data/mirrors',
      );
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      expect(String(stderrSpy.mock.calls[0]?.[0])).toContain('BUREAUHAUS_MIRRORS_DIR');
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('emits guided migration warnings once per key', () => {
    const warnings: string[] = [];
    warnLegacyMigrationOnce('auth-migration', 'migrate auth', { warn: (m) => warnings.push(m) });
    warnLegacyMigrationOnce('auth-migration', 'migrate auth', { warn: (m) => warnings.push(m) });
    expect(warnings).toEqual(['migrate auth']);
  });

  it('resolves default ~/.bates and legacy ~/.bureauhaus state directories', () => {
    expect(resolveDefaultBatesStateDir('/Users/alice')).toBe(path.resolve('/Users/alice/.bates'));
    expect(resolveLegacyBureauhausStateDir('/Users/alice')).toBe(
      path.resolve('/Users/alice/.bureauhaus'),
    );
  });

  it('resolves .bates/bates.db by default and recognizes legacy .bureauhaus/bureauhaus.db when present', async () => {
    const freshRepo = await makeTempDir();
    expect(resolveProjectLocalPaths(freshRepo)).toEqual({
      dbPath: path.join(freshRepo, '.bates', 'bates.db'),
      artifactsDir: path.join(freshRepo, '.bates', 'artifacts'),
      isLegacy: false,
    });

    const legacyRepo = await makeTempDir();
    await fs.mkdir(path.join(legacyRepo, '.bureauhaus'), { recursive: true });
    await fs.writeFile(path.join(legacyRepo, '.bureauhaus', 'bureauhaus.db'), '', 'utf8');
    expect(resolveProjectLocalPaths(legacyRepo)).toEqual({
      dbPath: path.join(legacyRepo, '.bureauhaus', 'bureauhaus.db'),
      artifactsDir: path.join(legacyRepo, '.bureauhaus', 'artifacts'),
      isLegacy: true,
    });

    // Once .bates/bates.db exists, it takes precedence over legacy .bureauhaus/bureauhaus.db
    await fs.mkdir(path.join(legacyRepo, '.bates'), { recursive: true });
    await fs.writeFile(path.join(legacyRepo, '.bates', 'bates.db'), '', 'utf8');
    expect(resolveProjectLocalPaths(legacyRepo)).toEqual({
      dbPath: path.join(legacyRepo, '.bates', 'bates.db'),
      artifactsDir: path.join(legacyRepo, '.bates', 'artifacts'),
      isLegacy: false,
    });
  });
});
