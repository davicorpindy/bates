/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import { describe, expect, it } from 'vitest';
import {
  GRAPH_CONSTANTS,
  computeLayoutMetrics,
  curvePath,
  edgeCurve,
  foldDone,
  layoutGraph,
  readableView,
} from './index.js';
import type {
  GraphGroupInput,
  GraphLayoutResult,
  GraphTaskInput,
  GraphTaskState,
} from './types.js';

function task(
  id: string,
  state: GraphTaskState,
  groupId: string | null = null,
  deps: readonly string[] = [],
  extra: Partial<Omit<GraphTaskInput, 'id' | 'state' | 'groupId' | 'deps'>> = {},
): GraphTaskInput {
  return {
    id,
    title: extra.title ?? id,
    state,
    groupId,
    deps,
    ...(extra.manualOrder !== undefined ? { manualOrder: extra.manualOrder } : {}),
    ...(extra.manual_order !== undefined ? { manual_order: extra.manual_order } : {}),
    ...(extra.yoloMode !== undefined ? { yoloMode: extra.yoloMode } : {}),
    ...(extra.yolo_mode !== undefined ? { yolo_mode: extra.yolo_mode } : {}),
  };
}

function assertNoOverlapsAndContained(
  layout: GraphLayoutResult,
  tasks: readonly GraphTaskInput[],
  groups: readonly GraphGroupInput[],
): void {
  const { CW, CH, LANE_HEAD, STUB } = GRAPH_CONSTANTS;
  const knownGroups = new Set(groups.map((g) => g.id));

  // Lanes never overlap one another
  for (let i = 0; i < layout.lanes.length; i += 1) {
    for (let j = i + 1; j < layout.lanes.length; j += 1) {
      const a = layout.lanes[i]!;
      const b = layout.lanes[j]!;
      const overlaps =
        a.left < b.left + b.width &&
        b.left < a.left + a.width &&
        a.top < b.top + b.height &&
        b.top < a.top + a.height;
      expect(overlaps, `lanes ${String(a.id)} and ${String(b.id)} overlap`).toBe(false);
    }
  }

  // Every placed card is strictly inside its lane below LANE_HEAD
  for (const t of tasks) {
    const p = layout.pos.get(t.id);
    expect(p, `missing position for ${t.id}`).toBeDefined();
    const gid = t.groupId !== null && knownGroups.has(t.groupId) ? t.groupId : null;
    const lane = layout.lanes.find((l) => l.id === gid);
    expect(lane, `missing lane for ${t.id}`).toBeDefined();
    if (!p || !lane) continue;
    expect(p.x).toBeGreaterThanOrEqual(lane.left);
    expect(p.y).toBeGreaterThanOrEqual(lane.top + LANE_HEAD);
    expect(p.x + CW).toBeLessThanOrEqual(lane.left + lane.width);
    expect(p.y + CH).toBeLessThanOrEqual(lane.top + lane.height);
  }

  // Every stub is inside its lane
  for (const s of layout.stubs) {
    const lane = layout.lanes.find((l) => l.id === s.groupId);
    expect(lane).toBeDefined();
    if (!lane) continue;
    expect(s.x).toBeGreaterThanOrEqual(lane.left);
    expect(s.y).toBeGreaterThanOrEqual(lane.top + LANE_HEAD);
    expect(s.x + CW).toBeLessThanOrEqual(lane.left + lane.width);
    expect(s.y + STUB).toBeLessThanOrEqual(lane.top + lane.height);
  }

  // Cards and stubs never overlap one another
  const boxes: Array<{ id: string; x: number; y: number; h: number }> = [
    ...[...layout.pos].map(([id, p]) => ({ id, x: p.x, y: p.y, h: CH })),
    ...layout.stubs.map((s) => ({ id: s.key, x: s.x, y: s.y, h: STUB })),
  ];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlaps =
        a.x < b.x + CW && b.x < a.x + CW && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlaps, `${a.id} overlaps ${b.id}`).toBe(false);
    }
  }
}

