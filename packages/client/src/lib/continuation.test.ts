import { describe, expect, it } from 'vitest';
import { MS_PER_MINUTE, type AgendaEntry, type MeetingState } from '@tcq/shared';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import {
  continuationDue,
  continuationPlaces,
  defaultContinuationPlace,
  nextStep,
  sessionTotalsOnceEnded,
  suggestedEstimate,
} from './continuation.js';

const START = Date.parse('2026-01-01T10:00:00.000Z');

/**
 * A meeting on the item called "now". The agenda is given by name: a session's
 * starts with "#", and each entry's ID is its name.
 */
function meetingOn(names: string, overrides?: Partial<MeetingState>): MeetingState {
  return makeMeeting({
    agenda: names
      .split(' ')
      .map((name): AgendaEntry =>
        name.startsWith('#')
          ? { kind: 'session', id: name, name, capacity: 60 }
          : { kind: 'item', id: name, name, presenterIds: [], ...(name === 'now' ? { durationMs: 1_800_000 } : {}) },
      ),
    current: { ...RUNNING_CURRENT, agendaItemId: 'now', agendaItemStartTime: new Date(START).toISOString() },
    ...overrides,
  });
}

/** The time when the item called "now", which is expected to take 30 minutes, has been going for `minutes`. */
const after = (minutes: number) => START + minutes * MS_PER_MINUTE;

describe('continuationDue', () => {
  const queue = {
    entries: { q1: { id: 'q1', type: 'topic', topic: 'A point', userId: 'github:alice' } },
    orderedIds: ['q1'],
    closed: false,
  } satisfies MeetingState['queue'];

  it('is so once an item has at most 1 minute of its estimate left, and while it is over', () => {
    const meeting = meetingOn('now next');
    expect(continuationDue(meeting, after(28.9))).toBe(false);
    expect(continuationDue(meeting, after(29))).toBe(true);
    expect(continuationDue(meeting, after(45))).toBe(true);
  });

  it('is so at any time while something is queued, but not just because an item has no estimate', () => {
    expect(continuationDue(meetingOn('now next', { queue }), after(0))).toBe(true);
    const unestimated = meetingOn('now next');
    unestimated.agenda[0] = { kind: 'item', id: 'now', name: 'now', presenterIds: [] };
    expect(continuationDue(unestimated, after(600))).toBe(false);
  });

  it('is not so while no item is current', () => {
    expect(continuationDue(meetingOn('now next', { current: { topicSpeakers: [] }, queue }), after(45))).toBe(false);
  });
});

describe('continuationPlaces', () => {
  /** Each place offered, as the session whose end it is, if any, and the entry there, with the default marked. */
  const places = (names: string) => {
    const meeting = meetingOn(names);
    const all = continuationPlaces(meeting);
    const chosen = defaultContinuationPlace(meeting, all);
    return all.map((place) => `${place.session?.id ?? '-'} after ${place.afterId}${place === chosen ? ' *' : ''}`);
  };

  it.each([
    [
      'the end of each session from the current one, with the next as the default',
      '#1 a #2 now b #3 c #4',
      ['#2 after b', '#3 after c *', '#4 after #4'],
    ],
    ['the current session when there is no later one', '#1 now a', ['#1 after a *']],
    ['only later sessions from the last item of one, as it would start at once', '#1 a now #2 b', ['#2 after b *']],
    ['an empty session straight after the item, as the meeting pauses first', '#1 now #2', ['#2 after #2 *']],
    ['the sessions below an item that is above them all', 'now a #1 b', ['#1 after b *']],
    // The meeting doesn't pause on its way into the first session.
    ['no empty session that an item above them all runs straight into', 'now #1 #2 a', ['#2 after a *']],
    ['the end of an agenda without sessions', 'a now b c', ['- after c *']],
    ['nothing on the last item', '#1 a now', []],
    ['nothing on the last item of an agenda without sessions', 'a now', []],
  ])('are %s', (_description, names, expected) => {
    expect(places(names)).toEqual(expected);
  });
});

describe('nextStep', () => {
  const step = (names: string, afterId?: string) => {
    const { starting, pauses } = nextStep(meetingOn(names), afterId);
    return [starting?.name, pauses];
  };

  it('is what the agenda says without a continuation, or with one further on', () => {
    expect(step('#1 now a')).toEqual(['a', false]);
    expect(step('#1 now a', 'a')).toEqual(['a', false]);
    expect(step('#1 now #2 a', 'a')).toEqual(['a', true]);
  });

  it('leaves something to come when the last item goes on in an empty session', () => {
    expect(step('#1 now #2')).toEqual([undefined, false]);
    expect(step('#1 now #2', '#2')).toEqual(['Continuation: now', true]);
  });
});

describe('suggestedEstimate', () => {
  it('is the time left, but at least 15 minutes', () => {
    const meeting = meetingOn('now next');
    expect(suggestedEstimate(meeting, after(5))).toBe(25);
    expect(suggestedEstimate(meeting, after(20))).toBe(15);
    expect(suggestedEstimate(meeting, after(45))).toBe(15);
  });
});

describe('sessionTotalsOnceEnded', () => {
  it('counts the current item as ending now, whether that is early or late', () => {
    const meeting = meetingOn('#1 a now #2 b');
    for (const entry of meeting.agenda) {
      if (entry.kind === 'item' && entry.id !== 'now') entry.durationMs = 10 * MS_PER_MINUTE;
    }
    const minutes = (now: number) =>
      [...sessionTotalsOnceEnded(meeting, now)].map(([id, total]) => `${id} ${total / MS_PER_MINUTE}`);
    expect(minutes(after(5))).toEqual(['#1 15', '#2 10']);
    expect(minutes(after(45))).toEqual(['#1 55', '#2 10']);
  });
});
