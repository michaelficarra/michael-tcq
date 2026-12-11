// One virtual TCQ participant for the load harness: a client from
// `scripts/lib/meetingClient.mjs`, with everything about its connection
// recorded as metrics, and a small API that the scenarios drive.
//
// One virtualClient ≈ one tab in a browser. The harness spawns N of them.

import { joinMeeting } from '../lib/meetingClient.mjs';

// Probe topic format: `probe-<counter>-<emitMs>`. Plain ASCII so the
// inline-markdown validator on the server accepts it as-is.
export const PROBE_PREFIX = 'probe-';

/**
 * Spawn one virtual participant. Resolves once they have the meeting, so the
 * caller can immediately start driving the scenario without racing the join.
 */
export async function createVirtualClient({ serverUrl, username, meetingId, metrics, label = username }) {
  const startedAt = performance.now();
  let signedInAt;
  const { socket, getState, close } = await joinMeeting(serverUrl, meetingId, username, {
    onSocket(socket) {
      signedInAt = performance.now();
      record(socket, label, metrics);
    },
  });
  metrics.write('client_ready', {
    label,
    username,
    authMs: signedInAt - startedAt,
    joinMs: performance.now() - startedAt,
  });

  return {
    /** Read the live local replica. Don't mutate it. */
    getState,
    /** Untyped passthrough to socket.emit for scenarios. */
    emit: (...args) => socket.emit(...args),
    /** Drop the connection cleanly. */
    disconnect: close,
    /** Force a disconnect+reconnect cycle, after which the server sends the whole meeting again. */
    bounce: () => {
      socket.disconnect();
      // Brief gap so the server registers the disconnect before the
      // client races back.
      setTimeout(() => socket.connect(), 100);
    },
  };
}

/** Record whatever goes wrong on `socket`, and how long each latency probe took to reach it. */
function record(socket, label, metrics) {
  const recordError = (kind, message) => metrics.write('client_error', { label, kind, message: String(message) });
  socket.on('connect_error', (err) => recordError('connect_error', err.message));
  socket.on('error', (message) => recordError('server_error', message));
  socket.on('disconnect', (reason) => metrics.write('disconnect', { label, reason }));
  socket.io.on('reconnect', () => metrics.write('reconnect', { label }));
  // The client asks for this when it finds that it has missed a change.
  socket.onAnyOutgoing((event) => {
    if (event === 'state:resync') metrics.write('resync_request', { label });
  });

  socket.on('queue:added', ({ entry }) => {
    if (!entry.topic.startsWith(PROBE_PREFIX)) return;
    const [, counter, emitMs] = entry.topic.split('-');
    metrics.write('probe', { label, counter, rttMs: Date.now() - Number(emitMs) });
  });
}
