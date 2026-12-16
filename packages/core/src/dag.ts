import { errors } from './errors.js';
import type { ComputeReadyOptions, DagEngine } from './store.js';
import type { Card, CardColumn, CardDependency, Priority, YoloMode, YoloRole } from './types.js';

export type DependencyEdge = Pick<CardDependency, 'card_id' | 'depends_on_id'>;
export type CardColumnRef = Pick<Card, 'id' | 'column'>;
export type YoloCardRef = Pick<Card, 'id' | 'column'> & {
  yolo_mode?: YoloMode | undefined;
};

export interface YoloNodeInfo {
  card_id: string;
  role: YoloRole;
  chain_target_ids: string[];
  covered_by_id: string | null;
}

export interface YoloGraphSolution {
  target_ids: string[];
  stop_before_ids: string[];
  intermediate_ids: string[];
  nodes: ReadonlyMap<string, YoloNodeInfo>;
}

const DEFAULT_ELIGIBLE_COLUMNS: ReadonlySet<CardColumn> = new Set([
  'backlog',
  'ready',
]);

const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

/**
 * Returns true if adding `cardId -> dependsOnId` ("cardId depends on dependsOnId")
 * would introduce a cycle into the dependency graph.
 */
export function wouldCreateCycle(
  dependencies: ReadonlyArray<DependencyEdge>,
  cardId: string,
  dependsOnId: string,
): boolean {
  if (cardId === dependsOnId) {
    return true;
  }

  const adj = new Map<string, string[]>();
  for (const edge of dependencies) {
    let list = adj.get(edge.card_id);
    if (!list) {
      list = [];
      adj.set(edge.card_id, list);
    }
    list.push(edge.depends_on_id);
  }

  const visited = new Set<string>([dependsOnId]);
  const queue: string[] = [dependsOnId];

  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]!;
    const neighbors = adj.get(current);
    if (!neighbors) {
      continue;
    }
    for (const next of neighbors) {
      if (next === cardId) {
        return true;
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return false;
}

/**
 * Throws `DAG_CYCLE` if adding `cardId -> dependsOnId` would create a cycle.
 */
export function assertAcyclic(
  dependencies: ReadonlyArray<DependencyEdge>,
  cardId: string,
  dependsOnId: string,
): void {
  if (wouldCreateCycle(dependencies, cardId, dependsOnId)) {
    throw errors.dagCycle(
      cardId === dependsOnId
        ? `Card "${cardId}" cannot depend on itself`
        : `Adding dependency "${cardId}" -> "${dependsOnId}" would create a cycle`,
      {
        card_id: cardId,
        depends_on_id: dependsOnId,
      },
    );
  }
}

/**
 * Deterministically sorts `cardIds` in topological order with dependencies placed
 * before their dependents (Kahn's algorithm). Throws `DAG_CYCLE` if a cycle exists.
 */
export function topologicalSort(
  cardIds: ReadonlyArray<string>,
  dependencies: ReadonlyArray<DependencyEdge>,
): string[] {
  const uniqueIds: string[] = [];
  const nodeSet = new Set<string>();
  for (const id of cardIds) {
    if (!nodeSet.has(id)) {
      nodeSet.add(id);
      uniqueIds.push(id);
    }
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of uniqueIds) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }

  const seenEdges = new Set<string>();
  for (const edge of dependencies) {
    if (!nodeSet.has(edge.card_id) || !nodeSet.has(edge.depends_on_id)) {
      continue;
    }
    const edgeKey = `${edge.depends_on_id}\0${edge.card_id}`;
    if (seenEdges.has(edgeKey)) {
      continue;
    }
    seenEdges.add(edgeKey);

    if (edge.card_id === edge.depends_on_id) {
      throw errors.dagCycle(`Self-dependency detected on card "${edge.card_id}"`, {
        card_id: edge.card_id,
        depends_on_id: edge.depends_on_id,
      });
    }

    dependents.get(edge.depends_on_id)!.push(edge.card_id);
    inDegree.set(edge.card_id, (inDegree.get(edge.card_id) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const id of uniqueIds) {
    if (inDegree.get(id) === 0) {
      queue.push(id);
    }
  }

  const sorted: string[] = [];
  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]!;
    sorted.push(current);

    for (const dependentId of dependents.get(current)!) {
      const nextDegree = (inDegree.get(dependentId) ?? 0) - 1;
      inDegree.set(dependentId, nextDegree);
      if (nextDegree === 0) {
        queue.push(dependentId);
      }
    }
  }

  if (sorted.length !== uniqueIds.length) {
    const cycleNodes = uniqueIds.filter((id) => (inDegree.get(id) ?? 0) > 0);
    throw errors.dagCycle('Cycle detected in card dependency graph', {
      cycle_nodes: cycleNodes,
    });
  }

  return sorted;
}

