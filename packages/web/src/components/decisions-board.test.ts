import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Decision } from '@bureauhaus/core';
import {
  DEFAULT_CODEX_BUDGET_BYTES,
  DecisionsBoard,
  computeCodexBudgetMetrics,
  createDemoDecisions,
  detectNewlyArrivedDecisionIds,
  formatRuleStatement,
  isDecisionStale,
  partitionDecisionColumns,
  shouldCelebrateDecisionApproved,
} from './DecisionsBoard.js';
import { detectTransitionCelebrationKeys } from './dither-engine.js';

function makeDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_sample',
    title: 'Sample policy rule',
    rationale: 'Keep deterministic agent execution.',
    scope: 'global',
    scope_target: null,
    rule_kind: 'require',
    rule_key: 'tests-before-done',
    rule_value: 'true',
    status: 'proposed',
    conflicts_with_id: null,
    review_after: null,
    source_hash: null,
    proposed_by_actor_type: 'agent',
    proposed_by_actor_id: 'claude-sonnet-4',
    approved_by: null,
    approved_at: null,
    version: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('DecisionsBoard pure governance helpers', () => {
  it('partitions decisions across Proposed, Conflict, Active, and Drift lanes while excluding retired', () => {
    const proposed = makeDecision({ id: 'dec_prop', status: 'proposed', rule_kind: 'require' });
    const conflict = makeDecision({
      id: 'dec_conf',
      status: 'conflict',
      conflicts_with_id: 'dec_act',
    });
    const active = makeDecision({
      id: 'dec_act',
      status: 'active',
      approved_by: 'local-operator',
      approved_at: '2026-12-02T00:00:00.000Z',
    });
    const drift = makeDecision({
      id: 'dec_drift',
      status: 'proposed',
      rule_kind: 'policy_drift',
      rule_key: 'drift:AGENTS.md',
      rule_value: 'a'.repeat(64),
      source_hash: 'a'.repeat(64),
    });
    const retired = makeDecision({ id: 'dec_ret', status: 'retired' });

    const buckets = partitionDecisionColumns([
      proposed,
      conflict,
      active,
      drift,
      retired,
    ]);

    expect(buckets.proposed.map((d) => d.id)).toEqual(['dec_prop']);
    expect(buckets.conflict.map((d) => d.id)).toEqual(['dec_conf']);
    expect(buckets.active.map((d) => d.id)).toEqual(['dec_act']);
    expect(buckets.drift.map((d) => d.id)).toEqual(['dec_drift']);
  });

  it('computes 32 KiB Codex budget percentage and amber/coral warning thresholds', () => {
    expect(DEFAULT_CODEX_BUDGET_BYTES).toBe(32_768);

    const nominal = computeCodexBudgetMetrics(8_192);
    expect(nominal.percentUsed).toBeCloseTo(25, 4);
    expect(nominal.barPercent).toBeCloseTo(25, 4);
    expect(nominal.severity).toBe('nominal');
    expect(nominal.formattedUsed).toBe('8,192 B');
    expect(nominal.formattedBudget).toBe('32,768 B');

    const atExact85 = computeCodexBudgetMetrics(850, 1_000);
    expect(atExact85.severity).toBe('nominal');

    const warning = computeCodexBudgetMetrics(28_200);
    expect(warning.percentUsed).toBeGreaterThan(85);
    expect(warning.percentUsed).toBeLessThanOrEqual(100);
    expect(warning.severity).toBe('warning');
    expect(warning.remainingBytes).toBe(32_768 - 28_200);

    const atExact100 = computeCodexBudgetMetrics(32_768);
    expect(atExact100.percentUsed).toBe(100);
    expect(atExact100.severity).toBe('warning');

    const exceeded = computeCodexBudgetMetrics(34_000);
    expect(exceeded.percentUsed).toBeGreaterThan(100);
    expect(exceeded.barPercent).toBe(100);
    expect(exceeded.severity).toBe('exceeded');
    expect(exceeded.remainingBytes).toBe(-1_232);
  });

  it('detects staleness from review_after relative to reference timestamp', () => {
    const nowMs = Date.parse('2026-12-14T12:00:00.000Z');

    const noReview = makeDecision({ status: 'active', review_after: null });
    expect(isDecisionStale(noReview, nowMs)).toBe(false);

    const fresh = makeDecision({
      status: 'active',
      review_after: '2027-01-10T00:00:00.000Z',
    });
    expect(isDecisionStale(fresh, nowMs)).toBe(false);

    const overdue = makeDecision({
      status: 'active',
      review_after: '2026-12-10T00:00:00.000Z',
    });
    expect(isDecisionStale(overdue, nowMs)).toBe(true);

    const exactBoundary = makeDecision({
      status: 'active',
      review_after: '2026-12-14T12:00:00.000Z',
    });
    expect(isDecisionStale(exactBoundary, nowMs)).toBe(true);

    const retiredPast = makeDecision({
      status: 'retired',
      review_after: '2026-01-01T00:00:00.000Z',
    });
    expect(isDecisionStale(retiredPast, nowMs)).toBe(false);
  });

  it('formats canonical rule statements with optional scope target', () => {
    const globalRule = makeDecision({
      scope: 'global',
      scope_target: null,
      rule_kind: 'require',
      rule_key: 'tests-before-done',
      rule_value: 'true',
    });
    expect(formatRuleStatement(globalRule)).toBe(
      '[global] require tests-before-done = true',
    );

    const deptRule = makeDecision({
      scope: 'department',
      scope_target: 'art',
      rule_kind: 'allow',
      rule_key: 'preferred_tier',
      rule_value: 'neon',
    });
    expect(formatRuleStatement(deptRule)).toBe(
      '[department:art] allow preferred_tier = neon',
    );
  });
});

