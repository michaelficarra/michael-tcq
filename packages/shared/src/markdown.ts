/**
 * Markdown subsystem for TCQ.
 *
 * TCQ accepts user-authored markdown for short fields — agenda item names,
 * queue topics, session names, and item conclusions — and renders it back
 * inline. Both the validator (used by Zod at the write boundary) and the
 * renderer (used on the client) live here so the supported subset has a
 * single source of truth.
 *
 * Three concerns, one allowlist:
 *
 *   - **HTML sanitisation.** `sanitiseInlineMarkdown` /
 *     `sanitiseBlockMarkdown` walk the AST and replace any disallowed
 *     raw-HTML fragment (bad tag, bad attribute on an allowed tag, or
 *     disallowed URL scheme on `<a href>`) with a text node containing
 *     the original source — so the offending markup *appears as written*
 *     rather than being silently dropped. Markdown images, and links with
 *     disallowed URL schemes, are likewise escaped to their literal source.
 *     Block-level constructs in inline context are left untouched here, for
 *     the validator to surface as feedback to the author, except on a single
 *     line, where the character that marks one is escaped instead.
 *   - **Strict validation (write boundary).** `validateInlineMarkdown`
 *     parses the input and rejects anything outside the allowlist that
 *     sanitisation didn't already neutralise — i.e. markdown-level
 *     issues like headings in inline context, images, or block
 *     constructs we don't render. Zod schemas apply the two together, as
 *     `cleanInlineMarkdown` and `cleanBlockMarkdown`, with this *after*
 *     sanitisation so the validator never trips on HTML-shaped problems.
 *   - **Lenient strip (render path, agenda import).**
 *     `stripUnsupportedMarkdown` builds on sanitisation and *additionally*
 *     drops markdown-level constructs the validator would reject
 *     (images vanish; block wrappers flatten to inline content). Used by
 *     the client renderer as a pre-pass so that legacy stored data —
 *     which predates this validator — still renders without throwing.
 *
 * The supported subset is intentionally inline-only. See the constants
 * below for the precise lists.
 */

import { unified, type Processor } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import { toString as mdastToString } from 'mdast-util-to-string';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { fromParse5 } from 'hast-util-from-parse5';
import type {
  Root,
  RootContent,
  Html,
  PhrasingContent,
  Paragraph,
  Heading,
  List,
  ListItem,
  Blockquote,
  Table,
  TableRow,
  TableCell,
  BlockContent,
} from 'mdast';
import type { Root as HastRoot, RootContent as HastRootContent } from 'hast';
import {
  MAX_MARKDOWN_DEPTH,
  MAX_MARKDOWN_FORMATTING,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MAX_MARKDOWN_WORD_PUNCTUATION,
} from './limits.js';
import { remarkQuickAutolinks } from './remarkQuickAutolinks.js';

// -- Allowlists ----------------------------------------------------------

/**
 * mdast node types permitted in user-authored inline markdown.
 *
 * `paragraph` is permitted *as the single top-level wrapper* (mdast emits
 * one even for a one-line input). Multi-paragraph documents are caught
 * by the structural check before this list is consulted.
 *
 * `html` represents raw inline HTML; the tag and attributes inside are
 * checked separately against `ALLOWED_HTML_TAGS` /
 * `ALLOWED_HTML_ATTRS_BY_TAG`.
 */
export const INLINE_MDAST_TYPES: readonly string[] = [
  'root',
  'paragraph',
  'text',
  'emphasis',
  'strong',
  'delete',
  'inlineCode',
  'link',
  'break',
  'html',
];

/**
 * Raw HTML inline tags users are allowed to include. The list extends the
 * markdown set with a handful of semantically equivalent HTML tags
 * (`<strong>` ≡ `**`, `<code>` ≡ ``…``, `<del>` ≡ `~~…~~`) plus
 * `<u>`/`<sub>`/`<sup>` for which markdown has no shorthand.
 *
 * Block-level tags, container tags, form tags, and any tag that can run
 * scripts are *not* on this list and will be rejected (or, in the lenient
 * path, stripped).
 */
export const ALLOWED_HTML_TAGS: readonly string[] = [
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'ins',
  'sub',
  'sup',
  'code',
  'dfn',
  'abbr',
  'br',
];

/**
 * Per-tag attribute allowlist. Anything not listed here is rejected — in
 * particular, `class`, `style`, `id`, every `on*` event handler, and
 * `target` (the renderer sets `target="_blank"` itself).
 */
export const ALLOWED_HTML_ATTRS_BY_TAG: Record<string, readonly string[]> = {
  a: ['href', 'title'],
  b: [],
  strong: [],
  i: [],
  em: [],
  u: [],
  s: [],
  del: [],
  ins: [],
  sub: [],
  sup: [],
  code: [],
  dfn: [],
  abbr: ['title'],
  br: [],
};

/**
 * URL schemes accepted on `[text](url)` links and `<a href>` attributes.
 * `javascript:` and `data:` are the obvious XSS surface; anything else
 * exotic (`file:`, `chrome:`, etc.) is also rejected.
 */
export const ALLOWED_URL_SCHEMES: readonly string[] = ['http:', 'https:', 'mailto:'];

// -- Block-level allowlists ---------------------------------------------

/**
 * mdast node types permitted in user-authored *block* markdown — used by
 * the prologue/epilogue sections of the agenda. Strict superset of
 * `INLINE_MDAST_TYPES`, so anything that validates as inline also
 * validates as block. Images are still rejected (handled per-node in
 * `validateBlockMarkdown`).
 */
export const BLOCK_MDAST_TYPES: readonly string[] = [
  ...INLINE_MDAST_TYPES,
  'heading',
  'list',
  'listItem',
  'thematicBreak',
  'blockquote',
  'code',
  'table',
  'tableRow',
  'tableCell',
];

/**
 * Raw HTML tags users are allowed to include in block content. Extends
 * the inline allowlist with the corresponding raw-HTML tag for every
 * markdown block construct on `BLOCK_MDAST_TYPES`, so a user can write
 * either `# heading` or `<h1>heading</h1>` and get the same result.
 *
 * Generic structural tags (`div`, `span`) are deliberately omitted —
 * every supported markdown construct has a corresponding semantic tag
 * already on this list. Images stay off the list (security posture).
 */
export const ALLOWED_BLOCK_HTML_TAGS: readonly string[] = [
  ...ALLOWED_HTML_TAGS,
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'hr',
  'blockquote',
  'pre',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'details',
  'summary',
];

/**
 * Per-tag attribute allowlist for block content. Extends
 * `ALLOWED_HTML_ATTRS_BY_TAG` with the few attributes that are
 * load-bearing on block constructs: `<details open>`, `<ol start>`, and
 * `<th>`/`<td>` cell `align`. Everything else (`class`, `style`, `id`,
 * `colspan`, `rowspan`, every `on*` handler, …) is rejected so the
 * sanitiser surface stays tight.
 */
