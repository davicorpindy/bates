import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord } from '@bureauhaus/core';
import {
  type BoardCardView,
  cardToView,
  extractCardReviewDecision,
  releaseCardLease,
  submitCardReview,
} from '../api/client.js';
import { ActivityLog } from './ActivityLog.js';
import { CardModal } from './CardModal.js';
import { resolveDisplayName, resolveRoleLabel } from '../studio/identity.js';

function makeCardView(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: 't_095',
    title: 'Human review approve/deny UI',
    description: 'Wire approve & deny controls in CardModal and OpsBoard.',
    column: 'review',
    priority: 'P1',
    rank: '000010',
    department: 'art',
    repo: 'bureauhaus',
    branch: 'feat/t_095-review-approve-deny-ui',
    worktree_path: '.worktrees/t_095',
    pr_url: null,
    target_release: 'v0.12.0',
    semver_bump: 'minor',
    version: 4,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['ui', 'review'],
    metadata_json: '{}',
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T01:00:00.000Z',
  });
  return {
    ...base,
    ...overrides,
  };
}

describe('extractCardReviewDecision', () => {
  it('parses valid review_decision metadata and rejects missing or malformed inputs', () => {
    const validCard = makeCardView({
      metadata_json: JSON.stringify({
        review_decision: {
          verdict: 'approved',
          reviewer_id: 'local-operator',
          note: 'Ready to merge',
          decided_at: '2026-12-15T12:00:00.000Z',
          event_seq: 42,
        },
      }),
    });
    expect(extractCardReviewDecision(validCard)).toEqual({
      verdict: 'approved',
      reviewer_id: 'local-operator',
      note: 'Ready to merge',
      decided_at: '2026-12-15T12:00:00.000Z',
      event_seq: 42,
    });

    expect(extractCardReviewDecision(makeCardView({ metadata_json: '{}' }))).toBeNull();
    expect(extractCardReviewDecision({ metadata_json: '{bad json' })).toBeNull();
    expect(
      extractCardReviewDecision({
        metadata_json: JSON.stringify({
          review_decision: {
            verdict: 'unknown',
            reviewer_id: 'local-operator',
            note: null,
            decided_at: '2026-12-15T12:00:00.000Z',
            event_seq: 1,
          },
        }),
      }),
    ).toBeNull();
    expect(
      extractCardReviewDecision({
        metadata_json: JSON.stringify({
          review_decision: {
            verdict: 'denied',
            reviewer_id: 'local-operator',
            note: null,
            decided_at: '2026-12-15T12:00:00.000Z',
            event_seq: 0,
          },
        }),
      }),
    ).toBeNull();
  });
});

