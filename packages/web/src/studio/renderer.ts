/**
 * Bureauhaus Pixel Studio simulation engine and depth-sorted Canvas 2D compositor.
 *
 * Syncs live from BoardSnapshotOutput, AgentIdentity[], Card[], Lease[],
 * Artifact[], and EventRecord[] with BFS pathfinding, autonomous lounge visits,
 * celebration particles, and dynamic lighting.
 */

import type {
  AgentIdentity,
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
  AVATAR_ANCHOR_OFFSET_X,
  AVATAR_ANCHOR_OFFSET_Y,
  AVATAR_SPRITE_HEIGHT,
  AVATAR_SPRITE_WIDTH,
  type AvatarDirection,
  type AvatarState,
  type ResolvedAvatarConfig,
  composeAvatarConfig,
  randomizeAvatarConfig,
  renderAvatarFrame,
  renderDeskCompanion,
  resolveAgentAvatarConfig,
} from './avatar-composer.js';
import {
  type PixelBounds,
  type PixelCanvasContext,
  STUDIO_PALETTE,
  type StudioDepartmentId,
  type TimeOfDayLighting,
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
  buildWalkableGrid,
  computeDirection,
  findGridPath,
  interpolateActorPosition,
  isTileWalkable,
  resolvePropApproachTile,
} from './pathfinding.js';
import { PROP_CATALOG, renderProp } from './props-catalog.js';
import {
  type StudioLayout,
  type StudioPropPlacement,
  type StudioRenderOptions,
  createDefaultStudioLayout,
  renderLightingLayer,
  renderStudioEnvironment,
} from './room-art.js';

export type StudioCardLike = Card | BoardSnapshotCardSummary;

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
}

export type StudioHitTarget =
  | { readonly type: 'agent'; readonly agentId: string }
  | { readonly type: 'prop'; readonly propId: string };

export interface StudioCompositorOptions {
  readonly scale?: number | undefined;
  readonly originX?: number | undefined;
  readonly originY?: number | undefined;
  readonly hourOfDay?: number | undefined;
  readonly lighting?: TimeOfDayLighting | undefined;
  readonly selectedAgentId?: string | null | undefined;
  readonly hoveredAgentId?: string | null | undefined;
  readonly selectedPropId?: string | null | undefined;
  readonly hoveredPropId?: string | null | undefined;
  readonly showNameplates?: boolean | undefined;
}

export interface StudioSimulationOptions {
  readonly layout?: StudioLayout | undefined;
  readonly walkTilesPerTick?: number | undefined;
  readonly loungeDwellTicks?: number | undefined;
  readonly celebrateDurationTicks?: number | undefined;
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
  workTick: number;
}

const DEFAULT_WALK_TILES_PER_TICK = 0.25;
const DEFAULT_LOUNGE_DWELL_TICKS = 48;
const DEFAULT_CELEBRATE_TICKS = 60;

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
    displayName: 'Ada · Core',
    departmentId: 'core',
    seatId: 'core-desk-1',
    status: 'working',
    seed: 'bureauhaus-crew-ada-core',
  },
  {
    id: 'crew-qa-lin',
    displayName: 'Lin · QA',
    departmentId: 'qa',
    seatId: 'qa-desk-1',
    status: 'working',
    seed: 'bureauhaus-crew-lin-qa',
  },
  {
    id: 'crew-art-mira',
    displayName: 'Mira · Art',
    departmentId: 'art',
    seatId: 'art-desk-1',
    status: 'working',
    seed: 'bureauhaus-crew-mira-art',
  },
  {
    id: 'crew-sound-kai',
    displayName: 'Kai · Sound',
    departmentId: 'sound',
    seatId: 'sound-desk-1',
    status: 'idle',
    seed: 'bureauhaus-crew-kai-sound',
  },
  {
    id: 'crew-ops-rex',
    displayName: 'Rex · Ops',
    departmentId: 'release',
    seatId: 'ops-desk-1',
    status: 'working',
    seed: 'bureauhaus-crew-rex-ops',
  },
];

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

