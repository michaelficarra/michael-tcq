/**
 * Tests for `useSocketConnection` — the React hook that owns the
 * client's Socket.IO connection, dispatches state into MeetingContext,
 * and runs the gap-detect / resync logic.
 *
 * The Phase B–D server tests verify a *surrogate* of this logic —
 * structurally identical, but a separate implementation. These tests
 * cover the production hook directly, including the React-specific
 * concerns the surrogate doesn't simulate:
 *
 *   - The version cursor lives in a `useRef`, not state, so back-to-back
 *     deltas in the same JS turn each see the up-to-date cursor before
 *     the next one runs (a `useState`-based mirror would gap-detect on
 *     v2 because the listener would still see the previous render's
 *     `lastSeen`).
 *   - Connection lifecycle: `connect`, `disconnect`, browser
 *     `offline` / `online`, `userKey`-driven socket rebuild, useEffect
 *     cleanup on unmount.
 *
 * The mock socket lives in `../test/mockSocket.ts`. `vi.mock('socket.io-client')`
 * swaps out the real `io()` factory for a vitest-controlled stub so each
 * `useSocketConnection` mount picks up a fresh harness we can drive.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, screen } from '@testing-library/react';
import { io } from 'socket.io-client';
import { MEETING_NOT_FOUND_ERROR, type ServerToClientEvents } from '@tcq/shared';
import { createMockSocket, type MockSocketHarness } from '../test/mockSocket.js';
import { MeetingProvider, useMeetingState } from '../contexts/MeetingContext.js';
import { ToastProvider } from '../contexts/ToastContext.js';
import { useSocketConnection } from './useSocketConnection.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { __resetServerRevisionForTests } from '../lib/serverRevision.js';
import * as reportError from '../lib/reportError.js';

// `socket.io-client` is mocked so we can intercept every `io()` call
// the hook makes. The factory needs to be a vi.fn so individual tests
// can inspect call counts / args.
vi.mock('socket.io-client', () => ({
  io: vi.fn(),
}));

// The hook also imports `socket.io-msgpack-parser` and passes it as an
// option to `io()`. The mocked io ignores its options, but stubbing
// the import avoids loading the real parser (which has a transitive
// dependency on Node Buffer that's awkward in jsdom).
vi.mock('socket.io-msgpack-parser', () => ({ default: {} }));

const refreshUser = vi.fn(async () => {});
vi.mock('../contexts/AuthContext.js', () => ({ useAuth: () => ({ refreshUser }) }));

const ioMock = vi.mocked(io);

let harnesses: MockSocketHarness[];

beforeEach(() => {
  __resetServerRevisionForTests();
  refreshUser.mockClear();
  harnesses = [];
  ioMock.mockReset();
  ioMock.mockImplementation(() => {
    const h = createMockSocket();
    harnesses.push(h);
    return h.socket;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Render the hook inside a real `MeetingProvider`, with a thin reader
 * that exposes the current state alongside the hook's return value.
 * Tests use the returned `result` to read state and `rerender` to
 * change props (e.g. the userKey swap test).
 */
interface HookProps {
  meetingId: string;
  userKey: string | null;
}

function renderHookInProvider(initialProps: HookProps = { meetingId: 'test-meeting', userKey: 'github:1' }) {
  return renderHook(
    ({ meetingId, userKey }: HookProps) => {
      const socket = useSocketConnection(meetingId, userKey);
      const state = useMeetingState();
      return { socket, state };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ToastProvider>
          <MeetingProvider>{children}</MeetingProvider>
        </ToastProvider>
      ),
      initialProps,
    },
  );
}

/** Convenience: build a queue:closedChanged delta payload. */
function closedDelta(version: number, closed = true) {
  return { version, closed };
}

// ---------------------------------------------------------------------------
// Delta handling (H.1 – H.6)
// ---------------------------------------------------------------------------

