/**
 * Immutable Studio room & prop layout editor with strict bounds/collision
 * validation, canonical key-sorted JSON export, and fail-closed import.
 */

import type { RoomZone } from '@bureauhaus/core';
import { isStudioDepartmentId } from './palette.js';
import {
  PROP_CATALOG,
  isPropType,
  type PropRenderOptions,
} from './props-catalog.js';
import {
  STUDIO_FLOOR_STYLES,
  type StudioFloorStyle,
  type StudioLayout,
  type StudioLightSource,
  type StudioPropPlacement,
  type StudioRoomSuite,
  type StudioRugSpec,
  type StudioWindowSpec,
} from './room-art.js';

export type LayoutEditorErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_LAYOUT'
  | 'INVALID_PROP_ID'
  | 'DUPLICATE_PROP_ID'
  | 'UNKNOWN_PROP_TYPE'
  | 'PROP_NOT_FOUND'
  | 'OUT_OF_BOUNDS'
  | 'PROP_COLLISION'
  | 'ZONE_NOT_FOUND'
  | 'INVALID_ZONE_BOUNDS'
  | 'ZONE_OVERLAP';

export class LayoutEditorError extends Error {
  readonly code: LayoutEditorErrorCode;
  readonly path?: string | undefined;

  constructor(code: LayoutEditorErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'LayoutEditorError';
    this.code = code;
    if (path !== undefined) {
      this.path = path;
    }
  }
}

export interface PlacePropOptions {
  readonly allowOverlap?: boolean | undefined;
}

export interface MovePropOptions {
  readonly allowOverlap?: boolean | undefined;
}

export interface ZoneBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface TileRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const LIGHT_SOURCE_KINDS = ['pendant', 'monitor', 'fridge', 'neon'] as const;

const TOP_LEVEL_KEYS = new Set([
  'id',
  'name',
  'tileSize',
  'widthTiles',
  'heightTiles',
  'corridorZone',
  'rooms',
  'props',
]);

const ROOM_ZONE_KEYS = new Set([
  'x',
  'y',
  'width',
  'height',
  'floor_style',
  'sign_label',
]);

const ROOM_SUITE_KEYS = new Set([
  'id',
  'departmentId',
  'label',
  'zone',
  'floorStyle',
  'secondaryFloorSplit',
  'wallHeightTiles',
  'hasAcousticSlats',
  'glassPartitionRow',
  'wallDoorGap',
  'windows',
  'neonSign',
  'rug',
  'lightSources',
]);

