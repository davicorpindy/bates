import { useId, useMemo, useRef, useState } from 'react';
import type { PendingDecisionSummary } from '@bates/core';
import type { BoardCardView } from '../api/client.js';

interface Props {
  cards: readonly BoardCardView[];
  decisions: readonly PendingDecisionSummary[];
  onSelectCard: (card: BoardCardView) => void;
  onOpenDecisions: () => void;
}

const categories = ['All', 'Question', 'Decision', 'Review', 'Blocked', 'Proposal'] as const;
type Category = typeof categories[number];
interface Entry {
  key: string;
  kind: Exclude<Category, 'All'>;
  title: string;
  detail: string;
  card?: BoardCardView;
}

export function collectAttention(cards: Props['cards'], decisions: Props['decisions']): Entry[] {
  const items: Entry[] = decisions.map(d => ({
    key: 'decision:' + d.id,
    kind: 'Decision',
    title: d.title,
    detail: d.status === 'conflict' ? 'Resolve conflicting guidance' : 'Review proposed guidance',
  }));
  const byId = new Map(cards.map(c => [c.id, c]));
  for (const card of cards) {
    if (card.column === 'archived' || card.column === 'done') continue;
    let kind: Entry['kind'];
    let detail: string;
    if (card.waiting_for_human) {
      kind = 'Question';
      detail = card.question_text || 'Open the task to reply';
    } else if (card.column === 'review') {
      kind = 'Review';
      detail = card.completion_summary || 'Review the work and leave feedback';
    } else if (card.column === 'blocked' || card.derived_blocked || card.blocked_by.length) {
      kind = 'Blocked';
      detail = card.blocked_by.length
        ? 'Waiting on ' + card.blocked_by.map(id => byId.get(id)?.display_id ?? id).join(', ')
        : 'Inspect the task for blockers';
    } else if (card.column === 'backlog') {
      kind = 'Proposal';
      detail = 'Review the proposed task';
    } else continue;
    items.push({
      key: kind + ':' + card.id + (kind === 'Question' ? ':' + (card.asked_at ?? detail) : ''),
      kind, title: card.title, detail, card,
    });
  }
  return items.sort((a, b) => categories.indexOf(a.kind) - categories.indexOf(b.kind));
}

export function NeedsYou({ cards, decisions, onSelectCard, onOpenDecisions }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [filter, setFilter] = useState<Category>('All');
  const [query, setQuery] = useState('');
  const items = useMemo(() => collectAttention(cards, decisions), [cards, decisions]);
  const needle = query.trim().toLowerCase();
  const visible = items.filter(item =>
    (filter === 'All' || filter === item.kind) &&
    [item.title, item.detail, item.card?.display_id, item.card?.id, item.card?.asked_by]
      .some(text => text?.toLowerCase().includes(needle)));
  return (
    <>
      <button type="button" aria-haspopup="dialog"
        className="inline-flex items-center gap-2 rounded-md border border-[var(--bh-border-hairline)] px-3 py-1.5 text-sm font-medium"
        onClick={() => { setQuery(''); setFilter('All'); dialog.current?.showModal(); }}>
        Needs you
        <span className={items.length ? 'text-[var(--bh-state-ask)]' : 'text-[var(--bh-text-muted)]'}>{items.length}</span>
      </button>
      <dialog ref={dialog} aria-labelledby={heading}
        className="m-auto w-[min(36rem,94vw)] rounded-xl border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-left text-sm text-[var(--bh-text-primary)] shadow-xl backdrop:bg-black/50"
        style={{ fontFamily: 'var(--bh-font-sans)' }}>
        <div className="flex max-h-[80dvh] flex-col gap-3 p-5">
          <div className="flex items-center justify-between">
            <h2 id={heading} className="text-lg font-semibold">Needs you · {items.length}</h2>
            <button type="button" onClick={() => dialog.current?.close()}>Close</button>
          </div>
          <input type="search" aria-label="Search attention items" placeholder="Search tasks, questions and decisions"
            className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2"
            value={query} onChange={e => setQuery(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            {categories.map(kind => (
              <button key={kind} type="button" aria-pressed={filter === kind} onClick={() => setFilter(kind)}
                className="rounded px-2 py-1 text-xs aria-pressed:bg-[var(--bh-bg-elevated)] aria-pressed:underline">
                {kind}
              </button>
            ))}
          </div>
          <div className="min-h-0 overflow-y-auto">
            {!visible.length && <p className="py-6 text-center">{items.length ? 'No matching items' : 'No pending requests'}</p>}
            {visible.map(item => (
              <button type="button" key={item.key}
                className="block w-full border-t border-[var(--bh-border-hairline)] p-3 text-left whitespace-normal hover:bg-[var(--bh-bg-elevated)]"
                onClick={() => {
                  dialog.current?.close();
                  if (item.card) onSelectCard(item.card);
                  else onOpenDecisions();
                }}>
                <span className="text-xs text-[var(--bh-text-secondary)]">
                  {item.kind} {item.card?.display_id} {item.kind === 'Question' && item.card?.asked_by}
                </span>
                <strong className="block break-words">{item.title}</strong>
                <span className="line-clamp-2 break-words text-[var(--bh-text-secondary)]">{item.detail}</span>
                {item.kind === 'Question' && <span className="block pt-1 font-medium">Open task to reply →</span>}
              </button>
            ))}
          </div>
        </div>
      </dialog>
    </>
  );
}
