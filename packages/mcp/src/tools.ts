import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_TOOL_SCHEMAS,
  isBureauhausError,
  type ActorContext,
  type AgentRole,
  type CommentCardInput,
  type CreateCardInput,
  type CreateTaskOutput,
  type EventRecord,
  type ProposeDecisionRecordInput,
  type Store,
} from '@bureauhaus/core';

export interface BureauhausMcpOptions {
  onEvent?: ((event: EventRecord) => void) | undefined;
  getDetectedHarness?: (() => string) | undefined;
}

interface ActorFields {
  agent_id: string;
  session_id?: string | undefined;
  agent_model?: string | undefined;
  role?: AgentRole | undefined;
  harness?: string | undefined;
}

interface MutationOutcome<T> {
  output: T;
  event_seq: number;
}

function buildAgentActor(
  args: ActorFields,
  getDetectedHarness?: () => string,
): ActorContext {
  const detectedHarness = getDetectedHarness?.();
  const resolvedHarness =
    args.harness ??
    (detectedHarness !== undefined && detectedHarness.length > 0
      ? detectedHarness
      : undefined);
  return {
    actor_type: 'agent',
    actor_id: args.agent_id,
    ...(args.session_id !== undefined ? { session_id: args.session_id } : {}),
    ...(args.agent_model !== undefined ? { agent_model: args.agent_model } : {}),
    ...(args.role !== undefined ? { role: args.role } : {}),
    ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
  };
}

function formatToolSuccess<T extends Record<string, unknown>>(
  outputSchema: z.ZodType<T>,
  payload: unknown,
): CallToolResult {
  const validated = outputSchema.parse(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(validated) }],
    structuredContent: validated,
  };
}

function formatToolError(err: unknown): CallToolResult {
  if (isBureauhausError(err)) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              code: err.code,
              statusCode: err.statusCode,
              message: err.message,
              ...(err.details !== undefined ? { details: err.details } : {}),
            },
          }),
        },
      ],
    };
  }

  if (err instanceof z.ZodError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              code: 'VALIDATION_ERROR',
              statusCode: 400,
              message: 'Validation error',
              details: { issues: err.issues },
            },
          }),
        },
      ],
    };
  }

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            statusCode: 500,
            message: err instanceof Error ? err.message : String(err),
          },
        }),
      },
    ],
  };
}

async function runReadOnly<T extends Record<string, unknown>>(
  outputSchema: z.ZodType<T>,
  fn: () => Promise<T>,
): Promise<CallToolResult> {
  try {
    const output = await fn();
    return formatToolSuccess(outputSchema, output);
  } catch (err) {
    return formatToolError(err);
  }
}

async function emitNewEvents(
  store: Store,
  seqBefore: number,
  eventSeq: number,
  onEvent: ((event: EventRecord) => void) | undefined,
): Promise<void> {
  if (!onEvent || eventSeq <= seqBefore) {
    return;
  }
  const events = await store.listEventsSince(seqBefore);
  for (const event of events) {
    if (event.seq <= eventSeq) {
      onEvent(event);
    }
  }
}

async function runMutation<T extends Record<string, unknown>>(
  store: Store,
  outputSchema: z.ZodType<T>,
  onEvent: ((event: EventRecord) => void) | undefined,
  fn: () => Promise<MutationOutcome<T>>,
): Promise<CallToolResult> {
  try {
    const seqBefore = onEvent ? await store.getLatestEventSeq() : 0;
    const { output, event_seq } = await fn();
    await emitNewEvents(store, seqBefore, event_seq, onEvent);
    return formatToolSuccess(outputSchema, output);
  } catch (err) {
    return formatToolError(err);
  }
}

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
};

const MUTATION_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
};

/**
 * Registers all 12 canonical Bureauhaus MCP tools on an McpServer instance.
 */
