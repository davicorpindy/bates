import { organizeProposals } from './organize.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  ARTIFACT_KINDS,
  AgentRoleSchema,
  ArtifactSchema,
  CardColumnSchema,
  CardDependencySchema,
  CardSchema,
  GroupPrefixSchema,
  GroupSchema,
  LeaseStatusSchema,
  NonEmptyStringSchema,
  PrioritySchema,
  ReceiptSchema,
  ReceiptSubmissionSchema,
  SemverBumpSchema,
  SqliteStore,
  TaskNoteKindSchema,
  TaskNoteSchema,
  YoloModeSchema,
  YoloRoleSchema,
  errors,
  resolveDefaultBatesStateDir,
  resolveProjectLocalPaths,
  type ActorContext,
  type AgentRole,
  type AskHumanInput,
  type BatchProposeInput,
  type CreateGroupInput,
  type CreateTaskNoteInput,
  type CreateTaskOutput,
  type EventRecord,
  type FinishTaskInput,
  type ProposeTaskInput,
  type Store,
  type UpdateCardInput,
  type WithdrawProposalInput,
} from '@bates/core';
import type { BatesMcpOptions, BatesMcpProjectRouter, ResolvedProjectStore } from './tools.js';

export const DEFAULT_MAX_MCP_ARTIFACT_BYTES = 10 * 1024 * 1024; // 10 MiB

