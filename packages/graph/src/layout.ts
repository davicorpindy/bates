/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import {
  buildDepsMap,
  buildIdResolver,
  chainDepths,
  computeLineage,
  impliedEdges,
  solveYoloLineage,
} from './analysis.js';
import { GRAPH_CONSTANTS, GROUP_COLORS, UNGROUPED_COLOR } from './constants.js';
import { edgeCurve, inPort, outPort } from './curve.js';
import { foldDone } from './fold.js';
import type {
  CubicSegment,
  DoneStubInput,
  GraphFocusSummary,
  GraphGroupInput,
  GraphLayoutOptions,
  GraphLayoutResult,
  GraphTaskInput,
  PlacedEdge,
  PlacedLane,
  PlacedStub,
  Point,
  ReadableViewResult,
  ViewportRect,
} from './types.js';

interface InternalLane {
  id: string | null;
  name: string;
  color: string;
  cells: Map<number, string[]>;
  lo: number;
  hi: number;
  track: number;
  left: number;
  top: number;
  width: number;
  height: number;
  base: number;
}

interface InternalLayoutOptions {
  vertical: boolean;
  levelGap: number;
  manual: boolean;
  emptyLanes: boolean;
  stubs: readonly DoneStubInput[];
  alone: ReadonlySet<string | null>;
  allTasks: readonly GraphTaskInput[];
  focusedTaskId: string | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function inversions(a: number[]): number {
  if (a.length < 2) return 0;
  const mid = a.length >> 1;
  const l = a.slice(0, mid);
  const r = a.slice(mid);
  let n = inversions(l) + inversions(r);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < l.length && j < r.length) {
    const lv = l[i]!;
    const rv = r[j]!;
    if (lv <= rv) {
      a[k++] = lv;
      i += 1;
    } else {
      a[k++] = rv;
      j += 1;
      n += l.length - i;
    }
  }
  while (i < l.length) a[k++] = l[i++]!;
  while (j < r.length) a[k++] = r[j++]!;
  return n;
}

function normalizeStringSet(
  input: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!input) return new Set();
  return input instanceof Set ? input : new Set(input);
}

function normalizeGroupFilter(
  filter: GraphLayoutOptions['groupFilter'],
): ReadonlySet<string | null> | null {
  if (filter === undefined) return null;
  if (filter === null) return new Set([null]);
  if (typeof filter === 'string') return new Set([filter]);
  const set = filter instanceof Set ? filter : new Set(filter);
  return set.size > 0 ? set : null;
}

function resolveGroupId(groupId: string | null, knownGroups: ReadonlySet<string>): string | null {
  return groupId !== null && knownGroups.has(groupId) ? groupId : null;
}

