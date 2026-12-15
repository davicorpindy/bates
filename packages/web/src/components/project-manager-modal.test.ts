import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ProjectDetailsResponse,
  type ProjectSummary,
  type WorkspaceDiscoveryResponse,
  fetchDiscoveredProjects,
} from '../api/client.js';
import {
  PROJECT_DETAIL_COLUMNS,
  ProjectManagerModal,
  formatProjectByteSize,
} from './ProjectManagerModal.js';

const DEMO_PROJECTS: ProjectSummary[] = [
  {
    id: 'bureauhaus',
    name: 'Bureauhaus Core',
    repo_path: '/Users/walter/Projects/bureauhaus',
    db_path: '/Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db',
    artifacts_dir: '/Users/walter/Projects/bureauhaus/.bureauhaus/artifacts',
    created_at: '2026-12-01T00:00:00.000Z',
    last_opened_at: '2026-12-14T12:00:00.000Z',
    is_open: true,
    is_active: true,
  },
  {
    id: 'clovis',
    name: 'Clovis EDA',
    repo_path: '/Users/walter/Projects/clovis',
    db_path: '/Users/walter/Projects/clovis/.bureauhaus/bureauhaus.db',
    artifacts_dir: '/Users/walter/Projects/clovis/.bureauhaus/artifacts',
    created_at: '2026-12-02T00:00:00.000Z',
    last_opened_at: '2026-12-14T11:00:00.000Z',
    is_open: false,
    is_active: false,
  },
];

const DEMO_DETAILS: ProjectDetailsResponse = {
  project: DEMO_PROJECTS[0]!,
  is_active: true,
  is_open: true,
  repo_exists: true,
  db_exists: true,
  db_size_bytes: 98_304,
  card_counts: {
    backlog: 4,
    ready: 2,
    in_progress: 3,
    review: 1,
    blocked: 0,
    done: 12,
    archived: 5,
  },
  active_agent_count: 3,
  pending_decision_count: 2,
  detected_dot_folders: ['.claude', '.gemini', '.agents'],
  detected_agent_files: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'],
};

const noopAuthRecovery = async <T,>(operation: (token: string) => Promise<T>): Promise<T> =>
  operation('test-token');

