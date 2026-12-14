/**
 * 2:1 isometric architectural cutaway diorama shell, exterior-only panoramic
 * skyline windows, low glass interior suite partitions, deep corner/wall-base
 * ambient occlusion, and sculpted isometric window-shaft + elliptical lighting.
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

import type { RoomZone } from '@bureauhaus/core';
import {
  ISO_HALF_H,
  ISO_HALF_W,
  ISO_HALF_WALL_HEIGHT_PX,
  ISO_SLAB_DEPTH_PX,
  ISO_TILE_H,
  ISO_TILE_W,
  ISO_WALL_HEIGHT_PX,
  ISO_WALL_THICKNESS_PX,
  type IsoBoxShade,
  type IsoCanvasContext,
  computeIsoDepthKey,
  drawIsoDiamond,
  drawIsoExtrudedBox,
  drawIsoFloorLightPool,
  drawIsoLine,
  drawIsoParallelogram,
  drawIsoPolygon,
  drawIsoWallSegmentNE,
  drawIsoWallSegmentNW,
  gridToIso,
  renderIsoWallPixelText,
  wallRectToIsoQuad,
  withIsoLighterComposite,
} from './iso-math.js';
import {
  type PixelBounds,
  STUDIO_PALETTE,
  type StudioDepartmentId,
  type TimeOfDayLighting,
  clamp01,
  deriveThreePlaneShade,
  drawPixelRect,
  getDepartmentRamp,
  hexWithAlpha,
  sampleBayer4x4,
} from './palette.js';
import type { StudioFloorStyle } from './room-art.js';

export const ISO_STUDIO_WIDTH_TILES = 18;
export const ISO_STUDIO_HEIGHT_TILES = 14;

export const DEFAULT_ISO_CANVAS_WIDTH = 528;
export const DEFAULT_ISO_CANVAS_HEIGHT = 366;

export type IsoWallSide = 'NW' | 'NE';

export interface IsoWindowSpec {
  readonly id: string;
  readonly roomId: string;
  /** Exterior-only wall constraint: windows are strictly disallowed on interior partitions. */
  readonly wall: IsoWallSide;
  readonly startTile: number;
  readonly lengthTiles: number;
  readonly sillPx: number;
  readonly heightPx: number;
}

export interface IsoDoorwaySpec {
  readonly startTile: number;
  readonly widthTiles: number;
}

export interface IsoRugSpec {
  readonly gx: number;
  readonly gy: number;
  readonly wTiles: number;
  readonly dTiles: number;
  readonly primaryColor: string;
  readonly borderColor: string;
}

export interface IsoLightSource {
  readonly id: string;
  readonly kind: 'pendant' | 'monitor' | 'fridge' | 'neon';
  readonly roomId: string;
  readonly gx: number;
  readonly gy: number;
  readonly rxTiles: number;
  readonly ryTiles: number;
  readonly color: string;
  readonly baseAlpha: number;
}

export interface IsoAcousticSlatStrip {
  readonly wall: IsoWallSide;
  readonly startTile: number;
  readonly lengthTiles: number;
}

export interface IsoWallNeonSign {
  readonly wall: IsoWallSide;
  readonly startTile: number;
  readonly zBottomPx: number;
  readonly text: string;
  readonly color: string;
}

export interface IsoPartitionSegment {
  readonly id: string;
  readonly roomId: string;
  readonly orientation: IsoWallSide;
  readonly gx: number;
  readonly gy: number;
  readonly lengthTiles: number;
  readonly heightPx: number;
  readonly thicknessPx: number;
  readonly accentColor: string;
  readonly neonBadge?: {
    readonly text: string;
    readonly offsetTile: number;
    readonly color: string;
  } | undefined;
  readonly depthKey: number;
}

export interface IsoSuiteSpec {
  readonly id: string;
  readonly departmentId: StudioDepartmentId;
  readonly label: string;
  readonly zone: RoomZone;
  readonly floorStyle: StudioFloorStyle;
  readonly secondaryFloorSplit?: {
    readonly splitGx: number;
    readonly style: StudioFloorStyle;
  } | undefined;
  readonly accentColor: string;
  readonly rug?: IsoRugSpec | undefined;
  readonly doorways: readonly IsoDoorwaySpec[];
  readonly lightSources: readonly IsoLightSource[];
}

export interface IsoStudioLayout {
  readonly id: string;
  readonly name: string;
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly tileW: number;
  readonly tileH: number;
  readonly interiorMinGx: number;
  readonly interiorMaxGx: number;
  readonly interiorMinGy: number;
  readonly interiorMaxGy: number;
  readonly corridorZone: RoomZone;
  readonly rooms: readonly IsoSuiteSpec[];
  readonly windows: readonly IsoWindowSpec[];
  readonly acousticSlats: readonly IsoAcousticSlatStrip[];
  readonly wallSigns: readonly IsoWallNeonSign[];
  readonly partitions: readonly IsoPartitionSegment[];
  readonly lightSources: readonly IsoLightSource[];
}

export interface IsoRoomMetrics {
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly originX: number;
  readonly originY: number;
  readonly scale: number;
  readonly bounds: PixelBounds;
}

export interface IsoRoomRenderOptions {
  readonly originX?: number | undefined;
  readonly originY?: number | undefined;
  readonly canvasWidth?: number | undefined;
  readonly canvasHeight?: number | undefined;
  readonly scale?: number | undefined;
  readonly openFridgeIds?: ReadonlySet<string> | undefined;
  readonly paintBackdrop?: boolean | undefined;
}

interface PartitionBuildInput {
  readonly id: string;
  readonly roomId: string;
  readonly orientation: IsoWallSide;
  readonly gx: number;
  readonly gy: number;
  readonly lengthTiles: number;
  readonly accentColor: string;
  readonly neonBadge?: {
    readonly text: string;
    readonly offsetTile: number;
    readonly color: string;
  } | undefined;
}

function makePartitionSegment(input: PartitionBuildInput): IsoPartitionSegment {
  const wTiles = input.orientation === 'NW' ? input.lengthTiles : 0.25;
  const dTiles = input.orientation === 'NE' ? input.lengthTiles : 0.25;
  return {
    id: input.id,
    roomId: input.roomId,
    orientation: input.orientation,
    gx: input.gx,
    gy: input.gy,
    lengthTiles: input.lengthTiles,
    heightPx: ISO_HALF_WALL_HEIGHT_PX,
    thicknessPx: 4,
    accentColor: input.accentColor,
    neonBadge: input.neonBadge,
    depthKey: computeIsoDepthKey(input.gx, input.gy, wTiles, dTiles, ISO_HALF_WALL_HEIGHT_PX),
  };
}