const MIME_TYPE_REGEX =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}(?:\s*;\s*[^;\s]+=(?:[^;\s"]+|"[^"]*"))*$/i;

export const KANVAS_MCP_TOOL_NAMES = [
  'propose_task',
  'batch_propose',
  'edit_proposal',
  'withdraw_proposal',
  'add_dependency',
  'remove_dependency',
  'ask_human',
  'attach_artifact',
  'finish_task',
  'create_group',
  'add_note',
] as const;

export const YoloOutcomeSchema = z.enum([
  'none',
  'target_review',
  'auto_done',
  'escalated_to_review',
]);

const ActorFieldsShape = {
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema.optional(),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
};

const ProposeTaskFieldsShape = {
  id: NonEmptyStringSchema.optional(),
  auto_group: z.boolean().optional().describe('Infer a workstream when omitted. Use false to leave this task ungrouped.'),
  title: NonEmptyStringSchema,
  description: z.string().optional(),
  priority: PrioritySchema.optional(),
  department: NonEmptyStringSchema.optional(),
  repo: NonEmptyStringSchema.optional(),
  branch: NonEmptyStringSchema.optional(),
  worktree_path: NonEmptyStringSchema.optional(),
  target_release: NonEmptyStringSchema.optional(),
  semver_bump: SemverBumpSchema.optional(),
  depends_on: z.array(NonEmptyStringSchema).optional(),
  group: z.string().trim().min(1).max(32).optional().describe(
    'Existing workstream group prefix or ID (inspect board_snapshot.groups first).',
  ),
  group_id: NonEmptyStringSchema.optional(),
  group_prefix: NonEmptyStringSchema.optional(),
  manual_order: z.number().int().optional(),
  requires_approval: z.boolean().optional(),
  tags: z.array(NonEmptyStringSchema).optional(),
  max_reclaims: z.number().int().min(0).optional(),
  yolo_mode: YoloModeSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
};

// 1. propose_task
export const ProposeTaskInputSchema = z.object({
  ...ActorFieldsShape,
  ...ProposeTaskFieldsShape,
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const ProposeTaskOutputSchema = z.object({
  card: CardSchema,
  depends_on: z.array(NonEmptyStringSchema),
  event_seq: z.number().int().min(1),
});

// 2. batch_propose
export const BatchProposeGroupInputSchema = z.object({
  id: NonEmptyStringSchema.optional(),
  name: NonEmptyStringSchema,
  prefix: GroupPrefixSchema,
  color: NonEmptyStringSchema.nullable().optional(),
  position: z.number().int().min(0).optional(),
  next_seq: z.number().int().min(1).optional(),
});

export const BatchProposeTaskItemSchema = z.object(ProposeTaskFieldsShape);

export const BatchProposeInputSchema = z.object({
  ...ActorFieldsShape,
  groups: z.array(BatchProposeGroupInputSchema).optional(),
  tasks: z.array(BatchProposeTaskItemSchema).min(1),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const BatchProposeOutputSchema = z.object({
  groups: z.array(GroupSchema),
  cards: z.array(CardSchema),
  event_seq: z.number().int().min(1),
});

// 3. edit_proposal
export const EditProposalInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  expected_version: z.number().int().min(1).optional(),
  title: NonEmptyStringSchema.optional(),
  description: z.string().optional(),
  priority: PrioritySchema.optional(),
  department: NonEmptyStringSchema.nullable().optional(),
  repo: NonEmptyStringSchema.nullable().optional(),
  branch: NonEmptyStringSchema.nullable().optional(),
  worktree_path: NonEmptyStringSchema.nullable().optional(),
  target_release: NonEmptyStringSchema.nullable().optional(),
  semver_bump: SemverBumpSchema.optional(),
  group_id: NonEmptyStringSchema.nullable().optional(),
  group_prefix: NonEmptyStringSchema.optional(),
  manual_order: z.number().int().optional(),
  requires_approval: z.boolean().optional(),
  tags: z.array(NonEmptyStringSchema).optional(),
  max_reclaims: z.number().int().min(0).optional(),
  metadata: z.record(z.unknown()).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const EditProposalOutputSchema = z.object({
  card: CardSchema,
  event_seq: z.number().int().min(1),
});

// 4. withdraw_proposal
export const WithdrawProposalInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  expected_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const WithdrawProposalOutputSchema = z.object({
  withdrawn: z.literal(true),
  card_id: NonEmptyStringSchema,
  event_seq: z.number().int().min(1),
});

// 5. add_dependency
export const AddDependencyInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  depends_on_id: NonEmptyStringSchema,
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const AddDependencyOutputSchema = z.object({
  dependency: CardDependencySchema,
  event_seq: z.number().int().min(1),
});

// 6. remove_dependency
export const RemoveDependencyInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  depends_on_id: NonEmptyStringSchema,
});

export const RemoveDependencyOutputSchema = z.object({
  removed: z.boolean(),
  card_id: NonEmptyStringSchema,
  depends_on_id: NonEmptyStringSchema,
  event_seq: z.number().int().min(1).nullable(),
});

// 7. ask_human
export const AskHumanInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  question: NonEmptyStringSchema,
  asked_by: NonEmptyStringSchema.optional(),
  expected_version: z.number().int().min(1).optional(),
  lease_token: z.number().int().min(1).optional(),
  attachment_ids: z.array(NonEmptyStringSchema).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const AskHumanOutputSchema = z.object({
  card: CardSchema,
  note: TaskNoteSchema,
  event_seq: z.number().int().min(1),
});

// 8. attach_artifact
export const AttachArtifactInputSchema = z.object({
  ...ActorFieldsShape,
  card_id: NonEmptyStringSchema,
  content_base64: NonEmptyStringSchema,
  mime_type: NonEmptyStringSchema,
  kind: z.enum(ARTIFACT_KINDS).optional(),
  label: NonEmptyStringSchema.max(255).nullable().optional(),
  note_id: NonEmptyStringSchema.optional(),
  note_body: NonEmptyStringSchema.optional(),
  note_kind: TaskNoteKindSchema.optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const AttachArtifactOutputSchema = z.object({
  artifact: ArtifactSchema,
  note: TaskNoteSchema.optional(),
  event_seq: z.number().int().min(1),
});

// 9. finish_task
export const FinishTaskInputSchema = z.object({
  card_id: NonEmptyStringSchema,
  agent_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  lease_token: z.number().int().min(1),
  agent_model: NonEmptyStringSchema.optional(),
  role: AgentRoleSchema.optional(),
  harness: NonEmptyStringSchema.optional(),
  expected_version: z.number().int().min(1).optional(),
  summary: NonEmptyStringSchema,
  pr_url: NonEmptyStringSchema.optional(),
  receipt: ReceiptSubmissionSchema.optional(),
  artifact_ids: z.array(NonEmptyStringSchema).optional(),
  last_seen_seq: z.number().int().min(0).optional(),
  ack_card_version: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const FinishTaskOutputSchema = z.object({
  card: CardSchema,
  card_id: NonEmptyStringSchema,
  column: CardColumnSchema,
  result_column: CardColumnSchema,
  version: z.number().int().min(1),
  lease_token: z.number().int().min(1),
  lease_status: LeaseStatusSchema,
  receipt: ReceiptSchema.nullable(),
  receipt_id: NonEmptyStringSchema.nullable(),
  yolo_outcome: YoloOutcomeSchema,
  yolo_escalated: z.boolean(),
  escalation_reason: z.string().nullable(),
  yolo_role: YoloRoleSchema,
  yolo_target_ids: z.array(NonEmptyStringSchema),
  reached_stop_before_ids: z.array(NonEmptyStringSchema),
  event_seq: z.number().int().min(1),
});

// 10. create_group
export const CreateGroupInputSchema = z.object({
  ...ActorFieldsShape,
  id: NonEmptyStringSchema.optional(),
  name: NonEmptyStringSchema,
  prefix: GroupPrefixSchema,
  color: NonEmptyStringSchema.nullable().optional(),
  position: z.number().int().min(0).optional(),
  next_seq: z.number().int().min(1).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const CreateGroupOutputSchema = z.object({
  group: GroupSchema,
  event_seq: z.number().int().min(1),
});

// 11. add_note
export const AddNoteInputSchema = z.object({
  ack_note_id: NonEmptyStringSchema.optional(),
  ack_revision: NonEmptyStringSchema.optional(),
  ...ActorFieldsShape,
  id: NonEmptyStringSchema.optional(),
  card_id: NonEmptyStringSchema,
  kind: TaskNoteKindSchema.optional(),
  body: NonEmptyStringSchema,
  attachment_ids: z.array(NonEmptyStringSchema).optional(),
  idempotency_key: NonEmptyStringSchema.optional(),
});

export const AddNoteOutputSchema = z.object({
  note: TaskNoteSchema,
  card: CardSchema,
  event_seq: z.number().int().min(1),
});

export const KANVAS_MCP_TOOL_SCHEMAS = {
  propose_task: {
    input: ProposeTaskInputSchema,
    output: ProposeTaskOutputSchema,
  },
  batch_propose: {
    input: BatchProposeInputSchema,
    output: BatchProposeOutputSchema,
  },
  edit_proposal: {
    input: EditProposalInputSchema,
    output: EditProposalOutputSchema,
  },
  withdraw_proposal: {
    input: WithdrawProposalInputSchema,
    output: WithdrawProposalOutputSchema,
  },
  add_dependency: {
    input: AddDependencyInputSchema,
    output: AddDependencyOutputSchema,
  },
  remove_dependency: {
    input: RemoveDependencyInputSchema,
    output: RemoveDependencyOutputSchema,
  },
  ask_human: {
    input: AskHumanInputSchema,
    output: AskHumanOutputSchema,
  },
  attach_artifact: {
    input: AttachArtifactInputSchema,
    output: AttachArtifactOutputSchema,
  },
  finish_task: {
    input: FinishTaskInputSchema,
    output: FinishTaskOutputSchema,
  },
  create_group: {
    input: CreateGroupInputSchema,
    output: CreateGroupOutputSchema,
  },
  add_note: {
    input: AddNoteInputSchema,
    output: AddNoteOutputSchema,
  },
} as const;

export interface KanvasToolsContext {
  router: BatesMcpProjectRouter;
  options?: BatesMcpOptions | undefined;
  onEvent?: ((event: EventRecord) => void) | undefined;
  projectSelectorField: z.ZodOptional<z.ZodString>;
  withProjectSelector: <T extends z.ZodRawShape>(
    shape: T,
  ) => T & { project: z.ZodOptional<z.ZodString> };
  buildAgentActor: (args: {
    agent_id: string;
    session_id?: string | undefined;
    agent_model?: string | undefined;
    role?: AgentRole | undefined;
    harness?: string | undefined;
    display_name?: string | undefined;
  }) => ActorContext;
  runRoutedMutation: <T extends Record<string, unknown>>(
    projectSelector: string | undefined,
    outputSchema: z.ZodType<T>,
    fn: (
      store: Store,
      resolved: ResolvedProjectStore,
    ) => Promise<{ output: T; event_seq: number }>,
  ) => Promise<CallToolResult>;
  mutationAnnotations: ToolAnnotations;
  compressDescription?: ((text: string) => string) | undefined;
}

function assertStoreMethod<K extends keyof Store>(
  store: Store,
  method: K,
): NonNullable<Store[K]> {
  const fn = store[method];
  if (typeof fn !== 'function') {
    throw errors.validation(`Store does not support ${String(method)}`);
  }
  return fn.bind(store) as NonNullable<Store[K]>;
}

function mapProposalTaskFields(
  task: z.infer<typeof BatchProposeTaskItemSchema>,
): ProposeTaskInput {
  const resolvedGroup = task.group ?? task.group_prefix;
  return {
    title: task.title,
    ...(task.id !== undefined ? { id: task.id } : {}),
    ...(task.description !== undefined ? { description: task.description } : {}),
    ...(task.priority !== undefined ? { priority: task.priority } : {}),
    ...(task.department !== undefined ? { department: task.department } : {}),
    ...(task.repo !== undefined ? { repo: task.repo } : {}),
    ...(task.branch !== undefined ? { branch: task.branch } : {}),
    ...(task.worktree_path !== undefined ? { worktree_path: task.worktree_path } : {}),
    ...(task.target_release !== undefined ? { target_release: task.target_release } : {}),
    ...(task.semver_bump !== undefined ? { semver_bump: task.semver_bump } : {}),
    ...(task.depends_on !== undefined ? { depends_on: task.depends_on } : {}),
    ...(task.group_id !== undefined ? { group_id: task.group_id } : {}),
    ...(resolvedGroup !== undefined ? { group: resolvedGroup } : {}),
    ...(task.manual_order !== undefined ? { manual_order: task.manual_order } : {}),
    ...(task.requires_approval !== undefined
      ? { requires_approval: task.requires_approval }
      : {}),
    ...(task.tags !== undefined ? { tags: task.tags } : {}),
    ...(task.max_reclaims !== undefined ? { max_reclaims: task.max_reclaims } : {}),
    ...(task.yolo_mode !== undefined ? { yolo_mode: task.yolo_mode } : {}),
    ...(task.metadata !== undefined
      ? { metadata_json: JSON.stringify(task.metadata) }
      : {}),
  };
}

function validateAndNormalizeMimeType(rawMime: string): string {
  const trimmed = rawMime.trim();
  if (!MIME_TYPE_REGEX.test(trimmed)) {
    throw errors.validation(`Invalid mime_type "${rawMime}"`, { mime_type: rawMime });
  }
  return trimmed;
}

function decodeArtifactBase64(contentBase64: string, maxBytes: number): Buffer {
  const cleaned = contentBase64.replace(/\s+/g, '');
  if (
    cleaned.length === 0 ||
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)
  ) {
    throw errors.validation('Invalid base64 encoding in content_base64');
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedBytes = (cleaned.length / 4) * 3 - padding;
  if (estimatedBytes <= 0) {
    throw errors.validation('Artifact content_base64 must decode to non-empty bytes');
  }
  if (estimatedBytes > maxBytes) {
    throw errors.validation(
      `Decoded artifact size (${String(estimatedBytes)} bytes) exceeds limit (${String(maxBytes)} bytes)`,
      { byte_size: estimatedBytes, max_bytes: maxBytes },
    );
  }
  const data = Buffer.from(cleaned, 'base64');
  if (data.byteLength === 0) {
    throw errors.validation('Artifact content_base64 must decode to non-empty bytes');
  }
  if (data.byteLength > maxBytes) {
    throw errors.validation(
      `Decoded artifact size (${String(data.byteLength)} bytes) exceeds limit (${String(maxBytes)} bytes)`,
      { byte_size: data.byteLength, max_bytes: maxBytes },
    );
  }
  return data;
}

function resolveArtifactsDir(
  resolved: ResolvedProjectStore,
  options?: BatesMcpOptions,
): string {
  if (resolved.artifactsDir && resolved.artifactsDir.trim().length > 0) {
    return path.resolve(resolved.artifactsDir);
  }
  if (options?.artifactsDir && options.artifactsDir.trim().length > 0) {
    return path.resolve(options.artifactsDir);
  }
  if (resolved.project?.db_path) {
    return path.join(path.dirname(path.resolve(resolved.project.db_path)), 'artifacts');
  }
  if (resolved.project?.repo_path) {
    return resolveProjectLocalPaths(resolved.project.repo_path).artifactsDir;
  }
  if (options?.defaultProject?.db_path) {
    return path.join(
      path.dirname(path.resolve(options.defaultProject.db_path)),
      'artifacts',
    );
  }
  if (resolved.store instanceof SqliteStore) {
    try {
      const dbList = resolved.store.db.prepare('PRAGMA database_list').all() as Array<{
        name?: string;
        file?: string;
      }>;
      const mainFile = dbList.find((row) => row.name === 'main')?.file;
      if (typeof mainFile === 'string' && mainFile.trim().length > 0) {
        return path.join(path.dirname(path.resolve(mainFile)), 'artifacts');
      }
    } catch {
      // Fall through to repoPath/temp directory for in-memory stores.
    }
  }
  if (options?.repoPath) {
    return resolveProjectLocalPaths(options.repoPath).artifactsDir;
  }
  if (process.env.VITEST === 'true') {
    return path.join(os.tmpdir(), 'bates-mcp-artifacts');
  }
  return path.join(resolveDefaultBatesStateDir(), 'artifacts');
}

async function writeContentAddressedBlob(
  artifactsDir: string,
  bytes: Buffer,
): Promise<string> {
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const targetPath = path.join(artifactsDir, sha256);
  await fs.mkdir(artifactsDir, { recursive: true });
  const tmpPath = path.join(artifactsDir, `.tmp-${sha256}-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(tmpPath, bytes);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  return sha256;
}

/**
 * Registers Kanvas-parity planning, dependency, human-interrupt, artifact,
 * group/note, and Verified YOLO `finish_task` tools on an McpServer instance.
 */
export function registerKanvasTools(
  server: McpServer,
  ctx: KanvasToolsContext,
): void {
  const {
    options,
    withProjectSelector,
    buildAgentActor,
    runRoutedMutation,
    mutationAnnotations,
    compressDescription,
  } = ctx;
  const compressDesc = compressDescription ?? ((text: string) => text);

  server.registerTool(
    'propose_task',
    {
      description: compressDesc(
        'Propose a new task in backlog (proposed) state for human approval, with optional group/group_id/group_prefix, dependencies, priority, department, and tags. Inspect board_snapshot.groups first and specify an existing group/group_id/group_prefix (or call create_group) rather than leaving tasks in Ungrouped; when omitted, auto_group infers a matching workstream unless auto_group=false.',
      ),
      inputSchema: withProjectSelector(ProposeTaskInputSchema.shape),
      outputSchema: ProposeTaskOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, ProposeTaskOutputSchema, async (targetStore) => {
        const proposeTask = assertStoreMethod(targetStore, 'proposeTask');
        const input: ProposeTaskInput = {
          ...mapProposalTaskFields(toolArgs),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        if (toolArgs.auto_group !== false && !input.group && !input.group_id &&
            targetStore.batchPropose && targetStore.listGroups) {
          // Create the inferred group and proposal atomically so rejected tasks leave no empty lanes.
          const plan = organizeProposals({
            tasks: [input],
            idempotency_key: input.idempotency_key ? 'auto-proposal:' + input.idempotency_key : undefined,
          }, await targetStore.listGroups());
          const result = await targetStore.batchPropose(plan, buildAgentActor(toolArgs));
          const output: CreateTaskOutput = {
            card: result.cards[0]!,
            depends_on: [...new Set(input.depends_on ?? [])],
            event_seq: result.events[result.events.length - 1]!.seq,
          };
          return { output, event_seq: output.event_seq };
        }
        const created = await proposeTask(input, buildAgentActor(toolArgs));
        const output: CreateTaskOutput = {
          card: created.card,
          depends_on: created.depends_on,
          event_seq: created.event.seq,
        };
        return { output, event_seq: output.event_seq };
      });
    },
  );

  server.registerTool(
    'batch_propose',
    {
      description: compressDesc(
        'Atomically propose one or more groups and multiple backlog (proposed) tasks in a single all-or-nothing transaction. Inspect board_snapshot.groups first and specify group/group_id/group_prefix (or define new groups in the batch) instead of leaving tasks in Ungrouped; omitted tasks use auto_group inference unless auto_group=false.',
      ),
      inputSchema: withProjectSelector(BatchProposeInputSchema.shape),
      outputSchema: BatchProposeOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, BatchProposeOutputSchema, async (targetStore) => {
        const batchPropose = assertStoreMethod(targetStore, 'batchPropose');
        const input: BatchProposeInput = {
          ...(toolArgs.groups !== undefined
            ? {
                groups: toolArgs.groups.map((g) => ({
                  name: g.name,
                  prefix: g.prefix,
                  ...(g.id !== undefined ? { id: g.id } : {}),
                  ...(g.color !== undefined ? { color: g.color } : {}),
                  ...(g.position !== undefined ? { position: g.position } : {}),
                  ...(g.next_seq !== undefined ? { next_seq: g.next_seq } : {}),
                })),
              }
            : {}),
          tasks: toolArgs.tasks.map(mapProposalTaskFields),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const plan = targetStore.listGroups
          ? organizeProposals(input, await targetStore.listGroups(), toolArgs.tasks.map(t => t.auto_group !== false))
          : input;
        const result = await batchPropose(plan, buildAgentActor(toolArgs));
        const eventSeq =
          result.events.length > 0
            ? result.events[result.events.length - 1]!.seq
            : await targetStore.getLatestEventSeq();
        return {
          output: {
            groups: result.groups,
            cards: result.cards,
            event_seq: eventSeq,
          },
          event_seq: eventSeq,
        };
      });
    },
  );

  server.registerTool(
    'edit_proposal',
    {
      description: compressDesc(
        'Edit a card proposal via store.updateCard; enforces the proposed-vs-todo guard rejecting agent title/description edits once human-approved.',
      ),
      inputSchema: withProjectSelector(EditProposalInputSchema.shape),
      outputSchema: EditProposalOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, EditProposalOutputSchema, async (targetStore) => {
        const expectedVersion =
          toolArgs.expected_version ??
          (await targetStore.getCardOrThrow(toolArgs.card_id)).version;
        const resolvedGroupId =
          toolArgs.group_id !== undefined ? toolArgs.group_id : toolArgs.group_prefix;
        const input: UpdateCardInput = {
          id: toolArgs.card_id,
          expected_version: expectedVersion,
          ...(toolArgs.title !== undefined ? { title: toolArgs.title } : {}),
          ...(toolArgs.description !== undefined
            ? { description: toolArgs.description }
            : {}),
          ...(toolArgs.priority !== undefined ? { priority: toolArgs.priority } : {}),
          ...(toolArgs.department !== undefined
            ? { department: toolArgs.department }
            : {}),
          ...(toolArgs.repo !== undefined ? { repo: toolArgs.repo } : {}),
          ...(toolArgs.branch !== undefined ? { branch: toolArgs.branch } : {}),
          ...(toolArgs.worktree_path !== undefined
            ? { worktree_path: toolArgs.worktree_path }
            : {}),
          ...(toolArgs.target_release !== undefined
            ? { target_release: toolArgs.target_release }
            : {}),
          ...(toolArgs.semver_bump !== undefined
            ? { semver_bump: toolArgs.semver_bump }
            : {}),
          ...(resolvedGroupId !== undefined ? { group_id: resolvedGroupId } : {}),
          ...(toolArgs.manual_order !== undefined
            ? { manual_order: toolArgs.manual_order }
            : {}),
          ...(toolArgs.requires_approval !== undefined
            ? { requires_approval: toolArgs.requires_approval }
            : {}),
          ...(toolArgs.tags !== undefined ? { tags: toolArgs.tags } : {}),
          ...(toolArgs.max_reclaims !== undefined
            ? { max_reclaims: toolArgs.max_reclaims }
            : {}),
          ...(toolArgs.metadata !== undefined
            ? { metadata_json: JSON.stringify(toolArgs.metadata) }
            : {}),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const updated = await targetStore.updateCard(input, buildAgentActor(toolArgs));
        return {
          output: {
            card: updated.card,
            event_seq: updated.event.seq,
          },
          event_seq: updated.event.seq,
        };
      });
    },
  );

  server.registerTool(
    'withdraw_proposal',
    {
      description: compressDesc(
        'Withdraw (delete) an unapproved backlog proposal; rejects cards that have already been approved or claimed.',
      ),
      inputSchema: withProjectSelector(WithdrawProposalInputSchema.shape),
      outputSchema: WithdrawProposalOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        project,
        WithdrawProposalOutputSchema,
        async (targetStore) => {
          const withdrawProposal = assertStoreMethod(targetStore, 'withdrawProposal');
          const input: WithdrawProposalInput = {
            card_id: toolArgs.card_id,
            ...(toolArgs.expected_version !== undefined
              ? { expected_version: toolArgs.expected_version }
              : {}),
            ...(toolArgs.idempotency_key !== undefined
              ? { idempotency_key: toolArgs.idempotency_key }
              : {}),
          };
          const result = await withdrawProposal(input, buildAgentActor(toolArgs));
          return {
            output: {
              withdrawn: result.withdrawn,
              card_id: result.card_id,
              event_seq: result.event.seq,
            },
            event_seq: result.event.seq,
          };
        },
      );
    },
  );

  server.registerTool(
    'add_dependency',
    {
      description: compressDesc(
        'Link a DAG prerequisite dependency (card_id depends on depends_on_id) with cycle detection.',
      ),
      inputSchema: withProjectSelector(AddDependencyInputSchema.shape),
      outputSchema: AddDependencyOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, AddDependencyOutputSchema, async (targetStore) => {
        const result = await targetStore.addDependency(
          {
            card_id: toolArgs.card_id,
            depends_on_id: toolArgs.depends_on_id,
            ...(toolArgs.idempotency_key !== undefined
              ? { idempotency_key: toolArgs.idempotency_key }
              : {}),
          },
          buildAgentActor(toolArgs),
        );
        return {
          output: {
            dependency: result.dependency,
            event_seq: result.event.seq,
          },
          event_seq: result.event.seq,
        };
      });
    },
  );

  server.registerTool(
    'remove_dependency',
    {
      description: compressDesc('Remove an existing DAG prerequisite dependency between two cards.'),
      inputSchema: withProjectSelector(RemoveDependencyInputSchema.shape),
      outputSchema: RemoveDependencyOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        project,
        RemoveDependencyOutputSchema,
        async (targetStore) => {
          const result = await targetStore.removeDependency(
            toolArgs.card_id,
            toolArgs.depends_on_id,
            buildAgentActor(toolArgs),
          );
          const eventSeq = result.event?.seq ?? null;
          return {
            output: {
              removed: result.removed,
              card_id: toolArgs.card_id,
              depends_on_id: toolArgs.depends_on_id,
              event_seq: eventSeq,
            },
            event_seq: eventSeq ?? 0,
          };
        },
      );
    },
  );

  server.registerTool(
    'ask_human',
    {
      description: compressDesc(
        'Raise a non-blocking human interrupt ("Waiting for you") on a card, setting waiting_for_human=true and recording a question task_note.',
      ),
      inputSchema: withProjectSelector(AskHumanInputSchema.shape),
      outputSchema: AskHumanOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, AskHumanOutputSchema, async (targetStore) => {
        const askHuman = assertStoreMethod(targetStore, 'askHuman');
        const input: AskHumanInput = {
          card_id: toolArgs.card_id,
          question: toolArgs.question,
          ...(toolArgs.asked_by !== undefined ? { asked_by: toolArgs.asked_by } : {}),
          ...(toolArgs.expected_version !== undefined
            ? { expected_version: toolArgs.expected_version }
            : {}),
          ...(toolArgs.lease_token !== undefined
            ? { lease_token: toolArgs.lease_token }
            : {}),
          ...(toolArgs.attachment_ids !== undefined
            ? { attachment_ids: toolArgs.attachment_ids }
            : {}),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const result = await askHuman(input, buildAgentActor(toolArgs));
        return {
          output: {
            card: result.card,
            note: result.note,
            event_seq: result.event.seq,
          },
          event_seq: result.event.seq,
        };
      });
    },
  );

  server.registerTool(
    'attach_artifact',
    {
      description: compressDesc(
        'Upload base64 content into content-addressed project artifact storage and attach the artifact record to a card (and optionally a task note).',
      ),
      inputSchema: withProjectSelector(AttachArtifactInputSchema.shape),
      outputSchema: AttachArtifactOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        project,
        AttachArtifactOutputSchema,
        async (targetStore, resolved) => {
          const actor = buildAgentActor(toolArgs);
          if (toolArgs.idempotency_key !== undefined) {
            const cached = await targetStore.getIdempotencyRecord(
              toolArgs.idempotency_key,
              'attach_artifact',
            );
            if (cached) {
              const parsed = AttachArtifactOutputSchema.parse(
                JSON.parse(cached.response_json),
              );
              return { output: parsed, event_seq: parsed.event_seq };
            }
          }

          if (toolArgs.note_id !== undefined && toolArgs.note_body !== undefined) {
            throw errors.validation('Provide either note_id or note_body, not both');
          }

          const mimeType = validateAndNormalizeMimeType(toolArgs.mime_type);
          const maxBytes = options?.maxArtifactBytes ?? DEFAULT_MAX_MCP_ARTIFACT_BYTES;
          const bytes = decodeArtifactBase64(toolArgs.content_base64, maxBytes);

          if (
            toolArgs.label !== undefined &&
            toolArgs.label !== null &&
            /[\u0000-\u001f\u007f]/.test(toolArgs.label)
          ) {
            throw errors.validation('Artifact label must not contain control characters');
          }

          await targetStore.getCardOrThrow(toolArgs.card_id);

          let existingNote:
            | Awaited<ReturnType<NonNullable<Store['listTaskNotes']>>>[number]
            | undefined;
          if (toolArgs.note_id !== undefined) {
            const listTaskNotes = assertStoreMethod(targetStore, 'listTaskNotes');
            const notes = await listTaskNotes(toolArgs.card_id);
            existingNote = notes.find((n) => n.id === toolArgs.note_id);
            if (!existingNote) {
              throw errors.notFound(
                `Task note '${toolArgs.note_id}' not found on card '${toolArgs.card_id}'`,
                { note_id: toolArgs.note_id, card_id: toolArgs.card_id },
              );
            }
            if (existingNote.author_type === 'user') {
              throw errors.policyDenied(
                `Agent '${actor.actor_id}' cannot attach artifacts to a human-authored task note`,
                { note_id: existingNote.id },
              );
            }
          }

          const kind =
            toolArgs.kind ??
            (mimeType.toLowerCase().startsWith('image/') ? 'image' : 'file');
          const artifactsDir = resolveArtifactsDir(resolved, options);
          const sha256 = await writeContentAddressedBlob(artifactsDir, bytes);

          const artifactIdemKey =
            toolArgs.idempotency_key !== undefined
              ? `${toolArgs.idempotency_key}:artifact`
              : undefined;
          const created = await targetStore.createArtifact(
            {
              card_id: toolArgs.card_id,
              agent_id: toolArgs.agent_id,
              kind,
              mime_type: mimeType,
              sha256,
              byte_size: bytes.byteLength,
              storage_path: sha256,
              label: toolArgs.label ?? null,
              ...(artifactIdemKey !== undefined ? { idempotency_key: artifactIdemKey } : {}),
            },
            actor,
          );

          let linkedNote = undefined;
          let latestSeq = created.event.seq;

          if (existingNote !== undefined) {
            const updateTaskNote = assertStoreMethod(targetStore, 'updateTaskNote');
            const noteIdemKey =
              toolArgs.idempotency_key !== undefined
                ? `${toolArgs.idempotency_key}:note`
                : undefined;
            const updatedNote = await updateTaskNote(
              {
                id: existingNote.id,
                body: existingNote.body,
                attachment_ids: Array.from(
                  new Set([...existingNote.attachment_ids, created.artifact.id]),
                ),
                ...(noteIdemKey !== undefined ? { idempotency_key: noteIdemKey } : {}),
              },
              actor,
            );
            linkedNote = updatedNote.note;
            latestSeq = updatedNote.event.seq;
          } else if (toolArgs.note_body !== undefined) {
            const createTaskNote = assertStoreMethod(targetStore, 'createTaskNote');
            const noteIdemKey =
              toolArgs.idempotency_key !== undefined
                ? `${toolArgs.idempotency_key}:note`
                : undefined;
            const createdNote = await createTaskNote(
              {
                card_id: toolArgs.card_id,
                kind: toolArgs.note_kind ?? 'note',
                body: toolArgs.note_body,
                attachment_ids: [created.artifact.id],
                ...(noteIdemKey !== undefined ? { idempotency_key: noteIdemKey } : {}),
              },
              actor,
            );
            linkedNote = createdNote.note;
            latestSeq = createdNote.event.seq;
          }

          const output: z.infer<typeof AttachArtifactOutputSchema> = {
            artifact: created.artifact,
            ...(linkedNote !== undefined ? { note: linkedNote } : {}),
            event_seq: latestSeq,
          };

          if (toolArgs.idempotency_key !== undefined) {
            await targetStore.saveIdempotencyRecord({
              idempotency_key: toolArgs.idempotency_key,
              tool_name: 'attach_artifact',
              actor_id: actor.actor_id,
              response_json: JSON.stringify(output),
            });
          }

          return { output, event_seq: latestSeq };
        },
      );
    },
  );

  server.registerTool(
    'finish_task',
    {
      description: compressDesc(
        'Finish a claimed in_progress task with summary and optional Git receipt metadata, honoring Verified YOLO intermediate auto-done vs fail-closed review escalation.',
      ),
      inputSchema: withProjectSelector(FinishTaskInputSchema.shape),
      outputSchema: FinishTaskOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, FinishTaskOutputSchema, async (targetStore) => {
        const finishTask = assertStoreMethod(targetStore, 'finishTask');
        const input: FinishTaskInput = {
          card_id: toolArgs.card_id,
          agent_id: toolArgs.agent_id,
          session_id: toolArgs.session_id,
          lease_token: toolArgs.lease_token,
          summary: toolArgs.summary,
          ...(toolArgs.agent_model !== undefined
            ? { agent_model: toolArgs.agent_model }
            : {}),
          ...(toolArgs.role !== undefined ? { role: toolArgs.role } : {}),
          ...(toolArgs.harness !== undefined ? { harness: toolArgs.harness } : {}),
          ...(toolArgs.expected_version !== undefined
            ? { expected_version: toolArgs.expected_version }
            : {}),
          ...(toolArgs.pr_url !== undefined ? { pr_url: toolArgs.pr_url } : {}),
          ...(toolArgs.receipt !== undefined ? { receipt: toolArgs.receipt } : {}),
          ...(toolArgs.artifact_ids !== undefined
            ? { artifact_ids: toolArgs.artifact_ids }
            : {}),
          ...(toolArgs.last_seen_seq !== undefined
            ? { last_seen_seq: toolArgs.last_seen_seq }
            : {}),
          ...(toolArgs.ack_card_version !== undefined
            ? { ack_card_version: toolArgs.ack_card_version }
            : {}),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const result = await finishTask(input, buildAgentActor(toolArgs));
        const card = await targetStore.getCardOrThrow(result.card_id);
        return {
          output: {
            ...result,
            card,
            result_column: result.column,
            yolo_escalated: result.yolo_outcome === 'escalated_to_review',
          },
          event_seq: result.event_seq,
        };
      });
    },
  );

  server.registerTool(
    'create_group',
    {
      description: compressDesc(
        'Create a workstream task group with a clean 2-6 char uppercase prefix (e.g. UI, AUTH, API, CORE, QA) for sequential display IDs and organized Graph lanes.',
      ),
      inputSchema: withProjectSelector(CreateGroupInputSchema.shape),
      outputSchema: CreateGroupOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, CreateGroupOutputSchema, async (targetStore) => {
        const createGroup = assertStoreMethod(targetStore, 'createGroup');
        const input: CreateGroupInput = {
          name: toolArgs.name,
          prefix: toolArgs.prefix,
          ...(toolArgs.id !== undefined ? { id: toolArgs.id } : {}),
          ...(toolArgs.color !== undefined ? { color: toolArgs.color } : {}),
          ...(toolArgs.position !== undefined ? { position: toolArgs.position } : {}),
          ...(toolArgs.next_seq !== undefined ? { next_seq: toolArgs.next_seq } : {}),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const created = await createGroup(input, buildAgentActor(toolArgs));
        return {
          output: {
            group: created.group,
            event_seq: created.event.seq,
          },
          event_seq: created.event.seq,
        };
      });
    },
  );

  server.registerTool(
    'add_note',
    {
      description: compressDesc(
        'Append a structured task note (note, question, change_request, plan, summary, system) to a card with optional attachment_ids. To explicitly confirm an operator reply, pass ack_note_id and ack_revision (edited_at or created_at from board_snapshot notes_card_id) and explain your next action in body.',
      ),
      inputSchema: withProjectSelector(AddNoteInputSchema.shape),
      outputSchema: AddNoteOutputSchema.shape,
      annotations: mutationAnnotations,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(project, AddNoteOutputSchema, async (targetStore) => {
        const createTaskNote = assertStoreMethod(targetStore, 'createTaskNote');
        let body = toolArgs.body;
        if (body.startsWith('[bates-ack:')) throw errors.validation('Use ack_note_id to acknowledge a reply');
        if (toolArgs.ack_note_id !== undefined || toolArgs.ack_revision !== undefined) {
          const notes = await assertStoreMethod(targetStore, 'listTaskNotes')(toolArgs.card_id);
          const reply = notes.find(n => n.id === toolArgs.ack_note_id);
          if (!reply || reply.author_type !== 'user' || (reply.edited_at ?? reply.created_at) !== toolArgs.ack_revision) {
            throw errors.validation('Read the current operator reply with board_snapshot notes_card_id before acknowledging');
          }
          body = '[bates-ack:' + encodeURIComponent(reply.id) + ':' +
            encodeURIComponent(reply.edited_at ?? reply.created_at) + ']\n' + body;
        }
        const input: CreateTaskNoteInput = {
          card_id: toolArgs.card_id,
          body,
          ...(toolArgs.id !== undefined ? { id: toolArgs.id } : {}),
          ...(toolArgs.kind !== undefined ? { kind: toolArgs.kind } : {}),
          ...(toolArgs.attachment_ids !== undefined
            ? { attachment_ids: toolArgs.attachment_ids }
            : {}),
          ...(toolArgs.idempotency_key !== undefined
            ? { idempotency_key: toolArgs.idempotency_key }
            : {}),
        };
        const created = await createTaskNote(input, buildAgentActor(toolArgs));
        return {
          output: {
            note: created.note,
            card: created.card,
            event_seq: created.event.seq,
          },
          event_seq: created.event.seq,
        };
      });
    },
  );
}
