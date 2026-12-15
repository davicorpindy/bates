import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord, ProjectEntry } from '@bureauhaus/core';
import {
  ApiRequestError,
  SSE_EVENT_TYPES,
  clearAuthSessionOnServer,
  createAuthSessionOnServer,
  fetchCardComments,
  fetchHealthStatus,
  fetchLocalAuthToken,
  fetchOpsBoardState,
  fetchRecentEvents,
  fetchWorkHoursMetrics,
  parseProjectSseEvent,
  subscribeToBoardEvents,
} from '../api/client.js';
import { AUTH_TOKEN_CLI_COMMAND, AuthModal } from '../components/AuthModal.js';
import {
  HOSTED_AUTH_REQUIRED_NOTICE,
  STORAGE_AUTH_TOKEN_KEY,
  createAuthRecoveryController,
  isLoopbackApiOrigin,
} from './useAuthRecovery.js';
import {
  type ProjectSyncState,
  applyProjectSseEvent,
  applyProjectsListResponse,
  buildUrlWithProjectId,
  readProjectIdFromSearch,
  syncProjectIdToUrl,
} from './useProjectSync.js';

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  vi.restoreAllMocks();
});

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeProject(id: string, name: string): ProjectEntry {
  return {
    id,
    name,
    repo_path: `/tmp/repos/${id}`,
    db_path: `/tmp/repos/${id}/.bureauhaus/bureauhaus.db`,
    artifacts_dir: `/tmp/repos/${id}/.bureauhaus/artifacts`,
    created_at: '2026-12-14T00:00:00.000Z',
    last_opened_at: '2026-12-14T01:00:00.000Z',
  };
}