export function createDefaultIsoStudioLayout(): IsoStudioLayout {
  const coreRamp = getDepartmentRamp('core');
  const qaRamp = getDepartmentRamp('qa');
  const artRamp = getDepartmentRamp('art');
  const soundRamp = getDepartmentRamp('sound');
  const loungeRamp = getDepartmentRamp('lounge');
  const releaseRamp = getDepartmentRamp('release');

  const coreLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-core',
      kind: 'pendant',
      roomId: 'core',
      gx: 4.5,
      gy: 4.5,
      rxTiles: 1.85,
      ryTiles: 1.85,
      color: '#ffd382',
      baseAlpha: 0.34,
    },
    {
      id: 'iso-mon-core-1',
      kind: 'monitor',
      roomId: 'core',
      gx: 2.0,
      gy: 2.35,
      rxTiles: 1.05,
      ryTiles: 1.05,
      color: coreRamp.base,
      baseAlpha: 0.3,
    },
    {
      id: 'iso-mon-core-2',
      kind: 'monitor',
      roomId: 'core',
      gx: 5.0,
      gy: 2.35,
      rxTiles: 1.05,
      ryTiles: 1.05,
      color: STUDIO_PALETTE.screen.cyan,
      baseAlpha: 0.28,
    },
  ];

  const qaLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-qa',
      kind: 'pendant',
      roomId: 'qa',
      gx: 9.5,
      gy: 4.5,
      rxTiles: 1.65,
      ryTiles: 1.65,
      color: '#ffd382',
      baseAlpha: 0.32,
    },
    {
      id: 'iso-mon-qa',
      kind: 'monitor',
      roomId: 'qa',
      gx: 9.0,
      gy: 2.35,
      rxTiles: 1.05,
      ryTiles: 1.05,
      color: qaRamp.base,
      baseAlpha: 0.3,
    },
  ];

  const artLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-art',
      kind: 'pendant',
      roomId: 'art',
      gx: 14.5,
      gy: 4.5,
      rxTiles: 1.65,
      ryTiles: 1.65,
      color: '#ffd382',
      baseAlpha: 0.32,
    },
    {
      id: 'iso-mon-art',
      kind: 'monitor',
      roomId: 'art',
      gx: 14.0,
      gy: 2.35,
      rxTiles: 1.05,
      ryTiles: 1.05,
      color: artRamp.base,
      baseAlpha: 0.3,
    },
  ];

  const soundLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-sound',
      kind: 'pendant',
      roomId: 'sound',
      gx: 3.5,
      gy: 10.5,
      rxTiles: 1.6,
      ryTiles: 1.6,
      color: '#ffd382',
      baseAlpha: 0.32,
    },
    {
      id: 'iso-mon-sound',
      kind: 'monitor',
      roomId: 'sound',
      gx: 2.0,
      gy: 10.35,
      rxTiles: 1.05,
      ryTiles: 1.05,
      color: soundRamp.base,
      baseAlpha: 0.32,
    },
  ];

  const cafeLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-cafe-1',
      kind: 'pendant',
      roomId: 'cafe',
      gx: 7.5,
      gy: 10.5,
      rxTiles: 1.55,
      ryTiles: 1.55,
      color: '#ffc973',
      baseAlpha: 0.34,
    },
    {
      id: 'iso-lamp-cafe-2',
      kind: 'pendant',
      roomId: 'cafe',
      gx: 10.5,
      gy: 10.5,
      rxTiles: 1.6,
      ryTiles: 1.6,
      color: '#ffd68c',
      baseAlpha: 0.34,
    },
    {
      id: 'cafe-fridge',
      kind: 'fridge',
      roomId: 'cafe',
      gx: 6.5,
      gy: 9.2,
      rxTiles: 1.15,
      ryTiles: 1.15,
      color: STUDIO_PALETTE.fridgeGlow.light,
      baseAlpha: 0.38,
    },
  ];

  const opsLights: IsoLightSource[] = [
    {
      id: 'iso-lamp-ops',
      kind: 'pendant',
      roomId: 'ops',
      gx: 14.5,
      gy: 10.5,
      rxTiles: 1.65,
      ryTiles: 1.65,
      color: '#ffd382',
      baseAlpha: 0.32,
    },
    {
      id: 'iso-mon-ops',
      kind: 'monitor',
      roomId: 'ops',
      gx: 14.0,
      gy: 9.35,
      rxTiles: 1.1,
      ryTiles: 1.1,
      color: releaseRamp.base,
      baseAlpha: 0.3,
    },
  ];

  const rooms: IsoSuiteSpec[] = [
    {
      id: 'core',
      departmentId: 'core',
      label: 'CORE',
      zone: { x: 1, y: 1, width: 6, height: 6, floor_style: 'warm_oak_planks', sign_label: 'CORE' },
      floorStyle: 'warm_oak_planks',
      accentColor: coreRamp.base,
      rug: {
        gx: 2,
        gy: 3,
        wTiles: 4,
        dTiles: 3,
        primaryColor: '#192a2f',
        borderColor: coreRamp.shadow,
      },
      doorways: [{ startTile: 3, widthTiles: 2 }],
      lightSources: coreLights,
    },
    {
      id: 'qa',
      departmentId: 'qa',
      label: 'QA',
      zone: { x: 7, y: 1, width: 5, height: 6, floor_style: 'terrazzo_slate', sign_label: 'QA' },
      floorStyle: 'terrazzo_slate',
      accentColor: qaRamp.base,
      rug: {
        gx: 8,
        gy: 3,
        wTiles: 3,
        dTiles: 3,
        primaryColor: '#29241b',
        borderColor: qaRamp.shadow,
      },
      doorways: [{ startTile: 9, widthTiles: 2 }],
      lightSources: qaLights,
    },
    {
      id: 'art',
      departmentId: 'art',
      label: 'ART',
      zone: { x: 12, y: 1, width: 5, height: 6, floor_style: 'warm_oak_planks', sign_label: 'ART' },
      floorStyle: 'warm_oak_planks',
      accentColor: artRamp.base,
      rug: {
        gx: 13,
        gy: 3,
        wTiles: 3,
        dTiles: 3,
        primaryColor: '#332022',
        borderColor: artRamp.shadow,
      },
      doorways: [{ startTile: 14, widthTiles: 2 }],
      lightSources: artLights,
    },
    {
      id: 'sound',
      departmentId: 'sound',
      label: 'SND',
      zone: { x: 1, y: 8, width: 5, height: 5, floor_style: 'studio_concrete', sign_label: 'SND' },
      floorStyle: 'studio_concrete',
      accentColor: soundRamp.base,
      rug: {
        gx: 2,
        gy: 9,
        wTiles: 3,
        dTiles: 3,
        primaryColor: '#232038',
        borderColor: soundRamp.shadow,
      },
      doorways: [{ startTile: 3, widthTiles: 2 }],
      lightSources: soundLights,
    },
    {
      id: 'cafe',
      departmentId: 'lounge',
      label: 'CAFE',
      zone: { x: 6, y: 8, width: 6, height: 5, floor_style: 'checker_kitchen', sign_label: 'CAFE' },
      floorStyle: 'checker_kitchen',
      secondaryFloorSplit: { splitGx: 9, style: 'warm_oak_planks' },
      accentColor: '#f2a85b',
      rug: {
        gx: 9.25,
        gy: 9,
        wTiles: 2.25,
        dTiles: 3,
        primaryColor: '#2e221d',
        borderColor: loungeRamp.shadow,
      },
      doorways: [{ startTile: 7, widthTiles: 4 }],
      lightSources: cafeLights,
    },
    {
      id: 'ops',
      departmentId: 'release',
      label: 'OPS',
      zone: { x: 12, y: 8, width: 5, height: 5, floor_style: 'terrazzo_slate', sign_label: 'OPS' },
      floorStyle: 'terrazzo_slate',
      accentColor: releaseRamp.base,
      rug: {
        gx: 13,
        gy: 9,
        wTiles: 3,
        dTiles: 3,
        primaryColor: '#1a2433',
        borderColor: releaseRamp.shadow,
      },
      doorways: [{ startTile: 13, widthTiles: 2 }],
      lightSources: opsLights,
    },
  ];

  // Exterior-only panoramic windows strictly on NW (gy = 1) and NE (gx = 1) perimeter walls.
  const windows: IsoWindowSpec[] = [
    {
      id: 'win-core-ne',
      roomId: 'core',
      wall: 'NE',
      startTile: 2.0,
      lengthTiles: 3.0,
      sillPx: 14,
      heightPx: 24,
    },
    {
      id: 'win-core-nw',
      roomId: 'core',
      wall: 'NW',
      startTile: 2.25,
      lengthTiles: 2.4,
      sillPx: 14,
      heightPx: 24,
    },
    {
      id: 'win-qa-nw',
      roomId: 'qa',
      wall: 'NW',
      startTile: 7.45,
      lengthTiles: 2.25,
      sillPx: 14,
      heightPx: 24,
    },
    {
      id: 'win-art-nw',
      roomId: 'art',
      wall: 'NW',
      startTile: 12.45,
      lengthTiles: 2.35,
      sillPx: 14,
      heightPx: 24,
    },
    {
      id: 'win-sound-ne',
      roomId: 'sound',
      wall: 'NE',
      startTile: 9.05,
      lengthTiles: 2.2,
      sillPx: 14,
      heightPx: 24,
    },
  ];

  const acousticSlats: IsoAcousticSlatStrip[] = [
    { wall: 'NW', startTile: 1.2, lengthTiles: 0.85 },
    { wall: 'NE', startTile: 8.15, lengthTiles: 0.72 },
  ];

  const wallSigns: IsoWallNeonSign[] = [
    { wall: 'NW', startTile: 4.95, zBottomPx: 26, text: 'CORE', color: coreRamp.base },
    { wall: 'NW', startTile: 10.15, zBottomPx: 26, text: 'QA', color: qaRamp.base },
    { wall: 'NW', startTile: 15.15, zBottomPx: 26, text: 'ART', color: artRamp.base },
    { wall: 'NE', startTile: 11.54, zBottomPx: 26, text: 'SND', color: soundRamp.base },
  ];

  const partitions: IsoPartitionSegment[] = [
    // Upper suite cross-dividers
    makePartitionSegment({
      id: 'part-core-qa',
      roomId: 'core',
      orientation: 'NE',
      gx: 7,
      gy: 1.0,
      lengthTiles: 5.875,
      accentColor: coreRamp.base,
    }),
    makePartitionSegment({
      id: 'part-qa-art',
      roomId: 'qa',
      orientation: 'NE',
      gx: 12,
      gy: 1.0,
      lengthTiles: 5.875,
      accentColor: qaRamp.base,
    }),

    // Upper suite corridor-facing low glass fronts (with open 2-tile doorways)
    makePartitionSegment({
      id: 'part-core-front-left',
      roomId: 'core',
      orientation: 'NW',
      gx: 1.0,
      gy: 7.0,
      lengthTiles: 2.0,
      accentColor: coreRamp.base,
    }),
    makePartitionSegment({
      id: 'part-core-front-right',
      roomId: 'core',
      orientation: 'NW',
      gx: 5.0,
      gy: 7.0,
      lengthTiles: 2.0,
      accentColor: coreRamp.base,
    }),
    makePartitionSegment({
      id: 'part-qa-front-left',
      roomId: 'qa',
      orientation: 'NW',
      gx: 7.0,
      gy: 7.0,
      lengthTiles: 2.0,
      accentColor: qaRamp.base,
    }),
    makePartitionSegment({
      id: 'part-qa-front-right',
      roomId: 'qa',
      orientation: 'NW',
      gx: 11.0,
      gy: 7.0,
      lengthTiles: 1.0,
      accentColor: qaRamp.base,
    }),
    makePartitionSegment({
      id: 'part-art-front-left',
      roomId: 'art',
      orientation: 'NW',
      gx: 12.0,
      gy: 7.0,
      lengthTiles: 2.0,
      accentColor: artRamp.base,
    }),
    makePartitionSegment({
      id: 'part-art-front-right',
      roomId: 'art',
      orientation: 'NW',
      gx: 16.0,
      gy: 7.0,
      lengthTiles: 1.0,
      accentColor: artRamp.base,
    }),

    // Lower suite corridor-facing low glass edges (with open doorways)
    makePartitionSegment({
      id: 'part-sound-corridor-left',
      roomId: 'sound',
      orientation: 'NW',
      gx: 1.0,
      gy: 8.0,
      lengthTiles: 2.0,
      accentColor: soundRamp.base,
    }),
    makePartitionSegment({
      id: 'part-sound-corridor-right',
      roomId: 'sound',
      orientation: 'NW',
      gx: 5.0,
      gy: 8.0,
      lengthTiles: 1.0,
      accentColor: soundRamp.base,
    }),
    makePartitionSegment({
      id: 'part-cafe-corridor-left',
      roomId: 'cafe',
      orientation: 'NW',
      gx: 6.0,
      gy: 8.0,
      lengthTiles: 1.0,
      accentColor: '#f2a85b',
    }),
    makePartitionSegment({
      id: 'part-cafe-corridor-right',
      roomId: 'cafe',
      orientation: 'NW',
      gx: 11.0,
      gy: 8.0,
      lengthTiles: 1.0,
      accentColor: '#f2a85b',
    }),
    makePartitionSegment({
      id: 'part-ops-corridor-left',
      roomId: 'ops',
      orientation: 'NW',
      gx: 12.0,
      gy: 8.0,
      lengthTiles: 1.0,
      accentColor: releaseRamp.base,
    }),
    makePartitionSegment({
      id: 'part-ops-corridor-right',
      roomId: 'ops',
      orientation: 'NW',
      gx: 15.0,
      gy: 8.0,
      lengthTiles: 2.0,
      accentColor: releaseRamp.base,
    }),

    // Lower suite cross-dividers (with CAFE and OPS neon badges facing the viewer)
    makePartitionSegment({
      id: 'part-sound-cafe',
      roomId: 'cafe',
      orientation: 'NE',
      gx: 6.0,
      gy: 8.15,
      lengthTiles: 4.35,
      accentColor: '#f2a85b',
      neonBadge: { text: 'CAFE', offsetTile: 1.0, color: '#f2a85b' },
    }),
    makePartitionSegment({
      id: 'part-cafe-ops',
      roomId: 'ops',
      orientation: 'NE',
      gx: 12.0,
      gy: 8.15,
      lengthTiles: 2.6,
      accentColor: releaseRamp.base,
      neonBadge: { text: 'OPS', offsetTile: 0.6, color: releaseRamp.base },
    }),
  ].sort((a, b) => a.depthKey - b.depthKey);

  const lightSources = [
    ...coreLights,
    ...qaLights,
    ...artLights,
    ...soundLights,
    ...cafeLights,
    ...opsLights,
  ];

  return {
    id: 'bureauhaus-iso-studio',
    name: 'Bureauhaus Isometric Studio HQ',
    widthTiles: ISO_STUDIO_WIDTH_TILES,
    heightTiles: ISO_STUDIO_HEIGHT_TILES,
    tileW: ISO_TILE_W,
    tileH: ISO_TILE_H,
    interiorMinGx: 1,
    interiorMaxGx: 17,
    interiorMinGy: 1,
    interiorMaxGy: 13,
    corridorZone: {
      x: 1,
      y: 7,
      width: 16,
      height: 1,
      floor_style: 'terrazzo_slate',
      sign_label: 'HALL',
    },
    rooms,
    windows,
    acousticSlats,
    wallSigns,
    partitions,
    lightSources,
  };
}

