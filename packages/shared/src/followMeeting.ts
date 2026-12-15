/**
 * Keeps a client in step with a meeting. The server sends the whole meeting
 * on joining (`state`), then each change to it, numbered in order. This passes
 * them on, and asks for the whole meeting again when a number is missing.
 *
 * The app uses this, as do the tests that check that a client ends up with
 * the same meeting as the server, whatever happens to the messages between.
 */

import { DELTA_EVENTS, type MeetingDeltaAction } from './applyDelta.js';
import type { DeltaEventName } from './messages.js';
import type { MeetingState } from './types.js';

/** What happened to a meeting: it was replaced, or changed in one way. */
export type MeetingUpdate = { type: 'state'; meeting: MeetingState } | MeetingDeltaAction;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each event carries something else
type Listener = (payload: any) => void;

type FollowedEvent = DeltaEventName | 'state' | 'disconnect';

/** What following a meeting needs of a Socket.IO client's socket. */
interface MeetingSocket {
  on(event: FollowedEvent, listener: Listener): unknown;
  off(event: FollowedEvent, listener: Listener): unknown;
  emit(event: 'state:resync'): unknown;
}

export interface MeetingFollower {
  /** The version of the meeting that the last update led to, or null before there is one. */
  readonly version: number | null;
  /** Ignore changes until the whole meeting arrives again, as what has been received is out of date. */
  reset(): void;
  stop(): void;
}

/** How long to wait for a `state` that was asked for before asking again, in ms. */
const RESYNC_RETRY_MS = 5000;

/** Pass every update to the meeting that `socket` has joined, or is joining, to `onUpdate`, in order. */
export function followMeeting(socket: MeetingSocket, onUpdate: (update: MeetingUpdate) => void): MeetingFollower {
  let version: number | null = null;
  // Set while a `state` that was asked for is on its way.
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

  function receiveState(meeting: MeetingState) {
    version = meeting.operational.version;
    stopAwaitingState();
    onUpdate({ type: 'state', meeting });
  }

  function receiveDelta(action: MeetingDeltaAction) {
    if (version === null) return;
    if (action.delta.version === version + 1) {
      version++;
      onUpdate(action);
    } else if (action.delta.version > version + 1 && resyncTimer === undefined) {
      // At least 1 is missing, so this can't be applied. Whatever arrives
      // before the fresh state is either in it or numbered to follow it.
      requestState();
    }
    // Otherwise it's late, or a duplicate, and has been applied already.
  }

  const listeners: [event: FollowedEvent, listener: Listener][] = [
    ['state', receiveState],
    // Reconnecting brings the state by itself.
    ['disconnect', stopAwaitingState],
    // Each listener has its own event's payload, which TypeScript can't pair
    // with `type`, as it does that for a union of at most 25 events.
    ...DELTA_EVENTS.map((type): [FollowedEvent, Listener] => [
      type,
      (delta) => receiveDelta({ type, delta } as MeetingDeltaAction),
    ]),
  ];
  for (const [event, listener] of listeners) socket.on(event, listener);

  return {
    get version() {
      return version;
    },
    reset() {
      version = null;
    },
    stop() {
      stopAwaitingState();
      for (const [event, listener] of listeners) socket.off(event, listener);
    },
  };
}
