import type {
  ActorContext,
  ActorType,
  AgentIdentity,
  Artifact,
  AskHumanResult,
  BatchProposeInput,
  BatchProposeResult,
  BoardSnapshotAgentSummary,
  BoardSnapshotCardSummary,
  BoardSnapshotOutput,
  Card,
  CardColumn,
  CardComment,
  CardDependency,
  ColumnCounts,
  CommentKind,
  CreateTaskNoteResult,
  Decision,
  DeleteTaskNoteResult,
  Department as CoreDepartment,
  EntityType,
  EventRecord,
  FinishTaskResult,
  Group,
  Lease,
  PendingDecisionSummary,
  PendingFeedbackCard,
  Priority,
  ProjectEntry,
  ProjectsRegistry,
  Receipt,
  ReceiptSubmission,
  ReviewDecision,
  ReviewVerdict,
  SemverBump,
  SendBackFeedbackResult,
  SetYoloModeResult,
  TaskNote,
  TaskNoteKind,
  UpdateTaskNoteResult,
  VerificationMode,
  WorkMetricsFilter,
  WorkMetricsOutput,
  YoloMode,
} from '@bates/core';

export const OPS_BOARD_COLUMNS = ['backlog', 'ready', 'in_progress', 'review', 'done'] as const;
export const CARD_STATES = [...OPS_BOARD_COLUMNS, 'blocked'] as const;

export type OpsBoardColumn = (typeof CARD_STATES)[number];

export const SSE_EVENT_TYPES = [
  'card.created',
  'card.updated',
  'card.moved',
  'card.deleted',
  'card.claimed',
  'card.heartbeat',
  'card.progress',
  'card.commented',
  'card.review_requested',
  'card.review_approved',
  'card.review_denied',
  'card.completed',
  'card.released',
  'card.lease_expired',
  'card.dead_lettered',
  'card.asked',
  'card.proposal_approved',
  'card.proposal_withdrawn',
  'proposal.proposed',
  'proposal.approved',
  'proposal.withdrawn',
  'group.created',
  'group.updated',
  'task_note.created',
  'task_note.updated',
  'task_note.deleted',
  'dependency.added',
  'dependency.removed',
  'artifact.created',
  'receipt.verified',
  'decision.proposed',
  'decision.approved',
  'decision.conflict',
  'decision.retired',
  'release.created',
  'release.proposed',
  'release.shipped',
  'department.upserted',
  'agent.upserted',
  'agent.offline',
  'board.updated',
  'board.exported',
  'board.imported',
  'policy.compiled',
  'policy.drift_detected',
  'projects.changed',
  'project.switched',
  'update.available',
  'server.restarting',
] as const;

export const PROJECT_SSE_EVENT_TYPES = [
  'projects.changed',
  'project.switched',
] as const;

export type ProjectSseEventType = (typeof PROJECT_SSE_EVENT_TYPES)[number];

export interface ProjectSseEventPayload {
  event_type: ProjectSseEventType;
  active_project_id: string | null;
  project?: ProjectEntry | null | undefined;
  projects?: ProjectEntry[] | undefined;
  removed_project_id?: string | undefined;
  source?: string | undefined;
  timestamp?: string | undefined;
}

export interface Department extends CoreDepartment {
  active_count?: number | undefined;
  at_capacity?: boolean | undefined;
}

export type DepartmentCapacity = Department;

export interface BoardResponse extends BoardSnapshotOutput {
  recent_events?: EventRecord[] | undefined;
  pending_decisions?: PendingDecisionSummary[] | undefined;
  groups?: Group[] | undefined;
  dependencies?: CardDependency[] | undefined;
  departments?: DepartmentCapacity[] | undefined;
}

export interface LocalAuthTokenResponse {
  token: string;
}

export interface RecentEventsOptions {
  limit?: number | undefined;
  sinceSeq?: number | undefined;
  entityType?: EntityType | undefined;
  entityId?: string | undefined;
  eventType?: string | undefined;
  projectId?: string | null | undefined;
  token?: string | undefined;
}

export interface RecentEventsResponse {
  events: EventRecord[];
  latest_event_seq: number;
}

export interface WorkHoursMetricsSummary {
  total_elapsed_ms: number;
  total_active_work_ms: number;
  total_waiting_ms: number;
  card_count: number;
}

export interface WorkHoursMetricsResponse extends WorkMetricsOutput {
  summary: WorkHoursMetricsSummary;
}

export interface WorkHoursMetricsOptions extends WorkMetricsFilter {
  target_release?: string | undefined;
  projectId?: string | null | undefined;
  token?: string | undefined;
}

export const DEPARTMENT_HUES: Record<string, string> = {
  core: '#2bb3a3',
  qa: '#e0a63e',
  art: '#e07a63',
  sound: '#a394e8',
  release: '#6fa8dc',
};

export type ConnectionMode = 'live' | 'reconnecting' | 'preview';

export interface BoardCardView extends BoardSnapshotCardSummary {
  description: string;
  branch: string | null;
  worktree_path: string | null;
  pr_url: string | null;
  reclaim_count: number;
  max_reclaims: number;
  tags: string[];
  metadata_json: string;
  created_at: string;
  updated_at: string;
  lease: Lease | null;
  latest_receipt: Receipt | null;
  latest_artifact: Artifact | null;
  review_verdict?: ReviewVerdict | undefined;
  needs_agent_sync?: boolean | undefined;
  display_seq?: number | null | undefined;
  question_text?: string | null | undefined;
  asked_at?: string | null | undefined;
  asked_by?: string | null | undefined;
  completion_summary?: string | undefined;
}

export interface OpsBoardState {
  snapshot: BoardSnapshotOutput;
  cards: BoardCardView[];
  groups?: Group[] | undefined;
  dependencies?: CardDependency[] | undefined;
  departments: Department[];
  agents: AgentIdentity[];
  receiptsByCard: Record<string, Receipt[]>;
  artifactsByCard: Record<string, Artifact[]>;
  events: EventRecord[];
}

export interface CardFilterCriteria {
  query: string;
  agentNames?: ReadonlyMap<string, string>;
  department: string | null;
  priority?: Priority | null | undefined;
}

export interface LeaseCountdown {
  remainingMs: number;
  expired: boolean;
  urgent: boolean;
  label: string;
}

export interface ReceiptBadgeInfo {
  mode: VerificationMode;
  label: string;
  commitCount: number;
  diffstatSummary: string;
  additions: number | null;
  deletions: number | null;
  exitCode: number;
  passing: boolean;
}

export interface OccMovePayload {
  expected_version: number;
  column?: CardColumn | undefined;
  rank?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  priority?: Priority | undefined;
  department?: string | null | undefined;
  repo?: string | null | undefined;
  branch?: string | null | undefined;
  worktree_path?: string | null | undefined;
  pr_url?: string | null | undefined;
  target_release?: string | null | undefined;
  semver_bump?: SemverBump | undefined;
  requires_approval?: boolean | undefined;
  tags?: string[] | undefined;
  group_id?: string | null | undefined;
  started_by?: string | null | undefined;
  manual_order?: number | undefined;
  yolo_mode?: YoloMode | undefined;
  actor?: ActorContext | undefined;
  idempotency_key?: string | undefined;
}

export interface CreateCardPayload {
  title: string;
  description?: string | undefined;
  column?: CardColumn | undefined;
  priority?: Priority | undefined;
  department?: string | null | undefined;
  repo?: string | null | undefined;
  target_release?: string | null | undefined;
  semver_bump?: SemverBump | undefined;
  requires_approval?: boolean | undefined;
  tags?: string[] | undefined;
  depends_on?: string[] | undefined;
  group_id?: string | null | undefined;
  group?: string | undefined;
  yolo_mode?: YoloMode | undefined;
  idempotency_key?: string | undefined;
}

export interface ProjectSummary extends ProjectEntry {
  is_open: boolean;
  is_active: boolean;
}

export interface ProjectsListResponse {
  active_project_id: string | null;
  projects: ProjectSummary[];
}

export interface DiscoveredWorkspaceCandidate {
  repo_path: string;
  name: string;
  already_registered: boolean;
  existing_project_id: string | null;
  has_bates_db: boolean;
}

export interface WorkspaceDiscoveryResponse {
  roots: string[];
  candidates: DiscoveredWorkspaceCandidate[];
}

export interface RegisterProjectPayload {
  repo_path: string;
  name?: string | undefined;
  db_path?: string | undefined;
  artifacts_dir?: string | undefined;
  auto_init?: boolean | undefined;
  activate?: boolean | undefined;
}

export interface RegisterProjectResponse {
  project: ProjectEntry;
  registry: ProjectsRegistry;
  synced_instruction_files?: string[] | undefined;
}

export interface SwitchProjectResponse {
  active_project_id: string;
  project: ProjectEntry;
}

export interface RenameProjectResponse {
  registry: ProjectsRegistry;
  project: ProjectEntry;
}

export interface RemoveProjectResponse {
  registry: ProjectsRegistry;
}

export interface CloseProjectResponse {
  closed_project: ProjectEntry;
  active_project_id: string | null;
  db_preserved: boolean;
  registry: ProjectsRegistry;
}

export type InboxAttentionType = 'waiting_for_human' | 'review' | 'proposed';

export interface InboxItem {
  project_id: string;
  project_name: string;
  card_id: string;
  display_id: string | null;
  title: string;
  column: CardColumn;
  priority: Priority;
  rank?: string | undefined;
  version?: number | undefined;
  attention_type: InboxAttentionType;
  active_lease_agent_id?: string | null | undefined;
  review_verdict?: ReviewVerdict | null | undefined;
  question_text: string | null;
  asked_at: string | null;
  asked_by: string | null;
  started_by: string | null;
  updated_at: string;
  created_at: string;
}

export interface InboxResponse {
  items: InboxItem[];
  counts: {
    total: number;
    waiting_for_human: number;
    review: number;
    proposed: number;
  };
  projects_scanned: number;
}

export interface CrossBoardInboxEventPayload {
  kind: 'proposal_created' | 'task_started' | 'task_finished' | 'agent_asked' | string;
  project_id: string;
  project_name: string;
  card_id: string;
  display_id: string | null;
  title: string | null;
  column: string | null;
  question_text: string | null;
  started_by: string | null;
  actor_id: string;
  event_type: string;
  seq: number;
  created_at: string;
  event: EventRecord;
}

export interface QrHandoffResponse {
  url: string;
  expires_at: string;
  host: string;
}

