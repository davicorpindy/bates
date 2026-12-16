import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActorContext,
  Card,
  CardColumn,
  Receipt,
  Release,
  ReleaseBump,
  SemverBump,
} from '@bates/core';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Eye,
  FileCode2,
  GitCommit,
  GitPullRequestArrow,
  KeyRound,
  Lock,
  PackageCheck,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Tag,
} from 'lucide-react';
import { DitherTransition, useCelebrationKeys } from './DitherTransition.js';
import type { CelebrationTarget } from './dither-engine.js';
import { MarkdownView } from './MarkdownView.js';
import {
  type AggregateWorkMetrics,
  WorkMetricsBadge,
  computeAggregateWorkMetrics,
  formatDurationCompact,
} from './WorkMetricsBadge.js';

export interface ReleaseExecutionActions {
  write_changelog: boolean;
  bump_package_version: boolean;
  create_git_tag: boolean;
  publish_github_release: boolean;
}

export interface ReleaseExecutionPlanStep {
  id: string;
  label: string;
  enabled: boolean;
  status: 'pending' | 'ready' | 'blocked';
  detail: string;
}

export interface ReleaseExecutionPlan {
  release_id: string;
  version: string;
  tag_name: string;
  repo_path: string;
  changelog_path: string;
  changelog_entry: string;
  changelog_already_present: boolean;
  package_json_path: string;
  current_package_version: string | null;
  next_package_version: string;
  git_clean: boolean;
  git_head: string | null;
  tag_exists: boolean;
  steps: ReleaseExecutionPlanStep[];
}

export interface ExecutionStepResult {
  step: string;
  status: 'ok' | 'skipped' | 'failed';
  detail: string;
}

export interface ReleaseTrainProps {
  apiBaseUrl?: string | undefined;
  bearerToken?: string | undefined;
  projectId?: string | null | undefined;
  rgbFringe?: boolean | undefined;
  initialReleases?: ReadonlyArray<Release> | undefined;
  cards?: ReadonlyArray<Card> | undefined;
  receiptsByCardId?: ReadonlyMap<string, ReadonlyArray<Receipt>> | undefined;
  onReleaseShipped?: ((release: Release) => void) | undefined;
  refreshTrigger?: number | undefined;
}

export interface MilestoneProgress {
  total: number;
  done: number;
  review: number;
  inProgress: number;
  ready: number;
  blocked: number;
  backlog: number;
  percent: number;
  isComplete: boolean;
}

export interface ReleaseCardPartition {
  orderedReleases: Release[];
  byReleaseId: Record<string, Card[]>;
  unassigned: Card[];
}

export interface BumpBadgeMeta {
  bump: SemverBump;
  label: string;
  accent: string;
  bg: string;
  border: string;
}

interface ParsedSemverTuple {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

type SnippetTab = 'release-please' | 'changeset';

const DEFAULT_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

const SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const BUMP_RANK: Readonly<Record<SemverBump, number>> = {
  major: 0,
  minor: 1,
  patch: 2,
  none: 3,
};

const CHANGELOG_GROUP_ORDER: ReadonlyArray<{
  readonly bump: SemverBump;
  readonly heading: string;
}> = [
  { bump: 'major', heading: 'Breaking' },
  { bump: 'minor', heading: 'Features' },
  { bump: 'patch', heading: 'Fixes' },
  { bump: 'none', heading: 'Other' },
] as const;

const COLUMN_LABELS: Readonly<Record<CardColumn, string>> = {
  backlog: 'backlog',
  ready: 'ready',
  in_progress: 'in_progress',
  review: 'review',
  blocked: 'blocked',
  done: 'done',
  archived: 'archived',
};

const RELEASE_PLEASE_SCHEMA_URL =
  'https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json';

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function parseSemverTuple(version: string): ParsedSemverTuple | null {
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function compareReleaseVersions(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (pa === null || pb === null) {
    return compareAscii(a, b);
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return compareAscii(pa.prerelease, pb.prerelease);
}

/**
 * Sort releases in deterministic ascending SemVer order (`0.1.0-dev`..`0.5.0-dev`).
 */
export function sortReleasesBySemver(
  releases: ReadonlyArray<Release>,
): Release[] {
  return [...releases].sort((a, b) => {
    const versionCmp = compareReleaseVersions(a.version, b.version);
    return versionCmp !== 0 ? versionCmp : compareAscii(a.id, b.id);
  });
}

function normalizeReleaseKey(version: string): string {
  return version.trim().replace(/^v/, '').replace(/-dev$/, '');
}

/**
 * Compute completion progress (`done` cards / total tagged cards) for a release milestone.
 * When `targetRelease` is provided, filters `cards` to that release first.
 */
export function computeMilestoneProgress(
  cards: ReadonlyArray<Card>,
  targetRelease?: string,
): MilestoneProgress {
  const scoped =
    targetRelease !== undefined
      ? cards.filter((card) => {
          if (!card.target_release) return false;
          if (card.target_release.trim() === targetRelease.trim()) return true;
          return (
            normalizeReleaseKey(card.target_release) ===
            normalizeReleaseKey(targetRelease)
          );
        })
      : cards;

  let done = 0;
  let review = 0;
  let inProgress = 0;
  let ready = 0;
  let blocked = 0;
  let backlog = 0;

  for (const card of scoped) {
    switch (card.column) {
      case 'done':
        done += 1;
        break;
      case 'review':
        review += 1;
        break;
      case 'in_progress':
        inProgress += 1;
        break;
      case 'ready':
        ready += 1;
        break;
      case 'blocked':
        blocked += 1;
        break;
      case 'backlog':
      case 'archived':
        backlog += 1;
        break;
    }
  }

  const total = scoped.length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);

  return {
    total,
    done,
    review,
    inProgress,
    ready,
    blocked,
    backlog,
    percent,
    isComplete: total > 0 && done === total,
  };
}

/**
 * Partition cards into ordered release milestones by `target_release`,
 * matching exact versions first and falling back to `-dev`-stripped versions.
 */
export function partitionReleaseCards(
  releases: ReadonlyArray<Release>,
  cards: ReadonlyArray<Card>,
): ReleaseCardPartition {
  const orderedReleases = sortReleasesBySemver(releases);
  const byReleaseId: Record<string, Card[]> = {};
  const exactVersionToReleaseId = new Map<string, string>();
  const normalizedVersionToReleaseId = new Map<string, string>();

  for (const release of orderedReleases) {
    byReleaseId[release.id] = [];
    const exactKey = release.version.trim().replace(/^v/, '');
    if (!exactVersionToReleaseId.has(exactKey)) {
      exactVersionToReleaseId.set(exactKey, release.id);
    }
    const normKey = normalizeReleaseKey(release.version);
    if (!normalizedVersionToReleaseId.has(normKey)) {
      normalizedVersionToReleaseId.set(normKey, release.id);
    }
  }

  const unassigned: Card[] = [];

  for (const card of cards) {
    const rawTarget = card.target_release?.trim() ?? '';
    if (rawTarget.length === 0) {
      unassigned.push(card);
      continue;
    }

    const stripped = rawTarget.replace(/^v/, '');
    const matchedReleaseId =
      exactVersionToReleaseId.get(stripped) ??
      normalizedVersionToReleaseId.get(normalizeReleaseKey(stripped));

    if (matchedReleaseId !== undefined) {
      const bucket = byReleaseId[matchedReleaseId];
      if (bucket) {
        bucket.push(card);
        continue;
      }
    }

    unassigned.push(card);
  }

  for (const release of orderedReleases) {
    const bucket = byReleaseId[release.id];
    if (!bucket) continue;
    bucket.sort((a, b) => {
      const bumpDiff = BUMP_RANK[a.semver_bump] - BUMP_RANK[b.semver_bump];
      if (bumpDiff !== 0) return bumpDiff;
      return compareAscii(a.id, b.id);
    });
  }

  unassigned.sort((a, b) => compareAscii(a.id, b.id));

  return {
    orderedReleases,
    byReleaseId,
    unassigned,
  };
}

/**
 * Format a `SemverBump` or `ReleaseBump` into display label and semantic theme pill colors.
 */
export function formatBumpBadge(bump: SemverBump | ReleaseBump): BumpBadgeMeta {
  switch (bump) {
    case 'major':
      return {
        bump: 'major',
        label: 'major',
        accent: 'var(--bh-state-blocked)',
        bg: 'color-mix(in srgb, var(--bh-state-blocked) 14%, var(--bh-bg-surface))',
        border: 'color-mix(in srgb, var(--bh-state-blocked) 45%, var(--bh-border-hairline))',
      };
    case 'minor':
      return {
        bump: 'minor',
        label: 'minor',
        accent: 'var(--bh-state-todo)',
        bg: 'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))',
        border: 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))',
      };
    case 'patch':
      return {
        bump: 'patch',
        label: 'patch',
        accent: 'var(--bh-state-review)',
        bg: 'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-surface))',
        border: 'color-mix(in srgb, var(--bh-state-review) 45%, var(--bh-border-hairline))',
      };
    case 'none':
      return {
        bump: 'none',
        label: 'none',
        accent: 'var(--bh-text-muted)',
        bg: 'var(--bh-bg-elevated)',
        border: 'var(--bh-border-hairline)',
      };
  }
}

/**
 * Select the authoritative receipt deterministically:
 * prefers the latest `'verified'` receipt, falling back to the latest receipt overall.
 */
export const VERIFICATION_TRUST_RANK: Readonly<Record<Receipt['verification_mode'], number>> = {
  verified: 4,
  verified_remote: 3,
  client_attested: 2,
  agent_asserted: 1,
};

export function selectAuthoritativeReceipt(
  receipts: ReadonlyArray<Receipt> | undefined,
): Receipt | null {
  if (!receipts || receipts.length === 0) {
    return null;
  }

  const sorted = [...receipts].sort((a, b) => {
    const rankCmp =
      VERIFICATION_TRUST_RANK[a.verification_mode] -
      VERIFICATION_TRUST_RANK[b.verification_mode];
    if (rankCmp !== 0) {
      return rankCmp;
    }
    const createdCmp = compareAscii(a.created_at, b.created_at);
    return createdCmp !== 0 ? createdCmp : compareAscii(a.id, b.id);
  });

  return sorted[sorted.length - 1] ?? null;
}

function normalizeSingleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function formatShortShas(commitShas: ReadonlyArray<string>): string {
  if (commitShas.length === 0) {
    return 'none';
  }
  return commitShas.map((sha) => sha.trim().slice(0, 7)).join(', ');
}

function formatReceiptVerificationBadge(
  mode: Receipt['verification_mode'],
): '[VERIFIED]' | '[VERIFIED_REMOTE]' | '[CLIENT_ATTESTED]' | '[AGENT_ASSERTED]' {
  switch (mode) {
    case 'verified':
      return '[VERIFIED]';
    case 'verified_remote':
      return '[VERIFIED_REMOTE]';
    case 'client_attested':
      return '[CLIENT_ATTESTED]';
    case 'agent_asserted':
      return '[AGENT_ASSERTED]';
  }
}

/**
 * Generate a deterministic receipt-grounded Markdown changelog preview for a milestone.
 */
