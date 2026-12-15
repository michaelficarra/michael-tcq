// Takes part in meetings as a TCQ client, for the scripts that need people in
// them: the demo seed, the screenshots, and the load test. Pure Node.
//
// `joinMeeting` signs somebody in and joins them to a meeting as the app does,
// and keeps their copy of it up to date with the app's own code
// (`followMeeting` and `applyDelta` in @tcq/shared). `act` then does things
// in it, one at a time:
//
//   const meetingId = await createMeeting(serverUrl, { chairs: ['alice'] });
//   const alice = await joinMeeting(serverUrl, meetingId, 'alice');
//   const { entry } = await alice.act('agenda:add', { name: 'Welcome', presenters: [] }, 'agenda:added');
//   alice.close();
//
// The server must be using mock sign-in, as it does in development, so that
// anybody can be signed in by their username alone.

import { io } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import { applyDelta, applyPollRequested, applyPollRequestRemoved, eventCost, followMeeting } from '@tcq/shared';

/**
 * What applies the events about pending poll requests, which are sent only to
 * chairs and to whoever made the request, and so aren't changes that
 * `followMeeting` can number.
 */
const POLL_REQUEST_EVENTS = {
  'poll:requested': applyPollRequested,
  'poll:requestRemoved': applyPollRequestRemoved,
};

/** How long to wait for something to happen before giving up, in ms. */
const PATIENCE_MS = 30_000;

/** Throw if the server isn't running, saying that `command` starts it. */
export async function assertServerRunning(serverUrl, command = 'npm run dev') {
  try {
    const res = await fetch(`${serverUrl}/api/health`);
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw new Error(`Server is not running at ${serverUrl}: ${err.message}. Start it with: ${command}`, {
      cause: err,
    });
  }
}

/** POST `body` to the server as JSON, and return the response if it was accepted. */
async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${url}: ${res.status} ${await res.text()}`);
  return res;
}

/** Sign `username` in, and return the `cookie` request header that carries their session. */
export async function signIn(serverUrl, username) {
  const res = await post(`${serverUrl}/api/dev/switch-user`, { username });
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

/** Create a meeting, whose `chairs` are usernames, and return its ID. Its title is optional. */
export async function createMeeting(serverUrl, { chairs, title }) {
  const res = await post(`${serverUrl}/api/meetings`, { chairs: chairs.map((handle) => ({ handle })), title });
  return (await res.json()).id;
}

// The server refuses more than 40 events from a user in any 10 seconds
// (`RATE_LIMITS.socketEvents` in packages/server/src/rateLimit.ts), which a
// script building a large meeting soon reaches. A long one counts as several
// (`eventCost`). The margin covers the time between sending an event and the
// server counting it.
const EVENT_LIMIT = 36;
const EVENT_WINDOW_MS = 10_000;

/**
 * When each user's events in the last `EVENT_WINDOW_MS` were sent, oldest
 * first, by username. One that counts as several is here as many times.
 */
const sentTimes = new Map();

/** Wait until `username` may send an event with this payload, and count it as sent. */
async function paceEvent(username, payload) {
  if (!sentTimes.has(username)) sentTimes.set(username, []);
  const times = sentTimes.get(username);
  const cost = eventCost(payload);
  for (;;) {
    while (times.length > 0 && times[0] <= Date.now() - EVENT_WINDOW_MS) times.shift();
    if (times.length + cost <= EVENT_LIMIT) break;
    await new Promise((resolve) => setTimeout(resolve, times[0] + EVENT_WINDOW_MS - Date.now()));
  }
  times.push(...Array(cost).fill(Date.now()));
}

/**
 * Sign `username` in and join them to a meeting. Resolves once they have it,
 * and rejects if they can't. The options are:
 *  - `cookie`: the `cookie` request header of somebody who has signed in
 *    already, instead of signing in here.
 *  - `transports`: how to connect, as Socket.IO names the ways: by WebSocket,
 *    unless told otherwise.
 *  - `onSocket`: given the Socket.IO socket before anything has arrived on it,
 *    to listen for whatever else the caller needs.
 *
 * The client returned has:
 *  - `getState()`: the meeting as it is now.
 *  - `act(event, payload, change)`: send `event`, and wait for the event named
 *    `change` that the server sends everyone as a result. Resolves with what
 *    that carried, and rejects with the server's reason if it refuses.
 *  - `next(event)`: what the next such event carries, whoever causes it.
 *  - `close()`: leave.
 *  - `username`, `serverUrl`, `meetingId`, and the `socket` itself.
 */
export async function joinMeeting(serverUrl, meetingId, username, options = {}) {
  const { cookie = await signIn(serverUrl, username), transports = ['websocket'], onSocket } = options;
  const socket = io(serverUrl, {
    transports,
    extraHeaders: { cookie },
    // This and `auth` must match the app's (see `useSocketConnection`).
    parser: msgpackParser,
    auth: { meetingId },
  });
  onSocket?.(socket);

  let state = null;
  followMeeting(socket, (update) => {
    state = update.type === 'state' ? update.meeting : applyDelta(state, update);
  });
  for (const [event, apply] of Object.entries(POLL_REQUEST_EVENTS)) {
    socket.on(event, (payload) => {
      if (state) state = apply(state, payload);
    });
  }

  /**
   * Resolve with what the next `event` carries. `start`, if given, does
   * whatever should cause it. Its argument is called with the reason if that
   * was refused, as by any `error` in the meantime.
   */
  function waitFor(event, start) {
    return new Promise((resolve, reject) => {
      const finish = (settle) => (value) => {
        clearTimeout(timer);
        socket.off(event, onEvent);
        socket.off('error', onRefused);
        settle(value);
      };
      const onEvent = finish(resolve);
      const onRefused = finish((reason) => reject(new Error(reason)));
      const timer = setTimeout(() => onRefused(`no ${event} within ${PATIENCE_MS / 1000} s`), PATIENCE_MS);
      socket.on(event, onEvent);
      if (!start) return;
      socket.on('error', onRefused);
      start(onRefused);
    });
  }

  async function act(event, payload, change) {
    await paceEvent(username, payload);
    try {
      // Messages that take no ack ignore it, and are refused by an `error`.
      return await waitFor(change, (refuse) =>
        socket.emit(event, payload, ({ ok, error }) => {
          if (!ok) refuse(error ?? 'no reason given');
        }),
      );
    } catch (err) {
      throw new Error(`${username}'s ${event} failed: ${err.message}`, { cause: err });
    }
  }

  try {
    await waitFor('state', (refuse) => socket.once('connect_error', (err) => refuse(err.message)));
  } catch (err) {
    socket.disconnect();
    throw new Error(`${username} couldn't join ${meetingId}: ${err.message}`, { cause: err });
  }

  return {
    username,
    serverUrl,
    meetingId,
    socket,
    getState: () => state,
    next: (event) => waitFor(event),
    act,
    close: () => socket.disconnect(),
  };
}

/**
 * Join `username` to the meeting that `watcher`, another client, is in, to do
 * 1 thing in it and leave (see `act` above). Resolves once `watcher` has seen
 * it done, so that its `getState()` includes it.
 */
export async function actAs(watcher, username, event, payload, change) {
  const client = await joinMeeting(watcher.serverUrl, watcher.meetingId, username);
  try {
    const [seen] = await Promise.all([watcher.next(change), client.act(event, payload, change)]);
    return seen;
  } finally {
    client.close();
  }
}
