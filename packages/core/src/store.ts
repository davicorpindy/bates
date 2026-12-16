import type { ErrorCode } from './errors.js';
import type { RemoteGitConfig } from './remote-git-verifier.js';
import type {
  ActorContext,
  AgentIdentity,
  AgentRole,
  AgentStatus,
  Artifact,
  BoardMeta,
  BoardSnapshotInput,
  BoardSnapshotOutput,
  Card,
  CardColumn,
  CardComment,
  CardDependency,
  ClaimTaskInput,
  ClaimTaskOutput,
  CommentKind,
  CommentOutput,
  CompleteTaskInput,
  CompleteTaskOutput,
  Decision,
  DecisionScope,
  DecisionStatus,
  Department,
  EntityType,
  EventRecord,
  ExportHashRecord,
  GetPolicyInput,
  GetPolicyOutput,
  Group,
  HeartbeatInput,
  HeartbeatOutput,
  IdempotencyRecord,
  Lease,
  LeaseStatus,
  NextTaskInput,
  NextTaskOutput,
  PostProgressInput,
  PostProgressOutput,
  Priority,
  ProposeDecisionOutput,
  Receipt,
  ReceiptSubmission,
  Release,
  ReleaseBump,
  ReleaseStatus,
  ReleaseTaskInput,
  ReleaseTaskOutput,
  RequestReviewInput,
  RequestReviewOutput,
  ReviewVerdict,
  SemverBump,
  TaskNote,
  TaskNoteKind,
  VerificationMode,
  WorkMetricsFilter,
  WorkMetricsOutput,
  WorkflowState,
  YoloMode,
  YoloRole,
} from './types.js';
import type { YoloGraphSolution } from './dag.js';

// ============================================================================
// Core Engine / Adapter Interfaces (Wave 1 - Wave 3)
// ============================================================================

export interface ComputeReadyOptions {
  eligible_columns?: ReadonlyArray<CardColumn> | undefined;
  department?: string | undefined;
  repo?: string | undefined;
  target_release?: string | undefined;
  priority?: Priority | undefined;
  exclude_yolo_stop_before?: boolean | undefined;
}

/**
 * Pure DAG readiness and cycle-detection contract implemented in t_004.
 */
export interface DagEngine {
  wouldCreateCycle(
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
    cardId: string,
    dependsOnId: string,
  ): boolean;
  assertAcyclic(
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
    cardId: string,
    dependsOnId: string,
  ): void;
  topologicalSort(
    cardIds: ReadonlyArray<string>,
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
  ): string[];
  getUnresolvedDependencies(
    cardId: string,
    cardsById: ReadonlyMap<string, Pick<Card, 'id' | 'column'>>,
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
  ): string[];
  computeReady(
    cards: ReadonlyArray<Card>,
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
    activeLeaseCardIds?: ReadonlySet<string>,
    options?: ComputeReadyOptions,
  ): Card[];
  solveYoloSubgraph?(
    cards: ReadonlyArray<Pick<Card, 'id' | 'column'> & { yolo_mode?: YoloMode | undefined }>,
    dependencies: ReadonlyArray<Pick<CardDependency, 'card_id' | 'depends_on_id'>>,
  ): YoloGraphSolution;
}

export interface ReceiptVerificationInput {
  card: Card;
  submission: ReceiptSubmission;
  repo_path?: string | undefined;
  worktree_path?: string | undefined;
  remote_git?: RemoteGitConfig | undefined;
}

export interface ReceiptVerificationResult {
  valid: boolean;
  verification_mode: VerificationMode;
  branch: string;
  commit_shas: string[];
  diffstat: string;
  verification_details: Record<string, unknown>;
  verified_at: string | null;
  error_message?: string | undefined;
}

/**
 * Proof-of-work receipt verifier contract implemented by GitReceiptVerifier (t_004).
 */
export interface ReceiptVerifier {
  verify(input: ReceiptVerificationInput): Promise<ReceiptVerificationResult>;
}

