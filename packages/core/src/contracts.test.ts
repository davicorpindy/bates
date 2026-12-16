import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ActorContextSchema,
  AgentIdentitySchema,
  AgentRoleSchema,
  ArtifactSchema,
  AvatarConfigSchema,
  BoardMetaSchema,
  BatesError,
  ClaimTaskInputSchema,
  HeartbeatInputSchema,
  CardDependencySchema,
  CardSchema,
  CardWorkSegmentSchema,
  DecisionSchema,
  DepartmentSchema,
  ERROR_CODES,
  ERROR_STATUS_CODES,
  EVENT_TYPES,
  EventRecordSchema,
  ExportHashRecordSchema,
  IdempotencyRecordSchema,
  LeaseSchema,
  MCP_TOOL_NAMES,
  MCP_TOOL_SCHEMAS,
  MIGRATIONS,
  ModelPolicySchema,
  PendingDecisionSummarySchema,
  ReceiptAttestationSchema,
  ReceiptSchema,
  ReceiptTrustPolicySchema,
  ReleaseSchema,
  RoomZoneSchema,
  SqliteStore,
  VERIFICATION_MODES,
  WorkStateSchema,
  applyMigrations,
  createBatesError,
  errors,
  isBatesError,
  type ActorContext,
  type Card,
} from './index.js';

const ISO_NOW = '2026-12-14T01:00:00.000Z';
const ISO_LATER = '2026-12-14T01:15:00.000Z';
const SAMPLE_SHA256 = 'a'.repeat(64);

