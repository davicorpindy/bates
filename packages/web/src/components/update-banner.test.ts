import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SSE_EVENT_TYPES,
  parseUpdateAvailableSseEvent,
  subscribeToBoardEvents,
} from '../api/client.js';
import {
  UPDATE_CLI_COMMAND,
  UpdateBanner,
  formatAskAgentUpdatePrompt,
  formatVersionTag,
  resolveUpdateBannerMode,
} from './UpdateBanner.js';

const originalEventSource = globalThis.EventSource;

afterEach(() => {
  globalThis.EventSource = originalEventSource;
  vi.restoreAllMocks();
});

describe('UpdateBanner component and helpers', () => {
  it('formats version tags and resolves display mode deterministically', () => {
    expect(formatVersionTag('0.6.0')).toBe('v0.6.0');
    expect(formatVersionTag('v0.6.0')).toBe('v0.6.0');
    expect(formatVersionTag('V0.6.1-rc.1')).toBe('v0.6.1-rc.1');
    expect(formatVersionTag('')).toBe('');
    expect(formatVersionTag(null)).toBe('');

    expect(
      resolveUpdateBannerMode({
        versionMismatchDetected: false,
        updateInfo: null,
      }),
    ).toBe('hidden');

    expect(
      resolveUpdateBannerMode({
        versionMismatchDetected: false,
        updateInfo: {
          current_version: '0.6.0',
          latest_version: '0.6.0',
          update_available: false,
          release_url: null,
        },
      }),
    ).toBe('hidden');

    expect(
      resolveUpdateBannerMode({
        versionMismatchDetected: false,
        updateInfo: {
          current_version: '0.5.0-dev',
          latest_version: '0.6.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        },
      }),
    ).toBe('update');

    // Mismatch reload bar takes precedence over background update pill
    expect(
      resolveUpdateBannerMode({
        versionMismatchDetected: true,
        updateInfo: {
          current_version: '0.5.0-dev',
          latest_version: '0.6.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        },
      }),
    ).toBe('reload');
  });

  it('renders null when up to date', () => {
    const htmlUpToDate = renderToStaticMarkup(
      createElement(UpdateBanner, {
        serverVersion: '0.6.0',
        versionMismatchDetected: false,
        updateInfo: {
          current_version: '0.6.0',
          latest_version: '0.6.0',
          update_available: false,
          release_url: null,
        },
      }),
    );
    expect(htmlUpToDate).toBe('');

    const htmlEmpty = renderToStaticMarkup(createElement(UpdateBanner, {}));
    expect(htmlEmpty).toBe('');
  });

  it('renders reload bar when versionMismatchDetected is true', () => {
    const html = renderToStaticMarkup(
      createElement(UpdateBanner, {
        serverVersion: '0.6.1',
        versionMismatchDetected: true,
      }),
    );
    expect(html).toContain('Server updated');
    expect(html).toContain('(v0.6.1)');
    expect(html).toContain('Reload UI');
    expect(html).toContain('Reload');
  });

  it('renders compact Update pill with safe changelog link and CLI command when update is available', () => {
    const html = renderToStaticMarkup(
      createElement(UpdateBanner, {
        updateInfo: {
          current_version: '0.5.0-dev',
          latest_version: '0.6.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0',
        },
      }),
    );
    expect(html).toContain('Update v0.6.0');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain('https://github.com/davicorpindy/bureauhaus/releases/tag/v0.6.0');
    expect(html).toContain(UPDATE_CLI_COMMAND);
    expect(UPDATE_CLI_COMMAND).toBe('b8s update');
    expect(html).toContain('Ask Agent');
    expect(html).toContain(
      'Update Bureauhaus to v0.6.0 by running b8s update',
    );
  });

  it('formats Ask Agent update prompts with version tags and fallback', () => {
    expect(formatAskAgentUpdatePrompt('0.6.0')).toBe(
      'Update Bureauhaus to v0.6.0 by running b8s update',
    );
    expect(formatAskAgentUpdatePrompt('v0.6.1')).toBe(
      'Update Bureauhaus to v0.6.1 by running b8s update',
    );
    expect(formatAskAgentUpdatePrompt('V0.6.2-rc.1')).toBe(
      'Update Bureauhaus to v0.6.2-rc.1 by running b8s update',
    );
    expect(formatAskAgentUpdatePrompt(null)).toBe(
      'Update Bureauhaus by running b8s update',
    );
    expect(formatAskAgentUpdatePrompt(undefined)).toBe(
      'Update Bureauhaus by running b8s update',
    );
    expect(formatAskAgentUpdatePrompt('   ')).toBe(
      'Update Bureauhaus by running b8s update',
    );
  });

  it('omits Changelog link when release_url is null while keeping copy actions', () => {
    const html = renderToStaticMarkup(
      createElement(UpdateBanner, {
        updateInfo: {
          current_version: '0.9.0',
          latest_version: '0.9.1',
          update_available: true,
          release_url: null,
        },
      }),
    );
    expect(html).not.toContain('Changelog');
    expect(html).toContain('b8s update');
    expect(html).toContain('Ask Agent');
    expect(html).toContain(
      'Update Bureauhaus to v0.9.1 by running b8s update',
    );
  });
});

describe('update.available SSE parsing and subscription', () => {
  it('registers update.available in SSE_EVENT_TYPES and parses valid payloads', () => {
    expect(SSE_EVENT_TYPES).toContain('update.available');

    const direct = parseUpdateAvailableSseEvent(
      JSON.stringify({
        current_version: '0.9.0',
        latest_version: '0.9.1',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.1',
        checked_at: '2026-12-14T21:00:00.000Z',
        source: 'network',
      }),
    );
    expect(direct).toEqual({
      current_version: '0.9.0',
      latest_version: '0.9.1',
      update_available: true,
      release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.1',
      checked_at: '2026-12-14T21:00:00.000Z',
      source: 'network',
    });

    const wrapped = parseUpdateAvailableSseEvent(
      JSON.stringify({
        event_type: 'update.available',
        update: {
          current_version: ' 0.9.0 ',
          latest_version: null,
          update_available: false,
          release_url: '   ',
        },
      }),
    );
    expect(wrapped).toEqual({
      current_version: '0.9.0',
      latest_version: null,
      update_available: false,
      release_url: null,
      checked_at: undefined,
      source: undefined,
    });

    expect(parseUpdateAvailableSseEvent('not-json')).toBeNull();
    expect(parseUpdateAvailableSseEvent(JSON.stringify({ update_available: true }))).toBeNull();
    expect(
      parseUpdateAvailableSseEvent(
        JSON.stringify({
          current_version: '0.9.0',
          latest_version: 123,
          update_available: true,
        }),
      ),
    ).toBeNull();
  });

  it('invokes onUpdateAvailable when update.available SSE frames arrive', () => {
    const listeners = new Map<string, (event: MessageEvent<string>) => void>();
    const closeSpy = vi.fn();

    class FakeEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((event: MessageEvent<string>) => void) | null = null;
      constructor(public readonly url: string) {}
      addEventListener(type: string, listener: EventListener) {
        listeners.set(type, listener as (event: MessageEvent<string>) => void);
      }
      close() {
        closeSpy();
      }
    }

    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

    const received: Array<ReturnType<typeof parseUpdateAvailableSseEvent>> = [];
    const unsubscribe = subscribeToBoardEvents({
      baseUrl: 'http://127.0.0.1:8765',
      sinceSeq: 10,
      onEvent: () => undefined,
      onUpdateAvailable: (info) => {
        received.push(info);
      },
      onStatusChange: () => undefined,
    });

    const handler = listeners.get('update.available');
    expect(handler).toBeTypeOf('function');

    handler?.(
      new MessageEvent('update.available', {
        data: JSON.stringify({
          current_version: '0.9.0',
          latest_version: '0.9.1',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.1',
          source: 'network',
        }),
      }),
    );

    handler?.(new MessageEvent('update.available', { data: '{bad json' }));

    expect(received).toEqual([
      {
        current_version: '0.9.0',
        latest_version: '0.9.1',
        update_available: true,
        release_url: 'https://github.com/davicorpindy/bureauhaus/releases/tag/v0.9.1',
        checked_at: undefined,
        source: 'network',
      },
    ]);

    unsubscribe();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
