import {
  DefaultDagEngine,
  SqliteStore,
  isBatesError,
  type ActorContext,
  type ErrorCode,
  type PendingDecisionSummary,
} from '@bates/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefaultPolicyEvaluator,
  findBlockingPendingDecisions,
} from './admission.js';
import { detectDecisionConflicts } from './conflict-detector.js';
import { DecisionLifecycleService, findStaleDecisions } from './decisions.js';

const USER_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_1',
};

function agentActor(
  actorId: string,
  sessionId = 'sess_1',
  agentModel = 'flash',
): ActorContext {
  return {
    actor_type: 'agent',
    actor_id: actorId,
    session_id: sessionId,
    agent_model: agentModel,
  };
}

async function expectErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: ErrorCode,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(isBatesError(caught)).toBe(true);
  if (isBatesError(caught)) {
    expect(caught.code).toBe(expectedCode);
  }
}

describe('conflict detector, decision lifecycle & admission engine', () => {
  let store: SqliteStore;
  let lifecycle: DecisionLifecycleService;
  let evaluator: DefaultPolicyEvaluator;

  beforeEach(() => {
    evaluator = new DefaultPolicyEvaluator();
    store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
      policy_evaluator: evaluator,
    });
    lifecycle = new DecisionLifecycleService(store);
  });

  afterEach(async () => {
    await store.close();
  });

  it('detects same-scope contradictions (allow vs deny, require vs forbid, differing rule_value) and high-similarity duplicates', async () => {
    const first = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_tests',
        title: 'Require tests before completion',
        rationale: 'Every coding agent must pass the test suite before marking done.',
        scope: 'department',
        scope_target: 'Core',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    expect(first.decision.status).toBe('proposed');

    const activated = await lifecycle.approveDecision(
      first.decision.id,
      first.decision.version,
      USER_ACTOR,
    );
    expect(activated.decision.status).toBe('active');
    expect(activated.decision.approved_by).toBe('operator_1');
    expect(activated.decision.approved_at).toBeTruthy();

    // 1. Opposite polarity (require vs forbid) with normalized scope_target (' core ')
    const forbidProposal = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_forbid_tests',
        title: 'Forbid tests gate',
        rationale: 'Skip test enforcement.',
        scope: 'department',
        scope_target: ' core ',
        rule_kind: 'forbid',
        rule_key: 'tests_before_done',
        rule_value: 'true',
      },
      agentActor('agent_2'),
    );
    expect(forbidProposal.decision.status).toBe('conflict');
    expect(forbidProposal.decision.conflicts_with_id).toBe('dec_tests');
    expect(forbidProposal.conflicts_with?.id).toBe('dec_tests');
    expect(forbidProposal.conflict_card_id).toBeTruthy();

    // 2. Direct detector: allow vs deny on same rule_key
    const allowRule = {
      ...activated.decision,
      id: 'dec_allow_push',
      title: 'Allow force push',
      rationale: 'Allow force push in sandbox',
      scope: 'repo' as const,
      scope_target: 'bureauhaus',
      rule_kind: 'allow',
      rule_key: 'force-push',
      rule_value: 'true',
    };
    const denyResult = detectDecisionConflicts(
      {
        title: 'Deny force push',
        rationale: 'Never force push to bureauhaus',
        scope: 'repo',
        scope_target: 'Bureauhaus ',
        rule_kind: 'deny',
        rule_key: 'force-push',
        rule_value: 'true',
      },
      [allowRule],
    );
    expect(denyResult.hasConflict).toBe(true);
    expect(denyResult.conflictsWith?.id).toBe('dec_allow_push');
    expect(denyResult.duplicateOf).toBeNull();

    // 3. Differing rule_value for same rule_key
    const valueConflict = detectDecisionConflicts(
      {
        title: 'Lower WIP',
        rationale: 'Reduce WIP',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'false',
      },
      [activated.decision],
    );
    expect(valueConflict.hasConflict).toBe(true);
    expect(valueConflict.conflictsWith?.id).toBe('dec_tests');

    // 4. High-similarity duplicate text (non-contradicting)
    const duplicateResult = detectDecisionConflicts(
      {
        title: 'Require tests before completion!',
        rationale: 'Every coding agent must pass the test suite before marking a task done.',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      [activated.decision],
    );
    expect(duplicateResult.hasConflict).toBe(false);
    expect(duplicateResult.conflictsWith).toBeNull();
    expect(duplicateResult.duplicateOf?.id).toBe('dec_tests');

    // 5. Different scope does not conflict
    const otherScope = detectDecisionConflicts(
      {
        title: 'Forbid tests in QA',
        rationale: 'Different department',
        scope: 'department',
        scope_target: 'qa',
        rule_kind: 'forbid',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      [activated.decision],
    );
    expect(otherScope.hasConflict).toBe(false);
    expect(otherScope.conflictsWith).toBeNull();
  });

  it('rejects agent self-approval and conflict approval until resolved, and supports retireDecision', async () => {
    const base = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_base',
        title: 'Require tests',
        rationale: 'Baseline rule',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );

    // Agent self-approval rejected with POLICY_DENIED
    await expectErrorCode(
      () =>
        lifecycle.approveDecision(
          base.decision.id,
          base.decision.version,
          agentActor('agent_1'),
        ),
      'POLICY_DENIED',
    );

    // User approval succeeds
    const activeBase = await lifecycle.approveDecision(
      base.decision.id,
      base.decision.version,
      USER_ACTOR,
    );
    expect(activeBase.decision.status).toBe('active');

    // Propose contradicting decision -> lands in 'conflict'
    const conflicting = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_override',
        title: 'Disable tests',
        rationale: 'Override baseline',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'false',
      },
      agentActor('agent_2'),
    );
    expect(conflicting.decision.status).toBe('conflict');
    expect(conflicting.decision.conflicts_with_id).toBe('dec_base');

    // Approving a 'conflict' decision is blocked with POLICY_DENIED
    await expectErrorCode(
      () =>
        lifecycle.approveDecision(
          conflicting.decision.id,
          conflicting.decision.version,
          USER_ACTOR,
        ),
      'POLICY_DENIED',
    );

    // Resolve conflict: retiring dec_base auto-promotes dec_override back to proposed
    const retiredBase = await lifecycle.retireDecision(
      activeBase.decision.id,
      activeBase.decision.version,
      USER_ACTOR,
    );
    expect(retiredBase.decision.status).toBe('retired');
    expect(retiredBase.promoted_decisions?.map((d) => d.id)).toEqual(['dec_override']);
    expect(retiredBase.promoted_decisions?.[0]?.status).toBe('proposed');
    expect(retiredBase.promoted_decisions?.[0]?.conflicts_with_id).toBeNull();

    const promotedOverride = retiredBase.promoted_decisions![0]!;
    const approvedOverride = await lifecycle.approveDecision(
      promotedOverride.id,
      promotedOverride.version,
      USER_ACTOR,
    );
    expect(approvedOverride.decision.status).toBe('active');
    expect(approvedOverride.decision.approved_by).toBe('operator_1');
  });

  it('blocks complete_task when require:tests-before-done is active and receipt has non-zero exit code or is missing', async () => {
    const dec = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_require_tests',
        title: 'Tests before done',
        rationale: 'All tasks must pass tests before completion',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(dec.decision.id, dec.decision.version, USER_ACTOR);

    await store.createCard(
      { id: 'c_test', title: 'Test card', column: 'ready' },
      USER_ACTOR,
    );
    const claimed = await store.claimCard(
      {
        card_id: 'c_test',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        agent_model: 'flash',
      },
      agentActor('agent_1'),
    );

    // Direct evaluator check without receipt -> RECEIPT_REQUIRED
    const card = await store.getCardOrThrow('c_test');
    const missingReceipt = await evaluator.evaluate({
      action: 'complete_task',
      actor: agentActor('agent_1'),
      card,
      active_decisions: await store.listDecisions({ status: 'active' }),
    });
    expect(missingReceipt.allowed).toBe(false);
    expect(missingReceipt.code).toBe('RECEIPT_REQUIRED');
    expect(missingReceipt.violated_decision_ids).toEqual(['dec_require_tests']);

    // Store completeCard with test_exit_code !== 0 -> RECEIPT_INVALID
    await expectErrorCode(
      () =>
        store.completeCard(
          {
            card_id: 'c_test',
            agent_id: 'agent_1',
            session_id: 'sess_1',
            lease_token: claimed.lease_token,
            receipt: {
              branch: 'feat/c_test',
              commit_shas: ['deadbeef'],
              test_command: 'npm test',
              test_exit_code: 1,
            },
          },
          agentActor('agent_1'),
        ),
      'RECEIPT_INVALID',
    );

    // Succeeds when test_exit_code === 0
    const completed = await store.completeCard(
      {
        card_id: 'c_test',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        lease_token: claimed.lease_token,
        receipt: {
          branch: 'feat/c_test',
          commit_shas: ['deadbeef'],
          test_command: 'npm test',
          test_exit_code: 0,
        },
      },
      agentActor('agent_1'),
    );
    expect(completed.column).toBe('done');
  });

  it('blocks claim_task on WIP_LIMIT_EXCEEDED (agent and department) and deny:* rules with scope precedence', async () => {
    await store.upsertDepartment(
      {
        id: 'core',
        name: 'Core',
        hue: '#2bb3a3',
        wip_limit: 2,
        model_policy_json: JSON.stringify({ allowed_models: ['flash', 'flash_lite'] }),
        budget_cap_usd: 10,
      },
      USER_ACTOR,
    );

    await store.createCard(
      { id: 'c_1', title: 'Card 1', column: 'ready', department: 'core' },
      USER_ACTOR,
    );
    await store.createCard(
      { id: 'c_2', title: 'Card 2', column: 'ready', department: 'core' },
      USER_ACTOR,
    );
    await store.createCard(
      { id: 'c_3', title: 'Card 3', column: 'ready', department: 'core' },
      USER_ACTOR,
    );

    // Agent 1 claims c_1 (agent WIP = 1/1, dept WIP = 1/2)
    await store.claimCard(
      {
        card_id: 'c_1',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        agent_model: 'flash',
      },
      agentActor('agent_1', 'sess_1', 'flash'),
    );

    // Agent 1 cannot claim c_2 -> agent WIP_LIMIT_EXCEEDED
    await expectErrorCode(
      () =>
        store.claimCard(
          {
            card_id: 'c_2',
            agent_id: 'agent_1',
            session_id: 'sess_1',
            agent_model: 'flash',
          },
          agentActor('agent_1', 'sess_1', 'flash'),
        ),
      'WIP_LIMIT_EXCEEDED',
    );

    // Agent 2 claims c_2 (dept WIP = 2/2)
    await store.claimCard(
      {
        card_id: 'c_2',
        agent_id: 'agent_2',
        session_id: 'sess_2',
        agent_model: 'flash',
      },
      agentActor('agent_2', 'sess_2', 'flash'),
    );

    // Agent 3 cannot claim c_3 -> department WIP_LIMIT_EXCEEDED
    await expectErrorCode(
      () =>
        store.claimCard(
          {
            card_id: 'c_3',
            agent_id: 'agent_3',
            session_id: 'sess_3',
            agent_model: 'flash',
          },
          agentActor('agent_3', 'sess_3', 'flash'),
        ),
      'WIP_LIMIT_EXCEEDED',
    );

    // Model policy enforcement on department ('pro' disallowed)
    await store.createCard(
      { id: 'c_4', title: 'Card 4', column: 'ready', department: 'core' },
      USER_ACTOR,
    );
    await expectErrorCode(
      () =>
        store.claimCard(
          {
            card_id: 'c_4',
            agent_id: 'agent_4',
            session_id: 'sess_4',
            agent_model: 'pro',
          },
          agentActor('agent_4', 'sess_4', 'pro'),
        ),
      'POLICY_DENIED',
    );

    // deny:* rule blocks claim_task on repo:restricted, overridden at higher precedence
    await store.upsertDepartment(
      {
        id: 'qa',
        name: 'QA',
        hue: '#e0a63e',
        wip_limit: 5,
      },
      USER_ACTOR,
    );
    const denyClaim = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_deny_repo',
        title: 'Freeze restricted repo claims',
        rationale: 'Lock repo during audit',
        scope: 'repo',
        scope_target: 'restricted',
        rule_kind: 'deny',
        rule_key: 'deny:claim_task',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(
      denyClaim.decision.id,
      denyClaim.decision.version,
      USER_ACTOR,
    );

    await store.createCard(
      {
        id: 'c_locked',
        title: 'Locked card',
        column: 'ready',
        repo: 'restricted',
        department: 'qa',
      },
      USER_ACTOR,
    );

    await expectErrorCode(
      () =>
        store.claimCard(
          {
            card_id: 'c_locked',
            agent_id: 'agent_5',
            session_id: 'sess_5',
            agent_model: 'flash',
          },
          agentActor('agent_5', 'sess_5', 'flash'),
        ),
      'POLICY_DENIED',
    );

    // Department-scoped allow overrides repo-scoped deny (department > repo precedence)
    const allowQa = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_allow_qa',
        title: 'Allow QA claims',
        rationale: 'QA may verify locked repos',
        scope: 'department',
        scope_target: 'qa',
        rule_kind: 'allow',
        rule_key: 'claim_task',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(
      allowQa.decision.id,
      allowQa.decision.version,
      USER_ACTOR,
    );

    const allowedClaim = await store.claimCard(
      {
        card_id: 'c_locked',
        agent_id: 'agent_5',
        session_id: 'sess_5',
        agent_model: 'flash',
      },
      agentActor('agent_5', 'sess_5', 'flash'),
    );
    expect(allowedClaim.column).toBe('in_progress');
  });

  it('enforces department budget_cap_usd and surfaces stale active decisions via findStaleDecisions', async () => {
    await store.upsertDepartment(
      {
        id: 'zero_budget',
        name: 'Frozen Budget Dept',
        hue: '#e07a63',
        wip_limit: 4,
        budget_cap_usd: 0,
      },
      USER_ACTOR,
    );

    await store.createCard(
      {
        id: 'c_budget',
        title: 'Budget blocked card',
        column: 'ready',
        department: 'zero_budget',
      },
      USER_ACTOR,
    );

    await expectErrorCode(
      () =>
        store.claimCard(
          {
            card_id: 'c_budget',
            agent_id: 'agent_budget',
            session_id: 'sess_b',
            agent_model: 'flash',
          },
          agentActor('agent_budget', 'sess_b', 'flash'),
        ),
      'POLICY_DENIED',
    );

    // Periodic review_after staleness checks
    const staleProp = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_stale',
        title: 'Expired review rule',
        rationale: 'Needs periodic review',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'lint',
        rule_value: 'true',
        review_after: '2026-12-01T00:00:00.000Z',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(
      staleProp.decision.id,
      staleProp.decision.version,
      USER_ACTOR,
    );

    const freshProp = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_fresh',
        title: 'Future review rule',
        rationale: 'Not yet due',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'typecheck',
        rule_value: 'true',
        review_after: '2027-01-15T00:00:00.000Z',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(
      freshProp.decision.id,
      freshProp.decision.version,
      USER_ACTOR,
    );

    // Proposed decision with past review_after should not surface until active
    await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_proposed_only',
        title: 'Unapproved rule',
        rationale: 'Not active',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'format',
        rule_value: 'true',
        review_after: '2026-11-01T00:00:00.000Z',
      },
      agentActor('agent_1'),
    );

    const allDecisions = await store.listDecisions();
    const stale = findStaleDecisions(allDecisions, '2026-12-14T00:00:00.000Z');
    expect(stale.map((d) => d.id)).toEqual(['dec_stale']);
  });

  it('findBlockingPendingDecisions and DefaultPolicyEvaluator enforce pre-work decision gate fail-closed on claim_task', async () => {
    await store.createCard(
      {
        id: 'c_gate',
        title: 'Gated card',
        column: 'ready',
        repo: 'bureauhaus',
        department: 'core',
      },
      USER_ACTOR,
    );
    const card = await store.getCardOrThrow('c_gate');

    const pending: PendingDecisionSummary[] = [
      {
        id: 'dec_global_prop',
        title: 'Global proposed rule',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'gate',
      },
      {
        id: 'dec_repo_conflict',
        title: 'Matching repo conflict',
        scope: 'repo',
        scope_target: ' Bureauhaus ',
        status: 'conflict',
        rule_kind: 'deny',
        rule_key: 'force-push',
      },
      {
        id: 'dec_dept_match',
        title: 'Matching department proposed',
        scope: 'department',
        scope_target: 'CORE',
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'lint',
      },
      {
        id: 'dec_other_repo',
        title: 'Other repo proposed',
        scope: 'repo',
        scope_target: 'other-repo',
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'format',
      },
      {
        id: 'dec_other_dept',
        title: 'Other department proposed',
        scope: 'department',
        scope_target: 'web',
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'palette',
      },
      {
        id: 'dec_active_ignored',
        title: 'Already active global',
        scope: 'global',
        scope_target: null,
        status: 'active',
        rule_kind: 'require',
        rule_key: 'tests',
      },
      {
        id: 'dec_model_ignored',
        title: 'Model scope proposed',
        scope: 'model',
        scope_target: 'flash',
        status: 'proposed',
        rule_kind: 'routing',
        rule_key: 'tier',
      },
    ];

    expect(findBlockingPendingDecisions(pending, card).map((d) => d.id)).toEqual([
      'dec_global_prop',
      'dec_repo_conflict',
      'dec_dept_match',
    ]);

    // claim_task fails closed with DECISION_APPROVAL_REQUIRED when matching pending decisions exist
    let caught: unknown;
    try {
      await evaluator.evaluate({
        action: 'claim_task',
        actor: agentActor('agent_gate'),
        card,
        active_decisions: [],
        pending_decisions: pending,
      });
    } catch (error) {
      caught = error;
    }
    expect(isBatesError(caught)).toBe(true);
    if (isBatesError(caught)) {
      expect(caught.code).toBe('DECISION_APPROVAL_REQUIRED');
      expect(caught.statusCode).toBe(412);
      expect(caught.details?.card_id).toBe('c_gate');
      expect(caught.details?.pending_decision_ids).toEqual([
        'dec_global_prop',
        'dec_repo_conflict',
        'dec_dept_match',
      ]);
    }

    // Non-matching pending decisions do not block claim_task
    const nonBlockingResult = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_gate'),
      card,
      active_decisions: [],
      pending_decisions: pending.slice(3),
    });
    expect(nonBlockingResult.allowed).toBe(true);

    // enforce_decision_gate: false bypasses the pre-work gate
    const gateDisabledResult = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_gate'),
      card,
      active_decisions: [],
      pending_decisions: pending,
      enforce_decision_gate: false,
    });
    expect(gateDisabledResult.allowed).toBe(true);

    // Non-claim actions (e.g. complete_task, request_review) are not blocked by pending_decisions
    const completeResult = await evaluator.evaluate({
      action: 'complete_task',
      actor: agentActor('agent_gate'),
      card,
      active_decisions: [],
      pending_decisions: pending,
    });
    expect(completeResult.allowed).toBe(true);
  });

  it('treats wip_limit=0 (department and agent-wip-limit) as unlimited while enforcing wip_limit >= 1', async () => {
    await store.upsertDepartment(
      {
        id: 'core',
        name: 'Core',
        hue: '#2bb3a3',
        wip_limit: 0,
      },
      USER_ACTOR,
    );

    await store.createCard(
      { id: 'c_unlim_1', title: 'Unlimited 1', column: 'ready', department: 'core' },
      USER_ACTOR,
    );
    await store.createCard(
      { id: 'c_unlim_2', title: 'Unlimited 2', column: 'ready', department: 'core' },
      USER_ACTOR,
    );
    await store.createCard(
      { id: 'c_unlim_3', title: 'Unlimited 3', column: 'ready', department: 'core' },
      USER_ACTOR,
    );

    // Unlimited department permits concurrent claims across distinct agents
    await store.claimCard(
      { card_id: 'c_unlim_1', agent_id: 'agent_1', session_id: 'sess_1' },
      agentActor('agent_1', 'sess_1'),
    );
    await store.claimCard(
      { card_id: 'c_unlim_2', agent_id: 'agent_2', session_id: 'sess_2' },
      agentActor('agent_2', 'sess_2'),
    );
    await store.claimCard(
      { card_id: 'c_unlim_3', agent_id: 'agent_3', session_id: 'sess_3' },
      agentActor('agent_3', 'sess_3'),
    );

    // Direct evaluator check: agent_active_count=10 with agent-wip-limit=0 and dept wip_limit=0 is allowed
    const card = await store.getCardOrThrow('c_unlim_1');
    const dept = await store.getDepartment('core');
    const nowIso = new Date().toISOString();
    const makeActiveLimitDecision = (
      id: string,
      scope: 'global' | 'department',
      scopeTarget: string | null,
      ruleKey: string,
      ruleValue: string,
    ) => ({
      id,
      title: `Limit ${ruleKey}=${ruleValue}`,
      rationale: 'Test WIP limit decision',
      scope,
      scope_target: scopeTarget,
      status: 'active' as const,
      rule_kind: 'limit',
      rule_key: ruleKey,
      rule_value: ruleValue,
      conflicts_with_id: null,
      review_after: null,
      source_hash: null,
      proposed_by_actor_type: 'user' as const,
      proposed_by_actor_id: 'operator',
      approved_by: 'operator',
      approved_at: nowIso,
      version: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });

    const unlimitedRes = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_1'),
      card,
      department: dept,
      department_active_count: 100,
      agent_active_count: 10,
      active_decisions: [
        makeActiveLimitDecision('dec_agent_unlim', 'global', null, 'agent-wip-limit', '0'),
      ],
    });
    expect(unlimitedRes.allowed).toBe(true);

    // Finite wip_limit >= 1 still enforces exact cap
    const cappedDept = { ...dept!, wip_limit: 2 };
    const underCap = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_new'),
      card,
      department: cappedDept,
      department_active_count: 1,
      agent_active_count: 0,
      active_decisions: [],
    });
    expect(underCap.allowed).toBe(true);

    const atCap = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_new'),
      card,
      department: cappedDept,
      department_active_count: 2,
      agent_active_count: 0,
      active_decisions: [],
    });
    expect(atCap).toMatchObject({ allowed: false, code: 'WIP_LIMIT_EXCEEDED' });

    // Positive wip-limit decision rule still caps an unlimited (0) department
    const ruleCapped = await evaluator.evaluate({
      action: 'claim_task',
      actor: agentActor('agent_new'),
      card,
      department: dept,
      department_active_count: 2,
      agent_active_count: 0,
      active_decisions: [
        makeActiveLimitDecision('dec_dept_cap_2', 'department', 'core', 'wip-limit', '2'),
      ],
    });
    expect(ruleCapped).toMatchObject({
      allowed: false,
      code: 'WIP_LIMIT_EXCEEDED',
      violated_decision_ids: ['dec_dept_cap_2'],
    });
  });

  it('auto-promotes conflict dependents and resolves conflict cards when retiring an active decision', async () => {
    const base = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_active_base',
        title: 'Require strict lint',
        rationale: 'Baseline lint rule',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'strict-lint',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    const activeBase = await lifecycle.approveDecision(
      base.decision.id,
      base.decision.version,
      USER_ACTOR,
    );

    const conflicting = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_conflict_dep',
        title: 'Relax strict lint',
        rationale: 'Override lint rule',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'strict-lint',
        rule_value: 'false',
      },
      agentActor('agent_2'),
    );
    expect(conflicting.decision.status).toBe('conflict');
    expect(conflicting.conflict_card_id).toBeTruthy();

    const retired = await lifecycle.retireDecision(
      activeBase.decision.id,
      activeBase.decision.version,
      USER_ACTOR,
    );
    expect(retired.decision.status).toBe('retired');
    expect(retired.promoted_decisions?.map((d) => d.id)).toEqual(['dec_conflict_dep']);
    expect(retired.promoted_decisions?.[0]?.status).toBe('proposed');
    expect(retired.promoted_decisions?.[0]?.conflicts_with_id).toBeNull();
    expect(retired.promoted_events).toHaveLength(1);

    const conflictCard = await store.getCardOrThrow(conflicting.conflict_card_id!);
    expect(conflictCard.column).toBe('done');
  });

  it('allows approving a conflict decision once its referenced rule is retired while failing closed if an active conflict remains', async () => {
    const base = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_old_rule',
        title: 'Require changelog',
        rationale: 'Initial rule',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'changelog-required',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    const activeBase = await lifecycle.approveDecision(
      base.decision.id,
      base.decision.version,
      USER_ACTOR,
    );

    const conflicting = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_new_rule',
        title: 'Skip changelog',
        rationale: 'Proposed override',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'changelog-required',
        rule_value: 'false',
      },
      agentActor('agent_2'),
    );
    expect(conflicting.decision.status).toBe('conflict');

    // Retire via store directly so dependent stays in 'conflict' referencing retired rule
    await store.updateDecision(
      {
        id: activeBase.decision.id,
        expected_version: activeBase.decision.version,
        status: 'retired',
      },
      USER_ACTOR,
    );

    // Still fails closed if a different active conflict exists
    const replacement = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_replacement',
        title: 'Still require changelog',
        rationale: 'Active conflict remains',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'changelog-required',
        rule_value: 'true',
      },
      agentActor('agent_3'),
    );
    const activeReplacement = await lifecycle.approveDecision(
      replacement.decision.id,
      replacement.decision.version,
      USER_ACTOR,
    );

    await expectErrorCode(
      () =>
        lifecycle.approveDecision(
          conflicting.decision.id,
          conflicting.decision.version,
          USER_ACTOR,
        ),
      'POLICY_DENIED',
    );

    // Retire replacement via store directly so no active conflict remains
    await store.updateDecision(
      {
        id: activeReplacement.decision.id,
        expected_version: activeReplacement.decision.version,
        status: 'retired',
      },
      USER_ACTOR,
    );

    const approved = await lifecycle.approveDecision(
      conflicting.decision.id,
      conflicting.decision.version,
      USER_ACTOR,
    );
    expect(approved.decision.status).toBe('active');
    expect(approved.decision.conflicts_with_id).toBeNull();
    expect(approved.decision.approved_by).toBe('operator_1');

    const conflictCard = await store.getCardOrThrow(conflicting.conflict_card_id!);
    expect(conflictCard.column).toBe('done');
  });

  it('allows retiring proposed and conflict decisions and rejects retiring already retired decisions', async () => {
    const proposed = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_dismiss_prop',
        title: 'Proposed rule to dismiss',
        rationale: 'No longer needed',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'dismiss-test',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    const dismissedProposed = await lifecycle.retireDecision(
      proposed.decision.id,
      proposed.decision.version,
      USER_ACTOR,
    );
    expect(dismissedProposed.decision.status).toBe('retired');

    await expectErrorCode(
      () =>
        lifecycle.retireDecision(
          dismissedProposed.decision.id,
          dismissedProposed.decision.version,
          USER_ACTOR,
        ),
      'POLICY_DENIED',
    );

    const active = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_keep_active',
        title: 'Keep this rule',
        rationale: 'Active rule',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'keep-rule',
        rule_value: 'true',
      },
      agentActor('agent_1'),
    );
    await lifecycle.approveDecision(active.decision.id, active.decision.version, USER_ACTOR);

    const conflict = await lifecycle.proposeWithConflictCheck(
      {
        id: 'dec_dismiss_conflict',
        title: 'Conflicting rule to dismiss',
        rationale: 'Reject conflict',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'keep-rule',
        rule_value: 'false',
      },
      agentActor('agent_2'),
    );
    expect(conflict.decision.status).toBe('conflict');

    const dismissedConflict = await lifecycle.retireDecision(
      conflict.decision.id,
      conflict.decision.version,
      USER_ACTOR,
    );
    expect(dismissedConflict.decision.status).toBe('retired');

    const conflictCard = await store.getCardOrThrow(conflict.conflict_card_id!);
    expect(conflictCard.column).toBe('done');
  });
});
