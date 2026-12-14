/**
 * Hi-bit editorial pixel-art palettes, shared integer-grid Canvas 2D helpers,
 * and continuous 24-hour time-of-day sky & ambient lighting engine.
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

export const STUDIO_DEPARTMENT_IDS = [
  'core',
  'qa',
  'art',
  'sound',
  'lounge',
  'release',
] as const;

export type StudioDepartmentId = (typeof STUDIO_DEPARTMENT_IDS)[number];

export interface ColorRamp {
  readonly deep: string;
  readonly shadow: string;
  readonly base: string;
  readonly light: string;
  readonly highlight: string;
  readonly glow: string;
}

export const DEPARTMENT_PALETTES: Readonly<Record<StudioDepartmentId, ColorRamp>> = {
  core: {
    deep: '#0f3c39',
    shadow: '#1a6962',
    base: '#2bb3a3',
    light: '#6fd6c8',
    highlight: '#dcfff9',
    glow: 'rgba(43, 179, 163, 0.34)',
  },
  qa: {
    deep: '#47310d',
    shadow: '#8a611c',
    base: '#e0a63e',
    light: '#f2c66d',
    highlight: '#fff3cc',
    glow: 'rgba(224, 166, 62, 0.34)',
  },
  art: {
    deep: '#4c1f19',
    shadow: '#914335',
    base: '#e07a63',
    light: '#f2ac9b',
    highlight: '#ffe8e1',
    glow: 'rgba(224, 122, 99, 0.34)',
  },
  sound: {
    deep: '#2b2254',
    shadow: '#5c4ea3',
    base: '#a394e8',
    light: '#cac0f7',
    highlight: '#f1eeff',
    glow: 'rgba(163, 148, 232, 0.34)',
  },
  lounge: {
    deep: '#4a2810',
    shadow: '#8c5422',
    base: '#e89c4a',
    light: '#f6c47e',
    highlight: '#fff1d4',
    glow: 'rgba(232, 156, 74, 0.34)',
  },
  release: {
    deep: '#1e3652',
    shadow: '#3c6894',
    base: '#6fa8dc',
    light: '#a4cbf0',
    highlight: '#ecf6ff',
    glow: 'rgba(111, 168, 220, 0.34)',
  },
};

export const STUDIO_PALETTE = {
  shell: {
    void: '#060708',
    dark: '#0b0c10',
    frame: '#13161f',
    bevel: '#222836',
    rim: '#374154',
    outline: '#11131b',
  },
  walnut: {
    deep: '#241512',
    shadow: '#3c241b',
    mid: '#5a3728',
    warm: '#7d4e37',
    highlight: '#a76e4f',
    glint: '#cfa07b',
  },
  oak: {
    deep: '#352216',
    shadow: '#4f3422',
    mid: '#6f4b32',
    warm: '#8f6341',
    highlight: '#b28258',
    glint: '#d4ab7e',
  },
  slate: {
    deep: '#10131a',
    shadow: '#181d27',
    mid: '#222938',
    light: '#2f384b',
    highlight: '#455169',
    trim: '#687694',
  },
  steel: {
    deep: '#1d222c',
    shadow: '#2d3442',
    mid: '#475266',
    light: '#6a7891',
    highlight: '#96a5bf',
    glint: '#d0dced',
  },
  glass: {
    deep: '#0b202b',
    tint: '#123646',
    mid: '#1d5469',
    edge: '#34839c',
    glint: '#78cee0',
    specular: '#dbf9ff',
  },
  cream: {
    shadow: '#9f968a',
    mid: '#cfc5b4',
    light: '#ebe2d3',
    bright: '#fff8eb',
  },
  brass: {
    shadow: '#5b3f19',
    mid: '#9e7029',
    light: '#d6a449',
    glint: '#ffdf8c',
  },
  foliage: {
    deep: '#133126',
    shadow: '#1d4f3b',
    mid: '#2f7553',
    light: '#4ba371',
    highlight: '#85d198',
  },
  terracotta: {
    shadow: '#54261c',
    mid: '#8c4431',
    light: '#bf6549',
    highlight: '#e28f6e',
  },
  fridgeGlow: {
    deep: '#114459',
    mid: '#27849e',
    light: '#6ad5eb',
    core: '#d8fbff',
  },
  coffee: {
    dark: '#1a0e0a',
    roast: '#381e14',
    crema: '#a86e3c',
    foam: '#eadbc8',
  },
  screen: {
    bg: '#081118',
    bezel: '#131924',
    cyan: '#4be1d6',
    teal: '#2bb3a3',
    amber: '#f2b84b',
    coral: '#f07d67',
    violet: '#b4a5f7',
    mint: '#7ce8a4',
    text: '#cde9f5',
  },
} as const;

export function isStudioDepartmentId(value: string): value is StudioDepartmentId {
  return (
    value === 'core' ||
    value === 'qa' ||
    value === 'art' ||
    value === 'sound' ||
    value === 'lounge' ||
    value === 'release'
  );
}

export function getDepartmentRamp(departmentId: string | null | undefined): ColorRamp {
  if (!departmentId) {
    return DEPARTMENT_PALETTES.core;
  }
  const normalized = departmentId.trim().toLowerCase();
  if (isStudioDepartmentId(normalized)) {
    return DEPARTMENT_PALETTES[normalized];
  }
  return DEPARTMENT_PALETTES.core;
}

// ============================================================================
// Shared Pixel-Locked Canvas 2D Helpers
// ============================================================================

export interface PixelCanvasContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect?(x: number, y: number, w: number, h: number): void;
  save?(): void;
  restore?(): void;
  imageSmoothingEnabled?: boolean;
}

export interface PixelBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export const BAYER_4X4: readonly (readonly [number, number, number, number])[] = [
  [0 / 16, 8 / 16, 2 / 16, 10 / 16],
  [12 / 16, 4 / 16, 14 / 16, 6 / 16],
  [3 / 16, 11 / 16, 1 / 16, 9 / 16],
  [15 / 16, 7 / 16, 13 / 16, 5 / 16],
];

export function sampleBayer4x4(x: number, y: number): number {
  const ix = ((Math.floor(x) % 4) + 4) % 4;
  const iy = ((Math.floor(y) % 4) + 4) % 4;
  const row = BAYER_4X4[iy];
  return row ? (row[ix] ?? 0) : 0;
}

export function drawPixelRect(
  ctx: PixelCanvasContext,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  bounds?: PixelBounds,
): void {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h)
  ) {
    return;
  }

  let rx = Math.round(x);
  let ry = Math.round(y);
  let rw = Math.round(w);
  let rh = Math.round(h);

  if (rw <= 0 || rh <= 0) {
    return;
  }

  if (bounds) {
    const x2 = Math.min(bounds.maxX, rx + rw);
    const y2 = Math.min(bounds.maxY, ry + rh);
    rx = Math.max(bounds.minX, rx);
    ry = Math.max(bounds.minY, ry);
    rw = x2 - rx;
    rh = y2 - ry;
    if (rw <= 0 || rh <= 0) {
      return;
    }
  }

  ctx.fillStyle = color;
  ctx.fillRect(rx, ry, rw, rh);
}

/**
 * Draws an ASCII sprite grid onto `ctx` using integer pixel scaling.
 * Runs contiguous same-color horizontal spans in a single `fillRect` call to
 * minimize Canvas 2D state transitions while keeping sub-pixel precision locked.
 */
