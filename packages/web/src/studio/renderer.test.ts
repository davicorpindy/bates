import type {
  AgentIdentity,
  Artifact,
  BoardSnapshotOutput,
  Card,
  EventRecord,
  Lease,
} from '@bureauhaus/core';
import { describe, expect, it } from 'vitest';
import { resolveDisplayName } from './identity.js';
import {
  ISO_AVATAR_HEIGHT,
  cardinalToIsoDirection,
} from './iso-avatars.js';
import {
  type IsoCanvasContext,
  computeIsoDepthKey,
  gridToIso,
  isoToGrid,
} from './iso-math.js';
import {
  ISO_PROP_CATALOG,
  getIsoPropDepthKeys,
  getIsoSeatAnchor,
} from './iso-props.js';
import { STUDIO_PALETTE, hexWithAlpha } from './palette.js';
import { createDefaultIsoStudioLayout } from './iso-room.js';
import {
  buildIsoWalkableGrid,
  buildWalkableGrid,
  canTraverseStep,
  computeDirection,
  findGridPath,
  interpolateActorPosition,
  isTileWalkable,
  resolveIsoPropApproachTile,
  resolvePropApproachTile,
} from './pathfinding.js';
import { PROP_CATALOG } from './props-catalog.js';
import {
  MAX_VISIBLE_STUDIO_ACTORS,
  StudioSimulation,
  createDefaultIsoStudioSceneLayout,
  formatAgentNameplateLabel,
} from './renderer.js';
import { createDefaultStudioLayout } from './room-art.js';

interface RecordedFillRect {
  readonly fillStyle: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedPolygonFill {
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly fillStyle: string;
}

interface RecordedEllipseFill {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly vertices: readonly { readonly x: number; readonly y: number }[];
  readonly strokeStyle: string;
}

function createAuditedIsoCanvas(maxWidth: number, maxHeight: number) {
  const fillRectCalls: RecordedFillRect[] = [];
  const polygonFills: RecordedPolygonFill[] = [];
  const ellipseFills: RecordedEllipseFill[] = [];
  const strokeCalls: RecordedStroke[] = [];

  let currentFillStyle = '';
  let currentStrokeStyle = '';
  let currentLineWidth = 1;
  let currentPath: { x: number; y: number }[] = [];
  let pendingEllipse: { cx: number; cy: number; rx: number; ry: number } | null = null;
  const clipStack: Array<void> = [];

  const ctx: IsoCanvasContext = {
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(value: string | CanvasGradient | CanvasPattern) {
      currentFillStyle = typeof value === 'string' ? value : '[object]';
    },
    get strokeStyle() {
      return currentStrokeStyle;
    },
    set strokeStyle(value: string | CanvasGradient | CanvasPattern) {
      currentStrokeStyle = typeof value === 'string' ? value : '[object]';
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(value: number) {
      currentLineWidth = value;
    },
    save() {
      clipStack.push(undefined);
    },
    restore() {
      clipStack.pop();
    },
    clearRect() {
      // No-op
    },
    fillRect(x, y, w, h) {
      fillRectCalls.push({ fillStyle: currentFillStyle, x, y, w, h });
    },
    beginPath() {
      currentPath = [];
      pendingEllipse = null;
    },
    moveTo(x, y) {
      currentPath.push({ x, y });
    },
    lineTo(x, y) {
      currentPath.push({ x, y });
    },
    closePath() {
      // No-op
    },
    ellipse(x, y, radiusX, radiusY) {
      pendingEllipse = { cx: x, cy: y, rx: radiusX, ry: radiusY };
    },
    clip() {
      // No-op
    },
    fill() {
      if (pendingEllipse) {
        ellipseFills.push({ ...pendingEllipse, fillStyle: currentFillStyle });
        pendingEllipse = null;
        return;
      }
      if (currentPath.length > 0) {
        polygonFills.push({ vertices: [...currentPath], fillStyle: currentFillStyle });
      }
    },
    stroke() {
      if (currentPath.length > 0) {
        strokeCalls.push({ vertices: [...currentPath], strokeStyle: currentStrokeStyle });
      }
    },
  };

  function assertAllInBounds() {
    const totalOps =
      fillRectCalls.length + polygonFills.length + ellipseFills.length + strokeCalls.length;
    expect(totalOps).toBeGreaterThan(0);

    const violations: string[] = [];
    const checkPoint = (x: number, y: number, label: string, style: string) => {
      const ok =
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        x >= 0 &&
        y >= 0 &&
        x <= maxWidth &&
        y <= maxHeight &&
        style.length > 0 &&
        !style.includes('NaN');
      if (!ok && violations.length < 6) {
        violations.push(`${label} (${String(x)},${String(y)}) style=${style}`);
      }
    };

    for (const r of fillRectCalls) {
      if (!Number.isFinite(r.w) || !Number.isFinite(r.h) || r.w <= 0 || r.h <= 0) {
        violations.push(`fillRect bad size (${String(r.w)},${String(r.h)})`);
      }
      checkPoint(r.x, r.y, 'fillRect-tl', r.fillStyle);
      checkPoint(r.x + r.w, r.y + r.h, 'fillRect-br', r.fillStyle);
    }

    for (const poly of polygonFills) {
      for (const v of poly.vertices) {
        checkPoint(v.x, v.y, 'poly', poly.fillStyle);
      }
    }

    for (const ell of ellipseFills) {
      if (!Number.isFinite(ell.rx) || !Number.isFinite(ell.ry) || ell.rx <= 0 || ell.ry <= 0) {
        violations.push(`ellipse bad radii (${String(ell.rx)},${String(ell.ry)})`);
      }
      checkPoint(ell.cx - ell.rx, ell.cy - ell.ry, 'ellipse-tl', ell.fillStyle);
      checkPoint(ell.cx + ell.rx, ell.cy + ell.ry, 'ellipse-br', ell.fillStyle);
    }

    for (const st of strokeCalls) {
      for (const v of st.vertices) {
        checkPoint(v.x, v.y, 'stroke', st.strokeStyle);
      }
    }

    expect(violations).toEqual([]);
  }

  return {
    ctx,
    fillRectCalls,
    polygonFills,
    ellipseFills,
    strokeCalls,
    assertAllInBounds,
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

describe('studio pathfinding: IsoStudioLayout & legacy StudioLayout walkability, BFS routing & interpolation', () => {
  it('builds IsoStudioLayout walkability grid with a clear shared aisle', () => {
    const isoScene = createDefaultIsoStudioSceneLayout();
    const grid = buildIsoWalkableGrid(isoScene);

    expect(grid.width).toBe(18);
    expect(grid.height).toBe(14);

    // Outer cutaway rim and NW/NE perimeter walls are blocked
    expect(isTileWalkable(grid, 0, 0)).toBe(false);
    expect(isTileWalkable(grid, 0, 7)).toBe(false);
    expect(isTileWalkable(grid, 17, 7)).toBe(false);
    expect(isTileWalkable(grid, 8, 0)).toBe(false);
    expect(isTileWalkable(grid, 8, 13)).toBe(false);

    for (let tx = 2; tx < 16; tx += 1) {
      expect(canTraverseStep(grid, { x: tx, y: 9 }, { x: tx + 1, y: 9 })).toBe(true);
    }

    // Solid props from ISO_PROP_CATALOG block their footprint, while walkable pendant lamps stay open
    const firstDesk = isoScene.props.find((p) => p.id === 'desk-1')!;
    expect(ISO_PROP_CATALOG.workstation_dual.walkable).toBe(false);
    expect(isTileWalkable(grid, firstDesk.tileX, firstDesk.tileY)).toBe(false);
    expect(isTileWalkable(grid, firstDesk.tileX + 1, firstDesk.tileY + 1)).toBe(false);

    const fridge = isoScene.props.find((p) => p.id === 'cafe-fridge')!;
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY)).toBe(false);
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY + 1)).toBe(false);
    expect(isTileWalkable(grid, fridge.tileX, fridge.tileY + 2)).toBe(true);

    const tableLamp = isoScene.props.find((p) => p.id === 'table-light')!;
    expect(ISO_PROP_CATALOG.pendant_lamp.walkable).toBe(true);
    expect(isTileWalkable(grid, tableLamp.tileX, tableLamp.tileY)).toBe(true);

    // Standalone IsoStudioLayout without props builds cleanly too
    const bareIso = createDefaultIsoStudioLayout();
    const bareGrid = buildIsoWalkableGrid(bareIso);
    expect(isTileWalkable(bareGrid, 1, 2)).toBe(true);
    expect(isTileWalkable(bareGrid, 0, 2)).toBe(false);
  });

  it('finds shortest BFS paths across the shared floor and resolves prop approach tiles', () => {
    const isoScene = createDefaultIsoStudioSceneLayout();
    const grid = buildIsoWalkableGrid(isoScene);

    // The aisle connects both desk banks directly, without detouring to a door.
    const acrossStudio = findGridPath(grid, { x: 2, y: 4 }, { x: 10, y: 4 });
    expect(acrossStudio).toHaveLength(9);
    expect(acrossStudio[0]).toEqual({ x: 2, y: 4 });
    expect(acrossStudio.at(-1)).toEqual({ x: 10, y: 4 });

    for (let i = 1; i < acrossStudio.length; i += 1) {
      const prev = acrossStudio[i - 1]!;
      const step = acrossStudio[i]!;
      expect(isTileWalkable(grid, step.x, step.y)).toBe(true);
      expect(Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y)).toBe(1);
      expect(canTraverseStep(grid, prev, step)).toBe(true);
    }

    // Approach cafe-fridge (6,10) -> front tile (6,12)
    const fridge = isoScene.props.find((p) => p.id === 'cafe-fridge')!;
    const fridgeApproach = resolveIsoPropApproachTile(grid, fridge);
    expect(fridgeApproach).toEqual({ x: 6, y: 12 });
    const toFridge = findGridPath(grid, { x: 12, y: 9 }, fridgeApproach!);
    expect(toFridge.length).toBeGreaterThan(8);
    expect(toFridge[toFridge.length - 1]).toEqual({ x: 6, y: 12 });

    // Approach workstation_dual desk-1 (2,2) -> front chair tile (3,4)
    const firstDesk = isoScene.props.find((p) => p.id === 'desk-1')!;
    expect(resolveIsoPropApproachTile(grid, firstDesk)).toEqual({ x: 3, y: 4 });

    // Blocked goal safely routes to nearest reachable neighbor
    const toBlockedDesk = findGridPath(grid, { x: 3, y: 5 }, { x: 2, y: 2 });
    expect(toBlockedDesk.length).toBeGreaterThan(1);
    const arrival = toBlockedDesk[toBlockedDesk.length - 1]!;
    expect(isTileWalkable(grid, arrival.x, arrival.y)).toBe(true);

    // Blocked start or out-of-bounds goal safely returns empty path
    expect(findGridPath(grid, { x: 0, y: 0 }, { x: 5, y: 7 })).toEqual([]);
    expect(findGridPath(grid, { x: 5, y: 7 }, { x: -1, y: 5 })).toEqual([]);
  });

