import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardDependency, Group } from '@bates/core';
import { GRAPH_CONSTANTS, curvePath, inPort, layoutGraph, outPort } from '@bates/graph';
import { type BoardCardView, cardToView } from '../api/client.js';
import {
  GraphView,
  type GraphViewProps,
  buildDragConnectSegments,
  buildGraphEdgeSegments,
  buildGraphLayoutInput,
  cardCenter,
} from './GraphView.js';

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

function stubSavedGraphView(workspaceKey: string, overrides: Record<string, unknown>) {
  const key = `bates.graph.v1.${workspaceKey}`;
  const payload = JSON.stringify({
    orientation: 'horizontal',
    manualMode: false,
    levelGap: 90,
    showDone: true,
    expandedDoneGroups: [],
    camera: { k: 1, x: 24, y: 24 },
    ...overrides,
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === key ? payload : null),
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 1,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

  it('renders an actionable empty-graph state with Show Done, Open History, and Propose Task CTAs when Done is hidden or board has zero cards', () => {
    const groups = [makeGroup()];
    const allDoneCards = [
      makeCard({ id: 'c_done_1', display_id: 'UI-01', column: 'done', title: 'Finished work' }),
    ];

    const doneVisibleMarkup = renderGraph({
      cards: allDoneCards,
      groups,
      onCreateTaskInGroup: () => undefined,
    });
    expect(doneVisibleMarkup).not.toContain('data-testid="graph-empty-state"');
    expect(doneVisibleMarkup).toContain('Frontend');
    expect(doneVisibleMarkup).toContain('1 done');

    stubSavedGraphView('ws-empty', { showDone: false });
    const doneHiddenMarkup = renderGraph({
      workspaceKey: 'ws-empty',
      cards: allDoneCards,
      groups,
      onCreateTaskInGroup: () => undefined,
    });

    expect(doneHiddenMarkup).toContain('data-testid="graph-empty-state"');
    expect(doneHiddenMarkup).toContain('No active tasks to display');
    expect(doneHiddenMarkup).toContain('Show Done');
    expect(doneHiddenMarkup).toContain('Open History');
    expect(doneHiddenMarkup).toContain('Propose Task');
    expect(doneHiddenMarkup).toContain('1 completed task is archived in History');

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

describe('UI-15 GraphView dependency arrow origins, base attachment & card boundary alignment', () => {
  it('renders arrowhead markers with refX=0, userSpaceOnUse, and tip at ARROW behind card nodes', () => {
    const groups = [makeGroup()];
    const cards = [
      makeCard({ id: 'c_src', display_id: 'UI-01', column: 'in_progress', title: 'Source active' }),
      makeCard({ id: 'c_dst', display_id: 'UI-02', column: 'ready', title: 'Target waiting' }),
    ];
    const dependencies: CardDependency[] = [
      { card_id: 'c_dst', depends_on_id: 'c_src', created_at: '2026-12-16T00:00:00.000Z' },
    ];

    const markup = renderGraph({ cards, groups, dependencies });

    for (const id of ['bh-arrow', 'bh-arrow-live', 'bh-arrow-yolo']) {
      const markerMatch = markup.match(new RegExp(`<marker[^>]*id="${id}"[^>]*>[\\s\\S]*?</marker>`));
      expect(markerMatch, `Missing marker ${id}`).not.toBeNull();
      const markerMarkup = markerMatch![0];
      expect(markerMarkup).toContain(`viewBox="0 0 ${String(GRAPH_CONSTANTS.ARROW)} 10"`);
      expect(markerMarkup).toContain('refX="0"');
      expect(markerMarkup).toContain('refY="5"');
      expect(markerMarkup).toContain(`markerWidth="${String(GRAPH_CONSTANTS.ARROW)}"`);
      expect(markerMarkup).toContain('markerHeight="10"');
      expect(markerMarkup).toContain('markerUnits="userSpaceOnUse"');
      expect(markerMarkup).toContain(`d="M 0 1 L ${String(GRAPH_CONSTANTS.ARROW)} 5 L 0 9 z"`);
    }

    // SVG dependency layer renders before card elements so paths originate behind cards
    const svgIdx = markup.indexOf('<marker id="bh-arrow"');
    const cardIdx = markup.indexOf('data-graph-card-id="c_src"');
    expect(svgIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeGreaterThan(svgIdx);

    // Live edge path starts at exact source card center and ends ARROW px before target card left edge
    const { tasks, graphGroups } = buildGraphLayoutInput(cards, groups, dependencies);
    const layout = layoutGraph(tasks, graphGroups, { orientation: 'horizontal', levelGap: 90 });
    const srcPos = layout.pos.get('c_src')!;
    const dstPos = layout.pos.get('c_dst')!;
    const srcCenter = cardCenter(srcPos);
    const expectedEndX = dstPos.x - GRAPH_CONSTANTS.ARROW;
    const expectedEndY = dstPos.y + GRAPH_CONSTANTS.CH / 2;

    expect(markup).toContain(
      `d="M${String(srcCenter.x)},${String(srcCenter.y)} `,
    );
    expect(markup).toContain(`${String(expectedEndX)},${String(expectedEndY)}"`);
    expect(markup).toContain('class="bh-edge-live ');
    expect(markup).toContain('marker-end="url(#bh-arrow-live)"');
  });

  it('originates straight, cross-lane fan-out, multi-hop, implied, and drag-connect paths from source center', () => {
    const groups = [
      makeGroup({ id: 'grp_a', name: 'Lane A', position: 0 }),
      makeGroup({ id: 'grp_b', name: 'Lane B', position: 1 }),
    ];
    const cards = [
      makeCard({ id: 'a1', group_id: 'grp_a', column: 'ready', title: 'Root' }),
      makeCard({ id: 'a2', group_id: 'grp_a', column: 'ready', title: 'Next in lane' }),
      makeCard({ id: 'a3', group_id: 'grp_a', column: 'ready', title: 'Skip hop target' }),
      makeCard({ id: 'b1', group_id: 'grp_b', column: 'ready', title: 'Cross-lane target' }),
    ];
    const dependencies: CardDependency[] = [
      { card_id: 'a2', depends_on_id: 'a1', created_at: '2026-12-16T00:00:00.000Z' },
      { card_id: 'a3', depends_on_id: 'a1', created_at: '2026-12-16T00:00:00.000Z' },
      { card_id: 'a3', depends_on_id: 'a2', created_at: '2026-12-16T00:00:00.000Z' },
      { card_id: 'b1', depends_on_id: 'a1', created_at: '2026-12-16T00:00:00.000Z' },
    ];
    const { tasks, graphGroups } = buildGraphLayoutInput(cards, groups, dependencies);

    for (const orientation of ['horizontal', 'vertical'] as const) {
      const vertical = orientation === 'vertical';
      const layout = layoutGraph(tasks, graphGroups, { orientation, levelGap: 90 });
      expect(layout.edges.length).toBeGreaterThanOrEqual(4);

      for (const edge of layout.edges) {
        const fromPos = layout.pos.get(edge.from)!;
        const toPos = layout.pos.get(edge.to)!;
        const segs = buildGraphEdgeSegments(edge, layout.pos, vertical);
        const start = segs[0]![0];
        const port = segs[0]![3];
        const end = segs[segs.length - 1]![3];

        // Every edge originates from the source card center and exits through outPort
        expect(start).toEqual(cardCenter(fromPos));
        expect(port).toEqual(outPort(fromPos, vertical));
        expect(segs[1]![0]).toEqual(port);

        // Stroke ends exactly ARROW px before target card boundary (arrowhead tip meets card boundary)
        if (vertical) {
          expect(end.y).toBe(toPos.y - GRAPH_CONSTANTS.ARROW);
          expect(end.x).toBeGreaterThanOrEqual(toPos.x);
          expect(end.x).toBeLessThanOrEqual(toPos.x + GRAPH_CONSTANTS.CW);
        } else {
          expect(end.x).toBe(toPos.x - GRAPH_CONSTANTS.ARROW);
          expect(end.y).toBeGreaterThanOrEqual(toPos.y);
          expect(end.y).toBeLessThanOrEqual(toPos.y + GRAPH_CONSTANTS.CH);
        }

        // Resulting SVG path string starts at card center
        expect(curvePath(segs).startsWith(`M${String(start.x)},${String(start.y)} `)).toBe(true);
      }

      // Drag-connect outgoing starts at card center; incoming ends ARROW px before input port
      const a1Pos = layout.pos.get('a1')!;
      const outgoingDrag = buildDragConnectSegments(
        {
          fromId: 'a1',
          incoming: false,
          startPoint: outPort(a1Pos, vertical),
          cursorPoint: { x: 600, y: 400 },
        },
        layout.pos,
        vertical,
      );
      expect(outgoingDrag[0]![0]).toEqual(cardCenter(a1Pos));
      expect(outgoingDrag[0]![3]).toEqual(outPort(a1Pos, vertical));
      expect(outgoingDrag[outgoingDrag.length - 1]![3]).toEqual(
        vertical
          ? { x: 600, y: 400 - GRAPH_CONSTANTS.ARROW }
          : { x: 600 - GRAPH_CONSTANTS.ARROW, y: 400 },
      );

      const a2Pos = layout.pos.get('a2')!;
      const a2In = inPort(a2Pos, vertical);
      const incomingDrag = buildDragConnectSegments(
        {
          fromId: 'a2',
          incoming: true,
          startPoint: a2In,
          cursorPoint: { x: 50, y: 50 },
        },
        layout.pos,
        vertical,
      );
      expect(incomingDrag[incomingDrag.length - 1]![3]).toEqual(
        vertical
          ? { x: a2In.x, y: a2In.y - GRAPH_CONSTANTS.ARROW }
          : { x: a2In.x - GRAPH_CONSTANTS.ARROW, y: a2In.y },
      );
    }
  });
});

describe('UI-14 GraphView Done visibility, lane pills, persistence & Display toggle', () => {
  it('keeps done-only grouped and ungrouped lane pills and stubs visible when showDone=true and hides them when showDone=false', () => {
    const groups = [
      makeGroup({ id: 'grp_active', name: 'Active Lane', prefix: 'ACT', position: 0 }),
      makeGroup({ id: 'grp_done', name: 'Shipped Lane', prefix: 'SHP', position: 1 }),
    ];
    const cards = [
      makeCard({ id: 'c_act', group_id: 'grp_active', column: 'ready', display_id: 'ACT-01', title: 'Live work' }),
      makeCard({ id: 'c_done_grp', group_id: 'grp_done', column: 'done', display_id: 'SHP-01', title: 'Done lane work' }),
      makeCard({ id: 'c_done_ungrp', group_id: null, column: 'done', display_id: 'UN-01', title: 'Done ungrouped work' }),
    ];

    const visibleMarkup = renderGraph({ cards, groups });
    expect(visibleMarkup).toContain('Active Lane');
    expect(visibleMarkup).toContain('Shipped Lane');
    expect(visibleMarkup).toContain('Ungrouped');
    expect(visibleMarkup).toContain('data-lane-id="grp_done"');
    expect(visibleMarkup).toContain('data-lane-id=""');

    stubSavedGraphView('ws-hide-done', { showDone: false });
    const hiddenMarkup = renderGraph({ workspaceKey: 'ws-hide-done', cards, groups });
    expect(hiddenMarkup).toContain('Active Lane');
    expect(hiddenMarkup).not.toContain('Shipped Lane');
    expect(hiddenMarkup).not.toContain('>Ungrouped<');
    expect(hiddenMarkup).not.toContain('data-lane-id="grp_done"');
    expect(hiddenMarkup).not.toContain('data-lane-id=""');
  });

  it('restores expandedDoneGroups from localStorage so expanded done cards stay un-folded', () => {
    const groups = [
      makeGroup({ id: 'grp_a', name: 'Alpha', prefix: 'ALP', position: 0 }),
      makeGroup({ id: 'grp_b', name: 'Beta', prefix: 'BET', position: 1 }),
    ];
    const cards = [
      makeCard({ id: 'a_done', group_id: 'grp_a', column: 'done', display_id: 'ALP-01', title: 'Expanded done card' }),
      makeCard({ id: 'b_done', group_id: 'grp_b', column: 'done', display_id: 'BET-01', title: 'Folded done card' }),
      makeCard({ id: 'u_done', group_id: null, column: 'done', display_id: 'UN-01', title: 'Expanded ungrouped done' }),
    ];

    stubSavedGraphView('ws-expanded', {
      showDone: true,
      expandedDoneGroups: ['grp_a', ''],
    });
    const markup = renderGraph({ workspaceKey: 'ws-expanded', cards, groups });

    expect(markup).toContain('data-graph-card-id="a_done"');
    expect(markup).toContain('Expanded done card');
    expect(markup).toContain('Collapse 1 done');
    expect(markup).toContain('data-graph-card-id="u_done"');
    expect(markup).toContain('Expanded ungrouped done');
    expect(markup).not.toContain('data-graph-card-id="b_done"');
    expect(markup).toContain('1 done');
  });

  it('highlights Done (N) with TOOLBAR_PILL_ACTIVE when showDone=true and surfaces Hide/Fold/Show All Done mode states', () => {
    const groups = [makeGroup({ id: 'grp_ui', name: 'Frontend', prefix: 'UI' })];
    const cards = [
      makeCard({ id: 'c_done', group_id: 'grp_ui', column: 'done', display_id: 'UI-01', title: 'Done work' }),
    ];

    const defaultMarkup = renderGraph({ cards, groups });
    const doneBtnOn = defaultMarkup.match(/<button[^>]*data-testid="graph-toggle-done-btn"[^>]*>[\s\S]*?<\/button>/)![0];
    expect(doneBtnOn).toContain('aria-pressed="true"');
    expect(doneBtnOn).toContain('bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]');
    expect(defaultMarkup).toContain('data-testid="graph-done-mode-hide" aria-pressed="false"');
    expect(defaultMarkup).toContain('data-testid="graph-done-mode-fold" aria-pressed="true"');
    expect(defaultMarkup).toContain('data-testid="graph-done-mode-show-all" aria-pressed="false"');

    stubSavedGraphView('ws-all-done-open', {
      showDone: true,
      expandedDoneGroups: ['grp_ui'],
    });
    const expandedMarkup = renderGraph({ workspaceKey: 'ws-all-done-open', cards, groups });
    expect(expandedMarkup).toContain('data-testid="graph-done-mode-fold" aria-pressed="false"');
    expect(expandedMarkup).toContain('data-testid="graph-done-mode-show-all" aria-pressed="true"');

    stubSavedGraphView('ws-done-off', { showDone: false });
    const offMarkup = renderGraph({ workspaceKey: 'ws-done-off', cards, groups });
    const doneBtnOff = offMarkup.match(/<button[^>]*data-testid="graph-toggle-done-btn"[^>]*>[\s\S]*?<\/button>/)![0];
    expect(doneBtnOff).toContain('aria-pressed="false"');
    expect(doneBtnOff).toContain('bg-[var(--bh-bg-elevated)]');
    expect(doneBtnOff).not.toContain('bg-[var(--bh-state-doing)]');
    expect(offMarkup).toContain('data-testid="graph-done-mode-hide" aria-pressed="true"');
  });
});

describe('UI-19 GraphView collapsed done-only lane sizing & non-overlapping borders', () => {
  function extractLaneRects(markup: string): Array<{
    id: string;
    left: number;
    top: number;
    width: number;
    height: number;
  }> {
    const rects: Array<{ id: string; left: number; top: number; width: number; height: number }> = [];
    const lanePattern = /data-lane-id="([^"]*)"[^>]*style="([^"]*)"/g;
    for (const match of markup.matchAll(lanePattern)) {
      const id = match[1]!;
      const style = match[2]!;
      const num = (prop: string) => {
        const m = style.match(new RegExp(`(?:^|;)${prop}:(-?\\d+(?:\\.\\d+)?)(?:px)?(?:;|$)`));
        if (!m) throw new Error(`Missing ${prop} in lane ${id} style: ${style}`);
        return Number(m[1]);
      };
      rects.push({
        id,
        left: num('left'),
        top: num('top'),
        width: num('width'),
        height: num('height'),
      });
    }
    return rects;
  }

  function extractStubRects(markup: string): Array<{
    left: number;
    top: number;
    width: number;
    height: number;
  }> {
    const rects: Array<{ left: number; top: number; width: number; height: number }> = [];
    const stubPattern = /<button[^>]*data-graph-interactive="true"[^>]*style="([^"]*)"[^>]*>[\s\S]*?(?:done|Collapse)/g;
    for (const match of markup.matchAll(stubPattern)) {
      const style = match[1]!;
      const num = (prop: string) => {
        const m = style.match(new RegExp(`(?:^|;)${prop}:(-?\\d+(?:\\.\\d+)?)(?:px)?(?:;|$)`));
        if (!m) throw new Error(`Missing ${prop} in stub style: ${style}`);
        return Number(m[1]);
      };
      rects.push({
        left: num('left'),
        top: num('top'),
        width: num('width'),
        height: num('height'),
      });
    }
    return rects;
  }

  it('renders collapsed done-only and mixed lanes without overlapping borders in horizontal and vertical orientations', () => {
    const groups = [
      makeGroup({ id: 'grp_fe', name: 'Frontend', prefix: 'FE', position: 0 }),
      makeGroup({ id: 'grp_tc', name: 'Token Compression', prefix: 'TC', position: 1 }),
      makeGroup({ id: 'grp_aw', name: 'Agent Workflow', prefix: 'AW', position: 2 }),
    ];
    const cards = [
      makeCard({ id: 'fe_1', group_id: 'grp_fe', column: 'done', display_id: 'FE-01', title: 'Done FE 1' }),
      makeCard({ id: 'fe_2', group_id: 'grp_fe', column: 'done', display_id: 'FE-02', title: 'Done FE 2' }),
      makeCard({ id: 'tc_1', group_id: 'grp_tc', column: 'done', display_id: 'TC-01', title: 'Done TC 1' }),
      makeCard({ id: 'aw_1', group_id: 'grp_aw', column: 'done', display_id: 'AW-01', title: 'Done AW 1' }),
      makeCard({ id: 'aw_2', group_id: 'grp_aw', column: 'in_progress', display_id: 'AW-02', title: 'Live AW 2' }),
      makeCard({ id: 'un_1', group_id: null, column: 'done', display_id: 'UN-01', title: 'Done Ungrouped 1' }),
    ];

    const horizMarkup = renderGraph({ cards, groups });
    const horizLanes = extractLaneRects(horizMarkup);
    const horizStubs = extractStubRects(horizMarkup);

    expect(horizLanes.map((l) => l.id)).toEqual(['grp_fe', 'grp_tc', 'grp_aw', '']);
    expect(horizStubs).toHaveLength(4);

    // Horizontal: collapsed done-only lanes use exact compact height (96px, not 120px) and keep 16px LANE_GAP
    expect(horizLanes[0]!.height).toBe(
      GRAPH_CONSTANTS.LANE_HEAD + GRAPH_CONSTANTS.STUB + GRAPH_CONSTANTS.LANE_PAD,
    );
    expect(horizLanes[1]!.height).toBe(
      GRAPH_CONSTANTS.LANE_HEAD + GRAPH_CONSTANTS.STUB + GRAPH_CONSTANTS.LANE_PAD,
    );
    expect(horizLanes[3]!.height).toBe(
      GRAPH_CONSTANTS.LANE_HEAD + GRAPH_CONSTANTS.STUB + GRAPH_CONSTANTS.LANE_PAD,
    );
    for (let i = 0; i + 1 < horizLanes.length; i += 1) {
      const curr = horizLanes[i]!;
      const next = horizLanes[i + 1]!;
      expect(curr.top + curr.height).toBeLessThan(next.top);
      expect(next.top - (curr.top + curr.height)).toBe(GRAPH_CONSTANTS.LANE_GAP);
    }
    for (let i = 0; i < horizLanes.length; i += 1) {
      const lane = horizLanes[i]!;
      const stub = horizStubs[i]!;
      expect(stub.left).toBeGreaterThanOrEqual(lane.left + GRAPH_CONSTANTS.LANE_PAD);
      expect(stub.left + stub.width).toBeLessThanOrEqual(lane.left + lane.width - GRAPH_CONSTANTS.LANE_PAD);
      expect(stub.top).toBeGreaterThanOrEqual(lane.top + GRAPH_CONSTANTS.LANE_HEAD);
      expect(stub.top + stub.height).toBeLessThanOrEqual(lane.top + lane.height - GRAPH_CONSTANTS.LANE_PAD);
    }

    // Vertical: adjacent collapsed done-only lanes have positive LANE_GAP horizontal clearance and contained stubs
    stubSavedGraphView('ws-ui19-vert', { orientation: 'vertical' });
    const vertMarkup = renderGraph({ workspaceKey: 'ws-ui19-vert', cards, groups });
    const vertLanes = extractLaneRects(vertMarkup);
    const vertStubs = extractStubRects(vertMarkup);

    expect(vertLanes.map((l) => l.id)).toEqual(['grp_fe', 'grp_tc', 'grp_aw', '']);
    expect(vertStubs).toHaveLength(4);
    for (let i = 0; i + 1 < vertLanes.length; i += 1) {
      const curr = vertLanes[i]!;
      const next = vertLanes[i + 1]!;
      expect(curr.left + curr.width).toBeLessThan(next.left);
      expect(next.left - (curr.left + curr.width)).toBe(GRAPH_CONSTANTS.LANE_GAP);
    }
    for (let i = 0; i < vertLanes.length; i += 1) {
      const lane = vertLanes[i]!;
      const stub = vertStubs[i]!;
      expect(stub.left).toBeGreaterThanOrEqual(lane.left + GRAPH_CONSTANTS.LANE_PAD);
      expect(stub.left + stub.width).toBeLessThanOrEqual(lane.left + lane.width - GRAPH_CONSTANTS.LANE_PAD);
      expect(stub.top).toBeGreaterThanOrEqual(lane.top + GRAPH_CONSTANTS.LANE_HEAD);
      expect(stub.top + stub.height).toBeLessThanOrEqual(lane.top + lane.height - GRAPH_CONSTANTS.LANE_PAD);
    }
  });
});
