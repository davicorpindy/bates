/**
 * Seeded procedural modular paper-doll avatar composer & multi-frame Canvas 2D
 * renderer (6 skins × 10 hairstyles × 9 hair colors × 8 outfits × 8 colorways
 * × 8 accessories × department badges & desk quirks).
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

import type { AgentIdentity, AvatarConfig } from '@bureauhaus/core';
import {
  STUDIO_PALETTE,
  type StudioDepartmentId,
  drawPixelRect,
  getDepartmentRamp,
  hexWithAlpha,
  isStudioDepartmentId,
  type PixelBounds,
  type PixelCanvasContext,
} from './palette.js';

export const AVATAR_SPRITE_WIDTH = 24;
export const AVATAR_SPRITE_HEIGHT = 32;
export const AVATAR_ANCHOR_OFFSET_X = 12;
export const AVATAR_ANCHOR_OFFSET_Y = 29;

export const SKIN_TONE_IDS = [
  'porcelain',
  'warm_ivory',
  'golden_tan',
  'terracotta',
  'espresso',
  'deep_umbra',
] as const;

export type SkinToneId = (typeof SKIN_TONE_IDS)[number];

export const HAIR_STYLE_IDS = [
  'undercut',
  'bob',
  'curly_fro',
  'ponytail',
  'messy_sweep',
  'buzz',
  'twin_buns',
  'long_wave',
  'mohawk',
  'parted',
] as const;

export type HairStyleId = (typeof HAIR_STYLE_IDS)[number];

export const HAIR_COLOR_IDS = [
  'obsidian',
  'chestnut',
  'auburn',
  'honey_blonde',
  'silver_ash',
  'teal_dye',
  'coral_pink',
  'lavender',
  'midnight_blue',
] as const;

export type HairColorId = (typeof HAIR_COLOR_IDS)[number];

export const OUTFIT_IDS = [
  'tech_hoodie',
  'bomber_jacket',
  'cardigan',
  'studio_apron',
  'mockneck',
  'flannel',
  'crewneck',
  'blazer',
] as const;

export type OutfitId = (typeof OUTFIT_IDS)[number];

export const OUTFIT_COLORWAY_IDS = [
  'slate',
  'forest',
  'terracotta',
  'ochre',
  'cobalt',
  'plum',
  'cream',
  'charcoal',
] as const;

export type OutfitColorwayId = (typeof OUTFIT_COLORWAY_IDS)[number];

export const ACCESSORY_IDS = [
  'none',
  'round_glasses',
  'shades',
  'studio_headphones',
  'beanie',
  'cap',
  'coffee_mug',
  'scarf',
] as const;

export type AccessoryId = (typeof ACCESSORY_IDS)[number];

export const DESK_COMPANION_IDS = [
  'none',
  'pixel_cat',
  'mini_cactus',
  'rubber_duck',
  'vinyl_toy',
  'boba_cup',
] as const;

export type DeskCompanionId = (typeof DESK_COMPANION_IDS)[number];

export const AVATAR_STATES = [
  'idle',
  'walk',
  'type',
  'read',
  'blocked',
  'celebrate',
] as const;

export type AvatarState = (typeof AVATAR_STATES)[number];

export const AVATAR_DIRECTIONS = ['down', 'up', 'left', 'right'] as const;

export type AvatarDirection = (typeof AVATAR_DIRECTIONS)[number];

export interface ResolvedAvatarConfig {
  readonly seed: string;
  readonly skin: SkinToneId;
  readonly hair: HairStyleId;
  readonly hair_color: HairColorId;
  readonly outfit: OutfitId;
  readonly outfit_colorway: OutfitColorwayId;
  readonly accessory: AccessoryId;
  readonly badge: StudioDepartmentId | null;
  readonly quirk: DeskCompanionId;
  readonly eye_color: string;
}

export interface ComposeAvatarOverrides extends Partial<AvatarConfig> {
  readonly outfit_colorway?: string | undefined;
  readonly departmentId?: string | null | undefined;
  readonly quirk?: string | undefined;
}

export interface AvatarRenderOptions {
  readonly bounds?: PixelBounds | undefined;
  readonly monitorGlowColor?: string | undefined;
}

interface SkinRamp {
  readonly base: string;
  readonly shadow: string;
  readonly highlight: string;
  readonly blush: string;
}

const SKIN_TONES: Readonly<Record<SkinToneId, SkinRamp>> = {
  porcelain: { base: '#f7d8c6', shadow: '#d9ad98', highlight: '#ffede0', blush: '#f0a599' },
  warm_ivory: { base: '#edc2a1', shadow: '#c99673', highlight: '#fae0c8', blush: '#e69783' },
  golden_tan: { base: '#d99e73', shadow: '#b3754d', highlight: '#edb98e', blush: '#d47c6a' },
  terracotta: { base: '#b87652', shadow: '#8c5135', highlight: '#cf8e69', blush: '#b55b4e' },
  espresso: { base: '#7d4b34', shadow: '#573121', highlight: '#996247', blush: '#8f4742' },
  deep_umbra: { base: '#4d2e23', shadow: '#331c15', highlight: '#694335', blush: '#6e3435' },
};

interface HairRamp {
  readonly shadow: string;
  readonly base: string;
  readonly highlight: string;
}

const HAIR_COLORS: Readonly<Record<HairColorId, HairRamp>> = {
  obsidian: { shadow: '#141521', base: '#212436', highlight: '#3c4361' },
  chestnut: { shadow: '#331d16', base: '#543124', highlight: '#7a4b38' },
  auburn: { shadow: '#54201a', base: '#8c3b2b', highlight: '#ba5a3f' },
  honey_blonde: { shadow: '#876028', base: '#bf903d', highlight: '#e8c166' },
  silver_ash: { shadow: '#6b758a', base: '#a5b1c7', highlight: '#dce5f2' },
  teal_dye: { shadow: '#134d4a', base: '#238c82', highlight: '#5cd6c7' },
  coral_pink: { shadow: '#782c36', base: '#c95965', highlight: '#f2949b' },
  lavender: { shadow: '#483b7a', base: '#7e6bc2', highlight: '#b8abf2' },
  midnight_blue: { shadow: '#16254a', base: '#2a4a87', highlight: '#5780c4' },
};

interface OutfitRamp {
  readonly deep: string;
  readonly base: string;
  readonly light: string;
  readonly trim: string;
}

const OUTFIT_COLORWAYS: Readonly<Record<OutfitColorwayId, OutfitRamp>> = {
  slate: { deep: '#1e2430', base: '#2e374a', light: '#475470', trim: '#9aa7bf' },
  forest: { deep: '#18332c', base: '#254f43', light: '#3b7362', trim: '#c7d9c3' },
  terracotta: { deep: '#4d241c', base: '#7d3b2c', light: '#a65440', trim: '#ebd7c3' },
  ochre: { deep: '#543c15', base: '#8a6423', light: '#b88a35', trim: '#fae4b4' },
  cobalt: { deep: '#1c2b4d', base: '#2c4678', light: '#4468a6', trim: '#c7dcf5' },
  plum: { deep: '#362145', base: '#57366e', light: '#7d5299', trim: '#e0cef0' },
  cream: { deep: '#7d7468', base: '#b5aa99', light: '#dcd2c1', trim: '#2b303b' },
  charcoal: { deep: '#14161c', base: '#222630', light: '#363d4d', trim: '#2bb3a3' },
};

const EYE_COLORS: readonly [string, ...string[]] = [
  '#191e2b',
  '#2d4d48',
  '#4f3728',
  '#2c4678',
  '#523a69',
];

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickFromTuple<T>(items: readonly [T, ...T[]], rng: () => number): T {
  const raw = rng();
  const safeUnit = Number.isFinite(raw) ? Math.max(0, Math.min(0.999999, raw)) : 0;
  const idx = Math.floor(safeUnit * items.length);
  return items[idx] ?? items[0];
}

function matchTupleValue<T extends string>(
  items: readonly T[],
  candidate: string | null | undefined,
): T | null {
  if (!candidate) return null;
  const normalized = candidate.trim().toLowerCase();
  for (const item of items) {
    if (item === normalized) {
      return item;
    }
  }
  return null;
}

function resolveBadge(
  badgeOverride: string | null | undefined,
  departmentId: string | null | undefined,
  rng: () => number,
): StudioDepartmentId | null {
  if (badgeOverride === null) return null;
  if (badgeOverride !== undefined) {
    const clean = badgeOverride.trim().toLowerCase();
    if (isStudioDepartmentId(clean)) {
      return clean;
    }
  }
  if (departmentId !== undefined && departmentId !== null) {
    const clean = departmentId.trim().toLowerCase();
    if (isStudioDepartmentId(clean)) {
      return clean;
    }
  }
  const defaults: readonly [StudioDepartmentId, ...StudioDepartmentId[]] = [
    'core',
    'qa',
    'art',
    'sound',
    'release',
  ];
  return pickFromTuple(defaults, rng);
}

export function composeAvatarConfig(
  agentId: string,
  overrides: ComposeAvatarOverrides = {},
): ResolvedAvatarConfig {
  const seed = agentId.trim().length > 0 ? agentId.trim() : 'bureauhaus-agent';
  const rng = createMulberry32(fnv1a32(seed));

  const rolledSkin = pickFromTuple(SKIN_TONE_IDS, rng);
  const rolledHair = pickFromTuple(HAIR_STYLE_IDS, rng);
  const rolledHairColor = pickFromTuple(HAIR_COLOR_IDS, rng);
  const rolledOutfit = pickFromTuple(OUTFIT_IDS, rng);
  const rolledColorway = pickFromTuple(OUTFIT_COLORWAY_IDS, rng);
  const rolledAccessory = pickFromTuple(ACCESSORY_IDS, rng);
  const rolledQuirk = pickFromTuple(DESK_COMPANION_IDS, rng);
  const rolledEye = pickFromTuple(EYE_COLORS, rng);
  const rolledBadge = resolveBadge(overrides.badge, overrides.departmentId, rng);

  return {
    seed,
    skin: matchTupleValue(SKIN_TONE_IDS, overrides.skin) ?? rolledSkin,
    hair: matchTupleValue(HAIR_STYLE_IDS, overrides.hair) ?? rolledHair,
    hair_color: matchTupleValue(HAIR_COLOR_IDS, overrides.hair_color) ?? rolledHairColor,
    outfit: matchTupleValue(OUTFIT_IDS, overrides.outfit) ?? rolledOutfit,
    outfit_colorway:
      matchTupleValue(OUTFIT_COLORWAY_IDS, overrides.outfit_colorway) ?? rolledColorway,
    accessory:
      overrides.accessory === null
        ? 'none'
        : (matchTupleValue(ACCESSORY_IDS, overrides.accessory) ?? rolledAccessory),
    badge: rolledBadge,
    quirk: matchTupleValue(DESK_COMPANION_IDS, overrides.quirk) ?? rolledQuirk,
    eye_color: rolledEye,
  };
}

export function randomizeAvatarConfig(
  rng: () => number = () => Math.random(),
  departmentId?: string | null,
): ResolvedAvatarConfig {
  const sample = rng();
  const safeNum = Number.isFinite(sample) ? sample : 0.42;
  const syntheticSeed = `rand-${Math.floor(safeNum * 1_000_000_000).toString(36)}-${Math.floor(rng() * 1_000_000).toString(36)}`;

  const skin = pickFromTuple(SKIN_TONE_IDS, rng);
  const hair = pickFromTuple(HAIR_STYLE_IDS, rng);
  const hairColor = pickFromTuple(HAIR_COLOR_IDS, rng);
  const outfit = pickFromTuple(OUTFIT_IDS, rng);
  const colorway = pickFromTuple(OUTFIT_COLORWAY_IDS, rng);
  const accessory = pickFromTuple(ACCESSORY_IDS, rng);
  const quirk = pickFromTuple(DESK_COMPANION_IDS, rng);
  const eyeColor = pickFromTuple(EYE_COLORS, rng);
  const badge = resolveBadge(undefined, departmentId, rng);

  return {
    seed: syntheticSeed,
    skin,
    hair,
    hair_color: hairColor,
    outfit,
    outfit_colorway: colorway,
    accessory,
    badge,
    quirk,
    eye_color: eyeColor,
  };
}

function readStringField(obj: object, key: string): string | undefined {
  const val: unknown = Reflect.get(obj, key);
  return typeof val === 'string' ? val : undefined;
}

function readNullableStringField(obj: object, key: string): string | null | undefined {
  const val: unknown = Reflect.get(obj, key);
  if (val === null || typeof val === 'string') {
    return val;
  }
  return undefined;
}

export function resolveAgentAvatarConfig(agent: AgentIdentity): ResolvedAvatarConfig {
  let parsed: ComposeAvatarOverrides = {};
  try {
    const raw: unknown = JSON.parse(agent.avatar_config_json);
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      parsed = {
        skin: readStringField(raw, 'skin'),
        hair: readStringField(raw, 'hair'),
        hair_color: readStringField(raw, 'hair_color'),
        outfit: readStringField(raw, 'outfit'),
        accessory: readNullableStringField(raw, 'accessory'),
        badge: readNullableStringField(raw, 'badge'),
        outfit_colorway: readStringField(raw, 'outfit_colorway'),
        quirk: readStringField(raw, 'quirk'),
      };
    }
  } catch {
    parsed = {};
  }

  const seed = agent.avatar_seed.trim().length > 0 ? agent.avatar_seed : agent.id;
  return composeAvatarConfig(seed, {
    ...parsed,
    departmentId: agent.department_id,
  });
}

// ============================================================================
// Crisp 24x32 Multi-Frame Modular Avatar Renderer
// ============================================================================

export function renderAvatarFrame(
  ctx: PixelCanvasContext,
  x: number,
  y: number,
  scale: number,
  config: ResolvedAvatarConfig,
  state: AvatarState = 'idle',
  dir: AvatarDirection = 'down',
  frameTick = 0,
  options: AvatarRenderOptions = {},
): void {
  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  const safeX = Number.isFinite(x) ? Math.round(x) : 0;
  const safeY = Number.isFinite(y) ? Math.round(y) : 0;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  const spriteBounds: PixelBounds = {
    minX: Math.max(options.bounds?.minX ?? Number.NEGATIVE_INFINITY, safeX),
    minY: Math.max(options.bounds?.minY ?? Number.NEGATIVE_INFINITY, safeY),
    maxX: Math.min(
      options.bounds?.maxX ?? Number.POSITIVE_INFINITY,
      safeX + AVATAR_SPRITE_WIDTH * safeScale,
    ),
    maxY: Math.min(
      options.bounds?.maxY ?? Number.POSITIVE_INFINITY,
      safeY + AVATAR_SPRITE_HEIGHT * safeScale,
    ),
  };

  const px = (gx: number, gy: number, gw: number, gh: number, color: string) => {
    drawPixelRect(
      ctx,
      safeX + gx * safeScale,
      safeY + gy * safeScale,
      gw * safeScale,
      gh * safeScale,
      color,
      spriteBounds,
    );
  };

  const skin = SKIN_TONES[config.skin];
  const hair = HAIR_COLORS[config.hair_color];
  const outfit = OUTFIT_COLORWAYS[config.outfit_colorway];
  const deptRamp = getDepartmentRamp(config.badge);
  const outline = STUDIO_PALETTE.shell.outline;
  const shoeColor = '#1e222e';
  const shoeSole = '#d9d3c7';
  const pantColor = '#212736';
  const pantShadow = '#161a24';

  const walkStep = Math.floor(tick / 4) % 4;
  const celebrateStep = Math.floor(tick / 4) % 4;
  const idleBreath = Math.floor(tick / 16) % 2;

  let bodyOffsetY = 0;
  if (state === 'walk') {
    bodyOffsetY = walkStep === 1 || walkStep === 3 ? -1 : 0;
  } else if (state === 'celebrate') {
    const hops = [0, -2, -2, -1] as const;
    bodyOffsetY = hops[celebrateStep] ?? -1;
  } else if (state === 'type') {
    bodyOffsetY = 1;
  } else if (state === 'idle') {
    bodyOffsetY = idleBreath === 1 ? -1 : 0;
  }

  const headY = 8 + bodyOffsetY;
  const torsoY = 17 + bodyOffsetY;
  const legsY = 23 + (state === 'celebrate' ? bodyOffsetY : 0);

  // Ground ambient shadow (shrinks slightly during celebrate hop)
  const shadowW = state === 'celebrate' && bodyOffsetY <= -2 ? 8 : 10;
  const shadowX = 12 - Math.floor(shadowW / 2);
  px(shadowX, 29, shadowW, 2, 'rgba(6, 7, 12, 0.48)');
  px(shadowX + 1, 29, shadowW - 2, 1, 'rgba(6, 7, 12, 0.65)');

  // 1. Legs & Sneakers
  const drawLegs = () => {
    if (state === 'type') {
      // Seated tucked legs
      px(8, 24, 3, 4, pantColor);
      px(13, 24, 3, 4, pantColor);
      px(8, 28, 3, 2, shoeColor);
      px(13, 28, 3, 2, shoeColor);
      px(8, 29, 3, 1, shoeSole);
      px(13, 29, 3, 1, shoeSole);
      return;
    }

    let leftShiftY = 0;
    let rightShiftY = 0;
    let leftShiftX = 0;
    let rightShiftX = 0;

    if (state === 'walk') {
      if (dir === 'left' || dir === 'right') {
        const stride = [1, 0, -1, 0] as const;
        const delta = stride[walkStep] ?? 0;
        leftShiftX = delta * 2;
        rightShiftX = -delta * 2;
      } else {
        leftShiftY = walkStep === 0 ? -1 : 0;
        rightShiftY = walkStep === 2 ? -1 : 0;
      }
    }

    const lx = 9 + leftShiftX;
    const rx = 13 + rightShiftX;
    px(lx, legsY + leftShiftY, 2, 4, pantColor);
    px(lx, legsY + leftShiftY + 4, 2, 2, shoeColor);
    px(lx, legsY + leftShiftY + 5, 2, 1, shoeSole);

    px(rx, legsY + rightShiftY, 2, 4, pantShadow);
    px(rx, legsY + rightShiftY + 4, 2, 2, shoeColor);
    px(rx, legsY + rightShiftY + 5, 2, 1, shoeSole);
  };

  drawLegs();

  // 2. Torso & Studio Outfit Details
  px(7, torsoY, 10, 7, outline);
  px(8, torsoY, 8, 6, outfit.base);
  px(8, torsoY, 8, 1, outfit.light);
  px(8, torsoY + 5, 8, 1, outfit.deep);

  if (dir !== 'up') {
    switch (config.outfit) {
      case 'tech_hoodie':
        px(10, torsoY + 1, 4, 2, outfit.light);
        px(11, torsoY + 2, 1, 3, outfit.trim);
        px(13, torsoY + 2, 1, 3, outfit.trim);
        break;
      case 'bomber_jacket':
        px(11, torsoY + 1, 2, 5, outfit.trim);
        px(9, torsoY + 1, 1, 4, outfit.deep);
        px(14, torsoY + 1, 1, 4, outfit.deep);
        break;
      case 'cardigan':
        px(10, torsoY + 1, 4, 5, STUDIO_PALETTE.cream.light);
        px(11, torsoY + 2, 2, 1, outfit.deep);
        px(11, torsoY + 4, 2, 1, outfit.deep);
        break;
      case 'studio_apron':
        px(9, torsoY + 1, 6, 5, STUDIO_PALETTE.cream.mid);
        px(10, torsoY + 3, 4, 2, outfit.deep);
        break;
      case 'mockneck':
        px(10, torsoY - 1, 4, 2, outfit.light);
        px(11, torsoY + 1, 2, 1, outfit.trim);
        break;
      case 'flannel':
        px(9, torsoY + 1, 2, 4, outfit.deep);
        px(13, torsoY + 1, 2, 4, outfit.deep);
        px(8, torsoY + 3, 8, 1, outfit.trim);
        break;
      case 'crewneck':
        px(10, torsoY, 4, 1, outfit.trim);
        px(10, torsoY + 2, 4, 2, deptRamp.base);
        break;
      case 'blazer':
        px(10, torsoY + 1, 4, 4, STUDIO_PALETTE.cream.bright);
        px(11, torsoY + 1, 2, 4, deptRamp.shadow);
        break;
    }

    // Department chest badge pin
    if (config.badge) {
      px(14, torsoY + 2, 1, 1, deptRamp.highlight);
      px(14, torsoY + 3, 1, 1, deptRamp.base);
    }
  } else {
    // Back of outfit
    if (config.outfit === 'tech_hoodie') {
      px(9, torsoY, 6, 2, outfit.deep);
    } else if (config.outfit === 'studio_apron') {
      px(10, torsoY + 2, 4, 1, STUDIO_PALETTE.cream.mid);
    }
  }

  // 3. Animated Arms & Held Mug
  const drawArms = () => {
    if (state === 'celebrate') {
      // Both arms raised triumphantly
      px(6, torsoY - 4, 2, 5, outfit.light);
      px(6, torsoY - 5, 2, 1, skin.base);
      px(16, torsoY - 4, 2, 5, outfit.light);
      px(16, torsoY - 5, 2, 1, skin.base);
      return;
    }

    if (state === 'type') {
      const leftUp = tick % 8 < 4;
      px(6, torsoY + 1 + (leftUp ? 0 : 1), 2, 4, outfit.base);
      px(6, torsoY + 4 + (leftUp ? 0 : 1), 2, 1, skin.base);
      px(16, torsoY + 1 + (leftUp ? 1 : 0), 2, 4, outfit.base);
      px(16, torsoY + 4 + (leftUp ? 1 : 0), 2, 1, skin.base);
      return;
    }

    if (state === 'blocked') {
      // Hands-on-hips confused stance
      px(6, torsoY + 1, 2, 3, outfit.base);
      px(7, torsoY + 3, 1, 2, skin.base);
      px(16, torsoY + 1, 2, 3, outfit.base);
      px(16, torsoY + 3, 1, 2, skin.base);
      return;
    }

    let leftArmY = 0;
    let rightArmY = 0;
    if (state === 'walk') {
      const swing = [1, 0, -1, 0] as const;
      leftArmY = swing[walkStep] ?? 0;
      rightArmY = -(swing[walkStep] ?? 0);
    }

    px(6, torsoY + 1 + leftArmY, 2, 4, outfit.base);
    px(6, torsoY + 5 + leftArmY, 2, 1, skin.base);

    const sipLift =
      config.accessory === 'coffee_mug' && state === 'idle' && tick % 40 >= 28 ? -2 : 0;
    px(16, torsoY + 1 + rightArmY + sipLift, 2, 4, outfit.base);
    px(16, torsoY + 5 + rightArmY + sipLift, 2, 1, skin.base);

    if (config.accessory === 'coffee_mug' && dir !== 'up') {
      px(17, torsoY + 4 + rightArmY + sipLift, 2, 2, STUDIO_PALETTE.cream.bright);
      px(19, torsoY + 4 + rightArmY + sipLift, 1, 1, STUDIO_PALETTE.cream.mid);
      if (Math.floor(tick / 6) % 2 === 0) {
        px(18, torsoY + 2 + rightArmY + sipLift, 1, 1, hexWithAlpha('#fff8eb', 0.65));
      }
    }
  };

  drawArms();

  // Optional scarf collar wrap
  if (config.accessory === 'scarf') {
    px(8, torsoY, 8, 2, deptRamp.base);
    px(9, torsoY + 1, 2, 3, deptRamp.light);
    px(10, torsoY, 4, 1, deptRamp.highlight);
  }

  // 4. Head, Shading & Expressive Face
  px(7, headY, 10, 9, outline);
  px(8, headY + 1, 8, 7, skin.base);
  px(8, headY + 7, 8, 1, skin.shadow); // chin shadow

  const isBlinking = tick % 96 >= 93;
  const readGlance =
    state === 'read' ? ([-1, 0, 1][Math.floor(tick / 14) % 3] ?? 0) : 0;

  if (dir === 'down') {
    px(9, headY + 6, 1, 1, skin.blush);
    px(14, headY + 6, 1, 1, skin.blush);

    if (isBlinking) {
      px(9, headY + 5, 2, 1, skin.shadow);
      px(13, headY + 5, 2, 1, skin.shadow);
    } else {
      const gx = Math.max(0, Math.min(1, readGlance));
      px(9 + gx, headY + 4, 1, 2, config.eye_color);
      px(14 + gx, headY + 4, 1, 2, config.eye_color);
      px(9 + gx, headY + 4, 1, 1, '#fff8eb');
      px(14 + gx, headY + 4, 1, 1, '#fff8eb');
    }
  } else if (dir === 'left') {
    px(8, headY + 6, 1, 1, skin.blush);
    if (isBlinking) {
      px(9, headY + 5, 2, 1, skin.shadow);
    } else {
      px(9, headY + 4, 1, 2, config.eye_color);
      px(9, headY + 4, 1, 1, '#fff8eb');
    }
    px(15, headY + 4, 1, 2, skin.shadow); // back ear shadow
  } else if (dir === 'right') {
    px(15, headY + 6, 1, 1, skin.blush);
    if (isBlinking) {
      px(13, headY + 5, 2, 1, skin.shadow);
    } else {
      px(14, headY + 4, 1, 2, config.eye_color);
      px(14, headY + 4, 1, 1, '#fff8eb');
    }
    px(8, headY + 4, 1, 2, skin.shadow);
  }

  // Subtle cyan monitor screen glow across face when typing
  if (state === 'type' && dir !== 'up') {
    const glowColor = options.monitorGlowColor ?? STUDIO_PALETTE.screen.cyan;
    const flicker = tick % 10 < 5 ? 0.28 : 0.16;
    px(9, headY + 3, 6, 4, hexWithAlpha(glowColor, flicker));
  }

  // 5. 10 Distinct Modular Hairstyles
  const drawHair = () => {
    const hBounce = state === 'walk' && walkStep % 2 === 1 ? -1 : 0;

    if (dir === 'up') {
      // Back of head hair coverage
      px(7, headY - 1, 10, 8, hair.base);
      px(8, headY - 1, 8, 2, hair.highlight);
      px(8, headY + 5, 8, 2, hair.shadow);
    } else {
      // Base crown
      px(8, headY - 1, 8, 2, hair.base);
      px(9, headY - 1, 5, 1, hair.highlight);
    }

    switch (config.hair) {
      case 'undercut':
        px(8, headY - 2, 7, 2, hair.highlight);
        px(7, headY + 1, 1, 3, hair.shadow);
        px(16, headY + 1, 1, 3, hair.shadow);
        break;
      case 'bob':
        px(7, headY, 1, 8, hair.base);
        px(16, headY, 1, 8, hair.base);
        px(8, headY + 1, 8, 2, hair.base);
        break;
      case 'curly_fro':
        px(6, headY - 3, 12, 4, hair.base);
        px(7, headY - 3, 10, 2, hair.highlight);
        px(6, headY + 1, 2, 5, hair.shadow);
        px(16, headY + 1, 2, 5, hair.shadow);
        break;
      case 'ponytail':
        px(8, headY, 8, 2, hair.base);
        if (dir === 'left') {
          px(15, headY + 2 + hBounce, 3, 5, hair.shadow);
          px(16, headY + 3 + hBounce, 2, 3, hair.base);
        } else if (dir === 'right') {
          px(6, headY + 2 + hBounce, 3, 5, hair.shadow);
          px(6, headY + 3 + hBounce, 2, 3, hair.base);
        } else {
          px(10, headY + 2 + hBounce, 4, 6, hair.shadow);
          px(11, headY + 3 + hBounce, 2, 4, hair.highlight);
        }
        break;
      case 'messy_sweep':
        px(7, headY - 2, 9, 3, hair.base);
        px(8, headY + 1, 5, 2, hair.highlight);
        px(15, headY, 2, 4, hair.shadow);
        break;
      case 'buzz':
        px(8, headY, 8, 1, hair.shadow);
        px(8, headY - 1, 8, 1, hair.base);
        break;
      case 'twin_buns':
        px(6, headY - 3 + hBounce, 3, 3, hair.base);
        px(7, headY - 3 + hBounce, 1, 1, hair.highlight);
        px(15, headY - 3 + hBounce, 3, 3, hair.base);
        px(16, headY - 3 + hBounce, 1, 1, hair.highlight);
        break;
      case 'long_wave':
        px(7, headY, 1, 11 + hBounce, hair.base);
        px(16, headY, 1, 11 + hBounce, hair.base);
        px(6, headY + 4 + hBounce, 1, 6, hair.shadow);
        px(17, headY + 4 + hBounce, 1, 6, hair.shadow);
        break;
      case 'mohawk':
        px(10, headY - 4, 4, 5, hair.base);
        px(11, headY - 4, 2, 3, hair.highlight);
        break;
      case 'parted':
        px(8, headY, 4, 2, hair.base);
        px(13, headY, 3, 2, hair.shadow);
        px(7, headY + 1, 1, 4, hair.base);
        px(16, headY + 1, 1, 4, hair.base);
        break;
    }
  };

  drawHair();

  // 6. Eyewear & Headgear Accessories
  if (config.accessory === 'round_glasses' && dir !== 'up') {
    px(8, headY + 4, 3, 2, STUDIO_PALETTE.steel.shadow);
    px(13, headY + 4, 3, 2, STUDIO_PALETTE.steel.shadow);
    px(11, headY + 4, 2, 1, STUDIO_PALETTE.steel.light);
    px(9, headY + 4, 1, 1, hexWithAlpha('#d8fbff', 0.6));
    px(14, headY + 4, 1, 1, hexWithAlpha('#d8fbff', 0.6));
  } else if (config.accessory === 'shades' && dir !== 'up') {
    px(8, headY + 4, 3, 2, '#0c0e14');
    px(13, headY + 4, 3, 2, '#0c0e14');
    px(11, headY + 4, 2, 1, '#1d222e');
    px(9, headY + 4, 1, 1, '#78cee0');
    px(14, headY + 4, 1, 1, '#78cee0');
  } else if (config.accessory === 'studio_headphones') {
    px(7, headY - 2, 10, 1, STUDIO_PALETTE.steel.mid);
    px(6, headY + 2, 2, 4, STUDIO_PALETTE.slate.deep);
    px(6, headY + 3, 1, 2, deptRamp.base);
    px(16, headY + 2, 2, 4, STUDIO_PALETTE.slate.deep);
    px(17, headY + 3, 1, 2, deptRamp.base);
  } else if (config.accessory === 'beanie') {
    px(7, headY - 3, 10, 4, deptRamp.shadow);
    px(8, headY - 3, 8, 2, deptRamp.base);
    px(7, headY, 10, 1, deptRamp.light);
  } else if (config.accessory === 'cap') {
    px(7, headY - 2, 10, 3, outfit.deep);
    px(8, headY - 2, 8, 1, outfit.light);
    if (dir === 'left') {
      px(5, headY, 4, 1, outfit.base);
    } else if (dir === 'right') {
      px(15, headY, 4, 1, outfit.base);
    } else if (dir === 'down') {
      px(7, headY + 1, 10, 1, outfit.base);
    }
  }

  // 7. Blocked Floating Pixel Speech Bubble (? / !) strictly inside [0, 24) x [0, 32)
  if (state === 'blocked') {
    const floatY = Math.floor(tick / 10) % 2;
    const bx = 14;
    const by = floatY;
    const isAlt = Math.floor(tick / 16) % 2 === 1;
    const glyphColor = isAlt ? '#e07a63' : '#e0a63e';

    px(bx, by, 9, 8, outline);
    px(bx + 1, by + 1, 7, 6, STUDIO_PALETTE.cream.bright);
    // Bubble tail pointer
    px(bx + 1, by + 8, 2, 1, outline);
    px(bx + 1, by + 8, 1, 1, STUDIO_PALETTE.cream.bright);

    if (isAlt) {
      // ! exclamation mark
      px(bx + 4, by + 2, 1, 2, glyphColor);
      px(bx + 4, by + 5, 1, 1, glyphColor);
    } else {
      // ? question mark
      px(bx + 3, by + 2, 3, 1, glyphColor);
      px(bx + 5, by + 3, 1, 1, glyphColor);
      px(bx + 4, by + 4, 1, 1, glyphColor);
      px(bx + 4, by + 6, 1, 1, glyphColor);
    }
  }

  // 8. Celebrate Confetti & Sparkles strictly inside [0, 24) x [0, 16)
  if (state === 'celebrate') {
    const phase = Math.floor(tick / 3) % 4;
    const confettiCoords: readonly [number, number, string][] = [
      [3, (2 + phase) % 7, deptRamp.base],
      [20, (3 + phase) % 7, deptRamp.highlight],
      [5, (8 - phase), '#e0a63e'],
      [19, (9 - phase), '#2bb3a3'],
      [11, phase % 3, '#e07a63'],
    ];
    for (const [cx, cy, col] of confettiCoords) {
      px(cx, Math.max(0, cy), 1, 1, col);
    }
  }
}

export const DESK_COMPANION_SIZE = 8;

/**
 * Renders an agent's optional desk companion quirk inside an 8x8 pixel box.
 */
