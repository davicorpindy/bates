/**
 * 2:1 dimetric isometric projection engine, integer-rounded polygon/box
 * primitives, thick cutaway wall painters, skewed isometric floor light pools,
 * and Painter's Algorithm depth-key helpers for Bureauhaus Studio.
 */

import {
  type PixelBounds,
  type PixelCanvasContext,
  clamp01,
  drawPixelRect,
  hexWithAlpha,
  sampleBayer4x4,
} from './palette.js';

export const ISO_TILE_W = 32;
export const ISO_TILE_H = 16;
export const ISO_HALF_W = 16;
export const ISO_HALF_H = 8;
export const ISO_WALL_HEIGHT_PX = 48;
export const ISO_WALL_THICKNESS_PX = 6;
export const ISO_SLAB_DEPTH_PX = 14;
export const ISO_HALF_WALL_HEIGHT_PX = 18;

export interface IsoScreenPoint {
  readonly sx: number;
  readonly sy: number;
}

export interface IsoGridPoint {
  readonly gx: number;
  readonly gy: number;
  readonly tileX: number;
  readonly tileY: number;
}

export interface IsoBoxShade {
  readonly top: string;
  readonly left: string;
  readonly right: string;
  readonly outline?: string | undefined;
  readonly rim?: string | undefined;
}

export interface IsoWallSegmentOptions {
  readonly outline?: string | undefined;
  readonly endCapColor?: string | undefined;
  readonly showEndCap?: boolean | undefined;
  readonly bounds?: PixelBounds | undefined;
}

