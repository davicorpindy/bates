import { z } from 'zod';

// ============================================================================
// Canonical Enum Tuples & Schemas
// ============================================================================

export const CARD_COLUMNS = [
  'backlog',
  'ready',
  'in_progress',
  'review',
  'blocked',
  'done',
  'archived',
] as const;

export const KANVAS_STATES = ['proposed', 'todo', 'doing', 'review', 'done'] as const;

export const WORKFLOW_STATES = [
  'proposed',
  'todo',
  'blocked',
  'doing',
  'review',
  'done',
  'archived',
] as const;

export const TASK_NOTE_KINDS = [
  'note',
  'question',
  'change_request',
  'plan',
  'summary',
  'system',
] as const;

export const YOLO_MODES = ['off', 'yolo', 'yolo_before'] as const;

export const YOLO_ROLES = ['none', 'intermediate', 'target', 'stop_before'] as const;

export const PRIORITIES = ['P0', 'P1', 'P2'] as const;

export const SEMVER_BUMPS = ['none', 'patch', 'minor', 'major'] as const;

export const ACTOR_TYPES = ['user', 'agent', 'system'] as const;

export const LEASE_STATUSES = ['active', 'released', 'expired', 'completed'] as const;

export const VERIFICATION_MODES = [
  'verified',
  'verified_remote',
  'client_attested',
  'agent_asserted',
] as const;

export const DECISION_SCOPES = ['global', 'repo', 'department', 'model'] as const;

export const DECISION_STATUSES = ['proposed', 'conflict', 'active', 'retired'] as const;

export const RELEASE_BUMPS = ['patch', 'minor', 'major'] as const;

export const RELEASE_STATUSES = ['planned', 'proposed', 'shipped'] as const;

export const AGENT_STATUSES = ['idle', 'working', 'blocked', 'offline'] as const;

export const AGENT_ROLES = ['pm', 'subagent'] as const;

export const WORK_STATES = ['working', 'waiting_for_input'] as const;

export const CARD_WORK_SEGMENT_KINDS = [
  'working',
  'waiting_input',
  'blocked',
  'review',
] as const;

export const ENTITY_TYPES = [
  'card',
  'dependency',
  'lease',
  'receipt',
  'artifact',
  'decision',
  'release',
  'department',
  'agent',
  'board',
  'policy',
  'group',
  'task_note',
] as const;

export const COMMENT_KINDS = ['note', 'question', 'blocker', 'review_note'] as const;

export const REVIEW_VERDICTS = ['approved', 'denied'] as const;

export const ARTIFACT_KINDS = [
  'screenshot',
  'log',
  'diff',
  'report',
  'image',
  'file',
] as const;

export const EVENT_TYPES = {
  CARD_CREATED: 'card.created',
  CARD_UPDATED: 'card.updated',
  CARD_MOVED: 'card.moved',
  CARD_DELETED: 'card.deleted',
  CARD_CLAIMED: 'card.claimed',
  CARD_HEARTBEAT: 'card.heartbeat',
  CARD_PROGRESS: 'card.progress',
  CARD_COMMENTED: 'card.commented',
  CARD_REVIEW_REQUESTED: 'card.review_requested',
  CARD_REVIEW_APPROVED: 'card.review_approved',
  CARD_REVIEW_DENIED: 'card.review_denied',
  CARD_COMPLETED: 'card.completed',
  CARD_RELEASED: 'card.released',
  CARD_LEASE_EXPIRED: 'card.lease_expired',
  CARD_DEAD_LETTERED: 'card.dead_lettered',
  DEPENDENCY_ADDED: 'dependency.added',
  DEPENDENCY_REMOVED: 'dependency.removed',
  ARTIFACT_CREATED: 'artifact.created',
  RECEIPT_VERIFIED: 'receipt.verified',
  DECISION_PROPOSED: 'decision.proposed',
  DECISION_APPROVED: 'decision.approved',
  DECISION_CONFLICT: 'decision.conflict',
  DECISION_RETIRED: 'decision.retired',
  RELEASE_CREATED: 'release.created',
  RELEASE_PROPOSED: 'release.proposed',
  RELEASE_SHIPPED: 'release.shipped',
  DEPARTMENT_UPSERTED: 'department.upserted',
  AGENT_UPSERTED: 'agent.upserted',
  AGENT_OFFLINE: 'agent.offline',
  BOARD_UPDATED: 'board.updated',
  BOARD_EXPORTED: 'board.exported',
  BOARD_IMPORTED: 'board.imported',
  POLICY_COMPILED: 'policy.compiled',
  POLICY_DRIFT_DETECTED: 'policy.drift_detected',
  GROUP_CREATED: 'group.created',
  GROUP_UPDATED: 'group.updated',
  TASK_ASKED: 'card.asked',
  TASK_NOTE_CREATED: 'task_note.created',
  TASK_NOTE_UPDATED: 'task_note.updated',
  TASK_NOTE_DELETED: 'task_note.deleted',
  PROPOSAL_APPROVED: 'card.proposal_approved',
  PROPOSAL_WITHDRAWN: 'card.proposal_withdrawn',
} as const;