const SECONDARY_FLOOR_SPLIT_KEYS = new Set(['splitTileX', 'style']);
const GLASS_PARTITION_KEYS = new Set(['tileY', 'doorStartTileX', 'doorWidthTiles']);
const WALL_DOOR_GAP_KEYS = new Set(['startTileX', 'widthTiles']);
const WINDOW_KEYS = new Set(['id', 'tileX', 'tileY', 'widthTiles', 'heightTiles']);
const NEON_SIGN_KEYS = new Set(['tileX', 'pixelOffsetY', 'text', 'color']);
const RUG_KEYS = new Set([
  'tileX',
  'tileY',
  'widthTiles',
  'heightTiles',
  'primaryColor',
  'borderColor',
]);
const LIGHT_SOURCE_KEYS = new Set(['id', 'kind', 'tileX', 'tileY', 'radiusPx', 'color']);
const PROP_PLACEMENT_KEYS = new Set([
  'id',
  'propType',
  'tileX',
  'tileY',
  'roomId',
  'interactive',
  'options',
]);
const PROP_OPTIONS_KEYS = new Set(['accentColor', 'doorOpen', 'active', 'variant']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFloorStyle(value: unknown): value is StudioFloorStyle {
  return (
    typeof value === 'string' &&
    (STUDIO_FLOOR_STYLES as readonly string[]).includes(value)
  );
}

function isLightSourceKind(value: unknown): value is StudioLightSource['kind'] {
  return (
    typeof value === 'string' &&
    (LIGHT_SOURCE_KINDS as readonly string[]).includes(value)
  );
}

function rectsOverlap(a: TileRect, b: TileRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function assertRectInGrid(
  rect: TileRect,
  gridWidth: number,
  gridHeight: number,
  code: LayoutEditorErrorCode,
  label: string,
  path: string,
): void {
  if (
    !Number.isInteger(rect.x) ||
    !Number.isInteger(rect.y) ||
    !Number.isInteger(rect.width) ||
    !Number.isInteger(rect.height) ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.x + rect.width > gridWidth ||
    rect.y + rect.height > gridHeight
  ) {
    throw new LayoutEditorError(
      code,
      `${label} (${String(rect.x)}, ${String(rect.y)}, ${String(rect.width)}x${String(rect.height)}) falls outside grid bounds ${String(gridWidth)}x${String(gridHeight)}.`,
      path,
    );
  }
}

function getPropFootprintRect(
  propType: StudioPropPlacement['propType'],
  tileX: number,
  tileY: number,
): TileRect {
  const def = PROP_CATALOG[propType];
  return {
    x: tileX,
    y: tileY,
    width: def.footprintWidthTiles,
    height: def.footprintHeightTiles,
  };
}

function assertNoSolidPropCollision(
  layout: StudioLayout,
  propType: StudioPropPlacement['propType'],
  tileX: number,
  tileY: number,
  excludePropId?: string,
): void {
  const candidateDef = PROP_CATALOG[propType];
  if (candidateDef.walkable) {
    return;
  }

  const candidateRect = getPropFootprintRect(propType, tileX, tileY);
  for (const existing of layout.props) {
    if (excludePropId !== undefined && existing.id === excludePropId) {
      continue;
    }
    if (!isPropType(existing.propType)) {
      continue;
    }
    const existingDef = PROP_CATALOG[existing.propType];
    if (existingDef.walkable) {
      continue;
    }
    const existingRect = getPropFootprintRect(
      existing.propType,
      existing.tileX,
      existing.tileY,
    );
    if (rectsOverlap(candidateRect, existingRect)) {
      throw new LayoutEditorError(
        'PROP_COLLISION',
        `Prop footprint at (${String(tileX)}, ${String(tileY)}) overlaps solid prop "${existing.id}".`,
      );
    }
  }
}

function clonePropPlacement(placement: StudioPropPlacement): StudioPropPlacement {
  if (placement.options === undefined) {
    return {
      id: placement.id,
      propType: placement.propType,
      tileX: placement.tileX,
      tileY: placement.tileY,
      roomId: placement.roomId,
      interactive: placement.interactive,
    };
  }

  const options: Omit<PropRenderOptions, 'bounds'> = {
    ...(placement.options.accentColor !== undefined
      ? { accentColor: placement.options.accentColor }
      : {}),
    ...(placement.options.doorOpen !== undefined
      ? { doorOpen: placement.options.doorOpen }
      : {}),
    ...(placement.options.active !== undefined
      ? { active: placement.options.active }
      : {}),
    ...(placement.options.variant !== undefined
      ? { variant: placement.options.variant }
      : {}),
  };

  return {
    id: placement.id,
    propType: placement.propType,
    tileX: placement.tileX,
    tileY: placement.tileY,
    roomId: placement.roomId,
    interactive: placement.interactive,
    options,
  };
}

/**
 * Immutably places a new prop onto `layout` after verifying catalog existence,
 * unique ID, integer grid bounds, and solid footprint collisions.
 */
export function placeProp(
  layout: StudioLayout,
  placement: StudioPropPlacement,
  options?: PlacePropOptions,
): StudioLayout {
  if (!isNonEmptyString(placement.id)) {
    throw new LayoutEditorError(
      'INVALID_PROP_ID',
      'Prop placement id must be a non-empty string.',
    );
  }
  if (!isNonEmptyString(placement.roomId)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      'Prop placement roomId must be a non-empty string.',
    );
  }
  if (layout.props.some((p) => p.id === placement.id)) {
    throw new LayoutEditorError(
      'DUPLICATE_PROP_ID',
      `Prop "${placement.id}" already exists in layout.`,
    );
  }
  if (!isPropType(placement.propType)) {
    throw new LayoutEditorError(
      'UNKNOWN_PROP_TYPE',
      `Unknown prop type "${String(placement.propType)}".`,
    );
  }

  const rect = getPropFootprintRect(
    placement.propType,
    placement.tileX,
    placement.tileY,
  );
  assertRectInGrid(
    rect,
    layout.widthTiles,
    layout.heightTiles,
    'OUT_OF_BOUNDS',
    `Prop "${placement.id}"`,
    '$.props',
  );

  if (options?.allowOverlap !== true) {
    assertNoSolidPropCollision(
      layout,
      placement.propType,
      placement.tileX,
      placement.tileY,
    );
  }

  return {
    ...layout,
    props: [...layout.props, clonePropPlacement(placement)],
  };
}

/**
 * Immutably moves an existing prop to `(nextTileX, nextTileY)` with grid bounds
 * and solid footprint collision checks.
 */
export function moveProp(
  layout: StudioLayout,
  propId: string,
  nextTileX: number,
  nextTileY: number,
  options?: MovePropOptions,
): StudioLayout {
  const existing = layout.props.find((p) => p.id === propId);
  if (!existing) {
    throw new LayoutEditorError(
      'PROP_NOT_FOUND',
      `Prop "${propId}" was not found in layout.`,
    );
  }
  if (!isPropType(existing.propType)) {
    throw new LayoutEditorError(
      'UNKNOWN_PROP_TYPE',
      `Unknown prop type "${String(existing.propType)}".`,
    );
  }

  const rect = getPropFootprintRect(existing.propType, nextTileX, nextTileY);
  assertRectInGrid(
    rect,
    layout.widthTiles,
    layout.heightTiles,
    'OUT_OF_BOUNDS',
    `Prop "${propId}"`,
    '$.props',
  );

  if (options?.allowOverlap !== true) {
    assertNoSolidPropCollision(
      layout,
      existing.propType,
      nextTileX,
      nextTileY,
      propId,
    );
  }

  return {
    ...layout,
    props: layout.props.map((prop) =>
      prop.id === propId
        ? {
            ...prop,
            tileX: nextTileX,
            tileY: nextTileY,
          }
        : prop,
    ),
  };
}

/**
 * Immutably removes an existing prop by `propId`.
 */
export function removeProp(layout: StudioLayout, propId: string): StudioLayout {
  if (!layout.props.some((p) => p.id === propId)) {
    throw new LayoutEditorError(
      'PROP_NOT_FOUND',
      `Prop "${propId}" was not found in layout.`,
    );
  }

  return {
    ...layout,
    props: layout.props.filter((p) => p.id !== propId),
  };
}

/**
 * Immutably updates the bounds of a room zone (by `room.id`) or `'corridor'`
 * while enforcing grid boundaries and non-overlapping zones.
 */
export function resizeZone(
  layout: StudioLayout,
  zoneId: string,
  bounds: ZoneBounds,
): StudioLayout {
  const isCorridor = zoneId === 'corridor';
  const targetRoom = isCorridor
    ? undefined
    : layout.rooms.find((room) => room.id === zoneId);

  if (!isCorridor && !targetRoom) {
    throw new LayoutEditorError(
      'ZONE_NOT_FOUND',
      `Zone "${zoneId}" was not found in layout.`,
    );
  }

  assertRectInGrid(
    bounds,
    layout.widthTiles,
    layout.heightTiles,
    'INVALID_ZONE_BOUNDS',
    `Zone "${zoneId}"`,
    isCorridor ? '$.corridorZone' : `$.rooms.${zoneId}.zone`,
  );

  if (!isCorridor && rectsOverlap(bounds, layout.corridorZone)) {
    throw new LayoutEditorError(
      'ZONE_OVERLAP',
      `Zone "${zoneId}" overlaps corridorZone.`,
    );
  }

  for (const other of layout.rooms) {
    if (other.id === zoneId) {
      continue;
    }
    if (rectsOverlap(bounds, other.zone)) {
      throw new LayoutEditorError(
        'ZONE_OVERLAP',
        `Zone "${zoneId}" overlaps room "${other.id}".`,
      );
    }
  }

  if (isCorridor) {
    return {
      ...layout,
      corridorZone: {
        ...layout.corridorZone,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
    };
  }

  return {
    ...layout,
    rooms: layout.rooms.map((room) =>
      room.id === zoneId
        ? {
            ...room,
            zone: {
              ...room.zone,
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
            },
          }
        : room,
    ),
  };
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  path: string,
  errorCode: LayoutEditorErrorCode = 'INVALID_LAYOUT',
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new LayoutEditorError(
        errorCode,
        `Unexpected property "${key}" at ${path}.`,
        `${path}.${key}`,
      );
    }
  }
}

