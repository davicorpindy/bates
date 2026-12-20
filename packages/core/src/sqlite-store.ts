import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  getUnresolvedDependencies,
  getUpstreamAncestors,
  solveYoloSubgraph,
  type YoloCardRef,
  type YoloGraphSolution,
} from './dag.js';
import {
  alreadyClaimedError,
  createBatesError,
  dagCycleError,
  deadLetteredError,
  decisionApprovalRequiredError,
  isBatesError,
  leaseExpiredError,
  leaseSupersededError,
  notFoundError,
  policyDeniedError,
  policyViolationError,
  receiptInvalidError,
  receiptRequiredError,
  validationError,
  versionConflictError,
  wipLimitExceededError,
} from './errors.js';
import { readBatesEnv } from './env.js';
import { applyMigrations } from './migrations.js';
import {
  AgentDisplayNameSchema,
  CommentKindSchema,
  EVENT_TYPES,
  GroupPrefixSchema,
  RECOMMENDED_PROGRESS_INTERVAL_SECONDS,
  ReceiptSubmissionSchema,
  ReceiptTrustPolicySchema,
  RemoteGitBoardConfigSchema,
  ReviewDecisionSchema,
  TaskNoteKindSchema,
  VERIFICATION_MODES,
  YoloModeSchema,
  computeDerivedBlocked,
  formatDisplayId,
  isInvalidAgentDisplayNameForAgentId,
  kanvasStateToColumn,
} from './schemas.js';
import type { RemoteGitConfig } from './remote-git-verifier.js';
import type {
  AddDependencyInput,
  AdmissionAction,
  AdmissionContext,
  AppendEventInput,
  ApproveAllProposalsInput,
  ApproveProposalInput,
  AskHumanInput,
  AskHumanResult,
  BatchProposeInput,
  BatchProposeResult,
  CommentCardInput,
  ComputeReadyOptions,
  CreateArtifactInput,
  CreateCardInput,
  CreateCardResult,
  CreateGroupInput,
  CreateReleaseInput,
  CreateTaskNoteInput,
  CreateTaskNoteResult,
  DeleteTaskNoteResult,
  FinishTaskInput,
  FinishTaskResult,
  ListAgentsOptions,
  ListCardsFilter,
  ListDecisionsFilter,
  ListEventsFilter,
  ListLeasesFilter,
  ProposeDecisionRecordInput,
  ProposeTaskInput,
  ReceiptVerificationResult,
  ReorderGroupCardsInput,
  RetireAgentResult,
  RetireIdleAgentsResult,
  ReviewCardInput,
  ReviewCardResult,
  SaveIdempotencyRecordInput,
  SendBackFeedbackInput,
  SendBackFeedbackResult,
  SetYoloModeInput,
  SetYoloModeResult,
  Store,
  StoreDependencies,
  SweepExpiredLeasesResult,
  SweepIdleAgentsOptions,
  SweepIdleAgentsResult,
  UpdateCardInput,
  UpdateCardResult,
  UpdateDecisionInput,
  UpdateGroupInput,
  UpdateReleaseInput,
  UpdateTaskNoteInput,
  UpdateTaskNoteResult,
  UpsertAgentInput,
  UpsertBoardMetaInput,
  UpsertDepartmentInput,
  WithdrawProposalInput,
  YoloOutcome,
} from './store.js';
import type {
  ActorContext,
  AgentIdentity,
  AgentInbox,
  AgentRole,
  AgentStatus,
  Artifact,
  BoardMeta,
  BoardSnapshotAgentSummary,
  BoardSnapshotCardSummary,
  BoardSnapshotInput,
  BoardSnapshotOutput,
  Card,
  CardColumn,
  CardComment,
  CardDependency,
  CardWorkMetrics,
  CardWorkSegment,
  CardWorkSegmentKind,
  ClaimTaskInput,
  ClaimTaskOutput,
  ColumnCounts,
  CommentOutput,
  CompleteTaskInput,
  CompleteTaskOutput,
  Decision,
  Department,
  EventRecord,
  ExportHashRecord,
  GetPolicyInput,
  GetPolicyOutput,
  Group,
  HeartbeatInput,
  HeartbeatOutput,
  IdempotencyRecord,
  Lease,
  NextTaskCandidate,
  NextTaskInput,
  NextTaskOutput,
  PendingDecisionSummary,
  PendingFeedbackCard,
  PolicyRuleSummary,
  PostProgressInput,
  PostProgressOutput,
  Priority,
  ProgressHint,
  ProposeDecisionOutput,
  Receipt,
  ReceiptSubmission,
  ReceiptTrustPolicy,
  Release,
  ReleaseStatus,
  ReleaseTaskInput,
  ReleaseTaskOutput,
  RequestReviewInput,
  RequestReviewOutput,
  ReviewDecision,
  ReviewVerdict,
  TaskNote,
  TaskNoteKind,
  VerificationMode,
  WorkMetricsFilter,
  WorkMetricsOutput,
  WorkState,
  YoloMode,
  YoloRole,
} from './types.js';

const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

const DEFAULT_LEASE_TTL_SECONDS = 300;
const DEFAULT_AGENT_WIP_LIMIT = 1;
const DEFAULT_SUBAGENT_IDLE_TTL_SECONDS = 600;
const DEFAULT_PM_IDLE_TTL_SECONDS = 1800;
const RANK_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DEFAULT_LEASE_SWEEPER_ACTOR: ActorContext = {
  actor_type: 'system',
  actor_id: 'lease-sweeper',
};
const DEFAULT_IDLE_AGENT_SWEEPER_ACTOR: ActorContext = {
  actor_type: 'system',
  actor_id: 'idle-agent-sweeper',
};

export interface DepartmentCapacity extends Department {
  active_count: number;
  at_capacity: boolean;
}

const DEFAULT_DEPARTMENT_HUES: Readonly<Record<string, string>> = {
  core: '#2bb3a3',
  qa: '#e0a63e',
  art: '#e07a63',
  sound: '#a394e8',
  release: '#6fa8dc',
};

const FALLBACK_DEPARTMENT_HUE = '#6fa8dc';