export interface UploadArtifactPayload {
  card_id: string;
  agent_id?: string | undefined;
  kind?: string | undefined;
  mime_type: string;
  label?: string | undefined;
  content_base64: string;
  idempotency_key?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface ProjectDetailsResponse {
  project: ProjectEntry;
  is_active: boolean;
  is_open: boolean;
  repo_exists: boolean;
  db_exists: boolean;
  db_size_bytes: number | null;
  card_counts: ColumnCounts | null;
  active_agent_count: number;
  pending_decision_count: number;
  detected_dot_folders: string[];
  detected_agent_files: string[];
}

export interface SyncProjectInstructionsResponse {
  project_id: string;
  repo_path: string;
  updated_files: string[];
  bytes_by_file: Record<string, number>;
}

export interface ApproveDecisionResponse {
  decision: Decision;
  event: EventRecord;
  synced_instruction_files?: string[] | undefined;
}

export const INSTRUCTION_COMPRESSION_STYLES = [
  'off',
  'caveman',
  'ponytail',
  'both',
] as const;

export type InstructionCompressionStyle =
  (typeof INSTRUCTION_COMPRESSION_STYLES)[number];

export interface PolicyCompressionComparison {
  style: InstructionCompressionStyle;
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
}

export interface PolicyCompressionTelemetry {
  style: InstructionCompressionStyle;
  rawBytes: number;
  compressedBytes: number;
  savedBytes: number;
  estimatedRawTokens: number;
  estimatedCompressedTokens: number;
  savedTokens: number;
  savingsPercent: number;
  comparisons: PolicyCompressionComparison[];
}

export interface DecisionsPayload {
  decisions: Decision[];
  compiled_preview_bytes?: number | undefined;
  budget_bytes?: number | undefined;
  compression?: PolicyCompressionTelemetry | undefined;
}

export interface PolicyPreviewPayload {
  style: InstructionCompressionStyle;
  active_style: InstructionCompressionStyle;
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
  harnessContractMarkdown?: string | undefined;
  comparisons: PolicyCompressionComparison[];
}

export interface FetchPolicyPreviewOptions {
  apiBaseUrl?: string | undefined;
  token?: string | undefined;
  projectId?: string | null | undefined;
}

export interface HealthStatusUpdate {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  checked_at?: string | undefined;
  source?: 'cache' | 'network' | 'disabled' | 'error' | undefined;
}

export interface HealthHostedInfo {
  non_loopback: boolean;
  require_auth_read: boolean;
}

export interface HealthStatusResponse {
  ok: boolean;
  version: string;
  ui_build_id?: string | null | undefined;
  pid?: number | undefined;
  update?: HealthStatusUpdate | undefined;
  hosted?: HealthHostedInfo | undefined;
}

export interface CreateCardCommentPayload {
  body: string;
  kind?: CommentKind | undefined;
  artifact_ids?: string[] | undefined;
  idempotency_key?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface CreateCardCommentResponse {
  card_id: string;
  event_id: string;
  event_seq: number;
  created_at: string;
  comment: CardComment;
}

export interface SendCardFeedbackPayload {
  body: string;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface ReviewCardPayload {
  decision: 'approve' | 'deny';
  note?: string | undefined;
  release_lease?: boolean | undefined;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface ReviewCardResponse {
  card: BoardCardView;
  verdict: ReviewVerdict;
  comment: CardComment;
  event_seq: number;
}

export interface ReleaseCardPayload {
  target_column?: 'backlog' | 'ready' | 'blocked' | undefined;
  reason?: string | undefined;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface ReleaseCardResponse {
  card_id: string;
  column: CardColumn;
  version: number;
  lease_token: number;
  event_seq: number;
}

export interface ApiClientConfig {
  baseUrl: string;
  token: string;
  projectId?: string | null | undefined;
}

export class ApiRequestError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const DEFAULT_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

export function getDepartmentHue(departmentId: string | null): string {
  if (!departmentId) {
    return '#6fa8dc';
  }
  return DEPARTMENT_HUES[departmentId.toLowerCase()] ?? '#6fa8dc';
}

export function resolveDepartmentActiveCount(
  dept: Pick<Department, 'id' | 'active_count'>,
  cards: ReadonlyArray<Pick<BoardCardView, 'column' | 'department'>>,
): number {
  if (typeof dept.active_count === 'number' && Number.isFinite(dept.active_count)) {
    return dept.active_count;
  }
  const target = dept.id.toLowerCase();
  let count = 0;
  for (const card of cards) {
    if (card.column === 'in_progress' && card.department?.toLowerCase() === target) {
      count += 1;
    }
  }
  return count;
}

export function isDepartmentAtCapacity(
  dept: Pick<Department, 'wip_limit' | 'active_count' | 'at_capacity'>,
  activeCountFallback?: number,
): boolean {
  if (dept.wip_limit <= 0) {
    return false;
  }
  const activeCount =
    typeof dept.active_count === 'number' && Number.isFinite(dept.active_count)
      ? dept.active_count
      : activeCountFallback;
  if (typeof activeCount === 'number' && Number.isFinite(activeCount)) {
    return activeCount >= dept.wip_limit;
  }
  return dept.at_capacity === true;
}

export interface WaitingDepartmentCapacity {
  department: Department;
  active: number;
  limit: number;
}

export function getWaitingDepartmentCapacity(
  card: Pick<BoardCardView, 'column' | 'derived_blocked' | 'blocked_by' | 'department'>,
  departments: ReadonlyArray<Department> | undefined,
  cards: ReadonlyArray<Pick<BoardCardView, 'column' | 'department'>>,
): WaitingDepartmentCapacity | null {
  if (
    !departments ||
    departments.length === 0 ||
    card.column !== 'ready' ||
    card.derived_blocked === true ||
    (card.blocked_by && card.blocked_by.length > 0) ||
    !card.department
  ) {
    return null;
  }
  const targetDeptId = card.department.toLowerCase();
  const dept = departments.find((d) => d.id.toLowerCase() === targetDeptId);
  if (!dept || dept.wip_limit <= 0) {
    return null;
  }
  const active = resolveDepartmentActiveCount(dept, cards);
  if (active < dept.wip_limit) {
    return null;
  }
  return {
    department: dept,
    active,
    limit: dept.wip_limit,
  };
}

export function isOpsBoardColumn(column: CardColumn): column is OpsBoardColumn {
  return (CARD_STATES as readonly string[]).includes(column);
}

export function isCardReadyAndUnclaimed(card: BoardCardView): boolean {
  return (
    card.column === 'ready' &&
    card.blocked_by.length === 0 &&
    card.active_lease_agent_id === null
  );
}

export function filterCards(
  cards: ReadonlyArray<BoardCardView>,
  criteria: CardFilterCriteria,
): BoardCardView[] {
  const normalizedQuery = criteria.query.trim().toLowerCase();
  const normalizedDept = criteria.department?.trim().toLowerCase() ?? null;
  const priorityFilter = criteria.priority ?? null;

  return cards.filter((card) => {
    if (normalizedDept !== null && (card.department?.toLowerCase() ?? '') !== normalizedDept) {
      return false;
    }
    if (priorityFilter !== null && card.priority !== priorityFilter) {
      return false;
    }
    if (normalizedQuery.length === 0) {
      return true;
    }

    const haystack = [
      card.id,
      card.display_id ?? '',
      card.title,
      card.description,
      card.department ?? '',
      card.repo ?? '',
      card.branch ?? '',
      card.target_release ?? '',
      card.active_lease_agent_id ?? '',
      card.started_by ?? '',
      card.question_text ?? '',
      criteria.agentNames?.get(card.active_lease_agent_id ?? '') ?? '',
      ...card.tags,
      ...card.blocked_by,
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });
}

export function groupCardsByColumn(
  cards: ReadonlyArray<BoardCardView>,
): Record<OpsBoardColumn, BoardCardView[]> {
  const grouped: Record<OpsBoardColumn, BoardCardView[]> = {
    backlog: [],
    ready: [],
    in_progress: [],
    review: [],
    blocked: [],
    done: [],
  };

  for (const card of cards) {
    if (isOpsBoardColumn(card.column)) {
      grouped[card.column].push(card);
    }
  }

  for (const col of CARD_STATES) {
    grouped[col].sort((a, b) => a.rank.localeCompare(b.rank) || a.id.localeCompare(b.id));
  }

  return grouped;
}

export function computeLeaseCountdown(
  leaseExpiresAt: string,
  nowMs: number = Date.now(),
): LeaseCountdown {
  const expiresMs = Date.parse(leaseExpiresAt);
  if (Number.isNaN(expiresMs)) {
    return {
      remainingMs: 0,
      expired: true,
      urgent: true,
      label: 'EXPIRED',
    };
  }

  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return {
      remainingMs: 0,
      expired: true,
      urgent: true,
      label: 'EXPIRED',
    };
  }

  const totalSeconds = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  const label =
    hours > 0
      ? `${String(hours)}:${pad(minutes)}:${pad(seconds)}`
      : `${pad(minutes)}:${pad(seconds)}`;

  return {
    remainingMs,
    expired: false,
    urgent: remainingMs <= 120_000,
    label,
  };
}

export function parseDiffstatCounts(diffstat: string): {
  additions: number | null;
  deletions: number | null;
  compact: string;
} {
  const plusMatch = /(\d+)\s+insertion/.exec(diffstat) ?? /\+(\d+)/.exec(diffstat);
  const minusMatch = /(\d+)\s+deletion/.exec(diffstat) ?? /-(\d+)/.exec(diffstat);

  const additions = plusMatch && plusMatch[1] ? Number(plusMatch[1]) : null;
  const deletions = minusMatch && minusMatch[1] ? Number(minusMatch[1]) : null;

  if (additions !== null || deletions !== null) {
    return {
      additions,
      deletions,
      compact: `+${String(additions ?? 0)}/-${String(deletions ?? 0)}`,
    };
  }

  const firstLine = diffstat
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  return {
    additions: null,
    deletions: null,
    compact: firstLine ?? '0 changes',
  };
}

export interface VerificationTierMeta {
  mode: VerificationMode;
  label: 'Verified Local' | 'Verified Remote' | 'Client Attested' | 'Agent Asserted';
  shortLabel: 'VERIFIED' | 'VERIFIED_REMOTE' | 'CLIENT_ATTESTED' | 'AGENT_ASSERTED';
  description: string;
  accent: string;
  bg: string;
  border: string;
}

export function getVerificationTierMeta(mode: VerificationMode): VerificationTierMeta {
  switch (mode) {
    case 'verified':
      return {
        mode,
        label: 'Verified Local',
        shortLabel: 'VERIFIED',
        description: 'Verified directly against local git commits and diffstat.',
        accent: '#2bb3a3',
        bg: 'rgba(43, 179, 163, 0.14)',
        border: 'rgba(43, 179, 163, 0.4)',
      };
    case 'verified_remote':
      return {
        mode,
        label: 'Verified Remote',
        shortLabel: 'VERIFIED_REMOTE',
        description: 'Verified against a remote git repository.',
        accent: '#6fa8dc',
        bg: 'rgba(111, 168, 220, 0.14)',
        border: 'rgba(111, 168, 220, 0.4)',
      };
    case 'client_attested':
      return {
        mode,
        label: 'Client Attested',
        shortLabel: 'CLIENT_ATTESTED',
        description: 'Signed with a client HMAC-SHA256 attestation.',
        accent: '#a394e8',
        bg: 'rgba(163, 148, 232, 0.14)',
        border: 'rgba(163, 148, 232, 0.4)',
      };
    case 'agent_asserted':
      return {
        mode,
        label: 'Agent Asserted',
        shortLabel: 'AGENT_ASSERTED',
        description: 'Self-reported by the agent without git or cryptographic verification.',
        accent: '#e0a63e',
        bg: 'rgba(224, 166, 62, 0.14)',
        border: 'rgba(224, 166, 62, 0.4)',
      };
  }
}

export function parseVerificationMode(value: unknown): VerificationMode {
  switch (value) {
    case 'verified':
    case 'verified_remote':
    case 'client_attested':
    case 'agent_asserted':
      return value;
    default:
      return 'agent_asserted';
  }
}

export function formatReceiptBadge(receipt: Receipt): ReceiptBadgeInfo {
  const diff = parseDiffstatCounts(receipt.diffstat);
  const tier = getVerificationTierMeta(receipt.verification_mode);
  return {
    mode: receipt.verification_mode,
    label: tier.shortLabel,
    commitCount: receipt.commit_shas.length,
    diffstatSummary: diff.compact,
    additions: diff.additions,
    deletions: diff.deletions,
    exitCode: receipt.test_exit_code,
    passing: receipt.test_exit_code === 0,
  };
}

export function buildOccMovePayload(params: {
  expectedVersion: number;
  targetColumn: CardColumn;
  targetRank?: string | undefined;
  actor?: ActorContext | undefined;
  idempotencyKey?: string | undefined;
}): OccMovePayload {
  const payload: OccMovePayload = {
    expected_version: params.expectedVersion,
    column: params.targetColumn,
  };
  if (params.targetRank !== undefined && params.targetRank.length > 0) {
    payload.rank = params.targetRank;
  }
  if (params.actor !== undefined) {
    payload.actor = params.actor;
  }
  if (params.idempotencyKey !== undefined && params.idempotencyKey.length > 0) {
    payload.idempotency_key = params.idempotencyKey;
  }
  return payload;
}

export function computeNextRankForColumn(
  columnCards: ReadonlyArray<Pick<BoardCardView, 'id' | 'rank'>>,
  targetIndex: number,
  movingCardId?: string,
): string {
  const filtered = columnCards.filter((c) => c.id !== movingCardId);
  if (filtered.length === 0) {
    return '000010';
  }

  const clampedIndex = Math.max(0, Math.min(targetIndex, filtered.length));
  const prev = clampedIndex > 0 ? filtered[clampedIndex - 1] : undefined;
  const next = clampedIndex < filtered.length ? filtered[clampedIndex] : undefined;

  if (!prev && next) {
    const num = Number.parseInt(next.rank, 10);
    if (Number.isFinite(num) && num > 1) {
      return String(Math.floor(num / 2)).padStart(6, '0');
    }
    return `000000_${next.rank}`;
  }

  if (prev && !next) {
    const num = Number.parseInt(prev.rank, 10);
    if (Number.isFinite(num)) {
      return String(num + 10).padStart(6, '0');
    }
    return `${prev.rank}_z`;
  }

  if (prev && next) {
    const prevNum = Number.parseInt(prev.rank, 10);
    const nextNum = Number.parseInt(next.rank, 10);
    if (Number.isFinite(prevNum) && Number.isFinite(nextNum) && nextNum - prevNum > 1) {
      return String(Math.floor((prevNum + nextNum) / 2)).padStart(6, '0');
    }
    return `${prev.rank}_m`;
  }

  return '000010';
}

function safeParseRecord(json: string | null): Record<string, unknown> | null {
  if (!json) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractCardReviewDecision(
  card:
    | Pick<BoardCardView, 'metadata_json'>
    | { metadata_json?: string | null | undefined },
): ReviewDecision | null {
  const metadata = safeParseRecord(card.metadata_json ?? null);
  if (!metadata) {
    return null;
  }
  const raw = metadata.review_decision;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const verdict = rec.verdict;
  if (verdict !== 'approved' && verdict !== 'denied') {
    return null;
  }
  const reviewerId =
    typeof rec.reviewer_id === 'string' ? rec.reviewer_id.trim() : '';
  const decidedAt =
    typeof rec.decided_at === 'string' ? rec.decided_at.trim() : '';
  const eventSeq = rec.event_seq;
  if (
    reviewerId.length === 0 ||
    decidedAt.length === 0 ||
    typeof eventSeq !== 'number' ||
    !Number.isInteger(eventSeq) ||
    eventSeq < 1
  ) {
    return null;
  }
  if (
    rec.note !== undefined &&
    rec.note !== null &&
    typeof rec.note !== 'string'
  ) {
    return null;
  }
  return {
    verdict,
    reviewer_id: reviewerId,
    note: typeof rec.note === 'string' ? rec.note : null,
    decided_at: decidedAt,
    event_seq: eventSeq,
  };
}

export type ProgressSource = 'agent' | 'system';

export type ProgressFreshness = 'fresh' | 'stale' | 'cold';

export const PROGRESS_PULSE_MS = 10_000;
export const PROGRESS_STALE_MS = 3 * 60_000;
export const PROGRESS_COLD_MS = 6 * 60_000;
export const PROGRESS_HISTORY_LIMIT = 5;

export function progressFreshness(ageMs: number): ProgressFreshness {
  if (!Number.isFinite(ageMs) || ageMs <= PROGRESS_STALE_MS) {
    return 'fresh';
  }
  if (ageMs > PROGRESS_COLD_MS) {
    return 'cold';
  }
  return 'stale';
}

export function formatCompactAge(ageMs: number): string {
  const safeMs = Number.isFinite(ageMs) ? Math.max(0, ageMs) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${String(totalSeconds)}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${String(totalMinutes)}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0
    ? `${String(hours)}h ${String(remMinutes)}m`
    : `${String(hours)}h`;
}

export interface AgentProgressEntry {
  summary: string;
  percent: number | null;
  at: string;
  source: ProgressSource;
}

export interface AgentProgress extends AgentProgressEntry {
  history: AgentProgressEntry[];
}

// One pass, newest first. A new claim by the same agent starts a fresh stream.
export function latestAgentProgress(
  cards: readonly BoardCardView[],
  events: readonly EventRecord[],
): Map<string, AgentProgress> {
  const active = new Map(cards.filter(card => card.active_lease_agent_id).map(card => [card.id, card]));
  const historyByCard = new Map<string, AgentProgressEntry[]>();
  for (const event of [...events].sort((a, b) => b.seq - a.seq)) {
    const card = active.get(event.entity_id);
    if (!card || event.entity_type !== 'card') continue;
    if (['card.claimed', 'card.released', 'card.lease_expired', 'card.completed'].includes(event.event_type)) {
      active.delete(card.id);
      continue;
    }
    if (event.event_type !== 'card.progress' && event.event_type !== 'card.heartbeat') continue;
    const payload = safeParseRecord(event.payload_json);
    if (!payload) continue;
    const source: ProgressSource = payload.source === 'system' ? 'system' : 'agent';
    if (source !== 'system' && event.actor_id !== card.active_lease_agent_id) continue;
    if (card.lease) {
      if (Date.parse(event.created_at) < Date.parse(card.lease.created_at)) continue;
      if (payload.lease_token != null && payload.lease_token !== card.lease.lease_token) continue;
    }
    const summary = payload.summary ?? payload.progress_note;
    if (typeof summary !== 'string' || !summary.trim()) continue;
    const percent = payload.percent_complete;
    const entry: AgentProgressEntry = {
      summary: summary.trim(),
      percent: typeof percent === 'number' && percent >= 0 && percent <= 100 ? percent : null,
      at: event.created_at,
      source,
    };
    const entries = historyByCard.get(card.id) ?? [];
    entries.push(entry);
    historyByCard.set(card.id, entries);
    if (entries.length >= PROGRESS_HISTORY_LIMIT) {
      active.delete(card.id);
    }
  }
  const result = new Map<string, AgentProgress>();
  for (const [cardId, entries] of historyByCard) {
    const latest = entries[0];
    if (latest) {
      result.set(cardId, { ...latest, history: entries });
    }
  }
  return result;
}

export function summarizeEventTransition(event: EventRecord): {
  summary: string;
  transition: string | null;
} {
  const before = safeParseRecord(event.before_json);
  const after = safeParseRecord(event.after_json);
  const payload = safeParseRecord(event.payload_json);

  const beforeCol = typeof before?.column === 'string' ? before.column : null;
  const afterCol = typeof after?.column === 'string' ? after.column : null;
  const beforeVer = typeof before?.version === 'number' ? before.version : null;
  const afterVer = typeof after?.version === 'number' ? after.version : null;

  let transition: string | null = null;
  if (beforeCol && afterCol && beforeCol !== afterCol) {
    transition = `${beforeCol} → ${afterCol}`;
  } else if (beforeVer !== null && afterVer !== null && beforeVer !== afterVer) {
    transition = `v${String(beforeVer)} → v${String(afterVer)}`;
  }

  if (event.event_type === 'card.progress' || event.event_type === 'card.heartbeat') {
    const rawNote =
      typeof payload?.summary === 'string'
        ? payload.summary
        : typeof payload?.progress_note === 'string'
          ? payload.progress_note
          : null;
    const note = rawNote && rawNote.trim().length > 0 ? rawNote.trim() : null;
    const pct =
      typeof payload?.percent_complete === 'number' &&
      Number.isFinite(payload.percent_complete)
        ? `${String(payload.percent_complete)}%`
        : null;
    if (event.event_type === 'card.progress') {
      if (note || pct) {
        return {
          summary: note ?? `Progress on ${event.entity_id}`,
          transition: pct ?? transition,
        };
      }
    } else if (note) {
      return {
        summary: note,
        transition: pct ?? transition,
      };
    }
  }

  if (event.event_type === 'card.claimed') {
    const token = typeof payload?.lease_token === 'number' ? `fence #${String(payload.lease_token)}` : null;
    return {
      summary: `Claimed ${event.entity_id}`,
      transition: transition ?? token,
    };
  }

  if (event.event_type === 'card.completed' || event.event_type === 'receipt.verified') {
    const mode = typeof payload?.verification_mode === 'string' ? payload.verification_mode.toUpperCase() : null;
    return {
      summary: `Receipt ${mode ?? 'RECORDED'} on ${event.entity_id}`,
      transition,
    };
  }

  if (event.event_type === 'card.lease_expired') {
    return {
      summary: `Lease expired on ${event.entity_id}; requeued`,
      transition,
    };
  }

  if (event.event_type === 'card.dead_lettered') {
    return {
      summary: `Card ${event.entity_id} exceeded max reclaims → blocked`,
      transition,
    };
  }

  if (event.event_type === 'card.commented' && typeof payload?.body === 'string') {
    return {
      summary: payload.body,
      transition: typeof payload.kind === 'string' ? payload.kind : transition,
    };
  }

  if (
    event.event_type === 'card.review_approved' ||
    event.event_type === 'card.review_denied'
  ) {
    const verdict =
      typeof payload?.verdict === 'string'
        ? payload.verdict
        : event.event_type === 'card.review_approved'
          ? 'approved'
          : 'denied';
    const label = verdict === 'approved' ? 'Approved' : 'Denied';
    const note =
      typeof payload?.note === 'string' && payload.note.length > 0
        ? `: ${payload.note}`
        : '';
    return {
      summary: `${label} ${event.entity_id}${note}`,
      transition,
    };
  }

  if (after && typeof after.title === 'string' && event.event_type === 'card.created') {
    return {
      summary: `Created "${after.title}"`,
      transition: afterCol ? `→ ${afterCol}` : null,
    };
  }

  return {
    summary: `${event.event_type} · ${event.entity_id}`,
    transition,
  };
}

function emptyColumnCounts(): BoardSnapshotOutput['counts'] {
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

function recalculateSnapshotCounts(cards: ReadonlyArray<BoardCardView>): {
  counts: BoardSnapshotOutput['counts'];
  ready_count: number;
} {
  const counts = emptyColumnCounts();
  let readyCount = 0;
  for (const card of cards) {
    counts[card.column] += 1;
    if (isCardReadyAndUnclaimed(card)) {
      readyCount += 1;
    }
  }
  return { counts, ready_count: readyCount };
}

function toCardSummary(card: BoardCardView): BoardSnapshotCardSummary {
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
    requires_approval: card.requires_approval === true,
    version: card.version,
    blocked_by: card.blocked_by,
    active_lease_agent_id: card.active_lease_agent_id,
    ...(card.group_id !== undefined ? { group_id: card.group_id } : {}),
    ...(card.display_id !== undefined ? { display_id: card.display_id } : {}),
    ...(card.waiting_for_human !== undefined ? { waiting_for_human: card.waiting_for_human } : {}),
    ...(card.started_by !== undefined ? { started_by: card.started_by } : {}),
    ...(card.manual_order !== undefined ? { manual_order: card.manual_order } : {}),
    ...(card.yolo_mode !== undefined ? { yolo_mode: card.yolo_mode } : {}),
    ...(card.yolo_role !== undefined ? { yolo_role: card.yolo_role } : {}),
    ...(card.yolo_chain_target_ids !== undefined
      ? { yolo_chain_target_ids: card.yolo_chain_target_ids }
      : {}),
    ...(card.derived_blocked !== undefined ? { derived_blocked: card.derived_blocked } : {}),
  };
}

function parseCardRecord(obj: Record<string, unknown>): Card | null {
  if (
    typeof obj.id !== 'string' ||
    typeof obj.title !== 'string' ||
    typeof obj.column !== 'string' ||
    typeof obj.priority !== 'string' ||
    typeof obj.rank !== 'string' ||
    typeof obj.version !== 'number'
  ) {
    return null;
  }
  const yoloMode: YoloMode | undefined =
    obj.yolo_mode === 'off' || obj.yolo_mode === 'yolo' || obj.yolo_mode === 'yolo_before'
      ? obj.yolo_mode
      : undefined;
  const yoloRole =
    obj.yolo_role === 'none' ||
    obj.yolo_role === 'intermediate' ||
    obj.yolo_role === 'target' ||
    obj.yolo_role === 'stop_before'
      ? obj.yolo_role
      : undefined;
  return {
    id: obj.id,
    requires_approval: obj.requires_approval === true,
    title: obj.title,
    description: typeof obj.description === 'string' ? obj.description : '',
    column: obj.column as CardColumn,
    priority: obj.priority as Priority,
    rank: obj.rank,
    department: typeof obj.department === 'string' ? obj.department : null,
    repo: typeof obj.repo === 'string' ? obj.repo : null,
    branch: typeof obj.branch === 'string' ? obj.branch : null,
    worktree_path: typeof obj.worktree_path === 'string' ? obj.worktree_path : null,
    pr_url: typeof obj.pr_url === 'string' ? obj.pr_url : null,
    target_release: typeof obj.target_release === 'string' ? obj.target_release : null,
    semver_bump: (typeof obj.semver_bump === 'string' ? obj.semver_bump : 'none') as SemverBump,
    version: obj.version,
    reclaim_count: typeof obj.reclaim_count === 'number' ? obj.reclaim_count : 0,
    max_reclaims: typeof obj.max_reclaims === 'number' ? obj.max_reclaims : 3,
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string') : [],
    metadata_json: typeof obj.metadata_json === 'string' ? obj.metadata_json : '{}',
    ...(typeof obj.completion_summary === 'string'
      ? { completion_summary: obj.completion_summary }
      : {}),
    ...(obj.group_id === null || typeof obj.group_id === 'string'
      ? { group_id: obj.group_id }
      : {}),
    ...(obj.display_seq === null || typeof obj.display_seq === 'number'
      ? { display_seq: obj.display_seq }
      : {}),
    ...(obj.display_id === null || typeof obj.display_id === 'string'
      ? { display_id: obj.display_id }
      : {}),
    ...(typeof obj.waiting_for_human === 'boolean'
      ? { waiting_for_human: obj.waiting_for_human }
      : {}),
    ...(obj.question_text === null || typeof obj.question_text === 'string'
      ? { question_text: obj.question_text }
      : {}),
    ...(obj.asked_at === null || typeof obj.asked_at === 'string'
      ? { asked_at: obj.asked_at }
      : {}),
    ...(obj.asked_by === null || typeof obj.asked_by === 'string'
      ? { asked_by: obj.asked_by }
      : {}),
    ...(obj.started_by === null || typeof obj.started_by === 'string'
      ? { started_by: obj.started_by }
      : {}),
    ...(typeof obj.manual_order === 'number' ? { manual_order: obj.manual_order } : {}),
    ...(yoloMode !== undefined ? { yolo_mode: yoloMode } : {}),
    ...(yoloRole !== undefined ? { yolo_role: yoloRole } : {}),
    ...(Array.isArray(obj.yolo_chain_target_ids)
      ? {
          yolo_chain_target_ids: obj.yolo_chain_target_ids.filter(
            (x): x is string => typeof x === 'string',
          ),
        }
      : {}),
    ...(typeof obj.derived_blocked === 'boolean'
      ? { derived_blocked: obj.derived_blocked }
      : {}),
    created_at: typeof obj.created_at === 'string' ? obj.created_at : new Date().toISOString(),
    updated_at: typeof obj.updated_at === 'string' ? obj.updated_at : new Date().toISOString(),
  };
}

export function cardToView(
  card: Card,
  extras?: {
    blocked_by?: string[] | undefined;
    active_lease_agent_id?: string | null | undefined;
    lease?: Lease | null | undefined;
    latest_receipt?: Receipt | null | undefined;
    latest_artifact?: Artifact | null | undefined;
    review_verdict?: ReviewVerdict | undefined;
    needs_agent_sync?: boolean | undefined;
    derived_blocked?: boolean | undefined;
  },
): BoardCardView {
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
    requires_approval: card.requires_approval === true,
    version: card.version,
    blocked_by: extras?.blocked_by ?? [],
    active_lease_agent_id: extras?.active_lease_agent_id ?? null,
    description: card.description,
    branch: card.branch,
    worktree_path: card.worktree_path,
    pr_url: card.pr_url,
    reclaim_count: card.reclaim_count,
    max_reclaims: card.max_reclaims,
    tags: card.tags,
    metadata_json: card.metadata_json,
    created_at: card.created_at,
    updated_at: card.updated_at,
    lease: extras?.lease ?? null,
    latest_receipt: extras?.latest_receipt ?? null,
    latest_artifact: extras?.latest_artifact ?? null,
    ...(card.group_id !== undefined ? { group_id: card.group_id } : {}),
    ...(card.display_seq !== undefined ? { display_seq: card.display_seq } : {}),
    ...(card.display_id !== undefined ? { display_id: card.display_id } : {}),
    ...(card.waiting_for_human !== undefined
      ? { waiting_for_human: card.waiting_for_human }
      : {}),
    ...(card.question_text !== undefined ? { question_text: card.question_text } : {}),
    ...(card.asked_at !== undefined ? { asked_at: card.asked_at } : {}),
    ...(card.asked_by !== undefined ? { asked_by: card.asked_by } : {}),
    ...(card.started_by !== undefined ? { started_by: card.started_by } : {}),
    ...(card.manual_order !== undefined ? { manual_order: card.manual_order } : {}),
    ...(card.yolo_mode !== undefined ? { yolo_mode: card.yolo_mode } : {}),
    ...(card.yolo_role !== undefined ? { yolo_role: card.yolo_role } : {}),
    ...(card.yolo_chain_target_ids !== undefined
      ? { yolo_chain_target_ids: card.yolo_chain_target_ids }
      : {}),
    ...(extras?.derived_blocked !== undefined
      ? { derived_blocked: extras.derived_blocked }
      : card.derived_blocked !== undefined
        ? { derived_blocked: card.derived_blocked }
        : {}),
    ...(card.completion_summary !== undefined
      ? { completion_summary: card.completion_summary }
      : {}),
    ...(extras?.review_verdict !== undefined
      ? { review_verdict: extras.review_verdict }
      : {}),
    ...(extras?.needs_agent_sync !== undefined
      ? { needs_agent_sync: extras.needs_agent_sync }
      : {}),
  };
}

/**
 * Pure projection reducer that applies a typed SSE EventRecord to the current
 * OpsBoardState idempotently using `latest_event_seq`.
 */
export function applySseEventToSnapshot(
  state: OpsBoardState,
  event: EventRecord,
): OpsBoardState {
  if (event.seq <= state.snapshot.latest_event_seq) {
    return state;
  }

  let nextCards = [...state.cards];
  let nextGroups = state.groups ? [...state.groups] : undefined;
  let nextDeps = state.dependencies ? [...state.dependencies] : undefined;
  let nextDepartments = state.departments;
  let nextAgents = state.agents;
  let nextSnapshotActiveAgents = state.snapshot.active_agents;
  const nextEvents = [event, ...state.events.filter((e) => e.id !== event.id)].slice(0, 200);
  const nextReceiptsByCard = { ...state.receiptsByCard };
  const nextArtifactsByCard = { ...state.artifactsByCard };
  const afterObj = safeParseRecord(event.after_json);
  const payloadObj = safeParseRecord(event.payload_json);

  if (event.entity_type === 'card') {
    if (event.event_type === 'card.deleted' || event.event_type === 'card.proposal_withdrawn' || event.event_type === 'proposal.withdrawn') {
      nextCards = nextCards.filter((c) => c.id !== event.entity_id);
      if (nextDeps) {
        nextDeps = nextDeps.filter(
          (d) => d.card_id !== event.entity_id && d.depends_on_id !== event.entity_id,
        );
      }
    } else if (afterObj) {
      const parsedCard = parseCardRecord(afterObj);
      const existingIndex = nextCards.findIndex((c) => c.id === event.entity_id);

      if (parsedCard) {
        const existing = existingIndex >= 0 ? nextCards[existingIndex] : undefined;
        let nextLease = existing?.lease ?? null;
        let nextLeaseAgent = existing?.active_lease_agent_id ?? null;

        if (event.event_type === 'card.claimed') {
          nextLeaseAgent = event.actor_id;
          nextLease = {
            id: typeof payloadObj?.lease_id === 'string' ? payloadObj.lease_id : `lease_${event.id}`,
            card_id: parsedCard.id,
            agent_id: event.actor_id,
            session_id: event.session_id ?? 'live-session',
            lease_token:
              typeof payloadObj?.lease_token === 'number'
                ? payloadObj.lease_token
                : (existing?.lease?.lease_token ?? 0) + 1,
            lease_expires_at:
              typeof payloadObj?.lease_expires_at === 'string'
                ? payloadObj.lease_expires_at
                : new Date(Date.now() + 900_000).toISOString(),
            last_heartbeat_at: event.created_at,
            latest_artifact_id: existing?.latest_artifact?.id ?? null,
            status: 'active',
            created_at: event.created_at,
          };
        } else if (
          event.event_type === 'card.released' ||
          event.event_type === 'card.completed' ||
          event.event_type === 'card.lease_expired' ||
          event.event_type === 'card.dead_lettered' ||
          (event.event_type === 'card.review_denied' &&
            (parsedCard.column === 'ready' ||
              (typeof payloadObj?.released_lease_token === 'number' &&
                Number.isFinite(payloadObj.released_lease_token))))
        ) {
          nextLeaseAgent = null;
          nextLease = null;
        }

        const parsedReviewDecision = extractCardReviewDecision(parsedCard);
        let nextReviewVerdict = existing?.review_verdict;
        let nextNeedsAgentSync = existing?.needs_agent_sync;

        if (event.event_type === 'card.review_approved') {
          nextReviewVerdict = 'approved';
          nextNeedsAgentSync = true;
        } else if (event.event_type === 'card.review_denied') {
          nextReviewVerdict = 'denied';
          nextNeedsAgentSync = true;
        } else if (
          event.event_type === 'card.claimed' ||
          event.event_type === 'card.completed'
        ) {
          nextNeedsAgentSync = false;
          nextReviewVerdict = undefined;
        } else if (parsedCard.column === 'review') {
          nextReviewVerdict = parsedReviewDecision?.verdict;
        } else if (
          (parsedCard.column === 'in_progress' || parsedCard.column === 'ready') &&
          parsedReviewDecision?.verdict === 'denied' &&
          nextNeedsAgentSync
        ) {
          nextReviewVerdict = 'denied';
        } else if (parsedCard.column === 'done' || parsedCard.column === 'archived') {
          nextReviewVerdict = undefined;
          nextNeedsAgentSync = false;
        }

        const merged = cardToView(parsedCard, {
          blocked_by: existing?.blocked_by ?? [],
          active_lease_agent_id: nextLeaseAgent,
          lease: nextLease,
          latest_receipt: existing?.latest_receipt ?? null,
          latest_artifact: existing?.latest_artifact ?? null,
          ...(nextReviewVerdict !== undefined
            ? { review_verdict: nextReviewVerdict }
            : {}),
          ...(nextNeedsAgentSync !== undefined
            ? { needs_agent_sync: nextNeedsAgentSync }
            : {}),
        });

        if (existingIndex >= 0) {
          nextCards[existingIndex] = merged;
        } else {
          nextCards.push(merged);
        }
      } else if (existingIndex >= 0) {
        const existing = nextCards[existingIndex];
        if (existing) {
          const updated: BoardCardView = {
            ...existing,
            column:
              typeof afterObj.column === 'string'
                ? (afterObj.column as CardColumn)
                : existing.column,
            version:
              typeof afterObj.version === 'number' ? afterObj.version : existing.version + 1,
            updated_at: event.created_at,
          };
          if (event.event_type === 'card.lease_expired' || event.event_type === 'card.dead_lettered') {
            updated.active_lease_agent_id = null;
            updated.lease = null;
            if (typeof afterObj.reclaim_count === 'number') {
              updated.reclaim_count = afterObj.reclaim_count;
            }
          }
          nextCards[existingIndex] = updated;
        }
      }
    } else if (event.event_type === 'card.heartbeat') {
      const idx = nextCards.findIndex((c) => c.id === event.entity_id);
      const existing = idx >= 0 ? nextCards[idx] : undefined;
      if (existing && existing.lease) {
        nextCards[idx] = {
          ...existing,
          lease: {
            ...existing.lease,
            last_heartbeat_at: event.created_at,
            lease_expires_at:
              typeof payloadObj?.lease_expires_at === 'string'
                ? payloadObj.lease_expires_at
                : existing.lease.lease_expires_at,
          },
        };
      }
    }
  } else if (event.entity_type === 'artifact' && afterObj && typeof afterObj.card_id === 'string') {
    const artifactCardId = afterObj.card_id;
    const artifact: Artifact = {
      id: typeof afterObj.id === 'string' ? afterObj.id : event.entity_id,
      card_id: artifactCardId,
      agent_id: typeof afterObj.agent_id === 'string' ? afterObj.agent_id : event.actor_id,
      kind: typeof afterObj.kind === 'string' ? afterObj.kind : 'log',
      mime_type: typeof afterObj.mime_type === 'string' ? afterObj.mime_type : 'text/plain',
      sha256: typeof afterObj.sha256 === 'string' ? afterObj.sha256 : '0'.repeat(64),
      byte_size: typeof afterObj.byte_size === 'number' ? afterObj.byte_size : 0,
      storage_path: typeof afterObj.storage_path === 'string' ? afterObj.storage_path : '',
      label: typeof afterObj.label === 'string' ? afterObj.label : null,
      created_at: typeof afterObj.created_at === 'string' ? afterObj.created_at : event.created_at,
    };
    const existingArtifacts = nextArtifactsByCard[artifactCardId] ?? [];
    nextArtifactsByCard[artifactCardId] = [artifact, ...existingArtifacts];
    nextCards = nextCards.map((c) =>
      c.id === artifactCardId ? { ...c, latest_artifact: artifact } : c,
    );
  } else if (event.entity_type === 'receipt' && afterObj && typeof afterObj.card_id === 'string') {
    const receiptCardId = afterObj.card_id;
    const receipt: Receipt = {
      id: typeof afterObj.id === 'string' ? afterObj.id : event.entity_id,
      card_id: receiptCardId,
      agent_id: typeof afterObj.agent_id === 'string' ? afterObj.agent_id : event.actor_id,
      lease_token: typeof afterObj.lease_token === 'number' ? afterObj.lease_token : 1,
      branch: typeof afterObj.branch === 'string' ? afterObj.branch : 'main',
      commit_shas: Array.isArray(afterObj.commit_shas)
        ? afterObj.commit_shas.filter((s): s is string => typeof s === 'string')
        : [],
      diffstat: typeof afterObj.diffstat === 'string' ? afterObj.diffstat : '',
      test_command: typeof afterObj.test_command === 'string' ? afterObj.test_command : '',
      test_exit_code: typeof afterObj.test_exit_code === 'number' ? afterObj.test_exit_code : 0,
      test_output_tail:
        typeof afterObj.test_output_tail === 'string' ? afterObj.test_output_tail : '',
      artifact_ids: Array.isArray(afterObj.artifact_ids)
        ? afterObj.artifact_ids.filter((s): s is string => typeof s === 'string')
        : [],
      verification_mode: parseVerificationMode(afterObj.verification_mode),
      verification_details: null,
      verified_at: typeof afterObj.verified_at === 'string' ? afterObj.verified_at : null,
      created_at: typeof afterObj.created_at === 'string' ? afterObj.created_at : event.created_at,
    };
    const existingReceipts = nextReceiptsByCard[receiptCardId] ?? [];
    nextReceiptsByCard[receiptCardId] = [receipt, ...existingReceipts];
    nextCards = nextCards.map((c) =>
      c.id === receiptCardId ? { ...c, latest_receipt: receipt } : c,
    );
  } else if (event.entity_type === 'dependency') {
    if (event.event_type === 'dependency.added' && afterObj) {
      const cardId = typeof afterObj.card_id === 'string' ? afterObj.card_id : null;
      const dependsOnId = typeof afterObj.depends_on_id === 'string' ? afterObj.depends_on_id : null;
      if (cardId && dependsOnId) {
        const list = nextDeps ?? [];
        if (!list.some((d) => d.card_id === cardId && d.depends_on_id === dependsOnId)) {
          list.push({
            card_id: cardId,
            depends_on_id: dependsOnId,
            created_at:
              typeof afterObj.created_at === 'string' ? afterObj.created_at : event.created_at,
          });
        }
        nextDeps = list;
        const target = nextCards.find((c) => c.id === dependsOnId);
        if (target && target.column !== 'done') {
          nextCards = nextCards.map((c) =>
            c.id === cardId && !c.blocked_by.includes(dependsOnId)
              ? {
                  ...c,
                  blocked_by: [...c.blocked_by, dependsOnId],
                  derived_blocked: true,
                }
              : c,
          );
        }
      }
    } else if (event.event_type === 'dependency.removed' && payloadObj) {
      const cardId = typeof payloadObj.card_id === 'string' ? payloadObj.card_id : null;
      const dependsOnId = typeof payloadObj.depends_on_id === 'string' ? payloadObj.depends_on_id : null;
      if (cardId && dependsOnId) {
        if (nextDeps) {
          nextDeps = nextDeps.filter(
            (d) => !(d.card_id === cardId && d.depends_on_id === dependsOnId),
          );
        }
        nextCards = nextCards.map((c) => {
          if (c.id !== cardId) return c;
          const nextBlocked = c.blocked_by.filter((id) => id !== dependsOnId);
          return {
            ...c,
            blocked_by: nextBlocked,
            derived_blocked: c.column === 'blocked' || nextBlocked.length > 0,
          };
        });
      }
    }
  } else if (event.entity_type === 'group') {
    if (afterObj && typeof afterObj.id === 'string' && typeof afterObj.name === 'string' && typeof afterObj.prefix === 'string') {
      const group: Group = {
        id: afterObj.id,
        name: afterObj.name,
        prefix: afterObj.prefix,
        color: typeof afterObj.color === 'string' ? afterObj.color : null,
        position: typeof afterObj.position === 'number' ? afterObj.position : 0,
        next_seq: typeof afterObj.next_seq === 'number' ? afterObj.next_seq : 1,
        created_at: typeof afterObj.created_at === 'string' ? afterObj.created_at : event.created_at,
        updated_at: typeof afterObj.updated_at === 'string' ? afterObj.updated_at : event.created_at,
      };
      const list = nextGroups ?? [];
      const idx = list.findIndex((g) => g.id === group.id);
      if (idx >= 0) {
        list[idx] = group;
      } else {
        list.push(group);
      }
      nextGroups = list;
    } else if (payloadObj?.action === 'reorder_group_cards' && Array.isArray(payloadObj.card_ids)) {
      const orderMap = new Map<string, number>();
      payloadObj.card_ids.forEach((id, i) => {
        if (typeof id === 'string') orderMap.set(id, i);
      });
      nextCards = nextCards.map((c) =>
        orderMap.has(c.id) ? { ...c, manual_order: orderMap.get(c.id) } : c,
      );
    }
  } else if (event.entity_type === 'task_note' && event.event_type === 'task_note.created') {
    if (payloadObj?.cleared_waiting_for_human === true && typeof payloadObj.card_id === 'string') {
      nextCards = nextCards.map((c) =>
        c.id === payloadObj.card_id
          ? { ...c, waiting_for_human: false, question_text: null, asked_at: null, asked_by: null }
          : c,
      );
    }
  } else if (event.event_type === 'department.upserted' && afterObj && typeof afterObj.id === 'string') {
    const deptId = afterObj.id;
    const existingDept = state.departments.find((d) => d.id === deptId);
    const wipLimit =
      typeof afterObj.wip_limit === 'number' && Number.isInteger(afterObj.wip_limit) && afterObj.wip_limit >= 0
        ? afterObj.wip_limit
        : existingDept?.wip_limit ?? 0;
    const activeCount =
      typeof afterObj.active_count === 'number' && Number.isFinite(afterObj.active_count)
        ? afterObj.active_count
        : existingDept?.active_count;
    const atCapacity =
      typeof afterObj.at_capacity === 'boolean'
        ? afterObj.at_capacity
        : wipLimit > 0 && activeCount !== undefined
          ? activeCount >= wipLimit
          : false;
    const updatedDept: Department = {
      id: deptId,
      name: typeof afterObj.name === 'string' && afterObj.name.trim().length > 0 ? afterObj.name : existingDept?.name ?? deptId.toUpperCase(),
      hue: typeof afterObj.hue === 'string' && afterObj.hue.trim().length > 0 ? afterObj.hue : existingDept?.hue ?? getDepartmentHue(deptId),
      wip_limit: wipLimit,
      model_policy_json: typeof afterObj.model_policy_json === 'string' ? afterObj.model_policy_json : existingDept?.model_policy_json ?? '{}',
      budget_cap_usd: typeof afterObj.budget_cap_usd === 'number' || afterObj.budget_cap_usd === null ? afterObj.budget_cap_usd : existingDept?.budget_cap_usd ?? null,
      room_zone_json: typeof afterObj.room_zone_json === 'string' ? afterObj.room_zone_json : existingDept?.room_zone_json ?? '{}',
      created_at: typeof afterObj.created_at === 'string' ? afterObj.created_at : existingDept?.created_at ?? event.created_at,
      ...(activeCount !== undefined ? { active_count: activeCount } : {}),
      at_capacity: atCapacity,
    };
    const idx = state.departments.findIndex((d) => d.id === deptId);
    nextDepartments =
      idx >= 0
        ? state.departments.map((d, i) => (i === idx ? updatedDept : d))
        : [...state.departments, updatedDept];
  } else if (event.event_type === 'agent.offline') {
    const offlineAgentId =
      typeof afterObj?.id === 'string' && afterObj.id.trim().length > 0
        ? afterObj.id.trim()
        : event.entity_id;
    nextAgents = state.agents.map((agent) =>
      agent.id === offlineAgentId
        ? { ...agent, status: 'offline' as const, current_card_id: null }
        : agent,
    );
    nextSnapshotActiveAgents = state.snapshot.active_agents.filter(
      (agent) => agent.id !== offlineAgentId,
    );
  }

  const { counts, ready_count } = recalculateSnapshotCounts(nextCards);

  const offlineAgentIds = new Set(
    nextAgents.filter((a) => a.status === 'offline').map((a) => a.id),
  );
  const activeAgents: BoardSnapshotAgentSummary[] = nextCards
    .filter(
      (c) =>
        c.column === 'in_progress' &&
        c.active_lease_agent_id !== null &&
        !offlineAgentIds.has(c.active_lease_agent_id),
    )
    .map((c) => ({
      id: c.active_lease_agent_id as string,
      display_name: c.active_lease_agent_id as string,
      department_id: c.department,
      status: 'working' as const,
      current_card_id: c.id,
    }));

  return {
    ...state,
    departments: nextDepartments,
    agents: nextAgents,
    ...(nextGroups !== undefined ? { groups: nextGroups } : {}),
    ...(nextDeps !== undefined ? { dependencies: nextDeps } : {}),
    snapshot: {
      counts,
      cards: nextCards.map(toCardSummary),
      ready_count,
      active_agents:
        activeAgents.length > 0 ? activeAgents : nextSnapshotActiveAgents,
      latest_event_seq: event.seq,
      truncated: state.snapshot.truncated,
    },
    cards: nextCards,
    receiptsByCard: nextReceiptsByCard,
    artifactsByCard: nextArtifactsByCard,
    events: nextEvents,
  };
}

export function createDemoBoardData(nowMs: number = Date.now()): OpsBoardState {
  const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

  const departments: Department[] = [
    {
      id: 'core',
      name: 'Core Systems',
      hue: '#2bb3a3',
      wip_limit: 4,
      model_policy_json: JSON.stringify({ preferred_tier: 'cheap', require_tests_before_done: true }),
      budget_cap_usd: 40,
      room_zone_json: JSON.stringify({ x: 0, y: 0, width: 12, height: 10, sign_label: 'CORE' }),
      created_at: iso(-86_400_000 * 4),
    },
    {
      id: 'qa',
      name: 'Verification & QA',
      hue: '#e0a63e',
      wip_limit: 3,
      model_policy_json: JSON.stringify({ preferred_tier: 'cheap', require_tests_before_done: true }),
      budget_cap_usd: 25,
      room_zone_json: JSON.stringify({ x: 12, y: 0, width: 10, height: 10, sign_label: 'QA' }),
      created_at: iso(-86_400_000 * 4),
    },
    {
      id: 'art',
      name: 'Pixel Studio',
      hue: '#e07a63',
      wip_limit: 2,
      model_policy_json: JSON.stringify({ preferred_tier: 'neon', require_tests_before_done: false }),
      budget_cap_usd: 30,
      room_zone_json: JSON.stringify({ x: 0, y: 10, width: 12, height: 10, sign_label: 'ART' }),
      created_at: iso(-86_400_000 * 4),
    },
    {
      id: 'sound',
      name: 'Telemetry & Audio',
      hue: '#a394e8',
      wip_limit: 2,
      model_policy_json: JSON.stringify({ preferred_tier: 'cheap' }),
      budget_cap_usd: 15,
      room_zone_json: JSON.stringify({ x: 12, y: 10, width: 10, height: 10, sign_label: 'SOUND' }),
      created_at: iso(-86_400_000 * 4),
    },
  ];

  const demoArtifacts: Record<string, Artifact[]> = {
    t_007: [
      {
        id: 'art_ops_preview',
        card_id: 't_007',
        agent_id: 'claude-sonnet-4',
        kind: 'screenshot',
        mime_type: 'image/png',
        sha256: '4b9c21d7e812fa9140a3d5278e83c4b11a0848a0d5c89e4b3c02b2a4d772ef91',
        byte_size: 48210,
        storage_path: '.bates/artifacts/art_ops_preview.png',
        label: 'dark-matte-ops-board.png',
        created_at: iso(-240_000),
      },
    ],
    t_009: [
      {
        id: 'art_cli_transcript',
        card_id: 't_009',
        agent_id: 'codex-mini',
        kind: 'log',
        mime_type: 'text/plain',
        sha256: '9f32e1b8c401763da7c9b6447c3211a8492e16c8d30f4e01b92a11c348905f20',
        byte_size: 3840,
        storage_path: '.bates/artifacts/art_cli_transcript.log',
        label: 'cli-smoke-trace.log',
        created_at: iso(-540_000),
      },
    ],
  };

  const demoReceipts: Record<string, Receipt[]> = {
    t_006: [
      {
        id: 'rcpt_006_1',
        card_id: 't_006',
        agent_id: 'gemini-flash-2',
        lease_token: 4,
        branch: 'feat/t006-http-sse-server',
        commit_shas: ['a41e88c9d2f1087c11a20e3f92b411c8a91e0421', 'f82c10d3e7b90a1241c82b71d0e54f2238a910bb'],
        diffstat: '7 files changed, 642 insertions(+), 19 deletions(-)',
        test_command: 'npm run test:run -- packages/server/test/server.test.ts',
        test_exit_code: 0,
        test_output_tail:
          '✓ packages/server/test/server.test.ts (18 tests) 142ms\n  ✓ rejects non-loopback Host headers (DNS rebinding guard)\n  ✓ enforces Bearer auth on mutating /api/* routes\n  ✓ replays missed SSE frames via Last-Event-ID',
        artifact_ids: [],
        verification_mode: 'verified',
        verification_details: {
          git_rev_parse: 'verified_in_worktree',
          commits_verified: 2,
          working_tree_clean: true,
        },
        verified_at: iso(-1_200_000),
        created_at: iso(-1_210_000),
      },
    ],
    t_010: [
      {
        id: 'rcpt_010_1',
        card_id: 't_010',
        agent_id: 'codex-o4-mini',
        lease_token: 2,
        branch: 'feat/t010-sse-reconnect-jitter',
        commit_shas: ['c19b47a0e228f13d8120c99301e4a520b4f2e117'],
        diffstat: '3 files changed, 148 insertions(+), 41 deletions(-)',
        test_command: 'npm run test:run -- packages/server/test/sse.test.ts',
        test_exit_code: 1,
        test_output_tail:
          'FAIL packages/server/test/sse.test.ts > replays buffered frames during handshake\nAssertionError: expected 2 to deeply equal 3\n  at packages/server/test/sse.test.ts:118:24',
        artifact_ids: [],
        verification_mode: 'agent_asserted',
        verification_details: null,
        verified_at: null,
        created_at: iso(-420_000),
      },
    ],
    t_005: [
      {
        id: 'rcpt_005_1',
        card_id: 't_005',
        agent_id: 'claude-haiku-3.5',
        lease_token: 3,
        branch: 'feat/t005-export-drift',
        commit_shas: ['91d03f12a7e4c5b20193884d1a0bc93e12f801ab', '24c8b118f0912d3a884c11b0c82e7791da098b32', '77e01a4c90b128e110c4a32100b8d1290f4a199e'],
        diffstat: '9 files changed, 915 insertions(+), 34 deletions(-)',
        test_command: 'npm run test:run -- packages/export/test/export.test.ts',
        test_exit_code: 0,
        test_output_tail: '✓ packages/export/test/export.test.ts (24 tests) 218ms\nTest Files  1 passed (1)\n     Tests  24 passed (24)',
        artifact_ids: [],
        verification_mode: 'verified',
        verification_details: {
          git_rev_parse: 'verified_in_worktree',
          commits_verified: 3,
          working_tree_clean: true,
        },
        verified_at: iso(-7_200_000),
        created_at: iso(-7_210_000),
      },
    ],
  };

  const demoLeases: Record<string, Lease> = {
    t_007: {
      id: 'lease_t007',
      card_id: 't_007',
      agent_id: 'claude-sonnet-4',
      session_id: 'sess_ui_91b2',
      lease_token: 7,
      lease_expires_at: iso(680_000),
      last_heartbeat_at: iso(-25_000),
      latest_artifact_id: 'art_ops_preview',
      status: 'active',
      created_at: iso(-1_500_000),
    },
    t_009: {
      id: 'lease_t009',
      card_id: 't_009',
      agent_id: 'codex-mini',
      session_id: 'sess_cli_44a8',
      lease_token: 3,
      lease_expires_at: iso(95_000),
      last_heartbeat_at: iso(-18_000),
      latest_artifact_id: 'art_cli_transcript',
      status: 'active',
      created_at: iso(-1_100_000),
    },
  };

  const rawCards: Array<{
    card: Card;
    blocked_by: string[];
    active_lease_agent_id: string | null;
  }> = [
    {
      card: {
        id: 't_011',
        title: 'Wire MCP HTTP transport & session scoping',
        description:
          'Mount /mcp Streamable HTTP endpoint onto createBatesServer with Bearer auth, per-session actor attribution, and tool schema validation.',
        column: 'ready',
        priority: 'P0',
        rank: '000010',
        department: 'core',
        repo: 'bates',
        branch: null,
        worktree_path: null,
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'minor',
        version: 2,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['mcp', 'transport', 'p0'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 2),
        updated_at: iso(-3_600_000),
      },
      blocked_by: [],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_012',
        title: 'Dogfood cutover: migrate bureauhaus-kanban into SQLite',
        description:
          'Run import_kanban against /Users/walter/Projects/bureauhaus-kanban, verify zero hash drift, and lock legacy board read-only.',
        column: 'ready',
        priority: 'P1',
        rank: '000020',
        department: 'qa',
        repo: 'bureauhaus',
        branch: null,
        worktree_path: null,
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'patch',
        version: 1,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['cutover', 'migration'],
        metadata_json: '{}',
        created_at: iso(-86_400_000),
        updated_at: iso(-1_800_000),
      },
      blocked_by: [],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_007',
        title: 'Build dark-matte Ops Board UI, receipt inspector & actor activity log',
        description:
          'Editorial dark-matte Kanban surface with OCC drag-and-drop moves, live lease countdowns, monospace ReceiptInspector, and live SSE ActivityLog.',
        column: 'in_progress',
        priority: 'P0',
        rank: '000010',
        department: 'art',
        repo: 'bureauhaus',
        branch: 'feat/t007-ops-board-ui',
        worktree_path: '.worktrees/t_007',
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'minor',
        version: 4,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['ui', 'dark-matte', 'sse'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 2),
        updated_at: iso(-120_000),
      },
      blocked_by: [],
      active_lease_agent_id: 'claude-sonnet-4',
    },
    {
      card: {
        id: 't_009',
        title: 'CLI `bh next`, `bh claim`, `bh complete` terminal workflow',
        description:
          'Ergonomic CLI commands wrapping SQLite/HTTP store with JSON output mode and exit codes for headless coding agents.',
        column: 'in_progress',
        priority: 'P1',
        rank: '000020',
        department: 'core',
        repo: 'bureauhaus',
        branch: 'feat/t009-cli-workflow',
        worktree_path: '.worktrees/t_009',
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'minor',
        version: 3,
        reclaim_count: 1,
        max_reclaims: 3,
        tags: ['cli', 'dx'],
        metadata_json: '{}',
        created_at: iso(-86_400_000),
        updated_at: iso(-300_000),
      },
      blocked_by: [],
      active_lease_agent_id: 'codex-mini',
    },
    {
      card: {
        id: 't_006',
        title: 'Local HTTP + SSE server with DNS-rebinding & Bearer guards',
        description:
          '127.0.0.1 HTTP + SSE server enforcing Host/Origin checks, timing-safe Bearer auth on mutations, and Last-Event-ID replay.',
        column: 'review',
        priority: 'P0',
        rank: '000010',
        department: 'core',
        repo: 'bureauhaus',
        branch: 'feat/t006-http-sse-server',
        worktree_path: '.worktrees/t_006',
        pr_url: 'https://github.com/bureauhaus/bureauhaus/pull/14',
        target_release: 'v0.2.0',
        semver_bump: 'minor',
        version: 5,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['security', 'sse', 'http'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 3),
        updated_at: iso(-1_200_000),
      },
      blocked_by: [],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_010',
        title: 'SSE reconnect jitter & backpressure frame buffer',
        description:
          'Ensure slow SSE clients drop gracefully without stalling broadcast loops and replay buffered frames atomically after catch-up.',
        column: 'review',
        priority: 'P1',
        rank: '000020',
        department: 'sound',
        repo: 'bureauhaus',
        branch: 'feat/t010-sse-reconnect-jitter',
        worktree_path: '.worktrees/t_010',
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'patch',
        version: 3,
        reclaim_count: 1,
        max_reclaims: 3,
        tags: ['sse', 'telemetry'],
        metadata_json: '{}',
        created_at: iso(-86_400_000),
        updated_at: iso(-420_000),
      },
      blocked_by: [],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_008',
        title: 'Bayer 4x4 <DitherTransition> & optional RGB fringe shader',
        description:
          'Ordered 4x4 Bayer threshold transition between Ops Board and Studio views with reduced-motion bypass and RGB fringe preference.',
        column: 'blocked',
        priority: 'P1',
        rank: '000010',
        department: 'art',
        repo: 'bureauhaus',
        branch: null,
        worktree_path: null,
        pr_url: null,
        target_release: 'v0.2.0',
        semver_bump: 'minor',
        version: 2,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['shader', 'dither'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 2),
        updated_at: iso(-900_000),
      },
      blocked_by: ['t_007'],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_014',
        title: 'Dead-letter recovery probe for stale Docker sandboxes',
        description:
          'Investigate orphaned worker leases in headless Linux containers where SIGKILL bypasses release_task cleanup.',
        column: 'blocked',
        priority: 'P2',
        rank: '000020',
        department: 'qa',
        repo: 'bureauhaus',
        branch: 'fix/t014-dead-letter',
        worktree_path: null,
        pr_url: null,
        target_release: 'v0.3.0',
        semver_bump: 'patch',
        version: 6,
        reclaim_count: 3,
        max_reclaims: 3,
        tags: ['dead-letter', 'leases'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 3),
        updated_at: iso(-2_400_000),
      },
      blocked_by: ['t_006', 't_009'],
      active_lease_agent_id: null,
    },
    {
      card: {
        id: 't_005',
        title: 'Deterministic markdown/TOML exporter & 3-way hash drift detector',
        description:
          'Write canonical board.toml, cards/*.md, and SHA-256 export_hashes table so git edits round-trip cleanly without silent overwrites.',
        column: 'done',
        priority: 'P0',
        rank: '000010',
        department: 'core',
        repo: 'bureauhaus',
        branch: 'feat/t005-export-drift',
        worktree_path: null,
        pr_url: 'https://github.com/bureauhaus/bureauhaus/pull/11',
        target_release: 'v0.1.0',
        semver_bump: 'minor',
        version: 7,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['export', 'git-sync'],
        metadata_json: '{}',
        created_at: iso(-86_400_000 * 5),
        updated_at: iso(-7_200_000),
      },
      blocked_by: [],
      active_lease_agent_id: null,
    },
  ];

