import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Decision, PendingDecisionSummary } from '@bates/core';
import {
  GovernanceBanner,
  countPendingDecisions,
  formatDecisionAlertToast,
  getPendingDecisions,
} from './GovernanceBanner.js';
import { shouldTriggerLiveEventSideEffects } from '../App.js';

function makeDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_sample',
    title: 'Sample governance decision',
    rationale: 'Ensure deterministic policy enforcement.',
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

describe('GovernanceBanner pure helpers', () => {
  it('filters pending decisions and orders conflicts before proposed while preserving order', () => {
    const active = makeDecision({ id: 'dec_act', status: 'active' });
    const retired = makeDecision({ id: 'dec_ret', status: 'retired' });
    const prop1 = makeDecision({ id: 'dec_p1', status: 'proposed' });
    const conf1 = makeDecision({
      id: 'dec_c1',
      status: 'conflict',
      conflicts_with_id: 'dec_act',
    });
    const prop2 = makeDecision({ id: 'dec_p2', status: 'proposed' });
    const conf2 = makeDecision({
      id: 'dec_c2',
      status: 'conflict',
      conflicts_with_id: 'dec_act',
    });

    const ordered = getPendingDecisions([
      active,
      prop1,
      conf1,
      retired,
      prop2,
      conf2,
    ]);

    expect(ordered.map((d) => d.id)).toEqual([
      'dec_c1',
      'dec_c2',
      'dec_p1',
      'dec_p2',
    ]);
  });

  it('counts pending proposed and conflict decisions accurately', () => {
    expect(countPendingDecisions([])).toEqual({
      total: 0,
      proposed: 0,
      conflict: 0,
    });

    const counts = countPendingDecisions([
      makeDecision({ id: 'd1', status: 'active' }),
      makeDecision({ id: 'd2', status: 'retired' }),
      makeDecision({ id: 'd3', status: 'proposed' }),
      makeDecision({ id: 'd4', status: 'proposed' }),
      makeDecision({ id: 'd5', status: 'conflict' }),
    ]);

    expect(counts).toEqual({
      total: 3,
      proposed: 2,
      conflict: 1,
    });
  });

  it('formats live SSE toast alerts for decision.proposed and decision.conflict', () => {
    expect(
      formatDecisionAlertToast('decision.proposed', 'Enforce strict typecheck'),
    ).toBe(
      'Governance decision proposed: "Enforce strict typecheck" — card claiming is gated until approved',
    );
    expect(formatDecisionAlertToast('decision.proposed')).toBe(
      'New governance decision proposed — card claiming is gated until approved',
    );

    expect(
      formatDecisionAlertToast('decision.conflict', 'Override cheap tier'),
    ).toBe(
      'Governance conflict detected: "Override cheap tier" — resolve in Decisions to unblock card claims',
    );
    expect(formatDecisionAlertToast('decision.conflict', '   ')).toBe(
      'Governance conflict detected — resolve in Decisions to unblock card claims',
    );

    expect(formatDecisionAlertToast('decision.approved', 'Strict gate')).toBe(
      'Governance decision approved: "Strict gate"',
    );
    expect(formatDecisionAlertToast('decision.retired')).toBe(
      'Governance decision retired',
    );
  });
});

