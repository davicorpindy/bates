import { expect, it } from 'vitest';
import type { GraphTaskInput } from '@bates/graph';
import { projectLanes, suggestLanes } from './graph-lanes.js';

const tasks: GraphTaskInput[] = [
  { id: 'a', title: 'Fix', groupId: 'ui', state: 'done', deps: [] },
  { id: 'b', title: 'Build', groupId: 'ui', state: 'doing', deps: [] },
  { id: 'c', title: 'Closed', groupId: null, state: 'done', deps: [] },
  { id: 'd', title: 'Deploy', groupId: 'ops', state: 'done', deps: [] },
];
it('folds one completion and reserves closed lanes for history', () => {
  const view = projectLanes(tasks, undefined, new Set(), true);
  expect(view.visible.map(t => t.id)).toEqual(['b']);
  expect(view.stubs.map(s => s.folded)).toEqual([['a']]);
  expect(projectLanes(tasks, 'ui', new Set(['ui']), true).visible).toHaveLength(2);
  expect(projectLanes(tasks, 'ui', new Set(['ui']), false).stubs).toEqual([]);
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
