/**
 * Draws a parsed markdown tree as React elements, for `InlineMarkdown` and
 * `BlockMarkdown`. Each gives the subset it supports, as `MarkdownRules`;
 * links, code, and the other inline elements look the same in both.
 *
 * Links and code are isolated from the text around them, which may run from right
 * to left: a link in the direction of its own text, as a URL runs from left to
 * right, and so does code, whatever is in it.
 *
 * The elements are made directly, with no `dangerouslySetInnerHTML`. Text
 * outside code and links shows zoned date-times in the viewer's time zone
 * (`<LocalisedText>`).
 */

import { Fragment, type ReactNode } from 'react';
import { isAllowedUrl } from '@tcq/shared';
import type { RootContent } from 'hast';
import { LocalisedText } from '../components/LocalisedText.js';

/** An element's attributes, with only those its rules allow. */
export type MarkdownAttributes = Record<string, string | number | boolean>;

/** A supported subset of markdown, and how its block elements are drawn. */
interface MarkdownRules {
  /** The elements allowed. Of any other, only the contents are drawn. */
  tags: readonly string[];
  /** The attributes allowed on each element that may have any. */
  attributesByTag: Readonly<Record<string, readonly string[]>>;
  /** Draws a block element, given its drawn contents, or returns undefined for an inline one. */
  renderBlock?: (tag: string, attributes: MarkdownAttributes, contents: ReactNode) => ReactNode | undefined;
}

// `external-link` appends the NE arrow indicator — see index.css. Every
// rendered link is external (target="_blank") so the class is always
// applied.
const LINK_CLASS =
  'external-link bidi-plaintext text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 underline';
// Inside a code block, which has its own padding, a code span's would indent
// only the first line.
const CODE_CLASS = 'bg-stone-100 dark:bg-stone-800 text-title px-1 rounded-chip text-[0.9em] [pre>&]:px-0';

/**
 * Match a "naked" GitHub issue or PR URL — `https://github.com/<org>/
 * <repo>/(issues|pull)/<number>` with an optional trailing `/`, query,
 * or fragment. Deeper paths like `/files` or `/commits/...` are left
 * alone, since they reference a sub-view of the issue/PR rather than
 * the issue/PR itself.
 */
const GITHUB_ISSUE_PR_RE = /^https?:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/(?:issues|pull)\/(\d+)\/?(?:[?#]|$)/;

/**
 * If the link's only child is a text node whose value matches the href
 * (i.e. the source was an autolink or `[url](url)`) and the URL is a
 * GitHub issue/PR, return the canonical short form, `org/repo#1234`;
 * otherwise null. Links whose author chose explicit text (`[some PR](url)`,
 * `[#123](url)`) keep that text.
 */
function githubShortlink(href: string, children: readonly RootContent[]): string | null {
  const [child] = children;
  if (children.length !== 1 || child.type !== 'text' || child.value !== href) return null;
  const match = href.match(GITHUB_ISSUE_PR_RE);
  return match && `${match[1]}/${match[2]}#${match[3]}`;
}

/**
 * Draw `nodes` by `rules`. `literal` marks nodes inside code or a link, whose
 * text is shown exactly as typed: rewriting a date-time there would change code
 * or a URL.
 */
export function renderMarkdownTree(nodes: readonly RootContent[], rules: MarkdownRules, literal = false): ReactNode {
  return nodes.map((node, i) => <Fragment key={i}>{renderNode(node, rules, literal)}</Fragment>);
}

function renderNode(node: RootContent, rules: MarkdownRules, literal: boolean): ReactNode {
  if (node.type === 'text') return literal ? node.value : <LocalisedText>{node.value}</LocalisedText>;
  if (node.type !== 'element') return null;
  const tag = node.tagName.toLowerCase();

  // An element that isn't allowed was mostly removed before parsing; this is
  // a defensive fallback. It also flattens the `<p>` that remark-rehype wraps
  // inline content in, which inside a <span> would break the layout.
  if (!rules.tags.includes(tag)) return renderMarkdownTree(node.children, rules, literal);

  const attributes: MarkdownAttributes = {};
  for (const name of rules.attributesByTag[tag] ?? []) {
    const value = node.properties?.[name];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') attributes[name] = value;
  }
  const title = typeof attributes.title === 'string' ? attributes.title : undefined;

  if (tag === 'a') {
    const { href } = attributes;
    if (typeof href !== 'string' || !isAllowedUrl(href)) return renderMarkdownTree(node.children, rules, literal);
    return (
      <a href={href} title={title} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
        {githubShortlink(href, node.children) ?? renderMarkdownTree(node.children, rules, true)}
      </a>
    );
  }
  if (tag === 'br') return <br />;

  const contents = renderMarkdownTree(node.children, rules, literal || tag === 'code' || tag === 'pre');
  if (tag === 'code') {
    return (
      <code dir="ltr" className={CODE_CLASS}>
        {contents}
      </code>
    );
  }

  const block = rules.renderBlock?.(tag, attributes, contents);
  if (block !== undefined) return block;

  const Tag = tag as 'b' | 'strong' | 'i' | 'em' | 'u' | 's' | 'del' | 'ins' | 'sub' | 'sup' | 'dfn' | 'abbr';
  return <Tag title={title}>{contents}</Tag>;
}