export function defaultDepartmentName(departmentId: string): string {
  const cleaned = departmentId.trim();
  if (!cleaned) return 'Department';
  return cleaned
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

export function defaultDepartmentHue(departmentId: string): string {
  return DEFAULT_DEPARTMENT_HUES[departmentId.trim().toLowerCase()] ?? FALLBACK_DEPARTMENT_HUE;
}

export function toDepartmentCapacity(
  department: Department,
  activeCount: number,
): DepartmentCapacity {
  return {
    ...department,
    active_count: activeCount,
    at_capacity: department.wip_limit > 0 && activeCount >= department.wip_limit,
  };
}

export async function computeDepartmentCapacities(
  store: Store,
): Promise<DepartmentCapacity[]> {
  const maybeSqlite = store as Store & {
    listDepartmentCapacities?: () => Promise<DepartmentCapacity[]>;
  };
  if (typeof maybeSqlite.listDepartmentCapacities === 'function') {
    return maybeSqlite.listDepartmentCapacities();
  }
  const [departments, activeLeases, cards] = await Promise.all([
    store.listDepartments(),
    store.listLeases({ status: 'active' }),
    store.listCards(),
  ]);
  const activeLeaseCardIds = new Set(activeLeases.map((lease) => lease.card_id));
  const activeCardIdsByDept = new Map<string, Set<string>>();
  for (const card of cards) {
    if (!card.department) continue;
    if (card.column !== 'in_progress' && !activeLeaseCardIds.has(card.id)) {
      continue;
    }
    let deptCards = activeCardIdsByDept.get(card.department);
    if (!deptCards) {
      deptCards = new Set<string>();
      activeCardIdsByDept.set(card.department, deptCards);
    }
    deptCards.add(card.id);
  }
  return departments.map((dept) =>
    toDepartmentCapacity(dept, activeCardIdsByDept.get(dept.id)?.size ?? 0),
  );
}

export async function upsertDepartmentLimit(
  store: Store,
  departmentId: string,
  wipLimit: number,
  actor: ActorContext,
  overrides?: { name?: string | undefined; hue?: string | undefined },
): Promise<{ department: Department; event: EventRecord }> {
  const existing = await store.getDepartment(departmentId);
  return store.upsertDepartment(
    {
      id: departmentId,
      name: overrides?.name ?? existing?.name ?? defaultDepartmentName(departmentId),
      hue: overrides?.hue ?? existing?.hue ?? defaultDepartmentHue(departmentId),
      wip_limit: wipLimit,
      ...(existing !== null
        ? {
            model_policy_json: existing.model_policy_json,
            budget_cap_usd: existing.budget_cap_usd,
            room_zone_json: existing.room_zone_json,
          }
        : {}),
    },
    actor,
  );
}

function resolveIdleTtlSeconds(
  explicit: number | undefined,
  envVarName: string,
  legacyEnvVarName: string,
  fallbackSeconds: number,
  fieldName: string,
): number {
  if (explicit !== undefined) {
    if (!Number.isFinite(explicit) || explicit < 0) {
      throw validationError(`${fieldName} must be a non-negative finite number`, {
        [fieldName]: explicit,
      });
    }
    return explicit;
  }
  const rawEnv = readBatesEnv(envVarName, legacyEnvVarName)?.trim();
  if (rawEnv !== undefined && rawEnv.length > 0) {
    const parsed = Number(rawEnv);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallbackSeconds;
}

function normalizeRepoIdentifier(raw: string): {
  normalized: string;
  isWindowsDrive: boolean;
  isAbsolute: boolean;
  isSlug: boolean;
} {
  let normalized = raw.trim().replace(/\\+/g, '/');
  const isWindowsDrive = /^[A-Za-z]:(?:\/|$)/.test(normalized);

  if (isWindowsDrive) {
    while (normalized.length > 3 && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
    normalized = normalized.toLowerCase();
  } else if (normalized.startsWith('/')) {
    while (normalized.length > 1 && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
  } else {
    while (normalized.length > 0 && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
  }

  const isAbsolute = normalized.startsWith('/') || /^[a-z]:\//.test(normalized);
  const isSlug = !isAbsolute && !normalized.includes('/') && !/^[a-z]:/.test(normalized);
  return { normalized, isWindowsDrive, isAbsolute, isSlug };
}

function repoTargetsMatch(targetRepo: string, queryRepo: string): boolean {
  if (targetRepo.trim().length === 0 || queryRepo.trim().length === 0) {
    return false;
  }
  const a = normalizeRepoIdentifier(targetRepo);
  const b = normalizeRepoIdentifier(queryRepo);
  if (a.normalized === b.normalized) {
    return true;
  }
  if (a.isSlug && b.isAbsolute) {
    const base = path.posix.basename(b.normalized);
    return b.isWindowsDrive ? a.normalized.toLowerCase() === base : a.normalized === base;
  }
  if (b.isSlug && a.isAbsolute) {
    const base = path.posix.basename(a.normalized);
    return a.isWindowsDrive ? b.normalized.toLowerCase() === base : b.normalized === base;
  }
  return false;
}

function createId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function nextLexRank(lastRank: string | null): string {
  if (!lastRank) {
    return 'a0';
  }
  const chars = lastRank.split('');
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i];
    if (ch === undefined) {
      continue;
    }
    const idx = RANK_ALPHABET.indexOf(ch);
    if (idx !== -1 && idx < RANK_ALPHABET.length - 1) {
      const nextChar = RANK_ALPHABET[idx + 1];
      if (nextChar !== undefined) {
        chars[i] = nextChar;
        return chars.join('');
      }
    }
  }
  return `${lastRank}1`;
}

function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

function emptyColumnCounts(): ColumnCounts {
  return {
    backlog: 0,
    ready: 0,
    in_progress: 0,
    review: 0,
    blocked: 0,
    done: 0,
    archived: 0,
  };
}

function isResolvedColumn(column: CardColumn): boolean {
  return column === 'done';
}

function openDatabase(dbOrPath: DatabaseSync | string): DatabaseSync {
  if (typeof dbOrPath !== 'string') {
    return dbOrPath;
  }
  if (dbOrPath !== ':memory:' && !dbOrPath.startsWith('file:')) {
    fs.mkdirSync(path.dirname(dbOrPath), { recursive: true });
  }
  return new DatabaseSync(dbOrPath);
}

interface CardRow {
  id: string;
  title: string;
  description: string;
  column: CardColumn;
  priority: Priority;
  rank: string;
  department: string | null;
  repo: string | null;
  branch: string | null;
  worktree_path: string | null;
  pr_url: string | null;
  target_release: string | null;
  semver_bump: Card['semver_bump'];
  version: number;
  reclaim_count: number;
  max_reclaims: number;
  tags_json: string;
  metadata_json: string;
  needs_agent_sync: number;
  last_human_edit_version: number;
  last_human_edit_seq: number;
  last_agent_sync_seq: number;
  completion_summary: string;
  started_at: string | null;
  completed_at: string | null;
  group_id: string | null;
  display_seq: number | null;
  display_id: string | null;
  waiting_for_human: number;
  question_text: string | null;
  asked_at: string | null;
  asked_by: string | null;
  started_by: string | null;
  manual_order: number;
  yolo_mode: YoloMode;
  created_at: string;
  updated_at: string;
}

interface GroupRow {
  id: string;
  name: string;
  prefix: string;
  color: string | null;
  position: number;
  next_seq: number;
  created_at: string;
  updated_at: string;
}

interface TaskNoteRow {
  id: string;
  card_id: string;
  author_type: ActorContext['actor_type'];
  author_id: string;
  kind: TaskNoteKind;
  body: string;
  attachment_ids_json: string;
  created_at: string;
  edited_at: string | null;
}

interface CardWorkSegmentRow {
  id: string;
  card_id: string;
  agent_id: string;
  session_id: string;
  lease_token: number;
  kind: CardWorkSegmentKind;
  started_at: string;
  ended_at: string | null;
  note: string;
}

interface LeaseRow {
  id: string;
  card_id: string;
  agent_id: string;
  session_id: string;
  lease_token: number;
  lease_expires_at: string;
  last_heartbeat_at: string;
  latest_artifact_id: string | null;
  status: Lease['status'];
  claimed_card_version: number | null;
  acked_card_version: number | null;
  claim_seq: number | null;
  acked_comment_seq: number;
  created_at: string;
}

interface ReceiptRow {
  id: string;
  card_id: string;
  agent_id: string;
  lease_token: number;
  branch: string;
  commit_shas_json: string;
  diffstat: string;
  test_command: string;
  test_exit_code: number;
  test_output_tail: string;
  artifact_ids_json: string;
  verification_mode: Receipt['verification_mode'];
  verification_details_json: string | null;
  verified_at: string | null;
  created_at: string;
}

interface AgentRow {
  id: string;
  display_name: string;
  department_id: string | null;
  seat_id: string | null;
  avatar_seed: string;
  avatar_config_json: string;
  status: AgentStatus;
  current_card_id: string | null;
  latest_artifact_id: string | null;
  last_seen_at: string;
  role: AgentRole | null;
  harness: string | null;
}

interface BoardSnapshotAgentRow {
  id: string;
  display_name: string;
  department_id: string | null;
  status: AgentStatus;
  current_card_id: string | null;
  role: AgentRole | null;
  harness: string | null;
}

function mapCardRow(row: CardRow): Card {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    column: row.column,
    priority: row.priority,
    rank: row.rank,
    department: row.department,
    repo: row.repo,
    branch: row.branch,
    worktree_path: row.worktree_path,
    pr_url: row.pr_url,
    target_release: row.target_release,
    semver_bump: row.semver_bump,
    version: row.version,
    reclaim_count: row.reclaim_count,
    max_reclaims: row.max_reclaims,
    tags: JSON.parse(row.tags_json) as string[],
    metadata_json: row.metadata_json,
    ...(parseCardMetadataObject(row.metadata_json).requires_approval === true
      ? { requires_approval: true } : {}),
    completion_summary: row.completion_summary ?? '',
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
    group_id: row.group_id ?? null,
    display_seq: row.display_seq ?? null,
    display_id: row.display_id ?? null,
    waiting_for_human: row.waiting_for_human === 1,
    question_text: row.question_text ?? null,
    asked_at: row.asked_at ?? null,
    asked_by: row.asked_by ?? null,
    started_by: row.started_by ?? null,
    manual_order: row.manual_order ?? 0,
    yolo_mode: row.yolo_mode ?? 'off',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapGroupRow(row: GroupRow): Group {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    color: row.color,
    position: row.position,
    next_seq: row.next_seq,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapTaskNoteRow(row: TaskNoteRow): TaskNote {
  return {
    id: row.id,
    card_id: row.card_id,
    author_type: row.author_type,
    author_id: row.author_id,
    kind: row.kind,
    body: row.body,
    attachment_ids: JSON.parse(row.attachment_ids_json) as string[],
    created_at: row.created_at,
    edited_at: row.edited_at,
  };
}

function mapWorkSegmentRow(row: CardWorkSegmentRow): CardWorkSegment {
  return {
    id: row.id,
    card_id: row.card_id,
    agent_id: row.agent_id,
    session_id: row.session_id,
    lease_token: row.lease_token,
    kind: row.kind,
    started_at: row.started_at,
    ended_at: row.ended_at,
    note: row.note,
  };
}

function mapLeaseRow(row: LeaseRow): Lease {
  return {
    id: row.id,
    card_id: row.card_id,
    agent_id: row.agent_id,
    session_id: row.session_id,
    lease_token: row.lease_token,
    lease_expires_at: row.lease_expires_at,
    last_heartbeat_at: row.last_heartbeat_at,
    latest_artifact_id: row.latest_artifact_id,
    status: row.status,
    created_at: row.created_at,
  };
}

function mapReceiptRow(row: ReceiptRow): Receipt {
  return {
    id: row.id,
    card_id: row.card_id,
    agent_id: row.agent_id,
    lease_token: row.lease_token,
    branch: row.branch,
    commit_shas: JSON.parse(row.commit_shas_json) as string[],
    diffstat: row.diffstat,
    test_command: row.test_command,
    test_exit_code: row.test_exit_code,
    test_output_tail: row.test_output_tail,
    artifact_ids: JSON.parse(row.artifact_ids_json) as string[],
    verification_mode: row.verification_mode,
    verification_details: row.verification_details_json
      ? (JSON.parse(row.verification_details_json) as Record<string, unknown>)
      : null,
    verified_at: row.verified_at,
    created_at: row.created_at,
  };
}

function mapPlainObject<T extends object>(row: T): T {
  return { ...row };
}

function parseCardMetadataObject(metadataJson: string, strict = false): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    if (strict) throw validationError('Card metadata must be valid JSON');
  }
  if (strict) throw validationError('Card metadata must be an object');
  return {};
}

function extractReviewDecisionFromMetadata(metadataJson: string): ReviewDecision | null {
  const metadata = parseCardMetadataObject(metadataJson);
  const parsed = ReviewDecisionSchema.safeParse(metadata.review_decision);
  return parsed.success ? parsed.data : null;
}

function withReviewDecisionInMetadata(
  metadataJson: string,
  decision: ReviewDecision | null,
): string {
  const metadata = parseCardMetadataObject(metadataJson);
  if (decision === null) {
    delete metadata.review_decision;
  } else {
    metadata.review_decision = decision;
  }
  return JSON.stringify(metadata);
}

function changesReviewedWork(input: UpdateCardInput, card: Card): boolean {
  const fields = [
    'title', 'description', 'department', 'repo', 'branch', 'worktree_path', 'pr_url',
    'target_release', 'semver_bump', 'metadata_json',
  ] as const;
  return fields.some(key => input[key] !== undefined && input[key] !== card[key]) ||
    (input.tags !== undefined && JSON.stringify(input.tags) !== JSON.stringify(card.tags));
}

function assertApproval(card: Card): void {
  const decision = extractReviewDecisionFromMetadata(card.metadata_json);
  if (card.column !== 'review' || decision?.verdict !== 'approved') {
    throw policyDeniedError(
      `Card '${card.id}' requires human approval. Request review and wait for approval before completion.`,
      { card_id: card.id, requires_approval: true },
    );
  }
}

// Generic metadata edits cannot set a verdict or override a card's approval policy.
function cardMetadata(input: CreateCardInput | UpdateCardInput, existing?: Card, invalidate = false): string {
  const required = input.requires_approval ?? existing?.requires_approval ?? false;
  const column = input.column ?? existing?.column;
  const raw = input.metadata_json ?? existing?.metadata_json ?? '{}';
  if (!invalidate && input.metadata_json === undefined && input.requires_approval === undefined &&
      column === existing?.column) return raw;
  const metadata = parseCardMetadataObject(raw, true);
  delete metadata.review_decision;
  delete metadata.requires_approval;
  if (required) metadata.requires_approval = true;
  if (existing && (column === existing.column || column === 'done')) {
    const decision = extractReviewDecisionFromMetadata(existing.metadata_json);
    if (decision && !(invalidate && decision.verdict === 'approved')) {
      metadata.review_decision = decision;
    }
  }
  return JSON.stringify(metadata);
}

function inferAgentRole(agentId: string): AgentRole {
  return /^pm\b|pm-|overlord|coordinator/i.test(agentId) ? 'pm' : 'subagent';
}

function parseAvatarConfigObject(avatarConfigJson: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(avatarConfigJson);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    // Ignore malformed JSON and treat as empty config.
  }
  return {};
}

function validateAgentDisplayNameSync(
  displayName: string | undefined,
  agentId: string,
): string | undefined {
  if (displayName === undefined) {
    return undefined;
  }
  const parsed = AgentDisplayNameSchema.safeParse(displayName);
  if (!parsed.success) {
    throw validationError(
      parsed.error.issues[0]?.message ?? 'Invalid agent display_name',
      { display_name: displayName },
    );
  }
  if (isInvalidAgentDisplayNameForAgentId(parsed.data, agentId)) {
    throw validationError('display_name must not look like the raw agent_id', {
      display_name: parsed.data,
      agent_id: agentId,
    });
  }
  return parsed.data;
}

function rowToAgentIdentitySync(row: AgentRow): AgentIdentity {
  return {
    id: row.id,
    display_name: row.display_name,
    department_id: row.department_id,
    seat_id: row.seat_id,
    avatar_seed: row.avatar_seed,
    avatar_config_json: row.avatar_config_json,
    status: row.status,
    current_card_id: row.current_card_id,
    latest_artifact_id: row.latest_artifact_id,
    last_seen_at: row.last_seen_at,
    ...(row.role !== null ? { role: row.role } : {}),
    ...(row.harness !== null && row.harness.length > 0
      ? { harness: row.harness }
      : {}),
  };
}

function rowToBoardSnapshotAgentSummary(
  row: BoardSnapshotAgentRow,
): BoardSnapshotAgentSummary {
  return {
    id: row.id,
    display_name: row.display_name,
    department_id: row.department_id,
    status: row.status,
    current_card_id: row.current_card_id,
    ...(row.role !== null ? { role: row.role } : {}),
    ...(row.harness !== null && row.harness.length > 0
      ? { harness: row.harness }
      : {}),
  };
}

/**
 * SQLite WAL + STRICT implementation of the canonical Bates Store contract.
 */
export class SqliteStore implements Store {
  readonly db: DatabaseSync;
  private readonly deps: StoreDependencies;

  constructor(dbOrPath: DatabaseSync | string, deps: StoreDependencies = {}) {
    this.db = openDatabase(dbOrPath);
    this.deps = deps;
    const dbPath = typeof dbOrPath === 'string' ? dbOrPath : undefined;
    applyMigrations(this.db, dbPath !== undefined ? { dbPath } : undefined);
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  /**
   * Execute a synchronous unit of work inside a SQLite BEGIN IMMEDIATE write transaction.
   * Never await asynchronous work inside `fn`.
   */
  runInWriteTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if SQLite already aborted the transaction.
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.db.isOpen) {
      this.db.close();
    }
  }

  // ==========================================================================
  // Internal Sync Helpers (used inside and outside runInWriteTx)
  // ==========================================================================

  private getIdempotencyHit<T>(
    idempotencyKey: string | undefined,
    toolName: string,
  ): T | null {
    if (!idempotencyKey) {
      return null;
    }
    const row = this.db
      .prepare('SELECT * FROM idempotency_keys WHERE idempotency_key = ?')
      .get(idempotencyKey) as IdempotencyRecord | undefined;
    if (!row) {
      return null;
    }
    if (row.tool_name !== toolName) {
      throw validationError(
        `Idempotency key '${idempotencyKey}' already used for tool '${row.tool_name}'`,
        { idempotency_key: idempotencyKey, existing_tool: row.tool_name, tool_name: toolName },
      );
    }
    return JSON.parse(row.response_json) as T;
  }

  private saveIdempotencyInTx(
    idempotencyKey: string | undefined,
    toolName: string,
    actorId: string,
    response: unknown,
    createdAt: string,
  ): void {
    if (!idempotencyKey) {
      return;
    }
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (idempotency_key, tool_name, actor_id, request_hash, response_json, created_at)
         VALUES (?, ?, ?, NULL, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET
           response_json = excluded.response_json`,
      )
      .run(idempotencyKey, toolName, actorId, JSON.stringify(response), createdAt);
  }

  private appendEventInTx(input: AppendEventInput): EventRecord {
    const id = input.id ?? createId('evt');
    const createdAt = input.created_at ?? this.nowIso();
    const payloadJson = input.payload_json ?? '{}';
    const beforeJson = input.before_json ?? null;
    const afterJson = input.after_json ?? null;
    const idempotencyKey = input.idempotency_key ?? null;
    const agentModel = input.actor.agent_model ?? null;
    const sessionId = input.actor.session_id ?? null;

    const inserted = this.db
      .prepare(
        `INSERT INTO events (
           id, event_type, entity_type, entity_id,
           actor_type, actor_id, agent_model, session_id,
           idempotency_key, before_json, after_json, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .get(
        id,
        input.event_type,
        input.entity_type,
        input.entity_id,
        input.actor.actor_type,
        input.actor.actor_id,
        agentModel,
        sessionId,
        idempotencyKey,
        beforeJson,
        afterJson,
        payloadJson,
        createdAt,
      ) as unknown as EventRecord;

    return mapPlainObject(inserted);
  }

  private getCardRowSync(id: string): CardRow | null {
    const row = this.db
      .prepare('SELECT * FROM cards WHERE id = ?')
      .get(id) as CardRow | undefined;
    return row ?? null;
  }

  private getCardRowOrThrowSync(id: string): CardRow {
    const row = this.getCardRowSync(id);
    if (!row) {
      throw notFoundError(`Card not found: ${id}`, { card_id: id });
    }
    return row;
  }

  private getCardSync(id: string): Card | null {
    const row = this.getCardRowSync(id);
    return row ? this.enrichCardSync(mapCardRow(row)) : null;
  }

  private getCardOrThrowSync(id: string): Card {
    return this.enrichCardSync(mapCardRow(this.getCardRowOrThrowSync(id)));
  }

  private listCardWorkSegmentsSync(cardId?: string): CardWorkSegment[] {
    const rows = cardId
      ? (this.db
          .prepare(
            'SELECT * FROM card_work_segments WHERE card_id = ? ORDER BY started_at ASC, rowid ASC',
          )
          .all(cardId) as unknown as CardWorkSegmentRow[])
      : (this.db
          .prepare('SELECT * FROM card_work_segments ORDER BY started_at ASC, rowid ASC')
          .all() as unknown as CardWorkSegmentRow[]);
    return rows.map(mapWorkSegmentRow);
  }

  private getOpenWorkSegmentSync(cardId: string): CardWorkSegment | null {
    const row = this.db
      .prepare(
        'SELECT * FROM card_work_segments WHERE card_id = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1',
      )
      .get(cardId) as CardWorkSegmentRow | undefined;
    return row ? mapWorkSegmentRow(row) : null;
  }

  private closeOpenWorkSegmentsInTx(cardId: string, endedAt: string): void {
    this.db
      .prepare('UPDATE card_work_segments SET ended_at = ? WHERE card_id = ? AND ended_at IS NULL')
      .run(endedAt, cardId);
  }

  private openWorkSegmentInTx(params: {
    card_id: string;
    agent_id: string;
    session_id: string;
    lease_token: number;
    kind: CardWorkSegmentKind;
    started_at: string;
    note?: string | undefined;
  }): void {
    this.db
      .prepare(
        `INSERT INTO card_work_segments (
           id, card_id, agent_id, session_id, lease_token, kind, started_at, ended_at, note
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        createId('seg'),
        params.card_id,
        params.agent_id,
        params.session_id,
        params.lease_token,
        params.kind,
        params.started_at,
        params.note ?? '',
      );
  }

  private applyWorkStateTransitionInTx(params: {
    cardId: string;
    agentId: string;
    sessionId: string;
    leaseToken: number;
    workState?: WorkState | undefined;
    nowIso: string;
    note?: string | undefined;
  }): void {
    const openSeg = this.getOpenWorkSegmentSync(params.cardId);
    if (params.workState === 'waiting_for_input') {
      if (openSeg?.kind !== 'waiting_input') {
        this.closeOpenWorkSegmentsInTx(params.cardId, params.nowIso);
        this.openWorkSegmentInTx({
          card_id: params.cardId,
          agent_id: params.agentId,
          session_id: params.sessionId,
          lease_token: params.leaseToken,
          kind: 'waiting_input',
          started_at: params.nowIso,
          note: params.note,
        });
      }
      return;
    }

    if (params.workState === 'working' || openSeg?.kind === 'waiting_input') {
      if (openSeg?.kind !== 'working') {
        this.closeOpenWorkSegmentsInTx(params.cardId, params.nowIso);
        this.openWorkSegmentInTx({
          card_id: params.cardId,
          agent_id: params.agentId,
          session_id: params.sessionId,
          lease_token: params.leaseToken,
          kind: 'working',
          started_at: params.nowIso,
          note: params.note,
        });
      }
    }
  }

  private computeTimingBreakdownSync(
    card: Pick<Card, 'started_at' | 'completed_at'>,
    segments: readonly CardWorkSegment[],
    nowMs: number,
  ): {
    elapsed_ms: number | null;
    active_work_ms: number;
    waiting_ms: number;
    waiting_input_ms: number;
    blocked_ms: number;
    review_ms: number;
  } {
    const elapsed_ms =
      card.started_at !== null && card.started_at !== undefined
        ? Math.max(
            0,
            Math.round(
              (card.completed_at !== null && card.completed_at !== undefined
                ? Date.parse(card.completed_at)
                : nowMs) - Date.parse(card.started_at),
            ),
          )
        : null;

    let active_work_ms = 0;
    let waiting_input_ms = 0;
    let blocked_ms = 0;
    let review_ms = 0;

    for (const seg of segments) {
      const startMs = Date.parse(seg.started_at);
      const endMs = seg.ended_at !== null ? Date.parse(seg.ended_at) : nowMs;
      const duration = Math.max(0, Math.round(endMs - startMs));
      if (seg.kind === 'working') {
        active_work_ms += duration;
      } else if (seg.kind === 'waiting_input') {
        waiting_input_ms += duration;
      } else if (seg.kind === 'blocked') {
        blocked_ms += duration;
      } else if (seg.kind === 'review') {
        review_ms += duration;
      }
    }

    return {
      elapsed_ms,
      active_work_ms,
      waiting_ms: waiting_input_ms + blocked_ms + review_ms,
      waiting_input_ms,
      blocked_ms,
      review_ms,
    };
  }

  private solveYoloSubgraphSync(
    allDeps: ReadonlyArray<CardDependency> = this.listAllDependenciesSync(),
  ): YoloGraphSolution {
    const cardRefs = this.db
      .prepare('SELECT id, "column", yolo_mode FROM cards')
      .all() as unknown as YoloCardRef[];
    if (this.deps.dag_engine?.solveYoloSubgraph) {
      return this.deps.dag_engine.solveYoloSubgraph(cardRefs, allDeps);
    }
    return solveYoloSubgraph(cardRefs, allDeps);
  }

  private enrichCardSync(
    card: Card,
    segments?: readonly CardWorkSegment[],
    nowMs: number = this.now().getTime(),
    unresolvedDeps?: readonly string[],
    yoloNode?: { role: YoloRole; chain_target_ids: string[] },
  ): Card {
    const segs = segments ?? this.listCardWorkSegmentsSync(card.id);
    const timing = this.computeTimingBreakdownSync(
      {
        started_at: card.started_at ?? null,
        completed_at: card.completed_at ?? null,
      },
      segs,
      nowMs,
    );
    const blockedBy = unresolvedDeps ?? this.getBlockedBySync(card.id);
    const resolvedYolo =
      yoloNode ?? this.solveYoloSubgraphSync().nodes.get(card.id);
    return {
      ...card,
      elapsed_ms: timing.elapsed_ms,
      active_work_ms: timing.active_work_ms,
      waiting_ms: timing.waiting_ms,
      yolo_role: resolvedYolo?.role ?? 'none',
      yolo_chain_target_ids: resolvedYolo?.chain_target_ids ?? [],
      derived_blocked: computeDerivedBlocked(card.column, blockedBy),
    };
  }

  private enrichCardsSync(cards: readonly Card[], nowMs: number = this.now().getTime()): Card[] {
    if (cards.length === 0) {
      return [];
    }
    const allSegments = this.listCardWorkSegmentsSync();
    const byCard = new Map<string, CardWorkSegment[]>();
    for (const seg of allSegments) {
      const list = byCard.get(seg.card_id);
      if (list) {
        list.push(seg);
      } else {
        byCard.set(seg.card_id, [seg]);
      }
    }
    const allDeps = this.listAllDependenciesSync();
    const allCardRefs = this.db
      .prepare('SELECT id, "column", yolo_mode FROM cards')
      .all() as unknown as YoloCardRef[];
    const cardColumns = new Map<string, CardColumn>(
      allCardRefs.map((r) => [r.id, r.column]),
    );
    const yoloSolution = this.deps.dag_engine?.solveYoloSubgraph
      ? this.deps.dag_engine.solveYoloSubgraph(allCardRefs, allDeps)
      : solveYoloSubgraph(allCardRefs, allDeps);
    const unresolvedByCard = new Map<string, string[]>();
    for (const dep of allDeps) {
      const upstreamCol = cardColumns.get(dep.depends_on_id);
      if (!upstreamCol || !isResolvedColumn(upstreamCol)) {
        const list = unresolvedByCard.get(dep.card_id);
        if (list) {
          list.push(dep.depends_on_id);
        } else {
          unresolvedByCard.set(dep.card_id, [dep.depends_on_id]);
        }
      }
    }
    return cards.map((card) =>
      this.enrichCardSync(
        card,
        byCard.get(card.id) ?? [],
        nowMs,
        unresolvedByCard.get(card.id) ?? [],
        yoloSolution.nodes.get(card.id),
      ),
    );
  }

  private isDecisionGateEnabledSync(): boolean {
    const row = this.db
      .prepare('SELECT config_json FROM board_meta ORDER BY created_at ASC LIMIT 1')
      .get() as { config_json: string } | undefined;
    if (!row) {
      return true;
    }
    try {
      const parsed = JSON.parse(row.config_json) as { enforce_decision_gate?: unknown };
      return parsed?.enforce_decision_gate !== false;
    } catch {
      return true;
    }
  }

  private readBoardConfigObjectSync(context: string): Record<string, unknown> | null {
    const row = this.db
      .prepare('SELECT config_json FROM board_meta ORDER BY created_at ASC LIMIT 1')
      .get() as { config_json: string } | undefined;
    if (!row) {
      return null;
    }
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(row.config_json);
    } catch {
      throw policyViolationError(`Board config_json is invalid JSON while ${context}`);
    }
    if (typeof parsedConfig !== 'object' || parsedConfig === null || Array.isArray(parsedConfig)) {
      return null;
    }
    return parsedConfig as Record<string, unknown>;
  }

  private getReceiptTrustPolicySync(): ReceiptTrustPolicy | null {
    const parsedConfig = this.readBoardConfigObjectSync('evaluating receipt_policy');
    if (!parsedConfig || !('receipt_policy' in parsedConfig)) {
      return null;
    }
    const rawPolicy = parsedConfig.receipt_policy;
    if (rawPolicy === undefined || rawPolicy === null) {
      return null;
    }
    const parsedPolicy = ReceiptTrustPolicySchema.safeParse(rawPolicy);
    if (!parsedPolicy.success) {
      throw policyViolationError('Board config_json contains invalid receipt_policy', {
        issues: parsedPolicy.error.issues,
      });
    }
    return parsedPolicy.data;
  }

  private getRemoteGitConfigSync(): RemoteGitConfig | undefined {
    const parsedConfig = this.readBoardConfigObjectSync('reading remote_git config');
    if (!parsedConfig || !('remote_git' in parsedConfig)) {
      return undefined;
    }
    const rawRemote = parsedConfig.remote_git;
    if (rawRemote === undefined || rawRemote === null) {
      return undefined;
    }
    const parsedRemote = RemoteGitBoardConfigSchema.safeParse(rawRemote);
    if (!parsedRemote.success) {
      throw policyViolationError('Board config_json contains invalid remote_git configuration', {
        issues: parsedRemote.error.issues,
      });
    }
    const data = parsedRemote.data;
    return {
      remoteUrl: data.remote_url ?? data.remoteUrl,
      mirrorsDir: data.mirrors_dir ?? data.mirrorsDir,
      githubRepo: data.github_repo ?? data.githubRepo,
      githubToken: data.github_token ?? data.githubToken,
      projectSlug: data.project_slug ?? data.projectSlug,
      verifyBranchRef: data.verify_branch_ref ?? data.verifyBranchRef,
      timeoutMs: data.timeout_ms ?? data.timeoutMs,
    };
  }

  private assertReceiptTrustPolicySync(
    cardId: string,
    verificationMode: VerificationMode,
  ): void {
    const policy = this.getReceiptTrustPolicySync();
    if (!policy) {
      return;
    }
    if (!policy.allowed_modes.includes(verificationMode)) {
      throw policyViolationError(
        `Receipt verification_mode '${verificationMode}' is disallowed by board receipt_policy (allowed_modes: ${policy.allowed_modes.join(', ')})`,
        {
          card_id: cardId,
          verification_mode: verificationMode,
          allowed_modes: policy.allowed_modes,
        },
      );
    }
  }

  private listPendingDecisionsSync(filter?: {
    department?: string | undefined;
    repo?: string | undefined;
  }): PendingDecisionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, version, title, scope, scope_target, status, rule_kind, rule_key
         FROM decisions
         WHERE status IN ('proposed', 'conflict')
         ORDER BY created_at ASC, id ASC`,
      )
      .all() as unknown as PendingDecisionSummary[];
    const mapped = rows.map(mapPlainObject);
    if (filter?.department === undefined && filter?.repo === undefined) {
      return mapped;
    }
    return mapped.filter((d) => {
      if (d.scope === 'global') {
        return true;
      }
      if (d.scope === 'department') {
        return (
          filter.department === undefined ||
          d.scope_target === null ||
          d.scope_target === filter.department
        );
      }
      if (d.scope === 'repo') {
        return (
          filter.repo === undefined ||
          d.scope_target === null ||
          repoTargetsMatch(d.scope_target, filter.repo)
        );
      }
      return true;
    });
  }

  private findBlockingPendingDecisionsForCardSync(
    card: Pick<Card, 'repo' | 'department'>,
    overrideDept?: string | undefined,
  ): PendingDecisionSummary[] {
    const effectiveDept = card.department ?? overrideDept ?? null;
    const rows = this.db
      .prepare(
        `SELECT id, version, title, scope, scope_target, status, rule_kind, rule_key
         FROM decisions
         WHERE status IN ('proposed', 'conflict')
         ORDER BY created_at ASC, id ASC`,
      )
      .all() as unknown as PendingDecisionSummary[];

    return rows.map(mapPlainObject).filter((d) => {
      if (d.scope === 'global') {
        return true;
      }
      if (d.scope === 'repo') {
        return (
          d.scope_target === null ||
          (card.repo !== null && repoTargetsMatch(d.scope_target, card.repo))
        );
      }
      if (d.scope === 'department') {
        return (
          d.scope_target === null ||
          (effectiveDept !== null && d.scope_target === effectiveDept)
        );
      }
      return false;
    });
  }

  private assertDecisionGateForClaimSync(
    card: Card,
    overrideDept?: string | undefined,
  ): void {
    if (!this.isDecisionGateEnabledSync()) {
      return;
    }
    const pending = this.findBlockingPendingDecisionsForCardSync(card, overrideDept);
    if (pending.length > 0) {
      throw decisionApprovalRequiredError(
        `Cannot claim card '${card.id}' while ${pending.length} matching decision(s) await approval`,
        {
          card_id: card.id,
          pending_decision_ids: pending.map((d) => d.id),
          pending_decisions: pending,
        },
      );
    }
  }

  private listAllDependenciesSync(): CardDependency[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM card_dependencies ORDER BY created_at ASC, card_id ASC, depends_on_id ASC',
      )
      .all() as unknown as CardDependency[];
    return rows.map(mapPlainObject);
  }

  private assertAcyclicSync(cardId: string, dependsOnId: string): void {
    if (cardId === dependsOnId) {
      throw dagCycleError(`Card '${cardId}' cannot depend on itself`, {
        card_id: cardId,
        depends_on_id: dependsOnId,
      });
    }
    const deps = this.listAllDependenciesSync();
    if (this.deps.dag_engine) {
      this.deps.dag_engine.assertAcyclic(deps, cardId, dependsOnId);
      return;
    }

    // Fallback DFS: adding edge (cardId -> dependsOnId) creates a cycle iff cardId is reachable from dependsOnId.
    const adjacency = new Map<string, string[]>();
    for (const dep of deps) {
      const list = adjacency.get(dep.card_id);
      if (list) {
        list.push(dep.depends_on_id);
      } else {
        adjacency.set(dep.card_id, [dep.depends_on_id]);
      }
    }

    const visited = new Set<string>();
    const stack: string[] = [dependsOnId];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || visited.has(current)) {
        continue;
      }
      if (current === cardId) {
        throw dagCycleError(
          `Adding dependency '${cardId}' -> '${dependsOnId}' would introduce a DAG cycle`,
          { card_id: cardId, depends_on_id: dependsOnId },
        );
      }
      visited.add(current);
      const next = adjacency.get(current);
      if (next) {
        for (const depId of next) {
          if (!visited.has(depId)) {
            stack.push(depId);
          }
        }
      }
    }
  }

  private getBlockedBySync(cardId: string): string[] {
    const deps = this.listAllDependenciesSync();
    const cards = (
      this.db.prepare('SELECT id, "column" FROM cards').all() as Array<{
        id: string;
        column: CardColumn;
      }>
    ).map((r) => ({ id: r.id, column: r.column }));
    const cardsById = new Map<string, Pick<Card, 'id' | 'column'>>(
      cards.map((c) => [c.id, c]),
    );

    if (this.deps.dag_engine) {
      return this.deps.dag_engine.getUnresolvedDependencies(cardId, cardsById, deps);
    }

    const blocked: string[] = [];
    for (const dep of deps) {
      if (dep.card_id !== cardId) {
        continue;
      }
      const upstream = cardsById.get(dep.depends_on_id);
      if (!upstream || !isResolvedColumn(upstream.column)) {
        blocked.push(dep.depends_on_id);
      }
    }
    return blocked;
  }

  private getActiveLeaseRowSync(cardId: string): LeaseRow | null {
    const row = this.db
      .prepare("SELECT * FROM leases WHERE card_id = ? AND status = 'active'")
      .get(cardId) as LeaseRow | undefined;
    return row ?? null;
  }

  private getActiveLeaseSync(cardId: string): Lease | null {
    const row = this.getActiveLeaseRowSync(cardId);
    return row ? mapLeaseRow(row) : null;
  }

  private parseCommentFromEvent(row: EventRecord): CardComment {
    let payload: { body?: unknown; kind?: unknown } = {};
    try {
      payload = JSON.parse(row.payload_json) as { body?: unknown; kind?: unknown };
    } catch {
      payload = {};
    }
    const parsedKind = CommentKindSchema.safeParse(payload.kind);
    return {
      id: row.id,
      card_id: row.entity_id,
      author_type: row.actor_type,
      author_id: row.actor_id,
      body: typeof payload.body === 'string' && payload.body.length > 0 ? payload.body : '(empty)',
      kind: parsedKind.success ? parsedKind.data : 'note',
      event_seq: row.seq,
      created_at: row.created_at,
    };
  }

  private listCardCommentsSync(
    cardId: string,
    sinceSeq?: number,
    authorType?: ActorContext['actor_type'],
  ): CardComment[] {
    const clauses = [
      "entity_type = 'card'",
      'entity_id = ?',
      'event_type = ?',
    ];
    const params: SQLInputValue[] = [cardId, EVENT_TYPES.CARD_COMMENTED];
    if (sinceSeq !== undefined && sinceSeq > 0) {
      clauses.push('seq > ?');
      params.push(sinceSeq);
    }
    if (authorType !== undefined) {
      clauses.push('actor_type = ?');
      params.push(authorType);
    }
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`)
      .all(...params) as unknown as EventRecord[];
    return rows.map((row) => this.parseCommentFromEvent(mapPlainObject(row)));
  }

  private syncLeaseAckAndBuildInboxInTx(
    cardRow: CardRow,
    leaseRow: LeaseRow,
    ackCardVersion?: number,
    lastSeenSeq?: number,
  ): AgentInbox {
    let ackedCardVersion =
      leaseRow.acked_card_version ?? leaseRow.claimed_card_version ?? cardRow.version;
    if (ackCardVersion !== undefined && ackCardVersion <= cardRow.version) {
      ackedCardVersion = ackCardVersion;
      this.db
        .prepare('UPDATE leases SET acked_card_version = ? WHERE id = ?')
        .run(ackedCardVersion, leaseRow.id);
    }

    let nextAckedCommentSeq = leaseRow.acked_comment_seq;
    if (lastSeenSeq !== undefined) {
      nextAckedCommentSeq = Math.max(nextAckedCommentSeq, lastSeenSeq);
    }
    const ackedByVersion = ackCardVersion !== undefined && ackCardVersion === cardRow.version;
    const ackedBySeq =
      lastSeenSeq !== undefined &&
      cardRow.last_human_edit_seq > 0 &&
      lastSeenSeq >= cardRow.last_human_edit_seq;

    if (ackedByVersion && cardRow.last_human_edit_seq > 0) {
      nextAckedCommentSeq = Math.max(nextAckedCommentSeq, cardRow.last_human_edit_seq);
    }
    if (nextAckedCommentSeq > leaseRow.acked_comment_seq) {
      this.db
        .prepare('UPDATE leases SET acked_comment_seq = ? WHERE id = ?')
        .run(nextAckedCommentSeq, leaseRow.id);
    }
    if ((ackedByVersion || ackedBySeq) && cardRow.needs_agent_sync === 1) {
      const nextAgentSyncSeq = Math.max(cardRow.last_agent_sync_seq, nextAckedCommentSeq);
      this.db
        .prepare('UPDATE cards SET needs_agent_sync = 0, last_agent_sync_seq = ? WHERE id = ?')
        .run(nextAgentSyncSeq, cardRow.id);
    }

    const leaseStartSeq = leaseRow.claim_seq ?? 0;
    const sinceSeq = Math.max(leaseStartSeq, nextAckedCommentSeq);
    const unreadHumanComments = this.listCardCommentsSync(cardRow.id, sinceSeq, 'user');

    const cardEditedSinceClaim =
      leaseRow.claimed_card_version !== null &&
      cardRow.last_human_edit_version > ackedCardVersion;

    const storedReviewDecision = extractReviewDecisionFromMetadata(cardRow.metadata_json);
    const reviewDecision =
      storedReviewDecision !== null && storedReviewDecision.event_seq > sinceSeq
        ? storedReviewDecision
        : undefined;

    const latestCommentSeq =
      unreadHumanComments.length > 0
        ? unreadHumanComments[unreadHumanComments.length - 1]!.event_seq
        : 0;
    const latestHumanEditSeq = cardEditedSinceClaim ? cardRow.last_human_edit_seq : 0;
    const reviewDecisionSeq = reviewDecision !== undefined ? reviewDecision.event_seq : 0;

    return {
      card_version: cardRow.version,
      card_edited_since_claim: cardEditedSinceClaim,
      ...(cardEditedSinceClaim
        ? {
            updated_title: cardRow.title,
            updated_description: cardRow.description,
          }
        : {}),
      unread_human_comments: unreadHumanComments,
      ...(reviewDecision !== undefined ? { review_decision: reviewDecision } : {}),
      latest_feedback_seq: Math.max(latestCommentSeq, latestHumanEditSeq, reviewDecisionSeq),
    };
  }

  private emitSystemProgressInTx(params: {
    card_id: string;
    actor: ActorContext;
    summary: string;
    lease_token: number | null;
    created_at: string;
  }): EventRecord {
    return this.appendEventInTx({
      event_type: EVENT_TYPES.CARD_PROGRESS,
      entity_type: 'card',
      entity_id: params.card_id,
      actor: params.actor,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: JSON.stringify({
        source: 'system',
        summary: params.summary,
        lease_token: params.lease_token,
      }),
      created_at: params.created_at,
    });
  }

  private computeProgressHintInTx(
    cardId: string,
    lease: Pick<LeaseRow, 'claim_seq' | 'lease_token' | 'created_at'>,
    nowIso: string,
  ): ProgressHint {
    const minSeq = lease.claim_seq ?? 0;
    const rows = this.db
      .prepare(
        `SELECT payload_json, created_at
         FROM events
         WHERE entity_type = 'card'
           AND entity_id = ?
           AND event_type = ?
           AND seq >= ?
         ORDER BY seq DESC`,
      )
      .all(cardId, EVENT_TYPES.CARD_PROGRESS, minSeq) as Array<{
      payload_json: string;
      created_at: string;
    }>;

    const leaseCreatedMs = Date.parse(lease.created_at);
    let lastProgressAt: string | null = null;
    for (const row of rows) {
      let payload: { source?: unknown; lease_token?: unknown } = {};
      try {
        payload = JSON.parse(row.payload_json) as {
          source?: unknown;
          lease_token?: unknown;
        };
      } catch {
        continue;
      }
      if (payload.source === 'system') {
        continue;
      }
      if (
        typeof payload.lease_token === 'number' &&
        payload.lease_token !== lease.lease_token
      ) {
        continue;
      }
      const eventMs = Date.parse(row.created_at);
      if (!Number.isFinite(eventMs) || eventMs < leaseCreatedMs) {
        continue;
      }
      lastProgressAt = row.created_at;
      break;
    }

    const refMs =
      lastProgressAt !== null ? Date.parse(lastProgressAt) : leaseCreatedMs;
    const nowMs = Date.parse(nowIso);
    const secondsSinceProgress =
      Number.isFinite(nowMs) && Number.isFinite(refMs)
        ? Math.max(0, Math.floor((nowMs - refMs) / 1000))
        : 0;

    if (secondsSinceProgress > RECOMMENDED_PROGRESS_INTERVAL_SECONDS) {
      const minutes = Math.max(1, Math.floor(secondsSinceProgress / 60));
      return {
        last_progress_at: lastProgressAt,
        seconds_since_progress: secondsSinceProgress,
        recommended_interval_seconds: RECOMMENDED_PROGRESS_INTERVAL_SECONDS,
        message: `No progress note in ${minutes} min — call post_progress with a short summary and percent_complete.`,
      };
    }

    return {
      last_progress_at: lastProgressAt,
      seconds_since_progress: secondsSinceProgress,
      recommended_interval_seconds: RECOMMENDED_PROGRESS_INTERVAL_SECONDS,
    };
  }

  private assertCardAckedForSubmitSync(
    cardRow: CardRow,
    leaseRow: LeaseRow,
    ackCardVersion?: number,
    lastSeenSeq?: number,
  ): void {
    const claimedVersion = leaseRow.claimed_card_version ?? cardRow.version;
    const ackedVersion = leaseRow.acked_card_version ?? claimedVersion;
    const humanEditedAfterClaim = cardRow.last_human_edit_version > claimedVersion;
    if (!humanEditedAfterClaim) {
      return;
    }

    const humanEditedSinceAck = cardRow.last_human_edit_version > ackedVersion;
    const explicitWrongAck =
      ackCardVersion !== undefined && ackCardVersion !== cardRow.version;
    const ackedNow = ackCardVersion === cardRow.version;

    if (explicitWrongAck || (humanEditedSinceAck && !ackedNow)) {
      const leaseStartSeq = leaseRow.claim_seq ?? 0;
      const sinceSeq = Math.max(leaseStartSeq, lastSeenSeq ?? 0);
      const unreadHumanComments = this.listCardCommentsSync(
        cardRow.id,
        sinceSeq,
        'user',
      );
      throw versionConflictError(
        'Card was updated by operator; acknowledge latest card version and human comments before submitting',
        {
          reason: 'CARD_UPDATED_ACK_REQUIRED',
          card_id: cardRow.id,
          card_version: cardRow.version,
          unread_human_comments: unreadHumanComments,
        },
      );
    }
  }

  private recordSubmitAckInTx(
    cardRow: CardRow,
    leaseRow: LeaseRow,
    ackCardVersion?: number,
    lastSeenSeq?: number,
  ): void {
    let nextAckedCommentSeq = leaseRow.acked_comment_seq;
    if (lastSeenSeq !== undefined) {
      nextAckedCommentSeq = Math.max(nextAckedCommentSeq, lastSeenSeq);
    }
    const ackedByVersion = ackCardVersion !== undefined && ackCardVersion === cardRow.version;
    if (ackedByVersion) {
      this.db
        .prepare('UPDATE leases SET acked_card_version = ? WHERE id = ?')
        .run(ackCardVersion, leaseRow.id);
      if (cardRow.last_human_edit_seq > 0) {
        nextAckedCommentSeq = Math.max(nextAckedCommentSeq, cardRow.last_human_edit_seq);
      }
    }
    if (nextAckedCommentSeq > leaseRow.acked_comment_seq) {
      this.db
        .prepare('UPDATE leases SET acked_comment_seq = ? WHERE id = ?')
        .run(nextAckedCommentSeq, leaseRow.id);
    }
  }

  private computePendingFeedbackCardsSync(filter?: {
    department?: string | undefined;
    repo?: string | undefined;
    target_release?: string | undefined;
  }): PendingFeedbackCard[] {
    const clauses = [`"column" IN ('ready', 'in_progress', 'review')`];
    const params: SQLInputValue[] = [];
    if (filter?.department !== undefined) {
      clauses.push('department = ?');
      params.push(filter.department);
    }
    if (filter?.repo !== undefined) {
      clauses.push('repo = ?');
      params.push(filter.repo);
    }
    if (filter?.target_release !== undefined) {
      clauses.push('target_release = ?');
      params.push(filter.target_release);
    }

    const cardRows = this.db
      .prepare(
        `SELECT * FROM cards WHERE ${clauses.join(' AND ')} ORDER BY rank ASC, created_at ASC, id ASC`,
      )
      .all(...params) as unknown as CardRow[];

    const activeLeaseRows = this.db
      .prepare("SELECT * FROM leases WHERE status = 'active'")
      .all() as unknown as LeaseRow[];
    const activeLeaseByCard = new Map<string, LeaseRow>(
      activeLeaseRows.map((l) => [l.card_id, l]),
    );

    const results: Array<{
      item: PendingFeedbackCard;
      priority: Priority;
      rank: string;
    }> = [];

    for (const cardRow of cardRows) {
      const leaseRow = activeLeaseByCard.get(cardRow.id);
      const sinceSeq =
        (cardRow.column === 'in_progress' || cardRow.column === 'review') && leaseRow
          ? Math.max(leaseRow.claim_seq ?? 0, leaseRow.acked_comment_seq)
          : cardRow.last_agent_sync_seq;

      const unreadComments = this.listCardCommentsSync(cardRow.id, sinceSeq, 'user');
      const needsAgentSync = cardRow.needs_agent_sync === 1;
      if (!needsAgentSync && unreadComments.length === 0) {
        continue;
      }

      const lastComment =
        unreadComments.length > 0
          ? unreadComments[unreadComments.length - 1]!.body
          : null;
      const reviewDecision = extractReviewDecisionFromMetadata(cardRow.metadata_json);
      const includeReviewVerdict =
        reviewDecision !== null && (needsAgentSync || cardRow.column === 'review');

      results.push({
        item: {
          card_id: cardRow.id,
          title: cardRow.title,
          column: cardRow.column,
          version: cardRow.version,
          unread_comment_count: unreadComments.length,
          last_human_comment: lastComment,
          needs_agent_sync: needsAgentSync,
          ...(includeReviewVerdict ? { review_verdict: reviewDecision.verdict } : {}),
        },
        priority: cardRow.priority,
        rank: cardRow.rank,
      });
    }

    results.sort((a, b) => {
      if (a.item.needs_agent_sync !== b.item.needs_agent_sync) {
        return a.item.needs_agent_sync ? -1 : 1;
      }
      if (a.item.unread_comment_count !== b.item.unread_comment_count) {
        return b.item.unread_comment_count - a.item.unread_comment_count;
      }
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) {
        return pDiff;
      }
      return a.rank.localeCompare(b.rank);
    });

    return results.map((r) => r.item);
  }

  private validateActiveLeaseRowTokenSync(
    cardId: string,
    leaseToken: number,
    agentId: string,
    nowIso: string,
  ): LeaseRow {
    const activeLease = this.getActiveLeaseRowSync(cardId);
    if (!activeLease) {
      const newerLease = this.db
        .prepare('SELECT 1 AS present FROM leases WHERE card_id = ? AND lease_token > ? LIMIT 1')
        .get(cardId, leaseToken) as { present?: number } | undefined;
      if (newerLease?.present === 1) {
        throw leaseSupersededError(
          `Lease token ${leaseToken} for card '${cardId}' has been superseded`,
          { card_id: cardId, lease_token: leaseToken },
        );
      }
      throw leaseExpiredError(
        `No active lease found for card '${cardId}' (token ${leaseToken})`,
        { card_id: cardId, lease_token: leaseToken },
      );
    }

    if (activeLease.lease_token !== leaseToken) {
      throw leaseSupersededError(
        `Lease token ${leaseToken} for card '${cardId}' superseded by token ${activeLease.lease_token}`,
        {
          card_id: cardId,
          provided_token: leaseToken,
          active_token: activeLease.lease_token,
        },
      );
    }

    if (activeLease.agent_id !== agentId) {
      throw policyDeniedError(
        `Lease token ${leaseToken} for card '${cardId}' belongs to agent '${activeLease.agent_id}'`,
        {
          card_id: cardId,
          lease_token: leaseToken,
          lease_agent_id: activeLease.agent_id,
          caller_agent_id: agentId,
        },
      );
    }

    if (activeLease.lease_expires_at <= nowIso) {
      throw leaseExpiredError(
        `Lease token ${leaseToken} for card '${cardId}' expired at ${activeLease.lease_expires_at}`,
        {
          card_id: cardId,
          lease_token: leaseToken,
          lease_expires_at: activeLease.lease_expires_at,
        },
      );
    }

    return activeLease;
  }

  private validateActiveLeaseTokenSync(
    cardId: string,
    leaseToken: number,
    agentId: string,
    nowIso: string,
  ): Lease {
    return mapLeaseRow(
      this.validateActiveLeaseRowTokenSync(cardId, leaseToken, agentId, nowIso),
    );
  }

  private ensureArtifactExistsSync(artifactId: string): void {
    const found = this.db
      .prepare('SELECT 1 AS present FROM artifacts WHERE id = ?')
      .get(artifactId) as { present?: number } | undefined;
    if (found?.present !== 1) {
      throw notFoundError(`Artifact not found: ${artifactId}`, {
        artifact_id: artifactId,
      });
    }
  }

  private getDepartmentSync(id: string): Department | null {
    const row = this.db
      .prepare('SELECT * FROM departments WHERE id = ?')
      .get(id) as Department | undefined;
    return row ? mapPlainObject(row) : null;
  }

  private listActiveDecisionsSync(): Decision[] {
    const rows = this.db
      .prepare("SELECT * FROM decisions WHERE status = 'active' ORDER BY created_at ASC, id ASC")
      .all() as unknown as Decision[];
    return rows.map(mapPlainObject);
  }

  private countActiveLeasesForAgentSync(agentId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM leases WHERE agent_id = ? AND status = 'active'")
      .get(agentId) as { count: number };
    return row.count;
  }

  private countActiveLeasesForDepartmentSync(departmentId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM leases l
         JOIN cards c ON c.id = l.card_id
         WHERE l.status = 'active' AND c.department = ?`,
      )
      .get(departmentId) as { count: number };
    return row.count;
  }

  private countActiveWorkersByDepartmentSync(): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT c.department AS department_id, COUNT(DISTINCT c.id) AS active_count
         FROM cards c
         LEFT JOIN leases l ON l.card_id = c.id AND l.status = 'active'
         WHERE c.department IS NOT NULL
           AND (l.id IS NOT NULL OR c."column" = 'in_progress')
         GROUP BY c.department`,
      )
      .all() as Array<{ department_id: string; active_count: number }>;
    return new Map(rows.map((row) => [row.department_id, row.active_count]));
  }

  // Track display_name provenance in avatar_config_json.display_name_source ('agent' | 'operator').
  // Agent-supplied names persist only when unclaimed by an operator (source !== 'operator',
  // and existing display_name is either agent-sourced or still the raw agent_id default).
  private upsertAgentActivitySync(
    actor: ActorContext,
    options: {
      status?: AgentStatus | undefined;
      current_card_id?: string | null | undefined;
      department_id?: string | null | undefined;
      latest_artifact_id?: string | null | undefined;
      display_name?: string | undefined;
      nowIso: string;
    },
  ): void {
    if (actor.actor_type !== 'agent') {
      return;
    }

    const suppliedDisplayName = validateAgentDisplayNameSync(
      options.display_name ?? actor.display_name,
      actor.actor_id,
    );

    const existing = this.db
      .prepare('SELECT * FROM agents WHERE id = ?')
      .get(actor.actor_id) as AgentRow | undefined;

    const resolvedRole: AgentRole =
      actor.role ?? existing?.role ?? inferAgentRole(actor.actor_id);
    const resolvedHarness: string | null =
      actor.harness ?? existing?.harness ?? null;

    const hasActiveLease = this.countActiveLeasesForAgentSync(actor.actor_id) > 0;
    const fallbackStatus: AgentStatus =
      existing?.status && existing.status !== 'offline' ? existing.status : 'idle';
    const resolvedStatus: AgentStatus =
      options.status ??
      (hasActiveLease || resolvedRole === 'pm' ? 'working' : fallbackStatus);

    const resolvedCurrentCardId: string | null =
      options.current_card_id !== undefined
        ? options.current_card_id
        : (existing?.current_card_id ?? null);

    if (existing) {
      const avatarConfig = parseAvatarConfigObject(existing.avatar_config_json);
      const nameSource = avatarConfig.display_name_source;
      const isOperatorOwned =
        nameSource === 'operator' ||
        (nameSource !== 'agent' && existing.display_name !== existing.id);
      const shouldUpdateDisplayName =
        suppliedDisplayName !== undefined && !isOperatorOwned;
      const nextDisplayName = shouldUpdateDisplayName
        ? suppliedDisplayName
        : existing.display_name;
      const nextAvatarConfigJson = shouldUpdateDisplayName
        ? JSON.stringify({ ...avatarConfig, display_name_source: 'agent' })
        : existing.avatar_config_json;

      this.db
        .prepare(
          `UPDATE agents
           SET display_name = ?,
               avatar_config_json = ?,
               status = ?,
               current_card_id = ?,
               department_id = COALESCE(department_id, ?),
               latest_artifact_id = COALESCE(?, latest_artifact_id),
               role = ?,
               harness = ?,
               last_seen_at = ?
           WHERE id = ?`,
        )
        .run(
          nextDisplayName,
          nextAvatarConfigJson,
          resolvedStatus,
          resolvedCurrentCardId,
          options.department_id ?? null,
          options.latest_artifact_id ?? null,
          resolvedRole,
          resolvedHarness,
          options.nowIso,
          actor.actor_id,
        );
    } else {
      const initialDisplayName = suppliedDisplayName ?? actor.actor_id;
      const initialAvatarConfigJson =
        suppliedDisplayName !== undefined
          ? JSON.stringify({ display_name_source: 'agent' })
          : '{}';

      this.db
        .prepare(
          `INSERT INTO agents (
             id, display_name, department_id, seat_id, avatar_seed,
             avatar_config_json, status, current_card_id, latest_artifact_id,
             role, harness, last_seen_at
           ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actor.actor_id,
          initialDisplayName,
          options.department_id ?? null,
          actor.actor_id,
          initialAvatarConfigJson,
          resolvedStatus,
          resolvedCurrentCardId,
          options.latest_artifact_id ?? null,
          resolvedRole,
          resolvedHarness,
          options.nowIso,
        );
    }
  }

  private releaseAgentFromCardInTx(
    agentId: string,
    cardId: string,
    nowIso: string,
    nextStatus: AgentStatus = 'idle',
    actor?: ActorContext,
  ): void {
    const existing = this.db
      .prepare('SELECT * FROM agents WHERE id = ?')
      .get(agentId) as AgentRow | undefined;
    if (!existing) {
      return;
    }

    const resolvedRole: AgentRole =
      actor?.role ?? existing.role ?? inferAgentRole(agentId);
    const resolvedHarness: string | null =
      actor?.harness ?? existing.harness ?? null;

    if (existing.current_card_id === cardId || existing.current_card_id === null) {
      this.db
        .prepare(
          `UPDATE agents
           SET status = ?,
               current_card_id = NULL,
               role = ?,
               harness = ?,
               last_seen_at = ?
           WHERE id = ?`,
        )
        .run(nextStatus, resolvedRole, resolvedHarness, nowIso, agentId);
    } else {
      this.db
        .prepare(
          `UPDATE agents
           SET role = ?,
               harness = ?,
               last_seen_at = ?
           WHERE id = ?`,
        )
        .run(resolvedRole, resolvedHarness, nowIso, agentId);
    }
  }

  private releaseCardAgentsInTx(
    cardId: string,
    primaryAgentId: string | null | undefined,
    nowIso: string,
    nextStatus: AgentStatus = 'idle',
  ): void {
    if (primaryAgentId) {
      this.releaseAgentFromCardInTx(primaryAgentId, cardId, nowIso, nextStatus);
    }
    const cardAgentRows = this.db
      .prepare('SELECT id FROM agents WHERE current_card_id = ?')
      .all(cardId) as Array<{ id: string }>;
    for (const row of cardAgentRows) {
      if (row.id !== primaryAgentId) {
        this.releaseAgentFromCardInTx(row.id, cardId, nowIso, nextStatus);
      }
    }
  }

  private computeReadySync(options?: ComputeReadyOptions): Card[] {
    const allCards = this.enrichCardsSync(
      (
        this.db
          .prepare('SELECT * FROM cards ORDER BY rank ASC, created_at ASC, id ASC')
          .all() as unknown as CardRow[]
      ).map(mapCardRow),
    );
    const allDeps = this.listAllDependenciesSync();
    const activeLeaseRows = this.db
      .prepare("SELECT card_id FROM leases WHERE status = 'active'")
      .all() as Array<{ card_id: string }>;
    const activeLeaseCardIds = new Set(activeLeaseRows.map((r) => r.card_id));

    if (this.deps.dag_engine) {
      return this.deps.dag_engine.computeReady(allCards, allDeps, activeLeaseCardIds, options);
    }

    const eligibleColumns = new Set<CardColumn>(options?.eligible_columns ?? ['ready']);
    const cardsById = new Map<string, Card>(allCards.map((c) => [c.id, c]));
    const depsByCard = new Map<string, string[]>();
    for (const dep of allDeps) {
      const list = depsByCard.get(dep.card_id);
      if (list) {
        list.push(dep.depends_on_id);
      } else {
        depsByCard.set(dep.card_id, [dep.depends_on_id]);
      }
    }

    const readyCards = allCards.filter((card) => {
      if (!eligibleColumns.has(card.column)) {
        return false;
      }
      if (activeLeaseCardIds.has(card.id)) {
        return false;
      }
      if (options?.department !== undefined && card.department !== options.department) {
        return false;
      }
      if (options?.repo !== undefined && card.repo !== options.repo) {
        return false;
      }
      if (
        options?.target_release !== undefined &&
        card.target_release !== options.target_release
      ) {
        return false;
      }
      if (options?.priority !== undefined && card.priority !== options.priority) {
        return false;
      }
      if (options?.exclude_yolo_stop_before && card.yolo_mode === 'yolo_before') {
        return false;
      }
      const deps = depsByCard.get(card.id) ?? [];
      for (const depId of deps) {
        const upstream = cardsById.get(depId);
        if (!upstream || !isResolvedColumn(upstream.column)) {
          return false;
        }
      }
      return true;
    });

    readyCards.sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) {
        return pDiff;
      }
      if (a.rank < b.rank) {
        return -1;
      }
      if (a.rank > b.rank) {
        return 1;
      }
      return a.created_at.localeCompare(b.created_at);
    });

    return readyCards;
  }

  private async evaluatePolicyIfConfigured(
    action: AdmissionAction,
    actor: ActorContext,
    card: Card,
    extra?: {
      department?: Department | null | undefined;
      department_active_count?: number | undefined;
      agent_active_count?: number | undefined;
      receipt?: ReceiptSubmission | undefined;
      verification?: ReceiptVerificationResult | undefined;
    },
  ): Promise<void> {
    if (!this.deps.policy_evaluator) {
      return;
    }
    const ctx: AdmissionContext = {
      action,
      actor,
      card,
      active_decisions: this.listActiveDecisionsSync(),
      ...(extra?.department !== undefined ? { department: extra.department } : {}),
      ...(extra?.department_active_count !== undefined
        ? { department_active_count: extra.department_active_count }
        : {}),
      ...(extra?.agent_active_count !== undefined
        ? { agent_active_count: extra.agent_active_count }
        : {}),
      ...(extra?.receipt !== undefined ? { receipt: extra.receipt } : {}),
      ...(extra?.verification !== undefined ? { verification: extra.verification } : {}),
    };
    const decision = await this.deps.policy_evaluator.evaluate(ctx);
    if (!decision.allowed) {
      throw createBatesError(
        decision.code ?? 'POLICY_DENIED',
        decision.reason ?? `Policy denied action '${action}' on card '${card.id}'`,
        { details: { violated_decision_ids: decision.violated_decision_ids } },
      );
    }
  }

  // ==========================================================================
  // Board & Snapshot
  // ==========================================================================

  async getBoardMeta(): Promise<BoardMeta | null> {
    const row = this.db
      .prepare('SELECT * FROM board_meta ORDER BY created_at ASC LIMIT 1')
      .get() as BoardMeta | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async upsertBoardMeta(
    input: UpsertBoardMetaInput,
    actor: ActorContext,
  ): Promise<BoardMeta> {
    return this.runInWriteTx(() => {
      const nowIso = this.nowIso();
      const existing = input.id
        ? (this.db
            .prepare('SELECT * FROM board_meta WHERE id = ?')
            .get(input.id) as BoardMeta | undefined)
        : (this.db
            .prepare('SELECT * FROM board_meta ORDER BY created_at ASC LIMIT 1')
            .get() as BoardMeta | undefined);

      const id = input.id ?? existing?.id ?? 'default';
      const description = input.description ?? existing?.description ?? '';
      const configJson = input.config_json ?? existing?.config_json ?? '{}';
      const createdAt = existing?.created_at ?? nowIso;

      const updated = this.db
        .prepare(
          `INSERT INTO board_meta (id, name, description, config_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             config_json = excluded.config_json,
             updated_at = excluded.updated_at
           RETURNING *`,
        )
        .get(id, input.name, description, configJson, createdAt, nowIso) as unknown as BoardMeta;

      const result = mapPlainObject(updated);
      this.appendEventInTx({
        event_type: EVENT_TYPES.BOARD_UPDATED,
        entity_type: 'board',
        entity_id: result.id,
        actor,
        before_json: existing ? JSON.stringify(mapPlainObject(existing)) : null,
        after_json: JSON.stringify(result),
        payload_json: JSON.stringify({ name: result.name }),
        created_at: nowIso,
      });

      return result;
    });
  }

  async getBoardSnapshot(query: BoardSnapshotInput = {}): Promise<BoardSnapshotOutput> {
    this.sweepExpiredLeasesIfNeededSync();
    this.sweepIdleAgentsIfNeededSync();
    const scopedCards = await this.listCards({
      department: query.department,
      repo: query.repo,
      target_release: query.target_release,
    });

    const counts = emptyColumnCounts();
    for (const card of scopedCards) {
      counts[card.column] += 1;
    }

    const allowedColumns = query.columns
      ? new Set<CardColumn>(query.columns)
      : null;

    const filteredCards = scopedCards.filter((card) => {
      if (allowedColumns) {
        return allowedColumns.has(card.column);
      }
      if (!query.include_done && (card.column === 'done' || card.column === 'archived')) {
        return false;
      }
      return true;
    });

    const activeLeases = this.db
      .prepare("SELECT card_id, agent_id FROM leases WHERE status = 'active'")
      .all() as Array<{ card_id: string; agent_id: string }>;
    const activeLeaseAgentByCard = new Map<string, string>(
      activeLeases.map((l) => [l.card_id, l.agent_id]),
    );

    const limit = query.limit ?? filteredCards.length;
    let truncated = filteredCards.length > limit;
    const selectedCards = filteredCards.slice(0, limit);

    const syncRows = this.db
      .prepare('SELECT id FROM cards WHERE needs_agent_sync = 1')
      .all() as Array<{ id: string }>;
    const needsSyncCardIds = new Set<string>(syncRows.map((r) => r.id));

    const yoloSolution = this.solveYoloSubgraphSync();
    const cardSummaries: BoardSnapshotCardSummary[] = selectedCards.map((card) => {
      const reviewDecision = extractReviewDecisionFromMetadata(card.metadata_json);
      const showVerdict =
        reviewDecision !== null &&
        (card.column === 'review' ||
          ((card.column === 'in_progress' || card.column === 'ready') &&
            needsSyncCardIds.has(card.id) &&
            reviewDecision.verdict === 'denied'));
      const blockedBy = this.getBlockedBySync(card.id);
      const yoloNode = yoloSolution.nodes.get(card.id);
      return {
        id: card.id,
        title: card.title,
        column: card.column,
        priority: card.priority,
        rank: card.rank,
        department: card.department,
        repo: card.repo,
        target_release: card.target_release,
        semver_bump: card.semver_bump,
        version: card.version,
        ...(card.requires_approval ? { requires_approval: true } : {}),
        blocked_by: blockedBy,
        active_lease_agent_id: activeLeaseAgentByCard.get(card.id) ?? null,
        ...(showVerdict ? { review_verdict: reviewDecision.verdict } : {}),
        group_id: card.group_id ?? null,
        display_id: card.display_id ?? null,
        waiting_for_human: card.waiting_for_human ?? false,
        started_by: card.started_by ?? null,
        manual_order: card.manual_order ?? 0,
        yolo_mode: card.yolo_mode ?? 'off',
        yolo_role: yoloNode?.role ?? card.yolo_role ?? 'none',
        yolo_chain_target_ids:
          yoloNode?.chain_target_ids ?? card.yolo_chain_target_ids ?? [],
        derived_blocked: computeDerivedBlocked(card.column, blockedBy),
      };
    });

    const readyCount = this.computeReadySync({
      department: query.department,
      repo: query.repo,
      target_release: query.target_release,
    }).length;

    const agentRows = (
      query.department !== undefined
        ? (this.db
            .prepare(
              "SELECT id, display_name, department_id, status, current_card_id, role, harness FROM agents WHERE department_id = ? AND status <> 'offline' ORDER BY last_seen_at DESC, id ASC",
            )
            .all(query.department) as unknown as BoardSnapshotAgentRow[])
        : (this.db
            .prepare(
              "SELECT id, display_name, department_id, status, current_card_id, role, harness FROM agents WHERE status <> 'offline' ORDER BY last_seen_at DESC, id ASC",
            )
            .all() as unknown as BoardSnapshotAgentRow[])
    ).map(rowToBoardSnapshotAgentSummary);

    const latestEventSeq = await this.getLatestEventSeq();
    const pendingFeedbackCards = this.computePendingFeedbackCardsSync({
      department: query.department,
      repo: query.repo,
      target_release: query.target_release,
    });
    const pendingDecisions = this.listPendingDecisionsSync({
      department: query.department,
      repo: query.repo,
    });
    const groups = (
      this.db
        .prepare('SELECT id, name, prefix FROM groups ORDER BY position ASC, id ASC')
        .all() as Array<{ id: string; name: string; prefix: string }>
    ).map((g) => ({
      id: g.id,
      name: g.name,
      prefix: g.prefix,
    }));

    const output: BoardSnapshotOutput = {
      counts,
      groups,
      cards: cardSummaries,
      ready_count: readyCount,
      active_agents: agentRows,
      latest_event_seq: latestEventSeq,
      truncated,
      ...(pendingFeedbackCards.length > 0
        ? { pending_feedback_cards: pendingFeedbackCards }
        : {}),
      ...(pendingDecisions.length > 0
        ? { pending_decisions: pendingDecisions }
        : {}),
    };

    if (query.max_tokens !== undefined) {
      while (output.cards.length > 0 && estimateTokens(output) > query.max_tokens) {
        output.cards.pop();
        output.truncated = true;
      }
    }

    return output;
  }

  // ==========================================================================
  // Cards, Dependencies & DAG Frontier
  // ==========================================================================

  private resolveGroupRowSync(idOrPrefix: string): GroupRow | null {
    const byId = this.db
      .prepare('SELECT * FROM groups WHERE id = ?')
      .get(idOrPrefix) as GroupRow | undefined;
    if (byId) {
      return byId;
    }
    const byPrefix = this.db
      .prepare('SELECT * FROM groups WHERE UPPER(prefix) = UPPER(?)')
      .get(idOrPrefix) as GroupRow | undefined;
    return byPrefix ?? null;
  }

  private allocateGroupDisplayIdInTx(
    groupRef: string,
    nowIso: string,
    explicitSeq?: number,
    explicitDisplayId?: string,
  ): { group_id: string; display_seq: number; display_id: string } {
    const groupRow = this.resolveGroupRowSync(groupRef);
    if (!groupRow) {
      throw notFoundError(`Group not found: ${groupRef}`, { group: groupRef });
    }
    if (explicitSeq !== undefined) {
      if (!Number.isInteger(explicitSeq) || explicitSeq < 1) {
        throw validationError('display_seq must be an integer >= 1', {
          display_seq: explicitSeq,
        });
      }
      if (explicitSeq >= groupRow.next_seq) {
        this.db
          .prepare('UPDATE groups SET next_seq = ?, updated_at = ? WHERE id = ?')
          .run(explicitSeq + 1, nowIso, groupRow.id);
      }
      return {
        group_id: groupRow.id,
        display_seq: explicitSeq,
        display_id: explicitDisplayId ?? formatDisplayId(groupRow.prefix, explicitSeq),
      };
    }

    const allocated = this.db
      .prepare(
        `UPDATE groups
         SET next_seq = next_seq + 1,
             updated_at = ?
         WHERE id = ?
         RETURNING (next_seq - 1) AS allocated_seq, prefix`,
      )
      .get(nowIso, groupRow.id) as { allocated_seq: number; prefix: string } | undefined;

    if (!allocated) {
      throw notFoundError(`Group not found: ${groupRef}`, { group: groupRef });
    }

    return {
      group_id: groupRow.id,
      display_seq: allocated.allocated_seq,
      display_id:
        explicitDisplayId ?? formatDisplayId(allocated.prefix, allocated.allocated_seq),
    };
  }

  private createGroupInTx(
    input: CreateGroupInput,
    actor: ActorContext,
    nowIso: string,
  ): { group: Group; event: EventRecord } {
    const trimmedName = input.name.trim();
    if (trimmedName.length === 0) {
      throw validationError('Group name must be non-empty');
    }
    const parsedPrefix = GroupPrefixSchema.safeParse(input.prefix);
    if (!parsedPrefix.success) {
      throw validationError(
        parsedPrefix.error.issues[0]?.message ?? 'Invalid group prefix',
        { prefix: input.prefix },
      );
    }
    const prefix = parsedPrefix.data;
    const existingByPrefix = this.db
      .prepare('SELECT id FROM groups WHERE UPPER(prefix) = UPPER(?)')
      .get(prefix) as { id: string } | undefined;
    if (existingByPrefix) {
      throw validationError(`Group prefix '${prefix}' already exists`, {
        prefix,
        existing_group_id: existingByPrefix.id,
      });
    }

    let position = input.position;
    if (position === undefined) {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM groups')
        .get() as { max_pos: number };
      position = maxRow.max_pos + 1;
    } else if (!Number.isInteger(position) || position < 0) {
      throw validationError('Group position must be an integer >= 0', { position });
    }

    const nextSeq = input.next_seq ?? 1;
    if (!Number.isInteger(nextSeq) || nextSeq < 1) {
      throw validationError('Group next_seq must be an integer >= 1', { next_seq: nextSeq });
    }

    const id = input.id ?? createId('grp');
    const row = this.db
      .prepare(
        `INSERT INTO groups (id, name, prefix, color, position, next_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .get(
        id,
        trimmedName,
        prefix,
        input.color ?? null,
        position,
        nextSeq,
        nowIso,
        nowIso,
      ) as unknown as GroupRow;

    const group = mapGroupRow(row);
    const event = this.appendEventInTx({
      event_type: EVENT_TYPES.GROUP_CREATED,
      entity_type: 'group',
      entity_id: group.id,
      actor,
      idempotency_key: input.idempotency_key ?? null,
      before_json: null,
      after_json: JSON.stringify(group),
      payload_json: JSON.stringify({ group }),
      created_at: nowIso,
    });

    return { group, event };
  }

  private createCardInTx(
    input: CreateCardInput,
    actor: ActorContext,
    nowIso: string,
    idempotencyKey?: string,
  ): CreateCardResult {
    const id = input.id ?? createId('card');
    const column: CardColumn =
      input.column ?? (input.state ? kanvasStateToColumn(input.state) : 'backlog');
    const priority = input.priority ?? 'P1';
    const lastRankRow = this.db
      .prepare('SELECT rank FROM cards ORDER BY rank DESC LIMIT 1')
      .get() as { rank?: string } | undefined;
    const rank = input.rank ?? nextLexRank(lastRankRow?.rank ?? null);
    const tags = input.tags ?? [];
    if (column === 'done' && input.requires_approval) {
      throw policyDeniedError('A card requiring human approval cannot start in Done');
    }
    const yoloMode: YoloMode = input.yolo_mode ?? 'off';
    const parsedYolo = YoloModeSchema.safeParse(yoloMode);
    if (!parsedYolo.success) {
      throw validationError(`Invalid yolo_mode: ${String(yoloMode)}`, {
        yolo_mode: yoloMode,
      });
    }
    if (actor.actor_type !== 'user' && column !== 'backlog' && yoloMode !== 'off') {
      throw policyDeniedError('Only a human user can enable yolo_mode on active cards', {
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        yolo_mode: yoloMode,
      });
    }
    const manualOrder = input.manual_order ?? 0;
    if (!Number.isInteger(manualOrder)) {
      throw validationError('manual_order must be an integer', {
        manual_order: manualOrder,
      });
    }

    const groupRef = input.group_id ?? input.group ?? null;
    let resolvedGroupId: string | null = null;
    let resolvedDisplaySeq: number | null = input.display_seq ?? null;
    let resolvedDisplayId: string | null = input.display_id ?? null;

    if (groupRef !== null && groupRef !== undefined) {
      const alloc = this.allocateGroupDisplayIdInTx(
        groupRef,
        nowIso,
        input.display_seq,
        input.display_id,
      );
      resolvedGroupId = alloc.group_id;
      resolvedDisplaySeq = alloc.display_seq;
      resolvedDisplayId = alloc.display_id;
    }

    const metadataJson = cardMetadata(input);
    const initialStartedAt = column === 'in_progress' ? nowIso : null;
    const initialCompletedAt = column === 'done' ? nowIso : null;
    const initialStartedBy =
      input.started_by !== undefined
        ? input.started_by
        : column === 'in_progress'
          ? actor.actor_type === 'user'
            ? 'human'
            : actor.actor_id
          : null;

    const inserted = this.db
      .prepare(
        `INSERT INTO cards (
           id, title, description, "column", priority, rank,
           department, repo, branch, worktree_path, pr_url, target_release,
           semver_bump, version, reclaim_count, max_reclaims,
           tags_json, metadata_json, started_at, completed_at,
           group_id, display_seq, display_id, started_by, manual_order, yolo_mode,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .get(
        id,
        input.title,
        input.description ?? '',
        column,
        priority,
        rank,
        input.department ?? null,
        input.repo ?? null,
        input.branch ?? null,
        input.worktree_path ?? null,
        input.pr_url ?? null,
        input.target_release ?? null,
        input.semver_bump ?? 'none',
        input.max_reclaims ?? 3,
        JSON.stringify(tags),
        metadataJson,
        initialStartedAt,
        initialCompletedAt,
        resolvedGroupId,
        resolvedDisplaySeq,
        resolvedDisplayId,
        initialStartedBy,
        manualOrder,
        parsedYolo.data,
        nowIso,
        nowIso,
      ) as unknown as CardRow;

    const dependsOn = Array.from(new Set(input.depends_on ?? []));
    const insertDepStmt = this.db.prepare(
      'INSERT INTO card_dependencies (card_id, depends_on_id, created_at) VALUES (?, ?, ?)',
    );
    for (const depId of dependsOn) {
      if (!this.getCardSync(depId)) {
        throw notFoundError(`Dependency card not found: ${depId}`, {
          card_id: id,
          depends_on_id: depId,
        });
      }
      this.assertAcyclicSync(id, depId);
      insertDepStmt.run(id, depId, nowIso);
    }

    const card = this.enrichCardSync(mapCardRow(inserted), []);
    this.upsertAgentActivitySync(actor, {
      department_id: card.department,
      nowIso,
    });

    const event = this.appendEventInTx({
      event_type: EVENT_TYPES.CARD_CREATED,
      entity_type: 'card',
      entity_id: card.id,
      actor,
      idempotency_key: idempotencyKey ?? null,
      before_json: null,
      after_json: JSON.stringify(card),
      payload_json: JSON.stringify({ depends_on: dependsOn }),
      created_at: nowIso,
    });

    return { card, depends_on: dependsOn, event };
  }

  async createCard(
    input: CreateCardInput,
    actor: ActorContext,
  ): Promise<CreateCardResult> {
    const cached = this.getIdempotencyHit<CreateCardResult>(
      input.idempotency_key,
      'create_task',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<CreateCardResult>(
        input.idempotency_key,
        'create_task',
      );
      if (txCached) {
        return txCached;
      }

      const nowIso = this.nowIso();
      const createdResult = this.createCardInTx(
        input,
        actor,
        nowIso,
        input.idempotency_key,
      );
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'create_task',
        actor.actor_id,
        createdResult,
        nowIso,
      );
      return createdResult;
    });
  }

  async getCard(id: string): Promise<Card | null> {
    return this.getCardSync(id);
  }

  async getCardOrThrow(id: string): Promise<Card> {
    return this.getCardOrThrowSync(id);
  }

  async listCards(filter: ListCardsFilter = {}): Promise<Card[]> {
    if (filter.columns && filter.columns.length === 0) {
      return [];
    }

    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    const effectiveColumn =
      filter.column ?? (filter.state ? kanvasStateToColumn(filter.state) : undefined);
    if (effectiveColumn !== undefined) {
      clauses.push('"column" = ?');
      params.push(effectiveColumn);
    }
    if (filter.columns !== undefined) {
      const placeholders = filter.columns.map(() => '?').join(', ');
      clauses.push(`"column" IN (${placeholders})`);
      params.push(...filter.columns);
    }
    if (filter.department !== undefined) {
      clauses.push('department = ?');
      params.push(filter.department);
    }
    if (filter.repo !== undefined) {
      clauses.push('repo = ?');
      params.push(filter.repo);
    }
    if (filter.target_release !== undefined) {
      clauses.push('target_release = ?');
      params.push(filter.target_release);
    }
    if (filter.priority !== undefined) {
      clauses.push('priority = ?');
      params.push(filter.priority);
    }
    if (filter.group_id !== undefined) {
      if (filter.group_id === null) {
        clauses.push('group_id IS NULL');
      } else {
        clauses.push('group_id = ?');
        params.push(filter.group_id);
      }
    }
    if (filter.waiting_for_human !== undefined) {
      clauses.push('waiting_for_human = ?');
      params.push(filter.waiting_for_human ? 1 : 0);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limitClause = filter.limit !== undefined ? 'LIMIT ?' : '';
    if (filter.limit !== undefined) {
      params.push(filter.limit);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM cards ${whereClause} ORDER BY rank ASC, created_at ASC, id ASC ${limitClause}`,
      )
      .all(...params) as unknown as CardRow[];

    return this.enrichCardsSync(rows.map(mapCardRow));
  }

  async updateCard(
    input: UpdateCardInput,
    actor: ActorContext,
  ): Promise<UpdateCardResult> {
    const cached = this.getIdempotencyHit<UpdateCardResult>(
      input.idempotency_key,
      'update_card',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<UpdateCardResult>(
        input.idempotency_key,
        'update_card',
      );
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.id);
      if (existing.version !== input.expected_version) {
        throw versionConflictError(
          `Card '${input.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            card_id: input.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      if (actor.actor_type === 'agent' && existing.column !== 'backlog') {
        const editsTitle = input.title !== undefined && input.title !== existing.title;
        const editsDescription =
          input.description !== undefined && input.description !== existing.description;
        if (editsTitle || editsDescription) {
          throw policyDeniedError(
            `Agent '${actor.actor_id}' cannot edit title or description of card '${existing.id}' after approval (column '${existing.column}')`,
            {
              card_id: existing.id,
              column: existing.column,
              actor_id: actor.actor_id,
            },
          );
        }
      }

      const nowIso = this.nowIso();
      const nextColumn =
        input.column ??
        (input.state ? kanvasStateToColumn(input.state) : existing.column);
      const nextTags = input.tags ?? existing.tags;
      const columnChanged = nextColumn !== existing.column;
      if (existing.requires_approval && input.requires_approval === false && actor.actor_type !== 'user') {
        throw policyDeniedError('Only a user can remove the approval requirement');
      }
      const nextYoloMode = input.yolo_mode ?? existing.yolo_mode ?? 'off';
      if (!YoloModeSchema.safeParse(nextYoloMode).success) {
        throw validationError(`Invalid yolo_mode: ${String(nextYoloMode)}`, {
          yolo_mode: nextYoloMode,
        });
      }
      if (
        input.yolo_mode !== undefined &&
        input.yolo_mode !== (existing.yolo_mode ?? 'off') &&
        actor.actor_type !== 'user'
      ) {
        throw policyDeniedError('Only a human user can change yolo_mode on a card', {
          card_id: existing.id,
          actor_type: actor.actor_type,
          actor_id: actor.actor_id,
          yolo_mode: input.yolo_mode,
        });
      }
      const nextManualOrder = input.manual_order ?? existing.manual_order ?? 0;
      if (!Number.isInteger(nextManualOrder)) {
        throw validationError('manual_order must be an integer', {
          manual_order: nextManualOrder,
        });
      }

      let nextGroupId = existing.group_id ?? null;
      let nextDisplaySeq = existing.display_seq ?? null;
      let nextDisplayId = existing.display_id ?? null;
      if (input.group_id !== undefined && input.group_id !== nextGroupId) {
        if (input.group_id === null) {
          nextGroupId = null;
          nextDisplaySeq = null;
          nextDisplayId = null;
        } else {
          const alloc = this.allocateGroupDisplayIdInTx(input.group_id, nowIso);
          nextGroupId = alloc.group_id;
          nextDisplaySeq = alloc.display_seq;
          nextDisplayId = alloc.display_id;
        }
      }

      const addingApproval = input.requires_approval && !existing.requires_approval;
      const activeLease = this.getActiveLeaseSync(existing.id);
      const invalidate = existing.column === 'review' && changesReviewedWork(input, existing);
      const metadataJson = cardMetadata(input, existing, invalidate);
      if (nextColumn === 'done' && (addingApproval || (columnChanged && existing.requires_approval))) {
        assertApproval({ ...existing, metadata_json: metadataJson });
        if (activeLease) {
          throw policyDeniedError('The assigned agent must complete this approved card with a receipt');
        }
      }

      let nextStartedAt = existing.started_at ?? null;
      let nextCompletedAt = existing.completed_at ?? null;
      let nextStartedBy =
        input.started_by !== undefined ? input.started_by : (existing.started_by ?? null);
      if (columnChanged) {
        this.closeOpenWorkSegmentsInTx(existing.id, nowIso);
        if (nextColumn === 'in_progress') {
          nextStartedAt = existing.started_at ?? nowIso;
          if (input.started_by === undefined && !nextStartedBy) {
            nextStartedBy = actor.actor_type === 'user' ? 'human' : actor.actor_id;
          }
          if (activeLease) {
            this.openWorkSegmentInTx({
              card_id: existing.id,
              agent_id: activeLease.agent_id,
              session_id: activeLease.session_id,
              lease_token: activeLease.lease_token,
              kind: 'working',
              started_at: nowIso,
            });
          }
        } else if (nextColumn === 'backlog' || nextColumn === 'ready') {
          if (input.started_by === undefined) {
            nextStartedBy = null;
          }
        } else if (nextColumn === 'blocked') {
          this.openWorkSegmentInTx({
            card_id: existing.id,
            agent_id: activeLease?.agent_id ?? actor.actor_id,
            session_id: activeLease?.session_id ?? actor.session_id ?? 'manual',
            lease_token: activeLease?.lease_token ?? 0,
            kind: 'blocked',
            started_at: nowIso,
          });
        } else if (nextColumn === 'review') {
          this.openWorkSegmentInTx({
            card_id: existing.id,
            agent_id: activeLease?.agent_id ?? actor.actor_id,
            session_id: activeLease?.session_id ?? actor.session_id ?? 'manual',
            lease_token: activeLease?.lease_token ?? 0,
            kind: 'review',
            started_at: nowIso,
          });
        }

        if (nextColumn === 'done') {
          nextCompletedAt = existing.completed_at ?? nowIso;
        } else if (nextColumn !== 'archived') {
          nextCompletedAt = null;
        }
      }

      if (nextColumn === 'done' || nextColumn === 'archived') {
        if (activeLease) {
          const nextLeaseStatus = nextColumn === 'done' ? 'completed' : 'released';
          this.db
            .prepare('UPDATE leases SET status = ? WHERE id = ?')
            .run(nextLeaseStatus, activeLease.id);
        }
        if (activeLease || columnChanged) {
          this.releaseCardAgentsInTx(existing.id, activeLease?.agent_id ?? null, nowIso, 'idle');
        }
      }

      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET title = ?,
               description = ?,
               "column" = ?,
               priority = ?,
               rank = ?,
               department = ?,
               repo = ?,
               branch = ?,
               worktree_path = ?,
               pr_url = ?,
               target_release = ?,
               semver_bump = ?,
               max_reclaims = ?,
               tags_json = ?,
               metadata_json = ?,
               started_at = ?,
               completed_at = ?,
               group_id = ?,
               display_seq = ?,
               display_id = ?,
               started_by = ?,
               manual_order = ?,
               yolo_mode = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          input.title ?? existing.title,
          input.description ?? existing.description,
          nextColumn,
          input.priority ?? existing.priority,
          input.rank ?? existing.rank,
          input.department !== undefined ? input.department : existing.department,
          input.repo !== undefined ? input.repo : existing.repo,
          input.branch !== undefined ? input.branch : existing.branch,
          input.worktree_path !== undefined ? input.worktree_path : existing.worktree_path,
          input.pr_url !== undefined ? input.pr_url : existing.pr_url,
          input.target_release !== undefined ? input.target_release : existing.target_release,
          input.semver_bump ?? existing.semver_bump,
          input.max_reclaims ?? existing.max_reclaims,
          JSON.stringify(nextTags),
          metadataJson,
          nextStartedAt,
          nextCompletedAt,
          nextGroupId,
          nextDisplaySeq,
          nextDisplayId,
          nextStartedBy,
          nextManualOrder,
          nextYoloMode,
          nowIso,
          input.id,
          input.expected_version,
        ) as unknown as CardRow | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Card '${input.id}' updated concurrently`, {
          card_id: input.id,
          expected_version: input.expected_version,
        });
      }

      const updatedCard = this.enrichCardSync(mapCardRow(updatedRow));
      const eventType =
        nextColumn !== existing.column
          ? EVENT_TYPES.CARD_MOVED
          : EVENT_TYPES.CARD_UPDATED;

      const event = this.appendEventInTx({
        event_type: eventType,
        entity_type: 'card',
        entity_id: updatedCard.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(existing),
        after_json: JSON.stringify(updatedCard),
        payload_json: JSON.stringify({
          from_column: existing.column,
          to_column: updatedCard.column,
        }),
        created_at: nowIso,
      });

      if (actor.actor_type === 'user') {
        const markNeedsSync =
          !activeLease &&
          (existing.column === 'review' ||
            existing.column === 'in_progress' ||
            existing.column === 'blocked')
            ? 1
            : updatedRow.needs_agent_sync;
        this.db
          .prepare(
            `UPDATE cards
             SET last_human_edit_version = ?,
                 last_human_edit_seq = ?,
                 needs_agent_sync = ?
             WHERE id = ?`,
          )
          .run(updatedCard.version, event.seq, markNeedsSync, updatedCard.id);
      }

      const result: UpdateCardResult = { card: updatedCard, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'update_card',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async deleteCard(
    id: string,
    expected_version: number,
    actor: ActorContext,
  ): Promise<{ deleted: true; event: EventRecord }> {
    return this.runInWriteTx(() => {
      const existing = this.getCardOrThrowSync(id);
      if (existing.version !== expected_version) {
        throw versionConflictError(
          `Card '${id}' version mismatch: expected ${expected_version}, actual ${existing.version}`,
          {
            card_id: id,
            expected_version,
            actual_version: existing.version,
          },
        );
      }

      const nowIso = this.nowIso();
      this.db
        .prepare(
          `UPDATE agents
           SET status = 'idle', current_card_id = NULL, last_seen_at = ?
           WHERE current_card_id = ?`,
        )
        .run(nowIso, id);

      const info = this.db
        .prepare('DELETE FROM cards WHERE id = ? AND version = ?')
        .run(id, expected_version);
      if (info.changes === 0) {
        throw versionConflictError(`Card '${id}' deleted or updated concurrently`, {
          card_id: id,
          expected_version,
        });
      }

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_DELETED,
        entity_type: 'card',
        entity_id: id,
        actor,
        before_json: JSON.stringify(existing),
        after_json: null,
        payload_json: JSON.stringify({ id }),
        created_at: nowIso,
      });

      return { deleted: true, event };
    });
  }

  async addDependency(
    input: AddDependencyInput,
    actor: ActorContext,
  ): Promise<{ dependency: CardDependency; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      dependency: CardDependency;
      event: EventRecord;
    }>(input.idempotency_key, 'add_dependency');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        dependency: CardDependency;
        event: EventRecord;
      }>(input.idempotency_key, 'add_dependency');
      if (txCached) {
        return txCached;
      }

      this.getCardOrThrowSync(input.card_id);
      this.getCardOrThrowSync(input.depends_on_id);
      this.assertAcyclicSync(input.card_id, input.depends_on_id);

      const existing = this.db
        .prepare(
          'SELECT * FROM card_dependencies WHERE card_id = ? AND depends_on_id = ?',
        )
        .get(input.card_id, input.depends_on_id) as CardDependency | undefined;

      const nowIso = this.nowIso();
      const dependency: CardDependency = existing
        ? mapPlainObject(existing)
        : mapPlainObject(
            this.db
              .prepare(
                `INSERT INTO card_dependencies (card_id, depends_on_id, created_at)
                 VALUES (?, ?, ?)
                 RETURNING *`,
              )
              .get(input.card_id, input.depends_on_id, nowIso) as unknown as CardDependency,
          );

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.DEPENDENCY_ADDED,
        entity_type: 'dependency',
        entity_id: `${input.card_id}:${input.depends_on_id}`,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: JSON.stringify(dependency),
        payload_json: JSON.stringify(dependency),
        created_at: nowIso,
      });

      const result = { dependency, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'add_dependency',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async removeDependency(
    cardId: string,
    dependsOnId: string,
    actor: ActorContext,
  ): Promise<{ removed: boolean; event: EventRecord | null }> {
    return this.runInWriteTx(() => {
      const existing = this.db
        .prepare(
          'SELECT * FROM card_dependencies WHERE card_id = ? AND depends_on_id = ?',
        )
        .get(cardId, dependsOnId) as CardDependency | undefined;

      if (!existing) {
        return { removed: false, event: null };
      }

      this.db
        .prepare('DELETE FROM card_dependencies WHERE card_id = ? AND depends_on_id = ?')
        .run(cardId, dependsOnId);

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.DEPENDENCY_REMOVED,
        entity_type: 'dependency',
        entity_id: `${cardId}:${dependsOnId}`,
        actor,
        before_json: JSON.stringify(mapPlainObject(existing)),
        after_json: null,
        payload_json: JSON.stringify({ card_id: cardId, depends_on_id: dependsOnId }),
      });

      return { removed: true, event };
    });
  }

  async listDependencies(cardId?: string): Promise<CardDependency[]> {
    const rows = cardId
      ? (this.db
          .prepare(
            'SELECT * FROM card_dependencies WHERE card_id = ? ORDER BY created_at ASC, depends_on_id ASC',
          )
          .all(cardId) as unknown as CardDependency[])
      : this.listAllDependenciesSync();
    return rows.map(mapPlainObject);
  }

  async getBlockedBy(cardId: string): Promise<string[]> {
    return this.getBlockedBySync(cardId);
  }

  async computeReady(options?: ComputeReadyOptions): Promise<Card[]> {
    return this.computeReadySync(options);
  }

  async nextTask(input: NextTaskInput): Promise<NextTaskOutput> {
    this.sweepExpiredLeasesIfNeededSync();
    this.sweepIdleAgentsIfNeededSync();
    const readyCards = this.computeReadySync({
      eligible_columns: ['ready'],
      department: input.department,
      repo: input.repo,
      target_release: input.target_release,
      priority: input.priority,
      exclude_yolo_stop_before: true,
    });

    const syncRows = this.db
      .prepare('SELECT id FROM cards WHERE "column" = \'ready\' AND needs_agent_sync = 1')
      .all() as Array<{ id: string }>;
    if (syncRows.length > 0) {
      const syncCardIds = new Set(syncRows.map((r) => r.id));
      readyCards.sort((a, b) => {
        const aSync = syncCardIds.has(a.id) ? 0 : 1;
        const bSync = syncCardIds.has(b.id) ? 0 : 1;
        return aSync - bSync;
      });
    }

    const limit = input.limit ?? 5;
    const selected = readyCards.slice(0, limit);
    const deps = this.listAllDependenciesSync();
    const depsByCard = new Map<string, string[]>();
    for (const dep of deps) {
      const list = depsByCard.get(dep.card_id);
      if (list) {
        list.push(dep.depends_on_id);
      } else {
        depsByCard.set(dep.card_id, [dep.depends_on_id]);
      }
    }

    const candidates: NextTaskCandidate[] = selected.map((card) => ({
      id: card.id,
      title: card.title,
      description: card.description,
      column: card.column,
      priority: card.priority,
      rank: card.rank,
      department: card.department,
      repo: card.repo,
      branch: card.branch,
      worktree_path: card.worktree_path,
      target_release: card.target_release,
      semver_bump: card.semver_bump,
      version: card.version,
      tags: card.tags,
      ...(card.requires_approval ? { requires_approval: true } : {}),
      depends_on: depsByCard.get(card.id) ?? [],
    }));

    const agentActiveCount = this.countActiveLeasesForAgentSync(input.agent_id);
    let deptExceeded = false;
    if (input.department) {
      const dept = this.getDepartmentSync(input.department);
      if (dept) {
        const deptActiveCount = this.countActiveLeasesForDepartmentSync(dept.id);
        deptExceeded = dept.wip_limit > 0 && deptActiveCount >= dept.wip_limit;
      }
    }

    const pendingFeedbackCards = this.computePendingFeedbackCardsSync({
      department: input.department,
      repo: input.repo,
      target_release: input.target_release,
    });
    const pendingDecisions = this.listPendingDecisionsSync({
      department: input.department,
      repo: input.repo,
    });

    return {
      candidates,
      total_ready: readyCards.length,
      wip_status: {
        current: agentActiveCount,
        limit: DEFAULT_AGENT_WIP_LIMIT,
        exceeded: agentActiveCount >= DEFAULT_AGENT_WIP_LIMIT || deptExceeded,
      },
      ...(pendingFeedbackCards.length > 0
        ? { pending_feedback_cards: pendingFeedbackCards }
        : {}),
      ...(pendingDecisions.length > 0
        ? { pending_decisions: pendingDecisions }
        : {}),
    };
  }

  // ==========================================================================
  // Atomic CAS Leases, Fencing Tokens, Heartbeats, Lifecycle
  // ==========================================================================

  private assertCardClaimableSync(
    card: Card,
    input: ClaimTaskInput,
    actor: ActorContext,
  ): { department: Department | null; deptActiveCount: number; agentActiveCount: number } {
    if (
      input.expected_version !== undefined &&
      card.version !== input.expected_version
    ) {
      throw versionConflictError(
        `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
        {
          card_id: card.id,
          expected_version: input.expected_version,
          actual_version: card.version,
        },
      );
    }

    const activeLease = this.getActiveLeaseSync(card.id);
    if (activeLease) {
      throw alreadyClaimedError(
        `Card '${card.id}' is already claimed by agent '${activeLease.agent_id}'`,
        {
          card_id: card.id,
          active_lease_id: activeLease.id,
          active_agent_id: activeLease.agent_id,
          lease_token: activeLease.lease_token,
        },
      );
    }
    if (card.column === 'in_progress' && input.takeover !== true) {
      const startedBy = card.started_by ?? null;
      throw alreadyClaimedError(
        startedBy === 'human'
          ? `Card '${card.id}' is currently in progress by 'human'; pass takeover: true to take over`
          : `Card '${card.id}' is already claimed`,
        {
          card_id: card.id,
          ...(startedBy ? { started_by: startedBy } : {}),
          ...(startedBy === 'human' ? { takeover_required: true } : {}),
        },
      );
    }

    if (card.column === 'blocked') {
      if (card.reclaim_count > 0 && card.reclaim_count >= card.max_reclaims) {
        throw deadLetteredError(
          `Card '${card.id}' is dead-lettered after ${card.reclaim_count} reclaims`,
          {
            card_id: card.id,
            reclaim_count: card.reclaim_count,
            max_reclaims: card.max_reclaims,
          },
        );
      }
      throw policyDeniedError(`Card '${card.id}' is blocked and cannot be claimed`, {
        card_id: card.id,
        column: card.column,
      });
    }

    if (
      card.column === 'done' ||
      card.column === 'archived' ||
      card.column === 'review'
    ) {
      throw policyDeniedError(
        `Card '${card.id}' in column '${card.column}' cannot be claimed`,
        { card_id: card.id, column: card.column },
      );
    }

    const blockedBy = this.getBlockedBySync(card.id);
    if (blockedBy.length > 0) {
      throw policyDeniedError(
        `Card '${card.id}' has unresolved dependencies: ${blockedBy.join(', ')}`,
        { card_id: card.id, blocked_by: blockedBy },
      );
    }

    if (card.yolo_mode === 'yolo_before' && actor.actor_type !== 'user') {
      throw policyDeniedError(
        `Card '${card.id}' has yolo_mode='yolo_before' (stop before) and cannot be claimed by an agent until cleared or claimed by a user`,
        {
          card_id: card.id,
          yolo_mode: 'yolo_before',
          yolo_stop_before: true,
          reason: 'YOLO_STOP_BEFORE',
        },
      );
    }

    this.assertDecisionGateForClaimSync(card, input.department);

    const effectiveDeptId = card.department ?? input.department ?? null;
    const department = effectiveDeptId ? this.getDepartmentSync(effectiveDeptId) : null;
    const agentActiveCount = this.countActiveLeasesForAgentSync(input.agent_id);
    const deptActiveCount = department
      ? this.countActiveLeasesForDepartmentSync(department.id)
      : 0;

    return { department, deptActiveCount, agentActiveCount };
  }

  async claimCard(
    input: ClaimTaskInput,
    actor: ActorContext,
  ): Promise<ClaimTaskOutput> {
    const validatedDisplayName = validateAgentDisplayNameSync(
      input.display_name,
      input.agent_id,
    );

    const cached = this.getIdempotencyHit<ClaimTaskOutput>(
      input.idempotency_key,
      'claim_task',
    );
    if (cached) {
      return cached;
    }

    this.sweepExpiredLeasesIfNeededSync();

    if (this.deps.policy_evaluator) {
      const preCard = this.getCardOrThrowSync(input.card_id);
      const { department, deptActiveCount, agentActiveCount } =
        this.assertCardClaimableSync(preCard, input, actor);
      await this.evaluatePolicyIfConfigured('claim_task', actor, preCard, {
        department,
        department_active_count: deptActiveCount,
        agent_active_count: agentActiveCount,
      });
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<ClaimTaskOutput>(
        input.idempotency_key,
        'claim_task',
      );
      if (txCached) {
        return txCached;
      }

      const preCheckNowIso = this.nowIso();
      if (this.hasExpiredActiveLeaseSync(preCheckNowIso)) {
        this.sweepExpiredLeasesInTxSync(preCheckNowIso, DEFAULT_LEASE_SWEEPER_ACTOR);
      }

      const card = this.getCardOrThrowSync(input.card_id);
      const { department, deptActiveCount, agentActiveCount } =
        this.assertCardClaimableSync(card, input, actor);

      if (!this.deps.policy_evaluator) {
        if (agentActiveCount >= DEFAULT_AGENT_WIP_LIMIT) {
          throw wipLimitExceededError(
            `Agent '${input.agent_id}' reached active WIP limit (${agentActiveCount}/${DEFAULT_AGENT_WIP_LIMIT})`,
            {
              agent_id: input.agent_id,
              current: agentActiveCount,
              limit: DEFAULT_AGENT_WIP_LIMIT,
            },
          );
        }
        if (department && department.wip_limit > 0 && deptActiveCount >= department.wip_limit) {
          throw wipLimitExceededError(
            `Department '${department.id}' reached WIP limit (${deptActiveCount}/${department.wip_limit})`,
            {
              department_id: department.id,
              current: deptActiveCount,
              limit: department.wip_limit,
            },
          );
        }
      }

      const now = this.now();
      const nowIso = now.toISOString();
      const ttlSeconds = input.lease_ttl_seconds ?? DEFAULT_LEASE_TTL_SECONDS;
      const leaseExpiresAt = new Date(
        now.getTime() + ttlSeconds * 1000,
      ).toISOString();

      const counterRow = this.db
        .prepare(
          `INSERT INTO counters (name, value) VALUES ('lease_token', 1)
           ON CONFLICT(name) DO UPDATE SET value = counters.value + 1
           RETURNING value`,
        )
        .get() as { value: number };
      const leaseToken = counterRow.value;
      const leaseId = createId('lease');

      this.db
        .prepare(
          `INSERT INTO leases (
             id, card_id, agent_id, session_id, lease_token,
             lease_expires_at, last_heartbeat_at, latest_artifact_id, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?)`,
        )
        .run(
          leaseId,
          card.id,
          input.agent_id,
          input.session_id,
          leaseToken,
          leaseExpiresAt,
          nowIso,
          nowIso,
        );

      const updatedCardRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = 'in_progress',
               needs_agent_sync = 0,
               started_at = COALESCE(started_at, ?),
               started_by = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(nowIso, input.agent_id, nowIso, card.id, card.version) as unknown as
        | CardRow
        | undefined;

      if (!updatedCardRow) {
        throw alreadyClaimedError(`Card '${card.id}' was modified concurrently`, {
          card_id: card.id,
        });
      }

      this.closeOpenWorkSegmentsInTx(card.id, nowIso);
      this.openWorkSegmentInTx({
        card_id: card.id,
        agent_id: input.agent_id,
        session_id: input.session_id,
        lease_token: leaseToken,
        kind: 'working',
        started_at: nowIso,
      });

      const afterCard = this.enrichCardSync(mapCardRow(updatedCardRow));
      this.upsertAgentActivitySync(
        {
          ...actor,
          actor_type: 'agent',
          actor_id: input.agent_id,
        },
        {
          status: 'working',
          current_card_id: card.id,
          department_id: card.department ?? input.department ?? null,
          display_name: validatedDisplayName,
          nowIso,
        },
      );

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_CLAIMED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          lease_id: leaseId,
          lease_token: leaseToken,
          lease_expires_at: leaseExpiresAt,
          agent_id: input.agent_id,
          session_id: input.session_id,
          ...(input.takeover === true ? { takeover: true, previous_started_by: card.started_by ?? null } : {}),
        }),
        created_at: nowIso,
      });

      this.db
        .prepare(
          `UPDATE leases
           SET claimed_card_version = ?,
               acked_card_version = ?,
               claim_seq = ?
           WHERE id = ?`,
        )
        .run(afterCard.version, afterCard.version, event.seq, leaseId);

      const systemProgressEvent = this.emitSystemProgressInTx({
        card_id: card.id,
        actor,
        summary: `Claimed by ${input.agent_id}`,
        lease_token: leaseToken,
        created_at: nowIso,
      });

      this.db
        .prepare('UPDATE cards SET last_agent_sync_seq = ? WHERE id = ?')
        .run(systemProgressEvent.seq, card.id);

      const result: ClaimTaskOutput = {
        card_id: card.id,
        lease_id: leaseId,
        lease_token: leaseToken,
        lease_expires_at: leaseExpiresAt,
        version: afterCard.version,
        column: afterCard.column,
        ...(afterCard.requires_approval ? { requires_approval: true } : {}),
        reclaim_count: afterCard.reclaim_count,
        worktree_path: afterCard.worktree_path,
        branch: afterCard.branch,
        event_seq: systemProgressEvent.seq,
        progress_hint: {
          last_progress_at: null,
          seconds_since_progress: 0,
          recommended_interval_seconds: RECOMMENDED_PROGRESS_INTERVAL_SECONDS,
        },
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'claim_task',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async heartbeatLease(
    input: HeartbeatInput,
    actor: ActorContext,
  ): Promise<HeartbeatOutput> {
    const validatedDisplayName = validateAgentDisplayNameSync(
      input.display_name,
      input.agent_id,
    );

    const cached = this.getIdempotencyHit<HeartbeatOutput>(
      input.idempotency_key,
      'heartbeat',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<HeartbeatOutput>(
        input.idempotency_key,
        'heartbeat',
      );
      if (txCached) {
        return txCached;
      }

      const cardRow = this.getCardRowOrThrowSync(input.card_id);
      const now = this.now();
      const nowIso = now.toISOString();
      const leaseRow = this.validateActiveLeaseRowTokenSync(
        input.card_id,
        input.lease_token,
        input.agent_id,
        nowIso,
      );
      const lease = mapLeaseRow(leaseRow);

      let latestArtifactId = lease.latest_artifact_id;
      if (input.latest_artifact_id !== undefined) {
        this.ensureArtifactExistsSync(input.latest_artifact_id);
        latestArtifactId = input.latest_artifact_id;
      }

      const extendSeconds = input.extend_seconds ?? DEFAULT_LEASE_TTL_SECONDS;
      const leaseExpiresAt = new Date(
        now.getTime() + extendSeconds * 1000,
      ).toISOString();

      this.db
        .prepare(
          `UPDATE leases
           SET lease_expires_at = ?,
               last_heartbeat_at = ?,
               latest_artifact_id = ?
           WHERE id = ?`,
        )
        .run(leaseExpiresAt, nowIso, latestArtifactId, lease.id);

      this.applyWorkStateTransitionInTx({
        cardId: input.card_id,
        agentId: input.agent_id,
        sessionId: input.session_id,
        leaseToken: lease.lease_token,
        workState: input.work_state,
        nowIso,
        note: input.progress_note,
      });

      const inbox = this.syncLeaseAckAndBuildInboxInTx(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );

      this.upsertAgentActivitySync(
        {
          ...actor,
          actor_type: 'agent',
          actor_id: input.agent_id,
        },
        {
          status: 'working',
          current_card_id: input.card_id,
          latest_artifact_id: input.latest_artifact_id ?? null,
          display_name: validatedDisplayName,
          nowIso,
        },
      );

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_HEARTBEAT,
        entity_type: 'card',
        entity_id: input.card_id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          lease_id: lease.id,
          lease_token: lease.lease_token,
          lease_expires_at: leaseExpiresAt,
          latest_artifact_id: latestArtifactId,
          progress_note: input.progress_note ?? null,
          work_state: input.work_state ?? null,
        }),
        created_at: nowIso,
      });

      const progressHint = this.computeProgressHintInTx(
        input.card_id,
        leaseRow,
        nowIso,
      );

      const result: HeartbeatOutput = {
        card_id: input.card_id,
        lease_id: lease.id,
        lease_token: lease.lease_token,
        lease_expires_at: leaseExpiresAt,
        last_heartbeat_at: nowIso,
        latest_artifact_id: latestArtifactId,
        event_seq: event.seq,
        inbox,
        progress_hint: progressHint,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'heartbeat',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async postProgress(
    input: PostProgressInput,
    actor: ActorContext,
  ): Promise<PostProgressOutput> {
    const cached = this.getIdempotencyHit<PostProgressOutput>(
      input.idempotency_key,
      'post_progress',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<PostProgressOutput>(
        input.idempotency_key,
        'post_progress',
      );
      if (txCached) {
        return txCached;
      }

      const cardRow = this.getCardRowOrThrowSync(input.card_id);
      const nowIso = this.nowIso();
      const leaseRow = this.validateActiveLeaseRowTokenSync(
        input.card_id,
        input.lease_token,
        input.agent_id,
        nowIso,
      );
      const lease = mapLeaseRow(leaseRow);

      let latestArtifactId = lease.latest_artifact_id;
      const artifactIds = input.artifact_ids ?? [];
      for (const artifactId of artifactIds) {
        this.ensureArtifactExistsSync(artifactId);
      }
      if (artifactIds.length > 0) {
        const lastArtifactId = artifactIds[artifactIds.length - 1];
        if (lastArtifactId !== undefined) {
          latestArtifactId = lastArtifactId;
          this.db
            .prepare('UPDATE leases SET latest_artifact_id = ? WHERE id = ?')
            .run(latestArtifactId, lease.id);
        }
      }

      this.applyWorkStateTransitionInTx({
        cardId: input.card_id,
        agentId: input.agent_id,
        sessionId: input.session_id,
        leaseToken: lease.lease_token,
        workState: input.work_state,
        nowIso,
        note: input.summary,
      });

      const inbox = this.syncLeaseAckAndBuildInboxInTx(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );

      this.upsertAgentActivitySync(
        {
          ...actor,
          actor_type: 'agent',
          actor_id: input.agent_id,
        },
        {
          status: 'working',
          current_card_id: input.card_id,
          latest_artifact_id: artifactIds.length > 0 ? latestArtifactId : null,
          nowIso,
        },
      );

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_PROGRESS,
        entity_type: 'card',
        entity_id: input.card_id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          lease_id: lease.id,
          lease_token: lease.lease_token,
          summary: input.summary,
          percent_complete: input.percent_complete ?? null,
          work_state: input.work_state ?? null,
          artifact_ids: artifactIds,
          metadata: input.metadata ?? null,
        }),
        created_at: nowIso,
      });

      const progressHint = this.computeProgressHintInTx(
        input.card_id,
        leaseRow,
        nowIso,
      );

      const result: PostProgressOutput = {
        card_id: input.card_id,
        lease_token: lease.lease_token,
        event_id: event.id,
        event_seq: event.seq,
        latest_artifact_id: latestArtifactId,
        created_at: event.created_at,
        inbox,
        progress_hint: progressHint,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'post_progress',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async commentOnCard(
    input: CommentCardInput,
    actor: ActorContext,
  ): Promise<CommentOutput> {
    const cached = this.getIdempotencyHit<CommentOutput>(
      input.idempotency_key,
      'comment',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<CommentOutput>(
        input.idempotency_key,
        'comment',
      );
      if (txCached) {
        return txCached;
      }

      const card = this.getCardOrThrowSync(input.card_id);
      const nowIso = this.nowIso();
      const artifactIds = input.artifact_ids ?? [];
      for (const artifactId of artifactIds) {
        this.ensureArtifactExistsSync(artifactId);
      }

      if (actor.actor_type === 'user' && card.waiting_for_human) {
        this.clearWaitingForHumanInTx(card.id, nowIso);
      }

      this.upsertAgentActivitySync(actor, { nowIso });

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_COMMENTED,
        entity_type: 'card',
        entity_id: input.card_id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          body: input.body,
          kind: input.kind ?? 'note',
          artifact_ids: artifactIds,
        }),
        created_at: nowIso,
      });

      const result: CommentOutput = {
        card_id: input.card_id,
        event_id: event.id,
        event_seq: event.seq,
        created_at: event.created_at,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'comment',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async listCardComments(cardId: string, sinceSeq?: number): Promise<CardComment[]> {
    this.getCardOrThrowSync(cardId);
    return this.listCardCommentsSync(cardId, sinceSeq);
  }

  async sendBackWithFeedback(
    input: SendBackFeedbackInput,
    actor: ActorContext,
  ): Promise<SendBackFeedbackResult> {
    if (input.body.trim().length === 0) {
      throw validationError('Feedback body must be non-empty', {
        card_id: input.card_id,
      });
    }

    const cached = this.getIdempotencyHit<SendBackFeedbackResult>(
      input.idempotency_key,
      'send_back_feedback',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<SendBackFeedbackResult>(
        input.idempotency_key,
        'send_back_feedback',
      );
      if (txCached) {
        return txCached;
      }

      const card = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      if (
        card.column !== 'review' &&
        card.column !== 'blocked' &&
        card.column !== 'in_progress' &&
        card.column !== 'ready'
      ) {
        throw policyDeniedError(
          `Card '${card.id}' in column '${card.column}' cannot be sent back with feedback`,
          { card_id: card.id, column: card.column },
        );
      }

      const nowIso = this.nowIso();
      this.closeOpenWorkSegmentsInTx(card.id, nowIso);
      const activeLease = this.getActiveLeaseSync(card.id);
      if (activeLease) {
        this.db
          .prepare("UPDATE leases SET status = 'released' WHERE id = ?")
          .run(activeLease.id);
        this.releaseAgentFromCardInTx(activeLease.agent_id, card.id, nowIso);
      }

      const commentEvent = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_COMMENTED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          body: input.body,
          kind: 'review_note',
          artifact_ids: [],
        }),
        created_at: nowIso,
      });

      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = 'ready',
               needs_agent_sync = 1,
               last_human_edit_version = version + 1,
               waiting_for_human = 0,
               question_text = NULL,
               asked_at = NULL,
               asked_by = NULL,
               started_by = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(nowIso, card.id, card.version) as unknown as CardRow | undefined;

      this.insertTaskNoteRowInTx({
        card_id: card.id,
        author_type: actor.actor_type,
        author_id: actor.actor_id,
        kind: 'change_request',
        body: input.body,
        attachment_ids: [],
        created_at: nowIso,
      });

      if (!updatedRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      const moveEvent = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_MOVED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          from_column: card.column,
          to_column: 'ready',
          reason: 'feedback',
          comment_event_id: commentEvent.id,
          released_lease_token: activeLease?.lease_token ?? null,
        }),
        created_at: nowIso,
      });

      this.db
        .prepare('UPDATE cards SET last_human_edit_seq = ? WHERE id = ?')
        .run(moveEvent.seq, card.id);

      const comment = this.parseCommentFromEvent(commentEvent);
      const result: SendBackFeedbackResult = {
        card: afterCard,
        comment,
        event_seq: moveEvent.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'send_back_feedback',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async reviewCard(
    input: ReviewCardInput,
    actor: ActorContext,
  ): Promise<ReviewCardResult> {
    const cached = this.getIdempotencyHit<ReviewCardResult>(
      input.idempotency_key,
      'review_card',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<ReviewCardResult>(
        input.idempotency_key,
        'review_card',
      );
      if (txCached) {
        return txCached;
      }

      const card = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      if (actor.actor_type !== 'user') {
        throw policyDeniedError('Only a user can issue a review verdict');
      }
      if (card.column !== 'review') {
        throw policyDeniedError(
          `Card '${card.id}' in column '${card.column}' cannot be reviewed; card must be in 'review'`,
          { card_id: card.id, column: card.column },
        );
      }

      const nowIso = this.nowIso();
      this.closeOpenWorkSegmentsInTx(card.id, nowIso);

      const verdict: ReviewVerdict = input.decision === 'approve' ? 'approved' : 'denied';
      const trimmedNote =
        input.note !== undefined && input.note.trim().length > 0
          ? input.note.trim()
          : null;
      const activeLease = this.getActiveLeaseSync(card.id);

      if (verdict === 'approved' && activeLease) {
        this.validateActiveLeaseRowTokenSync(card.id, activeLease.lease_token, activeLease.agent_id, nowIso);
        // Give the worker a full heartbeat window to acknowledge the verdict and submit a receipt.
        const until = new Date(Date.parse(nowIso) + DEFAULT_LEASE_TTL_SECONDS * 1000).toISOString();
        this.db.prepare('UPDATE leases SET lease_expires_at = MAX(lease_expires_at, ?) WHERE id = ?')
          .run(until, activeLease.id);
      }

      let targetColumn: CardColumn = 'review';
      let releasedLeaseToken: number | null = null;

      if (verdict === 'denied') {
        if (activeLease && input.release_lease !== true) {
          targetColumn = 'in_progress';
          this.openWorkSegmentInTx({
            card_id: card.id,
            agent_id: activeLease.agent_id,
            session_id: activeLease.session_id,
            lease_token: activeLease.lease_token,
            kind: 'working',
            started_at: nowIso,
            note: trimmedNote ?? 'Review denied; changes requested',
          });
        } else {
          targetColumn = 'ready';
          if (activeLease) {
            this.db
              .prepare("UPDATE leases SET status = 'released' WHERE id = ?")
              .run(activeLease.id);
            this.releaseAgentFromCardInTx(activeLease.agent_id, card.id, nowIso);
            releasedLeaseToken = activeLease.lease_token;
          }
        }
      }

      const commentBody =
        verdict === 'approved'
          ? trimmedNote
            ? `[APPROVED] ${trimmedNote}`
            : '[APPROVED] Approved by reviewer'
          : trimmedNote
            ? `[DENIED] ${trimmedNote}`
            : '[DENIED] Changes requested by reviewer';

      const commentEvent = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_COMMENTED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          body: commentBody,
          kind: 'review_note',
          artifact_ids: [],
        }),
        created_at: nowIso,
      });

      const expectedReviewSeq = commentEvent.seq + 1;
      const initialReviewDecision: ReviewDecision = {
        verdict,
        reviewer_id: actor.actor_id,
        note: trimmedNote,
        decided_at: nowIso,
        event_seq: expectedReviewSeq,
      };
      const initialMetadataJson = withReviewDecisionInMetadata(
        card.metadata_json,
        initialReviewDecision,
      );

      const nextStartedBy =
        targetColumn === 'ready' ? null : (card.started_by ?? null);

      let updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = ?,
               metadata_json = ?,
               needs_agent_sync = 1,
               last_human_edit_version = version + 1,
               waiting_for_human = 0,
               question_text = NULL,
               asked_at = NULL,
               asked_by = NULL,
               started_by = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          targetColumn,
          initialMetadataJson,
          nextStartedBy,
          nowIso,
          card.id,
          card.version,
        ) as
        | CardRow
        | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      if (verdict === 'denied') {
        this.insertTaskNoteRowInTx({
          card_id: card.id,
          author_type: actor.actor_type,
          author_id: actor.actor_id,
          kind: 'change_request',
          body: trimmedNote ?? 'Changes requested by reviewer',
          attachment_ids: [],
          created_at: nowIso,
        });
      }

      let afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      const reviewEventType =
        verdict === 'approved'
          ? EVENT_TYPES.CARD_REVIEW_APPROVED
          : EVENT_TYPES.CARD_REVIEW_DENIED;

      const reviewEvent = this.appendEventInTx({
        event_type: reviewEventType,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          verdict,
          reviewer_id: actor.actor_id,
          note: trimmedNote,
          comment_event_id: commentEvent.id,
          target_column: targetColumn,
          released_lease_token: releasedLeaseToken,
        }),
        created_at: nowIso,
      });

      if (reviewEvent.seq !== expectedReviewSeq) {
        const finalDecision: ReviewDecision = {
          ...initialReviewDecision,
          event_seq: reviewEvent.seq,
        };
        const finalMetadataJson = withReviewDecisionInMetadata(
          card.metadata_json,
          finalDecision,
        );
        const syncedRow = this.db
          .prepare(
            `UPDATE cards
             SET metadata_json = ?
             WHERE id = ?
             RETURNING *`,
          )
          .get(finalMetadataJson, card.id) as CardRow | undefined;
        if (syncedRow) {
          updatedRow = syncedRow;
          afterCard = this.enrichCardSync(mapCardRow(syncedRow));
        }
      }

      let humanEditSeq = reviewEvent.seq;
      if (targetColumn !== 'review') {
        const moveEvent = this.appendEventInTx({
          event_type: EVENT_TYPES.CARD_MOVED,
          entity_type: 'card',
          entity_id: card.id,
          actor,
          idempotency_key: null,
          before_json: JSON.stringify(card),
          after_json: JSON.stringify(afterCard),
          payload_json: JSON.stringify({
            from_column: 'review',
            to_column: targetColumn,
            reason: 'review_denied',
            comment_event_id: commentEvent.id,
            released_lease_token: releasedLeaseToken,
          }),
          created_at: nowIso,
        });
        humanEditSeq = Math.max(reviewEvent.seq, moveEvent.seq);
      }

      const systemProgressEvent = this.emitSystemProgressInTx({
        card_id: card.id,
        actor,
        summary: verdict === 'approved' ? 'Human approved' : 'Human denied',
        lease_token: activeLease?.lease_token ?? releasedLeaseToken ?? null,
        created_at: nowIso,
      });
      const latestSeq = Math.max(humanEditSeq, systemProgressEvent.seq);

      this.db
        .prepare('UPDATE cards SET last_human_edit_seq = ? WHERE id = ?')
        .run(humanEditSeq, card.id);

      const comment = this.parseCommentFromEvent(commentEvent);
      const result: ReviewCardResult = {
        card: afterCard,
        verdict,
        comment,
        event_seq: latestSeq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'review_card',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async requestReview(
    input: RequestReviewInput,
    actor: ActorContext,
  ): Promise<RequestReviewOutput> {
    const cached = this.getIdempotencyHit<RequestReviewOutput>(
      input.idempotency_key,
      'request_review',
    );
    if (cached) {
      return cached;
    }

    const preCardRow = this.getCardRowOrThrowSync(input.card_id);
    const preCard = mapCardRow(preCardRow);
    if (
      input.expected_version !== undefined &&
      preCard.version !== input.expected_version
    ) {
      throw versionConflictError(
        `Card '${preCard.id}' version mismatch: expected ${input.expected_version}, actual ${preCard.version}`,
        {
          card_id: preCard.id,
          expected_version: input.expected_version,
          actual_version: preCard.version,
        },
      );
    }

    const preLeaseRow = this.validateActiveLeaseRowTokenSync(
      input.card_id,
      input.lease_token,
      input.agent_id,
      this.nowIso(),
    );
    this.assertCardAckedForSubmitSync(
      preCardRow,
      preLeaseRow,
      input.ack_card_version,
      input.last_seen_seq,
    );

    let parsedReceipt: ReceiptSubmission | undefined;
    let verification: ReceiptVerificationResult | undefined;
    if (input.receipt !== undefined) {
      const parsed = ReceiptSubmissionSchema.safeParse(input.receipt);
      if (!parsed.success) {
        throw receiptInvalidError('Invalid receipt submission', {
          issues: parsed.error.issues,
        });
      }
      parsedReceipt = parsed.data;
      if (this.deps.receipt_verifier) {
        const remoteGit = this.getRemoteGitConfigSync();
        verification = await this.deps.receipt_verifier.verify({
          card: preCard,
          submission: parsedReceipt,
          repo_path: parsedReceipt.repo_path,
          worktree_path:
            parsedReceipt.worktree_path ?? preCard.worktree_path ?? undefined,
          ...(remoteGit !== undefined ? { remote_git: remoteGit } : {}),
        });
        if (!verification.valid) {
          throw receiptInvalidError(
            verification.error_message ?? 'Receipt verification failed',
            { verification_details: verification.verification_details },
          );
        }
      }
      this.assertReceiptTrustPolicySync(
        preCard.id,
        verification?.verification_mode ?? 'agent_asserted',
      );
    }

    if (this.deps.policy_evaluator) {
      const dept = preCard.department
        ? this.getDepartmentSync(preCard.department)
        : null;
      await this.evaluatePolicyIfConfigured('request_review', actor, preCard, {
        department: dept,
        receipt: parsedReceipt,
        verification,
      });
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<RequestReviewOutput>(
        input.idempotency_key,
        'request_review',
      );
      if (txCached) {
        return txCached;
      }

      const cardRow = this.getCardRowOrThrowSync(input.card_id);
      const card = mapCardRow(cardRow);
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const leaseRow = this.validateActiveLeaseRowTokenSync(
        input.card_id,
        input.lease_token,
        input.agent_id,
        nowIso,
      );
      const lease = mapLeaseRow(leaseRow);
      this.assertCardAckedForSubmitSync(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );
      this.recordSubmitAckInTx(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );

      let receiptId: string | null = null;
      if (parsedReceipt) {
        this.assertReceiptTrustPolicySync(
          card.id,
          verification?.verification_mode ?? 'agent_asserted',
        );
        const receipt = this.insertReceiptInTx(
          card.id,
          input.agent_id,
          lease.lease_token,
          parsedReceipt,
          verification,
          nowIso,
        );
        receiptId = receipt.id;
      }

      const artifactIds = input.artifact_ids ?? [];
      for (const artifactId of artifactIds) {
        this.ensureArtifactExistsSync(artifactId);
      }
      if (artifactIds.length > 0) {
        const lastArtifactId = artifactIds[artifactIds.length - 1];
        if (lastArtifactId !== undefined) {
          this.db
            .prepare(
              'UPDATE leases SET latest_artifact_id = ?, last_heartbeat_at = ? WHERE id = ?',
            )
            .run(lastArtifactId, nowIso, lease.id);
        }
      }

      const nextCompletionSummary =
        input.summary !== undefined && input.summary.trim().length > 0
          ? input.summary
          : cardRow.completion_summary;
      const cleanedMetadataJson = withReviewDecisionInMetadata(card.metadata_json, null);

      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = 'review',
               pr_url = ?,
               completion_summary = ?,
               metadata_json = ?,
               needs_agent_sync = 0,
               waiting_for_human = 0,
               question_text = NULL,
               asked_at = NULL,
               asked_by = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          input.pr_url ?? card.pr_url,
          nextCompletionSummary,
          cleanedMetadataJson,
          nowIso,
          card.id,
          card.version,
        ) as unknown as CardRow | undefined;

      if (input.summary !== undefined && input.summary.trim().length > 0) {
        this.insertTaskNoteRowInTx({
          card_id: card.id,
          author_type: actor.actor_type,
          author_id: actor.actor_id,
          kind: 'summary',
          body: input.summary.trim(),
          attachment_ids: artifactIds,
          created_at: nowIso,
        });
      }

      if (!updatedRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      this.closeOpenWorkSegmentsInTx(card.id, nowIso);
      this.openWorkSegmentInTx({
        card_id: card.id,
        agent_id: input.agent_id,
        session_id: input.session_id,
        lease_token: lease.lease_token,
        kind: 'review',
        started_at: nowIso,
        note: input.summary ?? '',
      });

      const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      const lastArtifactId =
        artifactIds.length > 0 ? artifactIds[artifactIds.length - 1] ?? null : null;
      this.upsertAgentActivitySync(
        {
          ...actor,
          actor_type: 'agent',
          actor_id: input.agent_id,
        },
        {
          status: 'working',
          current_card_id: card.id,
          latest_artifact_id: lastArtifactId,
          nowIso,
        },
      );

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_REVIEW_REQUESTED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          lease_token: lease.lease_token,
          receipt_id: receiptId,
          summary: input.summary ?? null,
          pr_url: afterCard.pr_url,
          artifact_ids: artifactIds,
        }),
        created_at: nowIso,
      });

      const systemProgressEvent = this.emitSystemProgressInTx({
        card_id: card.id,
        actor,
        summary: 'Submitted for review',
        lease_token: lease.lease_token,
        created_at: nowIso,
      });

      const result: RequestReviewOutput = {
        card_id: card.id,
        column: afterCard.column,
        version: afterCard.version,
        lease_token: lease.lease_token,
        receipt_id: receiptId,
        event_seq: systemProgressEvent.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'request_review',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  private insertReceiptInTx(
    cardId: string,
    agentId: string,
    leaseToken: number,
    submission: ReceiptSubmission,
    verification: ReceiptVerificationResult | undefined,
    createdAt: string,
  ): Receipt {
    const id = createId('rcpt');
    const branch = verification?.branch ?? submission.branch;
    const commitShas = verification?.commit_shas ?? submission.commit_shas;
    const diffstat = verification?.diffstat ?? submission.diffstat ?? '';
    const testOutputTail = submission.test_output_tail ?? '';
    const artifactIds = submission.artifact_ids ?? [];
    const verificationMode = verification?.verification_mode ?? 'agent_asserted';
    const verificationDetails = verification?.verification_details ?? null;
    const verifiedAt = verification?.verified_at ?? null;

    const row = this.db
      .prepare(
        `INSERT INTO receipts (
           id, card_id, agent_id, lease_token, branch,
           commit_shas_json, diffstat, test_command, test_exit_code, test_output_tail,
           artifact_ids_json, verification_mode, verification_details_json, verified_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .get(
        id,
        cardId,
        agentId,
        leaseToken,
        branch,
        JSON.stringify(commitShas),
        diffstat,
        submission.test_command,
        submission.test_exit_code,
        testOutputTail,
        JSON.stringify(artifactIds),
        verificationMode,
        verificationDetails ? JSON.stringify(verificationDetails) : null,
        verifiedAt,
        createdAt,
      ) as unknown as ReceiptRow;

    return mapReceiptRow(row);
  }

  async completeCard(
    input: CompleteTaskInput,
    actor: ActorContext,
  ): Promise<CompleteTaskOutput> {
    const cached = this.getIdempotencyHit<CompleteTaskOutput>(
      input.idempotency_key,
      'complete_task',
    );
    if (cached) {
      return cached;
    }

    const preCardRow = this.getCardRowOrThrowSync(input.card_id);
    const preCard = mapCardRow(preCardRow);
    if (
      input.expected_version !== undefined &&
      preCard.version !== input.expected_version
    ) {
      throw versionConflictError(
        `Card '${preCard.id}' version mismatch: expected ${input.expected_version}, actual ${preCard.version}`,
        {
          card_id: preCard.id,
          expected_version: input.expected_version,
          actual_version: preCard.version,
        },
      );
    }

    const preLeaseRow = this.validateActiveLeaseRowTokenSync(
      input.card_id,
      input.lease_token,
      input.agent_id,
      this.nowIso(),
    );
    this.assertCardAckedForSubmitSync(
      preCardRow,
      preLeaseRow,
      input.ack_card_version,
      input.last_seen_seq,
    );

    if (preCard.requires_approval) assertApproval(preCard);

    if (
      input.receipt === undefined ||
      input.receipt === null ||
      (typeof input.receipt === 'object' && Object.keys(input.receipt).length === 0)
    ) {
      throw receiptRequiredError(
        `Proof-of-work receipt is required to complete card '${input.card_id}'`,
        { card_id: input.card_id },
      );
    }

    const parsed = ReceiptSubmissionSchema.safeParse(input.receipt);
    if (!parsed.success) {
      throw receiptInvalidError('Invalid receipt submission', {
        card_id: input.card_id,
        issues: parsed.error.issues,
      });
    }
    const submission = parsed.data;

    let verification: ReceiptVerificationResult | undefined;
    if (this.deps.receipt_verifier) {
      const remoteGit = this.getRemoteGitConfigSync();
      verification = await this.deps.receipt_verifier.verify({
        card: preCard,
        submission,
        repo_path: submission.repo_path,
        worktree_path: submission.worktree_path ?? preCard.worktree_path ?? undefined,
        ...(remoteGit !== undefined ? { remote_git: remoteGit } : {}),
      });
      if (!verification.valid) {
        throw receiptInvalidError(
          verification.error_message ?? 'Receipt verification failed',
          {
            card_id: input.card_id,
            verification_details: verification.verification_details,
          },
        );
      }
    }

    this.assertReceiptTrustPolicySync(
      preCard.id,
      verification?.verification_mode ?? 'agent_asserted',
    );

    if (this.deps.policy_evaluator) {
      const dept = preCard.department
        ? this.getDepartmentSync(preCard.department)
        : null;
      await this.evaluatePolicyIfConfigured('complete_task', actor, preCard, {
        department: dept,
        receipt: submission,
        verification,
      });
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<CompleteTaskOutput>(
        input.idempotency_key,
        'complete_task',
      );
      if (txCached) {
        return txCached;
      }

      const cardRow = this.getCardRowOrThrowSync(input.card_id);
      const card = mapCardRow(cardRow);
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const leaseRow = this.validateActiveLeaseRowTokenSync(
        input.card_id,
        input.lease_token,
        input.agent_id,
        nowIso,
      );
      const lease = mapLeaseRow(leaseRow);
      this.assertCardAckedForSubmitSync(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );
      if (card.requires_approval) assertApproval(card);
      this.recordSubmitAckInTx(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );

      this.assertReceiptTrustPolicySync(
        card.id,
        verification?.verification_mode ?? 'agent_asserted',
      );

      const receipt = this.insertReceiptInTx(
        card.id,
        input.agent_id,
        lease.lease_token,
        submission,
        verification,
        nowIso,
      );

      this.db
        .prepare("UPDATE leases SET status = 'completed' WHERE id = ?")
        .run(lease.id);

      this.closeOpenWorkSegmentsInTx(card.id, nowIso);

      const nextCompletionSummary =
        input.summary !== undefined && input.summary.trim().length > 0
          ? input.summary
          : cardRow.completion_summary;

      const updatedCardRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = 'done',
               pr_url = ?,
               completion_summary = ?,
               needs_agent_sync = 0,
               waiting_for_human = 0,
               question_text = NULL,
               asked_at = NULL,
               asked_by = NULL,
               started_at = COALESCE(started_at, ?),
               completed_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          input.pr_url ?? card.pr_url,
          nextCompletionSummary,
          lease.created_at,
          nowIso,
          nowIso,
          card.id,
          card.version,
        ) as unknown as CardRow | undefined;

      if (input.summary !== undefined && input.summary.trim().length > 0) {
        this.insertTaskNoteRowInTx({
          card_id: card.id,
          author_type: actor.actor_type,
          author_id: actor.actor_id,
          kind: 'summary',
          body: input.summary.trim(),
          attachment_ids: submission.artifact_ids ?? [],
          created_at: nowIso,
        });
      }

      if (!updatedCardRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      const afterCard = this.enrichCardSync(mapCardRow(updatedCardRow));
      this.releaseAgentFromCardInTx(input.agent_id, card.id, nowIso, 'idle', actor);

      if (receipt.verification_mode !== 'agent_asserted') {
        this.appendEventInTx({
          event_type: EVENT_TYPES.RECEIPT_VERIFIED,
          entity_type: 'receipt',
          entity_id: receipt.id,
          actor,
          idempotency_key: null,
          before_json: null,
          after_json: JSON.stringify(receipt),
          payload_json: JSON.stringify({
            card_id: card.id,
            lease_token: lease.lease_token,
          }),
          created_at: nowIso,
        });
      }

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_COMPLETED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          lease_id: lease.id,
          lease_token: lease.lease_token,
          receipt_id: receipt.id,
          summary: input.summary ?? null,
          pr_url: afterCard.pr_url,
        }),
        created_at: nowIso,
      });

      const result: CompleteTaskOutput = {
        card_id: card.id,
        column: afterCard.column,
        version: afterCard.version,
        receipt,
        lease_status: 'completed',
        event_seq: event.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'complete_task',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async releaseCard(
    input: ReleaseTaskInput,
    actor: ActorContext,
  ): Promise<ReleaseTaskOutput> {
    const cached = this.getIdempotencyHit<ReleaseTaskOutput>(
      input.idempotency_key,
      'release_task',
    );
    if (cached) {
      return cached;
    }

    const isForced = input.force === true;
    if (isForced) {
      const isAuthorizedForceRelease =
        actor.actor_type === 'user' ||
        input.role === 'pm' ||
        (input.role === undefined && actor.role === 'pm');
      if (!isAuthorizedForceRelease) {
        throw policyDeniedError(
          'Only PM/Overlord (role="pm") or an operator user can force-release another worker\'s lease',
          {
            card_id: input.card_id,
            agent_id: input.agent_id,
            role: input.role ?? actor.role ?? null,
            actor_type: actor.actor_type,
          },
        );
      }
    } else if (
      input.lease_token === undefined ||
      !Number.isInteger(input.lease_token) ||
      input.lease_token < 1
    ) {
      throw validationError('lease_token is required unless force is true', {
        card_id: input.card_id,
        agent_id: input.agent_id,
      });
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<ReleaseTaskOutput>(
        input.idempotency_key,
        'release_task',
      );
      if (txCached) {
        return txCached;
      }

      const card = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const targetColumn = input.target_column ?? 'ready';
      const nextAgentStatus: AgentStatus =
        targetColumn === 'blocked' ? 'blocked' : 'idle';

      let releasedLeaseId: string | null = null;
      let releasedLeaseToken = 0;
      let eventPayload: Record<string, unknown>;

      if (isForced) {
        const activeLease = this.getActiveLeaseSync(card.id);
        const leaseWasExpired =
          activeLease !== null ? activeLease.lease_expires_at <= nowIso : false;

        if (activeLease) {
          this.db
            .prepare("UPDATE leases SET status = 'released' WHERE id = ?")
            .run(activeLease.id);
          releasedLeaseId = activeLease.id;
          releasedLeaseToken = activeLease.lease_token;
        }

        this.closeOpenWorkSegmentsInTx(card.id, nowIso);
        if (targetColumn === 'blocked') {
          this.openWorkSegmentInTx({
            card_id: card.id,
            agent_id: activeLease?.agent_id ?? input.agent_id,
            session_id: activeLease?.session_id ?? input.session_id,
            lease_token: activeLease?.lease_token ?? 0,
            kind: 'blocked',
            started_at: nowIso,
            note: input.reason ?? '',
          });
        }

        this.releaseCardAgentsInTx(
          card.id,
          activeLease?.agent_id ?? null,
          nowIso,
          nextAgentStatus,
        );

        eventPayload = {
          forced: true,
          forced_by: actor.actor_id,
          forced_role: input.role ?? actor.role ?? actor.actor_type,
          previous_agent_id: activeLease?.agent_id ?? null,
          previous_lease_token: activeLease?.lease_token ?? null,
          lease_was_expired: leaseWasExpired,
          lease_id: releasedLeaseId,
          lease_token: activeLease?.lease_token ?? null,
          reason: input.reason ?? null,
          target_column: targetColumn,
        };
      } else {
        const lease = this.validateActiveLeaseTokenSync(
          input.card_id,
          input.lease_token!,
          input.agent_id,
          nowIso,
        );
        releasedLeaseId = lease.id;
        releasedLeaseToken = lease.lease_token;

        this.db
          .prepare("UPDATE leases SET status = 'released' WHERE id = ?")
          .run(lease.id);

        this.closeOpenWorkSegmentsInTx(card.id, nowIso);
        if (targetColumn === 'blocked') {
          this.openWorkSegmentInTx({
            card_id: card.id,
            agent_id: input.agent_id,
            session_id: input.session_id,
            lease_token: lease.lease_token,
            kind: 'blocked',
            started_at: nowIso,
            note: input.reason ?? '',
          });
        }

        this.releaseAgentFromCardInTx(
          input.agent_id,
          card.id,
          nowIso,
          nextAgentStatus,
          actor,
        );

        eventPayload = {
          lease_id: lease.id,
          lease_token: lease.lease_token,
          reason: input.reason ?? null,
          target_column: targetColumn,
        };
      }

      const nextStartedBy =
        targetColumn === 'ready' || targetColumn === 'backlog'
          ? null
          : (card.started_by ?? null);

      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = ?,
               started_by = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(targetColumn, nextStartedBy, nowIso, card.id, card.version) as unknown as
        | CardRow
        | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_RELEASED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify(eventPayload),
        created_at: nowIso,
      });

      const result: ReleaseTaskOutput = {
        card_id: card.id,
        column: afterCard.column,
        version: afterCard.version,
        lease_status: 'released',
        lease_token: releasedLeaseToken,
        event_seq: event.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'release_task',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  private hasExpiredActiveLeaseSync(nowIso: string): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS has_expired FROM leases WHERE status = 'active' AND lease_expires_at <= ? LIMIT 1",
      )
      .get(nowIso) as { has_expired?: number } | undefined;
    return row?.has_expired === 1;
  }

  private sweepExpiredLeasesIfNeededSync(
    nowIso?: string,
  ): SweepExpiredLeasesResult | null {
    const effectiveNowIso = nowIso ?? this.nowIso();
    if (!this.hasExpiredActiveLeaseSync(effectiveNowIso)) {
      return null;
    }
    return this.runInWriteTx(() =>
      this.sweepExpiredLeasesInTxSync(effectiveNowIso, DEFAULT_LEASE_SWEEPER_ACTOR),
    );
  }

  private sweepExpiredLeasesInTxSync(
    nowIso: string,
    systemActor: ActorContext,
  ): SweepExpiredLeasesResult {
    const expiredLeases = (
      this.db
        .prepare(
          `SELECT * FROM leases
           WHERE status = 'active' AND lease_expires_at <= ?
           ORDER BY lease_expires_at ASC, lease_token ASC`,
        )
        .all(nowIso) as unknown as LeaseRow[]
    ).map(mapLeaseRow);

    const expiredLeaseIds: string[] = [];
    const requeuedCardIds: string[] = [];
    const deadLetteredCardIds: string[] = [];
    const events: EventRecord[] = [];

    for (const lease of expiredLeases) {
      this.db
        .prepare("UPDATE leases SET status = 'expired' WHERE id = ?")
        .run(lease.id);

      const card = this.getCardOrThrowSync(lease.card_id);
      if (card.column !== 'in_progress') {
        if (card.column === 'done' || card.column === 'archived') {
          this.closeOpenWorkSegmentsInTx(lease.card_id, nowIso);
        }
        this.releaseAgentFromCardInTx(lease.agent_id, card.id, nowIso);

        const event = this.appendEventInTx({
          event_type: EVENT_TYPES.CARD_LEASE_EXPIRED,
          entity_type: 'card',
          entity_id: card.id,
          actor: systemActor,
          before_json: JSON.stringify(card),
          after_json: JSON.stringify(card),
          payload_json: JSON.stringify({
            lease_id: lease.id,
            lease_token: lease.lease_token,
            agent_id: lease.agent_id,
            lease_expires_at: lease.lease_expires_at,
            reclaim_count: card.reclaim_count,
            max_reclaims: card.max_reclaims,
            reclaimed: false,
            column: card.column,
          }),
          created_at: nowIso,
        });

        expiredLeaseIds.push(lease.id);
        events.push(event);
        continue;
      }

      this.closeOpenWorkSegmentsInTx(lease.card_id, nowIso);

      const nextReclaimCount = card.reclaim_count + 1;
      const deadLettered = nextReclaimCount >= card.max_reclaims;
      const nextColumn: CardColumn = deadLettered ? 'blocked' : 'ready';

      if (deadLettered) {
        this.openWorkSegmentInTx({
          card_id: card.id,
          agent_id: lease.agent_id,
          session_id: lease.session_id,
          lease_token: lease.lease_token,
          kind: 'blocked',
          started_at: nowIso,
          note: 'dead-lettered after max_reclaims',
        });
      }

      const updatedCardRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = ?,
               reclaim_count = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(nextColumn, nextReclaimCount, nowIso, card.id) as unknown as CardRow;

      const afterCard = this.enrichCardSync(mapCardRow(updatedCardRow));
      this.releaseAgentFromCardInTx(lease.agent_id, card.id, nowIso);

      const event = this.appendEventInTx({
        event_type: deadLettered
          ? EVENT_TYPES.CARD_DEAD_LETTERED
          : EVENT_TYPES.CARD_LEASE_EXPIRED,
        entity_type: 'card',
        entity_id: card.id,
        actor: systemActor,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          lease_id: lease.id,
          lease_token: lease.lease_token,
          agent_id: lease.agent_id,
          lease_expires_at: lease.lease_expires_at,
          reclaim_count: nextReclaimCount,
          max_reclaims: card.max_reclaims,
        }),
        created_at: nowIso,
      });

      expiredLeaseIds.push(lease.id);
      if (deadLettered) {
        deadLetteredCardIds.push(card.id);
      } else {
        requeuedCardIds.push(card.id);
      }
      events.push(event);
    }

    return {
      expired_lease_ids: expiredLeaseIds,
      requeued_card_ids: requeuedCardIds,
      dead_lettered_card_ids: deadLetteredCardIds,
      events,
    };
  }

  async sweepExpiredLeases(
    now?: string,
    actor?: ActorContext,
  ): Promise<SweepExpiredLeasesResult> {
    const nowIso = now ?? this.nowIso();
    const systemActor: ActorContext = actor ?? DEFAULT_LEASE_SWEEPER_ACTOR;

    return this.runInWriteTx(() =>
      this.sweepExpiredLeasesInTxSync(nowIso, systemActor),
    );
  }

  async getActiveLease(cardId: string): Promise<Lease | null> {
    return this.getActiveLeaseSync(cardId);
  }

  async listLeases(filter: ListLeasesFilter = {}): Promise<Lease[]> {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.card_id !== undefined) {
      clauses.push('card_id = ?');
      params.push(filter.card_id);
    }
    if (filter.agent_id !== undefined) {
      clauses.push('agent_id = ?');
      params.push(filter.agent_id);
    }
    if (filter.status !== undefined) {
      clauses.push('status = ?');
      params.push(filter.status);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM leases ${whereClause} ORDER BY lease_token ASC`)
      .all(...params) as unknown as LeaseRow[];

    return rows.map(mapLeaseRow);
  }

  async getWorkMetrics(filter: WorkMetricsFilter = {}): Promise<WorkMetricsOutput> {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.card_id !== undefined) {
      clauses.push('id = ?');
      params.push(filter.card_id);
    }
    if (filter.department !== undefined) {
      clauses.push('department = ?');
      params.push(filter.department);
    }
    if (filter.repo !== undefined) {
      clauses.push('repo = ?');
      params.push(filter.repo);
    }
    if (filter.column !== undefined) {
      clauses.push('"column" = ?');
      params.push(filter.column);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const cardRows = (
      this.db
        .prepare(`SELECT * FROM cards ${whereClause} ORDER BY rank ASC, created_at ASC, id ASC`)
        .all(...params) as unknown as CardRow[]
    ).map(mapCardRow);

    const allSegments = this.listCardWorkSegmentsSync(filter.card_id);
    const segmentsByCard = new Map<string, CardWorkSegment[]>();
    for (const seg of allSegments) {
      if (filter.agent_id !== undefined && seg.agent_id !== filter.agent_id) {
        continue;
      }
      const list = segmentsByCard.get(seg.card_id);
      if (list) {
        list.push(seg);
      } else {
        segmentsByCard.set(seg.card_id, [seg]);
      }
    }

    const nowMs = this.now().getTime();
    const cards: CardWorkMetrics[] = [];
    let totalElapsedMs = 0;
    let totalActiveWorkMs = 0;
    let totalWaitingMs = 0;
    let completedCount = 0;
    let elapsedSampleCount = 0;
    let activeSampleCount = 0;

    for (const card of cardRows) {
      const segs = segmentsByCard.get(card.id) ?? [];
      if (filter.agent_id !== undefined && segs.length === 0) {
        continue;
      }
      const timing = this.computeTimingBreakdownSync(
        {
          started_at: card.started_at ?? null,
          completed_at: card.completed_at ?? null,
        },
        segs,
        nowMs,
      );

      if (card.completed_at !== null && card.completed_at !== undefined) {
        completedCount += 1;
      }
      if (timing.elapsed_ms !== null) {
        totalElapsedMs += timing.elapsed_ms;
        elapsedSampleCount += 1;
      }
      if ((card.started_at !== null && card.started_at !== undefined) || segs.length > 0) {
        activeSampleCount += 1;
      }
      totalActiveWorkMs += timing.active_work_ms;
      totalWaitingMs += timing.waiting_ms;

      cards.push({
        card_id: card.id,
        title: card.title,
        column: card.column,
        department: card.department,
        repo: card.repo,
        started_at: card.started_at ?? null,
        completed_at: card.completed_at ?? null,
        elapsed_ms: timing.elapsed_ms,
        active_work_ms: timing.active_work_ms,
        waiting_ms: timing.waiting_ms,
        blocked_ms: timing.blocked_ms,
        review_ms: timing.review_ms,
        waiting_input_ms: timing.waiting_input_ms,
        segments: segs,
      });
    }

    return {
      cards,
      totals: {
        card_count: cards.length,
        completed_count: completedCount,
        elapsed_ms: totalElapsedMs,
        active_work_ms: totalActiveWorkMs,
        waiting_ms: totalWaitingMs,
        avg_elapsed_ms:
          elapsedSampleCount > 0 ? Math.round(totalElapsedMs / elapsedSampleCount) : null,
        avg_active_work_ms:
          activeSampleCount > 0 ? Math.round(totalActiveWorkMs / activeSampleCount) : null,
      },
    };
  }

  // ==========================================================================
  // Receipts & Artifacts
  // ==========================================================================

  async getReceipt(id: string): Promise<Receipt | null> {
    const row = this.db
      .prepare('SELECT * FROM receipts WHERE id = ?')
      .get(id) as ReceiptRow | undefined;
    return row ? mapReceiptRow(row) : null;
  }

  async listReceipts(cardId?: string): Promise<Receipt[]> {
    const rows = cardId
      ? (this.db
          .prepare('SELECT * FROM receipts WHERE card_id = ? ORDER BY created_at ASC, id ASC')
          .all(cardId) as unknown as ReceiptRow[])
      : (this.db
          .prepare('SELECT * FROM receipts ORDER BY created_at ASC, id ASC')
          .all() as unknown as ReceiptRow[]);
    return rows.map(mapReceiptRow);
  }

  async createArtifact(
    input: CreateArtifactInput,
    actor: ActorContext,
  ): Promise<{ artifact: Artifact; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      artifact: Artifact;
      event: EventRecord;
    }>(input.idempotency_key, 'create_artifact');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        artifact: Artifact;
        event: EventRecord;
      }>(input.idempotency_key, 'create_artifact');
      if (txCached) {
        return txCached;
      }

      this.getCardOrThrowSync(input.card_id);
      const nowIso = this.nowIso();
      const id = input.id ?? createId('art');

      const inserted = this.db
        .prepare(
          `INSERT INTO artifacts (
             id, card_id, agent_id, kind, mime_type, sha256, byte_size, storage_path, label, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING *`,
        )
        .get(
          id,
          input.card_id,
          input.agent_id,
          input.kind,
          input.mime_type,
          input.sha256,
          input.byte_size,
          input.storage_path,
          input.label ?? null,
          nowIso,
        ) as unknown as Artifact;

      const artifact = mapPlainObject(inserted);
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.ARTIFACT_CREATED,
        entity_type: 'artifact',
        entity_id: artifact.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: JSON.stringify(artifact),
        payload_json: JSON.stringify({
          card_id: artifact.card_id,
          kind: artifact.kind,
          sha256: artifact.sha256,
        }),
        created_at: nowIso,
      });

      const result = { artifact, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'create_artifact',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async getArtifact(id: string): Promise<Artifact | null> {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as Artifact | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async listArtifacts(cardId?: string): Promise<Artifact[]> {
    const rows = cardId
      ? (this.db
          .prepare('SELECT * FROM artifacts WHERE card_id = ? ORDER BY created_at ASC, id ASC')
          .all(cardId) as unknown as Artifact[])
      : (this.db
          .prepare('SELECT * FROM artifacts ORDER BY created_at ASC, id ASC')
          .all() as unknown as Artifact[]);
    return rows.map(mapPlainObject);
  }

  // ==========================================================================
  // Append-Only Event Ledger & Idempotency
  // ==========================================================================

  async appendEvent(input: AppendEventInput): Promise<EventRecord> {
    return this.runInWriteTx(() => this.appendEventInTx(input));
  }

  async listEventsSince(sinceSeq: number, limit?: number): Promise<EventRecord[]> {
    return this.listEvents({
      since_seq: sinceSeq,
      ...(limit !== undefined ? { limit } : {}),
    });
  }

  async listEvents(filter: ListEventsFilter = {}): Promise<EventRecord[]> {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.since_seq !== undefined) {
      clauses.push('seq > ?');
      params.push(filter.since_seq);
    }
    if (filter.entity_type !== undefined) {
      clauses.push('entity_type = ?');
      params.push(filter.entity_type);
    }
    if (filter.entity_id !== undefined) {
      clauses.push('entity_id = ?');
      params.push(filter.entity_id);
    }
    if (filter.event_type !== undefined) {
      clauses.push('event_type = ?');
      params.push(filter.event_type);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limitClause = filter.limit !== undefined ? 'LIMIT ?' : '';
    if (filter.limit !== undefined) {
      params.push(filter.limit);
    }

    const rows = this.db
      .prepare(`SELECT * FROM events ${whereClause} ORDER BY seq ASC ${limitClause}`)
      .all(...params) as unknown as EventRecord[];

    return rows.map(mapPlainObject);
  }

  async getLatestEventSeq(): Promise<number> {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events')
      .get() as { seq: number };
    return row.seq;
  }

  async getIdempotencyRecord(
    idempotencyKey: string,
    toolName: string,
  ): Promise<IdempotencyRecord | null> {
    const row = this.db
      .prepare(
        'SELECT * FROM idempotency_keys WHERE idempotency_key = ? AND tool_name = ?',
      )
      .get(idempotencyKey, toolName) as IdempotencyRecord | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async saveIdempotencyRecord(record: SaveIdempotencyRecordInput): Promise<void> {
    this.runInWriteTx(() => {
      const createdAt = record.created_at ?? this.nowIso();
      this.db
        .prepare(
          `INSERT INTO idempotency_keys (
             idempotency_key, tool_name, actor_id, request_hash, response_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(idempotency_key) DO UPDATE SET
             tool_name = excluded.tool_name,
             actor_id = excluded.actor_id,
             request_hash = excluded.request_hash,
             response_json = excluded.response_json`,
        )
        .run(
          record.idempotency_key,
          record.tool_name,
          record.actor_id,
          record.request_hash ?? null,
          record.response_json,
          createdAt,
        );
    });
  }

  // ==========================================================================
  // Policy & Decisions
  // ==========================================================================

  async proposeDecision(
    input: ProposeDecisionRecordInput,
    actor: ActorContext,
  ): Promise<ProposeDecisionOutput> {
    const cached = this.getIdempotencyHit<ProposeDecisionOutput>(
      input.idempotency_key,
      'propose_decision',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<ProposeDecisionOutput>(
        input.idempotency_key,
        'propose_decision',
      );
      if (txCached) {
        return txCached;
      }

      const nowIso = this.nowIso();
      const id = input.id ?? createId('dec');
      const scopeTarget = input.scope_target ?? null;

      const conflictingRow = this.db
        .prepare(
          `SELECT * FROM decisions
           WHERE status = 'active'
             AND scope = ?
             AND (scope_target IS ? OR scope_target = ?)
             AND rule_kind = ?
             AND rule_key = ?
             AND rule_value <> ?
           ORDER BY created_at ASC
           LIMIT 1`,
        )
        .get(
          input.scope,
          scopeTarget,
          scopeTarget,
          input.rule_kind,
          input.rule_key,
          input.rule_value,
        ) as Decision | undefined;

      const conflictsWith = conflictingRow ? mapPlainObject(conflictingRow) : null;
      const status = conflictsWith ? 'conflict' : 'proposed';

      let conflictCardId: string | null = null;
      if (conflictsWith) {
        conflictCardId = createId('card');
        const lastRankRow = this.db
          .prepare('SELECT rank FROM cards ORDER BY rank DESC LIMIT 1')
          .get() as { rank?: string } | undefined;
        const rank = nextLexRank(lastRankRow?.rank ?? null);
        this.db
          .prepare(
            `INSERT INTO cards (
               id, title, description, "column", priority, rank,
               department, repo, branch, worktree_path, pr_url, target_release,
               semver_bump, version, reclaim_count, max_reclaims,
               tags_json, metadata_json, created_at, updated_at
             ) VALUES (?, ?, ?, 'blocked', 'P0', ?, ?, ?, NULL, NULL, NULL, NULL, 'none', 1, 0, 3, '["policy-conflict"]', ?, ?, ?)`,
          )
          .run(
            conflictCardId,
            `Policy conflict: ${input.rule_key}`,
            `Proposed decision '${input.title}' (${input.rule_value}) conflicts with active decision '${conflictsWith.title}' (${conflictsWith.rule_value}).`,
            rank,
            input.scope === 'department' ? scopeTarget : null,
            input.scope === 'repo' ? scopeTarget : null,
            JSON.stringify({
              decision_id: id,
              conflicts_with_id: conflictsWith.id,
            }),
            nowIso,
            nowIso,
          );
      }

      const inserted = this.db
        .prepare(
          `INSERT INTO decisions (
             id, title, rationale, scope, scope_target,
             rule_kind, rule_key, rule_value, status, conflicts_with_id,
             review_after, source_hash, proposed_by_actor_type, proposed_by_actor_id,
             approved_by, approved_at, version, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, ?)
           RETURNING *`,
        )
        .get(
          id,
          input.title,
          input.rationale,
          input.scope,
          scopeTarget,
          input.rule_kind,
          input.rule_key,
          input.rule_value,
          status,
          conflictsWith?.id ?? null,
          input.review_after ?? null,
          input.source_hash ?? null,
          actor.actor_type,
          actor.actor_id,
          nowIso,
          nowIso,
        ) as unknown as Decision;

      const decision = mapPlainObject(inserted);
      this.upsertAgentActivitySync(actor, { nowIso });

      const event = this.appendEventInTx({
        event_type: conflictsWith
          ? EVENT_TYPES.DECISION_CONFLICT
          : EVENT_TYPES.DECISION_PROPOSED,
        entity_type: 'decision',
        entity_id: decision.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: JSON.stringify(decision),
        payload_json: JSON.stringify({
          conflicts_with_id: conflictsWith?.id ?? null,
          conflict_card_id: conflictCardId,
        }),
        created_at: nowIso,
      });

      const result: ProposeDecisionOutput = {
        decision,
        conflicts_with: conflictsWith,
        conflict_card_id: conflictCardId,
        event_seq: event.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'propose_decision',
        actor.actor_id,
        result,
        nowIso,
      );

      return result;
    });
  }

  async getDecision(id: string): Promise<Decision | null> {
    const row = this.db
      .prepare('SELECT * FROM decisions WHERE id = ?')
      .get(id) as Decision | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async listDecisions(filter: ListDecisionsFilter = {}): Promise<Decision[]> {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.status !== undefined) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.scope !== undefined) {
      clauses.push('scope = ?');
      params.push(filter.scope);
    }
    if (filter.scope_target !== undefined) {
      clauses.push('scope_target = ?');
      params.push(filter.scope_target);
    }
    if (filter.rule_key !== undefined) {
      clauses.push('rule_key = ?');
      params.push(filter.rule_key);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM decisions ${whereClause} ORDER BY created_at ASC, id ASC`,
      )
      .all(...params) as unknown as Decision[];

    return rows.map(mapPlainObject);
  }

  async updateDecision(
    input: UpdateDecisionInput,
    actor: ActorContext,
  ): Promise<{ decision: Decision; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      decision: Decision;
      event: EventRecord;
    }>(input.idempotency_key, 'update_decision');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        decision: Decision;
        event: EventRecord;
      }>(input.idempotency_key, 'update_decision');
      if (txCached) {
        return txCached;
      }

      const existing = this.db
        .prepare('SELECT * FROM decisions WHERE id = ?')
        .get(input.id) as Decision | undefined;
      if (!existing) {
        throw notFoundError(`Decision not found: ${input.id}`, {
          decision_id: input.id,
        });
      }
      if (existing.version !== input.expected_version) {
        throw versionConflictError(
          `Decision '${input.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            decision_id: input.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const nextStatus = input.status ?? existing.status;
      const nextConflictsWithId =
        input.conflicts_with_id !== undefined
          ? input.conflicts_with_id
          : existing.conflicts_with_id;

      const updatedRow = this.db
        .prepare(
          `UPDATE decisions
           SET title = ?,
               rationale = ?,
               status = ?,
               conflicts_with_id = ?,
               review_after = ?,
               source_hash = ?,
               approved_by = ?,
               approved_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          input.title ?? existing.title,
          input.rationale ?? existing.rationale,
          nextStatus,
          nextConflictsWithId,
          input.review_after !== undefined ? input.review_after : existing.review_after,
          input.source_hash !== undefined ? input.source_hash : existing.source_hash,
          input.approved_by !== undefined ? input.approved_by : existing.approved_by,
          input.approved_at !== undefined ? input.approved_at : existing.approved_at,
          nowIso,
          input.id,
          input.expected_version,
        ) as unknown as Decision | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Decision '${input.id}' updated concurrently`, {
          decision_id: input.id,
        });
      }

      const decision = mapPlainObject(updatedRow);
      const conflictCleared =
        (existing.status === 'conflict' && nextStatus !== 'conflict') ||
        (existing.conflicts_with_id !== null && nextConflictsWithId === null);

      if (conflictCleared) {
        const conflictCards = this.db
          .prepare(
            `SELECT id, metadata_json
             FROM cards
             WHERE "column" = 'blocked'
               AND title LIKE 'Policy conflict:%'
               AND tags_json LIKE '%policy-conflict%'`,
          )
          .all() as Array<{ id: string; metadata_json: string }>;

        for (const card of conflictCards) {
          let parsedMeta: Record<string, unknown> | null = null;
          try {
            const raw = JSON.parse(card.metadata_json) as unknown;
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              parsedMeta = raw as Record<string, unknown>;
            }
          } catch {
            parsedMeta = null;
          }
          if (!parsedMeta || parsedMeta.decision_id !== decision.id) {
            continue;
          }
          this.db
            .prepare(
              `UPDATE cards
               SET "column" = 'done',
                   version = version + 1,
                   updated_at = ?
               WHERE id = ? AND "column" = 'blocked'`,
            )
            .run(nowIso, card.id);
          this.appendEventInTx({
            event_type: EVENT_TYPES.CARD_MOVED,
            entity_type: 'card',
            entity_id: card.id,
            actor,
            idempotency_key: null,
            before_json: null,
            after_json: null,
            payload_json: JSON.stringify({
              column: 'done',
              resolved_by_decision_id: decision.id,
              reason: `Policy conflict resolved (${decision.status})`,
            }),
            created_at: nowIso,
          });
        }
      }
      let eventType: string = EVENT_TYPES.DECISION_PROPOSED;
      if (nextStatus === 'active') {
        eventType = EVENT_TYPES.DECISION_APPROVED;
      } else if (nextStatus === 'retired') {
        eventType = EVENT_TYPES.DECISION_RETIRED;
      } else if (nextStatus === 'conflict') {
        eventType = EVENT_TYPES.DECISION_CONFLICT;
      }

      const event = this.appendEventInTx({
        event_type: eventType,
        entity_type: 'decision',
        entity_id: decision.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(mapPlainObject(existing)),
        after_json: JSON.stringify(decision),
        payload_json: JSON.stringify({ status: decision.status }),
        created_at: nowIso,
      });

      const result = { decision, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'update_decision',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async getPolicy(query: GetPolicyInput = {}): Promise<GetPolicyOutput> {
    const card = query.card_id ? this.getCardSync(query.card_id) : null;
    const department = query.department ?? card?.department ?? undefined;
    const repo = query.repo ?? card?.repo ?? undefined;
    const agentModel = query.agent_model;

    const active = this.listActiveDecisionsSync();
    const matched = active.filter((d) => {
      if (d.scope === 'global') {
        return true;
      }
      if (d.scope === 'department') {
        return (
          d.scope_target === null ||
          (department !== undefined && d.scope_target === department)
        );
      }
      if (d.scope === 'repo') {
        return (
          d.scope_target === null ||
          (repo !== undefined && repoTargetsMatch(d.scope_target, repo))
        );
      }
      if (d.scope === 'model') {
        return (
          d.scope_target === null ||
          (agentModel !== undefined && d.scope_target === agentModel)
        );
      }
      return false;
    });

    const rules: PolicyRuleSummary[] = matched.map((d) => ({
      id: d.id,
      title: d.title,
      scope: d.scope,
      scope_target: d.scope_target,
      rule_kind: d.rule_kind,
      rule_key: d.rule_key,
      rule_value: d.rule_value,
      status: d.status,
      review_after: d.review_after,
    }));

    const pendingDecisions = this.listPendingDecisionsSync({
      department,
      repo,
    });
    const receiptPolicy = this.getReceiptTrustPolicySync() ?? {
      allowed_modes: [...VERIFICATION_MODES],
      require_verified_for_release: false,
    };

    const sourceHash =
      rules.length > 0
        ? crypto.createHash('sha256').update(JSON.stringify(rules)).digest('hex')
        : null;

    const output: GetPolicyOutput = {
      rules,
      source_hash: sourceHash,
      truncated: false,
      pending_decisions: pendingDecisions,
      board_policy: {
        require_decision_approval_before_claim: this.isDecisionGateEnabledSync(),
        receipt_policy: receiptPolicy,
      },
    };

    if (query.max_tokens !== undefined) {
      while (output.rules.length > 0 && estimateTokens(output) > query.max_tokens) {
        output.rules.pop();
        output.truncated = true;
      }
      while (
        output.pending_decisions &&
        output.pending_decisions.length > 0 &&
        estimateTokens(output) > query.max_tokens
      ) {
        output.pending_decisions.pop();
        output.truncated = true;
      }
    }

    return output;
  }

  // ==========================================================================
  // Releases
  // ==========================================================================

  async createRelease(
    input: CreateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      release: Release;
      event: EventRecord;
    }>(input.idempotency_key, 'create_release');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        release: Release;
        event: EventRecord;
      }>(input.idempotency_key, 'create_release');
      if (txCached) {
        return txCached;
      }

      const dup = this.db
        .prepare('SELECT id FROM releases WHERE version = ?')
        .get(input.version) as { id?: string } | undefined;
      if (dup?.id) {
        throw versionConflictError(
          `Release version '${input.version}' already exists`,
          { version: input.version, existing_release_id: dup.id },
        );
      }

      const nowIso = this.nowIso();
      const id = input.id ?? createId('rel');

      const inserted = this.db
        .prepare(
          `INSERT INTO releases (
             id, version, bump, theme, status, changelog_md,
             confirmed_by, confirmed_at, tag_name, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING *`,
        )
        .get(
          id,
          input.version,
          input.bump,
          input.theme ?? '',
          input.status ?? 'planned',
          input.changelog_md ?? '',
          input.confirmed_by ?? null,
          input.confirmed_at ?? null,
          input.tag_name ?? null,
          nowIso,
          nowIso,
        ) as unknown as Release;

      const release = mapPlainObject(inserted);
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.RELEASE_CREATED,
        entity_type: 'release',
        entity_id: release.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: JSON.stringify(release),
        payload_json: JSON.stringify({ version: release.version, bump: release.bump }),
        created_at: nowIso,
      });

      const result = { release, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'create_release',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async getRelease(id: string): Promise<Release | null> {
    const row = this.db
      .prepare('SELECT * FROM releases WHERE id = ?')
      .get(id) as Release | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async listReleases(status?: ReleaseStatus): Promise<Release[]> {
    const rows = status
      ? (this.db
          .prepare('SELECT * FROM releases WHERE status = ? ORDER BY created_at ASC, id ASC')
          .all(status) as unknown as Release[])
      : (this.db
          .prepare('SELECT * FROM releases ORDER BY created_at ASC, id ASC')
          .all() as unknown as Release[]);
    return rows.map(mapPlainObject);
  }

  async updateRelease(
    input: UpdateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      release: Release;
      event: EventRecord;
    }>(input.idempotency_key, 'update_release');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        release: Release;
        event: EventRecord;
      }>(input.idempotency_key, 'update_release');
      if (txCached) {
        return txCached;
      }

      const existing = this.db
        .prepare('SELECT * FROM releases WHERE id = ?')
        .get(input.id) as Release | undefined;
      if (!existing) {
        throw notFoundError(`Release not found: ${input.id}`, {
          release_id: input.id,
        });
      }

      const nowIso = this.nowIso();
      const nextStatus = input.status ?? existing.status;

      const updatedRow = this.db
        .prepare(
          `UPDATE releases
           SET version = ?,
               bump = ?,
               theme = ?,
               status = ?,
               changelog_md = ?,
               confirmed_by = ?,
               confirmed_at = ?,
               tag_name = ?,
               updated_at = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(
          input.version ?? existing.version,
          input.bump ?? existing.bump,
          input.theme ?? existing.theme,
          nextStatus,
          input.changelog_md ?? existing.changelog_md,
          input.confirmed_by !== undefined ? input.confirmed_by : existing.confirmed_by,
          input.confirmed_at !== undefined ? input.confirmed_at : existing.confirmed_at,
          input.tag_name !== undefined ? input.tag_name : existing.tag_name,
          nowIso,
          input.id,
        ) as unknown as Release;

      const release = mapPlainObject(updatedRow);
      let eventType: string = EVENT_TYPES.RELEASE_CREATED;
      if (nextStatus === 'proposed') {
        eventType = EVENT_TYPES.RELEASE_PROPOSED;
      } else if (nextStatus === 'shipped') {
        eventType = EVENT_TYPES.RELEASE_SHIPPED;
      }

      const event = this.appendEventInTx({
        event_type: eventType,
        entity_type: 'release',
        entity_id: release.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(mapPlainObject(existing)),
        after_json: JSON.stringify(release),
        payload_json: JSON.stringify({
          version: release.version,
          status: release.status,
        }),
        created_at: nowIso,
      });

      const result = { release, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'update_release',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  // ==========================================================================
  // Departments & Agents
  // ==========================================================================

  async upsertDepartment(
    input: UpsertDepartmentInput,
    actor: ActorContext,
  ): Promise<{ department: Department; event: EventRecord }> {
    return this.runInWriteTx(() => {
      const existing = this.getDepartmentSync(input.id);
      const nowIso = this.nowIso();

      const inserted = this.db
        .prepare(
          `INSERT INTO departments (
             id, name, hue, wip_limit, model_policy_json, budget_cap_usd, room_zone_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             hue = excluded.hue,
             wip_limit = excluded.wip_limit,
             model_policy_json = excluded.model_policy_json,
             budget_cap_usd = excluded.budget_cap_usd,
             room_zone_json = excluded.room_zone_json
           RETURNING *`,
        )
        .get(
          input.id,
          input.name,
          input.hue,
          input.wip_limit ?? existing?.wip_limit ?? 0,
          input.model_policy_json ?? existing?.model_policy_json ?? '{}',
          input.budget_cap_usd !== undefined
            ? input.budget_cap_usd
            : (existing?.budget_cap_usd ?? null),
          input.room_zone_json ?? existing?.room_zone_json ?? '{}',
          existing?.created_at ?? nowIso,
        ) as unknown as Department;

      const department = mapPlainObject(inserted);
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.DEPARTMENT_UPSERTED,
        entity_type: 'department',
        entity_id: department.id,
        actor,
        before_json: existing ? JSON.stringify(existing) : null,
        after_json: JSON.stringify(department),
        payload_json: JSON.stringify({ id: department.id, wip_limit: department.wip_limit }),
        created_at: nowIso,
      });

      return { department, event };
    });
  }

  async getDepartment(id: string): Promise<Department | null> {
    return this.getDepartmentSync(id);
  }

  async listDepartments(): Promise<Department[]> {
    const rows = this.db
      .prepare('SELECT * FROM departments ORDER BY created_at ASC, id ASC')
      .all() as unknown as Department[];
    return rows.map(mapPlainObject);
  }

  async listDepartmentCapacities(): Promise<DepartmentCapacity[]> {
    this.sweepExpiredLeasesIfNeededSync();
    const departments = await this.listDepartments();
    const activeCounts = this.countActiveWorkersByDepartmentSync();
    return departments.map((dept) =>
      toDepartmentCapacity(dept, activeCounts.get(dept.id) ?? 0),
    );
  }

  async upsertAgent(
    input: UpsertAgentInput,
    actor?: ActorContext,
  ): Promise<AgentIdentity> {
    return this.runInWriteTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM agents WHERE id = ?')
        .get(input.id) as AgentRow | undefined;
      const nowIso = input.last_seen_at ?? this.nowIso();

      const resolvedRole: AgentRole | null =
        input.role !== undefined ? input.role : (existing?.role ?? null);
      const resolvedHarness: string | null =
        input.harness !== undefined ? input.harness : (existing?.harness ?? null);

      const baseAvatarConfigJson =
        input.avatar_config_json ?? existing?.avatar_config_json ?? '{}';
      const avatarConfig = parseAvatarConfigObject(baseAvatarConfigJson);
      const isOperatorSet =
        actor?.actor_type === 'user' ||
        (actor?.actor_type !== 'agent' && input.display_name !== input.id);
      const nextAvatarConfigJson = isOperatorSet
        ? JSON.stringify({ ...avatarConfig, display_name_source: 'operator' })
        : baseAvatarConfigJson;

      const row = this.db
        .prepare(
          `INSERT INTO agents (
             id, display_name, department_id, seat_id, avatar_seed,
             avatar_config_json, status, current_card_id, latest_artifact_id,
             role, harness, last_seen_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             display_name = excluded.display_name,
             department_id = excluded.department_id,
             seat_id = excluded.seat_id,
             avatar_seed = excluded.avatar_seed,
             avatar_config_json = excluded.avatar_config_json,
             status = excluded.status,
             current_card_id = excluded.current_card_id,
             latest_artifact_id = excluded.latest_artifact_id,
             role = excluded.role,
             harness = excluded.harness,
             last_seen_at = excluded.last_seen_at
           RETURNING *`,
        )
        .get(
          input.id,
          input.display_name,
          input.department_id !== undefined
            ? input.department_id
            : (existing?.department_id ?? null),
          input.seat_id !== undefined ? input.seat_id : (existing?.seat_id ?? null),
          input.avatar_seed,
          nextAvatarConfigJson,
          input.status ?? existing?.status ?? 'idle',
          input.current_card_id !== undefined
            ? input.current_card_id
            : (existing?.current_card_id ?? null),
          input.latest_artifact_id !== undefined
            ? input.latest_artifact_id
            : (existing?.latest_artifact_id ?? null),
          resolvedRole,
          resolvedHarness,
          nowIso,
        ) as unknown as AgentRow;

      const agent = rowToAgentIdentitySync(row);
      if (actor) {
        this.appendEventInTx({
          event_type: EVENT_TYPES.AGENT_UPSERTED,
          entity_type: 'agent',
          entity_id: agent.id,
          actor,
          before_json: existing ? JSON.stringify(rowToAgentIdentitySync(existing)) : null,
          after_json: JSON.stringify(agent),
          payload_json: JSON.stringify({ id: agent.id, status: agent.status }),
          created_at: nowIso,
        });
      }

      return agent;
    });
  }

  async getAgent(id: string): Promise<AgentIdentity | null> {
    const row = this.db
      .prepare('SELECT * FROM agents WHERE id = ?')
      .get(id) as AgentRow | undefined;
    return row ? rowToAgentIdentitySync(row) : null;
  }

  async listAgents(
    departmentId?: string,
    options: ListAgentsOptions = {},
  ): Promise<AgentIdentity[]> {
    const includeOffline = options.includeOffline === true;
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (departmentId !== undefined) {
      clauses.push('department_id = ?');
      params.push(departmentId);
    }
    if (!includeOffline) {
      clauses.push("status <> 'offline'");
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM agents ${whereSql} ORDER BY last_seen_at DESC, id ASC`)
      .all(...params) as unknown as AgentRow[];
    return rows.map(rowToAgentIdentitySync);
  }

  private resolveIdleTtlConfig(options?: SweepIdleAgentsOptions): {
    subagentIdleTtlSeconds: number;
    pmIdleTtlSeconds: number;
  } {
    return {
      subagentIdleTtlSeconds: resolveIdleTtlSeconds(
        options?.subagentIdleTtlSeconds ?? this.deps.subagentIdleTtlSeconds,
        'BATES_AGENT_IDLE_TTL_SECONDS',
        'BUREAUHAUS_AGENT_IDLE_TTL_SECONDS',
        DEFAULT_SUBAGENT_IDLE_TTL_SECONDS,
        'subagentIdleTtlSeconds',
      ),
      pmIdleTtlSeconds: resolveIdleTtlSeconds(
        options?.pmIdleTtlSeconds ?? this.deps.pmIdleTtlSeconds,
        'BATES_PM_IDLE_TTL_SECONDS',
        'BUREAUHAUS_PM_IDLE_TTL_SECONDS',
        DEFAULT_PM_IDLE_TTL_SECONDS,
        'pmIdleTtlSeconds',
      ),
    };
  }

  private hasStaleIdleAgentSync(
    nowIso: string,
    options?: SweepIdleAgentsOptions,
  ): boolean {
    const nowMs = Date.parse(nowIso);
    if (Number.isNaN(nowMs)) {
      return false;
    }
    const { subagentIdleTtlSeconds, pmIdleTtlSeconds } =
      this.resolveIdleTtlConfig(options);
    const subagentCutoffMs = nowMs - subagentIdleTtlSeconds * 1000;
    const pmCutoffMs = nowMs - pmIdleTtlSeconds * 1000;
    const rows = this.db
      .prepare(
        `SELECT role, last_seen_at FROM agents
         WHERE status = 'idle'
           AND current_card_id IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM leases
             WHERE leases.agent_id = agents.id AND leases.status = 'active'
           )`,
      )
      .all() as Array<{ role: AgentRole | null; last_seen_at: string }>;

    for (const row of rows) {
      const lastSeenMs = Date.parse(row.last_seen_at);
      if (Number.isNaN(lastSeenMs)) {
        continue;
      }
      const cutoffMs = row.role === 'pm' ? pmCutoffMs : subagentCutoffMs;
      if (lastSeenMs <= cutoffMs) {
        return true;
      }
    }
    return false;
  }

  private sweepIdleAgentsIfNeededSync(
    nowIso?: string,
    options?: SweepIdleAgentsOptions,
  ): SweepIdleAgentsResult | null {
    const effectiveNowIso = nowIso ?? this.nowIso();
    if (!this.hasStaleIdleAgentSync(effectiveNowIso, options)) {
      return null;
    }
    return this.runInWriteTx(() =>
      this.sweepIdleAgentsInTxSync(
        effectiveNowIso,
        DEFAULT_IDLE_AGENT_SWEEPER_ACTOR,
        options,
      ),
    );
  }

  private retireAgentRowInTx(
    existing: AgentRow,
    nowIso: string,
    actor: ActorContext,
    payload: Record<string, unknown>,
  ): { agent: AgentIdentity; event: EventRecord } {
    const updatedRow = this.db
      .prepare(
        `UPDATE agents
         SET status = 'offline'
         WHERE id = ?
         RETURNING *`,
      )
      .get(existing.id) as unknown as AgentRow;
    const beforeAgent = rowToAgentIdentitySync(existing);
    const afterAgent = rowToAgentIdentitySync(updatedRow);
    const event = this.appendEventInTx({
      event_type: EVENT_TYPES.AGENT_OFFLINE,
      entity_type: 'agent',
      entity_id: afterAgent.id,
      actor,
      before_json: JSON.stringify(beforeAgent),
      after_json: JSON.stringify(afterAgent),
      payload_json: JSON.stringify({
        id: afterAgent.id,
        previous_status: beforeAgent.status,
        status: afterAgent.status,
        last_seen_at: beforeAgent.last_seen_at,
        ...payload,
      }),
      created_at: nowIso,
    });
    return { agent: afterAgent, event };
  }

  private sweepIdleAgentsInTxSync(
    nowIso: string,
    systemActor: ActorContext,
    options?: SweepIdleAgentsOptions,
  ): SweepIdleAgentsResult {
    const nowMs = Date.parse(nowIso);
    if (Number.isNaN(nowMs)) {
      throw validationError('Invalid ISO timestamp for idle agent sweep', {
        now: nowIso,
      });
    }
    const { subagentIdleTtlSeconds, pmIdleTtlSeconds } =
      this.resolveIdleTtlConfig(options);
    const subagentCutoffMs = nowMs - subagentIdleTtlSeconds * 1000;
    const pmCutoffMs = nowMs - pmIdleTtlSeconds * 1000;

    const candidates = this.db
      .prepare(
        `SELECT * FROM agents
         WHERE status = 'idle'
           AND current_card_id IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM leases
             WHERE leases.agent_id = agents.id AND leases.status = 'active'
           )
         ORDER BY last_seen_at ASC, id ASC`,
      )
      .all() as unknown as AgentRow[];

    const retiredAgentIds: string[] = [];
    const events: EventRecord[] = [];

    for (const row of candidates) {
      const lastSeenMs = Date.parse(row.last_seen_at);
      if (Number.isNaN(lastSeenMs)) {
        continue;
      }
      const isPm = row.role === 'pm';
      const ttlSeconds = isPm ? pmIdleTtlSeconds : subagentIdleTtlSeconds;
      const cutoffMs = isPm ? pmCutoffMs : subagentCutoffMs;
      if (lastSeenMs > cutoffMs) {
        continue;
      }
      const retired = this.retireAgentRowInTx(row, nowIso, systemActor, {
        reason: 'idle_ttl_expired',
        idle_ttl_seconds: ttlSeconds,
      });
      retiredAgentIds.push(retired.agent.id);
      events.push(retired.event);
    }

    return {
      retired_agent_ids: retiredAgentIds,
      events,
    };
  }

  async sweepIdleAgents(
    now?: string,
    actor?: ActorContext,
    options?: SweepIdleAgentsOptions,
  ): Promise<SweepIdleAgentsResult> {
    const nowIso = now ?? this.nowIso();
    const systemActor = actor ?? DEFAULT_IDLE_AGENT_SWEEPER_ACTOR;
    return this.runInWriteTx(() =>
      this.sweepIdleAgentsInTxSync(nowIso, systemActor, options),
    );
  }

  async retireAgent(
    agentId: string,
    actor?: ActorContext,
  ): Promise<RetireAgentResult> {
    return this.runInWriteTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM agents WHERE id = ?')
        .get(agentId) as AgentRow | undefined;
      if (!existing) {
        throw notFoundError(`Agent '${agentId}' not found`, {
          agent_id: agentId,
        });
      }

      const activeLeaseCount = this.countActiveLeasesForAgentSync(agentId);
      if (activeLeaseCount > 0 || existing.current_card_id !== null) {
        throw alreadyClaimedError(
          `Agent '${agentId}' has an active lease or assigned card and cannot be retired`,
          {
            agent_id: agentId,
            current_card_id: existing.current_card_id,
            active_leases: activeLeaseCount,
          },
        );
      }

      if (existing.status === 'offline') {
        return {
          agent: rowToAgentIdentitySync(existing),
          event: null,
        };
      }

      const nowIso = this.nowIso();
      const effectiveActor = actor ?? DEFAULT_IDLE_AGENT_SWEEPER_ACTOR;
      return this.retireAgentRowInTx(existing, nowIso, effectiveActor, {
        reason: 'manual_retire',
      });
    });
  }

  async retireIdleAgents(
    actor?: ActorContext,
  ): Promise<RetireIdleAgentsResult> {
    return this.runInWriteTx(() => {
      const nowIso = this.nowIso();
      const effectiveActor = actor ?? DEFAULT_IDLE_AGENT_SWEEPER_ACTOR;
      const idleRows = this.db
        .prepare(
          `SELECT * FROM agents
           WHERE status = 'idle'
             AND current_card_id IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM leases
               WHERE leases.agent_id = agents.id AND leases.status = 'active'
             )
           ORDER BY last_seen_at ASC, id ASC`,
        )
        .all() as unknown as AgentRow[];

      const retiredAgentIds: string[] = [];
      const events: EventRecord[] = [];
      for (const row of idleRows) {
        const retired = this.retireAgentRowInTx(row, nowIso, effectiveActor, {
          reason: 'manual_retire_idle',
        });
        retiredAgentIds.push(retired.agent.id);
        events.push(retired.event);
      }

      return {
        retired_agent_ids: retiredAgentIds,
        events,
      };
    });
  }

  // ==========================================================================
  // Export Hash Tracking (3-way drift detection)
  // ==========================================================================

  async getExportHash(relPath: string): Promise<ExportHashRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM export_hashes WHERE rel_path = ?')
      .get(relPath) as ExportHashRecord | undefined;
    return row ? mapPlainObject(row) : null;
  }

  async listExportHashes(): Promise<ExportHashRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM export_hashes ORDER BY rel_path ASC')
      .all() as unknown as ExportHashRecord[];
    return rows.map(mapPlainObject);
  }

  async setExportHash(record: ExportHashRecord): Promise<void> {
    this.runInWriteTx(() => {
      this.db
        .prepare(
          `INSERT INTO export_hashes (rel_path, sha256, entity_type, entity_id, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(rel_path) DO UPDATE SET
             sha256 = excluded.sha256,
             entity_type = excluded.entity_type,
             entity_id = excluded.entity_id,
             updated_at = excluded.updated_at`,
        )
        .run(
          record.rel_path,
          record.sha256,
          record.entity_type,
          record.entity_id,
          record.updated_at,
        );
    });
  }

  async deleteExportHash(relPath: string): Promise<void> {
    this.runInWriteTx(() => {
      this.db.prepare('DELETE FROM export_hashes WHERE rel_path = ?').run(relPath);
    });
  }

  // ==========================================================================
  // Kanvas Groups, Proposals, Ask Interrupts & Task Notes (Migration 006)
  // ==========================================================================

  private insertTaskNoteRowInTx(params: {
    id?: string | undefined;
    card_id: string;
    author_type: ActorContext['actor_type'];
    author_id: string;
    kind: TaskNoteKind;
    body: string;
    attachment_ids: readonly string[];
    created_at: string;
  }): TaskNote {
    const noteId = params.id ?? createId('note');
    const row = this.db
      .prepare(
        `INSERT INTO task_notes (
           id, card_id, author_type, author_id, kind, body, attachment_ids_json, created_at, edited_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
         RETURNING *`,
      )
      .get(
        noteId,
        params.card_id,
        params.author_type,
        params.author_id,
        params.kind,
        params.body,
        JSON.stringify(params.attachment_ids),
        params.created_at,
      ) as unknown as TaskNoteRow;
    return mapTaskNoteRow(row);
  }

  private clearWaitingForHumanInTx(cardId: string, nowIso: string): void {
    this.db
      .prepare(
        `UPDATE cards
         SET waiting_for_human = 0,
             question_text = NULL,
             asked_at = NULL,
             asked_by = NULL,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND waiting_for_human = 1`,
      )
      .run(nowIso, cardId);

    const activeLease = this.getActiveLeaseSync(cardId);
    const openSeg = this.getOpenWorkSegmentSync(cardId);
    if (activeLease && openSeg?.kind === 'waiting_input') {
      this.applyWorkStateTransitionInTx({
        cardId,
        agentId: activeLease.agent_id,
        sessionId: activeLease.session_id,
        leaseToken: activeLease.lease_token,
        workState: 'working',
        nowIso,
        note: 'Human reply received',
      });
    }
  }

  async createGroup(
    input: CreateGroupInput,
    actor: ActorContext,
  ): Promise<{ group: Group; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{ group: Group; event: EventRecord }>(
      input.idempotency_key,
      'create_group',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{ group: Group; event: EventRecord }>(
        input.idempotency_key,
        'create_group',
      );
      if (txCached) {
        return txCached;
      }
      const nowIso = this.nowIso();
      const result = this.createGroupInTx(input, actor, nowIso);
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'create_group',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async getGroup(idOrPrefix: string): Promise<Group | null> {
    const row = this.resolveGroupRowSync(idOrPrefix);
    return row ? mapGroupRow(row) : null;
  }

  async listGroups(): Promise<Group[]> {
    const rows = this.db
      .prepare('SELECT * FROM groups ORDER BY position ASC, id ASC')
      .all() as unknown as GroupRow[];
    return rows.map(mapGroupRow);
  }

  async updateGroup(
    input: UpdateGroupInput,
    actor: ActorContext,
  ): Promise<{ group: Group; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{ group: Group; event: EventRecord }>(
      input.idempotency_key,
      'update_group',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{ group: Group; event: EventRecord }>(
        input.idempotency_key,
        'update_group',
      );
      if (txCached) {
        return txCached;
      }

      const existingRow = this.db
        .prepare('SELECT * FROM groups WHERE id = ?')
        .get(input.id) as GroupRow | undefined;
      if (!existingRow) {
        throw notFoundError(`Group not found: ${input.id}`, { group_id: input.id });
      }
      const beforeGroup = mapGroupRow(existingRow);

      let nextName = beforeGroup.name;
      if (input.name !== undefined) {
        const trimmed = input.name.trim();
        if (trimmed.length === 0) {
          throw validationError('Group name must be non-empty');
        }
        nextName = trimmed;
      }

      let nextPrefix = beforeGroup.prefix;
      if (input.prefix !== undefined) {
        const parsedPrefix = GroupPrefixSchema.safeParse(input.prefix);
        if (!parsedPrefix.success) {
          throw validationError(
            parsedPrefix.error.issues[0]?.message ?? 'Invalid group prefix',
            { prefix: input.prefix },
          );
        }
        nextPrefix = parsedPrefix.data;
        if (nextPrefix !== beforeGroup.prefix) {
          const conflict = this.db
            .prepare('SELECT id FROM groups WHERE UPPER(prefix) = UPPER(?) AND id <> ?')
            .get(nextPrefix, beforeGroup.id) as { id: string } | undefined;
          if (conflict) {
            throw validationError(`Group prefix '${nextPrefix}' already exists`, {
              prefix: nextPrefix,
              existing_group_id: conflict.id,
            });
          }
        }
      }

      const nextColor = input.color !== undefined ? input.color : beforeGroup.color;
      const nextPosition = input.position ?? beforeGroup.position;
      if (!Number.isInteger(nextPosition) || nextPosition < 0) {
        throw validationError('Group position must be an integer >= 0', {
          position: nextPosition,
        });
      }

      const nowIso = this.nowIso();
      const updatedRow = this.db
        .prepare(
          `UPDATE groups
           SET name = ?, prefix = ?, color = ?, position = ?, updated_at = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(
          nextName,
          nextPrefix,
          nextColor,
          nextPosition,
          nowIso,
          beforeGroup.id,
        ) as unknown as GroupRow;

      if (nextPrefix !== beforeGroup.prefix) {
        const groupCards = this.db
          .prepare(
            'SELECT id, display_seq FROM cards WHERE group_id = ? AND display_seq IS NOT NULL',
          )
          .all(beforeGroup.id) as Array<{ id: string; display_seq: number }>;
        const updateDisplayIdStmt = this.db.prepare(
          'UPDATE cards SET display_id = ?, updated_at = ? WHERE id = ?',
        );
        for (const c of groupCards) {
          updateDisplayIdStmt.run(
            formatDisplayId(nextPrefix, c.display_seq),
            nowIso,
            c.id,
          );
        }
      }

      const afterGroup = mapGroupRow(updatedRow);
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.GROUP_UPDATED,
        entity_type: 'group',
        entity_id: afterGroup.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(beforeGroup),
        after_json: JSON.stringify(afterGroup),
        payload_json: JSON.stringify({ group: afterGroup }),
        created_at: nowIso,
      });

      const result = { group: afterGroup, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'update_group',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async reorderGroupCards(
    input: ReorderGroupCardsInput,
    actor: ActorContext,
  ): Promise<{ cards: Card[]; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{ cards: Card[]; event: EventRecord }>(
      input.idempotency_key,
      'reorder_group_cards',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{ cards: Card[]; event: EventRecord }>(
        input.idempotency_key,
        'reorder_group_cards',
      );
      if (txCached) {
        return txCached;
      }

      if (new Set(input.card_ids).size !== input.card_ids.length) {
        throw validationError('card_ids must not contain duplicates');
      }
      if (input.group_id !== null) {
        const groupRow = this.resolveGroupRowSync(input.group_id);
        if (!groupRow) {
          throw notFoundError(`Group not found: ${input.group_id}`, {
            group_id: input.group_id,
          });
        }
      }

      const targetGroupId =
        input.group_id === null
          ? null
          : this.resolveGroupRowSync(input.group_id)!.id;

      for (const cardId of input.card_ids) {
        const row = this.getCardRowOrThrowSync(cardId);
        if (row.group_id !== targetGroupId) {
          throw validationError(
            `Card '${cardId}' belongs to group '${row.group_id ?? 'none'}', expected '${targetGroupId ?? 'none'}'`,
            {
              card_id: cardId,
              actual_group_id: row.group_id,
              expected_group_id: targetGroupId,
            },
          );
        }
      }

      const allGroupRows = (
        targetGroupId === null
          ? this.db
              .prepare(
                'SELECT * FROM cards WHERE group_id IS NULL ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all()
          : this.db
              .prepare(
                'SELECT * FROM cards WHERE group_id = ? ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all(targetGroupId)
      ) as unknown as CardRow[];

      const explicitSet = new Set(input.card_ids);
      const remainingIds = allGroupRows
        .map((r) => r.id)
        .filter((id) => !explicitSet.has(id));
      const finalOrder = [...input.card_ids, ...remainingIds];

      const nowIso = this.nowIso();
      const updateOrderStmt = this.db.prepare(
        `UPDATE cards
         SET manual_order = ?,
             version = version + 1,
             updated_at = ?
         WHERE id = ?`,
      );
      const byId = new Map(allGroupRows.map((r) => [r.id, r]));
      for (let i = 0; i < finalOrder.length; i += 1) {
        const id = finalOrder[i]!;
        const existing = byId.get(id);
        if (existing && existing.manual_order !== i) {
          updateOrderStmt.run(i, nowIso, id);
        }
      }

      const reorderedRows = (
        targetGroupId === null
          ? this.db
              .prepare(
                'SELECT * FROM cards WHERE group_id IS NULL ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all()
          : this.db
              .prepare(
                'SELECT * FROM cards WHERE group_id = ? ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all(targetGroupId)
      ) as unknown as CardRow[];
      const cards = this.enrichCardsSync(reorderedRows.map(mapCardRow));

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.GROUP_UPDATED,
        entity_type: targetGroupId !== null ? 'group' : 'board',
        entity_id: targetGroupId ?? 'default',
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          action: 'reorder_group_cards',
          group_id: targetGroupId,
          card_ids: finalOrder,
        }),
        created_at: nowIso,
      });

      const result = { cards, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'reorder_group_cards',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async proposeTask(
    input: ProposeTaskInput,
    actor: ActorContext,
  ): Promise<CreateCardResult> {
    return this.createCard({ ...input, column: 'backlog' }, actor);
  }

  async batchPropose(
    input: BatchProposeInput,
    actor: ActorContext,
  ): Promise<BatchProposeResult> {
    const cached = this.getIdempotencyHit<BatchProposeResult>(
      input.idempotency_key,
      'batch_propose',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<BatchProposeResult>(
        input.idempotency_key,
        'batch_propose',
      );
      if (txCached) {
        return txCached;
      }

      const nowIso = this.nowIso();
      const createdGroups: Group[] = [];
      const createdCards: Card[] = [];
      const events: EventRecord[] = [];

      for (const groupInput of input.groups ?? []) {
        const res = this.createGroupInTx(groupInput, actor, nowIso);
        createdGroups.push(res.group);
        events.push(res.event);
      }

      for (const taskInput of input.tasks) {
        const res = this.createCardInTx(
          { ...taskInput, column: 'backlog' },
          actor,
          nowIso,
        );
        createdCards.push(res.card);
        events.push(res.event);
      }

      const result: BatchProposeResult = {
        groups: createdGroups,
        cards: createdCards,
        events,
      };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'batch_propose',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  private approveProposalRowInTx(
    existing: Card,
    clearRequiresApproval: boolean,
    actor: ActorContext,
    nowIso: string,
    idempotencyKey?: string,
  ): UpdateCardResult {
    if (existing.column !== 'backlog') {
      throw policyDeniedError(
        `Card '${existing.id}' in column '${existing.column}' is not a pending proposal ('backlog')`,
        { card_id: existing.id, column: existing.column },
      );
    }

    let nextMetadataJson = existing.metadata_json;
    if (clearRequiresApproval) {
      const meta = parseCardMetadataObject(existing.metadata_json);
      if ('requires_approval' in meta) {
        delete meta.requires_approval;
        nextMetadataJson = JSON.stringify(meta);
      }
    }

    const updatedRow = this.db
      .prepare(
        `UPDATE cards
         SET "column" = 'ready',
             metadata_json = ?,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND version = ?
         RETURNING *`,
      )
      .get(nextMetadataJson, nowIso, existing.id, existing.version) as
      | CardRow
      | undefined;

    if (!updatedRow) {
      throw versionConflictError(`Card '${existing.id}' updated concurrently`, {
        card_id: existing.id,
      });
    }

    const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
    const event = this.appendEventInTx({
      event_type: EVENT_TYPES.PROPOSAL_APPROVED,
      entity_type: 'card',
      entity_id: afterCard.id,
      actor,
      idempotency_key: idempotencyKey ?? null,
      before_json: JSON.stringify(existing),
      after_json: JSON.stringify(afterCard),
      payload_json: JSON.stringify({
        from_column: 'backlog',
        to_column: 'ready',
        cleared_requires_approval: clearRequiresApproval,
      }),
      created_at: nowIso,
    });

    return { card: afterCard, event };
  }

  async approveProposal(
    input: ApproveProposalInput,
    actor: ActorContext,
  ): Promise<UpdateCardResult> {
    if (actor.actor_type !== 'user') {
      throw policyDeniedError('Only a human user can approve proposed tasks', {
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
      });
    }

    const cached = this.getIdempotencyHit<UpdateCardResult>(
      input.idempotency_key,
      'approve_proposal',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<UpdateCardResult>(
        input.idempotency_key,
        'approve_proposal',
      );
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        existing.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${existing.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            card_id: existing.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const result = this.approveProposalRowInTx(
        existing,
        input.clear_requires_approval === true,
        actor,
        nowIso,
        input.idempotency_key,
      );
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'approve_proposal',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async approveAllProposals(
    input: ApproveAllProposalsInput | undefined,
    actor: ActorContext,
  ): Promise<{ cards: Card[]; count: number; events: EventRecord[] }> {
    if (actor.actor_type !== 'user') {
      throw policyDeniedError('Only a human user can approve proposed tasks', {
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
      });
    }

    const cached = this.getIdempotencyHit<{
      cards: Card[];
      count: number;
      events: EventRecord[];
    }>(input?.idempotency_key, 'approve_all_proposals');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        cards: Card[];
        count: number;
        events: EventRecord[];
      }>(input?.idempotency_key, 'approve_all_proposals');
      if (txCached) {
        return txCached;
      }

      let resolvedGroupId: string | undefined;
      if (input?.group_id !== undefined) {
        const groupRow = this.resolveGroupRowSync(input.group_id);
        if (!groupRow) {
          throw notFoundError(`Group not found: ${input.group_id}`, {
            group_id: input.group_id,
          });
        }
        resolvedGroupId = groupRow.id;
      }

      const proposalRows = (
        resolvedGroupId !== undefined
          ? this.db
              .prepare(
                'SELECT * FROM cards WHERE "column" = \'backlog\' AND group_id = ? ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all(resolvedGroupId)
          : this.db
              .prepare(
                'SELECT * FROM cards WHERE "column" = \'backlog\' ORDER BY manual_order ASC, rank ASC, created_at ASC, id ASC',
              )
              .all()
      ) as unknown as CardRow[];

      const nowIso = this.nowIso();
      const cards: Card[] = [];
      const events: EventRecord[] = [];
      const clearRequiresApproval = input?.clear_requires_approval === true;

      for (const row of proposalRows) {
        const existing = this.enrichCardSync(mapCardRow(row));
        const res = this.approveProposalRowInTx(
          existing,
          clearRequiresApproval,
          actor,
          nowIso,
        );
        cards.push(res.card);
        events.push(res.event);
      }

      const result = { cards, count: cards.length, events };
      this.saveIdempotencyInTx(
        input?.idempotency_key,
        'approve_all_proposals',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async withdrawProposal(
    input: WithdrawProposalInput,
    actor: ActorContext,
  ): Promise<{ withdrawn: true; card_id: string; event: EventRecord }> {
    const cached = this.getIdempotencyHit<{
      withdrawn: true;
      card_id: string;
      event: EventRecord;
    }>(input.idempotency_key, 'withdraw_proposal');
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<{
        withdrawn: true;
        card_id: string;
        event: EventRecord;
      }>(input.idempotency_key, 'withdraw_proposal');
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        existing.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${existing.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            card_id: existing.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      if (existing.column !== 'backlog') {
        throw policyDeniedError(
          `Card '${existing.id}' cannot be withdrawn after approval (column '${existing.column}')`,
          { card_id: existing.id, column: existing.column },
        );
      }

      const activeLease = this.getActiveLeaseSync(existing.id);
      if (
        (activeLease !== null || (existing.started_by !== null && existing.started_by !== undefined)) &&
        actor.actor_type !== 'user'
      ) {
        throw policyDeniedError(
          `Proposal '${existing.id}' has already been started or claimed and can only be withdrawn by a user`,
          {
            card_id: existing.id,
            started_by: existing.started_by ?? null,
            active_agent_id: activeLease?.agent_id ?? null,
          },
        );
      }

      const nowIso = this.nowIso();
      this.db
        .prepare(
          `UPDATE agents
           SET status = 'idle', current_card_id = NULL, last_seen_at = ?
           WHERE current_card_id = ?`,
        )
        .run(nowIso, existing.id);

      const info = this.db
        .prepare('DELETE FROM cards WHERE id = ? AND version = ?')
        .run(existing.id, existing.version);
      if (info.changes === 0) {
        throw versionConflictError(
          `Card '${existing.id}' updated or withdrawn concurrently`,
          { card_id: existing.id },
        );
      }

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.PROPOSAL_WITHDRAWN,
        entity_type: 'card',
        entity_id: existing.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(existing),
        after_json: null,
        payload_json: JSON.stringify({ id: existing.id }),
        created_at: nowIso,
      });

      const result: { withdrawn: true; card_id: string; event: EventRecord } = {
        withdrawn: true,
        card_id: existing.id,
        event,
      };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'withdraw_proposal',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async askHuman(
    input: AskHumanInput,
    actor: ActorContext,
  ): Promise<AskHumanResult> {
    const trimmedQuestion = input.question.trim();
    if (trimmedQuestion.length === 0) {
      throw validationError('Question must be non-empty', { card_id: input.card_id });
    }

    const cached = this.getIdempotencyHit<AskHumanResult>(
      input.idempotency_key,
      'ask_human',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<AskHumanResult>(
        input.idempotency_key,
        'ask_human',
      );
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        existing.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${existing.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            card_id: existing.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      const nowIso = this.nowIso();
      if (input.lease_token !== undefined) {
        this.validateActiveLeaseRowTokenSync(
          existing.id,
          input.lease_token,
          actor.actor_id,
          nowIso,
        );
      }

      const attachmentIds = input.attachment_ids ?? [];
      for (const artifactId of attachmentIds) {
        this.ensureArtifactExistsSync(artifactId);
      }

      const askedBy = input.asked_by ?? actor.actor_id;
      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET waiting_for_human = 1,
               question_text = ?,
               asked_at = ?,
               asked_by = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          trimmedQuestion,
          nowIso,
          askedBy,
          nowIso,
          existing.id,
          existing.version,
        ) as unknown as CardRow | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Card '${existing.id}' updated concurrently`, {
          card_id: existing.id,
        });
      }

      const note = this.insertTaskNoteRowInTx({
        card_id: existing.id,
        author_type: actor.actor_type,
        author_id: askedBy,
        kind: 'question',
        body: trimmedQuestion,
        attachment_ids: attachmentIds,
        created_at: nowIso,
      });

      const activeLease = this.getActiveLeaseSync(existing.id);
      if (activeLease) {
        this.applyWorkStateTransitionInTx({
          cardId: existing.id,
          agentId: activeLease.agent_id,
          sessionId: activeLease.session_id,
          leaseToken: activeLease.lease_token,
          workState: 'waiting_for_input',
          nowIso,
          note: trimmedQuestion,
        });
      }

      const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      this.upsertAgentActivitySync(actor, { nowIso });

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.TASK_ASKED,
        entity_type: 'card',
        entity_id: existing.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(existing),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          question: trimmedQuestion,
          asked_by: askedBy,
          asked_at: nowIso,
          note_id: note.id,
        }),
        created_at: nowIso,
      });

      const result: AskHumanResult = { card: afterCard, note, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'ask_human',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async createTaskNote(
    input: CreateTaskNoteInput,
    actor: ActorContext,
  ): Promise<CreateTaskNoteResult> {
    const trimmedBody = input.body.trim();
    if (trimmedBody.length === 0) {
      throw validationError('Task note body must be non-empty', {
        card_id: input.card_id,
      });
    }
    const kind: TaskNoteKind = input.kind ?? 'note';
    if (!TaskNoteKindSchema.safeParse(kind).success) {
      throw validationError(`Invalid task note kind: ${String(kind)}`, { kind });
    }

    const cached = this.getIdempotencyHit<CreateTaskNoteResult>(
      input.idempotency_key,
      'create_task_note',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<CreateTaskNoteResult>(
        input.idempotency_key,
        'create_task_note',
      );
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.card_id);
      const nowIso = this.nowIso();
      const attachmentIds = input.attachment_ids ?? [];
      for (const artifactId of attachmentIds) {
        this.ensureArtifactExistsSync(artifactId);
      }

      const note = this.insertTaskNoteRowInTx({
        id: input.id,
        card_id: existing.id,
        author_type: actor.actor_type,
        author_id: actor.actor_id,
        kind,
        body: trimmedBody,
        attachment_ids: attachmentIds,
        created_at: nowIso,
      });

      if (kind !== 'question' && existing.waiting_for_human) {
        this.clearWaitingForHumanInTx(existing.id, nowIso);
      }

      const updatedCard = this.getCardOrThrowSync(existing.id);
      this.upsertAgentActivitySync(actor, { nowIso });

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.TASK_NOTE_CREATED,
        entity_type: 'task_note',
        entity_id: note.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: null,
        after_json: JSON.stringify(note),
        payload_json: JSON.stringify({
          card_id: existing.id,
          kind: note.kind,
          note,
          cleared_waiting_for_human:
            kind !== 'question' && existing.waiting_for_human === true,
        }),
        created_at: nowIso,
      });

      const result: CreateTaskNoteResult = {
        note,
        card: updatedCard,
        event,
      };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'create_task_note',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async updateTaskNote(
    input: UpdateTaskNoteInput,
    actor: ActorContext,
  ): Promise<UpdateTaskNoteResult> {
    const trimmedBody = input.body.trim();
    if (trimmedBody.length === 0) {
      throw validationError('Task note body must be non-empty', {
        note_id: input.id,
      });
    }
    if (input.kind !== undefined && !TaskNoteKindSchema.safeParse(input.kind).success) {
      throw validationError(`Invalid task note kind: ${String(input.kind)}`, {
        kind: input.kind,
      });
    }

    const cached = this.getIdempotencyHit<UpdateTaskNoteResult>(
      input.idempotency_key,
      'update_task_note',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<UpdateTaskNoteResult>(
        input.idempotency_key,
        'update_task_note',
      );
      if (txCached) {
        return txCached;
      }

      const existingRow = this.db
        .prepare('SELECT * FROM task_notes WHERE id = ?')
        .get(input.id) as TaskNoteRow | undefined;
      if (!existingRow) {
        throw notFoundError(`Task note not found: ${input.id}`, {
          note_id: input.id,
        });
      }
      const beforeNote = mapTaskNoteRow(existingRow);

      if (actor.actor_type === 'agent' && beforeNote.author_type === 'user') {
        throw policyDeniedError(
          `Agent '${actor.actor_id}' cannot edit a human-authored task note`,
          { note_id: beforeNote.id },
        );
      }

      const attachmentIds = input.attachment_ids ?? beforeNote.attachment_ids;
      for (const artifactId of attachmentIds) {
        this.ensureArtifactExistsSync(artifactId);
      }

      const nowIso = this.nowIso();
      const nextKind = input.kind ?? beforeNote.kind;
      const updatedRow = this.db
        .prepare(
          `UPDATE task_notes
           SET body = ?,
               kind = ?,
               attachment_ids_json = ?,
               edited_at = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(
          trimmedBody,
          nextKind,
          JSON.stringify(attachmentIds),
          nowIso,
          beforeNote.id,
        ) as unknown as TaskNoteRow;

      const afterNote = mapTaskNoteRow(updatedRow);
      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.TASK_NOTE_UPDATED,
        entity_type: 'task_note',
        entity_id: afterNote.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(beforeNote),
        after_json: JSON.stringify(afterNote),
        payload_json: JSON.stringify({
          card_id: afterNote.card_id,
          note: afterNote,
        }),
        created_at: nowIso,
      });

      const result: UpdateTaskNoteResult = { note: afterNote, event };
      this.saveIdempotencyInTx(
        input.idempotency_key,
        'update_task_note',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  async deleteTaskNote(
    id: string,
    actor: ActorContext,
  ): Promise<DeleteTaskNoteResult> {
    return this.runInWriteTx(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM task_notes WHERE id = ?')
        .get(id) as TaskNoteRow | undefined;
      if (!existingRow) {
        throw notFoundError(`Task note not found: ${id}`, { note_id: id });
      }
      const beforeNote = mapTaskNoteRow(existingRow);

      if (actor.actor_type === 'agent' && beforeNote.author_type === 'user') {
        throw policyDeniedError(
          `Agent '${actor.actor_id}' cannot delete a human-authored task note`,
          { note_id: beforeNote.id },
        );
      }

      const nowIso = this.nowIso();
      this.db.prepare('DELETE FROM task_notes WHERE id = ?').run(beforeNote.id);

      const event = this.appendEventInTx({
        event_type: EVENT_TYPES.TASK_NOTE_DELETED,
        entity_type: 'task_note',
        entity_id: beforeNote.id,
        actor,
        before_json: JSON.stringify(beforeNote),
        after_json: null,
        payload_json: JSON.stringify({
          id: beforeNote.id,
          card_id: beforeNote.card_id,
        }),
        created_at: nowIso,
      });

      return {
        deleted: true,
        id: beforeNote.id,
        card_id: beforeNote.card_id,
        event,
      };
    });
  }

  async listTaskNotes(cardId: string, kind?: TaskNoteKind): Promise<TaskNote[]> {
    this.getCardOrThrowSync(cardId);
    const rows = (
      kind !== undefined
        ? this.db
            .prepare(
              'SELECT * FROM task_notes WHERE card_id = ? AND kind = ? ORDER BY created_at ASC, rowid ASC',
            )
            .all(cardId, kind)
        : this.db
            .prepare(
              'SELECT * FROM task_notes WHERE card_id = ? ORDER BY created_at ASC, rowid ASC',
            )
            .all(cardId)
    ) as unknown as TaskNoteRow[];
    return rows.map(mapTaskNoteRow);
  }

  async solveYoloSubgraph(): Promise<YoloGraphSolution> {
    return this.solveYoloSubgraphSync();
  }

  async setYoloMode(
    input: SetYoloModeInput,
    actor: ActorContext,
  ): Promise<SetYoloModeResult> {
    if (actor.actor_type !== 'user') {
      throw policyDeniedError('Only a human user can configure YOLO mode on tasks', {
        card_id: input.card_id,
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        yolo_mode: input.yolo_mode,
      });
    }

    const parsedYolo = YoloModeSchema.safeParse(input.yolo_mode);
    if (!parsedYolo.success) {
      throw validationError(`Invalid yolo_mode: ${String(input.yolo_mode)}`, {
        yolo_mode: input.yolo_mode,
      });
    }

    const cached = this.getIdempotencyHit<SetYoloModeResult>(
      input.idempotency_key,
      'set_yolo_mode',
    );
    if (cached) {
      return cached;
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<SetYoloModeResult>(
        input.idempotency_key,
        'set_yolo_mode',
      );
      if (txCached) {
        return txCached;
      }

      const existing = this.getCardOrThrowSync(input.card_id);
      if (
        input.expected_version !== undefined &&
        existing.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${existing.id}' version mismatch: expected ${input.expected_version}, actual ${existing.version}`,
          {
            card_id: existing.id,
            expected_version: input.expected_version,
            actual_version: existing.version,
          },
        );
      }

      if (
        input.yolo_mode !== 'off' &&
        (existing.column === 'done' || existing.column === 'archived')
      ) {
        throw policyDeniedError(
          `Cannot enable yolo_mode '${input.yolo_mode}' on card '${existing.id}' in column '${existing.column}'`,
          {
            card_id: existing.id,
            column: existing.column,
            yolo_mode: input.yolo_mode,
          },
        );
      }

      const nowIso = this.nowIso();
      const events: EventRecord[] = [];
      const approvedIds: string[] = [];
      const clearedYoloCardIds: string[] = [];

      let targetBefore = existing;
      if (input.yolo_mode === 'yolo' && targetBefore.column === 'backlog') {
        const approvedTarget = this.approveProposalRowInTx(
          targetBefore,
          false,
          actor,
          nowIso,
        );
        targetBefore = approvedTarget.card;
        approvedIds.push(targetBefore.id);
        events.push(approvedTarget.event);
      }

      if ((targetBefore.yolo_mode ?? 'off') !== input.yolo_mode) {
        const updatedTargetRow = this.db
          .prepare(
            `UPDATE cards
             SET yolo_mode = ?,
                 version = version + 1,
                 updated_at = ?
             WHERE id = ? AND version = ?
             RETURNING *`,
          )
          .get(
            input.yolo_mode,
            nowIso,
            targetBefore.id,
            targetBefore.version,
          ) as unknown as CardRow | undefined;

        if (!updatedTargetRow) {
          throw versionConflictError(`Card '${targetBefore.id}' updated concurrently`, {
            card_id: targetBefore.id,
          });
        }

        const afterTarget = this.enrichCardSync(mapCardRow(updatedTargetRow));
        const yoloEvent = this.appendEventInTx({
          event_type: EVENT_TYPES.CARD_UPDATED,
          entity_type: 'card',
          entity_id: afterTarget.id,
          actor,
          idempotency_key: input.idempotency_key ?? null,
          before_json: JSON.stringify(targetBefore),
          after_json: JSON.stringify(afterTarget),
          payload_json: JSON.stringify({
            action: 'set_yolo_mode',
            yolo_mode: input.yolo_mode,
            previous_yolo_mode: targetBefore.yolo_mode ?? 'off',
          }),
          created_at: nowIso,
        });
        events.push(yoloEvent);
      }

      if (input.yolo_mode === 'yolo' || input.yolo_mode === 'yolo_before') {
        const allDeps = this.listAllDependenciesSync();
        const depsByCard = new Map<string, string[]>();
        for (const dep of allDeps) {
          const list = depsByCard.get(dep.card_id);
          if (list) {
            list.push(dep.depends_on_id);
          } else {
            depsByCard.set(dep.card_id, [dep.depends_on_id]);
          }
        }

        const visited = new Set<string>([existing.id]);
        const stack = [...(depsByCard.get(existing.id) ?? [])];
        while (stack.length > 0) {
          const ancId = stack.pop()!;
          if (visited.has(ancId)) {
            continue;
          }
          visited.add(ancId);

          let ancCard = this.getCardSync(ancId);
          if (!ancCard || ancCard.column === 'done' || ancCard.column === 'archived') {
            continue;
          }

          if (ancCard.yolo_mode === 'yolo_before') {
            // Respect upstream stop boundaries: never auto-approve or strip yolo_before.
            if (ancCard.column !== 'backlog') {
              for (const parentId of depsByCard.get(ancId) ?? []) {
                if (!visited.has(parentId)) {
                  stack.push(parentId);
                }
              }
            }
            continue;
          }

          for (const parentId of depsByCard.get(ancId) ?? []) {
            if (!visited.has(parentId)) {
              stack.push(parentId);
            }
          }

          if (ancCard.column === 'backlog') {
            const approvedAnc = this.approveProposalRowInTx(
              ancCard,
              false,
              actor,
              nowIso,
            );
            ancCard = approvedAnc.card;
            approvedIds.push(ancCard.id);
            events.push(approvedAnc.event);
          }

          if (ancCard.yolo_mode === 'yolo') {
            const clearedRow = this.db
              .prepare(
                `UPDATE cards
                 SET yolo_mode = 'off',
                     version = version + 1,
                     updated_at = ?
                 WHERE id = ? AND version = ?
                 RETURNING *`,
              )
              .get(nowIso, ancCard.id, ancCard.version) as unknown as
              | CardRow
              | undefined;
            if (!clearedRow) {
              throw versionConflictError(`Card '${ancCard.id}' updated concurrently`, {
                card_id: ancCard.id,
              });
            }
            const clearedCard = this.enrichCardSync(mapCardRow(clearedRow));
            clearedYoloCardIds.push(clearedCard.id);
            events.push(
              this.appendEventInTx({
                event_type: EVENT_TYPES.CARD_UPDATED,
                entity_type: 'card',
                entity_id: clearedCard.id,
                actor,
                idempotency_key: null,
                before_json: JSON.stringify(ancCard),
                after_json: JSON.stringify(clearedCard),
                payload_json: JSON.stringify({
                  action: 'clear_inner_yolo_mode',
                  covered_by_card_id: existing.id,
                }),
                created_at: nowIso,
              }),
            );
          }
        }
      }

      const finalCard = this.getCardOrThrowSync(existing.id);
      const approvedCards = approvedIds.map((id) => this.getCardOrThrowSync(id));
      const result: SetYoloModeResult = {
        card: finalCard,
        approved_cards: approvedCards,
        cleared_yolo_card_ids: clearedYoloCardIds,
        events,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'set_yolo_mode',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }

  private async evaluatePolicyNonThrowingForYolo(
    actor: ActorContext,
    card: Card,
    receipt: ReceiptSubmission,
    verification: ReceiptVerificationResult | undefined,
  ): Promise<string | null> {
    if (!this.deps.policy_evaluator) {
      return null;
    }
    const dept = card.department ? this.getDepartmentSync(card.department) : null;
    const ctx: AdmissionContext = {
      action: 'complete_task',
      actor,
      card,
      active_decisions: this.listActiveDecisionsSync(),
      department: dept,
      receipt,
      ...(verification !== undefined ? { verification } : {}),
    };
    try {
      const decision = await this.deps.policy_evaluator.evaluate(ctx);
      if (!decision.allowed) {
        return decision.reason ?? `Policy denied auto-completion on card '${card.id}'`;
      }
      return null;
    } catch (err) {
      if (isBatesError(err)) {
        return err.message;
      }
      throw err;
    }
  }

  private findReachedStopBeforeIdsSync(completedCardId: string): string[] {
    const allCardRows = this.db
      .prepare('SELECT id, "column", yolo_mode FROM cards')
      .all() as unknown as YoloCardRef[];
    const allDeps = this.listAllDependenciesSync();
    const cardsById = new Map<string, Pick<Card, 'id' | 'column'>>(
      allCardRows.map((c) => [c.id, c]),
    );
    const reached: string[] = [];
    for (const candidate of allCardRows) {
      if (
        candidate.yolo_mode !== 'yolo_before' ||
        (candidate.column !== 'ready' && candidate.column !== 'blocked')
      ) {
        continue;
      }
      const upstream = getUpstreamAncestors(candidate.id, allDeps);
      if (!upstream.has(completedCardId)) {
        continue;
      }
      if (getUnresolvedDependencies(candidate.id, cardsById, allDeps).length === 0) {
        reached.push(candidate.id);
      }
    }
    return reached;
  }

  async finishTask(
    input: FinishTaskInput,
    actor: ActorContext,
  ): Promise<FinishTaskResult> {
    const trimmedSummary = input.summary.trim();
    if (trimmedSummary.length === 0) {
      throw validationError('finish_task requires a non-empty summary', {
        card_id: input.card_id,
      });
    }

    const cached = this.getIdempotencyHit<FinishTaskResult>(
      input.idempotency_key,
      'finish_task',
    );
    if (cached) {
      return cached;
    }

    const preCardRow = this.getCardRowOrThrowSync(input.card_id);
    const preCard = mapCardRow(preCardRow);
    if (preCard.column !== 'in_progress') {
      throw policyDeniedError(
        `Card '${preCard.id}' is in column '${preCard.column}'; only 'in_progress' tasks can be finished`,
        { card_id: preCard.id, column: preCard.column },
      );
    }
    if (
      input.expected_version !== undefined &&
      preCard.version !== input.expected_version
    ) {
      throw versionConflictError(
        `Card '${preCard.id}' version mismatch: expected ${input.expected_version}, actual ${preCard.version}`,
        {
          card_id: preCard.id,
          expected_version: input.expected_version,
          actual_version: preCard.version,
        },
      );
    }

    const preLeaseRow = this.validateActiveLeaseRowTokenSync(
      input.card_id,
      input.lease_token,
      input.agent_id,
      this.nowIso(),
    );
    this.assertCardAckedForSubmitSync(
      preCardRow,
      preLeaseRow,
      input.ack_card_version,
      input.last_seen_seq,
    );

    const preYoloSolution = this.solveYoloSubgraphSync();
    const preYoloNode = preYoloSolution.nodes.get(preCard.id);
    const preIsIntermediate = preYoloNode?.role === 'intermediate';

    let parsedReceipt: ReceiptSubmission | undefined;
    let verification: ReceiptVerificationResult | undefined;
    const preEscalationReasons: string[] = [];

    const hasReceiptObject =
      input.receipt !== undefined &&
      input.receipt !== null &&
      !(typeof input.receipt === 'object' && Object.keys(input.receipt).length === 0);

    if (input.receipt !== undefined && !hasReceiptObject) {
      if (!preIsIntermediate) {
        throw receiptInvalidError('Invalid receipt submission', {
          card_id: input.card_id,
        });
      }
      preEscalationReasons.push('no proof-of-work receipt provided');
    } else if (hasReceiptObject) {
      const parsed = ReceiptSubmissionSchema.safeParse(input.receipt);
      if (!parsed.success) {
        throw receiptInvalidError('Invalid receipt submission', {
          card_id: input.card_id,
          issues: parsed.error.issues,
        });
      }
      parsedReceipt = parsed.data;
      if (this.deps.receipt_verifier) {
        const remoteGit = this.getRemoteGitConfigSync();
        verification = await this.deps.receipt_verifier.verify({
          card: preCard,
          submission: parsedReceipt,
          repo_path: parsedReceipt.repo_path,
          worktree_path:
            parsedReceipt.worktree_path ?? preCard.worktree_path ?? undefined,
          ...(remoteGit !== undefined ? { remote_git: remoteGit } : {}),
        });
      }
    }

    if (!preIsIntermediate) {
      if (verification && !verification.valid) {
        throw receiptInvalidError(
          verification.error_message ?? 'Receipt verification failed',
          {
            card_id: input.card_id,
            verification_details: verification.verification_details,
          },
        );
      }
      if (parsedReceipt) {
        this.assertReceiptTrustPolicySync(
          preCard.id,
          verification?.verification_mode ?? 'agent_asserted',
        );
      }
      if (this.deps.policy_evaluator) {
        const dept = preCard.department
          ? this.getDepartmentSync(preCard.department)
          : null;
        await this.evaluatePolicyIfConfigured('request_review', actor, preCard, {
          department: dept,
          receipt: parsedReceipt,
          verification,
        });
      }
    } else {
      if (!parsedReceipt && preEscalationReasons.length === 0) {
        preEscalationReasons.push('no proof-of-work receipt provided');
      } else if (parsedReceipt) {
        if (verification && !verification.valid) {
          preEscalationReasons.push(
            verification.error_message ?? 'receipt verification failed',
          );
        }
        if (parsedReceipt.test_exit_code !== 0) {
          preEscalationReasons.push(
            `test command exited with non-zero code ${parsedReceipt.test_exit_code}`,
          );
        }
        if (preEscalationReasons.length === 0) {
          const policyDenial = await this.evaluatePolicyNonThrowingForYolo(
            actor,
            preCard,
            parsedReceipt,
            verification,
          );
          if (policyDenial !== null) {
            preEscalationReasons.push(policyDenial);
          }
        }
      }
    }

    return this.runInWriteTx(() => {
      const txCached = this.getIdempotencyHit<FinishTaskResult>(
        input.idempotency_key,
        'finish_task',
      );
      if (txCached) {
        return txCached;
      }

      const cardRow = this.getCardRowOrThrowSync(input.card_id);
      const card = mapCardRow(cardRow);
      if (card.column !== 'in_progress') {
        throw policyDeniedError(
          `Card '${card.id}' is in column '${card.column}'; only 'in_progress' tasks can be finished`,
          { card_id: card.id, column: card.column },
        );
      }
      if (
        input.expected_version !== undefined &&
        card.version !== input.expected_version
      ) {
        throw versionConflictError(
          `Card '${card.id}' version mismatch: expected ${input.expected_version}, actual ${card.version}`,
          {
            card_id: card.id,
            expected_version: input.expected_version,
            actual_version: card.version,
          },
        );
      }

      const nowIso = this.nowIso();
      const leaseRow = this.validateActiveLeaseRowTokenSync(
        input.card_id,
        input.lease_token,
        input.agent_id,
        nowIso,
      );
      const lease = mapLeaseRow(leaseRow);
      this.assertCardAckedForSubmitSync(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );
      this.recordSubmitAckInTx(
        cardRow,
        leaseRow,
        input.ack_card_version,
        input.last_seen_seq,
      );

      const artifactIds = input.artifact_ids ?? [];
      for (const artifactId of artifactIds) {
        this.ensureArtifactExistsSync(artifactId);
      }
      for (const receiptArtifactId of parsedReceipt?.artifact_ids ?? []) {
        this.ensureArtifactExistsSync(receiptArtifactId);
      }

      const yoloSolution = this.solveYoloSubgraphSync();
      const yoloNode = yoloSolution.nodes.get(card.id);
      const yoloRole: YoloRole = yoloNode?.role ?? 'none';
      const yoloTargetIds = yoloNode?.chain_target_ids ?? [];
      const isIntermediate = yoloRole === 'intermediate';
      const isTarget = yoloRole === 'target';

      const escalationReasons = isIntermediate ? [...preEscalationReasons] : [];
      if (isIntermediate) {
        if (parsedReceipt) {
          const effectiveMode: VerificationMode =
            verification && verification.valid
              ? verification.verification_mode
              : 'agent_asserted';
          const receiptPolicy = this.getReceiptTrustPolicySync();
          if (receiptPolicy && !receiptPolicy.allowed_modes.includes(effectiveMode)) {
            escalationReasons.push(
              `receipt verification_mode '${effectiveMode}' failed repo receipt_policy (allowed_modes: ${receiptPolicy.allowed_modes.join(', ')})`,
            );
          }
        }
        if (card.requires_approval) {
          const reviewDecision = extractReviewDecisionFromMetadata(card.metadata_json);
          if (reviewDecision?.verdict !== 'approved') {
            escalationReasons.push('card requires explicit human approval');
          }
        }
        const pendingDecisions = this.findBlockingPendingDecisionsForCardSync(card);
        if (pendingDecisions.length > 0) {
          escalationReasons.push(
            `pending decision(s) await approval: ${pendingDecisions.map((d) => d.id).join(', ')}`,
          );
        }
      } else if (parsedReceipt) {
        this.assertReceiptTrustPolicySync(
          card.id,
          verification?.verification_mode ?? 'agent_asserted',
        );
      }

      const shouldAutoComplete = isIntermediate && escalationReasons.length === 0;
      const yoloOutcome: YoloOutcome = shouldAutoComplete
        ? 'auto_done'
        : isIntermediate
          ? 'escalated_to_review'
          : isTarget
            ? 'target_review'
            : 'none';
      const escalationReason =
        yoloOutcome === 'escalated_to_review' ? escalationReasons.join('; ') : null;

      let receipt: Receipt | null = null;
      if (parsedReceipt) {
        const storedVerification: ReceiptVerificationResult | undefined =
          verification && !verification.valid
            ? {
                ...verification,
                verification_mode: 'agent_asserted',
                verified_at: null,
                verification_details: {
                  ...verification.verification_details,
                  verification_valid: false,
                  attempted_mode: verification.verification_mode,
                  error_message: verification.error_message ?? null,
                },
              }
            : verification;
        receipt = this.insertReceiptInTx(
          card.id,
          input.agent_id,
          lease.lease_token,
          parsedReceipt,
          storedVerification,
          nowIso,
        );
      }

      const noteAttachments = Array.from(
        new Set([...artifactIds, ...(parsedReceipt?.artifact_ids ?? [])]),
      );

      if (shouldAutoComplete) {
        this.db
          .prepare("UPDATE leases SET status = 'completed' WHERE id = ?")
          .run(lease.id);
        this.closeOpenWorkSegmentsInTx(card.id, nowIso);

        const updatedCardRow = this.db
          .prepare(
            `UPDATE cards
             SET "column" = 'done',
                 pr_url = ?,
                 completion_summary = ?,
                 needs_agent_sync = 0,
                 waiting_for_human = 0,
                 question_text = NULL,
                 asked_at = NULL,
                 asked_by = NULL,
                 started_at = COALESCE(started_at, ?),
                 completed_at = ?,
                 version = version + 1,
                 updated_at = ?
             WHERE id = ? AND version = ?
             RETURNING *`,
          )
          .get(
            input.pr_url ?? card.pr_url,
            trimmedSummary,
            lease.created_at,
            nowIso,
            nowIso,
            card.id,
            card.version,
          ) as unknown as CardRow | undefined;

        if (!updatedCardRow) {
          throw versionConflictError(`Card '${card.id}' updated concurrently`, {
            card_id: card.id,
          });
        }

        this.insertTaskNoteRowInTx({
          card_id: card.id,
          author_type: actor.actor_type,
          author_id: actor.actor_id,
          kind: 'summary',
          body: trimmedSummary,
          attachment_ids: noteAttachments,
          created_at: nowIso,
        });

        const afterCard = this.enrichCardSync(mapCardRow(updatedCardRow));
        this.releaseAgentFromCardInTx(input.agent_id, card.id, nowIso, 'idle', actor);

        if (receipt && receipt.verification_mode !== 'agent_asserted') {
          this.appendEventInTx({
            event_type: EVENT_TYPES.RECEIPT_VERIFIED,
            entity_type: 'receipt',
            entity_id: receipt.id,
            actor,
            idempotency_key: null,
            before_json: null,
            after_json: JSON.stringify(receipt),
            payload_json: JSON.stringify({
              card_id: card.id,
              lease_token: lease.lease_token,
            }),
            created_at: nowIso,
          });
        }

        const event = this.appendEventInTx({
          event_type: EVENT_TYPES.CARD_COMPLETED,
          entity_type: 'card',
          entity_id: card.id,
          actor,
          idempotency_key: input.idempotency_key ?? null,
          before_json: JSON.stringify(card),
          after_json: JSON.stringify(afterCard),
          payload_json: JSON.stringify({
            lease_id: lease.id,
            lease_token: lease.lease_token,
            receipt_id: receipt?.id ?? null,
            summary: trimmedSummary,
            pr_url: afterCard.pr_url,
            yolo_outcome: yoloOutcome,
            yolo_role: yoloRole,
            yolo_target_ids: yoloTargetIds,
          }),
          created_at: nowIso,
        });

        const reachedStopBeforeIds = this.findReachedStopBeforeIdsSync(card.id);
        const result: FinishTaskResult = {
          card_id: card.id,
          column: afterCard.column,
          version: afterCard.version,
          lease_token: lease.lease_token,
          lease_status: 'completed',
          receipt,
          receipt_id: receipt?.id ?? null,
          yolo_outcome: yoloOutcome,
          escalation_reason: null,
          yolo_role: yoloRole,
          yolo_target_ids: yoloTargetIds,
          reached_stop_before_ids: reachedStopBeforeIds,
          event_seq: event.seq,
        };

        this.saveIdempotencyInTx(
          input.idempotency_key,
          'finish_task',
          actor.actor_id,
          result,
          nowIso,
        );
        return result;
      }

      if (artifactIds.length > 0) {
        const lastArtifactId = artifactIds[artifactIds.length - 1];
        if (lastArtifactId !== undefined) {
          this.db
            .prepare(
              'UPDATE leases SET latest_artifact_id = ?, last_heartbeat_at = ? WHERE id = ?',
            )
            .run(lastArtifactId, nowIso, lease.id);
        }
      }

      const cleanedMetadataJson = withReviewDecisionInMetadata(card.metadata_json, null);
      const updatedRow = this.db
        .prepare(
          `UPDATE cards
           SET "column" = 'review',
               pr_url = ?,
               completion_summary = ?,
               metadata_json = ?,
               needs_agent_sync = 0,
               waiting_for_human = 0,
               question_text = NULL,
               asked_at = NULL,
               asked_by = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?
           RETURNING *`,
        )
        .get(
          input.pr_url ?? card.pr_url,
          trimmedSummary,
          cleanedMetadataJson,
          nowIso,
          card.id,
          card.version,
        ) as unknown as CardRow | undefined;

      if (!updatedRow) {
        throw versionConflictError(`Card '${card.id}' updated concurrently`, {
          card_id: card.id,
        });
      }

      this.insertTaskNoteRowInTx({
        card_id: card.id,
        author_type: actor.actor_type,
        author_id: actor.actor_id,
        kind: 'summary',
        body: trimmedSummary,
        attachment_ids: noteAttachments,
        created_at: nowIso,
      });

      if (yoloOutcome === 'escalated_to_review' && escalationReason !== null) {
        this.insertTaskNoteRowInTx({
          card_id: card.id,
          author_type: 'system',
          author_id: 'verified-yolo',
          kind: 'system',
          body: `Verified YOLO halted in review: ${escalationReason}`,
          attachment_ids: [],
          created_at: nowIso,
        });
      }

      this.closeOpenWorkSegmentsInTx(card.id, nowIso);
      this.openWorkSegmentInTx({
        card_id: card.id,
        agent_id: input.agent_id,
        session_id: input.session_id,
        lease_token: lease.lease_token,
        kind: 'review',
        started_at: nowIso,
        note: trimmedSummary,
      });

      const afterCard = this.enrichCardSync(mapCardRow(updatedRow));
      const lastArtifactId =
        artifactIds.length > 0 ? artifactIds[artifactIds.length - 1] ?? null : null;
      this.upsertAgentActivitySync(
        {
          ...actor,
          actor_type: 'agent',
          actor_id: input.agent_id,
        },
        {
          status: 'working',
          current_card_id: card.id,
          latest_artifact_id: lastArtifactId,
          nowIso,
        },
      );

      this.appendEventInTx({
        event_type: EVENT_TYPES.CARD_REVIEW_REQUESTED,
        entity_type: 'card',
        entity_id: card.id,
        actor,
        idempotency_key: input.idempotency_key ?? null,
        before_json: JSON.stringify(card),
        after_json: JSON.stringify(afterCard),
        payload_json: JSON.stringify({
          lease_token: lease.lease_token,
          receipt_id: receipt?.id ?? null,
          summary: trimmedSummary,
          pr_url: afterCard.pr_url,
          artifact_ids: artifactIds,
          yolo_outcome: yoloOutcome,
          escalation_reason: escalationReason,
          yolo_role: yoloRole,
          yolo_target_ids: yoloTargetIds,
        }),
        created_at: nowIso,
      });

      const systemProgressEvent = this.emitSystemProgressInTx({
        card_id: card.id,
        actor,
        summary:
          yoloOutcome === 'escalated_to_review' && escalationReason !== null
            ? `Verified YOLO halted in review: ${escalationReason}`
            : 'Submitted for review',
        lease_token: lease.lease_token,
        created_at: nowIso,
      });

      const result: FinishTaskResult = {
        card_id: card.id,
        column: afterCard.column,
        version: afterCard.version,
        lease_token: lease.lease_token,
        lease_status: 'active',
        receipt,
        receipt_id: receipt?.id ?? null,
        yolo_outcome: yoloOutcome,
        escalation_reason: escalationReason,
        yolo_role: yoloRole,
        yolo_target_ids: yoloTargetIds,
        reached_stop_before_ids: [],
        event_seq: systemProgressEvent.seq,
      };

      this.saveIdempotencyInTx(
        input.idempotency_key,
        'finish_task',
        actor.actor_id,
        result,
        nowIso,
      );
      return result;
    });
  }
}
