import type { Decision } from '@bates/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOTH_RUNTIME_DIRECTIVE,
  CAVEMAN_RUNTIME_DIRECTIVE,
  DEFAULT_INSTRUCTION_COMPRESSION_STYLE,
  INSTRUCTION_COMPRESSION_STYLES,
  PONYTAIL_RUNTIME_DIRECTIVE,
  compressInstructionMarkdown,
  estimateTokenCount,
  parseInstructionCompressionStyle,
  resolveInstructionCompressionStyle,
} from './compressor.js';

const FIXED_ISO = '2026-12-16T20:00:00.000Z';

function makeDecision(
  overrides: Partial<Decision> & Pick<Decision, 'id' | 'rule_key' | 'rule_value'>,
): Decision {
  return {
    title: 'Instruction compression style',
    rationale: 'Keep prompts concise',
    scope: 'global',
    scope_target: null,
    rule_kind: 'config',
    status: 'active',
    conflicts_with_id: null,
    review_after: null,
    source_hash: null,
    proposed_by_actor_type: 'user',
    proposed_by_actor_id: 'operator-1',
    approved_by: 'operator-1',
    approved_at: FIXED_ISO,
    version: 1,
    created_at: FIXED_ISO,
    updated_at: FIXED_ISO,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('instruction compression style parsing & resolution', () => {
  it('exposes expected style constants and defaults', () => {
    expect(INSTRUCTION_COMPRESSION_STYLES).toEqual(['off', 'caveman', 'ponytail', 'both']);
    expect(DEFAULT_INSTRUCTION_COMPRESSION_STYLE).toBe('both');
  });

  it('parses valid styles, aliases, and falls back to default on unknown input', () => {
    expect(parseInstructionCompressionStyle('off')).toBe('off');
    expect(parseInstructionCompressionStyle(' CAVEMAN ')).toBe('caveman');
    expect(parseInstructionCompressionStyle('Ponytail')).toBe('ponytail');
    expect(parseInstructionCompressionStyle('both')).toBe('both');
    expect(parseInstructionCompressionStyle('none')).toBe('off');
    expect(parseInstructionCompressionStyle('false')).toBe('off');
    expect(parseInstructionCompressionStyle('0')).toBe('off');
    expect(parseInstructionCompressionStyle('all')).toBe('both');
    expect(parseInstructionCompressionStyle(undefined)).toBe('both');
    expect(parseInstructionCompressionStyle(null)).toBe('both');
    expect(parseInstructionCompressionStyle('')).toBe('both');
    expect(parseInstructionCompressionStyle('unknown-mode')).toBe('both');
  });

  it('resolves style by explicit arg > env > active decision > default', () => {
    const decisions: Decision[] = [
      makeDecision({
        id: 'dec_proposed',
        rule_key: 'bates:instruction_style',
        rule_value: 'off',
        status: 'proposed',
      }),
      makeDecision({
        id: 'dec_legacy_key',
        rule_key: 'instruction_style',
        rule_value: 'ponytail',
        status: 'active',
      }),
      makeDecision({
        id: 'dec_bates_key',
        rule_key: 'bates:instruction_style',
        rule_value: 'caveman',
        status: 'active',
      }),
    ];

    vi.stubEnv('BATES_INSTRUCTION_STYLE', 'off');
    expect(resolveInstructionCompressionStyle(decisions, 'ponytail')).toBe('ponytail');
    expect(resolveInstructionCompressionStyle(decisions)).toBe('off');

    vi.stubEnv('BATES_INSTRUCTION_STYLE', undefined);
    expect(resolveInstructionCompressionStyle(decisions)).toBe('caveman');
    expect(
      resolveInstructionCompressionStyle([
        makeDecision({
          id: 'dec_only_short',
          rule_key: 'instruction_style',
          rule_value: 'ponytail',
        }),
      ]),
    ).toBe('ponytail');
    expect(resolveInstructionCompressionStyle([])).toBe('both');
  });
});

describe('estimateTokenCount', () => {
  it('computes deterministic ceiling of UTF-8 byte length / 4', () => {
    expect(estimateTokenCount('')).toBe(0);
    expect(estimateTokenCount('abcd')).toBe(1);
    expect(estimateTokenCount('abcde')).toBe(2);
    expect(estimateTokenCount('éé')).toBe(1); // 4 UTF-8 bytes
    expect(estimateTokenCount('ééa')).toBe(2); // 5 UTF-8 bytes
  });
});

describe('compressInstructionMarkdown', () => {
  it('returns byte-identical output with zero savings when style is off', () => {
    const input =
      'In order to implement a solution for the bug, please note that you should utilize the helper.\n';
    const result = compressInstructionMarkdown(input, 'off');
    expect(result.markdown).toBe(input);
    expect(result.style).toBe('off');
    expect(result.rawBytes).toBe(Buffer.byteLength(input, 'utf8'));
    expect(result.compressedBytes).toBe(result.rawBytes);
    expect(result.savedBytes).toBe(0);
    expect(result.savedTokens).toBe(0);
    expect(result.savingsPercent).toBe(0);
  });

  it('applies caveman, ponytail, and both modes with measurable byte and token savings', () => {
    const verboseDoc = [
      '# Repository Guidelines',
      '',
      '- In order to implement a solution for a failing check, please note that you should utilize the existing test runner at all times, if needed in the future.',
      '- Additionally, it is important to make sure that you follow the verification steps prior to marking a card as complete, just in case.',
      '- Whenever you are editing a file, feel free to reuse the shared helpers instead of adding a wrapper for future extensibility.',
      '- Please remember that it is recommended to keep the diff as small as possible, as well as verify the final build.',
      '',
    ].join('\n');

    const caveman = compressInstructionMarkdown(verboseDoc, 'caveman');
    expect(caveman.markdown).toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(caveman.markdown).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(caveman.markdown).toContain('fix');
    expect(caveman.markdown).toContain('use');
    expect(caveman.markdown).toContain('before');
    expect(caveman.markdown).not.toContain('In order to');
    expect(caveman.markdown).not.toContain('please note that');
    expect(caveman.markdown).not.toContain('at all times');
    expect(caveman.compressedBytes).toBeLessThan(caveman.rawBytes);
    expect(caveman.savedTokens).toBeGreaterThan(0);

    const ponytail = compressInstructionMarkdown(verboseDoc, 'ponytail');
    expect(ponytail.markdown).toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(ponytail.markdown).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(ponytail.markdown).not.toContain('for future extensibility');
    expect(ponytail.markdown).not.toContain('just in case');
    expect(ponytail.markdown).not.toContain('if needed in the future');
    // Ponytail preserves articles
    expect(ponytail.markdown).toContain('the existing test runner');

    const both = compressInstructionMarkdown(verboseDoc, 'both');
    expect(both.markdown).toContain(BOTH_RUNTIME_DIRECTIVE);
    expect(both.markdown).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(both.markdown).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(both.compressedBytes).toBeLessThan(both.rawBytes);
    expect(both.savedBytes).toBeGreaterThan(0);
    expect(both.savedTokens).toBeGreaterThan(0);
    expect(both.savingsPercent).toBeGreaterThan(0);

    // Compact directive lines remain <= 95 UTF-8 bytes
    expect(Buffer.byteLength(CAVEMAN_RUNTIME_DIRECTIVE, 'utf8')).toBeLessThanOrEqual(95);
    expect(Buffer.byteLength(PONYTAIL_RUNTIME_DIRECTIVE, 'utf8')).toBeLessThanOrEqual(95);
    expect(Buffer.byteLength(BOTH_RUNTIME_DIRECTIVE, 'utf8')).toBeLessThanOrEqual(95);
  });

  it('achieves positive byte and token savings on moderate markdown documents across caveman, ponytail, and both', () => {
    const moderateDoc = [
      '# Worker Guidelines',
      '',
      '- In order to complete a task, please note that you should utilize the repository helper at all times, if needed in the future.',
      '- Whenever you are updating the configuration or documentation, it is recommended that you verify the schema just in case.',
      '- As a best practice, feel free to reuse the shared utilities for future extensibility.',
      '',
    ].join('\n');

    for (const style of ['caveman', 'ponytail', 'both'] as const) {
      const res = compressInstructionMarkdown(moderateDoc, style);
      expect(res.savedBytes).toBeGreaterThan(0);
      expect(res.savedTokens).toBeGreaterThan(0);
      expect(res.compressedBytes).toBeLessThan(res.rawBytes);
    }
  });

  it('preserves protected spans (code blocks, inline code, HTML comments, links, URLs, paths, identifiers, headings) byte-verbatim', () => {
    const input = [
      '<!-- bates:begin -->',
      '<!-- bates:generated sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa decisions=dec_1 -->',
      '',
      '### In order to check the rules',
      '',
      'In order to update `/Users/walter/Projects/bates/packages/policy/src/compressor.ts` and `.agents/skills/bates/SKILL.md`, utilize `claim_task` and `board_snapshot.groups` via [the policy docs](docs/decisions/the_in_order_to_rule.md) or https://example.com/in-order-to/the-path.',
      '',
      'Check `BATES_INSTRUCTION_STYLE` and `POLICY_DENIED` with `~90 s` timeout and `32 KiB` cap.',
      '',
      '```ts',
      '// In order to verify, do not touch the fenced code block!',
      'const msg = "Please note that you should utilize the helper at all times";',
      '```',
      '',
      '<!-- bates:end -->',
      '',
    ].join('\n');

    const res = compressInstructionMarkdown(input, 'both');
    expect(res.markdown).toContain('<!-- bates:begin -->');
    expect(res.markdown).toContain(
      '<!-- bates:generated sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa decisions=dec_1 -->',
    );
    expect(res.markdown).toContain('<!-- bates:end -->');
    expect(res.markdown).toContain('### ');
    expect(res.markdown).toContain('/Users/walter/Projects/bates/packages/policy/src/compressor.ts');
    expect(res.markdown).toContain('.agents/skills/bates/SKILL.md');
    expect(res.markdown).toContain('`claim_task`');
    expect(res.markdown).toContain('`board_snapshot.groups`');
    expect(res.markdown).toContain('(docs/decisions/the_in_order_to_rule.md)');
    expect(res.markdown).toContain('https://example.com/in-order-to/the-path');
    expect(res.markdown).toContain('`BATES_INSTRUCTION_STYLE`');
    expect(res.markdown).toContain('`POLICY_DENIED`');
    expect(res.markdown).toContain('`~90 s`');
    expect(res.markdown).toContain('`32 KiB`');
    expect(res.markdown).toContain(
      '```ts\n// In order to verify, do not touch the fenced code block!\nconst msg = "Please note that you should utilize the helper at all times";\n```',
    );
  });

  it('never drops or corrupts negations, MUST NOT invariants, or a-few/a-little quantifiers', () => {
    const input = [
      '- You must not skip tests and never suppress errors.',
      '- You should not merge without approval unless only a few lines changed.',
      '- Not a single guard may fail; only the primary owner may approve; a bit of care avoids a lot of rework.',
      '- No silent fallbacks, none of the guards disabled, neither A nor B, except when explicitly allowed.',
    ].join('\n');

    const res = compressInstructionMarkdown(input, 'both');
    expect(res.markdown).toContain('must not skip tests');
    expect(res.markdown).toContain('never suppress errors');
    expect(res.markdown).toContain('Do not merge without approval');
    expect(res.markdown).toContain('unless only a few lines changed');
    expect(res.markdown).toContain('Not a single guard');
    expect(res.markdown).toContain('only the primary owner');
    expect(res.markdown).toContain('a bit of care');
    expect(res.markdown).toContain('No silent fallbacks');
    expect(res.markdown).toContain('none');
    expect(res.markdown).toContain('neither');
    expect(res.markdown).toContain('nor');
    expect(res.markdown).toContain('except');
  });

  it('is strictly idempotent across repeated runs for every compression style', () => {
    const sample = [
      '## Operating Rules',
      '',
      '- In order to complete the task, please note that you should utilize `complete_task` with a verified receipt.',
      '- Never skip the verification step, even if needed in the future.',
    ].join('\n');

    for (const style of INSTRUCTION_COMPRESSION_STYLES) {
      const first = compressInstructionMarkdown(sample, style);
      const second = compressInstructionMarkdown(first.markdown, style);
      expect(second.markdown).toBe(first.markdown);
    }
  });
});
