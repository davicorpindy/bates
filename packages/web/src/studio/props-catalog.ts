/**
 * Original Apache-2.0 procedural hi-bit pixel-art props catalog & renderer.
 * Every prop includes highlight, midtone, shadow, rim-light, AO drop shadow,
 * deterministic variant support, and multi-frame Canvas 2D animations.
 */

import {
  STUDIO_PALETTE,
  drawPixelRect,
  hexWithAlpha,
  type PixelBounds,
  type PixelCanvasContext,
} from './palette.js';

export const PROP_TYPES = [
  'workstation_dual',
  'refrigerator',
  'espresso_machine',
  'server_rack',
  'whiteboard_release',
  'plant_monstera',
  'plant_fiddle',
  'water_cooler',
  'lounge_couch',
  'bookshelf',
  'snack_shelf',
  'pendant_lamp',
  'qa_oscilloscope',
  'art_easel',
  'sound_turntable',
] as const;

export type PropType = (typeof PROP_TYPES)[number];

export type PropFacing = 'up' | 'down' | 'left' | 'right';
export type PropInteractionPose = 'type' | 'read' | 'idle';

export interface PropInteractionSlot {
  readonly offsetTilesX: number;
  readonly offsetTilesY: number;
  readonly facing: PropFacing;
  readonly pose: PropInteractionPose;
}

export interface PropDefinition {
  readonly type: PropType;
  readonly label: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly footprintWidthTiles: number;
  readonly footprintHeightTiles: number;
  readonly walkable: boolean;
  readonly animated: boolean;
  readonly supportsDoorOpen: boolean;
  readonly interactionSlot: PropInteractionSlot;
}

export interface PropRenderOptions {
  readonly accentColor?: string | undefined;
  readonly doorOpen?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly variant?: number | undefined;
  readonly bounds?: PixelBounds | undefined;
}

export const PROP_CATALOG: Readonly<Record<PropType, PropDefinition>> = {
  workstation_dual: {
    type: 'workstation_dual',
    label: 'Dual-Ultrawide Workstation',
    pixelWidth: 32,
    pixelHeight: 32,
    footprintWidthTiles: 2,
    footprintHeightTiles: 2,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'type',
    },
  },
  refrigerator: {
    type: 'refrigerator',
    label: 'Glass-Lit Office Refrigerator',
    pixelWidth: 20,
    pixelHeight: 34,
    footprintWidthTiles: 1,
    footprintHeightTiles: 2,
    walkable: false,
    animated: true,
    supportsDoorOpen: true,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 2,
      facing: 'up',
      pose: 'idle',
    },
  },
  espresso_machine: {
    type: 'espresso_machine',
    label: 'Steaming Espresso Bar',
    pixelWidth: 18,
    pixelHeight: 24,
    footprintWidthTiles: 1,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'idle',
    },
  },
  server_rack: {
    type: 'server_rack',
    label: 'Telemetry Server Rack',
    pixelWidth: 18,
    pixelHeight: 34,
    footprintWidthTiles: 1,
    footprintHeightTiles: 2,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 2,
      facing: 'up',
      pose: 'read',
    },
  },
  whiteboard_release: {
    type: 'whiteboard_release',
    label: 'Release Train Whiteboard',
    pixelWidth: 32,
    pixelHeight: 26,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: false,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'read',
    },
  },
  plant_monstera: {
    type: 'plant_monstera',
    label: 'Monstera Planter',
    pixelWidth: 16,
    pixelHeight: 24,
    footprintWidthTiles: 1,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'idle',
    },
  },
  plant_fiddle: {
    type: 'plant_fiddle',
    label: 'Fiddle-Leaf Fig Planter',
    pixelWidth: 16,
    pixelHeight: 26,
    footprintWidthTiles: 1,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'idle',
    },
  },
  water_cooler: {
    type: 'water_cooler',
    label: 'Bubbling Water Cooler',
    pixelWidth: 14,
    pixelHeight: 28,
    footprintWidthTiles: 1,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'idle',
    },
  },
  lounge_couch: {
    type: 'lounge_couch',
    label: 'Mid-Century Lounge Sofa',
    pixelWidth: 34,
    pixelHeight: 22,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: false,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'down',
      pose: 'idle',
    },
  },
  bookshelf: {
    type: 'bookshelf',
    label: 'Studio Library Shelf',
    pixelWidth: 26,
    pixelHeight: 32,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: false,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'read',
    },
  },
  snack_shelf: {
    type: 'snack_shelf',
    label: 'Breakroom Snack Shelf',
    pixelWidth: 24,
    pixelHeight: 30,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: false,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'idle',
    },
  },
  pendant_lamp: {
    type: 'pendant_lamp',
    label: 'Warm Brass Pendant Lamp',
    pixelWidth: 16,
    pixelHeight: 20,
    footprintWidthTiles: 1,
    footprintHeightTiles: 1,
    walkable: true,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 0,
      facing: 'down',
      pose: 'idle',
    },
  },
  qa_oscilloscope: {
    type: 'qa_oscilloscope',
    label: 'QA Oscilloscope Test Bench',
    pixelWidth: 28,
    pixelHeight: 28,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'read',
    },
  },
  art_easel: {
    type: 'art_easel',
    label: 'Digital Studio Easel',
    pixelWidth: 24,
    pixelHeight: 30,
    footprintWidthTiles: 1,
    footprintHeightTiles: 2,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0,
      offsetTilesY: 2,
      facing: 'up',
      pose: 'type',
    },
  },
  sound_turntable: {
    type: 'sound_turntable',
    label: 'Vinyl Synth & EQ Console',
    pixelWidth: 28,
    pixelHeight: 26,
    footprintWidthTiles: 2,
    footprintHeightTiles: 1,
    walkable: false,
    animated: true,
    supportsDoorOpen: false,
    interactionSlot: {
      offsetTilesX: 0.5,
      offsetTilesY: 1,
      facing: 'up',
      pose: 'type',
    },
  },
};