export const ALLOWED_BLOCK_HTML_ATTRS_BY_TAG: Record<string, readonly string[]> = {
  ...ALLOWED_HTML_ATTRS_BY_TAG,
  p: [],
  h1: [],
  h2: [],
  h3: [],
  h4: [],
  h5: [],
  h6: [],
  ul: [],
  ol: ['start'],
  li: [],
  hr: [],
  blockquote: [],
  pre: [],
  table: [],
  thead: [],
  tbody: [],
  tr: [],
  th: ['align'],
  td: ['align'],
  details: ['open'],
  summary: [],
};

// -- Limits on what is processed ----------------------------------------

/** Why content nested more than `MAX_MARKDOWN_DEPTH` levels deep is refused. */
const TOO_DEEP_REASON = `Formatting can be nested at most ${MAX_MARKDOWN_DEPTH} levels deep.`;

/** Why content with more than `MAX_MARKDOWN_FORMATTING` formatting characters is refused. */
const TOO_MUCH_FORMATTING_REASON = `At most ${MAX_MARKDOWN_FORMATTING.toLocaleString('en-US')} formatting characters and line breaks are supported.`;

/** Why content with more than `MAX_MARKDOWN_WORD_PUNCTUATION` punctuation marks in one word is refused. */
const TOO_MUCH_PUNCTUATION_REASON = `At most ${MAX_MARKDOWN_WORD_PUNCTUATION} punctuation marks without a space between them are supported.`;

/** Why content that is too long once sanitised is refused. */
const TOO_LARGE_REASON = 'Tables and nested formatting this large are not supported.';

/**
 * Thrown on parsing markdown, or the raw HTML within it, that would cost too
 * much to process, with the reason in its message. Callers never see it: the
 * exported functions that accept unchecked input run inside `unlessTooCostly`.
 */
class CostError extends Error {}

/**
 * What `MAX_MARKDOWN_FORMATTING` counts: the characters on which the parser
 * looks back through everything before them, or which stand for more of the
 * rewritten document than themselves, as a table's `|` does. A run of line
 * breaks counts once, as blank lines cost nothing and sanitising adds them.
 */
const FORMATTING_REGEX = /[[\]*_~<`|]|[\r\n]+/g;

/**
 * What `MAX_MARKDOWN_WORD_PUNCTUATION` counts: the characters that might follow
 * a URL rather than end it, at each of which the parser looks ahead, and those
 * that separate the parts of a domain or email address.
 */
const PUNCTUATION_REGEX = /[!"'),.:;?_~&@+-]/g;

/** A run of characters that the parser might take to be one URL. */
const WORD_REGEX = /[^ \t\r\n]+/g;

/**
 * A line that opens as many blockquotes, lists, and footnotes as may be
 * nested. The parser checks every later line against each one it has open, so
 * this is refused before parsing, where `remarkLimitNesting` would only see
 * the result. A line of one repeated `-` or `*` is a thematic break instead.
 */
const TOO_MANY_CONTAINERS_REGEX = new RegExp(
  String.raw`^(?![ \t]*([-*])(?:[ \t]*\1)*[ \t]*$)[ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])[ \t]|\[\^[^\]\s]+\]:)[ \t]*){${MAX_MARKDOWN_DEPTH}}`,
  'm',
);

/** How many times a global pattern matches. */
function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/**
 * Whether anything under `root` is more than `limit` levels below it. Visits
 * the tree a level at a time: recursing would exhaust the stack on just the
 * trees this exists to find.
 */
function isTooDeep<T>(root: T, childrenOf: (node: T) => readonly T[], limit = MAX_MARKDOWN_DEPTH): boolean {
  let level: readonly T[] = [root];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > limit) return true;
    level = level.flatMap(childrenOf);
  }
  return false;
}

/**
 * Plugin that makes parsing throw a `CostError` for markdown nested too
 * deeply. It must come before any plugin that walks the tree as part of
 * parsing, as `remarkGfm` does to find bare URLs, because transforms run in
 * the order their plugins are added.
 */
function remarkLimitNesting(this: Processor): void {
  const data = this.data();
  (data.fromMarkdownExtensions ??= []).push({
    transforms: [
      (tree) => {
        if (isTooDeep<Root | RootContent>(tree, (node) => ('children' in node ? node.children : []))) {
          throw new CostError(TOO_DEEP_REASON);
        }
      },
    ],
  });
}

// -- Parsers (cached) ----------------------------------------------------

const parser = unified().use(remarkParse).use(remarkLimitNesting).use(remarkGfm).use(remarkQuickAutolinks);

/** Parse markdown source, throwing a `CostError` if it would cost too much to process. */
function parse(input: string): Root {
  if (input.length > MAX_MARKDOWN_SOURCE_LENGTH) throw new CostError(TOO_LARGE_REASON);
  if (countMatches(input, FORMATTING_REGEX) > MAX_MARKDOWN_FORMATTING) {
    throw new CostError(TOO_MUCH_FORMATTING_REASON);
  }
  if (input.match(WORD_REGEX)?.some((word) => countMatches(word, PUNCTUATION_REGEX) > MAX_MARKDOWN_WORD_PUNCTUATION)) {
    throw new CostError(TOO_MUCH_PUNCTUATION_REASON);
  }
  if (TOO_MANY_CONTAINERS_REGEX.test(input)) throw new CostError(TOO_DEEP_REASON);
  return parser.parse(input);
}

/**
 * Markdown source with the tree it parses to. Parsing is nearly all of what a
 * field costs the server, so each step of cleaning one hands its tree to the
 * next rather than leaving it to parse the same source again.
 */
interface ParsedMarkdown {
  source: string;
  tree: Root;
}

function parsed(source: string): ParsedMarkdown {
  return { source, tree: parse(source) };
}

const stringifier = unified()
  // GFM is needed both ways: parsing recognises strikethrough/autolinks
  // (above) and stringifying must know how to emit `delete` and table
  // nodes back to source.
  .use(remarkGfm)
  .use(remarkStringify, {
    // Keep the source as close to the input as possible. Nothing here
    // flips CommonMark semantics; these are formatting choices for the
    // re-serialised output produced by `stripUnsupportedMarkdown`.
    bullet: '-',
    emphasis: '*',
    strong: '*',
    fence: '`',
    fences: true,
    rule: '-',
  });

/** The result of `process`, or, if its input would cost too much to process, of `otherwise`, given the reason. */
function unlessTooCostly<T>(process: () => T, otherwise: (reason: string) => T): T {
  try {
    return process();
  } catch (err) {
    if (err instanceof CostError) return otherwise(err.message);
    throw err;
  }
}

/** Markdown source that renders as `text` exactly as written, formatting characters included. */
function literalMarkdown(text: string): string {
  const tree: Root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }] };
  return stringifier.stringify(tree).trim();
}

// -- URL validation ------------------------------------------------------

