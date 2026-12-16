import type { DoneStubInput, GraphTaskInput, GraphGroupInput } from '@bates/graph';

export function projectLanes(tasks: readonly GraphTaskInput[], filter: string | null | undefined,
  expanded: ReadonlySet<string>, showDone: boolean) {
  const allTasks = filter === undefined ? tasks : tasks.filter(t => t.groupId === filter);
  const live = new Set(allTasks.filter(t => t.state !== 'done').map(t => t.groupId));
  const done = new Map<string | null, string[]>();
  const visible = allTasks.filter(t => {
    if (t.state !== 'done') return true;
    if (!showDone || !live.has(t.groupId)) return false;
    const ids = done.get(t.groupId) ?? [];
    ids.push(t.id);
    done.set(t.groupId, ids);
    return expanded.has(t.groupId ?? '');
  });
  const stubs: DoneStubInput[] = Array.from(done, ([groupId, ids]) => {
    const open = expanded.has(groupId ?? '');
    return { key: 'done:' + (groupId ?? ''), groupId, ids, open, folded: open ? [] : ids };
  });
  return { visible, stubs, allTasks };
}

// Suggestions are advisory. Opening a board must never write to a project.
export function suggestLanes(tasks: readonly GraphTaskInput[], groups: readonly GraphGroupInput[]) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const byGroup = new Map(groups.map(g => [g.id, g]));
  const matches = new Map<string, { group: GraphGroupInput; reason: string }>();
  for (const task of tasks) {
    if (task.groupId !== null || task.state === 'done') continue;
    const linked = new Set(task.deps.map(id => byId.get(id)?.groupId).filter((id): id is string => !!id));
    const words = ' ' + task.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
    const named = groups.filter(g => {
      const name = g.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return name.length >= 3 && words.includes(' ' + name + ' ');
    });
    const ids = new Set([...linked, ...named.map(g => g.id)]);
    if (ids.size !== 1) continue;
    const group = byGroup.get([...ids][0] ?? '');
    if (group) matches.set(task.id, { group, reason: named.length ? 'Title matches' : 'Shared prerequisite group' });
  }
  return matches;
}