export function isPropType(value: string): value is PropType {
  return (PROP_TYPES as readonly string[]).includes(value);
}

export function getPropDefinition(propType: PropType): PropDefinition {
  return PROP_CATALOG[propType];
}

interface PainterHelpers {
  px: (gx: number, gy: number, gw: number, gh: number, color: string) => void;
  def: PropDefinition;
  tick: number;
  accent: string;
  variant: number;
  active: boolean;
  doorOpen: boolean;
}

function createPainterHelpers(
  ctx: PixelCanvasContext,
  def: PropDefinition,
  x: number,
  y: number,
  scale: number,
  frameTick: number,
  options: PropRenderOptions,
): PainterHelpers {
  const safeScale = Number.isFinite(scale) && scale >= 1 ? Math.round(scale) : 1;
  const safeX = Number.isFinite(x) ? Math.round(x) : 0;
  const safeY = Number.isFinite(y) ? Math.round(y) : 0;
  const tick = Number.isFinite(frameTick) ? Math.max(0, Math.floor(frameTick)) : 0;

  const spriteBounds: PixelBounds = {
    minX: Math.max(options.bounds?.minX ?? Number.NEGATIVE_INFINITY, safeX),
    minY: Math.max(options.bounds?.minY ?? Number.NEGATIVE_INFINITY, safeY),
    maxX: Math.min(
      options.bounds?.maxX ?? Number.POSITIVE_INFINITY,
      safeX + def.pixelWidth * safeScale,
    ),
    maxY: Math.min(
      options.bounds?.maxY ?? Number.POSITIVE_INFINITY,
      safeY + def.pixelHeight * safeScale,
    ),
  };

  return {
    def,
    tick,
    accent: options.accentColor ?? STUDIO_PALETTE.screen.teal,
    variant: Math.abs(Math.floor(options.variant ?? 0)),
    active: options.active ?? true,
    doorOpen: options.doorOpen ?? false,
    px(gx, gy, gw, gh, color) {
      drawPixelRect(
        ctx,
        safeX + gx * safeScale,
        safeY + gy * safeScale,
        gw * safeScale,
        gh * safeScale,
        color,
        spriteBounds,
      );
    },
  };
}

function paintWorkstationDual(p: PainterHelpers): void {
  const { px, tick, accent, variant } = p;
  const mugColors = ['#e6decb', '#2bb3a3', '#e07a63', '#e0a63e'] as const;
  const mugColor = mugColors[variant % mugColors.length] ?? '#e6decb';

  // Ground AO under desk and chair
  px(2, 23, 28, 3, 'rgba(6, 7, 12, 0.38)');
  px(9, 29, 14, 2, 'rgba(6, 7, 12, 0.45)');

  // Steel desk legs
  px(3, 19, 2, 7, STUDIO_PALETTE.steel.shadow);
  px(4, 19, 1, 6, STUDIO_PALETTE.steel.mid);
  px(27, 19, 2, 7, STUDIO_PALETTE.steel.shadow);
  px(27, 19, 1, 6, STUDIO_PALETTE.steel.mid);

  // Walnut desk body with bevel highlight & deep front apron
  px(1, 10, 30, 10, STUDIO_PALETTE.shell.outline);
  px(2, 11, 28, 7, STUDIO_PALETTE.walnut.mid);
  px(2, 11, 28, 1, STUDIO_PALETTE.walnut.glint);
  px(2, 12, 28, 2, STUDIO_PALETTE.walnut.warm);
  px(3, 14, 10, 1, STUDIO_PALETTE.walnut.highlight);
  px(18, 13, 9, 1, STUDIO_PALETTE.walnut.highlight);
  px(2, 18, 28, 2, STUDIO_PALETTE.walnut.deep);

  // Dual monitor stand & swivel arm
  px(14, 9, 4, 4, STUDIO_PALETTE.steel.shadow);
  px(15, 9, 2, 3, STUDIO_PALETTE.steel.light);
  px(12, 12, 8, 1, STUDIO_PALETTE.steel.mid);

  // Left + right ultrawide monitors
  const drawMonitor = (mx: number, phaseOffset: number) => {
    px(mx, 1, 13, 10, STUDIO_PALETTE.shell.outline);
    px(mx + 1, 2, 11, 8, STUDIO_PALETTE.screen.bezel);
    px(mx + 1, 2, 11, 1, STUDIO_PALETTE.steel.mid);
    px(mx + 2, 3, 9, 6, STUDIO_PALETTE.screen.bg);

    // Animated syntax-highlighted code lines / graphs
    const scroll = Math.floor((tick + phaseOffset) / 8) % 4;
    const codeColors = [
      accent,
      STUDIO_PALETTE.screen.amber,
      STUDIO_PALETTE.screen.cyan,
      STUDIO_PALETTE.screen.violet,
    ];
    for (let line = 0; line < 4; line += 1) {
      const ly = 4 + line;
      const lineIdx = (line + scroll + variant) % 4;
      const barWidth = 3 + ((line * 2 + variant + phaseOffset) % 5);
      const col = codeColors[lineIdx] ?? STUDIO_PALETTE.screen.cyan;
      px(mx + 3, ly, Math.min(7, barWidth), 1, col);
      if (line % 2 === 0 && mx + 3 + barWidth + 1 < mx + 10) {
        px(mx + 3 + barWidth + 1, ly, 1, 1, STUDIO_PALETTE.screen.text);
      }
    }
    // Cursor blink + bottom power LED
    if (Math.floor(tick / 10) % 2 === 0) {
      px(mx + 9, 7, 1, 1, STUDIO_PALETTE.cream.bright);
    }
    px(mx + 6, 9, 1, 1, accent);
    // Subtle screen reflection on desk top
    px(mx + 2, 11, 8, 1, hexWithAlpha(accent, 0.35));
  };

  drawMonitor(2, 0);
  drawMonitor(17, 3);

  // Desk lamp (left edge)
  px(2, 12, 3, 1, STUDIO_PALETTE.brass.light);
  px(3, 13, 1, 3, STUDIO_PALETTE.steel.mid);
  px(2, 16, 3, 1, STUDIO_PALETTE.steel.shadow);
  px(4, 13, 2, 1, STUDIO_PALETTE.brass.glint);

  // Backlit mechanical keyboard + mouse
  px(8, 14, 12, 3, STUDIO_PALETTE.slate.deep);
  px(9, 15, 10, 1, STUDIO_PALETTE.steel.light);
  px(9 + (tick % 8), 15, 2, 1, accent);
  px(22, 15, 2, 2, STUDIO_PALETTE.steel.mid);
  px(22, 15, 1, 1, STUDIO_PALETTE.cream.bright);

  // Ceramic coffee mug + micro steam
  px(26, 13, 3, 3, mugColor);
  px(29, 14, 1, 1, mugColor);
  px(27, 13, 1, 1, STUDIO_PALETTE.coffee.roast);
  if (Math.floor(tick / 9) % 2 === 0) {
    px(27, 11, 1, 1, hexWithAlpha(STUDIO_PALETTE.cream.bright, 0.55));
  }

  // Ergonomic mesh swivel chair in front
  px(10, 19, 12, 9, STUDIO_PALETTE.shell.outline);
  px(11, 18, 10, 6, STUDIO_PALETTE.slate.mid);
  px(12, 19, 8, 4, STUDIO_PALETTE.slate.light);
  px(12, 18, 8, 1, STUDIO_PALETTE.steel.highlight);
  px(11, 24, 10, 3, STUDIO_PALETTE.slate.shadow);
  px(15, 27, 2, 2, STUDIO_PALETTE.steel.mid);
  px(11, 29, 10, 1, STUDIO_PALETTE.steel.shadow);
  px(11, 29, 2, 1, STUDIO_PALETTE.steel.light);
  px(19, 29, 2, 1, STUDIO_PALETTE.steel.light);
}

