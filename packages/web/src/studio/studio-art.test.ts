import type { AgentIdentity } from '@bureauhaus/core';
import { describe, expect, it } from 'vitest';
import {
  ACCESSORY_IDS,
  AVATAR_DIRECTIONS,
  AVATAR_SPRITE_HEIGHT,
  AVATAR_SPRITE_WIDTH,
  AVATAR_STATES,
  DESK_COMPANION_IDS,
  DESK_COMPANION_SIZE,
  HAIR_COLOR_IDS,
  HAIR_STYLE_IDS,
  OUTFIT_IDS,
  SKIN_TONE_IDS,
  composeAvatarConfig,
  randomizeAvatarConfig,
  renderAvatarFrame,
  renderDeskCompanion,
  resolveAgentAvatarConfig,
} from './avatar-composer.js';
import {
  ALLOWED_PACK_SPDX_LICENSES,
  DecorationPackValidationError,
  assertValidDecorationPackManifest,
  createBuiltInStudioManifest,
  validateDecorationPackManifest,
} from './manifest-schema.js';
import {
  DEPARTMENT_PALETTES,
  TIME_OF_DAY_PRESETS,
  getTimeOfDayLighting,
  type PixelCanvasContext,
} from './palette.js';
import {
  PROP_CATALOG,
  PROP_TYPES,
  renderProp,
} from './props-catalog.js';
import {
  STUDIO_FLOOR_STYLES,
  createDefaultStudioLayout,
  renderLightingLayer,
  renderStudioEnvironment,
  renderStudioScene,
} from './room-art.js';

