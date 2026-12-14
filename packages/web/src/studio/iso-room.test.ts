import { describe, expect, it } from 'vitest';
import {
  ISO_HALF_H,
  ISO_HALF_W,
  ISO_HALF_WALL_HEIGHT_PX,
  ISO_SLAB_DEPTH_PX,
  ISO_TILE_H,
  ISO_TILE_W,
  ISO_WALL_HEIGHT_PX,
  ISO_WALL_THICKNESS_PX,
  type IsoCanvasContext,
  computeIsoDepthKey,
  drawIsoFloorLightPool,
  gridToIso,
  isoToGrid,
  renderIsoWallPixelText,
} from './iso-math.js';
import {
  DEFAULT_ISO_CANVAS_HEIGHT,
  DEFAULT_ISO_CANVAS_WIDTH,
  ISO_STUDIO_HEIGHT_TILES,
  ISO_STUDIO_WIDTH_TILES,
  createDefaultIsoStudioLayout,
  getDefaultIsoRoomMetrics,
  renderIsoAmbientOcclusion,
  renderIsoDioramaShell,
  renderIsoLightingLayer,
} from './iso-room.js';
import {
  DEPARTMENT_PALETTES,
  STUDIO_PALETTE,
  TIME_OF_DAY_PRESETS,
  deriveThreePlaneShade,
  getRelativeLuminance,
  getTimeOfDayLighting,
  hexToRgb,
  hexWithAlpha,
} from './palette.js';
import { STUDIO_FLOOR_STYLES } from './room-art.js';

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
  let currentCompositeOp = 'source-over';
  const compositeOpsUsed: string[] = [];
  let currentPath: { x: number; y: number }[] = [];
  let pendingEllipse: { cx: number; cy: number; rx: number; ry: number } | null = null;
  const clipStack: Array<{ compositeOp: string }> = [];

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
    get globalCompositeOperation() {
      return currentCompositeOp;
    },
    set globalCompositeOperation(value: string) {
      currentCompositeOp = value;
      compositeOpsUsed.push(value);
    },
    save() {
      clipStack.push({ compositeOp: currentCompositeOp });
    },
    restore() {
      const prev = clipStack.pop();
      if (prev) {
        currentCompositeOp = prev.compositeOp;
      }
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
    return `${String(fillRectCalls.length)}#${polySig}#${ellSig}#${strokeSig}`;
  }

  return {
    ctx,
    fillRectCalls,
    polygonFills,
    ellipseFills,
    strokeCalls,
    compositeOpsUsed,
    get currentCompositeOp() {
      return currentCompositeOp;
    },
    assertAllInBounds,
    snapshot,
  };
}