export function drawPixelBitmap(
  ctx: PixelCanvasContext,
  originX: number,
  originY: number,
  scale: number,
  rows: readonly string[],
  palette: Readonly<Record<string, string | undefined>>,
  bounds?: PixelBounds,
): void {
  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;

    let col = 0;
    while (col < row.length) {
      const ch = row[col];
      if (!ch || ch === '.' || ch === ' ') {
        col += 1;
        continue;
      }

      const color = palette[ch];
      if (!color) {
        col += 1;
        continue;
      }

      let span = 1;
      while (col + span < row.length && row[col + span] === ch) {
        span += 1;
      }

      drawPixelRect(
        ctx,
        originX + col * safeScale,
        originY + rowIndex * safeScale,
        span * safeScale,
        safeScale,
        color,
        bounds,
      );
      col += span;
    }
  }
}

const BITMAP_FONT_3X5: Readonly<Record<string, readonly [string, string, string, string, string]>> = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#.#', '###', '###', '#.#', '#.#'],
  N: ['#.#', '###', '###', '###', '#.#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['.#.', '#.#', '#.#', '##.', '.##'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '.#.', '.#.'],
  W: ['#.#', '#.#', '###', '###', '#.#'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  Z: ['###', '..#', '.#.', '#..', '###'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['##.', '..#', '.#.', '#..', '###'],
  '3': ['##.', '..#', '.#.', '..#', '##.'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '##.', '..#', '##.'],
  '6': ['.##', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '##.'],
  '.': ['...', '...', '...', '...', '.#.'],
  ':': ['...', '.#.', '...', '.#.', '...'],
  '-': ['...', '...', '###', '...', '...'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '!': ['.#.', '.#.', '.#.', '...', '.#.'],
  '?': ['##.', '..#', '.#.', '...', '.#.'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  v: ['#.#', '#.#', '#.#', '.#.', '.#.'],
  ' ': ['...', '...', '...', '...', '...'],
};

export function measurePixelTextWidth(text: string): number {
  if (text.length === 0) return 0;
  return text.length * 4 - 1;
}

export function renderPixelText(
  ctx: PixelCanvasContext,
  text: string,
  x: number,
  y: number,
  pixelScale: number,
  color: string,
  bounds?: PixelBounds,
): void {
  const safeScale = Number.isFinite(pixelScale) && pixelScale >= 1 ? Math.round(pixelScale) : 1;
  let cursorX = x;

  for (const rawChar of text) {
    const glyph = BITMAP_FONT_3X5[rawChar] ?? BITMAP_FONT_3X5[rawChar.toUpperCase()];
    if (glyph) {
      for (let row = 0; row < 5; row += 1) {
        const line = glyph[row];
        if (!line) continue;
        for (let col = 0; col < 3; col += 1) {
          if (line[col] === '#') {
            drawPixelRect(
              ctx,
              cursorX + col * safeScale,
              y + row * safeScale,
              safeScale,
              safeScale,
              color,
              bounds,
            );
          }
        }
      }
    }
    cursorX += 4 * safeScale;
  }
}

// ============================================================================
// Color Math Utilities
// ============================================================================

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.trim().replace('#', '');
  if (clean.length !== 6) {
    return { r: 17, g: 19, b: 24 };
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return { r: 17, g: 19, b: 24 };
  }
  return { r, g, b };
}

export function rgbToHex(rgb: RgbColor): string {
  const r = clampByte(rgb.r).toString(16).padStart(2, '0');
  const g = clampByte(rgb.g).toString(16).padStart(2, '0');
  const b = clampByte(rgb.b).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

export function mixHexColors(hexA: string, hexB: string, t: number): string {
  const ratio = clamp01(t);
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return rgbToHex({
    r: a.r + (b.r - a.r) * ratio,
    g: a.g + (b.g - a.g) * ratio,
    b: a.b + (b.b - a.b) * ratio,
  });
}

export function hexWithAlpha(hex: string, alpha: number): string {
  const a = clamp01(alpha);
  const rgb = hexToRgb(hex);
  return `rgba(${String(clampByte(rgb.r))}, ${String(clampByte(rgb.g))}, ${String(clampByte(rgb.b))}, ${a.toFixed(3)})`;
}

// ============================================================================
// Dynamic Time-of-Day Sky & Ambient Lighting Engine
// ============================================================================

export const TIME_OF_DAY_PRESETS = [
  'morning',
  'daylight',
  'golden_hour',
  'midnight',
] as const;

export type TimeOfDayPreset = (typeof TIME_OF_DAY_PRESETS)[number];

export const TIME_OF_DAY_PRESET_HOURS: Readonly<Record<TimeOfDayPreset, number>> = {
  morning: 7.5,
  daylight: 13.0,
  golden_hour: 18.25,
  midnight: 23.5,
};

export interface TimeOfDayLighting {
  readonly hourOfDay: number;
  readonly phase: TimeOfDayPreset;
  readonly skyGradient: readonly [string, string, string, string];
  readonly horizonGlow: string;
  readonly celestialBody: 'sun' | 'moon';
  readonly celestialX: number;
  readonly celestialY: number;
  readonly celestialColor: string;
  readonly celestialHaloColor: string;
  readonly starIntensity: number;
  readonly skylineSilhouetteColor: string;
  readonly skylineHighlightColor: string;
  readonly skylineWindowLitRatio: number;
  readonly skylineWindowColors: readonly [string, string, string];
  readonly cloudColor: string;
  readonly cloudHighlightColor: string;
  readonly cloudDriftOffset: number;
  readonly ambientTintColor: string;
  readonly ambientTintAlpha: number;
  readonly windowShaftIntensity: number;
  readonly windowShaftColor: string;
  readonly lampGlowStrength: number;
  readonly monitorGlowStrength: number;
  readonly fridgeGlowStrength: number;
  readonly neonGlowStrength: number;
}

interface LightingKeyframe {
  readonly hour: number;
  readonly skyGradient: readonly [string, string, string, string];
  readonly horizonGlow: string;
  readonly celestialColor: string;
  readonly celestialHaloColor: string;
  readonly starIntensity: number;
  readonly skylineSilhouetteColor: string;
  readonly skylineHighlightColor: string;
  readonly skylineWindowLitRatio: number;
  readonly skylineWindowColors: readonly [string, string, string];
  readonly cloudColor: string;
  readonly cloudHighlightColor: string;
  readonly ambientTintColor: string;
  readonly ambientTintAlpha: number;
  readonly windowShaftIntensity: number;
  readonly windowShaftColor: string;
  readonly lampGlowStrength: number;
  readonly monitorGlowStrength: number;
  readonly fridgeGlowStrength: number;
  readonly neonGlowStrength: number;
}

const DEFAULT_MIDNIGHT_FRAME: LightingKeyframe = {
  hour: 0.0,
  skyGradient: ['#060814', '#0d1328', '#161e3d', '#23284f'],
  horizonGlow: '#2b3263',
  celestialColor: '#eef5ff',
  celestialHaloColor: '#7b9be0',
  starIntensity: 0.96,
  skylineSilhouetteColor: '#090c18',
  skylineHighlightColor: '#1b2442',
  skylineWindowLitRatio: 0.84,
  skylineWindowColors: ['#f7c66b', '#5fe0d4', '#f28b79'],
  cloudColor: '#161d36',
  cloudHighlightColor: '#2c3961',
  ambientTintColor: '#090f24',
  ambientTintAlpha: 0.28,
  windowShaftIntensity: 0.22,
  windowShaftColor: '#7ea6ff',
  lampGlowStrength: 0.94,
  monitorGlowStrength: 0.94,
  fridgeGlowStrength: 0.92,
  neonGlowStrength: 1.0,
};

const LIGHTING_KEYFRAMES: readonly LightingKeyframe[] = [
  DEFAULT_MIDNIGHT_FRAME,
  {
    hour: 5.0,
    skyGradient: ['#0d122b', '#23244f', '#4f3369', '#994e73'],
    horizonGlow: '#d1787d',
    celestialColor: '#ffe0ba',
    celestialHaloColor: '#c97887',
    starIntensity: 0.45,
    skylineSilhouetteColor: '#121326',
    skylineHighlightColor: '#362d4f',
    skylineWindowLitRatio: 0.56,
    skylineWindowColors: ['#f2bc68', '#6ad6cc', '#eb8f7c'],
    cloudColor: '#372a4f',
    cloudHighlightColor: '#7a5275',
    ambientTintColor: '#1a152e',
    ambientTintAlpha: 0.18,
    windowShaftIntensity: 0.34,
    windowShaftColor: '#e69788',
    lampGlowStrength: 0.78,
    monitorGlowStrength: 0.82,
    fridgeGlowStrength: 0.82,
    neonGlowStrength: 0.88,
  },
  {
    hour: 7.5,
    skyGradient: ['#1f4675', '#426ea3', '#8c89b8', '#f2aa82'],
    horizonGlow: '#ffd4a3',
    celestialColor: '#fff2be',
    celestialHaloColor: '#ffbe82',
    starIntensity: 0.04,
    skylineSilhouetteColor: '#222b45',
    skylineHighlightColor: '#4c5e82',
    skylineWindowLitRatio: 0.22,
    skylineWindowColors: ['#ffe3a6', '#8ce3db', '#ffd1bd'],
    cloudColor: '#7a759e',
    cloudHighlightColor: '#ffd4b5',
    ambientTintColor: '#422c20',
    ambientTintAlpha: 0.08,
    windowShaftIntensity: 0.74,
    windowShaftColor: '#ffd89e',
    lampGlowStrength: 0.46,
    monitorGlowStrength: 0.6,
    fridgeGlowStrength: 0.65,
    neonGlowStrength: 0.68,
  },
  {
    hour: 13.0,
    skyGradient: ['#1b5785', '#2f7ca8', '#5baac7', '#a6dce3'],
    horizonGlow: '#d2f5f2',
    celestialColor: '#fffbe0',
    celestialHaloColor: '#bdeef0',
    starIntensity: 0.0,
    skylineSilhouetteColor: '#274059',
    skylineHighlightColor: '#4a708f',
    skylineWindowLitRatio: 0.08,
    skylineWindowColors: ['#82cdd6', '#b8e8ed', '#f7dfb0'],
    cloudColor: '#8ebfd4',
    cloudHighlightColor: '#f5fcff',
    ambientTintColor: '#1a3647',
    ambientTintAlpha: 0.02,
    windowShaftIntensity: 0.72,
    windowShaftColor: '#fff5d6',
    lampGlowStrength: 0.18,
    monitorGlowStrength: 0.48,
    fridgeGlowStrength: 0.56,
    neonGlowStrength: 0.52,
  },
  {
    hour: 16.5,
    skyGradient: ['#1f4a7a', '#3d6996', '#8091b3', '#e0b384'],
    horizonGlow: '#f7cf97',
    celestialColor: '#ffebae',
    celestialHaloColor: '#f5b876',
    starIntensity: 0.02,
    skylineSilhouetteColor: '#25314a',
    skylineHighlightColor: '#566480',
    skylineWindowLitRatio: 0.24,
    skylineWindowColors: ['#ffd382', '#70d6cb', '#ffa487'],
    cloudColor: '#7b7899',
    cloudHighlightColor: '#ffe0b3',
    ambientTintColor: '#3d281a',
    ambientTintAlpha: 0.07,
    windowShaftIntensity: 0.82,
    windowShaftColor: '#ffcb85',
    lampGlowStrength: 0.36,
    monitorGlowStrength: 0.62,
    fridgeGlowStrength: 0.68,
    neonGlowStrength: 0.72,
  },
  {
    hour: 18.25,
    skyGradient: ['#1b1436', '#5e2752', '#bd4959', '#f29c50'],
    horizonGlow: '#ffd17a',
    celestialColor: '#ffcf73',
    celestialHaloColor: '#f56956',
    starIntensity: 0.16,
    skylineSilhouetteColor: '#19132b',
    skylineHighlightColor: '#522c4a',
    skylineWindowLitRatio: 0.62,
    skylineWindowColors: ['#ffca6b', '#5fe0d4', '#ff8773'],
    cloudColor: '#5c2d54',
    cloudHighlightColor: '#f59c62',
    ambientTintColor: '#361724',
    ambientTintAlpha: 0.14,
    windowShaftIntensity: 0.92,
    windowShaftColor: '#ff9d54',
    lampGlowStrength: 0.68,
    monitorGlowStrength: 0.82,
    fridgeGlowStrength: 0.82,
    neonGlowStrength: 0.92,
  },
  {
    hour: 20.25,
    skyGradient: ['#0b0e24', '#1c1d45', '#362759', '#61335e'],
    horizonGlow: '#91486b',
    celestialColor: '#e6efff',
    celestialHaloColor: '#7c8fd9',
    starIntensity: 0.74,
    skylineSilhouetteColor: '#0d0e1f',
    skylineHighlightColor: '#28264a',
    skylineWindowLitRatio: 0.88,
    skylineWindowColors: ['#f7c66b', '#5fe0d4', '#f28b79'],
    cloudColor: '#242147',
    cloudHighlightColor: '#543c6e',
    ambientTintColor: '#0e1129',
    ambientTintAlpha: 0.24,
    windowShaftIntensity: 0.28,
    windowShaftColor: '#8ba4ff',
    lampGlowStrength: 0.92,
    monitorGlowStrength: 0.92,
    fridgeGlowStrength: 0.9,
    neonGlowStrength: 0.98,
  },
  {
    hour: 24.0,
    skyGradient: ['#060814', '#0d1328', '#161e3d', '#23284f'],
    horizonGlow: '#2b3263',
    celestialColor: '#eef5ff',
    celestialHaloColor: '#7b9be0',
    starIntensity: 0.96,
    skylineSilhouetteColor: '#090c18',
    skylineHighlightColor: '#1b2442',
    skylineWindowLitRatio: 0.84,
    skylineWindowColors: ['#f7c66b', '#5fe0d4', '#f28b79'],
    cloudColor: '#161d36',
    cloudHighlightColor: '#2c3961',
    ambientTintColor: '#090f24',
    ambientTintAlpha: 0.28,
    windowShaftIntensity: 0.22,
    windowShaftColor: '#7ea6ff',
    lampGlowStrength: 0.94,
    monitorGlowStrength: 0.94,
    fridgeGlowStrength: 0.92,
    neonGlowStrength: 1.0,
  },
];

export function normalizeHourOfDay(hour: number): number {
  if (!Number.isFinite(hour)) {
    return TIME_OF_DAY_PRESET_HOURS.midnight;
  }
  const wrapped = ((hour % 24) + 24) % 24;
  return wrapped;
}

export function resolveHourOfDay(input: number | TimeOfDayPreset): number {
  if (typeof input === 'string') {
    return TIME_OF_DAY_PRESET_HOURS[input];
  }
  return normalizeHourOfDay(input);
}

function resolveSemanticPhase(hour: number): TimeOfDayPreset {
  if (hour >= 5.5 && hour < 10.0) return 'morning';
  if (hour >= 10.0 && hour < 16.75) return 'daylight';
  if (hour >= 16.75 && hour < 20.25) return 'golden_hour';
  return 'midnight';
}

function lerpNumber(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

export function getTimeOfDayLighting(
  hourOrPreset: number | TimeOfDayPreset = 'midnight',
): TimeOfDayLighting {
  const hour = resolveHourOfDay(hourOrPreset);

  let startFrame = LIGHTING_KEYFRAMES[0] ?? DEFAULT_MIDNIGHT_FRAME;
  let endFrame = LIGHTING_KEYFRAMES[LIGHTING_KEYFRAMES.length - 1] ?? DEFAULT_MIDNIGHT_FRAME;

  for (let i = 0; i < LIGHTING_KEYFRAMES.length - 1; i += 1) {
    const a = LIGHTING_KEYFRAMES[i];
    const b = LIGHTING_KEYFRAMES[i + 1];
    if (a && b && hour >= a.hour && hour <= b.hour) {
      startFrame = a;
      endFrame = b;
      break;
    }
  }

  const span = Math.max(0.0001, endFrame.hour - startFrame.hour);
  const t = clamp01((hour - startFrame.hour) / span);

  const isDaySun = hour >= 6.0 && hour <= 19.25;
  const celestialBody: 'sun' | 'moon' = isDaySun ? 'sun' : 'moon';
  const arcProgress = isDaySun
    ? clamp01((hour - 6.0) / 13.25)
    : clamp01(((hour >= 19.25 ? hour - 19.25 : hour + 4.75) / 10.75));
  const celestialX = 0.14 + arcProgress * 0.72;
  const celestialY = 0.82 - Math.sin(arcProgress * Math.PI) * 0.62;

  return {
    hourOfDay: hour,
    phase: resolveSemanticPhase(hour),
    skyGradient: [
      mixHexColors(startFrame.skyGradient[0], endFrame.skyGradient[0], t),
      mixHexColors(startFrame.skyGradient[1], endFrame.skyGradient[1], t),
      mixHexColors(startFrame.skyGradient[2], endFrame.skyGradient[2], t),
      mixHexColors(startFrame.skyGradient[3], endFrame.skyGradient[3], t),
    ],
    horizonGlow: mixHexColors(startFrame.horizonGlow, endFrame.horizonGlow, t),
    celestialBody,
    celestialX,
    celestialY,
    celestialColor: mixHexColors(startFrame.celestialColor, endFrame.celestialColor, t),
    celestialHaloColor: mixHexColors(startFrame.celestialHaloColor, endFrame.celestialHaloColor, t),
    starIntensity: lerpNumber(startFrame.starIntensity, endFrame.starIntensity, t),
    skylineSilhouetteColor: mixHexColors(
      startFrame.skylineSilhouetteColor,
      endFrame.skylineSilhouetteColor,
      t,
    ),
    skylineHighlightColor: mixHexColors(
      startFrame.skylineHighlightColor,
      endFrame.skylineHighlightColor,
      t,
    ),
    skylineWindowLitRatio: lerpNumber(
      startFrame.skylineWindowLitRatio,
      endFrame.skylineWindowLitRatio,
      t,
    ),
    skylineWindowColors: [
      mixHexColors(startFrame.skylineWindowColors[0], endFrame.skylineWindowColors[0], t),
      mixHexColors(startFrame.skylineWindowColors[1], endFrame.skylineWindowColors[1], t),
      mixHexColors(startFrame.skylineWindowColors[2], endFrame.skylineWindowColors[2], t),
    ],
    cloudColor: mixHexColors(startFrame.cloudColor, endFrame.cloudColor, t),
    cloudHighlightColor: mixHexColors(
      startFrame.cloudHighlightColor,
      endFrame.cloudHighlightColor,
      t,
    ),
    cloudDriftOffset: hour / 24,
    ambientTintColor: mixHexColors(startFrame.ambientTintColor, endFrame.ambientTintColor, t),
    ambientTintAlpha: lerpNumber(startFrame.ambientTintAlpha, endFrame.ambientTintAlpha, t),
    windowShaftIntensity: lerpNumber(
      startFrame.windowShaftIntensity,
      endFrame.windowShaftIntensity,
      t,
    ),
    windowShaftColor: mixHexColors(startFrame.windowShaftColor, endFrame.windowShaftColor, t),
    lampGlowStrength: lerpNumber(startFrame.lampGlowStrength, endFrame.lampGlowStrength, t),
    monitorGlowStrength: lerpNumber(
      startFrame.monitorGlowStrength,
      endFrame.monitorGlowStrength,
      t,
    ),
    fridgeGlowStrength: lerpNumber(startFrame.fridgeGlowStrength, endFrame.fridgeGlowStrength, t),
    neonGlowStrength: lerpNumber(startFrame.neonGlowStrength, endFrame.neonGlowStrength, t),
  };
}

// ============================================================================
// Three-Plane Isometric Shading (Slynyrd Warm-Light / Cool-Indigo Shadow)
// ============================================================================

export interface ThreePlaneShade {
  readonly top: string;
  readonly left: string;
  readonly right: string;
  readonly rim: string;
  readonly shadow: string;
}

interface HslColor {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

function rgbToHsl(rgb: RgbColor): HslColor {
  const r = clamp01(rgb.r / 255);
  const g = clamp01(rgb.g / 255);
  const b = clamp01(rgb.b / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }

  return { h: (h / 6) * 360, s, l };
}

function hueToChannel(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(hsl: HslColor): RgbColor {
  const h = (((hsl.h % 360) + 360) % 360) / 360;
  const s = clamp01(hsl.s);
  const l = clamp01(hsl.l);

  if (s === 0) {
    const byte = Math.round(l * 255);
    return { r: byte, g: byte, b: byte };
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hueToChannel(p, q, h + 1 / 3) * 255),
    g: Math.round(hueToChannel(p, q, h) * 255),
    b: Math.round(hueToChannel(p, q, h - 1 / 3) * 255),
  };
}

function srgbToLinear(channelByte: number): number {
  const c = clamp01(channelByte / 255);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function getRelativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  return (
    0.2126 * srgbToLinear(rgb.r) +
    0.7152 * srgbToLinear(rgb.g) +
    0.0722 * srgbToLinear(rgb.b)
  );
}

/**
 * Derives a cohesive 3-plane isometric shading ramp from a base hex color:
 * - `top`: +18% lightness with a subtle warm shift
 * - `left`: NE-facing lit midtone plane (normalized base color)
 * - `right`: NW-facing shaded plane (-22% lightness, hue-shifted toward cool indigo/slate)
 * - `rim`: crisp 1px specular highlight edge
 * - `shadow`: deep cool contact AO tint
 */
export function deriveThreePlaneShade(hex: string): ThreePlaneShade {
  const baseRgb = hexToRgb(hex);
  const left = rgbToHex(baseRgb);
  const baseHsl = rgbToHsl(baseRgb);
  const leftLum = getRelativeLuminance(left);

  // Top face: warm-shifted highlight (+18% lightness)
  const warmHintRgb = hexToRgb(mixHexColors(left, '#ffe09e', 0.14));
  const warmHsl = rgbToHsl(warmHintRgb);
  let topL = baseHsl.l > 0.82 ? baseHsl.l + (1 - baseHsl.l) * 0.65 : Math.min(0.97, baseHsl.l + 0.18);
  let top = rgbToHex(hslToRgb({ h: warmHsl.h, s: warmHsl.s, l: topL }));
  for (let i = 0; i < 4 && getRelativeLuminance(top) <= leftLum && topL < 0.99; i += 1) {
    topL = Math.min(0.99, topL + (1 - topL) * 0.45);
    top = rgbToHex(hslToRgb({ h: warmHsl.h, s: warmHsl.s, l: topL }));
  }

  // Right (NW-facing) shaded plane: -22% lightness shifted toward cool indigo/slate
  const coolHintRgb = hexToRgb(mixHexColors(left, '#1c2a5c', 0.28));
  const coolHsl = rgbToHsl(coolHintRgb);
  let rightL =
    baseHsl.l >= 0.28 ? Math.max(0.05, baseHsl.l - 0.22) : Math.max(0.03, baseHsl.l * 0.48);
  const rightS = Math.max(coolHsl.s, 0.22);
  let right = rgbToHex(hslToRgb({ h: coolHsl.h, s: rightS, l: rightL }));
  for (let i = 0; i < 4 && getRelativeLuminance(right) >= leftLum && rightL > 0.01; i += 1) {
    rightL = Math.max(0.01, rightL * 0.72);
    right = rgbToHex(hslToRgb({ h: coolHsl.h, s: rightS, l: rightL }));
  }

  const rim = mixHexColors(top, '#fff8eb', 0.42);

  return {
    top,
    left,
    right,
    rim,
    shadow: 'rgba(7, 10, 22, 0.48)',
  };
}
