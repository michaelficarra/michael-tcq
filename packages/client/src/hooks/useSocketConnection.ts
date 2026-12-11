import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { TypedSocket } from '../contexts/SocketContext.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useMeetingDispatch, type MeetingAction } from '../contexts/MeetingContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { retryDelay } from '../lib/retryDelay.js';
import { noteServerRevision } from '../lib/serverRevision.js';

/**
 * Discriminated-action types that mirror the server's delta event names.
 * Listed here so the gap-detection wiring stays declarative.
 */
const DELTA_EVENT_TYPES = [
  'chairs:updated',
  'meeting:titleSet',
  'agenda:added',
  'agenda:edited',
  'agenda:deleted',
  'agenda:reordered',
  'agenda:prologueSet',
  'agenda:epilogueSet',
  'queue:added',
  'queue:edited',
  'queue:removed',
  'queue:supported',
  'queue:reordered',
  'queue:closedChanged',
  'speaker:advanced',
  'agenda:advanced',
  'poll:started',
  'poll:stopped',
  'poll:reacted',
] as const satisfies readonly Extract<MeetingAction, { delta: unknown }>['type'][];

/** How long to wait for a `state` that was asked for before asking again. */
const RESYNC_RETRY_MS = 5000;

/**
 * Connect to the server via Socket.IO, join a meeting room, and dispatch
 * state updates into MeetingContext.
 *
 * Returns the socket instance (or null until the mount effect creates it)
 * so it can be provided to SocketContext for use by other components. It is
 * held in state, so the caller re-renders with it once it exists.
 *
 * The socket connects on mount and disconnects on unmount. When the server
 * emits a `state` event, the full meeting state is dispatched to the reducer.
 *
 * `userKey` is included in the dependency array so that a cross-tab auth
 * change (handled in AuthContext) tears down the existing socket and opens
 * a fresh one. WebSocket auth is captured at handshake from the session
 * cookie, so a soft identity swap requires a reconnect for the server-side
 * socket to bind to the new user.
 */