export interface IsoCanvasContext extends PixelCanvasContext {
  strokeStyle?: string | CanvasGradient | CanvasPattern;
  lineWidth?: number;
  globalAlpha?: number;
  globalCompositeOperation?: string;
  createRadialGradient?(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient;
  translate?(x: number, y: number): void;
  scale?(x: number, y: number): void;
  arc?(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    anticlockwise?: boolean,
  ): void;
  beginPath?(): void;
  moveTo?(x: number, y: number): void;
  lineTo?(x: number, y: number): void;
  closePath?(): void;
  fill?(): void;
  stroke?(): void;
  ellipse?(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    anticlockwise?: boolean,
  ): void;
  clip?(): void;
}

function hasPathFillApi(ctx: IsoCanvasContext): ctx is IsoCanvasContext & {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
} {
  return (
    typeof ctx.beginPath === 'function' &&
    typeof ctx.moveTo === 'function' &&
    typeof ctx.lineTo === 'function' &&
    typeof ctx.closePath === 'function' &&
    typeof ctx.fill === 'function'
  );
}

function hasPathStrokeApi(ctx: IsoCanvasContext): ctx is IsoCanvasContext & {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
} {
  return (
    typeof ctx.beginPath === 'function' &&
    typeof ctx.moveTo === 'function' &&
    typeof ctx.lineTo === 'function' &&
    typeof ctx.stroke === 'function'
  );
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function roundPoint(p: IsoScreenPoint): IsoScreenPoint {
  return {
    sx: Math.round(p.sx) || 0,
    sy: Math.round(p.sy) || 0,
  };
}

function arePointsFinite(points: readonly IsoScreenPoint[]): boolean {
  for (const pt of points) {
    if (!Number.isFinite(pt.sx) || !Number.isFinite(pt.sy)) {
      return false;
    }
  }
  return points.length >= 3;
}

function needsBoundsClip(points: readonly IsoScreenPoint[], bounds?: PixelBounds): boolean {
  if (!bounds) return false;
  for (const pt of points) {
    if (
      pt.sx < bounds.minX ||
      pt.sx > bounds.maxX ||
      pt.sy < bounds.minY ||
      pt.sy > bounds.maxY
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Scanline fallback for `PixelCanvasContext` mocks that implement only `fillRect`.
 * Never invoked on standard Canvas 2D contexts or lighting layers.
 */
function rasterizePolygonScanlines(
  ctx: PixelCanvasContext,
  points: readonly IsoScreenPoint[],
  fillColor: string,
  bounds?: PixelBounds,
): void {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    if (p.sy < minY) minY = p.sy;
    if (p.sy > maxY) maxY = p.sy;
  }
  const yStart = Math.floor(minY);
  const yEnd = Math.ceil(maxY);

  for (let y = yStart; y < yEnd; y += 1) {
    const scanY = y + 0.5;
    const intersections: number[] = [];
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (!a || !b || a.sy === b.sy) continue;
      if ((a.sy <= scanY && b.sy > scanY) || (b.sy <= scanY && a.sy > scanY)) {
        const t = (scanY - a.sy) / (b.sy - a.sy);
        intersections.push(a.sx + t * (b.sx - a.sx));
      }
    }
    intersections.sort((u, v) => u - v);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const x1 = Math.round(intersections[i] ?? 0);
      const x2 = Math.round(intersections[i + 1] ?? 0);
      if (x2 > x1) {
        drawPixelRect(ctx, x1, y, x2 - x1, 1, fillColor, bounds);
      }
    }
  }
}

export function gridToIso(
  gx: number,
  gy: number,
  gzPx: number,
  originX: number,
  originY: number,
): IsoScreenPoint {
  if (
    !Number.isFinite(gx) ||
    !Number.isFinite(gy) ||
    !Number.isFinite(gzPx) ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return { sx: 0, sy: 0 };
  }
  const sx = normalizeZero(originX + (gx - gy) * ISO_HALF_W);
  const sy = normalizeZero(originY + (gx + gy) * ISO_HALF_H - gzPx);
  return { sx, sy };
}

export function isoToGrid(
  sx: number,
  sy: number,
  originX: number,
  originY: number,
  gzPx = 0,
): IsoGridPoint {
  if (
    !Number.isFinite(sx) ||
    !Number.isFinite(sy) ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(gzPx)
  ) {
    return { gx: 0, gy: 0, tileX: 0, tileY: 0 };
  }
  const dx = (sx - originX) / ISO_HALF_W;
  const dy = (sy + gzPx - originY) / ISO_HALF_H;
  const gx = normalizeZero((dx + dy) * 0.5);
  const gy = normalizeZero((dy - dx) * 0.5);
  return {
    gx,
    gy,
    tileX: normalizeZero(Math.floor(gx)),
    tileY: normalizeZero(Math.floor(gy)),
  };
}

export function drawIsoLine(
  ctx: IsoCanvasContext,
  p0: IsoScreenPoint,
  p1: IsoScreenPoint,
  color: string,
  lineWidth = 1,
): void {
  if (!Number.isFinite(p0.sx) || !Number.isFinite(p0.sy) || !Number.isFinite(p1.sx) || !Number.isFinite(p1.sy)) {
    return;
  }
  const a = roundPoint(p0);
  const b = roundPoint(p1);

  if (hasPathStrokeApi(ctx)) {
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, lineWidth);
    ctx.stroke();
    return;
  }

  // Integer Bresenham fallback for minimal fillRect-only contexts
  const dx = Math.abs(b.sx - a.sx);
  const dy = Math.abs(b.sy - a.sy);
  const stepX = a.sx < b.sx ? 1 : -1;
  const stepY = a.sy < b.sy ? 1 : -1;
  let x = a.sx;
  let y = a.sy;
  let err = dx - dy;
  const thickness = Math.max(1, Math.round(lineWidth));

  for (;;) {
    drawPixelRect(ctx, x, y, thickness, thickness, color);
    if (x === b.sx && y === b.sy) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x += stepX;
    }
    if (e2 < dx) {
      err += dx;
      y += stepY;
    }
  }
}

