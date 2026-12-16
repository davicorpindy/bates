import { IDENTITY_CHANGED, resolveAgentNames } from './studio/identity.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DecisionScope,
  DecisionStatus,
  EventRecord,
  PendingDecisionSummary,
  Receipt,
} from '@bureauhaus/core';
import {
  BookOpen,
  FolderGit2,
  FolderKanban,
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
  type HealthHostedInfo,
  type HealthStatusResponse,
  type HealthStatusUpdate,
  type OpsBoardColumn,
  type OpsBoardState,
  applySseEventToSnapshot,
  approveDecisionOnServer,
  buildOccMovePayload,
  clearAuthSessionOnServer,
  createAuthSessionOnServer,
  createCardOnServer,
  createDemoBoardData,
  extractMetaBearerToken,
  fetchCardReceipts,
  fetchHealthStatus,
  fetchOpsBoardState,
  fetchProjects,
  fetchRecentEvents,
  extractCardReviewDecision,
  fetchWorkHoursMetrics,
  filterCards,
  getDepartmentHue,
  hasServerOrUiMismatch,
  latestAgentProgress,
  patchCardWithOcc,
  retireAgent,
  retireIdleAgents,
  submitCardReview,
  subscribeToBoardEvents,
  switchProjectOnServer,
} from './api/client.js';
import { ActivityLog } from './components/ActivityLog.js';
import { AuthModal } from './components/AuthModal.js';
import { CardModal, NewCardModal } from './components/CardModal.js';
import { DecisionsBoard } from './components/DecisionsBoard.js';
import { DitherTransition } from './components/DitherTransition.js';
import {
  GovernanceBanner,
  countPendingDecisions,
  formatDecisionAlertToast,
} from './components/GovernanceBanner.js';
import { OpsBoard } from './components/OpsBoard.js';
import { PixelStudio } from './components/PixelStudio.js';
import { ProjectManagerModal } from './components/ProjectManagerModal.js';
import { ReleaseTrain } from './components/ReleaseTrain.js';
import { SetupGuideModal } from './components/SetupGuideModal.js';
import {
  UPDATE_CLI_COMMAND,
  UpdateBanner,
  formatVersionTag,
} from './components/UpdateBanner.js';
import type { WorkMetricsCardInput } from './components/WorkMetricsBadge.js';
import {
  STORAGE_AUTH_TOKEN_KEY,
  isLoopbackApiOrigin,
  useAuthRecovery,
} from './hooks/useAuthRecovery.js';
import {
  readProjectIdFromSearch,
  useProjectSync,
} from './hooks/useProjectSync.js';

type ActiveView = 'board' | 'studio' | 'decisions' | 'releases';
type ThemeMode = 'dark' | 'light';

const STORAGE_THEME = 'bureauhaus.theme';
const STORAGE_RGB_FRINGE = 'bureauhaus.rgb_fringe';
const STORAGE_BASE_URL = 'bureauhaus.api_base_url';
const HEALTH_RECHECK_INTERVAL_MS = 30 * 60 * 1000;
const HEALTH_FAST_POLL_INTERVAL_MS = 1000;
const AUTO_RELOAD_DELAY_MS = 1200;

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

function safeParseJsonRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parsePendingDecisionSummary(
  obj: Record<string, unknown> | null,
  fallbackId: string,
  fallbackStatus: DecisionStatus,
): PendingDecisionSummary | null {
  if (!obj) {
    return null;
  }
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const ruleKind = typeof obj.rule_kind === 'string' ? obj.rule_kind.trim() : '';
  const ruleKey = typeof obj.rule_key === 'string' ? obj.rule_key.trim() : '';
  const rawScope = obj.scope;
  const scope: DecisionScope | null =
    rawScope === 'global' ||
    rawScope === 'repo' ||
    rawScope === 'department' ||
    rawScope === 'model'
      ? rawScope
      : null;
  const rawStatus = obj.status;
  const status: DecisionStatus =
    rawStatus === 'proposed' ||
    rawStatus === 'conflict' ||
    rawStatus === 'active' ||
    rawStatus === 'retired'
      ? rawStatus
      : fallbackStatus;
  if (title.length === 0 || scope === null || ruleKind.length === 0 || ruleKey.length === 0) {
    return null;
  }
  const version =
    typeof obj.version === 'number' && Number.isInteger(obj.version) && obj.version > 0
      ? obj.version
      : undefined;
  return {
    id: typeof obj.id === 'string' && obj.id.trim().length > 0 ? obj.id : fallbackId,
    ...(version !== undefined ? { version } : {}),
    title,
    scope,
    scope_target:
      typeof obj.scope_target === 'string' && obj.scope_target.trim().length > 0
        ? obj.scope_target
        : null,
    status,
    rule_kind: ruleKind,
    rule_key: ruleKey,
  };
}

export function applySseEventPreservingGovernance(
  prev: OpsBoardState,
  event: EventRecord,
): OpsBoardState {
  const next = applySseEventToSnapshot(prev, event);
  if (next === prev) {
    return prev;
  }
  let nextPending = prev.snapshot.pending_decisions;
  if (event.event_type === 'decision.approved' || event.event_type === 'decision.retired') {
    if (nextPending !== undefined) {
      nextPending = nextPending.filter((d) => d.id !== event.entity_id);
    }
  } else if (
    event.event_type === 'decision.proposed' ||
    event.event_type === 'decision.conflict'
  ) {
    const fallbackStatus: DecisionStatus =
      event.event_type === 'decision.conflict' ? 'conflict' : 'proposed';
    const parsed = parsePendingDecisionSummary(
      safeParseJsonRecord(event.after_json),
      event.entity_id,
      fallbackStatus,
    );
    if (parsed) {
      const existing = nextPending ?? [];
      nextPending = [
        ...existing.filter((d) => d.id !== parsed.id),
        parsed,
      ];
    }
  }
  return {
    ...next,
    snapshot: {
      ...next.snapshot,
      ...(nextPending !== undefined ? { pending_decisions: nextPending } : {}),
    },
  };
}