export const CardColumnSchema = z.enum(CARD_COLUMNS);
export const KanvasStateSchema = z.enum(KANVAS_STATES);
export const WorkflowStateSchema = z.enum(WORKFLOW_STATES);
export const TaskNoteKindSchema = z.enum(TASK_NOTE_KINDS);
export const YoloModeSchema = z.enum(YOLO_MODES);
export const YoloRoleSchema = z.enum(YOLO_ROLES);
export const PrioritySchema = z.enum(PRIORITIES);
export const SemverBumpSchema = z.enum(SEMVER_BUMPS);
export const ActorTypeSchema = z.enum(ACTOR_TYPES);
export const LeaseStatusSchema = z.enum(LEASE_STATUSES);
export const VerificationModeSchema = z.enum(VERIFICATION_MODES);
export const DecisionScopeSchema = z.enum(DECISION_SCOPES);
export const DecisionStatusSchema = z.enum(DECISION_STATUSES);
export const ReleaseBumpSchema = z.enum(RELEASE_BUMPS);
export const ReleaseStatusSchema = z.enum(RELEASE_STATUSES);
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export const AgentRoleSchema = z.enum(AGENT_ROLES);
export const WorkStateSchema = z.enum(WORK_STATES);
export const CardWorkSegmentKindSchema = z.enum(CARD_WORK_SEGMENT_KINDS);
export const EntityTypeSchema = z.enum(ENTITY_TYPES);
export const CommentKindSchema = z.enum(COMMENT_KINDS);
export const ReviewVerdictSchema = z.enum(REVIEW_VERDICTS);

// ============================================================================
// Primitive Helpers
// ============================================================================

export const NonEmptyStringSchema = z.string().min(1);

export function normalizeAgentNameSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[_\s-]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function isInvalidAgentDisplayNameForAgentId(
  displayName: string,
  agentId: string,
): boolean {
  const trimmedName = displayName.trim();
  const trimmedId = agentId.trim();
  if (!trimmedName || !trimmedId) {
    return false;
  }
  if (trimmedName.toLowerCase() === trimmedId.toLowerCase()) {
    return true;
  }
  const nameSlug = normalizeAgentNameSlug(trimmedName);
  const idSlug = normalizeAgentNameSlug(trimmedId);
  if (nameSlug.length > 0 && nameSlug === idSlug) {
    return true;
  }
  return /^(agent|subagent|worker|pm)[-_:\s]*\d*$/i.test(trimmedName);
}

export const AgentDisplayNameSchema = z
  .string()
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/.test(value), {
    message: 'display_name must not contain control characters',
  })
  .transform((value) => value.trim())
  .refine((value) => value.length >= 1, {
    message: 'display_name must be a non-empty string after trimming',
  })
  .refine((value) => value.length <= 28, {
    message: 'display_name must be at most 28 characters',
  })
  .refine((value) => !/[/\\]/.test(value), {
    message: "display_name must not contain '/' or '\\\\'",
  })
  .refine((value) => !/^\d+$/.test(value), {
    message: 'display_name must not be digits-only',
  });

export const IsoTimestampSchema = z.string().datetime({ offset: true });
export const Sha256Schema = z
  .string()
  .regex(/^[a-fA-F0-9]{64}$/, 'Must be a 64-character hex SHA-256 digest');