function paintRefrigerator(p: PainterHelpers): void {
  const { px, tick, doorOpen, variant } = p;

  // Ambient occlusion shadow + optional cool blue floor glow when open
  px(2, 29, 16, 4, 'rgba(6, 7, 12, 0.45)');

  // Outer charcoal-steel chassis
  px(3, 2, 14, 28, STUDIO_PALETTE.shell.outline);
  px(4, 3, 12, 26, STUDIO_PALETTE.slate.mid);
  px(4, 3, 12, 2, STUDIO_PALETTE.steel.highlight);
  px(4, 4, 2, 24, STUDIO_PALETTE.steel.mid);
  px(14, 4, 2, 24, STUDIO_PALETTE.slate.shadow);

  if (doorOpen) {
    // Open interior glowing cyan light box
    px(5, 5, 10, 22, STUDIO_PALETTE.fridgeGlow.deep);
    px(6, 6, 8, 20, STUDIO_PALETTE.fridgeGlow.mid);
    px(7, 6, 6, 3, STUDIO_PALETTE.fridgeGlow.core);

    // 3 illuminated glass shelves & cold beverages
    for (const sy of [11, 17, 22]) {
      px(6, sy, 8, 1, STUDIO_PALETTE.fridgeGlow.core);
    }
    // Top shelf drinks
    px(7, 8, 2, 3, '#2bb3a3');
    px(10, 8, 2, 3, '#e07a63');
    px(12, 9, 2, 2, '#f2c66d');
    // Middle shelf milk/bento
    px(7, 13, 3, 4, STUDIO_PALETTE.cream.bright);
    px(11, 14, 2, 3, '#a394e8');
    // Bottom crisper
    px(7, 19, 3, 3, '#4ba371');
    px(11, 19, 3, 3, '#6fa8dc');

    // Swung-open door on left edge with bottle rack
    px(1, 4, 3, 25, STUDIO_PALETTE.steel.shadow);
    px(2, 6, 1, 20, STUDIO_PALETTE.glass.glint);
    px(2, 11, 1, 2, '#e0a63e');
    px(2, 18, 1, 2, '#2bb3a3');

    // Cool cyan spill light onto floor within sprite box
    const pulse = 0.28 + 0.08 * Math.sin(tick * 0.25);
    px(2, 29, 16, 4, hexWithAlpha(STUDIO_PALETTE.fridgeGlow.light, pulse));
    px(4, 29, 12, 2, hexWithAlpha(STUDIO_PALETTE.fridgeGlow.core, pulse * 1.1));
    return;
  }

  // Closed double-door modern refrigerator
  px(5, 4, 10, 14, STUDIO_PALETTE.steel.shadow);
  px(5, 4, 10, 1, STUDIO_PALETTE.steel.glint);
  px(5, 19, 10, 9, STUDIO_PALETTE.slate.light);
  px(4, 18, 12, 1, STUDIO_PALETTE.shell.outline);

  // Brushed chrome vertical handles
  px(13, 8, 1, 7, STUDIO_PALETTE.steel.glint);
  px(13, 21, 1, 5, STUDIO_PALETTE.steel.glint);

  // Subtle status LED strip near seam
  const ledColor =
    Math.floor(tick / 16) % 2 === 0
      ? STUDIO_PALETTE.fridgeGlow.light
      : STUDIO_PALETTE.screen.teal;
  px(6, 17, 3, 1, ledColor);

  // Colorful pixel magnets & sticky notes
  const magnets = ['#2bb3a3', '#e07a63', '#e0a63e', '#a394e8'] as const;
  px(6, 7, 2, 2, STUDIO_PALETTE.cream.bright);
  px(9, 6, 1, 1, magnets[variant % magnets.length] ?? '#e07a63');
  px(7, 11, 3, 2, '#f2c66d');
  px(11, 10, 1, 1, magnets[(variant + 1) % magnets.length] ?? '#2bb3a3');
  px(8, 14, 1, 1, magnets[(variant + 2) % magnets.length] ?? '#a394e8');
}

