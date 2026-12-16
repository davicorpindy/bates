import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  applyMigrations,
  backupDatabaseBeforeMigrations,
  type Migration,
} from './migrations.js';
import { SqliteStore } from './sqlite-store.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bates-migrations-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/core pre-migration SQLite auto-backup', () => {
  it('returns null for :memory:, empty pendingIds, missing files, and 0-byte files', () => {
    const dir = createTempDir();
    const missingPath = path.join(dir, 'missing.db');
    const emptyPath = path.join(dir, 'empty.db');
    fs.writeFileSync(emptyPath, '');

    expect(backupDatabaseBeforeMigrations(':memory:', ['002_foo'])).toBeNull();
    expect(backupDatabaseBeforeMigrations(missingPath, ['002_foo'])).toBeNull();
    expect(backupDatabaseBeforeMigrations(emptyPath, ['002_foo'])).toBeNull();

    const realPath = path.join(dir, 'real.db');
    fs.writeFileSync(realPath, 'placeholder');
    expect(backupDatabaseBeforeMigrations(realPath, [])).toBeNull();
    expect(fs.existsSync(path.join(dir, 'backups'))).toBe(false);
  });

  it('creates a valid readable backup before applying pending migrations on an existing DB', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'bates.db');

    // Seed an existing 001_init DB with persisted WAL data
    const store = new SqliteStore(dbPath);
    try {
      await store.createCard(
        { id: 'c_pre_mig', title: 'Existing card before 002', column: 'ready' },
        { actor_type: 'user', actor_id: 'operator' },
      );
    } finally {
      await store.close();
    }

    // No backup should exist after initial creation of a brand-new empty DB
    const backupsDir = path.join(dir, 'backups');
    expect(fs.existsSync(backupsDir)).toBe(false);

    // Re-open with pending migration 002_add_notes (and write an uncommitted-to-main WAL insert first)
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, 'backlog', 'a1', ?, ?)`,
      ).run(
        'c_in_wal',
        'Card sitting in WAL before backup',
        '2026-12-14T04:00:00.000Z',
        '2026-12-14T04:00:00.000Z',
      );

      const extendedMigrations: readonly Migration[] = [
        ...MIGRATIONS,
        {
          id: '002_add_notes',
          description: 'Add migration_notes test table',
          sql: `
            CREATE TABLE migration_notes (
              id TEXT PRIMARY KEY,
              body TEXT NOT NULL
            ) STRICT;
            INSERT INTO migration_notes (id, body) VALUES ('n1', 'applied-002');
          `,
        },
      ];

      applyMigrations(db, { dbPath, migrations: extendedMigrations });

      // Live DB now has 002_add_notes applied alongside base MIGRATIONS
      const baseMigrationIds = MIGRATIONS.map((m) => m.id);
      const appliedIds = (
        db.prepare('SELECT id FROM schema_migrations ORDER BY id ASC').all() as Array<{
          id: string;
        }>
      ).map((r) => r.id);
      expect(appliedIds).toEqual([...baseMigrationIds, '002_add_notes'].sort());

      const noteRow = db
        .prepare("SELECT body FROM migration_notes WHERE id = 'n1'")
        .get() as { body: string } | undefined;
      expect(noteRow?.body).toBe('applied-002');
    } finally {
      db.close();
    }

    // Verify backup file was created in <dir>/backups/ with expected naming and pre-002 state
    expect(fs.existsSync(backupsDir)).toBe(true);
    const backupFiles = fs.readdirSync(backupsDir);
    expect(backupFiles).toHaveLength(1);
    const backupFilename = backupFiles[0]!;
    expect(backupFilename).toMatch(/^bates-pre-002_add_notes-\d{8}T\d{6}Z\.db$/);

    const backupDb = new DatabaseSync(path.join(backupsDir, backupFilename));
    try {
      const backupMigrations = (
        backupDb
          .prepare('SELECT id FROM schema_migrations ORDER BY id ASC')
          .all() as Array<{ id: string }>
      ).map((r) => r.id);
      expect(backupMigrations).toEqual([...MIGRATIONS.map((m) => m.id)].sort());

      // Verify pre-migration rows (including WAL-flushed row) are readable in the backup
      const cardIds = (
        backupDb.prepare('SELECT id FROM cards ORDER BY id ASC').all() as Array<{
          id: string;
        }>
      ).map((r) => r.id);
      expect(cardIds).toEqual(['c_in_wal', 'c_pre_mig']);

      // Verify post-002 table does NOT exist in the pre-migration backup
      const notesTable = backupDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'migration_notes'",
        )
        .get() as { name?: string } | undefined;
      expect(notesTable).toBeUndefined();
    } finally {
      backupDb.close();
    }
  });

  it('creates no backup when all migrations are already applied', async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'already-migrated.db');

    const store1 = new SqliteStore(dbPath);
    await store1.close();

    const store2 = new SqliteStore(dbPath);
    try {
      applyMigrations(store2.db, { dbPath });
      applyMigrations(store2.db, { dbPath });
    } finally {
      await store2.close();
    }

    expect(fs.existsSync(path.join(dir, 'backups'))).toBe(false);
  });

  it('never creates backups for :memory: databases', () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyMigrations(db);
      applyMigrations(db, { dbPath: ':memory:' });

      const extendedMigrations: readonly Migration[] = [
        ...MIGRATIONS,
        {
          id: '002_mem_test',
          description: 'In-memory upgrade',
          sql: 'CREATE TABLE mem_extra (id TEXT PRIMARY KEY) STRICT;',
        },
      ];
      applyMigrations(db, { dbPath: ':memory:', migrations: extendedMigrations });

      const tableRow = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mem_extra'",
        )
        .get() as { name?: string } | undefined;
      expect(tableRow?.name).toBe('mem_extra');
    } finally {
      db.close();
    }
  });

  it('004_timing_summary_gate backfills started_at/completed_at/segments conservatively without inventing timestamps', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const pre004 = MIGRATIONS.filter((m) => m.id !== '004_timing_summary_gate');
      applyMigrations(db, { migrations: pre004 });

      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        'c_active',
        'Active card',
        'in_progress',
        'a0',
        '2026-12-14T01:00:00.000Z',
        '2026-12-14T01:05:00.000Z',
      );
      db.prepare(
        `INSERT INTO leases (id, card_id, agent_id, session_id, lease_token, lease_expires_at, last_heartbeat_at, status, created_at)
         VALUES ('l_active', 'c_active', 'a1', 's1', 1, '2026-12-14T01:10:00.000Z', '2026-12-14T01:05:00.000Z', 'active', '2026-12-14T01:02:00.000Z')`,
      ).run();

      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        'c_blocked_no_lease',
        'Blocked manually',
        'blocked',
        'a1',
        '2026-12-14T02:00:00.000Z',
        '2026-12-14T02:10:00.000Z',
      );

      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        'c_done',
        'Done card',
        'done',
        'a2',
        '2026-12-14T03:00:00.000Z',
        '2026-12-14T03:30:00.000Z',
      );
      db.prepare(
        `INSERT INTO leases (id, card_id, agent_id, session_id, lease_token, lease_expires_at, last_heartbeat_at, status, created_at)
         VALUES ('l_done', 'c_done', 'a1', 's2', 2, '2026-12-14T03:35:00.000Z', '2026-12-14T03:20:00.000Z', 'completed', '2026-12-14T03:05:00.000Z')`,
      ).run();
      db.prepare(
        `INSERT INTO receipts (id, card_id, agent_id, lease_token, branch, commit_shas_json, test_command, test_exit_code, verification_mode, created_at)
         VALUES ('r_done', 'c_done', 'a1', 2, 'main', '["abc"]', 'npm test', 0, 'verified', '2026-12-14T03:25:00.000Z')`,
      ).run();

      applyMigrations(db);

      const activeRow = db
        .prepare('SELECT completion_summary, started_at, completed_at FROM cards WHERE id = ?')
        .get('c_active') as {
        completion_summary: string;
        started_at: string | null;
        completed_at: string | null;
      };
      expect(activeRow).toEqual({
        completion_summary: '',
        started_at: '2026-12-14T01:02:00.000Z',
        completed_at: null,
      });

      const blockedRow = db
        .prepare('SELECT started_at, completed_at FROM cards WHERE id = ?')
        .get('c_blocked_no_lease') as { started_at: string | null; completed_at: string | null };
      expect(blockedRow).toEqual({ started_at: null, completed_at: null });

      const doneRow = db
        .prepare('SELECT started_at, completed_at FROM cards WHERE id = ?')
        .get('c_done') as { started_at: string | null; completed_at: string | null };
      expect(doneRow).toEqual({
        started_at: '2026-12-14T03:05:00.000Z',
        completed_at: '2026-12-14T03:25:00.000Z',
      });

      const segments = db
        .prepare('SELECT card_id, kind, started_at, ended_at FROM card_work_segments')
        .all() as Array<{
        card_id: string;
        kind: string;
        started_at: string;
        ended_at: string | null;
      }>;
      expect(segments).toEqual([
        {
          card_id: 'c_active',
          kind: 'working',
          started_at: '2026-12-14T01:02:00.000Z',
          ended_at: null,
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('005_receipt_verification_tiers upgrades existing receipts and accepts all 4 verification modes', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const pre005 = MIGRATIONS.filter(
        (m) => m.id !== '005_receipt_verification_tiers',
      );
      applyMigrations(db, { migrations: pre005 });

      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        'c_m5',
        'Migration 005 card',
        'done',
        'a0',
        '2026-12-14T01:00:00.000Z',
        '2026-12-14T01:05:00.000Z',
      );

      db.prepare(
        `INSERT INTO receipts (
           id, card_id, agent_id, lease_token, branch, commit_shas_json,
           diffstat, test_command, test_exit_code, test_output_tail,
           artifact_ids_json, verification_mode, verification_details_json, verified_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'r_pre_verified',
        'c_m5',
        'a1',
        1,
        'main',
        '["abc1234"]',
        '1 file changed',
        'npm test',
        0,
        'ok',
        '["art_1"]',
        'verified',
        '{"git":true}',
        '2026-12-14T01:04:00.000Z',
        '2026-12-14T01:05:00.000Z',
      );
      db.prepare(
        `INSERT INTO receipts (
           id, card_id, agent_id, lease_token, branch, commit_shas_json,
           test_command, test_exit_code, verification_mode, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'r_pre_asserted',
        'c_m5',
        'a1',
        2,
        'main',
        '["def5678"]',
        'npm test',
        0,
        'agent_asserted',
        '2026-12-14T01:06:00.000Z',
      );

      applyMigrations(db);

      const existing = db
        .prepare(
          'SELECT id, verification_mode, verification_details_json, verified_at FROM receipts ORDER BY id ASC',
        )
        .all() as Array<{
        id: string;
        verification_mode: string;
        verification_details_json: string | null;
        verified_at: string | null;
      }>;
      expect(existing).toEqual([
        {
          id: 'r_pre_asserted',
          verification_mode: 'agent_asserted',
          verification_details_json: null,
          verified_at: null,
        },
        {
          id: 'r_pre_verified',
          verification_mode: 'verified',
          verification_details_json: '{"git":true}',
          verified_at: '2026-12-14T01:04:00.000Z',
        },
      ]);

      const insertMode = db.prepare(
        `INSERT INTO receipts (
           id, card_id, agent_id, lease_token, branch, commit_shas_json,
           test_command, test_exit_code, verification_mode, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insertMode.run(
        'r_remote',
        'c_m5',
        'a1',
        3,
        'main',
        '["1111111"]',
        'npm test',
        0,
        'verified_remote',
        '2026-12-14T01:07:00.000Z',
      );
      insertMode.run(
        'r_attested',
        'c_m5',
        'a1',
        4,
        'main',
        '["2222222"]',
        'npm test',
        0,
        'client_attested',
        '2026-12-14T01:08:00.000Z',
      );

      expect(() =>
        insertMode.run(
          'r_invalid',
          'c_m5',
          'a1',
          5,
          'main',
          '["3333333"]',
          'npm test',
          0,
          'untrusted_mode',
          '2026-12-14T01:09:00.000Z',
        ),
      ).toThrow();

      const indexRow = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_receipts_card_id'",
        )
        .get() as { name?: string } | undefined;
      expect(indexRow?.name).toBe('idx_receipts_card_id');

      // Verify ON DELETE CASCADE from cards(id) is preserved
      db.prepare('DELETE FROM cards WHERE id = ?').run('c_m5');
      const remaining = db
        .prepare('SELECT COUNT(*) AS count FROM receipts')
        .get() as { count: number };
      expect(remaining.count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('006_bates_kanvas_workflow upgrades existing cards with defaults and enforces STRICT/CHECK/FK constraints', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const pre006 = MIGRATIONS.filter((m) => m.id !== '006_bates_kanvas_workflow');
      applyMigrations(db, { migrations: pre006 });

      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        'c_pre6',
        'Pre-006 card',
        'ready',
        'a0',
        '2026-12-16T01:00:00.000Z',
        '2026-12-16T01:00:00.000Z',
      );

      applyMigrations(db);

      const migratedCard = db
        .prepare(
          `SELECT group_id, display_seq, display_id, waiting_for_human,
                  question_text, asked_at, asked_by, started_by, manual_order, yolo_mode
           FROM cards WHERE id = ?`,
        )
        .get('c_pre6') as Record<string, unknown>;
      expect(migratedCard).toEqual({
        group_id: null,
        display_seq: null,
        display_id: null,
        waiting_for_human: 0,
        question_text: null,
        asked_at: null,
        asked_by: null,
        started_by: null,
        manual_order: 0,
        yolo_mode: 'off',
      });

      // groups STRICT & CHECK constraints
      db.prepare(
        `INSERT INTO groups (id, name, prefix, color, position, next_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'grp_1',
        'State Machine',
        'SM',
        '#2bb3a3',
        0,
        1,
        '2026-12-16T01:00:00.000Z',
        '2026-12-16T01:00:00.000Z',
      );
      expect(() =>
        db
          .prepare(
            `INSERT INTO groups (id, name, prefix, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            'grp_bad_prefix',
            'Too Long',
            'TOOLONG7',
            '2026-12-16T01:00:00.000Z',
            '2026-12-16T01:00:00.000Z',
          ),
      ).toThrow();

      // yolo_mode CHECK & partial unique display_id index
      expect(() =>
        db
          .prepare(`UPDATE cards SET yolo_mode = 'invalid' WHERE id = 'c_pre6'`)
          .run(),
      ).toThrow();

      db.prepare(
        `UPDATE cards SET group_id = 'grp_1', display_seq = 1, display_id = 'SM-01' WHERE id = 'c_pre6'`,
      ).run();
      expect(() =>
        db
          .prepare(
            `INSERT INTO cards (id, title, "column", rank, display_id, created_at, updated_at)
             VALUES ('c_dup_did', 'Dup', 'ready', 'a1', 'SM-01', '2026-12-16T01:00:00.000Z', '2026-12-16T01:00:00.000Z')`,
          )
          .run(),
      ).toThrow();

      // task_notes CHECK & ON DELETE CASCADE
      db.prepare(
        `INSERT INTO task_notes (id, card_id, author_type, author_id, kind, body, created_at)
         VALUES ('n_1', 'c_pre6', 'agent', 'core-engineer', 'plan', 'Step 1', '2026-12-16T01:05:00.000Z')`,
      ).run();
      expect(() =>
        db
          .prepare(
            `INSERT INTO task_notes (id, card_id, author_type, author_id, kind, body, created_at)
             VALUES ('n_bad', 'c_pre6', 'agent', 'core-engineer', 'bogus_kind', 'x', '2026-12-16T01:05:00.000Z')`,
          )
          .run(),
      ).toThrow();

      db.prepare('DELETE FROM cards WHERE id = ?').run('c_pre6');
      const remainingNotes = db
        .prepare('SELECT COUNT(*) AS count FROM task_notes')
        .get() as { count: number };
      expect(remainingNotes.count).toBe(0);
    } finally {
      db.close();
    }
  });
});
