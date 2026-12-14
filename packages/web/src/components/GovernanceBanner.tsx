import type { DecisionStatus, PendingDecisionSummary } from '@bureauhaus/core';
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

  const accentHex = hasConflict ? '#e05252' : '#e0a63e';
  const borderColor = hasConflict
    ? 'rgba(224, 82, 82, 0.65)'
    : 'rgba(224, 166, 62, 0.55)';
  const containerBg = hasConflict
    ? 'linear-gradient(90deg, rgba(224, 82, 82, 0.16) 0%, rgba(17, 19, 24, 0.96) 55%)'
    : 'linear-gradient(90deg, rgba(224, 166, 62, 0.14) 0%, rgba(17, 19, 24, 0.96) 55%)';
  const pillBg = hasConflict
    ? 'rgba(224, 82, 82, 0.16)'
    : 'rgba(224, 166, 62, 0.14)';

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
            className="flex items-center gap-2 rounded border px-2 py-1 text-[11px] font-semibold uppercase tracking-wide"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              borderColor,
              backgroundColor: pillBg,
              color: accentHex,
            }}
          >
            {hasConflict ? (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{hasConflict ? 'Conflict Gate' : 'Approval Gate'}</span>
            <span className="tabular-nums opacity-90">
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
              className="mt-1 flex flex-wrap items-center gap-2 text-[11px]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {previewItems.map((item) => {
                const isConflict = item.status === 'conflict';
                const itemAccent = isConflict ? '#e05252' : '#e0a63e';
                const itemBorder = isConflict
                  ? 'rgba(224, 82, 82, 0.45)'
                  : 'rgba(224, 166, 62, 0.4)';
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
                    className="inline-flex max-w-full items-center gap-1.5 rounded border bg-[var(--bh-bg-canvas)] px-2 py-0.5"
                    style={{ borderColor: itemBorder }}
                  >
                    <span
                      className="shrink-0 text-[9px] font-semibold uppercase"
                      style={{ color: itemAccent }}
                    >
                      {isConflict ? 'CONFLICT' : 'PROPOSED'}
                    </span>
                    <span className="shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1 py-0.5 text-[9px] uppercase text-[var(--bh-text-secondary)]">
                      {formatScopeLabel(item)}
                    </span>
                    <span className="truncate text-[var(--bh-text-primary)]">
                      {item.title}
                    </span>
                    {isConflict && (
                      <>
                        <Lock
                          aria-hidden="true"
                          className="h-3 w-3 shrink-0 text-[#e05252]"
                        />
                        <button
                          type="button"
                          onClick={onOpenDecisions}
                          data-governance-resolve-conflict={item.id}
                          aria-label={`Resolve conflict for ${item.title}`}
                          className="ml-1 inline-flex shrink-0 items-center gap-1 rounded border border-[rgba(224,82,82,0.5)] bg-[rgba(224,82,82,0.14)] px-1.5 py-0.5 text-[10px] font-medium text-[#e05252] transition-colors hover:bg-[rgba(224,82,82,0.24)]"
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
                        className="ml-1 inline-flex shrink-0 items-center gap-1 rounded border border-[rgba(43,179,163,0.5)] bg-[rgba(43,179,163,0.14)] px-1.5 py-0.5 text-[10px] font-medium text-[#2bb3a3] transition-colors hover:bg-[rgba(43,179,163,0.24)] disabled:opacity-50"
                        title={`Approve ${item.title}`}
                      >
                        <Check className="h-2.5 w-2.5" />
                        {isApproving ? 'Approving…' : 'Approve'}
                      </button>
                    )}
                  </div>
                );
              })}

              {overflowCount > 0 && (
                <span className="text-[10px] text-[var(--bh-text-secondary)] tabular-nums">
                  +{String(overflowCount)} more
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenDecisions}
          className="inline-flex shrink-0 items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold transition-colors"
          style={{
            fontFamily: 'var(--bh-font-mono)',
            borderColor,
            backgroundColor: pillBg,
            color: accentHex,
          }}
        >
          {hasConflict ? (
            <ShieldAlert className="h-3.5 w-3.5" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5" />
          )}
          Review &amp; Approve Decisions
        </button>
      </div>
    </div>
  );
}