function departmentToRoomId(dept: StudioDepartmentId): string {
  if (dept === 'release') {
    return 'release_hub';
  }
  return dept;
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

function snapshotSummaryToIdentity(summary: BoardSnapshotAgentSummary): AgentIdentity {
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
    last_seen_at: new Date().toISOString(),
  };
}

function getRoomDoorSpawnTile(
  layout: StudioLayout,
  grid: WalkableGrid,
  roomId: string,
): GridPoint | null {
  const room = layout.rooms.find((r) => r.id === roomId);
  if (room?.glassPartitionRow) {
    const tx = room.glassPartitionRow.doorStartTileX;
    const ty = room.glassPartitionRow.tileY;
    if (isTileWalkable(grid, tx, ty)) {
      return { x: tx, y: ty };
    }
  }
  const corridorX = Math.max(1, Math.min(grid.width - 2, layout.corridorZone.x + 2));
  const corridorY = layout.corridorZone.y;
  return isTileWalkable(grid, corridorX, corridorY) ? { x: corridorX, y: corridorY } : null;
}

function computeActorSpriteBounds(
  actor: Pick<MutableActorRecord, 'tileX' | 'tileY'>,
  tileSize: number,
  originX: number,
  originY: number,
  scale: number,
): { x: number; y: number; width: number; height: number; sortY: number } {
  const baseX = Math.round(actor.tileX * tileSize + tileSize / 2 - AVATAR_ANCHOR_OFFSET_X);
  const baseY = Math.round(actor.tileY * tileSize + tileSize - 3 - AVATAR_ANCHOR_OFFSET_Y);
  return {
    x: originX + baseX * scale,
    y: originY + baseY * scale,
    width: AVATAR_SPRITE_WIDTH * scale,
    height: AVATAR_SPRITE_HEIGHT * scale,
    sortY: actor.tileY * tileSize + (tileSize - 3),
  };
}

function getPropSortY(prop: StudioPropPlacement, tileSize: number): number {
  const def = PROP_CATALOG[prop.propType];
  if (prop.propType === 'workstation_dual') {
    // Desk apron sits above the chair row so a seated avatar at tileY + 1 draws cleanly in the chair.
    return (prop.tileY + 1) * tileSize + 10;
  }
  return (prop.tileY + def.footprintHeightTiles) * tileSize;
}

function drawSelectionBrackets(
  ctx: PixelCanvasContext,
  x: number,
  y: number,
  w: number,
  h: number,
  scale: number,
  color: string,
  bounds: PixelBounds,
): void {
  const arm = Math.max(2, 4 * scale);
  const thickness = Math.max(1, scale);
  drawPixelRect(ctx, x, y, arm, thickness, color, bounds);
  drawPixelRect(ctx, x, y, thickness, arm, color, bounds);

  drawPixelRect(ctx, x + w - arm, y, arm, thickness, color, bounds);
  drawPixelRect(ctx, x + w - thickness, y, thickness, arm, color, bounds);

  drawPixelRect(ctx, x, y + h - thickness, arm, thickness, color, bounds);
  drawPixelRect(ctx, x, y + h - arm, thickness, arm, color, bounds);

  drawPixelRect(ctx, x + w - arm, y + h - thickness, arm, thickness, color, bounds);
  drawPixelRect(ctx, x + w - thickness, y + h - arm, thickness, arm, color, bounds);
}

export class StudioSimulation {
  readonly layout: StudioLayout;
  readonly grid: WalkableGrid;

  private readonly walkTilesPerTick: number;
  private readonly loungeDwellTicks: number;
  private readonly celebrateDurationTicks: number;

  private readonly propsById = new Map<string, StudioPropPlacement>();
  private readonly loungeTargetProps: StudioPropPlacement[] = [];
  private readonly workstationProps: StudioPropPlacement[] = [];
  private readonly actors = new Map<string, MutableActorRecord>();
  private readonly avatarOverrides = new Map<string, ResolvedAvatarConfig>();
  private readonly processedEventIds = new Set<string>();

  private frameTick = 0;
  private lastTransform: { originX: number; originY: number; scale: number } = {
    originX: 0,
    originY: 0,
    scale: 1,
  };

