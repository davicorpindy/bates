import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  BoardSnapshotOutputSchema,
  DefaultDagEngine,
  HeartbeatOutputSchema,
  NextTaskOutputSchema,
  PostProgressOutputSchema,
  SqliteStore,
  type ActorContext,
  type EventRecord,
} from '@bureauhaus/core';
import { createBureauhausMcpServer } from './server-factory.js';

interface InboxHarness {
  store: SqliteStore;
  client: Client;
  events: EventRecord[];
  close: () => Promise<void>;
}

const OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_ui',
};

async function createInboxHarness(): Promise<InboxHarness> {
  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
  });
  const events: EventRecord[] = [];
  const server = createBureauhausMcpServer(store, {
    onEvent: (event) => events.push(event),
  });
  const client = new Client({
    name: 'bureauhaus-inbox-test-client',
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

function parseToolJson<T>(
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

const harnesses: InboxHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    if (h) {
      await h.close();
    }
  }
});

describe('@bureauhaus/mcp two-way card feedback & heartbeat inbox', () => {
  it('delivers operator edits & comments via heartbeat/post_progress, enforces ack_card_version on complete_task, and surfaces sendBackWithFeedback in next_task', async () => {
    const harness = await createInboxHarness();
    harnesses.push(harness);
    const { store, client } = harness;

    await store.createCard(
      {
        id: 'c_other',
        title: 'Higher priority baseline card',
        description: 'Baseline work',
        column: 'ready',
        priority: 'P0',
        department: 'core',
      },
      OPERATOR_ACTOR,
    );

    const created = await store.createCard(
      {
        id: 'c_inbox',
        title: 'Two-way inbox card',
        description: 'Initial task description',
        column: 'ready',
        priority: 'P1',
        department: 'core',
      },
      OPERATOR_ACTOR,
    );
    expect(created.card.version).toBe(1);

    // 1. Agent claims card
    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_inbox',
        agent_id: 'core-engineer',
        session_id: 'sess_flash_1',
        agent_model: 'gemini-2.5-flash',
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claim = parseToolJson<{ lease_token: number; version: number }>(claimRes);
    expect(claim.version).toBe(2);

    // 2. Human updates description and posts a human comment
    const humanUpdate = await store.updateCard(
      {
        id: 'c_inbox',
        expected_version: claim.version,
        description: 'Revised description from operator',
      },
      OPERATOR_ACTOR,
    );
    expect(humanUpdate.card.version).toBe(3);

    const humanComment = await store.commentOnCard(
      {
        card_id: 'c_inbox',
        body: 'Also verify migration 002 on existing DBs',
        kind: 'note',
      },
      OPERATOR_ACTOR,
    );

    // 3. heartbeat sees inbox.card_edited_since_claim === true, updated_description, unread_human_comments
    const hbRes = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_inbox',
        agent_id: 'core-engineer',
        session_id: 'sess_flash_1',
        lease_token: claim.lease_token,
      },
    });
    expect(hbRes.isError).not.toBe(true);
    const hb = HeartbeatOutputSchema.parse(parseToolJson(hbRes));
    expect(hb.inbox).toBeDefined();
    expect(hb.inbox?.card_version).toBe(3);
    expect(hb.inbox?.card_edited_since_claim).toBe(true);
    expect(hb.inbox?.updated_title).toBe('Two-way inbox card');
    expect(hb.inbox?.updated_description).toBe('Revised description from operator');
    expect(hb.inbox?.unread_human_comments).toHaveLength(1);
    expect(hb.inbox?.unread_human_comments[0]?.body).toBe(
      'Also verify migration 002 on existing DBs',
    );
    expect(hb.inbox?.latest_feedback_seq).toBe(humanComment.event_seq);

    // 4. complete_task without ack_card_version fails with CARD_UPDATED_ACK_REQUIRED
    const unackedComplete = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_inbox',
        agent_id: 'core-engineer',
        session_id: 'sess_flash_1',
        lease_token: claim.lease_token,
        receipt: {
          branch: 'feat/t029-two-way-inbox',
          commit_shas: ['abcdef1234567890'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(unackedComplete.isError).toBe(true);
    const errPayload = parseToolJson<{
      error: { code: string; statusCode: number; details: { reason: string; card_version: number } };
    }>(unackedComplete);
    expect(errPayload.error.code).toBe('VERSION_CONFLICT');
    expect(errPayload.error.statusCode).toBe(412);
    expect(errPayload.error.details.reason).toBe('CARD_UPDATED_ACK_REQUIRED');
    expect(errPayload.error.details.card_version).toBe(3);

    // 5. post_progress with last_seen_seq filters out seen comment, while card_edited_since_claim stays true until ack
    const progRes = await client.callTool({
      name: 'post_progress',
      arguments: {
        card_id: 'c_inbox',
        agent_id: 'core-engineer',
        session_id: 'sess_flash_1',
        lease_token: claim.lease_token,
        summary: 'Reading operator comment',
        last_seen_seq: humanComment.event_seq,
      },
    });
    expect(progRes.isError).not.toBe(true);
    const prog = PostProgressOutputSchema.parse(parseToolJson(progRes));
    expect(prog.inbox?.unread_human_comments).toEqual([]);
    expect(prog.inbox?.card_edited_since_claim).toBe(true);

    // 6. complete_task with ack_card_version succeeds
    const ackedComplete = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_inbox',
        agent_id: 'core-engineer',
        session_id: 'sess_flash_1',
        lease_token: claim.lease_token,
        ack_card_version: 3,
        receipt: {
          branch: 'feat/t029-two-way-inbox',
          commit_shas: ['abcdef1234567890'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(ackedComplete.isError).not.toBe(true);

    // 7. Create a second card, move to review, and call sendBackWithFeedback
    await store.createCard(
      {
        id: 'c_review_back',
        title: 'Card sent back from review',
        description: 'Needs follow-up fix',
        column: 'ready',
        priority: 'P2',
        department: 'core',
      },
      OPERATOR_ACTOR,
    );

    const claimReviewRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_review_back',
        agent_id: 'ui-engineer',
        session_id: 'sess_ui_1',
      },
    });
    const claimReview = parseToolJson<{ lease_token: number }>(claimReviewRes);

    const reqReviewRes = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 'c_review_back',
        agent_id: 'ui-engineer',
        session_id: 'sess_ui_1',
        lease_token: claimReview.lease_token,
        summary: 'Ready for operator review',
      },
    });
    expect(reqReviewRes.isError).not.toBe(true);

    const sentBack = await store.sendBackWithFeedback(
      {
        card_id: 'c_review_back',
        body: 'Please tighten the spacing on the inbox badge',
      },
      OPERATOR_ACTOR,
    );
    expect(sentBack.card.column).toBe('ready');
    expect(sentBack.comment.kind).toBe('review_note');

    // 8. next_task and board_snapshot surface pending_feedback_cards & boost c_review_back first
    const nextRes = await client.callTool({
      name: 'next_task',
      arguments: {
        agent_id: 'ui-engineer',
        department: 'core',
      },
    });
    expect(nextRes.isError).not.toBe(true);
    const next = NextTaskOutputSchema.parse(parseToolJson(nextRes));
    expect(next.candidates[0]?.id).toBe('c_review_back');
    expect(next.pending_feedback_cards).toHaveLength(1);
    expect(next.pending_feedback_cards?.[0]).toMatchObject({
      card_id: 'c_review_back',
      column: 'ready',
      needs_agent_sync: true,
      unread_comment_count: 1,
      last_human_comment: 'Please tighten the spacing on the inbox badge',
    });

    const snapRes = await client.callTool({
      name: 'board_snapshot',
      arguments: { department: 'core' },
    });
    expect(snapRes.isError).not.toBe(true);
    const snap = BoardSnapshotOutputSchema.parse(parseToolJson(snapRes));
    expect(snap.pending_feedback_cards).toHaveLength(1);
    expect(snap.pending_feedback_cards?.[0]?.card_id).toBe('c_review_back');
  });

  it('surfaces review_verdict and inbox.review_decision across board_snapshot, next_task, and heartbeat for approve/deny verdicts', async () => {
    const harness = await createInboxHarness();
    harnesses.push(harness);
    const { store, client } = harness;

    await store.createCard(
      {
        id: 'c_mcp_review',
        title: 'MCP review verdict card',
        description: 'Verify approve & deny surfacing',
        column: 'ready',
        priority: 'P1',
        department: 'core',
      },
      OPERATOR_ACTOR,
    );

    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_mcp_review',
        agent_id: 'core-engineer',
        session_id: 'sess_rev_1',
      },
    });
    const claim = parseToolJson<{ lease_token: number }>(claimRes);

    const reqRes = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 'c_mcp_review',
        agent_id: 'core-engineer',
        session_id: 'sess_rev_1',
        lease_token: claim.lease_token,
        summary: 'Ready for verdict',
      },
    });
    expect(reqRes.isError).not.toBe(true);

    // Operator approves card in review
    const approved = await store.reviewCard(
      {
        card_id: 'c_mcp_review',
        decision: 'approve',
        note: 'Ship it after receipt',
      },
      OPERATOR_ACTOR,
    );
    expect(approved.verdict).toBe('approved');

    // board_snapshot & next_task expose review_verdict: 'approved'
    const snapApproved = BoardSnapshotOutputSchema.parse(
      parseToolJson(
        await client.callTool({
          name: 'board_snapshot',
          arguments: { department: 'core' },
        }),
      ),
    );
    expect(
      snapApproved.cards.find((c) => c.id === 'c_mcp_review')?.review_verdict,
    ).toBe('approved');
    expect(snapApproved.pending_feedback_cards).toContainEqual(
      expect.objectContaining({
        card_id: 'c_mcp_review',
        review_verdict: 'approved',
      }),
    );

    const nextApproved = NextTaskOutputSchema.parse(
      parseToolJson(
        await client.callTool({
          name: 'next_task',
          arguments: { agent_id: 'core-engineer', department: 'core' },
        }),
      ),
    );
    expect(nextApproved.pending_feedback_cards).toContainEqual(
      expect.objectContaining({
        card_id: 'c_mcp_review',
        review_verdict: 'approved',
      }),
    );

    // heartbeat surfaces inbox.review_decision
    const hbApproved = HeartbeatOutputSchema.parse(
      parseToolJson(
        await client.callTool({
          name: 'heartbeat',
          arguments: {
            card_id: 'c_mcp_review',
            agent_id: 'core-engineer',
            session_id: 'sess_rev_1',
            lease_token: claim.lease_token,
          },
        }),
      ),
    );
    expect(hbApproved.inbox?.review_decision).toMatchObject({
      verdict: 'approved',
      reviewer_id: OPERATOR_ACTOR.actor_id,
      note: 'Ship it after receipt',
    });

    // Operator denies with release_lease: true -> moves to ready with review_verdict: 'denied'
    const denied = await store.reviewCard(
      {
        card_id: 'c_mcp_review',
        decision: 'deny',
        note: 'Add regression test',
        release_lease: true,
      },
      OPERATOR_ACTOR,
    );
    expect(denied.verdict).toBe('denied');
    expect(denied.card.column).toBe('ready');

    const nextDenied = NextTaskOutputSchema.parse(
      parseToolJson(
        await client.callTool({
          name: 'next_task',
          arguments: { agent_id: 'core-engineer', department: 'core' },
        }),
      ),
    );
    expect(nextDenied.candidates[0]?.id).toBe('c_mcp_review');
    expect(nextDenied.pending_feedback_cards).toContainEqual(
      expect.objectContaining({
        card_id: 'c_mcp_review',
        column: 'ready',
        needs_agent_sync: true,
        review_verdict: 'denied',
      }),
    );
  });
});