export const JsonStringSchema = z.string().refine(
  (value) => {
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Must be a valid JSON string' },
);

export const NullableJsonStringSchema = JsonStringSchema.nullable();

export const GroupPrefixSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine((value) => /^[A-Z0-9]{1,6}$/.test(value), {
    message: 'Group prefix must be 1 to 6 uppercase alphanumeric characters',
  });

export const COLUMN_TO_KANVAS_STATE: Readonly<
  Record<z.infer<typeof CardColumnSchema>, z.infer<typeof WorkflowStateSchema>>
> = {
  backlog: 'proposed',
  ready: 'todo',
  in_progress: 'doing',
  review: 'review',
  blocked: 'blocked',
  done: 'done',
  archived: 'archived',
};

export const KANVAS_STATE_TO_COLUMN: Readonly<
  Record<z.infer<typeof WorkflowStateSchema>, z.infer<typeof CardColumnSchema>>
> = {
  proposed: 'backlog',
  todo: 'ready',
  blocked: 'blocked',
  doing: 'in_progress',
  review: 'review',
  done: 'done',
  archived: 'archived',
};

/**
 * Map a Bates card column to its canonical Kanvas workflow state.
 * When `derivedBlocked` is true for an active non-done/non-proposed column,
 * returns `'blocked'`.
 */
export function columnToKanvasState(
  column: z.infer<typeof CardColumnSchema>,
  derivedBlocked = false,
): z.infer<typeof WorkflowStateSchema> {
  if (derivedBlocked && column === 'ready') {
    return 'blocked';
  }
  return COLUMN_TO_KANVAS_STATE[column];
}

/**
 * Map a canonical Kanvas state or Bates column alias back to a Bates CardColumn.
 */
export function kanvasStateToColumn(
  state: z.infer<typeof WorkflowStateSchema> | z.infer<typeof CardColumnSchema>,
): z.infer<typeof CardColumnSchema> {
  if (state in KANVAS_STATE_TO_COLUMN) {
    return KANVAS_STATE_TO_COLUMN[state as z.infer<typeof WorkflowStateSchema>];
  }
  return state as z.infer<typeof CardColumnSchema>;
}

/**
 * Normalize either a Bates column name or a Kanvas workflow state string to a Bates CardColumn.
 */
export function normalizeCardColumn(value: string): z.infer<typeof CardColumnSchema> | null {
  const colParsed = CardColumnSchema.safeParse(value);
  if (colParsed.success) {
    return colParsed.data;
  }
  const stateParsed = WorkflowStateSchema.safeParse(value);
  if (stateParsed.success) {
    return KANVAS_STATE_TO_COLUMN[stateParsed.data];
  }
  return null;
}

/**
 * Format a deterministic Kanvas display ID from a group prefix and 1-based sequence number.
 */
export function formatDisplayId(prefix: string, seq: number): string {
  return `${prefix.toUpperCase()}-${String(seq).padStart(2, '0')}`;
}

/**
 * Compute whether a card is derived-blocked from its column or unresolved dependencies.
 */
export function computeDerivedBlocked(
  column: z.infer<typeof CardColumnSchema>,
  unresolvedDependencies: readonly string[],
): boolean {
  return column === 'blocked' || unresolvedDependencies.length > 0;
}

// ============================================================================
// Actor & Core Domain Entity Schemas
// ============================================================================

export const ActorContextSchema = z.object({
  actor_type: ActorTypeSchema,
  actor_id: NonEmptyStringSchema,
  agent_model: NonEmptyStringSchema.optional(),
  session_id: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  display_name: AgentDisplayNameSchema.optional(),
});

export const CardSchema = z.object({
  requires_approval: z.boolean().optional(),
  id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  description: z.string(),
  column: CardColumnSchema,
  priority: PrioritySchema,
  rank: NonEmptyStringSchema,
  department: NonEmptyStringSchema.nullable(),
  repo: NonEmptyStringSchema.nullable(),
  branch: NonEmptyStringSchema.nullable(),
  worktree_path: NonEmptyStringSchema.nullable(),
  pr_url: NonEmptyStringSchema.nullable(),
  target_release: NonEmptyStringSchema.nullable(),
  semver_bump: SemverBumpSchema,
  version: z.number().int().min(1),
  reclaim_count: z.number().int().min(0),
  max_reclaims: z.number().int().min(0),
  tags: z.array(NonEmptyStringSchema),
  metadata_json: JsonStringSchema,
  completion_summary: z.string().optional(),
  started_at: IsoTimestampSchema.nullable().optional(),
  completed_at: IsoTimestampSchema.nullable().optional(),
  elapsed_ms: z.number().int().min(0).nullable().optional(),
  active_work_ms: z.number().int().min(0).optional(),
  waiting_ms: z.number().int().min(0).optional(),
  group_id: NonEmptyStringSchema.nullable().optional(),
  display_seq: z.number().int().min(1).nullable().optional(),
  display_id: NonEmptyStringSchema.nullable().optional(),
  waiting_for_human: z.boolean().optional(),
  question_text: z.string().nullable().optional(),
  asked_at: IsoTimestampSchema.nullable().optional(),
  asked_by: NonEmptyStringSchema.nullable().optional(),
  started_by: NonEmptyStringSchema.nullable().optional(),
  manual_order: z.number().int().optional(),
  yolo_mode: YoloModeSchema.optional(),
  yolo_role: YoloRoleSchema.optional(),
  yolo_chain_target_ids: z.array(NonEmptyStringSchema).optional(),
  derived_blocked: z.boolean().optional(),
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const GroupSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  prefix: GroupPrefixSchema,
  color: NonEmptyStringSchema.nullable(),
  position: z.number().int().min(0),
  next_seq: z.number().int().min(1),
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const TaskNoteSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  author_type: ActorTypeSchema,
  author_id: NonEmptyStringSchema,
  kind: TaskNoteKindSchema,
  body: NonEmptyStringSchema,
  attachment_ids: z.array(NonEmptyStringSchema),
  created_at: IsoTimestampSchema,
  edited_at: IsoTimestampSchema.nullable(),
});

export const CardWorkSegmentSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(0),
  kind: CardWorkSegmentKindSchema,
  started_at: IsoTimestampSchema,
  ended_at: IsoTimestampSchema.nullable(),
  note: z.string(),
});

export const PendingDecisionSummarySchema = z.object({
  id: NonEmptyStringSchema,
  version: z.number().int().positive().optional(),
  title: NonEmptyStringSchema,
  scope: DecisionScopeSchema,
  scope_target: NonEmptyStringSchema.nullable(),
  status: DecisionStatusSchema,
  rule_kind: NonEmptyStringSchema,
  rule_key: NonEmptyStringSchema,
});