export function getDefaultIsoRoomMetrics(
  layout: Pick<IsoStudioLayout, 'widthTiles' | 'heightTiles'> = {
    widthTiles: ISO_STUDIO_WIDTH_TILES,
    heightTiles: ISO_STUDIO_HEIGHT_TILES,
  },
  options: Pick<
    IsoRoomRenderOptions,
    'canvasWidth' | 'canvasHeight' | 'originX' | 'originY' | 'scale'
  > = {},
): IsoRoomMetrics {
  const scale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale >= 1
      ? Math.round(options.scale)
      : 1;

  const spanWidth = (layout.widthTiles + layout.heightTiles) * ISO_HALF_W * scale;
  const spanHeight =
    ((layout.widthTiles + layout.heightTiles) * ISO_HALF_H +
      ISO_WALL_HEIGHT_PX +
      ISO_SLAB_DEPTH_PX +
      32) *
    scale;

  const canvasWidth =
    options.canvasWidth !== undefined && Number.isFinite(options.canvasWidth)
      ? Math.max(spanWidth + 16 * scale, Math.round(options.canvasWidth))
      : Math.max(DEFAULT_ISO_CANVAS_WIDTH * scale, spanWidth + 16 * scale);

  const canvasHeight =
    options.canvasHeight !== undefined && Number.isFinite(options.canvasHeight)
      ? Math.max(spanHeight + 16 * scale, Math.round(options.canvasHeight))
      : Math.max(DEFAULT_ISO_CANVAS_HEIGHT * scale, spanHeight + 16 * scale);

  const defaultOriginX = Math.round(
    canvasWidth / 2 - ((layout.widthTiles - layout.heightTiles) * ISO_HALF_W * scale) / 2,
  );
  const verticalMidOffset =
    (((layout.widthTiles + layout.heightTiles) * ISO_HALF_H +
      ISO_SLAB_DEPTH_PX +
      12 -
      ISO_WALL_HEIGHT_PX) *
      scale) /
    2;
  const defaultOriginY = Math.round(canvasHeight / 2 - verticalMidOffset);

  const originX =
    options.originX !== undefined && Number.isFinite(options.originX)
      ? Math.round(options.originX)
      : defaultOriginX;
  const originY =
    options.originY !== undefined && Number.isFinite(options.originY)
      ? Math.round(options.originY)
      : defaultOriginY;

  return {
    widthTiles: layout.widthTiles,
    heightTiles: layout.heightTiles,
    canvasWidth,
    canvasHeight,
    originX,
    originY,
    scale,
    bounds: {
      minX: 0,
      minY: 0,
      maxX: canvasWidth,
      maxY: canvasHeight,
    },
  };
}

function resolveSuiteFloorStyle(suite: IsoSuiteSpec, gx: number): StudioFloorStyle {
  if (suite.secondaryFloorSplit && gx >= suite.secondaryFloorSplit.splitGx) {
    return suite.secondaryFloorSplit.style;
  }
  return suite.floorStyle;
}

function getFloorBaseColor(style: StudioFloorStyle): string {
  switch (style) {
    case 'warm_oak_planks':
      return STUDIO_PALETTE.oak.deep;
    case 'terrazzo_slate':
      return STUDIO_PALETTE.slate.deep;
    case 'studio_concrete':
      return '#171b24';
    case 'checker_kitchen':
      return '#11151d';
  }
}

function renderIsoFloorTile(
  ctx: IsoCanvasContext,
  style: StudioFloorStyle,
  tx: number,
  ty: number,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const gx = tx * scale;
  const gy = ty * scale;
  const topPt = gridToIso(gx, gy, 0, originX, originY);

  switch (style) {
    case 'warm_oak_planks': {
      drawIsoDiamond(ctx, topPt.sx, topPt.sy, scale, scale, STUDIO_PALETTE.oak.shadow, STUDIO_PALETTE.oak.deep, bounds);
      const stripCount = 3;
      for (let i = 0; i < stripCount; i += 1) {
        const y0 = (ty + i / stripCount) * scale;
        const y1 = (ty + (i + 1) / stripCount) * scale;
        const toneIdx = (tx + ty + i) % 3;
        const fill =
          toneIdx === 0
            ? STUDIO_PALETTE.oak.mid
            : toneIdx === 1
              ? STUDIO_PALETTE.oak.warm
              : STUDIO_PALETTE.oak.shadow;
        const p0 = gridToIso(gx, y0, 0, originX, originY);
        const p1 = gridToIso(gx + scale, y0, 0, originX, originY);
        const p2 = gridToIso(gx + scale, y1, 0, originX, originY);
        const p3 = gridToIso(gx, y1, 0, originX, originY);
        drawIsoParallelogram(ctx, p0, p1, p2, p3, fill, undefined, bounds);
        drawIsoLine(ctx, p0, p1, STUDIO_PALETTE.oak.highlight, 1);

        // Staggered plank cross-seam
        const seamOffset = (((tx * 5 + ty * 3 + i * 7) % 5) + 1) / 6;
        const sTop = gridToIso(gx + seamOffset * scale, y0, 0, originX, originY);
        const sBot = gridToIso(gx + seamOffset * scale, y1, 0, originX, originY);
        drawIsoLine(ctx, sTop, sBot, STUDIO_PALETTE.oak.deep, 1);
      }
      return;
    }

    case 'terrazzo_slate': {
      drawIsoDiamond(ctx, topPt.sx, topPt.sy, scale, scale, STUDIO_PALETTE.slate.mid, STUDIO_PALETTE.slate.deep, bounds);
      const inset = 0.08 * scale;
      const pN = gridToIso(gx + inset, gy + inset, 0, originX, originY);
      const pE = gridToIso(gx + scale - inset, gy + inset, 0, originX, originY);
      const pW = gridToIso(gx + inset, gy + scale - inset, 0, originX, originY);
      drawIsoLine(ctx, pW, pN, STUDIO_PALETTE.slate.light, 1);
      drawIsoLine(ctx, pN, pE, STUDIO_PALETTE.slate.light, 1);

      const hash = (tx * 19 + ty * 31) % 7;
      const fleckGx = gx + (0.28 + (hash % 3) * 0.18) * scale;
      const fleckGy = gy + (0.34 + (hash % 2) * 0.24) * scale;
      const fleckPt = gridToIso(fleckGx, fleckGy, 0, originX, originY);
      drawIsoDiamond(
        ctx,
        fleckPt.sx,
        fleckPt.sy,
        0.1 * scale,
        0.1 * scale,
        hash % 3 === 0 ? STUDIO_PALETTE.oak.highlight : STUDIO_PALETTE.slate.trim,
        undefined,
        bounds,
      );
      return;
    }

    case 'studio_concrete': {
      const alt = (tx + ty) % 2 === 0;
      const fill = alt ? '#1f2431' : '#1b202b';
      drawIsoDiamond(ctx, topPt.sx, topPt.sy, scale, scale, fill, '#141822', bounds);
      const pN = gridToIso(gx + 0.06 * scale, gy + 0.06 * scale, 0, originX, originY);
      const pE = gridToIso(gx + 0.94 * scale, gy + 0.06 * scale, 0, originX, originY);
      drawIsoLine(ctx, pN, pE, '#2a3142', 1);
      if ((tx * 7 + ty * 11) % 4 === 0) {
        const dot = gridToIso(gx + 0.45 * scale, gy + 0.55 * scale, 0, originX, originY);
        drawIsoDiamond(ctx, dot.sx, dot.sy, 0.14 * scale, 0.08 * scale, '#151923', undefined, bounds);
      }
      return;
    }

    case 'checker_kitchen': {
      const isLight = (tx + ty) % 2 === 0;
      const fill = isLight ? '#2e3647' : '#1a1f2b';
      const shine = isLight ? '#3d475e' : '#242b3a';
      drawIsoDiamond(ctx, topPt.sx, topPt.sy, scale, scale, fill, '#11151d', bounds);
      const pN = gridToIso(gx + 0.1 * scale, gy + 0.1 * scale, 0, originX, originY);
      const pE = gridToIso(gx + 0.9 * scale, gy + 0.1 * scale, 0, originX, originY);
      const pW = gridToIso(gx + 0.1 * scale, gy + 0.9 * scale, 0, originX, originY);
      drawIsoLine(ctx, pW, pN, shine, 1);
      drawIsoLine(ctx, pN, pE, shine, 1);
      return;
    }
  }
}

function renderIsoRug(
  ctx: IsoCanvasContext,
  rug: IsoRugSpec,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const gx = rug.gx * scale;
  const gy = rug.gy * scale;
  const w = rug.wTiles * scale;
  const d = rug.dTiles * scale;

  const topPt = gridToIso(gx, gy, 0, originX, originY);
  drawIsoDiamond(ctx, topPt.sx, topPt.sy, w, d, rug.borderColor, STUDIO_PALETTE.shell.outline, bounds);

  const inset = 0.16 * scale;
  const innerPt = gridToIso(gx + inset, gy + inset, 0, originX, originY);
  drawIsoDiamond(
    ctx,
    innerPt.sx,
    innerPt.sy,
    Math.max(0.2, w - inset * 2),
    Math.max(0.2, d - inset * 2),
    rug.primaryColor,
    undefined,
    bounds,
  );

  // Subtle woven isometric runner bands
  const stripeColor = hexWithAlpha(STUDIO_PALETTE.cream.mid, 0.22);
  for (const offset of [0.28, d / scale - 0.36]) {
    const sy = gy + offset * scale;
    const p0 = gridToIso(gx + inset, sy, 0, originX, originY);
    const p1 = gridToIso(gx + w - inset, sy, 0, originX, originY);
    const p2 = gridToIso(gx + w - inset, sy + 0.1 * scale, 0, originX, originY);
    const p3 = gridToIso(gx + inset, sy + 0.1 * scale, 0, originX, originY);
    drawIsoParallelogram(ctx, p0, p1, p2, p3, stripeColor, undefined, bounds);
  }

  // Tassel fringes along left & right rug borders
  for (let t = 0.25; t < d / scale - 0.15; t += 0.45) {
    const leftBase = gridToIso(gx, gy + t * scale, 0, originX, originY);
    const leftTip = gridToIso(gx - 0.12 * scale, gy + t * scale, 0, originX, originY);
    drawIsoLine(ctx, leftBase, leftTip, STUDIO_PALETTE.cream.mid, 1);

    const rightBase = gridToIso(gx + w, gy + t * scale, 0, originX, originY);
    const rightTip = gridToIso(gx + w + 0.12 * scale, gy + t * scale, 0, originX, originY);
    drawIsoLine(ctx, rightBase, rightTip, STUDIO_PALETTE.cream.mid, 1);
  }
}

