import { describe, it, expect } from 'vitest';
import type { AgendaEntry, LogEntry, TopicSpeaker } from '@tcq/shared';
import { conclusionVersions } from '@tcq/shared';
import type { LogOrder } from './logSections.js';
import {
  buildLogSections,
  conclusionHistory,
  finishedItemIds,
  groupSectionsBySession,
  logSectionIds,
  sectionStartTime,
  withCurrentItem,
} from './logSections.js';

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

/** A chair's change to the conclusion of the item that the entry `finishedId` ended. */
function edited(minutes: number, finishedId: string, conclusion?: string): LogFixture {
  return {
    type: 'conclusion-edited',
    timestamp: at(minutes),
    chairId: 'github:bob',
    finishedId,
    ...(conclusion !== undefined ? { conclusion } : {}),
  };
}

function undone(minutes: number): LogFixture {
  return { type: 'next-speaker-undone', timestamp: at(minutes), chairId: 'github:alice' };
}

/** The names of a section's events, in order. */
function eventNames(section: ReturnType<typeof buildLogSections>['sections'][number]): string[] {
  return section.events.map((e) => {
    switch (e.kind) {
      case 'topic':
        return e.speakers[0].topic;
      case 'poll':
        return e.entry.topic ?? '';
      case 'undo':
        return 'undo';
    }
  });
}

describe('conclusions', () => {
  const concluded = (minutes: number, itemName: string, conclusion?: string): LogFixture => ({
    ...(finished(minutes, itemName, 10) as LogFixture & { type: 'agenda-item-finished' }),
    conclusion,
  });

  it('are kept in every version, with who wrote each, against the item they were edited for', () => {
    const entries = log(
      started(0, 'One'),
      concluded(10, 'One', 'June'), // e1
      started(10, 'Two'),
      edited(12, 'e1', 'July'),
      concluded(20, 'Two'), // e4
      edited(21, 'e4', 'Stage 3'),
      edited(22, 'e1', 'August'),
    );
    const versions = conclusionVersions(entries);
    expect([...versions.keys()]).toEqual(['e1', 'e4']);
    expect(versions.get('e1')).toEqual([
      { id: 'e1', text: 'June', authorId: 'github:alice', timestamp: at(10) },
      { id: 'e3', text: 'July', authorId: 'github:bob', timestamp: at(12) },
      { id: 'e6', text: 'August', authorId: 'github:bob', timestamp: at(22) },
    ]);
    expect(versions.get('e4')!.map(({ text }) => text)).toEqual([undefined, 'Stage 3']);

    // An edit changes its item's section, and neither adds nor ends one.
    const { sections } = buildLogSections(entries);
    expect(sections.map((section) => [section.started?.itemName, section.conclusions.at(-1)?.text])).toEqual([
      ['One', 'August'],
      ['Two', 'Stage 3'],
    ]);
    expect(sections.flatMap((section) => section.events)).toEqual([]);
  });

  it('are none for an item that is still running, and ignore an edit to an item that the log has lost', () => {
    const { sections } = buildLogSections(log(edited(0, 'gone', 'July'), started(0, 'One')));
    expect(sections.map((section) => section.conclusions)).toEqual([[]]);
  });

  it.each<[name: string, texts: (string | undefined)[], change: string | undefined, earlier: string[]]>([
    ['never recorded', [undefined], undefined, []],
    ['never changed', ['June'], undefined, []],
    ['corrected', ['June', 'July'], 'corrected', ['June']],
    ['corrected again', ['June', 'July', 'August'], 'corrected', ['June', 'July']],
    ['added', [undefined, 'June'], 'added', []],
    ['added, then corrected', [undefined, 'June', 'July'], 'corrected', ['June']],
    ['removed', ['June', undefined], 'removed', ['June']],
    ['removed, then put back', ['June', undefined, 'July'], 'corrected', ['June']],
    ['added, then removed', [undefined, 'June', undefined], 'removed', ['June']],
  ])('say what has become of one that was %s', (_name, texts, change, earlier) => {
    const versions = texts.map((text, i) => ({ id: `v${i}`, text, authorId: 'github:bob' as const, timestamp: at(i) }));
    const history = conclusionHistory(versions);
    expect(history.latest).toBe(versions.at(-1));
    expect(history.change).toBe(change);
    expect(history.earlier.map(({ text }) => text)).toEqual(earlier);
  });
});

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
    );

    expect(meetingStarted?.timestamp).toBe(at(0));
    expect(sections).toHaveLength(1);
  });

  it('lists events in the order they started, not the order they were logged', () => {
    // A topic group is logged only when it is finalised, so a poll that ran
    // while the topic was being discussed is logged before it.
    const { sections } = buildLogSections(
      log(started(0, 'One'), poll(5, 'Mid-topic poll'), topic(3, 'Long topic'), topic(8, 'Later topic')),
    );

    expect(eventNames(sections[0])).toEqual(['Long topic', 'Mid-topic poll', 'Later topic']);
  });

  it('puts an undo between the turn it cut short and the one that carries on, which starts at the same moment', () => {
    const { sections } = buildLogSections(
      log(
        started(0, 'One', 'item-1'),
        topic(1, 'First topic'),
        topic(5, 'Called by mistake'),
        undone(6),
        topic(6, 'First topic'),
        topic(9, 'Also by mistake'),
        undone(10),
      ),
    );
    const [section] = withCurrentItem(sections, {
      agendaItemId: 'item-1',
      topicSpeakers: [speaker(10, 'First topic')],
    });

    expect(eventNames(section)).toEqual([
      'First topic',
      'Called by mistake',
      'undo',
      'First topic',
      'Also by mistake',
      'undo',
      'First topic',
    ]);
  });

  it('gives a finished entry with no open item a section of its own', () => {
    const { sections } = buildLogSections(log(finished(10, 'Orphan', 10)));

    expect(sections).toHaveLength(1);
    expect(sections[0].kind).toBe('item');
    expect(sections[0].started).toBeUndefined();
    expect(sections[0].finished?.itemName).toBe('Orphan');
    expect(sectionStartTime(sections[0])).toBe(at(0));
  });

  it('collects events from before the first item into a section of their own', () => {
    const { sections } = buildLogSections(log(poll(0, 'Early poll'), started(5, 'One')));

    expect(sections.map((s) => s.kind)).toEqual(['before', 'item']);
    expect(eventNames(sections[0])).toEqual(['Early poll']);
  });

  it('collects events between a finished item and the next into a section of their own', () => {
    const { sections } = buildLogSections(
      log(started(0, 'One'), finished(10, 'One', 10), poll(12, 'Between poll'), started(20, 'Two')),
    );

    expect(sections.map((s) => s.kind)).toEqual(['item', 'between', 'item']);
    expect(eventNames(sections[1])).toEqual(['Between poll']);
  });
});

