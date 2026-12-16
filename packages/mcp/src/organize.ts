import type { BatchProposeInput } from '@bates/core';

type Lane = { name: string; prefix: string };

// Domain vocabulary is intentionally conservative. Uncertain assignments stay ungrouped.
const domains: [string, string, RegExp][] = [
  ['Authentication', 'AUTH', /\b(auth|authentication|login|logout|oauth|sso|passkeys?)\b/],
  ['Infrastructure', 'INFRA', /\b(ci|infrastructure|deployments?|docker|kubernetes|terraform)\b/],
  ['Frontend', 'UI', /\b(frontend|ui|css|themes?|typography|stylesheet|react)\b/],
  ['Data', 'DATA', /\b(database|sqlite|postgres|sql|migrations?)\b/],
  ['Integration', 'INT', /\b(integration|mcp|webhooks?|api)\b/],
  ['Quality', 'QA', /\b(qa|quality|tests?|testing|regressions?)\b/],
  ['Documentation', 'DOCS', /\b(documentation|docs|readme)\b/],
];

export function organizeProposals(input: BatchProposeInput, existing: readonly Lane[], enabled: boolean[] = []): BatchProposeInput {
  const groups = [...(input.groups ?? [])];
  const lanes: Lane[] = [...existing, ...groups];
  const tasks = input.tasks.map((task, index) => {
    if (enabled[index] === false) return task;
    if (task.group_id !== undefined || task.group !== undefined) return task;
    const context = [task.title, task.department, ...(task.tags ?? [])].join(' ').toLowerCase();
    const words = new Set(context.match(/[a-z0-9]+/g));
    const direct = lanes.filter(lane => {
      const name = lane.name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      return words.has(lane.prefix.toLowerCase()) ||
        (name.length > 0 && name.every(word => words.has(word)));
    });
    if (direct.length === 1) return { ...task, group: direct[0]!.prefix };
    if (direct.length > 1) return task;
    const domain = domains.find(([, , pattern]) => pattern.test(context));
    if (!domain) return task;
    const [name, prefix, pattern] = domain;
    const matches = lanes.filter(lane => pattern.test(lane.name.toLowerCase()) || lane.prefix.toUpperCase() === prefix);
    if (matches.length > 1) return task;
    if (matches.length === 1) return { ...task, group: matches[0]!.prefix };
    groups.push({ name, prefix });
    lanes.push({ name, prefix });
    return { ...task, group: prefix };
  });
  return { ...input, groups, tasks };
}