export const WorkMetricsFilterSchema = z.object({
  card_id: NonEmptyStringSchema.optional(),
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  agent_id: NonEmptyStringSchema.optional(),
  column: CardColumnSchema.optional(),
});

export const CardWorkMetricsSchema = z.object({
  card_id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  column: CardColumnSchema,
  department: NonEmptyStringSchema.nullable(),
  repo: NonEmptyStringSchema.nullable(),
  started_at: IsoTimestampSchema.nullable(),
  completed_at: IsoTimestampSchema.nullable(),
  elapsed_ms: z.number().int().min(0).nullable(),
  active_work_ms: z.number().int().min(0),
  waiting_ms: z.number().int().min(0),
  blocked_ms: z.number().int().min(0),
  review_ms: z.number().int().min(0),
  waiting_input_ms: z.number().int().min(0),
  segments: z.array(CardWorkSegmentSchema),
});

export const WorkMetricsOutputSchema = z.object({
  cards: z.array(CardWorkMetricsSchema),
  totals: z.object({
    card_count: z.number().int().min(0),
    completed_count: z.number().int().min(0),
    elapsed_ms: z.number().int().min(0),
    active_work_ms: z.number().int().min(0),
    waiting_ms: z.number().int().min(0),
    avg_elapsed_ms: z.number().int().min(0).nullable(),
    avg_active_work_ms: z.number().int().min(0).nullable(),
  }),
});

export const CardDependencySchema = z.object({
  card_id: NonEmptyStringSchema,
  depends_on_id: NonEmptyStringSchema,
  created_at: IsoTimestampSchema,
});

export const LeaseSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  lease_expires_at: IsoTimestampSchema,
  last_heartbeat_at: IsoTimestampSchema,
  latest_artifact_id: NonEmptyStringSchema.nullable(),
  status: LeaseStatusSchema,
  created_at: IsoTimestampSchema,
});

export const ReceiptAttestationSchema = z.object({
  mode: z.literal('client_attested'),
  branch: NonEmptyStringSchema,
  commit_shas: z.array(NonEmptyStringSchema).min(1),
  diffstat: z.string(),
  verified_at: IsoTimestampSchema,
  nonce: NonEmptyStringSchema,
  signature: NonEmptyStringSchema,
  signer_id: NonEmptyStringSchema.optional(),
  repo_fingerprint: NonEmptyStringSchema.optional(),
  worktree_hint: NonEmptyStringSchema.optional(),
});

export const ReceiptTrustPolicySchema = z.object({
  allowed_modes: z.array(VerificationModeSchema).min(1),
  require_verified_for_release: z.boolean().optional(),
});

export const RemoteGitBoardConfigSchema = z
  .object({
    remote_url: NonEmptyStringSchema.optional(),
    remoteUrl: NonEmptyStringSchema.optional(),
    mirrors_dir: NonEmptyStringSchema.optional(),
    mirrorsDir: NonEmptyStringSchema.optional(),
    github_repo: NonEmptyStringSchema.optional(),
    githubRepo: NonEmptyStringSchema.optional(),
    github_token: NonEmptyStringSchema.optional(),
    githubToken: NonEmptyStringSchema.optional(),
    project_slug: NonEmptyStringSchema.optional(),
    projectSlug: NonEmptyStringSchema.optional(),
    verify_branch_ref: z.boolean().optional(),
    verifyBranchRef: z.boolean().optional(),
    timeout_ms: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
  })
  .strict();

export const ReceiptSubmissionSchema = z.object({
  branch: NonEmptyStringSchema,
  commit_shas: z.array(NonEmptyStringSchema).min(1),
  diffstat: z.string().optional(),
  test_command: NonEmptyStringSchema,
  test_exit_code: z.number().int(),
  test_output_tail: z.string().optional(),
  artifact_ids: z.array(NonEmptyStringSchema).optional(),
  repo_path: NonEmptyStringSchema.optional(),
  worktree_path: NonEmptyStringSchema.optional(),
  attestation: ReceiptAttestationSchema.optional(),
});

export const ReceiptSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  branch: NonEmptyStringSchema,
  commit_shas: z.array(NonEmptyStringSchema),
  diffstat: z.string(),
  test_command: NonEmptyStringSchema,
  test_exit_code: z.number().int(),
  test_output_tail: z.string(),
  artifact_ids: z.array(NonEmptyStringSchema),
  verification_mode: VerificationModeSchema,
  verification_details: z.record(z.unknown()).nullable(),
  verified_at: IsoTimestampSchema.nullable(),
  created_at: IsoTimestampSchema,
});

export const ArtifactSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  kind: NonEmptyStringSchema,
  mime_type: NonEmptyStringSchema,
  sha256: Sha256Schema,
  byte_size: z.number().int().min(0),
  storage_path: NonEmptyStringSchema,
  label: NonEmptyStringSchema.nullable(),
  created_at: IsoTimestampSchema,
});

