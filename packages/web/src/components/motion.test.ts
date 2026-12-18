import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  animateNumericValue,
  animatePopoverIn,
  animateSlideIn,
  animateStaggerIn,
  prefersReducedMotion,
} from './motion.js';
import { GraphView } from './GraphView.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const TOKENS_CSS = readFileSync(resolve(THIS_DIR, '../styles/tokens.css'), 'utf8');

function mockMatchMedia(matches: boolean): void {
  vi.stubGlobal('window', {
    matchMedia: vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('motion helper (reduced-motion safety)', () => {
  it('detects prefers-reduced-motion safely across environments', () => {
    expect(prefersReducedMotion()).toBe(false);

    mockMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);

    mockMatchMedia(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('snaps slide-in and popover targets visible and skips animation under reduced motion', () => {
    mockMatchMedia(true);
    const el = { style: { opacity: '0', transform: 'translateX(20px)' } } as unknown as HTMLElement;

    expect(animateSlideIn(el)).toBeNull();
    expect(el.style.opacity).toBe('');
    expect(el.style.transform).toBe('');

    el.style.opacity = '0';
    el.style.transform = 'scale(0.95)';
    expect(animatePopoverIn(el)).toBeNull();
    expect(el.style.opacity).toBe('');
    expect(el.style.transform).toBe('');
  });

  it('snaps staggered children visible and skips animation under reduced motion', () => {
    mockMatchMedia(true);
    const items = [
      { style: { opacity: '0', transform: 'translateY(8px)' } },
      { style: { opacity: '0', transform: 'translateY(8px)' } },
    ] as unknown as HTMLElement[];
    const container = {
      querySelectorAll: vi.fn(() => items),
    } as unknown as HTMLElement;

    expect(animateStaggerIn(container, '[data-motion-item="true"]')).toBeNull();
    for (const item of items) {
      expect(item.style.opacity).toBe('');
      expect(item.style.transform).toBe('');
    }
  });

  it('immediately resolves animateNumericValue under reduced motion', () => {
    mockMatchMedia(true);
    const onUpdate = vi.fn();
    const onComplete = vi.fn();

    const anim = animateNumericValue(30, 120, onUpdate, { onComplete });
    expect(anim).toBeNull();
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(120);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});

describe('.bh-slider styling and GraphView range sliders', () => {
  it('defines .bh-slider in tokens.css using semantic --bh-* tokens only (zero hardcoded hex)', () => {
    const start = TOKENS_CSS.indexOf('.bh-slider {');
    const end = TOKENS_CSS.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const sliderCss = TOKENS_CSS.slice(start, end);
    expect(sliderCss).toContain('var(--bh-border-active)');
    expect(sliderCss).toContain('var(--bh-bg-surface)');
    expect(sliderCss.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  it('renders GraphView gap and zoom range sliders alongside existing -/+ buttons', () => {
    const html = renderToStaticMarkup(
      createElement(GraphView, {
        cards: [],
        groups: [],
        dependencies: [],
        selectedCardId: null,
        selectedCardIds: new Set<string>(),
        onSelectCard: () => {},
        onToggleMultiSelect: () => {},
        onAddDependency: () => {},
        onRemoveDependency: () => {},
        onReorderGroup: async () => {},
      }),
    );

    expect(html).toContain('data-testid="graph-gap-slider"');
    expect(html).toContain('aria-label="Depth spacing"');
    expect(html).toContain('min="30"');
    expect(html).toContain('max="240"');
    expect(html).toContain('step="30"');
    expect(html).toContain('aria-label="Tighten depth spacing"');
    expect(html).toContain('aria-label="Widen depth spacing"');

    expect(html).toContain('data-testid="graph-zoom-slider"');
    expect(html).toContain('aria-label="Zoom level"');
    expect(html).toContain('min="0.25"');
    expect(html).toContain('max="2"');
    expect(html).toContain('step="0.05"');
    expect(html).toContain('aria-label="Zoom out"');
    expect(html).toContain('aria-label="Zoom in"');
    expect(html).toContain('bh-slider');
  });
});
