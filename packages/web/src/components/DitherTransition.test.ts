import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DITHER_CELL_SIZE,
  DEFAULT_DITHER_DURATION_MS,
  DEFAULT_MAX_CONCURRENT_WAVES,
  DEFAULT_STAGGER_MS,
  DEPARTMENT_DITHER_PALETTES,
  DITHER_MIDPOINT_FLIP,
  DITHER_PATTERNS,
  DITHER_TRIGGERS,
  DitherQueueScheduler,
  FRINGE_MID_CYAN,
  FRINGE_MID_RED,
  FRINGE_PEAK_CYAN,
  FRINGE_PEAK_RED,
  MAX_DITHER_DPR,
  clampDitherDpr,
  computeWaveFrontSample,
  detectTransitionCelebrationKeys,
  getThreshold,
  isDitherTrigger,
  renderDitherFrame,
  resolveDitherPalette,
  resolveDitherTransitionAction,
  shouldReduceMotion,
  type Dither2DContext,
} from './dither-engine.js';
import { DitherTransition } from './DitherTransition.js';

interface RecordedFillCall {
  fillStyle: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function createMockCanvasContext(): {
  ctx: Dither2DContext;
  clears: Array<{ x: number; y: number; w: number; h: number }>;
  fills: RecordedFillCall[];
} {
  const clears: Array<{ x: number; y: number; w: number; h: number }> = [];
  const fills: RecordedFillCall[] = [];
  let currentStyle = '';

  const ctx: Dither2DContext = {
    get fillStyle() {
      return currentStyle;
    },
    set fillStyle(value: string | CanvasGradient | CanvasPattern) {
      currentStyle = typeof value === 'string' ? value : '[object]';
    },
    clearRect(x, y, w, h) {
      clears.push({ x, y, w, h });
    },
    fillRect(x, y, w, h) {
      fills.push({ fillStyle: currentStyle, x, y, w, h });
    },
  };

  return { ctx, clears, fills };
}

describe('dither-engine thresholds and patterns', () => {
  it('keeps all 4 patterns strictly within [0, 1) across grid and edge inputs', () => {
    for (const pattern of DITHER_PATTERNS) {
      for (let y = -4; y < 20; y += 1) {
        for (let x = -4; x < 20; x += 1) {
          const threshold = getThreshold(pattern, x, y, 16, 12);
          expect(Number.isFinite(threshold)).toBe(true);
          expect(threshold).toBeGreaterThanOrEqual(0);
          expect(threshold).toBeLessThan(1);
        }
      }

      const degenerate = getThreshold(pattern, 0, 0, 0, -3);
      expect(Number.isFinite(degenerate)).toBe(true);
      expect(degenerate).toBeGreaterThanOrEqual(0);
      expect(degenerate).toBeLessThan(1);
    }
  });

  it('produces uniform 16-level bayer4 and 64-level recursive bayer8 distributions', () => {
    const bayer4Values = new Set<number>();
    let bayer4Sum = 0;
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        const value = getThreshold('bayer4', x, y, 4, 4);
        bayer4Values.add(value);
        bayer4Sum += value;
      }
    }
    expect(bayer4Values.size).toBe(16);
    expect(bayer4Sum / 16).toBeCloseTo(0.5, 6);
    expect(getThreshold('bayer4', 5, 6, 16, 16)).toBe(
      getThreshold('bayer4', 1, 2, 16, 16),
    );

    const bayer8Values = new Set<number>();
    let bayer8Sum = 0;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const value = getThreshold('bayer8', x, y, 8, 8);
        bayer8Values.add(value);
        bayer8Sum += value;
      }
    }
    expect(bayer8Values.size).toBe(64);
    expect(bayer8Sum / 64).toBeCloseTo(0.5, 6);