  constructor(options: StudioSimulationOptions = {}) {
    this.layout = options.layout ?? createDefaultStudioLayout();
    this.grid = buildWalkableGrid(this.layout);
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

  getActors(): StudioActorState[] {
    return Array.from(this.actors.values()).map((actor) => ({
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
    }));
  }

  getActor(agentId: string): StudioActorState | null {
    const actor = this.actors.get(agentId);
    if (!actor) {
      return null;
    }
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
    };
  }

  getActorForProp(propId: string): StudioActorState | null {
    for (const actor of this.actors.values()) {
      if (actor.seatId === propId || actor.targetPropId === propId) {
        return this.getActor(actor.agentId);
      }
    }
    return null;
  }

  getOpenFridgeIds(): Set<string> {
    const open = new Set<string>();
    for (const actor of this.actors.values()) {
      if (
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
    if (!actor) {
      return false;
    }
    actor.celebrateTicksRemaining = Math.max(1, Math.round(durationTicks));
    actor.state = 'celebrate';
    actor.direction = 'down';
    actor.path = [];
    actor.pathProgress = 0;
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
    const mergedIdentities = new Map<string, AgentIdentity>();
    for (const agent of providedAgents) {
      mergedIdentities.set(agent.id, agent);
    }
    for (const summary of input.snapshot.active_agents) {
      const existing = mergedIdentities.get(summary.id);
      if (!existing) {
        mergedIdentities.set(summary.id, snapshotSummaryToIdentity(summary));
      } else {
        mergedIdentities.set(summary.id, {
          ...existing,
          status: summary.status,
          current_card_id: summary.current_card_id ?? existing.current_card_id,
          department_id: summary.department_id ?? existing.department_id,
        });
      }
    }

    const useDefaultCrew = mergedIdentities.size === 0;
    const previousCardByAgent = new Map<string, string | null>();
    for (const [id, actor] of this.actors.entries()) {
      previousCardByAgent.set(id, actor.currentCard?.id ?? null);
    }

    const activeIds = new Set<string>();
    const claimedSeatIds = new Set<string>();

    if (useDefaultCrew) {
      for (const member of DEFAULT_CREW_ROSTER) {
        activeIds.add(member.id);
        claimedSeatIds.add(member.seatId);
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
        });
      }
    } else {
      const identities = Array.from(mergedIdentities.values());
      // Reserve explicit seat_id values first so dynamic seat allocation never collides.
      for (const identity of identities) {
        if (identity.seat_id && this.propsById.has(identity.seat_id)) {
          claimedSeatIds.add(identity.seat_id);
        }
      }

      for (const identity of identities) {
        activeIds.add(identity.id);
        const dept = normalizeDepartmentId(identity.department_id);
        const seatId = this.allocateSeatId(identity.seat_id, dept, claimedSeatIds);
        claimedSeatIds.add(seatId);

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

        const avatar =
          this.avatarOverrides.get(identity.id) ?? resolveAgentAvatarConfig(identity);

        this.upsertActor({
          agentId: identity.id,
          displayName: identity.display_name,
          departmentId: dept,
          seatId,
          avatar,
          status: effectiveStatus,
          currentCard: card,
          activeLease: lease,
          latestArtifact,
          isDefaultCrew: false,
        });
      }
    }

    // Remove departed actors no longer present in the live roster.
    for (const existingId of Array.from(this.actors.keys())) {
      if (!activeIds.has(existingId)) {
        this.actors.delete(existingId);
      }
    }

    // Detect newly observed receipt / task completion events -> trigger celebration hop.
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
    requestedSeatId: string | null,
    departmentId: StudioDepartmentId,
    claimedSeatIds: ReadonlySet<string>,
  ): string {
    if (requestedSeatId && this.propsById.has(requestedSeatId)) {
      return requestedSeatId;
    }

    const roomId = departmentToRoomId(departmentId);
    const sameRoomWorkstations = this.workstationProps.filter((p) => p.roomId === roomId);
    const unclaimedInRoom = sameRoomWorkstations.find((p) => !claimedSeatIds.has(p.id));
    if (unclaimedInRoom) {
      return unclaimedInRoom.id;
    }

    const unclaimedAny = this.workstationProps.find((p) => !claimedSeatIds.has(p.id));
    if (unclaimedAny) {
      return unclaimedAny.id;
    }

    const fallbackInRoom = sameRoomWorkstations[0];
    if (fallbackInRoom) {
      return fallbackInRoom.id;
    }

    return this.workstationProps[0]?.id ?? 'core-desk-1';
  }

