import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { EventRecord, Receipt } from '@bureauhaus/core';
import {
  BookOpen,
  FolderGit2,
  FolderPlus,
  KeyRound,
  Layers,
  Moon,
  Plus,
  Radio,
  RefreshCw,
  Rocket,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {
  ApiRequestError,
  type BoardCardView,
  type ConnectionMode,
  type CreateCardPayload,
  DEFAULT_OPERATOR_ACTOR,
  type HealthStatusUpdate,
  type OpsBoardColumn,
  type OpsBoardState,
  type ProjectSummary,
  applySseEventToSnapshot,
  buildOccMovePayload,
  createCardOnServer,
  createDemoBoardData,
  extractMetaBearerToken,
  fetchCardReceipts,
  fetchHealthStatus,
  fetchOpsBoardState,
  fetchProjects,
  filterCards,
  getDepartmentHue,
  hasServerVersionMismatch,
  patchCardWithOcc,
  registerProjectOnServer,
  subscribeToBoardEvents,
  switchProjectOnServer,
} from './api/client.js';
import { ActivityLog } from './components/ActivityLog.js';
import { CardModal, NewCardModal } from './components/CardModal.js';
import { DecisionsBoard } from './components/DecisionsBoard.js';
import { OpsBoard } from './components/OpsBoard.js';
import { PixelStudio } from './components/PixelStudio.js';
import { ReleaseTrain } from './components/ReleaseTrain.js';
import { SetupGuideModal } from './components/SetupGuideModal.js';
import { UpdateBanner } from './components/UpdateBanner.js';

type ActiveView = 'board' | 'studio' | 'decisions' | 'releases';
type ThemeMode = 'dark' | 'light';

const STORAGE_THEME = 'bureauhaus.theme';
const STORAGE_RGB_FRINGE = 'bureauhaus.rgb_fringe';
const STORAGE_TOKEN = 'bureauhaus.auth_token';
const STORAGE_BASE_URL = 'bureauhaus.api_base_url';

function readStorage(key: string, fallback: string): string {
  if (typeof window === 'undefined') {
    return fallback;
  }
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function App() {
  const [activeView, setActiveView] = useState<ActiveView>('board');
  const [theme, setTheme] = useState<ThemeMode>(() =>
    readStorage(STORAGE_THEME, 'dark') === 'light' ? 'light' : 'dark',
  );
  const [rgbFringe, setRgbFringe] = useState<boolean>(
    () => readStorage(STORAGE_RGB_FRINGE, 'false') === 'true',
  );
  const [authToken, setAuthToken] = useState<string>(() => {
    const metaToken = extractMetaBearerToken();
    if (metaToken.length > 0) {
      writeStorage(STORAGE_TOKEN, metaToken);
      return metaToken;
    }
    return readStorage(STORAGE_TOKEN, '');
  });
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => readStorage(STORAGE_BASE_URL, ''));

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [loadedProjectKey, setLoadedProjectKey] = useState<string>('default');
  const [switchingProject, setSwitchingProject] = useState<boolean>(false);
  const [showAddProjectModal, setShowAddProjectModal] = useState<boolean>(false);
  const [addingProject, setAddingProject] = useState<boolean>(false);
  const [addProjectError, setAddProjectError] = useState<string | null>(null);

  const [boardState, setBoardState] = useState<OpsBoardState>(() => createDemoBoardData());
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>('preview');
  const [loading, setLoading] = useState<boolean>(true);
  const [initialServerVersion, setInitialServerVersion] = useState<string | null>(null);
  const [latestServerVersion, setLatestServerVersion] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<HealthStatusUpdate | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [departmentFilter, setDepartmentFilter] = useState<string | null>(null);
  const [logCollapsed, setLogCollapsed] = useState<boolean>(false);

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [receiptsLoading, setReceiptsLoading] = useState<boolean>(false);
  const [movingCardId, setMovingCardId] = useState<string | null>(null);

  const [showNewCardModal, setShowNewCardModal] = useState<boolean>(false);
  const [creatingCard, setCreatingCard] = useState<boolean>(false);
  const [createCardError, setCreateCardError] = useState<string | null>(null);

  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [showSetupModal, setShowSetupModal] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{
    kind: 'error' | 'info';
    text: string;
  } | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [decisionsRefreshSeq, setDecisionsRefreshSeq] = useState<number>(0);
  const [releasesRefreshSeq, setReleasesRefreshSeq] = useState<number>(0);
  const activeProjectKeyRef = useRef<string>('default');

  useEffect(() => {
    const metaToken = extractMetaBearerToken(document);
    if (metaToken.length > 0) {
      setAuthToken((prev) => (prev === metaToken ? prev : metaToken));
      writeStorage(STORAGE_TOKEN, metaToken);
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    writeStorage(STORAGE_THEME, theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.rgbFringe = rgbFringe ? 'true' : 'false';
    writeStorage(STORAGE_RGB_FRINGE, rgbFringe ? 'true' : 'false');
  }, [rgbFringe]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === '1') {
        setActiveView('board');
      } else if (event.key === '2' || event.key === 's' || event.key === 'S') {
        setActiveView('studio');
      } else if (event.key === '3' || event.key === 'd' || event.key === 'D') {
        setActiveView('decisions');
      } else if (event.key === '4' || event.key === 'r' || event.key === 'R') {
        setActiveView('releases');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showToast = useCallback((kind: 'error' | 'info', text: string) => {
    setToastMessage({ kind, text });
  }, []);

  useEffect(() => {
    if (!toastMessage) {
      return;
    }
    const timeout = window.setTimeout(() => setToastMessage(null), 4500);
    return () => window.clearTimeout(timeout);
  }, [toastMessage]);

  const loadBoard = useCallback(
    async (
      targetProjectId?: string | null,
      options?: { resetEvents?: boolean; silent?: boolean },
    ) => {
      const effectiveProjectId =
        targetProjectId !== undefined ? targetProjectId : activeProjectId;
      const targetKey = effectiveProjectId ?? 'default';
      const isSilent = options?.silent === true;
      if (!isSilent) {
        activeProjectKeyRef.current = targetKey;
        setLoading(true);
      }
      try {
        const live = await fetchOpsBoardState({
          baseUrl: apiBaseUrl,
          token: authToken,
          projectId: effectiveProjectId,
        });
        if (isSilent && activeProjectKeyRef.current !== targetKey) {
          return;
        }
        setBoardState((prev) => ({
          ...live,
          receiptsByCard: {
            ...prev.receiptsByCard,
            ...live.receiptsByCard,
          },
          artifactsByCard: {
            ...prev.artifactsByCard,
            ...live.artifactsByCard,
          },
          events:
            !options?.resetEvents &&
            prev.events.length > 0 &&
            connectionMode !== 'preview' &&
            loadedProjectKey === targetKey
              ? prev.events
              : live.events,
        }));
        setLoadedProjectKey(targetKey);
        setConnectionMode('live');
      } catch {
        if (!isSilent) {
          setConnectionMode('preview');
          setBoardState((prev) => (prev.cards.length > 0 ? prev : createDemoBoardData()));
        }
      } finally {
        if (!isSilent) {
          setLoading(false);
        }
      }
    },
    [activeProjectId, apiBaseUrl, authToken, connectionMode, loadedProjectKey],
  );

  const loadBoardRef = useRef(loadBoard);
  loadBoardRef.current = loadBoard;

  const loadWorkspace = useCallback(async () => {
    let resolvedProjectId: string | null | undefined = activeProjectId;
    try {
      const projRes = await fetchProjects(apiBaseUrl, authToken);
      setProjects(projRes.projects);
      resolvedProjectId =
        projRes.active_project_id ?? projRes.projects[0]?.id ?? null;
      setActiveProjectId(resolvedProjectId);
    } catch {
      // Server may be offline or not expose /api/projects
    }
    await loadBoard(resolvedProjectId, { resetEvents: true });
  }, [activeProjectId, apiBaseUrl, authToken, loadBoard]);

  useEffect(() => {
    setInitialServerVersion(null);
    setLatestServerVersion(null);
    setUpdateInfo(null);
    void loadWorkspace();
    // Initial load and whenever API base URL changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  useEffect(() => {
    if (connectionMode === 'preview') {
      return;
    }
    let cancelled = false;
    void fetchHealthStatus(apiBaseUrl)
      .then((health) => {
        if (cancelled) {
          return;
        }
        const trimmedVersion =
          typeof health.version === 'string' ? health.version.trim() : '';
        if (trimmedVersion.length > 0) {
          setInitialServerVersion((prev) => prev ?? trimmedVersion);
          setLatestServerVersion((prev) => prev ?? trimmedVersion);
        }
        setUpdateInfo(health.update ?? null);
      })
      .catch(() => {
        // /api/health may be temporarily unreachable or omitted in preview
      });
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, connectionMode === 'preview']);

  useEffect(() => {
    if (connectionMode === 'preview') {
      return;
    }
    const sseProjectId =
      loadedProjectKey === 'default' ? activeProjectId : loadedProjectKey;
    let refreshTimer: number | undefined;
    const scheduleSilentRefresh = () => {
      if (refreshTimer !== undefined) {
        window.clearTimeout(refreshTimer);
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void loadBoardRef.current(sseProjectId, { silent: true });
      }, 150);
    };
    const unsubscribe = subscribeToBoardEvents({
      baseUrl: apiBaseUrl,
      sinceSeq: Math.max(0, boardState.snapshot.latest_event_seq - 25),
      projectId: sseProjectId,
      onEvent: (event) => {
        setBoardState((prev) => applySseEventToSnapshot(prev, event));
        if (event.event_type.startsWith('decision.')) {
          setDecisionsRefreshSeq((seq) => seq + 1);
        }
        if (
          event.event_type.startsWith('release.') ||
          event.event_type === 'card.completed'
        ) {
          setReleasesRefreshSeq((seq) => seq + 1);
        }
        scheduleSilentRefresh();
      },
      onStatusChange: (status) => {
        setConnectionMode(status === 'open' ? 'live' : 'reconnecting');
      },
      onHello: (serverVersion) => {
        setInitialServerVersion((prev) => prev ?? serverVersion);
        setLatestServerVersion(serverVersion);
      },
    });
    return () => {
      if (refreshTimer !== undefined) {
        window.clearTimeout(refreshTimer);
      }
      unsubscribe();
    };
  }, [apiBaseUrl, loadedProjectKey, connectionMode === 'preview']);

  const filteredCards = useMemo(
    () =>
      filterCards(boardState.cards, {
        query: searchQuery,
        department: departmentFilter,
      }),
    [boardState.cards, searchQuery, departmentFilter],
  );

  const selectedCard = useMemo(
    () =>
      selectedCardId
        ? boardState.cards.find((c) => c.id === selectedCardId) ?? null
        : null,
    [boardState.cards, selectedCardId],
  );

  const receiptsByCardMap = useMemo(
    () =>
      new Map<string, ReadonlyArray<Receipt>>(
        Object.entries(boardState.receiptsByCard),
      ),
    [boardState.receiptsByCard],
  );

  const refreshReceiptsForCard = useCallback(
    async (cardId: string) => {
      if (connectionMode === 'preview') {
        return;
      }
      setReceiptsLoading(true);
      try {
        const list = await fetchCardReceipts(
          { baseUrl: apiBaseUrl, token: authToken, projectId: activeProjectId },
          cardId,
        );
        setBoardState((prev) => ({
          ...prev,
          receiptsByCard: {
            ...prev.receiptsByCard,
            [cardId]: list,
          },
          cards: prev.cards.map((c) =>
            c.id === cardId ? { ...c, latest_receipt: list[0] ?? null } : c,
          ),
        }));
      } catch {
        // Keep existing cached receipts on transient fetch error
      } finally {
        setReceiptsLoading(false);
      }
    },
    [activeProjectId, apiBaseUrl, authToken, connectionMode],
  );

  const handleSelectCard = useCallback(
    (card: BoardCardView) => {
      setSelectedCardId(card.id);
      void refreshReceiptsForCard(card.id);
    },
    [refreshReceiptsForCard],
  );

  const handleSelectCardId = useCallback(
    (cardId: string) => {
      const found = boardState.cards.find((c) => c.id === cardId);
      if (found) {
        handleSelectCard(found);
      }
    },
    [boardState.cards, handleSelectCard],
  );

  const handleMoveCard = useCallback(
    async ({
      card,
      targetColumn,
      targetRank,
    }: {
      card: BoardCardView;
      targetColumn: OpsBoardColumn;
      targetRank: string;
    }) => {
      const payload = buildOccMovePayload({
        expectedVersion: card.version,
        targetColumn,
        targetRank,
        actor: DEFAULT_OPERATOR_ACTOR,
      });

      if (connectionMode === 'preview') {
        const nextSeq = boardState.snapshot.latest_event_seq + 1;
        const nowIso = new Date().toISOString();
        const updatedCard = {
          ...card,
          column: targetColumn,
          rank: targetRank,
          version: card.version + 1,
          updated_at: nowIso,
        };
        const syntheticEvent: EventRecord = {
          seq: nextSeq,
          id: `evt_demo_${String(nextSeq)}`,
          event_type: 'card.moved',
          entity_type: 'card',
          entity_id: card.id,
          actor_type: 'user',
          actor_id: DEFAULT_OPERATOR_ACTOR.actor_id,
          agent_model: null,
          session_id: null,
          idempotency_key: null,
          before_json: JSON.stringify({
            column: card.column,
            version: card.version,
          }),
          after_json: JSON.stringify(updatedCard),
          payload_json: JSON.stringify({ rank: targetRank }),
          created_at: nowIso,
        };
        setBoardState((prev) => applySseEventToSnapshot(prev, syntheticEvent));
        return;
      }

      setMovingCardId(card.id);
      try {
        const result = await patchCardWithOcc(
          { baseUrl: apiBaseUrl, token: authToken, projectId: activeProjectId },
          card.id,
          payload,
          activeProjectId,
        );
        setBoardState((prev) => applySseEventToSnapshot(prev, result.event));
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          setAuthNotice('Bearer token required to move or update cards on the local server.');
          setShowAuthModal(true);
        } else if (err instanceof ApiRequestError && err.statusCode === 412) {
          showToast(
            'error',
            `Version conflict on ${card.id} (expected v${String(card.version)}). Synced latest board state.`,
          );
          void loadBoard(activeProjectId);
        } else {
          showToast(
            'error',
            err instanceof Error ? err.message : `Failed to move ${card.id}`,
          );
        }
      } finally {
        setMovingCardId(null);
      }
    },
    [activeProjectId, apiBaseUrl, authToken, boardState.snapshot.latest_event_seq, connectionMode, loadBoard, showToast],
  );

  const handleCreateCard = useCallback(
    async (payload: CreateCardPayload) => {
      setCreatingCard(true);
      setCreateCardError(null);

      if (connectionMode === 'preview') {
        const nextSeq = boardState.snapshot.latest_event_seq + 1;
        const nowIso = new Date().toISOString();
        const newId = `t_${String(100 + boardState.cards.length + 1)}`;
        const newCard = {
          id: newId,
          title: payload.title,
          description: payload.description ?? '',
          column: payload.column ?? 'ready',
          priority: payload.priority ?? 'P1',
          rank: '000090',
          department: payload.department ?? null,
          repo: payload.repo ?? null,
          branch: null,
          worktree_path: null,
          pr_url: null,
          target_release: payload.target_release ?? null,
          semver_bump: payload.semver_bump ?? 'none',
          version: 1,
          reclaim_count: 0,
          max_reclaims: 3,
          tags: payload.tags ?? [],
          metadata_json: '{}',
          created_at: nowIso,
          updated_at: nowIso,
        };
        const syntheticEvent: EventRecord = {
          seq: nextSeq,
          id: `evt_demo_${String(nextSeq)}`,
          event_type: 'card.created',
          entity_type: 'card',
          entity_id: newId,
          actor_type: 'user',
          actor_id: DEFAULT_OPERATOR_ACTOR.actor_id,
          agent_model: null,
          session_id: null,
          idempotency_key: null,
          before_json: null,
          after_json: JSON.stringify(newCard),
          payload_json: JSON.stringify({ depends_on: payload.depends_on ?? [] }),
          created_at: nowIso,
        };
        setBoardState((prev) => applySseEventToSnapshot(prev, syntheticEvent));
        setCreatingCard(false);
        setShowNewCardModal(false);
        showToast('info', `Created ${newId} in Preview Mode`);
        return;
      }

      try {
        const created = await createCardOnServer(
          { baseUrl: apiBaseUrl, token: authToken, projectId: activeProjectId },
          payload,
        );
        setBoardState((prev) => applySseEventToSnapshot(prev, created.event));
        setShowNewCardModal(false);
        showToast('info', `Created ${created.card.id}`);
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          setShowNewCardModal(false);
          setAuthNotice('Enter your Bureauhaus Bearer token to create cards.');
          setShowAuthModal(true);
        } else {
          setCreateCardError(
            err instanceof Error ? err.message : 'Failed to create card',
          );
        }
      } finally {
        setCreatingCard(false);
      }
    },
    [activeProjectId, apiBaseUrl, authToken, boardState.cards.length, boardState.snapshot.latest_event_seq, connectionMode, showToast],
  );

  const handleSwitchProject = useCallback(
    async (nextProjectId: string) => {
      if (nextProjectId.trim().length === 0 || nextProjectId === activeProjectId) {
        return;
      }
      setSwitchingProject(true);
      try {
        const switched = await switchProjectOnServer(
          apiBaseUrl,
          authToken,
          nextProjectId,
        );
        setSelectedCardId(null);
        setActiveProjectId(switched.active_project_id);
        const listRes = await fetchProjects(apiBaseUrl, authToken).catch(() => null);
        if (listRes) {
          setProjects(listRes.projects);
        }
        await loadBoard(switched.active_project_id, { resetEvents: true });
        showToast('info', `Switched project to ${switched.project.name}`);
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          setAuthNotice('Bearer token required to switch active project on the server.');
          setShowAuthModal(true);
        } else {
          showToast(
            'error',
            err instanceof Error ? err.message : 'Failed to switch project',
          );
        }
      } finally {
        setSwitchingProject(false);
      }
    },
    [activeProjectId, apiBaseUrl, authToken, loadBoard, showToast],
  );

  const handleAddProject = useCallback(
    async (payload: { repo_path: string; name?: string | undefined }) => {
      setAddingProject(true);
      setAddProjectError(null);
      try {
        const added = await registerProjectOnServer(apiBaseUrl, authToken, {
          repo_path: payload.repo_path,
          name: payload.name,
          auto_init: true,
          activate: true,
        });
        setShowAddProjectModal(false);
        setSelectedCardId(null);
        setActiveProjectId(added.project.id);
        const listRes = await fetchProjects(apiBaseUrl, authToken).catch(() => null);
        if (listRes) {
          setProjects(listRes.projects);
        }
        await loadBoard(added.project.id, { resetEvents: true });
        showToast('info', `Added & activated project ${added.project.name}`);
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          setShowAddProjectModal(false);
          setAuthNotice('Enter your Bureauhaus Bearer token to register a project.');
          setShowAuthModal(true);
        } else {
          setAddProjectError(
            err instanceof Error ? err.message : 'Failed to register project',
          );
        }
      } finally {
        setAddingProject(false);
      }
    },
    [apiBaseUrl, authToken, loadBoard, showToast],
  );

  const handleCardUpdatedFromModal = useCallback(
    (updatedCard: BoardCardView, event?: EventRecord) => {
      setBoardState((prev) => {
        const baseState = event ? applySseEventToSnapshot(prev, event) : prev;
        return {
          ...baseState,
          cards: baseState.cards.map((c) =>
            c.id === updatedCard.id ? updatedCard : c,
          ),
        };
      });
    },
    [],
  );

  const activeProject = useMemo(
    () => projects.find((proj) => proj.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  const resolvedServerUrl =
    apiBaseUrl.trim().length > 0
      ? apiBaseUrl.trim()
      : typeof window !== 'undefined'
        ? window.location.origin
        : undefined;

  const departmentList = useMemo(() => {
    const ids = new Set<string>(['core', 'qa', 'art', 'sound']);
    for (const dept of boardState.departments) {
      ids.add(dept.id);
    }
    return Array.from(ids);
  }, [boardState.departments]);

  const statusMeta =
    connectionMode === 'live'
      ? { label: 'Live', dot: '#2bb3a3', text: '#2bb3a3' }
      : connectionMode === 'reconnecting'
        ? { label: 'Reconnecting', dot: '#e0a63e', text: '#e0a63e' }
        : { label: 'Preview Mode', dot: '#a394e8', text: '#a394e8' };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]">
      <header className="shrink-0 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2.5">
              <BureauhausLogo />
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className="text-sm font-bold tracking-tight text-[var(--bh-text-primary)]"
                    style={{ fontFamily: 'var(--bh-font-display)' }}
                  >
                    BUREAUHAUS
                  </span>
                  <span
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    OPS
                  </span>
                </div>
              </div>
            </div>

            <nav
              aria-label="Primary View Switcher"
              className="flex items-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <button
                type="button"
                onClick={() => setActiveView('board')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
                  activeView === 'board'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Ops Board
                <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  1
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('studio')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
                  activeView === 'studio'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Studio
                <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  S
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('decisions')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
                  activeView === 'decisions'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Decisions
                <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  D
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('releases')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] transition-colors ${
                  activeView === 'releases'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                }`}
              >
                <Rocket className="h-3.5 w-3.5" />
                Releases
                <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  R
                </kbd>
              </button>
            </nav>
          </div>

          <div
            className="flex flex-wrap items-center gap-2 text-[11px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <UpdateBanner
              serverVersion={latestServerVersion ?? initialServerVersion}
              updateInfo={updateInfo}
              versionMismatchDetected={hasServerVersionMismatch(
                initialServerVersion,
                latestServerVersion,
              )}
              onReload={() => window.location.reload()}
            />

            <div className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5">
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]" />
              <select
                aria-label="Active Project"
                value={activeProjectId ?? ''}
                disabled={switchingProject || projects.length === 0}
                onChange={(e) => void handleSwitchProject(e.target.value)}
                className="max-w-[170px] bg-transparent py-0.5 text-[11px] text-[var(--bh-text-primary)] outline-none disabled:opacity-60"
              >
                {projects.length === 0 ? (
                  <option value="">
                    {connectionMode === 'preview' ? 'demo-board' : 'default'}
                  </option>
                ) : (
                  projects.map((proj) => (
                    <option
                      key={proj.id}
                      value={proj.id}
                      className="bg-[var(--bh-bg-surface)] text-[var(--bh-text-primary)]"
                    >
                      {proj.name}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                onClick={() => {
                  setAddProjectError(null);
                  setShowAddProjectModal(true);
                }}
                disabled={connectionMode === 'preview'}
                title="Register another repository project"
                className="ml-1 inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)] disabled:opacity-45"
              >
                <FolderPlus className="h-3 w-3" />
                + Project
              </button>
            </div>

            <div className="inline-flex items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1">
              <span
                className={`h-2 w-2 rounded-full ${
                  connectionMode === 'live' ? 'animate-pulse' : ''
                }`}
                style={{ backgroundColor: statusMeta.dot }}
              />
              <span style={{ color: statusMeta.text }}>{statusMeta.label}</span>
              <span className="text-[var(--bh-text-muted)] tabular-nums">
                · {String(boardState.snapshot.ready_count)} ready
              </span>
              {connectionMode === 'preview' && (
                <button
                  type="button"
                  onClick={() => void loadWorkspace()}
                  title="Attempt live server connection"
                  className="ml-1 inline-flex items-center gap-1 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setAuthNotice(null);
                setShowAuthModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {authToken.trim().length > 0 ? 'Token Set' : 'Auth'}
            </button>

            <button
              type="button"
              onClick={() => setShowSetupModal(true)}
              aria-label="Open setup guide"
              title="Setup guide, MCP config & background service"
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#2bb3a3]" />
              Setup
            </button>

            <button
              type="button"
              onClick={() => setRgbFringe((v) => !v)}
              aria-pressed={rgbFringe}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition-colors ${
                rgbFringe
                  ? 'border-[var(--bh-dept-art)] bg-[rgba(224,122,99,0.14)] text-[#e07a63]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              RGB Fringe
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
              {theme}
            </button>
          </div>
        </div>

        {activeView === 'board' && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--bh-text-muted)]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by ID, title, tag, branch, agent..."
                  aria-label="Filter cards"
                  className="w-64 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] py-1 pl-8 pr-3 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-dept-core)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                />
              </div>

              <div
                className="flex flex-wrap items-center gap-1"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <button
                  type="button"
                  onClick={() => setDepartmentFilter(null)}
                  className={`rounded border px-2.5 py-1 text-[11px] transition-colors ${
                    departmentFilter === null
                      ? 'border-[var(--bh-text-secondary)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                      : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                  }`}
                >
                  All
                </button>

                {departmentList.map((dept) => {
                  const hue = getDepartmentHue(dept);
                  const active = departmentFilter === dept;
                  return (
                    <button
                      key={dept}
                      type="button"
                      onClick={() =>
                        setDepartmentFilter((prev) => (prev === dept ? null : dept))
                      }
                      className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] uppercase transition-colors"
                      style={{
                        borderColor: active ? hue : 'var(--bh-border-hairline)',
                        backgroundColor: active ? `${hue}22` : 'var(--bh-bg-surface)',
                        color: active ? hue : 'var(--bh-text-secondary)',
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: hue }}
                      />
                      {dept}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                className="text-[11px] text-[var(--bh-text-muted)] tabular-nums"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {String(filteredCards.length)}/{String(boardState.cards.length)} cards
              </span>
              <button
                type="button"
                onClick={() => {
                  setCreateCardError(null);
                  setShowNewCardModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3 py-1 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[rgba(43,179,163,0.26)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                New Card
              </button>
            </div>
          </div>
        )}
      </header>

      {toastMessage && (
        <div
          role="status"
          className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] px-4 py-1.5 text-xs"
          style={{
            fontFamily: 'var(--bh-font-mono)',
            backgroundColor:
              toastMessage.kind === 'error'
                ? 'rgba(224, 122, 99, 0.14)'
                : 'rgba(43, 179, 163, 0.12)',
            color: toastMessage.kind === 'error' ? '#e07a63' : '#2bb3a3',
          }}
        >
          <span>{toastMessage.text}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            aria-label="Dismiss notification"
            className="opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {activeView === 'board' ? (
          <>
            <OpsBoard
              cards={filteredCards}
              agents={boardState.agents}
              nowMs={nowMs}
              movingCardId={movingCardId}
              rgbFringe={rgbFringe}
              onSelectCard={handleSelectCard}
              onMoveCard={(params) => void handleMoveCard(params)}
              onOpenNewCard={() => {
                setCreateCardError(null);
                setShowNewCardModal(true);
              }}
            />

            <ActivityLog
              events={boardState.events}
              connectionMode={connectionMode}
              latestEventSeq={boardState.snapshot.latest_event_seq}
              collapsed={logCollapsed}
              onToggleCollapse={() => setLogCollapsed((c) => !c)}
              onSelectCardId={handleSelectCardId}
            />
          </>
        ) : activeView === 'studio' ? (
          <PixelStudio
            key={activeProjectId ?? 'default'}
            snapshot={boardState.snapshot}
            agents={boardState.agents}
            cards={boardState.cards}
            artifactsByCard={boardState.artifactsByCard}
            events={boardState.events}
            apiBaseUrl={apiBaseUrl}
            projectId={activeProjectId}
            isPreviewMode={connectionMode === 'preview'}
            nowMs={nowMs}
            onSelectCardId={handleSelectCardId}
            onReturnToBoard={() => setActiveView('board')}
          />
        ) : activeView === 'decisions' ? (
          <DecisionsBoard
            key={activeProjectId ?? 'default'}
            apiBaseUrl={apiBaseUrl}
            bearerToken={authToken}
            projectId={activeProjectId}
            rgbFringe={rgbFringe}
            refreshTrigger={decisionsRefreshSeq}
          />
        ) : (
          <ReleaseTrain
            key={activeProjectId ?? 'default'}
            apiBaseUrl={apiBaseUrl}
            bearerToken={authToken}
            projectId={activeProjectId}
            rgbFringe={rgbFringe}
            refreshTrigger={releasesRefreshSeq}
            cards={boardState.cards}
            receiptsByCardId={receiptsByCardMap}
            onReleaseShipped={(release) => {
              showToast('info', `Shipped ${release.version}`);
              if (connectionMode !== 'preview') {
                void loadBoard(activeProjectId);
              }
            }}
          />
        )}
      </main>

      {selectedCard && (
        <CardModal
          card={selectedCard}
          receipts={
            boardState.receiptsByCard[selectedCard.id] ??
            (selectedCard.latest_receipt ? [selectedCard.latest_receipt] : [])
          }
          artifacts={
            boardState.artifactsByCard[selectedCard.id] ??
            (selectedCard.latest_artifact ? [selectedCard.latest_artifact] : [])
          }
          receiptsLoading={receiptsLoading}
          apiBaseUrl={apiBaseUrl}
          authToken={authToken}
          projectId={activeProjectId}
          departments={boardState.departments}
          latestEventSeq={boardState.snapshot.latest_event_seq}
          isPreviewMode={connectionMode === 'preview'}
          nowMs={nowMs}
          onClose={() => setSelectedCardId(null)}
          onMoveColumn={(card, targetColumn) =>
            void handleMoveCard({
              card,
              targetColumn,
              targetRank: card.rank,
            })
          }
          onRefreshReceipts={
            connectionMode === 'preview'
              ? undefined
              : (cardId) => void refreshReceiptsForCard(cardId)
          }
          onSelectCardId={handleSelectCardId}
          onCardUpdated={handleCardUpdatedFromModal}
          onRefreshBoard={
            connectionMode === 'preview'
              ? undefined
              : () => loadBoard(activeProjectId)
          }
          onAuthRequired={(notice) => {
            setAuthNotice(notice);
            setShowAuthModal(true);
          }}
        />
      )}

      {showNewCardModal && (
        <NewCardModal
          departments={boardState.departments}
          submitting={creatingCard}
          errorMessage={createCardError}
          onClose={() => setShowNewCardModal(false)}
          onSubmit={handleCreateCard}
        />
      )}

      {showAddProjectModal && (
        <AddProjectModal
          submitting={addingProject}
          errorMessage={addProjectError}
          onClose={() => setShowAddProjectModal(false)}
          onSubmit={handleAddProject}
        />
      )}

      {showSetupModal && (
        <SetupGuideModal
          onClose={() => setShowSetupModal(false)}
          serverUrl={resolvedServerUrl}
          activeProjectPath={activeProject?.repo_path ?? null}
        />
      )}

      {showAuthModal && (
        <AuthModal
          initialToken={authToken}
          initialBaseUrl={apiBaseUrl}
          notice={authNotice}
          onClose={() => setShowAuthModal(false)}
          onSave={(nextToken, nextBaseUrl) => {
            setAuthToken(nextToken);
            setApiBaseUrl(nextBaseUrl);
            writeStorage(STORAGE_TOKEN, nextToken);
            writeStorage(STORAGE_BASE_URL, nextBaseUrl);
            setShowAuthModal(false);
            showToast('info', 'Saved connection settings.');
            void loadWorkspace();
          }}
        />
      )}
    </div>
  );
}

function BureauhausLogo() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1"
        y="1"
        width="22"
        height="22"
        rx="3"
        fill="#111318"
        stroke="#262b36"
        strokeWidth="1.5"
      />
      <rect x="5" y="5" width="6" height="6" fill="#2bb3a3" />
      <rect x="13" y="5" width="6" height="6" fill="#e0a63e" />
      <rect x="5" y="13" width="6" height="6" fill="#e07a63" />
      <rect x="13" y="13" width="6" height="6" fill="#a394e8" />
    </svg>
  );
}

function AddProjectModal({
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}: {
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: { repo_path: string; name?: string | undefined }) => Promise<void>;
}) {
  const [repoPath, setRepoPath] = useState('');
  const [name, setName] = useState('');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedRepo = repoPath.trim();
    if (trimmedRepo.length === 0) {
      return;
    }
    const trimmedName = name.trim();
    void onSubmit({
      repo_path: trimmedRepo,
      name: trimmedName.length > 0 ? trimmedName : undefined,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Register Project"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-[var(--bh-dept-core)]" />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Add Project Workspace
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add project modal"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs">
          {errorMessage && (
            <div
              role="alert"
              className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[#e07a63]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {errorMessage}
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              Repository Path *
            </span>
            <input
              type="text"
              required
              autoFocus
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              placeholder="/Users/you/Projects/my-repo"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              Display Name (optional)
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Project"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || repoPath.trim().length === 0}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3.5 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.26)] disabled:opacity-50"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {submitting ? 'Registering...' : 'Add & Switch'}
          </button>
        </div>
      </form>
    </div>
  );
}

function AuthModal({
  initialToken,
  initialBaseUrl,
  notice,
  onClose,
  onSave,
}: {
  initialToken: string;
  initialBaseUrl: string;
  notice: string | null;
  onClose: () => void;
  onSave: (token: string, baseUrl: string) => void;
}) {
  const [token, setToken] = useState(initialToken);
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSave(token.trim(), baseUrl.trim());
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Server Authentication Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--bh-dept-qa)]" />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Local Server Auth & Endpoint
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close auth modal"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs">
          {notice && (
            <div
              className="rounded border border-[rgba(224,166,62,0.45)] bg-[rgba(224,166,62,0.12)] px-3 py-2 text-[#e0a63e]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {notice}
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              Bearer Token (mutating /api/* routes)
            </span>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste local server bearer token"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              API Base URL (blank = same-origin /api)
            </span>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:4242"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3.5 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.26)]"
          >
            Save & Reconnect
          </button>
        </div>
      </form>
    </div>
  );
}
