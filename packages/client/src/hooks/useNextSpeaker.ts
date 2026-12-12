/**
 * Next Speaker, and undoing it.
 *
 * Advancing takes a single press, on any tab, so a stray one is easily made.
 * After each advance made in this window, a toast names who was called and
 * offers to undo it. Only this window shows it: the meeting's other chairs,
 * and a chair's own second window on a projector, didn't press anything.
 *
 * Undoing isn't tied to the toast. The server remembers the last advance until
 * the next one, whoever made it, so `undo` always asks the server, and says
 * why in a toast if it can't be done.
 *
 * The meeting page calls this once and shares the result between its shortcuts
 * and the chair dock, so that both go through one debounce and cooldown.
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { userDisplayName, type AdvanceResponse, type MeetingState } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { nextSpeakerOutcome } from '../lib/nextSpeakerOutcome.js';
import { UNDO_NEXT_SPEAKER_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { DEBOUNCE_MS, useAdvanceAction } from './useAdvanceAction.js';

/**
 * How long the toast stays up, unless the chair is pointing at it. Chairs often
 * learn of a mistake from the room, so this leaves time for someone to object
 * and for the chair to look and react, but it covers part of the queue, so it
 * isn't longer.
 */
export const UNDO_TOAST_MS = 8000;

export interface NextSpeaker {
  /** Advance to the next speaker. Does nothing for non-chairs. */
  advance: () => void;
  /** Whether `advance` is being ignored: during its debounce and cooldown, and while it has nothing to do. */
  disabled: boolean;
  /** Undo the meeting's last advance to a next speaker. Does nothing for non-chairs. */
  undo: () => void;
}

/** An advance made in this window, which its toast describes. */
interface OwnAdvance {
  /** The turn it began, or null if it only ended one. */
  turnId: string | null;
  /** The name of whoever's turn it ended, if anyone was speaking. */
  endedName: string | undefined;
  /** The agenda item it was made in, which tells one empty floor from another. */
  agendaItemId: string | undefined;
}

/** The name of the current speaker, as their badge gives it, or undefined if nobody is speaking. */
function speakerName(meeting: MeetingState): string | undefined {
  const { speaker } = meeting.current;
  if (!speaker) return undefined;
  const user = meeting.users[speaker.userId];
  return user ? userDisplayName(user) : speaker.userId;
}

export function useNextSpeaker(): NextSpeaker {
  const socket = useSocket();
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const { showToast, dismissToast } = useToast();

  const [ownAdvance, setOwnAdvance] = useState<OwnAdvance | null>(null);
  const handleAccepted = useCallback((response: AdvanceResponse, before: MeetingState) => {
    // Without a turn ID, the advance changed nothing, so there's nothing to undo.
    if (response.turnId === undefined) return;
    setOwnAdvance({
      turnId: response.turnId,
      endedName: speakerName(before),
      agendaItemId: before.current.agendaItemId,
    });
  }, []);

  const { fire, disabled: coolingDown } = useAdvanceAction('queue:next', handleAccepted);
  // While the presenters have the floor and nobody is queued, there is nobody
  // to call, and ending the presenters' turn would leave them the floor.
  const nothingToDo = meeting !== null && nextSpeakerOutcome(meeting).kind === 'none';
  const advance = useCallback(() => {
    if (isChair && !nothingToDo) fire();
  }, [isChair, nothingToDo, fire]);

  const lastUndoRef = useRef(0);
  const failureToastRef = useRef<string | null>(null);
  const undo = useCallback(() => {
    if (!socket || !meeting || !isChair) return;
    // A double press means one undo, as it means one advance.
    const now = Date.now();
    if (now - lastUndoRef.current < DEBOUNCE_MS) return;
    lastUndoRef.current = now;

    socket.emit('queue:undoNext', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, (response) => {
      if (response.ok) return;
      // Trying again replaces the last explanation rather than piling up copies.
      if (failureToastRef.current !== null) dismissToast(failureToastRef.current);
      failureToastRef.current = showToast({ message: response.error ?? 'Could not undo Next Speaker' });
    });
  }, [socket, meeting, isChair, showToast, dismissToast]);

  // The toast's button outlives the render that raised it.
  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });

  // The toast shows while the floor is as this window's advance left it: from
  // when the new state arrives, which can be after the server's answer, until
  // anything changes the speaker or the agenda item.
  const showing =
    ownAdvance !== null &&
    isChair &&
    meeting !== null &&
    (meeting.current.speaker?.id ?? null) === ownAdvance.turnId &&
    meeting.current.agendaItemId === ownAdvance.agendaItemId;

  /** Raise the toast, returning its ID. Reads the meeting without following its changes. */
  const raiseToast = useEffectEvent(() => {
    const called = meeting ? speakerName(meeting) : undefined;
    return showToast({
      message: called ? `Queue advanced to ${called}` : `${ownAdvance?.endedName ?? 'The last speaker'}'s turn ended`,
      variant: 'neutral',
      durationMs: UNDO_TOAST_MS,
      action: { label: 'Undo', shortcut: UNDO_NEXT_SPEAKER_SHORTCUT_KEY, onAction: () => undoRef.current() },
      // Once gone, for whatever reason, it doesn't come back, even if the
      // same turn does. A newer advance is left alone.
      onDismiss: () => setOwnAdvance((latest) => (latest === ownAdvance ? null : latest)),
    });
  });
  useEffect(() => {
    if (!showing) return;
    const id = raiseToast();
    return () => dismissToast(id);
  }, [showing, ownAdvance, dismissToast]);

  return { advance, disabled: coolingDown || nothingToDo, undo };
}