    // Verify recursive Bayer quadrant ordering at (0,0) offsets across 4 quadrants
    const topLeft = getThreshold('bayer8', 0, 0, 8, 8);
    const bottomRight = getThreshold('bayer8', 4, 4, 8, 8);
    const topRight = getThreshold('bayer8', 4, 0, 8, 8);
    const bottomLeft = getThreshold('bayer8', 0, 4, 8, 8);
    expect(topLeft).toBeLessThan(bottomRight);
    expect(bottomRight).toBeLessThan(topRight);
    expect(topRight).toBeLessThan(bottomLeft);
  });

  it('produces clustered halftone dot order and distributed concentric rings', () => {
    const halftoneValues = new Set<number>();
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        halftoneValues.add(getThreshold('halftone', x, y, 4, 4));
      }
    }
    expect(halftoneValues.size).toBe(16);
    // Dot core (1, 1) activates before outer corner (0, 0)
    expect(getThreshold('halftone', 1, 1, 4, 4)).toBeLessThan(
      getThreshold('halftone', 0, 0, 4, 4),
    );

    const quartiles = [0, 0, 0, 0];
    const width = 32;
    const height = 24;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = getThreshold('rings', x, y, width, height);
        const bucket = Math.min(3, Math.floor(value * 4));
        quartiles[bucket] = (quartiles[bucket] ?? 0) + 1;
      }
    }
    for (const count of quartiles) {
      expect(count).toBeGreaterThan(0);
    }
  });
});

describe('dither-engine palettes and trigger budget', () => {
  it('enforces the 3-sacred-moments trigger budget', () => {
    expect(DITHER_TRIGGERS).toEqual([
      'card_done',
      'decision_approved',
      'release_shipped',
    ]);
    expect(isDitherTrigger('card_done')).toBe(true);
    expect(isDitherTrigger('decision_approved')).toBe(true);
    expect(isDitherTrigger('release_shipped')).toBe(true);
    expect(isDitherTrigger('card_claimed')).toBe(false);
    expect(isDitherTrigger('blocked')).toBe(false);
    expect(isDitherTrigger(null)).toBe(false);
  });

  it('maps department palettes and trigger fallbacks cleanly', () => {
    expect(DEPARTMENT_DITHER_PALETTES.core[0]).toBe('#2bb3a3');
    expect(DEPARTMENT_DITHER_PALETTES.qa[0]).toBe('#e0a63e');
    expect(DEPARTMENT_DITHER_PALETTES.art[0]).toBe('#e07a63');
    expect(DEPARTMENT_DITHER_PALETTES.sound[0]).toBe('#a394e8');
    expect(DEPARTMENT_DITHER_PALETTES.release[0]).toBe('#6fa8dc');

    expect(resolveDitherPalette(' QA ')).toEqual(DEPARTMENT_DITHER_PALETTES.qa);
    expect(resolveDitherPalette('#a394e8')).toEqual(
      DEPARTMENT_DITHER_PALETTES.sound,
    );
    expect(resolveDitherPalette(undefined, 'decision_approved')).toEqual(
      DEPARTMENT_DITHER_PALETTES.qa,
    );
    expect(resolveDitherPalette(undefined, 'release_shipped')).toEqual(
      DEPARTMENT_DITHER_PALETTES.release,
    );
    expect(resolveDitherPalette(undefined, 'card_done')).toEqual(
      DEPARTMENT_DITHER_PALETTES.core,
    );
    expect(resolveDitherPalette('#4cc07a')).toHaveLength(3);
  });
});

