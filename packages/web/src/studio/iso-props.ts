/**
 * 3-plane 2:1 dimetric isometric office props catalog, grounded contact +
 * diagonal cast shadows, and procedural animated painters for all 15 props.
 *
 * Light source: upper-left (top warm highlight, screen-left lit midtone,
 * screen-right cool-indigo shaded plane, 1px specular rim, down-right cast).
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

import {
  type IsoBoxShade,
  type IsoCanvasContext,
  type IsoScreenPoint,
  computeIsoDepthKey,
  drawIsoDiamond,
  drawIsoExtrudedBox,
  drawIsoLine,
  drawIsoParallelogram,
  drawIsoPolygon,
  gridToIso,
} from './iso-math.js';
import {
  type PixelBounds,
  STUDIO_PALETTE,
  type TimeOfDayLighting,
  clamp01,
  deriveThreePlaneShade,
  hexWithAlpha,
  mixHexColors,
} from './palette.js';
import type { PropType } from './props-catalog.js';

export type StudioPropType = PropType;

export interface IsoPropSpec {
  readonly type: PropType;
  readonly label: string;
  readonly footprintW: number;
  readonly footprintD: number;
  readonly heightPx: number;
  readonly walkable: boolean;
  readonly interactive: boolean;
  readonly animated: boolean;
  readonly supportsDoorOpen: boolean;
  readonly castsShadow: boolean;
  readonly zOffsetPx: number;
}

export const ISO_PROP_CATALOG: Readonly<Record<PropType, IsoPropSpec>> = {
  workstation_dual: {
    type: 'workstation_dual',
    label: 'Dual-Ultrawide Workstation',
    footprintW: 2,
    footprintD: 2,
    heightPx: 26,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  refrigerator: {
    type: 'refrigerator',
    label: 'Glass-Lit Office Refrigerator',
    footprintW: 1,
    footprintD: 2,
    heightPx: 38,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: true,
    castsShadow: true,
    zOffsetPx: 0,
  },
  espresso_machine: {
    type: 'espresso_machine',
    label: 'Steaming Espresso Bar',
    footprintW: 1,
    footprintD: 1,
    heightPx: 25,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  server_rack: {
    type: 'server_rack',
    label: 'Telemetry Server Rack',
    footprintW: 1,
    footprintD: 2,
    heightPx: 40,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  whiteboard_release: {
    type: 'whiteboard_release',
    label: 'Release Train Whiteboard',
    footprintW: 2,
    footprintD: 1,
    heightPx: 34,
    walkable: false,
    interactive: true,
    animated: false,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  plant_monstera: {
    type: 'plant_monstera',
    label: 'Monstera Planter',
    footprintW: 1,
    footprintD: 1,
    heightPx: 24,
    walkable: false,
    interactive: false,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  plant_fiddle: {
    type: 'plant_fiddle',
    label: 'Fiddle-Leaf Fig Planter',
    footprintW: 1,
    footprintD: 1,
    heightPx: 28,
    walkable: false,
    interactive: false,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  water_cooler: {
    type: 'water_cooler',
    label: 'Bubbling Water Cooler',
    footprintW: 1,
    footprintD: 1,
    heightPx: 30,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  lounge_couch: {
    type: 'lounge_couch',
    label: 'Mid-Century Lounge Sofa',
    footprintW: 2,
    footprintD: 1,
    heightPx: 20,
    walkable: false,
    interactive: true,
    animated: false,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  bookshelf: {
    type: 'bookshelf',
    label: 'Studio Library Shelf',
    footprintW: 2,
    footprintD: 1,
    heightPx: 34,
    walkable: false,
    interactive: true,
    animated: false,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  snack_shelf: {
    type: 'snack_shelf',
    label: 'Breakroom Snack Shelf',
    footprintW: 2,
    footprintD: 1,
    heightPx: 30,
    walkable: false,
    interactive: true,
    animated: false,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  pendant_lamp: {
    type: 'pendant_lamp',
    label: 'Warm Brass Pendant Lamp',
    footprintW: 1,
    footprintD: 1,
    heightPx: 44,
    walkable: true,
    interactive: false,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: false,
    zOffsetPx: 26,
  },
  qa_oscilloscope: {
    type: 'qa_oscilloscope',
    label: 'QA Oscilloscope Test Bench',
    footprintW: 2,
    footprintD: 1,
    heightPx: 28,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  art_easel: {
    type: 'art_easel',
    label: 'Digital Studio Easel',
    footprintW: 1,
    footprintD: 2,
    heightPx: 32,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
  sound_turntable: {
    type: 'sound_turntable',
    label: 'Vinyl Synth & EQ Console',
    footprintW: 2,
    footprintD: 1,
    heightPx: 26,
    walkable: false,
    interactive: true,
    animated: true,
    supportsDoorOpen: false,
    castsShadow: true,
    zOffsetPx: 0,
  },
};

export interface IsoPropRenderOptions {
  readonly accentColor?: string | undefined;
  readonly doorOpen?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly variant?: number | undefined;
  readonly scale?: number | undefined;
  readonly bounds?: PixelBounds | undefined;
  readonly lighting?: TimeOfDayLighting | undefined;
  readonly drawShadow?: boolean | undefined;
}

export interface IsoPropShadowTarget {
  readonly propType?: PropType | undefined;
  readonly type?: PropType | undefined;
  readonly gx?: number | undefined;
  readonly gy?: number | undefined;
  readonly tileX?: number | undefined;
  readonly tileY?: number | undefined;
  readonly footprintW?: number | undefined;
  readonly footprintD?: number | undefined;
  readonly heightPx?: number | undefined;
  readonly walkable?: boolean | undefined;
  readonly castsShadow?: boolean | undefined;
  readonly doorOpen?: boolean | undefined;
}

export interface IsoPropShadowOptions {
  readonly scale?: number | undefined;
  readonly bounds?: PixelBounds | undefined;
}

export interface IsoSeatAnchor {
  readonly tileX: number;
  readonly tileY: number;
  readonly zOffsetPx: number;
  readonly depthKey: number;
  readonly direction: 'up' | 'down' | 'left' | 'right';
  readonly seated: boolean;
}

export interface IsoPropDepthKeys {
  readonly backDepth: number;
  readonly frontDepth: number;
}

/**
 * Returns Painter's Algorithm back/front depth keys for props that sandwich
 * seated avatars (`workstation_dual`, `lounge_couch`), or identical depth keys
 * for monolithic props.
 */
export function getIsoPropDepthKeys(
  propType: StudioPropType,
  gx: number,
  gy: number,
): IsoPropDepthKeys {
  const safeGx = Number.isFinite(gx) ? gx : 0;
  const safeGy = Number.isFinite(gy) ? gy : 0;
  const spec = ISO_PROP_CATALOG[propType];

  if (propType === 'workstation_dual' || propType === 'lounge_couch') {
    return {
      backDepth: computeIsoDepthKey(safeGx, safeGy, spec.footprintW, spec.footprintD, spec.zOffsetPx, -10),
      frontDepth: computeIsoDepthKey(safeGx, safeGy, spec.footprintW, spec.footprintD, spec.zOffsetPx, 0),
    };
  }

  const depth = computeIsoDepthKey(
    safeGx,
    safeGy,
    spec.footprintW,
    spec.footprintD,
    spec.zOffsetPx,
  );
  return { backDepth: depth, frontDepth: depth };
}

/**
 * Returns the exact seated avatar anchor centered on a seating prop's cushion
 * (`workstation_dual` swivel chair or `lounge_couch` seat), ordered strictly
 * between `renderIsoPropBack` and `renderIsoPropFront`.
 */
export function getIsoSeatAnchor(
  propType: StudioPropType,
  gx: number,
  gy: number,
): IsoSeatAnchor | null {
  if (!Number.isFinite(gx) || !Number.isFinite(gy)) {
    return null;
  }

  if (propType === 'workstation_dual') {
    const spec = ISO_PROP_CATALOG.workstation_dual;
    return {
      // Foot-center (tileX + 0.5, tileY + 0.5) aligns with chair cushion center (gx + 0.9, gy + 1.35)
      tileX: gx + 0.4,
      tileY: gy + 0.85,
      zOffsetPx: 2,
      depthKey: computeIsoDepthKey(gx, gy, spec.footprintW, spec.footprintD, spec.zOffsetPx, -5),
      direction: 'up',
      seated: true,
    };
  }

  if (propType === 'lounge_couch') {
    const spec = ISO_PROP_CATALOG.lounge_couch;
    return {
      // Foot-center aligns on right plush couch cushion (gx + 1.32, gy + 0.68) clear of throw blanket
      tileX: gx + 0.82,
      tileY: gy + 0.18,
      zOffsetPx: 4,
      depthKey: computeIsoDepthKey(gx, gy, spec.footprintW, spec.footprintD, spec.zOffsetPx, -5),
      direction: 'down',
      seated: true,
    };
  }

  return null;
}

const OUTLINE = STUDIO_PALETTE.shell.outline;
const SHADE_CACHE = new Map<string, IsoBoxShade>();

function makeShade(
  baseHex: string,
  options: { readonly outline?: string | undefined; readonly rim?: boolean | undefined } = {},
): IsoBoxShade {
  const key = `${baseHex}|${options.outline ?? ''}|${options.rim === false ? '0' : '1'}`;
  const cached = SHADE_CACHE.get(key);
  if (cached) {
    return cached;
  }
  const derived = deriveThreePlaneShade(baseHex);
  const shade: IsoBoxShade = {
    top: derived.top,
    left: derived.left,
    right: derived.right,
    rim: options.rim === false ? undefined : derived.rim,
    outline: options.outline,
  };
  SHADE_CACHE.set(key, shade);
  return shade;
}

function clampPoint(p: IsoScreenPoint, bounds?: PixelBounds): IsoScreenPoint {
  if (!bounds) return p;
  return {
    sx: Math.max(bounds.minX, Math.min(bounds.maxX, p.sx)),
    sy: Math.max(bounds.minY, Math.min(bounds.maxY, p.sy)),
  };
}

