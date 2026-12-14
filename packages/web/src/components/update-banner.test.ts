import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  UPDATE_CLI_COMMAND,
  UpdateBanner,
  formatVersionTag,
  resolveUpdateBannerMode,
} from './UpdateBanner.js';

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
  });
});
