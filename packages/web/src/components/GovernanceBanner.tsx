import type { DecisionStatus, PendingDecisionSummary } from '@bates/core';
import { AlertTriangle, Check, Lock, ShieldAlert } from 'lucide-react';

export type GovernanceDecisionItem = Pick<
  PendingDecisionSummary,
  'id' | 'title' | 'scope' | 'scope_target' | 'status' | 'rule_kind' | 'rule_key'
> & {
  version?: number | undefined;
};

export interface PendingDecisionCounts {
  total: number;
  proposed: number;
  conflict: number;
}

export interface GovernanceBannerProps {
  decisions: ReadonlyArray<GovernanceDecisionItem>;
  onOpenDecisions: () => void;
  onQuickApprove?: ((id: string, version: number) => void) | undefined;
  approvingId?: string | null | undefined;
}

function isPendingStatus(status: DecisionStatus): boolean {
  return status === 'proposed' || status === 'conflict';
}

/**
 * Return pending (`proposed` and `conflict`) decisions ordered with
 * `conflict` items first, preserving relative order within each bucket.
 */
export function getPendingDecisions<T extends Pick<PendingDecisionSummary, 'status'>>(
  decisions: ReadonlyArray<T>,
): T[] {
  const conflicts: T[] = [];
  const proposed: T[] = [];

  for (const decision of decisions) {
    if (decision.status === 'conflict') {
      conflicts.push(decision);
    } else if (decision.status === 'proposed') {
      proposed.push(decision);
    }
  }

  return [...conflicts, ...proposed];
}

/**
 * Count unresolved governance decisions broken down by `proposed` and `conflict`.
 */
export function countPendingDecisions(
  decisions: ReadonlyArray<Pick<PendingDecisionSummary, 'status'>>,
): PendingDecisionCounts {
  let proposed = 0;
  let conflict = 0;

  for (const decision of decisions) {
    if (decision.status === 'conflict') {
      conflict += 1;
    } else if (decision.status === 'proposed') {
      proposed += 1;
    }
  }

  return {
    total: proposed + conflict,
    proposed,
    conflict,
  };
}

/**
 * Format an operator-facing toast alert string for live SSE `decision.*` events.
 */
export function formatDecisionAlertToast(
  eventType: string,
  decisionTitle?: string | null,
): string {
  const trimmedTitle = decisionTitle?.trim() ?? '';
  const quotedTitle = trimmedTitle.length > 0 ? `"${trimmedTitle}"` : null;

  if (eventType === 'decision.conflict') {
    return quotedTitle
      ? `Governance conflict detected: ${quotedTitle} — resolve in Decisions to unblock card claims`
      : 'Governance conflict detected — resolve in Decisions to unblock card claims';
  }

  if (eventType === 'decision.proposed') {
    return quotedTitle
      ? `Governance decision proposed: ${quotedTitle} — card claiming is gated until approved`
      : 'New governance decision proposed — card claiming is gated until approved';
  }

  if (eventType === 'decision.approved') {
    return quotedTitle
      ? `Governance decision approved: ${quotedTitle}`
      : 'Governance decision approved';
  }

  if (eventType === 'decision.retired') {
    return quotedTitle
      ? `Governance decision retired: ${quotedTitle}`
      : 'Governance decision retired';
  }

  return quotedTitle
    ? `Governance update (${eventType}): ${quotedTitle}`
    : `Governance update (${eventType})`;
}

function formatScopeLabel(
  item: Pick<GovernanceDecisionItem, 'scope' | 'scope_target'>,
): string {
  const target = item.scope_target?.trim() ?? '';
  return target.length > 0 ? `${item.scope}:${target}` : item.scope;
}