  const demoGroups: Group[] = [
    {
      id: 'grp_core',
      name: 'Core Runtime',
      prefix: 'CORE',
      color: '#2bb3a3',
      position: 0,
      next_seq: 6,
      created_at: iso(-86_400_000 * 5),
      updated_at: iso(-86_400_000 * 5),
    },
    {
      id: 'grp_ui',
      name: 'Ops & Studio UI',
      prefix: 'UI',
      color: '#6366f1',
      position: 1,
      next_seq: 4,
      created_at: iso(-86_400_000 * 5),
      updated_at: iso(-86_400_000 * 5),
    },
  ];

  const demoDependencies: CardDependency[] = [
    { card_id: 't_006', depends_on_id: 't_005', created_at: iso(-86_400_000 * 4) },
    { card_id: 't_008', depends_on_id: 't_007', created_at: iso(-86_400_000 * 2) },
    { card_id: 't_014', depends_on_id: 't_006', created_at: iso(-86_400_000 * 2) },
    { card_id: 't_014', depends_on_id: 't_009', created_at: iso(-86_400_000 * 2) },
    { card_id: 't_011', depends_on_id: 't_005', created_at: iso(-86_400_000 * 2) },
  ];

  const groupByCardId: Record<string, { group_id: string; display_id: string }> = {
    t_005: { group_id: 'grp_core', display_id: 'CORE-01' },
    t_006: { group_id: 'grp_core', display_id: 'CORE-02' },
    t_009: { group_id: 'grp_core', display_id: 'CORE-03' },
    t_011: { group_id: 'grp_core', display_id: 'CORE-04' },
    t_014: { group_id: 'grp_core', display_id: 'CORE-05' },
    t_007: { group_id: 'grp_ui', display_id: 'UI-01' },
    t_008: { group_id: 'grp_ui', display_id: 'UI-02' },
    t_010: { group_id: 'grp_ui', display_id: 'UI-03' },
  };