interface IsoContextHelpers {
  readonly ctx: IsoCanvasContext;
  readonly gx: number;
  readonly gy: number;
  readonly originX: number;
  readonly originY: number;
  readonly scale: number;
  readonly tick: number;
  readonly accent: string;
  readonly variant: number;
  readonly active: boolean;
  readonly doorOpen: boolean;
  readonly bounds?: PixelBounds | undefined;
  pt: (dx: number, dy: number, zPx?: number) => IsoScreenPoint;
  box: (
    dx: number,
    dy: number,
    zPx: number,
    w: number,
    d: number,
    h: number,
    shade: IsoBoxShade,
  ) => void;
  diamond: (
    dx: number,
    dy: number,
    w: number,
    d: number,
    zPx: number,
    fill: string,
    stroke?: string,
  ) => void;
  quad: (
    p0: IsoScreenPoint,
    p1: IsoScreenPoint,
    p2: IsoScreenPoint,
    p3: IsoScreenPoint,
    fill: string,
    stroke?: string,
  ) => void;
  poly: (pts: readonly IsoScreenPoint[], fill: string, stroke?: string) => void;
  line: (p0: IsoScreenPoint, p1: IsoScreenPoint, color: string, width?: number) => void;
  contactAo: (dx: number, dy: number, w: number, d: number, alpha?: number) => void;
  cylinder: (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    zBase: number,
    heightPx: number,
    baseHex: string,
    options?: { readonly topHex?: string | undefined; readonly outline?: string | undefined },
  ) => void;
  leftFaceQuad: (
    bx: number,
    by: number,
    bd: number,
    u0: number,
    u1: number,
    z0: number,
    z1: number,
    fill: string,
    stroke?: string,
  ) => void;
  rightFaceQuad: (
    bx: number,
    by: number,
    bw: number,
    v0: number,
    v1: number,
    z0: number,
    z1: number,
    fill: string,
    stroke?: string,
  ) => void;
}

function createHelpers(
  ctx: IsoCanvasContext,
  gx: number,
  gy: number,
  originX: number,
  originY: number,
  frameTick: number,
  options: IsoPropRenderOptions,
): IsoContextHelpers {
  const safeScale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale >= 1
      ? Math.round(options.scale)
      : 1;
  const safeGx = Number.isFinite(gx) ? gx : 0;
  const safeGy = Number.isFinite(gy) ? gy : 0;
  const safeOriginX = Number.isFinite(originX) ? Math.round(originX) : 0;
  const safeOriginY = Number.isFinite(originY) ? Math.round(originY) : 0;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;
  const bounds = options.bounds;

  const pt = (dx: number, dy: number, zPx = 0): IsoScreenPoint =>
    gridToIso(
      (safeGx + dx) * safeScale,
      (safeGy + dy) * safeScale,
      zPx * safeScale,
      safeOriginX,
      safeOriginY,
    );

  const quad = (
    p0: IsoScreenPoint,
    p1: IsoScreenPoint,
    p2: IsoScreenPoint,
    p3: IsoScreenPoint,
    fill: string,
    stroke?: string,
  ) => {
    drawIsoParallelogram(ctx, p0, p1, p2, p3, fill, stroke, bounds);
  };

  const poly = (pts: readonly IsoScreenPoint[], fill: string, stroke?: string) => {
    drawIsoPolygon(ctx, pts, fill, stroke, bounds);
  };

  const line = (p0: IsoScreenPoint, p1: IsoScreenPoint, color: string, width = 1) => {
    drawIsoLine(ctx, clampPoint(p0, bounds), clampPoint(p1, bounds), color, width);
  };

  const box = (
    dx: number,
    dy: number,
    zPx: number,
    w: number,
    d: number,
    h: number,
    shade: IsoBoxShade,
  ) => {
    drawIsoExtrudedBox(
      ctx,
      (safeGx + dx) * safeScale,
      (safeGy + dy) * safeScale,
      zPx * safeScale,
      w * safeScale,
      d * safeScale,
      h * safeScale,
      safeOriginX,
      safeOriginY,
      shade,
      bounds,
    );
  };

  const diamond = (
    dx: number,
    dy: number,
    w: number,
    d: number,
    zPx: number,
    fill: string,
    stroke?: string,
  ) => {
    const top = pt(dx, dy, zPx);
    drawIsoDiamond(ctx, top.sx, top.sy, w * safeScale, d * safeScale, fill, stroke, bounds);
  };

  const contactAo = (dx: number, dy: number, w: number, d: number, alpha = 0.44) => {
    const pad = 0.05;
    diamond(
      dx - pad,
      dy - pad,
      w + pad * 2,
      d + pad * 2,
      0,
      `rgba(7, 10, 22, ${alpha.toFixed(2)})`,
    );
  };

  const cylinder = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    zBase: number,
    heightPx: number,
    baseHex: string,
    cylOptions: { readonly topHex?: string | undefined; readonly outline?: string | undefined } = {},
  ) => {
    const shade = makeShade(baseHex);
    const sides = 8;
    const topPts: IsoScreenPoint[] = [];
    const botPts: IsoScreenPoint[] = [];
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2;
      const gxOff = cx + Math.cos(a) * rx;
      const gyOff = cy + Math.sin(a) * ry;
      topPts.push(pt(gxOff, gyOff, zBase + heightPx));
      botPts.push(pt(gxOff, gyOff, zBase));
    }
    // Paint visible front-facing vertical facets (where sin(a) + cos(a) >= -0.4)
    for (let i = 0; i < sides; i += 1) {
      const next = (i + 1) % sides;
      const midA = ((i + 0.5) / sides) * Math.PI * 2;
      const facing = Math.cos(midA) + Math.sin(midA);
      if (facing < -0.25) continue;
      const t0 = topPts[i];
      const t1 = topPts[next];
      const b1 = botPts[next];
      const b0 = botPts[i];
      if (!t0 || !t1 || !b1 || !b0) continue;
      // Upper-left light hits facets with more +gy / -gx exposure brighter
      const lightFactor = Math.sin(midA) - Math.cos(midA);
      const col =
        lightFactor > 0.22
          ? shade.rim ?? shade.top
          : lightFactor > -0.25
            ? shade.left
            : shade.right;
      quad(t0, t1, b1, b0, col, cylOptions.outline);
    }
    poly(topPts, cylOptions.topHex ?? shade.top, cylOptions.outline);
  };

  const leftFaceQuad = (
    bx: number,
    by: number,
    bd: number,
    u0: number,
    u1: number,
    z0: number,
    z1: number,
    fill: string,
    stroke?: string,
  ) => {
    const planeY = by + bd;
    quad(
      pt(bx + u0, planeY, z1),
      pt(bx + u1, planeY, z1),
      pt(bx + u1, planeY, z0),
      pt(bx + u0, planeY, z0),
      fill,
      stroke,
    );
  };

  const rightFaceQuad = (
    bx: number,
    by: number,
    bw: number,
    v0: number,
    v1: number,
    z0: number,
    z1: number,
    fill: string,
    stroke?: string,
  ) => {
    const planeX = bx + bw;
    quad(
      pt(planeX, by + v0, z1),
      pt(planeX, by + v1, z1),
      pt(planeX, by + v1, z0),
      pt(planeX, by + v0, z0),
      fill,
      stroke,
    );
  };

  return {
    ctx,
    gx: safeGx,
    gy: safeGy,
    originX: safeOriginX,
    originY: safeOriginY,
    scale: safeScale,
    tick,
    accent: options.accentColor ?? STUDIO_PALETTE.screen.teal,
    variant: Math.abs(Math.floor(options.variant ?? 0)),
    active: options.active ?? true,
    doorOpen: options.doorOpen ?? false,
    bounds,
    pt,
    box,
    diamond,
    quad,
    poly,
    line,
    contactAo,
    cylinder,
    leftFaceQuad,
    rightFaceQuad,
  };
}

function getBaseFootprintBox(
  propType: PropType,
): { readonly dx: number; readonly dy: number; readonly w: number; readonly d: number } {
  switch (propType) {
    case 'workstation_dual':
      return { dx: 0.08, dy: 0.08, w: 1.84, d: 1.48 };
    case 'refrigerator':
      return { dx: 0.1, dy: 0.1, w: 0.8, d: 0.8 };
    case 'espresso_machine':
      return { dx: 0.08, dy: 0.08, w: 0.84, d: 0.84 };
    case 'server_rack':
      return { dx: 0.1, dy: 0.1, w: 0.8, d: 0.86 };
    case 'whiteboard_release':
      return { dx: 0.14, dy: 0.24, w: 1.72, d: 0.44 };
    case 'plant_monstera':
    case 'plant_fiddle':
      return { dx: 0.2, dy: 0.2, w: 0.6, d: 0.6 };
    case 'water_cooler':
      return { dx: 0.2, dy: 0.2, w: 0.6, d: 0.6 };
    case 'lounge_couch':
      return { dx: 0.08, dy: 0.14, w: 1.84, d: 0.78 };
    case 'bookshelf':
    case 'snack_shelf':
      return { dx: 0.08, dy: 0.14, w: 1.84, d: 0.64 };
    case 'pendant_lamp':
      return { dx: 0.26, dy: 0.26, w: 0.48, d: 0.48 };
    case 'qa_oscilloscope':
    case 'sound_turntable':
      return { dx: 0.08, dy: 0.14, w: 1.84, d: 0.74 };
    case 'art_easel':
      return { dx: 0.14, dy: 0.18, w: 0.72, d: 0.96 };
  }
}

/**
 * Renders grounded 1px contact AO directly beneath a prop's base footprint
 * plus a 2:1 diagonal cool-indigo cast shadow stretching down-right (+gx, +gy).
 */
