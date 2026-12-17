/**
 * Names, topics, and the other markdown of a meeting, each parsed once however
 * often it is shown. Parsing takes most of the time that drawing one does, and
 * the same text is drawn again each time its tab is opened, on several tabs,
 * and as plain text wherever markdown can't go, such as in a tooltip.
 */

import { parseForDisplay, type ParsedMarkdown } from '@tcq/shared';

/**
 * How much text to keep the parses of, in UTF-16 code units. That is far more
 * than a long meeting's agenda, queue, and log have between them, but a page
 * can be left open for days.
 */
export const MAX_KEPT_CHARACTERS = 200_000;

/** The parses kept, by their kind of field and their text, with the one asked for the longest ago first. */
const kept = new Map<string, ParsedMarkdown>();
let keptCharacters = 0;

/**
 * `source` as parsed for display, which nothing may change (see
 * `parseForDisplay`). The agenda's prologue and epilogue are `block` fields.
 */
export function parsedMarkdown(source: string, block = false): ParsedMarkdown {
  const key = `${block ? 'block' : 'inline'}:${source}`;
  const parsed = kept.get(key) ?? parseForDisplay(source, block);
  if (kept.delete(key)) keptCharacters -= source.length;
  kept.set(key, parsed);
  keptCharacters += source.length;

  for (const [oldest, { source: oldestSource }] of kept) {
    if (keptCharacters <= MAX_KEPT_CHARACTERS) break;
    kept.delete(oldest);
    keptCharacters -= oldestSource.length;
  }
  return parsed;
}