function paintEspressoMachine(p: PainterHelpers): void {
  const { px, tick, accent, active } = p;

  // Walnut café counter pedestal + AO
  px(1, 20, 16, 3, 'rgba(6, 7, 12, 0.42)');
  px(1, 15, 16, 7, STUDIO_PALETTE.shell.outline);
  px(2, 16, 14, 5, STUDIO_PALETTE.walnut.mid);
  px(2, 16, 14, 1, STUDIO_PALETTE.walnut.glint);
  px(2, 19, 14, 2, STUDIO_PALETTE.walnut.deep);

  // Brushed steel & brass espresso body
  px(3, 6, 12, 10, STUDIO_PALETTE.shell.outline);
  px(4, 7, 10, 8, STUDIO_PALETTE.steel.light);
  px(4, 7, 10, 1, STUDIO_PALETTE.steel.glint);
  px(5, 8, 8, 2, STUDIO_PALETTE.brass.light);
  px(5, 8, 2, 1, STUDIO_PALETTE.brass.glint);

  // Pressure gauge + brew LED
  px(6, 10, 2, 2, STUDIO_PALETTE.cream.bright);
  px(10, 10, 1, 1, active && tick % 12 < 8 ? '#e07a63' : accent);

  // Grouphead + dark portafilter handle + drip grate
  px(7, 11, 3, 2, STUDIO_PALETTE.steel.shadow);
  px(9, 12, 4, 1, STUDIO_PALETTE.walnut.deep);
  px(5, 15, 8, 1, STUDIO_PALETTE.steel.mid);

  // Ceramic espresso cup with crema
  px(7, 13, 3, 2, STUDIO_PALETTE.cream.light);
  px(8, 13, 1, 1, STUDIO_PALETTE.coffee.crema);

  // Animated rising pixel steam puffs strictly within gy 0..5
  if (active) {
    const step = Math.floor(tick / 4) % 6;
    const steamY1 = 5 - step;
    const steamY2 = 5 - ((step + 3) % 6);
    const sway1 = step % 2 === 0 ? 7 : 8;
    const sway2 = step % 2 === 0 ? 9 : 8;
    if (steamY1 >= 0) {
      px(sway1, steamY1, 1, 1, hexWithAlpha(STUDIO_PALETTE.cream.bright, 0.72));
    }
    if (steamY2 >= 0) {
      px(sway2, steamY2, 1, 1, hexWithAlpha(STUDIO_PALETTE.cream.bright, 0.45));
    }
  }
}

function paintServerRack(p: PainterHelpers): void {
  const { px, tick, active, variant } = p;

  // AO shadow + floor reflection
  px(2, 30, 14, 3, 'rgba(6, 7, 12, 0.5)');

  // Outer matte rack cabinet + top exhaust vents
  px(2, 2, 14, 30, STUDIO_PALETTE.shell.outline);
  px(3, 3, 12, 28, STUDIO_PALETTE.slate.deep);
  px(3, 3, 12, 1, STUDIO_PALETTE.steel.light);
  px(4, 4, 10, 1, STUDIO_PALETTE.steel.shadow);

  // Smoked glass front door tint & diagonal reflection
  px(4, 6, 10, 23, STUDIO_PALETTE.glass.deep);
  px(5, 7, 1, 20, STUDIO_PALETTE.glass.edge);
  px(12, 7, 1, 20, STUDIO_PALETTE.steel.shadow);

  // 4 server blade bays with animated telemetry LEDs
  const ledColors = [
    STUDIO_PALETTE.screen.teal,
    STUDIO_PALETTE.screen.mint,
    STUDIO_PALETTE.screen.amber,
    STUDIO_PALETTE.screen.cyan,
  ] as const;

  for (let bay = 0; bay < 4; bay += 1) {
    const by = 7 + bay * 5;
    px(5, by, 8, 4, STUDIO_PALETTE.slate.mid);
    px(5, by, 8, 1, STUDIO_PALETTE.steel.shadow);

    // Ventilation slits
    px(6, by + 2, 3, 1, STUDIO_PALETTE.shell.dark);

    // Animated telemetry LEDs
    const speed = active ? 3 : 9;
    const phase = Math.floor(tick / speed) + bay + variant;
    const ledA = phase % 3 === 0 ? ledColors[bay % 4] : STUDIO_PALETTE.steel.shadow;
    const ledB = (phase + 1) % 2 === 0 ? ledColors[(bay + 1) % 4] : STUDIO_PALETTE.steel.deep;
    if (ledA) px(10, by + 1, 1, 1, ledA);
    if (ledB) px(12, by + 1, 1, 1, ledB);

    // Activity throughput bar
    const barLen = active ? 1 + (phase % 3) : 1;
    px(10, by + 2, barLen, 1, STUDIO_PALETTE.screen.teal);
  }

  // Bottom status glow onto floor
  px(4, 30, 10, 1, hexWithAlpha(STUDIO_PALETTE.screen.teal, active ? 0.45 : 0.18));
}