export function drawIsoPolygon(
  ctx: IsoCanvasContext,
  points: readonly IsoScreenPoint[],
  fillColor: string,
  strokeColor?: string,
  bounds?: PixelBounds,
  lineWidth = 1,
): void {
  if (!arePointsFinite(points)) {
    return;
  }

  const rounded = points.map(roundPoint);

  if (hasPathFillApi(ctx)) {
    let clipped = false;
    if (
      bounds !== undefined &&
      needsBoundsClip(rounded, bounds) &&
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function' &&
      typeof ctx.clip === 'function'
    ) {
      clipped = true;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bounds.minX, bounds.minY);
      ctx.lineTo(bounds.maxX, bounds.minY);
      ctx.lineTo(bounds.maxX, bounds.maxY);
      ctx.lineTo(bounds.minX, bounds.maxY);
      ctx.closePath();
      ctx.clip();
    }

    ctx.beginPath();
    const first = rounded[0];
    if (first) {
      ctx.moveTo(first.sx, first.sy);
    }
    for (let i = 1; i < rounded.length; i += 1) {
      const pt = rounded[i];
      if (pt) {
        ctx.lineTo(pt.sx, pt.sy);
      }
    }
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();

    if (strokeColor && typeof ctx.stroke === 'function') {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = Math.max(1, lineWidth);
      ctx.stroke();
    }

    if (clipped && typeof ctx.restore === 'function') {
      ctx.restore();
    }
    return;
  }

  rasterizePolygonScanlines(ctx, rounded, fillColor, bounds);
  if (strokeColor) {
    for (let i = 0; i < rounded.length; i += 1) {
      const a = rounded[i];
      const b = rounded[(i + 1) % rounded.length];
      if (a && b) {
        drawIsoLine(ctx, a, b, strokeColor, lineWidth);
      }
    }
  }
}

export function drawIsoParallelogram(
  ctx: IsoCanvasContext,
  p0: IsoScreenPoint,
  p1: IsoScreenPoint,
  p2: IsoScreenPoint,
  p3: IsoScreenPoint,
  fillColor: string,
  strokeColor?: string,
  bounds?: PixelBounds,
): void {
  drawIsoPolygon(ctx, [p0, p1, p2, p3], fillColor, strokeColor, bounds);
}

export function drawIsoDiamond(
  ctx: IsoCanvasContext,
  sx: number,
  sy: number,
  wTiles: number,
  dTiles: number,
  fillColor: string,
  strokeColor?: string,
  bounds?: PixelBounds,
): void {
  if (
    !Number.isFinite(sx) ||
    !Number.isFinite(sy) ||
    !Number.isFinite(wTiles) ||
    !Number.isFinite(dTiles) ||
    wTiles <= 0 ||
    dTiles <= 0
  ) {
    return;
  }

  const p0: IsoScreenPoint = { sx, sy };
  const p1: IsoScreenPoint = {
    sx: sx + wTiles * ISO_HALF_W,
    sy: sy + wTiles * ISO_HALF_H,
  };
  const p2: IsoScreenPoint = {
    sx: sx + (wTiles - dTiles) * ISO_HALF_W,
    sy: sy + (wTiles + dTiles) * ISO_HALF_H,
  };
  const p3: IsoScreenPoint = {
    sx: sx - dTiles * ISO_HALF_W,
    sy: sy + dTiles * ISO_HALF_H,
  };

  drawIsoParallelogram(ctx, p0, p1, p2, p3, fillColor, strokeColor, bounds);
}

export function drawIsoExtrudedBox(
  ctx: IsoCanvasContext,
  gx: number,
  gy: number,
  gzPx: number,
  wTiles: number,
  dTiles: number,
  heightPx: number,
  originX: number,
  originY: number,
  shade: IsoBoxShade,
  bounds?: PixelBounds,
): void {
  if (wTiles <= 0 || dTiles <= 0 || heightPx <= 0) {
    return;
  }

  const zTop = gzPx + heightPx;
  const tN = gridToIso(gx, gy, zTop, originX, originY);
  const tE = gridToIso(gx + wTiles, gy, zTop, originX, originY);
  const tS = gridToIso(gx + wTiles, gy + dTiles, zTop, originX, originY);
  const tW = gridToIso(gx, gy + dTiles, zTop, originX, originY);

  const bE = gridToIso(gx + wTiles, gy, gzPx, originX, originY);
  const bS = gridToIso(gx + wTiles, gy + dTiles, gzPx, originX, originY);
  const bW = gridToIso(gx, gy + dTiles, gzPx, originX, originY);

  // Left (NE-facing / lit) plane along +gx at gy + dTiles
  drawIsoParallelogram(ctx, tW, tS, bS, bW, shade.left, undefined, bounds);
  // Right (NW-facing / shaded) plane along +gy at gx + wTiles
  drawIsoParallelogram(ctx, tS, tE, bE, bS, shade.right, undefined, bounds);
  // Top highlight plane
  drawIsoParallelogram(ctx, tN, tE, tS, tW, shade.top, undefined, bounds);

  if (shade.rim) {
    drawIsoLine(ctx, tW, tS, shade.rim, 1);
    drawIsoLine(ctx, tS, tE, shade.rim, 1);
    drawIsoLine(ctx, tS, bS, shade.rim, 1);
  }

  if (shade.outline) {
    drawIsoLine(ctx, tN, tE, shade.outline, 1);
    drawIsoLine(ctx, tE, bE, shade.outline, 1);
    drawIsoLine(ctx, bE, bS, shade.outline, 1);
    drawIsoLine(ctx, bS, bW, shade.outline, 1);
    drawIsoLine(ctx, bW, tW, shade.outline, 1);
    drawIsoLine(ctx, tW, tN, shade.outline, 1);
  }
}