export interface ExportFilesResult {
  output_dir: string;
  files_written: string[];
  hashes: ExportHashRecord[];
}

export interface ImportDriftItem {
  rel_path: string;
  entity_type: string;
  entity_id: string | null;
  expected_sha256: string | null;
  actual_sha256: string;
  reason: 'modified_on_disk' | 'missing_from_db' | 'schema_error';
}

export interface ImportResult {
  imported_cards: number;
  imported_decisions: number;
  imported_releases: number;
  imported_departments: number;
  drifts: ImportDriftItem[];
}

/**
 * Deterministic disk export, 3-way hash drift import, and /project-kanban migrator (t_005).
 */
export interface ExportAdapter {
  exportBoard(store: Store, outputDir: string): Promise<ExportFilesResult>;
  importBoard(store: Store, inputDir: string, actor: ActorContext): Promise<ImportResult>;
  migrateProjectKanban(
    store: Store,
    boardJsonPath: string,
    actor: ActorContext,
  ): Promise<ImportResult>;
}

export type AdmissionAction =
  | 'claim_task'
  | 'request_review'
  | 'complete_task'
  | 'create_task';

export interface AdmissionContext {
  action: AdmissionAction;
  actor: ActorContext;
  card: Card;
  active_decisions: ReadonlyArray<Decision>;
  department?: Department | null | undefined;
  department_active_count?: number | undefined;
  agent_active_count?: number | undefined;
  receipt?: ReceiptSubmission | undefined;
  verification?: ReceiptVerificationResult | undefined;
}

export type AdmissionRejectionCode = Extract<
  ErrorCode,
  'POLICY_DENIED' | 'WIP_LIMIT_EXCEEDED' | 'RECEIPT_REQUIRED' | 'RECEIPT_INVALID'
>;

export interface AdmissionDecision {
  allowed: boolean;
  code?: AdmissionRejectionCode | undefined;
  reason?: string | undefined;
  violated_decision_ids: string[];
}

/**
 * Admission-control hook evaluating active Decision rules and WIP limits (t_013).
 */
export interface PolicyEvaluator {
  evaluate(ctx: AdmissionContext): Promise<AdmissionDecision>;
}

export interface StoreDependencies {
  dag_engine?: DagEngine | undefined;
  receipt_verifier?: ReceiptVerifier | undefined;
  policy_evaluator?: PolicyEvaluator | undefined;
  now?: (() => Date) | undefined;
  subagentIdleTtlSeconds?: number | undefined;
  pmIdleTtlSeconds?: number | undefined;
}

// ============================================================================
// Repository Input / Output DTOs
// ============================================================================

export interface UpsertBoardMetaInput {
  id?: string | undefined;
  name: string;
  description?: string | undefined;
  config_json?: string | undefined;
}

export interface CreateCardInput {
  id?: string | undefined;
  title: string;
  description?: string | undefined;
  column?: CardColumn | undefined;
  state?: WorkflowState | undefined;
  priority?: Priority | undefined;
  rank?: string | undefined;
  department?: string | null | undefined;
  repo?: string | null | undefined;
  branch?: string | null | undefined;
  worktree_path?: string | null | undefined;
  pr_url?: string | null | undefined;
  target_release?: string | null | undefined;
  semver_bump?: SemverBump | undefined;
  max_reclaims?: number | undefined;
  tags?: string[] | undefined;
  requires_approval?: boolean | undefined;
  metadata_json?: string | undefined;
  depends_on?: string[] | undefined;
  group_id?: string | null | undefined;
  group?: string | undefined;
  display_seq?: number | undefined;
  display_id?: string | undefined;
  started_by?: string | null | undefined;
  manual_order?: number | undefined;
  yolo_mode?: YoloMode | undefined;
  idempotency_key?: string | undefined;
}

export interface CreateCardResult {
  card: Card;
  depends_on: string[];
  event: EventRecord;
}

