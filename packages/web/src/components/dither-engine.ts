export const DITHER_TRIGGERS = [
  'card_done',
  'decision_approved',
  'release_shipped',
] as const;

export type DitherTrigger = (typeof DITHER_TRIGGERS)[number];

export const DITHER_PATTERNS = [
  'bayer4',
  'bayer8',
  'rings',
  'halftone',
] as const;

export type DitherPattern = (typeof DITHER_PATTERNS)[number];

export const DITHER_DEPARTMENTS = [
  'core',
  'qa',
  'art',
  'sound',
  'release',
] as const;

export type DitherDepartment = (typeof DITHER_DEPARTMENTS)[number];

export type DitherColorRamp = readonly [
  darkAccent: string,
  midAccent: string,
  highlight: string,
];

export const DEFAULT_DITHER_DURATION_MS = 1050;
export const DITHER_MIDPOINT_FLIP = 0.45;
export const DEFAULT_DITHER_CELL_SIZE = 5;
export const MAX_DITHER_DPR = 1.5;

export const FRINGE_PEAK_RED = 'rgba(255, 62, 95, 0.78)';
export const FRINGE_PEAK_CYAN = 'rgba(48, 224, 255, 0.78)';
export const FRINGE_MID_RED = 'rgba(255, 62, 95, 0.42)';
export const FRINGE_MID_CYAN = 'rgba(48, 224, 255, 0.42)';
export const DEFAULT_MAX_CONCURRENT_WAVES = 3;
export const DEFAULT_STAGGER_MS = 180;

export const DEPARTMENT_DITHER_PALETTES: Readonly<
  Record<DitherDepartment, DitherColorRamp>
> = {
  core: ['#2bb3a3', '#8fd8cd', '#e8fff9'],
  qa: ['#e0a63e', '#f2cd85', '#fff6e0'],
  art: ['#e07a63', '#f0ae9d', '#ffede8'],
  sound: ['#a394e8', '#c9bdf5', '#f1ecff'],
  release: ['#6fa8dc', '#a9cef0', '#edf6ff'],
};

const HEX_COLOR_TO_DEPARTMENT: Readonly<Record<string, DitherDepartment>> = {
  '#2bb3a3': 'core',
  '#e0a63e': 'qa',
  '#e07a63': 'art',
  '#a394e8': 'sound',
  '#6fa8dc': 'release',
};

const BAYER_2X2: readonly (readonly [number, number])[] = [
  [0, 2],
  [3, 1],
];

function buildNextBayerMatrix(
  prev: readonly (readonly number[])[],
): readonly (readonly number[])[] {
  const n = prev.length;
  const nextSize = n * 2;
  const rows: number[][] = Array.from({ length: nextSize }, () =>
    Array.from({ length: nextSize }, () => 0),
  );

  for (let y = 0; y < n; y += 1) {
    const prevRow = prev[y];
    const topRow = rows[y];
    const bottomRow = rows[y + n];
    if (!prevRow || !topRow || !bottomRow) continue;

    for (let x = 0; x < n; x += 1) {
      const base = (prevRow[x] ?? 0) * 4;
      topRow[x] = base;
      topRow[x + n] = base + 2;
      bottomRow[x] = base + 3;
      bottomRow[x + n] = base + 1;
    }
  }

  return rows;
}

const BAYER_4X4 = buildNextBayerMatrix(BAYER_2X2);
const BAYER_8X8 = buildNextBayerMatrix(BAYER_4X4);

const HALFTONE_4X4: readonly (readonly number[])[] = [
  [12, 5, 6, 13],
  [4, 0, 1, 7],
  [11, 3, 2, 8],
  [15, 10, 9, 14],
];

const WAVE_LEAD_HALF_WIDTH = 0.25;
const WAVE_CREST_TAIL_WIDTH = 0.2;
const WAVE_WAKE_WIDTH = 0.58;
const WAVE_FRONT_START = -0.22;
const WAVE_FRONT_END = 1.72;
const RING_WAVELENGTH_CELLS = 5.5;

