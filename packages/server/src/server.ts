import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  ActorContextSchema,
  AgentRoleSchema,
  BatesError,
  BoardSnapshotInputSchema,
  CardColumnSchema,
  CommentKindSchema,
  DecisionStatusSchema,
  EntityTypeSchema,
  GroupPrefixSchema,
  PrioritySchema,
  ReceiptSubmissionSchema,
  SemverBumpSchema,
  TaskNoteKindSchema,
  WorkMetricsFilterSchema,
  WorkflowStateSchema,
  YoloModeSchema,
  computeDepartmentCapacities,
  errors,
  isBatesError,
  upsertDepartmentLimit,
  type ActorContext,
  type BatchProposeInput,
  type BoardSnapshotInput,
  type CardColumn,
  type CardComment,
  type CreateCardInput,
  type CreateGroupInput,
  type Decision,
  type DecisionStatus,
  type DepartmentCapacity,
  type EntityType,
  type EventRecord,
  type FinishTaskInput,
  type Group,
  type ListCardsFilter,
  type PathMapping,
  type ProposeTaskInput,
  type RemoteGitConfig,
  type Store,
  type TaskNoteKind,
  type UpdateCardInput,
  type UpdateGroupInput,
  type WorkMetricsFilter,
  type WorkMetricsOutput,
} from '@bates/core';
import {
  DEFAULT_CODEX_BUDGET_BYTES,
  INSTRUCTION_COMPRESSION_STYLES,
  compileHarnessContractMarkdown,
  compilePolicyFiles,
  resolveInstructionCompressionStyle,
  syncHarnessInstructionFiles,
  type CompiledPolicyBundle,
  type InstructionCompressionStyle,
} from '@bates/policy';
import {
  ReleaseExecutionActionsSchema,
  confirmAndShipRelease,
  executeReleaseActions,
  planReleaseExecution,
  proposeSemverRelease,
} from '@bates/release';
import { DEFAULT_MAX_ARTIFACT_BYTES } from './artifacts.js';
import {
  ProjectStoreManager,
  type McpHttpHandler,
  type ProjectContext,
  type ProjectMcpHandlerFactory,
} from './project-manager.js';
import {
  DEFAULT_BIND_HOST,
  createSessionCookieValue,
  formatSessionCookieHeader,
  generateBearerToken,
  injectLocalAuthBootstrapMeta,
  isLanOrPrivateHostname,
  isLoopbackBindHost,
  isLoopbackRemoteAddress,
  requiresBearerAuth,
  validateBearerToken,
  validateBindHost,
  validateHostHeader,
  validateLocalTokenSameOrigin,
  validateOriginHeader,
  verifySessionCookieHeader,
} from './security.js';
import type { SseHub } from './sse.js';

export type { McpHttpHandler, ProjectMcpHandlerFactory } from './project-manager.js';

export const DEFAULT_SERVER_VERSION = '0.1.0-dev' as const;
export const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_RECENT_EVENTS_LIMIT = 50;
export const MAX_RECENT_EVENTS_LIMIT = 200;

export interface HealthUpdateInfo {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  checked_at?: string | undefined;
  source?: 'cache' | 'network' | 'disabled' | 'error' | undefined;
}

export interface BatesServerOptions {
  store: Store;
  artifactsDir: string;
  host?: string | undefined;
  port?: number | undefined;
  allowNonLoopback?: boolean | undefined;
  bearerToken?: string | undefined;
  allowedHosts?: ReadonlyArray<string> | undefined;
  allowedOrigins?: ReadonlyArray<string> | undefined;
  trustProxy?: boolean | undefined;
  requireAuthRead?: boolean | undefined;
  keepaliveIntervalMs?: number | undefined;
  walPollIntervalMs?: number | undefined;
  leaseSweepIntervalMs?: number | undefined;
  maxBodyBytes?: number | undefined;
  maxArtifactBytes?: number | undefined;
  version?: string | undefined;
  uiBuildId?: string | undefined;
  onShutdown?: (() => void | Promise<void>) | undefined;
  getUpdateStatus?:
    | (() => Promise<HealthUpdateInfo | null> | HealthUpdateInfo | null)
    | undefined;
  defaultActor?: ActorContext | undefined;
  mcpHandler?: McpHttpHandler | undefined;
  mcpHandlerFactory?: ProjectMcpHandlerFactory | undefined;
  staticDir?: string | undefined;
  enableProjectRegistry?: boolean | undefined;
  projectsRegistryPath?: string | undefined;
  defaultProjectId?: string | undefined;
  defaultProjectName?: string | undefined;
  defaultRepoPath?: string | undefined;
  defaultDbPath?: string | undefined;
  pathMappings?: readonly PathMapping[] | undefined;
  workspaceRoots?: string[] | undefined;
  attestationSecret?: string | undefined;
  remoteGit?: RemoteGitConfig | undefined;
  qrHost?: string | undefined;
  qrProtocol?: 'http' | 'https' | undefined;
  qrHandoffTtlMs?: number | undefined;
}

export interface BatesServerAddress {
  host: string;
  port: number;
  url: string;
}

export interface QrHandoffResult {
  url: string;
  expires_at: string;
  host: string;
}

export interface BatesServer {
  readonly server: Server;
  readonly uiBuildId?: string | undefined;
  start(): Promise<BatesServerAddress>;
  stop(): Promise<void>;
  broadcastEvent(event: EventRecord): void;
  broadcastCustomEvent(eventType: string, payload: unknown): void;
  mintQrHandoff(overrides?: {
    host?: string | undefined;
    port?: number | undefined;
    protocol?: 'http' | 'https' | undefined;
    ttlSeconds?: number | undefined;
  }): QrHandoffResult;
  getPort(): number | null;
  getToken(): string;
}

const DEFAULT_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

const CompressionStyleSchema = z.enum(INSTRUCTION_COMPRESSION_STYLES);

const CreateCardBodySchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  column: CardColumnSchema.optional(),
  state: WorkflowStateSchema.optional(),
  priority: PrioritySchema.optional(),
  rank: z.string().min(1).optional(),
  department: z.string().min(1).nullable().optional(),
  repo: z.string().min(1).nullable().optional(),
  branch: z.string().min(1).nullable().optional(),
  worktree_path: z.string().min(1).nullable().optional(),
  pr_url: z.string().min(1).nullable().optional(),
  target_release: z.string().min(1).nullable().optional(),
  semver_bump: SemverBumpSchema.optional(),
  max_reclaims: z.number().int().min(0).optional(),
  tags: z.array(z.string().min(1)).optional(),
  requires_approval: z.boolean().optional(),
  metadata_json: z.string().optional(),
  depends_on: z.array(z.string().min(1)).optional(),
  group_id: z.string().min(1).nullable().optional(),
  group: z.string().min(1).optional(),
  display_seq: z.number().int().min(1).optional(),
  display_id: z.string().min(1).optional(),
  started_by: z.string().min(1).nullable().optional(),
  manual_order: z.number().int().optional(),
  yolo_mode: YoloModeSchema.optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const UpdateCardBodySchema = z.object({
  expected_version: z.number().int().min(1),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  column: CardColumnSchema.optional(),
  state: WorkflowStateSchema.optional(),
  priority: PrioritySchema.optional(),
  rank: z.string().min(1).optional(),
  department: z.string().min(1).nullable().optional(),
  repo: z.string().min(1).nullable().optional(),
  branch: z.string().min(1).nullable().optional(),
  worktree_path: z.string().min(1).nullable().optional(),
  pr_url: z.string().min(1).nullable().optional(),
  target_release: z.string().min(1).nullable().optional(),
  semver_bump: SemverBumpSchema.optional(),
  max_reclaims: z.number().int().min(0).optional(),
  tags: z.array(z.string().min(1)).optional(),
  requires_approval: z.boolean().optional(),
  metadata_json: z.string().optional(),
  group_id: z.string().min(1).nullable().optional(),
  started_by: z.string().min(1).nullable().optional(),
  manual_order: z.number().int().optional(),
  yolo_mode: YoloModeSchema.optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const CreateGroupBodySchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  prefix: GroupPrefixSchema,
  color: z.string().min(1).nullable().optional(),
  position: z.number().int().min(0).optional(),
  next_seq: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const UpdateGroupBodySchema = z.object({
  name: z.string().min(1).optional(),
  prefix: GroupPrefixSchema.optional(),
  color: z.string().min(1).nullable().optional(),
  position: z.number().int().min(0).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ReorderGroupCardsBodySchema = z.object({
  group_id: z.string().min(1).nullable().optional(),
  card_ids: z.array(z.string().min(1)),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ProposeTaskBodySchema = CreateCardBodySchema.omit({ column: true, state: true });

const BatchProposeBodySchema = z.object({
  groups: z.array(CreateGroupBodySchema.omit({ actor: true })).optional(),
  tasks: z.array(ProposeTaskBodySchema.omit({ actor: true })).min(1),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ApproveProposalBodySchema = z.object({
  expected_version: z.number().int().min(1).optional(),
  clear_requires_approval: z.boolean().optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ApproveAllProposalsBodySchema = z.object({
  group_id: z.string().min(1).optional(),
  clear_requires_approval: z.boolean().optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const WithdrawProposalBodySchema = z.object({
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const AskHumanBodySchema = z.object({
  question: z.string().min(1),
  asked_by: z.string().min(1).optional(),
  expected_version: z.number().int().min(1).optional(),
  lease_token: z.number().int().min(1).optional(),
  attachment_ids: z.array(z.string().min(1)).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const CreateTaskNoteBodySchema = z.object({
  id: z.string().min(1).optional(),
  kind: TaskNoteKindSchema.optional(),
  body: z.string().min(1),
  attachment_ids: z.array(z.string().min(1)).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const UpdateTaskNoteBodySchema = z.object({
  body: z.string().min(1),
  kind: TaskNoteKindSchema.optional(),
  attachment_ids: z.array(z.string().min(1)).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const DeleteTaskNoteBodySchema = z.object({
  actor: ActorContextSchema.optional(),
});

const SetYoloModeBodySchema = z.object({
  yolo_mode: YoloModeSchema,
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const FinishTaskBodySchema = z.object({
  summary: z.string().min(1).optional(),
  agent_id: z.string().min(1).optional(),
  session_id: z.string().min(1).optional(),
  lease_token: z.number().int().min(1).optional(),
  agent_model: z.string().min(1).optional(),
  role: AgentRoleSchema.optional(),
  harness: z.string().min(1).optional(),
  expected_version: z.number().int().min(1).optional(),
  pr_url: z.string().min(1).optional(),
  receipt: ReceiptSubmissionSchema.optional(),
  artifact_ids: z.array(z.string().min(1)).optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  target_column: z.enum(['review', 'done']).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const AddDependencyBodySchema = z.object({
  depends_on_id: z.string().min(1),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const DeleteDependencyBodySchema = z.object({
  actor: ActorContextSchema.optional(),
});

const CreateCommentBodySchema = z.object({
  body: z.string().min(1),
  kind: CommentKindSchema.optional(),
  artifact_ids: z.array(z.string().min(1)).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const SendBackFeedbackBodySchema = z.object({
  body: z.string().min(1),
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ReviewCardBodySchema = z.object({
  decision: z.enum(['approve', 'deny']),
  note: z.string().optional(),
  release_lease: z.boolean().optional(),
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ReleaseCardBodySchema = z.object({
  target_column: z.enum(['backlog', 'ready', 'blocked']).optional(),
  reason: z.string().optional(),
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const PostArtifactBodySchema = z.object({
  card_id: z.string().min(1),
  agent_id: z.string().min(1),
  kind: z.string().min(1),
  mime_type: z.string().min(1),
  label: z.string().min(1).nullable().optional(),
  content_base64: z.string(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ListCardsQuerySchema = z.object({
  column: CardColumnSchema.optional(),
  columns: z.array(CardColumnSchema).optional(),
  department: z.string().min(1).optional(),
  repo: z.string().min(1).optional(),
  target_release: z.string().min(1).optional(),
  priority: PrioritySchema.optional(),
  group_id: z.string().min(1).nullable().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const DecisionActionBodySchema = z.object({
  expected_version: z.number().int().min(1),
  actor: ActorContextSchema.optional(),
});

const ProposeReleaseBodySchema = z.object({
  target_release: z.string().min(1),
  current_version: z.string().min(1),
  theme: z.string().optional(),
  release_id: z.string().min(1).optional(),
  pre_one_zero: z.boolean().optional(),
  allow_major_one_zero: z.boolean().optional(),
  preserve_dev: z.boolean().optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
});

const ShipReleaseBodySchema = z.object({
  tag_name: z.string().min(1).optional(),
  confirmed_at: z.string().min(1).optional(),
  idempotency_key: z.string().min(1).optional(),
  actor: ActorContextSchema.optional(),
  actions: ReleaseExecutionActionsSchema.optional(),
});

const DryRunReleaseBodySchema = z.object({
  actions: ReleaseExecutionActionsSchema.optional(),
});

const RegisterProjectBodySchema = z.object({
  repo_path: z.string().min(1),
  name: z.string().min(1).optional(),
  db_path: z.string().min(1).optional(),
  artifacts_dir: z.string().min(1).optional(),
  auto_init: z.boolean().optional(),
  activate: z.boolean().optional(),
});

const SwitchProjectBodySchema = z.object({
  project_id: z.string().min(1),
});

const RenameProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
});

const RetireAgentBodySchema = z.object({
  actor: ActorContextSchema.optional(),
});

const UpdateDepartmentBodySchema = z.object({
  wip_limit: z.number().int().min(0),
  name: z.string().trim().min(1).max(120).optional(),
  hue: z.string().trim().min(1).max(64).optional(),
  actor: ActorContextSchema.optional(),
});

const BulkUpdateDepartmentsBodySchema = z.object({
  wip_limit: z.number().int().min(0),
  department_ids: z.array(z.string().trim().min(1)).optional(),
  actor: ActorContextSchema.optional(),
});

const QrHandoffBodySchema = z.object({
  host: z.string().trim().min(1).max(253).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  protocol: z.enum(['http', 'https']).optional(),
  ttl_seconds: z.number().int().min(10).max(900).optional(),
});

const DEFAULT_QR_HANDOFF_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_QR_HANDOFFS = 1000;

function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && (parts[1] ?? -1) >= 64 && (parts[1] ?? -1) <= 127;
}

function discoverBestNetworkIpv4(): string | null {
  try {
    const interfaces = os.networkInterfaces();
    let fallbackLan: string | null = null;
    for (const entries of Object.values(interfaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.family !== 'IPv4' || entry.internal) continue;
        if (isTailscaleIpv4(entry.address)) {
          return entry.address;
        }
        if (fallbackLan === null && isLanOrPrivateHostname(entry.address)) {
          fallbackLan = entry.address;
        }
      }
    }
    return fallbackLan;
  } catch {
    return null;
  }
}

function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

interface PolicyCompressionComparisonItem {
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

function compilePolicyPreviewBundle(
  activeDecisions: ReadonlyArray<Decision>,
  style: InstructionCompressionStyle,
): { compiled: CompiledPolicyBundle; overBudget: boolean } {
  try {
    const compiled = compilePolicyFiles(activeDecisions, {
      compressionStyle: style,
    });
    return {
      compiled,
      overBudget: compiled.bytesUsed > compiled.budgetBytes,
    };
  } catch (error) {
    if (isBatesError(error) && error.code === 'POLICY_DENIED') {
      const compiled = compilePolicyFiles(activeDecisions, {
        compressionStyle: style,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      return {
        compiled: {
          ...compiled,
          budgetBytes: DEFAULT_CODEX_BUDGET_BYTES,
        },
        overBudget: compiled.bytesUsed > DEFAULT_CODEX_BUDGET_BYTES,
      };
    }
    throw error;
  }
}

function buildPolicyCompressionComparison(
  activeDecisions: ReadonlyArray<Decision>,
  style: InstructionCompressionStyle,
): {
  comparison: PolicyCompressionComparisonItem;
  compiled: CompiledPolicyBundle;
  overBudget: boolean;
} {
  const { compiled, overBudget } = compilePolicyPreviewBundle(activeDecisions, style);
  const agentsMetrics = compiled.compression.byFile['AGENTS.md'];
  return {
    comparison: {
      style,
      rawBytes: agentsMetrics.rawBytes,
      compressedBytes: agentsMetrics.compressedBytes,
      savedBytes: agentsMetrics.savedBytes,
      estimatedRawTokens: agentsMetrics.estimatedRawTokens,
      estimatedCompressedTokens: agentsMetrics.estimatedCompressedTokens,
      savedTokens: agentsMetrics.savedTokens,
      savingsPercent: agentsMetrics.savingsPercent,
      bytesUsed: compiled.bytesUsed,
      budgetBytes: compiled.budgetBytes,
      overBudget,
    },
    compiled,
    overBudget,
  };
}

function buildPolicyCompressionTelemetry(activeDecisions: ReadonlyArray<Decision>): {
  compiled_preview_bytes: number;
  budget_bytes: number;
  compression: {
    style: InstructionCompressionStyle;
    rawBytes: number;
    compressedBytes: number;
    savedBytes: number;
    estimatedRawTokens: number;
    estimatedCompressedTokens: number;
    savedTokens: number;
    savingsPercent: number;
    comparisons: PolicyCompressionComparisonItem[];
  };
} {
  const activeStyle = resolveInstructionCompressionStyle(activeDecisions);
  const entries = INSTRUCTION_COMPRESSION_STYLES.map((style) =>
    buildPolicyCompressionComparison(activeDecisions, style),
  );
  const activeEntry =
    entries.find((entry) => entry.comparison.style === activeStyle) ?? entries[0]!;
  const active = activeEntry.comparison;

  return {
    compiled_preview_bytes: active.bytesUsed,
    budget_bytes: active.budgetBytes,
    compression: {
      style: activeStyle,
      rawBytes: active.rawBytes,
      compressedBytes: active.compressedBytes,
      savedBytes: active.savedBytes,
      estimatedRawTokens: active.estimatedRawTokens,
      estimatedCompressedTokens: active.estimatedCompressedTokens,
      savedTokens: active.savedTokens,
      savingsPercent: active.savingsPercent,
      comparisons: entries.map((entry) => entry.comparison),
    },
  };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(body, 'utf8')));
  res.end(body);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) {
      res.end();
    }
    return;
  }
  if (isBatesError(error)) {
    sendJson(res, error.statusCode, error.toJSON());
    return;
  }
  const message = error instanceof Error ? error.message : 'Internal server error';
  sendJson(res, 500, {
    error: {
      code: 'INTERNAL_ERROR',
      message,
      statusCode: 500,
    },
  });
}

function decodePathParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw errors.validation(`Invalid URL-encoded path segment "${raw}"`);
  }
}

function parseOptionalIntParam(
  value: string | null,
  field: string,
): number | undefined {
  if (value === null || value.trim().length === 0) {
    return undefined;
  }
  if (!/^-?\d+$/.test(value.trim())) {
    throw errors.validation(`Query parameter "${field}" must be an integer`, {
      field,
      value,
    });
  }
  return Number(value.trim());
}

function parseOptionalBoolParam(
  value: string | null,
  field: string,
): boolean | undefined {
  if (value === null || value.trim().length === 0) {
    return undefined;
  }
  const lower = value.trim().toLowerCase();
  if (lower === 'true' || lower === '1') {
    return true;
  }
  if (lower === 'false' || lower === '0') {
    return false;
  }
  throw errors.validation(`Query parameter "${field}" must be a boolean`, {
    field,
    value,
  });
}

function normalizeOptionalParam(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRecentEventsLimit(value: string | null, field = 'limit'): number {
  const parsed = parseOptionalIntParam(value, field);
  if (parsed === undefined) {
    return DEFAULT_RECENT_EVENTS_LIMIT;
  }
  if (parsed < 1) {
    throw errors.validation(`Query parameter "${field}" must be >= 1`, {
      field,
      value: parsed,
    });
  }
  return Math.min(parsed, MAX_RECENT_EVENTS_LIMIT);
}

function shouldServeEventsAsJson(req: IncomingMessage, requestUrl: URL): boolean {
  if (
    requestUrl.searchParams.has('limit') ||
    requestUrl.searchParams.get('format')?.trim().toLowerCase() === 'json'
  ) {
    return true;
  }
  const acceptHeader = (req.headers.accept ?? '').toLowerCase();
  const prefersJson =
    acceptHeader.includes('application/json') &&
    !acceptHeader.includes('text/event-stream');
  return (
    prefersJson &&
    req.headers['last-event-id'] === undefined &&
    !requestUrl.searchParams.has('since_seq')
  );
}

async function fetchRecentEvents(
  store: Store,
  options: {
    limit: number;
    sinceSeq?: number | undefined;
    entityType?: EntityType | undefined;
    entityId?: string | undefined;
    eventType?: string | undefined;
  },
): Promise<{ events: EventRecord[]; latest_event_seq: number }> {
  const effectiveLimit = Math.min(
    Math.max(options.limit, 1),
    MAX_RECENT_EVENTS_LIMIT,
  );
  const latestSeq = await store.getLatestEventSeq();

  if (options.sinceSeq !== undefined) {
    const events = await store.listEvents({
      since_seq: options.sinceSeq,
      ...(options.entityType !== undefined ? { entity_type: options.entityType } : {}),
      ...(options.entityId !== undefined ? { entity_id: options.entityId } : {}),
      ...(options.eventType !== undefined ? { event_type: options.eventType } : {}),
      limit: effectiveLimit,
    });
    return {
      events: [...events].sort((a, b) => b.seq - a.seq),
      latest_event_seq: latestSeq,
    };
  }

  if (
    options.entityType !== undefined ||
    options.entityId !== undefined ||
    options.eventType !== undefined
  ) {
    const filtered = await store.listEvents({
      ...(options.entityType !== undefined ? { entity_type: options.entityType } : {}),
      ...(options.entityId !== undefined ? { entity_id: options.entityId } : {}),
      ...(options.eventType !== undefined ? { event_type: options.eventType } : {}),
    });
    return {
      events: [...filtered].sort((a, b) => b.seq - a.seq).slice(0, effectiveLimit),
      latest_event_seq: latestSeq,
    };
  }

  if (latestSeq === 0) {
    return { events: [], latest_event_seq: 0 };
  }

  const startSince = Math.max(0, latestSeq - effectiveLimit);
  let recent = await store.listEventsSince(startSince);
  if (recent.length < effectiveLimit && startSince > 0) {
    recent = await store.listEvents();
  }
  return {
    events: [...recent].sort((a, b) => b.seq - a.seq).slice(0, effectiveLimit),
    latest_event_seq: latestSeq,
  };
}

interface WorkHoursMetricsResponse extends WorkMetricsOutput {
  summary: {
    total_elapsed_ms: number;
    total_active_work_ms: number;
    total_waiting_ms: number;
    card_count: number;
  };
}

async function computeWorkHoursMetrics(
  store: Store,
  filter: WorkMetricsFilter,
  targetRelease?: string,
): Promise<WorkHoursMetricsResponse> {
  if (typeof store.getWorkMetrics !== 'function') {
    return {
      cards: [],
      totals: {
        card_count: 0,
        completed_count: 0,
        elapsed_ms: 0,
        active_work_ms: 0,
        waiting_ms: 0,
        avg_elapsed_ms: null,
        avg_active_work_ms: null,
      },
      summary: {
        total_elapsed_ms: 0,
        total_active_work_ms: 0,
        total_waiting_ms: 0,
        card_count: 0,
      },
    };
  }

  const storeFilter =
    targetRelease !== undefined
      ? ({ ...filter, target_release: targetRelease } as WorkMetricsFilter)
      : filter;
  const raw = await store.getWorkMetrics(storeFilter);

  if (targetRelease === undefined) {
    return {
      ...raw,
      summary: {
        total_elapsed_ms: raw.totals.elapsed_ms,
        total_active_work_ms: raw.totals.active_work_ms,
        total_waiting_ms: raw.totals.waiting_ms,
        card_count: raw.totals.card_count,
      },
    };
  }

  const matchingCards = await store.listCards({
    target_release: targetRelease,
    ...(filter.department !== undefined ? { department: filter.department } : {}),
    ...(filter.repo !== undefined ? { repo: filter.repo } : {}),
    ...(filter.column !== undefined ? { column: filter.column } : {}),
  });
  const matchingIds = new Set(matchingCards.map((c) => c.id));
  const cards = raw.cards.filter((c) => matchingIds.has(c.card_id));

  let elapsedMs = 0;
  let activeWorkMs = 0;
  let waitingMs = 0;
  let completedCount = 0;
  let elapsedSampleCount = 0;
  let activeSampleCount = 0;

  for (const card of cards) {
    if (card.completed_at !== null) {
      completedCount += 1;
    }
    if (card.elapsed_ms !== null) {
      elapsedMs += card.elapsed_ms;
      elapsedSampleCount += 1;
    }
    if (card.started_at !== null || card.segments.length > 0) {
      activeSampleCount += 1;
    }
    activeWorkMs += card.active_work_ms;
    waitingMs += card.waiting_ms;
  }

  return {
    cards,
    totals: {
      card_count: cards.length,
      completed_count: completedCount,
      elapsed_ms: elapsedMs,
      active_work_ms: activeWorkMs,
      waiting_ms: waitingMs,
      avg_elapsed_ms:
        elapsedSampleCount > 0 ? Math.round(elapsedMs / elapsedSampleCount) : null,
      avg_active_work_ms:
        activeSampleCount > 0 ? Math.round(activeWorkMs / activeSampleCount) : null,
    },
    summary: {
      total_elapsed_ms: elapsedMs,
      total_active_work_ms: activeWorkMs,
      total_waiting_ms: waitingMs,
      card_count: cards.length,
    },
  };
}

function parseOptionalColumnsParam(searchParams: URLSearchParams): string[] | undefined {
  const values = searchParams.getAll('columns');
  if (values.length === 0) {
    return undefined;
  }
  const split = values
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  return split.length > 0 ? split : undefined;
}

async function readJsonBody(
  req: IncomingMessage,
  maxBodyBytes: number,
  allowEmpty = false,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBodyBytes) {
      throw errors.validation(
        `Request body exceeds maximum size of ${String(maxBodyBytes)} bytes`,
        { max_bytes: maxBodyBytes },
      );
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    if (allowEmpty) {
      return {};
    }
    throw errors.validation('Request body must be a JSON object');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw errors.validation('Malformed JSON request body');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw errors.validation('Request body must be a JSON object');
  }

  return parsed as Record<string, unknown>;
}

function decodeBase64Capped(contentBase64: string, maxBytes: number): Buffer {
  const cleaned = contentBase64.replace(/\s+/g, '');
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw errors.validation('Invalid base64 encoding in content_base64');
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedBytes = (cleaned.length / 4) * 3 - padding;
  if (estimatedBytes > maxBytes) {
    throw errors.validation(
      `Decoded artifact size (${String(estimatedBytes)} bytes) exceeds limit (${String(maxBytes)} bytes)`,
      { byte_size: estimatedBytes, max_bytes: maxBytes },
    );
  }
  const data = Buffer.from(cleaned, 'base64');
  if (data.byteLength > maxBytes) {
    throw errors.validation(
      `Decoded artifact size (${String(data.byteLength)} bytes) exceeds limit (${String(maxBytes)} bytes)`,
      { byte_size: data.byteLength, max_bytes: maxBytes },
    );
  }
  return data;
}

function formatZodIssues(err: z.ZodError): Record<string, unknown> {
  return {
    issues: err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

function getStaticMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isWithinOrSameDir(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

async function tryServeStaticSpa(
  req: IncomingMessage,
  res: ServerResponse,
  method: 'GET' | 'HEAD',
  staticDir: string,
  bearerToken: string,
  allowTokenBootstrap: boolean,
): Promise<boolean> {
  if (staticDir.trim().length === 0) {
    return false;
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(path.resolve(staticDir));
    const rootStat = await fs.stat(realRoot);
    if (!rootStat.isDirectory()) {
      return false;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    throw error;
  }

  const rawTarget = req.url ?? '/';
  const queryIdx = rawTarget.indexOf('?');
  const rawPath = queryIdx === -1 ? rawTarget : rawTarget.slice(0, queryIdx);

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    throw errors.validation('Invalid URL-encoded static path');
  }

  if (decodedPath.includes('\0')) {
    throw errors.forbiddenOrigin('Invalid null byte in static path');
  }

  if (
    rawPath.split(/[/\\]/).some((seg) => seg === '..') ||
    decodedPath.split(/[/\\]/).some((seg) => seg === '..')
  ) {
    throw errors.forbiddenOrigin('Path traversal outside staticDir is forbidden');
  }

  const relPath = decodedPath.replace(/^[/\\]+/, '');

  const serveFileIfValid = async (candidatePath: string): Promise<boolean> => {
    if (!isWithinOrSameDir(realRoot, candidatePath)) {
      throw errors.forbiddenOrigin('Static path escapes staticDir');
    }

    let realTarget: string;
    try {
      realTarget = await fs.realpath(candidatePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return false;
      }
      throw error;
    }

    if (!isWithinOrSameDir(realRoot, realTarget) || realTarget === realRoot) {
      throw errors.forbiddenOrigin('Static file resolves outside staticDir');
    }

    const stat = await fs.stat(realTarget);
    if (!stat.isFile()) {
      return false;
    }

    const isRootIndexHtml = path.relative(realRoot, realTarget) === 'index.html';
    const rawData = await fs.readFile(realTarget);
    const data =
      isRootIndexHtml && allowTokenBootstrap
        ? Buffer.from(
            injectLocalAuthBootstrapMeta(rawData.toString('utf8'), bearerToken),
            'utf8',
          )
        : rawData;
    res.statusCode = 200;
    res.setHeader('Content-Type', getStaticMimeType(realTarget));
    res.setHeader('Content-Length', String(data.byteLength));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (isRootIndexHtml) {
      res.setHeader('Cache-Control', 'no-store');
    }
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
    return true;
  };

  if (relPath.length > 0) {
    const directCandidate = path.resolve(realRoot, relPath);
    if (await serveFileIfValid(directCandidate)) {
      return true;
    }
    if (path.extname(relPath) !== '') {
      return false;
    }
  }

  const indexCandidate = path.resolve(realRoot, 'index.html');
  return serveFileIfValid(indexCandidate);
}

/**
 * Computes a short deterministic build ID from `<staticDir>/index.html`, or
 * returns `undefined` when `staticDir` is unset or unreadable.
 */
export function resolveStaticUiBuildId(staticDir?: string): string | undefined {
  if (staticDir === undefined || staticDir.trim().length === 0) {
    return undefined;
  }
  try {
    const indexHtmlPath = path.join(path.resolve(staticDir), 'index.html');
    const content = fsSync.readFileSync(indexHtmlPath);
    return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

async function broadcastEventsSince(
  ctx: ProjectContext,
  seqBefore: number,
  upToSeq?: number,
): Promise<void> {
  const newEvents = await ctx.store.listEventsSince(seqBefore);
  for (const event of newEvents) {
    if (upToSeq === undefined || event.seq <= upToSeq) {
      ctx.sseHub.broadcast(event);
    }
  }
}

function broadcastEventList(ctx: ProjectContext, events: ReadonlyArray<EventRecord>): void {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  for (const event of sorted) {
    ctx.sseHub.broadcast(event);
  }
}

function requireStoreMethod<K extends keyof Store>(
  store: Store,
  methodName: K,
): NonNullable<Store[K]> {
  const fn = store[methodName];
  if (typeof fn !== 'function') {
    throw errors.validation(`Store method "${String(methodName)}" is not supported by this backend`);
  }
  return fn.bind(store) as NonNullable<Store[K]>;
}

/**
 * Creates the local `127.0.0.1` Bates HTTP + SSE server with strict Host/Origin
 * DNS-rebinding guards, Bearer token auth on mutating `/api/*` and `/mcp` routes,
 * and a content-addressed local artifact store.
 */
export function createBatesServer(
  options: BatesServerOptions,
): BatesServer {
  const bindHost = validateBindHost(
    options.host ?? DEFAULT_BIND_HOST,
    options.allowNonLoopback ?? false,
  );
  const requestedPort = options.port ?? 0;
  const token =
    options.bearerToken !== undefined && options.bearerToken.length > 0
      ? options.bearerToken
      : generateBearerToken();
  const maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const serverVersion = options.version ?? DEFAULT_SERVER_VERSION;
  const explicitUiBuildId = options.uiBuildId?.trim();
  const effectiveUiBuildId =
    explicitUiBuildId && explicitUiBuildId.length > 0
      ? explicitUiBuildId
      : resolveStaticUiBuildId(options.staticDir);
  const defaultActor = options.defaultActor ?? DEFAULT_OPERATOR_ACTOR;

  const projectManager = new ProjectStoreManager({
    store: options.store,
    artifactsDir: options.artifactsDir,
    maxArtifactBytes,
    keepaliveIntervalMs: options.keepaliveIntervalMs,
    walPollIntervalMs: options.walPollIntervalMs,
    leaseSweepIntervalMs: options.leaseSweepIntervalMs,
    serverVersion: options.version,
    uiBuildId: effectiveUiBuildId,
    defaultActor,
    enableProjectRegistry: options.enableProjectRegistry,
    projectsRegistryPath: options.projectsRegistryPath,
    defaultProjectId: options.defaultProjectId,
    defaultProjectName: options.defaultProjectName,
    defaultRepoPath: options.defaultRepoPath,
    defaultDbPath: options.defaultDbPath,
    mcpHandler: options.mcpHandler,
    mcpHandlerFactory: options.mcpHandlerFactory,
    pathMappings: options.pathMappings,
    workspaceRoots: options.workspaceRoots,
    attestationSecret: options.attestationSecret,
    remoteGit: options.remoteGit,
  });

  let boundPort: number | null = null;
  let started = false;
  let shutdownTriggered = false;
  const qrHandoffs = new Map<string, { expiresAtMs: number; consumed: boolean }>();

  const pruneQrHandoffs = (nowMs: number) => {
    for (const [key, entry] of qrHandoffs) {
      if (entry.expiresAtMs <= nowMs) {
        qrHandoffs.delete(key);
      }
    }
    while (qrHandoffs.size >= MAX_PENDING_QR_HANDOFFS) {
      const oldestKey = qrHandoffs.keys().next().value;
      if (oldestKey === undefined) break;
      qrHandoffs.delete(oldestKey);
    }
  };

  const resolveQrTargetHost = (
    requestedHost: string | undefined,
    fallbackHostname?: string,
  ): string => {
    if (requestedHost !== undefined) {
      const trimmed = requestedHost.trim();
      if (trimmed.length === 0 || /[\s/\\@?#]/.test(trimmed)) {
        throw errors.validation(`Invalid QR handoff host "${requestedHost}"`);
      }
      if (
        options.allowedHosts &&
        options.allowedHosts.length > 0 &&
        !isLoopbackBindHost(trimmed) &&
        !options.allowedHosts.some((h) => h.trim().toLowerCase() === trimmed.toLowerCase()) &&
        !isLanOrPrivateHostname(trimmed)
      ) {
        throw errors.forbiddenOrigin(
          `Host "${trimmed}" is not permitted by allowedHosts`,
          { host: trimmed },
        );
      }
      return trimmed;
    }

    const configured = options.qrHost?.trim();
    if (configured && configured.length > 0) {
      return configured;
    }

    if (options.allowedHosts) {
      for (const candidate of options.allowedHosts) {
        const trimmed = candidate.trim();
        if (
          trimmed.length > 0 &&
          trimmed.toLowerCase() !== 'lan' &&
          !trimmed.startsWith('*.') &&
          !isLoopbackBindHost(trimmed)
        ) {
          return trimmed;
        }
      }
    }

    const networkIpv4 = discoverBestNetworkIpv4();
    if (networkIpv4) {
      return networkIpv4;
    }

    if (
      bindHost !== '0.0.0.0' &&
      bindHost !== '::' &&
      !isLoopbackBindHost(bindHost)
    ) {
      return bindHost;
    }

    return fallbackHostname ?? '127.0.0.1';
  };

  const mintQrHandoffInternal = (overrides?: {
    host?: string | undefined;
    port?: number | undefined;
    protocol?: 'http' | 'https' | undefined;
    ttlSeconds?: number | undefined;
    fallbackHostname?: string | undefined;
  }): QrHandoffResult => {
    const nowMs = Date.now();
    pruneQrHandoffs(nowMs);
    const defaultTtlMs =
      options.qrHandoffTtlMs !== undefined && options.qrHandoffTtlMs > 0
        ? options.qrHandoffTtlMs
        : DEFAULT_QR_HANDOFF_TTL_MS;
    const ttlMs =
      overrides?.ttlSeconds !== undefined
        ? overrides.ttlSeconds * 1000
        : defaultTtlMs;
    const expiresAtMs = nowMs + ttlMs;
    const targetHost = resolveQrTargetHost(overrides?.host, overrides?.fallbackHostname);
    const targetPort = overrides?.port ?? boundPort ?? requestedPort;
    const protocol = overrides?.protocol ?? options.qrProtocol ?? 'http';
    const rawCode = crypto.randomBytes(24).toString('base64url');
    const codeHash = crypto.createHash('sha256').update(rawCode, 'utf8').digest('hex');
    qrHandoffs.set(codeHash, { expiresAtMs, consumed: false });

    const defaultPort = protocol === 'https' ? 443 : 80;
    const portSuffix =
      targetPort > 0 && targetPort !== defaultPort ? `:${String(targetPort)}` : '';
    const url = `${protocol}://${formatHostForUrl(targetHost)}${portSuffix}/auth/qr?code=${encodeURIComponent(rawCode)}`;
    return {
      url,
      expires_at: new Date(expiresAtMs).toISOString(),
      host: targetHost,
    };
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    // 1. Strict DNS-rebinding & CSRF guards on EVERY incoming request
    const hasHostedNetworkMode = Boolean(
      options.allowNonLoopback ||
        options.trustProxy ||
        (options.allowedHosts && options.allowedHosts.length > 0),
    );
    const allowedPorts =
      !hasHostedNetworkMode && boundPort !== null ? [boundPort] : undefined;
    const parsedHost = validateHostHeader(
      req.headers.host,
      allowedPorts,
      options.allowedHosts,
    );

    const originHeader = req.headers.origin;
    validateOriginHeader(
      originHeader,
      method,
      options.allowedOrigins,
      options.allowedHosts,
      req.headers.host,
    );

    const hasProxyHeaders = Boolean(
      options.trustProxy &&
        (req.headers['x-forwarded-for'] !== undefined ||
          req.headers['x-forwarded-host'] !== undefined),
    );

    if (method === 'GET' && pathname === '/api/auth/local-token') {
      if (hasProxyHeaders) {
        throw errors.forbiddenOrigin(
          'Local token endpoint is forbidden for proxied requests',
          { proxied: true },
        );
      }
      validateLocalTokenSameOrigin({
        remoteAddress: req.socket?.remoteAddress,
        hostHeader: req.headers.host,
        originHeader,
        secFetchSiteHeader: req.headers['sec-fetch-site'],
        boundPort,
      });
      if (originHeader !== undefined) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { token });
      return;
    }

    if (originHeader !== undefined) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Last-Event-ID, X-Bates-Project, X-Bureauhaus-Project',
      );
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      );
    }

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    // 2. Bearer token / session cookie enforcement on /mcp and /api/* routes
    if (
      requiresBearerAuth(method, pathname, {
        requireAuthRead: options.requireAuthRead,
      })
    ) {
      const isReadMethod = method === 'GET' || method === 'HEAD';
      const isApiPath = pathname === '/api' || pathname.startsWith('/api/');
      if (options.requireAuthRead === true && isReadMethod && isApiPath) {
        if (!verifySessionCookieHeader(req.headers.cookie, token)) {
          validateBearerToken(req.headers.authorization, token);
        }
      } else {
        validateBearerToken(req.headers.authorization, token);
      }
    }

    // 3. Route dispatch
    if (pathname === '/api/auth/session' && (method === 'POST' || method === 'DELETE')) {
      const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
        .split(',')[0]
        ?.trim()
        .toLowerCase();
      const isHttps = Boolean(options.trustProxy && forwardedProto === 'https');
      const cookieHeader =
        method === 'POST'
          ? formatSessionCookieHeader(createSessionCookieValue(token), {
              secure: isHttps,
            })
          : formatSessionCookieHeader('', {
              secure: isHttps,
              maxAgeSeconds: 0,
            });
      res.setHeader('Set-Cookie', cookieHeader);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/qr-handoff') {
      if (
        !isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
        hasProxyHeaders ||
        !isLoopbackBindHost(parsedHost.hostname)
      ) {
        throw errors.forbiddenOrigin(
          'QR handoff creation is restricted to local loopback authenticated operators',
          { remote_address: req.socket?.remoteAddress ?? null },
        );
      }
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = QrHandoffBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid QR handoff payload',
          formatZodIssues(parsed.error),
        );
      }
      const result = mintQrHandoffInternal({
        host: parsed.data.host,
        port: parsed.data.port ?? parsedHost.port ?? undefined,
        protocol: parsed.data.protocol,
        ttlSeconds: parsed.data.ttl_seconds,
        fallbackHostname: parsedHost.hostname,
      });
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && (pathname === '/auth/qr' || pathname === '/api/auth/qr')) {
      const rawCode = requestUrl.searchParams.get('code')?.trim() ?? '';
      if (rawCode.length === 0) {
        throw errors.unauthorized('Missing QR handoff code');
      }
      const codeHash = crypto.createHash('sha256').update(rawCode, 'utf8').digest('hex');
      const entry = qrHandoffs.get(codeHash);
      if (!entry) {
        throw errors.unauthorized('Invalid QR handoff code');
      }
      if (entry.consumed) {
        throw new BatesError('UNAUTHORIZED', 'QR handoff code has already been used', {
          statusCode: 410,
        });
      }
      if (Date.now() > entry.expiresAtMs) {
        qrHandoffs.delete(codeHash);
        throw new BatesError('UNAUTHORIZED', 'QR handoff code has expired', {
          statusCode: 410,
        });
      }
      entry.consumed = true;

      const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
        .split(',')[0]
        ?.trim()
        .toLowerCase();
      const isHttps = Boolean(options.trustProxy && forwardedProto === 'https');
      const cookieHeader = formatSessionCookieHeader(createSessionCookieValue(token), {
        secure: isHttps,
        path: '/',
        sameSite: 'Lax',
        maxAgeSeconds: 60 * 60 * 24 * 7,
      });
      res.statusCode = 302;
      res.setHeader('Set-Cookie', cookieHeader);
      res.setHeader('Location', '/');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.end();
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
      let update: HealthUpdateInfo | null = null;
      if (options.getUpdateStatus) {
        try {
          update = await options.getUpdateStatus();
        } catch {
          update = null;
        }
      }
      const includeHostedHealth =
        Boolean(options.allowNonLoopback) ||
        !isLoopbackBindHost(bindHost) ||
        Boolean(options.requireAuthRead);
      const healthPayload = {
        ok: true,
        version: serverVersion,
        pid: process.pid,
        ...(effectiveUiBuildId ? { ui_build_id: effectiveUiBuildId } : {}),
        ...(update ? { update } : {}),
        ...(includeHostedHealth
          ? {
              hosted: {
                non_loopback: !isLoopbackBindHost(bindHost),
                require_auth_read: Boolean(options.requireAuthRead),
              },
            }
          : {}),
      };
      if (method === 'HEAD') {
        const body = JSON.stringify(healthPayload);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(Buffer.byteLength(body, 'utf8')));
        res.end();
        return;
      }
      sendJson(res, 200, healthPayload);
      return;
    }

    if (method === 'POST' && pathname === '/api/system/shutdown') {
      const restartingPayload = {
        reason: 'update',
        timestamp: new Date().toISOString(),
      };
      const seenHubs = new Set<SseHub>();
      for (const ctx of projectManager.listContexts()) {
        if (seenHubs.has(ctx.sseHub)) {
          continue;
        }
        seenHubs.add(ctx.sseHub);
        ctx.sseHub.broadcastCustomEvent('server.restarting', restartingPayload);
      }

      const onShutdown = options.onShutdown;
      if (onShutdown && !shutdownTriggered) {
        res.once('finish', () => {
          if (shutdownTriggered) {
            return;
          }
          shutdownTriggered = true;
          setImmediate(() => {
            try {
              void Promise.resolve(onShutdown()).catch(() => undefined);
            } catch {
              // Ignore synchronous errors thrown by shutdown hook
            }
          });
        });
      }

      sendJson(res, 200, {
        ok: true,
        shutting_down: true,
        pid: process.pid,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/projects') {
      const result = await projectManager.listProjects();
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/projects/discover') {
      const result = await projectManager.discoverProjects();
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/projects') {
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = RegisterProjectBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid register project payload',
          formatZodIssues(parsed.error),
        );
      }
      const result = await projectManager.addProject(parsed.data);
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/projects/switch') {
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = SwitchProjectBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid switch project payload',
          formatZodIssues(parsed.error),
        );
      }
      const result = await projectManager.switchProject(parsed.data.project_id);
      sendJson(res, 200, result);
      return;
    }

    const projectDetailsMatch = /^\/api\/projects\/([^/]+)\/details$/.exec(pathname);
    if (method === 'GET' && projectDetailsMatch && projectDetailsMatch[1]) {
      const projectId = decodePathParam(projectDetailsMatch[1]);
      const details = await projectManager.getProjectDetails(projectId);
      sendJson(res, 200, details);
      return;
    }

    const syncInstructionsMatch =
      /^\/api\/projects\/([^/]+)\/sync-instructions$/.exec(pathname);
    if (method === 'POST' && syncInstructionsMatch && syncInstructionsMatch[1]) {
      const projectId = decodePathParam(syncInstructionsMatch[1]);
      const result = await projectManager.syncProjectInstructions(projectId);
      sendJson(res, 200, result);
      return;
    }

    const closeProjectMatch = /^\/api\/projects\/([^/]+)\/close$/.exec(pathname);
    if (method === 'POST' && closeProjectMatch && closeProjectMatch[1]) {
      if (
        !isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
        hasProxyHeaders ||
        !isLoopbackBindHost(parsedHost.hostname)
      ) {
        throw errors.forbiddenOrigin(
          'Closing a board from tray is restricted to local loopback operators',
          { remote_address: req.socket?.remoteAddress ?? null },
        );
      }
      const projectId = decodePathParam(closeProjectMatch[1]);
      const result = await projectManager.closeProject(projectId);
      sendJson(res, 200, result);
      return;
    }

    const projectByIdMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
    if (method === 'PATCH' && projectByIdMatch && projectByIdMatch[1]) {
      const projectId = decodePathParam(projectByIdMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = RenameProjectBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid rename project payload',
          formatZodIssues(parsed.error),
        );
      }
      const result = await projectManager.renameProject(projectId, parsed.data.name);
      sendJson(res, 200, result);
      return;
    }

    if (method === 'DELETE' && projectByIdMatch && projectByIdMatch[1]) {
      const projectId = decodePathParam(projectByIdMatch[1]);
      const registry = await projectManager.removeProject(projectId);
      sendJson(res, 200, { registry });
      return;
    }

    if (method === 'GET' && pathname === '/api/board') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const groupIdParam = normalizeOptionalParam(requestUrl.searchParams.get('group_id'));
      const groupPrefixParam = normalizeOptionalParam(
        requestUrl.searchParams.get('group_prefix'),
      );
      const rawQuery = {
        department: requestUrl.searchParams.get('department') ?? undefined,
        repo: requestUrl.searchParams.get('repo') ?? undefined,
        columns: parseOptionalColumnsParam(requestUrl.searchParams),
        target_release: requestUrl.searchParams.get('target_release') ?? undefined,
        limit: parseOptionalIntParam(requestUrl.searchParams.get('limit'), 'limit'),
        max_tokens: parseOptionalIntParam(
          requestUrl.searchParams.get('max_tokens'),
          'max_tokens',
        ),
        include_done: parseOptionalBoolParam(
          requestUrl.searchParams.get('include_done'),
          'include_done',
        ),
      };
      const parsed = BoardSnapshotInputSchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw errors.validation('Invalid board snapshot query', formatZodIssues(parsed.error));
      }
      const groups: Group[] =
        typeof ctx.store.listGroups === 'function'
          ? await ctx.store.listGroups()
          : [];
      const dependencies = await ctx.store.listDependencies();

      let resolvedGroupFilter: string | null | undefined;
      if (groupIdParam !== undefined) {
        resolvedGroupFilter =
          groupIdParam === 'null' || groupIdParam === 'none' || groupIdParam === 'ungrouped'
            ? null
            : groupIdParam;
      } else if (groupPrefixParam !== undefined) {
        const upperPrefix = groupPrefixParam.toUpperCase();
        const matched = groups.find((g) => g.prefix.toUpperCase() === upperPrefix);
        resolvedGroupFilter = matched ? matched.id : '__missing_group__';
      }

      const snapshotInput: BoardSnapshotInput =
        resolvedGroupFilter !== undefined
          ? ({ ...parsed.data, limit: undefined } as BoardSnapshotInput)
          : (parsed.data as BoardSnapshotInput);
      const rawSnapshot = await ctx.store.getBoardSnapshot(snapshotInput);

      let snapshot = rawSnapshot;
      if (resolvedGroupFilter !== undefined) {
        const scopedCards = rawSnapshot.cards.filter(
          (c) => (c.group_id ?? null) === resolvedGroupFilter,
        );
        const limit = parsed.data.limit ?? scopedCards.length;
        const limitedCards = scopedCards.slice(0, limit);
        const scopedCounts: Record<CardColumn, number> = {
          backlog: 0,
          ready: 0,
          in_progress: 0,
          review: 0,
          blocked: 0,
          done: 0,
          archived: 0,
        };
        for (const c of scopedCards) {
          scopedCounts[c.column] += 1;
        }
        snapshot = {
          ...rawSnapshot,
          counts: scopedCounts,
          cards: limitedCards,
          ready_count: scopedCards.filter(
            (c) =>
              c.column === 'ready' &&
              c.active_lease_agent_id === null &&
              c.blocked_by.length === 0,
          ).length,
          truncated: rawSnapshot.truncated || scopedCards.length > limit,
        };
      }

      const eventsLimit = parseRecentEventsLimit(
        requestUrl.searchParams.get('events_limit'),
        'events_limit',
      );
      const [recent, departments] = await Promise.all([
        fetchRecentEvents(ctx.store, { limit: eventsLimit }),
        computeDepartmentCapacities(ctx.store),
      ]);
      sendJson(res, 200, {
        ...snapshot,
        groups,
        dependencies,
        departments,
        recent_events: recent.events,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/departments') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const departments = await computeDepartmentCapacities(ctx.store);
      sendJson(res, 200, { departments });
      return;
    }

    if (method === 'PATCH' && pathname === '/api/departments') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = BulkUpdateDepartmentsBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid bulk update departments payload',
          formatZodIssues(parsed.error),
        );
      }
      const targetIds =
        parsed.data.department_ids !== undefined
          ? Array.from(new Set(parsed.data.department_ids))
          : (await ctx.store.listDepartments()).map((d) => d.id);
      const effectiveActor = parsed.data.actor ?? defaultActor;
      const events: EventRecord[] = [];
      for (const deptId of targetIds) {
        const updated = await upsertDepartmentLimit(
          ctx.store,
          deptId,
          parsed.data.wip_limit,
          effectiveActor,
        );
        events.push(updated.event);
      }
      broadcastEventList(ctx, events);
      const departments: DepartmentCapacity[] = await computeDepartmentCapacities(ctx.store);
      sendJson(res, 200, { departments });
      return;
    }

    const departmentByIdMatch = /^\/api\/departments\/([^/]+)$/.exec(pathname);
    if (method === 'PATCH' && departmentByIdMatch && departmentByIdMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const departmentId = decodePathParam(departmentByIdMatch[1]).trim();
      if (departmentId.length === 0) {
        throw errors.validation('Department ID must be a non-empty string');
      }
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = UpdateDepartmentBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid update department payload',
          formatZodIssues(parsed.error),
        );
      }
      const { event } = await upsertDepartmentLimit(
        ctx.store,
        departmentId,
        parsed.data.wip_limit,
        parsed.data.actor ?? defaultActor,
        {
          name: parsed.data.name,
          hue: parsed.data.hue,
        },
      );
      ctx.sseHub.broadcast(event);
      const departments: DepartmentCapacity[] = await computeDepartmentCapacities(ctx.store);
      const department =
        departments.find((d) => d.id === departmentId) ??
        (await ctx.store.getDepartment(departmentId));
      sendJson(res, 200, { department, departments });
      return;
    }

    if (method === 'GET' && pathname === '/api/groups') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const groups =
        typeof ctx.store.listGroups === 'function'
          ? await ctx.store.listGroups()
          : [];
      sendJson(res, 200, { groups });
      return;
    }

    if (method === 'POST' && pathname === '/api/groups') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = CreateGroupBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid create group payload', formatZodIssues(parsed.error));
      }
      const createGroup = requireStoreMethod(ctx.store, 'createGroup');
      const { actor, ...groupInput } = parsed.data;
      const result = await createGroup(
        groupInput as CreateGroupInput,
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 201, result);
      return;
    }

    const groupReorderMatch = /^\/api\/groups\/([^/]+)\/reorder$/.exec(pathname);
    if (method === 'POST' && groupReorderMatch && groupReorderMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawGroupParam = decodePathParam(groupReorderMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = ReorderGroupCardsBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid reorder group cards payload',
          formatZodIssues(parsed.error),
        );
      }
      const reorderGroupCards = requireStoreMethod(ctx.store, 'reorderGroupCards');
      const targetGroupId =
        parsed.data.group_id !== undefined
          ? parsed.data.group_id
          : rawGroupParam === 'ungrouped' || rawGroupParam === 'null' || rawGroupParam === 'none'
            ? null
            : rawGroupParam;
      const result = await reorderGroupCards(
        {
          group_id: targetGroupId,
          card_ids: parsed.data.card_ids,
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        parsed.data.actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    const groupByIdMatch = /^\/api\/groups\/([^/]+)$/.exec(pathname);
    if (method === 'PATCH' && groupByIdMatch && groupByIdMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const groupId = decodePathParam(groupByIdMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = UpdateGroupBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid update group payload', formatZodIssues(parsed.error));
      }
      const updateGroup = requireStoreMethod(ctx.store, 'updateGroup');
      const { actor, ...groupPatch } = parsed.data;
      const result = await updateGroup(
        {
          ...(groupPatch as Omit<UpdateGroupInput, 'id'>),
          id: groupId,
        },
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/dependencies') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const dependencies = await ctx.store.listDependencies();
      sendJson(res, 200, { dependencies });
      return;
    }

    if (method === 'POST' && pathname === '/api/proposals') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = ProposeTaskBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid propose task payload', formatZodIssues(parsed.error));
      }
      const proposeTask = requireStoreMethod(ctx.store, 'proposeTask');
      const { actor, ...taskInput } = parsed.data;
      const result = await proposeTask(
        taskInput as ProposeTaskInput,
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/proposals/batch') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = BatchProposeBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid batch propose payload', formatZodIssues(parsed.error));
      }
      const batchPropose = requireStoreMethod(ctx.store, 'batchPropose');
      const { actor, ...batchInput } = parsed.data;
      const result = await batchPropose(
        batchInput as BatchProposeInput,
        actor ?? defaultActor,
      );
      broadcastEventList(ctx, result.events);
      sendJson(res, 201, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/proposals/approve-all') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = ApproveAllProposalsBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid approve-all proposals payload',
          formatZodIssues(parsed.error),
        );
      }
      const approveAllProposals = requireStoreMethod(ctx.store, 'approveAllProposals');
      const { actor, ...approveInput } = parsed.data;
      const result = await approveAllProposals(approveInput, actor ?? defaultActor);
      broadcastEventList(ctx, result.events);
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/metrics/work-hours') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawFilter = {
        card_id: normalizeOptionalParam(requestUrl.searchParams.get('card_id')),
        department: normalizeOptionalParam(requestUrl.searchParams.get('department')),
        repo: normalizeOptionalParam(requestUrl.searchParams.get('repo')),
        agent_id: normalizeOptionalParam(requestUrl.searchParams.get('agent_id')),
        column: normalizeOptionalParam(requestUrl.searchParams.get('column')),
      };
      const parsedFilter = WorkMetricsFilterSchema.safeParse(rawFilter);
      if (!parsedFilter.success) {
        throw errors.validation(
          'Invalid work-hours metrics query',
          formatZodIssues(parsedFilter.error),
        );
      }
      const targetRelease = normalizeOptionalParam(
        requestUrl.searchParams.get('target_release'),
      );
      const metrics = await computeWorkHoursMetrics(
        ctx.store,
        parsedFilter.data,
        targetRelease,
      );
      sendJson(res, 200, metrics);
      return;
    }

    if (method === 'GET' && pathname === '/api/cards') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawGroupId = requestUrl.searchParams.get('group_id');
      const parsedGroupId =
        rawGroupId === null
          ? undefined
          : rawGroupId === 'null' || rawGroupId === 'none' || rawGroupId === 'ungrouped'
            ? null
            : rawGroupId;
      const rawQuery = {
        column: requestUrl.searchParams.get('column') ?? undefined,
        columns: parseOptionalColumnsParam(requestUrl.searchParams),
        department: requestUrl.searchParams.get('department') ?? undefined,
        repo: requestUrl.searchParams.get('repo') ?? undefined,
        target_release: requestUrl.searchParams.get('target_release') ?? undefined,
        priority: requestUrl.searchParams.get('priority') ?? undefined,
        group_id: parsedGroupId,
        limit: parseOptionalIntParam(requestUrl.searchParams.get('limit'), 'limit'),
      };
      const parsed = ListCardsQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw errors.validation('Invalid list cards query', formatZodIssues(parsed.error));
      }
      const cards = await ctx.store.listCards(parsed.data as ListCardsFilter);
      sendJson(res, 200, cards);
      return;
    }

    if (method === 'POST' && pathname === '/api/cards') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = CreateCardBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid create card payload', formatZodIssues(parsed.error));
      }
      const { actor, ...cardInput } = parsed.data;
      const result = await ctx.store.createCard(
        cardInput as CreateCardInput,
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 201, result);
      return;
    }

    const receiptsMatch = /^\/api\/cards\/([^/]+)\/receipts$/.exec(pathname);
    if (method === 'GET' && receiptsMatch && receiptsMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(receiptsMatch[1]);
      const receipts = await ctx.store.listReceipts(cardId);
      sendJson(res, 200, receipts);
      return;
    }

    const cardArtifactsMatch = /^\/api\/cards\/([^/]+)\/artifacts$/.exec(pathname);
    if (method === 'GET' && cardArtifactsMatch && cardArtifactsMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(cardArtifactsMatch[1]);
      const artifacts = await ctx.store.listArtifacts(cardId);
      sendJson(res, 200, { artifacts });
      return;
    }

    const commentsMatch = /^\/api\/cards\/([^/]+)\/comments$/.exec(pathname);
    if (commentsMatch && commentsMatch[1]) {
      const cardId = decodePathParam(commentsMatch[1]);
      if (method === 'GET') {
        const ctx = await projectManager.resolveProjectContext(req, requestUrl);
        const sinceSeq = parseOptionalIntParam(
          requestUrl.searchParams.get('since_seq'),
          'since_seq',
        );
        if (sinceSeq !== undefined && sinceSeq < 0) {
          throw errors.validation('Query parameter "since_seq" must be >= 0', {
            since_seq: sinceSeq,
          });
        }
        await ctx.store.getCardOrThrow(cardId);
        const comments = await ctx.store.listCardComments(cardId, sinceSeq);
        sendJson(res, 200, { comments });
        return;
      }
      if (method === 'POST') {
        const ctx = await projectManager.resolveProjectContext(req, requestUrl);
        const rawBody = await readJsonBody(req, maxBodyBytes);
        const parsed = CreateCommentBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw errors.validation(
            'Invalid card comment payload',
            formatZodIssues(parsed.error),
          );
        }
        const effectiveActor = parsed.data.actor ?? defaultActor;
        const seqBefore = await ctx.store.getLatestEventSeq();
        const result = await ctx.store.commentOnCard(
          {
            card_id: cardId,
            body: parsed.data.body,
            ...(parsed.data.kind !== undefined ? { kind: parsed.data.kind } : {}),
            ...(parsed.data.artifact_ids !== undefined
              ? { artifact_ids: parsed.data.artifact_ids }
              : {}),
            ...(parsed.data.idempotency_key !== undefined
              ? { idempotency_key: parsed.data.idempotency_key }
              : {}),
          },
          effectiveActor,
        );
        await broadcastEventsSince(ctx, seqBefore, result.event_seq);
        const comment: CardComment = {
          id: result.event_id,
          card_id: result.card_id,
          author_type: effectiveActor.actor_type,
          author_id: effectiveActor.actor_id,
          body: parsed.data.body,
          kind: parsed.data.kind ?? 'note',
          event_seq: result.event_seq,
          created_at: result.created_at,
        };
        sendJson(res, 201, { ...result, comment });
        return;
      }
    }

    const feedbackMatch = /^\/api\/cards\/([^/]+)\/feedback$/.exec(pathname);
    if (method === 'POST' && feedbackMatch && feedbackMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(feedbackMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = SendBackFeedbackBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid card feedback payload',
          formatZodIssues(parsed.error),
        );
      }
      const effectiveActor = parsed.data.actor ?? defaultActor;
      const seqBefore = await ctx.store.getLatestEventSeq();
      const result = await ctx.store.sendBackWithFeedback(
        {
          card_id: cardId,
          body: parsed.data.body,
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        effectiveActor,
      );
      await broadcastEventsSince(ctx, seqBefore, result.event_seq);
      sendJson(res, 200, result);
      return;
    }

    const reviewMatch = /^\/api\/cards\/([^/]+)\/review$/.exec(pathname);
    if (method === 'POST' && reviewMatch && reviewMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(reviewMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = ReviewCardBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid card review payload',
          formatZodIssues(parsed.error),
        );
      }
      const effectiveActor = parsed.data.actor ?? defaultActor;
      const seqBefore = await ctx.store.getLatestEventSeq();
      const result = await ctx.store.reviewCard(
        {
          card_id: cardId,
          decision: parsed.data.decision,
          ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
          ...(parsed.data.release_lease !== undefined
            ? { release_lease: parsed.data.release_lease }
            : {}),
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        effectiveActor,
      );
      await broadcastEventsSince(ctx, seqBefore, result.event_seq);
      sendJson(res, 200, result);
      return;
    }

    const noteByIdMatch = /^\/api\/cards\/([^/]+)\/notes\/([^/]+)$/.exec(pathname);
    if (noteByIdMatch && noteByIdMatch[1] && noteByIdMatch[2]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(noteByIdMatch[1]);
      const noteId = decodePathParam(noteByIdMatch[2]);
      await ctx.store.getCardOrThrow(cardId);
      if (method === 'PATCH') {
        const rawBody = await readJsonBody(req, maxBodyBytes);
        const parsed = UpdateTaskNoteBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw errors.validation(
            'Invalid update task note payload',
            formatZodIssues(parsed.error),
          );
        }
        const updateTaskNote = requireStoreMethod(ctx.store, 'updateTaskNote');
        const listTaskNotes = requireStoreMethod(ctx.store, 'listTaskNotes');
        const existingNotes = await listTaskNotes(cardId);
        if (!existingNotes.some((n) => n.id === noteId)) {
          throw errors.notFound(`Task note not found on card '${cardId}': ${noteId}`, {
            card_id: cardId,
            note_id: noteId,
          });
        }
        const result = await updateTaskNote(
          {
            id: noteId,
            body: parsed.data.body,
            ...(parsed.data.kind !== undefined ? { kind: parsed.data.kind } : {}),
            ...(parsed.data.attachment_ids !== undefined
              ? { attachment_ids: parsed.data.attachment_ids }
              : {}),
            ...(parsed.data.idempotency_key !== undefined
              ? { idempotency_key: parsed.data.idempotency_key }
              : {}),
          },
          parsed.data.actor ?? defaultActor,
        );
        ctx.sseHub.broadcast(result.event);
        sendJson(res, 200, result);
        return;
      }
      if (method === 'DELETE') {
        const rawBody = await readJsonBody(req, maxBodyBytes, true);
        const parsed = DeleteTaskNoteBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw errors.validation(
            'Invalid delete task note payload',
            formatZodIssues(parsed.error),
          );
        }
        const deleteTaskNote = requireStoreMethod(ctx.store, 'deleteTaskNote');
        const listTaskNotes = requireStoreMethod(ctx.store, 'listTaskNotes');
        const existingNotes = await listTaskNotes(cardId);
        if (!existingNotes.some((n) => n.id === noteId)) {
          throw errors.notFound(`Task note not found on card '${cardId}': ${noteId}`, {
            card_id: cardId,
            note_id: noteId,
          });
        }
        const result = await deleteTaskNote(noteId, parsed.data.actor ?? defaultActor);
        ctx.sseHub.broadcast(result.event);
        sendJson(res, 200, result);
        return;
      }
    }

    const notesMatch = /^\/api\/cards\/([^/]+)\/notes$/.exec(pathname);
    if (notesMatch && notesMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(notesMatch[1]);
      if (method === 'GET') {
        const rawKind = normalizeOptionalParam(requestUrl.searchParams.get('kind'));
        let kind: TaskNoteKind | undefined;
        if (rawKind !== undefined) {
          const parsedKind = TaskNoteKindSchema.safeParse(rawKind);
          if (!parsedKind.success) {
            throw errors.validation(
              'Invalid task note kind query',
              formatZodIssues(parsedKind.error),
            );
          }
          kind = parsedKind.data;
        }
        const listTaskNotes = requireStoreMethod(ctx.store, 'listTaskNotes');
        const notes = await listTaskNotes(cardId, kind);
        sendJson(res, 200, { notes });
        return;
      }
      if (method === 'POST') {
        const rawBody = await readJsonBody(req, maxBodyBytes);
        const parsed = CreateTaskNoteBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw errors.validation(
            'Invalid create task note payload',
            formatZodIssues(parsed.error),
          );
        }
        const createTaskNote = requireStoreMethod(ctx.store, 'createTaskNote');
        const result = await createTaskNote(
          {
            card_id: cardId,
            body: parsed.data.body,
            ...(parsed.data.id !== undefined ? { id: parsed.data.id } : {}),
            ...(parsed.data.kind !== undefined ? { kind: parsed.data.kind } : {}),
            ...(parsed.data.attachment_ids !== undefined
              ? { attachment_ids: parsed.data.attachment_ids }
              : {}),
            ...(parsed.data.idempotency_key !== undefined
              ? { idempotency_key: parsed.data.idempotency_key }
              : {}),
          },
          parsed.data.actor ?? defaultActor,
        );
        ctx.sseHub.broadcast(result.event);
        sendJson(res, 201, result);
        return;
      }
    }

    const depByIdMatch = /^\/api\/cards\/([^/]+)\/dependencies\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && depByIdMatch && depByIdMatch[1] && depByIdMatch[2]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(depByIdMatch[1]);
      const depId = decodePathParam(depByIdMatch[2]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = DeleteDependencyBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid delete dependency payload',
          formatZodIssues(parsed.error),
        );
      }
      const result = await ctx.store.removeDependency(
        cardId,
        depId,
        parsed.data.actor ?? defaultActor,
      );
      if (result.event) {
        ctx.sseHub.broadcast(result.event);
      }
      sendJson(res, 200, result);
      return;
    }

    const depsMatch = /^\/api\/cards\/([^/]+)\/dependencies$/.exec(pathname);
    if (depsMatch && depsMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(depsMatch[1]);
      if (method === 'GET') {
        await ctx.store.getCardOrThrow(cardId);
        const dependencies = await ctx.store.listDependencies(cardId);
        sendJson(res, 200, { dependencies });
        return;
      }
      if (method === 'POST') {
        const rawBody = await readJsonBody(req, maxBodyBytes);
        const parsed = AddDependencyBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          throw errors.validation(
            'Invalid add dependency payload',
            formatZodIssues(parsed.error),
          );
        }
        const result = await ctx.store.addDependency(
          {
            card_id: cardId,
            depends_on_id: parsed.data.depends_on_id,
            ...(parsed.data.idempotency_key !== undefined
              ? { idempotency_key: parsed.data.idempotency_key }
              : {}),
          },
          parsed.data.actor ?? defaultActor,
        );
        ctx.sseHub.broadcast(result.event);
        sendJson(res, 201, result);
        return;
      }
    }

    const approveProposalMatch = /^\/api\/cards\/([^/]+)\/approve$/.exec(pathname);
    if (method === 'POST' && approveProposalMatch && approveProposalMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(approveProposalMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = ApproveProposalBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid approve proposal payload',
          formatZodIssues(parsed.error),
        );
      }
      const approveProposal = requireStoreMethod(ctx.store, 'approveProposal');
      const result = await approveProposal(
        {
          card_id: cardId,
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.clear_requires_approval !== undefined
            ? { clear_requires_approval: parsed.data.clear_requires_approval }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        parsed.data.actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    const withdrawProposalMatch = /^\/api\/cards\/([^/]+)\/proposal$/.exec(pathname);
    if (method === 'DELETE' && withdrawProposalMatch && withdrawProposalMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(withdrawProposalMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = WithdrawProposalBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid withdraw proposal payload',
          formatZodIssues(parsed.error),
        );
      }
      const queryVersion = parseOptionalIntParam(
        requestUrl.searchParams.get('expected_version'),
        'expected_version',
      );
      const withdrawProposal = requireStoreMethod(ctx.store, 'withdrawProposal');
      const expectedVersion = parsed.data.expected_version ?? queryVersion;
      const result = await withdrawProposal(
        {
          card_id: cardId,
          ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        parsed.data.actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    const askHumanMatch = /^\/api\/cards\/([^/]+)\/ask$/.exec(pathname);
    if (method === 'POST' && askHumanMatch && askHumanMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(askHumanMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = AskHumanBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid ask human payload', formatZodIssues(parsed.error));
      }
      const askHuman = requireStoreMethod(ctx.store, 'askHuman');
      const result = await askHuman(
        {
          card_id: cardId,
          question: parsed.data.question,
          ...(parsed.data.asked_by !== undefined ? { asked_by: parsed.data.asked_by } : {}),
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.lease_token !== undefined
            ? { lease_token: parsed.data.lease_token }
            : {}),
          ...(parsed.data.attachment_ids !== undefined
            ? { attachment_ids: parsed.data.attachment_ids }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        parsed.data.actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    const yoloMatch = /^\/api\/cards\/([^/]+)\/yolo$/.exec(pathname);
    if (method === 'POST' && yoloMatch && yoloMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(yoloMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = SetYoloModeBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid set yolo mode payload', formatZodIssues(parsed.error));
      }
      const setYoloMode = requireStoreMethod(ctx.store, 'setYoloMode');
      const result = await setYoloMode(
        {
          card_id: cardId,
          yolo_mode: parsed.data.yolo_mode,
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        parsed.data.actor ?? defaultActor,
      );
      broadcastEventList(ctx, result.events);
      sendJson(res, 200, result);
      return;
    }

    const finishMatch = /^\/api\/cards\/([^/]+)\/finish$/.exec(pathname);
    if (method === 'POST' && finishMatch && finishMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(finishMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = FinishTaskBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid finish task payload', formatZodIssues(parsed.error));
      }
      const effectiveActor = parsed.data.actor ?? defaultActor;
      const seqBefore = await ctx.store.getLatestEventSeq();
      const existingCard = await ctx.store.getCardOrThrow(cardId);
      const activeLease = await ctx.store.getActiveLease(cardId);

      const hasExplicitLeaseArgs =
        parsed.data.lease_token !== undefined &&
        parsed.data.agent_id !== undefined &&
        parsed.data.session_id !== undefined;

      if (hasExplicitLeaseArgs || (activeLease !== null && parsed.data.target_column !== 'done')) {
        const finishTask = requireStoreMethod(ctx.store, 'finishTask');
        const resolvedLease = activeLease;
        const agentId = parsed.data.agent_id ?? resolvedLease?.agent_id;
        const sessionId = parsed.data.session_id ?? resolvedLease?.session_id;
        const leaseToken = parsed.data.lease_token ?? resolvedLease?.lease_token;
        if (agentId === undefined || sessionId === undefined || leaseToken === undefined) {
          throw errors.validation(
            'Active lease parameters (agent_id, session_id, lease_token) are required to finish leased task',
            { card_id: cardId },
          );
        }
        const summary = parsed.data.summary?.trim();
        if (!summary) {
          throw errors.validation('finish requires a non-empty summary', { card_id: cardId });
        }
        const result = await finishTask(
          {
            card_id: cardId,
            agent_id: agentId,
            session_id: sessionId,
            lease_token: leaseToken,
            summary,
            ...(parsed.data.agent_model !== undefined
              ? { agent_model: parsed.data.agent_model }
              : {}),
            ...(parsed.data.role !== undefined ? { role: parsed.data.role } : {}),
            ...(parsed.data.harness !== undefined ? { harness: parsed.data.harness } : {}),
            ...(parsed.data.expected_version !== undefined
              ? { expected_version: parsed.data.expected_version }
              : {}),
            ...(parsed.data.pr_url !== undefined ? { pr_url: parsed.data.pr_url } : {}),
            ...(parsed.data.receipt !== undefined
              ? { receipt: parsed.data.receipt as FinishTaskInput['receipt'] }
              : {}),
            ...(parsed.data.artifact_ids !== undefined
              ? { artifact_ids: parsed.data.artifact_ids }
              : {}),
            ...(parsed.data.last_seen_seq !== undefined
              ? { last_seen_seq: parsed.data.last_seen_seq }
              : {}),
            ...(parsed.data.ack_card_version !== undefined
              ? { ack_card_version: parsed.data.ack_card_version }
              : {}),
            ...(parsed.data.idempotency_key !== undefined
              ? { idempotency_key: parsed.data.idempotency_key }
              : {}),
          },
          effectiveActor,
        );
        await broadcastEventsSince(ctx, seqBefore, result.event_seq);
        sendJson(res, 200, result);
        return;
      }

      if (effectiveActor.actor_type !== 'user') {
        throw errors.validation(
          'Agent finish requires an active lease with agent_id, session_id, and lease_token',
          { card_id: cardId },
        );
      }

      if (
        parsed.data.expected_version !== undefined &&
        existingCard.version !== parsed.data.expected_version
      ) {
        throw errors.versionConflict(
          `Card '${existingCard.id}' version mismatch: expected ${String(parsed.data.expected_version)}, actual ${String(existingCard.version)}`,
          {
            card_id: existingCard.id,
            expected_version: parsed.data.expected_version,
            actual_version: existingCard.version,
          },
        );
      }

      if (activeLease !== null) {
        await ctx.store.releaseCard(
          {
            card_id: cardId,
            agent_id: effectiveActor.actor_id,
            session_id: 'operator-finish',
            force: true,
            target_column: 'ready',
            reason: parsed.data.summary ?? 'Completed by human operator',
          },
          effectiveActor,
        );
      }

      const refreshedCard = await ctx.store.getCardOrThrow(cardId);
      const targetColumn: CardColumn =
        parsed.data.target_column ?? (existingCard.column === 'review' ? 'done' : 'review');
      const summaryText = parsed.data.summary?.trim();
      if (summaryText && typeof ctx.store.createTaskNote === 'function') {
        await ctx.store.createTaskNote(
          {
            card_id: cardId,
            kind: 'summary',
            body: summaryText,
            ...(parsed.data.artifact_ids !== undefined
              ? { attachment_ids: parsed.data.artifact_ids }
              : {}),
          },
          effectiveActor,
        );
      }
      const updated = await ctx.store.updateCard(
        {
          id: cardId,
          expected_version: refreshedCard.version,
          column: targetColumn,
          ...(parsed.data.pr_url !== undefined ? { pr_url: parsed.data.pr_url } : {}),
        },
        effectiveActor,
      );
      await broadcastEventsSince(ctx, seqBefore, updated.event.seq);
      sendJson(res, 200, {
        card_id: updated.card.id,
        column: updated.card.column,
        version: updated.card.version,
        lease_token: activeLease?.lease_token ?? 0,
        lease_status: 'completed',
        receipt: null,
        receipt_id: null,
        yolo_outcome: 'none',
        escalation_reason: null,
        yolo_role: updated.card.yolo_role ?? 'none',
        yolo_target_ids: updated.card.yolo_chain_target_ids ?? [],
        reached_stop_before_ids: [],
        event_seq: updated.event.seq,
        card: updated.card,
      });
      return;
    }

    const releaseMatch = /^\/api\/cards\/([^/]+)\/release$/.exec(pathname);
    if (method === 'POST' && releaseMatch && releaseMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(releaseMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = ReleaseCardBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid card lease release payload',
          formatZodIssues(parsed.error),
        );
      }
      const effectiveActor = parsed.data.actor ?? defaultActor;
      const seqBefore = await ctx.store.getLatestEventSeq();
      const result = await ctx.store.releaseCard(
        {
          card_id: cardId,
          agent_id: effectiveActor.actor_id,
          session_id: 'operator-release',
          force: true,
          ...(parsed.data.target_column !== undefined
            ? { target_column: parsed.data.target_column }
            : {}),
          ...(parsed.data.reason !== undefined
            ? { reason: parsed.data.reason }
            : {}),
          ...(parsed.data.expected_version !== undefined
            ? { expected_version: parsed.data.expected_version }
            : {}),
          ...(parsed.data.idempotency_key !== undefined
            ? { idempotency_key: parsed.data.idempotency_key }
            : {}),
        },
        effectiveActor,
      );
      await broadcastEventsSince(ctx, seqBefore, result.event_seq);
      sendJson(res, 200, {
        card_id: result.card_id,
        column: result.column,
        version: result.version,
        lease_token: result.lease_token,
        event_seq: result.event_seq,
      });
      return;
    }

    const cardMatch = /^\/api\/cards\/([^/]+)$/.exec(pathname);
    if (method === 'PATCH' && cardMatch && cardMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const cardId = decodePathParam(cardMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = UpdateCardBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation('Invalid update card payload', formatZodIssues(parsed.error));
      }
      const { actor, ...cardPatch } = parsed.data;
      const result = await ctx.store.updateCard(
        {
          ...(cardPatch as Omit<UpdateCardInput, 'id'>),
          id: cardId,
        },
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/inbox') {
      const inbox = await projectManager.getInboxSummary();
      sendJson(res, 200, inbox);
      return;
    }

    if (method === 'GET' && pathname === '/api/inbox/events') {
      await projectManager.handleCrossBoardSseConnection(req, res);
      return;
    }

    if (method === 'GET' && pathname === '/api/events') {
      if (requestUrl.searchParams.get('scope')?.trim().toLowerCase() === 'all') {
        await projectManager.handleCrossBoardSseConnection(req, res);
        return;
      }
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      if (shouldServeEventsAsJson(req, requestUrl)) {
        const limit = parseRecentEventsLimit(
          requestUrl.searchParams.get('limit'),
          'limit',
        );
        const sinceSeq = parseOptionalIntParam(
          requestUrl.searchParams.get('since_seq'),
          'since_seq',
        );
        if (sinceSeq !== undefined && sinceSeq < 0) {
          throw errors.validation('Query parameter "since_seq" must be >= 0', {
            since_seq: sinceSeq,
          });
        }
        const rawEntityType = normalizeOptionalParam(
          requestUrl.searchParams.get('entity_type'),
        );
        let entityType: EntityType | undefined;
        if (rawEntityType !== undefined) {
          const parsedType = EntityTypeSchema.safeParse(rawEntityType);
          if (!parsedType.success) {
            throw errors.validation(
              'Invalid entity_type query',
              formatZodIssues(parsedType.error),
            );
          }
          entityType = parsedType.data;
        }
        const result = await fetchRecentEvents(ctx.store, {
          limit,
          sinceSeq,
          entityType,
          entityId: normalizeOptionalParam(requestUrl.searchParams.get('entity_id')),
          eventType: normalizeOptionalParam(requestUrl.searchParams.get('event_type')),
        });
        sendJson(res, 200, result);
        return;
      }
      await ctx.sseHub.handleConnection(req, res, requestUrl.searchParams);
      return;
    }

    if (method === 'GET' && pathname === '/api/decisions') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawStatus = requestUrl.searchParams.get('status');
      let statusFilter: DecisionStatus | undefined;
      if (rawStatus !== null && rawStatus.trim().length > 0) {
        const parsedStatus = DecisionStatusSchema.safeParse(rawStatus.trim());
        if (!parsedStatus.success) {
          throw errors.validation(
            'Invalid decision status query',
            formatZodIssues(parsedStatus.error),
          );
        }
        statusFilter = parsedStatus.data;
      }

      const decisions = await ctx.store.listDecisions(
        statusFilter !== undefined ? { status: statusFilter } : undefined,
      );
      const activeDecisions =
        statusFilter === undefined
          ? decisions.filter((d) => d.status === 'active')
          : statusFilter === 'active'
            ? decisions
            : await ctx.store.listDecisions({ status: 'active' });

      const telemetry = buildPolicyCompressionTelemetry(activeDecisions);
      sendJson(res, 200, {
        decisions,
        compiled_preview_bytes: telemetry.compiled_preview_bytes,
        budget_bytes: telemetry.budget_bytes,
        compression: telemetry.compression,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/policy/preview') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawStyle = requestUrl.searchParams.get('style');
      let explicitStyle: InstructionCompressionStyle | undefined;
      if (rawStyle !== null && rawStyle.trim().length > 0) {
        const parsedStyle = CompressionStyleSchema.safeParse(rawStyle.trim().toLowerCase());
        if (!parsedStyle.success) {
          throw errors.validation(
            'Invalid compression style query',
            formatZodIssues(parsedStyle.error),
          );
        }
        explicitStyle = parsedStyle.data;
      }

      const activeDecisions = await ctx.store.listDecisions({ status: 'active' });
      const activeStyle = resolveInstructionCompressionStyle(activeDecisions);
      const selectedStyle = explicitStyle ?? activeStyle;

      const entries = INSTRUCTION_COMPRESSION_STYLES.map((style) =>
        buildPolicyCompressionComparison(activeDecisions, style),
      );
      const selectedEntry =
        entries.find((entry) => entry.comparison.style === selectedStyle) ?? entries[0]!;
      const harnessContractMarkdown = compileHarnessContractMarkdown(activeDecisions, {
        compressionStyle: selectedStyle,
      });

      sendJson(res, 200, {
        style: selectedStyle,
        active_style: activeStyle,
        rawBytes: selectedEntry.comparison.rawBytes,
        compressedBytes: selectedEntry.comparison.compressedBytes,
        savedBytes: selectedEntry.comparison.savedBytes,
        estimatedRawTokens: selectedEntry.comparison.estimatedRawTokens,
        estimatedCompressedTokens: selectedEntry.comparison.estimatedCompressedTokens,
        savedTokens: selectedEntry.comparison.savedTokens,
        savingsPercent: selectedEntry.comparison.savingsPercent,
        bytesUsed: selectedEntry.comparison.bytesUsed,
        budgetBytes: selectedEntry.comparison.budgetBytes,
        overBudget: selectedEntry.overBudget,
        decisionCount: activeDecisions.length,
        markdown: selectedEntry.compiled.files['AGENTS.md'],
        harnessContractMarkdown,
        comparisons: entries.map((entry) => entry.comparison),
      });
      return;
    }

    const decisionActionMatch = /^\/api\/decisions\/([^/]+)\/(approve|retire)$/.exec(
      pathname,
    );
    if (
      method === 'POST' &&
      decisionActionMatch &&
      decisionActionMatch[1] &&
      decisionActionMatch[2]
    ) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const decisionId = decodePathParam(decisionActionMatch[1]);
      const action = decisionActionMatch[2] as 'approve' | 'retire';
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = DecisionActionBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          `Invalid ${action} decision payload`,
          formatZodIssues(parsed.error),
        );
      }
      const actor = parsed.data.actor ?? defaultActor;
      const result =
        action === 'approve'
          ? await ctx.decisionLifecycle.approveDecision(
              decisionId,
              parsed.data.expected_version,
              actor,
            )
          : await ctx.decisionLifecycle.retireDecision(
              decisionId,
              parsed.data.expected_version,
              actor,
            );
      ctx.sseHub.broadcast(result.event);
      if (result.promoted_events) {
        for (const promotedEvent of result.promoted_events) {
          ctx.sseHub.broadcast(promotedEvent);
        }
      }
      let syncedInstructionFiles: string[] | undefined;
      if (ctx.repoPath.length > 0) {
        try {
          const repoStat = await fs.stat(ctx.repoPath);
          if (repoStat.isDirectory()) {
            const activeDecisions = await ctx.store.listDecisions({ status: 'active' });
            const syncResult = syncHarnessInstructionFiles(
              ctx.repoPath,
              activeDecisions,
            );
            syncedInstructionFiles = syncResult.updatedFiles;
          }
        } catch {
          // Best-effort instruction sync must not fail decision approval/retirement
        }
      }
      sendJson(res, 200, {
        ...result,
        ...(syncedInstructionFiles
          ? { synced_instruction_files: syncedInstructionFiles }
          : {}),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/releases') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const releases = await ctx.store.listReleases();
      sendJson(res, 200, { releases });
      return;
    }

    if (method === 'POST' && pathname === '/api/releases/propose') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = ProposeReleaseBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid release proposal payload',
          formatZodIssues(parsed.error),
        );
      }
      const {
        target_release,
        current_version,
        theme,
        release_id,
        pre_one_zero,
        allow_major_one_zero,
        preserve_dev,
        idempotency_key,
        actor,
      } = parsed.data;
      const result = await proposeSemverRelease(
        ctx.store,
        {
          targetRelease: target_release,
          currentVersion: current_version,
          theme,
          releaseId: release_id,
          preOneZero: pre_one_zero,
          allowMajorOneZero: allow_major_one_zero,
          preserveDev: preserve_dev,
          idempotencyKey: idempotency_key,
        },
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 200, result);
      return;
    }

    const releaseDryRunMatch = /^\/api\/releases\/([^/]+)\/dry-run$/.exec(
      pathname,
    );
    if (method === 'POST' && releaseDryRunMatch && releaseDryRunMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const releaseId = decodePathParam(releaseDryRunMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = DryRunReleaseBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid release dry-run payload',
          formatZodIssues(parsed.error),
        );
      }
      const release = await ctx.store.getRelease(releaseId);
      if (!release) {
        throw errors.notFound(`Release not found: ${releaseId}`, {
          release_id: releaseId,
        });
      }
      const repoPath = ctx.repoPath.length > 0 ? ctx.repoPath : process.cwd();
      const plan = await planReleaseExecution(
        release,
        repoPath,
        parsed.data.actions,
      );
      sendJson(res, 200, { plan });
      return;
    }

    const releaseShipMatch = /^\/api\/releases\/([^/]+)\/ship$/.exec(pathname);
    if (method === 'POST' && releaseShipMatch && releaseShipMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const releaseId = decodePathParam(releaseShipMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = ShipReleaseBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid release ship payload',
          formatZodIssues(parsed.error),
        );
      }
      const { tag_name, confirmed_at, idempotency_key, actor, actions } =
        parsed.data;
      const result = await confirmAndShipRelease(
        ctx.store,
        releaseId,
        actor ?? defaultActor,
        {
          tagName: tag_name,
          confirmedAt: confirmed_at,
          idempotencyKey: idempotency_key,
        },
      );
      ctx.sseHub.broadcast(result.event);
      const hasEnabledAction =
        actions !== undefined &&
        (actions.write_changelog === true ||
          actions.bump_package_version === true ||
          actions.create_git_tag === true ||
          actions.publish_github_release === true);
      if (hasEnabledAction) {
        const repoPath = ctx.repoPath.length > 0 ? ctx.repoPath : process.cwd();
        const execution = await executeReleaseActions(
          result.release,
          repoPath,
          actions,
        );
        sendJson(res, 200, {
          ...result,
          execution_results: execution.results,
        });
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/agents') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const includeOfflineParam = requestUrl.searchParams.get('include_offline');
      const includeOffline =
        includeOfflineParam === '1' || includeOfflineParam === 'true';
      const agents = await ctx.store.listAgents(undefined, { includeOffline });
      sendJson(res, 200, { agents });
      return;
    }

    if (method === 'POST' && pathname === '/api/agents/retire-idle') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = RetireAgentBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid retire-idle payload',
          formatZodIssues(parsed.error),
        );
      }
      if (typeof ctx.store.retireIdleAgents !== 'function') {
        throw errors.validation('Idle agent retirement is not supported by this store');
      }
      const result = await ctx.store.retireIdleAgents(
        parsed.data.actor ?? defaultActor,
      );
      const sorted = [...result.events].sort((a, b) => a.seq - b.seq);
      for (const event of sorted) {
        ctx.sseHub.broadcast(event);
      }
      sendJson(res, 200, result);
      return;
    }

    const agentOfflineMatch = /^\/api\/agents\/([^/]+)\/offline$/.exec(pathname);
    if (method === 'POST' && agentOfflineMatch && agentOfflineMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const agentId = decodePathParam(agentOfflineMatch[1]);
      const rawBody = await readJsonBody(req, maxBodyBytes, true);
      const parsed = RetireAgentBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid agent offline payload',
          formatZodIssues(parsed.error),
        );
      }
      if (typeof ctx.store.retireAgent !== 'function') {
        throw errors.validation('Agent retirement is not supported by this store');
      }
      const result = await ctx.store.retireAgent(
        agentId,
        parsed.data.actor ?? defaultActor,
      );
      if (result.event) {
        ctx.sseHub.broadcast(result.event);
      }
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/artifacts') {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const rawBody = await readJsonBody(req, maxBodyBytes);
      const parsed = PostArtifactBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw errors.validation(
          'Invalid artifact upload payload',
          formatZodIssues(parsed.error),
        );
      }
      const {
        actor,
        content_base64: contentBase64,
        card_id,
        agent_id,
        kind,
        mime_type,
        label,
        idempotency_key,
      } = parsed.data;
      const data = decodeBase64Capped(contentBase64, maxArtifactBytes);
      const result = await ctx.artifacts.saveArtifact(
        ctx.store,
        {
          card_id,
          agent_id,
          kind,
          mime_type,
          label,
          idempotency_key,
          data,
        },
        actor ?? defaultActor,
      );
      ctx.sseHub.broadcast(result.event);
      sendJson(res, 201, result);
      return;
    }

    const artifactMatch = /^\/api\/artifacts\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && artifactMatch && artifactMatch[1]) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const artifactId = decodePathParam(artifactMatch[1]);
      const { artifact, data } = await ctx.artifacts.readArtifact(
        ctx.store,
        artifactId,
      );
      res.statusCode = 200;
      res.setHeader('Content-Type', artifact.mime_type);
      res.setHeader('Content-Length', String(data.byteLength));
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('ETag', `"${artifact.sha256}"`);
      res.end(data);
      return;
    }

    if (
      pathname === '/mcp' &&
      (method === 'POST' || method === 'GET' || method === 'DELETE')
    ) {
      const ctx = await projectManager.resolveProjectContext(req, requestUrl);
      const mcpHandler = ctx.getMcpHandler();
      if (mcpHandler) {
        await mcpHandler(req, res);
        return;
      }
      sendJson(res, 501, {
        error: {
          code: 'NOT_IMPLEMENTED',
          message: 'MCP HTTP handler is not mounted',
          statusCode: 501,
        },
      });
      return;
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      pathname !== '/api' &&
      !pathname.startsWith('/api/') &&
      pathname !== '/mcp' &&
      !pathname.startsWith('/mcp/') &&
      options.staticDir !== undefined
    ) {
      const isDirectBoundPort =
        boundPort === null ||
        (parsedHost.port !== null ? parsedHost.port === boundPort : boundPort === 80);
      const allowTokenBootstrap =
        isLoopbackRemoteAddress(req.socket?.remoteAddress) &&
        isLoopbackBindHost(parsedHost.hostname) &&
        isDirectBoundPort &&
        !hasProxyHeaders;
      const served = await tryServeStaticSpa(
        req,
        res,
        method,
        options.staticDir,
        token,
        allowTokenBootstrap,
      );
      if (served) {
        return;
      }
    }

    throw errors.notFound(`Route not found: ${method} ${pathname}`, {
      method,
      pathname,
    });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      sendError(res, error);
    });
  });

  const urlHost =
    bindHost.includes(':') && !bindHost.startsWith('[') ? `[${bindHost}]` : bindHost;

  return {
    server,
    uiBuildId: effectiveUiBuildId,

    start(): Promise<BatesServerAddress> {
      if (started && boundPort !== null) {
        return Promise.resolve({
          host: bindHost,
          port: boundPort,
          url: `http://${urlHost}:${String(boundPort)}`,
        });
      }

      return new Promise<BatesServerAddress>((resolve, reject) => {
        const onError = (err: Error) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address() as AddressInfo | string | null;
          if (!addr || typeof addr === 'string') {
            reject(new Error('Expected TCP AddressInfo from http.Server.address()'));
            return;
          }
          boundPort = addr.port;
          started = true;
          resolve({
            host: bindHost,
            port: boundPort,
            url: `http://${urlHost}:${String(boundPort)}`,
          });
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(requestedPort, bindHost);
      });
    },

    async stop(): Promise<void> {
      await projectManager.close();
      if (!started && !server.listening) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          started = false;
          boundPort = null;
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
        server.closeAllConnections?.();
      });
    },

    broadcastEvent(event: EventRecord): void {
      projectManager.getDefaultContext().sseHub.broadcast(event);
    },

    broadcastCustomEvent(eventType: string, payload: unknown): void {
      projectManager.getDefaultContext().sseHub.broadcastCustomEvent(eventType, payload);
    },

    mintQrHandoff(overrides) {
      return mintQrHandoffInternal(overrides);
    },

    getPort(): number | null {
      return boundPort;
    },

    getToken(): string {
      return token;
    },
  };
}