function paintWhiteboardRelease(p: PainterHelpers): void {
  const { px, variant } = p;

  // Drop shadow on wall/floor
  px(2, 21, 28, 3, 'rgba(6, 7, 12, 0.38)');

  // Brushed aluminum frame & easel legs
  px(2, 19, 2, 5, STUDIO_PALETTE.steel.mid);
  px(28, 19, 2, 5, STUDIO_PALETTE.steel.mid);
  px(1, 2, 30, 19, STUDIO_PALETTE.steel.shadow);
  px(2, 2, 28, 1, STUDIO_PALETTE.steel.glint);

  // Soft editorial slate-cream board surface (avoids harsh pure white)
  px(2, 3, 28, 16, '#c7d3df');
  px(3, 4, 26, 14, '#dce6ef');

  // Header strip & SemVer release tag
  px(3, 4, 26, 3, STUDIO_PALETTE.slate.mid);
  px(5, 5, 1, 1, STUDIO_PALETTE.screen.teal);
  px(7, 5, 1, 1, STUDIO_PALETTE.screen.teal);
  px(6, 6, 1, 1, STUDIO_PALETTE.screen.teal);
  px(9, 5, 3, 1, STUDIO_PALETTE.screen.teal);
  px(13, 5, 2, 1, STUDIO_PALETTE.screen.teal);
  px(18, 5, 8, 1, '#e0a63e');

  // 3 Release Train swimlane divider lines
  px(11, 8, 1, 9, '#a5b5c7');
  px(20, 8, 1, 9, '#a5b5c7');

  // Mini release cards & sticky notes
  const cardColors = ['#2bb3a3', '#e0a63e', '#e07a63', '#a394e8', '#6fa8dc'] as const;
  px(4, 9, 5, 2, cardColors[variant % 5] ?? '#2bb3a3');
  px(4, 12, 6, 2, cardColors[(variant + 1) % 5] ?? '#e0a63e');
  px(13, 9, 5, 2, cardColors[(variant + 2) % 5] ?? '#e07a63');
  px(13, 13, 4, 2, '#f2c66d');
  px(22, 9, 5, 2, '#2bb3a3');
  px(22, 12, 5, 2, '#6fa8dc');
  px(22, 15, 4, 2, '#a394e8');

  // Marker tray & colored markers
  px(3, 19, 26, 1, STUDIO_PALETTE.steel.light);
  px(6, 18, 3, 1, '#2bb3a3');
  px(10, 18, 3, 1, '#e07a63');
  px(14, 18, 3, 1, '#1a202c');
}

function paintPlantMonstera(p: PainterHelpers): void {
  const { px, tick, variant } = p;
  const sway = Math.floor((tick + variant * 5) / 14) % 4 === 1 ? 1 : 0;

  px(3, 20, 10, 3, 'rgba(6, 7, 12, 0.36)');
  // Terracotta planter + soil
  px(4, 14, 8, 7, STUDIO_PALETTE.shell.outline);
  px(5, 15, 6, 5, STUDIO_PALETTE.terracotta.mid);
  px(4, 14, 8, 2, STUDIO_PALETTE.terracotta.highlight);
  px(5, 16, 6, 1, STUDIO_PALETTE.terracotta.shadow);
  px(5, 13, 6, 2, STUDIO_PALETTE.walnut.deep);

  // Stems
  px(7, 8, 1, 6, STUDIO_PALETTE.foliage.shadow);
  px(8, 10, 1, 4, STUDIO_PALETTE.foliage.shadow);

  // Split monstera leaves with gentle breeze sway
  px(2 + sway, 6, 5, 4, STUDIO_PALETTE.foliage.mid);
  px(3 + sway, 6, 3, 2, STUDIO_PALETTE.foliage.highlight);
  px(4 + sway, 8, 1, 1, STUDIO_PALETTE.foliage.deep); // leaf split fenestration

  px(8 + sway, 4, 6, 5, STUDIO_PALETTE.foliage.light);
  px(9 + sway, 4, 4, 2, STUDIO_PALETTE.foliage.highlight);
  px(11 + sway, 6, 1, 1, STUDIO_PALETTE.foliage.deep);

  px(5 + sway, 2, 5, 4, STUDIO_PALETTE.foliage.mid);
  px(6 + sway, 2, 3, 2, STUDIO_PALETTE.foliage.highlight);
  px(4 + sway, 10, 4, 3, STUDIO_PALETTE.foliage.shadow);
  px(9 + sway, 10, 5, 3, STUDIO_PALETTE.foliage.mid);
}

function paintPlantFiddle(p: PainterHelpers): void {
  const { px, tick, variant } = p;
  const sway = Math.floor((tick + variant * 3) / 18) % 3 === 1 ? 1 : 0;

  px(3, 22, 10, 3, 'rgba(6, 7, 12, 0.36)');
  // Fluted ceramic pot on brass legs
  px(5, 21, 1, 2, STUDIO_PALETTE.brass.mid);
  px(10, 21, 1, 2, STUDIO_PALETTE.brass.mid);
  px(4, 16, 8, 6, STUDIO_PALETTE.cream.mid);
  px(5, 16, 2, 5, STUDIO_PALETTE.cream.bright);
  px(9, 16, 2, 5, STUDIO_PALETTE.cream.shadow);

  // Trunk
  px(7, 7, 2, 10, STUDIO_PALETTE.walnut.warm);
  px(8, 7, 1, 10, STUDIO_PALETTE.walnut.shadow);

  // Sculptural broad fiddle leaves
  px(3 + sway, 9, 4, 4, STUDIO_PALETTE.foliage.mid);
  px(4 + sway, 9, 2, 2, STUDIO_PALETTE.foliage.highlight);
  px(9 + sway, 8, 4, 4, STUDIO_PALETTE.foliage.light);
  px(10 + sway, 8, 2, 2, STUDIO_PALETTE.foliage.highlight);
  px(4 + sway, 3, 5, 4, STUDIO_PALETTE.foliage.light);
  px(5 + sway, 3, 3, 2, STUDIO_PALETTE.foliage.highlight);
  px(8 + sway, 2, 4, 4, STUDIO_PALETTE.foliage.mid);
}

