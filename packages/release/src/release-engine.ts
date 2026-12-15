import {
  ActorContextSchema,
  SemverBumpSchema,
  errors,
  type ActorContext,
  type Card,
  type EventRecord,
  type Receipt,
  type Release,
  type ReleaseBump,
  type SemverBump,
  type Store,
} from '@bureauhaus/core';
import {
  compareAscii,
  generateReceiptChangelog,
  selectAuthoritativeReceipt,
} from './changelog.js';

const SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  build: string | null;
}

export interface BumpSemverOptions {
  preOneZero?: boolean | undefined;
  allowMajorOneZero?: boolean | undefined;
  preserveDev?: boolean | undefined;
}

export interface ProposeSemverReleaseInput {
  targetRelease: string;
  currentVersion: string;
  theme?: string | undefined;
  releaseId?: string | undefined;
  preOneZero?: boolean | undefined;
  allowMajorOneZero?: boolean | undefined;
  preserveDev?: boolean | undefined;
  idempotencyKey?: string | undefined;
}

export interface ReleaseProposalRationale {
  totalCards: number;
  breakingCount: number;
  featureCount: number;
  fixCount: number;
  noneCount: number;
  unverifiedCount: number;
  preOneZeroApplied: boolean;
  requiresMajorConfirmation: boolean;
}

export interface ProposeSemverReleaseResult {
  release: Release;
  event: EventRecord;
  proposedBump: ReleaseBump;
  nextVersion: string;
  rationale: ReleaseProposalRationale;
  changelogMd: string;
  cards: Card[];
}

export interface ConfirmAndShipOptions {
  tagName?: string | undefined;
  confirmedAt?: string | undefined;
  idempotencyKey?: string | undefined;
}

export interface ConfirmAndShipResult {
  release: Release;
  event: EventRecord;
}

/**
 * Parse a SemVer 2.0.0 version string (with optional leading 'v') into numeric components.
 */
export function parseSemver(version: string): ParsedSemver {
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) {
    throw errors.validation(`Invalid SemVer version: '${version}'`, { version });
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ?? null;
  const build = match[5] ?? null;
  return { major, minor, patch, prerelease, build };
}

/**
 * Format a ParsedSemver back to canonical string form (without leading 'v' or build metadata).
 */
export function formatSemver(parsed: Pick<ParsedSemver, 'major' | 'minor' | 'patch' | 'prerelease'>): string {
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease ? `${base}-${parsed.prerelease}` : base;
}

/**
 * Compare two SemVer strings in ascending precedence order.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) {
    return pa.major - pb.major;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor - pb.minor;
  }
  if (pa.patch !== pb.patch) {
    return pa.patch - pb.patch;
  }
  if (pa.prerelease === pb.prerelease) {
    return 0;
  }
  if (pa.prerelease === null) {
    return 1;
  }
  if (pb.prerelease === null) {
    return -1;
  }
  return compareAscii(pa.prerelease, pb.prerelease);
}

/**
 * Apply Smart SemVer 2.0.0 bump rules.
 * Under 0.x policy (major === 0), major intents bump minor unless allowMajorOneZero is true
 * or preOneZero is explicitly false. Strips '-dev' by default unless preserveDev is true.
 */
export function bumpSemver(
  currentVersion: string,
  bump: SemverBump | ReleaseBump,
  options: BumpSemverOptions = {},
): string {
  const parsedBump = SemverBumpSchema.safeParse(bump);
  if (!parsedBump.success) {
    throw errors.validation(`Invalid SemVer bump intent: '${String(bump)}'`, {
      bump,
    });
  }

  const parsed = parseSemver(currentVersion);
  let { major, minor, patch } = parsed;

  const usePreOneZero =
    major === 0 &&
    (options.allowMajorOneZero === true
      ? false
      : (options.preOneZero ?? true));

  switch (parsedBump.data) {
    case 'major':
      if (usePreOneZero) {
        minor += 1;
        patch = 0;
      } else {
        major += 1;
        minor = 0;
        patch = 0;
      }
      break;
    case 'minor':
      minor += 1;
      patch = 0;
      break;
    case 'patch':
      patch += 1;
      break;
    case 'none':
      break;
  }

  const prerelease =
    options.preserveDev === true && parsed.prerelease === 'dev' ? 'dev' : null;
  return formatSemver({ major, minor, patch, prerelease });
}