export function extractDecisionTitleFromEvent(event: EventRecord): string | null {
  const afterObj = safeParseJsonRecord(event.after_json);
  if (afterObj && typeof afterObj.title === 'string' && afterObj.title.trim().length > 0) {
    return afterObj.title.trim();
  }
  const payloadObj = safeParseJsonRecord(event.payload_json);
  if (payloadObj && typeof payloadObj.title === 'string' && payloadObj.title.trim().length > 0) {
    return payloadObj.title.trim();
  }
  return null;
}

function extractCompletionSummaryFromEvent(
  event: EventRecord,
): { cardId: string; summary: string } | null {
  if (event.entity_type !== 'card') {
    return null;
  }
  const afterObj = safeParseJsonRecord(event.after_json);
  if (
    afterObj &&
    typeof afterObj.completion_summary === 'string' &&
    afterObj.completion_summary.trim().length > 0
  ) {
    return {
      cardId: event.entity_id,
      summary: afterObj.completion_summary.trim(),
    };
  }
  const payloadObj = safeParseJsonRecord(event.payload_json);
  if (
    payloadObj &&
    typeof payloadObj.summary === 'string' &&
    payloadObj.summary.trim().length > 0
  ) {
    return {
      cardId: event.entity_id,
      summary: payloadObj.summary.trim(),
    };
  }
  return null;
}

