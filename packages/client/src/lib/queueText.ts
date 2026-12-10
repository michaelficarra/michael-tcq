/**
 * The queue as plain text, one entry per line, which the chair dock's Copy
 * Queue writes and the Queue tab's Restore Queue reads back. The two live
 * together so that what Copy writes, Restore can always read.
 */

import type { MeetingState, QueueEntryType, QueueRestorePayload } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS, isEomMarker, normaliseGithubUsername, withEomMarker } from '@tcq/shared';

/** Map a queue entry type to its display label. */
function entryTypeLabel(type: string): string {
  return QUEUE_ENTRY_LABELS[type as QueueEntryType] ?? type;
}

/** Map a display label back to a queue entry type. Case-insensitive. */
function parseEntryType(label: string): QueueEntryType | null {
  switch (label.toLowerCase()) {
    case 'new topic':
      return 'topic';
    case 'reply':
      return 'reply';
    case 'clarifying question':
      return 'question';
    case 'point of order':
      return 'point-of-order';
    default:
      return null;
  }
}

/**
 * The queue as human-readable text — one line per entry,
 * "Type: topic (username)", with an EOM entry's topic ending in "(EOM)"
 * so Restore Queue keeps it EOM.
 */
export function queueAsText(meeting: Pick<MeetingState, 'queue' | 'users'>): string {
  return meeting.queue.orderedIds
    .map((id) => meeting.queue.entries[id])
    .filter(Boolean)
    .map(
      (e) =>
        `${entryTypeLabel(e.type)}: ${withEomMarker(e.topic, e.eom)} (${meeting.users[e.userId]?.handle ?? e.userId})`,
    )
    .join('\n');
}

/**
 * Parse pasted Restore Queue text into entries. Each line is "Type: topic"
 * or "Type: topic (author)"; any other line (including the "…and N more"
 * that ends a long remaining-queue snapshot in the Log) is skipped. Copy
 * writes the author as either a bare GitHub handle or a `provider:accountId`
 * key (for handle-less users): a key is passed through verbatim, and only a
 * bare handle is GitHub-normalised. An entry without an author is the
 * restoring chair's own. A final "(EOM)" or "(end of message)" is the
 * topic's EOM marker rather than an author, and stays in the topic for the
 * server to turn into the entry's flag.
 */
export function parseRestoreText(text: string): QueueRestorePayload['entries'] {
  const entries: QueueRestorePayload['entries'] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const type = parseEntryType(trimmed.slice(0, colonIndex).trim());
    let topic = trimmed.slice(colonIndex + 1).trim();
    let asUsername: string | undefined;
    const parenMatch = topic.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    if (parenMatch && !isEomMarker(`(${parenMatch[2]})`)) {
      topic = parenMatch[1].trim();
      const ref = parenMatch[2].trim();
      asUsername = ref.includes(':') ? ref : normaliseGithubUsername(ref);
    }
    if (!type || !topic) continue;
    entries.push(asUsername === undefined ? { type, topic } : { type, topic, asUsername });
  }
  return entries;
}