/**
 * Draws an architectural NW perimeter wall segment running along `+gx` at `gy`
 * (with thickness extending outward toward `gy - thicknessTiles`).
 * Its visible interior face is the cool-indigo shifted shaded plane (`shade.right`),
 * topped by a solid bright cutaway cap (`shade.top`).
 */
export function drawIsoWallSegmentNW(
  ctx: IsoCanvasContext,
  gx: number,
  gy: number,
  lengthTiles: number,
  heightPx: number,
  thicknessPx: number,
  originX: number,
  originY: number,
  shade: IsoBoxShade,
  options: IsoWallSegmentOptions = {},
): void {
  if (lengthTiles <= 0 || heightPx <= 0) {
    return;
  }

  const thicknessTiles = Math.max(1, thicknessPx) / ISO_HALF_W;
  const outerGy = gy - thicknessTiles;

  const tOutStart = gridToIso(gx, outerGy, heightPx, originX, originY);
  const tOutEnd = gridToIso(gx + lengthTiles, outerGy, heightPx, originX, originY);
  const tInEnd = gridToIso(gx + lengthTiles, gy, heightPx, originX, originY);
  const tInStart = gridToIso(gx, gy, heightPx, originX, originY);

  const bInStart = gridToIso(gx, gy, 0, originX, originY);
  const bInEnd = gridToIso(gx + lengthTiles, gy, 0, originX, originY);
  const bOutEnd = gridToIso(gx + lengthTiles, outerGy, 0, originX, originY);

  // Shaded interior plane facing down-left (+gy)
  drawIsoParallelogram(
    ctx,
    tInStart,
    tInEnd,
    bInEnd,
    bInStart,
    shade.right,
    undefined,
    options.bounds,
  );

  // Optional right cutaway end-cap at gx + lengthTiles
  if (options.showEndCap) {
    drawIsoParallelogram(
      ctx,
      tInEnd,
      tOutEnd,
      bOutEnd,
      bInEnd,
      options.endCapColor ?? shade.left,
      undefined,
      options.bounds,
    );
  }

  // Solid thick top cutaway cap
  drawIsoParallelogram(
    ctx,
    tOutStart,
    tOutEnd,
    tInEnd,
    tInStart,
    shade.top,
    undefined,
    options.bounds,
  );

  if (shade.rim) {
    drawIsoLine(ctx, tInStart, tInEnd, shade.rim, 1);
  }
  if (options.outline ?? shade.outline) {
    const stroke = options.outline ?? shade.outline ?? shade.right;
    drawIsoLine(ctx, tOutStart, tOutEnd, stroke, 1);
    drawIsoLine(ctx, tOutStart, tInStart, stroke, 1);
    drawIsoLine(ctx, bInStart, bInEnd, stroke, 1);
    if (options.showEndCap) {
      drawIsoLine(ctx, tOutEnd, bOutEnd, stroke, 1);
      drawIsoLine(ctx, bOutEnd, bInEnd, stroke, 1);
      drawIsoLine(ctx, tInEnd, bInEnd, stroke, 1);
    }
  }
}