// Modeled directly on Kanvas examples/drone.json ("Learning to fly")
const DRONE_GROUPS: readonly GraphGroupInput[] = [
  { id: 'SM', name: 'Simulation' },
  { id: 'TR', name: 'Training' },
  { id: 'EV', name: 'Benchmark' },
  { id: 'FT', name: 'Flight tests' },
];

const DRONE_TASKS: readonly GraphTaskInput[] = [
  task('SM-01', 'done', 'SM'),
  task('SM-02', 'done', 'SM', ['SM-01']),
  task('SM-03', 'done', 'SM', ['SM-01']),
  task('SM-04', 'doing', 'SM', ['SM-01']),
  task('TR-01', 'done', 'TR', ['SM-02']),
  task('TR-02', 'review', 'TR', ['TR-01', 'SM-03']),
  task('TR-03', 'proposed', 'TR', ['TR-02', 'SM-04']),
  task('TR-04', 'todo', 'TR', ['TR-02']),
  task('EV-01', 'doing', 'EV', ['SM-02']),
  task('EV-02', 'todo', 'EV', ['EV-01'], { yolo_mode: 'yolo' }),
  task('FT-01', 'doing', 'FT'),
  task('FT-02', 'todo', 'FT', ['TR-04', 'FT-01']),
  task('FT-03', 'proposed', 'FT', ['FT-02']),
];

// Modeled on Kanvas tests/fixtures/phases.json ("Website relaunch")
const PHASES_GROUPS: readonly GraphGroupInput[] = [
  { id: 'RS', name: 'Research' },
  { id: 'DS', name: 'Design' },
  { id: 'BE', name: 'Backend' },
  { id: 'FE', name: 'Frontend' },
  { id: 'CT', name: 'Content' },
  { id: 'QA', name: 'Testing' },
  { id: 'LN', name: 'Launch' },
];

const PHASES_TASKS: readonly GraphTaskInput[] = [
  task('RS-01', 'done', 'RS'),
  task('RS-02', 'done', 'RS'),
  task('RS-03', 'done', 'RS', ['RS-01', 'RS-02']),
  task('RS-04', 'done', 'RS', ['RS-03']),
  task('DS-01', 'done', 'DS', ['RS-03']),
  task('DS-02', 'done', 'DS', ['DS-01']),
  task('DS-03', 'done', 'DS', ['DS-01']),
  task('DS-04', 'review', 'DS', ['DS-02', 'DS-03']),
  task('BE-01', 'done', 'BE', ['DS-02']),
  task('BE-02', 'doing', 'BE', ['BE-01']),
  task('BE-03', 'todo', 'BE', ['BE-01']),
  task('BE-04', 'todo', 'BE', ['BE-02', 'RS-04']),
  task('FE-01', 'todo', 'FE', ['BE-02', 'DS-04']),
  task('FE-02', 'todo', 'FE', ['FE-01']),
  task('FE-03', 'todo', 'FE', ['FE-01', 'BE-03']),
  task('FE-04', 'proposed', 'FE', ['FE-02']),
  task('CT-01', 'todo', 'CT', ['FE-02']),
  task('CT-02', 'todo', 'CT', ['FE-02']),
  task('CT-03', 'proposed', 'CT', ['CT-01']),
  task('QA-01', 'todo', 'QA', ['CT-01', 'FE-04']),
  task('QA-02', 'todo', 'QA', ['CT-02', 'BE-04']),
  task('QA-03', 'proposed', 'QA', ['QA-01']),
  task('LN-01', 'todo', 'LN', ['QA-01', 'QA-02']),
  task('LN-02', 'proposed', 'LN', ['LN-01']),
  task('LN-03', 'proposed', 'LN', ['LN-01']),
];

