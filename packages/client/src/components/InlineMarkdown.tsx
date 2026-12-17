/**
 * Render the supported subset of inline markdown as React.
 *
 * The supported subset and its allowlist live in
 * `@tcq/shared/src/markdown.ts`. This component:
 *
 *   1. Parses the input, unless it already has been (see `parsedMarkdown`).
 *   2. Turns that into a hast tree, with raw inline HTML resolved into proper
 *      element nodes (see `inlineToHast`). Legacy stored content (predating
 *      the validator) renders without throwing — anything outside the
 *      allowlist becomes plain text.
 *   3. Draws the tree as React elements (see `renderMarkdownTree`).
 *
 * The text is in a `<bdi>`, so that it has the direction of its own script, and
 * right-to-left text leaves whatever is around it in order. To cut it short, give
 * this the `truncate`, in a flex container, rather than an element around it:
 * text is cut at the end that its own direction gives it only where the element
 * that cuts it has that direction.
 */

import { useMemo } from 'react';
import { ALLOWED_HTML_ATTRS_BY_TAG, ALLOWED_HTML_TAGS, inlineToHast } from '@tcq/shared';
import { renderMarkdownTree } from '../lib/markdownTree.js';
import { parsedMarkdown } from '../lib/parsedMarkdown.js';

interface InlineMarkdownProps {
  /** The markdown text to render. */
  children: string;
  /** Additional CSS class names. */
  className?: string;
}

const RULES = { tags: ALLOWED_HTML_TAGS, attributesByTag: ALLOWED_HTML_ATTRS_BY_TAG };

export function InlineMarkdown({ children, className = '' }: InlineMarkdownProps) {
  // Memoised, as InlineMarkdown is rendered once per agenda item, queue entry,
  // and log entry, so unrelated state changes would otherwise build the tree of
  // every visible markdown string again on every commit.
  const tree = useMemo(() => inlineToHast(parsedMarkdown(children)), [children]);
  // People paste links, which can be wider than the column the text is in, and
  // a browser breaks a line only between words unless told otherwise.
  return <bdi className={`wrap-anywhere ${className}`}>{renderMarkdownTree(tree.children, RULES)}</bdi>;
}
