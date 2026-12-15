/**
 * Render the supported subset of *block* markdown as React.
 *
 * Used by the agenda prologue/epilogue sections, which accept multi-
 * paragraph content with headings, lists, blockquotes, code blocks,
 * tables, `<details>`/`<summary>`, and the inline subset that
 * `InlineMarkdown` already supports.
 *
 * The pipeline mirrors `InlineMarkdown`:
 *
 *   1. Pre-pass through `stripUnsupportedBlockMarkdown` so legacy or
 *      partially-corrupted stored content renders rather than throws —
 *      anything outside the allowlist (images, `<script>`, …) is
 *      removed, block structure preserved.
 *   2. Parse the cleaned input into a hast tree (markdown → mdast →
 *      hast, with raw HTML resolved into proper element nodes).
 *   3. Draw the tree as React elements (see `renderMarkdownTree`). How the
 *      block elements look (heading sizing, blockquote accent, code-block
 *      background, table borders) is decided here, as Tailwind classes.
 */

import { useMemo, type ReactNode } from 'react';
import {
  ALLOWED_BLOCK_HTML_ATTRS_BY_TAG,
  ALLOWED_BLOCK_HTML_TAGS,
  parseBlockToHast,
  stripUnsupportedBlockMarkdown,
} from '@tcq/shared';
import type { Root as HastRoot } from 'hast';
import { renderMarkdownTree, type MarkdownAttributes } from '../lib/markdownTree.js';

interface BlockMarkdownProps {
  /** The markdown text to render. */
  children: string;
  /** Additional CSS class names applied to the wrapping <div>. */
  className?: string;
}

// Tailwind classes of the block elements that are drawn as they are, with no
// attributes. The heading sizes are tuned to read as a sectional hierarchy
// inside a prologue/epilogue without overpowering surrounding agenda
// items — `h1` is roughly the size of the agenda item names; deeper
// levels step down from there.
const PLAIN_BLOCK_CLASSES = {
  h1: 'text-xl font-bold text-stone-900 dark:text-stone-100 mt-3 mb-2 first:mt-0',
  h2: 'text-lg font-bold text-stone-900 dark:text-stone-100 mt-3 mb-2 first:mt-0',
  h3: 'text-base font-semibold text-stone-900 dark:text-stone-100 mt-2 mb-1 first:mt-0',
  h4: 'text-sm font-semibold text-stone-900 dark:text-stone-100 mt-2 mb-1 first:mt-0',
  h5: 'text-sm font-medium text-stone-900 dark:text-stone-100 mt-2 mb-1 first:mt-0',
  h6: 'text-xs font-medium uppercase tracking-wide text-stone-700 dark:text-stone-300 mt-2 mb-1 first:mt-0',
  p: 'mb-2 last:mb-0',
  ul: 'list-disc pl-6 mb-2 last:mb-0 space-y-0.5',
  li: undefined,
  blockquote:
    'border-l-4 border-stone-300 dark:border-stone-600 pl-3 italic text-stone-700 dark:text-stone-300 mb-2 last:mb-0',
  pre: 'bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 rounded-control p-2 overflow-x-auto text-sm font-mono mb-2 last:mb-0',
  table: 'table-auto border-collapse my-2 text-sm',
  thead: undefined,
  tbody: undefined,
  tr: undefined,
  summary: 'cursor-pointer font-medium text-stone-800 dark:text-stone-200',
};

const CELL_CLASS = 'border border-stone-300 dark:border-stone-600 px-2 py-1';

/** Draw a block element (see `MarkdownRules.renderBlock`). */
function renderBlock(tag: string, attributes: MarkdownAttributes, contents: ReactNode): ReactNode | undefined {
  if (Object.hasOwn(PLAIN_BLOCK_CLASSES, tag)) {
    const Tag = tag as keyof typeof PLAIN_BLOCK_CLASSES;
    return <Tag className={PLAIN_BLOCK_CLASSES[Tag]}>{contents}</Tag>;
  }
  switch (tag) {
    case 'ol':
      return (
        <ol
          className="list-decimal pl-6 mb-2 last:mb-0 space-y-0.5"
          start={typeof attributes.start === 'number' ? attributes.start : undefined}
        >
          {contents}
        </ol>
      );
    case 'hr':
      return <hr className="my-3 border-stone-300 dark:border-stone-600" />;
    case 'th':
    case 'td': {
      const Cell = tag;
      const align = attributes.align as 'left' | 'center' | 'right' | undefined;
      return (
        <Cell
          className={`${CELL_CLASS} ${tag === 'th' ? 'font-semibold text-left bg-stone-100 dark:bg-stone-800' : ''}`}
          style={align ? { textAlign: align } : undefined}
        >
          {contents}
        </Cell>
      );
    }
    case 'details': {
      const { open } = attributes;
      return (
        <details className="mb-2 last:mb-0" open={open === true || open === '' || open === 'open'}>
          {contents}
        </details>
      );
    }
    default:
      return undefined;
  }
}

const RULES = { tags: ALLOWED_BLOCK_HTML_TAGS, attributesByTag: ALLOWED_BLOCK_HTML_ATTRS_BY_TAG, renderBlock };

export function BlockMarkdown({ children, className = '' }: BlockMarkdownProps) {
  // Tolerant pre-pass for legacy or partially-corrupted content, same as
  // InlineMarkdown. Memoised on input — the unified pipeline is the
  // expensive part and a prologue is re-rendered on every meeting state
  // change, so without memoisation we'd reparse on every tick.
  const tree = useMemo<HastRoot | null>(() => {
    const safe = stripUnsupportedBlockMarkdown(children);
    return safe.length === 0 ? null : parseBlockToHast(safe);
  }, [children]);
  // Breaks a word, such as a pasted link, only where it is wider than its
  // line. InlineMarkdown's `wrap-anywhere` would also let a table's columns
  // shrink until every word in them broke.
  return <div className={`wrap-break-word ${className}`}>{tree && renderMarkdownTree(tree.children, RULES)}</div>;
}
