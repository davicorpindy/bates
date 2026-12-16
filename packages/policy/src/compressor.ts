import { readBatesEnv, type Decision, type DecisionScope } from '@bates/core';

function normalizeLfLocal(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export const INSTRUCTION_COMPRESSION_STYLES = ['off', 'caveman', 'ponytail', 'both'] as const;

export type InstructionCompressionStyle = (typeof INSTRUCTION_COMPRESSION_STYLES)[number];

export const DEFAULT_INSTRUCTION_COMPRESSION_STYLE: InstructionCompressionStyle = 'both';

export const CAVEMAN_RUNTIME_DIRECTIVE =
  'Terse caveman style: answer first, drop filler/articles, keep code/paths/negations exact.';

export const PONYTAIL_RUNTIME_DIRECTIVE =
  'Ponytail rule: smallest complete diff, reuse existing helpers, no speculative wrappers, end with skipped items + risks.';

export interface InstructionCompressionResult {
  markdown: string;
  style: InstructionCompressionStyle;
  rawBytes: number;
  compressedBytes: number;
  estimatedRawTokens: number;
  estimatedCompressedTokens: number;
  savedBytes: number;
  savedTokens: number;
  savingsPercent: number;
}

export interface CompressInstructionOptions {
  appendDirectives?: boolean | undefined;
}

interface Segment {
  protected: boolean;
  text: string;
}

const SCOPE_SPECIFICITY_ORDER: Readonly<Record<DecisionScope, number>> = {
  model: 0,
  department: 1,
  repo: 2,
  global: 3,
};

const INSTRUCTION_STYLE_RULE_KEYS = new Set(['bates:instruction_style', 'instruction_style']);

function tryParseStyle(value?: string | null): InstructionCompressionStyle | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    return undefined;
  }
  if ((INSTRUCTION_COMPRESSION_STYLES as readonly string[]).includes(normalized)) {
    return normalized as InstructionCompressionStyle;
  }
  if (
    normalized === 'none' ||
    normalized === 'disabled' ||
    normalized === 'false' ||
    normalized === '0'
  ) {
    return 'off';
  }
  if (normalized === 'all') {
    return 'both';
  }
  return undefined;
}

/**
 * Parses a raw compression style string, defaulting to `'both'` on empty or
 * unrecognized input.
 */
export function parseInstructionCompressionStyle(
  value?: string | null,
): InstructionCompressionStyle {
  return tryParseStyle(value) ?? DEFAULT_INSTRUCTION_COMPRESSION_STYLE;
}

/**
 * Resolves the active instruction compression style in precedence order:
 * explicit argument > `BATES_INSTRUCTION_STYLE` env > active `Decision`
 * (`bates:instruction_style` / `instruction_style`) > `'both'`.
 */