export function generateReceiptChangelogPreview(
  version: string,
  cards: ReadonlyArray<Card>,
  receiptsByCardId?: ReadonlyMap<string, ReadonlyArray<Receipt>>,
): string {
  const trimmedVersion = version.trim() || '0.0.0-dev';
  const lines: string[] = [`## ${trimmedVersion}`];

  if (cards.length === 0) {
    lines.push('', '_No cards tagged for this milestone._');
    return `${lines.join('\n')}\n`;
  }

  const grouped = new Map<SemverBump, Card[]>();
  for (const spec of CHANGELOG_GROUP_ORDER) {
    grouped.set(spec.bump, []);
  }
  for (const card of cards) {
    const bucket = grouped.get(card.semver_bump);
    if (bucket) {
      bucket.push(card);
    }
  }

  for (const spec of CHANGELOG_GROUP_ORDER) {
    const groupCards = grouped.get(spec.bump);
    if (!groupCards || groupCards.length === 0) {
      continue;
    }
    const sortedCards = [...groupCards].sort((a, b) => compareAscii(a.id, b.id));
    lines.push('', `### ${spec.heading}`);
    for (const card of sortedCards) {
      const title = normalizeSingleLine(card.title);
      const receipt = selectAuthoritativeReceipt(receiptsByCardId?.get(card.id));
      if (!receipt) {
        lines.push(`- **${card.id}** ${title} [UNVERIFIED — no receipt recorded]`);
        continue;
      }
      const badge = formatReceiptVerificationBadge(receipt.verification_mode);
      const shortShas = formatShortShas(receipt.commit_shas);
      const diffstat = normalizeSingleLine(receipt.diffstat) || 'none';
      const testCommand = normalizeSingleLine(receipt.test_command);
      lines.push(
        `- **${card.id}** ${title} ${badge} — commits: ${shortShas}; diffstat: ${diffstat}; test: \`${testCommand}\` (exit ${String(receipt.test_exit_code)})`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function inferPackageNameForCard(card: Card): string {
  if (card.repo && card.repo.trim().length > 0 && card.repo.startsWith('@')) {
    return card.repo.trim();
  }
  switch (card.department) {
    case 'art':
    case 'sound':
      return '@bates/web';
    case 'qa':
      return '@bates/release';
    case 'release':
      return '@bates/cli';
    case 'core':
    default:
      return '@bates/core';
  }
}

/**
 * Build deterministic `release-please-config.json` preview content for a milestone.
 */
export function buildReleasePleaseConfigPreview(
  release: Release,
  cards: ReadonlyArray<Card>,
): string {
  const packageNames = new Set<string>(['@bates/core', '@bates/web']);
  for (const card of cards) {
    packageNames.add(inferPackageNameForCard(card));
  }

  const packages: Record<
    string,
    {
      'release-type': string;
      'package-name': string;
      'include-component-in-tag': boolean;
      'extra-label': string;
    }
  > = {};

  for (const pkgName of [...packageNames].sort(compareAscii)) {
    const shortName = pkgName.replace(/^@bates\//, '');
    packages[`packages/${shortName}`] = {
      'release-type': 'node',
      'package-name': pkgName,
      'include-component-in-tag': true,
      'extra-label': release.version,
    };
  }

  return `${JSON.stringify(
    {
      $schema: RELEASE_PLEASE_SCHEMA_URL,
      'separate-pull-requests': true,
      packages,
    },
    null,
    2,
  )}\n`;
}

/**
 * Build deterministic `.changeset/<card.id>.md` preview snippet for a milestone card.
 */
export function buildChangesetSnippetPreview(
  card: Card,
  receipt: Receipt | null,
): { filename: string; content: string } {
  const pkgName = inferPackageNameForCard(card);
  const frontmatter =
    card.semver_bump === 'none'
      ? ['---', '---']
      : ['---', `${JSON.stringify(pkgName)}: ${card.semver_bump}`, '---'];

  const lines = [
    ...frontmatter,
    '',
    `${card.id}: ${normalizeSingleLine(card.title)}`,
    '',
  ];

  if (receipt) {
    lines.push(
      `- Verification: ${formatReceiptVerificationBadge(receipt.verification_mode)}`,
    );
    lines.push(`- Branch: \`${normalizeSingleLine(receipt.branch)}\``);
    lines.push(`- Commits: ${formatShortShas(receipt.commit_shas)}`);
    lines.push(`- Diffstat: ${normalizeSingleLine(receipt.diffstat) || 'none'}`);
    lines.push(
      `- Test: \`${normalizeSingleLine(receipt.test_command)}\` (exit ${String(receipt.test_exit_code)})`,
    );
  } else {
    lines.push('- Verification: [UNVERIFIED — no receipt recorded]');
  }

  return {
    filename: `.changeset/${card.id}.md`,
    content: `${lines.join('\n')}\n`,
  };
}

function proposeNextReleaseBump(cards: ReadonlyArray<Card>): ReleaseBump {
  let hasMajor = false;
  let hasMinor = false;
  for (const card of cards) {
    if (card.semver_bump === 'major') {
      hasMajor = true;
    } else if (card.semver_bump === 'minor') {
      hasMinor = true;
    }
  }
  if (hasMajor) return 'major';
  if (hasMinor) return 'minor';
  return 'patch';
}

function normalizeBaseUrl(baseUrl: string | undefined): string {
  const trimmed = (baseUrl ?? '').trim();
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

function buildApiUrl(baseUrl: string | undefined, path: string): string {
  return `${normalizeBaseUrl(baseUrl)}${path}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReleaseRecord(value: unknown): value is Release {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.version === 'string' &&
    typeof value.bump === 'string' &&
    typeof value.theme === 'string' &&
    typeof value.status === 'string' &&
    typeof value.changelog_md === 'string'
  );
}

function isCardRecord(value: unknown): value is Card {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.column === 'string' &&
    typeof value.semver_bump === 'string' &&
    typeof value.version === 'number'
  );
}

function isReceiptRecord(value: unknown): value is Receipt {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.card_id === 'string' &&
    typeof value.verification_mode === 'string' &&
    typeof value.test_command === 'string' &&
    typeof value.test_exit_code === 'number' &&
    Array.isArray(value.commit_shas)
  );
}

function parseReleasesListResponse(raw: unknown): Release[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.releases)) {
    return null;
  }
  return raw.releases.filter(isReleaseRecord);
}

const DEFAULT_EXECUTION_ACTIONS: ReleaseExecutionActions = {
  write_changelog: false,
  bump_package_version: false,
  create_git_tag: false,
  publish_github_release: false,
};

function applyProjectHeader(
  headers: Headers,
  projectId: string | null | undefined,
): void {
  const trimmed = projectId?.trim();
  if (trimmed && trimmed.length > 0) {
    headers.set('X-Bates-Project', trimmed);
  }
}

function parseReleaseMutationResponse(raw: unknown): Release | null {
  if (!isRecord(raw) || !isReleaseRecord(raw.release)) {
    return null;
  }
  return raw.release;
}

function parseDryRunPlanResponse(raw: unknown): ReleaseExecutionPlan | null {
  if (!isRecord(raw) || !isRecord(raw.plan)) {
    return null;
  }
  const p = raw.plan;
  if (
    typeof p.release_id !== 'string' ||
    typeof p.version !== 'string' ||
    typeof p.tag_name !== 'string' ||
    typeof p.changelog_entry !== 'string' ||
    typeof p.next_package_version !== 'string' ||
    typeof p.git_clean !== 'boolean' ||
    !Array.isArray(p.steps)
  ) {
    return null;
  }
  const steps: ReleaseExecutionPlanStep[] = [];
  for (const item of p.steps) {
    if (
      isRecord(item) &&
      typeof item.id === 'string' &&
      typeof item.label === 'string' &&
      typeof item.enabled === 'boolean' &&
      (item.status === 'pending' ||
        item.status === 'ready' ||
        item.status === 'blocked') &&
      typeof item.detail === 'string'
    ) {
      steps.push({
        id: item.id,
        label: item.label,
        enabled: item.enabled,
        status: item.status,
        detail: item.detail,
      });
    }
  }
  return {
    release_id: p.release_id,
    version: p.version,
    tag_name: p.tag_name,
    repo_path: typeof p.repo_path === 'string' ? p.repo_path : '',
    changelog_path:
      typeof p.changelog_path === 'string' ? p.changelog_path : 'CHANGELOG.md',
    changelog_entry: p.changelog_entry,
    changelog_already_present: Boolean(p.changelog_already_present),
    package_json_path:
      typeof p.package_json_path === 'string'
        ? p.package_json_path
        : 'package.json',
    current_package_version:
      typeof p.current_package_version === 'string'
        ? p.current_package_version
        : null,
    next_package_version: p.next_package_version,
    git_clean: p.git_clean,
    git_head: typeof p.git_head === 'string' ? p.git_head : null,
    tag_exists: Boolean(p.tag_exists),
    steps,
  };
}

function parseExecutionResultsFromShip(raw: unknown): ExecutionStepResult[] {
  if (!isRecord(raw) || !Array.isArray(raw.execution_results)) {
    return [];
  }
  const results: ExecutionStepResult[] = [];
  for (const item of raw.execution_results) {
    if (
      isRecord(item) &&
      typeof item.step === 'string' &&
      (item.status === 'ok' ||
        item.status === 'skipped' ||
        item.status === 'failed') &&
      typeof item.detail === 'string'
    ) {
      results.push({
        step: item.step,
        status: item.status,
        detail: item.detail,
      });
    }
  }
  return results;
}

function parseApiErrorMessage(raw: unknown): string | null {
  if (!isRecord(raw) || !isRecord(raw.error)) {
    return null;
  }
  return typeof raw.error.message === 'string' ? raw.error.message : null;
}

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return 'pending';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

function WorkHoursSummaryStrip({
  metrics,
  testId,
  compact = false,
}: {
  metrics: AggregateWorkMetrics;
  testId: string;
  compact?: boolean | undefined;
}) {
  const hasTimed = metrics.timed_card_count > 0;
  const activeText = hasTimed
    ? formatDurationCompact(metrics.total_active_work_ms)
    : '—';
  const elapsedText = hasTimed
    ? formatDurationCompact(metrics.total_elapsed_ms)
    : '—';
  const waitingText = hasTimed
    ? formatDurationCompact(metrics.total_waiting_ms)
    : '—';

  return (
    <div
      data-testid={testId}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 ${
        compact ? 'py-1 text-[10px]' : 'py-1.5 text-[11px]'
      } tabular-nums`}
      style={{ fontFamily: 'var(--bh-font-mono)' }}
    >
      <span className="inline-flex items-center gap-1 text-[var(--bh-text-muted)]">
        <span>Active Agent Hours:</span>
        <strong className="font-medium text-[var(--bh-state-todo)]">{activeText}</strong>
      </span>
      <span className="inline-flex items-center gap-1 text-[var(--bh-text-muted)]">
        <span>Wall-Clock Elapsed:</span>
        <strong className="font-medium text-[var(--bh-text-primary)]">
          {elapsedText}
        </strong>
      </span>
      <span className="inline-flex items-center gap-1 text-[var(--bh-text-muted)]">
        <span>Waiting/Paused:</span>
        <strong className="font-medium text-[var(--bh-state-review)]">{waitingText}</strong>
      </span>
      <span className="text-[var(--bh-text-muted)]">
        ({String(metrics.timed_card_count)}/{String(metrics.card_count)} timed)
      </span>
    </div>
  );
}

function makeDemoCard(
  id: string,
  title: string,
  column: CardColumn,
  department: string,
  targetRelease: string,
  semverBump: SemverBump,
  nowIso: string,
  timing?: {
    active_work_ms?: number;
    elapsed_ms?: number;
    waiting_ms?: number;
    started_at?: string;
    completed_at?: string;
  },
): Card {
  return {
    id,
    title,
    description: `${title} (${targetRelease})`,
    column,
    priority: 'P1',
    rank: id,
    department,
    repo: `@bates/${department === 'art' || department === 'sound' ? 'web' : 'core'}`,
    branch: `feat/${id}`,
    worktree_path: `.worktrees/${id}`,
    pr_url: null,
    target_release: targetRelease,
    semver_bump: semverBump,
    version: 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [targetRelease],
    metadata_json: '{}',
    ...(timing ?? {}),
    created_at: nowIso,
    updated_at: nowIso,
  };
}

function makeDemoReceipt(
  id: string,
  cardId: string,
  branch: string,
  commitSha: string,
  diffstat: string,
  testCommand: string,
  verificationMode: Receipt['verification_mode'],
  nowIso: string,
): Receipt {
  return {
    id,
    card_id: cardId,
    agent_id: 'claude-sonnet-4',
    lease_token: 1,
    branch,
    commit_shas: [commitSha],
    diffstat,
    test_command: testCommand,
    test_exit_code: 0,
    test_output_tail: 'All tests passed',
    artifact_ids: [],
    verification_mode: verificationMode,
    verification_details: null,
    verified_at: verificationMode === 'verified' ? nowIso : null,
    created_at: nowIso,
  };
}

export function createDemoReleaseCards(nowMs: number = Date.now()): Card[] {
  const nowIso = new Date(nowMs).toISOString();
  const min = 60_000;
  return [
    makeDemoCard(
      't_001',
      'SQLite STRICT schema, event log & OCC store',
      'done',
      'core',
      '0.1.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 4 * 3_600_000).toISOString(),
        completed_at: new Date(nowMs - 3 * 3_600_000).toISOString(),
        active_work_ms: 48 * min,
        waiting_ms: 12 * min,
        elapsed_ms: 60 * min,
      },
    ),
    makeDemoCard(
      't_002',
      'Frozen @bates/core contracts & error taxonomy',
      'done',
      'core',
      '0.1.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 3 * 3_600_000).toISOString(),
        completed_at: new Date(nowMs - 2 * 3_600_000).toISOString(),
        active_work_ms: 42 * min,
        waiting_ms: 18 * min,
        elapsed_ms: 60 * min,
      },
    ),
    makeDemoCard(
      't_003',
      'Content-addressed artifact store & SHA-256 verification',
      'done',
      'qa',
      '0.1.0-dev',
      'patch',
      nowIso,
      {
        started_at: new Date(nowMs - 2 * 3_600_000).toISOString(),
        completed_at: new Date(nowMs - 90 * min).toISOString(),
        active_work_ms: 25 * min,
        waiting_ms: 5 * min,
        elapsed_ms: 30 * min,
      },
    ),
    makeDemoCard(
      't_004',
      'Policy compiler & 32 KiB AGENTS.md budget guard',
      'done',
      'core',
      '0.2.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 150 * min).toISOString(),
        completed_at: new Date(nowMs - 110 * min).toISOString(),
        active_work_ms: 32 * min,
        waiting_ms: 8 * min,
        elapsed_ms: 40 * min,
      },
    ),
    makeDemoCard(
      't_005',
      'Decisions Governance 4-lane Kanban & conflict trap',
      'done',
      'art',
      '0.2.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 110 * min).toISOString(),
        completed_at: new Date(nowMs - 60 * min).toISOString(),
        active_work_ms: 40 * min,
        waiting_ms: 10 * min,
        elapsed_ms: 50 * min,
      },
    ),
    makeDemoCard(
      't_006',
      'Markdown / YAML / TOML lossless round-trip exporter',
      'review',
      'qa',
      '0.2.0-dev',
      'patch',
      nowIso,
      {
        started_at: new Date(nowMs - 45 * min).toISOString(),
        active_work_ms: 22 * min,
        waiting_ms: 15 * min,
        elapsed_ms: 37 * min,
      },
    ),
    makeDemoCard(
      't_007',
      'Bayer 4x4 / 8x8 DitherTransition & queue stagger',
      'done',
      'art',
      '0.3.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 90 * min).toISOString(),
        completed_at: new Date(nowMs - 30 * min).toISOString(),
        active_work_ms: 50 * min,
        waiting_ms: 10 * min,
        elapsed_ms: 60 * min,
      },
    ),
    makeDemoCard(
      't_008',
      'Hi-bit Pixel Studio office canvas & avatar generator',
      'in_progress',
      'art',
      '0.3.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 25 * min).toISOString(),
        active_work_ms: 18 * min,
        waiting_ms: 7 * min,
        elapsed_ms: 25 * min,
      },
    ),
    makeDemoCard(
      't_019',
      'Smart SemVer engine & receipt-grounded changelog',
      'done',
      'release',
      '0.4.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 70 * min).toISOString(),
        completed_at: new Date(nowMs - 35 * min).toISOString(),
        active_work_ms: 28 * min,
        waiting_ms: 7 * min,
        elapsed_ms: 35 * min,
      },
    ),
    makeDemoCard(
      't_020',
      'Release Train UI with confirmation gate & dither stagger',
      'in_progress',
      'release',
      '0.4.0-dev',
      'minor',
      nowIso,
      {
        started_at: new Date(nowMs - 20 * min).toISOString(),
        active_work_ms: 14 * min,
        waiting_ms: 6 * min,
        elapsed_ms: 20 * min,
      },
    ),
    makeDemoCard(
      't_021',
      'Wave 2b live Bates dogfooding cutover',
      'ready',
      'core',
      '0.5.0-dev',
      'major',
      nowIso,
    ),
    makeDemoCard(
      't_022',
      'Release-please & Changesets CI publish verification',
      'backlog',
      'release',
      '0.5.0-dev',
      'patch',
      nowIso,
    ),
  ];
}