/**
 * Draws an architectural NE perimeter wall segment running along `+gy` at `gx`
 * (with thickness extending outward toward `gx - thicknessTiles`).
 * Its visible interior face is the upper-left lit plane (`shade.left`),
 * topped by a solid bright cutaway cap (`shade.top`).
 */
export function drawIsoWallSegmentNE(
  ctx: IsoCanvasContext,
  gx: number,
  gy: number,
  lengthTiles: number,
  heightPx: number,
  thicknessPx: number,
  originX: number,
  originY: number,
  shade: IsoBoxShade,
  options: IsoWallSegmentOptions = {},
): void {
  if (lengthTiles <= 0 || heightPx <= 0) {
    return;
  }

  const thicknessTiles = Math.max(1, thicknessPx) / ISO_HALF_W;
  const outerGx = gx - thicknessTiles;

  const tOutStart = gridToIso(outerGx, gy, heightPx, originX, originY);
  const tInStart = gridToIso(gx, gy, heightPx, originX, originY);
  const tInEnd = gridToIso(gx, gy + lengthTiles, heightPx, originX, originY);
  const tOutEnd = gridToIso(outerGx, gy + lengthTiles, heightPx, originX, originY);

  const bInStart = gridToIso(gx, gy, 0, originX, originY);
  const bInEnd = gridToIso(gx, gy + lengthTiles, 0, originX, originY);
  const bOutEnd = gridToIso(outerGx, gy + lengthTiles, 0, originX, originY);

  // Lit interior plane facing down-right (+gx)
  drawIsoParallelogram(
    ctx,
    tInStart,
    tInEnd,
    bInEnd,
    bInStart,
    shade.left,
    undefined,
    options.bounds,
  );

  // Optional left cutaway end-cap at gy + lengthTiles
  if (options.showEndCap) {
    drawIsoParallelogram(
      ctx,
      tOutEnd,
      tInEnd,
      bInEnd,
      bOutEnd,
      options.endCapColor ?? shade.right,
      undefined,
      options.bounds,
    );
  }

  // Solid thick top cutaway cap
  drawIsoParallelogram(
    ctx,
    tOutStart,
    tInStart,
    tInEnd,
    tOutEnd,
    shade.top,
    undefined,
    options.bounds,
  );

  if (shade.rim) {
    drawIsoLine(ctx, tInStart, tInEnd, shade.rim, 1);
  }
  if (options.outline ?? shade.outline) {
    const stroke = options.outline ?? shade.outline ?? shade.left;
    drawIsoLine(ctx, tOutStart, tOutEnd, stroke, 1);
    drawIsoLine(ctx, tOutStart, tInStart, stroke, 1);
    drawIsoLine(ctx, bInStart, bInEnd, stroke, 1);
    if (options.showEndCap) {
      drawIsoLine(ctx, tOutEnd, bOutEnd, stroke, 1);
      drawIsoLine(ctx, bOutEnd, bInEnd, stroke, 1);
      drawIsoLine(ctx, tInEnd, bInEnd, stroke, 1);
    }
  }
}

/**
 * Executes `fn` with `'lighter'` additive blending when supported, safely
 * saving and restoring prior `globalCompositeOperation` state.
 */
export function withIsoLighterComposite(ctx: IsoCanvasContext, fn: () => void): void {
  const saveFn = typeof ctx.save === 'function' ? ctx.save.bind(ctx) : null;
  const restoreFn = typeof ctx.restore === 'function' ? ctx.restore.bind(ctx) : null;
  const prevComposite = ctx.globalCompositeOperation;
  if (saveFn && restoreFn) {
    saveFn();
  }
  ctx.globalCompositeOperation = 'lighter';

  try {
    fn();
  } finally {
    if (prevComposite !== undefined) {
      ctx.globalCompositeOperation = prevComposite;
    } else if (saveFn && restoreFn) {
      ctx.globalCompositeOperation = 'source-over';
    }
    if (saveFn && restoreFn) {
      restoreFn();
    }
  }
}

/**
 * Draws a true 2:1 skewed isometric elliptical light pool onto the floor plane (`gzPx = 0`)
 * using additive `'lighter'` blending (when supported), refined subtle alphas, and
 * Bayer 4x4 pixel-dithered corona glints — NEVER `fillRect`.
 */
