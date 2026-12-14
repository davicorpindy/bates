import type {
  AgentIdentity,
  Artifact,
  BoardSnapshotOutput,
  Card,
  EventRecord,
  Lease,
} from '@bureauhaus/core';
import { describe, expect, it } from 'vitest';
import type { PixelCanvasContext } from './palette.js';
import {
  buildWalkableGrid,
  computeDirection,
  findGridPath,
  interpolateActorPosition,
  isTileWalkable,
  resolvePropApproachTile,
} from './pathfinding.js';
import { PROP_CATALOG } from './props-catalog.js';
import { StudioSimulation } from './renderer.js';
import { createDefaultStudioLayout } from './room-art.js';

interface RecordedDrawCall {
  readonly fillStyle: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function createAuditedCanvas(maxWidth: number, maxHeight: number): {
  ctx: PixelCanvasContext;
  draws: RecordedDrawCall[];
  assertAllInBounds: () => void;
} {
  const draws: RecordedDrawCall[] = [];
  let currentStyle = '';

  const ctx: PixelCanvasContext = {
    get fillStyle() {
      return currentStyle;
    },
    set fillStyle(value: string | CanvasGradient | CanvasPattern) {
      currentStyle = typeof value === 'string' ? value : '[object]';
    },
    clearRect() {
      // No-op
    },
    fillRect(x, y, w, h) {
      draws.push({ fillStyle: currentStyle, x, y, w, h });
    },
  };

  return {
    ctx,
    draws,
    assertAllInBounds() {
      expect(draws.length).toBeGreaterThan(0);
      const violations: string[] = [];
      for (const call of draws) {
        const valid =
          Number.isFinite(call.x) &&
          Number.isFinite(call.y) &&
          Number.isFinite(call.w) &&
          Number.isFinite(call.h) &&
          call.w > 0 &&
          call.h > 0 &&
          call.x >= 0 &&
          call.y >= 0 &&
          call.x + call.w <= maxWidth &&
          call.y + call.h <= maxHeight &&
          call.fillStyle.length > 0 &&
          !call.fillStyle.includes('NaN');
        if (!valid) {
          violations.push(
            `(${String(call.x)},${String(call.y)},${String(call.w)},${String(call.h)}) style=${call.fillStyle}`,
          );
          if (violations.length >= 5) break;
        }
      }
      expect(violations).toEqual([]);
    },
  };
}

function createEmptySnapshot(): BoardSnapshotOutput {
  return {
    counts: {
      backlog: 0,
      ready: 0,
      in_progress: 0,
      review: 0,
      blocked: 0,
      done: 0,
      archived: 0,
    },
    cards: [],
    ready_count: 0,
    active_agents: [],
    latest_event_seq: 0,
    truncated: false,
  };
}

describe('studio pathfinding: walkability grid, BFS routing & interpolation', () => {
  it('encodes walls, glass partition doorways, and solid prop footprints accurately', () => {
    const layout = createDefaultStudioLayout();
    const grid = buildWalkableGrid(layout);

    expect(grid.width).toBe(30);
    expect(grid.height).toBe(18);

    // Outer boundary & top walls are blocked
    expect(isTileWalkable(grid, 0, 0)).toBe(false);
    expect(isTileWalkable(grid, 2, 2)).toBe(false);

    // Glass partition row in CORE (y=8): doorway at x=5..6 is open, glass panels at x=2..4 are blocked
    expect(isTileWalkable(grid, 3, 8)).toBe(false);
    expect(isTileWalkable(grid, 5, 8)).toBe(true);
    expect(isTileWalkable(grid, 6, 8)).toBe(true);

    // Lounge doorway cuts through both glass partition (y=10) and wallDoorGap (y=11..12) at x=7..9
    expect(isTileWalkable(grid, 4, 10)).toBe(false);
    expect(isTileWalkable(grid, 7, 10)).toBe(true);
    expect(isTileWalkable(grid, 7, 11)).toBe(true);
    expect(isTileWalkable(grid, 7, 12)).toBe(true);
    expect(isTileWalkable(grid, 4, 11)).toBe(false);

    // Solid props block their footprints, while ceiling pendant lamps stay walkable
    const coreDesk = layout.props.find((p) => p.id === 'core-desk-1')!;
    expect(isTileWalkable(grid, coreDesk.tileX, coreDesk.tileY)).toBe(false);
    expect(isTileWalkable(grid, coreDesk.tileX + 1, coreDesk.tileY + 1)).toBe(false);

    const fridge = layout.props.find((p) => p.id === 'cafe-fridge')!;
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY)).toBe(false);
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY + 1)).toBe(false);
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY + 2)).toBe(true);

    const floorLampLayout = {
      ...layout,
      props: [
        ...layout.props,
        {
          id: 'floor-lamp-test',
          propType: 'pendant_lamp' as const,
          tileX: 5,
          tileY: 6,
          roomId: 'core',
          interactive: false,
        },
      ],
    };
    const floorLampGrid = buildWalkableGrid(floorLampLayout);
    expect(PROP_CATALOG.pendant_lamp.walkable).toBe(true);
    expect(isTileWalkable(floorLampGrid, 5, 6)).toBe(true);
  });

  it('finds shortest BFS paths through doorways across rooms and handles blocked/unreachable goals', () => {
    const layout = createDefaultStudioLayout();
    const grid = buildWalkableGrid(layout);

    // Route from Core floor (2,6) to QA floor (13,6): must exit Core door (5..6,8) -> hallway y=9 -> QA door (12..13,8)
    const coreToQa = findGridPath(grid, { x: 2, y: 6 }, { x: 13, y: 6 });
    expect(coreToQa.length).toBeGreaterThan(8);
    expect(coreToQa[0]).toEqual({ x: 2, y: 6 });
    expect(coreToQa[coreToQa.length - 1]).toEqual({ x: 13, y: 6 });

    for (let i = 0; i < coreToQa.length; i += 1) {
      const step = coreToQa[i]!;
      expect(isTileWalkable(grid, step.x, step.y)).toBe(true);
      if (i > 0) {
        const prev = coreToQa[i - 1]!;
        const manhattan = Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y);
        expect(manhattan).toBe(1);
        // Never clips directly across the Core/QA divider wall at x=9 <-> x=10 inside suites
        expect(prev.x === 9 && step.x === 10 && prev.y < 9).toBe(false);
      }
    }
    expect(coreToQa.some((pt) => pt.y === 9)).toBe(true);

    // Route from Core (2,6) to the refrigerator approach tile in Cafe
    const fridge = layout.props.find((p) => p.id === 'cafe-fridge')!;
    const fridgeApproach = resolvePropApproachTile(grid, fridge);
    expect(fridgeApproach).toEqual({ x: 2, y: 15 });
    const coreToFridge = findGridPath(grid, { x: 2, y: 6 }, fridgeApproach!);
    expect(coreToFridge.length).toBeGreaterThan(10);
    expect(coreToFridge[coreToFridge.length - 1]).toEqual({ x: 2, y: 15 });

    // Blocked goal (desk tile (2,4)) safely routes to nearest reachable neighbor
    const toBlockedDesk = findGridPath(grid, { x: 2, y: 7 }, { x: 2, y: 4 });
    expect(toBlockedDesk.length).toBeGreaterThan(1);
    const arrival = toBlockedDesk[toBlockedDesk.length - 1]!;
    expect(isTileWalkable(grid, arrival.x, arrival.y)).toBe(true);
    expect(Math.abs(arrival.x - 2) + Math.abs(arrival.y - 4)).toBeLessThanOrEqual(2);

    // Blocked start or out-of-bounds goal safely returns empty path
    expect(findGridPath(grid, { x: 0, y: 0 }, { x: 5, y: 9 })).toEqual([]);
    expect(findGridPath(grid, { x: 5, y: 9 }, { x: -1, y: 5 })).toEqual([]);

    // Disconnected walkable island returns empty path
    const sealedGrid = {
      width: 5,
      height: 3,
      tileSize: 16,
      cells: [
        [true, true, false, true, true],
        [true, true, false, true, true],
        [true, true, false, true, true],
      ],
      zones: [
        ['a', 'a', null, 'a', 'a'],
        ['a', 'a', null, 'a', 'a'],
        ['a', 'a', null, 'a', 'a'],
      ],
    };
    expect(findGridPath(sealedGrid, { x: 0, y: 1 }, { x: 4, y: 1 })).toEqual([]);
  });

  it('computes cardinal directions and pixel-locked actor interpolation', () => {
    expect(computeDirection({ x: 2, y: 6 }, { x: 3, y: 6 })).toBe('right');
    expect(computeDirection({ x: 3, y: 6 }, { x: 2, y: 6 })).toBe('left');
    expect(computeDirection({ x: 5, y: 9 }, { x: 5, y: 8 })).toBe('up');
    expect(computeDirection({ x: 5, y: 8 }, { x: 5, y: 9 })).toBe('down');

    const interp = interpolateActorPosition({ x: 2, y: 6 }, { x: 3, y: 6 }, 0.5, 16, 2);
    expect(interp.tileX).toBe(2.5);
    expect(interp.tileY).toBe(6);
    expect(interp.pixelX).toBe(80);
    expect(interp.pixelY).toBe(192);
    expect(interp.direction).toBe('right');
  });
});

