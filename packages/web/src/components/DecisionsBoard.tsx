import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStaggerIn } from './motion.js';
import type {
  ActorContext,
  Decision,
  DecisionScope,
} from '@bates/core';
import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  FileWarning,
  GitCompare,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  User,
} from 'lucide-react';
import {
  INSTRUCTION_COMPRESSION_STYLES,
  buildProjectScopedUrl,
  fetchPolicyPreview,
  type DecisionsPayload,
  type InstructionCompressionStyle,
  type PolicyCompressionComparison,
  type PolicyCompressionTelemetry,
  type PolicyPreviewPayload,
} from '../api/client.js';
import { DitherTransition, useCelebrationKeys } from './DitherTransition.js';
import type { CelebrationTarget } from './dither-engine.js';
import {
  countPendingDecisions,
  getPendingDecisions,
} from './GovernanceBanner.js';
import { MarkdownView } from './MarkdownView.js';

export const DEFAULT_CODEX_BUDGET_BYTES = 32 * 1024;
export const CODEX_BUDGET_WARNING_PERCENT = 85;
export const CODEX_BUDGET_EXCEEDED_PERCENT = 100;

export const DECISION_COLUMNS = [
  'proposed',
  'conflict',
  'active',
  'drift',
] as const;

export type DecisionColumn = (typeof DECISION_COLUMNS)[number];
export type BudgetSeverity = 'nominal' | 'warning' | 'exceeded';

export interface DecisionColumnBuckets {
  proposed: Decision[];
  conflict: Decision[];
  active: Decision[];
  drift: Decision[];
}

export interface CodexBudgetMetrics {
  bytesUsed: number;
  budgetBytes: number;
  remainingBytes: number;
  percentUsed: number;
  barPercent: number;
  severity: BudgetSeverity;
  formattedUsed: string;
  formattedBudget: string;
}

export interface DecisionsBoardProps {
  apiBaseUrl?: string | undefined;
  bearerToken?: string | undefined;
  projectId?: string | null | undefined;
  rgbFringe?: boolean | undefined;
  initialDecisions?: ReadonlyArray<Decision> | undefined;
  initialBytesUsed?: number | undefined;
  initialCompression?: PolicyCompressionTelemetry | undefined;
  initialPreviewOpen?: boolean | undefined;
  budgetBytes?: number | undefined;
  onDecisionUpdated?: ((decision: Decision) => void) | undefined;
  refreshTrigger?: number | undefined;
}

const STYLE_LABELS: Readonly<Record<InstructionCompressionStyle, string>> = {
  off: 'Off',
  caveman: 'Caveman',
  ponytail: 'Ponytail',
  both: 'Both',
};

const OFFLINE_STYLE_DIRECTIVES: Readonly<Record<InstructionCompressionStyle, string[]>> = {
  off: [],
  caveman: [
    'Terse caveman style: answer first, drop filler/articles, keep code/paths/negations exact.',
  ],
  ponytail: [
    'Ponytail rule: smallest complete diff, reuse existing helpers, no speculative wrappers, end with skipped items + risks.',
  ],
  both: [
    'Terse caveman style: answer first, drop filler/articles, keep code/paths/negations exact.',
    'Ponytail rule: smallest complete diff, reuse existing helpers, no speculative wrappers, end with skipped items + risks.',
  ],
};

const DEFAULT_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

const SCOPE_ORDER: Readonly<Record<DecisionScope, number>> = {
  global: 0,
  repo: 1,
  department: 2,
  model: 3,
};

const SCOPE_HEADINGS: Readonly<Record<DecisionScope, string>> = {
  global: 'Global Policy',
  repo: 'Repository Rules',
  department: 'Department Rules',
  model: 'Model Rules',
};

const COLUMN_META: Readonly<
  Record<DecisionColumn, { title: string; subtitle: string; accent: string }>
> = {
  proposed: {
    title: 'Proposed',
    subtitle: 'Awaiting manual approval',
    accent: 'var(--bh-state-doing)',
  },
  conflict: {
    title: 'Conflict',
    subtitle: 'Blocked by active contradiction',
    accent: 'var(--bh-state-blocked)',
  },
  active: {
    title: 'Active',
    subtitle: 'Compiled into AGENTS.md',
    accent: 'var(--bh-state-todo)',
  },
  drift: {
    title: 'Drift',
    subtitle: 'On-disk hash mismatch',
    accent: 'var(--bh-state-review)',
  },
};

const BYTE_FORMATTER = new Intl.NumberFormat('en-US');

/**
 * Partition decisions into the four governance lanes:
 * Proposed, Conflict, Active, and Drift (`policy_drift`).
 * Retired decisions are excluded from active governance lanes.
 */
export function partitionDecisionColumns(
  decisions: ReadonlyArray<Decision>,
): DecisionColumnBuckets {
  const buckets: DecisionColumnBuckets = {
    proposed: [],
    conflict: [],
    active: [],
    drift: [],
  };

  for (const decision of decisions) {
    if (decision.status === 'retired') {
      continue;
    }
    if (decision.status === 'conflict') {
      buckets.conflict.push(decision);
      continue;
    }
    if (decision.rule_kind === 'policy_drift') {
      buckets.drift.push(decision);
      continue;
    }
    if (decision.status === 'active') {
      buckets.active.push(decision);
      continue;
    }
    if (decision.status === 'proposed') {
      buckets.proposed.push(decision);
    }
  }

  return buckets;
}

/**
 * Compute Codex instruction byte budget utilization and amber/coral warning thresholds.
 * Turns `warning` (amber) above 85% and `exceeded` (coral) above 100%.
 */
export function computeCodexBudgetMetrics(
  bytesUsed: number,
  budgetBytes: number = DEFAULT_CODEX_BUDGET_BYTES,
): CodexBudgetMetrics {
  const safeBudget =
    Number.isFinite(budgetBytes) && budgetBytes > 0
      ? Math.floor(budgetBytes)
      : DEFAULT_CODEX_BUDGET_BYTES;
  const safeUsed =
    Number.isFinite(bytesUsed) && bytesUsed >= 0 ? Math.floor(bytesUsed) : 0;

  const percentUsed = (safeUsed / safeBudget) * 100;
  const barPercent = Math.min(100, Math.max(0, percentUsed));
  const remainingBytes = safeBudget - safeUsed;

  let severity: BudgetSeverity = 'nominal';
  if (percentUsed > CODEX_BUDGET_EXCEEDED_PERCENT) {
    severity = 'exceeded';
  } else if (percentUsed > CODEX_BUDGET_WARNING_PERCENT) {
    severity = 'warning';
  }

  return {
    bytesUsed: safeUsed,
    budgetBytes: safeBudget,
    remainingBytes,
    percentUsed,
    barPercent,
    severity,
    formattedUsed: `${BYTE_FORMATTER.format(safeUsed)} B`,
    formattedBudget: `${BYTE_FORMATTER.format(safeBudget)} B`,
  };
}

/**
 * Return true when a non-retired decision's `review_after` timestamp has elapsed.
 */
export function isDecisionStale(
  decision: Decision,
  nowMs: number = Date.now(),
): boolean {
  if (decision.status === 'retired' || decision.review_after === null) {
    return false;
  }
  const reviewAfterMs = Date.parse(decision.review_after);
  if (Number.isNaN(reviewAfterMs)) {
    return false;
  }
  return reviewAfterMs <= nowMs;
}

/**
 * Format a deterministic canonical rule statement string for display and inspection.
 */
export function formatRuleStatement(decision: Decision): string {
  const scopeLabel =
    decision.scope_target !== null && decision.scope_target.trim().length > 0
      ? `${decision.scope}:${decision.scope_target.trim()}`
      : decision.scope;

  return `[${scopeLabel}] ${decision.rule_kind} ${decision.rule_key} = ${decision.rule_value}`;
}

function collapseInlineText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\s+/g, ' ').trim();
}

function isContiguousCodeToken(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 20 && !/\s/.test(trimmed);
}

function textsEffectivelyDuplicate(a: string, b: string): boolean {
  const normA = collapseInlineText(a).toLowerCase();
  const normB = collapseInlineText(b).toLowerCase();
  if (normA.length === 0 || normB.length === 0) {
    return false;
  }
  if (normA === normB) {
    return true;
  }
  const stripTrailingEllipsis = (s: string) =>
    s.endsWith('...')
      ? s.slice(0, -3).trimEnd()
      : s.endsWith('…')
        ? s.slice(0, -1).trimEnd()
        : null;
  const prefixA = stripTrailingEllipsis(normA);
  if (prefixA !== null && prefixA.length >= 24 && normB.startsWith(prefixA)) {
    return true;
  }
  const prefixB = stripTrailingEllipsis(normB);
  if (prefixB !== null && prefixB.length >= 24 && normA.startsWith(prefixB)) {
    return true;
  }
  return false;
}

