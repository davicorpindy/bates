import {
  ModelPolicySchema,
  errors,
  type AdmissionContext,
  type AdmissionDecision,
  type Card,
  type Decision,
  type DecisionScope,
  type ModelPolicy,
  type PendingDecisionSummary,
  type PolicyEvaluator,
} from '@bates/core';
import { normalizeRuleKey, normalizeScopeTarget } from './conflict-detector.js';

export interface DefaultPolicyEvaluatorOptions {
  defaultAgentWipLimit?: number | undefined;
}

export interface PolicyAdmissionContext extends AdmissionContext {
  pending_decisions?: ReadonlyArray<PendingDecisionSummary> | undefined;
  enforce_decision_gate?: boolean | undefined;
}

export interface PendingDecisionMatchOptions {
  department?: string | null | undefined;
}

const DEFAULT_AGENT_WIP_LIMIT = 1;

const SCOPE_RANK: Readonly<Record<DecisionScope, number>> = {
  global: 1,
  repo: 2,
  department: 3,
  model: 4,
};

const NEGATIVE_KINDS = new Set([
  'deny',
  'forbid',
  'disallow',
  'disable',
  'prohibit',
  'ban',
  'block',
]);

const POSITIVE_KINDS = new Set([
  'allow',
  'permit',
  'require',
  'enable',
  'enforce',
  'must',
]);

const FALSY_VALUES = new Set(['false', '0', 'no', 'off', 'disabled']);
const BOOLEAN_OR_WILDCARD_VALUES = new Set([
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
  'off',
  'on',
  'enabled',
  'disabled',
]);

const TARGET_KEY_PREFIXES = new Set([
  'model',
  'agent',
  'department',
  'repo',
  'card',
  'tag',
  'action',
  'actions',
]);

