import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CheckCircle2, FileQuestion, HelpCircle, RefreshCw } from 'lucide-react';
import type { InboxAttentionType, InboxItem } from '../api/client.js';

export interface InboxBellProps {
  items: ReadonlyArray<InboxItem>;
  loading?: boolean | undefined;
  initialOpen?: boolean | undefined;
  onSelectItem: (item: InboxItem) => void;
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
    color: '#e07a63',
    bg: 'rgba(224, 122, 99, 0.16)',
    border: 'rgba(224, 122, 99, 0.45)',
  },
  review: {
    label: 'Review',
    color: '#e0a63e',
    bg: 'rgba(224, 166, 62, 0.16)',
    border: 'rgba(224, 166, 62, 0.45)',
  },
  proposed: {
    label: 'Proposed',
    color: '#a394e8',
    bg: 'rgba(163, 148, 232, 0.16)',
    border: 'rgba(163, 148, 232, 0.45)',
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
  onRefresh,
}: InboxBellProps) {
  const [open, setOpen] = useState(initialOpen);
  const containerRef = useRef<HTMLDivElement | null>(null);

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

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="inbox-bell-button"
        aria-label={`Cross-board inbox (${String(sortedItems.length)} items)`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`relative inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition-colors ${
          waitingCount > 0
            ? 'border-[rgba(224,122,99,0.55)] bg-[rgba(224,122,99,0.14)] text-[#e07a63]'
            : sortedItems.length > 0
              ? 'border-[rgba(224,166,62,0.45)] bg-[rgba(224,166,62,0.12)] text-[#e0a63e]'
              : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
        }`}
      >
        <Bell className="h-3.5 w-3.5" />
        <span>Inbox</span>
        {sortedItems.length > 0 && (
          <span
            data-testid="inbox-badge"
            className="rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums"
            style={{
              backgroundColor:
                waitingCount > 0
                  ? 'rgba(224, 122, 99, 0.28)'
                  : 'rgba(224, 166, 62, 0.24)',
              color: waitingCount > 0 ? '#ff9f89' : '#f2c166',
            }}
          >
            {String(sortedItems.length)}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Cross-board review inbox"
          data-testid="inbox-popover"
          className="absolute right-0 z-50 mt-2 w-96 max-w-[92vw] overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-[11px]">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--bh-text-primary)]">
                Cross-Board Inbox
              </span>
              <span className="text-[10px] text-[var(--bh-text-muted)] tabular-nums">
                {String(waitingCount)} ask · {String(reviewCount)} review · {String(proposedCount)} prop
              </span>
            </div>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Refresh inbox"
                className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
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
                    className="flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bh-bg-elevated)]"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span
                        className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-semibold"
                        style={{
                          color: badge.color,
                          backgroundColor: badge.bg,
                          borderColor: badge.border,
                        }}
                      >
                        {item.attention_type === 'waiting_for_human' ? (
                          <HelpCircle className="h-2.5 w-2.5" />
                        ) : item.attention_type === 'review' ? (
                          <CheckCircle2 className="h-2.5 w-2.5" />
                        ) : (
                          <FileQuestion className="h-2.5 w-2.5" />
                        )}
                        {badge.label}
                      </span>
                      <span className="truncate text-[var(--bh-text-muted)]">
                        {item.project_name} · {cardLabel}
                      </span>
                    </div>
                    <div className="truncate text-xs font-medium text-[var(--bh-text-primary)]">
                      {item.title}
                    </div>
                    {item.question_text && (
                      <div className="line-clamp-2 text-[11px] text-[#e07a63]">
                        “{item.question_text}”
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