describe('GovernanceBanner markup rendering', () => {
  it('returns empty markup (null) when zero pending decisions exist', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [],
        onOpenDecisions: vi.fn(),
      }),
    );
    expect(emptyHtml).toBe('');

    const activeAndRetiredHtml = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [
          makeDecision({ id: 'dec_act', status: 'active' }),
          makeDecision({ id: 'dec_ret', status: 'retired' }),
        ],
        onOpenDecisions: vi.fn(),
      }),
    );
    expect(activeAndRetiredHtml).toBe('');
  });

  it('renders amber alert bar for proposed-only decisions with up to 2 previews and CTA button', () => {
    const html = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [
          makeDecision({
            id: 'dec_p1',
            status: 'proposed',
            scope: 'global',
            title: 'Require receipt before Done',
            version: 2,
          }),
          makeDecision({
            id: 'dec_p2',
            status: 'proposed',
            scope: 'repo',
            scope_target: 'bureauhaus',
            title: 'Enforce strict typecheck',
            version: 1,
          }),
          makeDecision({
            id: 'dec_p3',
            status: 'proposed',
            scope: 'department',
            scope_target: 'core',
            title: 'Third hidden decision',
            version: 1,
          }),
        ],
        onOpenDecisions: vi.fn(),
        onQuickApprove: vi.fn(),
      }),
    );

    expect(html).toContain('data-governance-severity="proposed"');
    expect(html).toContain('data-pending-count="3"');
    expect(html).toContain(
      '3 Governance Decisions Awaiting Approval — Card claiming is gated until resolved',
    );
    expect(html).toContain('Require receipt before Done');
    expect(html).toContain('global');
    expect(html).toContain('Enforce strict typecheck');
    expect(html).toContain('repo:bureauhaus');
    expect(html).not.toContain('Third hidden decision');
    expect(html).toContain('+1 more');
    expect(html).toContain('Review &amp; Approve Decisions');
    expect(html).toContain('Approve');
  });

  it('renders crimson conflict alert bar, prioritizes conflict preview first, and omits quick-approve on conflicts or versionless summaries', () => {
    const summaryProposed: PendingDecisionSummary = {
      id: 'dec_sum',
      title: 'Summary proposed rule',
      scope: 'global',
      scope_target: null,
      status: 'proposed',
      rule_kind: 'require',
      rule_key: 'summary-key',
    };
    const conflictDecision = makeDecision({
      id: 'dec_conf',
      status: 'conflict',
      scope: 'department',
      scope_target: 'core',
      title: 'Conflicting neon tier override',
      conflicts_with_id: 'dec_cheap',
      version: 1,
    });

    const html = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [summaryProposed, conflictDecision],
        onOpenDecisions: vi.fn(),
        onQuickApprove: vi.fn(),
      }),
    );

    expect(html).toContain('data-governance-severity="conflict"');
    expect(html).toContain('data-conflict-count="1"');
    expect(html).toContain('data-proposed-count="1"');
    expect(html).toContain('Conflict Gate');

    const conflictIdx = html.indexOf('data-governance-preview-id="dec_conf"');
    const proposedIdx = html.indexOf('data-governance-preview-id="dec_sum"');
    expect(conflictIdx).toBeGreaterThan(-1);
    expect(proposedIdx).toBeGreaterThan(conflictIdx);

    // Neither conflict nor versionless PendingDecisionSummary should render Quick Approve
    expect(html).not.toContain('>Approve</button>');
    expect(html).not.toContain('data-governance-quick-approve');
    expect(html).toContain('data-governance-resolve-conflict="dec_conf"');
    expect(html).toContain('Resolve Conflict');
  });

  it('renders accessible quick-approve buttons for proposed decisions with version and fires onQuickApprove', () => {
    const onQuickApprove = vi.fn();
    const onOpenDecisions = vi.fn();
    const proposed = makeDecision({
      id: 'dec_qa_1',
      status: 'proposed',
      title: 'Enforce strict lint',
      version: 3,
    });

    const html = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [proposed],
        onOpenDecisions,
        onQuickApprove,
      }),
    );
    expect(html).toContain('data-governance-quick-approve="dec_qa_1"');
    expect(html).toContain('aria-label="Approve Enforce strict lint"');

    const approvingHtml = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [proposed],
        onOpenDecisions,
        onQuickApprove,
        approvingId: 'dec_qa_1',
      }),
    );
    expect(approvingHtml).toContain('disabled=""');
    expect(approvingHtml).toContain('Approving…');

    // Without onQuickApprove callback, quick-approve button is omitted
    const noHandlerHtml = renderToStaticMarkup(
      createElement(GovernanceBanner, {
        decisions: [proposed],
        onOpenDecisions,
      }),
    );
    expect(noHandlerHtml).not.toContain('data-governance-quick-approve');

    // Walk rendered React element tree to invoke the quick-approve button handler directly
    const tree = GovernanceBanner({
      decisions: [proposed],
      onOpenDecisions,
      onQuickApprove,
    });
    const findButtons = (node: ReactNode): Array<Record<string, unknown>> => {
      if (!node || typeof node !== 'object') {
        return [];
      }
      if (Array.isArray(node)) {
        return node.flatMap(findButtons);
      }
      if (!isValidElement(node)) {
        return [];
      }
      const props = node.props as Record<string, unknown>;
      const own = node.type === 'button' ? [props] : [];
      return [...own, ...findButtons(props.children as ReactNode)];
    };

    const buttons = findButtons(tree);
    const approveBtn = buttons.find((b) => b['data-governance-quick-approve'] === 'dec_qa_1');
    expect(approveBtn).toBeDefined();
    (approveBtn?.onClick as (() => void) | undefined)?.();
    expect(onQuickApprove).toHaveBeenCalledTimes(1);
    expect(onQuickApprove).toHaveBeenCalledWith('dec_qa_1', 3);
  });
});

describe('shouldTriggerLiveEventSideEffects', () => {
  it('suppresses replayed historical events at or below the high-water seq', () => {
    expect(shouldTriggerLiveEventSideEffects(0, 0)).toBe(false);
    expect(shouldTriggerLiveEventSideEffects(15, 20)).toBe(false);
    expect(shouldTriggerLiveEventSideEffects(20, 20)).toBe(false);
  });

  it('triggers side effects for genuinely new live events above the high-water seq', () => {
    expect(shouldTriggerLiveEventSideEffects(1, 0)).toBe(true);
    expect(shouldTriggerLiveEventSideEffects(21, 20)).toBe(true);
  });

  it('does not re-trigger on duplicate replay after advancing the high-water seq', () => {
    let highWaterSeq = 20;
    const triggered: number[] = [];

    for (const seq of [18, 20, 21, 21, 20, 22]) {
      if (shouldTriggerLiveEventSideEffects(seq, highWaterSeq)) {
        highWaterSeq = seq;
        triggered.push(seq);
      }
    }

    expect(triggered).toEqual([21, 22]);
    expect(highWaterSeq).toBe(22);
  });

  it('returns false for non-finite or invalid eventSeq values', () => {
    expect(shouldTriggerLiveEventSideEffects(Number.NaN, 0)).toBe(false);
    expect(shouldTriggerLiveEventSideEffects(Number.POSITIVE_INFINITY, 0)).toBe(false);
    expect(shouldTriggerLiveEventSideEffects(Number.NEGATIVE_INFINITY, 0)).toBe(false);
  });
});