/**
 * Whether a link's URL uses one of the allowed schemes. The URL is resolved
 * as a browser resolves it, against the address of a page, because the scheme
 * that a browser sees isn't always apparent from the text: it ignores case,
 * any tabs and line breaks, and control characters before the URL. A relative
 * URL takes the page's scheme, and so is allowed.
 */
export function isAllowedUrl(url: string): boolean {
  if (url.trim().length === 0) return false;
  try {
    return ALLOWED_URL_SCHEMES.includes(new URL(url, 'https://tcq.invalid/').protocol);
  } catch {
    return false;
  }
}

// -- Inline-HTML validation ----------------------------------------------

interface HtmlCheck {
  ok: boolean;
  reason?: string;
}

/** A parsed HTML node's children, including the content a `<template>` holds separately. */
function htmlChildren(node: DefaultTreeAdapterTypes.Node): DefaultTreeAdapterTypes.Node[] {
  const children = 'childNodes' in node ? node.childNodes : [];
  return 'content' in node ? [...children, node.content] : children;
}

/**
 * Validate one raw HTML fragment (i.e. one mdast `html` node's `value`)
 * against the supplied tag / attribute allowlists. In inline contexts, mdast
 * emits each tag as its own `html` node, so the value is a single open /
 * close / void tag. In block contexts, the value can be a whole block, with
 * elements nested in it. `parse5` parses it as an HTML fragment so we can
 * inspect tags and attributes uniformly.
 *
 * Pass `ALLOWED_HTML_TAGS` + `ALLOWED_HTML_ATTRS_BY_TAG` for inline
 * contexts (existing behaviour) or the block-level supersets to validate
 * within prologue/epilogue-style block markdown.
 */
function checkHtml(
  value: string,
  allowedTags: readonly string[],
  allowedAttrsByTag: Record<string, readonly string[]>,
): HtmlCheck {
  const fragment = parseFragment(value, { scriptingEnabled: false });
  // Checked before the conversion to hast and the walk below, which recurse.
  if (isTooDeep<DefaultTreeAdapterTypes.Node>(fragment, htmlChildren)) throw new CostError(TOO_DEEP_REASON);
  const tree = fromParse5(fragment) as HastRoot;
  return checkHtmlNodes(tree.children, allowedTags, allowedAttrsByTag);
}

/** Check each of `nodes`, and everything within it, for `checkHtml`. */
function checkHtmlNodes(
  nodes: readonly HastRootContent[],
  allowedTags: readonly string[],
  allowedAttrsByTag: Record<string, readonly string[]>,
): HtmlCheck {
  for (const node of nodes) {
    if (node.type === 'text') continue;
    // Comments and doctypes.
    if (node.type !== 'element') {
      return { ok: false, reason: `${node.type} content is not allowed.` };
    }
    const tag = node.tagName.toLowerCase();
    if (!allowedTags.includes(tag)) {
      return { ok: false, reason: `<${tag}> is not allowed.` };
    }
    const allowedAttrs = allowedAttrsByTag[tag] ?? [];
    for (const [attr, raw] of Object.entries(node.properties ?? {})) {
      // hast normalises property names (e.g. `className`); we only allow
      // the literal HTML attribute names listed for the tag.
      if (!allowedAttrs.includes(attr)) {
        return { ok: false, reason: `<${tag} ${attr}> is not allowed.` };
      }
      if (tag === 'a' && attr === 'href') {
        if (typeof raw !== 'string' || !isAllowedUrl(raw)) {
          return { ok: false, reason: `<a href> must use ${ALLOWED_URL_SCHEMES.join(', ')}.` };
        }
      }
    }
    const childCheck = checkHtmlNodes(node.children, allowedTags, allowedAttrsByTag);
    if (!childCheck.ok) return childCheck;
  }
  return { ok: true };
}

/** Inline-context HTML check — back-compat wrapper around `checkHtml`. */
function checkInlineHtml(value: string): HtmlCheck {
  return checkHtml(value, ALLOWED_HTML_TAGS, ALLOWED_HTML_ATTRS_BY_TAG);
}

/** Block-context HTML check — uses the wider block-allowlist. */
function checkBlockHtml(value: string): HtmlCheck {
  return checkHtml(value, ALLOWED_BLOCK_HTML_TAGS, ALLOWED_BLOCK_HTML_ATTRS_BY_TAG);
}

// -- HTML-token classification ------------------------------------------

type HtmlTokenClassification =
  { kind: 'open'; tag: string } | { kind: 'close'; tag: string } | { kind: 'void'; tag: string } | { kind: 'other' };

// Tags on either allowlist that have no end tag in HTML. Used so a bare
// `<br>` / `<hr>` (no explicit `/>`) is classified as void rather than
// expecting a matching close on the kept-opens stack. `img` isn't here
// because it's rejected at the tag level by both allowlists.
const VOID_HTML_TAGS: readonly string[] = ['br', 'hr'];

// Matches a single HTML start, end, or self-closing tag token. Anchored so
// it only matches when the entire input is one token (which is what mdast
// emits as the `value` of an inline `html` node). The optional attribute
// run is `(?:\s[^>]*?)?` — must begin with whitespace, lazily consumes up
// to the closing `>`, leaving the optional self-closing `/` exposed.
const HTML_TAG_TOKEN_REGEX = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*?)?(\/?)>$/;

/**
 * Classify one mdast `html` node value as an open, close, void, or
 * non-element fragment. mdast emits each inline tag as its own `html`
 * node, so the value is always a single HTML token — `<foo>`, `</foo>`,
 * `<foo/>`, or a comment / doctype / CDATA / processing instruction. The
 * regex only matches the element-tag forms; everything else falls through
 * to `other` and is handled by the existing `checkHtml` path (which
 * already rejects non-element fragments, so they get escaped to text).
 *
 * This classification is what lets the sanitiser pair inline open/close
 * tags so that a close survives iff its matching open did — see how
 * `escapeNodes` uses the result.
 */
function classifyHtmlToken(value: string): HtmlTokenClassification {
  const m = HTML_TAG_TOKEN_REGEX.exec(value);
  if (!m) return { kind: 'other' };
  const tag = m[2].toLowerCase();
  if (m[1] === '/') return { kind: 'close', tag };
  if (m[3] === '/' || (VOID_HTML_TAGS as readonly string[]).includes(tag)) {
    return { kind: 'void', tag };
  }
  return { kind: 'open', tag };
}

// -- Public: validation --------------------------------------------------

export type ValidationResult = { ok: true } | { ok: false; reason: string };

/**
 * Strict validator for user-authored inline markdown. Used by Zod at the
 * write boundary. Returns a specific `reason` so the form can surface a
 * helpful error like *"Headings are not supported."*
 */
export function validateInlineMarkdown(input: string): ValidationResult {
  return unlessTooCostly(
    () => checkDocument(parsed(input), /* block */ false),
    (reason) => ({ ok: false, reason }),
  );
}

