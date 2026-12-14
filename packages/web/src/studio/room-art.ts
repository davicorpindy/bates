/**
 * Dynamic hi-bit architectural rooms, panoramic skyline windows, textured floor
 * tiles, glass partitions, neon department signs, and multi-source pixel lighting.
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

import type { RoomZone } from '@bureauhaus/core';
import {
  STUDIO_PALETTE,
  type StudioDepartmentId,
  type TimeOfDayLighting,
  drawPixelRect,
  getDepartmentRamp,
  hexWithAlpha,
  measurePixelTextWidth,
  renderPixelText,
  sampleBayer4x4,
  type PixelBounds,
  type PixelCanvasContext,
} from './palette.js';
import {
  PROP_CATALOG,
  type PropRenderOptions,
  type PropType,
  renderProp,
} from './props-catalog.js';

export const STUDIO_TILE_SIZE = 16;

export const STUDIO_FLOOR_STYLES = [
  'warm_oak_planks',
  'terrazzo_slate',
  'studio_concrete',
  'checker_kitchen',
] as const;

export type StudioFloorStyle = (typeof STUDIO_FLOOR_STYLES)[number];

export interface StudioWindowSpec {
  readonly id: string;
  readonly tileX: number;
  readonly tileY: number;
  readonly widthTiles: number;
  readonly heightTiles: number;
}

export interface StudioRugSpec {
  readonly tileX: number;
  readonly tileY: number;
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly primaryColor: string;
  readonly borderColor: string;
}

export interface StudioLightSource {
  readonly id: string;
  readonly kind: 'pendant' | 'monitor' | 'fridge' | 'neon';
  readonly tileX: number;
  readonly tileY: number;
  readonly radiusPx: number;
  readonly color: string;
}

export interface StudioRoomSuite {
  readonly id: string;
  readonly departmentId: StudioDepartmentId;
  readonly label: string;
  readonly zone: RoomZone;
  readonly floorStyle: StudioFloorStyle;
  readonly secondaryFloorSplit?: {
    readonly splitTileX: number;
    readonly style: StudioFloorStyle;
  } | undefined;
  readonly wallHeightTiles: number;
  readonly hasAcousticSlats: boolean;
  readonly glassPartitionRow?: {
    readonly tileY: number;
    readonly doorStartTileX: number;
    readonly doorWidthTiles: number;
  } | undefined;
  readonly wallDoorGap?: {
    readonly startTileX: number;
    readonly widthTiles: number;
  } | undefined;
  readonly windows: readonly StudioWindowSpec[];
  readonly neonSign?: {
    readonly tileX: number;
    readonly pixelOffsetY: number;
    readonly text: string;
    readonly color: string;
  } | undefined;
  readonly rug?: StudioRugSpec | undefined;
  readonly lightSources: readonly StudioLightSource[];
}

export interface StudioPropPlacement {
  readonly id: string;
  readonly propType: PropType;
  readonly tileX: number;
  readonly tileY: number;
  readonly roomId: string;
  readonly interactive: boolean;
  readonly options?: Omit<PropRenderOptions, 'bounds'> | undefined;
}

export interface StudioLayout {
  readonly id: string;
  readonly name: string;
  readonly tileSize: number;
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly corridorZone: RoomZone;
  readonly rooms: readonly StudioRoomSuite[];
  readonly props: readonly StudioPropPlacement[];
}

export interface StudioRenderOptions {
  readonly originX?: number | undefined;
  readonly originY?: number | undefined;
  readonly scale?: number | undefined;
  readonly activePropIds?: ReadonlySet<string> | undefined;
  readonly openFridgeIds?: ReadonlySet<string> | undefined;
}

export function createDefaultStudioLayout(): StudioLayout {
  const coreRamp = getDepartmentRamp('core');
  const qaRamp = getDepartmentRamp('qa');
  const artRamp = getDepartmentRamp('art');
  const soundRamp = getDepartmentRamp('sound');
  const loungeRamp = getDepartmentRamp('lounge');
  const releaseRamp = getDepartmentRamp('release');

  const rooms: StudioRoomSuite[] = [
    {
      id: 'core',
      departmentId: 'core',
      label: 'CORE',
      zone: { x: 1, y: 1, width: 9, height: 8, floor_style: 'warm_oak_planks', sign_label: 'CORE' },
      floorStyle: 'warm_oak_planks',
      wallHeightTiles: 3,
      hasAcousticSlats: true,
      glassPartitionRow: { tileY: 8, doorStartTileX: 5, doorWidthTiles: 2 },
      windows: [{ id: 'win-core', tileX: 2, tileY: 1, widthTiles: 4, heightTiles: 2 }],
      neonSign: { tileX: 7, pixelOffsetY: 10, text: 'CORE', color: coreRamp.base },
      rug: {
        tileX: 2,
        tileY: 6,
        widthTiles: 5,
        heightTiles: 2,
        primaryColor: '#1b2b30',
        borderColor: coreRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-core-1', kind: 'pendant', tileX: 3, tileY: 4, radiusPx: 30, color: '#ffd382' },
        { id: 'lamp-core-2', kind: 'pendant', tileX: 6, tileY: 4, radiusPx: 30, color: '#ffd382' },
      ],
    },
    {
      id: 'qa',
      departmentId: 'qa',
      label: 'QA',
      zone: { x: 10, y: 1, width: 6, height: 8, floor_style: 'terrazzo_slate', sign_label: 'QA' },
      floorStyle: 'terrazzo_slate',
      wallHeightTiles: 3,
      hasAcousticSlats: false,
      glassPartitionRow: { tileY: 8, doorStartTileX: 12, doorWidthTiles: 2 },
      windows: [{ id: 'win-qa', tileX: 11, tileY: 1, widthTiles: 2, heightTiles: 2 }],
      neonSign: { tileX: 14, pixelOffsetY: 10, text: 'QA', color: qaRamp.base },
      rug: {
        tileX: 11,
        tileY: 6,
        widthTiles: 4,
        heightTiles: 1,
        primaryColor: '#29241b',
        borderColor: qaRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-qa-1', kind: 'pendant', tileX: 12, tileY: 4, radiusPx: 28, color: '#ffd382' },
      ],
    },
    {
      id: 'art',
      departmentId: 'art',
      label: 'ART',
      zone: { x: 16, y: 1, width: 7, height: 8, floor_style: 'warm_oak_planks', sign_label: 'ART' },
      floorStyle: 'warm_oak_planks',
      wallHeightTiles: 3,
      hasAcousticSlats: false,
      glassPartitionRow: { tileY: 8, doorStartTileX: 19, doorWidthTiles: 2 },
      windows: [{ id: 'win-art', tileX: 17, tileY: 1, widthTiles: 3, heightTiles: 2 }],
      neonSign: { tileX: 21, pixelOffsetY: 10, text: 'ART', color: artRamp.base },
      rug: {
        tileX: 17,
        tileY: 6,
        widthTiles: 4,
        heightTiles: 2,
        primaryColor: '#332022',
        borderColor: artRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-art-1', kind: 'pendant', tileX: 19, tileY: 4, radiusPx: 30, color: '#ffd382' },
      ],
    },
    {
      id: 'sound',
      departmentId: 'sound',
      label: 'SOUND',
      zone: { x: 23, y: 1, width: 6, height: 8, floor_style: 'studio_concrete', sign_label: 'SOUND' },
      floorStyle: 'studio_concrete',
      wallHeightTiles: 3,
      hasAcousticSlats: true,
      glassPartitionRow: { tileY: 8, doorStartTileX: 25, doorWidthTiles: 2 },
      windows: [{ id: 'win-sound', tileX: 24, tileY: 1, widthTiles: 2, heightTiles: 2 }],
      neonSign: { tileX: 26, pixelOffsetY: 10, text: 'SND', color: soundRamp.base },
      rug: {
        tileX: 24,
        tileY: 6,
        widthTiles: 3,
        heightTiles: 2,
        primaryColor: '#232038',
        borderColor: soundRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-sound-1', kind: 'pendant', tileX: 26, tileY: 4, radiusPx: 28, color: '#ffd382' },
      ],
    },
    {
      id: 'lounge',
      departmentId: 'lounge',
      label: 'CAFE',
      zone: { x: 1, y: 11, width: 15, height: 6, floor_style: 'checker_kitchen', sign_label: 'CAFE' },
      floorStyle: 'checker_kitchen',
      secondaryFloorSplit: { splitTileX: 9, style: 'warm_oak_planks' },
      wallHeightTiles: 2,
      hasAcousticSlats: true,
      glassPartitionRow: { tileY: 10, doorStartTileX: 7, doorWidthTiles: 3 },
      wallDoorGap: { startTileX: 7, widthTiles: 3 },
      windows: [
        { id: 'win-lounge-left', tileX: 4, tileY: 11, widthTiles: 2, heightTiles: 2 },
        { id: 'win-lounge-right', tileX: 11, tileY: 11, widthTiles: 3, heightTiles: 2 },
      ],
      neonSign: { tileX: 2, pixelOffsetY: 9, text: 'CAFE', color: loungeRamp.base },
      rug: {
        tileX: 10,
        tileY: 14,
        widthTiles: 4,
        heightTiles: 2,
        primaryColor: '#2e221d',
        borderColor: loungeRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-cafe-1', kind: 'pendant', tileX: 4, tileY: 13, radiusPx: 28, color: '#ffc973' },
        { id: 'lamp-cafe-2', kind: 'pendant', tileX: 11, tileY: 13, radiusPx: 32, color: '#ffd68c' },
      ],
    },
    {
      id: 'release_hub',
      departmentId: 'release',
      label: 'OPS',
      zone: { x: 16, y: 11, width: 13, height: 6, floor_style: 'terrazzo_slate', sign_label: 'OPS' },
      floorStyle: 'terrazzo_slate',
      wallHeightTiles: 2,
      hasAcousticSlats: false,
      glassPartitionRow: { tileY: 10, doorStartTileX: 17, doorWidthTiles: 2 },
      wallDoorGap: { startTileX: 17, widthTiles: 2 },
      windows: [{ id: 'win-ops', tileX: 24, tileY: 11, widthTiles: 3, heightTiles: 2 }],
      neonSign: { tileX: 20, pixelOffsetY: 9, text: 'OPS', color: releaseRamp.base },
      rug: {
        tileX: 18,
        tileY: 14,
        widthTiles: 4,
        heightTiles: 2,
        primaryColor: '#1a2433',
        borderColor: releaseRamp.shadow,
      },
      lightSources: [
        { id: 'lamp-ops-1', kind: 'pendant', tileX: 19, tileY: 13, radiusPx: 28, color: '#ffd382' },
        { id: 'lamp-ops-2', kind: 'pendant', tileX: 25, tileY: 13, radiusPx: 28, color: '#ffd382' },
      ],
    },
  ];

  const props: StudioPropPlacement[] = [
    // CORE suite
    {
      id: 'core-desk-1',
      propType: 'workstation_dual',
      tileX: 2,
      tileY: 4,
      roomId: 'core',
      interactive: true,
      options: { accentColor: coreRamp.base, variant: 0 },
    },
    {
      id: 'core-desk-2',
      propType: 'workstation_dual',
      tileX: 5,
      tileY: 4,
      roomId: 'core',
      interactive: true,
      options: { accentColor: coreRamp.base, variant: 1 },
    },
    {
      id: 'core-rack',
      propType: 'server_rack',
      tileX: 8,
      tileY: 4,
      roomId: 'core',
      interactive: true,
      options: { accentColor: coreRamp.base, variant: 0 },
    },
    {
      id: 'core-plant',
      propType: 'plant_monstera',
      tileX: 1,
      tileY: 6,
      roomId: 'core',
      interactive: false,
      options: { variant: 0 },
    },
    {
      id: 'core-lamp-1',
      propType: 'pendant_lamp',
      tileX: 3,
      tileY: 3,
      roomId: 'core',
      interactive: false,
      options: { accentColor: '#ffd382' },
    },

    // QA suite
    {
      id: 'qa-scope',
      propType: 'qa_oscilloscope',
      tileX: 11,
      tileY: 4,
      roomId: 'qa',
      interactive: true,
      options: { accentColor: qaRamp.base, variant: 0 },
    },
    {
      id: 'qa-desk-1',
      propType: 'workstation_dual',
      tileX: 13,
      tileY: 4,
      roomId: 'qa',
      interactive: true,
      options: { accentColor: qaRamp.base, variant: 2 },
    },
    {
      id: 'qa-plant',
      propType: 'plant_monstera',
      tileX: 10,
      tileY: 6,
      roomId: 'qa',
      interactive: false,
      options: { variant: 1 },
    },
    {
      id: 'qa-lamp-1',
      propType: 'pendant_lamp',
      tileX: 12,
      tileY: 3,
      roomId: 'qa',
      interactive: false,
      options: { accentColor: '#ffd382' },
    },

    // ART suite
    {
      id: 'art-easel',
      propType: 'art_easel',
      tileX: 17,
      tileY: 4,
      roomId: 'art',
      interactive: true,
      options: { accentColor: artRamp.base, variant: 0 },
    },
    {
      id: 'art-desk-1',
      propType: 'workstation_dual',
      tileX: 19,
      tileY: 4,
      roomId: 'art',
      interactive: true,
      options: { accentColor: artRamp.base, variant: 3 },
    },
    {
      id: 'art-plant',
      propType: 'plant_fiddle',
      tileX: 21,
      tileY: 4,
      roomId: 'art',
      interactive: false,
      options: { variant: 0 },
    },
    {
      id: 'art-lamp-1',
      propType: 'pendant_lamp',
      tileX: 19,
      tileY: 3,
      roomId: 'art',
      interactive: false,
      options: { accentColor: '#ffd382' },
    },

    // SOUND suite
    {
      id: 'sound-turntable',
      propType: 'sound_turntable',
      tileX: 24,
      tileY: 4,
      roomId: 'sound',
      interactive: true,
      options: { accentColor: soundRamp.base, variant: 0 },
    },
    {
      id: 'sound-desk-1',
      propType: 'workstation_dual',
      tileX: 26,
      tileY: 4,
      roomId: 'sound',
      interactive: true,
      options: { accentColor: soundRamp.base, variant: 4 },
    },
    {
      id: 'sound-plant',
      propType: 'plant_monstera',
      tileX: 24,
      tileY: 6,
      roomId: 'sound',
      interactive: false,
      options: { variant: 2 },
    },
    {
      id: 'sound-lamp-1',
      propType: 'pendant_lamp',
      tileX: 26,
      tileY: 3,
      roomId: 'sound',
      interactive: false,
      options: { accentColor: '#ffd382' },
    },

    // Corridor accents
    {
      id: 'hall-plant-left',
      propType: 'plant_fiddle',
      tileX: 1,
      tileY: 9,
      roomId: 'corridor',
      interactive: false,
      options: { variant: 1 },
    },
    {
      id: 'hall-plant-right',
      propType: 'plant_monstera',
      tileX: 28,
      tileY: 9,
      roomId: 'corridor',
      interactive: false,
      options: { variant: 3 },
    },

    // CAFE & Lounge wing
    {
      id: 'cafe-fridge',
      propType: 'refrigerator',
      tileX: 2,
      tileY: 13,
      roomId: 'lounge',
      interactive: true,
      options: { variant: 0 },
    },
    {
      id: 'cafe-espresso',
      propType: 'espresso_machine',
      tileX: 4,
      tileY: 13,
      roomId: 'lounge',
      interactive: true,
      options: { accentColor: loungeRamp.base, active: true },
    },
    {
      id: 'cafe-cooler',
      propType: 'water_cooler',
      tileX: 6,
      tileY: 13,
      roomId: 'lounge',
      interactive: true,
      options: { variant: 0 },
    },
    {
      id: 'cafe-snacks',
      propType: 'snack_shelf',
      tileX: 7,
      tileY: 13,
      roomId: 'lounge',
      interactive: true,
      options: { variant: 1 },
    },
    {
      id: 'lounge-sofa',
      propType: 'lounge_couch',
      tileX: 10,
      tileY: 14,
      roomId: 'lounge',
      interactive: true,
      options: { variant: 0 },
    },
    {
      id: 'lounge-books',
      propType: 'bookshelf',
      tileX: 13,
      tileY: 13,
      roomId: 'lounge',
      interactive: true,
      options: { variant: 1 },
    },
    {
      id: 'lounge-plant',
      propType: 'plant_monstera',
      tileX: 15,
      tileY: 15,
      roomId: 'lounge',
      interactive: false,
      options: { variant: 4 },
    },
    {
      id: 'cafe-lamp-1',
      propType: 'pendant_lamp',
      tileX: 4,
      tileY: 12,
      roomId: 'lounge',
      interactive: false,
      options: { accentColor: '#ffc973' },
    },
    {
      id: 'lounge-lamp-2',
      propType: 'pendant_lamp',
      tileX: 11,
      tileY: 12,
      roomId: 'lounge',
      interactive: false,
      options: { accentColor: '#ffd68c' },
    },

    // OPS & Release Bridge wing
    {
      id: 'ops-whiteboard',
      propType: 'whiteboard_release',
      tileX: 19,
      tileY: 13,
      roomId: 'release_hub',
      interactive: true,
      options: { accentColor: releaseRamp.base, variant: 0 },
    },
    {
      id: 'ops-rack-1',
      propType: 'server_rack',
      tileX: 21,
      tileY: 13,
      roomId: 'release_hub',
      interactive: true,
      options: { accentColor: releaseRamp.base, variant: 1 },
    },
    {
      id: 'ops-rack-2',
      propType: 'server_rack',
      tileX: 22,
      tileY: 13,
      roomId: 'release_hub',
      interactive: true,
      options: { accentColor: coreRamp.base, variant: 2 },
    },
    {
      id: 'ops-desk-1',
      propType: 'workstation_dual',
      tileX: 24,
      tileY: 13,
      roomId: 'release_hub',
      interactive: true,
      options: { accentColor: releaseRamp.base, variant: 5 },
    },
    {
      id: 'ops-plant',
      propType: 'plant_fiddle',
      tileX: 27,
      tileY: 14,
      roomId: 'release_hub',
      interactive: false,
      options: { variant: 2 },
    },
    {
      id: 'ops-lamp-1',
      propType: 'pendant_lamp',
      tileX: 19,
      tileY: 12,
      roomId: 'release_hub',
      interactive: false,
      options: { accentColor: '#ffd382' },
    },
  ];

  return {
    id: 'bureauhaus-main-studio',
    name: 'Bureauhaus Studio HQ',
    tileSize: STUDIO_TILE_SIZE,
    widthTiles: 30,
    heightTiles: 18,
    corridorZone: {
      x: 1,
      y: 9,
      width: 28,
      height: 2,
      floor_style: 'terrazzo_slate',
      sign_label: 'HALL',
    },
    rooms,
    props,
  };
}

function getCanvasMetrics(layout: StudioLayout, options: StudioRenderOptions) {
  const scale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale >= 1
      ? Math.round(options.scale)
      : 1;
  const originX =
    options.originX !== undefined && Number.isFinite(options.originX)
      ? Math.round(options.originX)
      : 0;
  const originY =
    options.originY !== undefined && Number.isFinite(options.originY)
      ? Math.round(options.originY)
      : 0;
  const widthPx = layout.widthTiles * layout.tileSize * scale;
  const heightPx = layout.heightTiles * layout.tileSize * scale;
  const bounds: PixelBounds = {
    minX: Math.max(0, originX),
    minY: Math.max(0, originY),
    maxX: Math.max(0, originX + widthPx),
    maxY: Math.max(0, originY + heightPx),
  };

  return { scale, originX, originY, widthPx, heightPx, bounds };
}

function renderFloorTile(
  ctx: PixelCanvasContext,
  style: StudioFloorStyle,
  tileX: number,
  tileY: number,
  pxX: number,
  pxY: number,
  tileSize: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const p = (gx: number, gy: number, gw: number, gh: number, color: string) => {
    drawPixelRect(
      ctx,
      pxX + gx * scale,
      pxY + gy * scale,
      gw * scale,
      gh * scale,
      color,
      bounds,
    );
  };

  switch (style) {
    case 'warm_oak_planks': {
      p(0, 0, tileSize, tileSize, STUDIO_PALETTE.oak.shadow);
      for (let row = 0; row < 4; row += 1) {
        const y = row * 4;
        const tone = (tileX + tileY + row) % 3;
        const plankColor =
          tone === 0
            ? STUDIO_PALETTE.oak.mid
            : tone === 1
              ? STUDIO_PALETTE.oak.warm
              : STUDIO_PALETTE.oak.shadow;
        p(0, y, tileSize, 3, plankColor);
        p(0, y, tileSize, 1, STUDIO_PALETTE.oak.highlight);
        p(0, y + 3, tileSize, 1, STUDIO_PALETTE.oak.deep);
        const seamX = ((tileX * 5 + row * 7 + tileY * 3) % (tileSize - 2)) + 1;
        p(seamX, y, 1, 3, STUDIO_PALETTE.oak.deep);
        if ((tileX + row) % 2 === 0) {
          p((seamX + 4) % (tileSize - 2), y + 1, 2, 1, STUDIO_PALETTE.oak.glint);
        }
      }
      return;
    }

    case 'terrazzo_slate': {
      p(0, 0, tileSize, tileSize, STUDIO_PALETTE.slate.shadow);
      p(0, 0, tileSize - 1, tileSize - 1, STUDIO_PALETTE.slate.mid);
      p(0, 0, tileSize - 1, 1, STUDIO_PALETTE.slate.light);
      p(tileSize - 1, 0, 1, tileSize, STUDIO_PALETTE.slate.deep);
      p(0, tileSize - 1, tileSize, 1, STUDIO_PALETTE.slate.deep);
      // Mineral terrazzo micro-speckles
      const hash = (tileX * 19 + tileY * 31) % 7;
      p(3 + (hash % 4), 4, 1, 1, STUDIO_PALETTE.slate.trim);
      p(9 + (hash % 3), 10, 1, 1, STUDIO_PALETTE.slate.highlight);
      if (hash === 0 || hash === 4) {
        p(11, 4, 1, 1, STUDIO_PALETTE.oak.highlight);
      }
      return;
    }

    case 'studio_concrete': {
      const alt = (tileX + tileY) % 2 === 0;
      p(0, 0, tileSize, tileSize, alt ? '#1d212b' : '#1b1f29');
      p(0, 0, tileSize, 1, '#252b38');
      p(0, 0, 1, tileSize, '#222733');
      if ((tileX * 7 + tileY * 11) % 5 === 0) {
        p(6, 7, 3, 1, '#161922');
      }
      return;
    }

    case 'checker_kitchen': {
      const isLight = (tileX + tileY) % 2 === 0;
      const base = isLight ? '#2c3342' : '#1a1f29';
      const shine = isLight ? '#384154' : '#232936';
      p(0, 0, tileSize, tileSize, base);
      p(1, 1, tileSize - 2, 1, shine);
      p(0, tileSize - 1, tileSize, 1, '#12151d');
      p(tileSize - 1, 0, 1, tileSize, '#12151d');
      return;
    }
  }
}

function renderRug(
  ctx: PixelCanvasContext,
  rug: StudioRugSpec,
  tileSize: number,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const rx = originX + rug.tileX * tileSize * scale;
  const ry = originY + rug.tileY * tileSize * scale;
  const rw = rug.widthTiles * tileSize;
  const rh = rug.heightTiles * tileSize;

  drawPixelRect(ctx, rx, ry, rw * scale, rh * scale, rug.borderColor, bounds);
  drawPixelRect(
    ctx,
    rx + 2 * scale,
    ry + 2 * scale,
    (rw - 4) * scale,
    (rh - 4) * scale,
    rug.primaryColor,
    bounds,
  );

  // Woven horizontal stripe pattern & tassel fringes
  for (let gx = 4; gx < rw - 4; gx += 4) {
    drawPixelRect(
      ctx,
      rx + gx * scale,
      ry + 3 * scale,
      2 * scale,
      1 * scale,
      hexWithAlpha(STUDIO_PALETTE.cream.mid, 0.25),
      bounds,
    );
    drawPixelRect(
      ctx,
      rx + gx * scale,
      ry + (rh - 4) * scale,
      2 * scale,
      1 * scale,
      hexWithAlpha(STUDIO_PALETTE.cream.mid, 0.25),
      bounds,
    );
  }
  for (let gy = 2; gy < rh - 2; gy += 3) {
    drawPixelRect(ctx, rx, ry + gy * scale, scale, scale, STUDIO_PALETTE.cream.mid, bounds);
    drawPixelRect(
      ctx,
      rx + (rw - 1) * scale,
      ry + gy * scale,
      scale,
      scale,
      STUDIO_PALETTE.cream.mid,
      bounds,
    );
  }
}

function renderSkylineWindow(
  ctx: PixelCanvasContext,
  win: StudioWindowSpec,
  timeState: TimeOfDayLighting,
  frameTick: number,
  tileSize: number,
  originX: number,
  originY: number,
  scale: number,
  canvasBounds: PixelBounds,
): void {
  const wx = originX + win.tileX * tileSize * scale;
  const wy = originY + win.tileY * tileSize * scale + 3 * scale;
  const ww = win.widthTiles * tileSize;
  const wh = win.heightTiles * tileSize - 6;

  // Metallic exterior window sill & frame
  drawPixelRect(
    ctx,
    wx - scale,
    wy - scale,
    (ww + 2) * scale,
    (wh + 3) * scale,
    STUDIO_PALETTE.steel.shadow,
    canvasBounds,
  );
  drawPixelRect(
    ctx,
    wx - scale,
    wy + wh * scale,
    (ww + 2) * scale,
    2 * scale,
    STUDIO_PALETTE.steel.light,
    canvasBounds,
  );

  const winBounds: PixelBounds = {
    minX: Math.max(canvasBounds.minX, wx),
    minY: Math.max(canvasBounds.minY, wy),
    maxX: Math.min(canvasBounds.maxX, wx + ww * scale),
    maxY: Math.min(canvasBounds.maxY, wy + wh * scale),
  };

  // 4-stop vertical pixel sky gradient
  const bandHeight = Math.max(1, Math.floor(wh / 4));
  for (let b = 0; b < 4; b += 1) {
    const color = timeState.skyGradient[b] ?? timeState.skyGradient[0];
    const startY = b * bandHeight;
    const h = b === 3 ? wh - startY : bandHeight;
    drawPixelRect(ctx, wx, wy + startY * scale, ww * scale, h * scale, color, winBounds);
  }
  drawPixelRect(
    ctx,
    wx,
    wy + (wh - 4) * scale,
    ww * scale,
    4 * scale,
    hexWithAlpha(timeState.horizonGlow, 0.36),
    winBounds,
  );

  // Twinkling pixel stars
  if (timeState.starIntensity > 0.05) {
    const starCount = Math.max(6, Math.floor(ww / 5));
    for (let i = 0; i < starCount; i += 1) {
      const sx = ((i * 17 + win.tileX * 7) % (ww - 2)) + 1;
      const sy = ((i * 11 + 3) % Math.max(4, Math.floor(wh * 0.55))) + 1;
      const twinkle = (Math.floor(frameTick / 10) + i) % 5 === 0 ? 0.45 : 1.0;
      const alpha = Math.min(1, timeState.starIntensity * twinkle);
      drawPixelRect(
        ctx,
        wx + sx * scale,
        wy + sy * scale,
        scale,
        scale,
        hexWithAlpha('#fff9e6', alpha),
        winBounds,
      );
    }
  }

  // Sun or Crescent Moon + stepped halo
  const celX = Math.round(timeState.celestialX * (ww - 8)) + 2;
  const celY = Math.round(timeState.celestialY * Math.max(4, wh - 12)) + 1;
  drawPixelRect(
    ctx,
    wx + (celX - 1) * scale,
    wy + (celY - 1) * scale,
    5 * scale,
    5 * scale,
    hexWithAlpha(timeState.celestialHaloColor, 0.35),
    winBounds,
  );
  drawPixelRect(
    ctx,
    wx + celX * scale,
    wy + celY * scale,
    3 * scale,
    3 * scale,
    timeState.celestialColor,
    winBounds,
  );
  if (timeState.celestialBody === 'moon') {
    drawPixelRect(
      ctx,
      wx + (celX + 1) * scale,
      wy + celY * scale,
      2 * scale,
      2 * scale,
      timeState.skyGradient[0],
      winBounds,
    );
  }

  // Drifting pixel clouds
  const drift = Math.floor(frameTick * 0.12 + timeState.cloudDriftOffset * 24);
  for (let c = 0; c < 2; c += 1) {
    const cloudX = ((drift + c * 28 + win.tileX * 5) % (ww + 16)) - 8;
    const cloudY = 4 + c * 5;
    drawPixelRect(
      ctx,
      wx + cloudX * scale,
      wy + cloudY * scale,
      9 * scale,
      2 * scale,
      timeState.cloudColor,
      winBounds,
    );
    drawPixelRect(
      ctx,
      wx + (cloudX + 2) * scale,
      wy + (cloudY - 1) * scale,
      5 * scale,
      scale,
      timeState.cloudHighlightColor,
      winBounds,
    );
  }

  // City skyline silhouette + twinkling lit skyscraper windows
  let bx = 0;
  let towerIdx = 0;
  while (bx < ww) {
    const bw = 5 + ((towerIdx * 3 + win.tileX) % 5);
    const bh = 7 + ((towerIdx * 7 + win.tileX * 2) % Math.max(5, Math.floor(wh * 0.52)));
    const by = wh - bh;

    drawPixelRect(
      ctx,
      wx + bx * scale,
      wy + by * scale,
      bw * scale,
      bh * scale,
      timeState.skylineSilhouetteColor,
      winBounds,
    );
    drawPixelRect(
      ctx,
      wx + bx * scale,
      wy + by * scale,
      bw * scale,
      scale,
      timeState.skylineHighlightColor,
      winBounds,
    );

    // Occasional rooftop antenna & blinking red beacon at night
    if (towerIdx % 3 === 1 && by >= 3) {
      drawPixelRect(
        ctx,
        wx + (bx + Math.floor(bw / 2)) * scale,
        wy + (by - 2) * scale,
        scale,
        2 * scale,
        timeState.skylineHighlightColor,
        winBounds,
      );
      if (timeState.skylineWindowLitRatio > 0.35 && Math.floor(frameTick / 16 + towerIdx) % 2 === 0) {
        drawPixelRect(
          ctx,
          wx + (bx + Math.floor(bw / 2)) * scale,
          wy + (by - 3) * scale,
          scale,
          scale,
          '#ff6659',
          winBounds,
        );
      }
    }

    // Lit skyscraper windows
    for (let wySlot = by + 2; wySlot < wh - 1; wySlot += 2) {
      for (let wxSlot = bx + 1; wxSlot < bx + bw - 1; wxSlot += 2) {
        const seed = (wxSlot * 13 + wySlot * 29 + towerIdx * 7) % 100;
        if (seed < timeState.skylineWindowLitRatio * 100) {
          const wColor =
            timeState.skylineWindowColors[(wxSlot + wySlot) % 3] ??
            timeState.skylineWindowColors[0];
          drawPixelRect(
            ctx,
            wx + wxSlot * scale,
            wy + wySlot * scale,
            scale,
            scale,
            wColor,
            winBounds,
          );
        }
      }
    }

    bx += bw + 1;
    towerIdx += 1;
  }

  // Steel window mullions & crisp glass specular streaks
  for (let m = 1; m < win.widthTiles; m += 1) {
    drawPixelRect(
      ctx,
      wx + m * tileSize * scale,
      wy,
      scale,
      wh * scale,
      STUDIO_PALETTE.steel.shadow,
      winBounds,
    );
  }
  drawPixelRect(
    ctx,
    wx + 2 * scale,
    wy + 2 * scale,
    scale,
    Math.max(4, Math.floor(wh * 0.4)) * scale,
    hexWithAlpha(STUDIO_PALETTE.glass.specular, 0.24),
    winBounds,
  );
}

function renderRoomWallsAndSigns(
  ctx: PixelCanvasContext,
  room: StudioRoomSuite,
  timeState: TimeOfDayLighting,
  frameTick: number,
  tileSize: number,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const rx = originX + room.zone.x * tileSize * scale;
  const ry = originY + room.zone.y * tileSize * scale;
  const rwPx = room.zone.width * tileSize;
  const wallHPx = room.wallHeightTiles * tileSize;

  // Architectural wall background + baseboard molding (preserving open doorway gaps)
  const wallGap = room.wallDoorGap;
  const wallSegments: Array<{ startX: number; widthPx: number }> = [];
  if (wallGap) {
    const leftW = Math.max(0, (wallGap.startTileX - room.zone.x) * tileSize);
    const rightStartTile = wallGap.startTileX + wallGap.widthTiles;
    const rightW = Math.max(0, (room.zone.x + room.zone.width - rightStartTile) * tileSize);
    if (leftW > 0) {
      wallSegments.push({ startX: rx, widthPx: leftW });
    }
    if (rightW > 0) {
      wallSegments.push({
        startX: originX + rightStartTile * tileSize * scale,
        widthPx: rightW,
      });
    }
  } else {
    wallSegments.push({ startX: rx, widthPx: rwPx });
  }

  for (const seg of wallSegments) {
    drawPixelRect(ctx, seg.startX, ry, seg.widthPx * scale, wallHPx * scale, '#161a24', bounds);
    drawPixelRect(
      ctx,
      seg.startX,
      ry,
      seg.widthPx * scale,
      2 * scale,
      STUDIO_PALETTE.slate.light,
      bounds,
    );
    drawPixelRect(
      ctx,
      seg.startX,
      ry + (wallHPx - 5) * scale,
      seg.widthPx * scale,
      1 * scale,
      STUDIO_PALETTE.oak.highlight,
      bounds,
    );
    drawPixelRect(
      ctx,
      seg.startX,
      ry + (wallHPx - 4) * scale,
      seg.widthPx * scale,
      4 * scale,
      STUDIO_PALETTE.walnut.mid,
      bounds,
    );
  }

  // Acoustic walnut wood slats on upper wall accent strips
  if (room.hasAcousticSlats) {
    const slatAreaX = rx + 2 * scale;
    const slatAreaW = Math.min(28, rwPx - 4);
    for (let sx = 0; sx < slatAreaW; sx += 3) {
      drawPixelRect(
        ctx,
        slatAreaX + sx * scale,
        ry + 4 * scale,
        2 * scale,
        (wallHPx - 10) * scale,
        STUDIO_PALETTE.walnut.shadow,
        bounds,
      );
      drawPixelRect(
        ctx,
        slatAreaX + sx * scale,
        ry + 4 * scale,
        scale,
        (wallHPx - 10) * scale,
        STUDIO_PALETTE.walnut.warm,
        bounds,
      );
    }
  }

  // Panoramic skyline windows
  for (const win of room.windows) {
    renderSkylineWindow(ctx, win, timeState, frameTick, tileSize, originX, originY, scale, bounds);
  }

  // Glowing pixel neon department sign
  if (room.neonSign) {
    const signTextW = measurePixelTextWidth(room.neonSign.text);
    const sx = originX + room.neonSign.tileX * tileSize * scale;
    const sy = ry + room.neonSign.pixelOffsetY * scale;

    drawPixelRect(
      ctx,
      sx - 2 * scale,
      sy - 2 * scale,
      (signTextW + 4) * scale,
      9 * scale,
      STUDIO_PALETTE.shell.dark,
      bounds,
    );
    drawPixelRect(
      ctx,
      sx - 3 * scale,
      sy - 3 * scale,
      (signTextW + 6) * scale,
      11 * scale,
      hexWithAlpha(room.neonSign.color, 0.24 * timeState.neonGlowStrength),
      bounds,
    );
    renderPixelText(ctx, room.neonSign.text, sx, sy, scale, room.neonSign.color, bounds);
  }

  // Room divider pillars
  drawPixelRect(
    ctx,
    rx,
    ry,
    2 * scale,
    room.zone.height * tileSize * scale,
    STUDIO_PALETTE.shell.bevel,
    bounds,
  );

  // Glass partition row with metallic mullions & doorway opening
  if (room.glassPartitionRow) {
    const partY = originY + room.glassPartitionRow.tileY * tileSize * scale;
    const doorStartX = originX + room.glassPartitionRow.doorStartTileX * tileSize * scale;
    const doorEndX =
      doorStartX + room.glassPartitionRow.doorWidthTiles * tileSize * scale;
    const roomEndX = rx + rwPx * scale;

    const drawGlassSegment = (segStart: number, segEnd: number) => {
      const segW = segEnd - segStart;
      if (segW <= 0) return;
      drawPixelRect(
        ctx,
        segStart,
        partY + 4 * scale,
        segW,
        8 * scale,
        hexWithAlpha(STUDIO_PALETTE.glass.mid, 0.55),
        bounds,
      );
      drawPixelRect(
        ctx,
        segStart,
        partY + 3 * scale,
        segW,
        2 * scale,
        STUDIO_PALETTE.steel.shadow,
        bounds,
      );
      drawPixelRect(
        ctx,
        segStart,
        partY + 12 * scale,
        segW,
        2 * scale,
        STUDIO_PALETTE.steel.mid,
        bounds,
      );
      drawPixelRect(
        ctx,
        segStart + 3 * scale,
        partY + 6 * scale,
        Math.max(scale, segW - 6 * scale),
        scale,
        hexWithAlpha(STUDIO_PALETTE.glass.specular, 0.35),
        bounds,
      );
    };

    drawGlassSegment(rx + 2 * scale, doorStartX);
    drawGlassSegment(doorEndX, roomEndX);

    // Door threshold light strip
    drawPixelRect(
      ctx,
      doorStartX,
      partY + 13 * scale,
      doorEndX - doorStartX,
      scale,
      hexWithAlpha(getDepartmentRamp(room.departmentId).base, 0.42),
      bounds,
    );
  }
}

export function renderStudioEnvironment(
  ctx: PixelCanvasContext,
  layout: StudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: StudioRenderOptions = {},
): void {
  const { scale, originX, originY, widthPx, heightPx, bounds } = getCanvasMetrics(
    layout,
    options,
  );
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  // Dark-matte outer building shell frame
  drawPixelRect(ctx, originX, originY, widthPx, heightPx, STUDIO_PALETTE.shell.dark, bounds);
  drawPixelRect(
    ctx,
    originX + scale,
    originY + scale,
    widthPx - 2 * scale,
    heightPx - 2 * scale,
    STUDIO_PALETTE.shell.frame,
    bounds,
  );

  // Corridor floor tiles
  for (let ty = layout.corridorZone.y; ty < layout.corridorZone.y + layout.corridorZone.height; ty += 1) {
    for (let tx = layout.corridorZone.x; tx < layout.corridorZone.x + layout.corridorZone.width; tx += 1) {
      renderFloorTile(
        ctx,
        'terrazzo_slate',
        tx,
        ty,
        originX + tx * layout.tileSize * scale,
        originY + ty * layout.tileSize * scale,
        layout.tileSize,
        scale,
        bounds,
      );
    }
  }

  // Room suite floors, rugs, walls, windows, neon signs, and glass partitions
  for (const room of layout.rooms) {
    const startY = room.wallDoorGap ? room.zone.y : room.zone.y + room.wallHeightTiles;
    const endY = room.zone.y + room.zone.height;
    const endX = room.zone.x + room.zone.width;

    for (let ty = startY; ty < endY; ty += 1) {
      for (let tx = room.zone.x; tx < endX; tx += 1) {
        if (room.wallDoorGap && ty < room.zone.y + room.wallHeightTiles) {
          const inGap =
            tx >= room.wallDoorGap.startTileX &&
            tx < room.wallDoorGap.startTileX + room.wallDoorGap.widthTiles;
          if (!inGap) continue;
        }
        const style =
          room.secondaryFloorSplit && tx >= room.secondaryFloorSplit.splitTileX
            ? room.secondaryFloorSplit.style
            : room.floorStyle;
        renderFloorTile(
          ctx,
          style,
          tx,
          ty,
          originX + tx * layout.tileSize * scale,
          originY + ty * layout.tileSize * scale,
          layout.tileSize,
          scale,
          bounds,
        );
      }
    }

    if (room.rug) {
      renderRug(ctx, room.rug, layout.tileSize, originX, originY, scale, bounds);
    }

    renderRoomWallsAndSigns(
      ctx,
      room,
      timeState,
      tick,
      layout.tileSize,
      originX,
      originY,
      scale,
      bounds,
    );
  }
}

function renderDitheredBeam(
  ctx: PixelCanvasContext,
  startX: number,
  startY: number,
  widthPx: number,
  lengthPx: number,
  skewPerStep: number,
  stepSize: number,
  color: string,
  baseAlpha: number,
  bounds: PixelBounds,
): void {
  if (baseAlpha <= 0.02 || widthPx <= 0 || lengthPx <= 0) return;

  const cols = Math.max(1, Math.floor(widthPx / stepSize));
  const rows = Math.max(1, Math.floor(lengthPx / stepSize));

  for (let row = 0; row < rows; row += 1) {
    const progress = row / rows;
    const falloff = (1 - progress) * baseAlpha;
    const rowShift = Math.round(row * skewPerStep);

    for (let col = 0; col < cols; col += 1) {
      const edgeFade = 1 - Math.abs((col + 0.5) / cols - 0.5) * 1.4;
      const density = falloff * Math.max(0, edgeFade);
      if (density <= 0.03) continue;

      if (density * 1.8 >= sampleBayer4x4(col, row)) {
        drawPixelRect(
          ctx,
          startX + col * stepSize + rowShift,
          startY + row * stepSize,
          stepSize,
          stepSize,
          hexWithAlpha(color, Math.min(0.42, density)),
          bounds,
        );
      }
    }
  }
}

function renderSteppedLightPool(
  ctx: PixelCanvasContext,
  centerX: number,
  centerY: number,
  radiusPx: number,
  stepSize: number,
  color: string,
  strength: number,
  bounds: PixelBounds,
): void {
  if (strength <= 0.02 || radiusPx <= 0) return;

  const innerR = Math.round(radiusPx * 0.45);
  drawPixelRect(
    ctx,
    centerX - radiusPx,
    centerY - Math.round(radiusPx * 0.65),
    radiusPx * 2,
    Math.round(radiusPx * 1.3),
    hexWithAlpha(color, 0.14 * strength),
    bounds,
  );
  drawPixelRect(
    ctx,
    centerX - innerR,
    centerY - Math.round(innerR * 0.7),
    innerR * 2,
    Math.round(innerR * 1.4),
    hexWithAlpha(color, 0.22 * strength),
    bounds,
  );

  // Subtle Bayer rim sparkle dots on the cone edge
  for (let gx = -2; gx <= 2; gx += 1) {
    if (sampleBayer4x4(gx + 4, 1) < strength * 0.8) {
      drawPixelRect(
        ctx,
        centerX + gx * stepSize * 2,
        centerY + Math.round(radiusPx * 0.55),
        stepSize,
        stepSize,
        hexWithAlpha(color, 0.16 * strength),
        bounds,
      );
    }
  }
}

export function renderLightingLayer(
  ctx: PixelCanvasContext,
  layout: StudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: StudioRenderOptions = {},
): void {
  const { scale, originX, originY, widthPx, heightPx, bounds } = getCanvasMetrics(
    layout,
    options,
  );
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;
  const stepSize = Math.max(2, scale * 2);

  // Global time-of-day ambient tint
  if (timeState.ambientTintAlpha > 0.005) {
    drawPixelRect(
      ctx,
      originX,
      originY,
      widthPx,
      heightPx,
      hexWithAlpha(timeState.ambientTintColor, timeState.ambientTintAlpha),
      bounds,
    );
  }

  // Panoramic window volumetric light beams
  for (const room of layout.rooms) {
    for (const win of room.windows) {
      const startX = originX + win.tileX * layout.tileSize * scale;
      const startY = originY + (win.tileY + win.heightTiles) * layout.tileSize * scale;
      const beamW = win.widthTiles * layout.tileSize * scale;
      const beamLen = Math.round(layout.tileSize * 3.5 * scale);
      renderDitheredBeam(
        ctx,
        startX,
        startY,
        beamW,
        beamLen,
        scale * 0.65,
        stepSize,
        timeState.windowShaftColor,
        timeState.windowShaftIntensity * 0.45,
        bounds,
      );
    }

    // Overhead pendant lamp pools
    for (const light of room.lightSources) {
      if (light.kind === 'pendant') {
        const lx = originX + (light.tileX + 0.5) * layout.tileSize * scale;
        const ly = originY + (light.tileY + 0.5) * layout.tileSize * scale;
        renderSteppedLightPool(
          ctx,
          lx,
          ly,
          light.radiusPx * scale,
          stepSize,
          light.color,
          timeState.lampGlowStrength,
          bounds,
        );
      }
    }
  }

  // Prop-emitted monitor cyan glow & open refrigerator cool blue spill
  for (const placement of layout.props) {
    const px = originX + placement.tileX * layout.tileSize * scale;
    const py = originY + placement.tileY * layout.tileSize * scale;
    const def = PROP_CATALOG[placement.propType];

    if (
      placement.propType === 'workstation_dual' ||
      placement.propType === 'qa_oscilloscope' ||
      placement.propType === 'sound_turntable'
    ) {
      const glowColor = placement.options?.accentColor ?? STUDIO_PALETTE.screen.cyan;
      renderSteppedLightPool(
        ctx,
        px + Math.round((def.pixelWidth * scale) / 2),
        py + Math.round(def.pixelHeight * 0.48 * scale),
        Math.round(14 * scale),
        stepSize,
        glowColor,
        timeState.monitorGlowStrength * 0.78,
        bounds,
      );
    } else if (placement.propType === 'refrigerator') {
      const isOpen =
        options.openFridgeIds?.has(placement.id) ?? placement.options?.doorOpen ?? false;
      const strength = isOpen ? timeState.fridgeGlowStrength : timeState.fridgeGlowStrength * 0.2;
      const pulse = 0.92 + 0.08 * Math.sin(tick * 0.15);
      renderSteppedLightPool(
        ctx,
        px + Math.round((def.pixelWidth * scale) / 2),
        py + Math.round(def.pixelHeight * 0.92 * scale),
        Math.round((isOpen ? 18 : 8) * scale),
        stepSize,
        STUDIO_PALETTE.fridgeGlow.light,
        strength * pulse,
        bounds,
      );
    }
  }
}

export function renderStudioScene(
  ctx: PixelCanvasContext,
  layout: StudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: StudioRenderOptions = {},
): void {
  const { scale, originX, originY, bounds } = getCanvasMetrics(layout, options);
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  renderStudioEnvironment(ctx, layout, timeState, tick, options);

  const sortedProps = [...layout.props].sort((a, b) => {
    const aCeiling = a.propType === 'pendant_lamp' ? 1 : 0;
    const bCeiling = b.propType === 'pendant_lamp' ? 1 : 0;
    if (aCeiling !== bCeiling) return aCeiling - bCeiling;
    return a.tileY - b.tileY || a.tileX - b.tileX;
  });
  for (const placement of sortedProps) {
    const doorOpen =
      options.openFridgeIds?.has(placement.id) ?? placement.options?.doorOpen ?? false;
    const active =
      options.activePropIds?.has(placement.id) ?? placement.options?.active ?? true;

    renderProp(
      ctx,
      placement.propType,
      originX + placement.tileX * layout.tileSize * scale,
      originY + placement.tileY * layout.tileSize * scale,
      scale,
      tick,
      {
        ...placement.options,
        doorOpen,
        active,
        bounds,
      },
    );
  }

  renderLightingLayer(ctx, layout, timeState, tick, options);
}
