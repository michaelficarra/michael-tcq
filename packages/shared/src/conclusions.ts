import type { LogEntry, UserKey } from './types.js';

/**
 * One version of a finished item's conclusion, as the log has it: the one
 * recorded as the item finished, or a later change to it.
 */
export interface ConclusionVersion {
  /** The `id` of the log entry that it comes from. */
  id: string;
  /** What it says, or undefined if there was no conclusion: it was left blank, or removed. */
  text: string | undefined;
  /** The chair or presenter who wrote or removed it. */
  authorId: UserKey;
  /** ISO timestamp when they did. */
  timestamp: string;
}

/**
 * Every version of each finished item's conclusion, oldest first, by the `id`
 * of the entry that ended the item. Each has at least the version recorded
 * then, even if that was none, and its last is the conclusion as it stands.
 */
export function conclusionVersions(log: readonly LogEntry[]): Map<string, ConclusionVersion[]> {
  const versions = new Map<string, ConclusionVersion[]>();
  for (const entry of log) {
    if (entry.type !== 'agenda-item-finished' && entry.type !== 'conclusion-edited') continue;
    const { id, conclusion, chairId, timestamp } = entry;
    const version = { id, text: conclusion || undefined, authorId: chairId, timestamp };
    if (entry.type === 'agenda-item-finished') versions.set(id, [version]);
    else versions.get(entry.finishedId)?.push(version);
  }
  return versions;
}
