import { useMemo, useState, type DragEvent } from 'react';
import type { AgentIdentity, EventRecord } from '@bureauhaus/core';
import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FileCode2,
  GitCommit,
  GripVertical,
  Lock,
  Plus,
  ShieldCheck,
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
  onSelectCard: (card: BoardCardView) => void;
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
  onOpenNewCard: () => void;
}

const COLUMN_META: Record<
  OpsBoardColumn,
  { title: string; subtitle: string; accent: string }
> = {
  backlog: {
    title: 'Backlog',
    subtitle: 'Queued & untriaged',
    accent: '#7c8596',
  },
  ready: {
    title: 'Ready',
    subtitle: 'Unblocked & unclaimed',
    accent: '#2bb3a3',
  },
  in_progress: {
    title: 'In Progress',
    subtitle: 'Assigned work',
    accent: '#6fa8dc',
  },
  review: {
    title: 'Review',
    subtitle: 'Receipt audit',
    accent: '#e0a63e',
  },
  blocked: {
    title: 'Blocked',
    subtitle: 'Deps & dead-letter',
    accent: '#e07a63',
  },
  done: {
    title: 'Done',
    subtitle: 'Completed work',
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
  onSelectCard,
  onMoveCard,
  onReviewCard,
  onOpenNewCard,
}: OpsBoardProps) {
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<OpsBoardColumn | null>(null);
  const [dropTargetCardId, setDropTargetCardId] = useState<string | null>(null);

  const celebrationTargets = useMemo<CelebrationTarget[]>(
    () =>
      cards.map((card) => ({
        id: card.id,
        state: card.column,
        celebrationKey: `${card.id}:done:${String(card.version)}`,
      })),
    [cards],
  );
  const { isCelebrating, resolveCelebration } = useCelebrationKeys(
    celebrationTargets,
    shouldCelebrateCardDone,
  );

  const grouped = useMemo(() => groupCardsByColumn(cards), [cards]);
  const agentById = useMemo(
    () => new Map<string, AgentIdentity>(agents.map((a) => [a.id, a])),
    [agents],
  );
  const progress = useMemo(() => latestAgentProgress(cards, events), [cards, events]);
  const assignments = [...grouped.in_progress, ...grouped.review, ...grouped.blocked]
    .filter(card => card.active_lease_agent_id && (!card.lease || Date.parse(card.lease.lease_expires_at) > nowMs));
  const nameOf = (id: string) =>
    agentNames?.get(id) ??
    resolveDisplayName(id, agentById.get(id)?.display_name ?? id);
  const roleOf = (id: string) => resolveRoleLabel(id, agentById.get(id)?.role);
  const cardById = useMemo(
    () => new Map<string, BoardCardView>(cards.map((c) => [c.id, c])),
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <nav aria-label="Current assignments" className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--bh-border-hairline)] px-4 py-2">
        <span className="shrink-0 text-[11px] font-semibold text-[var(--bh-text-secondary)]">
          Assignments · {assignments.length}
        </span>
        {assignments.length === 0 && (
          <span className="text-xs text-[var(--bh-text-muted)]">No active claims</span>
        )}
        {assignments.map(card => {
          const id = card.active_lease_agent_id;
          if (!id) return null;
          const update = progress.get(card.id);
          const agentLabel = nameOf(id);
          const roleLabel = roleOf(id);
          return (
            <button key={card.id} type="button" onClick={() => onSelectCard(card)}
              title={`${agentLabel} · ${roleLabel} · ${card.title}${update ? ` — ${update.summary}` : ''}`}
              className="flex max-w-72 shrink-0 items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs hover:border-[var(--bh-dept-core)]">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: getDepartmentHue(card.department) }} />
              <span className="min-w-0 text-left">
                <span className="block truncate font-medium">{agentLabel} · {card.id}</span>
                <span className="block truncate text-[11px] text-[var(--bh-text-secondary)]">{card.title}</span>
              </span>
              {update?.percent != null && <span className="text-[var(--bh-dept-core)]">{update.percent}%</span>}
            </button>
          );
        })}
      </nav>
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden p-3">
      <div className="grid h-full min-w-[996px] grid-cols-4 gap-3">
        {OPS_BOARD_COLUMNS.map((col) => {
          const meta = COLUMN_META[col];
          const columnCards = col === 'in_progress'
            ? [...grouped.in_progress, ...grouped.review, ...grouped.blocked]
            : grouped[col];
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
              className={`flex h-full min-h-0 min-w-[240px] flex-col rounded-md border transition-colors ${
                isDropActive
                  ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.05)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]'
              }`}
            >
              <header className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: meta.accent }}
                    />
                    <h2
                      className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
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
                    className="mt-0.5 text-[10px] text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {col === 'in_progress'
                      ? `${grouped.in_progress.length} active · ${grouped.review.length} in review · ${grouped.blocked.length} blocked`
                      : meta.subtitle}
                  </p>
                </div>

                {col === 'backlog' && (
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
                    const animateDoneOnMount =
                      col === 'done' && isCelebrating(doneKey);

                    return (
                      <OpsCardSurface
                        key={card.id}
                        card={card}
                        column={card.column === 'review' || card.column === 'blocked' ? card.column : col}
                        agentName={card.active_lease_agent_id ? nameOf(card.active_lease_agent_id) : null}
                        agentRoleLabel={card.active_lease_agent_id ? roleOf(card.active_lease_agent_id) : null}
                        progress={progress.get(card.id)}
                        nowMs={nowMs}
                        rgbFringe={rgbFringe}
                        animateDoneOnMount={animateDoneOnMount}
                        onDoneDitherResolve={() => resolveCelebration(doneKey)}
                        workMetrics={workMetricsByCardId?.[card.id]}
                        isDragging={draggedCardId === card.id}
                        isMoving={movingCardId === card.id}
                        isReviewing={reviewingCardId === card.id}
                        isDropBefore={
                          dropTargetCardId === card.id && draggedCardId !== card.id
                        }
                        onSelect={() => onSelectCard(card)}
                        onReviewCard={onReviewCard}
                        onDragStart={(e) => handleCardDragStart(e, card)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dropTargetCardId !== card.id) {
                            setDropTargetCardId(card.id);
                          }
                        }}
                        onDragEnd={handleDragEnd}
                        onDrop={(e) => handleCardDrop(e, col, Math.min(index, grouped[col].length))}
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
  isDragging,
  isMoving,
  isReviewing,
  isDropBefore,
  onSelect,
  onReviewCard,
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
  isDragging: boolean;
  isMoving: boolean;
  isReviewing: boolean;
  isDropBefore: boolean;
  onSelect: () => void;
  onReviewCard?:
    | ((
        card: BoardCardView,
        decision: 'approve' | 'deny',
        note?: string,
      ) => Promise<void> | void)
    | undefined;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
}) {
  const [showDenyForm, setShowDenyForm] = useState(false);
  const [denyNote, setDenyNote] = useState('');

  const deptHue = getDepartmentHue(card.department);
  const readyUnclaimed = isCardReadyAndUnclaimed(card);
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

  return (
    <article
      draggable={!isMoving && !showDenyForm}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDrop={onDrop}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      tabIndex={0}
      role="button"
      aria-label={`${card.id}: ${card.title}`}
      className={`group relative cursor-pointer rounded border bg-[var(--bh-bg-elevated)] text-left transition-all outline-none focus-visible:ring-1 focus-visible:ring-[var(--bh-dept-core)] ${
        isDropBefore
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
        <div className="flex items-center gap-1.5 min-w-0">
          <GripVertical className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)] opacity-60 group-hover:opacity-100" />
          <span className="font-medium text-[var(--bh-text-secondary)]">
            {card.id}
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

        <span
          className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium"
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

      {(column === 'review' || column === 'blocked' || card.requires_approval) && (
        <div className="mt-2 flex items-center gap-1 text-[11px] font-semibold"
          style={{ color: column === 'blocked' ? COLUMN_META.blocked.accent : COLUMN_META.review.accent }}>
          {column === 'blocked' ? <Lock size={12} /> : <ShieldCheck size={12} />}
          {column === 'blocked' ? 'Blocked' : column === 'review' ? 'In review'
            : column === 'done' ? 'Human approval recorded' : 'Human approval required'}
        </div>
      )}
      <h3 className="mt-2 line-clamp-2 text-[13px] font-medium leading-snug text-[var(--bh-text-primary)]">
        {card.title}
      </h3>

      {column === 'backlog' && (
        <div
          className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]"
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
              ? `DEFERRED · ${String(card.blocked_by.length)} DEP${card.blocked_by.length === 1 ? '' : 'S'}`
              : 'QUEUED'}
          </span>
          {card.target_release && (
            <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-muted)]">
              {card.target_release}
            </span>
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
                : 'rgba(224, 166, 62, 0.35)',
              backgroundColor: readyUnclaimed
                ? 'rgba(43, 179, 163, 0.1)'
                : 'rgba(224, 166, 62, 0.1)',
              color: readyUnclaimed ? '#2bb3a3' : '#e0a63e',
            }}
          >
            {readyUnclaimed ? 'UNBLOCKED · UNCLAIMED' : 'PENDING DEPS'}
          </span>
          {card.target_release && (
            <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-muted)]">
              {card.target_release}
            </span>
          )}
        </div>
      )}

      {(column === 'in_progress' || ((column === 'review' || column === 'blocked') && agentName)) && (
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
                  : undefined
              }
            >
              <Bot className="h-3 w-3 shrink-0 text-[var(--bh-dept-core)]" />
              <span className="truncate">
                {countdown?.expired ? `Expired · ${agentName ?? 'unassigned'}` : agentName ?? 'unassigned'}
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
                <p className="line-clamp-3 break-words text-[11px]" title={progress.summary}>{progress.summary}</p>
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