export function GovernanceBanner({
  decisions,
  onOpenDecisions,
  onQuickApprove,
  approvingId = null,
}: GovernanceBannerProps) {
  const pending = getPendingDecisions(decisions).filter((item) =>
    isPendingStatus(item.status),
  );
  const counts = countPendingDecisions(pending);

  if (counts.total === 0) {
    return null;
  }

  const hasConflict = counts.conflict > 0;
  const severity = hasConflict ? 'conflict' : 'proposed';
  const previewItems = pending.slice(0, 2);
  const overflowCount = Math.max(0, pending.length - previewItems.length);

  const accentColor = hasConflict ? 'var(--bh-priority-p0)' : 'var(--bh-priority-p1)';
  const pillBg = hasConflict ? 'var(--bh-priority-p0-bg)' : 'var(--bh-priority-p1-bg)';
  const borderColor = `color-mix(in srgb, ${accentColor} 55%, var(--bh-border-hairline))`;
  const containerBg = `linear-gradient(90deg, color-mix(in srgb, ${accentColor} 14%, var(--bh-bg-surface)) 0%, var(--bh-bg-surface) 60%)`;

  const noun = counts.total === 1 ? 'Decision' : 'Decisions';
  const breakdownParts: string[] = [];
  if (counts.conflict > 0) {
    breakdownParts.push(`${String(counts.conflict)} conflict`);
  }
  if (counts.proposed > 0) {
    breakdownParts.push(`${String(counts.proposed)} proposed`);
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-label="Governance decision gate alert"
      data-governance-severity={severity}
      data-pending-count={counts.total}
      data-conflict-count={counts.conflict}
      data-proposed-count={counts.proposed}
      className="border-b px-4 py-2.5 text-[var(--bh-text-primary)]"
      style={{
        borderColor,
        background: containerBg,
        backgroundColor: 'var(--bh-bg-surface)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <div
            className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              borderColor,
              backgroundColor: pillBg,
              color: accentColor,
            }}
          >
            {hasConflict ? (
              <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{hasConflict ? 'Conflict Gate' : 'Approval Gate'}</span>
            <span className="tabular-nums">
              [{breakdownParts.join(' · ')}]
            </span>
          </div>

          <div className="min-w-0">
            <p
              className="text-xs font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {String(counts.total)} Governance {noun} Awaiting Approval — Card claiming
              is gated until resolved
            </p>

            <div
              className="mt-1.5 flex flex-wrap items-center gap-2 text-xs"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {previewItems.map((item) => {
                const isConflict = item.status === 'conflict';
                const itemAccent = isConflict
                  ? 'var(--bh-priority-p0)'
                  : 'var(--bh-priority-p1)';
                const itemBorder = `color-mix(in srgb, ${itemAccent} 45%, var(--bh-border-hairline))`;
                const itemVersion = item.version;
                const canQuickApprove =
                  onQuickApprove !== undefined &&
                  item.status === 'proposed' &&
                  typeof itemVersion === 'number';
                const isApproving = approvingId === item.id;

                return (
                  <div
                    key={item.id}
                    data-governance-preview-id={item.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded border bg-[var(--bh-bg-canvas)] px-2 py-1"
                    style={{ borderColor: itemBorder }}
                  >
                    <span
                      className="shrink-0 whitespace-nowrap text-xs font-semibold uppercase"
                      style={{ color: itemAccent }}
                    >
                      {isConflict ? 'CONFLICT' : 'PROPOSED'}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-xs uppercase text-[var(--bh-text-secondary)]">
                      {formatScopeLabel(item)}
                    </span>
                    <span className="truncate text-xs text-[var(--bh-text-primary)]">
                      {item.title}
                    </span>
                    {isConflict && (
                      <>
                        <Lock
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--bh-priority-p0)' }}
                        />
                        <button
                          type="button"
                          onClick={onOpenDecisions}
                          data-governance-resolve-conflict={item.id}
                          aria-label={`Resolve conflict for ${item.title}`}
                          className="bh-touch-target ml-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium transition-colors hover:bg-[var(--bh-surface-hover)]"
                          style={{
                            borderColor:
                              'color-mix(in srgb, var(--bh-priority-p0) 50%, var(--bh-border-hairline))',
                            backgroundColor: 'var(--bh-priority-p0-bg)',
                            color: 'var(--bh-priority-p0)',
                          }}
                          title={`Resolve conflict for ${item.title}`}
                        >
                          Resolve Conflict
                        </button>
                      </>
                    )}
                    {canQuickApprove && (
                      <button
                        type="button"
                        disabled={isApproving}
                        onClick={() => onQuickApprove(item.id, itemVersion)}
                        data-governance-quick-approve={item.id}
                        aria-label={`Approve ${item.title}`}
                        className="bh-touch-target ml-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                        style={{
                          borderColor:
                            'color-mix(in srgb, var(--bh-dept-core) 50%, var(--bh-border-hairline))',
                          backgroundColor:
                            'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                          color: 'var(--bh-dept-core)',
                        }}
                        title={`Approve ${item.title}`}
                      >
                        <Check aria-hidden="true" className="h-3 w-3 shrink-0" />
                        {isApproving ? 'Approving…' : 'Approve'}
                      </button>
                    )}
                  </div>
                );
              })}

              {overflowCount > 0 && (
                <span className="shrink-0 whitespace-nowrap text-xs text-[var(--bh-text-secondary)] tabular-nums">
                  +{String(overflowCount)} more
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenDecisions}
          className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bh-surface-hover)]"
          style={{
            fontFamily: 'var(--bh-font-mono)',
            borderColor,
            backgroundColor: pillBg,
            color: accentColor,
          }}
        >
          {hasConflict ? (
            <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          )}
          Review &amp; Approve Decisions
        </button>
      </div>
    </div>
  );
}
