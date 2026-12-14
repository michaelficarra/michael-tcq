import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MEETING_NOT_FOUND_ERROR } from '@tcq/shared';
import { useToast } from '../contexts/ToastContext.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { meetingIdFromInput } from '../lib/meetingLink.js';
import { LinkIcon } from './icons.js';
import { primaryButton } from '../lib/buttonStyles.js';

interface JoinMeetingFormProps {
  /** What the field holds to begin with, such as a mistyped meeting ID to correct. */
  initialInput?: string;
}

/**
 * What to say when a meeting couldn't be looked up: why, if the server turned
 * the lookup down, as when too many have been made.
 */
async function lookupError(res: Response | null): Promise<string> {
  const fallback = 'Failed to look up the meeting';
  if (res?.status !== 429) return fallback;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error : fallback;
}

/** The field and button that join the meeting named by a pasted meeting link or a typed meeting ID. */
export function JoinMeetingForm({ initialInput = '' }: JoinMeetingFormProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { showToast } = useToast();
  const [input, setInput] = useState(initialInput);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const meetingId = meetingIdFromInput(input);
    if (!meetingId) return;

    // Check the meeting exists before navigating. Its preview is all that
    // says so, and its lookups are limited, so that nobody can guess at
    // meeting IDs quickly.
    const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/preview`).catch(() => null);
    if (!res?.ok) {
      // Anything but a 404 says nothing about whether the meeting exists.
      showToast({ message: res?.status === 404 ? MEETING_NOT_FOUND_ERROR : await lookupError(res) });
      return;
    }

    // Navigating to the address that the page is already at would do nothing.
    // There, the meeting was missing as the page opened, and has come back, so
    // the page has to be loaded again. Not with `navigate(0)`, which does nothing
    // in WebKit.
    const address = `/meeting/${encodeURIComponent(meetingId)}`;
    if (address === pathname) window.location.reload();
    else navigate(address);
  }

  // In the form's flex row, Join stretches to the field's height.
  return (
    <form onSubmit={handleSubmit} className="flex gap-2 sm:flex-1">
      {/* The placeholder and the link icon say what the field takes, so its
          label is for screen readers only. */}
      <label htmlFor="meeting-id" className="sr-only">
        Meeting link or ID
      </label>
      <div className="relative flex-1">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-stone-400 dark:text-stone-500"
        >
          <LinkIcon className="h-4 w-4" />
        </span>
        <input
          id="meeting-id"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste a meeting link or ID"
          required
          // Firefox would otherwise offer past entries in a dropdown that
          // covers the buttons beside it, swallowing a click meant for them.
          autoComplete="off"
          // Nor are an ID's words a sentence to capitalise or correct.
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`${textField} w-full bg-white pl-9 pr-3 py-2 text-stone-900 ${inputValidation}`}
        />
      </div>

      <button type="submit" className={`${primaryButton} px-4 py-2`}>
        Join
      </button>
    </form>
  );
}
