import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../App.js';
import { Appearance } from './Appearance.js';
import { UpdateBanner } from './UpdateBanner.js';

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

function readSource(relativeToComponents: string): string {
  return readFileSync(path.resolve(componentsDir, relativeToComponents), 'utf8');
}

describe('UI-01 Shell Chrome, Command Bar & Semantic Tokens', () => {
  it('renders dedicated left <aside> rail with BATES header lockup, primary nav, and footer version/status without stacked badge pill', () => {
    const markup = renderToStaticMarkup(createElement(App));

    expect(markup).toContain('<aside aria-label="Primary Sidebar"');
    expect(markup).toContain('lg:w-52');
    expect(markup).toContain('BATES');
    expect(markup).toContain('Agent Control Plane');
    expect(markup).not.toContain('>OPS<');

    expect(markup).toContain('data-testid="sidebar-footer"');
    expect(markup).toContain('data-testid="sidebar-version"');
    expect(markup).toContain('data-testid="mobile-version"');

    expect(markup).toContain('Graph');
    expect(markup).toContain('Kanban');
    expect(markup).toContain('Decisions');
    expect(markup).toContain('Releases');
    expect(markup).toContain('Studio');
    expect(markup).toContain('bh-touch-target');
    expect(markup).toContain('--bh-surface-hover');
    expect(markup).toContain('--bh-state-doing');
  });

  it('renders single-row command bar with New Card CTA, search input, Dept/Priority popovers, InboxBell, Appearance, and right-anchored Settings popover', () => {
    const markup = renderToStaticMarkup(createElement(App));

    expect(markup).toContain('data-testid="command-bar"');
    expect(markup).toContain('aria-label="Active Project"');
    expect(markup).toContain('data-testid="new-card-button"');
    expect(markup).toContain('bg-[var(--bh-state-doing)]');
    expect(markup).toContain('text-[var(--bh-on-accent)]');
    expect(markup).toContain('aria-label="Filter cards"');
    expect(markup).toContain('Filter cards (/)');
    expect(markup).toContain('w-36 min-w-0 shrink-0 sm:w-44 xl:w-52');
    expect(markup).toContain('flex min-h-[36px] flex-wrap items-center justify-between gap-2 2xl:flex-nowrap');
    expect(markup).toContain('data-testid="dept-filter-button"');
    expect(markup).toContain('data-testid="dept-filter-popover"');
    expect(markup).toContain('data-testid="priority-filter-button"');
    expect(markup).toContain('data-testid="priority-filter-popover"');
    expect(markup).toContain('data-testid="inbox-bell-button"');
    expect(markup).toContain('aria-label="Appearance"');
    expect(markup).toContain('data-testid="settings-menu-button"');
    expect(markup).toContain('data-testid="settings-popover"');
  });

  it('contains zero raw <details>, <summary>, or <progress> browser elements across App, Appearance, and UpdateBanner', () => {
    const appSrc = readSource('../App.tsx');
    const appearanceSrc = readSource('./Appearance.tsx');
    const updateBannerSrc = readSource('./UpdateBanner.tsx');

    for (const src of [appSrc, appearanceSrc, updateBannerSrc]) {
      expect(src).not.toMatch(/<details\b/);
      expect(src).not.toMatch(/<summary\b/);
      expect(src).not.toMatch(/<progress\b/);
    }
    expect(appSrc).toContain('role="progressbar"');
    expect(appSrc).toContain('aria-label="Project completion"');

    const markup = renderToStaticMarkup(createElement(App));
    expect(markup).not.toMatch(/<details\b/);
    expect(markup).not.toMatch(/<summary\b/);
    expect(markup).not.toMatch(/<progress\b/);
  });

  it('mounts <main> inside a flex-1 min-h-0 overflow-hidden row alongside sibling ActivityLog container', () => {
    const appSrc = readSource('../App.tsx');
    expect(appSrc).toContain('<div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">');
    expect(appSrc).toContain('<main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">');

    const markup = renderToStaticMarkup(createElement(App));
    expect(markup).toContain('<main class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">');
  });

  it('eliminates raw hardcoded hex/rgba colors in App and UpdateBanner chrome and uses --bh-* semantic tokens', () => {
    const appSrc = readSource('../App.tsx');
    const updateBannerSrc = readSource('./UpdateBanner.tsx');

    expect(appSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(appSrc).not.toMatch(/rgba\(/);
    expect(updateBannerSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(updateBannerSrc).not.toMatch(/rgba\(/);

    const appearanceMarkup = renderToStaticMarkup(
      createElement(Appearance, { theme: 'dark', onChange: () => undefined }),
    );
    expect(appearanceMarkup).toContain('backdrop:bg-[var(--bh-scrim)]');
    expect(appearanceMarkup).toContain('hover:bg-[var(--bh-surface-hover)]');

    const updateMarkup = renderToStaticMarkup(
      createElement(UpdateBanner, {
        updateInfo: {
          current_version: '1.2.1',
          latest_version: '1.3.0',
          update_available: true,
          release_url: 'https://github.com/davicorpindy/bates/releases/tag/v1.3.0',
        },
      }),
    );
    expect(updateMarkup).toContain('var(--bh-state-todo)');

    const reloadMarkup = renderToStaticMarkup(
      createElement(UpdateBanner, {
        serverVersion: '1.3.0',
        versionMismatchDetected: true,
      }),
    );
    expect(reloadMarkup).toContain('var(--bh-state-review)');
  });
});