export function drawIsoFloorLightPool(
  ctx: IsoCanvasContext,
  gx: number,
  gy: number,
  rxTiles: number,
  ryTiles: number,
  originX: number,
  originY: number,
  color: string,
  alpha: number,
  bounds?: PixelBounds,
): void {
  const safeAlpha = clamp01(alpha);
  if (
    safeAlpha <= 0.005 ||
    !Number.isFinite(rxTiles) ||
    !Number.isFinite(ryTiles) ||
    rxTiles <= 0 ||
    ryTiles <= 0
  ) {
    return;
  }

  const center = roundPoint(gridToIso(gx, gy, 0, originX, originY));
  if (!Number.isFinite(center.sx) || !Number.isFinite(center.sy)) {
    return;
  }
  if (
    bounds &&
    (center.sx < bounds.minX + 2 ||
      center.sx > bounds.maxX - 2 ||
      center.sy < bounds.minY + 1 ||
      center.sy > bounds.maxY - 1)
  ) {
    return;
  }

  const drawLayer = (scaleFactor: number, layerAlpha: number) => {
    if (layerAlpha <= 0.004) return;
    const fill = hexWithAlpha(color, layerAlpha);

    if (
      Math.abs(rxTiles - ryTiles) < 1e-4 &&
      typeof ctx.beginPath === 'function' &&
      typeof ctx.ellipse === 'function' &&
      typeof ctx.fill === 'function'
    ) {
      const screenRx = Math.max(2, Math.round(rxTiles * ISO_HALF_W * 1.414 * scaleFactor));
      const screenRy = Math.max(1, Math.round(screenRx * 0.5));
      if (bounds) {
        if (
          center.sx - screenRx < bounds.minX ||
          center.sx + screenRx > bounds.maxX ||
          center.sy - screenRy < bounds.minY ||
          center.sy + screenRy > bounds.maxY
        ) {
          // Clamp softly within canvas bounds while maintaining 2:1 projection
          const maxAllowRx = Math.max(
            2,
            Math.min(
              screenRx,
              center.sx - bounds.minX,
              bounds.maxX - center.sx,
              (center.sy - bounds.minY) * 2,
              (bounds.maxY - center.sy) * 2,
            ),
          );
          const clampedRy = Math.max(1, Math.round(maxAllowRx * 0.5));
          ctx.beginPath();
          ctx.ellipse(center.sx, center.sy, maxAllowRx, clampedRy, 0, 0, Math.PI * 2);
          ctx.fillStyle = fill;
          ctx.fill();
          return;
        }
      }

      ctx.beginPath();
      ctx.ellipse(center.sx, center.sy, screenRx, screenRy, 0, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      return;
    }

    if (!hasPathFillApi(ctx)) {
      return;
    }

    const segments = 20;
    const vertices: IsoScreenPoint[] = [];
    for (let i = 0; i < segments; i += 1) {
      const theta = (i / segments) * Math.PI * 2;
      const px = gx + rxTiles * scaleFactor * Math.cos(theta);
      const py = gy + ryTiles * scaleFactor * Math.sin(theta);
      vertices.push(gridToIso(px, py, 0, originX, originY));
    }
    drawIsoPolygon(ctx, vertices, fill, undefined, bounds);
  };

  withIsoLighterComposite(ctx, () => {
    const canGradient =
      Math.abs(rxTiles - ryTiles) < 1e-4 &&
      typeof ctx.createRadialGradient === 'function' &&
      typeof ctx.translate === 'function' &&
      typeof ctx.scale === 'function' &&
      typeof ctx.arc === 'function' &&
      typeof ctx.beginPath === 'function' &&
      typeof ctx.fill === 'function' &&
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function';

    if (canGradient) {
      const rawRx = Math.max(2, Math.round(rxTiles * ISO_HALF_W * 1.414));
      const maxAllowRx = bounds
        ? Math.max(
            2,
            Math.min(
              rawRx,
              center.sx - bounds.minX,
              bounds.maxX - center.sx,
              (center.sy - bounds.minY) * 2,
              (bounds.maxY - center.sy) * 2,
            ),
          )
        : rawRx;
      const peakAlpha = Math.min(0.24, safeAlpha * 0.56);
      ctx.save?.();
      ctx.translate?.(center.sx, center.sy);
      ctx.scale?.(1, 0.5);
      const grad = ctx.createRadialGradient?.(0, 0, 0, 0, 0, maxAllowRx);
      if (grad) {
        grad.addColorStop(0, hexWithAlpha(color, peakAlpha));
        grad.addColorStop(0.38, hexWithAlpha(color, peakAlpha * 0.62));
        grad.addColorStop(0.72, hexWithAlpha(color, peakAlpha * 0.22));
        grad.addColorStop(1, hexWithAlpha(color, 0));
        ctx.beginPath?.();
        ctx.arc?.(0, 0, maxAllowRx, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill?.();
      }
      ctx.restore?.();
    } else {
      // Multi-band soft additive feathering (zero harsh bullseye edges)
      drawLayer(1.0, Math.min(0.035, safeAlpha * 0.08));
      drawLayer(0.84, Math.min(0.032, safeAlpha * 0.075));
      drawLayer(0.68, Math.min(0.032, safeAlpha * 0.075));
      drawLayer(0.52, Math.min(0.03, safeAlpha * 0.07));
      drawLayer(0.36, Math.min(0.03, safeAlpha * 0.07));
      drawLayer(0.2, Math.min(0.03, safeAlpha * 0.07));
    }

    // Hi-bit Bayer 4x4 pixel-dithered feathering & subtle edge glints around the light corona
    if (hasPathFillApi(ctx)) {
      const glintAlpha = Math.min(0.075, safeAlpha * 0.16);
      if (glintAlpha > 0.008) {
        const ditherFill = hexWithAlpha(color, glintAlpha);
        const dotSize = Math.max(0.08, Math.min(0.13, rxTiles * 0.07));
        const dotHalfW = dotSize * ISO_HALF_W;
        const dotFullH = dotSize * ISO_TILE_H;
        const ringRadii = [0.64, 0.88] as const;

        for (let rIdx = 0; rIdx < ringRadii.length; rIdx += 1) {
          const rScale = ringRadii[rIdx] ?? 0.75;
          const steps = rIdx === 0 ? 6 : 8;
          for (let s = 0; s < steps; s += 1) {
            const threshold = sampleBayer4x4(s, rIdx + Math.round(gx + gy));
            const density = rIdx === 0 ? 0.65 : 0.45;
            if (density < threshold) continue;
            const theta = ((s + rIdx * 0.5) / steps) * Math.PI * 2;
            const px = gx + rxTiles * rScale * Math.cos(theta);
            const py = gy + ryTiles * rScale * Math.sin(theta);
            const dotPt = roundPoint(gridToIso(px, py, 0, originX, originY));
            if (
              bounds &&
              (dotPt.sx - dotHalfW < bounds.minX ||
                dotPt.sx + dotHalfW > bounds.maxX ||
                dotPt.sy < bounds.minY ||
                dotPt.sy + dotFullH > bounds.maxY)
            ) {
              continue;
            }
            drawIsoDiamond(ctx, dotPt.sx, dotPt.sy, dotSize, dotSize, ditherFill, undefined, bounds);
          }
        }
      }
    }
  });
}

/**
 * Painter's Algorithm depth key using the front-most footprint corner
 * `(gx + wTiles) + (gy + dTiles)`, breaking vertical/overlay ties cleanly
 * with `gzPx` and `bias`.
 */
export function computeIsoDepthKey(
  gx: number,
  gy: number,
  wTiles = 1,
  dTiles = 1,
  gzPx = 0,
  bias = 0,
): number {
  return gx + wTiles + (gy + dTiles) + gzPx * 0.001 + bias * 0.0001;
}

/**
 * Projects a rectangle `(uStart..uStart+uSpan, zBottom..zBottom+zHeight)` on an
 * isometric `NW` or `NE` wall plane into its 4 2:1-skewed screen vertices.
 */
export function wallRectToIsoQuad(
  wall: 'NW' | 'NE',
  wallCoord: number,
  uStart: number,
  uSpan: number,
  zBottomPx: number,
  zHeightPx: number,
  originX: number,
  originY: number,
): readonly [IsoScreenPoint, IsoScreenPoint, IsoScreenPoint, IsoScreenPoint] {
  const zTop = zBottomPx + zHeightPx;
  const uEnd = uStart + uSpan;

  if (wall === 'NW') {
    return [
      gridToIso(uStart, wallCoord, zTop, originX, originY),
      gridToIso(uEnd, wallCoord, zTop, originX, originY),
      gridToIso(uEnd, wallCoord, zBottomPx, originX, originY),
      gridToIso(uStart, wallCoord, zBottomPx, originX, originY),
    ];
  }

  return [
    gridToIso(wallCoord, uStart, zTop, originX, originY),
    gridToIso(wallCoord, uEnd, zTop, originX, originY),
    gridToIso(wallCoord, uEnd, zBottomPx, originX, originY),
    gridToIso(wallCoord, uStart, zBottomPx, originX, originY),
  ];
}

const ISO_FONT_3X5: Readonly<Record<string, readonly [string, string, string, string, string]>> = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  L: ['#..', '#..', '#..', '#..', '###'],
  N: ['#.#', '###', '###', '###', '#.#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['.#.', '#.#', '#.#', '##.', '.##'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
};

/**
 * Renders crisp 3x5 pixel typography projected directly onto an angled `NW` or
 * `NE` isometric wall plane (zero flat axis-aligned rectangles).
 */
export function renderIsoWallPixelText(
  ctx: IsoCanvasContext,
  wall: 'NW' | 'NE',
  wallCoord: number,
  uStart: number,
  zBottomPx: number,
  text: string,
  color: string,
  bgColor: string,
  glowColor: string,
  originX: number,
  originY: number,
  pixelSizeTiles = 0.08,
  pixelHeightPx = 1.5,
  bounds?: PixelBounds,
): void {
  const clean = text.toUpperCase();
  if (clean.length === 0) return;

  const glyphCols = clean.length * 4 - 1;
  const padTiles = pixelSizeTiles * 1.6;
  const padZ = pixelHeightPx * 1.4;
  const textWidthTiles = glyphCols * pixelSizeTiles;
  const textHeightPx = 5 * pixelHeightPx;

  const glowQuad = wallRectToIsoQuad(
    wall,
    wallCoord,
    uStart - padTiles * 1.4,
    textWidthTiles + padTiles * 2.8,
    zBottomPx - padZ * 1.4,
    textHeightPx + padZ * 2.8,
    originX,
    originY,
  );
  drawIsoParallelogram(ctx, glowQuad[0], glowQuad[1], glowQuad[2], glowQuad[3], glowColor, undefined, bounds);

  const plaqueQuad = wallRectToIsoQuad(
    wall,
    wallCoord,
    uStart - padTiles,
    textWidthTiles + padTiles * 2,
    zBottomPx - padZ,
    textHeightPx + padZ * 2,
    originX,
    originY,
  );
  drawIsoParallelogram(ctx, plaqueQuad[0], plaqueQuad[1], plaqueQuad[2], plaqueQuad[3], bgColor, undefined, bounds);

  let cursorCol = 0;
  for (const ch of clean) {
    const glyph = ISO_FONT_3X5[ch];
    if (glyph) {
      for (let row = 0; row < 5; row += 1) {
        const line = glyph[row];
        if (!line) continue;
        for (let col = 0; col < 3; col += 1) {
          if (line[col] !== '#') continue;
          const u =
            wall === 'NW'
              ? uStart + (cursorCol + col) * pixelSizeTiles
              : uStart + textWidthTiles - (cursorCol + col + 1) * pixelSizeTiles;
          const z = zBottomPx + (4 - row) * pixelHeightPx;
          const quad = wallRectToIsoQuad(
            wall,
            wallCoord,
            u,
            pixelSizeTiles,
            z,
            pixelHeightPx,
            originX,
            originY,
          );
          drawIsoParallelogram(ctx, quad[0], quad[1], quad[2], quad[3], color, undefined, bounds);
        }
      }
    }
    cursorCol += 4;
  }
}