export const EventRecordSchema = z.object({
  seq: z.number().int().min(1),
  id: NonEmptyStringSchema,
  event_type: NonEmptyStringSchema,
  entity_type: EntityTypeSchema,
  entity_id: NonEmptyStringSchema,
  actor_type: ActorTypeSchema,
  actor_id: NonEmptyStringSchema,
  agent_model: NonEmptyStringSchema.nullable(),
  session_id: NonEmptyStringSchema.nullable(),
  idempotency_key: NonEmptyStringSchema.nullable(),
  before_json: NullableJsonStringSchema,
  after_json: NullableJsonStringSchema,
  payload_json: JsonStringSchema,
  created_at: IsoTimestampSchema,
});

export const DecisionSchema = z.object({
  id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  rationale: z.string(),
  scope: DecisionScopeSchema,
  scope_target: NonEmptyStringSchema.nullable(),
  rule_kind: NonEmptyStringSchema,
  rule_key: NonEmptyStringSchema,
  rule_value: z.string(),
  status: DecisionStatusSchema,
  conflicts_with_id: NonEmptyStringSchema.nullable(),
  review_after: IsoTimestampSchema.nullable(),
  source_hash: Sha256Schema.nullable(),
  proposed_by_actor_type: ActorTypeSchema,
  proposed_by_actor_id: NonEmptyStringSchema,
  approved_by: NonEmptyStringSchema.nullable(),
  approved_at: IsoTimestampSchema.nullable(),
  version: z.number().int().min(1),
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const ReleaseSchema = z.object({
  id: NonEmptyStringSchema,
  version: NonEmptyStringSchema,
  bump: ReleaseBumpSchema,
  theme: z.string(),
  status: ReleaseStatusSchema,
  changelog_md: z.string(),
  confirmed_by: NonEmptyStringSchema.nullable(),
  confirmed_at: IsoTimestampSchema.nullable(),
  tag_name: NonEmptyStringSchema.nullable(),
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const ModelPolicySchema = z.object({
  allowed_models: z.array(NonEmptyStringSchema).optional(),
  default_model: NonEmptyStringSchema.optional(),
  preferred_tier: z.enum(['cheap', 'neon']).optional(),
  require_tests_before_done: z.boolean().optional(),
});

export const RoomZoneSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  floor_style: NonEmptyStringSchema.optional(),
  sign_label: NonEmptyStringSchema.optional(),
});

export const DepartmentSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  hue: NonEmptyStringSchema,
  wip_limit: z.number().int().min(0),
  model_policy_json: JsonStringSchema,
  budget_cap_usd: z.number().min(0).nullable(),
  room_zone_json: JsonStringSchema,
  created_at: IsoTimestampSchema,
});

export const AvatarConfigSchema = z.object({
  skin: NonEmptyStringSchema.optional(),
  hair: NonEmptyStringSchema.optional(),
  hair_color: NonEmptyStringSchema.optional(),
  outfit: NonEmptyStringSchema.optional(),
  accessory: NonEmptyStringSchema.nullable().optional(),
  badge: NonEmptyStringSchema.nullable().optional(),
});

export const AgentIdentitySchema = z.object({
  id: NonEmptyStringSchema,
  display_name: NonEmptyStringSchema,
  department_id: NonEmptyStringSchema.nullable(),
  seat_id: NonEmptyStringSchema.nullable(),
  avatar_seed: NonEmptyStringSchema,
  avatar_config_json: JsonStringSchema,
  status: AgentStatusSchema,
  current_card_id: NonEmptyStringSchema.nullable(),
  latest_artifact_id: NonEmptyStringSchema.nullable(),
  last_seen_at: IsoTimestampSchema,
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
});

