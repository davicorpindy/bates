import { useMemo, useState } from 'react';
import type { ActorType, EventRecord } from '@bureauhaus/core';
import {
  Activity,
  Bot,
  Cpu,
  PanelRightClose,
  PanelRightOpen,
  User,
} from 'lucide-react';
import {
  type ConnectionMode,
  getActorBadgeColor,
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

function getReviewEventBadge(eventType: string): {
  label: string;
  bg: string;
  text: string;
  border: string;
} | null {
  if (eventType === 'card.review_approved') {
    return {
      label: 'REVIEW APPROVED',
      bg: 'rgba(43, 179, 163, 0.14)',
      text: '#2bb3a3',
      border: 'rgba(43, 179, 163, 0.45)',
    };
  }
  if (eventType === 'card.review_denied') {
    return {
      label: 'REVIEW DENIED',
      bg: 'rgba(224, 122, 99, 0.14)',
      text: '#e07a63',
      border: 'rgba(224, 122, 99, 0.5)',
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

  if (collapsed) {
    return (
      <aside
        aria-label="Activity Log (Collapsed)"
        className="flex flex-col items-center border-l border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] py-3 px-1.5"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Expand Activity Log"
          className="flex flex-col items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-2 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
        >
          <PanelRightOpen className="h-4 w-4" />
          <span
            className="text-[10px] font-medium uppercase tracking-widest [writing-mode:vertical-rl]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            Log · {String(events.length)}
          </span>
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Live Activity Log"
      className="flex min-h-0 w-full shrink-0 flex-col max-lg:max-h-[28dvh] border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] lg:w-88 lg:border-t-0 lg:border-l"
    >
      <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
          <h2
            className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
            style={{ fontFamily: 'var(--bh-font-display)' }}
          >
            Activity Log
          </h2>
          <span
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] tabular-nums"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            seq #{String(latestEventSeq)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] uppercase"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              color:
                connectionMode === 'live'
                  ? '#2bb3a3'
                  : connectionMode === 'reconnecting'
                    ? '#e0a63e'
                    : '#a394e8',
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor:
                  connectionMode === 'live'
                    ? '#2bb3a3'
                    : connectionMode === 'reconnecting'
                      ? '#e0a63e'
                      : '#a394e8',
              }}
            />
            {connectionMode}
          </span>

          <button
            type="button"
            onClick={onToggleCollapse}
            title="Collapse Activity Log"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-1 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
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
              className={`rounded border px-2 py-0.5 text-[11px] transition-colors ${
                active
                  ? 'border-[var(--bh-text-secondary)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                  : 'border-transparent text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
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
            const colors = getActorBadgeColor(event.actor_type);
            const { summary, transition } = summarizeEventTransition(event);
            const displaySummary =
              heartbeatCount > 1
                ? `heartbeat ×${String(heartbeatCount)} · ${event.entity_id}`
                : summary;
            const isCardEvent = event.entity_type === 'card' && onSelectCardId !== undefined;

            return (
              <div
                key={event.id}
                className="px-3 py-2.5 transition-colors hover:bg-[var(--bh-bg-elevated)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase"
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
                      className="truncate text-[11px] font-medium text-[var(--bh-text-primary)]"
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
                    className="shrink-0 text-[10px] text-[var(--bh-text-muted)] tabular-nums"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    #{String(event.seq)}
                  </span>
                </div>

                {(event.agent_model || event.session_id) && (
                  <div
                    className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {event.agent_model && (
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5">
                        {event.agent_model}
                      </span>
                    )}
                    {event.session_id && (
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5">
                        {event.session_id}
                      </span>
                    )}
                  </div>
                )}

                <p className="mt-1.5 text-xs leading-snug text-[var(--bh-text-secondary)]">
                  {displaySummary}
                </p>

                <div
                  className="mt-1.5 flex items-center justify-between gap-2 text-[10px]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {(() => {
                      const reviewBadge = getReviewEventBadge(event.event_type);
                      if (reviewBadge) {
                        return (
                          <span
                            title={event.event_type}
                            className="inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase"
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
                      <span className="truncate rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-primary)]">
                        {transition}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <time
                      dateTime={event.created_at}
                      title={event.created_at}
                      className="text-[var(--bh-text-muted)] tabular-nums"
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
                        className="text-[var(--bh-dept-core)] hover:underline"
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
  );
}
