import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { isBatesError } from './errors.js';
import { applyMigrations, MIGRATIONS } from './migrations.js';
import { signClientAttestation } from './receipt-attestation.js';
import { GitReceiptVerifier } from './receipt-verifier.js';
import {
  EVENT_TYPES,
  columnToKanvasState,
  computeDerivedBlocked,
  formatDisplayId,
  kanvasStateToColumn,
  normalizeCardColumn,
} from './schemas.js';
import { SqliteStore, computeDepartmentCapacities } from './sqlite-store.js';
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
          expect(isBatesError(failure.reason)).toBe(true);
          if (isBatesError(failure.reason)) {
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
      expect(allEvents.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(allEvents.map((e) => e.event_type)).toEqual([
        EVENT_TYPES.CARD_CREATED,
        EVENT_TYPES.CARD_CLAIMED,
        EVENT_TYPES.CARD_PROGRESS,
        EVENT_TYPES.RECEIPT_VERIFIED,
        EVENT_TYPES.CARD_COMPLETED,
      ]);

      const replayTail = await store.listEventsSince(2);
      expect(replayTail.map((e) => e.seq)).toEqual([3, 4, 5]);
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

  it('treats wip_limit=0 as unlimited across agents, defaults upsertDepartment to 0, and computes DepartmentCapacity counts', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const { department: coreDept } = await store.upsertDepartment(
        { id: 'core', name: 'Core', hue: '#2bb3a3' },
        USER_ACTOR,
      );
      expect(coreDept.wip_limit).toBe(0);

      await store.upsertDepartment(
        { id: 'qa', name: 'QA', hue: '#e0a63e', wip_limit: 1 },
        USER_ACTOR,
      );

      await store.createCard(
        { id: 'c_core_1', title: 'Core 1', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_core_2', title: 'Core 2', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_core_3', title: 'Core 3', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_qa_1', title: 'QA 1', column: 'ready', department: 'qa' },
        USER_ACTOR,
      );

      // Multiple distinct agents can concurrently claim cards in an unlimited (wip_limit=0) department
      await store.claimCard(
        { card_id: 'c_core_1', agent_id: 'agent_a', session_id: 'sess_a' },
        agentActor('agent_a'),
      );
      const nextForB = await store.nextTask({ agent_id: 'agent_b', department: 'core' });
      expect(nextForB.wip_status.exceeded).toBe(false);

      await store.claimCard(
        { card_id: 'c_core_2', agent_id: 'agent_b', session_id: 'sess_b' },
        agentActor('agent_b'),
      );
      await store.claimCard(
        { card_id: 'c_core_3', agent_id: 'agent_c', session_id: 'sess_c' },
        agentActor('agent_c'),
      );

      // Also verify an in_progress card without a lease is counted once and active+in_progress isn't double-counted
      await store.claimCard(
        { card_id: 'c_qa_1', agent_id: 'agent_qa', session_id: 'sess_qa' },
        agentActor('agent_qa'),
      );

      const capacities = await store.listDepartmentCapacities();
      expect(capacities).toEqual([
        expect.objectContaining({
          id: 'core',
          wip_limit: 0,
          active_count: 3,
          at_capacity: false,
        }),
        expect.objectContaining({
          id: 'qa',
          wip_limit: 1,
          active_count: 1,
          at_capacity: true,
        }),
      ]);

      expect(await computeDepartmentCapacities(store)).toEqual(capacities);

      const nextQa = await store.nextTask({ agent_id: 'agent_qa_2', department: 'qa' });
      expect(nextQa.wip_status.exceeded).toBe(true);

      // Releasing c_core_1 drops core active_count to 2
      const lease1 = await store.getActiveLease('c_core_1');
      expect(lease1).not.toBeNull();
      await store.releaseCard(
        {
          card_id: 'c_core_1',
          agent_id: 'agent_a',
          session_id: 'sess_a',
          lease_token: lease1!.lease_token,
        },
        agentActor('agent_a'),
      );
      const afterRelease = await store.listDepartmentCapacities();
      expect(afterRelease.find((d) => d.id === 'core')).toMatchObject({
        wip_limit: 0,
        active_count: 2,
        at_capacity: false,
      });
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

      const blockedConflictCard = await store.getCardOrThrow(d2.conflict_card_id!);
      expect(blockedConflictCard.column).toBe('blocked');

      await store.updateDecision(
        {
          id: 'dec_2',
          expected_version: d2.decision.version,
          status: 'proposed',
          conflicts_with_id: null,
        },
        USER_ACTOR,
      );
      const resolvedConflictCard = await store.getCardOrThrow(d2.conflict_card_id!);
      expect(resolvedConflictCard.column).toBe('done');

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

  it('10. upgrades an existing 001_init DB cleanly with 002_two_way_inbox', async () => {
    const dbPath = createTempDbPath('upgrade-002.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
      `);
      const m001 = MIGRATIONS.find((m) => m.id === '001_init');
      expect(m001).toBeDefined();
      db.exec(m001!.sql);
      db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        '001_init',
        '2026-12-14T00:00:00.000Z',
      );
      db.prepare(
        `INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
         VALUES ('c_legacy', 'Legacy card', 'ready', 'a0', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z')`,
      ).run();
    } finally {
      db.close();
    }

    const store = new SqliteStore(dbPath);
    try {
      const applied = store.db
        .prepare('SELECT id FROM schema_migrations ORDER BY id ASC')
        .all() as Array<{ id: string }>;
      expect(applied.map((r) => r.id)).toEqual([
        '001_init',
        '002_two_way_inbox',
        '003_agent_role_harness',
        '004_timing_summary_gate',
        '005_receipt_verification_tiers',
        '006_bates_kanvas_workflow',
      ]);

      const card = await store.getCard('c_legacy');
      expect(card?.title).toBe('Legacy card');

      const claim = await store.claimCard(
        { card_id: 'c_legacy', agent_id: 'core-engineer', session_id: 'sess_legacy' },
        agentActor('core-engineer', 'sess_legacy'),
      );
      expect(claim.column).toBe('in_progress');
    } finally {
      await store.close();
    }
  });

  it('11. two-way inbox: human edits, unread comments, ack fencing, sendBackWithFeedback, and nextTask boost', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.createCard(
        {
          id: 'c_normal',
          title: 'Normal P0 card',
          description: 'Regular work',
          column: 'ready',
          priority: 'P0',
          department: 'core',
        },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_feedback',
          title: 'Feedback target',
          description: 'Original spec',
          column: 'ready',
          priority: 'P2',
          department: 'core',
        },
        USER_ACTOR,
      );

      // Claim c_feedback -> version becomes 2
      const claim1 = await store.claimCard(
        { card_id: 'c_feedback', agent_id: 'core-engineer', session_id: 'sess_1' },
        agentActor('core-engineer', 'sess_1'),
      );
      expect(claim1.version).toBe(2);

      // Baseline heartbeat has no human edits or comments
      const hb0 = await store.heartbeatLease(
        {
          card_id: 'c_feedback',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
        },
        agentActor('core-engineer', 'sess_1'),
      );
      expect(hb0.inbox?.card_edited_since_claim).toBe(false);
      expect(hb0.inbox?.unread_human_comments).toEqual([]);

      // Human edits title/description and leaves a comment while lease is active
      const updated = await store.updateCard(
        {
          id: 'c_feedback',
          expected_version: 2,
          title: 'Feedback target (revised)',
          description: 'Updated acceptance criteria',
        },
        USER_ACTOR,
      );
      expect(updated.card.version).toBe(3);

      const humanComment = await store.commentOnCard(
        {
          card_id: 'c_feedback',
          body: 'Please also handle empty input',
          kind: 'review_note',
        },
        USER_ACTOR,
      );

      // Agent heartbeat sees card edit and unread human comment
      const hb1 = await store.heartbeatLease(
        {
          card_id: 'c_feedback',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
        },
        agentActor('core-engineer', 'sess_1'),
      );
      expect(hb1.inbox).toMatchObject({
        card_version: 3,
        card_edited_since_claim: true,
        updated_title: 'Feedback target (revised)',
        updated_description: 'Updated acceptance criteria',
      });
      expect(hb1.inbox?.unread_human_comments).toHaveLength(1);
      expect(hb1.inbox?.unread_human_comments[0]?.body).toBe('Please also handle empty input');
      expect(hb1.inbox?.latest_feedback_seq).toBe(humanComment.event_seq);

      // Snapshot surfaces in_progress card with unread human comments
      const snapWhileActive = await store.getBoardSnapshot({ department: 'core' });
      expect(snapWhileActive.pending_feedback_cards?.map((c) => c.card_id)).toEqual([
        'c_feedback',
      ]);

      // requestReview without ack fails with CARD_UPDATED_ACK_REQUIRED
      await expect(
        store.requestReview(
          {
            card_id: 'c_feedback',
            agent_id: 'core-engineer',
            session_id: 'sess_1',
            lease_token: claim1.lease_token,
          },
          agentActor('core-engineer', 'sess_1'),
        ),
      ).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
        statusCode: 412,
        details: {
          reason: 'CARD_UPDATED_ACK_REQUIRED',
          card_id: 'c_feedback',
          card_version: 3,
        },
      });

      // postProgress with ack_card_version & last_seen_seq clears unread inbox
      const prog = await store.postProgress(
        {
          card_id: 'c_feedback',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
          summary: 'Incorporated revised criteria',
          ack_card_version: 3,
          last_seen_seq: humanComment.event_seq,
        },
        agentActor('core-engineer', 'sess_1'),
      );
      expect(prog.inbox?.card_edited_since_claim).toBe(false);
      expect(prog.inbox?.unread_human_comments).toEqual([]);

      // requestReview now succeeds
      const rev = await store.requestReview(
        {
          card_id: 'c_feedback',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          lease_token: claim1.lease_token,
        },
        agentActor('core-engineer', 'sess_1'),
      );
      expect(rev.column).toBe('review');

      // sendBackWithFeedback moves card from review -> ready, releases lease, sets needs_agent_sync
      const sentBack = await store.sendBackWithFeedback(
        {
          card_id: 'c_feedback',
          body: 'Missing edge-case test',
        },
        USER_ACTOR,
      );
      expect(sentBack.card.column).toBe('ready');
      expect(sentBack.comment.kind).toBe('review_note');
      expect(sentBack.comment.body).toBe('Missing edge-case test');
      expect(await store.getActiveLease('c_feedback')).toBeNull();

      // listCardComments returns both human comments
      const allComments = await store.listCardComments('c_feedback');
      expect(allComments.map((c) => c.body)).toEqual([
        'Please also handle empty input',
        'Missing edge-case test',
      ]);

      // nextTask boosts P2 c_feedback ahead of P0 c_normal and populates pending_feedback_cards
      const next = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(next.candidates.map((c) => c.id)).toEqual(['c_feedback', 'c_normal']);
      expect(next.pending_feedback_cards).toHaveLength(1);
      expect(next.pending_feedback_cards?.[0]).toMatchObject({
        card_id: 'c_feedback',
        column: 'ready',
        needs_agent_sync: true,
        unread_comment_count: 2,
        last_human_comment: 'Missing edge-case test',
      });

      // Re-claiming clears needs_agent_sync; completeCard works without extra ack
      const claim2 = await store.claimCard(
        { card_id: 'c_feedback', agent_id: 'core-engineer', session_id: 'sess_2' },
        agentActor('core-engineer', 'sess_2'),
      );
      const nextAfterClaim = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(nextAfterClaim.pending_feedback_cards).toBeUndefined();

      const done = await store.completeCard(
        {
          card_id: 'c_feedback',
          agent_id: 'core-engineer',
          session_id: 'sess_2',
          lease_token: claim2.lease_token,
          receipt: validReceipt(),
        },
        agentActor('core-engineer', 'sess_2'),
      );
      expect(done.column).toBe('done');
    } finally {
      await store.close();
    }
  });

  it('tracks dynamic role inference, harness preservation, status transitions, and snapshot active_agents', async () => {
    const store = new SqliteStore(':memory:');
    try {
      // PM inferred from agent_id on createCard -> working, role='pm', harness persisted
      await store.createCard(
        {
          id: 'c_dyn_1',
          title: 'Dynamic agent test card 1',
          column: 'ready',
          department: 'core',
        },
        {
          actor_type: 'agent',
          actor_id: 'pm-lead',
          session_id: 'sess_pm',
          harness: 'claude',
        },
      );

      const pmAgent = await store.getAgent('pm-lead');
      expect(pmAgent).toMatchObject({
        id: 'pm-lead',
        status: 'working',
        role: 'pm',
        harness: 'claude',
        current_card_id: null,
      });

      // Subsequent call omitting role and harness preserves non-null role & harness
      await store.createCard(
        {
          id: 'c_dyn_2',
          title: 'Dynamic agent test card 2',
          column: 'ready',
          department: 'core',
        },
        {
          actor_type: 'agent',
          actor_id: 'pm-lead',
          session_id: 'sess_pm_2',
        },
      );
      const pmAfter = await store.getAgent('pm-lead');
      expect(pmAfter?.role).toBe('pm');
      expect(pmAfter?.harness).toBe('claude');
      expect(pmAfter?.status).toBe('working');

      // Subagent inferred when omitted, harness preserved across heartbeat/release/complete
      const claim1 = await store.claimCard(
        { card_id: 'c_dyn_1', agent_id: 'core-engineer', session_id: 'sess_sub_1' },
        {
          actor_type: 'agent',
          actor_id: 'core-engineer',
          session_id: 'sess_sub_1',
          harness: 'codex',
        },
      );
      expect(await store.getAgent('core-engineer')).toMatchObject({
        status: 'working',
        role: 'subagent',
        harness: 'codex',
        current_card_id: 'c_dyn_1',
      });

      // Snapshot returns both PM and subagent with role and harness
      const snapWhileWorking = await store.getBoardSnapshot({ department: 'core' });
      expect(snapWhileWorking.active_agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'pm-lead',
            role: 'pm',
            harness: 'claude',
            status: 'working',
          }),
          expect.objectContaining({
            id: 'core-engineer',
            role: 'subagent',
            harness: 'codex',
            status: 'working',
            current_card_id: 'c_dyn_1',
          }),
        ]),
      );

      // Releasing to 'blocked' sets agent status = 'blocked' and preserves harness
      await store.releaseCard(
        {
          card_id: 'c_dyn_1',
          agent_id: 'core-engineer',
          session_id: 'sess_sub_1',
          lease_token: claim1.lease_token,
          target_column: 'blocked',
          reason: 'Blocked on upstream schema',
        },
        {
          actor_type: 'agent',
          actor_id: 'core-engineer',
          session_id: 'sess_sub_1',
        },
      );
      expect(await store.getAgent('core-engineer')).toMatchObject({
        status: 'blocked',
        role: 'subagent',
        harness: 'codex',
        current_card_id: null,
      });

      // Claiming c_dyn_2 and completing sets status = 'idle' and allows explicit role override
      const claim2 = await store.claimCard(
        { card_id: 'c_dyn_2', agent_id: 'coordinator-v2', session_id: 'sess_c2' },
        {
          actor_type: 'agent',
          actor_id: 'coordinator-v2',
          session_id: 'sess_c2',
          harness: 'gemini',
        },
      );
      expect(await store.getAgent('coordinator-v2')).toMatchObject({
        role: 'pm',
        harness: 'gemini',
        status: 'working',
      });

      await store.completeCard(
        {
          card_id: 'c_dyn_2',
          agent_id: 'coordinator-v2',
          session_id: 'sess_c2',
          lease_token: claim2.lease_token,
          receipt: validReceipt(),
        },
        {
          actor_type: 'agent',
          actor_id: 'coordinator-v2',
          session_id: 'sess_c2',
        },
      );
      expect(await store.getAgent('coordinator-v2')).toMatchObject({
        role: 'pm',
        harness: 'gemini',
        status: 'idle',
        current_card_id: null,
      });
    } finally {
      await store.close();
    }
  });

  it('12. tracks work segments, work_state transitions, completion_summary, and getWorkMetrics', async () => {
    let nowMs = Date.parse('2026-12-14T10:00:00.000Z');
    const advanceSec = (sec: number): void => {
      nowMs += sec * 1000;
    };
    const store = new SqliteStore(':memory:', { now: () => new Date(nowMs) });
    try {
      const created = await store.createCard(
        { id: 'c_time_1', title: 'Timed task', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      expect(created.card.started_at).toBeNull();
      expect(created.card.completed_at).toBeNull();
      expect(created.card.elapsed_ms).toBeNull();
      expect(created.card.active_work_ms).toBe(0);
      expect(created.card.waiting_ms).toBe(0);
      expect(created.card.completion_summary).toBe('');

      // Claim at t=0 -> starts working segment
      const claim1 = await store.claimCard(
        { card_id: 'c_time_1', agent_id: 'a1', session_id: 's1' },
        agentActor('a1', 's1'),
      );
      const t0Iso = new Date(nowMs).toISOString();

      // +10s working -> switch to waiting_for_input
      advanceSec(10);
      await store.heartbeatLease(
        {
          card_id: 'c_time_1',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim1.lease_token,
          work_state: 'waiting_for_input',
          progress_note: 'Awaiting operator spec',
        },
        agentActor('a1', 's1'),
      );

      // +5s waiting_input -> resume working via postProgress without explicit work_state
      advanceSec(5);
      await store.postProgress(
        {
          card_id: 'c_time_1',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim1.lease_token,
          summary: 'Got answer, continuing',
        },
        agentActor('a1', 's1'),
      );

      // +20s working -> requestReview with summary -> persists completion_summary, opens review segment
      advanceSec(20);
      await store.requestReview(
        {
          card_id: 'c_time_1',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim1.lease_token,
          summary: 'Implemented core timing feature',
        },
        agentActor('a1', 's1'),
      );
      const afterReview = await store.getCardOrThrow('c_time_1');
      expect(afterReview.completion_summary).toBe('Implemented core timing feature');

      // +15s review -> sendBackWithFeedback closes review segment
      advanceSec(15);
      await store.sendBackWithFeedback(
        { card_id: 'c_time_1', body: 'Add edge-case guard' },
        USER_ACTOR,
      );

      // +30s idle in ready -> re-claim
      advanceSec(30);
      const claim2 = await store.claimCard(
        { card_id: 'c_time_1', agent_id: 'a1', session_id: 's2' },
        agentActor('a1', 's2'),
      );

      // +10s working -> release to blocked
      advanceSec(10);
      await store.releaseCard(
        {
          card_id: 'c_time_1',
          agent_id: 'a1',
          session_id: 's2',
          lease_token: claim2.lease_token,
          target_column: 'blocked',
          reason: 'Waiting on dependency',
        },
        agentActor('a1', 's2'),
      );

      // +12s blocked -> move back to ready
      advanceSec(12);
      const cur = await store.getCardOrThrow('c_time_1');
      await store.updateCard(
        { id: 'c_time_1', expected_version: cur.version, column: 'ready' },
        USER_ACTOR,
      );

      // Re-claim -> +8s working -> completeCard omitting summary (must preserve existing completion_summary)
      const claim3 = await store.claimCard(
        { card_id: 'c_time_1', agent_id: 'a1', session_id: 's3' },
        agentActor('a1', 's3'),
      );
      advanceSec(8);
      await store.completeCard(
        {
          card_id: 'c_time_1',
          agent_id: 'a1',
          session_id: 's3',
          lease_token: claim3.lease_token,
          receipt: validReceipt(),
        },
        agentActor('a1', 's3'),
      );
      const completedAtIso = new Date(nowMs).toISOString();

      const finalCard = await store.getCardOrThrow('c_time_1');
      expect(finalCard.started_at).toBe(t0Iso);
      expect(finalCard.completed_at).toBe(completedAtIso);
      expect(finalCard.completion_summary).toBe('Implemented core timing feature');
      expect(finalCard.elapsed_ms).toBe(110_000);
      expect(finalCard.active_work_ms).toBe(48_000);
      expect(finalCard.waiting_ms).toBe(32_000);

      // Second card: completeCard explicitly sets summary + test getWorkMetrics aggregation
      await store.createCard(
        { id: 'c_time_2', title: 'Second timed task', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      const c2Claim = await store.claimCard(
        { card_id: 'c_time_2', agent_id: 'a2', session_id: 's4' },
        agentActor('a2', 's4'),
      );
      advanceSec(4);
      await store.completeCard(
        {
          card_id: 'c_time_2',
          agent_id: 'a2',
          session_id: 's4',
          lease_token: c2Claim.lease_token,
          summary: 'Direct completion summary',
          receipt: validReceipt(),
        },
        agentActor('a2', 's4'),
      );
      const card2 = await store.getCardOrThrow('c_time_2');
      expect(card2.completion_summary).toBe('Direct completion summary');

      const metricsC1 = await store.getWorkMetrics({ card_id: 'c_time_1' });
      expect(metricsC1.cards).toHaveLength(1);
      expect(metricsC1.cards[0]).toMatchObject({
        card_id: 'c_time_1',
        elapsed_ms: 110_000,
        active_work_ms: 48_000,
        waiting_ms: 32_000,
        waiting_input_ms: 5_000,
        review_ms: 15_000,
        blocked_ms: 12_000,
      });

      const deptMetrics = await store.getWorkMetrics({ department: 'core' });
      expect(deptMetrics.totals).toEqual({
        card_count: 2,
        completed_count: 2,
        elapsed_ms: 114_000,
        active_work_ms: 52_000,
        waiting_ms: 32_000,
        avg_elapsed_ms: 57_000,
        avg_active_work_ms: 26_000,
      });

      const agent2Metrics = await store.getWorkMetrics({ agent_id: 'a2' });
      expect(agent2Metrics.cards.map((c) => c.card_id)).toEqual(['c_time_2']);
      expect(agent2Metrics.totals.active_work_ms).toBe(4_000);
    } finally {
      await store.close();
    }
  });

  it('13. enforces pending-decision claim gate and surfaces pending_decisions on snapshot & nextTask', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.createCard(
        {
          id: 'c_gate_core',
          title: 'Core gated card',
          column: 'ready',
          department: 'core',
          repo: 'bureauhaus',
        },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_gate_web',
          title: 'Web gated card',
          column: 'ready',
          department: 'web',
          repo: 'other-repo',
        },
        USER_ACTOR,
      );

      // Propose a department-scoped decision for 'web' and a repo-scoped decision for 'other-repo'
      const webDec = await store.proposeDecision(
        {
          id: 'dec_web',
          title: 'Web theme decision',
          rationale: 'Lock palette',
          scope: 'department',
          scope_target: 'web',
          rule_kind: 'require',
          rule_key: 'theme',
          rule_value: 'dark',
        },
        agentActor('pm-lead'),
      );

      // Core card should NOT be blocked by web-scoped decision
      const nextCoreBefore = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(nextCoreBefore.pending_decisions).toBeUndefined();

      const snapAll = await store.getBoardSnapshot();
      expect(snapAll.pending_decisions?.map((d) => d.id)).toEqual(['dec_web']);

      // Propose a global decision -> now blocks claiming c_gate_core
      const globalDec = await store.proposeDecision(
        {
          id: 'dec_global',
          title: 'Require gate approval',
          rationale: 'Safety first',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'gate',
          rule_value: 'strict',
        },
        agentActor('pm-lead'),
      );

      const snapCore = await store.getBoardSnapshot({ department: 'core' });
      expect(snapCore.pending_decisions?.map((d) => d.id)).toEqual(['dec_global']);

      const nextCore = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(nextCore.pending_decisions?.map((d) => d.id)).toEqual(['dec_global']);

      await expect(
        store.claimCard(
          { card_id: 'c_gate_core', agent_id: 'core-engineer', session_id: 's1' },
          agentActor('core-engineer', 's1'),
        ),
      ).rejects.toMatchObject({
        code: 'DECISION_APPROVAL_REQUIRED',
        statusCode: 412,
        details: {
          card_id: 'c_gate_core',
          pending_decision_ids: ['dec_global'],
        },
      });

      // Approving dec_global unblocks claiming c_gate_core (dec_web remains proposed for web)
      await store.updateDecision(
        {
          id: globalDec.decision.id,
          expected_version: globalDec.decision.version,
          status: 'active',
          approved_by: 'operator',
          approved_at: '2026-12-14T11:00:00.000Z',
        },
        USER_ACTOR,
      );

      const coreClaim = await store.claimCard(
        { card_id: 'c_gate_core', agent_id: 'core-engineer', session_id: 's1' },
        agentActor('core-engineer', 's1'),
      );
      expect(coreClaim.column).toBe('in_progress');

      // c_gate_web is still blocked by dec_web (status=proposed)
      await expect(
        store.claimCard(
          { card_id: 'c_gate_web', agent_id: 'ui-engineer', session_id: 's2' },
          agentActor('ui-engineer', 's2'),
        ),
      ).rejects.toMatchObject({
        code: 'DECISION_APPROVAL_REQUIRED',
        statusCode: 412,
        details: {
          pending_decision_ids: [webDec.decision.id],
        },
      });

      // Disabling enforce_decision_gate in board_meta allows claiming despite pending decision
      await store.upsertBoardMeta(
        {
          name: 'Bureauhaus',
          config_json: JSON.stringify({ enforce_decision_gate: false }),
        },
        USER_ACTOR,
      );
      const webClaim = await store.claimCard(
        { card_id: 'c_gate_web', agent_id: 'ui-engineer', session_id: 's2' },
        agentActor('ui-engineer', 's2'),
      );
      expect(webClaim.column).toBe('in_progress');
    } finally {
      await store.close();
    }
  });

  it('enforces board_meta.config_json receipt_policy on completeCard and requestReview with POLICY_VIOLATION', async () => {
    const secret = 'store-attestation-secret';
    const fixedNow = new Date('2026-12-15T12:00:00.000Z');
    const verifier = new GitReceiptVerifier({
      now: () => fixedNow,
      attestationSecret: secret,
    });
    const store = new SqliteStore(':memory:', {
      receipt_verifier: verifier,
      now: () => fixedNow,
    });

    try {
      await store.createCard(
        { id: 'c_pol_1', title: 'Policy card 1', column: 'ready' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_pol_2', title: 'Policy card 2', column: 'ready' },
        USER_ACTOR,
      );

      // Without receipt_policy in board_meta, agent_asserted succeeds (backwards compatible)
      const claim1 = await store.claimCard(
        { card_id: 'c_pol_1', agent_id: 'a1', session_id: 's1' },
        agentActor('a1', 's1'),
      );
      const completedDefault = await store.completeCard(
        {
          card_id: 'c_pol_1',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim1.lease_token,
          receipt: validReceipt(),
        },
        agentActor('a1', 's1'),
      );
      expect(completedDefault.receipt.verification_mode).toBe('agent_asserted');

      // Configure strict receipt_policy allowing only verified and client_attested
      await store.upsertBoardMeta(
        {
          name: 'Bureauhaus',
          config_json: JSON.stringify({
            receipt_policy: {
              allowed_modes: ['verified', 'client_attested'],
              require_verified_for_release: true,
            },
          }),
        },
        USER_ACTOR,
      );

      const claim2 = await store.claimCard(
        { card_id: 'c_pol_2', agent_id: 'a2', session_id: 's2' },
        agentActor('a2', 's2'),
      );

      // agent_asserted is rejected on requestReview BEFORE storing receipt or moving card
      await expect(
        store.requestReview(
          {
            card_id: 'c_pol_2',
            agent_id: 'a2',
            session_id: 's2',
            lease_token: claim2.lease_token,
            receipt: validReceipt(),
          },
          agentActor('a2', 's2'),
        ),
      ).rejects.toMatchObject({
        code: 'POLICY_VIOLATION',
        statusCode: 403,
        message: expect.stringMatching(/agent_asserted.*verified, client_attested/),
      });

      expect((await store.getCardOrThrow('c_pol_2')).column).toBe('in_progress');
      expect(await store.listReceipts('c_pol_2')).toEqual([]);

      // agent_asserted is rejected on completeCard BEFORE storing receipt or moving card
      await expect(
        store.completeCard(
          {
            card_id: 'c_pol_2',
            agent_id: 'a2',
            session_id: 's2',
            lease_token: claim2.lease_token,
            receipt: validReceipt(),
          },
          agentActor('a2', 's2'),
        ),
      ).rejects.toMatchObject({
        code: 'POLICY_VIOLATION',
        statusCode: 403,
        message: expect.stringMatching(/agent_asserted.*verified, client_attested/),
      });

      expect((await store.getCardOrThrow('c_pol_2')).column).toBe('in_progress');
      expect(await store.listReceipts('c_pol_2')).toEqual([]);

      // client_attested receipt is accepted on completeCard and emits RECEIPT_VERIFIED
      const baseReceipt = validReceipt();
      const attestation = signClientAttestation(
        {
          mode: 'client_attested',
          branch: baseReceipt.branch,
          commit_shas: baseReceipt.commit_shas,
          diffstat: baseReceipt.diffstat ?? '',
          verified_at: fixedNow.toISOString(),
          nonce: 'store-nonce-1',
          signer_id: 'remote-dev-box',
        },
        secret,
      );

      const completedAttested = await store.completeCard(
        {
          card_id: 'c_pol_2',
          agent_id: 'a2',
          session_id: 's2',
          lease_token: claim2.lease_token,
          receipt: {
            ...baseReceipt,
            attestation,
          },
        },
        agentActor('a2', 's2'),
      );

      expect(completedAttested.column).toBe('done');
      expect(completedAttested.receipt.verification_mode).toBe('client_attested');
      const events = await store.listEvents({
        entity_type: 'receipt',
        entity_id: completedAttested.receipt.id,
      });
      expect(events.map((e) => e.event_type)).toContain(EVENT_TYPES.RECEIPT_VERIFIED);
    } finally {
      await store.close();
    }
  });

  it('passes board_meta.config_json.remote_git through SqliteStore to GitReceiptVerifier for verified_remote receipts', async () => {
    const fixedNow = new Date('2026-12-15T16:45:00.000Z');
    const commitSha = '1234567890abcdef1234567890abcdef12345678';
    const token = 'ghp_store_remote_secret_abc';
    const fetchMock: typeof fetch = async (url, init) => {
      expect(String(url)).toBe(
        `https://api.github.com/repos/acme/widgets/commits/${commitSha}`,
      );
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        `Bearer ${token}`,
      );
      return new Response(
        JSON.stringify({
          sha: commitSha,
          stats: { total: 3, additions: 3, deletions: 0 },
          files: [{ filename: 'src/widget.ts' }],
        }),
        { status: 200 },
      );
    };

    const verifier = new GitReceiptVerifier({
      now: () => fixedNow,
      remoteGit: {
        fetchFn: fetchMock,
      },
    });
    const store = new SqliteStore(':memory:', {
      receipt_verifier: verifier,
      now: () => fixedNow,
    });

    try {
      await store.upsertBoardMeta(
        {
          name: 'Remote Board',
          config_json: JSON.stringify({
            receipt_policy: {
              allowed_modes: ['verified', 'verified_remote'],
            },
            remote_git: {
              github_repo: 'acme/widgets',
              github_token: token,
            },
          }),
        },
        USER_ACTOR,
      );

      await store.createCard(
        { id: 'c_remote_1', title: 'Remote git card', column: 'ready' },
        USER_ACTOR,
      );
      const claim = await store.claimCard(
        { card_id: 'c_remote_1', agent_id: 'a1', session_id: 's1' },
        agentActor('a1', 's1'),
      );

      const completed = await store.completeCard(
        {
          card_id: 'c_remote_1',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          receipt: {
            branch: 'feat/widget',
            commit_shas: [commitSha],
            test_command: 'npm run test:run',
            test_exit_code: 0,
          },
        },
        agentActor('a1', 's1'),
      );

      expect(completed.column).toBe('done');
      expect(completed.receipt.verification_mode).toBe('verified_remote');
      expect(completed.receipt.diffstat).toBe('1 file changed, 3 insertions(+)');
      expect(JSON.stringify(completed.receipt)).not.toContain(token);
    } finally {
      await store.close();
    }
  });

  it('enforces per-card approval for completion and manual moves without trusting metadata', async () => {
    const store = new SqliteStore(':memory:');
    const agent = agentActor('worker');
    const task = { card_id: 'approval', agent_id: 'worker', session_id: 'sess_worker' };
    try {
      const { card } = await store.createCard(
        { id: task.card_id, title: 'Ship', column: 'ready', requires_approval: true },
        USER_ACTOR,
      );
      expect(card.requires_approval).toBe(true);
      expect((await store.nextTask({ agent_id: 'worker' })).candidates[0]?.requires_approval).toBe(true);
      expect((await store.getBoardSnapshot({})).cards[0]?.requires_approval).toBe(true);
      const claim = await store.claimCard(task, agent);
      expect(claim.requires_approval).toBe(true);
      const submission = { ...task, lease_token: claim.lease_token, receipt: validReceipt() };
      await expect(store.completeCard(submission, agent)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      const patch = { id: card.id, expected_version: claim.version };
      await expect(store.updateCard({ ...patch, column: 'done' }, USER_ACTOR))
        .rejects.toMatchObject({ code: 'POLICY_DENIED' });
      await expect(store.updateCard({ ...patch, requires_approval: false }, agent))
        .rejects.toMatchObject({ code: 'POLICY_DENIED' });
      const review = await store.requestReview({ ...task, lease_token: claim.lease_token }, agent);
      await expect(store.reviewCard({ card_id: card.id, decision: 'approve' }, agent))
        .rejects.toMatchObject({ code: 'POLICY_DENIED' });
      const edited = await store.updateCard({
        id: card.id, expected_version: review.version,
        metadata_json: JSON.stringify({
          requires_approval: false,
          review_decision: { verdict: 'approved', reviewer_id: 'forged', note: null,
            decided_at: '2026-01-01T00:00:00.000Z', event_seq: 42 },
        }),
      }, agent);
      expect(edited.card.requires_approval).toBe(true);
      await expect(store.completeCard(submission, agent)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      const approved = await store.reviewCard({ card_id: card.id, decision: 'approve' }, USER_ACTOR);
      const result = await store.completeCard({
        ...submission, ack_card_version: approved.card.version, last_seen_seq: approved.event_seq,
      }, agent);
      expect(result.column).toBe('done');
    } finally {
      await store.close();
    }
  });

  it('invalidates approvals after material edits and never resurrects an expired lease', async () => {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const store = new SqliteStore(':memory:', { now: () => new Date(now) });
    const agent = agentActor('worker');
    const task = { card_id: 'gate', agent_id: 'worker', session_id: 'sess_worker' };
    try {
      await store.createCard(
        { id: task.card_id, title: 'Ship', column: 'ready', requires_approval: true },
        USER_ACTOR,
      );
      const claim = await store.claimCard({ ...task, lease_ttl_seconds: 30 }, agent);
      await store.requestReview({ ...task, lease_token: claim.lease_token }, agent);
      now += 29_000;
      const approve = { card_id: task.card_id, decision: 'approve' } as const;
      const approved = await store.reviewCard(approve, USER_ACTOR);
      now += 2_000;
      const lease = await store.getActiveLease(task.card_id);
      expect(Date.parse(lease?.lease_expires_at ?? '')).toBeGreaterThan(now);
      const edited = await store.updateCard({
        id: task.card_id, expected_version: approved.card.version, description: 'New acceptance criteria',
      }, USER_ACTOR);
      expect(JSON.parse(edited.card.metadata_json)).not.toHaveProperty('review_decision');
      await expect(store.completeCard({
        ...task, lease_token: claim.lease_token, receipt: validReceipt(),
        ack_card_version: edited.card.version, last_seen_seq: edited.event.seq,
      }, agent)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      now += 301_000;
      await expect(store.reviewCard(approve, USER_ACTOR)).rejects.toMatchObject({ code: 'LEASE_EXPIRED' });
    } finally {
      await store.close();
    }
  });

  it('19. reviewCard approve/deny verdicts: lease preservation, inbox review_decision, pending_feedback_cards, ack clearing, and error guards', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.createCard(
        {
          id: 'c_other_p0',
          title: 'Normal P0 card',
          description: 'Regular work',
          column: 'ready',
          priority: 'P0',
          department: 'core',
        },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_rev_approve',
          title: 'Approve target',
          description: 'Verify approve flow',
          column: 'ready',
          priority: 'P1',
          department: 'core',
        },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_rev_deny',
          title: 'Deny target',
          description: 'Verify deny flow',
          column: 'ready',
          priority: 'P2',
          department: 'core',
        },
        USER_ACTOR,
      );

      // Non-review card rejects with POLICY_DENIED
      await expect(
        store.reviewCard({ card_id: 'c_rev_approve', decision: 'approve' }, USER_ACTOR),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED' });

      // Claim & move c_rev_approve to review
      const claimApprove = await store.claimCard(
        { card_id: 'c_rev_approve', agent_id: 'core-engineer', session_id: 'sess_a' },
        agentActor('core-engineer', 'sess_a'),
      );
      const reqApprove = await store.requestReview(
        {
          card_id: 'c_rev_approve',
          agent_id: 'core-engineer',
          session_id: 'sess_a',
          lease_token: claimApprove.lease_token,
          summary: 'Ready for review',
        },
        agentActor('core-engineer', 'sess_a'),
      );
      expect(reqApprove.column).toBe('review');

      // Stale expected_version rejects with VERSION_CONFLICT
      await expect(
        store.reviewCard(
          {
            card_id: 'c_rev_approve',
            decision: 'approve',
            expected_version: reqApprove.version - 1,
          },
          USER_ACTOR,
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', statusCode: 412 });

      // Approve keeps card in review + preserves active lease
      const approved = await store.reviewCard(
        {
          card_id: 'c_rev_approve',
          decision: 'approve',
          note: 'LGTM, finalize with receipt',
          expected_version: reqApprove.version,
        },
        USER_ACTOR,
      );
      expect(approved.verdict).toBe('approved');
      expect(approved.card.column).toBe('review');
      expect(approved.comment.kind).toBe('review_note');
      expect(approved.comment.body).toBe('[APPROVED] LGTM, finalize with receipt');
      expect(await store.getActiveLease('c_rev_approve')).not.toBeNull();

      // board_snapshot & next_task surface review_verdict: 'approved'
      const snapApproved = await store.getBoardSnapshot({ department: 'core' });
      expect(snapApproved.cards.find((c) => c.id === 'c_rev_approve')?.review_verdict).toBe(
        'approved',
      );
      expect(snapApproved.pending_feedback_cards).toContainEqual(
        expect.objectContaining({
          card_id: 'c_rev_approve',
          column: 'review',
          needs_agent_sync: true,
          review_verdict: 'approved',
        }),
      );
      const nextApproved = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(nextApproved.pending_feedback_cards).toContainEqual(
        expect.objectContaining({
          card_id: 'c_rev_approve',
          review_verdict: 'approved',
        }),
      );

      // Heartbeat surfaces inbox.review_decision
      const hbApproved = await store.heartbeatLease(
        {
          card_id: 'c_rev_approve',
          agent_id: 'core-engineer',
          session_id: 'sess_a',
          lease_token: claimApprove.lease_token,
        },
        agentActor('core-engineer', 'sess_a'),
      );
      expect(hbApproved.inbox?.review_decision).toMatchObject({
        verdict: 'approved',
        reviewer_id: USER_ACTOR.actor_id,
        note: 'LGTM, finalize with receipt',
      });
      expect(hbApproved.inbox?.latest_feedback_seq).toBe(
        hbApproved.inbox?.review_decision?.event_seq,
      );

      // Ack via heartbeat clears review_decision & pending_feedback_cards
      const hbAcked = await store.heartbeatLease(
        {
          card_id: 'c_rev_approve',
          agent_id: 'core-engineer',
          session_id: 'sess_a',
          lease_token: claimApprove.lease_token,
          ack_card_version: approved.card.version,
          last_seen_seq: hbApproved.inbox?.latest_feedback_seq,
        },
        agentActor('core-engineer', 'sess_a'),
      );
      expect(hbAcked.inbox?.review_decision).toBeUndefined();
      expect(hbAcked.inbox?.unread_human_comments).toEqual([]);
      const snapAfterAck = await store.getBoardSnapshot({ department: 'core' });
      expect(
        snapAfterAck.pending_feedback_cards?.find((c) => c.card_id === 'c_rev_approve'),
      ).toBeUndefined();

      // completeCard succeeds cleanly
      const completed = await store.completeCard(
        {
          card_id: 'c_rev_approve',
          agent_id: 'core-engineer',
          session_id: 'sess_a',
          lease_token: claimApprove.lease_token,
          receipt: validReceipt(),
        },
        agentActor('core-engineer', 'sess_a'),
      );
      expect(completed.column).toBe('done');

      // Now test Deny with active lease (keeps lease, moves to in_progress)
      const claimDeny = await store.claimCard(
        { card_id: 'c_rev_deny', agent_id: 'core-engineer', session_id: 'sess_d' },
        agentActor('core-engineer', 'sess_d'),
      );
      const reqDeny1 = await store.requestReview(
        {
          card_id: 'c_rev_deny',
          agent_id: 'core-engineer',
          session_id: 'sess_d',
          lease_token: claimDeny.lease_token,
          summary: 'First attempt',
        },
        agentActor('core-engineer', 'sess_d'),
      );

      const deniedInPlace = await store.reviewCard(
        {
          card_id: 'c_rev_deny',
          decision: 'deny',
          note: 'Missing null guard',
        },
        USER_ACTOR,
      );
      expect(deniedInPlace.verdict).toBe('denied');
      expect(deniedInPlace.card.column).toBe('in_progress');
      expect(deniedInPlace.comment.body).toBe('[DENIED] Missing null guard');
      expect(await store.getActiveLease('c_rev_deny')).not.toBeNull();

      // Snapshot surfaces denied verdict on in_progress card needing sync
      const snapDenied = await store.getBoardSnapshot({ department: 'core' });
      expect(snapDenied.cards.find((c) => c.id === 'c_rev_deny')?.review_verdict).toBe(
        'denied',
      );

      // Heartbeat surfaces inbox.review_decision.verdict === 'denied'
      const hbDenied = await store.heartbeatLease(
        {
          card_id: 'c_rev_deny',
          agent_id: 'core-engineer',
          session_id: 'sess_d',
          lease_token: claimDeny.lease_token,
        },
        agentActor('core-engineer', 'sess_d'),
      );
      expect(hbDenied.inbox?.review_decision?.verdict).toBe('denied');

      // requestReview & completeCard require ack until acked
      await expect(
        store.requestReview(
          {
            card_id: 'c_rev_deny',
            agent_id: 'core-engineer',
            session_id: 'sess_d',
            lease_token: claimDeny.lease_token,
          },
          agentActor('core-engineer', 'sess_d'),
        ),
      ).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
        statusCode: 412,
        details: { reason: 'CARD_UPDATED_ACK_REQUIRED' },
      });

      await expect(
        store.completeCard(
          {
            card_id: 'c_rev_deny',
            agent_id: 'core-engineer',
            session_id: 'sess_d',
            lease_token: claimDeny.lease_token,
            receipt: validReceipt(),
          },
          agentActor('core-engineer', 'sess_d'),
        ),
      ).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
        statusCode: 412,
        details: { reason: 'CARD_UPDATED_ACK_REQUIRED' },
      });

      // Re-submitting requestReview with ack clears stale review_decision
      const reqDeny2 = await store.requestReview(
        {
          card_id: 'c_rev_deny',
          agent_id: 'core-engineer',
          session_id: 'sess_d',
          lease_token: claimDeny.lease_token,
          ack_card_version: deniedInPlace.card.version,
          last_seen_seq: hbDenied.inbox?.latest_feedback_seq,
          summary: 'Added null guard',
        },
        agentActor('core-engineer', 'sess_d'),
      );
      expect(reqDeny2.column).toBe('review');
      const cardAfterResubmit = await store.getCardOrThrow('c_rev_deny');
      expect(JSON.parse(cardAfterResubmit.metadata_json)).not.toHaveProperty(
        'review_decision',
      );
      const snapAfterResubmit = await store.getBoardSnapshot({ department: 'core' });
      expect(
        snapAfterResubmit.cards.find((c) => c.id === 'c_rev_deny')?.review_verdict,
      ).toBeUndefined();

      // Deny with release_lease: true moves card to ready, releases lease, and boosts next_task
      const deniedReleased = await store.reviewCard(
        {
          card_id: 'c_rev_deny',
          decision: 'deny',
          release_lease: true,
        },
        USER_ACTOR,
      );
      expect(deniedReleased.card.column).toBe('ready');
      expect(deniedReleased.comment.body).toBe('[DENIED] Changes requested by reviewer');
      expect(await store.getActiveLease('c_rev_deny')).toBeNull();

      const nextDenied = await store.nextTask({
        agent_id: 'core-engineer',
        department: 'core',
      });
      expect(nextDenied.candidates[0]?.id).toBe('c_rev_deny');
      expect(nextDenied.pending_feedback_cards).toContainEqual(
        expect.objectContaining({
          card_id: 'c_rev_deny',
          column: 'ready',
          needs_agent_sync: true,
          review_verdict: 'denied',
        }),
      );
    } finally {
      await store.close();
    }
  });

  it('lazily sweeps expired leases on nextTask, getBoardSnapshot, and claimCard without manual sweep', async () => {
    let currentTime = new Date('2026-12-15T10:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      now: () => currentTime,
    });
    try {
      await store.createCard(
        { id: 'c_auto_1', title: 'Auto sweep claim', column: 'ready' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_auto_2', title: 'Auto sweep nextTask', column: 'ready' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_auto_3', title: 'Auto sweep snapshot', column: 'ready' },
        USER_ACTOR,
      );

      await store.claimCard(
        {
          card_id: 'c_auto_1',
          agent_id: 'worker_1',
          session_id: 'sess_1',
          lease_ttl_seconds: 60,
        },
        agentActor('worker_1', 'sess_1'),
      );

      // Advance past TTL -> claimCard on c_auto_1 automatically sweeps and lets worker_2 claim cleanly
      currentTime = new Date('2026-12-15T10:02:00.000Z');
      const claim2 = await store.claimCard(
        {
          card_id: 'c_auto_1',
          agent_id: 'worker_2',
          session_id: 'sess_2',
          lease_ttl_seconds: 60,
        },
        agentActor('worker_2', 'sess_2'),
      );
      expect(claim2.lease_token).toBe(2);
      expect(claim2.reclaim_count).toBe(1);

      // Expire c_auto_1 again -> nextTask auto-sweeps and surfaces c_auto_1 in ready candidates
      currentTime = new Date('2026-12-15T10:04:00.000Z');
      const next = await store.nextTask({ agent_id: 'worker_3' });
      expect(next.candidates.map((c) => c.id)).toContain('c_auto_1');
      expect((await store.getCardOrThrow('c_auto_1')).reclaim_count).toBe(2);

      // Claim c_auto_3, expire it -> getBoardSnapshot auto-sweeps it back to ready
      await store.claimCard(
        {
          card_id: 'c_auto_3',
          agent_id: 'worker_3',
          session_id: 'sess_3',
          lease_ttl_seconds: 60,
        },
        agentActor('worker_3', 'sess_3'),
      );
      currentTime = new Date('2026-12-15T10:06:00.000Z');
      const snap = await store.getBoardSnapshot();
      const snapCard = snap.cards.find((c) => c.id === 'c_auto_3');
      expect(snapCard?.column).toBe('ready');
      expect(snapCard?.active_lease_agent_id).toBeNull();
    } finally {
      await store.close();
    }
  });

  it('supports PM/operator force-release without spoofing identity while rejecting subagent force-release', async () => {
    let currentTime = new Date('2026-12-15T12:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      now: () => currentTime,
    });
    try {
      await store.createCard(
        { id: 'c_force_1', title: 'Stuck worker lease', column: 'ready' },
        USER_ACTOR,
      );
      const claim1 = await store.claimCard(
        {
          card_id: 'c_force_1',
          agent_id: 'worker-stuck',
          session_id: 'sess_stuck',
          role: 'subagent',
          harness: 'claude',
          lease_ttl_seconds: 60,
        },
        {
          actor_type: 'agent',
          actor_id: 'worker-stuck',
          session_id: 'sess_stuck',
          role: 'subagent',
          harness: 'claude',
        },
      );

      // Non-force release without lease_token fails validation
      await expect(
        store.releaseCard(
          {
            card_id: 'c_force_1',
            agent_id: 'worker-stuck',
            session_id: 'sess_stuck',
          },
          agentActor('worker-stuck', 'sess_stuck'),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // Subagent force-release fails closed with POLICY_DENIED
      await expect(
        store.releaseCard(
          {
            card_id: 'c_force_1',
            agent_id: 'rogue-subagent',
            session_id: 'sess_rogue',
            role: 'subagent',
            force: true,
          },
          {
            actor_type: 'agent',
            actor_id: 'rogue-subagent',
            session_id: 'sess_rogue',
            role: 'subagent',
          },
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      // PM force-releases active worker lease without knowing lease_token or spoofing agent_id
      const pmForced = await store.releaseCard(
        {
          card_id: 'c_force_1',
          agent_id: 'pm-overlord',
          session_id: 'sess_pm',
          role: 'pm',
          force: true,
          target_column: 'ready',
          reason: 'Reclaiming stuck lease',
        },
        {
          actor_type: 'agent',
          actor_id: 'pm-overlord',
          session_id: 'sess_pm',
          role: 'pm',
          harness: 'antigravity',
        },
      );
      expect(pmForced.column).toBe('ready');
      expect(pmForced.lease_status).toBe('released');
      expect(pmForced.lease_token).toBe(claim1.lease_token);
      expect(await store.getActiveLease('c_force_1')).toBeNull();

      // Worker was freed while keeping its own role and harness
      const agents = await store.listAgents();
      const stuckWorker = agents.find((a) => a.id === 'worker-stuck');
      expect(stuckWorker?.status).toBe('idle');
      expect(stuckWorker?.current_card_id).toBeNull();
      expect(stuckWorker?.role).toBe('subagent');
      expect(stuckWorker?.harness).toBe('claude');

      // Verify CARD_RELEASED event payload metadata
      const releaseEvents = await store.listEvents({
        entity_id: 'c_force_1',
        event_type: EVENT_TYPES.CARD_RELEASED,
      });
      expect(releaseEvents).toHaveLength(1);
      expect(JSON.parse(releaseEvents[0]!.payload_json)).toMatchObject({
        forced: true,
        forced_by: 'pm-overlord',
        forced_role: 'pm',
        previous_agent_id: 'worker-stuck',
        previous_lease_token: claim1.lease_token,
        lease_was_expired: false,
        reason: 'Reclaiming stuck lease',
      });

      // Re-claim, expire lease, then PM force-releases BEFORE any sweep runs -> lease_was_expired: true
      const claim2 = await store.claimCard(
        {
          card_id: 'c_force_1',
          agent_id: 'worker-stuck',
          session_id: 'sess_stuck_2',
          lease_ttl_seconds: 60,
        },
        agentActor('worker-stuck', 'sess_stuck_2'),
      );
      currentTime = new Date('2026-12-15T12:05:00.000Z');
      const pmForcedExpired = await store.releaseCard(
        {
          card_id: 'c_force_1',
          agent_id: 'pm-overlord',
          session_id: 'sess_pm',
          role: 'pm',
          force: true,
        },
        {
          actor_type: 'agent',
          actor_id: 'pm-overlord',
          session_id: 'sess_pm',
          role: 'pm',
        },
      );
      expect(pmForcedExpired.lease_token).toBe(claim2.lease_token);
      const events2 = await store.listEvents({
        entity_id: 'c_force_1',
        event_type: EVENT_TYPES.CARD_RELEASED,
      });
      expect(JSON.parse(events2[1]!.payload_json)).toMatchObject({
        forced: true,
        previous_lease_token: claim2.lease_token,
        lease_was_expired: true,
      });

      // Orphaned in_progress card with no active lease can also be force-released by operator user
      await store.createCard(
        { id: 'c_orphan', title: 'Orphaned in_progress', column: 'in_progress' },
        USER_ACTOR,
      );
      const userForced = await store.releaseCard(
        {
          card_id: 'c_orphan',
          agent_id: 'operator',
          session_id: 'sess_op',
          force: true,
          target_column: 'blocked',
          reason: 'Reset orphan',
        },
        USER_ACTOR,
      );
      expect(userForced.column).toBe('blocked');
      expect(userForced.lease_token).toBe(0);
    } finally {
      await store.close();
    }
  });

  it('normalizes repo matching and includes pending_decisions and board_policy in getPolicy', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.upsertBoardMeta(
        {
          id: 'board_policy_test',
          name: 'Policy Test Board',
          config_json: JSON.stringify({
            enforce_decision_gate: false,
            receipt_policy: {
              allowed_modes: ['verified', 'client_attested'],
              require_verified_for_release: true,
            },
          }),
        },
        USER_ACTOR,
      );

      // Even with zero decisions, board_policy and pending_decisions are returned
      const emptyPolicy = await store.getPolicy();
      expect(emptyPolicy.rules).toEqual([]);
      expect(emptyPolicy.pending_decisions).toEqual([]);
      expect(emptyPolicy.board_policy).toEqual({
        require_decision_approval_before_claim: false,
        receipt_policy: {
          allowed_modes: ['verified', 'client_attested'],
          require_verified_for_release: true,
        },
      });

      // Active repo-scoped decision using slug, queried via POSIX path with trailing slash
      const activeRepoDec = await store.proposeDecision(
        {
          id: 'dec_repo_slug',
          title: 'Slug repo rule',
          rationale: 'Apply to myrepo',
          scope: 'repo',
          scope_target: 'myrepo',
          rule_kind: 'require',
          rule_key: 'lint',
          rule_value: 'strict',
        },
        agentActor('pm'),
      );
      await store.updateDecision(
        {
          id: activeRepoDec.decision.id,
          expected_version: activeRepoDec.decision.version,
          status: 'active',
          approved_by: 'operator',
        },
        USER_ACTOR,
      );

      // Active Windows path repo decision queried with forward slashes and different case
      const winRepoDec = await store.proposeDecision(
        {
          id: 'dec_repo_win',
          title: 'Windows repo rule',
          rationale: 'Normalize backslashes and drive case',
          scope: 'repo',
          scope_target: 'C:\\Work\\OtherRepo\\',
          rule_kind: 'require',
          rule_key: 'crlf',
          rule_value: 'false',
        },
        agentActor('pm'),
      );
      await store.updateDecision(
        {
          id: winRepoDec.decision.id,
          expected_version: winRepoDec.decision.version,
          status: 'active',
          approved_by: 'operator',
        },
        USER_ACTOR,
      );

      // Pending repo-scoped decision stored as full path, queried via slug
      await store.proposeDecision(
        {
          id: 'dec_repo_pending',
          title: 'Pending repo rule',
          rationale: 'Awaiting approval',
          scope: 'repo',
          scope_target: '/Users/walter/Projects/myrepo/',
          rule_kind: 'require',
          rule_key: 'freeze',
          rule_value: 'true',
        },
        agentActor('pm'),
      );

      const posixQuery = await store.getPolicy({ repo: '/Users/walter/Projects/myrepo/' });
      expect(posixQuery.rules.map((r) => r.id)).toEqual(['dec_repo_slug']);
      expect(posixQuery.pending_decisions?.map((d) => d.id)).toEqual(['dec_repo_pending']);

      const winQuery = await store.getPolicy({ repo: 'c:/work/otherrepo' });
      expect(winQuery.rules.map((r) => r.id)).toEqual(['dec_repo_win']);
      expect(winQuery.pending_decisions).toEqual([]);

      const slugQuery = await store.getPolicy({ repo: 'myrepo' });
      expect(slugQuery.rules.map((r) => r.id)).toEqual(['dec_repo_slug']);
      expect(slugQuery.pending_decisions?.map((d) => d.id)).toEqual(['dec_repo_pending']);

      // Distinct absolute path with same basename does NOT match dec_repo_pending
      const otherAbsQuery = await store.getPolicy({ repo: '/tmp/elsewhere/myrepo' });
      expect(otherAbsQuery.rules.map((r) => r.id)).toEqual(['dec_repo_slug']);
      expect(otherAbsQuery.pending_decisions).toEqual([]);
    } finally {
      await store.close();
    }
  });

  it('23. computes progress_hint (null/fresh/stale), omits message until stale, and excludes source: system milestones', async () => {
    let nowMs = Date.parse('2026-12-15T12:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      now: () => new Date(nowMs),
    });
    try {
      await store.createCard(
        { id: 'c_hint', title: 'Progress hint test', column: 'ready' },
        USER_ACTOR,
      );

      // Prior lease posts progress, then releases -> must NOT leak into next lease
      const oldClaim = await store.claimCard(
        { card_id: 'c_hint', agent_id: 'agent_old', session_id: 'sess_old' },
        agentActor('agent_old', 'sess_old'),
      );
      await store.postProgress(
        {
          card_id: 'c_hint',
          agent_id: 'agent_old',
          session_id: 'sess_old',
          lease_token: oldClaim.lease_token,
          summary: 'Old lease progress',
          percent_complete: 10,
        },
        agentActor('agent_old', 'sess_old'),
      );
      await store.releaseCard(
        {
          card_id: 'c_hint',
          agent_id: 'agent_old',
          session_id: 'sess_old',
          lease_token: oldClaim.lease_token,
          target_column: 'ready',
        },
        agentActor('agent_old', 'sess_old'),
      );

      nowMs += 30_000;
      const claim = await store.claimCard(
        { card_id: 'c_hint', agent_id: 'agent_new', session_id: 'sess_new' },
        agentActor('agent_new', 'sess_new'),
      );
      expect(claim.progress_hint).toEqual({
        last_progress_at: null,
        seconds_since_progress: 0,
        recommended_interval_seconds: 90,
      });
      expect(claim.progress_hint?.message).toBeUndefined();

      // Advance 60s (fresh, <= 90s): no message, null last_progress_at (system claim event ignored)
      nowMs += 60_000;
      const hbFresh = await store.heartbeatLease(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
          progress_note: 'Heartbeat note alone',
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(hbFresh.progress_hint).toEqual({
        last_progress_at: null,
        seconds_since_progress: 60,
        recommended_interval_seconds: 90,
      });
      expect(hbFresh.progress_hint?.message).toBeUndefined();

      // Advance another 60s (120s since lease start, stale > 90s): message appears
      nowMs += 60_000;
      const hbStaleFromLease = await store.heartbeatLease(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(hbStaleFromLease.progress_hint).toEqual({
        last_progress_at: null,
        seconds_since_progress: 120,
        recommended_interval_seconds: 90,
        message: 'No progress note in 2 min — call post_progress with a short summary and percent_complete.',
      });

      // Agent calls postProgress -> resets hint to fresh
      nowMs += 5_000;
      const prog = await store.postProgress(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
          summary: 'Implemented core store logic',
          percent_complete: 50,
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(prog.progress_hint).toEqual({
        last_progress_at: prog.created_at,
        seconds_since_progress: 0,
        recommended_interval_seconds: 90,
      });

      // Advance 90s (boundary: NOT > 90) -> still fresh, no message
      nowMs += 90_000;
      const hbBoundary = await store.heartbeatLease(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(hbBoundary.progress_hint).toEqual({
        last_progress_at: prog.created_at,
        seconds_since_progress: 90,
        recommended_interval_seconds: 90,
      });
      expect(hbBoundary.progress_hint?.message).toBeUndefined();

      // Advance 1s (91s > 90) -> stale with message
      nowMs += 1_000;
      const hbStaleAfterProgress = await store.heartbeatLease(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(hbStaleAfterProgress.progress_hint).toEqual({
        last_progress_at: prog.created_at,
        seconds_since_progress: 91,
        recommended_interval_seconds: 90,
        message: 'No progress note in 1 min — call post_progress with a short summary and percent_complete.',
      });

      // request_review + reviewCard emit system progress events labelled source: 'system'
      nowMs += 10_000;
      await store.requestReview(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
          summary: 'Ready for review',
        },
        agentActor('agent_new', 'sess_new'),
      );
      nowMs += 10_000;
      await store.reviewCard(
        {
          card_id: 'c_hint',
          decision: 'deny',
          note: 'Add more tests',
        },
        USER_ACTOR,
      );

      // Even after request_review & reviewCard system events, progress_hint still tracks prog.created_at!
      nowMs += 10_000;
      const hbAfterSystemMilestones = await store.heartbeatLease(
        {
          card_id: 'c_hint',
          agent_id: 'agent_new',
          session_id: 'sess_new',
          lease_token: claim.lease_token,
        },
        agentActor('agent_new', 'sess_new'),
      );
      expect(hbAfterSystemMilestones.progress_hint?.last_progress_at).toBe(prog.created_at);
      expect(hbAfterSystemMilestones.progress_hint?.seconds_since_progress).toBe(121);

      // Verify system milestone payloads
      const cardEvents = (await store.listEventsSince(0)).filter(
        (e) => e.entity_id === 'c_hint' && e.event_type === EVENT_TYPES.CARD_PROGRESS,
      );
      const systemPayloads = cardEvents
        .map((e) => JSON.parse(e.payload_json) as { source?: string; summary?: string; lease_token?: number | null })
        .filter((p) => p.source === 'system');
      expect(systemPayloads).toEqual([
        { source: 'system', summary: 'Claimed by agent_old', lease_token: oldClaim.lease_token },
        { source: 'system', summary: 'Claimed by agent_new', lease_token: claim.lease_token },
        { source: 'system', summary: 'Submitted for review', lease_token: claim.lease_token },
        { source: 'system', summary: 'Human denied', lease_token: claim.lease_token },
      ]);
    } finally {
      await store.close();
    }
  });

  it('persists agent-chosen display_name on claim/heartbeat, rejects invalid values, and never overwrites operator-set names', async () => {
    const store = new SqliteStore(':memory:');
    try {
      await store.createCard(
        { id: 'c_dn_1', title: 'Display name card 1', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_dn_2', title: 'Display name card 2', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_dn_3', title: 'Display name card 3', column: 'ready', department: 'core' },
        USER_ACTOR,
      );

      // Invalid display_name fails closed with VALIDATION_ERROR
      await expect(
        store.claimCard(
          {
            card_id: 'c_dn_1',
            agent_id: 'core-engineer',
            session_id: 'sess_dn_1',
            display_name: 'a'.repeat(29),
          },
          agentActor('core-engineer', 'sess_dn_1'),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(
        store.claimCard(
          {
            card_id: 'c_dn_1',
            agent_id: 'core-engineer',
            session_id: 'sess_dn_1',
            display_name: 'core-engineer',
          },
          agentActor('core-engineer', 'sess_dn_1'),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // Valid trimmed display_name persists and surfaces in board_snapshot and listAgents
      const claim1 = await store.claimCard(
        {
          card_id: 'c_dn_1',
          agent_id: 'core-engineer',
          session_id: 'sess_dn_1',
          display_name: '  Maya  ',
        },
        agentActor('core-engineer', 'sess_dn_1'),
      );
      expect((await store.getAgent('core-engineer'))?.display_name).toBe('Maya');
      expect((await store.listAgents()).find((a) => a.id === 'core-engineer')?.display_name).toBe('Maya');
      const snap1 = await store.getBoardSnapshot({ department: 'core' });
      expect(snap1.active_agents.find((a) => a.id === 'core-engineer')?.display_name).toBe('Maya');

      // Heartbeat without display_name preserves agent-chosen display_name
      await store.heartbeatLease(
        {
          card_id: 'c_dn_1',
          agent_id: 'core-engineer',
          session_id: 'sess_dn_1',
          lease_token: claim1.lease_token,
        },
        agentActor('core-engineer', 'sess_dn_1'),
      );
      expect((await store.getAgent('core-engineer'))?.display_name).toBe('Maya');

      // Heartbeat with new valid display_name updates agent-sourced name
      await store.heartbeatLease(
        {
          card_id: 'c_dn_1',
          agent_id: 'core-engineer',
          session_id: 'sess_dn_1',
          lease_token: claim1.lease_token,
          display_name: 'Vera',
        },
        agentActor('core-engineer', 'sess_dn_1'),
      );
      expect((await store.getAgent('core-engineer'))?.display_name).toBe('Vera');

      // Operator-set name cannot be overwritten by subsequent agent claim or heartbeat
      await store.upsertAgent(
        {
          id: 'ui-engineer',
          display_name: 'Operator Juno',
          department_id: 'core',
          avatar_seed: 'ui-engineer',
        },
        USER_ACTOR,
      );
      const claim2 = await store.claimCard(
        {
          card_id: 'c_dn_2',
          agent_id: 'ui-engineer',
          session_id: 'sess_dn_2',
          display_name: 'Zoe',
        },
        agentActor('ui-engineer', 'sess_dn_2'),
      );
      expect((await store.getAgent('ui-engineer'))?.display_name).toBe('Operator Juno');

      await store.heartbeatLease(
        {
          card_id: 'c_dn_2',
          agent_id: 'ui-engineer',
          session_id: 'sess_dn_2',
          lease_token: claim2.lease_token,
          display_name: 'Iris',
        },
        agentActor('ui-engineer', 'sess_dn_2'),
      );
      expect((await store.getAgent('ui-engineer'))?.display_name).toBe('Operator Juno');

      // Even if agent originally set its own name, an operator override locks it
      await store.releaseCard(
        {
          card_id: 'c_dn_1',
          agent_id: 'core-engineer',
          session_id: 'sess_dn_1',
          lease_token: claim1.lease_token,
          target_column: 'ready',
        },
        agentActor('core-engineer', 'sess_dn_1'),
      );
      await store.upsertAgent(
        {
          id: 'core-engineer',
          display_name: 'Lead Ada',
          department_id: 'core',
          avatar_seed: 'core-engineer',
        },
        USER_ACTOR,
      );
      await store.claimCard(
        {
          card_id: 'c_dn_3',
          agent_id: 'core-engineer',
          session_id: 'sess_dn_3',
          display_name: 'Kira',
        },
        agentActor('core-engineer', 'sess_dn_3'),
      );
      expect((await store.getAgent('core-engineer'))?.display_name).toBe('Lead Ada');
    } finally {
      await store.close();
    }
  });

  it('retires idle agents by configurable TTL (subagent vs PM), protects active/leased agents, and restores offline agents on check-in', async () => {
    let currentTime = new Date('2026-12-16T10:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      now: () => currentTime,
      subagentIdleTtlSeconds: 600,
      pmIdleTtlSeconds: 1800,
    });
    try {
      await store.createCard(
        { id: 'c_ret_1', title: 'Card 1', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_ret_2', title: 'Card 2', column: 'ready', department: 'core' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_ret_3', title: 'Card 3', column: 'ready', department: 'core' },
        USER_ACTOR,
      );

      // Subagent 1 claims and completes c_ret_1 -> becomes idle at 10:00:00
      const claimSub1 = await store.claimCard(
        { card_id: 'c_ret_1', agent_id: 'sub-idle', session_id: 'sess_s1' },
        agentActor('sub-idle', 'sess_s1'),
      );
      await store.completeCard(
        {
          card_id: 'c_ret_1',
          agent_id: 'sub-idle',
          session_id: 'sess_s1',
          lease_token: claimSub1.lease_token,
          receipt: validReceipt(),
        },
        agentActor('sub-idle', 'sess_s1'),
      );

      // PM claims and completes c_ret_2 -> becomes idle at 10:00:10 with role = 'pm'
      currentTime = new Date('2026-12-16T10:00:10.000Z');
      const claimPm = await store.claimCard(
        { card_id: 'c_ret_2', agent_id: 'pm-idle', session_id: 'sess_pm', role: 'pm' },
        { ...agentActor('pm-idle', 'sess_pm'), role: 'pm' },
      );
      await store.completeCard(
        {
          card_id: 'c_ret_2',
          agent_id: 'pm-idle',
          session_id: 'sess_pm',
          lease_token: claimPm.lease_token,
          receipt: validReceipt(),
        },
        { ...agentActor('pm-idle', 'sess_pm'), role: 'pm' },
      );

      // Subagent 2 holds an active lease on c_ret_3 -> working (protected) at 10:00:20
      currentTime = new Date('2026-12-16T10:00:20.000Z');
      await store.claimCard(
        {
          card_id: 'c_ret_3',
          agent_id: 'sub-active',
          session_id: 'sess_s2',
          lease_ttl_seconds: 7200,
        },
        agentActor('sub-active', 'sess_s2'),
      );

      // Advance 650s (past subagent 600s TTL, before PM 1800s TTL) -> lazy sweep on getBoardSnapshot
      currentTime = new Date('2026-12-16T10:10:50.000Z');
      const snap1 = await store.getBoardSnapshot();
      expect(snap1.active_agents.map((a) => a.id)).toEqual(['sub-active', 'pm-idle']);

      // sub-idle row is preserved for audit history with status = 'offline' and original last_seen_at
      const retiredSub = await store.getAgent('sub-idle');
      expect(retiredSub).toMatchObject({
        id: 'sub-idle',
        status: 'offline',
        current_card_id: null,
        last_seen_at: '2026-12-16T10:00:00.000Z',
      });

      // listAgents excludes offline by default and includes when includeOffline: true
      expect((await store.listAgents()).map((a) => a.id)).toEqual(['sub-active', 'pm-idle']);
      expect((await store.listAgents(undefined, { includeOffline: true })).map((a) => a.id)).toEqual([
        'sub-active',
        'pm-idle',
        'sub-idle',
      ]);

      const offlineEvents1 = await store.listEvents({
        entity_type: 'agent',
        entity_id: 'sub-idle',
        event_type: EVENT_TYPES.AGENT_OFFLINE,
      });
      expect(offlineEvents1).toHaveLength(1);

      // Active/leased agent cannot be retired (409)
      await expect(store.retireAgent('sub-active', USER_ACTOR)).rejects.toMatchObject({
        statusCode: 409,
      });
      await expect(store.retireAgent('missing-agent', USER_ACTOR)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        statusCode: 404,
      });

      // Advance past PM 1800s TTL -> lazy sweep on nextTask retires pm-idle
      currentTime = new Date('2026-12-16T10:31:00.000Z');
      await store.nextTask({ agent_id: 'sub-active' });
      expect((await store.getAgent('pm-idle'))?.status).toBe('offline');
      expect((await store.getAgent('sub-active'))?.status).toBe('working');

      // Re-activation on check-in: commentOnCard restores offline subagent back to 'idle'
      currentTime = new Date('2026-12-16T10:35:00.000Z');
      await store.commentOnCard(
        { card_id: 'c_ret_1', body: 'Checking back in' },
        agentActor('sub-idle', 'sess_s1_return'),
      );
      expect(await store.getAgent('sub-idle')).toMatchObject({
        status: 'idle',
        current_card_id: null,
        last_seen_at: '2026-12-16T10:35:00.000Z',
      });
      expect((await store.listAgents()).map((a) => a.id)).toContain('sub-idle');

      // Re-activation of offline PM via commentOnCard restores to 'working'
      await store.commentOnCard(
        { card_id: 'c_ret_2', body: 'PM back online' },
        { ...agentActor('pm-idle', 'sess_pm_return'), role: 'pm' },
      );
      expect((await store.getAgent('pm-idle'))?.status).toBe('working');

      // Re-activation via claimCard restores offline subagent directly to 'working'
      await store.retireAgent('sub-idle', USER_ACTOR);
      expect((await store.getAgent('sub-idle'))?.status).toBe('offline');
      // Idempotent retireAgent when already offline emits no duplicate event
      const idempotentRetire = await store.retireAgent('sub-idle', USER_ACTOR);
      expect(idempotentRetire.event).toBeNull();
      expect(idempotentRetire.agent.status).toBe('offline');

      await store.createCard(
        { id: 'c_ret_4', title: 'Card 4', column: 'ready' },
        USER_ACTOR,
      );
      await store.claimCard(
        { card_id: 'c_ret_4', agent_id: 'sub-idle', session_id: 'sess_s1_reclaim' },
        agentActor('sub-idle', 'sess_s1_reclaim'),
      );
      expect(await store.getAgent('sub-idle')).toMatchObject({
        status: 'working',
        current_card_id: 'c_ret_4',
      });
    } finally {
      await store.close();
    }
  });

  it('supports env-configured idle TTLs and retireIdleAgents bulk retirement', async () => {
    const prevSubEnv = process.env.BATES_AGENT_IDLE_TTL_SECONDS;
    const prevPmEnv = process.env.BATES_PM_IDLE_TTL_SECONDS;
    process.env.BATES_AGENT_IDLE_TTL_SECONDS = '45';
    process.env.BATES_PM_IDLE_TTL_SECONDS = '120';

    let currentTime = new Date('2026-12-16T11:00:00.000Z');
    const store = new SqliteStore(':memory:', {
      now: () => currentTime,
    });
    try {
      await store.upsertAgent(
        {
          id: 'env-sub-1',
          display_name: 'Env Sub 1',
          avatar_seed: 'env-sub-1',
          status: 'idle',
          role: 'subagent',
          last_seen_at: '2026-12-16T11:00:00.000Z',
        },
        USER_ACTOR,
      );
      await store.upsertAgent(
        {
          id: 'env-sub-2',
          display_name: 'Env Sub 2',
          avatar_seed: 'env-sub-2',
          status: 'idle',
          role: 'subagent',
          last_seen_at: '2026-12-16T11:00:30.000Z',
        },
        USER_ACTOR,
      );
      await store.upsertAgent(
        {
          id: 'env-pm-1',
          display_name: 'Env PM 1',
          avatar_seed: 'env-pm-1',
          status: 'idle',
          role: 'pm',
          last_seen_at: '2026-12-16T11:00:00.000Z',
        },
        USER_ACTOR,
      );

      // At +50s: env-sub-1 (45s TTL) is swept, env-sub-2 (20s idle) and env-pm-1 (120s TTL) stay idle
      currentTime = new Date('2026-12-16T11:00:50.000Z');
      const swept = await store.sweepIdleAgents();
      expect(swept.retired_agent_ids).toEqual(['env-sub-1']);
      expect(swept.events).toHaveLength(1);
      expect(swept.events[0]?.event_type).toBe(EVENT_TYPES.AGENT_OFFLINE);

      // retireIdleAgents retires remaining idle agents (env-sub-2, env-pm-1)
      const bulk = await store.retireIdleAgents(USER_ACTOR);
      expect(bulk.retired_agent_ids).toEqual(['env-pm-1', 'env-sub-2']);
      expect(bulk.events).toHaveLength(2);
      expect(await store.listAgents()).toEqual([]);
      expect(await store.listAgents(undefined, { includeOffline: true })).toHaveLength(3);
    } finally {
      await store.close();
      if (prevSubEnv === undefined) {
        delete process.env.BATES_AGENT_IDLE_TTL_SECONDS;
      } else {
        process.env.BATES_AGENT_IDLE_TTL_SECONDS = prevSubEnv;
      }
      if (prevPmEnv === undefined) {
        delete process.env.BATES_PM_IDLE_TTL_SECONDS;
      } else {
        process.env.BATES_PM_IDLE_TTL_SECONDS = prevPmEnv;
      }
    }
  });

  it('27. Kanvas groups, deterministic <PREFIX>-<NN> display_id allocation, prefix rename, and state mapping helpers', async () => {
    expect(columnToKanvasState('backlog')).toBe('proposed');
    expect(columnToKanvasState('ready')).toBe('todo');
    expect(columnToKanvasState('ready', true)).toBe('blocked');
    expect(columnToKanvasState('in_progress')).toBe('doing');
    expect(columnToKanvasState('review')).toBe('review');
    expect(columnToKanvasState('done')).toBe('done');
    expect(kanvasStateToColumn('proposed')).toBe('backlog');
    expect(kanvasStateToColumn('todo')).toBe('ready');
    expect(kanvasStateToColumn('doing')).toBe('in_progress');
    expect(normalizeCardColumn('doing')).toBe('in_progress');
    expect(normalizeCardColumn('unknown')).toBeNull();
    expect(formatDisplayId('sm', 1)).toBe('SM-01');
    expect(formatDisplayId('l0c', 105)).toBe('L0C-105');
    expect(computeDerivedBlocked('ready', [])).toBe(false);
    expect(computeDerivedBlocked('ready', ['c_1'])).toBe(true);
    expect(computeDerivedBlocked('blocked', [])).toBe(true);

    const store = new SqliteStore(':memory:');
    try {
      const { group: g1 } = await store.createGroup(
        { id: 'grp_sm', name: 'State Machine', prefix: 'sm', color: '#2bb3a3' },
        USER_ACTOR,
      );
      expect(g1.prefix).toBe('SM');
      expect(g1.next_seq).toBe(1);

      await expect(
        store.createGroup({ name: 'Dup', prefix: 'SM' }, USER_ACTOR),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

      const c1 = await store.createCard(
        { id: 'c_sm_1', title: 'First', group_id: g1.id, column: 'ready' },
        USER_ACTOR,
      );
      const c2 = await store.createCard(
        { id: 'c_sm_2', title: 'Second', group: 'sm', state: 'todo' },
        USER_ACTOR,
      );
      expect(c1.card.display_seq).toBe(1);
      expect(c1.card.display_id).toBe('SM-01');
      expect(c2.card.display_seq).toBe(2);
      expect(c2.card.display_id).toBe('SM-02');
      expect(c2.card.column).toBe('ready');

      const reloadedGroup = await store.getGroup('sm');
      expect(reloadedGroup?.next_seq).toBe(3);

      const { group: renamed } = await store.updateGroup(
        { id: g1.id, prefix: 'st', name: 'State Engine' },
        USER_ACTOR,
      );
      expect(renamed.prefix).toBe('ST');
      expect((await store.getCardOrThrow('c_sm_1')).display_id).toBe('ST-01');
      expect((await store.getCardOrThrow('c_sm_2')).display_id).toBe('ST-02');
      expect((await store.listGroups()).map((g) => g.name)).toEqual(['State Engine']);
    } finally {
      await store.close();
    }
  });

  it('28. proposals (batchPropose, approveProposal, approveAllProposals, withdrawProposal) and updateCard draft-sandbox guard', async () => {
    const store = new SqliteStore(':memory:');
    const agent = agentActor('planner_1');
    try {
      const batch = await store.batchPropose(
        {
          groups: [{ id: 'grp_ev', name: 'Eval', prefix: 'EV' }],
          tasks: [
            {
              id: 'c_prop_1',
              title: 'Draft task 1',
              description: 'Initial agent draft',
              group_id: 'grp_ev',
              yolo_mode: 'yolo',
            },
            {
              id: 'c_prop_2',
              title: 'Draft task 2',
              description: 'Second agent draft',
              group_id: 'grp_ev',
              depends_on: ['c_prop_1'],
            },
            {
              id: 'c_prop_3',
              title: 'Draft task 3',
              description: 'Will be withdrawn',
              group_id: 'grp_ev',
            },
          ],
        },
        agent,
      );
      expect(batch.groups).toHaveLength(1);
      expect(batch.cards.map((c) => c.display_id)).toEqual(['EV-01', 'EV-02', 'EV-03']);
      expect(batch.cards.every((c) => c.column === 'backlog')).toBe(true);

      // While in backlog (proposed), agent MAY edit title, description, manual_order
      const draftEdited = await store.updateCard(
        {
          id: 'c_prop_1',
          expected_version: 1,
          title: 'Draft task 1 (refined)',
          description: 'Refined in backlog sandbox',
          manual_order: 2,
        },
        agent,
      );
      expect(draftEdited.card.title).toBe('Draft task 1 (refined)');
      expect(draftEdited.card.manual_order).toBe(2);

      // Agent cannot approve proposals; user approves c_prop_1
      await expect(
        store.approveProposal({ card_id: 'c_prop_1' }, agent),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      const approved = await store.approveProposal(
        { card_id: 'c_prop_1' },
        USER_ACTOR,
      );
      expect(approved.card.column).toBe('ready');

      // Once approved (ready/in_progress/review/done), agent CANNOT destructively edit title or description
      await expect(
        store.updateCard(
          {
            id: 'c_prop_1',
            expected_version: approved.card.version,
            title: 'Sneaky rewrite',
          },
          agent,
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      await expect(
        store.updateCard(
          {
            id: 'c_prop_1',
            expected_version: approved.card.version,
            description: 'Sneaky description rewrite',
          },
          agent,
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      // Agent CAN still update non-destructive metadata fields cleanly
      const metaUpdate = await store.updateCard(
        {
          id: 'c_prop_1',
          expected_version: approved.card.version,
          pr_url: 'https://example.test/pr/1',
        },
        agent,
      );
      expect(metaUpdate.card.pr_url).toBe('https://example.test/pr/1');

      // Unapproved proposal c_prop_3 can be withdrawn; approved c_prop_1 cannot
      await expect(
        store.withdrawProposal({ card_id: 'c_prop_1' }, agent),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });
      const withdrawn = await store.withdrawProposal({ card_id: 'c_prop_3' }, agent);
      expect(withdrawn.withdrawn).toBe(true);
      expect(await store.getCard('c_prop_3')).toBeNull();

      // approveAllProposals moves remaining backlog cards in group to ready
      const batchApprove = await store.approveAllProposals(
        { group_id: 'grp_ev' },
        USER_ACTOR,
      );
      expect(batchApprove.count).toBe(1);
      expect(batchApprove.cards[0]?.id).toBe('c_prop_2');
      expect(batchApprove.cards[0]?.column).toBe('ready');
    } finally {
      await store.close();
    }
  });

  it('29. started_by ownership, takeover guard, askHuman interrupt lifecycle, and task_notes CRUD without overwriting description', async () => {
    let nowMs = Date.parse('2026-12-16T12:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => new Date(nowMs) });
    const agent = agentActor('core-engineer', 'sess_kanvas');
    try {
      await store.createCard(
        {
          id: 'c_human_owned',
          title: 'Human started task',
          description: 'Original spec',
          column: 'in_progress',
        },
        USER_ACTOR,
      );
      const humanOwned = await store.getCardOrThrow('c_human_owned');
      expect(humanOwned.started_by).toBe('human');

      // Agent cannot silently claim a human-started in_progress task without takeover: true
      await expect(
        store.claimCard(
          { card_id: 'c_human_owned', agent_id: 'core-engineer', session_id: 'sess_kanvas' },
          agent,
        ),
      ).rejects.toMatchObject({ code: 'ALREADY_CLAIMED', statusCode: 409 });

      const takeoverClaim = await store.claimCard(
        {
          card_id: 'c_human_owned',
          agent_id: 'core-engineer',
          session_id: 'sess_kanvas',
          takeover: true,
        },
        agent,
      );
      expect(takeoverClaim.column).toBe('in_progress');
      expect((await store.getCardOrThrow('c_human_owned')).started_by).toBe('core-engineer');

      // askHuman sets waiting_for_human, question_text, asked_at, asked_by, creates question note, and switches work segment
      nowMs += 10_000;
      const asked = await store.askHuman(
        {
          card_id: 'c_human_owned',
          question: 'Should we keep legacy fallback?',
          lease_token: takeoverClaim.lease_token,
        },
        agent,
      );
      expect(asked.card.waiting_for_human).toBe(true);
      expect(asked.card.question_text).toBe('Should we keep legacy fallback?');
      expect(asked.card.asked_by).toBe('core-engineer');
      expect(asked.card.asked_at).toBe('2026-12-16T12:00:10.000Z');
      expect(asked.note.kind).toBe('question');

      // Subsequent non-question task_note clears waiting_for_human & question_text
      nowMs += 5_000;
      const reply = await store.createTaskNote(
        {
          card_id: 'c_human_owned',
          kind: 'note',
          body: 'Yes, keep legacy fallback.',
        },
        USER_ACTOR,
      );
      expect(reply.card.waiting_for_human).toBe(false);
      expect(reply.card.question_text).toBeNull();
      expect(reply.note.edited_at).toBeNull();

      // Agent cannot edit/delete human-authored note; user can edit & delete notes
      await expect(
        store.updateTaskNote({ id: reply.note.id, body: 'Tampered' }, agent),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });
      await expect(
        store.deleteTaskNote(reply.note.id, agent),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      nowMs += 2_000;
      const editedNote = await store.updateTaskNote(
        { id: reply.note.id, body: 'Yes, keep legacy fallback for v1.' },
        USER_ACTOR,
      );
      expect(editedNote.note.edited_at).toBe('2026-12-16T12:00:17.000Z');
      expect(editedNote.note.body).toBe('Yes, keep legacy fallback for v1.');

      // requestReview + reviewCard(deny) + completeCard create structured notes and NEVER overwrite card.description
      await store.requestReview(
        {
          card_id: 'c_human_owned',
          agent_id: 'core-engineer',
          session_id: 'sess_kanvas',
          lease_token: takeoverClaim.lease_token,
          summary: 'First pass complete',
        },
        agent,
      );
      const denied = await store.reviewCard(
        {
          card_id: 'c_human_owned',
          decision: 'deny',
          note: 'Add edge-case test',
        },
        USER_ACTOR,
      );
      expect(denied.card.description).toBe('Original spec');

      await store.completeCard(
        {
          card_id: 'c_human_owned',
          agent_id: 'core-engineer',
          session_id: 'sess_kanvas',
          lease_token: takeoverClaim.lease_token,
          ack_card_version: denied.card.version,
          last_seen_seq: denied.event_seq,
          summary: 'Final verified summary',
          receipt: validReceipt(),
        },
        agent,
      );
      const doneCard = await store.getCardOrThrow('c_human_owned');
      expect(doneCard.description).toBe('Original spec');
      expect(doneCard.completion_summary).toBe('Final verified summary');

      const notes = await store.listTaskNotes('c_human_owned');
      expect(notes.map((n) => n.kind)).toEqual([
        'question',
        'note',
        'summary',
        'change_request',
        'summary',
      ]);

      const deleted = await store.deleteTaskNote(editedNote.note.id, USER_ACTOR);
      expect(deleted.deleted).toBe(true);
      expect(await store.listTaskNotes('c_human_owned')).toHaveLength(4);
    } finally {
      await store.close();
    }
  });

  it('30. computes derived_blocked from dependencies, supports reorderGroupCards manual_order, and surfaces Kanvas fields in board_snapshot', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const { group } = await store.createGroup(
        { id: 'grp_ord', name: 'Ordering', prefix: 'OR' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'c_up', title: 'Upstream', group_id: group.id, column: 'ready' },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'c_down',
          title: 'Downstream',
          group_id: group.id,
          column: 'ready',
          depends_on: ['c_up'],
          yolo_mode: 'yolo_before',
        },
        USER_ACTOR,
      );

      expect((await store.getCardOrThrow('c_up')).derived_blocked).toBe(false);
      expect((await store.getCardOrThrow('c_down')).derived_blocked).toBe(true);

      const snapBefore = await store.getBoardSnapshot();
      const downSummaryBefore = snapBefore.cards.find((c) => c.id === 'c_down');
      expect(downSummaryBefore?.derived_blocked).toBe(true);
      expect(downSummaryBefore?.display_id).toBe('OR-02');
      expect(downSummaryBefore?.group_id).toBe(group.id);
      expect(downSummaryBefore?.yolo_mode).toBe('yolo_before');

      const reordered = await store.reorderGroupCards(
        { group_id: group.id, card_ids: ['c_down', 'c_up'] },
        USER_ACTOR,
      );
      expect(reordered.cards.map((c) => [c.id, c.manual_order])).toEqual([
        ['c_down', 0],
        ['c_up', 1],
      ]);

      // Completing upstream unblocks downstream's derived_blocked
      const claimUp = await store.claimCard(
        { card_id: 'c_up', agent_id: 'worker_1', session_id: 'sess_1' },
        agentActor('worker_1', 'sess_1'),
      );
      await store.completeCard(
        {
          card_id: 'c_up',
          agent_id: 'worker_1',
          session_id: 'sess_1',
          lease_token: claimUp.lease_token,
          receipt: validReceipt(),
        },
        agentActor('worker_1', 'sess_1'),
      );
      expect((await store.getCardOrThrow('c_down')).derived_blocked).toBe(false);
    } finally {
      await store.close();
    }
  });

  it('31. listTaskNotes preserves deterministic insertion order (rowid ASC) on same-millisecond timestamps', async () => {
    const fixedNow = new Date('2026-12-16T15:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => fixedNow });
    try {
      await store.createCard(
        { id: 'c_note_order', title: 'Same-ms notes', column: 'ready' },
        USER_ACTOR,
      );
      const createdIds: string[] = [];
      for (let i = 1; i <= 12; i += 1) {
        const res = await store.createTaskNote(
          {
            id: i % 2 === 0 ? `a_note_${i}` : `z_note_${i}`,
            card_id: 'c_note_order',
            kind: i % 3 === 0 ? 'change_request' : 'note',
            body: `Note #${i}`,
          },
          USER_ACTOR,
        );
        createdIds.push(res.note.id);
      }

      const listed = await store.listTaskNotes('c_note_order');
      expect(listed.map((n) => n.id)).toEqual(createdIds);
      expect(listed.map((n) => n.body)).toEqual(
        Array.from({ length: 12 }, (_, idx) => `Note #${idx + 1}`),
      );
    } finally {
      await store.close();
    }
  });

  it('32. enforces user-only setYoloMode and auto-approves upstream backlog ancestors while respecting stop_before boundaries', async () => {
    const store = new SqliteStore(':memory:');
    const agent = agentActor('planner_agent');
    try {
      await store.proposeTask(
        { id: 'y_prop_1', title: 'Upstream backlog 1' },
        agent,
      );
      await store.proposeTask(
        { id: 'y_prop_2', title: 'Inner yolo proposal', depends_on: ['y_prop_1'], yolo_mode: 'yolo' },
        agent,
      );
      await store.createCard(
        { id: 'y_target', title: 'YOLO target', column: 'ready', depends_on: ['y_prop_2'] },
        USER_ACTOR,
      );

      // Agent cannot grant itself YOLO authority via setYoloMode, updateCard, or active createCard
      await expect(
        store.setYoloMode({ card_id: 'y_target', yolo_mode: 'yolo' }, agent),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      await expect(
        store.updateCard(
          { id: 'y_target', expected_version: 1, yolo_mode: 'yolo' },
          agent,
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      await expect(
        store.createCard(
          { id: 'y_sneaky', title: 'Sneaky active yolo', column: 'ready', yolo_mode: 'yolo' },
          agent,
        ),
      ).rejects.toMatchObject({ code: 'POLICY_DENIED', statusCode: 403 });

      // User enables yolo on y_target -> atomically approves backlog ancestors and clears inner yolo
      const enabled = await store.setYoloMode(
        { card_id: 'y_target', yolo_mode: 'yolo' },
        USER_ACTOR,
      );
      expect(enabled.card.yolo_mode).toBe('yolo');
      expect(enabled.card.yolo_role).toBe('target');
      expect(enabled.approved_cards.map((c) => c.id).sort()).toEqual(['y_prop_1', 'y_prop_2']);
      expect(enabled.cleared_yolo_card_ids).toEqual(['y_prop_2']);
      expect((await store.getCardOrThrow('y_prop_1')).column).toBe('ready');
      expect((await store.getCardOrThrow('y_prop_1')).yolo_role).toBe('intermediate');
      expect((await store.getCardOrThrow('y_prop_2')).column).toBe('ready');
      expect((await store.getCardOrThrow('y_prop_2')).yolo_mode).toBe('off');
      expect((await store.getCardOrThrow('y_prop_2')).yolo_role).toBe('intermediate');

      // Upstream backlog stop_before boundary is respected when enabling YOLO downstream
      await store.proposeTask({ id: 'y_behind_stop', title: 'Behind stop' }, agent);
      await store.proposeTask(
        {
          id: 'y_stop_prop',
          title: 'Stop boundary proposal',
          depends_on: ['y_behind_stop'],
          yolo_mode: 'yolo_before',
        },
        agent,
      );
      await store.createCard(
        {
          id: 'y_after_stop',
          title: 'Target after stop',
          column: 'ready',
          depends_on: ['y_stop_prop'],
        },
        USER_ACTOR,
      );
      const withStop = await store.setYoloMode(
        { card_id: 'y_after_stop', yolo_mode: 'yolo' },
        USER_ACTOR,
      );
      expect(withStop.approved_cards).toEqual([]);
      expect((await store.getCardOrThrow('y_stop_prop')).column).toBe('backlog');
      expect((await store.getCardOrThrow('y_stop_prop')).yolo_mode).toBe('yolo_before');
      expect((await store.getCardOrThrow('y_behind_stop')).column).toBe('backlog');
    } finally {
      await store.close();
    }
  });

  it('33. Verified YOLO finishTask auto-completes intermediate nodes only when Decision gate and Git receipt_policy pass, else fails closed to review with diagnostic note', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bates-yolo-git-'));
    tempDirs.push(repoDir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@bates.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Bates Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'init\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
    const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();

    const fixedNow = new Date('2026-12-16T16:00:00.000Z');
    const verifier = new GitReceiptVerifier({ now: () => fixedNow });
    const store = new SqliteStore(':memory:', {
      receipt_verifier: verifier,
      now: () => fixedNow,
    });

    try {
      await store.upsertBoardMeta(
        {
          name: 'Bates Verified YOLO',
          config_json: JSON.stringify({
            receipt_policy: {
              allowed_modes: ['verified'],
              require_verified_for_release: true,
            },
          }),
        },
        USER_ACTOR,
      );

      // Chain: y_mid_fail_policy -> y_mid_fail_commit -> y_mid_fail_decision -> y_mid_ok -> y_final (yolo)
      await store.createCard(
        { id: 'y_mid_fail_policy', title: 'Mid agent_asserted fails policy', column: 'ready', repo: 'bates' },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'y_mid_fail_commit', title: 'Mid invalid commit', column: 'ready', repo: 'bates', depends_on: ['y_mid_fail_policy'] },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'y_mid_fail_decision', title: 'Mid blocked by decision', column: 'ready', repo: 'bates', depends_on: ['y_mid_fail_commit'] },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'y_mid_ok', title: 'Mid verified ok', column: 'ready', repo: 'bates', depends_on: ['y_mid_fail_decision'] },
        USER_ACTOR,
      );
      await store.createCard(
        { id: 'y_final', title: 'Final YOLO target', column: 'ready', repo: 'bates', depends_on: ['y_mid_ok'] },
        USER_ACTOR,
      );
      await store.setYoloMode({ card_id: 'y_final', yolo_mode: 'yolo' }, USER_ACTOR);

      const agent = agentActor('core-engineer', 'sess_yolo');

      // 1. Intermediate card with agent_asserted receipt under 'verified' policy -> escalates to review
      const claim1 = await store.claimCard(
        { card_id: 'y_mid_fail_policy', agent_id: 'core-engineer', session_id: 'sess_yolo' },
        agent,
      );
      const res1 = await store.finishTask(
        {
          card_id: 'y_mid_fail_policy',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim1.lease_token,
          summary: 'Implemented step 1 without local repo verification',
          receipt: validReceipt({ commit_shas: [commitSha] }),
        },
        agent,
      );
      expect(res1.column).toBe('review');
      expect(res1.yolo_outcome).toBe('escalated_to_review');
      expect(res1.escalation_reason).toContain('receipt_policy');
      expect(res1.receipt?.verification_mode).toBe('agent_asserted');
      const notes1 = await store.listTaskNotes('y_mid_fail_policy');
      expect(notes1.map((n) => n.kind)).toEqual(['summary', 'system']);
      expect(notes1[1]?.body).toContain('Verified YOLO halted in review');
      // Human approves & completes step 1 so chain continues
      await store.reviewCard({ card_id: 'y_mid_fail_policy', decision: 'approve' }, USER_ACTOR);
      await store.completeCard(
        {
          card_id: 'y_mid_fail_policy',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim1.lease_token,
          ack_card_version: (await store.getCardOrThrow('y_mid_fail_policy')).version,
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );

      // 2. Intermediate card with nonexistent commit SHA against real git repo -> escalates to review, keeps receipt
      const claim2 = await store.claimCard(
        { card_id: 'y_mid_fail_commit', agent_id: 'core-engineer', session_id: 'sess_yolo' },
        agent,
      );
      const res2 = await store.finishTask(
        {
          card_id: 'y_mid_fail_commit',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim2.lease_token,
          summary: 'Attempted step 2 with bad commit SHA',
          receipt: validReceipt({
            repo_path: repoDir,
            branch: 'main',
            commit_shas: ['deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'],
          }),
        },
        agent,
      );
      expect(res2.column).toBe('review');
      expect(res2.yolo_outcome).toBe('escalated_to_review');
      expect(res2.receipt?.verification_mode).toBe('agent_asserted');
      expect(res2.receipt?.verified_at).toBeNull();
      expect(res2.receipt?.verification_details).toMatchObject({ verification_valid: false });
      const notes2 = await store.listTaskNotes('y_mid_fail_commit');
      expect(notes2.map((n) => n.kind)).toEqual(['summary', 'system']);
      await store.completeCard(
        {
          card_id: 'y_mid_fail_commit',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim2.lease_token,
          ack_card_version: (await store.getCardOrThrow('y_mid_fail_commit')).version,
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );

      // 3. Intermediate card with pending decision proposed mid-flight -> escalates to review even with verified receipt
      const claim3 = await store.claimCard(
        { card_id: 'y_mid_fail_decision', agent_id: 'core-engineer', session_id: 'sess_yolo' },
        agent,
      );
      const pendingDec = await store.proposeDecision(
        {
          title: 'Pending governance check',
          rationale: 'Must be approved before auto-done',
          scope: 'repo',
          scope_target: 'bates',
          rule_kind: 'require',
          rule_key: 'tests-before-done',
          rule_value: 'true',
        },
        agent,
      );
      const res3 = await store.finishTask(
        {
          card_id: 'y_mid_fail_decision',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim3.lease_token,
          summary: 'Step 3 implemented while decision pending',
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );
      expect(res3.column).toBe('review');
      expect(res3.yolo_outcome).toBe('escalated_to_review');
      expect(res3.escalation_reason).toContain(pendingDec.decision.id);
      const notes3 = await store.listTaskNotes('y_mid_fail_decision');
      expect(notes3.map((n) => n.kind)).toEqual(['summary', 'system']);
      await store.updateDecision(
        {
          id: pendingDec.decision.id,
          expected_version: pendingDec.decision.version,
          status: 'active',
        },
        USER_ACTOR,
      );
      await store.completeCard(
        {
          card_id: 'y_mid_fail_decision',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim3.lease_token,
          ack_card_version: (await store.getCardOrThrow('y_mid_fail_decision')).version,
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );

      // 4. Intermediate card with clean decision gate + real verified git receipt -> auto-completes to done!
      const claim4 = await store.claimCard(
        { card_id: 'y_mid_ok', agent_id: 'core-engineer', session_id: 'sess_yolo' },
        agent,
      );
      const res4 = await store.finishTask(
        {
          card_id: 'y_mid_ok',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim4.lease_token,
          summary: 'Step 4 verified clean',
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );
      expect(res4.column).toBe('done');
      expect(res4.lease_status).toBe('completed');
      expect(res4.yolo_outcome).toBe('auto_done');
      expect(res4.receipt?.verification_mode).toBe('verified');
      expect((await store.getCardOrThrow('y_mid_ok')).completion_summary).toBe('Step 4 verified clean');

      // 5. Final YOLO target ALWAYS stops in review even with verified git receipt and clean decisions
      const claim5 = await store.claimCard(
        { card_id: 'y_final', agent_id: 'core-engineer', session_id: 'sess_yolo' },
        agent,
      );
      const res5 = await store.finishTask(
        {
          card_id: 'y_final',
          agent_id: 'core-engineer',
          session_id: 'sess_yolo',
          lease_token: claim5.lease_token,
          summary: 'Final target ready for human review',
          receipt: validReceipt({ repo_path: repoDir, branch: 'main', commit_shas: [commitSha] }),
        },
        agent,
      );
      expect(res5.column).toBe('review');
      expect(res5.yolo_outcome).toBe('target_review');
      expect(res5.lease_status).toBe('active');
    } finally {
      await store.close();
    }
  });

  it('34. yolo_before stops agent nextTask and claimCard while letting upstream intermediate tasks auto-complete and surface reached_stop_before_ids', async () => {
    const store = new SqliteStore(':memory:');
    const agent = agentActor('core-engineer', 'sess_stop');
    try {
      await store.createCard(
        { id: 'sb_up', title: 'Upstream prep', column: 'ready' },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'sb_gate',
          title: 'Stop-before gate',
          column: 'ready',
          depends_on: ['sb_up'],
          yolo_mode: 'yolo_before',
        },
        USER_ACTOR,
      );
      await store.createCard(
        {
          id: 'sb_target',
          title: 'Downstream target',
          column: 'ready',
          depends_on: ['sb_gate'],
          yolo_mode: 'yolo',
        },
        USER_ACTOR,
      );

      // Upstream card runs & auto-completes via finishTask, reporting reached_stop_before_ids: ['sb_gate']
      const next1 = await store.nextTask({ agent_id: 'core-engineer' });
      expect(next1.candidates.map((c) => c.id)).toEqual(['sb_up']);

      const claimUp = await store.claimCard(
        { card_id: 'sb_up', agent_id: 'core-engineer', session_id: 'sess_stop' },
        agent,
      );
      const finishUp = await store.finishTask(
        {
          card_id: 'sb_up',
          agent_id: 'core-engineer',
          session_id: 'sess_stop',
          lease_token: claimUp.lease_token,
          summary: 'Upstream prep finished',
          receipt: validReceipt(),
        },
        agent,
      );
      expect(finishUp.column).toBe('done');
      expect(finishUp.yolo_outcome).toBe('auto_done');
      expect(finishUp.reached_stop_before_ids).toEqual(['sb_gate']);

      // Even though sb_up is done, sb_gate is guarded by yolo_before: hidden from nextTask & rejected on agent claimCard
      const next2 = await store.nextTask({ agent_id: 'core-engineer' });
      expect(next2.candidates).toEqual([]);

      await expect(
        store.claimCard(
          { card_id: 'sb_gate', agent_id: 'core-engineer', session_id: 'sess_stop' },
          agent,
        ),
      ).rejects.toMatchObject({
        code: 'POLICY_DENIED',
        statusCode: 403,
        details: expect.objectContaining({ reason: 'YOLO_STOP_BEFORE' }),
      });

      // Human clears yolo_before -> off, unblocking agent execution
      await store.setYoloMode({ card_id: 'sb_gate', yolo_mode: 'off' }, USER_ACTOR);
      const next3 = await store.nextTask({ agent_id: 'core-engineer' });
      expect(next3.candidates.map((c) => c.id)).toEqual(['sb_gate']);

      const claimGate = await store.claimCard(
        { card_id: 'sb_gate', agent_id: 'core-engineer', session_id: 'sess_stop' },
        agent,
      );
      expect(claimGate.column).toBe('in_progress');
    } finally {
      await store.close();
    }
  });

  it('AGENT-03: updateCard closes active leases on done/archived transitions so sweepExpiredLeases never reverts them', async () => {
    let currentTime = new Date('2026-12-19T05:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => currentTime });
    try {
      await store.createCard({ id: 'c_prog_done', title: 'In progress to done', column: 'ready' }, USER_ACTOR);
      await store.createCard({ id: 'c_rev_done', title: 'Review to done', column: 'ready' }, USER_ACTOR);
      await store.createCard({ id: 'c_prog_arch', title: 'In progress to archived', column: 'ready' }, USER_ACTOR);

      const claim1 = await store.claimCard(
        { card_id: 'c_prog_done', agent_id: 'w1', session_id: 's1', lease_ttl_seconds: 60 },
        agentActor('w1', 's1'),
      );
      const claim2 = await store.claimCard(
        { card_id: 'c_rev_done', agent_id: 'w2', session_id: 's2', lease_ttl_seconds: 60 },
        agentActor('w2', 's2'),
      );
      const rev2 = await store.requestReview(
        { card_id: 'c_rev_done', agent_id: 'w2', session_id: 's2', lease_token: claim2.lease_token },
        agentActor('w2', 's2'),
      );
      const claim3 = await store.claimCard(
        { card_id: 'c_prog_arch', agent_id: 'w3', session_id: 's3', lease_ttl_seconds: 60 },
        agentActor('w3', 's3'),
      );

      await store.updateCard({ id: 'c_prog_done', expected_version: claim1.version, column: 'done' }, USER_ACTOR);
      await store.updateCard({ id: 'c_rev_done', expected_version: rev2.version, column: 'done' }, USER_ACTOR);
      await store.updateCard({ id: 'c_prog_arch', expected_version: claim3.version, column: 'archived' }, USER_ACTOR);

      expect(await store.getActiveLease('c_prog_done')).toBeNull();
      expect(await store.getActiveLease('c_rev_done')).toBeNull();
      expect(await store.getActiveLease('c_prog_arch')).toBeNull();

      expect((await store.listLeases({ card_id: 'c_prog_done' }))[0]?.status).toBe('completed');
      expect((await store.listLeases({ card_id: 'c_rev_done' }))[0]?.status).toBe('completed');
      expect((await store.listLeases({ card_id: 'c_prog_arch' }))[0]?.status).toBe('released');

      const agentsBeforeSweep = await store.listAgents();
      for (const agentId of ['w1', 'w2', 'w3']) {
        const agent = agentsBeforeSweep.find((a) => a.id === agentId);
        expect(agent?.status).toBe('idle');
        expect(agent?.current_card_id).toBeNull();
      }

      // Advance past lease TTL and trigger both explicit and lazy sweeps
      currentTime = new Date('2026-12-19T05:05:00.000Z');
      const swept = await store.sweepExpiredLeases();
      expect(swept.expired_lease_ids).toEqual([]);
      expect(swept.requeued_card_ids).toEqual([]);

      await store.getBoardSnapshot({ include_done: true });
      expect((await store.getCardOrThrow('c_prog_done')).column).toBe('done');
      expect((await store.getCardOrThrow('c_prog_done')).reclaim_count).toBe(0);
      expect((await store.getCardOrThrow('c_rev_done')).column).toBe('done');
      expect((await store.getCardOrThrow('c_rev_done')).reclaim_count).toBe(0);
      expect((await store.getCardOrThrow('c_prog_arch')).column).toBe('archived');
      expect((await store.getCardOrThrow('c_prog_arch')).reclaim_count).toBe(0);
    } finally {
      await store.close();
    }
  });

  it('AGENT-03: sweepExpiredLeases marks expired leases on review/done cards without reverting to ready while reclaiming in_progress', async () => {
    let currentTime = new Date('2026-12-19T05:00:00.000Z');
    const store = new SqliteStore(':memory:', { now: () => currentTime });
    try {
      await store.createCard({ id: 'c_rev_exp', title: 'Review expired lease', column: 'ready' }, USER_ACTOR);
      await store.createCard({ id: 'c_done_exp', title: 'Done stale lease', column: 'ready' }, USER_ACTOR);
      await store.createCard({ id: 'c_prog_exp', title: 'In progress expired lease', column: 'ready' }, USER_ACTOR);

      const claimRev = await store.claimCard(
        { card_id: 'c_rev_exp', agent_id: 'w_rev', session_id: 's_rev', lease_ttl_seconds: 60 },
        agentActor('w_rev', 's_rev'),
      );
      await store.requestReview(
        { card_id: 'c_rev_exp', agent_id: 'w_rev', session_id: 's_rev', lease_token: claimRev.lease_token },
        agentActor('w_rev', 's_rev'),
      );

      const claimDone = await store.claimCard(
        { card_id: 'c_done_exp', agent_id: 'w_done', session_id: 's_done', lease_ttl_seconds: 60 },
        agentActor('w_done', 's_done'),
      );
      // Simulate a legacy/out-of-band done card that still has an active lease row
      const rawDb = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
      rawDb.prepare('UPDATE cards SET "column" = \'done\' WHERE id = ?').run('c_done_exp');

      const claimProg = await store.claimCard(
        { card_id: 'c_prog_exp', agent_id: 'w_prog', session_id: 's_prog', lease_ttl_seconds: 60 },
        agentActor('w_prog', 's_prog'),
      );

      currentTime = new Date('2026-12-19T05:05:00.000Z');
      const swept = await store.sweepExpiredLeases();

      expect(swept.expired_lease_ids.sort()).toEqual(
        [claimRev.lease_id, claimDone.lease_id, claimProg.lease_id].sort(),
      );
      expect(swept.requeued_card_ids).toEqual(['c_prog_exp']);
      expect(swept.dead_lettered_card_ids).toEqual([]);

      const revCard = await store.getCardOrThrow('c_rev_exp');
      expect(revCard.column).toBe('review');
      expect(revCard.reclaim_count).toBe(0);
      expect(await store.getActiveLease('c_rev_exp')).toBeNull();
      expect((await store.listLeases({ card_id: 'c_rev_exp' }))[0]?.status).toBe('expired');

      const doneCard = await store.getCardOrThrow('c_done_exp');
      expect(doneCard.column).toBe('done');
      expect(doneCard.reclaim_count).toBe(0);
      expect(await store.getActiveLease('c_done_exp')).toBeNull();
      expect((await store.listLeases({ card_id: 'c_done_exp' }))[0]?.status).toBe('expired');

      const progCard = await store.getCardOrThrow('c_prog_exp');
      expect(progCard.column).toBe('ready');
      expect(progCard.reclaim_count).toBe(1);
      expect(await store.getActiveLease('c_prog_exp')).toBeNull();
      expect((await store.listLeases({ card_id: 'c_prog_exp' }))[0]?.status).toBe('expired');

      const agents = await store.listAgents();
      for (const agentId of ['w_rev', 'w_done', 'w_prog']) {
        const agent = agents.find((a) => a.id === agentId);
        expect(agent?.status).toBe('idle');
        expect(agent?.current_card_id).toBeNull();
      }

      // Repeated sweeps must not loop or re-expire already-expired leases
      const sweptAgain = await store.sweepExpiredLeases();
      expect(sweptAgain.expired_lease_ids).toEqual([]);
      expect(sweptAgain.requeued_card_ids).toEqual([]);
    } finally {
      await store.close();
    }
  });
});
