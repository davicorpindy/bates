import { useMemo, useRef, useState } from 'react';
import { useSlideIn } from './motion.js';
import type { ActorType, EventRecord } from '@bates/core';
import {
  Activity,
  Bot,
  ChevronLeft,
  ChevronRight,
  Cpu,
  User,
  X,
} from 'lucide-react';
import {
  type ConnectionMode,
  summarizeEventTransition,
} from '../api/client.js';
import { resolveDisplayName, resolveRoleLabel } from '../studio/identity.js';

export interface ActivityLogProps {
  events: ReadonlyArray<EventRecord>;
  agentNames?: ReadonlyMap<string, string>;
  connectionMode: ConnectionMode;
  latestEventSeq: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectCardId?: ((cardId: string) => void) | undefined;
}

type ActorFilter = 'all' | ActorType;

const ACTOR_FILTERS: ReadonlyArray<{ id: ActorFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'agent', label: 'Agent' },
  { id: 'user', label: 'User' },
  { id: 'system', label: 'System' },
];

const ACTOR_BADGE_TOKENS: Record<
  ActorType,
  { bg: string; text: string; border: string }
> = {
  user: {
    bg: 'color-mix(in srgb, var(--bh-state-review) 14%, transparent)',
    text: 'var(--bh-state-review)',
    border: 'color-mix(in srgb, var(--bh-state-review) 40%, transparent)',
  },
  agent: {
    bg: 'color-mix(in srgb, var(--bh-state-todo) 14%, transparent)',
    text: 'var(--bh-state-todo)',
    border: 'color-mix(in srgb, var(--bh-state-todo) 40%, transparent)',
  },
  system: {
    bg: 'color-mix(in srgb, var(--bh-dept-sound) 14%, transparent)',
    text: 'var(--bh-dept-sound)',
    border: 'color-mix(in srgb, var(--bh-dept-sound) 40%, transparent)',
  },
};

function getReviewEventBadge(eventType: string): {
  label: string;
  bg: string;
  text: string;
  border: string;
} | null {
  if (eventType === 'card.review_approved') {
    return {
      label: 'REVIEW APPROVED',
      bg: 'color-mix(in srgb, var(--bh-state-todo) 14%, transparent)',
      text: 'var(--bh-state-todo)',
      border: 'color-mix(in srgb, var(--bh-state-todo) 45%, transparent)',
    };
  }
  if (eventType === 'card.review_denied') {
    return {
      label: 'REVIEW DENIED',
      bg: 'color-mix(in srgb, var(--bh-state-blocked) 14%, transparent)',
      text: 'var(--bh-state-blocked)',
      border: 'color-mix(in srgb, var(--bh-state-blocked) 50%, transparent)',
    };
  }
  return null;
}

function ActorIcon({ actorType }: { actorType: ActorType }) {
  switch (actorType) {
    case 'user':
      return <User className="h-3 w-3" />;
    case 'agent':
      return <Bot className="h-3 w-3" />;
    case 'system':
      return <Cpu className="h-3 w-3" />;
  }
}

function isPlainHeartbeatEvent(event: EventRecord): boolean {
  if (event.entity_type !== 'card' || event.event_type !== 'card.heartbeat') {
    return false;
  }
  try {
    const parsed = JSON.parse(event.payload_json) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (
        (typeof rec.summary === 'string' && rec.summary.trim().length > 0) ||
        (typeof rec.progress_note === 'string' && rec.progress_note.trim().length > 0)
      ) {
        return false;
      }
    }
  } catch {
    // Non-JSON payload still counts as plain heartbeat without progress note.
  }
  return true;
}

export interface CollapsedActivityItem {
  event: EventRecord;
  heartbeatCount: number;
}

