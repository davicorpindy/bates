import type { z } from 'zod';
import type {
  ActorContextSchema,
  ActorTypeSchema,
  AgentIdentitySchema,
  AgentInboxSchema,
  AgentRoleSchema,
  AgentStatusSchema,
  ArtifactSchema,
  AvatarConfigSchema,
  BoardMetaSchema,
  BoardSnapshotAgentSummarySchema,
  BoardSnapshotCardSummarySchema,
  BoardSnapshotInputSchema,
  BoardSnapshotOutputSchema,
  CardColumnSchema,
  CardCommentSchema,
  CardDependencySchema,
  CardSchema,
  CardWorkMetricsSchema,
  CardWorkSegmentKindSchema,
  CardWorkSegmentSchema,
  ClaimTaskInputSchema,
  ClaimTaskOutputSchema,
  ColumnCountsSchema,
  CommentInputSchema,
  CommentKindSchema,
  CommentOutputSchema,
  CompleteTaskInputSchema,
  CompleteTaskOutputSchema,
  CreateTaskInputSchema,
  CreateTaskOutputSchema,
  DecisionSchema,
  DecisionScopeSchema,
  DecisionStatusSchema,
  DepartmentSchema,
  EntityTypeSchema,
  EventRecordSchema,
  ExportHashRecordSchema,
  GetPolicyInputSchema,
  GetPolicyOutputSchema,
  GroupSchema,
  HeartbeatInputSchema,
  HeartbeatOutputSchema,
  IdempotencyRecordSchema,
  KanvasStateSchema,
  LeaseSchema,
  LeaseStatusSchema,
  MCP_TOOL_NAMES,
  ModelPolicySchema,
  NextTaskCandidateSchema,
  NextTaskInputSchema,
  NextTaskOutputSchema,
  PendingDecisionSummarySchema,
  PendingFeedbackCardSchema,
  PolicyRuleSummarySchema,
  PostProgressInputSchema,
  PostProgressOutputSchema,
  PrioritySchema,
  ProgressHintSchema,
  ProposeDecisionInputSchema,
  ProposeDecisionOutputSchema,
  ReceiptAttestationSchema,
  ReceiptSchema,
  ReceiptSubmissionSchema,
  ReceiptTrustPolicySchema,
  ReleaseBumpSchema,
  ReleaseSchema,
  ReleaseStatusSchema,
  ReleaseTaskInputSchema,
  ReleaseTaskOutputSchema,
  RemoteGitBoardConfigSchema,
  RequestReviewInputSchema,
  RequestReviewOutputSchema,
  ReviewDecisionSchema,
  ReviewVerdictSchema,
  RoomZoneSchema,
  SemverBumpSchema,
  TaskNoteKindSchema,
  TaskNoteSchema,
  VerificationModeSchema,
  WorkMetricsFilterSchema,
  WorkMetricsOutputSchema,
  WorkStateSchema,
  WorkflowStateSchema,
  YoloModeSchema,
  YoloRoleSchema,
} from './schemas.js';

