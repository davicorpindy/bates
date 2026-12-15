/**
 * 3/4 isometric articulated modular avatars (6 skins × 10 hairstyles × 9 hair
 * colors × 8 studio outfits × 8 colorways × 8 accessories × glowing dept pin),
 * grounded 2:1 isometric oval contact shadow, 4-direction 3/4 orientation
 * (`NE | NW | SE | SW`), and 6 multi-frame animated behavioral states.
 *
 * Scaled proportionally to `ISO_TILE_W = 32` & `ISO_WALL_HEIGHT_PX = 48`
 * (~18×28 logical px) with directional left/right face shading matching the
 * upper-left global light source.
 *
 * Original Apache-2.0 procedural art system for Bureauhaus Studio.
 */

import {
  ACCESSORY_IDS,
  AVATAR_STATES,
  type AvatarDirection,
  type AvatarRenderOptions,
  type AvatarState,
  type DeskCompanionId,
  type HairColorId,
  type HairStyleId,
  type OutfitColorwayId,
  type OutfitId,
  type ResolvedAvatarConfig,
  type SkinToneId,
  composeAvatarConfig,
  randomizeAvatarConfig,
  resolveAgentAvatarConfig,
} from './avatar-composer.js';
import type { IsoCanvasContext } from './iso-math.js';
import {
  type PixelBounds,
  STUDIO_PALETTE,
  drawPixelRect,
  getDepartmentRamp,
  hexWithAlpha,
} from './palette.js';

export {
  ACCESSORY_IDS,
  AVATAR_STATES,
  composeAvatarConfig,
  randomizeAvatarConfig,
  resolveAgentAvatarConfig,
};
export type {
  AvatarDirection,
  AvatarRenderOptions,
  AvatarState,
  HairColorId,
  HairStyleId,
  OutfitColorwayId,
  OutfitId,
  ResolvedAvatarConfig,
  SkinToneId,
};

export const ISO_AVATAR_WIDTH = 18;
export const ISO_AVATAR_HEIGHT = 28;

export const ISO_DIRECTIONS = ['NE', 'NW', 'SE', 'SW'] as const;
export type IsoDirection = (typeof ISO_DIRECTIONS)[number];

/**
 * Maps 2D grid cardinal movement/facing (`up | down | left | right`) into the
 * corresponding 2:1 isometric screen facing (`NE | SW | NW | SE`).
 */
export function cardinalToIsoDirection(dir: AvatarDirection): IsoDirection {
  switch (dir) {
    case 'up':
      return 'NE';
    case 'down':
      return 'SW';
    case 'right':
      return 'SE';
    case 'left':
      return 'NW';
  }
}

// Embroidered companion pins also identify agents facing away from the camera.
const BACK_PATCHES: Record<DeskCompanionId, readonly number[]> = {
  none: [],
  pixel_cat: [0b10001, 0b11111, 0b10101, 0b01110],
  mini_cactus: [0b00100, 0b10101, 0b11111, 0b00100],
  rubber_duck: [0b01100, 0b11100, 0b01111, 0b01110],
  vinyl_toy: [0b01110, 0b10101, 0b11111, 0b01010],
  boba_cup: [0b00010, 0b11111, 0b01110, 0b01010],
};

interface SkinRamp {
  readonly base: string;
  readonly shadow: string;
  readonly highlight: string;
  readonly blush: string;
}

const ISO_SKIN_TONES: Readonly<Record<SkinToneId, SkinRamp>> = {
  porcelain: { base: '#f7d8c6', shadow: '#d4a38d', highlight: '#ffede0', blush: '#f0a599' },
  warm_ivory: { base: '#edc2a1', shadow: '#c28d6b', highlight: '#fae0c8', blush: '#e69783' },
  golden_tan: { base: '#d99e73', shadow: '#a96b47', highlight: '#edb98e', blush: '#d47c6a' },
  terracotta: { base: '#b87652', shadow: '#854b32', highlight: '#cf8e69', blush: '#b55b4e' },
  espresso: { base: '#7d4b34', shadow: '#522c20', highlight: '#996247', blush: '#8f4742' },
  deep_umbra: { base: '#4d2e23', shadow: '#2e1915', highlight: '#694335', blush: '#6e3435' },
};

interface HairRamp {
  readonly shadow: string;
  readonly base: string;
  readonly highlight: string;
}

const ISO_HAIR_COLORS: Readonly<Record<HairColorId, HairRamp>> = {
  obsidian: { shadow: '#121424', base: '#212436', highlight: '#3c4361' },
  chestnut: { shadow: '#2f1a16', base: '#543124', highlight: '#7a4b38' },
  auburn: { shadow: '#4c1c1a', base: '#8c3b2b', highlight: '#ba5a3f' },
  honey_blonde: { shadow: '#7e5826', base: '#bf903d', highlight: '#e8c166' },
  silver_ash: { shadow: '#5f6982', base: '#a5b1c7', highlight: '#dce5f2' },
  teal_dye: { shadow: '#124647', base: '#238c82', highlight: '#5cd6c7' },
  coral_pink: { shadow: '#6d2735', base: '#c95965', highlight: '#f2949b' },
  lavender: { shadow: '#413573', base: '#7e6bc2', highlight: '#b8abf2' },
  midnight_blue: { shadow: '#132045', base: '#2a4a87', highlight: '#5780c4' },
};