function layoutIn(
  tasks: readonly GraphTaskInput[],
  groups: readonly GraphGroupInput[],
  opts: InternalLayoutOptions,
): GraphLayoutResult {
  const {
    CW,
    CH,
    GAP_Y,
    LANE_HEAD,
    LANE_PAD,
    LANE_GAP,
    ARROW,
    SLOT,
    SLOT_GAP,
    PORT_GAP,
    PORT_MARGIN,
    STUB,
  } = GRAPH_CONSTANTS;
  const { vertical, levelGap, manual, emptyLanes, stubs, alone, allTasks, focusedTaskId } = opts;

  const depsOf = buildDepsMap(tasks);
  const depth = chainDepths(depsOf);
  let maxDepth = 0;
  for (const d of depth.values()) {
    if (d > maxDepth) maxDepth = d;
  }
  const implied = impliedEdges(depsOf);

  const CL = vertical ? CH : CW;
  const CA = vertical ? CW : CH;
  const P = (along: number, across: number): Point =>
    vertical ? { x: across, y: along } : { x: along, y: across };
  const colStart = (d: number): number => (vertical ? LANE_HEAD : LANE_PAD) + d * (CL + levelGap);

  const knownGroups = new Set(groups.map((g) => g.id));
  const lanes: InternalLane[] = groups
    .map((g, i) => ({
      id: g.id as string | null,
      name: g.name,
      color: g.color ?? GROUP_COLORS[i % GROUP_COLORS.length]!,
      cells: new Map<number, string[]>(),
      lo: Infinity,
      hi: -Infinity,
      track: 0,
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      base: 0,
    }))
    .filter(
      (l) =>
        emptyLanes ||
        tasks.some((t) => resolveGroupId(t.groupId, knownGroups) === l.id) ||
        stubs.some((s) => s.groupId === l.id),
    );

  if (
    tasks.some((t) => resolveGroupId(t.groupId, knownGroups) === null) ||
    stubs.some((s) => s.groupId === null)
  ) {
    lanes.push({
      id: null,
      name: 'Ungrouped',
      color: UNGROUPED_COLOR,
      cells: new Map<number, string[]>(),
      lo: Infinity,
      hi: -Infinity,
      track: 0,
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      base: 0,
    });
  }

  const laneById = new Map<string | null, InternalLane>(lanes.map((l) => [l.id, l]));
  const laneIndex = new Map<InternalLane, number>(lanes.map((l, i) => [l, i]));
  const laneOfTask = (t: GraphTaskInput): InternalLane => {
    const gid = resolveGroupId(t.groupId, knownGroups);
    return laneById.get(gid)!;
  };

  const size = new Map<string, number>();
  const laneOf = new Map<string, InternalLane>();
  const depthOf = new Map<string, number>();
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();

  const addNode = (k: string, lane: InternalLane, d: number, s: number): void => {
    size.set(k, s);
    laneOf.set(k, lane);
    depthOf.set(k, d);
    up.set(k, []);
    down.set(k, []);
    let cell = lane.cells.get(d);
    if (!cell) {
      cell = [];
      lane.cells.set(d, cell);
    }
    cell.push(k);
  };

  for (const t of tasks) {
    addNode(t.id, laneOfTask(t), depth.get(t.id) ?? 0, CA);
  }
  for (const s of stubs) {
    const lane = laneById.get(s.groupId);
    if (!lane) continue;
    let minD = Infinity;
    for (const d of lane.cells.keys()) {
      if (d < minD) minD = d;
    }
    const d = minD < Infinity ? minD : 0;
    addNode(s.key, lane, d, vertical ? CW : STUB);
    const cell = lane.cells.get(d);
    if (cell && cell.length > 1) {
      const last = cell.pop();
      if (last !== undefined) cell.unshift(last);
    }
  }

  const stubKeys = new Set(stubs.map((s) => s.key));
  const drawn: Array<readonly [string, string]> = [];
  for (const [k, ds] of depsOf) {
    for (const d of ds) {
      if (!implied.has(`${d}>${k}`)) {
        drawn.push([d, k]);
      }
    }
  }

  const sep = vertical && levelGap < LANE_HEAD + LANE_GAP / 2 + LANE_PAD ? 2 : 1;
  for (const l of lanes) {
    if (l.cells.size > 0) {
      const ds = [...l.cells.keys()];
      l.lo = Math.min(...ds);
      l.hi = Math.max(...ds);
    }
  }
  for (const [d, k] of drawn) {
    const a = laneOf.get(d);
    const c = laneOf.get(k);
    if (!a || !c || a === c) continue;
    const l = (laneIndex.get(a) ?? 0) > (laneIndex.get(c) ?? 0) ? a : c;
    const dk = depth.get(k) ?? 0;
    const dd = depth.get(d) ?? 0;
    if (dk - dd > 1) {
      l.lo = Math.min(l.lo, dd + 1);
      l.hi = Math.max(l.hi, dk - 1);
    }
  }

  const tracks: InternalLane[][] = [];
  const clear = (o: InternalLane, lo: number, hi: number): boolean =>
    o.lo <= o.hi && (o.hi + sep <= lo || hi + sep <= o.lo);
  const fits = (l: InternalLane, lo: number, hi: number): boolean => {
    const tr = tracks[l.track];
    if (!tr) return false;
    return tr.every((o) => o === l || clear(o, Math.min(l.lo, lo), Math.max(l.hi, hi)));
  };
  const extend = (l: InternalLane, lo: number, hi: number): void => {
    l.lo = Math.min(l.lo, lo);
    l.hi = Math.max(l.hi, hi);
  };

  for (const l of lanes) {
    let assigned = -1;
    if (l.lo <= l.hi && !alone.has(l.id)) {
      assigned = tracks.findIndex((tr) =>
        tr.every((o) => !alone.has(o.id) && clear(o, l.lo, l.hi)),
      );
    }
    if (assigned < 0) {
      assigned = tracks.length;
      tracks.push([]);
    }
    l.track = assigned;
    tracks[assigned]!.push(l);
  }

  const chains: Array<{ from: string; to: string; via: string[] }> = [];
  for (const [d, k] of drawn) {
    const via: string[] = [];
    const lo = (depth.get(d) ?? 0) + 1;
    const hi = (depth.get(k) ?? 0) - 1;
    const srcLane = laneOf.get(d)!;
    const dstLane = laneOf.get(k)!;
    const lane = fits(srcLane, lo, hi) ? srcLane : dstLane;
    if (lo <= hi) extend(lane, lo, hi);
    for (let x = lo; x <= hi; x += 1) {
      const w = `${d}>${k}@${x}`;
      addNode(w, lane, x, SLOT);
      via.push(w);
    }
    const path = [d, ...via, k];
    for (let i = 1; i < path.length; i += 1) {
      const prevNode = path[i - 1]!;
      const currNode = path[i]!;
      down.get(prevNode)!.push(currNode);
      up.get(currNode)!.push(prevNode);
    }
    chains.push({ from: d, to: k, via });
  }

  const at = new Map<string, number>();
  const center = new Map<string, number>();
  const gap = (a: string, c: string): number =>
    size.get(a) === SLOT || size.get(c) === SLOT ? SLOT_GAP : GAP_Y;

  const stack = (): void => {
    for (const l of lanes) {
      for (const ids of l.cells.values()) {
        let o = 0;
        ids.forEach((k, i) => {
          if (i > 0) o += gap(ids[i - 1]!, k);
          at.set(k, o);
          o += size.get(k) ?? 0;
        });
      }
    }
  };

  const place = (): number => {
    let offset = 0;
    for (const track of tracks) {
      let extent = 0;
      for (const l of track) {
        for (const ids of l.cells.values()) {
          for (const k of ids) {
            extent = Math.max(extent, (at.get(k) ?? 0) + (size.get(k) ?? 0));
          }
        }
      }
      for (const l of track) {
        if (vertical) {
          l.left = offset;
          l.top = 0;
          l.width = LANE_PAD * 2 + (extent || CW);
          l.base = l.left + LANE_PAD;
        } else {
          l.left = 0;
          l.top = offset;
          l.height = LANE_HEAD + (extent || 54) + LANE_PAD;
          l.base = l.top + LANE_HEAD;
        }
      }
      const firstInTrack = track[0];
      if (firstInTrack) {
        offset += (vertical ? firstInTrack.width : firstInTrack.height) + LANE_GAP;
      }
    }
    for (const [k, l] of laneOf) {
      center.set(k, l.base + (at.get(k) ?? 0) + (size.get(k) ?? 0) / 2);
    }
    return offset;
  };

  const restack = (): void => {
    stack();
    place();
  };
  restack();

  const rank = new Map<string, number>();
  const rankCell = (ids: readonly string[], li: number): void => {
    const baseRank = lanes[li]!.track * 1e6;
    ids.forEach((k, i) => rank.set(k, baseRank + i));
  };
  const rankAll = (): void => {
    lanes.forEach((l, li) => {
      for (const ids of l.cells.values()) rankCell(ids, li);
    });
  };

  const nodesAt: string[][] = Array.from({ length: maxDepth + 1 }, () => []);
  for (const [k, d] of depthOf) {
    if (d >= 0 && d <= maxDepth) nodesAt[d]!.push(k);
  }
  const ups = new Map<string, string[]>();
  const downs = new Map<string, string[]>();
  for (const [k, d] of depthOf) {
    ups.set(
      k,
      (up.get(k) ?? []).filter((n) => depthOf.get(n) === d - 1),
    );
    downs.set(
      k,
      (down.get(k) ?? []).filter((n) => depthOf.get(n) === d + 1),
    );
  }

  const crossings = (): number => {
    let c = 0;
    for (let d = 0; d < maxDepth; d += 1) {
      const segs: [number, number][] = [];
      for (const k of nodesAt[d] ?? []) {
        const rk = rank.get(k) ?? 0;
        for (const n of downs.get(k) ?? []) {
          segs.push([rk, rank.get(n) ?? 0]);
        }
      }
      segs.sort((a, e) => a[0] - e[0] || a[1] - e[1]);
      c += inversions(segs.map((s) => s[1]));
    }
    return c;
  };

  const pairCrossings = (u: string, v: string, side: Map<string, string[]>): number => {
    let c = 0;
    const uList = side.get(u) ?? [];
    const vList = side.get(v) ?? [];
    for (const a of uList) {
      const ra = rank.get(a) ?? 0;
      for (const e of vList) {
        if (ra > (rank.get(e) ?? 0)) c += 1;
      }
    }
    return c;
  };

  const pathCrossings = (path: readonly string[]): number => {
    let c = 0;
    for (let i = 1; i < path.length; i += 1) {
      const u = path[i - 1]!;
      const v = path[i]!;
      const ra = rank.get(u) ?? 0;
      const rb = rank.get(v) ?? 0;
      const du = depthOf.get(u) ?? 0;
      for (const x of nodesAt[du] ?? []) {
        const rx = rank.get(x) ?? 0;
        for (const y of downs.get(x) ?? []) {
          if ((ra - rx) * (rb - (rank.get(y) ?? 0)) < 0) c += 1;
        }
      }
    }
    return c;
  };

  const allCells = (): Array<{ d: number; ids: string[]; li: number }> =>
    lanes.flatMap((l, li) => [...l.cells.entries()].map(([d, ids]) => ({ d, ids, li })));

  let cells = allCells();
  const snapshot = (): string[][] => cells.map((c) => [...c.ids]);
  const restore = (s: string[][]): void => {
    cells.forEach((c, i) => {
      c.ids.splice(0, c.ids.length, ...(s[i] ?? []));
    });
    restack();
    rankAll();
  };

  const bary = (k: string, nbrs: readonly string[]): number =>
    nbrs.length > 0
      ? nbrs.reduce((s, n) => s + (center.get(n) ?? 0), 0) / nbrs.length
      : (center.get(k) ?? 0);

  rankAll();
  let best = snapshot();
  let bestCross = crossings();
  for (let pass = 0; pass < 8 && bestCross > 0; pass += 1) {
    const forward = pass % 2 === 0;
    for (let i = 0; i <= maxDepth; i += 1) {
      const d = forward ? i : maxDepth - i;
      for (const l of lanes) {
        const ids = l.cells.get(d);
        if (!ids || ids.length < 2) continue;
        const score = new Map(
          ids.map((k) => [k, bary(k, (forward ? up.get(k) : down.get(k)) ?? [])]),
        );
        ids.sort((a, e) => (score.get(a) ?? 0) - (score.get(e) ?? 0));
      }
      restack();
    }
    rankAll();
    const c = crossings();
    if (c < bestCross) {
      best = snapshot();
      bestCross = c;
    }
  }
  restore(best);

  const moveTo = (w: string, lane: InternalLane): void => {
    const d = depthOf.get(w) ?? 0;
    const from = laneOf.get(w);
    if (!from || from === lane) return;
    const fromIds = from.cells.get(d);
    if (fromIds) {
      const idx = fromIds.indexOf(w);
      if (idx >= 0) fromIds.splice(idx, 1);
    }
    let ids = lane.cells.get(d);
    if (!ids) {
      ids = [];
      lane.cells.set(d, ids);
    }
    const target = bary(w, [...(up.get(w) ?? []), ...(down.get(w) ?? [])]);
    const ins = ids.findIndex((k) => (center.get(k) ?? 0) > target);
    ids.splice(ins < 0 ? ids.length : ins, 0, w);
    laneOf.set(w, lane);
  };

  const saveCells = (ds: readonly number[]): Array<Array<[number, string[] | null]>> =>
    lanes.map((l) => ds.map((d) => [d, l.cells.has(d) ? [...l.cells.get(d)!] : null]));
  const loadCells = (s: Array<Array<[number, string[] | null]>>): void => {
    lanes.forEach((l, li) => {
      for (const [d, ids] of s[li] ?? []) {
        if (!ids) {
          l.cells.delete(d);
          continue;
        }
        l.cells.set(d, [...ids]);
        for (const k of ids) laneOf.set(k, l);
        rankCell(l.cells.get(d)!, li);
      }
    });
  };
  const rankDepths = (ds: readonly number[]): void => {
    lanes.forEach((l, li) => {
      for (const d of ds) {
        const ids = l.cells.get(d);
        if (ids) rankCell(ids, li);
      }
    });
  };

  for (const { from, to, via } of chains) {
    const src = laneOf.get(from);
    const dst = laneOf.get(to);
    if (!src || !dst || src === dst || via.length === 0) continue;
    const ds = via.map((w) => depthOf.get(w) ?? 0);
    const path = [from, ...via, to];
    const last = ds.length - 1;
    const start = saveCells(ds);
    const open = (s: number): boolean =>
      (s === 0 || fits(src, ds[0]!, ds[s - 1]!)) &&
      (s > last || fits(dst, ds[s]!, ds[last]!));
    let bestAt = laneOf.get(via[0]!) === src ? via.length : 0;
    let fewest = pathCrossings(path);
    for (let s = 0; s <= via.length; s += 1) {
      if (s === bestAt || !open(s)) continue;
      loadCells(start);
      via.forEach((w, i) => moveTo(w, i < s ? src : dst));
      rankDepths(ds);
      const c = pathCrossings(path);
      if (c < fewest) {
        fewest = c;
        bestAt = s;
      }
    }
    loadCells(start);
    via.forEach((w, i) => moveTo(w, i < bestAt ? src : dst));
    rankDepths(ds);
    if (bestAt > 0) extend(src, ds[0]!, ds[bestAt - 1]!);
    if (bestAt <= last) extend(dst, ds[bestAt]!, ds[last]!);
  }
  cells = allCells();

  const transpose = (pinned: (k: string) => boolean): void => {
    for (let round = 0, improved = true; improved && round < 8; round += 1) {
      improved = false;
      for (const { ids, li } of cells) {
        for (let i = 0; i + 1 < ids.length; i += 1) {
          const u = ids[i]!;
          const v = ids[i + 1]!;
          if (pinned(u) && pinned(v)) continue;
          if (
            pairCrossings(v, u, ups) + pairCrossings(v, u, downs) <
            pairCrossings(u, v, ups) + pairCrossings(u, v, downs)
          ) {
            ids[i] = v;
            ids[i + 1] = u;
            rankCell(ids, li);
            improved = true;
          }
        }
      }
    }
  };
  transpose(() => false);

  if (manual) {
    const ordered = tasks
      .map((t, idx) => ({
        id: t.id,
        order: t.manualOrder ?? t.manual_order ?? 0,
        idx,
      }))
      .sort((a, b) => a.order - b.order || a.idx - b.idx);
    const fileOrder = new Map<string, number>(ordered.map((item, rankIdx) => [item.id, rankIdx]));
    const isCard = (k: string): boolean => fileOrder.has(k);
    for (const { ids, li } of cells) {
      const places = ids.flatMap((k, i) => (isCard(k) ? [i] : []));
      const cards = places
        .map((i) => ids[i]!)
        .sort((a, e) => (fileOrder.get(a) ?? 0) - (fileOrder.get(e) ?? 0));
      places.forEach((i, j) => {
        ids[i] = cards[j]!;
      });
      rankCell(ids, li);
    }
    transpose(isCard);
  }

  for (const { ids, li } of cells) {
    const i = ids.findIndex((k) => stubKeys.has(k));
    if (i > 0) {
      const [moved] = ids.splice(i, 1);
      if (moved !== undefined) ids.unshift(moved);
      rankCell(ids, li);
    }
  }

  const outOff = new Map<string, Map<string, number>>();
  const inOff = new Map<string, Map<string, number>>();
  const spread = (k: string, nbrs: readonly string[]): Map<string, number> => {
    const s =
      size.get(k) !== SLOT && nbrs.length > 1
        ? Math.min(PORT_GAP, (CA - 2 * PORT_MARGIN) / (nbrs.length - 1))
        : 0;
    const order = [...nbrs].sort((a, e) => (rank.get(a) ?? 0) - (rank.get(e) ?? 0));
    return new Map(order.map((n, i) => [n, (i - (order.length - 1) / 2) * s]));
  };
  for (const k of size.keys()) {
    outOff.set(k, spread(k, down.get(k) ?? []));
    inOff.set(k, spread(k, up.get(k) ?? []));
  }

  const alignChains = (
    forward: boolean,
  ): { offsets: Map<string, number>; links: number } => {
    const prev = new Map<string, string>();
    const linked = new Set<string>();
    const side = forward ? ups : downs;

    for (const l of lanes) {
      for (let i = 1; i <= maxDepth; i += 1) {
        const ids = l.cells.get(forward ? i : maxDepth - i);
        if (!ids) continue;
        let last = -Infinity;
        for (const v of ids) {
          const nbrs = (side.get(v) ?? [])
            .filter((u) => laneOf.get(u) === l)
            .sort((a, e) => (rank.get(a) ?? 0) - (rank.get(e) ?? 0));
          const m = nbrs.length;
          const medians =
            m % 2 === 1
              ? [nbrs[(m - 1) / 2]!]
              : m > 0
                ? [nbrs[m / 2 - 1]!, nbrs[m / 2]!]
                : [];
          for (const u of medians) {
            const ru = rank.get(u) ?? 0;
            if (linked.has(u) || ru <= last) continue;
            prev.set(v, u);
            linked.add(u);
            last = ru;
            break;
          }
        }
      }
    }

    const root = new Map<string, string>();
    const rel = new Map<string, number>();
    const resolve = (v: string): void => {
      if (root.has(v)) return;
      const u = prev.get(v);
      if (!u) {
        root.set(v, v);
        rel.set(v, 0);
        return;
      }
      resolve(u);
      const [a, e] = forward ? [u, v] : [v, u];
      root.set(v, root.get(u)!);
      const aOut = outOff.get(a)?.get(e) ?? 0;
      const eIn = inOff.get(e)?.get(a) ?? 0;
      rel.set(
        v,
        (rel.get(u) ?? 0) +
          (size.get(u) ?? 0) / 2 -
          (size.get(v) ?? 0) / 2 +
          (forward ? aOut - eIn : eIn - aOut),
      );
    };
    for (const k of size.keys()) resolve(k);

    const x = new Map<string, number>([...root.values()].map((r) => [r, 0]));
    for (let round = 0, moved = true; moved && round < size.size; round += 1) {
      moved = false;
      for (const l of lanes) {
        for (const ids of l.cells.values()) {
          for (let i = 1; i < ids.length; i += 1) {
            const a = ids[i - 1]!;
            const c = ids[i]!;
            const rootA = root.get(a)!;
            const rootC = root.get(c)!;
            const need =
              (x.get(rootA) ?? 0) +
              (rel.get(a) ?? 0) +
              (size.get(a) ?? 0) +
              gap(a, c) -
              (rel.get(c) ?? 0);
            if ((x.get(rootC) ?? 0) < need) {
              x.set(rootC, need);
              moved = true;
            }
          }
        }
      }
    }

    const offsets = new Map<string, number>(
      [...size.keys()].map((k) => [k, (x.get(root.get(k)!) ?? 0) + (rel.get(k) ?? 0)]),
    );
    return { offsets, links: prev.size };
  };

  const backAlign = alignChains(false);
  const fwdAlign = alignChains(true);
  const chosen = fwdAlign.links > backAlign.links ? fwdAlign : backAlign;

  for (const l of lanes) {
    const ks = [...l.cells.values()].flat();
    if (ks.length === 0) continue;
    const top = Math.min(...ks.map((k) => chosen.offsets.get(k) ?? 0));
    for (const k of ks) {
      at.set(k, Math.round((chosen.offsets.get(k) ?? 0) - top));
    }
  }

  place();
  for (const track of tracks) {
    if (track.length < 2) continue;
    const nodes = (l: InternalLane): string[] => [...l.cells.values()].flat();
    const extent = (l: InternalLane): number =>
      Math.max(0, ...nodes(l).map((k) => (at.get(k) ?? 0) + (size.get(k) ?? 0)));
    const room = Math.max(...track.map(extent));
    const firstDepth = (l: InternalLane): number =>
      Math.min(...nodes(l).map((k) => depthOf.get(k) ?? 0));
    const order = [...track].sort((a, c) => firstDepth(a) - firstDepth(c));

    for (let round = 0, changed = true; changed && round < 4; round += 1) {
      changed = false;
      for (const l of order) {
        const ks = nodes(l);
        if (ks.length === 0) continue;
        const lo = -Math.min(...ks.map((k) => at.get(k) ?? 0));
        const hi = room - extent(l);
        const pulls = [
          ...ks.flatMap((k) =>
            (up.get(k) ?? [])
              .filter((n) => laneOf.get(n) !== l)
              .map(
                (n) =>
                  (center.get(n) ?? 0) +
                  (outOff.get(n)?.get(k) ?? 0) -
                  (inOff.get(k)?.get(n) ?? 0) -
                  (center.get(k) ?? 0),
              ),
          ),
          ...ks.flatMap((k) =>
            (down.get(k) ?? [])
              .filter((n) => laneOf.get(n) !== l)
              .map(
                (n) =>
                  (center.get(n) ?? 0) +
                  (inOff.get(n)?.get(k) ?? 0) -
                  (outOff.get(k)?.get(n) ?? 0) -
                  (center.get(k) ?? 0),
              ),
          ),
        ].map((p) => Math.round(clamp(p, lo, hi)));

        if (pulls.length === 0) continue;
        const count = (p: number): number => pulls.filter((q) => q === p).length;
        const mean = pulls.reduce((s, p) => s + p, 0) / pulls.length;
        const better = (p: number, curBest: number): number =>
          count(p) - count(curBest) || Math.abs(curBest - mean) - Math.abs(p - mean);
        const shift = pulls.reduce((curBest, p) => (better(p, curBest) > 0 ? p : curBest), pulls[0]!);
        if (!shift) continue;
        for (const k of ks) {
          at.set(k, (at.get(k) ?? 0) + shift);
          center.set(k, (center.get(k) ?? 0) + shift);
        }
        changed = true;
      }
    }
  }

  const stacked = Math.max(0, place() - LANE_GAP);
  const depthSpan = (maxDepth + 1) * CL + maxDepth * levelGap;

  for (const track of tracks) {
    const first = new Map<InternalLane, number>(
      track.map((l) => [
        l,
        Math.min(...[...l.cells].filter(([, ids]) => ids.length > 0).map(([d]) => d)),
      ]),
    );
    track.sort((a, c) => (first.get(a) ?? Infinity) - (first.get(c) ?? Infinity));
    const starts = track.map((l, i) =>
      i > 0 ? colStart(first.get(l) ?? 0) - (vertical ? LANE_HEAD : LANE_PAD) : 0,
    );
    track.forEach((l, i) => {
      const end =
        i + 1 < track.length
          ? starts[i + 1]! - LANE_GAP / 2
          : (vertical ? LANE_HEAD + LANE_PAD : LANE_PAD * 2) + depthSpan;
      if (vertical) {
        l.top = starts[i]!;
        l.height = end - starts[i]!;
      } else {
        l.left = starts[i]!;
        l.width = end - starts[i]!;
      }
    });
  }

  const allTaskIds = new Set(allTasks.map((t) => t.id));
  const placedLanes: PlacedLane[] = lanes.map((l) => {
    let total = 0;
    let done = 0;
    for (const t of allTasks) {
      if (resolveGroupId(t.groupId, knownGroups) === l.id) {
        total += 1;
        if (t.state === 'done') done += 1;
      }
    }
    for (const s of stubs) {
      if (s.groupId === l.id) {
        for (const id of s.folded) {
          if (!allTaskIds.has(id)) {
            total += 1;
            done += 1;
          }
        }
      }
    }
    const empty =
      !tasks.some((t) => laneOfTask(t) === l) && !stubs.some((s) => s.groupId === l.id);
    return {
      id: l.id,
      name: l.name,
      color: l.color,
      track: l.track,
      left: l.left,
      top: l.top,
      width: l.width,
      height: l.height,
      total,
      done,
      empty,
    };
  });

  const width = vertical ? stacked : LANE_PAD * 2 + depthSpan;
  const height = vertical ? (lanes.length > 0 ? LANE_HEAD + depthSpan + LANE_PAD : 0) : stacked;

  const pos = new Map<string, Point>();
  for (const t of tasks) {
    pos.set(t.id, P(colStart(depthOf.get(t.id) ?? 0), (center.get(t.id) ?? 0) - CA / 2));
  }

  const yoloInfo = solveYoloLineage(tasks, depsOf);
  const focusInfo: GraphFocusSummary | undefined =
    focusedTaskId !== null && pos.has(focusedTaskId)
      ? computeLineage(depsOf, focusedTaskId)
      : undefined;

  const isYoloEdge = (from: string, to: string): boolean =>
    yoloInfo.cover.has(from) && (yoloInfo.cover.has(to) || yoloInfo.stopSet.has(to));
  const isFocusedEdge = (from: string, to: string): boolean =>
    focusInfo !== undefined &&
    ((focusInfo.upstream.has(from) && focusInfo.upstream.has(to)) ||
      (focusInfo.downstream.has(from) && focusInfo.downstream.has(to)));

  const line = (a: Point, c: Point): CubicSegment => [
    a,
    { x: a.x + (c.x - a.x) / 3, y: a.y + (c.y - a.y) / 3 },
    { x: a.x + ((c.x - a.x) * 2) / 3, y: a.y + ((c.y - a.y) * 2) / 3 },
    c,
  ];

  const edges: PlacedEdge[] = chains.map(({ from, to, via }) => {
    const first = via[0] ?? to;
    const last = via[via.length - 1] ?? from;
    let prev = P(
      colStart(depthOf.get(from) ?? 0) + CL,
      (center.get(from) ?? 0) + (outOff.get(from)?.get(first) ?? 0),
    );
    const segs: CubicSegment[] = [];
    for (const w of via) {
      const dw = depthOf.get(w) ?? 0;
      const cw = center.get(w) ?? 0;
      const entry = P(colStart(dw), cw);
      const exit = P(colStart(dw) + CL, cw);
      segs.push(edgeCurve(prev, entry, vertical, 36), line(entry, exit));
      prev = exit;
    }
    segs.push(
      edgeCurve(
        prev,
        P(
          colStart(depthOf.get(to) ?? 0),
          (center.get(to) ?? 0) + (inOff.get(to)?.get(last) ?? 0),
        ),
        vertical,
        36,
        ARROW,
      ),
    );
    const yolo = isYoloEdge(from, to);
    const focused = isFocusedEdge(from, to);
    return {
      from,
      to,
      revealed: true,
      ...(yolo ? { yolo: true } : {}),
      ...(focusInfo !== undefined ? { focused } : {}),
      segs,
    };
  });

  for (const k of implied) {
    const sepIdx = k.lastIndexOf('>');
    const from = k.slice(0, sepIdx);
    const to = k.slice(sepIdx + 1);
    const fromPos = pos.get(from);
    const toPos = pos.get(to);
    if (!fromPos || !toPos) continue;
    const yolo = isYoloEdge(from, to);
    const revealed =
      focusedTaskId !== null && (from === focusedTaskId || to === focusedTaskId);
    const focused = isFocusedEdge(from, to);
    edges.push({
      from,
      to,
      implied: true,
      revealed,
      ...(yolo ? { yolo: true } : {}),
      ...(focusInfo !== undefined ? { focused } : {}),
      segs: [edgeCurve(outPort(fromPos, vertical), inPort(toPos, vertical), vertical, 36, ARROW)],
    });
  }

  const placedStubs: PlacedStub[] = stubs.map((s) => {
    const coord = P(
      colStart(depthOf.get(s.key) ?? 0),
      (center.get(s.key) ?? 0) - (size.get(s.key) ?? 0) / 2,
    );
    return { ...s, x: coord.x, y: coord.y };
  });

  return {
    pos,
    lanes: placedLanes,
    width,
    height,
    depsOf,
    vertical,
    edges,
    stubs: placedStubs,
    cross: crossings(),
    yolo: {
      cover: yoloInfo.cover,
      targets: yoloInfo.targets,
      stopBefore: yoloInfo.stopBefore,
      upstream: yoloInfo.upstream,
    },
    ...(focusInfo !== undefined ? { focus: focusInfo } : {}),
  };
}

