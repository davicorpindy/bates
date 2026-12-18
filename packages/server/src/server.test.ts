import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  EVENT_TYPES,
  GitReceiptVerifier,
  SqliteStore,
  errors,
  type ActorContext,
  type AddDependencyInput,
  type AgentIdentity,
  type AppendEventInput,
  type Artifact,
  type BoardMeta,
  type BoardSnapshotInput,
  type BoardSnapshotOutput,
  type Card,
  type CardColumn,
  type CardComment,
  type CardDependency,
  type ClaimTaskInput,
  type ClaimTaskOutput,
  type CommentCardInput,
  type CommentOutput,
  type CompleteTaskInput,
  type CompleteTaskOutput,
  type ComputeReadyOptions,
  type CreateArtifactInput,
  type CreateCardInput,
  type CreateCardResult,
  type CreateReleaseInput,
  type Decision,
  type Department,
  type DepartmentCapacity,
  type EventRecord,
  type ExportHashRecord,
  type GetPolicyInput,
  type GetPolicyOutput,
  type HeartbeatInput,
  type HeartbeatOutput,
  type IdempotencyRecord,
  type Lease,
  type ListCardsFilter,
  type ListDecisionsFilter,
  type ListEventsFilter,
  type ListLeasesFilter,
  type NextTaskInput,
  type NextTaskOutput,
  type PostProgressInput,
  type PostProgressOutput,
  type ProposeDecisionOutput,
  type ProposeDecisionRecordInput,
  type Receipt,
  type Release,
  type ReleaseStatus,
  type ReleaseTaskInput,
  type ReleaseTaskOutput,
  type RequestReviewInput,
  type RequestReviewOutput,
  type ReviewCardInput,
  type ReviewCardResult,
  type SaveIdempotencyRecordInput,
  type SendBackFeedbackInput,
  type SendBackFeedbackResult,
  type Store,
  type SweepExpiredLeasesResult,
  type UpdateCardInput,
  type UpdateCardResult,
  type UpdateDecisionInput,
  type UpdateReleaseInput,
  type UpsertAgentInput,
  type UpsertBoardMetaInput,
  type UpsertDepartmentInput,
} from '@bates/core';
import {
  ArtifactStorage,
  SESSION_COOKIE_NAME,
  createBatesServer,
  createSessionCookieValue,
  formatSessionCookieHeader,
  isLanOrPrivateHostname,
  normalizeHttpOrigin,
  requiresBearerAuth,
  resolveStaticUiBuildId,
  validateBearerToken,
  validateHostHeader,
  validateOriginHeader,
  verifySessionCookieHeader,
  type BatesServer,
} from './index.js';

/**
 * Clean local in-memory Store implementation for testing @bates/server
 * without coupling to @bates/core's SqliteStore implementation.
 */
class MemoryServerStore implements Store {
  private boardMeta: BoardMeta | null = null;
  private readonly cards = new Map<string, Card>();
  private readonly dependencies: CardDependency[] = [];
  private readonly leases = new Map<string, Lease>();
  private readonly receipts = new Map<string, Receipt>();
  private readonly artifacts = new Map<string, Artifact>();
  private readonly events: EventRecord[] = [];
  private readonly idempotencyRecords = new Map<string, IdempotencyRecord>();
  private readonly decisions = new Map<string, Decision>();
  private readonly releases = new Map<string, Release>();
  private readonly departments = new Map<string, Department>();
  private readonly agents = new Map<string, AgentIdentity>();
  private readonly exportHashes = new Map<string, ExportHashRecord>();
  private nextSeq = 1;
  private nextIdCounter = 1;

  private nowIso(): string {
    return new Date().toISOString();
  }

  private genId(prefix: string): string {
    return `${prefix}_${String(this.nextIdCounter++).padStart(4, '0')}`;
  }

  async close(): Promise<void> {
    return;
  }

  async getBoardMeta(): Promise<BoardMeta | null> {
    return this.boardMeta;
  }

  async upsertBoardMeta(
    input: UpsertBoardMetaInput,
    _actor: ActorContext,
  ): Promise<BoardMeta> {
    const now = this.nowIso();
    const meta: BoardMeta = {
      id: input.id ?? this.boardMeta?.id ?? 'default',
      name: input.name,
      description: input.description ?? '',
      config_json: input.config_json ?? '{}',
      created_at: this.boardMeta?.created_at ?? now,
      updated_at: now,
    };
    this.boardMeta = meta;
    return meta;
  }

  async getBoardSnapshot(query?: BoardSnapshotInput): Promise<BoardSnapshotOutput> {
    const allCards = Array.from(this.cards.values());
    const counts: Record<CardColumn, number> = {
      backlog: 0,
      ready: 0,
      in_progress: 0,
      review: 0,
      blocked: 0,
      done: 0,
      archived: 0,
    };
    for (const card of allCards) {
      counts[card.column] += 1;
    }

    let filtered = allCards;
    if (query?.department) {
      filtered = filtered.filter((c) => c.department === query.department);
    }
    if (query?.repo) {
      filtered = filtered.filter((c) => c.repo === query.repo);
    }
    if (query?.target_release) {
      filtered = filtered.filter((c) => c.target_release === query.target_release);
    }
    if (query?.columns && query.columns.length > 0) {
      const colSet = new Set(query.columns);
      filtered = filtered.filter((c) => colSet.has(c.column));
    } else if (query?.include_done === false) {
      filtered = filtered.filter((c) => c.column !== 'done' && c.column !== 'archived');
    }

    const limit = query?.limit ?? filtered.length;
    const truncated = filtered.length > limit;
    const sliced = filtered.slice(0, limit);

    return {
      counts,
      cards: sliced.map((c) => ({
        id: c.id,
        title: c.title,
        column: c.column,
        priority: c.priority,
        rank: c.rank,
        department: c.department,
        repo: c.repo,
        target_release: c.target_release,
        semver_bump: c.semver_bump,
        version: c.version,
        blocked_by: [],
        active_lease_agent_id: null,
      })),
      ready_count: counts.ready,
      active_agents: Array.from(this.agents.values()).map((a) => ({
        id: a.id,
        display_name: a.display_name,
        department_id: a.department_id,
        status: a.status,
        current_card_id: a.current_card_id,
      })),
      latest_event_seq: this.events.at(-1)?.seq ?? 0,
      truncated,
    };
  }

  async createCard(
    input: CreateCardInput,
    actor: ActorContext,
  ): Promise<CreateCardResult> {
    const now = this.nowIso();
    const id = input.id ?? this.genId('card');
    if (this.cards.has(id)) {
      throw errors.validation(`Card "${id}" already exists`);
    }
    const card: Card = {
      id,
      title: input.title,
      description: input.description ?? '',
      column: input.column ?? 'ready',
      priority: input.priority ?? 'P1',
      rank: input.rank ?? `000${String(this.cards.size + 1)}`,
      department: input.department ?? null,
      repo: input.repo ?? null,
      branch: input.branch ?? null,
      worktree_path: input.worktree_path ?? null,
      pr_url: input.pr_url ?? null,
      target_release: input.target_release ?? null,
      semver_bump: input.semver_bump ?? 'none',
      version: 1,
      reclaim_count: 0,
      max_reclaims: input.max_reclaims ?? 3,
      tags: input.tags ?? [],
      metadata_json: input.metadata_json ?? '{}',
      created_at: now,
      updated_at: now,
    };
    this.cards.set(id, card);

    const dependsOn = input.depends_on ?? [];
    for (const depId of dependsOn) {
      this.dependencies.push({
        card_id: id,
        depends_on_id: depId,
        created_at: now,
      });
    }

    const event = await this.appendEvent({
      event_type: EVENT_TYPES.CARD_CREATED,
      entity_type: 'card',
      entity_id: id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: null,
      after_json: JSON.stringify(card),
      payload_json: JSON.stringify({ title: card.title, column: card.column }),
      created_at: now,
    });

    return { card, depends_on: dependsOn, event };
  }

  async getCard(id: string): Promise<Card | null> {
    return this.cards.get(id) ?? null;
  }

  async getCardOrThrow(id: string): Promise<Card> {
    const card = this.cards.get(id);
    if (!card) {
      throw errors.notFound(`Card "${id}" not found`, { card_id: id });
    }
    return card;
  }

  async listCards(filter?: ListCardsFilter): Promise<Card[]> {
    let result = Array.from(this.cards.values());
    if (filter?.column) {
      result = result.filter((c) => c.column === filter.column);
    }
    if (filter?.columns && filter.columns.length > 0) {
      const set = new Set(filter.columns);
      result = result.filter((c) => set.has(c.column));
    }
    if (filter?.department) {
      result = result.filter((c) => c.department === filter.department);
    }
    if (filter?.repo) {
      result = result.filter((c) => c.repo === filter.repo);
    }
    if (filter?.target_release) {
      result = result.filter((c) => c.target_release === filter.target_release);
    }
    if (filter?.priority) {
      result = result.filter((c) => c.priority === filter.priority);
    }
    if (filter?.limit !== undefined) {
      result = result.slice(0, filter.limit);
    }
    return result;
  }

  async updateCard(
    input: UpdateCardInput,
    actor: ActorContext,
  ): Promise<UpdateCardResult> {
    const existing = await this.getCardOrThrow(input.id);
    if (existing.version !== input.expected_version) {
      throw errors.versionConflict(
        `Version conflict on card "${input.id}": expected ${String(input.expected_version)}, actual ${String(existing.version)}`,
        {
          card_id: input.id,
          expected_version: input.expected_version,
          actual_version: existing.version,
        },
      );
    }

    const now = this.nowIso();
    const updated: Card = {
      ...existing,
      title: input.title ?? existing.title,
      description: input.description ?? existing.description,
      column: input.column ?? existing.column,
      priority: input.priority ?? existing.priority,
      rank: input.rank ?? existing.rank,
      department: input.department !== undefined ? input.department : existing.department,
      repo: input.repo !== undefined ? input.repo : existing.repo,
      branch: input.branch !== undefined ? input.branch : existing.branch,
      worktree_path:
        input.worktree_path !== undefined ? input.worktree_path : existing.worktree_path,
      pr_url: input.pr_url !== undefined ? input.pr_url : existing.pr_url,
      target_release:
        input.target_release !== undefined
          ? input.target_release
          : existing.target_release,
      semver_bump: input.semver_bump ?? existing.semver_bump,
      max_reclaims: input.max_reclaims ?? existing.max_reclaims,
      tags: input.tags ?? existing.tags,
      metadata_json: input.metadata_json ?? existing.metadata_json,
      version: existing.version + 1,
      updated_at: now,
    };
    this.cards.set(input.id, updated);

    const eventType =
      input.column !== undefined && input.column !== existing.column
        ? EVENT_TYPES.CARD_MOVED
        : EVENT_TYPES.CARD_UPDATED;

    const event = await this.appendEvent({
      event_type: eventType,
      entity_type: 'card',
      entity_id: input.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
      payload_json: JSON.stringify({
        version: updated.version,
        column: updated.column,
      }),
      created_at: now,
    });

    return { card: updated, event };
  }