function positiveMod(value: number, modulus: number): number {
  const truncated = Math.floor(value);
  return ((truncated % modulus) + modulus) % modulus;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function matrixThreshold(
  matrix: readonly (readonly number[])[],
  cellX: number,
  cellY: number,
): number {
  const size = matrix.length;
  const row = matrix[positiveMod(cellY, size)];
  const rank = row?.[positiveMod(cellX, size)] ?? 0;
  return (rank + 0.5) / (size * size);
}

function mixHexChannel(channel: number, target: number, ratio: number): string {
  const mixed = Math.round(channel + (target - channel) * ratio);
  return Math.min(255, Math.max(0, mixed)).toString(16).padStart(2, '0');
}

function deriveRampFromHex(hex: string): DitherColorRamp {
  const normalized = hex.toLowerCase();
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);

  const mid = `#${mixHexChannel(r, 255, 0.48)}${mixHexChannel(g, 255, 0.48)}${mixHexChannel(b, 255, 0.48)}`;
  const highlight = `#${mixHexChannel(r, 255, 0.86)}${mixHexChannel(g, 255, 0.86)}${mixHexChannel(b, 255, 0.86)}`;
  return [normalized, mid, highlight];
}

export function isDitherTrigger(value: unknown): value is DitherTrigger {
  return (
    value === 'card_done' ||
    value === 'decision_approved' ||
    value === 'release_shipped'
  );
}

export function isDitherDepartment(value: string): value is DitherDepartment {
  return (
    value === 'core' ||
    value === 'qa' ||
    value === 'art' ||
    value === 'sound' ||
    value === 'release'
  );
}

export function resolveDitherPalette(
  department?: string,
  trigger?: DitherTrigger | null,
): DitherColorRamp {
  if (department !== undefined) {
    const normalized = department.trim().toLowerCase();
    if (isDitherDepartment(normalized)) {
      return DEPARTMENT_DITHER_PALETTES[normalized];
    }
    const mappedDept = HEX_COLOR_TO_DEPARTMENT[normalized];
    if (mappedDept) {
      return DEPARTMENT_DITHER_PALETTES[mappedDept];
    }
    if (/^#[0-9a-f]{6}$/.test(normalized)) {
      return deriveRampFromHex(normalized);
    }
  }

  switch (trigger) {
    case 'decision_approved':
      return DEPARTMENT_DITHER_PALETTES.qa;
    case 'release_shipped':
      return DEPARTMENT_DITHER_PALETTES.release;
    case 'card_done':
    case null:
    case undefined:
      return DEPARTMENT_DITHER_PALETTES.core;
  }
}

export function getThreshold(
  pattern: DitherPattern,
  cellX: number,
  cellY: number,
  widthCells: number,
  heightCells: number,
): number {
  const safeX = Number.isFinite(cellX) ? cellX : 0;
  const safeY = Number.isFinite(cellY) ? cellY : 0;

  switch (pattern) {
    case 'bayer4':
      return matrixThreshold(BAYER_4X4, safeX, safeY);
    case 'bayer8':
      return matrixThreshold(BAYER_8X8, safeX, safeY);
    case 'halftone':
      return matrixThreshold(HALFTONE_4X4, safeX, safeY);
    case 'rings': {
      const safeW = Number.isFinite(widthCells) && widthCells > 0 ? widthCells : 1;
      const safeH = Number.isFinite(heightCells) && heightCells > 0 ? heightCells : 1;
      const dx = Math.floor(safeX) + 0.5 - safeW / 2;
      const dy = Math.floor(safeY) + 0.5 - safeH / 2;
      const radialCells = Math.hypot(dx, dy);
      const ringWave =
        0.5 + 0.5 * Math.cos(radialCells * ((Math.PI * 2) / RING_WAVELENGTH_CELLS));
      const microOffset = matrixThreshold(BAYER_2X2, safeX, safeY);
      return 0.78 * ringWave + 0.22 * microOffset;
    }
  }
}

export interface WaveFrontSample {
  active: boolean;
  band: 0 | 1 | 2;
  scale: number;
  density: number;
  glint: boolean;
}

