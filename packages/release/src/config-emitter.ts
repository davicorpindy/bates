import {
  errors,
  type Card,
  type Receipt,
  type Release,
  type ReleaseStatus,
} from '@bureauhaus/core';
import {
  compareAscii,
  formatReceiptBadge,
  formatShortShas,
  normalizeSingleLine,
} from './changelog.js';
import { compareSemver, formatSemver, parseSemver } from './release-engine.js';

const RELEASE_PLEASE_SCHEMA_URL =
  'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json';

export interface ReleasePackageSpec {
  path: string;
  packageName: string;
  releaseType?: string | undefined;
  version?: string | undefined;
  includeComponentInTag?: boolean | undefined;
}

export type ReleasePackagesInput =
  | ReadonlyArray<ReleasePackageSpec>
  | Readonly<
      Record<
        string,
        string | Omit<ReleasePackageSpec, 'path'>
      >
    >;

export interface ReleasePleasePackageEntry {
  'release-type': string;
  'package-name': string;
  'include-component-in-tag': boolean;
}

export interface ReleasePleaseConfig {
  $schema: string;
  'separate-pull-requests': boolean;
  packages: Record<string, ReleasePleasePackageEntry>;
}

export interface ReleasePleaseConfigOutput {
  configJson: string;
  manifestJson: string;
  config: ReleasePleaseConfig;
  manifest: Record<string, string>;
}

function normalizeManifestVersion(rawVersion: string): string {
  const parsed = parseSemver(rawVersion);
  const prerelease =
    parsed.prerelease !== null && parsed.prerelease !== 'dev'
      ? parsed.prerelease
      : null;
  return formatSemver({
    major: parsed.major,
    minor: parsed.minor,
    patch: parsed.patch,
    prerelease,
  });
}

function resolveBaselineVersion(releases: ReadonlyArray<Release>): string {
  const statusPriority: ReadonlyArray<ReleaseStatus> = [
    'shipped',
    'proposed',
    'planned',
  ];

  for (const status of statusPriority) {
    const matching = releases.filter((release) => release.status === status);
    if (matching.length === 0) {
      continue;
    }
    const sorted = [...matching].sort((a, b) =>
      compareSemver(b.version, a.version),
    );
    const highest = sorted[0];
    if (highest) {
      return normalizeManifestVersion(highest.version);
    }
  }

  return '0.0.0';
}

function normalizePackagesInput(
  packages: ReleasePackagesInput,
): ReleasePackageSpec[] {
  const specs: ReleasePackageSpec[] = [];

  if (Array.isArray(packages)) {
    for (const entry of packages) {
      specs.push(entry);
    }
  } else {
    const record = packages as Readonly<
      Record<string, string | Omit<ReleasePackageSpec, 'path'>>
    >;
    for (const pkgPath of Object.keys(record).sort(compareAscii)) {
      const value = record[pkgPath];
      if (typeof value === 'string') {
        specs.push({ path: pkgPath, packageName: value });
      } else if (value) {
        specs.push({ path: pkgPath, ...value });
      }
    }
  }

  if (specs.length === 0) {
    throw errors.validation('At least one package is required to emit release-please config');
  }

  const seenPaths = new Set<string>();
  const normalized: ReleasePackageSpec[] = [];

  for (const spec of specs) {
    const pkgPath = spec.path.trim();
    const packageName = spec.packageName.trim();
    if (pkgPath.length === 0) {
      throw errors.validation('Package path must be a non-empty string', { spec });
    }
    if (packageName.length === 0) {
      throw errors.validation('Package name must be a non-empty string', {
        path: pkgPath,
      });
    }
    if (seenPaths.has(pkgPath)) {
      throw errors.validation(`Duplicate package path in release-please config: '${pkgPath}'`, {
        path: pkgPath,
      });
    }
    seenPaths.add(pkgPath);
    normalized.push({
      path: pkgPath,
      packageName,
      releaseType: spec.releaseType?.trim() || 'node',
      version: spec.version !== undefined ? normalizeManifestVersion(spec.version) : undefined,
      includeComponentInTag: spec.includeComponentInTag ?? true,
    });
  }

  normalized.sort((a, b) => compareAscii(a.path, b.path));
  return normalized;
}

