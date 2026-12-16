import { Appearance, resolveTheme, type ThemeName } from './components/Appearance.js';
import { IDENTITY_CHANGED, resolveAgentNames } from './studio/identity.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DecisionScope,
  DecisionStatus,
  EventRecord,
  PendingDecisionSummary,
  Receipt,
} from '@bates/core';
import {
  BookOpen,
  Columns3,
  FolderGit2,
  FolderKanban,
  GitFork,
  HelpCircle,
  KeyRound,
  Plus,
  QrCode,
  Radio,
  Redo2,
  RefreshCw,
  Rocket,
  Search,
  ShieldCheck,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import type { CardColumn, Priority, YoloMode } from '@bates/core';
import {
  ApiRequestError,
  type BoardCardView,
  type ConnectionMode,
  type CreateCardPayload,
  DEFAULT_OPERATOR_ACTOR,
  type HealthHostedInfo,
  type HealthStatusResponse,
  type HealthStatusUpdate,
  type InboxItem,
  type OpsBoardColumn,
  type OpsBoardState,
  type ProjectSummary,
  addCardDependency,
  applySseEventToSnapshot,
  approveAllProposals,
  approveDecisionOnServer,
  approveProposal,
  askHuman,
  buildOccMovePayload,
  cardToView,
  clearAuthSessionOnServer,
  createAuthSessionOnServer,
  createCardOnServer,
  extractMetaBearerToken,
  fetchCardReceipts,
  fetchCrossBoardInbox,
  fetchHealthStatus,
  fetchOpsBoardState,
  fetchProjects,
  fetchRecentEvents,
  extractCardReviewDecision,
  fetchWorkHoursMetrics,
  filterCards,
  finishCard,
  getDepartmentHue,
  hasServerOrUiMismatch,
  latestAgentProgress,
  patchCardWithOcc,
  removeCardDependency,
  reorderGroupCards,
  retireAgent,
  retireIdleAgents,
  setYoloMode,
  submitCardReview,
  subscribeToBoardEvents,
  subscribeToInboxEvents,
  switchProjectOnServer,
  withdrawProposal,
} from './api/client.js';
import { ActivityLog } from './components/ActivityLog.js';
import { AuthModal } from './components/AuthModal.js';
import { NewCardModal } from './components/CardModal.js';
import { DecisionsBoard } from './components/DecisionsBoard.js';
import { DitherTransition } from './components/DitherTransition.js';
import {
  GovernanceBanner,
  countPendingDecisions,
  formatDecisionAlertToast,
} from './components/GovernanceBanner.js';
import { GraphView } from './components/GraphView.js';
import { InboxBell } from './components/InboxBell.js';
import { OpsBoard } from './components/OpsBoard.js';
import { PixelStudio } from './components/PixelStudio.js';
import { ProjectManagerModal } from './components/ProjectManagerModal.js';
import { QrModal } from './components/QrModal.js';
import { ReleaseTrain } from './components/ReleaseTrain.js';
import { SetupGuideModal } from './components/SetupGuideModal.js';
import { TaskDrawer } from './components/TaskDrawer.js';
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
import { UNDO_LIMIT, useUndoStack } from './hooks/useUndoStack.js';

declare const __BATES_BUILD__: string;

function emptyBoard(): OpsBoardState {
  return {
    snapshot: {
      counts: { backlog: 0, ready: 0, in_progress: 0, review: 0, blocked: 0, done: 0, archived: 0 },
      cards: [], active_agents: [], ready_count: 0, latest_event_seq: 0, truncated: false,
    },
    cards: [], groups: [], dependencies: [], departments: [], agents: [],
    events: [], receiptsByCard: {}, artifactsByCard: {},
  };
}

export type ActiveView = 'graph' | 'board' | 'studio' | 'decisions' | 'releases';
export type ThemeMode = ThemeName;

/**
 * Cycles to the previous or next registered project ID (`Shift+ArrowLeft` / `Shift+ArrowRight`).
 */
export function getAdjacentProjectId(
  projects: ReadonlyArray<Pick<ProjectSummary, 'id'>>,
  activeProjectId: string | null,
  direction: 'prev' | 'next',
): string | null {
  if (projects.length <= 1) {
    return null;
  }
  const currentIndex = activeProjectId
    ? projects.findIndex((p) => p.id === activeProjectId)
    : -1;
  if (currentIndex === -1) {
    return projects[0]?.id ?? null;
  }
  const delta = direction === 'next' ? 1 : -1;
  const nextIndex = (currentIndex + delta + projects.length) % projects.length;
  return projects[nextIndex]?.id ?? null;
}

/**
 * Collects stable deduplication keys for desktop attention alerts (`waiting_for_human`, `review`,
 * and `pendingDecisions`), ignoring `done`, `archived`, `blocked`, and `backlog` items.
 */
export function collectNotificationKeys(
  cards: readonly BoardCardView[],
  pendingDecisions: readonly PendingDecisionSummary[],
): string[] {
  const keys = new Set<string>();
  for (const decision of pendingDecisions) {
    keys.add(`decision:${decision.id}`);
  }
  for (const card of cards) {
    if (card.column === 'archived' || card.column === 'done') {
      continue;
    }
    if (card.waiting_for_human) {
      keys.add(
        `Question:${card.id}:${card.asked_at ?? (card.question_text || 'Open the task to reply')}`,
      );
    } else if (card.column === 'review') {
      keys.add(`Review:${card.id}`);
    }
  }
  return Array.from(keys);
}

export const STORAGE_ACTIVE_VIEW = 'bates.activeView';
export const STORAGE_THEME = 'bates.theme';
const STORAGE_RGB_FRINGE = 'bates.rgb_fringe';
const STORAGE_BASE_URL = 'bates.api_base_url';
const HEALTH_RECHECK_INTERVAL_MS = 30 * 60 * 1000;
const HEALTH_FAST_POLL_INTERVAL_MS = 1000;
const AUTO_RELOAD_DELAY_MS = 1200;

export function resolveInitialActiveView(raw: string | null | undefined): ActiveView {
  if (raw === 'board' || raw === 'kanban') return 'board';
  if (raw === 'decisions') return 'decisions';
  if (raw === 'releases') return 'releases';
  if (raw === 'studio') return 'studio';
  return 'graph';
}

export function resolveInitialTheme(raw: string | null | undefined): ThemeMode {
  return resolveTheme(raw);
}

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
  const [activeView, setActiveView] = useState<ActiveView>(() =>
    resolveInitialActiveView(readStorage(STORAGE_ACTIVE_VIEW, 'graph')),
  );
  const [theme, setTheme] = useState<ThemeMode>(() =>
    resolveInitialTheme(readStorage(STORAGE_THEME, 'dark')),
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

  const [boardState, setBoardState] = useState<OpsBoardState>(emptyBoard);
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
  const [priorityFilter, setPriorityFilter] = useState<Priority | null>(null);
  const [logCollapsed, setLogCollapsed] = useState(() => readStorage('bates.activityCollapsed', 'yes') === 'yes');
  useEffect(() => {
    writeStorage('bates.activityCollapsed', logCollapsed ? 'yes' : 'no');
  }, [logCollapsed]);

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastMultiAnchorId, setLastMultiAnchorId] = useState<string | null>(null);
  const [receiptsLoading, setReceiptsLoading] = useState<boolean>(false);
  const [movingCardId, setMovingCardId] = useState<string | null>(null);
  const [reviewingCardId, setReviewingCardId] = useState<string | null>(null);

  const [showNewCardModal, setShowNewCardModal] = useState<boolean>(false);
  const [newCardGroupId, setNewCardGroupId] = useState<string | null>(null);
  const [creatingCard, setCreatingCard] = useState<boolean>(false);
  const [createCardError, setCreateCardError] = useState<string | null>(null);

  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [showSetupModal, setShowSetupModal] = useState<boolean>(false);
  const [showQrModal, setShowQrModal] = useState<boolean>(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState<boolean>(false);
  const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
  const [inboxLoading, setInboxLoading] = useState<boolean>(false);
  const pendingOpenCardIdRef = useRef<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [hostedMode, setHostedMode] = useState<HealthHostedInfo | null>(null);
  const [workspaceReloadSeq, setWorkspaceReloadSeq] = useState<number>(0);
  const [toastMessage, setToastMessage] = useState<{
    kind: 'error' | 'info';
    text: string;
    undoable?: boolean;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const undoStack = useUndoStack(UNDO_LIMIT);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [decisionsRefreshSeq, setDecisionsRefreshSeq] = useState<number>(0);
  const [releasesRefreshSeq, setReleasesRefreshSeq] = useState<number>(0);
  const loadGeneration = useRef(0);
  const foregroundPending = useRef(true);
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
    writeStorage(STORAGE_ACTIVE_VIEW, activeView);
  }, [activeView]);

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

  const showToast = useCallback(
    (kind: 'error' | 'info', text: string, options?: { undoable?: boolean }) => {
      setToastMessage({
        kind,
        text,
        ...(options?.undoable ? { undoable: true } : {}),
      });
    },
    [],
  );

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
        loadGeneration.current += 1;
        foregroundPending.current = true;
        if (activeProjectKeyRef.current !== targetKey) {
          setConnectionMode('preview');
          setBoardState(emptyBoard());
          setWorkMetricsByCardId({});
          setSelectedCardId(null);
          setMultiSelectedIds(new Set());
          setShowNewCardModal(false);
        }
        activeProjectKeyRef.current = targetKey;
        setLoading(true);
      }
      if (isSilent && (foregroundPending.current || activeProjectKeyRef.current !== targetKey)) return;
      const generation = loadGeneration.current;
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

        if (generation !== loadGeneration.current || activeProjectKeyRef.current !== targetKey) {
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
        if (!isSilent && generation === loadGeneration.current) {
          setConnectionMode('preview');
          setWorkMetricsByCardId({});
          setBoardState(emptyBoard());
          setSelectedCardId(null);
          setShowNewCardModal(false);
        }
      } finally {
        if (!isSilent && generation === loadGeneration.current) {
          foregroundPending.current = false;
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
    const generation = ++loadGeneration.current;
    foregroundPending.current = true;
    setLoading(true);
    const currentBaseUrl = apiBaseUrlRef.current;
    const health = await fetchHealthStatus(currentBaseUrl).catch(() => null);
    if (generation !== loadGeneration.current) return;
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

    if (generation !== loadGeneration.current) return;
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
    if (generation !== loadGeneration.current) return;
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
    setConnectionMode('preview');
    setBoardState(emptyBoard());
    setSelectedCardId(null);
    setMultiSelectedIds(new Set());
    setShowNewCardModal(false);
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
        if (activeProjectKeyRef.current !== loadedProjectKey) return;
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
        showToast('info', 'Bates server is restarting to apply an update…');
      },
      onStatusChange: (status) => {
        if (activeProjectKeyRef.current !== loadedProjectKey) return;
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
    showAuthModal ||
    showQrModal;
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
        priority: priorityFilter,
      }),
    [boardState.cards, searchQuery, departmentFilter, priorityFilter, agentNames],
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

  const refreshInbox = useCallback(async () => {
    if (connectionMode === 'preview') {
      return;
    }
    setInboxLoading(true);
    try {
      const res = await fetchCrossBoardInbox(apiBaseUrl, authTokenRef.current);
      setInboxItems(res.items);
    } catch {
      // Best-effort inbox fetch
    } finally {
      setInboxLoading(false);
    }
  }, [apiBaseUrl, connectionMode]);

  useEffect(() => {
    if (connectionMode === 'preview') {
      setInboxItems([]);
      return;
    }
    void refreshInbox();
    const unsubscribe = subscribeToInboxEvents({
      baseUrl: apiBaseUrl,
      onCrossBoardEvent: (evt) => {
        const label = evt.display_id ?? evt.card_id;
        if (evt.kind === 'agent_asked') {
          showToast(
            'info',
            `Waiting for you (${evt.project_name}): ${label} — ${evt.question_text ?? evt.title ?? 'Question'}`,
          );
        } else if (evt.kind === 'task_finished' && evt.column === 'review') {
          showToast(
            'info',
            `Ready for review (${evt.project_name}): ${label}${evt.title ? ` — ${evt.title}` : ''}`,
          );
        } else if (evt.kind === 'proposal_created') {
          showToast(
            'info',
            `New proposal (${evt.project_name}): ${label}${evt.title ? ` — ${evt.title}` : ''}`,
          );
        }
        void refreshInbox();
      },
      onInboxUpdate: () => {
        void refreshInbox();
      },
      onProjectEvent: () => {
        void refreshInbox();
      },
    });
    return () => unsubscribe();
  }, [apiBaseUrl, connectionMode, refreshInbox, showToast]);

  const handleSwitchProjectRef = useRef<((nextProjectId: string) => Promise<void>) | null>(null);

  const handleSelectInboxItem = useCallback(
    (item: InboxItem) => {
      if (activeView !== 'graph' && activeView !== 'board') {
        setActiveView('board');
      }
      if (item.project_id === activeProjectId || !activeProjectId) {
        const found = boardState.cards.find((c) => c.id === item.card_id);
        if (found) {
          handleSelectCard(found);
        } else {
          setSelectedCardId(item.card_id);
        }
        return;
      }
      pendingOpenCardIdRef.current = item.card_id;
      void handleSwitchProjectRef.current?.(item.project_id);
    },
    [activeProjectId, activeView, boardState.cards, handleSelectCard],
  );

  useEffect(() => {
    const pendingCardId = pendingOpenCardIdRef.current;
    if (!pendingCardId) {
      return;
    }
    const found = boardState.cards.find((c) => c.id === pendingCardId);
    if (found) {
      pendingOpenCardIdRef.current = null;
      handleSelectCard(found);
    }
  }, [boardState.cards, handleSelectCard]);

  const handleToggleMultiSelect = useCallback(
    (card: BoardCardView, additive: boolean, range: boolean) => {
      setMultiSelectedIds((prev) => {
        const next = new Set(additive || range ? prev : []);
        if (range && lastMultiAnchorId) {
          const idxA = filteredCards.findIndex((c) => c.id === lastMultiAnchorId);
          const idxB = filteredCards.findIndex((c) => c.id === card.id);
          if (idxA !== -1 && idxB !== -1) {
            const [lo, hi] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
            for (let i = lo; i <= hi; i += 1) {
              const item = filteredCards[i];
              if (item) next.add(item.id);
            }
            return next;
          }
        }
        if (next.has(card.id)) {
          next.delete(card.id);
        } else {
          next.add(card.id);
        }
        return next;
      });
      setLastMultiAnchorId(card.id);
    },
    [filteredCards, lastMultiAnchorId],
  );

  const handleClearMultiSelect = useCallback(() => {
    setMultiSelectedIds(new Set());
    setLastMultiAnchorId(null);
  }, []);

  const handleMoveCard = useCallback(
    async (
      {
        card,
        targetColumn,
        targetRank,
      }: {
        card: BoardCardView;
        targetColumn: CardColumn;
        targetRank: string;
      },
      options?: { recordUndo?: boolean },
    ) => {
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
      const prevColumn = card.column;
      const prevRank = card.rank;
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
        if (options?.recordUndo !== false && prevColumn !== targetColumn) {
          undoStack.push({
            id: `move_${card.id}_${String(nextSeq)}`,
            label: `Move ${card.display_id ?? card.id} to ${targetColumn}`,
            undo: () => {
              setBoardState((prev) => {
                const curr = prev.cards.find((c) => c.id === card.id);
                if (!curr) return prev;
                return {
                  ...prev,
                  cards: prev.cards.map((c) =>
                    c.id === card.id ? { ...c, column: prevColumn, rank: prevRank } : c,
                  ),
                };
              });
            },
            redo: () => {
              setBoardState((prev) => {
                const curr = prev.cards.find((c) => c.id === card.id);
                if (!curr) return prev;
                return {
                  ...prev,
                  cards: prev.cards.map((c) =>
                    c.id === card.id ? { ...c, column: targetColumn, rank: targetRank } : c,
                  ),
                };
              });
            },
          });
          showToast('info', `Moved ${card.display_id ?? card.id} → ${targetColumn}`, {
            undoable: true,
          });
        }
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
        if (options?.recordUndo !== false && prevColumn !== targetColumn) {
          undoStack.push({
            id: `move_${card.id}_${String(result.card.version)}`,
            label: `Move ${card.display_id ?? card.id} to ${targetColumn}`,
            undo: async () => {
              await executeWithAuthRecovery((token) =>
                patchCardWithOcc(
                  { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                  card.id,
                  buildOccMovePayload({
                    expectedVersion: result.card.version,
                    targetColumn: prevColumn,
                    targetRank: prevRank,
                    actor: DEFAULT_OPERATOR_ACTOR,
                  }),
                  activeProjectId,
                ),
              );
              await loadBoard(activeProjectId, { silent: true });
            },
            redo: async () => {
              await loadBoard(activeProjectId, { silent: true });
              const fresh = boardState.cards.find((c) => c.id === card.id);
              if (!fresh) return;
              await executeWithAuthRecovery((token) =>
                patchCardWithOcc(
                  { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                  card.id,
                  buildOccMovePayload({
                    expectedVersion: fresh.version,
                    targetColumn,
                    targetRank,
                    actor: DEFAULT_OPERATOR_ACTOR,
                  }),
                  activeProjectId,
                ),
              );
              await loadBoard(activeProjectId, { silent: true });
            },
          });
          showToast('info', `Moved ${card.display_id ?? card.id} → ${targetColumn}`, {
            undoable: true,
          });
        }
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
      boardState.cards,
      boardState.snapshot.latest_event_seq,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
      undoStack,
    ],
  );

  const handleApproveProposal = useCallback(
    async (card: BoardCardView) => {
      if (card.column !== 'backlog') return;
      if (connectionMode === 'preview') {
        await handleMoveCard({ card, targetColumn: 'ready', targetRank: card.rank });
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            approveProposal(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              { expected_version: card.version },
            ),
          { authPromptNotice: 'Bearer token required to approve proposal.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        undoStack.push({
          id: `approve_${card.id}_${String(res.card.version)}`,
          label: `Approve ${card.display_id ?? card.id}`,
          undo: async () => {
            await executeWithAuthRecovery((token) =>
              patchCardWithOcc(
                { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                card.id,
                { expected_version: res.card.version, column: 'backlog' },
                activeProjectId,
              ),
            );
            await loadBoard(activeProjectId, { silent: true });
          },
          redo: async () => {
            await loadBoard(activeProjectId, { silent: true });
          },
        });
        showToast('info', `Approved ${card.display_id ?? card.id} → To do`, { undoable: true });
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to approve proposal');
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      handleMoveCard,
      loadBoard,
      showToast,
      undoStack,
    ],
  );

  const handleApproveAllProposals = useCallback(async () => {
    const proposals = boardState.cards.filter((c) => c.column === 'backlog');
    if (proposals.length === 0) return;
    if (connectionMode === 'preview') {
      const nextSeq = boardState.snapshot.latest_event_seq + 1;
      setBoardState((prev) => ({
        ...prev,
        cards: prev.cards.map((c) =>
          c.column === 'backlog' ? { ...c, column: 'ready', version: c.version + 1 } : c,
        ),
        snapshot: { ...prev.snapshot, latest_event_seq: nextSeq },
      }));
      showToast('info', `Approved ${String(proposals.length)} proposals`);
      return;
    }
    try {
      const res = await executeWithAuthRecovery(
        (token) =>
          approveAllProposals({ baseUrl: apiBaseUrl, token, projectId: activeProjectId }),
        { authPromptNotice: 'Bearer token required to approve all proposals.' },
      );
      for (const evt of res.events) {
        setBoardState((prev) => applySseEventPreservingGovernance(prev, evt));
      }
      await loadBoard(activeProjectId, { silent: true });
      undoStack.push({
        id: `approve_all_${String(Date.now())}`,
        label: `Approve ${String(res.count)} proposals`,
        undo: async () => {
          for (const movedCard of res.cards) {
            await executeWithAuthRecovery((token) =>
              patchCardWithOcc(
                { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                movedCard.id,
                { expected_version: movedCard.version, column: 'backlog' },
                activeProjectId,
              ),
            );
          }
          await loadBoard(activeProjectId, { silent: true });
        },
        redo: async () => {
          await executeWithAuthRecovery((token) =>
            approveAllProposals({ baseUrl: apiBaseUrl, token, projectId: activeProjectId }),
          );
          await loadBoard(activeProjectId, { silent: true });
        },
      });
      showToast('info', `Approved ${String(res.count)} proposals → To do`, { undoable: true });
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to approve all proposals');
    }
  }, [
    activeProjectId,
    apiBaseUrl,
    boardState.cards,
    boardState.snapshot.latest_event_seq,
    connectionMode,
    executeWithAuthRecovery,
    loadBoard,
    showToast,
    undoStack,
  ]);

  const handleWithdrawProposal = useCallback(
    async (card: BoardCardView) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.filter((c) => c.id !== card.id),
        }));
        if (selectedCardId === card.id) setSelectedCardId(null);
        showToast('info', `Withdrew proposal ${card.display_id ?? card.id}`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            withdrawProposal(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              { expected_version: card.version },
            ),
          { authPromptNotice: 'Bearer token required to withdraw proposal.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        if (selectedCardId === card.id) setSelectedCardId(null);
        showToast('info', `Withdrew proposal ${card.display_id ?? card.id}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to withdraw proposal');
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      selectedCardId,
      showToast,
    ],
  );

  const handleStartTask = useCallback(
    async (card: BoardCardView) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            c.id === card.id
              ? { ...c, column: 'in_progress', started_by: 'human', version: c.version + 1 }
              : c,
          ),
        }));
        showToast('info', `Started ${card.display_id ?? card.id} as Human`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            patchCardWithOcc(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              {
                expected_version: card.version,
                column: 'in_progress',
                started_by: 'human',
              },
              activeProjectId,
            ),
          { authPromptNotice: 'Bearer token required to start task.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        showToast('info', `Started ${card.display_id ?? card.id} as Human`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to start task');
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, showToast],
  );

  const handleFinishCard = useCallback(
    async (card: BoardCardView, summary: string) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            c.id === card.id
              ? {
                  ...c,
                  column: 'review',
                  completion_summary: summary,
                  waiting_for_human: false,
                  version: c.version + 1,
                }
              : c,
          ),
        }));
        showToast('info', `Submitted ${card.display_id ?? card.id} to Review`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            finishCard(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              { summary, expected_version: card.version },
            ),
          { authPromptNotice: 'Bearer token required to finish task.' },
        );
        await loadBoard(activeProjectId, { silent: true });
        showToast('info', `Finished ${card.display_id ?? card.id} → ${res.column}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to finish task');
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, loadBoard, showToast],
  );

  const handleAskHuman = useCallback(
    async (card: BoardCardView, question: string) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            c.id === card.id
              ? {
                  ...c,
                  waiting_for_human: true,
                  question_text: question,
                  asked_by: 'local-operator',
                  asked_at: new Date().toISOString(),
                  version: c.version + 1,
                }
              : c,
          ),
        }));
        showToast('info', `Flagged question on ${card.display_id ?? card.id}`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            askHuman(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              { question, expected_version: card.version },
            ),
          { authPromptNotice: 'Bearer token required to ask question.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        showToast('info', `Flagged question on ${card.display_id ?? card.id}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to flag question');
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, showToast],
  );

  const handleSetYoloMode = useCallback(
    async (card: BoardCardView, mode: YoloMode) => {
      const prevMode = card.yolo_mode ?? 'off';
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            c.id === card.id ? { ...c, yolo_mode: mode, version: c.version + 1 } : c,
          ),
        }));
        showToast('info', `Set ${card.display_id ?? card.id} YOLO mode → ${mode}`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            setYoloMode(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              card.id,
              { yolo_mode: mode, expected_version: card.version },
            ),
          { authPromptNotice: 'Bearer token required to configure YOLO mode.' },
        );
        for (const evt of res.events) {
          setBoardState((prev) => applySseEventPreservingGovernance(prev, evt));
        }
        await loadBoard(activeProjectId, { silent: true });
        undoStack.push({
          id: `yolo_${card.id}_${String(res.card.version)}`,
          label: `Set YOLO ${mode} on ${card.display_id ?? card.id}`,
          undo: async () => {
            await executeWithAuthRecovery((token) =>
              setYoloMode(
                { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                card.id,
                { yolo_mode: prevMode },
              ),
            );
            await loadBoard(activeProjectId, { silent: true });
          },
          redo: async () => {
            await executeWithAuthRecovery((token) =>
              setYoloMode(
                { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
                card.id,
                { yolo_mode: mode },
              ),
            );
            await loadBoard(activeProjectId, { silent: true });
          },
        });
        showToast('info', `YOLO mode → ${mode} on ${card.display_id ?? card.id}`, {
          undoable: true,
        });
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to update YOLO mode');
      }
    },
    [
      activeProjectId,
      apiBaseUrl,
      connectionMode,
      executeWithAuthRecovery,
      loadBoard,
      showToast,
      undoStack,
    ],
  );

  const handleAddDependency = useCallback(
    async (cardId: string, dependsOnId: string) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => {
          const deps = prev.dependencies ?? [];
          if (deps.some((d) => d.card_id === cardId && d.depends_on_id === dependsOnId)) {
            return prev;
          }
          const depCard = prev.cards.find((c) => c.id === dependsOnId);
          return {
            ...prev,
            dependencies: [
              ...deps,
              { card_id: cardId, depends_on_id: dependsOnId, created_at: new Date().toISOString() },
            ],
            cards: prev.cards.map((c) =>
              c.id === cardId && depCard && depCard.column !== 'done'
                ? {
                    ...c,
                    blocked_by: c.blocked_by.includes(dependsOnId)
                      ? c.blocked_by
                      : [...c.blocked_by, dependsOnId],
                    derived_blocked: true,
                  }
                : c,
            ),
          };
        });
        showToast('info', `Added dependency ${dependsOnId} → ${cardId}`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            addCardDependency(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              cardId,
              dependsOnId,
            ),
          { authPromptNotice: 'Bearer token required to add dependency.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        await loadBoard(activeProjectId, { silent: true });
        showToast('info', `Added dependency ${dependsOnId} → ${cardId}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to add dependency');
        throw err;
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, loadBoard, showToast],
  );

  const handleRemoveDependency = useCallback(
    async (cardId: string, dependsOnId: string) => {
      if (connectionMode === 'preview') {
        setBoardState((prev) => ({
          ...prev,
          dependencies: (prev.dependencies ?? []).filter(
            (d) => !(d.card_id === cardId && d.depends_on_id === dependsOnId),
          ),
          cards: prev.cards.map((c) =>
            c.id === cardId
              ? {
                  ...c,
                  blocked_by: c.blocked_by.filter((id) => id !== dependsOnId),
                }
              : c,
          ),
        }));
        showToast('info', `Removed dependency ${dependsOnId} → ${cardId}`);
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            removeCardDependency(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              cardId,
              dependsOnId,
            ),
          { authPromptNotice: 'Bearer token required to remove dependency.' },
        );
        if (res.event) {
          setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event!));
        }
        await loadBoard(activeProjectId, { silent: true });
        showToast('info', `Removed dependency ${dependsOnId} → ${cardId}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to remove dependency');
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, loadBoard, showToast],
  );

  const handleReorderGroup = useCallback(
    async (groupId: string | null, cardIds: string[]) => {
      if (connectionMode === 'preview') {
        const orderMap = new Map<string, number>(cardIds.map((id, i) => [id, i]));
        setBoardState((prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            orderMap.has(c.id) ? { ...c, manual_order: orderMap.get(c.id) } : c,
          ),
        }));
        return;
      }
      try {
        const res = await executeWithAuthRecovery(
          (token) =>
            reorderGroupCards(
              { baseUrl: apiBaseUrl, token, projectId: activeProjectId },
              groupId,
              cardIds,
            ),
          { authPromptNotice: 'Bearer token required to reorder lane.' },
        );
        setBoardState((prev) => applySseEventPreservingGovernance(prev, res.event));
        await loadBoard(activeProjectId, { silent: true });
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to reorder lane');
      }
    },
    [activeProjectId, apiBaseUrl, connectionMode, executeWithAuthRecovery, loadBoard, showToast],
  );

  const handleBatchApprove = useCallback(
    async (selectedCards: ReadonlyArray<BoardCardView>) => {
      const proposals = selectedCards.filter((c) => c.column === 'backlog');
      for (const c of proposals) {
        await handleApproveProposal(c);
      }
      handleClearMultiSelect();
    },
    [handleApproveProposal, handleClearMultiSelect],
  );

  const handleBatchMarkDone = useCallback(
    async (selectedCards: ReadonlyArray<BoardCardView>) => {
      for (const c of selectedCards) {
        if (c.column !== 'done') {
          await handleMoveCard({ card: c, targetColumn: 'done', targetRank: c.rank });
        }
      }
      handleClearMultiSelect();
    },
    [handleClearMultiSelect, handleMoveCard],
  );

  const handleBatchDeleteOrWithdraw = useCallback(
    async (selectedCards: ReadonlyArray<BoardCardView>) => {
      for (const c of selectedCards) {
        if (c.column === 'backlog') {
          await handleWithdrawProposal(c);
        } else if (c.column !== 'archived') {
          await handleMoveCard({ card: c, targetColumn: 'archived', targetRank: c.rank });
        }
      }
      handleClearMultiSelect();
    },
    [handleClearMultiSelect, handleMoveCard, handleWithdrawProposal],
  );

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

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          void undoStack.performRedo().then((entry) => {
            if (entry) showToast('info', `Redid: ${entry.label}`);
          });
        } else {
          void undoStack.performUndo().then((entry) => {
            if (entry) showToast('info', `Undid: ${entry.label}`);
          });
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        void undoStack.performRedo().then((entry) => {
          if (entry) showToast('info', `Redid: ${entry.label}`);
        });
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const nextProjectId = getAdjacentProjectId(
          projects,
          activeProjectId,
          event.key === 'ArrowLeft' ? 'prev' : 'next',
        );
        if (nextProjectId) {
          event.preventDefault();
          void handleSwitchProjectRef.current?.(nextProjectId);
        }
        return;
      }

      if (event.key === '1' || event.key === 'g' || event.key === 'G') {
        setActiveView('graph');
      } else if (event.key === '2' || event.key === 'b' || event.key === 'B') {
        setActiveView('board');
      } else if (event.key === '3') {
        setActiveView('decisions');
      } else if (event.key === '4') {
        setActiveView('releases');
      } else if (event.key === '5') {
        setActiveView('studio');
      } else if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === '?') {
        event.preventDefault();
        setShowShortcutsModal((v) => !v);
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        if (connectionMode === 'preview') return;
        setNewCardGroupId(null);
        setCreateCardError(null);
        setShowNewCardModal(true);
      } else if (event.key === 'Escape') {
        if (showShortcutsModal) {
          setShowShortcutsModal(false);
        } else if (selectedCardId) {
          setSelectedCardId(null);
        } else if (multiSelectedIds.size > 0) {
          handleClearMultiSelect();
        } else if (searchQuery || departmentFilter || priorityFilter) {
          setSearchQuery('');
          setDepartmentFilter(null);
          setPriorityFilter(null);
        }
      } else if (event.key === 'a' || event.key === 'A') {
        const targets =
          multiSelectedIds.size > 0
            ? boardState.cards.filter((c) => multiSelectedIds.has(c.id))
            : selectedCardId
              ? boardState.cards.filter((c) => c.id === selectedCardId)
              : [];
        if (targets.some((c) => c.column === 'backlog')) {
          event.preventDefault();
          void handleBatchApprove(targets);
        }
      } else if (event.key === 's' || event.key === 'S') {
        const current = selectedCardId
          ? boardState.cards.find((c) => c.id === selectedCardId)
          : undefined;
        if (current && current.column === 'ready' && (activeView === 'graph' || activeView === 'board')) {
          event.preventDefault();
          void handleStartTask(current);
        } else {
          setActiveView('studio');
        }
      } else if (event.key === 'd' || event.key === 'D') {
        const targets =
          multiSelectedIds.size > 0
            ? boardState.cards.filter((c) => multiSelectedIds.has(c.id))
            : selectedCardId
              ? boardState.cards.filter((c) => c.id === selectedCardId)
              : [];
        if (targets.length > 0 && (activeView === 'graph' || activeView === 'board')) {
          event.preventDefault();
          void handleBatchMarkDone(targets);
        } else {
          setActiveView('decisions');
        }
      } else if (event.key === 'r' || event.key === 'R') {
        if (!selectedCardId) {
          setActiveView('releases');
        }
      } else if (event.key === 'p' || event.key === 'P') {
        const current = selectedCardId
          ? boardState.cards.find((c) => c.id === selectedCardId)
          : undefined;
        if (current && current.column === 'in_progress') {
          event.preventDefault();
          void handleMoveCard({ card: current, targetColumn: 'ready', targetRank: current.rank });
        }
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        const targets =
          multiSelectedIds.size > 0
            ? boardState.cards.filter((c) => multiSelectedIds.has(c.id))
            : selectedCardId
              ? boardState.cards.filter((c) => c.id === selectedCardId)
              : [];
        if (targets.length > 0 && (activeView === 'graph' || activeView === 'board')) {
          event.preventDefault();
          void handleBatchDeleteOrWithdraw(targets);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeProjectId,
    activeView,
    boardState.cards,
    connectionMode,
    departmentFilter,
    handleBatchApprove,
    handleBatchDeleteOrWithdraw,
    handleBatchMarkDone,
    handleClearMultiSelect,
    handleMoveCard,
    handleStartTask,
    multiSelectedIds,
    priorityFilter,
    projects,
    searchQuery,
    selectedCardId,
    showShortcutsModal,
    showToast,
    undoStack,
  ]);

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
              'Enter your Bates Bearer token to create cards.',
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

  handleSwitchProjectRef.current = handleSwitchProject;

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
              'Enter your Bates Bearer token to approve governance decisions.',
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
              'Enter your Bates Bearer token to send agents home.',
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
            'Enter your Bates Bearer token to clear idle agents.',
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

  const workspaceKey = JSON.stringify([apiBaseUrl, loadedProjectKey]);
  const [alerts, setAlerts] = useState(() => readStorage('bates.desktopAlerts', 'off') === 'on');
  const attention = useMemo(() => {
    const active = boardState.cards.filter(c => c.column !== 'archived' && c.column !== 'done');
    const blocked = active.filter(c => c.column === 'blocked' || c.derived_blocked);
    const running = active.filter(c => c.column === 'in_progress' && !c.waiting_for_human && !c.derived_blocked);
    const done = boardState.cards.filter(c => c.column === 'done').length;
    const keys = collectNotificationKeys(boardState.cards, pendingDecisions);
    return { blocked, running, done, total: active.length + done, keys };
  }, [boardState.cards, pendingDecisions]);
  const previousAttention = useRef<{ key: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (connectionMode === 'preview') {
      previousAttention.current = null;
      return;
    }
    const oldTitle = document.title;
    const count = attention.keys.length;
    document.title = (count ? '(' + count + ') ' : '') + 'Bates · ' + attention.running.length + ' running';
    const previous = previousAttention.current;
    previousAttention.current = { key: workspaceKey, ids: new Set(attention.keys) };
    if (alerts && document.hidden && previous?.key === workspaceKey &&
        attention.keys.some(id => !previous.ids.has(id)) &&
        typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const notice = new Notification('Bates needs your input', {
          body: count + (count === 1 ? ' item awaiting you' : ' items awaiting you'),
          tag: 'bates-attention',
        });
        notice.onclick = () => { window.focus(); notice.close(); };
      } catch { /* Some browsers only support service worker notifications. */ }
    }
    return () => { document.title = oldTitle; };
  }, [alerts, attention, connectionMode, workspaceKey]);

  const toggleAlerts = async () => {
    try {
      if (!alerts && await Notification.requestPermission() !== 'granted') {
        showToast('info', 'Desktop alerts need browser notification permission.');
        return;
      }
      writeStorage('bates.desktopAlerts', alerts ? 'off' : 'on');
      setAlerts(!alerts);
    } catch { showToast('error', 'Desktop notifications are unavailable in this browser.'); }
  };
  const statusMeta =
    connectionMode === 'live'
      ? { label: 'Live', dot: '#2bb3a3', text: '#2bb3a3' }
      : connectionMode === 'reconnecting'
        ? { label: 'Reconnecting', dot: '#e0a63e', text: '#e0a63e' }
        : { label: loading ? 'Connecting…' : 'Offline', dot: '#a394e8', text: '#a394e8' };

  return (
    <div className="flex h-screen flex-col overflow-hidden xl:pl-48 bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]">
      <header className="shrink-0 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3 xl:fixed xl:inset-y-0 xl:left-0 xl:w-48 xl:flex-col xl:flex-nowrap xl:items-stretch xl:gap-6 xl:border-r xl:border-[var(--bh-border-hairline)] xl:bg-[var(--bh-bg-surface)] xl:px-3 xl:py-5">
            <div className="flex items-center gap-2 xl:pl-1">
              <BatesLogo />
              <div>
                <div className="flex items-center gap-2 xl:flex-col xl:items-start xl:gap-1">
                  <span
                    className="text-sm font-bold tracking-tight text-[var(--bh-text-primary)]"
                    style={{ fontFamily: 'var(--bh-font-display)' }}
                  >
                    BATES
                  </span>
                  <span
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {typeof __BATES_BUILD__ === 'string' ? __BATES_BUILD__ : 'OPS'}
                  </span>
                </div>
              </div>
            </div>

            <nav
              aria-label="Primary View Switcher"
              className="flex max-w-full items-center gap-1 overflow-x-auto xl:flex-col xl:items-stretch xl:overflow-y-auto"
            >
              <button
                type="button"
                aria-current={activeView === 'graph' ? 'page' : undefined}
                onClick={() => setActiveView('graph')}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
                  activeView === 'graph'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-dept-core)]'
                    : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)]'
                }`}
              >
                <GitFork className="h-4 w-4" />
                Graph
                <kbd aria-hidden="true" className="ml-auto hidden rounded xl:block border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  G
                </kbd>
              </button>

              <button
                type="button"
                aria-current={activeView === 'board' ? 'page' : undefined}
                onClick={() => setActiveView('board')}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
                  activeView === 'board'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-dept-core)]'
                    : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)]'
                }`}
              >
                <Columns3 className="h-4 w-4" />
                Kanban
                <kbd aria-hidden="true" className="ml-auto hidden rounded xl:block border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  B
                </kbd>
              </button>

              <button
                type="button"
                aria-current={activeView === 'decisions' ? 'page' : undefined}
                onClick={() => setActiveView('decisions')}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
                  activeView === 'decisions'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-dept-core)]'
                    : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)]'
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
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
                <kbd aria-hidden="true" className="ml-auto hidden rounded xl:block border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  D
                </kbd>
              </button>

              <button
                type="button"
                aria-current={activeView === 'releases' ? 'page' : undefined}
                onClick={() => setActiveView('releases')}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
                  activeView === 'releases'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-dept-core)]'
                    : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)]'
                }`}
              >
                <Rocket className="h-4 w-4" />
                Releases
                <kbd aria-hidden="true" className="ml-auto hidden rounded xl:block border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  R
                </kbd>
              </button>

              <button
                type="button"
                aria-current={activeView === 'studio' ? 'page' : undefined}
                onClick={() => setActiveView('studio')}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
                  activeView === 'studio'
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-dept-core)]'
                    : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)]'
                }`}
              >
                <Sparkles className="h-4 w-4" />
                Studio
                <kbd aria-hidden="true" className="ml-auto hidden rounded xl:block border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  S
                </kbd>
              </button>
            </nav>
          </div>

          <div
            className="flex min-w-0 flex-wrap items-center gap-2 text-xs"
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
                    {connectionMode === 'preview' ? 'Workspace' : 'default'}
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

            <InboxBell
              items={inboxItems}
              loading={inboxLoading}
              onSelectItem={handleSelectInboxItem}
              onRefresh={() => void refreshInbox()}
            />

            <Appearance theme={theme} onChange={setTheme} />
            <details
              className="relative"
              onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary className="cursor-pointer rounded-md border border-[var(--bh-border-hairline)] px-3 py-1.5 text-xs">Settings</summary>
              <div className="fixed right-3 z-50 mt-2 grid max-h-[55vh] w-56 gap-2 overflow-auto rounded-xl border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-3 shadow-xl"
                onClick={e => { if ((e.target as Element).closest('button:not([aria-pressed])')) e.currentTarget.closest('details')?.removeAttribute('open'); }}>
            <button
              type="button"
              data-testid="mobile-qr-button"
              onClick={() => setShowQrModal(true)}
              disabled={connectionMode === 'preview'}
              title="Open single-use Mobile QR login handoff"
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)] disabled:opacity-45"
            >
              <QrCode className="h-3.5 w-3.5 text-[#2bb3a3]" />
              Mobile QR
            </button>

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

              </div>
            </details>

            <button
              type="button"
              onClick={() => setShowShortcutsModal((v) => !v)}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {(activeView === 'graph' || activeView === 'board') && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--bh-text-muted)]" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by ID, title, tag, branch, agent... (/)"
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

              <div
                className="flex items-center gap-1"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {(['P0', 'P1', 'P2'] as const).map((p) => {
                  const active = priorityFilter === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPriorityFilter((prev) => (prev === p ? null : p))}
                      className={`rounded border px-2 py-1 text-[10px] transition-colors ${
                        active
                          ? 'border-[var(--bh-dept-qa)] bg-[rgba(224,166,62,0.16)] text-[var(--bh-dept-qa)]'
                          : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                      }`}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {undoStack.canUndo && (
                <button
                  type="button"
                  onClick={() =>
                    void undoStack.performUndo().then((entry) => {
                      if (entry) showToast('info', `Undid: ${entry.label}`);
                    })
                  }
                  title={`Undo ${undoStack.latestUndoLabel ?? ''} (Ctrl/Cmd+Z)`}
                  className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[11px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <Undo2 className="h-3 w-3" />
                  Undo
                </button>
              )}
              {undoStack.canRedo && (
                <button
                  type="button"
                  onClick={() =>
                    void undoStack.performRedo().then((entry) => {
                      if (entry) showToast('info', `Redid: ${entry.label}`);
                    })
                  }
                  title="Redo (Ctrl/Cmd+Shift+Z)"
                  className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[11px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <Redo2 className="h-3 w-3" />
                </button>
              )}
              <span
                className="text-[11px] text-[var(--bh-text-muted)] tabular-nums"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {String(filteredCards.length)}/{String(boardState.cards.length)} cards
              </span>
              <button
                type="button"
                disabled={connectionMode === 'preview'}
                onClick={() => {
                  setNewCardGroupId(null);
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
          <div className="flex items-center gap-2">
            {toastMessage.undoable && undoStack.canUndo && (
              <button
                type="button"
                onClick={() =>
                  void undoStack.performUndo().then((entry) => {
                    if (entry) showToast('info', `Undid: ${entry.label}`);
                  })
                }
                className="inline-flex items-center gap-1 rounded border border-current px-2 py-0.5 text-[10px] font-semibold hover:opacity-85"
              >
                <Undo2 className="h-3 w-3" />
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              aria-label="Dismiss notification"
              className="opacity-75 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {(activeView === 'graph' || activeView === 'board' || activeView === 'studio') && (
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
        {connectionMode === 'preview' ? (
          <section className="m-auto flex flex-col items-center gap-3 text-sm" role="status">
            {loading ? 'Loading workspace…' : (
              <>
                <p>Couldn’t load this workspace. Check the server connection and access settings.</p>
                <button type="button" className="rounded border px-3 py-1.5" onClick={() => void loadWorkspace()}>
                  Retry
                </button>
              </>
            )}
          </section>
        ) : activeView === 'graph' ? (
          <>
            <section aria-label="Project progress" className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-4 overflow-x-auto whitespace-nowrap border-b border-[var(--bh-border-hairline)] px-4 py-2 text-xs">
                <progress aria-label="Project completion" className="w-20 shrink-0 accent-teal-500" value={attention.done} max={attention.total || 1} />
                <span>{attention.done}/{attention.total} done</span>
                {([['Running', attention.running], ['Blocked', attention.blocked]] as const).map(([label, list]) => (
                  <details key={label} onBlur={e => {
                    if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
                  }}>
                    <summary className="cursor-pointer">{label} · {list.length}</summary>
                    <div className="fixed left-4 z-40 mt-2 max-h-64 w-80 max-w-[90vw] overflow-auto rounded-lg border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2 shadow-xl">
                      {!list.length && <p className="p-2">No tasks in this category</p>}
                      {list.map(card => <button key={card.id} type="button" className="block w-full truncate p-2 text-left hover:underline"
                        onClick={e => { e.currentTarget.closest('details')?.removeAttribute('open'); handleSelectCard(card); }}>
                        {card.display_id ?? card.id} · {card.title}
                      </button>)}
                    </div>
                  </details>
                ))}
                {typeof Notification !== 'undefined' && <button type="button" className="ml-auto rounded border border-[var(--bh-border-hairline)] px-2 py-1"
                  aria-pressed={alerts} onClick={() => void toggleAlerts()} title="Notify me about new requests and reviews while this tab is hidden">
                  Desktop alerts {alerts ? 'on' : 'off'}
                </button>}
              </div>
            <GraphView
              key={workspaceKey}
              workspaceKey={workspaceKey}
              allCards={boardState.cards}
              onChangeGroup={async (card, groupId) => {
                try {
                  await executeWithAuthRecovery(token => patchCardWithOcc(
                    { baseUrl: apiBaseUrl, token, projectId: activeProjectId }, card.id,
                    { expected_version: card.version, group_id: groupId }, activeProjectId,
                  ), { authPromptNotice: 'Bearer token required to change groups.' });
                  await loadBoard(activeProjectId, { silent: true });
                } catch (err) {
                  showToast('error', err instanceof Error ? err.message : 'Failed to change group');
                }
              }}
              cards={filteredCards}
              groups={boardState.groups ?? []}
              dependencies={boardState.dependencies ?? []}
              agentNames={agentNames}
              selectedCardId={selectedCardId}
              selectedCardIds={multiSelectedIds}
              onSelectCard={handleSelectCard}
              onToggleMultiSelect={handleToggleMultiSelect}
              onAddDependency={handleAddDependency}
              onRemoveDependency={handleRemoveDependency}
              onReorderGroup={handleReorderGroup}
              onApproveProposal={handleApproveProposal}
              onStartTask={handleStartTask}
              onMarkDone={(card) =>
                handleMoveCard({ card, targetColumn: 'done', targetRank: card.rank })
              }
              onSetYoloMode={handleSetYoloMode}
              onWithdrawOrDelete={handleWithdrawProposal}
              onCreateTaskInGroup={(groupId) => {
                setNewCardGroupId(groupId);
                setCreateCardError(null);
                setShowNewCardModal(true);
              }}
            />
            </section>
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
        ) : activeView === 'board' ? (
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
              selectedCardId={selectedCardId}
              selectedCardIds={multiSelectedIds}
              onSelectCard={handleSelectCard}
              onToggleMultiSelect={handleToggleMultiSelect}
              onClearMultiSelect={handleClearMultiSelect}
              onMoveCard={(params) => void handleMoveCard(params)}
              onReviewCard={(card, decision, note) =>
                handleReviewCard(card, decision, note)
              }
              onApproveProposal={handleApproveProposal}
              onApproveAllProposals={handleApproveAllProposals}
              onStartTask={handleStartTask}
              onBatchApprove={handleBatchApprove}
              onBatchMarkDone={handleBatchMarkDone}
              onBatchDeleteOrWithdraw={handleBatchDeleteOrWithdraw}
              onSetYoloMode={handleSetYoloMode}
              onOpenNewCard={() => {
                setNewCardGroupId(null);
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
            isPreviewMode={false}
            nowMs={nowMs}
            onSelectCardId={handleSelectCardId}
            onReturnToBoard={() => setActiveView('board')}
            onRetireAgent={handleRetireAgent}
            onRetireIdleAgents={handleRetireIdleAgents}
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
              void loadBoard(activeProjectId, { silent: true });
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
              void loadBoard(activeProjectId);
            }}
          />
        )}
      </main>

      {selectedCard && (
        <TaskDrawer
          agentNames={agentNames}
          card={selectedCard}
          allCards={boardState.cards}
          groups={boardState.groups ?? []}
          dependencies={boardState.dependencies ?? []}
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
              targetColumn: targetColumn as OpsBoardColumn,
              targetRank: card.rank,
            })
          }
          onSelectCardId={handleSelectCardId}
          onCardUpdated={handleCardUpdatedFromModal}
          onApproveProposal={handleApproveProposal}
          onWithdrawProposal={handleWithdrawProposal}
          onStartTask={handleStartTask}
          onFinishCard={handleFinishCard}
          onAskHuman={handleAskHuman}
          onSetYoloMode={handleSetYoloMode}
          onAddDependency={handleAddDependency}
          onRemoveDependency={handleRemoveDependency}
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

      {showNewCardModal && connectionMode !== 'preview' && (
        <NewCardModal
          departments={boardState.departments}
          groups={boardState.groups}
          initialGroupId={newCardGroupId}
          submitting={creatingCard}
          errorMessage={createCardError}
          onClose={() => setShowNewCardModal(false)}
          onSubmit={handleCreateCard}
        />
      )}

      {showShortcutsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowShortcutsModal(false);
          }}
        >
          <div
            className="w-full max-w-md rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-4 text-xs shadow-2xl"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="mb-3 flex items-center justify-between border-b border-[var(--bh-border-hairline)] pb-2">
              <span className="font-semibold text-[var(--bh-text-primary)]">
                Keyboard Shortcuts
              </span>
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px] text-[var(--bh-text-secondary)]">
              <div><kbd className="rounded border px-1">G</kbd> / <kbd className="rounded border px-1">1</kbd> Graph view</div>
              <div><kbd className="rounded border px-1">B</kbd> / <kbd className="rounded border px-1">2</kbd> Kanban view</div>
              <div><kbd className="rounded border px-1">L</kbd> Flip Graph orientation</div>
              <div><kbd className="rounded border px-1">M</kbd> Manual / Auto layout</div>
              <div><kbd className="rounded border px-1">[</kbd> / <kbd className="rounded border px-1">]</kbd> Depth spacing</div>
              <div><kbd className="rounded border px-1">H</kbd> / <kbd className="rounded border px-1">F</kbd> Toggle Done / Fit</div>
              <div><kbd className="rounded border px-1">A</kbd> / <kbd className="rounded border px-1">S</kbd> Approve / Start</div>
              <div><kbd className="rounded border px-1">D</kbd> / <kbd className="rounded border px-1">P</kbd> Mark Done / Pause</div>
              <div><kbd className="rounded border px-1">N</kbd> / <kbd className="rounded border px-1">/</kbd> New card / Filter</div>
              <div><kbd className="rounded border px-1">Shift+←</kbd> / <kbd className="rounded border px-1">Shift+→</kbd> Switch board</div>
              <div><kbd className="rounded border px-1">Ctrl/Cmd+Z</kbd> Undo</div>
            </div>
          </div>
        </div>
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

      {showQrModal && (
        <QrModal
          apiBaseUrl={apiBaseUrl}
          executeWithAuthRecovery={executeWithAuthRecovery}
          onClose={() => setShowQrModal(false)}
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

function BatesLogo() {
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