export const BoardMetaSchema = z.object({
  id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  description: z.string(),
  config_json: JsonStringSchema,
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const ExportHashRecordSchema = z.object({
  rel_path: NonEmptyStringSchema,
  sha256: Sha256Schema,
  entity_type: EntityTypeSchema.nullable(),
  entity_id: NonEmptyStringSchema.nullable(),
  updated_at: IsoTimestampSchema,
});

export const IdempotencyRecordSchema = z.object({
  idempotency_key: NonEmptyStringSchema,
  tool_name: NonEmptyStringSchema,
  actor_id: NonEmptyStringSchema,
  request_hash: Sha256Schema.nullable(),
  response_json: JsonStringSchema,
  created_at: IsoTimestampSchema,
});

// ============================================================================
// 12 MCP Tool Input & Output Schemas
// ============================================================================

export const ColumnCountsSchema = z.object({
  backlog: z.number().int().min(0),
  ready: z.number().int().min(0),
  in_progress: z.number().int().min(0),
  review: z.number().int().min(0),
  blocked: z.number().int().min(0),
  done: z.number().int().min(0),
  archived: z.number().int().min(0),
});

// 1. board_snapshot
export const BoardSnapshotInputSchema = z.object({
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  columns: z.array(CardColumnSchema).optional(),
  target_release: NonEmptyStringSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  max_tokens: z.number().int().min(64).optional(),
  include_done: z.boolean().optional(),
});

export const BoardSnapshotCardSummarySchema = z.object({
  requires_approval: z.boolean().optional(),
  id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  column: CardColumnSchema,
  priority: PrioritySchema,
  rank: NonEmptyStringSchema,
  department: NonEmptyStringSchema.nullable(),
  repo: NonEmptyStringSchema.nullable(),
  target_release: NonEmptyStringSchema.nullable(),
  semver_bump: SemverBumpSchema,
  version: z.number().int().min(1),
  blocked_by: z.array(NonEmptyStringSchema),
  active_lease_agent_id: NonEmptyStringSchema.nullable(),
  review_verdict: ReviewVerdictSchema.optional(),
  group_id: NonEmptyStringSchema.nullable().optional(),
  display_id: NonEmptyStringSchema.nullable().optional(),
  waiting_for_human: z.boolean().optional(),
  started_by: NonEmptyStringSchema.nullable().optional(),
  manual_order: z.number().int().optional(),
  yolo_mode: YoloModeSchema.optional(),
  yolo_role: YoloRoleSchema.optional(),
  yolo_chain_target_ids: z.array(NonEmptyStringSchema).optional(),
  derived_blocked: z.boolean().optional(),
});

export const ReviewDecisionSchema = z.object({
  verdict: ReviewVerdictSchema,
  reviewer_id: NonEmptyStringSchema,
  note: z.string().nullable(),
  decided_at: IsoTimestampSchema,
  event_seq: z.number().int().min(1),
});

export const CardCommentSchema = z.object({
  id: NonEmptyStringSchema,
  card_id: NonEmptyStringSchema,
  author_type: ActorTypeSchema,
  author_id: NonEmptyStringSchema,
  body: NonEmptyStringSchema,
  kind: CommentKindSchema,
  event_seq: z.number().int().min(1),
  created_at: IsoTimestampSchema,
});

export const AgentInboxSchema = z.object({
  card_version: z.number().int().min(1),
  card_edited_since_claim: z.boolean(),
  updated_title: NonEmptyStringSchema.optional(),
  updated_description: z.string().optional(),
  unread_human_comments: z.array(CardCommentSchema),
  review_decision: ReviewDecisionSchema.optional(),
  latest_feedback_seq: z.number().int().min(0),
});

export const PendingFeedbackCardSchema = z.object({
  card_id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  column: CardColumnSchema,
  version: z.number().int().min(1),
  unread_comment_count: z.number().int().min(0),
  last_human_comment: z.string().nullable(),
  needs_agent_sync: z.boolean(),
  review_verdict: ReviewVerdictSchema.optional(),
});

export const BoardSnapshotAgentSummarySchema = z.object({
  id: NonEmptyStringSchema,
  display_name: NonEmptyStringSchema,
  department_id: NonEmptyStringSchema.nullable(),
  status: AgentStatusSchema,
  current_card_id: NonEmptyStringSchema.nullable(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
});

export const BoardSnapshotOutputSchema = z.object({
  counts: ColumnCountsSchema,
  groups: z
    .array(
      z.object({
        id: NonEmptyStringSchema,
        name: NonEmptyStringSchema,
        prefix: GroupPrefixSchema,
      }),
    )
    .optional(),
  cards: z.array(BoardSnapshotCardSummarySchema),
  ready_count: z.number().int().min(0),
  active_agents: z.array(BoardSnapshotAgentSummarySchema),
  latest_event_seq: z.number().int().min(0),
  truncated: z.boolean(),
  pending_feedback_cards: z.array(PendingFeedbackCardSchema).optional(),
  pending_decisions: z.array(PendingDecisionSummarySchema).optional(),
});

// 2. next_task
export const NextTaskInputSchema = z.object({
  agent_id: NonEmptyStringSchema,
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  target_release: NonEmptyStringSchema.optional(),
  priority: PrioritySchema.optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

export const NextTaskCandidateSchema = z.object({
  requires_approval: z.boolean().optional(),
  id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  description: z.string(),
  column: CardColumnSchema,
  priority: PrioritySchema,
  rank: NonEmptyStringSchema,
  department: NonEmptyStringSchema.nullable(),
  repo: NonEmptyStringSchema.nullable(),
  branch: NonEmptyStringSchema.nullable(),
  worktree_path: NonEmptyStringSchema.nullable(),
  target_release: NonEmptyStringSchema.nullable(),
  semver_bump: SemverBumpSchema,
  version: z.number().int().min(1),
  tags: z.array(NonEmptyStringSchema),
  depends_on: z.array(NonEmptyStringSchema),
});

export const NextTaskOutputSchema = z.object({
  candidates: z.array(NextTaskCandidateSchema),
  total_ready: z.number().int().min(0),
  wip_status: z.object({
    current: z.number().int().min(0),
    limit: z.number().int().min(0).nullable(),
    exceeded: z.boolean(),
  }),
  pending_feedback_cards: z.array(PendingFeedbackCardSchema).optional(),
  pending_decisions: z.array(PendingDecisionSummarySchema).optional(),
});

export const RECOMMENDED_PROGRESS_INTERVAL_SECONDS = 90 as const;

export const ProgressHintSchema = z.object({
  last_progress_at: IsoTimestampSchema.nullable(),
  seconds_since_progress: z.number().int().min(0),
  recommended_interval_seconds: z.literal(RECOMMENDED_PROGRESS_INTERVAL_SECONDS),
  message: NonEmptyStringSchema.optional(),
});

function refineAgentDisplayName(
  input: { agent_id: string; display_name?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (
    input.display_name !== undefined &&
    isInvalidAgentDisplayNameForAgentId(input.display_name, input.agent_id)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['display_name'],
      message: 'display_name must not look like the raw agent_id',
    });
  }
}

// 3. claim_task
export const ClaimTaskInputBaseSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  display_name: AgentDisplayNameSchema.optional(),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  department: NonEmptyStringSchema.optional(),
  lease_ttl_seconds: z.number().int().min(30).max(86400).optional(),
  expected_version: z.number().int().min(1).optional(),
  takeover: z.boolean().optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const ClaimTaskInputSchema = ClaimTaskInputBaseSchema.superRefine(
  refineAgentDisplayName,
);

export const ClaimTaskOutputSchema = z.object({
  requires_approval: z.boolean().optional(),
  card_id: NonEmptyStringSchema,
  lease_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  lease_expires_at: IsoTimestampSchema,
  version: z.number().int().min(1),
  column: CardColumnSchema,
  reclaim_count: z.number().int().min(0),
  worktree_path: NonEmptyStringSchema.nullable(),
  branch: NonEmptyStringSchema.nullable(),
  event_seq: z.number().int().min(1),
  progress_hint: ProgressHintSchema.optional(),
});

// 4. heartbeat
export const HeartbeatInputBaseSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  display_name: AgentDisplayNameSchema.optional(),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  extend_seconds: z.number().int().min(30).max(86400).optional(),
  latest_artifact_id: NonEmptyStringSchema.optional(),
  progress_note: NonEmptyStringSchema.optional(),
  work_state: WorkStateSchema.optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const HeartbeatInputSchema = HeartbeatInputBaseSchema.superRefine(
  refineAgentDisplayName,
);

export const HeartbeatOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  lease_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  lease_expires_at: IsoTimestampSchema,
  last_heartbeat_at: IsoTimestampSchema,
  latest_artifact_id: NonEmptyStringSchema.nullable(),
  event_seq: z.number().int().min(1),
  inbox: AgentInboxSchema.optional(),
  progress_hint: ProgressHintSchema.optional(),
});

// 5. post_progress
export const PostProgressInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  summary: NonEmptyStringSchema,
  percent_complete: z.number().min(0).max(100).optional(),
  work_state: WorkStateSchema.optional(),
  artifact_ids: z.array(NonEmptyStringSchema).optional(),
  metadata: z.record(z.unknown()).optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const PostProgressOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  event_id: NonEmptyStringSchema,
  event_seq: z.number().int().min(1),
  latest_artifact_id: NonEmptyStringSchema.nullable(),
  created_at: IsoTimestampSchema,
  inbox: AgentInboxSchema.optional(),
  progress_hint: ProgressHintSchema.optional(),
});