  const cards: BoardCardView[] = rawCards.map(({ card, blocked_by, active_lease_agent_id }) => {
    const g = groupByCardId[card.id];
    const enrichedCard: Card = {
      ...card,
      ...(g ? { group_id: g.group_id, display_id: g.display_id } : {}),
      derived_blocked: card.column === 'blocked' || blocked_by.length > 0,
    };
    return cardToView(enrichedCard, {
      blocked_by,
      active_lease_agent_id,
      lease: demoLeases[card.id] ?? null,
      latest_receipt: demoReceipts[card.id]?.[0] ?? null,
      latest_artifact: demoArtifacts[card.id]?.[0] ?? null,
    });
  });

  const agents: AgentIdentity[] = [
    {
      id: 'claude-sonnet-4',
      display_name: 'Claude Sonnet 4',
      department_id: 'art',
      seat_id: 'seat_art_01',
      avatar_seed: 'sonnet-art-01',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_007',
      latest_artifact_id: 'art_ops_preview',
      last_seen_at: iso(-25_000),
    },
    {
      id: 'codex-mini',
      display_name: 'Codex Mini',
      department_id: 'core',
      seat_id: 'seat_core_02',
      avatar_seed: 'codex-core-02',
      avatar_config_json: '{}',
      status: 'working',
      current_card_id: 't_009',
      latest_artifact_id: 'art_cli_transcript',
      last_seen_at: iso(-18_000),
    },
  ];