interface OutfitRamp {
  readonly deep: string;
  readonly base: string;
  readonly light: string;
  readonly trim: string;
}

const ISO_OUTFIT_COLORWAYS: Readonly<Record<OutfitColorwayId, OutfitRamp>> = {
  slate: { deep: '#1b2130', base: '#2e374a', light: '#475470', trim: '#9aa7bf' },
  forest: { deep: '#152d2a', base: '#254f43', light: '#3b7362', trim: '#c7d9c3' },
  terracotta: { deep: '#46201c', base: '#7d3b2c', light: '#a65440', trim: '#ebd7c3' },
  ochre: { deep: '#4c3516', base: '#8a6423', light: '#b88a35', trim: '#fae4b4' },
  cobalt: { deep: '#182647', base: '#2c4678', light: '#4468a6', trim: '#c7dcf5' },
  plum: { deep: '#301d40', base: '#57366e', light: '#7d5299', trim: '#e0cef0' },
  cream: { deep: '#746c63', base: '#b5aa99', light: '#dcd2c1', trim: '#2b303b' },
  charcoal: { deep: '#12151f', base: '#222630', light: '#363d4d', trim: '#2bb3a3' },
};

export interface IsoAvatarRenderOptions extends AvatarRenderOptions {
  readonly drawShadow?: boolean | undefined;
  readonly airborne?: boolean | undefined;
  readonly seated?: boolean | undefined;
}

export type RenderIsoAvatarOptions = IsoAvatarRenderOptions;

function clampRadiusWithinBounds(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  bounds?: PixelBounds,
): { readonly rx: number; readonly ry: number } | null {
  if (!bounds) return { rx, ry };
  const availRx = Math.min(rx, cx - bounds.minX, bounds.maxX - cx);
  const availRy = Math.min(ry, cy - bounds.minY, bounds.maxY - cy);
  const safeRx = Math.floor(Math.min(availRx, availRy * 2));
  const safeRy = Math.floor(safeRx * 0.5);
  if (safeRx < 2 || safeRy < 1) {
    return null;
  }
  return { rx: safeRx, ry: safeRy };
}

/**
 * Draws a crisp 2:1 isometric oval contact shadow centered directly beneath
 * an avatar's feet at `(sx, sy)` so characters stay anchored to the floor.
 */
export function renderIsoAvatarShadow(
  ctx: IsoCanvasContext,
  sx: number,
  sy: number,
  scale = 1,
  options: Pick<IsoAvatarRenderOptions, 'bounds' | 'airborne'> = {},
): void {
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
    return;
  }
  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  const cx = Math.round(sx);
  const cy = Math.round(sy);
  const outerRx = (options.airborne ? 4 : 6) * safeScale;
  const outerRy = (options.airborne ? 2 : 3) * safeScale;
  const innerRx = (options.airborne ? 2 : 4) * safeScale;
  const innerRy = (options.airborne ? 1 : 2) * safeScale;

  if (
    typeof ctx.beginPath === 'function' &&
    typeof ctx.ellipse === 'function' &&
    typeof ctx.fill === 'function'
  ) {
    const outer = clampRadiusWithinBounds(cx, cy, outerRx, outerRy, options.bounds);
    if (outer) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, outer.rx, outer.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(7, 10, 22, 0.36)';
      ctx.fill();
    }

    const inner = clampRadiusWithinBounds(cx, cy, innerRx, innerRy, options.bounds);
    if (inner) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, inner.rx, inner.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(5, 7, 18, 0.58)';
      ctx.fill();
    }
    return;
  }

  // Stepped 2:1 pixel oval fallback for fillRect-only contexts
  const b = options.bounds;
  drawPixelRect(ctx, cx - outerRx, cy - 1 * safeScale, outerRx * 2, 2 * safeScale, 'rgba(7, 10, 22, 0.36)', b);
  drawPixelRect(ctx, cx - innerRx, cy - 2 * safeScale, innerRx * 2, 4 * safeScale, 'rgba(5, 7, 18, 0.48)', b);
}

/**
 * Renders a crisp 3/4 isometric articulated modular avatar (~18×28 logical px)
 * grounded at foot-center `(sx, sy)` with upper-left directional shading,
 * all `ResolvedAvatarConfig` traits, and 6 multi-frame animations across all
 * 4 isometric directions (`NE | NW | SE | SW`).
 */