export function registerBureauhausTools(
  server: McpServer,
  store: Store,
  options?: BureauhausMcpOptions,
): void {
  const onEvent = options?.onEvent;
  const getDetectedHarness = options?.getDetectedHarness;

  server.registerTool(
    'board_snapshot',
    {
      description:
        'Return a token-budgeted summary of board column counts, cards, active agents, pending_feedback_cards, and latest event sequence.',
      inputSchema: MCP_TOOL_SCHEMAS.board_snapshot.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.board_snapshot.output.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runReadOnly(MCP_TOOL_SCHEMAS.board_snapshot.output, () =>
        store.getBoardSnapshot(args),
      ),
  );

  server.registerTool(
    'next_task',
    {
      description:
        'Return unblocked, unclaimed ready cards in priority/rank order (boosting needs_agent_sync cards first) along with WIP status and pending_feedback_cards.',
      inputSchema: MCP_TOOL_SCHEMAS.next_task.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.next_task.output.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runReadOnly(MCP_TOOL_SCHEMAS.next_task.output, () => store.nextTask(args)),
  );

  server.registerTool(
    'claim_task',
    {
      description:
        'Atomically claim a ready/backlog card with CAS version checking and receive a monotonic fencing lease token.',
      inputSchema: MCP_TOOL_SCHEMAS.claim_task.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.claim_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(store, MCP_TOOL_SCHEMAS.claim_task.output, onEvent, async () => {
        const output = await store.claimCard(
          args,
          buildAgentActor(args, getDetectedHarness),
        );
        return { output, event_seq: output.event_seq };
      }),
  );

  server.registerTool(
    'heartbeat',
    {
      description:
        'Renew an active claim lease, check inbox for operator edits or unread human comments (using last_seen_seq), and acknowledge card edits via ack_card_version.',
      inputSchema: MCP_TOOL_SCHEMAS.heartbeat.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.heartbeat.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(store, MCP_TOOL_SCHEMAS.heartbeat.output, onEvent, async () => {
        const output = await store.heartbeatLease(
          args,
          buildAgentActor(args, getDetectedHarness),
        );
        return { output, event_seq: output.event_seq };
      }),
  );

  server.registerTool(
    'post_progress',
    {
      description:
        'Append a lease-fenced progress update, receive inbox feedback (unread human comments / card edits), and optionally acknowledge via ack_card_version.',
      inputSchema: MCP_TOOL_SCHEMAS.post_progress.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.post_progress.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(
        store,
        MCP_TOOL_SCHEMAS.post_progress.output,
        onEvent,
        async () => {
          const output = await store.postProgress(
            args,
            buildAgentActor(args, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      ),
  );

  server.registerTool(
    'comment',
    {
      description:
        'Append an agent comment (note, question, blocker, or review_note) to a card.',
      inputSchema: MCP_TOOL_SCHEMAS.comment.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.comment.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(store, MCP_TOOL_SCHEMAS.comment.output, onEvent, async () => {
        const input: CommentCardInput = {
          card_id: args.card_id,
          body: args.body,
          ...(args.kind !== undefined ? { kind: args.kind } : {}),
          ...(args.artifact_ids !== undefined
            ? { artifact_ids: args.artifact_ids }
            : {}),
          ...(args.idempotency_key !== undefined
            ? { idempotency_key: args.idempotency_key }
            : {}),
        };
        const output = await store.commentOnCard(
          input,
          buildAgentActor(args, getDetectedHarness),
        );
        return { output, event_seq: output.event_seq };
      }),
  );

  server.registerTool(
    'request_review',
    {
      description:
        'Move a claimed card into review; fails with CARD_UPDATED_ACK_REQUIRED if the operator edited the card since claim without matching ack_card_version.',
      inputSchema: MCP_TOOL_SCHEMAS.request_review.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.request_review.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(
        store,
        MCP_TOOL_SCHEMAS.request_review.output,
        onEvent,
        async () => {
          const output = await store.requestReview(
            args,
            buildAgentActor(args, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      ),
  );

  server.registerTool(
    'complete_task',
    {
      description:
        'Complete a claimed card with a proof-of-work receipt; fails with CARD_UPDATED_ACK_REQUIRED if the operator edited the card since claim without matching ack_card_version.',
      inputSchema: MCP_TOOL_SCHEMAS.complete_task.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.complete_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(
        store,
        MCP_TOOL_SCHEMAS.complete_task.output,
        onEvent,
        async () => {
          const output = await store.completeCard(
            args,
            buildAgentActor(args, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      ),
  );

  server.registerTool(
    'release_task',
    {
      description:
        'Voluntarily release an active claim lease and return the card to ready, backlog, or blocked.',
      inputSchema: MCP_TOOL_SCHEMAS.release_task.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.release_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(
        store,
        MCP_TOOL_SCHEMAS.release_task.output,
        onEvent,
        async () => {
          const output = await store.releaseCard(
            args,
            buildAgentActor(args, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      ),
  );

  server.registerTool(
    'create_task',
    {
      description:
        'Create a new card with optional DAG dependencies (cycle-checked), department, repo, and target release.',
      inputSchema: MCP_TOOL_SCHEMAS.create_task.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.create_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(store, MCP_TOOL_SCHEMAS.create_task.output, onEvent, async () => {
        const input: CreateCardInput = {
          title: args.title,
          ...(args.id !== undefined ? { id: args.id } : {}),
          ...(args.description !== undefined
            ? { description: args.description }
            : {}),
          ...(args.column !== undefined ? { column: args.column } : {}),
          ...(args.priority !== undefined ? { priority: args.priority } : {}),
          ...(args.department !== undefined ? { department: args.department } : {}),
          ...(args.repo !== undefined ? { repo: args.repo } : {}),
          ...(args.branch !== undefined ? { branch: args.branch } : {}),
          ...(args.worktree_path !== undefined
            ? { worktree_path: args.worktree_path }
            : {}),
          ...(args.target_release !== undefined
            ? { target_release: args.target_release }
            : {}),
          ...(args.semver_bump !== undefined
            ? { semver_bump: args.semver_bump }
            : {}),
          ...(args.depends_on !== undefined ? { depends_on: args.depends_on } : {}),
          ...(args.tags !== undefined ? { tags: args.tags } : {}),
          ...(args.max_reclaims !== undefined
            ? { max_reclaims: args.max_reclaims }
            : {}),
          ...(args.metadata !== undefined
            ? { metadata_json: JSON.stringify(args.metadata) }
            : {}),
          ...(args.idempotency_key !== undefined
            ? { idempotency_key: args.idempotency_key }
            : {}),
        };
        const created = await store.createCard(
          input,
          buildAgentActor(args, getDetectedHarness),
        );
        const output: CreateTaskOutput = {
          card: created.card,
          depends_on: created.depends_on,
          event_seq: created.event.seq,
        };
        return { output, event_seq: output.event_seq };
      }),
  );

  server.registerTool(
    'propose_decision',
    {
      description:
        'Propose a scoped policy rule; detects contradictions against active rules and opens a blocking conflict card when needed.',
      inputSchema: MCP_TOOL_SCHEMAS.propose_decision.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.propose_decision.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) =>
      runMutation(
        store,
        MCP_TOOL_SCHEMAS.propose_decision.output,
        onEvent,
        async () => {
          const input: ProposeDecisionRecordInput = {
            title: args.title,
            rationale: args.rationale,
            scope: args.scope,
            rule_kind: args.rule_kind,
            rule_key: args.rule_key,
            rule_value: args.rule_value,
            ...(args.scope_target !== undefined
              ? { scope_target: args.scope_target }
              : {}),
            ...(args.review_after !== undefined
              ? { review_after: args.review_after }
              : {}),
            ...(args.idempotency_key !== undefined
              ? { idempotency_key: args.idempotency_key }
              : {}),
          };
          const output = await store.proposeDecision(
            input,
            buildAgentActor(args, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      ),
  );

  server.registerTool(
    'get_policy',
    {
      description:
        'Return token-budgeted active policy rules applicable to the calling agent, department, repo, model, or card.',
      inputSchema: MCP_TOOL_SCHEMAS.get_policy.input.shape,
      outputSchema: MCP_TOOL_SCHEMAS.get_policy.output.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runReadOnly(MCP_TOOL_SCHEMAS.get_policy.output, () => store.getPolicy(args)),
  );
}
