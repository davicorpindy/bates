import { errors } from './errors.js';

/**
 * Canonical ASCII-ordered base-62 digit alphabet (`0-9A-Za-z`).
 */
export const BASE_62_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const BASE = BASE_62_DIGITS.length;
const INTEGER_ZERO = 'a0';
const SMALLEST_INTEGER = `A${'0'.repeat(26)}`;
const LARGEST_INTEGER = `z${'z'.repeat(26)}`;

const DIGIT_INDEX = new Map<string, number>();
for (let i = 0; i < BASE; i += 1) {
  DIGIT_INDEX.set(BASE_62_DIGITS[i]!, i);
}

function assertValidBase62(key: string): void {
  if (key.length === 0) {
    throw errors.validation('Fractional index key must be non-empty');
  }
  for (let i = 0; i < key.length; i += 1) {
    if (!DIGIT_INDEX.has(key[i]!)) {
      throw errors.validation(`Invalid base-62 character "${key[i]}" in key "${key}"`);
    }
  }
}

function getIntegerLength(head: string): number {
  if (head >= 'a' && head <= 'z') {
    return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  }
  if (head >= 'A' && head <= 'Z') {
    return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  }
  throw errors.validation(`Invalid order key head "${head}"`);
}

function isValidRocicorpKey(key: string): boolean {
  if (key.length === 0 || key === SMALLEST_INTEGER) {
    return false;
  }
  for (let i = 0; i < key.length; i += 1) {
    if (!DIGIT_INDEX.has(key[i]!)) {
      return false;
    }
  }
  const head = key[0]!;
  if (!((head >= 'a' && head <= 'z') || (head >= 'A' && head <= 'Z'))) {
    return false;
  }
  const intLen = getIntegerLength(head);
  if (key.length < intLen) {
    return false;
  }
  // Fractional suffix cannot end in '0' because `prefix < prefix + '0'` leaves no midpoint.
  if (key.length > intLen && key.endsWith('0')) {
    return false;
  }
  return true;
}

function getIntegerPart(key: string): string {
  const intLen = getIntegerLength(key[0]!);
  if (intLen > key.length) {
    throw errors.validation(`Invalid order key "${key}": truncated integer part`);
  }
  return key.slice(0, intLen);
}

function incrementInteger(x: string): string | null {
  const head = x[0]!;
  const digs = x.slice(1).split('');
  let carry = true;

  for (let i = digs.length - 1; carry && i >= 0; i -= 1) {
    const d = DIGIT_INDEX.get(digs[i]!)! + 1;
    if (d === BASE) {
      digs[i] = '0';
    } else {
      digs[i] = BASE_62_DIGITS[d]!;
      carry = false;
    }
  }

  if (!carry) {
    return head + digs.join('');
  }

  if (head === 'Z') {
    return INTEGER_ZERO;
  }
  if (head === 'z') {
    return null;
  }

  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);
  if (nextHead > 'a') {
    digs.push('0');
  } else {
    digs.pop();
  }
  return nextHead + digs.join('');
}

function decrementInteger(x: string): string | null {
  const head = x[0]!;
  const digs = x.slice(1).split('');
  let borrow = true;

  for (let i = digs.length - 1; borrow && i >= 0; i -= 1) {
    const d = DIGIT_INDEX.get(digs[i]!)! - 1;
    if (d === -1) {
      digs[i] = BASE_62_DIGITS[BASE - 1]!;
    } else {
      digs[i] = BASE_62_DIGITS[d]!;
      borrow = false;
    }
  }

  if (!borrow) {
    return head + digs.join('');
  }

  if (head === 'a') {
    return `Z${BASE_62_DIGITS[BASE - 1]!}`;
  }
  if (head === 'A') {
    return null;
  }

  const prevHead = String.fromCharCode(head.charCodeAt(0) - 1);
  if (prevHead < 'Z') {
    digs.push(BASE_62_DIGITS[BASE - 1]!);
  } else {
    digs.pop();
  }
  return prevHead + digs.join('');
}

/**
 * Computes a base-62 fractional string strictly between `a` and `b`
 * (`b === null` represents the upper bound 1.0).
 */
