import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  asUserKey,
  type MeetingState,
  type QueueEntry,
  type QueueEntryType,
  type User,
  type AgendaItem,
  type UserKey,
  type PollRequest,
} from '@tcq/shared';
import {
  MeetingProvider,
  meetingReducer,
  useMeetingDispatch,
  useMeetingState,
  type MeetingAction,
  type MeetingContextState,
  type MeetingReducerState,
} from './MeetingContext.js';
import { makeMeeting as buildMeeting, makePoll, pausedAfter } from '../test/makeMeeting.js';

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('./AuthContext.js', () => ({ useAuth: () => ({ user: auth.user }) }));

/** Create a minimal meeting state for testing. */
function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides);
}

function makeState(overrides?: Partial<MeetingContextState>): MeetingContextState {
  return {
    meeting: null,
    user: null,
    connected: false,
    activeConnections: 0,
    error: null,
    outdated: false,
    addedHere: new Set(),
    closedPoll: null,
    ...overrides,
  };
}

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

describe('meetingReducer', () => {
  // -- state --

  describe('state action', () => {
    it('replaces the meeting state', () => {
      const meeting = makeMeeting({ id: 'new-meeting' });
      const result = meetingReducer(makeState(), { type: 'state', meeting });
      expect(result.meeting).toBe(meeting);
    });

    it('clears any previous error', () => {
      const state = makeState({ error: 'something went wrong' });
      const meeting = makeMeeting();
      const result = meetingReducer(state, { type: 'state', meeting });
      expect(result.error).toBeNull();
    });
  });

  // -- entryAddedHere --

  describe('entryAddedHere action', () => {
    it('keeps the ids of every entry added in this window, through new states of the meeting', () => {
      const actions: MeetingAction[] = [
        { type: 'entryAddedHere', id: 'q1' },
        { type: 'entryAddedHere', id: 'q2' },
        { type: 'state', meeting: makeMeeting() },
      ];
      const { addedHere } = actions.reduce<MeetingReducerState>(meetingReducer, makeState({ meeting: makeMeeting() }));
      expect(addedHere).toEqual(new Set(['q1', 'q2']));
    });
  });

  // -- setConnected --

  describe('setConnected action', () => {
    it('sets connected to true', () => {
      const result = meetingReducer(makeState(), { type: 'setConnected', connected: true });
      expect(result.connected).toBe(true);
    });

    it('sets connected to false', () => {
      const state = makeState({ connected: true });
      const result = meetingReducer(state, { type: 'setConnected', connected: false });
      expect(result.connected).toBe(false);
    });
  });

  // -- setError --

  describe('setError action', () => {
    it('sets the error message', () => {
      const result = meetingReducer(makeState(), { type: 'setError', error: 'not found' });
      expect(result.error).toBe('not found');
    });
  });

  // -- optimisticAgendaReorder --

  describe('optimisticAgendaReorder action', () => {
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'] },
      { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'] },
      { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'] },
    ];

    it('moves an item forward (down the list)', () => {
      const state = makeState({ meeting: makeMeeting({ agenda }) });
      const result = meetingReducer(state, {
        type: 'optimisticAgendaReorder',
        oldIndex: 0,
        newIndex: 2,
      });
      expect(result.meeting!.agenda.map((i) => i.id)).toEqual(['b', 'c', 'a']);
    });

    it('moves an item backward (up the list)', () => {
      const state = makeState({ meeting: makeMeeting({ agenda }) });
      const result = meetingReducer(state, {
        type: 'optimisticAgendaReorder',
        oldIndex: 2,
        newIndex: 0,
      });
      expect(result.meeting!.agenda.map((i) => i.id)).toEqual(['c', 'a', 'b']);
    });

    it('is a no-op when oldIndex equals newIndex', () => {
      const state = makeState({ meeting: makeMeeting({ agenda }) });
      const result = meetingReducer(state, {
        type: 'optimisticAgendaReorder',
        oldIndex: 1,
        newIndex: 1,
      });
      expect(result.meeting!.agenda.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    });

    it('keeps a paused meeting’s place when the entry that it paused after moves', () => {
      const state = makeState({ meeting: makeMeeting({ agenda, current: pausedAfter('b') }) });
      const move = (oldIndex: number, newIndex: number) =>
        meetingReducer(state, { type: 'optimisticAgendaReorder', oldIndex, newIndex }).meeting!.current;
      expect(move(1, 2)).toEqual(pausedAfter('a'));
      expect(move(1, 0)).toEqual(pausedAfter('a'));
      expect(move(1, 1)).toEqual(pausedAfter('b'));
      expect(move(0, 2)).toEqual(pausedAfter('b'));
    });

    it('does not mutate the original state', () => {
      const state = makeState({ meeting: makeMeeting({ agenda }) });
      meetingReducer(state, {
        type: 'optimisticAgendaReorder',
        oldIndex: 0,
        newIndex: 2,
      });
      expect(state.meeting!.agenda.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    });

    it('returns state unchanged when meeting is null', () => {
      const state = makeState({ meeting: null });
      const result = meetingReducer(state, {
        type: 'optimisticAgendaReorder',
        oldIndex: 0,
        newIndex: 1,
      });
      expect(result).toBe(state);
    });
  });

  // -- optimisticQueueReorder --

  describe('optimisticQueueReorder action', () => {
    const queueWith = (orderedIds: string[]) => ({ entries: {}, orderedIds, closed: false });

    it('moves an entry forward (down the list)', () => {
      const state = makeState({ meeting: makeMeeting({ queue: queueWith(['x', 'y', 'z']) }) });
      const result = meetingReducer(state, {
        type: 'optimisticQueueReorder',
        oldIndex: 0,
        newIndex: 2,
        entryType: 'topic',
      });
      expect(result.meeting!.queue.orderedIds).toEqual(['y', 'z', 'x']);
    });

    it('moves an entry backward (up the list)', () => {
      const state = makeState({ meeting: makeMeeting({ queue: queueWith(['x', 'y', 'z']) }) });
      const result = meetingReducer(state, {
        type: 'optimisticQueueReorder',
        oldIndex: 2,
        newIndex: 0,
        entryType: 'topic',
      });
      expect(result.meeting!.queue.orderedIds).toEqual(['z', 'x', 'y']);
    });

    it('is a no-op when oldIndex equals newIndex', () => {
      const state = makeState({ meeting: makeMeeting({ queue: queueWith(['x', 'y', 'z']) }) });
      const result = meetingReducer(state, {
        type: 'optimisticQueueReorder',
        oldIndex: 1,
        newIndex: 1,
        entryType: 'topic',
      });
      expect(result.meeting!.queue.orderedIds).toEqual(['x', 'y', 'z']);
    });

    it('does not mutate the original state', () => {
      const state = makeState({ meeting: makeMeeting({ queue: queueWith(['x', 'y', 'z']) }) });
      meetingReducer(state, {
        type: 'optimisticQueueReorder',
        oldIndex: 0,
        newIndex: 2,
        entryType: 'topic',
      });
      expect(state.meeting!.queue.orderedIds).toEqual(['x', 'y', 'z']);
    });

    it('returns state unchanged when meeting is null', () => {
      const state = makeState({ meeting: null });
      const result = meetingReducer(state, {
        type: 'optimisticQueueReorder',
        oldIndex: 0,
        newIndex: 1,
        entryType: 'topic',
      });
      expect(result).toBe(state);
    });

    // The queue is drawn in groups by type, so an entry dropped into another
    // group must take that group's type at once, as the server will, rather
    // than show under a stray header of its old type until the server's
    // `queue:reordered` delta arrives. The drop says which type that is.
    describe('type changes', () => {
      const entry = (id: string, type: QueueEntryType): QueueEntry => ({
        id,
        type,
        topic: id,
        userId: asUserKey('github:alice'),
      });
      const typedQueue = () => ({
        entries: {
          r1: entry('r1', 'reply'),
          r2: entry('r2', 'reply'),
          t1: entry('t1', 'topic'),
          t2: entry('t2', 'topic'),
        },
        orderedIds: ['r1', 'r2', 't1', 't2'],
        closed: false,
      });

      it('gives the moved entry the type it was dropped as', () => {
        const state = makeState({ meeting: makeMeeting({ queue: typedQueue() }) });
        const result = meetingReducer(state, {
          type: 'optimisticQueueReorder',
          oldIndex: 0,
          newIndex: 2,
          entryType: 'topic',
        });
        expect(result.meeting!.queue.orderedIds).toEqual(['r2', 't1', 'r1', 't2']);
        expect(result.meeting!.queue.entries.r1.type).toBe('topic');
      });

      it('changes the type of an entry dropped on the other side of a header, in the same place', () => {
        // The first New Topic, dropped just above its header, ends the Replies.
        const state = makeState({ meeting: makeMeeting({ queue: typedQueue() }) });
        const result = meetingReducer(state, {
          type: 'optimisticQueueReorder',
          oldIndex: 2,
          newIndex: 2,
          entryType: 'reply',
        });
        expect(result.meeting!.queue.orderedIds).toEqual(['r1', 'r2', 't1', 't2']);
        expect(result.meeting!.queue.entries.t1.type).toBe('reply');
      });

      it('leaves the entries alone when the type is unchanged', () => {
        const state = makeState({ meeting: makeMeeting({ queue: typedQueue() }) });
        const result = meetingReducer(state, {
          type: 'optimisticQueueReorder',
          oldIndex: 0,
          newIndex: 1,
          entryType: 'reply',
        });
        expect(result.meeting!.queue.entries).toBe(state.meeting!.queue.entries);
      });

      it('does not mutate the original entries', () => {
        const state = makeState({ meeting: makeMeeting({ queue: typedQueue() }) });
        meetingReducer(state, { type: 'optimisticQueueReorder', oldIndex: 0, newIndex: 2, entryType: 'topic' });
        expect(state.meeting!.queue.entries.r1.type).toBe('reply');
      });
    });
  });
  // -- poll request deltas --

  describe('poll request deltas', () => {
    const request = (id: string, requesterId: UserKey): PollRequest => ({
      id,
      requesterId,
      multiSelect: true,
      options: [
        { id: `${id}-a`, emoji: '👍', label: 'Yes' },
        { id: `${id}-b`, emoji: '👎', label: 'No' },
      ],
      requestedAt: '2026-01-01T00:00:00.000Z',
    });

    it('pollRequested appends a request, merges users, and leaves the version alone', () => {
      const state = makeState({ meeting: makeMeeting() });
      const next = meetingReducer(state, {
        type: 'pollRequested',
        event: { request: request('r1', 'github:bob'), users: { 'github:alice': alice } },
      });
      expect(next.meeting?.pollRequests?.map((r) => r.id)).toEqual(['r1']);
      expect(next.meeting?.users['github:alice']).toEqual(alice);
      // Unversioned: only chairs and the requester receive these events.
      expect(next.meeting?.operational.version).toBe(state.meeting!.operational.version);
    });

    it('pollRequested replaces an earlier request from the same requester', () => {
      const meeting = makeMeeting({ pollRequests: [request('r1', 'github:bob'), request('r2', 'github:carol')] });
      const next = meetingReducer(makeState({ meeting }), {
        type: 'pollRequested',
        event: { request: request('r3', 'github:bob') },
      });
      expect(next.meeting?.pollRequests?.map((r) => r.id)).toEqual(['r2', 'r3']);
    });

    it('pollRequestRemoved drops the request and the key once empty', () => {
      const meeting = makeMeeting({ pollRequests: [request('r1', 'github:bob')] });
      const next = meetingReducer(makeState({ meeting }), {
        type: 'pollRequestRemoved',
        event: { id: 'r1' },
      });
      expect('pollRequests' in next.meeting!).toBe(false);
    });

    it('poll:started with requestId consumes that request only', () => {
      const meeting = makeMeeting({ pollRequests: [request('r1', 'github:bob'), request('r2', 'github:carol')] });
      const poll = {
        options: [],
        reactions: [],
        startTime: '2026-01-01T00:00:00.000Z',
        startChairId: 'github:alice' as const,
        multiSelect: true,
        requesterId: 'github:bob' as const,
      };
      const next = meetingReducer(makeState({ meeting }), {
        type: 'poll:started',
        delta: { version: 1, poll, requestId: 'r1' },
      });
      expect(next.meeting?.poll).toEqual(poll);
      expect(next.meeting?.pollRequests?.map((r) => r.id)).toEqual(['r2']);
    });

    it('poll:started without requestId leaves pending requests alone', () => {
      const meeting = makeMeeting({ pollRequests: [request('r1', 'github:bob')] });
      const poll = {
        options: [],
        reactions: [],
        startTime: '2026-01-01T00:00:00.000Z',
        startChairId: 'github:alice' as const,
        multiSelect: true,
      };
      const next = meetingReducer(makeState({ meeting }), {
        type: 'poll:started',
        delta: { version: 1, poll },
      });
      expect(next.meeting?.pollRequests?.map((r) => r.id)).toEqual(['r1']);
    });

    it('agenda:advanced clears pending requests', () => {
      const meeting = makeMeeting({ pollRequests: [request('r1', 'github:bob')] });
      const next = meetingReducer(makeState({ meeting }), {
        type: 'agenda:advanced',
        delta: {
          version: 1,
          current: { topicSpeakers: [], agendaItemId: 'x', startedAt: 'x' },
          queue: { entries: {}, orderedIds: [], closed: false },
          lastAdvancementBy: 'github:alice',
        },
      });
      expect('pollRequests' in next.meeting!).toBe(false);
    });
  });

  describe('a poll that has closed', () => {
    const poll = makePoll({ startTime: '2026-01-01T00:00:00.000Z' });
    const reactions = [{ optionId: 'yes', userId: asUserKey('github:alice') }];
    const after = (state: MeetingReducerState, ...actions: MeetingAction[]) => actions.reduce(meetingReducer, state);

    const react: MeetingAction = { type: 'poll:reacted', delta: { version: 1, reactions } };
    const stop: MeetingAction = { type: 'poll:stopped', delta: { version: 2 } };
    const advance: MeetingAction = {
      type: 'agenda:advanced',
      delta: {
        version: 3,
        current: { topicSpeakers: [], agendaItemId: 'x', startedAt: 'x' },
        queue: { entries: {}, orderedIds: [], closed: false },
        lastAdvancementBy: 'github:alice',
      },
    };
    const running = makeState({ meeting: makeMeeting({ poll }) });

    it.each([
      ['a chair stops it', stop],
      ['the agenda moves on', advance],
    ])('is kept, with the last votes it had, when %s', (_how, close) => {
      expect(after(running, react).closedPoll).toBeNull();
      const closed = after(running, react, close);
      expect(closed.meeting!.poll).toBeUndefined();
      expect(closed.closedPoll).toEqual({ ...poll, reactions });
    });

    it('stays as the agenda moves on', () => {
      const stopped = after(running, react, stop);
      expect(after(stopped, advance).closedPoll).toBe(stopped.closedPoll);
    });

    it('gives way to the next poll', () => {
      const next = makePoll({ startTime: '2026-01-01T00:05:00.000Z' });
      const started = after(running, stop, { type: 'poll:started', delta: { version: 3, poll: next } });
      expect(started.closedPoll).toBeNull();
    });

    // The page was disconnected for a while, so it may have missed votes, or
    // another poll altogether.
    it('isn’t kept when the server replaces the whole meeting', () => {
      const replace: MeetingAction = { type: 'state', meeting: makeMeeting() };
      expect(after(running, replace).closedPoll).toBeNull();
      expect(after(running, stop, replace).closedPoll).toBeNull();
    });
  });

  it('agenda:advanced puts the item it ended in place of the one it had, leaving the rest alone', () => {
    const first: AgendaItem = { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'] };
    const second: AgendaItem = { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'] };
    const meeting = makeMeeting({ agenda: [first, second], current: { topicSpeakers: [], agendaItemId: 'a' } });
    const finished: AgendaItem = { ...first, durationMs: 90_000, conclusion: 'Consensus' };
    const next = meetingReducer(makeState({ meeting }), {
      type: 'agenda:advanced',
      delta: {
        version: 1,
        current: { topicSpeakers: [], agendaItemId: 'b', startedAt: '2026-01-01T00:00:00.000Z' },
        queue: { entries: {}, orderedIds: [], closed: false },
        finished,
        lastAdvancementBy: 'github:alice',
      },
    });
    expect(next.meeting!.agenda[0]).toEqual(finished);
    expect(next.meeting!.agenda[1]).toBe(meeting.agenda[1]);
  });

  describe('user records', () => {
    const bob: User = { ...alice, accountId: 'bob', handle: 'bob', name: 'Bob' };
    const meeting = makeMeeting({ users: { 'github:alice': alice, 'github:bob': bob } });
    const usersAfter = (users: Record<string, User>) =>
      meetingReducer(makeState({ meeting }), {
        type: 'chairs:updated',
        delta: { version: 1, chairIds: ['github:alice'], users },
      }).meeting!.users;

    // Components skip rendering when they are given the same object again.
    it('stay the same objects when a delta brings copies of them', () => {
      expect(usersAfter({ 'github:alice': { ...alice } })).toBe(meeting.users);
    });

    it('are replaced only where a delta brings something new', () => {
      const renamed = { ...alice, name: 'Alice Example' };
      const carol: User = { ...alice, accountId: 'carol', handle: 'carol', name: 'Carol' };
      const users = usersAfter({ 'github:alice': renamed, 'github:bob': { ...bob }, 'github:carol': carol });
      expect(users).toEqual({ 'github:alice': renamed, 'github:bob': bob, 'github:carol': carol });
      expect(users['github:bob']).toBe(bob);
    });

    // Whoever did something may have been renamed since they were last heard of.
    it('are replaced whatever the delta is about', () => {
      const renamed = { ...alice, name: 'Alice Example' };
      const next = meetingReducer(makeState({ meeting }), {
        type: 'speaker:advanced',
        delta: {
          version: 1,
          current: { topicSpeakers: [] },
          queue: meeting.queue,
          lastAdvancementBy: 'github:alice',
          users: { 'github:alice': renamed },
        },
      });
      expect(next.meeting!.users['github:alice']).toEqual(renamed);
    });

    it('lose a field that the newer record leaves out', () => {
      const premium = makeMeeting({ users: { 'github:alice': { ...alice, isPremium: true } } });
      const next = meetingReducer(makeState({ meeting: premium }), {
        type: 'chairs:updated',
        delta: { version: 1, chairIds: ['github:alice'], users: { 'github:alice': alice } },
      });
      expect(next.meeting!.users['github:alice']).toEqual(alice);
    });
  });
});

describe('MeetingProvider', () => {
  it('gives the signed-in user alongside the meeting', () => {
    auth.user = alice;
    const { result } = renderHook(() => useMeetingState(), { wrapper: MeetingProvider });
    expect(result.current.user).toBe(alice);
  });

  // As when the page is refreshed while the author is writing one of them.
  it('still knows which entries were added in this window when it starts again', () => {
    sessionStorage.clear();
    const wrapper = MeetingProvider;
    const useBoth = () => ({ state: useMeetingState(), dispatch: useMeetingDispatch() });
    const first = renderHook(useBoth, { wrapper });
    expect(first.result.current.state.addedHere).toEqual(new Set());
    act(() => first.result.current.dispatch({ type: 'entryAddedHere', id: 'q1' }));
    act(() => first.result.current.dispatch({ type: 'entryAddedHere', id: 'q2' }));
    first.unmount();

    const second = renderHook(useBoth, { wrapper });
    expect(second.result.current.state.addedHere).toEqual(new Set(['q1', 'q2']));
    sessionStorage.clear();
  });
});