  private upsertActor(params: {
    agentId: string;
    displayName: string;
    departmentId: StudioDepartmentId;
    seatId: string;
    avatar: ResolvedAvatarConfig;
    status: AgentStatus;
    currentCard: StudioCardLike | null;
    activeLease: Lease | null;
    latestArtifact: Artifact | null;
    isDefaultCrew: boolean;
  }): void {
    const existing = this.actors.get(params.agentId);
    if (!existing) {
      const seatProp = this.propsById.get(params.seatId);
      const roomId = seatProp?.roomId ?? departmentToRoomId(params.departmentId);
      const spawnTile =
        getRoomDoorSpawnTile(this.layout, this.grid, roomId) ??
        (seatProp ? resolvePropApproachTile(this.grid, seatProp) : null) ??
        { x: 5, y: 9 };

      const actorIndex = this.actors.size;
      const created: MutableActorRecord = {
        agentId: params.agentId,
        displayName: params.displayName,
        departmentId: params.departmentId,
        seatId: params.seatId,
        avatar: params.avatar,
        status: params.status,
        state: params.status === 'blocked' ? 'blocked' : 'idle',
        direction: 'down',
        tileX: spawnTile.x,
        tileY: spawnTile.y,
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
        workTick: actorIndex * 19,
      };
      this.actors.set(params.agentId, created);
      this.reconcileActorGoal(created);
      return;
    }

    const seatChanged = existing.seatId !== params.seatId;
    const statusChanged = existing.status !== params.status;

    existing.displayName = params.displayName;
    existing.departmentId = params.departmentId;
    existing.seatId = params.seatId;
    existing.avatar = params.avatar;
    existing.status = params.status;
    existing.currentCard = params.currentCard;
    existing.activeLease = params.activeLease;
    existing.latestArtifact = params.latestArtifact;
    existing.isDefaultCrew = params.isDefaultCrew;

    if (seatChanged || statusChanged) {
      this.reconcileActorGoal(existing);
    }
  }

