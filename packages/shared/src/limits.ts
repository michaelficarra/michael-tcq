/**
 * Size and count limits on user-supplied content, shared by the server
 * (which enforces them in the Zod schemas in `messages.ts` and in the
 * agenda import parsers) and the client (which applies them as `maxLength`
 * attributes and disabled controls, so a well-behaved user never sends
 * something the server would reject).
 *
 * Each limit is set well above the largest value seen in real use: input
 * sizes at about 5× and per-meeting counts at about 10×. They exist to
 * bound what a single user can make the server store, broadcast, or
 * persist, not to constrain ordinary meetings. Lengths are counted in
 * UTF-16 code units (`String.prototype.length`), which is what both Zod's
 * `.max()` and the HTML `maxLength` attribute measure.
 */

/** Agenda item names. Real TC39 agenda items reach about 470 characters. */
export const MAX_AGENDA_ITEM_NAME_LENGTH = 2_500;

/**
 * The meeting title shown in the nav. Real titles run to about 40
 * characters ("Ecma TC39 112th meeting, Tokyo (hybrid)").
 */
export const MAX_MEETING_TITLE_LENGTH = 200;

/** Session header names. */
export const MAX_SESSION_NAME_LENGTH = 300;

/** Queue entry topics, and the reasons for points of order, so that any saved topic can be either. */
export const MAX_QUEUE_TOPIC_LENGTH = 1_500;

/** Poll topics. */
export const MAX_POLL_TOPIC_LENGTH = 750;

/** Agenda item conclusions recorded when advancing past an item. */
export const MAX_CONCLUSION_LENGTH = 7_500;

/** The agenda prologue and epilogue, each. */
export const MAX_PROLOGUE_EPILOGUE_LENGTH = 10_000;

/**
 * How many levels deep the markdown in any field may nest. Each list adds 2
 * levels (the list and its item), and a paragraph and its text are 2 more, so
 * real content stays under about 12. Everything that walks a parsed document
 * recurses, so without a limit, a run of `>` exhausts the stack.
 */
export const MAX_MARKDOWN_DEPTH = 100;

/**
 * How many formatting characters and line breaks the markdown in any field
 * may have (see `FORMATTING_REGEX` in `markdown.ts`). Parsing takes time
 * proportional to the square of their number. The TC39 agendas peak at about
 * 500 in any 10,000 characters, and a prologue that is a table of links from
 * end to end has about 1,250.
 */
export const MAX_MARKDOWN_FORMATTING = 1_500;

/**
 * How many punctuation marks the markdown in any field may have without a
 * space between them (see `PUNCTUATION_REGEX` in `markdown.ts`). Finding where
 * a URL or email address ends takes time proportional to their number
 * multiplied by the length of the word. Even a URL that fills the prologue
 * with encoded data has only about 300.
 */
export const MAX_MARKDOWN_WORD_PUNCTUATION = 500;

/**
 * The longest markdown source worth parsing. It is above every field's own
 * limit, so only a sanitised field can exceed it: rewriting one fills in the
 * missing cells of its tables, pads each column to its widest cell, and
 * repeats the prefix of a quote or list on every line it contains.
 */
export const MAX_MARKDOWN_SOURCE_LENGTH = 50_000;

/** Poll option labels. */
export const MAX_POLL_OPTION_LABEL_LENGTH = 200;

/**
 * Poll option emoji. A single emoji can still run to over a dozen code
 * units (flag tag sequences, ZWJ families), so this is generous.
 */
export const MAX_POLL_OPTION_EMOJI_LENGTH = 64;

/**
 * Free-text user references: a typed presenter or chair handle, a chair's
 * on-behalf-of `asUsername`, and the username autocomplete query.
 */
export const MAX_USER_HANDLE_LENGTH = 200;

/** The name of an authentication provider, such as "github". */
export const MAX_PROVIDER_LENGTH = 64;

/** A provider's own ID for an account. OpenID Connect allows 255 characters. */
export const MAX_ACCOUNT_ID_LENGTH = 256;

/** An account as `provider:accountId`, as an admin may name a premium user. */
export const MAX_USER_REF_LENGTH = MAX_PROVIDER_LENGTH + 1 + MAX_ACCOUNT_ID_LENGTH;

/** The URL given to "Import from URL". */
export const MAX_IMPORT_URL_LENGTH = 500;

/**
 * An agenda JSON file for "Import from file", in UTF-8 bytes (what
 * `File.size` reports). Sized so the file still fits inside the server's
 * 100 KB JSON request body limit once embedded as a JSON string.
 */