describe('API client Wave 3a endpoints & SSE types', () => {
  it('includes projects.changed and project.switched in SSE_EVENT_TYPES and parses their payloads', () => {
    expect(SSE_EVENT_TYPES).toContain('projects.changed');
    expect(SSE_EVENT_TYPES).toContain('project.switched');

    const projA = makeProject('proj_a', 'Project A');
    const parsedChanged = parseProjectSseEvent(
      'projects.changed',
      JSON.stringify({
        event_type: 'projects.changed',
        active_project_id: 'proj_a',
        projects: [projA],
        source: 'external',
      }),
    );
    expect(parsedChanged).toEqual({
      event_type: 'projects.changed',
      active_project_id: 'proj_a',
      project: undefined,
      projects: [projA],
      removed_project_id: undefined,
      source: 'external',
      timestamp: undefined,
    });

    const parsedSwitched = parseProjectSseEvent(
      'project.switched',
      JSON.stringify({
        active_project_id: 'proj_b',
        project: makeProject('proj_b', 'Project B'),
      }),
    );
    expect(parsedSwitched?.event_type).toBe('project.switched');
    expect(parsedSwitched?.active_project_id).toBe('proj_b');
    expect(parsedSwitched?.project?.id).toBe('proj_b');

    expect(parseProjectSseEvent('projects.changed', '{bad json')).toBeNull();
    expect(parseProjectSseEvent('card.created', '{"seq":1}')).toBeNull();
  });

  it('fetchLocalAuthToken requests /api/auth/local-token with no-store and validates non-empty token', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ token: '  fresh-local-token-123  ' }),
    );
    globalThis.fetch = fetchMock;

    const token = await fetchLocalAuthToken('http://127.0.0.1:8767');
    expect(token).toBe('fresh-local-token-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:8767/api/auth/local-token');
    expect(init?.cache).toBe('no-store');

    const emptyFetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ token: '   ' }),
    );
    globalThis.fetch = emptyFetchMock;
    await expect(fetchLocalAuthToken('')).rejects.toMatchObject({
      statusCode: 502,
      code: 'INVALID_LOCAL_TOKEN',
    });
  });

  it('fetchRecentEvents passes format=json, limit, filters, and project scoping', async () => {
    const sampleEvent: EventRecord = {
      seq: 42,
      id: 'evt_42',
      event_type: 'card.updated',
      entity_type: 'card',
      entity_id: 't_058',
      actor_type: 'agent',
      actor_id: 'auth-ui-engineer',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: '{}',
      created_at: '2026-12-14T12:00:00.000Z',
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ events: [sampleEvent], latest_event_seq: 42 }),
    );
    globalThis.fetch = fetchMock;

    const res = await fetchRecentEvents('http://127.0.0.1:8767', {
      limit: 50,
      sinceSeq: 10,
      entityType: 'card',
      entityId: 't_058',
      eventType: 'card.updated',
      projectId: 'proj_1',
    });

    expect(res.latest_event_seq).toBe(42);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]?.id).toBe('evt_42');

    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe('/api/events');
    expect(parsed.searchParams.get('format')).toBe('json');
    expect(parsed.searchParams.get('limit')).toBe('50');
    expect(parsed.searchParams.get('since_seq')).toBe('10');
    expect(parsed.searchParams.get('entity_type')).toBe('card');
    expect(parsed.searchParams.get('entity_id')).toBe('t_058');
    expect(parsed.searchParams.get('event_type')).toBe('card.updated');
    expect(parsed.searchParams.get('project')).toBe('proj_1');
    const headers = init?.headers as Headers;
    expect(headers.get('X-Bureauhaus-Project')).toBe('proj_1');
  });

  it('fetchWorkHoursMetrics queries /api/metrics/work-hours with optional filters', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        cards: [],
        totals: {
          card_count: 1,
          completed_count: 1,
          elapsed_ms: 12000,
          active_work_ms: 9000,
          waiting_ms: 3000,
          avg_elapsed_ms: 12000,
          avg_active_work_ms: 9000,
        },
        summary: {
          total_elapsed_ms: 12000,
          total_active_work_ms: 9000,
          total_waiting_ms: 3000,
          card_count: 1,
        },
      }),
    );
    globalThis.fetch = fetchMock;

    const metrics = await fetchWorkHoursMetrics('http://127.0.0.1:8767', {
      department: 'core',
      target_release: 'v0.3.0',
      projectId: 'proj_main',
    });

    expect(metrics.summary.total_active_work_ms).toBe(9000);
    const [url] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe('/api/metrics/work-hours');
    expect(parsed.searchParams.get('department')).toBe('core');
    expect(parsed.searchParams.get('target_release')).toBe('v0.3.0');
    expect(parsed.searchParams.get('project')).toBe('proj_main');
  });

  it('fetchOpsBoardState populates events from BoardResponse.recent_events and preserves pending_decisions', async () => {
    const recentEvent: EventRecord = {
      seq: 99,
      id: 'evt_99',
      event_type: 'decision.proposed',
      entity_type: 'decision',
      entity_id: 'dec_1',
      actor_type: 'agent',
      actor_id: 'core-engineer',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: null,
      payload_json: '{}',
      created_at: '2026-12-14T12:00:00.000Z',
    };

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/board')) {
        return makeJsonResponse({
          counts: {
            backlog: 0,
            ready: 0,
            in_progress: 0,
            review: 0,
            blocked: 0,
            done: 0,
            archived: 0,
          },
          cards: [],
          ready_count: 0,
          active_agents: [],
          latest_event_seq: 99,
          truncated: false,
          pending_decisions: [
            {
              id: 'dec_1',
              title: 'Pending governance gate',
              scope: 'global',
              scope_target: null,
              status: 'proposed',
              rule_kind: 'invariant',
              rule_key: 'gate',
            },
          ],
          recent_events: [recentEvent],
        });
      }
      if (url.includes('/api/cards')) {
        return makeJsonResponse([]);
      }
      if (url.includes('/api/agents')) {
        return makeJsonResponse({ agents: [] });
      }
      return makeJsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock;

    const board = await fetchOpsBoardState({
      baseUrl: 'http://127.0.0.1:8767',
      token: 'tok',
    });
    expect(board.events).toEqual([recentEvent]);
    expect(board.snapshot.pending_decisions).toHaveLength(1);
    expect(board.snapshot.pending_decisions?.[0]?.id).toBe('dec_1');
  });

  it('fetchHealthStatus parses hosted flags when present and omits invalid or absent hosted metadata', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          ok: true,
          version: '0.10.1',
          hosted: { non_loopback: true, require_auth_read: true },
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          ok: true,
          version: '0.10.1',
          hosted: { non_loopback: 'yes' },
        }),
      );
    globalThis.fetch = fetchMock;

    const hostedHealth = await fetchHealthStatus('https://bh.lan:8767');
    expect(hostedHealth.hosted).toEqual({
      non_loopback: true,
      require_auth_read: true,
    });

    const malformedHealth = await fetchHealthStatus('http://127.0.0.1:8767');
    expect(malformedHealth.hosted).toBeUndefined();
  });

  it('createAuthSessionOnServer and clearAuthSessionOnServer call /api/auth/session with same-origin credentials', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }))
      .mockResolvedValueOnce(
        makeJsonResponse(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid bearer token' } },
          401,
        ),
      )
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }));
    globalThis.fetch = fetchMock;

    await createAuthSessionOnServer('https://bh.lan:8767', 'secret-token');
    const [postUrl, postInit] = fetchMock.mock.calls[0]!;
    expect(postUrl).toBe('https://bh.lan:8767/api/auth/session');
    expect(postInit?.method).toBe('POST');
    expect(postInit?.credentials).toBe('same-origin');
    expect((postInit?.headers as Headers).get('Authorization')).toBe(
      'Bearer secret-token',
    );

    await expect(
      createAuthSessionOnServer('https://bh.lan:8767', 'bad-token'),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
    });

    await clearAuthSessionOnServer('https://bh.lan:8767', 'secret-token');
    const [delUrl, delInit] = fetchMock.mock.calls[2]!;
    expect(delUrl).toBe('https://bh.lan:8767/api/auth/session');
    expect(delInit?.method).toBe('DELETE');
    expect(delInit?.credentials).toBe('same-origin');
    expect((delInit?.headers as Headers).get('Authorization')).toBe(
      'Bearer secret-token',
    );
  });

  it('fetchCardComments forwards optional Bearer token and subscribeToBoardEvents passes withCredentials', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ comments: [] }),
    );
    globalThis.fetch = fetchMock;

    await fetchCardComments('https://bh.lan:8767', 't_084', 'proj_1', 'tok_read');
    const [, commentsInit] = fetchMock.mock.calls[0]!;
    expect((commentsInit?.headers as Headers).get('Authorization')).toBe(
      'Bearer tok_read',
    );

    const capturedInits: Array<EventSourceInit | undefined> = [];
    class FakeEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((event: MessageEvent<string>) => void) | null = null;
      constructor(
        public readonly url: string,
        init?: EventSourceInit,
      ) {
        capturedInits.push(init);
      }
      addEventListener() {}
      close() {}
    }
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

    const unsubscribe = subscribeToBoardEvents({
      baseUrl: 'https://bh.lan:8767',
      sinceSeq: 5,
      onEvent: () => undefined,
      onStatusChange: () => undefined,
    });
    expect(capturedInits).toEqual([{ withCredentials: true }]);
    unsubscribe();
  });
});