describe('foldDone', () => {
  it('collapses >= FOLD_MIN done cards per lane into a stub, keeps selected/open lanes, and respects hidden done mode', () => {
    const groups: GraphGroupInput[] = [
      { id: 'A', name: 'Alpha' },
      { id: 'B', name: 'Beta' },
      { id: 'C', name: 'Gamma' },
    ];
    const tasks: GraphTaskInput[] = [
      task('A-1', 'done', 'A'),
      task('A-2', 'done', 'A', ['A-1']),
      task('A-3', 'done', 'A', ['A-2']),
      task('A-4', 'todo', 'A', ['A-3']),
      task('A-5', 'todo', 'A'),
      task('B-1', 'done', 'B'),
      task('B-2', 'done', 'B'),
      task('B-3', 'todo', 'B', ['B-1', 'A-2']),
      task('C-1', 'done', 'C'),
      task('C-2', 'done', 'C'),
      task('C-3', 'done', 'C', ['C-1']),
      task('X-1', 'done', null),
      task('X-2', 'done', null),
      task('X-3', 'done', null),
    ];

    const folded = foldDone(tasks, groups, new Set());
    expect(folded.tasks.map((t) => t.id)).toEqual(['A-4', 'A-5', 'B-1', 'B-2', 'B-3']);
    expect(folded.stubs).toEqual([
      { key: 'done:A', groupId: 'A', ids: ['A-1', 'A-2', 'A-3'], folded: ['A-1', 'A-2', 'A-3'], open: false },
      { key: 'done:C', groupId: 'C', ids: ['C-1', 'C-2', 'C-3'], folded: ['C-1', 'C-2', 'C-3'], open: false },
      { key: 'done:', groupId: null, ids: ['X-1', 'X-2', 'X-3'], folded: ['X-1', 'X-2', 'X-3'], open: false },
    ]);

    const laidOut = layoutGraph(folded.tasks, groups, {
      vertical: false,
      levelGap: 70,
      stubs: folded.stubs,
    });
    assertNoOverlapsAndContained(laidOut, folded.tasks, groups);
    expect(laidOut.edges.filter((e) => !e.implied).map((e) => `${e.from}>${e.to}`)).toEqual(['B-1>B-3']);
    expect(computeLayoutMetrics(laidOut).behind).toBe(0);

    // Opened lane keeps stub with open: true and folded: []
    const opened = foldDone(tasks, groups, new Set(['A']));
    expect(opened.stubs[0]).toEqual({
      key: 'done:A',
      groupId: 'A',
      ids: ['A-1', 'A-2', 'A-3'],
      folded: [],
      open: true,
    });

    // Selected/kept task stays visible inside folded lane
    const kept = foldDone(tasks, groups, new Set(), 'C-3');
    expect(kept.tasks.some((t) => t.id === 'C-3')).toBe(true);
    expect(kept.stubs.find((s) => s.groupId === 'C')?.folded).toEqual(['C-1', 'C-2']);
  });

  it('auto-hides empty finished lanes when showDone is false', () => {
    const res = layoutGraph(PHASES_TASKS, PHASES_GROUPS, {
      orientation: 'horizontal',
      levelGap: 70,
      showDone: false,
    });

    // RS had only done tasks, so RS auto-hides when showDone is false
    expect(res.lanes.map((l) => l.id)).toEqual(['DS', 'BE', 'FE', 'CT', 'QA', 'LN']);
    expect(res.stubs).toHaveLength(0);
    expect([...res.pos.keys()].every((id) => !id.startsWith('RS-'))).toBe(true);
  });
});