describe('2:1 isometric projection engine (iso-math)', () => {
  it('enforces exact 2:1 dimetric constants and depth-key ordering', () => {
    expect(ISO_TILE_W).toBe(32);
    expect(ISO_TILE_H).toBe(16);
    expect(ISO_HALF_W).toBe(16);
    expect(ISO_HALF_H).toBe(8);
    expect(ISO_TILE_W / ISO_TILE_H).toBe(2);
    expect(ISO_WALL_HEIGHT_PX).toBe(48);
    expect(ISO_WALL_THICKNESS_PX).toBe(6);
    expect(ISO_SLAB_DEPTH_PX).toBe(14);
    expect(ISO_HALF_WALL_HEIGHT_PX).toBe(18);

    const backTile = computeIsoDepthKey(2, 2, 1, 1);
    const frontTile = computeIsoDepthKey(3, 2, 1, 1);
    const elevatedSameFootprint = computeIsoDepthKey(3, 2, 1, 1, 32);
    expect(frontTile).toBeGreaterThan(backTile);
    expect(elevatedSameFootprint).toBeGreaterThan(frontTile);
  });

  it('reverses gridToIso and isoToGrid exactly across 50 positions and elevations', () => {
    const originX = 448;
    const originY = 163;
    const sampleCoords: Array<{ gx: number; gy: number; gzPx: number }> = [];

    for (let i = 0; i < 50; i += 1) {
      const gx = ((i * 7) % 18) + (i % 4) * 0.25;
      const gy = ((i * 5) % 14) + ((i + 1) % 4) * 0.25;
      const gzPx = ((i % 7) - 1) * 8;
      sampleCoords.push({ gx, gy, gzPx });
    }

    expect(sampleCoords).toHaveLength(50);

    for (const sample of sampleCoords) {
      const screen = gridToIso(sample.gx, sample.gy, sample.gzPx, originX, originY);
      const back = isoToGrid(screen.sx, screen.sy, originX, originY, sample.gzPx);
      expect(back.gx).toBeCloseTo(sample.gx, 8);
      expect(back.gy).toBeCloseTo(sample.gy, 8);
      expect(back.tileX).toBe(Math.floor(sample.gx));
      expect(back.tileY).toBe(Math.floor(sample.gy));
    }
  });

  it('draws floor light pools as 2:1 isometric additive ellipses + Bayer glints with zero fillRect calls', () => {
    const mock = createAuditedIsoCanvas(960, 560);
    drawIsoFloorLightPool(mock.ctx, 8, 6, 1.5, 1.5, 448, 163, '#ffd382', 0.4);
    mock.assertAllInBounds();
    expect(mock.fillRectCalls).toHaveLength(0);
    expect(mock.ellipseFills.length).toBeGreaterThanOrEqual(2);
    expect(mock.compositeOpsUsed).toContain('lighter');
    expect(mock.currentCompositeOp).toBe('source-over');
    for (const ell of mock.ellipseFills) {
      expect(ell.rx / ell.ry).toBeCloseTo(2, 0);
    }
  });
});

