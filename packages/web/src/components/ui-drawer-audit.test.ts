import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type BoardCardView, cardToView } from '../api/client.js';
import { TaskDrawer } from './TaskDrawer.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const TASK_DRAWER_SOURCE = readFileSync(resolve(THIS_DIR, 'TaskDrawer.tsx'), 'utf8');

function makeDrawerCard(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: overrides.id ?? 'card_e56673e043ab45fbba2b55a8f6910b33',
    title: overrides.title ?? 'Right-Docked TaskDrawer, Refined Backdrop & Compact Action Bar',
    description:
      overrides.description ??
      'Summary\n\n- [ ] Right dock\n- [x] Tokenize colors\n\nDone criteria.',
    column: overrides.column ?? 'in_progress',
    priority: overrides.priority ?? 'P1',
    rank: overrides.rank ?? '000010',
    department: overrides.department ?? 'core',
    repo: 'bates',
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: 'v1.3.0',
    semver_bump: 'minor',
    version: overrides.version ?? 3,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['ui-04'],
    metadata_json: '{}',
    group_id: overrides.group_id ?? 'grp_ui',
    display_seq: overrides.display_seq ?? 4,
    display_id: overrides.display_id ?? 'UI-04',
    waiting_for_human: overrides.waiting_for_human ?? false,
    question_text: overrides.question_text ?? null,
    asked_at: overrides.asked_at ?? null,
    asked_by: overrides.asked_by ?? null,
    started_by: overrides.started_by ?? null,
    manual_order: overrides.manual_order ?? 0,
    yolo_mode: overrides.yolo_mode ?? 'off',
    derived_blocked: overrides.derived_blocked ?? false,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  });
  return { ...base, ...overrides };
}

function renderDrawer(card: BoardCardView): string {
  return renderToStaticMarkup(
    createElement(TaskDrawer, {
      card,
      allCards: [card],
      groups: [],
      dependencies: [],
      receipts: [],
      artifacts: [],
      apiBaseUrl: '',
      isPreviewMode: true,
      nowMs: 1_700_000_000_000,
      onClose: () => undefined,
      onMoveColumn: () => undefined,
      onApproveProposal: () => undefined,
      onWithdrawProposal: () => undefined,
      onStartTask: () => undefined,
      onFinishCard: () => undefined,
      onAskHuman: () => undefined,
      onSetYoloMode: () => undefined,
    }),
  );
}

describe('UI-04 TaskDrawer Right-Docked Panel, Token Hygiene & Compact Action Strip', () => {
  it('contains zero hardcoded hex, rgba/rgb, or bg-black colors in TaskDrawer.tsx', () => {
    const hexMatches = TASK_DRAWER_SOURCE.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexMatches).toEqual([]);

    const rgbaMatches = TASK_DRAWER_SOURCE.match(/rgba?\s*\(/gi) ?? [];
    expect(rgbaMatches).toEqual([]);

    expect(TASK_DRAWER_SOURCE).not.toMatch(/\bbg-black\//);
  });

  it('docks TaskDrawer on the right with --bh-scrim backdrop and mobile full sheet classes', () => {
    const markup = renderDrawer(makeDrawerCard());

    expect(markup).toContain('data-testid="task-drawer"');
    expect(markup).toContain('justify-end');
    expect(markup).toContain('bg-[var(--bh-scrim)]');
    expect(markup).toContain('backdrop-blur-[1px]');
    expect(markup).toContain('right-0 inset-y-0');
    expect(markup).toContain('w-full');
    expect(markup).toContain('sm:w-[480px]');
    expect(markup).toContain('lg:w-[540px]');
    expect(markup).toContain('border-l border-[var(--bh-border-strong)]');
    expect(markup).toContain('bg-[var(--bh-bg-surface)]');

    expect(markup).not.toContain('justify-start');
    expect(markup).not.toContain('left-0');
    expect(markup).not.toContain('border-r ');
  });

  it('renders sticky header with touch-target close button and non-clipping ID, priority, state, and UUID badges', () => {
    const markup = renderDrawer(makeDrawerCard({ priority: 'P0', column: 'ready' }));

    expect(markup).toContain('sticky top-0');
    expect(markup).toContain('aria-label="Close task drawer"');
    expect(markup).toContain('bh-touch-target');

    expect(markup).toContain('data-testid="drawer-display-id"');
    expect(markup).toContain('whitespace-nowrap');
    expect(markup).toContain('UI-04');

    expect(markup).toContain('data-testid="drawer-priority-badge"');
    expect(markup).toContain('var(--bh-priority-p0)');
    expect(markup).toContain('var(--bh-priority-p0-bg)');

    expect(markup).toContain('data-testid="drawer-state-badge"');
    expect(markup).toContain('var(--bh-state-todo)');

    expect(markup).toContain('data-testid="drawer-uuid-pill"');
    expect(markup).toContain('card_e56673e043ab45fbba2b55a8f6910b33');
    expect(markup).toContain('data-testid="checklist-progress"');
    expect(markup).toContain('1/2');
  });

  it('consolidates state transitions and YOLO toggles into one compact wrapped action strip without oversized wrapper cards', () => {
    const backlogMarkup = renderDrawer(makeDrawerCard({ column: 'backlog' }));
    expect(backlogMarkup).toContain('data-testid="drawer-action-strip"');
    expect(backlogMarkup).toContain('Approve Proposal');
    expect(backlogMarkup).toContain('Withdraw');
    expect(backlogMarkup).toContain('bg-[var(--bh-state-doing)]');
    expect(backlogMarkup).toContain('text-[var(--bh-on-accent)]');
    expect(backlogMarkup).toContain('YOLO up to here');
    expect(backlogMarkup).toContain('Stop before (yolo_before)');

    const readyMarkup = renderDrawer(makeDrawerCard({ column: 'ready' }));
    expect(readyMarkup).toContain('Start Task');
    expect(readyMarkup).toContain('Mark Done');

    const doingMarkup = renderDrawer(makeDrawerCard({ column: 'in_progress' }));
    expect(doingMarkup).toContain('Finish &amp; Submit');
    expect(doingMarkup).toContain('Pause');
    expect(doingMarkup).toContain('Ask Human');
    expect(doingMarkup).toContain('Mark Done');

    const doneMarkup = renderDrawer(makeDrawerCard({ column: 'done' }));
    expect(doneMarkup).toContain('data-testid="drawer-action-strip"');
    expect(doneMarkup).toContain('Reopen to To do');
    expect(doneMarkup).toContain('bg-[var(--bh-bg-elevated)]');
    expect(doneMarkup).toContain('hover:bg-[var(--bh-surface-hover)]');
    expect(doneMarkup).not.toContain('YOLO up to here');
  });
});
