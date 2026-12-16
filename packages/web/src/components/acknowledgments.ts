type Entry = { id: string; author_type: string; author_id: string; body: string; edited_at: string | null; created_at: string };

export function conversationReceipts(notes: readonly Entry[]) {
  const operators = new Map<string, string>();
  const confirmed = new Map<string, Set<string>>();
  const responses = new Map<string, string>();
  for (const n of notes) {
    if (n.author_type === 'user') {
      operators.set('[bates-ack:' + encodeURIComponent(n.id) + ':' + encodeURIComponent(n.edited_at ?? n.created_at) + ']', n.id);
    }
  }
  for (const n of notes) {
    if (n.author_type !== 'agent' || n.edited_at || !n.body.startsWith('[bates-ack:')) continue;
    const end = n.body.indexOf('\n');
    if (end < 0) continue;
    const id = operators.get(n.body.slice(0, end));
    responses.set(n.id, (id ? 'Acknowledged' : 'Earlier reply') + ' · ' + n.body.slice(end + 1));
    if (!id) continue;
    const authors = confirmed.get(id) ?? new Set<string>();
    authors.add(n.author_id);
    confirmed.set(id, authors);
  }
  return { confirmed, responses };
}
