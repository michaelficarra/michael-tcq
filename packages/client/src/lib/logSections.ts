/**
 * Arranges a meeting's log into the sections the Log tab shows as minutes,
 * one per agenda item, each listing what happened during the item in the
 * order it happened.
 *
 * The log can't be read in append order for this, because the server
 * appends a topic group only when it's finalised: when the next topic
 * starts, or the agenda advances. A poll that ran while a topic was being
 * discussed is therefore logged before that topic. Both kinds of entry carry
 * the time they started, so each section sorts its events by that.
 */

import type {
  AgendaItemFinishedLog,
  AgendaItemStartedLog,
  CurrentContext,
  LogEntry,
  MeetingStartedLog,
  PollRanLog,
  TopicDiscussedLog,
  TopicSpeaker,
} from '@tcq/shared';

/** A topic group or a poll, as a section lists them. */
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
    }
  | {
      kind: 'poll';
      key: string;
      /** ISO timestamp when the poll started. */
      startTime: string;
      entry: PollRanLog;
    };

/**
 * A stretch of the meeting the Log tab heads separately:
 * - `item`: an agenda item, from when it started to when the agenda was
 *   advanced past it. The server logs both ends of every item, but a
 *   `finished` entry with no `started` one before it still gets a section.
 * - `before`: topics and polls logged before any agenda item started.
 * - `between`: topics and polls logged after one item finished but before
 *   the next started, as when a chair runs a poll once the meeting has
 *   concluded.
 */
export interface LogSection {
  kind: 'item' | 'before' | 'between';
  /** A stable React key: the id of the section's first log entry. */
  key: string;
  started?: AgendaItemStartedLog;
  finished?: AgendaItemFinishedLog;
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
  return { kind: 'topic', key: entry.id, startTime: entry.timestamp, speakers: entry.speakers, ongoing: false };
}

function pollEvent(entry: PollRanLog): SectionEvent {
  return { kind: 'poll', key: entry.id, startTime: entry.timestamp, entry };
}

/**
 * Split `log`, in the order the server appended it, into sections. The
 * current topic group (`current.topicSpeakers`) joins the last section when
 * that section is the current agenda item.
 *
 * The meeting state arrives before the log entries that record the same
 * change, since the log is fetched separately once the server says it has
 * grown. Until the log catches up with an agenda advance, its last item is
 * the previous one, open or finished, and the current topic group (the new
 * item's opening turn) must not appear under it. An open item is recognised
 * as the current one by its id; entries logged before ids were recorded
 * have none, and are taken to be current.
 */
export function buildLogSections(
  log: readonly LogEntry[],
  current: Pick<CurrentContext, 'agendaItemId' | 'topicSpeakers'>,
): LogSections {
  const sections: LogSection[] = [];
  let meetingStarted: MeetingStartedLog | undefined;
  // The section that topics and polls join: always the last section, when
  // it's an item still running or a gap between items.
  let open: LogSection | undefined;

  for (const entry of log) {
    switch (entry.type) {
      case 'meeting-started':
        meetingStarted = entry;
        break;

      case 'agenda-item-started':
        open = { kind: 'item', key: entry.id, started: entry, events: [], live: false };
        sections.push(open);
        break;

      case 'agenda-item-finished':
        if (open?.kind === 'item') {
          open.finished = entry;
        } else {
          sections.push({ kind: 'item', key: entry.id, finished: entry, events: [], live: false });
        }
        open = undefined;
        break;

      case 'topic-discussed':
      case 'poll-ran':
        if (!open) {
          open = { kind: sections.length === 0 ? 'before' : 'between', key: entry.id, events: [], live: false };
          sections.push(open);
        }
        open.events.push(entry.type === 'topic-discussed' ? topicEvent(entry) : pollEvent(entry));
        break;
    }
  }

  const isCurrent =
    open?.started !== undefined &&
    current.agendaItemId !== undefined &&
    (open.started.itemId === undefined || open.started.itemId === current.agendaItemId);
  if (open && isCurrent) {
    open.live = true;
    const speakers = current.topicSpeakers;
    if (speakers.length > 0) {
      open.events.push({ kind: 'topic', key: 'ongoing', startTime: speakers[0].startTime, speakers, ongoing: true });
    }
  }

  for (const section of sections) {
    section.events.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  }

  return { sections, meetingStarted };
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

/** A run of sections that started on the same local calendar day. */
export interface LogDay {
  /** The day as `year-month-day`, for a React key. */
  key: string;
  /** ISO timestamp of an instant on the day, to format its heading. */
  date: string;
  sections: LogSection[];
}

/**
 * Group `sections` into runs that started on the same day in the viewer's
 * time zone, keeping their order. Sections are given in time order (either
 * way), so each day forms a single run.
 */
export function groupSectionsByDay(sections: readonly LogSection[]): LogDay[] {
  const days: LogDay[] = [];
  for (const section of sections) {
    const start = sectionStartTime(section);
    const date = new Date(start);
    const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const day = days.at(-1);
    if (day?.key === key) {
      day.sections.push(section);
    } else {
      days.push({ key, date: start, sections: [section] });
    }
  }
  return days;
}
