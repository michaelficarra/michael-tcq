import { describe, it, expect } from 'vitest';
import type { CurrentSpeaker, MeetingState, QueueEntry } from '@tcq/shared';
import { asUserKey } from '@tcq/shared';
import { nextSpeakerOutcome } from './nextSpeakerOutcome.js';

const entry: QueueEntry = { id: 'q1', type: 'topic', topic: 'A point', userId: asUserKey('github:bob') };

/** A queue holding `entries`, in order. */
function queueOf(...entries: QueueEntry[]): MeetingState['queue'] {
  return {
    entries: Object.fromEntries(entries.map((e) => [e.id, e])),
    orderedIds: entries.map((e) => e.id),
    closed: false,
  };
}

/** A turn of Alice's, begun by the agenda for a presenter or by calling their entry from the queue. */
function turn(source: CurrentSpeaker['source']): MeetingState['current'] {
  return {
    topicSpeakers: [],
    agendaItemId: 'item-1',
    speaker: {
      id: 'turn-1',
      userId: asUserKey('github:alice'),
      type: 'topic',
      topic: 'Introducing: Item',
      source,
      startTime: '2026-01-01T00:00:00.000Z',
    },
  };
}

describe('nextSpeakerOutcome', () => {
  it('calls the entry at the head of the queue, whoever has the floor', () => {
    for (const current of [{ topicSpeakers: [] }, turn('agenda'), turn('queue')]) {
      expect(nextSpeakerOutcome({ queue: queueOf(entry), current })).toEqual({ kind: 'call', entry });
    }
  });

  it('ends the turn of someone called from the queue once nobody is queued', () => {
    expect(nextSpeakerOutcome({ queue: queueOf(), current: turn('queue') })).toEqual({ kind: 'end-turn' });
  });

  it('has nothing to do while nobody is queued and the presenters have the floor', () => {
    expect(nextSpeakerOutcome({ queue: queueOf(), current: { topicSpeakers: [] } })).toEqual({ kind: 'none' });
    expect(nextSpeakerOutcome({ queue: queueOf(), current: turn('agenda') })).toEqual({ kind: 'none' });
  });
});