  const events: EventRecord[] = [
    {
      seq: 48,
      id: 'evt_048',
      event_type: 'card.progress',
      entity_type: 'card',
      entity_id: 't_007',
      actor_type: 'agent',
      actor_id: 'claude-sonnet-4',
      agent_model: 'claude-sonnet-4-20250514',
      session_id: 'sess_ui_91b2',
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: JSON.stringify({
        summary: 'Mounted monospace ReceiptInspector & SSE ActivityLog dock',
        percent_complete: 85,
      }),
      created_at: iso(-25_000),
    },
    {
      seq: 47,
      id: 'evt_047',
      event_type: 'card.dead_lettered',
      entity_type: 'card',
      entity_id: 't_014',
      actor_type: 'system',
      actor_id: 'lease-sweeper',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'in_progress', version: 5, reclaim_count: 2 }),
      after_json: JSON.stringify({ column: 'blocked', version: 6, reclaim_count: 3 }),
      payload_json: JSON.stringify({ reason: 'max_reclaims_exhausted' }),
      created_at: iso(-180_000),
    },
    {
      seq: 46,
      id: 'evt_046',
      event_type: 'card.review_requested',
      entity_type: 'card',
      entity_id: 't_010',
      actor_type: 'agent',
      actor_id: 'codex-o4-mini',
      agent_model: 'o4-mini',
      session_id: 'sess_snd_09e1',
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'in_progress', version: 2 }),
      after_json: JSON.stringify({ column: 'review', version: 3 }),
      payload_json: JSON.stringify({ verification_mode: 'agent_asserted' }),
      created_at: iso(-420_000),
    },
    {
      seq: 45,
      id: 'evt_045',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: 't_011',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'backlog', version: 1 }),
      after_json: JSON.stringify({ column: 'ready', version: 2 }),
      payload_json: JSON.stringify({ priority: 'P0' }),
      created_at: iso(-900_000),
    },
    {
      seq: 44,
      id: 'evt_044',
      event_type: 'receipt.verified',
      entity_type: 'receipt',
      entity_id: 'rcpt_006_1',
      actor_type: 'system',
      actor_id: 'git-receipt-verifier',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: JSON.stringify({ verification_mode: 'verified', card_id: 't_006' }),
      created_at: iso(-1_200_000),
    },
  ];

  const { counts, ready_count } = recalculateSnapshotCounts(cards);

  return {
    snapshot: {
      counts,
      cards: cards.map(toCardSummary),
      ready_count,
      active_agents: agents.map((a) => ({
        id: a.id,
        display_name: a.display_name,
        department_id: a.department_id,
        status: a.status,
        current_card_id: a.current_card_id,
      })),
      latest_event_seq: 48,
      truncated: false,
    },
    cards,
    groups: demoGroups,
    dependencies: demoDependencies,
    departments,
    agents,
    receiptsByCard: demoReceipts,
    artifactsByCard: demoArtifacts,
    events,
  };
}

