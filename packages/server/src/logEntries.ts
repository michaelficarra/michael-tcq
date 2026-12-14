/**
 * Builds the log entries that record what a chair did: what each says,
 * worked out from the meeting as it was. `MeetingManager` makes the changes
 * and adds these to the log.
 */

import type {
  ActivePoll,
  AgendaItem,
  AgendaItemStartedLog,
  LogEntry,
  MeetingState,
  TopicSpeaker,
  UserKey,
} from '@tcq/shared';
import { queueEntryAsText } from '@tcq/shared';

/**
 * Omit that distributes over a union. The built-in `Omit` would keep only
 * the keys that every kind of log entry has, and so lose what sets them
 * apart.
 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A log entry that isn't in a log yet, which is what gives it an id. */
export type LogEntryInput = DistributiveOmit<LogEntry, 'id'>;

/** The most entries of the remaining queue that an `agenda-item-finished` entry lists. */
export const REMAINING_QUEUE_SNAPSHOT_LIMIT = 100;

/** The time in ms between 2 ISO timestamps. */
function msBetween(start: string, end: string): number {
  return Date.parse(end) - Date.parse(start);
}

/** End the last turn of the current topic group at `now`, unless it has ended already. */
export function endLastTurn(topicSpeakers: TopicSpeaker[], now: string): void {
  const last = topicSpeakers.at(-1);
  if (last && last.duration === undefined) last.duration = msBetween(last.startTime, now);
}

/** Records a topic group whose last turn has ended, or undefined if nobody has spoken in it. */
export function topicDiscussed(
  topicSpeakers: readonly TopicSpeaker[],
  chairId: UserKey,
  now: string,
): LogEntryInput | undefined {
  const first = topicSpeakers.at(0);
  if (!first) return undefined;
  return {
    type: 'topic-discussed',
    timestamp: first.startTime,
    chairId,
    topicName: first.topic,
    speakers: [...topicSpeakers],
    duration: msBetween(first.startTime, now),
  };
}

/** Records the start of `item`. */
export function agendaItemStarted(item: AgendaItem, chairId: UserKey, now: string): LogEntryInput {
  return {
    type: 'agenda-item-started',
    timestamp: now,
    chairId,
    itemId: item.id,
    itemName: item.name,
    itemPresenterIds: item.presenterIds,
  };
}

/**
 * Records the end of `item`, which started at `startTime`, with the
 * conclusion it now has and whatever is left in the queue. `log` must
 * already hold the item's topics, as they say who took part.
 */
export function agendaItemFinished(
  meeting: MeetingState,
  log: readonly LogEntry[],
  item: AgendaItem,
  startTime: string,
  chairId: UserKey,
  now: string,
): LogEntryInput {
  return {
    type: 'agenda-item-finished',
    timestamp: now,
    chairId,
    itemName: item.name,
    duration: msBetween(startTime, now),
    participantIds: speakersSince(log, startTime),
    remainingQueue: remainingQueueText(meeting),
    conclusion: item.conclusion,
  };
}

/** The conclusion of one finished agenda item, as `log` has it. */
export interface LoggedConclusion {
  /** The conclusion as it stands, or undefined if there is none. */
  text: string | undefined;
  /** The `id` of the entry that has that version of it. */
  latestId: string;
  /** The entry that began the item, or undefined if the log doesn't have it. */
  started: AgendaItemStartedLog | undefined;
  /**
   * The item's `AgendaItem.id`, if this is the last time that it finished, so
   * that this is the conclusion the agenda shows for it. Undefined if it has
   * finished again since, and for items logged before the log recorded ids.
   */
  itemId: string | undefined;
}

/**
 * Find the conclusion of the item that the `agenda-item-finished` entry
 * `finishedId` ended, or undefined if the log has no such entry. A `finished`
 * entry doesn't say which item it is for, so it is paired with the `started`
 * entry before it.
 */
export function findConclusion(log: readonly LogEntry[], finishedId: string): LoggedConclusion | undefined {
  let found: LoggedConclusion | undefined;
  let started: AgendaItemStartedLog | undefined;
  for (const entry of log) {
    if (entry.type === 'agenda-item-started') {
      started = entry;
    } else if (entry.type === 'agenda-item-finished') {
      if (entry.id === finishedId) {
        found = { text: entry.conclusion, latestId: entry.id, started, itemId: started?.itemId };
      } else if (found && found.itemId === started?.itemId) {
        found.itemId = undefined;
      }
      started = undefined;
    } else if (entry.type === 'conclusion-edited' && found && entry.finishedId === finishedId) {
      found.text = entry.conclusion;
      found.latestId = entry.id;
    }
  }
  return found;
}

/** Everyone who has spoken on a topic since `startTime`, once each, in the order they first spoke. */
function speakersSince(log: readonly LogEntry[], startTime: string): UserKey[] {
  const seen = new Set<UserKey>();
  for (const entry of log) {
    if (entry.type !== 'topic-discussed' || entry.timestamp < startTime) continue;
    for (const speaker of entry.speakers) seen.add(speaker.userId);
  }
  return [...seen];
}

/**
 * The queue as text, or undefined when it is empty. Each entry is one line,
 * the same as Copy Queue writes it (see `queueEntryAsText`), so Restore
 * Queue can read it back.
 *
 * At most `REMAINING_QUEUE_SNAPSHOT_LIMIT` entries are listed. A final
 * "…and N more" line counts the rest; having no type label, it is skipped
 * by Restore Queue.
 */
function remainingQueueText({ queue, users }: MeetingState): string | undefined {
  const ids = queue.orderedIds;
  if (ids.length === 0) return undefined;
  const lines = ids.slice(0, REMAINING_QUEUE_SNAPSHOT_LIMIT).map((id) => queueEntryAsText(queue.entries[id], users));
  if (ids.length > REMAINING_QUEUE_SNAPSHOT_LIMIT) {
    lines.push(`…and ${ids.length - REMAINING_QUEUE_SNAPSHOT_LIMIT} more`);
  }
  return lines.join('\n');
}

/** Records `poll`, which `endChairId` has stopped, with its results in order of popularity. */
export function pollRan(poll: ActivePoll, endChairId: UserKey, now: string): LogEntryInput {
  // One pass over the reactions, which can far outnumber the options.
  const voters = new Set<UserKey>();
  const counts = new Map<string, number>();
  for (const reaction of poll.reactions) {
    voters.add(reaction.userId);
    counts.set(reaction.optionId, (counts.get(reaction.optionId) ?? 0) + 1);
  }
  return {
    type: 'poll-ran',
    timestamp: poll.startTime,
    startChairId: poll.startChairId,
    endChairId,
    ...(poll.requesterId ? { requesterId: poll.requesterId } : {}),
    topic: poll.topic,
    duration: msBetween(poll.startTime, now),
    totalVoters: voters.size,
    results: poll.options
      .map(({ id, emoji, label }) => ({ emoji, label, count: counts.get(id) ?? 0 }))
      .sort((a, b) => b.count - a.count),
  };
}
