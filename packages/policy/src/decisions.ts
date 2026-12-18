import {
  notFoundError,
  policyDeniedError,
  validationError,
  type ActorContext,
  type Decision,
  type EventRecord,
  type ProposeDecisionOutput,
  type ProposeDecisionRecordInput,
  type Store,
} from '@bates/core';
import {
  detectDecisionConflicts,
  type ConflictDetectionResult,
} from './conflict-detector.js';

export interface DecisionLifecycleOptions {
  now?: (() => Date) | undefined;
}

export interface ProposeWithConflictCheckOutput extends ProposeDecisionOutput {
  conflict_report: ConflictDetectionResult;
}

export interface DecisionTransitionOutput {
  decision: Decision;
  event: EventRecord;
  promoted_decisions?: Decision[];
  promoted_events?: EventRecord[];
}

function parseTimestampMs(value: Date | string, label: string): number {
  const ms = typeof value === 'string' ? Date.parse(value) : value.getTime();
  if (Number.isNaN(ms)) {
    throw validationError(`Invalid ${label} timestamp`, { value: String(value) });
  }
  return ms;
}

/**
 * Return active decisions whose review_after timestamp has elapsed at or before `now`.
 */
export function findStaleDecisions(
  decisions: ReadonlyArray<Decision>,
  now: Date | string = new Date(),
): Decision[] {
  const nowMs = parseTimestampMs(now, 'reference');
  return decisions.filter((decision) => {
    if (decision.status !== 'active' || decision.review_after === null) {
      return false;
    }
    const reviewAfterMs = Date.parse(decision.review_after);
    if (Number.isNaN(reviewAfterMs)) {
      return false;
    }
    return reviewAfterMs <= nowMs;
  });
}

/**
 * Governs Decision proposals, conflict trapping, manual-only v1 approvals,
 * retirements, and periodic review_after staleness checks.
 */
export class DecisionLifecycleService {
  private readonly store: Store;
  private readonly now: () => Date;