describe('StudioSimulation: live sync, autonomous behavior, lighting & hit testing', () => {
  it('spawns a multi-department default crew when DB has 0 registered agents and renders within bounds', () => {
    const sim = new StudioSimulation();
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });

    const actors = sim.getActors();
    expect(actors.length).toBeGreaterThanOrEqual(4);
    const depts = new Set(actors.map((a) => a.departmentId));
    expect(depts.has('core')).toBe(true);
    expect(depts.has('qa')).toBe(true);
    expect(depts.has('art')).toBe(true);
    expect(depts.has('sound')).toBe(true);

    sim.step(30);

    const scale = 2;
    const widthPx = sim.layout.widthTiles * sim.layout.tileSize * scale;
    const heightPx = sim.layout.heightTiles * sim.layout.tileSize * scale;
    const audited = createAuditedCanvas(widthPx, heightPx);
    sim.render(audited.ctx, { scale, hourOfDay: 18.25, showNameplates: true });
    audited.assertAllInBounds();
  });

  it('drives working claim -> desk type, idle -> fridge doorOpen glow, blocked -> bubble, and completion -> celebrate', () => {
    const sim = new StudioSimulation({
      walkTilesPerTick: 0.5,
      loungeDwellTicks: 12,
      celebrateDurationTicks: 10,
    });

    const cardWorking: Card = {
      id: 't_101',
      title: 'Implement BFS studio renderer',
      description: 'Canvas 2D studio compositor',
      column: 'in_progress',
      priority: 'P0',
      rank: '000010',
      department: 'core',
      repo: 'bureauhaus',
      branch: 'feat/t017-pixel-studio-renderer',
      worktree_path: '.worktrees/t_017',
      pr_url: null,
      target_release: 'v0.2.0',
      semver_bump: 'minor',
      version: 2,
      reclaim_count: 0,
      max_reclaims: 3,
      tags: ['studio'],
      metadata_json: '{}',
      created_at: '2026-12-14T00:00:00.000Z',
      updated_at: '2026-12-14T01:00:00.000Z',
    };

    const cardBlocked: Card = {
      ...cardWorking,
      id: 't_102',
      title: 'Blocked QA probe',
      column: 'blocked',
      department: 'qa',
    };

    const activeLease: Lease = {
      id: 'lease_101',
      card_id: 't_101',
      agent_id: 'agent-worker',
      session_id: 'sess-1',
      lease_token: 3,
      lease_expires_at: '2026-12-14T03:00:00.000Z',
      last_heartbeat_at: '2026-12-14T02:00:00.000Z',
      latest_artifact_id: 'art_101',
      status: 'active',
      created_at: '2026-12-14T01:50:00.000Z',
    };

    const artifact: Artifact = {
      id: 'art_101',
      card_id: 't_101',
      agent_id: 'agent-worker',
      kind: 'screenshot',
      mime_type: 'image/png',
      sha256: 'a'.repeat(64),
      byte_size: 24576,
      storage_path: '.bureauhaus/artifacts/art_101.png',
      label: 'studio-preview.png',
      created_at: '2026-12-14T02:01:00.000Z',
    };

    const agents: AgentIdentity[] = [
      {
        id: 'agent-idle',
        display_name: 'Sol · Cafe',
        department_id: 'sound',
        seat_id: 'sound-desk-1',
        avatar_seed: 'sol-idle',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-14T02:00:00.000Z',
      },
      {
        id: 'agent-worker',
        display_name: 'Ada · Core',
        department_id: 'core',
        seat_id: 'core-desk-1',
        avatar_seed: 'ada-worker',
        avatar_config_json: '{}',
        status: 'working',
        current_card_id: 't_101',
        latest_artifact_id: 'art_101',
        last_seen_at: '2026-12-14T02:00:00.000Z',
      },
      {
        id: 'agent-blocked',
        display_name: 'Lin · QA',
        department_id: 'qa',
        seat_id: 'qa-desk-1',
        avatar_seed: 'lin-blocked',
        avatar_config_json: '{}',
        status: 'blocked',
        current_card_id: 't_102',
        latest_artifact_id: null,
        last_seen_at: '2026-12-14T02:00:00.000Z',
      },
    ];

    const snapshot: BoardSnapshotOutput = {
      counts: {
        backlog: 0,
        ready: 0,
        in_progress: 1,
        review: 0,
        blocked: 1,
        done: 0,
        archived: 0,
      },
      cards: [
        {
          id: cardWorking.id,
          title: cardWorking.title,
          column: cardWorking.column,
          priority: cardWorking.priority,
          rank: cardWorking.rank,
          department: cardWorking.department,
          repo: cardWorking.repo,
          target_release: cardWorking.target_release,
          semver_bump: cardWorking.semver_bump,
          version: cardWorking.version,
          blocked_by: [],
          active_lease_agent_id: 'agent-worker',
        },
        {
          id: cardBlocked.id,
          title: cardBlocked.title,
          column: cardBlocked.column,
          priority: cardBlocked.priority,
          rank: cardBlocked.rank,
          department: cardBlocked.department,
          repo: cardBlocked.repo,
          target_release: cardBlocked.target_release,
          semver_bump: cardBlocked.semver_bump,
          version: cardBlocked.version,
          blocked_by: ['t_101'],
          active_lease_agent_id: null,
        },
      ],
      ready_count: 0,
      active_agents: agents.map((a) => ({
        id: a.id,
        display_name: a.display_name,
        department_id: a.department_id,
        status: a.status,
        current_card_id: a.current_card_id,
      })),
      latest_event_seq: 10,
      truncated: false,
    };

    sim.sync({
      snapshot,
      agents,
      cards: [cardWorking, cardBlocked],
      leases: [activeLease],
      artifacts: [artifact],
    });

    // Blocked agent enters 'blocked' state immediately
    expect(sim.getActor('agent-blocked')?.state).toBe('blocked');
    // Worker & idle agents start walking toward their respective targets
    expect(sim.getActor('agent-worker')?.state).toBe('walk');
    expect(sim.getActor('agent-idle')?.state).toBe('walk');
    expect(sim.getActor('agent-worker')?.latestArtifact?.id).toBe('art_101');
    expect(sim.getActor('agent-worker')?.activeLease?.lease_token).toBe(3);

    // Step until worker sits at core-desk-1 and idle agent reaches cafe-fridge
    sim.step(64);

    const workerAtDesk = sim.getActor('agent-worker')!;
    expect(['type', 'read']).toContain(workerAtDesk.state);
    expect(workerAtDesk.direction).toBe('up');
    expect(sim.getActivePropIds().has('core-desk-1')).toBe(true);

    const idleAtFridge = sim.getActor('agent-idle')!;
    expect(idleAtFridge.targetPropId).toBe('cafe-fridge');
    expect(idleAtFridge.path).toHaveLength(0);
    expect(sim.getOpenFridgeIds().has('cafe-fridge')).toBe(true);

    // Render and verify cool cyan open-fridge floor spill light + bounds
    const scale = 2;
    const widthPx = sim.layout.widthTiles * sim.layout.tileSize * scale;
    const heightPx = sim.layout.heightTiles * sim.layout.tileSize * scale;
    const openFridgeCanvas = createAuditedCanvas(widthPx, heightPx);
    sim.render(openFridgeCanvas.ctx, { scale, hourOfDay: 23.5 });
    openFridgeCanvas.assertAllInBounds();
    expect(
      openFridgeCanvas.draws.some(
        (d) => d.fillStyle === '#d8fbff' || d.fillStyle.startsWith('rgba(106, 213, 235'),
      ),
    ).toBe(true);

    // Step past lounge dwell so idle agent moves on to espresso machine & closes fridge door
    sim.step(14);
    expect(sim.getActor('agent-idle')?.targetPropId).toBe('cafe-espresso');
    expect(sim.getOpenFridgeIds().has('cafe-fridge')).toBe(false);

    // Receipt completion event triggers celebrate hop
    const completedEvent: EventRecord = {
      seq: 11,
      id: 'evt_complete_101',
      event_type: 'card.completed',
      entity_type: 'card',
      entity_id: 't_101',
      actor_type: 'agent',
      actor_id: 'agent-worker',
      agent_model: null,
      session_id: 'sess-1',
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({ ...cardWorking, column: 'done', version: 3 }),
      payload_json: JSON.stringify({ agent_id: 'agent-worker' }),
      created_at: '2026-12-14T02:05:00.000Z',
    };

    sim.sync({
      snapshot: { ...snapshot, latest_event_seq: 11 },
      agents: agents.map((a) =>
        a.id === 'agent-worker'
          ? { ...a, status: 'idle', current_card_id: null }
          : a,
      ),
      cards: [{ ...cardWorking, column: 'done', version: 3 }, cardBlocked],
      leases: [],
      artifacts: [artifact],
      events: [completedEvent],
    });

    expect(sim.getActor('agent-worker')?.state).toBe('celebrate');
    const celebrateCanvas = createAuditedCanvas(widthPx, heightPx);
    sim.render(celebrateCanvas.ctx, { scale, hourOfDay: 13.0 });
    celebrateCanvas.assertAllInBounds();

    // After celebration duration expires, worker transitions to idle lounge stroll
    sim.step(12);
    expect(sim.getActor('agent-worker')?.celebrateTicksRemaining).toBe(0);
    expect(sim.getActor('agent-worker')?.state).not.toBe('celebrate');
  });

  it('supports randomizeAllAvatars and accurate hitTestAtPoint across zoom levels', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1 });
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });
    sim.step(30);

    const beforeSeeds = sim.getActors().map((a) => a.avatar.seed);
    let seq = 0.1;
    sim.randomizeAllAvatars(() => {
      seq = (seq + 0.19) % 1;
      return seq;
    });
    const afterSeeds = sim.getActors().map((a) => a.avatar.seed);
    expect(afterSeeds).not.toEqual(beforeSeeds);

    // Randomized avatars persist across subsequent sync() updates
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });
    expect(sim.getActors().map((a) => a.avatar.seed)).toEqual(afterSeeds);

    // Hit test agent and interactive prop at scale=2
    const scale = 2;
    const widthPx = sim.layout.widthTiles * sim.layout.tileSize * scale;
    const heightPx = sim.layout.heightTiles * sim.layout.tileSize * scale;
    const audited = createAuditedCanvas(widthPx, heightPx);
    sim.render(audited.ctx, { scale, hourOfDay: 13 });

    const firstActor = sim.getActors()[0]!;
    const actorCenterX = (firstActor.tileX * 16 + 8) * scale;
    const actorCenterY = (firstActor.tileY * 16 + 2) * scale;
    expect(sim.hitTestAtPoint(actorCenterX, actorCenterY)).toEqual({
      type: 'agent',
      agentId: firstActor.agentId,
    });

    const whiteboard = sim.layout.props.find((p) => p.id === 'ops-whiteboard')!;
    const wbX = (whiteboard.tileX * 16 + 8) * scale;
    const wbY = (whiteboard.tileY * 16 + 8) * scale;
    expect(sim.hitTestAtPoint(wbX, wbY)).toEqual({
      type: 'prop',
      propId: 'ops-whiteboard',
    });

    // Empty outer border returns null
    expect(sim.hitTestAtPoint(2, 2)).toBeNull();
  });
});