function parseRoomZone(
  raw: unknown,
  gridWidth: number,
  gridHeight: number,
  path: string,
): RoomZone {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError(
      'INVALID_ZONE_BOUNDS',
      `Expected room zone object at ${path}.`,
      path,
    );
  }
  assertAllowedKeys(raw, ROOM_ZONE_KEYS, path, 'INVALID_ZONE_BOUNDS');

  const { x, y, width, height, floor_style, sign_label } = raw;
  if (
    !isNonNegativeInt(x) ||
    !isNonNegativeInt(y) ||
    !isPositiveInt(width) ||
    !isPositiveInt(height)
  ) {
    throw new LayoutEditorError(
      'INVALID_ZONE_BOUNDS',
      `Invalid zone coordinates at ${path}.`,
      path,
    );
  }

  assertRectInGrid(
    { x, y, width, height },
    gridWidth,
    gridHeight,
    'INVALID_ZONE_BOUNDS',
    `Zone at ${path}`,
    path,
  );

  if (floor_style !== undefined && !isNonEmptyString(floor_style)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid floor_style at ${path}.floor_style.`,
      `${path}.floor_style`,
    );
  }
  if (sign_label !== undefined && !isNonEmptyString(sign_label)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid sign_label at ${path}.sign_label.`,
      `${path}.sign_label`,
    );
  }

  return {
    x,
    y,
    width,
    height,
    ...(floor_style !== undefined ? { floor_style } : {}),
    ...(sign_label !== undefined ? { sign_label } : {}),
  };
}