export function createDemoReleaseReceipts(
  nowMs: number = Date.now(),
): Map<string, Receipt[]> {
  const nowIso = new Date(nowMs).toISOString();
  const entries: Array<[string, Receipt[]]> = [
    [
      't_001',
      [
        makeDemoReceipt(
          'rcpt_001',
          't_001',
          'feat/t001-sqlite-store',
          'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
          '4 files changed, 512 insertions(+)',
          'npm run test:run -- packages/core',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_002',
      [
        makeDemoReceipt(
          'rcpt_002',
          't_002',
          'feat/t002-contracts',
          'b2c3d4e5f60718293a4b5c6d7e8f901234567890',
          '2 files changed, 340 insertions(+)',
          'npm run typecheck',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_003',
      [
        makeDemoReceipt(
          'rcpt_003',
          't_003',
          'feat/t003-artifacts',
          'c3d4e5f60718293a4b5c6d7e8f901234567890ab',
          '2 files changed, 210 insertions(+)',
          'npm run test:run -- packages/server',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_004',
      [
        makeDemoReceipt(
          'rcpt_004',
          't_004',
          'feat/t004-policy',
          'd4e5f60718293a4b5c6d7e8f901234567890abcd',
          '3 files changed, 284 insertions(+)',
          'npm run test:run -- packages/policy',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_005',
      [
        makeDemoReceipt(
          'rcpt_005',
          't_005',
          'feat/t005-decisions',
          'e5f60718293a4b5c6d7e8f901234567890abcdef',
          '2 files changed, 610 insertions(+)',
          'npm run test:run -- packages/web',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_006',
      [
        makeDemoReceipt(
          'rcpt_006',
          't_006',
          'feat/t006-exporter',
          'f60718293a4b5c6d7e8f901234567890abcdef01',
          '3 files changed, 195 insertions(+)',
          'npm run test:run -- packages/export',
          'agent_asserted',
          nowIso,
        ),
      ],
    ],
    [
      't_007',
      [
        makeDemoReceipt(
          'rcpt_007',
          't_007',
          'feat/t007-dither',
          '0718293a4b5c6d7e8f901234567890abcdef0123',
          '3 files changed, 480 insertions(+)',
          'npm run test:run -- DitherTransition',
          'verified',
          nowIso,
        ),
      ],
    ],
    [
      't_019',
      [
        makeDemoReceipt(
          'rcpt_019',
          't_019',
          'feat/t019-release-engine',
          '18293a4b5c6d7e8f901234567890abcdef012345',
          '4 files changed, 540 insertions(+)',
          'npm run test:run -- packages/release',
          'verified',
          nowIso,
        ),
      ],
    ],
  ];
  return new Map<string, Receipt[]>(entries);
}

export function createDemoReleases(nowMs: number = Date.now()): Release[] {
  const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();
  const demoCards = createDemoReleaseCards(nowMs);
  const demoReceipts = createDemoReleaseReceipts(nowMs);

  const cardsFor = (version: string) =>
    demoCards.filter((card) => card.target_release === version);

  return [
    {
      id: 'rel_0_1_0_dev',
      version: '0.1.0-dev',
      bump: 'minor',
      theme: 'Foundations, SQLite Event Log & Core Contracts',
      status: 'shipped',
      changelog_md: generateReceiptChangelogPreview(
        '0.1.0-dev',
        cardsFor('0.1.0-dev'),
        demoReceipts,
      ),
      confirmed_by: 'local-operator',
      confirmed_at: iso(-86_400_000 * 5),
      tag_name: 'v0.1.0-dev',
      created_at: iso(-86_400_000 * 8),
      updated_at: iso(-86_400_000 * 5),
    },
    {
      id: 'rel_0_2_0_dev',
      version: '0.2.0-dev',
      bump: 'minor',
      theme: 'Policy Compiler, Decisions Governance & Round-Trip Export',
      status: 'proposed',
      changelog_md: generateReceiptChangelogPreview(
        '0.2.0-dev',
        cardsFor('0.2.0-dev'),
        demoReceipts,
      ),
      confirmed_by: null,
      confirmed_at: null,
      tag_name: null,
      created_at: iso(-86_400_000 * 3),
      updated_at: iso(-3_600_000 * 2),
    },
    {
      id: 'rel_0_3_0_dev',
      version: '0.3.0-dev',
      bump: 'minor',
      theme: 'Hi-Bit Pixel Studio & Bayer Dither Transition Engine',
      status: 'planned',
      changelog_md: '',
      confirmed_by: null,
      confirmed_at: null,
      tag_name: null,
      created_at: iso(-86_400_000 * 2),
      updated_at: iso(-86_400_000 * 2),
    },
    {
      id: 'rel_0_4_0_dev',
      version: '0.4.0-dev',
      bump: 'minor',
      theme: 'Smart SemVer Release Train & Receipt Changelogs',
      status: 'planned',
      changelog_md: '',
      confirmed_by: null,
      confirmed_at: null,
      tag_name: null,
      created_at: iso(-86_400_000),
      updated_at: iso(-86_400_000),
    },
    {
      id: 'rel_0_5_0_dev',
      version: '0.5.0-dev',
      bump: 'major',
      theme: 'Wave 2b Dogfood Cutover & Release Tooling Hand-off',
      status: 'planned',
      changelog_md: '',
      confirmed_by: null,
      confirmed_at: null,
      tag_name: null,
      created_at: iso(-43_200_000),
      updated_at: iso(-43_200_000),
    },
  ];
}

export function shouldCelebrateReleaseShipped(
  prevStatus: string | undefined,
  nextStatus: string,
): boolean {
  return (
    (prevStatus === 'proposed' || prevStatus === 'planned') &&
    nextStatus === 'shipped'
  );
}

export function ReleaseTrain({
  apiBaseUrl,
  bearerToken,
  projectId,
  rgbFringe = true,
  initialReleases,
  cards: cardsProp,
  receiptsByCardId: receiptsProp,
  onReleaseShipped,
  refreshTrigger,
}: ReleaseTrainProps) {
  const usesDemoDataset = initialReleases === undefined && cardsProp === undefined;

  const [releases, setReleases] = useState<Release[]>(() =>
    initialReleases ? [...initialReleases] : createDemoReleases(),
  );
  const [fetchedCards, setFetchedCards] = useState<Card[]>(() =>
    usesDemoDataset ? createDemoReleaseCards() : [],
  );
  const [fetchedReceiptsByCardId, setFetchedReceiptsByCardId] = useState<
    Map<string, Receipt[]>
  >(() => (usesDemoDataset ? createDemoReleaseReceipts() : new Map()));

  const [connectionState, setConnectionState] = useState<'live' | 'preview'>(
    'preview',
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [mutatingReleaseId, setMutatingReleaseId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [confirmingReleaseId, setConfirmingReleaseId] = useState<string | null>(
    null,
  );
  const [tagDraftByReleaseId, setTagDraftByReleaseId] = useState<
    Record<string, string>
  >({});
  const [operatorTokenOverride, setOperatorTokenOverride] = useState<string>('');
  const [snippetTabByReleaseId, setSnippetTabByReleaseId] = useState<
    Record<string, SnippetTab>
  >({});
  const [changelogRawByReleaseId, setChangelogRawByReleaseId] = useState<
    Record<string, boolean>
  >({});
  const [selectedCardByReleaseId, setSelectedCardByReleaseId] = useState<
    Record<string, string>
  >({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [actionsByReleaseId, setActionsByReleaseId] = useState<
    Record<string, ReleaseExecutionActions>
  >({});
  const [dryRunPlanByReleaseId, setDryRunPlanByReleaseId] = useState<
    Record<string, ReleaseExecutionPlan>
  >({});
  const [dryRunLoadingReleaseId, setDryRunLoadingReleaseId] = useState<
    string | null
  >(null);
  const [executionResultsByReleaseId, setExecutionResultsByReleaseId] =
    useState<Record<string, ExecutionStepResult[]>>({});

  const effectiveCards = cardsProp ?? fetchedCards;
  const effectiveReceiptsByCardId = receiptsProp ?? fetchedReceiptsByCardId;
  const effectiveToken = useMemo(() => {
    const fromProp = bearerToken?.trim() ?? '';
    if (fromProp.length > 0) return fromProp;
    return operatorTokenOverride.trim();
  }, [bearerToken, operatorTokenOverride]);

  const partition = useMemo(
    () => partitionReleaseCards(releases, effectiveCards),
    [releases, effectiveCards],
  );

  const celebrationTargets = useMemo<CelebrationTarget[]>(() => {
    const targets: CelebrationTarget[] = [];
    for (const release of partition.orderedReleases) {
      const suffix = release.tag_name ?? release.version;
      targets.push({
        id: `milestone:${release.id}`,
        state: release.status,
        celebrationKey: `milestone:${release.id}:shipped:${suffix}`,
      });
      const releaseCards = partition.byReleaseId[release.id] ?? [];
      for (const card of releaseCards) {
        targets.push({
          id: `card:${release.id}:${card.id}`,
          state: release.status,
          celebrationKey: `${release.id}:${card.id}:shipped:${suffix}`,
        });
      }
    }
    return targets;
  }, [partition]);

  const {
    isCelebrating,
    resolveCelebration,
    resetBaseline: resetCelebrationBaseline,
  } = useCelebrationKeys(celebrationTargets, shouldCelebrateReleaseShipped);

  const hasLoadedLiveOnceRef = useRef<boolean>(false);

  const fetchReleases = useCallback(
    async (options?: { silent?: boolean }) => {
      const isSilent = options?.silent === true;
      if (!isSilent) {
        setLoading(true);
      }
      try {
        const headers = new Headers({ Accept: 'application/json' });
        applyProjectHeader(headers, projectId);
        if (effectiveToken.length > 0) {
          headers.set('Authorization', `Bearer ${effectiveToken}`);
        }

        const response = await fetch(buildApiUrl(apiBaseUrl, '/api/releases'), {
          method: 'GET',
          headers,
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok || !contentType.includes('application/json')) {
          if (!isSilent) {
            setConnectionState('preview');
          }
          return;
        }

        const rawJson: unknown = await response.json();
        const parsedReleases = parseReleasesListResponse(rawJson);
        if (parsedReleases === null) {
          if (!isSilent) {
            setConnectionState('preview');
          }
          return;
        }

        if (!hasLoadedLiveOnceRef.current) {
          hasLoadedLiveOnceRef.current = true;
          const nextPartition = partitionReleaseCards(
            parsedReleases,
            effectiveCards,
          );
          const baselineEntries: Array<{ id: string; state: string }> = [];
          for (const release of nextPartition.orderedReleases) {
            baselineEntries.push({
              id: `milestone:${release.id}`,
              state: release.status,
            });
            for (const card of nextPartition.byReleaseId[release.id] ?? []) {
              baselineEntries.push({
                id: `card:${release.id}:${card.id}`,
                state: release.status,
              });
            }
          }
          resetCelebrationBaseline(baselineEntries);
        }

        setReleases(parsedReleases);
        setConnectionState('live');
        setActionError(null);

        if (cardsProp === undefined) {
          const cardsRes = await fetch(buildApiUrl(apiBaseUrl, '/api/cards'), {
            method: 'GET',
            headers,
          }).catch(() => null);
          const cardsCt = cardsRes?.headers.get('content-type') ?? '';
          if (cardsRes && cardsRes.ok && cardsCt.includes('application/json')) {
            const rawCards: unknown = await cardsRes.json().catch(() => null);
            if (Array.isArray(rawCards)) {
              const validCards = rawCards.filter(isCardRecord);
              setFetchedCards(validCards);

              if (receiptsProp === undefined) {
                const tagged = validCards.filter(
                  (card) => card.target_release !== null,
                );
                const receiptEntries = await Promise.all(
                  tagged.map(async (card): Promise<[string, Receipt[]]> => {
                    const res = await fetch(
                      buildApiUrl(
                        apiBaseUrl,
                        `/api/cards/${encodeURIComponent(card.id)}/receipts`,
                      ),
                      { method: 'GET', headers },
                    ).catch(() => null);
                    const ct = res?.headers.get('content-type') ?? '';
                    if (!res || !res.ok || !ct.includes('application/json')) {
                      return [card.id, []];
                    }
                    const rawRcpts: unknown = await res.json().catch(() => null);
                    if (!Array.isArray(rawRcpts)) {
                      return [card.id, []];
                    }
                    return [card.id, rawRcpts.filter(isReceiptRecord)];
                  }),
                );
                setFetchedReceiptsByCardId(new Map(receiptEntries));
              }
            }
          }
        }
      } catch {
        if (!isSilent) {
          setConnectionState('preview');
        }
      } finally {
        if (!isSilent) {
          setLoading(false);
        }
      }
    },
    [
      apiBaseUrl,
      cardsProp,
      effectiveCards,
      effectiveToken,
      projectId,
      receiptsProp,
      resetCelebrationBaseline,
    ],
  );

  useEffect(() => {
    void fetchReleases();
  }, [fetchReleases]);

  const lastRefreshTriggerRef = useRef<number>(refreshTrigger ?? 0);
  useEffect(() => {
    if (
      refreshTrigger !== undefined &&
      refreshTrigger > 0 &&
      refreshTrigger !== lastRefreshTriggerRef.current
    ) {
      lastRefreshTriggerRef.current = refreshTrigger;
      void fetchReleases({ silent: true });
    }
  }, [fetchReleases, refreshTrigger]);

  const shippedCount = useMemo(
    () => releases.filter((r) => r.status === 'shipped').length,
    [releases],
  );
  const proposedCount = useMemo(
    () => releases.filter((r) => r.status === 'proposed').length,
    [releases],
  );
  const trainWorkMetrics = useMemo(
    () => computeAggregateWorkMetrics(effectiveCards),
    [effectiveCards],
  );

  const handleCopyText = useCallback(async (key: string, text: string) => {
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedKey(key);
      if (typeof window !== 'undefined') {
        window.setTimeout(() => {
          setCopiedKey((current) => (current === key ? null : current));
        }, 1800);
      }
    } catch {
      setActionError('Clipboard copy unavailable in this browser context.');
    }
  }, []);

  const handleProposeBump = useCallback(
    async (release: Release) => {
      if (release.status === 'shipped') {
        return;
      }
      setActionError(null);
      const releaseCards = partition.byReleaseId[release.id] ?? [];

      if (connectionState === 'preview') {
        const nowIso = new Date().toISOString();
        const proposedBump = proposeNextReleaseBump(releaseCards);
        const changelogMd = generateReceiptChangelogPreview(
          release.version,
          releaseCards,
          effectiveReceiptsByCardId,
        );
        const updated: Release = {
          ...release,
          bump: proposedBump,
          status: 'proposed',
          changelog_md: changelogMd,
          updated_at: nowIso,
        };
        setReleases((prev) =>
          prev.map((item) => (item.id === release.id ? updated : item)),
        );
        return;
      }

      if (effectiveToken.length === 0) {
        setActionError(
          `Operator Bearer token required to propose bump for ${release.version}.`,
        );
        return;
      }

      setMutatingReleaseId(release.id);
      try {
        const headers = new Headers({
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${effectiveToken}`,
        });
        applyProjectHeader(headers, projectId);

        const response = await fetch(
          buildApiUrl(apiBaseUrl, '/api/releases/propose'),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              target_release: release.version,
              current_version: release.version,
              theme: release.theme,
              release_id: release.id,
              preserve_dev: true,
              actor: DEFAULT_OPERATOR_ACTOR,
            }),
          },
        );

        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok) {
          let message = `Failed to propose release ${release.version} (HTTP ${String(response.status)})`;
          if (contentType.includes('application/json')) {
            const rawErr: unknown = await response.json().catch(() => null);
            const parsedMessage = parseApiErrorMessage(rawErr);
            if (parsedMessage !== null) {
              message = parsedMessage;
            }
          }
          setActionError(message);
          return;
        }

        const rawJson: unknown = await response.json();
        const updated = parseReleaseMutationResponse(rawJson);
        if (updated === null) {
          setActionError(
            `Unexpected response payload proposing ${release.version}`,
          );
          return;
        }

        setReleases((prev) =>
          prev.map((item) => (item.id === release.id ? updated : item)),
        );
        void fetchReleases();
      } catch (err) {
        setActionError(
          err instanceof Error
            ? err.message
            : `Network error proposing release ${release.version}`,
        );
      } finally {
        setMutatingReleaseId(null);
      }
    },
    [
      apiBaseUrl,
      connectionState,
      effectiveReceiptsByCardId,
      effectiveToken,
      fetchReleases,
      partition.byReleaseId,
      projectId,
    ],
  );

  const updateReleaseAction = useCallback(
    (
      releaseId: string,
      key: keyof ReleaseExecutionActions,
      checked: boolean,
    ) => {
      setActionsByReleaseId((prev) => {
        const current = prev[releaseId] ?? DEFAULT_EXECUTION_ACTIONS;
        return {
          ...prev,
          [releaseId]: {
            ...current,
            [key]: checked,
          },
        };
      });
    },
    [],
  );

  const handlePreviewDryRun = useCallback(
    async (release: Release) => {
      setActionError(null);
      const selectedActions =
        actionsByReleaseId[release.id] ?? DEFAULT_EXECUTION_ACTIONS;
      const releaseCards = partition.byReleaseId[release.id] ?? [];
      const cleanVersion = release.version.trim().replace(/^v/, '');
      const tagName =
        tagDraftByReleaseId[release.id]?.trim() ||
        (release.version.startsWith('v')
          ? release.version
          : `v${release.version}`);

      if (connectionState === 'preview') {
        const changelogEntry =
          release.changelog_md.trim().length > 0
            ? release.changelog_md
            : generateReceiptChangelogPreview(
                release.version,
                releaseCards,
                effectiveReceiptsByCardId,
              );
        const simulatedPlan: ReleaseExecutionPlan = {
          release_id: release.id,
          version: cleanVersion,
          tag_name: tagName,
          repo_path: '(offline preview)',
          changelog_path: 'CHANGELOG.md',
          changelog_entry: changelogEntry,
          changelog_already_present: false,
          package_json_path: 'package.json',
          current_package_version: null,
          next_package_version: cleanVersion,
          git_clean: true,
          git_head: null,
          tag_exists: false,
          steps: [
            {
              id: 'write_changelog',
              label: 'Update CHANGELOG.md',
              enabled: selectedActions.write_changelog,
              status: selectedActions.write_changelog ? 'ready' : 'pending',
              detail: selectedActions.write_changelog
                ? `Will prepend ## ${cleanVersion} to CHANGELOG.md (preview)`
                : 'Opt-in disabled',
            },
            {
              id: 'bump_package_version',
              label: 'Bump package.json version',
              enabled: selectedActions.bump_package_version,
              status: selectedActions.bump_package_version
                ? 'ready'
                : 'pending',
              detail: selectedActions.bump_package_version
                ? `Will set package.json version to ${cleanVersion} (preview)`
                : 'Opt-in disabled',
            },
            {
              id: 'create_git_tag',
              label: `Commit & create annotated Git tag (${tagName})`,
              enabled: selectedActions.create_git_tag,
              status: selectedActions.create_git_tag ? 'ready' : 'pending',
              detail: selectedActions.create_git_tag
                ? `Will create annotated tag ${tagName} (preview)`
                : 'Opt-in disabled',
            },
            {
              id: 'publish_github_release',
              label: 'Publish GitHub Release (gh release create)',
              enabled: selectedActions.publish_github_release,
              status: selectedActions.publish_github_release
                ? 'ready'
                : 'pending',
              detail: selectedActions.publish_github_release
                ? `Will run gh release create ${tagName} (preview)`
                : 'Opt-in disabled',
            },
          ],
        };
        setDryRunPlanByReleaseId((prev) => ({
          ...prev,
          [release.id]: simulatedPlan,
        }));
        return;
      }

      if (effectiveToken.length === 0) {
        setActionError(
          `Operator Bearer token required to preview dry-run for ${release.version}.`,
        );
        return;
      }

      setDryRunLoadingReleaseId(release.id);
      try {
        const headers = new Headers({
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${effectiveToken}`,
        });
        applyProjectHeader(headers, projectId);

        const response = await fetch(
          buildApiUrl(
            apiBaseUrl,
            `/api/releases/${encodeURIComponent(release.id)}/dry-run`,
          ),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              actions: selectedActions,
            }),
          },
        );

        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok) {
          let message = `Failed to preview dry-run for ${release.version} (HTTP ${String(response.status)})`;
          if (contentType.includes('application/json')) {
            const rawErr: unknown = await response.json().catch(() => null);
            const parsedMessage = parseApiErrorMessage(rawErr);
            if (parsedMessage !== null) {
              message = parsedMessage;
            }
          }
          setActionError(message);
          return;
        }

        const rawJson: unknown = await response.json();
        const plan = parseDryRunPlanResponse(rawJson);
        if (plan === null) {
          setActionError(
            `Unexpected response payload previewing dry-run for ${release.version}`,
          );
          return;
        }
        setDryRunPlanByReleaseId((prev) => ({
          ...prev,
          [release.id]: plan,
        }));
      } catch (err) {
        setActionError(
          err instanceof Error
            ? err.message
            : `Network error previewing dry-run for ${release.version}`,
        );
      } finally {
        setDryRunLoadingReleaseId(null);
      }
    },
    [
      actionsByReleaseId,
      apiBaseUrl,
      connectionState,
      effectiveReceiptsByCardId,
      effectiveToken,
      partition.byReleaseId,
      projectId,
      tagDraftByReleaseId,
    ],
  );

  const openShipGate = useCallback((release: Release) => {
    setActionError(null);
    setConfirmingReleaseId((current) =>
      current === release.id ? null : release.id,
    );
    setTagDraftByReleaseId((prev) => ({
      ...prev,
      [release.id]:
        prev[release.id] ??
        (release.version.startsWith('v')
          ? release.version
          : `v${release.version}`),
    }));
  }, []);

  const handleConfirmAndShip = useCallback(
    async (release: Release) => {
      if (release.status === 'shipped') {
        return;
      }
      setActionError(null);
      const rawTag =
        tagDraftByReleaseId[release.id] ??
        (release.version.startsWith('v')
          ? release.version
          : `v${release.version}`);
      const tagName = rawTag.trim();
      if (tagName.length === 0) {
        setActionError('Git tag name must be non-empty before shipping.');
        return;
      }

      const nowIso = new Date().toISOString();
      const releaseCards = partition.byReleaseId[release.id] ?? [];
      const selectedActions =
        actionsByReleaseId[release.id] ?? DEFAULT_EXECUTION_ACTIONS;

      if (connectionState === 'preview') {
        const changelogMd =
          release.changelog_md.trim().length > 0
            ? release.changelog_md
            : generateReceiptChangelogPreview(
                release.version,
                releaseCards,
                effectiveReceiptsByCardId,
              );
        const shipped: Release = {
          ...release,
          status: 'shipped',
          changelog_md: changelogMd,
          confirmed_by: DEFAULT_OPERATOR_ACTOR.actor_id,
          confirmed_at: nowIso,
          tag_name: tagName,
          updated_at: nowIso,
        };
        setReleases((prev) =>
          prev.map((item) => (item.id === release.id ? shipped : item)),
        );
        const anyEnabled =
          selectedActions.write_changelog ||
          selectedActions.bump_package_version ||
          selectedActions.create_git_tag ||
          selectedActions.publish_github_release;
        if (anyEnabled) {
          setExecutionResultsByReleaseId((prev) => ({
            ...prev,
            [release.id]: [
              {
                step: 'write_changelog',
                status: selectedActions.write_changelog ? 'ok' : 'skipped',
                detail: selectedActions.write_changelog
                  ? 'Updated CHANGELOG.md (offline preview)'
                  : 'Not enabled',
              },
              {
                step: 'bump_package_version',
                status: selectedActions.bump_package_version
                  ? 'ok'
                  : 'skipped',
                detail: selectedActions.bump_package_version
                  ? 'Bumped package.json (offline preview)'
                  : 'Not enabled',
              },
              {
                step: 'create_git_tag',
                status: selectedActions.create_git_tag ? 'ok' : 'skipped',
                detail: selectedActions.create_git_tag
                  ? `Created tag ${tagName} (offline preview)`
                  : 'Not enabled',
              },
              {
                step: 'publish_github_release',
                status: selectedActions.publish_github_release
                  ? 'ok'
                  : 'skipped',
                detail: selectedActions.publish_github_release
                  ? `Published GitHub release ${tagName} (offline preview)`
                  : 'Not enabled',
              },
            ],
          }));
        }
        setConfirmingReleaseId(null);
        onReleaseShipped?.(shipped);
        return;
      }

      if (effectiveToken.length === 0) {
        setActionError(
          `Human Operator Gate: Bearer token is required to ship ${release.version}.`,
        );
        return;
      }

      setMutatingReleaseId(release.id);
      try {
        const headers = new Headers({
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${effectiveToken}`,
        });
        applyProjectHeader(headers, projectId);

        const response = await fetch(
          buildApiUrl(
            apiBaseUrl,
            `/api/releases/${encodeURIComponent(release.id)}/ship`,
          ),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              tag_name: tagName,
              confirmed_at: nowIso,
              actor: DEFAULT_OPERATOR_ACTOR,
              actions: selectedActions,
            }),
          },
        );

        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok) {
          let message = `Failed to ship release ${release.version} (HTTP ${String(response.status)})`;
          if (contentType.includes('application/json')) {
            const rawErr: unknown = await response.json().catch(() => null);
            const parsedMessage = parseApiErrorMessage(rawErr);
            if (parsedMessage !== null) {
              message = parsedMessage;
            }
          }
          setActionError(message);
          return;
        }

        const rawJson: unknown = await response.json();
        const shipped = parseReleaseMutationResponse(rawJson);
        if (shipped === null) {
          setActionError(
            `Unexpected response payload shipping ${release.version}`,
          );
          return;
        }

        const executionResults = parseExecutionResultsFromShip(rawJson);
        if (executionResults.length > 0) {
          setExecutionResultsByReleaseId((prev) => ({
            ...prev,
            [release.id]: executionResults,
          }));
        }

        setReleases((prev) =>
          prev.map((item) => (item.id === release.id ? shipped : item)),
        );
        setConfirmingReleaseId(null);
        onReleaseShipped?.(shipped);
        void fetchReleases();
      } catch (err) {
        setActionError(
          err instanceof Error
            ? err.message
            : `Network error shipping release ${release.version}`,
        );
      } finally {
        setMutatingReleaseId(null);
      }
    },
    [
      actionsByReleaseId,
      apiBaseUrl,
      connectionState,
      effectiveReceiptsByCardId,
      effectiveToken,
      fetchReleases,
      onReleaseShipped,
      partition.byReleaseId,
      projectId,
      tagDraftByReleaseId,
    ],
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]">
      <header className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                className="text-sm font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-display)' }}
              >
                Release Train
              </h1>
              <span
                className="rounded border px-1.5 py-0.5 uppercase"
                style={{
                  fontFamily: 'var(--bh-font-mono)',
                  fontSize: 'var(--bh-text-meta)',
                  borderColor:
                    connectionState === 'live'
                      ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                      : 'var(--bh-border-hairline)',
                  backgroundColor:
                    connectionState === 'live'
                      ? 'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))'
                      : 'var(--bh-bg-elevated)',
                  color:
                    connectionState === 'live'
                      ? 'var(--bh-state-todo)'
                      : 'var(--bh-text-muted)',
                }}
              >
                {connectionState === 'live' ? 'LIVE API' : 'OFFLINE PREVIEW'}
              </span>
              <span
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)] tabular-nums"
                style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
              >
                {String(partition.orderedReleases.length)} milestones ·{' '}
                {String(shippedCount)} shipped · {String(proposedCount)} proposed
              </span>
            </div>
            <p
              className="mt-0.5 text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              Smart SemVer 0.x train · receipt-grounded changelogs · fail-closed
              human ship gate
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 uppercase"
              style={{
                fontFamily: 'var(--bh-font-mono)',
                fontSize: 'var(--bh-text-meta)',
                borderColor:
                  effectiveToken.length > 0
                    ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                    : 'color-mix(in srgb, var(--bh-state-review) 45%, var(--bh-border-hairline))',
                backgroundColor:
                  effectiveToken.length > 0
                    ? 'color-mix(in srgb, var(--bh-state-todo) 12%, var(--bh-bg-surface))'
                    : 'var(--bh-priority-p1-bg)',
                color:
                  effectiveToken.length > 0
                    ? 'var(--bh-state-todo)'
                    : 'var(--bh-state-review)',
              }}
            >
              <KeyRound className="h-3 w-3 shrink-0" />
              {effectiveToken.length > 0
                ? 'Operator Bearer Ready'
                : 'Bearer Token Unset'}
            </span>

            <button
              type="button"
              onClick={() => void fetchReleases()}
              disabled={loading}
              title="Refresh release milestones"
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-50"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              <span>Sync</span>
            </button>
          </div>
        </div>

        {actionError && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded border px-3 py-2 text-xs"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              borderColor:
                'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
              backgroundColor: 'var(--bh-priority-p0-bg)',
              color: 'var(--bh-state-blocked)',
            }}
          >
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-3.5 w-3.5 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="uppercase underline hover:opacity-80"
              style={{ fontSize: 'var(--bh-text-meta)' }}
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="mt-2.5">
          <WorkHoursSummaryStrip
            metrics={trainWorkMetrics}
            testId="release-train-work-metrics"
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto flex max-w-6xl flex-col gap-4">
          {partition.orderedReleases.length === 0 ? (
            <div
              className="flex h-36 items-center justify-center rounded-md border border-dashed border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-xs text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              No release milestones registered in store.
            </div>
          ) : (
            partition.orderedReleases.map((release) => {
              const releaseCards = partition.byReleaseId[release.id] ?? [];
              const progress = computeMilestoneProgress(releaseCards);
              const milestoneMetrics = computeAggregateWorkMetrics(releaseCards);
              const isShipped = release.status === 'shipped';
              const isProposed = release.status === 'proposed';
              const shippedSuffix = release.tag_name ?? release.version;
              const milestoneCelebrationKey = `milestone:${release.id}:shipped:${shippedSuffix}`;
              const animateMilestoneOnMount =
                isShipped && isCelebrating(milestoneCelebrationKey);
              const isConfirming = confirmingReleaseId === release.id;
              const isMutating = mutatingReleaseId === release.id;
              const bumpMeta = formatBumpBadge(release.bump);

              const changelogPreview =
                release.changelog_md.trim().length > 0
                  ? release.changelog_md
                  : generateReceiptChangelogPreview(
                      release.version,
                      releaseCards,
                      effectiveReceiptsByCardId,
                    );

              const releasePleaseConfig = buildReleasePleaseConfigPreview(
                release,
                releaseCards,
              );

              const activeCardId =
                selectedCardByReleaseId[release.id] ?? releaseCards[0]?.id ?? null;
              const selectedCard =
                releaseCards.find((c) => c.id === activeCardId) ??
                releaseCards[0] ??
                null;
              const selectedReceipt = selectedCard
                ? selectAuthoritativeReceipt(
                    effectiveReceiptsByCardId.get(selectedCard.id),
                  )
                : null;
              const changesetPreview = selectedCard
                ? buildChangesetSnippetPreview(selectedCard, selectedReceipt)
                : {
                    filename: `.changeset/${release.id}.md`,
                    content:
                      '---\n---\n\nNo tagged cards yet for this milestone.\n',
                  };

              const snippetTab: SnippetTab =
                snippetTabByReleaseId[release.id] ?? 'release-please';

              const unverifiedCount = releaseCards.filter((card) => {
                const rcpt = selectAuthoritativeReceipt(
                  effectiveReceiptsByCardId.get(card.id),
                );
                if (!rcpt) {
                  return true;
                }
                switch (rcpt.verification_mode) {
                  case 'verified':
                  case 'verified_remote':
                    return false;
                  case 'client_attested':
                  case 'agent_asserted':
                    return true;
                }
              }).length;

              const selectedActions =
                actionsByReleaseId[release.id] ?? DEFAULT_EXECUTION_ACTIONS;
              const dryRunPlan = dryRunPlanByReleaseId[release.id] ?? null;
              const isDryRunLoading = dryRunLoadingReleaseId === release.id;
              const executionResults =
                executionResultsByReleaseId[release.id] ?? null;

              const tagDraft =
                tagDraftByReleaseId[release.id] ??
                (release.version.startsWith('v')
                  ? release.version
                  : `v${release.version}`);

              return (
                <section
                  key={release.id}
                  aria-label={`Release milestone ${release.version}`}
                  data-release-id={release.id}
                  data-release-version={release.version}
                  data-release-status={release.status}
                  className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]"
                >
                  <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--bh-border-hairline)] px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <DitherTransition
                        trigger={isShipped ? 'release_shipped' : null}
                        activeKey={
                          isShipped
                            ? `${release.id}:shipped:${shippedSuffix}`
                            : release.id
                        }
                        animateOnMount={animateMilestoneOnMount}
                        onResolve={() => resolveCelebration(milestoneCelebrationKey)}
                        department="release"
                        fringe={rgbFringe}
                        className="rounded border px-3 py-1.5"
                      >
                        <div className="flex items-center gap-2">
                          <Tag
                            className="h-4 w-4"
                            style={{
                              color: isShipped
                                ? 'var(--bh-state-todo)'
                                : isProposed
                                  ? 'var(--bh-state-doing)'
                                  : 'var(--bh-text-secondary)',
                            }}
                          />
                          <span
                            className="text-lg font-semibold tracking-tight tabular-nums text-[var(--bh-text-primary)]"
                            style={{ fontFamily: 'var(--bh-font-display)' }}
                          >
                            {release.version}
                          </span>
                        </div>
                      </DitherTransition>

                      <div className="min-w-0">
                        <div
                          className="flex flex-wrap items-center gap-2"
                          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                        >
                          <span
                            className="rounded border px-2 py-0.5 font-medium uppercase"
                            style={{
                              borderColor: isShipped
                                ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                                : isProposed
                                  ? 'color-mix(in srgb, var(--bh-state-doing) 45%, var(--bh-border-hairline))'
                                  : 'var(--bh-border-hairline)',
                              backgroundColor: isShipped
                                ? 'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))'
                                : isProposed
                                  ? 'color-mix(in srgb, var(--bh-state-doing) 14%, var(--bh-bg-surface))'
                                  : 'var(--bh-bg-elevated)',
                              color: isShipped
                                ? 'var(--bh-state-todo)'
                                : isProposed
                                  ? 'var(--bh-state-doing)'
                                  : 'var(--bh-text-muted)',
                            }}
                          >
                            {release.status}
                          </span>

                          <span
                            className="rounded border px-2 py-0.5 uppercase"
                            style={{
                              borderColor: bumpMeta.border,
                              backgroundColor: bumpMeta.bg,
                              color: bumpMeta.accent,
                            }}
                          >
                            Bump: {bumpMeta.label}
                          </span>

                          {release.tag_name && (
                            <span
                              className="inline-flex items-center gap-1 rounded border px-2 py-0.5"
                              style={{
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 38%, var(--bh-border-hairline))',
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 12%, var(--bh-bg-surface))',
                                color: 'var(--bh-state-todo)',
                              }}
                            >
                              <PackageCheck className="h-3 w-3 shrink-0" />
                              {release.tag_name}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-[var(--bh-text-secondary)]">
                          {release.theme || 'Milestone release train target'}
                        </p>
                      </div>
                    </div>

                    <div className="min-w-[240px] flex-1 max-w-sm">
                      <div
                        className="flex items-center justify-between gap-2"
                        style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                      >
                        <span className="uppercase tracking-wider text-[var(--bh-text-muted)]">
                          Milestone Completion
                        </span>
                        <span className="font-medium tabular-nums text-[var(--bh-text-primary)]">
                          {String(progress.done)}/{String(progress.total)} done (
                          {String(progress.percent)}%)
                        </span>
                      </div>
                      <div
                        className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bh-bg-elevated)]"
                        role="progressbar"
                        aria-label={`${release.version} completion progress`}
                        aria-valuemin={0}
                        aria-valuemax={progress.total}
                        aria-valuenow={progress.done}
                      >
                        <div
                          className="h-full transition-all duration-300"
                          style={{
                            width: `${String(progress.percent)}%`,
                            backgroundColor: progress.isComplete
                              ? 'var(--bh-state-todo)'
                              : 'var(--bh-state-doing)',
                          }}
                        />
                      </div>
                      <div
                        className="mt-2 flex flex-wrap items-center gap-1.5 tabular-nums"
                        style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                      >
                        <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                          Done: {String(progress.done)}
                        </span>
                        <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                          Review: {String(progress.review)}
                        </span>
                        <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                          Active: {String(progress.inProgress)}
                        </span>
                        <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                          Ready: {String(progress.ready)}
                        </span>
                        {progress.blocked > 0 && (
                          <span
                            className="rounded border px-2 py-0.5"
                            style={{
                              borderColor:
                                'color-mix(in srgb, var(--bh-state-blocked) 45%, var(--bh-border-hairline))',
                              backgroundColor: 'var(--bh-priority-p0-bg)',
                              color: 'var(--bh-state-blocked)',
                            }}
                          >
                            Blocked: {String(progress.blocked)}
                          </span>
                        )}
                      </div>
                      <div className="mt-2">
                        <WorkHoursSummaryStrip
                          metrics={milestoneMetrics}
                          testId={`release-milestone-work-metrics-${release.version}`}
                          compact
                        />
                      </div>
                    </div>
                  </header>

                  <div className="grid gap-4 p-4 lg:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-2.5">
                      <div
                        className="flex items-center justify-between uppercase tracking-wider text-[var(--bh-text-muted)]"
                        style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                      >
                        <span>
                          Tagged Cards ({String(releaseCards.length)})
                        </span>
                        <span className="tabular-nums">
                          {unverifiedCount === 0
                            ? 'All receipts verified'
                            : `${String(unverifiedCount)} unverified`}
                        </span>
                      </div>

                      {releaseCards.length === 0 ? (
                        <div
                          className="rounded border border-dashed border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-4 text-center text-xs text-[var(--bh-text-muted)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          No cards tagged to {release.version}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {releaseCards.map((card) => {
                            const cardBump = formatBumpBadge(card.semver_bump);
                            const receipt = selectAuthoritativeReceipt(
                              effectiveReceiptsByCardId.get(card.id),
                            );
                            const receiptVisual = (() => {
                              switch (receipt?.verification_mode) {
                                case 'verified':
                                  return {
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))',
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-state-todo) 12%, var(--bh-bg-surface))',
                                    color: 'var(--bh-state-todo)',
                                    label: 'VERIFIED',
                                    kind: 'shield' as const,
                                  };
                                case 'verified_remote':
                                  return {
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-state-doing) 45%, var(--bh-border-hairline))',
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-state-doing) 12%, var(--bh-bg-surface))',
                                    color: 'var(--bh-state-doing)',
                                    label: 'VERIFIED_REMOTE',
                                    kind: 'shield' as const,
                                  };
                                case 'client_attested':
                                  return {
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-dept-sound) 45%, var(--bh-border-hairline))',
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-dept-sound) 12%, var(--bh-bg-surface))',
                                    color: 'var(--bh-dept-sound)',
                                    label: 'CLIENT_ATTESTED',
                                    kind: 'shield' as const,
                                  };
                                case 'agent_asserted':
                                  return {
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-state-review) 48%, var(--bh-border-hairline))',
                                    backgroundColor: 'var(--bh-priority-p1-bg)',
                                    color: 'var(--bh-state-review)',
                                    label: 'AGENT_ASSERTED',
                                    kind: 'warn' as const,
                                  };
                                case undefined:
                                  return {
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-state-blocked) 45%, var(--bh-border-hairline))',
                                    backgroundColor: 'var(--bh-priority-p0-bg)',
                                    color: 'var(--bh-state-blocked)',
                                    label: 'UNVERIFIED',
                                    kind: 'alert' as const,
                                  };
                              }
                            })();

                            const cardCelebrationKey = `${release.id}:${card.id}:shipped:${shippedSuffix}`;
                            const animateCardOnMount =
                              isShipped && isCelebrating(cardCelebrationKey);

                            return (
                              <DitherTransition
                                key={card.id}
                                trigger={isShipped ? 'release_shipped' : null}
                                activeKey={
                                  isShipped
                                    ? cardCelebrationKey
                                    : `${release.id}:${card.id}`
                                }
                                animateOnMount={animateCardOnMount}
                                onResolve={() =>
                                  resolveCelebration(cardCelebrationKey)
                                }
                                department={card.department ?? 'release'}
                                fringe={rgbFringe}
                                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div
                                      className="flex flex-wrap items-center gap-1.5 text-[10px]"
                                      style={{
                                        fontFamily: 'var(--bh-font-mono)',
                                      }}
                                    >
                                      <span className="font-semibold text-[var(--bh-text-primary)]">
                                        {card.id}
                                      </span>
                                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[9px] uppercase text-[var(--bh-text-secondary)]">
                                        {COLUMN_LABELS[card.column]}
                                      </span>
                                      <span
                                        className="rounded border px-1.5 py-0.5 text-[9px] uppercase"
                                        style={{
                                          borderColor: cardBump.border,
                                          backgroundColor: cardBump.bg,
                                          color: cardBump.accent,
                                        }}
                                      >
                                        {cardBump.label}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-xs font-medium text-[var(--bh-text-primary)]">
                                      {card.title}
                                    </p>
                                  </div>

                                  <span
                                    className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] uppercase"
                                    style={{
                                      fontFamily: 'var(--bh-font-mono)',
                                      borderColor: receiptVisual.borderColor,
                                      backgroundColor: receiptVisual.backgroundColor,
                                      color: receiptVisual.color,
                                    }}
                                  >
                                    {receiptVisual.kind === 'shield' ? (
                                      <ShieldCheck className="h-3 w-3" />
                                    ) : receiptVisual.kind === 'warn' ? (
                                      <AlertTriangle className="h-3 w-3" />
                                    ) : (
                                      <ShieldAlert className="h-3 w-3" />
                                    )}
                                    {receiptVisual.label}
                                  </span>
                                </div>

                                {receipt && (
                                  <div
                                    className="mt-1.5 flex flex-wrap items-center gap-3 text-[10px] text-[var(--bh-text-muted)] tabular-nums"
                                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                                  >
                                    <span className="inline-flex items-center gap-1">
                                      <GitCommit className="h-3 w-3" />
                                      {formatShortShas(receipt.commit_shas)}
                                    </span>
                                    <span>
                                      exit {String(receipt.test_exit_code)}
                                    </span>
                                    <span className="truncate">
                                      {receipt.diffstat || 'no diffstat'}
                                    </span>
                                  </div>
                                )}

                                <WorkMetricsBadge
                                  card={card}
                                  compact
                                  className="mt-1.5"
                                />
                              </DitherTransition>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-col gap-3">
                      <div className="min-w-0">
                        <div
                          className="mb-1.5 flex flex-wrap items-center justify-between gap-2 uppercase tracking-wider text-[var(--bh-text-muted)]"
                          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                        >
                          <span>Receipt-Grounded Changelog Preview</span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              aria-pressed={Boolean(changelogRawByReleaseId[release.id])}
                              onClick={() =>
                                setChangelogRawByReleaseId((prev) => ({
                                  ...prev,
                                  [release.id]: !prev[release.id],
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                            >
                              <Eye className="h-3 w-3 shrink-0" />
                              {changelogRawByReleaseId[release.id]
                                ? 'Show Markdown Preview'
                                : 'Raw MD'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(
                                  `${release.id}:changelog`,
                                  changelogPreview,
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                            >
                              {copiedKey === `${release.id}:changelog` ? (
                                <>
                                  <Check
                                    className="h-3 w-3 shrink-0"
                                    style={{ color: 'var(--bh-state-todo)' }}
                                  />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <ClipboardCopy className="h-3 w-3 shrink-0" />
                                  Copy MD
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                        {changelogRawByReleaseId[release.id] ? (
                          <pre
                            className="max-h-[340px] overflow-auto whitespace-pre-wrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-xs leading-relaxed text-[var(--bh-text-secondary)] [overflow-wrap:anywhere]"
                            style={{ fontFamily: 'var(--bh-font-mono)' }}
                          >
                            {changelogPreview}
                          </pre>
                        ) : (
                          <div className="max-h-[340px] overflow-auto rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 [overflow-wrap:anywhere]">
                            <MarkdownView content={changelogPreview} compact />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2.5">
                        <div
                          className="mb-2 flex flex-wrap items-center justify-between gap-2"
                          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                        >
                          <div
                            className="flex min-w-0 flex-wrap items-center gap-1"
                            role="tablist"
                            aria-label={`${release.version} release config snippets`}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={snippetTab === 'release-please'}
                              onClick={() =>
                                setSnippetTabByReleaseId((prev) => ({
                                  ...prev,
                                  [release.id]: 'release-please',
                                }))
                              }
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 transition-colors ${
                                snippetTab === 'release-please'
                                  ? 'border-[var(--bh-dept-release)] text-[var(--bh-dept-release)]'
                                  : 'border-[var(--bh-border-hairline)] text-[var(--bh-text-muted)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                              }`}
                              style={
                                snippetTab === 'release-please'
                                  ? {
                                      backgroundColor:
                                        'color-mix(in srgb, var(--bh-dept-release) 14%, var(--bh-bg-surface))',
                                    }
                                  : undefined
                              }
                            >
                              <FileCode2 className="h-3 w-3 shrink-0" />
                              release-please-config.json
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={snippetTab === 'changeset'}
                              onClick={() =>
                                setSnippetTabByReleaseId((prev) => ({
                                  ...prev,
                                  [release.id]: 'changeset',
                                }))
                              }
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 transition-colors ${
                                snippetTab === 'changeset'
                                  ? 'border-[var(--bh-dept-release)] text-[var(--bh-dept-release)]'
                                  : 'border-[var(--bh-border-hairline)] text-[var(--bh-text-muted)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                              }`}
                              style={
                                snippetTab === 'changeset'
                                  ? {
                                      backgroundColor:
                                        'color-mix(in srgb, var(--bh-dept-release) 14%, var(--bh-bg-surface))',
                                    }
                                  : undefined
                              }
                            >
                              <FileCode2 className="h-3 w-3 shrink-0" />
                              {changesetPreview.filename}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {snippetTab === 'changeset' &&
                              releaseCards.length > 1 && (
                                <select
                                  aria-label={`Select card for ${release.version} changeset snippet`}
                                  value={selectedCard?.id ?? ''}
                                  onChange={(e) =>
                                    setSelectedCardByReleaseId((prev) => ({
                                      ...prev,
                                      [release.id]: e.target.value,
                                    }))
                                  }
                                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[var(--bh-text-primary)]"
                                >
                                  {releaseCards.map((card) => (
                                    <option key={card.id} value={card.id}>
                                      {card.id}
                                    </option>
                                  ))}
                                </select>
                              )}

                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyText(
                                  `${release.id}:${snippetTab}`,
                                  snippetTab === 'release-please'
                                    ? releasePleaseConfig
                                    : changesetPreview.content,
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                            >
                              {copiedKey === `${release.id}:${snippetTab}` ? (
                                <>
                                  <Check
                                    className="h-3 w-3 shrink-0"
                                    style={{ color: 'var(--bh-state-todo)' }}
                                  />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <ClipboardCopy className="h-3 w-3 shrink-0" />
                                  Copy Snippet
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <pre
                          className="max-h-[340px] overflow-auto whitespace-pre-wrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-3 text-xs leading-relaxed text-[var(--bh-text-secondary)] [overflow-wrap:anywhere]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {snippetTab === 'release-please'
                            ? releasePleaseConfig
                            : changesetPreview.content}
                        </pre>
                      </div>
                    </div>
                  </div>

                  <footer
                    className="border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-2.5 text-xs"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {isShipped ? (
                      <div className="flex flex-col gap-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className="inline-flex flex-wrap items-center gap-1.5"
                            style={{ color: 'var(--bh-state-todo)' }}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Shipped as {release.tag_name ?? `v${release.version}`} ·
                              confirmed by {release.confirmed_by ?? 'local-operator'}{' '}
                              at {formatShortTimestamp(release.confirmed_at)}
                            </span>
                          </span>
                          <span
                            className="inline-flex items-center gap-1 text-[var(--bh-text-muted)]"
                            style={{ fontSize: 'var(--bh-text-meta)' }}
                          >
                            <Lock className="h-3 w-3 shrink-0" />
                            Release Locked
                          </span>
                        </div>

                        {executionResults && executionResults.length > 0 && (
                          <div
                            role="region"
                            aria-label={`Release execution results for ${release.version}`}
                            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2.5"
                          >
                            <div
                              className="mb-1.5 font-semibold uppercase tracking-wider text-[var(--bh-text-secondary)]"
                              style={{ fontSize: 'var(--bh-text-meta)' }}
                            >
                              Execution Results
                            </div>
                            <ul
                              className="space-y-1"
                              style={{ fontSize: 'var(--bh-text-meta)' }}
                            >
                              {executionResults.map((item) => (
                                <li
                                  key={item.step}
                                  className="flex flex-wrap items-center gap-2"
                                >
                                  <span
                                    className="rounded border px-1.5 py-0.5 uppercase"
                                    style={{
                                      borderColor:
                                        item.status === 'ok'
                                          ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                                          : item.status === 'failed'
                                            ? 'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))'
                                            : 'var(--bh-border-hairline)',
                                      backgroundColor:
                                        item.status === 'ok'
                                          ? 'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))'
                                          : item.status === 'failed'
                                            ? 'var(--bh-priority-p0-bg)'
                                            : 'var(--bh-bg-elevated)',
                                      color:
                                        item.status === 'ok'
                                          ? 'var(--bh-state-todo)'
                                          : item.status === 'failed'
                                            ? 'var(--bh-state-blocked)'
                                            : 'var(--bh-text-muted)',
                                    }}
                                  >
                                    {item.status}
                                  </span>
                                  <span className="font-semibold text-[var(--bh-text-primary)]">
                                    {item.step}
                                  </span>
                                  <span className="text-[var(--bh-text-secondary)] [overflow-wrap:break-word]">
                                    {item.detail}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3">
                        <div
                          role="region"
                          aria-label={`What Ship Executes for ${release.version}`}
                          className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className="font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                              style={{ fontSize: 'var(--bh-text-meta)' }}
                            >
                              What Ship Executes
                            </span>
                            <button
                              type="button"
                              disabled={isMutating || isDryRunLoading}
                              onClick={() => void handlePreviewDryRun(release)}
                              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-50"
                              style={{ fontSize: 'var(--bh-text-meta)' }}
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${isDryRunLoading ? 'animate-spin' : ''}`}
                              />
                              {isDryRunLoading ? 'Previewing…' : 'Preview Dry-Run'}
                            </button>
                          </div>

                          <div
                            className="mt-2 grid gap-1.5 sm:grid-cols-2"
                            style={{ fontSize: 'var(--bh-text-meta)' }}
                          >
                            <label
                              className="flex items-center gap-2 rounded border px-2 py-1.5 sm:col-span-2"
                              style={{
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 35%, var(--bh-border-hairline))',
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 10%, var(--bh-bg-surface))',
                                color: 'var(--bh-state-todo)',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked
                                disabled
                                aria-label="Lock milestone in Bates ledger"
                                className="accent-[var(--bh-state-todo)]"
                              />
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>
                                Lock milestone in Bates ledger (SQLite + SSE
                                + Bayer dither)
                              </span>
                            </label>

                            <label className="flex cursor-pointer items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]">
                              <input
                                type="checkbox"
                                checked={selectedActions.write_changelog}
                                onChange={(e) =>
                                  updateReleaseAction(
                                    release.id,
                                    'write_changelog',
                                    e.target.checked,
                                  )
                                }
                                className="accent-[var(--bh-state-todo)]"
                              />
                              <span>Update CHANGELOG.md</span>
                            </label>

                            <label className="flex cursor-pointer items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]">
                              <input
                                type="checkbox"
                                checked={selectedActions.bump_package_version}
                                onChange={(e) =>
                                  updateReleaseAction(
                                    release.id,
                                    'bump_package_version',
                                    e.target.checked,
                                  )
                                }
                                className="accent-[var(--bh-state-todo)]"
                              />
                              <span>Bump package.json version</span>
                            </label>

                            <label className="flex cursor-pointer items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]">
                              <input
                                type="checkbox"
                                checked={selectedActions.create_git_tag}
                                onChange={(e) =>
                                  updateReleaseAction(
                                    release.id,
                                    'create_git_tag',
                                    e.target.checked,
                                  )
                                }
                                className="accent-[var(--bh-state-todo)]"
                              />
                              <span>
                                Commit &amp; create annotated Git tag ({tagDraft})
                              </span>
                            </label>

                            <label className="flex cursor-pointer items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]">
                              <input
                                type="checkbox"
                                checked={selectedActions.publish_github_release}
                                onChange={(e) =>
                                  updateReleaseAction(
                                    release.id,
                                    'publish_github_release',
                                    e.target.checked,
                                  )
                                }
                                className="accent-[var(--bh-state-todo)]"
                              />
                              <span>
                                Publish GitHub Release (gh release create)
                              </span>
                            </label>
                          </div>

                          {dryRunPlan && (
                            <div
                              role="region"
                              aria-label={`Dry-run preview for ${release.version}`}
                              className="mt-2.5 space-y-2 rounded border bg-[var(--bh-bg-surface)] p-2.5"
                              style={{
                                fontSize: 'var(--bh-text-meta)',
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-doing) 40%, var(--bh-border-hairline))',
                              }}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="rounded border px-1.5 py-0.5 uppercase"
                                  style={{
                                    borderColor: dryRunPlan.git_clean
                                      ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                                      : 'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
                                    backgroundColor: dryRunPlan.git_clean
                                      ? 'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))'
                                      : 'var(--bh-priority-p0-bg)',
                                    color: dryRunPlan.git_clean
                                      ? 'var(--bh-state-todo)'
                                      : 'var(--bh-state-blocked)',
                                  }}
                                >
                                  {dryRunPlan.git_clean
                                    ? 'git clean'
                                    : 'git dirty'}
                                </span>
                                <span className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                                  <span>
                                    package.json:{' '}
                                    {dryRunPlan.current_package_version ?? 'unset'}
                                  </span>
                                  <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>{dryRunPlan.next_package_version}</span>
                                </span>
                                <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                                  tag: {dryRunPlan.tag_name} (
                                  {dryRunPlan.tag_exists ? 'exists' : 'new'})
                                </span>
                                <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                                  {dryRunPlan.changelog_already_present
                                    ? 'CHANGELOG entry present'
                                    : 'CHANGELOG will prepend'}
                                </span>
                              </div>

                              <ul className="space-y-1">
                                {dryRunPlan.steps.map((step) => (
                                  <li
                                    key={step.id}
                                    className="flex flex-wrap items-center gap-2"
                                  >
                                    <span
                                      className="rounded border px-1 py-0.5 uppercase"
                                      style={{
                                        borderColor:
                                          step.status === 'ready'
                                            ? 'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))'
                                            : step.status === 'blocked'
                                              ? 'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))'
                                              : 'var(--bh-border-hairline)',
                                        color:
                                          step.status === 'ready'
                                            ? 'var(--bh-state-todo)'
                                            : step.status === 'blocked'
                                              ? 'var(--bh-state-blocked)'
                                              : 'var(--bh-text-muted)',
                                      }}
                                    >
                                      {step.status}
                                    </span>
                                    <span className="font-medium text-[var(--bh-text-primary)]">
                                      {step.label}
                                    </span>
                                    <span className="text-[var(--bh-text-muted)] [overflow-wrap:break-word]">
                                      — {step.detail}
                                    </span>
                                  </li>
                                ))}
                              </ul>

                              <div>
                                <div className="mb-1 uppercase tracking-wider text-[var(--bh-text-muted)]">
                                  CHANGELOG.md Entry Preview
                                </div>
                                <div className="max-h-[340px] overflow-auto rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2.5 [overflow-wrap:anywhere]">
                                  <MarkdownView
                                    content={dryRunPlan.changelog_entry}
                                    compact
                                  />
                                </div>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className="inline-flex items-center gap-1.5 text-[var(--bh-text-muted)]"
                            style={{ fontSize: 'var(--bh-text-meta)' }}
                          >
                            <Lock
                              className="h-3 w-3 shrink-0"
                              style={{ color: 'var(--bh-state-review)' }}
                            />
                            Human Operator Gate: agents may propose bumps; only
                            an operator may confirm &amp; ship.
                          </span>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => void handleProposeBump(release)}
                              className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                              style={{
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-doing) 45%, var(--bh-border-hairline))',
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-state-doing) 14%, var(--bh-bg-surface))',
                                color: 'var(--bh-state-doing)',
                              }}
                            >
                              <GitPullRequestArrow className="h-3.5 w-3.5 shrink-0" />
                              {isMutating ? 'Working…' : 'Propose Bump'}
                            </button>

                            <button
                              type="button"
                              disabled={isMutating}
                              onClick={() => openShipGate(release)}
                              aria-expanded={isConfirming}
                              className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                              style={{
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))',
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-state-todo) 14%, var(--bh-bg-surface))',
                                color: 'var(--bh-state-todo)',
                              }}
                            >
                              <Rocket className="h-3.5 w-3.5 shrink-0" />
                              Confirm &amp; Ship Release
                            </button>
                          </div>
                        </div>

                        {isConfirming && (
                          <div
                            role="region"
                            aria-label={`Human confirmation gate for ${release.version}`}
                            className="rounded border bg-[var(--bh-bg-canvas)] p-3"
                            style={{
                              borderColor:
                                'color-mix(in srgb, var(--bh-state-review) 48%, var(--bh-border-hairline))',
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase"
                                style={{ color: 'var(--bh-state-review)' }}
                              >
                                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                                Operator Ship Confirmation — {release.version}
                              </span>
                              <span
                                className="text-[var(--bh-text-muted)] tabular-nums"
                                style={{ fontSize: 'var(--bh-text-meta)' }}
                              >
                                {progress.done}/{progress.total} cards done ·{' '}
                                {unverifiedCount} unverified
                              </span>
                            </div>

                            <div className="mt-2.5 flex flex-wrap items-end gap-3">
                              <label
                                className="flex flex-col gap-1 text-[var(--bh-text-secondary)]"
                                style={{ fontSize: 'var(--bh-text-meta)' }}
                              >
                                <span>Git Tag Name</span>
                                <input
                                  type="text"
                                  value={tagDraft}
                                  onChange={(e) =>
                                    setTagDraftByReleaseId((prev) => ({
                                      ...prev,
                                      [release.id]: e.target.value,
                                    }))
                                  }
                                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)]"
                                />
                              </label>

                              {(bearerToken?.trim() ?? '').length === 0 && (
                                <label
                                  className="flex min-w-[220px] flex-1 flex-col gap-1 text-[var(--bh-text-secondary)]"
                                  style={{ fontSize: 'var(--bh-text-meta)' }}
                                >
                                  <span>
                                    Operator Bearer Token (required in live API
                                    mode)
                                  </span>
                                  <input
                                    type="password"
                                    placeholder="Paste server Bearer token…"
                                    value={operatorTokenOverride}
                                    onChange={(e) =>
                                      setOperatorTokenOverride(e.target.value)
                                    }
                                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)]"
                                  />
                                </label>
                              )}

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={isMutating}
                                  onClick={() =>
                                    void handleConfirmAndShip(release)
                                  }
                                  className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] px-3 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5 shrink-0" />
                                  Authorize &amp; Ship
                                </button>
                                <button
                                  type="button"
                                  disabled={isMutating}
                                  onClick={() => setConfirmingReleaseId(null)}
                                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </footer>
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