  async deleteCard(
    id: string,
    expected_version: number,
    actor: ActorContext,
  ): Promise<{ deleted: true; event: EventRecord }> {
    const existing = await this.getCardOrThrow(id);
    if (existing.version !== expected_version) {
      throw errors.versionConflict('Version conflict on deleteCard');
    }
    this.cards.delete(id);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.CARD_DELETED,
      entity_type: 'card',
      entity_id: id,
      actor,
      before_json: JSON.stringify(existing),
      after_json: null,
    });
    return { deleted: true, event };
  }

  async addDependency(
    _input: AddDependencyInput,
    _actor: ActorContext,
  ): Promise<{ dependency: CardDependency; event: EventRecord }> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async removeDependency(
    _cardId: string,
    _dependsOnId: string,
    _actor: ActorContext,
  ): Promise<{ removed: boolean; event: EventRecord | null }> {
    return { removed: false, event: null };
  }

  async listDependencies(cardId?: string): Promise<CardDependency[]> {
    return cardId
      ? this.dependencies.filter((d) => d.card_id === cardId)
      : [...this.dependencies];
  }

  async getBlockedBy(_cardId: string): Promise<string[]> {
    return [];
  }

  async computeReady(_options?: ComputeReadyOptions): Promise<Card[]> {
    return Array.from(this.cards.values()).filter((c) => c.column === 'ready');
  }

  async nextTask(_input: NextTaskInput): Promise<NextTaskOutput> {
    return {
      candidates: [],
      total_ready: 0,
      wip_status: { current: 0, limit: null, exceeded: false },
    };
  }

  async claimCard(
    _input: ClaimTaskInput,
    _actor: ActorContext,
  ): Promise<ClaimTaskOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async heartbeatLease(
    _input: HeartbeatInput,
    _actor: ActorContext,
  ): Promise<HeartbeatOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async postProgress(
    _input: PostProgressInput,
    _actor: ActorContext,
  ): Promise<PostProgressOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async commentOnCard(
    _input: CommentCardInput,
    _actor: ActorContext,
  ): Promise<CommentOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async listCardComments(
    cardId: string,
    sinceSeq?: number,
  ): Promise<CardComment[]> {
    if (!this.cards.has(cardId)) {
      throw errors.notFound(`Card not found: ${cardId}`);
    }
    return this.events
      .filter(
        (e) =>
          e.entity_type === 'card' &&
          e.entity_id === cardId &&
          e.event_type === EVENT_TYPES.CARD_COMMENTED &&
          (sinceSeq === undefined || e.seq > sinceSeq),
      )
      .map((e) => {
        const payload = JSON.parse(e.payload_json) as {
          body?: string;
          kind?: CardComment['kind'];
        };
        return {
          id: e.id,
          card_id: e.entity_id,
          author_type: e.actor_type,
          author_id: e.actor_id,
          body: payload.body ?? '',
          kind: payload.kind ?? 'note',
          event_seq: e.seq,
          created_at: e.created_at,
        };
      });
  }

  async sendBackWithFeedback(
    _input: SendBackFeedbackInput,
    _actor: ActorContext,
  ): Promise<SendBackFeedbackResult> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async reviewCard(
    _input: ReviewCardInput,
    _actor: ActorContext,
  ): Promise<ReviewCardResult> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async requestReview(
    _input: RequestReviewInput,
    _actor: ActorContext,
  ): Promise<RequestReviewOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async completeCard(
    _input: CompleteTaskInput,
    _actor: ActorContext,
  ): Promise<CompleteTaskOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async releaseCard(
    _input: ReleaseTaskInput,
    _actor: ActorContext,
  ): Promise<ReleaseTaskOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async sweepExpiredLeases(): Promise<SweepExpiredLeasesResult> {
    return {
      expired_lease_ids: [],
      requeued_card_ids: [],
      dead_lettered_card_ids: [],
      events: [],
    };
  }

  async getActiveLease(cardId: string): Promise<Lease | null> {
    return (
      Array.from(this.leases.values()).find(
        (l) => l.card_id === cardId && l.status === 'active',
      ) ?? null
    );
  }

  async listLeases(filter?: ListLeasesFilter): Promise<Lease[]> {
    let result = Array.from(this.leases.values());
    if (filter?.card_id) {
      result = result.filter((l) => l.card_id === filter.card_id);
    }
    return result;
  }

  seedReceipt(receipt: Receipt): void {
    this.receipts.set(receipt.id, receipt);
  }

  async getReceipt(id: string): Promise<Receipt | null> {
    return this.receipts.get(id) ?? null;
  }

  async listReceipts(cardId?: string): Promise<Receipt[]> {
    const all = Array.from(this.receipts.values());
    return cardId ? all.filter((r) => r.card_id === cardId) : all;
  }

  async createArtifact(
    input: CreateArtifactInput,
    actor: ActorContext,
  ): Promise<{ artifact: Artifact; event: EventRecord }> {
    const now = this.nowIso();
    const id = input.id ?? this.genId('art');
    const artifact: Artifact = {
      id,
      card_id: input.card_id,
      agent_id: input.agent_id,
      kind: input.kind,
      mime_type: input.mime_type,
      sha256: input.sha256,
      byte_size: input.byte_size,
      storage_path: input.storage_path,
      label: input.label ?? null,
      created_at: now,
    };
    this.artifacts.set(id, artifact);

    const event = await this.appendEvent({
      event_type: EVENT_TYPES.ARTIFACT_CREATED,
      entity_type: 'artifact',
      entity_id: id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: null,
      after_json: JSON.stringify(artifact),
      payload_json: JSON.stringify({
        card_id: artifact.card_id,
        sha256: artifact.sha256,
        mime_type: artifact.mime_type,
      }),
      created_at: now,
    });

    return { artifact, event };
  }

  seedUnsafeArtifact(artifact: Artifact): void {
    this.artifacts.set(artifact.id, artifact);
  }

  async getArtifact(id: string): Promise<Artifact | null> {
    return this.artifacts.get(id) ?? null;
  }

  async listArtifacts(cardId?: string): Promise<Artifact[]> {
    const all = Array.from(this.artifacts.values());
    return cardId ? all.filter((a) => a.card_id === cardId) : all;
  }

  async appendEvent(input: AppendEventInput): Promise<EventRecord> {
    const seq = this.nextSeq++;
    const record: EventRecord = {
      seq,
      id: input.id ?? this.genId('evt'),
      event_type: input.event_type,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      actor_type: input.actor.actor_type,
      actor_id: input.actor.actor_id,
      agent_model: input.actor.agent_model ?? null,
      session_id: input.actor.session_id ?? null,
      idempotency_key: input.idempotency_key ?? null,
      before_json: input.before_json ?? null,
      after_json: input.after_json ?? null,
      payload_json: input.payload_json ?? '{}',
      created_at: input.created_at ?? this.nowIso(),
    };
    this.events.push(record);
    return record;
  }

  async listEventsSince(sinceSeq: number, limit?: number): Promise<EventRecord[]> {
    const matched = this.events.filter((e) => e.seq > sinceSeq);
    return limit !== undefined ? matched.slice(0, limit) : matched;
  }

  async listEvents(filter?: ListEventsFilter): Promise<EventRecord[]> {
    let result = [...this.events];
    if (filter?.since_seq !== undefined) {
      const since = filter.since_seq;
      result = result.filter((e) => e.seq > since);
    }
    if (filter?.entity_type) {
      result = result.filter((e) => e.entity_type === filter.entity_type);
    }
    if (filter?.entity_id) {
      result = result.filter((e) => e.entity_id === filter.entity_id);
    }
    if (filter?.event_type) {
      result = result.filter((e) => e.event_type === filter.event_type);
    }
    if (filter?.limit !== undefined) {
      result = result.slice(0, filter.limit);
    }
    return result;
  }

  async getLatestEventSeq(): Promise<number> {
    return this.events.at(-1)?.seq ?? 0;
  }

  async getIdempotencyRecord(
    idempotencyKey: string,
    toolName: string,
  ): Promise<IdempotencyRecord | null> {
    return this.idempotencyRecords.get(`${toolName}:${idempotencyKey}`) ?? null;
  }

  async saveIdempotencyRecord(record: SaveIdempotencyRecordInput): Promise<void> {
    this.idempotencyRecords.set(`${record.tool_name}:${record.idempotency_key}`, {
      idempotency_key: record.idempotency_key,
      tool_name: record.tool_name,
      actor_id: record.actor_id,
      request_hash: record.request_hash ?? null,
      response_json: record.response_json,
      created_at: record.created_at ?? this.nowIso(),
    });
  }

  async proposeDecision(
    input: ProposeDecisionRecordInput,
    actor: ActorContext,
  ): Promise<ProposeDecisionOutput> {
    const now = this.nowIso();
    const id = input.id ?? this.genId('dec');
    const decision: Decision = {
      id,
      title: input.title,
      rationale: input.rationale,
      scope: input.scope,
      scope_target: input.scope_target ?? null,
      rule_kind: input.rule_kind,
      rule_key: input.rule_key,
      rule_value: input.rule_value,
      status: 'proposed',
      conflicts_with_id: null,
      review_after: input.review_after ?? null,
      source_hash: input.source_hash ?? null,
      proposed_by_actor_type: actor.actor_type,
      proposed_by_actor_id: actor.actor_id,
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    this.decisions.set(id, decision);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.DECISION_PROPOSED,
      entity_type: 'decision',
      entity_id: id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: null,
      after_json: JSON.stringify(decision),
      payload_json: JSON.stringify({ status: decision.status }),
      created_at: now,
    });
    return {
      decision,
      conflicts_with: null,
      conflict_card_id: null,
      event_seq: event.seq,
    };
  }

  async getDecision(id: string): Promise<Decision | null> {
    return this.decisions.get(id) ?? null;
  }

  async listDecisions(filter?: ListDecisionsFilter): Promise<Decision[]> {
    let result = Array.from(this.decisions.values());
    if (filter?.status !== undefined) {
      result = result.filter((d) => d.status === filter.status);
    }
    if (filter?.scope !== undefined) {
      result = result.filter((d) => d.scope === filter.scope);
    }
    if (filter?.scope_target !== undefined) {
      result = result.filter((d) => d.scope_target === filter.scope_target);
    }
    if (filter?.rule_key !== undefined) {
      result = result.filter((d) => d.rule_key === filter.rule_key);
    }
    return result;
  }

  async updateDecision(
    input: UpdateDecisionInput,
    actor: ActorContext,
  ): Promise<{ decision: Decision; event: EventRecord }> {
    const existing = this.decisions.get(input.id);
    if (!existing) {
      throw errors.notFound(`Decision not found: ${input.id}`, {
        decision_id: input.id,
      });
    }
    if (existing.version !== input.expected_version) {
      throw errors.versionConflict(
        `Decision '${input.id}' version mismatch: expected ${String(input.expected_version)}, actual ${String(existing.version)}`,
        {
          decision_id: input.id,
          expected_version: input.expected_version,
          actual_version: existing.version,
        },
      );
    }
    const now = this.nowIso();
    const nextStatus = input.status ?? existing.status;
    const updated: Decision = {
      ...existing,
      title: input.title ?? existing.title,
      rationale: input.rationale ?? existing.rationale,
      status: nextStatus,
      conflicts_with_id:
        input.conflicts_with_id !== undefined
          ? input.conflicts_with_id
          : existing.conflicts_with_id,
      review_after:
        input.review_after !== undefined ? input.review_after : existing.review_after,
      source_hash:
        input.source_hash !== undefined ? input.source_hash : existing.source_hash,
      approved_by:
        input.approved_by !== undefined ? input.approved_by : existing.approved_by,
      approved_at:
        input.approved_at !== undefined ? input.approved_at : existing.approved_at,
      version: existing.version + 1,
      updated_at: now,
    };
    this.decisions.set(input.id, updated);

    let eventType: string = EVENT_TYPES.DECISION_PROPOSED;
    if (nextStatus === 'active') {
      eventType = EVENT_TYPES.DECISION_APPROVED;
    } else if (nextStatus === 'retired') {
      eventType = EVENT_TYPES.DECISION_RETIRED;
    } else if (nextStatus === 'conflict') {
      eventType = EVENT_TYPES.DECISION_CONFLICT;
    }

    const event = await this.appendEvent({
      event_type: eventType,
      entity_type: 'decision',
      entity_id: updated.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
      payload_json: JSON.stringify({ status: updated.status }),
      created_at: now,
    });
    return { decision: updated, event };
  }

  async getPolicy(_query?: GetPolicyInput): Promise<GetPolicyOutput> {
    return { rules: [], source_hash: null, truncated: false };
  }

  seedRelease(release: Release): void {
    this.releases.set(release.id, release);
  }

  async createRelease(
    input: CreateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const dup = Array.from(this.releases.values()).find(
      (r) => r.version === input.version,
    );
    if (dup) {
      throw errors.versionConflict(
        `Release version '${input.version}' already exists`,
        { version: input.version, existing_release_id: dup.id },
      );
    }

    const now = this.nowIso();
    const release: Release = {
      id: input.id ?? this.genId('rel'),
      version: input.version,
      bump: input.bump,
      theme: input.theme ?? '',
      status: input.status ?? 'planned',
      changelog_md: input.changelog_md ?? '',
      confirmed_by: input.confirmed_by ?? null,
      confirmed_at: input.confirmed_at ?? null,
      tag_name: input.tag_name ?? null,
      created_at: now,
      updated_at: now,
    };
    this.releases.set(release.id, release);

    const event = await this.appendEvent({
      event_type: EVENT_TYPES.RELEASE_CREATED,
      entity_type: 'release',
      entity_id: release.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: null,
      after_json: JSON.stringify(release),
      payload_json: JSON.stringify({ version: release.version, bump: release.bump }),
      created_at: now,
    });
    return { release, event };
  }

  async getRelease(id: string): Promise<Release | null> {
    return this.releases.get(id) ?? null;
  }

  async listReleases(status?: ReleaseStatus): Promise<Release[]> {
    const all = Array.from(this.releases.values());
    return status !== undefined ? all.filter((r) => r.status === status) : all;
  }

  async updateRelease(
    input: UpdateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const existing = this.releases.get(input.id);
    if (!existing) {
      throw errors.notFound(`Release not found: ${input.id}`, {
        release_id: input.id,
      });
    }

    const now = this.nowIso();
    const nextStatus = input.status ?? existing.status;
    const updated: Release = {
      ...existing,
      version: input.version ?? existing.version,
      bump: input.bump ?? existing.bump,
      theme: input.theme ?? existing.theme,
      status: nextStatus,
      changelog_md: input.changelog_md ?? existing.changelog_md,
      confirmed_by:
        input.confirmed_by !== undefined ? input.confirmed_by : existing.confirmed_by,
      confirmed_at:
        input.confirmed_at !== undefined ? input.confirmed_at : existing.confirmed_at,
      tag_name: input.tag_name !== undefined ? input.tag_name : existing.tag_name,
      updated_at: now,
    };
    this.releases.set(updated.id, updated);

    let eventType: string = EVENT_TYPES.RELEASE_CREATED;
    if (nextStatus === 'proposed') {
      eventType = EVENT_TYPES.RELEASE_PROPOSED;
    } else if (nextStatus === 'shipped') {
      eventType = EVENT_TYPES.RELEASE_SHIPPED;
    }

    const event = await this.appendEvent({
      event_type: eventType,
      entity_type: 'release',
      entity_id: updated.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
      payload_json: JSON.stringify({
        version: updated.version,
        status: updated.status,
      }),
      created_at: now,
    });
    return { release: updated, event };
  }

  async upsertDepartment(
    input: UpsertDepartmentInput,
    actor: ActorContext,
  ): Promise<{ department: Department; event: EventRecord }> {
    const existing = this.departments.get(input.id) ?? null;
    const now = this.nowIso();
    const department: Department = {
      id: input.id,
      name: input.name,
      hue: input.hue,
      wip_limit: input.wip_limit ?? existing?.wip_limit ?? 0,
      model_policy_json: input.model_policy_json ?? existing?.model_policy_json ?? '{}',
      budget_cap_usd:
        input.budget_cap_usd !== undefined
          ? input.budget_cap_usd
          : (existing?.budget_cap_usd ?? null),
      room_zone_json: input.room_zone_json ?? existing?.room_zone_json ?? '{}',
      created_at: existing?.created_at ?? now,
    };
    this.departments.set(department.id, department);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.DEPARTMENT_UPSERTED,
      entity_type: 'department',
      entity_id: department.id,
      actor,
      before_json: existing ? JSON.stringify(existing) : null,
      after_json: JSON.stringify(department),
      payload_json: JSON.stringify({ id: department.id, wip_limit: department.wip_limit }),
      created_at: now,
    });
    return { department, event };
  }

  async getDepartment(id: string): Promise<Department | null> {
    return this.departments.get(id) ?? null;
  }

  async listDepartments(): Promise<Department[]> {
    return Array.from(this.departments.values());
  }

  async upsertAgent(input: UpsertAgentInput): Promise<AgentIdentity> {
    const agent: AgentIdentity = {
      id: input.id,
      display_name: input.display_name,
      department_id: input.department_id ?? null,
      seat_id: input.seat_id ?? null,
      avatar_seed: input.avatar_seed,
      avatar_config_json: input.avatar_config_json ?? '{}',
      status: input.status ?? 'idle',
      current_card_id: input.current_card_id ?? null,
      latest_artifact_id: input.latest_artifact_id ?? null,
      last_seen_at: input.last_seen_at ?? this.nowIso(),
    };
    this.agents.set(agent.id, agent);
    return agent;
  }

  async getAgent(id: string): Promise<AgentIdentity | null> {
    return this.agents.get(id) ?? null;
  }

  async listAgents(): Promise<AgentIdentity[]> {
    return Array.from(this.agents.values());
  }

  async getExportHash(relPath: string): Promise<ExportHashRecord | null> {
    return this.exportHashes.get(relPath) ?? null;
  }

  async listExportHashes(): Promise<ExportHashRecord[]> {
    return Array.from(this.exportHashes.values());
  }

  async setExportHash(record: ExportHashRecord): Promise<void> {
    this.exportHashes.set(record.rel_path, record);
  }

  async deleteExportHash(relPath: string): Promise<void> {
    this.exportHashes.delete(relPath);
  }
}

interface RawHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function sendRawRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

interface SseFrame {
  id: string | null;
  event: string | null;
  data: string;
}

function parseSseFrames(chunkText: string): SseFrame[] {
  const frames: SseFrame[] = [];
  const blocks = chunkText.split('\n\n');
  for (const block of blocks) {
    const trimmed = block.trim();
    if (trimmed.length === 0 || trimmed.startsWith(':')) {
      continue;
    }
    let id: string | null = null;
    let event: string | null = null;
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('id:')) {
        id = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      frames.push({ id, event, data: dataLines.join('\n') });
    }
  }
  return frames;
}