function parseWindowSpec(raw: unknown, path: string): StudioWindowSpec {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError('INVALID_LAYOUT', `Expected window object at ${path}.`, path);
  }
  assertAllowedKeys(raw, WINDOW_KEYS, path);
  const { id, tileX, tileY, widthTiles, heightTiles } = raw;
  if (
    !isNonEmptyString(id) ||
    !isNonNegativeInt(tileX) ||
    !isNonNegativeInt(tileY) ||
    !isPositiveInt(widthTiles) ||
    !isPositiveInt(heightTiles)
  ) {
    throw new LayoutEditorError('INVALID_LAYOUT', `Invalid window specification at ${path}.`, path);
  }
  return { id, tileX, tileY, widthTiles, heightTiles };
}

function parseLightSource(raw: unknown, path: string): StudioLightSource {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Expected light source object at ${path}.`,
      path,
    );
  }
  assertAllowedKeys(raw, LIGHT_SOURCE_KEYS, path);
  const { id, kind, tileX, tileY, radiusPx, color } = raw;
  if (
    !isNonEmptyString(id) ||
    !isLightSourceKind(kind) ||
    !isNonNegativeInt(tileX) ||
    !isNonNegativeInt(tileY) ||
    !isFiniteNumber(radiusPx) ||
    radiusPx <= 0 ||
    !isNonEmptyString(color)
  ) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid light source specification at ${path}.`,
      path,
    );
  }
  return { id, kind, tileX, tileY, radiusPx, color };
}

