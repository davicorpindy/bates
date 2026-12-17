import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CardDependency, Group } from '@bates/core';
import { type BoardCardView, cardToView } from '../api/client.js';
import { GraphView, type GraphViewProps } from './GraphView.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const GRAPH_VIEW_SOURCE = readFileSync(resolve(THIS_DIR, 'GraphView.tsx'), 'utf8');

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: overrides.id ?? 'grp_ui',
    name: overrides.name ?? 'Frontend',
    prefix: overrides.prefix ?? 'UI',
    color: overrides.color ?? '#2bb3a3',
    position: overrides.position ?? 0,
    next_seq: overrides.next_seq ?? 10,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  };
}

function makeCard(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: overrides.id ?? 'card_1',
    title: overrides.title ?? 'Sample graph card',
    description: overrides.description ?? 'Task description',
    column: overrides.column ?? 'ready',
    priority: overrides.priority ?? 'P1',
    rank: overrides.rank ?? '000010',
    department: overrides.department ?? 'ui',
    repo: 'bates',
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: 'v1.3.0',
    semver_bump: 'minor',
    version: overrides.version ?? 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['ui-03'],
    metadata_json: '{}',
    group_id: overrides.group_id === undefined ? 'grp_ui' : overrides.group_id,
    display_seq: overrides.display_seq ?? 1,
    display_id: overrides.display_id ?? 'UI-01',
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

function extractTagByAriaLabel(markup: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markup.match(new RegExp(`<button[^>]*aria-label="${escaped}"[^>]*>[\\s\\S]*?</button>`));
  if (!match) {
    throw new Error(`Expected button with aria-label="${label}" in markup`);
  }
  return match[0];
}

function renderGraph(overrides: Partial<GraphViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(GraphView, {
      cards: [],
      groups: [],
      dependencies: [],
      selectedCardId: null,
      selectedCardIds: new Set<string>(),
      onSelectCard: () => undefined,
      onToggleMultiSelect: () => undefined,
      onAddDependency: () => undefined,
      onRemoveDependency: () => undefined,
      onReorderGroup: () => undefined,
      ...overrides,
    }),
  );
}

