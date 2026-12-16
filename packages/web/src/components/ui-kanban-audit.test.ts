import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { EventRecord } from '@bates/core';
import {
  type BoardCardView,
  cardToView,
  createDemoBoardData,
} from '../api/client.js';
import { ActivityLog } from './ActivityLog.js';
import { CardModal, NewCardModal } from './CardModal.js';
import { OpsBoard } from './OpsBoard.js';

function makeAuditCard(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: overrides.id ?? 't_init_schema',
    title: overrides.title ?? 'Verify non-clipping badges and alignment',
    description: 'Audit card description',
    column: overrides.column ?? 'ready',
    priority: overrides.priority ?? 'P0',
    rank: overrides.rank ?? '000010',
    department: overrides.department ?? 'release',
    repo: 'bates',
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: 'v1.3.0',
    semver_bump: 'minor',
    version: overrides.version ?? 2,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['ui'],
    metadata_json: '{}',
    group_id: 'grp_ui',
    display_seq: 1,
    display_id: overrides.display_id ?? 'TOKENS-02',
    waiting_for_human: false,
    question_text: null,
    asked_at: null,
    asked_by: null,
    started_by: null,
    manual_order: 0,
    yolo_mode: overrides.yolo_mode ?? 'off',
    derived_blocked: false,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  });
  return { ...base, ...overrides };
}