export function useSocketConnection(meetingId: string, userKey: string | null): TypedSocket | null {
  const dispatch = useMeetingDispatch();
  const { showToast } = useToast();
  const { refreshUser } = useAuth();
  const [socket, setSocket] = useState<TypedSocket | null>(null);
  // The version cursor lives in a ref rather than React state so the
  // socket listeners can both read it and *write* it synchronously. If
  // we mirrored `lastSeenVersion` from context via a useEffect, deltas
  // arriving in the same JS turn as the bootstrap `state` event (very
  // common on localhost) would see a stale ref — the effect doesn't run
  // until after React commits the dispatch, but the next listener fires
  // immediately when its frame is decoded. Owning the cursor in the ref
  // avoids that race entirely. The reducer still tracks lastSeenVersion
  // in state so other components can read it, but the cursor used for
  // gap detection is what's in this ref.
  const lastSeenVersionRef = useRef<number | null>(null);

  useEffect(() => {
    // Connect to the server. In development, the Vite proxy forwards
    // /socket.io requests to the Express server, so no explicit URL is needed.
    // The MessagePack parser must match the server's choice — see
    // `packages/server/src/index.ts`.
    //
    // The meeting is named in the handshake, which Socket.IO repeats on every
    // automatic reconnection, and the server joins the socket to it before
    // handling any event. Joining by an event sent on `connect` instead would
    // lose whatever was emitted while (re)connecting: Socket.IO buffers those
    // emits and sends them ahead of the `connect` event, and the server drops
    // events from a socket that is in no meeting.
    const socket: TypedSocket = io({
      transports: ['websocket', 'polling'],
      parser: msgpackParser,
      auth: { meetingId },
    });

    // The socket only exists once this effect has run, so handing it to the
    // caller has to happen here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSocket(socket);

    socket.on('connect', () => {
      dispatch({ type: 'setConnected', connected: true });
    });

    // How many times in a row the server has closed the connection.
    let closures = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    // Socket.IO reconnects by itself when the connection is lost, but not when
    // the server closed it, as it does when nobody is signed in any more, when
    // the user has too many connections, and when an admin deletes the meeting.
    // So find out whether anybody is signed in, and connect again, which tells
    // us whether the meeting is still there.
    socket.on('disconnect', (reason) => {
      dispatch({ type: 'setConnected', connected: false });
      // Joining again brings the state by itself.
      stopAwaitingState();
      if (reason !== 'io server disconnect') return;
      // What this page has is now out of date, and an error is about whether
      // it may have the meeting at all, as when the page was loading.
      lastSeenVersionRef.current = null;
      void refreshUser();
      closures++;
      reconnectTimer = setTimeout(() => socket.connect(), retryDelay(closures));
    });

    // Detect network loss immediately via the browser's offline event,
    // rather than waiting for Socket.IO's ping timeout.
    function handleOffline() {
      dispatch({ type: 'setConnected', connected: false });
    }
    // Back online, the status follows the socket again. A short drop can
    // leave the WebSocket open, and then Socket.IO never fires `connect`
    // to restore it; a socket that did drop stays disconnected here, and
    // reconnects automatically, firing `connect`.
    function handleOnline() {
      dispatch({ type: 'setConnected', connected: socket.connected });
    }
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    // Set while a `state` that this page asked for is on its way.
    let resyncTimer: ReturnType<typeof setTimeout> | undefined;

    /** Ask for a fresh `state`, again and again until one arrives, as the server may refuse a request. */
    function requestState() {
      socket.emit('state:resync');
      resyncTimer = setTimeout(requestState, RESYNC_RETRY_MS);
    }

    function stopAwaitingState() {
      clearTimeout(resyncTimer);
      resyncTimer = undefined;
    }

    // The server sends the full meeting state on initial join, on
    // automatic reconnect, and in response to a `state:resync` request.
    // The bootstrap payload's `operational.version` reseeds the local
    // version cursor used for gap detection on subsequent deltas.
    socket.on('state', (meeting) => {
      // Reseed synchronously so any delta decoded in the same JS turn
      // as this state event sees the up-to-date cursor.
      lastSeenVersionRef.current = meeting.operational.version;
      stopAwaitingState();
      closures = 0;
      dispatch({ type: 'state', meeting });
    });

    // Wire up a gap-detecting listener for each typed delta event.
    // Each listener:
    //  - Drops the delta if no bootstrap `state` has arrived yet.
    //  - Applies the delta if `version === lastSeen + 1`, advancing the
    //    cursor *synchronously* so a back-to-back delta in the same
    //    turn sees the new cursor before its own check runs.
    //  - On a forward gap (`version > lastSeen + 1`), drops the delta
    //    and asks the server for a fresh `state` snapshot, unless it is
    //    waiting for one already — the replayed snapshot reseeds the
    //    cursor and resumes streaming.
    //  - Drops late or duplicate deltas silently.
    for (const eventType of DELTA_EVENT_TYPES) {
      socket.on(eventType, (delta: { version: number }) => {
        const lastSeen = lastSeenVersionRef.current;
        if (lastSeen === null) return;
        const expected = lastSeen + 1;
        if (delta.version === expected) {
          lastSeenVersionRef.current = delta.version;
          dispatch({ type: eventType, delta } as MeetingAction);
          return;
        }
        if (delta.version > expected && resyncTimer === undefined) requestState();
      });
    }

    // Unversioned, audience-scoped poll-request events. The server only
    // sends these to chairs and to the requester, so they sit outside the
    // version sequence (see `PollRequestedEvent`).
    socket.on('poll:requested', (event) => dispatch({ type: 'pollRequested', event }));
    socket.on('poll:requestRemoved', (event) => dispatch({ type: 'pollRequestRemoved', event }));

    // The server broadcasts the current socket-connection count for
    // this meeting after each join/disconnect so the connection status
    // can show it.
    socket.on('activeConnections', (count) => {
      dispatch({ type: 'setActiveConnections', count });
    });

    // The server reports its revision on every join, so once a redeploy
    // has restarted it, reconnecting shows that this page is from before.
    socket.on('server:revision', ({ revision }) => {
      if (noteServerRevision(revision)) dispatch({ type: 'setOutdated' });
    });

    // Server-side errors split by whether a meeting has loaded yet:
    //  - Before any bootstrap `state`, or since the server closed the
    //    connection (cursor null): a join failure like "Meeting not found".
    //    Dispatch to context so the page shows its full-page error fallback
    //    rather than a toast that vanishes.
    //  - After the meeting is loaded: a non-fatal validation error (e.g. "The
    //    queue is closed", "Only chairs can…"). Surface it as a transient toast.
    socket.on('error', (message) => {
      if (lastSeenVersionRef.current === null) {
        dispatch({ type: 'setError', error: message });
      } else {
        showToast({ message, variant: 'error' });
      }
    });

    return () => {
      clearTimeout(reconnectTimer);
      stopAwaitingState();
      socket.disconnect();
      setSocket(null);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [meetingId, dispatch, showToast, refreshUser, userKey]);

  return socket;
}