describe('UI-03 GraphView toolbar, progress bar, zoom controls, empty CTA & token hygiene', () => {
  it('replaces raw <progress> with an accessible custom progressbar track and tabular-nums readout', () => {
    const groups = [makeGroup()];
    const cards = [
      makeCard({ id: 'c_done_1', display_id: 'UI-01', column: 'done', title: 'Done A' }),
      makeCard({ id: 'c_done_2', display_id: 'UI-02', column: 'done', title: 'Done B' }),
      makeCard({ id: 'c_todo', display_id: 'UI-03', column: 'ready', title: 'Todo C' }),
      makeCard({ id: 'c_doing', display_id: 'UI-04', column: 'in_progress', title: 'Doing D' }),
      makeCard({ id: 'c_prop', display_id: 'UI-05', column: 'backlog', title: 'Proposed E' }),
    ];

    const markup = renderGraph({ cards, groups });

    expect(markup).not.toContain('<progress');
    expect(markup).toContain('data-testid="graph-progress"');
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-label="Graph completion"');
    expect(markup).toContain('aria-valuemin="0"');
    expect(markup).toContain('aria-valuemax="5"');
    expect(markup).toContain('aria-valuenow="2"');
    expect(markup).toContain('bg-[var(--bh-bg-elevated)]');
    expect(markup).toContain('bg-[var(--bh-state-todo)] transition-all duration-300');
    expect(markup).toContain('style="width:40%"');
    expect(markup).toContain('tabular-nums');
    expect(markup).toContain('2/5 done (40%)');
  });

  it('renders cohesive bordered toolbar pills for History, Suggestions, Display, Manual, and Approve all proposals with lucide icons', () => {
    const groups = [makeGroup({ id: 'grp_ui', name: 'Frontend', prefix: 'UI' })];
    const cards = [
      makeCard({
        id: 'c_done',
        display_id: 'UI-01',
        column: 'done',
        title: 'Completed task',
      }),
      makeCard({
        id: 'c_prop_1',
        display_id: 'UI-02',
        column: 'backlog',
        title: 'Proposed UI task',
      }),
      makeCard({
        id: 'c_ungrouped_match',
        display_id: 'T-03',
        column: 'ready',
        group_id: null,
        title: 'Polish Frontend graph toolbar',
      }),
    ];
    const deps: CardDependency[] = [];

    const markup = renderGraph({
      cards,
      groups,
      dependencies: deps,
      onChangeGroup: async () => undefined,
      onApproveProposal: async () => undefined,
    });

    expect(markup).toContain('data-graph-toolbar="true"');
    expect(markup).toContain('flex min-w-0 flex-1 basis-[280px] flex-wrap items-center gap-1.5');
    expect(markup).toContain('flex min-w-0 max-w-full flex-wrap items-center gap-1.5');
    expect(markup).toContain('All lanes (');
    expect(markup).toContain('Suggestions (');
    expect(markup).toContain('History (');
    expect(markup).toContain('Manual');
    expect(markup).toContain('Display');
    expect(markup).toContain('data-testid="graph-approve-all-btn"');
    expect(markup).toContain('Approve all proposals');
    expect(markup).toContain('hover:bg-[var(--bh-surface-hover)]');
    expect(markup).toContain('border-[var(--bh-border-hairline)]');
    expect(markup).toContain('bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]');
    expect(markup).toContain('list-none');
    expect(markup).toContain('[&amp;::-webkit-details-marker]:hidden');
    expect(markup).not.toContain('▶');
  });

  it('renders floating bottom-right zoom bar with Minus, Plus, Maximize2, Crosshair, tabular-nums %, titles, and bh-touch-target', () => {
    const markup = renderGraph({
      cards: [makeCard({ id: 'c_1', column: 'ready' })],
      groups: [makeGroup()],
    });

    expect(markup).toContain('data-testid="graph-zoom-bar"');
    expect(markup).toContain('100%');

    const zoomOutBtn = extractTagByAriaLabel(markup, 'Zoom out');
    const zoomInBtn = extractTagByAriaLabel(markup, 'Zoom in');
    const fitBtn = extractTagByAriaLabel(markup, 'Fit graph to screen');
    const focusBtn = extractTagByAriaLabel(markup, 'Focus actionable tasks');

    for (const btn of [zoomOutBtn, zoomInBtn, fitBtn, focusBtn]) {
      expect(btn).toContain('bh-touch-target');
      expect(btn).toContain('title="');
      expect(btn).toContain('<svg');
    }

    expect(zoomOutBtn).toContain('lucide-minus');
    expect(zoomInBtn).toContain('lucide-plus');
    expect(fitBtn).toContain('lucide-maximize-2');
    expect(fitBtn).toContain('Fit');
    expect(focusBtn).toContain('lucide-crosshair');
    expect(focusBtn).toContain('Focus');
    expect(markup).not.toContain('lucide-zoom-in');
    expect(markup).not.toContain('lucide-zoom-out');
  });

  it('renders an actionable empty-graph state with Open History and Propose Task CTAs when zero non-done tasks are active', () => {
    const groups = [makeGroup()];
    const allDoneCards = [
      makeCard({ id: 'c_done_1', display_id: 'UI-01', column: 'done', title: 'Finished work' }),
    ];

    const doneOnlyMarkup = renderGraph({
      cards: allDoneCards,
      groups,
      onCreateTaskInGroup: () => undefined,
    });

    expect(doneOnlyMarkup).toContain('data-testid="graph-empty-state"');
    expect(doneOnlyMarkup).toContain('No active tasks to display');
    expect(doneOnlyMarkup).toContain('Open History');
    expect(doneOnlyMarkup).toContain('Propose Task');
    expect(doneOnlyMarkup).toContain('1 completed task is archived in History');

    const zeroCardsMarkup = renderGraph({
      cards: [],
      groups,
      onCreateTaskInGroup: () => undefined,
    });

    expect(zeroCardsMarkup).toContain('data-testid="graph-empty-state"');
    expect(zeroCardsMarkup).toContain('Open History');
    expect(zeroCardsMarkup).toContain('Propose Task');
    expect(zeroCardsMarkup).toContain('0/0 done (0%)');
  });

  it('enforces 7-theme semantic token hygiene in GraphView.tsx without hardcoded colors or raw <progress>', () => {
    const hexMatches = GRAPH_VIEW_SOURCE.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexMatches, `GraphView.tsx has hardcoded hex colors: ${hexMatches.join(', ')}`).toEqual([]);

    const rgbaMatches = GRAPH_VIEW_SOURCE.match(/rgba?\s*\(/gi) ?? [];
    expect(rgbaMatches, 'GraphView.tsx has hardcoded rgb()/rgba() values').toEqual([]);

    expect(GRAPH_VIEW_SOURCE).not.toMatch(/<progress\b/i);
    expect(GRAPH_VIEW_SOURCE).not.toMatch(/(?<![\w-])(ring-red-|bg-black|text-white|accent-)/);
    expect(GRAPH_VIEW_SOURCE).not.toContain('ZoomIn');
    expect(GRAPH_VIEW_SOURCE).not.toContain('ZoomOut');
    expect(GRAPH_VIEW_SOURCE).toContain('onCreateTaskInGroup?.(null)');
    expect(GRAPH_VIEW_SOURCE).toContain('var(--bh-bg-elevated)');
    expect(GRAPH_VIEW_SOURCE).toContain('var(--bh-surface-hover)');
    expect(GRAPH_VIEW_SOURCE).toContain('var(--bh-state-todo)');
    expect(GRAPH_VIEW_SOURCE).toContain('var(--bh-state-doing)');
    expect(GRAPH_VIEW_SOURCE).toContain('var(--bh-on-accent)');
  });

  it('renders an inset vertical accent bar instead of borderInlineStart on GraphView cards (UI-08)', () => {
    expect(GRAPH_VIEW_SOURCE).not.toContain('borderInlineStart');

    const groups = [makeGroup()];
    const cards = [
      makeCard({ id: 'c_ready', display_id: 'UI-01', column: 'ready', title: 'Ready task' }),
      makeCard({ id: 'c_doing', display_id: 'UI-02', column: 'in_progress', title: 'Doing task' }),
      makeCard({
        id: 'c_ask',
        display_id: 'UI-03',
        column: 'in_progress',
        waiting_for_human: true,
        title: 'Asking task',
      }),
    ];

    const markup = renderGraph({ cards, groups });

    expect(markup).toContain('data-testid="graph-card-accent-bar"');
    expect(markup).toContain('pointer-events-none absolute inset-y-2 left-0 w-0.5 rounded-r');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('p-2.5 pl-3 flex flex-col justify-between');
    expect(markup).toContain('background-color:var(--bh-state-todo)');
    expect(markup).toContain('background-color:var(--bh-state-doing)');
    expect(markup).toContain('background-color:var(--bh-state-ask)');
    expect(markup).not.toContain('border-inline-start');
  });
});