export function computeWaveFrontSample(
  nx: number,
  ny: number,
  progress: number,
  cellX: number,
  cellY: number,
  widthCells: number,
  heightCells: number,
  pattern: DitherPattern,
): WaveFrontSample {
  if (!Number.isFinite(progress) || progress <= 0 || progress >= 1) {
    return { active: false, band: 0, scale: 0, density: 0, glint: false };
  }

  const p = clamp01(progress);
  const front = WAVE_FRONT_START + p * (WAVE_FRONT_END - WAVE_FRONT_START);
  const diagonal = clamp01(nx) * 0.75 + clamp01(ny) * 0.45;
  const signedDelta = diagonal - front;

  let rawDensity = 0;
  let cellPhase = 0;
  let shimmerOsc = 0;

  if (signedDelta > 0) {
    if (signedDelta < WAVE_LEAD_HALF_WIDTH) {
      rawDensity = 1 - signedDelta / WAVE_LEAD_HALF_WIDTH;
    }
  } else {
    const wakeDist = -signedDelta;
    const crestDensity =
      wakeDist < WAVE_CREST_TAIL_WIDTH
        ? 1 - wakeDist / WAVE_CREST_TAIL_WIDTH
        : 0;

    let wakeDensity = 0;
    if (wakeDist < WAVE_WAKE_WIDTH) {
      const wakeBase = Math.pow(1 - wakeDist / WAVE_WAKE_WIDTH, 1.3);
      cellPhase = (positiveMod(cellX * 7 + cellY * 13, 16) + 0.5) / 16;
      shimmerOsc =
        0.5 +
        0.5 *
          Math.sin(
            p * Math.PI * 6 +
              cellPhase * Math.PI * 2 +
              (cellX - cellY) * 0.45,
          );
      wakeDensity = wakeBase * (0.58 + 0.42 * shimmerOsc);
    }

    rawDensity = Math.max(crestDensity, wakeDensity);
  }

  const startEnvelope = p < 0.08 ? p / 0.08 : 1;
  const endEnvelope = p > 0.88 ? (1 - p) / 0.12 : 1;
  const density = clamp01(rawDensity * Math.min(startEnvelope, endEnvelope));

  if (density <= 0) {
    return { active: false, band: 0, scale: 0, density: 0, glint: false };
  }

  const threshold = getThreshold(pattern, cellX, cellY, widthCells, heightCells);
  const active = density >= threshold;
  const band: 0 | 1 | 2 = density > 0.7 ? 2 : density > 0.36 ? 1 : 0;
  const scale = active ? clamp01(0.45 + density * 0.55) : 0;
  const glint =
    active &&
    ((band === 2 &&
      density >= 0.84 &&
      positiveMod(cellX * 5 + cellY * 3 + Math.floor(p * 12), 4) === 0) ||
      (band === 1 &&
        signedDelta <= -0.1 &&
        shimmerOsc > 0.86 &&
        positiveMod(cellX * 3 + cellY * 5 + Math.floor(p * 10), 5) === 0));

  return { active, band, scale, density, glint };
}

export interface Dither2DContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
}

export interface RenderDitherFrameOptions {
  palette?: DitherColorRamp | undefined;
  department?: string | undefined;
  trigger?: DitherTrigger | null | undefined;
  pattern?: DitherPattern | undefined;
  fringe?: boolean | undefined;
  cellSize?: number | undefined;
}

