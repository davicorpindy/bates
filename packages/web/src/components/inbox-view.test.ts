import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App, resolveInitialActiveView } from '../App.js';
import type { InboxItem } from '../api/client.js';
import { InboxBell } from './InboxBell.js';
import { InboxView, partitionInboxItems, stepInboxItem } from './InboxView.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

function makeInboxItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    project_id: 'proj_alpha',
    project_name: 'Alpha',
    card_id: 'c_1',
    display_id: 'AL-01',
    title: 'Sample Inbox Item',
    column: 'review',
    priority: 'P1',
    rank: '000010',
    version: 2,
    attention_type: 'review',
    active_lease_agent_id: null,
    review_verdict: null,
    question_text: null,
    asked_at: null,
    asked_by: null,
    started_by: null,
    updated_at: '2026-12-18T12:00:00.000Z',
    created_at: '2026-12-18T10:00:00.000Z',
    ...overrides,
  };
}

describe('UI-18 InboxView, InboxBell view link, and unified Approve behavior', () => {
  it('renders grouped sections (Waiting for You, Review, Proposed), one-off Approve/actions, stepping controls, and Approve All buttons', () => {
    const items: InboxItem[] = [
      makeInboxItem({
        card_id: 'c_prop',
        display_id: 'AL-03',
        title: 'Proposed task',
        column: 'backlog',
        attention_type: 'proposed',
        started_by: 'pm-bot',
      }),
      makeInboxItem({
        card_id: 'c_rev_unleased',
        display_id: 'AL-02',
        title: 'Unleased review task',
        column: 'review',
        attention_type: 'review',
        active_lease_agent_id: null,
      }),
      makeInboxItem({
        card_id: 'c_rev_leased',
        display_id: 'BT-04',
        project_id: 'proj_beta',
        project_name: 'Beta',
        title: 'Leased review task',
        column: 'review',
        attention_type: 'review',
        active_lease_agent_id: 'core-engineer',
      }),
      makeInboxItem({
        card_id: 'c_ask',
        display_id: 'BT-01',
        project_id: 'proj_beta',
        project_name: 'Beta',
        title: 'Question task',
        column: 'in_progress',
        priority: 'P0',
        attention_type: 'waiting_for_human',
        question_text: 'Keep strict mode?',
        asked_by: 'qa-verifier',
        asked_at: '2026-12-18T13:00:00.000Z',
      }),
    ];

    const markup = renderToStaticMarkup(
      createElement(InboxView, {
        items,
        selectedCardId: 'c_rev_unleased',
        onSelectItem: () => undefined,
        onRefresh: () => undefined,
        onReplyQuestion: () => undefined,
        onApproveReview: () => undefined,
        onRequestChanges: () => undefined,
        onApproveProposal: () => undefined,
        onWithdrawProposal: () => undefined,
        onApproveAllReviews: () => undefined,
        onApproveAllProposals: () => undefined,
        onApproveAll: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="inbox-view"');
    expect(markup).toContain('1 waiting · 2 review · 1 proposed');
    expect(markup).toContain('data-testid="inbox-step-prev"');
    expect(markup).toContain('data-testid="inbox-step-next"');
    expect(markup).toContain('data-testid="inbox-approve-all-button"');
    expect(markup).toContain('Approve All (3)');

    // 3 sections in order: Waiting -> Review -> Proposed
    const waitingIdx = markup.indexOf('data-testid="inbox-section-waiting"');
    const reviewIdx = markup.indexOf('data-testid="inbox-section-review"');
    const proposedIdx = markup.indexOf('data-testid="inbox-section-proposed"');
    expect(waitingIdx).toBeGreaterThan(-1);
    expect(reviewIdx).toBeGreaterThan(waitingIdx);
    expect(proposedIdx).toBeGreaterThan(reviewIdx);

    // Waiting controls
    expect(markup).toContain('Keep strict mode?');
    expect(markup).toContain('data-testid="inbox-reply-c_ask"');

    // Review controls + lease hints + Approve All Review
    expect(markup).toContain('data-testid="inbox-approve-all-review"');
    expect(markup).toContain('Approve All Review (2)');
    expect(markup).toContain('data-testid="inbox-approve-c_rev_unleased"');
    expect(markup).toContain('data-testid="inbox-request-changes-c_rev_unleased"');
    expect(markup).toContain('Unleased · moves to Done');
    expect(markup).toContain('Leased to core-engineer · agent closes out');

    // Proposed controls + Approve All Proposed
    expect(markup).toContain('data-testid="inbox-approve-all-proposed"');
    expect(markup).toContain('Approve All Proposed (1)');
    expect(markup).toContain('data-testid="inbox-approve-c_prop"');
    expect(markup).toContain('data-testid="inbox-withdraw-c_prop"');
  });

  it('renders empty state and omits Approve All buttons when inbox is empty', () => {
    const markup = renderToStaticMarkup(
      createElement(InboxView, {
        items: [],
        onSelectItem: () => undefined,
        onReplyQuestion: () => undefined,
        onApproveReview: () => undefined,
        onRequestChanges: () => undefined,
        onApproveProposal: () => undefined,
        onWithdrawProposal: () => undefined,
        onApproveAllReviews: () => undefined,
        onApproveAllProposals: () => undefined,
        onApproveAll: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="inbox-empty-state"');
    expect(markup).toContain('All clear across registered boards.');
    expect(markup).not.toContain('data-testid="inbox-approve-all-button"');
    expect(markup).not.toContain('data-testid="inbox-approve-all-review"');
    expect(markup).not.toContain('data-testid="inbox-approve-all-proposed"');
  });

  it('partitions and steps through inbox cards cleanly', () => {
    const items = [
      makeInboxItem({ card_id: 'p1', attention_type: 'proposed', column: 'backlog' }),
      makeInboxItem({ card_id: 'w1', attention_type: 'waiting_for_human', column: 'in_progress' }),
      makeInboxItem({ card_id: 'r1', attention_type: 'review', column: 'review' }),
    ];

    const partitioned = partitionInboxItems(items);
    expect(partitioned.ordered.map((i) => i.card_id)).toEqual(['w1', 'r1', 'p1']);
    expect(partitioned.waiting.map((i) => i.card_id)).toEqual(['w1']);
    expect(partitioned.review.map((i) => i.card_id)).toEqual(['r1']);
    expect(partitioned.proposed.map((i) => i.card_id)).toEqual(['p1']);
    expect(partitioned.approvable.map((i) => i.card_id)).toEqual(['r1', 'p1']);

    expect(stepInboxItem(partitioned.ordered, null, 'next')?.card_id).toBe('w1');
    expect(stepInboxItem(partitioned.ordered, null, 'prev')?.card_id).toBe('p1');
    expect(stepInboxItem(partitioned.ordered, 'w1', 'next')?.card_id).toBe('r1');
    expect(stepInboxItem(partitioned.ordered, 'p1', 'next')?.card_id).toBe('w1');
    expect(stepInboxItem(partitioned.ordered, 'w1', 'prev')?.card_id).toBe('p1');
    expect(stepInboxItem([], null, 'next')).toBeNull();
  });

  it('renders Open Inbox view button in InboxBell popover and Inbox nav in App sidebar', () => {
    const bellMarkup = renderToStaticMarkup(
      createElement(InboxBell, {
        items: [],
        initialOpen: true,
        onSelectItem: () => undefined,
        onOpenInboxView: () => undefined,
      }),
    );
    expect(bellMarkup).toContain('data-testid="open-inbox-view-button"');
    expect(bellMarkup).toContain('Open Inbox view');

    expect(resolveInitialActiveView('inbox')).toBe('inbox');

    const appMarkup = renderToStaticMarkup(createElement(App));
    expect(appMarkup).toContain('Inbox');
    expect(appMarkup).toContain('>I</kbd>');
  });

  it('keeps InboxView.tsx free of hardcoded hex colors and rgba() values', () => {
    const src = readFileSync(resolve(THIS_DIR, 'InboxView.tsx'), 'utf8');
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/rgba\s*\(/i);
  });
});