export function renderIsoPropShadow(
  ctx: IsoCanvasContext,
  placementOrSpec: IsoPropShadowTarget,
  originX: number,
  originY: number,
  lighting?: TimeOfDayLighting,
  options: IsoPropShadowOptions = {},
): void {
  const propType = placementOrSpec.propType ?? placementOrSpec.type ?? 'workstation_dual';
  const spec = ISO_PROP_CATALOG[propType];
  const gx = placementOrSpec.gx ?? placementOrSpec.tileX ?? 0;
  const gy = placementOrSpec.gy ?? placementOrSpec.tileY ?? 0;
  if (!Number.isFinite(gx) || !Number.isFinite(gy)) {
    return;
  }

  const scale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale >= 1
      ? Math.round(options.scale)
      : 1;
  const safeOx = Number.isFinite(originX) ? Math.round(originX) : 0;
  const safeOy = Number.isFinite(originY) ? Math.round(originY) : 0;
  const bounds = options.bounds;

  const baseBox = getBaseFootprintBox(propType);
  const bx = (gx + baseBox.dx) * scale;
  const by = (gy + baseBox.dy) * scale;
  const bw = (placementOrSpec.footprintW !== undefined && placementOrSpec.footprintW < baseBox.w
    ? placementOrSpec.footprintW
    : baseBox.w) * scale;
  const bd = (placementOrSpec.footprintD !== undefined && placementOrSpec.footprintD < baseBox.d
    ? placementOrSpec.footprintD
    : baseBox.d) * scale;
  const heightPx = placementOrSpec.heightPx ?? spec.heightPx;

  const toScreen = (x: number, y: number) => gridToIso(x, y, 0, safeOx, safeOy);

  if (propType === 'pendant_lamp' || placementOrSpec.walkable === true) {
    // Suspended lamp casts a soft circular/diamond floor silhouette below its cord
    const topSoft = toScreen(bx, by);
    drawIsoDiamond(ctx, topSoft.sx, topSoft.sy, bw, bd, 'rgba(9, 13, 30, 0.16)', undefined, bounds);
    return;
  }

  // 1. Grounded 1px contact AO rim + base shadow directly beneath the prop
  const aoPad = 0.06 * scale;
  const aoStart = toScreen(bx - aoPad, by - aoPad);
  drawIsoDiamond(
    ctx,
    aoStart.sx,
    aoStart.sy,
    bw + aoPad * 2,
    bd + aoPad * 2,
    'rgba(7, 10, 22, 0.42)',
    undefined,
    bounds,
  );
  const baseStart = toScreen(bx, by);
  drawIsoDiamond(
    ctx,
    baseStart.sx,
    baseStart.sy,
    bw,
    bd,
    'rgba(5, 8, 20, 0.58)',
    undefined,
    bounds,
  );

  // 2. 2:1 diagonal cool-indigo cast shadow stretching down-right (+gx, +gy with dx > dy)
  const shaftFactor = lighting ? 0.45 + clamp01(lighting.windowShaftIntensity) * 0.42 : 0.62;
  const castLength = Math.max(0.18, (heightPx / 48) * shaftFactor) * scale;
  const castGx = castLength * 0.88;
  const castGy = castLength * 0.28;
  const castAlpha = lighting ? 0.2 + clamp01(lighting.windowShaftIntensity) * 0.14 : 0.28;
  const penumbraAlpha = castAlpha * 0.55;

  const umbraColor = `rgba(10, 14, 34, ${castAlpha.toFixed(2)})`;
  const penumbraColor = `rgba(14, 20, 46, ${penumbraAlpha.toFixed(2)})`;

  // Cast shadow from right edge (+gx) and front edge (+gy)
  drawIsoParallelogram(
    ctx,
    toScreen(bx + bw, by),
    toScreen(bx + bw + castGx, by + castGy),
    toScreen(bx + bw + castGx, by + bd + castGy),
    toScreen(bx + bw, by + bd),
    umbraColor,
    undefined,
    bounds,
  );
  drawIsoParallelogram(
    ctx,
    toScreen(bx, by + bd),
    toScreen(bx + bw, by + bd),
    toScreen(bx + bw + castGx, by + bd + castGy),
    toScreen(bx + castGx, by + bd + castGy),
    umbraColor,
    undefined,
    bounds,
  );

  // Soft outer cool penumbra band along trailing edge
  const pGx = castGx * 1.24;
  const pGy = castGy * 1.24;
  drawIsoParallelogram(
    ctx,
    toScreen(bx + bw + castGx, by + castGy),
    toScreen(bx + bw + pGx, by + pGy),
    toScreen(bx + bw + pGx, by + bd + pGy),
    toScreen(bx + bw + castGx, by + bd + castGy),
    penumbraColor,
    undefined,
    bounds,
  );

  // Open refrigerator door casts an extra forward +gy shadow lobe
  if (propType === 'refrigerator' && placementOrSpec.doorOpen) {
    drawIsoParallelogram(
      ctx,
      toScreen(bx, by + bd),
      toScreen(bx + 0.14 * scale, by + bd),
      toScreen(bx + 0.14 * scale + castGx * 0.6, by + bd + 0.62 * scale + castGy * 0.5),
      toScreen(bx + castGx * 0.6, by + bd + 0.62 * scale + castGy * 0.5),
      umbraColor,
      undefined,
      bounds,
    );
  }
}

// ============================================================================
// 15 Isometric 3-Plane Office Props
// ============================================================================

function paintIsoWorkstationDualBack(h: IsoContextHelpers): void {
  const { tick, accent, variant, box, pt, quad, diamond, line, contactAo, cylinder } = h;
  const mugColors = ['#e6decb', '#2bb3a3', '#e07a63', '#e0a63e'] as const;
  const mugHex = mugColors[variant % mugColors.length] ?? '#e6decb';
  const steelLeg = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE, rim: false });
  const walnutShade = makeShade(STUDIO_PALETTE.walnut.warm, { outline: OUTLINE });
  const chairFabric = makeShade('#262d3d', { outline: OUTLINE });
  const bezelShade = makeShade(STUDIO_PALETTE.slate.mid, { outline: OUTLINE });

  // Ground contact AO beneath desk legs and chair casters
  contactAo(0.1, 0.1, 1.82, 0.86, 0.24);
  contactAo(0.12, 0.76, 0.15, 0.15, 0.48);
  contactAo(1.72, 1.04, 0.15, 0.15, 0.48);
  contactAo(0.56, 1.06, 0.66, 0.64, 0.44);

  // 1. Back steel desk legs & rear modesty bar (drawn before tabletop)
  box(0.14, 0.14, 0, 0.11, 0.11, 11, steelLeg);
  box(1.72, 0.14, 0, 0.11, 0.11, 11, steelLeg);
  box(0.24, 0.22, 8.5, 1.48, 0.08, 1.8, makeShade(STUDIO_PALETTE.steel.shadow, { rim: false }));

  // Front steel legs (visible beneath cantilevered walnut desk)
  box(0.14, 0.78, 0, 0.11, 0.11, 11, steelLeg);
  box(1.74, 1.06, 0, 0.11, 0.11, 11, steelLeg);

  // 2. Modern walnut L-shaped desk slab (main span + right return wing)
  box(0.08, 0.08, 11, 1.84, 0.84, 2.8, walnutShade);
  box(1.3, 0.86, 11, 0.62, 0.36, 2.8, walnutShade);
  // Subtle wood grain highlights across tabletop
  line(pt(0.2, 0.42, 13.8), pt(1.7, 0.42, 13.8), STUDIO_PALETTE.walnut.glint, 1);
  line(pt(0.3, 0.66, 13.8), pt(1.2, 0.66, 13.8), STUDIO_PALETTE.walnut.highlight, 1);

  // 3. Deskmat, backlit mechanical keyboard & mouse (flat on desk z = 13.85)
  diamond(0.56, 0.48, 0.78, 0.32, 13.82, STUDIO_PALETTE.slate.deep);
  box(0.64, 0.54, 13.85, 0.44, 0.16, 0.9, makeShade(STUDIO_PALETTE.slate.light, { outline: OUTLINE }));
  const keyShift = (tick % 6) * 0.06;
  line(pt(0.68 + keyShift, 0.62, 14.8), pt(0.82 + keyShift, 0.62, 14.8), accent, 1);
  // Mouse on pad
  box(1.18, 0.56, 13.85, 0.1, 0.14, 0.8, makeShade(STUDIO_PALETTE.steel.mid, { rim: true }));

  // 4. Dual monitor steel arm & angled ultrawide monitors (gy = 0.18..0.38)
  box(0.92, 0.16, 13.8, 0.16, 0.14, 4.5, makeShade(STUDIO_PALETTE.steel.light, { outline: OUTLINE }));
  line(pt(0.62, 0.26, 17.5), pt(1.36, 0.26, 17.5), STUDIO_PALETTE.steel.light, 1);

  const drawAngledMonitor = (
    gx0: number,
    gy0: number,
    gx1: number,
    gy1: number,
    phaseOffset: number,
  ) => {
    const zBot = 15.5;
    const zTop = 25.5;
    const backDx = -0.05;
    const backDy = -0.08;
    // Monitor back/top bezel housing
    quad(
      pt(gx0 + backDx, gy0 + backDy, zTop),
      pt(gx1 + backDx, gy1 + backDy, zTop),
      pt(gx1, gy1, zTop),
      pt(gx0, gy0, zTop),
      bezelShade.top,
      OUTLINE,
    );
    quad(
      pt(gx1, gy1, zTop),
      pt(gx1 + backDx, gy1 + backDy, zTop),
      pt(gx1 + backDx, gy1 + backDy, zBot),
      pt(gx1, gy1, zBot),
      bezelShade.right,
      OUTLINE,
    );
    // Monitor front frame + recessed OLED screen
    quad(
      pt(gx0, gy0, zTop),
      pt(gx1, gy1, zTop),
      pt(gx1, gy1, zBot),
      pt(gx0, gy0, zBot),
      STUDIO_PALETTE.screen.bezel,
      OUTLINE,
    );
    const lerpMon = (u: number, zNorm: number) =>
      pt(
        gx0 + (gx1 - gx0) * u,
        gy0 + (gy1 - gy0) * u,
        zBot + 1 + (zTop - zBot - 2) * zNorm,
      );
    quad(
      lerpMon(0.06, 0.96),
      lerpMon(0.94, 0.96),
      lerpMon(0.94, 0.04),
      lerpMon(0.06, 0.04),
      STUDIO_PALETTE.screen.bg,
    );

    // Animated scrolling code lines or waveform traces
    const scroll = Math.floor((tick + phaseOffset) / 8) % 4;
    const colors = [
      accent,
      STUDIO_PALETTE.screen.cyan,
      STUDIO_PALETTE.screen.amber,
      STUDIO_PALETTE.screen.violet,
    ] as const;

    if (phaseOffset === 0) {
      for (let row = 0; row < 4; row += 1) {
        const zn = 0.78 - row * 0.18;
        const barLen = 0.28 + ((row * 2 + scroll + variant) % 4) * 0.14;
        const col = colors[(row + scroll + variant) % colors.length] ?? accent;
        line(lerpMon(0.14, zn), lerpMon(0.14 + barLen, zn), col, 1);
      }
      if (Math.floor(tick / 10) % 2 === 0) {
        line(lerpMon(0.76, 0.24), lerpMon(0.84, 0.24), STUDIO_PALETTE.cream.bright, 1);
      }
    } else {
      // Right monitor: terminal split + waveform bars
      for (let bar = 0; bar < 5; bar += 1) {
        const u = 0.18 + bar * 0.15;
        const val = 0.22 + ((Math.floor(tick / 4) + bar * 2 + variant) % 4) * 0.16;
        const col = bar % 2 === 0 ? STUDIO_PALETTE.screen.cyan : accent;
        line(lerpMon(u, 0.18), lerpMon(u, 0.18 + val), col, 1);
      }
    }

    // Subtle monitor screen bounce glow on desk surface
    diamond(gx0 + 0.08, gy0 + 0.14, 0.36, 0.18, 13.85, hexWithAlpha(accent, 0.14));
  };

  drawAngledMonitor(0.24, 0.34, 0.92, 0.18, 0);
  drawAngledMonitor(1.02, 0.18, 1.66, 0.38, 3);

  // 5. Desk lamp on front-left corner (in front of left monitor)
  cylinder(0.26, 0.62, 0.09, 0.09, 13.8, 1.2, STUDIO_PALETTE.steel.mid);
  line(pt(0.26, 0.62, 15), pt(0.24, 0.56, 20), STUDIO_PALETTE.brass.mid, 1);
  line(pt(0.24, 0.56, 20), pt(0.36, 0.58, 21.5), STUDIO_PALETTE.brass.glint, 1);
  cylinder(0.36, 0.58, 0.1, 0.1, 19.5, 2.2, STUDIO_PALETTE.brass.light, { outline: OUTLINE });
  diamond(0.26, 0.52, 0.24, 0.18, 13.8, hexWithAlpha('#ffd382', 0.15));

  // 6. Ceramic mug with steam on return wing
  cylinder(1.56, 0.88, 0.08, 0.08, 13.8, 2.6, mugHex, {
    topHex: STUDIO_PALETTE.coffee.roast,
    outline: OUTLINE,
  });
  if (Math.floor(tick / 8) % 2 === 0) {
    const sy = (tick % 4) * 0.4;
    line(
      pt(1.56, 0.88, 17 + sy),
      pt(1.58, 0.86, 18.2 + sy),
      hexWithAlpha(STUDIO_PALETTE.cream.bright, 0.62),
      1,
    );
  }

  // 7. Ergonomic swivel chair base: 5-star chrome casters, pedestal & seat cushion (behind/under seated avatar)
  line(pt(0.7, 1.22, 0.8), pt(1.12, 1.54, 0.8), STUDIO_PALETTE.steel.light, 1);
  line(pt(1.12, 1.22, 0.8), pt(0.7, 1.54, 0.8), STUDIO_PALETTE.steel.shadow, 1);
  box(0.84, 1.32, 0.8, 0.14, 0.14, 0.9, steelLeg);
  cylinder(0.91, 1.38, 0.06, 0.06, 1.5, 3.6, STUDIO_PALETTE.steel.mid, { outline: OUTLINE });
  box(0.64, 1.12, 5, 0.54, 0.52, 2.2, chairFabric);
  line(pt(0.68, 1.6, 7.2), pt(1.14, 1.6, 7.2), STUDIO_PALETTE.slate.highlight, 1);
  // Low side armrests tucked beside seat cushion
  box(0.6, 1.18, 7.2, 0.08, 0.36, 1.5, steelLeg);
  box(1.12, 1.18, 7.2, 0.08, 0.36, 1.5, steelLeg);
}

