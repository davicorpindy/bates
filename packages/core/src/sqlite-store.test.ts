import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { isBureauhausError } from './errors.js';
import { EVENT_TYPES } from './schemas.js';
import { SqliteStore } from './sqlite-store.js';
import type { PolicyEvaluator, ReceiptVerifier } from './store.js';
import type { ActorContext, ReceiptSubmission } from './types.js';

const USER_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_1',
};

function agentActor(agentId: string, sessionId = `sess_${agentId}`): ActorContext {
  return {
    actor_type: 'agent',
    actor_id: agentId,
    agent_model: 'gemini-2.5-flash',
    session_id: sessionId,
  };
}

function validReceipt(overrides: Partial<ReceiptSubmission> = {}): ReceiptSubmission {
  return {
    branch: 'feat/t003-sqlite-store',
    commit_shas: ['1234567890abcdef1234567890abcdef12345678'],
    diffstat: '2 files changed, 500 insertions(+)',
    test_command: 'npm run test:run',
    test_exit_code: 0,
    test_output_tail: 'All tests passed',
    ...overrides,
  };
}

const tempDirs: string[] = [];

function createTempDbPath(filename = 'bureauhaus.sqlite'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureauhaus-store-'));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SqliteStore', () => {
  it('initializes WAL mode on file-backed DB and persists across re-open', async () => {
    const dbPath = createTempDbPath();
    const store1 = new SqliteStore(dbPath);
    try {
      const journalRow = store1.db.prepare('PRAGMA journal_mode').get() as {
        journal_mode: string;
      };
      expect(journalRow.journal_mode.toLowerCase()).toBe('wal');

      await store1.upsertBoardMeta(
        { name: 'Bureauhaus Main', description: 'WAL test board' },
        USER_ACTOR,
      );
      await store1.createCard(
        { id: 'c_persist', title: 'Persist across restarts', column: 'ready' },
        USER_ACTOR,
      );
    } finally {
      await store1.close();
    }

    const store2 = new SqliteStore(dbPath);
    try {
      const meta = await store2.getBoardMeta();
      expect(meta?.name).toBe('Bureauhaus Main');
      const card = await store2.getCard('c_persist');
      expect(card?.title).toBe('Persist across restarts');
      expect(card?.column).toBe('ready');
    } finally {
      await store2.close();
    }
  });

  it('1. 20-way concurrent claim race: strictly 1 succeeds and 19 reject with ALREADY_CLAIMED', async () => {
    const dbPath = createTempDbPath('race.sqlite');
    const store = new SqliteStore(dbPath);
    try {
      await store.createCard(
        { id: 'c_race', title: 'Contended task', column: 'ready', priority: 'P0' },
        USER_ACTOR,
      );

      const agents = Array.from({ length: 20 }, (_, i) => `agent_${i + 1}`);
      const results = await Promise.allSettled(
        agents.map((agentId) =>
          store.claimCard(
            {
              card_id: 'c_race',
              agent_id: agentId,
              session_id: `sess_${agentId}`,
            },
            agentActor(agentId),
          ),
        ),
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(19);

      const winner = fulfilled[0];
      if (winner?.status === 'fulfilled') {
        expect(winner.value.lease_token).toBe(1);
        expect(winner.value.column).toBe('in_progress');
      }

      for (const failure of rejected) {
        if (failure.status === 'rejected') {
          expect(isBureauhausError(failure.reason)).toBe(true);
          if (isBureauhausError(failure.reason)) {
            expect(failure.reason.code).toBe('ALREADY_CLAIMED');
            expect(failure.reason.statusCode).toBe(409);
          }
        }
      }

      const activeLease = await store.getActiveLease('c_race');
      expect(activeLease?.lease_token).toBe(1);
    } finally {
      await store.close();
    }
  });

  it('2. fencing token rejection: stale lease_token 1 throws LEASE_SUPERSEDED after reclaim by token 2', async () => {
    let currentTime = new Date('2026-12-14T01:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => currentTime });
    try {
      await store.createCard(
        { id: 'c_fence', title: 'Fenced card', column: 'ready', max_reclaims: 3 },
        USER_ACTOR,
      );

      // Agent A claims card -> token 1
      const claimA = await store.claimCard(
        {
          card_id: 'c_fence',
          agent_id: 'agent_a',
          session_id: 'sess_a',
          lease_ttl_seconds: 60,
        },
        agentActor('agent_a', 'sess_a'),
      );
      expect(claimA.lease_token).toBe(1);

      // Advance clock past TTL -> heartbeat with expired token 1 fails with LEASE_EXPIRED
      currentTime = new Date('2026-12-14T01:02:00.000Z');
      await expect(
        store.heartbeatLease(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_EXPIRED' });

      // Sweep expired lease -> returns card to ready
      const swept = await store.sweepExpiredLeases(currentTime.toISOString());
      expect(swept.expired_lease_ids).toEqual([claimA.lease_id]);
      expect(swept.requeued_card_ids).toEqual(['c_fence']);
      expect(swept.dead_lettered_card_ids).toEqual([]);

      const cardAfterSweep = await store.getCardOrThrow('c_fence');
      expect(cardAfterSweep.column).toBe('ready');
      expect(cardAfterSweep.reclaim_count).toBe(1);

      // Agent B claims card -> token 2
      const claimB = await store.claimCard(
        {
          card_id: 'c_fence',
          agent_id: 'agent_b',
          session_id: 'sess_b',
          lease_ttl_seconds: 120,
        },
        agentActor('agent_b', 'sess_b'),
      );
      expect(claimB.lease_token).toBe(2);

      // Stale agent A attempts heartbeat, postProgress, requestReview, releaseCard, completeCard with token 1 -> LEASE_SUPERSEDED
      await expect(
        store.heartbeatLease(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_SUPERSEDED', statusCode: 409 });

      await expect(
        store.postProgress(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
            summary: 'Stale write attempt',
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_SUPERSEDED', statusCode: 409 });

      await expect(
        store.requestReview(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_SUPERSEDED', statusCode: 409 });

      await expect(
        store.releaseCard(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_SUPERSEDED', statusCode: 409 });

      await expect(
        store.completeCard(
          {
            card_id: 'c_fence',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_token: 1,
            receipt: validReceipt(),
          },
          agentActor('agent_a', 'sess_a'),
        ),
      ).rejects.toMatchObject({ code: 'LEASE_SUPERSEDED', statusCode: 409 });
    } finally {
      await store.close();
    }
  });

  it('3. idempotency deduplication: repeated mutations return cached result with 0 extra events', async () => {
    const store = new SqliteStore(':memory:');
    try {
      // createCard idempotency
      const create1 = await store.createCard(
        {
          id: 'c_idem',
          title: 'Idempotent task',
          column: 'ready',
          idempotency_key: 'idem-create-1',
        },
        agentActor('agent_1'),
      );
      const seqAfterCreate1 = await store.getLatestEventSeq();

      const create2 = await store.createCard(
        {
          id: 'c_idem_should_not_exist',
          title: 'Idempotent task retry',
          column: 'ready',
          idempotency_key: 'idem-create-1',
        },
        agentActor('agent_1'),
      );
      expect(create2).toEqual(create1);
      expect(await store.getLatestEventSeq()).toBe(seqAfterCreate1);
      expect(await store.getCard('c_idem_should_not_exist')).toBeNull();

      // claimCard idempotency
      const claim1 = await store.claimCard(
        {
          card_id: 'c_idem',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          idempotency_key: 'idem-claim-1',
        },
        agentActor('agent_1', 'sess_1'),
      );
      const seqAfterClaim1 = await store.getLatestEventSeq();

      const claim2 = await store.claimCard(
        {
          card_id: 'c_idem',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          idempotency_key: 'idem-claim-1',
        },
        agentActor('agent_1', 'sess_1'),
      );
      expect(claim2).toEqual(claim1);
      expect(await store.getLatestEventSeq()).toBe(seqAfterClaim1);

      // completeCard idempotency
      const complete1 = await store.completeCard(
        {
          card_id: 'c_idem',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
          receipt: validReceipt(),
          idempotency_key: 'idem-complete-1',
        },
        agentActor('agent_1', 'sess_1'),
      );
      const seqAfterComplete1 = await store.getLatestEventSeq();

      const complete2 = await store.completeCard(
        {
          card_id: 'c_idem',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
          receipt: validReceipt(),
          idempotency_key: 'idem-complete-1',
        },
        agentActor('agent_1', 'sess_1'),
      );
      expect(complete2).toEqual(complete1);
      expect(await store.getLatestEventSeq()).toBe(seqAfterComplete1);
      expect(await store.listReceipts('c_idem')).toHaveLength(1);
    } finally {
      await store.close();
    }
  });

  it('4. dead-letter cap: 3 expired leases move card to blocked and emit CARD_DEAD_LETTERED', async () => {
    let nowMs = Date.parse('2026-12-14T02:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => new Date(nowMs) });
    try {
      await store.createCard(
        { id: 'c_dlq', title: 'Flaky task', column: 'ready', max_reclaims: 3 },
        USER_ACTOR,
      );

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const agentId = `agent_${attempt}`;
        await store.claimCard(
          {
            card_id: 'c_dlq',
            agent_id: agentId,
            session_id: `sess_${attempt}`,
            lease_ttl_seconds: 30,
          },
          agentActor(agentId, `sess_${attempt}`),
        );

        nowMs += 31_000;
        const sweep = await store.sweepExpiredLeases();
        expect(sweep.expired_lease_ids).toHaveLength(1);

        const card = await store.getCardOrThrow('c_dlq');
        expect(card.reclaim_count).toBe(attempt);

        if (attempt < 3) {
          expect(card.column).toBe('ready');
          expect(sweep.requeued_card_ids).toEqual(['c_dlq']);
          expect(sweep.dead_lettered_card_ids).toEqual([]);
          expect(sweep.events[0]?.event_type).toBe(EVENT_TYPES.CARD_LEASE_EXPIRED);
        } else {
          expect(card.column).toBe('blocked');
          expect(sweep.requeued_card_ids).toEqual([]);
          expect(sweep.dead_lettered_card_ids).toEqual(['c_dlq']);
          expect(sweep.events[0]?.event_type).toBe(EVENT_TYPES.CARD_DEAD_LETTERED);
        }
      }

      await expect(
        store.claimCard(
          {
            card_id: 'c_dlq',
            agent_id: 'agent_4',
            session_id: 'sess_4',
          },
          agentActor('agent_4', 'sess_4'),
        ),
      ).rejects.toMatchObject({ code: 'DEAD_LETTERED' });
    } finally {
      await store.close();
    }
  });

  it('5. OCC expected_version: stale expected_version on updateCard throws VERSION_CONFLICT (412)', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const { card } = await store.createCard(
        { id: 'c_occ', title: 'OCC card', column: 'ready' },
        USER_ACTOR,
      );
      expect(card.version).toBe(1);

      const updated = await store.updateCard(
        { id: 'c_occ', expected_version: 1, title: 'Updated v2' },
        USER_ACTOR,
      );
      expect(updated.card.version).toBe(2);

      await expect(
        store.updateCard(
          { id: 'c_occ', expected_version: 1, title: 'Stale write' },
          USER_ACTOR,
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', statusCode: 412 });

      await expect(
        store.deleteCard('c_occ', 1, USER_ACTOR),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', statusCode: 412 });
    } finally {
      await store.close();
    }
  });

  it('6. receipt required, verifier integration, and monotonic listEventsSince replay', async () => {
    const verifier: ReceiptVerifier = {
      async verify(input) {
        if (input.submission.test_exit_code !== 0) {
          return {
            valid: false,
            verification_mode: 'verified',
            branch: input.submission.branch,
            commit_shas: input.submission.commit_shas,
            diffstat: input.submission.diffstat ?? '',
            verification_details: { exit_code: input.submission.test_exit_code },
            verified_at: null,
            error_message: 'Tests failed',
          };
        }
        return {
          valid: true,
          verification_mode: 'verified',
          branch: input.submission.branch,
          commit_shas: input.submission.commit_shas,
          diffstat: input.submission.diffstat ?? '1 file changed',
          verification_details: { checked: true },
          verified_at: '2026-12-14T01:05:00.000Z',
        };
      },
    };

    const store = new SqliteStore(':memory:', { receipt_verifier: verifier });
    try {
      await store.createCard(
        { id: 'c_rcpt', title: 'Needs receipt', column: 'ready' },
        USER_ACTOR,
      );
      const claim = await store.claimCard(
        { card_id: 'c_rcpt', agent_id: 'agent_r', session_id: 'sess_r' },
        agentActor('agent_r', 'sess_r'),
      );

      // Missing receipt -> RECEIPT_REQUIRED
      await expect(
        store.completeCard(
          {
            card_id: 'c_rcpt',
            agent_id: 'agent_r',
            session_id: 'sess_r',
            lease_token: claim.lease_token,
            receipt: undefined as unknown as ReceiptSubmission,
          },
          agentActor('agent_r', 'sess_r'),
        ),
      ).rejects.toMatchObject({ code: 'RECEIPT_REQUIRED', statusCode: 422 });

      // Failing verifier -> RECEIPT_INVALID
      await expect(
        store.completeCard(
          {
            card_id: 'c_rcpt',
            agent_id: 'agent_r',
            session_id: 'sess_r',
            lease_token: claim.lease_token,
            receipt: validReceipt({ test_exit_code: 1 }),
          },
          agentActor('agent_r', 'sess_r'),
        ),
      ).rejects.toMatchObject({ code: 'RECEIPT_INVALID', statusCode: 422 });

      // Valid receipt -> persists Receipt, closes lease, emits verified + completed
      const completed = await store.completeCard(
        {
          card_id: 'c_rcpt',
          agent_id: 'agent_r',
          session_id: 'sess_r',
          lease_token: claim.lease_token,
          receipt: validReceipt(),
          summary: 'Implemented and verified',
        },
        agentActor('agent_r', 'sess_r'),
      );

      expect(completed.column).toBe('done');
      expect(completed.lease_status).toBe('completed');
      expect(completed.receipt.verification_mode).toBe('verified');
      expect(completed.receipt.verified_at).toBe('2026-12-14T01:05:00.000Z');

      const storedReceipt = await store.getReceipt(completed.receipt.id);
      expect(storedReceipt).toEqual(completed.receipt);

      const allEvents = await store.listEventsSince(0);
      expect(allEvents.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
      expect(allEvents.map((e) => e.event_type)).toEqual([
        EVENT_TYPES.CARD_CREATED,
        EVENT_TYPES.CARD_CLAIMED,
        EVENT_TYPES.RECEIPT_VERIFIED,
        EVENT_TYPES.CARD_COMPLETED,
      ]);

      const replayTail = await store.listEventsSince(2);
      expect(replayTail.map((e) => e.seq)).toEqual([3, 4]);
    } finally {
      await store.close();
    }
  });

  it('enforces DAG cycle rejection, dependency readiness, nextTask, and WIP limits', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.upsertDepartment(
        { id: 'core', name: 'Core', hue: '#2bb3a3', wip_limit: 1 },
        USER_ACTOR,
      );

      await store.createCard(
        { id: 'c_1', title: 'Base', column: 'ready', priority: 'P1', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_2',
          title: 'Dependent',
          column: 'ready',
          priority: 'P0',
          department: 'core',
          depends_on: ['c_1'],
        },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_3', title: 'Third', column: 'ready', priority: 'P2', department: 'core' },
        USER_ACTOR,
      );

      // Cycle detection: c_1 -> c_2 creates c_2 -> c_1 -> c_2
      await expect(
        store.addDependency({ card_id: 'c_1', depends_on_id: 'c_2' }, USER_ACTOR),
      ).rejects.toMatchObject({ code: 'DAG_CYCLE', statusCode: 422 });

      // Blocked card cannot be claimed until c_1 is done
      expect(await store.getBlockedBy('c_2')).toEqual(['c_1']);
      await expect(
        store.claimCard(
          { card_id: 'c_2', agent_id: 'agent_x', session_id: 'sess_x' },
          agentActor('agent_x'),
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED' });

      // nextTask excludes c_2 (blocked) and ranks c_1 before c_3
      const next = await store.nextTask({ agent_id: 'agent_x', department: 'core' });
      expect(next.candidates.map((c) => c.id)).toEqual(['c_1', 'c_3']);
      expect(next.wip_status.exceeded).toBe(false);

      // Claim c_1 -> department WIP=1 and agent WIP=1 now reached
      await store.claimCard(
        { card_id: 'c_1', agent_id: 'agent_x', session_id: 'sess_x' },
        agentActor('agent_x'),
      );

      // Same agent cannot claim c_3 -> WIP_LIMIT_EXCEEDED
      await expect(
        store.claimCard(
          { card_id: 'c_3', agent_id: 'agent_x', session_id: 'sess_x' },
          agentActor('agent_x'),
        ),
      ).rejects.toMatchObject({ code: 'WIP_LIMIT_EXCEEDED' });

      // Different agent in same department (wip_limit=1) also hits WIP_LIMIT_EXCEEDED
      await expect(
        store.claimCard(
          { card_id: 'c_3', agent_id: 'agent_y', session_id: 'sess_y' },
          agentActor('agent_y'),
        ),
      ).rejects.toMatchObject({ code: 'WIP_LIMIT_EXCEEDED' });
    } finally {
      await store.close();
    }
  });

  it('supports artifacts, heartbeat attachment, comments, review, release, decisions, releases, snapshot, and export hashes', async () => {
    const denialEvaluator: PolicyEvaluator = {
      async evaluate(ctx) {
        if (ctx.action === 'claim_task' && ctx.card.id === 'c_denied') {
          return {
            allowed: false,
            code: 'POLICY_DENIED',
            reason: 'Blocked by test policy',
            violated_decision_ids: ['dec_1'],
          };
        }
        return { allowed: true, violated_decision_ids: [] };
      },
    };

    const db = new DatabaseSync(':memory:');
    const store = new SqliteStore(db, { policy_evaluator: denialEvaluator });
    try {
      await store.createCard(
        { id: 'c_denied', title: 'Denied card', column: 'ready' },
        USER_ACTOR,
      );
      await expect(
        store.claimCard(
          { card_id: 'c_denied', agent_id: 'a1', session_id: 's1' },
          agentActor('a1', 's1'),
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED' });

      await store.createCard(
        { id: 'c_flow', title: 'Full lifecycle', column: 'ready', department: 'qa' },
        USER_ACTOR,
      );
      const claim = await store.claimCard(
        { card_id: 'c_flow', agent_id: 'a1', session_id: 's1' },
        agentActor('a1', 's1'),
      );

      const { artifact } = await store.createArtifact(
        {
          id: 'art_1',
          card_id: 'c_flow',
          agent_id: 'a1',
          kind: 'log',
          mime_type: 'text/plain',
          sha256: 'b'.repeat(64),
          byte_size: 128,
          storage_path: '.bureauhaus/artifacts/art_1.log',
          label: 'Test output',
        },
        agentActor('a1', 's1'),
      );

      const hb = await store.heartbeatLease(
        {
          card_id: 'c_flow',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          latest_artifact_id: artifact.id,
          progress_note: 'Running suite',
        },
        agentActor('a1', 's1'),
      );
      expect(hb.latest_artifact_id).toBe('art_1');

      const progress = await store.postProgress(
        {
          card_id: 'c_flow',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          summary: 'Halfway done',
          percent_complete: 50,
          artifact_ids: [artifact.id],
        },
        agentActor('a1', 's1'),
      );
      expect(progress.latest_artifact_id).toBe('art_1');

      const comment = await store.commentOnCard(
        { card_id: 'c_flow', body: 'Looks clean', kind: 'note' },
        agentActor('a1', 's1'),
      );
      expect(comment.card_id).toBe('c_flow');

      const review = await store.requestReview(
        {
          card_id: 'c_flow',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          pr_url: 'https://example.test/pr/42',
          receipt: validReceipt(),
        },
        agentActor('a1', 's1'),
      );
      expect(review.column).toBe('review');
      expect(review.receipt_id).toBeTruthy();

      const released = await store.releaseCard(
        {
          card_id: 'c_flow',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          target_column: 'ready',
          reason: 'Handing off',
        },
        agentActor('a1', 's1'),
      );
      expect(released.column).toBe('ready');
      expect(released.lease_status).toBe('released');

      // Decisions + conflict detection + getPolicy
      const d1 = await store.proposeDecision(
        {
          id: 'dec_1',
          title: 'Require tests',
          rationale: 'Always test',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'tests_before_done',
          rule_value: 'true',
        },
        agentActor('a1'),
      );
      expect(d1.decision.status).toBe('proposed');

      await store.updateDecision(
        {
          id: 'dec_1',
          expected_version: 1,
          status: 'active',
          approved_by: 'operator_1',
          approved_at: '2026-12-14T01:10:00.000Z',
        },
        USER_ACTOR,
      );

      const d2 = await store.proposeDecision(
        {
          id: 'dec_2',
          title: 'Skip tests',
          rationale: 'Conflicting proposal',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'tests_before_done',
          rule_value: 'false',
        },
        agentActor('a1'),
      );
      expect(d2.decision.status).toBe('conflict');
      expect(d2.conflicts_with?.id).toBe('dec_1');
      expect(d2.conflict_card_id).toBeTruthy();

      const policy = await store.getPolicy({ card_id: 'c_flow' });
      expect(policy.rules.map((r) => r.id)).toEqual(['dec_1']);
      expect(policy.source_hash).toMatch(/^[a-f0-9]{64}$/);

      // Releases
      const { release } = await store.createRelease(
        { id: 'rel_1', version: '0.1.0', bump: 'minor', theme: 'Core' },
        USER_ACTOR,
      );
      const updatedRel = await store.updateRelease(
        { id: release.id, status: 'shipped', tag_name: 'v0.1.0' },
        USER_ACTOR,
      );
      expect(updatedRel.release.status).toBe('shipped');
      expect(await store.listReleases('shipped')).toHaveLength(1);

      // Snapshot
      const snapshot = await store.getBoardSnapshot({ department: 'qa' });
      expect(snapshot.counts.ready).toBe(1);
      expect(snapshot.ready_count).toBe(1);

      // Export hashes
      await store.setExportHash({
        rel_path: 'cards/c_flow.md',
        sha256: 'c'.repeat(64),
        entity_type: 'card',
        entity_id: 'c_flow',
        updated_at: '2026-12-14T01:12:00.000Z',
      });
      expect((await store.getExportHash('cards/c_flow.md'))?.sha256).toBe('c'.repeat(64));
      expect(await store.listExportHashes()).toHaveLength(1);
      await store.deleteExportHash('cards/c_flow.md');
      expect(await store.listExportHashes()).toHaveLength(0);
    } finally {
      await store.close();
    }
  });
});
