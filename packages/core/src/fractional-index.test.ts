import { describe, expect, it } from 'vitest';
import {
  BASE_62_DIGITS,
  generateKeyBetween,
  generateNKeysBetween,
} from './fractional-index.js';

function assertStrictLexOrder(keys: ReadonlyArray<string>): void {
  const seen = new Set<string>();
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    expect(key.length).toBeGreaterThan(0);
    for (const ch of key) {
      expect(BASE_62_DIGITS.includes(ch)).toBe(true);
    }
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    if (i > 0) {
      expect(keys[i - 1]! < key).toBe(true);
    }
  }
}

describe('@bureauhaus/core fractional-index', () => {
  it('handles null/null, prepend, append, and adjacent keys ("a0", "a1")', () => {
    const initial = generateKeyBetween(null, null);
    expect(initial).toBe('a0');

    const before = generateKeyBetween(null, initial);
    const after = generateKeyBetween(initial, null);
    expect(before < initial).toBe(true);
    expect(initial < after).toBe(true);

    const mid = generateKeyBetween('a0', 'a1');
    expect('a0' < mid).toBe(true);
    expect(mid < 'a1').toBe(true);
    assertStrictLexOrder([before, 'a0', mid, 'a1']);
  });

  it('supports 150 consecutive midpoint insertions at the same spot without collision', () => {
    const lower = 'a0';
    let upper = 'a1';
    const inserted: string[] = [];

    for (let i = 0; i < 150; i += 1) {
      const next = generateKeyBetween(lower, upper);
      expect(lower < next).toBe(true);
      expect(next < upper).toBe(true);
      inserted.push(next);
      upper = next;
    }

    // Reverse chronological order of upper-shrinking insertions must be strictly increasing
    const ascending = [lower, ...inserted.slice().reverse(), 'a1'];
    assertStrictLexOrder(ascending);
  });

  it('supports repeated prepend and append across integer boundaries', () => {
    const prepends: string[] = [];
    let head = generateKeyBetween(null, null);
    prepends.push(head);
    for (let i = 0; i < 80; i += 1) {
      head = generateKeyBetween(null, head);
      prepends.push(head);
    }
    assertStrictLexOrder(prepends.slice().reverse());

    const appends: string[] = [];
    let tail = generateKeyBetween(null, null);
    appends.push(tail);
    for (let i = 0; i < 80; i += 1) {
      tail = generateKeyBetween(tail, null);
      appends.push(tail);
    }
    assertStrictLexOrder(appends);
  });

  it('generates N strictly ordered keys with generateNKeysBetween', () => {
    expect(generateNKeysBetween(null, null, 0)).toEqual([]);
    expect(generateNKeysBetween('a0', 'a1', 1)).toHaveLength(1);

    const middleBatch = generateNKeysBetween('a0', 'a1', 25);
    expect(middleBatch).toHaveLength(25);
    assertStrictLexOrder(['a0', ...middleBatch, 'a1']);

    const prependBatch = generateNKeysBetween(null, 'a0', 10);
    expect(prependBatch).toHaveLength(10);
    assertStrictLexOrder([...prependBatch, 'a0']);

    const appendBatch = generateNKeysBetween('a0', null, 10);
    expect(appendBatch).toHaveLength(10);
    assertStrictLexOrder(['a0', ...appendBatch]);
  });

  it('rejects inverted or invalid bounds', () => {
    expect(() => generateKeyBetween('a1', 'a0')).toThrow();
    expect(() => generateKeyBetween('a0', 'a0')).toThrow();
    expect(() => generateKeyBetween('', 'a0')).toThrow();
    expect(() => generateKeyBetween('a-0', 'a1')).toThrow();
    expect(() => generateNKeysBetween('a0', 'a1', -1)).toThrow();
  });
});
