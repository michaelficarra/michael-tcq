/**
 * Sends what a user typed in a form, and tells the form once the server has
 * accepted it. The form stays open until then, so a refusal leaves the text
 * there to correct and send again, as does losing the connection, and so does
 * a look at another tab (see `TabDraftsContext`). Without a connection, nothing
 * is sent: the form's submit button says why (see `useDisconnectedReason`).
 *
 * The reason for a refusal is shown as a toast, or, for a form in a modal
 * dialog that is open, handed back as `error` for the dialog to show (see
 * `DialogError`).
 * Everything outside an open modal is inert: assistive technology couldn't
 * reach a toast there, and clicking its close button would count as clicking
 * outside the dialog, closing it and losing the text.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdvanceResponse, ClientToServerEvents } from '@tcq/shared';
import { useConnected } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useTabDraft, useTabHidden } from '../contexts/TabDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { ask, type AnsweredEvent } from '../lib/ask.js';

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

  // Whether the user has been shown `error`, by the dialog or a toast.
  const errorShownRef = useRef(false);
  const tabHidden = useTabHidden();

  // Forget the submission once the form closes or unmounts.
  useEffect(
    () => () => {
      pendingRef.current = null;
      setSending(false);
    },
    [open],
  );

  // A refusal can arrive together with whatever closes the dialog, as when
  // another chair moves the meeting on first, or while the user looks at
  // another tab, which closes a phone's sheet until they come back. The dialog
  // can't show the error then, so a toast does.
  useEffect(() => {
    if (error === null) return;
    if (!errorShownRef.current && (!open || tabHidden)) showToast({ message: error });
    errorShownRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!open) setError(null);
  }, [open, tabHidden, error, showToast]);

  const submit = useCallback<Submission['submit']>(
    (event, payload, onAccepted) => {
      if (!socket || !connected || pendingRef.current !== null) return;
      const submission = Symbol(event);
      pendingRef.current = submission;
      setSending(true);
      setError(null);
      errorShownRef.current = false;

      ask(socket, event, payload, (answer) => {
        const waiting = pendingRef.current === submission;
        if (waiting) {
          pendingRef.current = null;
          setSending(false);
        }
        if (answer.ok) {
          if (waiting) onAccepted(answer);
          return;
        }
        const message = answer.error ?? 'Couldn’t do that. Try again.';
        if (waiting && inDialog) setError(message);
        else showToast({ message });
      });
    },
    [socket, connected, showToast, inDialog],
  );

  return { submit, sending, error };
}