/**
 * Returns unique `depends_on_id` entries for `cardId` whose target card is missing
 * or not yet in the `'done'` column.
 */
export function getUnresolvedDependencies(
  cardId: string,
  cardsById: ReadonlyMap<string, CardColumnRef>,
  dependencies: ReadonlyArray<DependencyEdge>,
): string[] {
  const unresolved: string[] = [];
  const seen = new Set<string>();

  for (const dep of dependencies) {
    if (dep.card_id !== cardId || seen.has(dep.depends_on_id)) {
      continue;
    }
    seen.add(dep.depends_on_id);
    const parent = cardsById.get(dep.depends_on_id);
    if (!parent || parent.column !== 'done') {
      unresolved.push(dep.depends_on_id);
    }
  }

  return unresolved;
}

/**
 * Filters and stably orders cards ready for execution:
 * - card column is in `options?.eligible_columns ?? ['backlog', 'ready']`
 * - optional metadata filters (`department`, `repo`, `target_release`, `priority`) match
 * - card does not have an active lease
 * - all dependencies are resolved (`column === 'done'`)
 * Sorted stably by priority (`P0` < `P1` < `P2`), then lexicographical ASCII `rank`.
 */
export function computeReady(
  cards: ReadonlyArray<Card>,
  dependencies: ReadonlyArray<DependencyEdge>,
  activeLeaseCardIds?: ReadonlySet<string>,
  options?: ComputeReadyOptions,
): Card[] {
  const eligibleColumns = options?.eligible_columns
    ? new Set<CardColumn>(options.eligible_columns)
    : DEFAULT_ELIGIBLE_COLUMNS;

  const cardsById = new Map<string, CardColumnRef>();
  for (const card of cards) {
    cardsById.set(card.id, card);
  }

  const ready: Card[] = [];
  for (const card of cards) {
    if (!eligibleColumns.has(card.column)) {
      continue;
    }
    if (options?.department !== undefined && card.department !== options.department) {
      continue;
    }
    if (options?.repo !== undefined && card.repo !== options.repo) {
      continue;
    }
    if (
      options?.target_release !== undefined &&
      card.target_release !== options.target_release
    ) {
      continue;
    }
    if (options?.priority !== undefined && card.priority !== options.priority) {
      continue;
    }
    if (options?.exclude_yolo_stop_before && card.yolo_mode === 'yolo_before') {
      continue;
    }
    if (activeLeaseCardIds?.has(card.id)) {
      continue;
    }
    if (getUnresolvedDependencies(card.id, cardsById, dependencies).length > 0) {
      continue;
    }
    ready.push(card);
  }

  ready.sort((a, b) => {
    const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (priorityDiff !== 0) {
      return priorityDiff;
    }
    if (a.rank < b.rank) {
      return -1;
    }
    if (a.rank > b.rank) {
      return 1;
    }
    return 0;
  });

  return ready;
}

const ACTIVE_YOLO_DRIVER_COLUMNS: ReadonlySet<CardColumn> = new Set([
  'ready',
  'in_progress',
  'blocked',
]);

function isActiveYoloDriver(card: YoloCardRef): boolean {
  return ACTIVE_YOLO_DRIVER_COLUMNS.has(card.column);
}

function buildDepsByCardMap(
  dependencies: ReadonlyArray<DependencyEdge>,
): Map<string, string[]> {
  const depsByCard = new Map<string, string[]>();
  for (const edge of dependencies) {
    let list = depsByCard.get(edge.card_id);
    if (!list) {
      list = [];
      depsByCard.set(edge.card_id, list);
    }
    list.push(edge.depends_on_id);
  }
  return depsByCard;
}

