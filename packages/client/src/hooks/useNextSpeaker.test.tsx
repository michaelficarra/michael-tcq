/**
 * Tests for `useNextSpeaker`: the toast that follows an advance made in this
 * window, and undoing from it or by shortcut. The advance itself, with its
 * debounce and cooldown, is covered by `useAdvanceAction.test.tsx`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { asUserKey, type AdvanceResponse, type CurrentContext, type MeetingState, type User } from '@tcq/shared';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext } from '../contexts/SocketContext.js';
import { createMockSocket } from '../test/mockSocket.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { useNextSpeaker, UNDO_TOAST_MS, type NextSpeaker } from './useNextSpeaker.js';

const user = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: '',
  avatarUrl: '',
});
const alice = user('alice', 'Alice');
const bob = user('bob', 'Bob');
const ALICE = asUserKey('github:alice');
const BOB = asUserKey('github:bob');

/**
 * A `current` in which `userId` holds the floor for the turn `id`, called
 * from the queue unless `source` says otherwise, or nobody does.
 */
function floor(
  id: string | null,
  userId = BOB,
  agendaItemId = 'item-1',
  source: 'agenda' | 'queue' = 'queue',
): CurrentContext {
  return {
    agendaItemId,
    topicSpeakers: [],
    ...(id === null
      ? {}
      : { speaker: { id, userId, type: 'topic', topic: 't', source, startTime: '2026-01-01T00:00:00.000Z' } }),
  };
}

