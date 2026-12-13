import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { CurrentSpeaker, MeetingState, QueueEntry } from '@tcq/shared';
import { asUserKey } from '@tcq/shared';
import { useAbandonEntry } from './useAbandonEntry.js';
import { SocketContext } from '../contexts/SocketContext.js';
import { TopicDraftsContext, type TopicDraft } from '../contexts/TopicDraftsContext.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { createMockSocket, type MockSocketHarness } from '../test/mockSocket.js';

const ENTRY: QueueEntry = {
  id: 'mine',
  type: 'question',
  topic: 'Clarifying question',
  userId: asUserKey('github:alice'),
  pending: true,
};
const TURN: CurrentSpeaker = { ...ENTRY, source: 'queue', startTime: '2026-01-01T00:00:00.000Z' };

/** A meeting with `entries` in the queue, and `speaker` on the floor. */
const meetingWith = (entries: QueueEntry[], speaker?: CurrentSpeaker): MeetingState =>
  makeMeeting({
    current: { ...RUNNING_CURRENT, speaker },
    queue: {
      entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
      orderedIds: entries.map(({ id }) => id),
      closed: false,
    },
  });

describe('useAbandonEntry', () => {
  let harness: MockSocketHarness;
  let drafts: Map<string, TopicDraft>;
  let abandonEntry: (entryId: string) => void;

  beforeEach(() => {
    harness = createMockSocket();
    drafts = new Map();
    ({ current: abandonEntry } = renderHook(() => useAbandonEntry(), {
      wrapper: ({ children }) => (
        <SocketContext value={harness.socket}>
          <TopicDraftsContext value={drafts}>{children}</TopicDraftsContext>
        </SocketContext>
      ),
    }).result);
  });

  /** How many times the server has been told. */
  const timesTold = () => {
    for (const { event, args } of harness.emitted) {
      expect([event, ...args]).toEqual(['queue:abandon', { id: 'mine' }]);
    }
    return harness.emitted.length;
  };

  it('tells the server at once, and not again if it heard', () => {
    abandonEntry('mine');
    expect(timesTold()).toBe(1);
    harness.deliver('state', meetingWith([]));
    harness.deliver('state', meetingWith([ENTRY]));
    expect(timesTold()).toBe(1);
  });

  it.each([
    ['in the queue', meetingWith([ENTRY])],
    ['on the floor', meetingWith([], TURN)],
  ])('tells it over each new connection until it has heard, with the entry %s', (_where, unheard) => {
    abandonEntry('mine');
    harness.deliver('state', unheard);
    expect(timesTold()).toBe(2);
    harness.deliver('state', unheard);
    expect(timesTold()).toBe(3);
    harness.deliver('state', meetingWith([]));
    harness.deliver('state', meetingWith([]));
    expect(timesTold()).toBe(3);
  });

  it.each([
    ['in the queue', meetingWith([{ ...ENTRY, pending: undefined }])],
    ['on the floor', meetingWith([], { ...TURN, pending: undefined })],
  ])('leaves an entry that turns out to have been saved, %s', (_where, saved) => {
    abandonEntry('mine');
    harness.deliver('state', saved);
    expect(timesTold()).toBe(1);
  });

  // The entry is still there until the server hears, and can be edited from its menu.
  it('leaves one whose author has gone back to writing it', () => {
    abandonEntry('mine');
    drafts.set('mine', { text: 'On second thoughts', placeholder: false, selection: null, sending: false });
    harness.deliver('state', meetingWith([ENTRY]));
    expect(timesTold()).toBe(1);
  });
});