describe('three-plane isometric shading (deriveThreePlaneShade)', () => {
  it('produces strictly ordered top > left > right luminance with cool indigo shadow shift', () => {
    const samples = [
      DEPARTMENT_PALETTES.core.base,
      DEPARTMENT_PALETTES.qa.base,
      DEPARTMENT_PALETTES.art.base,
      DEPARTMENT_PALETTES.sound.base,
      DEPARTMENT_PALETTES.lounge.base,
      DEPARTMENT_PALETTES.release.base,
      STUDIO_PALETTE.oak.mid,
      STUDIO_PALETTE.walnut.warm,
      STUDIO_PALETTE.slate.mid,
      STUDIO_PALETTE.steel.mid,
      STUDIO_PALETTE.cream.mid,
      '#808080',
    ];

    for (const hex of samples) {
      const shade = deriveThreePlaneShade(hex);
      expect(shade.top).toMatch(/^#[0-9a-f]{6}$/);
      expect(shade.left).toMatch(/^#[0-9a-f]{6}$/);
      expect(shade.right).toMatch(/^#[0-9a-f]{6}$/);
      expect(shade.rim).toMatch(/^#[0-9a-f]{6}$/);
      expect(shade.shadow.startsWith('rgba(7, 10, 22,')).toBe(true);

      const lumTop = getRelativeLuminance(shade.top);
      const lumLeft = getRelativeLuminance(shade.left);
      const lumRight = getRelativeLuminance(shade.right);
      expect(lumTop).toBeGreaterThan(lumLeft);
      expect(lumLeft).toBeGreaterThan(lumRight);
    }

    // Neutral grey shadow must shift toward cool indigo/slate (blue channel > red channel)
    const neutralShade = deriveThreePlaneShade('#808080');
    const shadowRgb = hexToRgb(neutralShade.right);
    expect(shadowRgb.b).toBeGreaterThan(shadowRgb.r);
  });
});

describe('18x14 isometric cutaway diorama shell & lighting (iso-room)', () => {
  it('builds a non-overlapping 6-suite layout with strictly exterior-only NW/NE windows', () => {
    const layout = createDefaultIsoStudioLayout();
    expect(layout.widthTiles).toBe(ISO_STUDIO_WIDTH_TILES);
    expect(layout.heightTiles).toBe(ISO_STUDIO_HEIGHT_TILES);
    expect(layout.widthTiles).toBe(18);
    expect(layout.heightTiles).toBe(14);
    expect(layout.rooms.map((r) => r.id)).toEqual([
      'core',
      'qa',
      'art',
      'sound',
      'cafe',
      'ops',
    ]);

    // Every window MUST be strictly on the NW or NE exterior perimeter wall (zero interior windows)
    expect(layout.windows.length).toBeGreaterThanOrEqual(4);
    for (const win of layout.windows) {
      expect(win.wall === 'NW' || win.wall === 'NE').toBe(true);
      expect(win.roomId).not.toBe('cafe');
      expect(win.roomId).not.toBe('ops');
      if (win.wall === 'NW') {
        expect(win.startTile).toBeGreaterThanOrEqual(layout.interiorMinGx);
        expect(win.startTile + win.lengthTiles).toBeLessThanOrEqual(layout.interiorMaxGx);
      } else {
        expect(win.startTile).toBeGreaterThanOrEqual(layout.interiorMinGy);
        expect(win.startTile + win.lengthTiles).toBeLessThanOrEqual(layout.interiorMaxGy);
      }
    }

    // Verify all 4 floor styles are represented and suites stay strictly inside the interior bounds
    const seenFloors = new Set<string>();
    for (const room of layout.rooms) {
      seenFloors.add(room.floorStyle);
      if (room.secondaryFloorSplit) {
        seenFloors.add(room.secondaryFloorSplit.style);
      }
      expect(room.zone.x).toBeGreaterThanOrEqual(layout.interiorMinGx);
      expect(room.zone.y).toBeGreaterThanOrEqual(layout.interiorMinGy);
      expect(room.zone.x + room.zone.width).toBeLessThanOrEqual(layout.interiorMaxGx);
      expect(room.zone.y + room.zone.height).toBeLessThanOrEqual(layout.interiorMaxGy);
      expect(room.doorways.length).toBeGreaterThanOrEqual(1);
    }
    for (const style of STUDIO_FLOOR_STYLES) {
      expect(seenFloors.has(style)).toBe(true);
    }

    // Verify low glass partitions never block suite doorways
    for (const room of layout.rooms) {
      const corridorLineGy = room.zone.y < layout.corridorZone.y ? 7 : 8;
      const corridorParts = layout.partitions.filter(
        (p) => p.orientation === 'NW' && p.gy === corridorLineGy && p.roomId === room.id,
      );
      for (const door of room.doorways) {
        const doorStart = door.startTile;
        const doorEnd = door.startTile + door.widthTiles;
        for (const part of corridorParts) {
          const partStart = part.gx;
          const partEnd = part.gx + part.lengthTiles;
          const overlaps = Math.min(doorEnd, partEnd) > Math.max(doorStart, partStart);
          expect(overlaps).toBe(false);
        }
      }
    }

    // Check centered tight 1x metrics (528x366) fill the logical canvas without void padding
    expect(DEFAULT_ISO_CANVAS_WIDTH).toBe(528);
    expect(DEFAULT_ISO_CANVAS_HEIGHT).toBe(366);
    const metrics = getDefaultIsoRoomMetrics(layout);
    expect(metrics.canvasWidth).toBe(DEFAULT_ISO_CANVAS_WIDTH);
    expect(metrics.canvasHeight).toBe(DEFAULT_ISO_CANVAS_HEIGHT);

    const slabLeft = gridToIso(
      layout.interiorMinGx - ISO_WALL_THICKNESS_PX / ISO_HALF_W,
      layout.interiorMaxGy,
      0,
      metrics.originX,
      metrics.originY,
    );
    const slabRight = gridToIso(
      layout.interiorMaxGx,
      layout.interiorMinGy - ISO_WALL_THICKNESS_PX / ISO_HALF_W,
      0,
      metrics.originX,
      metrics.originY,
    );
    const renderedWidthRatio = (slabRight.sx - slabLeft.sx) / metrics.canvasWidth;
    expect(renderedWidthRatio).toBeGreaterThan(0.85);
  });

  it('maintains top apex headroom and bottom slab+shadow bounds across scale 1, 2, and 3', () => {
    const layout = createDefaultIsoStudioLayout();

    for (const scale of [1, 2, 3] as const) {
      const metrics = getDefaultIsoRoomMetrics(layout, { scale });
      const wallHeight = ISO_WALL_HEIGHT_PX * scale;
      const wallThickTiles = (ISO_WALL_THICKNESS_PX / ISO_HALF_W) * scale;

      // Clean headroom above (0, 0) wall height and outer coping apex
      expect(metrics.originY - wallHeight).toBeGreaterThanOrEqual(10 * scale);
      const outerZeroApex = gridToIso(
        -wallThickTiles,
        -wallThickTiles,
        wallHeight,
        metrics.originX,
        metrics.originY,
      );
      expect(outerZeroApex.sy).toBeGreaterThanOrEqual(6 * scale);

      const layoutCornerApex = gridToIso(
        layout.interiorMinGx * scale - wallThickTiles,
        layout.interiorMinGy * scale - wallThickTiles,
        wallHeight,
        metrics.originX,
        metrics.originY,
      );
      expect(layoutCornerApex.sy).toBeGreaterThanOrEqual(10 * scale);

      // Bottom (widthTiles, heightTiles) slab + deepest drop shadow layer stays inside canvasHeight
      const bottomShadow = gridToIso(
        (layout.widthTiles + 0.38) * scale,
        (layout.heightTiles + 0.38) * scale,
        -(ISO_SLAB_DEPTH_PX + 10) * scale,
        metrics.originX,
        metrics.originY,
      );
      expect(bottomShadow.sy).toBeLessThanOrEqual(metrics.canvasHeight);
    }
  });

  it('renders wall pixel text left-to-right without mirroring on both NW and NE walls', () => {
    const layout = createDefaultIsoStudioLayout();
    const metrics = getDefaultIsoRoomMetrics(layout);
    const textColor = '#2bb3a3';

    const avgPolyX = (poly: RecordedPolygonFill) =>
      poly.vertices.reduce((sum, v) => sum + v.x, 0) / poly.vertices.length;
    const avgGroupX = (polys: readonly RecordedPolygonFill[]) =>
      polys.reduce((sum, p) => sum + avgPolyX(p), 0) / polys.length;

    for (const wall of ['NW', 'NE'] as const) {
      const mock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      renderIsoWallPixelText(
        mock.ctx,
        wall,
        wall === 'NW' ? 1 : 1,
        wall === 'NW' ? 4.95 : 11.54,
        26,
        'SND',
        textColor,
        '#11151d',
        'rgba(43, 179, 163, 0.25)',
        metrics.originX,
        metrics.originY,
        0.11,
        1.8,
        metrics.bounds,
      );
      mock.assertAllInBounds();

      const plaquePoly = mock.polygonFills[1]!;
      const plaqueXs = plaquePoly.vertices.map((v) => v.x);
      const plaqueMinX = Math.min(...plaqueXs);
      const plaqueMaxX = Math.max(...plaqueXs);

      const glyphPolys = mock.polygonFills.filter((p) => p.fillStyle === textColor);
      // 'S' = 7 px, 'N' = 13 px, 'D' = 10 px => 30 pixel quads
      expect(glyphPolys).toHaveLength(30);

      for (const poly of glyphPolys) {
        for (const v of poly.vertices) {
          expect(v.x).toBeGreaterThanOrEqual(plaqueMinX);
          expect(v.x).toBeLessThanOrEqual(plaqueMaxX);
        }
      }

      const sPolys = glyphPolys.slice(0, 7);
      const dPolys = glyphPolys.slice(20, 30);

      // First glyph ('S') must be strictly to the left of last glyph ('D')
      expect(avgGroupX(sPolys)).toBeLessThan(avgGroupX(dPolys));

      // Within 'S', column 0 pixels (indices 2, 5) must be strictly left of column 2 pixels (indices 1, 4)
      expect(avgPolyX(sPolys[2]!)).toBeLessThan(avgPolyX(sPolys[1]!));
      expect(avgPolyX(sPolys[5]!)).toBeLessThan(avgPolyX(sPolys[4]!));

      // Within 'D', column 0 pixel (index 2: row 1 col 0) must be strictly left of column 2 pixel (index 3: row 1 col 2)
      expect(avgPolyX(dPolys[2]!)).toBeLessThan(avgPolyX(dPolys[3]!));
    }
  });

  it('renders diorama shell, AO, and sculpted lighting across all presets with zero NaN, bounds violations, or lighting fillRects', () => {
    const layout = createDefaultIsoStudioLayout();
    const metrics = getDefaultIsoRoomMetrics(layout);
    const fullSnapshots: string[] = [];

    for (const preset of TIME_OF_DAY_PRESETS) {
      const timeState = getTimeOfDayLighting(preset);

      const shellMock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      renderIsoDioramaShell(shellMock.ctx, layout, timeState, 16);
      renderIsoAmbientOcclusion(shellMock.ctx, layout);
      shellMock.assertAllInBounds();

      const lightMock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      renderIsoLightingLayer(lightMock.ctx, layout, timeState, 16, {
        openFridgeIds: new Set(['cafe-fridge']),
      });
      lightMock.assertAllInBounds();
      expect(lightMock.fillRectCalls).toHaveLength(0);
      expect(lightMock.ellipseFills.length).toBeGreaterThan(0);
      expect(lightMock.polygonFills.length).toBeGreaterThan(0);
      expect(lightMock.compositeOpsUsed).toContain('lighter');
      expect(lightMock.currentCompositeOp).toBe('source-over');

      const combinedMock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      renderIsoDioramaShell(combinedMock.ctx, layout, timeState, 16);
      renderIsoLightingLayer(combinedMock.ctx, layout, timeState, 16, {
        openFridgeIds: new Set(['cafe-fridge']),
      });
      combinedMock.assertAllInBounds();
      fullSnapshots.push(combinedMock.snapshot());
    }

    expect(new Set(fullSnapshots).size).toBe(TIME_OF_DAY_PRESETS.length);

    // Open refrigerator increases cold floor light pool spill vs closed
    const midnight = getTimeOfDayLighting('midnight');
    const closedLight = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    renderIsoLightingLayer(closedLight.ctx, layout, midnight, 16);
    const openLight = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    renderIsoLightingLayer(openLight.ctx, layout, midnight, 16, {
      openFridgeIds: new Set(['cafe-fridge']),
    });
    expect(openLight.snapshot()).not.toBe(closedLight.snapshot());

    // Scaled 2x rendering stays cleanly in bounds with zero lighting fillRects
    const metrics2x = getDefaultIsoRoomMetrics(layout, { scale: 2 });
    const mock2x = createAuditedIsoCanvas(metrics2x.canvasWidth, metrics2x.canvasHeight);
    renderIsoDioramaShell(mock2x.ctx, layout, getTimeOfDayLighting('golden_hour'), 24, { scale: 2 });
    mock2x.assertAllInBounds();
    const light2x = createAuditedIsoCanvas(metrics2x.canvasWidth, metrics2x.canvasHeight);
    renderIsoLightingLayer(light2x.ctx, layout, getTimeOfDayLighting('golden_hour'), 24, {
      scale: 2,
    });
    light2x.assertAllInBounds();
    expect(light2x.fillRectCalls).toHaveLength(0);
  });

  it('projects a single shared sun/moon across the continuous NW+NE panorama in at most one window', () => {
    const layout = createDefaultIsoStudioLayout();
    const metrics = getDefaultIsoRoomMetrics(layout);
    const avgPolyX = (poly: RecordedPolygonFill) =>
      poly.vertices.reduce((sum, v) => sum + v.x, 0) / poly.vertices.length;

    const getWindowScreenRange = (winId: string) => {
      const win = layout.windows.find((w) => w.id === winId);
      if (!win) throw new Error(`Missing window ${winId}`);
      const p0 =
        win.wall === 'NW'
          ? gridToIso(win.startTile, layout.interiorMinGy, 0, metrics.originX, metrics.originY)
          : gridToIso(layout.interiorMinGx, win.startTile + win.lengthTiles, 0, metrics.originX, metrics.originY);
      const p1 =
        win.wall === 'NW'
          ? gridToIso(win.startTile + win.lengthTiles, layout.interiorMinGy, 0, metrics.originX, metrics.originY)
          : gridToIso(layout.interiorMinGx, win.startTile, 0, metrics.originX, metrics.originY);
      return { minX: Math.min(p0.sx, p1.sx), maxX: Math.max(p0.sx, p1.sx) };
    };

    // Across all 4 presets and multiple ticks, at most 1 window ever draws the celestial body + halo
    for (const preset of TIME_OF_DAY_PRESETS) {
      const timeState = getTimeOfDayLighting(preset);
      const haloFill = hexWithAlpha(timeState.celestialHaloColor, 0.25);
      for (const tick of [0, 16, 48]) {
        const mock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
        renderIsoDioramaShell(mock.ctx, layout, timeState, tick);
        mock.assertAllInBounds();
        const bodyPolys = mock.polygonFills.filter((p) => p.fillStyle === timeState.celestialColor);
        const haloPolys = mock.polygonFills.filter((p) => p.fillStyle === haloFill);
        const windowsWithBody = layout.windows.filter((win) => {
          const range = getWindowScreenRange(win.id);
          return bodyPolys.some((poly) => {
            const cx = avgPolyX(poly);
            return cx >= range.minX - 1 && cx <= range.maxX + 1;
          });
        });
        const windowsWithHalo = layout.windows.filter((win) => {
          const range = getWindowScreenRange(win.id);
          return haloPolys.some((poly) => {
            const cx = avgPolyX(poly);
            return cx >= range.minX - 1 && cx <= range.maxX + 1;
          });
        });
        expect(windowsWithBody.length).toBeLessThanOrEqual(1);
        expect(windowsWithHalo.length).toBeLessThanOrEqual(1);
        if (windowsWithBody.length === 1) {
          expect(windowsWithHalo).toEqual(windowsWithBody);
          const activeRange = getWindowScreenRange(windowsWithBody[0]!.id);
          for (const poly of [...bodyPolys, ...haloPolys]) {
            for (const v of poly.vertices) {
              expect(v.x).toBeGreaterThanOrEqual(activeRange.minX - 1);
              expect(v.x).toBeLessThanOrEqual(activeRange.maxX + 1);
            }
          }
        } else {
          expect(bodyPolys).toHaveLength(0);
          expect(haloPolys).toHaveLength(0);
        }
      }
    }

    // Sweeping across hours places the shared sun/moon in each window left-to-right across NE -> NW
    const expectedWindowSweeps: ReadonlyArray<{ hour: number; winId: string }> = [
      { hour: 6.0, winId: 'win-sound-ne' },
      { hour: 22.0, winId: 'win-core-ne' },
      { hour: 13.0, winId: 'win-core-nw' },
      { hour: 16.0, winId: 'win-qa-nw' },
      { hour: 19.0, winId: 'win-art-nw' },
    ];

    let prevCenterX = Number.NEGATIVE_INFINITY;
    for (const sweep of expectedWindowSweeps) {
      const timeState = getTimeOfDayLighting(sweep.hour);
      const haloFill = hexWithAlpha(timeState.celestialHaloColor, 0.25);
      const mock = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
      renderIsoDioramaShell(mock.ctx, layout, timeState, 0);
      mock.assertAllInBounds();

      const bodyPolys = mock.polygonFills.filter((p) => p.fillStyle === timeState.celestialColor);
      const haloPolys = mock.polygonFills.filter((p) => p.fillStyle === haloFill);
      expect(bodyPolys.length).toBeGreaterThan(0);
      expect(haloPolys.length).toBeGreaterThan(0);

      const centerX =
        bodyPolys.reduce((sum, poly) => sum + avgPolyX(poly), 0) / bodyPolys.length;
      const winRange = getWindowScreenRange(sweep.winId);
      expect(centerX).toBeGreaterThanOrEqual(winRange.minX);
      expect(centerX).toBeLessThanOrEqual(winRange.maxX);
      for (const poly of [...bodyPolys, ...haloPolys]) {
        for (const v of poly.vertices) {
          expect(v.x).toBeGreaterThanOrEqual(winRange.minX - 1);
          expect(v.x).toBeLessThanOrEqual(winRange.maxX + 1);
        }
      }
      expect(centerX).toBeGreaterThan(prevCenterX);
      prevCenterX = centerX;
    }
  });

  it('drifts skyline clouds in a unified left-to-right screen-space direction across both NE and NW walls', () => {
    const layout = createDefaultIsoStudioLayout();
    const metrics = getDefaultIsoRoomMetrics(layout);
    const timeState = getTimeOfDayLighting('daylight');
    const cloudBaseFill = hexWithAlpha(timeState.cloudColor, 0.65);
    const avgPolyX = (poly: RecordedPolygonFill) =>
      poly.vertices.reduce((sum, v) => sum + v.x, 0) / poly.vertices.length;

    const tickA = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    renderIsoDioramaShell(tickA.ctx, layout, timeState, 0);
    tickA.assertAllInBounds();

    const tickB = createAuditedIsoCanvas(metrics.canvasWidth, metrics.canvasHeight);
    renderIsoDioramaShell(tickB.ctx, layout, timeState, 40);
    tickB.assertAllInBounds();

    const cloudsA = tickA.polygonFills.filter((p) => p.fillStyle === cloudBaseFill);
    const cloudsB = tickB.polygonFills.filter((p) => p.fillStyle === cloudBaseFill);
    const highlightsA = tickA.polygonFills.filter(
      (p) => p.fillStyle === timeState.cloudHighlightColor,
    );
    const highlightsB = tickB.polygonFills.filter(
      (p) => p.fillStyle === timeState.cloudHighlightColor,
    );

    // 3 clouds per exterior window across 5 windows (2 NE + 3 NW)
    expect(cloudsA).toHaveLength(layout.windows.length * 3);
    expect(cloudsB).toHaveLength(layout.windows.length * 3);
    expect(highlightsA.length).toBeGreaterThan(0);
    expect(highlightsB).toHaveLength(highlightsA.length);

    const neIndices = layout.windows.flatMap((win, idx) =>
      win.wall === 'NE' ? [idx * 3, idx * 3 + 1, idx * 3 + 2] : [],
    );
    const nwIndices = layout.windows.flatMap((win, idx) =>
      win.wall === 'NW' ? [idx * 3, idx * 3 + 1, idx * 3 + 2] : [],
    );
    expect(neIndices.length).toBeGreaterThan(0);
    expect(nwIndices.length).toBeGreaterThan(0);

    // Every cloud on both NE and NW walls drifts rightward in screen space (+sx)
    for (const idx of [...neIndices, ...nwIndices]) {
      const dxBase = avgPolyX(cloudsB[idx]!) - avgPolyX(cloudsA[idx]!);
      expect(dxBase).toBeGreaterThan(0);
    }
    for (let i = 0; i < highlightsA.length; i += 1) {
      const dxHighlight = avgPolyX(highlightsB[i]!) - avgPolyX(highlightsA[i]!);
      expect(dxHighlight).toBeGreaterThan(0);
    }
  });
});
