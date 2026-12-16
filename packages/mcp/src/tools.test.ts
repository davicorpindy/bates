import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  BoardSnapshotOutputSchema,
  DefaultDagEngine,
  EVENT_TYPES,
  GitReceiptVerifier,
  MCP_TOOL_NAMES,
  SqliteStore,
  registerProject,
  saveProjectsRegistry,
  type ActorContext,
  type EventRecord,
  type PolicyEvaluator,
  type StoreDependencies,
} from '@bates/core';
import {
  BOTH_RUNTIME_DIRECTIVE,
  CAVEMAN_RUNTIME_DIRECTIVE,
  PONYTAIL_RUNTIME_DIRECTIVE,
} from '@bates/policy';
import { createBatesMcpServer } from './server-factory.js';
import {
  BATES_MCP_TOOL_NAMES,
  fileUriToFsPath,
  readCachedUpdateNotice,
} from './tools.js';

interface TestHarness {
  store: SqliteStore;
  client: Client;
  events: EventRecord[];
  close: () => Promise<void>;
}

const OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_test',
};

async function createTestHarness(
  depsOverride: Partial<StoreDependencies> = {},
): Promise<TestHarness> {
  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    ...depsOverride,
  });

  const events: EventRecord[] = [];
  const server = createBatesMcpServer(store, {
    onEvent: (event) => {
      events.push(event);
    },
  });

  const client = new Client({
    name: 'bates-test-client',
    version: '0.1.0-dev',
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    store,
    client,
    events,
    close: async () => {
      await Promise.allSettled([client.close(), server.close()]);
      await store.close();
    },
  };
}

function parseToolJson<T = Record<string, unknown>>(
  result: Awaited<ReturnType<Client['callTool']>>,
): T {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  if (
    !first ||
    typeof first !== 'object' ||
    !('type' in first) ||
    first.type !== 'text' ||
    !('text' in first) ||
    typeof first.text !== 'string'
  ) {
    throw new Error('Expected text content in MCP tool result');
  }
  return JSON.parse(first.text) as T;
}

function readResourceText(
  result: Awaited<ReturnType<Client['readResource']>>,
): string {
  const first = result.contents[0];
  if (!first || !('text' in first)) {
    throw new Error('Expected text content in MCP resource result');
  }
  return first.text;
}