function paintWaterCooler(p: PainterHelpers): void {
  const { px, tick } = p;

  px(2, 24, 10, 3, 'rgba(6, 7, 12, 0.38)');

  // Matte dispenser body
  px(2, 11, 10, 14, STUDIO_PALETTE.shell.outline);
  px(3, 12, 8, 12, STUDIO_PALETTE.cream.mid);
  px(3, 12, 2, 12, STUDIO_PALETTE.cream.bright);
  px(9, 12, 2, 12, STUDIO_PALETTE.cream.shadow);

  // Drip niche & hot/cold taps
  px(4, 14, 6, 4, STUDIO_PALETTE.slate.deep);
  px(5, 14, 1, 1, STUDIO_PALETTE.glass.glint);
  px(8, 14, 1, 1, '#e07a63');

  // Side cup holder
  px(1, 14, 2, 4, STUDIO_PALETTE.steel.mid);
  px(1, 14, 1, 2, STUDIO_PALETTE.cream.bright);

  // Translucent cyan water jug with animated bubbles
  px(3, 2, 8, 9, STUDIO_PALETTE.glass.edge);
  px(4, 3, 6, 7, STUDIO_PALETTE.fridgeGlow.mid);
  px(4, 4, 2, 5, STUDIO_PALETTE.fridgeGlow.light);
  px(5, 2, 4, 1, STUDIO_PALETTE.glass.specular);

  const bubbleY = 8 - (Math.floor(tick / 5) % 5);
  px(7, bubbleY, 1, 1, STUDIO_PALETTE.fridgeGlow.core);
  if (bubbleY + 2 <= 9) {
    px(6, bubbleY + 2, 1, 1, STUDIO_PALETTE.cream.bright);
  }
}

function paintLoungeCouch(p: PainterHelpers): void {
  const { px, variant } = p;
  const defaultScheme = {
    deep: '#243b38',
    mid: '#345751',
    light: '#4d7a71',
    pillowA: '#e0a63e',
    pillowB: '#e07a63',
  } as const;
  const fabricSchemes = [
    defaultScheme,
    { deep: '#3b242a', mid: '#59363f', light: '#7a4b57', pillowA: '#6fa8dc', pillowB: '#f2c66d' },
    { deep: '#262b3d', mid: '#384059', light: '#525e80', pillowA: '#2bb3a3', pillowB: '#e0a63e' },
  ] as const;
  const scheme = fabricSchemes[variant % fabricSchemes.length] ?? defaultScheme;

  px(2, 18, 30, 3, 'rgba(6, 7, 12, 0.42)');
  // Walnut legs & plinth
  px(3, 17, 2, 3, STUDIO_PALETTE.walnut.warm);
  px(29, 17, 2, 3, STUDIO_PALETTE.walnut.warm);
  px(2, 15, 30, 2, STUDIO_PALETTE.walnut.mid);

  // Backrest & sculpted cushions
  px(1, 3, 32, 13, STUDIO_PALETTE.shell.outline);
  px(2, 4, 30, 7, scheme.mid);
  px(3, 4, 28, 2, scheme.light);
  // Armrests
  px(2, 7, 4, 9, scheme.deep);
  px(3, 7, 2, 6, scheme.light);
  px(28, 7, 4, 9, scheme.deep);
  px(29, 7, 2, 6, scheme.light);

  // Dual plush seat cushions
  px(6, 10, 10, 6, scheme.light);
  px(7, 11, 8, 4, scheme.mid);
  px(18, 10, 10, 6, scheme.light);
  px(19, 11, 8, 4, scheme.mid);
  px(16, 10, 2, 6, scheme.deep);

  // Throw pillows & knit blanket fold
  px(6, 6, 4, 4, scheme.pillowA);
  px(7, 7, 2, 2, STUDIO_PALETTE.cream.bright);
  px(23, 7, 4, 4, scheme.pillowB);
  px(11, 10, 4, 5, STUDIO_PALETTE.cream.mid);
  px(12, 11, 2, 3, STUDIO_PALETTE.cream.bright);
}