export interface MetaDocumentLike {
  querySelector(
    selector: string,
  ): { getAttribute(name: string): string | null } | null;
}

/**
 * Reads the local loopback server's injected `<meta name="bates-token">` content.
 */
export function extractMetaBearerToken(doc?: MetaDocumentLike): string {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!targetDoc) {
    return '';
  }
  const meta = targetDoc.querySelector('meta[name="bates-token"]');
  const content = meta?.getAttribute('content') ?? '';
  return content.trim();
}

/**
 * Appends or replaces the `?project=<id>` query parameter on an API/SSE URL.
 */
export function buildProjectScopedUrl(
  url: string,
  projectId?: string | null,
): string {
  const trimmedProject = projectId?.trim() ?? '';
  if (trimmedProject.length === 0) {
    return url;
  }

  const hashIdx = url.indexOf('#');
  const beforeHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const hashPart = hashIdx === -1 ? '' : url.slice(hashIdx);

  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);

  const params = new URLSearchParams(queryPart);
  params.set('project', trimmedProject);
  const serialized = params.toString();
  return `${pathPart}${serialized.length > 0 ? `?${serialized}` : ''}${hashPart}`;
}

export function withProjectParam(
  url: string,
  projectId?: string | null,
): string {
  return buildProjectScopedUrl(url, projectId);
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

function buildUrl(
  baseUrl: string,
  path: string,
  projectId?: string | null,
): string {
  const base = normalizeBaseUrl(baseUrl);
  return buildProjectScopedUrl(`${base}${path}`, projectId);
}

async function fetchJson<T>(
  url: string,
  init: RequestInit & {
    token?: string | undefined;
    projectId?: string | null | undefined;
  } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (init.token && init.token.trim().length > 0) {
    headers.set('Authorization', `Bearer ${init.token.trim()}`);
  }
  if (init.projectId && init.projectId.trim().length > 0) {
    headers.set('X-Bates-Project', init.projectId.trim());
  }

  const response = await fetch(url, {
    ...init,
    credentials: init.credentials ?? 'include',
    headers,
  });

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok) {
    let message = `HTTP ${String(response.status)} ${response.statusText}`;
    let code = `HTTP_${String(response.status)}`;
    if (contentType.includes('application/json')) {
      const errBody = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string };
      } | null;
      if (errBody?.error?.message) {
        message = errBody.error.message;
      }
      if (errBody?.error?.code) {
        code = errBody.error.code;
      }
    }
    throw new ApiRequestError(message, response.status, code);
  }

  if (!contentType.includes('application/json')) {
    throw new ApiRequestError(
      'Expected JSON response from Bates API (server may be offline)',
      503,
      'NON_JSON_RESPONSE',
    );
  }

  return (await response.json()) as T;
}

export async function fetchProjects(
  apiBaseUrl: string,
  authToken?: string,
): Promise<ProjectsListResponse> {
  return fetchJson<ProjectsListResponse>(buildUrl(apiBaseUrl, '/api/projects'), {
    token: authToken,
  });
}

export async function fetchDiscoveredProjects(
  apiBaseUrl: string,
  authToken?: string,
): Promise<WorkspaceDiscoveryResponse> {
  return fetchJson<WorkspaceDiscoveryResponse>(
    buildUrl(apiBaseUrl, '/api/projects/discover'),
    {
      token: authToken,
    },
  );
}

export async function fetchHealthStatus(
  apiBaseUrl: string,
): Promise<HealthStatusResponse> {
  const raw = await fetchJson<HealthStatusResponse>(
    buildUrl(apiBaseUrl, '/api/health'),
  );
  const { hosted: rawHostedValue, ...restRaw } = raw;
  const uiBuildId =
    typeof raw.ui_build_id === 'string'
      ? raw.ui_build_id.trim() || null
      : raw.ui_build_id === null
        ? null
        : undefined;
  const pid =
    typeof raw.pid === 'number' && Number.isFinite(raw.pid)
      ? raw.pid
      : undefined;
  let hosted: HealthHostedInfo | undefined;
  if (
    typeof rawHostedValue === 'object' &&
    rawHostedValue !== null &&
    !Array.isArray(rawHostedValue)
  ) {
    const candidate = rawHostedValue as unknown as Record<string, unknown>;
    if (
      typeof candidate.non_loopback === 'boolean' &&
      typeof candidate.require_auth_read === 'boolean'
    ) {
      hosted = {
        non_loopback: candidate.non_loopback,
        require_auth_read: candidate.require_auth_read,
      };
    }
  }
  return {
    ...restRaw,
    ...(uiBuildId !== undefined ? { ui_build_id: uiBuildId } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(hosted !== undefined ? { hosted } : {}),
  };
}

export async function createAuthSessionOnServer(
  baseUrl: string,
  token: string,
): Promise<void> {
  await fetchJson<{ ok: boolean }>(buildUrl(baseUrl, '/api/auth/session'), {
    method: 'POST',
    token,
    credentials: 'same-origin',
    cache: 'no-store',
  });
}

export async function clearAuthSessionOnServer(
  baseUrl: string,
  token?: string,
): Promise<void> {
  await fetchJson<{ ok: boolean }>(buildUrl(baseUrl, '/api/auth/session'), {
    method: 'DELETE',
    ...(token !== undefined && token.trim().length > 0 ? { token } : {}),
    credentials: 'same-origin',
    cache: 'no-store',
  });
}

export async function fetchLocalAuthToken(baseUrl: string): Promise<string> {
  const response = await fetchJson<LocalAuthTokenResponse>(
    buildUrl(baseUrl, '/api/auth/local-token'),
    { cache: 'no-store' },
  );
  const token = typeof response.token === 'string' ? response.token.trim() : '';
  if (token.length === 0) {
    throw new ApiRequestError(
      'Local auth token response was empty',
      502,
      'INVALID_LOCAL_TOKEN',
    );
  }
  return token;
}

export async function fetchRecentEvents(
  baseUrl: string,
  options: RecentEventsOptions = {},
): Promise<RecentEventsResponse> {
  const params = new URLSearchParams();
  params.set('format', 'json');
  if (options.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  if (options.sinceSeq !== undefined) {
    params.set('since_seq', String(options.sinceSeq));
  }
  if (options.entityType !== undefined) {
    params.set('entity_type', options.entityType);
  }
  const entityId = options.entityId?.trim();
  if (entityId !== undefined && entityId.length > 0) {
    params.set('entity_id', entityId);
  }
  const eventType = options.eventType?.trim();
  if (eventType !== undefined && eventType.length > 0) {
    params.set('event_type', eventType);
  }

  return fetchJson<RecentEventsResponse>(
    buildUrl(baseUrl, `/api/events?${params.toString()}`, options.projectId),
    {
      token: options.token,
      projectId: options.projectId,
    },
  );
}

export async function fetchWorkHoursMetrics(
  baseUrl: string,
  options: WorkHoursMetricsOptions = {},
): Promise<WorkHoursMetricsResponse> {
  const params = new URLSearchParams();
  const entries: Array<[string, string | undefined]> = [
    ['card_id', options.card_id],
    ['department', options.department],
    ['repo', options.repo],
    ['agent_id', options.agent_id],
    ['column', options.column],
    ['target_release', options.target_release],
  ];
  for (const [key, rawValue] of entries) {
    const trimmed = rawValue?.trim();
    if (trimmed !== undefined && trimmed.length > 0) {
      params.set(key, trimmed);
    }
  }
  const query = params.toString();
  const path =
    query.length > 0
      ? `/api/metrics/work-hours?${query}`
      : '/api/metrics/work-hours';

  return fetchJson<WorkHoursMetricsResponse>(
    buildUrl(baseUrl, path, options.projectId),
    {
      token: options.token,
      projectId: options.projectId,
    },
  );
}

export async function registerProjectOnServer(
  apiBaseUrl: string,
  authToken: string,
  payload: RegisterProjectPayload,
): Promise<RegisterProjectResponse> {
  return fetchJson<RegisterProjectResponse>(buildUrl(apiBaseUrl, '/api/projects'), {
    method: 'POST',
    body: JSON.stringify(payload),
    token: authToken,
  });
}

export async function switchProjectOnServer(
  apiBaseUrl: string,
  authToken: string,
  projectId: string,
): Promise<SwitchProjectResponse> {
  return fetchJson<SwitchProjectResponse>(
    buildUrl(apiBaseUrl, '/api/projects/switch'),
    {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId }),
      token: authToken,
    },
  );
}

export async function fetchProjectDetails(
  baseUrl: string,
  projectId: string,
  token?: string,
): Promise<ProjectDetailsResponse> {
  return fetchJson<ProjectDetailsResponse>(
    buildUrl(baseUrl, `/api/projects/${encodeURIComponent(projectId)}/details`),
    { token },
  );
}

export async function renameProjectOnServer(
  baseUrl: string,
  projectId: string,
  name: string,
  token: string,
): Promise<RenameProjectResponse> {
  return fetchJson<RenameProjectResponse>(
    buildUrl(baseUrl, `/api/projects/${encodeURIComponent(projectId)}`),
    {
      method: 'PATCH',
      body: JSON.stringify({ name }),
      token,
    },
  );
}

export async function removeProjectOnServer(
  baseUrl: string,
  projectId: string,
  token: string,
): Promise<RemoveProjectResponse> {
  return fetchJson<RemoveProjectResponse>(
    buildUrl(baseUrl, `/api/projects/${encodeURIComponent(projectId)}`),
    {
      method: 'DELETE',
      token,
    },
  );
}

export async function closeProjectOnServer(
  baseUrl: string,
  projectId: string,
  token: string,
): Promise<CloseProjectResponse> {
  return fetchJson<CloseProjectResponse>(
    buildUrl(baseUrl, `/api/projects/${encodeURIComponent(projectId)}/close`),
    {
      method: 'POST',
      token,
    },
  );
}

export async function fetchCrossBoardInbox(
  baseUrl: string,
  token?: string,
): Promise<InboxResponse> {
  return fetchJson<InboxResponse>(buildUrl(baseUrl, '/api/inbox'), {
    token,
  });
}

export async function requestQrHandoff(
  baseUrl: string,
  token: string,
  options: {
    host?: string | undefined;
    port?: number | undefined;
    protocol?: 'http' | 'https' | undefined;
    ttl_seconds?: number | undefined;
  } = {},
): Promise<QrHandoffResponse> {
  return fetchJson<QrHandoffResponse>(buildUrl(baseUrl, '/api/auth/qr-handoff'), {
    method: 'POST',
    token,
    body: JSON.stringify(options),
  });
}

export async function syncProjectInstructionsOnServer(
  baseUrl: string,
  projectId: string,
  token: string,
): Promise<SyncProjectInstructionsResponse> {
  return fetchJson<SyncProjectInstructionsResponse>(
    buildUrl(
      baseUrl,
      `/api/projects/${encodeURIComponent(projectId)}/sync-instructions`,
    ),
    {
      method: 'POST',
      token,
    },
  );
}

export async function approveDecisionOnServer(
  baseUrl: string,
  decisionId: string,
  expectedVersion: number,
  token: string,
  projectId?: string | null,
): Promise<ApproveDecisionResponse> {
  return fetchJson<ApproveDecisionResponse>(
    buildUrl(
      baseUrl,
      `/api/decisions/${encodeURIComponent(decisionId)}/approve`,
      projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        expected_version: expectedVersion,
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token,
      projectId,
    },
  );
}

export async function fetchPolicyPreview(
  style?: InstructionCompressionStyle,
  options: FetchPolicyPreviewOptions = {},
): Promise<PolicyPreviewPayload> {
  const path = style
    ? `/api/policy/preview?style=${encodeURIComponent(style)}`
    : '/api/policy/preview';
  return fetchJson<PolicyPreviewPayload>(
    buildUrl(options.apiBaseUrl ?? '', path, options.projectId),
    {
      token: options.token,
      projectId: options.projectId,
    },
  );
}

export async function fetchAgentsFromServer(
  config: ApiClientConfig,
): Promise<AgentIdentity[]> {
  const response = await fetchJson<{ agents: AgentIdentity[] }>(
    buildUrl(config.baseUrl, '/api/agents', config.projectId),
    { token: config.token, projectId: config.projectId },
  );
  return Array.isArray(response.agents) ? response.agents : [];
}

export interface RetireAgentResponse {
  agent?: AgentIdentity | undefined;
  event?: EventRecord | undefined;
  ok?: boolean | undefined;
}

