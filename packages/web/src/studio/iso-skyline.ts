import { ISO_HALF_W, drawIsoPolygon, wallRectToIsoQuad, type IsoCanvasContext } from './iso-math.js';
import type { IsoStudioLayout, IsoWindowSpec } from './iso-room.js';
import { clamp01, hexWithAlpha, mixHexColors, type PixelBounds, type TimeOfDayLighting } from './palette.js';

type Paint = (u: number, z: number, width: number, height: number, color: string) => void;

interface PanoramaWindowSpan {
  readonly totalPanoTiles: number;
  readonly winPanoLeft: number;
  readonly winPanoRight: number;
}

function getWindowPanoramaSpan(win: IsoWindowSpec, layout: IsoStudioLayout): PanoramaWindowSpan {
  const neTiles = Math.max(0, layout.interiorMaxGy - layout.interiorMinGy);
  const nwTiles = Math.max(0, layout.interiorMaxGx - layout.interiorMinGx);
  const totalPanoTiles = Math.max(1, neTiles + nwTiles);

  if (win.wall === 'NE') {
    const winEndTile = win.startTile + win.lengthTiles;
    return {
      totalPanoTiles,
      winPanoLeft: layout.interiorMaxGy - winEndTile,
      winPanoRight: layout.interiorMaxGy - win.startTile,
    };
  }

  return {
    totalPanoTiles,
    winPanoLeft: neTiles + (win.startTile - layout.interiorMinGx),
    winPanoRight: neTiles + (win.startTile + win.lengthTiles - layout.interiorMinGx),
  };
}

