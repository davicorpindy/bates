import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = resolve(THIS_DIR, '..');
const TOKENS_CSS = readFileSync(resolve(THIS_DIR, 'tokens.css'), 'utf8');

const ALL_THEMES = [
  'dark',
  'light',
  'nord',
  'gruvbox',
  'tokyo-night',
  'solarized',
  'contrast',
] as const;

const SCOPED_COMPONENTS = [
  'components/InboxBell.tsx',
  'components/GovernanceBanner.tsx',
  'components/WorkMetricsBadge.tsx',
  'components/AuthModal.tsx',
  'components/QrModal.tsx',
  'components/SetupGuideModal.tsx',
  'components/ProjectManagerModal.tsx',
] as const;

const MODAL_COMPONENTS = [
  'components/AuthModal.tsx',
  'components/QrModal.tsx',
  'components/SetupGuideModal.tsx',
  'components/ProjectManagerModal.tsx',
] as const;

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got: ${hex}`);
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseRootTokens(css: string): Record<string, string> {
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch?.[1]) {
    throw new Error('Could not locate :root token block in tokens.css');
  }
  const tokens: Record<string, string> = {};
  for (const match of rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

function parseThemeBlocks(css: string): Record<string, Record<string, string>> {
  const themes: Record<string, Record<string, string>> = {};
  const blockPattern = /(?::root,\s*)?\[data-theme="([^"]+)"\]\s*\{([\s\S]*?)\}/g;
  for (const match of css.matchAll(blockPattern)) {
    const themeName = match[1]!;
    const body = match[2]!;
    const tokens: Record<string, string> = {};
    for (const decl of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      tokens[decl[1]!] = decl[2]!.trim();
    }
    themes[themeName] = tokens;
  }
  return themes;
}

describe('tokens.css semantic tokens, hygiene, and 7-theme WCAG AA contrast', () => {
  it('defines semantic and legacy typography tokens without global Tailwind utility overrides', () => {
    const rootTokens = parseRootTokens(TOKENS_CSS);
    expect(rootTokens['--bh-text-meta']).toBe('0.75rem');
    expect(rootTokens['--bh-text-label']).toBe('0.8125rem');
    expect(rootTokens['--bh-text-copy']).toBe('0.875rem');
    expect(rootTokens['--bh-meta']).toBe('var(--bh-text-meta)');
    expect(rootTokens['--bh-label']).toBe('var(--bh-text-label)');
    expect(rootTokens['--bh-copy']).toBe('var(--bh-text-copy)');

    expect(TOKENS_CSS).not.toContain('[class~="text-[9px]"]');
    expect(TOKENS_CSS).not.toContain('[class~="text-[10px]"]');
    expect(TOKENS_CSS).not.toContain('[class~="text-[11px]"]');
    expect(TOKENS_CSS).not.toContain('[class~="text-[12px]"]');
    expect(TOKENS_CSS).not.toContain('[class~="text-[13px]"]');

    expect(TOKENS_CSS).toContain('prefers-reduced-motion: reduce');
    expect(TOKENS_CSS).toContain(':focus-visible');
    expect(TOKENS_CSS).toContain('@media (pointer: coarse)');
    expect(TOKENS_CSS).toContain('min-height: 44px');
    expect(TOKENS_CSS).toContain('min-width: 44px');
  });

  it('defines every required semantic and legacy color token across all 7 themes', () => {
    const themes = parseThemeBlocks(TOKENS_CSS);
    expect(Object.keys(themes).sort()).toEqual([...ALL_THEMES].sort());

    const requiredColorVars = [
      '--bh-bg-canvas',
      '--bh-bg-surface',
      '--bh-bg-elevated',
      '--bh-surface-hover',
      '--bh-scrim',
      '--bh-border-hairline',
      '--bh-border-strong',
      '--bh-border-active',
      '--bh-text-primary',
      '--bh-text-secondary',
      '--bh-text-muted',
      '--bh-on-accent',
      '--faint',
      '--bh-dept-core',
      '--bh-dept-qa',
      '--bh-dept-art',
      '--bh-dept-sound',
      '--bh-dept-release',
      '--bh-state-proposed',
      '--bh-state-todo',
      '--bh-state-doing',
      '--bh-state-review',
      '--bh-state-blocked',
      '--bh-state-done',
      '--bh-state-yolo',
      '--bh-state-ask',
      '--bh-priority-p0',
      '--bh-priority-p0-bg',
      '--bh-priority-p1',
      '--bh-priority-p1-bg',
      '--bh-priority-p2',
      '--bh-priority-p2-bg',
      '--bh-priority-p3',
      '--bh-priority-p3-bg',
    ];

    for (const themeName of ALL_THEMES) {
      const vars = themes[themeName]!;
      for (const token of requiredColorVars) {
        expect(vars[token], `${themeName} missing ${token}`).toBeTruthy();
      }
    }
  });

  it('meets WCAG AA contrast (>= 4.5:1 text, >= 3:1 borders/UI) across all 7 themes', () => {
    const themes = parseThemeBlocks(TOKENS_CSS);

    const surfaceTokens = [
      '--bh-bg-canvas',
      '--bh-bg-surface',
      '--bh-bg-elevated',
      '--bh-surface-hover',
    ] as const;

    const textTokens = [
      '--bh-text-primary',
      '--bh-text-secondary',
      '--bh-text-muted',
      '--faint',
      '--bh-dept-core',
      '--bh-dept-qa',
      '--bh-dept-art',
      '--bh-dept-sound',
      '--bh-dept-release',
      '--bh-state-proposed',
      '--bh-state-todo',
      '--bh-state-doing',
      '--bh-state-review',
      '--bh-state-blocked',
      '--bh-state-done',
      '--bh-state-yolo',
      '--bh-state-ask',
      '--bh-priority-p0',
      '--bh-priority-p1',
      '--bh-priority-p2',
      '--bh-priority-p3',
    ] as const;

    const borderTokens = [
      '--bh-border-hairline',
      '--bh-border-strong',
      '--bh-border-active',
    ] as const;

    const accentFills = [
      '--bh-state-doing',
      '--bh-state-todo',
      '--bh-state-review',
      '--bh-state-blocked',
      '--bh-state-ask',
      '--bh-priority-p0',
    ] as const;

    for (const themeName of ALL_THEMES) {
      const vars = themes[themeName]!;

      for (const bgToken of surfaceTokens) {
        const bg = vars[bgToken]!;
        for (const fgToken of textTokens) {
          const fg = vars[fgToken]!;
          const ratio = contrastRatio(fg, bg);
          expect(
            ratio,
            `${themeName}: ${fgToken} (${fg}) on ${bgToken} (${bg}) = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(4.5);
        }

        for (const borderToken of borderTokens) {
          const border = vars[borderToken]!;
          const ratio = contrastRatio(border, bg);
          expect(
            ratio,
            `${themeName}: ${borderToken} (${border}) on ${bgToken} (${bg}) = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }

      for (const level of ['p0', 'p1', 'p2', 'p3'] as const) {
        const fg = vars[`--bh-priority-${level}`]!;
        const bg = vars[`--bh-priority-${level}-bg`]!;
        const ratio = contrastRatio(fg, bg);
        expect(
          ratio,
          `${themeName}: --bh-priority-${level} (${fg}) on --bh-priority-${level}-bg (${bg}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const onAccent = vars['--bh-on-accent']!;
      for (const fillToken of accentFills) {
        const fill = vars[fillToken]!;
        const ratio = contrastRatio(onAccent, fill);
        expect(
          ratio,
          `${themeName}: --bh-on-accent (${onAccent}) on ${fillToken} (${fill}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('Scoped UI-06 components token & modal hygiene', () => {
  it('contains zero hardcoded hex colors or dark-only rgba() values in the 7 scoped components', () => {
    for (const relPath of SCOPED_COMPONENTS) {
      const source = readFileSync(resolve(WEB_SRC_DIR, relPath), 'utf8');
      const hexMatches = source.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
      expect(hexMatches, `${relPath} has hardcoded hex colors: ${hexMatches.join(', ')}`).toEqual([]);

      const rgbaMatches = source.match(/rgba\s*\(/gi) ?? [];
      expect(rgbaMatches, `${relPath} has hardcoded rgba() values`).toEqual([]);
    }
  });

  it('uses semantic var(--bh-scrim) on all 4 scoped modal backdrops instead of bg-black/75', () => {
    for (const relPath of MODAL_COMPONENTS) {
      const source = readFileSync(resolve(WEB_SRC_DIR, relPath), 'utf8');
      expect(source, `${relPath} should use var(--bh-scrim)`).toContain('var(--bh-scrim)');
      expect(source, `${relPath} should not use hardcoded bg-black/75`).not.toContain('bg-black/75');
    }
  });
});