  it('preserves legacy StudioLayout buildWalkableGrid, resolvePropApproachTile, and interpolation compatibility', () => {
    const legacyLayout = createDefaultStudioLayout();
    const grid = buildWalkableGrid(legacyLayout);

    expect(grid.width).toBe(30);
    expect(grid.height).toBe(18);
    expect(isTileWalkable(grid, 0, 0)).toBe(false);
    expect(isTileWalkable(grid, 3, 8)).toBe(false);
    expect(isTileWalkable(grid, 5, 8)).toBe(true);

    const fridge = legacyLayout.props.find((p) => p.id === 'cafe-fridge')!;
    expect(resolvePropApproachTile(grid, fridge)).toEqual({ x: 2, y: 15 });
    expect(PROP_CATALOG.pendant_lamp.walkable).toBe(true);

    expect(computeDirection({ x: 2, y: 6 }, { x: 3, y: 6 })).toBe('right');
    expect(computeDirection({ x: 5, y: 9 }, { x: 5, y: 8 })).toBe('up');
    expect(cardinalToIsoDirection('up')).toBe('NE');
    expect(cardinalToIsoDirection('down')).toBe('SW');

    const interp = interpolateActorPosition({ x: 2, y: 6 }, { x: 3, y: 6 }, 0.5, 16, 2);
    expect(interp.tileX).toBe(2.5);
    expect(interp.tileY).toBe(6);
    expect(interp.pixelX).toBe(80);
    expect(interp.pixelY).toBe(192);
    expect(interp.direction).toBe('right');
  });
});

