import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  type BoardCardView,
  buildProjectScopedUrl,
  cardToView,
  extractMetaBearerToken,
} from '../api/client.js';
import { CardModal } from './CardModal.js';
import { MarkdownView, sanitizeMarkdownUrl } from './MarkdownView.js';

function makeCardView(overrides: Partial<BoardCardView> = {}): BoardCardView {
  const base = cardToView({
    id: 't_031',
    title: 'Zero-XSS MarkdownView & OCC Editor',
    description: '## Scope\n\n- [x] Safe markdown\n- [ ] Two-way feedback',
    column: 'review',
    priority: 'P0',
    rank: '000010',
    department: 'art',
    repo: 'bureauhaus',
    branch: 'feat/t031-web-editor-switcher',
    worktree_path: '.worktrees/t_031',
    pr_url: null,
    target_release: 'v0.3.0',
    semver_bump: 'minor',
    version: 3,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: ['ui', 'markdown'],
    metadata_json: '{}',
    created_at: '2026-12-14T00:00:00.000Z',
    updated_at: '2026-12-14T01:00:00.000Z',
  });
  return {
    ...base,
    ...overrides,
  };
}

describe('MarkdownView XSS safety and rendering', () => {
  it('neutralizes script tags, inline HTML handlers, and javascript:/data: links', () => {
    const hostile = [
      '# Title <script>alert("xss")</script>',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[evil js](javascript:alert(1)) and [evil data](data:text/html,<script>alert(1)</script>)',
      '',
      '[safe link](https://bureauhaus.dev/docs?a=1&b=2)',
    ].join('\n');

    const markup = renderToStaticMarkup(
      createElement(MarkdownView, { content: hostile }),
    );

    expect(markup).not.toContain('<script');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('href="javascript:');
    expect(markup).not.toContain('href="data:');
    expect(markup).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(markup).toContain(
      '<a href="https://bureauhaus.dev/docs?a=1&amp;b=2" target="_blank" rel="noreferrer"',
    );

    expect(sanitizeMarkdownUrl('https://example.com')).toBe('https://example.com/');
    expect(sanitizeMarkdownUrl('http://127.0.0.1:4242/api')).toBe(
      'http://127.0.0.1:4242/api',
    );
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownUrl('data:text/html,boom')).toBeNull();
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBeNull();
  });

  it('renders headings, inline formatting, snake_case preservation, code blocks, lists, checklists, blockquotes, and tables', () => {
    const md = [
      '# Heading One',
      '## Heading Two',
      '### Heading Three',
      '#### Heading Four',
      '',
      'Paragraph with **bold**, *italic*, `inline_code`, and test_exit_code preserved.',
      '',
      '> Quoted policy note with **emphasis**.',
      '',
      '```ts',
      'const safe = "<b>escaped</b>";',
      '```',
      '',
      '- Unordered A',
      '* Unordered B',
      '',
      '1. Ordered first',
      '2. Ordered second',
      '',
      '- [ ] Pending item',
      '- [x] Completed item',
      '',
      '| Column | Status |',
      '| :--- | ---: |',
      '| Ready | 4 |',
      '| Review | 2 |',
    ].join('\n');

    const markup = renderToStaticMarkup(
      createElement(MarkdownView, { content: md }),
    );

    expect(markup).toContain('<h1');
    expect(markup).toContain('<h2');
    expect(markup).toContain('<h3');
    expect(markup).toContain('<h4');
    expect(markup).toContain('<strong');
    expect(markup).toContain('<em');
    expect(markup).toContain('test_exit_code preserved.');
    expect(markup).toContain('<code');
    expect(markup).toContain('inline_code');
    expect(markup).toContain('<blockquote');
    expect(markup).toContain('<pre');
    expect(markup).toContain('&lt;b&gt;escaped&lt;/b&gt;');
    expect(markup).toContain('<ul');
    expect(markup).toContain('<ol');
    expect(markup).toContain('type="checkbox"');
    expect(markup).toContain('checked=""');
    expect(markup).toContain('<table');
    expect(markup).toContain('<th');
    expect(markup).toContain('Ready');
    expect(markup).toContain('Review');
  });
});

describe('CardModal editor and two-way feedback markup', () => {
  it('renders Markdown description, Edit button, Comments section, and Send Back with Feedback on review cards', () => {
    const reviewCard = makeCardView({ column: 'review' });
    const markup = renderToStaticMarkup(
      createElement(CardModal, {
        card: reviewCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-14T02:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(markup).toContain('Edit');
    expect(markup).toContain('Comments &amp; Agent Feedback');
    expect(markup).toContain('Post Comment');
    expect(markup).toContain('Send Back with Feedback');
    expect(markup).toContain('Safe markdown');
  });

  it('hides Send Back with Feedback when card is in ready column', () => {
    const readyCard = makeCardView({ column: 'ready' });
    const markup = renderToStaticMarkup(
      createElement(CardModal, {
        card: readyCard,
        receipts: [],
        artifacts: [],
        apiBaseUrl: '',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-14T02:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(markup).toContain('Post Comment');
    expect(markup).not.toContain('Send Back with Feedback');
  });
});

describe('API client auth bootstrap & project URL scoping helpers', () => {
  it('extractMetaBearerToken reads and trims <meta name="bureauhaus-token">', () => {
    const mockDoc = {
      querySelector(selector: string) {
        if (selector === 'meta[name="bureauhaus-token"]') {
          return {
            getAttribute(attr: string) {
              return attr === 'content' ? '  deadbeef01234567  ' : null;
            },
          };
        }
        return null;
      },
    };

    expect(extractMetaBearerToken(mockDoc)).toBe('deadbeef01234567');

    const emptyDoc = {
      querySelector: () => null,
    };
    expect(extractMetaBearerToken(emptyDoc)).toBe('');
  });

  it('buildProjectScopedUrl appends, preserves, or replaces ?project= cleanly', () => {
    expect(buildProjectScopedUrl('/api/cards', null)).toBe('/api/cards');
    expect(buildProjectScopedUrl('/api/cards', '   ')).toBe('/api/cards');
    expect(buildProjectScopedUrl('/api/cards', 'clovis')).toBe(
      '/api/cards?project=clovis',
    );
    expect(
      buildProjectScopedUrl('/api/board?include_done=true&limit=200', 'my repo'),
    ).toBe('/api/board?include_done=true&limit=200&project=my+repo');
    expect(
      buildProjectScopedUrl(
        'http://127.0.0.1:4242/api/events?since_seq=10&project=old#stream',
        'new-proj',
      ),
    ).toBe('http://127.0.0.1:4242/api/events?since_seq=10&project=new-proj#stream');
  });
});
