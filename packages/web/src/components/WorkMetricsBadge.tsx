import { Clock, Cpu, PauseCircle, Sparkles } from 'lucide-react';

export interface WorkMetricsCardInput {
  elapsed_ms?: number | null | undefined;
  active_work_ms?: number | null | undefined;
  waiting_ms?: number | null | undefined;
  started_at?: string | null | undefined;
  completed_at?: string | null | undefined;
  completion_summary?: string | null | undefined;
}

export interface AggregateWorkMetrics {
  card_count: number;
  timed_card_count: number;
  total_elapsed_ms: number;
  total_active_work_ms: number;
  total_waiting_ms: number;
}

export interface WorkMetricsBadgeProps {
  card?: WorkMetricsCardInput | undefined;
  elapsedMs?: number | null | undefined;
  activeWorkMs?: number | null | undefined;
  waitingMs?: number | null | undefined;
  compact?: boolean | undefined;
  showEmpty?: boolean | undefined;
  className?: string | undefined;
}

export interface CardCompletionSummaryPanelProps {
  card: WorkMetricsCardInput;
  className?: string | undefined;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

function normalizeDurationMs(ms: number | null | undefined): number | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return null;
  }
  return Math.floor(ms);
}

/**
 * Formats a millisecond duration into a compact human-readable label:
 * `0s`, `<1m`, `12m`, `1h 14m`, `2d 3h`, or `—` when null/invalid.
 */
export function formatDurationCompact(ms: number | null | undefined): string {
  const normalized = normalizeDurationMs(ms);
  if (normalized === null) {
    return '—';
  }
  if (normalized === 0) {
    return '0s';
  }
  if (normalized < MS_PER_MINUTE) {
    return '<1m';
  }
  if (normalized < MS_PER_HOUR) {
    const minutes = Math.floor(normalized / MS_PER_MINUTE);
    return `${String(minutes)}m`;
  }
  if (normalized < MS_PER_DAY) {
    const hours = Math.floor(normalized / MS_PER_HOUR);
    const remMinutes = Math.floor((normalized % MS_PER_HOUR) / MS_PER_MINUTE);
    return remMinutes > 0
      ? `${String(hours)}h ${String(remMinutes)}m`
      : `${String(hours)}h`;
  }
  const days = Math.floor(normalized / MS_PER_DAY);
  const remHours = Math.floor((normalized % MS_PER_DAY) / MS_PER_HOUR);
  return remHours > 0
    ? `${String(days)}d ${String(remHours)}h`
    : `${String(days)}d`;
}

/**
 * Aggregates wall-clock elapsed, active agent work, and waiting durations
 * across a list of cards.
 */
export function computeAggregateWorkMetrics(
  cards: ReadonlyArray<WorkMetricsCardInput>,
): AggregateWorkMetrics {
  let timedCardCount = 0;
  let totalElapsedMs = 0;
  let totalActiveWorkMs = 0;
  let totalWaitingMs = 0;

  for (const card of cards) {
    const elapsed = normalizeDurationMs(card.elapsed_ms);
    const active = normalizeDurationMs(card.active_work_ms);
    const waiting = normalizeDurationMs(card.waiting_ms);
    const hasStartedAt =
      typeof card.started_at === 'string' && card.started_at.trim().length > 0;

    if (
      elapsed !== null ||
      (active !== null && active > 0) ||
      (waiting !== null && waiting > 0) ||
      hasStartedAt
    ) {
      timedCardCount += 1;
    }

    totalElapsedMs += elapsed ?? 0;
    totalActiveWorkMs += active ?? 0;
    totalWaitingMs += waiting ?? 0;
  }

  return {
    card_count: cards.length,
    timed_card_count: timedCardCount,
    total_elapsed_ms: totalElapsedMs,
    total_active_work_ms: totalActiveWorkMs,
    total_waiting_ms: totalWaitingMs,
  };
}

function formatIsoTimestamp(iso: string | null | undefined): string {
  if (typeof iso !== 'string' || iso.trim().length === 0) {
    return '—';
  }
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return iso;
  }
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Compact surface pill comparing active agent work time against wall-clock
 * elapsed time, with an optional waiting duration subtitle and tooltip.
 */