describe('ProjectManagerModal', () => {
  it('formats byte sizes cleanly for null, bytes, KB, and MB', () => {
    expect(formatProjectByteSize(null)).toBe('Not initialized');
    expect(formatProjectByteSize(undefined)).toBe('Not initialized');
    expect(formatProjectByteSize(512)).toBe('512 B');
    expect(formatProjectByteSize(98_304)).toBe('96.0 KB');
    expect(formatProjectByteSize(2 * 1024 * 1024)).toBe('2.00 MB');
  });

  it('renders project list, details, column counts, dot-folders, agent files, and actions', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectManagerModal, {
        projects: DEMO_PROJECTS,
        activeProjectId: 'bureauhaus',
        apiBaseUrl: 'http://127.0.0.1:8767',
        authToken: 'test-token',
        executeWithAuthRecovery: noopAuthRecovery,
        onClose: () => undefined,
        onSwitchProject: () => undefined,
        onProjectsChanged: () => undefined,
        onToast: () => undefined,
        initialSelectedProjectId: 'bureauhaus',
        initialDetails: DEMO_DETAILS,
        initialShowAddForm: true,
      }),
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Project Manager"');
    expect(html).toContain('2 registered');
    expect(html).toContain('Bureauhaus Core');
    expect(html).toContain('Clovis EDA');
    expect(html).toContain('Active');
    expect(html).toContain('Switch');
    expect(html).toContain('Rename');
    expect(html).toContain('Remove');
    expect(html).toContain('96.0 KB');
    expect(html).toContain('3');
    expect(html).toContain('active agents');
    expect(html).toContain('pending decisions');
    expect(html).toContain('.claude');
    expect(html).toContain('.gemini');
    expect(html).toContain('.agents');
    expect(html).toContain('AGENTS.md');
    expect(html).toContain('CLAUDE.md');
    expect(html).toContain('GEMINI.md');
    expect(html).toContain('Sync Agent Files');
    expect(html).toContain('Register Repository or File Inside Repository');

    for (const col of PROJECT_DETAIL_COLUMNS) {
      expect(html).toContain(col.label);
    }
  });

  it('disables Remove when only one project is registered', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectManagerModal, {
        projects: [DEMO_PROJECTS[0]!],
        activeProjectId: 'bureauhaus',
        apiBaseUrl: 'http://127.0.0.1:8767',
        authToken: 'test-token',
        executeWithAuthRecovery: noopAuthRecovery,
        onClose: () => undefined,
        onSwitchProject: () => undefined,
        onProjectsChanged: () => undefined,
        initialSelectedProjectId: 'bureauhaus',
        initialDetails: DEMO_DETAILS,
      }),
    );

    expect(html).toContain('aria-label="Remove Bureauhaus Core"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Cannot remove the only registered project');
  });

  it('renders Discover Mounted Repos candidates when discovery has roots and candidates, and hides it when roots are empty', () => {
    const discovery: WorkspaceDiscoveryResponse = {
      roots: ['/workspaces'],
      candidates: [
        {
          repo_path: '/workspaces/bureauhaus',
          name: 'Bureauhaus Core',
          already_registered: true,
          existing_project_id: 'bureauhaus',
          has_bureauhaus_db: true,
        },
        {
          repo_path: '/workspaces/new-app',
          name: 'new-app',
          already_registered: false,
          existing_project_id: null,
          has_bureauhaus_db: false,
        },
      ],
    };

    const htmlWithCandidates = renderToStaticMarkup(
      createElement(ProjectManagerModal, {
        projects: DEMO_PROJECTS,
        activeProjectId: 'bureauhaus',
        apiBaseUrl: 'http://127.0.0.1:8767',
        authToken: 'test-token',
        executeWithAuthRecovery: noopAuthRecovery,
        onClose: () => undefined,
        onSwitchProject: () => undefined,
        onProjectsChanged: () => undefined,
        initialSelectedProjectId: 'bureauhaus',
        initialDetails: DEMO_DETAILS,
        initialDiscovery: discovery,
      }),
    );

    expect(htmlWithCandidates).toContain('Discover Mounted Repos');
    expect(htmlWithCandidates).toContain('/workspaces/new-app');
    expect(htmlWithCandidates).toContain('new-app');
    expect(htmlWithCandidates).toContain('Register');
    expect(htmlWithCandidates).toContain('Registered');
    expect(htmlWithCandidates).toContain('DB');

    const htmlHidden = renderToStaticMarkup(
      createElement(ProjectManagerModal, {
        projects: DEMO_PROJECTS,
        activeProjectId: 'bureauhaus',
        apiBaseUrl: 'http://127.0.0.1:8767',
        authToken: 'test-token',
        executeWithAuthRecovery: noopAuthRecovery,
        onClose: () => undefined,
        onSwitchProject: () => undefined,
        onProjectsChanged: () => undefined,
        initialSelectedProjectId: 'bureauhaus',
        initialDetails: DEMO_DETAILS,
        initialDiscovery: { roots: [], candidates: [] },
      }),
    );

    expect(htmlHidden).not.toContain('Discover Mounted Repos');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetchDiscoveredProjects calls GET /api/projects/discover with bearer token', async () => {
    const payload: WorkspaceDiscoveryResponse = {
      roots: ['/workspaces'],
      candidates: [
        {
          repo_path: '/workspaces/demo',
          name: 'demo',
          already_registered: false,
          existing_project_id: null,
          has_bureauhaus_db: false,
        },
      ],
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchDiscoveredProjects('http://127.0.0.1:8767', 'secret-tok');
    expect(res).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8767/api/projects/discover');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer secret-tok');
  });
});