export function renderDitherFrame(
  ctx: Dither2DContext,
  width: number,
  height: number,
  progress: number,
  options: RenderDitherFrameOptions = {},
): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return;
  }

  ctx.clearRect(0, 0, width, height);

  if (!Number.isFinite(progress) || progress <= 0 || progress >= 1) {
    return;
  }

  const palette =
    options.palette ??
    resolveDitherPalette(options.department, options.trigger);
  const pattern = options.pattern ?? 'bayer4';
  const fringe = options.fringe ?? true;
  const rawCell = options.cellSize ?? DEFAULT_DITHER_CELL_SIZE;
  const cellSize =
    Number.isFinite(rawCell) && rawCell >= 2
      ? Math.round(rawCell)
      : DEFAULT_DITHER_CELL_SIZE;

  const widthCells = Math.max(1, Math.ceil(width / cellSize));
  const heightCells = Math.max(1, Math.ceil(height / cellSize));
  const peakFringeOffset = Math.max(2, Math.round(cellSize * 0.55));
  const midFringeOffset = Math.max(1, Math.round(peakFringeOffset * 0.65));

  for (let cellY = 0; cellY < heightCells; cellY += 1) {
    const y = cellY * cellSize;
    const ny = (y + cellSize * 0.5) / height;

    for (let cellX = 0; cellX < widthCells; cellX += 1) {
      const x = cellX * cellSize;
      const nx = (x + cellSize * 0.5) / width;

      const sample = computeWaveFrontSample(
        nx,
        ny,
        progress,
        cellX,
        cellY,
        widthCells,
        heightCells,
        pattern,
      );

      if (!sample.active) continue;

      const blockSize = Math.max(1, Math.round(cellSize * sample.scale));
      const offset = Math.round((cellSize - blockSize) / 2);
      const scanlineShift =
        fringe && sample.band === 2 ? (cellY % 2 === 0 ? -1 : 1) : 0;
      const drawX = x + offset + scanlineShift;
      const drawY = y + offset;

      if (fringe && sample.band === 2) {
        ctx.fillStyle = FRINGE_PEAK_RED;
        ctx.fillRect(drawX - peakFringeOffset, drawY, blockSize, blockSize);
        ctx.fillStyle = FRINGE_PEAK_CYAN;
        ctx.fillRect(drawX + peakFringeOffset, drawY, blockSize, blockSize);
      } else if (fringe && sample.band === 1) {
        ctx.fillStyle = FRINGE_MID_RED;
        ctx.fillRect(drawX - midFringeOffset, drawY, blockSize, blockSize);
        ctx.fillStyle = FRINGE_MID_CYAN;
        ctx.fillRect(drawX + midFringeOffset, drawY, blockSize, blockSize);
      }

      ctx.fillStyle = palette[sample.band];
      ctx.fillRect(drawX, drawY, blockSize, blockSize);

      if (sample.glint) {
        ctx.fillStyle = palette[2];
        const centerX = drawX + Math.floor(blockSize / 2);
        const centerY = drawY + Math.floor(blockSize / 2);
        if (sample.band === 2) {
          ctx.fillRect(drawX - 1, centerY, blockSize + 2, 1);
          ctx.fillRect(centerX, drawY - 1, 1, blockSize + 2);
        } else {
          const arm = Math.max(1, Math.floor(blockSize / 2));
          ctx.fillRect(centerX - arm, centerY, arm * 2 + 1, 1);
          ctx.fillRect(centerX, centerY - arm, 1, arm * 2 + 1);
        }
      }
    }
  }
}

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface DitherSchedulerOptions {
  maxConcurrent?: number | undefined;
  staggerMs?: number | undefined;
  now?: (() => number) | undefined;
  setTimer?: ((callback: () => void, delayMs: number) => TimerHandle) | undefined;
  clearTimer?: ((handle: TimerHandle) => void) | undefined;
}

interface ScheduledWaveEntry {
  id: number;
  onStart: (release: () => void) => void;
  onCancel?: (() => void) | undefined;
  release?: (() => void) | undefined;
  settled: boolean;
}

export class DitherQueueScheduler {
  readonly maxConcurrent: number;
  readonly staggerMs: number;

  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, delayMs: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;

  private readonly queue: ScheduledWaveEntry[] = [];
  private readonly active = new Map<number, ScheduledWaveEntry>();
  private nextEntryId = 1;
  private nextStartAt = 0;
  private timer: TimerHandle | null = null;
  private isPumping = false;

  constructor(options: DitherSchedulerOptions = {}) {
    const rawMax = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_WAVES;
    this.maxConcurrent =
      Number.isFinite(rawMax) && rawMax >= 1
        ? Math.floor(rawMax)
        : DEFAULT_MAX_CONCURRENT_WAVES;

    const rawStagger = options.staggerMs ?? DEFAULT_STAGGER_MS;
    this.staggerMs =
      Number.isFinite(rawStagger) && rawStagger >= 0 ? rawStagger : DEFAULT_STAGGER_MS;

    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ?? ((callback, delayMs) => globalThis.setTimeout(callback, delayMs));
    this.clearTimer =
      options.clearTimer ?? ((handle) => globalThis.clearTimeout(handle));
  }

