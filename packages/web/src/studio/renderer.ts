/**
 * Bureauhaus Pixel Studio simulation engine and 4-pass 2:1 isometric Painter's
 * Sort Canvas 2D compositor.
 *
 * Syncs live from BoardSnapshotOutput, AgentIdentity[], Card[], Lease[],
 * Artifact[], and EventRecord[] with BFS pathfinding across IsoStudioLayout
 * doorways, autonomous lounge visits, celebration particles, and sculpted
 * isometric lighting.
 */

import { assignCrewNames, resolveDisplayName, resolveStudioIdentity } from './identity.js';
import type {
  AgentIdentity,
  AgentRole,
  AgentStatus,
  Artifact,
  BoardSnapshotAgentSummary,
  BoardSnapshotCardSummary,
  BoardSnapshotOutput,
  Card,
  EventRecord,
  Lease,
} from '@bureauhaus/core';
import {
  type AvatarDirection,
  type AvatarState,
  type ResolvedAvatarConfig,
  composeAvatarConfig,
  randomizeAvatarConfig,
  renderDeskCompanion,
  resolveAgentAvatarConfig,
} from './avatar-composer.js';
import {
  ISO_AVATAR_HEIGHT,
  ISO_AVATAR_WIDTH,
  cardinalToIsoDirection,
  renderIsoAvatarFrame,
  renderIsoAvatarShadow,
} from './iso-avatars.js';
import {
  type IsoCanvasContext,
  computeIsoDepthKey,
  drawIsoDiamond,
  gridToIso,
  isoToGrid,
} from './iso-math.js';
import {
  ISO_PROP_CATALOG,
  getIsoPropDepthKeys,
  getIsoSeatAnchor,
  renderIsoPropBack,
  renderIsoPropFront,
  renderIsoPropShadow,
} from './iso-props.js';
import {
  STUDIO_DESKS,
  type IsoPartitionSegment,
  type IsoRoomMetrics,
  type IsoRoomRenderOptions,
  type IsoStudioLayout,
  createDefaultIsoStudioLayout,
  getDefaultIsoRoomMetrics,
  renderIsoAmbientOcclusion,
  renderIsoFloorAndShell,
  renderIsoLightingLayer,
  renderIsoPartitionSegment,
} from './iso-room.js';
import {
  type PixelBounds,
  type PixelCanvasContext,
  STUDIO_PALETTE,
  type StudioDepartmentId,
  type TimeOfDayLighting,
  drawPixelBitmap,
  drawPixelRect,
  getDepartmentRamp,
  getTimeOfDayLighting,
  hexWithAlpha,
  isStudioDepartmentId,
  measurePixelTextWidth,
  renderPixelText,
} from './palette.js';
import {
  type GridPoint,
  type WalkableGrid,
  buildIsoWalkableGrid,
  computeDirection,
  findGridPath,
  interpolateActorPosition,
  isTileWalkable,
  resolveIsoPropApproachTile,
} from './pathfinding.js';
import { PROP_CATALOG } from './props-catalog.js';
import type { StudioPropPlacement } from './room-art.js';

export type StudioCardLike = Card | BoardSnapshotCardSummary;

export interface IsoStudioSceneLayout extends IsoStudioLayout {
  readonly props: readonly StudioPropPlacement[];
}

export interface StudioSyncInput {
  readonly snapshot: BoardSnapshotOutput;
  readonly agents?: readonly AgentIdentity[] | undefined;
  readonly cards?: readonly StudioCardLike[] | undefined;
  readonly leases?: readonly Lease[] | undefined;
  readonly artifacts?: readonly Artifact[] | undefined;
  readonly events?: readonly EventRecord[] | undefined;
}

export interface StudioActorState {
  readonly agentId: string;
  readonly displayName: string;
  readonly departmentId: StudioDepartmentId;
  readonly seatId: string;
  readonly avatar: ResolvedAvatarConfig;
  readonly status: AgentStatus;
  readonly state: AvatarState;
  readonly direction: AvatarDirection;
  readonly tileX: number;
  readonly tileY: number;
  readonly zOffsetPx: number;
  readonly seated: boolean;
  readonly depthKey: number;
  readonly role?: AgentRole | undefined;
  readonly harness?: string | undefined;
  readonly dockTile: GridPoint;
  readonly path: readonly GridPoint[];
  readonly pathProgress: number;
  readonly targetPropId: string | null;
  readonly currentCard: StudioCardLike | null;
  readonly activeLease: Lease | null;
  readonly latestArtifact: Artifact | null;
  readonly celebrateTicksRemaining: number;
  readonly loungeDwellTicksRemaining: number;
  readonly loungeCycleIndex: number;
  readonly isDefaultCrew: boolean;
  readonly departing: boolean;
}

export type StudioHitTarget =
  | { readonly type: 'agent'; readonly agentId: string }
  | { readonly type: 'prop'; readonly propId: string };

export interface StudioCompositorOptions {
  readonly scale?: number | undefined;
  readonly originX?: number | undefined;
  readonly originY?: number | undefined;
  readonly canvasWidth?: number | undefined;
  readonly canvasHeight?: number | undefined;
  readonly hourOfDay?: number | undefined;
  readonly lighting?: TimeOfDayLighting | undefined;
  readonly selectedAgentId?: string | null | undefined;
  readonly hoveredAgentId?: string | null | undefined;
  readonly selectedPropId?: string | null | undefined;
  readonly hoveredPropId?: string | null | undefined;
  readonly showNameplates?: boolean | undefined;
  readonly paintBackdrop?: boolean | undefined;
}

export const MAX_VISIBLE_STUDIO_ACTORS = 18;

export interface StudioSimulationOptions {
  readonly layout?: IsoStudioSceneLayout | IsoStudioLayout | undefined;
  readonly props?: readonly StudioPropPlacement[] | undefined;
  readonly walkTilesPerTick?: number | undefined;
  readonly loungeDwellTicks?: number | undefined;
  readonly celebrateDurationTicks?: number | undefined;
  readonly showDemoCrew?: boolean | undefined;
  readonly maxVisibleActors?: number | undefined;
}

interface MutableActorRecord {
  agentId: string;
  displayName: string;
  departmentId: StudioDepartmentId;
  seatId: string;
  avatar: ResolvedAvatarConfig;
  status: AgentStatus;
  state: AvatarState;
  direction: AvatarDirection;
  tileX: number;
  tileY: number;
  zOffsetPx: number;
  seated: boolean;
  depthKey: number;
  role?: AgentRole | undefined;
  harness?: string | undefined;
  dockTile: GridPoint;
  path: GridPoint[];
  pathProgress: number;
  targetPropId: string | null;
  currentCard: StudioCardLike | null;
  activeLease: Lease | null;
  latestArtifact: Artifact | null;
  celebrateTicksRemaining: number;
  loungeDwellTicksRemaining: number;
  loungeCycleIndex: number;
  isDefaultCrew: boolean;
  departing: boolean;
  departTicksRemaining: number;
  workTick: number;
}

interface ScreenBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const DEFAULT_WALK_TILES_PER_TICK = 0.08;
const DEFAULT_LOUNGE_DWELL_TICKS = 140;
const DEFAULT_CELEBRATE_TICKS = 75;
const DEFAULT_DEPART_FALLBACK_TICKS = 60;
const DEPART_FADE_TICKS = 15;
const DEPART_DOOR_FADE_TILES = 2;

const LOUNGE_TARGET_PRIORITY_TYPES = [
  'refrigerator',
  'espresso_machine',
  'water_cooler',
  'lounge_couch',
] as const;

const DEFAULT_CREW_ROSTER: readonly {
  readonly id: string;
  readonly displayName: string;
  readonly departmentId: StudioDepartmentId;
  readonly seatId: string;
  readonly status: AgentStatus;
  readonly seed: string;
}[] = [
  {
    id: 'crew-core-ada',
    displayName: 'Ada',
    departmentId: 'core',
    seatId: 'desk-1',
    status: 'working',
    seed: 'bureauhaus-crew-ada-core',
  },
  {
    id: 'crew-qa-lin',
    displayName: 'Lin',
    departmentId: 'qa',
    seatId: 'desk-2',
    status: 'working',
    seed: 'bureauhaus-crew-lin-qa',
  },
  {
    id: 'crew-art-mira',
    displayName: 'Mira',
    departmentId: 'art',
    seatId: 'desk-3',
    status: 'working',
    seed: 'bureauhaus-crew-mira-art',
  },
  {
    id: 'crew-sound-kai',
    displayName: 'Kai',
    departmentId: 'sound',
    seatId: 'desk-4',
    status: 'idle',
    seed: 'bureauhaus-crew-kai-sound',
  },
  {
    id: 'crew-ops-rex',
    displayName: 'Rex',
    departmentId: 'release',
    seatId: 'desk-5',
    status: 'working',
    seed: 'bureauhaus-crew-rex-ops',
  },
  {
    id: 'crew-noa',
    displayName: 'Noa',
    departmentId: 'art',
    seatId: 'desk-6',
    status: 'working',
    seed: 'bureauhaus-crew-noa',
  },
  {
    id: 'crew-ivy',
    displayName: 'Ivy',
    departmentId: 'core',
    seatId: 'desk-7',
    status: 'working',
    seed: 'bureauhaus-crew-ivy',
  },
];

