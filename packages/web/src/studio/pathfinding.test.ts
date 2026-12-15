import { describe, expect, it } from 'vitest';
import { ISO_PROP_CATALOG } from './iso-props.js';
import { type IsoStudioLayout, createDefaultIsoStudioLayout } from './iso-room.js';
import {
  type GridPoint,
  buildIsoWalkableGrid,
  canTraverseStep,
  findGridPath,
  isTileWalkable,
  resolveIsoPropApproachTile,
} from './pathfinding.js';
import { createDefaultIsoStudioSceneLayout } from './renderer.js';
import type { StudioPropPlacement } from './room-art.js';

interface SuiteSample {
  readonly id: string;
  readonly sample: GridPoint;
  readonly doorwayX: readonly number[];
  readonly corridorEdgeY: number;
  readonly roomEdgeY: number;
}

const SUITE_SAMPLES: readonly SuiteSample[] = [
  { id: 'core', sample: { x: 2, y: 5 }, doorwayX: [3, 4], roomEdgeY: 6, corridorEdgeY: 7 },
  { id: 'qa', sample: { x: 10, y: 4 }, doorwayX: [7, 8, 9, 10, 11], roomEdgeY: 6, corridorEdgeY: 7 },
  { id: 'art', sample: { x: 14, y: 5 }, doorwayX: [12, 13, 14, 15, 16], roomEdgeY: 6, corridorEdgeY: 7 },
  { id: 'sound', sample: { x: 4, y: 10 }, doorwayX: [3, 4, 5], roomEdgeY: 8, corridorEdgeY: 7 },
  { id: 'cafe', sample: { x: 9, y: 9 }, doorwayX: [9, 10], roomEdgeY: 8, corridorEdgeY: 7 },
  { id: 'ops', sample: { x: 14, y: 11 }, doorwayX: [12, 13, 14], roomEdgeY: 8, corridorEdgeY: 7 },
];

// Retain collision coverage for callers supplying the previous multi-room floor plan.
function partitionedScene(): IsoStudioLayout & { props: StudioPropPlacement[] } {
  const layout = createDefaultIsoStudioLayout();
  const props: StudioPropPlacement[] = [{
    id: 'core-server', propType: 'server_rack', tileX: 6, tileY: 1, roomId: 'core', interactive: true,
  }];
  return {
    ...layout,
    props,
    corridorZone: { ...layout.corridorZone, x: 1, y: 7, width: 16 },
    rooms: SUITE_SAMPLES.map(({ id, roomEdgeY, doorwayX }, i) => {
      const top = roomEdgeY === 6;
      const left = top ? 7 : 6;
      const x = i % 3 === 0 ? 1 : i % 3 === 1 ? left : 12;
      const end = i % 3 === 0 ? left : i % 3 === 1 ? 12 : 17;
      return {
        ...layout.rooms[0]!, id,
        zone: { ...layout.rooms[0]!.zone, x, y: top ? 1 : 8, width: end - x, height: top ? 6 : 5 },
        doorways: [{ startTile: doorwayX[0]!, widthTiles: doorwayX.length }],
      };
    }),
  };
}

