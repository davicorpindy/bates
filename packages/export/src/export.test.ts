import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EVENT_TYPES,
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
  type CardDependency,
  type CardComment,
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
import { afterEach, describe, expect, it } from 'vitest';
import {
  FileExportAdapter,
  compareStrings,
  exportBoard,
  formatCardMarkdown,
  importBoard,
  migrateProjectKanban,
  migrateProjectKanbanData,
} from './index.js';

const FIXED_ISO = '2026-12-14T01:00:00.000Z';

const TEST_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator',
};

/**
 * Clean, local in-memory Store implementation for testing @bates/export.
 */
class MemoryTestStore implements Store {
  private readonly nowFn: () => Date;
  private boardMeta: BoardMeta | null = null;
  private readonly cards = new Map<string, Card>();
  private readonly dependencies: CardDependency[] = [];
  private readonly decisions = new Map<string, Decision>();
  private readonly releases = new Map<string, Release>();
  private readonly departments = new Map<string, Department>();
  private readonly agents = new Map<string, AgentIdentity>();
  private readonly leases = new Map<string, Lease>();
  private readonly receipts = new Map<string, Receipt>();
  private readonly artifacts = new Map<string, Artifact>();
  private readonly events: EventRecord[] = [];
  private readonly idempotency = new Map<string, IdempotencyRecord>();
  private readonly exportHashes = new Map<string, ExportHashRecord>();
  private idCounter = 0;

