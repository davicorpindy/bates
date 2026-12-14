import type { Decision, DecisionScope } from '@bureauhaus/core';

export interface DecisionProposalInput {
  id?: string | undefined;
  title: string;
  rationale: string;
  scope: DecisionScope;
  scope_target?: string | null | undefined;
  rule_kind: string;
  rule_key: string;
  rule_value: string;
}

export interface ConflictDetectionResult {
  hasConflict: boolean;
  conflictsWith: Decision | null;
  reason: string | null;
  duplicateOf: Decision | null;
}

type Polarity = 'positive' | 'negative' | 'neutral';

const POSITIVE_KINDS = new Set([
  'allow',
  'permit',
  'require',
  'enable',
  'enforce',
  'include',
  'must',
]);

const NEGATIVE_KINDS = new Set([
  'deny',
  'forbid',
  'disallow',
  'disable',
  'exclude',
  'skip',
  'prohibit',
  'ban',
  'block',
]);

const GENERIC_OR_BOOLEAN_VALUES = new Set([
  '',
  'true',
  'false',
  'yes',
  'no',
  '1',
  '0',
  'all',
  '*',
  'any',
  'always',
  'never',
  'required',
  'forbidden',
  'allowed',
  'denied',
  'enabled',
  'disabled',
]);

/**
 * Normalize scope target so null, undefined, and padded strings compare uniformly.
 */
export function normalizeScopeTarget(
  scope: DecisionScope,
  scopeTarget: string | null | undefined,
): string {
  if (scopeTarget === null || scopeTarget === undefined) {
    return '';
  }
  const trimmed = scopeTarget.trim().toLowerCase();
  if (scope === 'global' && trimmed === 'global') {
    return '';
  }
  return trimmed;
}

/**
 * Normalize rule_key across case, whitespace, underscore, and hyphen variants.
 */
export function normalizeRuleKey(ruleKey: string): string {
  return ruleKey.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): Set<string> {
  const normalized = normalizeText(value);
  if (!normalized) {
    return new Set();
  }
  return new Set(normalized.split(' ').filter((token) => token.length > 0));
}

function getPolarity(ruleKind: string): Polarity {
  const normalized = ruleKind.trim().toLowerCase();
  if (POSITIVE_KINDS.has(normalized)) {
    return 'positive';
  }
  if (NEGATIVE_KINDS.has(normalized)) {
    return 'negative';
  }
  return 'neutral';
}

function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) {
    return 1;
  }
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }
  return (2 * intersection) / (a.size + b.size);
}

function checkContradiction(
  proposal: DecisionProposalInput,
  existing: Decision,
): string | null {
  const proposalKey = normalizeRuleKey(proposal.rule_key);
  const existingKey = normalizeRuleKey(existing.rule_key);
  if (proposalKey !== existingKey) {
    return null;
  }

  const proposalKind = proposal.rule_kind.trim().toLowerCase();
  const existingKind = existing.rule_kind.trim().toLowerCase();
  const proposalVal = proposal.rule_value.trim().toLowerCase();
  const existingVal = existing.rule_value.trim().toLowerCase();

  const proposalPolarity = getPolarity(proposalKind);
  const existingPolarity = getPolarity(existingKind);

  const isOppositePolarity =
    (proposalPolarity === 'positive' && existingPolarity === 'negative') ||
    (proposalPolarity === 'negative' && existingPolarity === 'positive');

  if (isOppositePolarity) {
    const isAllowDenyListPair =
      (proposalKind === 'allow' || proposalKind === 'permit') &&
      (existingKind === 'deny' || existingKind === 'disallow');
    const isDenyAllowListPair =
      (proposalKind === 'deny' || proposalKind === 'disallow') &&
      (existingKind === 'allow' || existingKind === 'permit');

    if (
      (isAllowDenyListPair || isDenyAllowListPair) &&
      proposalVal !== existingVal &&
      !GENERIC_OR_BOOLEAN_VALUES.has(proposalVal) &&
      !GENERIC_OR_BOOLEAN_VALUES.has(existingVal)
    ) {
      return null;
    }

    return `Contradicts active decision '${existing.id}' (${existing.rule_kind} ${existing.rule_key}=${existing.rule_value} vs ${proposal.rule_kind} ${proposal.rule_key}=${proposal.rule_value})`;
  }

  if (proposalVal !== existingVal) {
    return `Conflicting rule_value for '${existing.rule_key}' against active decision '${existing.id}' ('${existing.rule_value}' vs '${proposal.rule_value}')`;
  }

  return null;
}

function checkDuplicate(
  proposal: DecisionProposalInput,
  existing: Decision,
): string | null {
  const sameNormalizedRule =
    proposal.rule_kind.trim().toLowerCase() === existing.rule_kind.trim().toLowerCase() &&
    normalizeRuleKey(proposal.rule_key) === normalizeRuleKey(existing.rule_key) &&
    proposal.rule_value.trim().toLowerCase() === existing.rule_value.trim().toLowerCase();

  if (sameNormalizedRule) {
    return `Duplicate rule matching active decision '${existing.id}' (${existing.rule_kind} ${existing.rule_key}=${existing.rule_value})`;
  }

  const proposalTitleNorm = normalizeText(proposal.title);
  const existingTitleNorm = normalizeText(existing.title);
  const proposalTokens = tokenize(`${proposal.title} ${proposal.rationale}`);
  const existingTokens = tokenize(`${existing.title} ${existing.rationale}`);

  const titleDice = diceSimilarity(tokenize(proposal.title), tokenize(existing.title));
  const combinedDice = diceSimilarity(proposalTokens, existingTokens);

  const exactTitleMatch =
    proposalTitleNorm.length > 0 && proposalTitleNorm === existingTitleNorm;

  if (
    (exactTitleMatch && combinedDice >= 0.5) ||
    (combinedDice >= 0.8 && Math.min(proposalTokens.size, existingTokens.size) >= 3) ||
    (titleDice >= 0.85 && combinedDice >= 0.72)
  ) {
    return `High-similarity duplicate of active decision '${existing.id}' ('${existing.title}')`;
  }

  return null;
}

/**
 * Detect same-scope contradictions on rule_key and high-similarity duplicates
 * against active Decision records.
 */
export function detectDecisionConflicts(
  proposal: DecisionProposalInput,
  activeDecisions: ReadonlyArray<Decision>,
): ConflictDetectionResult {
  const proposalTarget = normalizeScopeTarget(proposal.scope, proposal.scope_target);

  const sameScopeActive = activeDecisions.filter(
    (decision) =>
      decision.status === 'active' &&
      (proposal.id === undefined || decision.id !== proposal.id) &&
      decision.scope === proposal.scope &&
      normalizeScopeTarget(decision.scope, decision.scope_target) === proposalTarget,
  );

  for (const active of sameScopeActive) {
    const contradictionReason = checkContradiction(proposal, active);
    if (contradictionReason !== null) {
      return {
        hasConflict: true,
        conflictsWith: active,
        reason: contradictionReason,
        duplicateOf: null,
      };
    }
  }

  for (const active of sameScopeActive) {
    const duplicateReason = checkDuplicate(proposal, active);
    if (duplicateReason !== null) {
      return {
        hasConflict: false,
        conflictsWith: null,
        reason: duplicateReason,
        duplicateOf: active,
      };
    }
  }

  return {
    hasConflict: false,
    conflictsWith: null,
    reason: null,
    duplicateOf: null,
  };
}
