import { useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useStaggerIn } from './motion.js';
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
  type Department,
  OPS_BOARD_COLUMNS,
  type AgentProgress,
  PROGRESS_PULSE_MS,
  type WaitingDepartmentCapacity,
  latestAgentProgress,
  type OpsBoardColumn,
  computeLeaseCountdown,
  computeNextRankForColumn,
  extractCardReviewDecision,
  formatCompactAge,
  formatReceiptBadge,
  getVerificationTierMeta,
  getDepartmentHue,
  getWaitingDepartmentCapacity,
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
  departments?: ReadonlyArray<Department> | undefined;
  onOpenWorkerLimits?: (() => void) | undefined;
}

type KanbanColumnKey = (typeof OPS_BOARD_COLUMNS)[number];

const COLUMN_META: Record<
  KanbanColumnKey,
  { title: string; subtitle: string; accent: string }
> = {
  backlog: {
    title: 'Proposed',
    subtitle: 'Awaiting human approval',
    accent: 'var(--bh-state-proposed)',
  },
  ready: {
    title: 'To do',
    subtitle: 'Approved & ready',
    accent: 'var(--bh-state-todo)',
  },
  in_progress: {
    title: 'Doing',
    subtitle: 'Active work',
    accent: 'var(--bh-state-doing)',
  },
  review: {
    title: 'Review',
    subtitle: 'Receipt audit',
    accent: 'var(--bh-state-review)',
  },
  done: {
    title: 'Done',
    subtitle: 'Accepted & completed',
    accent: 'var(--bh-state-done)',
  },
};

const DEPT_VAR_BY_ID: Readonly<Record<string, string>> = {
  core: 'var(--bh-dept-core)',
  qa: 'var(--bh-dept-qa)',
  art: 'var(--bh-dept-art)',
  sound: 'var(--bh-dept-sound)',
  release: 'var(--bh-dept-release)',
  ui: 'var(--bh-dept-core)',
  policy: 'var(--bh-dept-sound)',
  cli: 'var(--bh-dept-release)',
};

function resolveDepartmentColor(departmentId: string | null): string {
  if (!departmentId) {
    return 'var(--bh-dept-release)';
  }
  return DEPT_VAR_BY_ID[departmentId.toLowerCase()] ?? getDepartmentHue(departmentId);
}

