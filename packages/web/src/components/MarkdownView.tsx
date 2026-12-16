import { Fragment, type ReactNode } from 'react';

export interface MarkdownViewProps {
  content: string;
  className?: string | undefined;
  compact?: boolean | undefined;
  onToggleChecklistItem?: ((index: number, checked: boolean) => void) | undefined;
  onOpenImage?: ((src: string, alt: string) => void) | undefined;
}

type TableAlign = 'left' | 'center' | 'right';

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | {
      type: 'list';
      ordered: boolean;
      items: Array<{
        text: string;
        checked: boolean | null;
        checklistIndex: number | null;
      }>;
    }
  | {
      type: 'table';
      headers: string[];
      alignments: TableAlign[];
      rows: string[][];
    };

interface ParseState {
  checklistCount: number;
}

/**
 * Validates Markdown link targets strictly, allowing only `http:` and `https:` URLs
 * and rejecting `javascript:`, `data:`, `vbscript:`, or malformed schemes.
 */
export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (cleaned.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates Markdown image targets (`http:`, `https:`, or relative `/api/artifacts/...`).
 */
export function sanitizeMarkdownImageUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (cleaned.length === 0) {
    return null;
  }
  if (cleaned.startsWith('/api/artifacts/') && !cleaned.includes('..')) {
    return cleaned;
  }
  return sanitizeMarkdownUrl(cleaned);
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9]/.test(ch);
}

function findClosingDelimiter(
  text: string,
  fromIndex: number,
  delimiter: string,
): number {
  let idx = fromIndex;
  while (idx <= text.length - delimiter.length) {
    if (text.startsWith(delimiter, idx)) {
      const prev = idx > 0 ? text[idx - 1] : undefined;
      if (prev !== '\\') {
        return idx;
      }
    }
    idx += 1;
  }
  return -1;
}

function parseMarkdownLinkAt(
  text: string,
  startIndex: number,
): { label: string; url: string; nextIndex: number } | null {
  if (text[startIndex] !== '[') {
    return null;
  }
  let depth = 1;
  let i = startIndex + 1;
  while (i < text.length && depth > 0) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '[') {
      depth += 1;
    } else if (text[i] === ']') {
      depth -= 1;
      if (depth === 0) {
        break;
      }
    }
    i += 1;
  }
  if (depth !== 0 || text[i] !== ']' || text[i + 1] !== '(') {
    return null;
  }

  const label = text.slice(startIndex + 1, i);
  let urlDepth = 1;
  let j = i + 2;
  while (j < text.length && urlDepth > 0) {
    if (text[j] === '\\') {
      j += 2;
      continue;
    }
    if (text[j] === '(') {
      urlDepth += 1;
    } else if (text[j] === ')') {
      urlDepth -= 1;
      if (urlDepth === 0) {
        break;
      }
    }
    j += 1;
  }
  if (urlDepth !== 0 || text[j] !== ')') {
    return null;
  }

  const rawHref = text.slice(i + 2, j).trim();
  const titleMatch = /^(\S+)\s+["'][^"']*["']$/.exec(rawHref);
  const url = titleMatch && titleMatch[1] ? titleMatch[1] : rawHref;

  return {
    label,
    url,
    nextIndex: j + 1,
  };
}