function renderCutawaySlabAndDropShadow(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const wallThickTiles = (ISO_WALL_THICKNESS_PX / ISO_HALF_W) * scale;
  const minGx = layout.interiorMinGx * scale - wallThickTiles;
  const minGy = layout.interiorMinGy * scale - wallThickTiles;
  const maxGx = layout.interiorMaxGx * scale;
  const maxGy = layout.interiorMaxGy * scale;
  const slabDepth = ISO_SLAB_DEPTH_PX * scale;

  // Floating museum-diorama drop shadow beneath cutaway slab
  const shadowLayers = [
    { expand: 0.38 * scale, zOffset: -slabDepth - 10 * scale, alpha: 0.16 },
    { expand: 0.2 * scale, zOffset: -slabDepth - 6 * scale, alpha: 0.28 },
    { expand: 0.05 * scale, zOffset: -slabDepth - 3 * scale, alpha: 0.44 },
  ];
  for (const layer of shadowLayers) {
    const sTop = gridToIso(
      minGx - layer.expand,
      minGy - layer.expand,
      layer.zOffset,
      originX,
      originY,
    );
    drawIsoDiamond(
      ctx,
      sTop.sx,
      sTop.sy,
      maxGx - minGx + layer.expand * 2,
      maxGy - minGy + layer.expand * 2,
      `rgba(0, 0, 0, ${layer.alpha.toFixed(2)})`,
      undefined,
      bounds,
    );
  }

  const slabShade = deriveThreePlaneShade('#252c3d');
  const trimShade = deriveThreePlaneShade(STUDIO_PALETTE.walnut.warm);

  // SW front-left extruded slab edge (lit plane along +gx at gy = maxGy)
  const drawSwBand = (zTop: number, zBot: number, color: string) => {
    drawIsoParallelogram(
      ctx,
      gridToIso(minGx, maxGy, zTop, originX, originY),
      gridToIso(maxGx, maxGy, zTop, originX, originY),
      gridToIso(maxGx, maxGy, zBot, originX, originY),
      gridToIso(minGx, maxGy, zBot, originX, originY),
      color,
      undefined,
      bounds,
    );
  };
  drawSwBand(0, -2.5 * scale, trimShade.left);
  drawSwBand(-2.5 * scale, -9.5 * scale, slabShade.left);
  drawSwBand(-9.5 * scale, -slabDepth, STUDIO_PALETTE.shell.frame);

  // SE front-right extruded slab edge (cool-indigo shaded plane along +gy at gx = maxGx)
  const drawSeBand = (zTop: number, zBot: number, color: string) => {
    drawIsoParallelogram(
      ctx,
      gridToIso(maxGx, minGy, zTop, originX, originY),
      gridToIso(maxGx, maxGy, zTop, originX, originY),
      gridToIso(maxGx, maxGy, zBot, originX, originY),
      gridToIso(maxGx, minGy, zBot, originX, originY),
      color,
      undefined,
      bounds,
    );
  };
  drawSeBand(0, -2.5 * scale, trimShade.right);
  drawSeBand(-2.5 * scale, -9.5 * scale, slabShade.right);
  drawSeBand(-9.5 * scale, -slabDepth, STUDIO_PALETTE.shell.dark);

  // Architectural slab expansion joints every 2 tiles
  for (let gx = layout.interiorMinGx + 2; gx < layout.interiorMaxGx; gx += 2) {
    drawIsoLine(
      ctx,
      gridToIso(gx * scale, maxGy, -2.5 * scale, originX, originY),
      gridToIso(gx * scale, maxGy, -slabDepth, originX, originY),
      STUDIO_PALETTE.shell.outline,
      1,
    );
  }
  for (let gy = layout.interiorMinGy + 2; gy < layout.interiorMaxGy; gy += 2) {
    drawIsoLine(
      ctx,
      gridToIso(maxGx, gy * scale, -2.5 * scale, originX, originY),
      gridToIso(maxGx, gy * scale, -slabDepth, originX, originY),
      STUDIO_PALETTE.shell.outline,
      1,
    );
  }

  // Crisp walnut top rim highlights & dark silhouette outlines
  drawIsoLine(
    ctx,
    gridToIso(minGx, maxGy, 0, originX, originY),
    gridToIso(maxGx, maxGy, 0, originX, originY),
    trimShade.rim,
    1,
  );
  drawIsoLine(
    ctx,
    gridToIso(maxGx, maxGy, 0, originX, originY),
    gridToIso(maxGx, minGy, 0, originX, originY),
    trimShade.left,
    1,
  );
  drawIsoLine(
    ctx,
    gridToIso(maxGx, maxGy, 0, originX, originY),
    gridToIso(maxGx, maxGy, -slabDepth, originX, originY),
    STUDIO_PALETTE.shell.outline,
    1,
  );
  drawIsoLine(
    ctx,
    gridToIso(minGx, maxGy, -slabDepth, originX, originY),
    gridToIso(maxGx, maxGy, -slabDepth, originX, originY),
    STUDIO_PALETTE.shell.outline,
    1,
  );
  drawIsoLine(
    ctx,
    gridToIso(maxGx, maxGy, -slabDepth, originX, originY),
    gridToIso(maxGx, minGy, -slabDepth, originX, originY),
    STUDIO_PALETTE.shell.outline,
    1,
  );
}

interface PanoramaWindowSpan {
  readonly totalPanoTiles: number;
  readonly winPanoLeft: number;
  readonly winPanoRight: number;
  readonly toLocalTile: (panoTile: number) => number;
}

function getWindowPanoramaSpan(win: IsoWindowSpec, layout: IsoStudioLayout): PanoramaWindowSpan {
  const neTiles = Math.max(0, layout.interiorMaxGy - layout.interiorMinGy);
  const nwTiles = Math.max(0, layout.interiorMaxGx - layout.interiorMinGx);
  const totalPanoTiles = Math.max(1, neTiles + nwTiles);

  if (win.wall === 'NE') {
    const winEndTile = win.startTile + win.lengthTiles;
    return {
      totalPanoTiles,
      winPanoLeft: layout.interiorMaxGy - winEndTile,
      winPanoRight: layout.interiorMaxGy - win.startTile,
      toLocalTile: (panoTile) => layout.interiorMaxGy - panoTile,
    };
  }

  return {
    totalPanoTiles,
    winPanoLeft: neTiles + (win.startTile - layout.interiorMinGx),
    winPanoRight: neTiles + (win.startTile + win.lengthTiles - layout.interiorMinGx),
    toLocalTile: (panoTile) => layout.interiorMinGx + (panoTile - neTiles),
  };
}