function paintSky(
  paint: Paint, width: number, height: number, light: TimeOfDayLighting,
  tick: number, seed: number, celestialU: number | null,
): void {
  // Compress the gradient above the roofline so the sunset remains visible.
  const [zenith, sky, haze, horizon] = light.skyGradient;
  const stops = [zenith, sky, haze, horizon];
  paint(0, 0, width, height, horizon);
  for (let i = 0; i < 12; i++) {
    const index = Math.floor(i / 4);
    const color = mixHexColors(stops[index] ?? sky, stops[index + 1] ?? horizon, (i % 4) / 4);
    paint(0, height - (i + 1) * 2, width, i === 0 ? 2 : 3, color);
  }
  if (light.starIntensity > 0) {
    for (let i = 0; i < 11; i++) {
      const x = (seed + i * 23) % (width - 2);
      const z = height - 3 - ((i * i + seed * i) % 13);
      const alpha = (Math.floor(tick / 12) + i) % 5 === 0 ? 0.35 : 0.85;
      paint(x, z, 1, 1, hexWithAlpha('#fff8dc', alpha * light.starIntensity));
    }
  }
  if (celestialU !== null) {
    const z = Math.round(height * (0.84 - light.celestialY * 0.26));
    for (let dy = -5; dy <= 5; dy++) {
      const py = z + dy;
      if (py < 0 || py >= height) continue;
      const radius = Math.round(Math.sqrt(30 - dy * dy));
      const hx0 = Math.max(0, celestialU - radius);
      const hx1 = Math.min(width, celestialU + radius + 1);
      if (hx1 > hx0) {
        paint(hx0, py, hx1 - hx0, 1, hexWithAlpha(light.celestialHaloColor, 0.25));
      }
      if (Math.abs(dy) > 3) continue;
      const r = Math.round(Math.sqrt(10 - dy * dy));
      const span = light.celestialBody === 'moon' && dy > -2 ? 2 : 2 * r + 1;
      const bx0 = Math.max(0, celestialU - r);
      const bx1 = Math.min(width, celestialU - r + span);
      if (bx1 > bx0) {
        paint(bx0, py, bx1 - bx0, 1, light.celestialColor);
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    const x = Math.floor((seed + i * 29 + tick * 0.035 + light.cloudDriftOffset) % (width + 14)) - 14;
    const z = height - 5 - ((i * 5 + seed) % 12);
    const start = Math.max(0, x);
    const end = Math.min(width, x + 14);
    if (end <= start) continue;
    paint(start, z, end - start, 1, hexWithAlpha(light.cloudColor, 0.65));
    if (end - start > 7) paint(start + 4, z + 1, end - start - 7, 1, light.cloudHighlightColor);
  }
}

function paintCity(
  paint: Paint, width: number, light: TimeOfDayLighting, tick: number, seed: number,
): void {
  const shadow = light.skylineSilhouetteColor;
  const face = light.skylineHighlightColor;
  const distant = mixHexColors(face, light.skyGradient[3], 0.44);
  const middle = mixHexColors(face, light.skyGradient[2], 0.28);
  for (let x = 0; x < width; x += 4) {
    const h = 8 + ((x * x + seed * x + seed) % 9);
    paint(x, 0, Math.min(width - x, 4), h, distant);
  }
  for (let x = 0; x < width; x += 7) {
    const h = 5 + ((x * 13 + seed) % 8);
    paint(x, 0, Math.min(width - x, 6), h, middle);
  }
  for (let x = 0; x < width;) {
    const n = x * 17 + seed;
    const w = Math.min(width - x, 6 + n % 6);
    const h = 4 + (n % 12);
    paint(x, 0, w, h, shadow);
    if (w > 3) {
      paint(x, 0, 2, h, face);
      paint(x, h, w - 2, 1, face);
      if (h > 11) {
        paint(x + 1, h + 1, w - 3, 2, shadow);
        paint(x + 2, h + 3, 1, 3, shadow);
        if (light.skylineWindowLitRatio > 0.35 && Math.floor(tick / 18 + n) % 2 === 0) {
          paint(x + 2, h + 6, 1, 1, '#ff7965');
        }
      }
      for (let z = 2; z < h - 1; z += 3) {
        for (let col = 3; col < w - 1; col += 3) {
          const hash = n + z * 31 + col * 13;
          if (hash % 100 < light.skylineWindowLitRatio * 100) {
            paint(x + col, z, 1, 1, light.skylineWindowColors[hash % 3] ?? face);
          }
        }
      }
    }
    x += w + 2;
  }
}

export function renderIsoSkylineWindow(
  ctx: IsoCanvasContext, win: IsoWindowSpec, wallCoord: number, layout: IsoStudioLayout,
  light: TimeOfDayLighting, tick: number, originX: number, originY: number, scale: number,
  bounds: PixelBounds,
): void {
  const width = Math.round(win.lengthTiles * ISO_HALF_W);
  const height = win.heightPx;
  // Map screen-left-to-right `u` consistently on both NW (+gx) and NE (+gy) walls.
  const paint: Paint = (u, z, w, h, color) => {
    if (w <= 0 || h <= 0) return;
    const tileStart =
      win.wall === 'NW'
        ? win.startTile + u / ISO_HALF_W
        : win.startTile + win.lengthTiles - (u + w) / ISO_HALF_W;
    const quad = wallRectToIsoQuad(
      win.wall, wallCoord, tileStart * scale, (w * scale) / ISO_HALF_W,
      (win.sillPx + z) * scale, h * scale, originX, originY,
    );
    drawIsoPolygon(ctx, quad, color, undefined, bounds);
  };
  const pano = getWindowPanoramaSpan(win, layout);
  const celPanoTile = clamp01(light.celestialX) * pano.totalPanoTiles;
  const celestialU =
    celPanoTile >= pano.winPanoLeft && celPanoTile < pano.winPanoRight
      ? Math.round((celPanoTile - pano.winPanoLeft) * ISO_HALF_W)
      : null;
  const seed = Math.round(win.startTile * 29) + (win.wall === 'NE' ? 7 : 0);
  paint(-2, -3, width + 4, height + 5, '#101827');
  paintSky(paint, width, height, light, tick, seed, celestialU);
  paintCity(paint, width, light, tick, seed);
  const panes = Math.max(2, Math.floor(win.lengthTiles));
  for (let pane = 0; pane < panes; pane++) {
    const u = Math.round(width * pane / panes);
    paint(u + 2, 0, 2, height, 'rgba(223,244,251,0.09)');
    if (pane === 0) continue;
    paint(u - 1, 0, 2, height, '#152335');
    paint(u, 0, 1, height, '#425263');
  }
  paint(0, height - 6, width, 1, '#182332');
  paint(0, height - 2, width, 2, 'rgba(12,18,34,0.35)');
  paint(-2, -2, width + 4, 2, '#80513d');
  paint(-2, -1, width + 4, 1, '#f0b578');
}