export function resolveInstructionCompressionStyle(
  decisions?: ReadonlyArray<Decision>,
  explicitStyle?: InstructionCompressionStyle,
): InstructionCompressionStyle {
  if (explicitStyle !== undefined) {
    return parseInstructionCompressionStyle(explicitStyle);
  }

  const envStyle = tryParseStyle(
    readBatesEnv('BATES_INSTRUCTION_STYLE', 'BUREAUHAUS_INSTRUCTION_STYLE'),
  );
  if (envStyle !== undefined) {
    return envStyle;
  }

  if (decisions && decisions.length > 0) {
    const matching = decisions
      .filter(
        (decision) =>
          decision.status === 'active' &&
          INSTRUCTION_STYLE_RULE_KEYS.has(decision.rule_key.trim().toLowerCase()),
      )
      .sort((a, b) => {
        const keyPrefA = a.rule_key.trim().toLowerCase() === 'bates:instruction_style' ? 0 : 1;
        const keyPrefB = b.rule_key.trim().toLowerCase() === 'bates:instruction_style' ? 0 : 1;
        if (keyPrefA !== keyPrefB) {
          return keyPrefA - keyPrefB;
        }
        const scopeDiff = SCOPE_SPECIFICITY_ORDER[a.scope] - SCOPE_SPECIFICITY_ORDER[b.scope];
        if (scopeDiff !== 0) {
          return scopeDiff;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    for (const decision of matching) {
      const parsed = tryParseStyle(decision.rule_value);
      if (parsed !== undefined) {
        return parsed;
      }
    }
  }

  return DEFAULT_INSTRUCTION_COMPRESSION_STYLE;
}

/**
 * Deterministic BPE-heuristic token estimate (~4 UTF-8 bytes per token).
 */
export function estimateTokenCount(text: string): number {
  const bytes = Buffer.byteLength(text, 'utf8');
  return bytes === 0 ? 0 : Math.ceil(bytes / 4);
}

/**
 * Returns the compact runtime directive lines for the active compression style.
 */
export function getInstructionStyleDirectives(
  style: InstructionCompressionStyle,
): string[] {
  if (style === 'off') {
    return [];
  }
  const directives: string[] = [];
  if (style === 'caveman' || style === 'both') {
    directives.push(CAVEMAN_RUNTIME_DIRECTIVE);
  }
  if (style === 'ponytail' || style === 'both') {
    directives.push(PONYTAIL_RUNTIME_DIRECTIVE);
  }
  return directives;
}

function protectPattern(segments: Segment[], pattern: RegExp): Segment[] {
  const next: Segment[] = [];
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;

  for (const seg of segments) {
    if (seg.protected) {
      next.push(seg);
      continue;
    }

    const re = new RegExp(pattern.source, flags);
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = re.exec(seg.text)) !== null) {
      if (match[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      if (match.index > lastIndex) {
        next.push({ protected: false, text: seg.text.slice(lastIndex, match.index) });
      }
      next.push({ protected: true, text: match[0] });
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < seg.text.length) {
      next.push({ protected: false, text: seg.text.slice(lastIndex) });
    }
  }

  return next;
}

const PROTECTED_PATTERNS: ReadonlyArray<RegExp> = [
  // Fenced code blocks (``` or ~~~)
  /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*(?:`{3,}|~{3,})[ \t]*(?=\n|$)|$)/g,
  // HTML comments (<!-- bates:begin -->, <!-- bates:end -->, <!-- bates:generated ... -->)
  /<!--[\s\S]*?-->/g,
  // Inline code spans (single or multi-backtick)
  /(`+)(?:[^\n`]|`(?!\1))+?\1/g,
  // Markdown link targets ([label](target))
  /\]\([^)\n]+\)/g,
  // URLs and MCP/URI schemes
  /\b(?:https?|file|ui|board|policy|pstack):\/\/[^\s<>()]+/gi,
  // Double-quoted literal strings
  /"[^"\n]*"/g,
  // File paths, dot-folders, and policy/skill filenames
  /(?:(?:~|\.{1,2})?\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*|\b(?:packages|docs|vendor|src|dist)\/[A-Za-z0-9._/-]+|\.[a-z0-9_-]+\/[A-Za-z0-9._/-]+|\b(?:AGENTS|CLAUDE|GEMINI|CODEX|SKILL|README|NOTICE|LICENSE)\.(?:md|mdc|json|ts|js|mjs)\b)/g,
  // Markdown heading markers (#, ##, ...)
  /^#{1,6}[ \t]+/gm,
  // UPPER_SNAKE constants and env vars
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
  // snake_case, namespaced rule keys, and dotted symbols
  /\b[a-z][a-z0-9]*(?:(?:_[a-z0-9]+)+|(?:\.[a-z][a-z0-9_]*)+|(?::[a-z0-9_-]+)+)\b/g,
  // Numbers with optional units and semver tags
  /(?:~?\d+(?:\.\d+)?(?:\s*(?:s|ms|KiB|MiB|KB|MB|bytes?|B|%))?|\bv\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?\b)/g,
  // Negations (must never be altered or dropped)
  /\b(?:not|never|no|none|neither|nor|only|except|without|unless|cannot|can't|won't|don't|doesn't|didn't|shouldn't|mustn't|isn't|aren't|wasn't|weren't)\b/gi,
];

function tokenizeProtectedSpans(markdown: string): Segment[] {
  let segments: Segment[] = [{ protected: false, text: normalizeLfLocal(markdown) }];
  for (const pattern of PROTECTED_PATTERNS) {
    segments = protectPattern(segments, pattern);
  }
  return segments;
}

function isSentenceStart(prefix: string): boolean {
  if (prefix.length === 0) {
    return true;
  }
  return /(?:^|\n)(?:[ \t]*(?:[-*+]|\d+\.)[ \t]+|[ \t]*)$|[.!?][ \t]+$/.test(prefix);
}

function applySentenceSafeReplace(
  text: string,
  pattern: RegExp,
  replacement: string | ((match: string, ...groups: string[]) => string),
  allowAtStartOnlyCapitalize = true,
): string {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);

  return text.replace(re, (...args) => {
    const match = args[0] as string;
    const offset = args[args.length - 2] as number;
    const source = args[args.length - 1] as string;
    const groups = args.slice(1, -2) as string[];
    const out = typeof replacement === 'function' ? replacement(match, ...groups) : replacement;

    if (out.length === 0 || !allowAtStartOnlyCapitalize) {
      return out;
    }

    const before = source.slice(0, offset);
    if (isSentenceStart(before) && /^[A-Z]/.test(match) && /^[a-z]/.test(out)) {
      return out[0]!.toUpperCase() + out.slice(1);
    }
    return out;
  });
}

function stripWithSentenceCapitalization(text: string, pattern: RegExp): string {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let result = '';
  let lastIndex = 0;
  let capitalizeNext = false;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    let chunk = text.slice(lastIndex, match.index);
    if (capitalizeNext && chunk.length > 0) {
      chunk = chunk.replace(/^[a-z]/, (c) => c.toUpperCase());
      capitalizeNext = false;
    }
    result += chunk;
    if (isSentenceStart(result)) {
      capitalizeNext = true;
    }
    lastIndex = match.index + match[0].length;
  }

  let tail = text.slice(lastIndex);
  if (capitalizeNext && tail.length > 0) {
    tail = tail.replace(/^[a-z]/, (c) => c.toUpperCase());
  }
  return result + tail;
}

