import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CardDependency, Group } from '@bates/core';
import {
  ActiveView,
  STORAGE_ACTIVE_VIEW,
  STORAGE_THEME,
  resolveInitialActiveView,
  resolveInitialTheme,
} from '../App.js';
import {
  type BoardCardView,
  SSE_EVENT_TYPES,
  cardToView,
  createDemoBoardData,
} from '../api/client.js';
import { UNDO_LIMIT, type UndoStackState, pushUndoEntry } from '../hooks/useUndoStack.js';
import {
  GraphView,
  buildActionableTiers,
  buildGraphLayoutInput,
  mapCardColumnToGraphState,
} from './GraphView.js';
import { OpsBoard } from './OpsBoard.js';
import {
  TaskDrawer,
  formatCliPrompt,
  toggleMarkdownChecklistItem,
} from './TaskDrawer.js';

function makeCard(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: overrides.id ?? 'card_1',
    title: overrides.title ?? 'Sample Kanvas card',
    description:
      overrides.description ??
      'Overview\n\n- [ ] First check\n- [x] Second check\n\nDone criteria.',
    column: overrides.column ?? 'ready',
    priority: overrides.priority ?? 'P1',
    rank: overrides.rank ?? '000010',
    department: overrides.department ?? 'core',
    repo: 'bates',
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: 'v0.17.0',
    semver_bump: 'minor',
    version: overrides.version ?? 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['phase4b'],
    metadata_json: '{}',
    group_id: overrides.group_id ?? 'grp_core',
    display_seq: overrides.display_seq ?? 1,
    display_id: overrides.display_id ?? 'CORE-01',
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

describe('Phase 4b Unified @bates/web GraphView, 5-Column Kanban & TaskDrawer', () => {
  it('defaults activeView to graph, persists valid views & themes, and registers new SSE event types', () => {
    expect(STORAGE_ACTIVE_VIEW).toBe('bates.activeView');
    expect(STORAGE_THEME).toBe('bates.theme');

    const cases: Array<[string | null | undefined, ActiveView]> = [
      [undefined, 'graph'],
      [null, 'graph'],
      ['unknown', 'graph'],
      ['graph', 'graph'],
      ['board', 'board'],
      ['kanban', 'board'],
      ['decisions', 'decisions'],
      ['releases', 'releases'],
      ['studio', 'studio'],
    ];
    for (const [raw, expected] of cases) {
      expect(resolveInitialActiveView(raw)).toBe(expected);
    }

    expect(resolveInitialTheme(undefined)).toBe('dark');
    expect(resolveInitialTheme('dark')).toBe('dark');
    expect(resolveInitialTheme('light')).toBe('light');

    expect(SSE_EVENT_TYPES).toContain('group.created');
    expect(SSE_EVENT_TYPES).toContain('group.updated');
    expect(SSE_EVENT_TYPES).toContain('task_note.created');
    expect(SSE_EVENT_TYPES).toContain('task_note.updated');
    expect(SSE_EVENT_TYPES).toContain('task_note.deleted');
    expect(SSE_EVENT_TYPES).toContain('card.asked');
    expect(SSE_EVENT_TYPES).toContain('card.proposal_approved');
    expect(SSE_EVENT_TYPES).toContain('card.proposal_withdrawn');
    expect(SSE_EVENT_TYPES).toContain('proposal.approved');
  });

  it('builds @bates/graph layout inputs, actionable tiers, and renders GraphView with swimlanes, edges, visual cues, and folded done stubs', () => {
    const groups: Group[] = [
      {
        id: 'grp_core',
        name: 'Core Runtime',
        prefix: 'CORE',
        color: '#2bb3a3',
        position: 0,
        next_seq: 10,
        created_at: '2026-12-16T00:00:00.000Z',
        updated_at: '2026-12-16T00:00:00.000Z',
      },
    ];
    const cards: BoardCardView[] = [
      makeCard({ id: 'c_done_1', display_id: 'CORE-01', column: 'done', title: 'Done 1' }),
      makeCard({ id: 'c_done_2', display_id: 'CORE-02', column: 'done', title: 'Done 2' }),
      makeCard({ id: 'c_done_3', display_id: 'CORE-03', column: 'done', title: 'Done 3' }),
      makeCard({
        id: 'c_prop',
        display_id: 'CORE-04',
        column: 'backlog',
        title: 'Proposed task',
      }),
      makeCard({
        id: 'c_ask',
        display_id: 'CORE-05',
        column: 'in_progress',
        title: 'Asking task',
        waiting_for_human: true,
        question_text: 'Confirm API port?',
        started_by: 'claude-agent',
      }),
      makeCard({
        id: 'c_blk',
        display_id: 'CORE-06',
        column: 'ready',
        title: 'Blocked task',
        blocked_by: ['c_ask'],
        derived_blocked: true,
        yolo_mode: 'yolo',
      }),
      makeCard({
        id: 'c_stop',
        display_id: 'CORE-07',
        column: 'ready',
        title: 'Stop before task',
        blocked_by: ['c_blk'],
        derived_blocked: true,
        yolo_mode: 'yolo_before',
      }),
    ];
    const deps: CardDependency[] = [
      { card_id: 'c_blk', depends_on_id: 'c_ask', created_at: '2026-12-16T00:00:00.000Z' },
      { card_id: 'c_stop', depends_on_id: 'c_blk', created_at: '2026-12-16T00:00:00.000Z' },
    ];

    expect(mapCardColumnToGraphState('backlog')).toBe('proposed');
    expect(mapCardColumnToGraphState('ready')).toBe('todo');
    expect(mapCardColumnToGraphState('in_progress')).toBe('doing');
    expect(mapCardColumnToGraphState('review')).toBe('review');
    expect(mapCardColumnToGraphState('done')).toBe('done');

    const { tasks, graphGroups } = buildGraphLayoutInput(cards, groups, deps);
    expect(graphGroups).toHaveLength(1);
    expect(tasks).toHaveLength(7);

    const tiers = buildActionableTiers(cards);
    expect(tiers[0]).toEqual(['c_ask']);

    const markup = renderToStaticMarkup(
      createElement(GraphView, {
        cards,
        groups,
        dependencies: deps,
        selectedCardId: 'c_ask',
        selectedCardIds: new Set(['c_blk']),
        onSelectCard: () => undefined,
        onToggleMultiSelect: () => undefined,
        onAddDependency: () => undefined,
        onRemoveDependency: () => undefined,
        onReorderGroup: () => undefined,
      }),
    );

    expect(markup).toContain('Core Runtime');
    expect(markup).toContain('3 done');
    expect(markup).toContain('bh-card-proposed');
    expect(markup).toContain('bh-card-asking');
    expect(markup).toContain('bh-card-blocked');
    expect(markup).toContain('bh-card-yolo');
    expect(markup).toContain('bh-card-yolo-stop');
    expect(markup).toContain('Waiting');
    expect(markup).toContain('YOLO');
    expect(markup).toContain('STOP');
    expect(markup).toContain('<svg');
    expect(markup).toContain('data-testid="yolo-chip"');
  });

  it('renders 5-column Kanban OpsBoard with Approve all proposals, multi-select bar, and mobile #col-tabs', () => {
    const demo = createDemoBoardData(1_700_000_000_000);
    const proposal = makeCard({
      id: 'prop_1',
      display_id: 'CORE-99',
      column: 'backlog',
      title: 'Agent proposal awaiting approval',
    });
    const askingDoing = makeCard({
      id: 'doing_human',
      display_id: 'UI-99',
      column: 'in_progress',
      title: 'Human-started card with question',
      started_by: 'human',
      waiting_for_human: true,
      question_text: 'Ship dark matte or light default?',
    });
    const cards = [proposal, askingDoing, ...demo.cards];

    const markup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards,
        agents: demo.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        selectedCardIds: new Set(['prop_1', 'doing_human']),
        onSelectCard: () => undefined,
        onToggleMultiSelect: () => undefined,
        onClearMultiSelect: () => undefined,
        onMoveCard: () => undefined,
        onApproveAllProposals: () => undefined,
        onBatchApprove: () => undefined,
        onBatchMarkDone: () => undefined,
        onBatchDeleteOrWithdraw: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );

    expect(markup).toContain('aria-label="Proposed column"');
    expect(markup).toContain('aria-label="To do column"');
    expect(markup).toContain('aria-label="Doing column"');
    expect(markup).toContain('aria-label="Review column"');
    expect(markup).toContain('aria-label="Done column"');
    expect(markup).toContain('Approve all proposals');
    expect(markup).toContain('Waiting for you');
    expect(markup).toContain('Human');
    expect(markup).toContain('id="col-tabs"');
    expect(markup).toContain('data-testid="multi-select-bar"');
    expect(markup).toContain('2 selected');
    expect(markup).toContain('Approve 1');
    expect(markup).toContain('Mark 2 done');
  });

  it('renders shared TaskDrawer with display ID, UUID copy, Waiting-for-you callout, CLI prompt, checklist, dependencies, and YOLO controls', () => {
    const target = makeCard({
      id: 'card_uuid_42',
      display_id: 'CORE-42',
      column: 'in_progress',
      title: 'Build TaskDrawer UI',
      waiting_for_human: true,
      question_text: 'Should drawer open on the left?',
      asked_by: 'ui-engineer',
      yolo_mode: 'yolo',
      blocked_by: ['card_dep_1'],
    });
    const upstream = makeCard({
      id: 'card_dep_1',
      display_id: 'CORE-01',
      column: 'ready',
      title: 'Upstream prerequisite',
    });
    const downstream = makeCard({
      id: 'card_child_1',
      display_id: 'CORE-43',
      column: 'backlog',
      title: 'Downstream verification',
    });

    const toggled = toggleMarkdownChecklistItem(
      '- [ ] First item\n- [x] Second item',
      0,
      true,
    );
    expect(toggled).toBe('- [x] First item\n- [x] Second item');
    expect(formatCliPrompt(target)).toBe('b8s work CORE-42 # Build TaskDrawer UI');

    const markup = renderToStaticMarkup(
      createElement(TaskDrawer, {
        card: target,
        allCards: [target, upstream, downstream],
        groups: [
          {
            id: 'grp_core',
            name: 'Core Runtime',
            prefix: 'CORE',
            color: '#2bb3a3',
            position: 0,
            next_seq: 44,
            created_at: '2026-12-16T00:00:00.000Z',
            updated_at: '2026-12-16T00:00:00.000Z',
          },
        ],
        dependencies: [
          {
            card_id: 'card_uuid_42',
            depends_on_id: 'card_dep_1',
            created_at: '2026-12-16T00:00:00.000Z',
          },
          {
            card_id: 'card_child_1',
            depends_on_id: 'card_uuid_42',
            created_at: '2026-12-16T00:00:00.000Z',
          },
        ],
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        onClose: () => undefined,
        onMoveColumn: () => undefined,
        onFinishCard: () => undefined,
        onAskHuman: () => undefined,
        onSetYoloMode: () => undefined,
        onAddDependency: () => undefined,
        onRemoveDependency: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="task-drawer"');
    expect(markup).toContain('CORE-42');
    expect(markup).toContain('card_uuid_42');
    expect(markup).toContain('data-testid="waiting-for-you-callout"');
    expect(markup).toContain('Should drawer open on the left?');
    expect(markup).toContain('Reply &amp; Resume');
    expect(markup).toContain('Finish &amp; Submit');
    expect(markup).toContain('b8s work CORE-42 # Build TaskDrawer UI');
    expect(markup).toContain('YOLO up to here');
    expect(markup).toContain('Stop before (yolo_before)');
    expect(markup).toContain('CORE-01');
    expect(markup).toContain('CORE-43');
    expect(markup).toContain('Notes (0)');
  });

  it('caps client-side undo stack at UNDO_LIMIT = 100 and clears redo on new mutation', () => {
    expect(UNDO_LIMIT).toBe(100);
    let state: UndoStackState = {
      undo: [],
      redo: [{ id: 'stale_redo', label: 'old', undo: () => undefined, redo: () => undefined }],
    };

    for (let i = 1; i <= 115; i += 1) {
      state = pushUndoEntry(state, {
        id: `entry_${String(i)}`,
        label: `Action ${String(i)}`,
        undo: () => undefined,
        redo: () => undefined,
      });
    }

    expect(state.undo).toHaveLength(100);
    expect(state.undo[0]?.id).toBe('entry_16');
    expect(state.undo[99]?.id).toBe('entry_115');
    expect(state.redo).toHaveLength(0);
  });
});
