import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, type ActorContext } from '@bates/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BatesBoardJsonSchema,
  KanvasBoardJsonSchema,
  exportBatesBoardJson,
  exportBoardJsonFile,
  exportKanvasBoardJson,
  importBoardJson,
  importBoardJsonFile,
  isAutoMirrorBoardJsonEnabled,
  type BatesBoardJson,
} from './index.js';

const HUMAN_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator',
};

const AGENT_ACTOR: ActorContext = {
  actor_type: 'agent',
  actor_id: 'export-worker',
  session_id: 'sess-1',
  role: 'subagent',
  harness: 'antigravity',
};

const tempDirs: string[] = [];
const openStores: SqliteStore[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-board-json-test-'));
  tempDirs.push(dir);
  return dir;
}

async function openTempSqliteStore(): Promise<{ store: SqliteStore; dir: string }> {
  const dir = await makeTempDir();
  const dbPath = path.join(dir, 'bates.db');
  const store = new SqliteStore(dbPath);
  openStores.push(store);
  return { store, dir };
}

async function loadDroneFixture(): Promise<string> {
  return fs.readFile(new URL('./fixtures/drone.json', import.meta.url), 'utf8');
}

afterEach(async () => {
  while (openStores.length > 0) {
    const s = openStores.pop();
    if (s) {
      await s.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/export bidirectional bates-board.json & kanvas.json sync', () => {
  it('round-trips examples/drone.json through SQLite -> kanvas.json -> bates-board.json with 0-byte determinism', async () => {
    const { store } = await openTempSqliteStore();
    const droneJson = await loadDroneFixture();

    const firstImport = await importBoardJson(store, droneJson, HUMAN_ACTOR);
    expect(firstImport.format).toBe('kanvas');
    expect(firstImport.imported_groups).toBe(4);
    expect(firstImport.imported_cards).toBe(13);
    expect(firstImport.imported_notes).toBe(8);
    expect(firstImport.added_dependencies).toBe(14);
    expect(firstImport.drifts).toEqual([]);

    const cards = await store.listCards();
    const cardByDisplayId = new Map(cards.map((c) => [c.display_id ?? c.id, c]));

    const sm04 = cardByDisplayId.get('SM-04');
    expect(sm04?.column).toBe('in_progress');
    expect(sm04?.waiting_for_human).toBe(true);
    expect(sm04?.started_by).toBeNull();

    const ev02 = cardByDisplayId.get('EV-02');
    expect(ev02?.column).toBe('ready');
    expect(ev02?.yolo_mode).toBe('yolo');

    const tr02 = cardByDisplayId.get('TR-02');
    expect(tr02?.column).toBe('review');
    const tr02Notes = await store.listTaskNotes(tr02!.id);
    expect(tr02Notes.map((n) => n.kind)).toEqual(['plan', 'note']);

    const tr03 = cardByDisplayId.get('TR-03');
    expect(tr03?.column).toBe('backlog');

    const groups = await store.listGroups();
    const nextSeqByPrefix = new Map(groups.map((g) => [g.prefix, g.next_seq]));
    expect(nextSeqByPrefix.get('SM')).toBe(5);
    expect(nextSeqByPrefix.get('TR')).toBe(5);
    expect(nextSeqByPrefix.get('EV')).toBe(3);
    expect(nextSeqByPrefix.get('FT')).toBe(4);

    // Export strict Kanvas v0.5.0 JSON and validate key omission & determinism
    const kanvasExport1 = await exportKanvasBoardJson(store);
    const kanvasParsed = KanvasBoardJsonSchema.parse(JSON.parse(kanvasExport1));
    expect(kanvasParsed.kanvas).toBe(1);
    expect(kanvasParsed.title).toBe('Learning to fly');
    expect(kanvasParsed.groups).toEqual([
      { id: 'SM', name: 'Simulation' },
      { id: 'TR', name: 'Training' },
      { id: 'EV', name: 'Benchmark' },
      { id: 'FT', name: 'Flight tests' },
    ]);

    const ft03Kanvas = kanvasParsed.tasks.find((t) => t.id === 'FT-03');
    expect(ft03Kanvas).toBeDefined();
    expect('desc' in ft03Kanvas!).toBe(false);
    expect('notes' in ft03Kanvas!).toBe(false);
    expect('yolo' in ft03Kanvas!).toBe(false);
    expect('yolo_before' in ft03Kanvas!).toBe(false);
    expect('started' in ft03Kanvas!).toBe(false);
    expect('waiting' in ft03Kanvas!).toBe(false);

    const ft01Kanvas = kanvasParsed.tasks.find((t) => t.id === 'FT-01');
    expect('deps' in ft01Kanvas!).toBe(false);

    const kanvasReimport = await importBoardJson(store, kanvasExport1, HUMAN_ACTOR);
    expect(kanvasReimport.imported_cards).toBe(0);
    expect(kanvasReimport.updated_cards).toBe(0);
    expect(kanvasReimport.skipped_unchanged).toBe(13);
    expect(kanvasReimport.drifts).toEqual([]);

    const kanvasExport2 = await exportKanvasBoardJson(store);
    expect(kanvasExport2).toBe(kanvasExport1);

    // Export Bates Board JSON (bates: 1) and verify 0-byte round-trip determinism
    const batesExport1 = await exportBatesBoardJson(store);
    const batesParsed = BatesBoardJsonSchema.parse(JSON.parse(batesExport1));
    expect(batesParsed.bates).toBe(1);

    const sm04Bates = batesParsed.tasks.find((t) => t.id === 'SM-04');
    expect(sm04Bates?.waiting).toBe(true);
    expect(sm04Bates?.notes?.[0]?.kind).toBe('question');

    const ev02Bates = batesParsed.tasks.find((t) => t.id === 'EV-02');
    expect(ev02Bates?.yolo).toBe(true);

    const batesReimport = await importBoardJson(store, batesExport1, HUMAN_ACTOR);
    expect(batesReimport.format).toBe('bates');
    expect(batesReimport.imported_cards).toBe(0);
    expect(batesReimport.updated_cards).toBe(0);
    expect(batesReimport.skipped_unchanged).toBe(13);
    expect(batesReimport.drifts).toEqual([]);

    const batesExport2 = await exportBatesBoardJson(store);
    expect(batesExport2).toBe(batesExport1);
  });

  it('performs 3-way merge for external JSON additions, edits, deps, yolo_before, manual_order, and note appends without losing concurrent SQLite leases', async () => {
    const { store } = await openTempSqliteStore();
    const droneJson = await loadDroneFixture();
    await importBoardJson(store, droneJson, HUMAN_ACTOR);

    // Add a ready task SM-05 (depends on done SM-01) and export baseline
    const smGroup = (await store.listGroups()).find((g) => g.prefix === 'SM')!;
    const sm01 = (await store.listCards()).find((c) => c.display_id === 'SM-01')!;
    const sm05Created = await store.createCard(
      {
        title: 'Validate motor thrust curve',
        column: 'ready',
        group_id: smGroup.id,
        depends_on: [sm01.id],
      },
      HUMAN_ACTOR,
    );

    const baselineJson = await exportBatesBoardJson(store);
    const baselineDoc = JSON.parse(baselineJson) as BatesBoardJson;

    // Concurrent SQLite work: claim SM-05 and post progress (active lease + progress)
    const claim = await store.claimCard(
      {
        card_id: sm05Created.card.id,
        agent_id: AGENT_ACTOR.actor_id,
        session_id: 'sess-1',
        lease_ttl_seconds: 600,
      },
      AGENT_ACTOR,
    );
    await store.postProgress(
      {
        card_id: sm05Created.card.id,
        agent_id: AGENT_ACTOR.actor_id,
        session_id: 'sess-1',
        lease_token: claim.lease_token,
        summary: 'Measured 780g peak thrust across 4 motors',
      },
      AGENT_ACTOR,
    );

    // External JSON modifications (leaving SM-05 untouched in JSON)
    const editedDoc: BatesBoardJson = structuredClone(baselineDoc);
    const ft02 = editedDoc.tasks.find((t) => t.id === 'FT-02')!;
    ft02.title = 'First autonomous field flight (updated)';
    ft02.desc = 'Updated safety checklist';
    ft02.state = 'doing';
    ft02.started = { at: '2026-10-27T09:00:00Z', by: 'human' };
    ft02.deps = ['FT-01', 'SM-04']; // replaced TR-04 with SM-04

    const tr04 = editedDoc.tasks.find((t) => t.id === 'TR-04')!;
    tr04.notes = [
      ...(tr04.notes ?? []),
      {
        at: '2026-10-27T10:00:00Z',
        by: 'human',
        text: 'Quantized ONNX model runs at 62 Hz on Jetson.',
      },
    ];

    const ft03 = editedDoc.tasks.find((t) => t.id === 'FT-03')!;
    ft03.yolo_before = true;

    // Reorder TR group via manual_order: TR-04 first
    for (const task of editedDoc.tasks) {
      if (task.id === 'TR-04') task.manual_order = 0;
      if (task.id === 'TR-01') task.manual_order = 1;
      if (task.id === 'TR-02') task.manual_order = 2;
      if (task.id === 'TR-03') task.manual_order = 3;
    }

    // Add a new task FT-04 externally
    editedDoc.tasks.push({
      id: 'FT-04',
      title: 'Night flight validation',
      state: 'proposed',
      group: 'FT',
      deps: ['FT-03'],
      at: '2026-10-27T11:00:00Z',
      by: 'claude',
      desc: 'Test optical flow under low light.',
    });

    const editedText = `${JSON.stringify(editedDoc, null, 2)}\n`;
    const mergeResult = await importBoardJson(store, editedText, HUMAN_ACTOR);

    expect(mergeResult.drifts).toEqual([]);
    expect(mergeResult.imported_cards).toBe(1); // FT-04
    expect(mergeResult.updated_cards).toBe(6); // FT-02, TR-04, FT-03, TR-01, TR-02, TR-03
    expect(mergeResult.imported_notes).toBe(1);
    expect(mergeResult.added_dependencies).toBe(2); // FT-02->SM-04, FT-04->FT-03
    expect(mergeResult.removed_dependencies).toBe(1); // FT-02->TR-04

    // Active SQLite lease on SM-05 is completely preserved
    const activeLease = await store.getActiveLease(sm05Created.card.id);
    expect(activeLease).not.toBeNull();
    expect(activeLease?.lease_token).toBe(claim.lease_token);
    expect(activeLease?.agent_id).toBe(AGENT_ACTOR.actor_id);

    const afterCards = await store.listCards();
    const afterByDisplay = new Map(afterCards.map((c) => [c.display_id ?? c.id, c]));

    const ft04After = afterByDisplay.get('FT-04')!;
    expect(ft04After.column).toBe('backlog');
    const ft04Deps = await store.listDependencies(ft04After.id);
    expect(ft04Deps).toHaveLength(1);

    const ft02After = afterByDisplay.get('FT-02')!;
    expect(ft02After.title).toBe('First autonomous field flight (updated)');
    expect(ft02After.column).toBe('in_progress');
    expect(ft02After.started_by).toBe('human');
    const ft02Deps = await store.listDependencies(ft02After.id);
    expect(ft02Deps.map((d) => d.depends_on_id).sort()).toEqual(
      [afterByDisplay.get('FT-01')!.id, afterByDisplay.get('SM-04')!.id].sort(),
    );

    const tr04After = afterByDisplay.get('TR-04')!;
    const tr04Notes = await store.listTaskNotes(tr04After.id);
    expect(tr04Notes).toHaveLength(1);
    expect(tr04Notes[0]?.body).toBe('Quantized ONNX model runs at 62 Hz on Jetson.');

    const ft03After = afterByDisplay.get('FT-03')!;
    expect(ft03After.yolo_mode).toBe('yolo_before');

    // Idempotent re-import produces zero changes & zero duplicate notes
    const secondMerge = await importBoardJson(store, editedText, HUMAN_ACTOR);
    expect(secondMerge.imported_cards).toBe(0);
    expect(secondMerge.updated_cards).toBe(0);
    expect(secondMerge.imported_notes).toBe(0);
    expect(secondMerge.drifts).toEqual([]);

    // Re-export reflects TR-04 first in TR group and preserves yolo_before
    const reExported = JSON.parse(
      await exportBatesBoardJson(store, { record_hashes: false }),
    ) as BatesBoardJson;
    const trIds = reExported.tasks.filter((t) => t.group === 'TR').map((t) => t.id);
    expect(trIds).toEqual(['TR-04', 'TR-01', 'TR-02', 'TR-03']);
    expect(reExported.tasks.find((t) => t.id === 'FT-03')?.yolo_before).toBe(true);
  });

  it('merges append-only notes while protecting active SQLite leases and flagging 3-way conflict drift', async () => {
    const { store } = await openTempSqliteStore();
    const droneJson = await loadDroneFixture();
    await importBoardJson(store, droneJson, HUMAN_ACTOR);

    const smGroup = (await store.listGroups()).find((g) => g.prefix === 'SM')!;
    const sm01 = (await store.listCards()).find((c) => c.display_id === 'SM-01')!;
    const sm05Created = await store.createCard(
      {
        title: 'Run ESC thermal check',
        column: 'ready',
        group_id: smGroup.id,
        depends_on: [sm01.id],
      },
      HUMAN_ACTOR,
    );

    const baselineDoc = JSON.parse(await exportBatesBoardJson(store)) as BatesBoardJson;

    // Claim SM-05 in SQLite (active lease)
    const claim = await store.claimCard(
      {
        card_id: sm05Created.card.id,
        agent_id: AGENT_ACTOR.actor_id,
        session_id: 'sess-conflict',
        lease_ttl_seconds: 600,
      },
      AGENT_ACTOR,
    );

    // Concurrently edit SM-05 in external JSON (title change + new note)
    const editedDoc: BatesBoardJson = structuredClone(baselineDoc);
    const sm05Json = editedDoc.tasks.find((t) => t.id === 'SM-05')!;
    sm05Json.title = 'External conflicting rename';
    sm05Json.state = 'proposed';
    sm05Json.notes = [
      {
        at: '2026-10-28T12:00:00Z',
        by: 'human',
        text: 'Please benchmark memory usage too.',
      },
    ];

    const res = await importBoardJson(store, JSON.stringify(editedDoc, null, 2), HUMAN_ACTOR);
    expect(res.drifts).toHaveLength(1);
    expect(res.drifts[0]?.entity_id).toBe('SM-05');
    expect(res.drifts[0]?.reason).toBe('modified_on_disk');
    expect(res.imported_notes).toBe(1);

    // Active lease & SQLite column/title were protected, while append-only note landed
    const sm05After = await store.getCardOrThrow(sm05Created.card.id);
    expect(sm05After.column).toBe('in_progress');
    expect(sm05After.title).toBe('Run ESC thermal check');
    expect((await store.getActiveLease(sm05Created.card.id))?.lease_token).toBe(claim.lease_token);
    const notes = await store.listTaskNotes(sm05Created.card.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.body).toBe('Please benchmark memory usage too.');

    const driftDecisions = (await store.listDecisions()).filter(
      (d) => d.rule_kind === 'import_drift',
    );
    expect(driftDecisions.length).toBeGreaterThanOrEqual(1);
  });

  it('respects auto_mirror_board_json (off by default) and writes atomically on demand via exportBoardJsonFile', async () => {
    const { store, dir } = await openTempSqliteStore();
    const droneJson = await loadDroneFixture();
    const mirrorPath = path.join(dir, 'bates-board.json');

    // Off by default even if mirror_path is passed
    const importNoMirror = await importBoardJson(store, droneJson, HUMAN_ACTOR, {
      mirror_path: mirrorPath,
    });
    expect(importNoMirror.mirrored_file_path).toBeNull();
    await expect(fs.stat(mirrorPath)).rejects.toThrow();

    expect(await isAutoMirrorBoardJsonEnabled(store)).toBe(false);

    // Respect only_if_auto_mirror when disabled
    const skipped = await exportBoardJsonFile(store, mirrorPath, {
      only_if_auto_mirror: true,
    });
    expect(skipped.written).toBe(false);
    await expect(fs.stat(mirrorPath)).rejects.toThrow();

    // On-demand exportBoardJsonFile writes atomically
    const written = await exportBoardJsonFile(store, mirrorPath);
    expect(written.written).toBe(true);
    expect(written.format).toBe('bates');
    expect(written.task_count).toBe(13);
    expect(written.group_count).toBe(4);
    expect(written.sha256).toMatch(/^[a-f0-9]{64}$/);

    const diskContent = await fs.readFile(mirrorPath, 'utf8');
    expect(BatesBoardJsonSchema.parse(JSON.parse(diskContent)).tasks).toHaveLength(13);

    // Re-importing from disk via importBoardJsonFile is clean and idempotent
    const reimportFromFile = await importBoardJsonFile(store, mirrorPath, HUMAN_ACTOR);
    expect(reimportFromFile.skipped_unchanged).toBe(13);
    expect(reimportFromFile.drifts).toEqual([]);

    // Enabling auto_mirror_board_json in BoardMeta.config_json enables auto-mirror
    const meta = await store.getBoardMeta();
    await store.upsertBoardMeta(
      {
        id: meta!.id,
        name: meta!.name,
        description: meta!.description,
        config_json: JSON.stringify({ auto_mirror_board_json: true }),
      },
      HUMAN_ACTOR,
    );
    expect(await isAutoMirrorBoardJsonEnabled(store)).toBe(true);

    const mirror2 = await exportBoardJsonFile(store, dir, { only_if_auto_mirror: true });
    expect(mirror2.written).toBe(true);
    expect(mirror2.file_path).toBe(mirrorPath);
  });

  it('fails closed on invalid JSON, missing format marker, or unknown dependencies', async () => {
    const { store } = await openTempSqliteStore();

    await expect(importBoardJson(store, '{not json', HUMAN_ACTOR)).rejects.toThrow(
      /Invalid board JSON syntax/i,
    );
    await expect(
      importBoardJson(store, JSON.stringify({ title: 'No version', tasks: [] }), HUMAN_ACTOR),
    ).rejects.toThrow(/Invalid Bates\/Kanvas board JSON schema/i);
    await expect(
      importBoardJson(
        store,
        JSON.stringify({
          bates: 1,
          title: 'Missing dep',
          groups: [{ id: 'SM', name: 'Sim' }],
          tasks: [
            {
              id: 'SM-01',
              title: 'Task',
              state: 'todo',
              group: 'SM',
              deps: ['SM-99'],
            },
          ],
        }),
        HUMAN_ACTOR,
      ),
    ).rejects.toThrow(/unknown task 'SM-99'/i);
  });

  it('round-trips ungrouped cards with card.id cleanly while omitting group and empty optional fields', async () => {
    const { store } = await openTempSqliteStore();
    const ungroupedInput = JSON.stringify({
      bates: 1,
      title: 'Ungrouped Board',
      groups: [],
      tasks: [
        {
          id: 'card_standalone_1',
          title: 'Standalone task',
          state: 'todo',
          at: '2026-12-01T10:00:00Z',
          by: 'human',
        },
      ],
    });

    const res = await importBoardJson(store, ungroupedInput, HUMAN_ACTOR);
    expect(res.imported_cards).toBe(1);
    expect(res.drifts).toEqual([]);

    const exported = JSON.parse(await exportBatesBoardJson(store)) as BatesBoardJson;
    expect(exported.tasks).toHaveLength(1);
    expect(exported.tasks[0]?.id).toBe('card_standalone_1');
    expect('group' in exported.tasks[0]!).toBe(false);
    expect('deps' in exported.tasks[0]!).toBe(false);
    expect('desc' in exported.tasks[0]!).toBe(false);
    expect('notes' in exported.tasks[0]!).toBe(false);
  });
});
