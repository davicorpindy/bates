import { describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  assertAcyclic,
  computeReady,
  getUnresolvedDependencies,
  getUpstreamAncestors,
  solveYoloSubgraph,
  topologicalSort,
  wouldCreateCycle,
  type DependencyEdge,
} from './dag.js';
import { BatesError } from './errors.js';
import type { Card } from './types.js';

const NOW = '2026-12-14T01:00:00.000Z';

function makeCard(overrides: Partial<Card> & Pick<Card, 'id'>): Card {
  return {
    title: `Card ${overrides.id}`,
    description: '',
    column: 'ready',
    priority: 'P1',
    rank: 'a0',
    department: null,
    repo: null,
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: null,
    semver_bump: 'none',
    version: 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [],
    metadata_json: '{}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

describe('@bates/core DefaultDagEngine', () => {
  const dag = new DefaultDagEngine();

  it('rejects direct self-loops with DAG_CYCLE', () => {
    expect(wouldCreateCycle([], 't_001', 't_001')).toBe(true);
    expect(() => assertAcyclic([], 't_001', 't_001')).toThrowError(BatesError);

    try {
      dag.assertAcyclic([], 't_001', 't_001');
      expect.unreachable('Expected DAG_CYCLE error');
    } catch (err) {
      expect(err).toBeInstanceOf(BatesError);
      expect((err as BatesError).code).toBe('DAG_CYCLE');
    }
  });

  it('rejects 3-node cycles with DAG_CYCLE', () => {
    // t_002 depends on t_001; t_003 depends on t_002
    const deps: DependencyEdge[] = [
      { card_id: 't_002', depends_on_id: 't_001' },
      { card_id: 't_003', depends_on_id: 't_002' },
    ];

    // Adding t_001 -> t_003 closes 3-node cycle t_001 -> t_003 -> t_002 -> t_001
    expect(dag.wouldCreateCycle(deps, 't_001', 't_003')).toBe(true);
    expect(dag.wouldCreateCycle(deps, 't_004', 't_003')).toBe(false);

    try {
      dag.assertAcyclic(deps, 't_001', 't_003');
      expect.unreachable('Expected DAG_CYCLE error');
    } catch (err) {
      expect(err).toBeInstanceOf(BatesError);
      expect((err as BatesError).code).toBe('DAG_CYCLE');
    }

    // topologicalSort also rejects an existing cycle
    const cyclicDeps: DependencyEdge[] = [
      ...deps,
      { card_id: 't_001', depends_on_id: 't_003' },
    ];
    try {
      dag.topologicalSort(['t_001', 't_002', 't_003'], cyclicDeps);
      expect.unreachable('Expected DAG_CYCLE error');
    } catch (err) {
      expect(err).toBeInstanceOf(BatesError);
      expect((err as BatesError).code).toBe('DAG_CYCLE');
    }
  });

  it('orders dependencies before dependents in topologicalSort', () => {
    const deps: DependencyEdge[] = [
      { card_id: 'd', depends_on_id: 'b' },
      { card_id: 'd', depends_on_id: 'c' },
      { card_id: 'b', depends_on_id: 'a' },
      { card_id: 'c', depends_on_id: 'a' },
    ];
    const order = topologicalSort(['d', 'c', 'b', 'a'], deps);
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('c'));
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('d'));
    expect(order.indexOf('c')).toBeLessThan(order.indexOf('d'));
  });

  it('transitions diamond DAG child from blocked to ready only after both parents are done', () => {
    // Diamond: root -> left, root -> right, (left, right) -> leaf
    const deps: DependencyEdge[] = [
      { card_id: 'left', depends_on_id: 'root' },
      { card_id: 'right', depends_on_id: 'root' },
      { card_id: 'leaf', depends_on_id: 'left' },
      { card_id: 'leaf', depends_on_id: 'right' },
    ];

    // Step 1: root is done, left is done, right is in_progress, leaf is in backlog
    const step1Cards: Card[] = [
      makeCard({ id: 'root', column: 'done' }),
      makeCard({ id: 'left', column: 'done' }),
      makeCard({ id: 'right', column: 'in_progress' }),
      makeCard({ id: 'leaf', column: 'backlog' }),
    ];
    const step1Map = new Map(step1Cards.map((c) => [c.id, c]));
    expect(getUnresolvedDependencies('leaf', step1Map, deps)).toEqual(['right']);
    expect(dag.computeReady(step1Cards, deps).map((c) => c.id)).toEqual([]);

    // Step 2: right hits done -> leaf becomes ready!
    const step2Cards: Card[] = [
      makeCard({ id: 'root', column: 'done' }),
      makeCard({ id: 'left', column: 'done' }),
      makeCard({ id: 'right', column: 'done' }),
      makeCard({ id: 'leaf', column: 'backlog' }),
    ];
    const step2Map = new Map(step2Cards.map((c) => [c.id, c]));
    expect(dag.getUnresolvedDependencies('leaf', step2Map, deps)).toEqual([]);
    expect(dag.computeReady(step2Cards, deps).map((c) => c.id)).toEqual(['leaf']);
  });

  it('excludes cards with active leases and applies metadata filters', () => {
    const cards: Card[] = [
      makeCard({
        id: 'c1',
        column: 'ready',
        department: 'core',
        repo: 'bureauhaus',
        target_release: 'v0.1.0',
      }),
      makeCard({
        id: 'c2',
        column: 'backlog',
        department: 'core',
        repo: 'bureauhaus',
        target_release: 'v0.1.0',
      }),
      makeCard({
        id: 'c3',
        column: 'ready',
        department: 'ui',
        repo: 'bureauhaus',
        target_release: 'v0.1.0',
      }),
      makeCard({
        id: 'c4',
        column: 'review',
        department: 'core',
        repo: 'bureauhaus',
        target_release: 'v0.1.0',
      }),
    ];

    const activeLeases = new Set<string>(['c1']);
    const ready = computeReady(cards, [], activeLeases, {
      department: 'core',
      repo: 'bureauhaus',
      target_release: 'v0.1.0',
    });
    expect(ready.map((c) => c.id)).toEqual(['c2']);

    const withReview = computeReady(cards, [], activeLeases, {
      eligible_columns: ['review'],
    });
    expect(withReview.map((c) => c.id)).toEqual(['c4']);
  });

  it('orders ready cards stably by priority (P0 < P1 < P2) then lexicographical rank', () => {
    const cards: Card[] = [
      makeCard({ id: 'p2_a', priority: 'P2', rank: 'a0' }),
      makeCard({ id: 'p1_late', priority: 'P1', rank: 'a2' }),
      makeCard({ id: 'p0_late', priority: 'P0', rank: 'a1' }),
      makeCard({ id: 'p1_early_first', priority: 'P1', rank: 'a0' }),
      makeCard({ id: 'p1_early_second', priority: 'P1', rank: 'a0' }),
      makeCard({ id: 'p0_early', priority: 'P0', rank: 'a0V' }),
    ];

    const ordered = dag.computeReady(cards, []);
    expect(ordered.map((c) => c.id)).toEqual([
      'p0_early',
      'p0_late',
      'p1_early_first',
      'p1_early_second',
      'p1_late',
      'p2_a',
    ]);
  });

  it('solves YOLO subgraph roles, nested targets, stop_before guards, and inactive columns', () => {
    const deps: DependencyEdge[] = [
      { card_id: 'b', depends_on_id: 'a' },
      { card_id: 'inner', depends_on_id: 'b' },
      { card_id: 'stop', depends_on_id: 'inner' },
      { card_id: 'outer', depends_on_id: 'stop' },
      { card_id: 'stop_leaf', depends_on_id: 'prep' },
      { card_id: 'unblocked_after_backlog', depends_on_id: 'normal_up' },
    ];
    const cards: Card[] = [
      makeCard({ id: 'a', column: 'ready' }),
      makeCard({ id: 'b', column: 'in_progress' }),
      makeCard({ id: 'inner', column: 'ready', yolo_mode: 'yolo' }),
      makeCard({ id: 'stop', column: 'ready', yolo_mode: 'yolo_before' }),
      makeCard({ id: 'outer', column: 'ready', yolo_mode: 'yolo' }),
      makeCard({ id: 'prep', column: 'ready' }),
      makeCard({ id: 'stop_leaf', column: 'ready', yolo_mode: 'yolo_before' }),
      makeCard({ id: 'normal_up', column: 'ready' }),
      makeCard({ id: 'unblocked_after_backlog', column: 'backlog', yolo_mode: 'yolo' }),
      makeCard({ id: 'unrelated', column: 'ready' }),
    ];

    const solved = dag.solveYoloSubgraph(cards, deps);
    expect(solved.target_ids).toEqual(['outer']);
    expect(solved.stop_before_ids).toEqual(['stop', 'stop_leaf']);
    expect(solved.nodes.get('outer')?.role).toBe('target');
    expect(solved.nodes.get('outer')?.chain_target_ids).toEqual(['outer']);
    expect(solved.nodes.get('stop')?.role).toBe('stop_before');
    expect(solved.nodes.get('stop')?.chain_target_ids).toEqual([]);
    expect(solved.nodes.get('inner')?.role).toBe('intermediate');
    expect(solved.nodes.get('inner')?.chain_target_ids).toEqual(['outer', 'stop']);
    expect(solved.nodes.get('a')?.role).toBe('intermediate');
    expect(solved.nodes.get('b')?.role).toBe('intermediate');
    expect(solved.nodes.get('prep')?.role).toBe('intermediate');
    expect(solved.nodes.get('stop_leaf')?.role).toBe('stop_before');
    // Unapproved backlog card must not activate YOLO on upstream cards
    expect(solved.nodes.get('normal_up')?.role).toBe('none');
    expect(solved.nodes.get('unblocked_after_backlog')?.role).toBe('none');
    expect(solved.nodes.get('unrelated')?.role).toBe('none');

    expect([...getUpstreamAncestors('outer', deps)].sort()).toEqual([
      'a',
      'b',
      'inner',
      'stop',
    ]);

    const readyWithoutStops = solveYoloSubgraph(cards, deps);
    expect(readyWithoutStops.intermediate_ids).toEqual(['a', 'b', 'inner', 'prep']);

    const readyForAgent = computeReady(
      [
        makeCard({ id: 'r1', column: 'ready', yolo_mode: 'off' }),
        makeCard({ id: 'r2', column: 'ready', yolo_mode: 'yolo' }),
        makeCard({ id: 'r3', column: 'ready', yolo_mode: 'yolo_before' }),
      ],
      [],
      undefined,
      { exclude_yolo_stop_before: true },
    );
    expect(readyForAgent.map((c) => c.id)).toEqual(['r1', 'r2']);
  });
});
