import { useMemo, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { AgentIdentity, EventRecord, YoloMode } from '@bates/core';
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  Bot,
  CheckCheck,
  CheckCircle2,
  CheckSquare,
  Clock,
  FileCode2,
  Flame,
  GitCommit,
  GripVertical,
  Lock,
  OctagonAlert,
  Plus,
  ShieldCheck,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  type BoardCardView,
  OPS_BOARD_COLUMNS,
  type AgentProgress,
  PROGRESS_PULSE_MS,
  latestAgentProgress,
  type OpsBoardColumn,
  computeLeaseCountdown,
  computeNextRankForColumn,
  extractCardReviewDecision,
  formatCompactAge,
  formatReceiptBadge,
  getVerificationTierMeta,
  getDepartmentHue,
  groupCardsByColumn,
  isCardReadyAndUnclaimed,
  progressFreshness,
} from '../api/client.js';
import { resolveDisplayName, resolveRoleLabel } from '../studio/identity.js';
import { DitherTransition, useCelebrationKeys } from './DitherTransition.js';
import type { CelebrationTarget } from './dither-engine.js';
import {
  WorkMetricsBadge,
  type WorkMetricsCardInput,
} from './WorkMetricsBadge.js';

export interface OpsBoardProps {
  cards: ReadonlyArray<BoardCardView & WorkMetricsCardInput>;
  agents: ReadonlyArray<AgentIdentity>;
  agentNames?: ReadonlyMap<string, string>;
  events?: readonly EventRecord[];
  nowMs: number;
  movingCardId: string | null;
  reviewingCardId?: string | null | undefined;
  rgbFringe?: boolean | undefined;
  workMetricsByCardId?: Readonly<Record<string, WorkMetricsCardInput>> | undefined;
  selectedCardId?: string | null | undefined;
  selectedCardIds?: ReadonlySet<string> | undefined;
  onSelectCard: (card: BoardCardView) => void;
  onToggleMultiSelect?:
    | ((card: BoardCardView, additive: boolean, range: boolean) => void)
    | undefined;
  onClearMultiSelect?: (() => void) | undefined;
  onMoveCard: (params: {
    card: BoardCardView;
    targetColumn: OpsBoardColumn;
    targetRank: string;
  }) => void;
  onReviewCard?:
    | ((
        card: BoardCardView,
        decision: 'approve' | 'deny',
        note?: string,
      ) => Promise<void> | void)
    | undefined;
  onApproveProposal?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onApproveAllProposals?: (() => Promise<void> | void) | undefined;
  onStartTask?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onBatchApprove?: ((cards: ReadonlyArray<BoardCardView>) => Promise<void> | void) | undefined;
  onBatchMarkDone?: ((cards: ReadonlyArray<BoardCardView>) => Promise<void> | void) | undefined;
  onBatchDeleteOrWithdraw?:
    | ((cards: ReadonlyArray<BoardCardView>) => Promise<void> | void)
    | undefined;
  onSetYoloMode?: ((card: BoardCardView, mode: YoloMode) => Promise<void> | void) | undefined;
  onOpenNewCard: () => void;
}

type KanbanColumnKey = (typeof OPS_BOARD_COLUMNS)[number];

const COLUMN_META: Record<
  KanbanColumnKey,
  { title: string; subtitle: string; accent: string }
> = {
  backlog: {
    title: 'Proposed',
    subtitle: 'Awaiting human approval',
    accent: '#8d97a8',
  },
  ready: {
    title: 'To do',
    subtitle: 'Approved & ready',
    accent: '#2bb3a3',
  },
  in_progress: {
    title: 'Doing',
    subtitle: 'Active work',
    accent: '#6fa8dc',
  },
  review: {
    title: 'Review',
    subtitle: 'Receipt audit',
    accent: '#e0a63e',
  },
  done: {
    title: 'Done',
    subtitle: 'Accepted & completed',
    accent: '#9aa3b2',
  },
};

export function shouldCelebrateCardDone(
  prevColumn: string | undefined,
  nextColumn: string,
): boolean {
  return (
    prevColumn !== undefined &&
    prevColumn !== 'done' &&
    nextColumn === 'done'
  );
}