describe('computeWaveFrontSample and renderDitherFrame', () => {
  it('keeps progress = 0 inactive, sweeps peak at progress = 0.45 midpoint, and clears at progress = 1.0', () => {
    const widthCells = 24;
    const heightCells = 18;

    const sampleGrid = (progress: number) => {
      let activeCount = 0;
      let peakBandCount = 0;
      let maxDensity = 0;

      for (let cellY = 0; cellY < heightCells; cellY += 1) {
        const ny = (cellY + 0.5) / heightCells;
        for (let cellX = 0; cellX < widthCells; cellX += 1) {
          const nx = (cellX + 0.5) / widthCells;
          const sample = computeWaveFrontSample(
            nx,
            ny,
            progress,
            cellX,
            cellY,
            widthCells,
            heightCells,
            'bayer4',
          );
          if (sample.active) {
            activeCount += 1;
            expect(sample.scale).toBeGreaterThanOrEqual(0.45);
            expect(sample.scale).toBeLessThanOrEqual(1);
          } else {
            expect(sample.scale).toBe(0);
          }
          if (sample.band === 2 && sample.active) {
            peakBandCount += 1;
          }
          if (sample.density > maxDensity) {
            maxDensity = sample.density;
          }
        }
      }

      return { activeCount, peakBandCount, maxDensity };
    };

    const atStart = sampleGrid(0);
    expect(atStart.activeCount).toBe(0);
    expect(atStart.maxDensity).toBe(0);

    const atMidpoint = sampleGrid(DITHER_MIDPOINT_FLIP);
    expect(atMidpoint.activeCount).toBeGreaterThan(20);
    expect(atMidpoint.peakBandCount).toBeGreaterThan(0);
    expect(atMidpoint.maxDensity).toBeGreaterThan(0.8);

    const atEnd = sampleGrid(1.0);
    expect(atEnd.activeCount).toBe(0);
    expect(atEnd.maxDensity).toBe(0);
  });

  it('progresses diagonally from top-left toward bottom-right across the wave', () => {
    const earlyTopLeft = computeWaveFrontSample(
      0.08,
      0.08,
      0.22,
      1,
      1,
      20,
      20,
      'bayer4',
    );
    const earlyBottomRight = computeWaveFrontSample(
      0.92,
      0.92,
      0.22,
      18,
      18,
      20,
      20,
      'bayer4',
    );
    expect(earlyTopLeft.density).toBeGreaterThan(earlyBottomRight.density);

    const lateTopLeft = computeWaveFrontSample(
      0.08,
      0.08,
      0.78,
      1,
      1,
      20,
      20,
      'bayer4',
    );
    const lateBottomRight = computeWaveFrontSample(
      0.92,
      0.92,
      0.78,
      18,
      18,
      20,
      20,
      'bayer4',
    );
    expect(lateBottomRight.density).toBeGreaterThan(lateTopLeft.density);
  });

  it('sweeps phosphor crest plus trailing decay wake with phase-modulated shimmer and integer blocks', () => {
    const widthCells = 28;
    const heightCells = 20;

    // Sample trailing wake behind the crest across two close frames to verify shimmer modulation
    const wakeSamplesP1: number[] = [];
    const wakeSamplesP2: number[] = [];
    for (let cellY = 2; cellY < 10; cellY += 1) {
      const ny = (cellY + 0.5) / heightCells;
      for (let cellX = 2; cellX < 10; cellX += 1) {
        const nx = (cellX + 0.5) / widthCells;
        const s1 = computeWaveFrontSample(
          nx,
          ny,
          0.52,
          cellX,
          cellY,
          widthCells,
          heightCells,
          'bayer4',
        );
        const s2 = computeWaveFrontSample(
          nx,
          ny,
          0.58,
          cellX,
          cellY,
          widthCells,
          heightCells,
          'bayer4',
        );
        wakeSamplesP1.push(s1.density);
        wakeSamplesP2.push(s2.density);
      }
    }

    expect(wakeSamplesP1.some((d) => d > 0)).toBe(true);
    expect(wakeSamplesP1).not.toEqual(wakeSamplesP2);

    // Ensure all rendered rectangles use integer-snapped coordinates and include crest glints
    const frameMock = createMockCanvasContext();
    renderDitherFrame(frameMock.ctx, 210, 140, 0.45, {
      department: 'core',
      pattern: 'bayer4',
      fringe: false,
    });
    expect(frameMock.fills.length).toBeGreaterThan(20);
    for (const fill of frameMock.fills) {
      expect(Number.isInteger(fill.x)).toBe(true);
      expect(Number.isInteger(fill.y)).toBe(true);
      expect(Number.isInteger(fill.w)).toBe(true);
      expect(Number.isInteger(fill.h)).toBe(true);
    }
    const crossGlintArms = frameMock.fills.filter(
      (f) =>
        f.fillStyle === DEPARTMENT_DITHER_PALETTES.core[2] &&
        ((f.h === 1 && f.w >= 3) || (f.w === 1 && f.h >= 3)),
    );
    expect(crossGlintArms.length).toBeGreaterThan(0);
  });

  it('renders punchy coral-red and electric-cyan RGB fringes on band 2 and band 1 cells only when fringe is enabled', () => {
    const startMock = createMockCanvasContext();
    renderDitherFrame(startMock.ctx, 210, 140, 0, { department: 'core' });
    expect(startMock.clears).toEqual([{ x: 0, y: 0, w: 210, h: 140 }]);
    expect(startMock.fills).toHaveLength(0);

    const endMock = createMockCanvasContext();
    renderDitherFrame(endMock.ctx, 210, 140, 1, { department: 'core' });
    expect(endMock.clears).toEqual([{ x: 0, y: 0, w: 210, h: 140 }]);
    expect(endMock.fills).toHaveLength(0);

    const fringeOnMock = createMockCanvasContext();
    renderDitherFrame(fringeOnMock.ctx, 210, 140, 0.45, {
      department: 'qa',
      pattern: 'bayer4',
      fringe: true,
    });
    const peakRedFringes = fringeOnMock.fills.filter(
      (f) => f.fillStyle === FRINGE_PEAK_RED,
    );
    const peakCyanFringes = fringeOnMock.fills.filter(
      (f) => f.fillStyle === FRINGE_PEAK_CYAN,
    );
    const midRedFringes = fringeOnMock.fills.filter(
      (f) => f.fillStyle === FRINGE_MID_RED,
    );
    const midCyanFringes = fringeOnMock.fills.filter(
      (f) => f.fillStyle === FRINGE_MID_CYAN,
    );
    expect(peakRedFringes.length).toBeGreaterThan(0);
    expect(peakCyanFringes.length).toBe(peakRedFringes.length);
    expect(midRedFringes.length).toBeGreaterThan(0);
    expect(midCyanFringes.length).toBe(midRedFringes.length);

    // Peak red fringe sits left of matching cyan fringe and uses integer coordinates
    expect(peakRedFringes[0]!.x).toBeLessThan(peakCyanFringes[0]!.x);
    expect(Number.isInteger(peakRedFringes[0]!.x)).toBe(true);
    expect(Number.isInteger(peakCyanFringes[0]!.x)).toBe(true);

    const fringeOffMock = createMockCanvasContext();
    renderDitherFrame(fringeOffMock.ctx, 210, 140, 0.45, {
      department: 'qa',
      pattern: 'bayer4',
      fringe: false,
    });
    expect(
      fringeOffMock.fills.some((f) => f.fillStyle.startsWith('rgba(')),
    ).toBe(false);
    expect(fringeOffMock.fills.length).toBeGreaterThan(0);
    expect(
      fringeOffMock.fills.every((f) =>
        DEPARTMENT_DITHER_PALETTES.qa.includes(f.fillStyle),
      ),
    ).toBe(true);

    // Peak crest cells shift +/-1px horizontally on alternating scanline rows when fringe is enabled
    const peakBlocksOn = fringeOnMock.fills.filter(
      (f) => f.fillStyle === DEPARTMENT_DITHER_PALETTES.qa[2] && f.w > 1 && f.h > 1,
    );
    const peakBlocksOff = fringeOffMock.fills.filter(
      (f) => f.fillStyle === DEPARTMENT_DITHER_PALETTES.qa[2] && f.w > 1 && f.h > 1,
    );
    expect(peakBlocksOn).toHaveLength(peakBlocksOff.length);
    const rowShifts = peakBlocksOn.map((onCell, idx) => {
      const offCell = peakBlocksOff[idx]!;
      const cellY = Math.floor(offCell.y / DEFAULT_DITHER_CELL_SIZE);
      return {
        expectedShift: cellY % 2 === 0 ? -1 : 1,
        actualShift: onCell.x - offCell.x,
      };
    });
    expect(rowShifts.some((s) => s.expectedShift === -1)).toBe(true);
    expect(rowShifts.some((s) => s.expectedShift === 1)).toBe(true);
    expect(rowShifts.every((s) => s.actualShift === s.expectedShift)).toBe(true);
  });
});