interface ResolvedRule {
  decision: Decision;
  subject: string;
  effectiveKind: string;
  normalizedValue: string;
  precedence: number;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Return unresolved ('proposed' or 'conflict') decisions whose scope blocks claiming
 * the target card (matching global, card.repo, or card.department).
 */
export function findBlockingPendingDecisions<T extends PendingDecisionSummary>(
  decisions: ReadonlyArray<T>,
  card: Pick<Card, 'repo' | 'department'>,
  options?: PendingDecisionMatchOptions,
): T[] {
  const effectiveDepartmentId =
    options?.department !== undefined ? options.department : card.department;
  const cardRepo =
    card.repo !== null && card.repo.trim() !== '' ? normalize(card.repo) : null;
  const cardDept =
    effectiveDepartmentId !== null && effectiveDepartmentId.trim() !== ''
      ? normalize(effectiveDepartmentId)
      : null;

  return decisions.filter((decision) => {
    if (decision.status !== 'proposed' && decision.status !== 'conflict') {
      return false;
    }

    const target = normalizeScopeTarget(decision.scope, decision.scope_target);

    switch (decision.scope) {
      case 'global':
        return true;
      case 'repo':
        return target === '' || (cardRepo !== null && cardRepo === target);
      case 'department':
        return target === '' || (cardDept !== null && cardDept === target);
      case 'model':
        return false;
    }
  });
}

function doesDecisionMatchContext(
  decision: Decision,
  ctx: AdmissionContext,
  effectiveDepartmentId: string | null,
): boolean {
  if (decision.status !== 'active') {
    return false;
  }

  const target = normalizeScopeTarget(decision.scope, decision.scope_target);

  switch (decision.scope) {
    case 'global':
      return true;
    case 'repo':
      return (
        target === '' ||
        (ctx.card.repo !== null && normalize(ctx.card.repo) === target)
      );
    case 'department':
      return (
        target === '' ||
        (effectiveDepartmentId !== null &&
          normalize(effectiveDepartmentId) === target)
      );
    case 'model':
      return (
        target === '' ||
        (ctx.actor.agent_model !== undefined &&
          normalize(ctx.actor.agent_model) === target)
      );
  }
}

function parseRule(decision: Decision): ResolvedRule {
  const rawKind = normalize(decision.rule_kind);
  let normalizedKey = normalizeRuleKey(decision.rule_key);
  let effectiveKind = rawKind;

  if (normalizedKey.startsWith('deny:')) {
    normalizedKey = normalizedKey.slice('deny:'.length);
    effectiveKind = 'deny';
  } else if (normalizedKey.startsWith('forbid:')) {
    normalizedKey = normalizedKey.slice('forbid:'.length);
    effectiveKind = 'forbid';
  } else if (normalizedKey.startsWith('block:')) {
    normalizedKey = normalizedKey.slice('block:'.length);
    effectiveKind = 'block';
  } else if (normalizedKey.startsWith('allow:')) {
    normalizedKey = normalizedKey.slice('allow:'.length);
    effectiveKind = 'allow';
  }

  const normalizedValue = normalize(decision.rule_value);
  const subject =
    TARGET_KEY_PREFIXES.has(normalizedKey) &&
    !BOOLEAN_OR_WILDCARD_VALUES.has(normalizedValue)
      ? `${normalizedKey}:${normalizeRuleKey(normalizedValue)}`
      : normalizedKey;

  const targetBonus =
    normalizeScopeTarget(decision.scope, decision.scope_target) !== '' ? 0.5 : 0;

  return {
    decision,
    subject,
    effectiveKind,
    normalizedValue,
    precedence: SCOPE_RANK[decision.scope] + targetBonus,
  };
}

/**
 * Resolve matching active decisions in precedence order (model > department > repo > global),
 * keeping only the highest-precedence rule(s) per rule subject.
 */
function resolveEffectiveRules(
  ctx: AdmissionContext,
  effectiveDepartmentId: string | null,
): ResolvedRule[] {
  const matching = ctx.active_decisions
    .filter((d) => doesDecisionMatchContext(d, ctx, effectiveDepartmentId))
    .map(parseRule);

  const bySubject = new Map<string, ResolvedRule[]>();
  for (const rule of matching) {
    const existing = bySubject.get(rule.subject);
    if (!existing) {
      bySubject.set(rule.subject, [rule]);
      continue;
    }
    const currentMax = existing[0]?.precedence ?? 0;
    if (rule.precedence > currentMax) {
      bySubject.set(rule.subject, [rule]);
    } else if (rule.precedence === currentMax) {
      existing.push(rule);
    }
  }

  const resolved: ResolvedRule[] = [];
  for (const group of bySubject.values()) {
    resolved.push(...group);
  }
  resolved.sort((a, b) => b.precedence - a.precedence);
  return resolved;
}

function isDenyingRule(rule: ResolvedRule): boolean {
  return (
    NEGATIVE_KINDS.has(rule.effectiveKind) &&
    !FALSY_VALUES.has(rule.normalizedValue)
  );
}

function doesDenyRuleTargetContext(
  rule: ResolvedRule,
  ctx: AdmissionContext,
  effectiveDepartmentId: string | null,
): boolean {
  const actionKey = normalizeRuleKey(ctx.action);
  const { subject, normalizedValue, decision } = rule;

  if (
    subject === '*' ||
    subject === 'all' ||
    subject === 'any' ||
    subject === 'freeze' ||
    subject === 'lockdown'
  ) {
    return true;
  }

  if (subject === actionKey || subject === `action:${actionKey}` || subject === 'action:*' || subject === 'actions:*') {
    return true;
  }
  if (
    (subject === 'action' || subject === 'actions') &&
    (normalizedValue === '*' ||
      normalizedValue === 'all' ||
      normalizeRuleKey(normalizedValue) === actionKey)
  ) {
    return true;
  }

  if (
    decision.scope === 'model' &&
    decision.scope_target !== null &&
    (subject === 'model' || subject === 'execution' || subject === 'work')
  ) {
    return true;
  }

  const model = ctx.actor.agent_model ? normalize(ctx.actor.agent_model) : null;
  if (model !== null) {
    if (
      subject === `model:${normalizeRuleKey(model)}` ||
      (subject === 'model' && (normalizedValue === '*' || normalizedValue === model))
    ) {
      return true;
    }
  }

  const actorId = normalize(ctx.actor.actor_id);
  if (
    subject === `agent:${normalizeRuleKey(actorId)}` ||
    (subject === 'agent' && (normalizedValue === '*' || normalizedValue === actorId))
  ) {
    return true;
  }

  if (effectiveDepartmentId !== null) {
    const deptNorm = normalize(effectiveDepartmentId);
    if (
      subject === `department:${normalizeRuleKey(deptNorm)}` ||
      subject === `dept:${normalizeRuleKey(deptNorm)}` ||
      (subject === 'department' &&
        (normalizedValue === '*' || normalizedValue === deptNorm))
    ) {
      return true;
    }
  }

  if (ctx.card.repo !== null) {
    const repoNorm = normalize(ctx.card.repo);
    if (
      subject === `repo:${normalizeRuleKey(repoNorm)}` ||
      (subject === 'repo' && (normalizedValue === '*' || normalizedValue === repoNorm))
    ) {
      return true;
    }
  }

  const cardIdNorm = normalize(ctx.card.id);
  if (
    subject === `card:${normalizeRuleKey(cardIdNorm)}` ||
    (subject === 'card' && (normalizedValue === '*' || normalizedValue === cardIdNorm))
  ) {
    return true;
  }

  const cardTags = new Set(ctx.card.tags.map((t) => normalizeRuleKey(t)));
  if (subject.startsWith('tag:')) {
    const targetTag = subject.slice('tag:'.length);
    if (cardTags.has(targetTag)) {
      return true;
    }
  }
  if (subject === 'tag' && cardTags.has(normalizeRuleKey(normalizedValue))) {
    return true;
  }

  return false;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function parseAllowedModelsValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      return [];
    }
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseNonNegativeNumber(raw: string): number | null {
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return num;
}

function parseNonNegativeInt(raw: string): number | null {
  const num = Number(raw.trim());
  if (!Number.isInteger(num) || num < 0) {
    return null;
  }
  return num;
}

function readNumericField(
  obj: Record<string, unknown> | null,
  keys: ReadonlyArray<string>,
): number | null {
  if (!obj) {
    return null;
  }
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

/**
 * Policy-as-code admission evaluator enforcing scoped Decisions, WIP limits,
 * department model-routing / budget caps, and receipt requirements.
 */
export class DefaultPolicyEvaluator implements PolicyEvaluator {
  private readonly defaultAgentWipLimit: number;

  constructor(options: DefaultPolicyEvaluatorOptions = {}) {
    this.defaultAgentWipLimit =
      options.defaultAgentWipLimit ?? DEFAULT_AGENT_WIP_LIMIT;
  }

  async evaluate(ctx: PolicyAdmissionContext): Promise<AdmissionDecision> {
    const effectiveDepartmentId = ctx.department?.id ?? ctx.card.department;

    if (
      ctx.action === 'claim_task' &&
      ctx.enforce_decision_gate !== false &&
      ctx.pending_decisions &&
      ctx.pending_decisions.length > 0
    ) {
      const blockingPending = findBlockingPendingDecisions(
        ctx.pending_decisions,
        ctx.card,
        { department: effectiveDepartmentId },
      );
      if (blockingPending.length > 0) {
        throw errors.decisionApprovalRequired(
          `Cannot claim card '${ctx.card.id}' while ${blockingPending.length} matching decision(s) await approval`,
          {
            card_id: ctx.card.id,
            pending_decision_ids: blockingPending.map((d) => d.id),
            pending_decisions: blockingPending,
          },
        );
      }
    }

    const effectiveRules = resolveEffectiveRules(ctx, effectiveDepartmentId);

    const denialDecision = this.evaluateDenyRules(
      effectiveRules,
      ctx,
      effectiveDepartmentId,
    );
    if (denialDecision) {
      return denialDecision;
    }

    const modelPolicyResult = this.parseDepartmentModelPolicy(ctx);
    if ('denied' in modelPolicyResult) {
      return modelPolicyResult.denied;
    }
    const modelPolicy = modelPolicyResult.policy;

    const modelRoutingDecision = this.evaluateModelRouting(
      ctx,
      effectiveRules,
      modelPolicy,
    );
    if (modelRoutingDecision) {
      return modelRoutingDecision;
    }

    const budgetDecision = this.evaluateBudgetCap(ctx, effectiveRules);
    if (budgetDecision) {
      return budgetDecision;
    }

    if (ctx.action === 'claim_task') {
      const wipDecision = this.evaluateWipLimits(ctx, effectiveRules);
      if (wipDecision) {
        return wipDecision;
      }
    }

    const receiptDecision = this.evaluateReceiptRequirements(
      ctx,
      effectiveRules,
      modelPolicy,
    );
    if (receiptDecision) {
      return receiptDecision;
    }

    return {
      allowed: true,
      violated_decision_ids: [],
    };
  }

  private evaluateDenyRules(
    effectiveRules: ReadonlyArray<ResolvedRule>,
    ctx: AdmissionContext,
    effectiveDepartmentId: string | null,
  ): AdmissionDecision | null {
    const matchingDenials = effectiveRules.filter(
      (rule) =>
        isDenyingRule(rule) &&
        doesDenyRuleTargetContext(rule, ctx, effectiveDepartmentId),
    );
    if (matchingDenials.length === 0) {
      return null;
    }
    const primary = matchingDenials[0];
    return {
      allowed: false,
      code: 'POLICY_DENIED',
      reason: `Action '${ctx.action}' denied by active decision '${primary?.decision.id}' (${primary?.decision.title})`,
      violated_decision_ids: matchingDenials.map((rule) => rule.decision.id),
    };
  }

  private parseDepartmentModelPolicy(
    ctx: AdmissionContext,
  ): { policy: ModelPolicy | null } | { denied: AdmissionDecision } {
    if (!ctx.department) {
      return { policy: null };
    }
    const rawObj = parseJsonObject(ctx.department.model_policy_json);
    if (!rawObj) {
      return {
        denied: {
          allowed: false,
          code: 'POLICY_DENIED',
          reason: `Department '${ctx.department.id}' has malformed model_policy_json`,
          violated_decision_ids: [],
        },
      };
    }
    const parsed = ModelPolicySchema.safeParse(rawObj);
    if (!parsed.success) {
      return {
        denied: {
          allowed: false,
          code: 'POLICY_DENIED',
          reason: `Department '${ctx.department.id}' has invalid model_policy_json`,
          violated_decision_ids: [],
        },
      };
    }
    return { policy: parsed.data };
  }

  private evaluateModelRouting(
    ctx: AdmissionContext,
    effectiveRules: ReadonlyArray<ResolvedRule>,
    modelPolicy: ModelPolicy | null,
  ): AdmissionDecision | null {
    if (ctx.actor.actor_type !== 'agent') {
      return null;
    }

    const agentModel = ctx.actor.agent_model;
    const allowedModels = modelPolicy?.allowed_models;
    if (allowedModels && allowedModels.length > 0) {
      if (agentModel !== undefined) {
        if (!allowedModels.includes(agentModel)) {
          return {
            allowed: false,
            code: 'POLICY_DENIED',
            reason: `Agent model '${agentModel}' is not permitted by department '${ctx.department?.id}' model_policy_json (allowed: ${allowedModels.join(', ')})`,
            violated_decision_ids: [],
          };
        }
      } else if (ctx.action === 'claim_task') {
        return {
          allowed: false,
          code: 'POLICY_DENIED',
          reason: `Department '${ctx.department?.id}' requires agent_model to be in [${allowedModels.join(', ')}]`,
          violated_decision_ids: [],
        };
      }
    }

    const allowedModelsRule = effectiveRules.find(
      (rule) =>
        rule.subject === 'allowed-models' &&
        !NEGATIVE_KINDS.has(rule.effectiveKind),
    );
    if (allowedModelsRule) {
      const ruleAllowed = parseAllowedModelsValue(allowedModelsRule.decision.rule_value);
      if (ruleAllowed.length > 0) {
        if (agentModel !== undefined && !ruleAllowed.includes(agentModel)) {
          return {
            allowed: false,
            code: 'POLICY_DENIED',
            reason: `Agent model '${agentModel}' is not permitted by decision '${allowedModelsRule.decision.id}' (allowed: ${ruleAllowed.join(', ')})`,
            violated_decision_ids: [allowedModelsRule.decision.id],
          };
        }
        if (agentModel === undefined && ctx.action === 'claim_task') {
          return {
            allowed: false,
            code: 'POLICY_DENIED',
            reason: `Decision '${allowedModelsRule.decision.id}' requires agent_model in [${ruleAllowed.join(', ')}]`,
            violated_decision_ids: [allowedModelsRule.decision.id],
          };
        }
      }
    }

    return null;
  }

  private evaluateBudgetCap(
    ctx: AdmissionContext,
    effectiveRules: ReadonlyArray<ResolvedRule>,
  ): AdmissionDecision | null {
    const capRule = effectiveRules.find(
      (rule) => rule.subject === 'budget-cap-usd',
    );
    const ruleCap = capRule
      ? parseNonNegativeNumber(capRule.decision.rule_value)
      : null;
    const deptCap = ctx.department?.budget_cap_usd ?? null;

    let effectiveCap: number | null = null;
    const violatedIds: string[] = [];

    if (deptCap !== null && ruleCap !== null) {
      effectiveCap = Math.min(deptCap, ruleCap);
      if (ruleCap <= deptCap && capRule) {
        violatedIds.push(capRule.decision.id);
      }
    } else if (deptCap !== null) {
      effectiveCap = deptCap;
    } else if (ruleCap !== null && capRule) {
      effectiveCap = ruleCap;
      violatedIds.push(capRule.decision.id);
    }

    if (effectiveCap === null) {
      return null;
    }

    const cardMeta = parseJsonObject(ctx.card.metadata_json);
    const recordedSpend = readNumericField(cardMeta, [
      'department_spend_usd',
      'spent_usd',
    ]);
    const estimatedCost = readNumericField(cardMeta, [
      'estimated_cost_usd',
      'cost_usd',
    ]);

    if (
      ctx.actor.actor_type === 'agent' &&
      effectiveCap <= 0 &&
      (ctx.action === 'claim_task' || ctx.action === 'create_task')
    ) {
      return {
        allowed: false,
        code: 'POLICY_DENIED',
        reason: `Department budget cap (${effectiveCap} USD) blocks agent '${ctx.actor.actor_id}' on '${ctx.action}'`,
        violated_decision_ids: violatedIds,
      };
    }

    if (recordedSpend !== null && recordedSpend >= effectiveCap) {
      return {
        allowed: false,
        code: 'POLICY_DENIED',
        reason: `Department spend (${recordedSpend} USD) reached budget cap (${effectiveCap} USD)`,
        violated_decision_ids: violatedIds,
      };
    }

    if (
      estimatedCost !== null &&
      (recordedSpend ?? 0) + estimatedCost > effectiveCap
    ) {
      return {
        allowed: false,
        code: 'POLICY_DENIED',
        reason: `Card estimated cost (${estimatedCost} USD) exceeds remaining budget cap (${effectiveCap} USD)`,
        violated_decision_ids: violatedIds,
      };
    }

    return null;
  }

  private evaluateWipLimits(
    ctx: AdmissionContext,
    effectiveRules: ReadonlyArray<ResolvedRule>,
  ): AdmissionDecision | null {
    const agentWipRule = effectiveRules.find(
      (rule) => rule.subject === 'agent-wip-limit',
    );
    const parsedAgentLimit = agentWipRule
      ? parseNonNegativeInt(agentWipRule.decision.rule_value)
      : null;
    const effectiveAgentLimit = parsedAgentLimit ?? this.defaultAgentWipLimit;

    if (
      ctx.agent_active_count !== undefined &&
      effectiveAgentLimit > 0 &&
      ctx.agent_active_count >= effectiveAgentLimit
    ) {
      return {
        allowed: false,
        code: 'WIP_LIMIT_EXCEEDED',
        reason: `Agent '${ctx.actor.actor_id}' reached active WIP limit (${ctx.agent_active_count}/${effectiveAgentLimit})`,
        violated_decision_ids:
          parsedAgentLimit !== null && agentWipRule
            ? [agentWipRule.decision.id]
            : [],
      };
    }

    const deptWipRule = effectiveRules.find(
      (rule) =>
        rule.subject === 'wip-limit' || rule.subject === 'department-wip-limit',
    );
    const parsedDeptRuleLimit = deptWipRule
      ? parseNonNegativeInt(deptWipRule.decision.rule_value)
      : null;

    let effectiveDeptLimit: number | null = ctx.department?.wip_limit ?? null;
    const deptRuleViolatedIds: string[] = [];

    if (parsedDeptRuleLimit !== null && deptWipRule) {
      const ruleIsStricter =
        effectiveDeptLimit === null ||
        effectiveDeptLimit === 0 ||
        (parsedDeptRuleLimit > 0 && parsedDeptRuleLimit <= effectiveDeptLimit);
      if (ruleIsStricter) {
        effectiveDeptLimit = parsedDeptRuleLimit;
        deptRuleViolatedIds.push(deptWipRule.decision.id);
      }
    }

    if (
      ctx.department_active_count !== undefined &&
      effectiveDeptLimit !== null &&
      effectiveDeptLimit > 0 &&
      ctx.department_active_count >= effectiveDeptLimit
    ) {
      const deptLabel = ctx.department?.id ?? ctx.card.department ?? 'board';
      return {
        allowed: false,
        code: 'WIP_LIMIT_EXCEEDED',
        reason: `Department '${deptLabel}' reached WIP limit (${ctx.department_active_count}/${effectiveDeptLimit})`,
        violated_decision_ids: deptRuleViolatedIds,
      };
    }

    return null;
  }

  private evaluateReceiptRequirements(
    ctx: AdmissionContext,
    effectiveRules: ReadonlyArray<ResolvedRule>,
    modelPolicy: ModelPolicy | null,
  ): AdmissionDecision | null {
    const testsRules = effectiveRules.filter(
      (rule) => rule.subject === 'tests-before-done',
    );

    let requireTests = false;
    let explicitlyDisabled = false;
    const violatedIds: string[] = [];

    for (const rule of testsRules) {
      if (
        NEGATIVE_KINDS.has(rule.effectiveKind) ||
        FALSY_VALUES.has(rule.normalizedValue)
      ) {
        explicitlyDisabled = true;
        requireTests = false;
        break;
      }
      if (
        POSITIVE_KINDS.has(rule.effectiveKind) ||
        rule.normalizedValue === 'true' ||
        rule.normalizedValue === 'required' ||
        rule.normalizedValue === 'yes' ||
        rule.normalizedValue === '1'
      ) {
        requireTests = true;
        violatedIds.push(rule.decision.id);
      }
    }

    if (!explicitlyDisabled && modelPolicy?.require_tests_before_done === true) {
      requireTests = true;
    }

    if (ctx.action === 'complete_task' && requireTests) {
      if (!ctx.receipt) {
        return {
          allowed: false,
          code: 'RECEIPT_REQUIRED',
          reason: `Card '${ctx.card.id}' requires a proof-of-work receipt before completion (tests-before-done)`,
          violated_decision_ids: violatedIds,
        };
      }
      if (ctx.receipt.test_exit_code !== 0) {
        return {
          allowed: false,
          code: 'RECEIPT_INVALID',
          reason: `Card '${ctx.card.id}' test receipt exited with non-zero code ${ctx.receipt.test_exit_code} (tests-before-done)`,
          violated_decision_ids: violatedIds,
        };
      }
    }

    if (
      (ctx.action === 'complete_task' || ctx.action === 'request_review') &&
      ctx.verification &&
      !ctx.verification.valid
    ) {
      return {
        allowed: false,
        code: 'RECEIPT_INVALID',
        reason:
          ctx.verification.error_message ??
          `Receipt verification failed on '${ctx.action}' for card '${ctx.card.id}'`,
        violated_decision_ids: violatedIds,
      };
    }

    return null;
  }
}
