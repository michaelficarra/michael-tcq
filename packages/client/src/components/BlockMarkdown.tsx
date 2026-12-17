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
 *
 * Blocks can be in scripts of different directions. One that holds text has the
 * direction of its own (`bidi-plaintext`). One that holds others, such as a list,
 * has that of the first text in it (`dir="auto"`), which says on which side its
 * bullets, bar, or first column go. Browsers pass over anything with a `dir` as
 * they look for that text, so the blocks of text have none.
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
// attributes of their author's. The heading sizes are tuned to read as a sectional hierarchy
// inside a prologue/epilogue without overpowering surrounding agenda
// items — `h1` is roughly the size of the agenda item names; deeper
// levels step down from there.
const PLAIN_BLOCK_CLASSES = {
  h1: 'bidi-plaintext text-xl font-bold text-strong mt-3 mb-2 first:mt-0',
  h2: 'bidi-plaintext text-lg font-bold text-strong mt-3 mb-2 first:mt-0',
  h3: 'bidi-plaintext text-base font-semibold text-strong mt-2 mb-1 first:mt-0',
  h4: 'bidi-plaintext text-sm font-semibold text-strong mt-2 mb-1 first:mt-0',
  h5: 'bidi-plaintext text-sm font-medium text-strong mt-2 mb-1 first:mt-0',
  // eslint-disable-next-line no-restricted-syntax -- too small to stand out from the text below it otherwise
  h6: 'bidi-plaintext text-xs font-medium uppercase tracking-wide text-label mt-2 mb-1 first:mt-0',
  p: 'bidi-plaintext mb-2 last:mb-0',
  ul: 'list-disc ps-6 mb-2 last:mb-0 space-y-0.5',
  // On the side that the list has its bullets on, whichever way its own text runs.
  // Only Chromium needs telling, and it knows this value by its prefixed name.
  // `ltr:` and `rtl:` wouldn't do: the build replaces the `:dir()` in them, for
  // browsers without it, with a check of the page's language.
  li: 'bidi-plaintext [text-align:-webkit-match-parent]',
  blockquote: 'border-s-4 border-stone-300 dark:border-stone-600 ps-3 italic text-label mb-2 last:mb-0',
  pre: 'bg-stone-100 dark:bg-stone-800 text-title rounded-control p-2 overflow-x-auto text-sm font-mono mb-2 last:mb-0',
  table: 'table-auto border-collapse my-2 text-sm',
  thead: undefined,
  tbody: undefined,
  tr: undefined,
  summary: 'bidi-plaintext cursor-pointer font-medium text-title',
};

/** The `dir` of those that don't hold text themselves, and of code, which runs from left to right. */
const PLAIN_BLOCK_DIRECTIONS: Partial<Record<keyof typeof PLAIN_BLOCK_CLASSES, 'auto' | 'ltr'>> = {
  ul: 'auto',
  blockquote: 'auto',
  pre: 'ltr',
  table: 'auto',
};

const CELL_CLASS = 'bidi-plaintext border border-stone-300 dark:border-stone-600 px-2 py-1';

/** Draw a block element (see `MarkdownRules.renderBlock`). */
function renderBlock(tag: string, attributes: MarkdownAttributes, contents: ReactNode): ReactNode | undefined {
  if (Object.hasOwn(PLAIN_BLOCK_CLASSES, tag)) {
    const Tag = tag as keyof typeof PLAIN_BLOCK_CLASSES;
    return (
      <Tag dir={PLAIN_BLOCK_DIRECTIONS[Tag]} className={PLAIN_BLOCK_CLASSES[Tag]}>
        {contents}
      </Tag>
    );
  }
  switch (tag) {
    case 'ol':
      return (
        <ol
          dir="auto"
          className="list-decimal ps-6 mb-2 last:mb-0 space-y-0.5"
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
          className={`${CELL_CLASS} ${tag === 'th' ? 'font-semibold text-start bg-stone-100 dark:bg-stone-800' : ''}`}
          style={align ? { textAlign: align } : undefined}
        >
          {contents}
        </Cell>
      );
    }
    case 'details': {
      const { open } = attributes;
      return (
        <details dir="auto" className="mb-2 last:mb-0" open={open === true || open === '' || open === 'open'}>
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
