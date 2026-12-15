import type { AgentIdentity, BoardSnapshotOutput } from '@bureauhaus/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_REMOUNT_CATCHUP_TICKS,
  STUDIO_TICK_MS,
  attachStudioSimulation,
  computeRemountCatchUpTicks,
  detachStudioSimulation,
  getOrCreateStudioSimulation,
  getStudioViewState,
  resetStudioSimulationRegistry,
  resolveStudioSimulationKey,
  resolveStudioViewKey,
  setStudioViewState,
} from './simulation-registry.js';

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

describe('studio simulation registry', () => {
  beforeEach(() => {
    resetStudioSimulationRegistry();
  });

  it('returns the same StudioSimulation instance across remounts for the same project key and preserves actor positions', () => {
    const first = attachStudioSimulation('proj-alpha', { nowMs: 1_000 });
    expect(first.catchUpTicks).toBe(0);

    const worker: AgentIdentity = {
      id: 'worker-1',
      display_name: 'Ada',
      department_id: 'core',
      seat_id: 'desk-1',
      avatar_seed: 'ada',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_100',
      latest_artifact_id: null,
      last_seen_at: '2026-12-15T00:00:00.000Z',
    };
    const idle: AgentIdentity = {
      id: 'idle-1',
      display_name: 'Kai',
      department_id: 'sound',
      seat_id: null,
      avatar_seed: 'kai',
      avatar_config_json: '{}',
      status: 'idle',
      current_card_id: null,
      latest_artifact_id: null,
      last_seen_at: '2026-12-15T00:00:00.000Z',
    };

    first.simulation.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [worker, idle].map((a) => ({
          id: a.id,
          display_name: a.display_name,
          department_id: a.department_id,
          status: a.status,
          current_card_id: a.current_card_id,
        })),
      },
      agents: [worker, idle],
    });
    first.simulation.step(12);

    const beforeUnmountWorker = first.simulation.getActor('worker-1')!;
    const beforeUnmountIdle = first.simulation.getActor('idle-1')!;
    expect(beforeUnmountWorker.seated).toBe(true);
    expect(beforeUnmountIdle.state).toBe('walk');

    detachStudioSimulation('proj-alpha', { nowMs: 2_000 });

    // Immediate remount (< 1 tick elapsed): same instance, zero catch-up, unchanged actor positions
    const second = attachStudioSimulation('proj-alpha', { nowMs: 2_010 });
    expect(second.simulation).toBe(first.simulation);
    expect(second.catchUpTicks).toBe(0);

    second.simulation.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [worker, idle].map((a) => ({
          id: a.id,
          display_name: a.display_name,
          department_id: a.department_id,
          status: a.status,
          current_card_id: a.current_card_id,
        })),
      },
      agents: [worker, idle],
    });

    const afterRemountWorker = second.simulation.getActor('worker-1')!;
    const afterRemountIdle = second.simulation.getActor('idle-1')!;
    expect(afterRemountWorker.tileX).toBe(beforeUnmountWorker.tileX);
    expect(afterRemountWorker.tileY).toBe(beforeUnmountWorker.tileY);
    expect(afterRemountWorker.seated).toBe(true);
    expect(afterRemountIdle.tileX).toBe(beforeUnmountIdle.tileX);
    expect(afterRemountIdle.tileY).toBe(beforeUnmountIdle.tileY);
    expect(afterRemountIdle.state).toBe(beforeUnmountIdle.state);
  });

  it('caps remount catch-up ticks to at most 1 second worth and skips catch-up when paused', () => {
    expect(computeRemountCatchUpTicks(null, 10_000)).toBe(0);
    expect(computeRemountCatchUpTicks(10_000, 10_020)).toBe(0);
    expect(computeRemountCatchUpTicks(10_000, 10_000 + STUDIO_TICK_MS * 5)).toBe(5);
    expect(computeRemountCatchUpTicks(10_000, 10_000 + 300_000)).toBe(
      MAX_REMOUNT_CATCHUP_TICKS,
    );
    expect(computeRemountCatchUpTicks(10_000, 10_000 + 300_000, true)).toBe(0);

    const mounted = attachStudioSimulation('proj-catchup', { nowMs: 1_000 });
    mounted.simulation.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'walker',
            display_name: 'Walker',
            department_id: 'core',
            status: 'idle',
            current_card_id: null,
          },
        ],
      },
    });
    expect(mounted.simulation.getTick()).toBe(0);
    detachStudioSimulation('proj-catchup', { nowMs: 1_000 });

    // Return 10 minutes later: ticks advance by at most MAX_REMOUNT_CATCHUP_TICKS (25 = 1s)
    const remounted = attachStudioSimulation('proj-catchup', { nowMs: 601_000 });
    expect(remounted.catchUpTicks).toBe(MAX_REMOUNT_CATCHUP_TICKS);
    expect(remounted.simulation.getTick()).toBe(MAX_REMOUNT_CATCHUP_TICKS);
  });

  it('isolates different project keys and separates demo/preview simulation keys', () => {
    expect(resolveStudioSimulationKey(undefined)).toBe('default');
    expect(resolveStudioSimulationKey(null)).toBe('default');
    expect(resolveStudioSimulationKey('proj-a')).toBe('proj-a');
    expect(resolveStudioSimulationKey('proj-a', { showDemoCrew: true })).toBe('proj-a::demo');
    expect(resolveStudioSimulationKey('proj-a', { isPreviewMode: true })).toBe('proj-a::preview');
    expect(
      resolveStudioSimulationKey('proj-a', { isPreviewMode: true, showDemoCrew: true }),
    ).toBe('proj-a::preview::demo');

    const defaultNull = getOrCreateStudioSimulation(null);
    const defaultUndef = getOrCreateStudioSimulation(undefined);
    const defaultNamed = getOrCreateStudioSimulation('default');
    expect(defaultNull).toBe(defaultUndef);
    expect(defaultNull).toBe(defaultNamed);

    const projA = getOrCreateStudioSimulation('proj-a');
    const projB = getOrCreateStudioSimulation('proj-b');
    const projADemo = getOrCreateStudioSimulation('proj-a', { showDemoCrew: true });
    const projAPreview = getOrCreateStudioSimulation('proj-a', { isPreviewMode: true });

    expect(projA).not.toBe(projB);
    expect(projA).not.toBe(projADemo);
    expect(projA).not.toBe(projAPreview);
    expect(projADemo.getShowDemoCrew()).toBe(true);
    expect(projA.getShowDemoCrew()).toBe(false);

    projA.sync({
      snapshot: {
        ...createEmptySnapshot(),
        active_agents: [
          {
            id: 'only-in-a',
            display_name: 'Only A',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
          },
        ],
      },
    });
    expect(projA.getActors()).toHaveLength(1);
    expect(projB.getActors()).toHaveLength(0);
    expect(projADemo.getActors()).toHaveLength(0);
  });

  it('stores and isolates per-project studio view preferences across remounts', () => {
    const viewA = resolveStudioViewKey('proj-a');
    const viewB = resolveStudioViewKey('proj-b');

    expect(getStudioViewState(viewA)).toBeNull();
    setStudioViewState(viewA, {
      zoomMode: 'manual',
      manualZoom: 2,
      panOffset: { x: 48, y: -24 },
      lightingMode: 'manual',
      manualHour: 8.5,
      showDemoCrew: true,
      userPaused: true,
      pinnedTarget: { type: 'agent', agentId: 'worker-1' },
    });

    expect(getStudioViewState(viewA)).toEqual({
      zoomMode: 'manual',
      manualZoom: 2,
      panOffset: { x: 48, y: -24 },
      lightingMode: 'manual',
      manualHour: 8.5,
      showDemoCrew: true,
      userPaused: true,
      pinnedTarget: { type: 'agent', agentId: 'worker-1' },
    });
    expect(getStudioViewState(viewB)).toBeNull();
  });
});