export interface ListCardsFilter {
  column?: CardColumn | undefined;
  state?: WorkflowState | undefined;
  columns?: ReadonlyArray<CardColumn> | undefined;
  department?: string | undefined;
  repo?: string | undefined;
  target_release?: string | undefined;
  priority?: Priority | undefined;
  group_id?: string | null | undefined;
  waiting_for_human?: boolean | undefined;
  limit?: number | undefined;
}

export interface UpdateCardInput {
  id: string;
  /**
   * Optimistic concurrency control precondition. Must match current card.version
   * or Store throws VERSION_CONFLICT (412).
   */
  expected_version: number;
  title?: string | undefined;
  description?: string | undefined;
  column?: CardColumn | undefined;
  state?: WorkflowState | undefined;
  priority?: Priority | undefined;
  rank?: string | undefined;
  department?: string | null | undefined;
  repo?: string | null | undefined;
  branch?: string | null | undefined;
  worktree_path?: string | null | undefined;
  pr_url?: string | null | undefined;
  target_release?: string | null | undefined;
  semver_bump?: SemverBump | undefined;
  max_reclaims?: number | undefined;
  tags?: string[] | undefined;
  requires_approval?: boolean | undefined;
  metadata_json?: string | undefined;
  group_id?: string | null | undefined;
  started_by?: string | null | undefined;
  manual_order?: number | undefined;
  yolo_mode?: YoloMode | undefined;
  idempotency_key?: string | undefined;
}