function renderIsoSkylineWindow(
  ctx: IsoCanvasContext,
  win: IsoWindowSpec,
  wallCoord: number,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick: number,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const uStart = win.startTile * scale;
  const uSpan = win.lengthTiles * scale;
  const sill = win.sillPx * scale;
  const winH = win.heightPx * scale;
  const framePad = 0.08 * scale;
  const framePadZ = 1.8 * scale;

  // Outer recessed steel frame + warm top sill highlight
  const outer = wallRectToIsoQuad(
    win.wall,
    wallCoord,
    uStart - framePad,
    uSpan + framePad * 2,
    sill - framePadZ,
    winH + framePadZ * 2,
    originX,
    originY,
  );
  drawIsoParallelogram(ctx, outer[0], outer[1], outer[2], outer[3], STUDIO_PALETTE.steel.shadow, STUDIO_PALETTE.shell.outline, bounds);

  // Recessed interior windowsill ledge
  const sillQuad = wallRectToIsoQuad(
    win.wall,
    wallCoord,
    uStart - framePad,
    uSpan + framePad * 2,
    sill - framePadZ,
    2.2 * scale,
    originX,
    originY,
  );
  drawIsoParallelogram(ctx, sillQuad[0], sillQuad[1], sillQuad[2], sillQuad[3], STUDIO_PALETTE.steel.light, undefined, bounds);

  // 4-stop vertical pixel sky gradient in 2:1 wall skew (top -> bottom)
  for (let b = 0; b < 4; b += 1) {
    const color = timeState.skyGradient[b] ?? timeState.skyGradient[0];
    const bandTopRatio = 1 - b / 4;
    const bandBotRatio = 1 - (b + 1) / 4;
    const bandZBot = sill + bandBotRatio * winH;
    const bandZHeight = (bandTopRatio - bandBotRatio) * winH;
    const q = wallRectToIsoQuad(
      win.wall,
      wallCoord,
      uStart,
      uSpan,
      bandZBot,
      bandZHeight,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, q[0], q[1], q[2], q[3], color, undefined, bounds);
  }

  // Horizon atmospheric band at lower glass
  const horizonQuad = wallRectToIsoQuad(
    win.wall,
    wallCoord,
    uStart,
    uSpan,
    sill,
    winH * 0.22,
    originX,
    originY,
  );
  drawIsoParallelogram(
    ctx,
    horizonQuad[0],
    horizonQuad[1],
    horizonQuad[2],
    horizonQuad[3],
    hexWithAlpha(timeState.horizonGlow, 0.36),
    undefined,
    bounds,
  );

  // Twinkling stars
  if (timeState.starIntensity > 0.05) {
    const starCount = 7;
    for (let i = 0; i < starCount; i += 1) {
      const su = uStart + (((i * 17 + Math.round(win.startTile * 7)) % 84) / 100) * uSpan * 0.88 + 0.06 * uSpan;
      const sz = sill + (0.48 + ((i * 13) % 42) / 100) * winH;
      const twinkle = (Math.floor(frameTick / 10) + i) % 5 === 0 ? 0.45 : 1.0;
      const sq = wallRectToIsoQuad(
        win.wall,
        wallCoord,
        su,
        0.06 * scale,
        sz,
        1.2 * scale,
        originX,
        originY,
      );
      drawIsoParallelogram(
        ctx,
        sq[0],
        sq[1],
        sq[2],
        sq[3],
        hexWithAlpha('#fff9e6', Math.min(1, timeState.starIntensity * twinkle)),
        undefined,
        bounds,
      );
    }
  }

  // Shared building-wide NW + NE exterior panorama projection for sun/moon + wind
  const pano = getWindowPanoramaSpan(win, layout);
  const celPanoTile = clamp01(timeState.celestialX) * pano.totalPanoTiles;

  if (celPanoTile >= pano.winPanoLeft && celPanoTile < pano.winPanoRight) {
    const celCenterU = pano.toLocalTile(celPanoTile) * scale;
    const celZ = sill + (1 - clamp01(timeState.celestialY)) * winH * 0.56 + winH * 0.28;
    const uEnd = uStart + uSpan;
    const zTop = sill + winH;

    const drawWindowClampedRect = (
      rectU: number,
      rectWidth: number,
      rectZ: number,
      rectHeight: number,
      color: string,
    ) => {
      const clampedU0 = Math.max(uStart, rectU);
      const clampedU1 = Math.min(uEnd, rectU + rectWidth);
      const clampedZ0 = Math.max(sill, rectZ);
      const clampedZ1 = Math.min(zTop, rectZ + rectHeight);
      if (clampedU1 <= clampedU0 || clampedZ1 <= clampedZ0) return;
      const quad = wallRectToIsoQuad(
        win.wall,
        wallCoord,
        clampedU0,
        clampedU1 - clampedU0,
        clampedZ0,
        clampedZ1 - clampedZ0,
        originX,
        originY,
      );
      drawIsoParallelogram(ctx, quad[0], quad[1], quad[2], quad[3], color, undefined, bounds);
    };

    drawWindowClampedRect(
      celCenterU - 0.13 * scale,
      0.26 * scale,
      celZ - 1.5 * scale,
      5.5 * scale,
      hexWithAlpha(timeState.celestialHaloColor, 0.36),
    );
    drawWindowClampedRect(
      celCenterU - 0.07 * scale,
      0.14 * scale,
      celZ,
      3 * scale,
      timeState.celestialColor,
    );
    if (timeState.celestialBody === 'moon') {
      // Keep crescent shadow side facing screen-right on both NW (+gx) and NE (+gy) walls.
      const cutU = win.wall === 'NE' ? celCenterU - 0.07 * scale : celCenterU - 0.01 * scale;
      drawWindowClampedRect(
        cutU,
        0.08 * scale,
        celZ + 0.8 * scale,
        1.8 * scale,
        timeState.skyGradient[0],
      );
    }
  }

  // Drifting stylized clouds (unified left-to-right screen-space wind across NW & NE walls)
  const cw = Math.min(0.45 * scale, uSpan * 0.24);
  const cloudTravelSpan = Math.max(0, uSpan - cw - 0.08 * uSpan);
  const rawDrift = frameTick * 0.008 + timeState.cloudDriftOffset + pano.winPanoLeft * 0.07;
  for (let c = 0; c < 2; c += 1) {
    const screenPhase = (((rawDrift + c * 0.5) % 1) + 1) % 1;
    const localProgress = win.wall === 'NE' ? 1 - screenPhase : screenPhase;
    const cu = uStart + 0.04 * uSpan + localProgress * cloudTravelSpan;
    const cz = sill + winH * (0.64 - c * 0.14);
    const cloudBase = wallRectToIsoQuad(win.wall, wallCoord, cu, cw, cz, 2.0 * scale, originX, originY);
    drawIsoParallelogram(ctx, cloudBase[0], cloudBase[1], cloudBase[2], cloudBase[3], timeState.cloudColor, undefined, bounds);
    const cloudTop = wallRectToIsoQuad(
      win.wall,
      wallCoord,
      cu + cw * 0.2,
      cw * 0.6,
      cz + 1.8 * scale,
      1.2 * scale,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, cloudTop[0], cloudTop[1], cloudTop[2], cloudTop[3], timeState.cloudHighlightColor, undefined, bounds);
  }

  // Distant skyscraper city skyline silhouettes + lit office pixels
  const towerCount = 6;
  const towerStep = uSpan / towerCount;
  for (let t = 0; t < towerCount; t += 1) {
    const tu = uStart + t * towerStep;
    const tw = towerStep * 0.84;
    const thRatio = 0.28 + ((t * 7 + Math.round(win.startTile * 3)) % 5) * 0.09;
    const th = winH * thRatio;

    const towerQuad = wallRectToIsoQuad(win.wall, wallCoord, tu, tw, sill, th, originX, originY);
    drawIsoParallelogram(ctx, towerQuad[0], towerQuad[1], towerQuad[2], towerQuad[3], timeState.skylineSilhouetteColor, undefined, bounds);

    const roofQuad = wallRectToIsoQuad(
      win.wall,
      wallCoord,
      tu,
      tw,
      sill + th - 1.1 * scale,
      1.1 * scale,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, roofQuad[0], roofQuad[1], roofQuad[2], roofQuad[3], timeState.skylineHighlightColor, undefined, bounds);

    // Rooftop antenna & blinking night beacon
    if (t % 2 === 1) {
      const antU = tu + tw * 0.46;
      const antQ = wallRectToIsoQuad(
        win.wall,
        wallCoord,
        antU,
        0.04 * scale,
        sill + th,
        2.5 * scale,
        originX,
        originY,
      );
      drawIsoParallelogram(ctx, antQ[0], antQ[1], antQ[2], antQ[3], timeState.skylineHighlightColor, undefined, bounds);
      if (timeState.skylineWindowLitRatio > 0.35 && Math.floor(frameTick / 16 + t) % 2 === 0) {
        const beaconQ = wallRectToIsoQuad(
          win.wall,
          wallCoord,
          antU,
          0.045 * scale,
          sill + th + 2.4 * scale,
          1.1 * scale,
          originX,
          originY,
        );
        drawIsoParallelogram(ctx, beaconQ[0], beaconQ[1], beaconQ[2], beaconQ[3], '#ff6659', undefined, bounds);
      }
    }

    // Lit skyscraper window dots
    for (let r = 1; r <= 3; r += 1) {
      const wz = sill + (r * th) / 4.2;
      if (wz >= sill + th - 1.6 * scale) continue;
      for (let c = 0; c < 2; c += 1) {
        const seed = (t * 23 + r * 17 + c * 31 + Math.round(win.startTile * 5)) % 100;
        if (seed < timeState.skylineWindowLitRatio * 100) {
          const wu = tu + tw * (0.22 + c * 0.44);
          const wColor =
            timeState.skylineWindowColors[(t + r + c) % 3] ?? timeState.skylineWindowColors[0];
          const winDot = wallRectToIsoQuad(
            win.wall,
            wallCoord,
            wu,
            0.055 * scale,
            wz,
            1.1 * scale,
            originX,
            originY,
          );
          drawIsoParallelogram(ctx, winDot[0], winDot[1], winDot[2], winDot[3], wColor, undefined, bounds);
        }
      }
    }
  }

  // Steel window mullions & diagonal glass specular glint
  const mullionCount = Math.max(1, Math.floor(win.lengthTiles) - 1);
  for (let m = 1; m <= mullionCount; m += 1) {
    const mu = uStart + (m * uSpan) / (mullionCount + 1);
    const mullionQuad = wallRectToIsoQuad(
      win.wall,
      wallCoord,
      mu,
      0.055 * scale,
      sill,
      winH,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, mullionQuad[0], mullionQuad[1], mullionQuad[2], mullionQuad[3], STUDIO_PALETTE.steel.shadow, undefined, bounds);
  }

  const glintQuad = wallRectToIsoQuad(
    win.wall,
    wallCoord,
    uStart + 0.14 * scale,
    0.09 * scale,
    sill + winH * 0.36,
    winH * 0.48,
    originX,
    originY,
  );
  drawIsoParallelogram(
    ctx,
    glintQuad[0],
    glintQuad[1],
    glintQuad[2],
    glintQuad[3],
    hexWithAlpha(STUDIO_PALETTE.glass.specular, 0.22),
    undefined,
    bounds,
  );
}

interface IsoWallSconceSpec {
  readonly wall: IsoWallSide;
  readonly tileCoord: number;
  readonly zBottomPx: number;
  readonly color: string;
}

const ISO_WALL_SCONCES: readonly IsoWallSconceSpec[] = [
  { wall: 'NW', tileCoord: 7.02, zBottomPx: 26, color: '#ffd382' },
  { wall: 'NW', tileCoord: 11.55, zBottomPx: 26, color: '#ffd382' },
  { wall: 'NW', tileCoord: 16.58, zBottomPx: 26, color: '#ffd382' },
  { wall: 'NE', tileCoord: 5.55, zBottomPx: 26, color: '#ffd382' },
  { wall: 'NE', tileCoord: 7.35, zBottomPx: 26, color: '#ffd382' },
];