function parseRoomSuite(
  raw: unknown,
  gridWidth: number,
  gridHeight: number,
  path: string,
): StudioRoomSuite {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError('INVALID_LAYOUT', `Expected room object at ${path}.`, path);
  }
  assertAllowedKeys(raw, ROOM_SUITE_KEYS, path);

  const {
    id,
    departmentId,
    label,
    zone,
    floorStyle,
    secondaryFloorSplit,
    wallHeightTiles,
    hasAcousticSlats,
    glassPartitionRow,
    wallDoorGap,
    windows,
    neonSign,
    rug,
    lightSources,
  } = raw;

  if (!isNonEmptyString(id) || !isNonEmptyString(label)) {
    throw new LayoutEditorError('INVALID_LAYOUT', `Invalid room id/label at ${path}.`, path);
  }
  if (typeof departmentId !== 'string' || !isStudioDepartmentId(departmentId)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid departmentId "${String(departmentId)}" at ${path}.departmentId.`,
      `${path}.departmentId`,
    );
  }
  if (!isFloorStyle(floorStyle)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid floorStyle "${String(floorStyle)}" at ${path}.floorStyle.`,
      `${path}.floorStyle`,
    );
  }
  if (!isNonNegativeInt(wallHeightTiles) || typeof hasAcousticSlats !== 'boolean') {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid wallHeightTiles or hasAcousticSlats at ${path}.`,
      path,
    );
  }
  if (!Array.isArray(windows) || !Array.isArray(lightSources)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `windows and lightSources must be arrays at ${path}.`,
      path,
    );
  }

  const parsedZone = parseRoomZone(zone, gridWidth, gridHeight, `${path}.zone`);

  let parsedSplit: StudioRoomSuite['secondaryFloorSplit'];
  if (secondaryFloorSplit !== undefined) {
    const splitPath = `${path}.secondaryFloorSplit`;
    if (!isPlainObject(secondaryFloorSplit)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid secondaryFloorSplit at ${splitPath}.`, splitPath);
    }
    assertAllowedKeys(secondaryFloorSplit, SECONDARY_FLOOR_SPLIT_KEYS, splitPath);
    if (
      !isNonNegativeInt(secondaryFloorSplit.splitTileX) ||
      !isFloorStyle(secondaryFloorSplit.style)
    ) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid secondaryFloorSplit fields at ${splitPath}.`, splitPath);
    }
    parsedSplit = {
      splitTileX: secondaryFloorSplit.splitTileX,
      style: secondaryFloorSplit.style,
    };
  }

  let parsedGlass: StudioRoomSuite['glassPartitionRow'];
  if (glassPartitionRow !== undefined) {
    const glassPath = `${path}.glassPartitionRow`;
    if (!isPlainObject(glassPartitionRow)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid glassPartitionRow at ${glassPath}.`, glassPath);
    }
    assertAllowedKeys(glassPartitionRow, GLASS_PARTITION_KEYS, glassPath);
    if (
      !isNonNegativeInt(glassPartitionRow.tileY) ||
      !isNonNegativeInt(glassPartitionRow.doorStartTileX) ||
      !isNonNegativeInt(glassPartitionRow.doorWidthTiles)
    ) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid glassPartitionRow fields at ${glassPath}.`, glassPath);
    }
    parsedGlass = {
      tileY: glassPartitionRow.tileY,
      doorStartTileX: glassPartitionRow.doorStartTileX,
      doorWidthTiles: glassPartitionRow.doorWidthTiles,
    };
  }

  let parsedWallGap: StudioRoomSuite['wallDoorGap'];
  if (wallDoorGap !== undefined) {
    const gapPath = `${path}.wallDoorGap`;
    if (!isPlainObject(wallDoorGap)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid wallDoorGap at ${gapPath}.`, gapPath);
    }
    assertAllowedKeys(wallDoorGap, WALL_DOOR_GAP_KEYS, gapPath);
    if (
      !isNonNegativeInt(wallDoorGap.startTileX) ||
      !isNonNegativeInt(wallDoorGap.widthTiles)
    ) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid wallDoorGap fields at ${gapPath}.`, gapPath);
    }
    parsedWallGap = {
      startTileX: wallDoorGap.startTileX,
      widthTiles: wallDoorGap.widthTiles,
    };
  }

  let parsedNeonSign: StudioRoomSuite['neonSign'];
  if (neonSign !== undefined) {
    const signPath = `${path}.neonSign`;
    if (!isPlainObject(neonSign)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid neonSign at ${signPath}.`, signPath);
    }
    assertAllowedKeys(neonSign, NEON_SIGN_KEYS, signPath);
    if (
      !isNonNegativeInt(neonSign.tileX) ||
      !isFiniteNumber(neonSign.pixelOffsetY) ||
      !isNonEmptyString(neonSign.text) ||
      !isNonEmptyString(neonSign.color)
    ) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid neonSign fields at ${signPath}.`, signPath);
    }
    parsedNeonSign = {
      tileX: neonSign.tileX,
      pixelOffsetY: neonSign.pixelOffsetY,
      text: neonSign.text,
      color: neonSign.color,
    };
  }

  let parsedRug: StudioRugSpec | undefined;
  if (rug !== undefined) {
    const rugPath = `${path}.rug`;
    if (!isPlainObject(rug)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid rug at ${rugPath}.`, rugPath);
    }
    assertAllowedKeys(rug, RUG_KEYS, rugPath);
    if (
      !isNonNegativeInt(rug.tileX) ||
      !isNonNegativeInt(rug.tileY) ||
      !isPositiveInt(rug.widthTiles) ||
      !isPositiveInt(rug.heightTiles) ||
      !isNonEmptyString(rug.primaryColor) ||
      !isNonEmptyString(rug.borderColor)
    ) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid rug fields at ${rugPath}.`, rugPath);
    }
    parsedRug = {
      tileX: rug.tileX,
      tileY: rug.tileY,
      widthTiles: rug.widthTiles,
      heightTiles: rug.heightTiles,
      primaryColor: rug.primaryColor,
      borderColor: rug.borderColor,
    };
  }

  return {
    id,
    departmentId,
    label,
    zone: parsedZone,
    floorStyle,
    ...(parsedSplit !== undefined ? { secondaryFloorSplit: parsedSplit } : {}),
    wallHeightTiles,
    hasAcousticSlats,
    ...(parsedGlass !== undefined ? { glassPartitionRow: parsedGlass } : {}),
    ...(parsedWallGap !== undefined ? { wallDoorGap: parsedWallGap } : {}),
    windows: windows.map((win, idx) => parseWindowSpec(win, `${path}.windows[${String(idx)}]`)),
    ...(parsedNeonSign !== undefined ? { neonSign: parsedNeonSign } : {}),
    ...(parsedRug !== undefined ? { rug: parsedRug } : {}),
    lightSources: lightSources.map((src, idx) =>
      parseLightSource(src, `${path}.lightSources[${String(idx)}]`),
    ),
  };
}

function parsePropPlacement(
  raw: unknown,
  gridWidth: number,
  gridHeight: number,
  path: string,
): StudioPropPlacement {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError('INVALID_LAYOUT', `Expected prop object at ${path}.`, path);
  }
  assertAllowedKeys(raw, PROP_PLACEMENT_KEYS, path);

  const { id, propType, tileX, tileY, roomId, interactive, options } = raw;
  if (!isNonEmptyString(id)) {
    throw new LayoutEditorError('INVALID_PROP_ID', `Invalid prop id at ${path}.id.`, `${path}.id`);
  }
  if (typeof propType !== 'string' || !isPropType(propType)) {
    throw new LayoutEditorError(
      'UNKNOWN_PROP_TYPE',
      `Unknown propType "${String(propType)}" at ${path}.propType.`,
      `${path}.propType`,
    );
  }
  if (!isNonNegativeInt(tileX) || !isNonNegativeInt(tileY)) {
    throw new LayoutEditorError(
      'OUT_OF_BOUNDS',
      `Prop coordinates must be non-negative integers at ${path}.`,
      path,
    );
  }
  if (!isNonEmptyString(roomId) || typeof interactive !== 'boolean') {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      `Invalid roomId or interactive flag at ${path}.`,
      path,
    );
  }

  assertRectInGrid(
    getPropFootprintRect(propType, tileX, tileY),
    gridWidth,
    gridHeight,
    'OUT_OF_BOUNDS',
    `Prop "${id}"`,
    path,
  );

  let parsedOptions: Omit<PropRenderOptions, 'bounds'> | undefined;
  if (options !== undefined) {
    const optPath = `${path}.options`;
    if (!isPlainObject(options)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid options at ${optPath}.`, optPath);
    }
    assertAllowedKeys(options, PROP_OPTIONS_KEYS, optPath);

    const { accentColor, doorOpen, active, variant } = options;
    if (accentColor !== undefined && !isNonEmptyString(accentColor)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid accentColor at ${optPath}.accentColor.`, optPath);
    }
    if (doorOpen !== undefined && typeof doorOpen !== 'boolean') {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid doorOpen at ${optPath}.doorOpen.`, optPath);
    }
    if (active !== undefined && typeof active !== 'boolean') {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid active at ${optPath}.active.`, optPath);
    }
    if (variant !== undefined && !isFiniteNumber(variant)) {
      throw new LayoutEditorError('INVALID_LAYOUT', `Invalid variant at ${optPath}.variant.`, optPath);
    }

    parsedOptions = {
      ...(accentColor !== undefined ? { accentColor } : {}),
      ...(doorOpen !== undefined ? { doorOpen } : {}),
      ...(active !== undefined ? { active } : {}),
      ...(variant !== undefined ? { variant } : {}),
    };
  }

  return {
    id,
    propType,
    tileX,
    tileY,
    roomId,
    interactive,
    ...(parsedOptions !== undefined ? { options: parsedOptions } : {}),
  };
}

function validateAndNormalizeLayout(raw: unknown): StudioLayout {
  if (!isPlainObject(raw)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      'Studio layout must be a plain JSON object.',
      '$',
    );
  }
  assertAllowedKeys(raw, TOP_LEVEL_KEYS, '$');

  const {
    id,
    name,
    tileSize,
    widthTiles,
    heightTiles,
    corridorZone,
    rooms,
    props,
  } = raw;

  if (!isNonEmptyString(id) || !isNonEmptyString(name)) {
    throw new LayoutEditorError('INVALID_LAYOUT', 'Layout id and name must be non-empty strings.', '$');
  }
  if (!isPositiveInt(tileSize) || !isPositiveInt(widthTiles) || !isPositiveInt(heightTiles)) {
    throw new LayoutEditorError(
      'INVALID_LAYOUT',
      'tileSize, widthTiles, and heightTiles must be positive integers.',
      '$',
    );
  }
  if (!Array.isArray(rooms) || !Array.isArray(props)) {
    throw new LayoutEditorError('INVALID_LAYOUT', 'rooms and props must be arrays.', '$');
  }

  const parsedCorridor = parseRoomZone(
    corridorZone,
    widthTiles,
    heightTiles,
    '$.corridorZone',
  );

  const parsedRooms: StudioRoomSuite[] = [];
  const seenRoomIds = new Set<string>();
  for (let i = 0; i < rooms.length; i += 1) {
    const room = parseRoomSuite(rooms[i], widthTiles, heightTiles, `$.rooms[${String(i)}]`);
    if (seenRoomIds.has(room.id)) {
      throw new LayoutEditorError(
        'INVALID_LAYOUT',
        `Duplicate room id "${room.id}".`,
        `$.rooms[${String(i)}].id`,
      );
    }
    if (rectsOverlap(room.zone, parsedCorridor)) {
      throw new LayoutEditorError(
        'ZONE_OVERLAP',
        `Room "${room.id}" overlaps corridorZone.`,
        `$.rooms[${String(i)}].zone`,
      );
    }
    for (const prev of parsedRooms) {
      if (rectsOverlap(room.zone, prev.zone)) {
        throw new LayoutEditorError(
          'ZONE_OVERLAP',
          `Room "${room.id}" overlaps room "${prev.id}".`,
          `$.rooms[${String(i)}].zone`,
        );
      }
    }
    seenRoomIds.add(room.id);
    parsedRooms.push(room);
  }

  const parsedProps: StudioPropPlacement[] = [];
  const seenPropIds = new Set<string>();
  for (let i = 0; i < props.length; i += 1) {
    const prop = parsePropPlacement(props[i], widthTiles, heightTiles, `$.props[${String(i)}]`);
    if (seenPropIds.has(prop.id)) {
      throw new LayoutEditorError(
        'DUPLICATE_PROP_ID',
        `Duplicate prop id "${prop.id}".`,
        `$.props[${String(i)}].id`,
      );
    }
    seenPropIds.add(prop.id);
    parsedProps.push(prop);
  }

  return {
    id,
    name,
    tileSize,
    widthTiles,
    heightTiles,
    corridorZone: parsedCorridor,
    rooms: parsedRooms,
    props: parsedProps,
  };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, propVal]) => propVal !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [key, propVal] of entries) {
      sorted[key] = canonicalizeValue(propVal);
    }
    return sorted;
  }
  return value;
}

/**
 * Exports a validated `StudioLayout` as canonical, key-sorted JSON with LF
 * line endings so repeated round-trips produce a 0-byte diff.
 */
export function exportLayoutJson(layout: StudioLayout): string {
  const normalized = validateAndNormalizeLayout(layout);
  const canonical = canonicalizeValue(normalized);
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/**
 * Parses and strictly validates a Studio layout JSON string, failing closed on
 * malformed syntax, unknown keys, unknown prop types, out-of-bounds
 * coordinates, or overlapping zones.
 */
export function importLayoutJson(jsonString: string): StudioLayout {
  if (typeof jsonString !== 'string' || jsonString.trim().length === 0) {
    throw new LayoutEditorError(
      'INVALID_JSON',
      'Layout JSON input must be a non-empty string.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Syntax error';
    throw new LayoutEditorError(
      'INVALID_JSON',
      `Malformed layout JSON: ${detail}`,
    );
  }

  return validateAndNormalizeLayout(parsed);
}
