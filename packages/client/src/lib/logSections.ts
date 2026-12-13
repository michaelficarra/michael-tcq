/**
 * Arranges a meeting's log into the sections the Log tab shows as minutes,
 * one per agenda item, each listing what happened during the item in the
 * order it happened, and groups them by the agenda's sessions.
 *
 * The log can't be read in append order for this, because the server
 * appends a topic group only when it's finalised: when the next topic
 * starts, or the agenda advances. A poll that ran while a topic was being
 * discussed is therefore logged before that topic. Both kinds of entry carry
 * the time they started, so each section sorts its events by that.
 */

import type {
  AgendaEntry,
  AgendaItemFinishedLog,
  AgendaItemStartedLog,
  CurrentContext,
  LogEntry,
  MeetingStartedLog,
  NextSpeakerUndoneLog,
  PollRanLog,
  Session,
  TopicDiscussedLog,
  TopicSpeaker,
  UserKey,
} from '@tcq/shared';
import { QUEUE_ENTRY_DEFAULT_TOPICS, isSession } from '@tcq/shared';

/** A topic group, a poll, or an undone Next Speaker, as a section lists them. */
export type SectionEvent =
  | {
      kind: 'topic';
      /** The log entry's id, or `ongoing` for the current group. */
      key: string;
      /** ISO timestamp when the group's first speaker started. */
      startTime: string;
      speakers: TopicSpeaker[];
      /**
       * Whether this is the current topic group, which the server has yet to
       * log: its last speaker may still have the floor.
       */
      ongoing: boolean;
      /**
       * Whether that last speaker was called before saving a topic, and so may
       * still be writing one (see `CurrentSpeaker.pending`).
       */
      composing: boolean;
      /** Whether they are disconnected while they do (see `CurrentSpeaker.disconnected`). */
      disconnected: boolean;
    }
  | {
      kind: 'poll';
      key: string;
      /** ISO timestamp when the poll started. */
      startTime: string;
      entry: PollRanLog;
    }
  | {
      kind: 'undo';
      key: string;
      /** ISO timestamp when the chair undid it. */
      startTime: string;
      entry: NextSpeakerUndoneLog;
    };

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
 * A stretch of the meeting the Log tab heads separately:
 * - `item`: an agenda item, from when it started to when the agenda was
 *   advanced past it. The server logs both ends of every item, but a
 *   `finished` entry with no `started` one before it still gets a section.
 * - `before`: anything logged before any agenda item started.
 * - `between`: anything logged after one item finished but before
 *   the next started, as when a chair runs a poll once the meeting has
 *   concluded.
 */
export interface LogSection {
  kind: 'item' | 'before' | 'between';
  /** A stable React key: the id of the section's first log entry. */
  key: string;
  started?: AgendaItemStartedLog;
  finished?: AgendaItemFinishedLog;
  /** Every version of the item's conclusion, oldest first. Empty until it finishes. */
  conclusions: readonly ConclusionVersion[];
  /** In the order they started. */
  events: SectionEvent[];
  /** Whether this is the current agenda item, still running. */
  live: boolean;
}

/** The meeting's log as sections, and when the meeting started. */
export interface LogSections {
  /** Oldest first. */
  sections: LogSection[];
  meetingStarted?: MeetingStartedLog;
}

function topicEvent(entry: TopicDiscussedLog): SectionEvent {
  return {
    kind: 'topic',
    key: entry.id,
    startTime: entry.timestamp,
    speakers: entry.speakers,
    ongoing: false,
    composing: false,
    disconnected: false,
  };
}

function pollEvent(entry: PollRanLog): SectionEvent {
  return { kind: 'poll', key: entry.id, startTime: entry.timestamp, entry };
}

function undoEvent(entry: NextSpeakerUndoneLog): SectionEvent {
  return { kind: 'undo', key: entry.id, startTime: entry.timestamp, entry };
}

/**
 * Order a section's events by when they started. Those that started together
 * stay in the order they were logged: an undo, then the turn that carries on.
 */
function sortEvents(events: SectionEvent[]): SectionEvent[] {
  return events.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}

/**
 * Every version of each finished item's conclusion, oldest first, by the `id`
 * of the entry that ended the item. Each has at least the version recorded
 * then, even if that was none.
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

/** What has become of a conclusion since its item finished (see `conclusionHistory`). */
export type ConclusionChange = 'added' | 'corrected' | 'removed';

/** What to say of each change to a conclusion, ahead of the name of whoever made it. */
export const CONCLUSION_CHANGE_LABELS: Record<ConclusionChange, string> = {
  added: 'Added by',
  corrected: 'Corrected by',
  removed: 'Conclusion removed by',
};