describe('useSocketConnection — delta handling', () => {
  it('H.1: dispatches an in-order delta and advances the cursor', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    // The hook attaches its listeners synchronously inside useEffect,
    // so by the time renderHook returns, `state` and the per-delta
    // listeners are wired up. Bootstrap the cursor with a `state`
    // event then deliver an in-order delta.
    act(() => {
      h.deliver('state', makeMeeting());
      h.deliver('queue:closedChanged', closedDelta(1, true));
    });

    expect(result.current.state.meeting?.operational.version ?? null).toBe(1);
    expect(result.current.state.meeting?.queue.closed).toBe(true);
    // No gap was seen, so no resync should have been requested.
    expect(h.emitted.find((e) => e.event === 'state:resync')).toBeUndefined();
  });

  it('H.2: a forward gap emits state:resync and does not dispatch', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    act(() => {
      h.deliver('state', makeMeeting());
    });
    expect(result.current.state.meeting?.operational.version ?? null).toBe(0);
    expect(result.current.state.meeting?.queue.closed).toBe(false);

    act(() => {
      // Skip v1, v2 — deliver v3 directly. Cursor was 0, expected 1,
      // got 3 → gap.
      h.deliver('queue:closedChanged', closedDelta(3, true));
    });

    // Reducer should NOT have applied the delta.
    expect(result.current.state.meeting?.operational.version ?? null).toBe(0);
    expect(result.current.state.meeting?.queue.closed).toBe(false);
    // Hook should have asked for a fresh state.
    const resyncs = h.emitted.filter((e) => e.event === 'state:resync');
    expect(resyncs).toHaveLength(1);
  });

  it('asks for the state once per gap, and again only if it doesn’t arrive', () => {
    vi.useFakeTimers();
    try {
      renderHookInProvider();
      const h = harnesses[0];
      const resyncs = () => h.emitted.filter((e) => e.event === 'state:resync').length;
      act(() => h.deliver('state', makeMeeting()));

      // Everything that happens before the state arrives is past the gap too.
      act(() => {
        for (let version = 3; version < 13; version++) h.deliver('queue:closedChanged', closedDelta(version, true));
      });
      expect(resyncs()).toBe(1);

      // The server may have refused the request, as by its limit on events.
      act(() => vi.advanceTimersByTime(5000));
      expect(resyncs()).toBe(2);

      const { operational, ...meeting } = makeMeeting();
      act(() => h.deliver('state', { ...meeting, operational: { ...operational, version: 12 } }));
      act(() => vi.advanceTimersByTime(60_000));
      expect(resyncs()).toBe(2);

      act(() => h.deliver('queue:closedChanged', closedDelta(14, true)));
      expect(resyncs()).toBe(3);

      // Reconnecting brings the state without being asked.
      act(() => h.deliver('disconnect', 'transport close'));
      act(() => vi.advanceTimersByTime(60_000));
      expect(resyncs()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('H.3: a late / duplicate delta is silently dropped', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    act(() => {
      // Bootstrap at v5 — anything <= 5 is now stale.
      h.deliver('state', makeMeeting({ operational: { version: 5 } }));
    });
    expect(result.current.state.meeting?.operational.version ?? null).toBe(5);

    const emittedBefore = h.emitted.length;
    act(() => {
      h.deliver('queue:closedChanged', closedDelta(3, true));
    });

    // No state change, no resync — just dropped.
    expect(result.current.state.meeting?.operational.version ?? null).toBe(5);
    expect(result.current.state.meeting?.queue.closed).toBe(false);
    expect(h.emitted.length).toBe(emittedBefore);
  });

  it('H.4: a state event re-seeds the cursor synchronously', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    // Single act: state event then a delta in the same JS turn. If
    // the cursor weren't reseeded synchronously inside the state
    // listener (e.g. if it lived in React state instead of a ref),
    // the delta listener would still see lastSeen = null and either
    // drop the delta or gap-detect.
    act(() => {
      h.deliver('state', makeMeeting({ operational: { version: 5 } }));
      h.deliver('queue:closedChanged', closedDelta(6, true));
    });

    expect(result.current.state.meeting?.operational.version ?? null).toBe(6);
    expect(result.current.state.meeting?.queue.closed).toBe(true);
    expect(h.emitted.find((e) => e.event === 'state:resync')).toBeUndefined();
  });

  it('H.5: a delta arriving before any bootstrap state is dropped silently', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    const emittedBefore = h.emitted.length;
    act(() => {
      h.deliver('queue:closedChanged', closedDelta(1, true));
    });

    // No state has loaded, so the delta has no version cursor to
    // reconcile against. The hook's `if (lastSeen === null) return;`
    // skips both the dispatch AND the resync emit.
    expect(result.current.state.meeting?.operational.version ?? null).toBeNull();
    expect(result.current.state.meeting).toBeNull();
    expect(h.emitted.length).toBe(emittedBefore);
  });

  it('H.6: back-to-back in-order deltas in the same turn all advance the cursor', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    act(() => {
      h.deliver('state', makeMeeting());
      // Three deltas, all in the same synchronous block. The ref-based
      // cursor must advance synchronously inside each listener call so
      // the next delta sees the new `lastSeen`. A state-based mirror
      // would still see lastSeen=0 on v2 and v3 and gap-detect both.
      h.deliver('queue:closedChanged', closedDelta(1, true));
      h.deliver('queue:closedChanged', closedDelta(2, false));
      h.deliver('queue:closedChanged', closedDelta(3, true));
    });

    expect(result.current.state.meeting?.operational.version ?? null).toBe(3);
    expect(result.current.state.meeting?.queue.closed).toBe(true);
    expect(h.emitted.find((e) => e.event === 'state:resync')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Connection lifecycle (H.7 – H.10)
// ---------------------------------------------------------------------------

describe('useSocketConnection — connection lifecycle', () => {
  it('H.7: names the meeting in the handshake; connect and disconnect flip setConnected', () => {
    const { result } = renderHookInProvider({ meetingId: 'meeting-xyz', userKey: 'github:1' });
    const h = harnesses[0];

    // Socket.IO sends `auth` in the handshake of every connection, its
    // automatic reconnections included, and the server joins the socket to
    // that meeting before handling anything the socket emits.
    expect(ioMock).toHaveBeenCalledWith(expect.objectContaining({ auth: { meetingId: 'meeting-xyz' } }));
    expect(result.current.state.connected).toBe(false);

    act(() => {
      h.simulateConnect();
    });
    expect(result.current.state.connected).toBe(true);

    act(() => {
      h.simulateDisconnect();
    });
    expect(result.current.state.connected).toBe(false);

    act(() => {
      h.simulateConnect();
    });
    expect(result.current.state.connected).toBe(true);
    // A `join` would make the server rejoin the meeting, and send its state
    // again.
    expect(h.emitted.filter((e) => e.event === 'join')).toEqual([]);
  });

  it('H.7a: a page that had the meeting is connected again only once it has it as it is now', () => {
    const { result, rerender } = renderHookInProvider();
    const h = harnesses[0];
    const connected = () => result.current.state.connected;
    act(() => {
      h.simulateConnect();
      h.deliver('state', makeMeeting());
    });
    expect(connected()).toBe(true);

    // Whether the connection was lost, or the server closed it.
    for (const reason of ['transport close', 'io server disconnect']) {
      act(() => h.simulateDisconnect(reason));
      act(() => h.simulateConnect());
      expect(connected()).toBe(false);
      act(() => void window.dispatchEvent(new Event('online')));
      expect(connected()).toBe(false);
      act(() => h.deliver('state', makeMeeting()));
      expect(connected()).toBe(true);
    }

    // It still shows the meeting as its user is switched, which takes a new connection.
    rerender({ meetingId: 'test-meeting', userKey: 'github:2' });
    act(() => harnesses[1].simulateConnect());
    expect(connected()).toBe(false);
    act(() => harnesses[1].deliver('state', makeMeeting()));
    expect(connected()).toBe(true);
  });

  it('H.7b: what is waiting to be sent is dropped as the connection goes, and before it is back', () => {
    renderHookInProvider();
    const h = harnesses[0];
    const waiting = { type: 2, data: ['queue:setClosed', { closed: true }] } as (typeof h.socket.sendBuffer)[number];
    act(() => h.simulateConnect());

    // Sent just before the socket noticed that the connection had gone.
    h.socket.sendBuffer = [waiting];
    act(() => h.simulateDisconnect());
    expect(h.socket.sendBuffer).toEqual([]);

    // Sent while there was none. Socket.IO sends what is waiting ahead of its
    // `connect` event, so it must have gone by then.
    h.socket.sendBuffer = [waiting];
    act(() => h.simulateOpen());
    expect(h.socket.sendBuffer).toEqual([]);
  });

  it('H.8: unmount disconnects the socket and removes the window listeners it added', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderHookInProvider();
    const h = harnesses[0];
    /** The listeners for `online` and `offline` in the calls that `spy` saw. */
    const connectivity = (spy: typeof addSpy) =>
      spy.mock.calls
        .filter(([type]) => type === 'online' || type === 'offline')
        .map(([type, listener]) => [type, listener]);
    const added = connectivity(addSpy);
    expect(added.map(([type]) => type).sort()).toEqual(['offline', 'online']);

    expect(h.disconnected).toBe(false);

    unmount();

    expect(h.disconnected).toBe(true);
    expect(connectivity(removeSpy)).toEqual(expect.arrayContaining(added));
  });

  /** Every event the server sends to a meeting page, and whether this hook is what listens for it. */
  const SERVER_EVENTS: Record<keyof ServerToClientEvents, boolean> = {
    state: true,
    error: true,
    activeConnections: true,
    'server:revision': true,
    // `useMeetingLog` follows the log.
    'log:appended': false,
    'poll:requested': true,
    'poll:requestRemoved': true,
    'participant:joined': true,
    'chairs:updated': true,
    'meeting:titleSet': true,
    'agenda:added': true,
    'agenda:edited': true,
    'agenda:deleted': true,
    'agenda:reordered': true,
    'agenda:prologueSet': true,
    'agenda:epilogueSet': true,
    'agenda:advanced': true,
    'conclusion:edited': true,
    'queue:added': true,
    'queue:edited': true,
    'queue:removed': true,
    'queue:supported': true,
    'queue:reordered': true,
    'queue:closedChanged': true,
    'pointOfOrder:raised': true,
    'pointOfOrder:edited': true,
    'pointOfOrder:supported': true,
    'pointOfOrder:removed': true,
    'pointsOfOrder:visible': true,
    'speaker:advanced': true,
    'speaker:edited': true,
    'poll:started': true,
    'poll:stopped': true,
    'poll:reacted': true,
  };

  it.each(Object.entries(SERVER_EVENTS).filter(([, listens]) => listens))('listens for %s', (event) => {
    renderHookInProvider();
    expect(harnesses[0].listenerCount(event)).toBeGreaterThan(0);
  });

  it('shows an error that arrives once the meeting has loaded as a toast, keeping the meeting', () => {
    const { result } = renderHookInProvider();
    act(() => {
      harnesses[0].deliver('state', makeMeeting());
      harnesses[0].deliver('error', 'The queue is closed.');
    });

    expect(screen.getByText('The queue is closed.')).toBeInTheDocument();
    expect(result.current.state).toMatchObject({ error: null, meeting: expect.anything() });
  });

  it('shows on the whole page that the meeting was deleted while the connection was lost', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];
    act(() => {
      h.simulateConnect();
      h.deliver('state', makeMeeting());
      h.simulateDisconnect();
      h.simulateConnect();
      h.deliver('error', MEETING_NOT_FOUND_ERROR);
    });
    expect(result.current.state.error).toBe(MEETING_NOT_FOUND_ERROR);
  });

  it('H.9: changing userKey tears down the existing socket and creates a new one', () => {
    const { rerender } = renderHookInProvider({ meetingId: 'meeting', userKey: 'github:1' });
    expect(harnesses).toHaveLength(1);
    const first = harnesses[0];
    expect(first.disconnected).toBe(false);

    rerender({ meetingId: 'meeting', userKey: 'github:2' });

    // The old socket was torn down and a fresh one created. Both
    // observable through the harness queue and the io() call count.
    expect(first.disconnected).toBe(true);
    expect(harnesses).toHaveLength(2);
    expect(harnesses[1].disconnected).toBe(false);
    expect(ioMock).toHaveBeenCalledTimes(2);
  });

  it('H.10b: the page is outdated once it reconnects to a server with another revision', () => {
    const { result } = renderHookInProvider();
    const reportRevision = (revision: string | null) =>
      act(() => harnesses.at(-1)!.deliver('server:revision', { revision }));

    reportRevision('abc-1');
    // Reconnecting to the same server changes nothing.
    reportRevision('abc-1');
    expect(result.current.state.outdated).toBe(false);

    reportRevision('abc-2');
    expect(result.current.state.outdated).toBe(true);
  });

  it('H.10c: the page stays outdated, without a reload, when another meeting is opened', () => {
    const first = renderHookInProvider();
    act(() => harnesses[0].deliver('server:revision', { revision: 'abc-1' }));
    first.unmount();

    const second = renderHookInProvider({ meetingId: 'another-meeting', userKey: 'github:1' });
    act(() => harnesses.at(-1)!.deliver('server:revision', { revision: 'abc-2' }));
    expect(second.result.current.state.outdated).toBe(true);
  });

  it('H.10d: the page is never outdated while the server reports no revision', () => {
    const { result } = renderHookInProvider();
    act(() => harnesses[0].deliver('server:revision', { revision: null }));
    act(() => harnesses[0].deliver('server:revision', { revision: 'abc-1' }));
    act(() => harnesses[0].deliver('server:revision', { revision: null }));
    expect(result.current.state.outdated).toBe(false);
  });

  describe('when the server closes the connection itself', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    /** A hook that had loaded its meeting when the server closed its connection. */
    function closedByServer() {
      const { result, unmount } = renderHookInProvider();
      const h = harnesses[0];
      act(() => {
        h.simulateConnect();
        h.deliver('state', makeMeeting());
        h.simulateDisconnect('io server disconnect');
      });
      return { result, unmount, h };
    }

    it('connects again, less and less often, as Socket.IO leaves that to the page', () => {
      const { result, h } = closedByServer();
      expect(result.current.state.connected).toBe(false);
      expect(h.connectCalls).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(h.connectCalls).toBe(1);

      act(() => h.simulateDisconnect('io server disconnect'));
      vi.advanceTimersByTime(1000);
      expect(h.connectCalls).toBe(1);
      vi.advanceTimersByTime(1000);
      expect(h.connectCalls).toBe(2);
    });

    it('asks who is signed in, as it may be nobody', () => {
      closedByServer();
      expect(refreshUser).toHaveBeenCalledTimes(1);
    });

    it('shows on the whole page why it isn’t let back in, until it is', () => {
      const { result, h } = closedByServer();
      act(() => {
        h.simulateConnect();
        h.deliver('error', MEETING_NOT_FOUND_ERROR);
      });
      expect(result.current.state.error).toBe(MEETING_NOT_FOUND_ERROR);

      act(() => h.deliver('state', makeMeeting()));
      expect(result.current.state.error).toBeNull();
    });

    it('stops trying once the page is left', () => {
      const { unmount, h } = closedByServer();
      unmount();
      vi.advanceTimersByTime(60_000);
      expect(h.connectCalls).toBe(0);
    });

    it('leaves reconnecting after a lost connection to Socket.IO', () => {
      renderHookInProvider();
      act(() => harnesses[0].simulateDisconnect());
      vi.advanceTimersByTime(60_000);
      expect(harnesses[0].connectCalls).toBe(0);
      expect(refreshUser).not.toHaveBeenCalled();
    });
  });

  it('H.10: a browser offline event dispatches setConnected:false ahead of the WS detecting', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];

    // Establish a connected state first so the offline → connected
    // transition is meaningful.
    act(() => {
      h.simulateConnect();
    });
    expect(result.current.state.connected).toBe(true);

    // Fire the browser-level event without touching the socket. The
    // hook listens for window.offline so it can update the indicator
    // before Socket.IO's ping timeout (typically a few seconds)
    // detects the dropped connection.
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current.state.connected).toBe(false);
    // The mock socket was not disconnected by this — only the
    // `connected` reducer flag was flipped.
    expect(h.disconnected).toBe(false);
  });

  // A short network drop can fire `offline` and `online` without the
  // WebSocket ever closing, so Socket.IO never fires `connect` again.
  it('H.10c: a browser online event restores setConnected:true if the socket survived', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];
    act(() => {
      h.simulateConnect();
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current.state.connected).toBe(false);

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.state.connected).toBe(true);
  });

  it('H.10d: a browser online event leaves a dropped socket disconnected until it reconnects', () => {
    const { result } = renderHookInProvider();
    const h = harnesses[0];
    act(() => {
      h.simulateConnect();
      window.dispatchEvent(new Event('offline'));
      h.simulateDisconnect();
    });

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.state.connected).toBe(false);

    act(() => {
      h.simulateConnect();
    });
    expect(result.current.state.connected).toBe(true);
  });

  it('H.11: returns the socket it creates to a caller that reads nothing else', () => {
    // A caller that only provides the socket (and so re-renders for no
    // other reason) must still be handed it once the mount effect creates it.
    const { result } = renderHook(() => useSocketConnection('test-meeting', 'github:1'), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ToastProvider>
          <MeetingProvider>{children}</MeetingProvider>
        </ToastProvider>
      ),
    });
    expect(result.current).toBe(harnesses[0].socket);
  });

  it('H.12: notes the name of every event sent and received, and nothing that it says', () => {
    const note = vi.spyOn(reportError, 'noteSocketEvent').mockImplementation(() => {});
    renderHookInProvider();
    const h = harnesses[0];
    act(() => {
      h.simulateConnect();
      h.deliver('activeConnections', 3);
      h.socket.emit('queue:remove', { id: 'q1' });
    });
    expect(note.mock.calls).toEqual([
      ['received', 'activeConnections'],
      ['sent', 'queue:remove'],
    ]);
  });
});
