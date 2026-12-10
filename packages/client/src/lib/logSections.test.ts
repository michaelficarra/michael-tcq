import { describe, it, expect } from 'vitest';
import type { CurrentContext, LogEntry, TopicSpeaker } from '@tcq/shared';
import { buildLogSections, groupSectionsByDay, sectionStartTime } from './logSections.js';

/** `Omit` applied to each member of a union, so the members stay distinct. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A log fixture without an `id`; `log` assigns sequential ids. */
type LogFixture = DistributiveOmit<LogEntry, 'id'>;

function log(...entries: LogFixture[]): LogEntry[] {
  return entries.map((entry, i) => ({ ...entry, id: `e${i}` }) as LogEntry);
}

/** An ISO timestamp `minutes` after 10:00 UTC on 1 January 2026. */
function at(minutes: number): string {
  return new Date(Date.UTC(2026, 0, 1, 10, minutes)).toISOString();
}

function started(minutes: number, itemName: string, itemId?: string): LogFixture {
  return {
    type: 'agenda-item-started',
    timestamp: at(minutes),
    chairId: 'github:alice',
    itemName,
    itemPresenterIds: [],
    ...(itemId ? { itemId } : {}),
  };
}

function finished(minutes: number, itemName: string, durationMinutes: number): LogFixture {
  return {
    type: 'agenda-item-finished',
    timestamp: at(minutes),
    chairId: 'github:alice',
    itemName,
    duration: durationMinutes * 60_000,
    participantIds: [],
  };
}

function speaker(minutes: number, topic: string, durationMinutes?: number): TopicSpeaker {
  return {
    userId: 'github:bob',
    type: 'topic',
    topic,
    startTime: at(minutes),
    ...(durationMinutes !== undefined ? { duration: durationMinutes * 60_000 } : {}),
  };
}

function topic(minutes: number, name: string): LogFixture {
  return {
    type: 'topic-discussed',
    timestamp: at(minutes),
    chairId: 'github:alice',
    topicName: name,
    speakers: [speaker(minutes, name, 1)],
    duration: 60_000,
  };
}

function poll(minutes: number, pollTopic: string): LogFixture {
  return {
    type: 'poll-ran',
    timestamp: at(minutes),
    startChairId: 'github:alice',
    endChairId: 'github:alice',
    topic: pollTopic,
    duration: 60_000,
    totalVoters: 0,
    results: [],
  };
}

const NOT_RUNNING: CurrentContext = { topicSpeakers: [] };

/** The names of a section's events, in order. */
function eventNames(section: ReturnType<typeof buildLogSections>['sections'][number]): string[] {
  return section.events.map((e) => (e.kind === 'topic' ? e.speakers[0].topic : (e.entry.topic ?? '')));
}