  private reconcileActorGoal(actor: MutableActorRecord): void {
    if (actor.celebrateTicksRemaining > 0) {
      actor.state = 'celebrate';
      return;
    }

    if (actor.status === 'blocked') {
      actor.path = [];
      actor.pathProgress = 0;
      actor.state = 'blocked';
      actor.direction = 'down';
      return;
    }

    if (actor.status === 'working') {
      const seatProp = this.propsById.get(actor.seatId);
      if (!seatProp) {
        actor.state = 'type';
        return;
      }
      if (actor.targetPropId === seatProp.id && actor.path.length === 0) {
        const def = PROP_CATALOG[seatProp.propType];
        actor.tileX = seatProp.tileX + def.interactionSlot.offsetTilesX;
        actor.tileY = seatProp.tileY + def.interactionSlot.offsetTilesY;
        actor.direction = def.interactionSlot.facing;
        actor.state = def.interactionSlot.pose;
        return;
      }
      this.routeActorToProp(actor, seatProp);
      return;
    }

    // Idle or offline -> cozy lounge visit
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
    const goalTile = resolvePropApproachTile(this.grid, targetProp);
    if (!goalTile) {
      actor.targetPropId = targetProp.id;
      actor.path = [];
      actor.pathProgress = 0;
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

    // Snap back onto walkable dock tile when departing a recessed chair slot.
    actor.tileX = actor.dockTile.x;
    actor.tileY = actor.dockTile.y;
    actor.path = fullPath.slice(1);
    actor.pathProgress = 0;
    actor.state = 'walk';
    const nextStep = actor.path[0];
    if (nextStep) {
      actor.direction = computeDirection(actor.dockTile, nextStep, actor.direction);
    }
  }

  private applyArrivalAtProp(
    actor: MutableActorRecord,
    prop: StudioPropPlacement,
    dockTile: GridPoint,
  ): void {
    const def = PROP_CATALOG[prop.propType];
    actor.dockTile = dockTile;
    actor.tileX = prop.tileX + def.interactionSlot.offsetTilesX;
    actor.tileY = prop.tileY + def.interactionSlot.offsetTilesY;
    actor.direction = def.interactionSlot.facing;

    if (actor.status === 'blocked') {
      actor.state = 'blocked';
    } else if (actor.status === 'working') {
      actor.state = def.interactionSlot.pose;
    } else {
      actor.state = def.interactionSlot.pose;
      actor.loungeDwellTicksRemaining = this.loungeDwellTicks;
    }
  }

  step(ticks = 1): void {
    const stepCount = Number.isFinite(ticks) && ticks >= 1 ? Math.floor(ticks) : 1;
    for (let i = 0; i < stepCount; i += 1) {
      this.frameTick += 1;
      for (const actor of this.actors.values()) {
        this.stepActorSingleTick(actor);
      }
    }
  }

  private stepActorSingleTick(actor: MutableActorRecord): void {
    actor.workTick += 1;

    if (actor.celebrateTicksRemaining > 0) {
      actor.celebrateTicksRemaining -= 1;
      actor.state = 'celebrate';
      actor.direction = 'down';
      if (actor.celebrateTicksRemaining === 0) {
        this.reconcileActorGoal(actor);
      }
      return;
    }

    if (actor.status === 'blocked') {
      actor.state = 'blocked';
      actor.direction = 'down';
      return;
    }

    if (actor.path.length > 0) {
      actor.state = 'walk';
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

          if (actor.path.length === 0) {
            const targetProp = actor.targetPropId
              ? this.propsById.get(actor.targetPropId)
              : undefined;
            if (targetProp) {
              this.applyArrivalAtProp(actor, targetProp, nextTile);
            } else {
              actor.state = actor.status === 'working' ? 'type' : 'idle';
            }
          } else {
            const upcoming = actor.path[0];
            if (upcoming) {
              actor.direction = computeDirection(actor.dockTile, upcoming, actor.direction);
            }
          }
        } else {
          actor.pathProgress += remainingMove;
          remainingMove = 0;
          const interp = interpolateActorPosition(
            actor.dockTile,
            nextTile,
            actor.pathProgress,
            this.layout.tileSize,
            this.lastTransform.scale,
            actor.direction,
          );
          actor.tileX = interp.tileX;
          actor.tileY = interp.tileY;
          actor.direction = interp.direction;
        }
      }
      return;
    }

    if (actor.status === 'working') {
      if (!actor.targetPropId) {
        this.reconcileActorGoal(actor);
        return;
      }
      // Alternate subtly between typing and reading docs/screens.
      actor.state = actor.workTick % 128 >= 96 ? 'read' : 'type';
      return;
    }

    // Idle at lounge prop: dwell then stroll to the next cozy lounge target.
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