/**
 * Sum up the versions of a conclusion, of which there must be at least 1:
 * - `latest`: the conclusion as it stands;
 * - `earlier`: what it used to say, oldest first, without the times when
 *   there was none;
 * - `change`: what its changes amount to, or undefined if there were none.
 */
export function conclusionHistory(versions: readonly ConclusionVersion[]): {
  latest: ConclusionVersion;
  earlier: ConclusionVersion[];
  change: ConclusionChange | undefined;
} {
  const latest = versions.at(-1)!;
  const earlier = versions.slice(0, -1).filter((version) => version.text !== undefined);
  let change: ConclusionChange | undefined;
  if (versions.length > 1) {
    if (latest.text === undefined) change = 'removed';
    else change = earlier.length > 0 ? 'corrected' : 'added';
  }
  return { latest, earlier, change };
}

/**
 * Split `log`, in the order the server appended it, into sections. None is
 * live: what is still running comes from the meeting (see
 * `withCurrentItem`), which changes far more often than the log.
 */
export function buildLogSections(log: readonly LogEntry[]): LogSections {
  const sections: LogSection[] = [];
  const conclusions = conclusionVersions(log);
  let meetingStarted: MeetingStartedLog | undefined;
  // The section that other entries join: always the last section, when
  // it's an item still running or a gap between items.
  let open: LogSection | undefined;

  /** Add an event to the open section, opening one for a gap between items if there is none. */
  function happened(entry: LogEntry, event: SectionEvent) {
    if (!open) {
      open = {
        kind: sections.length === 0 ? 'before' : 'between',
        key: entry.id,
        conclusions: [],
        events: [],
        live: false,
      };
      sections.push(open);
    }
    open.events.push(event);
  }

  for (const entry of log) {
    switch (entry.type) {
      case 'meeting-started':
        meetingStarted = entry;
        break;

      case 'agenda-item-started':
        open = { kind: 'item', key: entry.id, started: entry, conclusions: [], events: [], live: false };
        sections.push(open);
        break;

      case 'agenda-item-finished':
        if (open?.kind !== 'item') {
          open = { kind: 'item', key: entry.id, conclusions: [], events: [], live: false };
          sections.push(open);
        }
        open.finished = entry;
        open.conclusions = conclusions.get(entry.id) ?? [];
        open = undefined;
        break;

      case 'conclusion-edited':
        // Already among the conclusions of the item that it is for, which may
        // have finished long before.
        break;

      case 'topic-discussed':
        happened(entry, topicEvent(entry));
        break;

      case 'poll-ran':
        happened(entry, pollEvent(entry));
        break;

      case 'next-speaker-undone':
        happened(entry, undoEvent(entry));
        break;
    }
  }

  for (const section of sections) sortEvents(section.events);

  return { sections, meetingStarted };
}

/**
 * `sections`, with the last one marked live if it is the current agenda item,
 * and the current topic group (`current.topicSpeakers`) added to it. The
 * other sections are the same objects, so they needn't be rendered again.
 *
 * The server sends what a change adds to the log just before the meeting
 * state that the change leads to. In between, the current topic group may
 * already have been logged, and isn't added again. When the log has had to be
 * fetched instead, it can also be behind the state: its last item is then the
 * previous one, open or finished, and the current topic group (the new item's
 * opening turn) must not appear under it. An open item is recognised as the
 * current one by its id; entries logged before ids were recorded have none,
 * and are taken to be current.
 */
export function withCurrentItem(
  sections: readonly LogSection[],
  current: Pick<CurrentContext, 'agendaItemId' | 'topicSpeakers' | 'speaker'>,
): readonly LogSection[] {
  const last = sections.at(-1);
  if (!last?.started || last.finished || current.agendaItemId === undefined) return sections;
  const { itemId } = last.started;
  if (itemId !== undefined && itemId !== current.agendaItemId) return sections;

  const events = [...last.events];
  const speakers = current.topicSpeakers;
  const isLogged = events.some(({ kind, startTime }) => kind === 'topic' && startTime === speakers[0]?.startTime);
  if (speakers.length > 0 && !isLogged) {
    events.push({
      kind: 'topic',
      key: 'ongoing',
      startTime: speakers[0].startTime,
      speakers,
      ongoing: true,
      // The group's last turn is the current speaker's.
      composing: current.speaker?.pending === true,
      disconnected: current.speaker?.disconnected === true,
    });
  }
  return [...sections.slice(0, -1), { ...last, events: sortEvents(events), live: true }];
}