/** Whether a field may hold a document, once sanitised. Throws a `CostError` if its raw HTML nests too deeply. */
function checkDocument({ source, tree }: ParsedMarkdown, block: boolean): ValidationResult {
  checkHtmlNesting(source, tree);
  return block ? checkBlockDocument(tree) : checkInlineDocument(tree);
}

/**
 * Whether a document is a single paragraph, the mdast wrapper for inline
 * content, or a single run of raw HTML, rather than headings, lists, tables,
 * blockquotes, code blocks, and so on.
 */
function checkInlineStructure(tree: Root): ValidationResult {
  // Empty input — handled upstream by Zod's `.min(1)`. Treat as ok here
  // so the validator composes cleanly.
  if (tree.children.length === 0) return { ok: true };
  if (tree.children.length > 1) {
    return { ok: false, reason: 'Multiple paragraphs are not supported.' };
  }
  const { type } = tree.children[0];
  if (type !== 'paragraph' && type !== 'html') {
    return { ok: false, reason: `${describeBlock(type)} are not supported.` };
  }
  return { ok: true };
}

function checkInlineDocument(tree: Root): ValidationResult {
  const structure = checkInlineStructure(tree);
  if (!structure.ok || tree.children.length === 0) return structure;

  const top = tree.children[0] as Paragraph | Html;
  if (top.type === 'html') {
    // mdast classifies certain tags (`<script>`, `<iframe>`, `<style>`,
    // bare-tags-on-own-line, ...) as block-level HTML and emits them at
    // the root rather than inside a paragraph. Inspect the value so the
    // error names the actual tag rather than the generic `html` type.
    const check = checkInlineHtml(top.value);
    return check.ok ? { ok: true } : { ok: false, reason: check.reason ?? 'HTML is not allowed.' };
  }
  // Inline: every descendant of the paragraph must be in the inline
  // allowlist; HTML fragments must use only allowed tags + attrs; URLs
  // must use an allowed scheme.
  return checkInlineSubtree(top);
}

/** Friendly name for the offending block type in error messages. */
function describeBlock(type: string): string {
  switch (type) {
    case 'heading':
      return 'Headings';
    case 'list':
      return 'Lists';
    case 'table':
      return 'Tables';
    case 'blockquote':
      return 'Blockquotes';
    case 'thematicBreak':
      return 'Horizontal rules';
    case 'code':
      return 'Code blocks';
    case 'image':
      return 'Images';
    default:
      return `\`${type}\``;
  }
}

function checkInlineSubtree(node: Paragraph | PhrasingContent): ValidationResult {
  if (!(INLINE_MDAST_TYPES as readonly string[]).includes(node.type)) {
    return { ok: false, reason: `${describeBlock(node.type)} are not supported.` };
  }
  if (node.type === 'image') {
    return { ok: false, reason: 'Images are not supported.' };
  }
  if (node.type === 'link') {
    if (!isAllowedUrl(node.url)) {
      return { ok: false, reason: `Links must use ${ALLOWED_URL_SCHEMES.join(', ')}.` };
    }
  }
  if (node.type === 'html') {
    const check = checkInlineHtml(node.value);
    if (!check.ok) return { ok: false, reason: check.reason ?? 'HTML is not allowed.' };
  }
  if ('children' in node) {
    for (const child of node.children) {
      const r = checkInlineSubtree(child as PhrasingContent);
      if (!r.ok) return r;
    }
  }
  return { ok: true };
}

// -- Public: block-level validation -------------------------------------

/**
 * mdast block-content node types whose children are themselves block
 * content (paragraph/list/heading/...). Validated recursively via
 * `checkBlockNode` so a list-inside-a-blockquote-inside-a-list still
 * lands every leaf on the inline or block allowlist.
 */
type BlockContainer = Blockquote | ListItem;

/**
 * Strict validator for user-authored *block* markdown — used for the
 * agenda prologue and epilogue. Accepts anything `validateInlineMarkdown`
 * accepts, plus headings, lists, blockquotes, fenced code blocks,
 * thematic breaks, GFM tables, and the corresponding raw-HTML tags
 * (`<h1>`, `<ul>`, `<blockquote>`, `<details>`, …). Images stay
 * rejected.
 *
 * Inline content nested inside a block container is checked against the
 * existing inline allowlist via `checkInlineSubtree`, so the inline
 * rules apply uniformly regardless of context.
 */
export function validateBlockMarkdown(input: string): ValidationResult {
  return unlessTooCostly(
    () => checkDocument(parsed(input), /* block */ true),
    (reason) => ({ ok: false, reason }),
  );
}

function checkBlockDocument(tree: Root): ValidationResult {
  for (const child of tree.children) {
    const r = checkBlockNode(child);
    if (!r.ok) return r;
  }
  return { ok: true };
}

