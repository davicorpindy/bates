import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EVENT_TYPES,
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
  type SaveIdempotencyRecordInput,
  type Store,
  type SweepExpiredLeasesResult,
  type UpdateCardInput,
  type UpdateCardResult,
  type UpdateDecisionInput,
  type UpdateReleaseInput,
  type UpsertAgentInput,
  type UpsertBoardMetaInput,
  type UpsertDepartmentInput,
} from '@bureauhaus/core';
import {
  ArtifactStorage,
  createBureauhausServer,
  validateBearerToken,
  validateHostHeader,
  validateOriginHeader,
  type BureauhausServer,
} from './index.js';

/**
 * Clean local in-memory Store implementation for testing @bureauhaus/server
 * without coupling to @bureauhaus/core's SqliteStore implementation.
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
    _input: ProposeDecisionRecordInput,
    _actor: ActorContext,
  ): Promise<ProposeDecisionOutput> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async getDecision(id: string): Promise<Decision | null> {
    return this.decisions.get(id) ?? null;
  }

  async listDecisions(_filter?: ListDecisionsFilter): Promise<Decision[]> {
    return Array.from(this.decisions.values());
  }

  async updateDecision(
    _input: UpdateDecisionInput,
    _actor: ActorContext,
  ): Promise<{ decision: Decision; event: EventRecord }> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async getPolicy(_query?: GetPolicyInput): Promise<GetPolicyOutput> {
    return { rules: [], source_hash: null, truncated: false };
  }

  async createRelease(
    _input: CreateReleaseInput,
    _actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async getRelease(id: string): Promise<Release | null> {
    return this.releases.get(id) ?? null;
  }

  async listReleases(_status?: ReleaseStatus): Promise<Release[]> {
    return Array.from(this.releases.values());
  }

  async updateRelease(
    _input: UpdateReleaseInput,
    _actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    throw errors.validation('Not implemented in MemoryServerStore');
  }

  async upsertDepartment(
    _input: UpsertDepartmentInput,
    _actor: ActorContext,
  ): Promise<{ department: Department; event: EventRecord }> {
    throw errors.validation('Not implemented in MemoryServerStore');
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

describe('@bureauhaus/server', () => {
  const servers: BureauhausServer[] = [];
  const tempDirs: string[] = [];

  async function createTestServer(overrides?: {
    bearerToken?: string;
    maxArtifactBytes?: number;
    keepaliveIntervalMs?: number;
    staticDir?: string;
    mcpHandler?: (
      req: http.IncomingMessage,
      res: http.ServerResponse,
    ) => Promise<void>;
  }): Promise<{
    srv: BureauhausServer;
    store: MemoryServerStore;
    port: number;
    token: string;
    artifactsDir: string;
  }> {
    const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-srv-'));
    tempDirs.push(artifactsDir);
    const store = new MemoryServerStore();
    const srv = createBureauhausServer({
      store,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      bearerToken: overrides?.bearerToken,
      maxArtifactBytes: overrides?.maxArtifactBytes,
      keepaliveIntervalMs: overrides?.keepaliveIntervalMs ?? 5000,
      mcpHandler: overrides?.mcpHandler,
      staticDir: overrides?.staticDir,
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
      const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-bind-'));
      tempDirs.push(artifactsDir);
      const store = new MemoryServerStore();

      expect(() =>
        createBureauhausServer({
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
      expect(await healthRes.json()).toEqual({ ok: true, version: '0.1.0-dev' });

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
  });

  describe('Artifact store', () => {
    it('stores content-addressed SHA-256 artifacts on disk and serves exact bytes with nosniff', async () => {
      const { port, token, store, artifactsDir } = await createTestServer({
        maxArtifactBytes: 1024,
      });
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const payloadBytes = Buffer.from('PNG_BINARY_STUB_\x00\x01\x02\xff', 'binary');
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
      const parentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-spa-'));
      tempDirs.push(parentDir);

      const secretFile = path.join(parentDir, 'secret.txt');
      await fs.writeFile(secretFile, 'TOP_SECRET_OUTSIDE_STATIC_DIR', 'utf8');

      const staticDir = path.join(parentDir, 'dist-web');
      const assetsDir = path.join(staticDir, 'assets');
      await fs.mkdir(assetsDir, { recursive: true });
      await fs.writeFile(
        path.join(staticDir, 'index.html'),
        '<!doctype html><html><body>Bureauhaus UI</body></html>',
        'utf8',
      );
      await fs.writeFile(
        path.join(assetsDir, 'app.js'),
        'console.log("bureauhaus");',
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
      expect(await rootRes.text()).toContain('Bureauhaus UI');

      // GET /assets/app.js & /assets/style.css
      const jsRes = await fetch(`${baseUrl}/assets/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(jsRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await jsRes.text()).toBe('console.log("bureauhaus");');

      const cssRes = await fetch(`${baseUrl}/assets/style.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect(await cssRes.text()).toBe('body { background: #0c0d10; }');

      // HEAD /assets/app.js
      const headRes = await fetch(`${baseUrl}/assets/app.js`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(headRes.headers.get('content-length')).toBe(
        String(Buffer.byteLength('console.log("bureauhaus");', 'utf8')),
      );
      expect(await headRes.text()).toBe('');

      // SPA client-side route without extension -> index.html fallback
      const spaRes = await fetch(`${baseUrl}/cards/t_007`);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await spaRes.text()).toContain('Bureauhaus UI');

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
});