  render(ctx: PixelCanvasContext, options: StudioCompositorOptions = {}): void {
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

    this.lastTransform = { originX, originY, scale };

    const lighting =
      options.lighting ??
      getTimeOfDayLighting(options.hourOfDay !== undefined ? options.hourOfDay : 'midnight');

    const openFridgeIds = this.getOpenFridgeIds();
    const activePropIds = this.getActivePropIds();

    const renderOptions: StudioRenderOptions = {
      originX,
      originY,
      scale,
      openFridgeIds,
      activePropIds,
    };

    const widthPx = this.layout.widthTiles * this.layout.tileSize * scale;
    const heightPx = this.layout.heightTiles * this.layout.tileSize * scale;
    const bounds: PixelBounds = {
      minX: Math.max(0, originX),
      minY: Math.max(0, originY),
      maxX: Math.max(0, originX + widthPx),
      maxY: Math.max(0, originY + heightPx),
    };

    renderStudioEnvironment(ctx, this.layout, lighting, this.frameTick, renderOptions);

    // Build depth-sorted Y list of ground props and actors
    type DrawItem =
      | { readonly kind: 'prop'; readonly sortY: number; readonly prop: StudioPropPlacement }
      | { readonly kind: 'actor'; readonly sortY: number; readonly actor: MutableActorRecord };

    const drawList: DrawItem[] = [];
    const ceilingLamps: StudioPropPlacement[] = [];

    for (const prop of this.layout.props) {
      if (prop.propType === 'pendant_lamp') {
        ceilingLamps.push(prop);
        continue;
      }
      drawList.push({
        kind: 'prop',
        sortY: getPropSortY(prop, this.layout.tileSize),
        prop,
      });
    }

    for (const actor of this.actors.values()) {
      const spriteBox = computeActorSpriteBounds(
        actor,
        this.layout.tileSize,
        originX,
        originY,
        scale,
      );
      drawList.push({
        kind: 'actor',
        sortY: spriteBox.sortY,
        actor,
      });
    }

    drawList.sort((a, b) => {
      if (a.sortY !== b.sortY) {
        return a.sortY - b.sortY;
      }
      if (a.kind !== b.kind) {
        return a.kind === 'prop' ? -1 : 1;
      }
      return 0;
    });

    const companionOwnerByDesk = new Map<string, MutableActorRecord>();
    for (const actor of this.actors.values()) {
      if (actor.avatar.quirk !== 'none' && !companionOwnerByDesk.has(actor.seatId)) {
        companionOwnerByDesk.set(actor.seatId, actor);
      }
    }

    for (const item of drawList) {
      if (item.kind === 'prop') {
        const prop = item.prop;
        const propX = originX + prop.tileX * this.layout.tileSize * scale;
        const propY = originY + prop.tileY * this.layout.tileSize * scale;
        const doorOpen = openFridgeIds.has(prop.id) || prop.options?.doorOpen === true;
        const active = activePropIds.has(prop.id);

        renderProp(ctx, prop.propType, propX, propY, scale, this.frameTick, {
          ...prop.options,
          doorOpen,
          active,
          bounds,
        });

        const owner = companionOwnerByDesk.get(prop.id);
        if (owner && prop.propType === 'workstation_dual') {
          renderDeskCompanion(
            ctx,
            owner.avatar.quirk,
            propX + 21 * scale,
            propY + 6 * scale,
            scale,
            this.frameTick,
            bounds,
          );
        }

        const isSelectedProp = options.selectedPropId === prop.id;
        const isHoveredProp = options.hoveredPropId === prop.id;
        if (isSelectedProp || isHoveredProp) {
          const def = PROP_CATALOG[prop.propType];
          const bracketColor = isSelectedProp
            ? STUDIO_PALETTE.cream.bright
            : hexWithAlpha(STUDIO_PALETTE.screen.cyan, 0.78);
          drawSelectionBrackets(
            ctx,
            propX - scale,
            propY - scale,
            (def.pixelWidth + 2) * scale,
            (def.pixelHeight + 2) * scale,
            scale,
            bracketColor,
            bounds,
          );
        }
        continue;
      }

      const actor = item.actor;
      const spriteBox = computeActorSpriteBounds(
        actor,
        this.layout.tileSize,
        originX,
        originY,
        scale,
      );
      const deptRamp = getDepartmentRamp(actor.departmentId);

      renderAvatarFrame(
        ctx,
        spriteBox.x,
        spriteBox.y,
        scale,
        actor.avatar,
        actor.state,
        actor.direction,
        this.frameTick,
        {
          bounds,
          monitorGlowColor: deptRamp.base,
        },
      );
    }

    for (const lamp of ceilingLamps) {
      renderProp(
        ctx,
        lamp.propType,
        originX + lamp.tileX * this.layout.tileSize * scale,
        originY + lamp.tileY * this.layout.tileSize * scale,
        scale,
        this.frameTick,
        {
          ...lamp.options,
          active: true,
          bounds,
        },
      );
    }

    renderLightingLayer(ctx, this.layout, lighting, this.frameTick, renderOptions);

    // Draw crisp actor selection/hover brackets and optional pixel nameplates above lighting
    for (const actor of this.actors.values()) {
      const spriteBox = computeActorSpriteBounds(
        actor,
        this.layout.tileSize,
        originX,
        originY,
        scale,
      );
      const isSelected = options.selectedAgentId === actor.agentId;
      const isHovered = options.hoveredAgentId === actor.agentId;
      const deptRamp = getDepartmentRamp(actor.departmentId);

      if (isSelected || isHovered) {
        drawSelectionBrackets(
          ctx,
          spriteBox.x,
          spriteBox.y,
          spriteBox.width,
          spriteBox.height,
          scale,
          isSelected ? deptRamp.highlight : deptRamp.light,
          bounds,
        );
      }

      if (options.showNameplates || isSelected || isHovered) {
        const rawTag = actor.displayName.split(' ')[0] ?? actor.agentId;
        const cleanTag = rawTag.slice(0, 8).toUpperCase();
        const textW = measurePixelTextWidth(cleanTag);
        const pillW = (textW + 4) * scale;
        const pillH = 7 * scale;
        const pillX = Math.round(spriteBox.x + (spriteBox.width - pillW) / 2);
        const pillY = Math.max(bounds.minY, spriteBox.y - 8 * scale);

        drawPixelRect(
          ctx,
          pillX,
          pillY,
          pillW,
          pillH,
          hexWithAlpha(STUDIO_PALETTE.shell.dark, 0.86),
          bounds,
        );
        drawPixelRect(ctx, pillX, pillY, scale, pillH, deptRamp.base, bounds);
        renderPixelText(
          ctx,
          cleanTag,
          pillX + 2 * scale,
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
    },
  ): StudioHitTarget | null {
    if (!Number.isFinite(canvasX) || !Number.isFinite(canvasY)) {
      return null;
    }

    const scale =
      transform?.scale !== undefined && Number.isFinite(transform.scale) && transform.scale >= 1
        ? Math.round(transform.scale)
        : this.lastTransform.scale;
    const originX =
      transform?.originX !== undefined && Number.isFinite(transform.originX)
        ? Math.round(transform.originX)
        : this.lastTransform.originX;
    const originY =
      transform?.originY !== undefined && Number.isFinite(transform.originY)
        ? Math.round(transform.originY)
        : this.lastTransform.originY;

    // 1. Front-most actor wins
    const actorsByFront = Array.from(this.actors.values())
      .map((actor) => ({
        actor,
        box: computeActorSpriteBounds(actor, this.layout.tileSize, originX, originY, scale),
      }))
      .sort((a, b) => b.box.sortY - a.box.sortY);

    for (const { actor, box } of actorsByFront) {
      if (
        canvasX >= box.x &&
        canvasX < box.x + box.width &&
        canvasY >= box.y &&
        canvasY < box.y + box.height
      ) {
        return { type: 'agent', agentId: actor.agentId };
      }
    }

    // 2. Interactive props (front-most first)
    const propsByFront = [...this.layout.props]
      .filter((p) => p.propType !== 'pendant_lamp')
      .sort((a, b) => {
        if (a.interactive !== b.interactive) {
          return a.interactive ? -1 : 1;
        }
        return b.tileY - a.tileY || b.tileX - a.tileX;
      });

    for (const prop of propsByFront) {
      const def = PROP_CATALOG[prop.propType];
      const px = originX + prop.tileX * this.layout.tileSize * scale;
      const py = originY + prop.tileY * this.layout.tileSize * scale;
      const pw = def.pixelWidth * scale;
      const ph = def.pixelHeight * scale;
      if (canvasX >= px && canvasX < px + pw && canvasY >= py && canvasY < py + ph) {
        return { type: 'prop', propId: prop.id };
      }
    }

    return null;
  }
}

export function renderStudioSceneWithActors(
  ctx: PixelCanvasContext,
  simulation: StudioSimulation,
  options: StudioCompositorOptions = {},
): void {
  simulation.render(ctx, options);
}
