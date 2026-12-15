import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATTESTATION_MAX_SKEW_MS,
  canonicalJsonStringify,
  signClientAttestation,
  verifyClientAttestation,
} from './receipt-attestation.js';

const SECRET = 'test-attestation-secret-32-bytes-minimum';
const NOW = new Date('2026-12-15T12:00:00.000Z');

function makePayload() {
  return {
    mode: 'client_attested' as const,
    branch: 'feat/t_087-trust-tiers',
    commit_shas: ['0123456789abcdef0123456789abcdef01234567'],
    diffstat: '3 files changed, 42 insertions(+)',
    verified_at: NOW.toISOString(),
    nonce: 'nonce-abc-123',
    signer_id: 'laptop-agent-1',
    repo_fingerprint: 'sha256:repo123',
    worktree_hint: '/Users/dev/bureauhaus/.worktrees/t_087',
  };
}

describe('@bureauhaus/core receipt-attestation', () => {
  it('canonicalJsonStringify orders nested object keys deterministically while preserving array order', () => {
    const a = canonicalJsonStringify({
      z: 1,
      a: { d: true, b: [3, 1, 2], c: undefined },
      m: 'hi',
    });
    const b = canonicalJsonStringify({
      m: 'hi',
      a: { b: [3, 1, 2], d: true },
      z: 1,
    });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"b":[3,1,2],"d":true},"m":"hi","z":1}');
  });

  it('signs and verifies a valid client attestation within the skew window', () => {
    const signed = signClientAttestation(makePayload(), SECRET);
    expect(signed.mode).toBe('client_attested');
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);

    const verified = verifyClientAttestation(signed, SECRET, {
      now: () => new Date(NOW.getTime() + 60_000),
    });
    expect(verified).toEqual({
      valid: true,
      attestation: signed,
    });
  });

  it('rejects tampered commit_shas, branch, diffstat, verified_at, nonce, or signer_id', () => {
    const signed = signClientAttestation(makePayload(), SECRET);

    const tamperCases = [
      { ...signed, commit_shas: ['deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'] },
      { ...signed, branch: 'feat/hijacked' },
      { ...signed, diffstat: '999 files changed' },
      {
        ...signed,
        verified_at: new Date(NOW.getTime() + 1000).toISOString(),
      },
      { ...signed, nonce: 'nonce-replayed' },
      { ...signed, signer_id: 'attacker' },
    ];

    for (const tampered of tamperCases) {
      const res = verifyClientAttestation(tampered, SECRET, { now: NOW });
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(res.reason).toBe('signature_mismatch');
      }
    }
  });

  it('rejects wrong secret and unset secret fail-closed', () => {
    const signed = signClientAttestation(makePayload(), SECRET);

    const wrongSecret = verifyClientAttestation(signed, 'wrong-secret', { now: NOW });
    expect(wrongSecret.valid).toBe(false);
    if (!wrongSecret.valid) {
      expect(wrongSecret.reason).toBe('signature_mismatch');
    }

    const unsetSecret = verifyClientAttestation(signed, undefined, { now: NOW });
    expect(unsetSecret.valid).toBe(false);
    if (!unsetSecret.valid) {
      expect(unsetSecret.reason).toBe('missing_secret');
    }

    const blankSecret = verifyClientAttestation(signed, '   ', { now: NOW });
    expect(blankSecret.valid).toBe(false);
    if (!blankSecret.valid) {
      expect(blankSecret.reason).toBe('missing_secret');
    }
  });

  it('rejects stale and far-future timestamps outside the skew window', () => {
    const signed = signClientAttestation(makePayload(), SECRET);

    const justInside = verifyClientAttestation(signed, SECRET, {
      now: NOW.getTime() + DEFAULT_ATTESTATION_MAX_SKEW_MS,
    });
    expect(justInside.valid).toBe(true);

    const stale = verifyClientAttestation(signed, SECRET, {
      now: NOW.getTime() + DEFAULT_ATTESTATION_MAX_SKEW_MS + 1,
    });
    expect(stale.valid).toBe(false);
    if (!stale.valid) {
      expect(stale.reason).toBe('timestamp_skew_exceeded');
    }

    const future = verifyClientAttestation(signed, SECRET, {
      now: NOW.getTime() - DEFAULT_ATTESTATION_MAX_SKEW_MS - 1,
    });
    expect(future.valid).toBe(false);
    if (!future.valid) {
      expect(future.reason).toBe('timestamp_skew_exceeded');
    }

    const customSkewRejected = verifyClientAttestation(signed, SECRET, {
      now: NOW.getTime() + 5000,
      maxSkewMs: 1000,
    });
    expect(customSkewRejected.valid).toBe(false);
    if (!customSkewRejected.valid) {
      expect(customSkewRejected.reason).toBe('timestamp_skew_exceeded');
    }
  });
});