function parseInlineMarkdown(
  text: string,
  keyPrefix: string,
  onOpenImage?: (src: string, alt: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = '';
  let tokenIndex = 0;
  let i = 0;

  const flushBuffer = () => {
    if (buffer.length > 0) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${String(tokenIndex++)}`}>{buffer}</Fragment>);
      buffer = '';
    }
  };

  while (i < text.length) {
    if (text[i] === '\\' && i + 1 < text.length) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code: `code`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flushBuffer();
        const codeText = text.slice(i + 1, end);
        nodes.push(
          <code
            key={`${keyPrefix}-c-${String(tokenIndex++)}`}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1 py-0.5 text-[0.88em] text-[var(--bh-text-primary)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {codeText}
          </code>,
        );
        i = end + 1;
        continue;
      }
    }

    // Images: ![alt](url)
    if (text[i] === '!' && text[i + 1] === '[') {
      const link = parseMarkdownLinkAt(text, i + 1);
      if (link) {
        flushBuffer();
        const safeImgUrl = sanitizeMarkdownImageUrl(link.url);
        const imgKey = `${keyPrefix}-img-${String(tokenIndex++)}`;
        const altText = link.label.trim() || 'Attached image';
        if (safeImgUrl !== null) {
          if (onOpenImage) {
            nodes.push(
              <button
                key={imgKey}
                type="button"
                onClick={() => onOpenImage(safeImgUrl, altText)}
                title={`Preview ${altText}`}
                className="my-1 inline-flex items-center overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-0.5 transition-colors hover:border-[var(--bh-dept-core)]"
              >
                <img
                  src={safeImgUrl}
                  alt={altText}
                  loading="lazy"
                  className="max-h-36 max-w-56 rounded-xs object-contain"
                />
              </button>,
            );
          } else {
            nodes.push(
              <a
                key={imgKey}
                href={safeImgUrl}
                target="_blank"
                rel="noreferrer"
                className="my-1 inline-flex items-center overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-0.5 hover:border-[var(--bh-dept-core)]"
              >
                <img
                  src={safeImgUrl}
                  alt={altText}
                  loading="lazy"
                  className="max-h-36 max-w-56 rounded-xs object-contain"
                />
              </a>,
            );
          }
        } else {
          nodes.push(
            <span
              key={imgKey}
              className="text-[var(--bh-text-muted)]"
              title="Blocked unsafe image URL"
            >
              [{altText}]
            </span>,
          );
        }
        i = link.nextIndex;
        continue;
      }
    }

    // Links: [label](url)
    if (text[i] === '[') {
      const link = parseMarkdownLinkAt(text, i);
      if (link) {
        flushBuffer();
        const safeUrl = sanitizeMarkdownUrl(link.url);
        const linkKey = `${keyPrefix}-l-${String(tokenIndex++)}`;
        const labelNodes = parseInlineMarkdown(link.label, linkKey, onOpenImage);
        if (safeUrl !== null) {
          nodes.push(
            <a
              key={linkKey}
              href={safeUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--bh-dept-core)] underline decoration-[rgba(43,179,163,0.5)] underline-offset-2 transition-opacity hover:opacity-85"
            >
              {labelNodes}
            </a>,
          );
        } else {
          nodes.push(
            <span
              key={linkKey}
              className="text-[var(--bh-text-muted)]"
              title="Blocked unsafe link scheme"
            >
              {labelNodes}
            </span>,
          );
        }
        i = link.nextIndex;
        continue;
      }
    }

    // Bold: **text** or __text__
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const delim = text.slice(i, i + 2);
      const prevChar = i > 0 ? text[i - 1] : undefined;
      const nextChar = text[i + 2];
      const allowBoundary = delim === '**' || !isWordChar(prevChar);
      if (allowBoundary && nextChar !== undefined && !/\s/.test(nextChar)) {
        const end = findClosingDelimiter(text, i + 2, delim);
        if (end > i + 2 && !/\s/.test(text[end - 1] ?? '')) {
          flushBuffer();
          const boldKey = `${keyPrefix}-b-${String(tokenIndex++)}`;
          nodes.push(
            <strong key={boldKey} className="font-semibold text-[var(--bh-text-primary)]">
              {parseInlineMarkdown(text.slice(i + 2, end), boldKey, onOpenImage)}
            </strong>,
          );
          i = end + 2;
          continue;
        }
      }
    }

    // Italic: *text* or _text_ (avoid splitting snake_case_identifiers)
    if (text[i] === '*' || text[i] === '_') {
      const delim = text[i] as string;
      const prevChar = i > 0 ? text[i - 1] : undefined;
      const nextChar = text[i + 1];
      const allowOpen =
        (delim === '*' || !isWordChar(prevChar)) &&
        nextChar !== undefined &&
        nextChar !== delim &&
        !/\s/.test(nextChar);
      if (allowOpen) {
        let searchFrom = i + 1;
        let matchedEnd = -1;
        while (searchFrom < text.length) {
          const candidate = findClosingDelimiter(text, searchFrom, delim);
          if (candidate === -1) {
            break;
          }
          const beforeClose = text[candidate - 1];
          const afterClose = text[candidate + 1];
          const validClose =
            beforeClose !== undefined &&
            !/\s/.test(beforeClose) &&
            (delim === '*' || !isWordChar(afterClose));
          if (validClose && candidate > i + 1) {
            matchedEnd = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }
        if (matchedEnd !== -1) {
          flushBuffer();
          const emKey = `${keyPrefix}-i-${String(tokenIndex++)}`;
          nodes.push(
            <em key={emKey} className="italic text-[var(--bh-text-primary)]">
              {parseInlineMarkdown(text.slice(i + 1, matchedEnd), emKey, onOpenImage)}
            </em>,
          );
          i = matchedEnd + 1;
          continue;
        }
      }
    }

    buffer += text[i];
    i += 1;
  }

  flushBuffer();
  return nodes;
}

const HEADING_PATTERN = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,})\s*([A-Za-z0-9_+.-]*)\s*$/;
const UNORDERED_ITEM_PATTERN = /^ {0,3}[-*]\s+(.*)$/;
const ORDERED_ITEM_PATTERN = /^ {0,3}\d+[.)]\s+(.*)$/;
const CHECKLIST_ITEM_PATTERN = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEPARATOR_CELL_PATTERN = /^:?-{3,}:?$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableSeparator(line: string): TableAlign[] | null {
  if (!line.includes('|') && !/^\s*:?-{3,}:?\s*$/.test(line)) {
    return null;
  }
  const cells = splitTableRow(line);
  if (cells.length === 0) {
    return null;
  }
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!TABLE_SEPARATOR_CELL_PATTERN.test(cell)) {
      return null;
    }
    if (cell.startsWith(':') && cell.endsWith(':')) {
      alignments.push('center');
    } else if (cell.endsWith(':')) {
      alignments.push('right');
    } else {
      alignments.push('left');
    }
  }
  return alignments;
}

function isBlockStarter(lines: ReadonlyArray<string>, index: number): boolean {
  const line = lines[index] ?? '';
  if (line.trim().length === 0) return true;
  if (FENCE_OPEN_PATTERN.test(line)) return true;
  if (HEADING_PATTERN.test(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (UNORDERED_ITEM_PATTERN.test(line) || ORDERED_ITEM_PATTERN.test(line)) return true;
  if (
    line.includes('|') &&
    index + 1 < lines.length &&
    parseTableSeparator(lines[index + 1] ?? '') !== null
  ) {
    return true;
  }
  return false;
}

function parseMarkdownBlocks(
  lines: ReadonlyArray<string>,
  state: ParseState,
): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_OPEN_PATTERN.exec(line);
    if (fenceMatch && fenceMatch[1]) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const candidate = lines[i] ?? '';
        const trimmedCandidate = candidate.trim();
        if (
          trimmedCandidate.startsWith(fence) &&
          new RegExp(`^\`{${String(fence.length)},}\\s*$`).test(trimmedCandidate)
        ) {
          i += 1;
          break;
        }
        codeLines.push(candidate);
        i += 1;
      }
      blocks.push({
        type: 'code',
        lang,
        code: codeLines.join('\n'),
      });
      continue;
    }

    // Heading (#..####)
    const headingMatch = HEADING_PATTERN.exec(line);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^ {0,3}>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdownBlocks(quoteLines, state),
      });
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1] ?? '');
      if (alignments !== null) {
        const headers = splitTableRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i] ?? '';
          if (rowLine.trim().length === 0 || !rowLine.includes('|')) {
            break;
          }
          rows.push(splitTableRow(rowLine));
          i += 1;
        }
        blocks.push({
          type: 'table',
          headers,
          alignments,
          rows,
        });
        continue;
      }
    }

    // Unordered list & checklist
    const unorderedMatch = UNORDERED_ITEM_PATTERN.exec(line);
    if (unorderedMatch) {
      const items: Array<{
        text: string;
        checked: boolean | null;
        checklistIndex: number | null;
      }> = [];
      while (i < lines.length) {
        const itemMatch = UNORDERED_ITEM_PATTERN.exec(lines[i] ?? '');
        if (!itemMatch) {
          break;
        }
        const rawItemText = itemMatch[1] ?? '';
        const checklistMatch = CHECKLIST_ITEM_PATTERN.exec(rawItemText);
        if (checklistMatch && checklistMatch[1] !== undefined) {
          const checked = checklistMatch[1].toLowerCase() === 'x';
          const checklistIndex = state.checklistCount;
          state.checklistCount += 1;
          items.push({
            text: checklistMatch[2] ?? '',
            checked,
            checklistIndex,
          });
        } else {
          items.push({
            text: rawItemText,
            checked: null,
            checklistIndex: null,
          });
        }
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    const orderedMatch = ORDERED_ITEM_PATTERN.exec(line);
    if (orderedMatch) {
      const items: Array<{
        text: string;
        checked: boolean | null;
        checklistIndex: number | null;
      }> = [];
      while (i < lines.length) {
        const itemMatch = ORDERED_ITEM_PATTERN.exec(lines[i] ?? '');
        if (!itemMatch) {
          break;
        }
        items.push({
          text: itemMatch[1] ?? '',
          checked: null,
          checklistIndex: null,
        });
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push((lines[i] ?? '').trim());
      i += 1;
    }
    blocks.push({
      type: 'paragraph',
      text: paraLines.join(' '),
    });
  }

  return blocks;
}

function renderMarkdownBlocks(
  blocks: ReadonlyArray<MarkdownBlock>,
  keyPrefix: string,
  compact: boolean,
  onToggleChecklistItem?: (index: number, checked: boolean) => void,
  onOpenImage?: (src: string, alt: string) => void,
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${String(index)}`;

    switch (block.type) {
      case 'heading': {
        const content = parseInlineMarkdown(block.text, key, onOpenImage);
        if (block.level === 1) {
          return (
            <h1
              key={key}
              className="text-base font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {content}
            </h1>
          );
        }
        if (block.level === 2) {
          return (
            <h2
              key={key}
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {content}
            </h2>
          );
        }
        if (block.level === 3) {
          return (
            <h3
              key={key}
              className="text-[13px] font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {content}
            </h3>
          );
        }
        return (
          <h4
            key={key}
            className="text-xs font-semibold uppercase tracking-wide text-[var(--bh-text-secondary)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {content}
          </h4>
        );
      }

      case 'paragraph':
        return (
          <p
            key={key}
            className={
              compact
                ? 'text-xs leading-relaxed text-[var(--bh-text-secondary)]'
                : 'text-sm leading-relaxed text-[var(--bh-text-secondary)]'
            }
          >
            {parseInlineMarkdown(block.text, key, onOpenImage)}
          </p>
        );

      case 'code':
        return (
          <div
            key={key}
            className="overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)]"
          >
            {block.lang.length > 0 && (
              <div
                className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {block.lang}
              </div>
            )}
            <pre
              className="overflow-x-auto p-3 text-xs leading-relaxed text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <code>{block.code}</code>
            </pre>
          </div>
        );

      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="space-y-1.5 border-l-2 border-[var(--bh-dept-core)] bg-[var(--bh-bg-canvas)]/60 py-1.5 pl-3 pr-2 text-[var(--bh-text-secondary)]"
          >
            {renderMarkdownBlocks(block.blocks, key, compact, onToggleChecklistItem, onOpenImage)}
          </blockquote>
        );

      case 'list': {
        const ListTag = block.ordered ? 'ol' : 'ul';
        const hasCheckboxes = block.items.some((item) => item.checked !== null);
        return (
          <ListTag
            key={key}
            className={
              block.ordered
                ? 'list-decimal space-y-1 pl-5 text-sm leading-relaxed text-[var(--bh-text-secondary)]'
                : hasCheckboxes
                  ? 'list-none space-y-1.5 pl-0 text-sm leading-relaxed text-[var(--bh-text-secondary)]'
                  : 'list-disc space-y-1 pl-5 text-sm leading-relaxed text-[var(--bh-text-secondary)]'
            }
          >
            {block.items.map((item, itemIdx) => {
              const itemKey = `${key}-item-${String(itemIdx)}`;
              if (item.checked !== null && item.checklistIndex !== null) {
                const checkIdx = item.checklistIndex;
                const isChecked = item.checked;
                return (
                  <li key={itemKey} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={onToggleChecklistItem === undefined}
                      onChange={() => onToggleChecklistItem?.(checkIdx, !isChecked)}
                      aria-label={`Checklist item ${String(checkIdx + 1)}`}
                      className="mt-1 h-3.5 w-3.5 shrink-0 accent-[#2bb3a3]"
                    />
                    <span
                      className={
                        isChecked
                          ? 'text-[var(--bh-text-muted)] line-through'
                          : 'text-[var(--bh-text-secondary)]'
                      }
                    >
                      {parseInlineMarkdown(item.text, itemKey, onOpenImage)}
                    </span>
                  </li>
                );
              }
              return <li key={itemKey}>{parseInlineMarkdown(item.text, itemKey, onOpenImage)}</li>;
            })}
          </ListTag>
        );
      }

      case 'table':
        return (
          <div
            key={key}
            className="overflow-x-auto rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)]"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]">
                <tr>
                  {block.headers.map((header, colIdx) => {
                    const align = block.alignments[colIdx] ?? 'left';
                    return (
                      <th
                        key={`${key}-h-${String(colIdx)}`}
                        style={{ textAlign: align, fontFamily: 'var(--bh-font-mono)' }}
                        className="border-r border-[var(--bh-border-hairline)] px-2.5 py-1.5 font-medium last:border-r-0"
                      >
                        {parseInlineMarkdown(header, `${key}-h-${String(colIdx)}`, onOpenImage)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--bh-border-hairline)] text-[var(--bh-text-secondary)]">
                {block.rows.map((row, rowIdx) => (
                  <tr key={`${key}-r-${String(rowIdx)}`}>
                    {block.headers.map((_, colIdx) => {
                      const align = block.alignments[colIdx] ?? 'left';
                      const cell = row[colIdx] ?? '';
                      return (
                        <td
                          key={`${key}-r-${String(rowIdx)}-c-${String(colIdx)}`}
                          style={{ textAlign: align }}
                          className="border-r border-[var(--bh-border-hairline)] px-2.5 py-1.5 last:border-r-0"
                        >
                          {parseInlineMarkdown(
                            cell,
                            `${key}-r-${String(rowIdx)}-c-${String(colIdx)}`,
                            onOpenImage,
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/**
 * Zero-XSS pure TypeScript Markdown-to-React renderer.
 * Never uses `dangerouslySetInnerHTML` and strictly sanitizes link URLs.
 */
export function MarkdownView({
  content,
  className,
  compact = false,
  onToggleChecklistItem,
  onOpenImage,
}: MarkdownViewProps) {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const blocks = parseMarkdownBlocks(lines, { checklistCount: 0 });

  return (
    <div
      className={`${compact ? 'space-y-1.5' : 'space-y-2.5'} break-words ${className ?? ''}`.trim()}
    >
      {renderMarkdownBlocks(blocks, 'md', compact, onToggleChecklistItem, onOpenImage)}
    </div>
  );
}