export function renderIsoAvatarFrame(
  ctx: IsoCanvasContext,
  sx: number,
  sy: number,
  config: ResolvedAvatarConfig,
  state: AvatarState = 'idle',
  isoDir: IsoDirection = 'SW',
  frameTick = 0,
  scale = 1,
  options: IsoAvatarRenderOptions = {},
): void {
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
    return;
  }

  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  const cx = Math.round(sx);
  const cy = Math.round(sy);
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;
  const bounds = options.bounds;

  const px = (dx: number, dy: number, w: number, h: number, color: string) => {
    drawPixelRect(
      ctx,
      cx + Math.round(dx) * safeScale,
      cy + Math.round(dy) * safeScale,
      Math.round(w) * safeScale,
      Math.round(h) * safeScale,
      color,
      bounds,
    );
  };

  const skin = ISO_SKIN_TONES[config.skin];
  const hair = ISO_HAIR_COLORS[config.hair_color];
  const outfit = ISO_OUTFIT_COLORWAYS[config.outfit_colorway];
  const deptRamp = getDepartmentRamp(config.badge);
  const outline = STUDIO_PALETTE.shell.outline;
  const shoeColor = '#1d212e';
  const shoeSole = '#dcd6c9';
  const pantLit = '#242b3d';
  const pantShade = '#151926';

  const isFront = isoDir === 'SW' || isoDir === 'SE';
  const facingSign = isoDir === 'SE' || isoDir === 'NE' ? 1 : -1;
  const strideAxisX = facingSign;
  const strideAxisY = isFront ? 1 : -1;

  const walkStep = Math.floor(tick / 6) % 4;
  const celebrateStep = Math.floor(tick / 6) % 4;
  const phase = tick + (config.seed.charCodeAt(config.seed.length - 1) || 0);
  const idleBreath = Math.floor(phase / 19) % 2;
  const keyDown = phase % 7 < 3;
  const glance = state === 'type' && phase % 58 >= 47;

  const isSeated = options.seated === true && state !== 'walk' && state !== 'celebrate';
  const usesSeatedPose = isSeated || state === 'type';

  let bodyOffsetY = 0;
  let leanX = 0;
  if (state === 'walk') {
    bodyOffsetY = walkStep === 1 || walkStep === 3 ? -1 : 0;
  } else if (state === 'celebrate') {
    const hops = [0, -2, -3, -1] as const;
    bodyOffsetY = hops[celebrateStep] ?? -1;
  } else if (isSeated) {
    bodyOffsetY = 2; // Shift hips/torso down onto the chair/couch cushion
    if (state === 'blocked') {
      leanX = -facingSign;
    }
  } else if (state === 'type') {
    bodyOffsetY = 3; // Tucked seated elevation
  } else if (state === 'blocked') {
    leanX = -facingSign;
  } else if (state === 'idle') {
    bodyOffsetY = idleBreath === 1 ? -1 : 0;
  }

  // Ground contact shadow directly beneath character's feet
  if (options.drawShadow !== false) {
    renderIsoAvatarShadow(ctx, cx, cy, safeScale, {
      bounds,
      airborne: state === 'celebrate' && bodyOffsetY <= -2,
    });
  }

  const nod = state === 'read' ? Math.floor(phase / 13) % 2 : Number(glance);
  const headY = -23 + bodyOffsetY + nod;
  const torsoY = -15 + bodyOffsetY;
  const legsY = -8 + (state === 'celebrate' ? bodyOffsetY : 0);

  // 1. 3/4 Isometric Legs & Sneakers
  const drawLegs = () => {
    if (usesSeatedPose) {
      // Bent forward thighs/knees (2px shorter stance tucked cleanly beneath desk/couch edge)
      const thighX = facingSign;
      const rearX = -3 + (facingSign > 0 ? 0 : 1);
      const frontX = facingSign > 0 ? 0 : -1;
      if (!isFront) {
        px(rearX, -7, 3, 2, pantShade);
        px(rearX + thighX, -5, 2, 2, pantShade);
        px(rearX + thighX, -3, 2, 1, shoeColor);
        px(rearX + thighX, -2, 2, 1, shoeSole);

        px(frontX, -6, 3, 2, pantLit);
        px(frontX + thighX, -6, 2, 2, pantLit);
        px(frontX + thighX, -4, 2, 2, pantLit);
        px(frontX + thighX, -2, 2, 1, shoeColor);
        px(frontX + thighX, -1, 2, 1, shoeSole);
      } else {
        px(rearX, -7, 3, 2, pantShade);
        px(rearX, -5, 2, 3, pantShade);
        px(rearX, -2, 2, 1, shoeColor);
        px(rearX, -1, 2, 1, shoeSole);

        px(frontX + thighX, -6, 3, 2, pantLit);
        px(frontX + thighX, -4, 2, 2, pantLit);
        px(frontX + thighX, -2, 2, 1, shoeColor);
        px(frontX + thighX, -1, 2, 1, shoeSole);
      }
      return;
    }

    const strideTable = [1, 0, -1, 0] as const;
    const strideDelta = state === 'walk' ? (strideTable[walkStep] ?? 0) : 0;
    const leftStrideX = strideDelta * 2 * strideAxisX;
    const leftStrideY = strideDelta * 1 * strideAxisY;
    const rightStrideX = -strideDelta * 2 * strideAxisX;
    const rightStrideY = -strideDelta * 1 * strideAxisY;

    const leftLift = state === 'walk' && strideDelta !== 0 && walkStep === 0 ? -1 : 0;
    const rightLift = state === 'walk' && strideDelta !== 0 && walkStep === 2 ? -1 : 0;

    // 3/4 stance separation along facing angle so idle/read read as 3/4 diagonal
    const frontFootDip = isFront === (facingSign < 0) ? 1 : 0;
    const stanceLeftY = state === 'idle' || state === 'read' ? frontFootDip : 0;
    const stanceRightY = state === 'idle' || state === 'read' ? 1 - frontFootDip : 0;

    const lx = -3 + leftStrideX;
    const ly = legsY + leftStrideY + leftLift + stanceLeftY;
    const rx = 1 + rightStrideX;
    const ry = legsY + rightStrideY + rightLift + stanceRightY;

    // Draw back-most leg first based on isometric depth
    const drawLeg = (x: number, y: number, isLitLeft: boolean) => {
      px(x, y, 2, 5, isLitLeft ? pantLit : pantShade);
      px(x, y + 5, 2, 2, shoeColor);
      px(x, y + 6, 2, 1, shoeSole);
    };

    if (ly <= ry) {
      drawLeg(lx, ly, true);
      drawLeg(rx, ry, false);
    } else {
      drawLeg(rx, ry, false);
      drawLeg(lx, ly, true);
    }
  };

  drawLegs();

  // Rear Arm (tucked behind 3/4 torso edge opposite facingSign)
  const walkSwing = state === 'walk' ? ([1, 0, -1, 0][walkStep] ?? 0) : 0;
  const drawRearArm = () => {
    const rearArmX = facingSign > 0 ? -6 + leanX : 4 + leanX;
    const rearColor = facingSign > 0 ? outfit.base : outfit.deep;
    if (state === 'celebrate') {
      px(rearArmX, torsoY - 5, 2, 6, outfit.light);
      px(rearArmX, torsoY - 6, 2, 1, skin.base);
      return;
    }
    if (state === 'type' || (isSeated && (state === 'read' || state === 'idle'))) {
      const tap =
        state === 'type'
          ? keyDown
            ? 0
            : 1
          : state === 'idle' && idleBreath === 1
            ? 1
            : 0;
      const shoulderX = facingSign > 0 ? -5 + leanX : 4 + leanX;
      const forearmX = facingSign > 0 ? -4 + leanX : 3 + leanX;
      const handX = facingSign > 0 ? -2 + leanX : 1 + leanX;
      px(shoulderX, torsoY + 1, 2, 2, rearColor);
      px(forearmX, torsoY + 2 + tap, 2, 2, rearColor);
      px(handX, torsoY + 3 + tap, 2, 1, facingSign > 0 ? skin.base : skin.shadow);
      return;
    }
    if (state === 'blocked') {
      px(rearArmX, torsoY + 1, 2, 3, rearColor);
      px(rearArmX - facingSign, torsoY + 3, 1, 2, skin.shadow);
      return;
    }
    const swingOffset = -walkSwing * strideAxisX;
    const swingLift = -walkSwing * strideAxisY;
    px(rearArmX + swingOffset, torsoY + 1 + swingLift, 2, 4, rearColor);
    px(rearArmX + swingOffset, torsoY + 5 + swingLift, 2, 1, facingSign > 0 ? skin.base : skin.shadow);
  };

  drawRearArm();

  // 2. 3/4 Torso with Directional Left/Right Shading & Studio Outfits
  const tx = -4 + leanX;
  // Chamfered silhouette outline
  px(tx - 1, torsoY, 10, 7, outline);
  px(tx, torsoY - 1, 8, 1, outline);
  // Left lit half + Right cool-shaded half
  px(tx, torsoY, 4, 6, outfit.base);
  px(tx + 4, torsoY, 4, 6, outfit.deep);
  px(tx, torsoY, 4, 1, outfit.light);
  px(tx, torsoY + 6, 8, 1, outfit.deep);

  const seamX = tx + 3 + facingSign;
  if (isFront) {
    switch (config.outfit) {
      case 'tech_hoodie':
        px(tx + 2, torsoY, 4, 2, outfit.light);
        px(seamX, torsoY + 2, 1, 3, outfit.trim);
        px(seamX + 1, torsoY + 2, 1, 2, outfit.trim);
        break;
      case 'bomber_jacket':
        px(seamX, torsoY + 1, 1, 5, outfit.trim);
        px(tx + 1, torsoY + 1, 1, 4, outfit.deep);
        px(tx + 6, torsoY + 1, 1, 4, outfit.deep);
        break;
      case 'cardigan':
        px(seamX - 1, torsoY + 1, 3, 5, STUDIO_PALETTE.cream.light);
        px(seamX, torsoY + 2, 1, 1, outfit.deep);
        px(seamX, torsoY + 4, 1, 1, outfit.deep);
        break;
      case 'studio_apron':
        px(tx + 1, torsoY + 1, 6, 5, STUDIO_PALETTE.cream.mid);
        px(tx + 4, torsoY + 1, 3, 5, STUDIO_PALETTE.cream.shadow);
        px(tx + 2, torsoY + 3, 4, 2, outfit.deep);
        break;
      case 'mockneck':
        px(tx + 2, torsoY - 1, 4, 2, outfit.light);
        px(seamX, torsoY + 1, 2, 1, outfit.trim);
        break;
      case 'flannel':
        px(tx + 1, torsoY + 1, 2, 4, outfit.deep);
        px(tx + 5, torsoY + 1, 2, 4, outfit.light);
        px(tx, torsoY + 3, 8, 1, outfit.trim);
        break;
      case 'crewneck':
        px(tx + 2, torsoY, 4, 1, outfit.trim);
        px(tx + 2, torsoY + 2, 4, 2, deptRamp.base);
        break;
      case 'blazer':
        px(seamX - 1, torsoY + 1, 3, 4, STUDIO_PALETTE.cream.bright);
        px(seamX, torsoY + 1, 1, 4, deptRamp.shadow);
        break;
    }

    // Glowing department chest badge pin
    if (config.badge) {
      const badgeX = facingSign < 0 ? tx + 5 : tx + 2;
      px(badgeX, torsoY + 2, 1, 1, deptRamp.highlight);
      px(badgeX, torsoY + 3, 1, 1, deptRamp.base);
    }
  } else {
    // Back 3/4 view outfit detail (hood drape, apron strings, blazer seam)
    if (config.outfit === 'tech_hoodie') {
      px(tx + 1, torsoY, 6, 2, outfit.deep);
      px(tx + 2, torsoY, 3, 1, outfit.base);
    } else if (config.outfit === 'studio_apron') {
      px(tx + 2, torsoY + 3, 4, 1, STUDIO_PALETTE.cream.mid);
    } else if (config.outfit === 'blazer') {
      px(tx + 3, torsoY + 4, 1, 2, outfit.deep);
    }
  }

  if (!isFront) {
    px(tx, torsoY, 1, 5, outfit.light);
    px(tx + 1, torsoY + 6, 6, 1, outfit.base);
    const patch = BACK_PATCHES[config.quirk];
    for (const [row, mask] of patch.entries()) {
      for (let column = 0; column < 5; column++) {
        if (mask & (16 >> column)) px(tx + 1 + column, torsoY + 1 + row, 1, 1, outfit.trim);
      }
    }
  }

  // Optional Scarf wrap around collar
  if (config.accessory === 'scarf') {
    px(tx, torsoY, 4, 2, deptRamp.light);
    px(tx + 4, torsoY, 4, 2, deptRamp.base);
    px(tx + 2, torsoY, 3, 1, deptRamp.highlight);
    const tailX = isFront ? seamX : tx + 3 - facingSign;
    px(tailX, torsoY + 1, 2, 3, deptRamp.base);
  }

  // 3. Front Arm & Held Coffee Mug
  const drawFrontArm = () => {
    const frontArmX = facingSign > 0 ? 4 + leanX : -6 + leanX;
    const frontColor = facingSign > 0 ? outfit.deep : outfit.light;
    const handColor = facingSign > 0 ? skin.shadow : skin.base;

    if (state === 'celebrate') {
      px(frontArmX, torsoY - 5, 2, 6, outfit.light);
      px(frontArmX, torsoY - 6, 2, 1, skin.base);
      return;
    }
    if (state === 'type' || (isSeated && (state === 'read' || state === 'idle'))) {
      const tap =
        state === 'type'
          ? keyDown
            ? 1
            : 0
          : state === 'idle' && idleBreath === 1
            ? 1
            : 0;
      const sipLift =
        isSeated &&
        config.accessory === 'coffee_mug' &&
        (state === 'idle' || state === 'read') &&
        tick % 96 >= 72
          ? -2
          : 0;
      const shoulderX = facingSign > 0 ? 4 + leanX : -6 + leanX;
      const forearmX = facingSign > 0 ? 5 + leanX : -7 + leanX;
      const handX = facingSign > 0 ? 6 + leanX : -8 + leanX;
      px(shoulderX, torsoY + 1, 2, 2, frontColor);
      px(forearmX, torsoY + 2 + tap + sipLift, 2, 2, frontColor);
      px(handX, torsoY + 3 + tap + sipLift, 2, 1, handColor);
      if (isSeated && config.accessory === 'coffee_mug') {
        const mugX = Math.max(-8, Math.min(6, handX + (facingSign < 0 ? 0 : 1)));
        const mugY = torsoY + 2 + tap + sipLift;
        px(mugX, mugY, 2, 2, STUDIO_PALETTE.cream.bright);
        px(mugX, mugY, 1, 1, STUDIO_PALETTE.coffee.roast);
      }
      return;
    }
    if (state === 'blocked') {
      px(frontArmX, torsoY + 1, 2, 3, frontColor);
      px(frontArmX + facingSign, torsoY + 3, 1, 2, handColor);
      return;
    }

    const readRaise = state === 'read' && Math.floor(tick / 14) % 2 === 1 ? -1 : 0;
    const sipLift =
      config.accessory === 'coffee_mug' &&
      (state === 'idle' || state === 'read') &&
      tick % 96 >= 72
        ? -2
        : 0;
    const swingOffset = walkSwing * strideAxisX;
    const swingLift = walkSwing * strideAxisY;

    const ax = frontArmX + swingOffset;
    const ay = torsoY + 1 + swingLift + readRaise + sipLift;
    px(ax, ay, 2, 4, frontColor);
    px(ax, ay + 4, 2, 1, handColor);

    if (config.accessory === 'coffee_mug') {
      const mugX = ax + (facingSign < 0 ? -1 : 1);
      px(mugX, ay + 3, 2, 2, STUDIO_PALETTE.cream.bright);
      px(mugX + (facingSign < 0 ? 2 : -1), ay + 3, 1, 1, STUDIO_PALETTE.cream.mid);
      px(mugX, ay + 3, 1, 1, STUDIO_PALETTE.coffee.roast);
      if (Math.floor(tick / 10) % 2 === 0) {
        px(mugX, ay + 1, 1, 1, hexWithAlpha('#fff8eb', 0.65));
      }
    }
  };

  drawFrontArm();

  // 4. 3/4 Sculpted Head, Directional Skin Shading & Monitor Bounce Glow
  const hx = -4 + leanX + (glance ? facingSign : 0);
  px(hx, headY - 1, 8, 1, outline);
  px(hx - 1, headY, 10, 7, outline);
  px(hx, headY + 7, 8, 1, outline);

  // Left lit half vs Right shaded half
  px(hx, headY, 4, 7, skin.base);
  px(hx, headY, 2, 2, skin.highlight);
  px(hx + 4, headY, 4, 7, skin.shadow);
  px(hx, headY + 6, 8, 1, skin.shadow);

  const isBlinking = phase % 53 >= 51;
  const readGlance =
    state === 'read' ? ([-1, 0, 1][Math.floor(tick / 14) % 3] ?? 0) : 0;

  if (isFront) {
    // 3/4 face shifted toward facingSign
    const eyeLeftX = facingSign < 0 ? hx + 1 : hx + 2;
    const eyeRightX = facingSign < 0 ? hx + 4 : hx + 5;
    const earX = facingSign < 0 ? hx + 7 : hx;
    px(earX, headY + 3, 1, 2, facingSign < 0 ? skin.shadow : skin.base);

    px(eyeLeftX, headY + 5, 1, 1, skin.blush);
    px(eyeRightX, headY + 5, 1, 1, skin.blush);

    if (isBlinking) {
      px(eyeLeftX, headY + 4, 1, 1, skin.shadow);
      px(eyeRightX, headY + 4, 1, 1, skin.shadow);
    } else {
      const gx = state === 'read' ? readGlance : 0;
      const exL = Math.max(hx + 1, Math.min(hx + 6, eyeLeftX + gx));
      const exR = Math.max(hx + 1, Math.min(hx + 6, eyeRightX + gx));
      px(exL, headY + 3, 1, 2, config.eye_color);
      px(exR, headY + 3, 1, 2, config.eye_color);
      px(exL, headY + 3, 1, 1, '#fff8eb');
      px(exR, headY + 3, 1, 1, '#fff8eb');
    }
  } else {
    // Back 3/4 view: tiny cheek/ear sliver on the facing edge
    const sideX = facingSign > 0 ? hx + 7 : hx;
    px(sideX, headY + 3, 1, 2, facingSign > 0 ? skin.shadow : skin.base);
  }

  // Subtle cyan/amber monitor face-light when typing or reading at a workstation
  if (state === 'type' || (isSeated && state === 'read')) {
    const glowColor = options.monitorGlowColor ?? STUDIO_PALETTE.screen.cyan;
    const flicker = tick % 18 < 9 ? 0.28 : 0.18;
    const glowX = isFront ? hx + 1 : facingSign > 0 ? hx + 6 : hx;
    const glowW = isFront ? 6 : 2;
    px(glowX, headY + 2, glowW, 4, hexWithAlpha(glowColor, flicker));
  }

  // 5. All 10 Modular Hairstyles in 3/4 Perspective
  const drawHair = () => {
    const hBounce = state === 'walk' && walkStep % 2 === 1 ? -1 : 0;

    if (!isFront) {
      // Back 3/4 hair coverage with upper-left highlight & right shadow
      px(hx - 1, headY - 1, 5, 7, hair.base);
      px(hx + 4, headY - 1, 5, 7, hair.shadow);
      px(hx, headY - 2, 5, 2, hair.highlight);
      px(hx + 5, headY - 2, 3, 2, hair.base);
    } else {
      px(hx, headY - 2, 5, 2, hair.base);
      px(hx, headY - 2, 4, 1, hair.highlight);
      px(hx + 5, headY - 2, 3, 2, hair.shadow);
    }

    switch (config.hair) {
      case 'undercut':
        px(hx + (facingSign < 0 ? 0 : 1), headY - 3, 6, 2, hair.highlight);
        px(hx - 1, headY, 1, 3, hair.base);
        px(hx + 8, headY, 1, 3, hair.shadow);
        break;
      case 'bob':
        px(hx - 1, headY - 1, 2, 8, hair.base);
        px(hx + 7, headY - 1, 2, 8, hair.shadow);
        px(hx, headY, 8, 2, hair.base);
        break;
      case 'curly_fro':
        px(hx - 2, headY - 4, 7, 4, hair.base);
        px(hx + 5, headY - 4, 5, 4, hair.shadow);
        px(hx - 1, headY - 4, 6, 2, hair.highlight);
        px(hx - 2, headY, 2, 4, hair.base);
        px(hx + 8, headY, 2, 4, hair.shadow);
        break;
      case 'ponytail': {
        px(hx, headY - 1, 8, 2, hair.base);
        const tailX = facingSign < 0 ? hx + 7 : hx - 2;
        px(tailX, headY + 1 + hBounce, 3, 5, hair.shadow);
        px(tailX + (facingSign < 0 ? 1 : 0), headY + 2 + hBounce, 2, 3, hair.base);
        break;
      }
      case 'messy_sweep':
        px(hx - 1, headY - 3, 9, 3, hair.base);
        px(hx + (facingSign < 0 ? 0 : 3), headY, 5, 2, hair.highlight);
        px(hx + 7, headY - 1, 2, 4, hair.shadow);
        break;
      case 'buzz':
        px(hx, headY - 1, 5, 1, hair.base);
        px(hx + 5, headY - 1, 3, 1, hair.shadow);
        break;
      case 'twin_buns':
        px(hx - 2, headY - 4 + hBounce, 3, 3, hair.base);
        px(hx - 1, headY - 4 + hBounce, 1, 1, hair.highlight);
        px(hx + 7, headY - 4 + hBounce, 3, 3, hair.shadow);
        px(hx + 8, headY - 4 + hBounce, 1, 1, hair.base);
        break;
      case 'long_wave':
        px(hx - 1, headY - 1, 2, 10 + hBounce, hair.base);
        px(hx + 7, headY - 1, 2, 10 + hBounce, hair.shadow);
        px(hx - 2, headY + 3 + hBounce, 1, 5, hair.base);
        px(hx + 9, headY + 3 + hBounce, 1, 5, hair.shadow);
        break;
      case 'mohawk':
        px(hx + 2 + facingSign, headY - 5, 3, 4, hair.base);
        px(hx + 2 + facingSign, headY - 5, 2, 2, hair.highlight);
        break;
      case 'parted':
        px(hx, headY - 1, 4, 2, hair.base);
        px(hx + 5, headY - 1, 3, 2, hair.shadow);
        px(hx - 1, headY, 1, 4, hair.base);
        px(hx + 8, headY, 1, 4, hair.shadow);
        break;
    }
  };

  drawHair();

  if (!isFront) {
    const edge = facingSign > 0 ? hx + 8 : hx - 1;
    const profile = (inset: number, y: number, height: number, color: string) =>
      px(edge - inset * facingSign, headY + y, 1, height, color);
    profile(0, 2, 4, skin.highlight);
    profile(1, 3, 4, skin.base);
    profile(2, 3, 2, skin.shadow);
    profile(3, 4, 2, hair.shadow);
    profile(0, 3, 1, isBlinking ? skin.shadow : config.eye_color);
    profile(0, 5, 1, skin.blush);
    if (state === 'type' || state === 'read') {
      profile(0, 1, 5, hexWithAlpha(options.monitorGlowColor ?? STUDIO_PALETTE.screen.cyan, 0.35));
    }
    if (config.hair !== 'buzz') {
      px(hx, headY, 2, 1, hair.highlight);
      px(hx + 2, headY + 1, 1, 1, hair.highlight);
      px(hx + 3, headY + 4, 2, 2, hair.shadow);
    }
  } else {
    px(hx + (facingSign > 0 ? 4 : 2), headY + 6, 2, 1, skin.blush);
    px(hx + 1, headY + 2, 2, 1, hair.base);
    px(hx + 5, headY + 2, 2, 1, hair.shadow);
  }

  // 6. Eyewear & Headgear Accessories
  if (config.accessory === 'round_glasses') {
    if (isFront) {
      const lx = facingSign < 0 ? hx : hx + 1;
      const rx = facingSign < 0 ? hx + 4 : hx + 5;
      px(lx, headY + 3, 1, 2, STUDIO_PALETTE.steel.shadow);
      px(lx + 2, headY + 3, 1, 2, STUDIO_PALETTE.steel.shadow);
      px(lx + 1, headY + 3, 1, 1, hexWithAlpha('#d8fbff', 0.45));
      px(rx, headY + 3, 1, 2, STUDIO_PALETTE.steel.shadow);
      px(rx + 2, headY + 3, 1, 2, STUDIO_PALETTE.steel.shadow);
      px(rx + 1, headY + 3, 1, 1, hexWithAlpha('#d8fbff', 0.45));
      px(lx + 3, headY + 3, 1, 1, STUDIO_PALETTE.steel.light);
    } else {
      const sideX = facingSign > 0 ? hx + 7 : hx;
      px(sideX, headY + 3, 1, 1, STUDIO_PALETTE.steel.light);
    }
  } else if (config.accessory === 'shades') {
    if (isFront) {
      const lx = facingSign < 0 ? hx : hx + 1;
      const rx = facingSign < 0 ? hx + 4 : hx + 5;
      px(lx, headY + 3, 3, 2, '#0c0e14');
      px(rx, headY + 3, 3, 2, '#0c0e14');
      px(lx + 3, headY + 3, 1, 1, '#1d222e');
      px(lx + 1, headY + 3, 1, 1, '#78cee0');
      px(rx + 1, headY + 3, 1, 1, '#78cee0');
    } else {
      const sideX = facingSign > 0 ? hx + 7 : hx;
      px(sideX, headY + 3, 1, 1, '#78cee0');
    }
  } else if (config.accessory === 'studio_headphones') {
    px(hx - 1, headY - 3, 10, 1, STUDIO_PALETTE.steel.mid);
    px(hx - 2, headY + 1, 2, 4, STUDIO_PALETTE.slate.deep);
    px(hx - 2, headY + 2, 1, 2, deptRamp.base);
    px(hx + 8, headY + 1, 2, 4, STUDIO_PALETTE.slate.deep);
    px(hx + 9, headY + 2, 1, 2, deptRamp.shadow);
  } else if (config.accessory === 'beanie') {
    px(hx - 1, headY - 4, 10, 4, deptRamp.shadow);
    px(hx, headY - 4, 6, 2, deptRamp.base);
    px(hx - 1, headY - 1, 10, 1, deptRamp.light);
  } else if (config.accessory === 'cap') {
    px(hx - 1, headY - 3, 10, 3, outfit.deep);
    px(hx, headY - 3, 6, 1, outfit.light);
    const brimX = facingSign < 0 ? hx - 3 : hx + 5;
    px(brimX, headY - 1, 5, 1, outfit.base);
  }

  // 7. Blocked Animated Isometric Speech Bubble (? / !)
  if (state === 'blocked') {
    const bob = Math.floor(tick / 18) % 2;
    const bx = 2;
    const by = headY - 8 + bob;
    const isAlt = Math.floor(tick / 28) % 2 === 1;
    const glyphColor = isAlt ? '#e07a63' : '#e0a63e';

    px(bx, by, 9, 8, outline);
    px(bx + 1, by + 1, 7, 6, STUDIO_PALETTE.cream.bright);
    px(bx + 1, by + 8, 2, 1, outline);
    px(bx + 1, by + 8, 1, 1, STUDIO_PALETTE.cream.bright);

    if (isAlt) {
      px(bx + 4, by + 2, 1, 2, glyphColor);
      px(bx + 4, by + 5, 1, 1, glyphColor);
    } else {
      px(bx + 3, by + 2, 3, 1, glyphColor);
      px(bx + 5, by + 3, 1, 1, glyphColor);
      px(bx + 4, by + 4, 1, 1, glyphColor);
      px(bx + 4, by + 6, 1, 1, glyphColor);
    }
  }

  // 8. Celebrate Department-Colored Sparkles
  if (state === 'celebrate') {
    const phase = Math.floor(tick / 5) % 4;
    const sparkles: readonly [number, number, string][] = [
      [-9, headY - 2 - phase, deptRamp.base],
      [8, headY - 1 - phase, deptRamp.highlight],
      [-6, headY - 6 + (phase % 2), '#e0a63e'],
      [6, headY - 5 + ((phase + 1) % 2), '#2bb3a3'],
      [0, headY - 7 - (phase % 2), '#e07a63'],
    ];
    for (const [sxOff, syOff, col] of sparkles) {
      px(sxOff, syOff, 1, 1, col);
    }
  }
}