function paintIsoWorkstationDualFront(h: IsoContextHelpers): void {
  const { box, pt, line } = h;
  const steelLeg = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE, rim: false });
  const chairFabric = makeShade('#262d3d', { outline: OUTLINE });

  // Slim ergonomic chair backrest & lower lumbar rim strictly in front of lower torso/legs
  box(0.87, 1.54, 6.2, 0.08, 0.08, 2.2, steelLeg);
  box(0.7, 1.52, 7.8, 0.42, 0.08, 4.2, chairFabric);
  line(pt(0.72, 1.51, 9.2), pt(1.1, 1.51, 9.2), STUDIO_PALETTE.steel.mid, 1);
  line(pt(0.72, 1.53, 12.0), pt(1.1, 1.53, 12.0), STUDIO_PALETTE.steel.highlight, 1);
}

function paintIsoRefrigerator(h: IsoContextHelpers): void {
  const { tick, doorOpen, variant, box, pt, quad, diamond, line, contactAo, leftFaceQuad } = h;
  const bodyShade = makeShade('#323a4a', { outline: OUTLINE });
  const doorShade = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE });
  const bx = 0.1;
  const by = 0.1;
  const bw = 0.8;
  const bd = 0.8;

  contactAo(bx, by, bw, bd, 0.5);

  if (doorOpen) {
    // Back/sides shell box
    box(bx, by, 0, bw, bd, 38, bodyShade);

    // Glowing cyan open interior recessed onto the front-left face (gy = by + bd)
    leftFaceQuad(bx, by, bd, 0.08, 0.72, 3, 35, STUDIO_PALETTE.fridgeGlow.deep, OUTLINE);
    leftFaceQuad(bx, by, bd, 0.12, 0.68, 4, 34, STUDIO_PALETTE.fridgeGlow.mid);
    leftFaceQuad(bx, by, bd, 0.16, 0.64, 30, 34, STUDIO_PALETTE.fridgeGlow.core);

    // 3 illuminated glass shelves + beverages
    for (const sz of [11, 19, 27]) {
      leftFaceQuad(bx, by, bd, 0.12, 0.68, sz, sz + 1.2, STUDIO_PALETTE.fridgeGlow.core);
    }
    // Top shelf soda cans
    leftFaceQuad(bx, by, bd, 0.16, 0.28, 28.2, 32, '#2bb3a3');
    leftFaceQuad(bx, by, bd, 0.32, 0.44, 28.2, 32, '#e07a63');
    leftFaceQuad(bx, by, bd, 0.48, 0.6, 28.2, 31.5, '#f2c66d');
    // Middle shelf milk carton & bento
    leftFaceQuad(bx, by, bd, 0.16, 0.34, 20.2, 25.5, STUDIO_PALETTE.cream.bright);
    leftFaceQuad(bx, by, bd, 0.4, 0.62, 20.2, 24.5, '#a394e8');
    // Bottom crisper & chilled drinks
    leftFaceQuad(bx, by, bd, 0.16, 0.38, 12.2, 16, '#4ba371');
    leftFaceQuad(bx, by, bd, 0.42, 0.64, 12.2, 16, '#6fa8dc');

    // Swung-open isometric door projecting along +gy axis from hinge (bx, by + bd)
    box(bx - 0.04, by + bd, 2, 0.14, 0.68, 34, doorShade);
    // Inner door racks (visible on right face of open door)
    const rackX = bx + 0.1;
    quad(
      pt(rackX, by + bd + 0.08, 24),
      pt(rackX, by + bd + 0.6, 24),
      pt(rackX, by + bd + 0.6, 21),
      pt(rackX, by + bd + 0.08, 21),
      STUDIO_PALETTE.glass.glint,
    );
    quad(
      pt(rackX, by + bd + 0.16, 27),
      pt(rackX, by + bd + 0.3, 27),
      pt(rackX, by + bd + 0.3, 24),
      pt(rackX, by + bd + 0.16, 24),
      '#e0a63e',
    );
    quad(
      pt(rackX, by + bd + 0.1, 14),
      pt(rackX, by + bd + 0.6, 14),
      pt(rackX, by + bd + 0.6, 11),
      pt(rackX, by + bd + 0.1, 11),
      STUDIO_PALETTE.glass.glint,
    );

    // Cool cyan floor light spill diamond
    const pulse = 0.28 + 0.08 * Math.sin(tick * 0.25);
    diamond(
      bx - 0.08,
      by + bd + 0.04,
      0.96,
      0.78,
      0,
      hexWithAlpha(STUDIO_PALETTE.fridgeGlow.light, pulse),
    );
    return;
  }

  // Closed brushed-steel refrigerator chassis
  box(bx, by, 0, bw, bd, 38, bodyShade);
  // Front doors relief on screen-left face
  leftFaceQuad(bx, by, bd, 0.06, 0.74, 15, 36, STUDIO_PALETTE.steel.mid);
  leftFaceQuad(bx, by, bd, 0.06, 0.74, 2, 13.5, STUDIO_PALETTE.slate.light);
  // Door seam
  line(pt(bx + 0.04, by + bd, 14.2), pt(bx + 0.76, by + bd, 14.2), OUTLINE, 1);

  // Brushed chrome vertical handles
  leftFaceQuad(bx, by, bd, 0.64, 0.7, 19, 31, STUDIO_PALETTE.steel.glint);
  leftFaceQuad(bx, by, bd, 0.64, 0.7, 5, 11, STUDIO_PALETTE.steel.glint);

  // Subtle cyan status strip near freezer seam
  const led =
    Math.floor(tick / 16) % 2 === 0
      ? STUDIO_PALETTE.fridgeGlow.light
      : STUDIO_PALETTE.screen.teal;
  leftFaceQuad(bx, by, bd, 0.14, 0.32, 15.5, 16.5, led);

  // Colorful pixel magnets & sticky notes
  const magnets = ['#2bb3a3', '#e07a63', '#e0a63e', '#a394e8'] as const;
  leftFaceQuad(bx, by, bd, 0.16, 0.28, 28, 31.5, STUDIO_PALETTE.cream.bright);
  leftFaceQuad(bx, by, bd, 0.34, 0.42, 30, 32, magnets[variant % magnets.length] ?? '#e07a63');
  leftFaceQuad(bx, by, bd, 0.22, 0.4, 22, 25, '#f2c66d');
  leftFaceQuad(bx, by, bd, 0.46, 0.54, 24, 26, magnets[(variant + 1) % magnets.length] ?? '#2bb3a3');
  leftFaceQuad(bx, by, bd, 0.3, 0.38, 18.5, 20.5, magnets[(variant + 2) % magnets.length] ?? '#a394e8');
}

