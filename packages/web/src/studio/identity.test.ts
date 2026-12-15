import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CrewEditor } from '../components/CrewEditor.js';
import { StudioSimulation } from './renderer.js';
import { composeAvatarConfig } from './avatar-composer.js';
import {
  CREW_NAME_POOL,
  IDENTITY_CHANGED,
  assignCrewNames,
  resolveAgentNames,
  resolveDisplayName,
  resolveRoleLabel,
  resolveStudioIdentity,
  saveIdentity,
} from './identity.js';

describe('local crew profiles', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('provides a curated pool of >=200 distinct suffix-free names and resolves machine ids cleanly', () => {
    expect(CREW_NAME_POOL.length).toBeGreaterThanOrEqual(200);
    expect(new Set(CREW_NAME_POOL).size).toBe(CREW_NAME_POOL.length);
    for (const name of CREW_NAME_POOL) {
      expect(name).toMatch(/^[A-Z][a-z]+$/);
    }

    expect(resolveDisplayName('pm-overlord', 'pm-overlord')).toBe('Atlas');
    expect(resolveDisplayName('core-engineer', 'core-engineer')).toBe('Ada');
    expect(resolveDisplayName('ui-engineer', 'ui-engineer')).toBe('Juno');
    expect(resolveDisplayName('qa-verifier', 'qa-verifier')).toBe('Lin');
    expect(resolveDisplayName('qa-verifier', 'Marin')).toBe('Marin');

    const qaVariant = resolveDisplayName('qa-verifier-2', 'qa-verifier-2');
    expect(qaVariant).not.toBe('Lin 2');
    expect(qaVariant).not.toMatch(/\s\d+$/);
    expect(CREW_NAME_POOL).toContain(qaVariant);

    const workerName = resolveDisplayName('worker-41', 'worker-41');
    expect(workerName).toMatch(/^[A-Z][a-z]+$/);
    expect(workerName).not.toMatch(/\s\d+$/);

    const legacyNumbered = resolveDisplayName('worker-99', 'Echo 42');
    expect(legacyNumbered).not.toMatch(/\s\d+$/);
    expect(CREW_NAME_POOL).toContain(legacyNumbered);
  });

  it('assigns unique names across 50 generated ids and stays stable when agents are added or removed', () => {
    const generated = Array.from({ length: 50 }, (_, i) => `worker-${i + 1}`);
    const roster = ['core-engineer', 'ui-engineer', 'ui-engineer-2', ...generated];
    const assigned = assignCrewNames(roster);

    expect(assigned.size).toBe(roster.length);
    expect(assigned.get('core-engineer')).toBe('Ada');
    expect(assigned.get('ui-engineer')).toBe('Juno');
    expect(assigned.get('ui-engineer-2')).not.toBe('Juno 2');
    expect(new Set(assigned.values()).size).toBe(roster.length);
    for (const name of assigned.values()) {
      expect(name).not.toMatch(/\s\d+$/);
      expect(name).not.toMatch(/\d/);
    }

    const base = ['core-engineer', 'worker-alpha', 'worker-beta', 'worker-gamma'];
    const baseAssigned = assignCrewNames(base);
    const expanded = assignCrewNames([...base, 'zzz-extra-worker', '000-new-worker']);
    const reduced = assignCrewNames(['core-engineer', 'worker-alpha', 'worker-gamma']);

    for (const id of base) {
      expect(expanded.get(id)).toBe(baseAssigned.get(id));
    }
    expect(reduced.get('core-engineer')).toBe(baseAssigned.get('core-engineer'));
    expect(reduced.get('worker-alpha')).toBe(baseAssigned.get('worker-alpha'));
    expect(reduced.get('worker-gamma')).toBe(baseAssigned.get('worker-gamma'));
  });

  it('derives clean role labels from agent ids', () => {
    expect(resolveRoleLabel('core-engineer')).toBe('Core Engineer');
    expect(resolveRoleLabel('ui-engineer')).toBe('UI Engineer');
    expect(resolveRoleLabel('ui-engineer-2')).toBe('UI Engineer');
    expect(resolveRoleLabel('pm-overlord')).toBe('PM');
    expect(resolveRoleLabel('qa-verifier')).toBe('QA Verifier');
    expect(resolveRoleLabel('iso-artist')).toBe('Iso Artist');
    expect(resolveRoleLabel('avatar-artist')).toBe('Avatar Artist');
    expect(resolveRoleLabel('release-engineer')).toBe('Release Engineer');
    expect(resolveRoleLabel('server-engineer')).toBe('Server Engineer');
    expect(resolveRoleLabel('ops-engineer')).toBe('Ops Engineer');
    expect(resolveRoleLabel('worker-41')).toBe('Agent');
    expect(resolveRoleLabel('worker-41', 'subagent')).toBe('Subagent');
    expect(resolveRoleLabel('lead-x', 'pm')).toBe('PM');
  });

  it('persists edits per agent, retaining server-owned attributes and restoring live defaults', () => {
    const prefs = new Map<string, string>();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => prefs.get(key),
        setItem: (key: string, value: string) => prefs.set(key, value),
        removeItem: (key: string) => prefs.delete(key),
      },
      dispatchEvent,
    });
    const live = composeAvatarConfig('server-seed');
    const next = composeAvatarConfig('alternate', { hair: 'mohawk', quirk: 'pixel_cat' });
    saveIdentity('ui-engineer', { displayName: 'Finn', avatar: next });
    expect(dispatchEvent.mock.calls[0]?.[0]?.type).toBe(IDENTITY_CHANGED);
    expect(resolveDisplayName('ui-engineer', 'ui-engineer')).toBe('Finn');
    const rosterAssigned = assignCrewNames(['ui-engineer', 'ui-engineer-2']);
    expect(resolveDisplayName('ui-engineer', 'ui-engineer', rosterAssigned)).toBe('Finn');
    expect(resolveStudioIdentity('ui-engineer', 'ui-engineer', live, rosterAssigned).displayName).toBe('Finn');
    expect(resolveStudioIdentity('ui-engineer', 'ui-engineer', live).avatar)
      .toMatchObject({ hair: 'mohawk', quirk: 'pixel_cat', badge: live.badge, seed: live.seed });
    expect(resolveDisplayName('qa-verifier', 'qa-verifier')).toBe('Lin');
    saveIdentity('ui-engineer', null);
    expect(resolveStudioIdentity('ui-engineer', 'ui-engineer', live)).toEqual({ displayName: 'Juno', avatar: live });
  });

  it('renders customization controls for a named crew member without changing their role', () => {
    const simulation = new StudioSimulation({ showDemoCrew: true });
    simulation.sync({ snapshot: {
      counts: { backlog: 0, ready: 0, in_progress: 0, review: 0, blocked: 0, done: 0, archived: 0 },
      cards: [], active_agents: [], latest_event_seq: 0, ready_count: 0, truncated: false,
    } });
    const lead = simulation.getActors().find(actor => actor.role === 'pm');
    if (!lead) throw new Error('Missing demo lead');
    const markup = renderToStaticMarkup(createElement(CrewEditor, { actor: lead, close: () => undefined }));
    expect(markup).toContain('value="Ada"');
    expect(markup).toContain('Desk companion');
    expect(markup).toContain('Restore defaults');
    expect(markup.match(/<select/g)).toHaveLength(7);
    expect(simulation.getActors().filter(actor => actor.role === 'subagent')).toHaveLength(6);
  });

  it('falls back to live data if preferences are damaged', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => '{"displayName":"A","avatar":{"hair":"invalid"}}' } });
    const avatar = composeAvatarConfig('artist');
    expect(resolveStudioIdentity('artist', 'Aya', avatar)).toEqual({ displayName: 'Aya', avatar });
  });

  it('applies web identity precedence (localStorage > agent-chosen > pool) and preserves duplicate chosen names without digits', () => {
    const prefs = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => prefs.get(key) ?? null,
        setItem: (key: string, value: string) => prefs.set(key, value),
        removeItem: (key: string) => prefs.delete(key),
      },
      dispatchEvent: vi.fn(),
    });

    const avatar = composeAvatarConfig('crew-seed');
    saveIdentity('worker-override', { displayName: 'LocalBoss', avatar });

    const resolved = resolveAgentNames([
      { id: 'worker-override', display_name: 'Sora' },
      { id: 'core-engineer', display_name: 'Maya' },
      { id: 'ui-engineer', display_name: 'Maya' },
      { id: 'worker-legacy-num', display_name: 'Echo 42' },
      { id: 'worker-raw-id', display_name: 'worker_raw_id' },
      { id: 'worker-generic', display_name: 'Subagent' },
      { id: 'clovis', display_name: 'clovis' },
    ]);

    expect(resolved.get('worker-override')).toBe('LocalBoss');
    expect(resolved.get('core-engineer')).toBe('Maya');
    expect(resolved.get('ui-engineer')).toBe('Maya');
    expect(CREW_NAME_POOL).toContain(resolved.get('worker-legacy-num'));
    expect(CREW_NAME_POOL).toContain(resolved.get('worker-raw-id'));
    expect(CREW_NAME_POOL).toContain(resolved.get('worker-generic'));
    expect(CREW_NAME_POOL).toContain(resolved.get('clovis'));
  });
});
