import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { PixelStudio } from './PixelStudio.js';
import {
  attachStudioSimulation,
  detachStudioSimulation,
  getStudioSimulation,
  resetStudioSimulationRegistry,
  resolveStudioViewKey,
  setStudioViewState,
} from '../studio/simulation-registry.js';

describe('PixelStudio lighting clock default & persistent view state', () => {
  beforeEach(() => {
    resetStudioSimulationRegistry();
  });

  it('defaults to Live Clock when initialHour is omitted and renders local HUD time', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const markup = renderToStaticMarkup(createElement(PixelStudio, { nowMs }));

    expect(markup).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );
    expect(markup).toContain('>09:30<');
  });

  it('starts in manual mode with Live Clock inactive when initialHour is provided', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const markup = renderToStaticMarkup(
      createElement(PixelStudio, { nowMs, initialHour: 17.5 }),
    );

    expect(markup).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );
    expect(markup).toContain('>17:30<');
    expect(markup).not.toContain('>09:30<');
  });

  it('restores zoom, pan, time-of-day, and demo crew state per project on remount', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const projAViewKey = resolveStudioViewKey('proj-a');
    setStudioViewState(projAViewKey, {
      zoomMode: 'manual',
      manualZoom: 2,
      panOffset: { x: 32, y: -16 },
      lightingMode: 'manual',
      manualHour: 8.5,
      showDemoCrew: true,
      userPaused: null,
      pinnedTarget: null,
    });

    const remountedA = renderToStaticMarkup(
      createElement(PixelStudio, { projectId: 'proj-a', nowMs }),
    );
    expect(remountedA).toContain('200%');
    expect(remountedA).toContain('translate3d(32px, -16px, 0)');
    expect(remountedA).toContain('>08:30<');
    expect(remountedA).toContain('data-demo-crew="true"');
    expect(remountedA).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );

    // A separate project keeps default state isolated from proj-a
    const mountedB = renderToStaticMarkup(
      createElement(PixelStudio, { projectId: 'proj-b', nowMs }),
    );
    expect(mountedB).toContain('>09:30<');
    expect(mountedB).toContain('translate3d(0px, 0px, 0)');
    expect(mountedB).toContain('data-demo-crew="false"');
    expect(mountedB).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );
  });

  it('does not reset live registry actors during initial render on remount and renders crew role subtitles', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const first = attachStudioSimulation('proj-live', { nowMs: 1_000 });
    first.simulation.sync({
      snapshot: {
        counts: {
          backlog: 0,
          ready: 0,
          in_progress: 1,
          review: 0,
          blocked: 0,
          done: 0,
          archived: 0,
        },
        cards: [],
        ready_count: 0,
        active_agents: [
          {
            id: 'core-engineer',
            display_name: 'core-engineer',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
            role: 'subagent',
          },
          {
            id: 'idle-walker',
            display_name: 'idle-walker',
            department_id: 'sound',
            status: 'idle',
            current_card_id: null,
            role: 'subagent',
          },
        ],
        latest_event_seq: 0,
        truncated: false,
      },
    });
    first.simulation.step(12);
    const walkerBefore = first.simulation.getActor('idle-walker')!;
    detachStudioSimulation('proj-live', { nowMs: 2_000 });

    const remountMarkup = renderToStaticMarkup(
      createElement(PixelStudio, { projectId: 'proj-live', nowMs }),
    );
    const simAfter = getStudioSimulation('proj-live')!;
    const walkerAfter = simAfter.getActor('idle-walker')!;

    expect(simAfter).toBe(first.simulation);
    expect(simAfter.getActors()).toHaveLength(2);
    expect(simAfter.getTick()).toBe(12);
    expect(walkerAfter.tileX).toBe(walkerBefore.tileX);
    expect(walkerAfter.tileY).toBe(walkerBefore.tileY);
    expect(remountMarkup).toContain('Ada · Core Engineer');
  });
});