describe('UI-02 Kanban alignment, non-clipping badges, ActivityLog flex-sibling, and modal tokens', () => {
  it('aligns all 5 Kanban column headers and keeps + New inline in Proposed header without wrapping Approve all proposals inside the header', () => {
    const demo = createDemoBoardData(1_700_000_000_000);
    const proposal = makeAuditCard({
      id: 'card_prop_1',
      display_id: 'UI-01',
      column: 'backlog',
      priority: 'P0',
      department: 'ui',
    });

    const markup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [proposal, ...demo.cards.filter((c) => c.column !== 'done')],
        agents: demo.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onApproveAllProposals: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );

    const columnHeaders = markup.match(/<header class="flex min-h-\[3\.5rem\] shrink-0 items-center justify-between gap-2 border-b[^"]*">[\s\S]*?<\/header>/g) ?? [];
    expect(columnHeaders).toHaveLength(5);

    const proposedHeader = columnHeaders[0]!;
    expect(proposedHeader).toContain('Proposed');
    expect(proposedHeader).toContain('>New</button>');
    expect(proposedHeader).not.toContain('Approve all proposals');
    // + New sits on the title line above the full-width subtitle so "Awaiting human approval" never clips
    expect(proposedHeader).toMatch(
      /Proposed[\s\S]*?>New<\/button>[\s\S]*?Awaiting human approval/,
    );

    // Approve all proposals lives in the top controls bar, preserving baseline alignment across all 5 headers and empty Drop card here zones
    expect(markup).toContain('data-testid="approve-all-proposals-btn"');
    expect(markup).toContain('Drop card here');
    expect(markup).toContain('id="col-tabs"');
    expect(markup).toContain('bh-touch-target');

    // Assignments/controls bar wraps cleanly and 5-column desktop Kanban grid enforces min-w-[1020px] inside overflow-x-auto
    expect(markup).toContain('flex min-w-0 flex-1 basis-[280px] flex-wrap items-center gap-2');
    expect(markup).toContain('md:min-w-[1020px] md:grid-cols-5');
    expect(markup).not.toContain('md:grid-cols-5 lg:min-w-0');
  });

  it('renders non-clipping display IDs, priority pills (--bh-priority-*), and department pills without truncate/min-w-0', () => {
    const demo = createDemoBoardData(1_700_000_000_000);
    const cards: BoardCardView[] = [
      makeAuditCard({
        id: 't_init_schema',
        display_id: 't_init_schema',
        column: 'ready',
        priority: 'P0',
        department: 'release',
        yolo_mode: 'yolo',
      }),
      makeAuditCard({
        id: 'card_tokens_02',
        display_id: 'TOKENS-02',
        column: 'in_progress',
        priority: 'P1',
        department: 'core',
        yolo_mode: 'yolo_before',
      }),
      makeAuditCard({
        id: 'card_done_01',
        display_id: 'UI-02',
        column: 'done',
        priority: 'P2',
        department: 'ui',
      }),
    ];

    const markup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards,
        agents: demo.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );

    const displayIdMatches = markup.match(/<span[^>]*data-testid="card-display-id"[^>]*>/g) ?? [];
    expect(displayIdMatches).toHaveLength(3);
    for (const tag of displayIdMatches) {
      expect(tag).toContain('whitespace-nowrap');
      expect(tag).toContain('shrink-0');
      expect(tag).toContain('text-xs');
      expect(tag).toContain('tabular-nums');
      expect(tag).not.toContain('truncate');
    }

    const deptMatches = markup.match(/<span[^>]*data-testid="card-department-pill"[^>]*>/g) ?? [];
    expect(deptMatches).toHaveLength(3);
    for (const tag of deptMatches) {
      expect(tag).toContain('whitespace-nowrap');
      expect(tag).toContain('shrink-0');
      expect(tag).toContain('text-xs');
      expect(tag).toContain('tabular-nums');
      expect(tag).not.toContain('truncate');
    }

    const priorityMatches = markup.match(/<span[^>]*data-testid="card-priority-pill"[^>]*>/g) ?? [];
    expect(priorityMatches).toHaveLength(3);
    for (const tag of priorityMatches) {
      expect(tag).toContain('whitespace-nowrap');
      expect(tag).toContain('shrink-0');
      expect(tag).toContain('text-xs');
      expect(tag).toContain('tabular-nums');
      expect(tag).not.toContain('truncate');
    }

    expect(markup).toContain('var(--bh-priority-p0)');
    expect(markup).toContain('var(--bh-priority-p0-bg)');
    expect(markup).toContain('var(--bh-priority-p1)');
    expect(markup).toContain('var(--bh-priority-p1-bg)');
    expect(markup).toContain('var(--bh-priority-p2)');
    expect(markup).toContain('var(--bh-priority-p2-bg)');
    expect(markup).toContain('data-dither-trigger="card_done"');
    expect(markup).toContain('t_init_schema');
    expect(markup).toContain('TOKENS-02');
    expect(markup).toContain('UI-02');
  });

  it('renders ActivityLog as a flex-sibling collapsible side panel without desktop fixed overlay or raw glyphs', () => {
    const events: EventRecord[] = [
      {
        seq: 50,
        id: 'evt_50',
        event_type: 'card.moved',
        entity_type: 'card',
        entity_id: 'UI-02',
        actor_type: 'agent',
        actor_id: 'ui-kanban-eng',
        agent_model: null,
        session_id: null,
        idempotency_key: null,
        before_json: null,
        after_json: null,
        payload_json: '{}',
        created_at: '2026-12-16T20:00:00.000Z',
      },
    ];

    const collapsedMarkup = renderToStaticMarkup(
      createElement(ActivityLog, {
        events,
        connectionMode: 'live',
        latestEventSeq: 50,
        collapsed: true,
        onToggleCollapse: () => undefined,
        onSelectCardId: () => undefined,
      }),
    );

    expect(collapsedMarkup).toContain('lg:w-11');
    expect(collapsedMarkup).toContain('shrink-0');
    expect(collapsedMarkup).toContain('lg:border-l');
    expect(collapsedMarkup).toContain('bg-[var(--bh-bg-surface)]');
    expect(collapsedMarkup).not.toContain('fixed ');
    expect(collapsedMarkup).toContain('Log · 1');
    expect(collapsedMarkup).toContain('<svg');
    expect(collapsedMarkup).not.toContain('▸');

    const expandedMarkup = renderToStaticMarkup(
      createElement(ActivityLog, {
        events,
        connectionMode: 'live',
        latestEventSeq: 50,
        collapsed: false,
        onToggleCollapse: () => undefined,
        onSelectCardId: () => undefined,
      }),
    );

    expect(expandedMarkup).toContain('bg-[var(--bh-scrim)]');
    expect(expandedMarkup).toContain('lg:hidden');
    expect(expandedMarkup).toContain('lg:static');
    expect(expandedMarkup).toContain('lg:w-80');
    expect(expandedMarkup).toContain('lg:h-full');
    expect(expandedMarkup).toContain('shrink-0');
    expect(expandedMarkup).toContain('flex-col');
    expect(expandedMarkup).toContain('border-l');
    expect(expandedMarkup).toContain('var(--bh-state-todo)');
    expect(expandedMarkup).not.toContain('#2bb3a3');
    expect(expandedMarkup).not.toContain('#e07a63');
    expect(expandedMarkup).not.toContain('#e0a63e');
  });

  it('uses semantic --bh-* tokens and --bh-scrim backdrop in CardModal and NewCardModal', () => {
    const card = makeAuditCard({ column: 'review', priority: 'P0' });
    const modalMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(modalMarkup).toContain('bg-[var(--bh-scrim)]');
    expect(modalMarkup).not.toContain('bg-black/75');
    expect(modalMarkup).toContain('var(--bh-priority-p0)');
    expect(modalMarkup).toContain('var(--bh-priority-p0-bg)');
    expect(modalMarkup).toContain('var(--bh-on-accent)');
    expect(modalMarkup).not.toContain('#2bb3a3');
    expect(modalMarkup).not.toContain('#e07a63');
    expect(modalMarkup).not.toContain('#e0a63e');

    const newCardMarkup = renderToStaticMarkup(
      createElement(NewCardModal, {
        departments: [{ id: 'ui', name: 'UI' }],
        submitting: false,
        errorMessage: 'Validation failed',
        onClose: () => undefined,
        onSubmit: async () => undefined,
      }),
    );

    expect(newCardMarkup).toContain('bg-[var(--bh-scrim)]');
    expect(newCardMarkup).not.toContain('bg-black/75');
    expect(newCardMarkup).toContain('var(--bh-on-accent)');
    expect(newCardMarkup).toContain('var(--bh-state-blocked)');
    expect(newCardMarkup).not.toContain('#2bb3a3');
    expect(newCardMarkup).not.toContain('#e07a63');
  });
});