describe('useAuthRecovery helpers & single-flight 401 retry', () => {
  it('isLoopbackApiOrigin validates loopback hosts and same-origin relative URLs strictly', () => {
    expect(isLoopbackApiOrigin('http://127.0.0.1:8767')).toBe(true);
    expect(isLoopbackApiOrigin('http://localhost:4242')).toBe(true);
    expect(isLoopbackApiOrigin('http://[::1]:8767')).toBe(true);
    expect(isLoopbackApiOrigin('https://LOCALHOST:3000/api')).toBe(true);

    expect(isLoopbackApiOrigin('', { hostname: '127.0.0.1' })).toBe(true);
    expect(isLoopbackApiOrigin('/api', { origin: 'http://localhost:8767' })).toBe(true);
    expect(isLoopbackApiOrigin('', { hostname: 'bureauhaus.example.com' })).toBe(false);
    expect(isLoopbackApiOrigin('', null)).toBe(false);

    expect(isLoopbackApiOrigin('https://bureauhaus.example.com')).toBe(false);
    expect(isLoopbackApiOrigin('http://192.168.1.25:8767')).toBe(false);
    expect(isLoopbackApiOrigin('http://evil.localhost:8767')).toBe(false);
    expect(isLoopbackApiOrigin('ftp://127.0.0.1:21')).toBe(false);
    expect(isLoopbackApiOrigin('not a valid url')).toBe(false);
  });

  it('auto-recovers on loopback 401 with single-flight coalescing, persists token, and retries once', async () => {
    let currentToken = 'stale-token';
    const stored = new Map<string, string>();
    const notices: Array<string | null> = [];
    const openedModals: Array<string | undefined> = [];
    const recoveringStates: boolean[] = [];

    let resolveFetch!: (token: string) => void;
    const fetchTokenMock = vi.fn<(baseUrl: string) => Promise<string>>(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const controller = createAuthRecoveryController(
      () => ({
        authToken: currentToken,
        setAuthToken: (next) => {
          currentToken = next;
        },
        apiBaseUrl: 'http://127.0.0.1:8767',
        onNotice: (msg) => notices.push(msg),
        onOpenAuthModal: (msg) => openedModals.push(msg),
        storage: {
          setItem: (k, v) => stored.set(k, v),
        },
        fetchToken: fetchTokenMock,
      }),
      (r) => recoveringStates.push(r),
    );

    const op1 = vi.fn<(token: string) => Promise<string>>(async (token) => {
      if (token === 'stale-token') {
        throw new ApiRequestError('Unauthorized', 401, 'UNAUTHORIZED');
      }
      return `ok-1:${token}`;
    });
    const op2 = vi.fn<(token: string) => Promise<string>>(async (token) => {
      if (token === 'stale-token') {
        throw new ApiRequestError('Unauthorized', 401, 'UNAUTHORIZED');
      }
      return `ok-2:${token}`;
    });

    const p1 = controller.executeWithAuthRecovery(op1);
    const p2 = controller.executeWithAuthRecovery(op2);

    // Wait a microtask so both operations hit 401 and coalesce onto one recovery fetch
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchTokenMock).toHaveBeenCalledTimes(1);
    expect(recoveringStates).toEqual([true]);

    resolveFetch('fresh-token-999');

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe('ok-1:fresh-token-999');
    expect(r2).toBe('ok-2:fresh-token-999');
    expect(currentToken).toBe('fresh-token-999');
    expect(stored.get(STORAGE_AUTH_TOKEN_KEY)).toBe('fresh-token-999');
    expect(notices).toEqual([null]);
    expect(openedModals).toHaveLength(0);
    expect(recoveringStates).toEqual([true, false]);
    expect(op1).toHaveBeenCalledTimes(2);
    expect(op2).toHaveBeenCalledTimes(2);
  });

  it('opens AuthModal with clear notice when recovery fails, retry still 401s, or origin is non-loopback', async () => {
    // 1. Non-loopback origin -> skips fetchLocalAuthToken and opens modal
    const openedNonLoopback: Array<string | undefined> = [];
    const fetchNever = vi.fn<(baseUrl: string) => Promise<string>>();
    const nonLoopbackCtrl = createAuthRecoveryController(() => ({
      authToken: 'bad',
      setAuthToken: () => undefined,
      apiBaseUrl: 'https://remote.bureauhaus.dev',
      onOpenAuthModal: (msg) => openedNonLoopback.push(msg),
      fetchToken: fetchNever,
    }));

    await expect(
      nonLoopbackCtrl.executeWithAuthRecovery(async () => {
        throw new ApiRequestError('Unauthorized', 401, 'UNAUTHORIZED');
      }),
    ).rejects.toThrow('Unauthorized');
    expect(fetchNever).not.toHaveBeenCalled();
    expect(openedNonLoopback).toHaveLength(1);

    // 2. Loopback where retry still returns 401 -> retries once only, opens modal
    const openedRetry401: Array<string | undefined> = [];
    const always401Op = vi.fn(async () => {
      throw new ApiRequestError('Still unauthorized', 401, 'UNAUTHORIZED');
    });
    const retry401Ctrl = createAuthRecoveryController(() => ({
      authToken: 'old',
      setAuthToken: () => undefined,
      apiBaseUrl: 'http://localhost:8767',
      onOpenAuthModal: (msg) => openedRetry401.push(msg),
      storage: { setItem: () => undefined },
      fetchToken: async () => 'synced-token',
    }));

    await expect(retry401Ctrl.executeWithAuthRecovery(always401Op)).rejects.toThrow(
      'Still unauthorized',
    );
    expect(always401Op).toHaveBeenCalledTimes(2);
    expect(openedRetry401).toHaveLength(1);
    expect(openedRetry401[0]).toContain('bureauhaus token');

    // 3. Non-401 errors pass through without opening AuthModal
    const openedOther: Array<string | undefined> = [];
    const otherCtrl = createAuthRecoveryController(() => ({
      authToken: 'old',
      setAuthToken: () => undefined,
      apiBaseUrl: 'http://localhost:8767',
      onOpenAuthModal: (msg) => openedOther.push(msg),
      fetchToken: fetchNever,
    }));
    await expect(
      otherCtrl.executeWithAuthRecovery(async () => {
        throw new ApiRequestError('Version conflict', 409, 'CONFLICT');
      }),
    ).rejects.toThrow('Version conflict');
    expect(openedOther).toHaveLength(0);

    // 4. Loopback with requireAuthRead=true -> skips fetchLocalAuthToken and opens modal with hosted notice
    const openedHostedRead: Array<string | undefined> = [];
    const hostedReadCtrl = createAuthRecoveryController(() => ({
      authToken: '',
      setAuthToken: () => undefined,
      apiBaseUrl: 'http://127.0.0.1:8767',
      requireAuthRead: true,
      onOpenAuthModal: (msg) => openedHostedRead.push(msg),
      fetchToken: fetchNever,
    }));

    expect(await hostedReadCtrl.recoverLocalToken()).toBeNull();
    await expect(
      hostedReadCtrl.executeWithAuthRecovery(async () => {
        throw new ApiRequestError('Unauthorized', 401, 'UNAUTHORIZED');
      }),
    ).rejects.toThrow('Unauthorized');
    expect(fetchNever).not.toHaveBeenCalled();
    expect(openedHostedRead).toEqual([HOSTED_AUTH_REQUIRED_NOTICE]);
  });
});