  constructor(nowFn: () => Date = () => new Date(FIXED_ISO)) {
    this.nowFn = nowFn;
  }

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}_${String(this.idCounter).padStart(4, '0')}`;
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  async close(): Promise<void> {
    return;
  }

  async getBoardMeta(): Promise<BoardMeta | null> {
    return this.boardMeta ? { ...this.boardMeta } : null;
  }

  async upsertBoardMeta(
    input: UpsertBoardMetaInput,
    actor: ActorContext,
  ): Promise<BoardMeta> {
    const now = this.nowIso();
    const next: BoardMeta = {
      id: input.id ?? this.boardMeta?.id ?? 'default',
      name: input.name,
      description: input.description ?? '',
      config_json: input.config_json ?? '{}',
      created_at: this.boardMeta?.created_at ?? now,
      updated_at: now,
    };
    this.boardMeta = next;
    await this.appendEvent({
      event_type: EVENT_TYPES.BOARD_UPDATED,
      entity_type: 'board',
      entity_id: next.id,
      actor,
      after_json: JSON.stringify(next),
    });
    return { ...next };
  }

  async getBoardSnapshot(query?: BoardSnapshotInput): Promise<BoardSnapshotOutput> {
    const counts = {
      backlog: 0,
      ready: 0,
      in_progress: 0,
      review: 0,
      blocked: 0,
      done: 0,
      archived: 0,
    };
    const cards = await this.listCards({
      department: query?.department,
      repo: query?.repo,
      columns: query?.columns,
      target_release: query?.target_release,
      limit: query?.limit,
    });
    for (const card of this.cards.values()) {
      counts[card.column] += 1;
    }
    return {
      counts,
      cards: cards.map((c) => ({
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
      active_agents: [],
      latest_event_seq: this.events.length,
      truncated: false,
    };
  }

  async createCard(input: CreateCardInput, actor: ActorContext): Promise<CreateCardResult> {
    const id = input.id ?? this.nextId('card');
    if (this.cards.has(id)) {
      throw errors.validation(`Card ${id} already exists`);
    }
    const now = this.nowIso();
    const card: Card = {
      id,
      title: input.title,
      description: input.description ?? '',
      column: input.column ?? 'ready',
      priority: input.priority ?? 'P1',
      rank: input.rank ?? `a${String(this.cards.size).padStart(4, '0')}`,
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
      tags: [...(input.tags ?? [])],
      metadata_json: input.metadata_json ?? '{}',
      created_at: now,
      updated_at: now,
    };
    this.cards.set(id, card);

    const dependsOn = [...(input.depends_on ?? [])].sort(compareStrings);
    for (const depId of dependsOn) {
      await this.addDependency({ card_id: id, depends_on_id: depId }, actor);
    }

    const event = await this.appendEvent({
      event_type: EVENT_TYPES.CARD_CREATED,
      entity_type: 'card',
      entity_id: id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      after_json: JSON.stringify(card),
    });

    return {
      card: { ...card, tags: [...card.tags] },
      depends_on: dependsOn,
      event,
    };
  }

  async getCard(id: string): Promise<Card | null> {
    const card = this.cards.get(id);
    return card ? { ...card, tags: [...card.tags] } : null;
  }

  async getCardOrThrow(id: string): Promise<Card> {
    const card = await this.getCard(id);
    if (!card) {
      throw errors.notFound(`Card ${id} not found`);
    }
    return card;
  }

  async listCards(filter?: ListCardsFilter): Promise<Card[]> {
    let items = [...this.cards.values()];
    if (filter?.column !== undefined) {
      items = items.filter((c) => c.column === filter.column);
    }
    if (filter?.columns !== undefined) {
      const allowed = new Set<CardColumn>(filter.columns);
      items = items.filter((c) => allowed.has(c.column));
    }
    if (filter?.department !== undefined) {
      items = items.filter((c) => c.department === filter.department);
    }
    if (filter?.repo !== undefined) {
      items = items.filter((c) => c.repo === filter.repo);
    }
    if (filter?.target_release !== undefined) {
      items = items.filter((c) => c.target_release === filter.target_release);
    }
    if (filter?.priority !== undefined) {
      items = items.filter((c) => c.priority === filter.priority);
    }
    items.sort((a, b) => compareStrings(a.id, b.id));
    if (filter?.limit !== undefined) {
      items = items.slice(0, filter.limit);
    }
    return items.map((c) => ({ ...c, tags: [...c.tags] }));
  }

  async updateCard(input: UpdateCardInput, actor: ActorContext): Promise<UpdateCardResult> {
    const existing = await this.getCardOrThrow(input.id);
    if (existing.version !== input.expected_version) {
      throw errors.versionConflict(
        `Version mismatch for ${input.id}: expected ${input.expected_version}, got ${existing.version}`,
      );
    }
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
        input.target_release !== undefined ? input.target_release : existing.target_release,
      semver_bump: input.semver_bump ?? existing.semver_bump,
      max_reclaims: input.max_reclaims ?? existing.max_reclaims,
      tags: input.tags ? [...input.tags] : [...existing.tags],
      metadata_json: input.metadata_json ?? existing.metadata_json,
      version: existing.version + 1,
      updated_at: this.nowIso(),
    };
    this.cards.set(updated.id, updated);

    const event = await this.appendEvent({
      event_type: EVENT_TYPES.CARD_UPDATED,
      entity_type: 'card',
      entity_id: updated.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
    });

    return { card: { ...updated, tags: [...updated.tags] }, event };
  }

  async deleteCard(
    id: string,
    expected_version: number,
    actor: ActorContext,
  ): Promise<{ deleted: true; event: EventRecord }> {
    const existing = await this.getCardOrThrow(id);
    if (existing.version !== expected_version) {
      throw errors.versionConflict(`Version conflict deleting ${id}`);
    }
    this.cards.delete(id);
    for (let i = this.dependencies.length - 1; i >= 0; i -= 1) {
      const dep = this.dependencies[i];
      if (dep && (dep.card_id === id || dep.depends_on_id === id)) {
        this.dependencies.splice(i, 1);
      }
    }
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.CARD_DELETED,
      entity_type: 'card',
      entity_id: id,
      actor,
      before_json: JSON.stringify(existing),
    });
    return { deleted: true, event };
  }

  async addDependency(
    input: AddDependencyInput,
    actor: ActorContext,
  ): Promise<{ dependency: CardDependency; event: EventRecord }> {
    if (!this.cards.has(input.card_id)) {
      throw errors.notFound(`Card ${input.card_id} not found`);
    }
    if (!this.cards.has(input.depends_on_id)) {
      throw errors.notFound(`Dependency card ${input.depends_on_id} not found`);
    }
    if (input.card_id === input.depends_on_id) {
      throw errors.dagCycle(`Self dependency on ${input.card_id}`);
    }
    const existing = this.dependencies.find(
      (d) => d.card_id === input.card_id && d.depends_on_id === input.depends_on_id,
    );
    const dep: CardDependency = existing ?? {
      card_id: input.card_id,
      depends_on_id: input.depends_on_id,
      created_at: this.nowIso(),
    };
    if (!existing) {
      this.dependencies.push(dep);
    }
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.DEPENDENCY_ADDED,
      entity_type: 'dependency',
      entity_id: `${input.card_id}:${input.depends_on_id}`,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      after_json: JSON.stringify(dep),
    });
    return { dependency: { ...dep }, event };
  }

  async removeDependency(
    cardId: string,
    dependsOnId: string,
    actor: ActorContext,
  ): Promise<{ removed: boolean; event: EventRecord | null }> {
    const idx = this.dependencies.findIndex(
      (d) => d.card_id === cardId && d.depends_on_id === dependsOnId,
    );
    if (idx === -1) {
      return { removed: false, event: null };
    }
    const [removed] = this.dependencies.splice(idx, 1);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.DEPENDENCY_REMOVED,
      entity_type: 'dependency',
      entity_id: `${cardId}:${dependsOnId}`,
      actor,
      before_json: JSON.stringify(removed),
    });
    return { removed: true, event };
  }

  async listDependencies(cardId?: string): Promise<CardDependency[]> {
    const items =
      cardId !== undefined
        ? this.dependencies.filter((d) => d.card_id === cardId)
        : this.dependencies;
    return items
      .map((d) => ({ ...d }))
      .sort(
        (a, b) =>
          compareStrings(a.card_id, b.card_id) ||
          compareStrings(a.depends_on_id, b.depends_on_id),
      );
  }

  async getBlockedBy(cardId: string): Promise<string[]> {
    return this.dependencies
      .filter((d) => d.card_id === cardId)
      .filter((d) => this.cards.get(d.depends_on_id)?.column !== 'done')
      .map((d) => d.depends_on_id)
      .sort(compareStrings);
  }

  async computeReady(options?: ComputeReadyOptions): Promise<Card[]> {
    const eligible = new Set<CardColumn>(options?.eligible_columns ?? ['ready']);
    const cards = await this.listCards({
      department: options?.department,
      repo: options?.repo,
      target_release: options?.target_release,
      priority: options?.priority,
    });
    const ready: Card[] = [];
    for (const card of cards) {
      if (!eligible.has(card.column)) {
        continue;
      }
      const blockers = await this.getBlockedBy(card.id);
      if (blockers.length === 0) {
        ready.push(card);
      }
    }
    return ready;
  }

  async nextTask(input: NextTaskInput): Promise<NextTaskOutput> {
    const ready = await this.computeReady({
      department: input.department,
      repo: input.repo,
      target_release: input.target_release,
      priority: input.priority,
    });
    const limited = ready.slice(0, input.limit ?? 10);
    return {
      candidates: limited.map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        column: c.column,
        priority: c.priority,
        rank: c.rank,
        department: c.department,
        repo: c.repo,
        branch: c.branch,
        worktree_path: c.worktree_path,
        target_release: c.target_release,
        semver_bump: c.semver_bump,
        version: c.version,
        tags: [...c.tags],
        depends_on: this.dependencies
          .filter((d) => d.card_id === c.id)
          .map((d) => d.depends_on_id)
          .sort(compareStrings),
      })),
      total_ready: ready.length,
      wip_status: { current: 0, limit: null, exceeded: false },
    };
  }

  async claimCard(_input: ClaimTaskInput, _actor: ActorContext): Promise<ClaimTaskOutput> {
    throw errors.validation('claimCard not implemented in MemoryTestStore');
  }

  async heartbeatLease(_input: HeartbeatInput, _actor: ActorContext): Promise<HeartbeatOutput> {
    throw errors.validation('heartbeatLease not implemented in MemoryTestStore');
  }

  async postProgress(_input: PostProgressInput, _actor: ActorContext): Promise<PostProgressOutput> {
    throw errors.validation('postProgress not implemented in MemoryTestStore');
  }

  async commentOnCard(_input: CommentCardInput, _actor: ActorContext): Promise<CommentOutput> {
    throw errors.validation('commentOnCard not implemented in MemoryTestStore');
  }

  async listCardComments(_cardId: string, _sinceSeq?: number): Promise<CardComment[]> {
    return [];
  }

  async sendBackWithFeedback(
    _input: SendBackFeedbackInput,
    _actor: ActorContext,
  ): Promise<SendBackFeedbackResult> {
    throw errors.validation('sendBackWithFeedback not implemented in MemoryTestStore');
  }

  async reviewCard(
    _input: ReviewCardInput,
    _actor: ActorContext,
  ): Promise<ReviewCardResult> {
    throw errors.validation('reviewCard not implemented in MemoryTestStore');
  }

  async requestReview(
    _input: RequestReviewInput,
    _actor: ActorContext,
  ): Promise<RequestReviewOutput> {
    throw errors.validation('requestReview not implemented in MemoryTestStore');
  }

  async completeCard(_input: CompleteTaskInput, _actor: ActorContext): Promise<CompleteTaskOutput> {
    throw errors.validation('completeCard not implemented in MemoryTestStore');
  }

  async releaseCard(_input: ReleaseTaskInput, _actor: ActorContext): Promise<ReleaseTaskOutput> {
    throw errors.validation('releaseCard not implemented in MemoryTestStore');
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
    for (const lease of this.leases.values()) {
      if (lease.card_id === cardId && lease.status === 'active') {
        return { ...lease };
      }
    }
    return null;
  }

  async listLeases(filter?: ListLeasesFilter): Promise<Lease[]> {
    let items = [...this.leases.values()];
    if (filter?.card_id !== undefined) {
      items = items.filter((l) => l.card_id === filter.card_id);
    }
    if (filter?.agent_id !== undefined) {
      items = items.filter((l) => l.agent_id === filter.agent_id);
    }
    if (filter?.status !== undefined) {
      items = items.filter((l) => l.status === filter.status);
    }
    return items.map((l) => ({ ...l }));
  }

  async getReceipt(id: string): Promise<Receipt | null> {
    const receipt = this.receipts.get(id);
    return receipt ? { ...receipt } : null;
  }

  async listReceipts(cardId?: string): Promise<Receipt[]> {
    const items = [...this.receipts.values()];
    return cardId !== undefined ? items.filter((r) => r.card_id === cardId) : items;
  }

  async createArtifact(
    input: CreateArtifactInput,
    actor: ActorContext,
  ): Promise<{ artifact: Artifact; event: EventRecord }> {
    const artifact: Artifact = {
      id: input.id ?? this.nextId('art'),
      card_id: input.card_id,
      agent_id: input.agent_id,
      kind: input.kind,
      mime_type: input.mime_type,
      sha256: input.sha256,
      byte_size: input.byte_size,
      storage_path: input.storage_path,
      label: input.label ?? null,
      created_at: this.nowIso(),
    };
    this.artifacts.set(artifact.id, artifact);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.ARTIFACT_CREATED,
      entity_type: 'artifact',
      entity_id: artifact.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      after_json: JSON.stringify(artifact),
    });
    return { artifact, event };
  }

  async getArtifact(id: string): Promise<Artifact | null> {
    const artifact = this.artifacts.get(id);
    return artifact ? { ...artifact } : null;
  }

  async listArtifacts(cardId?: string): Promise<Artifact[]> {
    const items = [...this.artifacts.values()];
    return cardId !== undefined ? items.filter((a) => a.card_id === cardId) : items;
  }

  async appendEvent(input: AppendEventInput): Promise<EventRecord> {
    const record: EventRecord = {
      seq: this.events.length + 1,
      id: input.id ?? this.nextId('ev'),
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
    return { ...record };
  }

  async listEventsSince(sinceSeq: number, limit = 100): Promise<EventRecord[]> {
    return this.events.filter((e) => e.seq > sinceSeq).slice(0, limit);
  }

  async listEvents(filter?: ListEventsFilter): Promise<EventRecord[]> {
    let items = [...this.events];
    if (filter?.since_seq !== undefined) {
      items = items.filter((e) => e.seq > filter.since_seq!);
    }
    if (filter?.entity_type !== undefined) {
      items = items.filter((e) => e.entity_type === filter.entity_type);
    }
    if (filter?.entity_id !== undefined) {
      items = items.filter((e) => e.entity_id === filter.entity_id);
    }
    if (filter?.event_type !== undefined) {
      items = items.filter((e) => e.event_type === filter.event_type);
    }
    if (filter?.limit !== undefined) {
      items = items.slice(0, filter.limit);
    }
    return items;
  }

  async getLatestEventSeq(): Promise<number> {
    return this.events.length;
  }

  async getIdempotencyRecord(
    idempotencyKey: string,
    toolName: string,
  ): Promise<IdempotencyRecord | null> {
    return this.idempotency.get(`${toolName}\0${idempotencyKey}`) ?? null;
  }

  async saveIdempotencyRecord(record: SaveIdempotencyRecordInput): Promise<void> {
    this.idempotency.set(`${record.tool_name}\0${record.idempotency_key}`, {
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
    const id = input.id ?? this.nextId('dec');
    const conflicting = [...this.decisions.values()].find(
      (d) =>
        d.status === 'active' &&
        d.scope === input.scope &&
        d.scope_target === (input.scope_target ?? null) &&
        d.rule_key === input.rule_key,
    );
    const now = this.nowIso();
    const decision: Decision = {
      id,
      title: input.title,
      rationale: input.rationale,
      scope: input.scope,
      scope_target: input.scope_target ?? null,
      rule_kind: input.rule_kind,
      rule_key: input.rule_key,
      rule_value: input.rule_value,
      status: conflicting ? 'conflict' : 'proposed',
      conflicts_with_id: conflicting ? conflicting.id : null,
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
      event_type: conflicting ? EVENT_TYPES.DECISION_CONFLICT : EVENT_TYPES.DECISION_PROPOSED,
      entity_type: 'decision',
      entity_id: id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      after_json: JSON.stringify(decision),
    });

    return {
      decision: { ...decision },
      conflicts_with: conflicting ? { ...conflicting } : null,
      conflict_card_id: null,
      event_seq: event.seq,
    };
  }

  async getDecision(id: string): Promise<Decision | null> {
    const decision = this.decisions.get(id);
    return decision ? { ...decision } : null;
  }

  async listDecisions(filter?: ListDecisionsFilter): Promise<Decision[]> {
    let items = [...this.decisions.values()];
    if (filter?.status !== undefined) {
      items = items.filter((d) => d.status === filter.status);
    }
    if (filter?.scope !== undefined) {
      items = items.filter((d) => d.scope === filter.scope);
    }
    if (filter?.scope_target !== undefined) {
      items = items.filter((d) => d.scope_target === filter.scope_target);
    }
    if (filter?.rule_key !== undefined) {
      items = items.filter((d) => d.rule_key === filter.rule_key);
    }
    items.sort((a, b) => compareStrings(a.id, b.id));
    return items.map((d) => ({ ...d }));
  }

  async updateDecision(
    input: UpdateDecisionInput,
    actor: ActorContext,
  ): Promise<{ decision: Decision; event: EventRecord }> {
    const existing = this.decisions.get(input.id);
    if (!existing) {
      throw errors.notFound(`Decision ${input.id} not found`);
    }
    if (existing.version !== input.expected_version) {
      throw errors.versionConflict(`Decision version conflict for ${input.id}`);
    }
    const updated: Decision = {
      ...existing,
      title: input.title ?? existing.title,
      rationale: input.rationale ?? existing.rationale,
      status: input.status ?? existing.status,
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
      updated_at: this.nowIso(),
    };
    this.decisions.set(updated.id, updated);

    const event = await this.appendEvent({
      event_type:
        updated.status === 'active'
          ? EVENT_TYPES.DECISION_APPROVED
          : EVENT_TYPES.DECISION_PROPOSED,
      entity_type: 'decision',
      entity_id: updated.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
    });

    return { decision: { ...updated }, event };
  }

  async getPolicy(_query?: GetPolicyInput): Promise<GetPolicyOutput> {
    const active = await this.listDecisions({ status: 'active' });
    return {
      rules: active.map((d) => ({
        id: d.id,
        title: d.title,
        scope: d.scope,
        scope_target: d.scope_target,
        rule_kind: d.rule_kind,
        rule_key: d.rule_key,
        rule_value: d.rule_value,
        status: d.status,
        review_after: d.review_after,
      })),
      source_hash: null,
      truncated: false,
    };
  }

  async createRelease(
    input: CreateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const now = this.nowIso();
    const release: Release = {
      id: input.id ?? this.nextId('rel'),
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
      after_json: JSON.stringify(release),
    });
    return { release: { ...release }, event };
  }

  async getRelease(id: string): Promise<Release | null> {
    const release = this.releases.get(id);
    return release ? { ...release } : null;
  }

  async listReleases(status?: ReleaseStatus): Promise<Release[]> {
    let items = [...this.releases.values()];
    if (status !== undefined) {
      items = items.filter((r) => r.status === status);
    }
    items.sort((a, b) => compareStrings(a.version, b.version) || compareStrings(a.id, b.id));
    return items.map((r) => ({ ...r }));
  }

  async updateRelease(
    input: UpdateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const existing = this.releases.get(input.id);
    if (!existing) {
      throw errors.notFound(`Release ${input.id} not found`);
    }
    const updated: Release = {
      ...existing,
      version: input.version ?? existing.version,
      bump: input.bump ?? existing.bump,
      theme: input.theme ?? existing.theme,
      status: input.status ?? existing.status,
      changelog_md: input.changelog_md ?? existing.changelog_md,
      confirmed_by:
        input.confirmed_by !== undefined ? input.confirmed_by : existing.confirmed_by,
      confirmed_at:
        input.confirmed_at !== undefined ? input.confirmed_at : existing.confirmed_at,
      tag_name: input.tag_name !== undefined ? input.tag_name : existing.tag_name,
      updated_at: this.nowIso(),
    };
    this.releases.set(updated.id, updated);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.RELEASE_PROPOSED,
      entity_type: 'release',
      entity_id: updated.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(updated),
    });
    return { release: { ...updated }, event };
  }

  async upsertDepartment(
    input: UpsertDepartmentInput,
    actor: ActorContext,
  ): Promise<{ department: Department; event: EventRecord }> {
    const existing = this.departments.get(input.id);
    const department: Department = {
      id: input.id,
      name: input.name,
      hue: input.hue,
      wip_limit: input.wip_limit ?? 0,
      model_policy_json: input.model_policy_json ?? '{}',
      budget_cap_usd: input.budget_cap_usd ?? null,
      room_zone_json: input.room_zone_json ?? '{}',
      created_at: existing?.created_at ?? this.nowIso(),
    };
    this.departments.set(department.id, department);
    const event = await this.appendEvent({
      event_type: EVENT_TYPES.DEPARTMENT_UPSERTED,
      entity_type: 'department',
      entity_id: department.id,
      actor,
      after_json: JSON.stringify(department),
    });
    return { department: { ...department }, event };
  }

  async getDepartment(id: string): Promise<Department | null> {
    const dept = this.departments.get(id);
    return dept ? { ...dept } : null;
  }

  async listDepartments(): Promise<Department[]> {
    return [...this.departments.values()]
      .sort((a, b) => compareStrings(a.id, b.id))
      .map((d) => ({ ...d }));
  }

  async upsertAgent(input: UpsertAgentInput, actor?: ActorContext): Promise<AgentIdentity> {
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
    if (actor) {
      await this.appendEvent({
        event_type: EVENT_TYPES.AGENT_UPSERTED,
        entity_type: 'agent',
        entity_id: agent.id,
        actor,
        after_json: JSON.stringify(agent),
      });
    }
    return { ...agent };
  }

  async getAgent(id: string): Promise<AgentIdentity | null> {
    const agent = this.agents.get(id);
    return agent ? { ...agent } : null;
  }

  async listAgents(departmentId?: string): Promise<AgentIdentity[]> {
    let items = [...this.agents.values()];
    if (departmentId !== undefined) {
      items = items.filter((a) => a.department_id === departmentId);
    }
    return items.sort((a, b) => compareStrings(a.id, b.id)).map((a) => ({ ...a }));
  }

  async getExportHash(relPath: string): Promise<ExportHashRecord | null> {
    const record = this.exportHashes.get(relPath);
    return record ? { ...record } : null;
  }

  async listExportHashes(): Promise<ExportHashRecord[]> {
    return [...this.exportHashes.values()]
      .sort((a, b) => compareStrings(a.rel_path, b.rel_path))
      .map((r) => ({ ...r }));
  }

  async setExportHash(record: ExportHashRecord): Promise<void> {
    this.exportHashes.set(record.rel_path, { ...record });
  }

  async deleteExportHash(relPath: string): Promise<void> {
    this.exportHashes.delete(relPath);
  }
}

async function readDirectoryTreeBytes(dir: string): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  async function walk(current: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      const absPath = path.join(current, entry.name);
      const relPath = relPrefix.length > 0 ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (entry.isFile()) {
        result.set(relPath, await fs.readFile(absPath));
      }
    }
  }
  await walk(dir, '');
  return result;
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/export deterministic exporter, drift importer & project-kanban migrator', () => {
  it('achieves 0-byte round-trip determinism across exportBoard -> importBoard -> exportBoard', async () => {
    const fixedClock = () => new Date(FIXED_ISO);
    const storeA = new MemoryTestStore(fixedClock);

    await storeA.upsertBoardMeta(
      {
        id: 'default',
        name: 'Bureauhaus Core',
        description: 'Control plane board\nwith multiple lines',
        config_json: JSON.stringify({ z_flag: true, a_mode: 'strict' }),
      },
      TEST_ACTOR,
    );

    await storeA.upsertDepartment(
      {
        id: 'ui',
        name: 'UI Studio',
        hue: '#3b82f6',
        wip_limit: 3,
        model_policy_json: JSON.stringify({ preferred_tier: 'neon', default_model: 'pro' }),
        budget_cap_usd: 40,
        room_zone_json: JSON.stringify({ x: 10, y: 0, width: 10, height: 8 }),
      },
      TEST_ACTOR,
    );
    await storeA.upsertDepartment(
      {
        id: 'core',
        name: 'Core Engine',
        hue: '#2bb3a3',
        wip_limit: 5,
        model_policy_json: JSON.stringify({ preferred_tier: 'cheap', default_model: 'flash' }),
        budget_cap_usd: 15,
        room_zone_json: JSON.stringify({ x: 0, y: 0, width: 10, height: 8 }),
      },
      TEST_ACTOR,
    );

    await storeA.createRelease(
      {
        id: 'rel_0_2_0',
        version: '0.2.0-dev',
        bump: 'minor',
        theme: 'Office UI & Policy',
        status: 'planned',
        changelog_md: '- Add office canvas\n- Add policy compiler',
      },
      TEST_ACTOR,
    );
    await storeA.createRelease(
      {
        id: 'rel_0_1_0',
        version: '0.1.0-dev',
        bump: 'minor',
        theme: 'Core Store & Exporter',
        status: 'shipped',
        changelog_md: '- Initial core release',
        confirmed_by: 'operator',
        confirmed_at: FIXED_ISO,
        tag_name: 'v0.1.0-dev',
      },
      TEST_ACTOR,
    );

    await storeA.createCard(
      {
        id: 't_001',
        title: 'Define schemas & core store',
        description: 'Create canonical schemas.\n\n---\nHorizontal rule inside markdown body!',
        column: 'done',
        priority: 'P0',
        rank: 'a0000',
        department: 'core',
        repo: 'bureauhaus',
        branch: 'feat/t_001',
        worktree_path: null,
        pr_url: null,
        target_release: '0.1.0-dev',
        semver_bump: 'minor',
        max_reclaims: 3,
        tags: ['wave-0', 'core'],
        metadata_json: JSON.stringify({ z_key: 2, a_key: 'one' }),
      },
      TEST_ACTOR,
    );

    await storeA.createCard(
      {
        id: 't_002',
        title: 'Build exporter: MD, TOML & "JSON"',
        description: 'Support deterministic round-trips.',
        column: 'ready',
        priority: 'P0',
        rank: 'a0001',
        department: 'core',
        repo: 'bureauhaus',
        branch: null,
        worktree_path: '/tmp/wt/t_002',
        pr_url: null,
        target_release: '0.1.0-dev',
        semver_bump: 'patch',
        max_reclaims: 2,
        tags: ['wave-1', 'export'],
        metadata_json: JSON.stringify({ nested: { b: true, a: false } }),
        depends_on: ['t_001'],
      },
      TEST_ACTOR,
    );

    // Card whose ID sorts before its dependency to ensure 2-pass dependency wiring
    await storeA.createCard(
      {
        id: 'a_000',
        title: 'Bootstrap office canvas',
        description: '',
        column: 'backlog',
        priority: 'P2',
        rank: 'a0002',
        department: 'ui',
        repo: null,
        branch: null,
        worktree_path: null,
        pr_url: null,
        target_release: '0.2.0-dev',
        semver_bump: 'none',
        tags: [],
        metadata_json: '{}',
        depends_on: ['t_002', 't_001'],
      },
      TEST_ACTOR,
    );

    const dec1 = await storeA.proposeDecision(
      {
        id: 'dec_001',
        title: 'Require tests before completion',
        rationale: 'Every completed card must pass tests.\nNo exceptions.',
        scope: 'global',
        scope_target: null,
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
      },
      TEST_ACTOR,
    );
    await storeA.updateDecision(
      {
        id: dec1.decision.id,
        expected_version: dec1.decision.version,
        status: 'active',
        approved_by: 'operator',
        approved_at: FIXED_ISO,
      },
      TEST_ACTOR,
    );

    await storeA.proposeDecision(
      {
        id: 'dec_002',
        title: 'Use cheap model for routine tasks',
        rationale: 'Reserve pro/neon for design and 3D work.',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'model_tier',
        rule_key: 'default-tier',
        rule_value: 'cheap',
      },
      TEST_ACTOR,
    );

    const dirA = await makeTempDir('bureauhaus-export-a-');
    const dirB = await makeTempDir('bureauhaus-export-b-');

    const adapter = new FileExportAdapter();
    const exportA = await adapter.exportBoard(storeA, dirA);
    expect(exportA.files_written).toEqual([
      '.bates-hashes.json',
      'board.json',
      'board.toml',
      'cards/a_000.md',
      'cards/t_001.md',
      'cards/t_002.md',
      'decisions/dec_001.md',
      'decisions/dec_002.md',
    ]);

    // Ensure every file uses LF only (no CRLF)
    const treeA = await readDirectoryTreeBytes(dirA);
    for (const [relPath, buf] of treeA.entries()) {
      expect(buf.toString('utf8')).not.toContain('\r\n');
      expect(relPath.length).toBeGreaterThan(0);
    }

    const storeB = new MemoryTestStore(fixedClock);
    const importRes = await adapter.importBoard(storeB, dirA, TEST_ACTOR);
    expect(importRes.drifts).toEqual([]);
    expect(importRes.imported_cards).toBe(3);
    expect(importRes.imported_decisions).toBe(2);
    expect(importRes.imported_departments).toBe(2);
    expect(importRes.imported_releases).toBe(2);

    await exportBoard(storeB, dirB);
    const treeB = await readDirectoryTreeBytes(dirB);

    expect([...treeB.keys()]).toEqual([...treeA.keys()]);
    for (const relPath of treeA.keys()) {
      const bytesA = treeA.get(relPath);
      const bytesB = treeB.get(relPath);
      expect(bytesB).toBeDefined();
      expect(Buffer.compare(bytesA!, bytesB!)).toBe(0);
    }
  });

  it('detects 3-way hash drift on modified card markdown without clobbering DB and proposes a drift decision', async () => {
    const store = new MemoryTestStore();
    await store.createCard(
      {
        id: 't_drift_1',
        title: 'Original canonical title',
        description: 'Original description stored in DB.',
        column: 'ready',
        priority: 'P1',
        rank: 'a0000',
      },
      TEST_ACTOR,
    );

    const exportDir = await makeTempDir('bureauhaus-drift-');
    await exportBoard(store, exportDir);

    const cardMdPath = path.join(exportDir, 'cards', 't_drift_1.md');
    const originalContent = await fs.readFile(cardMdPath, 'utf8');
    const modifiedContent = originalContent.replace(
      'Original canonical title',
      'Hand-edited conflicting title on disk',
    );
    await fs.writeFile(cardMdPath, modifiedContent, 'utf8');

    const result = await importBoard(store, exportDir, {
      actor_type: 'agent',
      actor_id: 'sync_agent',
    });

    expect(result.imported_cards).toBe(0);
    expect(result.drifts).toHaveLength(1);
    const drift = result.drifts[0]!;
    expect(drift.rel_path).toBe('cards/t_drift_1.md');
    expect(drift.entity_type).toBe('card');
    expect(drift.entity_id).toBe('t_drift_1');
    expect(drift.reason).toBe('modified_on_disk');
    expect(drift.expected_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(drift.actual_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(drift.actual_sha256).not.toBe(drift.expected_sha256);

    // Verify DB card was NOT clobbered
    const dbCard = await store.getCardOrThrow('t_drift_1');
    expect(dbCard.title).toBe('Original canonical title');
    expect(dbCard.description).toBe('Original description stored in DB.');
    expect(dbCard.version).toBe(1);

    // Verify drift Decision was proposed
    const decisions = await store.listDecisions();
    const driftDecision = decisions.find((d) => d.rule_kind === 'import_drift');
    expect(driftDecision).toBeDefined();
    expect(driftDecision!.status).toBe('proposed');
    expect(driftDecision!.rule_key).toBe('import_drift:cards/t_drift_1.md');
    expect(driftDecision!.source_hash).toBe(drift.actual_sha256);
  });

  it('imports newly added valid card markdown files and flags schema errors on malformed ones', async () => {
    const store = new MemoryTestStore();
    await store.createCard(
      {
        id: 't_existing',
        title: 'Existing card',
        description: 'Already in DB.',
        column: 'ready',
      },
      TEST_ACTOR,
    );

    const exportDir = await makeTempDir('bureauhaus-new-card-');
    await exportBoard(store, exportDir);

    // Add a valid new card file not in .bates-hashes.json
    const validNewCardMd = [
      '---',
      'branch: null',
      'column: backlog',
      `created_at: ${FIXED_ISO}`,
      'department: null',
      'depends_on:',
      '  - t_existing',
      'id: t_new_valid',
      'max_reclaims: 3',
      'metadata_json: "{}"',
      'pr_url: null',
      'priority: P2',
      'rank: a0005',
      'reclaim_count: 0',
      'repo: null',
      'semver_bump: patch',
      'tags:',
      '  - added-on-disk',
      'target_release: null',
      'title: Added on disk',
      `updated_at: ${FIXED_ISO}`,
      'version: 1',
      'worktree_path: null',
      '---',
      '',
      'Created directly as markdown.',
      '',
    ].join('\n');
    await fs.writeFile(path.join(exportDir, 'cards', 't_new_valid.md'), validNewCardMd, 'utf8');

    // Add an invalid card file that fails Zod CardSchema validation
    const malformedCardMd = [
      '---',
      'id: t_malformed',
      'title: Bad column card',
      'column: nonexistent_column',
      '---',
      '',
      'Invalid frontmatter.',
      '',
    ].join('\n');
    await fs.writeFile(path.join(exportDir, 'cards', 't_malformed.md'), malformedCardMd, 'utf8');

    const result = await importBoard(store, exportDir, TEST_ACTOR);
    expect(result.imported_cards).toBe(1);
    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]?.rel_path).toBe('cards/t_malformed.md');
    expect(result.drifts[0]?.reason).toBe('schema_error');

    const imported = await store.getCard('t_new_valid');
    expect(imported).not.toBeNull();
    expect(imported!.column).toBe('backlog');
    expect(imported!.tags).toEqual(['added-on-disk']);
    const deps = await store.listDependencies('t_new_valid');
    expect(deps.map((d) => d.depends_on_id)).toEqual(['t_existing']);
  });

  it('migrates a 24-card /project-kanban board.json fixture losslessly', async () => {
    const columnsCycle = [
      'done',
      'in_review',
      'in_progress',
      'blocked',
      'todo',
      'parked',
    ] as const;
    const expectedMappedColumns = {
      done: 'done',
      in_review: 'review',
      in_progress: 'in_progress',
      blocked: 'blocked',
      todo: 'ready',
      parked: 'backlog',
    } as const;
    const tracks = ['core', 'export', 'policy', 'ui', 'ops'] as const;
    const releaseVersions = [
      '0.1.0-dev',
      '0.2.0-dev',
      '0.3.0-dev',
      '0.4.0-dev',
      '0.5.0-dev',
    ] as const;

    const cards = Array.from({ length: 24 }, (_, idx) => {
      const num = idx + 1;
      const id = `t_${String(num).padStart(3, '0')}`;
      const column = columnsCycle[idx % columnsCycle.length]!;
      const track = tracks[idx % tracks.length]!;
      const targetVersion = releaseVersions[Math.floor(idx / 5) % releaseVersions.length]!;
      const modelTier = track === 'ui' ? 'neon' : 'cheap';
      const priority = idx < 6 ? 'P0' : idx < 16 ? 'P1' : 'P2';
      const semverBump = idx % 4 === 0 ? 'minor' : 'patch';

      const dependsOn: string[] = [];
      if (idx > 0) {
        dependsOn.push(`t_${String(idx).padStart(3, '0')}`);
      }
      // Include a forward reference on t_002 -> t_024? No, keep DAG acyclic: t_024 -> t_001,
      // and t_003 -> t_001 while t_003 already depends on t_002.
      if (idx === 23) {
        dependsOn.push('t_001');
      }

      return {
        id,
        title: `Task ${id}: Implement ${track} milestone step ${num}`,
        column,
        priority,
        track,
        owner: modelTier === 'neon' ? 'designer_agent' : 'flash_agent',
        model_tier: modelTier,
        review_status: column === 'in_review' ? 'awaiting_operator' : 'clean',
        operator_decision:
          column === 'done'
            ? 'approved'
            : column === 'blocked'
              ? 'changes_requested'
              : 'pending',
        operator_decision_at: column === 'done' ? '2026-12-14T00:45:00-08:00' : null,
        operator_note:
          column === 'blocked' ? 'Waiting on upstream schema verification' : null,
        worktree: column === 'in_progress' ? `/tmp/wt/${id}` : null,
        commit: column === 'done' ? `abc000${num}` : null,
        depends_on: dependsOn,
        target_version: targetVersion,
        semver_bump: semverBump,
        parallel_group: `wave-${Math.floor(idx / 6) + 1}-${track}`,
        deliverables: [`packages/${track}/src/${id}.ts`],
        summary: `Deliver ${id} on ${track} track for ${targetVersion}.`,
        notes: [`Migrated note for ${id}`],
        acceptance_criteria: [`${id} passes build, typecheck, and unit tests`],
        review_comments:
          column === 'done'
            ? ['[OPERATOR approved] Verified green build']
            : [],
      };
    });

    const fixtureBoard = {
      project: 'Bureauhaus Migration Fixture',
      snapshot_date: '2026-12-14',
      updated_at: '2026-12-14T01:00:00-08:00',
      decisions: [
        'Use SQLite STRICT WAL mode for single-binary local control plane.',
        'Require verified git receipts before marking any card done.',
        'Reserve neon/pro tier strictly for design and 3D work.',
      ],
      agent_policy: {
        wip_limit: 4,
        cheap_models: ['flash', 'flash_lite'],
        neon_models: ['pro'],
        require_receipts: true,
      },
      versioning: {
        current_main_version: '0.1.0-dev',
        next_active_version: '0.2.0-dev',
        policy: 'Stay on 0.x until public contracts stabilize.',
        release_train: [
          {
            version: '0.1.0-dev',
            bump: 'minor',
            theme: 'Core engine & exporter',
            status: 'shipped',
            cards: ['t_001', 't_002', 't_003', 't_004', 't_005'],
          },
          {
            version: '0.2.0-dev',
            bump: 'minor',
            theme: 'Policy compiler & admission control',
            cards: ['t_006', 't_007', 't_008', 't_009', 't_010'],
          },
          {
            version: '0.3.0-dev',
            bump: 'minor',
            theme: 'MCP server & local HTTP API',
            cards: ['t_011', 't_012', 't_013', 't_014', 't_015'],
          },
          {
            version: '0.4.0-dev',
            bump: 'patch',
            theme: '2D office studio & live SSE',
            cards: ['t_016', 't_017', 't_018', 't_019', 't_020'],
          },
          {
            version: '0.5.0-dev',
            bump: 'major',
            theme: 'CLI polish & release train confirmation',
            cards: ['t_021', 't_022', 't_023', 't_024'],
          },
        ],
      },
      columns: ['parked', 'todo', 'in_progress', 'blocked', 'in_review', 'done'],
      cards,
    };

    const tmpDir = await makeTempDir('bureauhaus-pk-migrate-');
    const boardJsonPath = path.join(tmpDir, 'board.json');
    await fs.writeFile(boardJsonPath, JSON.stringify(fixtureBoard, null, 2), 'utf8');

    const store = new MemoryTestStore();
    const result = await migrateProjectKanban(store, boardJsonPath, TEST_ACTOR);

    expect(result.drifts).toEqual([]);
    expect(result.imported_cards).toBe(24);
    expect(result.imported_decisions).toBe(3);
    expect(result.imported_releases).toBe(5);
    expect(result.imported_departments).toBe(5);

    // Verify BoardMeta
    const meta = await store.getBoardMeta();
    expect(meta?.name).toBe('Bureauhaus Migration Fixture');

    // Verify all 24 cards + mapped columns + lossless metadata
    const migratedCards = await store.listCards();
    expect(migratedCards).toHaveLength(24);
    for (const pkCard of cards) {
      const migrated = await store.getCardOrThrow(pkCard.id);
      expect(migrated.title).toBe(pkCard.title);
      expect(migrated.column).toBe(expectedMappedColumns[pkCard.column]);
      expect(migrated.priority).toBe(pkCard.priority);
      expect(migrated.department).toBe(pkCard.track);
      expect(migrated.target_release).toBe(pkCard.target_version);
      expect(migrated.semver_bump).toBe(pkCard.semver_bump);
      expect(migrated.worktree_path).toBe(pkCard.worktree);
      expect(migrated.tags).toContain(`tier:${pkCard.model_tier}`);
      expect(migrated.tags).toContain(`gate:${pkCard.operator_decision}`);
      const parsedMeta = JSON.parse(migrated.metadata_json) as Record<string, unknown>;
      expect(parsedMeta.model_tier).toBe(pkCard.model_tier);
      expect(parsedMeta.operator_decision).toBe(pkCard.operator_decision);
      expect(parsedMeta.operator_note).toBe(pkCard.operator_note);
      expect(parsedMeta.commit).toBe(pkCard.commit);
      expect(parsedMeta.source).toBe('project-kanban');
    }

    // Verify DAG dependencies preserved
    const allDeps = await store.listDependencies();
    const expectedEdgeCount = cards.reduce((sum, c) => sum + c.depends_on.length, 0);
    expect(allDeps).toHaveLength(expectedEdgeCount);
    expect(await store.listDependencies('t_024')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ card_id: 't_024', depends_on_id: 't_001' }),
        expect.objectContaining({ card_id: 't_024', depends_on_id: 't_023' }),
      ]),
    );

    // Verify active decisions
    const decisions = await store.listDecisions();
    expect(decisions).toHaveLength(3);
    for (const dec of decisions) {
      expect(dec.status).toBe('active');
      expect(dec.approved_by).toBe(TEST_ACTOR.actor_id);
    }

    // Verify departments & deterministic palette hues
    const departments = await store.listDepartments();
    expect(departments.map((d) => d.id)).toEqual(['core', 'export', 'ops', 'policy', 'ui']);
    for (const dept of departments) {
      expect(dept.hue).toMatch(/^#[0-9a-f]{6}$/);
      expect(dept.wip_limit).toBe(4);
    }

    // Verify 0.1.0-dev .. 0.5.0-dev releases
    const releases = await store.listReleases();
    expect(releases.map((r) => r.version)).toEqual([
      '0.1.0-dev',
      '0.2.0-dev',
      '0.3.0-dev',
      '0.4.0-dev',
      '0.5.0-dev',
    ]);
    expect(releases[0]?.status).toBe('shipped');
    expect(releases[4]?.bump).toBe('major');

    // Also verify in-memory migrateProjectKanbanData rejects invalid payloads cleanly
    const freshStore = new MemoryTestStore();
    await expect(
      migrateProjectKanbanData(freshStore, { project: '' }, TEST_ACTOR),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('deterministically exports completion_summary, timing, and work metrics only when present/non-empty', async () => {
    const emptyCard: Card = {
      id: 't_empty_metrics',
      title: 'Unstarted card',
      description: 'No summary or timing yet.',
      column: 'ready',
      priority: 'P1',
      rank: 'a0000',
      department: 'core',
      repo: 'bureauhaus',
      branch: null,
      worktree_path: null,
      pr_url: null,
      target_release: null,
      semver_bump: 'none',
      version: 1,
      reclaim_count: 0,
      max_reclaims: 3,
      tags: [],
      metadata_json: '{}',
      completion_summary: '',
      started_at: null,
      completed_at: null,
      elapsed_ms: null,
      active_work_ms: 0,
      waiting_ms: 0,
      created_at: FIXED_ISO,
      updated_at: FIXED_ISO,
    };

    const emptyMd = formatCardMarkdown(emptyCard, []);
    expect(emptyMd).not.toContain('completion_summary');
    expect(emptyMd).not.toContain('started_at');
    expect(emptyMd).not.toContain('completed_at');
    expect(emptyMd).not.toContain('elapsed_ms');
    expect(emptyMd).not.toContain('active_work_ms');
    expect(emptyMd).not.toContain('waiting_ms');

    const completedCard: Card = {
      ...emptyCard,
      id: 't_with_metrics',
      title: 'Completed timed card',
      column: 'done',
      completion_summary: 'Shipped #13 export metrics\r\nVerified round-trip',
      started_at: '2026-12-14T01:00:00.000Z',
      completed_at: '2026-12-14T01:01:50.000Z',
      elapsed_ms: 110_000,
      active_work_ms: 48_000,
      waiting_ms: 32_000,
    };

    const completedMd = formatCardMarkdown(completedCard, []);
    expect(completedMd).not.toContain('\r\n');
    expect(completedMd).toContain('active_work_ms: 48000');
    expect(completedMd).toContain('completed_at: 2026-12-14T01:01:50.000Z');
    expect(completedMd).toContain('completion_summary: |-');
    expect(completedMd).toContain('elapsed_ms: 110000');
    expect(completedMd).toContain('started_at: 2026-12-14T01:00:00.000Z');
    expect(completedMd).toContain('waiting_ms: 32000');

    // Verify zero-elapsed_ms with active timestamps is preserved while zero work/wait is omitted
    const instantCard: Card = {
      ...emptyCard,
      id: 't_instant',
      column: 'done',
      started_at: FIXED_ISO,
      completed_at: FIXED_ISO,
      elapsed_ms: 0,
      active_work_ms: 0,
      waiting_ms: 0,
    };
    const instantMd = formatCardMarkdown(instantCard, []);
    expect(instantMd).toContain('elapsed_ms: 0');
    expect(instantMd).not.toContain('active_work_ms');
    expect(instantMd).not.toContain('waiting_ms');
  });

  it('round-trips SqliteStore completion_summary, started_at, completed_at, and work metrics with 0-byte determinism', async () => {
    let nowMs = Date.parse(FIXED_ISO);
    const advanceMs = (deltaMs: number): void => {
      nowMs += deltaMs;
    };

    const storeA = new SqliteStore(':memory:', { now: () => new Date(nowMs) });
    try {
      await storeA.upsertBoardMeta(
        { id: 'default', name: 'SQLite Roundtrip', description: 'Timing export test' },
        TEST_ACTOR,
      );
      await storeA.upsertDepartment(
        { id: 'core', name: 'Core', hue: '#2bb3a3', wip_limit: 5 },
        TEST_ACTOR,
      );
      await storeA.createCard(
        {
          id: 't_sqlite_done',
          title: 'Completed card with metrics',
          description: 'Full lifecycle card.',
          column: 'ready',
          priority: 'P0',
          department: 'core',
        },
        TEST_ACTOR,
      );
      await storeA.createCard(
        {
          id: 't_sqlite_ready',
          title: 'Unstarted ready card',
          requires_approval: true,
          description: 'Still waiting in ready.',
          column: 'ready',
          priority: 'P1',
          department: 'core',
        },
        TEST_ACTOR,
      );

      const agentActor: ActorContext = {
        actor_type: 'agent',
        actor_id: 'export-engineer',
        session_id: 's_roundtrip',
      };

      // Claim at +10s -> work 48s -> waiting_for_input 32s -> complete at +90s (elapsed 80s? wait: 48 + 32 = 80s)
      advanceMs(10_000);
      const startedAtIso = new Date(nowMs).toISOString();
      const claim = await storeA.claimCard(
        { card_id: 't_sqlite_done', agent_id: 'export-engineer', session_id: 's_roundtrip' },
        agentActor,
      );

      advanceMs(48_000);
      await storeA.heartbeatLease(
        {
          card_id: 't_sqlite_done',
          agent_id: 'export-engineer',
          session_id: 's_roundtrip',
          lease_token: claim.lease_token,
          work_state: 'waiting_for_input',
        },
        agentActor,
      );

      advanceMs(32_000);
      const completedAtIso = new Date(nowMs).toISOString();
      await storeA.completeCard(
        {
          card_id: 't_sqlite_done',
          agent_id: 'export-engineer',
          session_id: 's_roundtrip',
          lease_token: claim.lease_token,
          summary: 'Implemented export metrics\nPreserved SHA-256 determinism',
          receipt: {
            branch: 'feat/t_055-export-summary-metrics',
            commit_shas: ['deadbeef1234'],
            test_command: 'npm run test:run -- packages/export',
            test_exit_code: 0,
            test_output_tail: 'ok',
          },
        },
        agentActor,
      );

      const dirA = await makeTempDir('bureauhaus-sqlite-export-a-');
      const dirB = await makeTempDir('bureauhaus-sqlite-export-b-');

      await exportBoard(storeA, dirA);

      const boardJsonA = JSON.parse(
        await fs.readFile(path.join(dirA, 'board.json'), 'utf8'),
      ) as { cards: Card[] };
      const doneJsonA = boardJsonA.cards.find((c) => c.id === 't_sqlite_done');
      const readyJsonA = boardJsonA.cards.find((c) => c.id === 't_sqlite_ready');
      expect(doneJsonA).toMatchObject({
        completion_summary: 'Implemented export metrics\nPreserved SHA-256 determinism',
        started_at: startedAtIso,
        completed_at: completedAtIso,
        elapsed_ms: 80_000,
        active_work_ms: 48_000,
        waiting_ms: 32_000,
      });
      expect(readyJsonA).not.toHaveProperty('completion_summary');
      expect(readyJsonA).not.toHaveProperty('started_at');
      expect(readyJsonA).not.toHaveProperty('completed_at');
      expect(readyJsonA).not.toHaveProperty('elapsed_ms');
      expect(readyJsonA).not.toHaveProperty('active_work_ms');
      expect(readyJsonA).not.toHaveProperty('waiting_ms');

      const storeB = new SqliteStore(':memory:', { now: () => new Date(FIXED_ISO) });
      try {
        const importRes = await importBoard(storeB, dirA, TEST_ACTOR);
        expect(importRes.drifts).toEqual([]);
        expect(importRes.imported_cards).toBe(2);

        expect((await storeB.getCardOrThrow('t_sqlite_ready')).requires_approval).toBe(true);
        const importedDone = await storeB.getCardOrThrow('t_sqlite_done');
        expect(importedDone.completion_summary).toBe(
          'Implemented export metrics\nPreserved SHA-256 determinism',
        );
        expect(importedDone.started_at).toBe(startedAtIso);
        expect(importedDone.completed_at).toBe(completedAtIso);
        expect(importedDone.elapsed_ms).toBe(80_000);
        expect(importedDone.active_work_ms).toBe(48_000);
        expect(importedDone.waiting_ms).toBe(32_000);

        const metricsB = await storeB.getWorkMetrics({ card_id: 't_sqlite_done' });
        expect(metricsB.cards).toHaveLength(1);
        expect(metricsB.cards[0]).toMatchObject({
          started_at: startedAtIso,
          completed_at: completedAtIso,
          elapsed_ms: 80_000,
          active_work_ms: 48_000,
          waiting_ms: 32_000,
        });

        await exportBoard(storeB, dirB);
        const treeA = await readDirectoryTreeBytes(dirA);
        const treeB = await readDirectoryTreeBytes(dirB);
        expect([...treeB.keys()]).toEqual([...treeA.keys()]);
        for (const relPath of treeA.keys()) {
          expect(Buffer.compare(treeA.get(relPath)!, treeB.get(relPath)!)).toBe(0);
        }

        // Re-importing exported directory into storeB reports zero SHA-256 drift
        const reimportRes = await importBoard(storeB, dirA, TEST_ACTOR);
        expect(reimportRes.drifts).toEqual([]);
      } finally {
        await storeB.close();
      }
    } finally {
      await storeA.close();
    }
  });

  it('imports legacy exports lacking summary/timing fields cleanly without drift or clobbering existing DB timing', async () => {
    const legacyDir = await makeTempDir('bureauhaus-legacy-export-');
    await fs.mkdir(path.join(legacyDir, 'cards'), { recursive: true });

    const legacyDoneMd = [
      '---',
      'branch: null',
      'column: done',
      `created_at: ${FIXED_ISO}`,
      'department: null',
      'depends_on: []',
      'id: t_legacy_done',
      'max_reclaims: 3',
      'metadata_json: "{}"',
      'pr_url: null',
      'priority: P0',
      'rank: a0000',
      'reclaim_count: 0',
      'repo: null',
      'semver_bump: patch',
      'tags: []',
      'target_release: null',
      'title: Legacy done card',
      `updated_at: ${FIXED_ISO}`,
      'version: 1',
      'worktree_path: null',
      '---',
      '',
      'Exported before #13 existed.',
      '',
    ].join('\n');

    await fs.writeFile(path.join(legacyDir, 'cards', 't_legacy_done.md'), legacyDoneMd, 'utf8');

    const store = new SqliteStore(':memory:', { now: () => new Date(FIXED_ISO) });
    try {
      const importRes = await importBoard(store, legacyDir, TEST_ACTOR);
      expect(importRes.drifts).toEqual([]);
      expect(importRes.imported_cards).toBe(1);

      const imported = await store.getCardOrThrow('t_legacy_done');
      expect(imported.column).toBe('done');
      expect(imported.completion_summary).toBe('');
      expect(imported.started_at).toBeNull();
      expect(imported.completed_at).toBeNull();
      expect(imported.elapsed_ms).toBeNull();
      expect(imported.active_work_ms).toBe(0);
      expect(imported.waiting_ms).toBe(0);

      // Re-exporting produces byte-identical card markdown (no spurious null/empty keys added)
      const reexportDir = await makeTempDir('bureauhaus-legacy-reexport-');
      await exportBoard(store, reexportDir);
      const reexportedMd = await fs.readFile(
        path.join(reexportDir, 'cards', 't_legacy_done.md'),
        'utf8',
      );
      expect(reexportedMd).toBe(legacyDoneMd);

      // Updating an existing DB card that has summary/timing from an untracked legacy export preserves DB summary/timing
      await store.createCard(
        { id: 't_preserve', title: 'Original title', column: 'ready' },
        TEST_ACTOR,
      );
      const claim = await store.claimCard(
        { card_id: 't_preserve', agent_id: 'a1', session_id: 's1' },
        { actor_type: 'agent', actor_id: 'a1', session_id: 's1' },
      );
      await store.completeCard(
        {
          card_id: 't_preserve',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          summary: 'Pre-existing completion summary',
          receipt: {
            branch: 'feat/preserve',
            commit_shas: ['cafebabe'],
            test_command: 'npm test',
            test_exit_code: 0,
            test_output_tail: 'ok',
          },
        },
        { actor_type: 'agent', actor_id: 'a1', session_id: 's1' },
      );
      const before = await store.getCardOrThrow('t_preserve');

      const untrackedLegacyDir = await makeTempDir('bureauhaus-legacy-update-');
      await fs.mkdir(path.join(untrackedLegacyDir, 'cards'), { recursive: true });
      await fs.writeFile(
        path.join(untrackedLegacyDir, 'cards', 't_preserve.md'),
        legacyDoneMd.replace(/t_legacy_done/g, 't_preserve').replace('Legacy done card', 'Updated title from legacy'),
        'utf8',
      );

      const updateRes = await importBoard(store, untrackedLegacyDir, TEST_ACTOR);
      expect(updateRes.drifts).toEqual([]);
      expect(updateRes.imported_cards).toBe(1);

      const after = await store.getCardOrThrow('t_preserve');
      expect(after.title).toBe('Updated title from legacy');
      expect(after.completion_summary).toBe(before.completion_summary);
      expect(after.started_at).toBe(before.started_at);
      expect(after.completed_at).toBe(before.completed_at);
    } finally {
      await store.close();
    }
  });

  it('imports legacy boards using .bureauhaus-hashes.json fallback when .bates-hashes.json is absent', async () => {
    const dir = await makeTempDir('bates-legacy-hashes-');
    const dbPath = path.join(dir, 'legacy-hashes.db');
    const outDir = path.join(dir, 'legacy-hashes-export');
    const sourceStore = new SqliteStore(dbPath);
    const targetStore = new SqliteStore(':memory:');
    try {
      await sourceStore.createCard(
        {
          id: 't_legacy_hash',
          title: 'Legacy hash manifest card',
          description: 'Testing .bureauhaus-hashes.json fallback',
          column: 'ready',
          priority: 'P1',
        },
        TEST_ACTOR,
      );
      await exportBoard(sourceStore, outDir);
      await fs.rename(
        path.join(outDir, '.bates-hashes.json'),
        path.join(outDir, '.bureauhaus-hashes.json'),
      );

      const cleanRes = await importBoard(targetStore, outDir, TEST_ACTOR);
      expect(cleanRes.drifts).toEqual([]);
      expect(cleanRes.imported_cards).toBe(1);

      // Modify markdown on disk and confirm .bureauhaus-hashes.json triggers drift detection
      const cardMdPath = path.join(outDir, 'cards', 't_legacy_hash.md');
      const cardMd = await fs.readFile(cardMdPath, 'utf8');
      await fs.writeFile(cardMdPath, cardMd.replace('Legacy hash manifest card', 'Tampered title'), 'utf8');
      const driftRes = await importBoard(targetStore, outDir, TEST_ACTOR);
      expect(driftRes.drifts).toHaveLength(1);
      expect(driftRes.drifts[0]?.reason).toBe('modified_on_disk');
    } finally {
      await targetStore.close();
      await sourceStore.close();
    }
  });
});
