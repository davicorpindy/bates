import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { ProjectEntry } from '@bureauhaus/core';
import {
  type ProjectSseEventPayload,
  type ProjectSummary,
  type ProjectsListResponse,
  fetchProjects,
} from '../api/client.js';

export interface ProjectSyncState {
  projects: ProjectSummary[];
  activeProjectId: string | null;
}

export interface ProjectSseReduceResult {
  nextState: ProjectSyncState;
  activeProjectChanged: boolean;
  shouldRefreshProjects: boolean;
}

export interface UrlLocationLike {
  pathname: string;
  search: string;
  hash: string;
}

export interface UrlHistoryLike {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

export interface SyncProjectUrlOptions {
  locationLike?: UrlLocationLike | null | undefined;
  historyLike?: UrlHistoryLike | null | undefined;
}

export interface UseProjectSyncOptions {
  apiBaseUrl: string;
  authToken: string;
  onBoardReload?:
    | ((projectId: string | null, options?: { resetEvents?: boolean }) => void | Promise<void>)
    | undefined;
  syncUrl?: boolean | undefined;
  fetchProjectsFn?:
    | ((apiBaseUrl: string, authToken?: string) => Promise<ProjectsListResponse>)
    | undefined;
}

export interface UseProjectSyncResult {
  projects: ProjectSummary[];
  activeProjectId: string | null;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setActiveProjectId: Dispatch<SetStateAction<string | null>>;
  refreshProjects: (preferredProjectId?: string | null) => Promise<string | null>;
  selectActiveProject: (
    projectId: string | null,
    options?: { reloadBoard?: boolean; resetEvents?: boolean },
  ) => void;
  handleProjectSseEvent: (event: ProjectSseEventPayload) => Promise<void>;
}

/**
 * Reads `?project=<id>` from a URL search string, returning null when absent or blank.
 */
export function readProjectIdFromSearch(search: string): string | null {
  const normalizedSearch = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(normalizedSearch);
  const raw = params.get('project')?.trim() ?? '';
  return raw.length > 0 ? raw : null;
}

/**
 * Builds a relative URL preserving pathname, other query params, and hash while
 * setting or removing `?project=<id>`.
 */
export function buildUrlWithProjectId(
  currentRelativeUrl: string,
  projectId: string | null | undefined,
): string {
  const hashIdx = currentRelativeUrl.indexOf('#');
  const beforeHash = hashIdx === -1 ? currentRelativeUrl : currentRelativeUrl.slice(0, hashIdx);
  const hashPart = hashIdx === -1 ? '' : currentRelativeUrl.slice(hashIdx);

  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);

  const params = new URLSearchParams(queryPart);
  const trimmed = projectId?.trim() ?? '';
  if (trimmed.length > 0) {
    params.set('project', trimmed);
  } else {
    params.delete('project');
  }

  const serialized = params.toString();
  return `${pathPart}${serialized.length > 0 ? `?${serialized}` : ''}${hashPart}`;
}

/**
 * Synchronizes `?project=<id>` into browser history via `history.replaceState`
 * without triggering a full page navigation.
 */
export function syncProjectIdToUrl(
  projectId: string | null | undefined,
  options?: SyncProjectUrlOptions,
): string | null {
  const loc =
    options?.locationLike !== undefined
      ? options.locationLike
      : typeof window !== 'undefined'
        ? window.location
        : null;
  if (!loc) {
    return null;
  }

  const currentUrl = `${loc.pathname}${loc.search}${loc.hash}`;
  const nextUrl = buildUrlWithProjectId(currentUrl, projectId);
  const hist =
    options?.historyLike !== undefined
      ? options.historyLike
      : typeof window !== 'undefined'
        ? window.history
        : null;

  if (hist && nextUrl !== currentUrl) {
    hist.replaceState(null, '', nextUrl);
  }
  return nextUrl;
}

export function normalizeProjectSummaries(
  entries: ReadonlyArray<ProjectEntry | ProjectSummary>,
  activeProjectId: string | null,
): ProjectSummary[] {
  return entries.map((entry) => {
    const isOpen = 'is_open' in entry ? entry.is_open : entry.id === activeProjectId;
    return {
      ...entry,
      is_open: isOpen,
      is_active: entry.id === activeProjectId,
    };
  });
}

export function applyProjectsListResponse(
  state: ProjectSyncState,
  response: ProjectsListResponse,
  preferredProjectId?: string | null,
): ProjectSyncState {
  const preferred = preferredProjectId?.trim() ?? '';
  const hasPreferred =
    preferred.length > 0 && response.projects.some((p) => p.id === preferred);

  const serverActive = response.active_project_id?.trim() ?? '';
  const hasServerActive =
    serverActive.length > 0 && response.projects.some((p) => p.id === serverActive);

  const resolvedActiveId = hasPreferred
    ? preferred
    : hasServerActive
      ? serverActive
      : response.projects[0]?.id ?? null;

  return {
    projects: normalizeProjectSummaries(response.projects, resolvedActiveId),
    activeProjectId: resolvedActiveId,
  };
}

/**
 * Pure reducer applying `projects.changed` or `project.switched` SSE payloads
 * without requiring DOM APIs.
 */