function paintIsoEspressoMachine(h: IsoContextHelpers): void {
  const { tick, accent, active, box, pt, diamond, line, contactAo, cylinder, leftFaceQuad } = h;
  const walnutCounter = makeShade(STUDIO_PALETTE.walnut.warm, { outline: OUTLINE });
  const steelBody = makeShade(STUDIO_PALETTE.steel.light, { outline: OUTLINE });
  const brassBody = makeShade(STUDIO_PALETTE.brass.light, { outline: OUTLINE });

  contactAo(0.08, 0.08, 0.84, 0.84, 0.44);

  // Café counter cabinet (kickplate + walnut body + top)
  box(0.1, 0.1, 0, 0.8, 0.8, 2.5, makeShade(STUDIO_PALETTE.slate.deep, { outline: OUTLINE, rim: false }));
  box(0.08, 0.08, 2.5, 0.84, 0.84, 9.5, walnutCounter);
  line(pt(0.12, 0.92, 6.5), pt(0.88, 0.92, 6.5), STUDIO_PALETTE.walnut.deep, 1);

  // Brushed steel + brass espresso machine housing on counter (z = 12..23)
  box(0.16, 0.18, 12, 0.68, 0.56, 10, steelBody);
  box(0.2, 0.22, 20, 0.6, 0.48, 2.2, brassBody);
  // Grouphead recess & brass drip tray
  leftFaceQuad(0.16, 0.18, 0.56, 0.12, 0.56, 13, 18, STUDIO_PALETTE.slate.deep);
  leftFaceQuad(0.16, 0.18, 0.56, 0.26, 0.42, 16.5, 19, STUDIO_PALETTE.steel.shadow);
  // Portafilter handle
  line(pt(0.5, 0.74, 17), pt(0.54, 0.88, 16), STUDIO_PALETTE.walnut.deep, 1);
  // Pressure gauge + pulsing brew LED
  leftFaceQuad(0.16, 0.18, 0.56, 0.12, 0.22, 18.5, 20.5, STUDIO_PALETTE.cream.bright);
  const brewColor = active && tick % 12 < 8 ? '#e07a63' : accent;
  leftFaceQuad(0.16, 0.18, 0.56, 0.5, 0.58, 19, 20.4, brewColor);

  // Fresh ceramic espresso cup under spout
  cylinder(0.46, 0.78, 0.07, 0.07, 12, 2.6, STUDIO_PALETTE.cream.light, {
    topHex: STUDIO_PALETTE.coffee.crema,
    outline: OUTLINE,
  });

  // Stacked ceramic cups on top cup-warmer rail
  cylinder(0.32, 0.4, 0.06, 0.06, 22.2, 2.2, STUDIO_PALETTE.cream.bright, { outline: OUTLINE });
  cylinder(0.52, 0.42, 0.06, 0.06, 22.2, 2.0, '#e0a63e', { outline: OUTLINE });
  cylinder(0.32, 0.4, 0.055, 0.055, 24.4, 1.8, STUDIO_PALETTE.cream.mid, { outline: OUTLINE });

  // Animated rising pixel steam puffs
  if (active) {
    for (let i = 0; i < 2; i += 1) {
      const phase = (Math.floor(tick / 4) + i * 3) % 6;
      const zSteam = 24 + phase * 1.4;
      const sway = (phase % 2 === 0 ? 0.04 : -0.04) + i * 0.14;
      const alpha = 0.78 - phase * 0.1;
      diamond(
        0.42 + sway,
        0.72,
        0.08,
        0.08,
        zSteam,
        hexWithAlpha(STUDIO_PALETTE.cream.bright, Math.max(0.18, alpha)),
      );
    }
  }
}

function paintIsoServerRack(h: IsoContextHelpers): void {
  const { tick, active, variant, box, contactAo, leftFaceQuad, rightFaceQuad, diamond } = h;
  const rackShade = makeShade('#1c2230', { outline: OUTLINE });
  const bx = 0.1;
  const by = 0.1;
  const bw = 0.8;
  const bd = 0.86;

  contactAo(bx, by, bw, bd, 0.54);
  box(bx, by, 0, bw, bd, 40, rackShade);

  // Subtle top telemetry status strip
  diamond(bx + 0.12, by + 0.12, 0.56, 0.14, 40.1, hexWithAlpha(STUDIO_PALETTE.screen.teal, 0.75));
  leftFaceQuad(bx, by, bd, 0.12, 0.68, 37.5, 38.6, STUDIO_PALETTE.screen.teal);

  // Perforated side vent detail on cool-shaded right face
  for (let row = 0; row < 6; row += 1) {
    const zv = 5 + row * 5.4;
    rightFaceQuad(bx, by, bw, 0.16, 0.44, zv, zv + 2.8, STUDIO_PALETTE.shell.dark);
    rightFaceQuad(bx, by, bw, 0.5, 0.74, zv, zv + 2.8, STUDIO_PALETTE.shell.dark);
  }

  // Smoked glass front recessed door on left face
  leftFaceQuad(bx, by, bd, 0.08, 0.72, 3, 36.5, STUDIO_PALETTE.glass.deep, OUTLINE);
  leftFaceQuad(bx, by, bd, 0.1, 0.16, 5, 34.5, hexWithAlpha(STUDIO_PALETTE.glass.glint, 0.22));

  // 4 Server blade bays with blinking teal/green/amber/cyan LEDs
  const ledColors = [
    STUDIO_PALETTE.screen.teal,
    STUDIO_PALETTE.screen.mint,
    STUDIO_PALETTE.screen.amber,
    STUDIO_PALETTE.screen.cyan,
  ] as const;

  for (let bay = 0; bay < 4; bay += 1) {
    const bz = 5 + bay * 7.6;
    leftFaceQuad(bx, by, bd, 0.14, 0.66, bz, bz + 5.6, STUDIO_PALETTE.slate.mid);
    leftFaceQuad(bx, by, bd, 0.18, 0.36, bz + 1.4, bz + 2.6, STUDIO_PALETTE.shell.dark);

    const speed = active ? 3 : 9;
    const phase = Math.floor(tick / speed) + bay + variant;
    const ledA = phase % 3 === 0 ? ledColors[bay % 4] : STUDIO_PALETTE.steel.shadow;
    const ledB = (phase + 1) % 2 === 0 ? ledColors[(bay + 1) % 4] : STUDIO_PALETTE.steel.deep;
    if (ledA) leftFaceQuad(bx, by, bd, 0.44, 0.5, bz + 3.4, bz + 4.4, ledA);
    if (ledB) leftFaceQuad(bx, by, bd, 0.54, 0.6, bz + 3.4, bz + 4.4, ledB);

    const barWidth = 0.06 + (active ? (phase % 3) * 0.05 : 0.04);
    leftFaceQuad(bx, by, bd, 0.42, 0.42 + barWidth, bz + 1.4, bz + 2.4, STUDIO_PALETTE.screen.teal);
  }
}

function paintIsoWhiteboardRelease(h: IsoContextHelpers): void {
  const { variant, box, pt, quad, line, contactAo } = h;
  const steelShade = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE });

  contactAo(0.14, 0.24, 1.72, 0.42, 0.38);

  // Steel A-frame legs & rolling caster bar
  box(0.2, 0.26, 0, 0.1, 0.4, 2, steelShade);
  box(1.7, 0.26, 0, 0.1, 0.4, 2, steelShade);
  box(0.22, 0.38, 2, 0.08, 0.1, 8, steelShade);
  box(1.7, 0.38, 2, 0.08, 0.1, 8, steelShade);
  box(0.24, 0.4, 3.5, 1.52, 0.07, 1.2, steelShade);

  // Angled whiteboard frame (tilted back slightly from gy=0.48 at z=9 to gy=0.36 at z=32)
  const zBot = 9;
  const zTop = 32;
  const gx0 = 0.14;
  const gx1 = 1.86;
  const gyBot = 0.48;
  const gyTop = 0.36;
  const thick = 0.08;

  // Board back & side edges
  quad(
    pt(gx0, gyTop - thick, zTop),
    pt(gx1, gyTop - thick, zTop),
    pt(gx1, gyTop, zTop),
    pt(gx0, gyTop, zTop),
    STUDIO_PALETTE.steel.glint,
    OUTLINE,
  );
  quad(
    pt(gx1, gyTop, zTop),
    pt(gx1, gyTop - thick, zTop),
    pt(gx1, gyBot - thick, zBot),
    pt(gx1, gyBot, zBot),
    STUDIO_PALETTE.steel.shadow,
    OUTLINE,
  );
  // Front aluminum frame
  quad(
    pt(gx0, gyTop, zTop),
    pt(gx1, gyTop, zTop),
    pt(gx1, gyBot, zBot),
    pt(gx0, gyBot, zBot),
    STUDIO_PALETTE.steel.mid,
    OUTLINE,
  );

  // Helper to project normalized (u: 0..1, v: 0..1) onto the tilted board face
  const boardPt = (u: number, v: number): IsoScreenPoint =>
    pt(
      gx0 + 0.06 + (gx1 - gx0 - 0.12) * u,
      gyBot - 0.02 + (gyTop - gyBot) * v,
      zBot + 1.5 + (zTop - zBot - 3) * v,
    );

  // Editorial slate-cream glass whiteboard surface
  quad(boardPt(0, 1), boardPt(1, 1), boardPt(1, 0), boardPt(0, 0), '#dce6ef');

  // Header strip & SemVer progress accent
  quad(boardPt(0.02, 0.96), boardPt(0.98, 0.96), boardPt(0.98, 0.8), boardPt(0.02, 0.8), STUDIO_PALETTE.slate.mid);
  quad(boardPt(0.06, 0.92), boardPt(0.32, 0.92), boardPt(0.32, 0.84), boardPt(0.06, 0.84), STUDIO_PALETTE.screen.teal);
  quad(boardPt(0.62, 0.91), boardPt(0.92, 0.91), boardPt(0.92, 0.85), boardPt(0.62, 0.85), '#e0a63e');

  // 2 swimlane divider lines
  line(boardPt(0.34, 0.76), boardPt(0.34, 0.08), '#9fb0c4', 1);
  line(boardPt(0.67, 0.76), boardPt(0.67, 0.08), '#9fb0c4', 1);

  // Iso-skewed milestone cards & sticky notes
  const cardColors = ['#2bb3a3', '#e0a63e', '#e07a63', '#a394e8', '#6fa8dc'] as const;
  const drawCard = (u0: number, v0: number, u1: number, v1: number, col: string) => {
    quad(boardPt(u0, v1), boardPt(u1, v1), boardPt(u1, v0), boardPt(u0, v0), col);
  };
  drawCard(0.06, 0.56, 0.28, 0.72, cardColors[variant % 5] ?? '#2bb3a3');
  drawCard(0.06, 0.3, 0.26, 0.46, cardColors[(variant + 1) % 5] ?? '#e0a63e');
  drawCard(0.39, 0.56, 0.61, 0.72, cardColors[(variant + 2) % 5] ?? '#e07a63');
  drawCard(0.4, 0.28, 0.56, 0.44, '#f2c66d');
  drawCard(0.72, 0.56, 0.94, 0.72, '#2bb3a3');
  drawCard(0.72, 0.34, 0.94, 0.48, '#6fa8dc');
  drawCard(0.72, 0.14, 0.9, 0.26, '#a394e8');

  // Marker tray + colored markers
  box(0.24, 0.48, 8.2, 1.52, 0.1, 1.2, makeShade(STUDIO_PALETTE.steel.light, { outline: OUTLINE }));
  line(pt(0.4, 0.52, 9.5), pt(0.55, 0.52, 9.5), '#2bb3a3', 1);
  line(pt(0.66, 0.52, 9.5), pt(0.81, 0.52, 9.5), '#e07a63', 1);
}