  get activeCount(): number {
    return this.active.size;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  enqueue(
    onStart: (release: () => void) => void,
    onCancel?: () => void,
  ): () => void {
    const entry: ScheduledWaveEntry = {
      id: this.nextEntryId++,
      onStart,
      onCancel,
      settled: false,
    };

    this.queue.push(entry);
    this.pump();

    return () => {
      this.cancelEntry(entry);
    };
  }

  cancelAll(): void {
    this.clearPendingTimer();
    const queuedEntries = this.queue.splice(0, this.queue.length);
    const activeEntries = Array.from(this.active.values());
    this.active.clear();
    this.nextStartAt = 0;

    for (const entry of queuedEntries) {
      if (entry.settled) continue;
      entry.settled = true;
      entry.onCancel?.();
    }

    for (const entry of activeEntries) {
      if (entry.settled) continue;
      entry.settled = true;
      entry.onCancel?.();
    }
  }

  private cancelEntry(entry: ScheduledWaveEntry): void {
    if (entry.settled) return;
    entry.settled = true;

    const queueIndex = this.queue.indexOf(entry);
    if (queueIndex !== -1) {
      this.queue.splice(queueIndex, 1);
      if (this.queue.length === 0) {
        this.clearPendingTimer();
      }
      entry.onCancel?.();
      return;
    }

    if (this.active.delete(entry.id)) {
      try {
        entry.onCancel?.();
      } finally {
        this.pump();
      }
    }
  }

  private clearPendingTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private pump(): void {
    if (this.isPumping) return;
    this.isPumping = true;

    try {
      this.clearPendingTimer();

      while (this.queue.length > 0 && this.active.size < this.maxConcurrent) {
        const current = this.now();
        const delay = this.nextStartAt - current;

        if (delay > 0) {
          this.timer = this.setTimer(() => {
            this.timer = null;
            this.pump();
          }, delay);
          break;
        }

        const entry = this.queue.shift();
        if (!entry || entry.settled) continue;

        this.active.set(entry.id, entry);
        this.nextStartAt = current + this.staggerMs;

        const release = (): void => {
          entry.settled = true;
          if (this.active.delete(entry.id)) {
            this.pump();
          }
        };
        entry.release = release;

        try {
          entry.onStart(release);
        } catch (error) {
          release();
          throw error;
        }
      }
    } finally {
      this.isPumping = false;
    }
  }
}

export const defaultDitherScheduler = new DitherQueueScheduler();

export interface ReducedMotionCheckInput {
  reducedMotionProp?: boolean | undefined;
  matchMedia?: ((query: string) => { matches: boolean }) | undefined;
}

export function shouldReduceMotion(input?: ReducedMotionCheckInput): boolean {
  if (input?.reducedMotionProp !== undefined) {
    return input.reducedMotionProp;
  }

  const matcher =
    input?.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? (query: string) => window.matchMedia(query)
      : undefined);

  if (!matcher) {
    return false;
  }

  return matcher('(prefers-reduced-motion: reduce)').matches;
}

export function clampDitherDpr(devicePixelRatio?: number): number {
  if (
    devicePixelRatio === undefined ||
    !Number.isFinite(devicePixelRatio) ||
    devicePixelRatio <= 1
  ) {
    return 1;
  }
  return Math.min(devicePixelRatio, MAX_DITHER_DPR);
}

export interface DitherTransitionPlanInput {
  trigger: DitherTrigger | null;
  prevKey: string | number;
  nextKey: string | number;
  reducedMotion: boolean;
  durationMs?: number | undefined;
  animateOnMount?: boolean | undefined;
}

export type DitherTransitionAction =
  | { kind: 'none' }
  | { kind: 'instant_resolve'; shouldCallOnResolve: boolean }
  | { kind: 'animate'; trigger: DitherTrigger };

export function resolveDitherTransitionAction(
  input: DitherTransitionPlanInput,
): DitherTransitionAction {
  if (!input.animateOnMount && input.prevKey === input.nextKey) {
    return { kind: 'none' };
  }

  if (input.trigger === null) {
    return { kind: 'instant_resolve', shouldCallOnResolve: false };
  }

  const duration = input.durationMs ?? DEFAULT_DITHER_DURATION_MS;
  if (input.reducedMotion || !Number.isFinite(duration) || duration <= 0) {
    return { kind: 'instant_resolve', shouldCallOnResolve: true };
  }

  return { kind: 'animate', trigger: input.trigger };
}

export interface CelebrationTarget {
  id: string;
  state: string;
  celebrationKey: string;
}

export function detectTransitionCelebrationKeys(
  prevStates: ReadonlyMap<string, string>,
  currentTargets: ReadonlyArray<CelebrationTarget>,
  shouldCelebrate: (prevState: string | undefined, nextState: string) => boolean,
): string[] {
  const keys: string[] = [];
  for (const target of currentTargets) {
    const prevState = prevStates.get(target.id);
    if (shouldCelebrate(prevState, target.state)) {
      keys.push(target.celebrationKey);
    }
  }
  return keys;
}