function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) {
    throw errors.validation(`Fractional midpoint requires a < b ("${a}" >= "${b}")`);
  }

  if (b !== null) {
    // Pad `a` conceptually with '0' on the right while characters match `b`.
    let n = 0;
    while (n < b.length && (a[n] ?? '0') === b[n]) {
      n += 1;
    }
    if (n > 0) {
      if (n >= b.length) {
        throw errors.validation(
          `No base-62 key exists strictly between "${a}" and "${b}"`,
        );
      }
      return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
    }
  }

  const digitA = a.length > 0 ? DIGIT_INDEX.get(a[0]!)! : 0;
  const digitB = b !== null && b.length > 0 ? DIGIT_INDEX.get(b[0]!)! : BASE;

  if (digitB - digitA > 1) {
    const mid = Math.round(0.5 * (digitA + digitB));
    return BASE_62_DIGITS[mid]!;
  }

  // `digitB - digitA === 1`, or `digitB === digitA === 0`? (impossible since a < b and leading match stripped)
  if (b !== null && b.length > 1) {
    // Wait: if digitB - digitA === 1 (e.g. a='0V', b='10'), a[0] < b[0],
    // so `digits[digitA] + midpoint(a.slice(1), null)` is strictly between `a` and `b`.
    return BASE_62_DIGITS[digitA]! + midpoint(a.slice(1), null);
  }

  return BASE_62_DIGITS[digitA]! + midpoint(a.slice(1), null);
}

/**
 * Generates a base-62 lexicographically sortable key strictly between `a` and `b`.
 * Either or both bounds may be `null`/`undefined` to generate an initial, prepended,
 * or appended key.
 */
export function generateKeyBetween(
  a: string | null | undefined,
  b: string | null | undefined,
): string {
  const lower = a ?? null;
  const upper = b ?? null;

  if (lower !== null) {
    assertValidBase62(lower);
  }
  if (upper !== null) {
    assertValidBase62(upper);
  }
  if (lower !== null && upper !== null && lower >= upper) {
    throw errors.validation(
      `Invalid key bounds: lower "${lower}" must be strictly less than upper "${upper}"`,
    );
  }

  if (lower === null && upper === null) {
    return INTEGER_ZERO;
  }

  const lowerValidRocicorp = lower === null || isValidRocicorpKey(lower);
  const upperValidRocicorp = upper === null || isValidRocicorpKey(upper);

  if (lowerValidRocicorp && upperValidRocicorp) {
    if (lower === null && upper !== null) {
      const ib = getIntegerPart(upper);
      const fb = upper.slice(ib.length);
      if (ib === SMALLEST_INTEGER) {
        return ib + midpoint('', fb);
      }
      if (ib < upper) {
        return ib;
      }
      const prev = decrementInteger(ib);
      if (prev === null || prev === SMALLEST_INTEGER) {
        return SMALLEST_INTEGER + midpoint('', fb);
      }
      return prev;
    }

    if (lower !== null && upper === null) {
      const ia = getIntegerPart(lower);
      const fa = lower.slice(ia.length);
      if (ia === LARGEST_INTEGER) {
        return ia + midpoint(fa, null);
      }
      const next = incrementInteger(ia);
      if (next === null) {
        return ia + midpoint(fa, null);
      }
      return next;
    }

    if (lower !== null && upper !== null) {
      const ia = getIntegerPart(lower);
      const fa = lower.slice(ia.length);
      const ib = getIntegerPart(upper);
      const fb = upper.slice(ib.length);

      if (ia === ib) {
        return ia + midpoint(fa, fb);
      }

      // Prefix-free integer parts guarantee `ia + nonEmptySuffix < ib`.
      return ia + midpoint(fa, null);
    }
  }

  // Fallback for caller-supplied base-62 strings outside Rocicorp integer-head format.
  if (lower === null && upper !== null) {
    if (upper === '0') {
      throw errors.validation('No non-empty base-62 key exists strictly less than "0"');
    }
    const candidate = midpoint('', upper);
    if (candidate >= upper) {
      throw errors.validation(
        `No non-empty base-62 key exists strictly less than "${upper}"`,
      );
    }
    return candidate;
  }

  return midpoint(lower ?? '', upper);
}

/**
 * Generates `n` strictly increasing base-62 keys between `a` and `b`.
 */
export function generateNKeysBetween(
  a: string | null | undefined,
  b: string | null | undefined,
  n: number,
): string[] {
  if (!Number.isInteger(n) || n < 0) {
    throw errors.validation(`n must be a non-negative integer, got ${String(n)}`);
  }
  if (n === 0) {
    return [];
  }
  if (n === 1) {
    return [generateKeyBetween(a, b)];
  }

  if (b === null || b === undefined) {
    const keys: string[] = [];
    let current = a ?? null;
    for (let i = 0; i < n; i += 1) {
      current = generateKeyBetween(current, null);
      keys.push(current);
    }
    return keys;
  }

  if (a === null || a === undefined) {
    const keys: string[] = [];
    let current = b;
    for (let i = 0; i < n; i += 1) {
      current = generateKeyBetween(null, current);
      keys.push(current);
    }
    keys.reverse();
    return keys;
  }

  const mid = Math.floor(n / 2);
  const pivot = generateKeyBetween(a, b);
  return [
    ...generateNKeysBetween(a, pivot, mid),
    pivot,
    ...generateNKeysBetween(pivot, b, n - mid - 1),
  ];
}
