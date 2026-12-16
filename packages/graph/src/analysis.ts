/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import type {
  GraphFocusSummary,
  GraphTaskInput,
  GraphYoloMode,
  GraphYoloSummary,
} from './types.js';

export function buildIdResolver(
  tasks: readonly GraphTaskInput[],
): (rawId: string) => string | undefined {
  const exact = new Set<string>();
  const upper = new Map<string, string>();
  for (const task of tasks) {
    exact.add(task.id);
    const key = task.id.toUpperCase();
    if (!upper.has(key)) {
      upper.set(key, task.id);
    }
  }
  return (rawId: string): string | undefined => {
    if (exact.has(rawId)) return rawId;
    return upper.get(rawId.toUpperCase());
  };
}

export function buildDepsMap(
  tasks: readonly GraphTaskInput[],
): Map<string, readonly string[]> {
  const resolve = buildIdResolver(tasks);
  const depsOf = new Map<string, readonly string[]>();
  for (const task of tasks) {
    const seen = new Set<string>();
    const resolved: string[] = [];
    for (const rawDep of task.deps) {
      const target = resolve(rawDep);
      if (target !== undefined && !seen.has(target)) {
        seen.add(target);
        resolved.push(target);
      }
    }
    depsOf.set(task.id, resolved);
  }
  return depsOf;
}

export function chainDepths(
  depsOf: ReadonlyMap<string, readonly string[]>,
): Map<string, number>;
export function chainDepths(tasks: readonly GraphTaskInput[]): Map<string, number>;
export function chainDepths(
  input: ReadonlyMap<string, readonly string[]> | readonly GraphTaskInput[],
): Map<string, number> {
  const deps = Array.isArray(input) ? buildDepsMap(input) : (input as ReadonlyMap<string, readonly string[]>);
  const depth = new Map<string, number>();

  for (const root of deps.keys()) {
    const stack: [string, boolean][] = [[root, false]];
    const onPath = new Set<string>();

    while (stack.length > 0) {
      const frame = stack.pop();
      if (!frame) continue;
      const [node, expanded] = frame;
      if (expanded) {
        onPath.delete(node);
        let best = 0;
        for (const dep of deps.get(node) ?? []) {
          const depDepth = depth.get(dep);
          if (depDepth !== undefined) {
            best = Math.max(best, depDepth + 1);
          }
        }
        depth.set(node, best);
      } else if (!depth.has(node) && !onPath.has(node)) {
        onPath.add(node);
        stack.push([node, true]);
        for (const dep of deps.get(node) ?? []) {
          if (deps.has(dep) && !depth.has(dep)) {
            stack.push([dep, false]);
          }
        }
      }
    }
  }

  return depth;
}

/**
 * Transitive reduction: returns `"dep>task"` keys for edges already implied by another
 * dependency path from the same task.
 */
export function impliedEdges(
  depsOf: ReadonlyMap<string, readonly string[]>,
): Set<string>;
export function impliedEdges(tasks: readonly GraphTaskInput[]): Set<string>;
export function impliedEdges(
  input: ReadonlyMap<string, readonly string[]> | readonly GraphTaskInput[],
): Set<string> {
  const deps = Array.isArray(input) ? buildDepsMap(input) : (input as ReadonlyMap<string, readonly string[]>);
  const memo = new Map<string, Set<string>>();

  const upOf = (node: string): Set<string> => {
    const cached = memo.get(node);
    if (cached) return cached;
    const seen = new Set<string>();
    const stack = [...(deps.get(node) ?? [])];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (curr === undefined || seen.has(curr)) continue;
      seen.add(curr);
      for (const dep of deps.get(curr) ?? []) {
        stack.push(dep);
      }
    }
    memo.set(node, seen);
    return seen;
  };

  const out = new Set<string>();
  for (const [taskId, ds] of deps) {
    for (const d of ds) {
      if (ds.some((other) => other !== d && upOf(other).has(d))) {
        out.add(`${d}>${taskId}`);
      }
    }
  }
  return out;
}