describe('DecisionsBoard static markup rendering', () => {
  it('renders DitherTransition decision_approved trigger on active cards and blocking UI on conflict cards', () => {
    const fixedNow = Date.parse('2026-12-14T12:00:00.000Z');
    const demoDecisions = createDemoDecisions(fixedNow);

    const markup = renderToStaticMarkup(
      createElement(DecisionsBoard, {
        initialDecisions: demoDecisions,
        initialBytesUsed: 29_100,
        rgbFringe: true,
      }),
    );

    // 4 governance lanes
    expect(markup).toContain('Proposed lane');
    expect(markup).toContain('Conflict lane');
    expect(markup).toContain('Active lane');
    expect(markup).toContain('Drift lane');

    // DitherTransition trigger on approved (active) decision cards (idle on initial mount)
    expect(markup).toContain('data-dither-trigger="decision_approved"');
    expect(markup).toContain('data-dither-trigger="none"');
    expect(markup).toContain('data-dither-fringe="on"');
    expect(markup).not.toContain('data-dither-phase="pending"');
    expect(markup).not.toContain('<canvas');

    // Conflict blocking UI & disabled Approve button
    expect(markup).toContain('Blocking Conflict');
    expect(markup).toContain('Approval Locked');
    expect(markup).toContain('dec_prefer_cheap_models');
    expect(markup).toContain('Approve Blocked');
    expect(markup).toContain('aria-disabled="true"');

    // Drift lane highlights on-disk hash mismatch
    expect(markup).toContain('On-Disk Hash Mismatch');
    expect(markup).toContain('drift:AGENTS.md');

    // Active cards expose Retire control
    expect(markup).toContain('Retire');

    // Staleness indicator and actor types
    expect(markup).toContain('STALE');
    expect(markup).toContain('agent');
    expect(markup).toContain('user');

    // 32 KiB Codex budget meter in warning state (>85%)
    expect(markup).toContain('29,100 B / 32,768 B');
    expect(markup).toContain('data-budget-severity="warning"');

    // Pre-Work Governance Gate callout renders when proposed/conflict decisions exist
    expect(markup).toContain('Pre-Work Governance Gate');
    expect(markup).toContain('data-governance-gate="blocked"');
    expect(markup).toContain('data-gate-severity="conflict"');
    expect(markup).toContain('claim_task');
    expect(markup).toContain('4 awaiting resolution');
    expect(markup).toContain('3 global/repo blockers');
  });

  it('switches budget meter to exceeded severity above 100% and hides governance gate when no pending decisions exist', () => {
    const activeOnly = [
      makeDecision({
        id: 'dec_large',
        status: 'active',
        approved_by: 'local-operator',
        approved_at: '2026-12-14T00:00:00.000Z',
      }),
    ];

    const markup = renderToStaticMarkup(
      createElement(DecisionsBoard, {
        initialDecisions: activeOnly,
        initialBytesUsed: 33_500,
        budgetBytes: 32_768,
      }),
    );

    expect(markup).toContain('33,500 B / 32,768 B');
    expect(markup).toContain('data-budget-severity="exceeded"');
    expect(markup).toContain('Budget exceeded (&gt;100%)');
    expect(markup).not.toContain('data-governance-gate="blocked"');
  });

  it('detects newly arrived or newly pending SSE decisions between snapshots', () => {
    const existingActive = makeDecision({ id: 'dec_act', status: 'active' });
    const existingProposed = makeDecision({ id: 'dec_prop', status: 'proposed' });
    const existingRetired = makeDecision({ id: 'dec_ret', status: 'retired' });

    const arrivedProposed = makeDecision({ id: 'dec_new_sse', status: 'proposed' });
    const arrivedConflict = makeDecision({
      id: 'dec_ret',
      status: 'conflict',
      conflicts_with_id: 'dec_act',
    });

    const arrived = detectNewlyArrivedDecisionIds(
      [existingActive, existingProposed, existingRetired],
      [existingActive, existingProposed, arrivedProposed, arrivedConflict],
    );

    expect(arrived).toEqual(['dec_new_sse', 'dec_ret']);
  });

  it('celebrates only proposed/conflict -> active decision transitions and respects rgbFringe prop', () => {
    expect(shouldCelebrateDecisionApproved(undefined, 'active')).toBe(false);
    expect(shouldCelebrateDecisionApproved('active', 'active')).toBe(false);
    expect(shouldCelebrateDecisionApproved('proposed', 'retired')).toBe(false);
    expect(shouldCelebrateDecisionApproved('proposed', 'active')).toBe(true);
    expect(shouldCelebrateDecisionApproved('conflict', 'active')).toBe(true);

    const prevMap = new Map<string, string>([
      ['dec_existing_active', 'active'],
      ['dec_approved_now', 'proposed'],
      ['dec_conflict_resolved', 'conflict'],
      ['dec_retired', 'proposed'],
    ]);
    const celebrated = detectTransitionCelebrationKeys(
      prevMap,
      [
        {
          id: 'dec_existing_active',
          state: 'active',
          celebrationKey: 'dec_existing_active:active:2',
        },
        {
          id: 'dec_approved_now',
          state: 'active',
          celebrationKey: 'dec_approved_now:active:2',
        },
        {
          id: 'dec_conflict_resolved',
          state: 'active',
          celebrationKey: 'dec_conflict_resolved:active:2',
        },
        {
          id: 'dec_retired',
          state: 'retired',
          celebrationKey: 'dec_retired:active:2',
        },
      ],
      shouldCelebrateDecisionApproved,
    );
    expect(celebrated).toEqual([
      'dec_approved_now:active:2',
      'dec_conflict_resolved:active:2',
    ]);

    const fringeOffMarkup = renderToStaticMarkup(
      createElement(DecisionsBoard, {
        initialDecisions: [makeDecision({ id: 'dec_a', status: 'active' })],
        rgbFringe: false,
      }),
    );
    expect(fringeOffMarkup).toContain('data-dither-fringe="off"');
    expect(fringeOffMarkup).not.toContain('data-dither-fringe="on"');
  });
});
