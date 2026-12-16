import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { EventRecord, Receipt } from '@bates/core';
import {
  App,
  applySseEventPreservingGovernance,
  extractDecisionTitleFromEvent,
} from './App.js';
import { CardModal, NewCardModal } from './components/CardModal.js';
import { DecisionsBoard } from './components/DecisionsBoard.js';
import { formatDecisionAlertToast } from './components/GovernanceBanner.js';
import { OpsBoard, shouldCelebrateCardDone } from './components/OpsBoard.js';
import { detectTransitionCelebrationKeys } from './components/dither-engine.js';
import { PixelStudio } from './components/PixelStudio.js';
import { ReleaseTrain } from './components/ReleaseTrain.js';
import {
  OPS_BOARD_COLUMNS,
  CARD_STATES,
  PROGRESS_COLD_MS,
  PROGRESS_PULSE_MS,
  PROGRESS_STALE_MS,
  latestAgentProgress,
  applySseEventToSnapshot,
  buildOccMovePayload,
  cardToView,
  computeLeaseCountdown,
  computeNextRankForColumn,
  createDemoBoardData,
  filterCards,
  formatCompactAge,
  formatReceiptBadge,
  getVerificationTierMeta,
  groupCardsByColumn,
  hasServerOrUiMismatch,
  hasServerVersionMismatch,
  isCardReadyAndUnclaimed,
  parseSseHello,
  parseSseHelloVersion,
  progressFreshness,
  summarizeEventTransition,
} from './api/client.js';