export function WorkMetricsBadge({
  card,
  elapsedMs,
  activeWorkMs,
  waitingMs,
  compact = false,
  showEmpty = false,
  className = '',
}: WorkMetricsBadgeProps) {
  const resolvedElapsed = normalizeDurationMs(
    elapsedMs !== undefined ? elapsedMs : card?.elapsed_ms,
  );
  const resolvedActive = normalizeDurationMs(
    activeWorkMs !== undefined ? activeWorkMs : card?.active_work_ms,
  );
  const resolvedWaiting = normalizeDurationMs(
    waitingMs !== undefined ? waitingMs : card?.waiting_ms,
  );

  const hasTiming =
    resolvedElapsed !== null ||
    (resolvedActive !== null && resolvedActive > 0) ||
    (resolvedWaiting !== null && resolvedWaiting > 0);

  if (!hasTiming && !showEmpty) {
    return null;
  }

  const activeLabel = formatDurationCompact(resolvedActive);
  const elapsedLabel = formatDurationCompact(resolvedElapsed);
  const waitingLabel = formatDurationCompact(resolvedWaiting);
  const hasWaiting = resolvedWaiting !== null && resolvedWaiting > 0;

  const tooltipParts = [
    `Active agent work: ${activeLabel}`,
    `Elapsed wall-clock: ${elapsedLabel}`,
  ];
  if (hasWaiting) {
    tooltipParts.push(`Waiting / paused: ${waitingLabel}`);
  }
  const tooltip = tooltipParts.join(' · ');

  return (
    <span
      data-testid="work-metrics-badge"
      title={tooltip}
      aria-label={tooltip}
      className={`inline-flex flex-wrap items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-xs tabular-nums text-[var(--bh-text-secondary)] ${className}`.trim()}
      style={{ fontFamily: 'var(--bh-font-mono)' }}
    >
      <span
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
        style={{ color: 'var(--bh-dept-core)' }}
      >
        <Cpu aria-hidden="true" className="h-3 w-3 shrink-0" />
        <span>{compact ? activeLabel : `active ${activeLabel}`}</span>
      </span>

      <span aria-hidden="true" className="text-[var(--bh-text-muted)]">
        /
      </span>

      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[var(--bh-text-secondary)]">
        <Clock aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)]" />
        <span>{compact ? elapsedLabel : `elapsed ${elapsedLabel}`}</span>
      </span>

      {hasWaiting && (
        <span
          data-testid="work-metrics-waiting"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-l border-[var(--bh-border-hairline)] pl-1.5"
          style={{ color: 'var(--bh-state-review)' }}
        >
          <PauseCircle aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span>wait {waitingLabel}</span>
        </span>
      )}
    </span>
  );
}

/**
 * Clean panel for CardModal displaying the agent completion summary
 * alongside Started, Completed, Active Agent Time, Waiting / Input Pauses, and
 * Total Elapsed metrics.
 */
export function CardCompletionSummaryPanel({
  card,
  className = '',
}: CardCompletionSummaryPanelProps) {
  const summary =
    typeof card.completion_summary === 'string'
      ? card.completion_summary.trim()
      : '';
  const startedLabel = formatIsoTimestamp(card.started_at);
  const completedLabel = formatIsoTimestamp(card.completed_at);
  const activeLabel = formatDurationCompact(
    normalizeDurationMs(card.active_work_ms),
  );
  const waitingLabel = formatDurationCompact(
    normalizeDurationMs(card.waiting_ms),
  );
  const elapsedLabel = formatDurationCompact(
    normalizeDurationMs(card.elapsed_ms),
  );

  return (
    <section
      aria-label="Completion Summary & Work Metrics"
      data-testid="card-completion-summary-panel"
      className={`space-y-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3.5 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <Sparkles
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--bh-dept-core)' }}
          />
          <span>Completion &amp; Work Metrics</span>
        </div>
        <WorkMetricsBadge card={card} compact showEmpty />
      </div>

      {summary.length > 0 && (
        <div
          data-testid="card-completion-summary-text"
          className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs leading-relaxed text-[var(--bh-text-primary)] whitespace-pre-wrap"
        >
          {summary}
        </div>
      )}

      <dl
        className="grid grid-cols-2 gap-2.5 text-xs tabular-nums sm:grid-cols-5"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-2">
          <dt className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
            Started
          </dt>
          <dd className="mt-0.5 truncate text-[var(--bh-text-secondary)]">
            {startedLabel}
          </dd>
        </div>

        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-2">
          <dt className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
            Completed
          </dt>
          <dd className="mt-0.5 truncate text-[var(--bh-text-secondary)]">
            {completedLabel}
          </dd>
        </div>

        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-2">
          <dt className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
            Active Agent Time
          </dt>
          <dd
            className="mt-0.5 font-medium"
            style={{ color: 'var(--bh-dept-core)' }}
          >
            {activeLabel}
          </dd>
        </div>

        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-2">
          <dt className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
            Waiting / Input Pauses
          </dt>
          <dd
            className="mt-0.5 font-medium"
            style={{ color: 'var(--bh-state-review)' }}
          >
            {waitingLabel}
          </dd>
        </div>

        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-2">
          <dt className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
            Total Elapsed
          </dt>
          <dd className="mt-0.5 font-medium text-[var(--bh-text-primary)]">
            {elapsedLabel}
          </dd>
        </div>
      </dl>
    </section>
  );
}