interface RecordedDrawCall {
  readonly fillStyle: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function createAuditedMockCanvasContext(maxWidth: number, maxHeight: number): {
  ctx: PixelCanvasContext;
  draws: RecordedDrawCall[];
  snapshot: () => string;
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
      // No-op for audit recording
    },
    fillRect(x, y, w, h) {
      draws.push({ fillStyle: currentStyle, x, y, w, h });
    },
  };

  return {
    ctx,
    draws,
    snapshot() {
      return draws
        .map((d) => `${String(d.x)},${String(d.y)},${String(d.w)},${String(d.h)}:${d.fillStyle}`)
        .join('|');
    },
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

describe('studio palette and dynamic time-of-day lighting engine', () => {
  it('exposes calibrated department palettes aligned with Studio design tokens', () => {
    expect(DEPARTMENT_PALETTES.core.base).toBe('#2bb3a3');
    expect(DEPARTMENT_PALETTES.qa.base).toBe('#e0a63e');
    expect(DEPARTMENT_PALETTES.art.base).toBe('#e07a63');
    expect(DEPARTMENT_PALETTES.sound.base).toBe('#a394e8');
    expect(DEPARTMENT_PALETTES.release.base).toBe('#6fa8dc');
  });

  it('interpolates continuously across 0..24 hours and wraps out-of-range inputs', () => {
    const minusOne = getTimeOfDayLighting(-1);
    const twentyThree = getTimeOfDayLighting(23);
    expect(minusOne).toEqual(twentyThree);

    const twentyFive = getTimeOfDayLighting(25);
    const one = getTimeOfDayLighting(1);
    expect(twentyFive).toEqual(one);

    for (let h = 0; h < 24; h += 0.5) {
      const state = getTimeOfDayLighting(h);
      expect(state.skyGradient).toHaveLength(4);
      for (const stop of state.skyGradient) {
        expect(stop).toMatch(/^#[0-9a-f]{6}$/);
      }
      expect(state.starIntensity).toBeGreaterThanOrEqual(0);
      expect(state.starIntensity).toBeLessThanOrEqual(1);
      expect(state.skylineWindowLitRatio).toBeGreaterThanOrEqual(0);
      expect(state.skylineWindowLitRatio).toBeLessThanOrEqual(1);
      expect(state.lampGlowStrength).toBeGreaterThanOrEqual(0);
      expect(state.lampGlowStrength).toBeLessThanOrEqual(1);
      expect(state.monitorGlowStrength).toBeGreaterThanOrEqual(0);
      expect(state.monitorGlowStrength).toBeLessThanOrEqual(1);
      expect(state.windowShaftIntensity).toBeGreaterThanOrEqual(0);
      expect(state.windowShaftIntensity).toBeLessThanOrEqual(1);
    }
  });

  it('produces physically distinct morning, daylight, golden_hour, and midnight presets', () => {
    const midnight = getTimeOfDayLighting('midnight');
    const morning = getTimeOfDayLighting('morning');
    const daylight = getTimeOfDayLighting('daylight');
    const goldenHour = getTimeOfDayLighting('golden_hour');

    expect(midnight.celestialBody).toBe('moon');
    expect(midnight.starIntensity).toBeGreaterThan(0.8);
    expect(midnight.skylineWindowLitRatio).toBeGreaterThan(0.75);
    expect(midnight.lampGlowStrength).toBeGreaterThan(0.85);
    expect(midnight.monitorGlowStrength).toBeGreaterThan(0.85);

    expect(daylight.celestialBody).toBe('sun');
    expect(daylight.starIntensity).toBe(0);
    expect(daylight.skylineWindowLitRatio).toBeLessThan(0.15);
    expect(daylight.lampGlowStrength).toBeLessThan(0.25);
    expect(daylight.windowShaftIntensity).toBeGreaterThan(0.65);

    expect(goldenHour.celestialBody).toBe('sun');
    expect(goldenHour.windowShaftIntensity).toBeGreaterThan(daylight.windowShaftIntensity);
    expect(goldenHour.lampGlowStrength).toBeGreaterThan(daylight.lampGlowStrength);

    expect(morning.skyGradient).not.toEqual(midnight.skyGradient);
    expect(morning.skyGradient).not.toEqual(daylight.skyGradient);
    expect(goldenHour.skyGradient).not.toEqual(daylight.skyGradient);
  });
});

describe('props catalog and animated Canvas 2D painters', () => {
  it('renders every catalog prop cleanly without NaN, negative, or out-of-bounds draws', () => {
    const scales = [1, 2] as const;
    const ticks = [0, 3, 7, 14, 21] as const;

    for (const propType of PROP_TYPES) {
      const def = PROP_CATALOG[propType];
      expect(def.pixelWidth).toBeGreaterThan(0);
      expect(def.pixelHeight).toBeGreaterThan(0);
      expect(def.footprintWidthTiles).toBeGreaterThanOrEqual(1);
      expect(def.footprintHeightTiles).toBeGreaterThanOrEqual(1);

      for (const scale of scales) {
        const maxW = def.pixelWidth * scale;
        const maxH = def.pixelHeight * scale;
        for (const tick of ticks) {
          const mock = createAuditedMockCanvasContext(maxW, maxH);
          renderProp(mock.ctx, propType, 0, 0, scale, tick, {
            accentColor: '#2bb3a3',
            variant: 2,
            active: true,
          });
          mock.assertAllInBounds();
        }
      }
    }
  });

  it('animates refrigerator doorOpen glow and espresso_machine rising steam across ticks', () => {
    const fridgeDef = PROP_CATALOG.refrigerator;
    const closedMock = createAuditedMockCanvasContext(
      fridgeDef.pixelWidth * 2,
      fridgeDef.pixelHeight * 2,
    );
    renderProp(closedMock.ctx, 'refrigerator', 0, 0, 2, 0, { doorOpen: false });
    closedMock.assertAllInBounds();

    const openMock = createAuditedMockCanvasContext(
      fridgeDef.pixelWidth * 2,
      fridgeDef.pixelHeight * 2,
    );
    renderProp(openMock.ctx, 'refrigerator', 0, 0, 2, 0, { doorOpen: true });
    openMock.assertAllInBounds();
    expect(openMock.snapshot()).not.toBe(closedMock.snapshot());
    expect(
      openMock.draws.some((d) => d.fillStyle === '#d8fbff' || d.fillStyle.startsWith('rgba(106, 213, 235')),
    ).toBe(true);

    const espressoDef = PROP_CATALOG.espresso_machine;
    const espressoT0 = createAuditedMockCanvasContext(
      espressoDef.pixelWidth * 2,
      espressoDef.pixelHeight * 2,
    );
    renderProp(espressoT0.ctx, 'espresso_machine', 0, 0, 2, 0, { active: true });
    espressoT0.assertAllInBounds();

    const espressoT4 = createAuditedMockCanvasContext(
      espressoDef.pixelWidth * 2,
      espressoDef.pixelHeight * 2,
    );
    renderProp(espressoT4.ctx, 'espresso_machine', 0, 0, 2, 4, { active: true });
    espressoT4.assertAllInBounds();
    expect(espressoT4.snapshot()).not.toBe(espressoT0.snapshot());

    for (const animatedProp of [
      'workstation_dual',
      'server_rack',
      'water_cooler',
      'qa_oscilloscope',
      'sound_turntable',
    ] as const) {
      const def = PROP_CATALOG[animatedProp];
      const frameA = createAuditedMockCanvasContext(def.pixelWidth, def.pixelHeight);
      const frameB = createAuditedMockCanvasContext(def.pixelWidth, def.pixelHeight);
      renderProp(frameA.ctx, animatedProp, 0, 0, 1, 0, { active: true });
      renderProp(frameB.ctx, animatedProp, 0, 0, 1, 9, { active: true });
      expect(frameB.snapshot()).not.toBe(frameA.snapshot());
    }
  });
});

describe('procedural modular avatar composer and multi-state renderer', () => {
  it('generates deterministic avatars for identical seeds and rich diversity across 50 seeds', () => {
    const first = composeAvatarConfig('agent-core-alpha');
    const second = composeAvatarConfig('agent-core-alpha');
    expect(first).toEqual(second);

    const skins = new Set<string>();
    const hairs = new Set<string>();
    const hairColors = new Set<string>();
    const outfits = new Set<string>();
    const accessories = new Set<string>();

    for (let i = 1; i <= 50; i += 1) {
      const cfg = composeAvatarConfig(`agent-${String(i).padStart(2, '0')}`);
      expect(SKIN_TONE_IDS).toContain(cfg.skin);
      expect(HAIR_STYLE_IDS).toContain(cfg.hair);
      expect(HAIR_COLOR_IDS).toContain(cfg.hair_color);
      expect(OUTFIT_IDS).toContain(cfg.outfit);
      expect(ACCESSORY_IDS).toContain(cfg.accessory);
      skins.add(cfg.skin);
      hairs.add(cfg.hair);
      hairColors.add(cfg.hair_color);
      outfits.add(cfg.outfit);
      accessories.add(cfg.accessory);
    }

    expect(skins.size).toBeGreaterThanOrEqual(5);
    expect(hairs.size).toBeGreaterThanOrEqual(8);
    expect(hairColors.size).toBeGreaterThanOrEqual(7);
    expect(outfits.size).toBeGreaterThanOrEqual(7);
    expect(accessories.size).toBeGreaterThanOrEqual(6);
  });

  it('supports randomizeAvatarConfig and resolves persisted AgentIdentity configs', () => {
    let seq = 0.05;
    const rng = () => {
      seq = (seq + 0.173) % 1;
      return seq;
    };
    const randomA = randomizeAvatarConfig(rng, 'qa');
    const randomB = randomizeAvatarConfig(rng, 'art');
    expect(randomA.badge).toBe('qa');
    expect(randomB.badge).toBe('art');
    expect(randomA.seed).not.toBe(randomB.seed);

    const identity: AgentIdentity = {
      id: 'agent-persisted-7',
      display_name: 'Nora',
      department_id: 'sound',
      seat_id: 'sound-desk-1',
      avatar_seed: 'nora-seed',
      avatar_config_json: JSON.stringify({
        hair: 'twin_buns',
        accessory: 'studio_headphones',
      }),
      status: 'working',
      current_card_id: 't_016',
      latest_artifact_id: null,
      last_seen_at: '2026-12-14T00:00:00.000Z',
    };
    const resolved = resolveAgentAvatarConfig(identity);
    expect(resolved.hair).toBe('twin_buns');
    expect(resolved.accessory).toBe('studio_headphones');
    expect(resolved.badge).toBe('sound');
  });

  it('renders all 6 states and 4 directions across frames cleanly within sprite bounds', () => {
    const config = composeAvatarConfig('avatar-render-check', {
      hair: 'ponytail',
      accessory: 'round_glasses',
      badge: 'core',
    });
    const scale = 3;
    const maxW = AVATAR_SPRITE_WIDTH * scale;
    const maxH = AVATAR_SPRITE_HEIGHT * scale;

    for (const state of AVATAR_STATES) {
      for (const dir of AVATAR_DIRECTIONS) {
        const snapshots = new Set<string>();
        for (const tick of [0, 4, 8, 12, 94]) {
          const mock = createAuditedMockCanvasContext(maxW, maxH);
          renderAvatarFrame(mock.ctx, 0, 0, scale, config, state, dir, tick);
          mock.assertAllInBounds();
          snapshots.add(mock.snapshot());
        }
        if (state === 'walk' || state === 'celebrate' || state === 'blocked') {
          expect(snapshots.size).toBeGreaterThan(1);
        }
      }
    }

    const blockedMock = createAuditedMockCanvasContext(maxW, maxH);
    renderAvatarFrame(blockedMock.ctx, 0, 0, scale, config, 'blocked', 'down', 0);
    const celebrateMock = createAuditedMockCanvasContext(maxW, maxH);
    renderAvatarFrame(celebrateMock.ctx, 0, 0, scale, config, 'celebrate', 'down', 4);
    expect(blockedMock.snapshot()).not.toBe(celebrateMock.snapshot());

    for (const quirk of DESK_COMPANION_IDS) {
      if (quirk === 'none') continue;
      const compMock = createAuditedMockCanvasContext(
        DESK_COMPANION_SIZE * 2,
        DESK_COMPANION_SIZE * 2,
      );
      renderDeskCompanion(compMock.ctx, quirk, 0, 0, 2, 10);
      compMock.assertAllInBounds();
    }
  });
});

describe('studio architectural layout, rooms, and multi-source lighting', () => {
  it('constructs a complete non-overlapping default studio covering all suites and floor styles', () => {
    const layout = createDefaultStudioLayout();
    expect(layout.tileSize).toBe(16);
    expect(layout.rooms.map((r) => r.id)).toEqual([
      'core',
      'qa',
      'art',
      'sound',
      'lounge',
      'release_hub',
    ]);

    const seenFloors = new Set<string>();
    for (const room of layout.rooms) {
      seenFloors.add(room.floorStyle);
      if (room.secondaryFloorSplit) {
        seenFloors.add(room.secondaryFloorSplit.style);
      }
      expect(room.zone.x).toBeGreaterThanOrEqual(1);
      expect(room.zone.y).toBeGreaterThanOrEqual(1);
      expect(room.zone.x + room.zone.width).toBeLessThanOrEqual(layout.widthTiles - 1);
      expect(room.zone.y + room.zone.height).toBeLessThanOrEqual(layout.heightTiles - 1);
    }
    for (const floorStyle of STUDIO_FLOOR_STYLES) {
      expect(seenFloors.has(floorStyle)).toBe(true);
    }

    for (const prop of layout.props) {
      const def = PROP_CATALOG[prop.propType];
      expect(prop.tileX).toBeGreaterThanOrEqual(0);
      expect(prop.tileY).toBeGreaterThanOrEqual(0);
      expect(prop.tileX + def.footprintWidthTiles).toBeLessThanOrEqual(layout.widthTiles);
      expect(prop.tileY + def.footprintHeightTiles).toBeLessThanOrEqual(layout.heightTiles);
    }

    const lounge = layout.rooms.find((r) => r.id === 'lounge');
    const ops = layout.rooms.find((r) => r.id === 'release_hub');
    expect(lounge?.wallDoorGap).toBeDefined();
    expect(ops?.wallDoorGap).toBeDefined();
    expect(lounge?.glassPartitionRow?.tileY).toBe(10);
    expect(ops?.glassPartitionRow?.tileY).toBe(10);
  });

  it('renders environment, lighting, and full studio scene within bounds across all times of day', () => {
    const layout = createDefaultStudioLayout();
    const scale = 2;
    const widthPx = layout.widthTiles * layout.tileSize * scale;
    const heightPx = layout.heightTiles * layout.tileSize * scale;

    const sceneSnapshots: string[] = [];
    for (const preset of TIME_OF_DAY_PRESETS) {
      const timeState = getTimeOfDayLighting(preset);

      const envMock = createAuditedMockCanvasContext(widthPx, heightPx);
      renderStudioEnvironment(envMock.ctx, layout, timeState, 12, { scale });
      envMock.assertAllInBounds();

      const lightMock = createAuditedMockCanvasContext(widthPx, heightPx);
      renderLightingLayer(lightMock.ctx, layout, timeState, 12, {
        scale,
        openFridgeIds: new Set(['cafe-fridge']),
      });
      lightMock.assertAllInBounds();

      const sceneMock = createAuditedMockCanvasContext(widthPx, heightPx);
      renderStudioScene(sceneMock.ctx, layout, timeState, 12, {
        scale,
        openFridgeIds: new Set(['cafe-fridge']),
      });
      sceneMock.assertAllInBounds();
      sceneSnapshots.push(sceneMock.snapshot());
    }

    expect(new Set(sceneSnapshots).size).toBe(TIME_OF_DAY_PRESETS.length);
  });
});

describe('decoration pack manifest schema validation', () => {
  it('validates the built-in studio manifest and permissive CC0/MIT/Apache-2.0 packs', () => {
    const builtIn = createBuiltInStudioManifest();
    const builtInResult = validateDecorationPackManifest(builtIn);
    expect(builtInResult.ok).toBe(true);
    if (builtInResult.ok) {
      expect(builtInResult.manifest.license).toBe('Apache-2.0');
      expect(builtInResult.manifest.props.length).toBe(PROP_TYPES.length);
    }

    for (const spdx of ['CC0-1.0', 'MIT', 'Apache-2.0'] as const) {
      expect(ALLOWED_PACK_SPDX_LICENSES).toContain(spdx);
      const parsed = assertValidDecorationPackManifest({
        id: 'cozy-plants-pack',
        name: 'Cozy Plants Pack',
        version: '1.2.0',
        license: spdx.toLowerCase(),
        tileSize: 16,
        props: [
          {
            id: 'bonsai-desk',
            label: 'Desk Bonsai',
            pixelWidth: 16,
            pixelHeight: 20,
            footprintWidthTiles: 1,
            footprintHeightTiles: 1,
            walkable: false,
          },
        ],
        palettes: {
          leaf: ['#1d4f3b', '#2f7553', '#85d198'],
        },
      });
      expect(parsed.license).toBe(spdx);
    }
  });

  it('fails closed when license is missing, empty, or proprietary/non-redistributable', () => {
    const base = {
      id: 'bad-pack',
      name: 'Unlicensed Pack',
      version: '0.1.0',
      tileSize: 16,
      props: [],
      palettes: {
        main: ['#111318', '#2bb3a3'],
      },
    };

    const missingResult = validateDecorationPackManifest(base);
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) {
      expect(missingResult.errors.some((e) => e.code === 'MISSING_LICENSE')).toBe(true);
    }

    for (const disallowed of [
      '',
      '   ',
      'PROPRIETARY',
      'All Rights Reserved',
      'UNLICENSED',
      'CC-BY-NC-4.0',
      'itch-personal-only',
    ]) {
      const res = validateDecorationPackManifest({ ...base, license: disallowed });
      expect(res.ok).toBe(false);
    }

    expect(() => assertValidDecorationPackManifest(base)).toThrow(
      DecorationPackValidationError,
    );
  });

  it('fails closed on invalid version, tileSize, duplicate prop ids, and bad palette colors', () => {
    const invalid = validateDecorationPackManifest({
      id: 'INVALID ID',
      name: '',
      version: 'v1',
      license: 'MIT',
      tileSize: 13,
      props: [
        {
          id: 'dup-prop',
          label: 'Prop A',
          pixelWidth: 16,
          pixelHeight: 16,
          footprintWidthTiles: 1,
          footprintHeightTiles: 1,
          walkable: false,
        },
        {
          id: 'dup-prop',
          label: 'Prop B',
          pixelWidth: 16,
          pixelHeight: 16,
          footprintWidthTiles: 1,
          footprintHeightTiles: 1,
          walkable: false,
        },
      ],
      palettes: {
        bad: ['not-a-color'],
      },
    });

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const codes = new Set(invalid.errors.map((e) => e.code));
      expect(codes.has('INVALID_ID')).toBe(true);
      expect(codes.has('INVALID_NAME')).toBe(true);
      expect(codes.has('INVALID_VERSION')).toBe(true);
      expect(codes.has('INVALID_TILE_SIZE')).toBe(true);
      expect(codes.has('INVALID_PROPS')).toBe(true);
      expect(codes.has('INVALID_PALETTES')).toBe(true);
    }
  });
});
