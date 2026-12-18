import { expect, it } from 'vitest';
import type { GraphTaskInput } from '@bates/graph';
import { projectLanes, suggestLanes } from './graph-lanes.js';

const tasks: GraphTaskInput[] = [
  { id: 'a', title: 'Fix', groupId: 'ui', state: 'done', deps: [] },
  { id: 'b', title: 'Build', groupId: 'ui', state: 'doing', deps: [] },
  { id: 'c', title: 'Closed', groupId: null, state: 'done', deps: [] },
  { id: 'd', title: 'Deploy', groupId: 'ops', state: 'done', deps: [] },
];
it('keeps done-only lanes visible when showDone is true and hides them when false', () => {
  const view = projectLanes(tasks, undefined, new Set(), true);
  expect(view.visible.map(t => t.id)).toEqual(['b']);
  expect(view.stubs.map(s => s.folded)).toEqual([['a'], ['c'], ['d']]);

  const hidden = projectLanes(tasks, undefined, new Set(), false);
  expect(hidden.visible.map(t => t.id)).toEqual(['b']);
  expect(hidden.stubs).toEqual([]);

  const expandedAll = projectLanes(tasks, undefined, new Set(['ui', '', 'ops']), true);
  expect(expandedAll.visible.map(t => t.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(expandedAll.stubs.every(s => s.open && s.folded.length === 0)).toBe(true);

  expect(projectLanes(tasks, 'ui', new Set(['ui']), true).visible).toHaveLength(2);
  expect(projectLanes(tasks, 'ops', new Set(['ops']), true).visible.map(t => t.id)).toEqual(['d']);
  expect(projectLanes(tasks, 'ops', new Set(['ops']), false).stubs).toEqual([]);
});
it('only suggests a unique match for active unassigned work', () => {
  const groups = [{ id: 'ui', name: 'Design' }, { id: 'ops', name: 'Deploy' }];
  const matches = suggestLanes([...tasks,
    { id: 'e', title: 'Review', groupId: null, state: 'todo', deps: ['a'] },
    { id: 'f', title: 'Deploy', groupId: null, state: 'todo', deps: ['b'] },
  ], groups);
  expect([...matches.keys()]).toEqual(['e']);
  expect(matches.get('e')?.group.id).toBe('ui');
});