function paintIsoPlantMonstera(h: IsoContextHelpers): void {
  const { tick, variant, pt, poly, line, contactAo, cylinder } = h;
  const sway = Math.sin((tick + variant * 9) * 0.14) * 0.065;

  contactAo(0.2, 0.2, 0.6, 0.6, 0.42);

  // Terracotta planter cylinder + top collar + dark soil
  cylinder(0.5, 0.5, 0.26, 0.26, 0, 7.5, STUDIO_PALETTE.terracotta.mid, {
    topHex: STUDIO_PALETTE.walnut.deep,
    outline: OUTLINE,
  });
  cylinder(0.5, 0.5, 0.29, 0.29, 6.8, 2.2, STUDIO_PALETTE.terracotta.light, {
    topHex: STUDIO_PALETTE.walnut.deep,
    outline: OUTLINE,
  });

  // Stems
  line(pt(0.5, 0.5, 8.5), pt(0.28 + sway, 0.58, 16), STUDIO_PALETTE.foliage.shadow, 1);
  line(pt(0.5, 0.5, 8.5), pt(0.72 + sway, 0.38, 18), STUDIO_PALETTE.foliage.shadow, 1);
  line(pt(0.5, 0.5, 8.5), pt(0.48 + sway, 0.3, 22), STUDIO_PALETTE.foliage.mid, 1);

  // Layered split monstera leaves (3D diamond fronds with sunlit highlight + fenestration tick)
  const drawLeaf = (
    cx: number,
    cy: number,
    z: number,
    rx: number,
    ry: number,
    tiltZ: number,
    color: string,
    vein: string,
  ) => {
    const pts = [
      pt(cx - rx, cy, z + tiltZ * 0.4),
      pt(cx, cy - ry, z + tiltZ),
      pt(cx + rx, cy, z + tiltZ * 0.2),
      pt(cx, cy + ry, z - tiltZ * 0.5),
    ] as const;
    poly(pts, color, STUDIO_PALETTE.foliage.deep);
    line(pts[0], pts[2], vein, 1);
  };

  drawLeaf(0.32 + sway, 0.68, 13.5, 0.24, 0.16, 2, STUDIO_PALETTE.foliage.shadow, STUDIO_PALETTE.foliage.mid);
  drawLeaf(0.72 + sway, 0.62, 14.5, 0.24, 0.18, 2, STUDIO_PALETTE.foliage.mid, STUDIO_PALETTE.foliage.light);
  drawLeaf(0.26 + sway, 0.42, 17, 0.26, 0.2, 2.5, STUDIO_PALETTE.foliage.mid, STUDIO_PALETTE.foliage.highlight);
  drawLeaf(0.74 + sway, 0.36, 18.5, 0.26, 0.2, 2.5, STUDIO_PALETTE.foliage.light, STUDIO_PALETTE.foliage.highlight);
  drawLeaf(0.48 + sway, 0.32, 22, 0.28, 0.2, 2.2, STUDIO_PALETTE.foliage.light, STUDIO_PALETTE.foliage.highlight);
  drawLeaf(0.54 + sway, 0.54, 19.5, 0.22, 0.16, 1.8, STUDIO_PALETTE.foliage.highlight, '#b5ebbc');
}

function paintIsoPlantFiddle(h: IsoContextHelpers): void {
  const { tick, variant, pt, poly, line, contactAo, cylinder } = h;
  const sway = Math.sin((tick + variant * 7) * 0.12) * 0.065;

  contactAo(0.22, 0.22, 0.56, 0.56, 0.42);

  // Brass tripod legs
  for (const [lx, ly] of [
    [0.34, 0.64],
    [0.64, 0.34],
    [0.64, 0.66],
  ] as const) {
    line(pt(lx, ly, 0), pt(lx, ly, 3), STUDIO_PALETTE.brass.mid, 1);
  }

  // Fluted cream ceramic pot
  cylinder(0.5, 0.5, 0.24, 0.24, 2.5, 7.5, STUDIO_PALETTE.cream.mid, {
    topHex: STUDIO_PALETTE.walnut.deep,
    outline: OUTLINE,
  });

  // Sculptural woody trunk
  line(pt(0.5, 0.5, 9), pt(0.48 + sway * 0.5, 0.48, 22), STUDIO_PALETTE.walnut.warm, 2);

  // Broad sculptural fiddle leaves arranged at ascending elevations
  const drawFiddleLeaf = (
    cx: number,
    cy: number,
    z: number,
    rx: number,
    ry: number,
    col: string,
    hi: string,
  ) => {
    const pts = [
      pt(cx - rx, cy - ry * 0.2, z + 1),
      pt(cx + rx * 0.2, cy - ry, z + 2),
      pt(cx + rx, cy + ry * 0.2, z),
      pt(cx - rx * 0.2, cy + ry, z - 1),
    ] as const;
    poly(pts, col, STUDIO_PALETTE.foliage.deep);
    line(pt(cx - rx * 0.6, cy, z + 0.5), pt(cx + rx * 0.6, cy, z + 0.5), hi, 1);
  };

  drawFiddleLeaf(0.3 + sway, 0.62, 16, 0.22, 0.18, STUDIO_PALETTE.foliage.shadow, STUDIO_PALETTE.foliage.mid);
  drawFiddleLeaf(0.7 + sway, 0.56, 18, 0.24, 0.18, STUDIO_PALETTE.foliage.mid, STUDIO_PALETTE.foliage.light);
  drawFiddleLeaf(0.32 + sway, 0.36, 22, 0.24, 0.2, STUDIO_PALETTE.foliage.light, STUDIO_PALETTE.foliage.highlight);
  drawFiddleLeaf(0.68 + sway, 0.34, 24, 0.22, 0.18, STUDIO_PALETTE.foliage.mid, STUDIO_PALETTE.foliage.highlight);
  drawFiddleLeaf(0.48 + sway, 0.44, 26.5, 0.24, 0.18, STUDIO_PALETTE.foliage.light, '#b5ebbc');
}

function paintIsoWaterCooler(h: IsoContextHelpers): void {
  const { tick, box, diamond, contactAo, cylinder, leftFaceQuad, rightFaceQuad } = h;
  const bodyShade = makeShade(STUDIO_PALETTE.cream.mid, { outline: OUTLINE });

  contactAo(0.2, 0.2, 0.6, 0.6, 0.42);

  // 3-plane dispenser body
  box(0.22, 0.22, 0, 0.56, 0.56, 18, bodyShade);
  // Recessed tap niche & cold/hot spigots
  leftFaceQuad(0.22, 0.22, 0.56, 0.12, 0.44, 8, 14, STUDIO_PALETTE.slate.deep);
  leftFaceQuad(0.22, 0.22, 0.56, 0.18, 0.24, 12.2, 13.5, STUDIO_PALETTE.glass.glint);
  leftFaceQuad(0.22, 0.22, 0.56, 0.32, 0.38, 12.2, 13.5, '#e07a63');
  // Side cup holder on right face
  rightFaceQuad(0.22, 0.22, 0.56, 0.18, 0.34, 9, 15, STUDIO_PALETTE.steel.mid, OUTLINE);
  rightFaceQuad(0.22, 0.22, 0.56, 0.21, 0.31, 14.5, 16, STUDIO_PALETTE.cream.bright);

  // Translucent glowing cyan water jug cylinder (z = 18..29)
  cylinder(0.5, 0.5, 0.22, 0.22, 18, 9.5, STUDIO_PALETTE.fridgeGlow.mid, {
    topHex: STUDIO_PALETTE.fridgeGlow.light,
    outline: STUDIO_PALETTE.glass.edge,
  });
  cylinder(0.5, 0.5, 0.12, 0.12, 27.5, 2.2, STUDIO_PALETTE.glass.glint, {
    topHex: STUDIO_PALETTE.glass.specular,
    outline: STUDIO_PALETTE.glass.edge,
  });

  // Animated rising pixel bubbles inside the jug
  const bubbleStep = (tick % 16) / 16;
  const bz1 = 19.5 + bubbleStep * 7.5;
  const bz2 = 19.5 + ((bubbleStep + 0.5) % 1) * 7.5;
  diamond(0.4, 0.62, 0.08, 0.08, bz1, STUDIO_PALETTE.fridgeGlow.core);
  diamond(0.56, 0.54, 0.06, 0.06, bz2, STUDIO_PALETTE.cream.bright);
}

function getLoungeCouchScheme(variant: number) {
  const schemes = [
    { fabric: '#345751', pillowA: '#e0a63e', pillowB: '#e07a63' },
    { fabric: '#59363f', pillowA: '#6fa8dc', pillowB: '#f2c66d' },
    { fabric: '#384059', pillowA: '#2bb3a3', pillowB: '#e0a63e' },
  ] as const;
  return schemes[variant % schemes.length] ?? schemes[0];
}

function paintIsoLoungeCouchBack(h: IsoContextHelpers): void {
  const { variant, box, pt, quad, contactAo } = h;
  const scheme = getLoungeCouchScheme(variant);
  const fabricShade = makeShade(scheme.fabric, { outline: OUTLINE });
  const cushionShade = makeShade(mixHexColors(scheme.fabric, '#ffffff', 0.14), { outline: OUTLINE });
  const walnutShade = makeShade(STUDIO_PALETTE.walnut.warm, { outline: OUTLINE });

  contactAo(0.08, 0.14, 1.84, 0.78, 0.44);

  // Tapered walnut legs & plinth rail
  box(0.14, 0.2, 0, 0.1, 0.1, 3, walnutShade);
  box(1.76, 0.2, 0, 0.1, 0.1, 3, walnutShade);
  box(0.14, 0.8, 0, 0.1, 0.1, 3, walnutShade);
  box(1.76, 0.8, 0, 0.1, 0.1, 3, walnutShade);
  box(0.08, 0.14, 3, 1.84, 0.78, 2, walnutShade);

  // Plush backrest
  box(0.08, 0.14, 5, 1.84, 0.24, 13.5, fabricShade);
  // Dual plush seat cushions
  box(0.28, 0.38, 5, 0.72, 0.52, 4.5, cushionShade);
  box(1.0, 0.38, 5, 0.72, 0.52, 4.5, cushionShade);
  // Left armrest (behind seated right-cushion pose)
  box(0.08, 0.36, 5, 0.22, 0.56, 7.5, fabricShade);

  // Throw pillows tucked into corners
  const pillowAShade = makeShade(scheme.pillowA, { outline: OUTLINE });
  const pillowBShade = makeShade(scheme.pillowB, { outline: OUTLINE });
  box(0.32, 0.4, 9.5, 0.28, 0.16, 4.2, pillowAShade);
  box(1.4, 0.4, 9.5, 0.28, 0.16, 4.2, pillowBShade);

  // Folded cream knit throw blanket draped across center-left seat
  quad(
    pt(0.72, 0.38, 9.6),
    pt(1.06, 0.38, 9.6),
    pt(1.06, 0.9, 9.6),
    pt(0.72, 0.9, 9.6),
    STUDIO_PALETTE.cream.light,
    OUTLINE,
  );
  quad(
    pt(0.72, 0.9, 9.6),
    pt(1.06, 0.9, 9.6),
    pt(1.06, 0.9, 5.5),
    pt(0.72, 0.9, 5.5),
    STUDIO_PALETTE.cream.mid,
    OUTLINE,
  );
}