function paintBookshelf(p: PainterHelpers): void {
  const { px, variant } = p;
  const bookColors = ['#2bb3a3', '#e07a63', '#e0a63e', '#a394e8', '#6fa8dc', '#ebe2d3'] as const;

  px(2, 28, 22, 3, 'rgba(6, 7, 12, 0.42)');
  px(1, 2, 24, 27, STUDIO_PALETTE.shell.outline);
  px(2, 3, 22, 25, STUDIO_PALETTE.walnut.mid);
  px(2, 3, 22, 1, STUDIO_PALETTE.walnut.glint);

  // 3 recessed shelf bays
  for (const sy of [5, 13, 21]) {
    px(4, sy, 18, 6, STUDIO_PALETTE.walnut.deep);
    px(3, sy + 6, 20, 1, STUDIO_PALETTE.walnut.highlight);
  }

  // Row 1 books + tiny gold trophy
  for (let b = 0; b < 5; b += 1) {
    const col = bookColors[(b + variant) % bookColors.length] ?? '#2bb3a3';
    const h = 4 + (b % 2);
    px(5 + b * 2, 11 - h, 2, h, col);
  }
  // Tiny trophy
  px(18, 7, 3, 2, STUDIO_PALETTE.brass.glint);
  px(19, 9, 1, 2, STUDIO_PALETTE.brass.mid);

  // Row 2 vinyl sleeves & books
  px(5, 14, 5, 5, '#e07a63');
  px(6, 15, 3, 3, STUDIO_PALETTE.slate.deep);
  for (let b = 0; b < 4; b += 1) {
    const col = bookColors[(b + 2 + variant) % bookColors.length] ?? '#e0a63e';
    px(12 + b * 2, 14, 2, 5, col);
  }

  // Row 3 books + trailing succulent
  for (let b = 0; b < 6; b += 1) {
    const col = bookColors[(b + 3 + variant) % bookColors.length] ?? '#a394e8';
    px(5 + b * 2, 22, 2, 5, col);
  }
  px(18, 25, 3, 2, STUDIO_PALETTE.terracotta.mid);
  px(18, 23, 3, 2, STUDIO_PALETTE.foliage.light);
}

function paintSnackShelf(p: PainterHelpers): void {
  const { px, variant } = p;

  px(2, 26, 20, 3, 'rgba(6, 7, 12, 0.38)');
  px(1, 2, 22, 25, STUDIO_PALETTE.shell.outline);
  px(2, 3, 20, 23, STUDIO_PALETTE.slate.deep);
  px(2, 3, 2, 23, STUDIO_PALETTE.steel.mid);
  px(20, 3, 2, 23, STUDIO_PALETTE.steel.mid);

  for (const sy of [9, 16, 23]) {
    px(3, sy, 18, 1, STUDIO_PALETTE.oak.highlight);
    px(3, sy + 1, 18, 1, STUDIO_PALETTE.oak.shadow);
  }

  // Top: glass jars & ramen cups
  px(5, 5, 3, 4, STUDIO_PALETTE.glass.glint);
  px(6, 6, 1, 2, '#e0a63e');
  px(10, 6, 3, 3, '#e07a63');
  px(11, 6, 1, 1, STUDIO_PALETTE.cream.bright);
  px(15, 5, 4, 4, '#f2c66d');

  // Mid: colorful snack bags & matcha cans
  const colors = ['#2bb3a3', '#a394e8', '#e07a63', '#e0a63e'] as const;
  for (let i = 0; i < 4; i += 1) {
    const c = colors[(i + variant) % colors.length] ?? '#2bb3a3';
    px(5 + i * 4, 12, 3, 4, c);
    px(6 + i * 4, 13, 1, 1, STUDIO_PALETTE.cream.bright);
  }

  // Bottom: coffee bean bags & water bottles
  px(5, 18, 4, 5, STUDIO_PALETTE.walnut.warm);
  px(6, 19, 2, 2, STUDIO_PALETTE.cream.bright);
  px(11, 19, 3, 4, '#6fa8dc');
  px(16, 19, 3, 4, '#2bb3a3');
}

function paintPendantLamp(p: PainterHelpers): void {
  const { px, tick, accent } = p;
  const pulse = tick % 30 < 15;

  // Suspension cord
  px(7, 0, 2, 7, STUDIO_PALETTE.steel.shadow);
  px(7, 1, 1, 6, STUDIO_PALETTE.steel.light);

  // Brass neck + spun matte slate dome shade
  px(6, 7, 4, 2, STUDIO_PALETTE.brass.light);
  px(4, 9, 8, 2, STUDIO_PALETTE.slate.light);
  px(2, 11, 12, 3, STUDIO_PALETTE.slate.mid);
  px(3, 11, 10, 1, STUDIO_PALETTE.steel.highlight);
  px(3, 13, 10, 1, STUDIO_PALETTE.brass.mid);

  // Glowing filament bulb & soft downward pixel halo
  px(6, 14, 4, 2, pulse ? '#fff5cf' : '#ffdfa0');
  px(5, 16, 6, 2, hexWithAlpha('#ffd685', 0.35));
  px(4, 18, 8, 2, hexWithAlpha(accent === STUDIO_PALETTE.screen.teal ? '#ffd685' : accent, 0.16));
}

function paintQaOscilloscope(p: PainterHelpers): void {
  const { px, tick } = p;

  px(2, 24, 24, 3, 'rgba(6, 7, 12, 0.42)');
  // Steel bench & surface
  px(2, 14, 24, 11, STUDIO_PALETTE.shell.outline);
  px(3, 15, 22, 5, STUDIO_PALETTE.slate.mid);
  px(3, 15, 22, 1, STUDIO_PALETTE.steel.highlight);
  px(3, 20, 2, 5, STUDIO_PALETTE.steel.shadow);
  px(23, 20, 2, 5, STUDIO_PALETTE.steel.shadow);

  // CRT / OLED Scope chassis
  px(3, 4, 15, 11, STUDIO_PALETTE.shell.outline);
  px(4, 5, 13, 9, STUDIO_PALETTE.steel.mid);
  px(5, 6, 8, 6, '#061914');

  // Animated dual-trace sine/square wave
  for (let wx = 0; wx < 8; wx += 1) {
    const waveY = 8 + Math.round(Math.sin((wx + tick * 0.5) * 0.9) * 1.4);
    px(5 + wx, waveY, 1, 1, '#5effa8');
    if ((wx + Math.floor(tick / 4)) % 3 === 0) {
      px(5 + wx, 10, 1, 1, '#e0a63e');
    }
  }

  // Rotary dials + BNC probe leads
  px(14, 6, 2, 2, STUDIO_PALETTE.steel.glint);
  px(14, 9, 2, 2, '#e0a63e');
  px(14, 12, 1, 1, '#2bb3a3');

  // Bug triage checklist tablet on right side of bench
  px(19, 8, 6, 8, STUDIO_PALETTE.slate.light);
  px(20, 9, 4, 6, '#dbe5ee');
  px(21, 10, 2, 1, '#2bb3a3');
  px(21, 12, 2, 1, '#e0a63e');
  px(21, 14, 2, 1, '#e07a63');
}