describe('buildLogSections', () => {
  it('opens a section per started item, closes it on finish, and keeps sections oldest first', () => {
    const { sections } = buildLogSections(
      log(
        started(0, 'One'),
        topic(1, 'First topic'),
        finished(10, 'One', 10),
        started(10, 'Two'),
        topic(11, 'Second topic'),
      ),
      NOT_RUNNING,
    );

    expect(sections.map((s) => [s.kind, s.started?.itemName, s.finished?.itemName])).toEqual([
      ['item', 'One', 'One'],
      ['item', 'Two', undefined],
    ]);
    expect(eventNames(sections[0])).toEqual(['First topic']);
    expect(eventNames(sections[1])).toEqual(['Second topic']);
  });

  it('returns the meeting-started entry apart from the sections', () => {
    const { sections, meetingStarted } = buildLogSections(
      log({ type: 'meeting-started', timestamp: at(0), chairId: 'github:alice' }, started(0, 'One')),
      NOT_RUNNING,
    );

    expect(meetingStarted?.timestamp).toBe(at(0));
    expect(sections).toHaveLength(1);
  });

  it('lists events in the order they started, not the order they were logged', () => {
    // A topic group is logged only when it is finalised, so a poll that ran
    // while the topic was being discussed is logged before it.
    const { sections } = buildLogSections(
      log(started(0, 'One'), poll(5, 'Mid-topic poll'), topic(3, 'Long topic'), topic(8, 'Later topic')),
      NOT_RUNNING,
    );

    expect(eventNames(sections[0])).toEqual(['Long topic', 'Mid-topic poll', 'Later topic']);
  });

  it('gives a finished entry with no open item a section of its own', () => {
    const { sections } = buildLogSections(log(finished(10, 'Orphan', 10)), NOT_RUNNING);

    expect(sections).toHaveLength(1);
    expect(sections[0].kind).toBe('item');
    expect(sections[0].started).toBeUndefined();
    expect(sections[0].finished?.itemName).toBe('Orphan');
    expect(sectionStartTime(sections[0])).toBe(at(0));
  });

  it('collects events from before the first item into a section of their own', () => {
    const { sections } = buildLogSections(log(poll(0, 'Early poll'), started(5, 'One')), NOT_RUNNING);

    expect(sections.map((s) => s.kind)).toEqual(['before', 'item']);
    expect(eventNames(sections[0])).toEqual(['Early poll']);
  });

  it('collects events between a finished item and the next into a section of their own', () => {
    const { sections } = buildLogSections(
      log(started(0, 'One'), finished(10, 'One', 10), poll(12, 'Between poll'), started(20, 'Two')),
      NOT_RUNNING,
    );

    expect(sections.map((s) => s.kind)).toEqual(['item', 'between', 'item']);
    expect(eventNames(sections[1])).toEqual(['Between poll']);
  });

  it('adds the ongoing topic group to the open item, in start order', () => {
    const ongoing = [speaker(6, 'Ongoing topic', 1), { ...speaker(7, 'A reply'), type: 'reply' as const }];
    const { sections } = buildLogSections(log(started(0, 'One'), topic(2, 'Done topic'), poll(8, 'Poll')), {
      agendaItemId: 'item-1',
      topicSpeakers: ongoing,
    });

    expect(eventNames(sections[0])).toEqual(['Done topic', 'Ongoing topic', 'Poll']);
    const group = sections[0].events[1];
    expect(group.kind === 'topic' && group.ongoing).toBe(true);
    expect(group.kind === 'topic' && group.speakers).toEqual(ongoing);
  });

  it('leaves out the ongoing topic group while the last item is finished', () => {
    // The state has moved on to the next item but the log hasn't caught up:
    // the new item's opening turn must not appear under the previous item.
    const { sections } = buildLogSections(log(started(0, 'One'), finished(10, 'One', 10)), {
      agendaItemId: 'item-2',
      topicSpeakers: [speaker(10, 'Introducing: Two')],
    });

    expect(eventNames(sections[0])).toEqual([]);
  });

  it('leaves out the ongoing topic group and the live mark while the log is behind the current item', () => {
    // The state has moved on to the next item, but the log has yet to
    // record the advance, so its last item is the previous one, still open.
    const { sections } = buildLogSections(log(started(0, 'One', 'item-1'), topic(2, 'Done topic')), {
      agendaItemId: 'item-2',
      topicSpeakers: [speaker(10, 'Introducing: Two')],
    });

    expect(eventNames(sections[0])).toEqual(['Done topic']);
    expect(sections[0].live).toBe(false);
  });

  it('marks only the open last item live, and only while the meeting is running', () => {
    const entries = log(started(0, 'One'), finished(10, 'One', 10), started(10, 'Two'));

    const running = buildLogSections(entries, { agendaItemId: 'item-2', topicSpeakers: [] }).sections;
    expect(running.map((s) => s.live)).toEqual([false, true]);

    const notRunning = buildLogSections(entries, NOT_RUNNING).sections;
    expect(notRunning.map((s) => s.live)).toEqual([false, false]);
  });
});

describe('sectionStartTime', () => {
  it("is the item's start, or else its first event's", () => {
    const { sections } = buildLogSections(log(poll(3, 'Early'), started(5, 'One')), NOT_RUNNING);
    expect(sections.map(sectionStartTime)).toEqual([at(3), at(5)]);
  });
});

describe('groupSectionsByDay', () => {
  it('groups consecutive sections by the local day they started on, keeping their order', () => {
    // Local-time constructors keep the day boundaries independent of the
    // zone the tests run in.
    const day1Morning = new Date(2026, 0, 1, 9, 0).toISOString();
    const day1Evening = new Date(2026, 0, 1, 23, 30).toISOString();
    const day2Morning = new Date(2026, 0, 2, 0, 30).toISOString();
    const entries = log(
      { ...started(0, 'One'), timestamp: day1Morning },
      { ...started(0, 'Two'), timestamp: day1Evening },
      { ...started(0, 'Three'), timestamp: day2Morning },
    );
    const newestFirst = buildLogSections(entries, NOT_RUNNING).sections.reverse();

    const days = groupSectionsByDay(newestFirst);

    expect(days.map((d) => d.sections.map((s) => s.started?.itemName))).toEqual([['Three'], ['Two', 'One']]);
    expect(days.map((d) => d.date)).toEqual([day2Morning, day1Evening]);
  });
});