const activeHarnesses: TestHarness[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'bureauhaus-mcp-tools-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop();
    if (harness) {
      await harness.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/mcp 12-tool core, project routing & resources', () => {
  it('lists all 27 Bates tools (12 core + 3 project + 11 Kanvas + pstack) and executes the full lifecycle end-to-end', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store, events } = harness;

    // 1. Verify all 27 tools (12 canonical core + 3 project + 11 Kanvas + pstack) are registered
    const listedTools = await client.listTools();
    expect(listedTools.tools).toHaveLength(BATES_MCP_TOOL_NAMES.length);
    expect(listedTools.tools.slice(0, 12).map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(listedTools.tools.map((t) => t.name)).toEqual([...BATES_MCP_TOOL_NAMES]);

    // 2. create_task (prerequisite + dependent + releasable card)
    const depCreateRes = await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_plan',
        agent_model: 'gemini-2.5-flash',
        id: 'c_dep',
        title: 'Prerequisite task',
        description: 'Build core schema',
        column: 'ready',
        priority: 'P0',
        department: 'core',
        repo: 'bureauhaus',
        semver_bump: 'minor',
        tags: ['wave-1'],
        metadata: { owner: 'planner_1' },
      },
    });
    expect(depCreateRes.isError).not.toBe(true);
    const depCreated = parseToolJson<{
      card: { id: string; column: string; metadata_json: string };
      depends_on: string[];
      event_seq: number;
    }>(depCreateRes);
    expect(depCreated.card.id).toBe('c_dep');
    expect(depCreated.card.column).toBe('ready');
    expect(JSON.parse(depCreated.card.metadata_json)).toEqual({ owner: 'planner_1' });
    expect(depCreateRes.structuredContent).toEqual(depCreated);

    const mainCreateRes = await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_plan',
        id: 'c_main',
        title: 'Dependent task',
        column: 'ready',
        priority: 'P1',
        department: 'core',
        repo: 'bureauhaus',
        depends_on: ['c_dep'],
      },
    });
    expect(mainCreateRes.isError).not.toBe(true);
    const mainCreated = parseToolJson<{
      card: { id: string };
      depends_on: string[];
      event_seq: number;
    }>(mainCreateRes);
    expect(mainCreated.depends_on).toEqual(['c_dep']);

    const releaseCardRes = await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_plan',
        id: 'c_release',
        title: 'Releasable task',
        column: 'ready',
        priority: 'P2',
        department: 'core',
      },
    });
    expect(releaseCardRes.isError).not.toBe(true);

    // 3. board_snapshot
    const snapshotRes = await client.callTool({
      name: 'board_snapshot',
      arguments: { department: 'core' },
    });
    expect(snapshotRes.isError).not.toBe(true);
    const snapshot = BoardSnapshotOutputSchema.parse(parseToolJson(snapshotRes));
    expect(snapshot.counts.ready).toBe(3);
    expect(snapshot.ready_count).toBe(2); // c_main is blocked by c_dep
    expect(snapshot.cards.find((c) => c.id === 'c_main')?.blocked_by).toEqual(['c_dep']);

    // 4. next_task
    const nextRes = await client.callTool({
      name: 'next_task',
      arguments: {
        agent_id: 'worker_1',
        department: 'core',
      },
    });
    expect(nextRes.isError).not.toBe(true);
    const nextData = parseToolJson<{
      candidates: Array<{ id: string }>;
      total_ready: number;
      wip_status: { current: number; exceeded: boolean };
    }>(nextRes);
    expect(nextData.total_ready).toBe(2);
    expect(nextData.candidates.map((c) => c.id)).toEqual(['c_dep', 'c_release']);
    expect(nextData.wip_status.exceeded).toBe(false);

    // 5. claim_task
    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        agent_model: 'gemini-2.5-flash',
        lease_ttl_seconds: 120,
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claimData = parseToolJson<{
      card_id: string;
      lease_id: string;
      lease_token: number;
      version: number;
      column: string;
      event_seq: number;
    }>(claimRes);
    expect(claimData.card_id).toBe('c_dep');
    expect(claimData.lease_token).toBe(1);
    expect(claimData.column).toBe('in_progress');
    expect(claimData.version).toBe(2);

    // 6. heartbeat
    const hbRes = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        lease_token: claimData.lease_token,
        extend_seconds: 300,
        progress_note: 'Running typecheck',
      },
    });
    expect(hbRes.isError).not.toBe(true);
    const hbData = parseToolJson<{
      lease_token: number;
      event_seq: number;
    }>(hbRes);
    expect(hbData.lease_token).toBe(1);

    // 7. post_progress
    const progressRes = await client.callTool({
      name: 'post_progress',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        lease_token: claimData.lease_token,
        summary: 'Implemented core tool registration',
        percent_complete: 60,
        metadata: { tests_passing: 12 },
      },
    });
    expect(progressRes.isError).not.toBe(true);
    const progressData = parseToolJson<{
      card_id: string;
      lease_token: number;
      event_seq: number;
    }>(progressRes);
    expect(progressData.lease_token).toBe(1);

    // 8. comment
    const commentRes = await client.callTool({
      name: 'comment',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        body: 'Ready for initial review',
        kind: 'note',
      },
    });
    expect(commentRes.isError).not.toBe(true);
    const commentData = parseToolJson<{
      card_id: string;
      event_id: string;
      event_seq: number;
    }>(commentRes);
    expect(commentData.card_id).toBe('c_dep');

    // 9. request_review
    const reviewRes = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        lease_token: claimData.lease_token,
        summary: 'All checks green',
        pr_url: 'https://example.local/pr/9',
      },
    });
    expect(reviewRes.isError).not.toBe(true);
    const reviewData = parseToolJson<{
      column: string;
      version: number;
      receipt_id: string | null;
    }>(reviewRes);
    expect(reviewData.column).toBe('review');
    expect(reviewData.receipt_id).toBeNull();

    // 10. complete_task (with proof-of-work receipt)
    const completeRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_dep',
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        lease_token: claimData.lease_token,
        summary: 'Done with verified test receipt',
        receipt: {
          branch: 'feat/t009-mcp-core',
          commit_shas: ['abcdef1234567890'],
          diffstat: '4 files changed, 200 insertions(+)',
          test_command: 'npm run test:run',
          test_exit_code: 0,
          test_output_tail: 'passed',
        },
      },
    });
    expect(completeRes.isError).not.toBe(true);
    const completeData = parseToolJson<{
      card_id: string;
      column: string;
      lease_status: string;
      receipt: { id: string; verification_mode: string };
    }>(completeRes);
    expect(completeData.column).toBe('done');
    expect(completeData.lease_status).toBe('completed');

    // Verify c_main is now unblocked in next_task
    const unblockedNextRes = await client.callTool({
      name: 'next_task',
      arguments: { agent_id: 'worker_1', department: 'core' },
    });
    const unblockedNext = parseToolJson<{ candidates: Array<{ id: string }> }>(
      unblockedNextRes,
    );
    expect(unblockedNext.candidates.map((c) => c.id)).toEqual(['c_main', 'c_release']);

    // 11. release_task (claim c_release then release back to ready)
    const claimReleaseRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_release',
        agent_id: 'worker_2',
        session_id: 'sess_work_2',
      },
    });
    const claimRelease = parseToolJson<{ lease_token: number }>(claimReleaseRes);
    const releaseRes = await client.callTool({
      name: 'release_task',
      arguments: {
        card_id: 'c_release',
        agent_id: 'worker_2',
        session_id: 'sess_work_2',
        lease_token: claimRelease.lease_token,
        target_column: 'ready',
        reason: 'Switching to higher priority task',
      },
    });
    expect(releaseRes.isError).not.toBe(true);
    const releaseData = parseToolJson<{
      column: string;
      lease_status: string;
    }>(releaseRes);
    expect(releaseData.column).toBe('ready');
    expect(releaseData.lease_status).toBe('released');

    // 12. propose_decision & 13. get_policy
    const propRes = await client.callTool({
      name: 'propose_decision',
      arguments: {
        agent_id: 'architect_1',
        session_id: 'sess_arch',
        title: 'Require tests before completion',
        rationale: 'Prevent unverified code from landing',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'require',
        rule_key: 'tests_before_done',
        rule_value: 'true',
      },
    });
    expect(propRes.isError).not.toBe(true);
    const propData = parseToolJson<{
      decision: { id: string; status: string; version: number };
      conflicts_with: unknown;
      conflict_card_id: string | null;
    }>(propRes);
    expect(propData.decision.status).toBe('proposed');
    expect(propData.conflicts_with).toBeNull();
    expect(propData.conflict_card_id).toBeNull();

    await store.updateDecision(
      {
        id: propData.decision.id,
        expected_version: propData.decision.version,
        status: 'active',
        approved_by: 'operator_test',
        approved_at: new Date().toISOString(),
      },
      OPERATOR_ACTOR,
    );

    const policyRes = await client.callTool({
      name: 'get_policy',
      arguments: {
        department: 'core',
      },
    });
    expect(policyRes.isError).not.toBe(true);
    const policyData = parseToolJson<{
      rules: Array<{ id: string; rule_key: string; rule_value: string }>;
      source_hash: string | null;
      truncated: boolean;
    }>(policyRes);
    expect(policyData.rules).toHaveLength(1);
    expect(policyData.rules[0]?.rule_key).toBe('tests_before_done');
    expect(policyData.source_hash).toMatch(/^[a-f0-9]{64}$/);

    // Conflicting decision creates a conflict card
    const conflictPropRes = await client.callTool({
      name: 'propose_decision',
      arguments: {
        agent_id: 'worker_1',
        session_id: 'sess_work_1',
        title: 'Skip tests on core',
        rationale: 'Attempt contradiction',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'require',
        rule_key: 'tests_before_done',
        rule_value: 'false',
      },
    });
    expect(conflictPropRes.isError).not.toBe(true);
    const conflictData = parseToolJson<{
      decision: { status: string };
      conflicts_with: { id: string } | null;
      conflict_card_id: string | null;
    }>(conflictPropRes);
    expect(conflictData.decision.status).toBe('conflict');
    expect(conflictData.conflicts_with?.id).toBe(propData.decision.id);
    expect(conflictData.conflict_card_id).toBeTruthy();

    // Verify ActorContext stamping & onEvent firing on mutations
    const createEvent = events.find(
      (e) => e.entity_id === 'c_dep' && e.event_type === EVENT_TYPES.CARD_CREATED,
    );
    expect(createEvent).toMatchObject({
      actor_type: 'agent',
      actor_id: 'planner_1',
      session_id: 'sess_plan',
      agent_model: 'gemini-2.5-flash',
    });
    expect(events.some((e) => e.event_type === EVENT_TYPES.CARD_COMPLETED)).toBe(true);
    expect(events.some((e) => e.event_type === EVENT_TYPES.DECISION_CONFLICT)).toBe(true);
  });

  it('persists an explicit human approval requirement through create_task', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const created = await harness.client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_plan',
        title: 'Check the studio',
        requires_approval: true,
      },
    });
    expect(created.isError).not.toBe(true);
    expect(parseToolJson<{card: {requires_approval:boolean}}>(created).card.requires_approval).toBe(true);
    expect((await harness.store.listCards())[0]?.requires_approval).toBe(true);
  });

  it('serves board and skill resources (board://snapshot, board://card/{id}, policy://agents-md, ui://bates/studio)', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;

    const listedResources = await client.listResources();
    expect(listedResources.resources.map((r) => r.uri)).toEqual([
      'board://snapshot',
      'policy://agents-md',
      'ui://bates/studio',
      'pstack://skills/poteto-mode',
      'pstack://skills/how',
      'pstack://skills/unslop',
      'pstack://skills/principle-prove-it-works',
    ]);

    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map((t) => t.uriTemplate)).toEqual([
      'board://card/{id}',
    ]);

    await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_res',
        id: 'c_res_1',
        title: 'Resource parent',
        column: 'ready',
        department: 'core',
      },
    });
    await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'planner_1',
        session_id: 'sess_res',
        id: 'c_res_2',
        title: 'Resource child',
        column: 'ready',
        department: 'core',
        depends_on: ['c_res_1'],
      },
    });
    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_res_1',
        agent_id: 'worker_res',
        session_id: 'sess_res',
      },
    });
    expect(claimRes.isError).not.toBe(true);

    // Dynamic template list now includes both cards
    const populatedResources = await client.listResources();
    expect(populatedResources.resources.map((r) => r.uri)).toEqual([
      'board://snapshot',
      'policy://agents-md',
      'ui://bates/studio',
      'pstack://skills/poteto-mode',
      'pstack://skills/how',
      'pstack://skills/unslop',
      'pstack://skills/principle-prove-it-works',
      'board://card/c_res_1',
      'board://card/c_res_2',
    ]);

    // 1. board://snapshot
    const snapRead = await client.readResource({ uri: 'board://snapshot' });
    const snapText = readResourceText(snapRead);
    const parsedSnap = BoardSnapshotOutputSchema.parse(JSON.parse(snapText));
    expect(parsedSnap.counts.in_progress).toBe(1);
    expect(parsedSnap.counts.ready).toBe(1);

    // 2. board://card/{id}
    const card1Read = await client.readResource({ uri: 'board://card/c_res_1' });
    const card1Payload = JSON.parse(readResourceText(card1Read)) as {
      card: { id: string; column: string };
      blocked_by: string[];
      active_lease: { agent_id: string; lease_token: number } | null;
      receipts: unknown[];
      artifacts: unknown[];
    };
    expect(card1Payload.card.id).toBe('c_res_1');
    expect(card1Payload.blocked_by).toEqual([]);
    expect(card1Payload.active_lease?.agent_id).toBe('worker_res');
    expect(card1Payload.receipts).toEqual([]);
    expect(card1Payload.artifacts).toEqual([]);

    const card2Read = await client.readResource({ uri: 'board://card/c_res_2' });
    const card2Payload = JSON.parse(readResourceText(card2Read)) as {
      blocked_by: string[];
      active_lease: unknown;
    };
    expect(card2Payload.blocked_by).toEqual(['c_res_1']);
    expect(card2Payload.active_lease).toBeNull();

    // Attach artifact and complete c_res_1 -> board://card/c_res_1 includes receipts & artifacts
    const { artifact } = await store.createArtifact(
      {
        card_id: 'c_res_1',
        agent_id: 'worker_res',
        kind: 'report',
        mime_type: 'text/plain',
        sha256: 'b'.repeat(64),
        byte_size: 42,
        storage_path: '/tmp/report.txt',
        label: 'test-report',
      },
      OPERATOR_ACTOR,
    );
    const claimResPayload = parseToolJson<{ lease_token: number }>(claimRes);
    const completeRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_res_1',
        agent_id: 'worker_res',
        session_id: 'sess_res',
        lease_token: claimResPayload.lease_token,
        receipt: {
          branch: 'feat/t009-mcp-core',
          commit_shas: ['1234567890abcdef'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
          artifact_ids: [artifact.id],
        },
      },
    });
    expect(completeRes.isError).not.toBe(true);

    const completedCardRead = await client.readResource({ uri: 'board://card/c_res_1' });
    const completedCardPayload = JSON.parse(readResourceText(completedCardRead)) as {
      card: { column: string };
      active_lease: unknown;
      receipts: Array<{ branch: string }>;
      artifacts: Array<{ id: string }>;
    };
    expect(completedCardPayload.card.column).toBe('done');
    expect(completedCardPayload.active_lease).toBeNull();
    expect(completedCardPayload.receipts).toHaveLength(1);
    expect(completedCardPayload.receipts[0]?.branch).toBe('feat/t009-mcp-core');
    expect(completedCardPayload.artifacts.map((a) => a.id)).toEqual([artifact.id]);

    // Missing card resource returns clean error without crashing server
    await expect(
      client.readResource({ uri: 'board://card/missing_card' }),
    ).rejects.toThrow(/missing_card/);

    // 3. policy://agents-md
    const emptyPolicyRead = await client.readResource({ uri: 'policy://agents-md' });
    expect(readResourceText(emptyPolicyRead)).toContain('No active policy rules');

    const proposed = await store.proposeDecision(
      {
        title: 'Use Flash by default',
        rationale: 'Cost guardrail',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'default_tier',
        rule_value: 'cheap',
      },
      OPERATOR_ACTOR,
    );
    await store.updateDecision(
      {
        id: proposed.decision.id,
        expected_version: proposed.decision.version,
        status: 'active',
        approved_by: 'operator_test',
        approved_at: new Date().toISOString(),
      },
      OPERATOR_ACTOR,
    );

    const activePolicyRead = await client.readResource({ uri: 'policy://agents-md' });
    const policyMd = readResourceText(activePolicyRead);
    expect(policyMd).toContain('# Bates Active Policy');
    expect(policyMd).toContain('[global] require `default_tier`');
    expect(policyMd).toContain('cheap');
  });

  it('maps domain errors (RECEIPT_REQUIRED, RECEIPT_INVALID, LEASE_SUPERSEDED) and deduplicates idempotency_key retries', async () => {
    const requireReceiptOnReviewPolicy: PolicyEvaluator = {
      async evaluate(ctx) {
        if (ctx.action === 'request_review' && !ctx.receipt) {
          return {
            allowed: false,
            code: 'RECEIPT_REQUIRED',
            reason: 'Proof-of-work receipt is required before review',
            violated_decision_ids: ['dec_require_receipt'],
          };
        }
        return { allowed: true, violated_decision_ids: [] };
      },
    };

    const harness = await createTestHarness({
      policy_evaluator: requireReceiptOnReviewPolicy,
    });
    activeHarnesses.push(harness);
    const { client, events } = harness;

    // Idempotency deduplication on create_task
    const createArgs = {
      agent_id: 'planner_1',
      session_id: 'sess_idem',
      id: 'c_err',
      title: 'Error and idempotency test card',
      column: 'ready' as const,
      idempotency_key: 'idem_create_1',
    };
    const create1 = await client.callTool({ name: 'create_task', arguments: createArgs });
    const countAfterFirstCreate = events.length;
    const create2 = await client.callTool({ name: 'create_task', arguments: createArgs });
    expect(create1.isError).not.toBe(true);
    expect(create2.isError).not.toBe(true);
    expect(parseToolJson(create2)).toEqual(parseToolJson(create1));
    expect(events).toHaveLength(countAfterFirstCreate); // no duplicate event on retry

    // Claim #1 -> lease_token 1 (also test idempotent retry on claim_task)
    const claimArgs = {
      card_id: 'c_err',
      agent_id: 'worker_1',
      session_id: 'sess_1',
      idempotency_key: 'idem_claim_1',
    };
    const claim1 = await client.callTool({ name: 'claim_task', arguments: claimArgs });
    const countAfterClaim = events.length;
    const claim1Retry = await client.callTool({ name: 'claim_task', arguments: claimArgs });
    const parsedClaim1 = parseToolJson<{ lease_token: number }>(claim1);
    expect(parseToolJson(claim1Retry)).toEqual(parsedClaim1);
    expect(events).toHaveLength(countAfterClaim);

    // RECEIPT_REQUIRED via policy_evaluator on request_review without receipt
    const reviewNoReceipt = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_1',
        session_id: 'sess_1',
        lease_token: parsedClaim1.lease_token,
      },
    });
    expect(reviewNoReceipt.isError).toBe(true);
    expect(
      parseToolJson<{ error: { code: string; statusCode: number } }>(reviewNoReceipt),
    ).toMatchObject({
      error: {
        code: 'RECEIPT_REQUIRED',
        statusCode: 422,
      },
    });

    // Missing receipt on complete_task fails cleanly with isError: true without crashing server
    const completeMissingReceipt = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_1',
        session_id: 'sess_1',
        lease_token: parsedClaim1.lease_token,
      },
    });
    expect(completeMissingReceipt.isError).toBe(true);

    // RECEIPT_INVALID when GitReceiptVerifier rejects malformed commit SHA
    const completeBadReceipt = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_1',
        session_id: 'sess_1',
        lease_token: parsedClaim1.lease_token,
        receipt: {
          branch: 'feat/t009-mcp-core',
          commit_shas: ['not-a-valid-sha!'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(completeBadReceipt.isError).toBe(true);
    expect(
      parseToolJson<{ error: { code: string; statusCode: number } }>(completeBadReceipt),
    ).toMatchObject({
      error: {
        code: 'RECEIPT_INVALID',
        statusCode: 422,
      },
    });

    // Release lease 1 and re-claim as worker_2 -> lease_token 2
    await client.callTool({
      name: 'release_task',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_1',
        session_id: 'sess_1',
        lease_token: parsedClaim1.lease_token,
        target_column: 'ready',
      },
    });

    const claim2 = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_2',
        session_id: 'sess_2',
      },
    });
    const parsedClaim2 = parseToolJson<{ lease_token: number }>(claim2);
    expect(parsedClaim2.lease_token).toBe(2);

    // Stale lease_token 1 -> LEASE_SUPERSEDED
    const staleHeartbeat = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_1',
        session_id: 'sess_1',
        lease_token: parsedClaim1.lease_token,
      },
    });
    expect(staleHeartbeat.isError).toBe(true);
    expect(
      parseToolJson<{
        error: { code: string; statusCode: number; message: string };
      }>(staleHeartbeat),
    ).toMatchObject({
      error: {
        code: 'LEASE_SUPERSEDED',
        statusCode: 409,
      },
    });

    // Server remains healthy and accepts valid call with current lease_token 2
    const validHeartbeat = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_err',
        agent_id: 'worker_2',
        session_id: 'sess_2',
        lease_token: parsedClaim2.lease_token,
      },
    });
    expect(validHeartbeat.isError).not.toBe(true);
  });

  it('converts POSIX and Windows file:// URIs cleanly via fileUriToFsPath', () => {
    expect(fileUriToFsPath('file:///Users/walter/Projects/clovis')).toBe(
      '/Users/walter/Projects/clovis',
    );
    expect(fileUriToFsPath('file:///Users/walter/My%20Repo/')).toBe(
      '/Users/walter/My Repo/',
    );
    expect(fileUriToFsPath('file:///C:/Users/walter/Projects/clovis')).toBe(
      'C:/Users/walter/Projects/clovis',
    );
    expect(fileUriToFsPath('file:///c%3A/Users/walter/Projects/clovis')).toBe(
      'c:/Users/walter/Projects/clovis',
    );
    expect(fileUriToFsPath('file://localhost/Users/walter/repo')).toBe(
      '/Users/walter/repo',
    );
    expect(fileUriToFsPath('file://fileserver/share/repo')).toBe(
      '//fileserver/share/repo',
    );
    expect(fileUriToFsPath('https://example.com/repo')).toBeNull();
  });

  it('supports list_projects, register_project, select_project, per-call project routing, and child store cleanup', async () => {
    const rootDir = await makeTempDir('bates-mcp-proj-');
    const registryPath = path.join(rootDir, 'projects.json');
    const repoA = path.join(rootDir, 'repo-alpha');
    const repoB = path.join(rootDir, 'repo-beta');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });
    await fs.writeFile(
      path.join(repoA, 'package.json'),
      JSON.stringify({ name: '@clovis/pcb-studio' }),
      'utf8',
    );

    const server = createBatesMcpServer(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
    });
    const client = new Client({
      name: 'project-tools-client',
      version: '0.1.0-dev',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    let closedServer = false;
    activeHarnesses.push({
      store: new SqliteStore(':memory:'),
      client,
      events: [],
      close: async () => {
        await client.close().catch(() => {});
        if (!closedServer) {
          await server.close().catch(() => {});
        }
      },
    });

    // Empty registry initially
    const initialList = parseToolJson<{
      active_project_id: string | null;
      session_project: unknown;
      projects: unknown[];
    }>(await client.callTool({ name: 'list_projects', arguments: {} }));
    expect(initialList).toEqual({
      active_project_id: null,
      session_project: null,
      projects: [],
    });

    // Register repoA (auto_init=true, name inferred from scoped package.json -> 'pcb-studio')
    const regARes = await client.callTool({
      name: 'register_project',
      arguments: { repo_path: repoA },
    });
    expect(regARes.isError).not.toBe(true);
    const regA = parseToolJson<{
      project: { id: string; name: string; repo_path: string; db_path: string };
      active_project_id: string | null;
      session_project: { id: string; name: string; repo_path: string; db_path: string } | null;
      initialized_db: boolean;
    }>(regARes);
    expect(regA.project.name).toBe('pcb-studio');
    expect(regA.initialized_db).toBe(true);
    expect(regA.active_project_id).toBe(regA.project.id);
    expect(regA.session_project?.id).toBe(regA.project.id);

    // Verify BoardMeta in repoA's initialized DB received inferred name
    const inspectA = new SqliteStore(regA.project.db_path);
    const metaA = await inspectA.getBoardMeta();
    await inspectA.close();
    expect(metaA?.name).toBe('pcb-studio');

    // Register repoB with activate=false
    const regBRes = await client.callTool({
      name: 'register_project',
      arguments: { repo_path: repoB, activate: false },
    });
    expect(regBRes.isError).not.toBe(true);
    const regB = parseToolJson<{
      project: { id: string; name: string; repo_path: string; db_path: string };
      active_project_id: string | null;
      initialized_db: boolean;
    }>(regBRes);
    expect(regB.project.name).toBe('repo-beta');
    expect(regB.active_project_id).toBe(regA.project.id);
    expect(regB.initialized_db).toBe(true);

    // Create card on bound session (repoA) and another card on repoB via per-call `project`
    const createA = await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'pm-1',
        session_id: 'sess-1',
        id: 't_alpha_1',
        title: 'Alpha task',
        column: 'ready',
      },
    });
    expect(createA.isError).not.toBe(true);

    const createB = await client.callTool({
      name: 'create_task',
      arguments: {
        project: regB.project.id,
        agent_id: 'pm-1',
        session_id: 'sess-1',
        id: 't_beta_1',
        title: 'Beta task',
        column: 'ready',
      },
    });
    expect(createB.isError).not.toBe(true);

    // Snapshot on session (A) vs explicit project=repoB (by repo_path!)
    const snapA = parseToolJson<{
      cards: Array<{ id: string }>;
      _project?: { id: string; name: string; repo_path: string; db_path: string };
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapA.cards.map((c) => c.id)).toEqual(['t_alpha_1']);
    expect(snapA._project).toMatchObject({ id: regA.project.id, name: 'pcb-studio' });

    const snapBByPath = parseToolJson<{
      cards: Array<{ id: string }>;
      _project?: { id: string; name: string };
    }>(
      await client.callTool({
        name: 'board_snapshot',
        arguments: { project: repoB },
      }),
    );
    expect(snapBByPath.cards.map((c) => c.id)).toEqual(['t_beta_1']);
    expect(snapBByPath._project).toMatchObject({ id: regB.project.id, name: 'repo-beta' });

    // select_project by repo_path switches active_project_id and session binding
    const selB = parseToolJson<{
      active_project_id: string;
      session_project: { id: string };
    }>(
      await client.callTool({
        name: 'select_project',
        arguments: { repo_path: repoB },
      }),
    );
    expect(selB.active_project_id).toBe(regB.project.id);
    expect(selB.session_project.id).toBe(regB.project.id);

    const snapSessionAfterSelect = parseToolJson<{
      cards: Array<{ id: string }>;
      _project?: { id: string };
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapSessionAfterSelect.cards.map((c) => c.id)).toEqual(['t_beta_1']);
    expect(snapSessionAfterSelect._project?.id).toBe(regB.project.id);

    // list_projects shows active + session bound flags
    const listed = parseToolJson<{
      active_project_id: string | null;
      session_project: { id: string } | null;
      projects: Array<{ id: string; is_active: boolean; is_session_bound: boolean }>;
    }>(await client.callTool({ name: 'list_projects', arguments: {} }));
    expect(listed.active_project_id).toBe(regB.project.id);
    expect(listed.session_project?.id).toBe(regB.project.id);
    expect(listed.projects.find((p) => p.id === regB.project.id)).toMatchObject({
      is_active: true,
      is_session_bound: true,
    });
    expect(listed.projects.find((p) => p.id === regA.project.id)).toMatchObject({
      is_active: false,
      is_session_bound: false,
    });

    // select_project fails closed with NOT_FOUND on unknown project
    const missingSelect = await client.callTool({
      name: 'select_project',
      arguments: { project_id: 'nonexistent-project' },
    });
    expect(missingSelect.isError).toBe(true);
    expect(
      parseToolJson<{ error: { code: string; statusCode: number } }>(missingSelect),
    ).toMatchObject({
      error: { code: 'NOT_FOUND', statusCode: 404 },
    });

    // Closing server cleanly closes all owned child SqliteStore instances
    await server.close();
    closedServer = true;
  });

  it('auto-binds session from MCP roots/list, respects lockProject, handles roots/list_changed, and fails closed on unmatched workspace', async () => {
    const rootDir = await makeTempDir('bates-mcp-roots-');
    const registryPath = path.join(rootDir, 'projects.json');
    const repoOne = path.join(rootDir, 'workspace-one');
    const repoOneSubdir = path.join(repoOne, '.worktrees', 't_999');
    const repoTwo = path.join(rootDir, 'workspace-two');
    const unregisteredRepo = path.join(rootDir, 'unregistered-repo');
    await fs.mkdir(repoOneSubdir, { recursive: true });
    await fs.mkdir(repoTwo, { recursive: true });
    await fs.mkdir(unregisteredRepo, { recursive: true });

    const { project: p1 } = await registerProject(
      { repoPath: repoOne, name: 'Workspace One', activate: true },
      registryPath,
    );
    const { project: p2 } = await registerProject(
      { repoPath: repoTwo, name: 'Workspace Two', activate: false },
      registryPath,
    );

    const store1 = new SqliteStore(p1.db_path, { dag_engine: new DefaultDagEngine() });
    await fs.mkdir(path.dirname(p2.db_path), { recursive: true });
    const store2 = new SqliteStore(p2.db_path, { dag_engine: new DefaultDagEngine() });
    await store1.createCard(
      { id: 'c_w1', title: 'Worktree 1 card', column: 'ready' },
      OPERATOR_ACTOR,
    );
    await store2.createCard(
      { id: 'c_w2', title: 'Worktree 2 card', column: 'ready' },
      OPERATOR_ACTOR,
    );
    await store1.close();
    await store2.close();

    // 1. Client whose root is a subdirectory/worktree inside repoTwo (even though p1 is active!)
    let currentRoots = [{ uri: `file://${repoTwo}`, name: 'repo-two' }];
    const server = createBatesMcpServer(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
    });
    const client = new Client(
      { name: 'roots-client', version: '0.1.0' },
      { capabilities: { roots: { listChanged: true } } },
    );
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: currentRoots,
    }));

    const [ct1, st1] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st1), client.connect(ct1)]);

    activeHarnesses.push({
      store: new SqliteStore(':memory:'),
      client,
      events: [],
      close: async () => {
        await Promise.allSettled([client.close(), server.close()]);
      },
    });

    const snap2 = parseToolJson<{
      cards: Array<{ id: string }>;
      _project?: { id: string };
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snap2._project?.id).toBe(p2.id);
    expect(snap2.cards.map((c) => c.id)).toEqual(['c_w2']);

    // 2. Dynamic roots/list_changed pointing to worktree subdir inside repoOne
    currentRoots = [{ uri: `file://${repoOneSubdir}`, name: 'worktree' }];
    await client.sendRootsListChanged();

    await vi.waitFor(async () => {
      const snap1 = parseToolJson<{
        cards: Array<{ id: string }>;
        _project?: { id: string };
      }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
      expect(snap1._project?.id).toBe(p1.id);
      expect(snap1.cards.map((c) => c.id)).toEqual(['c_w1']);
    });

    // 3. Unregistered workspace root fails closed with guidance (never invents $HOME DB or leaks p1)
    const serverUnmatched = createBatesMcpServer(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
    });
    const clientUnmatched = new Client(
      { name: 'unmatched-client', version: '0.1.0' },
      { capabilities: { roots: {} } },
    );
    clientUnmatched.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: `file://${unregisteredRepo}` }],
    }));
    const [ct2, st2] = InMemoryTransport.createLinkedPair();
    await Promise.all([serverUnmatched.connect(st2), clientUnmatched.connect(ct2)]);

    activeHarnesses.push({
      store: new SqliteStore(':memory:'),
      client: clientUnmatched,
      events: [],
      close: async () => {
        await Promise.allSettled([clientUnmatched.close(), serverUnmatched.close()]);
      },
    });

    const unmatchedErrRes = await clientUnmatched.callTool({
      name: 'board_snapshot',
      arguments: {},
    });
    expect(unmatchedErrRes.isError).toBe(true);
    const unmatchedErr = parseToolJson<{
      error: { code: string; statusCode: number; message: string };
    }>(unmatchedErrRes);
    expect(unmatchedErr.error.code).toBe('NOT_FOUND');
    expect(unmatchedErr.error.message).toContain('register_project');
    expect(unmatchedErr.error.message).toContain(p1.id);

    // Calling register_project on the unmatched workspace immediately binds & unblocks the session
    const regNewRes = await clientUnmatched.callTool({
      name: 'register_project',
      arguments: { repo_path: unregisteredRepo, activate: false },
    });
    expect(regNewRes.isError).not.toBe(true);
    const snapUnblocked = parseToolJson<{
      counts: { ready: number };
      _project?: { repo_path: string };
    }>(await clientUnmatched.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapUnblocked.counts.ready).toBe(0);
    expect(snapUnblocked._project?.repo_path).toBe(unregisteredRepo);

    // 4. lockProject=true prevents roots/list from overriding locked store
    const lockedStore = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
    });
    await lockedStore.createCard(
      { id: 'c_locked', title: 'Locked board card', column: 'ready' },
      OPERATOR_ACTOR,
    );
    const lockedServer = createBatesMcpServer(lockedStore, {
      projectsRegistryPath: registryPath,
      lockProject: true,
      defaultProject: {
        id: 'locked-board',
        name: 'Locked Board',
        repo_path: rootDir,
        db_path: ':memory:',
      },
    });
    const lockedClient = new Client(
      { name: 'locked-client', version: '0.1.0' },
      { capabilities: { roots: {} } },
    );
    lockedClient.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: `file://${repoTwo}` }],
    }));
    const [ct3, st3] = InMemoryTransport.createLinkedPair();
    await Promise.all([lockedServer.connect(st3), lockedClient.connect(ct3)]);
    activeHarnesses.push({
      store: lockedStore,
      client: lockedClient,
      events: [],
      close: async () => {
        await Promise.allSettled([lockedClient.close(), lockedServer.close()]);
        await lockedStore.close();
      },
    });

    const lockedSnap = parseToolJson<{
      cards: Array<{ id: string }>;
      _project?: { id: string };
    }>(await lockedClient.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(lockedSnap._project?.id).toBe('locked-board');
    expect(lockedSnap.cards.map((c) => c.id)).toEqual(['c_locked']);

    // 5. Windows file:///C:/... URI matching against Windows repo_path in projects.json
    const winRegistryPath = path.join(rootDir, 'win-projects.json');
    await saveProjectsRegistry(
      {
        version: 1,
        active_project_id: null,
        projects: [
          {
            id: 'win-clovis',
            name: 'Clovis Windows',
            repo_path: 'C:\\Users\\walter\\Projects\\clovis',
            db_path: path.join(rootDir, 'win-clovis.db'),
            artifacts_dir: path.join(rootDir, 'win-artifacts'),
            created_at: new Date().toISOString(),
            last_opened_at: new Date().toISOString(),
          },
        ],
      },
      winRegistryPath,
    );
    const winServer = createBatesMcpServer(undefined, {
      projectsRegistryPath: winRegistryPath,
      workspaceRouting: true,
    });
    const winClient = new Client(
      { name: 'win-roots-client', version: '0.1.0' },
      { capabilities: { roots: {} } },
    );
    winClient.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: 'file:///C:/Users/walter/Projects/clovis' }],
    }));
    const [ct4, st4] = InMemoryTransport.createLinkedPair();
    await Promise.all([winServer.connect(st4), winClient.connect(ct4)]);
    activeHarnesses.push({
      store: new SqliteStore(':memory:'),
      client: winClient,
      events: [],
      close: async () => {
        await Promise.allSettled([winClient.close(), winServer.close()]);
      },
    });

    const winListed = parseToolJson<{
      session_project: { id: string; name: string } | null;
    }>(await winClient.callTool({ name: 'list_projects', arguments: {} }));
    expect(winListed.session_project).toMatchObject({
      id: 'win-clovis',
      name: 'Clovis Windows',
    });
  });

  it('wires work_state metrics, completion_summary, pending_decisions, and DECISION_APPROVAL_REQUIRED gate end-to-end', async () => {
    let nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
      now: () => new Date(nowMs),
    });

    const server = createBatesMcpServer(store, {
      resolveStore: () => ({
        store,
        project: {
          id: 'metrics-board',
          name: 'Metrics Board',
          repo_path: '/tmp/metrics',
          db_path: ':memory:',
        },
      }),
    });
    const client = new Client({
      name: 'metrics-gate-client',
      version: '0.1.0',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    activeHarnesses.push({
      store,
      client,
      events: [],
      close: async () => {
        await Promise.allSettled([client.close(), server.close()]);
        await store.close();
      },
    });

    await store.createCard(
      {
        id: 't_gate_1',
        title: 'Gate and metrics card',
        column: 'ready',
        priority: 'P0',
        repo: 'bureauhaus',
      },
      OPERATOR_ACTOR,
    );

    // Propose a global decision -> surfaces in pending_decisions and blocks claim_task
    const proposed = await store.proposeDecision(
      {
        title: 'Require approval before claiming',
        rationale: 'Verify pre-work governance gate over MCP',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'mcp_gate_test',
        rule_value: 'true',
      },
      OPERATOR_ACTOR,
    );

    const snapPending = parseToolJson<{
      pending_decisions?: Array<{ id: string; status: string }>;
      _project?: { id: string };
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapPending._project?.id).toBe('metrics-board');
    expect(snapPending.pending_decisions?.map((d) => d.id)).toEqual([
      proposed.decision.id,
    ]);

    const nextPending = parseToolJson<{
      pending_decisions?: Array<{ id: string }>;
    }>(
      await client.callTool({
        name: 'next_task',
        arguments: { agent_id: 'worker_metrics' },
      }),
    );
    expect(nextPending.pending_decisions?.map((d) => d.id)).toEqual([
      proposed.decision.id,
    ]);

    const blockedClaim = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 't_gate_1',
        agent_id: 'worker_metrics',
        session_id: 'sess_metrics',
      },
    });
    expect(blockedClaim.isError).toBe(true);
    expect(
      parseToolJson<{ error: { code: string; statusCode: number } }>(blockedClaim),
    ).toMatchObject({
      error: {
        code: 'DECISION_APPROVAL_REQUIRED',
        statusCode: 412,
      },
    });

    // Approve decision -> claim_task now succeeds
    await store.updateDecision(
      {
        id: proposed.decision.id,
        expected_version: proposed.decision.version,
        status: 'active',
        approved_by: OPERATOR_ACTOR.actor_id,
        approved_at: new Date(nowMs).toISOString(),
      },
      OPERATOR_ACTOR,
    );

    const claimed = parseToolJson<{ lease_token: number }>(
      await client.callTool({
        name: 'claim_task',
        arguments: {
          card_id: 't_gate_1',
          agent_id: 'worker_metrics',
          session_id: 'sess_metrics',
        },
      }),
    );

    // +10s working -> heartbeat waiting_for_input
    nowMs += 10_000;
    const hbWait = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 't_gate_1',
        agent_id: 'worker_metrics',
        session_id: 'sess_metrics',
        lease_token: claimed.lease_token,
        work_state: 'waiting_for_input',
        progress_note: 'Awaiting operator clarification',
      },
    });
    expect(hbWait.isError).not.toBe(true);

    // +5s waiting_input -> post_progress resumes working
    nowMs += 5_000;
    const progWork = await client.callTool({
      name: 'post_progress',
      arguments: {
        card_id: 't_gate_1',
        agent_id: 'worker_metrics',
        session_id: 'sess_metrics',
        lease_token: claimed.lease_token,
        work_state: 'working',
        summary: 'Resumed implementation',
      },
    });
    expect(progWork.isError).not.toBe(true);

    // +15s working -> request_review + complete_task with concise summary
    nowMs += 15_000;
    const reviewRes = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 't_gate_1',
        agent_id: 'worker_metrics',
        session_id: 'sess_metrics',
        lease_token: claimed.lease_token,
        summary: 'Metrics & gate verified',
      },
    });
    expect(reviewRes.isError).not.toBe(true);

    nowMs += 4_000;
    const completeRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 't_gate_1',
        agent_id: 'worker_metrics',
        session_id: 'sess_metrics',
        lease_token: claimed.lease_token,
        summary: 'Completed with concise summary',
        receipt: {
          branch: 'feat/t053-test',
          commit_shas: ['abcdef1234567'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(completeRes.isError).not.toBe(true);

    const cardAfter = await store.getCard('t_gate_1');
    expect(cardAfter?.completion_summary).toBe('Completed with concise summary');
    expect(cardAfter?.active_work_ms).toBe(25_000);
    expect(cardAfter?.waiting_ms).toBe(9_000);
    expect(cardAfter?.elapsed_ms).toBe(34_000);
  });

  it('surfaces _update on board_snapshot and next_task from cached update-check.json and fails silently when disabled, stale, up-to-date, or malformed', async () => {
    const prevCacheFile = process.env.BATES_UPDATE_CACHE_FILE;
    const prevNoCheck = process.env.BATES_NO_UPDATE_CHECK;
    delete process.env.BATES_UPDATE_CACHE_FILE;
    delete process.env.BATES_NO_UPDATE_CHECK;

    try {
      // Under VITEST=true with no explicit cache path, skips ~/.bates/update-check.json
      expect(readCachedUpdateNotice()).toBeUndefined();

      const tmpDir = await makeTempDir('bates-mcp-update-');
      const cacheFile = path.join(tmpDir, 'update-check.json');

      // 1. Valid update cache with leading UTF-8 BOM via BATES_UPDATE_CACHE_FILE
      const freshCheckedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      await fs.writeFile(
        cacheFile,
        `\uFEFF${JSON.stringify({
          current_version: '0.1.0',
          latest_version: '0.2.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bates/releases/tag/v0.2.0',
          checked_at: freshCheckedAt,
        })}`,
        'utf8',
      );
      process.env.BATES_UPDATE_CACHE_FILE = cacheFile;

      const store = new SqliteStore(':memory:', {
        dag_engine: new DefaultDagEngine(),
      });
      const server = createBatesMcpServer(store, {
        defaultProject: {
          id: 'upd-proj',
          name: 'Update Test Project',
          repo_path: tmpDir,
          db_path: ':memory:',
        },
        lockProject: true,
      });
      const client = new Client({
        name: 'update-notice-client',
        version: '0.1.0',
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(st), client.connect(ct)]);

      activeHarnesses.push({
        store,
        client,
        events: [],
        close: async () => {
          await Promise.allSettled([client.close(), server.close()]);
          await store.close();
        },
      });

      const expectedUpdate = {
        current_version: '0.1.0',
        latest_version: '0.2.0',
        release_url: 'https://github.com/davicorpindy/bates/releases/tag/v0.2.0',
        command: 'b8s update',
        hint: 'A newer Bates release (v0.2.0) is available. Let the user know so they can instruct you to run b8s update.',
      };

      const snapWithUpdate = parseToolJson<{
        _project?: { id: string };
        _update?: typeof expectedUpdate;
      }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
      expect(snapWithUpdate._project?.id).toBe('upd-proj');
      expect(snapWithUpdate._update).toEqual(expectedUpdate);

      const nextWithUpdate = parseToolJson<{
        _project?: { id: string };
        _update?: typeof expectedUpdate;
      }>(
        await client.callTool({
          name: 'next_task',
          arguments: { agent_id: 'worker_upd' },
        }),
      );
      expect(nextWithUpdate._project?.id).toBe('upd-proj');
      expect(nextWithUpdate._update).toEqual(expectedUpdate);

      // 2. BATES_NO_UPDATE_CHECK=1 and ='true' suppress _update
      process.env.BATES_NO_UPDATE_CHECK = '1';
      const snapDisabled1 = parseToolJson<{ _update?: unknown }>(
        await client.callTool({ name: 'board_snapshot', arguments: {} }),
      );
      expect(snapDisabled1._update).toBeUndefined();

      process.env.BATES_NO_UPDATE_CHECK = 'true';
      expect(readCachedUpdateNotice()).toBeUndefined();
      delete process.env.BATES_NO_UPDATE_CHECK;

      // 3. Up-to-date cache (update_available: false) omits _update
      await fs.writeFile(
        cacheFile,
        JSON.stringify({
          current_version: '0.2.0',
          latest_version: '0.2.0',
          update_available: false,
          release_url: null,
          checked_at: freshCheckedAt,
        }),
        'utf8',
      );
      const snapUpToDate = parseToolJson<{ _update?: unknown }>(
        await client.callTool({ name: 'board_snapshot', arguments: {} }),
      );
      expect(snapUpToDate._update).toBeUndefined();

      // 4. Stale cache (> 72h) omits _update
      const staleCheckedAt = new Date(
        Date.now() - 73 * 60 * 60 * 1000,
      ).toISOString();
      await fs.writeFile(
        cacheFile,
        JSON.stringify({
          current_version: '0.1.0',
          latest_version: '0.2.0',
          update_available: true,
          release_url: null,
          checked_at: staleCheckedAt,
        }),
        'utf8',
      );
      const nextStale = parseToolJson<{ _update?: unknown }>(
        await client.callTool({
          name: 'next_task',
          arguments: { agent_id: 'worker_upd' },
        }),
      );
      expect(nextStale._update).toBeUndefined();

      // 5. Malformed JSON, invalid fields, and missing file fail silently
      await fs.writeFile(cacheFile, '{not-valid-json', 'utf8');
      expect(readCachedUpdateNotice()).toBeUndefined();

      await fs.writeFile(
        cacheFile,
        JSON.stringify({
          current_version: '',
          latest_version: '0.2.0',
          update_available: true,
          checked_at: freshCheckedAt,
        }),
        'utf8',
      );
      expect(readCachedUpdateNotice()).toBeUndefined();

      await fs.rm(cacheFile, { force: true });
      expect(readCachedUpdateNotice()).toBeUndefined();

      // 6. Explicit updateCachePath option works independently of env var
      delete process.env.BATES_UPDATE_CACHE_FILE;
      const optionCacheFile = path.join(tmpDir, 'option-update-check.json');
      await fs.writeFile(
        optionCacheFile,
        JSON.stringify({
          current_version: '0.1.0',
          latest_version: 'v0.3.0',
          update_available: true,
          release_url: null,
          checked_at: freshCheckedAt,
        }),
        'utf8',
      );
      const optStore = new SqliteStore(':memory:', {
        dag_engine: new DefaultDagEngine(),
      });
      const optServer = createBatesMcpServer(optStore, {
        updateCachePath: optionCacheFile,
      });
      const optClient = new Client({
        name: 'update-option-client',
        version: '0.1.0',
      });
      const [oct, ost] = InMemoryTransport.createLinkedPair();
      await Promise.all([optServer.connect(ost), optClient.connect(oct)]);
      activeHarnesses.push({
        store: optStore,
        client: optClient,
        events: [],
        close: async () => {
          await Promise.allSettled([optClient.close(), optServer.close()]);
          await optStore.close();
        },
      });

      const optSnap = parseToolJson<{ _update?: typeof expectedUpdate }>(
        await optClient.callTool({ name: 'board_snapshot', arguments: {} }),
      );
      expect(optSnap._update).toEqual({
        current_version: '0.1.0',
        latest_version: 'v0.3.0',
        release_url: null,
        command: 'b8s update',
        hint: 'A newer Bates release (v0.3.0) is available. Let the user know so they can instruct you to run b8s update.',
      });
    } finally {
      if (prevCacheFile === undefined) {
        delete process.env.BATES_UPDATE_CACHE_FILE;
      } else {
        process.env.BATES_UPDATE_CACHE_FILE = prevCacheFile;
      }
      if (prevNoCheck === undefined) {
        delete process.env.BATES_NO_UPDATE_CHECK;
      } else {
        process.env.BATES_NO_UPDATE_CHECK = prevNoCheck;
      }
    }
  });

  it('supports PM force-release via release_task and project-scoped repo resolution in get_policy', async () => {
    const tmpDir = await makeTempDir('bates-mcp-t096-');
    const repoDir = path.join(tmpDir, 'my-project');
    await fs.mkdir(repoDir, { recursive: true });
    const dbPath = path.join(repoDir, '.bates', 'bates.db');

    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    await store.createCard(
      { id: 'c_mcp_force', title: 'Stuck MCP card', column: 'ready' },
      OPERATOR_ACTOR,
    );
    const activeDec = await store.proposeDecision(
      {
        id: 'dec_mcp_repo_active',
        title: 'Project repo rule',
        rationale: 'Applies to bound project repo',
        scope: 'repo',
        scope_target: 'my-project',
        rule_kind: 'require',
        rule_key: 'ci_green',
        rule_value: 'true',
      },
      { actor_type: 'agent', actor_id: 'pm-lead' },
    );
    await store.updateDecision(
      {
        id: activeDec.decision.id,
        expected_version: activeDec.decision.version,
        status: 'active',
        approved_by: 'operator_test',
      },
      OPERATOR_ACTOR,
    );
    await store.proposeDecision(
      {
        id: 'dec_mcp_repo_pending',
        title: 'Pending project repo rule',
        rationale: 'Needs operator approval',
        scope: 'repo',
        scope_target: repoDir,
        rule_kind: 'require',
        rule_key: 'freeze_main',
        rule_value: 'true',
      },
      { actor_type: 'agent', actor_id: 'pm-lead' },
    );

    const server = createBatesMcpServer(store, {
      defaultProject: {
        id: 'proj_my_project',
        name: 'my-project',
        repo_path: repoDir,
        db_path: dbPath,
      },
    });
    const client = new Client({
      name: 't096-mcp-client',
      version: '0.1.0',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    activeHarnesses.push({
      store,
      client,
      events: [],
      close: async () => {
        await Promise.allSettled([client.close(), server.close()]);
        await store.close();
      },
    });

    // get_policy with omitted repo defaults to bound project's repo_path and surfaces active + pending + board_policy
    const policyRes = await client.callTool({
      name: 'get_policy',
      arguments: {},
    });
    expect(policyRes.isError).not.toBe(true);
    const policyData = parseToolJson<{
      rules: Array<{ id: string }>;
      pending_decisions?: Array<{ id: string }>;
      board_policy?: {
        require_decision_approval_before_claim: boolean;
        receipt_policy: { allowed_modes: string[] };
      };
    }>(policyRes);
    expect(policyData.rules.map((r) => r.id)).toEqual(['dec_mcp_repo_active']);
    expect(policyData.pending_decisions?.map((d) => d.id)).toEqual([
      'dec_mcp_repo_pending',
    ]);
    expect(policyData.board_policy?.require_decision_approval_before_claim).toBe(true);
    expect(policyData.board_policy?.receipt_policy.allowed_modes).toContain('verified');

    // Approve pending decision so claim_task can proceed
    await store.updateDecision(
      {
        id: 'dec_mcp_repo_pending',
        expected_version: 1,
        status: 'active',
        approved_by: 'operator_test',
      },
      OPERATOR_ACTOR,
    );

    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_mcp_force',
        agent_id: 'worker_stuck',
        session_id: 'sess_stuck',
        role: 'subagent',
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claimData = parseToolJson<{ lease_token: number }>(claimRes);

    // Subagent force-release is denied
    const subForceRes = await client.callTool({
      name: 'release_task',
      arguments: {
        card_id: 'c_mcp_force',
        agent_id: 'other_subagent',
        session_id: 'sess_other',
        role: 'subagent',
        force: true,
      },
    });
    expect(subForceRes.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(subForceRes).error.code).toBe(
      'POLICY_DENIED',
    );

    // PM force-releases worker_stuck's lease without lease_token or spoofing identity
    const pmForceRes = await client.callTool({
      name: 'release_task',
      arguments: {
        card_id: 'c_mcp_force',
        agent_id: 'pm-overlord',
        session_id: 'sess_pm',
        role: 'pm',
        force: true,
        target_column: 'ready',
        reason: 'Reclaiming stuck subagent lease',
      },
    });
    expect(pmForceRes.isError).not.toBe(true);
    const pmForceData = parseToolJson<{
      column: string;
      lease_status: string;
      lease_token?: number;
    }>(pmForceRes);
    expect(pmForceData.column).toBe('ready');
    expect(pmForceData.lease_status).toBe('released');
    expect(pmForceData.lease_token).toBe(claimData.lease_token);
  });

  it('surfaces progress_hint on claim_task, heartbeat, and post_progress including stale message', async () => {
    let nowMs = Date.parse('2026-12-15T14:00:00.000Z');
    const harness = await createTestHarness({
      now: () => new Date(nowMs),
    });
    activeHarnesses.push(harness);
    const { client, store } = harness;

    await store.createCard(
      { id: 'c_mcp_hint', title: 'MCP progress hint', column: 'ready' },
      OPERATOR_ACTOR,
    );

    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_mcp_hint',
        agent_id: 'worker_hint',
        session_id: 'sess_hint',
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claimData = parseToolJson<{
      lease_token: number;
      progress_hint?: {
        last_progress_at: string | null;
        seconds_since_progress: number;
        recommended_interval_seconds: number;
        message?: string;
      };
    }>(claimRes);
    expect(claimData.progress_hint).toEqual({
      last_progress_at: null,
      seconds_since_progress: 0,
      recommended_interval_seconds: 90,
    });

    // Advance 120s -> heartbeat returns stale progress_hint with message
    nowMs += 120_000;
    const staleHbRes = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_mcp_hint',
        agent_id: 'worker_hint',
        session_id: 'sess_hint',
        lease_token: claimData.lease_token,
      },
    });
    expect(staleHbRes.isError).not.toBe(true);
    const staleHbData = parseToolJson<{
      progress_hint?: {
        last_progress_at: string | null;
        seconds_since_progress: number;
        recommended_interval_seconds: number;
        message?: string;
      };
    }>(staleHbRes);
    expect(staleHbData.progress_hint).toEqual({
      last_progress_at: null,
      seconds_since_progress: 120,
      recommended_interval_seconds: 90,
      message: 'No progress note in 2 min — call post_progress with a short summary and percent_complete.',
    });

    // post_progress resets progress_hint and subsequent heartbeat is fresh
    nowMs += 5_000;
    const progRes = await client.callTool({
      name: 'post_progress',
      arguments: {
        card_id: 'c_mcp_hint',
        agent_id: 'worker_hint',
        session_id: 'sess_hint',
        lease_token: claimData.lease_token,
        summary: 'Working through edge cases',
        percent_complete: 75,
      },
    });
    expect(progRes.isError).not.toBe(true);
    const progData = parseToolJson<{
      created_at: string;
      progress_hint?: {
        last_progress_at: string | null;
        seconds_since_progress: number;
        recommended_interval_seconds: number;
        message?: string;
      };
    }>(progRes);
    expect(progData.progress_hint).toEqual({
      last_progress_at: progData.created_at,
      seconds_since_progress: 0,
      recommended_interval_seconds: 90,
    });

    nowMs += 30_000;
    const freshHbRes = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_mcp_hint',
        agent_id: 'worker_hint',
        session_id: 'sess_hint',
        lease_token: claimData.lease_token,
      },
    });
    expect(freshHbRes.isError).not.toBe(true);
    const freshHbData = parseToolJson<{
      progress_hint?: {
        last_progress_at: string | null;
        seconds_since_progress: number;
        recommended_interval_seconds: number;
        message?: string;
      };
    }>(freshHbRes);
    expect(freshHbData.progress_hint).toEqual({
      last_progress_at: progData.created_at,
      seconds_since_progress: 30,
      recommended_interval_seconds: 90,
    });
  });

  it('accepts display_name on claim_task and heartbeat, rejects invalid names, and surfaces it in board_snapshot', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;

    await store.createCard(
      { id: 'c_mcp_dn', title: 'MCP display_name test', column: 'ready', department: 'core' },
      OPERATOR_ACTOR,
    );

    const invalidClaim = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_mcp_dn',
        agent_id: 'core-engineer',
        session_id: 'sess_dn',
        display_name: 'core-engineer',
      },
    });
    expect(invalidClaim.isError).toBe(true);

    const validClaim = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_mcp_dn',
        agent_id: 'core-engineer',
        session_id: 'sess_dn',
        display_name: '  Sora  ',
      },
    });
    expect(validClaim.isError).not.toBe(true);
    const claimOut = parseToolJson<{ lease_token: number }>(validClaim);

    const snapAfterClaim = parseToolJson<{
      active_agents: Array<{ id: string; display_name: string }>;
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapAfterClaim.active_agents.find((a) => a.id === 'core-engineer')?.display_name).toBe('Sora');

    const invalidHb = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_mcp_dn',
        agent_id: 'core-engineer',
        session_id: 'sess_dn',
        lease_token: claimOut.lease_token,
        display_name: '999',
      },
    });
    expect(invalidHb.isError).toBe(true);

    const validHb = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_mcp_dn',
        agent_id: 'core-engineer',
        session_id: 'sess_dn',
        lease_token: claimOut.lease_token,
        display_name: 'Rina',
      },
    });
    expect(validHb.isError).not.toBe(true);

    const snapAfterHb = parseToolJson<{
      active_agents: Array<{ id: string; display_name: string }>;
    }>(await client.callTool({ name: 'board_snapshot', arguments: {} }));
    expect(snapAfterHb.active_agents.find((a) => a.id === 'core-engineer')?.display_name).toBe('Rina');
  });

  it('groups new proposals and confirms only the exact revision of an operator reply', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;
    const agent_id = 'workstream_planner';
    const proposal = { agent_id, title: 'Implement OAuth login', id: 'login_flow', idempotency_key: 'login-plan' };
    const first = await client.callTool({ name: 'propose_task', arguments: proposal });
    expect(first.isError).not.toBe(true);
    const { card } = parseToolJson<{ card: { id: string; display_id: string } }>(first);
    expect(card.display_id).toBe('AUTH-01');
    const retry = await client.callTool({ name: 'propose_task', arguments: proposal });
    expect(parseToolJson(retry)).toEqual(parseToolJson(first));
    const second = await client.callTool({ name: 'propose_task', arguments: { agent_id, title: 'Implement logout' } });
    expect(parseToolJson(second)).toMatchObject({ card: { display_id: 'AUTH-02' } });
    await store.createTaskNote({ card_id: card.id, kind: 'note', body: 'Use the existing provider' }, OPERATOR_ACTOR);
    const snapshot = await client.callTool({ name: 'board_snapshot', arguments: { notes_card_id: card.id } });
    const { task_notes } = parseToolJson<{ task_notes: { id: string; created_at: string }[] }>(snapshot);
    const reply = task_notes[0]!;
    const ack = { agent_id, card_id: card.id, ack_note_id: reply.id, body: 'I will reuse the provider' };
    const stale = await client.callTool({ name: 'add_note', arguments: { ...ack, ack_revision: 'stale' } });
    expect(stale.isError).toBe(true);
    const confirmed = await client.callTool({ name: 'add_note', arguments: { ...ack, ack_revision: reply.created_at } });
    expect(confirmed.isError).not.toBe(true);
    expect(parseToolJson<{note: {body: string}}>(confirmed).note.body).toContain('[bates-ack:');
  });

  it('supports propose_task, batch_propose (atomic), edit_proposal guard, withdraw_proposal, add/remove_dependency, create_group, and add_note', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store, events } = harness;

    // 1. create_group
    const groupRes = await client.callTool({
      name: 'create_group',
      arguments: {
        agent_id: 'planner_kanvas',
        session_id: 'sess_k1',
        id: 'grp_auth',
        name: 'Auth Overhaul',
        prefix: 'auth',
        color: '#22c55e',
      },
    });
    expect(groupRes.isError).not.toBe(true);
    const groupOut = parseToolJson<{ group: { id: string; prefix: string }; event_seq: number }>(
      groupRes,
    );
    expect(groupOut.group).toMatchObject({ id: 'grp_auth', prefix: 'AUTH' });

    // 2. propose_task (backlog/proposed, using group_prefix + idempotency_key)
    const propArgs = {
      agent_id: 'planner_kanvas',
      session_id: 'sess_k1',
      id: 'k_prop_1',
      title: 'Initial auth proposal',
      description: 'Draft OAuth2 flow',
      group_prefix: 'AUTH',
      priority: 'P0' as const,
      department: 'core',
      tags: ['auth', 'phase3b'],
      idempotency_key: 'idem_prop_1',
    };
    const propRes = await client.callTool({ name: 'propose_task', arguments: propArgs });
    expect(propRes.isError).not.toBe(true);
    const propOut = parseToolJson<{
      card: { id: string; column: string; display_id: string; version: number };
      depends_on: string[];
      event_seq: number;
    }>(propRes);
    expect(propOut.card.column).toBe('backlog');
    expect(propOut.card.display_id).toBe('AUTH-01');

    // Idempotent retry returns exact cached payload without duplicate events
    const seqCountBeforeRetry = events.length;
    const propRetry = await client.callTool({ name: 'propose_task', arguments: propArgs });
    expect(parseToolJson(propRetry)).toEqual(propOut);
    expect(events).toHaveLength(seqCountBeforeRetry);

    // 3. batch_propose (atomic rollback on invalid DAG / duplicate prefix, then valid atomic commit)
    const badBatchRes = await client.callTool({
      name: 'batch_propose',
      arguments: {
        agent_id: 'planner_kanvas',
        groups: [{ id: 'grp_fail', name: 'Should Rollback', prefix: 'FAIL' }],
        tasks: [
          {
            id: 'k_fail_1',
            title: 'Should rollback',
            group_id: 'grp_fail',
            depends_on: ['non_existent_card'],
          },
        ],
      },
    });
    expect(badBatchRes.isError).toBe(true);
    expect(await store.getGroup('grp_fail')).toBeNull();
    expect(await store.getCard('k_fail_1')).toBeNull();

    const batchRes = await client.callTool({
      name: 'batch_propose',
      arguments: {
        agent_id: 'planner_kanvas',
        groups: [{ id: 'grp_ev', name: 'Evaluation', prefix: 'EV' }],
        tasks: [
          {
            id: 'k_batch_1',
            title: 'Batch task 1',
            description: 'First draft',
            group_prefix: 'EV',
            yolo_mode: 'yolo',
          },
          {
            id: 'k_batch_2',
            title: 'Batch task 2',
            description: 'Second draft',
            group_id: 'grp_ev',
            depends_on: ['k_batch_1'],
          },
          {
            id: 'k_batch_3',
            title: 'Batch task 3 (withdraw candidate)',
            group_id: 'grp_ev',
          },
        ],
      },
    });
    expect(batchRes.isError).not.toBe(true);
    const batchOut = parseToolJson<{
      groups: Array<{ id: string; prefix: string }>;
      cards: Array<{ id: string; column: string; display_id: string }>;
      event_seq: number;
    }>(batchRes);
    expect(batchOut.groups.map((g) => g.prefix)).toEqual(['EV']);
    expect(batchOut.cards.map((c) => c.display_id)).toEqual(['EV-01', 'EV-02', 'EV-03']);
    expect(batchOut.cards.every((c) => c.column === 'backlog')).toBe(true);

    // 4. edit_proposal allowed while proposed (backlog), rejected on title/description once approved (ready/todo)
    const editDraftRes = await client.callTool({
      name: 'edit_proposal',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_prop_1',
        title: 'Refined auth proposal',
        description: 'Refined OAuth2 PKCE flow',
        tags: ['auth', 'pkce'],
      },
    });
    expect(editDraftRes.isError).not.toBe(true);
    const editedDraft = parseToolJson<{ card: { title: string; description: string; version: number } }>(
      editDraftRes,
    );
    expect(editedDraft.card.title).toBe('Refined auth proposal');
    expect(editedDraft.card.description).toBe('Refined OAuth2 PKCE flow');

    const approved = await store.approveProposal({ card_id: 'k_prop_1' }, OPERATOR_ACTOR);
    expect(approved.card.column).toBe('ready');

    const editApprovedTitle = await client.callTool({
      name: 'edit_proposal',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_prop_1',
        expected_version: approved.card.version,
        title: 'Tampered title after approval',
      },
    });
    expect(editApprovedTitle.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string; statusCode: number } }>(editApprovedTitle)).toMatchObject({
      error: { code: 'POLICY_DENIED', statusCode: 403 },
    });

    const editApprovedDesc = await client.callTool({
      name: 'edit_proposal',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_prop_1',
        description: 'Tampered description after approval',
      },
    });
    expect(editApprovedDesc.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(editApprovedDesc).error.code).toBe(
      'POLICY_DENIED',
    );

    // 5. withdraw_proposal allowed for unapproved backlog card, rejected for approved ready card
    const withdrawApproved = await client.callTool({
      name: 'withdraw_proposal',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_prop_1',
      },
    });
    expect(withdrawApproved.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(withdrawApproved).error.code).toBe(
      'POLICY_DENIED',
    );

    const withdrawDraft = await client.callTool({
      name: 'withdraw_proposal',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_batch_3',
      },
    });
    expect(withdrawDraft.isError).not.toBe(true);
    expect(parseToolJson<{ withdrawn: boolean; card_id: string }>(withdrawDraft)).toMatchObject({
      withdrawn: true,
      card_id: 'k_batch_3',
    });
    expect(await store.getCard('k_batch_3')).toBeNull();

    // 6. add_dependency & remove_dependency (including cycle check)
    const addDepRes = await client.callTool({
      name: 'add_dependency',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_batch_2',
        depends_on_id: 'k_prop_1',
      },
    });
    expect(addDepRes.isError).not.toBe(true);
    expect(
      parseToolJson<{ dependency: { card_id: string; depends_on_id: string } }>(addDepRes)
        .dependency,
    ).toMatchObject({ card_id: 'k_batch_2', depends_on_id: 'k_prop_1' });

    const cycleRes = await client.callTool({
      name: 'add_dependency',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_batch_1',
        depends_on_id: 'k_batch_2',
      },
    });
    expect(cycleRes.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(cycleRes).error.code).toBe('DAG_CYCLE');

    const removeDepRes = await client.callTool({
      name: 'remove_dependency',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_batch_2',
        depends_on_id: 'k_prop_1',
      },
    });
    expect(removeDepRes.isError).not.toBe(true);
    expect(parseToolJson<{ removed: boolean; event_seq: number | null }>(removeDepRes)).toMatchObject({
      removed: true,
    });
    expect(await store.getBlockedBy('k_batch_2')).toEqual(['k_batch_1']);

    const removeMissingRes = await client.callTool({
      name: 'remove_dependency',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_batch_2',
        depends_on_id: 'k_prop_1',
      },
    });
    expect(removeMissingRes.isError).not.toBe(true);
    expect(
      parseToolJson<{ removed: boolean; event_seq: number | null }>(removeMissingRes),
    ).toMatchObject({ removed: false, event_seq: null });

    // 7. add_note appends structured note without overwriting card.description
    const noteRes = await client.callTool({
      name: 'add_note',
      arguments: {
        agent_id: 'planner_kanvas',
        card_id: 'k_prop_1',
        kind: 'plan',
        body: 'Step 1: verify token exchange',
      },
    });
    expect(noteRes.isError).not.toBe(true);
    const noteOut = parseToolJson<{
      note: { kind: string; body: string };
      card: { description: string };
    }>(noteRes);
    expect(noteOut.note.kind).toBe('plan');
    expect(noteOut.card.description).toBe('Refined OAuth2 PKCE flow');
  });

  it('supports ask_human interrupt, attach_artifact validation/storage, and finish_task Verified YOLO & escalation', async () => {
    const tmpDir = await makeTempDir('bates-mcp-kanvas-art-');
    const artifactsDir = path.join(tmpDir, 'artifacts');
    const store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const events: EventRecord[] = [];
    const server = createBatesMcpServer(store, {
      artifactsDir,
      maxArtifactBytes: 512,
      onEvent: (event) => events.push(event),
    });
    const client = new Client({ name: 'kanvas-worker-client', version: '0.1.0-dev' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    activeHarnesses.push({
      store,
      client,
      events,
      close: async () => {
        await Promise.allSettled([client.close(), server.close()]);
        await store.close();
      },
    });

    // Build a YOLO chain: c_yolo_mid_ok -> c_yolo_mid_fail -> c_yolo_target, plus a stop-before gate c_stop_gate
    await store.createCard(
      { id: 'c_yolo_mid_ok', title: 'YOLO intermediate pass', column: 'ready' },
      OPERATOR_ACTOR,
    );
    await store.createCard(
      {
        id: 'c_yolo_mid_fail',
        title: 'YOLO intermediate escalate',
        column: 'ready',
        depends_on: ['c_yolo_mid_ok'],
      },
      OPERATOR_ACTOR,
    );
    await store.createCard(
      {
        id: 'c_yolo_target',
        title: 'YOLO final target',
        column: 'ready',
        depends_on: ['c_yolo_mid_fail'],
        yolo_mode: 'yolo',
      },
      OPERATOR_ACTOR,
    );
    await store.createCard(
      {
        id: 'c_stop_gate',
        title: 'Stop-before gate',
        column: 'ready',
        depends_on: ['c_yolo_mid_ok'],
        yolo_mode: 'yolo_before',
      },
      OPERATOR_ACTOR,
    );

    const claim1 = parseToolJson<{ lease_token: number }>(
      await client.callTool({
        name: 'claim_task',
        arguments: {
          card_id: 'c_yolo_mid_ok',
          agent_id: 'kanvas_worker',
          session_id: 'sess_kw',
        },
      }),
    );

    // 1. attach_artifact validates mime_type, base64, and maxArtifactBytes
    const badMime = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'not a valid mime',
        content_base64: Buffer.from('hello').toString('base64'),
      },
    });
    expect(badMime.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(badMime).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const badBase64 = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'text/plain',
        content_base64: '!!!not-base64!!!',
      },
    });
    expect(badBase64.isError).toBe(true);

    const tooLarge = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'text/plain',
        content_base64: Buffer.alloc(600, 65).toString('base64'),
      },
    });
    expect(tooLarge.isError).toBe(true);
    expect(parseToolJson<{ error: { code: string } }>(tooLarge).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Valid attach_artifact + note_body writes content-addressed blob & creates note
    const payload = Buffer.from('test log output\nline 2\n', 'utf8');
    const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
    const attachRes = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'text/plain',
        kind: 'log',
        label: 'run.log',
        content_base64: payload.toString('base64'),
        note_body: 'Attached test log',
        idempotency_key: 'idem_attach_1',
      },
    });
    expect(attachRes.isError).not.toBe(true);
    const attachOut = parseToolJson<{
      artifact: { id: string; sha256: string; byte_size: number; storage_path: string };
      note?: { id: string; attachment_ids: string[] };
      event_seq: number;
    }>(attachRes);
    expect(attachOut.artifact.sha256).toBe(expectedSha);
    expect(attachOut.artifact.byte_size).toBe(payload.byteLength);
    expect(attachOut.note?.attachment_ids).toEqual([attachOut.artifact.id]);
    const diskBytes = await fs.readFile(path.join(artifactsDir, expectedSha));
    expect(diskBytes.equals(payload)).toBe(true);

    // Idempotent retry returns same artifact & note
    const attachRetry = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'text/plain',
        kind: 'log',
        label: 'run.log',
        content_base64: payload.toString('base64'),
        note_body: 'Attached test log',
        idempotency_key: 'idem_attach_1',
      },
    });
    expect(parseToolJson(attachRetry)).toEqual(attachOut);

    // Also test attaching an artifact directly to an existing agent-authored note via note_id
    const agentNoteRes = await client.callTool({
      name: 'add_note',
      arguments: {
        agent_id: 'kanvas_worker',
        card_id: 'c_yolo_mid_ok',
        kind: 'note',
        body: 'Initial worker note',
      },
    });
    expect(agentNoteRes.isError).not.toBe(true);
    const agentNoteId = parseToolJson<{ note: { id: string } }>(agentNoteRes).note.id;

    const attachToNoteRes = await client.callTool({
      name: 'attach_artifact',
      arguments: {
        agent_id: 'kanvas_worker',
        card_id: 'c_yolo_mid_ok',
        mime_type: 'image/png',
        label: 'screenshot.png',
        content_base64: Buffer.from('PNG_BYTES').toString('base64'),
        note_id: agentNoteId,
      },
    });
    expect(attachToNoteRes.isError).not.toBe(true);
    const attachToNoteOut = parseToolJson<{
      artifact: { id: string; kind: string };
      note?: { id: string; attachment_ids: string[] };
    }>(attachToNoteRes);
    expect(attachToNoteOut.artifact.kind).toBe('image');
    expect(attachToNoteOut.note?.id).toBe(agentNoteId);
    expect(attachToNoteOut.note?.attachment_ids).toEqual([attachToNoteOut.artifact.id]);

    // 2. ask_human sets waiting_for_human=true, question_text, and question note
    const askRes = await client.callTool({
      name: 'ask_human',
      arguments: {
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        card_id: 'c_yolo_mid_ok',
        lease_token: claim1.lease_token,
        question: 'Should we keep backward-compat aliases?',
        attachment_ids: [attachOut.artifact.id],
      },
    });
    expect(askRes.isError).not.toBe(true);
    const askOut = parseToolJson<{
      card: { waiting_for_human: boolean; question_text: string | null; asked_by: string | null };
      note: { kind: string; body: string; attachment_ids: string[] };
      event_seq: number;
    }>(askRes);
    expect(askOut.card.waiting_for_human).toBe(true);
    expect(askOut.card.question_text).toBe('Should we keep backward-compat aliases?');
    expect(askOut.card.asked_by).toBe('kanvas_worker');
    expect(askOut.note.kind).toBe('question');
    expect(askOut.note.attachment_ids).toEqual([attachOut.artifact.id]);

    // 3. finish_task on Verified YOLO intermediate with passing receipt -> auto_done + reached_stop_before_ids
    const finishOkRes = await client.callTool({
      name: 'finish_task',
      arguments: {
        card_id: 'c_yolo_mid_ok',
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        lease_token: claim1.lease_token,
        summary: 'Intermediate task passed all tests',
        artifact_ids: [attachOut.artifact.id],
        receipt: {
          branch: 'feat/yolo-ok',
          commit_shas: ['abcdef1234567890'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(finishOkRes.isError).not.toBe(true);
    const finishOk = parseToolJson<{
      card: { id: string; column: string; completion_summary?: string };
      result_column: string;
      yolo_escalated: boolean;
      yolo_outcome: string;
      reached_stop_before_ids: string[];
      receipt: { id: string } | null;
      event_seq: number;
    }>(finishOkRes);
    expect(finishOk.result_column).toBe('done');
    expect(finishOk.card.column).toBe('done');
    expect(finishOk.yolo_escalated).toBe(false);
    expect(finishOk.yolo_outcome).toBe('auto_done');
    expect(finishOk.reached_stop_before_ids).toEqual(['c_stop_gate']);
    expect(finishOk.receipt?.id).toBeTruthy();

    // 4. finish_task on Verified YOLO intermediate WITHOUT receipt -> fail-closed escalation to review
    const claim2 = parseToolJson<{ lease_token: number }>(
      await client.callTool({
        name: 'claim_task',
        arguments: {
          card_id: 'c_yolo_mid_fail',
          agent_id: 'kanvas_worker',
          session_id: 'sess_kw',
        },
      }),
    );
    const finishEscalateRes = await client.callTool({
      name: 'finish_task',
      arguments: {
        card_id: 'c_yolo_mid_fail',
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        lease_token: claim2.lease_token,
        summary: 'Finished implementation without running receipt',
      },
    });
    expect(finishEscalateRes.isError).not.toBe(true);
    const finishEscalate = parseToolJson<{
      card: { id: string; column: string };
      result_column: string;
      yolo_escalated: boolean;
      yolo_outcome: string;
      escalation_reason: string | null;
      reached_stop_before_ids: string[];
      receipt: unknown;
      event_seq: number;
    }>(finishEscalateRes);
    expect(finishEscalate.result_column).toBe('review');
    expect(finishEscalate.card.column).toBe('review');
    expect(finishEscalate.yolo_escalated).toBe(true);
    expect(finishEscalate.yolo_outcome).toBe('escalated_to_review');
    expect(finishEscalate.escalation_reason).toContain('no proof-of-work receipt provided');
    expect(finishEscalate.receipt).toBeNull();

    // Complete c_yolo_mid_fail after review -> c_yolo_target always stops in review even with valid receipt
    await store.completeCard(
      {
        card_id: 'c_yolo_mid_fail',
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        lease_token: claim2.lease_token,
        summary: 'Completed after human review',
        receipt: {
          branch: 'feat/yolo-mid-fail',
          commit_shas: ['abcdef1234567890'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
      { actor_type: 'agent', actor_id: 'kanvas_worker', session_id: 'sess_kw' },
    );
    const claim3Res = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_yolo_target',
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
      },
    });
    expect(claim3Res.isError).not.toBe(true);
    const claim3 = parseToolJson<{ lease_token: number }>(claim3Res);
    const finishTargetRes = await client.callTool({
      name: 'finish_task',
      arguments: {
        card_id: 'c_yolo_target',
        agent_id: 'kanvas_worker',
        session_id: 'sess_kw',
        lease_token: claim3.lease_token,
        summary: 'Target task ready for human review',
        receipt: {
          branch: 'feat/yolo-target',
          commit_shas: ['1234567890abcdef'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(finishTargetRes.isError).not.toBe(true);
    const finishTarget = parseToolJson<{
      result_column: string;
      yolo_escalated: boolean;
      yolo_outcome: string;
      receipt: { id: string } | null;
    }>(finishTargetRes);
    expect(finishTarget.result_column).toBe('review');
    expect(finishTarget.yolo_escalated).toBe(false);
    expect(finishTarget.yolo_outcome).toBe('target_review');
    expect(finishTarget.receipt?.id).toBeTruthy();
  });

  it('exposes groups on board_snapshot, wires group/group_id/auto_group on create_task, and includes group guidance in MCP instructions', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;

    const instructions = client.getInstructions();
    expect(instructions).toBeDefined();
    expect(instructions).toContain('board_snapshot.groups');
    expect(instructions).toContain('create_group');
    expect(instructions).toContain('Ungrouped');

    await store.createGroup({ id: 'grp_ui', name: 'Frontend', prefix: 'UI', position: 1 }, OPERATOR_ACTOR);
    await store.createGroup({ id: 'grp_core', name: 'Core', prefix: 'CORE', position: 0 }, OPERATOR_ACTOR);

    const initialSnap = BoardSnapshotOutputSchema.parse(
      parseToolJson(await client.callTool({ name: 'board_snapshot', arguments: {} })),
    );
    expect(initialSnap.groups).toEqual([
      { id: 'grp_core', name: 'Core', prefix: 'CORE' },
      { id: 'grp_ui', name: 'Frontend', prefix: 'UI' },
    ]);

    // 1. Explicit group prefix and group_id
    const byPrefix = parseToolJson<{ card: { group_id: string | null; display_id: string | null } }>(
      await client.callTool({
        name: 'create_task',
        arguments: {
          agent_id: 'planner_groups',
          session_id: 'sess_grp',
          id: 'c_grp_prefix',
          title: 'Explicit prefix task',
          group: 'UI',
        },
      }),
    );
    expect(byPrefix.card.group_id).toBe('grp_ui');
    expect(byPrefix.card.display_id).toBe('UI-01');

    const byGroupId = parseToolJson<{ card: { group_id: string | null; display_id: string | null } }>(
      await client.callTool({
        name: 'create_task',
        arguments: {
          agent_id: 'planner_groups',
          session_id: 'sess_grp',
          id: 'c_grp_id',
          title: 'Explicit group_id task',
          group_id: 'grp_core',
        },
      }),
    );
    expect(byGroupId.card.group_id).toBe('grp_core');
    expect(byGroupId.card.display_id).toBe('CORE-01');

    // 2. auto_group infers domain group ('Fix OAuth login' -> AUTH) and reuses it on subsequent tasks
    const autoAuth1 = parseToolJson<{ card: { group_id: string | null; display_id: string | null } }>(
      await client.callTool({
        name: 'create_task',
        arguments: {
          agent_id: 'planner_groups',
          session_id: 'sess_grp',
          id: 'c_auto_auth_1',
          title: 'Fix OAuth login',
        },
      }),
    );
    expect(autoAuth1.card.group_id).toBeTruthy();
    expect(autoAuth1.card.display_id).toBe('AUTH-01');

    const autoAuth2 = parseToolJson<{ card: { group_id: string | null; display_id: string | null } }>(
      await client.callTool({
        name: 'create_task',
        arguments: {
          agent_id: 'planner_groups',
          session_id: 'sess_grp',
          id: 'c_auto_auth_2',
          title: 'Handle SSO logout',
        },
      }),
    );
    expect(autoAuth2.card.group_id).toBe(autoAuth1.card.group_id);
    expect(autoAuth2.card.display_id).toBe('AUTH-02');

    // 3. auto_group: false leaves task ungrouped
    const ungroupedRes = parseToolJson<{ card: { group_id: string | null; display_id: string | null } }>(
      await client.callTool({
        name: 'create_task',
        arguments: {
          agent_id: 'planner_groups',
          session_id: 'sess_grp',
          id: 'c_no_auto',
          title: 'Fix OAuth login',
          auto_group: false,
        },
      }),
    );
    expect(ungroupedRes.card.group_id).toBeNull();
    expect(ungroupedRes.card.display_id).toBeNull();

    // 4. board_snapshot reflects the newly auto-created AUTH group
    const updatedSnap = BoardSnapshotOutputSchema.parse(
      parseToolJson(await client.callTool({ name: 'board_snapshot', arguments: {} })),
    );
    expect(updatedSnap.groups).toEqual([
      { id: 'grp_core', name: 'Core', prefix: 'CORE' },
      { id: 'grp_ui', name: 'Frontend', prefix: 'UI' },
      { id: autoAuth1.card.group_id!, name: 'Authentication', prefix: 'AUTH' },
    ]);
  });

  it('assigns lanes cleanly when propose_task and batch_propose pass group alias instead of group_prefix', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;

    await store.createGroup({ id: 'grp_ui', name: 'Frontend', prefix: 'UI', position: 0 }, OPERATOR_ACTOR);
    await store.createGroup({ id: 'grp_core', name: 'Core', prefix: 'CORE', position: 1 }, OPERATOR_ACTOR);

    const proposed = parseToolJson<{
      card: { id: string; group_id: string | null; display_id: string | null; column: string };
    }>(
      await client.callTool({
        name: 'propose_task',
        arguments: {
          agent_id: 'planner_alias',
          session_id: 'sess_alias',
          id: 'c_prop_group_alias',
          title: 'Polish Kanban badges',
          group: 'UI',
        },
      }),
    );
    expect(proposed.card.column).toBe('backlog');
    expect(proposed.card.group_id).toBe('grp_ui');
    expect(proposed.card.display_id).toBe('UI-01');

    const batched = parseToolJson<{
      cards: Array<{ id: string; group_id: string | null; display_id: string | null }>;
    }>(
      await client.callTool({
        name: 'batch_propose',
        arguments: {
          agent_id: 'planner_alias',
          session_id: 'sess_alias',
          tasks: [
            {
              id: 'c_batch_group_ui',
              title: 'Polish Graph toolbar',
              group: 'UI',
            },
            {
              id: 'c_batch_group_core',
              title: 'Tighten Core contracts',
              group_prefix: 'CORE',
            },
          ],
        },
      }),
    );
    expect(batched.cards).toEqual([
      expect.objectContaining({ id: 'c_batch_group_ui', group_id: 'grp_ui', display_id: 'UI-02' }),
      expect.objectContaining({ id: 'c_batch_group_core', group_id: 'grp_core', display_id: 'CORE-01' }),
    ]);
  });

  it('wires active instruction compression style into MCP instructions, tool descriptions, and poteto-agent prompt', async () => {
    const defaultHarness = await createTestHarness();
    activeHarnesses.push(defaultHarness);
    const defaultInstructions = defaultHarness.client.getInstructions() ?? '';
    expect(defaultInstructions).toContain(BOTH_RUNTIME_DIRECTIVE);

    const defaultPrompt = await defaultHarness.client.getPrompt({
      name: 'poteto-agent',
      arguments: { task: 'Inspect tools' },
    });
    const defaultPromptText = JSON.stringify(defaultPrompt.messages);
    expect(defaultPromptText).toContain(BOTH_RUNTIME_DIRECTIVE);

    const defaultTools = await defaultHarness.client.listTools();
    const defaultProposeDesc = defaultTools.tools.find((t) => t.name === 'propose_task')?.description ?? '';
    expect(defaultProposeDesc).toContain('board_snapshot.groups');

    // Store with active bates:instruction_style = 'off' disables compression and directives
    const offStore = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const proposedStyle = await offStore.proposeDecision(
      {
        title: 'Disable compression',
        rationale: 'Keep full prose',
        scope: 'global',
        rule_kind: 'config',
        rule_key: 'bates:instruction_style',
        rule_value: 'off',
      },
      OPERATOR_ACTOR,
    );
    await offStore.updateDecision(
      {
        id: proposedStyle.decision.id,
        expected_version: proposedStyle.decision.version,
        status: 'active',
        approved_by: OPERATOR_ACTOR.actor_id,
      },
      OPERATOR_ACTOR,
    );
    const offServer = createBatesMcpServer(offStore);
    const offClient = new Client({ name: 'off-style-client', version: '0.1.0-dev' });
    const [oct, ost] = InMemoryTransport.createLinkedPair();
    await Promise.all([offServer.connect(ost), offClient.connect(oct)]);
    activeHarnesses.push({
      store: offStore,
      client: offClient,
      events: [],
      close: async () => {
        await Promise.allSettled([offClient.close(), offServer.close()]);
        await offStore.close();
      },
    });

    const offInstructions = offClient.getInstructions() ?? '';
    expect(offInstructions).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(offInstructions).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(offInstructions).not.toContain(BOTH_RUNTIME_DIRECTIVE);

    const offPrompt = await offClient.getPrompt({
      name: 'poteto-agent',
      arguments: { task: 'Inspect tools' },
    });
    const offPromptText = JSON.stringify(offPrompt.messages);
    expect(offPromptText).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(offPromptText).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(offPromptText).not.toContain(BOTH_RUNTIME_DIRECTIVE);

    const offTools = await offClient.listTools();
    const offProposeDesc = offTools.tools.find((t) => t.name === 'propose_task')?.description ?? '';
    expect(Buffer.byteLength(defaultProposeDesc, 'utf8')).toBeLessThan(
      Buffer.byteLength(offProposeDesc, 'utf8'),
    );
  });

  it('exposes departments (DepartmentCapacity[]) on board_snapshot and department_wip on next_task.wip_status', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);

    await harness.store.upsertDepartment(
      { id: 'core', name: 'Core', hue: '#2bb3a3', wip_limit: 0 },
      OPERATOR_ACTOR,
    );
    await harness.store.upsertDepartment(
      { id: 'qa', name: 'QA', hue: '#e0a63e', wip_limit: 1 },
      OPERATOR_ACTOR,
    );

    await harness.store.createCard(
      { id: 'c_core_1', title: 'Core 1', column: 'ready', department: 'core' },
      OPERATOR_ACTOR,
    );
    await harness.store.createCard(
      { id: 'c_qa_1', title: 'QA 1', column: 'ready', department: 'qa' },
      OPERATOR_ACTOR,
    );

    await harness.client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_core_1',
        agent_id: 'agent_core',
        session_id: 'sess_core',
        idempotency_key: 'idem_mcp_dept_1',
      },
    });
    await harness.client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_qa_1',
        agent_id: 'agent_qa',
        session_id: 'sess_qa',
        idempotency_key: 'idem_mcp_dept_2',
      },
    });

    const snapshot = parseToolJson<{
      departments: Array<{
        id: string;
        name: string;
        wip_limit: number;
        active_count: number;
        at_capacity: boolean;
      }>;
    }>(await harness.client.callTool({ name: 'board_snapshot', arguments: {} }));

    expect(snapshot.departments).toEqual([
      expect.objectContaining({
        id: 'core',
        name: 'Core',
        wip_limit: 0,
        active_count: 1,
        at_capacity: false,
      }),
      expect.objectContaining({
        id: 'qa',
        name: 'QA',
        wip_limit: 1,
        active_count: 1,
        at_capacity: true,
      }),
    ]);

    const nextAll = parseToolJson<{
      wip_status: {
        exceeded: boolean;
        department_wip: Array<{
          id: string;
          name: string;
          wip_limit: number;
          active_count: number;
          at_capacity: boolean;
        }>;
      };
    }>(
      await harness.client.callTool({
        name: 'next_task',
        arguments: { agent_id: 'agent_observer' },
      }),
    );
    expect(nextAll.wip_status.department_wip).toEqual([
      { id: 'core', name: 'Core', wip_limit: 0, active_count: 1, at_capacity: false },
      { id: 'qa', name: 'QA', wip_limit: 1, active_count: 1, at_capacity: true },
    ]);

    const nextQa = parseToolJson<{
      wip_status: {
        exceeded: boolean;
        department_wip: Array<{
          id: string;
          name: string;
          wip_limit: number;
          active_count: number;
          at_capacity: boolean;
        }>;
      };
    }>(
      await harness.client.callTool({
        name: 'next_task',
        arguments: { agent_id: 'agent_observer', department: 'qa' },
      }),
    );
    expect(nextQa.wip_status.exceeded).toBe(true);
    expect(nextQa.wip_status.department_wip).toEqual([
      { id: 'qa', name: 'QA', wip_limit: 1, active_count: 1, at_capacity: true },
    ]);
  });
});
