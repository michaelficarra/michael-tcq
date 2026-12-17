/**
 * Render the supported subset of inline markdown as React.
 *
 * The supported subset and its allowlist live in
 * `@tcq/shared/src/markdown.ts`. This component:
 *
 *   1. Pre-passes the input through `stripUnsupportedMarkdown` so that
 *      legacy stored content (predating the validator) renders without
 *      throwing — anything outside the allowlist becomes plain text.
 *   2. Parses the cleaned input into a hast tree (markdown → mdast →
 *      hast, with raw inline HTML resolved into proper element nodes).
 *   3. Draws the tree as React elements (see `renderMarkdownTree`).
 *
 * The text is in a `<bdi>`, so that it has the direction of its own script, and
 * right-to-left text leaves whatever is around it in order. To cut it short, give
 * this the `truncate`, in a flex container, rather than an element around it:
 * text is cut at the end that its own direction gives it only where the element
 * that cuts it has that direction.
 */

import { useMemo } from 'react';
import { ALLOWED_HTML_ATTRS_BY_TAG, ALLOWED_HTML_TAGS, parseInlineToHast, stripUnsupportedMarkdown } from '@tcq/shared';
import type { Root as HastRoot } from 'hast';
import { renderMarkdownTree } from '../lib/markdownTree.js';

interface InlineMarkdownProps {
  /** The markdown text to render. */
  children: string;
  /** Additional CSS class names. */
  className?: string;
}

const RULES = { tags: ALLOWED_HTML_TAGS, attributesByTag: ALLOWED_HTML_ATTRS_BY_TAG };

export function InlineMarkdown({ children, className = '' }: InlineMarkdownProps) {
  // Tolerant: legacy stored content might contain constructs the validator
  // now rejects (e.g. headings, multi-paragraph). Strip them before parsing
  // so the renderer always sees a clean inline tree. Memoised by input
  // string — the unified/remark/rehype pipeline is the dominant cost in
  // this component, and InlineMarkdown is rendered once per agenda item,
  // queue entry, and log entry, so unrelated state changes used to re-walk
  // every visible markdown string on every commit.
  const tree = useMemo<HastRoot | null>(() => {
    const safe = stripUnsupportedMarkdown(children);
    return safe.length === 0 ? null : parseInlineToHast(safe);
  }, [children]);
  // People paste links, which can be wider than the column the text is in, and
  // a browser breaks a line only between words unless told otherwise.
  return <bdi className={`wrap-anywhere ${className}`}>{tree && renderMarkdownTree(tree.children, RULES)}</bdi>;
}