describe('DitherQueueScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces maxConcurrent = 3 and staggers queued cards by staggerMs = 180', () => {
    const scheduler = new DitherQueueScheduler();
    expect(scheduler.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT_WAVES);
    expect(scheduler.staggerMs).toBe(DEFAULT_STAGGER_MS);

    const startedAt: Array<{ id: number; time: number }> = [];
    const releases = new Map<number, () => void>();

    for (let id = 1; id <= 6; id += 1) {
      scheduler.enqueue((release) => {
        startedAt.push({ id, time: Date.now() });
        releases.set(id, release);
      });
    }

    expect(startedAt).toEqual([{ id: 1, time: 0 }]);
    expect(scheduler.activeCount).toBe(1);
    expect(scheduler.queuedCount).toBe(5);

    vi.advanceTimersByTime(180);
    expect(startedAt).toEqual([
      { id: 1, time: 0 },
      { id: 2, time: 180 },
    ]);
    expect(scheduler.activeCount).toBe(2);
    expect(scheduler.queuedCount).toBe(4);

    vi.advanceTimersByTime(180);
    expect(startedAt).toEqual([
      { id: 1, time: 0 },
      { id: 2, time: 180 },
      { id: 3, time: 360 },
    ]);
    expect(scheduler.activeCount).toBe(3);
    expect(scheduler.queuedCount).toBe(3);

    // Advancing time without releasing active slots never breaches maxConcurrent = 3
    vi.advanceTimersByTime(400);
    expect(scheduler.activeCount).toBe(3);
    expect(scheduler.queuedCount).toBe(3);
    expect(startedAt).toHaveLength(3);

    // Completing wave 1 at t = 900 immediately admits wave 4
    releases.get(1)?.();
    expect(startedAt[3]).toEqual({ id: 4, time: 760 });
    expect(scheduler.activeCount).toBe(3);
    expect(scheduler.queuedCount).toBe(2);

    // Releasing wave 2 immediately should still obey 180ms stagger after wave 4
    releases.get(2)?.();
    expect(scheduler.activeCount).toBe(2);
    expect(scheduler.queuedCount).toBe(2);
    vi.advanceTimersByTime(179);
    expect(startedAt).toHaveLength(4);
    vi.advanceTimersByTime(1);
    expect(startedAt[4]).toEqual({ id: 5, time: 940 });

    releases.get(3)?.();
    vi.advanceTimersByTime(180);
    expect(startedAt[5]).toEqual({ id: 6, time: 1120 });

    releases.get(4)?.();
    releases.get(5)?.();
    releases.get(6)?.();
    expect(scheduler.activeCount).toBe(0);
    expect(scheduler.queuedCount).toBe(0);
  });

  it('supports deterministic cancel() and cancelAll() cleanup', () => {
    const scheduler = new DitherQueueScheduler({
      maxConcurrent: 2,
      staggerMs: 180,
    });

    const cancelledIds: number[] = [];
    const startedIds: number[] = [];
    const cancels: Array<() => void> = [];

    for (let id = 1; id <= 4; id += 1) {
      cancels.push(
        scheduler.enqueue(
          () => {
            startedIds.push(id);
          },
          () => {
            cancelledIds.push(id);
          },
        ),
      );
    }

    expect(startedIds).toEqual([1]);
    expect(scheduler.activeCount).toBe(1);
    expect(scheduler.queuedCount).toBe(3);

    // Cancel queued item 2 before its timer fires (idempotent)
    cancels[1]?.();
    cancels[1]?.();
    expect(cancelledIds).toEqual([2]);
    expect(scheduler.queuedCount).toBe(2);

    // Advance stagger so item 3 becomes active
    vi.advanceTimersByTime(180);
    expect(startedIds).toEqual([1, 3]);
    expect(scheduler.activeCount).toBe(2);
    expect(scheduler.queuedCount).toBe(1);

    // cancelAll cancels active items (1, 3) and remaining queued item (4)
    scheduler.cancelAll();
    expect(scheduler.activeCount).toBe(0);
    expect(scheduler.queuedCount).toBe(0);
    expect(cancelledIds).toEqual([2, 4, 1, 3]);

    // Subsequent batch after cancelAll starts immediately without stale stagger penalty
    const freshStarts: number[] = [];
    scheduler.enqueue((release) => {
      freshStarts.push(Date.now());
      release();
    });
    expect(freshStarts).toEqual([180]);
  });
});

