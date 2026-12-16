import path from 'node:path';
import { readBatesEnv } from './env.js';

export interface PathMapping {
  hostPrefix: string;
  containerPrefix: string;
}

export interface TranslatedPathResult {
  translated: string;
  matched: PathMapping;
}

const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:(?:\/|$)/;
const WINDOWS_DRIVE_ROOT_PATTERN = /^[A-Za-z]:\/$/;

function collapseSlashes(input: string): string {
  return input.replace(/\/+/g, '/');
}

function stripTrailingSlashes(input: string): string {
  if (input === '/' || WINDOWS_DRIVE_ROOT_PATTERN.test(input)) {
    return input;
  }
  return input.replace(/\/+$/, '');
}

function normalizeHostPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const forward = collapseSlashes(trimmed.replace(/\\/g, '/'));
  if (/^[A-Za-z]:$/.test(forward)) {
    return `${forward}/`;
  }
  return stripTrailingSlashes(forward);
}

function normalizeHostPathForCompare(raw: string): string {
  const normalized = normalizeHostPath(raw);
  if (WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized)) {
    return `${normalized[0]!.toLowerCase()}${normalized.slice(1)}`;
  }
  return normalized;
}

function normalizeContainerPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const forward = collapseSlashes(trimmed.replace(/\\/g, '/'));
  return stripTrailingSlashes(forward);
}

/**
 * Parses `BATES_PATH_MAPPINGS` (`hostPrefix=containerPrefix` pairs separated
 * by commas or semicolons) into normalized `PathMapping` entries.
 */
export function parsePathMappings(raw?: string): PathMapping[] {
  if (typeof raw !== 'string') {
    return [];
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const mappings: PathMapping[] = [];
  for (const segment of trimmed.split(/[,;]/)) {
    const entry = segment.trim();
    if (entry.length === 0) {
      continue;
    }
    const eqIndex = entry.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const hostPrefix = normalizeHostPath(entry.slice(0, eqIndex));
    const containerPrefix = normalizeContainerPrefix(entry.slice(eqIndex + 1));
    if (hostPrefix.length === 0 || containerPrefix.length === 0) {
      continue;
    }
    mappings.push({ hostPrefix, containerPrefix });
  }

  return mappings;
}

/**
 * Loads path mappings from `env.BATES_PATH_MAPPINGS` (falling back to
 * `env.BUREAUHAUS_PATH_MAPPINGS` with a deprecation warning).
 */
export function loadPathMappingsFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): PathMapping[] {
  return parsePathMappings(
    readBatesEnv('BATES_PATH_MAPPINGS', 'BUREAUHAUS_PATH_MAPPINGS', { env }),
  );
}

/**
 * Translates a host filesystem path to a POSIX container path using the longest
 * path-boundary-safe prefix match from `mappings`. Returns `null` if no mapping matches.
 */
export function translateHostToContainerPath(
  inputPath: string,
  mappings: readonly PathMapping[],
): TranslatedPathResult | null {
  if (typeof inputPath !== 'string' || mappings.length === 0) {
    return null;
  }

  const normalizedInput = normalizeHostPath(inputPath);
  if (normalizedInput.length === 0) {
    return null;
  }
  const comparableInput = normalizeHostPathForCompare(normalizedInput);

  let bestMatch: {
    mapping: PathMapping;
    comparePrefixLen: number;
    remainder: string;
    containerPrefix: string;
  } | null = null;

  for (const mapping of mappings) {
    const normalizedPrefix = normalizeHostPath(mapping.hostPrefix);
    const normalizedContainer = normalizeContainerPrefix(mapping.containerPrefix);
    if (normalizedPrefix.length === 0 || normalizedContainer.length === 0) {
      continue;
    }

    const comparablePrefix = normalizeHostPathForCompare(normalizedPrefix);
    let remainder: string | null = null;

    if (comparableInput === comparablePrefix) {
      remainder = '';
    } else if (
      comparablePrefix === '/' ||
      WINDOWS_DRIVE_ROOT_PATTERN.test(comparablePrefix)
    ) {
      if (comparableInput.startsWith(comparablePrefix)) {
        remainder = normalizedInput.slice(comparablePrefix.length);
      }
    } else if (comparableInput.startsWith(`${comparablePrefix}/`)) {
      remainder = normalizedInput.slice(comparablePrefix.length + 1);
    }

    if (remainder === null) {
      continue;
    }

    if (
      bestMatch === null ||
      comparablePrefix.length > bestMatch.comparePrefixLen
    ) {
      bestMatch = {
        mapping,
        comparePrefixLen: comparablePrefix.length,
        remainder,
        containerPrefix: normalizedContainer,
      };
    }
  }

  if (bestMatch === null) {
    return null;
  }

  const translated =
    bestMatch.remainder.length > 0
      ? path.posix.join(bestMatch.containerPrefix, bestMatch.remainder)
      : bestMatch.containerPrefix;

  return {
    translated,
    matched: bestMatch.mapping,
  };
}
