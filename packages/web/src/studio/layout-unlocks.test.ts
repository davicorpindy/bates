import type { EventRecord, Receipt, Release } from '@bureauhaus/core';
import { describe, expect, it } from 'vitest';
import {
  LayoutEditorError,
  exportLayoutJson,
  importLayoutJson,
  moveProp,
  placeProp,
  removeProp,
  resizeZone,
} from './layout-editor.js';
import type { PropType } from './props-catalog.js';
import { createDefaultStudioLayout, type StudioLayout } from './room-art.js';
import {
  STUDIO_UNLOCK_CATALOG,
  evaluateStudioUnlocks,
} from './unlocks.js';

function makeReceipt(
  id: string,
  overrides: Partial<Receipt> = {},
): Receipt {
  return {
    id,
    card_id: 't_018',
    agent_id: 'agent-web',
    lease_token: 1,
    branch: 'feat/t018-studio-layout-unlocks',
    commit_shas: ['0123456789abcdef0123456789abcdef01234567'],
    diffstat: '1 file changed, 10 insertions(+)',
    test_command: 'npm run test:run',
    test_exit_code: 0,
    test_output_tail: 'ok',
    artifact_ids: [],
    verification_mode: 'verified',
    verification_details: null,
    verified_at: '2026-12-14T00:00:00.000Z',
    created_at: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

function makeRelease(
  id: string,
  status: Release['status'] = 'shipped',
): Release {
  return {
    id,
    version: '0.2.0',
    bump: 'minor',
    theme: 'Studio Edition',
    status,
    changelog_md: '## 0.2.0',
    confirmed_by: status === 'shipped' ? 'walter' : null,
    confirmed_at: status === 'shipped' ? '2026-12-14T00:00:00.000Z' : null,
    tag_name: status === 'shipped' ? 'v0.2.0' : null,
    created_at: '2026-12-14T00:00:00.000Z',
    updated_at: '2026-12-14T00:00:00.000Z',
  };
}

function makeEvent(seq: number, eventType: string): EventRecord {
  return {
    seq,
    id: `evt-${String(seq)}`,
    event_type: eventType,
    entity_type: 'card',
    entity_id: 't_018',
    actor_type: 'agent',
    actor_id: 'agent-spam',
    agent_model: 'flash',
    session_id: 'sess-1',
    idempotency_key: null,
    before_json: null,
    after_json: null,
    payload_json: '{"note":"activity"}',
    created_at: '2026-12-14T00:00:00.000Z',
  };
}

describe('studio layout editor', () => {
  it('places props immutably and rejects unknown types, duplicate IDs, bounds violations, and solid collisions', () => {
    const base = createDefaultStudioLayout();
    const initialCount = base.props.length;

    const placed = placeProp(base, {
      id: 'corridor-espresso',
      propType: 'espresso_machine',
      tileX: 15,
      tileY: 9,
      roomId: 'corridor',
      interactive: true,
      options: { accentColor: '#2bb3a3', active: true },
    });

    expect(base.props).toHaveLength(initialCount);
    expect(placed.props).toHaveLength(initialCount + 1);
    expect(placed.props.at(-1)?.id).toBe('corridor-espresso');

    expect(() =>
      placeProp(base, {
        id: 'bad-type',
        propType: 'teleporter_pad' as PropType,
        tileX: 15,
        tileY: 9,
        roomId: 'corridor',
        interactive: false,
      }),
    ).toThrowError(LayoutEditorError);

    expect(() =>
      placeProp(placed, {
        id: 'corridor-espresso',
        propType: 'plant_monstera',
        tileX: 16,
        tileY: 9,
        roomId: 'corridor',
        interactive: false,
      }),
    ).toThrowError(LayoutEditorError);

    // 2x2 workstation at x = widthTiles - 1 overflows right edge
    expect(() =>
      placeProp(base, {
        id: 'oob-desk',
        propType: 'workstation_dual',
        tileX: base.widthTiles - 1,
        tileY: 9,
        roomId: 'corridor',
        interactive: true,
      }),
    ).toThrowError(LayoutEditorError);

    // Overlaps core-desk-1 at (2,4) size 2x2 -> (3,5) is occupied
    expect(() =>
      placeProp(base, {
        id: 'colliding-plant',
        propType: 'plant_monstera',
        tileX: 3,
        tileY: 5,
        roomId: 'core',
        interactive: false,
      }),
    ).toThrowError(LayoutEditorError);

    // Walkable prop (pendant_lamp) can coexist over a solid prop footprint
    const lampPlaced = placeProp(base, {
      id: 'core-lamp-extra',
      propType: 'pendant_lamp',
      tileX: 2,
      tileY: 4,
      roomId: 'core',
      interactive: false,
    });
    expect(lampPlaced.props).toHaveLength(initialCount + 1);

    // Solid overlap succeeds only when allowOverlap is explicitly enabled
    const overlapAllowed = placeProp(
      base,
      {
        id: 'forced-plant',
        propType: 'plant_monstera',
        tileX: 3,
        tileY: 5,
        roomId: 'core',
        interactive: false,
      },
      { allowOverlap: true },
    );
    expect(overlapAllowed.props).toHaveLength(initialCount + 1);
  });

  it('moves and removes props cleanly while enforcing collision and bounds rules', () => {
    const base = createDefaultStudioLayout();

    // Move 2x2 core-desk-1 from (2,4) to (2,5) (overlaps its own previous footprint)
    const shifted = moveProp(base, 'core-desk-1', 2, 5);
    const shiftedDesk = shifted.props.find((p) => p.id === 'core-desk-1');
    expect(shiftedDesk?.tileX).toBe(2);
    expect(shiftedDesk?.tileY).toBe(5);
    expect(base.props.find((p) => p.id === 'core-desk-1')?.tileY).toBe(4);

    // Moving core-desk-1 onto core-desk-2 (5,4) must fail
    expect(() => moveProp(base, 'core-desk-1', 4, 4)).toThrowError(LayoutEditorError);

    // Moving out of grid bounds or unknown prop must fail
    expect(() => moveProp(base, 'core-desk-1', -1, 4)).toThrowError(LayoutEditorError);
    expect(() => moveProp(base, 'missing-prop', 10, 9)).toThrowError(LayoutEditorError);

    // Removing core-desk-2 frees (5,4)-(6,5) so core-desk-1 can move there
    const withoutDesk2 = removeProp(base, 'core-desk-2');
    expect(withoutDesk2.props).toHaveLength(base.props.length - 1);
    const movedIntoFreedSpot = moveProp(withoutDesk2, 'core-desk-1', 5, 4);
    expect(movedIntoFreedSpot.props.find((p) => p.id === 'core-desk-1')?.tileX).toBe(5);

    expect(() => removeProp(withoutDesk2, 'core-desk-2')).toThrowError(LayoutEditorError);
  });

  it('resizes room and corridor zones with strict bounds and overlap checks', () => {
    const base = createDefaultStudioLayout();

    // Shrink core width from 9 to 7 (leaves gap x=8..9) then expand qa into x=8..15
    const shrunkCore = resizeZone(base, 'core', { x: 1, y: 1, width: 7, height: 8 });
    const expandedQa = resizeZone(shrunkCore, 'qa', { x: 8, y: 1, width: 8, height: 8 });

    expect(expandedQa.rooms.find((r) => r.id === 'core')?.zone).toEqual({
      x: 1,
      y: 1,
      width: 7,
      height: 8,
      floor_style: 'warm_oak_planks',
      sign_label: 'CORE',
    });
    expect(expandedQa.rooms.find((r) => r.id === 'qa')?.zone.x).toBe(8);
    expect(expandedQa.rooms.find((r) => r.id === 'qa')?.zone.width).toBe(8);

    // Resizing corridor within its non-overlapping strip succeeds
    const resizedCorridor = resizeZone(base, 'corridor', {
      x: 2,
      y: 9,
      width: 26,
      height: 2,
    });
    expect(resizedCorridor.corridorZone.x).toBe(2);
    expect(resizedCorridor.corridorZone.width).toBe(26);

    // Overlapping adjacent room or corridor must fail
    expect(() =>
      resizeZone(base, 'core', { x: 1, y: 1, width: 10, height: 8 }),
    ).toThrowError(LayoutEditorError);
    expect(() =>
      resizeZone(base, 'core', { x: 1, y: 1, width: 9, height: 9 }),
    ).toThrowError(LayoutEditorError);

    // Out-of-bounds or missing zone must fail
    expect(() =>
      resizeZone(base, 'sound', { x: 23, y: 1, width: 8, height: 8 }),
    ).toThrowError(LayoutEditorError);
    expect(() =>
      resizeZone(base, 'unknown_zone', { x: 1, y: 1, width: 2, height: 2 }),
    ).toThrowError(LayoutEditorError);
  });

  it('round-trips layouts deterministically with 0-byte diff and rejects malformed JSON fail-closed', () => {
    const base = createDefaultStudioLayout();
    const edited = placeProp(base, {
      id: 'hall-coffee',
      propType: 'espresso_machine',
      tileX: 12,
      tileY: 9,
      roomId: 'corridor',
      interactive: true,
      options: { variant: 1, active: true, accentColor: '#2bb3a3' },
    });

    const exportedA = exportLayoutJson(edited);
    const reimported = importLayoutJson(exportedA);
    const exportedB = exportLayoutJson(reimported);

    expect(exportedB).toBe(exportedA);
    expect(reimported).toEqual(edited);

    // Key insertion order invariance
    const reordered: StudioLayout = {
      props: [...edited.props],
      rooms: [...edited.rooms],
      corridorZone: {
        sign_label: edited.corridorZone.sign_label,
        floor_style: edited.corridorZone.floor_style,
        height: edited.corridorZone.height,
        width: edited.corridorZone.width,
        y: edited.corridorZone.y,
        x: edited.corridorZone.x,
      },
      heightTiles: edited.heightTiles,
      widthTiles: edited.widthTiles,
      tileSize: edited.tileSize,
      name: edited.name,
      id: edited.id,
    };
    expect(exportLayoutJson(reordered)).toBe(exportedA);

    // Malformed / adversarial inputs must fail closed
    expect(() => importLayoutJson('')).toThrowError(LayoutEditorError);
    expect(() => importLayoutJson('{not valid json')).toThrowError(LayoutEditorError);
    expect(() => importLayoutJson('[]')).toThrowError(LayoutEditorError);

    // Prototype pollution / unexpected key rejection
    const withExtraKey = JSON.parse(exportedA) as Record<string, unknown>;
    withExtraKey.unexpectedFlag = true;
    expect(() => importLayoutJson(JSON.stringify(withExtraKey))).toThrowError(
      LayoutEditorError,
    );
    expect(() =>
      importLayoutJson(`{"__proto__": {"polluted": true}, ${exportedA.slice(1)}`),
    ).toThrowError(LayoutEditorError);

    // Invalid propType
    const withBadPropType = JSON.parse(exportedA) as {
      props: Array<Record<string, unknown>>;
    };
    withBadPropType.props[0]!.propType = 'not_a_real_prop';
    expect(() => importLayoutJson(JSON.stringify(withBadPropType))).toThrowError(
      LayoutEditorError,
    );

    // Out-of-bounds prop coordinate
    const withOobProp = JSON.parse(exportedA) as {
      props: Array<Record<string, unknown>>;
    };
    withOobProp.props[0]!.tileX = 999;
    expect(() => importLayoutJson(JSON.stringify(withOobProp))).toThrowError(
      LayoutEditorError,
    );

    // Overlapping zones
    const withOverlappingRooms = JSON.parse(exportedA) as {
      rooms: Array<{ zone: Record<string, unknown> }>;
    };
    withOverlappingRooms.rooms[1]!.zone.x = 1;
    expect(() => importLayoutJson(JSON.stringify(withOverlappingRooms))).toThrowError(
      LayoutEditorError,
    );
  });
});

describe('studio verified-output unlock ledger', () => {
  it('grants zero unlocks for 100 agent_asserted receipts, failing verified receipts, planned releases, and raw activity events', () => {
    const agentAssertedReceipts = Array.from({ length: 100 }, (_, i) =>
      makeReceipt(`asserted-${String(i)}`, {
        verification_mode: 'agent_asserted',
        test_exit_code: 0,
        verified_at: null,
      }),
    );
    const failingVerifiedReceipts = Array.from({ length: 10 }, (_, i) =>
      makeReceipt(`failed-${String(i)}`, {
        verification_mode: 'verified',
        test_exit_code: 1,
      }),
    );
    const nonShippedReleases: Release[] = [
      makeRelease('rel-planned', 'planned'),
      makeRelease('rel-proposed', 'proposed'),
    ];
    const noisyEvents: EventRecord[] = [
      ...Array.from({ length: 30 }, (_, i) => makeEvent(i + 1, 'card.heartbeat')),
      ...Array.from({ length: 20 }, (_, i) => makeEvent(i + 31, 'card.commented')),
      ...Array.from({ length: 20 }, (_, i) => makeEvent(i + 51, 'card.progress')),
    ];

    const result = evaluateStudioUnlocks({
      receipts: [...agentAssertedReceipts, ...failingVerifiedReceipts],
      releases: nonShippedReleases,
      events: noisyEvents,
    });

    expect(result.unlockedIds).toEqual([]);
    expect(result.lockedIds).toHaveLength(STUDIO_UNLOCK_CATALOG.length);
    expect(result.metrics).toEqual({
      verifiedReceipts: 10,
      passingVerifiedReceipts: 0,
      shippedReleases: 0,
    });
    expect(result.nextMilestones).toHaveLength(STUDIO_UNLOCK_CATALOG.length);
    for (const milestone of result.nextMilestones) {
      expect(milestone.progressRatio).toBe(0);
    }
  });

  it('unlocks decorations strictly from unique passing verified receipts and shipped releases', () => {
    // 3 passing verified receipts (plus duplicate IDs that must not double-count) + 1 shipped release
    const receipts: Receipt[] = [
      makeReceipt('ver-1'),
      makeReceipt('ver-1'), // duplicate ID
      makeReceipt('ver-2'),
      makeReceipt('ver-3'),
      makeReceipt('ver-fail', { test_exit_code: 2 }),
      makeReceipt('asserted-1', { verification_mode: 'agent_asserted' }),
    ];
    const releases: Release[] = [
      makeRelease('rel-1', 'shipped'),
      makeRelease('rel-1', 'shipped'), // duplicate ID
      makeRelease('rel-2', 'proposed'),
    ];

    const midProgress = evaluateStudioUnlocks({ receipts, releases });
    expect(midProgress.metrics).toEqual({
      verifiedReceipts: 4,
      passingVerifiedReceipts: 3,
      shippedReleases: 1,
    });
    expect(midProgress.unlockedIds).toEqual([
      'bonsai_garden',
      'espresso_bar_pro',
      'neon_skyline_sign',
    ]);
    expect(midProgress.lockedIds).toEqual([
      'vintage_synthesizer',
      'retro_arcade_cabinet',
      'gold_espresso_bar',
      'holographic_release_trophy',
    ]);
    expect(midProgress.nextMilestones[0]).toMatchObject({
      id: 'retro_arcade_cabinet',
      remainingPassingVerifiedReceipts: 5,
      remainingShippedReleases: 0,
    });

    // Full completion: 20 passing verified receipts + 3 shipped releases unlocks all decorations
    const fullReceipts = Array.from({ length: 20 }, (_, i) =>
      makeReceipt(`pass-${String(i)}`),
    );
    const fullReleases = [
      makeRelease('ship-1', 'shipped'),
      makeRelease('ship-2', 'shipped'),
      makeRelease('ship-3', 'shipped'),
    ];

    const fullResult = evaluateStudioUnlocks({
      receipts: fullReceipts,
      releases: fullReleases,
    });
    expect(fullResult.unlockedIds).toHaveLength(STUDIO_UNLOCK_CATALOG.length);
    expect(fullResult.lockedIds).toEqual([]);
    expect(fullResult.nextMilestones).toEqual([]);
    expect(fullResult.metrics).toEqual({
      verifiedReceipts: 20,
      passingVerifiedReceipts: 20,
      shippedReleases: 3,
    });
  });
});