export interface RetireIdleAgentsResponse {
  retired_count?: number | undefined;
  retired_agent_ids?: string[] | undefined;
  agents?: AgentIdentity[] | undefined;
  events?: EventRecord[] | undefined;
  ok?: boolean | undefined;
}

export async function retireAgent(
  config: ApiClientConfig,
  agentId: string,
): Promise<RetireAgentResponse> {
  return fetchJson<RetireAgentResponse>(
    buildUrl(
      config.baseUrl,
      `/api/agents/${encodeURIComponent(agentId)}/offline`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function retireIdleAgents(
  config: ApiClientConfig,
): Promise<RetireIdleAgentsResponse> {
  return fetchJson<RetireIdleAgentsResponse>(
    buildUrl(config.baseUrl, '/api/agents/retire-idle', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function fetchOpsBoardState(config: ApiClientConfig): Promise<OpsBoardState> {
  const [boardResponse, rawCards, fetchedAgents] = await Promise.all([
    fetchJson<BoardResponse>(
      buildUrl(
        config.baseUrl,
        '/api/board?include_done=true&limit=200',
        config.projectId,
      ),
      { token: config.token, projectId: config.projectId },
    ),
    fetchJson<Card[]>(
      buildUrl(config.baseUrl, '/api/cards?limit=500', config.projectId),
      { token: config.token, projectId: config.projectId },
    ),
    fetchAgentsFromServer(config).catch(() => [] as AgentIdentity[]),
  ]);

  const {
    recent_events: recentEvents,
    groups: boardGroups,
    dependencies: boardDependencies,
    departments: boardDepartments,
    ...snapshot
  } = boardResponse;

  const summaryById = new Map<string, BoardSnapshotCardSummary>(
    snapshot.cards.map((s) => [s.id, s]),
  );

  const cardsToInspectReceipts = rawCards.filter(
    (c) => c.column === 'review' || c.column === 'done',
  );
  const receiptEntries = await Promise.all(
    cardsToInspectReceipts.slice(0, 40).map(async (c) => {
      try {
        const list = await fetchJson<Receipt[]>(
          buildUrl(
            config.baseUrl,
            `/api/cards/${encodeURIComponent(c.id)}/receipts`,
            config.projectId,
          ),
          { token: config.token, projectId: config.projectId },
        );
        return [c.id, list] as const;
      } catch {
        return [c.id, [] as Receipt[]] as const;
      }
    }),
  );

  const receiptsByCard: Record<string, Receipt[]> = {};
  for (const [cardId, list] of receiptEntries) {
    if (list.length > 0) {
      receiptsByCard[cardId] = list;
    }
  }

  const feedbackById = new Map<string, PendingFeedbackCard>(
    (snapshot.pending_feedback_cards ?? []).map((item) => [item.card_id, item]),
  );

  const cards: BoardCardView[] = rawCards.map((card) => {
    const summary = summaryById.get(card.id);
    const feedback = feedbackById.get(card.id);
    const receipts = receiptsByCard[card.id];
    const reviewVerdict = summary?.review_verdict ?? feedback?.review_verdict;
    const needsAgentSync =
      feedback?.needs_agent_sync ??
      ((card.column === 'in_progress' || card.column === 'ready') &&
      summary?.review_verdict === 'denied'
        ? true
        : undefined);
    return cardToView(card, {
      blocked_by: summary?.blocked_by ?? [],
      active_lease_agent_id: summary?.active_lease_agent_id ?? null,
      latest_receipt: receipts?.[0] ?? null,
      derived_blocked:
        summary?.derived_blocked ??
        card.derived_blocked ??
        (card.column === 'blocked' || (summary?.blocked_by.length ?? 0) > 0),
      ...(reviewVerdict !== undefined ? { review_verdict: reviewVerdict } : {}),
      ...(needsAgentSync !== undefined ? { needs_agent_sync: needsAgentSync } : {}),
    });
  });

  const departments: Department[] = Array.isArray(boardDepartments)
    ? boardDepartments.map((dept) => ({ ...dept }))
    : Array.from(
        new Set<string>([
          'core',
          'qa',
          'art',
          'sound',
          ...cards.flatMap((c) => (c.department ? [c.department] : [])),
        ]),
      ).map((id) => ({
        id,
        name: id.toUpperCase(),
        hue: getDepartmentHue(id),
        wip_limit: 0,
        model_policy_json: '{}',
        budget_cap_usd: null,
        room_zone_json: '{}',
        created_at: new Date().toISOString(),
      }));

  const agentById = new Map<string, AgentIdentity>();
  for (const agent of fetchedAgents) {
    agentById.set(agent.id, agent);
  }
  for (const active of snapshot.active_agents) {
    const existing = agentById.get(active.id);
    if (existing) {
      agentById.set(active.id, {
        ...existing,
        display_name: active.display_name,
        status: active.status,
        current_card_id: active.current_card_id ?? existing.current_card_id,
        ...(active.role !== undefined ? { role: active.role } : {}),
        ...(active.harness !== undefined ? { harness: active.harness } : {}),
      });
    } else {
      agentById.set(active.id, {
        id: active.id,
        display_name: active.display_name,
        department_id: active.department_id,
        seat_id: null,
        avatar_seed: active.id,
        avatar_config_json: '{}',
        status: active.status,
        current_card_id: active.current_card_id,
        latest_artifact_id: null,
        last_seen_at: new Date().toISOString(),
        ...(active.role !== undefined ? { role: active.role } : {}),
        ...(active.harness !== undefined ? { harness: active.harness } : {}),
      });
    }
  }
  const agents: AgentIdentity[] = Array.from(agentById.values());

  return {
    snapshot,
    cards,
    groups: Array.isArray(boardGroups) ? boardGroups : [],
    dependencies: Array.isArray(boardDependencies) ? boardDependencies : [],
    departments,
    agents,
    receiptsByCard,
    artifactsByCard: {},
    events: Array.isArray(recentEvents) ? recentEvents : [],
  };
}

export interface UpdateDepartmentWipOptions {
  baseUrl?: string | undefined;
  token?: string | undefined;
  actor?: ActorContext | undefined;
}

export interface UpdateDepartmentWipResponse {
  department: DepartmentCapacity;
  departments: DepartmentCapacity[];
}

export interface UpdateAllDepartmentsWipResponse {
  departments: DepartmentCapacity[];
}

export async function updateDepartmentWipLimit(
  deptId: string,
  wipLimit: number,
  projectId?: string | null,
  options: UpdateDepartmentWipOptions = {},
): Promise<UpdateDepartmentWipResponse> {
  const trimmedId = deptId.trim();
  if (trimmedId.length === 0) {
    throw new Error('Department ID is required');
  }
  if (!Number.isInteger(wipLimit) || wipLimit < 0) {
    throw new Error('wip_limit must be an integer >= 0');
  }
  return fetchJson<UpdateDepartmentWipResponse>(
    buildUrl(
      options.baseUrl ?? '',
      `/api/departments/${encodeURIComponent(trimmedId)}`,
      projectId,
    ),
    {
      method: 'PATCH',
      body: JSON.stringify({
        wip_limit: wipLimit,
        actor: options.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: options.token,
      projectId,
    },
  );
}

export async function updateAllDepartmentWipLimits(
  wipLimit: number,
  projectId?: string | null,
  options: UpdateDepartmentWipOptions & { departmentIds?: string[] | undefined } = {},
): Promise<UpdateAllDepartmentsWipResponse> {
  if (!Number.isInteger(wipLimit) || wipLimit < 0) {
    throw new Error('wip_limit must be an integer >= 0');
  }
  return fetchJson<UpdateAllDepartmentsWipResponse>(
    buildUrl(options.baseUrl ?? '', '/api/departments', projectId),
    {
      method: 'PATCH',
      body: JSON.stringify({
        wip_limit: wipLimit,
        ...(options.departmentIds ? { department_ids: options.departmentIds } : {}),
        actor: options.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: options.token,
      projectId,
    },
  );
}

export async function fetchCardReceipts(
  config: ApiClientConfig,
  cardId: string,
): Promise<Receipt[]> {
  return fetchJson<Receipt[]>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/receipts`,
      config.projectId,
    ),
    { token: config.token, projectId: config.projectId },
  );
}

export async function fetchCardArtifacts(
  config: ApiClientConfig,
  cardId: string,
): Promise<Artifact[]> {
  const res = await fetchJson<{ artifacts: Artifact[] }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/artifacts`,
      config.projectId,
    ),
    { token: config.token, projectId: config.projectId },
  );
  return Array.isArray(res.artifacts) ? res.artifacts : [];
}

export async function uploadCardArtifact(
  config: ApiClientConfig,
  payload: UploadArtifactPayload,
): Promise<{ artifact: Artifact; event: EventRecord }> {
  return fetchJson<{ artifact: Artifact; event: EventRecord }>(
    buildUrl(config.baseUrl, '/api/artifacts', config.projectId),
    {
      method: 'POST',
      token: config.token,
      projectId: config.projectId,
      body: JSON.stringify({
        card_id: payload.card_id,
        agent_id: payload.agent_id ?? DEFAULT_OPERATOR_ACTOR.actor_id,
        kind: payload.kind ?? 'image',
        mime_type: payload.mime_type,
        ...(payload.label ? { label: payload.label } : {}),
        content_base64: payload.content_base64,
        ...(payload.idempotency_key
          ? { idempotency_key: payload.idempotency_key }
          : {}),
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
    },
  );
}

export async function fetchCardComments(
  apiBaseUrl: string,
  cardId: string,
  projectId?: string | null,
  token?: string,
): Promise<CardComment[]> {
  const response = await fetchJson<{ comments: CardComment[] }>(
    buildUrl(
      apiBaseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/comments`,
      projectId,
    ),
    { token, projectId },
  );
  return Array.isArray(response.comments) ? response.comments : [];
}

export async function postCardComment(
  apiBaseUrl: string,
  cardId: string,
  authToken: string,
  payload: CreateCardCommentPayload,
  projectId?: string | null,
): Promise<CreateCardCommentResponse> {
  return fetchJson<CreateCardCommentResponse>(
    buildUrl(
      apiBaseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/comments`,
      projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: authToken,
      projectId,
    },
  );
}

export async function sendCardFeedback(
  apiBaseUrl: string,
  cardId: string,
  authToken: string,
  payload: SendCardFeedbackPayload,
  projectId?: string | null,
): Promise<SendBackFeedbackResult> {
  return fetchJson<SendBackFeedbackResult>(
    buildUrl(
      apiBaseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/feedback`,
      projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: authToken,
      projectId,
    },
  );
}

export async function submitCardReview(
  baseUrl: string,
  cardId: string,
  payload: ReviewCardPayload,
  bearerToken: string,
  projectId?: string | null,
): Promise<ReviewCardResponse> {
  const raw = await fetchJson<{
    card: Card | BoardCardView;
    verdict: ReviewVerdict;
    comment: CardComment;
    event_seq: number;
  }>(
    buildUrl(
      baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/review`,
      projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: bearerToken,
      projectId,
    },
  );
  const rawView = raw.card as Partial<BoardCardView>;
  const cardView = cardToView(raw.card, {
    blocked_by: Array.isArray(rawView.blocked_by) ? rawView.blocked_by : [],
    active_lease_agent_id:
      rawView.active_lease_agent_id !== undefined
        ? rawView.active_lease_agent_id
        : null,
    lease: rawView.lease ?? null,
    latest_receipt: rawView.latest_receipt ?? null,
    latest_artifact: rawView.latest_artifact ?? null,
    review_verdict: rawView.review_verdict ?? raw.verdict,
    needs_agent_sync:
      typeof rawView.needs_agent_sync === 'boolean'
        ? rawView.needs_agent_sync
        : true,
  });
  return {
    card: cardView,
    verdict: raw.verdict,
    comment: raw.comment,
    event_seq: raw.event_seq,
  };
}

export async function releaseCardLease(
  baseUrl: string,
  cardId: string,
  payload: ReleaseCardPayload,
  bearerToken: string,
  projectId?: string | null,
): Promise<ReleaseCardResponse> {
  return fetchJson<ReleaseCardResponse>(
    buildUrl(
      baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/release`,
      projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: bearerToken,
      projectId,
    },
  );
}

export async function patchCardWithOcc(
  config: ApiClientConfig,
  cardId: string,
  payload: OccMovePayload,
  projectId?: string | null,
): Promise<{ card: Card; event: EventRecord }> {
  const effectiveProjectId = projectId !== undefined ? projectId : config.projectId;
  return fetchJson<{ card: Card; event: EventRecord }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}`,
      effectiveProjectId,
    ),
    {
      method: 'PATCH',
      body: JSON.stringify({
        ...payload,
        actor: payload.actor ?? DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: effectiveProjectId,
    },
  );
}

export async function createCardOnServer(
  config: ApiClientConfig,
  payload: CreateCardPayload,
): Promise<{ card: Card; depends_on: string[]; event: EventRecord }> {
  return fetchJson<{ card: Card; depends_on: string[]; event: EventRecord }>(
    buildUrl(config.baseUrl, '/api/cards', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

// ============================================================================
// Kanvas Groups, Task Notes, Proposals, Interrupts, YOLO & Dependency APIs
// ============================================================================

export async function fetchGroups(config: ApiClientConfig): Promise<Group[]> {
  const res = await fetchJson<{ groups: Group[] }>(
    buildUrl(config.baseUrl, '/api/groups', config.projectId),
    { token: config.token, projectId: config.projectId },
  );
  return Array.isArray(res.groups) ? res.groups : [];
}

export async function createGroup(
  config: ApiClientConfig,
  payload: {
    name: string;
    prefix: string;
    color?: string | null | undefined;
    position?: number | undefined;
    next_seq?: number | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<{ group: Group; event: EventRecord }> {
  return fetchJson<{ group: Group; event: EventRecord }>(
    buildUrl(config.baseUrl, '/api/groups', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function updateGroup(
  config: ApiClientConfig,
  groupId: string,
  payload: {
    name?: string | undefined;
    prefix?: string | undefined;
    color?: string | null | undefined;
    position?: number | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<{ group: Group; event: EventRecord }> {
  return fetchJson<{ group: Group; event: EventRecord }>(
    buildUrl(config.baseUrl, `/api/groups/${encodeURIComponent(groupId)}`, config.projectId),
    {
      method: 'PATCH',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function fetchCardNotes(
  config: ApiClientConfig,
  cardId: string,
  kind?: TaskNoteKind,
): Promise<TaskNote[]> {
  const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  const res = await fetchJson<{ notes: TaskNote[] }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/notes${qs}`,
      config.projectId,
    ),
    { token: config.token, projectId: config.projectId },
  );
  return Array.isArray(res.notes) ? res.notes : [];
}

export async function createCardNote(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    body: string;
    kind?: TaskNoteKind | undefined;
    attachment_ids?: string[] | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<CreateTaskNoteResult> {
  return fetchJson<CreateTaskNoteResult>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/notes`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function updateCardNote(
  config: ApiClientConfig,
  cardId: string,
  noteId: string,
  payload: {
    body: string;
    kind?: TaskNoteKind | undefined;
    attachment_ids?: string[] | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<UpdateTaskNoteResult> {
  return fetchJson<UpdateTaskNoteResult>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/notes/${encodeURIComponent(noteId)}`,
      config.projectId,
    ),
    {
      method: 'PATCH',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function deleteCardNote(
  config: ApiClientConfig,
  cardId: string,
  noteId: string,
): Promise<DeleteTaskNoteResult> {
  return fetchJson<DeleteTaskNoteResult>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/notes/${encodeURIComponent(noteId)}`,
      config.projectId,
    ),
    {
      method: 'DELETE',
      body: JSON.stringify({ actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function proposeTask(
  config: ApiClientConfig,
  payload: Omit<CreateCardPayload, 'column'>,
): Promise<{ card: Card; depends_on: string[]; event: EventRecord }> {
  return fetchJson<{ card: Card; depends_on: string[]; event: EventRecord }>(
    buildUrl(config.baseUrl, '/api/proposals', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function batchPropose(
  config: ApiClientConfig,
  payload: BatchProposeInput,
): Promise<BatchProposeResult> {
  return fetchJson<BatchProposeResult>(
    buildUrl(config.baseUrl, '/api/proposals/batch', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function approveProposal(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    expected_version?: number | undefined;
    clear_requires_approval?: boolean | undefined;
    idempotency_key?: string | undefined;
  } = {},
): Promise<{ card: Card; event: EventRecord }> {
  return fetchJson<{ card: Card; event: EventRecord }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/approve`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function approveAllProposals(
  config: ApiClientConfig,
  payload: {
    group_id?: string | undefined;
    clear_requires_approval?: boolean | undefined;
    idempotency_key?: string | undefined;
  } = {},
): Promise<{ cards: Card[]; count: number; events: EventRecord[] }> {
  return fetchJson<{ cards: Card[]; count: number; events: EventRecord[] }>(
    buildUrl(config.baseUrl, '/api/proposals/approve-all', config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function withdrawProposal(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    expected_version?: number | undefined;
    idempotency_key?: string | undefined;
  } = {},
): Promise<{ withdrawn: true; card_id: string; event: EventRecord }> {
  return fetchJson<{ withdrawn: true; card_id: string; event: EventRecord }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/proposal`,
      config.projectId,
    ),
    {
      method: 'DELETE',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function askHuman(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    question: string;
    asked_by?: string | undefined;
    expected_version?: number | undefined;
    lease_token?: number | undefined;
    attachment_ids?: string[] | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<AskHumanResult> {
  return fetchJson<AskHumanResult>(
    buildUrl(config.baseUrl, `/api/cards/${encodeURIComponent(cardId)}/ask`, config.projectId),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function setYoloMode(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    yolo_mode: YoloMode;
    expected_version?: number | undefined;
    idempotency_key?: string | undefined;
  },
): Promise<SetYoloModeResult> {
  return fetchJson<SetYoloModeResult>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/yolo`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function finishCard(
  config: ApiClientConfig,
  cardId: string,
  payload: {
    summary?: string | undefined;
    expected_version?: number | undefined;
    target_column?: 'review' | 'done' | undefined;
    pr_url?: string | undefined;
    receipt?: ReceiptSubmission | undefined;
    agent_id?: string | undefined;
    session_id?: string | undefined;
    lease_token?: number | undefined;
    idempotency_key?: string | undefined;
  } = {},
): Promise<FinishTaskResult & { card?: Card | undefined }> {
  return fetchJson<FinishTaskResult & { card?: Card | undefined }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/finish`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({ ...payload, actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function reorderGroupCards(
  config: ApiClientConfig,
  groupId: string | null,
  cardIds: string[],
): Promise<{ cards: Card[]; event: EventRecord }> {
  const pathSegment = groupId ? encodeURIComponent(groupId) : 'ungrouped';
  return fetchJson<{ cards: Card[]; event: EventRecord }>(
    buildUrl(
      config.baseUrl,
      `/api/groups/${pathSegment}/reorder`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        group_id: groupId,
        card_ids: cardIds,
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function fetchDependencies(config: ApiClientConfig): Promise<CardDependency[]> {
  const res = await fetchJson<{ dependencies: CardDependency[] }>(
    buildUrl(config.baseUrl, '/api/dependencies', config.projectId),
    { token: config.token, projectId: config.projectId },
  );
  return Array.isArray(res.dependencies) ? res.dependencies : [];
}

export async function addCardDependency(
  config: ApiClientConfig,
  cardId: string,
  dependsOnId: string,
): Promise<{ dependency: CardDependency; event: EventRecord }> {
  return fetchJson<{ dependency: CardDependency; event: EventRecord }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/dependencies`,
      config.projectId,
    ),
    {
      method: 'POST',
      body: JSON.stringify({
        depends_on_id: dependsOnId,
        actor: DEFAULT_OPERATOR_ACTOR,
      }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export async function removeCardDependency(
  config: ApiClientConfig,
  cardId: string,
  dependsOnId: string,
): Promise<{ removed: boolean; event: EventRecord | null }> {
  return fetchJson<{ removed: boolean; event: EventRecord | null }>(
    buildUrl(
      config.baseUrl,
      `/api/cards/${encodeURIComponent(cardId)}/dependencies/${encodeURIComponent(dependsOnId)}`,
      config.projectId,
    ),
    {
      method: 'DELETE',
      body: JSON.stringify({ actor: DEFAULT_OPERATOR_ACTOR }),
      token: config.token,
      projectId: config.projectId,
    },
  );
}

export interface SseHelloPayload {
  serverVersion: string;
  uiBuildId: string | null;
}

export function parseSseHello(rawData: string): SseHelloPayload | null {
  try {
    const parsed: unknown = JSON.parse(rawData);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'server_version' in parsed &&
      typeof (parsed as { server_version?: unknown }).server_version === 'string'
    ) {
      const serverVersion = (
        parsed as { server_version: string }
      ).server_version.trim();
      if (serverVersion.length === 0) {
        return null;
      }
      const rawUiBuildId = (parsed as { ui_build_id?: unknown }).ui_build_id;
      const uiBuildId =
        typeof rawUiBuildId === 'string' && rawUiBuildId.trim().length > 0
          ? rawUiBuildId.trim()
          : null;
      return { serverVersion, uiBuildId };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseSseHelloVersion(rawData: string): string | null {
  return parseSseHello(rawData)?.serverVersion ?? null;
}

export function hasServerVersionMismatch(
  initialVersion: string | null | undefined,
  latestVersion: string | null | undefined,
): boolean {
  const initial = initialVersion?.trim() ?? '';
  const latest = latestVersion?.trim() ?? '';
  return initial.length > 0 && latest.length > 0 && latest !== initial;
}

export function hasServerOrUiMismatch(
  initialVersion: string | null | undefined,
  latestVersion: string | null | undefined,
  initialUiBuildId: string | null | undefined,
  latestUiBuildId: string | null | undefined,
): boolean {
  if (hasServerVersionMismatch(initialVersion, latestVersion)) {
    return true;
  }
  const initialBuild =
    typeof initialUiBuildId === 'string' ? initialUiBuildId.trim() : '';
  const latestBuild =
    typeof latestUiBuildId === 'string' ? latestUiBuildId.trim() : '';
  return (
    initialBuild.length > 0 &&
    latestBuild.length > 0 &&
    initialBuild !== latestBuild
  );
}

export function parseProjectSseEvent(
  eventType: string,
  rawData: string,
): ProjectSseEventPayload | null {
  try {
    const parsed: unknown = JSON.parse(rawData);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const resolvedType =
      record.event_type === 'projects.changed' || record.event_type === 'project.switched'
        ? record.event_type
        : eventType === 'projects.changed' || eventType === 'project.switched'
          ? eventType
          : null;
    if (resolvedType === null) {
      return null;
    }

    const activeProjectId =
      typeof record.active_project_id === 'string' &&
      record.active_project_id.trim().length > 0
        ? record.active_project_id.trim()
        : null;

    return {
      event_type: resolvedType,
      active_project_id: activeProjectId,
      project:
        typeof record.project === 'object' && record.project !== null
          ? (record.project as ProjectEntry)
          : record.project === null
            ? null
            : undefined,
      projects: Array.isArray(record.projects)
        ? (record.projects as ProjectEntry[])
        : undefined,
      removed_project_id:
        typeof record.removed_project_id === 'string'
          ? record.removed_project_id
          : undefined,
      source: typeof record.source === 'string' ? record.source : undefined,
      timestamp: typeof record.timestamp === 'string' ? record.timestamp : undefined,
    };
  } catch {
    return null;
  }
}

export function parseUpdateAvailableSseEvent(
  rawData: string,
): HealthStatusUpdate | null {
  try {
    const parsed: unknown = JSON.parse(rawData);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const root = parsed as Record<string, unknown>;
    const candidate =
      typeof root.update === 'object' && root.update !== null && !Array.isArray(root.update)
        ? (root.update as Record<string, unknown>)
        : root;

    if (
      typeof candidate.current_version !== 'string' ||
      candidate.current_version.trim().length === 0 ||
      typeof candidate.update_available !== 'boolean'
    ) {
      return null;
    }

    let latestVersion: string | null;
    if (candidate.latest_version === null) {
      latestVersion = null;
    } else if (typeof candidate.latest_version === 'string') {
      const trimmed = candidate.latest_version.trim();
      latestVersion = trimmed.length > 0 ? trimmed : null;
    } else {
      return null;
    }

    const releaseUrl =
      typeof candidate.release_url === 'string' &&
      candidate.release_url.trim().length > 0
        ? candidate.release_url.trim()
        : null;

    const sourceRaw = candidate.source;
    const source =
      sourceRaw === 'cache' ||
      sourceRaw === 'network' ||
      sourceRaw === 'disabled' ||
      sourceRaw === 'error'
        ? sourceRaw
        : undefined;

    return {
      current_version: candidate.current_version.trim(),
      latest_version: latestVersion,
      update_available: candidate.update_available,
      release_url: releaseUrl,
      checked_at:
        typeof candidate.checked_at === 'string' ? candidate.checked_at : undefined,
      source,
    };
  } catch {
    return null;
  }
}

export function subscribeToBoardEvents(params: {
  baseUrl: string;
  sinceSeq: number;
  projectId?: string | null | undefined;
  onEvent: (event: EventRecord) => void;
  onProjectEvent?: ((event: ProjectSseEventPayload) => void) | undefined;
  onUpdateAvailable?: ((info: HealthStatusUpdate) => void) | undefined;
  onServerRestarting?: (() => void) | undefined;
  onStatusChange: (status: 'open' | 'error') => void;
  onHello?: ((serverVersion: string, uiBuildId?: string | null) => void) | undefined;
}): () => void {
  const url = buildUrl(
    params.baseUrl,
    `/api/events?since_seq=${String(Math.max(0, params.sinceSeq))}`,
    params.projectId,
  );
  const source = new EventSource(url, { withCredentials: true });

  const handleMessage = (raw: MessageEvent<string>) => {
    try {
      const parsed: unknown = JSON.parse(raw.data);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'seq' in parsed &&
        'event_type' in parsed
      ) {
        params.onEvent(parsed as EventRecord);
      }
    } catch {
      // Ignore malformed SSE payload frames
    }
  };

  const handleProjectEvent = (eventType: ProjectSseEventType) => (raw: MessageEvent<string>) => {
    if (!params.onProjectEvent) {
      return;
    }
    const parsed = parseProjectSseEvent(eventType, raw.data);
    if (parsed !== null) {
      params.onProjectEvent(parsed);
    }
  };

  const handleUpdateAvailable = (raw: MessageEvent<string>) => {
    if (!params.onUpdateAvailable) {
      return;
    }
    const parsed = parseUpdateAvailableSseEvent(raw.data);
    if (parsed !== null) {
      params.onUpdateAvailable(parsed);
    }
  };

  const handleServerRestarting = () => {
    params.onServerRestarting?.();
  };

  const handleHello = (raw: MessageEvent<string>) => {
    if (!params.onHello) {
      return;
    }
    const hello = parseSseHello(raw.data);
    if (hello !== null) {
      params.onHello(hello.serverVersion, hello.uiBuildId);
    }
  };

  source.onopen = () => {
    params.onStatusChange('open');
  };

  source.onerror = () => {
    params.onStatusChange('error');
  };

  source.onmessage = handleMessage;
  source.addEventListener('hello', handleHello as EventListener);
  for (const eventType of SSE_EVENT_TYPES) {
    if (eventType === 'projects.changed' || eventType === 'project.switched') {
      source.addEventListener(
        eventType,
        handleProjectEvent(eventType) as EventListener,
      );
    } else if (eventType === 'update.available') {
      source.addEventListener(
        eventType,
        handleUpdateAvailable as EventListener,
      );
    } else if (eventType === 'server.restarting') {
      source.addEventListener(
        eventType,
        handleServerRestarting as EventListener,
      );
    } else {
      source.addEventListener(eventType, handleMessage as EventListener);
    }
  }

  return () => {
    source.close();
  };
}

export function subscribeToInboxEvents(params: {
  baseUrl: string;
  onCrossBoardEvent: (event: CrossBoardInboxEventPayload) => void;
  onInboxUpdate?: (() => void) | undefined;
  onProjectEvent?: ((event: ProjectSseEventPayload) => void) | undefined;
}): () => void {
  const url = buildUrl(params.baseUrl, '/api/inbox/events');
  const source = new EventSource(url, { withCredentials: true });

  const handleCrossBoard = (raw: MessageEvent<string>) => {
    try {
      const parsed: unknown = JSON.parse(raw.data);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'project_id' in parsed &&
        'card_id' in parsed
      ) {
        params.onCrossBoardEvent(parsed as CrossBoardInboxEventPayload);
      }
    } catch {
      // Ignore malformed cross-board SSE payloads
    }
  };

  const handleInboxUpdate = () => {
    params.onInboxUpdate?.();
  };

  const handleProject = (eventType: ProjectSseEventType) => (raw: MessageEvent<string>) => {
    if (!params.onProjectEvent) return;
    const parsed = parseProjectSseEvent(eventType, raw.data);
    if (parsed) {
      params.onProjectEvent(parsed);
    }
  };

  for (const name of ['proposal_created', 'task_started', 'task_finished', 'agent_asked'] as const) {
    source.addEventListener(name, handleCrossBoard as EventListener);
  }
  source.addEventListener('inbox.update', handleInboxUpdate as EventListener);
  source.addEventListener('projects.changed', handleProject('projects.changed') as EventListener);
  source.addEventListener('project.switched', handleProject('project.switched') as EventListener);

  return () => {
    source.close();
  };
}

export function getActorBadgeColor(actorType: ActorType): {
  bg: string;
  text: string;
  border: string;
} {
  switch (actorType) {
    case 'user':
      return {
        bg: 'rgba(224, 166, 62, 0.14)',
        text: '#e0a63e',
        border: 'rgba(224, 166, 62, 0.36)',
      };
    case 'agent':
      return {
        bg: 'rgba(43, 179, 163, 0.14)',
        text: '#2bb3a3',
        border: 'rgba(43, 179, 163, 0.36)',
      };
    case 'system':
      return {
        bg: 'rgba(163, 148, 232, 0.14)',
        text: '#a394e8',
        border: 'rgba(163, 148, 232, 0.36)',
      };
  }
}
