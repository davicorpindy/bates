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
  buildDepsMap,
  chainDepths,
  computeLineage,
  findCycles,
  impliedEdges,
  solveYoloLineage,
} from './analysis.js';
import type { GraphTaskInput } from './types.js';

function makeTask(
  id: string,
  opts: Partial<Omit<GraphTaskInput, 'id'>> = {},
): GraphTaskInput {
  return {
    id,
    title: opts.title ?? id,
    state: opts.state ?? 'todo',
    groupId: opts.groupId ?? null,
    deps: opts.deps ?? [],
    ...(opts.manualOrder !== undefined ? { manualOrder: opts.manualOrder } : {}),
    ...(opts.manual_order !== undefined ? { manual_order: opts.manual_order } : {}),
    ...(opts.yoloMode !== undefined ? { yoloMode: opts.yoloMode } : {}),
    ...(opts.yolo_mode !== undefined ? { yolo_mode: opts.yolo_mode } : {}),
  };
}

describe('chainDepths', () => {
  it('computes longest dependency path depths for both map and task array inputs', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('A'),
      makeTask('B', { deps: ['A'] }),
      makeTask('C', { deps: ['A'] }),
      makeTask('D', { deps: ['B'] }),
      makeTask('E', { deps: ['D', 'C'] }),
    ];

    const fromTasks = chainDepths(tasks);
    const fromMap = chainDepths(buildDepsMap(tasks));

    expect(Object.fromEntries(fromTasks)).toEqual({
      A: 0,
      B: 1,
      C: 1,
      D: 2,
      E: 3,
    });
    expect(Object.fromEntries(fromMap)).toEqual(Object.fromEntries(fromTasks));
  });

  it('resolves case-insensitive deps while preserving canonical task IDs', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('t_root'),
      makeTask('t_child', { deps: ['T_ROOT'] }),
    ];

    const deps = buildDepsMap(tasks);
    expect(deps.get('t_child')).toEqual(['t_root']);
    expect(Object.fromEntries(chainDepths(tasks))).toEqual({
      t_root: 0,
      t_child: 1,
    });
  });

  it('terminates safely if input contains a cycle', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('A', { deps: ['B'] }),
      makeTask('B', { deps: ['A'] }),
    ];
    const depths = chainDepths(tasks);
    expect(depths.size).toBe(2);
    expect(depths.has('A')).toBe(true);
    expect(depths.has('B')).toBe(true);
  });
});

describe('impliedEdges', () => {
  it('identifies transitive shortcut edges while preserving direct non-implied branches', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('A'),
      makeTask('B', { deps: ['A'] }),
      makeTask('C', { deps: ['A', 'B'] }),
      makeTask('D', { deps: ['C', 'A'] }),
    ];

    const implied = impliedEdges(tasks);
    expect([...implied].sort()).toEqual(['A>C', 'A>D']);
  });

  it('does not mark independent parallel diamond paths as implied', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('A'),
      makeTask('B', { deps: ['A'] }),
      makeTask('C', { deps: ['A'] }),
      makeTask('D', { deps: ['B', 'C'] }),
    ];

    expect([...impliedEdges(buildDepsMap(tasks))]).toEqual([]);
  });
});

describe('findCycles', () => {
  it('returns empty array for acyclic graphs and detects 2-node, 3-node, and self cycles', () => {
    const acyclic: GraphTaskInput[] = [
      makeTask('A'),
      makeTask('B', { deps: ['A'] }),
      makeTask('C', { deps: ['A', 'B'] }),
    ];
    expect(findCycles(acyclic)).toEqual([]);

    const cyclic: GraphTaskInput[] = [
      makeTask('A', { deps: ['C'] }),
      makeTask('B', { deps: ['A'] }),
      makeTask('C', { deps: ['B'] }),
      makeTask('S', { deps: ['S'] }),
    ];
    const cycles = findCycles(cyclic);
    expect(cycles).toHaveLength(2);
    expect(cycles.some((c) => c.length === 3 && c.includes('A') && c.includes('B') && c.includes('C'))).toBe(true);
    expect(cycles.some((c) => c.length === 1 && c[0] === 'S')).toBe(true);
  });
});

describe('solveYoloLineage & computeLineage', () => {
  it('solves outer yolo targets, upstream coverage, stop-before boundaries, and inactive review/done drivers', () => {
    const tasks: GraphTaskInput[] = [
      makeTask('t1', { state: 'done' }),
      makeTask('t2', { state: 'doing', deps: ['t1'] }),
      makeTask('t3', { state: 'todo', deps: ['t2'], yolo_mode: 'yolo' }),
      makeTask('t4', { state: 'proposed', deps: ['t3'], yolo_mode: 'yolo' }),
      makeTask('t5', { state: 'todo', deps: ['t2'], yolo_mode: 'yolo_before' }),
      makeTask('t6', { state: 'review', deps: ['t1'], yolo_mode: 'yolo' }),
    ];

    const yolo = solveYoloLineage(tasks);
    expect(yolo.targets).toEqual(['t4']);
    expect(yolo.stopBefore).toEqual(['t5']);
    expect(yolo.cover.get('t4')).toBe('t4');
    expect(yolo.cover.get('t3')).toBe('t4');
    expect(yolo.cover.get('t2')).toBe('t4');
    expect(yolo.cover.has('t5')).toBe(false);
    expect(yolo.cover.has('t6')).toBe(false);

    const lin = computeLineage(buildDepsMap(tasks), 't3');
    expect([...lin.upstream].sort()).toEqual(['t1', 't2', 't3']);
    expect([...lin.downstream].sort()).toEqual(['t3', 't4']);
  });
});
