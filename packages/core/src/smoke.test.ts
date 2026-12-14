import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BUREAUHAUS_CORE_VERSION } from './index.js';

describe('@bureauhaus/core smoke', () => {
  it('supports node:sqlite STRICT tables and zod validation', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE smoke_items (
        id TEXT PRIMARY KEY,
        qty INTEGER NOT NULL
      ) STRICT;
    `);
    db.prepare('INSERT INTO smoke_items (id, qty) VALUES (?, ?)').run('a', 1);
    const row = db.prepare('SELECT id, qty FROM smoke_items WHERE id = ?').get('a') as
      | { id: string; qty: number }
      | undefined;

    const schema = z.object({ id: z.string(), qty: z.number().int().positive() });
    const parsed = schema.parse(row);

    expect(parsed).toEqual({ id: 'a', qty: 1 });
    expect(BUREAUHAUS_CORE_VERSION).toBe('0.1.0-dev');
    db.close();
  });
});
