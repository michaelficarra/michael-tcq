/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import type {
  ActivePoll,
  MeetingDeltaAction,
  MeetingState,
  PollRequestedEvent,
  PollRequestRemovedEvent,
  QueueEntryType,
  User,
} from '@tcq/shared';
import { applyDelta, applyPollRequested, applyPollRequestRemoved, placeOnceMoved, userKey } from '@tcq/shared';
import { readAddedHere, writeAddedHere } from '../lib/addedHere.js';
import { useAuth } from './AuthContext.js';

// -- State --

export interface MeetingContextState {
  /** The full meeting state received from the server, or null if not yet loaded. */
  meeting: MeetingState | null;

  /** The signed-in user, from `AuthContext`, or null while there is none. */
  user: User | null;

  /**
   * Whether the page is connected to the server. After the connection has been
   * lost, that takes the meeting as it is now, as well as the connection.
   */
  connected: boolean;

  /**
   * Current number of socket connections in the meeting room, as reported
   * by the server. Tabs from the same user count separately. 0 before the
   * first `activeConnections` event arrives.
   */
  activeConnections: number;

  /**
   * Why the page may not have the meeting, such as `MEETING_NOT_FOUND_ERROR`,
   * which it then shows instead of the meeting. Set when the server reports
   * an error before sending any meeting state, or after closing the
   * connection, and cleared by the next state. In-meeting, non-fatal errors
   * are surfaced as transient toasts instead (see useSocketConnection).
   */
  error: string | null;

  /**
   * Whether TCQ has been redeployed since the page was loaded (see
   * `lib/serverRevision`), so the page should be reloaded.
   */
  outdated: boolean;

  /**
   * The ids of the queue entries added in this window, whose topics are
   * written here, and not in any other window that the user has open. Those
   * of entries that have gone are kept, as undoing Next Speaker can bring one
   * back. Those of the points of order raised in it are here too, for the same
   * reason. They outlast a refresh of the page (see `lib/addedHere`), and so
   * may include those of somebody who was signed in here before.
   */
  addedHere: ReadonlySet<string>;

  /**
   * The last poll, as it was when it closed, or null while one is running, and
   * until one has closed while this page was connected. The meeting itself
   * drops a poll as it closes, with its votes, just when people want to see
   * how it ended. `MeetingBody` decides for how long they do.
   */
  closedPoll: ActivePoll | null;
}

/** What `meetingReducer` keeps: everything but the user, which `AuthContext` keeps. */
export type MeetingReducerState = Omit<MeetingContextState, 'user'>;

const initialState: MeetingReducerState = {
  meeting: null,
  connected: false,
  activeConnections: 0,
  error: null,
  outdated: false,
  addedHere: new Set(),
  closedPoll: null,
};

// -- Actions --

export type MeetingAction =
  | { type: 'state'; meeting: MeetingState }
  | { type: 'setConnected'; connected: boolean }
  | { type: 'setActiveConnections'; count: number }
  | { type: 'setError'; error: string }
  | { type: 'setOutdated' }
  /**
   * The server has accepted a queue entry added in this window, or a point of
   * order raised in it. Dispatched before either arrives.
   */
  | { type: 'entryAddedHere'; id: string }
  | { type: 'optimisticAgendaReorder'; oldIndex: number; newIndex: number }
  /**
   * A queue entry dropped at `newIndex` as an `entryType`, the type of the
   * group it was dropped in (see `QueueReorderPayloadSchema`).
   */
  | { type: 'optimisticQueueReorder'; oldIndex: number; newIndex: number; entryType: QueueEntryType }
  // Unversioned, audience-scoped poll-request events (chairs + requester
  // only — see `PollRequestedEvent`).
  | { type: 'pollRequested'; event: PollRequestedEvent }
  | { type: 'pollRequestRemoved'; event: PollRequestRemovedEvent }
  // Changes to the meeting, each named after the event that carries it.
  | MeetingDeltaAction;