describe('Ops Board pure state & projection helpers', () => {
  it('links friendly names with the claimed card and current progress', () => {
    const nowMs = 1_700_000_000_000;
    const { cards, agents, events } = createDemoBoardData(nowMs);
    const agentNames = new Map([['claude-sonnet-4', 'Juno']]);
    const markup = renderToStaticMarkup(createElement(OpsBoard, {
      cards, agents, events, agentNames, nowMs, movingCardId: null,
      onSelectCard: () => undefined, onMoveCard: () => undefined, onOpenNewCard: () => undefined,
    }));
    expect(markup).toContain('Juno · UI-01');
    expect(markup).toContain('Juno · Agent');
    expect(markup).toContain('85%');
    expect(markup).toContain('Mounted monospace ReceiptInspector');
    expect(filterCards(cards, { query: 'juno', department: null, agentNames }).map(c => c.id)).toEqual(['t_007']);
  });

  it('renders role subtitles in Studio inspector and ActivityLog tooltips without numeric suffixes', () => {
    const nowMs = 1_700_000_000_000;
    const demo = createDemoBoardData(nowMs);
    const coreSnapshot = {
      ...demo.snapshot,
      active_agents: [
        {
          id: 'core-engineer',
          display_name: 'core-engineer',
          department_id: 'core',
          status: 'working' as const,
          current_card_id: null,
          role: 'subagent' as const,
          harness: 'antigravity',
        },
      ],
    };
    const studioMarkup = renderToStaticMarkup(
      createElement(PixelStudio, {
        snapshot: coreSnapshot,
        agents: [
          {
            id: 'core-engineer',
            display_name: 'core-engineer',
            department_id: 'core',
            seat_id: null,
            avatar_seed: 'ada-core',
            avatar_config_json: '{}',
            status: 'working',
            current_card_id: null,
            latest_artifact_id: null,
            last_seen_at: new Date(nowMs).toISOString(),
            role: 'subagent',
            harness: 'antigravity',
          },
        ],
        cards: [],
        nowMs,
      }),
    );
    expect(studioMarkup).toContain('Ada · Core Engineer');
  });

  it('rejects updates from another agent or prior lease and accepts heartbeat notes', () => {
    const { cards, events } = createDemoBoardData(1_700_000_000_000);
    const event = events.find(e => e.event_type === 'card.progress')!;
    expect(latestAgentProgress(cards, [{ ...event, actor_id: 'other' }]).size).toBe(0);
    expect(latestAgentProgress(cards, [event, { ...event, seq: 49, event_type: 'card.claimed' }]).size).toBe(0);
    const heartbeat = { ...event, seq: 50, event_type: 'card.heartbeat',
      payload_json: JSON.stringify({ progress_note: 'Checking canvas', lease_token: 7 }) };
    expect(latestAgentProgress(cards, [event, heartbeat]).get(event.entity_id)?.summary).toBe('Checking canvas');
  });

  it('filters cards by search query, department, and priority', () => {
    const state = createDemoBoardData(1_700_000_000_000);

    const artOnly = filterCards(state.cards, {
      query: '',
      department: 'art',
    });
    expect(artOnly.length).toBeGreaterThan(0);
    expect(artOnly.every((c) => c.department === 'art')).toBe(true);

    const byBranchOrTag = filterCards(state.cards, {
      query: 'feat/t006',
      department: null,
    });
    expect(byBranchOrTag.map((c) => c.id)).toEqual(['t_006']);

    const byAgentAndPriority = filterCards(state.cards, {
      query: 'codex-mini',
      department: 'core',
      priority: 'P1',
    });
    expect(byAgentAndPriority.map((c) => c.id)).toEqual(['t_009']);

    const readyUnclaimed = state.cards.filter((c) => isCardReadyAndUnclaimed(c));
    expect(readyUnclaimed.map((c) => c.id)).toEqual(['t_011', 't_012']);
  });

  it('computes lease countdowns with urgent threshold and expired state', () => {
    const baseMs = 1_700_000_000_000;

    const healthy = computeLeaseCountdown(
      new Date(baseMs + 605_000).toISOString(),
      baseMs,
    );
    expect(healthy).toEqual({
      remainingMs: 605_000,
      expired: false,
      urgent: false,
      label: '10:05',
    });

    const urgent = computeLeaseCountdown(
      new Date(baseMs + 90_000).toISOString(),
      baseMs,
    );
    expect(urgent.expired).toBe(false);
    expect(urgent.urgent).toBe(true);
    expect(urgent.label).toBe('01:30');

    const multiHour = computeLeaseCountdown(
      new Date(baseMs + 3_665_000).toISOString(),
      baseMs,
    );
    expect(multiHour.label).toBe('1:01:05');

    const expired = computeLeaseCountdown(
      new Date(baseMs - 1_000).toISOString(),
      baseMs,
    );
    expect(expired).toEqual({
      remainingMs: 0,
      expired: true,
      urgent: true,
      label: 'EXPIRED',
    });

    const invalid = computeLeaseCountdown('not-a-timestamp', baseMs);
    expect(invalid.expired).toBe(true);
    expect(invalid.label).toBe('EXPIRED');
  });

  it('formats VERIFIED vs AGENT_ASSERTED receipt badges with diffstat and exit code', () => {
    const verifiedReceipt: Receipt = {
      id: 'rcpt_1',
      card_id: 't_006',
      agent_id: 'gemini-flash-2',
      lease_token: 4,
      branch: 'feat/t006',
      commit_shas: ['aaaa1111', 'bbbb2222'],
      diffstat: '7 files changed, 642 insertions(+), 19 deletions(-)',
      test_command: 'npm run test:run',
      test_exit_code: 0,
      test_output_tail: 'All passed',
      artifact_ids: [],
      verification_mode: 'verified',
      verification_details: { working_tree_clean: true },
      verified_at: '2026-01-01T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
    };

    expect(formatReceiptBadge(verifiedReceipt)).toEqual({
      mode: 'verified',
      label: 'VERIFIED',
      commitCount: 2,
      diffstatSummary: '+642/-19',
      additions: 642,
      deletions: 19,
      exitCode: 0,
      passing: true,
    });

    const assertedReceipt: Receipt = {
      ...verifiedReceipt,
      id: 'rcpt_2',
      commit_shas: ['cccc3333'],
      diffstat: '+48 -12',
      test_exit_code: 1,
      verification_mode: 'agent_asserted',
      verification_details: null,
      verified_at: null,
    };

    expect(formatReceiptBadge(assertedReceipt)).toEqual({
      mode: 'agent_asserted',
      label: 'AGENT_ASSERTED',
      commitCount: 1,
      diffstatSummary: '+48/-12',
      additions: 48,
      deletions: 12,
      exitCode: 1,
      passing: false,
    });

    const remoteReceipt: Receipt = {
      ...verifiedReceipt,
      id: 'rcpt_3',
      verification_mode: 'verified_remote',
    };
    const attestedReceipt: Receipt = {
      ...verifiedReceipt,
      id: 'rcpt_4',
      verification_mode: 'client_attested',
    };

    expect(formatReceiptBadge(remoteReceipt).label).toBe('VERIFIED_REMOTE');
    expect(formatReceiptBadge(attestedReceipt).label).toBe('CLIENT_ATTESTED');
    expect(getVerificationTierMeta('verified').label).toBe('Verified Local');
    expect(getVerificationTierMeta('verified_remote').label).toBe('Verified Remote');
    expect(getVerificationTierMeta('client_attested').label).toBe('Client Attested');
    expect(getVerificationTierMeta('agent_asserted').label).toBe('Agent Asserted');

    // CardModal renders distinct accessible trust-tier badges via ReceiptInspector
    const sampleState = createDemoBoardData(1_700_000_000_000);
    const sampleCard = sampleState.cards[0]!;
    const cardMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: sampleCard,
        artifacts: [],
        receipts: [verifiedReceipt, remoteReceipt, attestedReceipt, assertedReceipt],
        apiBaseUrl: '',
        isPreviewMode: false,
        nowMs: 1_700_000_000_000,
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(cardMarkup).toContain('Receipt trust tier: Verified Local');
    expect(cardMarkup).toContain('Verified Remote');
    expect(cardMarkup).toContain('Client Attested');
    expect(cardMarkup).toContain('Agent Asserted');
  });

  it('applies live SSE events to board snapshot idempotently', () => {
    const initial = createDemoBoardData(1_700_000_000_000);
    const baseSeq = initial.snapshot.latest_event_seq;

    // Duplicate or stale seq must be ignored idempotently
    const staleEvent: EventRecord = {
      seq: baseSeq,
      id: 'evt_stale',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: 't_011',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({ column: 'done', version: 99 }),
      payload_json: '{}',
      created_at: '2026-01-01T00:00:00.000Z',
    };
    expect(applySseEventToSnapshot(initial, staleEvent)).toBe(initial);

    // Claiming t_011 moves it to in_progress and attaches an active lease
    const t011 = initial.cards.find((c) => c.id === 't_011');
    expect(t011).toBeDefined();
    const claimEvent: EventRecord = {
      seq: baseSeq + 1,
      id: 'evt_claim_11',
      event_type: 'card.claimed',
      entity_type: 'card',
      entity_id: 't_011',
      actor_type: 'agent',
      actor_id: 'gemini-flash-3',
      agent_model: 'gemini-3-flash',
      session_id: 'sess_mcp_01',
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'ready', version: 2 }),
      after_json: JSON.stringify({
        ...t011,
        column: 'in_progress',
        version: 3,
      }),
      payload_json: JSON.stringify({
        lease_id: 'lease_11',
        lease_token: 1,
        lease_expires_at: '2026-01-01T00:15:00.000Z',
      }),
      created_at: '2026-01-01T00:00:00.000Z',
    };

    const afterClaim = applySseEventToSnapshot(initial, claimEvent);
    expect(afterClaim.snapshot.latest_event_seq).toBe(baseSeq + 1);
    expect(afterClaim.snapshot.counts.ready).toBe(initial.snapshot.counts.ready - 1);
    expect(afterClaim.snapshot.counts.in_progress).toBe(
      initial.snapshot.counts.in_progress + 1,
    );
    const claimedCard = afterClaim.cards.find((c) => c.id === 't_011');
    expect(claimedCard?.active_lease_agent_id).toBe('gemini-flash-3');
    expect(claimedCard?.lease?.lease_token).toBe(1);
    expect(afterClaim.events[0]?.id).toBe('evt_claim_11');

    // Lease expiration clears active lease and updates counts
    const expireEvent: EventRecord = {
      seq: baseSeq + 2,
      id: 'evt_expire_11',
      event_type: 'card.lease_expired',
      entity_type: 'card',
      entity_id: 't_011',
      actor_type: 'system',
      actor_id: 'lease-sweeper',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'in_progress', version: 3 }),
      after_json: JSON.stringify({ column: 'ready', version: 4, reclaim_count: 1 }),
      payload_json: '{}',
      created_at: '2026-01-01T00:16:00.000Z',
    };
    const afterExpire = applySseEventToSnapshot(afterClaim, expireEvent);
    const expiredCard = afterExpire.cards.find((c) => c.id === 't_011');
    expect(expiredCard?.column).toBe('ready');
    expect(expiredCard?.active_lease_agent_id).toBeNull();
    expect(expiredCard?.lease).toBeNull();
    expect(expiredCard?.reclaim_count).toBe(1);

    // Deleting a card removes it cleanly
    const deleteEvent: EventRecord = {
      seq: baseSeq + 3,
      id: 'evt_del_11',
      event_type: 'card.deleted',
      entity_type: 'card',
      entity_id: 't_011',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: '{}',
      created_at: '2026-01-01T00:17:00.000Z',
    };
    const afterDelete = applySseEventToSnapshot(afterExpire, deleteEvent);
    expect(afterDelete.cards.some((c) => c.id === 't_011')).toBe(false);
    expect(afterDelete.snapshot.counts.ready).toBe(
      afterExpire.snapshot.counts.ready - 1,
    );
  });

  it('constructs OCC move payloads and computes deterministic column ranks', () => {
    const payload = buildOccMovePayload({
      expectedVersion: 4,
      targetColumn: 'review',
      targetRank: '000015',
      actor: { actor_type: 'user', actor_id: 'local-operator' },
      idempotencyKey: 'move_t007_v4',
    });

    expect(payload).toEqual({
      expected_version: 4,
      column: 'review',
      rank: '000015',
      actor: { actor_type: 'user', actor_id: 'local-operator' },
      idempotency_key: 'move_t007_v4',
    });

    const state = createDemoBoardData(1_700_000_000_000);
    const grouped = groupCardsByColumn(state.cards);
    const readyCards = grouped.ready;

    expect(computeNextRankForColumn(readyCards, 0)).toBe('000005');
    expect(computeNextRankForColumn(readyCards, 1)).toBe('000015');
    expect(computeNextRankForColumn(readyCards, readyCards.length)).toBe('000030');
    expect(computeNextRankForColumn([], 0)).toBe('000010');
  });

  it('summarizes event transitions safely even with malformed JSON', () => {
    const movedEvent: EventRecord = {
      seq: 10,
      id: 'evt_10',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: 't_007',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: JSON.stringify({ column: 'ready', version: 1 }),
      after_json: JSON.stringify({ column: 'in_progress', version: 2 }),
      payload_json: '{}',
      created_at: '2026-01-01T00:00:00.000Z',
    };
    expect(summarizeEventTransition(movedEvent)).toEqual({
      summary: 'card.moved · t_007',
      transition: 'ready → in_progress',
    });

    const malformedEvent: EventRecord = {
      ...movedEvent,
      seq: 11,
      id: 'evt_11',
      before_json: '{bad json',
      after_json: 'not json',
      payload_json: '{broken',
    };
    expect(summarizeEventTransition(malformedEvent)).toEqual({
      summary: 'card.moved · t_007',
      transition: null,
    });
  });

  it('wires DitherTransition onto OpsBoard cards with card_done trigger only on done cards and celebrates only transitions into done', () => {
    const state = createDemoBoardData(1_700_000_000_000);
    const doneCardsCount = state.cards.filter((c) => c.column === 'done').length;
    const totalVisibleCount = state.cards.filter(
      (c) => c.column !== 'archived',
    ).length;

    const markup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: state.cards,
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        rgbFringe: true,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onApproveAllProposals: () => undefined,
      }),
    );

    const cardDoneMatches = markup.match(/data-dither-trigger="card_done"/g) ?? [];
    const noneMatches = markup.match(/data-dither-trigger="none"/g) ?? [];
    expect(doneCardsCount).toBeGreaterThan(0);
    expect(cardDoneMatches).toHaveLength(doneCardsCount);
    expect(noneMatches).toHaveLength(totalVisibleCount - doneCardsCount);

    // Initial mount of already-done cards must NOT animate
    expect(markup).not.toContain('data-dither-phase="pending"');
    expect(markup).not.toContain('<canvas');
    expect(markup).toContain('data-dither-fringe="on"');

    const fringeOffMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: state.cards,
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        rgbFringe: false,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onApproveAllProposals: () => undefined,
      }),
    );
    expect(fringeOffMarkup).toContain('data-dither-fringe="off"');
    expect(fringeOffMarkup).not.toContain('data-dither-fringe="on"');

    // Transition tracking triggers celebration only for non-done -> done transitions
    expect(shouldCelebrateCardDone(undefined, 'done')).toBe(false);
    expect(shouldCelebrateCardDone('done', 'done')).toBe(false);
    expect(shouldCelebrateCardDone('review', 'ready')).toBe(false);
    expect(shouldCelebrateCardDone('review', 'done')).toBe(true);
    expect(shouldCelebrateCardDone('in_progress', 'done')).toBe(true);

    const prevMap = new Map<string, string>([
      ['t_already_done', 'done'],
      ['t_moving_done', 'review'],
      ['t_stays_ready', 'ready'],
    ]);
    const celebrated = detectTransitionCelebrationKeys(
      prevMap,
      [
        { id: 't_already_done', state: 'done', celebrationKey: 't_already_done:done:4' },
        { id: 't_moving_done', state: 'done', celebrationKey: 't_moving_done:done:3' },
        { id: 't_stays_ready', state: 'ready', celebrationKey: 't_stays_ready:done:1' },
      ],
      shouldCelebrateCardDone,
    );
    expect(celebrated).toEqual(['t_moving_done:done:3']);
  });

  it('renders App primary navigation with Graph, Kanban, Decisions, Releases, and Studio tabs, deferring graph mount until workspace load, and mounts PixelStudio, DecisionsBoard & ReleaseTrain cleanly', () => {
    const appMarkup = renderToStaticMarkup(createElement(App));
    expect(appMarkup).toContain('Graph');
    expect(appMarkup).toContain('Kanban');
    expect(appMarkup).toContain('Studio');
    expect(appMarkup).toContain('Decisions');
    expect(appMarkup).toContain('Releases');
    expect(appMarkup).toContain('Loading workspace…');
    expect(appMarkup).not.toContain('data-testid="graph-view"');
    expect(appMarkup).not.toContain('data-graph-card-id');
    for (const card of createDemoBoardData(1_700_000_000_000).cards) {
      expect(appMarkup).not.toContain(card.title);
    }
    expect(appMarkup).toContain('Setup');
    expect(appMarkup).toContain('Projects');
    expect(appMarkup).not.toContain('+ Project');
    expect(appMarkup).toContain('RGB Fringe');
    expect(appMarkup).toContain('aria-pressed="true"');
    expect(appMarkup).toContain('data-dither-fringe="on"');
    expect(appMarkup).toContain(
      'Toggle CRT RGB chromatic aberration fringe on Bayer dither celebration waves (Card Done, Decision Approved, Release Shipped)',
    );
    expect(appMarkup).not.toContain('Pixel Studio · Coming Soon');

    const demo = createDemoBoardData(1_700_000_000_000);
    const studioMarkup = renderToStaticMarkup(
      createElement(PixelStudio, {
        snapshot: demo.snapshot,
        agents: demo.agents,
        cards: demo.cards,
        artifactsByCard: demo.artifactsByCard,
        events: demo.events,
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        onSelectCardId: () => undefined,
        onReturnToBoard: () => undefined,
      }),
    );
    expect(studioMarkup).toContain('Bates Pixel Studio');
    expect(studioMarkup).toContain('Bates Pixel Studio Canvas');
    expect(studioMarkup).toContain('Crew profile');
    expect(studioMarkup).toContain('Edit character');

    const decisionsMarkup = renderToStaticMarkup(
      createElement(DecisionsBoard, {
        apiBaseUrl: '',
        bearerToken: '',
        rgbFringe: false,
      }),
    );
    expect(decisionsMarkup).toContain('Decisions Governance');
    expect(decisionsMarkup).toContain('Codex Budget');

    const receiptsByCardId = new Map<string, ReadonlyArray<Receipt>>(
      Object.entries(demo.receiptsByCard),
    );
    const releaseMarkup = renderToStaticMarkup(
      createElement(ReleaseTrain, {
        apiBaseUrl: '',
        bearerToken: '',
        rgbFringe: false,
        cards: demo.cards,
        receiptsByCardId,
      }),
    );
    expect(releaseMarkup).toContain('Release Train');
    expect(releaseMarkup).toContain('0.2.0-dev');
  });

  it('parses SSE hello server_version payloads and detects server version mismatches across restarts', () => {
    expect(parseSseHelloVersion(JSON.stringify({ server_version: '0.6.0' }))).toBe(
      '0.6.0',
    );
    expect(parseSseHelloVersion(JSON.stringify({ server_version: '  ' }))).toBeNull();
    expect(parseSseHelloVersion('not-json')).toBeNull();
    expect(parseSseHelloVersion(JSON.stringify({ version: '0.6.0' }))).toBeNull();

    expect(hasServerVersionMismatch(null, '0.6.0')).toBe(false);
    expect(hasServerVersionMismatch('0.6.0', null)).toBe(false);
    expect(hasServerVersionMismatch('0.6.0', '0.6.0')).toBe(false);
    expect(hasServerVersionMismatch('0.6.0', '0.6.1')).toBe(true);

    expect(
      parseSseHello(
        JSON.stringify({ server_version: '0.6.0', ui_build_id: 'ui-1' }),
      ),
    ).toEqual({ serverVersion: '0.6.0', uiBuildId: 'ui-1' });
    expect(hasServerOrUiMismatch('0.6.0', '0.6.0', 'ui-1', 'ui-1')).toBe(false);
    expect(hasServerOrUiMismatch('0.6.0', '0.6.0', 'ui-1', 'ui-2')).toBe(true);
    expect(hasServerOrUiMismatch('0.6.0', '0.6.1', 'ui-1', 'ui-1')).toBe(true);
    expect(hasServerOrUiMismatch('0.6.0', '0.6.0', null, 'ui-2')).toBe(false);
  });

  it('includes backlog (Proposed) as first OpsBoard column in 5-column Kanban, renders proposal cards, and supports moving into and out of backlog', () => {
    expect(OPS_BOARD_COLUMNS).toEqual([
      'backlog',
      'ready',
      'in_progress',
      'review',
      'done',
    ]);
    expect(CARD_STATES).toEqual([...OPS_BOARD_COLUMNS, 'blocked']);

    const state = createDemoBoardData(1_700_000_000_000);
    const backlogCard = cardToView(
      {
        id: 't_099',
        title: 'Triaged backlog item awaiting sprint slot',
        description: 'Queued in backlog before moving to ready.',
        column: 'backlog',
        priority: 'P2',
        rank: '000010',
        department: 'core',
        repo: 'bureauhaus',
        branch: null,
        worktree_path: null,
        pr_url: null,
        target_release: 'v0.3.0',
        semver_bump: 'patch',
        version: 1,
        reclaim_count: 0,
        max_reclaims: 3,
        tags: ['backlog'],
        metadata_json: '{}',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      { blocked_by: [], active_lease_agent_id: null },
    );

    const cardsWithBacklog = [backlogCard, ...state.cards];
    const grouped = groupCardsByColumn(cardsWithBacklog);
    expect(grouped.backlog.map((c) => c.id)).toEqual(['t_099']);

    const boardMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: cardsWithBacklog,
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onApproveAllProposals: () => undefined,
      }),
    );
    expect(boardMarkup.match(/aria-label="[^"]+ column"/g)).toHaveLength(5);
    expect(boardMarkup).toContain('>In review<');
    expect(boardMarkup).toContain('>Blocked<');
    expect(boardMarkup).toContain('aria-label="Proposed column"');
    expect(boardMarkup).toContain('aria-label="To do column"');
    expect(boardMarkup).toContain('aria-label="Doing column"');
    expect(boardMarkup).toContain('aria-label="Review column"');
    expect(boardMarkup).toContain('aria-label="Done column"');
    expect(boardMarkup).toContain('Approve all proposals');
    expect(boardMarkup).toContain('Triaged backlog item awaiting sprint slot');
    expect(boardMarkup).toContain('PROPOSED');

    // Moving a card out of backlog -> ready
    const moveOutPayload = buildOccMovePayload({
      expectedVersion: 1,
      targetColumn: 'ready',
      targetRank: computeNextRankForColumn(grouped.ready, grouped.ready.length, 't_099'),
      actor: { actor_type: 'user', actor_id: 'local-operator' },
      idempotencyKey: 'move_t099_out',
    });
    expect(moveOutPayload.column).toBe('ready');

    const withBacklogSnapshot = {
      ...state,
      cards: cardsWithBacklog,
      snapshot: {
        ...state.snapshot,
        counts: { ...state.snapshot.counts, backlog: state.snapshot.counts.backlog + 1 },
      },
    };
    const movedOutEvent: EventRecord = {
      seq: state.snapshot.latest_event_seq + 1,
      id: 'evt_backlog_out',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: 't_099',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: 'move_t099_out',
      before_json: JSON.stringify({ column: 'backlog', version: 1 }),
      after_json: JSON.stringify({ ...backlogCard, column: 'ready', version: 2 }),
      payload_json: '{}',
      created_at: '2026-01-01T00:01:00.000Z',
    };
    const afterMoveOut = applySseEventToSnapshot(withBacklogSnapshot, movedOutEvent);
    expect(afterMoveOut.cards.find((c) => c.id === 't_099')?.column).toBe('ready');
    expect(afterMoveOut.snapshot.counts.backlog).toBe(0);
    expect(afterMoveOut.snapshot.counts.ready).toBe(state.snapshot.counts.ready + 1);

    // Moving a card back into backlog
    const moveInPayload = buildOccMovePayload({
      expectedVersion: 2,
      targetColumn: 'backlog',
      targetRank: computeNextRankForColumn([], 0, 't_099'),
      actor: { actor_type: 'user', actor_id: 'local-operator' },
      idempotencyKey: 'move_t099_in',
    });
    expect(moveInPayload.column).toBe('backlog');

    const movedInEvent: EventRecord = {
      seq: state.snapshot.latest_event_seq + 2,
      id: 'evt_backlog_in',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: 't_099',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: 'move_t099_in',
      before_json: JSON.stringify({ column: 'ready', version: 2 }),
      after_json: JSON.stringify({ ...backlogCard, column: 'backlog', version: 3 }),
      payload_json: '{}',
      created_at: '2026-01-01T00:02:00.000Z',
    };
    const afterMoveIn = applySseEventToSnapshot(afterMoveOut, movedInEvent);
    expect(afterMoveIn.cards.find((c) => c.id === 't_099')?.column).toBe('backlog');
    expect(afterMoveIn.snapshot.counts.backlog).toBe(1);

    // CardModal and NewCardModal expose Backlog option/button cleanly
    const modalMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: backlogCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );
    expect(modalMarkup).toContain('>Backlog</button>');

    const newCardMarkup = renderToStaticMarkup(
      createElement(NewCardModal, {
        departments: [{ id: 'core', name: 'Core' }],
        submitting: false,
        errorMessage: null,
        onClose: () => undefined,
        onSubmit: async () => undefined,
      }),
    );
    expect(newCardMarkup).toContain('<option value="backlog" selected="">Backlog</option>');
    expect(newCardMarkup).toContain('Require human approval');
    expect(newCardMarkup).not.toMatch(/type="checkbox"[^>]* checked/);
  });

  it('renders WorkMetricsBadge on timed OpsBoard cards (in_progress, review, blocked, done) and omits on untimed/ready cards', () => {
    const state = createDemoBoardData(1_700_000_000_000);
    const inProgressCard = state.cards.find((c) => c.column === 'in_progress')!;
    const reviewCard = state.cards.find((c) => c.column === 'review')!;
    const blockedCard = state.cards.find((c) => c.column === 'blocked')!;
    const doneCard = state.cards.find((c) => c.column === 'done')!;
    const readyCard = state.cards.find((c) => c.column === 'ready')!;

    const boardMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [inProgressCard, reviewCard, blockedCard, doneCard, readyCard],
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        workMetricsByCardId: {
          [inProgressCard.id]: {
            started_at: '2026-12-14T10:00:00.000Z',
            elapsed_ms: 45 * 60_000,
            active_work_ms: 30 * 60_000,
            waiting_ms: 15 * 60_000,
          },
          [reviewCard.id]: {
            started_at: '2026-12-14T09:00:00.000Z',
            elapsed_ms: 60 * 60_000,
            active_work_ms: 50 * 60_000,
            waiting_ms: 0,
          },
          [blockedCard.id]: {
            started_at: '2026-12-14T08:00:00.000Z',
            elapsed_ms: 90 * 60_000,
            active_work_ms: 20 * 60_000,
            waiting_ms: 70 * 60_000,
          },
          [doneCard.id]: {
            started_at: '2026-12-14T07:00:00.000Z',
            completed_at: '2026-12-14T08:15:00.000Z',
            elapsed_ms: 75 * 60_000,
            active_work_ms: 75 * 60_000,
            waiting_ms: 0,
          },
          // Even if a ready card had metrics, OpsBoard only renders badges on in_progress/done/review/blocked
          [readyCard.id]: {
            elapsed_ms: 10 * 60_000,
            active_work_ms: 5 * 60_000,
          },
        },
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onApproveAllProposals: () => undefined,
      }),
    );

    const badgeMatches = boardMarkup.match(/data-testid="work-metrics-badge"/g) ?? [];
    expect(badgeMatches).toHaveLength(4);
    expect(boardMarkup).toContain('30m');
    expect(boardMarkup).toContain('wait 15m');
    expect(boardMarkup).toContain('50m');
    expect(boardMarkup).toContain('wait 1h 10m');
    expect(boardMarkup).toContain('1h 15m');
  });

  it('renders CardCompletionSummaryPanel in CardModal only when completion summary or timing metrics exist', () => {
    const state = createDemoBoardData(1_700_000_000_000);
    const doneCard = state.cards.find((c) => c.column === 'done')!;
    const readyCard = state.cards.find((c) => c.column === 'ready')!;

    const withMetricsMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: doneCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        workMetrics: {
          completion_summary: 'Completed shell wiring with full vitest verification.',
          started_at: '2026-12-14T10:00:00.000Z',
          completed_at: '2026-12-14T11:10:00.000Z',
          active_work_ms: 55 * 60_000,
          waiting_ms: 15 * 60_000,
          elapsed_ms: 70 * 60_000,
        },
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(withMetricsMarkup).toContain('data-testid="card-completion-summary-panel"');
    expect(withMetricsMarkup).toContain('data-testid="card-completion-summary-text"');
    expect(withMetricsMarkup).toContain(
      'Completed shell wiring with full vitest verification.',
    );
    expect(withMetricsMarkup).toContain('55m');
    expect(withMetricsMarkup).toContain('15m');
    expect(withMetricsMarkup).toContain('1h 10m');

    const withoutMetricsMarkup = renderToStaticMarkup(
      createElement(CardModal, {
        card: readyCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: 1_700_000_000_000,
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(withoutMetricsMarkup).not.toContain('data-testid="card-completion-summary-panel"');
  });

  it('preserves and updates pending_decisions across SSE events and formats governance decision alert toasts', () => {
    const base = createDemoBoardData(1_700_000_000_000);
    const baseSeq = base.snapshot.latest_event_seq;

    const proposedEvent: EventRecord = {
      seq: baseSeq + 1,
      id: 'evt_dec_proposed',
      event_type: 'decision.proposed',
      entity_type: 'decision',
      entity_id: 'dec_100',
      actor_type: 'agent',
      actor_id: 'core-engineer',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({
        id: 'dec_100',
        version: 1,
        title: 'Enforce strict token permissions',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'invariant',
        rule_key: 'auth-permissions',
      }),
      payload_json: '{}',
      created_at: '2026-12-14T12:00:00.000Z',
    };

    const afterProposed = applySseEventPreservingGovernance(base, proposedEvent);
    expect(afterProposed.snapshot.pending_decisions).toHaveLength(1);
    expect(afterProposed.snapshot.pending_decisions?.[0]?.id).toBe('dec_100');
    expect(afterProposed.snapshot.pending_decisions?.[0]?.version).toBe(1);
    expect(extractDecisionTitleFromEvent(proposedEvent)).toBe(
      'Enforce strict token permissions',
    );
    expect(
      formatDecisionAlertToast(
        proposedEvent.event_type,
        extractDecisionTitleFromEvent(proposedEvent),
      ),
    ).toContain('Enforce strict token permissions');

    // Subsequent card event must NOT wipe pending_decisions
    const readyCard = afterProposed.cards.find((c) => c.column === 'ready')!;
    const cardMovedEvent: EventRecord = {
      seq: baseSeq + 2,
      id: 'evt_card_moved_keep_gov',
      event_type: 'card.moved',
      entity_type: 'card',
      entity_id: readyCard.id,
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: JSON.stringify({ column: readyCard.column, version: readyCard.version }),
      after_json: JSON.stringify({
        ...readyCard,
        column: 'backlog',
        version: readyCard.version + 1,
      }),
      payload_json: '{}',
      created_at: '2026-12-14T12:01:00.000Z',
    };

    const afterCardMove = applySseEventPreservingGovernance(
      afterProposed,
      cardMovedEvent,
    );
    expect(afterCardMove.snapshot.pending_decisions).toHaveLength(1);
    expect(afterCardMove.snapshot.pending_decisions?.[0]?.id).toBe('dec_100');

    // Approving the decision clears it from pending_decisions
    const approvedEvent: EventRecord = {
      seq: baseSeq + 3,
      id: 'evt_dec_approved',
      event_type: 'decision.approved',
      entity_type: 'decision',
      entity_id: 'dec_100',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({ id: 'dec_100', status: 'active' }),
      payload_json: '{}',
      created_at: '2026-12-14T12:02:00.000Z',
    };

    const afterApproved = applySseEventPreservingGovernance(
      afterCardMove,
      approvedEvent,
    );
    expect(afterApproved.snapshot.pending_decisions).toEqual([]);
  });

  it('renders inline Approve and Deny controls and APPROVED · AGENT NOTIFIED badge only on review column cards', () => {
    const state = createDemoBoardData(1_700_000_000_000);
    const reviewCard = state.cards.find((c) => c.column === 'review')!;
    const readyCard = state.cards.find((c) => c.column === 'ready')!;
    const inProgressCard = state.cards.find((c) => c.column === 'in_progress')!;
    const doneCard = state.cards.find((c) => c.column === 'done')!;

    const unapprovedMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [reviewCard],
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onReviewCard: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );
    expect(unapprovedMarkup).toContain('>Approve</button>');
    expect(unapprovedMarkup).toContain('>Deny</button>');
    expect(unapprovedMarkup).not.toContain('APPROVED · AGENT NOTIFIED');

    const approvedReviewCard = {
      ...reviewCard,
      review_verdict: 'approved' as const,
      metadata_json: JSON.stringify({
        review_decision: {
          verdict: 'approved',
          reviewer_id: 'local-operator',
          note: 'LGTM',
          decided_at: '2026-12-15T19:00:00.000Z',
          event_seq: 49,
        },
      }),
    };
    const approvedMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [approvedReviewCard],
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onReviewCard: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );
    expect(approvedMarkup).toContain('APPROVED · AGENT NOTIFIED');
    expect(approvedMarkup).toContain('>Approve</button>');
    expect(approvedMarkup).toContain('>Deny</button>');

    const nonReviewMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [readyCard, inProgressCard, doneCard],
        agents: state.agents,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onReviewCard: () => undefined,
        onOpenNewCard: () => undefined,
      }),
    );
    expect(nonReviewMarkup).not.toContain('>Approve</button>');
    expect(nonReviewMarkup).not.toContain('>Deny</button>');
    expect(nonReviewMarkup).not.toContain('APPROVED · AGENT NOTIFIED');
  });

  it('evaluates progressFreshness thresholds and compact age labels accurately', () => {
    expect(PROGRESS_PULSE_MS).toBe(10_000);
    expect(PROGRESS_STALE_MS).toBe(180_000);
    expect(PROGRESS_COLD_MS).toBe(360_000);

    expect(progressFreshness(0)).toBe('fresh');
    expect(progressFreshness(12_000)).toBe('fresh');
    expect(progressFreshness(PROGRESS_STALE_MS)).toBe('fresh');
    expect(progressFreshness(PROGRESS_STALE_MS + 1)).toBe('stale');
    expect(progressFreshness(PROGRESS_COLD_MS)).toBe('stale');
    expect(progressFreshness(PROGRESS_COLD_MS + 1)).toBe('cold');

    expect(formatCompactAge(12_000)).toBe('12s');
    expect(formatCompactAge(180_000)).toBe('3m');
    expect(formatCompactAge(3_900_000)).toBe('1h 5m');
    expect(formatCompactAge(3_600_000)).toBe('1h');
  });

  it('collects newest-first progress history capped at 5, skips empty heartbeats, and preserves system source', () => {
    const nowMs = 1_700_000_000_000;
    const { cards } = createDemoBoardData(nowMs);
    const baseCard = cards.find((c) => c.id === 't_007')!;
    const leaseStart = new Date(nowMs - 600_000).toISOString();
    const leasedCard = {
      ...baseCard,
      lease: baseCard.lease ? { ...baseCard.lease, created_at: leaseStart } : null,
    };

    const makeEvt = (
      seq: number,
      offsetMs: number,
      eventType: 'card.progress' | 'card.heartbeat' | 'card.claimed',
      payload: Record<string, unknown>,
      actorId = leasedCard.active_lease_agent_id ?? 'claude-sonnet-4',
    ): EventRecord => ({
      seq,
      id: `evt_${String(seq)}`,
      event_type: eventType,
      entity_type: 'card',
      entity_id: leasedCard.id,
      actor_type: payload.source === 'system' ? 'system' : 'agent',
      actor_id: actorId,
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: JSON.stringify(payload),
      created_at: new Date(nowMs - offsetMs).toISOString(),
    });

    const events: EventRecord[] = [
      makeEvt(101, 500_000, 'card.progress', { summary: 'Prior claim note', percent_complete: 10 }),
      makeEvt(102, 480_000, 'card.claimed', { lease_token: 7 }),
      makeEvt(103, 400_000, 'card.progress', { summary: 'Step 1', percent_complete: 15 }),
      makeEvt(104, 350_000, 'card.progress', { summary: 'Step 2', percent_complete: 30 }),
      makeEvt(105, 300_000, 'card.progress', { summary: 'Step 3', percent_complete: 45 }),
      makeEvt(106, 250_000, 'card.progress', { summary: 'Step 4', percent_complete: 60 }),
      makeEvt(107, 200_000, 'card.heartbeat', { lease_token: 7 }),
      makeEvt(108, 150_000, 'card.progress', { summary: 'Tests passing', percent_complete: 80, source: 'system' }, 'system'),
      makeEvt(109, 100_000, 'card.heartbeat', { progress_note: 'Polishing UI', lease_token: 7 }),
      makeEvt(110, 5_000, 'card.progress', { summary: 'Final check', percent_complete: 95, source: 'system' }, 'system'),
    ];

    const progressMap = latestAgentProgress([leasedCard], events);
    const entry = progressMap.get(leasedCard.id);
    expect(entry).toBeDefined();
    expect(entry?.summary).toBe('Final check');
    expect(entry?.percent).toBe(95);
    expect(entry?.source).toBe('system');
    expect(entry?.history).toHaveLength(5);
    expect(entry?.history.map((h) => [h.summary, h.percent, h.source])).toEqual([
      ['Final check', 95, 'system'],
      ['Polishing UI', null, 'agent'],
      ['Tests passing', 80, 'system'],
      ['Step 4', 60, 'agent'],
      ['Step 3', 45, 'agent'],
    ]);
  });

  it('renders live freshness labels, amber/coral classes, pulse dot, and omits freshness on unleased cards', () => {
    const nowMs = 1_700_000_000_000;
    const state = createDemoBoardData(nowMs);
    const leasedCard = state.cards.find((c) => c.id === 't_007')!;
    const readyCard = state.cards.find((c) => c.column === 'ready')!;
    const baseEvent = state.events.find((e) => e.entity_id === 't_007' && e.event_type === 'card.progress')!;

    const renderWithAge = (ageMs: number) =>
      renderToStaticMarkup(
        createElement(OpsBoard, {
          cards: [leasedCard, readyCard],
          agents: state.agents,
          events: [
            {
              ...baseEvent,
              created_at: new Date(nowMs - ageMs).toISOString(),
            },
          ],
          nowMs,
          movingCardId: null,
          onSelectCard: () => undefined,
          onMoveCard: () => undefined,
          onOpenNewCard: () => undefined,
        }),
      );

    const freshMarkup = renderWithAge(5_000);
    expect(freshMarkup).toContain('Updated 5s ago');
    expect(freshMarkup).toContain('data-progress-freshness="fresh"');
    expect(freshMarkup).toContain('data-testid="progress-pulse-dot"');
    expect(freshMarkup).toContain('aria-live="polite"');
    expect(freshMarkup).toContain('role="progressbar"');
    expect(freshMarkup).toContain('motion-reduce:transition-none');

    const staleMarkup = renderWithAge(4 * 60_000);
    expect(staleMarkup).toContain('Updated 4m ago');
    expect(staleMarkup).toContain('data-progress-freshness="stale"');
    expect(staleMarkup).toContain('text-[var(--bh-state-review)]');
    expect(staleMarkup).not.toContain('data-testid="progress-pulse-dot"');

    const coldMarkup = renderWithAge(8 * 60_000);
    expect(coldMarkup).toContain('No update for 8 min');
    expect(coldMarkup).toContain('data-progress-freshness="cold"');
    expect(coldMarkup).toContain('text-[var(--bh-state-blocked)]');
    expect(coldMarkup).not.toContain('data-testid="progress-pulse-dot"');

    const unleasedOnlyMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards: [readyCard],
        agents: state.agents,
        events: [
          {
            ...baseEvent,
            entity_id: readyCard.id,
            created_at: new Date(nowMs - 8 * 60_000).toISOString(),
          },
        ],
        nowMs,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onApproveAllProposals: () => undefined,
      }),
    );
    expect(unleasedOnlyMarkup).not.toContain('data-progress-freshness=');
    expect(unleasedOnlyMarkup).not.toContain('No update for');
    expect(unleasedOnlyMarkup).not.toContain('Updated ');
  });
});