describe('layoutGraph (drone.json, orientations, YOLO, transitive reduction, manual mode)', () => {
  it('lays out drone.json deterministically in horizontal and vertical orientations with YOLO lineage and zero occlusions', () => {
    const horiz = layoutGraph(DRONE_TASKS, DRONE_GROUPS, {
      orientation: 'horizontal',
      levelGap: 70,
      showDone: true,
    });
    const vert = layoutGraph(DRONE_TASKS, DRONE_GROUPS, {
      orientation: 'vertical',
      levelGap: 70,
      showDone: true,
    });

    const visibleInHoriz = DRONE_TASKS.filter((t) => horiz.pos.has(t.id));
    assertNoOverlapsAndContained(horiz, visibleInHoriz, DRONE_GROUPS);
    assertNoOverlapsAndContained(vert, visibleInHoriz, DRONE_GROUPS);

    expect(horiz.vertical).toBe(false);
    expect(vert.vertical).toBe(true);
    expect(horiz.stubs.map((s) => ({ key: s.key, ids: s.ids }))).toEqual([
      { key: 'done:SM', ids: ['SM-01', 'SM-02', 'SM-03'] },
    ]);

    // YOLO lineage highlighting on EV-01 -> EV-02
    expect(horiz.yolo?.targets).toEqual(['EV-02']);
    expect(horiz.yolo?.upstream).toEqual(['EV-01']);
    const yoloEdge = horiz.edges.find((e) => e.from === 'EV-01' && e.to === 'EV-02');
    expect(yoloEdge?.yolo).toBe(true);

    const hm = computeLayoutMetrics(horiz);
    const vm = computeLayoutMetrics(vert);
    expect(hm.behind).toBe(0);
    expect(vm.behind).toBe(0);
    expect(hm.crossings).toBeLessThanOrEqual(3);
    expect(vm.crossings).toBeLessThanOrEqual(3);

    // Deterministic coordinate snapshot for drone.json horizontal layout
    const snapshot = {
      width: horiz.width,
      height: horiz.height,
      cross: horiz.cross,
      positions: Object.fromEntries(
        [...horiz.pos.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
      stubs: horiz.stubs.map((s) => ({ key: s.key, x: s.x, y: s.y })),
      lanes: horiz.lanes.map((l) => ({
        id: l.id,
        track: l.track,
        left: l.left,
        top: l.top,
        width: l.width,
        height: l.height,
        total: l.total,
        done: l.done,
      })),
    };
    expect(snapshot).toMatchInlineSnapshot(`
      {
        "cross": 0,
        "height": 854,
        "lanes": [
          {
            "done": 3,
            "height": 214,
            "id": "SM",
            "left": 0,
            "top": 0,
            "total": 4,
            "track": 0,
            "width": 1508,
          },
          {
            "done": 1,
            "height": 274,
            "id": "TR",
            "left": 0,
            "top": 230,
            "total": 4,
            "track": 1,
            "width": 1508,
          },
          {
            "done": 0,
            "height": 156,
            "id": "EV",
            "left": 0,
            "top": 520,
            "total": 2,
            "track": 2,
            "width": 1508,
          },
          {
            "done": 0,
            "height": 162,
            "id": "FT",
            "left": 0,
            "top": 692,
            "total": 3,
            "track": 3,
            "width": 1508,
          },
        ],
        "positions": {
          "EV-01": {
            "x": 14,
            "y": 558,
          },
          "EV-02": {
            "x": 324,
            "y": 558,
          },
          "FT-01": {
            "x": 14,
            "y": 736,
          },
          "FT-02": {
            "x": 944,
            "y": 730,
          },
          "FT-03": {
            "x": 1254,
            "y": 730,
          },
          "SM-04": {
            "x": 14,
            "y": 96,
          },
          "TR-01": {
            "x": 14,
            "y": 280,
          },
          "TR-02": {
            "x": 324,
            "y": 280,
          },
          "TR-03": {
            "x": 634,
            "y": 268,
          },
          "TR-04": {
            "x": 634,
            "y": 386,
          },
        },
        "stubs": [
          {
            "key": "done:SM",
            "x": 14,
            "y": 38,
          },
        ],
        "width": 1508,
      }
    `);
  });

  it('meets Kanvas clutter ceilings on multi-lane phases fixture across orientations and folding', () => {
    const ceilings: Array<[boolean, boolean, number, number, number, number]> = [
      [false, false, 3, 0, 14, 4.5],
      [true, false, 3, 0, 14, 4.7],
      [false, true, 5, 0, 21, 5.5],
      [true, true, 5, 0, 21, 6.7],
    ];

    for (const [vertical, unfolded, maxCross, maxBehind, maxBends, maxSpace] of ceilings) {
      const openKeys = unfolded ? new Set(PHASES_GROUPS.map((g) => g.id)) : new Set<string>();
      const folded = foldDone(PHASES_TASKS, PHASES_GROUPS, openKeys);
      for (const levelGap of [30, 50, 70, 500]) {
        const res = layoutGraph(folded.tasks, PHASES_GROUPS, {
          vertical,
          levelGap,
          stubs: folded.stubs,
        });
        assertNoOverlapsAndContained(res, folded.tasks, PHASES_GROUPS);
        if (levelGap === 70) {
          const m = computeLayoutMetrics(res);
          expect(m.crossings).toBeLessThanOrEqual(maxCross);
          expect(m.behind).toBeLessThanOrEqual(maxBehind);
          expect(m.bends).toBeLessThanOrEqual(maxBends);
          expect(m.space).toBeLessThanOrEqual(maxSpace);
        }
      }
    }
  });

  it('hides implied edges by default and reveals them when focusedTaskId matches an endpoint', () => {
    const groups: GraphGroupInput[] = [{ id: 'G', name: 'General' }];
    const tasks: GraphTaskInput[] = [
      task('A', 'todo', 'G'),
      task('B', 'todo', 'G', ['A']),
      task('C', 'todo', 'G', ['A', 'B']),
    ];

    const unfocused = layoutGraph(tasks, groups, { vertical: false, levelGap: 70 });
    const impUnfocused = unfocused.edges.find((e) => e.from === 'A' && e.to === 'C');
    expect(impUnfocused?.implied).toBe(true);
    expect(impUnfocused?.revealed).toBe(false);

    const focused = layoutGraph(tasks, groups, {
      vertical: false,
      levelGap: 70,
      focusedTaskId: 'C',
    });
    const impFocused = focused.edges.find((e) => e.from === 'A' && e.to === 'C');
    expect(impFocused?.implied).toBe(true);
    expect(impFocused?.revealed).toBe(true);
    expect(impFocused?.focused).toBe(true);
    expect([...(focused.focus?.upstream ?? [])].sort()).toEqual(['A', 'B', 'C']);
  });

  it('honors manualMode and manualOrder pinning within lane depth cells', () => {
    const groups: GraphGroupInput[] = [{ id: 'G', name: 'General' }];
    const tasks: GraphTaskInput[] = [
      task('G-1', 'todo', 'G', [], { manual_order: 20 }),
      task('G-2', 'todo', 'G', [], { manual_order: 5 }),
      task('G-3', 'todo', 'G', [], { manual_order: 10 }),
      task('G-4', 'todo', 'G', ['G-1']),
    ];

    const manual = layoutGraph(tasks, groups, {
      orientation: 'horizontal',
      levelGap: 70,
      manualMode: true,
    });

    const y1 = manual.pos.get('G-1')!.y;
    const y2 = manual.pos.get('G-2')!.y;
    const y3 = manual.pos.get('G-3')!.y;
    expect(y2).toBeLessThan(y3);
    expect(y3).toBeLessThan(y1);
  });

  it('supports groupFilter and isolates matching lanes cleanly', () => {
    const res = layoutGraph(DRONE_TASKS, DRONE_GROUPS, {
      orientation: 'horizontal',
      levelGap: 70,
      groupFilter: ['TR', 'EV'],
    });
    expect(res.lanes.map((l) => l.id)).toEqual(['TR', 'EV']);
    expect([...res.pos.keys()].every((id) => id.startsWith('TR-') || id.startsWith('EV-'))).toBe(true);
  });

  it('produces valid cubic Bézier SVG paths and readable viewport fits', () => {
    const a = { x: 254, y: 106 };
    const b = { x: 324, y: 290 };
    const seg = edgeCurve(a, b, false, 36, GRAPH_CONSTANTS.ARROW);
    const path = curvePath([seg]);
    expect(path.startsWith('M254,106 C')).toBe(true);
    expect(seg[3]).toEqual({ x: 324 - GRAPH_CONSTANTS.ARROW, y: 290 });

    // Tight spacing (levelGap = 30) keeps control points non-overshooting with forward end tangent
    const tightH = edgeCurve(a, { x: a.x + 30, y: 290 }, false, 36, GRAPH_CONSTANTS.ARROW);
    expect(tightH[1].x).toBeGreaterThanOrEqual(tightH[0].x);
    expect(tightH[1].x).toBeLessThanOrEqual(tightH[3].x);
    expect(tightH[2].x).toBeLessThan(tightH[3].x);

    const tightV = edgeCurve(a, { x: 400, y: a.y + 30 }, true, 36, GRAPH_CONSTANTS.ARROW);
    expect(tightV[1].y).toBeGreaterThanOrEqual(tightV[0].y);
    expect(tightV[1].y).toBeLessThanOrEqual(tightV[3].y);
    expect(tightV[2].y).toBeLessThan(tightV[3].y);

    const layout = layoutGraph(DRONE_TASKS, DRONE_GROUPS, {
      vertical: false,
      levelGap: 70,
    });
    const view = readableView(
      { left: 24, top: 24, right: 624, bottom: 424 },
      layout,
      [['TR-02'], ['SM-04', 'EV-01', 'FT-01']],
      0.7,
    );
    expect(view.k).toBeGreaterThanOrEqual(0.7);
    expect(view.k).toBeLessThanOrEqual(1);
  });

  it('highlights yolo_before stop boundaries and multi-lane tetris fixture within Kanvas ceilings', () => {
    const groups: GraphGroupInput[] = [
      { id: 'ST', name: 'Setup' },
      { id: 'EN', name: 'Engine' },
      { id: 'GM', name: 'Gameplay' },
      { id: 'UI', name: 'UI' },
      { id: 'PL', name: 'Polish' },
    ];
    const tetris: GraphTaskInput[] = [
      task('ST-01', 'todo', 'ST'),
      task('ST-02', 'proposed', 'ST', ['ST-01']),
      task('EN-01', 'todo', 'EN', ['ST-01']),
      task('EN-02', 'todo', 'EN', ['ST-01']),
      task('EN-03', 'todo', 'EN', ['EN-01', 'EN-02']),
      task('EN-04', 'todo', 'EN', ['EN-03']),
      task('EN-05', 'todo', 'EN', ['EN-01']),
      task('EN-06', 'proposed', 'EN', ['EN-02']),
      task('GM-01', 'todo', 'GM', ['EN-03'], { yolo_mode: 'yolo' }),
      task('GM-02', 'todo', 'GM', ['GM-01', 'EN-04'], { yolo_mode: 'yolo_before' }),
      task('GM-03', 'proposed', 'GM', ['GM-02', 'EN-06', 'EN-07']),
      task('GM-04', 'todo', 'GM', ['EN-05', 'GM-01']),
      task('GM-05', 'proposed', 'GM', ['GM-01']),
      task('UI-01', 'proposed', 'UI', ['EN-01', 'EN-02']),
      task('UI-02', 'proposed', 'UI', ['UI-01', 'EN-03']),
      task('UI-03', 'proposed', 'UI', ['UI-01', 'GM-03']),
      task('UI-04', 'proposed', 'UI', ['GM-04', 'UI-01']),
      task('PL-01', 'proposed', 'PL', ['GM-02', 'EN-05']),
      task('PL-02', 'proposed', 'PL', ['GM-05', 'GM-04']),
      task('PL-03', 'proposed', 'PL', ['GM-02']),
      task('EN-07', 'todo', 'EN', ['EN-03', 'EN-05', 'GM-01']),
    ];

    const horiz = layoutGraph(tetris, groups, { orientation: 'horizontal', levelGap: 70 });
    const vert = layoutGraph(tetris, groups, { orientation: 'vertical', levelGap: 70 });
    assertNoOverlapsAndContained(horiz, tetris, groups);
    assertNoOverlapsAndContained(vert, tetris, groups);

    const hm = computeLayoutMetrics(horiz);
    const vm = computeLayoutMetrics(vert);
    expect(hm.behind).toBe(0);
    expect(vm.behind).toBe(0);
    expect(hm.crossings).toBeLessThanOrEqual(18);
    expect(vm.crossings).toBeLessThanOrEqual(18);
    expect(hm.bends).toBeLessThanOrEqual(26);
    expect(vm.bends).toBeLessThanOrEqual(26);
    expect(hm.space).toBeLessThanOrEqual(6.1);
    expect(vm.space).toBeLessThanOrEqual(6.7);

    // YOLO edge into yolo_before boundary GM-02 is active gold, while GM-02 -> GM-03 is not
    expect(horiz.edges.find((e) => e.from === 'GM-01' && e.to === 'GM-02')?.yolo).toBe(true);
    expect(horiz.edges.find((e) => e.from === 'GM-02' && e.to === 'GM-03')?.yolo).toBeUndefined();
  });

  it('maintains LANE_GAP clearance and strict stub containment across adjacent collapsed done-only and mixed lanes in horizontal and vertical orientations', () => {
    const { CW, CH, LANE_HEAD, LANE_PAD, LANE_GAP, STUB } = GRAPH_CONSTANTS;
    const groups: GraphGroupInput[] = [
      { id: 'FE', name: 'Frontend' },
      { id: 'TC', name: 'Token Compression' },
      { id: 'AW', name: 'Agent Workflow' },
    ];
    const tasks: GraphTaskInput[] = [
      task('FE-1', 'done', 'FE'),
      task('FE-2', 'done', 'FE'),
      task('FE-3', 'done', 'FE'),
      task('TC-1', 'done', 'TC'),
      task('TC-2', 'done', 'TC'),
      task('TC-3', 'done', 'TC'),
      task('AW-1', 'done', 'AW'),
      task('AW-2', 'done', 'AW'),
      task('AW-3', 'done', 'AW'),
      task('AW-4', 'doing', 'AW', ['AW-1']),
      task('UN-1', 'done', null),
      task('UN-2', 'done', null),
      task('UN-3', 'done', null),
    ];

    const folded = foldDone(tasks, groups, new Set());
    const visibleTasks = folded.tasks;

    const horiz = layoutGraph(visibleTasks, groups, {
      orientation: 'horizontal',
      levelGap: 90,
      stubs: folded.stubs,
    });
    assertNoOverlapsAndContained(horiz, visibleTasks, groups);

    expect(horiz.lanes).toHaveLength(4);
    for (let i = 0; i + 1 < horiz.lanes.length; i += 1) {
      const curr = horiz.lanes[i]!;
      const next = horiz.lanes[i + 1]!;
      expect(curr.top + curr.height).toBeLessThan(next.top);
      expect(next.top - (curr.top + curr.height)).toBe(LANE_GAP);
    }
    for (const stub of horiz.stubs) {
      const lane = horiz.lanes.find((l) => l.id === stub.groupId)!;
      expect(stub.x).toBeGreaterThanOrEqual(lane.left + LANE_PAD);
      expect(stub.x + CW).toBeLessThanOrEqual(lane.left + lane.width - LANE_PAD);
      expect(stub.y).toBeGreaterThanOrEqual(lane.top + LANE_HEAD);
      expect(stub.y + STUB).toBeLessThanOrEqual(lane.top + lane.height - LANE_PAD);
      if (lane.id !== 'AW') {
        expect(lane.height).toBe(LANE_HEAD + STUB + LANE_PAD);
      }
    }

    const vert = layoutGraph(visibleTasks, groups, {
      orientation: 'vertical',
      levelGap: 90,
      stubs: folded.stubs,
    });
    assertNoOverlapsAndContained(vert, visibleTasks, groups);

    expect(vert.lanes).toHaveLength(4);
    for (let i = 0; i + 1 < vert.lanes.length; i += 1) {
      const curr = vert.lanes[i]!;
      const next = vert.lanes[i + 1]!;
      expect(curr.left + curr.width).toBeLessThan(next.left);
      expect(next.left - (curr.left + curr.width)).toBe(LANE_GAP);
    }
    for (const stub of vert.stubs) {
      const lane = vert.lanes.find((l) => l.id === stub.groupId)!;
      expect(stub.x).toBeGreaterThanOrEqual(lane.left + LANE_PAD);
      expect(stub.x + CW).toBeLessThanOrEqual(lane.left + lane.width - LANE_PAD);
      expect(stub.y).toBeGreaterThanOrEqual(lane.top + LANE_HEAD);
      expect(stub.y + STUB).toBeLessThanOrEqual(lane.top + lane.height - LANE_PAD);
      expect(lane.height).toBeGreaterThanOrEqual(LANE_HEAD + CH + LANE_PAD);
    }
  });
});