function validateActorContext(actor: ActorContext): ActorContext {
  const parsed = ActorContextSchema.safeParse(actor);
  if (!parsed.success) {
    throw errors.validation('Invalid actor context', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

function groupReceiptsByCardId(
  cards: ReadonlyArray<Card>,
  receipts: ReadonlyArray<Receipt>,
): Map<string, Receipt[]> {
  const cardIdSet = new Set(cards.map((card) => card.id));
  const grouped = new Map<string, Receipt[]>();
  for (const receipt of receipts) {
    if (!cardIdSet.has(receipt.card_id)) {
      continue;
    }
    const existing = grouped.get(receipt.card_id);
    if (existing) {
      existing.push(receipt);
    } else {
      grouped.set(receipt.card_id, [receipt]);
    }
  }
  return grouped;
}

/**
 * Aggregate cards tagged for a target release, compute a Smart SemVer proposal
 * and receipt-grounded changelog, and persist the Release in 'proposed' status.
 */
export async function proposeSemverRelease(
  store: Store,
  input: ProposeSemverReleaseInput,
  actor: ActorContext,
): Promise<ProposeSemverReleaseResult> {
  const validActor = validateActorContext(actor);
  const targetRelease = input.targetRelease.trim();
  if (targetRelease.length === 0) {
    throw errors.validation('targetRelease must be a non-empty string', {
      targetRelease: input.targetRelease,
    });
  }

  const parsedCurrent = parseSemver(input.currentVersion);
  const rawCards = await store.listCards({ target_release: targetRelease });
  const cards = [...rawCards].sort((a, b) => compareAscii(a.id, b.id));

  const allReceipts = await store.listReceipts();
  const receiptsByCardId = groupReceiptsByCardId(cards, allReceipts);

  let breakingCount = 0;
  let featureCount = 0;
  let fixCount = 0;
  let noneCount = 0;
  let unverifiedCount = 0;

  for (const card of cards) {
    switch (card.semver_bump) {
      case 'major':
        breakingCount += 1;
        break;
      case 'minor':
        featureCount += 1;
        break;
      case 'patch':
        fixCount += 1;
        break;
      case 'none':
        noneCount += 1;
        break;
    }

    const authoritative = selectAuthoritativeReceipt(
      receiptsByCardId.get(card.id),
    );
    const isVerifiedMode = (() => {
      if (!authoritative) {
        return false;
      }
      switch (authoritative.verification_mode) {
        case 'verified':
        case 'verified_remote':
          return true;
        case 'client_attested':
        case 'agent_asserted':
          return false;
      }
    })();
    if (!isVerifiedMode) {
      unverifiedCount += 1;
    }
  }

  const proposedBump: ReleaseBump =
    breakingCount > 0 ? 'major' : featureCount > 0 ? 'minor' : 'patch';

  const preOneZeroApplied =
    parsedCurrent.major === 0 &&
    proposedBump === 'major' &&
    input.allowMajorOneZero !== true &&
    (input.preOneZero ?? true);

  const requiresMajorConfirmation =
    parsedCurrent.major === 0 &&
    breakingCount > 0 &&
    input.allowMajorOneZero !== true;

  const nextVersion = bumpSemver(input.currentVersion, proposedBump, {
    preOneZero: input.preOneZero,
    allowMajorOneZero: input.allowMajorOneZero,
    preserveDev: input.preserveDev,
  });

  const changelogMd = generateReceiptChangelog(
    nextVersion,
    cards,
    receiptsByCardId,
  );

  const existingById = input.releaseId
    ? await store.getRelease(input.releaseId)
    : null;
  const existingReleases = existingById ? [] : await store.listReleases();
  const existingByVersion =
    existingById ??
    existingReleases.find((release) => release.version === nextVersion) ??
    null;

  let persisted: { release: Release; event: EventRecord };
  if (existingByVersion) {
    if (existingByVersion.status === 'shipped') {
      throw errors.versionConflict(
        `Release '${existingByVersion.id}' for version '${nextVersion}' is already shipped`,
        {
          release_id: existingByVersion.id,
          version: nextVersion,
        },
      );
    }
    persisted = await store.updateRelease(
      {
        id: existingByVersion.id,
        version: nextVersion,
        bump: proposedBump,
        ...(input.theme !== undefined ? { theme: input.theme } : {}),
        status: 'proposed',
        changelog_md: changelogMd,
        ...(input.idempotencyKey !== undefined
          ? { idempotency_key: input.idempotencyKey }
          : {}),
      },
      validActor,
    );
  } else {
    persisted = await store.createRelease(
      {
        ...(input.releaseId !== undefined ? { id: input.releaseId } : {}),
        version: nextVersion,
        bump: proposedBump,
        theme: input.theme ?? '',
        status: 'proposed',
        changelog_md: changelogMd,
        ...(input.idempotencyKey !== undefined
          ? { idempotency_key: input.idempotencyKey }
          : {}),
      },
      validActor,
    );
  }

  return {
    release: persisted.release,
    event: persisted.event,
    proposedBump,
    nextVersion,
    rationale: {
      totalCards: cards.length,
      breakingCount,
      featureCount,
      fixCount,
      noneCount,
      unverifiedCount,
      preOneZeroApplied,
      requiresMajorConfirmation,
    },
    changelogMd,
    cards,
  };
}

/**
 * Confirm and ship a proposed/planned release.
 * Enforces a fail-closed human operator gate: only actor_type === 'user' is permitted.
 */
export async function confirmAndShipRelease(
  store: Store,
  releaseId: string,
  actor: ActorContext,
  options: ConfirmAndShipOptions = {},
): Promise<ConfirmAndShipResult> {
  const validActor = validateActorContext(actor);
  if (validActor.actor_type !== 'user') {
    throw errors.policyDenied(
      `Human operator gate: actor_type '${validActor.actor_type}' cannot confirm or ship releases`,
      {
        release_id: releaseId,
        actor_type: validActor.actor_type,
        actor_id: validActor.actor_id,
      },
    );
  }

  const trimmedId = releaseId.trim();
  if (trimmedId.length === 0) {
    throw errors.validation('releaseId must be a non-empty string', {
      releaseId,
    });
  }

  const existing = await store.getRelease(trimmedId);
  if (!existing) {
    throw errors.notFound(`Release not found: ${trimmedId}`, {
      release_id: trimmedId,
    });
  }

  if (existing.status === 'shipped' && options.idempotencyKey === undefined) {
    throw errors.versionConflict(
      `Release '${trimmedId}' (${existing.version}) is already shipped`,
      {
        release_id: trimmedId,
        version: existing.version,
      },
    );
  }

  const defaultTag = existing.version.startsWith('v')
    ? existing.version
    : `v${existing.version}`;
  const tagName = (options.tagName ?? defaultTag).trim();
  if (tagName.length === 0) {
    throw errors.validation('tagName must be a non-empty string', {
      tagName: options.tagName,
    });
  }

  const confirmedAt = options.confirmedAt ?? new Date().toISOString();

  return store.updateRelease(
    {
      id: trimmedId,
      status: 'shipped',
      confirmed_by: validActor.actor_id,
      confirmed_at: confirmedAt,
      tag_name: tagName,
      ...(options.idempotencyKey !== undefined
        ? { idempotency_key: options.idempotencyKey }
        : {}),
    },
    validActor,
  );
}
