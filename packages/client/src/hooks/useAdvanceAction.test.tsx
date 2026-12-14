import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import type { CurrentSpeaker, MeetingState, QueueEntry, User, UserKey } from '@tcq/shared';
import { useAdvanceAction, useAgendaStepHold, useQueueMoveHold } from './useAdvanceAction.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { makeMeeting as buildMeeting } from '../test/makeMeeting.js';
import { renderBeforeEffects } from '../test/renderBeforeEffects.js';
import { answeringSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

/** Build a minimal CurrentSpeaker struct with the given turn id. */
function speakerWith(id: string, source: CurrentSpeaker['source'] = 'queue'): CurrentSpeaker {
  return {
    id,
    userId: 'github:alice',
    type: 'topic',
    topic: 't',
    source,
    startTime: '2026-01-01T00:00:00.000Z',
  };
}

interface MakeMeetingOverrides {
  /** Convenience: set current.speaker to a minimal struct with this id. */
  speakerId?: string;
  /** Where the turn named by `speakerId` came from; a queue entry by default. */
  speakerSource?: CurrentSpeaker['source'];
  /** Convenience: set operational.lastAdvancementBy. */
  lastAdvancementBy?: UserKey;
  /** Convenience: populate queue.orderedIds + entries with these ids (as topics by alice). */
  queueIds?: string[];
}

function entryWith(id: string): QueueEntry {
  return { id, type: 'topic', topic: id, userId: 'github:alice' };
}

/** Create a minimal meeting state for testing. */
function makeMeeting(overrides?: MakeMeetingOverrides): MeetingState {
  const ids = overrides?.queueIds ?? [];
  const entries: Record<string, QueueEntry> = {};
  for (const id of ids) entries[id] = entryWith(id);
  return buildMeeting({
    current: overrides?.speakerId
      ? { topicSpeakers: [], speaker: speakerWith(overrides.speakerId, overrides.speakerSource) }
      : { topicSpeakers: [] },
    queue: { entries, orderedIds: ids, closed: false },
    operational: { lastAdvancementBy: overrides?.lastAdvancementBy },
  });
}

function makeSocket(): TypedSocket {
  return answeringSocket(vi.fn());
}

interface WrapperState {
  /** Null until the meeting has loaded. */
  meeting: MeetingState | null;
  user: User | null;
}

/**
 * Creates a wrapper whose state can be updated between renders
 * by mutating stateRef.current before calling rerender().
 */
function makeMutableWrapper(stateRef: { current: WrapperState }, socket: TypedSocket) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <TestMeetingProvider meeting={stateRef.current.meeting} user={stateRef.current.user}>
        <SocketContext value={socket}>{children}</SocketContext>
      </TestMeetingProvider>
    );
  };
}

/**
 * Render `useHook` as Alice sees `before`, then show Alice `after`, and let any
 * cooldown that the change starts begin.
 */
function renderAcross<T>(useHook: () => T, before: MeetingState, after: MeetingState) {
  const socket = makeSocket();
  const stateRef: { current: WrapperState } = { current: { meeting: before, user: alice } };
  const hook = renderHook(() => useHook(), { wrapper: makeMutableWrapper(stateRef, socket) });
  stateRef.current = { meeting: after, user: alice };
  hook.rerender();
  act(() => vi.advanceTimersByTime(0));
  return { result: hook.result, socket };
}

/** Expect the action to be held for exactly the cooldown, from now. */
function expectCooldown(result: { current: { disabled: boolean } }) {
  expect(result.current.disabled).toBe(true);
  act(() => vi.advanceTimersByTime(1999));
  expect(result.current.disabled).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.disabled).toBe(false);
}