describe('CardModal Human Review panel & denied sync banner', () => {
  it('renders Human Review panel with Awaiting Review, Approve, and Deny on review cards', () => {
    const reviewCard = makeCardView({ column: 'review' });
    const markup = renderToStaticMarkup(
      createElement(CardModal, {
        card: reviewCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: Date.parse('2026-12-15T12:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(markup).toContain('Human Review');
    expect(markup).toContain('Awaiting Review');
    expect(markup).toContain('Approve');
    expect(markup).toContain('Deny');
    expect(markup).toContain(
      'Optional approval note or reason for denial (sent directly to agent inbox)...',
    );
  });

  it('renders Approved — Surfaced to Agent badge with reviewer and note when approved', () => {
    const approvedCard = makeCardView({
      column: 'review',
      review_verdict: 'approved',
      metadata_json: JSON.stringify({
        review_decision: {
          verdict: 'approved',
          reviewer_id: 'alice-pm',
          note: 'All checks verified',
          decided_at: '2026-12-15T18:30:00.000Z',
          event_seq: 55,
        },
      }),
    });
    const markup = renderToStaticMarkup(
      createElement(CardModal, {
        card: approvedCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: Date.parse('2026-12-15T19:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(markup).toContain('Approved — Surfaced to Agent');
    expect(markup).toContain('alice-pm');
    expect(markup).toContain('All checks verified');
  });

  it('renders Review Denied — Waiting for Agent Sync banner on ready and in_progress cards needing sync', () => {
    const deniedMetadata = JSON.stringify({
      review_decision: {
        verdict: 'denied',
        reviewer_id: 'bob-reviewer',
        note: 'Add regression test for 412 OCC conflict',
        decided_at: '2026-12-15T18:45:00.000Z',
        event_seq: 60,
      },
    });

    for (const column of ['ready', 'in_progress'] as const) {
      const card = makeCardView({
        column,
        review_verdict: 'denied',
        needs_agent_sync: true,
        metadata_json: deniedMetadata,
      });
      const markup = renderToStaticMarkup(
        createElement(CardModal, {
          card,
          receipts: [],
          artifacts: [],
          apiBaseUrl: '',
          isPreviewMode: false,
          nowMs: Date.parse('2026-12-15T19:00:00.000Z'),
          onClose: () => undefined,
          onMoveColumn: () => undefined,
        }),
      );

      expect(markup).toContain('Review Denied — Waiting for Agent Sync');
      expect(markup).toContain('bob-reviewer');
      expect(markup).toContain('Add regression test for 412 OCC conflict');
      expect(markup).not.toContain('data-testid="card-human-review-panel"');
    }

    const syncedCard = makeCardView({
      column: 'in_progress',
      needs_agent_sync: false,
      metadata_json: deniedMetadata,
    });
    const syncedMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: syncedCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: Date.parse('2026-12-15T19:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(syncedMarkup).not.toContain('Review Denied — Waiting for Agent Sync');
  });
});

describe('submitCardReview HTTP contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends POST /api/cards/:id/review with Authorization, X-Bureauhaus-Project, and JSON body', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockCard = makeCardView({ version: 5, review_verdict: 'approved' });
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          card: mockCard,
          verdict: 'approved',
          comment: {
            id: 'cmt_rev_1',
            card_id: 't_095',
            author_type: 'user',
            author_id: 'local-operator',
            body: '[APPROVED] Looks solid',
            kind: 'review_note',
            event_seq: 99,
            created_at: '2026-12-15T19:10:00.000Z',
          },
          event_seq: 100,
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const response = await submitCardReview(
      'http://127.0.0.1:4242/',
      't_095',
      {
        decision: 'approve',
        note: 'Looks solid',
        expected_version: 4,
      },
      'secret-token-123',
      'proj_alpha',
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(capturedUrl).toBe(
      'http://127.0.0.1:4242/api/cards/t_095/review?project=proj_alpha',
    );
    expect(capturedInit?.method).toBe('POST');

    const headers = new Headers(capturedInit?.headers);
    expect(headers.get('Authorization')).toBe('Bearer secret-token-123');
    expect(headers.get('X-Bureauhaus-Project')).toBe('proj_alpha');
    expect(headers.get('Content-Type')).toBe('application/json');

    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      decision: 'approve',
      note: 'Looks solid',
      expected_version: 4,
      actor: {
        actor_type: 'user',
        actor_id: 'local-operator',
      },
    });
    expect(response.verdict).toBe('approved');
    expect(response.event_seq).toBe(100);
    expect(response.card.id).toBe('t_095');
  });
});

describe('ActivityLog review event rendering', () => {
  it('renders distinct REVIEW APPROVED and REVIEW DENIED badges', () => {
    const events: EventRecord[] = [
      {
        seq: 102,
        id: 'evt_rev_approved',
        event_type: 'card.review_approved',
        entity_type: 'card',
        entity_id: 't_095',
        actor_type: 'user',
        actor_id: 'local-operator',
        agent_model: null,
        session_id: null,
        idempotency_key: null,
        before_json: null,
        after_json: null,
        payload_json: JSON.stringify({
          verdict: 'approved',
          note: 'Ship ready',
        }),
        created_at: '2026-12-15T19:15:00.000Z',
      },
      {
        seq: 101,
        id: 'evt_rev_denied',
        event_type: 'card.review_denied',
        entity_type: 'card',
        entity_id: 't_094',
        actor_type: 'user',
        actor_id: 'local-operator',
        agent_model: null,
        session_id: null,
        idempotency_key: null,
        before_json: JSON.stringify({ column: 'review', version: 2 }),
        after_json: JSON.stringify({ column: 'in_progress', version: 3 }),
        payload_json: JSON.stringify({
          verdict: 'denied',
          note: 'Fix edge case',
        }),
        created_at: '2026-12-15T19:14:00.000Z',
      },
    ];

    const markup = renderToStaticMarkup(
      createElement(ActivityLog, {
        events,
        connectionMode: 'live',
        latestEventSeq: 102,
        collapsed: false,
        onToggleCollapse: () => undefined,
        onSelectCardId: () => undefined,
      }),
    );

    expect(markup).toContain('REVIEW APPROVED');
    expect(markup).toContain('Approved t_095: Ship ready');
    expect(markup).toContain('REVIEW DENIED');
    expect(markup).toContain('Denied t_094: Fix edge case');
    expect(markup).toContain('review → in_progress');

    const agentEvent: EventRecord = {
      seq: 103,
      id: 'evt_agent_claim',
      event_type: 'card.claimed',
      entity_type: 'card',
      entity_id: 't_095',
      actor_type: 'agent',
      actor_id: 'core-engineer',
      agent_model: 'flash',
      session_id: 'sess_agent_1',
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: '{}',
      created_at: '2026-12-15T19:16:00.000Z',
    };
    const agentMarkup = renderToStaticMarkup(
      createElement(ActivityLog, {
        events: [agentEvent],
        agentNames: new Map([['core-engineer', 'Ada']]),
        connectionMode: 'live',
        latestEventSeq: 103,
        collapsed: false,
        onToggleCollapse: () => undefined,
        onSelectCardId: () => undefined,
      }),
    );
    expect(agentMarkup).toContain('title="Ada · Core Engineer"');
  });
});

describe('CardModal Release Lease action & releaseCardLease HTTP contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders Release Lease button when a lease or active_lease_agent_id is present and hides it in preview mode or when unleased', () => {
    const leasedCard = makeCardView({
      column: 'in_progress',
      active_lease_agent_id: 'core-engineer',
      lease: {
        id: 'lease_t097_1',
        card_id: 't_095',
        agent_id: 'core-engineer',
        session_id: 'sess_1',
        lease_token: 9,
        status: 'active',
        created_at: '2026-12-15T11:30:00.000Z',
        lease_expires_at: '2026-12-15T12:30:00.000Z',
        last_heartbeat_at: '2026-12-15T11:45:00.000Z',
        latest_artifact_id: null,
      },
    });
    const leasedMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: leasedCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: Date.parse('2026-12-15T12:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(leasedMarkup).toContain('data-testid="card-release-lease-btn"');
    expect(leasedMarkup).toContain('Release Lease');

    const previewMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: leasedCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-15T12:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(previewMarkup).not.toContain('data-testid="card-release-lease-btn"');

    const unleasedCard = makeCardView({
      column: 'ready',
      active_lease_agent_id: null,
      lease: null,
    });
    const unleasedMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: unleasedCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: Date.parse('2026-12-15T12:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(unleasedMarkup).not.toContain('data-testid="card-release-lease-btn"');
  });

  it('sends POST /api/cards/:id/release with Authorization, X-Bureauhaus-Project, and JSON body', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          card_id: 't_097',
          column: 'ready',
          version: 6,
          lease_token: 12,
          event_seq: 145,
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const response = await releaseCardLease(
      'http://127.0.0.1:4242/',
      't_097',
      {
        target_column: 'ready',
        reason: 'Operator released lease from Ops Board',
        expected_version: 5,
      },
      'secret-token-456',
      'proj_beta',
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(capturedUrl).toBe(
      'http://127.0.0.1:4242/api/cards/t_097/release?project=proj_beta',
    );
    expect(capturedInit?.method).toBe('POST');

    const headers = new Headers(capturedInit?.headers);
    expect(headers.get('Authorization')).toBe('Bearer secret-token-456');
    expect(headers.get('X-Bureauhaus-Project')).toBe('proj_beta');
    expect(headers.get('Content-Type')).toBe('application/json');

    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      target_column: 'ready',
      reason: 'Operator released lease from Ops Board',
      expected_version: 5,
      actor: {
        actor_type: 'user',
        actor_id: 'local-operator',
      },
    });
    expect(response).toEqual({
      card_id: 't_097',
      column: 'ready',
      version: 6,
      lease_token: 12,
      event_seq: 145,
    });
  });
});

describe('CardModal Progress Timeline & ActivityLog heartbeat collapsing', () => {
  it('renders Progress Timeline in CardModal only when history exists, showing agent display name and system tags', () => {
    const card = makeCardView({
      column: 'in_progress',
      active_lease_agent_id: 'claude-sonnet-4',
    });
    const agentNames = new Map([['claude-sonnet-4', 'Juno']]);

    const withoutProgressMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card,
        agentNames,
        receipts: [],
        artifacts: [],
        apiBaseUrl: 'http://127.0.0.1:4242',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-15T19:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(withoutProgressMarkup).not.toContain('Progress Timeline');

    const withProgressMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card,
        agentNames,
        receipts: [],
        artifacts: [],
        apiBaseUrl: 'http://127.0.0.1:4242',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-15T19:00:00.000Z'),
        progress: {
          summary: 'Verified web build',
          percent: 90,
          at: '2026-12-15T18:59:30.000Z',
          source: 'system',
          history: [
            {
              summary: 'Verified web build',
              percent: 90,
              at: '2026-12-15T18:59:30.000Z',
              source: 'system',
            },
            {
              summary: 'Wired timeline UI',
              percent: 65,
              at: '2026-12-15T18:55:10.000Z',
              source: 'agent',
            },
          ],
        },
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(withProgressMarkup).toContain('Progress Timeline');
    expect(withProgressMarkup).toContain('Verified web build');
    expect(withProgressMarkup).toContain('90%');
    expect(withProgressMarkup).toContain('system');
    expect(withProgressMarkup).toContain('Wired timeline UI');
    expect(withProgressMarkup).toContain('65%');
    expect(withProgressMarkup).toContain('Juno');
    expect(withProgressMarkup).toContain('2026-12-15 18:59:30');
  });

  it('shows percent_complete on card.progress rows and collapses consecutive plain heartbeats per agent+card while preserving progress notes', () => {
    const makeEvt = (
      seq: number,
      eventType: string,
      actorId: string,
      entityId: string,
      createdAt: string,
      payload: Record<string, unknown>,
    ): EventRecord => ({
      seq,
      id: `evt_${String(seq)}`,
      event_type: eventType,
      entity_type: 'card',
      entity_id: entityId,
      actor_type: 'agent',
      actor_id: actorId,
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: JSON.stringify(payload),
      created_at: createdAt,
    });

    const events: EventRecord[] = [
      makeEvt(210, 'card.progress', 'agent-a', 't_104', '2026-12-15T19:10:00.000Z', {
        summary: 'Timeline wired',
        percent_complete: 75,
      }),
      makeEvt(209, 'card.heartbeat', 'agent-a', 't_104', '2026-12-15T19:09:00.000Z', {
        lease_token: 1,
      }),
      makeEvt(208, 'card.heartbeat', 'agent-a', 't_104', '2026-12-15T19:08:00.000Z', {
        lease_token: 1,
      }),
      makeEvt(207, 'card.heartbeat', 'agent-a', 't_104', '2026-12-15T19:07:00.000Z', {
        lease_token: 1,
      }),
      makeEvt(206, 'card.heartbeat', 'agent-a', 't_104', '2026-12-15T19:06:00.000Z', {
        progress_note: 'Checking CSS transitions',
        lease_token: 1,
      }),
      makeEvt(205, 'card.heartbeat', 'agent-b', 't_104', '2026-12-15T19:05:00.000Z', {
        lease_token: 2,
      }),
    ];

    const markup = renderToStaticMarkup(
      createElement(ActivityLog, {
        events,
        connectionMode: 'live',
        latestEventSeq: 210,
        collapsed: false,
        onToggleCollapse: () => undefined,
        onSelectCardId: () => undefined,
      }),
    );

    expect(markup).toContain('Timeline wired');
    expect(markup).toContain('75%');
    expect(markup).toContain('heartbeat ×3');
    expect(markup).toContain('dateTime="2026-12-15T19:09:00.000Z"');
    expect(markup).not.toContain('dateTime="2026-12-15T19:08:00.000Z"');
    expect(markup).not.toContain('dateTime="2026-12-15T19:07:00.000Z"');
    expect(markup).toContain('Checking CSS transitions');
    const agentBName = resolveDisplayName('agent-b', 'agent-b');
    expect(markup).toContain(`title="${agentBName} · ${resolveRoleLabel('agent-b')}"`);
    expect(markup).toContain('dateTime="2026-12-15T19:05:00.000Z"');
  });
});