export type CardColumn = z.infer<typeof CardColumnSchema>;
export type KanvasState = z.infer<typeof KanvasStateSchema>;
export type WorkflowState = z.infer<typeof WorkflowStateSchema>;
export type TaskNoteKind = z.infer<typeof TaskNoteKindSchema>;
export type YoloMode = z.infer<typeof YoloModeSchema>;
export type YoloRole = z.infer<typeof YoloRoleSchema>;
export type Priority = z.infer<typeof PrioritySchema>;
export type SemverBump = z.infer<typeof SemverBumpSchema>;
export type ActorType = z.infer<typeof ActorTypeSchema>;
export type ActorContext = z.infer<typeof ActorContextSchema>;
export type LeaseStatus = z.infer<typeof LeaseStatusSchema>;
export type VerificationMode = z.infer<typeof VerificationModeSchema>;
export type DecisionScope = z.infer<typeof DecisionScopeSchema>;
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;
export type ReleaseBump = z.infer<typeof ReleaseBumpSchema>;
export type ReleaseStatus = z.infer<typeof ReleaseStatusSchema>;
export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type AgentRole = z.infer<typeof AgentRoleSchema>;
export type WorkState = z.infer<typeof WorkStateSchema>;
export type CardWorkSegmentKind = z.infer<typeof CardWorkSegmentKindSchema>;
export type EntityType = z.infer<typeof EntityTypeSchema>;
export type CommentKind = z.infer<typeof CommentKindSchema>;
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export type Card = z.infer<typeof CardSchema>;
export type Group = z.infer<typeof GroupSchema>;
export type TaskNote = z.infer<typeof TaskNoteSchema>;
export type CardWorkSegment = z.infer<typeof CardWorkSegmentSchema>;
export type CardWorkMetrics = z.infer<typeof CardWorkMetricsSchema>;
export type WorkMetricsFilter = z.infer<typeof WorkMetricsFilterSchema>;
export type WorkMetricsOutput = z.infer<typeof WorkMetricsOutputSchema>;
export type PendingDecisionSummary = z.infer<typeof PendingDecisionSummarySchema>;
export type CardDependency = z.infer<typeof CardDependencySchema>;
export type Lease = z.infer<typeof LeaseSchema>;
export type ReceiptAttestation = z.infer<typeof ReceiptAttestationSchema>;
export type ReceiptTrustPolicy = z.infer<typeof ReceiptTrustPolicySchema>;
export type RemoteGitBoardConfig = z.infer<typeof RemoteGitBoardConfigSchema>;
export type ReceiptSubmission = z.infer<typeof ReceiptSubmissionSchema>;
export type Receipt = z.infer<typeof ReceiptSchema>;
export type Artifact = z.infer<typeof ArtifactSchema>;
export type EventRecord = z.infer<typeof EventRecordSchema>;
export type Decision = z.infer<typeof DecisionSchema>;
export type Release = z.infer<typeof ReleaseSchema>;
export type ModelPolicy = z.infer<typeof ModelPolicySchema>;
export type RoomZone = z.infer<typeof RoomZoneSchema>;
export type Department = z.infer<typeof DepartmentSchema>;
export type AvatarConfig = z.infer<typeof AvatarConfigSchema>;
export type AgentIdentity = z.infer<typeof AgentIdentitySchema>;
export type BoardMeta = z.infer<typeof BoardMetaSchema>;
export type ExportHashRecord = z.infer<typeof ExportHashRecordSchema>;
export type IdempotencyRecord = z.infer<typeof IdempotencyRecordSchema>;

export type ColumnCounts = z.infer<typeof ColumnCountsSchema>;
export type CardComment = z.infer<typeof CardCommentSchema>;
export type AgentInbox = z.infer<typeof AgentInboxSchema>;
export type ProgressHint = z.infer<typeof ProgressHintSchema>;
export type PendingFeedbackCard = z.infer<typeof PendingFeedbackCardSchema>;
export type BoardSnapshotInput = z.infer<typeof BoardSnapshotInputSchema>;
export type BoardSnapshotCardSummary = z.infer<typeof BoardSnapshotCardSummarySchema>;
export type BoardSnapshotAgentSummary = z.infer<typeof BoardSnapshotAgentSummarySchema>;
export type BoardSnapshotOutput = z.infer<typeof BoardSnapshotOutputSchema>;

export type NextTaskInput = z.infer<typeof NextTaskInputSchema>;
export type NextTaskCandidate = z.infer<typeof NextTaskCandidateSchema>;
export type NextTaskOutput = z.infer<typeof NextTaskOutputSchema>;

export type ClaimTaskInput = z.infer<typeof ClaimTaskInputSchema>;
export type ClaimTaskOutput = z.infer<typeof ClaimTaskOutputSchema>;

export type HeartbeatInput = z.infer<typeof HeartbeatInputSchema>;
export type HeartbeatOutput = z.infer<typeof HeartbeatOutputSchema>;

export type PostProgressInput = z.infer<typeof PostProgressInputSchema>;
export type PostProgressOutput = z.infer<typeof PostProgressOutputSchema>;

export type CommentInput = z.infer<typeof CommentInputSchema>;
export type CommentOutput = z.infer<typeof CommentOutputSchema>;

export type RequestReviewInput = z.infer<typeof RequestReviewInputSchema>;
export type RequestReviewOutput = z.infer<typeof RequestReviewOutputSchema>;

export type CompleteTaskInput = z.infer<typeof CompleteTaskInputSchema>;
export type CompleteTaskOutput = z.infer<typeof CompleteTaskOutputSchema>;

export type ReleaseTaskInput = z.infer<typeof ReleaseTaskInputSchema>;
export type ReleaseTaskOutput = z.infer<typeof ReleaseTaskOutputSchema>;

export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;
export type CreateTaskOutput = z.infer<typeof CreateTaskOutputSchema>;

export type ProposeDecisionInput = z.infer<typeof ProposeDecisionInputSchema>;
export type ProposeDecisionOutput = z.infer<typeof ProposeDecisionOutputSchema>;

export type GetPolicyInput = z.infer<typeof GetPolicyInputSchema>;
export type PolicyRuleSummary = z.infer<typeof PolicyRuleSummarySchema>;
export type GetPolicyOutput = z.infer<typeof GetPolicyOutputSchema>;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];