export function createDefaultIsoStudioProps(): readonly StudioPropPlacement[] {
  function place(
    id: string,
    propType: StudioPropPlacement['propType'],
    tileX: number,
    tileY: number,
    variant = 0,
  ): StudioPropPlacement {
    return {
      id, propType, tileX, tileY, roomId: 'studio',
      interactive: !propType.startsWith('plant_') && propType !== 'pendant_lamp',
      options: { variant },
    };
  }

  return [
    ...STUDIO_DESKS.map(([x, y], i) => place(`desk-${i + 1}`, 'workstation_dual', x, y, i % 2)),
    place('mural-1', 'art_easel', 1, 4, 10),
    place('mural-2', 'art_easel', 1, 9, 11),
    place('sculpture', 'qa_oscilloscope', 8, 5, 10),
    place('project-table', 'sound_turntable', 8, 7, 10),
    place('table-light', 'pendant_lamp', 8, 8),
    place('library', 'bookshelf', 7, 1),
    place('sketches', 'whiteboard_release', 15, 2),
    place('render-farm', 'server_rack', 16, 10),
    place('cafe-fridge', 'refrigerator', 6, 10),
    place('cafe-espresso', 'espresso_machine', 3, 10),
    place('snacks', 'snack_shelf', 4, 10),
    place('water', 'water_cooler', 7, 10),
    place('sofa', 'lounge_couch', 10, 10),
    place('loveseat', 'lounge_couch', 12, 10, 1),
    place('cafe-book', 'bookshelf', 2, 12),
    place('lounge-plant', 'plant_monstera', 14, 12),
    place('fern', 'plant_monstera', 9, 10),
    place('fig', 'plant_fiddle', 14, 10),
    place('corner-fig', 'plant_fiddle', 1, 12),
    place('window-fern', 'plant_monstera', 9, 1),
    place('studio-fig', 'plant_fiddle', 16, 5),
  ];
}

export function createDefaultIsoStudioSceneLayout(): IsoStudioSceneLayout {
  return {
    ...createDefaultIsoStudioLayout(),
    props: createDefaultIsoStudioProps(),
  };
}