export function findCycles(tasks: readonly GraphTaskInput[]): string[][] {
  const deps = buildDepsMap(tasks);
  const color = new Map<string, number>();
  const cycles: string[][] = [];
  const seen = new Set<string>();

  for (const root of deps.keys()) {
    if (color.get(root)) continue;
    color.set(root, 1);
    const path: string[] = [root];
    const stack: [string, readonly string[], number][] = [
      [root, deps.get(root) ?? [], 0],
    ];

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      const [curr, adj, idx] = top;
      if (idx >= adj.length) {
        color.set(curr, 2);
        stack.pop();
        path.pop();
        continue;
      }
      top[2] = idx + 1;
      const next = adj[idx];
      if (next === undefined || !deps.has(next)) continue;

      if (color.get(next) === 1) {
        const start = path.indexOf(next);
        if (start >= 0) {
          const cycle = path.slice(start);
          const sig = [...cycle].sort().join(',');
          if (cycle.length >= 1 && !seen.has(sig)) {
            seen.add(sig);
            cycles.push(cycle);
          }
        }
      } else if (!color.get(next)) {
        color.set(next, 1);
        path.push(next);
        stack.push([next, deps.get(next) ?? [], 0]);
      }
    }
  }

  return cycles;
}

export function computeLineage(
  depsOf: ReadonlyMap<string, readonly string[]>,
  taskId: string,
): GraphFocusSummary {
  const upstream = new Set<string>([taskId]);
  const downstream = new Set<string>([taskId]);

  const upStack = [taskId];
  while (upStack.length > 0) {
    const curr = upStack.pop();
    if (curr === undefined) continue;
    for (const dep of depsOf.get(curr) ?? []) {
      if (!upstream.has(dep)) {
        upstream.add(dep);
        upStack.push(dep);
      }
    }
  }

  const children = new Map<string, string[]>();
  for (const [id, ds] of depsOf) {
    for (const d of ds) {
      const list = children.get(d);
      if (list) {
        list.push(id);
      } else {
        children.set(d, [id]);
      }
    }
  }

  const downStack = [taskId];
  while (downStack.length > 0) {
    const curr = downStack.pop();
    if (curr === undefined) continue;
    for (const child of children.get(curr) ?? []) {
      if (!downstream.has(child)) {
        downstream.add(child);
        downStack.push(child);
      }
    }
  }

  return { taskId, upstream, downstream };
}

function taskYoloMode(task: GraphTaskInput): GraphYoloMode {
  return task.yoloMode ?? task.yolo_mode ?? 'off';
}

function isActiveYoloTask(task: GraphTaskInput): boolean {
  return task.state !== 'review' && task.state !== 'done';
}

/**
 * Computes active YOLO lineage coverage (`cover: taskId -> targetOrStopId`) matching
 * Kanvas `yoloCoverIn` and `@bates/core` `solveYoloSubgraph`.
 */
export function solveYoloLineage(
  tasks: readonly GraphTaskInput[],
  depsOfInput?: ReadonlyMap<string, readonly string[]>,
): GraphYoloSummary & { readonly stopSet: ReadonlySet<string> } {
  const depsOf = depsOfInput ?? buildDepsMap(tasks);

  const upstreamOf = (rootId: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [...(depsOf.get(rootId) ?? [])];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (curr === undefined || seen.has(curr)) continue;
      seen.add(curr);
      for (const dep of depsOf.get(curr) ?? []) {
        stack.push(dep);
      }
    }
    return seen;
  };

  const stopCards = tasks.filter(
    (t) => taskYoloMode(t) === 'yolo_before' && isActiveYoloTask(t),
  );
  const stopSet = new Set(stopCards.map((t) => t.id));

  const yoloCards = tasks.filter(
    (t) => taskYoloMode(t) === 'yolo' && isActiveYoloTask(t) && !stopSet.has(t.id),
  );

  const reach: Array<readonly [GraphTaskInput, Set<string>]> = yoloCards.map((t) => [
    t,
    upstreamOf(t.id),
  ]);
  const held: Array<readonly [GraphTaskInput, Set<string>]> = stopCards.map((t) => [
    t,
    upstreamOf(t.id),
  ]);

  const inside = new Set<string>();
  for (const [, up] of reach) {
    for (const id of up) inside.add(id);
  }
  for (const [, up] of held) {
    for (const id of up) inside.add(id);
  }

  const cover = new Map<string, string>();
  const targets: string[] = [];
  const put = (id: string, holderId: string): void => {
    if (!stopSet.has(id) && !cover.has(id)) {
      cover.set(id, holderId);
    }
  };

  for (const [task, up] of reach) {
    if (inside.has(task.id)) continue;
    targets.push(task.id);
    put(task.id, task.id);
    for (const id of up) {
      put(id, task.id);
    }
  }

  for (const [task, up] of held) {
    for (const id of up) {
      put(id, task.id);
    }
  }

  const targetSet = new Set(targets);
  const upstream: string[] = [];
  for (const id of cover.keys()) {
    if (!targetSet.has(id)) {
      upstream.push(id);
    }
  }

  return {
    cover,
    targets,
    stopBefore: stopCards.map((t) => t.id),
    upstream,
    stopSet,
  };
}
