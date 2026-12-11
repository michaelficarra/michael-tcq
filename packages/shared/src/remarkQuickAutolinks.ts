/**
 * Plugin that keeps the time `remark-gfm` takes to look for bare URLs and
 * email addresses proportional to the length of the text.
 *
 * These aren't allowed within a link's text, so at every word the GFM
 * extension walks back through all it has parsed, looking for a `[` still
 * open. It remembers the places with none before them, so that it walks over
 * them once, but not the `[` it finds. Within one long pair of brackets, its
 * time therefore grows with the square of the length: 10,000 characters took
 * over a second. This plugin remembers the `[`, and changes nothing about
 * what is recognised.
 */

import type { Processor } from 'unified';
import type { Construct, Extension, Token, TokenizeContext } from 'micromark-util-types';
// For the field it adds to `Token`.
import type {} from 'micromark-extension-gfm-autolink-literal';

/** The GFM constructs that look for a `[` still open before them. */
const AUTOLINK_CONSTRUCTS: readonly string[] = ['emailAutolink', 'protocolAutolink', 'wwwAutolink'];

/** An open `[` or `![`, and the index in its context's events at which it was found. */
interface OpenLabel {
  index: number;
  token: Token;
}

/** The `[` last found to be open in each run of text being parsed. */
const openLabels = new WeakMap<TokenizeContext, OpenLabel>();

/** Whether the parser is after a `[` that hasn't been closed. */
function isInOpenLabel(context: TokenizeContext): boolean {
  const { events } = context;

  // Closing a `[` marks its token as balanced or, if that makes a link,
  // replaces its events.
  const known = openLabels.get(context);
  if (known && events[known.index]?.[1] === known.token && !known.token._balanced) return true;

  for (let index = events.length - 1; index >= 0; index--) {
    const token = events[index][1];
    if ((token.type === 'labelLink' || token.type === 'labelImage') && !token._balanced) {
      openLabels.set(context, { index, token });
      return true;
    }
    // The GFM extension's own mark for "no `[` is open before this".
    if (token._gfmAutolinkLiteralWalkedInto) return false;
  }
  return false;
}

/** An autolink construct that gives up without a walk if it is within a known `[`. */
function quickened(construct: Construct): Construct {
  if (!AUTOLINK_CONSTRUCTS.includes(construct.name ?? '')) return construct;
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      // The construct checks the character before it ahead of walking back, so
      // this must too, or the walk would happen at characters it skips.
      const couldStart = construct.previous?.call(this, this.previous) ?? true;
      return couldStart && isInOpenLabel(this) ? nok : construct.tokenize.call(this, effects, ok, nok);
    },
  };
}

/** Use after `remarkGfm`, whose extension it alters. */
export function remarkQuickAutolinks(this: Processor): void {
  const data = this.data();
  data.micromarkExtensions = data.micromarkExtensions?.map((extension): Extension => {
    const text = Object.entries(extension.text ?? {}).map(([code, constructs]) => [
      code,
      [constructs ?? []].flat().map(quickened),
    ]);
    return { ...extension, text: Object.fromEntries(text) };
  });
}