describe('useProjectSync URL & SSE state helpers', () => {
  it('readProjectIdFromSearch and syncProjectIdToUrl manage ?project=<id> cleanly', () => {
    expect(readProjectIdFromSearch('?project=proj_alpha&tab=board')).toBe('proj_alpha');
    expect(readProjectIdFromSearch('project=%20proj_beta%20')).toBe('proj_beta');
    expect(readProjectIdFromSearch('?tab=board')).toBeNull();
    expect(readProjectIdFromSearch('')).toBeNull();

    expect(buildUrlWithProjectId('/board?tab=ops#top', 'proj_1')).toBe(
      '/board?tab=ops&project=proj_1#top',
    );
    expect(buildUrlWithProjectId('/board?project=old&tab=ops', 'new_id')).toBe(
      '/board?project=new_id&tab=ops',
    );
    expect(buildUrlWithProjectId('/board?project=old&tab=ops', null)).toBe(
      '/board?tab=ops',
    );

    const replaceState = vi.fn();
    const updated = syncProjectIdToUrl('proj_xyz', {
      locationLike: { pathname: '/', search: '?view=board', hash: '#cards' },
      historyLike: { replaceState },
    });
    expect(updated).toBe('/?view=board&project=proj_xyz#cards');
    expect(replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/?view=board&project=proj_xyz#cards',
    );

    // No-op replaceState when already matching
    const noopReplace = vi.fn();
    syncProjectIdToUrl('proj_xyz', {
      locationLike: { pathname: '/', search: '?view=board&project=proj_xyz', hash: '#cards' },
      historyLike: { replaceState: noopReplace },
    });
    expect(noopReplace).not.toHaveBeenCalled();
  });

  it('applyProjectsListResponse and applyProjectSseEvent sync projects & activeProjectId live', () => {
    const projA = makeProject('proj_a', 'Alpha');
    const projB = makeProject('proj_b', 'Beta');
    const projC = makeProject('proj_c', 'Gamma');

    const initial: ProjectSyncState = { projects: [], activeProjectId: null };
    const loaded = applyProjectsListResponse(
      initial,
      {
        active_project_id: 'proj_a',
        projects: [
          { ...projA, is_open: true, is_active: true },
          { ...projB, is_open: false, is_active: false },
        ],
      },
      null,
    );
    expect(loaded.activeProjectId).toBe('proj_a');
    expect(loaded.projects).toHaveLength(2);

    // 1. projects.changed adds proj_c without switching active project
    const afterAdd = applyProjectSseEvent(loaded, {
      event_type: 'projects.changed',
      active_project_id: 'proj_a',
      projects: [projA, projB, projC],
    });
    expect(afterAdd.nextState.projects.map((p) => p.id)).toEqual([
      'proj_a',
      'proj_b',
      'proj_c',
    ]);
    expect(afterAdd.nextState.activeProjectId).toBe('proj_a');
    expect(afterAdd.activeProjectChanged).toBe(false);
    expect(afterAdd.shouldRefreshProjects).toBe(true);

    // 2. project.switched moves activeProjectId to proj_b and signals board reload
    const afterSwitch = applyProjectSseEvent(afterAdd.nextState, {
      event_type: 'project.switched',
      active_project_id: 'proj_b',
      project: projB,
      projects: [projA, projB, projC],
    });
    expect(afterSwitch.nextState.activeProjectId).toBe('proj_b');
    expect(afterSwitch.nextState.projects.find((p) => p.id === 'proj_b')?.is_active).toBe(
      true,
    );
    expect(afterSwitch.activeProjectChanged).toBe(true);

    // 3. Removing currently active proj_b falls back to server active_project_id
    const afterRemove = applyProjectSseEvent(afterSwitch.nextState, {
      event_type: 'projects.changed',
      active_project_id: 'proj_c',
      removed_project_id: 'proj_b',
      projects: [projA, projC],
    });
    expect(afterRemove.nextState.activeProjectId).toBe('proj_c');
    expect(afterRemove.activeProjectChanged).toBe(true);
    expect(afterRemove.nextState.projects.map((p) => p.id)).toEqual([
      'proj_a',
      'proj_c',
    ]);
  });
});