export const MAX_AGENDA_FILE_BYTES = 64 * 1024;

/**
 * An agenda item's estimate and a session's capacity, in minutes: over 2
 * months, as an item left current between meetings records how long that was.
 * Without a limit, the arithmetic and formatting done on them can fail.
 */
export const MAX_AGENDA_MINUTES = 99_999;

/** Presenters on one agenda item. */
export const MAX_PRESENTERS_PER_ITEM = 15;

/** Options in one poll. */
export const MAX_POLL_OPTIONS = 50;

/** Chairs of one meeting. */
export const MAX_CHAIRS = 60;

/** Agenda entries (items and session headers together) in one meeting. */
export const MAX_AGENDA_ENTRIES = 600;

/** Entries in one meeting's queue. */
export const MAX_QUEUE_ENTRIES = 400;

/**
 * Entries a non-chair can have in one meeting's queue at once. Chairs are
 * exempt because they add entries on others' behalf (e.g. Restore queue).
 */
export const MAX_QUEUE_ENTRIES_PER_USER = 30;

/**
 * Points of order in one meeting at once. Nobody can have more than 1 up, so
 * this is how many people can have one. A real meeting has 1 or 2, or perhaps
 * 5 as the sound fails.
 */
export const MAX_POINTS_OF_ORDER = 50;

/**
 * +1s in one meeting: on EOM entries, across its queue and the speakers of its
 * current topic group, and on points of order (see `countSupporters`). A busy
 * plenary holds about 100 at once.
 */
export const MAX_SUPPORTERS = 1_000;

/**
 * IDs a client sends back to name something the server created, such as
 * a queue entry. The server's IDs are 36-character UUIDs.
 */
export const MAX_ID_LENGTH = 100;

/**
 * The message of an error in the app, and the path of the page it was on, each,
 * as the client reports them for the server's log.
 */
export const MAX_CLIENT_ERROR_MESSAGE_LENGTH = 1_000;

/**
 * Each of the stacks in such a report: the error's, and React's of the
 * components around it. The frames that matter come first.
 */
export const MAX_CLIENT_ERROR_STACK_LENGTH = 4_000;

/**
 * The same error as Sentry's SDK in the page describes it, in bytes as it is
 * sent: the error, those that led to it, and what happened on the page before.
 * With as much of the last as the page keeps, it comes to about 12 KB.
 */
export const MAX_CLIENT_ERROR_EVENT_BYTES = 100_000;

/** The largest Socket.IO message the server accepts, in bytes, as it arrives. */
export const MAX_SOCKET_MESSAGE_BYTES = 64 * 1024;

/**
 * The largest message a client may send, in bytes, so that the server accepts
 * it however it arrives. Where WebSockets are blocked, messages are sent over
 * HTTP as base64, which takes 4 bytes for every 3, after 1 that marks it.
 * Every payload the limits above allow fits within this, except a large
 * Restore queue, which the client checks before sending.
 */
export const MAX_SENT_MESSAGE_BYTES = Math.floor((MAX_SOCKET_MESSAGE_BYTES - 1) / 4) * 3;

/** How much text in a message counts as 1 event towards the server's rate limit, in characters. */
const TEXT_PER_EVENT = 500;

/** The most events that 1 message counts as: half the limit, so that it needn't be the only one for a while. */
const MAX_EVENT_COST = 20;

/**
 * How many events a message counts as towards the server's rate limit on them
 * (`RATE_LIMITS.socketEvents`), going by the text in its payload. Checking a
 * message takes the server longer the more text it has, so one with several
 * thousand characters counts as several.
 */
export function eventCost(payload: unknown): number {
  let length = 0;
  // Doesn't recurse, as how deeply a payload nests is up to whoever sent it.
  const rest = [payload];
  while (rest.length > 0) {
    const value = rest.pop();
    if (typeof value === 'string') length += value.length;
    else if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) rest.push(inner);
  }
  return Math.min(Math.max(1, Math.ceil(length / TEXT_PER_EVENT)), MAX_EVENT_COST);
}

/**
 * Length of `value` in UTF-8 bytes, computed without `TextEncoder` so this
 * module needs no DOM or Node typings.
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        // A surrogate pair encodes one astral code point in 4 bytes.
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      // Other BMP code points, and lone surrogates (encoded as U+FFFD).
      bytes += 3;
    }
  }
  return bytes;
}