export function meetingReducer(state: MeetingReducerState, action: MeetingAction): MeetingReducerState {
  switch (action.type) {
    case 'state':
      // Full state replacement from the server — clears any terminal load
      // error. Used for initial join, automatic reconnect, and
      // `state:resync` replies. It can have skipped over anything, such as a
      // poll's last votes, so a poll that is gone isn't known to have ended as
      // this page last saw it.
      return { ...state, meeting: action.meeting, error: null, closedPoll: null };
    case 'setConnected':
      return { ...state, connected: action.connected };
    case 'setActiveConnections':
      return { ...state, activeConnections: action.count };
    case 'setError':
      return { ...state, error: action.error };
    case 'setOutdated':
      return { ...state, outdated: true };
    case 'entryAddedHere':
      return { ...state, addedHere: new Set(state.addedHere).add(action.id) };
    case 'optimisticAgendaReorder': {
      if (!state.meeting) return state;
      const { meeting } = state;
      if (action.newIndex === action.oldIndex) return state;
      const agenda = [...meeting.agenda];
      const [item] = agenda.splice(action.oldIndex, 1);
      agenda.splice(action.newIndex, 0, item);
      return {
        ...state,
        meeting: {
          ...meeting,
          agenda,
          current: placeOnceMoved(meeting.agenda, meeting.current, action.oldIndex, action.newIndex),
        },
      };
    }
    case 'optimisticQueueReorder': {
      if (!state.meeting) return state;
      const { queue } = state.meeting;
      const orderedIds = [...queue.orderedIds];
      const [id] = orderedIds.splice(action.oldIndex, 1);
      orderedIds.splice(action.newIndex, 0, id);
      // Give the moved entry its new type now, as the server will, so an
      // entry dropped into another type's group joins it at once rather than
      // showing under a stray header of its old type until the server's
      // delta lands.
      let { entries } = queue;
      const entry = entries[id];
      if (entry && entry.type !== action.entryType)
        entries = { ...entries, [id]: { ...entry, type: action.entryType } };
      return {
        ...state,
        meeting: { ...state.meeting, queue: { ...queue, entries, orderedIds } },
      };
    }
    case 'pollRequested':
      return state.meeting ? { ...state, meeting: applyPollRequested(state.meeting, action.event) } : state;
    case 'pollRequestRemoved':
      return state.meeting ? { ...state, meeting: applyPollRequestRemoved(state.meeting, action.event) } : state;
    // Every other action is a change to the meeting, named after its event.
    default: {
      if (!state.meeting) return state;
      const meeting = applyDelta(state.meeting, action);
      // Here rather than in a component, which might be drawn only once for
      // both the last vote and the close, and so never have seen that vote.
      const closedPoll = meeting.poll ? null : (state.meeting.poll ?? state.closedPoll);
      return { ...state, meeting, closedPoll };
    }
  }
}

// -- Context --

// Exported so that TestMeetingProvider can inject state directly.
export const MeetingStateContext = createContext<MeetingContextState>({ ...initialState, user: null });
export const MeetingDispatchContext = createContext<Dispatch<MeetingAction>>(() => {});
/**
 * `MeetingContextState.connected` by itself, for what needs to know that and
 * nothing else, such as a row of the queue, which would otherwise be drawn
 * again at every change to the meeting. Outside a meeting there is no
 * connection to lose, so it is true.
 */
export const ConnectedContext = createContext(true);

/** Read the current meeting state from context. */
export function useMeetingState(): MeetingContextState {
  return useContext(MeetingStateContext);
}

/** Whether the page is connected to the server (see `MeetingContextState.connected`). */
export function useConnected(): boolean {
  return useContext(ConnectedContext);
}

/** Get the dispatch function for meeting actions. */
export function useMeetingDispatch(): Dispatch<MeetingAction> {
  return useContext(MeetingDispatchContext);
}

/**
 * Check whether the current user is a chair for the current meeting.
 * Returns false if either user or meeting is not yet loaded.
 */
export function useIsChair(): boolean {
  const { meeting, user } = useMeetingState();
  if (!meeting || !user) return false;
  // Compare by canonical user key (`${provider}:${accountId}`) — the stable
  // identifier chairs are stored under throughout the app.
  return meeting.chairIds.includes(userKey(user));
}

/**
 * Provider component that wraps the meeting page. It gives the signed-in user
 * alongside the meeting, so that its consumers, such as `useIsChair`, find
 * both in one place.
 */
export function MeetingProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(meetingReducer, initialState, (initial) => ({
    ...initial,
    addedHere: readAddedHere(),
  }));
  useEffect(() => writeAddedHere(state.addedHere), [state.addedHere]);
  const { user } = useAuth();
  const value = useMemo(() => ({ ...state, user }), [state, user]);

  return (
    <MeetingStateContext.Provider value={value}>
      <MeetingDispatchContext.Provider value={dispatch}>
        <ConnectedContext.Provider value={state.connected}>{children}</ConnectedContext.Provider>
      </MeetingDispatchContext.Provider>
    </MeetingStateContext.Provider>
  );
}
