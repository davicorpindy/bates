/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import { GRAPH_CONSTANTS } from './constants.js';
import type { CubicSegment, Point } from './types.js';

export function outPort(pos: Point, vertical: boolean): Point {
  return vertical
    ? { x: pos.x + GRAPH_CONSTANTS.CW / 2, y: pos.y + GRAPH_CONSTANTS.CH }
    : { x: pos.x + GRAPH_CONSTANTS.CW, y: pos.y + GRAPH_CONSTANTS.CH / 2 };
}

export function inPort(pos: Point, vertical: boolean): Point {
  return vertical
    ? { x: pos.x + GRAPH_CONSTANTS.CW / 2, y: pos.y }
    : { x: pos.x, y: pos.y + GRAPH_CONSTANTS.CH / 2 };
}

function curveOffset(span: number, bend: number, gap: number): number {
  const base = Math.max(bend, Math.abs(span) * 0.5);
  if (span <= gap) return base;
  return Math.min(base, Math.max(gap + 1, span - gap));
}

/**
 * Cubic Bézier from `a` to `b` as `[start, control1, control2, end]`.
 */
export function edgeCurve(
  a: Point,
  b: Point,
  vertical: boolean,
  bend: number,
  gap = 0,
): CubicSegment {
  if (vertical) {
    const d = curveOffset(b.y - a.y, bend, gap);
    return [a, { x: a.x, y: a.y + d }, { x: b.x, y: b.y - d }, { x: b.x, y: b.y - gap }];
  }
  const d = curveOffset(b.x - a.x, bend, gap);
  return [a, { x: a.x + d, y: a.y }, { x: b.x - d, y: b.y }, { x: b.x - gap, y: b.y }];
}

/**
 * SVG path string of consecutive cubic Bézier segments.
 */
export function curvePath(segs: readonly CubicSegment[]): string {
  const first = segs[0];
  if (!first) return '';
  return (
    `M${first[0].x},${first[0].y}` +
    segs.map(([, c1, c2, q]) => ` C${c1.x},${c1.y} ${c2.x},${c2.y} ${q.x},${q.y}`).join('')
  );
}

export function edgePath(
  a: Point,
  b: Point,
  vertical: boolean,
  bend: number,
  gap = 0,
): string {
  return curvePath([edgeCurve(a, b, vertical, bend, gap)]);
}

/**
 * Samples points along consecutive cubic Bézier segments for geometric crossing and occlusion checks.
 */
export function sampleCurve(segs: readonly CubicSegment[]): [number, number][] {
  const first = segs[0];
  if (!first) return [];
  const pts: [number, number][] = [[first[0].x, first[0].y]];
  for (const [p, c1, c2, q] of segs) {
    const n = Math.min(200, Math.max(4, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 8)));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const u = 1 - t;
      const a = u * u * u;
      const b = 3 * u * u * t;
      const c = 3 * u * t * t;
      const d = t * t * t;
      pts.push([
        a * p.x + b * c1.x + c * c2.x + d * q.x,
        a * p.y + b * c1.y + c * c2.y + d * q.y,
      ]);
    }
  }
  return pts;
}