export interface CreateGroupInput {
  id?: string | undefined;
  name: string;
  prefix: string;
  color?: string | null | undefined;
  position?: number | undefined;
  next_seq?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface UpdateGroupInput {
  id: string;
  name?: string | undefined;
  prefix?: string | undefined;
  color?: string | null | undefined;
  position?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface ReorderGroupCardsInput {
  group_id: string | null;
  card_ids: string[];
  idempotency_key?: string | undefined;
}

export type ProposeTaskInput = Omit<CreateCardInput, 'column' | 'state'>;

export interface BatchProposeInput {
  groups?: CreateGroupInput[] | undefined;
  tasks: ProposeTaskInput[];
  idempotency_key?: string | undefined;
}

export interface BatchProposeResult {
  groups: Group[];
  cards: Card[];
  events: EventRecord[];
}

export interface ApproveProposalInput {
  card_id: string;
  expected_version?: number | undefined;
  clear_requires_approval?: boolean | undefined;
  idempotency_key?: string | undefined;
}

export interface ApproveAllProposalsInput {
  group_id?: string | undefined;
  clear_requires_approval?: boolean | undefined;
  idempotency_key?: string | undefined;
}

export interface WithdrawProposalInput {
  card_id: string;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface AskHumanInput {
  card_id: string;
  question: string;
  asked_by?: string | undefined;
  expected_version?: number | undefined;
  lease_token?: number | undefined;
  attachment_ids?: string[] | undefined;
  idempotency_key?: string | undefined;
}

export interface AskHumanResult {
  card: Card;
  note: TaskNote;
  event: EventRecord;
}

export interface CreateTaskNoteInput {
  id?: string | undefined;
  card_id: string;
  kind?: TaskNoteKind | undefined;
  body: string;
  attachment_ids?: string[] | undefined;
  idempotency_key?: string | undefined;
}

export interface CreateTaskNoteResult {
  note: TaskNote;
  card: Card;
  event: EventRecord;
}

export interface UpdateTaskNoteInput {
  id: string;
  body: string;
  kind?: TaskNoteKind | undefined;
  attachment_ids?: string[] | undefined;
  idempotency_key?: string | undefined;
}

export interface UpdateTaskNoteResult {
  note: TaskNote;
  event: EventRecord;
}

export interface DeleteTaskNoteResult {
  deleted: true;
  id: string;
  card_id: string;
  event: EventRecord;
}

export interface SetYoloModeInput {
  card_id: string;
  yolo_mode: YoloMode;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface SetYoloModeResult {
  card: Card;
  approved_cards: Card[];
  cleared_yolo_card_ids: string[];
  events: EventRecord[];
}

export type YoloOutcome =
  | 'none'
  | 'target_review'
  | 'auto_done'
  | 'escalated_to_review';

export interface FinishTaskInput {
  card_id: string;
  agent_id: string;
  session_id: string;
  lease_token: number;
  agent_model?: string | undefined;
  role?: AgentRole | undefined;
  harness?: string | undefined;
  expected_version?: number | undefined;
  summary: string;
  pr_url?: string | undefined;
  receipt?: ReceiptSubmission | undefined;
  artifact_ids?: string[] | undefined;
  last_seen_seq?: number | undefined;
  ack_card_version?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface FinishTaskResult {
  card_id: string;
  column: CardColumn;
  version: number;
  lease_token: number;
  lease_status: LeaseStatus;
  receipt: Receipt | null;
  receipt_id: string | null;
  yolo_outcome: YoloOutcome;
  escalation_reason: string | null;
  yolo_role: YoloRole;
  yolo_target_ids: string[];
  reached_stop_before_ids: string[];
  event_seq: number;
}

export interface UpdateCardResult {
  card: Card;
  event: EventRecord;
}

export interface AddDependencyInput {
  card_id: string;
  depends_on_id: string;
  idempotency_key?: string | undefined;
}

export interface CommentCardInput {
  card_id: string;
  body: string;
  kind?: CommentKind | undefined;
  artifact_ids?: string[] | undefined;
  idempotency_key?: string | undefined;
}

export interface SendBackFeedbackInput {
  card_id: string;
  body: string;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface SendBackFeedbackResult {
  card: Card;
  comment: CardComment;
  event_seq: number;
}

export interface ReviewCardInput {
  card_id: string;
  decision: 'approve' | 'deny';
  note?: string | undefined;
  release_lease?: boolean | undefined;
  expected_version?: number | undefined;
  idempotency_key?: string | undefined;
}

export interface ReviewCardResult {
  card: Card;
  verdict: ReviewVerdict;
  comment: CardComment;
  event_seq: number;
}

export interface ListLeasesFilter {
  card_id?: string | undefined;
  agent_id?: string | undefined;
  status?: LeaseStatus | undefined;
}

export interface SweepExpiredLeasesResult {
  expired_lease_ids: string[];
  requeued_card_ids: string[];
  dead_lettered_card_ids: string[];
  events: EventRecord[];
}

export interface ListAgentsOptions {
  includeOffline?: boolean | undefined;
}

export interface SweepIdleAgentsOptions {
  subagentIdleTtlSeconds?: number | undefined;
  pmIdleTtlSeconds?: number | undefined;
}

export interface SweepIdleAgentsResult {
  retired_agent_ids: string[];
  events: EventRecord[];
}

export interface RetireAgentResult {
  agent: AgentIdentity;
  event: EventRecord | null;
}

export interface RetireIdleAgentsResult {
  retired_agent_ids: string[];
  events: EventRecord[];
}

export interface CreateArtifactInput {
  id?: string | undefined;
  card_id: string;
  agent_id: string;
  kind: string;
  mime_type: string;
  sha256: string;
  byte_size: number;
  storage_path: string;
  label?: string | null | undefined;
  idempotency_key?: string | undefined;
}

export interface AppendEventInput {
  id?: string | undefined;
  event_type: string;
  entity_type: EntityType;
  entity_id: string;
  actor: ActorContext;
  idempotency_key?: string | null | undefined;
  before_json?: string | null | undefined;
  after_json?: string | null | undefined;
  payload_json?: string | undefined;
  created_at?: string | undefined;
}

export interface ListEventsFilter {
  since_seq?: number | undefined;
  entity_type?: EntityType | undefined;
  entity_id?: string | undefined;
  event_type?: string | undefined;
  limit?: number | undefined;
}

export interface SaveIdempotencyRecordInput {
  idempotency_key: string;
  tool_name: string;
  actor_id: string;
  request_hash?: string | null | undefined;
  response_json: string;
  created_at?: string | undefined;
}

export interface ProposeDecisionRecordInput {
  id?: string | undefined;
  title: string;
  rationale: string;
  scope: DecisionScope;
  scope_target?: string | null | undefined;
  rule_kind: string;
  rule_key: string;
  rule_value: string;
  review_after?: string | null | undefined;
  source_hash?: string | null | undefined;
  idempotency_key?: string | undefined;
}

export interface ListDecisionsFilter {
  status?: DecisionStatus | undefined;
  scope?: DecisionScope | undefined;
  scope_target?: string | undefined;
  rule_key?: string | undefined;
}

export interface UpdateDecisionInput {
  id: string;
  expected_version: number;
  title?: string | undefined;
  rationale?: string | undefined;
  status?: DecisionStatus | undefined;
  conflicts_with_id?: string | null | undefined;
  review_after?: string | null | undefined;
  source_hash?: string | null | undefined;
  approved_by?: string | null | undefined;
  approved_at?: string | null | undefined;
  idempotency_key?: string | undefined;
}

export interface CreateReleaseInput {
  id?: string | undefined;
  version: string;
  bump: ReleaseBump;
  theme?: string | undefined;
  status?: ReleaseStatus | undefined;
  changelog_md?: string | undefined;
  confirmed_by?: string | null | undefined;
  confirmed_at?: string | null | undefined;
  tag_name?: string | null | undefined;
  idempotency_key?: string | undefined;
}

export interface UpdateReleaseInput {
  id: string;
  version?: string | undefined;
  bump?: ReleaseBump | undefined;
  theme?: string | undefined;
  status?: ReleaseStatus | undefined;
  changelog_md?: string | undefined;
  confirmed_by?: string | null | undefined;
  confirmed_at?: string | null | undefined;
  tag_name?: string | null | undefined;
  idempotency_key?: string | undefined;
}

export interface UpsertDepartmentInput {
  id: string;
  name: string;
  hue: string;
  wip_limit?: number | undefined;
  model_policy_json?: string | undefined;
  budget_cap_usd?: number | null | undefined;
  room_zone_json?: string | undefined;
}

export interface UpsertAgentInput {
  id: string;
  display_name: string;
  department_id?: string | null | undefined;
  seat_id?: string | null | undefined;
  avatar_seed: string;
  avatar_config_json?: string | undefined;
  status?: AgentStatus | undefined;
  current_card_id?: string | null | undefined;
  latest_artifact_id?: string | null | undefined;
  last_seen_at?: string | undefined;
  role?: AgentRole | null | undefined;
  harness?: string | null | undefined;
}

// ============================================================================
// Canonical Dialect-Neutral Store Interface
// ============================================================================

/**
 * Canonical repository interface implemented by SqliteStore (t_003) and future
 * storage adapters (e.g. Postgres in t_022).
 *
 * Implementations must execute state mutations atomically (e.g. SQLite BEGIN IMMEDIATE),
 * enforce OCC via expected_version, enforce monotonic lease_token fencing on claim-scoped
 * operations, deduplicate via idempotency_key, and append immutable EventRecord entries.
 */
export interface Store {
  close(): Promise<void>;

  // Board & Snapshot
  getBoardMeta(): Promise<BoardMeta | null>;
  upsertBoardMeta(input: UpsertBoardMetaInput, actor: ActorContext): Promise<BoardMeta>;
  getBoardSnapshot(query?: BoardSnapshotInput): Promise<BoardSnapshotOutput>;

  // Cards & Dependencies & DAG Frontier
  createCard(input: CreateCardInput, actor: ActorContext): Promise<CreateCardResult>;
  getCard(id: string): Promise<Card | null>;
  getCardOrThrow(id: string): Promise<Card>;
  listCards(filter?: ListCardsFilter): Promise<Card[]>;
  updateCard(input: UpdateCardInput, actor: ActorContext): Promise<UpdateCardResult>;
  deleteCard(
    id: string,
    expected_version: number,
    actor: ActorContext,
  ): Promise<{ deleted: true; event: EventRecord }>;

  addDependency(
    input: AddDependencyInput,
    actor: ActorContext,
  ): Promise<{ dependency: CardDependency; event: EventRecord }>;
  removeDependency(
    cardId: string,
    dependsOnId: string,
    actor: ActorContext,
  ): Promise<{ removed: boolean; event: EventRecord | null }>;
  listDependencies(cardId?: string): Promise<CardDependency[]>;
  getBlockedBy(cardId: string): Promise<string[]>;
  computeReady(options?: ComputeReadyOptions): Promise<Card[]>;
  nextTask(input: NextTaskInput): Promise<NextTaskOutput>;

  // Atomic CAS Leases, Fencing Tokens, Heartbeats, Lifecycle
  claimCard(input: ClaimTaskInput, actor: ActorContext): Promise<ClaimTaskOutput>;
  heartbeatLease(input: HeartbeatInput, actor: ActorContext): Promise<HeartbeatOutput>;
  postProgress(input: PostProgressInput, actor: ActorContext): Promise<PostProgressOutput>;
  commentOnCard(input: CommentCardInput, actor: ActorContext): Promise<CommentOutput>;
  listCardComments(cardId: string, sinceSeq?: number): Promise<CardComment[]>;
  sendBackWithFeedback(
    input: SendBackFeedbackInput,
    actor: ActorContext,
  ): Promise<SendBackFeedbackResult>;
  reviewCard(input: ReviewCardInput, actor: ActorContext): Promise<ReviewCardResult>;
  requestReview(
    input: RequestReviewInput,
    actor: ActorContext,
  ): Promise<RequestReviewOutput>;
  completeCard(input: CompleteTaskInput, actor: ActorContext): Promise<CompleteTaskOutput>;
  releaseCard(input: ReleaseTaskInput, actor: ActorContext): Promise<ReleaseTaskOutput>;
  sweepExpiredLeases(
    now?: string,
    actor?: ActorContext,
  ): Promise<SweepExpiredLeasesResult>;
  getActiveLease(cardId: string): Promise<Lease | null>;
  listLeases(filter?: ListLeasesFilter): Promise<Lease[]>;
  getWorkMetrics?(filter?: WorkMetricsFilter): Promise<WorkMetricsOutput>;

  // Receipts & Artifacts
  getReceipt(id: string): Promise<Receipt | null>;
  listReceipts(cardId?: string): Promise<Receipt[]>;
  createArtifact(
    input: CreateArtifactInput,
    actor: ActorContext,
  ): Promise<{ artifact: Artifact; event: EventRecord }>;
  getArtifact(id: string): Promise<Artifact | null>;
  listArtifacts(cardId?: string): Promise<Artifact[]>;

  // Append-Only Event Ledger & Idempotency
  appendEvent(input: AppendEventInput): Promise<EventRecord>;
  listEventsSince(sinceSeq: number, limit?: number): Promise<EventRecord[]>;
  listEvents(filter?: ListEventsFilter): Promise<EventRecord[]>;
  getLatestEventSeq(): Promise<number>;
  getIdempotencyRecord(
    idempotencyKey: string,
    toolName: string,
  ): Promise<IdempotencyRecord | null>;
  saveIdempotencyRecord(record: SaveIdempotencyRecordInput): Promise<void>;

  // Policy & Decisions
  proposeDecision(
    input: ProposeDecisionRecordInput,
    actor: ActorContext,
  ): Promise<ProposeDecisionOutput>;
  getDecision(id: string): Promise<Decision | null>;
  listDecisions(filter?: ListDecisionsFilter): Promise<Decision[]>;
  updateDecision(
    input: UpdateDecisionInput,
    actor: ActorContext,
  ): Promise<{ decision: Decision; event: EventRecord }>;
  getPolicy(query?: GetPolicyInput): Promise<GetPolicyOutput>;

  // Releases
  createRelease(
    input: CreateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }>;
  getRelease(id: string): Promise<Release | null>;
  listReleases(status?: ReleaseStatus): Promise<Release[]>;
  updateRelease(
    input: UpdateReleaseInput,
    actor: ActorContext,
  ): Promise<{ release: Release; event: EventRecord }>;

  // Departments & Agents
  upsertDepartment(
    input: UpsertDepartmentInput,
    actor: ActorContext,
  ): Promise<{ department: Department; event: EventRecord }>;
  getDepartment(id: string): Promise<Department | null>;
  listDepartments(): Promise<Department[]>;
  upsertAgent(input: UpsertAgentInput, actor?: ActorContext): Promise<AgentIdentity>;
  getAgent(id: string): Promise<AgentIdentity | null>;
  listAgents(departmentId?: string, options?: ListAgentsOptions): Promise<AgentIdentity[]>;
  sweepIdleAgents?(
    now?: string,
    actor?: ActorContext,
    options?: SweepIdleAgentsOptions,
  ): Promise<SweepIdleAgentsResult>;
  retireAgent?(agentId: string, actor?: ActorContext): Promise<RetireAgentResult>;
  retireIdleAgents?(actor?: ActorContext): Promise<RetireIdleAgentsResult>;

  // Export Hash Tracking (3-way drift detection)
  getExportHash(relPath: string): Promise<ExportHashRecord | null>;
  listExportHashes(): Promise<ExportHashRecord[]>;
  setExportHash(record: ExportHashRecord): Promise<void>;
  deleteExportHash(relPath: string): Promise<void>;

  // Kanvas Groups, Proposals, Ask Interrupts, and Structured Task Notes (Migration 006)
  createGroup?(
    input: CreateGroupInput,
    actor: ActorContext,
  ): Promise<{ group: Group; event: EventRecord }>;
  getGroup?(idOrPrefix: string): Promise<Group | null>;
  listGroups?(): Promise<Group[]>;
  updateGroup?(
    input: UpdateGroupInput,
    actor: ActorContext,
  ): Promise<{ group: Group; event: EventRecord }>;
  reorderGroupCards?(
    input: ReorderGroupCardsInput,
    actor: ActorContext,
  ): Promise<{ cards: Card[]; event: EventRecord }>;
  proposeTask?(
    input: ProposeTaskInput,
    actor: ActorContext,
  ): Promise<CreateCardResult>;
  batchPropose?(
    input: BatchProposeInput,
    actor: ActorContext,
  ): Promise<BatchProposeResult>;
  approveProposal?(
    input: ApproveProposalInput,
    actor: ActorContext,
  ): Promise<UpdateCardResult>;
  approveAllProposals?(
    input: ApproveAllProposalsInput | undefined,
    actor: ActorContext,
  ): Promise<{ cards: Card[]; count: number; events: EventRecord[] }>;
  withdrawProposal?(
    input: WithdrawProposalInput,
    actor: ActorContext,
  ): Promise<{ withdrawn: true; card_id: string; event: EventRecord }>;
  askHuman?(
    input: AskHumanInput,
    actor: ActorContext,
  ): Promise<AskHumanResult>;
  createTaskNote?(
    input: CreateTaskNoteInput,
    actor: ActorContext,
  ): Promise<CreateTaskNoteResult>;
  updateTaskNote?(
    input: UpdateTaskNoteInput,
    actor: ActorContext,
  ): Promise<UpdateTaskNoteResult>;
  deleteTaskNote?(
    id: string,
    actor: ActorContext,
  ): Promise<DeleteTaskNoteResult>;
  listTaskNotes?(cardId: string, kind?: TaskNoteKind): Promise<TaskNote[]>;
  solveYoloSubgraph?(): Promise<YoloGraphSolution>;
  setYoloMode?(
    input: SetYoloModeInput,
    actor: ActorContext,
  ): Promise<SetYoloModeResult>;
  finishTask?(
    input: FinishTaskInput,
    actor: ActorContext,
  ): Promise<FinishTaskResult>;
}