function paintArtEasel(p: PainterHelpers): void {
  const { px, tick, variant } = p;

  px(3, 26, 18, 3, 'rgba(6, 7, 12, 0.38)');
  // Walnut A-frame legs
  px(5, 18, 2, 9, STUDIO_PALETTE.walnut.warm);
  px(17, 18, 2, 9, STUDIO_PALETTE.walnut.warm);
  px(11, 2, 2, 22, STUDIO_PALETTE.walnut.mid);
  px(4, 18, 16, 2, STUDIO_PALETTE.walnut.highlight);

  // Large studio display / canvas
  px(3, 4, 18, 14, STUDIO_PALETTE.shell.outline);
  px(4, 5, 16, 12, STUDIO_PALETTE.steel.shadow);
  // Artwork gradient inside canvas (warm sunset pixel landscape!)
  px(5, 6, 14, 3, '#3b285c');
  px(5, 9, 14, 3, '#c45162');
  px(5, 12, 14, 2, '#f2a154');
  px(5, 14, 14, 2, '#1c2438');
  // Animated stylus glint sweeping canvas
  const penX = 7 + ((Math.floor(tick / 6) + variant) % 9);
  px(penX, 10, 1, 3, STUDIO_PALETTE.cream.bright);

  // Paint / color swatch tray
  px(5, 19, 7, 2, STUDIO_PALETTE.cream.light);
  px(6, 19, 1, 1, '#e07a63');
  px(8, 19, 1, 1, '#e0a63e');
  px(10, 19, 1, 1, '#2bb3a3');
}

function paintSoundTurntable(p: PainterHelpers): void {
  const { px, tick } = p;

  px(2, 22, 24, 3, 'rgba(6, 7, 12, 0.42)');
  // Walnut & matte-slate synth desk
  px(2, 12, 24, 11, STUDIO_PALETTE.shell.outline);
  px(3, 13, 22, 6, STUDIO_PALETTE.walnut.mid);
  px(3, 13, 22, 1, STUDIO_PALETTE.walnut.glint);
  px(3, 19, 2, 4, STUDIO_PALETTE.steel.shadow);
  px(23, 19, 2, 4, STUDIO_PALETTE.steel.shadow);

  // Turntable platter & spinning vinyl record
  px(4, 7, 11, 8, STUDIO_PALETTE.slate.light);
  px(5, 8, 7, 6, STUDIO_PALETTE.shell.dark);
  px(7, 10, 3, 2, '#a394e8'); // vinyl center label
  const spinPos = Math.floor(tick / 3) % 4;
  const glintOffsets: readonly [number, number][] = [
    [6, 9],
    [10, 9],
    [10, 12],
    [6, 12],
  ];
  const glint = glintOffsets[spinPos] ?? [6, 9];
  px(glint[0], glint[1], 1, 1, STUDIO_PALETTE.steel.glint);
  // Tonearm
  px(13, 8, 1, 5, STUDIO_PALETTE.steel.glint);

  // Animated 5-band violet/teal EQ spectrum display
  px(16, 6, 9, 9, STUDIO_PALETTE.screen.bg);
  px(16, 6, 9, 1, STUDIO_PALETTE.steel.mid);
  for (let band = 0; band < 4; band += 1) {
    const height = 2 + ((Math.floor(tick / 4) + band * 2) % 5);
    const col = band % 2 === 0 ? '#a394e8' : '#2bb3a3';
    px(17 + band * 2, 14 - height, 1, height, col);
  }
}

export function renderProp(
  ctx: PixelCanvasContext,
  propType: PropType,
  x: number,
  y: number,
  scale = 1,
  frameTick = 0,
  options: PropRenderOptions = {},
): void {
  const def = PROP_CATALOG[propType];
  const p = createPainterHelpers(ctx, def, x, y, scale, frameTick, options);

  switch (propType) {
    case 'workstation_dual':
      paintWorkstationDual(p);
      return;
    case 'refrigerator':
      paintRefrigerator(p);
      return;
    case 'espresso_machine':
      paintEspressoMachine(p);
      return;
    case 'server_rack':
      paintServerRack(p);
      return;
    case 'whiteboard_release':
      paintWhiteboardRelease(p);
      return;
    case 'plant_monstera':
      paintPlantMonstera(p);
      return;
    case 'plant_fiddle':
      paintPlantFiddle(p);
      return;
    case 'water_cooler':
      paintWaterCooler(p);
      return;
    case 'lounge_couch':
      paintLoungeCouch(p);
      return;
    case 'bookshelf':
      paintBookshelf(p);
      return;
    case 'snack_shelf':
      paintSnackShelf(p);
      return;
    case 'pendant_lamp':
      paintPendantLamp(p);
      return;
    case 'qa_oscilloscope':
      paintQaOscilloscope(p);
      return;
    case 'art_easel':
      paintArtEasel(p);
      return;
    case 'sound_turntable':
      paintSoundTurntable(p);
      return;
  }
}