// 6. comment
export const CommentInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  body: NonEmptyStringSchema,
  kind: CommentKindSchema.optional(),
  artifact_ids: z.array(NonEmptyStringSchema).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const CommentOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  event_id: NonEmptyStringSchema,
  event_seq: z.number().int().min(1),
  created_at: IsoTimestampSchema,
});

// 7. request_review
export const RequestReviewInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  expected_version: z.number().int().min(1).optional(),
  summary: NonEmptyStringSchema.optional(),
  pr_url: NonEmptyStringSchema.optional(),
  receipt: ReceiptSubmissionSchema.optional(),
  artifact_ids: z.array(NonEmptyStringSchema).optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const RequestReviewOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  column: CardColumnSchema,
  version: z.number().int().min(1),
  lease_token: z.number().int().min(1),
  receipt_id: NonEmptyStringSchema.nullable(),
  event_seq: z.number().int().min(1),
});

// 8. complete_task
export const CompleteTaskInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  expected_version: z.number().int().min(1).optional(),
  receipt: ReceiptSubmissionSchema,
  summary: NonEmptyStringSchema.optional(),
  pr_url: NonEmptyStringSchema.optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const CompleteTaskOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  column: CardColumnSchema,
  version: z.number().int().min(1),
  receipt: ReceiptSchema,
  lease_status: LeaseStatusSchema,
  event_seq: z.number().int().min(1),
});

// 9. release_task
export const ReleaseTaskInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1).optional(),
  force: z.boolean().optional(),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  expected_version: z.number().int().min(1).optional(),
  target_column: z.enum(['backlog', 'ready', 'blocked']).optional(),
  reason: NonEmptyStringSchema.optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const ReleaseTaskOutputSchema = z.object({
  card_id: NonEmptyStringSchema,
  column: CardColumnSchema,
  version: z.number().int().min(1),
  lease_status: LeaseStatusSchema,
  lease_token: z.number().int().min(0).optional(),
  event_seq: z.number().int().min(1),
});