function normalizeDepartmentId(raw: string | null | undefined): StudioDepartmentId {
  if (!raw) {
    return 'core';
  }
  const clean = raw.trim().toLowerCase();
  if (clean === 'release_hub' || clean === 'ops') {
    return 'release';
  }
  if (isStudioDepartmentId(clean)) {
    return clean;
  }
  return 'core';
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function getCardLeaseAgentId(card: StudioCardLike): string | null {
  return 'active_lease_agent_id' in card ? card.active_lease_agent_id : null;
}

function readJsonStringField(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) {
    return null;
  }
  const value: unknown = Reflect.get(obj, key);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function snapshotSummaryToIdentity(
  summary: BoardSnapshotAgentSummary,
  fallbackLastSeenAt: string,
): AgentIdentity {
  return {
    id: summary.id,
    display_name: summary.display_name,
    department_id: summary.department_id,
    seat_id: null,
    avatar_seed: summary.id,
    avatar_config_json: '{}',
    status: summary.status,
    current_card_id: summary.current_card_id,
    latest_artifact_id: null,
    last_seen_at: fallbackLastSeenAt,
    ...(summary.role !== undefined ? { role: summary.role } : {}),
    ...(summary.harness !== undefined ? { harness: summary.harness } : {}),
  };
}

function compareIsoTimestampDesc(a: string, b: string): number {
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  if (a === b) {
    return 0;
  }
  return b < a ? -1 : 1;
}

function getActorRenderAlpha(
  actor: Pick<MutableActorRecord, 'departing' | 'departTicksRemaining' | 'path' | 'pathProgress'>,
): number {
  if (!actor.departing) {
    return 1;
  }
  const tickFade =
    actor.departTicksRemaining < DEPART_FADE_TICKS
      ? Math.max(0.08, Math.min(1, actor.departTicksRemaining / DEPART_FADE_TICKS))
      : 1;
  const remainingTiles =
    actor.path.length === 0 ? 0 : Math.max(0, actor.path.length - actor.pathProgress);
  const doorFade =
    remainingTiles < DEPART_DOOR_FADE_TILES
      ? Math.max(0.08, Math.min(1, remainingTiles / DEPART_DOOR_FADE_TILES))
      : 1;
  return Math.min(tickFade, doorFade);
}

function withIsoAlpha(ctx: IsoCanvasContext, alpha: number, draw: () => void): void {
  if (alpha >= 1) {
    draw();
    return;
  }
  const hasSaveRestore = typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  const prevAlpha = ctx.globalAlpha;
  const baseAlpha = typeof prevAlpha === 'number' && Number.isFinite(prevAlpha) ? prevAlpha : 1;
  if (hasSaveRestore) {
    ctx.save?.();
  }
  ctx.globalAlpha = baseAlpha * alpha;
  try {
    draw();
  } finally {
    if (hasSaveRestore) {
      ctx.restore?.();
    }
    ctx.globalAlpha = typeof prevAlpha === 'number' ? prevAlpha : 1;
  }
}

function getRoomDoorSpawnTile(
  layout: IsoStudioLayout,
  grid: WalkableGrid,
  roomId: string,
): GridPoint | null {
  const room = layout.rooms.find((r) => r.id === roomId);
  if (room) {
    const doorRowY =
      room.zone.y < layout.corridorZone.y
        ? room.zone.y + room.zone.height - 1
        : room.zone.y;
    for (const door of room.doorways) {
      for (let tx = door.startTile; tx < door.startTile + door.widthTiles; tx += 1) {
        if (isTileWalkable(grid, tx, doorRowY)) {
          return { x: tx, y: doorRowY };
        }
      }
    }
  }

  for (
    let tx = layout.corridorZone.x;
    tx < layout.corridorZone.x + layout.corridorZone.width;
    tx += 1
  ) {
    if (isTileWalkable(grid, tx, layout.corridorZone.y)) {
      return { x: tx, y: layout.corridorZone.y };
    }
  }
  return null;
}

function getActorFootScreenPoint(
  actor: Pick<MutableActorRecord, 'tileX' | 'tileY' | 'zOffsetPx'>,
  originX: number,
  originY: number,
  scale: number,
): { readonly sx: number; readonly sy: number } {
  return gridToIso(
    (actor.tileX + 0.5) * scale,
    (actor.tileY + 0.5) * scale,
    actor.zOffsetPx * scale,
    originX,
    originY,
  );
}

function computeIsoActorScreenBox(
  actor: Pick<MutableActorRecord, 'tileX' | 'tileY' | 'zOffsetPx'>,
  originX: number,
  originY: number,
  scale: number,
): ScreenBox {
  const foot = getActorFootScreenPoint(actor, originX, originY, scale);
  const halfW = Math.round((ISO_AVATAR_WIDTH * scale) / 2);
  return {
    minX: Math.round(foot.sx - halfW),
    maxX: Math.round(foot.sx + halfW),
    minY: Math.round(foot.sy - ISO_AVATAR_HEIGHT * scale),
    maxY: Math.round(foot.sy + 2 * scale),
  };
}

function computeIsoPropScreenBox(
  prop: StudioPropPlacement,
  originX: number,
  originY: number,
  scale: number,
): ScreenBox {
  const spec = ISO_PROP_CATALOG[prop.propType];
  const minGx = prop.tileX * scale;
  const minGy = prop.tileY * scale;
  const maxGx = (prop.tileX + spec.footprintW) * scale;
  const maxGy = (prop.tileY + spec.footprintD) * scale;
  const zBot = spec.zOffsetPx * scale;
  const zTop = (spec.zOffsetPx + spec.heightPx) * scale;

  const leftCorner = gridToIso(minGx, maxGy, zBot, originX, originY);
  const rightCorner = gridToIso(maxGx, minGy, zBot, originX, originY);
  const topCorner = gridToIso(minGx, minGy, zTop, originX, originY);
  const botCorner = gridToIso(maxGx, maxGy, zBot, originX, originY);

  return {
    minX: Math.round(leftCorner.sx),
    maxX: Math.round(rightCorner.sx),
    minY: Math.round(topCorner.sy),
    maxY: Math.round(botCorner.sy),
  };
}

function isPointInBox(x: number, y: number, box: ScreenBox): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

const PM_CROWN_BITMAP = ['G.G.G', 'GGGGG', 'BBBBB'] as const;
const PM_CROWN_PALETTE = { G: '#ffd382', B: '#e0a63e' } as const;
const MAX_NAMEPLATE_CHARS = 18;

const ROLE_PERSONA_NAMEPLATES: Readonly<Record<string, string>> = {
  'pm-overlord': 'PM',
  'core-engineer': 'CORE',
  'ui-engineer': 'UI',
  'qa-verifier': 'QA',
  'iso-artist': 'ART',
  'avatar-artist': 'ART',
  'server-engineer': 'SERVER',
  'ops-engineer': 'OPS',
  'release-engineer': 'REL',
  'cli-engineer': 'CLI',
};

function normalizePersonaKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function matchKnownPersonaLabel(raw: string): string | null {
  const key = normalizePersonaKey(raw);
  if (!key) {
    return null;
  }
  return ROLE_PERSONA_NAMEPLATES[key] ?? null;
}

/**
 * Formats an agent display name or ID into a readable pixel nameplate label.
 * Abbreviates known Bureauhaus role personas cleanly and preserves whole
 * readable words for custom agent names instead of mid-word slicing.
 */
export function formatAgentNameplateLabel(displayName: string, agentId = ''): string {
  const personaMatch = matchKnownPersonaLabel(displayName.trim() || agentId);
  if (personaMatch) {
    return personaMatch;
  }

  const primarySegment = (displayName.split('·')[0] ?? '').trim();
  const rawSource = primarySegment || displayName.trim() || agentId.trim();
  if (!rawSource) {
    return 'AGENT';
  }
  const source =
    agentId && rawSource === agentId
      ? resolveDisplayName(agentId, rawSource)
      : rawSource;

  const words = source
    .toUpperCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^A-Z0-9.+:/!?\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);

  if (words.length === 0) {
    return 'AGENT';
  }

  const firstWord = words[0]!;
  if (firstWord.length > MAX_NAMEPLATE_CHARS) {
    return firstWord.slice(0, MAX_NAMEPLATE_CHARS);
  }

  let label = firstWord;
  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${label} ${words[i]!}`;
    if (candidate.length > MAX_NAMEPLATE_CHARS) {
      break;
    }
    label = candidate;
  }
  return label;
}

function getPropDepthKey(prop: StudioPropPlacement): number {
  return getIsoPropDepthKeys(prop.propType, prop.tileX, prop.tileY).frontDepth;
}

function hasLayoutProps(
  layout: IsoStudioSceneLayout | IsoStudioLayout,
): layout is IsoStudioSceneLayout {
  return 'props' in layout && Array.isArray(layout.props);
}

export class StudioSimulation {
  readonly layout: IsoStudioSceneLayout;
  readonly grid: WalkableGrid;

  private readonly walkTilesPerTick: number;
  private readonly loungeDwellTicks: number;
  private readonly celebrateDurationTicks: number;
  private readonly maxVisibleActors: number;

  private readonly propsById = new Map<string, StudioPropPlacement>();
  private readonly loungeTargetProps: StudioPropPlacement[] = [];
  private readonly workstationProps: StudioPropPlacement[] = [];
  private readonly actors = new Map<string, MutableActorRecord>();
  private readonly avatarOverrides = new Map<string, ResolvedAvatarConfig>();
  private readonly processedEventIds = new Set<string>();

  private frameTick = 0;
  private hasLiveSync = false;
  private showDemoCrew: boolean;
  private lastSyncInput: StudioSyncInput | null = null;
  private lastTransform: { originX: number; originY: number; scale: number };

  constructor(options: StudioSimulationOptions = {}) {
    this.showDemoCrew = options.showDemoCrew === true;
    const baseLayout = options.layout ?? createDefaultIsoStudioSceneLayout();
    const existingProps = hasLayoutProps(baseLayout) ? baseLayout.props : undefined;
    const resolvedProps: readonly StudioPropPlacement[] =
      options.props ??
      existingProps ??
      (baseLayout.id === 'bureauhaus-iso-studio' ? createDefaultIsoStudioProps() : []);

    this.layout = {
      ...baseLayout,
      props: resolvedProps,
    };
    this.grid = buildIsoWalkableGrid(this.layout);

    const defaultMetrics = getDefaultIsoRoomMetrics(this.layout, { scale: 1 });
    this.lastTransform = {
      originX: defaultMetrics.originX,
      originY: defaultMetrics.originY,
      scale: defaultMetrics.scale,
    };

    this.walkTilesPerTick =
      options.walkTilesPerTick !== undefined && options.walkTilesPerTick > 0
        ? options.walkTilesPerTick
        : DEFAULT_WALK_TILES_PER_TICK;
    this.loungeDwellTicks =
      options.loungeDwellTicks !== undefined && options.loungeDwellTicks > 0
        ? Math.round(options.loungeDwellTicks)
        : DEFAULT_LOUNGE_DWELL_TICKS;
    this.celebrateDurationTicks =
      options.celebrateDurationTicks !== undefined && options.celebrateDurationTicks > 0
        ? Math.round(options.celebrateDurationTicks)
        : DEFAULT_CELEBRATE_TICKS;
    this.maxVisibleActors =
      options.maxVisibleActors !== undefined && Number.isFinite(options.maxVisibleActors)
        ? Math.max(0, Math.floor(options.maxVisibleActors))
        : MAX_VISIBLE_STUDIO_ACTORS;

    for (const prop of this.layout.props) {
      this.propsById.set(prop.id, prop);
      if (prop.propType === 'workstation_dual') {
        this.workstationProps.push(prop);
      }
    }

    for (const targetType of LOUNGE_TARGET_PRIORITY_TYPES) {
      for (const prop of this.layout.props) {
        if (prop.propType === targetType) {
          this.loungeTargetProps.push(prop);
        }
      }
    }
  }

  getTick(): number {
    return this.frameTick;
  }

  getShowDemoCrew(): boolean {
    return this.showDemoCrew;
  }

  setShowDemoCrew(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.showDemoCrew === next) {
      return;
    }
    this.showDemoCrew = next;
    if (this.lastSyncInput !== null) {
      this.sync(this.lastSyncInput);
    }
  }

  getMetrics(
    options: Pick<
      StudioCompositorOptions,
      'scale' | 'originX' | 'originY' | 'canvasWidth' | 'canvasHeight'
    > = {},
  ): IsoRoomMetrics {
    return getDefaultIsoRoomMetrics(this.layout, options);
  }

  private computeActorDepthKey(
    actor: Pick<MutableActorRecord, 'tileX' | 'tileY' | 'seated' | 'targetPropId' | 'state'>,
  ): number {
    if (
      actor.seated &&
      actor.targetPropId !== null &&
      actor.state !== 'walk' &&
      actor.state !== 'celebrate' &&
      actor.state !== 'blocked'
    ) {
      const targetProp = this.propsById.get(actor.targetPropId);
      if (targetProp) {
        const anchor = getIsoSeatAnchor(
          targetProp.propType,
          targetProp.tileX,
          targetProp.tileY,
        );
        if (anchor) {
          return anchor.depthKey;
        }
      }
    }
    return computeIsoDepthKey(actor.tileX, actor.tileY, 0.5, 0.5, 0, 1);
  }

  private toActorState(actor: MutableActorRecord): StudioActorState {
    return {
      agentId: actor.agentId,
      displayName: actor.displayName,
      departmentId: actor.departmentId,
      seatId: actor.seatId,
      avatar: actor.avatar,
      status: actor.status,
      state: actor.state,
      direction: actor.direction,
      tileX: actor.tileX,
      tileY: actor.tileY,
      zOffsetPx: actor.zOffsetPx,
      seated: actor.seated,
      depthKey: this.computeActorDepthKey(actor),
      role: actor.role,
      harness: actor.harness,
      dockTile: actor.dockTile,
      path: actor.path,
      pathProgress: actor.pathProgress,
      targetPropId: actor.targetPropId,
      currentCard: actor.currentCard,
      activeLease: actor.activeLease,
      latestArtifact: actor.latestArtifact,
      celebrateTicksRemaining: actor.celebrateTicksRemaining,
      loungeDwellTicksRemaining: actor.loungeDwellTicksRemaining,
      loungeCycleIndex: actor.loungeCycleIndex,
      isDefaultCrew: actor.isDefaultCrew,
      departing: actor.departing,
    };
  }

  getActors(): StudioActorState[] {
    return Array.from(this.actors.values())
      .filter((actor) => !actor.departing)
      .map((actor) => this.toActorState(actor));
  }

  getActor(agentId: string): StudioActorState | null {
    const actor = this.actors.get(agentId);
    if (!actor) {
      return null;
    }
    return this.toActorState(actor);
  }

  getActorForProp(propId: string): StudioActorState | null {
    for (const actor of this.actors.values()) {
      if (!actor.departing && (actor.seatId === propId || actor.targetPropId === propId)) {
        return this.getActor(actor.agentId);
      }
    }
    return null;
  }

  getOpenFridgeIds(): Set<string> {
    const open = new Set<string>();
    for (const actor of this.actors.values()) {
      if (
        !actor.departing &&
        actor.status === 'idle' &&
        actor.celebrateTicksRemaining === 0 &&
        actor.path.length === 0 &&
        actor.targetPropId !== null
      ) {
        const prop = this.propsById.get(actor.targetPropId);
        if (prop?.propType === 'refrigerator') {
          open.add(prop.id);
        }
      }
    }
    return open;
  }

  getActivePropIds(): Set<string> {
    const active = new Set<string>();
    for (const prop of this.layout.props) {
      if (
        prop.propType === 'espresso_machine' ||
        prop.propType === 'server_rack' ||
        prop.propType === 'water_cooler' ||
        prop.propType === 'qa_oscilloscope' ||
        prop.propType === 'sound_turntable' ||
        prop.propType === 'art_easel'
      ) {
        active.add(prop.id);
      }
    }
    for (const actor of this.actors.values()) {
      if (
        !actor.departing &&
        actor.path.length === 0 &&
        actor.targetPropId !== null &&
        (actor.state === 'type' || actor.state === 'read' || actor.state === 'celebrate')
      ) {
        active.add(actor.targetPropId);
      }
    }
    return active;
  }

  triggerCelebrate(agentId: string, durationTicks: number = this.celebrateDurationTicks): boolean {
    const actor = this.actors.get(agentId);
    if (!actor || actor.departing) {
      return false;
    }
    actor.celebrateTicksRemaining = Math.max(1, Math.round(durationTicks));
    actor.state = 'celebrate';
    actor.direction = 'down';
    actor.path = [];
    actor.pathProgress = 0;
    actor.seated = false;
    actor.zOffsetPx = 0;
    actor.tileX = actor.dockTile.x;
    actor.tileY = actor.dockTile.y;
    actor.depthKey = this.computeActorDepthKey(actor);
    return true;
  }

  randomizeAllAvatars(rng: () => number = () => Math.random()): void {
    for (const actor of this.actors.values()) {
      const nextConfig = randomizeAvatarConfig(rng, actor.departmentId);
      actor.avatar = nextConfig;
      this.avatarOverrides.set(actor.agentId, nextConfig);
    }
  }

  sync(input: StudioSyncInput): void {
    this.lastSyncInput = input;
    const cardsById = new Map<string, StudioCardLike>();
    const leaseAgentByCardId = new Map<string, string>();
    for (const card of input.snapshot.cards) {
      cardsById.set(card.id, card);
      if (card.active_lease_agent_id) {
        leaseAgentByCardId.set(card.id, card.active_lease_agent_id);
      }
    }
    for (const card of input.cards ?? []) {
      cardsById.set(card.id, card);
      const leaseAgent = getCardLeaseAgentId(card);
      if (leaseAgent) {
        leaseAgentByCardId.set(card.id, leaseAgent);
      }
    }

    const activeLeasesByAgent = new Map<string, Lease>();
    const activeLeasesByCard = new Map<string, Lease>();
    for (const lease of input.leases ?? []) {
      if (lease.status === 'active') {
        activeLeasesByAgent.set(lease.agent_id, lease);
        activeLeasesByCard.set(lease.card_id, lease);
      }
    }

    const sortedArtifacts = [...(input.artifacts ?? [])].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );
    const artifactsById = new Map<string, Artifact>();
    const newestArtifactByCard = new Map<string, Artifact>();
    const newestArtifactByAgent = new Map<string, Artifact>();
    for (const art of sortedArtifacts) {
      artifactsById.set(art.id, art);
      if (!newestArtifactByCard.has(art.card_id)) {
        newestArtifactByCard.set(art.card_id, art);
      }
      if (!newestArtifactByAgent.has(art.agent_id)) {
        newestArtifactByAgent.set(art.agent_id, art);
      }
    }

    const providedAgents = input.agents ?? [];
    const fallbackLastSeenAt = new Date().toISOString();
    const mergedIdentities = new Map<string, AgentIdentity>();
    for (const agent of providedAgents) {
      mergedIdentities.set(agent.id, agent);
    }
    for (const summary of input.snapshot.active_agents) {
      const existing = mergedIdentities.get(summary.id);
      if (!existing) {
        mergedIdentities.set(summary.id, snapshotSummaryToIdentity(summary, fallbackLastSeenAt));
      } else {
        mergedIdentities.set(summary.id, {
          ...existing,
          status: summary.status,
          current_card_id: summary.current_card_id ?? existing.current_card_id,
          department_id: summary.department_id ?? existing.department_id,
          role: summary.role ?? existing.role,
          harness: summary.harness ?? existing.harness,
        });
      }
    }

    const eligibleIdentities = Array.from(mergedIdentities.values()).filter(
      (identity) => identity.status !== 'offline',
    );

    const isInitialSync = !this.hasLiveSync;
    const useDefaultCrew = eligibleIdentities.length === 0 && this.showDemoCrew;
    const previousCardByAgent = new Map<string, string | null>();
    for (const [id, actor] of this.actors.entries()) {
      previousCardByAgent.set(id, actor.currentCard?.id ?? null);
    }

    const activeIds = new Set<string>();
    const claimedSeatIds = new Set<string>();
    const seatOccupancy = new Map<string, number>();

    if (useDefaultCrew) {
      for (const member of DEFAULT_CREW_ROSTER) {
        activeIds.add(member.id);
        claimedSeatIds.add(member.seatId);
        seatOccupancy.set(member.seatId, (seatOccupancy.get(member.seatId) ?? 0) + 1);
        const avatar =
          this.avatarOverrides.get(member.id) ??
          composeAvatarConfig(member.seed, { departmentId: member.departmentId });

        this.upsertActor({
          agentId: member.id,
          displayName: member.displayName,
          departmentId: member.departmentId,
          seatId: member.seatId,
          avatar,
          status: member.status,
          currentCard: null,
          activeLease: null,
          latestArtifact: null,
          isDefaultCrew: true,
          role: member.id === 'crew-core-ada' ? 'pm' : 'subagent',
          harness: undefined,
          isInitialSync,
          hasAssignedSeat: true,
        });
      }
    } else if (eligibleIdentities.length > 0) {
      const candidates = eligibleIdentities.map((identity) => {
        const lease =
          activeLeasesByAgent.get(identity.id) ??
          (identity.current_card_id ? activeLeasesByCard.get(identity.current_card_id) : undefined) ??
          null;

        const card =
          (identity.current_card_id ? cardsById.get(identity.current_card_id) : undefined) ??
          (lease ? cardsById.get(lease.card_id) : undefined) ??
          Array.from(cardsById.values()).find(
            (c) => (getCardLeaseAgentId(c) ?? leaseAgentByCardId.get(c.id)) === identity.id,
          ) ??
          null;

        const latestArtifact =
          (identity.latest_artifact_id
            ? artifactsById.get(identity.latest_artifact_id)
            : undefined) ??
          (lease?.latest_artifact_id
            ? artifactsById.get(lease.latest_artifact_id)
            : undefined) ??
          (card ? newestArtifactByCard.get(card.id) : undefined) ??
          newestArtifactByAgent.get(identity.id) ??
          null;

        let effectiveStatus: AgentStatus = identity.status;
        if (card?.column === 'blocked') {
          effectiveStatus = 'blocked';
        } else if (
          effectiveStatus !== 'blocked' &&
          (lease !== null ||
            (card !== null &&
              card.column === 'in_progress' &&
              (getCardLeaseAgentId(card) ?? leaseAgentByCardId.get(card.id)) === identity.id))
        ) {
          effectiveStatus = 'working';
        }

        const hasActiveCurrentCard =
          card !== null
            ? card.column === 'in_progress' || card.column === 'blocked' || card.column === 'review'
            : identity.current_card_id !== null;

        const priorityTier =
          effectiveStatus === 'working' ||
          effectiveStatus === 'blocked' ||
          lease !== null ||
          hasActiveCurrentCard
            ? 0
            : identity.role === 'pm'
              ? 1
              : 2;

        return {
          identity,
          lease,
          card,
          latestArtifact,
          effectiveStatus,
          priorityTier,
        };
      });

      const rankedCandidates = [...candidates].sort((a, b) => {
        if (a.priorityTier !== b.priorityTier) {
          return a.priorityTier - b.priorityTier;
        }
        const tsDiff = compareIsoTimestampDesc(a.identity.last_seen_at, b.identity.last_seen_at);
        if (tsDiff !== 0) {
          return tsDiff;
        }
        return a.identity.id < b.identity.id ? -1 : a.identity.id > b.identity.id ? 1 : 0;
      });

      const visibleIds = new Set(
        rankedCandidates.slice(0, this.maxVisibleActors).map((entry) => entry.identity.id),
      );
      const visibleCandidates = candidates.filter((entry) => visibleIds.has(entry.identity.id));
      const assignedCrewNames = assignCrewNames(visibleCandidates.map((entry) => entry.identity.id));
      // Explicit workstation reservations survive roster changes, regardless of role.
      const reserved = new Map<string, string>();
      for (const { identity } of visibleCandidates) {
        const seat = identity.seat_id;
        if (seat && this.propsById.get(seat)?.propType === 'workstation_dual' && !claimedSeatIds.has(seat)) {
          claimedSeatIds.add(seat);
          reserved.set(identity.id, seat);
        }
      }
      for (const { identity } of visibleCandidates) {
        const seat = this.actors.get(identity.id)?.seatId;
        if (seat && !reserved.has(identity.id) && !claimedSeatIds.has(seat)) {
          claimedSeatIds.add(seat);
          reserved.set(identity.id, seat);
        }
      }
      for (const { identity, lease, card, latestArtifact, effectiveStatus } of visibleCandidates) {
        activeIds.add(identity.id);
        const dept = normalizeDepartmentId(identity.department_id);
        const seatId = reserved.get(identity.id) ?? this.allocateSeatId(claimedSeatIds, seatOccupancy);
        claimedSeatIds.add(seatId);
        seatOccupancy.set(seatId, (seatOccupancy.get(seatId) ?? 0) + 1);

        const avatar =
          this.avatarOverrides.get(identity.id) ?? resolveAgentAvatarConfig(identity);

        this.upsertActor({
          agentId: identity.id,
          displayName: identity.display_name,
          assignedNames: assignedCrewNames,
          departmentId: dept,
          seatId,
          avatar,
          status: effectiveStatus,
          currentCard: card,
          activeLease: lease,
          latestArtifact,
          isDefaultCrew: false,
          role: identity.role,
          harness: identity.harness,
          isInitialSync,
          hasAssignedSeat:
            identity.seat_id !== null ||
            card !== null ||
            lease !== null ||
            identity.current_card_id !== null,
        });
      }
    }

    for (const existingId of Array.from(this.actors.keys())) {
      if (activeIds.has(existingId)) {
        continue;
      }
      const existing = this.actors.get(existingId);
      if (!existing) {
        continue;
      }
      if (isInitialSync || existing.isDefaultCrew) {
        this.actors.delete(existingId);
        continue;
      }
      if (!existing.departing) {
        this.beginActorDeparture(existing);
      }
    }

    if (this.actors.size > 0) {
      this.hasLiveSync = true;
    }

    for (const event of input.events ?? []) {
      if (this.processedEventIds.has(event.id)) {
        continue;
      }
      this.processedEventIds.add(event.id);
      if (event.event_type !== 'card.completed' && event.event_type !== 'receipt.verified') {
        continue;
      }

      const payloadObj = safeParseJsonObject(event.payload_json);
      const afterObj = safeParseJsonObject(event.after_json);
      const eventCardId =
        event.entity_type === 'card'
          ? event.entity_id
          : readJsonStringField(payloadObj, 'card_id') ??
            readJsonStringField(afterObj, 'card_id');
      const payloadAgentId =
        readJsonStringField(payloadObj, 'agent_id') ??
        readJsonStringField(afterObj, 'agent_id');

      for (const actor of this.actors.values()) {
        if (actor.departing) {
          continue;
        }
        const matchesActor =
          event.actor_id === actor.agentId ||
          payloadAgentId === actor.agentId ||
          (eventCardId !== null &&
            (actor.currentCard?.id === eventCardId ||
              previousCardByAgent.get(actor.agentId) === eventCardId));

        if (matchesActor) {
          this.triggerCelebrate(actor.agentId);
        }
      }
    }
  }

  private allocateSeatId(
    claimedSeatIds: ReadonlySet<string>,
    seatOccupancy: ReadonlyMap<string, number>,
  ): string {
    const unclaimedAny = this.workstationProps.find((p) => !claimedSeatIds.has(p.id));
    if (unclaimedAny) {
      return unclaimedAny.id;
    }

    // Scale smoothly beyond workstation count by choosing the least-occupied desk
    let bestProp: StudioPropPlacement | undefined;
    let bestCount = Number.POSITIVE_INFINITY;
    for (const candidate of this.workstationProps) {
      const count = seatOccupancy.get(candidate.id) ?? 0;
      if (count < bestCount) {
        bestCount = count;
        bestProp = candidate;
      }
    }
    if (bestProp) {
      return bestProp.id;
    }

    return 'unseated';
  }

  private upsertActor(params: {
    agentId: string;
    displayName: string;
    assignedNames?: ReadonlyMap<string, string>;
    departmentId: StudioDepartmentId;
    seatId: string;
    avatar: ResolvedAvatarConfig;
    status: AgentStatus;
    currentCard: StudioCardLike | null;
    activeLease: Lease | null;
    latestArtifact: Artifact | null;
    isDefaultCrew: boolean;
    role: AgentRole | undefined;
    harness: string | undefined;
    isInitialSync: boolean;
    hasAssignedSeat: boolean;
  }): void {
    const identity = resolveStudioIdentity(
      params.agentId,
      params.displayName,
      params.avatar,
      params.assignedNames,
    );
    const existing = this.actors.get(params.agentId);
    if (!existing) {
      const seatProp = this.propsById.get(params.seatId);
      const seatApproachTile = seatProp ? resolveIsoPropApproachTile(this.grid, seatProp) : null;
      const roomId = seatProp?.roomId ?? 'studio';
      const spawnTile =
        getRoomDoorSpawnTile(this.layout, this.grid, roomId) ??
        seatApproachTile ??
        { x: 3, y: 7 };

      const actorIndex = this.actors.size;
      const created: MutableActorRecord = {
        agentId: params.agentId,
        displayName: identity.displayName,
        departmentId: params.departmentId,
        seatId: params.seatId,
        avatar: identity.avatar,
        status: params.status,
        state: params.status === 'blocked' ? 'blocked' : 'idle',
        direction: 'down',
        tileX: spawnTile.x,
        tileY: spawnTile.y,
        zOffsetPx: 0,
        seated: false,
        depthKey: 0,
        role: params.role,
        harness: params.harness,
        dockTile: spawnTile,
        path: [],
        pathProgress: 0,
        targetPropId: null,
        currentCard: params.currentCard,
        activeLease: params.activeLease,
        latestArtifact: params.latestArtifact,
        celebrateTicksRemaining: 0,
        loungeDwellTicksRemaining: 0,
        loungeCycleIndex: actorIndex,
        isDefaultCrew: params.isDefaultCrew,
        departing: false,
        departTicksRemaining: 0,
        workTick: actorIndex * 37,
      };
      created.depthKey = this.computeActorDepthKey(created);
      this.actors.set(params.agentId, created);

      const shouldSpawnAtSeat =
        params.isInitialSync &&
        seatProp !== undefined &&
        (params.status === 'working' || params.hasAssignedSeat);

      if (shouldSpawnAtSeat && params.status === 'working') {
        created.dockTile = seatApproachTile ?? spawnTile;
        created.targetPropId = seatProp.id;
        created.path = [];
        created.pathProgress = 0;
        this.applyPropAnchor(created, seatProp);
        created.state = PROP_CATALOG[seatProp.propType].interactionSlot.pose;
        created.depthKey = this.computeActorDepthKey(created);
        return;
      }

      if (shouldSpawnAtSeat && params.status === 'idle' && seatApproachTile) {
        created.dockTile = seatApproachTile;
        created.tileX = seatApproachTile.x;
        created.tileY = seatApproachTile.y;
        created.zOffsetPx = 0;
        created.seated = false;
        created.state = 'idle';
        created.direction = PROP_CATALOG[seatProp.propType].interactionSlot.facing;
        created.targetPropId = seatProp.id;
        created.path = [];
        created.pathProgress = 0;
        created.loungeDwellTicksRemaining = this.loungeDwellTicks;
        created.depthKey = this.computeActorDepthKey(created);
        return;
      }

      this.reconcileActorGoal(created);
      return;
    }

    const wasDeparting = existing.departing;
    const seatChanged = existing.seatId !== params.seatId;
    const statusChanged = existing.status !== params.status;

    existing.displayName = identity.displayName;
    existing.departmentId = params.departmentId;
    existing.seatId = params.seatId;
    existing.avatar = identity.avatar;
    existing.status = params.status;
    existing.currentCard = params.currentCard;
    existing.activeLease = params.activeLease;
    existing.latestArtifact = params.latestArtifact;
    existing.isDefaultCrew = params.isDefaultCrew;
    existing.role = params.role;
    existing.harness = params.harness;
    existing.departing = false;
    existing.departTicksRemaining = 0;

    if (wasDeparting || seatChanged || statusChanged) {
      this.reconcileActorGoal(existing);
    }
  }

  private beginActorDeparture(actor: MutableActorRecord): void {
    actor.departing = true;
    actor.seated = false;
    actor.zOffsetPx = 0;
    actor.celebrateTicksRemaining = 0;
    actor.loungeDwellTicksRemaining = 0;
    actor.departTicksRemaining = DEFAULT_DEPART_FALLBACK_TICKS;
    actor.targetPropId = null;
    actor.pathProgress = 0;
    actor.tileX = actor.dockTile.x;
    actor.tileY = actor.dockTile.y;

    const seatProp = this.propsById.get(actor.seatId);
    const roomId = seatProp?.roomId ?? 'studio';
    const doorTile = getRoomDoorSpawnTile(this.layout, this.grid, roomId);
    const fullPath = doorTile ? findGridPath(this.grid, actor.dockTile, doorTile) : [];

    if (fullPath.length > 1) {
      actor.path = fullPath.slice(1);
      actor.state = 'walk';
      const nextStep = actor.path[0];
      if (nextStep) {
        actor.direction = computeDirection(actor.dockTile, nextStep, actor.direction);
      }
    } else {
      actor.path = [];
      actor.state = 'walk';
    }
    actor.depthKey = this.computeActorDepthKey(actor);
  }

  private reconcileActorGoal(actor: MutableActorRecord): void {
    if (actor.celebrateTicksRemaining > 0) {
      actor.state = 'celebrate';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }

    if (actor.status === 'blocked') {
      actor.path = [];
      actor.pathProgress = 0;
      actor.state = 'blocked';
      actor.direction = 'down';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.tileX = actor.dockTile.x;
      actor.tileY = actor.dockTile.y;
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }

    if (actor.status === 'working') {
      const seatProp = this.propsById.get(actor.seatId);
      if (!seatProp) {
        actor.state = 'type';
        actor.seated = false;
        actor.zOffsetPx = 0;
        actor.depthKey = this.computeActorDepthKey(actor);
        return;
      }
      if (actor.targetPropId === seatProp.id && actor.path.length === 0) {
        this.applyPropAnchor(actor, seatProp);
        actor.state = PROP_CATALOG[seatProp.propType].interactionSlot.pose;
        actor.depthKey = this.computeActorDepthKey(actor);
        return;
      }
      this.routeActorToProp(actor, seatProp);
      return;
    }

    const currentTarget = actor.targetPropId ? this.propsById.get(actor.targetPropId) : undefined;
    const isLoungeProp =
      currentTarget !== undefined &&
      this.loungeTargetProps.some((p) => p.id === currentTarget.id);

    if (!isLoungeProp) {
      this.pickNextLoungeTarget(actor);
    }
  }

  private pickNextLoungeTarget(actor: MutableActorRecord): void {
    if (this.loungeTargetProps.length === 0) {
      actor.targetPropId = null;
      actor.path = [];
      actor.state = 'idle';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }
    const nextIndex = actor.loungeCycleIndex % this.loungeTargetProps.length;
    const targetProp = this.loungeTargetProps[nextIndex];
    actor.loungeCycleIndex += 1;
    actor.loungeDwellTicksRemaining = this.loungeDwellTicks;
    if (targetProp) {
      this.routeActorToProp(actor, targetProp);
    }
  }

  private routeActorToProp(actor: MutableActorRecord, targetProp: StudioPropPlacement): void {
    const goalTile = resolveIsoPropApproachTile(this.grid, targetProp);
    if (!goalTile) {
      actor.targetPropId = targetProp.id;
      actor.path = [];
      actor.pathProgress = 0;
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }

    actor.targetPropId = targetProp.id;
    const fullPath = findGridPath(this.grid, actor.dockTile, goalTile);
    if (fullPath.length <= 1) {
      actor.path = [];
      actor.pathProgress = 0;
      this.applyArrivalAtProp(actor, targetProp, goalTile);
      return;
    }

    actor.tileX = actor.dockTile.x;
    actor.tileY = actor.dockTile.y;
    actor.zOffsetPx = 0;
    actor.seated = false;
    actor.path = fullPath.slice(1);
    actor.pathProgress = 0;
    actor.state = 'walk';
    actor.depthKey = this.computeActorDepthKey(actor);
    const nextStep = actor.path[0];
    if (nextStep) {
      actor.direction = computeDirection(actor.dockTile, nextStep, actor.direction);
    }
  }

  private applyPropAnchor(actor: MutableActorRecord, prop: StudioPropPlacement): void {
    const anchor = getIsoSeatAnchor(prop.propType, prop.tileX, prop.tileY);
    if (anchor) {
      actor.tileX = anchor.tileX;
      actor.tileY = anchor.tileY;
      actor.zOffsetPx = anchor.zOffsetPx;
      actor.direction = anchor.direction;
      actor.seated = anchor.seated;
      actor.depthKey = anchor.depthKey;
      return;
    }
    const def = PROP_CATALOG[prop.propType];
    actor.tileX = actor.dockTile.x;
    actor.tileY = actor.dockTile.y;
    actor.zOffsetPx = 0;
    actor.seated = false;
    actor.direction = def.interactionSlot.facing;
    actor.depthKey = this.computeActorDepthKey(actor);
  }

  private applyArrivalAtProp(
    actor: MutableActorRecord,
    prop: StudioPropPlacement,
    dockTile: GridPoint,
  ): void {
    const def = PROP_CATALOG[prop.propType];
    actor.dockTile = dockTile;
    this.applyPropAnchor(actor, prop);

    if (actor.status === 'blocked') {
      actor.state = 'blocked';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.tileX = actor.dockTile.x;
      actor.tileY = actor.dockTile.y;
      actor.depthKey = this.computeActorDepthKey(actor);
    } else if (actor.status === 'working') {
      actor.state = def.interactionSlot.pose;
      actor.depthKey = this.computeActorDepthKey(actor);
    } else {
      actor.state = def.interactionSlot.pose;
      actor.loungeDwellTicksRemaining = this.loungeDwellTicks;
      actor.depthKey = this.computeActorDepthKey(actor);
    }
  }

  step(ticks = 1): void {
    this.hasLiveSync = true;
    const stepCount = Number.isFinite(ticks) && ticks >= 1 ? Math.floor(ticks) : 1;
    for (let i = 0; i < stepCount; i += 1) {
      this.frameTick += 1;
      for (const actor of Array.from(this.actors.values())) {
        this.stepActorSingleTick(actor);
      }
    }
  }

  private advanceActorAlongPath(actor: MutableActorRecord): boolean {
    actor.state = 'walk';
    actor.seated = false;
    actor.zOffsetPx = 0;
    let remainingMove = this.walkTilesPerTick;

    while (remainingMove > 0 && actor.path.length > 0) {
      const nextTile = actor.path[0];
      if (!nextTile) {
        actor.path.shift();
        break;
      }
      const available = 1 - actor.pathProgress;
      if (remainingMove >= available) {
        remainingMove -= available;
        actor.dockTile = nextTile;
        actor.tileX = nextTile.x;
        actor.tileY = nextTile.y;
        actor.path.shift();
        actor.pathProgress = 0;

        if (actor.path.length > 0) {
          const upcoming = actor.path[0];
          if (upcoming) {
            actor.direction = computeDirection(actor.dockTile, upcoming, actor.direction);
          }
          actor.depthKey = this.computeActorDepthKey(actor);
        }
      } else {
        actor.pathProgress += remainingMove;
        remainingMove = 0;
        const interp = interpolateActorPosition(
          actor.dockTile,
          nextTile,
          actor.pathProgress,
          this.layout.tileH,
          this.lastTransform.scale,
          actor.direction,
        );
        actor.tileX = interp.tileX;
        actor.tileY = interp.tileY;
        actor.direction = interp.direction;
        actor.depthKey = this.computeActorDepthKey(actor);
      }
    }

    return actor.path.length === 0;
  }

  private stepActorSingleTick(actor: MutableActorRecord): void {
    actor.workTick += 1;

    if (actor.departing) {
      actor.departTicksRemaining -= 1;
      actor.seated = false;
      actor.zOffsetPx = 0;
      if (actor.path.length > 0) {
        this.advanceActorAlongPath(actor);
      }
      if (actor.path.length === 0 || actor.departTicksRemaining <= 0) {
        this.actors.delete(actor.agentId);
      }
      return;
    }

    if (actor.celebrateTicksRemaining > 0) {
      actor.celebrateTicksRemaining -= 1;
      actor.state = 'celebrate';
      actor.direction = 'down';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.depthKey = this.computeActorDepthKey(actor);
      if (actor.celebrateTicksRemaining === 0) {
        this.reconcileActorGoal(actor);
      }
      return;
    }

    if (actor.status === 'blocked') {
      actor.state = 'blocked';
      actor.direction = 'down';
      actor.seated = false;
      actor.zOffsetPx = 0;
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }

    if (actor.path.length > 0) {
      const arrived = this.advanceActorAlongPath(actor);
      if (arrived) {
        const targetProp = actor.targetPropId
          ? this.propsById.get(actor.targetPropId)
          : undefined;
        if (targetProp) {
          this.applyArrivalAtProp(actor, targetProp, actor.dockTile);
        } else {
          actor.state = actor.status === 'working' ? 'type' : 'idle';
          actor.depthKey = this.computeActorDepthKey(actor);
        }
      }
      return;
    }

    if (actor.status === 'working') {
      if (!actor.targetPropId) {
        this.reconcileActorGoal(actor);
        return;
      }
      actor.state = actor.workTick % 240 >= 180 ? 'read' : 'type';
      actor.depthKey = this.computeActorDepthKey(actor);
      return;
    }

    if (!actor.targetPropId) {
      this.pickNextLoungeTarget(actor);
      return;
    }
    if (actor.loungeDwellTicksRemaining > 0) {
      actor.loungeDwellTicksRemaining -= 1;
    }
    if (actor.loungeDwellTicksRemaining <= 0) {
      this.pickNextLoungeTarget(actor);
    }
  }

  render(ctx: PixelCanvasContext | IsoCanvasContext, options: StudioCompositorOptions = {}): void {
    const isoCtx: IsoCanvasContext = ctx;
    const metrics = this.getMetrics(options);
    const { originX, originY, scale, bounds } = metrics;
    this.lastTransform = { originX, originY, scale };

    const lighting =
      options.lighting ??
      getTimeOfDayLighting(options.hourOfDay !== undefined ? options.hourOfDay : 'midnight');

    const openFridgeIds = this.getOpenFridgeIds();
    const activePropIds = this.getActivePropIds();

    const roomOptions: IsoRoomRenderOptions = {
      originX,
      originY,
      canvasWidth: metrics.canvasWidth,
      canvasHeight: metrics.canvasHeight,
      scale,
      openFridgeIds,
      paintBackdrop: options.paintBackdrop,
    };

    // Pass 1: Cutaway diorama backdrop, floor slab, suite floors, rugs, and NW/NE exterior walls
    renderIsoFloorAndShell(isoCtx, this.layout, lighting, this.frameTick, roomOptions);

    // Pass 2: Corner/wall-base AO, prop contact + cast shadows, and grounded avatar oval shadows
    renderIsoAmbientOcclusion(isoCtx, this.layout, roomOptions);

    for (const prop of this.layout.props) {
      const doorOpen = openFridgeIds.has(prop.id) || prop.options?.doorOpen === true;
      renderIsoPropShadow(
        isoCtx,
        {
          propType: prop.propType,
          gx: prop.tileX,
          gy: prop.tileY,
          doorOpen,
        },
        originX,
        originY,
        lighting,
        { scale, bounds },
      );
    }

    for (const actor of this.actors.values()) {
      const floorShadowPt = gridToIso(
        (actor.tileX + 0.5) * scale,
        (actor.tileY + 0.5) * scale,
        0,
        originX,
        originY,
      );
      const celebrateHop = actor.state === 'celebrate' && Math.floor(this.frameTick / 6) % 4 >= 1;
      withIsoAlpha(isoCtx, getActorRenderAlpha(actor), () => {
        renderIsoAvatarShadow(isoCtx, floorShadowPt.sx, floorShadowPt.sy, scale, {
          bounds,
          airborne: celebrateHop,
        });
      });

      const isSelected = !actor.departing && options.selectedAgentId === actor.agentId;
      const isHovered = !actor.departing && options.hoveredAgentId === actor.agentId;
      if (isSelected || isHovered) {
        const deptRamp = getDepartmentRamp(actor.departmentId);
        const reticleTop = gridToIso(
          (actor.tileX + 0.05) * scale,
          (actor.tileY + 0.05) * scale,
          0,
          originX,
          originY,
        );
        drawIsoDiamond(
          isoCtx,
          reticleTop.sx,
          reticleTop.sy,
          0.9 * scale,
          0.9 * scale,
          hexWithAlpha(deptRamp.base, isSelected ? 0.28 : 0.16),
          isSelected ? deptRamp.highlight : deptRamp.light,
          bounds,
        );
      }
    }

    // Project light onto the floor and walls before placing opaque furniture and agents.
    renderIsoLightingLayer(isoCtx, this.layout, lighting, this.frameTick, roomOptions);

    // Pass 3: Unified Back-to-Front Painter's Sort (partitions + split props + 3/4 avatars)
    type IsoRenderItem =
      | {
          readonly kind: 'partition';
          readonly depthKey: number;
          readonly order: number;
          readonly partition: IsoPartitionSegment;
        }
      | {
          readonly kind: 'prop_back';
          readonly depthKey: number;
          readonly order: number;
          readonly prop: StudioPropPlacement;
        }
      | {
          readonly kind: 'prop_front';
          readonly depthKey: number;
          readonly order: number;
          readonly prop: StudioPropPlacement;
        }
      | {
          readonly kind: 'actor';
          readonly depthKey: number;
          readonly order: number;
          readonly actor: MutableActorRecord;
        };

    const queue: IsoRenderItem[] = [];
    for (const partition of this.layout.partitions) {
      queue.push({
        kind: 'partition',
        depthKey: partition.depthKey,
        order: 0,
        partition,
      });
    }
    for (const prop of this.layout.props) {
      const keys = getIsoPropDepthKeys(prop.propType, prop.tileX, prop.tileY);
      queue.push({
        kind: 'prop_back',
        depthKey: keys.backDepth,
        order: 1,
        prop,
      });
      if (keys.frontDepth > keys.backDepth) {
        queue.push({
          kind: 'prop_front',
          depthKey: keys.frontDepth,
          order: 3,
          prop,
        });
      }
    }
    for (const actor of this.actors.values()) {
      const depthKey = this.computeActorDepthKey(actor);
      actor.depthKey = depthKey;
      queue.push({
        kind: 'actor',
        depthKey,
        order: 2,
        actor,
      });
    }

    queue.sort((a, b) => a.depthKey - b.depthKey || a.order - b.order);

    const companionOwnerByDesk = new Map<string, MutableActorRecord>();
    for (const actor of this.actors.values()) {
      if (!actor.departing && actor.avatar.quirk !== 'none' && !companionOwnerByDesk.has(actor.seatId)) {
        companionOwnerByDesk.set(actor.seatId, actor);
      }
    }

    for (const item of queue) {
      if (item.kind === 'partition') {
        renderIsoPartitionSegment(
          isoCtx,
          item.partition,
          originX,
          originY,
          scale,
          lighting.neonGlowStrength,
          bounds,
        );
        continue;
      }

      if (item.kind === 'prop_back') {
        const prop = item.prop;
        const doorOpen = openFridgeIds.has(prop.id) || prop.options?.doorOpen === true;
        const active = activePropIds.has(prop.id);

        const isSelectedProp = options.selectedPropId === prop.id;
        const isHoveredProp = options.hoveredPropId === prop.id;
        if (isSelectedProp || isHoveredProp) {
          const spec = ISO_PROP_CATALOG[prop.propType];
          const topCorner = gridToIso(prop.tileX * scale, prop.tileY * scale, 0, originX, originY);
          const highlightColor = isSelectedProp
            ? STUDIO_PALETTE.cream.bright
            : hexWithAlpha(STUDIO_PALETTE.screen.cyan, 0.82);
          drawIsoDiamond(
            isoCtx,
            topCorner.sx,
            topCorner.sy,
            spec.footprintW * scale,
            spec.footprintD * scale,
            hexWithAlpha(STUDIO_PALETTE.screen.cyan, isSelectedProp ? 0.16 : 0.1),
            highlightColor,
            bounds,
          );
        }

        renderIsoPropBack(
          isoCtx,
          prop.propType,
          prop.tileX,
          prop.tileY,
          originX,
          originY,
          this.frameTick,
          {
            ...prop.options,
            doorOpen,
            active,
            scale,
            bounds,
            lighting,
            drawShadow: false,
          },
        );

        const owner = companionOwnerByDesk.get(prop.id);
        if (owner && prop.propType === 'workstation_dual') {
          const deskSurfacePt = gridToIso(
            (prop.tileX + 1.55) * scale,
            (prop.tileY + 0.55) * scale,
            14 * scale,
            originX,
            originY,
          );
          renderDeskCompanion(
            isoCtx,
            owner.avatar.quirk,
            Math.round(deskSurfacePt.sx - 4 * scale),
            Math.round(deskSurfacePt.sy - 8 * scale),
            scale,
            this.frameTick,
            bounds,
          );
        }
        continue;
      }

      if (item.kind === 'prop_front') {
        const prop = item.prop;
        const doorOpen = openFridgeIds.has(prop.id) || prop.options?.doorOpen === true;
        const active = activePropIds.has(prop.id);
        renderIsoPropFront(
          isoCtx,
          prop.propType,
          prop.tileX,
          prop.tileY,
          originX,
          originY,
          this.frameTick,
          {
            ...prop.options,
            doorOpen,
            active,
            scale,
            bounds,
            lighting,
            drawShadow: false,
          },
        );
        continue;
      }

      const actor = item.actor;
      const foot = getActorFootScreenPoint(actor, originX, originY, scale);
      const deptRamp = getDepartmentRamp(actor.departmentId);
      const isoDir = cardinalToIsoDirection(actor.direction);
      const isSeated =
        actor.seated &&
        actor.state !== 'walk' &&
        actor.state !== 'celebrate' &&
        actor.state !== 'blocked';

      withIsoAlpha(isoCtx, getActorRenderAlpha(actor), () => {
        renderIsoAvatarFrame(
          isoCtx,
          foot.sx,
          foot.sy,
          actor.avatar,
          actor.state,
          isoDir,
          this.frameTick,
          scale,
          {
            bounds,
            drawShadow: false,
            monitorGlowColor: deptRamp.base,
            seated: isSeated,
          },
        );
      });
    }

    // Pass 4: Nameplates above the scene
    for (const actor of this.actors.values()) {
      if (actor.departing) {
        continue;
      }
      const isSelected = options.selectedAgentId === actor.agentId;
      const isHovered = options.hoveredAgentId === actor.agentId;
      if (!options.showNameplates && !isSelected && !isHovered) {
        continue;
      }

      const foot = getActorFootScreenPoint(actor, originX, originY, scale);
      const deptRamp = getDepartmentRamp(actor.departmentId);
      const formattedTag = formatAgentNameplateLabel(actor.displayName, actor.agentId);
      const isPm = actor.role === 'pm';
      const cleanTag = isPm
        ? formattedTag
            .split(' ')
            .filter((word) => word !== 'PM')
            .join(' ')
        : formattedTag;
      const pmCrownW = isPm ? 6 : 0;
      const pmTagW = isPm
        ? cleanTag.length > 0
          ? measurePixelTextWidth('PM ') + 1
          : measurePixelTextWidth('PM')
        : 0;
      const textW = cleanTag.length > 0 ? measurePixelTextWidth(cleanTag) : 0;
      const pillW = (pmCrownW + pmTagW + textW + 4) * scale;
      const pillH = 7 * scale;
      const pillX = Math.max(
        bounds.minX,
        Math.min(bounds.maxX - pillW, Math.round(foot.sx - pillW / 2)),
      );
      const pillY = Math.max(
        bounds.minY,
        Math.min(bounds.maxY - pillH, Math.round(foot.sy - (ISO_AVATAR_HEIGHT + 9) * scale)),
      );

      drawPixelRect(
        isoCtx,
        pillX,
        pillY,
        pillW,
        pillH,
        hexWithAlpha(STUDIO_PALETTE.shell.dark, 0.88),
        bounds,
      );
      drawPixelRect(
        isoCtx,
        pillX,
        pillY,
        scale,
        pillH,
        isPm ? '#ffd382' : deptRamp.base,
        bounds,
      );
      if (isPm) {
        drawPixelBitmap(
          isoCtx,
          pillX + 2 * scale,
          pillY + 2 * scale,
          scale,
          PM_CROWN_BITMAP,
          PM_CROWN_PALETTE,
          bounds,
        );
        renderPixelText(
          isoCtx,
          'PM',
          pillX + 8 * scale,
          pillY + scale,
          scale,
          '#ffd382',
          bounds,
        );
      }
      if (cleanTag.length > 0) {
        renderPixelText(
          isoCtx,
          cleanTag,
          pillX + (2 + pmCrownW + pmTagW) * scale,
          pillY + scale,
          scale,
          isSelected ? deptRamp.highlight : STUDIO_PALETTE.cream.bright,
          bounds,
        );
      }
    }
  }

  hitTestAtPoint(
    canvasX: number,
    canvasY: number,
    transform?: {
      readonly scale?: number | undefined;
      readonly originX?: number | undefined;
      readonly originY?: number | undefined;
      readonly canvasWidth?: number | undefined;
      readonly canvasHeight?: number | undefined;
    },
  ): StudioHitTarget | null {
    if (!Number.isFinite(canvasX) || !Number.isFinite(canvasY)) {
      return null;
    }

    const metrics = transform
      ? this.getMetrics({
          scale: transform.scale ?? this.lastTransform.scale,
          originX:
            transform.originX !== undefined
              ? transform.originX
              : transform.scale === undefined
                ? this.lastTransform.originX
                : undefined,
          originY:
            transform.originY !== undefined
              ? transform.originY
              : transform.scale === undefined
                ? this.lastTransform.originY
                : undefined,
          canvasWidth: transform.canvasWidth,
          canvasHeight: transform.canvasHeight,
        })
      : {
          ...this.getMetrics({
            scale: this.lastTransform.scale,
            originX: this.lastTransform.originX,
            originY: this.lastTransform.originY,
          }),
        };

    const { originX, originY, scale } = metrics;

    // 1. Front-most avatar sprite bounds win (so seated/standing crew are always pickable)
    const actorsByFront = Array.from(this.actors.values())
      .filter((actor) => !actor.departing)
      .map((actor) => ({
        actor,
        depthKey: this.computeActorDepthKey(actor),
        box: computeIsoActorScreenBox(actor, originX, originY, scale),
      }))
      .sort((a, b) => b.depthKey - a.depthKey);

    for (const entry of actorsByFront) {
      if (isPointInBox(canvasX, canvasY, entry.box)) {
        return { type: 'agent', agentId: entry.actor.agentId };
      }
    }

    // 2. Invert pointer coordinates via isoToGrid for exact floor-tile footprint matching
    const rawGrid = isoToGrid(canvasX, canvasY, originX, originY, 0);
    const gx = rawGrid.gx / scale;
    const gy = rawGrid.gy / scale;

    // 3. Depth-sorted isometric props (front-most / highest depth key first)
    const propsByFront = this.layout.props
      .filter((p) => p.propType !== 'pendant_lamp')
      .map((prop) => ({
        prop,
        spec: ISO_PROP_CATALOG[prop.propType],
        depthKey: getPropDepthKey(prop),
        box: computeIsoPropScreenBox(prop, originX, originY, scale),
      }))
      .sort((a, b) => b.depthKey - a.depthKey);

    for (const entry of propsByFront) {
      const inScreenBox = isPointInBox(canvasX, canvasY, entry.box);
      const inFloorFootprint =
        gx >= entry.prop.tileX &&
        gx < entry.prop.tileX + entry.spec.footprintW &&
        gy >= entry.prop.tileY &&
        gy < entry.prop.tileY + entry.spec.footprintD;
      if (inScreenBox || inFloorFootprint) {
        return { type: 'prop', propId: entry.prop.id };
      }
    }

    return null;
  }
}

export function renderStudioSceneWithActors(
  ctx: PixelCanvasContext | IsoCanvasContext,
  simulation: StudioSimulation,
  options: StudioCompositorOptions = {},
): void {
  simulation.render(ctx, options);
}