function formatRawRuleYaml(decision: Decision): string {
  const lines = [
    `scope: ${decision.scope}${decision.scope_target ? `:${decision.scope_target}` : ''}`,
    `rule_kind: ${decision.rule_kind}`,
    `rule_key: ${decision.rule_key}`,
    `rule_value: ${JSON.stringify(decision.rule_value)}`,
  ];
  if (decision.source_hash) {
    lines.push(`source_hash: ${decision.source_hash}`);
  }
  return lines.join('\n');
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatAgentsPreviewBullet(decision: Decision): string {
  const title = collapseInlineText(decision.title);
  const kind = collapseInlineText(decision.rule_kind);
  const key = collapseInlineText(decision.rule_key);
  const value = collapseInlineText(decision.rule_value);
  const target =
    decision.scope_target !== null && decision.scope_target.length > 0
      ? ` [${collapseInlineText(decision.scope_target)}]`
      : '';
  const normalizedRationale = collapseInlineText(decision.rationale);
  const clippedRationale =
    normalizedRationale.length > 120
      ? `${normalizedRationale.slice(0, 117).trimEnd()}... ([details](docs/decisions/${decision.id}.md))`
      : normalizedRationale;
  const suffix = clippedRationale.length > 0 ? `: ${clippedRationale}` : '';

  return `- **${title}**${target} (\`${kind}\` \`${key}\` = \`${value}\`)${suffix}`;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function estimateOfflineTokens(bytes: number): number {
  return bytes === 0 ? 0 : Math.ceil(bytes / 4);
}

function resolveOfflineCompressionStyle(
  decisions: ReadonlyArray<Decision>,
): InstructionCompressionStyle {
  for (const d of decisions) {
    if (d.status !== 'active') continue;
    const key = d.rule_key.trim().toLowerCase();
    if (key !== 'bates:instruction_style' && key !== 'instruction_style') continue;
    const val = d.rule_value.trim().toLowerCase();
    if ((INSTRUCTION_COMPRESSION_STYLES as readonly string[]).includes(val)) {
      return val as InstructionCompressionStyle;
    }
  }
  return 'both';
}

function applyOfflinePreviewStyle(
  rawMarkdown: string,
  style: InstructionCompressionStyle,
  budgetBytes: number,
): { comparison: PolicyCompressionComparison; markdown: string } {
  const rawBytes = utf8ByteLength(rawMarkdown);
  const estimatedRawTokens = estimateOfflineTokens(rawBytes);

  if (style === 'off') {
    return {
      markdown: rawMarkdown,
      comparison: {
        style,
        rawBytes,
        compressedBytes: rawBytes,
        savedBytes: 0,
        estimatedRawTokens,
        estimatedCompressedTokens: estimatedRawTokens,
        savedTokens: 0,
        savingsPercent: 0,
        bytesUsed: rawBytes,
        budgetBytes,
        overBudget: rawBytes > budgetBytes,
      },
    };
  }

  let body = rawMarkdown;
  if (style === 'ponytail' || style === 'both') {
    body = body
      .replace(
        /,?\s*\b(?:if needed in the future|for future extensibility|for future use|just in case|where appropriate|if applicable)\b,?/gi,
        '',
      )
      .replace(/\b(?:as a best practice|to be extra safe|for clarity and maintainability),?\s*/gi, '')
      .replace(/\b(?:feel free to|it is recommended that you|it is recommended to|it is best to|you may want to)\s+/gi, '');
  }
  if (style === 'caveman' || style === 'both') {
    body = body
      .replace(/\bin order to\b/gi, 'to')
      .replace(/\bprior to\b/gi, 'before')
      .replace(/\bmake sure (?:that|to)\b/gi, 'ensure')
      .replace(/\bas well as\b/gi, 'and')
      .replace(/\b(?:please note that|it is important to|you should|please)\s+/gi, '')
      .replace(/\b(?:the|an)\s+(?=[A-Za-z`"'_*])/gi, '');
  }
  body = body.replace(/([^\n])[ \t]{2,}/g, '$1 ').trimEnd();
  const directives = OFFLINE_STYLE_DIRECTIVES[style]
    .filter((line) => !body.includes(line))
    .map((line) => `- ${line}`);
  const markdown = directives.length > 0 ? `${body}\n${directives.join('\n')}\n` : `${body}\n`;

  const compressedBytes = utf8ByteLength(markdown);
  const estimatedCompressedTokens = estimateOfflineTokens(compressedBytes);
  const savedBytes = rawBytes - compressedBytes;
  const savedTokens = estimatedRawTokens - estimatedCompressedTokens;
  const savingsPercent =
    rawBytes > 0 ? Number(((savedBytes / rawBytes) * 100).toFixed(2)) : 0;

  return {
    markdown,
    comparison: {
      style,
      rawBytes,
      compressedBytes,
      savedBytes,
      estimatedRawTokens,
      estimatedCompressedTokens,
      savedTokens,
      savingsPercent,
      bytesUsed: compressedBytes,
      budgetBytes,
      overBudget: compressedBytes > budgetBytes,
    },
  };
}

function compileAgentsMarkdownPreview(
  decisions: ReadonlyArray<Decision>,
  budgetBytes: number = DEFAULT_CODEX_BUDGET_BYTES,
): {
  telemetry: PolicyCompressionTelemetry;
  markdownByStyle: Record<InstructionCompressionStyle, string>;
} {
  const active = decisions
    .filter((d) => d.status === 'active')
    .sort((a, b) => {
      const scopeDiff = SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope];
      if (scopeDiff !== 0) return scopeDiff;
      const targetDiff = compareStrings(a.scope_target ?? '', b.scope_target ?? '');
      if (targetDiff !== 0) return targetDiff;
      const keyDiff = compareStrings(a.rule_key, b.rule_key);
      if (keyDiff !== 0) return keyDiff;
      return compareStrings(a.id, b.id);
    });

  const lines: string[] = [
    '<!-- bates:generated preview -->',
    '> Generated by Bates Policy Compiler; edit via Decisions board.',
    '',
    '# AGENTS.md',
    '',
  ];

  if (active.length === 0) {
    lines.push('_No active policy decisions._');
  } else {
    const scopes: ReadonlyArray<DecisionScope> = ['global', 'repo', 'department', 'model'];
    for (const scope of scopes) {
      const group = active.filter((d) => d.scope === scope);
      if (group.length === 0) continue;
      lines.push(`## ${SCOPE_HEADINGS[scope]}`, '');
      for (const decision of group) {
        lines.push(formatAgentsPreviewBullet(decision));
      }
      lines.push('');
    }
  }

  const rawMarkdown = `${lines.join('\n').trimEnd()}\n`;
  const activeStyle = resolveOfflineCompressionStyle(active);
  const entries = INSTRUCTION_COMPRESSION_STYLES.map((style) =>
    applyOfflinePreviewStyle(rawMarkdown, style, budgetBytes),
  );
  const markdownByStyle = {
    off: entries[0]!.markdown,
    caveman: entries[1]!.markdown,
    ponytail: entries[2]!.markdown,
    both: entries[3]!.markdown,
  };
  const comparisons = entries.map((entry) => entry.comparison);
  const activeMetrics =
    comparisons.find((c) => c.style === activeStyle) ?? comparisons[0]!;

  return {
    telemetry: {
      style: activeStyle,
      rawBytes: activeMetrics.rawBytes,
      compressedBytes: activeMetrics.compressedBytes,
      savedBytes: activeMetrics.savedBytes,
      estimatedRawTokens: activeMetrics.estimatedRawTokens,
      estimatedCompressedTokens: activeMetrics.estimatedCompressedTokens,
      savedTokens: activeMetrics.savedTokens,
      savingsPercent: activeMetrics.savingsPercent,
      comparisons,
    },
    markdownByStyle,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCompressionStyle(value: unknown): value is InstructionCompressionStyle {
  return (
    typeof value === 'string' &&
    (INSTRUCTION_COMPRESSION_STYLES as readonly string[]).includes(value)
  );
}

function parseCompressionComparison(raw: unknown): PolicyCompressionComparison | null {
  if (!isRecord(raw) || !isCompressionStyle(raw.style)) {
    return null;
  }
  if (
    typeof raw.rawBytes !== 'number' ||
    typeof raw.compressedBytes !== 'number' ||
    typeof raw.savedBytes !== 'number' ||
    typeof raw.estimatedRawTokens !== 'number' ||
    typeof raw.estimatedCompressedTokens !== 'number' ||
    typeof raw.savedTokens !== 'number' ||
    typeof raw.savingsPercent !== 'number' ||
    typeof raw.bytesUsed !== 'number' ||
    typeof raw.budgetBytes !== 'number' ||
    typeof raw.overBudget !== 'boolean'
  ) {
    return null;
  }
  return {
    style: raw.style,
    rawBytes: raw.rawBytes,
    compressedBytes: raw.compressedBytes,
    savedBytes: raw.savedBytes,
    estimatedRawTokens: raw.estimatedRawTokens,
    estimatedCompressedTokens: raw.estimatedCompressedTokens,
    savedTokens: raw.savedTokens,
    savingsPercent: raw.savingsPercent,
    bytesUsed: raw.bytesUsed,
    budgetBytes: raw.budgetBytes,
    overBudget: raw.overBudget,
  };
}

function parseCompressionTelemetry(raw: unknown): PolicyCompressionTelemetry | undefined {
  if (!isRecord(raw) || !isCompressionStyle(raw.style) || !Array.isArray(raw.comparisons)) {
    return undefined;
  }
  if (
    typeof raw.rawBytes !== 'number' ||
    typeof raw.compressedBytes !== 'number' ||
    typeof raw.savedBytes !== 'number' ||
    typeof raw.estimatedRawTokens !== 'number' ||
    typeof raw.estimatedCompressedTokens !== 'number' ||
    typeof raw.savedTokens !== 'number' ||
    typeof raw.savingsPercent !== 'number'
  ) {
    return undefined;
  }
  const comparisons = raw.comparisons
    .map(parseCompressionComparison)
    .filter((item): item is PolicyCompressionComparison => item !== null);
  return {
    style: raw.style,
    rawBytes: raw.rawBytes,
    compressedBytes: raw.compressedBytes,
    savedBytes: raw.savedBytes,
    estimatedRawTokens: raw.estimatedRawTokens,
    estimatedCompressedTokens: raw.estimatedCompressedTokens,
    savedTokens: raw.savedTokens,
    savingsPercent: raw.savingsPercent,
    comparisons,
  };
}

function isDecisionRecord(value: unknown): value is Decision {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.scope === 'string' &&
    typeof value.rule_kind === 'string' &&
    typeof value.rule_key === 'string' &&
    typeof value.rule_value === 'string' &&
    typeof value.status === 'string' &&
    typeof value.version === 'number'
  );
}

function parseDecisionsListResponse(raw: unknown): DecisionsPayload | null {
  if (!isRecord(raw) || !Array.isArray(raw.decisions)) {
    return null;
  }
  const decisions = raw.decisions.filter(isDecisionRecord);
  return {
    decisions,
    compiled_preview_bytes:
      typeof raw.compiled_preview_bytes === 'number'
        ? raw.compiled_preview_bytes
        : undefined,
    budget_bytes:
      typeof raw.budget_bytes === 'number' ? raw.budget_bytes : undefined,
    compression: parseCompressionTelemetry(raw.compression),
  };
}

function parseApiErrorMessage(raw: unknown): string | null {
  if (!isRecord(raw) || !isRecord(raw.error)) {
    return null;
  }
  return typeof raw.error.message === 'string' ? raw.error.message : null;
}

function parseMutationDecision(raw: unknown): Decision | null {
  if (!isRecord(raw) || !isDecisionRecord(raw.decision)) {
    return null;
  }
  return raw.decision;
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

function formatShortDate(iso: string | null): string {
  if (!iso) return 'none';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toISOString().slice(0, 10);
}

function truncateHash(hash: string | null | undefined): string {
  if (!hash) return 'unknown';
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function createDemoDecisions(nowMs: number = Date.now()): Decision[] {
  const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

  return [
    {
      id: 'dec_require_tests',
      title: 'Require passing test receipt before Done',
      rationale:
        'All cards moving into Done must carry a receipt with test_exit_code === 0.',
      scope: 'global',
      scope_target: null,
      rule_kind: 'require',
      rule_key: 'tests-before-done',
      rule_value: 'true',
      status: 'active',
      conflicts_with_id: null,
      review_after: iso(86_400_000 * 30),
      source_hash: null,
      proposed_by_actor_type: 'user',
      proposed_by_actor_id: 'local-operator',
      approved_by: 'local-operator',
      approved_at: iso(-86_400_000 * 6),
      version: 2,
      created_at: iso(-86_400_000 * 7),
      updated_at: iso(-86_400_000 * 6),
    },
    {
      id: 'dec_prefer_cheap_models',
      title: 'Default Core workers to cheap model tier',
      rationale:
        'Keep high-volume Core implementation tasks on Flash-tier models unless escalated.',
      scope: 'department',
      scope_target: 'core',
      rule_kind: 'allow',
      rule_key: 'preferred_tier',
      rule_value: 'cheap',
      status: 'active',
      conflicts_with_id: null,
      review_after: iso(-86_400_000 * 2),
      source_hash: null,
      proposed_by_actor_type: 'user',
      proposed_by_actor_id: 'local-operator',
      approved_by: 'local-operator',
      approved_at: iso(-86_400_000 * 14),
      version: 1,
      created_at: iso(-86_400_000 * 15),
      updated_at: iso(-86_400_000 * 14),
    },
    {
      id: 'dec_typecheck_gate',
      title: 'Enforce strict typecheck before review handoff',
      rationale:
        'Run tsc -p tsconfig.typecheck.json --noEmit on every worktree prior to request_review.',
      scope: 'repo',
      scope_target: 'bates',
      rule_kind: 'require',
      rule_key: 'typecheck-before-review',
      rule_value: 'true',
      status: 'proposed',
      conflicts_with_id: null,
      review_after: iso(86_400_000 * 21),
      source_hash: null,
      proposed_by_actor_type: 'agent',
      proposed_by_actor_id: 'claude-sonnet-4',
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: iso(-3_600_000 * 4),
      updated_at: iso(-3_600_000 * 4),
    },
    {
      id: 'dec_worktree_cap',
      title: 'Cap concurrent isolated worktrees per host',
      rationale:
        'Limit parallel worktrees to 6 to keep disk churn and Vite/SQLite builds responsive.',
      scope: 'global',
      scope_target: null,
      rule_kind: 'budget',
      rule_key: 'max-worktrees',
      rule_value: '6',
      status: 'proposed',
      conflicts_with_id: null,
      review_after: null,
      source_hash: null,
      proposed_by_actor_type: 'user',
      proposed_by_actor_id: 'local-operator',
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: iso(-3_600_000 * 2),
      updated_at: iso(-3_600_000 * 2),
    },
    {
      id: 'dec_core_neon_override',
      title: 'Switch Core workers to Neon tier by default',
      rationale:
        'Agent proposed upgrading all Core implementation cards to Neon tier.',
      scope: 'department',
      scope_target: 'core',
      rule_kind: 'allow',
      rule_key: 'preferred_tier',
      rule_value: 'neon',
      status: 'conflict',
      conflicts_with_id: 'dec_prefer_cheap_models',
      review_after: null,
      source_hash: null,
      proposed_by_actor_type: 'agent',
      proposed_by_actor_id: 'codex-o4-mini',
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: iso(-1_800_000),
      updated_at: iso(-1_800_000),
    },
    {
      id: 'dec_drift_agents_md',
      title: 'Policy drift detected: AGENTS.md',
      rationale:
        'On-disk AGENTS.md was hand-edited outside Bates. Preserved disk contents; reconcile via Decisions board.',
      scope: 'global',
      scope_target: null,
      rule_kind: 'policy_drift',
      rule_key: 'drift:AGENTS.md',
      rule_value:
        '9c4e1a8f7b204d65e1098a3c4f7d22b1e0a8c7d5f4b3a2910e6d5c4b3a2f1e09',
      status: 'proposed',
      conflicts_with_id: null,
      review_after: null,
      source_hash:
        '9c4e1a8f7b204d65e1098a3c4f7d22b1e0a8c7d5f4b3a2910e6d5c4b3a2f1e09',
      proposed_by_actor_type: 'system',
      proposed_by_actor_id: 'policy-reconciler',
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: iso(-900_000),
      updated_at: iso(-900_000),
    },
  ];
}

/**
 * Identify decisions that newly arrived or newly entered a pending (`proposed` / `conflict`)
 * state between two board snapshots, preserving `next` order.
 */
export function detectNewlyArrivedDecisionIds(
  previous: ReadonlyArray<Decision>,
  next: ReadonlyArray<Decision>,
): string[] {
  const prevById = new Map<string, Decision>(previous.map((d) => [d.id, d]));
  const arrived: string[] = [];

  for (const decision of next) {
    const prev = prevById.get(decision.id);
    if (prev === undefined) {
      arrived.push(decision.id);
      continue;
    }
    const becamePending =
      prev.status !== decision.status &&
      (decision.status === 'proposed' || decision.status === 'conflict');
    if (becamePending) {
      arrived.push(decision.id);
    }
  }

  return arrived;
}

function getSeverityColors(severity: BudgetSeverity): {
  stroke: string;
  bg: string;
  border: string;
} {
  if (severity === 'exceeded') {
    return {
      stroke: 'var(--bh-state-blocked)',
      bg: 'color-mix(in srgb, var(--bh-state-blocked) 14%, var(--bh-bg-surface))',
      border: 'color-mix(in srgb, var(--bh-state-blocked) 48%, var(--bh-border-hairline))',
    };
  }
  if (severity === 'warning') {
    return {
      stroke: 'var(--bh-state-review)',
      bg: 'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-surface))',
      border: 'color-mix(in srgb, var(--bh-state-review) 48%, var(--bh-border-hairline))',
    };
  }
  return {
    stroke: 'var(--bh-state-todo)',
    bg: 'color-mix(in srgb, var(--bh-state-todo) 12%, var(--bh-bg-surface))',
    border: 'color-mix(in srgb, var(--bh-state-todo) 38%, var(--bh-border-hairline))',
  };
}

export function canApproveDecision(
  decision: Decision,
  conflictingDecision: Decision | null,
): boolean {
  if (decision.status === 'proposed') {
    return true;
  }
  if (decision.status === 'conflict') {
    return conflictingDecision === null || conflictingDecision.status === 'retired';
  }
  return false;
}

export function shouldCelebrateDecisionApproved(
  prevStatus: string | undefined,
  nextStatus: string,
): boolean {
  return (
    (prevStatus === 'proposed' || prevStatus === 'conflict') &&
    nextStatus === 'active'
  );
}

export function DecisionsBoard({
  apiBaseUrl,
  bearerToken,
  projectId,
  rgbFringe = true,
  initialDecisions,
  initialBytesUsed,
  initialCompression,
  initialPreviewOpen = false,
  budgetBytes = DEFAULT_CODEX_BUDGET_BYTES,
  onDecisionUpdated,
  refreshTrigger,
}: DecisionsBoardProps) {
  const lanesRef = useRef<HTMLDivElement | null>(null);
  useStaggerIn(lanesRef, '[data-motion-lane="true"]', { fromY: 6, staggerMs: 26, duration: 240 });
  const [decisions, setDecisions] = useState<Decision[]>(() =>
    initialDecisions ? [...initialDecisions] : createDemoDecisions(),
  );
  const celebrationTargets = useMemo<CelebrationTarget[]>(
    () =>
      decisions.map((decision) => ({
        id: decision.id,
        state: decision.status,
        celebrationKey: `${decision.id}:active:${String(decision.version)}`,
      })),
    [decisions],
  );
  const {
    isCelebrating,
    resolveCelebration,
    resetBaseline: resetCelebrationBaseline,
  } = useCelebrationKeys(celebrationTargets, shouldCelebrateDecisionApproved);
  const [serverBytesUsed, setServerBytesUsed] = useState<number | null>(
    initialBytesUsed ?? null,
  );
  const [serverCompression, setServerCompression] =
    useState<PolicyCompressionTelemetry | null>(initialCompression ?? null);
  const [previewStyle, setPreviewStyle] = useState<InstructionCompressionStyle>(() =>
    initialCompression?.style ??
    resolveOfflineCompressionStyle(initialDecisions ?? createDemoDecisions()),
  );
  const [livePreviewPayload, setLivePreviewPayload] =
    useState<PolicyPreviewPayload | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [effectiveBudgetBytes, setEffectiveBudgetBytes] = useState<number>(budgetBytes);
  const [connectionState, setConnectionState] = useState<'live' | 'preview'>('preview');
  const [loading, setLoading] = useState<boolean>(false);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(initialPreviewOpen);
  const [scopeFilter, setScopeFilter] = useState<DecisionScope | 'all'>('all');
  const [newlyArrivedIds, setNewlyArrivedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const decisionsRef = useRef<Decision[]>(decisions);
  decisionsRef.current = decisions;
  const hasLoadedLiveOnceRef = useRef<boolean>(false);
  const hasUserSelectedPreviewStyleRef = useRef<boolean>(false);
  const previewRequestSeqRef = useRef<number>(0);
  const arrivalClearTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (arrivalClearTimerRef.current !== undefined) {
        window.clearTimeout(arrivalClearTimerRef.current);
      }
    };
  }, []);

  const markNewlyArrived = useCallback((ids: ReadonlyArray<string>) => {
    if (ids.length === 0) {
      return;
    }
    setNewlyArrivedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        next.add(id);
      }
      return next;
    });
    if (arrivalClearTimerRef.current !== undefined) {
      window.clearTimeout(arrivalClearTimerRef.current);
    }
    if (typeof window !== 'undefined') {
      arrivalClearTimerRef.current = window.setTimeout(() => {
        arrivalClearTimerRef.current = undefined;
        setNewlyArrivedIds(new Set());
      }, 8000);
    }
  }, []);

  useEffect(() => {
    setEffectiveBudgetBytes(budgetBytes);
  }, [budgetBytes]);

  useEffect(() => {
    if (initialBytesUsed !== undefined) {
      setServerBytesUsed(initialBytesUsed);
    }
  }, [initialBytesUsed]);

  const fetchDecisions = useCallback(
    async (options?: { silent?: boolean }) => {
      const isSilent = options?.silent === true;
      if (!isSilent) {
        setLoading(true);
      }
      try {
        const headers = new Headers({ Accept: 'application/json' });
        if (bearerToken && bearerToken.trim().length > 0) {
          headers.set('Authorization', `Bearer ${bearerToken.trim()}`);
        }
        if (projectId && projectId.trim().length > 0) {
          headers.set('X-Bates-Project', projectId.trim());
        }
        const response = await fetch(
          buildProjectScopedUrl(buildApiUrl(apiBaseUrl, '/api/decisions'), projectId),
          {
            method: 'GET',
            headers,
          },
        );
        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok || !contentType.includes('application/json')) {
          if (!isSilent) {
            setConnectionState('preview');
          }
          return;
        }
        const rawJson: unknown = await response.json();
        const payload = parseDecisionsListResponse(rawJson);
        if (payload !== null) {
          if (hasLoadedLiveOnceRef.current) {
            const arrivedIds = detectNewlyArrivedDecisionIds(
              decisionsRef.current,
              payload.decisions,
            );
            markNewlyArrived(arrivedIds);
          } else {
            hasLoadedLiveOnceRef.current = true;
            resetCelebrationBaseline(
              payload.decisions.map((d) => ({ id: d.id, state: d.status })),
            );
          }
          setDecisions(payload.decisions);
          if (payload.compiled_preview_bytes !== undefined) {
            setServerBytesUsed(payload.compiled_preview_bytes);
          } else {
            setServerBytesUsed(null);
          }
          if (payload.compression !== undefined) {
            setServerCompression(payload.compression);
            if (!hasUserSelectedPreviewStyleRef.current) {
              setPreviewStyle(payload.compression.style);
            }
          } else {
            setServerCompression(null);
          }
          if (payload.budget_bytes !== undefined) {
            setEffectiveBudgetBytes(payload.budget_bytes);
          }
          setLivePreviewPayload(null);
          setConnectionState('live');
          setActionError(null);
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
    [apiBaseUrl, bearerToken, markNewlyArrived, projectId, resetCelebrationBaseline],
  );

  useEffect(() => {
    void fetchDecisions();
  }, [fetchDecisions]);

  const lastRefreshTriggerRef = useRef<number>(refreshTrigger ?? 0);
  useEffect(() => {
    if (
      refreshTrigger !== undefined &&
      refreshTrigger > 0 &&
      refreshTrigger !== lastRefreshTriggerRef.current
    ) {
      lastRefreshTriggerRef.current = refreshTrigger;
      void fetchDecisions({ silent: true });
    }
  }, [fetchDecisions, refreshTrigger]);

  const offlinePreview = useMemo(
    () => compileAgentsMarkdownPreview(decisions, effectiveBudgetBytes),
    [decisions, effectiveBudgetBytes],
  );

  const activeCompression = serverCompression ?? offlinePreview.telemetry;
  const comparisonsList =
    livePreviewPayload?.comparisons && livePreviewPayload.comparisons.length > 0
      ? livePreviewPayload.comparisons
      : activeCompression.comparisons;
  const selectedComparison =
    comparisonsList.find((item) => item.style === previewStyle) ??
    comparisonsList[0]!;
  const previewMarkdown =
    livePreviewPayload !== null && livePreviewPayload.style === previewStyle
      ? livePreviewPayload.markdown
      : offlinePreview.markdownByStyle[previewStyle];
  const previewBytesUsed =
    livePreviewPayload !== null && livePreviewPayload.style === previewStyle
      ? livePreviewPayload.bytesUsed
      : selectedComparison.bytesUsed;

  const activeBytesUsed =
    serverBytesUsed !== null
      ? serverBytesUsed
      : activeCompression.comparisons.find((c) => c.style === activeCompression.style)
          ?.bytesUsed ?? activeCompression.compressedBytes;

  const loadStylePreview = useCallback(
    async (style: InstructionCompressionStyle) => {
      if (connectionState !== 'live') {
        setPreviewError(null);
        return;
      }
      const requestSeq = previewRequestSeqRef.current + 1;
      previewRequestSeqRef.current = requestSeq;
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const result = await fetchPolicyPreview(style, {
          apiBaseUrl,
          token: bearerToken,
          projectId,
        });
        if (previewRequestSeqRef.current !== requestSeq) {
          return;
        }
        setLivePreviewPayload(result);
      } catch (err) {
        if (previewRequestSeqRef.current !== requestSeq) {
          return;
        }
        setPreviewError(
          err instanceof Error ? err.message : 'Failed to load policy preview',
        );
      } finally {
        if (previewRequestSeqRef.current === requestSeq) {
          setPreviewLoading(false);
        }
      }
    },
    [apiBaseUrl, bearerToken, connectionState, projectId],
  );

  const handleSelectPreviewStyle = useCallback(
    (style: InstructionCompressionStyle) => {
      hasUserSelectedPreviewStyleRef.current = true;
      setPreviewStyle(style);
      setDrawerOpen(true);
      void loadStylePreview(style);
    },
    [loadStylePreview],
  );

  useEffect(() => {
    if (drawerOpen && connectionState === 'live' && livePreviewPayload?.style !== previewStyle) {
      void loadStylePreview(previewStyle);
    }
  }, [connectionState, drawerOpen, livePreviewPayload?.style, loadStylePreview, previewStyle]);

  const budgetMetrics = useMemo(
    () => computeCodexBudgetMetrics(activeBytesUsed, effectiveBudgetBytes),
    [activeBytesUsed, effectiveBudgetBytes],
  );

  const severityColors = getSeverityColors(budgetMetrics.severity);

  const visibleDecisions = useMemo(() => {
    if (scopeFilter === 'all') {
      return decisions;
    }
    return decisions.filter((d) => d.scope === scopeFilter);
  }, [decisions, scopeFilter]);

  const columns = useMemo(
    () => partitionDecisionColumns(visibleDecisions),
    [visibleDecisions],
  );

  const decisionById = useMemo(
    () => new Map<string, Decision>(decisions.map((d) => [d.id, d])),
    [decisions],
  );

  const applyLocalTransition = useCallback(
    (decision: Decision, targetStatus: 'active' | 'retired'): Decision => {
      const nowIso = new Date().toISOString();
      const updated: Decision = {
        ...decision,
        status: targetStatus,
        approved_by:
          targetStatus === 'active'
            ? DEFAULT_OPERATOR_ACTOR.actor_id
            : decision.approved_by,
        approved_at: targetStatus === 'active' ? nowIso : decision.approved_at,
        conflicts_with_id: targetStatus === 'active' ? null : decision.conflicts_with_id,
        version: decision.version + 1,
        updated_at: nowIso,
      };
      setDecisions((prev) => prev.map((d) => (d.id === decision.id ? updated : d)));
      setServerBytesUsed(null);
      onDecisionUpdated?.(updated);
      return updated;
    },
    [onDecisionUpdated],
  );

  const mutateDecision = useCallback(
    async (decision: Decision, action: 'approve' | 'retire') => {
      const conflictingDecision = decision.conflicts_with_id
        ? decisions.find((d) => d.id === decision.conflicts_with_id) ?? null
        : null;
      if (action === 'approve' && !canApproveDecision(decision, conflictingDecision)) {
        setActionError(
          `Cannot approve ${decision.id}: unresolved conflict with ${decision.conflicts_with_id ?? 'active rule'}.`,
        );
        return;
      }

      setActionError(null);

      if (connectionState === 'preview') {
        applyLocalTransition(decision, action === 'approve' ? 'active' : 'retired');
        return;
      }

      setMutatingId(decision.id);
      try {
        const headers = new Headers({
          Accept: 'application/json',
          'Content-Type': 'application/json',
        });
        if (bearerToken && bearerToken.trim().length > 0) {
          headers.set('Authorization', `Bearer ${bearerToken.trim()}`);
        }
        if (projectId && projectId.trim().length > 0) {
          headers.set('X-Bates-Project', projectId.trim());
        }

        const response = await fetch(
          buildProjectScopedUrl(
            buildApiUrl(
              apiBaseUrl,
              `/api/decisions/${encodeURIComponent(decision.id)}/${action}`,
            ),
            projectId,
          ),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              expected_version: decision.version,
              actor: DEFAULT_OPERATOR_ACTOR,
            }),
          },
        );

        const contentType = response.headers.get('content-type') ?? '';
        if (!response.ok) {
          let message = `Failed to ${action} ${decision.id} (HTTP ${String(response.status)})`;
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

        const rawMutation: unknown = await response.json();
        const updatedDecision = parseMutationDecision(rawMutation);
        if (updatedDecision === null) {
          setActionError(`Unexpected response payload when trying to ${action} ${decision.id}`);
          return;
        }
        setDecisions((prev) =>
          prev.map((d) => (d.id === updatedDecision.id ? updatedDecision : d)),
        );
        onDecisionUpdated?.(updatedDecision);
        void fetchDecisions();
      } catch (err) {
        setActionError(
          err instanceof Error
            ? err.message
            : `Network error while trying to ${action} ${decision.id}`,
        );
      } finally {
        setMutatingId(null);
      }
    },
    [
      apiBaseUrl,
      applyLocalTransition,
      bearerToken,
      connectionState,
      decisions,
      fetchDecisions,
      onDecisionUpdated,
      projectId,
    ],
  );

  const retiredCount = useMemo(
    () => decisions.filter((d) => d.status === 'retired').length,
    [decisions],
  );

  const pendingDecisions = useMemo(
    () => getPendingDecisions(decisions),
    [decisions],
  );
  const pendingCounts = useMemo(
    () => countPendingDecisions(pendingDecisions),
    [pendingDecisions],
  );
  const blockingGateDecisions = useMemo(
    () =>
      pendingDecisions.filter(
        (d) => d.scope === 'global' || d.scope === 'repo',
      ),
    [pendingDecisions],
  );
  const newlyArrivedPendingCount = useMemo(
    () => pendingDecisions.filter((d) => newlyArrivedIds.has(d.id)).length,
    [pendingDecisions, newlyArrivedIds],
  );

  const nowMs = Date.now();

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]">
      <header className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                className="text-sm font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-display)' }}
              >
                Decisions Governance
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
              {retiredCount > 0 && (
                <span
                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[var(--bh-text-muted)] tabular-nums"
                  style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                >
                  {String(retiredCount)} retired
                </span>
              )}
            </div>
            <p
              className="mt-0.5 text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              Manual policy approval · conflict trapping · 32 KiB Codex budget
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setDrawerOpen((prev) => !prev)}
              aria-expanded={drawerOpen}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1.5 font-medium text-[var(--bh-text-primary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              <FileCode2 className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
              <span>AGENTS.md Preview</span>
              {drawerOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void fetchDecisions()}
              disabled={loading}
              title="Refresh decisions"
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

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border-hairline)] pt-2.5">
          <div
            className="inline-flex flex-wrap items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5"
            style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            role="group"
            aria-label="Filter decisions by scope"
          >
            {(['all', 'global', 'repo', 'department', 'model'] as const).map(
              (scope) => {
                const isSelected = scopeFilter === scope;
                return (
                  <button
                    key={scope}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setScopeFilter(scope)}
                    className={`whitespace-nowrap rounded px-2.5 py-1 uppercase transition-colors ${
                      isSelected
                        ? 'bg-[var(--bh-bg-elevated)] font-medium text-[var(--bh-text-primary)] ring-1 ring-[var(--bh-border-strong)]'
                        : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
                    }`}
                  >
                    {scope}
                  </button>
                );
              },
            )}
          </div>

          <div
            className="min-w-[280px] flex-1 sm:max-w-lg rounded border px-3 py-2"
            style={{
              borderColor: severityColors.border,
              backgroundColor: 'var(--bh-bg-canvas)',
            }}
            data-budget-severity={budgetMetrics.severity}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="shrink-0 font-medium uppercase tracking-wider text-[var(--bh-text-secondary)]">
                  Codex Budget
                </span>
                <span
                  data-compression-style={activeCompression.style}
                  className="rounded border px-1.5 py-0.5 font-medium uppercase"
                  style={{
                    borderColor:
                      'color-mix(in srgb, var(--bh-state-doing) 45%, var(--bh-border-hairline))',
                    backgroundColor: 'var(--bh-bg-elevated)',
                    color: 'var(--bh-state-doing)',
                    fontSize: 'var(--bh-text-meta)',
                  }}
                >
                  Style: {STYLE_LABELS[activeCompression.style]}
                </span>
                <span
                  data-compression-savings="true"
                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[var(--bh-text-secondary)] tabular-nums"
                  style={{ fontSize: 'var(--bh-text-meta)' }}
                >
                  {activeCompression.savedTokens >= 0
                    ? `${BYTE_FORMATTER.format(activeCompression.savedTokens)} tokens saved (${activeCompression.savingsPercent.toFixed(1)}%)`
                    : `+${BYTE_FORMATTER.format(Math.abs(activeCompression.savedTokens))} tokens (${activeCompression.savingsPercent.toFixed(1)}%)`}
                </span>
              </div>
              <span
                className="font-medium tabular-nums"
                style={{ color: severityColors.stroke }}
              >
                {budgetMetrics.formattedUsed} / {budgetMetrics.formattedBudget} (
                {budgetMetrics.percentUsed.toFixed(1)}%)
              </span>
            </div>

            <div
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bh-bg-elevated)]"
              role="progressbar"
              aria-label="Codex AGENTS.md byte budget"
              aria-valuemin={0}
              aria-valuemax={budgetMetrics.budgetBytes}
              aria-valuenow={budgetMetrics.bytesUsed}
            >
              <div
                className="h-full transition-all duration-300"
                style={{
                  width: `${String(budgetMetrics.barPercent)}%`,
                  backgroundColor: severityColors.stroke,
                }}
              />
            </div>

            <div
              className="mt-2 flex flex-wrap items-center justify-between gap-2"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              <span className="uppercase tracking-wider text-[var(--bh-text-muted)]">
                Preview Style
              </span>
              <div
                className="inline-flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Preview Style"
              >
                {INSTRUCTION_COMPRESSION_STYLES.map((styleOption) => {
                  const isSelected = previewStyle === styleOption;
                  return (
                    <button
                      key={styleOption}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectPreviewStyle(styleOption)}
                      className={`rounded border px-2 py-0.5 transition-colors ${
                        isSelected
                          ? 'border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] font-semibold text-[var(--bh-on-accent)]'
                          : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                      }`}
                    >
                      {STYLE_LABELS[styleOption]}
                    </button>
                  );
                })}
              </div>
            </div>

            {budgetMetrics.severity !== 'nominal' && (
              <div
                className="mt-1.5 flex items-center gap-1.5"
                style={{
                  fontFamily: 'var(--bh-font-mono)',
                  fontSize: 'var(--bh-text-meta)',
                  color: severityColors.stroke,
                }}
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span>
                  {budgetMetrics.severity === 'exceeded'
                    ? 'Budget exceeded (>100%): AGENTS.md compile blocked'
                    : 'Approaching 32 KiB cap (>85%): retire stale rules'}
                </span>
              </div>
            )}
          </div>
        </div>

        {pendingCounts.total > 0 && (
          <section
            role="status"
            aria-label="Pre-Work Governance Gate"
            data-governance-gate="blocked"
            data-gate-severity={
              pendingCounts.conflict > 0 ? 'conflict' : 'proposed'
            }
            className="mt-3 rounded border px-3 py-2.5 transition-colors duration-300"
            style={{
              borderColor:
                pendingCounts.conflict > 0
                  ? 'color-mix(in srgb, var(--bh-priority-p0) 55%, var(--bh-border-hairline))'
                  : 'color-mix(in srgb, var(--bh-priority-p1) 50%, var(--bh-border-hairline))',
              backgroundColor:
                pendingCounts.conflict > 0
                  ? 'var(--bh-priority-p0-bg)'
                  : 'var(--bh-priority-p1-bg)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide"
                  style={{
                    fontFamily: 'var(--bh-font-display)',
                    color:
                      pendingCounts.conflict > 0
                        ? 'var(--bh-priority-p0)'
                        : 'var(--bh-priority-p1)',
                  }}
                >
                  {pendingCounts.conflict > 0 ? (
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  Pre-Work Governance Gate
                </span>
                <span
                  className="rounded border px-1.5 py-0.5 font-medium uppercase tabular-nums"
                  style={{
                    fontFamily: 'var(--bh-font-mono)',
                    fontSize: 'var(--bh-text-meta)',
                    borderColor:
                      pendingCounts.conflict > 0
                        ? 'color-mix(in srgb, var(--bh-priority-p0) 45%, var(--bh-border-hairline))'
                        : 'color-mix(in srgb, var(--bh-priority-p1) 45%, var(--bh-border-hairline))',
                    backgroundColor: 'var(--bh-bg-canvas)',
                    color:
                      pendingCounts.conflict > 0
                        ? 'var(--bh-priority-p0)'
                        : 'var(--bh-priority-p1)',
                  }}
                >
                  {String(pendingCounts.total)} awaiting resolution
                </span>
                {blockingGateDecisions.length > 0 && (
                  <span
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-primary)] tabular-nums"
                    style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                  >
                    {String(blockingGateDecisions.length)} global/repo blocker
                    {blockingGateDecisions.length === 1 ? '' : 's'}
                  </span>
                )}
                {newlyArrivedPendingCount > 0 && (
                  <span
                    data-sse-arrival-badge="true"
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium tabular-nums"
                    style={{
                      fontFamily: 'var(--bh-font-mono)',
                      fontSize: 'var(--bh-text-meta)',
                      borderColor: 'color-mix(in srgb, var(--bh-state-doing) 55%, var(--bh-border-hairline))',
                      backgroundColor: 'color-mix(in srgb, var(--bh-state-doing) 16%, var(--bh-bg-surface))',
                      color: 'var(--bh-state-doing)',
                    }}
                  >
                    +{String(newlyArrivedPendingCount)} live SSE update
                  </span>
                )}
              </div>

              <div
                className="flex flex-wrap items-center gap-2 text-[var(--bh-text-secondary)] tabular-nums"
                style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
              >
                {pendingCounts.conflict > 0 && (
                  <span style={{ color: 'var(--bh-priority-p0)' }}>
                    {String(pendingCounts.conflict)} conflict
                  </span>
                )}
                {pendingCounts.proposed > 0 && (
                  <span style={{ color: 'var(--bh-priority-p1)' }}>
                    {String(pendingCounts.proposed)} proposed
                  </span>
                )}
              </div>
            </div>

            <p
              className="mt-1 text-[var(--bh-text-secondary)]"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              Unresolved <code className="text-[var(--bh-text-primary)]">global</code>{' '}
              or matching-<code className="text-[var(--bh-text-primary)]">repo</code>{' '}
              decisions block{' '}
              <code className="text-[var(--bh-text-primary)]">claim_task</code>{' '}
              until approved or retired.
            </p>
          </section>
        )}

        {actionError && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded border px-3 py-2 text-xs"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              borderColor: 'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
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

        {drawerOpen && (
          <section
            aria-label="Compiled AGENTS.md rule preview"
            className="mt-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
          >
            <div
              className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="uppercase tracking-wider text-[var(--bh-text-secondary)]">
                  Compiled AGENTS.md Preview ({String(columns.active.length)} active rules)
                </span>
                <span
                  className="rounded border px-1.5 py-0.5 uppercase"
                  style={{
                    borderColor:
                      'color-mix(in srgb, var(--bh-state-doing) 45%, var(--bh-border-hairline))',
                    backgroundColor: 'var(--bh-bg-elevated)',
                    color: 'var(--bh-state-doing)',
                  }}
                >
                  {STYLE_LABELS[previewStyle]}
                </span>
                {previewLoading && (
                  <span className="text-[var(--bh-text-muted)]">Loading…</span>
                )}
              </div>
              <span className="tabular-nums">
                {BYTE_FORMATTER.format(previewBytesUsed)} B UTF-8 ·{' '}
                {BYTE_FORMATTER.format(selectedComparison.estimatedCompressedTokens)} tok
              </span>
            </div>

            <div
              data-compression-comparisons="true"
              className="mb-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              {comparisonsList.map((entry) => {
                const isSelected = entry.style === previewStyle;
                const isActive = entry.style === activeCompression.style;
                return (
                  <button
                    key={entry.style}
                    type="button"
                    onClick={() => handleSelectPreviewStyle(entry.style)}
                    aria-pressed={isSelected}
                    className={`flex flex-col items-start rounded border px-2.5 py-1.5 text-left transition-colors ${
                      isSelected
                        ? 'border-[var(--bh-state-doing)] bg-[var(--bh-bg-elevated)]'
                        : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="font-semibold uppercase text-[var(--bh-text-primary)]">
                        {STYLE_LABELS[entry.style]}
                      </span>
                      {isActive && (
                        <span
                          className="rounded border px-1 py-0.5 uppercase"
                          style={{
                            borderColor:
                              'color-mix(in srgb, var(--bh-state-todo) 45%, var(--bh-border-hairline))',
                            color: 'var(--bh-state-todo)',
                          }}
                        >
                          Active
                        </span>
                      )}
                    </div>
                    <span className="mt-1 text-[var(--bh-text-secondary)] tabular-nums">
                      {BYTE_FORMATTER.format(entry.compressedBytes)} B ·{' '}
                      {BYTE_FORMATTER.format(entry.estimatedCompressedTokens)} tok
                    </span>
                    <span className="text-[var(--bh-text-muted)] tabular-nums">
                      saved {BYTE_FORMATTER.format(entry.savedBytes)} B /{' '}
                      {BYTE_FORMATTER.format(entry.savedTokens)} tok (
                      {entry.savingsPercent.toFixed(1)}%)
                    </span>
                  </button>
                );
              })}
            </div>

            {previewError && (
              <div
                role="alert"
                className="mb-2 rounded border px-2.5 py-1.5"
                style={{
                  fontFamily: 'var(--bh-font-mono)',
                  fontSize: 'var(--bh-text-meta)',
                  borderColor:
                    'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
                  backgroundColor: 'var(--bh-priority-p0-bg)',
                  color: 'var(--bh-state-blocked)',
                }}
              >
                {previewError}
              </div>
            )}

            <pre
              className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-3 text-xs leading-relaxed text-[var(--bh-text-secondary)] [overflow-wrap:anywhere]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {previewMarkdown}
            </pre>
          </section>
        )}
      </header>

      <div className="flex-1 overflow-x-auto overflow-y-hidden p-4">
        <div ref={lanesRef} className="grid h-full min-w-[960px] grid-cols-4 gap-3">
          {DECISION_COLUMNS.map((col) => {
            const meta = COLUMN_META[col];
            const items = columns[col];

            return (
              <section
                key={col}
                data-motion-lane="true"
                aria-label={`${meta.title} lane`}
                className="flex h-full min-h-0 flex-col rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]"
              >
                <header className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: meta.accent }}
                      />
                      <h2
                        className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-display)' }}
                      >
                        {meta.title}
                      </h2>
                      <span
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] tabular-nums"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {String(items.length)}
                      </span>
                    </div>
                    <p
                      className="mt-0.5 text-[10px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {meta.subtitle}
                    </p>
                  </div>
                </header>

                <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
                  {items.length === 0 ? (
                    <div
                      className="flex h-24 items-center justify-center rounded border border-dashed border-[var(--bh-border-hairline)] px-3 text-center text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      No {meta.title.toLowerCase()} decisions
                    </div>
                  ) : (
                    [...items]
                      .sort((a, b) => {
                        const aNew = newlyArrivedIds.has(a.id) ? 1 : 0;
                        const bNew = newlyArrivedIds.has(b.id) ? 1 : 0;
                        return bNew - aNew;
                      })
                      .map((decision) => {
                        const approvedKey = `${decision.id}:active:${String(decision.version)}`;
                        const animateApprovedOnMount =
                          decision.status === 'active' &&
                          isCelebrating(approvedKey);

                        return (
                          <DecisionCard
                            key={decision.id}
                            decision={decision}
                            lane={col}
                            conflictingDecision={
                              decision.conflicts_with_id
                                ? decisionById.get(decision.conflicts_with_id) ?? null
                                : null
                            }
                            nowMs={nowMs}
                            rgbFringe={rgbFringe}
                            animateApprovedOnMount={animateApprovedOnMount}
                            onApprovedDitherResolve={() =>
                              resolveCelebration(approvedKey)
                            }
                            isMutating={mutatingId === decision.id}
                            isNewlyArrived={newlyArrivedIds.has(decision.id)}
                            onApprove={() => void mutateDecision(decision, 'approve')}
                            onRetire={() => void mutateDecision(decision, 'retire')}
                          />
                        );
                      })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DecisionCard({
  decision,
  lane,
  conflictingDecision,
  nowMs,
  rgbFringe,
  animateApprovedOnMount,
  onApprovedDitherResolve,
  isMutating,
  isNewlyArrived = false,
  onApprove,
  onRetire,
}: {
  decision: Decision;
  lane: DecisionColumn;
  conflictingDecision: Decision | null;
  nowMs: number;
  rgbFringe: boolean;
  animateApprovedOnMount: boolean;
  onApprovedDitherResolve: () => void;
  isMutating: boolean;
  isNewlyArrived?: boolean;
  onApprove: () => void;
  onRetire: () => void;
}) {
  const [ruleExpanded, setRuleExpanded] = useState(false);

  const stale = isDecisionStale(decision, nowMs);
  const isConflict = decision.status === 'conflict';
  const canApproveConflict = canApproveDecision(decision, conflictingDecision);
  const isDrift = decision.rule_kind === 'policy_drift';
  const isApproved = decision.status === 'active';

  const trimmedRuleValue = decision.rule_value.trim();
  const trimmedRationale = decision.rationale.trim();
  const valueDuplicatesTitle = textsEffectivelyDuplicate(
    trimmedRuleValue,
    decision.title,
  );
  const valueDuplicatesRationale = textsEffectivelyDuplicate(
    trimmedRuleValue,
    trimmedRationale,
  );
  const rationaleDuplicatesTitle = textsEffectivelyDuplicate(
    trimmedRationale,
    decision.title,
  );
  const valueIsCodeToken = isContiguousCodeToken(trimmedRuleValue);
  const isVerboseOrHashValue =
    trimmedRuleValue.length > 48 ||
    trimmedRuleValue.includes('\n') ||
    valueIsCodeToken;
  const showInlineRuleValue =
    trimmedRuleValue.length > 0 &&
    !valueDuplicatesTitle &&
    !valueDuplicatesRationale &&
    !isVerboseOrHashValue;
  const showInlineRationale =
    trimmedRationale.length > 0 && !rationaleDuplicatesTitle;
  const rawYamlPayload = formatRawRuleYaml(decision);

  const departmentProp =
    decision.scope === 'department' && decision.scope_target
      ? decision.scope_target
      : 'core';

  const actorAccentColor =
    decision.proposed_by_actor_type === 'agent'
      ? 'var(--bh-state-doing)'
      : decision.proposed_by_actor_type === 'user'
        ? 'var(--bh-state-todo)'
        : 'var(--bh-state-review)';

  const cardBorderStyle = isNewlyArrived
    ? {
        borderColor: 'var(--bh-border-active)',
        boxShadow:
          '0 0 0 1px color-mix(in srgb, var(--bh-border-active) 50%, transparent)',
      }
    : isConflict
      ? {
          borderColor:
            'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
        }
      : isDrift
        ? {
            borderColor:
              'color-mix(in srgb, var(--bh-state-review) 50%, var(--bh-border-hairline))',
          }
        : undefined;

  return (
    <article
      aria-label={`Decision ${decision.id}: ${decision.title}`}
      data-decision-id={decision.id}
      data-decision-status={decision.status}
      data-newly-arrived={isNewlyArrived ? 'true' : undefined}
      className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] transition-all duration-300"
      style={cardBorderStyle}
    >
      <DitherTransition
        trigger={isApproved ? 'decision_approved' : null}
        activeKey={
          isApproved
            ? `${decision.id}:active:${String(decision.version)}`
            : decision.id
        }
        animateOnMount={animateApprovedOnMount}
        onResolve={onApprovedDitherResolve}
        department={departmentProp}
        fringe={rgbFringe}
        className="rounded p-3"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-1.5"
          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="font-medium text-[var(--bh-text-secondary)] [overflow-wrap:anywhere]">
              {decision.id}
            </span>
            <span className="text-[var(--bh-text-muted)] tabular-nums">
              v{String(decision.version)}
            </span>
            <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--bh-text-secondary)]">
              {decision.scope}
              {decision.scope_target ? `:${decision.scope_target}` : ''}
            </span>
            {isNewlyArrived && (
              <span
                className="rounded border px-1 py-0.5 text-[10px] font-semibold uppercase"
                style={{
                  borderColor:
                    'color-mix(in srgb, var(--bh-state-doing) 50%, var(--bh-border-hairline))',
                  backgroundColor:
                    'color-mix(in srgb, var(--bh-state-doing) 16%, var(--bh-bg-surface))',
                  color: 'var(--bh-state-doing)',
                }}
              >
                New
              </span>
            )}
          </div>

          <span
            className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] uppercase"
            style={{
              borderColor: `color-mix(in srgb, ${actorAccentColor} 45%, var(--bh-border-hairline))`,
              color: actorAccentColor,
              backgroundColor: 'var(--bh-bg-canvas)',
            }}
            title={`Proposed by ${decision.proposed_by_actor_type}: ${decision.proposed_by_actor_id}`}
          >
            {decision.proposed_by_actor_type === 'agent' ? (
              <Bot className="h-2.5 w-2.5" />
            ) : (
              <User className="h-2.5 w-2.5" />
            )}
            {decision.proposed_by_actor_type}
          </span>
        </div>

        <h3 className="mt-2 min-w-0 text-[13px] font-medium leading-snug text-[var(--bh-text-primary)] [overflow-wrap:break-word]">
          {decision.title}
        </h3>

        <div
          className="mt-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5"
          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[var(--bh-text-secondary)]">
              <span
                className="font-medium"
                style={{ color: 'var(--bh-state-doing)' }}
              >
                {decision.rule_kind}
              </span>
              <span
                className={`text-[var(--bh-text-primary)] ${
                  isContiguousCodeToken(decision.rule_key)
                    ? '[overflow-wrap:anywhere]'
                    : '[overflow-wrap:break-word]'
                }`}
              >
                {decision.rule_key}
              </span>
              {showInlineRuleValue && (
                <>
                  <span className="text-[var(--bh-text-muted)]">=</span>
                  <span
                    className="font-medium [overflow-wrap:break-word]"
                    style={{ color: 'var(--bh-state-todo)' }}
                  >
                    {trimmedRuleValue}
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setRuleExpanded((prev) => !prev)}
              aria-expanded={ruleExpanded}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-muted)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              {ruleExpanded ? (
                <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{ruleExpanded ? 'Hide rule' : 'Raw rule'}</span>
            </button>
          </div>

          {ruleExpanded && (
            <div className="mt-2 space-y-1.5 border-t border-[var(--bh-border-hairline)] pt-2">
              <div className="text-[11px] leading-relaxed text-[var(--bh-text-muted)] [overflow-wrap:break-word]">
                {formatRuleStatement(decision)}
              </div>
              <pre
                className={`max-h-36 overflow-auto whitespace-pre-wrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2 text-[11px] leading-relaxed text-[var(--bh-text-secondary)] ${
                  valueIsCodeToken
                    ? '[overflow-wrap:anywhere]'
                    : '[overflow-wrap:break-word]'
                }`}
              >
                {rawYamlPayload}
              </pre>
            </div>
          )}
        </div>

        {showInlineRationale && (
          <div className="mt-2 min-w-0 text-xs leading-relaxed text-[var(--bh-text-secondary)] [overflow-wrap:break-word]">
            <MarkdownView content={decision.rationale} compact />
          </div>
        )}

        {(stale || decision.review_after !== null) && (
          <div
            className="mt-2 flex items-center justify-between gap-2"
            style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
          >
            <span
              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 tabular-nums"
              style={{
                borderColor: stale
                  ? 'color-mix(in srgb, var(--bh-state-review) 50%, var(--bh-border-hairline))'
                  : 'var(--bh-border-hairline)',
                backgroundColor: stale
                  ? 'var(--bh-priority-p1-bg)'
                  : 'var(--bh-bg-canvas)',
                color: stale ? 'var(--bh-state-review)' : 'var(--bh-text-muted)',
              }}
            >
              <Clock className="h-2.5 w-2.5 shrink-0" />
              {stale
                ? `STALE · review_after ${formatShortDate(decision.review_after)}`
                : `review ${formatShortDate(decision.review_after)}`}
            </span>
          </div>
        )}

        {isConflict && (
          <div
            className="mt-2.5 rounded border p-2"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              fontSize: 'var(--bh-text-meta)',
              borderColor:
                'color-mix(in srgb, var(--bh-state-blocked) 48%, var(--bh-border-hairline))',
              backgroundColor: 'var(--bh-priority-p0-bg)',
              color: 'var(--bh-state-blocked)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold uppercase">
              <span className="inline-flex items-center gap-1">
                <ShieldAlert className="h-3 w-3 shrink-0" />
                Blocking Conflict
              </span>
              <span
                className="inline-flex items-center gap-1 rounded border px-1 py-0.5 text-[10px]"
                style={{
                  borderColor:
                    'color-mix(in srgb, var(--bh-state-blocked) 48%, var(--bh-border-hairline))',
                }}
              >
                <Lock className="h-2.5 w-2.5 shrink-0" />
                Approval Locked
              </span>
            </div>
            <div className="mt-1 flex items-start gap-1.5 text-[var(--bh-text-primary)] [overflow-wrap:break-word]">
              <GitCompare
                className="mt-0.5 h-3 w-3 shrink-0"
                style={{ color: 'var(--bh-state-blocked)' }}
              />
              <span className="min-w-0">
                Conflicts with:{' '}
                <strong className="[overflow-wrap:anywhere]">
                  {decision.conflicts_with_id ?? 'active rule'}
                </strong>
                {conflictingDecision ? ` (${conflictingDecision.title})` : ''}
              </span>
            </div>
          </div>
        )}

        {isDrift && (
          <div
            className="mt-2.5 rounded border p-2"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              fontSize: 'var(--bh-text-meta)',
              borderColor:
                'color-mix(in srgb, var(--bh-state-review) 48%, var(--bh-border-hairline))',
              backgroundColor: 'var(--bh-priority-p1-bg)',
              color: 'var(--bh-state-review)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold uppercase">
              <span className="inline-flex items-center gap-1">
                <FileWarning className="h-3 w-3 shrink-0" />
                On-Disk Hash Mismatch
              </span>
              <span className="[overflow-wrap:anywhere]">{decision.rule_key}</span>
            </div>
            <div className="mt-1 text-[var(--bh-text-secondary)]">
              Disk SHA-256:{' '}
              <code className="text-[var(--bh-text-primary)] [overflow-wrap:anywhere]">
                {truncateHash(decision.source_hash ?? decision.rule_value)}
              </code>
            </div>
          </div>
        )}

        <footer
          className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--bh-border-hairline)] pt-2.5"
          style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
        >
          <span className="min-w-[min(100%,150px)] flex-1 leading-snug text-[var(--bh-text-muted)]">
            {isApproved && decision.approved_by ? (
              <>
                approved by{' '}
                <span className="font-medium text-[var(--bh-text-secondary)]">
                  {decision.approved_by}
                </span>
                {decision.approved_at && (
                  <span className="tabular-nums">
                    {' '}
                    · {formatShortDate(decision.approved_at)}
                  </span>
                )}
              </>
            ) : (
              <>
                by{' '}
                <span className="text-[var(--bh-text-secondary)]">
                  {decision.proposed_by_actor_id}
                </span>
                <span className="tabular-nums">
                  {' '}
                  · {formatShortDate(decision.created_at)}
                </span>
              </>
            )}
          </span>

          {(lane === 'proposed' || lane === 'drift') &&
            decision.status === 'proposed' && (
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={onRetire}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-state-blocked)] disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3 shrink-0" />
                  {isMutating ? 'Dismissing…' : 'Dismiss'}
                </button>
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={onApprove}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] px-2.5 py-1 font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Check className="h-3 w-3 shrink-0" />
                  {isMutating ? 'Approving…' : 'Approve'}
                </button>
              </div>
            )}

          {isConflict && (
            <div className="ml-auto flex shrink-0 flex-col items-end gap-1">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={onRetire}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-state-blocked)] disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3 shrink-0" />
                  {isMutating ? 'Dismissing…' : 'Dismiss'}
                </button>
                {canApproveConflict ? (
                  <button
                    type="button"
                    disabled={isMutating}
                    onClick={onApprove}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] px-2.5 py-1 font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-3 w-3 shrink-0" />
                    {isMutating ? 'Approving…' : 'Approve'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    title={`Blocked until conflict with ${decision.conflicts_with_id ?? 'active rule'} is resolved`}
                    className="inline-flex cursor-not-allowed items-center gap-1 rounded border px-2.5 py-1 font-medium opacity-75"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--bh-state-blocked) 45%, var(--bh-border-hairline))',
                      backgroundColor: 'var(--bh-priority-p0-bg)',
                      color: 'var(--bh-state-blocked)',
                    }}
                  >
                    <Lock className="h-3 w-3 shrink-0" />
                    Approve Blocked
                  </button>
                )}
              </div>
              {!canApproveConflict && (
                <span
                  className="text-[10px]"
                  style={{ color: 'var(--bh-state-blocked)' }}
                >
                  Resolve {decision.conflicts_with_id ?? 'conflict'} first
                </span>
              )}
            </div>
          )}

          {isApproved && (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span
                className="inline-flex items-center gap-1"
                style={{ color: 'var(--bh-state-todo)' }}
              >
                <ShieldCheck className="h-3 w-3 shrink-0" />
                Active
              </span>
              <button
                type="button"
                disabled={isMutating}
                onClick={onRetire}
                className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-state-blocked)] disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3 shrink-0" />
                {isMutating ? 'Retiring…' : 'Retire'}
              </button>
            </div>
          )}
        </footer>
      </DitherTransition>
    </article>
  );
}
