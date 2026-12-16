/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import { buildIdResolver } from './analysis.js';
import { GRAPH_CONSTANTS } from './constants.js';
import type {
  DoneStubInput,
  FoldDoneResult,
  GraphGroupInput,
  GraphTaskInput,
} from './types.js';

/**
 * Collapses `>= FOLD_MIN` finished (`done`) tasks per lane into a single `"N done"` stub,
 * unless that lane is opened in `openGroupKeys` (`""` for Ungrouped) or the task matches `keepTaskId`.
 */
export function foldDone(
  tasks: readonly GraphTaskInput[],
  groups: readonly GraphGroupInput[],
  openGroupKeys: ReadonlySet<string> = new Set(),
  keepTaskId: string | null = null,
): FoldDoneResult {
  const known = new Set(groups.map((g) => g.id));
  const doneByGroup = new Map<string | null, string[]>();

  for (const task of tasks) {
    const groupId = task.groupId !== null && known.has(task.groupId) ? task.groupId : null;
    if (task.state === 'done') {
      const list = doneByGroup.get(groupId);
      if (list) {
        list.push(task.id);
      } else {
        doneByGroup.set(groupId, [task.id]);
      }
    }
  }

  const resolve = buildIdResolver(tasks);
  const resolvedKeep = keepTaskId !== null && keepTaskId !== undefined ? resolve(keepTaskId) : undefined;

  const stubs: DoneStubInput[] = [];
  const gone = new Set<string>();

  for (const [groupId, ids] of doneByGroup) {
    if (ids.length < GRAPH_CONSTANTS.FOLD_MIN) continue;
    const groupKey = groupId ?? '';
    const open = openGroupKeys.has(groupKey);
    const folded = open ? [] : ids.filter((id) => id !== resolvedKeep);
    for (const id of folded) {
      gone.add(id);
    }
    stubs.push({
      key: `done:${groupKey}`,
      groupId,
      ids,
      folded,
      open,
    });
  }

  return {
    tasks: tasks.filter((t) => !gone.has(t.id)),
    stubs,
  };
}
