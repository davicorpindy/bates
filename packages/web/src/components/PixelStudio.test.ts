import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentIdentity, BoardSnapshotOutput, EventRecord } from '@bureauhaus/core';
import {
  SSE_EVENT_TYPES,
  applySseEventToSnapshot,
  createDemoBoardData,
  retireAgent,
  retireIdleAgents,
} from '../api/client.js';
import { PixelStudio } from './PixelStudio.js';
import {
  resetStudioSimulationRegistry,
  resolveStudioViewKey,
  setStudioViewState,
} from '../studio/simulation-registry.js';

function makeSnapshot(activeAgents: BoardSnapshotOutput['active_agents'] = []): BoardSnapshotOutput {
  return {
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
    active_agents: activeAgents,
    latest_event_seq: 1,
    truncated: false,
  };
}

function makeAgent(
  id: string,
  status: AgentIdentity['status'],
  overrides: Partial<AgentIdentity> = {},
): AgentIdentity {
  return {
    id,
    display_name: id,
    department_id: 'core',
    seat_id: null,
    avatar_seed: id,
    avatar_config_json: '{}',
    status,
    current_card_id: null,
    latest_artifact_id: null,
    last_seen_at: '2026-12-16T03:00:00.000Z',
    role: 'subagent',
    ...overrides,
  };
}

describe('PixelStudio Send Home & Clear idle controls', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetStudioSimulationRegistry();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders Send Home for an inspected idle non-demo unleased actor and Clear idle (N) for idle count', () => {
    const nowMs = new Date(2026, 11, 16, 10, 0, 0).getTime();
    const agents: AgentIdentity[] = [
      makeAgent('idle-one', 'idle'),
      makeAgent('worker-one', 'working'),
      makeAgent('idle-two', 'idle', { department_id: 'qa' }),
    ];
    const snapshot = makeSnapshot([
      {
        id: 'idle-one',
        display_name: 'idle-one',
        department_id: 'core',
        status: 'idle',
        current_card_id: null,
      },
      {
        id: 'worker-one',
        display_name: 'worker-one',
        department_id: 'core',
        status: 'working',
        current_card_id: null,
      },
      {
        id: 'idle-two',
        display_name: 'idle-two',
        department_id: 'qa',
        status: 'idle',
        current_card_id: null,
      },
    ]);

    setStudioViewState(resolveStudioViewKey('proj-retire'), {
      zoomMode: 'fit',
      manualZoom: 1,
      panOffset: { x: 0, y: 0 },
      lightingMode: 'live',
      manualHour: 17.5,
      showDemoCrew: false,
      userPaused: null,
      pinnedTarget: { type: 'agent', agentId: 'idle-one' },
    });

    const markup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-retire',
        nowMs,
        snapshot,
        agents,
        onRetireAgent: async () => undefined,
        onRetireIdleAgents: async () => undefined,
      }),
    );

    expect(markup).toContain('>Send Home<');
    expect(markup).toContain('>Clear idle (2)<');
  });

  it('does NOT render Send Home when inspecting a working actor', () => {
    const nowMs = new Date(2026, 11, 16, 10, 0, 0).getTime();
    const agents: AgentIdentity[] = [
      makeAgent('idle-one', 'idle'),
      makeAgent('worker-one', 'working'),
    ];
    const snapshot = makeSnapshot([
      {
        id: 'idle-one',
        display_name: 'idle-one',
        department_id: 'core',
        status: 'idle',
        current_card_id: null,
      },
      {
        id: 'worker-one',
        display_name: 'worker-one',
        department_id: 'core',
        status: 'working',
        current_card_id: null,
      },
    ]);

    setStudioViewState(resolveStudioViewKey('proj-working'), {
      zoomMode: 'fit',
      manualZoom: 1,
      panOffset: { x: 0, y: 0 },
      lightingMode: 'live',
      manualHour: 17.5,
      showDemoCrew: false,
      userPaused: null,
      pinnedTarget: { type: 'agent', agentId: 'worker-one' },
    });

    const markup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-working',
        nowMs,
        snapshot,
        agents,
        onRetireAgent: async () => undefined,
        onRetireIdleAgents: async () => undefined,
      }),
    );

    expect(markup).not.toContain('Send Home');
    expect(markup).toContain('>Clear idle (1)<');
  });

  it('hides Clear idle (N) when N === 0 and hides Send Home for Demo Crew idle actors', () => {
    const nowMs = new Date(2026, 11, 16, 10, 0, 0).getTime();

    setStudioViewState(resolveStudioViewKey('proj-demo'), {
      zoomMode: 'fit',
      manualZoom: 1,
      panOffset: { x: 0, y: 0 },
      lightingMode: 'live',
      manualHour: 17.5,
      showDemoCrew: true,
      userPaused: null,
      pinnedTarget: { type: 'agent', agentId: 'crew-sound-diego' },
    });

    const demoMarkup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-demo',
        nowMs,
        snapshot: makeSnapshot([]),
        agents: [],
        onRetireAgent: async () => undefined,
        onRetireIdleAgents: async () => undefined,
      }),
    );

    expect(demoMarkup).not.toContain('Send Home');
    expect(demoMarkup).not.toContain('Clear idle');

    const workingOnlyMarkup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-busy',
        nowMs,
        snapshot: makeSnapshot([
          {
            id: 'busy-agent',
            display_name: 'busy-agent',
            department_id: 'core',
            status: 'working',
            current_card_id: null,
          },
        ]),
        agents: [makeAgent('busy-agent', 'working')],
        onRetireAgent: async () => undefined,
        onRetireIdleAgents: async () => undefined,
      }),
    );

    expect(workingOnlyMarkup).not.toContain('Send Home');
    expect(workingOnlyMarkup).not.toContain('Clear idle');
  });

  it('posts to agent offline and retire-idle endpoints with auth and updates state on agent.offline SSE events', async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, retired_count: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchSpy;

    await retireAgent(
      { baseUrl: 'http://127.0.0.1:8765', token: 'secret-tok', projectId: 'proj-1' },
      'agent/special',
    );
    await retireIdleAgents({
      baseUrl: 'http://127.0.0.1:8765',
      token: 'secret-tok',
      projectId: 'proj-1',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchSpy.mock.calls[0]!;
    expect(firstUrl).toBe(
      'http://127.0.0.1:8765/api/agents/agent%2Fspecial/offline?project=proj-1',
    );
    expect(firstInit?.method).toBe('POST');

    const [secondUrl, secondInit] = fetchSpy.mock.calls[1]!;
    expect(secondUrl).toBe(
      'http://127.0.0.1:8765/api/agents/retire-idle?project=proj-1',
    );
    expect(secondInit?.method).toBe('POST');

    expect(SSE_EVENT_TYPES).toContain('agent.offline');

    const baseState = createDemoBoardData();
    const idleAgent =
      baseState.agents.find((a) => a.status === 'idle') ?? baseState.agents[0]!;
    const offlineEvent: EventRecord = {
      seq: baseState.snapshot.latest_event_seq + 1,
      id: 'evt_agent_offline_1',
      event_type: 'agent.offline',
      entity_type: 'agent',
      entity_id: idleAgent.id,
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({ id: idleAgent.id, status: 'offline' }),
      payload_json: '{}',
      created_at: '2026-12-16T03:35:00.000Z',
    };

    const nextState = applySseEventToSnapshot(baseState, offlineEvent);
    expect(nextState.agents.find((a) => a.id === idleAgent.id)?.status).toBe('offline');
    expect(
      nextState.snapshot.active_agents.some((a) => a.id === idleAgent.id),
    ).toBe(false);
  });
});