function getPriorityBadgeStyle(priority: string): {
  color: string;
  backgroundColor: string;
  borderColor: string;
} {
  const key = priority.toLowerCase();
  const token =
    key === 'p0' || key === 'p1' || key === 'p2' || key === 'p3' ? key : 'p3';
  return {
    color: `var(--bh-priority-${token})`,
    backgroundColor: `var(--bh-priority-${token}-bg)`,
    borderColor: `color-mix(in srgb, var(--bh-priority-${token}) 45%, transparent)`,
  };
}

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
  departments,
  onOpenWorkerLimits,
}: OpsBoardProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  useStaggerIn(boardRef, '[data-motion-column="true"]', { fromY: 6, staggerMs: 26, duration: 240 });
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
      ref={boardRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onClick={() => setCardContextMenu(null)}
    >
      {/* Assignments + Board controls bar */}
      <nav
        aria-label="Current assignments"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] px-4 py-2"
      >
        <div className="flex min-w-0 flex-1 basis-[280px] flex-wrap items-center gap-2">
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
                className="flex min-w-0 max-w-full items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs hover:border-[var(--bh-dept-core)] hover:bg-[var(--bh-surface-hover)] sm:max-w-72"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: resolveDepartmentColor(card.department) }}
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
          className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          {proposedCount > 0 && onApproveAllProposals && (
            <button
              type="button"
              onClick={() => void onApproveAllProposals()}
              data-testid="approve-all-proposals-btn"
              title="Approve all pending proposals into To do"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90"
            >
              <CheckCheck className="h-3.5 w-3.5 shrink-0" />
              Approve all proposals
            </button>
          )}

          <button
            type="button"
            onClick={() => setBlockedOnly((v) => !v)}
            aria-pressed={blockedOnly}
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 transition-colors ${
              blockedOnly
                ? 'border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_16%,transparent)] text-[var(--bh-state-blocked)]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
            }`}
          >
            <Lock className="h-3 w-3 shrink-0" />
            Blocked ({String(blockedCount)})
          </button>

          {onToggleMultiSelect && (
            <button
              type="button"
              onClick={() => setTouchSelectMode((v) => !v)}
              aria-pressed={touchSelectMode}
              title="Toggle multi-select mode"
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 transition-colors ${
                touchSelectMode
                  ? 'border-[var(--bh-dept-core)] bg-[color-mix(in_srgb,var(--bh-dept-core)_16%,transparent)] text-[var(--bh-dept-core)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
              }`}
            >
              <CheckSquare className="h-3 w-3 shrink-0" />
              Select
            </button>
          )}

          {archivedCards.length > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              aria-pressed={showArchived}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              <Archive className="h-3 w-3 shrink-0" />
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
              className={`bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs transition-colors ${
                active
                  ? 'border-[var(--bh-dept-core)] bg-[color-mix(in_srgb,var(--bh-dept-core)_16%,transparent)] text-[var(--bh-text-primary)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)]'
              }`}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: meta.accent }}
              />
              {meta.title}
              <span className="tabular-nums text-xs">{String(count)}</span>
            </button>
          );
        })}
      </div>

      {/* 5-Column Kanban Grid */}
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden p-3">
        <div className="grid h-full min-w-0 grid-cols-1 gap-3 md:min-w-[1020px] md:grid-cols-5">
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
                data-motion-column="true"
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
                } h-full min-h-0 min-w-0 flex-col rounded-md border transition-colors ${
                  isDropActive
                    ? 'border-[var(--bh-dept-core)] bg-[color-mix(in_srgb,var(--bh-dept-core)_8%,transparent)]'
                    : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]'
                }`}
              >
                <header className="flex min-h-[3.5rem] shrink-0 items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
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
                          className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-xs text-[var(--bh-text-secondary)] tabular-nums"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {col === 'ready' && unblockedReadyCount !== columnCards.length
                            ? `${String(unblockedReadyCount)}/${String(columnCards.length)}`
                            : String(columnCards.length)}
                        </span>
                      </div>

                      {col === 'backlog' && (
                        <button
                          type="button"
                          onClick={onOpenNewCard}
                          title="Create new card"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-dept-core)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          <Plus className="h-3 w-3 shrink-0" />
                          New
                        </button>
                      )}
                    </div>
                    <p
                      className="mt-0.5 truncate text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {meta.subtitle}
                    </p>
                  </div>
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
                          waitingCapacity={getWaitingDepartmentCapacity(card, departments, cards)}
                          onOpenWorkerLimits={onOpenWorkerLimits}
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
          className="multi-bar fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs shadow-2xl"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <span className="whitespace-nowrap font-semibold text-[var(--bh-text-primary)] tabular-nums">
            {String(multiSelectedCards.length)} selected
          </span>
          {onBatchApprove && multiSelectedCards.some((c) => c.column === 'backlog') && (
            <button
              type="button"
              onClick={() => void onBatchApprove(multiSelectedCards)}
              className="whitespace-nowrap rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] hover:opacity-90"
            >
              Approve {String(multiSelectedCards.filter((c) => c.column === 'backlog').length)}
            </button>
          )}
          {onBatchMarkDone && multiSelectedCards.some((c) => c.column !== 'done') && (
            <button
              type="button"
              onClick={() => void onBatchMarkDone(multiSelectedCards)}
              className="whitespace-nowrap rounded border border-[var(--bh-border-strong)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-xs text-[var(--bh-text-primary)] hover:border-[var(--bh-dept-core)] hover:bg-[var(--bh-surface-hover)]"
            >
              Mark {String(multiSelectedCards.length)} done
            </button>
          )}
          {onBatchDeleteOrWithdraw && (
            <button
              type="button"
              onClick={() => void onBatchDeleteOrWithdraw(multiSelectedCards)}
              className="whitespace-nowrap rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_12%,transparent)] px-2.5 py-1 text-xs text-[var(--bh-state-blocked)] hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_22%,transparent)]"
            >
              Delete / Withdraw
            </button>
          )}
          {onClearMultiSelect && (
            <button
              type="button"
              onClick={onClearMultiSelect}
              aria-label="Clear selection"
              className="rounded p-1 text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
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
  waitingCapacity,
  onOpenWorkerLimits,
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
  waitingCapacity?: WaitingDepartmentCapacity | null | undefined;
  onOpenWorkerLimits?: (() => void) | undefined;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
}) {
  const [showDenyForm, setShowDenyForm] = useState(false);
  const [denyNote, setDenyNote] = useState('');

  const deptColor = resolveDepartmentColor(card.department);
  const priorityStyle = getPriorityBadgeStyle(card.priority);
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
            : 'border-[var(--bh-border-hairline)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]'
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
          style={{ backgroundColor: deptColor }}
        />

        <div
          className="flex flex-wrap items-center justify-between gap-1.5 text-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <GripVertical className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)] opacity-60 group-hover:opacity-100" />
            <span
              title={card.display_id ?? card.id}
              data-testid="card-display-id"
              className="whitespace-nowrap shrink-0 text-xs font-medium text-[var(--bh-text-secondary)] tabular-nums"
            >
              {card.display_id ?? card.id}
            </span>
            <span className="whitespace-nowrap shrink-0 text-xs text-[var(--bh-text-muted)] tabular-nums">
              v{String(card.version)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {card.department && (
              <span
                data-testid="card-department-pill"
                className="whitespace-nowrap shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium uppercase tabular-nums"
                style={{
                  borderColor: `color-mix(in srgb, ${deptColor} 38%, transparent)`,
                  backgroundColor: `color-mix(in srgb, ${deptColor} 14%, transparent)`,
                  color: deptColor,
                }}
              >
                {card.department}
              </span>
            )}
            {card.yolo_mode === 'yolo' && (
              <span className="inline-flex whitespace-nowrap shrink-0 items-center gap-0.5 rounded border border-[var(--bh-state-yolo)] bg-[color-mix(in_srgb,var(--bh-state-yolo)_16%,transparent)] px-1.5 py-0.5 text-xs font-semibold text-[var(--bh-state-yolo)] tabular-nums">
                <Flame className="h-3 w-3 shrink-0" />
                YOLO
              </span>
            )}
            {card.yolo_mode === 'yolo_before' && (
              <span className="inline-flex whitespace-nowrap shrink-0 items-center gap-0.5 rounded border border-[var(--bh-state-yolo)] bg-[color-mix(in_srgb,var(--bh-state-yolo)_16%,transparent)] px-1.5 py-0.5 text-xs font-semibold text-[var(--bh-state-yolo)] tabular-nums">
                <OctagonAlert className="h-3 w-3 shrink-0" />
                STOP
              </span>
            )}
            <span
              data-testid="card-priority-pill"
              className="whitespace-nowrap shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium tabular-nums"
              style={priorityStyle}
            >
              {card.priority}
            </span>
          </div>
        </div>

        {card.waiting_for_human && (
          <div className="mt-2 inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-ask)] bg-[color-mix(in_srgb,var(--bh-state-ask)_15%,transparent)] px-1.5 py-0.5 text-xs font-semibold text-[var(--bh-state-ask)] tabular-nums">
            <AlertOctagon className="h-3 w-3 shrink-0" />
            Waiting for you
          </div>
        )}

        {(column === 'review' || column === 'blocked' || card.requires_approval) && (
          <div
            className="mt-2 flex items-center gap-1 text-xs font-semibold"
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

        <h3 className="mt-2 min-w-0 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--bh-text-primary)]">
          {card.title}
        </h3>

        {column === 'backlog' && (
          <div
            className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 text-xs"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <span
              className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-xs text-[var(--bh-text-muted)] tabular-nums"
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
                className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-todo)] hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)]"
              >
                Approve
              </button>
            )}
          </div>
        )}

        {column === 'ready' && (
          <div
            className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <span
              className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs tabular-nums"
              style={{
                borderColor: readyUnclaimed
                  ? 'color-mix(in srgb, var(--bh-state-todo) 40%, transparent)'
                  : 'color-mix(in srgb, var(--bh-state-blocked) 45%, transparent)',
                backgroundColor: readyUnclaimed
                  ? 'color-mix(in srgb, var(--bh-state-todo) 12%, transparent)'
                  : 'color-mix(in srgb, var(--bh-state-blocked) 12%, transparent)',
                color: readyUnclaimed ? 'var(--bh-state-todo)' : 'var(--bh-state-blocked)',
              }}
            >
              {readyUnclaimed
                ? 'UNBLOCKED · UNCLAIMED'
                : `BLOCKED · ${String(card.blocked_by.length)} DEP${card.blocked_by.length === 1 ? '' : 'S'}`}
            </span>
            {waitingCapacity && (
              <button
                type="button"
                data-testid="card-waiting-capacity-pill"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenWorkerLimits?.();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.stopPropagation();
                  }
                }}
                title={`Department ${waitingCapacity.department.id} is at worker capacity (${String(waitingCapacity.active)}/${String(waitingCapacity.limit)}). Click to adjust limits.`}
                className="inline-flex cursor-pointer whitespace-nowrap shrink-0 items-center rounded border px-1.5 py-0.5 text-xs font-medium tabular-nums transition-opacity hover:opacity-90"
                style={{
                  borderColor: 'color-mix(in srgb, var(--bh-state-review) 48%, transparent)',
                  backgroundColor: 'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-elevated))',
                  color: 'var(--bh-state-review)',
                }}
              >
                Waiting · {waitingCapacity.department.id} {String(waitingCapacity.active)}/{String(waitingCapacity.limit)}
              </button>
            )}
            {card.target_release && (
              <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-xs text-[var(--bh-text-muted)] tabular-nums">
                {card.target_release}
              </span>
            )}
          </div>
        )}

        {(column === 'in_progress' ||
          ((column === 'review' || column === 'blocked') && (agentName || card.started_by))) && (
          <div
            className="mt-2.5 space-y-1.5 text-xs"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="inline-flex min-w-0 items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-xs text-[var(--bh-text-primary)]"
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
                  className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs tabular-nums"
                  style={{
                    borderColor: countdown.urgent
                      ? 'color-mix(in srgb, var(--bh-state-blocked) 45%, transparent)'
                      : 'color-mix(in srgb, var(--bh-state-todo) 40%, transparent)',
                    backgroundColor: countdown.urgent
                      ? 'color-mix(in srgb, var(--bh-state-blocked) 12%, transparent)'
                      : 'color-mix(in srgb, var(--bh-state-todo) 12%, transparent)',
                    color: countdown.urgent ? 'var(--bh-state-blocked)' : 'var(--bh-state-todo)',
                  }}
                >
                  <Clock className="h-3 w-3 shrink-0" />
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
                  ? 'text-[var(--bh-state-blocked)]'
                  : freshness === 'stale'
                    ? 'text-[var(--bh-state-review)]'
                    : 'text-[var(--bh-text-muted)]';
              const freshnessLabel =
                freshness === 'cold'
                  ? `No update for ${String(Math.floor(ageMs / 60_000))} min`
                  : `Updated ${formatCompactAge(ageMs)} ago`;

              return (
                <div className="space-y-1 text-[var(--bh-text-secondary)]" aria-live="polite">
                  <p className="min-w-0 line-clamp-3 break-words text-xs" title={progress.summary}>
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
                          className="h-full rounded-full bg-[var(--bh-state-todo)] transition-[width] duration-500 ease-out motion-reduce:transition-none"
                          style={{ width: `${String(progress.percent)}%` }}
                        />
                      </div>
                      <span className="whitespace-nowrap shrink-0 tabular-nums">{progress.percent}%</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    {isPulsing && (
                      <span
                        aria-hidden="true"
                        data-testid="progress-pulse-dot"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--bh-state-todo)] animate-pulse motion-reduce:animate-none"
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
                <span className="min-w-0 truncate">
                  {card.latest_artifact.label ?? card.latest_artifact.kind}
                </span>
              </div>
            )}

            {column === 'in_progress' && <WorkMetricsBadge card={metricsCard} compact />}
          </div>
        )}

        {column === 'review' && (
          <div
            className="mt-2.5 space-y-1.5 text-xs"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {receiptBadge ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  {(() => {
                    const tier = getVerificationTierMeta(receiptBadge.mode);
                    return (
                      <span
                        aria-label={`Receipt trust tier: ${tier.label}`}
                        title={tier.description}
                        data-verification-mode={receiptBadge.mode}
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium tabular-nums"
                        style={{
                          borderColor: tier.border,
                          backgroundColor: tier.bg,
                          color: tier.accent,
                        }}
                      >
                        {receiptBadge.mode === 'agent_asserted' ? (
                          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        {tier.label}
                      </span>
                    );
                  })()}

                  <span
                    className="whitespace-nowrap shrink-0 rounded border px-1.5 py-0.5 text-xs tabular-nums"
                    style={{
                      borderColor: receiptBadge.passing
                        ? 'color-mix(in srgb, var(--bh-state-todo) 40%, transparent)'
                        : 'color-mix(in srgb, var(--bh-state-blocked) 45%, transparent)',
                      color: receiptBadge.passing ? 'var(--bh-state-todo)' : 'var(--bh-state-blocked)',
                      backgroundColor: 'var(--bh-bg-canvas)',
                    }}
                  >
                    exit {String(receiptBadge.exitCode)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs text-[var(--bh-text-secondary)] tabular-nums">
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    <GitCommit className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)]" />
                    {String(receiptBadge.commitCount)}{' '}
                    {receiptBadge.commitCount === 1 ? 'commit' : 'commits'}
                  </span>
                  <span className="whitespace-nowrap">{receiptBadge.diffstatSummary}</span>
                </div>
              </>
            ) : (
              <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs text-[var(--bh-text-muted)]">
                Awaiting receipt inspection
              </div>
            )}

            <WorkMetricsBadge card={metricsCard} compact />

            {isReviewApproved && (
              <div
                data-testid="review-approved-badge"
                className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-1.5 py-0.5 text-xs font-medium text-[var(--bh-state-todo)] tabular-nums"
              >
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                APPROVED · AGENT NOTIFIED
              </div>
            )}

            <div
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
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
                className="inline-flex flex-1 whitespace-nowrap items-center justify-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)] disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                {isReviewing ? 'Working...' : 'Approve'}
              </button>
              <button
                type="button"
                disabled={isReviewing || isMoving}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDenyForm((prev) => !prev);
                }}
                className="inline-flex flex-1 whitespace-nowrap items-center justify-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-2 py-1 text-xs font-medium text-[var(--bh-state-blocked)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_24%,transparent)] disabled:opacity-50"
              >
                <XCircle className="h-3 w-3 shrink-0" />
                Deny
              </button>
            </div>

            {showDenyForm && (
              <div
                className="space-y-1.5 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-canvas)] p-2"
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
                  className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-state-blocked)]"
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
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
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
                    className="rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_20%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-blocked)] hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_30%,transparent)] disabled:opacity-50"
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
            className="mt-2.5 space-y-1.5 text-xs"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {card.blocked_by.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {card.blocked_by.map((depId) => (
                  <span
                    key={depId}
                    className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_12%,transparent)] px-1.5 py-0.5 text-xs text-[var(--bh-state-blocked)] tabular-nums"
                  >
                    <Lock className="h-2.5 w-2.5 shrink-0" />
                    {depId}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--bh-text-muted)] tabular-nums">
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <AlertOctagon className="h-3 w-3 shrink-0" />
                reclaims {String(card.reclaim_count)}/{String(card.max_reclaims)}
              </span>
              {deadLettered && (
                <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_16%,transparent)] px-1.5 py-0.5 font-medium text-[var(--bh-state-blocked)]">
                  DEAD-LETTER
                </span>
              )}
            </div>

            <WorkMetricsBadge card={metricsCard} compact />
          </div>
        )}

        {column === 'done' && (
          <div
            className="mt-2.5 space-y-1.5 text-xs tabular-nums"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 text-[var(--bh-state-todo)]">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                {receiptBadge ? receiptBadge.label : 'COMPLETED'}
              </span>
              <span className="whitespace-nowrap shrink-0 text-[var(--bh-text-muted)]">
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