/**
 * Whether a turn's topic was never written, because its speaker was called
 * first. It is then still the default one, which only restates the type.
 */
export function isUnwritten({ type, topic }: Pick<TopicSpeaker, 'type' | 'topic'>): boolean {
  return topic === QUEUE_ENTRY_DEFAULT_TOPICS[type];
}

/** ISO timestamp when a section's stretch of the meeting started. */
export function sectionStartTime(section: LogSection): string {
  if (section.started) return section.started.timestamp;
  if (section.finished) {
    return new Date(Date.parse(section.finished.timestamp) - section.finished.duration).toISOString();
  }
  // A section with neither is a gap, opened by its first event.
  return section.events[0].startTime;
}

/** A run of log sections from the same part of the agenda, which the Log tab heads together. */
export interface LogGroup {
  /** A stable React key: that of the group's oldest section, as a group grows with the meeting. */
  key: string;
  /**
   * The part of the agenda its items are in: a session, or whatever comes
   * above the first one. Undefined when there is nothing to tell apart,
   * because the agenda has no sessions, and when none of the log's items is
   * still on the agenda.
   */
  place: Session | 'before-sessions' | undefined;
  /** Newest first. */
  sections: LogSection[];
}

/**
 * Group `sections`, given oldest first, by the session each one's item is
 * in, newest first. The log doesn't record sessions, so this follows the
 * agenda as it is now, as the items' numbers do.
 *
 * A section whose item has left the agenda, or that isn't an item's, is in
 * no session, so it joins the sections before it in time; when there are
 * none, it joins those after it. The groups keep the order of the log, so a
 * session that the meeting left and came back to has more than one.
 */
export function groupSectionsBySession(sections: readonly LogSection[], agenda: readonly AgendaEntry[]): LogGroup[] {
  // Where each item is, if the agenda has sessions to tell apart.
  const places = new Map<string, Session | 'before-sessions'>();
  if (agenda.some(isSession)) {
    let place: Session | 'before-sessions' = 'before-sessions';
    for (const entry of agenda) {
      if (isSession(entry)) place = entry;
      else places.set(entry.id, place);
    }
  }

  const groups: LogGroup[] = [];
  for (const section of sections) {
    const itemId = section.started?.itemId;
    const place = itemId === undefined ? undefined : places.get(itemId);
    const group = groups.at(-1);
    if (group && (place === undefined || group.place === undefined || place === group.place)) {
      group.place ??= place;
      group.sections.push(section);
    } else {
      groups.push({ key: section.key, place, sections: [section] });
    }
  }
  for (const group of groups) group.sections.reverse();
  return groups.reverse();
}

/**
 * The ids of the agenda items that have a finished section in the log, which
 * the Agenda tab links to. A `finished` entry doesn't say which item it is
 * for, so each is paired with the `started` entry before it, as
 * `buildLogSections` does.
 */
export function finishedItemIds(log: readonly LogEntry[]): ReadonlySet<string> {
  const ids = new Set<string>();
  let openItemId: string | undefined;
  for (const entry of log) {
    if (entry.type === 'agenda-item-started') {
      openItemId = entry.itemId;
    } else if (entry.type === 'agenda-item-finished') {
      if (openItemId !== undefined) ids.add(openItemId);
      openItemId = undefined;
    }
  }
  return ids;
}

/**
 * The prefix of a log section's element ID, and so of its URL fragment,
 * which opens the Log tab at that section (see `tabOfFragment`).
 */
export const LOG_SECTION_ID_PREFIX = 'log/';

/** The element ID of the latest section for the agenda item with `itemId`. */
export function itemSectionId(itemId: string): string {
  return `${LOG_SECTION_ID_PREFIX}${itemId}`;
}

/**
 * Each section's element ID, by its key. An item's latest section is named
 * after the item, so that the Agenda tab can link to it knowing only that.
 * Every other section is named after its own key: gaps between items, items
 * the log doesn't identify, and the earlier sections of an item that was
 * discussed more than once.
 */
export function logSectionIds(sections: readonly LogSection[]): Map<string, string> {
  const ids = new Map<string, string>();
  const latest = new Map<string, LogSection>();
  for (const section of sections) {
    ids.set(section.key, `${LOG_SECTION_ID_PREFIX}${section.key}`);
    if (section.started?.itemId !== undefined) latest.set(section.started.itemId, section);
  }
  for (const [itemId, section] of latest) ids.set(section.key, itemSectionId(itemId));
  return ids;
}