/**
 * Pure DAG auto-layout engine with transitive reduction, track-sharing swimlanes,
 * level-skip slot routing, barycenter + transpose crossing minimization, and Brandes-Köpf alignment.
 */
export function layoutGraph(
  tasks: readonly GraphTaskInput[],
  groups: readonly GraphGroupInput[],
  options: GraphLayoutOptions,
): GraphLayoutResult {
  const vertical =
    options.orientation !== undefined
      ? options.orientation === 'vertical'
      : (options.vertical ?? false);
  const manual = options.manualMode ?? options.manual ?? false;
  const knownGroups = new Set(groups.map((g) => g.id));
  const groupFilter = normalizeGroupFilter(options.groupFilter);

  const groupMatchedTasks =
    groupFilter !== null
      ? tasks.filter((t) => groupFilter.has(resolveGroupId(t.groupId, knownGroups)))
      : tasks;
  const filteredGroups =
    groupFilter !== null ? groups.filter((g) => groupFilter.has(g.id)) : groups;

  const visibleBeforeFold =
    options.showDone === false
      ? groupMatchedTasks.filter((t) => t.state !== 'done')
      : groupMatchedTasks;

  const idResolver = buildIdResolver(visibleBeforeFold);
  const resolvedFocus =
    options.focusedTaskId !== undefined && options.focusedTaskId !== null
      ? (idResolver(options.focusedTaskId) ?? null)
      : null;

  let activeTasks: readonly GraphTaskInput[];
  let activeStubs: readonly DoneStubInput[];

  if (options.stubs !== undefined) {
    activeTasks = visibleBeforeFold;
    activeStubs = options.stubs;
  } else if (options.showDone === true || options.expandedDoneGroups !== undefined) {
    const folded = foldDone(
      visibleBeforeFold,
      filteredGroups,
      normalizeStringSet(options.expandedDoneGroups),
      resolvedFocus,
    );
    activeTasks = folded.tasks;
    activeStubs = folded.stubs;
  } else {
    activeTasks = visibleBeforeFold;
    activeStubs = [];
  }

  const defaultEmptyLanes = options.showDone !== false && groupFilter === null;
  const emptyLanes = options.emptyLanes ?? defaultEmptyLanes;
  const allTasks = options.allTasks ?? groupMatchedTasks;

  const run = (alone: ReadonlySet<string | null>): GraphLayoutResult =>
    layoutIn(activeTasks, filteredGroups, {
      vertical,
      levelGap: options.levelGap,
      manual,
      emptyLanes,
      stubs: activeStubs,
      alone,
      allTasks,
      focusedTaskId: resolvedFocus,
    });

  let best = run(new Set());
  const sharing = best.lanes
    .filter((l) => best.lanes.some((o) => o !== l && o.track === l.track))
    .map((l) => l.id);
  if (sharing.length === 0) return best;

  const plain = run(new Set(best.lanes.map((l) => l.id)));
  const alone = new Set<string | null>();
  for (const id of [...sharing].reverse()) {
    if (best.cross <= plain.cross) break;
    const trial = run(new Set([...alone, id]));
    if (trial.cross < best.cross) {
      alone.add(id);
      best = trial;
    }
  }
  return best.cross <= plain.cross ? best : plain;
}

