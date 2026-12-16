import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord } from '@bates/core';
import { App } from '../App.js';
import {
  type BoardCardView,
  type Department,
  applySseEventToSnapshot,
  cardToView,
  createDemoBoardData,
  fetchOpsBoardState,
  getWaitingDepartmentCapacity,
  isDepartmentAtCapacity,
  resolveDepartmentActiveCount,
  updateAllDepartmentWipLimits,
  updateDepartmentWipLimit,
} from '../api/client.js';
import { GraphView } from './GraphView.js';
import { OpsBoard } from './OpsBoard.js';
import { WorkerLimitsModal } from './WorkerLimitsModal.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

function makeDept(overrides: Partial<Department> = {}): Department {
  return {
    id: overrides.id ?? 'ui',
    name: overrides.name ?? 'Frontend UI',
    hue: overrides.hue ?? '#2bb3a3',
    wip_limit: overrides.wip_limit ?? 4,
    model_policy_json: '{}',
    budget_cap_usd: null,
    room_zone_json: '{}',
    created_at: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

function makeCard(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: overrides.id ?? 'card_1',
    title: overrides.title ?? 'Sample worker limit card',
    description: overrides.description ?? 'Task details',
    column: overrides.column ?? 'ready',
    priority: overrides.priority ?? 'P1',
    rank: overrides.rank ?? '000010',
    department: overrides.department === undefined ? 'ui' : overrides.department,
    repo: 'bates',
    branch: null,
    worktree_path: null,
    pr_url: null,
    target_release: 'v1.3.0',
    semver_bump: 'minor',
    version: overrides.version ?? 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [],
    metadata_json: '{}',
    group_id: overrides.group_id === undefined ? 'grp_ui' : overrides.group_id,
    display_seq: overrides.display_seq ?? 1,
    display_id: overrides.display_id ?? 'UI-07',
    waiting_for_human: overrides.waiting_for_human ?? false,
    question_text: null,
    asked_at: null,
    asked_by: null,
    started_by: null,
    manual_order: 0,
    yolo_mode: 'off',
    derived_blocked: overrides.derived_blocked ?? false,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  });
  return { ...base, ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UI-07 Worker Limits Modal, Capacity Badges & Department API', () => {
  it('renders WorkerLimitsModal with alphabetical departments, Unlimited (∞), At Cap pills, and global quick-set bar', () => {
    const departments: Department[] = [
      makeDept({ id: 'ui', name: 'Frontend UI', wip_limit: 4, active_count: 4, at_capacity: true }),
      makeDept({ id: 'core', name: 'Core Systems', wip_limit: 0, active_count: 2, at_capacity: false }),
      makeDept({ id: 'art', name: 'Pixel Studio', wip_limit: 3, active_count: 1, at_capacity: false }),
    ];

    const markup = renderToStaticMarkup(
      createElement(WorkerLimitsModal, {
        departments,
        cards: [],
        onUpdateDepartment: async () => undefined,
        onUpdateAll: async () => undefined,
        onClose: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="worker-limits-modal"');
    expect(markup).toContain('Worker Limits');
    expect(markup).toContain('0 = Unlimited');
    expect(markup).toContain('Set all departments');
    expect(markup).toContain('>Unlimited</span>');
    expect(markup).toContain('>4</button>');
    expect(markup).toContain('>8</button>');
    expect(markup).toContain('Apply');

    // Alphabetical ordering: art -> core -> ui
    const artIdx = markup.indexOf('worker-limit-row-art');
    const coreIdx = markup.indexOf('worker-limit-row-core');
    const uiIdx = markup.indexOf('worker-limit-row-ui');
    expect(artIdx).toBeGreaterThan(-1);
    expect(coreIdx).toBeGreaterThan(artIdx);
    expect(uiIdx).toBeGreaterThan(coreIdx);

    // Unlimited readout & At Cap highlight
    expect(markup).toContain('2 / ∞');
    expect(markup).toContain('4 / 4');
    expect(markup).toContain('At Cap');
    expect(markup).toContain('var(--bh-state-todo)');
    expect(markup).toContain('var(--bh-state-review)');
    expect(markup).toContain('var(--bh-scrim)');
  });

  it('enforces zero raw #hex or rgba()/rgb() literals in WorkerLimitsModal.tsx', () => {
    const modalSrc = readFileSync(resolve(THIS_DIR, 'WorkerLimitsModal.tsx'), 'utf8');
    expect(modalSrc.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    expect(modalSrc.match(/rgba?\s*\(/gi) ?? []).toEqual([]);
    expect(modalSrc).toContain('bh-touch-target');
    expect(modalSrc).toContain('focus-visible:');
  });

  it('preserves server-returned departments in fetchOpsBoardState and only synthesizes when omitted', async () => {
    const serverDept = makeDept({
      id: 'ui',
      name: 'Frontend UI',
      wip_limit: 4,
      active_count: 4,
      at_capacity: true,
    });
    const card = makeCard({ id: 'c_ui_1', department: 'ui', column: 'ready' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const jsonHeaders = { 'content-type': 'application/json' };
      if (url.includes('/api/board')) {
        return new Response(
          JSON.stringify({
            counts: {
              backlog: 0,
              ready: 1,
              in_progress: 0,
              review: 0,
              blocked: 0,
              done: 0,
              archived: 0,
            },
            cards: [card],
            ready_count: 1,
            active_agents: [],
            latest_event_seq: 10,
            truncated: false,
            departments: [serverDept],
          }),
          { status: 200, headers: jsonHeaders },
        );
      }
      if (url.includes('/api/cards')) {
        return new Response(JSON.stringify([card]), { status: 200, headers: jsonHeaders });
      }
      if (url.includes('/api/agents')) {
        return new Response(JSON.stringify({ agents: [] }), { status: 200, headers: jsonHeaders });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: jsonHeaders });
    });

    vi.stubGlobal('fetch', fetchMock);

    const state = await fetchOpsBoardState({
      baseUrl: 'http://127.0.0.1:8767',
      token: 'tok_test',
      projectId: 'proj_1',
    });

    expect(state.departments).toEqual([serverDept]);

    // When server omits `departments`, fallback synthesizes card + default departments
    const fetchWithoutDepts = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const jsonHeaders = { 'content-type': 'application/json' };
      if (url.includes('/api/board')) {
        return new Response(
          JSON.stringify({
            counts: {
              backlog: 0,
              ready: 1,
              in_progress: 0,
              review: 0,
              blocked: 0,
              done: 0,
              archived: 0,
            },
            cards: [card],
            ready_count: 1,
            active_agents: [],
            latest_event_seq: 10,
            truncated: false,
          }),
          { status: 200, headers: jsonHeaders },
        );
      }
      if (url.includes('/api/cards')) {
        return new Response(JSON.stringify([card]), { status: 200, headers: jsonHeaders });
      }
      if (url.includes('/api/agents')) {
        return new Response(JSON.stringify({ agents: [] }), { status: 200, headers: jsonHeaders });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: jsonHeaders });
    });

    vi.stubGlobal('fetch', fetchWithoutDepts);

    const fallbackState = await fetchOpsBoardState({
      baseUrl: 'http://127.0.0.1:8767',
      token: 'tok_test',
    });

    expect(fallbackState.departments.some((d) => d.id === 'ui' && d.wip_limit === 0)).toBe(true);
    expect(fallbackState.departments.some((d) => d.id === 'core' && d.wip_limit === 0)).toBe(true);
  });

  it('calls PATCH /api/departments/:id and PATCH /api/departments cleanly and throws on errors', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const updatedUi = makeDept({ id: 'ui', wip_limit: 6, active_count: 4, at_capacity: false });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        calls.push({ url, method, body });

        if (url.includes('/api/departments/ui')) {
          return new Response(
            JSON.stringify({ department: updatedUi, departments: [updatedUi] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ departments: [updatedUi] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const singleRes = await updateDepartmentWipLimit('ui', 6, 'proj_1');
    expect(singleRes.department.wip_limit).toBe(6);
    expect(calls[0]?.method).toBe('PATCH');
    expect(calls[0]?.url).toContain('/api/departments/ui?project=proj_1');
    expect((calls[0]?.body as { wip_limit: number }).wip_limit).toBe(6);

    const allRes = await updateAllDepartmentWipLimits(0, 'proj_1');
    expect(allRes.departments).toHaveLength(1);
    expect(calls[1]?.method).toBe('PATCH');
    expect(calls[1]?.url).toContain('/api/departments?project=proj_1');
    expect((calls[1]?.body as { wip_limit: number }).wip_limit).toBe(0);

    await expect(updateDepartmentWipLimit('ui', -1)).rejects.toThrow(/integer >= 0/i);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Invalid wip_limit' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    await expect(updateDepartmentWipLimit('ui', 2)).rejects.toThrow(/Invalid wip_limit/);
  });

  it('evaluates capacity helpers and updates departments on department.upserted SSE events', () => {
    const unlimited = makeDept({ id: 'core', wip_limit: 0, active_count: 10, at_capacity: true });
    expect(isDepartmentAtCapacity(unlimited)).toBe(false);

    const cappedByCount = makeDept({ id: 'ui', wip_limit: 2, active_count: undefined });
    const cards = [
      makeCard({ id: 'a1', department: 'ui', column: 'in_progress' }),
      makeCard({ id: 'a2', department: 'ui', column: 'in_progress' }),
      makeCard({ id: 'r1', department: 'ui', column: 'ready' }),
    ];
    expect(resolveDepartmentActiveCount(cappedByCount, cards)).toBe(2);
    expect(isDepartmentAtCapacity(cappedByCount, 2)).toBe(true);
    expect(isDepartmentAtCapacity(cappedByCount, 1)).toBe(false);

    expect(getWaitingDepartmentCapacity(cards[2]!, [cappedByCount], cards)?.active).toBe(2);

    const demo = createDemoBoardData(1_700_000_000_000);
    const sseEvent: EventRecord = {
      seq: demo.snapshot.latest_event_seq + 1,
      id: 'evt_dept_1',
      event_type: 'department.upserted',
      entity_type: 'department',
      entity_id: 'core',
      actor_type: 'user',
      actor_id: 'local-operator',
      agent_model: null,
      session_id: null,
      idempotency_key: null,
      before_json: null,
      after_json: JSON.stringify({
        id: 'core',
        name: 'Core Systems',
        wip_limit: 8,
        active_count: 2,
        at_capacity: false,
      }),
      payload_json: '{}',
      created_at: '2026-12-16T21:00:00.000Z',
    };
    const nextState = applySseEventToSnapshot(demo, sseEvent);
    const updatedCore = nextState.departments.find((d) => d.id === 'core');
    expect(updatedCore?.wip_limit).toBe(8);
    expect(updatedCore?.at_capacity).toBe(false);
  });

  it('renders Waiting · {dept} {active}/{limit} pill in OpsBoard and GraphView ONLY on unblocked ready cards at capacity', () => {
    const uiAtCap = makeDept({ id: 'ui', wip_limit: 4, active_count: 4, at_capacity: true });
    const coreUnlimited = makeDept({ id: 'core', wip_limit: 0, active_count: 5, at_capacity: false });
    const qaUnderCap = makeDept({ id: 'qa', wip_limit: 3, active_count: 1, at_capacity: false });

    const readyAtCap = makeCard({
      id: 'c_ready_cap',
      display_id: 'UI-01',
      column: 'ready',
      department: 'ui',
      blocked_by: [],
      derived_blocked: false,
    });
    const readyDepBlocked = makeCard({
      id: 'c_ready_dep_blk',
      display_id: 'UI-02',
      column: 'ready',
      department: 'ui',
      blocked_by: ['c_upstream'],
      derived_blocked: true,
    });
    const readyUnlimited = makeCard({
      id: 'c_ready_unlim',
      display_id: 'CORE-01',
      column: 'ready',
      department: 'core',
      blocked_by: [],
      derived_blocked: false,
    });
    const readyUnderCap = makeCard({
      id: 'c_ready_under',
      display_id: 'QA-01',
      column: 'ready',
      department: 'qa',
      blocked_by: [],
      derived_blocked: false,
    });
    const inProgressUi = makeCard({
      id: 'c_doing_ui',
      display_id: 'UI-03',
      column: 'in_progress',
      department: 'ui',
    });

    const cards = [readyAtCap, readyDepBlocked, readyUnlimited, readyUnderCap, inProgressUi];
    const departments = [uiAtCap, coreUnlimited, qaUnderCap];

    const opsMarkup = renderToStaticMarkup(
      createElement(OpsBoard, {
        cards,
        agents: [],
        departments,
        nowMs: 1_700_000_000_000,
        movingCardId: null,
        onSelectCard: () => undefined,
        onMoveCard: () => undefined,
        onOpenNewCard: () => undefined,
        onOpenWorkerLimits: () => undefined,
      }),
    );

    const opsWaitingPills = opsMarkup.match(/data-testid="card-waiting-capacity-pill"/g) ?? [];
    expect(opsWaitingPills).toHaveLength(1);
    expect(opsMarkup).toContain('Waiting · ui 4/4');
    expect(opsMarkup).not.toContain('Waiting · core');
    expect(opsMarkup).not.toContain('Waiting · qa');

    const graphMarkup = renderToStaticMarkup(
      createElement(GraphView, {
        cards,
        groups: [],
        dependencies: [],
        departments,
        selectedCardId: null,
        selectedCardIds: new Set<string>(),
        onSelectCard: () => undefined,
        onToggleMultiSelect: () => undefined,
        onAddDependency: () => undefined,
        onRemoveDependency: () => undefined,
        onReorderGroup: () => undefined,
        onOpenWorkerLimits: () => undefined,
      }),
    );

    const graphWaitingPills = graphMarkup.match(/data-testid="graph-waiting-capacity-pill"/g) ?? [];
    expect(graphWaitingPills).toHaveLength(1);
    expect(graphMarkup).toContain('Waiting · ui 4/4');
    expect(graphMarkup).not.toContain('Waiting · core');
    expect(graphMarkup).not.toContain('Waiting · qa');
  });

  it('renders Workers button inside the single-row command bar in App', () => {
    const markup = renderToStaticMarkup(createElement(App));
    expect(markup).toContain('data-testid="worker-limits-button"');
    expect(markup).toContain('Workers · 0');
  });
});
