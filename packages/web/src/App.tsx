import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { EventRecord } from '@bureauhaus/core';
import {
  KeyRound,
  Layers,
  Moon,
  Plus,
  Radio,
  RefreshCw,
  Search,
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
  type OpsBoardColumn,
  type OpsBoardState,
  applySseEventToSnapshot,
  buildOccMovePayload,
  createCardOnServer,
  createDemoBoardData,
  fetchCardReceipts,
  fetchOpsBoardState,
  filterCards,
  getDepartmentHue,
  patchCardWithOcc,
  subscribeToBoardEvents,
} from './api/client.js';
import { ActivityLog } from './components/ActivityLog.js';
import { CardModal, NewCardModal } from './components/CardModal.js';
import { OpsBoard } from './components/OpsBoard.js';

type ActiveView = 'board' | 'studio';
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
  const [authToken, setAuthToken] = useState<string>(() => readStorage(STORAGE_TOKEN, ''));
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() => readStorage(STORAGE_BASE_URL, ''));

  const [boardState, setBoardState] = useState<OpsBoardState>(() => createDemoBoardData());
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>('preview');
  const [loading, setLoading] = useState<boolean>(true);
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
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{
    kind: 'error' | 'info';
    text: string;
  } | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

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

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const live = await fetchOpsBoardState({ baseUrl: apiBaseUrl, token: authToken });
      setBoardState((prev) => ({
        ...live,
        events: prev.events.length > 0 && connectionMode === 'live' ? prev.events : live.events,
      }));
      setConnectionMode('live');
    } catch {
      setConnectionMode('preview');
      setBoardState((prev) => (prev.cards.length > 0 ? prev : createDemoBoardData()));
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, authToken, connectionMode]);

  useEffect(() => {
    void loadBoard();
    // Initial load and whenever API base URL changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  useEffect(() => {
    if (connectionMode === 'preview') {
      return;
    }
    const unsubscribe = subscribeToBoardEvents({
      baseUrl: apiBaseUrl,
      sinceSeq: Math.max(0, boardState.snapshot.latest_event_seq - 25),
      onEvent: (event) => {
        setBoardState((prev) => applySseEventToSnapshot(prev, event));
      },
      onStatusChange: (status) => {
        setConnectionMode(status === 'open' ? 'live' : 'reconnecting');
      },
    });
    return unsubscribe;
  }, [apiBaseUrl, connectionMode === 'preview']);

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

  const refreshReceiptsForCard = useCallback(
    async (cardId: string) => {
      if (connectionMode === 'preview') {
        return;
      }
      setReceiptsLoading(true);
      try {
        const list = await fetchCardReceipts(
          { baseUrl: apiBaseUrl, token: authToken },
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
    [apiBaseUrl, authToken, connectionMode],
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
          { baseUrl: apiBaseUrl, token: authToken },
          card.id,
          payload,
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
          void loadBoard();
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
    [apiBaseUrl, authToken, boardState.snapshot.latest_event_seq, connectionMode, loadBoard, showToast],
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
          { baseUrl: apiBaseUrl, token: authToken },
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
    [apiBaseUrl, authToken, boardState.cards.length, boardState.snapshot.latest_event_seq, connectionMode, showToast],
  );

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
            </nav>
          </div>

          <div
            className="flex flex-wrap items-center gap-2 text-[11px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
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
                  onClick={() => void loadBoard()}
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
        ) : (
          <StudioPlaceholder
            departments={departmentList}
            activeAgentsCount={boardState.snapshot.active_agents.length}
            rgbFringe={rgbFringe}
            onReturnToBoard={() => setActiveView('board')}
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
            void loadBoard();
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

function StudioPlaceholder({
  departments,
  activeAgentsCount,
  rgbFringe,
  onReturnToBoard,
}: {
  departments: ReadonlyArray<string>;
  activeAgentsCount: number;
  rgbFringe: boolean;
  onReturnToBoard: () => void;
}) {
  return (
    <section
      aria-label="Pixel Studio Placeholder"
      className="flex flex-1 items-center justify-center p-6"
    >
      <div className="w-full max-w-xl rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--bh-dept-art)]" />
            <h1
              className="text-base font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Pixel Studio · Coming Soon
            </h1>
          </div>
          <span
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--bh-text-secondary)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            Wave 2 · t_008 / t_016
          </span>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-[var(--bh-text-secondary)]">
          Live hi-bit isometric bureau floor, deterministic seeded agent avatars,
          and Bayer 4x4 <code className="text-[var(--bh-text-primary)]">&lt;DitherTransition&gt;</code>{' '}
          dock here once Pixel Studio ships.
        </p>

        <div
          className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          {departments.map((dept) => {
            const hue = getDepartmentHue(dept);
            return (
              <div
                key={dept}
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2.5"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: hue }}
                  />
                  <span className="uppercase text-[var(--bh-text-primary)]">{dept}</span>
                </div>
                <div className="mt-1 text-[10px] text-[var(--bh-text-muted)]">
                  Zone ready
                </div>
              </div>
            );
          })}
        </div>

        <div
          className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border-hairline)] pt-4 text-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <span className="text-[var(--bh-text-muted)] tabular-nums">
            {String(activeAgentsCount)} active agents · RGB Fringe:{' '}
            {rgbFringe ? 'ON' : 'OFF'}
          </span>

          <button
            type="button"
            onClick={onReturnToBoard}
            className="rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3 py-1.5 text-xs text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.26)]"
          >
            Back to Ops Board (1)
          </button>
        </div>
      </div>
    </section>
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
