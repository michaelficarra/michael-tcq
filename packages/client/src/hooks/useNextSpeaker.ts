/**
 * Next speaker, and undoing it.
 *
 * Advancing takes a single press, on any tab, so a stray one is easily made.
 * After each advance made in this window, a toast names who was called and
 * offers to undo it. Only this window shows it: the meeting's other chairs,
 * and a chair's own second window on a projector, didn't press anything.
 *
 * Undoing isn't tied to the toast. The server remembers the last advance until
 * the next one, whoever made it, so `undo` always asks the server, and says
 * why in a toast if it can't be done. It names the turn that it means to undo,
 * so straight after `advance` it waits to be told which that is.
 *
 * The meeting page calls this once and shares the result between its shortcuts
 * and the chair dock, so that both go through one debounce and cooldown.
 */

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { isolate, type AdvanceResponse, type MeetingState } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useDisconnectedReason } from './useDisconnectedReason.js';
import { ask } from '../lib/ask.js';
import { nextSpeakerOutcome } from '../lib/nextSpeakerOutcome.js';
import { UNDO_NEXT_SPEAKER_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { QUEUE_EMPTY, QUEUE_JUST_CHANGED, type Unavailable } from '../lib/unavailable.js';
import { nameIn } from '../lib/userNames.js';
import { DEBOUNCE_MS } from './useActionPause.js';
import { useAdvanceAction } from './useAdvanceAction.js';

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
  /**
   * Why `advance` is being ignored, if it is: without a connection, while it
   * has nothing to do, and during its cooldown and debounce.
   */
  unavailable: Unavailable;
  /** Undo the meeting's last advance to a next speaker, or say why not in a toast. Does nothing for non-chairs. */
  undo: () => void;
  /** Whether a toast is offering to undo an advance made in this window. */
  offersUndo: boolean;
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

/** The name of the current speaker, as their badge gives it, isolated for a toast, or undefined if nobody is speaking. */
function speakerName(meeting: MeetingState): string | undefined {
  const { speaker } = meeting.current;
  if (!speaker) return undefined;
  return isolate(nameIn(meeting.users, speaker.userId));
}

export function useNextSpeaker(): NextSpeaker {
  const socket = useSocket();
  const { meeting, connected } = useMeetingState();
  const isChair = useIsChair();
  const { showToast, dismissToast } = useToast();
  const disconnected = useDisconnectedReason();

  const lastUndoRef = useRef(0);
  const failureToastRef = useRef<string | null>(null);
  /** Say why an undo wasn't made, in place of the last explanation, so that trying again doesn't pile up copies. */
  const explainUndo = useCallback(
    (message: string) => {
      if (failureToastRef.current !== null) dismissToast(failureToastRef.current);
      failureToastRef.current = showToast({ message });
    },
    [showToast, dismissToast],
  );
  /** Ask the server to undo the advance that began the turn `turnId`, or that left the floor empty if null. */
  const sendUndo = useCallback(
    (turnId: string | null) => {
      if (!socket) return;
      lastUndoRef.current = Date.now();
      ask(socket, 'queue:undoNext', { currentSpeakerEntryId: turnId }, (response) => {
        if (!response.ok) explainUndo(response.error ?? 'Couldn’t undo Next speaker. Try again.');
      });
    },
    [socket, explainUndo],
  );

  // The advance that the server hasn't answered yet, and whether to undo it
  // once it has. Until then this page can't say which turn to undo.
  const unansweredRef = useRef<{ undo: boolean } | null>(null);
  useEffect(() => {
    if (!connected) unansweredRef.current = null;
  }, [connected]);

  const [ownAdvance, setOwnAdvance] = useState<OwnAdvance | null>(null);
  const handleSent = useCallback(
    (before: MeetingState) => {
      const sent = { undo: false };
      unansweredRef.current = sent;
      return ({ ok, turnId }: AdvanceResponse) => {
        if (unansweredRef.current === sent) unansweredRef.current = null;
        // Turned down, as someone else changed the speaker first, or refused,
        // which `useAdvanceAction` reports.
        if (!ok) return;
        if (sent.undo) {
          // Without a turn ID, the advance changed nothing, so this undoes the
          // one before it, as it would have if pressed later.
          sendUndo(turnId === undefined ? (before.current.speaker?.id ?? null) : turnId);
        } else if (turnId !== undefined) {
          setOwnAdvance({ turnId, endedName: speakerName(before), agendaItemId: before.current.agendaItemId });
        }
      };
    },
    [sendUndo],
  );

  const { fire, disabled: held, coolingDown } = useAdvanceAction(handleSent);
  // While the presenters have the floor and nobody is queued, there is nobody
  // to call, and ending the presenters' turn would leave them the floor.
  const nothingToDo = meeting !== null && nextSpeakerOutcome(meeting).kind === 'none';
  const advance = useCallback(() => {
    if (isChair && !disconnected && !nothingToDo) fire();
  }, [isChair, disconnected, nothingToDo, fire]);

  const undo = useCallback(() => {
    if (!socket || !meeting || !isChair) return;
    if (disconnected) {
      explainUndo(disconnected);
      return;
    }
    if (unansweredRef.current) {
      unansweredRef.current.undo = true;
      return;
    }
    // A double press means one undo, as it means one advance.
    if (Date.now() - lastUndoRef.current < DEBOUNCE_MS) return;
    sendUndo(meeting.current.speaker?.id ?? null);
  }, [socket, meeting, isChair, disconnected, explainUndo, sendUndo]);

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
      message: called
        ? `The queue advanced to ${called}.`
        : `${ownAdvance?.endedName ?? 'The last speaker'}’s turn ended.`,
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

  // Having nobody to call outlasts the cooldown, and the debounce needs no explaining.
  const unavailable =
    disconnected ?? (nothingToDo ? QUEUE_EMPTY : coolingDown ? QUEUE_JUST_CHANGED : held || undefined);
  return { advance, unavailable, undo, offersUndo: showing };
}
