import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { MEETING_NOT_FOUND_ERROR } from '@tcq/shared';
import { useToast } from '../contexts/ToastContext.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { meetingIdFromInput } from '../lib/meetingLink.js';
import { LinkIcon } from './icons.js';

interface JoinMeetingFormProps {
  /** What the field holds to begin with, such as a mistyped meeting ID to correct. */
  initialInput?: string;
}

/** The field and button that join the meeting named by a pasted meeting link or a typed meeting ID. */
export function JoinMeetingForm({ initialInput = '' }: JoinMeetingFormProps) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [input, setInput] = useState(initialInput);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const meetingId = meetingIdFromInput(input);
    if (!meetingId) return;

    // Check the meeting exists before navigating
    const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}`).catch(() => null);
    if (!res?.ok) {
      // Anything but a 404 says nothing about whether the meeting exists.
      showToast({ message: res?.status === 404 ? MEETING_NOT_FOUND_ERROR : 'Failed to look up the meeting' });
      return;
    }

    navigate(`/meeting/${encodeURIComponent(meetingId)}`);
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

      <button
        type="submit"
        className="bg-teal-700 text-white px-4 py-2 rounded text-sm font-medium
                   hover:bg-teal-800 transition-colors cursor-pointer"
      >
        Join
      </button>
    </form>
  );
}
