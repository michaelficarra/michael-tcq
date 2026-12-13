/**
 * Test helper that provides a MeetingContext with pre-populated state.
 * Used in component tests to avoid needing a real Socket.IO connection.
 */

import { useCallback, useState, type ReactNode } from 'react';
import { userKey, type ActivePoll, type MeetingState, type User } from '@tcq/shared';
import {
  ConnectedContext,
  MeetingDispatchContext,
  MeetingStateContext,
  meetingReducer,
  type MeetingAction,
  type MeetingContextState,
} from '../contexts/MeetingContext.js';
import { ToastProvider } from '../contexts/ToastContext.js';

interface TestMeetingProviderProps {
  meeting: MeetingState | null;
  user?: User | null;
  connected?: boolean;
  activeConnections?: number;
  /**
   * The ids of the entries added in this window, and of the points of order
   * raised in it (see `MeetingContextState`). All of the viewer's unless given,
   * as if they have no other window.
   */
  addedHere?: readonly string[];
  /** The poll that has just closed, if one has (see `MeetingContextState`). */
  closedPoll?: ActivePoll | null;
  children: ReactNode;
}

/** The ids of `user`'s entries in the queue, of their turn, if they have been called, and of their point of order. */
function entriesOf(user: User | null, meeting: MeetingState | null): string[] {
  if (!user || !meeting) return [];
  const { queue, current, pointsOfOrder = [] } = meeting;
  return [...Object.values(queue.entries), ...(current.speaker ? [current.speaker] : []), ...pointsOfOrder]
    .filter((entry) => entry.userId === userKey(user))
    .map((entry) => entry.id);
}

/**
 * Wraps children with MeetingContext populated with the given state. What they
 * dispatch changes the meeting as it does in the app, such as a move that is
 * shown before the server answers, until the test gives another meeting.
 */
export function TestMeetingProvider({
  meeting: given,
  user = null,
  connected = true,
  activeConnections = 1,
  addedHere = entriesOf(user, given),
  closedPoll = null,
  children,
}: TestMeetingProviderProps) {
  // Adjusted while rendering.
  const [held, setHeld] = useState({ given, meeting: given });
  if (held.given !== given) setHeld({ given, meeting: given });
  const { meeting } = held;

  const state: MeetingContextState = {
    meeting,
    user,
    connected,
    activeConnections,
    error: null,
    outdated: false,
    addedHere: new Set(addedHere),
    closedPoll,
  };
  // As stable as the app's. What becomes of the meeting depends on nothing else in the state.
  const dispatch = useCallback((action: MeetingAction) => {
    const rest = {
      connected: true,
      activeConnections: 1,
      error: null,
      outdated: false,
      addedHere: new Set<string>(),
      closedPoll: null,
    };
    setHeld(({ given, meeting }) => ({ given, meeting: meetingReducer({ ...rest, meeting }, action).meeting }));
  }, []);

  // ToastProvider is included so components that raise toasts (e.g. AgendaPanel's
  // edit-conflict warning) work under test without each spec wiring it up.
  return (
    <MeetingStateContext value={state}>
      <MeetingDispatchContext value={dispatch}>
        <ConnectedContext value={connected}>
          <ToastProvider>{children}</ToastProvider>
        </ConnectedContext>
      </MeetingDispatchContext>
    </MeetingStateContext>
  );
}
