/**
 * EOM ("end of message") markers on queue topics.
 *
 * A participant who wants something on the record without speaking ends
 * their topic with a marker such as "(EOM)", and the chair reads the topic
 * out and moves on. People spell the marker many ways, so the server
 * recognises them all, strips them from the stored topic, and records an
 * `eom` flag on the entry instead (see `QueueEntry.eom`). Text exports put
 * the standard marker back with `withEomMarker`, so an entry stays EOM when
 * its text is pasted into Restore Queue.
 *
 * The recognised forms come from a survey of real TC39 meeting logs, plus
 * the spelled-out "end of message", which the logs don't use but which
 * means the same. The fixture corpus in
 * `packages/server/src/test/fixtures/eom/` holds one sample per form, plus
 * near-misses that must not count.
 */

/**
 * Builds a pattern matching a tag form of one of `words`: `<w>`, `</w>`,
 * `<w/>`, or `<w />`, in any case. The write-boundary sanitiser escapes
 * tags outside the inline-HTML allowlist, so a typed `<EOM>` is stored as
 * `\<EOM>`; each bracket therefore accepts an optional leading backslash.
 */
function tagForm(words: string): string {
  return String.raw`\\?<\s*\\?\/?\s*(?:${words})\s*\/?\s*>`;
}

/**
 * Builds a pattern matching one of `words` inside a pair of brackets: `(w)`,
 * `[w]` (stored as `\[w]`), or the CJK lenticular brackets `〖w〗` and `【w】`.
 */
function bracketForm(words: string): string {
  return [
    String.raw`\\?\(\s*(?:${words})\s*\)`,
    String.raw`\\?\[\s*(?:${words})\s*\\?\]`,
    String.raw`〖\s*(?:${words})\s*〗`,
    String.raw`【\s*(?:${words})\s*】`,
  ].join('|');
}

/**
 * The tagged and bracketed markers, which count at either end of a topic.
 * `end` counts only as a tag (`</end>`), and "end of message" (with spaces
 * or hyphens) only in brackets, because both are ordinary English when
 * written bare.
 */
const ENCLOSED_MARKERS = `${tagForm('eom|end')}|${bracketForm(String.raw`eom|end[\s-]+of[\s-]+message`)}`;

/**
 * One marker at the end of a topic, with any whitespace before it and an
 * optional `.` or `!` after it. As well as the enclosed forms, EOM counts
 * after `/` or `-` or bare; a bare EOM must be a whole word, so "geom" is
 * not a marker.
 */
const TRAILING_MARKER = new RegExp(String.raw`(?:${ENCLOSED_MARKERS}|\\?[\/-]\s*eom\b|\beom\b)\s*[.!]?\s*$`, 'iu');

/**
 * One marker at the start of a topic, with any whitespace after it. Only
 * the enclosed forms count here: nobody leads with a bare EOM, and a bare
 * leading word would collide with initials, as in "MF: …".
 */
const LEADING_MARKER = new RegExp(String.raw`^\s*(?:${ENCLOSED_MARKERS})\s*`, 'iu');

/** Exactly one marker, of any form, and nothing else. */
const WHOLE_MARKER = new RegExp(String.raw`^\s*(?:${ENCLOSED_MARKERS}|[\/-]?\s*\beom\b)\s*[.!]?\s*$`, 'iu');

/** The marker `withEomMarker` writes when turning an EOM entry back into text. */
const STANDARD_MARKER = '(EOM)';

/**
 * Splits the EOM markers off the ends of a queue topic. Markers are
 * stripped from both ends until none remain, so wrappers such as
 * `<eom>…</eom>` and `<end>…</end>` and runs such as `… </end> <EOM />`
 * all count. A marker in the middle of the text does not, so a conditional
 * like "…consider it as <EOM>]" is left alone. A topic that is nothing but
 * markers is returned unchanged and is not EOM, since there would be no
 * message left to read out.
 */
export function splitEomMarker(topic: string): { topic: string; eom: boolean } {
  let rest = topic;
  let found = false;
  for (;;) {
    const trailing = TRAILING_MARKER.exec(rest);
    if (trailing) {
      rest = rest.slice(0, trailing.index).trimEnd();
      found = true;
      continue;
    }
    const leading = LEADING_MARKER.exec(rest);
    if (leading) {
      rest = rest.slice(leading[0].length).trimStart();
      found = true;
      continue;
    }
    break;
  }
  rest = rest.trim();
  return found && rest !== '' ? { topic: rest, eom: true } : { topic, eom: false };
}

/**
 * Whether `text` is a single EOM marker and nothing more, such as "(EOM)"
 * or "(end of message)". Restore Queue uses this to tell a marker apart
 * from an author in the trailing parentheses of a pasted line.
 */
export function isEomMarker(text: string): boolean {
  return WHOLE_MARKER.test(text);
}

/**
 * The text form of a queue topic: the topic itself, followed by the
 * standard "(EOM)" marker if the entry is EOM. Used wherever an entry is
 * written out as text (Copy Queue, the remaining-queue log snapshot, the
 * Markdown log export) and to pre-fill the editor, so the flag survives a
 * round trip through `splitEomMarker`.
 */
export function withEomMarker(topic: string, eom: boolean | undefined): string {
  return eom ? `${topic} ${STANDARD_MARKER}` : topic;
}