function compressProseSegment(
  rawText: string,
  style: Exclude<InstructionCompressionStyle, 'off'>,
  hasFollowingWordToken: boolean,
  hasFollowingNegation: boolean,
  isAtLineStart: boolean,
  isAtLineEnd: boolean,
): string {
  let text = rawText;

  if (style === 'ponytail' || style === 'both') {
    text = stripWithSentenceCapitalization(
      text,
      /,?[ \t]*\b(?:if needed in the future|for future extensibility|for future use|for backwards compatibility later|just in case|if applicable|where applicable|when appropriate|where appropriate)\b,?/gi,
    );
    text = stripWithSentenceCapitalization(
      text,
      /\b(?:as a best practice|to be extra safe|to be safe|for clarity and maintainability),?[ \t]*/gi,
    );
    text = stripWithSentenceCapitalization(
      text,
      /\b(?:feel free to|it is recommended that you|it is recommended to|it is best to|you may want to|you might want to)[ \t]+/gi,
    );
  }

  if (style === 'caveman' || style === 'both') {
    text = applySentenceSafeReplace(text, /\bimplement a solution for\b/gi, 'fix');
    text = applySentenceSafeReplace(text, /\bin order to\b/gi, 'to');
    text = applySentenceSafeReplace(text, /\bprior to\b/gi, 'before');
    text = applySentenceSafeReplace(
      text,
      /\butiliz(e|es|ed|ing)\b/gi,
      (_match, suffix: string) => `us${suffix.toLowerCase()}`,
    );
    text = applySentenceSafeReplace(text, /\bmake sure that\b/gi, 'ensure');
    text = applySentenceSafeReplace(text, /\bmake sure to\b/gi, 'ensure');
    text = applySentenceSafeReplace(text, /\bwhenever you are\b/gi, 'when');
    text = applySentenceSafeReplace(text, /\bas well as\b/gi, 'and');
    text = applySentenceSafeReplace(text, /\bin the event that\b/gi, 'if');
    text = applySentenceSafeReplace(text, /\bdue to the fact that\b/gi, 'because');
    text = applySentenceSafeReplace(text, /\bfor the purpose of\b/gi, 'for');
    text = applySentenceSafeReplace(text, /\ba large number of\b/gi, 'many');
    text = applySentenceSafeReplace(text, /\ba lot of\b/gi, 'many');
    text = applySentenceSafeReplace(text, /\bwhether or not\b/gi, 'whether');
    text = applySentenceSafeReplace(text, /\b(?:is|are) able to\b/gi, 'can');
    text = applySentenceSafeReplace(text, /\b(?:has|have) the ability to\b/gi, 'can');

    text = stripWithSentenceCapitalization(
      text,
      /\b(?:additionally|furthermore|moreover),?[ \t]*/gi,
    );
    text = stripWithSentenceCapitalization(
      text,
      /\b(?:please note that|it is important to|please)[ \t]+/gi,
    );
    if (hasFollowingNegation) {
      text = applySentenceSafeReplace(text, /\byou should[ \t]+$/gi, 'do ');
    }
    text = stripWithSentenceCapitalization(text, /\byou should[ \t]+/gi);
    text = stripWithSentenceCapitalization(text, /[ \t]*\bat all times\b/gi);
    text = stripWithSentenceCapitalization(
      text,
      /\b(?:basically|actually|simply|really)[ \t]+/gi,
    );

    // Strip redundant articles while keeping "a few" / "a little" intact.
    text = stripWithSentenceCapitalization(
      text,
      /(?:^|(?<=[\s(\[:"'—-]))(?:the|an)[ \t]+(?=[A-Za-z`"'_*])/gi,
    );
    text = stripWithSentenceCapitalization(
      text,
      /(?:^|(?<=[\s(\[:"'—-]))a[ \t]+(?!(?:few|little)\b)(?=[A-Za-z`"'_*])/gi,
    );
    if (hasFollowingWordToken) {
      text = stripWithSentenceCapitalization(
        text,
        /(?:^|(?<=[\s(\[:"'—-]))(?:the|an|a)[ \t]+$/gi,
      );
    }
  }

  // Clean horizontal multi-spaces, trailing line spaces, and punctuation spacing
  // without stripping spaces that separate adjacent protected tokens.
  if (isAtLineStart) {
    text = text.replace(/^[ \t]+([.,;:!?])/gm, '$1');
  } else {
    text = text.replace(/\n[ \t]+([.,;:!?])/g, '\n$1');
  }
  text = text.replace(/([^ \t\n])[ \t]+([.,;:!?])/g, '$1$2');
  text = text.replace(/,\s*,+/g, ',');
  text = text.replace(/([^\n])[ \t]{2,}/g, '$1 ');
  text = text.replace(/[ \t]+(?=\n)/g, '');
  if (isAtLineEnd) {
    text = text.replace(/[ \t]+$/g, '');
  }
  text = text.replace(/\n{3,}/g, '\n\n');

  return text;
}

function appendStyleDirectives(
  markdown: string,
  style: Exclude<InstructionCompressionStyle, 'off'>,
): string {
  const directives = getInstructionStyleDirectives(style).filter(
    (line) => !markdown.includes(line),
  );
  if (directives.length === 0) {
    return markdown;
  }

  const trimmed = markdown.trimEnd();
  if (trimmed.length === 0) {
    return markdown;
  }

  const usesBullets = /(?:^|\n)- /.test(trimmed);
  const formatted = usesBullets
    ? directives.map((line) => `- ${line}`).join('\n')
    : directives.join('\n');

  const trailingNewline = markdown.endsWith('\n') ? '\n' : '';
  const separator = usesBullets ? '\n' : '\n\n';
  return `${trimmed}${separator}${formatted}${trailingNewline}`;
}

/**
 * Deterministically compresses instruction Markdown while keeping protected spans
 * (code blocks, inline code, HTML markers, URLs, paths, identifiers, headings,
 * numbers/units, and negations) 100% byte-verbatim.
 */
export function compressInstructionMarkdown(
  markdown: string,
  style: InstructionCompressionStyle = DEFAULT_INSTRUCTION_COMPRESSION_STYLE,
  options: CompressInstructionOptions = {},
): InstructionCompressionResult {
  const rawBytes = Buffer.byteLength(markdown, 'utf8');
  const estimatedRawTokens = estimateTokenCount(markdown);

  if (style === 'off' || markdown.trim().length === 0) {
    return {
      markdown,
      style,
      rawBytes,
      compressedBytes: rawBytes,
      estimatedRawTokens,
      estimatedCompressedTokens: estimatedRawTokens,
      savedBytes: 0,
      savedTokens: 0,
      savingsPercent: 0,
    };
  }

  const segments = tokenizeProtectedSpans(markdown);
  const transformed = segments.map((seg, index) => {
    if (seg.protected) {
      return seg.text;
    }
    const prevSeg = segments[index - 1];
    const nextSeg = segments[index + 1];
    const hasFollowingWordToken =
      nextSeg !== undefined &&
      nextSeg.protected &&
      /^[A-Za-z0-9`"'_*~]/.test(nextSeg.text);
    const hasFollowingNegation =
      nextSeg !== undefined &&
      nextSeg.protected &&
      /^(?:not|never|no|none|neither|nor)\b/i.test(nextSeg.text);
    const isAtLineStart = prevSeg === undefined || prevSeg.text.endsWith('\n');
    const isAtLineEnd = nextSeg === undefined || nextSeg.text.startsWith('\n');
    return compressProseSegment(
      seg.text,
      style,
      hasFollowingWordToken,
      hasFollowingNegation,
      isAtLineStart,
      isAtLineEnd,
    );
  });

  let compressed = transformed.join('');
  compressed = compressed.replace(/\n{3,}/g, '\n\n');

  if (options.appendDirectives !== false) {
    compressed = appendStyleDirectives(compressed, style);
  }

  const compressedBytes = Buffer.byteLength(compressed, 'utf8');
  const estimatedCompressedTokens = estimateTokenCount(compressed);
  const savedBytes = rawBytes - compressedBytes;
  const savedTokens = estimatedRawTokens - estimatedCompressedTokens;
  const savingsPercent =
    rawBytes > 0 ? Number(((savedBytes / rawBytes) * 100).toFixed(2)) : 0;

  return {
    markdown: compressed,
    style,
    rawBytes,
    compressedBytes,
    estimatedRawTokens,
    estimatedCompressedTokens,
    savedBytes,
    savedTokens,
    savingsPercent,
  };
}
