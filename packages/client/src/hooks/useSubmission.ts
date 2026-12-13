/**
 * Sends what a user typed in a form, and tells the form once the server has
 * accepted it. The form stays open until then, so a refusal leaves the text
 * there to correct and send again, as does losing the connection, and so does
 * a look at another tab (see `TabDraftsContext`). Without a connection, nothing
 * is sent: the form's submit button says why (see `useDisconnectedReason`).
 *
 * The reason for a refusal is shown as a toast, or, for a form in a modal
 * dialog, handed back as `error` for the dialog to show (see `DialogError`).
 * Everything outside an open modal is inert: assistive technology couldn't
 * reach a toast there, and clicking its close button would count as clicking
 * outside the dialog, closing it and losing the text.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdvanceResponse, ClientToServerEvents } from '@tcq/shared';
import { useConnected } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useTabDraft } from '../contexts/TabDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';

/** The messages the server answers: those that take an ack after their payload. */
type AnsweredEvent = {
  [E in keyof ClientToServerEvents]: 2 extends Parameters<ClientToServerEvents[E]>['length'] ? E : never;
}[keyof ClientToServerEvents];

/**
 * How long to wait for the server's answer, in ms. Generous, as the server
 * may first look up the people a form names, which can take its sign-in
 * providers up to 10 s each. Losing the connection ends the wait at once.
 */
const ANSWER_TIMEOUT_MS = 30_000;

const NO_ANSWER_MESSAGE =
  'The server didn’t answer, so this may not have been saved. Check whether it was before trying again.';

export interface SubmissionOptions {
  /**
   * Whether the form is open, for a form whose component stays mounted while
   * it is closed. Closing a form abandons the submission it is waiting on,
   * so a late acceptance can't close the form when it has been opened anew.
   */
  open?: boolean;
  /** Whether the form is in a modal dialog, which then shows `error` itself. */
  inDialog?: boolean;
}

export interface Submission {
  /**
   * Send a message, then call `onAccepted` with the server's answer once it
   * accepts it, if the form is still open. Does nothing while an earlier one
   * awaits its answer, or without a connection.
   */
  submit: <E extends AnsweredEvent>(
    event: E,
    payload: Parameters<ClientToServerEvents[E]>[0],
    onAccepted: (answer: AdvanceResponse) => void,
  ) => void;
  /** Whether a submission is awaiting its answer. */
  sending: boolean;
  /** Why the last submission failed, for a form in a dialog; otherwise null. */
  error: string | null;
}

export function useSubmission({ open = true, inDialog = false }: SubmissionOptions = {}): Submission {
  const socket = useSocket();
  const connected = useConnected();
  const { showToast } = useToast();
  useTabDraft(open);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The submission awaiting its answer. A ref, so that 2 submissions made
  // before the next render don't both see none.
  const pendingRef = useRef<symbol | null>(null);

  // Whether the dialog has had the chance to show `error`.
  const errorShownRef = useRef(false);

  // Forget the submission once the form closes or unmounts.
  useEffect(
    () => () => {
      pendingRef.current = null;
      setSending(false);
    },
    [open],
  );

  // A refusal can arrive together with whatever closes the dialog, as when
  // another chair moves the meeting on first. The dialog then never showed
  // the error, so it becomes a toast instead.
  useEffect(() => {
    if (error === null) return;
    if (open) {
      errorShownRef.current = true;
      return;
    }
    if (!errorShownRef.current) showToast({ message: error });
    errorShownRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError(null);
  }, [open, error, showToast]);

  const submit = useCallback<Submission['submit']>(
    (event, payload, onAccepted) => {
      if (!socket || !connected || pendingRef.current !== null) return;
      const submission = Symbol(event);
      pendingRef.current = submission;
      setSending(true);
      setError(null);
      errorShownRef.current = false;

      const onAnswer = (noAnswer: Error | null, response?: AdvanceResponse) => {
        const waiting = pendingRef.current === submission;
        if (waiting) {
          pendingRef.current = null;
          setSending(false);
        }
        if (!noAnswer && response?.ok) {
          if (waiting) onAccepted(response);
          return;
        }
        const message = noAnswer ? NO_ANSWER_MESSAGE : (response?.error ?? 'The server refused this.');
        if (waiting && inDialog) setError(message);
        else showToast({ message });
      };
      // TypeScript can't match a generic event's payload to its own message,
      // so the types are checked by `submit`'s signature alone.
      (socket.timeout(ANSWER_TIMEOUT_MS).emit as (...args: unknown[]) => void)(event, payload, onAnswer);
    },
    [socket, connected, showToast, inDialog],
  );

  return { submit, sending, error };
}