export function collapseConsecutiveHeartbeats(
  events: ReadonlyArray<EventRecord>,
): CollapsedActivityItem[] {
  const groups: Array<{
    event: EventRecord;
    heartbeatCount: number;
    plainHeartbeat: boolean;
  }> = [];

  for (const event of events) {
    const plain = isPlainHeartbeatEvent(event);
    const prev = groups[groups.length - 1];
    if (
      plain &&
      prev &&
      prev.plainHeartbeat &&
      prev.event.actor_id === event.actor_id &&
      prev.event.entity_id === event.entity_id
    ) {
      prev.heartbeatCount += 1;
      const currMs = Date.parse(event.created_at);
      const prevMs = Date.parse(prev.event.created_at);
      if (
        (Number.isFinite(currMs) && (!Number.isFinite(prevMs) || currMs > prevMs)) ||
        (currMs === prevMs && event.seq > prev.event.seq)
      ) {
        prev.event = event;
      }
      continue;
    }
    groups.push({ event, heartbeatCount: 1, plainHeartbeat: plain });
  }

  return groups.map(({ event, heartbeatCount }) => ({ event, heartbeatCount }));
}

export function ActivityLog({
  events,
  agentNames,
  connectionMode,
  latestEventSeq,
  collapsed,
  onToggleCollapse,
  onSelectCardId,
}: ActivityLogProps) {
  const [actorFilter, setActorFilter] = useState<ActorFilter>('all');
  const panelRef = useRef<HTMLElement | null>(null);
  useSlideIn(panelRef, { fromX: 20, duration: 200 }, !collapsed);

  const filteredEvents = useMemo(() => {
    if (actorFilter === 'all') {
      return events;
    }
    return events.filter((event) => event.actor_type === actorFilter);
  }, [events, actorFilter]);

  const collapsedItems = useMemo(
    () => collapseConsecutiveHeartbeats(filteredEvents),
    [filteredEvents],
  );

  const connectionColor =
    connectionMode === 'live'
      ? 'var(--bh-state-todo)'
      : connectionMode === 'reconnecting'
        ? 'var(--bh-state-review)'
        : 'var(--bh-dept-sound)';

  if (collapsed) {
    return (
      <aside
        aria-label="Activity Log (Collapsed)"
        className="flex w-full shrink-0 items-center justify-between border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 lg:h-full lg:w-11 lg:flex-col lg:items-center lg:justify-start lg:border-t-0 lg:border-l lg:px-1.5 lg:py-3"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Expand Activity Log"
          aria-label="Expand Activity Log"
          className="inline-flex w-full items-center justify-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] lg:w-auto lg:flex-col lg:p-2"
        >
          <ChevronLeft className="h-4 w-4 shrink-0" />
          <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]" />
          <span
            className="whitespace-nowrap text-xs font-medium uppercase tracking-widest tabular-nums lg:[writing-mode:vertical-rl]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            Log · {String(events.length)}
          </span>
        </button>
      </aside>
    );
  }

  return (
    <>
      {/* Mobile slide-over backdrop (<lg only) */}
      <div
        aria-hidden="true"
        onClick={onToggleCollapse}
        className="fixed inset-0 z-40 bg-[var(--bh-scrim)] backdrop-blur-xs lg:hidden"
      />
      <aside
        ref={panelRef}
        aria-label="Live Activity Log"
        className="fixed inset-y-0 right-0 z-50 flex h-full w-80 max-w-[90vw] shrink-0 flex-col border-l border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl lg:static lg:inset-auto lg:z-auto lg:h-full lg:w-80 lg:max-w-none lg:shadow-none"
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]" />
            <h2
              className="truncate text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Activity Log
            </h2>
            <span
              className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-xs text-[var(--bh-text-secondary)] tabular-nums"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              seq #{String(latestEventSeq)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs uppercase tabular-nums"
              style={{
                fontFamily: 'var(--bh-font-mono)',
                color: connectionColor,
              }}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: connectionColor }}
              />
              {connectionMode}
            </span>

            <button
              type="button"
              onClick={onToggleCollapse}
              title="Collapse Activity Log"
              aria-label="Collapse Activity Log"
              className="hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] lg:inline-flex"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Close Activity Log"
              aria-label="Close Activity Log"
              className="inline-flex rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] lg:hidden"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-[var(--bh-border-hairline)] px-3 py-2">
          {ACTOR_FILTERS.map((item) => {
            const active = actorFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActorFilter(item.id)}
                className={`whitespace-nowrap shrink-0 rounded border px-2 py-0.5 text-xs transition-colors ${
                  active
                    ? 'border-[var(--bh-border-strong)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'border-transparent text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
                }`}
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--bh-border-hairline)]">
          {collapsedItems.length === 0 ? (
            <div
              className="px-4 py-8 text-center text-xs text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              No matching ledger events yet.
            </div>
          ) : (
            collapsedItems.map(({ event, heartbeatCount }) => {
              const colors = ACTOR_BADGE_TOKENS[event.actor_type];
              const { summary, transition } = summarizeEventTransition(event);
              const displaySummary =
                heartbeatCount > 1
                  ? `heartbeat ×${String(heartbeatCount)} · ${event.entity_id}`
                  : summary;
              const isCardEvent = event.entity_type === 'card' && onSelectCardId !== undefined;

              return (
                <div
                  key={event.id}
                  className="px-3 py-2.5 transition-colors hover:bg-[var(--bh-surface-hover)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium uppercase tabular-nums"
                        style={{
                          fontFamily: 'var(--bh-font-mono)',
                          backgroundColor: colors.bg,
                          color: colors.text,
                          borderColor: colors.border,
                        }}
                      >
                        <ActorIcon actorType={event.actor_type} />
                        {event.actor_type}
                      </span>
                      <span
                        className="min-w-0 truncate text-xs font-medium text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {event.actor_type === 'agent' ? (() => {
                          const displayName =
                            agentNames?.get(event.actor_id) ??
                            resolveDisplayName(event.actor_id, event.actor_id);
                          return (
                            <span title={`${displayName} · ${resolveRoleLabel(event.actor_id)}`}>
                              {displayName}
                            </span>
                          );
                        })() : (
                          <span title={event.actor_id}>{event.actor_id}</span>
                        )}
                      </span>
                    </div>

                    <span
                      className="whitespace-nowrap shrink-0 text-xs text-[var(--bh-text-muted)] tabular-nums"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      #{String(event.seq)}
                    </span>
                  </div>

                  {(event.agent_model || event.session_id) && (
                    <div
                      className="mt-1 flex flex-wrap items-center gap-1 text-xs text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {event.agent_model && (
                        <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5">
                          {event.agent_model}
                        </span>
                      )}
                      {event.session_id && (
                        <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5">
                          {event.session_id}
                        </span>
                      )}
                    </div>
                  )}

                  <p className="mt-1.5 text-xs leading-snug text-[var(--bh-text-secondary)]">
                    {displaySummary}
                  </p>

                  <div
                    className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      {(() => {
                        const reviewBadge = getReviewEventBadge(event.event_type);
                        if (reviewBadge) {
                          return (
                            <span
                              title={event.event_type}
                              className="inline-flex whitespace-nowrap shrink-0 items-center rounded border px-1.5 py-0.5 text-xs font-medium uppercase tabular-nums"
                              style={{
                                backgroundColor: reviewBadge.bg,
                                color: reviewBadge.text,
                                borderColor: reviewBadge.border,
                              }}
                            >
                              {reviewBadge.label}
                            </span>
                          );
                        }
                        return (
                          <span className="text-[var(--bh-text-muted)]">{event.event_type}</span>
                        );
                      })()}
                      {transition && (
                        <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-primary)]">
                          {transition}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <time
                        dateTime={event.created_at}
                        title={event.created_at}
                        className="whitespace-nowrap text-[var(--bh-text-muted)] tabular-nums"
                      >
                        {new Date(event.created_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </time>
                      {isCardEvent && (
                        <button
                          type="button"
                          onClick={() => onSelectCardId?.(event.entity_id)}
                          className="whitespace-nowrap shrink-0 text-[var(--bh-dept-core)] hover:underline"
                        >
                          {event.entity_id}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
