import { createHmac, timingSafeEqual } from 'node:crypto';
import { errors } from './errors.js';
import { ReceiptAttestationSchema } from './schemas.js';
import type { ReceiptAttestation } from './types.js';

export const DEFAULT_ATTESTATION_MAX_SKEW_MS = 15 * 60 * 1000;

export type ClientAttestationPayload = Omit<ReceiptAttestation, 'signature' | 'mode'> & {
  mode?: 'client_attested' | undefined;
};

export interface VerifyClientAttestationOptions {
  now?: (() => Date) | Date | number | undefined;
  maxSkewMs?: number | undefined;
}

export type VerifyClientAttestationResult =
  | {
      valid: true;
      attestation: ReceiptAttestation;
    }
  | {
      valid: false;
      reason:
        | 'missing_secret'
        | 'invalid_schema'
        | 'invalid_timestamp'
        | 'timestamp_skew_exceeded'
        | 'signature_mismatch';
      error: string;
    };

function normalizeCanonicalValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCanonicalValue(item));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = normalizeCanonicalValue(entry);
    }
  }
  return sorted;
}

/**
 * Deterministically serialize any JSON-compatible value with lexicographically sorted keys.
 */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(normalizeCanonicalValue(value));
}

function buildUnsignedPayload(payload: ClientAttestationPayload): Omit<ReceiptAttestation, 'signature'> {
  return {
    mode: 'client_attested',
    branch: payload.branch,
    commit_shas: [...payload.commit_shas],
    diffstat: payload.diffstat,
    verified_at: payload.verified_at,
    nonce: payload.nonce,
    ...(payload.signer_id !== undefined ? { signer_id: payload.signer_id } : {}),
    ...(payload.repo_fingerprint !== undefined
      ? { repo_fingerprint: payload.repo_fingerprint }
      : {}),
    ...(payload.worktree_hint !== undefined
      ? { worktree_hint: payload.worktree_hint }
      : {}),
  };
}

function computeAttestationHmacHex(
  payload: Omit<ReceiptAttestation, 'signature'>,
  secret: string,
): string {
  const canonical = canonicalJsonStringify(payload);
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

function resolveNowMs(nowOption: VerifyClientAttestationOptions['now']): number {
  if (typeof nowOption === 'function') {
    return nowOption().getTime();
  }
  if (nowOption instanceof Date) {
    return nowOption.getTime();
  }
  if (typeof nowOption === 'number') {
    return nowOption;
  }
  return Date.now();
}

/**
 * Sign a client-attested receipt payload with HMAC-SHA256 over canonical JSON.
 */
export function signClientAttestation(
  payload: ClientAttestationPayload,
  secret: string,
): ReceiptAttestation {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw errors.validation('Attestation signing secret must be a non-empty string');
  }

  const unsigned = buildUnsignedPayload(payload);
  const signature = computeAttestationHmacHex(unsigned, secret);
  const signed: ReceiptAttestation = {
    ...unsigned,
    signature,
  };

  const parsed = ReceiptAttestationSchema.safeParse(signed);
  if (!parsed.success) {
    throw errors.validation('Invalid client attestation payload', {
      issues: parsed.error.issues,
    });
  }

  return parsed.data;
}

/**
 * Verify a client-attested receipt signature and timestamp skew window (fail-closed).
 */
export function verifyClientAttestation(
  attestation: unknown,
  secret: string | undefined,
  options?: VerifyClientAttestationOptions,
): VerifyClientAttestationResult {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    return {
      valid: false,
      reason: 'missing_secret',
      error: 'Client attestation secret is not configured',
    };
  }

  const parsed = ReceiptAttestationSchema.safeParse(attestation);
  if (!parsed.success) {
    return {
      valid: false,
      reason: 'invalid_schema',
      error: 'Malformed client attestation payload',
    };
  }

  const data = parsed.data;
  const verifiedMs = Date.parse(data.verified_at);
  if (!Number.isFinite(verifiedMs)) {
    return {
      valid: false,
      reason: 'invalid_timestamp',
      error: 'Attestation verified_at timestamp is invalid',
    };
  }

  const nowMs = resolveNowMs(options?.now);
  const maxSkewMs = options?.maxSkewMs ?? DEFAULT_ATTESTATION_MAX_SKEW_MS;
  if (!Number.isFinite(nowMs) || !Number.isFinite(maxSkewMs) || maxSkewMs < 0) {
    return {
      valid: false,
      reason: 'invalid_timestamp',
      error: 'Invalid verification clock or skew window',
    };
  }

  const skewMs = Math.abs(nowMs - verifiedMs);
  if (skewMs > maxSkewMs) {
    return {
      valid: false,
      reason: 'timestamp_skew_exceeded',
      error: `Attestation timestamp skew (${skewMs} ms) exceeds maximum allowed (${maxSkewMs} ms)`,
    };
  }

  const expectedHex = computeAttestationHmacHex(buildUnsignedPayload(data), secret);
  const actualHex = data.signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(actualHex)) {
    return {
      valid: false,
      reason: 'signature_mismatch',
      error: 'Client attestation signature format is invalid',
    };
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      valid: false,
      reason: 'signature_mismatch',
      error: 'Client attestation HMAC signature verification failed',
    };
  }

  return {
    valid: true,
    attestation: data,
  };
}
