import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const warnedLegacyKeys = new Set<string>();

export interface ReadBatesEnvOptions {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined;
  warn?: ((message: string) => void) | undefined;
  warnedSet?: Set<string> | undefined;
}

function emitOneTimeWarning(
  warningKey: string,
  message: string,
  warn?: (message: string) => void,
  warnedSet?: Set<string>,
): void {
  const seen = warnedSet ?? warnedLegacyKeys;
  if (seen.has(warningKey)) {
    return;
  }
  seen.add(warningKey);
  if (warn) {
    warn(message);
  } else {
    process.stderr.write(`${message}\n`);
  }
}

/**
 * Reads `batesKey` from `env` first; if unset or blank, falls back to `legacyKey`
 * (defaulting `BATES_<X>` -> `BUREAUHAUS_<X>`) and emits a one-time deprecation
 * warning to stderr keyed by the legacy variable name.
 */
export function readBatesEnv(
  batesKey: string,
  legacyKey?: string,
  options?: ReadBatesEnvOptions,
): string | undefined {
  const env = options?.env ?? process.env;
  const primary = env[batesKey];
  if (primary !== undefined && primary.trim().length > 0) {
    return primary;
  }

  const resolvedLegacyKey =
    legacyKey ??
    (batesKey.startsWith('BATES_')
      ? `BUREAUHAUS_${batesKey.slice('BATES_'.length)}`
      : undefined);
  if (resolvedLegacyKey === undefined) {
    return undefined;
  }

  const legacy = env[resolvedLegacyKey];
  if (legacy !== undefined && legacy.trim().length > 0) {
    emitOneTimeWarning(
      `env:${resolvedLegacyKey}`,
      `[bates] Environment variable ${resolvedLegacyKey} is deprecated; use ${batesKey} instead. Legacy fallback will be removed in the next major release.`,
      options?.warn,
      options?.warnedSet,
    );
    return legacy;
  }

  return undefined;
}

/**
 * Emits a one-time guided migration warning to stderr keyed by `warningKey`.
 */
export function warnLegacyMigrationOnce(
  warningKey: string,
  message: string,
  options?: Pick<ReadBatesEnvOptions, 'warn' | 'warnedSet'>,
): void {
  emitOneTimeWarning(warningKey, message, options?.warn, options?.warnedSet);
}

/**
 * Resolves the default user-level Bates state directory (`~/.bates`).
 */
export function resolveDefaultBatesStateDir(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), '.bates');
}

/**
 * Resolves the legacy user-level Bureauhaus state directory (`~/.bureauhaus`).
 */
export function resolveLegacyBureauhausStateDir(homeDir = os.homedir()): string {
  return path.join(path.resolve(homeDir), '.bureauhaus');
}

/**
 * Resolves the default project-local DB and artifacts paths inside `repoPath`,
 * defaulting to `.bates/bates.db` while recognizing an existing `.bureauhaus/bureauhaus.db`
 * when `.bates/bates.db` does not exist yet.
 */
export function resolveProjectLocalPaths(repoPath: string): {
  dbPath: string;
  artifactsDir: string;
  isLegacy: boolean;
} {
  const resolvedRepo = path.resolve(repoPath);
  const batesDb = path.join(resolvedRepo, '.bates', 'bates.db');
  const batesArtifacts = path.join(resolvedRepo, '.bates', 'artifacts');
  if (fsSync.existsSync(batesDb)) {
    return { dbPath: batesDb, artifactsDir: batesArtifacts, isLegacy: false };
  }

  const legacyDb = path.join(resolvedRepo, '.bureauhaus', 'bureauhaus.db');
  if (fsSync.existsSync(legacyDb)) {
    return {
      dbPath: legacyDb,
      artifactsDir: path.join(resolvedRepo, '.bureauhaus', 'artifacts'),
      isLegacy: true,
    };
  }

  return { dbPath: batesDb, artifactsDir: batesArtifacts, isLegacy: false };
}

/**
 * Clears recorded one-time deprecation warnings (for deterministic unit tests).
 */
export function resetLegacyWarningsForTests(): void {
  warnedLegacyKeys.clear();
}