describe('withCurrentItem', () => {
  it('adds the ongoing topic group to the open item, in start order', () => {
    const ongoing = [speaker(6, 'Ongoing topic', 1), { ...speaker(7, 'A reply'), type: 'reply' as const }];
    const sections = withCurrentItem(
      buildLogSections(log(started(0, 'One'), topic(2, 'Done topic'), poll(8, 'Poll'))).sections,
      {
        agendaItemId: 'item-1',
        topicSpeakers: ongoing,
      },
    );

    expect(eventNames(sections[0])).toEqual(['Done topic', 'Ongoing topic', 'Poll']);
    const group = sections[0].events[1];
    expect(group.kind === 'topic' && group.ongoing).toBe(true);
    expect(group.kind === 'topic' && group.speakers).toEqual(ongoing);
  });

  it('gives the ongoing topic group the key that it has once it is logged', () => {
    // React otherwise draws it afresh, and a browser that was keeping the
    // reader's place by it loses that.
    const withOngoing = withCurrentItem(buildLogSections(log(started(0, 'One'))).sections, {
      agendaItemId: 'item-1',
      topicSpeakers: [speaker(6, 'A topic')],
    });
    const { sections: withLogged } = buildLogSections(log(started(0, 'One'), topic(6, 'A topic')));
    expect(withOngoing[0].events[0].key).toBe(withLogged[0].events[0].key);
  });

  it('leaves out the ongoing topic group while the last item is finished', () => {
    // The state has moved on to the next item but the log hasn't caught up:
    // the new item's opening turn must not appear under the previous item.
    const sections = withCurrentItem(buildLogSections(log(started(0, 'One'), finished(10, 'One', 10))).sections, {
      agendaItemId: 'item-2',
      topicSpeakers: [speaker(10, 'Introducing: Two')],
    });

    expect(eventNames(sections[0])).toEqual([]);
  });

  it('leaves out the ongoing topic group and the live mark while the log is behind the current item', () => {
    // The state has moved on to the next item, but the log has yet to
    // record the advance, so its last item is the previous one, still open.
    const sections = withCurrentItem(
      buildLogSections(log(started(0, 'One', 'item-1'), topic(2, 'Done topic'))).sections,
      {
        agendaItemId: 'item-2',
        topicSpeakers: [speaker(10, 'Introducing: Two')],
      },
    );

    expect(eventNames(sections[0])).toEqual(['Done topic']);
    expect(sections[0].live).toBe(false);
  });

  it('shows a topic once when it has been logged but the state has yet to move on from it', () => {
    const { sections } = buildLogSections(log(started(0, 'One', 'item-1'), topic(2, 'Just ended')));
    const withOngoing = (minutes: number, name: string) =>
      eventNames(withCurrentItem(sections, { agendaItemId: 'item-1', topicSpeakers: [speaker(minutes, name)] })[0]);

    expect(withOngoing(2, 'Just ended')).toEqual(['Just ended']);
    expect(withOngoing(5, 'Next topic')).toEqual(['Just ended', 'Next topic']);
  });

  it('marks only the open last item live, and only while the meeting is running', () => {
    const entries = log(started(0, 'One'), finished(10, 'One', 10), started(10, 'Two'));

    const { sections } = buildLogSections(entries);

    const running = withCurrentItem(sections, { agendaItemId: 'item-2', topicSpeakers: [] });
    expect(running.map((s) => s.live)).toEqual([false, true]);

    const notRunning = withCurrentItem(sections, { topicSpeakers: [] });
    expect(notRunning.map((s) => s.live)).toEqual([false, false]);
  });
});