  constructor(store: Store, options: DecisionLifecycleOptions = {}) {
    this.store = store;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Propose a Decision after checking active decisions for same-scope contradictions
   * or high-similarity duplicates. Contradicting proposals land in 'conflict' status
   * with conflicts_with_id instead of silently overwriting active rules.
   */
  async proposeWithConflictCheck(
    input: ProposeDecisionRecordInput,
    actor: ActorContext,
  ): Promise<ProposeWithConflictCheckOutput> {
    const activeDecisions = await this.store.listDecisions({ status: 'active' });
    const conflictReport = detectDecisionConflicts(input, activeDecisions);
    const proposed = await this.store.proposeDecision(input, actor);

    if (
      conflictReport.hasConflict &&
      conflictReport.conflictsWith &&
      (proposed.decision.status !== 'conflict' ||
        proposed.decision.conflicts_with_id === null)
    ) {
      const updated = await this.store.updateDecision(
        {
          id: proposed.decision.id,
          expected_version: proposed.decision.version,
          status: 'conflict',
          conflicts_with_id: conflictReport.conflictsWith.id,
        },
        actor,
      );

      let conflictCardId = proposed.conflict_card_id;
      if (conflictCardId === null) {
        const conflictCard = await this.store.createCard(
          {
            title: `Policy conflict: ${input.rule_key}`,
            description:
              conflictReport.reason ??
              `Proposed decision '${input.title}' contradicts active decision '${conflictReport.conflictsWith.title}'.`,
            column: 'blocked',
            priority: 'P0',
            department:
              input.scope === 'department' ? (input.scope_target ?? null) : null,
            repo: input.scope === 'repo' ? (input.scope_target ?? null) : null,
            tags: ['policy-conflict'],
            metadata_json: JSON.stringify({
              decision_id: updated.decision.id,
              conflicts_with_id: conflictReport.conflictsWith.id,
            }),
          },
          actor,
        );
        conflictCardId = conflictCard.card.id;
      }

      return {
        decision: updated.decision,
        conflicts_with: conflictReport.conflictsWith,
        conflict_card_id: conflictCardId,
        event_seq: updated.event.seq,
        conflict_report: conflictReport,
      };
    }

    return {
      ...proposed,
      conflict_report: conflictReport,
    };
  }

  /**
   * Approve a proposed Decision to 'active'. Enforces manual-only v1 approval
   * (human user actor only) and blocks approval of unresolved 'conflict' decisions.
   */
  async approveDecision(
    decisionId: string,
    expectedVersion: number,
    actor: ActorContext,
  ): Promise<DecisionTransitionOutput> {
    if (actor.actor_type !== 'user') {
      throw policyDeniedError(
        `Manual user approval required: actor_type '${actor.actor_type}' cannot approve decisions`,
        {
          decision_id: decisionId,
          actor_type: actor.actor_type,
          actor_id: actor.actor_id,
        },
      );
    }

    const existing = await this.store.getDecision(decisionId);
    if (!existing) {
      throw notFoundError(`Decision not found: ${decisionId}`, {
        decision_id: decisionId,
      });
    }

    if (existing.status !== 'proposed' && existing.status !== 'conflict') {
      throw policyDeniedError(
        `Decision '${decisionId}' in status '${existing.status}' cannot be approved`,
        {
          decision_id: decisionId,
          status: existing.status,
        },
      );
    }

    const activeDecisions = await this.store.listDecisions({ status: 'active' });
    const conflictReport = detectDecisionConflicts(existing, activeDecisions);
    if (conflictReport.hasConflict && conflictReport.conflictsWith) {
      throw policyDeniedError(
        conflictReport.reason ??
          `Decision '${decisionId}' contradicts active decision '${conflictReport.conflictsWith.id}'`,
        {
          decision_id: decisionId,
          status: existing.status,
          conflicts_with_id: conflictReport.conflictsWith.id,
        },
      );
    }

    return this.store.updateDecision(
      {
        id: decisionId,
        expected_version: expectedVersion,
        status: 'active',
        approved_by: actor.actor_id,
        approved_at: this.now().toISOString(),
        conflicts_with_id: null,
      },
      actor,
    );
  }

  /**
   * Retire an active, proposed, or conflict Decision ('retired').
   * When retiring an active decision, re-evaluates dependent conflict decisions
   * against remaining active rules and promotes resolved ones back to 'proposed'.
   */
  async retireDecision(
    decisionId: string,
    expectedVersion: number,
    actor: ActorContext,
  ): Promise<DecisionTransitionOutput> {
    const existing = await this.store.getDecision(decisionId);
    if (!existing) {
      throw notFoundError(`Decision not found: ${decisionId}`, {
        decision_id: decisionId,
      });
    }

    if (existing.status === 'retired') {
      throw policyDeniedError(
        `Decision '${decisionId}' is already retired`,
        {
          decision_id: decisionId,
          status: existing.status,
        },
      );
    }

    const retired = await this.store.updateDecision(
      {
        id: decisionId,
        expected_version: expectedVersion,
        status: 'retired',
      },
      actor,
    );

    if (existing.status !== 'active') {
      return retired;
    }

    const conflictDecisions = await this.store.listDecisions({ status: 'conflict' });
    const remainingActive = (await this.store.listDecisions({ status: 'active' })).filter(
      (decision) => decision.id !== existing.id,
    );
    const promotedDecisions: Decision[] = [];
    const promotedEvents: EventRecord[] = [];

    for (const candidate of conflictDecisions) {
      if (candidate.conflicts_with_id !== existing.id) {
        continue;
      }
      const report = detectDecisionConflicts(candidate, remainingActive);
      if (!report.hasConflict || !report.conflictsWith) {
        const promoted = await this.store.updateDecision(
          {
            id: candidate.id,
            expected_version: candidate.version,
            status: 'proposed',
            conflicts_with_id: null,
          },
          actor,
        );
        promotedDecisions.push(promoted.decision);
        promotedEvents.push(promoted.event);
      } else if (report.conflictsWith.id !== candidate.conflicts_with_id) {
        const repointed = await this.store.updateDecision(
          {
            id: candidate.id,
            expected_version: candidate.version,
            conflicts_with_id: report.conflictsWith.id,
          },
          actor,
        );
        promotedDecisions.push(repointed.decision);
        promotedEvents.push(repointed.event);
      }
    }

    if (promotedDecisions.length === 0) {
      return retired;
    }

    return {
      ...retired,
      promoted_decisions: promotedDecisions,
      promoted_events: promotedEvents,
    };
  }

  /**
   * Filter active decisions whose review_after timestamp has expired.
   */
  findStaleDecisions(
    decisions: ReadonlyArray<Decision>,
    now: Date | string = this.now(),
  ): Decision[] {
    return findStaleDecisions(decisions, now);
  }
}