function paintIsoLoungeCouchFront(h: IsoContextHelpers): void {
  const { variant, box } = h;
  const scheme = getLoungeCouchScheme(variant);
  const fabricShade = makeShade(scheme.fabric, { outline: OUTLINE });

  // Front-right armrest sits cleanly beside/in front of seated sofa guest
  box(1.7, 0.36, 5, 0.22, 0.56, 7.5, fabricShade);
}

function paintIsoBookshelf(h: IsoContextHelpers): void {
  const { variant, box, contactAo, leftFaceQuad } = h;
  const oakShade = makeShade(STUDIO_PALETTE.oak.warm, { outline: OUTLINE });
  const bx = 0.08;
  const by = 0.14;
  const bw = 1.84;
  const bd = 0.62;

  contactAo(bx, by, bw, bd, 0.46);
  box(bx, by, 0, bw, bd, 34, oakShade);

  const bookColors = ['#2bb3a3', '#e07a63', '#e0a63e', '#a394e8', '#6fa8dc', '#ebe2d3'] as const;

  // 3 recessed shelf bays along front-left face
  for (const bz of [4, 13, 22]) {
    leftFaceQuad(bx, by, bd, 0.1, 1.74, bz, bz + 7.5, STUDIO_PALETTE.oak.deep, OUTLINE);
    leftFaceQuad(bx, by, bd, 0.08, 1.76, bz - 1.1, bz, STUDIO_PALETTE.oak.glint);
  }

  // Row 1 (top bay z=22): colorful books + mini brass trophy
  for (let b = 0; b < 6; b += 1) {
    const col = bookColors[(b + variant) % bookColors.length] ?? '#2bb3a3';
    const bh = 4.6 + (b % 2) * 1.4;
    leftFaceQuad(bx, by, bd, 0.16 + b * 0.14, 0.28 + b * 0.14, 22, 22 + bh, col);
  }
  // Mini brass trophy
  leftFaceQuad(bx, by, bd, 1.38, 1.54, 24, 26.5, STUDIO_PALETTE.brass.glint);
  leftFaceQuad(bx, by, bd, 1.43, 1.49, 22, 24, STUDIO_PALETTE.brass.mid);

  // Row 2 (middle bay z=13): vinyl album sleeve + books
  leftFaceQuad(bx, by, bd, 0.18, 0.56, 13, 19, '#e07a63');
  leftFaceQuad(bx, by, bd, 0.28, 0.46, 14.5, 17.5, STUDIO_PALETTE.slate.deep);
  for (let b = 0; b < 5; b += 1) {
    const col = bookColors[(b + 2 + variant) % bookColors.length] ?? '#e0a63e';
    leftFaceQuad(bx, by, bd, 0.72 + b * 0.16, 0.86 + b * 0.16, 13, 18.6, col);
  }

  // Row 3 (bottom bay z=4): books + trailing succulent
  for (let b = 0; b < 6; b += 1) {
    const col = bookColors[(b + 3 + variant) % bookColors.length] ?? '#a394e8';
    leftFaceQuad(bx, by, bd, 0.16 + b * 0.16, 0.3 + b * 0.16, 4, 9.6, col);
  }
  leftFaceQuad(bx, by, bd, 1.4, 1.6, 4, 6.2, STUDIO_PALETTE.terracotta.mid);
  leftFaceQuad(bx, by, bd, 1.38, 1.62, 6.2, 8.2, STUDIO_PALETTE.foliage.light);
}

function paintIsoSnackShelf(h: IsoContextHelpers): void {
  const { variant, box, contactAo, cylinder } = h;
  const steelFrame = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE });
  const oakShelf = makeShade(STUDIO_PALETTE.oak.highlight, { outline: OUTLINE });

  contactAo(0.1, 0.16, 1.8, 0.62, 0.42);

  // Back corner posts
  box(0.1, 0.16, 0, 0.1, 0.1, 30, steelFrame);
  box(1.8, 0.16, 0, 0.1, 0.1, 30, steelFrame);

  // Bottom shelf (z = 4..5.6) + coffee bean bags & cold brew bottles
  box(0.1, 0.16, 4, 1.8, 0.62, 1.6, oakShelf);
  box(0.28, 0.28, 5.6, 0.28, 0.24, 5.5, makeShade(STUDIO_PALETTE.walnut.warm, { outline: OUTLINE }));
  cylinder(0.95, 0.46, 0.08, 0.08, 5.6, 5, '#6fa8dc', { outline: OUTLINE });
  cylinder(1.38, 0.46, 0.08, 0.08, 5.6, 5, '#2bb3a3', { outline: OUTLINE });

  // Middle shelf (z = 13..14.6) + colorful snack boxes & bags
  box(0.1, 0.16, 13, 1.8, 0.62, 1.6, oakShelf);
  const snackCols = ['#2bb3a3', '#a394e8', '#e07a63', '#e0a63e'] as const;
  for (let i = 0; i < 4; i += 1) {
    const col = snackCols[(i + variant) % snackCols.length] ?? '#2bb3a3';
    box(0.24 + i * 0.38, 0.28, 14.6, 0.26, 0.26, 5.2, makeShade(col, { outline: OUTLINE }));
  }

  // Top shelf (z = 22..23.6) + glass cookie jar, ramen cup, snack tin
  box(0.1, 0.16, 22, 1.8, 0.62, 1.6, oakShelf);
  cylinder(0.38, 0.44, 0.1, 0.1, 23.6, 4.8, STUDIO_PALETTE.glass.glint, {
    topHex: STUDIO_PALETTE.cream.bright,
    outline: STUDIO_PALETTE.glass.edge,
  });
  cylinder(0.86, 0.44, 0.11, 0.11, 23.6, 4, '#e07a63', {
    topHex: STUDIO_PALETTE.cream.bright,
    outline: OUTLINE,
  });
  box(1.26, 0.28, 23.6, 0.34, 0.26, 4.4, makeShade('#f2c66d', { outline: OUTLINE }));

  // Front corner posts (drawn after shelves & goods)
  box(0.1, 0.68, 0, 0.1, 0.1, 30, steelFrame);
  box(1.8, 0.68, 0, 0.1, 0.1, 30, steelFrame);
}

function paintIsoPendantLamp(h: IsoContextHelpers): void {
  const { tick, accent, pt, line, diamond, cylinder } = h;
  const pulse = Math.floor(tick / 8) % 2 === 0;
  const glowColor = accent === STUDIO_PALETTE.screen.teal ? '#ffd685' : accent;

  // Suspension cord descending from ceiling height z=46 to shade z=33
  line(pt(0.5, 0.5, 33), pt(0.5, 0.5, 46), STUDIO_PALETTE.steel.shadow, 2);
  line(pt(0.48, 0.5, 33), pt(0.48, 0.5, 46), STUDIO_PALETTE.steel.light, 1);

  // Brass neck + spun matte slate dome shade
  cylinder(0.5, 0.5, 0.22, 0.22, 26, 4.5, STUDIO_PALETTE.slate.mid, {
    topHex: STUDIO_PALETTE.steel.highlight,
    outline: OUTLINE,
  });
  cylinder(0.5, 0.5, 0.1, 0.1, 30.5, 2.8, STUDIO_PALETTE.brass.light, { outline: OUTLINE });

  // Glowing warm filament bulb peeking crisply from the brass-rimmed shade mouth
  diamond(0.44, 0.44, 0.12, 0.12, 25.4, pulse ? '#fff8db' : glowColor);
}

function paintIsoQaOscilloscope(h: IsoContextHelpers): void {
  const { tick, box, pt, line, contactAo, leftFaceQuad } = h;
  const benchShade = makeShade(STUDIO_PALETTE.slate.mid, { outline: OUTLINE });
  const steelLeg = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE, rim: false });
  const scopeShade = makeShade(STUDIO_PALETTE.steel.light, { outline: OUTLINE });

  contactAo(0.08, 0.14, 1.84, 0.74, 0.46);

  // Steel bench legs & benchtop
  box(0.14, 0.2, 0, 0.1, 0.1, 10, steelLeg);
  box(1.74, 0.2, 0, 0.1, 0.1, 10, steelLeg);
  box(0.14, 0.74, 0, 0.1, 0.1, 10, steelLeg);
  box(1.74, 0.74, 0, 0.1, 0.1, 10, steelLeg);
  box(0.08, 0.14, 10, 1.84, 0.74, 2.5, benchShade);

  // CRT/OLED Oscilloscope body on left side (z = 12.5..25.5)
  box(0.18, 0.22, 12.5, 0.94, 0.52, 13, scopeShade);
  // Dark recessed CRT screen on front-left face (gy = 0.74)
  leftFaceQuad(0.18, 0.22, 0.52, 0.08, 0.62, 14.5, 23.5, '#061914', OUTLINE);

  // Animated dual-trace glowing green waveform across the isometric screen plane
  const planeY = 0.74;
  for (let i = 0; i < 8; i += 1) {
    const u0 = 0.28 + (i / 8) * 0.48;
    const u1 = 0.28 + ((i + 1) / 8) * 0.48;
    const z0 = 19 + Math.sin((i + tick * 0.45) * 0.9) * 2.4;
    const z1 = 19 + Math.sin((i + 1 + tick * 0.45) * 0.9) * 2.4;
    line(pt(u0, planeY, z0), pt(u1, planeY, z1), '#5effa8', 1);
  }
  if (Math.floor(tick / 4) % 2 === 0) {
    line(pt(0.28, planeY, 16.5), pt(0.76, planeY, 16.5), '#e0a63e', 1);
  }

  // Rotary dials + BNC probe cable
  leftFaceQuad(0.18, 0.22, 0.52, 0.7, 0.82, 20, 22, STUDIO_PALETTE.steel.glint);
  leftFaceQuad(0.18, 0.22, 0.52, 0.7, 0.82, 16.5, 18.5, '#e0a63e');
  line(pt(0.92, 0.76, 15.5), pt(1.18, 0.64, 12.8), '#2bb3a3', 1);

  // Bug triage checklist board on right half of bench (z = 12.5..24)
  box(1.26, 0.26, 12.5, 0.54, 0.24, 11.5, makeShade(STUDIO_PALETTE.slate.light, { outline: OUTLINE }));
  leftFaceQuad(1.26, 0.26, 0.24, 0.08, 0.46, 14, 22.5, '#dbe5ee');
  leftFaceQuad(1.26, 0.26, 0.24, 0.12, 0.36, 20.4, 21.6, '#2bb3a3');
  leftFaceQuad(1.26, 0.26, 0.24, 0.12, 0.32, 18, 19.2, '#e0a63e');
  leftFaceQuad(1.26, 0.26, 0.24, 0.12, 0.4, 15.6, 16.8, '#e07a63');
}

