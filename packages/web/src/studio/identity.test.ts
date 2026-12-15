import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CrewEditor } from '../components/CrewEditor.js';
import { StudioSimulation } from './renderer.js';
import { composeAvatarConfig } from './avatar-composer.js';
import { IDENTITY_CHANGED, resolveDisplayName, resolveStudioIdentity, saveIdentity } from './identity.js';

describe('local crew profiles', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps friendly names and translates machine identifiers consistently', () => {
    expect(resolveDisplayName('qa-verifier', 'Marin')).toBe('Marin');
    expect(resolveDisplayName('qa-verifier-2', 'qa-verifier-2')).toBe('Lin 2');
    expect(resolveDisplayName('worker-41', 'worker-41')).toMatch(/^[A-Z][a-z]+ [0-9]{2}$/);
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
});