describe('sectionStartTime', () => {
  it("is the item's start, or else its first event's", () => {
    const { sections } = buildLogSections(log(poll(3, 'Early'), started(5, 'One')));
    expect(sections.map(sectionStartTime)).toEqual([at(3), at(5)]);
  });
});

describe('groupSectionsBySession', () => {
  function item(id: string): AgendaEntry {
    return { kind: 'item', id, name: `Item ${id}`, presenterIds: [] };
  }

  function session(id: string): AgendaEntry {
    return { kind: 'session', id, name: `Session ${id}`, capacity: 60 };
  }

  /** Each group's place, and the names of its sections' items, or of their kind for a gap between items. */
  function grouped(entries: LogEntry[], agenda: AgendaEntry[], order: LogOrder = 'newest-first') {
    const { sections } = buildLogSections(entries);
    return groupSectionsBySession(sections, agenda, order).map((group) => [
      typeof group.place === 'object' ? group.place.name : group.place,
      group.sections.map((section) => section.started?.itemName ?? section.kind),
    ]);
  }

  it("groups sections by their item's session, in either order", () => {
    const entries = log(started(0, 'One', '1'), started(5, 'Two', '2'), started(10, 'Three', '3'));
    const agenda = [session('am'), item('1'), item('2'), session('pm'), item('3')];
    expect(grouped(entries, agenda)).toEqual([
      ['Session pm', ['Three']],
      ['Session am', ['Two', 'One']],
    ]);
    expect(grouped(entries, agenda, 'oldest-first')).toEqual([
      ['Session am', ['One', 'Two']],
      ['Session pm', ['Three']],
    ]);
  });

  it('keeps every section in 1 group, with no place, when the agenda has no sessions', () => {
    const entries = log(started(0, 'One', '1'), started(5, 'Two', '2'));
    expect(grouped(entries, [item('1'), item('2')])).toEqual([[undefined, ['Two', 'One']]]);
  });

  it('sets apart the items above the first session', () => {
    const entries = log(started(0, 'One', '1'), started(5, 'Two', '2'));
    expect(grouped(entries, [item('1'), session('am'), item('2')])).toEqual([
      ['Session am', ['Two']],
      ['before-sessions', ['One']],
    ]);
  });

  it('keeps deleted items, items without an id, and gaps with the section before them', () => {
    const entries = log(
      started(0, 'One', '1'),
      finished(5, 'One', 5),
      poll(6, 'In the gap'),
      started(10, 'Deleted', 'deleted'),
      started(15, 'Without an id'),
      started(20, 'Two', '2'),
    );
    expect(grouped(entries, [session('am'), item('1'), session('pm'), item('2')])).toEqual([
      ['Session pm', ['Two']],
      ['Session am', ['Without an id', 'Deleted', 'between', 'One']],
    ]);
    expect(grouped(entries, [session('am'), item('1'), session('pm'), item('2')], 'oldest-first')).toEqual([
      ['Session am', ['One', 'between', 'Deleted', 'Without an id']],
      ['Session pm', ['Two']],
    ]);
  });

  it('keeps sections from before the first item still on the agenda with that item', () => {
    const entries = log(poll(0, 'Early'), started(5, 'Deleted', 'deleted'), started(10, 'One', '1'));
    expect(grouped(entries, [session('am'), item('1')])).toEqual([['Session am', ['One', 'Deleted', 'before']]]);
  });

  it('gives no place to a log with no item still on the agenda', () => {
    expect(grouped(log(started(0, 'Deleted', 'deleted')), [session('am'), item('1')])).toEqual([
      [undefined, ['Deleted']],
    ]);
  });

  it('lists a session again when an item from another came up part-way through it', () => {
    const entries = log(started(0, 'One', '1'), started(5, 'Three', '3'), started(10, 'Two', '2'));
    expect(grouped(entries, [session('am'), item('1'), item('2'), session('pm'), item('3')])).toEqual([
      ['Session am', ['Two']],
      ['Session pm', ['Three']],
      ['Session am', ['One']],
    ]);
  });

  it('keys each group by its oldest section, so that a group keeps its key as it grows, and in either order', () => {
    const agenda = [session('am'), item('1'), item('2')];
    const keysOf = (entries: LogEntry[], order: LogOrder) =>
      groupSectionsBySession(buildLogSections(entries).sections, agenda, order).map((group) => group.key);
    expect(keysOf(log(started(0, 'One', '1')), 'newest-first')).toEqual(['e0']);
    expect(keysOf(log(started(0, 'One', '1'), started(5, 'Two', '2')), 'newest-first')).toEqual(['e0']);
    expect(keysOf(log(started(0, 'One', '1'), started(5, 'Two', '2')), 'oldest-first')).toEqual(['e0']);
  });
});