describe('reduced motion, DPR cap, and DitherTransition rendering', () => {
  it('detects reduced motion policy and clamps DPR cleanly', () => {
    expect(DEFAULT_DITHER_CELL_SIZE).toBe(5);
    expect(DEFAULT_DITHER_DURATION_MS).toBe(1050);
    expect(DITHER_MIDPOINT_FLIP).toBe(0.45);
    expect(MAX_DITHER_DPR).toBe(1.5);
    expect(shouldReduceMotion()).toBe(false);
    expect(shouldReduceMotion({ reducedMotionProp: true })).toBe(true);
    expect(
      shouldReduceMotion({
        reducedMotionProp: false,
        matchMedia: () => ({ matches: true }),
      }),
    ).toBe(false);
    expect(
      shouldReduceMotion({
        matchMedia: (query) => ({
          matches: query === '(prefers-reduced-motion: reduce)',
        }),
      }),
    ).toBe(true);

    expect(clampDitherDpr(undefined)).toBe(1);
    expect(clampDitherDpr(0.5)).toBe(1);
    expect(clampDitherDpr(1.25)).toBe(1.25);
    expect(clampDitherDpr(2)).toBe(MAX_DITHER_DPR);
    expect(clampDitherDpr(3)).toBe(MAX_DITHER_DPR);
  });

  it('resolves transition actions deterministically for budget and reduced motion', () => {
    expect(
      resolveDitherTransitionAction({
        trigger: 'card_done',
        prevKey: 'done',
        nextKey: 'done',
        reducedMotion: false,
        durationMs: DEFAULT_DITHER_DURATION_MS,
      }),
    ).toEqual({ kind: 'none' });

    expect(
      resolveDitherTransitionAction({
        trigger: null,
        prevKey: 'ready',
        nextKey: 'claimed',
        reducedMotion: false,
      }),
    ).toEqual({ kind: 'instant_resolve', shouldCallOnResolve: false });

    expect(
      resolveDitherTransitionAction({
        trigger: 'decision_approved',
        prevKey: 'proposed',
        nextKey: 'approved',
        reducedMotion: true,
      }),
    ).toEqual({ kind: 'instant_resolve', shouldCallOnResolve: true });

    expect(
      resolveDitherTransitionAction({
        trigger: 'release_shipped',
        prevKey: 'proposed',
        nextKey: 'shipped',
        reducedMotion: false,
        durationMs: 0,
      }),
    ).toEqual({ kind: 'instant_resolve', shouldCallOnResolve: true });

    expect(
      resolveDitherTransitionAction({
        trigger: 'card_done',
        prevKey: 'claimed',
        nextKey: 'done',
        reducedMotion: false,
        durationMs: DEFAULT_DITHER_DURATION_MS,
      }),
    ).toEqual({ kind: 'animate', trigger: 'card_done' });

    expect(
      resolveDitherTransitionAction({
        trigger: 'card_done',
        prevKey: 'done',
        nextKey: 'done',
        reducedMotion: false,
        durationMs: DEFAULT_DITHER_DURATION_MS,
        animateOnMount: true,
      }),
    ).toEqual({ kind: 'animate', trigger: 'card_done' });

    expect(
      resolveDitherTransitionAction({
        trigger: 'decision_approved',
        prevKey: 'active',
        nextKey: 'active',
        reducedMotion: true,
        durationMs: DEFAULT_DITHER_DURATION_MS,
        animateOnMount: true,
      }),
    ).toEqual({ kind: 'instant_resolve', shouldCallOnResolve: true });

    expect(
      resolveDitherTransitionAction({
        trigger: null,
        prevKey: 'ready',
        nextKey: 'ready',
        reducedMotion: false,
        animateOnMount: true,
      }),
    ).toEqual({ kind: 'instant_resolve', shouldCallOnResolve: false });
  });

  it('detects transition celebration keys only for matching state changes', () => {
    const prevStates = new Map<string, string>([
      ['t_already_done', 'done'],
      ['t_review', 'review'],
      ['t_ready', 'ready'],
    ]);

    const keys = detectTransitionCelebrationKeys(
      prevStates,
      [
        { id: 't_already_done', state: 'done', celebrationKey: 't_already_done:done:2' },
        { id: 't_review', state: 'done', celebrationKey: 't_review:done:3' },
        { id: 't_ready', state: 'in_progress', celebrationKey: 't_ready:done:1' },
        { id: 't_brand_new', state: 'done', celebrationKey: 't_brand_new:done:1' },
      ],
      (prev, next) => prev !== undefined && prev !== 'done' && next === 'done',
    );

    expect(keys).toEqual(['t_review:done:3']);
  });

  it('renders from/to, render-prop, animateOnMount, and data-dither-fringe attributes cleanly', () => {
    const idleMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: null,
        activeKey: 'claimed',
        from: createElement('span', null, 'Claimed'),
        to: createElement('span', null, 'Done'),
      }),
    );
    expect(idleMarkup).toContain('Claimed');
    expect(idleMarkup).not.toContain('Done');
    expect(idleMarkup).not.toContain('<canvas');
    expect(idleMarkup).toContain('data-dither-phase="idle"');
    expect(idleMarkup).toContain('data-dither-fringe="on"');

    const settledMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: 'card_done',
        activeKey: 'done',
        reducedMotion: true,
        fringe: false,
        from: createElement('span', null, 'Claimed'),
        to: createElement('span', null, 'Done'),
      }),
    );
    expect(settledMarkup).toContain('Done');
    expect(settledMarkup).not.toContain('<canvas');
    expect(settledMarkup).toContain('data-dither-trigger="card_done"');
    expect(settledMarkup).toContain('data-dither-fringe="off"');

    const renderPropMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: 'release_shipped',
        activeKey: '0.4.0',
        reducedMotion: true,
        children: ({ phase, trigger }) =>
          createElement('div', null, `${phase}:${trigger ?? 'none'}`),
      }),
    );
    expect(renderPropMarkup).toContain('idle:release_shipped');
    expect(renderPropMarkup).not.toContain('<canvas');

    const mountWaveMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: 'card_done',
        activeKey: 't_007:done:2',
        animateOnMount: true,
        reducedMotion: false,
        children: createElement('span', null, 'Done Card'),
      }),
    );
    expect(mountWaveMarkup).toContain('Done Card');
    expect(mountWaveMarkup).toContain('data-dither-phase="pending"');
    expect(mountWaveMarkup).toContain('data-dither-trigger="card_done"');
    expect(mountWaveMarkup).toContain('data-dither-fringe="on"');
    expect(mountWaveMarkup).toContain('<canvas');

    const mountReducedMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: 'decision_approved',
        activeKey: 'dec_1:active:2',
        animateOnMount: true,
        reducedMotion: true,
        fringe: false,
        children: createElement('span', null, 'Active Decision'),
      }),
    );
    expect(mountReducedMarkup).toContain('Active Decision');
    expect(mountReducedMarkup).toContain('data-dither-phase="idle"');
    expect(mountReducedMarkup).toContain('data-dither-fringe="off"');
    expect(mountReducedMarkup).not.toContain('<canvas');

    const mountNullTriggerMarkup = renderToStaticMarkup(
      createElement(DitherTransition, {
        trigger: null,
        activeKey: 't_007',
        animateOnMount: true,
        reducedMotion: false,
        children: createElement('span', null, 'Not Done Yet'),
      }),
    );
    expect(mountNullTriggerMarkup).toContain('data-dither-phase="idle"');
    expect(mountNullTriggerMarkup).not.toContain('<canvas');
  });
});
