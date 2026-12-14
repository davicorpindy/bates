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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureauhaus-migrations-'));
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

describe('@bureauhaus/core pre-migration SQLite auto-backup', () => {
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
    const dbPath = path.join(dir, 'bureauhaus.db');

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
    expect(backupFilename).toMatch(/^bureauhaus-pre-002_add_notes-\d{8}T\d{6}Z\.db$/);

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
});