describe('@bates/server', () => {
  const servers: BatesServer[] = [];
  const tempDirs: string[] = [];

  async function createTestServer(overrides?: {
    host?: string;
    allowNonLoopback?: boolean;
    allowedHosts?: ReadonlyArray<string>;
    requireAuthRead?: boolean;
    maxBodyBytes?: number;
    qrHost?: string;
    qrHandoffTtlMs?: number;
    bearerToken?: string;
    maxArtifactBytes?: number;
    keepaliveIntervalMs?: number;
    staticDir?: string;
    defaultRepoPath?: string;
    mcpHandler?: (
      req: http.IncomingMessage,
      res: http.ServerResponse,
    ) => Promise<void>;
  }): Promise<{
    srv: BatesServer;
    store: MemoryServerStore;
    port: number;
    token: string;
    artifactsDir: string;
  }> {
    const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-srv-'));
    tempDirs.push(artifactsDir);
    const store = new MemoryServerStore();
    const srv = createBatesServer({
      store,
      artifactsDir,
      host: overrides?.host ?? '127.0.0.1',
      port: 0,
      allowNonLoopback: overrides?.allowNonLoopback,
      allowedHosts: overrides?.allowedHosts,
      requireAuthRead: overrides?.requireAuthRead,
      maxBodyBytes: overrides?.maxBodyBytes,
      qrHost: overrides?.qrHost,
      qrHandoffTtlMs: overrides?.qrHandoffTtlMs,
      bearerToken: overrides?.bearerToken,
      maxArtifactBytes: overrides?.maxArtifactBytes,
      keepaliveIntervalMs: overrides?.keepaliveIntervalMs ?? 5000,
      mcpHandler: overrides?.mcpHandler,
      staticDir: overrides?.staticDir,
      defaultRepoPath: overrides?.defaultRepoPath,
    });
    servers.push(srv);
    const addr = await srv.start();
    return {
      srv,
      store,
      port: addr.port,
      token: srv.getToken(),
      artifactsDir,
    };
  }

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await s.stop();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  describe('security guards (DNS-rebinding, CSRF, Bearer auth)', () => {
    it('rejects non-loopback bind host unless explicitly allowed', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-bind-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();

      expect(() =>
        createBatesServer({
          store,
          artifactsDir,
          host: '0.0.0.0',
        }),
      ).toThrowError(/non-loopback/i);
    });

    it('validates Host, Origin, and Bearer token unit helpers strictly', () => {
      expect(validateHostHeader('localhost:3000', [3000])).toEqual({
        hostname: 'localhost',
        port: 3000,
      });
      expect(validateHostHeader('127.0.0.1')).toEqual({
        hostname: '127.0.0.1',
        port: null,
      });
      expect(validateHostHeader('[::1]:8765', [8765])).toEqual({
        hostname: '[::1]',
        port: 8765,
      });

      expect(() => validateHostHeader('evil.attacker')).toThrowError();
      expect(() => validateHostHeader('127.0.0.1.nip.io:3000')).toThrowError();
      expect(() => validateHostHeader('localhost:9999', [3000])).toThrowError();

      expect(() => validateOriginHeader(undefined, 'GET')).not.toThrow();
      expect(() =>
        validateOriginHeader('http://localhost:5173', 'POST'),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('http://127.0.0.1:4173', 'POST'),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('http://[::1]:5173', 'POST'),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('http://evil.attacker', 'POST'),
      ).toThrowError();
      expect(() => validateOriginHeader('null', 'POST')).toThrowError();

      expect(() =>
        validateBearerToken('Bearer secret-token', 'secret-token'),
      ).not.toThrow();
      expect(() => validateBearerToken(undefined, 'secret-token')).toThrowError();
      expect(() =>
        validateBearerToken('Bearer wrong-token', 'secret-token'),
      ).toThrowError();
    });

    it('enforces Host/Origin 403 FORBIDDEN_ORIGIN and Bearer 401 UNAUTHORIZED over HTTP', async () => {
      const { port, token } = await createTestServer({ bearerToken: 'test-token-123' });

      // Host: evil.attacker -> 403 FORBIDDEN_ORIGIN
      const badHost = await sendRawRequest({
        port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: 'evil.attacker' },
      });
      expect(badHost.statusCode).toBe(403);
      expect(JSON.parse(badHost.body.toString('utf8')).error.code).toBe(
        'FORBIDDEN_ORIGIN',
      );

      // Host: 127.0.0.1.nip.io -> 403 FORBIDDEN_ORIGIN
      const nipIoHost = await sendRawRequest({
        port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: `127.0.0.1.nip.io:${String(port)}` },
      });
      expect(nipIoHost.statusCode).toBe(403);
      expect(JSON.parse(nipIoHost.body.toString('utf8')).error.code).toBe(
        'FORBIDDEN_ORIGIN',
      );

      // Origin: http://evil.attacker -> 403 FORBIDDEN_ORIGIN
      const badOrigin = await sendRawRequest({
        port,
        method: 'POST',
        path: '/api/cards',
        headers: {
          Host: `127.0.0.1:${String(port)}`,
          Origin: 'http://evil.attacker',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Should fail' }),
      });
      expect(badOrigin.statusCode).toBe(403);
      expect(JSON.parse(badOrigin.body.toString('utf8')).error.code).toBe(
        'FORBIDDEN_ORIGIN',
      );

      // POST /api/cards without token -> 401 UNAUTHORIZED
      const noAuthCard = await sendRawRequest({
        port,
        method: 'POST',
        path: '/api/cards',
        headers: {
          Host: `127.0.0.1:${String(port)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'No auth' }),
      });
      expect(noAuthCard.statusCode).toBe(401);
      expect(JSON.parse(noAuthCard.body.toString('utf8')).error.code).toBe(
        'UNAUTHORIZED',
      );

      // POST /api/cards with wrong token -> 401 UNAUTHORIZED
      const wrongAuthCard = await sendRawRequest({
        port,
        method: 'POST',
        path: '/api/cards',
        headers: {
          Host: `127.0.0.1:${String(port)}`,
          Authorization: 'Bearer wrong-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Wrong auth' }),
      });
      expect(wrongAuthCard.statusCode).toBe(401);
      expect(JSON.parse(wrongAuthCard.body.toString('utf8')).error.code).toBe(
        'UNAUTHORIZED',
      );

      // POST /mcp without token -> 401 UNAUTHORIZED
      const noAuthMcp = await sendRawRequest({
        port,
        method: 'POST',
        path: '/mcp',
        headers: { Host: `127.0.0.1:${String(port)}` },
        body: '{}',
      });
      expect(noAuthMcp.statusCode).toBe(401);
      expect(JSON.parse(noAuthMcp.body.toString('utf8')).error.code).toBe(
        'UNAUTHORIZED',
      );

      // POST /mcp with valid token when no handler mounted -> 501 JSON
      const authedMcp = await sendRawRequest({
        port,
        method: 'POST',
        path: '/mcp',
        headers: {
          Host: `127.0.0.1:${String(port)}`,
          Authorization: `Bearer ${token}`,
        },
        body: '{}',
      });
      expect(authedMcp.statusCode).toBe(501);

      // GET /mcp and DELETE /mcp without token -> 401 UNAUTHORIZED
      const unauthedGetMcp = await sendRawRequest({
        port,
        method: 'GET',
        path: '/mcp',
        headers: { Host: `127.0.0.1:${String(port)}` },
      });
      expect(unauthedGetMcp.statusCode).toBe(401);

      const unauthedDeleteMcp = await sendRawRequest({
        port,
        method: 'DELETE',
        path: '/mcp',
        headers: { Host: `127.0.0.1:${String(port)}` },
      });
      expect(unauthedDeleteMcp.statusCode).toBe(401);
    });

    it('delegates authenticated /mcp requests to mounted mcpHandler', async () => {
      const { port, token } = await createTestServer({
        mcpHandler: async (req, res) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ handled: true, method: req.method }));
        },
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ handled: true, method: 'POST' });
    });
  });

  describe('Board & Cards REST routes', () => {
    it('supports health, card creation, board snapshot, receipts, and OCC 412 VERSION_CONFLICT', async () => {
      const { port, token, store } = await createTestServer();
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        ok: true,
        version: '0.1.0-dev',
        pid: process.pid,
      });

      const createRes = await fetch(`${baseUrl}/api/cards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Build server',
          description: 'Implement HTTP + SSE',
          priority: 'P0',
          department: 'core',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as CreateCardResult;
      expect(created.card.title).toBe('Build server');
      expect(created.card.version).toBe(1);
      expect(created.event.event_type).toBe('card.created');

      const boardRes = await fetch(`${baseUrl}/api/board`);
      expect(boardRes.status).toBe(200);
      const snapshot = (await boardRes.json()) as BoardSnapshotOutput;
      expect(snapshot.counts.ready).toBe(1);
      expect(snapshot.cards).toHaveLength(1);
      expect(snapshot.cards[0]?.id).toBe(created.card.id);

      const cardsRes = await fetch(`${baseUrl}/api/cards`);
      expect(cardsRes.status).toBe(200);
      const cards = (await cardsRes.json()) as Card[];
      expect(cards).toHaveLength(1);

      // Seed a receipt and verify GET /api/cards/:id/receipts
      const now = new Date().toISOString();
      store.seedReceipt({
        id: 'rcpt_1',
        card_id: created.card.id,
        agent_id: 'agent-1',
        lease_token: 1,
        branch: 'feat/t006-http-sse-server',
        commit_shas: ['abc123'],
        diffstat: '1 file changed',
        test_command: 'npm run test:run',
        test_exit_code: 0,
        test_output_tail: 'passed',
        artifact_ids: [],
        verification_mode: 'verified',
        verification_details: null,
        verified_at: now,
        created_at: now,
      });

      const receiptsRes = await fetch(
        `${baseUrl}/api/cards/${encodeURIComponent(created.card.id)}/receipts`,
      );
      expect(receiptsRes.status).toBe(200);
      const receipts = (await receiptsRes.json()) as Receipt[];
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.id).toBe('rcpt_1');

      // Valid PATCH increments version
      const patchOkRes = await fetch(
        `${baseUrl}/api/cards/${encodeURIComponent(created.card.id)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            expected_version: 1,
            column: 'in_progress',
          }),
        },
      );
      expect(patchOkRes.status).toBe(200);
      const patched = (await patchOkRes.json()) as UpdateCardResult;
      expect(patched.card.version).toBe(2);
      expect(patched.card.column).toBe('in_progress');

      // Stale expected_version returns 412 VERSION_CONFLICT
      const patchStaleRes = await fetch(
        `${baseUrl}/api/cards/${encodeURIComponent(created.card.id)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            expected_version: 1,
            title: 'Stale write',
          }),
        },
      );
      expect(patchStaleRes.status).toBe(412);
      const staleErr = (await patchStaleRes.json()) as {
        error: { code: string };
      };
      expect(staleErr.error.code).toBe('VERSION_CONFLICT');
    });

    it('supports POST /api/cards/:id/review with bearer auth guard, 200 approve/deny, 403/412 conflicts, and SSE broadcast', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-review-http-'));
      tempDirs.push(artifactsDir);
      const sqliteStore = new SqliteStore(':memory:');
      const srv = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        keepaliveIntervalMs: 50,
      });
      servers.push(srv);
      const addr = await srv.start();
      const baseUrl = addr.url;
      const token = srv.getToken();

      const userActor: ActorContext = { actor_type: 'user', actor_id: 'operator-1' };
      const agentActor: ActorContext = {
        actor_type: 'agent',
        actor_id: 'core-engineer',
        session_id: 'sess_http_rev',
      };

      await sqliteStore.createCard(
        { id: 'c_http_rev', title: 'HTTP Review Card', column: 'ready', department: 'core' },
        userActor,
      );
      const claim = await sqliteStore.claimCard(
        { card_id: 'c_http_rev', agent_id: 'core-engineer', session_id: 'sess_http_rev' },
        agentActor,
      );

      // 401 when unauthenticated
      const unauthRes = await fetch(`${baseUrl}/api/cards/c_http_rev/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
      });
      expect(unauthRes.status).toBe(401);

      // 403 POLICY_DENIED when card is not in review
      const wrongColRes = await fetch(`${baseUrl}/api/cards/c_http_rev/review`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ decision: 'approve' }),
      });
      expect(wrongColRes.status).toBe(403);
      expect(((await wrongColRes.json()) as { error: { code: string } }).error.code).toBe(
        'POLICY_DENIED',
      );

      // Move card to review
      const revReq = await sqliteStore.requestReview(
        {
          card_id: 'c_http_rev',
          agent_id: 'core-engineer',
          session_id: 'sess_http_rev',
          lease_token: claim.lease_token,
          summary: 'Ready for HTTP review',
        },
        agentActor,
      );

      // Subscribe to SSE stream starting after revReq.event_seq
      const abort = new AbortController();
      const sseRes = await fetch(
        `${baseUrl}/api/events?since_seq=${String(revReq.event_seq)}`,
        { signal: abort.signal },
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // 412 VERSION_CONFLICT on stale expected_version
      const staleRes = await fetch(`${baseUrl}/api/cards/c_http_rev/review`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          decision: 'approve',
          expected_version: revReq.version - 1,
        }),
      });
      expect(staleRes.status).toBe(412);

      // 200 approve
      const approveRes = await fetch(`${baseUrl}/api/cards/c_http_rev/review`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          decision: 'approve',
          note: 'Looks great over HTTP',
          expected_version: revReq.version,
        }),
      });
      expect(approveRes.status).toBe(200);
      const approved = (await approveRes.json()) as ReviewCardResult;
      expect(approved.verdict).toBe('approved');
      expect(approved.card.column).toBe('review');
      expect(approved.comment.body).toBe('[APPROVED] Looks great over HTTP');

      // 200 deny (releases lease when release_lease: true)
      const denyRes = await fetch(`${baseUrl}/api/cards/c_http_rev/review`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          decision: 'deny',
          note: 'Needs follow-up',
          release_lease: true,
          expected_version: approved.card.version,
        }),
      });
      expect(denyRes.status).toBe(200);
      const denied = (await denyRes.json()) as ReviewCardResult;
      expect(denied.verdict).toBe('denied');
      expect(denied.card.column).toBe('ready');
      expect(denied.comment.body).toBe('[DENIED] Needs follow-up');

      // Verify SSE broadcast delivered card.review_approved, card.review_denied, and card.moved
      let sseBuf = '';
      let frames: SseFrame[] = [];
      const deadline = Date.now() + 3000;
      while (
        Date.now() < deadline &&
        (!frames.some((f) => f.event === 'card.review_approved') ||
          !frames.some((f) => f.event === 'card.review_denied') ||
          !frames.some((f) => f.event === 'card.moved'))
      ) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        sseBuf += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuf);
      }
      abort.abort();
      await reader.cancel().catch(() => undefined);

      expect(frames.some((f) => f.event === 'card.review_approved')).toBe(true);
      expect(frames.some((f) => f.event === 'card.review_denied')).toBe(true);
      expect(frames.some((f) => f.event === 'card.moved')).toBe(true);

      await sqliteStore.close();
    });

    it('supports POST /api/cards/:id/release with bearer auth guard, 200 force-release of active/expired leases, 412 OCC, and SSE broadcast', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-release-http-'));
      tempDirs.push(artifactsDir);
      const sqliteStore = new SqliteStore(':memory:');
      const srv = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        keepaliveIntervalMs: 50,
        walPollIntervalMs: 0,
        leaseSweepIntervalMs: 0,
      });
      servers.push(srv);
      const addr = await srv.start();
      const baseUrl = addr.url;
      const token = srv.getToken();

      const userActor: ActorContext = { actor_type: 'user', actor_id: 'operator-1' };
      const agentActor: ActorContext = {
        actor_type: 'agent',
        actor_id: 'core-engineer',
        session_id: 'sess_http_rel',
      };

      await sqliteStore.createCard(
        { id: 'c_http_rel_active', title: 'Active Lease Card', column: 'ready', department: 'core' },
        userActor,
      );
      const activeClaim = await sqliteStore.claimCard(
        { card_id: 'c_http_rel_active', agent_id: 'core-engineer', session_id: 'sess_http_rel' },
        agentActor,
      );

      // 401 when unauthenticated
      const unauthRes = await fetch(`${baseUrl}/api/cards/c_http_rel_active/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_column: 'ready' }),
      });
      expect(unauthRes.status).toBe(401);

      // 412 VERSION_CONFLICT on stale expected_version
      const staleRes = await fetch(`${baseUrl}/api/cards/c_http_rel_active/release`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expected_version: activeClaim.version - 1 }),
      });
      expect(staleRes.status).toBe(412);

      // Subscribe to SSE stream starting after activeClaim.event_seq
      const abort = new AbortController();
      const sseRes = await fetch(
        `${baseUrl}/api/events?since_seq=${String(activeClaim.event_seq)}`,
        { signal: abort.signal },
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // 200 force-release active lease
      const releaseActiveRes = await fetch(`${baseUrl}/api/cards/c_http_rel_active/release`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target_column: 'ready',
          reason: 'Stuck worker cleared',
          expected_version: activeClaim.version,
        }),
      });
      expect(releaseActiveRes.status).toBe(200);
      const releasedActive = (await releaseActiveRes.json()) as {
        card_id: string;
        column: string;
        version: number;
        lease_token: number;
        event_seq: number;
      };
      expect(releasedActive.card_id).toBe('c_http_rel_active');
      expect(releasedActive.column).toBe('ready');
      expect(releasedActive.version).toBe(activeClaim.version + 1);
      expect(releasedActive.lease_token).toBe(activeClaim.lease_token);
      expect(releasedActive.event_seq).toBeGreaterThan(activeClaim.event_seq);
      expect(await sqliteStore.getActiveLease('c_http_rel_active')).toBeNull();

      // Create & claim a second card whose lease is already expired, then force-release it to blocked
      await sqliteStore.createCard(
        { id: 'c_http_rel_exp', title: 'Expired Lease Card', column: 'ready', department: 'core' },
        userActor,
      );
      const expiredClaim = await sqliteStore.claimCard(
        { card_id: 'c_http_rel_exp', agent_id: 'core-engineer', session_id: 'sess_http_rel_2' },
        { ...agentActor, session_id: 'sess_http_rel_2' },
      );
      const db = (sqliteStore as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
      db.prepare('UPDATE leases SET lease_expires_at = ? WHERE id = ?').run(
        '2020-01-01T00:00:00.000Z',
        expiredClaim.lease_id,
      );

      const releaseExpiredRes = await fetch(`${baseUrl}/api/cards/c_http_rel_exp/release`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target_column: 'blocked',
          reason: 'Operator paused expired task',
        }),
      });
      expect(releaseExpiredRes.status).toBe(200);
      const releasedExpired = (await releaseExpiredRes.json()) as {
        card_id: string;
        column: string;
        version: number;
        lease_token: number;
        event_seq: number;
      };
      expect(releasedExpired.card_id).toBe('c_http_rel_exp');
      expect(releasedExpired.column).toBe('blocked');
      expect(releasedExpired.lease_token).toBe(expiredClaim.lease_token);

      // Verify SSE broadcast delivered both card.released events
      let sseBuf = '';
      let frames: SseFrame[] = [];
      const deadline = Date.now() + 3000;
      while (
        Date.now() < deadline &&
        frames.filter((f) => f.event === 'card.released').length < 2
      ) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        sseBuf += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuf);
      }
      abort.abort();
      await reader.cancel().catch(() => undefined);

      const releasedFrames = frames.filter((f) => f.event === 'card.released');
      expect(releasedFrames.length).toBeGreaterThanOrEqual(2);
      expect(sseBuf).toContain('"entity_id":"c_http_rel_active"');
      expect(sseBuf).toContain('"entity_id":"c_http_rel_exp"');

      await sqliteStore.close();
    });

    it('supports GET /api/agents?include_offline, POST /api/agents/:id/offline, POST /api/agents/retire-idle, and background idle sweeps', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-agents-http-'));
      tempDirs.push(artifactsDir);
      let currentTime = new Date('2026-12-16T14:00:00.000Z');
      const sqliteStore = new SqliteStore(':memory:', {
        now: () => currentTime,
        subagentIdleTtlSeconds: 600,
      });
      const srv = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        keepaliveIntervalMs: 50,
        walPollIntervalMs: 0,
        leaseSweepIntervalMs: 0,
      });
      servers.push(srv);
      const addr = await srv.start();
      const baseUrl = addr.url;
      const token = srv.getToken();

      const userActor: ActorContext = { actor_type: 'user', actor_id: 'operator-1' };
      await sqliteStore.createCard(
        { id: 'c_agent_active', title: 'Active card', column: 'ready' },
        userActor,
      );
      await sqliteStore.claimCard(
        { card_id: 'c_agent_active', agent_id: 'agent-working', session_id: 'sess_w' },
        { actor_type: 'agent', actor_id: 'agent-working', session_id: 'sess_w' },
      );
      await sqliteStore.upsertAgent(
        {
          id: 'agent-idle-1',
          display_name: 'Idle One',
          avatar_seed: 'agent-idle-1',
          status: 'idle',
          role: 'subagent',
          last_seen_at: '2026-12-16T13:59:00.000Z',
        },
        userActor,
      );
      await sqliteStore.upsertAgent(
        {
          id: 'agent-idle-2',
          display_name: 'Idle Two',
          avatar_seed: 'agent-idle-2',
          status: 'idle',
          role: 'subagent',
          last_seen_at: '2026-12-16T13:59:30.000Z',
        },
        userActor,
      );

      // Auth guards on mutating agent retirement routes
      const unauthSingle = await fetch(`${baseUrl}/api/agents/agent-idle-1/offline`, {
        method: 'POST',
      });
      expect(unauthSingle.status).toBe(401);

      const unauthBulk = await fetch(`${baseUrl}/api/agents/retire-idle`, {
        method: 'POST',
      });
      expect(unauthBulk.status).toBe(401);

      // 409 when trying to retire active/leased agent, 404 when missing
      const conflictRes = await fetch(`${baseUrl}/api/agents/agent-working/offline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(conflictRes.status).toBe(409);

      const notFoundRes = await fetch(`${baseUrl}/api/agents/does-not-exist/offline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(notFoundRes.status).toBe(404);

      const seqBefore = await sqliteStore.getLatestEventSeq();
      const abort = new AbortController();
      const sseRes = await fetch(
        `${baseUrl}/api/events?since_seq=${String(seqBefore)}`,
        { signal: abort.signal },
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // Retire single idle agent via POST /api/agents/:id/offline
      const retireOneRes = await fetch(`${baseUrl}/api/agents/agent-idle-1/offline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(retireOneRes.status).toBe(200);
      const retiredOne = (await retireOneRes.json()) as {
        agent: AgentIdentity;
        event: EventRecord | null;
      };
      expect(retiredOne.agent.id).toBe('agent-idle-1');
      expect(retiredOne.agent.status).toBe('offline');
      expect(retiredOne.event?.event_type).toBe(EVENT_TYPES.AGENT_OFFLINE);

      // Default GET /api/agents omits offline agents; include_offline=1 / true includes them
      const defaultAgentsRes = await fetch(`${baseUrl}/api/agents`);
      expect(defaultAgentsRes.status).toBe(200);
      const defaultAgentsBody = (await defaultAgentsRes.json()) as { agents: AgentIdentity[] };
      expect(defaultAgentsBody.agents.map((a) => a.id)).toEqual([
        'agent-working',
        'agent-idle-2',
      ]);

      const withOffline1 = await fetch(`${baseUrl}/api/agents?include_offline=1`);
      expect(withOffline1.status).toBe(200);
      const withOffline1Body = (await withOffline1.json()) as { agents: AgentIdentity[] };
      expect(withOffline1Body.agents.map((a) => a.id)).toContain('agent-idle-1');

      const withOfflineTrue = await fetch(`${baseUrl}/api/agents?include_offline=true`);
      expect(withOfflineTrue.status).toBe(200);
      const withOfflineTrueBody = (await withOfflineTrue.json()) as { agents: AgentIdentity[] };
      expect(withOfflineTrueBody.agents.map((a) => a.id)).toContain('agent-idle-1');

      // Retire remaining idle agents via POST /api/agents/retire-idle
      const retireIdleRes = await fetch(`${baseUrl}/api/agents/retire-idle`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(retireIdleRes.status).toBe(200);
      const retiredIdleBody = (await retireIdleRes.json()) as {
        retired_agent_ids: string[];
        events: EventRecord[];
      };
      expect(retiredIdleBody.retired_agent_ids).toEqual(['agent-idle-2']);
      expect(retiredIdleBody.events).toHaveLength(1);
      expect(retiredIdleBody.events[0]?.event_type).toBe(EVENT_TYPES.AGENT_OFFLINE);

      // Verify SSE delivered both agent.offline events
      let sseBuf = '';
      let frames: SseFrame[] = [];
      const deadline = Date.now() + 3000;
      while (
        Date.now() < deadline &&
        frames.filter((f) => f.event === EVENT_TYPES.AGENT_OFFLINE).length < 2
      ) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        sseBuf += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuf);
      }
      abort.abort();
      await reader.cancel().catch(() => undefined);

      const offlineFrames = frames.filter((f) => f.event === EVENT_TYPES.AGENT_OFFLINE);
      expect(offlineFrames.length).toBeGreaterThanOrEqual(2);
      expect(sseBuf).toContain('"entity_id":"agent-idle-1"');
      expect(sseBuf).toContain('"entity_id":"agent-idle-2"');

      // Background sweeper automatically calls sweepIdleAgents and broadcasts agent.offline
      const sweepArtifactsDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'bates-agents-sweep-'),
      );
      tempDirs.push(sweepArtifactsDir);
      const sweepStore = new SqliteStore(':memory:', {
        now: () => currentTime,
        subagentIdleTtlSeconds: 60,
      });
      await sweepStore.upsertAgent(
        {
          id: 'bg-stale-agent',
          display_name: 'BG Stale',
          avatar_seed: 'bg-stale-agent',
          status: 'idle',
          role: 'subagent',
          last_seen_at: '2026-12-16T13:50:00.000Z',
        },
        userActor,
      );
      const sweepSrv = createBatesServer({
        store: sweepStore,
        artifactsDir: sweepArtifactsDir,
        host: '127.0.0.1',
        port: 0,
        keepaliveIntervalMs: 50,
        walPollIntervalMs: 0,
        leaseSweepIntervalMs: 25,
      });
      servers.push(sweepSrv);
      const sweepAddr = await sweepSrv.start();

      const bgDeadline = Date.now() + 3000;
      while (Date.now() < bgDeadline) {
        const agent = await sweepStore.getAgent('bg-stale-agent');
        if (agent?.status === 'offline') {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect((await sweepStore.getAgent('bg-stale-agent'))?.status).toBe('offline');
      const bgAgentsRes = await fetch(`${sweepAddr.url}/api/agents`);
      expect(((await bgAgentsRes.json()) as { agents: AgentIdentity[] }).agents).toEqual([]);

      await sweepStore.close();
      await sqliteStore.close();
    });
  });

  describe('Artifact store', () => {
    it('stores content-addressed SHA-256 artifacts on disk and serves exact bytes with nosniff', async () => {
      const { port, token, store, artifactsDir } = await createTestServer({
        maxArtifactBytes: 1024,
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const payloadBytes = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('PNG_BINARY_STUB_\x00\x01\x02\xff', 'binary'),
      ]);
      const expectedSha256 = crypto
        .createHash('sha256')
        .update(payloadBytes)
        .digest('hex');

      const uploadRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'agent-art',
          kind: 'screenshot',
          mime_type: 'image/png',
          label: 'capture.png',
          content_base64: payloadBytes.toString('base64'),
        }),
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as {
        artifact: Artifact;
        event: EventRecord;
      };
      expect(uploaded.artifact.sha256).toBe(expectedSha256);
      expect(uploaded.artifact.byte_size).toBe(payloadBytes.byteLength);

      const diskBytes = await fs.readFile(path.join(artifactsDir, expectedSha256));
      expect(diskBytes.equals(payloadBytes)).toBe(true);

      const downloadRes = await fetch(
        `${baseUrl}/api/artifacts/${encodeURIComponent(uploaded.artifact.id)}`,
      );
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers.get('content-type')).toBe('image/png');
      expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(downloadRes.headers.get('content-security-policy')).toBe(
        "default-src 'none'; sandbox",
      );
      const downloadedBytes = Buffer.from(await downloadRes.arrayBuffer());
      expect(downloadedBytes.equals(payloadBytes)).toBe(true);

      // Oversized artifact rejected
      const tooBigRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'agent-art',
          kind: 'log',
          mime_type: 'text/plain',
          content_base64: Buffer.alloc(2048, 65).toString('base64'),
        }),
      });
      expect(tooBigRes.status).toBe(400);

      // Path traversal protection on ArtifactStorage.readArtifact
      store.seedUnsafeArtifact({
        id: 'art_evil',
        card_id: 'card_0001',
        agent_id: 'agent-art',
        kind: 'file',
        mime_type: 'text/plain',
        sha256: expectedSha256,
        byte_size: 10,
        storage_path: '../../etc/passwd',
        label: null,
        created_at: new Date().toISOString(),
      });
      const storage = new ArtifactStorage(artifactsDir);
      await expect(storage.readArtifact(store, 'art_evil')).rejects.toThrowError(
        /escapes/i,
      );
    });
  });

  describe('SSE /api/events & Last-Event-ID replay', () => {
    it('streams live events and replays missed events on Last-Event-ID reconnect', async () => {
      const { port, token } = await createTestServer({ keepaliveIntervalMs: 50 });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const abort1 = new AbortController();
      const sseRes1 = await fetch(`${baseUrl}/api/events`, {
        signal: abort1.signal,
      });
      expect(sseRes1.status).toBe(200);
      expect(sseRes1.headers.get('content-type')).toContain('text/event-stream');

      const reader1 = sseRes1.body!.getReader();
      const decoder = new TextDecoder();

      // Trigger first card creation (seq 1)
      const card1Res = await fetch(`${baseUrl}/api/cards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'SSE Card 1' }),
      });
      expect(card1Res.status).toBe(201);

      let buffer1 = '';
      let frames1: SseFrame[] = [];
      while (frames1.length === 0) {
        const { value, done } = await reader1.read();
        if (done) {
          break;
        }
        buffer1 += decoder.decode(value, { stream: true });
        frames1 = parseSseFrames(buffer1);
      }
      expect(frames1).toHaveLength(1);
      expect(frames1[0]?.id).toBe('1');
      expect(frames1[0]?.event).toBe('card.created');
      const event1 = JSON.parse(frames1[0]!.data) as EventRecord;
      expect(event1.seq).toBe(1);

      // Disconnect first SSE client
      abort1.abort();
      await reader1.cancel().catch(() => undefined);

      // Create two more cards while disconnected (seq 2, seq 3)
      const card2Res = await fetch(`${baseUrl}/api/cards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'SSE Card 2' }),
      });
      expect(card2Res.status).toBe(201);

      const card3Res = await fetch(`${baseUrl}/api/cards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'SSE Card 3' }),
      });
      expect(card3Res.status).toBe(201);

      // Reconnect with Last-Event-ID: 1 -> must replay seq 2 and seq 3 only
      const abort2 = new AbortController();
      const sseRes2 = await fetch(`${baseUrl}/api/events`, {
        headers: { 'Last-Event-ID': '1' },
        signal: abort2.signal,
      });
      expect(sseRes2.status).toBe(200);
      const reader2 = sseRes2.body!.getReader();

      let buffer2 = '';
      let frames2: SseFrame[] = [];
      while (frames2.length < 2) {
        const { value, done } = await reader2.read();
        if (done) {
          break;
        }
        buffer2 += decoder.decode(value, { stream: true });
        frames2 = parseSseFrames(buffer2);
      }

      expect(frames2.map((f) => f.id)).toEqual(['2', '3']);
      expect(frames2.map((f) => f.event)).toEqual(['card.created', 'card.created']);

      abort2.abort();
      await reader2.cancel().catch(() => undefined);

      // Reconnect with ?since_seq=0 -> replays all 3 events
      const abort3 = new AbortController();
      const sseRes3 = await fetch(`${baseUrl}/api/events?since_seq=0`, {
        signal: abort3.signal,
      });
      expect(sseRes3.status).toBe(200);
      const reader3 = sseRes3.body!.getReader();

      let buffer3 = '';
      let frames3: SseFrame[] = [];
      while (frames3.length < 3) {
        const { value, done } = await reader3.read();
        if (done) {
          break;
        }
        buffer3 += decoder.decode(value, { stream: true });
        frames3 = parseSseFrames(buffer3);
      }

      expect(frames3.map((f) => f.id)).toEqual(['1', '2', '3']);

      abort3.abort();
      await reader3.cancel().catch(() => undefined);
    });
  });

  describe('Static SPA serving (staticDir)', () => {
    it('preserves 404 NOT_FOUND JSON when staticDir is not configured', async () => {
      const { port } = await createTestServer();
      const res = await fetch(`http://127.0.0.1:${String(port)}/`);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('serves index.html, assets/*, SPA route fallback, and rejects ../ & symlink traversal', async () => {
      const parentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-spa-'));
      tempDirs.push(parentDir);

      const secretFile = path.join(parentDir, 'secret.txt');
      await fs.writeFile(secretFile, 'TOP_SECRET_OUTSIDE_STATIC_DIR', 'utf8');

      const staticDir = path.join(parentDir, 'dist-web');
      const assetsDir = path.join(staticDir, 'assets');
      await fs.mkdir(assetsDir, { recursive: true });
      await fs.writeFile(
        path.join(staticDir, 'index.html'),
        '<!doctype html><html><body>Bates UI</body></html>',
        'utf8',
      );
      await fs.writeFile(
        path.join(assetsDir, 'app.js'),
        'console.log("bates");',
        'utf8',
      );
      await fs.writeFile(
        path.join(assetsDir, 'style.css'),
        'body { background: #0c0d10; }',
        'utf8',
      );
      await fs.symlink(secretFile, path.join(staticDir, 'escape-link.txt'));

      const { port } = await createTestServer({ staticDir });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      // GET / -> index.html
      const rootRes = await fetch(`${baseUrl}/`);
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(rootRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await rootRes.text()).toContain('Bates UI');

      // GET /assets/app.js & /assets/style.css
      const jsRes = await fetch(`${baseUrl}/assets/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(jsRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await jsRes.text()).toBe('console.log("bates");');

      const cssRes = await fetch(`${baseUrl}/assets/style.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect(await cssRes.text()).toBe('body { background: #0c0d10; }');

      // HEAD /assets/app.js
      const headRes = await fetch(`${baseUrl}/assets/app.js`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(headRes.headers.get('content-length')).toBe(
        String(Buffer.byteLength('console.log("bates");', 'utf8')),
      );
      expect(await headRes.text()).toBe('');

      // SPA client-side route without extension -> index.html fallback
      const spaRes = await fetch(`${baseUrl}/cards/t_007`);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await spaRes.text()).toContain('Bates UI');

      // Missing asset with extension -> 404 NOT_FOUND JSON (not index.html)
      const missingAssetRes = await fetch(`${baseUrl}/assets/missing.js`);
      expect(missingAssetRes.status).toBe(404);
      expect((await missingAssetRes.json() as { error: { code: string } }).error.code).toBe(
        'NOT_FOUND',
      );

      // Unknown /api/* route must still return 404 JSON, never index.html
      const unknownApiRes = await fetch(`${baseUrl}/api/nonexistent`);
      expect(unknownApiRes.status).toBe(404);
      expect((await unknownApiRes.json() as { error: { code: string } }).error.code).toBe(
        'NOT_FOUND',
      );

      // Raw ../ traversal, encoded %2e%2e traversal, and symlink escape -> 403 FORBIDDEN_ORIGIN
      for (const badPath of [
        '/../secret.txt',
        '/assets/../../secret.txt',
        '/%2e%2e/secret.txt',
        '/escape-link.txt',
      ]) {
        const travRes = await sendRawRequest({
          port,
          method: 'GET',
          path: badPath,
          headers: { Host: `127.0.0.1:${String(port)}` },
        });
        expect(travRes.statusCode).toBe(403);
        const travErr = JSON.parse(travRes.body.toString('utf8')) as {
          error: { code: string };
        };
        expect(travErr.error.code).toBe('FORBIDDEN_ORIGIN');
      }
    });
  });

  describe('Governance REST routes (/api/decisions, /api/releases, /api/agents)', () => {
    it('supports GET /api/decisions (including status filter & over-budget safety), Bearer-protected approve/retire with SSE, GET /api/releases, and GET /api/agents', async () => {
      const { port, token, store } = await createTestServer({ keepaliveIntervalMs: 50 });
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const userActor: ActorContext = { actor_type: 'user', actor_id: 'operator-1' };

      const proposed = await store.proposeDecision(
        {
          id: 'dec_gov_1',
          title: 'Require tests before completion',
          rationale: 'Every task completion must include passing test evidence.',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'tests_before_done',
          rule_value: 'true',
        },
        userActor,
      );

      // GET /api/decisions (unfiltered, no active decisions yet)
      const initialDecRes = await fetch(`${baseUrl}/api/decisions`);
      expect(initialDecRes.status).toBe(200);
      const initialDecBody = (await initialDecRes.json()) as {
        decisions: Decision[];
        compiled_preview_bytes: number;
        budget_bytes: number;
      };
      expect(initialDecBody.decisions).toHaveLength(1);
      expect(initialDecBody.decisions[0]?.id).toBe('dec_gov_1');
      expect(initialDecBody.budget_bytes).toBe(32768);
      expect(initialDecBody.compiled_preview_bytes).toBeGreaterThan(0);

      // GET /api/decisions?status=proposed vs ?status=active
      const proposedOnlyRes = await fetch(`${baseUrl}/api/decisions?status=proposed`);
      expect(proposedOnlyRes.status).toBe(200);
      const proposedOnlyBody = (await proposedOnlyRes.json()) as {
        decisions: Decision[];
      };
      expect(proposedOnlyBody.decisions.map((d) => d.id)).toEqual(['dec_gov_1']);

      const activeEmptyRes = await fetch(`${baseUrl}/api/decisions?status=active`);
      expect(activeEmptyRes.status).toBe(200);
      const activeEmptyBody = (await activeEmptyRes.json()) as {
        decisions: Decision[];
      };
      expect(activeEmptyBody.decisions).toEqual([]);

      // Invalid ?status= returns 400 VALIDATION_ERROR
      const badStatusRes = await fetch(`${baseUrl}/api/decisions?status=invalid_state`);
      expect(badStatusRes.status).toBe(400);

      // POST /api/decisions/:id/approve without Bearer token -> 401 UNAUTHORIZED
      const unauthApproveRes = await fetch(
        `${baseUrl}/api/decisions/${encodeURIComponent(proposed.decision.id)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_version: 1 }),
        },
      );
      expect(unauthApproveRes.status).toBe(401);
      expect((await unauthApproveRes.json() as { error: { code: string } }).error.code).toBe(
        'UNAUTHORIZED',
      );

      // POST /api/decisions/:id/retire without Bearer token -> 401 UNAUTHORIZED
      const unauthRetireRes = await fetch(
        `${baseUrl}/api/decisions/${encodeURIComponent(proposed.decision.id)}/retire`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_version: 1 }),
        },
      );
      expect(unauthRetireRes.status).toBe(401);

      // Subscribe to SSE /api/events to verify live broadcast on approve & retire
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal });
      expect(sseRes.status).toBe(200);
      const sseReader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // POST /api/decisions/:id/approve with Bearer token -> 200 + SSE decision.approved
      const approveRes = await fetch(
        `${baseUrl}/api/decisions/${encodeURIComponent(proposed.decision.id)}/approve`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            expected_version: 1,
            actor: { actor_type: 'user', actor_id: 'alice-pm' },
          }),
        },
      );
      expect(approveRes.status).toBe(200);
      const approvedBody = (await approveRes.json()) as {
        decision: Decision;
        event: EventRecord;
      };
      expect(approvedBody.decision.status).toBe('active');
      expect(approvedBody.decision.approved_by).toBe('alice-pm');
      expect(approvedBody.decision.version).toBe(2);
      expect(approvedBody.event.event_type).toBe('decision.approved');

      let sseBuffer = '';
      let frames: SseFrame[] = [];
      while (frames.length < 1) {
        const { value, done } = await sseReader.read();
        if (done) {
          break;
        }
        sseBuffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuffer);
      }
      expect(frames[0]?.event).toBe('decision.approved');

      // Active decision is now reflected in compiled_preview_bytes
      const afterApproveListRes = await fetch(`${baseUrl}/api/decisions?status=active`);
      expect(afterApproveListRes.status).toBe(200);
      const afterApproveListBody = (await afterApproveListRes.json()) as {
        decisions: Decision[];
        compiled_preview_bytes: number;
        budget_bytes: number;
      };
      expect(afterApproveListBody.decisions).toHaveLength(1);
      expect(afterApproveListBody.compiled_preview_bytes).toBeGreaterThan(
        initialDecBody.compiled_preview_bytes,
      );

      // POST /api/decisions/:id/retire with Bearer token -> 200 + SSE decision.retired
      const retireRes = await fetch(
        `${baseUrl}/api/decisions/${encodeURIComponent(proposed.decision.id)}/retire`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ expected_version: 2 }),
        },
      );
      expect(retireRes.status).toBe(200);
      const retiredBody = (await retireRes.json()) as {
        decision: Decision;
        event: EventRecord;
      };
      expect(retiredBody.decision.status).toBe('retired');
      expect(retiredBody.decision.version).toBe(3);
      expect(retiredBody.event.event_type).toBe('decision.retired');

      while (frames.length < 2) {
        const { value, done } = await sseReader.read();
        if (done) {
          break;
        }
        sseBuffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuffer);
      }
      expect(frames[1]?.event).toBe('decision.retired');

      sseAbort.abort();
      await sseReader.cancel().catch(() => undefined);

      // GET /api/decisions stays 200 even when active decisions exceed 32 KiB budget
      for (let i = 0; i < 260; i += 1) {
        const p = await store.proposeDecision(
          {
            id: `dec_over_${String(i).padStart(3, '0')}`,
            title: `Enforce invariant rule number ${String(i)} across all worktrees`,
            rationale:
              'Long detailed rationale explaining why this policy rule is mandatory for safe multi-agent coordination.',
            scope: 'global',
            rule_kind: 'invariant',
            rule_key: `rule_${String(i).padStart(3, '0')}`,
            rule_value: `value_${String(i).padStart(3, '0')}`,
          },
          userActor,
        );
        await store.updateDecision(
          {
            id: p.decision.id,
            expected_version: p.decision.version,
            status: 'active',
            approved_by: userActor.actor_id,
            approved_at: new Date().toISOString(),
          },
          userActor,
        );
      }

      const overBudgetRes = await fetch(`${baseUrl}/api/decisions?status=active`);
      expect(overBudgetRes.status).toBe(200);
      const overBudgetBody = (await overBudgetRes.json()) as {
        decisions: Decision[];
        compiled_preview_bytes: number;
        budget_bytes: number;
      };
      expect(overBudgetBody.decisions).toHaveLength(260);
      expect(overBudgetBody.compiled_preview_bytes).toBeGreaterThan(
        overBudgetBody.budget_bytes,
      );

      // GET /api/policy/preview stays 200 with overBudget=true even when active decisions exceed 32 KiB
      const overBudgetPreviewRes = await fetch(`${baseUrl}/api/policy/preview?style=both`);
      expect(overBudgetPreviewRes.status).toBe(200);
      const overBudgetPreviewBody = (await overBudgetPreviewRes.json()) as {
        style: string;
        budgetBytes: number;
        bytesUsed: number;
        overBudget: boolean;
        decisionCount: number;
      };
      expect(overBudgetPreviewBody.style).toBe('both');
      expect(overBudgetPreviewBody.overBudget).toBe(true);
      expect(overBudgetPreviewBody.bytesUsed).toBeGreaterThan(
        overBudgetPreviewBody.budgetBytes,
      );
      expect(overBudgetPreviewBody.decisionCount).toBe(260);

      // Seed release and agent, then verify GET /api/releases and GET /api/agents
      const now = new Date().toISOString();
      store.seedRelease({
        id: 'rel_010',
        version: '0.1.0',
        bump: 'minor',
        theme: 'Wave 3 Governance',
        status: 'planned',
        changelog_md: 'Initial governance milestone',
        confirmed_by: null,
        confirmed_at: null,
        tag_name: null,
        created_at: now,
        updated_at: now,
      });
      await store.upsertAgent({
        id: 'agent_pixel_1',
        display_name: 'Pixel Reviewer',
        department_id: 'core',
        seat_id: 'seat-a1',
        avatar_seed: 'seed-123',
        status: 'working',
      });

      const releasesRes = await fetch(`${baseUrl}/api/releases`);
      expect(releasesRes.status).toBe(200);
      const releasesBody = (await releasesRes.json()) as { releases: Release[] };
      expect(releasesBody.releases).toHaveLength(1);
      expect(releasesBody.releases[0]?.version).toBe('0.1.0');

      const agentsRes = await fetch(`${baseUrl}/api/agents`);
      expect(agentsRes.status).toBe(200);
      const agentsBody = (await agentsRes.json()) as { agents: AgentIdentity[] };
      expect(agentsBody.agents).toHaveLength(1);
      expect(agentsBody.agents[0]?.id).toBe('agent_pixel_1');
    });

    it('computes compression telemetry on /api/decisions and serves GET /api/policy/preview across styles with read-auth guards', async () => {
      const { port, token, store } = await createTestServer({ requireAuthRead: true });
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const userActor: ActorContext = { actor_type: 'user', actor_id: 'operator-1' };

      const verboseRules = [
        {
          id: 'dec_srv_comp_1',
          title: 'Please note that you should always run tests prior to completion',
          rationale:
            'In order to utilize the CI pipeline, it is recommended that you run tests.',
          scope: 'global' as const,
          rule_kind: 'require' as const,
          rule_key: 'tests_before_done',
          rule_value: 'true',
        },
        {
          id: 'dec_srv_comp_2',
          title: 'Feel free to keep diffs minimal for future extensibility',
          rationale:
            'As a best practice, it is best to implement a solution for failures just in case.',
          scope: 'repo' as const,
          rule_kind: 'require' as const,
          rule_key: 'minimal_diffs',
          rule_value: 'true',
        },
        {
          id: 'dec_srv_comp_3',
          title: 'It is important to verify all migrations prior to release',
          rationale:
            'It is recommended to utilize the test fixtures for future use where appropriate.',
          scope: 'global' as const,
          rule_kind: 'require' as const,
          rule_key: 'verify_migrations',
          rule_value: 'true',
        },
        {
          id: 'dec_srv_comp_4',
          title: 'You should utilize existing helpers in the repository',
          rationale:
            'For clarity and maintainability, you may want to reuse helpers if applicable.',
          scope: 'department' as const,
          scope_target: 'core',
          rule_kind: 'require' as const,
          rule_key: 'reuse_helpers',
          rule_value: 'true',
        },
        {
          id: 'dec_srv_comp_5',
          title: 'Please make sure to keep documentation accurate at all times',
          rationale:
            'To be extra safe, you might want to update the README when appropriate.',
          scope: 'repo' as const,
          rule_kind: 'require' as const,
          rule_key: 'docs_accuracy',
          rule_value: 'true',
        },
      ];

      for (const rule of verboseRules) {
        const proposed = await store.proposeDecision(rule, userActor);
        await store.updateDecision(
          {
            id: proposed.decision.id,
            expected_version: proposed.decision.version,
            status: 'active',
            approved_by: userActor.actor_id,
            approved_at: new Date().toISOString(),
          },
          userActor,
        );
      }

      // Unauthenticated read fails closed when requireAuthRead is enabled
      const unauthDecisions = await fetch(`${baseUrl}/api/decisions`);
      expect(unauthDecisions.status).toBe(401);
      const unauthPreview = await fetch(`${baseUrl}/api/policy/preview?style=both`);
      expect(unauthPreview.status).toBe(401);

      const authHeaders = { Authorization: `Bearer ${token}` };

      const decRes = await fetch(`${baseUrl}/api/decisions`, { headers: authHeaders });
      expect(decRes.status).toBe(200);
      const decBody = (await decRes.json()) as {
        decisions: Decision[];
        compiled_preview_bytes: number;
        budget_bytes: number;
        compression: {
          style: string;
          rawBytes: number;
          compressedBytes: number;
          savedBytes: number;
          estimatedRawTokens: number;
          estimatedCompressedTokens: number;
          savedTokens: number;
          savingsPercent: number;
          comparisons: Array<{
            style: string;
            rawBytes: number;
            compressedBytes: number;
            savedBytes: number;
            estimatedRawTokens: number;
            estimatedCompressedTokens: number;
            savedTokens: number;
            savingsPercent: number;
            bytesUsed: number;
            budgetBytes: number;
            overBudget: boolean;
          }>;
        };
      };
      expect(decBody.compression.style).toBe('both');
      expect(decBody.compression.comparisons.map((c) => c.style)).toEqual([
        'off',
        'caveman',
        'ponytail',
        'both',
      ]);
      expect(decBody.compression.compressedBytes).toBeLessThan(
        decBody.compression.rawBytes,
      );
      expect(decBody.compression.savedBytes).toBeGreaterThan(0);
      expect(decBody.compression.savedTokens).toBeGreaterThan(0);
      expect(decBody.compression.savingsPercent).toBeGreaterThan(0);

      for (const style of ['off', 'caveman', 'ponytail', 'both'] as const) {
        const previewRes = await fetch(`${baseUrl}/api/policy/preview?style=${style}`, {
          headers: authHeaders,
        });
        expect(previewRes.status).toBe(200);
        const previewBody = (await previewRes.json()) as {
          style: string;
          active_style: string;
          rawBytes: number;
          compressedBytes: number;
          savedBytes: number;
          estimatedRawTokens: number;
          estimatedCompressedTokens: number;
          savedTokens: number;
          savingsPercent: number;
          bytesUsed: number;
          budgetBytes: number;
          overBudget: boolean;
          decisionCount: number;
          markdown: string;
          harnessContractMarkdown: string;
          comparisons: Array<{ style: string }>;
        };
        expect(previewBody.style).toBe(style);
        expect(previewBody.active_style).toBe('both');
        expect(previewBody.budgetBytes).toBe(32768);
        expect(previewBody.overBudget).toBe(false);
        expect(previewBody.decisionCount).toBe(5);
        expect(previewBody.markdown).toContain('tests_before_done');
        expect(previewBody.harnessContractMarkdown).toContain(
          'Bates Agent Operating Contract',
        );
        expect(previewBody.comparisons.map((c) => c.style)).toEqual([
          'off',
          'caveman',
          'ponytail',
          'both',
        ]);
        if (style === 'off') {
          expect(previewBody.savedBytes).toBe(0);
          expect(previewBody.savedTokens).toBe(0);
          expect(previewBody.savingsPercent).toBe(0);
        } else {
          expect(previewBody.compressedBytes).toBeLessThan(previewBody.rawBytes);
          expect(previewBody.savedBytes).toBeGreaterThan(0);
          expect(previewBody.savedTokens).toBeGreaterThan(0);
        }
      }

      const badPreviewRes = await fetch(`${baseUrl}/api/policy/preview?style=invalid_style`, {
        headers: authHeaders,
      });
      expect(badPreviewRes.status).toBe(400);
    });
  });

  describe('Release Train REST routes (POST /api/releases/propose, POST /api/releases/:id/ship)', () => {
    it('enforces Bearer auth, computes Smart SemVer proposals with SSE, enforces human ship gate (403 POLICY_DENIED for agent), and ships releases', async () => {
      const { port, token, store } = await createTestServer({ keepaliveIntervalMs: 50 });
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const userActor: ActorContext = { actor_type: 'user', actor_id: 'release-pm' };

      // Seed cards targeted for v0.2.0 with a verified receipt
      const cardResult = await store.createCard(
        {
          id: 't_rel_1',
          title: 'Wire release REST routes',
          column: 'done',
          department: 'core',
          target_release: 'v0.2.0',
          semver_bump: 'minor',
        },
        userActor,
      );
      const now = new Date().toISOString();
      store.seedReceipt({
        id: 'rcpt_rel_1',
        card_id: cardResult.card.id,
        agent_id: 'claude-sonnet-4',
        lease_token: 1,
        branch: 'feat/release-routes',
        commit_shas: ['deadbeef1234567890'],
        diffstat: '2 files changed, 84 insertions(+)',
        test_command: 'npm run test:run',
        test_exit_code: 0,
        test_output_tail: 'passed',
        artifact_ids: [],
        verification_mode: 'verified',
        verification_details: { working_tree_clean: true },
        verified_at: now,
        created_at: now,
      });

      // 401 UNAUTHORIZED without Bearer token on propose
      const unauthPropose = await fetch(`${baseUrl}/api/releases/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_release: 'v0.2.0',
          current_version: '0.1.0',
        }),
      });
      expect(unauthPropose.status).toBe(401);
      expect(
        ((await unauthPropose.json()) as { error: { code: string } }).error.code,
      ).toBe('UNAUTHORIZED');

      // 401 UNAUTHORIZED without Bearer token on ship
      const unauthShip = await fetch(`${baseUrl}/api/releases/rel_1/ship`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(unauthShip.status).toBe(401);
      expect(
        ((await unauthShip.json()) as { error: { code: string } }).error.code,
      ).toBe('UNAUTHORIZED');

      // Subscribe to SSE /api/events after card creation seq
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/events?since_seq=1`, {
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      const sseReader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // POST /api/releases/propose with Bearer token
      const proposeRes = await fetch(`${baseUrl}/api/releases/propose`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target_release: 'v0.2.0',
          current_version: '0.1.0',
          theme: 'Wave 3 Integration',
          actor: userActor,
        }),
      });
      expect(proposeRes.status).toBe(200);
      const proposed = (await proposeRes.json()) as {
        release: Release;
        event: EventRecord;
        proposedBump: string;
        nextVersion: string;
        changelogMd: string;
        rationale: { totalCards: number; featureCount: number; unverifiedCount: number };
      };
      expect(proposed.proposedBump).toBe('minor');
      expect(proposed.nextVersion).toBe('0.2.0');
      expect(proposed.release.status).toBe('proposed');
      expect(proposed.release.theme).toBe('Wave 3 Integration');
      expect(proposed.rationale.totalCards).toBe(1);
      expect(proposed.rationale.featureCount).toBe(1);
      expect(proposed.rationale.unverifiedCount).toBe(0);
      expect(proposed.changelogMd).toContain('t_rel_1');
      expect(proposed.event.event_type).toBe('release.created');

      // 403 POLICY_DENIED if an agent attempts to ship
      const agentShipRes = await fetch(
        `${baseUrl}/api/releases/${encodeURIComponent(proposed.release.id)}/ship`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            actor: { actor_type: 'agent', actor_id: 'codex-mini' },
          }),
        },
      );
      expect(agentShipRes.status).toBe(403);
      expect(
        ((await agentShipRes.json()) as { error: { code: string } }).error.code,
      ).toBe('POLICY_DENIED');

      // Operator ships the proposed release
      const shipRes = await fetch(
        `${baseUrl}/api/releases/${encodeURIComponent(proposed.release.id)}/ship`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tag_name: 'v0.2.0',
            actor: userActor,
          }),
        },
      );
      expect(shipRes.status).toBe(200);
      const shipped = (await shipRes.json()) as {
        release: Release;
        event: EventRecord;
      };
      expect(shipped.release.status).toBe('shipped');
      expect(shipped.release.tag_name).toBe('v0.2.0');
      expect(shipped.release.confirmed_by).toBe('release-pm');
      expect(shipped.event.event_type).toBe('release.shipped');

      // Verify SSE broadcast frames for release.created and release.shipped
      let sseBuffer = '';
      let frames: SseFrame[] = [];
      while (frames.length < 2) {
        const { value, done } = await sseReader.read();
        if (done) {
          break;
        }
        sseBuffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(sseBuffer);
      }
      expect(frames.map((f) => f.event)).toEqual(['release.created', 'release.shipped']);

      sseAbort.abort();
      await sseReader.cancel().catch(() => undefined);
    });

    it('supports POST /api/releases/:id/dry-run (Bearer + 404 + plan) and executes opt-in actions on POST /api/releases/:id/ship', async () => {
      const execFileAsync = promisify(execFile);
      const repoDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'bates-srv-rel-'),
      );
      tempDirs.push(repoDir);

      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Server Tester'], {
        cwd: repoDir,
      });
      await execFileAsync(
        'git',
        ['config', 'user.email', 'server@example.com'],
        { cwd: repoDir },
      );
      await fs.writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'srv-rel', version: '0.1.0' }, null, 2) + '\n',
        'utf8',
      );
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      const { port, token, store } = await createTestServer({
        defaultRepoPath: repoDir,
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const userActor: ActorContext = {
        actor_type: 'user',
        actor_id: 'release-pm',
      };

      await store.createCard(
        {
          id: 't_rel_exec',
          title: 'Real release execution',
          column: 'done',
          department: 'release',
          target_release: '0.2.0',
          semver_bump: 'minor',
        },
        userActor,
      );

      const proposeRes = await fetch(`${baseUrl}/api/releases/propose`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target_release: '0.2.0',
          current_version: '0.1.0',
          actor: userActor,
        }),
      });
      expect(proposeRes.status).toBe(200);
      const proposed = (await proposeRes.json()) as { release: Release };

      // 401 without Bearer token on dry-run
      const unauthDryRun = await fetch(
        `${baseUrl}/api/releases/${encodeURIComponent(proposed.release.id)}/dry-run`,
        { method: 'POST' },
      );
      expect(unauthDryRun.status).toBe(401);

      // 404 when release missing
      const missingDryRun = await fetch(
        `${baseUrl}/api/releases/rel_missing/dry-run`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      expect(missingDryRun.status).toBe(404);

      // 200 dry-run preview
      const dryRunRes = await fetch(
        `${baseUrl}/api/releases/${encodeURIComponent(proposed.release.id)}/dry-run`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            actions: {
              write_changelog: true,
              bump_package_version: true,
              create_git_tag: true,
            },
          }),
        },
      );
      expect(dryRunRes.status).toBe(200);
      const dryRunBody = (await dryRunRes.json()) as {
        plan: {
          version: string;
          tag_name: string;
          current_package_version: string | null;
          next_package_version: string;
          git_clean: boolean;
          tag_exists: boolean;
          changelog_entry: string;
        };
      };
      expect(dryRunBody.plan.version).toBe('0.2.0');
      expect(dryRunBody.plan.tag_name).toBe('v0.2.0');
      expect(dryRunBody.plan.current_package_version).toBe('0.1.0');
      expect(dryRunBody.plan.next_package_version).toBe('0.2.0');
      expect(dryRunBody.plan.git_clean).toBe(true);
      expect(dryRunBody.plan.tag_exists).toBe(false);
      expect(dryRunBody.plan.changelog_entry).toContain('t_rel_exec');

      // Ship with opt-in actions
      const shipRes = await fetch(
        `${baseUrl}/api/releases/${encodeURIComponent(proposed.release.id)}/ship`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tag_name: 'v0.2.0',
            actor: userActor,
            actions: {
              write_changelog: true,
              bump_package_version: true,
              create_git_tag: true,
            },
          }),
        },
      );
      expect(shipRes.status).toBe(200);
      const shippedBody = (await shipRes.json()) as {
        release: Release;
        execution_results?: Array<{ step: string; status: string }>;
      };
      expect(shippedBody.release.status).toBe('shipped');
      expect(shippedBody.execution_results).toEqual([
        expect.objectContaining({ step: 'write_changelog', status: 'ok' }),
        expect.objectContaining({ step: 'bump_package_version', status: 'ok' }),
        expect.objectContaining({ step: 'create_git_tag', status: 'ok' }),
        expect.objectContaining({
          step: 'publish_github_release',
          status: 'skipped',
        }),
      ]);

      const { stdout: tagOut } = await execFileAsync('git', ['tag', '-l'], {
        cwd: repoDir,
        encoding: 'utf8',
      });
      expect(tagOut.trim()).toBe('v0.2.0');
    });
  });

  describe('Health update hook & SSE hello server_version', () => {
    it('includes update status on GET /api/health and emits SSE hello when version is set', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-srv-ver-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();
      const srv = createBatesServer({
        store,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        version: '0.6.0',
        getUpdateStatus: async () => ({
          current_version: '0.6.0',
          latest_version: '0.7.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bates/releases/tag/v0.7.0',
          checked_at: '2026-12-14T00:00:00.000Z',
          source: 'cache',
        }),
      });
      servers.push(srv);
      const addr = await srv.start();
      const baseUrl = `http://127.0.0.1:${String(addr.port)}`;

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        ok: true,
        version: '0.6.0',
        pid: process.pid,
        update: {
          current_version: '0.6.0',
          latest_version: '0.7.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bates/releases/tag/v0.7.0',
          checked_at: '2026-12-14T00:00:00.000Z',
          source: 'cache',
        },
      });

      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let frames: SseFrame[] = [];
      while (frames.length === 0) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(buffer);
      }

      expect(frames).toHaveLength(1);
      expect(frames[0]?.event).toBe('hello');
      expect(frames[0]?.id).toBeNull();
      expect(JSON.parse(frames[0]!.data)).toEqual({ server_version: '0.6.0' });

      sseAbort.abort();
      await reader.cancel().catch(() => undefined);
    });
  });

  describe('Work-hours metrics (GET /api/metrics/work-hours) & recent events backfill', () => {
    it('returns filtered work-hours metrics with summary totals from SqliteStore', async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-metrics-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'bates.db');
      const artifactsDir = path.join(dir, 'artifacts');

      const sqliteStore = new SqliteStore(dbPath, {
        dag_engine: new DefaultDagEngine(),
        receipt_verifier: new GitReceiptVerifier(),
      });
      const srv = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
      });
      servers.push(srv);

      const actorA: ActorContext = {
        actor_type: 'agent',
        actor_id: 'agent-core',
        session_id: 'sess-core',
      };
      const actorB: ActorContext = {
        actor_type: 'agent',
        actor_id: 'agent-qa',
        session_id: 'sess-qa',
      };
      const userActor: ActorContext = {
        actor_type: 'user',
        actor_id: 'operator',
      };

      await sqliteStore.createCard(
        {
          id: 'm_1',
          title: 'Core release 1 card',
          department: 'core',
          target_release: 'v0.1.0',
        },
        userActor,
      );
      await sqliteStore.createCard(
        {
          id: 'm_2',
          title: 'QA release 2 card',
          department: 'qa',
          target_release: 'v0.2.0',
        },
        userActor,
      );

      const claim1 = await sqliteStore.claimCard(
        { card_id: 'm_1', agent_id: 'agent-core', session_id: 'sess-core' },
        actorA,
      );
      await sqliteStore.heartbeatLease(
        {
          card_id: 'm_1',
          agent_id: 'agent-core',
          session_id: 'sess-core',
          lease_token: claim1.lease_token,
          work_state: 'working',
        },
        actorA,
      );
      await sqliteStore.completeCard(
        {
          card_id: 'm_1',
          agent_id: 'agent-core',
          session_id: 'sess-core',
          lease_token: claim1.lease_token,
          receipt: {
            branch: 'feat/m_1',
            commit_shas: ['deadbeef'],
            test_command: 'echo ok',
            test_exit_code: 0,
          },
        },
        actorA,
      );

      await sqliteStore.claimCard(
        { card_id: 'm_2', agent_id: 'agent-qa', session_id: 'sess-qa' },
        actorB,
      );

      const addr = await srv.start();
      try {
        const allRes = await fetch(`${addr.url}/api/metrics/work-hours`);
        expect(allRes.status).toBe(200);
        const allBody = (await allRes.json()) as {
          cards: Array<{ card_id: string }>;
          summary: {
            total_elapsed_ms: number;
            total_active_work_ms: number;
            total_waiting_ms: number;
            card_count: number;
          };
        };
        expect(allBody.cards.map((c) => c.card_id)).toEqual(['m_1', 'm_2']);
        expect(allBody.summary.card_count).toBe(2);
        expect(allBody.summary.total_elapsed_ms).toBeGreaterThanOrEqual(0);
        expect(allBody.summary.total_active_work_ms).toBeGreaterThanOrEqual(0);
        expect(allBody.summary.total_waiting_ms).toBeGreaterThanOrEqual(0);

        const deptRes = await fetch(
          `${addr.url}/api/metrics/work-hours?department=core&agent_id=agent-core`,
        );
        expect(deptRes.status).toBe(200);
        const deptBody = (await deptRes.json()) as {
          cards: Array<{ card_id: string }>;
          summary: { card_count: number };
        };
        expect(deptBody.cards.map((c) => c.card_id)).toEqual(['m_1']);
        expect(deptBody.summary.card_count).toBe(1);

        const releaseRes = await fetch(
          `${addr.url}/api/metrics/work-hours?target_release=v0.2.0`,
        );
        expect(releaseRes.status).toBe(200);
        const releaseBody = (await releaseRes.json()) as {
          cards: Array<{ card_id: string }>;
          summary: { card_count: number };
        };
        expect(releaseBody.cards.map((c) => c.card_id)).toEqual(['m_2']);
        expect(releaseBody.summary.card_count).toBe(1);

        const invalidRes = await fetch(
          `${addr.url}/api/metrics/work-hours?column=not-a-column`,
        );
        expect(invalidRes.status).toBe(400);
      } finally {
        await srv.stop();
        await sqliteStore.close();
      }
    });

    it('backfills recent ledger events on GET /api/events (JSON) and GET /api/board (recent_events) with default 50 and max 200 limits', async () => {
      const { port, store, token } = await createTestServer();
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const actor: ActorContext = { actor_type: 'user', actor_id: 'operator' };

      // Create 210 events
      for (let i = 1; i <= 210; i += 1) {
        await store.appendEvent({
          event_type: EVENT_TYPES.CARD_PROGRESS,
          entity_type: 'card',
          entity_id: `c_${String(i)}`,
          actor,
          payload_json: JSON.stringify({ index: i }),
        });
      }

      // 1. GET /api/events?limit=10 -> latest 10 events descending (210..201)
      const limitedRes = await fetch(`${baseUrl}/api/events?limit=10`);
      expect(limitedRes.status).toBe(200);
      expect(limitedRes.headers.get('content-type')).toContain('application/json');
      const limitedBody = (await limitedRes.json()) as {
        events: EventRecord[];
        latest_event_seq: number;
      };
      expect(limitedBody.latest_event_seq).toBe(210);
      expect(limitedBody.events).toHaveLength(10);
      expect(limitedBody.events[0]?.seq).toBe(210);
      expect(limitedBody.events[9]?.seq).toBe(201);

      // 2. GET /api/events with Accept: application/json -> default limit 50 (210..161)
      const acceptJsonRes = await fetch(`${baseUrl}/api/events`, {
        headers: { Accept: 'application/json' },
      });
      expect(acceptJsonRes.status).toBe(200);
      const acceptJsonBody = (await acceptJsonRes.json()) as {
        events: EventRecord[];
        latest_event_seq: number;
      };
      expect(acceptJsonBody.events).toHaveLength(50);
      expect(acceptJsonBody.events[0]?.seq).toBe(210);
      expect(acceptJsonBody.events[49]?.seq).toBe(161);

      // 3. GET /api/events?limit=500 -> clamped to max 200 (210..11)
      const cappedRes = await fetch(`${baseUrl}/api/events?limit=500`);
      expect(cappedRes.status).toBe(200);
      const cappedBody = (await cappedRes.json()) as { events: EventRecord[] };
      expect(cappedBody.events).toHaveLength(200);
      expect(cappedBody.events[0]?.seq).toBe(210);
      expect(cappedBody.events[199]?.seq).toBe(11);

      // 4. GET /api/events?limit=0 -> 400 validation error
      const invalidLimitRes = await fetch(`${baseUrl}/api/events?limit=0`);
      expect(invalidLimitRes.status).toBe(400);

      // 5. GET /api/board includes recent_events (default 50)
      const createRes = await fetch(`${baseUrl}/api/cards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id: 'c_recent', title: 'Recent event card' }),
      });
      expect(createRes.status).toBe(201);

      const boardRes = await fetch(`${baseUrl}/api/board`);
      expect(boardRes.status).toBe(200);
      const boardBody = (await boardRes.json()) as {
        latest_event_seq: number;
        recent_events: EventRecord[];
      };
      expect(boardBody.latest_event_seq).toBe(211);
      expect(boardBody.recent_events).toHaveLength(50);
      expect(boardBody.recent_events[0]?.seq).toBe(211);
      expect(boardBody.recent_events[0]?.event_type).toBe('card.created');
    });
  });

  describe('uiBuildId resolution, SSE hello ui_build_id, and POST /api/system/shutdown', () => {
    it('computes deterministic ui_build_id from staticDir/index.html and exposes it on health & SSE hello', async () => {
      expect(resolveStaticUiBuildId(undefined)).toBeUndefined();
      expect(resolveStaticUiBuildId('')).toBeUndefined();

      const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-empty-ui-'));
      tempDirs.push(emptyDir);
      expect(resolveStaticUiBuildId(emptyDir)).toBeUndefined();

      const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-ui-id-'));
      tempDirs.push(staticDir);
      const html = '<!doctype html><html><body>UI build v1</body></html>';
      await fs.writeFile(path.join(staticDir, 'index.html'), html, 'utf8');

      const expectedBuildId = crypto
        .createHash('sha256')
        .update(html, 'utf8')
        .digest('hex')
        .slice(0, 16);
      expect(resolveStaticUiBuildId(staticDir)).toBe(expectedBuildId);

      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-ui-art-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();
      const srv = createBatesServer({
        store,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        version: '0.9.0',
        staticDir,
      });
      servers.push(srv);
      expect(srv.uiBuildId).toBe(expectedBuildId);

      const addr = await srv.start();
      const healthRes = await fetch(`${addr.url}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        ok: true,
        version: '0.9.0',
        pid: process.pid,
        ui_build_id: expectedBuildId,
      });

      const sseAbort = new AbortController();
      const sseRes = await fetch(`${addr.url}/api/events`, { signal: sseAbort.signal });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let frames: SseFrame[] = [];
      while (frames.length === 0) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(buffer);
      }
      expect(frames[0]?.event).toBe('hello');
      expect(JSON.parse(frames[0]!.data)).toEqual({
        server_version: '0.9.0',
        ui_build_id: expectedBuildId,
      });

      sseAbort.abort();
      await reader.cancel().catch(() => undefined);
    });

    it('requires bearer auth on POST /api/system/shutdown, broadcasts server.restarting, and invokes onShutdown once', async () => {
      expect(requiresBearerAuth('POST', '/api/system/shutdown')).toBe(true);

      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-shutdown-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();

      let shutdownCount = 0;
      let resolveShutdown!: () => void;
      const shutdownPromise = new Promise<void>((resolve) => {
        resolveShutdown = resolve;
      });

      const srv = createBatesServer({
        store,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        version: '0.9.0',
        uiBuildId: 'explicit-build-123',
        bearerToken: 'shutdown-secret-token',
        onShutdown: () => {
          shutdownCount += 1;
          resolveShutdown();
        },
      });
      servers.push(srv);
      expect(srv.uiBuildId).toBe('explicit-build-123');
      const addr = await srv.start();

      // Unauthenticated request -> 401 UNAUTHORIZED
      const unauthRes = await fetch(`${addr.url}/api/system/shutdown`, {
        method: 'POST',
      });
      expect(unauthRes.status).toBe(401);
      expect(shutdownCount).toBe(0);

      // Connect SSE client and wait for initial hello frame
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${addr.url}/api/events`, { signal: sseAbort.signal });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (parseSseFrames(buffer).length === 0) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }

      // Authenticated shutdown -> 200 JSON + SSE server.restarting + onShutdown called
      const res1 = await fetch(`${addr.url}/api/system/shutdown`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer shutdown-secret-token',
        },
      });
      expect(res1.status).toBe(200);
      expect(await res1.json()).toEqual({
        ok: true,
        shutting_down: true,
        pid: process.pid,
      });

      await shutdownPromise;
      expect(shutdownCount).toBe(1);

      let frames = parseSseFrames(buffer);
      while (frames.length < 2) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        frames = parseSseFrames(buffer);
      }
      const restartingFrame = frames.find((f) => f.event === 'server.restarting');
      expect(restartingFrame).toBeDefined();
      expect(restartingFrame?.id).toBeNull();
      const restartingPayload = JSON.parse(restartingFrame!.data) as {
        reason: string;
        timestamp: string;
      };
      expect(restartingPayload.reason).toBe('update');
      expect(Number.isNaN(Date.parse(restartingPayload.timestamp))).toBe(false);

      // Duplicate shutdown request does not invoke onShutdown a second time
      const res2 = await fetch(`${addr.url}/api/system/shutdown`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer shutdown-secret-token',
        },
      });
      expect(res2.status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      expect(shutdownCount).toBe(1);

      sseAbort.abort();
      await reader.cancel().catch(() => undefined);
    });
  });

  describe('Hosted network security & read-auth session cookies (decision:014)', () => {
    it('validates RFC1918/Tailscale/mDNS hostnames, extended Host/Origin allowlists, session cookies, and requireAuthRead helpers', () => {
      // isLanOrPrivateHostname
      expect(isLanOrPrivateHostname('10.0.0.1')).toBe(true);
      expect(isLanOrPrivateHostname('172.16.0.1')).toBe(true);
      expect(isLanOrPrivateHostname('172.31.255.254')).toBe(true);
      expect(isLanOrPrivateHostname('172.15.0.1')).toBe(false);
      expect(isLanOrPrivateHostname('172.32.0.1')).toBe(false);
      expect(isLanOrPrivateHostname('192.168.1.50')).toBe(true);
      expect(isLanOrPrivateHostname('100.64.0.1')).toBe(true);
      expect(isLanOrPrivateHostname('100.80.1.5')).toBe(true);
      expect(isLanOrPrivateHostname('100.127.255.254')).toBe(true);
      expect(isLanOrPrivateHostname('100.128.0.1')).toBe(false);
      expect(isLanOrPrivateHostname('my-mac.local')).toBe(true);
      expect(isLanOrPrivateHostname('studio.lan')).toBe(true);
      expect(isLanOrPrivateHostname('server.home.arpa')).toBe(true);
      expect(isLanOrPrivateHostname('8.8.8.8')).toBe(false);
      expect(isLanOrPrivateHostname('127.0.0.1')).toBe(false);
      expect(isLanOrPrivateHostname('evil.example.com')).toBe(false);
      expect(isLanOrPrivateHostname('.local')).toBe(false);

      // validateHostHeader with allowedHosts
      expect(validateHostHeader('100.80.1.5:8767', [8767], ['lan'])).toEqual({
        hostname: '100.80.1.5',
        port: 8767,
      });
      expect(validateHostHeader('mac-mini.local:8767', [8767], ['lan'])).toEqual({
        hostname: 'mac-mini.local',
        port: 8767,
      });
      expect(validateHostHeader('Board.Example.COM', undefined, ['board.example.com:8443'])).toEqual({
        hostname: 'board.example.com',
        port: null,
      });
      expect(validateHostHeader('api.team.example.com', undefined, ['*.example.com'])).toEqual({
        hostname: 'api.team.example.com',
        port: null,
      });
      expect(() => validateHostHeader('example.com', undefined, ['*.example.com'])).toThrowError();
      expect(() => validateHostHeader('evil.attacker', undefined, ['lan', '*.example.com'])).toThrowError();
      expect(() => validateHostHeader('user@board.example.com', undefined, ['board.example.com'])).toThrowError();
      expect(() => validateHostHeader('board.example.com/path', undefined, ['board.example.com'])).toThrowError();

      // normalizeHttpOrigin & validateOriginHeader
      expect(normalizeHttpOrigin('https://Board.Example.com:8443')).toEqual({
        origin: 'https://board.example.com:8443',
        protocol: 'https:',
        hostname: 'board.example.com',
        port: 8443,
      });
      expect(normalizeHttpOrigin('https://board.example.com/path')).toBeNull();
      expect(() =>
        validateOriginHeader('https://board.example.com', 'POST', undefined, ['board.example.com']),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('http://100.80.1.5:8767', 'POST', ['lan'], undefined),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('https://app.example.com', 'POST', ['same-host'], undefined, 'app.example.com'),
      ).not.toThrow();
      expect(() =>
        validateOriginHeader('http://192.168.1.50:9999', 'POST', ['same-host'], undefined, '192.168.1.50:8767'),
      ).toThrowError();
      expect(() =>
        validateOriginHeader('https://evil.attacker', 'POST', ['same-host'], ['lan'], '192.168.1.50:8767'),
      ).toThrowError();

      // Session cookie helpers
      const val1 = createSessionCookieValue('token-one');
      const val2 = createSessionCookieValue('token-two');
      expect(val1).toMatch(/^[0-9a-f]{64}$/);
      expect(val1).not.toBe(val2);
      expect(verifySessionCookieHeader(`other=1; ${SESSION_COOKIE_NAME}=${val1}`, 'token-one')).toBe(true);
      expect(verifySessionCookieHeader(`${SESSION_COOKIE_NAME}=${val1}`, 'token-two')).toBe(false);
      expect(verifySessionCookieHeader(undefined, 'token-one')).toBe(false);
      expect(formatSessionCookieHeader(val1, { secure: false })).toBe(
        `${SESSION_COOKIE_NAME}=${val1}; Path=/api; HttpOnly; SameSite=Strict`,
      );
      expect(formatSessionCookieHeader(val1, { secure: true, maxAgeSeconds: 0 })).toBe(
        `${SESSION_COOKIE_NAME}=${val1}; Path=/api; HttpOnly; SameSite=Strict; Secure; Max-Age=0`,
      );

      // requiresBearerAuth with requireAuthRead
      expect(requiresBearerAuth('GET', '/api/health', { requireAuthRead: true })).toBe(false);
      expect(requiresBearerAuth('HEAD', '/api/health', { requireAuthRead: true })).toBe(false);
      expect(requiresBearerAuth('GET', '/api/auth/local-token', { requireAuthRead: true })).toBe(false);
      expect(requiresBearerAuth('OPTIONS', '/api/board', { requireAuthRead: true })).toBe(false);
      expect(requiresBearerAuth('GET', '/api/board', { requireAuthRead: false })).toBe(false);
      expect(requiresBearerAuth('GET', '/api/board', { requireAuthRead: true })).toBe(true);
      expect(requiresBearerAuth('GET', '/api/events', { requireAuthRead: true })).toBe(true);
      expect(requiresBearerAuth('GET', '/assets/app.js', { requireAuthRead: true })).toBe(false);
      expect(requiresBearerAuth('POST', '/mcp', { requireAuthRead: false })).toBe(true);
    });

    it('supports 0.0.0.0 binding with allowedHosts, suppresses token bootstrap for remote/proxied HTML and local-token, and reports hosted health', async () => {
      const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-hosted-spa-'));
      tempDirs.push(staticDir);
      await fs.writeFile(
        path.join(staticDir, 'index.html'),
        '<!doctype html><html><head><title>Hosted</title></head><body>UI</body></html>',
        'utf8',
      );

      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-hosted-art-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();
      const srv = createBatesServer({
        store,
        artifactsDir,
        host: '0.0.0.0',
        port: 0,
        allowNonLoopback: true,
        allowedHosts: ['lan', 'board.example.com', '*.internal.dev'],
        allowedOrigins: ['same-host'],
        trustProxy: true,
        bearerToken: 'hosted-secret-token',
        staticDir,
      });
      servers.push(srv);
      const addr = await srv.start();

      // Health includes hosted flags
      const healthRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: `127.0.0.1:${String(addr.port)}` },
      });
      expect(healthRes.statusCode).toBe(200);
      expect(JSON.parse(healthRes.body.toString('utf8'))).toMatchObject({
        ok: true,
        hosted: {
          non_loopback: true,
          require_auth_read: false,
        },
      });

      // Tailscale, .local, custom domain, and wildcard hosts succeed; unknown host fails 403
      for (const goodHost of [
        `100.80.1.5:${String(addr.port)}`,
        `studio-box.local:${String(addr.port)}`,
        'board.example.com',
        'app.internal.dev',
      ]) {
        const res = await sendRawRequest({
          port: addr.port,
          method: 'GET',
          path: '/api/health',
          headers: { Host: goodHost },
        });
        expect(res.statusCode).toBe(200);
      }

      const badHostRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: 'evil.attacker' },
      });
      expect(badHostRes.statusCode).toBe(403);

      // Origin checks with allowedHosts + same-host
      const goodOriginRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/api/board',
        headers: {
          Host: `100.80.1.5:${String(addr.port)}`,
          Origin: `http://100.80.1.5:${String(addr.port)}`,
        },
      });
      expect(goodOriginRes.statusCode).toBe(200);

      const badOriginRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/api/board',
        headers: {
          Host: 'board.example.com',
          Origin: 'https://evil.attacker',
        },
      });
      expect(badOriginRes.statusCode).toBe(403);

      // Direct unproxied loopback GET / still injects bootstrap meta
      const localHtmlRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/',
        headers: { Host: `127.0.0.1:${String(addr.port)}` },
      });
      expect(localHtmlRes.statusCode).toBe(200);
      expect(localHtmlRes.body.toString('utf8')).toContain(
        '<meta name="bates-token" content="hosted-secret-token">',
      );

      // Proxied GET / (even via 127.0.0.1 with Host: 127.0.0.1) MUST NOT inject token meta
      const proxiedLoopbackHtmlRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/',
        headers: {
          Host: `127.0.0.1:${String(addr.port)}`,
          'X-Forwarded-For': '203.0.113.10',
          'X-Forwarded-Host': 'board.example.com',
        },
      });
      expect(proxiedLoopbackHtmlRes.statusCode).toBe(200);
      expect(proxiedLoopbackHtmlRes.body.toString('utf8')).not.toContain('bates-token');
      expect(proxiedLoopbackHtmlRes.body.toString('utf8')).not.toContain('hosted-secret-token');

      // Remote Host GET / MUST NOT inject token meta
      const remoteHostHtmlRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/',
        headers: { Host: 'board.example.com' },
      });
      expect(remoteHostHtmlRes.statusCode).toBe(200);
      expect(remoteHostHtmlRes.body.toString('utf8')).not.toContain('bates-token');
      expect(remoteHostHtmlRes.body.toString('utf8')).not.toContain('hosted-secret-token');

      // Proxied GET /api/auth/local-token returns 403 and never leaks token
      const proxiedLocalTokenRes = await sendRawRequest({
        port: addr.port,
        method: 'GET',
        path: '/api/auth/local-token',
        headers: {
          Host: `127.0.0.1:${String(addr.port)}`,
          'X-Forwarded-For': '203.0.113.10',
        },
      });
      expect(proxiedLocalTokenRes.statusCode).toBe(403);
      expect(proxiedLocalTokenRes.body.toString('utf8')).not.toContain('hosted-secret-token');
    });

    it('enforces requireAuthRead with HttpOnly session cookies for reads/SSE while keeping mutations and /mcp strictly Bearer-only', async () => {
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-authread-art-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();
      const srv = createBatesServer({
        store,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        trustProxy: true,
        requireAuthRead: true,
        bearerToken: 'read-auth-secret',
        keepaliveIntervalMs: 50,
      });
      servers.push(srv);
      const addr = await srv.start();

      // GET /api/health and HEAD /api/health stay unauthenticated (200)
      const healthGet = await fetch(`${addr.url}/api/health`);
      expect(healthGet.status).toBe(200);
      expect(await healthGet.json()).toMatchObject({
        ok: true,
        hosted: {
          non_loopback: false,
          require_auth_read: true,
        },
      });
      const healthHead = await fetch(`${addr.url}/api/health`, { method: 'HEAD' });
      expect(healthHead.status).toBe(200);

      // GET /api/board and GET /api/events require auth -> 401
      const unauthBoard = await fetch(`${addr.url}/api/board`);
      expect(unauthBoard.status).toBe(401);
      const unauthEvents = await fetch(`${addr.url}/api/events`);
      expect(unauthEvents.status).toBe(401);

      // Bearer works for GET /api/board
      const bearerBoard = await fetch(`${addr.url}/api/board`, {
        headers: { Authorization: 'Bearer read-auth-secret' },
      });
      expect(bearerBoard.status).toBe(200);

      // POST /api/auth/session requires Bearer
      const unauthSession = await fetch(`${addr.url}/api/auth/session`, { method: 'POST' });
      expect(unauthSession.status).toBe(401);

      // POST /api/auth/session over HTTPS proxy sets HttpOnly; SameSite=Strict; Secure cookie
      const sessionHttpsRes = await fetch(`${addr.url}/api/auth/session`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer read-auth-secret',
          'X-Forwarded-Proto': 'https',
        },
      });
      expect(sessionHttpsRes.status).toBe(200);
      expect(await sessionHttpsRes.json()).toEqual({ ok: true });
      const setCookieHttps = sessionHttpsRes.headers.get('set-cookie') ?? '';
      expect(setCookieHttps).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookieHttps).toContain('Path=/api');
      expect(setCookieHttps).toContain('HttpOnly');
      expect(setCookieHttps).toContain('SameSite=Strict');
      expect(setCookieHttps).toContain('Secure');

      // Plain HTTP POST /api/auth/session omits Secure
      const sessionHttpRes = await fetch(`${addr.url}/api/auth/session`, {
        method: 'POST',
        headers: { Authorization: 'Bearer read-auth-secret' },
      });
      expect(sessionHttpRes.status).toBe(200);
      const setCookieHttp = sessionHttpRes.headers.get('set-cookie') ?? '';
      expect(setCookieHttp).not.toContain('; Secure');

      const cookiePair = setCookieHttp.split(';')[0]!;

      // Cookie authorizes GET /api/board and SSE GET /api/events
      const cookieBoard = await fetch(`${addr.url}/api/board`, {
        headers: { Cookie: cookiePair },
      });
      expect(cookieBoard.status).toBe(200);

      const sseAbort = new AbortController();
      const cookieSse = await fetch(`${addr.url}/api/events`, {
        headers: { Cookie: cookiePair },
        signal: sseAbort.signal,
      });
      expect(cookieSse.status).toBe(200);
      expect(cookieSse.headers.get('content-type')).toContain('text/event-stream');
      sseAbort.abort();
      await cookieSse.body?.cancel().catch(() => undefined);

      // Cookie MUST NOT authorize mutating /api/cards or /mcp
      const cookiePostCard = await fetch(`${addr.url}/api/cards`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Cookie must fail' }),
      });
      expect(cookiePostCard.status).toBe(401);

      const cookiePostMcp = await fetch(`${addr.url}/mcp`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      expect(cookiePostMcp.status).toBe(401);

      // Tampered cookie fails closed -> 401
      const badCookieBoard = await fetch(`${addr.url}/api/board`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=tampered` },
      });
      expect(badCookieBoard.status).toBe(401);

      // DELETE /api/auth/session clears cookie with Max-Age=0
      const deleteSessionRes = await fetch(`${addr.url}/api/auth/session`, {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer read-auth-secret',
          'X-Forwarded-Proto': 'https',
        },
      });
      expect(deleteSessionRes.status).toBe(200);
      const clearedCookie = deleteSessionRes.headers.get('set-cookie') ?? '';
      expect(clearedCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(clearedCookie).toContain('Max-Age=0');
      expect(clearedCookie).toContain('Secure');
    });

    it('allows mapped external Host ports in hosted Docker/proxy mode without injecting bootstrap tokens, while default loopback rejects mismatched ports', async () => {
      const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-mapped-port-spa-'));
      tempDirs.push(staticDir);
      await fs.writeFile(
        path.join(staticDir, 'index.html'),
        '<!doctype html><html><head><title>Mapped</title></head><body>UI</body></html>',
        'utf8',
      );

      const hostedArtifactsDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'bates-mapped-port-hosted-'),
      );
      tempDirs.push(hostedArtifactsDir);
      const hostedSrv = createBatesServer({
        store: new MemoryServerStore(),
        artifactsDir: hostedArtifactsDir,
        host: '0.0.0.0',
        port: 0,
        allowNonLoopback: true,
        allowedHosts: ['lan', 'localhost', '127.0.0.1'],
        bearerToken: 'mapped-port-secret',
        staticDir,
      });
      servers.push(hostedSrv);
      const hostedAddr = await hostedSrv.start();

      for (const mappedHost of ['127.0.0.1:9001', '192.168.1.50:9001']) {
        const healthRes = await sendRawRequest({
          port: hostedAddr.port,
          method: 'GET',
          path: '/api/health',
          headers: { Host: mappedHost },
        });
        expect(healthRes.statusCode).toBe(200);

        const htmlRes = await sendRawRequest({
          port: hostedAddr.port,
          method: 'GET',
          path: '/',
          headers: { Host: mappedHost },
        });
        expect(htmlRes.statusCode).toBe(200);
        const html = htmlRes.body.toString('utf8');
        expect(html).not.toContain('<meta name="bates-token"');
        expect(html).not.toContain('mapped-port-secret');
      }

      const localTokenMappedPortRes = await sendRawRequest({
        port: hostedAddr.port,
        method: 'GET',
        path: '/api/auth/local-token',
        headers: { Host: '127.0.0.1:9001' },
      });
      expect(localTokenMappedPortRes.statusCode).toBe(403);
      expect(localTokenMappedPortRes.body.toString('utf8')).not.toContain('mapped-port-secret');

      const evilMappedRes = await sendRawRequest({
        port: hostedAddr.port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: 'evil.attacker.com:9001' },
      });
      expect(evilMappedRes.statusCode).toBe(403);

      const localArtifactsDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'bates-mapped-port-local-'),
      );
      tempDirs.push(localArtifactsDir);
      const localSrv = createBatesServer({
        store: new MemoryServerStore(),
        artifactsDir: localArtifactsDir,
        host: '127.0.0.1',
        port: 0,
        bearerToken: 'loopback-secret',
      });
      servers.push(localSrv);
      const localAddr = await localSrv.start();

      const mismatchedLocalRes = await sendRawRequest({
        port: localAddr.port,
        method: 'GET',
        path: '/api/health',
        headers: { Host: '127.0.0.1:9001' },
      });
      expect(mismatchedLocalRes.statusCode).toBe(403);
    });

    it('serves GET /api/projects/discover and protects it with requireAuthRead alongside /api/projects', async () => {
      const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-discover-http-'));
      tempDirs.push(baseDir);
      const wsRoot = path.join(baseDir, 'workspaces');
      const repoOne = path.join(wsRoot, 'repo-one');
      await fs.mkdir(path.join(repoOne, '.git'), { recursive: true });
      const artifactsDir = path.join(baseDir, 'artifacts');

      const srv = createBatesServer({
        store: new MemoryServerStore(),
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        requireAuthRead: true,
        bearerToken: 'discover-secret',
        workspaceRoots: [wsRoot],
      });
      servers.push(srv);
      const addr = await srv.start();

      const unauthDiscover = await fetch(`${addr.url}/api/projects/discover`);
      expect(unauthDiscover.status).toBe(401);

      const unauthProjects = await fetch(`${addr.url}/api/projects`);
      expect(unauthProjects.status).toBe(401);

      const authDiscover = await fetch(`${addr.url}/api/projects/discover`, {
        headers: { Authorization: 'Bearer discover-secret' },
      });
      expect(authDiscover.status).toBe(200);
      expect(await authDiscover.json()).toEqual({
        roots: [path.resolve(wsRoot)],
        candidates: [
          {
            repo_path: path.resolve(repoOne),
            name: 'repo-one',
            already_registered: false,
            existing_project_id: null,
            has_bates_db: false,
          },
        ],
      });

      // Cookie session also grants read access when requireAuthRead is enabled
      const sessionRes = await fetch(`${addr.url}/api/auth/session`, {
        method: 'POST',
        headers: { Authorization: 'Bearer discover-secret' },
      });
      expect(sessionRes.status).toBe(200);
      const cookiePair = (sessionRes.headers.get('set-cookie') ?? '').split(';')[0]!;
      const cookieDiscover = await fetch(`${addr.url}/api/projects/discover`, {
        headers: { Cookie: cookiePair },
      });
      expect(cookieDiscover.status).toBe(200);
    });
  });

  describe('Kanvas / Phase 4b HTTP routes & SSE broadcasts', () => {
    it('supports /api/groups, /api/proposals, /api/proposals/approve-all, /api/cards/:id/notes, /api/cards/:id/ask, /api/cards/:id/yolo, /api/cards/:id/finish, /api/groups/:id/reorder, and /api/cards/:id/dependencies', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-phase4b-http-'));
      tempDirs.push(tmpDir);
      const dbPath = path.join(tmpDir, 'board.db');
      const artifactsDir = path.join(tmpDir, 'artifacts');
      const sqliteStore = new SqliteStore(dbPath, {
        dag_engine: new DefaultDagEngine(),
      });
      const srv = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        host: '127.0.0.1',
        port: 0,
        bearerToken: 'kanvas-secret',
      });
      servers.push(srv);
      const addr = await srv.start();
      const authHeaders = {
        Authorization: 'Bearer kanvas-secret',
        'Content-Type': 'application/json',
      };

      try {
        // 1. Auth required on mutating routes
        const unauthGroupRes = await fetch(`${addr.url}/api/groups`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Core', prefix: 'CORE' }),
        });
        expect(unauthGroupRes.status).toBe(401);

        // 2. Create & update & list groups
        const createGrpRes = await fetch(`${addr.url}/api/groups`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ name: 'Core Engine', prefix: 'core', color: '#2bb3a3' }),
        });
        expect(createGrpRes.status).toBe(201);
        const createdGrp = (await createGrpRes.json()) as {
          group: { id: string; prefix: string; name: string };
        };
        expect(createdGrp.group.prefix).toBe('CORE');

        const patchGrpRes = await fetch(`${addr.url}/api/groups/${createdGrp.group.id}`, {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ name: 'Core Runtime' }),
        });
        expect(patchGrpRes.status).toBe(200);
        const listGrpRes = await fetch(`${addr.url}/api/groups`);
        expect(listGrpRes.status).toBe(200);
        const grpListBody = (await listGrpRes.json()) as {
          groups: Array<{ id: string; name: string }>;
        };
        expect(grpListBody.groups).toHaveLength(1);
        expect(grpListBody.groups[0]?.name).toBe('Core Runtime');

        // 3. Propose single task & batch propose & withdraw & approve & approve-all
        const proposeOneRes = await fetch(`${addr.url}/api/proposals`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            id: 'k_1',
            title: 'Proposed task 1',
            group_id: createdGrp.group.id,
          }),
        });
        expect(proposeOneRes.status).toBe(201);
        const proposeOne = (await proposeOneRes.json()) as CreateCardResult;
        expect(proposeOne.card.column).toBe('backlog');
        expect(proposeOne.card.display_id).toBe('CORE-01');

        const batchRes = await fetch(`${addr.url}/api/proposals/batch`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            groups: [{ name: 'UI Track', prefix: 'UI', color: '#6366f1' }],
            tasks: [
              { id: 'k_2', title: 'Proposed task 2', group_id: createdGrp.group.id },
              { id: 'k_3', title: 'Proposed task 3', group: 'UI' },
              { id: 'k_4', title: 'Proposed task 4 (withdraw me)', group: 'UI' },
            ],
          }),
        });
        expect(batchRes.status).toBe(201);
        const batchBody = (await batchRes.json()) as {
          groups: Array<{ id: string }>;
          cards: Card[];
        };
        expect(batchBody.groups).toHaveLength(1);
        expect(batchBody.cards).toHaveLength(3);

        const withdrawRes = await fetch(`${addr.url}/api/cards/k_4/proposal`, {
          method: 'DELETE',
          headers: authHeaders,
          body: JSON.stringify({}),
        });
        expect(withdrawRes.status).toBe(200);
        expect((await withdrawRes.json()) as { withdrawn: boolean }).toMatchObject({
          withdrawn: true,
          card_id: 'k_4',
        });

        const approveOneRes = await fetch(`${addr.url}/api/cards/k_1/approve`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        });
        expect(approveOneRes.status).toBe(200);
        const approveOneBody = (await approveOneRes.json()) as { card: Card };
        expect(approveOneBody.card.column).toBe('ready');

        const approveAllRes = await fetch(`${addr.url}/api/proposals/approve-all`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        });
        expect(approveAllRes.status).toBe(200);
        const approveAllBody = (await approveAllRes.json()) as { count: number };
        expect(approveAllBody.count).toBe(2);

        // 4. Dependencies add, cycle guard, and remove
        const depAddRes = await fetch(`${addr.url}/api/cards/k_2/dependencies`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ depends_on_id: 'k_1' }),
        });
        expect(depAddRes.status).toBe(201);

        const cycleRes = await fetch(`${addr.url}/api/cards/k_1/dependencies`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ depends_on_id: 'k_2' }),
        });
        expect(cycleRes.status).toBe(422);
        const cycleBody = (await cycleRes.json()) as { error?: { code?: string } };
        expect(cycleBody.error?.code).toBe('DAG_CYCLE');

        const depDelRes = await fetch(`${addr.url}/api/cards/k_2/dependencies/k_1`, {
          method: 'DELETE',
          headers: authHeaders,
          body: JSON.stringify({}),
        });
        expect(depDelRes.status).toBe(200);
        expect(await fetch(`${addr.url}/api/cards/k_2/dependencies`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ depends_on_id: 'k_1' }),
        }).then((r) => r.status)).toBe(201);

        // 5. Reorder group cards (manual order)
        const reorderRes = await fetch(
          `${addr.url}/api/groups/${createdGrp.group.id}/reorder`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ card_ids: ['k_2', 'k_1'] }),
          },
        );
        expect(reorderRes.status).toBe(200);
        const reorderBody = (await reorderRes.json()) as { cards: Card[] };
        expect(reorderBody.cards.map((c) => c.id)).toEqual(['k_2', 'k_1']);

        // 6. Ask human + task_notes CRUD (note clears waiting_for_human)
        const askRes = await fetch(`${addr.url}/api/cards/k_1/ask`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ question: 'Which port should SSE bind?' }),
        });
        expect(askRes.status).toBe(200);
        const askBody = (await askRes.json()) as {
          card: Card;
          note: { id: string; kind: string };
        };
        expect(askBody.card.waiting_for_human).toBe(true);
        expect(askBody.note.kind).toBe('question');

        const addNoteRes = await fetch(`${addr.url}/api/cards/k_1/notes`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ body: 'Use port 4242', kind: 'note' }),
        });
        expect(addNoteRes.status).toBe(201);
        const addNoteBody = (await addNoteRes.json()) as {
          card: Card;
          note: { id: string; body: string };
        };
        expect(addNoteBody.card.waiting_for_human).toBe(false);

        const patchNoteRes = await fetch(
          `${addr.url}/api/cards/k_1/notes/${addNoteBody.note.id}`,
          {
            method: 'PATCH',
            headers: authHeaders,
            body: JSON.stringify({ body: 'Use port 4242 on loopback' }),
          },
        );
        expect(patchNoteRes.status).toBe(200);

        const listNotesRes = await fetch(`${addr.url}/api/cards/k_1/notes`);
        expect(listNotesRes.status).toBe(200);
        const listNotesBody = (await listNotesRes.json()) as {
          notes: Array<{ id: string; body: string; edited_at: string | null }>;
        };
        expect(listNotesBody.notes).toHaveLength(2);
        expect(listNotesBody.notes[1]?.edited_at).not.toBeNull();

        const delNoteRes = await fetch(
          `${addr.url}/api/cards/k_1/notes/${addNoteBody.note.id}`,
          {
            method: 'DELETE',
            headers: authHeaders,
            body: JSON.stringify({}),
          },
        );
        expect(delNoteRes.status).toBe(200);

        // 7. YOLO mode + finishTask (agent Verified YOLO auto_done)
        const yoloRes = await fetch(`${addr.url}/api/cards/k_2/yolo`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ yolo_mode: 'yolo' }),
        });
        expect(yoloRes.status).toBe(200);
        const yoloBody = (await yoloRes.json()) as { card: Card };
        expect(yoloBody.card.yolo_mode).toBe('yolo');

        const claim = await sqliteStore.claimCard(
          {
            card_id: 'k_1',
            agent_id: 'worker-1',
            session_id: 'sess-1',
          },
          { actor_type: 'agent', actor_id: 'worker-1' },
        );

        const finishRes = await fetch(`${addr.url}/api/cards/k_1/finish`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            agent_id: 'worker-1',
            session_id: 'sess-1',
            lease_token: claim.lease_token,
            summary: 'Implemented core runtime',
            receipt: {
              branch: 'feat/k1',
              commit_shas: ['abc1234'],
              diffstat: '1 file changed, 10 insertions(+)',
              test_command: 'npm test',
              test_exit_code: 0,
            },
            actor: { actor_type: 'agent', actor_id: 'worker-1' },
          }),
        });
        expect(finishRes.status).toBe(200);
        const finishBody = (await finishRes.json()) as {
          column: string;
          yolo_outcome: string;
        };
        expect(finishBody.column).toBe('done');
        expect(finishBody.yolo_outcome).toBe('auto_done');

        // 8. Human finish on non-leased card
        const startK3 = await sqliteStore.getCardOrThrow('k_3');
        await sqliteStore.updateCard(
          { id: 'k_3', expected_version: startK3.version, column: 'in_progress', started_by: 'human' },
          { actor_type: 'user', actor_id: 'local-operator' },
        );
        const humanFinishRes = await fetch(`${addr.url}/api/cards/k_3/finish`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ summary: 'Verified manually by operator', target_column: 'done' }),
        });
        expect(humanFinishRes.status).toBe(200);
        const humanFinishBody = (await humanFinishRes.json()) as { column: string };
        expect(humanFinishBody.column).toBe('done');

        // 9. GET /api/board with group_prefix filter & groups/dependencies projection
        const boardFilteredRes = await fetch(
          `${addr.url}/api/board?group_prefix=CORE&include_done=true`,
        );
        expect(boardFilteredRes.status).toBe(200);
        const boardFiltered = (await boardFilteredRes.json()) as {
          cards: Array<{ id: string }>;
          groups: Array<{ id: string; prefix: string }>;
          dependencies: CardDependency[];
        };
        expect(boardFiltered.groups).toHaveLength(2);
        expect(boardFiltered.dependencies.some((d) => d.card_id === 'k_2' && d.depends_on_id === 'k_1')).toBe(true);
        expect(boardFiltered.cards.map((c) => c.id).sort()).toEqual(['k_1', 'k_2']);
      } finally {
        await srv.stop();
        await sqliteStore.close();
      }
    });
  });

  describe('Phase 5a: Magic-Byte Image Validation, Cross-Board SSE Inbox, Tray Close & Single-Use QR Handoff', () => {
    it('enforces magic-byte raster image validation (PNG/JPEG/GIF/WebP pass, SVG/spoof/mismatched ext/>10MiB fail), preserves non-images, and serves CSP sandbox', async () => {
      const { port, token } = await createTestServer({
        maxBodyBytes: 20 * 1024 * 1024,
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      const validSamples: Array<{
        mime: string;
        label: string;
        bytes: Buffer;
      }> = [
        {
          mime: 'image/png',
          label: 'shot.png',
          bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
        },
        {
          mime: 'image/jpeg',
          label: 'photo.jpg',
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
        },
        {
          mime: 'image/gif',
          label: 'anim.gif',
          bytes: Buffer.from('GIF89a\x01\x00\x01\x00', 'binary'),
        },
        {
          mime: 'image/webp',
          label: 'pic.webp',
          bytes: Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'),
        },
      ];

      for (const sample of validSamples) {
        const res = await fetch(`${baseUrl}/api/artifacts`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            card_id: 'card_0001',
            agent_id: 'operator',
            kind: 'image',
            mime_type: sample.mime,
            label: sample.label,
            content_base64: sample.bytes.toString('base64'),
          }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as { artifact: Artifact };
        expect(body.artifact.mime_type).toBe(sample.mime);

        const getRes = await fetch(
          `${baseUrl}/api/artifacts/${encodeURIComponent(body.artifact.id)}`,
        );
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('content-security-policy')).toBe(
          "default-src 'none'; sandbox",
        );
        expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
      }

      // List card artifacts
      const listRes = await fetch(`${baseUrl}/api/cards/card_0001/artifacts`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { artifacts: Artifact[] };
      expect(listJson.artifacts.length).toBe(4);

      // Non-image text/diff log remains accepted
      const logRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'agent-ci',
          kind: 'diff',
          mime_type: 'text/plain',
          label: 'patch.diff',
          content_base64: Buffer.from('diff --git a/a b/a\n', 'utf8').toString('base64'),
        }),
      });
      expect(logRes.status).toBe(201);

      // SVG rejected (by mime, by .svg extension, and by XML/SVG content)
      const svgMimeRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'operator',
          kind: 'image',
          mime_type: 'image/svg+xml',
          label: 'xss.svg',
          content_base64: Buffer.from('<svg onload="alert(1)"></svg>', 'utf8').toString(
            'base64',
          ),
        }),
      });
      expect(svgMimeRes.status).toBe(415);

      const svgDisguisedRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'operator',
          kind: 'file',
          mime_type: 'text/plain',
          label: 'innocent.txt',
          content_base64: Buffer.from('<?xml version="1.0"?><svg></svg>', 'utf8').toString(
            'base64',
          ),
        }),
      });
      expect(svgDisguisedRes.status).toBe(415);

      // Spoofed PNG magic bytes rejected
      const spoofRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'operator',
          kind: 'image',
          mime_type: 'image/png',
          label: 'fake.png',
          content_base64: Buffer.from('NOT_A_PNG_FILE', 'utf8').toString('base64'),
        }),
      });
      expect(spoofRes.status).toBe(415);

      // Mismatched extension (.jpg with PNG bytes) rejected
      const mismatchExtRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'operator',
          kind: 'image',
          mime_type: 'image/png',
          label: 'wrong.jpg',
          content_base64: Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
          ]).toString('base64'),
        }),
      });
      expect(mismatchExtRes.status).toBe(415);

      // >10 MiB image rejected
      const hugePng = Buffer.alloc(10 * 1024 * 1024 + 16, 0);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(hugePng, 0);
      const hugeRes = await fetch(`${baseUrl}/api/artifacts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          card_id: 'card_0001',
          agent_id: 'operator',
          kind: 'image',
          mime_type: 'image/png',
          label: 'huge.png',
          content_base64: hugePng.toString('base64'),
        }),
      });
      expect(hugeRes.status).toBe(400);
    });

    it('aggregates cross-board GET /api/inbox, streams /api/inbox/events + /api/events?scope=all, and closes tray board without deleting DB', async () => {
      const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-inbox-'));
      tempDirs.push(rootDir);
      const regPath = path.join(rootDir, 'projects.json');
      const repoA = path.join(rootDir, 'alpha');
      const repoB = path.join(rootDir, 'beta');
      await fs.mkdir(path.join(repoA, '.bates'), { recursive: true });
      await fs.mkdir(path.join(repoB, '.bates'), { recursive: true });
      const dbPathA = path.join(repoA, '.bates', 'bates.db');
      const artifactsA = path.join(repoA, '.bates', 'artifacts');

      const storeA = new SqliteStore(dbPathA, {
        dag_engine: new DefaultDagEngine(),
        receipt_verifier: new GitReceiptVerifier(),
      });
      await storeA.upsertBoardMeta({ id: 'default', name: 'Alpha Board' }, {
        actor_type: 'user',
        actor_id: 'local-operator',
      });
      await storeA.createCard(
        { id: 'a_rev', title: 'Alpha review card', column: 'review' },
        { actor_type: 'user', actor_id: 'local-operator' },
      );

      const srv = createBatesServer({
        store: storeA,
        artifactsDir: artifactsA,
        bearerToken: 'test-inbox-token',
        enableProjectRegistry: true,
        projectsRegistryPath: regPath,
        defaultRepoPath: repoA,
        defaultDbPath: dbPathA,
        defaultProjectName: 'Alpha Board',
        walPollIntervalMs: 40,
      });
      servers.push(srv);
      const addr = await srv.start();
      const authHeaders = {
        Authorization: 'Bearer test-inbox-token',
        'Content-Type': 'application/json',
      };

      try {
        // Register second project Beta Board
        const addBRes = await fetch(`${addr.url}/api/projects`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ repo_path: repoB, name: 'Beta Board', activate: false }),
        });
        expect(addBRes.status).toBe(201);
        const addedB = (await addBRes.json()) as { project: { id: string; db_path: string } };

        // Create proposal + ask question on Beta Board while Alpha remains active
        const propB = await fetch(
          `${addr.url}/api/proposals?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ id: 'b_prop', title: 'Beta proposal' }),
          },
        );
        expect(propB.status).toBe(201);

        const cardBAsk = await fetch(
          `${addr.url}/api/cards?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ id: 'b_ask', title: 'Beta question card', column: 'in_progress' }),
          },
        );
        expect(cardBAsk.status).toBe(201);
        const askRes = await fetch(
          `${addr.url}/api/cards/b_ask/ask?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ question: 'Use PNG or WebP?' }),
          },
        );
        expect(askRes.status).toBe(200);

        // GET /api/inbox returns all open attention items pinned with waiting_for_human first
        const inboxRes = await fetch(`${addr.url}/api/inbox`);
        expect(inboxRes.status).toBe(200);
        const inboxBody = (await inboxRes.json()) as {
          items: Array<{
            project_id: string;
            project_name: string;
            card_id: string;
            attention_type: string;
            active_lease_agent_id: string | null;
            review_verdict: string | null;
            question_text: string | null;
          }>;
          counts: { total: number; waiting_for_human: number; review: number; proposed: number };
        };
        expect(inboxBody.counts).toEqual({
          total: 3,
          waiting_for_human: 1,
          review: 1,
          proposed: 1,
        });
        expect(inboxBody.items[0]?.attention_type).toBe('waiting_for_human');
        expect(inboxBody.items[0]?.card_id).toBe('b_ask');
        expect(inboxBody.items[0]?.project_name).toBe('Beta Board');
        expect(inboxBody.items[0]?.question_text).toBe('Use PNG or WebP?');
        expect(inboxBody.items[1]?.attention_type).toBe('review');
        expect(inboxBody.items[1]?.card_id).toBe('a_rev');
        expect(inboxBody.items[1]?.active_lease_agent_id).toBeNull();
        expect(inboxBody.items[1]?.review_verdict).toBeNull();
        expect(inboxBody.items[2]?.attention_type).toBe('proposed');

        // Approving a review card (even while it stays in 'review') excludes it from actionable Inbox items
        const approveARevRes = await fetch(`${addr.url}/api/cards/a_rev/review`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ decision: 'approve', note: 'Approved for closeout' }),
        });
        expect(approveARevRes.status).toBe(200);
        const afterApproveInboxRes = await fetch(`${addr.url}/api/inbox`);
        expect(afterApproveInboxRes.status).toBe(200);
        const afterApproveInbox = (await afterApproveInboxRes.json()) as typeof inboxBody;
        expect(afterApproveInbox.items.some((i) => i.card_id === 'a_rev')).toBe(false);
        expect(afterApproveInbox.counts).toEqual({
          total: 2,
          waiting_for_human: 1,
          review: 0,
          proposed: 1,
        });

        // Subscribe to /api/inbox/events AND /api/events?scope=all
        const abortInbox = new AbortController();
        const abortScopeAll = new AbortController();
        const inboxSseRes = await fetch(`${addr.url}/api/inbox/events`, {
          signal: abortInbox.signal,
        });
        const scopeAllSseRes = await fetch(`${addr.url}/api/events?scope=all`, {
          signal: abortScopeAll.signal,
        });
        expect(inboxSseRes.status).toBe(200);
        expect(scopeAllSseRes.status).toBe(200);

        const inboxReader = inboxSseRes.body!.getReader();
        const scopeReader = scopeAllSseRes.body!.getReader();
        const decoder = new TextDecoder();

        // Trigger proposal_created, task_started, task_finished, agent_asked on Beta Board
        await fetch(
          `${addr.url}/api/proposals?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ id: 'b_live', title: 'Live cross-board card' }),
          },
        );
        await fetch(
          `${addr.url}/api/cards/b_live/approve?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ expected_version: 1 }),
          },
        );
        await fetch(
          `${addr.url}/api/cards/b_live?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'PATCH',
            headers: authHeaders,
            body: JSON.stringify({ expected_version: 2, column: 'in_progress' }),
          },
        );
        await fetch(
          `${addr.url}/api/cards/b_live/ask?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ question: 'Confirm cross-board toast?' }),
          },
        );
        await fetch(
          `${addr.url}/api/cards/b_live?project=${encodeURIComponent(addedB.project.id)}`,
          {
            method: 'PATCH',
            headers: authHeaders,
            body: JSON.stringify({ expected_version: 4, column: 'review' }),
          },
        );

        const readEventsUntil = async (
          reader: ReadableStreamDefaultReader<Uint8Array>,
          expectedNames: string[],
        ): Promise<SseFrame[]> => {
          let buf = '';
          const collected: SseFrame[] = [];
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const frames = parseSseFrames(buf);
            for (const f of frames) {
              if (!collected.some((x) => x.event === f.event && x.data === f.data)) {
                collected.push(f);
              }
            }
            if (expectedNames.every((name) => collected.some((f) => f.event === name))) {
              break;
            }
          }
          return collected;
        };

        const inboxFrames = await readEventsUntil(inboxReader, [
          'proposal_created',
          'task_started',
          'agent_asked',
          'task_finished',
        ]);
        const scopeFrames = await readEventsUntil(scopeReader, [
          'proposal_created',
          'agent_asked',
        ]);
        abortInbox.abort();
        abortScopeAll.abort();

        const askedFrame = inboxFrames.find((f) => f.event === 'agent_asked');
        expect(askedFrame).toBeDefined();
        const askedPayload = JSON.parse(askedFrame!.data) as {
          project_id: string;
          project_name: string;
          card_id: string;
          question_text: string;
        };
        expect(askedPayload.project_id).toBe(addedB.project.id);
        expect(askedPayload.project_name).toBe('Beta Board');
        expect(askedPayload.card_id).toBe('b_live');
        expect(askedPayload.question_text).toBe('Confirm cross-board toast?');
        expect(scopeFrames.some((f) => f.event === 'agent_asked')).toBe(true);

        // Tray close unregisters Beta Board without deleting its DB file
        const closeRes = await fetch(
          `${addr.url}/api/projects/${encodeURIComponent(addedB.project.id)}/close`,
          {
            method: 'POST',
            headers: authHeaders,
          },
        );
        expect(closeRes.status).toBe(200);
        const closeJson = (await closeRes.json()) as {
          closed_project: { id: string };
          db_preserved: boolean;
          registry: { projects: Array<{ id: string }> };
        };
        expect(closeJson.closed_project.id).toBe(addedB.project.id);
        expect(closeJson.db_preserved).toBe(true);
        expect(closeJson.registry.projects.some((p) => p.id === addedB.project.id)).toBe(
          false,
        );
        const betaDbStat = await fs.stat(addedB.project.db_path);
        expect(betaDbStat.isFile()).toBe(true);
      } finally {
        await srv.stop();
        await storeA.close();
      }
    });

    it('mints single-use QR handoff codes, sets HttpOnly SameSite=Lax Path=/ session cookie, rejects replay/expiry, and enforces BATES_ALLOWED_HOSTS', async () => {
      const { port, token } = await createTestServer({
        host: '0.0.0.0',
        allowNonLoopback: true,
        allowedHosts: ['100.64.9.9', 'bates.tailnet.ts.net'],
        requireAuthRead: true,
        qrHost: 'bates.tailnet.ts.net',
        qrHandoffTtlMs: 250,
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      // Unauthenticated mint rejected
      const unauthMint = await fetch(`${baseUrl}/api/auth/qr-handoff`, {
        method: 'POST',
      });
      expect(unauthMint.status).toBe(401);

      // Remote/non-loopback Host header rejected on mint
      const remoteMint = await sendRawRequest({
        port,
        method: 'POST',
        path: '/api/auth/qr-handoff',
        headers: {
          Authorization: `Bearer ${token}`,
          Host: `bates.tailnet.ts.net:${String(port)}`,
        },
      });
      expect(remoteMint.statusCode).toBe(403);

      // Local authenticated operator mint succeeds and never leaks bearer token
      const mintRes = await fetch(`${baseUrl}/api/auth/qr-handoff`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      expect(mintRes.status).toBe(200);
      const minted = (await mintRes.json()) as {
        url: string;
        expires_at: string;
        host: string;
      };
      expect(minted.host).toBe('bates.tailnet.ts.net');
      expect(minted.url).toContain(`http://bates.tailnet.ts.net:${String(port)}/auth/qr?code=`);
      expect(minted.url).not.toContain(token);

      const parsedUrl = new URL(minted.url);
      const codeParam = parsedUrl.searchParams.get('code')!;
      expect(codeParam.length).toBeGreaterThan(20);

      // Forbidden Host header still blocked by BATES_ALLOWED_HOSTS
      const evilHostRes = await sendRawRequest({
        port,
        method: 'GET',
        path: `/auth/qr?code=${encodeURIComponent(codeParam)}`,
        headers: { Host: `evil.attacker.com:${String(port)}` },
      });
      expect(evilHostRes.statusCode).toBe(403);

      // Valid Tailscale Host exchanges single-use code for HttpOnly session cookie & redirects to /
      const redeemRes = await sendRawRequest({
        port,
        method: 'GET',
        path: `/auth/qr?code=${encodeURIComponent(codeParam)}`,
        headers: { Host: `bates.tailnet.ts.net:${String(port)}` },
      });
      expect(redeemRes.statusCode).toBe(302);
      expect(redeemRes.headers.location).toBe('/');
      const rawSetCookie = redeemRes.headers['set-cookie'];
      const setCookie = Array.isArray(rawSetCookie) ? (rawSetCookie[0] ?? '') : (rawSetCookie ?? '');
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Path=/');
      expect(setCookie).not.toContain(token);

      // Cookie grants read access under requireAuthRead while raw unauth read is 401
      const cookiePair = setCookie.split(';')[0]!;
      const unauthRead = await sendRawRequest({
        port,
        method: 'GET',
        path: '/api/board',
        headers: { Host: `bates.tailnet.ts.net:${String(port)}` },
      });
      expect(unauthRead.statusCode).toBe(401);

      const authedRead = await sendRawRequest({
        port,
        method: 'GET',
        path: '/api/board',
        headers: {
          Host: `bates.tailnet.ts.net:${String(port)}`,
          Cookie: cookiePair,
        },
      });
      expect(authedRead.statusCode).toBe(200);

      // Replay rejected with 410
      const replayRes = await sendRawRequest({
        port,
        method: 'GET',
        path: `/auth/qr?code=${encodeURIComponent(codeParam)}`,
        headers: { Host: `bates.tailnet.ts.net:${String(port)}` },
      });
      expect(replayRes.statusCode).toBe(410);

      // Unknown code rejected with 401
      const bogusRes = await sendRawRequest({
        port,
        method: 'GET',
        path: '/auth/qr?code=bogus_invalid_code',
        headers: { Host: `bates.tailnet.ts.net:${String(port)}` },
      });
      expect(bogusRes.statusCode).toBe(401);

      // Expired code rejected with 410
      const mintExpireRes = await fetch(`${baseUrl}/api/auth/qr-handoff`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const mintedExpire = (await mintExpireRes.json()) as { url: string };
      const expireCode = new URL(mintedExpire.url).searchParams.get('code')!;
      await new Promise((r) => setTimeout(r, 300));
      const expiredRes = await sendRawRequest({
        port,
        method: 'GET',
        path: `/auth/qr?code=${encodeURIComponent(expireCode)}`,
        headers: { Host: `bates.tailnet.ts.net:${String(port)}` },
      });
      expect(expiredRes.statusCode).toBe(410);
    });
  });

  describe('Department concurrency limits & capacity API (/api/departments, /api/board)', () => {
    it('serves DepartmentCapacity on GET /api/board and GET /api/departments, and validates PATCH /api/departments/:id and PATCH /api/departments', async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-dept-api-'));
      tempDirs.push(tempDir);
      const dbPath = path.join(tempDir, 'bates.db');
      const artifactsDir = path.join(tempDir, 'artifacts');
      await fs.mkdir(artifactsDir, { recursive: true });

      const sqliteStore = new SqliteStore(dbPath);
      const token = 'dept-api-secret';
      const server = createBatesServer({
        store: sqliteStore,
        artifactsDir,
        bearerToken: token,
        leaseSweepIntervalMs: 0,
      });
      const addr = await server.start();

      try {
        const actor: ActorContext = { actor_type: 'user', actor_id: 'operator' };
        await sqliteStore.upsertDepartment(
          {
            id: 'core',
            name: 'Core Engineering',
            hue: '#2bb3a3',
            wip_limit: 1,
            model_policy_json: JSON.stringify({ allowed_models: ['flash'] }),
            budget_cap_usd: 25,
            room_zone_json: JSON.stringify({ x: 0, y: 0, width: 10, height: 8 }),
          },
          actor,
        );
        await sqliteStore.createCard(
          { id: 'c_core_1', title: 'Core task', column: 'ready', department: 'core' },
          actor,
        );
        await sqliteStore.claimCard(
          {
            card_id: 'c_core_1',
            agent_id: 'worker_1',
            session_id: 'sess_1',
            agent_model: 'flash',
          },
          { actor_type: 'agent', actor_id: 'worker_1', session_id: 'sess_1', agent_model: 'flash' },
        );

        // 1. GET /api/board includes departments: DepartmentCapacity[]
        const boardRes = await fetch(`${addr.url}/api/board`);
        expect(boardRes.status).toBe(200);
        const boardJson = (await boardRes.json()) as { departments: DepartmentCapacity[] };
        expect(boardJson.departments).toEqual([
          expect.objectContaining({
            id: 'core',
            name: 'Core Engineering',
            wip_limit: 1,
            active_count: 1,
            at_capacity: true,
          }),
        ]);

        // 2. GET /api/departments returns 200 { departments }
        const listRes = await fetch(`${addr.url}/api/departments`);
        expect(listRes.status).toBe(200);
        const listJson = (await listRes.json()) as { departments: DepartmentCapacity[] };
        expect(listJson.departments).toEqual(boardJson.departments);

        // 3. Auth & Origin & Zod guards on PATCH /api/departments/:id
        const unauthPatch = await fetch(`${addr.url}/api/departments/core`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wip_limit: 0 }),
        });
        expect(unauthPatch.status).toBe(401);

        const badOriginPatch = await sendRawRequest({
          port: addr.port,
          method: 'PATCH',
          path: '/api/departments/core',
          headers: {
            Host: `127.0.0.1:${String(addr.port)}`,
            Origin: 'https://evil.attacker',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 0 }),
        });
        expect(badOriginPatch.statusCode).toBe(403);

        const negativeRes = await fetch(`${addr.url}/api/departments/core`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: -1 }),
        });
        expect(negativeRes.status).toBe(400);
        expect((await negativeRes.json()) as { error: { code: string } }).toMatchObject({
          error: { code: 'VALIDATION_ERROR' },
        });

        const floatRes = await fetch(`${addr.url}/api/departments/core`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 1.5 }),
        });
        expect(floatRes.status).toBe(400);

        // 4. PATCH /api/departments/:id preserves existing fields when omitted and sets unlimited (0)
        const patchCoreRes = await fetch(`${addr.url}/api/departments/core`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 0 }),
        });
        expect(patchCoreRes.status).toBe(200);
        const patchCoreJson = (await patchCoreRes.json()) as {
          department: DepartmentCapacity;
          departments: DepartmentCapacity[];
        };
        expect(patchCoreJson.department).toMatchObject({
          id: 'core',
          name: 'Core Engineering',
          hue: '#2bb3a3',
          wip_limit: 0,
          budget_cap_usd: 25,
          active_count: 1,
          at_capacity: false,
        });
        expect(JSON.parse(patchCoreJson.department.model_policy_json)).toEqual({
          allowed_models: ['flash'],
        });

        // 5. PATCH /api/departments/:id synthesizes title/hue defaults for unseeded department
        const patchNewRes = await fetch(`${addr.url}/api/departments/qa_ops`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 3 }),
        });
        expect(patchNewRes.status).toBe(200);
        const patchNewJson = (await patchNewRes.json()) as {
          department: DepartmentCapacity;
          departments: DepartmentCapacity[];
        };
        expect(patchNewJson.department).toMatchObject({
          id: 'qa_ops',
          name: 'Qa Ops',
          wip_limit: 3,
          active_count: 0,
          at_capacity: false,
        });
        expect(patchNewJson.department.hue).toMatch(/^#[0-9a-f]{6}$/i);

        // 6. PATCH /api/departments bulk-updates all existing departments
        const bulkAllRes = await fetch(`${addr.url}/api/departments`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 1 }),
        });
        expect(bulkAllRes.status).toBe(200);
        const bulkAllJson = (await bulkAllRes.json()) as { departments: DepartmentCapacity[] };
        expect(bulkAllJson.departments).toHaveLength(2);
        expect(bulkAllJson.departments.find((d) => d.id === 'core')).toMatchObject({
          wip_limit: 1,
          active_count: 1,
          at_capacity: true,
        });
        expect(bulkAllJson.departments.find((d) => d.id === 'qa_ops')).toMatchObject({
          wip_limit: 1,
          active_count: 0,
          at_capacity: false,
        });

        // 7. PATCH /api/departments with explicit department_ids creates/updates specified ones only
        const bulkIdsRes = await fetch(`${addr.url}/api/departments`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: 5, department_ids: ['qa_ops', 'art'] }),
        });
        expect(bulkIdsRes.status).toBe(200);
        const bulkIdsJson = (await bulkIdsRes.json()) as { departments: DepartmentCapacity[] };
        expect(bulkIdsJson.departments.find((d) => d.id === 'core')?.wip_limit).toBe(1);
        expect(bulkIdsJson.departments.find((d) => d.id === 'qa_ops')?.wip_limit).toBe(5);
        expect(bulkIdsJson.departments.find((d) => d.id === 'art')).toMatchObject({
          id: 'art',
          name: 'Art',
          hue: '#e07a63',
          wip_limit: 5,
          active_count: 0,
          at_capacity: false,
        });

        // 8. Bulk validation rejects negative wip_limit
        const badBulkRes = await fetch(`${addr.url}/api/departments`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ wip_limit: -2 }),
        });
        expect(badBulkRes.status).toBe(400);
      } finally {
        await server.stop();
        await sqliteStore.close();
      }
    });

    it('enforces requireAuthRead on GET /api/departments when enabled', async () => {
      const store = new MemoryServerStore();
      const server = createBatesServer({
        store,
        artifactsDir: '/tmp/bates-test-artifacts',
        bearerToken: 'read-secret',
        requireAuthRead: true,
        leaseSweepIntervalMs: 0,
      });
      const addr = await server.start();

      try {
        const unauthRes = await fetch(`${addr.url}/api/departments`);
        expect(unauthRes.status).toBe(401);

        const authedRes = await fetch(`${addr.url}/api/departments`, {
          headers: { Authorization: 'Bearer read-secret' },
        });
        expect(authedRes.status).toBe(200);
        expect((await authedRes.json()) as { departments: DepartmentCapacity[] }).toEqual({
          departments: [],
        });
      } finally {
        await server.stop();
      }
    });
  });
});
