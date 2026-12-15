import type { IsoContextHelpers } from './iso-props.js';
import { hexWithAlpha } from './palette.js';

type Vertex = readonly [number, number];

/** A cast-brass fox with a luminous tail, perched on a black basalt podium. */
export function paintGuardian(h: IsoContextHelpers): void {
  const { cylinder, pt, poly, tick, scale } = h;
  const light = Math.sin(tick / 6) * 0.17 + 0.75;
  h.contactAo(0.32, 0.08, 1.36, 0.84);
  cylinder(1, 0.5, 0.72, 0.49, 0, 3, '#283345');
  cylinder(1, 0.5, 0.67, 0.42, 3, 1, '#59ebda');
  cylinder(1, 0.5, 0.67, 0.42, 4, 2, '#384157', { topHex: '#293142' });
  const center = pt(1, 0.5, 0);
  const facet = (color: string, ...points: Vertex[]) =>
    poly(points.map(([x, z]) => ({ sx: center.sx + x * scale, sy: center.sy - z * scale })), color);
  const gilt = '#ffe09b';
  const bronze = '#b76536';
  const dark = '#663437';
  const ochre = '#e69a45';
  const ivory = '#fff5cf';
  const ink = '#242033';

  // Swept tails against the darker flank.
  facet('#126477', [3, 6], [11, 7], [19, 15], [17, 24], [20, 31], [10, 25], [7, 14]);
  facet('#279a98', [8, 8], [15, 17], [13, 23], [20, 31], [17, 24], [19, 15]);
  facet('#54ddc0', [13, 23], [20, 31], [17, 24], [19, 15]);
  facet(hexWithAlpha('#d9fff1', light), [16, 24], [20, 31], [17, 24], [18, 19]);
  facet('#30b8ae', [1, 6], [11, 10], [15, 5], [21, 8], [17, 13], [11, 13]);
  facet('#97ecd1', [13, 10], [21, 8], [17, 13]);

  facet(dark, [-7, 6], [-8, 20], [4, 22], [11, 13], [9, 5]);
  facet(bronze, [0, 5], [1, 19], [7, 16], [9, 11], [6, 6]);
  facet(ochre, [3, 6], [2, 10], [7, 14], [9, 8]);
  facet(gilt, [-8, 20], [4, 21], [-3, 8]);
  facet(ivory, [-8, 20], [-3, 18], [-3, 8]);
  facet(ochre, [-7, 14], [-5, 12], [-6, 5], [-9, 5]);
  facet(gilt, [-2, 12], [1, 16], [0, 5], [-4, 5]);

  facet(bronze, [-11, 22], [-13, 34], [-4, 27], [1, 27], [8, 34], [6, 23], [9, 20], [-5, 15], [-14, 20]);
  facet(gilt, [-11, 22], [-13, 34], [-5, 26], [2, 27], [-5, 16], [-14, 20]);
  facet(ochre, [-6, 26], [2, 27], [6, 23], [-5, 16]);
  facet(dark, [-10, 25], [-12, 31], [-7, 26]);
  facet(dark, [1, 25], [6, 31], [5, 24]);
  facet(ivory, [-14, 20], [-10, 21], [-6, 18], [2, 22], [9, 20], [-5, 15]);
  facet(ink, [-11, 24], [-8, 23], [-8, 21]);
  facet(ink, [-4, 21], [-3, 23], [2, 24]);
  facet(ink, [-9, 19], [-4, 19], [-7, 17]);
  facet('#36afac', [-6, 25], [-5, 28], [-4, 25], [-5, 23]);
  for (let i = 0; i < 3; i++) {
    const t = ((tick + i * 10) % 30) / 30;
    const x = 10 + i * 5 + Math.sin(t * 5);
    const z = 16 + t * 17;
    facet(hexWithAlpha('#abfff4', 0.85 * Math.sin(t * Math.PI)),
      [x - 1, z], [x, z + 2], [x + 1, z], [x, z - 2]);
  }
}