export function App() {
  const [activeView, setActiveView] = useState<ActiveView>('board');
  const [theme, setTheme] = useState<ThemeMode>(() =>
    readStorage(STORAGE_THEME, 'dark') === 'light' ? 'light' : 'dark',
  );
  const [rgbFringe, setRgbFringe] = useState<boolean>(
    () => readStorage(STORAGE_RGB_FRINGE, 'true') !== 'false',
  );
  const [rgbPreviewPulseKey, setRgbPreviewPulseKey] = useState<number>(0);
  const [authToken, setAuthToken] = useState<string>(() => {
    const metaToken = extractMetaBearerToken();
    if (metaToken.length > 0) {
      writeStorage(STORAGE_AUTH_TOKEN_KEY, metaToken);
      return metaToken;
    }
    return readStorage(STORAGE_AUTH_TOKEN_KEY, '');
  });
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => readStorage(STORAGE_BASE_URL, ''));

  const [loadedProjectKey, setLoadedProjectKey] = useState<string>('default');
  const [switchingProject, setSwitchingProject] = useState<boolean>(false);
  const [showProjectManagerModal, setShowProjectManagerModal] = useState<boolean>(false);
  const [approvingDecisionId, setApprovingDecisionId] = useState<string | null>(null);

  const [boardState, setBoardState] = useState<OpsBoardState>(() => createDemoBoardData());
  const [workMetricsByCardId, setWorkMetricsByCardId] = useState<
    Record<string, WorkMetricsCardInput>
  >({});
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>('preview');
  const [loading, setLoading] = useState<boolean>(true);
  const [initialServerVersion, setInitialServerVersion] = useState<string | null>(null);
  const [latestServerVersion, setLatestServerVersion] = useState<string | null>(null);
  const [initialUiBuildId, setInitialUiBuildId] = useState<string | null>(null);
  const [latestUiBuildId, setLatestUiBuildId] = useState<string | null>(null);
  const [serverRestarting, setServerRestarting] = useState<boolean>(false);
  const [autoReloadCancelled, setAutoReloadCancelled] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<HealthStatusUpdate | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [departmentFilter, setDepartmentFilter] = useState<string | null>(null);
  const [logCollapsed, setLogCollapsed] = useState<boolean>(false);

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [receiptsLoading, setReceiptsLoading] = useState<boolean>(false);
  const [movingCardId, setMovingCardId] = useState<string | null>(null);
  const [reviewingCardId, setReviewingCardId] = useState<string | null>(null);

  const [showNewCardModal, setShowNewCardModal] = useState<boolean>(false);
  const [creatingCard, setCreatingCard] = useState<boolean>(false);
  const [createCardError, setCreateCardError] = useState<string | null>(null);

  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [showSetupModal, setShowSetupModal] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [hostedMode, setHostedMode] = useState<HealthHostedInfo | null>(null);
  const [workspaceReloadSeq, setWorkspaceReloadSeq] = useState<number>(0);
  const [toastMessage, setToastMessage] = useState<{
    kind: 'error' | 'info';
    text: string;
  } | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [decisionsRefreshSeq, setDecisionsRefreshSeq] = useState<number>(0);
  const [releasesRefreshSeq, setReleasesRefreshSeq] = useState<number>(0);
  const activeProjectKeyRef = useRef<string>('default');
  const notifiedUpdateVersionRef = useRef<string | null>(null);
  const hostedModeRef = useRef<HealthHostedInfo | null>(null);
  const lastSyncedSessionKeyRef = useRef<string | null>(null);
  const authTokenRef = useRef<string>(authToken);
  authTokenRef.current = authToken;
  const apiBaseUrlRef = useRef<string>(apiBaseUrl);
  apiBaseUrlRef.current = apiBaseUrl;
  const loadBoardRef = useRef<
    (
      targetProjectId?: string | null,
      options?: { resetEvents?: boolean; silent?: boolean },
    ) => Promise<void>
  >(async () => undefined);

  const {
    recovering: recoveringAuth,
    recoverLocalToken,
    executeWithAuthRecovery,
  } = useAuthRecovery({
    authToken,
    setAuthToken,
    apiBaseUrl,
    onNotice: setAuthNotice,
    onOpenAuthModal: () => setShowAuthModal(true),
    requireAuthRead: () => Boolean(hostedModeRef.current?.require_auth_read),
  });

  const {
    projects,
    activeProjectId,
    refreshProjects,
    selectActiveProject,
    handleProjectSseEvent,
  } = useProjectSync({
    apiBaseUrl,
    authToken,
    fetchProjectsFn: (baseUrl) =>
      executeWithAuthRecovery((token) => fetchProjects(baseUrl, token)),
    onBoardReload: (projectId, opts) => {
      setSelectedCardId(null);
      return loadBoardRef.current(projectId, {
        resetEvents: opts?.resetEvents ?? true,
      });
    },
  });

  useEffect(() => {
    const metaToken = extractMetaBearerToken(document);
    if (metaToken.length > 0) {
      setAuthToken((prev) => (prev === metaToken ? prev : metaToken));
      writeStorage(STORAGE_AUTH_TOKEN_KEY, metaToken);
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

  const applyDiscoveredUpdateInfo = useCallback(
    (nextUpdate: HealthStatusUpdate | null, options?: { toast?: boolean }) => {
      setUpdateInfo(nextUpdate);
      if (nextUpdate?.update_available && nextUpdate.latest_version) {
        const versionTag = formatVersionTag(nextUpdate.latest_version);
        if (versionTag && notifiedUpdateVersionRef.current !== versionTag) {
          notifiedUpdateVersionRef.current = versionTag;
          if (options?.toast) {
            showToast(
              'info',
              `Update ${versionTag} available — run ${UPDATE_CLI_COMMAND}`,
            );
          }
        }
      }
    },
    [showToast],
  );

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
        const [live, metricsRes] = await Promise.all([
          executeWithAuthRecovery((token) =>
            fetchOpsBoardState({
              baseUrl: apiBaseUrl,
              token,
              projectId: effectiveProjectId,
            }),
          ),
          executeWithAuthRecovery((token) =>
            fetchWorkHoursMetrics(apiBaseUrl, {
              projectId: effectiveProjectId,
              token,
            }),
          ).catch(() => null),
        ]);

        let resolvedEvents = live.events;
        if (resolvedEvents.length === 0) {
          try {
            const recentRes = await executeWithAuthRecovery((token) =>
              fetchRecentEvents(apiBaseUrl, {
                limit: 50,
                projectId: effectiveProjectId,
                token,
              }),
            );
            if (recentRes.events.length > 0) {
              resolvedEvents = recentRes.events;
            }
          } catch {
            // Keep empty events if /api/events backfill fails
          }
        }

        if (isSilent && activeProjectKeyRef.current !== targetKey) {
          return;
        }

        const summariesByCard: Record<string, string> = {};
        for (let idx = resolvedEvents.length - 1; idx >= 0; idx -= 1) {
          const evt = resolvedEvents[idx];
          if (!evt) {
            continue;
          }
          const extracted = extractCompletionSummaryFromEvent(evt);
          if (extracted) {
            summariesByCard[extracted.cardId] = extracted.summary;
          }
        }

        setWorkMetricsByCardId((prev) => {
          const sameProject = loadedProjectKey === targetKey;
          const next: Record<string, WorkMetricsCardInput> = sameProject
            ? { ...prev }
            : {};
          if (metricsRes) {
            for (const item of metricsRes.cards) {
              const existingSummary = next[item.card_id]?.completion_summary;
              const eventSummary = summariesByCard[item.card_id];
              next[item.card_id] = {
                started_at: item.started_at,
                completed_at: item.completed_at,
                elapsed_ms: item.elapsed_ms,
                active_work_ms: item.active_work_ms,
                waiting_ms: item.waiting_ms,
                ...(eventSummary !== undefined
                  ? { completion_summary: eventSummary }
                  : existingSummary !== undefined
                    ? { completion_summary: existingSummary }
                    : {}),
              };
            }
          }
          for (const [cardId, summary] of Object.entries(summariesByCard)) {
            next[cardId] = {
              ...(next[cardId] ?? {}),
              completion_summary: summary,
            };
          }
          return next;
        });

        setBoardState((prev) => {
          const sameBoard = !options?.resetEvents && connectionMode !== 'preview' && loadedProjectKey === targetKey;
          // Loading receipts takes time. Never rewind a more recent SSE update.
          if (sameBoard && prev.snapshot.latest_event_seq > live.snapshot.latest_event_seq) return prev;
          if (!sameBoard) return { ...live, events: resolvedEvents };
          const bySeq = new Map([...prev.events, ...resolvedEvents].map(event => [event.seq, event]));
          return {
            ...live,
            receiptsByCard: { ...prev.receiptsByCard, ...live.receiptsByCard },
            artifactsByCard: { ...prev.artifactsByCard, ...live.artifactsByCard },
            events: [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, 200),
          };
        });
        setLoadedProjectKey(targetKey);
        setConnectionMode('live');
      } catch {
        if (!isSilent) {
          setConnectionMode('preview');
          setWorkMetricsByCardId({});
          setBoardState((prev) => (prev.cards.length > 0 ? prev : createDemoBoardData()));
        }
      } finally {
        if (!isSilent) {
          setLoading(false);
        }
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      loadedProjectKey,
    ],
  );

  loadBoardRef.current = loadBoard;

  const applyHealthResponse = useCallback(
    (health: HealthStatusResponse, notifyOnNewUpdate: boolean) => {
      const trimmedVersion =
        typeof health.version === 'string' ? health.version.trim() : '';
      if (trimmedVersion.length > 0) {
        setInitialServerVersion((prev) => prev ?? trimmedVersion);
        setLatestServerVersion(trimmedVersion);
      }
      const trimmedUiBuildId =
        typeof health.ui_build_id === 'string' ? health.ui_build_id.trim() : '';
      if (trimmedUiBuildId.length > 0) {
        setInitialUiBuildId((prev) => prev ?? trimmedUiBuildId);
        setLatestUiBuildId(trimmedUiBuildId);
      }
      const nextHosted = health.hosted ?? null;
      hostedModeRef.current = nextHosted;
      setHostedMode(nextHosted);
      setServerRestarting(false);
      applyDiscoveredUpdateInfo(health.update ?? null, {
        toast: notifyOnNewUpdate,
      });
    },
    [applyDiscoveredUpdateInfo],
  );

  const loadWorkspace = useCallback(async () => {
    const currentBaseUrl = apiBaseUrlRef.current;
    const health = await fetchHealthStatus(currentBaseUrl).catch(() => null);
    if (health) {
      applyHealthResponse(health, false);
      const trimmedToken = authTokenRef.current.trim();
      if (health.hosted?.require_auth_read && trimmedToken.length > 0) {
        const syncKey = `${currentBaseUrl}::${trimmedToken}`;
        if (lastSyncedSessionKeyRef.current !== syncKey) {
          lastSyncedSessionKeyRef.current = syncKey;
          await createAuthSessionOnServer(currentBaseUrl, trimmedToken).catch(
            () => undefined,
          );
        }
      }
    }

    const preferredProjectId =
      typeof window !== 'undefined'
        ? readProjectIdFromSearch(window.location.search)
        : activeProjectId;
    let resolvedProjectId: string | null = preferredProjectId;
    try {
      resolvedProjectId = await refreshProjects(preferredProjectId);
    } catch {
      // Server may be offline or not expose /api/projects
    }
    await loadBoard(resolvedProjectId, { resetEvents: true });
  }, [activeProjectId, applyHealthResponse, loadBoard, refreshProjects]);

  useEffect(() => {
    setInitialServerVersion(null);
    setLatestServerVersion(null);
    setInitialUiBuildId(null);
    setLatestUiBuildId(null);
    setServerRestarting(false);
    setAutoReloadCancelled(false);
    setUpdateInfo(null);
    notifiedUpdateVersionRef.current = null;
    void loadWorkspace();
    // Initial load and whenever API base URL or saved auth settings change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl, workspaceReloadSeq]);

  useEffect(() => {
    const trimmedToken = authToken.trim();
    if (!hostedMode?.require_auth_read || trimmedToken.length === 0) {
      return;
    }
    const syncKey = `${apiBaseUrl}::${trimmedToken}`;
    if (lastSyncedSessionKeyRef.current === syncKey) {
      return;
    }
    lastSyncedSessionKeyRef.current = syncKey;
    void createAuthSessionOnServer(apiBaseUrl, trimmedToken).catch(() => undefined);
  }, [apiBaseUrl, authToken, hostedMode?.require_auth_read]);

  useEffect(() => {
    if (connectionMode === 'preview') {
      return;
    }
    let cancelled = false;
    const checkHealth = async (notifyOnNewUpdate: boolean) => {
      try {
        const health = await fetchHealthStatus(apiBaseUrl);
        if (cancelled) {
          return;
        }
        applyHealthResponse(health, notifyOnNewUpdate);
      } catch {
        // /api/health may be temporarily unreachable or omitted in preview
      }
    };

    void checkHealth(false);
    const recheckTimer = window.setInterval(() => {
      void checkHealth(true);
    }, HEALTH_RECHECK_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(recheckTimer);
    };
  }, [apiBaseUrl, applyHealthResponse, connectionMode === 'preview']);

  useEffect(() => {
    if (
      connectionMode === 'preview' ||
      (connectionMode !== 'reconnecting' && !serverRestarting)
    ) {
      return;
    }
    let cancelled = false;
    const fastPollHealth = async () => {
      try {
        const health = await fetchHealthStatus(apiBaseUrl);
        if (cancelled) {
          return;
        }
        applyHealthResponse(health, true);
      } catch {
        // Server is still restarting or unreachable
      }
    };

    const fastTimer = window.setInterval(() => {
      void fastPollHealth();
    }, HEALTH_FAST_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(fastTimer);
    };
  }, [apiBaseUrl, applyHealthResponse, connectionMode, serverRestarting]);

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
        setBoardState((prev) => applySseEventPreservingGovernance(prev, event));
        const extractedSummary = extractCompletionSummaryFromEvent(event);
        if (extractedSummary) {
          setWorkMetricsByCardId((prev) => ({
            ...prev,
            [extractedSummary.cardId]: {
              ...(prev[extractedSummary.cardId] ?? {}),
              completion_summary: extractedSummary.summary,
            },
          }));
        }
        if (event.event_type.startsWith('decision.')) {
          setDecisionsRefreshSeq((seq) => seq + 1);
          if (
            event.event_type === 'decision.proposed' ||
            event.event_type === 'decision.conflict'
          ) {
            showToast(
              event.event_type === 'decision.conflict' ? 'error' : 'info',
              formatDecisionAlertToast(
                event.event_type,
                extractDecisionTitleFromEvent(event),
              ),
            );
          }
        }
        if (
          event.event_type.startsWith('release.') ||
          event.event_type === 'card.completed'
        ) {
          setReleasesRefreshSeq((seq) => seq + 1);
        }
        if (
          event.event_type === 'agent.offline' ||
          event.event_type === 'card.review_approved' ||
          event.event_type === 'card.review_denied'
        ) {
          scheduleSilentRefresh();
          return;
        }
        scheduleSilentRefresh();
      },
      onProjectEvent: (projectEvent) => {
        void handleProjectSseEvent(projectEvent);
      },
      onUpdateAvailable: (info) => {
        applyDiscoveredUpdateInfo(info, { toast: true });
      },
      onServerRestarting: () => {
        setServerRestarting(true);
        showToast('info', 'Bureauhaus server is restarting to apply an update…');
      },
      onStatusChange: (status) => {
        setConnectionMode(status === 'open' ? 'live' : 'reconnecting');
      },
      onHello: (serverVersion, uiBuildId) => {
        setInitialServerVersion((prev) => prev ?? serverVersion);
        setLatestServerVersion(serverVersion);
        const trimmedUiBuildId =
          typeof uiBuildId === 'string' ? uiBuildId.trim() : '';
        if (trimmedUiBuildId.length > 0) {
          setInitialUiBuildId((prev) => prev ?? trimmedUiBuildId);
          setLatestUiBuildId(trimmedUiBuildId);
        }
        setServerRestarting(false);
      },
    });
    return () => {
      if (refreshTimer !== undefined) {
        window.clearTimeout(refreshTimer);
      }
      unsubscribe();
    };
  }, [
    apiBaseUrl,
    applyDiscoveredUpdateInfo,
    loadedProjectKey,
    connectionMode === 'preview',
    handleProjectSseEvent,
    showToast,
  ]);

  const updateMismatch = hasServerOrUiMismatch(
    initialServerVersion,
    latestServerVersion,
    initialUiBuildId,
    latestUiBuildId,
  );
  const hasBlockingEditModal =
    selectedCardId !== null ||
    showNewCardModal ||
    showProjectManagerModal ||
    showAuthModal;
  const autoReloadScheduled =
    updateMismatch && !hasBlockingEditModal && !autoReloadCancelled;

  useEffect(() => {
    if (!autoReloadScheduled || typeof window === 'undefined') {
      return;
    }
    const reloadTimer = window.setTimeout(() => {
      window.location.reload();
    }, AUTO_RELOAD_DELAY_MS);
    return () => {
      window.clearTimeout(reloadTimer);
    };
  }, [autoReloadScheduled]);

  const [identityVersion, setIdentityVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setIdentityVersion(version => version + 1);
    window.addEventListener(IDENTITY_CHANGED, refresh);
    return () => window.removeEventListener(IDENTITY_CHANGED, refresh);
  }, []);
  const agentNames = useMemo(
    () => resolveAgentNames(boardState.agents),
    [boardState.agents, identityVersion],
  );

  const filteredCards = useMemo(
    () =>
      filterCards(boardState.cards, {
        query: searchQuery,
        agentNames,
        department: departmentFilter,
      }),
    [boardState.cards, searchQuery, departmentFilter, agentNames],
  );

  const selectedCard = useMemo(
    () =>
      selectedCardId
        ? boardState.cards.find((c) => c.id === selectedCardId) ?? null
        : null,
    [boardState.cards, selectedCardId],
  );

  const progressByCard = useMemo(
    () => latestAgentProgress(boardState.cards, boardState.events),
    [boardState.cards, boardState.events],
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
        const list = await executeWithAuthRecovery((token) =>
          fetchCardReceipts(
            { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
            cardId,
          ),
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
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery],
  );

  const handleSelectCard = useCallback(
    (card: BoardCardView) => {
      setSelectedCardId(card.id);
      void refreshReceiptsForCard(card.id);
      if (
        connectionMode !== 'preview' &&
        (card.column === 'review' || card.column === 'done') &&
        !workMetricsByCardId[card.id]?.completion_summary
      ) {
        void executeWithAuthRecovery((token) =>
          fetchRecentEvents(apiBaseUrl, {
            entityType: 'card',
            entityId: card.id,
            limit: 10,
            projectId: activeProjectId,
            token,
          }),
        )
          .then((res) => {
            for (const evt of res.events) {
              const extracted = extractCompletionSummaryFromEvent(evt);
              if (extracted) {
                setWorkMetricsByCardId((prev) => ({
                  ...prev,
                  [card.id]: {
                    ...(prev[card.id] ?? {}),
                    completion_summary: extracted.summary,
                  },
                }));
                break;
              }
            }
          })
          .catch(() => undefined);
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      refreshReceiptsForCard,
      workMetricsByCardId,
    ],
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
      if (card.requires_approval && targetColumn === 'done' && card.column !== 'done') {
        if (card.column !== 'review' || (extractCardReviewDecision(card)?.verdict ?? card.review_verdict) !== 'approved') {
          showToast('info', 'Move the card to Review and approve it before marking it done.');
          return;
        }
        if (card.active_lease_agent_id) {
          showToast('info', 'The assigned agent must submit its work receipt to finish this card.');
          return;
        }
      }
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
        const result = await executeWithAuthRecovery(
          (token) =>
            patchCardWithOcc(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              payload,
              activeProjectId,
            ),
          {
            authPromptNotice:
              'Bearer token required to move or update cards on the local server.',
          },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, result.event));
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          // useAuthRecovery already opened AuthModal with notice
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
    [
      activeProjectId,
      apiBaseUrl,
      boardState.snapshot.latest_event_seq,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
    ],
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
          column: payload.column ?? 'backlog',
          requires_approval: payload.requires_approval === true,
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
        const created = await executeWithAuthRecovery(
          (token) =>
            createCardOnServer(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              payload,
            ),
          {
            authPromptNotice:
              'Enter your Bureauhaus Bearer token to create cards.',
          },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, created.event));
        setShowNewCardModal(false);
        showToast('info', `Created ${created.card.id}`);
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          setShowNewCardModal(false);
        } else {
          setCreateCardError(
            err instanceof Error ? err.message : 'Failed to create card',
          );
        }
      } finally {
        setCreatingCard(false);
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      boardState.cards.length,
      boardState.snapshot.latest_event_seq,
      connectionMode,
      executeWithAuthRecovery,
      showToast,
    ],
  );

  const handleSwitchProject = useCallback(
    async (nextProjectId: string) => {
      if (nextProjectId.trim().length === 0 || nextProjectId === activeProjectId) {
        return;
      }
      setSwitchingProject(true);
      try {
        const switched = await executeWithAuthRecovery(
          (token) => switchProjectOnServer(apiBaseUrl, token, nextProjectId),
          {
            authPromptNotice:
              'Bearer token required to switch active project on the server.',
          },
        );
        setSelectedCardId(null);
        selectActiveProject(switched.active_project_id, { reloadBoard: false });
        await refreshProjects(switched.active_project_id).catch(() => null);
        await loadBoard(switched.active_project_id, { resetEvents: true });
        showToast('info', `Switched project to ${switched.project.name}`);
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          // useAuthRecovery already opened AuthModal with notice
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
    [
      activeProjectId,
      apiBaseUrl,
      executeWithAuthRecovery,
      loadBoard,
      refreshProjects,
      selectActiveProject,
      showToast,
    ],
  );

  const handleProjectsChanged = useCallback(
    async (preferredActiveId?: string | null) => {
      setSelectedCardId(null);
      const resolvedId = await refreshProjects(preferredActiveId);
      await loadBoard(resolvedId, { resetEvents: true });
    },
    [loadBoard, refreshProjects],
  );

  const handleQuickApproveDecision = useCallback(
    async (id: string, version: number) => {
      if (connectionMode === 'preview' || approvingDecisionId !== null) {
        return;
      }
      setApprovingDecisionId(id);
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            approveDecisionOnServer(
              apiBaseUrl,
              id,
              version,
              token,
              activeProjectId,
            ),
          {
            authPromptNotice:
              'Enter your Bureauhaus Bearer token to approve governance decisions.',
          },
        );
        await loadBoard(activeProjectId, { silent: true });
        setDecisionsRefreshSeq((seq) => seq + 1);
        const syncedFiles = res.synced_instruction_files ?? [];
        const syncedSuffix =
          syncedFiles.length > 0
            ? ` · Synced ${syncedFiles.join(', ')}`
            : '';
        showToast('info', `Approved decision ${id}${syncedSuffix}`);
      } catch (err) {
        if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
          showToast(
            'error',
            err instanceof Error ? err.message : `Failed to approve decision ${id}`,
          );
        }
      } finally {
        setApprovingDecisionId(null);
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      approvingDecisionId,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
    ],
  );

  const handleCardUpdatedFromModal = useCallback(
    (updatedCard: BoardCardView, event?: EventRecord) => {
      setBoardState((prev) => {
        const baseState = event
          ? applySseEventPreservingGovernance(prev, event)
          : prev;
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

  const handleReviewCard = useCallback(
    async (card: BoardCardView, decision: 'approve' | 'deny', note?: string) => {
      const trimmedNote = note?.trim();
      const noteValue =
        trimmedNote !== undefined && trimmedNote.length > 0
          ? trimmedNote
          : undefined;

      if (connectionMode === 'preview') {
        const nowIso = new Date().toISOString();
        const nextSeq = boardState.snapshot.latest_event_seq + 1;
        const verdict = decision === 'approve' ? 'approved' : 'denied';
        const targetColumn =
          verdict === 'denied'
            ? card.active_lease_agent_id
              ? 'in_progress'
              : 'ready'
            : 'review';
        let parsedMetadata: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(card.metadata_json);
          if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
            parsedMetadata = parsed as Record<string, unknown>;
          }
        } catch {
          parsedMetadata = {};
        }
        const updatedCard: BoardCardView = {
          ...card,
          column: targetColumn,
          version: card.version + 1,
          updated_at: nowIso,
          review_verdict: verdict,
          needs_agent_sync: true,
          metadata_json: JSON.stringify({
            ...parsedMetadata,
            review_decision: {
              verdict,
              reviewer_id: DEFAULT_OPERATOR_ACTOR.actor_id,
              note: noteValue ?? null,
              decided_at: nowIso,
              event_seq: nextSeq,
            },
          }),
        };
        const syntheticEvent: EventRecord = {
          seq: nextSeq,
          id: `evt_demo_${String(nextSeq)}`,
          event_type:
            verdict === 'approved'
              ? 'card.review_approved'
              : 'card.review_denied',
          entity_type: 'card',
          entity_id: card.id,
          actor_type: 'user',
          actor_id: DEFAULT_OPERATOR_ACTOR.actor_id,
          agent_model: null,
          session_id: null,
          idempotency_key: null,
          before_json: JSON.stringify({ column: card.column, version: card.version }),
          after_json: JSON.stringify(updatedCard),
          payload_json: JSON.stringify({
            verdict,
            note: noteValue ?? null,
          }),
          created_at: nowIso,
        };
        setBoardState((prev) => applySseEventToSnapshot(prev, syntheticEvent));
        showToast(
          'info',
          decision === 'approve'
            ? `Approved ${card.id} — surfaced to agent`
            : `Denied ${card.id} — sent back to agent`,
        );
        return;
      }

      setReviewingCardId(card.id);
      try {
        const result = await executeWithAuthRecovery(
          (token) =>
            submitCardReview(
              apiBaseUrl,
              card.id,
              {
                decision,
                ...(noteValue !== undefined ? { note: noteValue } : {}),
                expected_version: card.version,
              },
              token,
              activeProjectId,
            ),
          {
            authPromptNotice:
              'Bearer token required to submit a card review.',
          },
        );
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) => {
            if (c.id !== card.id) {
              return c;
            }
            const keepLease = result.card.column === 'in_progress' || result.card.column === 'review';
            return {
              ...result.card,
              blocked_by: c.blocked_by,
              active_lease_agent_id: keepLease ? c.active_lease_agent_id : null,
              lease: keepLease ? c.lease : null,
              latest_receipt: c.latest_receipt,
              latest_artifact: c.latest_artifact,
              review_verdict: result.verdict,
              needs_agent_sync: true,
            };
          }),
        }));
        showToast(
          'info',
          decision === 'approve'
            ? `Approved ${card.id} — surfaced to agent`
            : `Denied ${card.id} — sent back to agent`,
        );
        void loadBoard(activeProjectId, { silent: true });
      } catch (err) {
        if (err instanceof ApiRequestError && err.statusCode === 401) {
          // useAuthRecovery already opened AuthModal with notice
        } else if (err instanceof ApiRequestError && err.statusCode === 412) {
          showToast(
            'error',
            `Version conflict on ${card.id} (expected v${String(card.version)}). Synced latest board state.`,
          );
          void loadBoard(activeProjectId);
        } else {
          showToast(
            'error',
            err instanceof Error ? err.message : `Failed to review ${card.id}`,
          );
        }
      } finally {
        setReviewingCardId(null);
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      boardState.snapshot.latest_event_seq,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
    ],
  );

  const handleRetireAgent = useCallback(
    async (agentId: string) => {
      if (connectionMode === 'preview') {
        return;
      }
      try {
        await executeWithAuthRecovery(
          (token) =>
            retireAgent(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              agentId,
            ),
          {
            authPromptNotice:
              'Enter your Bureauhaus Bearer token to send agents home.',
          },
        );
        await loadBoard(activeProjectId, { silent: true });
        showToast('info', `Sent ${agentId} home`);
      } catch (err) {
        if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
          showToast(
            'error',
            err instanceof Error ? err.message : `Failed to send ${agentId} home`,
          );
        }
        throw err;
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
    ],
  );

  const handleRetireIdleAgents = useCallback(async () => {
    if (connectionMode === 'preview') {
      return;
    }
    try {
      const res = await executeWithAuthRecovery(
        (token) =>
          retireIdleAgents({
            baseUrl: apiBaseUrl,
            token,
            projectId: activeProjectId,
          }),
        {
          authPromptNotice:
            'Enter your Bureauhaus Bearer token to clear idle agents.',
        },
      );
      await loadBoard(activeProjectId, { silent: true });
      const count =
        typeof res.retired_count === 'number'
          ? res.retired_count
          : Array.isArray(res.retired_agent_ids)
            ? res.retired_agent_ids.length
            : null;
      showToast(
        'info',
        count !== null
          ? `Cleared ${String(count)} idle ${count === 1 ? 'agent' : 'agents'}`
          : 'Cleared idle agents',
      );
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Failed to clear idle agents',
        );
      }
      throw err;
    }
  }, [
    activeProjectId,
    apiBaseUrl,
    connectionMode,
    executeWithAuthRecovery,
    loadBoard,
    showToast,
  ]);

  const pendingDecisions = useMemo(
    () => boardState.snapshot.pending_decisions ?? [],
    [boardState.snapshot.pending_decisions],
  );

  const pendingDecisionCounts = useMemo(
    () => countPendingDecisions(pendingDecisions),
    [pendingDecisions],
  );

  const cardsWithMetrics = useMemo(
    () =>
      boardState.cards.map((card) => {
        const metrics = workMetricsByCardId[card.id];
        if (!metrics) {
          return card;
        }
        return {
          ...card,
          ...(metrics.started_at !== undefined
            ? { started_at: metrics.started_at }
            : {}),
          ...(metrics.completed_at !== undefined
            ? { completed_at: metrics.completed_at }
            : {}),
          ...(metrics.elapsed_ms !== undefined
            ? { elapsed_ms: metrics.elapsed_ms }
            : {}),
          ...(typeof metrics.active_work_ms === 'number'
            ? { active_work_ms: metrics.active_work_ms }
            : {}),
          ...(typeof metrics.waiting_ms === 'number'
            ? { waiting_ms: metrics.waiting_ms }
            : {}),
          ...(typeof metrics.completion_summary === 'string'
            ? { completion_summary: metrics.completion_summary }
            : {}),
        };
      }),
    [boardState.cards, workMetricsByCardId],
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
                {pendingDecisionCounts.total > 0 && (
                  <span
                    data-testid="decisions-pending-badge"
                    className="rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                    style={{
                      backgroundColor:
                        pendingDecisionCounts.conflict > 0
                          ? 'rgba(224, 82, 82, 0.2)'
                          : 'rgba(224, 166, 62, 0.2)',
                      color:
                        pendingDecisionCounts.conflict > 0 ? '#e05252' : '#e0a63e',
                      border:
                        pendingDecisionCounts.conflict > 0
                          ? '1px solid rgba(224, 82, 82, 0.5)'
                          : '1px solid rgba(224, 166, 62, 0.45)',
                    }}
                  >
                    {String(pendingDecisionCounts.total)}
                  </span>
                )}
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
              versionMismatchDetected={updateMismatch}
              restarting={serverRestarting}
              autoReloadScheduled={autoReloadScheduled}
              onReload={() => window.location.reload()}
              onCancelAutoReload={() => setAutoReloadCancelled(true)}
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
                onClick={() => setShowProjectManagerModal(true)}
                disabled={connectionMode === 'preview'}
                title="Manage registered projects, rename, remove, and sync agent instruction files"
                aria-label="Open Project Manager"
                className="ml-1 inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)] disabled:opacity-45"
              >
                <FolderKanban className="h-3 w-3" />
                Projects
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

            {hostedMode?.non_loopback && (
              <span
                data-testid="hosted-mode-badge"
                title={
                  hostedMode.require_auth_read
                    ? 'Hosted non-loopback server (read + write Bearer auth required)'
                    : 'Hosted non-loopback / LAN server'
                }
                className="inline-flex items-center rounded border border-[rgba(111,168,220,0.45)] bg-[rgba(111,168,220,0.12)] px-2 py-1 text-[10px] font-semibold tracking-wider text-[#6fa8dc]"
              >
                HOSTED
              </span>
            )}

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

            <DitherTransition
              trigger="card_done"
              activeKey={rgbPreviewPulseKey}
              fringe={rgbFringe}
              department="art"
              durationMs={900}
              className="rounded"
            >
              <button
                type="button"
                onClick={() => {
                  setRgbFringe((v) => !v);
                  setRgbPreviewPulseKey((k) => k + 1);
                }}
                aria-pressed={rgbFringe}
                title="Toggle CRT RGB chromatic aberration fringe on Bayer dither celebration waves (Card Done, Decision Approved, Release Shipped)"
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition-colors ${
                  rgbFringe
                    ? 'border-[var(--bh-dept-art)] bg-[rgba(224,122,99,0.14)] text-[#e07a63]'
                    : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                RGB Fringe
              </button>
            </DitherTransition>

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

      {(activeView === 'board' || activeView === 'studio') && (
        <GovernanceBanner
          decisions={pendingDecisions}
          onOpenDecisions={() => setActiveView('decisions')}
          onQuickApprove={
            connectionMode === 'preview'
              ? undefined
              : (id, version) => void handleQuickApproveDecision(id, version)
          }
          approvingId={approvingDecisionId}
        />
      )}

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {activeView === 'board' ? (
          <>
            <OpsBoard
              events={boardState.events}
              agentNames={agentNames}
              cards={filteredCards}
              agents={boardState.agents}
              nowMs={nowMs}
              movingCardId={movingCardId}
              reviewingCardId={reviewingCardId}
              rgbFringe={rgbFringe}
              workMetricsByCardId={workMetricsByCardId}
              onSelectCard={handleSelectCard}
              onMoveCard={(params) => void handleMoveCard(params)}
              onReviewCard={(card, decision, note) =>
                handleReviewCard(card, decision, note)
              }
              onOpenNewCard={() => {
                setCreateCardError(null);
                setShowNewCardModal(true);
              }}
            />

            <ActivityLog
              agentNames={agentNames}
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
            onRetireAgent={
              connectionMode === 'preview' ? undefined : handleRetireAgent
            }
            onRetireIdleAgents={
              connectionMode === 'preview' ? undefined : handleRetireIdleAgents
            }
          />
        ) : activeView === 'decisions' ? (
          <DecisionsBoard
            key={activeProjectId ?? 'default'}
            apiBaseUrl={apiBaseUrl}
            bearerToken={authToken}
            projectId={activeProjectId}
            rgbFringe={rgbFringe}
            refreshTrigger={decisionsRefreshSeq}
            onDecisionUpdated={() => {
              if (connectionMode !== 'preview') {
                void loadBoard(activeProjectId, { silent: true });
              }
            }}
          />
        ) : (
          <ReleaseTrain
            key={activeProjectId ?? 'default'}
            apiBaseUrl={apiBaseUrl}
            bearerToken={authToken}
            projectId={activeProjectId}
            rgbFringe={rgbFringe}
            refreshTrigger={releasesRefreshSeq}
            cards={cardsWithMetrics}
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
          agentNames={agentNames}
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
          progress={progressByCard.get(selectedCard.id)}
          workMetrics={workMetricsByCardId[selectedCard.id]}
          executeWithAuthRecovery={executeWithAuthRecovery}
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
          onPreviewReview={handleReviewCard}
          onReviewSubmitted={(result) => {
            showToast(
              'info',
              result.verdict === 'approved'
                ? `Approved ${result.card.id} — surfaced to agent`
                : `Denied ${result.card.id} — sent back to agent`,
            );
          }}
          onRefreshBoard={
            connectionMode === 'preview'
              ? undefined
              : () => loadBoard(activeProjectId, { silent: true })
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

      {showProjectManagerModal && (
        <ProjectManagerModal
          projects={projects}
          activeProjectId={activeProjectId}
          apiBaseUrl={apiBaseUrl}
          authToken={authToken}
          executeWithAuthRecovery={executeWithAuthRecovery}
          onClose={() => setShowProjectManagerModal(false)}
          onSwitchProject={(projectId) => handleSwitchProject(projectId)}
          onProjectsChanged={handleProjectsChanged}
          onToast={(kind, text) => showToast(kind, text)}
        />
      )}

      {showSetupModal && (
        <SetupGuideModal
          onClose={() => setShowSetupModal(false)}
          serverUrl={resolvedServerUrl}
          activeProjectPath={activeProject?.repo_path ?? null}
          isHosted={Boolean(hostedMode?.non_loopback)}
        />
      )}

      {showAuthModal && (
        <AuthModal
          initialToken={authToken}
          initialBaseUrl={apiBaseUrl}
          notice={authNotice}
          onClose={() => setShowAuthModal(false)}
          onSave={(nextToken, nextBaseUrl) => {
            void (async () => {
              const prevToken = authToken;
              const trimmedToken = nextToken.trim();
              const trimmedBaseUrl = nextBaseUrl.trim();
              setAuthToken(trimmedToken);
              writeStorage(STORAGE_AUTH_TOKEN_KEY, trimmedToken);
              setAuthNotice(null);
              setShowAuthModal(false);

              const hostedOrRemote =
                !isLoopbackApiOrigin(trimmedBaseUrl) ||
                hostedModeRef.current?.require_auth_read === true;

              if (hostedOrRemote) {
                if (trimmedToken.length > 0) {
                  lastSyncedSessionKeyRef.current = `${trimmedBaseUrl}::${trimmedToken}`;
                  await createAuthSessionOnServer(
                    trimmedBaseUrl,
                    trimmedToken,
                  ).catch(() => undefined);
                } else {
                  lastSyncedSessionKeyRef.current = null;
                  await clearAuthSessionOnServer(
                    trimmedBaseUrl,
                    prevToken,
                  ).catch(() => undefined);
                }
              }

              if (trimmedBaseUrl !== apiBaseUrl) {
                hostedModeRef.current = null;
                setHostedMode(null);
              }
              setApiBaseUrl(trimmedBaseUrl);
              writeStorage(STORAGE_BASE_URL, trimmedBaseUrl);
              setWorkspaceReloadSeq((seq) => seq + 1);
              showToast('info', 'Saved connection settings.');
            })();
          }}
          onResyncLocalToken={recoverLocalToken}
          resyncing={recoveringAuth}
          isLoopback={
            isLoopbackApiOrigin(apiBaseUrl) &&
            !hostedMode?.non_loopback &&
            !hostedMode?.require_auth_read
          }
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
