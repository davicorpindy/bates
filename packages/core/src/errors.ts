export const ERROR_CODES = [
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'ALREADY_CLAIMED',
  'LEASE_EXPIRED',
  'LEASE_SUPERSEDED',
  'WIP_LIMIT_EXCEEDED',
  'DAG_CYCLE',
  'RECEIPT_REQUIRED',
  'RECEIPT_INVALID',
  'POLICY_DENIED',
  'POLICY_VIOLATION',
  'DECISION_APPROVAL_REQUIRED',
  'DEAD_LETTERED',
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN_ORIGIN',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_STATUS_CODES: Readonly<Record<ErrorCode, number>> = {
  NOT_FOUND: 404,
  VERSION_CONFLICT: 412,
  ALREADY_CLAIMED: 409,
  LEASE_EXPIRED: 409,
  LEASE_SUPERSEDED: 409,
  WIP_LIMIT_EXCEEDED: 409,
  DAG_CYCLE: 422,
  RECEIPT_REQUIRED: 422,
  RECEIPT_INVALID: 422,
  POLICY_DENIED: 403,
  POLICY_VIOLATION: 403,
  DECISION_APPROVAL_REQUIRED: 412,
  DEAD_LETTERED: 409,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN_ORIGIN: 403,
};

export interface BatesErrorOptions {
  statusCode?: number | undefined;
  details?: Record<string, unknown> | undefined;
  cause?: unknown;
}

export interface SerializedBatesError {
  error: {
    code: ErrorCode;
    message: string;
    statusCode: number;
    details?: Record<string, unknown> | undefined;
  };
}

/**
 * Typed domain and transport error used across all Bates packages.
 */
export class BatesError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, options?: BatesErrorOptions) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'BatesError';
    this.code = code;
    this.statusCode = options?.statusCode ?? ERROR_STATUS_CODES[code];
    this.details = options?.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): SerializedBatesError {
    return {
      error: {
        code: this.code,
        message: this.message,
        statusCode: this.statusCode,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

/**
 * Type guard checking whether an unknown value is a BatesError.
 */
export function isBatesError(value: unknown): value is BatesError {
  if (value instanceof BatesError) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as {
    name?: unknown;
    code?: unknown;
    statusCode?: unknown;
    message?: unknown;
  };
  return (
    candidate.name === 'BatesError' &&
    typeof candidate.code === 'string' &&
    ERROR_CODE_SET.has(candidate.code) &&
    typeof candidate.statusCode === 'number' &&
    typeof candidate.message === 'string'
  );
}

/**
 * Construct a BatesError for the given ErrorCode.
 */
export function createBatesError(
  code: ErrorCode,
  message: string,
  options?: BatesErrorOptions,
): BatesError {
  return new BatesError(code, message, options);
}

export function notFoundError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('NOT_FOUND', message, { details });
}

export function versionConflictError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('VERSION_CONFLICT', message, { details });
}

export function alreadyClaimedError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('ALREADY_CLAIMED', message, { details });
}

export function leaseExpiredError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('LEASE_EXPIRED', message, { details });
}

export function leaseSupersededError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('LEASE_SUPERSEDED', message, { details });
}

export function wipLimitExceededError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('WIP_LIMIT_EXCEEDED', message, { details });
}

export function dagCycleError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('DAG_CYCLE', message, { details });
}

export function receiptRequiredError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('RECEIPT_REQUIRED', message, { details });
}

export function receiptInvalidError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('RECEIPT_INVALID', message, { details });
}

export function policyDeniedError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('POLICY_DENIED', message, { details });
}

export function policyViolationError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('POLICY_VIOLATION', message, { details });
}

export function decisionApprovalRequiredError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('DECISION_APPROVAL_REQUIRED', message, { details });
}

export function deadLetteredError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('DEAD_LETTERED', message, { details });
}

export function validationError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('VALIDATION_ERROR', message, { details });
}

export function unauthorizedError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('UNAUTHORIZED', message, { details });
}

export function forbiddenOriginError(
  message: string,
  details?: Record<string, unknown> | undefined,
): BatesError {
  return new BatesError('FORBIDDEN_ORIGIN', message, { details });
}

export const errors = {
  create: createBatesError,
  notFound: notFoundError,
  versionConflict: versionConflictError,
  alreadyClaimed: alreadyClaimedError,
  leaseExpired: leaseExpiredError,
  leaseSuperseded: leaseSupersededError,
  wipLimitExceeded: wipLimitExceededError,
  dagCycle: dagCycleError,
  receiptRequired: receiptRequiredError,
  receiptInvalid: receiptInvalidError,
  policyDenied: policyDeniedError,
  policyViolation: policyViolationError,
  decisionApprovalRequired: decisionApprovalRequiredError,
  deadLettered: deadLetteredError,
  validation: validationError,
  unauthorized: unauthorizedError,
  forbiddenOrigin: forbiddenOriginError,
} as const;
