import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import { followMeeting, MEETING_NOT_FOUND_ERROR } from '@tcq/shared';
import type { TypedSocket } from '../contexts/SocketContext.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useMeetingDispatch } from '../contexts/MeetingContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { noteSocketEvent } from '../lib/reportError.js';
import { retryDelay } from '../lib/retryDelay.js';
import { noteServerRevision } from '../lib/serverRevision.js';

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
  // Whether the page has the meeting to show, however out of date, which
  // outlasts a change of user.
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    // Connect to the server. In development, the Vite proxy forwards
    // /socket.io requests to the Express server, so no explicit URL is needed.
    // The MessagePack parser must match the server's choice — see
    // `packages/server/src/index.ts`.
    //
    // The meeting is named in the handshake, which Socket.IO repeats on every
    // automatic reconnection, and the server joins the socket to it before
    // handling any event. A page is therefore in its meeting, and is sent its
    // state, as soon as it is connected, with nothing more to send and no time
    // in which the server would drop what it sends.
    const socket: TypedSocket = io({
      // Only the first of these is tried (see `connect_error` below).
      transports: ['websocket', 'polling'],
      parser: msgpackParser,
      auth: { meetingId },
    });

    // The socket only exists once this effect has run, so handing it to the
    // caller has to happen here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSocket(socket);

    // Nearly everything that happens in a meeting is a message, so their names
    // say what led to an error. What they carry is people's own words, which
    // mustn't go any further.
    socket.onAny((name: string) => noteSocketEvent('received', name));
    socket.onAnyOutgoing((name: string) => noteSocketEvent('sent', name));

    // Until the server has sent the meeting again, a page that reconnects shows
    // it as it was when the connection went. So it isn't connected, and can't
    // be used, until then. One that has yet to load has nothing to use, and only
    // says what it is waiting for.
    let isCurrent = false;
    const updateConnected = () =>
      dispatch({ type: 'setConnected', connected: socket.connected && (isCurrent || !hasLoadedRef.current) });
    socket.on('connect', updateConnected);

    // Socket.IO keeps what is emitted without a connection, and sends it all
    // once there is one, by when the meeting may have moved on, and whoever
    // pressed the button may have given up on it, or pressed it again. The
    // controls can't be used without a connection (see `useDisconnectedReason`),
    // and this drops whatever is emitted even so, as by a press in the moment
    // before the page has heard that the connection has gone.
    //
    // It is dropped as the connection goes, so that a form waiting for the
    // answer to a message that was never sent is told at once that none will
    // come, and again as the manager opens the next connection, since by the
    // time that `connect` fires, Socket.IO has sent it.
    const dropUnsent = () => {
      socket.sendBuffer = [];
    };
    socket.on('disconnect', dropUnsent);
    socket.io.on('open', dropUnsent);

    // Some networks block WebSockets, by turning them away or by never
    // answering. So once an attempt has failed, connect by long-polling, from
    // which Socket.IO moves up to a WebSocket if one works after all, as it
    // does when the server was only restarting.
    socket.on('connect_error', () => {
      socket.io.opts.transports = ['polling', 'websocket'];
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
      isCurrent = false;
      updateConnected();
      if (reason !== 'io server disconnect') return;
      // What this page has is now out of date, and an error is about whether
      // it may have the meeting at all, as when the page was loading.
      follower.reset();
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
    // to restore it; a socket that did drop stays disconnected, and reconnects
    // automatically, firing `connect`.
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', updateConnected);

    // The server sends the full meeting state on joining, on automatic
    // reconnection, and when a change has gone missing, and otherwise only
    // the changes. `follower.version` is up to date as soon as each arrives,
    // whereas the version in React's state waits for a render.
    const follower = followMeeting(socket, (update) => {
      dispatch(update);
      if (update.type !== 'state') return;
      closures = 0;
      hasLoadedRef.current = isCurrent = true;
      updateConnected();
    });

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
    //  - Before any `state`, or since the server closed the connection: a
    //    join failure like "Meeting not found". Dispatch to context so the
    //    page shows its full-page error fallback rather than a toast that
    //    vanishes. That one always goes there, as the meeting can also have
    //    been deleted while a connection was lost.
    //  - After the meeting is loaded: a non-fatal validation error (e.g. "The
    //    queue is closed", "Only chairs can…"). Surface it as a transient toast.
    socket.on('error', (message) => {
      if (follower.version === null || message === MEETING_NOT_FOUND_ERROR) {
        dispatch({ type: 'setError', error: message });
      } else {
        showToast({ message, variant: 'error' });
      }
    });

    return () => {
      clearTimeout(reconnectTimer);
      follower.stop();
      socket.io.off('open', dropUnsent);
      socket.disconnect();
      setSocket(null);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', updateConnected);
    };
  }, [meetingId, dispatch, showToast, refreshUser, userKey]);

  return socket;
}