function checkBlockNode(node: RootContent | BlockContent): ValidationResult {
  // Images are rejected at every level — both markdown `![](…)` (which
  // appears as `type: 'image'` in phrasing content) and raw `<img>`
  // (caught by the HTML allowlist below).
  if (node.type === 'image') {
    return { ok: false, reason: 'Images are not supported.' };
  }
  if (!(BLOCK_MDAST_TYPES as readonly string[]).includes(node.type)) {
    return { ok: false, reason: `${describeBlock(node.type)} are not supported.` };
  }
  switch (node.type) {
    case 'paragraph':
    case 'heading': {
      // Phrasing children — inline allowlist applies.
      const phrasingParent = node as Paragraph | Heading;
      for (const child of phrasingParent.children) {
        const r = checkInlineSubtree(child);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'list': {
      const list = node as List;
      for (const item of list.children) {
        const r = checkBlockNode(item);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'listItem':
    case 'blockquote': {
      const container = node as BlockContainer;
      for (const child of container.children) {
        const r = checkBlockNode(child);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'table': {
      const table = node as Table;
      for (const row of table.children) {
        const r = checkBlockNode(row);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'tableRow': {
      const row = node as TableRow;
      for (const cell of row.children) {
        const r = checkBlockNode(cell);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'tableCell': {
      const cell = node as TableCell;
      for (const child of cell.children) {
        const r = checkInlineSubtree(child);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    case 'html': {
      const check = checkBlockHtml(node.value);
      return check.ok ? { ok: true } : { ok: false, reason: check.reason ?? 'HTML is not allowed.' };
    }
    case 'thematicBreak':
    case 'code':
      // Fenced code-block content is plain text — no inline validation.
      return { ok: true };
    default:
      // Any phrasing node that appears at the block level (e.g. a bare
      // `text` or `inlineCode` inside the root, which mdast wraps in a
      // paragraph anyway) goes through the inline checker.
      return checkInlineSubtree(node as PhrasingContent);
  }
}

// -- Image / link → literal-source reconstruction ------------------------

/**
 * Reconstruct the markdown source for an image node so it can be emitted
 * as a literal text node — disallowed images are escaped (rather than
 * dropped) so the original `![alt](url)` appears as written to the
 * reader. The remark-stringify pass that runs over the resulting tree
 * escapes the leading `!` / `[` so the round-trip lands on a text hast
 * node, never an image element again.
 */
function imageSourceLiteral(alt: string | null | undefined, url: string, title: string | null | undefined): string {
  const t = typeof title === 'string' && title.length > 0 ? ` "${title.replace(/"/g, '\\"')}"` : '';
  return `![${alt ?? ''}](${url}${t})`;
}

/**
 * Reconstruct the markdown source for a link node whose URL scheme is
 * disallowed (typically `javascript:` or `data:`). The link is emitted
 * verbatim as text so the reader can see what was written rather than
 * an unwrapped link text whose target silently vanished. Inner
 * formatting is collapsed to its plain-text content — preserving the
 * formatting would require splicing children back inline, which defeats
 * the "appear as written" intent.
 */
function linkSourceLiteral(node: {
  url: string;
  title?: string | null;
  children: ReadonlyArray<PhrasingContent>;
}): string {
  const inner = mdastToString({ type: 'paragraph', children: node.children as PhrasingContent[] } as Paragraph);
  const t = typeof node.title === 'string' && node.title.length > 0 ? ` "${node.title.replace(/"/g, '\\"')}"` : '';
  return `[${inner}](${node.url}${t})`;
}

// -- Public: HTML sanitisation (write-boundary path) ---------------------

/**
 * Sanitise inline markdown: replace any HTML fragment outside the inline
 * allowlist — disallowed tag, disallowed attribute on an allowed tag,
 * disallowed URL scheme on `<a href>`, comment / doctype / cdata content
 * — with a text node containing the original source. Markdown images and
 * links with disallowed URL schemes are likewise escaped to their literal
 * source. A single line that markdown would read as a block construct has
 * the character that marks it escaped (see `asInlineText`). Everything else
 * is kept exactly as typed, except in the rare document that
 * `spliceLiterals` can't rewrite in place, which is re-serialised whole.
 * Other markdown constructs are left untouched so the strict validator can
 * flag them with a specific reason at the write boundary. So is the whole of
 * a document with such constructs at its top level, or one that would cost
 * too much to process.
 */
export function sanitiseInlineMarkdown(input: string): string {
  return unlessTooCostly(
    () => sanitise(input, /* block */ false).source,
    () => input,
  );
}

/**
 * Parse `input`, with the character that marks it escaped if it is a single line
 * that markdown would read as a block construct. An inline field can't show
 * one, so such a line is the text its author typed: "# of attendees" rather
 * than a heading, and "2026. A year in review" rather than a list. If escaping
 * still leaves a block construct, the line is kept as it was, for the
 * validator to refuse with a specific reason. Over several lines, the same
 * characters can make a structure, such as a list of 2 items, which is refused.
 */
function parseAsInlineText(input: string): ParsedMarkdown {
  const asTyped = parsed(input);
  if (/[\r\n]/.test(input) || checkInlineStructure(asTyped.tree).ok) return asTyped;
  const escaped = parsed(escapeLeadingMarker(input));
  return checkInlineStructure(escaped.tree).ok ? escaped : asTyped;
}

/**
 * `line` with the character that would mark it as a block construct escaped,
 * as a backslash makes any ASCII punctuation character read as itself. That is
 * the first character if it is ASCII punctuation, as for a heading's `#`, a
 * quote's `>`, a list item's `-`, or a code fence's first backtick. An ordered
 * list item starts with its number, so the `.` or `)` after that is escaped
 * instead.
 */
function escapeLeadingMarker(line: string): string {
  const number = /^\d{1,9}(?=[.)])/.exec(line)?.[0];
  if (number !== undefined) return `${number}\\${line.slice(number.length)}`;
  // The 4 ranges of ASCII punctuation.
  return /^[!-/:-@[-`{-~]/.test(line) ? `\\${line}` : line;
}

/**
 * Sanitise block markdown — same contract as `sanitiseInlineMarkdown`
 * but using the wider block allowlist (`<details>`, `<table>`, …) so
 * prologue / epilogue authors can use the full block subset and only
 * unsupported tags get escaped.
 */
export function sanitiseBlockMarkdown(input: string): string {
  return unlessTooCostly(
    () => sanitise(input, /* block */ true).source,
    () => input,
  );
}

/** Sanitise a field's markdown, throwing a `CostError` if it, or what it becomes, would cost too much to process. */
function sanitise(input: string, block: boolean): ParsedMarkdown {
  const document = block ? parsed(input) : parseAsInlineText(input);
  const { source, tree } = document;
  // The validator refuses this whatever its HTML, and rewriting it could
  // make it many times longer, as it does a table with rows short of cells.
  if (!block && !checkInlineStructure(tree).ok) return document;
  const escaped: SourceSpan[] = [];
  tree.children = escapeNodes(tree.children, block, escaped) as RootContent[];
  const reserialised = () => parsed(stringifier.stringify(tree).trim());
  // A block field is always re-serialised, as that also normalises a
  // construct whose rewritten form is far larger than its source — a table
  // with rows short of cells gains them all — so that the size and
  // formatting caps measure, and can refuse, what will be stored and
  // rendered to everyone. An inline field holds no such construct, and
  // re-serialising it would backslash-escape markdown-significant
  // characters throughout and renormalise emphasis delimiters, which its
  // edit form and copied text would then show.
  if (block) return reserialised();
  // With nothing to escape, `escapeNodes` leaves the tree as it was.
  if (escaped.length === 0) return document;
  return spliceLiterals(source, escaped) ?? reserialised();
}

// -- Public: cleaning a field (write-boundary path) ----------------------

/** The markdown to store for what an author typed, or the reason to refuse it. */
export type CleanedMarkdown = { ok: true; value: string } | { ok: false; reason: string };

/**
 * What an inline field stores for what its author typed: sanitised as by
 * `sanitiseInlineMarkdown`, and refused if `validateInlineMarkdown` refuses the
 * result. It parses the document less often than those would in turn.
 */
export function cleanInlineMarkdown(input: string): CleanedMarkdown {
  return clean(input, /* block */ false);
}

/** `cleanInlineMarkdown` for a block field: the agenda prologue and epilogue. */
export function cleanBlockMarkdown(input: string): CleanedMarkdown {
  return clean(input, /* block */ true);
}

function clean(input: string, block: boolean): CleanedMarkdown {
  return unlessTooCostly<CleanedMarkdown>(
    () => {
      const document = sanitise(input, block);
      const result = checkDocument(document, block);
      return result.ok ? { ok: true, value: document.source } : result;
    },
    (reason) => ({ ok: false, reason }),
  );
}

/** Where a node's source lies in the input it was parsed from, by UTF-16 offset. */
interface SourceSpan {
  start: number | undefined;
  end: number | undefined;
}

/** The span of `node`'s source, from the position the parser gave it. */
function sourceSpan(node: RootContent | BlockContent | PhrasingContent): SourceSpan {
  return { start: node.position?.start.offset, end: node.position?.end.offset };
}

/**
 * `input` with the source of each node that `escapeNodes` escaped replaced by
 * markdown showing it as written, and every other character as the author
 * typed it. Null when that can't be relied on, for the caller to re-serialise
 * the whole tree instead: when a node has no position, or when the result
 * still holds something to escape. The validator checks the result either
 * way, so falling back only spares the author a refusal for something that
 * re-serialising would have neutralised.
 */
function spliceLiterals(input: string, spans: readonly SourceSpan[]): ParsedMarkdown | null {
  let out = '';
  let last = 0;
  for (const { start, end } of [...spans].sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
    if (start === undefined || end === undefined || start < last) return null;
    out += input.slice(last, start) + literalMarkdown(input.slice(start, end));
    last = end;
  }
  out += input.slice(last);
  const document = parsed(out);
  const remaining: SourceSpan[] = [];
  escapeNodes(document.tree.children, false, remaining);
  return remaining.length === 0 ? document : null;
}

// -- Public: lenient strip-and-reserialise -------------------------------

/**
 * Lenient counterpart to `validateInlineMarkdown`. Parses the input,
 * runs the same HTML-escape pass as `sanitiseInlineMarkdown`, and also
 * flattens block-level wrappers (headings, lists, blockquotes, …) to
 * their inline text content so the result is a single paragraph the
 * inline renderer can display. Used by:
 *
 *   - the client renderer as a pre-pass for legacy stored data;
 *   - the agenda import parser, where pre-existing TC39 markdown often
 *     includes constructs we don't render but the surviving inline
 *     content is still useful.
 *
 * A document that would cost too much to process is escaped whole, so it appears
 * as written.
 */
export function stripUnsupportedMarkdown(input: string): string {
  return unlessTooCostly(
    () => {
      const tree = parse(input);
      const flat = flattenToInline(tree.children);
      const cleaned: Root = {
        type: 'root',
        children: flat.length > 0 ? [{ type: 'paragraph', children: flat }] : [],
      };
      return stringifier.stringify(cleaned).trim();
    },
    () => literalMarkdown(input),
  );
}

/**
 * Reduce a forest of mdast nodes (block- or inline-level) to a flat list
 * of phrasing content. Block wrappers (paragraph, heading, list, etc.)
 * are replaced by their flattened children. Disallowed HTML, markdown
 * images, and disallowed-scheme links are all escaped to text nodes
 * containing their original source so they appear as written rather
 * than vanishing silently.
 */
function flattenToInline(nodes: ReadonlyArray<RootContent | PhrasingContent>): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  // Mirrors the kept-opens stack in `escapeNodes` — pairs inline
  // `<foo>` … `</foo>` so a close survives iff its open did. See the
  // long-form comment in `escapeNodes` for the rationale.
  const openStack: string[] = [];
  for (const node of nodes) {
    if (node.type === 'image') {
      // Markdown image — escape the source so the reader sees the
      // original `![alt](url)` rather than a missing element.
      out.push({ type: 'text', value: imageSourceLiteral(node.alt, node.url, node.title) });
      continue;
    }
    if (node.type === 'html') {
      // For inline HTML: keep allow-listed tags verbatim (mdast emits
      // open/close as separate nodes; adjacent text carries the content).
      // Disallowed HTML — and orphan closes whose open we already
      // escaped — become text nodes containing the original tag source so
      // the markup appears as the author wrote it.
      const token = classifyHtmlToken(node.value);
      if (token.kind === 'close') {
        // Mirrors `escapeNodes` — see the comment there for why we walk
        // down the stack instead of only matching the top.
        const matchIdx = openStack.lastIndexOf(token.tag);
        if (matchIdx !== -1) {
          openStack.length = matchIdx;
          out.push(node);
        } else {
          out.push({ type: 'text', value: node.value });
        }
        continue;
      }
      const check = checkInlineHtml(node.value);
      if (!check.ok) {
        out.push({ type: 'text', value: node.value });
        continue;
      }
      if (token.kind === 'open') openStack.push(token.tag);
      out.push(node);
      continue;
    }
    if (!(INLINE_MDAST_TYPES as readonly string[]).includes(node.type)) {
      // Block-level (heading, list, blockquote, etc.) — descend into its
      // children, which yields just the inline content. Lenient-only;
      // the sanitise path keeps the original block node.
      const text = mdastToString(node);
      if (text.length > 0) {
        // Insert a separating space so adjacent block content doesn't
        // mash together, then collapse later.
        if (out.length > 0) out.push({ type: 'text', value: ' ' });
        out.push({ type: 'text', value: text });
      }
      continue;
    }
    if (node.type === 'link' && !isAllowedUrl(node.url)) {
      // Disallowed URL — emit the link source as literal text so the
      // suspicious href is visible rather than silently unwrapped.
      out.push({ type: 'text', value: linkSourceLiteral(node) });
      continue;
    }
    if (node.type === 'paragraph') {
      // Top-level paragraph wrapper — flatten away.
      out.push(...flattenToInline(node.children));
      continue;
    }
    if ('children' in node) {
      // Inline wrapper (emphasis, strong, link, ...) — recurse to clean
      // its children, then keep the wrapper.
      const cleanedChildren = flattenToInline(node.children as PhrasingContent[]);
      out.push({ ...node, children: cleanedChildren } as PhrasingContent);
      continue;
    }
    out.push(node as PhrasingContent);
  }
  return out;
}

/**
 * Walk a forest of block- or inline-level nodes and replace disallowed
 * HTML / images / bad-URL links with text nodes containing the original
 * source. Used by `sanitiseInlineMarkdown` / `sanitiseBlockMarkdown` —
 * unlike `flattenToInline`, this does *not* flatten block wrappers to
 * text, so block structure (paragraphs, headings, lists, tables, …)
 * survives intact for the validator to inspect (inline-context) or for
 * the block renderer to use (block-context). The `block` flag picks the
 * wider block HTML allowlist.
 */
function escapeNodes(
  nodes: ReadonlyArray<RootContent | BlockContent | PhrasingContent>,
  block = false,
  // Gains the source span of every node replaced with literal text, at any
  // depth, so the caller can tell whether anything was escaped and where.
  escaped: SourceSpan[] = [],
): Array<RootContent | BlockContent | PhrasingContent> {
  const out: Array<RootContent | BlockContent | PhrasingContent> = [];
  // Stack of tag names whose opening tag we kept as an `html` node and
  // which still need a matching close. Pairs inline `<foo>` … `</foo>`
  // across siblings so that a close survives iff its open did. Without
  // this, two bugs slip through:
  //   1. parse5 silently drops stray end tags, so `checkHtml('</foo>')`
  //      returns ok for any unmatched close — letting it through to the
  //      render pipeline, where parse5 drops it again and the closing
  //      angle brackets vanish from the rendered DOM.
  //   2. A close whose individual name is allow-listed but whose open
  //      was escaped (e.g. `<u onclick="x">…</u>`) would similarly
  //      survive on its own and then be dropped at render time as an
  //      orphan end tag.
  // The stack is local to this sibling list; recursive calls into
  // `children` get their own stack.
  const openStack: string[] = [];
  for (const node of nodes) {
    if (node.type === 'image') {
      // Markdown image at any level — escape to literal source text.
      escaped.push(sourceSpan(node));
      out.push({ type: 'text', value: imageSourceLiteral(node.alt, node.url, node.title) });
      continue;
    }
    if (node.type === 'html') {
      const token = classifyHtmlToken(node.value);
      if (token.kind === 'close') {
        // Keep only when a matching open is somewhere on the stack —
        // walking *down* through intermediate frames pops any opens
        // whose end tag is optional in HTML (e.g. `<ul><li>foo</ul>`
        // legitimately omits `</li>`, and the surviving `<ul>` is
        // deeper down the stack than the unclosed `<li>`). If nothing
        // matches, escape so the closing angle brackets show up in the
        // rendered output rather than being dropped at render time.
        const matchIdx = openStack.lastIndexOf(token.tag);
        if (matchIdx !== -1) {
          openStack.length = matchIdx;
          out.push(node);
        } else {
          escaped.push(sourceSpan(node));
          out.push({ type: 'text', value: node.value });
        }
        continue;
      }
      const check = block ? checkBlockHtml(node.value) : checkInlineHtml(node.value);
      if (!check.ok) {
        escaped.push(sourceSpan(node));
        out.push({ type: 'text', value: node.value });
        continue;
      }
      // Only opens go on the stack; voids and other passing fragments
      // (e.g. block HTML containing a complete element) don't need
      // pairing.
      if (token.kind === 'open') openStack.push(token.tag);
      out.push(node);
      continue;
    }
    if (node.type === 'link' && !isAllowedUrl(node.url)) {
      escaped.push(sourceSpan(node));
      out.push({ type: 'text', value: linkSourceLiteral(node) });
      continue;
    }
    if ('children' in node) {
      // Recurse to clean nested content while preserving the wrapper.
      const cleaned = escapeNodes(node.children as Array<RootContent | BlockContent | PhrasingContent>, block, escaped);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (node as any).children = cleaned;
      out.push(node);
      continue;
    }
    out.push(node);
  }
  return out;
}

// -- Public: lenient block strip-and-reserialise -------------------------

/**
 * Lenient counterpart to `validateBlockMarkdown`. Walks the tree and
 * drops anything the validator would reject — images vanish, disallowed
 * raw-HTML fragments are removed, disallowed link schemes are unwrapped
 * to their link text — while preserving the block structure (paragraphs,
 * headings, lists, code blocks, tables, …) so the rendered output keeps
 * its shape. Used by the client renderer as a pre-pass for legacy or
 * partially-corrupted stored content. A document that would cost too much to
 * process is escaped whole, so it appears as written.
 */
export function stripUnsupportedBlockMarkdown(input: string): string {
  return unlessTooCostly(
    () => {
      const tree = parse(input);
      const cleaned: Root = {
        type: 'root',
        children: cleanBlockNodes(tree.children) as RootContent[],
      };
      return stringifier.stringify(cleaned).trim();
    },
    () => literalMarkdown(input),
  );
}

/**
 * Recursive block-content cleaner. Returns the kept children for the
 * caller to splice into its own children array. Disallowed HTML,
 * markdown images, and bad-URL links are replaced with text nodes
 * containing the literal source so they appear as written; block
 * wrappers we don't recognise fall back to a paragraph of their text
 * content; containers (list, blockquote, table) recurse into their
 * bodies.
 */
function cleanBlockNodes(nodes: ReadonlyArray<RootContent | BlockContent | PhrasingContent>): Array<RootContent> {
  const out: RootContent[] = [];
  for (const node of nodes) {
    if (node.type === 'image') {
      // Markdown image — escape to a paragraph of literal source text.
      out.push({
        type: 'paragraph',
        children: [{ type: 'text', value: imageSourceLiteral(node.alt, node.url, node.title) }],
      });
      continue;
    }
    if (node.type === 'html') {
      // At block level the wider allowlist applies (`<details>`,
      // `<hr>`, …). Disallowed block-level HTML is escaped to a
      // paragraph of literal text so it shows up in the rendered output.
      if (checkBlockHtml(node.value).ok) {
        out.push(node as RootContent);
      } else {
        out.push({ type: 'paragraph', children: [{ type: 'text', value: node.value }] });
      }
      continue;
    }
    if (!(BLOCK_MDAST_TYPES as readonly string[]).includes(node.type)) {
      // Block type we don't recognise — fall back to text so nothing
      // load-bearing in the content is lost.
      const text = mdastToString(node);
      if (text.length > 0) {
        out.push({ type: 'paragraph', children: [{ type: 'text', value: text }] });
      }
      continue;
    }
    switch (node.type) {
      case 'paragraph':
      case 'heading': {
        const phrasingParent = node as Paragraph | Heading;
        const kept = flattenToInline(phrasingParent.children);
        out.push({ ...phrasingParent, children: kept } as RootContent);
        break;
      }
      case 'list': {
        const list = node as List;
        const kept = cleanBlockNodes(list.children) as ListItem[];
        out.push({ ...list, children: kept });
        break;
      }
      case 'listItem':
      case 'blockquote': {
        const container = node as BlockContainer;
        const kept = cleanBlockNodes(container.children) as BlockContent[];
        out.push({ ...container, children: kept } as RootContent);
        break;
      }
      case 'table': {
        const table = node as Table;
        const kept = cleanBlockNodes(table.children) as TableRow[];
        out.push({ ...table, children: kept });
        break;
      }
      case 'tableRow': {
        const row = node as TableRow;
        const kept = cleanBlockNodes(row.children) as TableCell[];
        out.push({ ...row, children: kept } as RootContent);
        break;
      }
      case 'tableCell': {
        const cell = node as TableCell;
        const kept = flattenToInline(cell.children);
        out.push({ ...cell, children: kept } as RootContent);
        break;
      }
      default:
        // thematicBreak, code, and anything else with no recursive
        // structure passes through unchanged.
        out.push(node as RootContent);
    }
  }
  return out;
}

// -- Public: plain-text extraction --------------------------------------

/** Rewrites what `extractPlainText` finds, before it is joined, to match what the client's renderers show. */
interface PlainTextRewrites {
  /** Rewrites each run of prose text, which leaves out the text of code and links. */
  mapText: (text: string) => string;
  /** Rewrites the text of a link to `url`. */
  mapLink: (url: string, text: string) => string;
}

/**
 * Extract the readable text content of a markdown fragment, dropping all
 * formatting and links. Drop-in replacement for the regex-based
 * `stripMarkdown` previously in `parseAgenda.ts` — used for extracting
 * plain-text presenter / duration tokens during agenda import.
 *
 * The text is as written, unless the client has some of it rewritten, as it
 * does to localise date-times and shorten links. A document that would cost too
 * much to process is returned with its formatting characters, which is how the
 * renderers show it.
 */
export function extractPlainText(input: string, rewrites?: PlainTextRewrites): string {
  return plainText(input, (tree) => {
    if (rewrites) rewriteText(tree, rewrites);
  });
}

/** The text of the tree that `input` parses to, once `prepare` has rewritten it in place. */
function plainText(input: string, prepare: (tree: Root) => void): string {
  const text = unlessTooCostly(
    () => {
      const tree = parse(input);
      prepare(tree);
      // Walk top-level children and join with a single space — `mdastToString`
      // applied to the root concatenates paragraphs without any separator,
      // which mashes "foo\n\nbar" into "foobar".
      return tree.children.map((child) => mdastToString(child)).join(' ');
    },
    () => input,
  );
  return text.replace(/\s+/g, ' ').trim();
}

/** Characters for private use, which stand around the text of each link while looking for asides. */
const LINK_START = '\uE000';
const LINK_END = '\uE001';

/**
 * The outermost pairs of parentheses in `text`, as where each starts and ends.
 * Any in the text of a link don't count, nor does one without its other half.
 */
function outermostParentheses(text: string): [start: number, end: number][] {
  const pairs: [start: number, end: number][] = [];
  const unclosed: number[] = [];
  let inLink = false;
  for (const { 0: character, index } of text.matchAll(new RegExp(`[()${LINK_START}${LINK_END}]`, 'g'))) {
    if (character === LINK_START || character === LINK_END) inLink = character === LINK_START;
    else if (inLink) continue;
    else if (character === '(') unclosed.push(index);
    else {
      const start = unclosed.pop();
      if (start === undefined) continue;
      // The pairs found within this one.
      while (pairs.length > 0 && pairs[pairs.length - 1][0] > start) pairs.pop();
      pairs.push([start, index + 1]);
    }
  }
  return pairs;
}

/**
 * Extract the readable text of a markdown fragment as `extractPlainText` does,
 * but leave out any parentheses that have a link in them, as in "Upsert for
 * Stage 4 ([slides](…), PRs [#14](…) (normative))", or anything that `others`
 * matches. Agenda items gain and lose those as their meeting approaches, without
 * becoming other items.
 */
export function extractTextWithoutAsides(input: string, others?: RegExp): string {
  const text = plainText(input, markLinks);
  let kept = '';
  let from = 0;
  for (const [start, end] of outermostParentheses(text)) {
    const aside = text.slice(start, end);
    if (!aside.includes(LINK_START) && !others?.test(aside)) continue;
    kept += text.slice(from, start);
    from = end;
  }
  kept += text.slice(from);
  return kept.replaceAll(LINK_START, '').replaceAll(LINK_END, '').replace(/\s+/g, ' ').trim();
}

/** Put `LINK_START` and `LINK_END` around the text of every link under `node`, in place. */
function markLinks(node: Root | RootContent): void {
  if (node.type === 'link' || node.type === 'linkReference') {
    node.children = [{ type: 'text', value: `${LINK_START}${mdastToString(node)}${LINK_END}` }];
  } else if ('children' in node) {
    for (const child of node.children) markLinks(child);
  }
}

/**
 * Rewrite every prose `text` node and every link under `node` in place. Code
 * nodes carry their text in `value` rather than in `text` children, so they're
 * skipped without a check.
 */
function rewriteText(node: Root | RootContent, rewrites: PlainTextRewrites): void {
  if (node.type === 'text') node.value = rewrites.mapText(node.value);
  else if (node.type === 'link') {
    node.children = [{ type: 'text', value: rewrites.mapLink(node.url, mdastToString(node)) }];
  } else if ('children' in node && node.type !== 'linkReference') {
    for (const child of node.children) rewriteText(child, rewrites);
  }
}

// -- Public: AST access for the renderer --------------------------------

/**
 * Parse a string of inline markdown to mdast and return the root. Caller
 * is responsible for pre-validating or pre-stripping; this function does
 * not enforce the allowlist.
 */
export function parseInlineMarkdown(input: string): Root {
  return parse(input);
}

/**
 * Pipeline that produces a hast tree with inline HTML resolved into
 * proper element nodes (rather than mdast's open/close `html` token
 * pairs). This is the form the renderer wants — a single tree to walk.
 */
const renderPipeline = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkQuickAutolinks)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw);

/**
 * Parse the input as inline markdown and return a hast tree with raw
 * inline HTML resolved into proper hast elements. The renderer walks
 * this tree directly. Callers should pass content that has already been
 * through `stripUnsupportedMarkdown` (or come straight from the
 * validator on the write side) so the tree only contains allow-listed
 * nodes; this function does not re-enforce the allowlist itself.
 *
 * Content stored before the limits existed can nest deeply enough that
 * rendering it would exhaust the stack, so it is shown as written instead.
 * That applies at twice the depth that the validators allow, as rendering adds
 * a level or 2 to some constructs, such as a table's body.
 */
export function parseInlineToHast(input: string): HastRoot {
  return renderTree(input);
}

/**
 * Parse the input as block markdown and return a hast tree with raw
 * HTML resolved into proper hast elements. Functionally identical to
 * `parseInlineToHast` — the underlying pipeline parses full markdown
 * end-to-end either way. The two are exported separately so callers
 * express which allowlist they expect the tree to comply with: pass
 * inline-stripped input to the inline renderer, block-stripped input
 * to the block renderer.
 */
export function parseBlockToHast(input: string): HastRoot {
  return renderTree(input);
}

function renderTree(input: string): HastRoot {
  const tree = toHast(renderPipeline.parse(input));
  if (!renderedTooDeep(tree, 2 * MAX_MARKDOWN_DEPTH)) return tree;
  return toHast(renderPipeline.parse(literalMarkdown(input)));
}

function toHast(tree: Root): HastRoot {
  return renderPipeline.runSync(tree) as HastRoot;
}

function renderedTooDeep(tree: HastRoot, limit: number): boolean {
  return isTooDeep<HastRoot | HastRootContent>(tree, (node) => ('children' in node ? node.children : []), limit);
}

/**
 * Throw a `CostError` if a document's raw HTML tags nest too deeply once it is
 * rendered. In the parsed source they don't nest at all: `<b><b>a` is 2 tags
 * and some text, side by side.
 */
function checkHtmlNesting(source: string, tree: Root): void {
  if (/<[a-z]/i.test(source) && renderedTooDeep(toHast(tree), MAX_MARKDOWN_DEPTH)) {
    throw new CostError(TOO_DEEP_REASON);
  }
}
