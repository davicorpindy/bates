import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PixelStudio } from './PixelStudio.js';

describe('PixelStudio lighting clock default', () => {
  it('defaults to Live Clock when initialHour is omitted and renders local HUD time', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const markup = renderToStaticMarkup(createElement(PixelStudio, { nowMs }));

    expect(markup).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );
    expect(markup).toContain('>09:30<');
  });

  it('starts in manual mode with Live Clock inactive when initialHour is provided', () => {
    const nowMs = new Date(2026, 5, 1, 9, 30, 0).getTime();
    const markup = renderToStaticMarkup(
      createElement(PixelStudio, { nowMs, initialHour: 17.5 }),
    );

    expect(markup).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Live Clock<\/button>/,
    );
    expect(markup).toContain('>17:30<');
    expect(markup).not.toContain('>09:30<');
  });
});