function collectUpstreamFromMap(
  rootId: string,
  depsByCard: ReadonlyMap<string, ReadonlyArray<string>>,
): Set<string> {
  const visited = new Set<string>();
  const stack = [...(depsByCard.get(rootId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === rootId || visited.has(current)) {
      continue;
    }
    visited.add(current);
    const parents = depsByCard.get(current);
    if (parents) {
      for (const parent of parents) {
        if (parent !== rootId && !visited.has(parent)) {
          stack.push(parent);
        }
      }
    }
  }
  return visited;
}

/**
 * Returns the set of strict upstream ancestor card IDs that `cardId` transitively depends on.
 * Cycle-safe via visited tracking.
 */
export function getUpstreamAncestors(
  cardId: string,
  dependencies: ReadonlyArray<DependencyEdge>,
): Set<string> {
  return collectUpstreamFromMap(cardId, buildDepsByCardMap(dependencies));
}

/**
 * Computes derived YOLO subgraph roles (`none`, `intermediate`, `target`, `stop_before`)
 * and covering chain target IDs from the dependency DAG and each card's `yolo_mode`.
 */
export function solveYoloSubgraph(
  cards: ReadonlyArray<YoloCardRef>,
  dependencies: ReadonlyArray<DependencyEdge>,
): YoloGraphSolution {
  const depsByCard = buildDepsByCardMap(dependencies);

  const stopCards = cards.filter(
    (c) => c.yolo_mode === 'yolo_before' && isActiveYoloDriver(c),
  );
  const stopSet = new Set(stopCards.map((c) => c.id));
  const yoloCards = cards.filter(
    (c) => c.yolo_mode === 'yolo' && isActiveYoloDriver(c) && !stopSet.has(c.id),
  );

  const upstreamByDriver = new Map<string, Set<string>>();
  const inside = new Set<string>();
  for (const driver of [...yoloCards, ...stopCards]) {
    const up = collectUpstreamFromMap(driver.id, depsByCard);
    upstreamByDriver.set(driver.id, up);
    for (const id of up) {
      inside.add(id);
    }
  }

  const outerTargets = yoloCards.filter((c) => !inside.has(c.id));
  const outerTargetSet = new Set(outerTargets.map((c) => c.id));

  const targetIds = outerTargets.map((c) => c.id);
  const stopBeforeIds = stopCards.map((c) => c.id);
  const intermediateIds: string[] = [];
  const nodes = new Map<string, YoloNodeInfo>();

  for (const card of cards) {
    if (stopSet.has(card.id)) {
      nodes.set(card.id, {
        card_id: card.id,
        role: 'stop_before',
        chain_target_ids: [],
        covered_by_id: null,
      });
      continue;
    }

    if (outerTargetSet.has(card.id)) {
      nodes.set(card.id, {
        card_id: card.id,
        role: 'target',
        chain_target_ids: [card.id],
        covered_by_id: card.id,
      });
      continue;
    }

    if (card.column === 'done' || card.column === 'archived') {
      nodes.set(card.id, {
        card_id: card.id,
        role: 'none',
        chain_target_ids: [],
        covered_by_id: null,
      });
      continue;
    }

    const coveringIds: string[] = [];
    for (const target of outerTargets) {
      if (upstreamByDriver.get(target.id)?.has(card.id)) {
        coveringIds.push(target.id);
      }
    }
    for (const stop of stopCards) {
      if (upstreamByDriver.get(stop.id)?.has(card.id) && !coveringIds.includes(stop.id)) {
        coveringIds.push(stop.id);
      }
    }

    if (coveringIds.length > 0) {
      intermediateIds.push(card.id);
      nodes.set(card.id, {
        card_id: card.id,
        role: 'intermediate',
        chain_target_ids: coveringIds,
        covered_by_id: coveringIds[0] ?? null,
      });
    } else {
      nodes.set(card.id, {
        card_id: card.id,
        role: 'none',
        chain_target_ids: [],
        covered_by_id: null,
      });
    }
  }

  return {
    target_ids: targetIds,
    stop_before_ids: stopBeforeIds,
    intermediate_ids: intermediateIds,
    nodes,
  };
}

/**
 * Default implementation of the Store `DagEngine` contract.
 */
export class DefaultDagEngine implements DagEngine {
  wouldCreateCycle(
    dependencies: ReadonlyArray<DependencyEdge>,
    cardId: string,
    dependsOnId: string,
  ): boolean {
    return wouldCreateCycle(dependencies, cardId, dependsOnId);
  }

  assertAcyclic(
    dependencies: ReadonlyArray<DependencyEdge>,
    cardId: string,
    dependsOnId: string,
  ): void {
    assertAcyclic(dependencies, cardId, dependsOnId);
  }

  topologicalSort(
    cardIds: ReadonlyArray<string>,
    dependencies: ReadonlyArray<DependencyEdge>,
  ): string[] {
    return topologicalSort(cardIds, dependencies);
  }

  getUnresolvedDependencies(
    cardId: string,
    cardsById: ReadonlyMap<string, CardColumnRef>,
    dependencies: ReadonlyArray<DependencyEdge>,
  ): string[] {
    return getUnresolvedDependencies(cardId, cardsById, dependencies);
  }

  computeReady(
    cards: ReadonlyArray<Card>,
    dependencies: ReadonlyArray<DependencyEdge>,
    activeLeaseCardIds?: ReadonlySet<string>,
    options?: ComputeReadyOptions,
  ): Card[] {
    return computeReady(cards, dependencies, activeLeaseCardIds, options);
  }

  solveYoloSubgraph(
    cards: ReadonlyArray<YoloCardRef>,
    dependencies: ReadonlyArray<DependencyEdge>,
  ): YoloGraphSolution {
    return solveYoloSubgraph(cards, dependencies);
  }
}
