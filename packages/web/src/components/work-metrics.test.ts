import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CardCompletionSummaryPanel,
  WorkMetricsBadge,
  computeAggregateWorkMetrics,
  formatDurationCompact,
} from './WorkMetricsBadge.js';

describe('formatDurationCompact', () => {
  it('formats zero, sub-minute, minutes, hours, and days cleanly', () => {
    expect(formatDurationCompact(0)).toBe('0s');
    expect(formatDurationCompact(500)).toBe('<1m');
    expect(formatDurationCompact(45_000)).toBe('<1m');
    expect(formatDurationCompact(60_000)).toBe('1m');
    expect(formatDurationCompact(12 * 60_000)).toBe('12m');
    expect(formatDurationCompact(3_600_000)).toBe('1h');
    expect(formatDurationCompact(3_600_000 + 14 * 60_000)).toBe('1h 14m');
    expect(formatDurationCompact(86_400_000)).toBe('1d');
    expect(formatDurationCompact(2 * 86_400_000 + 3 * 3_600_000)).toBe('2d 3h');
  });

  it('returns em-dash for null, undefined, negative, and non-finite inputs', () => {
    expect(formatDurationCompact(null)).toBe('—');
    expect(formatDurationCompact(undefined)).toBe('—');
    expect(formatDurationCompact(-1)).toBe('—');
    expect(formatDurationCompact(-60_000)).toBe('—');
    expect(formatDurationCompact(Number.NaN)).toBe('—');
    expect(formatDurationCompact(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('computeAggregateWorkMetrics', () => {
  it('returns zero totals for an empty card list', () => {
    expect(computeAggregateWorkMetrics([])).toEqual({
      card_count: 0,
      timed_card_count: 0,
      total_elapsed_ms: 0,
      total_active_work_ms: 0,
      total_waiting_ms: 0,
    });
  });

  it('sums elapsed, active_work, and waiting durations and tracks timed_card_count', () => {
    const summary = computeAggregateWorkMetrics([
      {
        elapsed_ms: 900_000,
        active_work_ms: 720_000,
        waiting_ms: 180_000,
        started_at: '2026-12-14T10:00:00.000Z',
      },
      {
        elapsed_ms: 0,
        active_work_ms: 0,
        waiting_ms: 0,
        started_at: '2026-12-14T11:00:00.000Z',
      },
      {
        elapsed_ms: null,
        active_work_ms: 0,
        waiting_ms: 0,
        started_at: null,
      },
      {
        elapsed_ms: -50,
        active_work_ms: 120_000,
        waiting_ms: Number.NaN,
      },
    ]);

    expect(summary).toEqual({
      card_count: 4,
      timed_card_count: 3,
      total_elapsed_ms: 900_000,
      total_active_work_ms: 840_000,
      total_waiting_ms: 180_000,
    });
  });
});

describe('WorkMetricsBadge', () => {
  it('omits output when card has no recorded work metrics unless showEmpty is set', () => {
    const emptyMarkup = renderToStaticMarkup(
      createElement(WorkMetricsBadge, {
        card: { elapsed_ms: null, active_work_ms: 0, waiting_ms: 0 },
      }),
    );
    expect(emptyMarkup).toBe('');

    const forcedMarkup = renderToStaticMarkup(
      createElement(WorkMetricsBadge, {
        card: { elapsed_ms: null, active_work_ms: 0, waiting_ms: 0 },
        showEmpty: true,
      }),
    );
    expect(forcedMarkup).toContain('data-testid="work-metrics-badge"');
    expect(forcedMarkup).toContain('0s');
    expect(forcedMarkup).toContain('—');
  });

  it('renders active vs elapsed times and waiting subtitle + tooltip when waiting_ms > 0', () => {
    const markup = renderToStaticMarkup(
      createElement(WorkMetricsBadge, {
        card: {
          active_work_ms: 42 * 60_000,
          elapsed_ms: 60 * 60_000,
          waiting_ms: 18 * 60_000,
        },
      }),
    );

    expect(markup).toContain('active 42m');
    expect(markup).toContain('elapsed 1h');
    expect(markup).toContain('data-testid="work-metrics-waiting"');
    expect(markup).toContain('wait 18m');
    expect(markup).toContain(
      'Active agent work: 42m · Elapsed wall-clock: 1h · Waiting / paused: 18m',
    );
  });

  it('omits waiting chip when waiting_ms is 0 and supports compact mode', () => {
    const markup = renderToStaticMarkup(
      createElement(WorkMetricsBadge, {
        compact: true,
        activeWorkMs: 74 * 60_000,
        elapsedMs: 74 * 60_000,
        waitingMs: 0,
      }),
    );

    expect(markup).toContain('>1h 14m<');
    expect(markup).not.toContain('active ');
    expect(markup).not.toContain('elapsed ');
    expect(markup).not.toContain('data-testid="work-metrics-waiting"');
  });
});

describe('CardCompletionSummaryPanel', () => {
  it('renders completion_summary and all 5 timing stat cells when provided', () => {
    const markup = renderToStaticMarkup(
      createElement(CardCompletionSummaryPanel, {
        card: {
          completion_summary:
            'Implemented WorkMetricsBadge and integrated ReleaseTrain work-hours totals.',
          started_at: '2026-12-14T10:15:00.000Z',
          completed_at: '2026-12-14T11:30:00.000Z',
          active_work_ms: 52 * 60_000,
          waiting_ms: 23 * 60_000,
          elapsed_ms: 75 * 60_000,
        },
      }),
    );

    expect(markup).toContain('data-testid="card-completion-summary-panel"');
    expect(markup).toContain('data-testid="card-completion-summary-text"');
    expect(markup).toContain(
      'Implemented WorkMetricsBadge and integrated ReleaseTrain work-hours totals.',
    );
    expect(markup).toContain('Started');
    expect(markup).toContain('2026-12-14 10:15 UTC');
    expect(markup).toContain('Completed');
    expect(markup).toContain('2026-12-14 11:30 UTC');
    expect(markup).toContain('Active Agent Time');
    expect(markup).toContain('52m');
    expect(markup).toContain('Waiting / Input Pauses');
    expect(markup).toContain('23m');
    expect(markup).toContain('Total Elapsed');
    expect(markup).toContain('1h 15m');
  });

  it('omits completion_summary block when empty and renders em-dashes for missing fields', () => {
    const markup = renderToStaticMarkup(
      createElement(CardCompletionSummaryPanel, {
        card: {
          completion_summary: '   ',
          started_at: null,
          completed_at: null,
          elapsed_ms: null,
        },
      }),
    );

    expect(markup).toContain('data-testid="card-completion-summary-panel"');
    expect(markup).not.toContain('data-testid="card-completion-summary-text"');
    expect(markup).toContain('Started');
    expect(markup).toContain('Completed');
    expect(markup).toContain('Active Agent Time');
    expect(markup).toContain('Waiting / Input Pauses');
    expect(markup).toContain('Total Elapsed');
    expect(markup).toContain('—');
  });
});
