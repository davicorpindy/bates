import { useMemo, useRef, useState } from 'react';
import { useStaggerIn } from './motion.js';
import {
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileQuestion,
  HelpCircle,
  Inbox as InboxIcon,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { Priority } from '@bates/core';
import type { InboxItem } from '../api/client.js';
import { sortInboxItems } from './InboxBell.js';

export interface InboxViewProps {
  items: ReadonlyArray<InboxItem>;
  loading?: boolean | undefined;
  busyCardId?: string | null | undefined;
  batchBusy?: boolean | undefined;
  selectedCardId?: string | null | undefined;
  onSelectItem: (item: InboxItem) => void;
  onRefresh?: (() => void) | undefined;
  onReplyQuestion: (item: InboxItem, replyText: string) => Promise<void> | void;
  onApproveReview: (item: InboxItem) => Promise<void> | void;
  onRequestChanges: (item: InboxItem, note?: string) => Promise<void> | void;
  onApproveProposal: (item: InboxItem) => Promise<void> | void;
  onWithdrawProposal: (item: InboxItem) => Promise<void> | void;
  onApproveAllReviews: (items: ReadonlyArray<InboxItem>) => Promise<void> | void;
  onApproveAllProposals: (items: ReadonlyArray<InboxItem>) => Promise<void> | void;
  onApproveAll: (items: ReadonlyArray<InboxItem>) => Promise<void> | void;
}

const PRIORITY_TOKEN: Readonly<Record<Priority, { fg: string; bg: string }>> = {
  P0: { fg: 'var(--bh-priority-p0)', bg: 'var(--bh-priority-p0-bg)' },
  P1: { fg: 'var(--bh-priority-p1)', bg: 'var(--bh-priority-p1-bg)' },
  P2: { fg: 'var(--bh-priority-p2)', bg: 'var(--bh-priority-p2-bg)' },
};

function resolvePriorityToken(priority: Priority): { fg: string; bg: string } {
  switch (priority) {
    case 'P0':
      return PRIORITY_TOKEN.P0;
    case 'P1':
      return PRIORITY_TOKEN.P1;
    case 'P2':
      return PRIORITY_TOKEN.P2;
  }
}

function itemKey(item: InboxItem): string {
  return `${item.project_id}:${item.card_id}`;
}

export interface PartitionedInboxItems {
  ordered: InboxItem[];
  waiting: InboxItem[];
  review: InboxItem[];
  proposed: InboxItem[];
  approvable: InboxItem[];
}

/**
 * Sorts inbox items and partitions them into Waiting for You, Review, and Proposed sections.
 */
export function partitionInboxItems(items: ReadonlyArray<InboxItem>): PartitionedInboxItems {
  const ordered = sortInboxItems(items);
  const waiting: InboxItem[] = [];
  const review: InboxItem[] = [];
  const proposed: InboxItem[] = [];
  for (const item of ordered) {
    if (item.attention_type === 'waiting_for_human') {
      waiting.push(item);
    } else if (item.attention_type === 'review') {
      review.push(item);
    } else {
      proposed.push(item);
    }
  }
  return {
    ordered,
    waiting,
    review,
    proposed,
    approvable: [...review, ...proposed],
  };
}

/**
 * Returns the previous or next item when stepping through the ordered inbox list.
 */
export function stepInboxItem(
  orderedItems: ReadonlyArray<InboxItem>,
  selectedCardId: string | null | undefined,
  direction: 'prev' | 'next',
): InboxItem | null {
  if (orderedItems.length === 0) {
    return null;
  }
  const selectedIndex = selectedCardId
    ? orderedItems.findIndex((item) => item.card_id === selectedCardId)
    : -1;
  let nextIdx: number;
  if (selectedIndex === -1) {
    nextIdx = direction === 'next' ? 0 : orderedItems.length - 1;
  } else {
    const delta = direction === 'next' ? 1 : -1;
    nextIdx = (selectedIndex + delta + orderedItems.length) % orderedItems.length;
  }
  return orderedItems[nextIdx] ?? null;
}

export function InboxView({
  items,
  loading = false,
  busyCardId = null,
  batchBusy = false,
  selectedCardId = null,
  onSelectItem,
  onRefresh,
  onReplyQuestion,
  onApproveReview,
  onRequestChanges,
  onApproveProposal,
  onWithdrawProposal,
  onApproveAllReviews,
  onApproveAllProposals,
  onApproveAll,
}: InboxViewProps) {
  const rootRef = useRef<HTMLElement | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openChangeKey, setOpenChangeKey] = useState<string | null>(null);
  const [changeNote, setChangeNote] = useState('');

  const {
    ordered: orderedItems,
    waiting: waitingItems,
    review: reviewItems,
    proposed: proposedItems,
    approvable: approvableItems,
  } = useMemo(() => partitionInboxItems(items), [items]);

  const selectedIndex = useMemo(
    () =>
      selectedCardId
        ? orderedItems.findIndex((item) => item.card_id === selectedCardId)
        : -1,
    [orderedItems, selectedCardId],
  );

  const stepTo = (direction: 'prev' | 'next') => {
    const target = stepInboxItem(orderedItems, selectedCardId, direction);
    if (target) {
      onSelectItem(target);
    }
  };

  useStaggerIn(rootRef, '[data-motion-item="true"]', { fromY: 6, staggerMs: 22, duration: 240 }, orderedItems.length);

  return (
    <section
      ref={rootRef}
      aria-label="Cross-board Inbox"
      data-testid="inbox-view"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bh-bg-canvas)]"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <InboxIcon
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-[var(--bh-state-doing)]"
            />
            <h1 className="text-sm font-semibold text-[var(--bh-text-primary)]">
              Inbox
            </h1>
          </div>
          <span
            className="text-xs text-[var(--bh-text-muted)] tabular-nums"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {String(waitingItems.length)} waiting · {String(reviewItems.length)} review ·{' '}
            {String(proposedItems.length)} proposed
          </span>
        </div>

        <div
          className="flex flex-wrap items-center gap-2 text-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <div className="inline-flex items-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)]">
            <button
              type="button"
              data-testid="inbox-step-prev"
              disabled={orderedItems.length === 0}
              onClick={() => stepTo('prev')}
              title="Open previous inbox card"
              className="bh-touch-target inline-flex items-center gap-1 px-2 py-1 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-45"
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Prev</span>
            </button>
            <span className="border-x border-[var(--bh-border-hairline)] px-2 py-1 text-[11px] text-[var(--bh-text-muted)] tabular-nums">
              {orderedItems.length === 0
                ? '0/0'
                : `${String(selectedIndex >= 0 ? selectedIndex + 1 : 0)}/${String(orderedItems.length)}`}
            </span>
            <button
              type="button"
              data-testid="inbox-step-next"
              disabled={orderedItems.length === 0}
              onClick={() => stepTo('next')}
              title="Open next inbox card"
              className="bh-touch-target inline-flex items-center gap-1 px-2 py-1 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-45"
            >
              <span>Next</span>
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          {approvableItems.length > 0 && (
            <button
              type="button"
              data-testid="inbox-approve-all-button"
              disabled={batchBusy}
              onClick={() => void onApproveAll(approvableItems)}
              className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 rounded border border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] px-3 py-1 font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <CheckCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>
                {batchBusy
                  ? 'Approving...'
                  : `Approve All (${String(approvableItems.length)})`}
              </span>
            </button>
          )}

          {onRefresh && (
            <button
              type="button"
              data-testid="inbox-refresh-button"
              onClick={onRefresh}
              aria-label="Refresh inbox"
              className="bh-touch-target inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {orderedItems.length === 0 ? (
          <div
            data-testid="inbox-empty-state"
            className="mx-auto mt-12 max-w-md rounded-lg border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-8 text-center"
          >
            <InboxIcon
              aria-hidden="true"
              className="mx-auto mb-3 h-8 w-8 text-[var(--bh-text-muted)]"
            />
            <p className="text-sm font-medium text-[var(--bh-text-primary)]">
              All clear across registered boards.
            </p>
            <p className="mt-1 text-xs text-[var(--bh-text-muted)]">
              Questions, review gates, and new proposals will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-6">
            {/* Waiting for You */}
            <section data-testid="inbox-section-waiting" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--bh-state-ask)]">
                  <HelpCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>Waiting for You</span>
                  <span className="rounded-full border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] font-bold text-[var(--bh-text-primary)] tabular-nums">
                    {String(waitingItems.length)}
                  </span>
                </h2>
              </div>

              {waitingItems.length === 0 ? (
                <p className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2.5 text-xs text-[var(--bh-text-muted)]">
                  No agents waiting for input.
                </p>
              ) : (
                <div className="space-y-2">
                  {waitingItems.map((item) => {
                    const key = itemKey(item);
                    const cardLabel = item.display_id ?? item.card_id;
                    const priorityStyle = resolvePriorityToken(item.priority);
                    const draft = replyDrafts[key] ?? '';
                    const isBusy = busyCardId === item.card_id || batchBusy;
                    const isSelected = selectedCardId === item.card_id;
                    return (
                      <article
                        key={key}
                        data-motion-item="true"
                        data-testid={`inbox-card-${item.card_id}`}
                        onClick={() => onSelectItem(item)}
                        className={`cursor-pointer rounded-md border bg-[var(--bh-bg-surface)] p-3 transition-colors hover:bg-[var(--bh-surface-hover)] ${
                          isSelected
                            ? 'border-[var(--bh-border-active)] ring-1 ring-[var(--bh-border-active)]'
                            : 'border-[var(--bh-border-hairline)]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                color: priorityStyle.fg,
                                backgroundColor: priorityStyle.bg,
                              }}
                            >
                              {item.priority}
                            </span>
                            <span
                              className="text-[var(--bh-text-muted)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                            >
                              {item.project_name} · {cardLabel}
                            </span>
                            {item.asked_by && (
                              <span className="text-[11px] text-[var(--bh-text-muted)]">
                                asked by {item.asked_by}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="mt-1.5 text-sm font-medium text-[var(--bh-text-primary)]">
                          {item.title}
                        </div>
                        {item.question_text && (
                          <p
                            className="mt-1.5 rounded border px-2.5 py-1.5 text-xs"
                            style={{
                              borderColor:
                                'color-mix(in srgb, var(--bh-state-ask) 40%, transparent)',
                              backgroundColor:
                                'color-mix(in srgb, var(--bh-state-ask) 10%, var(--bh-bg-canvas))',
                              color: 'var(--bh-state-ask)',
                            }}
                          >
                            “{item.question_text}”
                          </p>
                        )}
                        <form
                          onClick={(e) => e.stopPropagation()}
                          onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = draft.trim();
                            if (!trimmed || isBusy) return;
                            void Promise.resolve(onReplyQuestion(item, trimmed)).then(() => {
                              setReplyDrafts((prev) => ({ ...prev, [key]: '' }));
                            });
                          }}
                          className="mt-2.5 flex flex-wrap items-center gap-2"
                        >
                          <input
                            type="text"
                            value={draft}
                            disabled={isBusy}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            placeholder="Reply to unblock agent..."
                            aria-label={`Reply to ${cardLabel}`}
                            className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-border-active)]"
                          />
                          <button
                            type="submit"
                            data-testid={`inbox-reply-${item.card_id}`}
                            disabled={isBusy || draft.trim().length === 0}
                            className="bh-touch-target inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-3 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            <Send aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                            <span>Reply</span>
                          </button>
                        </form>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Review */}
            <section data-testid="inbox-section-review" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--bh-state-review)]">
                  <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>Review</span>
                  <span className="rounded-full border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] font-bold text-[var(--bh-text-primary)] tabular-nums">
                    {String(reviewItems.length)}
                  </span>
                </h2>
                {reviewItems.length > 0 && (
                  <button
                    type="button"
                    data-testid="inbox-approve-all-review"
                    disabled={batchBusy}
                    onClick={() => void onApproveAllReviews(reviewItems)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)] disabled:opacity-50"
                  >
                    <CheckCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    <span>Approve All Review ({String(reviewItems.length)})</span>
                  </button>
                )}
              </div>

              {reviewItems.length === 0 ? (
                <p className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2.5 text-xs text-[var(--bh-text-muted)]">
                  No cards awaiting human review.
                </p>
              ) : (
                <div className="space-y-2">
                  {reviewItems.map((item) => {
                    const key = itemKey(item);
                    const cardLabel = item.display_id ?? item.card_id;
                    const priorityStyle = resolvePriorityToken(item.priority);
                    const isBusy = busyCardId === item.card_id || batchBusy;
                    const isSelected = selectedCardId === item.card_id;
                    const showChangesForm = openChangeKey === key;
                    return (
                      <article
                        key={key}
                        data-motion-item="true"
                        data-testid={`inbox-card-${item.card_id}`}
                        onClick={() => onSelectItem(item)}
                        className={`cursor-pointer rounded-md border bg-[var(--bh-bg-surface)] p-3 transition-colors hover:bg-[var(--bh-surface-hover)] ${
                          isSelected
                            ? 'border-[var(--bh-border-active)] ring-1 ring-[var(--bh-border-active)]'
                            : 'border-[var(--bh-border-hairline)]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  color: priorityStyle.fg,
                                  backgroundColor: priorityStyle.bg,
                                }}
                              >
                                {item.priority}
                              </span>
                              <span
                                className="text-[var(--bh-text-muted)]"
                                style={{ fontFamily: 'var(--bh-font-mono)' }}
                              >
                                {item.project_name} · {cardLabel}
                              </span>
                              <span className="text-[11px] text-[var(--bh-text-muted)]">
                                {item.active_lease_agent_id
                                  ? `Leased to ${item.active_lease_agent_id} · agent closes out`
                                  : 'Unleased · moves to Done'}
                              </span>
                            </div>
                            <div className="mt-1 text-sm font-medium text-[var(--bh-text-primary)]">
                              {item.title}
                            </div>
                          </div>

                          <div
                            className="flex shrink-0 flex-wrap items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              data-testid={`inbox-approve-${item.card_id}`}
                              disabled={isBusy}
                              onClick={() => void onApproveReview(item)}
                              className="bh-touch-target inline-flex items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)] disabled:opacity-50"
                            >
                              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              <span>{isBusy ? 'Working...' : 'Approve'}</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`inbox-request-changes-${item.card_id}`}
                              disabled={isBusy}
                              onClick={() => {
                                setOpenChangeKey((prev) => (prev === key ? null : key));
                                setChangeNote('');
                              }}
                              className="bh-touch-target inline-flex items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-blocked)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_24%,transparent)] disabled:opacity-50"
                            >
                              <XCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              <span>Request Changes</span>
                            </button>
                          </div>
                        </div>

                        {showChangesForm && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="mt-2.5 flex flex-wrap items-center gap-2 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-canvas)] p-2"
                          >
                            <input
                              type="text"
                              value={changeNote}
                              disabled={isBusy}
                              onChange={(e) => setChangeNote(e.target.value)}
                              placeholder="Requested changes note (optional)..."
                              aria-label={`Requested changes for ${cardLabel}`}
                              className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-state-blocked)]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setOpenChangeKey(null);
                                setChangeNote('');
                              }}
                              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              data-testid={`inbox-confirm-changes-${item.card_id}`}
                              disabled={isBusy}
                              onClick={() => {
                                const trimmed = changeNote.trim();
                                setOpenChangeKey(null);
                                setChangeNote('');
                                void onRequestChanges(
                                  item,
                                  trimmed.length > 0 ? trimmed : undefined,
                                );
                              }}
                              className="rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_20%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-blocked)] hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_30%,transparent)] disabled:opacity-50"
                            >
                              Send Changes
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Proposed */}
            <section data-testid="inbox-section-proposed" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--bh-dept-sound)]">
                  <FileQuestion aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>Proposed</span>
                  <span className="rounded-full border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] font-bold text-[var(--bh-text-primary)] tabular-nums">
                    {String(proposedItems.length)}
                  </span>
                </h2>
                {proposedItems.length > 0 && (
                  <button
                    type="button"
                    data-testid="inbox-approve-all-proposed"
                    disabled={batchBusy}
                    onClick={() => void onApproveAllProposals(proposedItems)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)] disabled:opacity-50"
                  >
                    <CheckCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    <span>Approve All Proposed ({String(proposedItems.length)})</span>
                  </button>
                )}
              </div>

              {proposedItems.length === 0 ? (
                <p className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2.5 text-xs text-[var(--bh-text-muted)]">
                  No proposed cards awaiting approval.
                </p>
              ) : (
                <div className="space-y-2">
                  {proposedItems.map((item) => {
                    const key = itemKey(item);
                    const cardLabel = item.display_id ?? item.card_id;
                    const priorityStyle = resolvePriorityToken(item.priority);
                    const isBusy = busyCardId === item.card_id || batchBusy;
                    const isSelected = selectedCardId === item.card_id;
                    return (
                      <article
                        key={key}
                        data-motion-item="true"
                        data-testid={`inbox-card-${item.card_id}`}
                        onClick={() => onSelectItem(item)}
                        className={`cursor-pointer rounded-md border bg-[var(--bh-bg-surface)] p-3 transition-colors hover:bg-[var(--bh-surface-hover)] ${
                          isSelected
                            ? 'border-[var(--bh-border-active)] ring-1 ring-[var(--bh-border-active)]'
                            : 'border-[var(--bh-border-hairline)]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  color: priorityStyle.fg,
                                  backgroundColor: priorityStyle.bg,
                                }}
                              >
                                {item.priority}
                              </span>
                              <span
                                className="text-[var(--bh-text-muted)]"
                                style={{ fontFamily: 'var(--bh-font-mono)' }}
                              >
                                {item.project_name} · {cardLabel}
                              </span>
                              {item.started_by && (
                                <span className="text-[11px] text-[var(--bh-text-muted)]">
                                  by {item.started_by}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 text-sm font-medium text-[var(--bh-text-primary)]">
                              {item.title}
                            </div>
                          </div>

                          <div
                            className="flex shrink-0 flex-wrap items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              data-testid={`inbox-approve-${item.card_id}`}
                              disabled={isBusy}
                              onClick={() => void onApproveProposal(item)}
                              className="bh-touch-target inline-flex items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-todo)_24%,transparent)] disabled:opacity-50"
                            >
                              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              <span>{isBusy ? 'Working...' : 'Approve'}</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`inbox-withdraw-${item.card_id}`}
                              disabled={isBusy}
                              onClick={() => void onWithdrawProposal(item)}
                              className="bh-touch-target inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-state-blocked)] hover:text-[var(--bh-state-blocked)] disabled:opacity-50"
                            >
                              <Trash2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                              <span>Withdraw</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
