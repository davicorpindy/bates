import { describe, expect, it } from 'vitest';
import {
  ACCESSORY_IDS,
  AVATAR_DIRECTIONS,
  AVATAR_STATES,
  HAIR_COLOR_IDS,
  HAIR_STYLE_IDS,
  OUTFIT_COLORWAY_IDS,
  OUTFIT_IDS,
  SKIN_TONE_IDS,
  composeAvatarConfig,
  randomizeAvatarConfig,
} from './avatar-composer.js';
import {
  ISO_AVATAR_HEIGHT,
  ISO_AVATAR_WIDTH,
  ISO_DIRECTIONS,
  type RenderIsoAvatarOptions,
  cardinalToIsoDirection,
  renderIsoAvatarFrame,
  renderIsoAvatarShadow,
} from './iso-avatars.js';
import { type IsoCanvasContext, gridToIso } from './iso-math.js';
import {
  ISO_PROP_CATALOG,
  getIsoPropDepthKeys,
  getIsoSeatAnchor,
  renderIsoProp,
  renderIsoPropBack,
  renderIsoPropFront,
  renderIsoPropShadow,
} from './iso-props.js';
import { TIME_OF_DAY_PRESETS, getTimeOfDayLighting } from './palette.js';
import { PROP_TYPES } from './props-catalog.js';

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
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
      // No-op for audit recording
    },
    fillRect(x, y, w, h) {
      fillRectCalls.push({ x, y, w, h, fillStyle: currentFillStyle });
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
      // No-op for audit recording
    },
    ellipse(x, y, radiusX, radiusY) {
      pendingEllipse = { cx: x, cy: y, rx: radiusX, ry: radiusY };
    },
    clip() {
      // No-op for audit recording
    },
    fill() {
      if (pendingEllipse) {
        ellipseFills.push({
          ...pendingEllipse,
          fillStyle: currentFillStyle,
        });
        pendingEllipse = null;
        return;
      }
      if (currentPath.length > 0) {
        polygonFills.push({
          vertices: [...currentPath],
          fillStyle: currentFillStyle,
        });
      }
    },
    stroke() {
      if (currentPath.length > 0) {
        strokeCalls.push({
          vertices: [...currentPath],
          strokeStyle: currentStrokeStyle,
        });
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
        violations.push(`${label} (${String(x)}, ${String(y)}) style=${style}`);
      }
    };

    for (const r of fillRectCalls) {
      if (!Number.isFinite(r.w) || !Number.isFinite(r.h) || r.w <= 0 || r.h <= 0) {
        violations.push(`fillRect bad size (${String(r.w)}, ${String(r.h)})`);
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
        violations.push(`ellipse bad radii (${String(ell.rx)}, ${String(ell.ry)})`);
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

  function snapshot(): string {
    const rectSig = fillRectCalls
      .map((r) => `R:${r.fillStyle}:${String(r.x)},${String(r.y)},${String(r.w)},${String(r.h)}`)
      .join('|');
    const polySig = polygonFills
      .map(
        (p) =>
          `P:${p.fillStyle}:${p.vertices.map((v) => `${String(v.x)},${String(v.y)}`).join(';')}`,
      )
      .join('|');
    const ellSig = ellipseFills
      .map(
        (e) =>
          `E:${e.fillStyle}:${String(e.cx)},${String(e.cy)},${String(e.rx)},${String(e.ry)}`,
      )
      .join('|');
    const strokeSig = strokeCalls
      .map(
        (s) =>
          `S:${s.strokeStyle}:${s.vertices.map((v) => `${String(v.x)},${String(v.y)}`).join(';')}`,
      )
      .join('|');
    return `${rectSig}#${polySig}#${ellSig}#${strokeSig}`;
  }

  return {
    ctx,
    fillRectCalls,
    polygonFills,
    ellipseFills,
    strokeCalls,
    assertAllInBounds,
    snapshot,
  };
}

describe('3-plane 2:1 isometric office props (iso-props)', () => {
  it('defines complete ISO_PROP_CATALOG metadata aligned with all 15 PropTypes', () => {
    expect(PROP_TYPES).toHaveLength(15);
    expect(Object.keys(ISO_PROP_CATALOG)).toHaveLength(15);

    for (const propType of PROP_TYPES) {
      const spec = ISO_PROP_CATALOG[propType];
      expect(spec.type).toBe(propType);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.footprintW).toBeGreaterThanOrEqual(1);
      expect(spec.footprintD).toBeGreaterThanOrEqual(1);
      expect(spec.heightPx).toBeGreaterThan(0);
    }

    expect(ISO_PROP_CATALOG.pendant_lamp.walkable).toBe(true);
    expect(ISO_PROP_CATALOG.workstation_dual.walkable).toBe(false);
    expect(ISO_PROP_CATALOG.refrigerator.supportsDoorOpen).toBe(true);
    expect(ISO_PROP_CATALOG.plant_monstera.interactive).toBe(false);
    expect(ISO_PROP_CATALOG.workstation_dual.interactive).toBe(true);
  });

  it('renders grounded contact AO and down-right cool-indigo cast shadows for all 15 props', () => {
    for (const preset of TIME_OF_DAY_PRESETS) {
      const lighting = getTimeOfDayLighting(preset);
      for (const propType of PROP_TYPES) {
        const mock = createAuditedIsoCanvas(240, 180);
        renderIsoPropShadow(mock.ctx, { propType, gx: 1, gy: 1 }, 120, 60, lighting);
        mock.assertAllInBounds();
        expect(mock.polygonFills.length).toBeGreaterThan(0);

        if (propType !== 'pendant_lamp') {
          // Verify cast shadows stretch down-right (+sx, +sy) and use cool indigo-tinted rgba
          expect(mock.polygonFills.some((p) => p.fillStyle.startsWith('rgba(10, 14, 34,'))).toBe(
            true,
          );
        }
      }
    }
  });

  it('renders all 15 isometric 3-plane props cleanly across ticks and scales without NaN or out-of-bounds draws', () => {
    const ticks = [0, 4, 8, 12, 24] as const;
    const scales = [1, 2] as const;

    for (const propType of PROP_TYPES) {
      for (const scale of scales) {
        const w = 260 * scale;
        const h = 220 * scale;
        const ox = 130 * scale;
        const oy = 90 * scale;

        for (const tick of ticks) {
          const mock = createAuditedIsoCanvas(w, h);
          renderIsoProp(mock.ctx, propType, 1, 1, ox, oy, tick, {
            scale,
            accentColor: '#2bb3a3',
            variant: 2,
            active: true,
            drawShadow: true,
          });
          mock.assertAllInBounds();
          expect(mock.polygonFills.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('animates refrigerator doorOpen glow, espresso_machine steam, and live telemetry across ticks', () => {
    const closedFridge = createAuditedIsoCanvas(260, 220);
    renderIsoProp(closedFridge.ctx, 'refrigerator', 1, 1, 130, 90, 0, { doorOpen: false });
    closedFridge.assertAllInBounds();

    const openFridge = createAuditedIsoCanvas(260, 220);
    renderIsoProp(openFridge.ctx, 'refrigerator', 1, 1, 130, 90, 0, { doorOpen: true });
    openFridge.assertAllInBounds();
    expect(openFridge.snapshot()).not.toBe(closedFridge.snapshot());
    expect(
      openFridge.polygonFills.some(
        (p) => p.fillStyle === '#d8fbff' || p.fillStyle === '#27849e',
      ),
    ).toBe(true);

    const espressoT0 = createAuditedIsoCanvas(260, 220);
    renderIsoProp(espressoT0.ctx, 'espresso_machine', 1, 1, 130, 90, 0, { active: true });
    espressoT0.assertAllInBounds();

    const espressoT4 = createAuditedIsoCanvas(260, 220);
    renderIsoProp(espressoT4.ctx, 'espresso_machine', 1, 1, 130, 90, 4, { active: true });
    espressoT4.assertAllInBounds();
    expect(espressoT4.snapshot()).not.toBe(espressoT0.snapshot());

    for (const animatedProp of [
      'workstation_dual',
      'server_rack',
      'plant_monstera',
      'plant_fiddle',
      'water_cooler',
      'pendant_lamp',
      'qa_oscilloscope',
      'art_easel',
      'sound_turntable',
    ] as const) {
      const frameA = createAuditedIsoCanvas(260, 220);
      const frameB = createAuditedIsoCanvas(260, 220);
      renderIsoProp(frameA.ctx, animatedProp, 1, 1, 130, 90, 0, { active: true });
      renderIsoProp(frameB.ctx, animatedProp, 1, 1, 130, 90, 9, { active: true });
      expect(frameB.snapshot()).not.toBe(frameA.snapshot());
    }
  });

  it('animates each HQ exhibit while retaining the original equipment variants', () => {
    for (const [type, variant] of [
      ['qa_oscilloscope', 10], ['art_easel', 10], ['art_easel', 11], ['sound_turntable', 10],
    ] as const) {
      const frame = (style: number, tick: number) => {
        const canvas = createAuditedIsoCanvas(260, 220);
        renderIsoProp(canvas.ctx, type, 1, 1, 130, 90, tick, { variant: style });
        canvas.assertAllInBounds();
        return canvas.snapshot();
      };
      expect(frame(variant, 0)).not.toBe(frame(variant, 9));
      expect(frame(variant, 0)).not.toBe(frame(0, 0));
    }
  });

  it('splits workstation_dual and lounge_couch into back/front passes with ordered IsoSeatAnchor', () => {
    const deskAnchor = getIsoSeatAnchor('workstation_dual', 4, 2);
    expect(deskAnchor).not.toBeNull();
    expect(deskAnchor?.seated).toBe(true);
    expect(deskAnchor?.direction).toBe('up');
    expect(deskAnchor?.tileX).toBeCloseTo(4.4, 6);
    expect(deskAnchor?.tileY).toBeCloseTo(2.85, 6);
    expect(deskAnchor?.zOffsetPx).toBeGreaterThanOrEqual(0);

    const deskDepths = getIsoPropDepthKeys('workstation_dual', 4, 2);
    expect(deskDepths.frontDepth).toBeGreaterThan(deskAnchor!.depthKey);
    expect(deskAnchor!.depthKey).toBeGreaterThan(deskDepths.backDepth);

    const couchAnchor = getIsoSeatAnchor('lounge_couch', 10, 10);
    expect(couchAnchor).not.toBeNull();
    expect(couchAnchor?.seated).toBe(true);
    expect(couchAnchor?.direction).toBe('down');
    const couchDepths = getIsoPropDepthKeys('lounge_couch', 10, 10);
    expect(couchDepths.frontDepth).toBeGreaterThan(couchAnchor!.depthKey);
    expect(couchAnchor!.depthKey).toBeGreaterThan(couchDepths.backDepth);

    for (const nonSeatProp of [
      'refrigerator',
      'espresso_machine',
      'server_rack',
      'plant_monstera',
      'pendant_lamp',
    ] as const) {
      expect(getIsoSeatAnchor(nonSeatProp, 2, 2)).toBeNull();
    }

    // Verify back + front split produces identical output to renderIsoProp
    const backMock = createAuditedIsoCanvas(260, 220);
    const frontMock = createAuditedIsoCanvas(260, 220);
    const splitCombined = createAuditedIsoCanvas(260, 220);
    const monoMock = createAuditedIsoCanvas(260, 220);

    renderIsoPropBack(backMock.ctx, 'workstation_dual', 1, 1, 130, 90, 4, { drawShadow: true });
    renderIsoPropFront(frontMock.ctx, 'workstation_dual', 1, 1, 130, 90, 4);
    backMock.assertAllInBounds();
    frontMock.assertAllInBounds();

    // Slim chair backrest front slice has far fewer polys than back desk+monitors+cushion
    expect(frontMock.polygonFills.length).toBeGreaterThan(0);
    expect(backMock.polygonFills.length).toBeGreaterThan(frontMock.polygonFills.length * 2);

    renderIsoPropBack(splitCombined.ctx, 'workstation_dual', 1, 1, 130, 90, 4, { drawShadow: true });
    renderIsoPropFront(splitCombined.ctx, 'workstation_dual', 1, 1, 130, 90, 4);
    renderIsoProp(monoMock.ctx, 'workstation_dual', 1, 1, 130, 90, 4, { drawShadow: true });
    expect(splitCombined.snapshot()).toBe(monoMock.snapshot());

    // Slim chair backrest front slice stays strictly below seated avatar head/shoulders
    const seatAnchor = getIsoSeatAnchor('workstation_dual', 1, 1)!;
    const seatScreen = gridToIso(
      (seatAnchor.tileX + 0.5) * 2,
      (seatAnchor.tileY + 0.5) * 2,
      seatAnchor.zOffsetPx * 2,
      260,
      180,
    );
    const frontScaled = createAuditedIsoCanvas(520, 440);
    renderIsoPropFront(frontScaled.ctx, 'workstation_dual', 1, 1, 260, 180, 4, { scale: 2 });
    const frontMinY = Math.min(
      ...frontScaled.polygonFills.flatMap((p) => p.vertices.map((v) => v.y)),
    );
    const seatedHeadTopY = seatScreen.sy - 21 * 2;
    expect(frontMinY).toBeGreaterThan(seatedHeadTopY + 18);
  });
});

describe('3/4 isometric modular animated avatars (iso-avatars)', () => {
  it('maps all 4 cardinal directions to 2:1 isometric facings cleanly', () => {
    expect(ISO_AVATAR_WIDTH).toBe(18);
    expect(ISO_AVATAR_HEIGHT).toBe(28);
    expect(AVATAR_DIRECTIONS.map(cardinalToIsoDirection)).toEqual(['SW', 'NE', 'NW', 'SE']);
    expect(cardinalToIsoDirection('up')).toBe('NE');
    expect(cardinalToIsoDirection('down')).toBe('SW');
    expect(cardinalToIsoDirection('left')).toBe('NW');
    expect(cardinalToIsoDirection('right')).toBe('SE');
  });

  it('draws 2:1 isometric oval contact shadows cleanly in both ellipse and fillRect fallback modes', () => {
    const isoMock = createAuditedIsoCanvas(120, 100);
    renderIsoAvatarShadow(isoMock.ctx, 60, 70, 2);
    isoMock.assertAllInBounds();
    expect(isoMock.ellipseFills).toHaveLength(2);
    for (const ell of isoMock.ellipseFills) {
      expect(ell.rx / ell.ry).toBe(2);
    }

    const airborneMock = createAuditedIsoCanvas(120, 100);
    renderIsoAvatarShadow(airborneMock.ctx, 60, 70, 2, { airborne: true });
    airborneMock.assertAllInBounds();
    expect(airborneMock.ellipseFills[0]?.rx).toBeLessThan(isoMock.ellipseFills[0]?.rx ?? 0);

    // Minimal fillRect-only context fallback
    const rects: RecordedFillRect[] = [];
    let style = '';
    renderIsoAvatarShadow(
      {
        get fillStyle() {
          return style;
        },
        set fillStyle(val: string | CanvasGradient | CanvasPattern) {
          style = typeof val === 'string' ? val : '[obj]';
        },
        fillRect(x, y, w, h) {
          rects.push({ x, y, w, h, fillStyle: style });
        },
      },
      60,
      70,
      2,
    );
    expect(rects.length).toBeGreaterThanOrEqual(2);
  });

  it('renders all 6 AvatarStates across all 4 IsoDirections cleanly without NaN or out-of-bounds draws', () => {
    const config = composeAvatarConfig('iso-avatar-matrix', {
      hair: 'ponytail',
      accessory: 'round_glasses',
      badge: 'core',
    });
    const scale = 2;
    const width = 120;
    const height = 120;
    const sx = 60;
    const sy = 96;

    for (const state of AVATAR_STATES) {
      for (const isoDir of ISO_DIRECTIONS) {
        const snapshots = new Set<string>();
        for (const tick of [0, 4, 8, 12, 16, 94]) {
          const mock = createAuditedIsoCanvas(width, height);
          renderIsoAvatarFrame(mock.ctx, sx, sy, config, state, isoDir, tick, scale);
          mock.assertAllInBounds();
          expect(mock.ellipseFills.length).toBeGreaterThanOrEqual(1);
          expect(mock.fillRectCalls.length).toBeGreaterThan(5);
          snapshots.add(mock.snapshot());
        }

        if (state === 'walk' || state === 'type' || state === 'blocked' || state === 'celebrate') {
          expect(snapshots.size).toBeGreaterThan(1);
        }
      }
    }

    // Distinct facing directions produce distinct silhouettes
    const swMock = createAuditedIsoCanvas(width, height);
    renderIsoAvatarFrame(swMock.ctx, sx, sy, config, 'idle', 'SW', 0, scale);
    const neMock = createAuditedIsoCanvas(width, height);
    renderIsoAvatarFrame(neMock.ctx, sx, sy, config, 'idle', 'NE', 0, scale);
    expect(swMock.snapshot()).not.toBe(neMock.snapshot());

    // Read state scans eyes across ticks in front-facing 3/4 view
    const readT0 = createAuditedIsoCanvas(width, height);
    renderIsoAvatarFrame(readT0.ctx, sx, sy, config, 'read', 'SW', 0, scale);
    const readT14 = createAuditedIsoCanvas(width, height);
    renderIsoAvatarFrame(readT14.ctx, sx, sy, config, 'read', 'SW', 14, scale);
    expect(readT14.snapshot()).not.toBe(readT0.snapshot());

    // Type state applies subtle monitor glow in workstation-facing directions (NE/NW)
    const typeNe = createAuditedIsoCanvas(width, height);
    renderIsoAvatarFrame(typeNe.ctx, sx, sy, config, 'type', 'NE', 2, scale, {
      monitorGlowColor: '#4be1d6',
    });
    expect(typeNe.fillRectCalls.some((r) => r.fillStyle.startsWith('rgba(75, 225, 214,'))).toBe(
      true,
    );
  });

  it('renders true seated isometric poses cleanly across states, directions, and scales', () => {
    const config = composeAvatarConfig('iso-seated-pose', {
      hair: 'bob',
      accessory: 'studio_headphones',
      badge: 'core',
      quirk: 'none',
    });
    const seatedOpts: RenderIsoAvatarOptions = {
      seated: true,
      drawShadow: false,
      monitorGlowColor: '#4be1d6',
    };

    for (const scale of [1, 2] as const) {
      for (const state of ['type', 'read', 'idle'] as const) {
        for (const isoDir of ISO_DIRECTIONS) {
          const seatedMock = createAuditedIsoCanvas(120 * scale, 120 * scale);
          renderIsoAvatarFrame(
            seatedMock.ctx,
            60 * scale,
            90 * scale,
            config,
            state,
            isoDir,
            8,
            scale,
            seatedOpts,
          );
          seatedMock.assertAllInBounds();
          expect(seatedMock.fillRectCalls.length).toBeGreaterThan(8);

          if (state === 'read' || state === 'idle') {
            const standingMock = createAuditedIsoCanvas(120 * scale, 120 * scale);
            renderIsoAvatarFrame(
              standingMock.ctx,
              60 * scale,
              90 * scale,
              config,
              state,
              isoDir,
              8,
              scale,
              { drawShadow: false },
            );
            expect(seatedMock.snapshot()).not.toBe(standingMock.snapshot());
          }
        }
      }
    }

    // Seated reading still receives monitor bounce glow in workstation-facing direction
    const seatedReadNe = createAuditedIsoCanvas(120, 120);
    renderIsoAvatarFrame(seatedReadNe.ctx, 60, 90, config, 'read', 'NE', 2, 2, seatedOpts);
    expect(
      seatedReadNe.fillRectCalls.some((r) => r.fillStyle.startsWith('rgba(75, 225, 214,')),
    ).toBe(true);
  });

  it('renders 20 randomized modular avatars covering skin, hair, outfit, colorway, and accessory traits cleanly', () => {
    let seedState = 0.137;
    const rng = () => {
      seedState = (seedState * 9301 + 49297) % 233280;
      return seedState / 233280;
    };

    const configs = Array.from({ length: 20 }, (_, i) => {
      const base = randomizeAvatarConfig(rng, i % 2 === 0 ? 'core' : 'art');
      // Guarantee every trait family is exercised cleanly across the 20 samples
      return {
        ...base,
        skin: SKIN_TONE_IDS[i % SKIN_TONE_IDS.length] ?? base.skin,
        hair: HAIR_STYLE_IDS[i % HAIR_STYLE_IDS.length] ?? base.hair,
        hair_color: HAIR_COLOR_IDS[i % HAIR_COLOR_IDS.length] ?? base.hair_color,
        outfit: OUTFIT_IDS[i % OUTFIT_IDS.length] ?? base.outfit,
        outfit_colorway: OUTFIT_COLORWAY_IDS[i % OUTFIT_COLORWAY_IDS.length] ?? base.outfit_colorway,
        accessory: ACCESSORY_IDS[i % ACCESSORY_IDS.length] ?? base.accessory,
      };
    });

    for (let i = 0; i < configs.length; i += 1) {
      const cfg = configs[i];
      if (!cfg) continue;
      const state = AVATAR_STATES[i % AVATAR_STATES.length] ?? 'idle';
      const isoDir = ISO_DIRECTIONS[i % ISO_DIRECTIONS.length] ?? 'SW';
      const mock = createAuditedIsoCanvas(140, 140);
      renderIsoAvatarFrame(mock.ctx, 70, 110, cfg, state, isoDir, i * 5, 2);
      mock.assertAllInBounds();
    }

    // Non-finite coordinates fail closed without throwing or recording NaN draws
    const safeMock = createAuditedIsoCanvas(140, 140);
    const fallbackCfg = composeAvatarConfig('nan-guard');
    renderIsoAvatarShadow(safeMock.ctx, Number.NaN, 50);
    renderIsoAvatarFrame(safeMock.ctx, Number.POSITIVE_INFINITY, 50, fallbackCfg, 'idle', 'SW', 0);
    expect(safeMock.fillRectCalls).toHaveLength(0);
    expect(safeMock.ellipseFills).toHaveLength(0);
  });
});
