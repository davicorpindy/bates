import { useEffect, useMemo, useRef, useState } from 'react';
import { usePopoverIn } from './motion.js';
import { Bell, CheckCircle2, FileQuestion, HelpCircle, RefreshCw } from 'lucide-react';
import type { InboxAttentionType, InboxItem } from '../api/client.js';

export interface InboxBellProps {
  items: ReadonlyArray<InboxItem>;
  loading?: boolean | undefined;
  initialOpen?: boolean | undefined;
  onSelectItem: (item: InboxItem) => void;
  onOpenInboxView?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
}

const ATTENTION_PRIORITY: Readonly<Record<InboxAttentionType, number>> = {
  waiting_for_human: 0,
  review: 1,
  proposed: 2,
};

const ATTENTION_BADGE: Readonly<
  Record<InboxAttentionType, { label: string; color: string; bg: string; border: string }>
> = {
  waiting_for_human: {
    label: 'Waiting for you',
    color: 'var(--bh-state-ask)',
    bg: 'color-mix(in srgb, var(--bh-state-ask) 14%, var(--bh-bg-surface))',
    border: 'color-mix(in srgb, var(--bh-state-ask) 45%, transparent)',
  },
  review: {
    label: 'Review',
    color: 'var(--bh-state-review)',
    bg: 'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-surface))',
    border: 'color-mix(in srgb, var(--bh-state-review) 45%, transparent)',
  },
  proposed: {
    label: 'Proposed',
    color: 'var(--bh-dept-sound)',
    bg: 'color-mix(in srgb, var(--bh-dept-sound) 14%, var(--bh-bg-surface))',
    border: 'color-mix(in srgb, var(--bh-dept-sound) 45%, transparent)',
  },
};

/**
 * Pins `waiting_for_human` questions at top, followed by `review` and `proposed` items.
 */
export function sortInboxItems(items: ReadonlyArray<InboxItem>): InboxItem[] {
  return [...items].sort((a, b) => {
    const tierDiff =
      ATTENTION_PRIORITY[a.attention_type] - ATTENTION_PRIORITY[b.attention_type];
    if (tierDiff !== 0) {
      return tierDiff;
    }
    const aTime = a.asked_at ?? a.updated_at;
    const bTime = b.asked_at ?? b.updated_at;
    return bTime.localeCompare(aTime);
  });
}

export function InboxBell({
  items,
  loading = false,
  initialOpen = false,
  onSelectItem,
  onOpenInboxView,
  onRefresh,
}: InboxBellProps) {
  const [open, setOpen] = useState(initialOpen);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  usePopoverIn(popoverRef, open, { fromY: -6, fromScale: 0.97, duration: 160 });

  const sortedItems = useMemo(() => sortInboxItems(items), [items]);
  const waitingCount = useMemo(
    () => sortedItems.filter((item) => item.attention_type === 'waiting_for_human').length,
    [sortedItems],
  );
  const reviewCount = useMemo(
    () => sortedItems.filter((item) => item.attention_type === 'review').length,
    [sortedItems],
  );
  const proposedCount = useMemo(
    () => sortedItems.filter((item) => item.attention_type === 'proposed').length,
    [sortedItems],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const hasWaiting = waitingCount > 0;
  const hasItems = sortedItems.length > 0;
  const triggerAccent = hasWaiting ? 'var(--bh-state-ask)' : 'var(--bh-state-review)';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="inbox-bell-button"
        aria-label={`Cross-board inbox (${String(sortedItems.length)} items)`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`bh-touch-target relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-xs transition-colors ${
          hasItems
            ? 'hover:bg-[var(--bh-surface-hover)]'
            : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
        }`}
        style={
          hasItems
            ? {
                borderColor: `color-mix(in srgb, ${triggerAccent} 50%, var(--bh-border-hairline))`,
                backgroundColor: `color-mix(in srgb, ${triggerAccent} 14%, var(--bh-bg-surface))`,
                color: triggerAccent,
              }
            : undefined
        }
      >
        <Bell aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>Inbox</span>
        {hasItems && (
          <span
            data-testid="inbox-badge"
            className="shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-xs leading-none font-bold tabular-nums"
            style={{
              backgroundColor: hasWaiting
                ? 'var(--bh-priority-p0-bg)'
                : 'var(--bh-priority-p1-bg)',
              borderColor: `color-mix(in srgb, ${triggerAccent} 45%, transparent)`,
              color: hasWaiting ? 'var(--bh-priority-p0)' : 'var(--bh-priority-p1)',
            }}
          >
            {String(sortedItems.length)}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Cross-board review inbox"
          data-testid="inbox-popover"
          className="absolute right-0 z-50 mt-2 w-96 max-w-[92vw] overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-semibold text-[var(--bh-text-primary)]">
                Cross-Board Inbox
              </span>
              <span className="text-xs text-[var(--bh-text-muted)] tabular-nums">
                {String(waitingCount)} ask · {String(reviewCount)} review · {String(proposedCount)} prop
              </span>
            </div>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Refresh inbox"
                className="bh-touch-target inline-flex shrink-0 items-center justify-center rounded border border-transparent p-1.5 text-[var(--bh-text-muted)] transition-colors hover:border-[var(--bh-border-hairline)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                />
              </button>
            )}
          </div>

          <div className="max-h-96 overflow-y-auto divide-y divide-[var(--bh-border-hairline)]">
            {sortedItems.length === 0 ? (
              <div className="p-5 text-center text-xs text-[var(--bh-text-muted)]">
                All clear across registered boards.
              </div>
            ) : (
              sortedItems.map((item) => {
                const badge = ATTENTION_BADGE[item.attention_type];
                const cardLabel = item.display_id ?? item.card_id;
                return (
                  <button
                    key={`${item.project_id}:${item.card_id}`}
                    type="button"
                    data-testid={`inbox-item-${item.card_id}`}
                    onClick={() => {
                      setOpen(false);
                      onSelectItem(item);
                    }}
                    className="flex w-full flex-col gap-1.5 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bh-surface-hover)]"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-semibold"
                        style={{
                          color: badge.color,
                          backgroundColor: badge.bg,
                          borderColor: badge.border,
                        }}
                      >
                        {item.attention_type === 'waiting_for_human' ? (
                          <HelpCircle aria-hidden="true" className="h-3 w-3 shrink-0" />
                        ) : item.attention_type === 'review' ? (
                          <CheckCircle2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                        ) : (
                          <FileQuestion aria-hidden="true" className="h-3 w-3 shrink-0" />
                        )}
                        {badge.label}
                      </span>
                      <span className="truncate text-xs text-[var(--bh-text-muted)]">
                        {item.project_name} · {cardLabel}
                      </span>
                    </div>
                    <div className="truncate text-xs font-medium text-[var(--bh-text-primary)]">
                      {item.title}
                    </div>
                    {item.question_text && (
                      <div
                        className="line-clamp-2 text-xs"
                        style={{ color: 'var(--bh-state-ask)' }}
                      >
                        “{item.question_text}”
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
          {onOpenInboxView && (
            <div className="border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2">
              <button
                type="button"
                data-testid="open-inbox-view-button"
                onClick={() => {
                  setOpen(false);
                  onOpenInboxView();
                }}
                className="bh-touch-target w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-center text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:border-[var(--bh-border-active)] hover:bg-[var(--bh-surface-hover)]"
              >
                Open Inbox view
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