/**
 * Emit deterministic JSON strings for `release-please-config.json` and
 * `.release-please-manifest.json`, delegating npm publishing to release-please.
 */
export function emitReleasePleaseConfig(
  releases: ReadonlyArray<Release>,
  packages: ReleasePackagesInput,
): ReleasePleaseConfigOutput {
  const normalizedPackages = normalizePackagesInput(packages);
  const baselineVersion = resolveBaselineVersion(releases);

  const packageEntries: Record<string, ReleasePleasePackageEntry> = {};
  const manifest: Record<string, string> = {};

  for (const pkg of normalizedPackages) {
    packageEntries[pkg.path] = {
      'release-type': pkg.releaseType ?? 'node',
      'package-name': pkg.packageName,
      'include-component-in-tag': pkg.includeComponentInTag ?? true,
    };
    manifest[pkg.path] = pkg.version ?? baselineVersion;
  }

  const config: ReleasePleaseConfig = {
    $schema: RELEASE_PLEASE_SCHEMA_URL,
    'separate-pull-requests': true,
    packages: packageEntries,
  };

  return {
    configJson: `${JSON.stringify(config, null, 2)}\n`,
    manifestJson: `${JSON.stringify(manifest, null, 2)}\n`,
    config,
    manifest,
  };
}

/**
 * Compute the canonical `.changeset/<card.id>.md` relative path for a card.
 */
export function getChangesetFilename(cardId: string): string {
  const trimmed = cardId.trim();
  if (trimmed.length === 0 || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw errors.validation(`Invalid card ID for changeset filename: '${cardId}'`, {
      cardId,
    });
  }
  return `.changeset/${trimmed}.md`;
}

/**
 * Generate deterministic `.changeset/<card.id>.md` frontmatter and receipt-grounded summary.
 * Delegates package versioning and npm publishing to Changesets.
 */
export function emitChangesetMarkdown(
  card: Card,
  receipt: Receipt | null | undefined,
  packageName: string,
): string {
  const trimmedCardId = card.id.trim();
  if (trimmedCardId.length === 0) {
    throw errors.validation('Card ID must be a non-empty string', { cardId: card.id });
  }
  const trimmedPackage = packageName.trim();
  if (trimmedPackage.length === 0) {
    throw errors.validation('packageName must be a non-empty string', {
      packageName,
    });
  }

  const frontmatterLines =
    card.semver_bump === 'none'
      ? ['---', '---']
      : ['---', `${JSON.stringify(trimmedPackage)}: ${card.semver_bump}`, '---'];

  const title = normalizeSingleLine(card.title);
  const bodyLines: string[] = [`${trimmedCardId}: ${title}`, ''];

  if (receipt) {
    const badge = formatReceiptBadge(receipt.verification_mode);
    const shortShas = formatShortShas(receipt.commit_shas);
    const diffstat = normalizeSingleLine(receipt.diffstat) || 'none';
    const branch = normalizeSingleLine(receipt.branch);
    const testCommand = normalizeSingleLine(receipt.test_command);

    bodyLines.push(`- Verification: ${badge}`);
    bodyLines.push(`- Branch: \`${branch}\``);
    bodyLines.push(`- Commits: ${shortShas}`);
    bodyLines.push(`- Diffstat: ${diffstat}`);
    bodyLines.push(`- Test: \`${testCommand}\` (exit ${receipt.test_exit_code})`);
  } else {
    bodyLines.push('- Verification: [UNVERIFIED — no receipt recorded]');
  }

  return `${frontmatterLines.join('\n')}\n\n${bodyLines.join('\n')}\n`;
}