/**
 * Computes initial zoom and pan so the highest-priority focus tier fits legibly in `room`.
 */
export function readableView(
  room: ViewportRect,
  layout: GraphLayoutResult,
  tiers: readonly (readonly string[])[],
  readable: number,
): ReadableViewResult {
  const { CW, CH, LANE_HEAD, LANE_PAD } = GRAPH_CONSTANTS;
  const w = room.right - room.left;
  const h = room.bottom - room.top;
  const safeW = layout.width || 1;
  const safeH = layout.height || 1;
  const k = clamp(Math.max(w / safeW, h / safeH), readable, 1);

  let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const ids of tiers) {
    const ps = ids
      .map((id) => layout.pos.get(id))
      .filter((p): p is Point => p !== undefined);
    if (ps.length === 0) continue;
    const xs = ps.map((p) => p.x);
    const ys = ps.map((p) => p.y);
    const next: { x0: number; y0: number; x1: number; y1: number } = {
      x0: Math.min(box ? box.x0 : Infinity, ...xs) - LANE_PAD,
      y0: Math.min(box ? box.y0 : Infinity, ...ys) - LANE_HEAD,
      x1: Math.max(box ? box.x1 : -Infinity, ...xs) + CW + LANE_PAD,
      y1: Math.max(box ? box.y1 : -Infinity, ...ys) + CH + LANE_PAD,
    };
    if (box && ((next.x1 - next.x0) * k > w || (next.y1 - next.y0) * k > h)) break;
    box = next;
  }

  if (!box) {
    box = { x0: 0, y0: 0, x1: layout.width, y1: layout.height };
  }

  const place = (start: number, avail: number, size: number, a0: number, a1: number): number => {
    if (size * k <= avail) return start + (avail - size * k) / 2;
    const from =
      a1 * k <= avail
        ? 0
        : (a1 - a0) * k <= avail
          ? ((a0 + a1) * k - avail) / 2
          : a0 * k;
    return start - clamp(from, 0, size * k - avail);
  };

  return {
    k,
    x: place(room.left, w, layout.width, box.x0, box.x1),
    y: place(room.top, h, layout.height, box.y0, box.y1),
  };
}
