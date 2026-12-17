/**
 * A queue as plain text, one entry per line, which Copy queue writes and
 * Restore queue reads back, and in which the queue saved with an agenda item is
 * edited. Writing and reading live together so that what one writes, the other
 * can always read.
 */

import type { MeetingState, QueueEntryType, QueueRestorePayload, SavedQueueEntry } from '@tcq/shared';
import { isEomMarker, MAX_QUEUE_TOPIC_LENGTH, normaliseGithubUsername, queueEntryAsText } from '@tcq/shared';

/** What labels a field for a queue as text. */
export const QUEUE_TEXT_LABEL = 'Queue entries, 1 per line';

/** How to write one, for the hint below the field. */
export const QUEUE_TEXT_HINT = 'Write each as “Type: topic (author)”. An entry without an author is yours.';

/** An example of the format, for an empty field to show. */
export const QUEUE_TEXT_EXAMPLE =
  'New Topic: My discussion point\nClarifying Question: How does this work?\nReply: I agree with the previous speaker';

/** Map a display label back to a queue entry type. Case-insensitive. */
function parseEntryType(label: string): QueueEntryType | null {
  switch (label.toLowerCase()) {
    case 'new topic':
      return 'topic';
    case 'reply':
      return 'reply';
    case 'clarifying question':
      return 'question';
    default:
      return null;
  }
}

/** A queue saved with an agenda item as human-readable text, one line per entry (see `queueEntryAsText`). */
export function savedQueueAsText(entries: readonly SavedQueueEntry[], users: MeetingState['users']): string {
  return entries.map((entry) => queueEntryAsText(entry, users)).join('\n');
}

/** The same of the meeting's queue. */
export function queueAsText({ queue, users }: Pick<MeetingState, 'queue' | 'users'>): string {
  return savedQueueAsText(queue.orderedIds.map((id) => queue.entries[id]).filter(Boolean), users);
}

/** An entry of a queue, as its line of text says it. */
type TextEntry = QueueRestorePayload['entries'][number];

/**
 * The entry that a line of text is, or null if it isn't one: "Type: topic" or
 * "Type: topic (author)". Copy writes the author as either a bare GitHub handle
 * or a `provider:accountId` key (for anyone else): a key is passed through
 * verbatim, and only a bare handle is GitHub-normalised. An entry without an
 * author is by the chair who sends it. A final "(EOM)" or "(end of message)" is
 * the topic's EOM marker rather than an author, and stays in the topic for the
 * server to turn into the entry's flag.
 */
function parseLine(line: string): TextEntry | null {
  const colonIndex = line.indexOf(':');
  if (colonIndex === -1) return null;

  const type = parseEntryType(line.slice(0, colonIndex).trim());
  let topic = line.slice(colonIndex + 1).trim();
  let asUsername: string | undefined;
  // The author is in the last brackets, whichever others the topic leaves open.
  const parenMatch = topic.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch && !isEomMarker(`(${parenMatch[2]})`)) {
    topic = parenMatch[1].trim();
    const ref = parenMatch[2].trim();
    asUsername = ref.includes(':') ? ref : normaliseGithubUsername(ref);
  }
  if (!type || !topic) return null;
  return asUsername === undefined ? { type, topic } : { type, topic, asUsername };
}

/**
 * A line of the Log's snapshot of a queue, taken apart so that the page can
 * isolate what people wrote in it: its 2nd and 4th parts, the topic and the
 * author. A line that isn't an entry, or has no author, is a single part.
 */
export function queueLineParts(line: string): string[] {
  const match = line.match(/^([^:]+:\s*)(.*?)(\s*\()([^()]+)(\)\s*)$/);
  return match && !isEomMarker(`(${match[4]})`) ? match.slice(1) : [line];
}

/**
 * Parse pasted Restore queue text into entries. Any line that isn't one,
 * including the "…and N more" that ends a long remaining-queue snapshot in the
 * Log, is skipped.
 */
export function parseRestoreText(text: string): TextEntry[] {
  return text
    .split('\n')
    .map(parseLine)
    .filter((entry) => entry !== null);
}

/** A line of text that can't be saved as an entry, why, and where it is. */
export interface InvalidLine {
  /** Whether it is an entry, but with a topic longer than one can be, rather than not an entry at all. */
  tooLong: boolean;
  /** What it says, trimmed. */
  text: string;
  /** Counted from 1, empty lines included. */
  number: number;
  /** Where in the text it starts and ends, for the field to select it. */
  start: number;
  end: number;
}

/**
 * Parse the text of a saved queue into entries. Unlike a paste, this is text
 * that a chair has edited, so a line that isn't an entry is a mistake to be put
 * right rather than something else that was copied along with the queue. So is a
 * topic that is too long, which the server would refuse without saying which it
 * was. The first of either is returned as `invalid`. Empty lines, and those of
 * only whitespace, are ignored.
 */
export function parseSavedQueue(text: string): { entries: TextEntry[]; invalid?: InvalidLine } {
  const entries: TextEntry[] = [];
  let invalid: InvalidLine | undefined;
  let start = 0;
  for (const [i, line] of text.split('\n').entries()) {
    const entry = parseLine(line);
    const tooLong = entry !== null && entry.topic.length > MAX_QUEUE_TOPIC_LENGTH;
    if (entry && !tooLong) entries.push(entry);
    else if (line.trim() !== '')
      invalid ??= { tooLong, text: line.trim(), number: i + 1, start, end: start + line.length };
    start += line.length + 1;
  }
  return invalid ? { entries, invalid } : { entries };
}
