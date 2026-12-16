import { describe, expect, it } from 'vitest';
import { organizeProposals } from './organize.js';

describe('MCP workstream selection', () => {
  it('creates one shared group and respects manual assignments and opt-outs', () => {
    const result = organizeProposals({ tasks: [
      { title: 'OAuth login' }, { title: 'Logout' },
      { title: 'Login', group_id: 'manual' }, { title: 'SSO' },
    ] }, [], [true, true, true, false]);
    expect(result.groups).toEqual([{ name: 'Authentication', prefix: 'AUTH' }]);
    expect(result.tasks.map(t => t.group ?? t.group_id)).toEqual(['AUTH', 'AUTH', 'manual', undefined]);
  });
  it('reuses named lanes and leaves ambiguous work alone', () => {
    const result = organizeProposals({ tasks: [
      { title: 'Build dashboard' }, { title: 'Update metrics' }, { title: 'Fix login' },
    ] }, [{ name: 'Dashboard', prefix: 'DASH' }, { name: 'OAuth', prefix: 'OA' }, { name: 'SSO', prefix: 'SS' }]);
    expect(result.groups).toEqual([]);
    expect(result.tasks.map(t => t.group)).toEqual(['DASH', undefined, undefined]);
  });
});