export function renderDeskCompanion(
  ctx: PixelCanvasContext,
  quirk: DeskCompanionId,
  x: number,
  y: number,
  scale = 1,
  frameTick = 0,
  bounds?: PixelBounds,
): void {
  if (quirk === 'none') return;

  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  const safeX = Number.isFinite(x) ? Math.round(x) : 0;
  const safeY = Number.isFinite(y) ? Math.round(y) : 0;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  const boxBounds: PixelBounds = {
    minX: Math.max(bounds?.minX ?? Number.NEGATIVE_INFINITY, safeX),
    minY: Math.max(bounds?.minY ?? Number.NEGATIVE_INFINITY, safeY),
    maxX: Math.min(
      bounds?.maxX ?? Number.POSITIVE_INFINITY,
      safeX + DESK_COMPANION_SIZE * safeScale,
    ),
    maxY: Math.min(
      bounds?.maxY ?? Number.POSITIVE_INFINITY,
      safeY + DESK_COMPANION_SIZE * safeScale,
    ),
  };

  const px = (gx: number, gy: number, gw: number, gh: number, color: string) => {
    drawPixelRect(
      ctx,
      safeX + gx * safeScale,
      safeY + gy * safeScale,
      gw * safeScale,
      gh * safeScale,
      color,
      boxBounds,
    );
  };

  switch (quirk) {
    case 'pixel_cat': {
      const tailFlick = Math.floor(tick / 10) % 2;
      px(2, 2, 1, 1, '#e89c4a');
      px(5, 2, 1, 1, '#e89c4a');
      px(2, 3, 4, 4, '#e07a63');
      px(3, 4, 1, 1, '#fff8eb');
      px(5, 4, 1, 1, '#fff8eb');
      px(6, 5 - tailFlick, 1, 2, '#f2ac9b');
      return;
    }
    case 'mini_cactus':
      px(2, 5, 4, 3, STUDIO_PALETTE.terracotta.mid);
      px(3, 2, 2, 3, STUDIO_PALETTE.foliage.light);
      px(2, 3, 1, 2, STUDIO_PALETTE.foliage.mid);
      px(5, 3, 1, 1, '#e07a63'); // tiny bloom
      return;
    case 'rubber_duck':
      px(2, 4, 4, 3, '#e0a63e');
      px(3, 2, 3, 2, '#f2c66d');
      px(6, 3, 1, 1, '#e07a63');
      px(4, 3, 1, 1, '#111318');
      return;
    case 'vinyl_toy':
      px(2, 2, 4, 5, '#a394e8');
      px(3, 3, 2, 2, '#2bb3a3');
      px(3, 4, 1, 1, '#fff8eb');
      return;
    case 'boba_cup':
      px(3, 1, 1, 2, '#2bb3a3');
      px(2, 3, 4, 4, STUDIO_PALETTE.cream.light);
      px(2, 6, 4, 1, '#381e14'); // pearls
      return;
  }
}