describe('studio pathfinding: strict wall/partition collision & doorway routing', () => {
  it('fits all furniture inside its suite and leaves every open tile connected to the hall', () => {
    const scene = createDefaultIsoStudioSceneLayout();
    const grid = buildIsoWalkableGrid(scene);
    const occupied = new Set<string>();
    for (const prop of scene.props) {
      const { footprintW, footprintD } = ISO_PROP_CATALOG[prop.propType];
      for (let y = prop.tileY; y < prop.tileY + footprintD; y += 1) {
        for (let x = prop.tileX; x < prop.tileX + footprintW; x += 1) {
          expect(grid.zones[y]?.[x], prop.id).toBe(prop.roomId);
          const key = `${x},${y}`;
          expect(occupied.has(key), prop.id).toBe(false);
          occupied.add(key);
        }
      }
    }

    for (let y = scene.interiorMinGy; y < scene.interiorMaxGy; y += 1) {
      for (let x = scene.interiorMinGx; x < scene.interiorMaxGx; x += 1) {
        if (!isTileWalkable(grid, x, y)) continue;
        const path = findGridPath(grid, { x: 7, y: 9 }, { x, y });
        expect(path.at(-1), `${x},${y}`).toEqual({ x, y });
      }
    }
  });

  it('blocks every suite-to-suite wall, non-doorway corridor edge, diagonal, and out-of-bounds step', () => {
    const scene = partitionedScene();
    const grid = buildIsoWalkableGrid(scene);

    // Upper suite vertical walls: core|qa (x=6|7) and qa|art (x=11|12) across all rows y=1..6
    for (let y = 1; y <= 6; y += 1) {
      expect(canTraverseStep(grid, { x: 6, y }, { x: 7, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 7, y }, { x: 6, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 11, y }, { x: 12, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 12, y }, { x: 11, y })).toBe(false);
    }

    // Lower suite vertical walls: sound|cafe (x=5|6) and cafe|ops (x=11|12) across ALL rows y=8..12
    // (including y=11 and y=12 where visual NE partition segment part-cafe-ops stops partway)
    for (let y = 8; y <= 12; y += 1) {
      expect(canTraverseStep(grid, { x: 5, y }, { x: 6, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 6, y }, { x: 5, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 11, y }, { x: 12, y })).toBe(false);
      expect(canTraverseStep(grid, { x: 12, y }, { x: 11, y })).toBe(false);
    }

    // Corridor boundaries (y=6|7 for upper suites, y=7|8 for lower suites): ONLY doorway tiles open
    const upperDoorwayX = new Set([3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    for (let x = 1; x <= 16; x += 1) {
      const expectedOpen =
        upperDoorwayX.has(x) && isTileWalkable(grid, x, 6) && isTileWalkable(grid, x, 7);
      expect(canTraverseStep(grid, { x, y: 6 }, { x, y: 7 })).toBe(expectedOpen);
      expect(canTraverseStep(grid, { x, y: 7 }, { x, y: 6 })).toBe(expectedOpen);
    }

    const lowerDoorwayX = new Set([3, 4, 5, 9, 10, 12, 13, 14]);
    for (let x = 1; x <= 16; x += 1) {
      const expectedOpen =
        lowerDoorwayX.has(x) && isTileWalkable(grid, x, 7) && isTileWalkable(grid, x, 8);
      expect(canTraverseStep(grid, { x, y: 7 }, { x, y: 8 })).toBe(expectedOpen);
      expect(canTraverseStep(grid, { x, y: 8 }, { x, y: 7 })).toBe(expectedOpen);
    }

    // Specific wall-crossing checks
    expect(canTraverseStep(grid, { x: 1, y: 6 }, { x: 1, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 6, y: 3 }, { x: 7, y: 3 })).toBe(false);

    // Diagonal jumps, zero-distance steps, multi-tile teleports, and perimeter walls
    expect(canTraverseStep(grid, { x: 2, y: 5 }, { x: 3, y: 6 })).toBe(false);
    expect(canTraverseStep(grid, { x: 3, y: 6 }, { x: 4, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 3, y: 7 }, { x: 3, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 3, y: 7 }, { x: 5, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 0, y: 7 }, { x: 1, y: 7 })).toBe(false);
  });

  it('blocks suite boundaries even on a bare IsoStudioLayout without partition segments', () => {
    const baseLayout = partitionedScene();
    const strippedLayout = { ...baseLayout, partitions: [] };
    const grid = buildIsoWalkableGrid(strippedLayout);

    expect(canTraverseStep(grid, { x: 6, y: 3 }, { x: 7, y: 3 })).toBe(false);
    expect(canTraverseStep(grid, { x: 11, y: 12 }, { x: 12, y: 12 })).toBe(false);
    expect(canTraverseStep(grid, { x: 1, y: 6 }, { x: 1, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 3, y: 6 }, { x: 3, y: 7 })).toBe(true);
  });

  it('never cuts an open doorway edge across a solid prop', () => {
    const scene = partitionedScene();
    const blocker: StudioPropPlacement = {
      id: 'test-door-blocker',
      propType: 'plant_monstera',
      tileX: 3,
      tileY: 6,
      roomId: 'core',
      interactive: false,
    };
    const grid = buildIsoWalkableGrid(scene, [...scene.props, blocker]);

    expect(isTileWalkable(grid, 3, 6)).toBe(false);
    expect(canTraverseStep(grid, { x: 3, y: 6 }, { x: 3, y: 7 })).toBe(false);
    expect(canTraverseStep(grid, { x: 4, y: 6 }, { x: 4, y: 7 })).toBe(true);

    // Core -> QA still routes cleanly out the remaining open doorway tile (4,6)->(4,7)
    const path = findGridPath(grid, { x: 2, y: 5 }, { x: 10, y: 4 });
    expect(path.length).toBeGreaterThan(8);
    expect(path.some((pt) => pt.x === 4 && pt.y === 6)).toBe(true);
    expect(path.some((pt) => pt.x === 4 && pt.y === 7)).toBe(true);
    expect(path.some((pt) => pt.x === 3 && pt.y === 6)).toBe(false);
  });

  it('routes every pair among core, qa, art, sound, cafe, ops strictly through doorways and corridor y=7', () => {
    const scene = partitionedScene();
    const grid = buildIsoWalkableGrid(scene);

    for (const fromSuite of SUITE_SAMPLES) {
      for (const toSuite of SUITE_SAMPLES) {
        if (fromSuite.id === toSuite.id) {
          continue;
        }

        const path = findGridPath(grid, fromSuite.sample, toSuite.sample);
        expect(path.length).toBeGreaterThanOrEqual(4);
        expect(path[0]).toEqual(fromSuite.sample);
        expect(path[path.length - 1]).toEqual(toSuite.sample);

        let exitedViaDoorway = false;
        let enteredViaDoorway = false;

        for (let i = 0; i < path.length; i += 1) {
          const curr = path[i]!;
          expect(isTileWalkable(grid, curr.x, curr.y)).toBe(true);
          const currZone = grid.zones[curr.y]?.[curr.x] ?? null;
          expect(
            currZone === fromSuite.id || currZone === 'corridor' || currZone === toSuite.id,
          ).toBe(true);

          if (i === 0) {
            continue;
          }
          const prev = path[i - 1]!;
          expect(Math.abs(curr.x - prev.x) + Math.abs(curr.y - prev.y)).toBe(1);
          expect(canTraverseStep(grid, prev, curr)).toBe(true);

          if (
            prev.y === fromSuite.roomEdgeY &&
            curr.y === fromSuite.corridorEdgeY &&
            fromSuite.doorwayX.includes(prev.x)
          ) {
            exitedViaDoorway = true;
          }
          if (
            prev.y === toSuite.corridorEdgeY &&
            curr.y === toSuite.roomEdgeY &&
            toSuite.doorwayX.includes(curr.x)
          ) {
            enteredViaDoorway = true;
          }
        }

        expect(path.some((pt) => pt.y === 7)).toBe(true);
        expect(exitedViaDoorway).toBe(true);
        expect(enteredViaDoorway).toBe(true);
      }
    }
  });

  it('resolves every prop approach tile inside its own room and routes to blocked goals without stopping across walls', () => {
    const scene = createDefaultIsoStudioSceneLayout();
    const grid = buildIsoWalkableGrid(scene);
    const corridorHub: GridPoint = { x: 7, y: 9 };

    for (const prop of scene.props) {
      const spec = ISO_PROP_CATALOG[prop.propType];
      if (spec.walkable) {
        continue;
      }
      const approach = resolveIsoPropApproachTile(grid, prop);
      expect(approach).not.toBeNull();
      if (!approach) {
        continue;
      }
      expect(isTileWalkable(grid, approach.x, approach.y)).toBe(true);
      expect(grid.zones[approach.y]?.[approach.x]).toBe(prop.roomId);

      const path = findGridPath(grid, corridorHub, approach);
      expect(path.length, prop.id).toBeGreaterThan(1);
      expect(path[path.length - 1]).toEqual(approach);
      for (let i = 1; i < path.length; i += 1) {
        expect(canTraverseStep(grid, path[i - 1]!, path[i]!)).toBe(true);
      }
    }

  });

  it('keeps blocked goals inside the requested suite on partitioned layouts', () => {
    const scene = partitionedScene();
    const grid = buildIsoWalkableGrid(scene);
    // Blocked goal inside Core (core-server at 6,1) approached from QA (7,1) must route
    // around through the corridor into Core rather than stopping on the QA side of the wall.
    const qaToCoreServer = findGridPath(grid, { x: 7, y: 1 }, { x: 6, y: 1 });
    expect(qaToCoreServer.length).toBeGreaterThan(6);
    const arrival = qaToCoreServer[qaToCoreServer.length - 1]!;
    expect(grid.zones[arrival.y]?.[arrival.x]).toBe('core');

    // Wall-hugging prop whose front/side tiles in its room are surrounded must never pick an adjacent suite tile
    const walledServer: StudioPropPlacement = {
      id: 'core-server-boxed',
      propType: 'server_rack',
      tileX: 6,
      tileY: 2,
      roomId: 'core',
      interactive: true,
    };
    const extraWallProps: StudioPropPlacement[] = [
      ...scene.props,
      walledServer,
      {
        id: 'core-box-front',
        propType: 'plant_monstera',
        tileX: 6,
        tileY: 3,
        roomId: 'core',
        interactive: false,
      },
      {
        id: 'core-box-left',
        propType: 'plant_monstera',
        tileX: 5,
        tileY: 2,
        roomId: 'core',
        interactive: false,
      },
    ];
    const boxedGrid = buildIsoWalkableGrid(scene, extraWallProps);
    const boxedApproach = resolveIsoPropApproachTile(boxedGrid, walledServer);
    expect(boxedApproach).not.toBeNull();
    if (boxedApproach) {
      const zone = boxedGrid.zones[boxedApproach.y]?.[boxedApproach.x];
      expect(zone === 'core' || zone === 'corridor').toBe(true);
    }
  });
});