export function OpsBoard({
  cards,
  agents,
  agentNames,
  events = [],
  nowMs,
  movingCardId,
  reviewingCardId = null,
  rgbFringe = true,
  workMetricsByCardId,
  selectedCardId = null,
  selectedCardIds,
  onSelectCard,
  onToggleMultiSelect,
  onClearMultiSelect,
  onMoveCard,
  onReviewCard,
  onApproveProposal,
  onApproveAllProposals,
  onStartTask,
  onBatchApprove,
  onBatchMarkDone,
  onBatchDeleteOrWithdraw,
  onSetYoloMode,
  onOpenNewCard,
}: OpsBoardProps) {
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<OpsBoardColumn | null>(null);
  const [dropTargetCardId, setDropTargetCardId] = useState<string | null>(null);
  const [blockedOnly, setBlockedOnly] = useState<boolean>(false);
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [touchSelectMode, setTouchSelectMode] = useState<boolean>(false);
  const [mobileActiveCol, setMobileActiveCol] = useState<KanbanColumnKey>('ready');
  const [cardContextMenu, setCardContextMenu] = useState<{
    x: number;
    y: number;
    card: BoardCardView;
  } | null>(null);

  const visibleCards = useMemo(() => {
    if (!blockedOnly) return cards;
    return cards.filter(
      (c) => c.column === 'blocked' || c.derived_blocked === true || c.blocked_by.length > 0,
    );
  }, [blockedOnly, cards]);

  const archivedCards = useMemo(
    () => cards.filter((c) => c.column === 'archived'),
    [cards],
  );

  const celebrationTargets = useMemo<CelebrationTarget[]>(
    () =>
      visibleCards.map((card) => ({
        id: card.id,
        state: card.column,
        celebrationKey: `${card.id}:done:${String(card.version)}`,
      })),
    [visibleCards],
  );
  const { isCelebrating, resolveCelebration } = useCelebrationKeys(
    celebrationTargets,
    shouldCelebrateCardDone,
  );

  const grouped = useMemo(() => groupCardsByColumn(visibleCards), [visibleCards]);
  const agentById = useMemo(
    () => new Map<string, AgentIdentity>(agents.map((a) => [a.id, a])),
    [agents],
  );
  const progress = useMemo(() => latestAgentProgress(visibleCards, events), [visibleCards, events]);
  const assignments = [...grouped.in_progress, ...grouped.review, ...grouped.blocked]
    .filter(
      (card) =>
        card.active_lease_agent_id &&
        (!card.lease || Date.parse(card.lease.lease_expires_at) > nowMs),
    );
  const nameOf = (id: string) =>
    agentNames?.get(id) ??
    resolveDisplayName(id, agentById.get(id)?.display_name ?? id);
  const roleOf = (id: string) => resolveRoleLabel(id, agentById.get(id)?.role);
  const cardById = useMemo(
    () => new Map<string, BoardCardView>(cards.map((c) => [c.id, c])),
    [cards],
  );

  const multiSelectedCards = useMemo(() => {
    if (!selectedCardIds || selectedCardIds.size === 0) return [];
    return cards.filter((c) => selectedCardIds.has(c.id));
  }, [cards, selectedCardIds]);

  const proposedCount = grouped.backlog.length;
  const blockedCount = useMemo(
    () =>
      cards.filter(
        (c) => c.column === 'blocked' || c.derived_blocked === true || c.blocked_by.length > 0,
      ).length,
    [cards],
  );

  const handleCardDragStart = (e: DragEvent<HTMLElement>, card: BoardCardView) => {
    setDraggedCardId(card.id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.id);
  };

  const handleDragEnd = () => {
    setDraggedCardId(null);
    setDropColumn(null);
    setDropTargetCardId(null);
  };

  const resolveDraggedCard = (e: DragEvent<HTMLElement>): BoardCardView | undefined => {
    const id = draggedCardId || e.dataTransfer.getData('text/plain');
    return id ? cardById.get(id) : undefined;
  };

  const handleColumnDrop = (e: DragEvent<HTMLElement>, targetColumn: OpsBoardColumn) => {
    e.preventDefault();
    const dragged = resolveDraggedCard(e);
    handleDragEnd();
    if (!dragged) {
      return;
    }
    const targetList = grouped[targetColumn];
    const targetRank = computeNextRankForColumn(targetList, targetList.length, dragged.id);
    if (dragged.column === targetColumn && dragged.rank === targetRank) {
      return;
    }
    onMoveCard({
      card: dragged,
      targetColumn,
      targetRank,
    });
  };

  const handleCardDrop = (
    e: DragEvent<HTMLElement>,
    targetColumn: OpsBoardColumn,
    targetIndex: number,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const dragged = resolveDraggedCard(e);
    handleDragEnd();
    if (!dragged) {
      return;
    }
    const targetList = grouped[targetColumn];
    const targetRank = computeNextRankForColumn(targetList, targetIndex, dragged.id);
    if (dragged.column === targetColumn && dragged.rank === targetRank) {
      return;
    }
    onMoveCard({
      card: dragged,
      targetColumn,
      targetRank,
    });
  };

  const getColumnCards = (col: KanbanColumnKey): BoardCardView[] => {
    if (col === 'ready') {
      return [...grouped.ready, ...grouped.blocked];
    }
    return grouped[col];
  };

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onClick={() => setCardContextMenu(null)}
    >
      {/* Assignments + Board controls bar */}
      <nav
        aria-label="Current assignments"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] px-4 py-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
          <span className="shrink-0 text-[11px] font-semibold text-[var(--bh-text-secondary)]">
            Assignments · {assignments.length}
          </span>
          {assignments.length === 0 && (
            <span className="text-xs text-[var(--bh-text-muted)]">No active claims</span>
          )}
          {assignments.map((card) => {
            const id = card.active_lease_agent_id;
            if (!id) return null;
            const update = progress.get(card.id);
            const agentLabel = nameOf(id);
            const roleLabel = roleOf(id);
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onSelectCard(card)}
                title={`${agentLabel} · ${roleLabel} · ${card.title}${update ? ` — ${update.summary}` : ''}`}
                className="flex max-w-72 shrink-0 items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs hover:border-[var(--bh-dept-core)]"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: getDepartmentHue(card.department) }}
                />
                <span className="min-w-0 text-left">
                  <span className="block truncate font-medium">
                    {agentLabel} · {card.display_id ?? card.id}
                  </span>
                  <span className="block truncate text-[11px] text-[var(--bh-text-secondary)]">
                    {card.title}
                  </span>
                </span>
                {update?.percent != null && (
                  <span className="text-[var(--bh-dept-core)]">{update.percent}%</span>
                )}
              </button>
            );
          })}
        </div>

        <div
          className="flex shrink-0 items-center gap-1.5 text-[11px]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <button
            type="button"
            onClick={() => setBlockedOnly((v) => !v)}
            aria-pressed={blockedOnly}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 transition-colors ${
              blockedOnly
                ? 'border-[var(--bh-state-blocked)] bg-[rgba(224,122,99,0.16)] text-[var(--bh-state-blocked)]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
            }`}
          >
            <Lock className="h-3 w-3" />
            Blocked ({String(blockedCount)})
          </button>

          {onToggleMultiSelect && (
            <button
              type="button"
              onClick={() => setTouchSelectMode((v) => !v)}
              aria-pressed={touchSelectMode}
              title="Toggle multi-select mode"
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 transition-colors ${
                touchSelectMode
                  ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] text-[var(--bh-dept-core)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
              }`}
            >
              <CheckSquare className="h-3 w-3" />
              Select
            </button>
          )}

          {archivedCards.length > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              aria-pressed={showArchived}
              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <Archive className="h-3 w-3" />
              Archived ({String(archivedCards.length)})
            </button>
          )}
        </div>
      </nav>

      {/* Mobile column tab bar (#col-tabs) */}
      <div
        id="col-tabs"
        role="tablist"
        aria-label="Kanban state columns"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 md:hidden"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        {OPS_BOARD_COLUMNS.map((col) => {
          const meta = COLUMN_META[col];
          const count = getColumnCards(col).length;
          const active = mobileActiveCol === col;
          return (
            <button
              key={col}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMobileActiveCol(col)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropColumn(col);
              }}
              onDrop={(e) => handleColumnDrop(e, col)}
              className={`bh-touch-target inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition-colors ${
                active
                  ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] text-[var(--bh-text-primary)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-muted)]'
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: meta.accent }}
              />
              {meta.title}
              <span className="tabular-nums text-[10px]">{String(count)}</span>
            </button>
          );
        })}
      </div>

      {/* 5-Column Kanban Grid */}
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden p-3">
        <div className="grid h-full min-w-0 grid-cols-1 gap-3 md:min-w-[1180px] md:grid-cols-5">
          {OPS_BOARD_COLUMNS.map((col) => {
            const meta = COLUMN_META[col];
            const columnCards = getColumnCards(col);
            const isDropActive = dropColumn === col;
            const unblockedReadyCount =
              col === 'ready'
                ? columnCards.filter((c) => isCardReadyAndUnclaimed(c)).length
                : columnCards.length;

            return (
              <section
                key={col}
                aria-label={`${meta.title} column`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropColumn !== col) {
                    setDropColumn(col);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropColumn((prev) => (prev === col ? null : prev));
                    setDropTargetCardId(null);
                  }
                }}
                onDrop={(e) => handleColumnDrop(e, col)}
                className={`${
                  mobileActiveCol === col ? 'flex' : 'hidden md:flex'
                } h-full min-h-0 min-w-[220px] flex-col rounded-md border transition-colors ${
                  isDropActive
                    ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.05)]'
                    : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]'
                }`}
              >
                <header className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: meta.accent }}
                      />
                      <h2
                        className="truncate text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-display)' }}
                      >
                        {meta.title}
                      </h2>
                      <span
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] tabular-nums"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {col === 'ready' && unblockedReadyCount !== columnCards.length
                          ? `${String(unblockedReadyCount)}/${String(columnCards.length)}`
                          : String(columnCards.length)}
                      </span>
                    </div>
                    <p
                      className="mt-0.5 truncate text-[10px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {meta.subtitle}
                    </p>
                  </div>

                  {col === 'backlog' && (
                    <div className="flex max-w-full flex-wrap items-center gap-1">
                      {proposedCount > 0 && onApproveAllProposals && (
                        <button
                          type="button"
                          onClick={() => void onApproveAllProposals()}
                          data-testid="approve-all-proposals-btn"
                          title="Approve all pending proposals into To do"
                          className="inline-flex items-center gap-1 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-2 py-1 text-[10px] font-semibold text-[var(--bh-dept-core)] transition-colors hover:bg-[rgba(43,179,163,0.28)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          <CheckCheck className="h-3 w-3" />
                          Approve all proposals
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onOpenNewCard}
                        title="Create new card"
                        className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--bh-text-primary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-dept-core)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <Plus className="h-3 w-3" />
                        New
                      </button>
                    </div>
                  )}
                </header>

                <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
                  {columnCards.length === 0 ? (
                    <div
                      className="flex h-24 items-center justify-center rounded border border-dashed border-[var(--bh-border-hairline)] px-3 text-center text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      Drop card here
                    </div>
                  ) : (
                    columnCards.map((card, index) => {
                      const doneKey = `${card.id}:done:${String(card.version)}`;
                      const animateDoneOnMount = col === 'done' && isCelebrating(doneKey);

                      return (
                        <OpsCardSurface
                          key={card.id}
                          card={card}
                          column={card.column === 'blocked' ? 'blocked' : col}
                          agentName={
                            card.active_lease_agent_id ? nameOf(card.active_lease_agent_id) : null
                          }
                          agentRoleLabel={
                            card.active_lease_agent_id ? roleOf(card.active_lease_agent_id) : null
                          }
                          progress={progress.get(card.id)}
                          nowMs={nowMs}
                          rgbFringe={rgbFringe}
                          animateDoneOnMount={animateDoneOnMount}
                          onDoneDitherResolve={() => resolveCelebration(doneKey)}
                          workMetrics={workMetricsByCardId?.[card.id]}
                          isSelected={selectedCardId === card.id}
                          isMultiSelected={selectedCardIds?.has(card.id) ?? false}
                          isDragging={draggedCardId === card.id}
                          isMoving={movingCardId === card.id}
                          isReviewing={reviewingCardId === card.id}
                          isDropBefore={dropTargetCardId === card.id && draggedCardId !== card.id}
                          onSelect={(e) => {
                            if (
                              onToggleMultiSelect &&
                              (touchSelectMode || e.metaKey || e.ctrlKey || e.shiftKey)
                            ) {
                              onToggleMultiSelect(
                                card,
                                touchSelectMode || e.metaKey || e.ctrlKey,
                                e.shiftKey,
                              );
                            } else {
                              onSelectCard(card);
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setCardContextMenu({ x: e.clientX, y: e.clientY, card });
                          }}
                          onReviewCard={onReviewCard}
                          onApproveProposal={onApproveProposal}
                          onDragStart={(e) => handleCardDragStart(e, card)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (dropTargetCardId !== card.id) {
                              setDropTargetCardId(card.id);
                            }
                          }}
                          onDragEnd={handleDragEnd}
                          onDrop={(e) =>
                            handleCardDrop(e, col, Math.min(index, grouped[col].length))
                          }
                        />
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {/* Archived Drawer Strip */}
      {showArchived && archivedCards.length > 0 && (
        <div className="shrink-0 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--bh-text-secondary)]">
            <span>Archived ({String(archivedCards.length)})</span>
            <button
              type="button"
              onClick={() => setShowArchived(false)}
              className="text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
            >
              Close
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {archivedCards.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => onSelectCard(card)}
                className="shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-left text-xs text-[var(--bh-text-secondary)] hover:border-[var(--bh-dept-core)]"
              >
                <span className="font-mono text-[10px]">{card.display_id ?? card.id}</span> ·{' '}
                {card.title}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Multi-select batch action bar (.multi-bar) */}
      {multiSelectedCards.length > 0 && (
        <div
          data-testid="multi-select-bar"
          className="multi-bar fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-md border border-[var(--bh-dept-core)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs shadow-2xl"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <span className="font-semibold text-[var(--bh-text-primary)]">
            {String(multiSelectedCards.length)} selected
          </span>
          {onBatchApprove && multiSelectedCards.some((c) => c.column === 'backlog') && (
            <button
              type="button"
              onClick={() => void onBatchApprove(multiSelectedCards)}
              className="rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-2.5 py-1 text-[11px] text-[var(--bh-dept-core)] hover:bg-[rgba(43,179,163,0.28)]"
            >
              Approve {String(multiSelectedCards.filter((c) => c.column === 'backlog').length)}
            </button>
          )}
          {onBatchMarkDone && multiSelectedCards.some((c) => c.column !== 'done') && (
            <button
              type="button"
              onClick={() => void onBatchMarkDone(multiSelectedCards)}
              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--bh-text-primary)] hover:border-[var(--bh-dept-core)]"
            >
              Mark {String(multiSelectedCards.length)} done
            </button>
          )}
          {onBatchDeleteOrWithdraw && (
            <button
              type="button"
              onClick={() => void onBatchDeleteOrWithdraw(multiSelectedCards)}
              className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.12)] px-2.5 py-1 text-[11px] text-[#e07a63] hover:bg-[rgba(224,122,99,0.22)]"
            >
              Delete / Withdraw
            </button>
          )}
          {onClearMultiSelect && (
            <button
              type="button"
              onClick={onClearMultiSelect}
              aria-label="Clear selection"
              className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Card right-click context menu */}
      {cardContextMenu && (
        <div
          role="menu"
          style={{
            left: cardContextMenu.x,
            top: cardContextMenu.y,
            fontFamily: 'var(--bh-font-mono)',
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 min-w-[180px] rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] py-1 text-xs shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSelectCard(cardContextMenu.card);
              setCardContextMenu(null);
            }}
            className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
          >
            Open Task Drawer
          </button>
          {cardContextMenu.card.column === 'backlog' && onApproveProposal && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void onApproveProposal(cardContextMenu.card);
                setCardContextMenu(null);
              }}
              className="block w-full px-3 py-1.5 text-left text-[var(--bh-dept-core)] hover:bg-[var(--bh-bg-elevated)]"
            >
              Approve Proposal (A)
            </button>
          )}
          {cardContextMenu.card.column === 'ready' && onStartTask && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void onStartTask(cardContextMenu.card);
                setCardContextMenu(null);
              }}
              className="block w-full px-3 py-1.5 text-left text-[var(--bh-dept-release)] hover:bg-[var(--bh-bg-elevated)]"
            >
              Start Task (S)
            </button>
          )}
          {cardContextMenu.card.column !== 'done' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onMoveCard({
                  card: cardContextMenu.card,
                  targetColumn: 'done',
                  targetRank: cardContextMenu.card.rank,
                });
                setCardContextMenu(null);
              }}
              className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
            >
              Mark Done (D)
            </button>
          )}
          {onSetYoloMode && cardContextMenu.card.column !== 'done' && (
            <>
              <div className="my-1 border-t border-[var(--bh-border-hairline)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void onSetYoloMode(
                    cardContextMenu.card,
                    cardContextMenu.card.yolo_mode === 'yolo' ? 'off' : 'yolo',
                  );
                  setCardContextMenu(null);
                }}
                className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-yolo)] hover:bg-[var(--bh-bg-elevated)]"
              >
                {cardContextMenu.card.yolo_mode === 'yolo'
                  ? 'Clear YOLO'
                  : 'YOLO up to here'}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void onSetYoloMode(
                    cardContextMenu.card,
                    cardContextMenu.card.yolo_mode === 'yolo_before' ? 'off' : 'yolo_before',
                  );
                  setCardContextMenu(null);
                }}
                className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-yolo)] hover:bg-[var(--bh-bg-elevated)]"
              >
                {cardContextMenu.card.yolo_mode === 'yolo_before'
                  ? 'Clear Stop Before'
                  : 'Stop before (yolo_before)'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function OpsCardSurface({
  card,
  column,
  agentName,
  agentRoleLabel,
  progress,
  nowMs,
  rgbFringe,
  animateDoneOnMount,
  onDoneDitherResolve,
  workMetrics,
  isSelected,
  isMultiSelected,
  isDragging,
  isMoving,
  isReviewing,
  isDropBefore,
  onSelect,
  onContextMenu,
  onReviewCard,
  onApproveProposal,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}: {
  card: BoardCardView & WorkMetricsCardInput;
  column: OpsBoardColumn;
  agentName: string | null;
  agentRoleLabel: string | null;
  progress: AgentProgress | undefined;
  nowMs: number;
  rgbFringe: boolean;
  animateDoneOnMount: boolean;
  onDoneDitherResolve: () => void;
  workMetrics?: WorkMetricsCardInput | undefined;
  isSelected: boolean;
  isMultiSelected: boolean;
  isDragging: boolean;
  isMoving: boolean;
  isReviewing: boolean;
  isDropBefore: boolean;
  onSelect: (e: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (e: ReactMouseEvent<HTMLElement>) => void;
  onReviewCard?:
    | ((
        card: BoardCardView,
        decision: 'approve' | 'deny',
        note?: string,
      ) => Promise<void> | void)
    | undefined;
  onApproveProposal?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
}) {
  const [showDenyForm, setShowDenyForm] = useState(false);
  const [denyNote, setDenyNote] = useState('');

  const deptHue = getDepartmentHue(card.department);
  const readyUnclaimed = isCardReadyAndUnclaimed(card);
  const isDerivedBlocked =
    column === 'blocked' ||
    (column === 'ready' && (card.derived_blocked === true || card.blocked_by.length > 0));
  const countdown = card.lease
    ? computeLeaseCountdown(card.lease.lease_expires_at, nowMs)
    : null;
  const receiptBadge = card.latest_receipt
    ? formatReceiptBadge(card.latest_receipt)
    : null;
  const deadLettered =
    card.max_reclaims > 0 && card.reclaim_count >= card.max_reclaims;
  const reviewDecision =
    column === 'review' ? extractCardReviewDecision(card) : null;
  const isReviewApproved =
    column === 'review' &&
    (card.review_verdict === 'approved' ||
      reviewDecision?.verdict === 'approved');
  const metricsCard: WorkMetricsCardInput = workMetrics
    ? { ...card, ...workMetrics }
    : card;

  const stateCueClasses = [
    column === 'backlog' ? 'bh-card-proposed' : '',
    isDerivedBlocked ? 'bh-card-blocked' : '',
    column === 'in_progress' && !card.waiting_for_human ? 'bh-card-doing' : '',
    card.waiting_for_human ? 'bh-card-asking' : '',
    column === 'review' ? 'bh-card-review' : '',
    column === 'done' ? 'bh-card-done' : '',
    card.yolo_mode === 'yolo' ? 'bh-card-yolo' : '',
    card.yolo_mode === 'yolo_before' ? 'bh-card-yolo-stop' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      draggable={!isMoving && !showDenyForm}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(e as unknown as ReactMouseEvent<HTMLElement>);
        }
      }}
      tabIndex={0}
      role="button"
      aria-label={`${card.display_id ?? card.id}: ${card.title}`}
      className={`group relative cursor-pointer rounded border bg-[var(--bh-bg-elevated)] text-left transition-all outline-none focus-visible:ring-1 focus-visible:ring-[var(--bh-dept-core)] ${stateCueClasses} ${
        isSelected || isMultiSelected
          ? 'ring-2 ring-[var(--bh-dept-core)] border-[var(--bh-dept-core)]'
          : isDropBefore
            ? 'border-t-2 border-[var(--bh-dept-core)]'
            : 'border-[var(--bh-border-hairline)] hover:border-[var(--bh-text-muted)]'
      } ${isDragging || isMoving ? 'opacity-50' : 'opacity-100'}`}
    >
      <DitherTransition
        trigger={card.column === 'done' ? 'card_done' : null}
        activeKey={
          card.column === 'done'
            ? `${card.id}:done:${String(card.version)}`
            : card.id
        }
        animateOnMount={animateDoneOnMount}
        onResolve={onDoneDitherResolve}
        department={card.department ?? undefined}
        fringe={rgbFringe}
        className="rounded p-3"
      >
        <div
          className="absolute inset-y-2 left-0 w-0.5 rounded-r"
          style={{ backgroundColor: deptHue }}
        />

        <div
          className="flex items-center justify-between gap-2 text-[10px]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <GripVertical className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)] opacity-60 group-hover:opacity-100" />
            <span title={card.display_id ?? card.id} className="truncate font-medium text-[var(--bh-text-secondary)]">
              {card.display_id ?? card.id}
            </span>
            <span className="text-[var(--bh-text-muted)] tabular-nums">
              v{String(card.version)}
            </span>
            {card.department && (
              <span
                className="truncate rounded px-1.5 py-0.5 text-[9px] font-medium uppercase"
                style={{
                  backgroundColor: `${deptHue}1c`,
                  color: deptHue,
                }}
              >
                {card.department}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {card.yolo_mode === 'yolo' && (
              <span className="inline-flex items-center gap-0.5 rounded border border-[rgba(245,185,66,0.5)] bg-[rgba(245,185,66,0.16)] px-1 py-0.5 text-[9px] font-semibold text-[var(--bh-state-yolo)]">
                <Flame className="h-2.5 w-2.5" />
                YOLO
              </span>
            )}
            {card.yolo_mode === 'yolo_before' && (
              <span className="inline-flex items-center gap-0.5 rounded border border-[rgba(245,185,66,0.5)] bg-[rgba(245,185,66,0.16)] px-1 py-0.5 text-[9px] font-semibold text-[var(--bh-state-yolo)]">
                <OctagonAlert className="h-2.5 w-2.5" />
                STOP
              </span>
            )}
            <span
              className="rounded border px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                borderColor:
                  card.priority === 'P0'
                    ? 'rgba(224, 122, 99, 0.45)'
                    : card.priority === 'P1'
                      ? 'rgba(224, 166, 62, 0.4)'
                      : 'var(--bh-border-hairline)',
                color:
                  card.priority === 'P0'
                    ? '#e07a63'
                    : card.priority === 'P1'
                      ? '#e0a63e'
                      : 'var(--bh-text-muted)',
                backgroundColor: 'var(--bh-bg-canvas)',
              }}
            >
              {card.priority}
            </span>
          </div>
        </div>

        {card.waiting_for_human && (
          <div className="mt-2 inline-flex items-center gap-1 rounded border border-[var(--bh-state-ask)] bg-[rgba(240,98,93,0.15)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--bh-state-ask)]">
            <AlertOctagon className="h-3 w-3" />
            Waiting for you
          </div>
        )}

        {(column === 'review' || column === 'blocked' || card.requires_approval) && (
          <div
            className="mt-2 flex items-center gap-1 text-[11px] font-semibold"
            style={{
              color:
                column === 'blocked'
                  ? 'var(--bh-state-blocked)'
                  : COLUMN_META.review.accent,
            }}
          >
            {column === 'blocked' ? <Lock size={12} /> : <ShieldCheck size={12} />}
            {column === 'blocked'
              ? 'Blocked'
              : column === 'review'
                ? 'In review'
                : column === 'done'
                  ? 'Human approval recorded'
                  : 'Human approval required'}
          </div>
        )}

        <h3 className="mt-2 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--bh-text-primary)]">
          {card.title}
        </h3>

        {column === 'backlog' && (
          <div
            className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 text-[10px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <span
              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5"
              style={{
                borderColor: 'var(--bh-border-hairline)',
                backgroundColor: 'var(--bh-bg-canvas)',
                color: 'var(--bh-text-muted)',
              }}
            >
              {card.blocked_by.length > 0
                ? `PROPOSED · ${String(card.blocked_by.length)} DEP${card.blocked_by.length === 1 ? '' : 'S'}`
                : 'PROPOSED'}
            </span>
            {onApproveProposal && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void onApproveProposal(card);
                }}
                className="rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.12)] px-2 py-0.5 text-[10px] font-medium text-[#2bb3a3] hover:bg-[rgba(43,179,163,0.24)]"
              >
                Approve
              </button>
            )}
          </div>
        )}

        {column === 'ready' && (
          <div
            className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <span
              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5"
              style={{
                borderColor: readyUnclaimed
                  ? 'rgba(43, 179, 163, 0.35)'
                  : 'rgba(224, 122, 99, 0.45)',
                backgroundColor: readyUnclaimed
                  ? 'rgba(43, 179, 163, 0.1)'
                  : 'rgba(224, 122, 99, 0.12)',
                color: readyUnclaimed ? '#2bb3a3' : '#e07a63',
              }}
            >
              {readyUnclaimed
                ? 'UNBLOCKED · UNCLAIMED'
                : `BLOCKED · ${String(card.blocked_by.length)} DEP${card.blocked_by.length === 1 ? '' : 'S'}`}
            </span>
            {card.target_release && (
              <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-muted)]">
                {card.target_release}
              </span>
            )}
          </div>
        )}

        {(column === 'in_progress' ||
          ((column === 'review' || column === 'blocked') && (agentName || card.started_by))) && (
          <div
            className="mt-2.5 space-y-1.5 text-[10px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex min-w-0 items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-primary)]"
                title={
                  card.active_lease_agent_id
                    ? `${agentName ?? card.active_lease_agent_id} · ${agentRoleLabel ?? resolveRoleLabel(card.active_lease_agent_id)}`
                    : card.started_by === 'human'
                      ? 'Started by Human'
                      : undefined
                }
              >
                {card.started_by === 'human' && !card.active_lease_agent_id ? (
                  <User className="h-3 w-3 shrink-0 text-[var(--bh-dept-qa)]" />
                ) : (
                  <Bot className="h-3 w-3 shrink-0 text-[var(--bh-dept-core)]" />
                )}
                <span className="truncate">
                  {countdown?.expired
                    ? `Expired · ${agentName ?? 'unassigned'}`
                    : agentName ?? (card.started_by === 'human' ? 'Human' : card.started_by ?? 'unassigned')}
                </span>
              </span>

              {countdown && (
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 tabular-nums"
                  style={{
                    borderColor: countdown.urgent
                      ? 'rgba(224, 122, 99, 0.45)'
                      : 'rgba(43, 179, 163, 0.35)',
                    backgroundColor: countdown.urgent
                      ? 'rgba(224, 122, 99, 0.12)'
                      : 'rgba(43, 179, 163, 0.1)',
                    color: countdown.urgent ? '#e07a63' : '#2bb3a3',
                  }}
                >
                  <Clock className="h-2.5 w-2.5" />
                  {countdown.label}
                </span>
              )}
            </div>

            {progress && !countdown?.expired && (() => {
              const parsedAt = Date.parse(progress.at);
              const ageMs = Number.isFinite(parsedAt) ? Math.max(0, nowMs - parsedAt) : 0;
              const freshness = progressFreshness(ageMs);
              const isPulsing = Number.isFinite(parsedAt) && ageMs < PROGRESS_PULSE_MS;
              const freshnessColorClass =
                freshness === 'cold'
                  ? 'text-[#e07a63]'
                  : freshness === 'stale'
                    ? 'text-[#e0a63e]'
                    : 'text-[var(--bh-text-muted)]';
              const freshnessLabel =
                freshness === 'cold'
                  ? `No update for ${String(Math.floor(ageMs / 60_000))} min`
                  : `Updated ${formatCompactAge(ageMs)} ago`;

              return (
                <div className="space-y-1 text-[var(--bh-text-secondary)]" aria-live="polite">
                  <p className="line-clamp-3 break-words text-[11px]" title={progress.summary}>
                    {progress.summary}
                  </p>
                  {progress.percent !== null && (
                    <div className="flex items-center gap-2">
                      <div
                        role="progressbar"
                        aria-label={`Progress on ${card.id}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progress.percent}
                        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--bh-bg-canvas)]"
                      >
                        <div
                          className="h-full rounded-full bg-[#2bb3a3] transition-[width] duration-500 ease-out motion-reduce:transition-none"
                          style={{ width: `${String(progress.percent)}%` }}
                        />
                      </div>
                      <span className="tabular-nums">{progress.percent}%</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    {isPulsing && (
                      <span
                        aria-hidden="true"
                        data-testid="progress-pulse-dot"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2bb3a3] animate-pulse motion-reduce:animate-none"
                      />
                    )}
                    <time
                      dateTime={progress.at}
                      title={progress.at}
                      data-progress-freshness={freshness}
                      className={`tabular-nums ${freshnessColorClass}`}
                    >
                      {freshnessLabel}
                    </time>
                  </div>
                </div>
              );
            })()}
            {card.latest_artifact && (
              <div className="flex items-center gap-1.5 truncate rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-1 text-[var(--bh-text-secondary)]">
                <FileCode2 className="h-3 w-3 shrink-0 text-[var(--bh-dept-release)]" />
                <span className="truncate">
                  {card.latest_artifact.label ?? card.latest_artifact.kind}
                </span>
              </div>
            )}

            {column === 'in_progress' && <WorkMetricsBadge card={metricsCard} compact />}
          </div>
        )}

        {column === 'review' && (
          <div
            className="mt-2.5 space-y-1.5 text-[10px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {receiptBadge ? (
              <>
                <div className="flex items-center justify-between gap-1.5">
                  {(() => {
                    const tier = getVerificationTierMeta(receiptBadge.mode);
                    return (
                      <span
                        aria-label={`Receipt trust tier: ${tier.label}`}
                        title={tier.description}
                        data-verification-mode={receiptBadge.mode}
                        className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium"
                        style={{
                          borderColor: tier.border,
                          backgroundColor: tier.bg,
                          color: tier.accent,
                        }}
                      >
                        {receiptBadge.mode === 'agent_asserted' ? (
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                        )}
                        {tier.label}
                      </span>
                    );
                  })()}

                  <span
                    className="rounded border px-1.5 py-0.5 tabular-nums"
                    style={{
                      borderColor: receiptBadge.passing
                        ? 'rgba(43, 179, 163, 0.3)'
                        : 'rgba(224, 122, 99, 0.45)',
                      color: receiptBadge.passing ? '#2bb3a3' : '#e07a63',
                      backgroundColor: 'var(--bh-bg-canvas)',
                    }}
                  >
                    exit {String(receiptBadge.exitCode)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <GitCommit className="h-3 w-3 text-[var(--bh-text-muted)]" />
                    {String(receiptBadge.commitCount)}{' '}
                    {receiptBadge.commitCount === 1 ? 'commit' : 'commits'}
                  </span>
                  <span>{receiptBadge.diffstatSummary}</span>
                </div>
              </>
            ) : (
              <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-muted)]">
                Awaiting receipt inspection
              </div>
            )}

            <WorkMetricsBadge card={metricsCard} compact />

            {isReviewApproved && (
              <div
                data-testid="review-approved-badge"
                className="inline-flex items-center gap-1 rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.14)] px-1.5 py-0.5 text-[9px] font-medium text-[#2bb3a3]"
              >
                <CheckCircle2 className="h-2.5 w-2.5" />
                APPROVED · AGENT NOTIFIED
              </div>
            )}

            <div
              className="flex items-center gap-1.5 pt-0.5"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                disabled={isReviewing || isMoving}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDenyForm(false);
                  void onReviewCard?.(card, 'approve');
                }}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.12)] px-2 py-1 text-[10px] font-medium text-[#2bb3a3] transition-colors hover:bg-[rgba(43,179,163,0.22)] disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                {isReviewing ? 'Working...' : 'Approve'}
              </button>
              <button
                type="button"
                disabled={isReviewing || isMoving}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDenyForm((prev) => !prev);
                }}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.12)] px-2 py-1 text-[10px] font-medium text-[#e07a63] transition-colors hover:bg-[rgba(224,122,99,0.22)] disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" />
                Deny
              </button>
            </div>

            {showDenyForm && (
              <div
                className="space-y-1.5 rounded border border-[rgba(224,122,99,0.4)] bg-[var(--bh-bg-canvas)] p-2"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  value={denyNote}
                  disabled={isReviewing || isMoving}
                  onChange={(e) => setDenyNote(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  placeholder="Denial reason (optional)..."
                  aria-label={`Denial reason for ${card.id}`}
                  className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[10px] text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[#e07a63]"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={isReviewing || isMoving}
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowDenyForm(false);
                      setDenyNote('');
                    }}
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isReviewing || isMoving}
                    onClick={(e) => {
                      e.stopPropagation();
                      const trimmed = denyNote.trim();
                      setShowDenyForm(false);
                      setDenyNote('');
                      void onReviewCard?.(
                        card,
                        'deny',
                        trimmed.length > 0 ? trimmed : undefined,
                      );
                    }}
                    className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.2)] px-2 py-0.5 text-[10px] font-medium text-[#e07a63] hover:bg-[rgba(224,122,99,0.3)] disabled:opacity-50"
                  >
                    Confirm Deny
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {column === 'blocked' && (
          <div
            className="mt-2.5 space-y-1.5 text-[10px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {card.blocked_by.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {card.blocked_by.map((depId) => (
                  <span
                    key={depId}
                    className="inline-flex items-center gap-1 rounded border border-[rgba(224,122,99,0.4)] bg-[rgba(224,122,99,0.12)] px-1.5 py-0.5 text-[#e07a63]"
                  >
                    <Lock className="h-2.5 w-2.5" />
                    {depId}
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[var(--bh-text-muted)] tabular-nums">
              <span className="inline-flex items-center gap-1">
                <AlertOctagon className="h-3 w-3" />
                reclaims {String(card.reclaim_count)}/{String(card.max_reclaims)}
              </span>
              {deadLettered && (
                <span className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.16)] px-1.5 py-0.5 font-medium text-[#e07a63]">
                  DEAD-LETTER
                </span>
              )}
            </div>

            <WorkMetricsBadge card={metricsCard} compact />
          </div>
        )}

        {column === 'done' && (
          <div
            className="mt-2.5 space-y-1.5 text-[10px] tabular-nums"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[#2bb3a3]">
                <CheckCircle2 className="h-3 w-3" />
                {receiptBadge ? receiptBadge.label : 'COMPLETED'}
              </span>
              <span className="text-[var(--bh-text-muted)]">
                {card.target_release ?? card.semver_bump}
              </span>
            </div>

            <WorkMetricsBadge card={metricsCard} compact />
          </div>
        )}
      </DitherTransition>
    </article>
  );
}