// 10. create_task
export const CreateTaskInputSchema = z.object({
  requires_approval: z.boolean().optional(),
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  id: NonEmptyStringSchema.optional(),
  title: NonEmptyStringSchema,
  description: z.string().optional(),
  column: CardColumnSchema.optional(),
  priority: PrioritySchema.optional(),
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  branch: NonEmptyStringSchema.optional(),
  worktree_path: NonEmptyStringSchema.optional(),
  target_release: NonEmptyStringSchema.optional(),
  semver_bump: SemverBumpSchema.optional(),
  depends_on: z.array(NonEmptyStringSchema).optional(),
  group: NonEmptyStringSchema.optional().describe(
    'Existing workstream group prefix or ID (inspect board_snapshot.groups first).',
  ),
  group_id: NonEmptyStringSchema.optional().describe(
    'Existing workstream group ID (inspect board_snapshot.groups first).',
  ),
  auto_group: z.boolean().optional().describe(
    'Infer a workstream group when group and group_id are omitted. Pass false to leave ungrouped.',
  ),
  tags: z.array(NonEmptyStringSchema).optional(),
  max_reclaims: z.number().int().min(0).optional(),
  metadata: z.record(z.unknown()).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const CreateTaskOutputSchema = z.object({
  card: CardSchema,
  depends_on: z.array(NonEmptyStringSchema),
  event_seq: z.number().int().min(1),
});

// 11. propose_decision
export const ProposeDecisionInputSchema = z.object({
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  title: NonEmptyStringSchema,
  rationale: z.string(),
  scope: DecisionScopeSchema,
  scope_target: NonEmptyStringSchema.optional(),
  rule_kind: NonEmptyStringSchema,
  rule_key: NonEmptyStringSchema,
  rule_value: z.string(),
  review_after: IsoTimestampSchema.optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const ProposeDecisionOutputSchema = z.object({
  decision: DecisionSchema,
  conflicts_with: DecisionSchema.nullable(),
  conflict_card_id: NonEmptyStringSchema.nullable(),
  event_seq: z.number().int().min(1),
});

// 12. get_policy
export const GetPolicyInputSchema = z.object({
  agent_id: NonEmptyStringSchema.optional(),
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  agent_model: NonEmptyStringSchema.optional(),
  card_id: NonEmptyStringSchema.optional(),
  max_tokens: z.number().int().min(64).optional(),
});

export const PolicyRuleSummarySchema = z.object({
  id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  scope: DecisionScopeSchema,
  scope_target: NonEmptyStringSchema.nullable(),
  rule_kind: NonEmptyStringSchema,
  rule_key: NonEmptyStringSchema,
  rule_value: z.string(),
  status: DecisionStatusSchema,
  review_after: IsoTimestampSchema.nullable(),
});

export const GetPolicyOutputSchema = z.object({
  rules: z.array(PolicyRuleSummarySchema),
  source_hash: Sha256Schema.nullable(),
  truncated: z.boolean(),
  pending_decisions: z.array(PendingDecisionSummarySchema).optional(),
  board_policy: z
    .object({
      require_decision_approval_before_claim: z.boolean(),
      receipt_policy: ReceiptTrustPolicySchema,
    })
    .optional(),
});

export const MCP_TOOL_SCHEMAS = {
  board_snapshot: {
    input: BoardSnapshotInputSchema,
    output: BoardSnapshotOutputSchema,
  },
  next_task: {
    input: NextTaskInputSchema,
    output: NextTaskOutputSchema,
  },
  claim_task: {
    input: ClaimTaskInputSchema,
    output: ClaimTaskOutputSchema,
  },
  heartbeat: {
    input: HeartbeatInputSchema,
    output: HeartbeatOutputSchema,
  },
  post_progress: {
    input: PostProgressInputSchema,
    output: PostProgressOutputSchema,
  },
  comment: {
    input: CommentInputSchema,
    output: CommentOutputSchema,
  },
  request_review: {
    input: RequestReviewInputSchema,
    output: RequestReviewOutputSchema,
  },
  complete_task: {
    input: CompleteTaskInputSchema,
    output: CompleteTaskOutputSchema,
  },
  release_task: {
    input: ReleaseTaskInputSchema,
    output: ReleaseTaskOutputSchema,
  },
  create_task: {
    input: CreateTaskInputSchema,
    output: CreateTaskOutputSchema,
  },
  propose_decision: {
    input: ProposeDecisionInputSchema,
    output: ProposeDecisionOutputSchema,
  },
  get_policy: {
    input: GetPolicyInputSchema,
    output: GetPolicyOutputSchema,
  },
} as const;

export const MCP_TOOL_NAMES = [
  'board_snapshot',
  'next_task',
  'claim_task',
  'heartbeat',
  'post_progress',
  'comment',
  'request_review',
  'complete_task',
  'release_task',
  'create_task',
  'propose_decision',
  'get_policy',
] as const;