function paintIsoArtEasel(h: IsoContextHelpers): void {
  const { tick, variant, box, pt, quad, line, contactAo } = h;
  const wood = STUDIO_PALETTE.walnut;
  const shelfShade = makeShade(wood.highlight, { outline: OUTLINE });

  contactAo(0.14, 0.18, 0.72, 0.92, 0.4);

  // Back strut + lower front A-frame wooden legs + top apex (behind canvas)
  line(pt(0.5, 0.22, 0), pt(0.5, 0.62, 29), wood.shadow, 2);
  line(pt(0.2, 0.96, 0), pt(0.32, 0.82, 11.5), wood.warm, 2);
  line(pt(0.8, 0.96, 0), pt(0.68, 0.82, 11.5), wood.mid, 2);
  line(pt(0.42, 0.62, 28), pt(0.5, 0.56, 31), wood.warm, 2);
  line(pt(0.58, 0.62, 28), pt(0.5, 0.56, 31), wood.mid, 2);

  // Horizontal canvas support tray
  box(0.12, 0.64, 10, 0.76, 0.22, 2, shelfShade);

  // Tilted digital drawing display / canvas
  const zBot = 12;
  const zTop = 28.5;
  const gx0 = 0.1;
  const gx1 = 0.9;
  const gyBot = 0.74;
  const gyTop = 0.58;
  const thick = 0.07;

  quad(
    pt(gx0, gyTop - thick, zTop),
    pt(gx1, gyTop - thick, zTop),
    pt(gx1, gyTop, zTop),
    pt(gx0, gyTop, zTop),
    STUDIO_PALETTE.steel.highlight,
    OUTLINE,
  );
  quad(
    pt(gx1, gyTop, zTop),
    pt(gx1, gyTop - thick, zTop),
    pt(gx1, gyBot - thick, zBot),
    pt(gx1, gyBot, zBot),
    STUDIO_PALETTE.steel.shadow,
    OUTLINE,
  );
  quad(
    pt(gx0, gyTop, zTop),
    pt(gx1, gyTop, zTop),
    pt(gx1, gyBot, zBot),
    pt(gx0, gyBot, zBot),
    STUDIO_PALETTE.slate.mid,
    OUTLINE,
  );

  const canvasPt = (u: number, v: number): IsoScreenPoint =>
    pt(
      gx0 + 0.07 + (gx1 - gx0 - 0.14) * u,
      gyBot - 0.01 + (gyTop - gyBot) * v,
      zBot + 1.5 + (zTop - zBot - 3) * v,
    );

  // Vibrant layered sunset artwork inside isometric tilted canvas
  quad(canvasPt(0, 1), canvasPt(1, 1), canvasPt(1, 0.72), canvasPt(0, 0.72), '#3b285c');
  quad(canvasPt(0, 0.72), canvasPt(1, 0.72), canvasPt(1, 0.44), canvasPt(0, 0.44), '#c45162');
  quad(canvasPt(0, 0.44), canvasPt(1, 0.44), canvasPt(1, 0.2), canvasPt(0, 0.2), '#f2a154');
  quad(canvasPt(0, 0.2), canvasPt(1, 0.2), canvasPt(1, 0), canvasPt(0, 0), '#1c2438');

  // Animated stylus glint sweeping across canvas
  const uStylus = 0.18 + ((Math.floor(tick / 6) + variant) % 7) * 0.1;
  line(canvasPt(uStylus, 0.3), canvasPt(uStylus, 0.65), STUDIO_PALETTE.cream.bright, 1);

  // Color swatch tray on lower easel ledge
  box(0.2, 0.7, 12, 0.36, 0.12, 0.8, makeShade(STUDIO_PALETTE.cream.light, { outline: OUTLINE }));
}

function paintIsoSoundTurntable(h: IsoContextHelpers): void {
  const { tick, box, pt, quad, diamond, line, contactAo, cylinder, leftFaceQuad } = h;
  const walnutDeck = makeShade(STUDIO_PALETTE.walnut.mid, { outline: OUTLINE });
  const steelLeg = makeShade(STUDIO_PALETTE.steel.mid, { outline: OUTLINE, rim: false });

  contactAo(0.08, 0.14, 1.84, 0.76, 0.46);

  // Steel console legs & walnut studio synth desk
  box(0.14, 0.2, 0, 0.1, 0.1, 10, steelLeg);
  box(1.74, 0.2, 0, 0.1, 0.1, 10, steelLeg);
  box(0.14, 0.74, 0, 0.1, 0.1, 10, steelLeg);
  box(1.74, 0.74, 0, 0.1, 0.1, 10, steelLeg);
  box(0.08, 0.14, 10, 1.84, 0.74, 3.2, walnutDeck);

  // Turntable deck base on left half (z = 13.2..15.2)
  box(0.18, 0.22, 13.2, 0.86, 0.58, 2, makeShade(STUDIO_PALETTE.slate.light, { outline: OUTLINE }));

  // Spinning isometric vinyl LP platter (z = 15.2..16.2)
  cylinder(0.56, 0.5, 0.26, 0.22, 15.2, 0.9, STUDIO_PALETTE.shell.dark, {
    topHex: '#151822',
    outline: OUTLINE,
  });
  diamond(0.49, 0.44, 0.14, 0.12, 16.2, '#a394e8');

  // Rotating specular glint around vinyl groove
  const spinAngle = ((Math.floor(tick / 3) % 8) / 8) * Math.PI * 2;
  const glintGx = 0.56 + Math.cos(spinAngle) * 0.17;
  const glintGy = 0.5 + Math.sin(spinAngle) * 0.14;
  diamond(glintGx - 0.03, glintGy - 0.03, 0.07, 0.06, 16.25, STUDIO_PALETTE.steel.glint);

  // Tonearm resting onto vinyl
  line(pt(0.92, 0.3, 16.8), pt(0.72, 0.56, 16.4), STUDIO_PALETTE.steel.glint, 1);

  // Right half: angled EQ LED spectrum console (z = 13.2..23)
  box(1.16, 0.24, 13.2, 0.68, 0.46, 9.5, makeShade(STUDIO_PALETTE.slate.mid, { outline: OUTLINE }));
  leftFaceQuad(1.16, 0.24, 0.46, 0.08, 0.6, 15, 21.5, STUDIO_PALETTE.screen.bg, OUTLINE);

  // 4 animated violet/teal/amber EQ LED bars
  for (let band = 0; band < 4; band += 1) {
    const level = 1.6 + ((Math.floor(tick / 4) + band * 2) % 5) * 0.9;
    const col = band % 2 === 0 ? '#a394e8' : band === 3 ? '#e0a63e' : '#2bb3a3';
    const u0 = 0.12 + band * 0.12;
    leftFaceQuad(1.16, 0.24, 0.46, u0, u0 + 0.08, 15.4, 15.4 + level, col);
  }

  // Tactile mixer faders on front-right edge
  quad(
    pt(1.22, 0.72, 13.3),
    pt(1.78, 0.72, 13.3),
    pt(1.78, 0.84, 13.3),
    pt(1.22, 0.84, 13.3),
    STUDIO_PALETTE.steel.shadow,
  );
}

/**
 * Renders the back depth slice of an isometric prop (desk surface, monitors,
 * chair base & seat cushion for `workstation_dual`; backrest & cushions for
 * `lounge_couch`; complete geometry for all monolithic props).
 */
export function renderIsoPropBack(
  ctx: IsoCanvasContext,
  propType: StudioPropType,
  gx: number,
  gy: number,
  originX: number,
  originY: number,
  frameTick = 0,
  options: IsoPropRenderOptions = {},
): void {
  if (options.drawShadow) {
    renderIsoPropShadow(
      ctx,
      { propType, gx, gy, doorOpen: options.doorOpen },
      originX,
      originY,
      options.lighting,
      { scale: options.scale, bounds: options.bounds },
    );
  }

  const h = createHelpers(ctx, gx, gy, originX, originY, frameTick, options);

  switch (propType) {
    case 'workstation_dual':
      paintIsoWorkstationDualBack(h);
      return;
    case 'refrigerator':
      paintIsoRefrigerator(h);
      return;
    case 'espresso_machine':
      paintIsoEspressoMachine(h);
      return;
    case 'server_rack':
      paintIsoServerRack(h);
      return;
    case 'whiteboard_release':
      paintIsoWhiteboardRelease(h);
      return;
    case 'plant_monstera':
      paintIsoPlantMonstera(h);
      return;
    case 'plant_fiddle':
      paintIsoPlantFiddle(h);
      return;
    case 'water_cooler':
      paintIsoWaterCooler(h);
      return;
    case 'lounge_couch':
      paintIsoLoungeCouchBack(h);
      return;
    case 'bookshelf':
      paintIsoBookshelf(h);
      return;
    case 'snack_shelf':
      paintIsoSnackShelf(h);
      return;
    case 'pendant_lamp':
      paintIsoPendantLamp(h);
      return;
    case 'qa_oscilloscope':
      paintIsoQaOscilloscope(h);
      return;
    case 'art_easel':
      paintIsoArtEasel(h);
      return;
    case 'sound_turntable':
      paintIsoSoundTurntable(h);
      return;
  }
}

/**
 * Renders only the front occluding slice of split seating props (the slim
 * ergonomic chair backrest & lower lumbar rim for `workstation_dual`, or the
 * front-right armrest for `lounge_couch`) strictly after seated avatars.
 */
export function renderIsoPropFront(
  ctx: IsoCanvasContext,
  propType: StudioPropType,
  gx: number,
  gy: number,
  originX: number,
  originY: number,
  frameTick = 0,
  options: IsoPropRenderOptions = {},
): void {
  if (propType !== 'workstation_dual' && propType !== 'lounge_couch') {
    return;
  }
  const h = createHelpers(ctx, gx, gy, originX, originY, frameTick, options);
  if (propType === 'workstation_dual') {
    paintIsoWorkstationDualFront(h);
    return;
  }
  paintIsoLoungeCouchFront(h);
}

/**
 * Renders any of the 15 Bureauhaus Studio props in true 3-plane 2:1 isometric
 * geometry with warm top highlight, lit left plane, cool-indigo shaded right
 * plane, 1px specular rim, and animated multi-frame details.
 */
export function renderIsoProp(
  ctx: IsoCanvasContext,
  propType: StudioPropType,
  gx: number,
  gy: number,
  originX: number,
  originY: number,
  frameTick = 0,
  options: IsoPropRenderOptions = {},
): void {
  renderIsoPropBack(ctx, propType, gx, gy, originX, originY, frameTick, options);
  renderIsoPropFront(ctx, propType, gx, gy, originX, originY, frameTick, {
    ...options,
    drawShadow: false,
  });
}