function renderBackPerimeterWalls(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick: number,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const wallHeight = ISO_WALL_HEIGHT_PX * scale;
  const wallThickness = ISO_WALL_THICKNESS_PX * scale;
  const wallThickTiles = (wallThickness / ISO_HALF_W);
  const minGx = layout.interiorMinGx * scale;
  const minGy = layout.interiorMinGy * scale;
  const nwLen = (layout.interiorMaxGx - layout.interiorMinGx) * scale;
  const neLen = (layout.interiorMaxGy - layout.interiorMinGy) * scale;

  const wallBaseShade = deriveThreePlaneShade('#2b3346');
  const wallShade: IsoBoxShade = {
    top: wallBaseShade.top,
    left: '#2d3549',
    right: wallBaseShade.right,
    rim: wallBaseShade.rim,
    outline: STUDIO_PALETTE.shell.outline,
  };

  // Back NW wall (along +gx at gy = 1 -> shaded plane) and NE wall (along +gy at gx = 1 -> lit plane)
  drawIsoWallSegmentNW(
    ctx,
    minGx,
    minGy,
    nwLen,
    wallHeight,
    wallThickness,
    originX,
    originY,
    wallShade,
    {
      showEndCap: true,
      endCapColor: '#374159',
      outline: STUDIO_PALETTE.shell.outline,
      bounds,
    },
  );
  drawIsoWallSegmentNE(
    ctx,
    minGx,
    minGy,
    neLen,
    wallHeight,
    wallThickness,
    originX,
    originY,
    wallShade,
    {
      showEndCap: true,
      endCapColor: '#1f2538',
      outline: STUDIO_PALETTE.shell.outline,
      bounds,
    },
  );

  // Corner cap diamond joining NW and NE cutaway top rims cleanly at (1, 1)
  const cornerOuter = gridToIso(minGx - wallThickTiles, minGy - wallThickTiles, wallHeight, originX, originY);
  drawIsoDiamond(
    ctx,
    cornerOuter.sx,
    cornerOuter.sy,
    wallThickTiles,
    wallThickTiles,
    wallShade.top,
    STUDIO_PALETTE.shell.outline,
    bounds,
  );

  // Walnut baseboard & oak chair-rail molding along both interior back walls
  const renderWallTrim = (wall: IsoWallSide, wallCoord: number, startU: number, spanU: number) => {
    const baseColor = wall === 'NE' ? STUDIO_PALETTE.walnut.mid : STUDIO_PALETTE.walnut.shadow;
    const railColor = wall === 'NE' ? STUDIO_PALETTE.oak.highlight : STUDIO_PALETTE.oak.mid;
    const baseQ = wallRectToIsoQuad(wall, wallCoord, startU, spanU, 0, 5 * scale, originX, originY);
    drawIsoParallelogram(ctx, baseQ[0], baseQ[1], baseQ[2], baseQ[3], baseColor, undefined, bounds);
    const railQ = wallRectToIsoQuad(wall, wallCoord, startU, spanU, 5 * scale, 1.4 * scale, originX, originY);
    drawIsoParallelogram(ctx, railQ[0], railQ[1], railQ[2], railQ[3], railColor, undefined, bounds);
  };
  renderWallTrim('NW', minGy, minGx, nwLen);
  renderWallTrim('NE', minGx, minGy, neLen);

  // Cutaway exposed baseboard cross-section detail at both cutaway ends
  const nwEndX = layout.interiorMaxGx * scale;
  const nwBaseEnd = [
    gridToIso(nwEndX, minGy, 5 * scale, originX, originY),
    gridToIso(nwEndX, minGy - wallThickTiles, 5 * scale, originX, originY),
    gridToIso(nwEndX, minGy - wallThickTiles, 0, originX, originY),
    gridToIso(nwEndX, minGy, 0, originX, originY),
  ] as const;
  drawIsoParallelogram(ctx, nwBaseEnd[0], nwBaseEnd[1], nwBaseEnd[2], nwBaseEnd[3], STUDIO_PALETTE.walnut.warm, undefined, bounds);

  const neEndY = layout.interiorMaxGy * scale;
  const neBaseEnd = [
    gridToIso(minGx - wallThickTiles, neEndY, 5 * scale, originX, originY),
    gridToIso(minGx, neEndY, 5 * scale, originX, originY),
    gridToIso(minGx, neEndY, 0, originX, originY),
    gridToIso(minGx - wallThickTiles, neEndY, 0, originX, originY),
  ] as const;
  drawIsoParallelogram(ctx, neBaseEnd[0], neBaseEnd[1], neBaseEnd[2], neBaseEnd[3], STUDIO_PALETTE.walnut.deep, undefined, bounds);

  // Acoustic walnut wood slat accent panels
  for (const strip of layout.acousticSlats) {
    const wallCoord = strip.wall === 'NW' ? minGy : minGx;
    const slatCount = Math.max(3, Math.floor(strip.lengthTiles * 8));
    const stepU = (strip.lengthTiles * scale) / slatCount;
    for (let i = 0; i < slatCount; i += 1) {
      const su = strip.startTile * scale + i * stepU;
      const slatColor = i % 2 === 0 ? STUDIO_PALETTE.walnut.warm : STUDIO_PALETTE.walnut.shadow;
      const slatQ = wallRectToIsoQuad(
        strip.wall,
        wallCoord,
        su,
        stepU * 0.72,
        7 * scale,
        34 * scale,
        originX,
        originY,
      );
      drawIsoParallelogram(ctx, slatQ[0], slatQ[1], slatQ[2], slatQ[3], slatColor, undefined, bounds);
    }
  }

  // Exterior-only panoramic skyline windows (strictly NW & NE perimeter walls)
  for (const win of layout.windows) {
    const wallCoord = win.wall === 'NW' ? minGy : minGx;
    renderIsoSkylineWindow(ctx, win, wallCoord, layout, timeState, frameTick, originX, originY, scale, bounds);
  }

  // Architectural brass & slate wall sconce fixtures along open NW/NE wall piers
  for (const sconce of ISO_WALL_SCONCES) {
    const wallCoord = sconce.wall === 'NW' ? minGy : minGx;
    const u = sconce.tileCoord * scale;
    const z0 = sconce.zBottomPx * scale;
    const plateQ = wallRectToIsoQuad(
      sconce.wall,
      wallCoord,
      u,
      0.16 * scale,
      z0,
      7 * scale,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, plateQ[0], plateQ[1], plateQ[2], plateQ[3], STUDIO_PALETTE.brass.mid, STUDIO_PALETTE.shell.outline, bounds);

    const shadeQ = wallRectToIsoQuad(
      sconce.wall,
      wallCoord,
      u - 0.03 * scale,
      0.22 * scale,
      z0 + 2 * scale,
      3.5 * scale,
      originX,
      originY,
    );
    drawIsoParallelogram(ctx, shadeQ[0], shadeQ[1], shadeQ[2], shadeQ[3], STUDIO_PALETTE.slate.deep, STUDIO_PALETTE.shell.outline, bounds);

    const bulbColor =
      timeState.lampGlowStrength > 0.3 ? '#fff3cf' : STUDIO_PALETTE.brass.glint;
    for (const zTip of [z0 + 1 * scale, z0 + 5.5 * scale]) {
      const tipQ = wallRectToIsoQuad(
        sconce.wall,
        wallCoord,
        u + 0.03 * scale,
        0.1 * scale,
        zTip,
        1.1 * scale,
        originX,
        originY,
      );
      drawIsoParallelogram(ctx, tipQ[0], tipQ[1], tipQ[2], tipQ[3], bulbColor, undefined, bounds);
    }
  }

  // Glowing isometric neon department plaques on NW & NE walls
  for (const sign of layout.wallSigns) {
    const wallCoord = sign.wall === 'NW' ? minGy : minGx;
    renderIsoWallPixelText(
      ctx,
      sign.wall,
      wallCoord,
      sign.startTile * scale,
      sign.zBottomPx * scale,
      sign.text,
      sign.color,
      STUDIO_PALETTE.shell.dark,
      hexWithAlpha(sign.color, 0.28 * timeState.neonGlowStrength),
      originX,
      originY,
      0.11 * scale,
      1.8 * scale,
      bounds,
    );
  }
}

export function renderIsoPartitionSegment(
  ctx: IsoCanvasContext,
  seg: IsoPartitionSegment,
  originX: number,
  originY: number,
  scale = 1,
  neonGlowStrength = 0.8,
  bounds?: PixelBounds,
): void {
  const gx = seg.gx * scale;
  const gy = seg.gy * scale;
  const length = seg.lengthTiles * scale;
  const totalH = seg.heightPx * scale;
  const kneeH = 7 * scale;
  const capH = 2.5 * scale;
  const glassBottom = kneeH;
  const glassH = Math.max(4 * scale, totalH - kneeH - capH);
  const thickness = seg.thicknessPx * scale;

  const kneeShade = deriveThreePlaneShade('#1e2534');
  const railShade = deriveThreePlaneShade(STUDIO_PALETTE.steel.mid);

  const drawSegmentLayer = (
    zBottom: number,
    height: number,
    shade: IsoBoxShade,
    outline?: string,
  ) => {
    const thickTiles = thickness / ISO_HALF_W;
    const halfT = thickTiles * 0.5;
    const boxGx = seg.orientation === 'NW' ? gx : gx - halfT;
    const boxGy = seg.orientation === 'NW' ? gy - halfT : gy;
    const boxW = seg.orientation === 'NW' ? length : thickTiles;
    const boxD = seg.orientation === 'NW' ? thickTiles : length;

    // Align partition plane shading with back walls: NW long face is shaded, NE long face is lit.
    drawIsoExtrudedBox(
      ctx,
      boxGx,
      boxGy,
      zBottom,
      boxW,
      boxD,
      height,
      originX,
      originY,
      {
        top: shade.top,
        left: shade.right,
        right: shade.left,
        rim: shade.rim,
        outline,
      },
      bounds,
    );
  };

  // 1. Solid architectural knee-wall base
  drawSegmentLayer(0, kneeH, kneeShade, STUDIO_PALETTE.shell.outline);

  // 2. Translucent tinted architectural glass panel
  const glassShade: IsoBoxShade = {
    top: hexWithAlpha(STUDIO_PALETTE.glass.glint, 0.34),
    left: hexWithAlpha(STUDIO_PALETTE.glass.mid, 0.44),
    right: hexWithAlpha(STUDIO_PALETTE.glass.tint, 0.48),
    rim: hexWithAlpha(STUDIO_PALETTE.glass.specular, 0.35),
  };
  drawSegmentLayer(glassBottom, glassH, glassShade);

  // Subtle vertical steel mullions along glass
  const mullionStep = 1.5;
  for (let u = mullionStep; u < seg.lengthTiles - 0.25; u += mullionStep) {
    const mx = (seg.orientation === 'NW' ? seg.gx + u : seg.gx) * scale;
    const my = (seg.orientation === 'NE' ? seg.gy + u : seg.gy) * scale;
    drawIsoLine(
      ctx,
      gridToIso(mx, my, glassBottom, originX, originY),
      gridToIso(mx, my, glassBottom + glassH, originX, originY),
      STUDIO_PALETTE.steel.shadow,
      1,
    );
  }

  // 3. Brushed steel handrail top cap
  drawSegmentLayer(glassBottom + glassH, capH, railShade, STUDIO_PALETTE.shell.outline);

  // 4. Optional partition-mounted neon badge (e.g., CAFE / OPS)
  if (seg.neonBadge) {
    const wallCoord = seg.orientation === 'NW' ? gy : gx;
    const uBase = (seg.orientation === 'NW' ? seg.gx : seg.gy) + seg.neonBadge.offsetTile;
    renderIsoWallPixelText(
      ctx,
      seg.orientation,
      wallCoord + (thickness / ISO_HALF_W) * 0.52,
      uBase * scale,
      2.5 * scale,
      seg.neonBadge.text,
      seg.neonBadge.color,
      STUDIO_PALETTE.shell.dark,
      hexWithAlpha(seg.neonBadge.color, 0.26 * neonGlowStrength),
      originX,
      originY,
      0.1 * scale,
      1.5 * scale,
      bounds,
    );
  }
}