describe('StudioSimulation 4-pass 2:1 isometric Painter Sort renderer & hit-testing', () => {
  it('keeps office empty by default when active_agents is empty and toggles Demo Crew on/off', () => {
    const sim = new StudioSimulation();
    expect(sim.getShowDemoCrew()).toBe(false);
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });
    expect(sim.getActors()).toHaveLength(0);

    const emptyMetrics = sim.getMetrics({ scale: 1 });
    const emptyCanvas = createAuditedIsoCanvas(emptyMetrics.canvasWidth, emptyMetrics.canvasHeight);
    sim.render(emptyCanvas.ctx, { scale: 1, hourOfDay: 18.25, showNameplates: true });
    emptyCanvas.assertAllInBounds();

    sim.setShowDemoCrew(true);
    expect(sim.getShowDemoCrew()).toBe(true);
    expect(sim.getActors()).toHaveLength(7);

    sim.setShowDemoCrew(false);
    expect(sim.getShowDemoCrew()).toBe(false);
    expect(sim.getActors()).toHaveLength(0);
  });

  it('spawns multi-department default crew when showDemoCrew is enabled and renders all 4 isometric passes cleanly within bounds', () => {
    const sim = new StudioSimulation({ showDemoCrew: true });
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });

    const actors = sim.getActors();
    expect(actors).toHaveLength(7);
    const depts = new Set(actors.map((a) => a.departmentId));
    expect(depts.has('core')).toBe(true);
    expect(depts.has('qa')).toBe(true);
    expect(depts.has('art')).toBe(true);
    expect(depts.has('sound')).toBe(true);
    expect(depts.has('release')).toBe(true);

    sim.step(30);

    for (const scale of [1, 2] as const) {
      const metrics = sim.getMetrics({ scale });
      expect(metrics.canvasWidth).toBe(528 * scale);
      expect(metrics.canvasHeight).toBe(366 * scale);
      const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      sim.render(audited.ctx, { scale, hourOfDay: 18.25, showNameplates: true });
      audited.assertAllInBounds();
      expect(audited.polygonFills.length).toBeGreaterThan(200);
      expect(audited.ellipseFills.length).toBeGreaterThan(5);
    }
  });

  it('executes back-to-front Painter Sort ordering across desks, props, and avatars', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1, showDemoCrew: true });
    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });
    sim.step(30);

    // Verify depth keys strictly enforce back-to-front ordering along (gx + gy)
    const backDesk = sim.layout.props.find((p) => p.id === 'desk-1')!;
    const frontProp = sim.layout.props.find((p) => p.id === 'desk-8')!;
    const frontPropKey = computeIsoDepthKey(
      frontProp.tileX,
      frontProp.tileY,
      ISO_PROP_CATALOG[frontProp.propType].footprintW,
      ISO_PROP_CATALOG[frontProp.propType].footprintD,
    );
    expect(frontPropKey).toBeGreaterThan(computeIsoDepthKey(backDesk.tileX, backDesk.tileY, 2, 2));

    // Track draw-order across Pass 1..4 without breaking getter/setter descriptors
    const drawOrder: string[] = [];
    const metrics = sim.getMetrics({ scale: 1 });
    const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    const baseCtx = audited.ctx;
    const instrumentedCtx: IsoCanvasContext = Object.create(baseCtx);
    Object.defineProperty(instrumentedCtx, 'fillStyle', {
      get() {
        return baseCtx.fillStyle;
      },
      set(val: string | CanvasGradient | CanvasPattern) {
        baseCtx.fillStyle = val;
        if (typeof val === 'string') {
          if (val === '#060708') drawOrder.push('pass1:backdrop');
          if (val === STUDIO_PALETTE.screen.bg) drawOrder.push('pass3:screen');
          if (val.startsWith('rgba(10, 14, 34,')) drawOrder.push('pass2:prop_shadow');
        }
      },
    });
    instrumentedCtx.ellipse = (x, y, rx, ry, rot, sa, ea, acw) => {
      baseCtx.ellipse?.(x, y, rx, ry, rot, sa, ea, acw);
      const s = typeof baseCtx.fillStyle === 'string' ? baseCtx.fillStyle : '';
      if (s === 'rgba(7, 10, 22, 0.36)') drawOrder.push('pass2:avatar_shadow');
      if (s.includes('255, 211, 130')) drawOrder.push('pass2:light_pool');
    };

    sim.render(instrumentedCtx, { scale: 1, hourOfDay: 23.0, showNameplates: true });
    audited.assertAllInBounds();

    const firstBackdrop = drawOrder.indexOf('pass1:backdrop');
    const firstPropShadow = drawOrder.indexOf('pass2:prop_shadow');
    const firstAvatarShadow = drawOrder.indexOf('pass2:avatar_shadow');
    expect(firstBackdrop).toBeGreaterThanOrEqual(0);
    expect(firstPropShadow).toBeGreaterThan(firstBackdrop);
    expect(firstAvatarShadow).toBeGreaterThan(firstBackdrop);

    // The floor receives the light after cast shadows, before opaque monitors.
    const lastLightPool = drawOrder.lastIndexOf('pass2:light_pool');
    expect(lastLightPool).toBeGreaterThan(firstPropShadow);
    expect(lastLightPool).toBeGreaterThan(firstAvatarShadow);
    expect(drawOrder.indexOf('pass3:screen')).toBeGreaterThan(lastLightPool);
  });

  it('drives working -> desk type/read, idle -> fridge doorOpen cyan spill -> espresso, blocked, and celebrate', () => {
    const sim = new StudioSimulation({
      walkTilesPerTick: 0.5,
      loungeDwellTicks: 12,
      celebrateDurationTicks: 10,
    });

    const cardWorking: Card = {
      id: 't_101',
      title: 'Implement 4-pass isometric renderer',
      description: 'Canvas 2D isometric compositor',
      column: 'in_progress',
      priority: 'P0',
      rank: '000010',
      department: 'core',
      repo: 'bureauhaus',
      branch: 'feat/t026-iso-renderer-wiring',
      worktree_path: '.worktrees/t_026',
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
        display_name: 'Kai · Cafe',
        department_id: 'sound',
        seat_id: 'desk-5',
        avatar_seed: 'kai-idle',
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
        seat_id: 'desk-1',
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
        seat_id: 'desk-3',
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

    expect(sim.getActor('agent-blocked')?.state).toBe('blocked');
    expect(sim.getActor('agent-worker')?.state).toBe('type');
    expect(sim.getActor('agent-worker')?.seated).toBe(true);
    expect(sim.getActor('agent-idle')?.state).toBe('idle');
    expect(sim.getActor('agent-idle')?.seated).toBe(false);
    expect(sim.getActor('agent-worker')?.latestArtifact?.id).toBe('art_101');
    expect(sim.getActor('agent-worker')?.activeLease?.lease_token).toBe(3);

    // Step past initial lounge dwell (12 ticks) + walk to cafe-fridge (~26 ticks)
    sim.step(38);

    const workerAtDesk = sim.getActor('agent-worker')!;
    expect(['type', 'read']).toContain(workerAtDesk.state);
    expect(workerAtDesk.direction).toBe('up');
    expect(sim.getActivePropIds().has('desk-1')).toBe(true);

    const idleAtFridge = sim.getActor('agent-idle')!;
    expect(idleAtFridge.targetPropId).toBe('cafe-fridge');
    expect(idleAtFridge.path).toHaveLength(0);
    expect(sim.getOpenFridgeIds().has('cafe-fridge')).toBe(true);

    // Render midnight and verify open-fridge cool cyan isometric light pool & bounds
    const scale = 2;
    const metrics = sim.getMetrics({ scale });
    const openFridgeCanvas = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    sim.render(openFridgeCanvas.ctx, { scale, hourOfDay: 23.5 });
    openFridgeCanvas.assertAllInBounds();
    expect(
      openFridgeCanvas.ellipseFills.some((e) => e.fillStyle.startsWith('rgba(106, 213, 235')),
    ).toBe(true);

    // Step past lounge dwell so idle agent moves to espresso machine & closes fridge door
    sim.step(14);
    expect(sim.getActor('agent-idle')?.targetPropId).toBe('cafe-espresso');
    expect(sim.getOpenFridgeIds().has('cafe-fridge')).toBe(false);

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
        a.id === 'agent-worker' ? { ...a, status: 'idle', current_card_id: null } : a,
      ),
      cards: [{ ...cardWorking, column: 'done', version: 3 }, cardBlocked],
      leases: [],
      artifacts: [artifact],
      events: [completedEvent],
    });

    expect(sim.getActor('agent-worker')?.state).toBe('celebrate');
    const celebrateCanvas = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    sim.render(celebrateCanvas.ctx, { scale, hourOfDay: 13.0 });
    celebrateCanvas.assertAllInBounds();

    sim.step(12);
    expect(sim.getActor('agent-worker')?.celebrateTicksRemaining).toBe(0);
    expect(sim.getActor('agent-worker')?.state).not.toBe('celebrate');
  });

  it('supports randomizeAllAvatars and exact isoToGrid + depth-sorted hitTestAtPoint at 1x, 2x, and 3x zoom', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1, showDemoCrew: true });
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

    sim.sync({ snapshot: createEmptySnapshot(), agents: [], cards: [] });
    expect(sim.getActors().map((a) => a.avatar.seed)).toEqual(afterSeeds);

    for (const scale of [1, 2, 3] as const) {
      const metrics = sim.getMetrics({ scale });
      const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      sim.render(audited.ctx, { scale, hourOfDay: 13 });
      audited.assertAllInBounds();

      const firstActor = sim.getActors()[0]!;
      const actorFoot = gridToIso(
        (firstActor.tileX + 0.5) * scale,
        (firstActor.tileY + 0.5) * scale,
        firstActor.zOffsetPx * scale,
        metrics.originX,
        metrics.originY,
      );
      const actorHitY = actorFoot.sy - Math.round((ISO_AVATAR_HEIGHT * scale) / 2);
      expect(sim.hitTestAtPoint(actorFoot.sx, actorHitY, { scale })).toEqual({
        type: 'agent',
        agentId: firstActor.agentId,
      });

      const whiteboard = sim.layout.props.find((p) => p.id === 'sketches')!;
      const wbCenter = gridToIso(
        (whiteboard.tileX + 1.0) * scale,
        (whiteboard.tileY + 0.5) * scale,
        12 * scale,
        metrics.originX,
        metrics.originY,
      );
      const backCheck = isoToGrid(
        wbCenter.sx,
        wbCenter.sy,
        metrics.originX,
        metrics.originY,
        12 * scale,
      );
      expect(Math.floor(backCheck.gx / scale)).toBe(whiteboard.tileX + 1);
      expect(sim.hitTestAtPoint(wbCenter.sx, wbCenter.sy, { scale })).toEqual({
        type: 'prop',
        propId: 'sketches',
      });

      // Empty outer void returns null
      expect(sim.hitTestAtPoint(2, 2, { scale })).toBeNull();
    }
  });

  it('dynamically allocates PM + N subagent roster with role/harness metadata and PM crown nameplate', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1 });
    const emptySnapshot = createEmptySnapshot();

    // 1 active PM from snapshot.active_agents -> 1 actor, at desk-1
    sim.sync({
      snapshot: {
        ...emptySnapshot,
        active_agents: [
          {
            id: 'pm-coord',
            display_name: 'Clovis PM',
            department_id: 'release',
            status: 'working',
            current_card_id: null,
            role: 'pm',
            harness: 'antigravity',
          },
        ],
      },
    });
    expect(sim.getActors()).toHaveLength(1);
    const pmOnly = sim.getActor('pm-coord')!;
    expect(pmOnly.role).toBe('pm');
    expect(pmOnly.harness).toBe('antigravity');
    expect(pmOnly.seatId).toBe('desk-1');

    // Scale dynamically to PM + 3 subagents = 4 actors with distinct seats
    sim.sync({
      snapshot: {
        ...emptySnapshot,
        active_agents: [
          {
            id: 'sub-core',
            display_name: 'Core Engineer',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
            harness: 'claude',
          },
          {
            id: 'sub-qa',
            display_name: 'QA Verifier',
            department_id: 'qa',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
            harness: 'codex',
          },
          {
            id: 'pm-coord',
            display_name: 'Clovis PM',
            department_id: 'release',
            status: 'working',
            current_card_id: null,
            role: 'pm',
            harness: 'antigravity',
          },
          {
            id: 'sub-art',
            display_name: 'Iso Artist',
            department_id: 'art',
            status: 'idle',
            current_card_id: null,
            role: 'subagent',
            harness: 'gemini',
          },
        ],
      },
    });

    const fourActors = sim.getActors();
    expect(fourActors).toHaveLength(4);
    expect(sim.getActor('pm-coord')?.seatId).toBe('desk-1');
    expect(sim.getActor('sub-core')?.seatId).toBe('desk-2');
    expect(sim.getActor('sub-qa')?.seatId).toBe('desk-3');
    expect(sim.getActor('sub-art')?.seatId).toBe('desk-4');
    expect(sim.getActor('sub-core')?.role).toBe('subagent');
    expect(sim.getActor('sub-core')?.harness).toBe('claude');
    expect(sim.getActor('sub-qa')?.harness).toBe('codex');
    expect(sim.getActor('sub-art')?.harness).toBe('gemini');

    sim.step(16);
    const metrics = sim.getMetrics({ scale: 1 });
    const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    sim.render(audited.ctx, { scale: 1, hourOfDay: 18.25, showNameplates: true });
    audited.assertAllInBounds();
    // PM nameplate renders gold crown/bar pixels (#ffd382)
    expect(audited.fillRectCalls.some((c) => c.fillStyle === '#ffd382')).toBe(true);
  });

  it('shares all eight workstations regardless of role and keeps seats stable on roster reorder', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1 });
    const roster: BoardSnapshotOutput['active_agents'] = Array.from({ length: 8 }, (_, i) => ({
      id: `member-${i}`,
      display_name: `Member ${i}`,
      department_id: 'art',
      status: 'working',
      current_card_id: null,
      role: i === 7 ? 'pm' : 'subagent',
      harness: 'codex',
    }));
    sim.sync({ snapshot: { ...createEmptySnapshot(), active_agents: roster } });
    sim.step(40);
    const seats = sim.getActors().map((actor) => actor.seatId);
    expect(new Set(seats).size).toBe(8);
    expect(sim.getActors().every((actor) => actor.seated)).toBe(true);
    expect(sim.getActor('member-7')?.seatId).toBe('desk-8');

    sim.sync({ snapshot: { ...createEmptySnapshot(), active_agents: [...roster].reverse() } });
    for (const [index, member] of roster.entries()) {
      expect(sim.getActor(member.id)?.seatId).toBe(`desk-${index + 1}`);
    }
  });

  it('sandwiches seated working avatar between workstation_dual back and front in Painter Sort order', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 1 });
    const firstDesk = sim.layout.props.find((p) => p.id === 'desk-1')!;
    const expectedAnchor = getIsoSeatAnchor('workstation_dual', firstDesk.tileX, firstDesk.tileY)!;
    const keys = getIsoPropDepthKeys('workstation_dual', firstDesk.tileX, firstDesk.tileY);

    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'seated-dev',
            display_name: 'Ada Core',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
            harness: 'antigravity',
          },
        ],
      },
    });
    sim.step(12);

    const seatedActor = sim.getActor('seated-dev')!;
    expect(seatedActor.seated).toBe(true);
    expect(seatedActor.zOffsetPx).toBe(expectedAnchor.zOffsetPx);
    expect(seatedActor.tileX).toBeCloseTo(expectedAnchor.tileX, 6);
    expect(seatedActor.tileY).toBeCloseTo(expectedAnchor.tileY, 6);
    expect(seatedActor.depthKey).toBeGreaterThan(keys.backDepth);
    expect(seatedActor.depthKey).toBeLessThan(keys.frontDepth);

    // Verify exact Canvas 2D draw sequence at desk-1: back -> avatar -> front
    const metrics = sim.getMetrics({ scale: 1 });
    const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    const baseCtx = audited.ctx;
    const sequence: string[] = [];

    const seatFoot = gridToIso(
      seatedActor.tileX + 0.5,
      seatedActor.tileY + 0.5,
      seatedActor.zOffsetPx,
      metrics.originX,
      metrics.originY,
    );
    const deskMonitorPt = gridToIso(
      firstDesk.tileX + 0.5,
      firstDesk.tileY + 0.25,
      20,
      metrics.originX,
      metrics.originY,
    );
    const chairBackRimPt = gridToIso(
      firstDesk.tileX + 0.9,
      firstDesk.tileY + 1.53,
      12,
      metrics.originX,
      metrics.originY,
    );

    const instrumentedCtx: IsoCanvasContext = Object.create(baseCtx);
    let lastPolyFirstPt: { x: number; y: number } | null = null;
    instrumentedCtx.moveTo = (x, y) => {
      lastPolyFirstPt = { x, y };
      baseCtx.moveTo?.(x, y);
    };
    instrumentedCtx.fillRect = (x, y, w, h) => {
      baseCtx.fillRect(x, y, w, h);
      if (
        Math.abs(x - seatFoot.sx) <= 10 &&
        y >= seatFoot.sy - ISO_AVATAR_HEIGHT &&
        y <= seatFoot.sy + 2
      ) {
        sequence.push('avatar');
      }
    };
    instrumentedCtx.fill = () => {
      baseCtx.fill?.();
      if (
        baseCtx.fillStyle === STUDIO_PALETTE.screen.bg &&
        lastPolyFirstPt &&
        Math.hypot(lastPolyFirstPt.x - deskMonitorPt.sx, lastPolyFirstPt.y - deskMonitorPt.sy) < 16
      ) {
        sequence.push('prop_back');
      }
    };
    instrumentedCtx.stroke = () => {
      baseCtx.stroke?.();
      if (
        baseCtx.strokeStyle === STUDIO_PALETTE.steel.highlight &&
        lastPolyFirstPt &&
        Math.hypot(lastPolyFirstPt.x - chairBackRimPt.sx, lastPolyFirstPt.y - chairBackRimPt.sy) < 8
      ) {
        sequence.push('prop_front');
      }
    };

    sim.render(instrumentedCtx, { scale: 1, hourOfDay: 13 });
    audited.assertAllInBounds();

    const backIdx = sequence.indexOf('prop_back');
    const firstAvatarIdx = sequence.indexOf('avatar');
    const lastAvatarIdx = sequence.lastIndexOf('avatar');
    const frontIdx = sequence.indexOf('prop_front');
    expect(backIdx).toBeGreaterThanOrEqual(0);
    expect(firstAvatarIdx).toBeGreaterThan(backIdx);
    expect(frontIdx).toBeGreaterThan(lastAvatarIdx);
  });

  it('uses calm default stroll speed and relaxed lounge dwell timing (#3)', () => {
    const sim = new StudioSimulation();
    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'stroll-agent',
            display_name: 'Stroll Tester',
            department_id: 'core',
            status: 'idle',
            current_card_id: null,
            role: 'subagent',
            harness: 'antigravity',
          },
        ],
      },
    });

    const initial = sim.getActor('stroll-agent')!;
    expect(initial.state).toBe('walk');
    expect(initial.path.length).toBeGreaterThan(4);
    const startX = initial.tileX;
    const startY = initial.tileY;

    // 1 tick advances at calm stroll (< 0.12 tiles/tick, not 0.25)
    sim.step(1);
    const afterOneTick = sim.getActor('stroll-agent')!;
    const movedDist = Math.hypot(afterOneTick.tileX - startX, afterOneTick.tileY - startY);
    expect(movedDist).toBeGreaterThan(0.05);
    expect(movedDist).toBeLessThanOrEqual(0.1);
    expect(afterOneTick.state).toBe('walk');

    // Step until arriving at cafe-fridge (~10-15 tiles at 0.08/tick = ~150-200 ticks)
    let ticksToArrive = 0;
    while (sim.getActor('stroll-agent')!.path.length > 0 && ticksToArrive < 400) {
      sim.step(1);
      ticksToArrive += 1;
    }
    const arrived = sim.getActor('stroll-agent')!;
    expect(arrived.path).toHaveLength(0);
    expect(arrived.targetPropId).toBe('cafe-fridge');
    expect(arrived.loungeDwellTicksRemaining).toBeGreaterThanOrEqual(120);

    // Remains dwelling calmly at the fridge after 100 ticks, then moves on after 150 ticks
    sim.step(100);
    expect(sim.getActor('stroll-agent')?.targetPropId).toBe('cafe-fridge');
    sim.step(50);
    expect(sim.getActor('stroll-agent')?.targetPropId).toBe('cafe-espresso');
  });

  it('formats known role personas and custom agent names without mid-word truncation and sizes nameplate pills dynamically (#4)', () => {
    expect(formatAgentNameplateLabel('pm-overlord', 'pm-overlord')).toBe('PM');
    expect(formatAgentNameplateLabel('core-engineer', 'core-engineer')).toBe('CORE');
    expect(formatAgentNameplateLabel('ui-engineer', 'ui-engineer')).toBe('UI');
    expect(formatAgentNameplateLabel('qa-verifier', 'qa-verifier')).toBe('QA');
    expect(formatAgentNameplateLabel('iso-artist', 'iso-artist')).toBe('ART');
    expect(formatAgentNameplateLabel('server-engineer', 'server-engineer')).toBe('SERVER');
    expect(formatAgentNameplateLabel('ops-engineer', 'ops-engineer')).toBe('OPS');
    expect(formatAgentNameplateLabel('release-engineer', 'release-engineer')).toBe('REL');
    const numberedVariantPlate = formatAgentNameplateLabel('qa-verifier-2', 'qa-verifier-2');
    expect(numberedVariantPlate).not.toMatch(/\d/);
    expect(numberedVariantPlate).toBe(resolveDisplayName('qa-verifier-2', 'qa-verifier-2').toUpperCase());

    // Custom names preserve whole readable words instead of 8-char slices
    expect(formatAgentNameplateLabel('alex-researcher', 'alex-researcher')).toBe(
      'ALEX RESEARCHER',
    );
    expect(formatAgentNameplateLabel('christopher', 'agent-chris')).toBe('CHRISTOPHER');
    expect(formatAgentNameplateLabel('very-long-pipeline-runner', 'x')).toBe(
      'VERY LONG PIPELINE',
    );
    expect(formatAgentNameplateLabel('Ada · Core', 'crew-core-ada')).toBe('ADA');

    const sim = new StudioSimulation({ walkTilesPerTick: 1 });
    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'pm-overlord',
            display_name: 'pm-overlord',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
            role: 'pm',
            harness: 'antigravity',
          },
          {
            id: 'qa-verifier',
            display_name: 'qa-verifier',
            department_id: 'qa',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
            harness: 'codex',
          },
          {
            id: 'alex-researcher',
            display_name: 'alex-researcher',
            department_id: 'art',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
            harness: 'claude',
          },
        ],
      },
    });
    sim.step(16);

    const measurePillWidthForAgent = (agentId: string): number => {
      const simSingle = new StudioSimulation({ walkTilesPerTick: 1 });
      const actor = sim.getActor(agentId)!;
      simSingle.sync({
        snapshot: {
          ...createEmptySnapshot(),
          active_agents: [
            {
              id: actor.agentId,
              display_name: actor.displayName,
              department_id: actor.departmentId,
              status: actor.status,
              current_card_id: null,
              role: actor.role,
              harness: actor.harness,
            },
          ],
        },
      });
      simSingle.step(16);
      const metrics = simSingle.getMetrics({ scale: 1 });
      const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      simSingle.render(audited.ctx, { scale: 1, hourOfDay: 13, showNameplates: true });
      audited.assertAllInBounds();
      const plateBg = audited.fillRectCalls.find(
        (c) =>
          c.fillStyle === hexWithAlpha(STUDIO_PALETTE.shell.dark, 0.88) && c.h === 7,
      );
      expect(plateBg).toBeDefined();
      return plateBg!.w;
    };

    const pmWidth = measurePillWidthForAgent('pm-overlord');
    const qaWidth = measurePillWidthForAgent('qa-verifier');
    const customWidth = measurePillWidthForAgent('alex-researcher');

    expect(sim.getActor('pm-overlord')?.displayName).toBe('Atlas');
    expect(sim.getActor('qa-verifier')?.displayName).toBe('Lin');
    expect(formatAgentNameplateLabel('Raven', 'qa-verifier')).toBe('RAVEN');
    // Crown + PM + ATLAS, and LIN without the PM prefix.
    expect(pmWidth).toBe(41);
    expect(qaWidth).toBe(15);
    expect(customWidth).toBeGreaterThan(qaWidth);
    expect(customWidth).toBe(63);

    // Multi-zoom bounds check with all 3 actors visible
    for (const scale of [1, 2, 3] as const) {
      const metrics = sim.getMetrics({ scale });
      const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      sim.render(audited.ctx, { scale, hourOfDay: 18.25, showNameplates: true });
      audited.assertAllInBounds();
      expect(audited.fillRectCalls.some((c) => c.fillStyle === '#ffd382')).toBe(true);
    }
  });

  it('spawns pre-existing working/seated actors at desks while live-added agents still walk in from the door', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 0.5 });
    const firstDesk = sim.layout.props.find((p) => p.id === 'desk-1')!;
    const secondDesk = sim.layout.props.find((p) => p.id === 'desk-2')!;
    const expectedSeatAnchor = getIsoSeatAnchor('workstation_dual', firstDesk.tileX, firstDesk.tileY)!;
    const expectedSecondApproach = resolveIsoPropApproachTile(sim.grid, secondDesk)!;

    const initialAgents: AgentIdentity[] = [
      {
        id: 'pre-working',
        display_name: 'Pre Working',
        department_id: 'core',
        seat_id: 'desk-1',
        avatar_seed: 'pre-working',
        avatar_config_json: '{}',
        status: 'working',
        current_card_id: 't_pre_1',
        latest_artifact_id: null,
        last_seen_at: '2026-12-15T00:00:00.000Z',
      },
      {
        id: 'pre-idle-seated',
        display_name: 'Pre Idle',
        department_id: 'qa',
        seat_id: 'desk-2',
        avatar_seed: 'pre-idle-seated',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-15T00:00:00.000Z',
      },
    ];

    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: initialAgents.map((a) => ({
          id: a.id,
          display_name: a.display_name,
          department_id: a.department_id,
          status: a.status,
          current_card_id: a.current_card_id,
        })),
      },
      agents: initialAgents,
    });

    const preWorker = sim.getActor('pre-working')!;
    expect(preWorker.seated).toBe(true);
    expect(preWorker.state).toBe('type');
    expect(preWorker.path).toHaveLength(0);
    expect(preWorker.tileX).toBeCloseTo(expectedSeatAnchor.tileX, 6);
    expect(preWorker.tileY).toBeCloseTo(expectedSeatAnchor.tileY, 6);

    const preIdle = sim.getActor('pre-idle-seated')!;
    expect(preIdle.seated).toBe(false);
    expect(preIdle.state).toBe('idle');
    expect(preIdle.path).toHaveLength(0);
    expect(preIdle.tileX).toBe(expectedSecondApproach.x);
    expect(preIdle.tileY).toBe(expectedSecondApproach.y);

    // Advance slightly, then add a new working agent while the studio is live
    sim.step(2);
    const lateJoiner: AgentIdentity = {
      id: 'late-joiner',
      display_name: 'Late Joiner',
      department_id: 'art',
      seat_id: 'desk-3',
      avatar_seed: 'late-joiner',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_late_1',
      latest_artifact_id: null,
      last_seen_at: '2026-12-15T00:01:00.000Z',
    };

    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [...initialAgents, lateJoiner].map((a) => ({
          id: a.id,
          display_name: a.display_name,
          department_id: a.department_id,
          status: a.status,
          current_card_id: a.current_card_id,
        })),
      },
      agents: [...initialAgents, lateJoiner],
    });

    // Pre-existing worker stays seated at desk-1 while late joiner walks in from the door
    expect(sim.getActor('pre-working')?.seated).toBe(true);
    expect(sim.getActor('pre-working')?.tileX).toBeCloseTo(expectedSeatAnchor.tileX, 6);

    const joiner = sim.getActor('late-joiner')!;
    expect(joiner.seated).toBe(false);
    expect(joiner.state).toBe('walk');
    expect(joiner.path.length).toBeGreaterThan(0);

    // Stepping enough ticks lets the late joiner reach desk-3 and sit down
    sim.step(30);
    expect(sim.getActor('late-joiner')?.seated).toBe(true);
    expect(['type', 'read']).toContain(sim.getActor('late-joiner')?.state);
  });

  it('excludes offline agents from sync and triggers doorway walkout when live agents go offline', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 0.5 });
    const makeIdentity = (
      id: string,
      status: AgentIdentity['status'],
      seatId: string | null = null,
    ): AgentIdentity => ({
      id,
      display_name: id,
      department_id: 'core',
      seat_id: seatId,
      avatar_seed: id,
      avatar_config_json: '{}',
      status,
      current_card_id: null,
      latest_artifact_id: null,
      last_seen_at: '2026-12-16T00:00:00.000Z',
    });

    // Offline identities in either agents or snapshot.active_agents are excluded before allocation
    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'offline-snap',
            display_name: 'Offline Snap',
            department_id: 'core',
            status: 'offline',
            current_card_id: null,
          },
          {
            id: 'online-worker',
            display_name: 'Online Worker',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
          },
        ],
      },
      agents: [
        makeIdentity('offline-agents', 'offline', 'desk-1'),
        makeIdentity('online-worker', 'working', null),
      ],
    });

    expect(sim.getActors().map((a) => a.agentId)).toEqual(['online-worker']);
    expect(sim.getActor('offline-snap')).toBeNull();
    expect(sim.getActor('offline-agents')).toBeNull();
    // Offline agent did not reserve desk-1, so online-worker claimed it
    expect(sim.getActor('online-worker')?.seatId).toBe('desk-1');

    // Now transition online-worker to offline via agents + snapshot
    sim.step(1);
    sim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [],
      },
      agents: [makeIdentity('online-worker', 'offline', 'desk-1')],
    });

    // Excluded immediately from crew list, prop ownership, and hit-testing
    expect(sim.getActors()).toHaveLength(0);
    expect(sim.getActorForProp('desk-1')).toBeNull();

    const departing = sim.getActor('online-worker')!;
    expect(departing.departing).toBe(true);
    expect(departing.seated).toBe(false);
    expect(departing.zOffsetPx).toBe(0);
    expect(departing.state).toBe('walk');
    expect(departing.path.length).toBeGreaterThan(0);

    const metrics = sim.getMetrics({ scale: 1 });
    const foot = gridToIso(
      (departing.tileX + 0.5) * metrics.scale,
      (departing.tileY + 0.5) * metrics.scale,
      0,
      metrics.originX,
      metrics.originY,
    );
    const hit = sim.hitTestAtPoint(foot.sx, foot.sy - Math.round(ISO_AVATAR_HEIGHT / 2), { scale: 1 });
    expect(hit?.type).not.toBe('agent');
  });

  it('ranks working/blocked/leased/active-card and pm agents above older idle agents up to maxVisibleActors', () => {
    expect(MAX_VISIBLE_STUDIO_ACTORS).toBe(18);

    const defaultCapSim = new StudioSimulation();
    const twentyTwoAgents: AgentIdentity[] = Array.from({ length: 22 }, (_, idx) => ({
      id: `agent-${String(idx).padStart(2, '0')}`,
      display_name: `Agent ${idx}`,
      department_id: 'core',
      seat_id: null,
      avatar_seed: `agent-${idx}`,
      avatar_config_json: '{}',
      status: 'idle',
      current_card_id: null,
      latest_artifact_id: null,
      last_seen_at: `2026-12-16T00:${String(idx).padStart(2, '0')}:00.000Z`,
      role: 'subagent',
    }));
    defaultCapSim.sync({
      snapshot: { ...createEmptySnapshot(), active_agents: [] },
      agents: twentyTwoAgents,
    });
    expect(defaultCapSim.getActors()).toHaveLength(MAX_VISIBLE_STUDIO_ACTORS);

    // Custom cap test verifying exact priority tiers:
    // (1) working / blocked / active lease / current_card_id (in_progress|blocked|review)
    // (2) role === 'pm'
    // (3) remaining idle sorted by last_seen_at desc (fallback id asc)
    const rankedSim = new StudioSimulation({ maxVisibleActors: 6 });
    const cards: BoardSnapshotOutput['cards'] = [
      {
        id: 'c_review',
        title: 'In review',
        column: 'review',
        priority: 'P1',
        rank: '000001',
        department: 'qa',
        repo: null,
        target_release: null,
        semver_bump: 'patch',
        version: 1,
        blocked_by: [],
        active_lease_agent_id: null,
      },
      {
        id: 'c_done',
        title: 'Already done',
        column: 'done',
        priority: 'P2',
        rank: '000002',
        department: 'core',
        repo: null,
        target_release: null,
        semver_bump: 'patch',
        version: 1,
        blocked_by: [],
        active_lease_agent_id: null,
      },
      {
        id: 'c_leased',
        title: 'Leased card',
        column: 'in_progress',
        priority: 'P0',
        rank: '000003',
        department: 'core',
        repo: null,
        target_release: null,
        semver_bump: 'patch',
        version: 1,
        blocked_by: [],
        active_lease_agent_id: 'idle-with-lease',
      },
    ];
    const activeLease: Lease = {
      id: 'lease_active_1',
      card_id: 'c_leased',
      agent_id: 'idle-with-lease',
      session_id: 'sess-lease',
      lease_token: 1,
      lease_expires_at: '2026-12-16T05:00:00.000Z',
      last_heartbeat_at: '2026-12-16T00:00:00.000Z',
      latest_artifact_id: null,
      status: 'active',
      created_at: '2026-12-16T00:00:00.000Z',
    };
    const pool: AgentIdentity[] = [
      {
        id: 'idle-oldest',
        display_name: 'Oldest Idle',
        department_id: 'art',
        seat_id: null,
        avatar_seed: 'idle-oldest',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T01:00:00.000Z',
        role: 'subagent',
      },
      {
        id: 'idle-with-done-card',
        display_name: 'Idle Done Card',
        department_id: 'art',
        seat_id: null,
        avatar_seed: 'idle-with-done-card',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: 'c_done',
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T02:00:00.000Z',
        role: 'subagent',
      },
      {
        id: 'idle-newest',
        display_name: 'Newest Idle',
        department_id: 'sound',
        seat_id: null,
        avatar_seed: 'idle-newest',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T09:00:00.000Z',
        role: 'subagent',
      },
      {
        id: 'pm-idle',
        display_name: 'Idle PM',
        department_id: 'release',
        seat_id: null,
        avatar_seed: 'pm-idle',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T00:30:00.000Z',
        role: 'pm',
      },
      {
        id: 'worker-sub',
        display_name: 'Working Sub',
        department_id: 'core',
        seat_id: null,
        avatar_seed: 'worker-sub',
        avatar_config_json: '{}',
        status: 'working',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T00:10:00.000Z',
        role: 'subagent',
      },
      {
        id: 'blocked-sub',
        display_name: 'Blocked Sub',
        department_id: 'qa',
        seat_id: null,
        avatar_seed: 'blocked-sub',
        avatar_config_json: '{}',
        status: 'blocked',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T00:15:00.000Z',
        role: 'subagent',
      },
      {
        id: 'idle-with-review-card',
        display_name: 'Review Sub',
        department_id: 'qa',
        seat_id: null,
        avatar_seed: 'idle-with-review-card',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: 'c_review',
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T00:05:00.000Z',
        role: 'subagent',
      },
      {
        id: 'idle-with-lease',
        display_name: 'Leased Sub',
        department_id: 'core',
        seat_id: null,
        avatar_seed: 'idle-with-lease',
        avatar_config_json: '{}',
        status: 'idle',
        current_card_id: null,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T00:01:00.000Z',
        role: 'subagent',
      },
    ];

    rankedSim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        cards,
      },
      agents: pool,
      leases: [activeLease],
    });

    const visibleIds = new Set(rankedSim.getActors().map((a) => a.agentId));
    expect(visibleIds.size).toBe(6);
    expect(visibleIds.has('worker-sub')).toBe(true);
    expect(visibleIds.has('blocked-sub')).toBe(true);
    expect(visibleIds.has('idle-with-review-card')).toBe(true);
    expect(visibleIds.has('idle-with-lease')).toBe(true);
    expect(visibleIds.has('pm-idle')).toBe(true);
    expect(visibleIds.has('idle-newest')).toBe(true);
    expect(visibleIds.has('idle-oldest')).toBe(false);
    expect(visibleIds.has('idle-with-done-card')).toBe(false);

    // Zero cap safely produces empty roster
    const zeroSim = new StudioSimulation({ maxVisibleActors: 0 });
    zeroSim.sync({ snapshot: createEmptySnapshot(), agents: pool });
    expect(zeroSim.getActors()).toHaveLength(0);
  });

  it('walks departing actors toward the doorway with alpha fade and despawns within bounded 60 ticks', () => {
    // Slow default stroll speed (~0.08 tiles/tick) exercises the 60-tick bounded fallback
    const slowSim = new StudioSimulation();
    const worker: AgentIdentity = {
      id: 'walkout-slow',
      display_name: 'Slow Walker',
      department_id: 'core',
      seat_id: 'desk-1',
      avatar_seed: 'walkout-slow',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_slow',
      latest_artifact_id: null,
      last_seen_at: '2026-12-16T00:00:00.000Z',
    };

    slowSim.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: worker.id,
            display_name: worker.display_name,
            department_id: worker.department_id,
            status: worker.status,
            current_card_id: worker.current_card_id,
          },
        ],
      },
      agents: [worker],
    });
    expect(slowSim.getActor('walkout-slow')?.seated).toBe(true);

    // Trigger departure
    slowSim.sync({
      snapshot: createEmptySnapshot(),
      agents: [{ ...worker, status: 'offline', current_card_id: null }],
    });

    const atStart = slowSim.getActor('walkout-slow')!;
    expect(atStart.departing).toBe(true);
    expect(atStart.path.length).toBeGreaterThan(4);
    const doorGoal = atStart.path[atStart.path.length - 1]!;
    const startDist = Math.hypot(doorGoal.x - atStart.tileX, doorGoal.y - atStart.tileY);

    // Repeated syncs while departing must not reset departure countdown
    slowSim.step(20);
    slowSim.sync({
      snapshot: createEmptySnapshot(),
      agents: [{ ...worker, status: 'offline', current_card_id: null }],
    });

    const midWalk = slowSim.getActor('walkout-slow')!;
    expect(midWalk.departing).toBe(true);
    expect(midWalk.state).toBe('walk');
    const midDist = Math.hypot(doorGoal.x - midWalk.tileX, doorGoal.y - midWalk.tileY);
    expect(midDist).toBeLessThan(startDist);

    // Advance into fade window (departTicksRemaining < 15) and verify reduced globalAlpha during render
    slowSim.step(30); // total 50 ticks -> 10 remaining
    expect(slowSim.getActor('walkout-slow')).not.toBeNull();
    const metrics = slowSim.getMetrics({ scale: 1 });
    const audited = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    const observedAlphas: number[] = [];
    const alphaSpyCtx: IsoCanvasContext = Object.create(audited.ctx);
    alphaSpyCtx.fillRect = (x, y, w, h) => {
      observedAlphas.push(alphaSpyCtx.globalAlpha ?? 1);
      audited.ctx.fillRect(x, y, w, h);
    };
    slowSim.render(alphaSpyCtx, { scale: 1, hourOfDay: 13, showNameplates: true });
    audited.assertAllInBounds();
    expect(observedAlphas.some((alpha) => alpha > 0 && alpha < 0.9)).toBe(true);
    expect(alphaSpyCtx.globalAlpha).toBe(1);

    // Complete remaining ticks <= 60 total -> despawned
    slowSim.step(10);
    expect(slowSim.getActor('walkout-slow')).toBeNull();

    // Fast walk speed despawns immediately upon reaching the doorway before 60 ticks
    const fastSim = new StudioSimulation({ walkTilesPerTick: 1 });
    fastSim.sync({
      snapshot: createEmptySnapshot(),
      agents: [worker],
    });
    fastSim.sync({
      snapshot: createEmptySnapshot(),
      agents: [{ ...worker, status: 'offline', current_card_id: null }],
    });
    const fastStart = fastSim.getActor('walkout-slow')!;
    const stepsToDoor = fastStart.path.length;
    expect(stepsToDoor).toBeLessThan(60);
    fastSim.step(stepsToDoor - 1);
    expect(fastSim.getActor('walkout-slow')?.departing).toBe(true);
    fastSim.step(1);
    expect(fastSim.getActor('walkout-slow')).toBeNull();
  });

  it('cancels departure smoothly when a departing agent returns to activeIds', () => {
    const sim = new StudioSimulation({ walkTilesPerTick: 0.5 });
    const returningAgent: AgentIdentity = {
      id: 'boomerang-dev',
      display_name: 'Boomerang Dev',
      department_id: 'core',
      seat_id: 'desk-2',
      avatar_seed: 'boomerang-dev',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_boom',
      latest_artifact_id: null,
      last_seen_at: '2026-12-16T00:00:00.000Z',
    };

    sim.sync({ snapshot: createEmptySnapshot(), agents: [returningAgent] });
    expect(sim.getActor('boomerang-dev')?.seated).toBe(true);

    // Go offline and walk partway toward the doorway
    sim.sync({
      snapshot: createEmptySnapshot(),
      agents: [{ ...returningAgent, status: 'offline', current_card_id: null }],
    });
    sim.step(4);
    const midDeparture = sim.getActor('boomerang-dev')!;
    expect(midDeparture.departing).toBe(true);
    expect(sim.getActors()).toHaveLength(0);

    // Return online before despawning
    sim.sync({ snapshot: createEmptySnapshot(), agents: [returningAgent] });
    const resumed = sim.getActor('boomerang-dev')!;
    expect(resumed.departing).toBe(false);
    expect(sim.getActors().map((a) => a.agentId)).toEqual(['boomerang-dev']);
    expect(resumed.state).toBe('walk');

    // Walks back to desk-2 and sits down cleanly (never despawns at 60 ticks)
    sim.step(60);
    const settled = sim.getActor('boomerang-dev')!;
    expect(settled).not.toBeNull();
    expect(settled.departing).toBe(false);
    expect(settled.seated).toBe(true);
    expect(['type', 'read']).toContain(settled.state);
  });
});