describe('@bates/core errors', () => {
  it('defines all 16 error codes with canonical HTTP status codes', () => {
    expect(ERROR_CODES).toEqual([
      'NOT_FOUND',
      'VERSION_CONFLICT',
      'ALREADY_CLAIMED',
      'LEASE_EXPIRED',
      'LEASE_SUPERSEDED',
      'WIP_LIMIT_EXCEEDED',
      'DAG_CYCLE',
      'RECEIPT_REQUIRED',
      'RECEIPT_INVALID',
      'POLICY_DENIED',
      'POLICY_VIOLATION',
      'DECISION_APPROVAL_REQUIRED',
      'DEAD_LETTERED',
      'VALIDATION_ERROR',
      'UNAUTHORIZED',
      'FORBIDDEN_ORIGIN',
    ]);

    expect(ERROR_STATUS_CODES.NOT_FOUND).toBe(404);
    expect(ERROR_STATUS_CODES.VERSION_CONFLICT).toBe(412);
    expect(ERROR_STATUS_CODES.POLICY_VIOLATION).toBe(403);
    expect(ERROR_STATUS_CODES.DECISION_APPROVAL_REQUIRED).toBe(412);
    expect(ERROR_STATUS_CODES.ALREADY_CLAIMED).toBe(409);
    expect(ERROR_STATUS_CODES.LEASE_SUPERSEDED).toBe(409);
    expect(ERROR_STATUS_CODES.UNAUTHORIZED).toBe(401);
    expect(ERROR_STATUS_CODES.FORBIDDEN_ORIGIN).toBe(403);
  });

  it('constructs BatesError instances, serializes JSON, and guards types', () => {
    const err = createBatesError('LEASE_SUPERSEDED', 'Stale lease token 1', {
      details: { expected_token: 2, actual_token: 1 },
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(BatesError);
    expect(err.name).toBe('BatesError');
    expect(err.code).toBe('LEASE_SUPERSEDED');
    expect(err.statusCode).toBe(409);
    expect(err.details).toEqual({ expected_token: 2, actual_token: 1 });
    expect(err.toJSON()).toEqual({
      error: {
        code: 'LEASE_SUPERSEDED',
        message: 'Stale lease token 1',
        statusCode: 409,
        details: { expected_token: 2, actual_token: 1 },
      },
    });

    expect(isBatesError(err)).toBe(true);
    expect(
      isBatesError({
        name: 'BatesError',
        code: 'NOT_FOUND',
        statusCode: 404,
        message: 'missing',
      }),
    ).toBe(true);
    expect(isBatesError(new Error('plain'))).toBe(false);
    expect(isBatesError(null)).toBe(false);
    expect(isBatesError('oops')).toBe(false);

    expect(errors.notFound('Card missing').code).toBe('NOT_FOUND');
    expect(errors.versionConflict('Bad version').code).toBe('VERSION_CONFLICT');
    expect(errors.alreadyClaimed('Claimed').code).toBe('ALREADY_CLAIMED');
    expect(errors.leaseExpired('Expired').code).toBe('LEASE_EXPIRED');
    expect(errors.leaseSuperseded('Superseded').code).toBe('LEASE_SUPERSEDED');
    expect(errors.wipLimitExceeded('WIP').code).toBe('WIP_LIMIT_EXCEEDED');
    expect(errors.dagCycle('Cycle').code).toBe('DAG_CYCLE');
    expect(errors.receiptRequired('Receipt required').code).toBe('RECEIPT_REQUIRED');
    expect(errors.receiptInvalid('Invalid receipt').code).toBe('RECEIPT_INVALID');
    expect(errors.policyDenied('Denied').code).toBe('POLICY_DENIED');
    expect(errors.policyViolation('Violation').code).toBe('POLICY_VIOLATION');
    expect(errors.policyViolation('Violation').statusCode).toBe(403);
    expect(errors.decisionApprovalRequired('Approval required').code).toBe(
      'DECISION_APPROVAL_REQUIRED',
    );
    expect(errors.decisionApprovalRequired('Approval required').statusCode).toBe(412);
    expect(errors.deadLettered('Dead lettered').code).toBe('DEAD_LETTERED');
    expect(errors.validation('Validation').code).toBe('VALIDATION_ERROR');
    expect(errors.unauthorized('Unauthorized').code).toBe('UNAUTHORIZED');
    expect(errors.forbiddenOrigin('Bad origin').code).toBe('FORBIDDEN_ORIGIN');
  });
});

describe('@bates/core migrations & SQLite STRICT WAL invariants', () => {
  it('runs applyMigrations idempotently on :memory: and configures PRAGMAs', () => {
    const db = new DatabaseSync(':memory:');
    try {
      expect(MIGRATIONS.map((m) => m.id)).toContain('001_init');
      expect(MIGRATIONS.map((m) => m.id)).toContain('002_two_way_inbox');
      expect(MIGRATIONS.map((m) => m.id)).toContain('003_agent_role_harness');
      expect(MIGRATIONS.map((m) => m.id)).toContain('004_timing_summary_gate');
      expect(MIGRATIONS.map((m) => m.id)).toContain('005_receipt_verification_tiers');
      expect(MIGRATIONS.map((m) => m.id)).toContain('006_bates_kanvas_workflow');
      expect(VERIFICATION_MODES).toEqual([
        'verified',
        'verified_remote',
        'client_attested',
        'agent_asserted',
      ]);
      expect(
        ReceiptTrustPolicySchema.safeParse({
          allowed_modes: ['verified', 'client_attested'],
          require_verified_for_release: true,
        }).success,
      ).toBe(true);
      expect(
        ReceiptAttestationSchema.safeParse({
          mode: 'client_attested',
          branch: 'feat/t_087',
          commit_shas: ['0123456789abcdef'],
          diffstat: '1 file changed',
          verified_at: ISO_NOW,
          nonce: 'n_1',
          signature: 'sig_1',
        }).success,
      ).toBe(true);

      applyMigrations(db);
      applyMigrations(db);
      applyMigrations(db);

      const applied = db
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

      const fkRow = db.prepare('PRAGMA foreign_keys').get() as {
        foreign_keys: number;
      };
      expect(fkRow.foreign_keys).toBe(1);

      const busyRow = db.prepare('PRAGMA busy_timeout').get() as {
        timeout: number;
      };
      expect(busyRow.timeout).toBe(5000);

      const indexes = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'",
        )
        .all() as Array<{ name: string }>;
      const indexNames = new Set(indexes.map((i) => i.name));

      expect(indexNames.has('idx_cards_column_rank')).toBe(true);
      expect(indexNames.has('idx_leases_expires_at')).toBe(true);
      expect(indexNames.has('idx_leases_card_status')).toBe(true);
      expect(indexNames.has('idx_leases_one_active_per_card')).toBe(true);
      expect(indexNames.has('idx_events_seq')).toBe(true);
      expect(indexNames.has('idx_events_idempotency_key')).toBe(true);
      expect(indexNames.has('idx_card_work_segments_card')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('enforces WAL mode on file-backed SQLite databases', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureauhaus-wal-'));
    const dbPath = path.join(tmpDir, 'board.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      applyMigrations(db);
      const journalRow = db.prepare('PRAGMA journal_mode').get() as {
        journal_mode: string;
      };
      expect(journalRow.journal_mode.toLowerCase()).toBe('wal');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces STRICT, CHECK, FOREIGN KEY, and partial UNIQUE constraints', () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyMigrations(db);

      const insertCard = db.prepare(`
        INSERT INTO cards (id, title, "column", rank, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insertCard.run('c_1', 'First card', 'ready', 'a0', ISO_NOW, ISO_NOW);
      insertCard.run('c_2', 'Second card', 'ready', 'a1', ISO_NOW, ISO_NOW);

      // STRICT type enforcement rejects wrong primitive types
      expect(() =>
        db
          .prepare(
            'INSERT INTO cards (id, title, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run('c_bad_type', 'Bad', 'not-an-int', ISO_NOW, ISO_NOW),
      ).toThrow();

      // CHECK constraint rejects unknown column
      expect(() =>
        insertCard.run('c_bad_col', 'Bad col', 'nonexistent', 'a2', ISO_NOW, ISO_NOW),
      ).toThrow();

      // card_dependencies FK & self-loop CHECK & PK uniqueness
      const insertDep = db.prepare(
        'INSERT INTO card_dependencies (card_id, depends_on_id, created_at) VALUES (?, ?, ?)',
      );
      insertDep.run('c_2', 'c_1', ISO_NOW);
      expect(() => insertDep.run('c_2', 'c_1', ISO_NOW)).toThrow();
      expect(() => insertDep.run('c_1', 'c_1', ISO_NOW)).toThrow();
      expect(() => insertDep.run('c_2', 'missing_card', ISO_NOW)).toThrow();

      // Partial unique index prevents two active leases for the same card
      const insertLease = db.prepare(`
        INSERT INTO leases (
          id, card_id, agent_id, session_id, lease_token,
          lease_expires_at, last_heartbeat_at, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertLease.run('l_1', 'c_1', 'agent_1', 'sess_1', 1, ISO_LATER, ISO_NOW, 'active', ISO_NOW);
      expect(() =>
        insertLease.run(
          'l_2',
          'c_1',
          'agent_2',
          'sess_2',
          2,
          ISO_LATER,
          ISO_NOW,
          'active',
          ISO_NOW,
        ),
      ).toThrow();

      // Releasing first lease permits a new active lease with incremented lease_token
      db.prepare("UPDATE leases SET status = 'released' WHERE id = ?").run('l_1');
      insertLease.run('l_2', 'c_1', 'agent_2', 'sess_2', 2, ISO_LATER, ISO_NOW, 'active', ISO_NOW);

      // Events partial unique index enforces idempotency_key when non-null, permits multiple NULLs
      const insertEvent = db.prepare(`
        INSERT INTO events (
          id, event_type, entity_type, entity_id,
          actor_type, actor_id, idempotency_key, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertEvent.run(
        'ev_1',
        EVENT_TYPES.CARD_CREATED,
        'card',
        'c_1',
        'agent',
        'agent_1',
        null,
        '{}',
        ISO_NOW,
      );
      insertEvent.run(
        'ev_2',
        EVENT_TYPES.CARD_UPDATED,
        'card',
        'c_1',
        'agent',
        'agent_1',
        null,
        '{}',
        ISO_NOW,
      );
      insertEvent.run(
        'ev_3',
        EVENT_TYPES.CARD_CLAIMED,
        'card',
        'c_1',
        'agent',
        'agent_1',
        'idem_1',
        '{}',
        ISO_NOW,
      );
      expect(() =>
        insertEvent.run(
          'ev_4',
          EVENT_TYPES.CARD_CLAIMED,
          'card',
          'c_1',
          'agent',
          'agent_1',
          'idem_1',
          '{}',
          ISO_NOW,
        ),
      ).toThrow();
    } finally {
      db.close();
    }
  });
});

describe('@bates/core entity & MCP Zod schemas', () => {
  it('validates all canonical domain entity schemas and rejects malformed payloads', () => {
    const actor: ActorContext = ActorContextSchema.parse({
      actor_type: 'agent',
      actor_id: 'claude_1',
      agent_model: 'claude-opus',
      session_id: 'sess_1',
    });
    expect(actor.actor_type).toBe('agent');
    expect(
      ActorContextSchema.safeParse({ actor_type: 'robot', actor_id: 'x' }).success,
    ).toBe(false);

    const card: Card = CardSchema.parse({
      id: 't_001',
      title: 'Initialize monorepo',
      description: 'Setup workspace packages',
      column: 'ready',
      priority: 'P0',
      rank: 'a0',
      department: 'core',
      repo: '/Users/walter/Projects/bureauhaus',
      branch: 'main',
      worktree_path: null,
      pr_url: null,
      target_release: 'v0.1.0-dev',
      semver_bump: 'minor',
      version: 1,
      reclaim_count: 0,
      max_reclaims: 3,
      tags: ['wave-0', 'architecture'],
      metadata_json: '{"wave":"0"}',
      created_at: ISO_NOW,
      updated_at: ISO_NOW,
    });
    expect(card.column).toBe('ready');
    expect(
      CardSchema.safeParse({
        ...card,
        completion_summary: 'Shipped feature',
        started_at: ISO_NOW,
        completed_at: ISO_LATER,
        elapsed_ms: 900000,
        active_work_ms: 600000,
        waiting_ms: 300000,
      }).success,
    ).toBe(true);
    expect(WorkStateSchema.safeParse('working').success).toBe(true);
    expect(WorkStateSchema.safeParse('waiting_for_input').success).toBe(true);
    expect(WorkStateSchema.safeParse('paused').success).toBe(false);
    expect(
      CardWorkSegmentSchema.safeParse({
        id: 'seg_1',
        card_id: 't_001',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        lease_token: 1,
        kind: 'working',
        started_at: ISO_NOW,
        ended_at: ISO_LATER,
        note: '',
      }).success,
    ).toBe(true);
    expect(
      PendingDecisionSummarySchema.safeParse({
        id: 'dec_1',
        title: 'Gate decision',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'tests',
      }).success,
    ).toBe(true);
    expect(
      PendingDecisionSummarySchema.safeParse({
        id: 'dec_1',
        version: 2,
        title: 'Gate decision',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'tests',
      }).success,
    ).toBe(true);
    expect(
      PendingDecisionSummarySchema.safeParse({
        id: 'dec_1',
        version: 0,
        title: 'Gate decision',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'tests',
      }).success,
    ).toBe(false);
    expect(
      CardSchema.safeParse({ ...card, metadata_json: '{bad json' }).success,
    ).toBe(false);
    expect(CardSchema.safeParse({ ...card, version: 0 }).success).toBe(false);

    expect(
      CardDependencySchema.safeParse({
        card_id: 't_002',
        depends_on_id: 't_001',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      LeaseSchema.safeParse({
        id: 'lease_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        lease_token: 1,
        lease_expires_at: ISO_LATER,
        last_heartbeat_at: ISO_NOW,
        latest_artifact_id: null,
        status: 'active',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      LeaseSchema.safeParse({
        id: 'lease_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        session_id: 'sess_1',
        lease_token: 0,
        lease_expires_at: ISO_LATER,
        last_heartbeat_at: ISO_NOW,
        latest_artifact_id: null,
        status: 'active',
        created_at: ISO_NOW,
      }).success,
    ).toBe(false);

    expect(
      ReceiptSchema.safeParse({
        id: 'rcpt_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        lease_token: 1,
        branch: 'feat/t_002',
        commit_shas: ['0123456789abcdef'],
        diffstat: '5 files changed, 400 insertions(+)',
        test_command: 'npm run test:run',
        test_exit_code: 0,
        test_output_tail: 'All tests passed',
        artifact_ids: ['art_1'],
        verification_mode: 'verified',
        verification_details: { head_sha: '0123456789abcdef' },
        verified_at: ISO_NOW,
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      ReceiptSchema.safeParse({
        id: 'rcpt_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        lease_token: 1,
        branch: 'feat/t_002',
        commit_shas: ['0123456789abcdef'],
        diffstat: '',
        test_command: 'npm test',
        test_exit_code: 0,
        test_output_tail: '',
        artifact_ids: [],
        verification_mode: 'failed',
        verification_details: null,
        verified_at: null,
        created_at: ISO_NOW,
      }).success,
    ).toBe(false);

    expect(
      ArtifactSchema.safeParse({
        id: 'art_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        kind: 'screenshot',
        mime_type: 'image/png',
        sha256: SAMPLE_SHA256,
        byte_size: 2048,
        storage_path: 'artifacts/art_1.png',
        label: 'Smoke check',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);
    expect(
      ArtifactSchema.safeParse({
        id: 'art_1',
        card_id: 't_002',
        agent_id: 'agent_1',
        kind: 'screenshot',
        mime_type: 'image/png',
        sha256: 'not-sha256',
        byte_size: 2048,
        storage_path: 'artifacts/art_1.png',
        label: null,
        created_at: ISO_NOW,
      }).success,
    ).toBe(false);

    expect(
      EventRecordSchema.safeParse({
        seq: 1,
        id: 'ev_1',
        event_type: EVENT_TYPES.CARD_CREATED,
        entity_type: 'card',
        entity_id: 't_002',
        actor_type: 'agent',
        actor_id: 'agent_1',
        agent_model: 'gemini-3.1-pro',
        session_id: 'sess_1',
        idempotency_key: 'idem_create_1',
        before_json: null,
        after_json: '{"column":"ready"}',
        payload_json: '{}',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      DecisionSchema.safeParse({
        id: 'dec_1',
        title: 'Require tests before done',
        rationale: 'Prevent unverified completions',
        scope: 'global',
        scope_target: null,
        rule_kind: 'require',
        rule_key: 'tests-before-done',
        rule_value: 'true',
        status: 'active',
        conflicts_with_id: null,
        review_after: ISO_LATER,
        source_hash: SAMPLE_SHA256,
        proposed_by_actor_type: 'user',
        proposed_by_actor_id: 'operator',
        approved_by: 'operator',
        approved_at: ISO_NOW,
        version: 1,
        created_at: ISO_NOW,
        updated_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      ReleaseSchema.safeParse({
        id: 'rel_1',
        version: '0.1.0-dev',
        bump: 'minor',
        theme: 'Core engine & ops board',
        status: 'planned',
        changelog_md: '',
        confirmed_by: null,
        confirmed_at: null,
        tag_name: null,
        created_at: ISO_NOW,
        updated_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      ModelPolicySchema.safeParse({
        allowed_models: ['flash', 'pro'],
        default_model: 'flash',
        preferred_tier: 'cheap',
        require_tests_before_done: true,
      }).success,
    ).toBe(true);

    expect(
      RoomZoneSchema.safeParse({
        x: 0,
        y: 0,
        width: 12,
        height: 8,
        floor_style: 'slate_tile',
        sign_label: 'CORE',
      }).success,
    ).toBe(true);

    expect(
      DepartmentSchema.safeParse({
        id: 'core',
        name: 'Core',
        hue: '#2bb3a3',
        wip_limit: 4,
        model_policy_json: '{"default_model":"flash"}',
        budget_cap_usd: 25.5,
        room_zone_json: '{"x":0,"y":0,"width":12,"height":8}',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      AvatarConfigSchema.safeParse({
        skin: 'warm_2',
        hair: 'crop_fade',
        hair_color: '#1b1d24',
        outfit: 'studio_hoodie',
        accessory: 'glasses',
        badge: 'core',
      }).success,
    ).toBe(true);

    expect(AgentRoleSchema.safeParse('pm').success).toBe(true);
    expect(AgentRoleSchema.safeParse('subagent').success).toBe(true);
    expect(AgentRoleSchema.safeParse('worker').success).toBe(false);

    expect(
      AgentIdentitySchema.safeParse({
        id: 'agent_1',
        display_name: 'Flash Worker',
        department_id: 'core',
        seat_id: 'seat_core_1',
        avatar_seed: 'seed-agent-1',
        avatar_config_json:
          '{"skin":"warm_2","hair":"crop_fade","outfit":"studio_hoodie","accessory":"glasses","badge":"core"}',
        status: 'working',
        current_card_id: 't_002',
        latest_artifact_id: 'art_1',
        last_seen_at: ISO_NOW,
        role: 'subagent',
        harness: 'antigravity',
      }).success,
    ).toBe(true);

    expect(
      BoardMetaSchema.safeParse({
        id: 'default',
        name: 'Bureauhaus',
        description: 'Control plane board',
        config_json: '{}',
        created_at: ISO_NOW,
        updated_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      ExportHashRecordSchema.safeParse({
        rel_path: 'cards/t_002.md',
        sha256: SAMPLE_SHA256,
        entity_type: 'card',
        entity_id: 't_002',
        updated_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      IdempotencyRecordSchema.safeParse({
        idempotency_key: 'idem_1',
        tool_name: 'claim_task',
        actor_id: 'agent_1',
        request_hash: SAMPLE_SHA256,
        response_json: '{"lease_token":1}',
        created_at: ISO_NOW,
      }).success,
    ).toBe(true);
  });

  it('validates all 12 MCP tool input & output schemas and rejects invalid inputs', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(12);
    expect(Object.keys(MCP_TOOL_SCHEMAS)).toEqual([...MCP_TOOL_NAMES]);

    const validFixtures: Record<
      (typeof MCP_TOOL_NAMES)[number],
      { input: unknown; output: unknown; badInput: unknown }
    > = {
      board_snapshot: {
        input: { department: 'core', limit: 25, include_done: false },
        output: {
          counts: {
            backlog: 1,
            ready: 2,
            in_progress: 1,
            review: 0,
            blocked: 0,
            done: 3,
            archived: 0,
          },
          cards: [
            {
              id: 't_003',
              title: 'Implement SqliteStore',
              column: 'ready',
              priority: 'P0',
              rank: 'a0',
              department: 'core',
              repo: 'bureauhaus',
              target_release: 'v0.1.0-dev',
              semver_bump: 'minor',
              version: 1,
              blocked_by: [],
              active_lease_agent_id: null,
            },
          ],
          ready_count: 2,
          active_agents: [
            {
              id: 'agent_1',
              display_name: 'Worker 1',
              department_id: 'core',
              status: 'working',
              current_card_id: 't_002',
            },
          ],
          latest_event_seq: 12,
          truncated: false,
        },
        badInput: { limit: 0 },
      },
      next_task: {
        input: { agent_id: 'agent_1', department: 'core', limit: 3 },
        output: {
          candidates: [
            {
              id: 't_003',
              title: 'Implement SqliteStore',
              description: 'SQLite WAL store',
              column: 'ready',
              priority: 'P0',
              rank: 'a0',
              department: 'core',
              repo: 'bureauhaus',
              branch: null,
              worktree_path: null,
              target_release: 'v0.1.0-dev',
              semver_bump: 'minor',
              version: 1,
              tags: ['wave-1'],
              depends_on: ['t_002'],
            },
          ],
          total_ready: 1,
          wip_status: { current: 0, limit: 1, exceeded: false },
        },
        badInput: { agent_id: '' },
      },
      claim_task: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_ttl_seconds: 600,
          idempotency_key: 'idem_claim_1',
        },
        output: {
          card_id: 't_003',
          lease_id: 'lease_1',
          lease_token: 1,
          lease_expires_at: ISO_LATER,
          version: 2,
          column: 'in_progress',
          reclaim_count: 0,
          worktree_path: null,
          branch: null,
          event_seq: 14,
        },
        badInput: { card_id: 't_003', agent_id: 'agent_1', lease_ttl_seconds: 5 },
      },
      heartbeat: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          latest_artifact_id: 'art_1',
        },
        output: {
          card_id: 't_003',
          lease_id: 'lease_1',
          lease_token: 1,
          lease_expires_at: ISO_LATER,
          last_heartbeat_at: ISO_NOW,
          latest_artifact_id: 'art_1',
          event_seq: 15,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 0,
        },
      },
      post_progress: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          summary: 'Implemented claimCard CAS query',
          percent_complete: 60,
        },
        output: {
          card_id: 't_003',
          lease_token: 1,
          event_id: 'ev_16',
          event_seq: 16,
          latest_artifact_id: null,
          created_at: ISO_NOW,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          summary: '',
        },
      },
      comment: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          body: 'Checking WAL locking edge case',
          kind: 'note',
        },
        output: {
          card_id: 't_003',
          event_id: 'ev_17',
          event_seq: 17,
          created_at: ISO_NOW,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          body: '',
        },
      },
      request_review: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          summary: 'Ready for review',
        },
        output: {
          card_id: 't_003',
          column: 'review',
          version: 3,
          lease_token: 1,
          receipt_id: null,
          event_seq: 18,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
        },
      },
      complete_task: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          receipt: {
            branch: 'feat/t_003',
            commit_shas: ['abcdef123456'],
            test_command: 'npm run test:run',
            test_exit_code: 0,
            test_output_tail: '12 passed',
          },
        },
        output: {
          card_id: 't_003',
          column: 'done',
          version: 4,
          receipt: {
            id: 'rcpt_1',
            card_id: 't_003',
            agent_id: 'agent_1',
            lease_token: 1,
            branch: 'feat/t_003',
            commit_shas: ['abcdef123456'],
            diffstat: '2 files changed',
            test_command: 'npm run test:run',
            test_exit_code: 0,
            test_output_tail: '12 passed',
            artifact_ids: [],
            verification_mode: 'verified',
            verification_details: { verified_commits: ['abcdef123456'] },
            verified_at: ISO_NOW,
            created_at: ISO_NOW,
          },
          lease_status: 'completed',
          event_seq: 19,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          receipt: {
            branch: 'feat/t_003',
            commit_shas: [],
            test_command: 'npm run test:run',
            test_exit_code: 0,
          },
        },
      },
      release_task: {
        input: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          target_column: 'ready',
          reason: 'Switching focus',
        },
        output: {
          card_id: 't_003',
          column: 'ready',
          version: 3,
          lease_status: 'released',
          event_seq: 20,
        },
        badInput: {
          card_id: 't_003',
          agent_id: 'agent_1',
          session_id: 'sess_1',
          lease_token: 1,
          target_column: 'done',
        },
      },
      create_task: {
        input: {
          agent_id: 'agent_1',
          session_id: 'sess_1',
          title: 'Add lease sweeper test',
          priority: 'P1',
          depends_on: ['t_003'],
          tags: ['tests'],
        },
        output: {
          card: {
            id: 't_003a',
            title: 'Add lease sweeper test',
            description: '',
            column: 'ready',
            priority: 'P1',
            rank: 'a1',
            department: null,
            repo: null,
            branch: null,
            worktree_path: null,
            pr_url: null,
            target_release: null,
            semver_bump: 'none',
            version: 1,
            reclaim_count: 0,
            max_reclaims: 3,
            tags: ['tests'],
            metadata_json: '{}',
            created_at: ISO_NOW,
            updated_at: ISO_NOW,
          },
          depends_on: ['t_003'],
          event_seq: 21,
        },
        badInput: { agent_id: 'agent_1', session_id: 'sess_1', title: '' },
      },
      propose_decision: {
        input: {
          agent_id: 'agent_1',
          session_id: 'sess_1',
          title: 'Require tests before done',
          rationale: 'Quality gate',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'tests-before-done',
          rule_value: 'true',
        },
        output: {
          decision: {
            id: 'dec_1',
            title: 'Require tests before done',
            rationale: 'Quality gate',
            scope: 'global',
            scope_target: null,
            rule_kind: 'require',
            rule_key: 'tests-before-done',
            rule_value: 'true',
            status: 'proposed',
            conflicts_with_id: null,
            review_after: null,
            source_hash: null,
            proposed_by_actor_type: 'agent',
            proposed_by_actor_id: 'agent_1',
            approved_by: null,
            approved_at: null,
            version: 1,
            created_at: ISO_NOW,
            updated_at: ISO_NOW,
          },
          conflicts_with: null,
          conflict_card_id: null,
          event_seq: 22,
        },
        badInput: {
          agent_id: 'agent_1',
          session_id: 'sess_1',
          title: 'Bad scope',
          rationale: 'x',
          scope: 'team',
          rule_kind: 'require',
          rule_key: 'k',
          rule_value: 'v',
        },
      },
      get_policy: {
        input: { department: 'core', max_tokens: 1024 },
        output: {
          rules: [
            {
              id: 'dec_1',
              title: 'Require tests before done',
              scope: 'global',
              scope_target: null,
              rule_kind: 'require',
              rule_key: 'tests-before-done',
              rule_value: 'true',
              status: 'active',
              review_after: null,
            },
          ],
          source_hash: SAMPLE_SHA256,
          truncated: false,
        },
        badInput: { max_tokens: 10 },
      },
    };

    for (const toolName of MCP_TOOL_NAMES) {
      const pair = MCP_TOOL_SCHEMAS[toolName];
      const fixture = validFixtures[toolName];
      expect(pair.input.safeParse(fixture.input).success).toBe(true);
      expect(pair.output.safeParse(fixture.output).success).toBe(true);
      expect(pair.input.safeParse(fixture.badInput).success).toBe(false);
    }
  });

  it('includes decision version on getBoardSnapshot() pending_decisions', async () => {
    const store = new SqliteStore(':memory:');
    try {
      const actor: ActorContext = {
        actor_type: 'agent',
        actor_id: 'pm-lead',
        session_id: 'sess_snap',
      };
      const proposed = await store.proposeDecision(
        {
          id: 'dec_snap_v1',
          title: 'Require build check',
          rationale: 'Verify build before handoff.',
          scope: 'global',
          rule_kind: 'require',
          rule_key: 'build_check',
          rule_value: 'true',
        },
        actor,
      );

      const snapshot = await store.getBoardSnapshot();
      expect(snapshot.pending_decisions).toEqual([
        {
          id: 'dec_snap_v1',
          version: proposed.decision.version,
          title: 'Require build check',
          scope: 'global',
          scope_target: null,
          status: 'proposed',
          rule_kind: 'require',
          rule_key: 'build_check',
        },
      ]);
    } finally {
      await store.close();
    }
  });

  it('validates optional display_name on ClaimTaskInputSchema and HeartbeatInputSchema (fail closed)', () => {
    const validClaim = ClaimTaskInputSchema.safeParse({
      card_id: 'c_1',
      agent_id: 'core-engineer',
      session_id: 'sess_1',
      display_name: '  Maya  ',
    });
    expect(validClaim.success).toBe(true);
    if (validClaim.success) {
      expect(validClaim.data.display_name).toBe('Maya');
    }

    const validHeartbeat = HeartbeatInputSchema.safeParse({
      card_id: 'c_1',
      agent_id: 'core-engineer',
      session_id: 'sess_1',
      lease_token: 1,
      display_name: 'Jean-Luc',
    });
    expect(validHeartbeat.success).toBe(true);

    const invalidNames = [
      '',
      '   ',
      'a'.repeat(29),
      'Ada\n',
      'Ada\x00Bob',
      '12345',
      'ada/core',
      'ada\\core',
      'core-engineer',
      'CORE_ENGINEER',
      'Core Engineer',
      'worker-1',
      'agent',
    ];

    for (const bad of invalidNames) {
      expect(
        ClaimTaskInputSchema.safeParse({
          card_id: 'c_1',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          display_name: bad,
        }).success,
      ).toBe(false);
      expect(
        HeartbeatInputSchema.safeParse({
          card_id: 'c_1',
          agent_id: 'core-engineer',
          session_id: 'sess_1',
          lease_token: 1,
          display_name: bad,
        }).success,
      ).toBe(false);
    }
  });
});