describe('useAdvanceAction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('starts no cooldown when the meeting loads with someone already speaking', () => {
    const socket = makeSocket();
    const stateRef: { current: WrapperState } = { current: { meeting: null, user: alice } };
    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    stateRef.current = { meeting: makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2'] }), user: alice };
    rerender();
    act(() => vi.advanceTimersByTime(0));

    expect(result.current.disabled).toBe(false);
    act(() => result.current.fire());
    expect(socket.emit).toHaveBeenCalledTimes(1);
  });

  it('emits queue:next on fire()', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: null },
    };

    const { result } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    act(() => result.current.fire());

    expect(socket.emit).toHaveBeenCalledWith('queue:next', { currentSpeakerEntryId: 'entry-1' });
  });

  it('debounces rapid calls within 400ms', () => {
    const socket = makeSocket();
    const stateRef = { current: { meeting: makeMeeting(), user: null } };

    const { result } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    act(() => result.current.fire());
    act(() => result.current.fire());
    act(() => result.current.fire());

    expect(socket.emit).toHaveBeenCalledTimes(1);
  });

  it('disables during debounce period and re-enables after', () => {
    const socket = makeSocket();
    const stateRef = { current: { meeting: makeMeeting(), user: null } };

    const { result } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    expect(result.current.disabled).toBe(false);

    act(() => result.current.fire());
    expect(result.current.disabled).toBe(true);

    act(() => vi.advanceTimersByTime(400));
    expect(result.current.disabled).toBe(false);

    // A second fire should now work
    act(() => result.current.fire());
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it('enters cooldown when currentSpeakerEntryId changes and attributed to another user', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: alice },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    expect(result.current.disabled).toBe(false);

    // Another chair (bob) advanced — triggers cooldown
    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-2', lastAdvancementBy: 'github:bob' }),
      user: alice,
    };
    rerender();

    expect(result.current.disabled).toBe(true);

    // fire() should be a no-op during cooldown
    act(() => result.current.fire());
    expect(socket.emit).not.toHaveBeenCalled();
  });

  // Otherwise a click could land between the two, on whoever is next now.
  it('enters cooldown before the change that calls for it can be clicked', () => {
    const root = createRoot(document.createElement('div'));
    let disabled: boolean | undefined;
    function Probe() {
      disabled = useAdvanceAction().disabled;
      return null;
    }
    const page = (meeting: MeetingState) => {
      const Wrapper = makeMutableWrapper({ current: { meeting, user: alice } }, makeSocket());
      // Called rather than rendered, as a new wrapper would mount a new probe.
      return Wrapper({ children: <Probe /> });
    };

    renderBeforeEffects(root, page(makeMeeting({ speakerId: 'entry-1' })));
    expect(disabled).toBe(false);
    renderBeforeEffects(root, page(makeMeeting({ speakerId: 'entry-2', lastAdvancementBy: 'github:bob' })));
    expect(disabled).toBe(true);
    renderBeforeEffects(root, null);
  });

  it('keeps to the whole cooldown through a burst of other updates', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-waiting'] }), user: alice },
    };
    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    // Bob advances, then people join the queue throughout the pause, behind
    // someone already waiting, so that nobody new comes to its head.
    const queueIds = ['entry-waiting'];
    for (let elapsed = 0; elapsed < 2000; elapsed += 100) {
      stateRef.current = {
        meeting: makeMeeting({ speakerId: 'entry-2', lastAdvancementBy: 'github:bob', queueIds: [...queueIds] }),
        user: alice,
      };
      rerender();
      expect(result.current.disabled).toBe(true);
      queueIds.push(`joiner-${elapsed}`);
      act(() => vi.advanceTimersByTime(100));
    }
    expect(result.current.disabled).toBe(false);
  });

  it('skips cooldown when the speaker change is attributed to the current user', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: alice },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    // Server responds with speaker change attributed to us
    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-2', lastAdvancementBy: 'github:alice' }),
      user: alice,
    };
    rerender();
    act(() => vi.advanceTimersByTime(0));

    // Should NOT enter cooldown
    expect(result.current.disabled).toBe(false);
  });

  it('clears cooldown after 2000ms', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: alice },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-2', lastAdvancementBy: 'github:bob' }),
      user: alice,
    };
    rerender();
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.disabled).toBe(true);

    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.disabled).toBe(false);

    // fire() should work again
    act(() => result.current.fire());
    expect(socket.emit).toHaveBeenCalledTimes(1);
  });

  it('does not trigger cooldown on initial render', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: null },
    };

    const { result } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    act(() => vi.advanceTimersByTime(0));
    expect(result.current.disabled).toBe(false);
  });

  it('enters cooldown when the next queue entry is deleted (race with Next Speaker click)', () => {
    // Scenario: chair is about to click Next Speaker to advance to the next
    // queue entry. Before the server processes the click, the next entry is
    // deleted (by its owner). Without the cooldown, the chair could skip
    // past the intended speaker to whoever's now first in line.
    const socket = makeSocket();
    const stateRef = {
      current: {
        meeting: makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-next', 'entry-after'] }),
        user: alice,
      },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    expect(result.current.disabled).toBe(false);

    // entry-next is removed; entry-after shifts to position 0
    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-after'] }),
      user: alice,
    };
    rerender();
    act(() => vi.advanceTimersByTime(0));

    expect(result.current.disabled).toBe(true);

    // fire() should be a no-op during cooldown
    act(() => result.current.fire());
    expect(socket.emit).not.toHaveBeenCalled();

    // Cooldown clears after 2000ms
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.disabled).toBe(false);
  });

  it('enters cooldown when a new entry is inserted ahead of the next-up entry', () => {
    // A Clarifying Question lands ahead of the waiting topics just as the
    // chair reaches for the button. The entries are Alice's own: whoever
    // queued it, the chair needs a moment to see who is next now.
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-a', 'entry-b'] }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-question', 'entry-a', 'entry-b'] }),
    );
    expectCooldown(result);
  });

  it.each([
    ['nobody is speaking', {}],
    ['the presenter’s turn is under way', { speakerId: 'turn-presenter', speakerSource: 'agenda' }],
  ] as const)('does not enter cooldown when the queue gains its first entry while %s', (_, turn) => {
    // While the presenters have the floor, Next Speaker had nothing to do
    // until the entry arrived, so the chair can't have been about to press it.
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ ...turn }),
      makeMeeting({ ...turn, queueIds: ['entry-1'] }),
    );
    expect(result.current.disabled).toBe(false);
  });

  it('enters cooldown when the queue gains its first entry during a turn called from it', () => {
    // A chair handing the floor back to the presenters would call the
    // newcomer instead.
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-current' }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-1'] }),
    );
    expectCooldown(result);
  });

  it('enters cooldown when a reorder brings a different entry to the front', () => {
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-a', 'entry-b'] }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-b', 'entry-a'] }),
    );
    expectCooldown(result);
  });

  it('does not enter cooldown when only later queue entries change', () => {
    // Reordering or deleting entries past position 0 should NOT trigger
    // cooldown — the next-up entry is unchanged so the button is still safe.
    const socket = makeSocket();
    const stateRef = {
      current: {
        meeting: makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-next', 'entry-a', 'entry-b'] }),
        user: alice,
      },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-next', 'entry-b'] }),
      user: alice,
    };
    rerender();
    act(() => vi.advanceTimersByTime(0));

    expect(result.current.disabled).toBe(false);
  });

  it('enters cooldown when the user’s own advance leaves a different entry next', () => {
    // Alice calls entry-2, and entry-3 comes to the front. That was expected,
    // but a second press in quick succession must not call entry-3 before
    // Alice has seen who is next.
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2', 'entry-3'] }),
      makeMeeting({ speakerId: 'entry-2', queueIds: ['entry-3'], lastAdvancementBy: 'github:alice' }),
    );
    expectCooldown(result);
  });

  it('does not enter cooldown when the user’s own advance calls the last queued entry', () => {
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2'] }),
      makeMeeting({ speakerId: 'entry-2', queueIds: [], lastAdvancementBy: 'github:alice' }),
    );
    expect(result.current.disabled).toBe(false);
  });

  it('enters cooldown when the only queued entry is deleted', () => {
    // A press already on its way would now hand the floor back to the
    // presenters instead of calling the person the chair meant to call.
    const { result } = renderAcross(
      () => useAdvanceAction(),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-next'] }),
      makeMeeting({ speakerId: 'entry-current', queueIds: [] }),
    );
    expectCooldown(result);
  });

  it('holds the cooldown from deleting the only entry when someone joins straight afterwards', () => {
    // The presenters have the floor, so once the entry is deleted Next
    // Speaker has nothing to do. A press meant for the withdrawn entry must
    // still not call whoever joins next.
    const socket = makeSocket();
    const stateRef: { current: WrapperState } = {
      current: { meeting: makeMeeting({ queueIds: ['entry-withdrawn'] }), user: alice },
    };
    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    stateRef.current = { meeting: makeMeeting(), user: alice };
    rerender();
    act(() => vi.advanceTimersByTime(500));

    stateRef.current = { meeting: makeMeeting({ queueIds: ['entry-newcomer'] }), user: alice };
    rerender();
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.disabled).toBe(true);
    act(() => result.current.fire());
    expect(socket.emit).not.toHaveBeenCalled();

    // The cooldown runs from the deletion, not from the newcomer's arrival.
    act(() => vi.advanceTimersByTime(1499));
    expect(result.current.disabled).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.disabled).toBe(false);
  });

  it('holds the agenda step when a different entry comes to the front', () => {
    const { result } = renderAcross(
      () => ({ disabled: useAgendaStepHold() }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-a'] }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-question', 'entry-a'] }),
    );
    expectCooldown(result);
  });

  it('does not hold the agenda step when the queue empties', () => {
    const { result } = renderAcross(
      () => ({ disabled: useAgendaStepHold() }),
      makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-a'] }),
      makeMeeting({ speakerId: 'entry-current', queueIds: [] }),
    );
    expect(result.current.disabled).toBe(false);
  });

  it.each([
    ['another chair', 'github:bob'],
    ['this chair', 'github:alice'],
  ] as const)('holds a move in the queue when %s calls the next speaker', (_who, lastAdvancementBy) => {
    const { result } = renderAcross(
      () => ({ disabled: useQueueMoveHold() }),
      makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2', 'entry-3'] }),
      makeMeeting({ speakerId: 'entry-2', queueIds: ['entry-3'], lastAdvancementBy }),
    );
    expectCooldown(result);
  });

  it('holds a move in the queue when an advance is undone', () => {
    const { result } = renderAcross(
      () => ({ disabled: useQueueMoveHold() }),
      makeMeeting({ speakerId: 'entry-2', queueIds: ['entry-3'] }),
      makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2', 'entry-3'] }),
    );
    expectCooldown(result);
  });

  it('does not hold a move in the queue as entries join, leave, or move', () => {
    const before = makeMeeting({ speakerId: 'entry-current', queueIds: ['entry-a', 'entry-b'] });
    for (const queueIds of [['entry-new', 'entry-a', 'entry-b'], ['entry-b'], ['entry-b', 'entry-a']]) {
      const after = makeMeeting({ speakerId: 'entry-current', queueIds });
      const { result } = renderAcross(() => ({ disabled: useQueueMoveHold() }), before, after);
      expect(result.current.disabled).toBe(false);
    }
  });

  it('does not hold a move in the queue as the meeting loads', () => {
    const stateRef: { current: WrapperState } = { current: { meeting: null, user: alice } };
    const { result, rerender } = renderHook(() => useQueueMoveHold(), {
      wrapper: makeMutableWrapper(stateRef, makeSocket()),
    });
    stateRef.current = { meeting: makeMeeting({ speakerId: 'entry-1', queueIds: ['entry-2'] }), user: alice };
    rerender();
    act(() => vi.advanceTimersByTime(0));
    expect(result.current).toBe(false);
  });

  it('enters cooldown when speaker changes with no attribution', () => {
    const socket = makeSocket();
    const stateRef = {
      current: { meeting: makeMeeting({ speakerId: 'entry-1' }), user: alice },
    };

    const { result, rerender } = renderHook(() => useAdvanceAction(), {
      wrapper: makeMutableWrapper(stateRef, socket),
    });

    // Speaker changes with no attribution (e.g. reconnection state sync)
    stateRef.current = {
      meeting: makeMeeting({ speakerId: 'entry-2' }),
      user: alice,
    };
    rerender();
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.disabled).toBe(true);
  });
});
