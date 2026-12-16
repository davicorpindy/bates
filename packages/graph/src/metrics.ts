/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import { GRAPH_CONSTANTS } from './constants.js';
import { sampleCurve } from './curve.js';
import type {
  CubicSegment,
  GraphLayoutMetrics,
  GraphLayoutResult,
  Point,
} from './types.js';

function side(p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]): number {
  return Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
}

function segmentsCross(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
): boolean {
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/**
 * Computes clutter and quality metrics for drawn (non-implied) edges in a layout.
 */
export function computeLayoutMetrics(layout: GraphLayoutResult): GraphLayoutMetrics {
  const { CW, CH, STUB } = GRAPH_CONSTANTS;
  const shift = ([p, , , q]: CubicSegment): boolean =>
    Math.abs(layout.vertical ? q.x - p.x : q.y - p.y) >= 0.5;

  const drawn = layout.edges.filter((e) => !e.implied);
  const bends = drawn.reduce(
    (n, e) =>
      n +
      e.segs.filter((s, i) => {
        const prev = i > 0 ? e.segs[i - 1] : undefined;
        return shift(s) && !(prev && shift(prev));
      }).length,
    0,
  );
  const straight = drawn.filter((e) => !e.segs.some(shift)).length;

  const sampled = drawn.map((e) => {
    const pts = sampleCurve(e.segs);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return {
      edge: e,
      pts,
      box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const,
    };
  });

  let length = 0;
  const behind: Array<{ from: string; to: string; cards: string[] }> = [];
  const boxes: Array<readonly [string, Point, number]> = [
    ...[...layout.pos].map(([k, p]) => [k, p, CH] as const),
    ...layout.stubs.map((s) => [s.key, { x: s.x, y: s.y }, STUB] as const),
  ];

  for (const item of sampled) {
    for (let i = 1; i < item.pts.length; i += 1) {
      const a = item.pts[i - 1]!;
      const b = item.pts[i]!;
      length += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const cards: string[] = [];
    for (const [k, p, h] of boxes) {
      if (k === item.edge.from || k === item.edge.to) continue;
      if (
        item.pts.some(
          ([x, y]) => x > p.x + 2 && x < p.x + CW - 2 && y > p.y + 2 && y < p.y + h - 2,
        )
      ) {
        cards.push(k);
      }
    }
    if (cards.length > 0) {
      behind.push({ from: item.edge.from, to: item.edge.to, cards });
    }
  }

  const crossings: Array<[string, string]> = [];
  for (let i = 0; i < sampled.length; i += 1) {
    for (let j = i + 1; j < sampled.length; j += 1) {
      const A = sampled[i]!;
      const B = sampled[j]!;
      if (
        A.edge.from === B.edge.from ||
        A.edge.from === B.edge.to ||
        A.edge.to === B.edge.from ||
        A.edge.to === B.edge.to
      ) {
        continue;
      }
      if (
        A.box[0] > B.box[2] ||
        B.box[0] > A.box[2] ||
        A.box[1] > B.box[3] ||
        B.box[1] > A.box[3]
      ) {
        continue;
      }
      let hit = false;
      for (let a = 1; a < A.pts.length && !hit; a += 1) {
        for (let b = 1; b < B.pts.length && !hit; b += 1) {
          hit = segmentsCross(A.pts[a - 1]!, A.pts[a]!, B.pts[b - 1]!, B.pts[b]!);
        }
      }
      if (hit) {
        crossings.push([`${A.edge.from}>${A.edge.to}`, `${B.edge.from}>${B.edge.to}`]);
      }
    }
  }

  const area = layout.pos.size * CW * CH + layout.stubs.length * CW * STUB;
  const space = area > 0 ? Math.round((10 * layout.width * layout.height) / area) / 10 : 0;

  return {
    arrows: sampled.length,
    crossings: crossings.length,
    behind: behind.length,
    straight,
    bends,
    length: Math.round(length),
    space,
    detail: { crossings, behind },
  };
}
