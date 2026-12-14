import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  BoardSnapshotOutputSchema,
  DefaultDagEngine,
  EVENT_TYPES,
  GitReceiptVerifier,
  MCP_TOOL_NAMES,
  SqliteStore,
  type ActorContext,
  type EventRecord,
  type PolicyEvaluator,
  type StoreDependencies,
} from '@bureauhaus/core';
import { createBureauhausMcpServer } from './server-factory.js';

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
  const server = createBureauhausMcpServer(store, {
    onEvent: (event) => {
      events.push(event);
    },
  });

  const client = new Client({
    name: 'bureauhaus-test-client',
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

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop();
    if (harness) {
      await harness.close();
    }
  }
});

describe('@bureauhaus/mcp 12-tool core & resources', () => {
  it('lists strictly the 12 canonical Bureauhaus tools and executes the full lifecycle end-to-end', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store, events } = harness;

    // 1. Verify strictly 12 canonical tools are registered
    const listedTools = await client.listTools();
    expect(listedTools.tools).toHaveLength(12);
    expect(listedTools.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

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

  it('serves all 4 resources (board://snapshot, board://card/{id}, policy://agents-md, ui://bureauhaus/studio)', async () => {
    const harness = await createTestHarness();
    activeHarnesses.push(harness);
    const { client, store } = harness;

    const listedResources = await client.listResources();
    expect(listedResources.resources.map((r) => r.uri)).toEqual([
      'board://snapshot',
      'policy://agents-md',
      'ui://bureauhaus/studio',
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
      'ui://bureauhaus/studio',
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
    expect(policyMd).toContain('# Bureauhaus Active Policy');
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
});