export function renderIsoFloorAndShell(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: IsoRoomRenderOptions = {},
): IsoRoomMetrics {
  const metrics = getDefaultIsoRoomMetrics(layout, options);
  const { originX, originY, scale, bounds } = metrics;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  if (options.paintBackdrop !== false) {
    drawPixelRect(ctx, 0, 0, metrics.canvasWidth, metrics.canvasHeight, STUDIO_PALETTE.shell.void, bounds);
  }

  // 1. Floating drop shadow & 14px cutaway slab edges
  renderCutawaySlabAndDropShadow(ctx, layout, originX, originY, scale, bounds);

  // 2. Solid floor base diamond to eliminate Canvas 2D anti-aliased seams
  const floorStart = gridToIso(
    layout.interiorMinGx * scale,
    layout.interiorMinGy * scale,
    0,
    originX,
    originY,
  );
  drawIsoDiamond(
    ctx,
    floorStart.sx,
    floorStart.sy,
    (layout.interiorMaxGx - layout.interiorMinGx) * scale,
    (layout.interiorMaxGy - layout.interiorMinGy) * scale,
    STUDIO_PALETTE.slate.deep,
    undefined,
    bounds,
  );

  // 3. Corridor floor tiles
  for (
    let ty = layout.corridorZone.y;
    ty < layout.corridorZone.y + layout.corridorZone.height;
    ty += 1
  ) {
    for (
      let tx = layout.corridorZone.x;
      tx < layout.corridorZone.x + layout.corridorZone.width;
      tx += 1
    ) {
      renderIsoFloorTile(ctx, 'terrazzo_slate', tx, ty, originX, originY, scale, bounds);
    }
  }

  // 4. Suite floors, department rugs, and doorway threshold indicators
  for (const room of layout.rooms) {
    const floorTop = gridToIso(room.zone.x * scale, room.zone.y * scale, 0, originX, originY);
    drawIsoDiamond(
      ctx,
      floorTop.sx,
      floorTop.sy,
      room.zone.width * scale,
      room.zone.height * scale,
      getFloorBaseColor(room.floorStyle),
      undefined,
      bounds,
    );

    for (let ty = room.zone.y; ty < room.zone.y + room.zone.height; ty += 1) {
      for (let tx = room.zone.x; tx < room.zone.x + room.zone.width; tx += 1) {
        const style = resolveSuiteFloorStyle(room, tx);
        renderIsoFloorTile(ctx, style, tx, ty, originX, originY, scale, bounds);
      }
    }

    if (room.rug) {
      renderIsoRug(ctx, room.rug, originX, originY, scale, bounds);
    }

    // Subtle doorway threshold glow strip on the corridor edge
    const thresholdGy = room.zone.y < layout.corridorZone.y ? layout.corridorZone.y : room.zone.y;
    for (const door of room.doorways) {
      const dGx = door.startTile * scale;
      const dGy = thresholdGy * scale;
      const dW = door.widthTiles * scale;
      const strip = [
        gridToIso(dGx, dGy - 0.08 * scale, 0, originX, originY),
        gridToIso(dGx + dW, dGy - 0.08 * scale, 0, originX, originY),
        gridToIso(dGx + dW, dGy + 0.08 * scale, 0, originX, originY),
        gridToIso(dGx, dGy + 0.08 * scale, 0, originX, originY),
      ] as const;
      drawIsoParallelogram(
        ctx,
        strip[0],
        strip[1],
        strip[2],
        strip[3],
        hexWithAlpha(room.accentColor, 0.45),
        undefined,
        bounds,
      );
    }
  }

  // 5. Tall 48px cutaway back perimeter walls, windows, slats, and neon wall badges
  renderBackPerimeterWalls(ctx, layout, timeState, tick, originX, originY, scale, bounds);

  return metrics;
}

export function renderIsoAmbientOcclusion(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  options: IsoRoomRenderOptions = {},
): void {
  const metrics = getDefaultIsoRoomMetrics(layout, options);
  const { originX, originY, scale, bounds } = metrics;

  const minGx = layout.interiorMinGx * scale;
  const maxGx = layout.interiorMaxGx * scale;
  const minGy = layout.interiorMinGy * scale;
  const maxGy = layout.interiorMaxGy * scale;
  const wallH = ISO_WALL_HEIGHT_PX * scale;

  // 1. Deep vertical L-corner shadow where NW and NE walls meet at (1, 1)
  const cornerBands = [
    { span: 0.42 * scale, alpha: 0.22 },
    { span: 0.18 * scale, alpha: 0.36 },
  ];
  for (const band of cornerBands) {
    const color = `rgba(7, 10, 22, ${band.alpha.toFixed(2)})`;
    const nwStrip = [
      gridToIso(minGx, minGy, wallH, originX, originY),
      gridToIso(minGx + band.span, minGy, wallH, originX, originY),
      gridToIso(minGx + band.span, minGy, 0, originX, originY),
      gridToIso(minGx, minGy, 0, originX, originY),
    ] as const;
    drawIsoParallelogram(ctx, nwStrip[0], nwStrip[1], nwStrip[2], nwStrip[3], color, undefined, bounds);

    const neStrip = [
      gridToIso(minGx, minGy, wallH, originX, originY),
      gridToIso(minGx, minGy + band.span, wallH, originX, originY),
      gridToIso(minGx, minGy + band.span, 0, originX, originY),
      gridToIso(minGx, minGy, 0, originX, originY),
    ] as const;
    drawIsoParallelogram(ctx, neStrip[0], neStrip[1], neStrip[2], neStrip[3], color, undefined, bounds);
  }

  // L-corner floor ambient occlusion diamond
  const cornerFloorPt = gridToIso(minGx, minGy, 0, originX, originY);
  drawIsoDiamond(ctx, cornerFloorPt.sx, cornerFloorPt.sy, 0.9 * scale, 0.9 * scale, 'rgba(7, 10, 22, 0.28)', undefined, bounds);
  drawIsoDiamond(ctx, cornerFloorPt.sx, cornerFloorPt.sy, 0.45 * scale, 0.45 * scale, 'rgba(7, 10, 22, 0.42)', undefined, bounds);

  // 2. Crisp wall-base floor AO shadows along NW and NE walls
  const wallFloorBands = [
    { depth: 0.34 * scale, alpha: 0.22 },
    { depth: 0.14 * scale, alpha: 0.46 },
  ];
  for (const band of wallFloorBands) {
    const color = `rgba(7, 10, 22, ${band.alpha.toFixed(2)})`;
    const nwFloorAo = [
      gridToIso(minGx, minGy, 0, originX, originY),
      gridToIso(maxGx, minGy, 0, originX, originY),
      gridToIso(maxGx, minGy + band.depth, 0, originX, originY),
      gridToIso(minGx, minGy + band.depth, 0, originX, originY),
    ] as const;
    drawIsoParallelogram(ctx, nwFloorAo[0], nwFloorAo[1], nwFloorAo[2], nwFloorAo[3], color, undefined, bounds);

    const neFloorAo = [
      gridToIso(minGx, minGy, 0, originX, originY),
      gridToIso(minGx + band.depth, minGy, 0, originX, originY),
      gridToIso(minGx + band.depth, maxGy, 0, originX, originY),
      gridToIso(minGx, maxGy, 0, originX, originY),
    ] as const;
    drawIsoParallelogram(ctx, neFloorAo[0], neFloorAo[1], neFloorAo[2], neFloorAo[3], color, undefined, bounds);
  }

  // 3. Contact AO shadows along every low glass interior partition base
  for (const seg of layout.partitions) {
    const gx = seg.gx * scale;
    const gy = seg.gy * scale;
    const len = seg.lengthTiles * scale;
    const spread = 0.14 * scale;
    const aoColor = 'rgba(7, 10, 22, 0.34)';

    if (seg.orientation === 'NW') {
      drawIsoParallelogram(
        ctx,
        gridToIso(gx, gy - spread, 0, originX, originY),
        gridToIso(gx + len, gy - spread, 0, originX, originY),
        gridToIso(gx + len, gy + spread, 0, originX, originY),
        gridToIso(gx, gy + spread, 0, originX, originY),
        aoColor,
        undefined,
        bounds,
      );
    } else {
      drawIsoParallelogram(
        ctx,
        gridToIso(gx - spread, gy, 0, originX, originY),
        gridToIso(gx + spread, gy, 0, originX, originY),
        gridToIso(gx + spread, gy + len, 0, originX, originY),
        gridToIso(gx - spread, gy + len, 0, originX, originY),
        aoColor,
        undefined,
        bounds,
      );
    }
  }
}

export function renderIsoDioramaShell(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: IsoRoomRenderOptions = {},
): IsoRoomMetrics {
  const metrics = renderIsoFloorAndShell(ctx, layout, timeState, frameTick, options);
  renderIsoAmbientOcclusion(ctx, layout, options);

  for (const seg of layout.partitions) {
    renderIsoPartitionSegment(
      ctx,
      seg,
      metrics.originX,
      metrics.originY,
      metrics.scale,
      timeState.neonGlowStrength,
      metrics.bounds,
    );
  }

  return metrics;
}

function renderIsoWindowLightShaft(
  ctx: IsoCanvasContext,
  win: IsoWindowSpec,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  originX: number,
  originY: number,
  scale: number,
  bounds: PixelBounds,
): void {
  const intensity = timeState.windowShaftIntensity;
  if (intensity <= 0.04) {
    return;
  }

  const sunSkew = ((timeState.hourOfDay - 13) / 10) * 0.45;
  const reachTiles = 2.8 + intensity * 1.65;
  const minGx = layout.interiorMinGx * scale;
  const maxGx = layout.interiorMaxGx * scale;
  const minGy = layout.interiorMinGy * scale;
  const maxGy = layout.interiorMaxGy * scale;

  const clampGx = (v: number) => Math.max(minGx, Math.min(maxGx - 0.1 * scale, v));
  const clampGy = (v: number) => Math.max(minGy, Math.min(maxGy - 0.1 * scale, v));

  const isNw = win.wall === 'NW';
  const u0 = win.startTile * scale;
  const u1 = (win.startTile + win.lengthTiles) * scale;
  const skew = (isNw ? sunSkew : -sunSkew) * scale;
  const reach = reachTiles * scale;

  const toBeamPoint = (u: number, reachOffset: number, gzPx = 0) =>
    isNw
      ? gridToIso(clampGx(u), clampGy(minGy + reachOffset), gzPx, originX, originY)
      : gridToIso(clampGx(minGx + reachOffset), clampGy(u), gzPx, originX, originY);

  // Subtle volumetric curtain from windowsill down onto floor beam
  drawIsoParallelogram(
    ctx,
    toBeamPoint(u0, 0, win.sillPx * scale),
    toBeamPoint(u1, 0, win.sillPx * scale),
    toBeamPoint(u1 + skew, reach, 0),
    toBeamPoint(u0 + skew, reach, 0),
    hexWithAlpha(timeState.windowShaftColor, 0.065 * intensity),
    undefined,
    bounds,
  );

  // Mullion-split crisp sunlit/moonlit panes matching window frames
  const paneCount = Math.max(2, Math.floor(win.lengthTiles));
  const totalSpan = u1 - u0;
  const gap = 0.07 * scale;
  const paneWidth = Math.max(0.16 * scale, (totalSpan - gap * (paneCount - 1)) / paneCount);

  for (let p = 0; p < paneCount; p += 1) {
    const p0 = u0 + p * (paneWidth + gap);
    const p1 = Math.min(u1, p0 + paneWidth);
    if (p1 <= p0) continue;

    // Outer beam pane + bright windowsill header pane
    drawIsoParallelogram(
      ctx,
      toBeamPoint(p0, 0, 0),
      toBeamPoint(p1, 0, 0),
      toBeamPoint(p1 + skew, reach, 0),
      toBeamPoint(p0 + skew, reach, 0),
      hexWithAlpha(timeState.windowShaftColor, 0.13 * intensity),
      undefined,
      bounds,
    );
    drawIsoParallelogram(
      ctx,
      toBeamPoint(p0 + 0.05 * scale, 0, 0),
      toBeamPoint(p1 - 0.05 * scale, 0, 0),
      toBeamPoint(p1 - 0.05 * scale + skew * 0.45, reach * 0.5, 0),
      toBeamPoint(p0 + 0.05 * scale + skew * 0.45, reach * 0.5, 0),
      hexWithAlpha(timeState.windowShaftColor, 0.16 * intensity),
      undefined,
      bounds,
    );
  }

  // Bayer-dithered 2:1 micro-diamond feathering along the trailing beam edge
  const cols = 8;
  const rows = 4;
  const dotSize = 0.13 * scale;
  const dotHalfW = dotSize * ISO_HALF_W;
  const dotFullH = dotSize * ISO_TILE_H;
  for (let r = 0; r < rows; r += 1) {
    const t = 0.66 + (r / rows) * 0.34;
    const targetReach = reach * t;
    for (let c = 0; c < cols; c += 1) {
      const edgeFade = 1 - Math.abs((c + 0.5) / cols - 0.5) * 1.4;
      const density = (1 - r / rows) * intensity * edgeFade;
      if (density * 1.45 < sampleBayer4x4(c, r)) continue;
      const u = u0 + ((c + 0.3) / cols) * (u1 - u0) + skew * t;
      const pt = toBeamPoint(u, targetReach, 0);
      if (
        pt.sx - dotHalfW < bounds.minX ||
        pt.sx + dotHalfW > bounds.maxX ||
        pt.sy < bounds.minY ||
        pt.sy + dotFullH > bounds.maxY
      ) {
        continue;
      }
      drawIsoDiamond(
        ctx,
        pt.sx,
        pt.sy,
        dotSize,
        dotSize,
        hexWithAlpha(timeState.windowShaftColor, 0.12 * intensity),
        undefined,
        bounds,
      );
    }
  }
}