describe('AuthModal rendering', () => {
  it('renders dark-matte auth modal with notice, Clear button, loopback Re-sync button, and bureauhaus token CLI command', () => {
    const loopbackHtml = renderToStaticMarkup(
      createElement(AuthModal, {
        initialToken: 'tok_1234',
        initialBaseUrl: 'http://127.0.0.1:8767',
        notice: 'Bearer token expired; sync or paste a fresh token.',
        onClose: () => undefined,
        onSave: () => undefined,
      }),
    );

    expect(loopbackHtml).toContain('role="dialog"');
    expect(loopbackHtml).toContain('aria-modal="true"');
    expect(loopbackHtml).toContain('Local Server Auth &amp; Endpoint');
    expect(loopbackHtml).toContain('Bearer token expired; sync or paste a fresh token.');
    expect(loopbackHtml).toContain('Clear');
    expect(loopbackHtml).toContain('Save &amp; Reconnect');
    expect(loopbackHtml).toContain('Re-sync Local Token');
    expect(loopbackHtml).toContain(AUTH_TOKEN_CLI_COMMAND);
    expect(loopbackHtml).toContain('http://127.0.0.1:8767');

    const remoteHtml = renderToStaticMarkup(
      createElement(AuthModal, {
        initialToken: '',
        initialBaseUrl: 'https://remote.bureauhaus.dev',
        notice: null,
        onClose: () => undefined,
        onSave: () => undefined,
      }),
    );

    expect(remoteHtml).not.toContain('Re-sync Local Token');
    expect(remoteHtml).toContain(AUTH_TOKEN_CLI_COMMAND);
  });
});