/** A meeting with the floor as `current` has it, and topics of Bob's queued under the IDs `queued`. */
const meetingWith = (current: CurrentContext, chairIds = [ALICE], queued: string[] = []): MeetingState =>
  makeMeeting(
    {
      current,
      queue: {
        entries: Object.fromEntries(queued.map((id) => [id, { id, type: 'topic', topic: id, userId: BOB }])),
        orderedIds: queued,
        closed: false,
      },
    },
    { users: { [ALICE]: alice, [BOB]: bob }, chairIds },
  );

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useNextSpeaker', () => {
  /** Render the hook for Alice in `meeting`, with a socket whose acks the test sends. */
  function setUp(meeting: MeetingState) {
    const { socket, emitted } = createMockSocket();
    let hook!: NextSpeaker;
    function Runner() {
      hook = useNextSpeaker();
      return null;
    }
    const tree = (state: MeetingState, { onPage = true, connected = true } = {}) => (
      <PreferencesProvider>
        <TestMeetingProvider meeting={state} user={alice} connected={connected}>
          <SocketContext value={socket}>{onPage && <Runner />}</SocketContext>
        </TestMeetingProvider>
      </PreferencesProvider>
    );
    const { rerender } = render(tree(meeting));
    return {
      emitted,
      /** Leave the meeting page, for one that can still show toasts. */
      leave: () => rerender(tree(meeting, { onPage: false })),
      advance: () => act(() => hook.advance()),
      unavailable: () => hook.unavailable,
      undo: () => act(() => hook.undo()),
      /** Show the state the server has broadcast, or the last there was if the connection is lost. */
      receive: (state: MeetingState, connected = true) => rerender(tree(state, { connected })),
      /** Answer the last event sent. */
      ack: (response: AdvanceResponse) =>
        act(() => (emitted.at(-1)!.args[1] as (response: AdvanceResponse) => void)(response)),
    };
  }

  /** Alice advances from her own turn to Bob's. */
  function advanceToBob() {
    const page = setUp(meetingWith(floor('turn-a', ALICE)));
    page.advance();
    page.receive(meetingWith(floor('turn-b')));
    page.ack({ ok: true, turnId: 'turn-b' });
    return page;
  }

  const toast = (text: string) => screen.queryByText(text);
  const ADVANCED = 'The queue advanced to Bob.';

  it('names who an advance called, in a toast that goes after its time', () => {
    advanceToBob();
    expect(toast(ADVANCED)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS - 1));
    expect(toast(ADVANCED)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(toast(ADVANCED)).not.toBeInTheDocument();
  });

  it('waits for the new speaker to arrive when the answer comes first', () => {
    const page = setUp(meetingWith(floor('turn-a', ALICE)));
    page.advance();
    page.ack({ ok: true, turnId: 'turn-b' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    page.receive(meetingWith(floor('turn-b')));
    expect(toast(ADVANCED)).toBeInTheDocument();
  });

  it('names whose turn ended when there was nobody to call', () => {
    const page = setUp(meetingWith(floor('turn-b')));
    page.advance();
    page.receive(meetingWith(floor(null)));
    page.ack({ ok: true, turnId: null });
    expect(toast('Bob’s turn ended.')).toBeInTheDocument();
  });

  it.each([
    ['nobody is speaking', floor(null)],
    ['a presenter’s own turn is under way', floor('turn-a', ALICE, 'item-1', 'agenda')],
  ])('does nothing, and says so, while nobody is queued and %s', (_floor, current) => {
    const page = setUp(meetingWith(current));
    expect(page.unavailable()).toBe('The queue is empty.');
    page.advance();
    expect(page.emitted).toEqual([]);
  });

  it('calls the next speaker, or ends the turn of one called from the queue', () => {
    const page = setUp(meetingWith(floor(null), [ALICE], ['entry-1']));
    expect(page.unavailable()).toBeUndefined();
    page.advance();
    expect(page.emitted.map((e) => e.event)).toEqual(['queue:next']);

    const ending = setUp(meetingWith(floor('turn-b')));
    expect(ending.unavailable()).toBeUndefined();
    ending.advance();
    expect(ending.emitted.map((e) => e.event)).toEqual(['queue:next']);
  });

  it('shows no toast when the advance changed nothing, lost to another, or was made elsewhere', () => {
    // The entry this advance would call is withdrawn before it reaches the
    // server, which then has nothing to do.
    const page = setUp(meetingWith(floor(null), [ALICE], ['entry-1']));
    page.advance();
    page.ack({ ok: true });
    act(() => vi.advanceTimersByTime(1000));
    page.advance();
    page.ack({ ok: false });
    page.receive(meetingWith(floor('turn-b')));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says why an advance was refused', () => {
    const page = setUp(meetingWith(floor('turn-a', ALICE)));
    page.advance();
    page.ack({ ok: false, error: 'Only chairs can advance the speaker' });
    expect(toast('Only chairs can advance the speaker')).toBeInTheDocument();
  });

  it('asks the server to undo the turn on show, from the toast’s button', () => {
    const page = advanceToBob();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(page.emitted.at(-1)).toMatchObject({
      event: 'queue:undoNext',
      args: [{ currentSpeakerEntryId: 'turn-b' }, expect.any(Function)],
    });

    page.receive(meetingWith(floor('turn-a', ALICE)));
    page.ack({ ok: true });
    expect(toast(ADVANCED)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('still undoes once the toast has gone, and from a window that never had one', () => {
    const page = setUp(meetingWith(floor('turn-b')));
    page.undo();
    expect(page.emitted.at(-1)).toMatchObject({
      event: 'queue:undoNext',
      args: [{ currentSpeakerEntryId: 'turn-b' }, expect.any(Function)],
    });
  });

  it('says why an undo was refused, once however often it is tried', () => {
    const page = setUp(meetingWith(floor('turn-b')));
    for (let i = 0; i < 2; i++) {
      page.undo();
      page.ack({ ok: false, error: 'There’s nothing to undo.' });
      act(() => vi.advanceTimersByTime(1000));
    }
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('There’s nothing to undo.');
  });

  it('ignores a double press of undo', () => {
    const page = advanceToBob();
    page.undo();
    page.undo();
    expect(page.emitted.filter((e) => e.event === 'queue:undoNext')).toHaveLength(1);
  });

  describe('undoing before the server has answered the advance', () => {
    const undos = (page: ReturnType<typeof setUp>) =>
      page.emitted.filter((e) => e.event === 'queue:undoNext').map((e) => e.args[0]);

    /** Alice presses Next speaker, then undo, before hearing anything back. */
    function advanceAndUndo() {
      const page = setUp(meetingWith(floor('turn-a', ALICE)));
      page.advance();
      page.undo();
      return page;
    }

    it('waits for the answer, then undoes the turn it names', () => {
      const page = advanceAndUndo();
      expect(undos(page)).toEqual([]);
      page.receive(meetingWith(floor('turn-b')));
      page.ack({ ok: true, turnId: 'turn-b' });
      expect(undos(page)).toEqual([{ currentSpeakerEntryId: 'turn-b' }]);
      // There's nothing left to offer to undo.
      expect(toast(ADVANCED)).not.toBeInTheDocument();
    });

    it('undoes the advance before it, if this one changed nothing', () => {
      const page = setUp(meetingWith(floor(null)));
      page.advance();
      page.undo();
      page.ack({ ok: true });
      expect(undos(page)).toEqual([{ currentSpeakerEntryId: null }]);
    });

    it('undoes nothing if the advance was turned down, as another chair’s came first', () => {
      const page = advanceAndUndo();
      page.receive(meetingWith(floor('turn-b')));
      page.ack({ ok: false });
      expect(undos(page)).toEqual([]);
    });

    it('stops waiting once the connection is lost, as no answer can come then', () => {
      const page = advanceAndUndo();
      page.receive(meetingWith(floor('turn-a', ALICE)), false);
      page.receive(meetingWith(floor('turn-b')));
      act(() => vi.advanceTimersByTime(1000));
      page.undo();
      expect(undos(page)).toEqual([{ currentSpeakerEntryId: 'turn-b' }]);
    });
  });

  it('says why, and sends nothing, without a connection', () => {
    const REASON = 'You’re disconnected. You can do this once the connection is back.';
    const page = setUp(meetingWith(floor('turn-b'), [ALICE], ['entry-1']));
    page.receive(meetingWith(floor('turn-b'), [ALICE], ['entry-1']), false);
    expect(page.unavailable()).toBe(REASON);
    page.advance();
    page.undo();
    expect(page.emitted).toEqual([]);
    // Undo has no button of its own to say why, so a toast does, once however often it is tried.
    page.undo();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(REASON);

    page.receive(meetingWith(floor('turn-b'), [ALICE], ['entry-1']));
    expect(page.unavailable()).toBeUndefined();
    page.undo();
    expect(page.emitted.map((e) => e.event)).toEqual(['queue:undoNext']);
  });

  it('does nothing for someone who is not a chair', () => {
    const page = setUp(meetingWith(floor('turn-b'), [BOB]));
    page.advance();
    page.undo();
    expect(page.emitted).toEqual([]);
  });

  it('replaces the toast with each advance', () => {
    const page = advanceToBob();
    // Until the change of speaker no longer holds the next advance.
    act(() => vi.advanceTimersByTime(2000));
    page.advance();
    page.receive(meetingWith(floor('turn-c', ALICE)));
    page.ack({ ok: true, turnId: 'turn-c' });
    expect(toast(ADVANCED)).not.toBeInTheDocument();
    expect(toast('The queue advanced to Alice.')).toBeInTheDocument();
  });

  it('withdraws the toast once another chair has changed the speaker', () => {
    const page = advanceToBob();
    page.receive(meetingWith(floor('turn-c', ALICE)));
    expect(toast(ADVANCED)).not.toBeInTheDocument();
    // Even if the same turn comes back, as when that chair undoes it.
    page.receive(meetingWith(floor('turn-b')));
    expect(toast(ADVANCED)).not.toBeInTheDocument();
  });

  it('withdraws the toast once the agenda advances, even with the floor empty throughout', () => {
    const page = setUp(meetingWith(floor('turn-b')));
    page.advance();
    page.receive(meetingWith(floor(null)));
    page.ack({ ok: true, turnId: null });
    page.receive(meetingWith(floor(null, BOB, 'item-2')));
    expect(toast('Bob’s turn ended.')).not.toBeInTheDocument();
  });

  it('keeps the toast, with the time it had left, through other changes to the meeting', () => {
    const page = advanceToBob();
    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS - 1000));
    page.receive({ ...meetingWith(floor('turn-b')), title: 'Renamed' });
    expect(toast(ADVANCED)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(toast(ADVANCED)).not.toBeInTheDocument();
    page.receive({ ...meetingWith(floor('turn-b')), title: 'Renamed again' });
    expect(toast(ADVANCED)).not.toBeInTheDocument();
  });

  it('takes the toast away with the meeting page', () => {
    advanceToBob().leave();
    expect(toast(ADVANCED)).not.toBeInTheDocument();
  });
});