/**
 * Renders sculpted time-of-day atmospheric shading, angled 2:1 isometric window
 * light shafts, suspended pendant & wall sconce fixture glows, and additive
 * Bayer-dithered floor light pools. Strictly path/ellipse-based: ZERO `fillRect` calls.
 */
export function renderIsoLightingLayer(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: IsoRoomRenderOptions = {},
): void {
  // Guarantee zero fillRect fallback calls even if an incomplete mock context is passed.
  if (typeof ctx.beginPath !== 'function' || typeof ctx.fill !== 'function') {
    return;
  }

  const metrics = getDefaultIsoRoomMetrics(layout, options);
  const { originX, originY, scale, bounds } = metrics;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  // 1. Interior isometric floor diamond atmospheric tint (never a screen-filling fillRect)
  if (timeState.ambientTintAlpha > 0.005) {
    const floorOrigin = gridToIso(
      layout.interiorMinGx * scale,
      layout.interiorMinGy * scale,
      0,
      originX,
      originY,
    );
    drawIsoDiamond(
      ctx,
      floorOrigin.sx,
      floorOrigin.sy,
      (layout.interiorMaxGx - layout.interiorMinGx) * scale,
      (layout.interiorMaxGy - layout.interiorMinGy) * scale,
      hexWithAlpha(timeState.ambientTintColor, timeState.ambientTintAlpha),
      undefined,
      bounds,
    );
  }

  const minGx = layout.interiorMinGx * scale;
  const minGy = layout.interiorMinGy * scale;

  withIsoLighterComposite(ctx, () => {
    // 2. Angled 2:1 isometric mullion-split light shafts from exterior NW & NE windows
    for (const win of layout.windows) {
      renderIsoWindowLightShaft(ctx, win, layout, timeState, originX, originY, scale, bounds);
    }

    // 3. Wall sconce up/down wall-wash light cones & bulb glints on perimeter walls
    if (timeState.lampGlowStrength > 0.22) {
      const sconceStrength = timeState.lampGlowStrength;
      for (const sconce of ISO_WALL_SCONCES) {
        const wallCoord = sconce.wall === 'NW' ? minGy : minGx;
        const u = sconce.tileCoord * scale;
        const z0 = sconce.zBottomPx * scale;

        // Soft upper & lower wall wash cones
        const upWash = wallRectToIsoQuad(
          sconce.wall,
          wallCoord,
          u - 0.18 * scale,
          0.52 * scale,
          z0 + 5 * scale,
          10 * scale,
          originX,
          originY,
        );
        drawIsoParallelogram(
          ctx,
          upWash[0],
          upWash[1],
          upWash[2],
          upWash[3],
          hexWithAlpha(sconce.color, 0.09 * sconceStrength),
          undefined,
          bounds,
        );

        const downWash = wallRectToIsoQuad(
          sconce.wall,
          wallCoord,
          u - 0.22 * scale,
          0.6 * scale,
          z0 - 11 * scale,
          12 * scale,
          originX,
          originY,
        );
        drawIsoParallelogram(
          ctx,
          downWash[0],
          downWash[1],
          downWash[2],
          downWash[3],
          hexWithAlpha(sconce.color, 0.07 * sconceStrength),
          undefined,
          bounds,
        );

        // Warm sconce bulb core glint
        const coreQ = wallRectToIsoQuad(
          sconce.wall,
          wallCoord,
          u + 0.02 * scale,
          0.12 * scale,
          z0 + 0.8 * scale,
          1.4 * scale,
          originX,
          originY,
        );
        drawIsoParallelogram(
          ctx,
          coreQ[0],
          coreQ[1],
          coreQ[2],
          coreQ[3],
          hexWithAlpha('#fff5cf', 0.35 * sconceStrength),
          undefined,
          bounds,
        );
      }
    }

    // 4. True 2:1 isometric additive floor light pools + suspended pendant cones + glints
    for (const light of layout.lightSources) {
      let strength = 0;
      if (light.kind === 'pendant') {
        // Keep Daylight crisp & sunlit without heavy pendant circles
        const daylightScale = timeState.lampGlowStrength < 0.25 ? 0.35 : 1.0;
        strength = timeState.lampGlowStrength * daylightScale;
      } else if (light.kind === 'monitor') {
        strength = timeState.monitorGlowStrength * 0.85;
      } else if (light.kind === 'fridge') {
        const isOpen = options.openFridgeIds?.has(light.id) ?? false;
        const pulse = 0.92 + 0.08 * Math.sin(tick * 0.15);
        strength =
          (isOpen ? timeState.fridgeGlowStrength : timeState.fridgeGlowStrength * 0.22) * pulse;
      } else if (light.kind === 'neon') {
        strength = timeState.neonGlowStrength * 0.7;
      }

      const alpha = clamp01(light.baseAlpha * strength);
      if (alpha <= 0.005) continue;

      drawIsoFloorLightPool(
        ctx,
        light.gx * scale,
        light.gy * scale,
        light.rxTiles * scale,
        light.ryTiles * scale,
        originX,
        originY,
        light.color,
        alpha,
        bounds,
      );

      // Soft downward volumetric light cone from pendant shade
      if (light.kind === 'pendant' && timeState.lampGlowStrength > 0.22) {
        const gx = light.gx * scale;
        const gy = light.gy * scale;
        const coneTop = gridToIso(gx, gy, 25.5 * scale, originX, originY);
        const coneLeft = gridToIso(gx - 0.38 * scale, gy + 0.38 * scale, 3 * scale, originX, originY);
        const coneRight = gridToIso(gx + 0.38 * scale, gy - 0.38 * scale, 3 * scale, originX, originY);
        const coneCenter = gridToIso(gx + 0.14 * scale, gy + 0.14 * scale, 1.5 * scale, originX, originY);
        const conePts = [coneTop, coneRight, coneCenter, coneLeft] as const;
        if (
          conePts.every(
            (pt) =>
              pt.sx >= bounds.minX &&
              pt.sx <= bounds.maxX &&
              pt.sy >= bounds.minY &&
              pt.sy <= bounds.maxY,
          )
        ) {
          drawIsoPolygon(
            ctx,
            conePts,
            hexWithAlpha(light.color, 0.032 * timeState.lampGlowStrength),
            undefined,
            bounds,
          );
        }
      }

      // Crisp desk-level screen glint for active workstation monitors
      if (light.kind === 'monitor' && timeState.monitorGlowStrength > 0.3) {
        const glintSize = 0.28 * scale;
        const glintPt = gridToIso(
          (light.gx - 0.14) * scale,
          (light.gy - 0.1) * scale,
          14 * scale,
          originX,
          originY,
        );
        if (
          glintPt.sx - glintSize * ISO_HALF_W >= bounds.minX &&
          glintPt.sx + glintSize * ISO_HALF_W <= bounds.maxX &&
          glintPt.sy >= bounds.minY &&
          glintPt.sy + glintSize * ISO_TILE_H <= bounds.maxY
        ) {
          drawIsoDiamond(
            ctx,
            glintPt.sx,
            glintPt.sy,
            glintSize,
            glintSize * 0.75,
            hexWithAlpha(light.color, 0.12 * timeState.monitorGlowStrength),
            undefined,
            bounds,
          );
        }
      }

      // Extra Bayer-dithered cyan spill glints when refrigerator door is open
      if (light.kind === 'fridge' && options.openFridgeIds?.has(light.id)) {
        const spillColor = hexWithAlpha(STUDIO_PALETTE.fridgeGlow.core, 0.16 * timeState.fridgeGlowStrength);
        const dotSize = 0.14 * scale;
        for (let r = 0; r < 2; r += 1) {
          for (let c = 0; c < 4; c += 1) {
            if (sampleBayer4x4(c, r) > 0.55) continue;
            const sPt = gridToIso(
              (light.gx - 0.35 + c * 0.24) * scale,
              (light.gy + 0.35 + r * 0.28) * scale,
              0,
              originX,
              originY,
            );
            if (
              sPt.sx - dotSize * ISO_HALF_W >= bounds.minX &&
              sPt.sx + dotSize * ISO_HALF_W <= bounds.maxX &&
              sPt.sy >= bounds.minY &&
              sPt.sy + dotSize * ISO_TILE_H <= bounds.maxY
            ) {
              drawIsoDiamond(ctx, sPt.sx, sPt.sy, dotSize, dotSize, spillColor, undefined, bounds);
            }
          }
        }
      }
    }

    // 5. Subtle floor bounce pools beneath glowing wall neon signs
    for (const sign of layout.wallSigns) {
      const bounceGx =
        sign.wall === 'NW' ? sign.startTile + 0.85 : layout.interiorMinGx + 0.55;
      const bounceGy =
        sign.wall === 'NW' ? layout.interiorMinGy + 0.55 : sign.startTile + 0.85;
      drawIsoFloorLightPool(
        ctx,
        bounceGx * scale,
        bounceGy * scale,
        0.85 * scale,
        0.85 * scale,
        originX,
        originY,
        sign.color,
        0.16 * timeState.neonGlowStrength,
        bounds,
      );
    }
  });
}

export function renderIsoScene(
  ctx: IsoCanvasContext,
  layout: IsoStudioLayout,
  timeState: TimeOfDayLighting,
  frameTick = 0,
  options: IsoRoomRenderOptions = {},
): IsoRoomMetrics {
  const metrics = renderIsoDioramaShell(ctx, layout, timeState, frameTick, options);
  renderIsoLightingLayer(ctx, layout, timeState, frameTick, options);
  return metrics;
}