/** Vertical framed landscapes. Coordinates run left-to-right along the return wall. */
export function paintPanorama(h: IsoContextHelpers): void {
  const day = h.variant === 10;
  const point = (x: number, z: number) => h.pt(0.45, 2 - x / 16, z);
  const shape = (color: string, ...points: Vertex[]) =>
    h.poly(points.map(([x, z]) => point(x, z)), color);
  h.contactAo(0.2, 0.12, 0.45, 1.76);
  for (const y of [0.23, 1.77]) {
    h.line(h.pt(0.45, y, 0), h.pt(0.45, y, 6), '#947057', 2 * h.scale);
  }
  shape('#1c1a27', [0, 4], [32, 4], [32, 38], [0, 38]);
  shape(day ? '#dc514e' : '#284e8b', [1, 5], [31, 5], [31, 37], [1, 37]);
  shape(day ? '#ff9968' : '#548abb', [1, 5], [31, 5], [31, 30], [1, 25]);
  const sun = day ? 21 : 11;
  shape(day ? '#fff4b8' : '#bffffc', ...Array.from({length: 16}, (_, i): Vertex =>
    [sun + Math.cos(i * Math.PI / 8) * 6, 28 + Math.sin(i * Math.PI / 8) * 6]));
  shape(day ? '#aa4853' : '#3a4483', [1, 8], [1, 21], [7, 28], [17, 18], [25, 25], [31, 20], [31, 8]);
  shape(day ? '#542b4b' : '#1f305b', [1, 5], [1, 17], [8, 15], [15, 27], [23, 16], [31, 22], [31, 5]);
  shape(day ? '#ffbb86' : '#99f1ed', [15, 27], [10, 18], [14, 22], [16, 20], [18, 23]);
  shape(day ? '#ed8461' : '#41879e', [1, 5], [1, 13], [31, 13], [31, 5]);
  const shift = Math.round(Math.sin(h.tick / 6) * 2);
  h.line(point(12 + shift, 11), point(19 + shift, 11), '#fff4da', h.scale);
  h.line(point(15 - shift, 9), point(18 - shift, 9), '#ffe2d0', h.scale);
  for (const x of [4, 9, 24, 28]) {
    shape('#141a32', [x - 3, 5], [x, x === 4 || x === 28 ? 23 : 14], [x + 3, 5]);
  }
}

export function paintMapTable(h: IsoContextHelpers): void {
  const { box, diamond, line, pt, tick } = h;
  const brass = { top: '#edba74', left: '#ad6540', right: '#774237' };
  const frame = { top: '#404752', left: '#323444', right: '#181b2b' };
  h.contactAo(0.08, 0.08, 1.84, 0.84);
  box(0.28, 0.14, 0, 1.44, 0.72, 2, frame);
  box(0.44, 0.24, 2, 1.12, 0.52, 7, brass);
  box(0, 0, 9, 2, 1, 2, frame);
  diamond(0.06, 0.06, 1.88, 0.88, 11, '#279c9d');
  diamond(0.1, 0.1, 1.8, 0.8, 11, '#143d55');
  for (const x of [0.4, 0.8, 1.2, 1.6]) {
    line(pt(x, 0.1, 11), pt(x, 0.9, 11), '#27637a');
  }
  for (const [x, y, height] of [[0.52, 0.52, 6], [1, 0.38, 11], [1.3, 0.62, 4]] as const) {
    const top = height + 11 + Math.sin(tick / 6 + x * 5);
    const apex = pt(x, y, top);
    const left = pt(x - 0.28, y, 11);
    const near = pt(x, y + 0.24, 11);
    const right = pt(x + 0.25, y, 11);
    h.poly([left, apex, near], '#6fe2d1');
    h.poly([near, apex, right], '#278a9b');
    line(left, apex, '#c2fff1');
  }
}