export function applyProjectSseEvent(
  state: ProjectSyncState,
  event: ProjectSseEventPayload,
): ProjectSseReduceResult {
  const prevServerActiveId =
    state.projects.find((p) => p.is_active)?.id ?? state.activeProjectId;

  if (event.event_type === 'project.switched') {
    const nextActiveId =
      event.active_project_id ?? event.project?.id ?? state.activeProjectId;

    let nextProjects: ProjectSummary[];
    if (Array.isArray(event.projects)) {
      nextProjects = normalizeProjectSummaries(event.projects, nextActiveId);
    } else if (event.project) {
      const exists = state.projects.some((p) => p.id === event.project?.id);
      const base = exists
        ? state.projects.map((p) =>
            p.id === event.project?.id ? { ...p, ...event.project } : p,
          )
        : [...state.projects, event.project];
      nextProjects = normalizeProjectSummaries(base, nextActiveId);
    } else {
      nextProjects = normalizeProjectSummaries(state.projects, nextActiveId);
    }

    return {
      nextState: {
        projects: nextProjects,
        activeProjectId: nextActiveId,
      },
      activeProjectChanged: nextActiveId !== state.activeProjectId,
      shouldRefreshProjects: true,
    };
  }

  // projects.changed
  const rawEntries: ReadonlyArray<ProjectEntry | ProjectSummary> = Array.isArray(
    event.projects,
  )
    ? event.projects
    : state.projects.filter((p) => p.id !== event.removed_project_id);

  const currentStillExists =
    state.activeProjectId !== null &&
    rawEntries.some((p) => p.id === state.activeProjectId);

  const serverActiveChanged =
    event.active_project_id !== null &&
    event.active_project_id !== prevServerActiveId &&
    rawEntries.some((p) => p.id === event.active_project_id);

  let nextActiveId = state.activeProjectId;
  if (!currentStillExists || serverActiveChanged) {
    if (
      event.active_project_id !== null &&
      rawEntries.some((p) => p.id === event.active_project_id)
    ) {
      nextActiveId = event.active_project_id;
    } else {
      nextActiveId = rawEntries[0]?.id ?? null;
    }
  }

  return {
    nextState: {
      projects: normalizeProjectSummaries(rawEntries, nextActiveId),
      activeProjectId: nextActiveId,
    },
    activeProjectChanged: nextActiveId !== state.activeProjectId,
    shouldRefreshProjects: true,
  };
}

export function useProjectSync(
  options: UseProjectSyncOptions,
): UseProjectSyncResult {
  const syncUrl = options.syncUrl !== false;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    if (!syncUrl || typeof window === 'undefined') {
      return null;
    }
    return readProjectIdFromSearch(window.location.search);
  });

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const stateRef = useRef<ProjectSyncState>({ projects, activeProjectId });
  stateRef.current = { projects, activeProjectId };

  useEffect(() => {
    if (!syncUrl) {
      return;
    }
    syncProjectIdToUrl(activeProjectId);
  }, [activeProjectId, syncUrl]);

  const refreshProjects = useCallback(
    async (preferredProjectId?: string | null): Promise<string | null> => {
      const current = optionsRef.current;
      const fetchFn = current.fetchProjectsFn ?? fetchProjects;
      const response = await fetchFn(current.apiBaseUrl, current.authToken);
      const preferred =
        preferredProjectId !== undefined
          ? preferredProjectId
          : stateRef.current.activeProjectId;
      const next = applyProjectsListResponse(
        stateRef.current,
        response,
        preferred,
      );
      stateRef.current = next;
      setProjects(next.projects);
      setActiveProjectId(next.activeProjectId);
      if (current.syncUrl !== false) {
        syncProjectIdToUrl(next.activeProjectId);
      }
      return next.activeProjectId;
    },
    [],
  );

  const selectActiveProject = useCallback(
    (
      projectId: string | null,
      selectOptions?: { reloadBoard?: boolean; resetEvents?: boolean },
    ) => {
      const normalized =
        projectId !== null && projectId.trim().length > 0
          ? projectId.trim()
          : null;
      stateRef.current = {
        projects: normalizeProjectSummaries(
          stateRef.current.projects,
          normalized,
        ),
        activeProjectId: normalized,
      };
      setProjects(stateRef.current.projects);
      setActiveProjectId(normalized);
      if (optionsRef.current.syncUrl !== false) {
        syncProjectIdToUrl(normalized);
      }
      if (selectOptions?.reloadBoard !== false) {
        void optionsRef.current.onBoardReload?.(normalized, {
          resetEvents: selectOptions?.resetEvents ?? true,
        });
      }
    },
    [],
  );

  const handleProjectSseEvent = useCallback(
    async (event: ProjectSseEventPayload): Promise<void> => {
      const previousActiveId = stateRef.current.activeProjectId;
      const reduced = applyProjectSseEvent(stateRef.current, event);
      stateRef.current = reduced.nextState;
      setProjects(reduced.nextState.projects);
      setActiveProjectId(reduced.nextState.activeProjectId);

      if (optionsRef.current.syncUrl !== false && reduced.activeProjectChanged) {
        syncProjectIdToUrl(reduced.nextState.activeProjectId);
      }

      let resolvedActiveId = reduced.nextState.activeProjectId;
      if (reduced.shouldRefreshProjects) {
        try {
          const preferred =
            event.event_type === 'project.switched'
              ? reduced.nextState.activeProjectId
              : reduced.activeProjectChanged
                ? reduced.nextState.activeProjectId
                : previousActiveId;
          resolvedActiveId = await refreshProjects(preferred);
        } catch {
          // Keep optimistic SSE state if /api/projects refresh fails transiently
        }
      }

      if (
        reduced.activeProjectChanged ||
        resolvedActiveId !== previousActiveId
      ) {
        await optionsRef.current.onBoardReload?.(resolvedActiveId, {
          resetEvents: true,
        });
      }
    },
    [refreshProjects],
  );

  return {
    projects,
    activeProjectId,
    setProjects,
    setActiveProjectId,
    refreshProjects,
    selectActiveProject,
    handleProjectSseEvent,
  };
}