describe('finishedItemIds', () => {
  it('holds each item that has both started and finished', () => {
    const entries = log(started(0, 'One', '1'), topic(1, 'Topic'), finished(5, 'One', 5), started(5, 'Two', '2'));
    expect(finishedItemIds(entries)).toEqual(new Set(['1']));
  });

  it('keeps an item that has started again since it finished', () => {
    const entries = log(started(0, 'One', '1'), finished(5, 'One', 5), started(5, 'One', '1'));
    expect(finishedItemIds(entries)).toEqual(new Set(['1']));
  });

  it('leaves out items that the log does not identify', () => {
    const entries = log(finished(5, 'Zero', 5), started(5, 'One'), finished(10, 'One', 5));
    expect(finishedItemIds(entries)).toEqual(new Set());
  });
});

describe('logSectionIds', () => {
  it("names an item's latest section after the item, and every other section after its first entry", () => {
    const entries = log(
      poll(0, 'Early'),
      started(1, 'One', '1'),
      finished(5, 'One', 4),
      started(5, 'Two', '2'),
      finished(10, 'Two', 5),
      started(10, 'One', '1'),
      finished(15, 'One', 5),
      started(15, 'Without an id'),
    );
    const { sections } = buildLogSections(entries);
    const ids = logSectionIds(sections);
    expect(sections.map((section) => ids.get(section.key))).toEqual(['log/e0', 'log/e1', 'log/2', 'log/1', 'log/e7']);
  });
});
