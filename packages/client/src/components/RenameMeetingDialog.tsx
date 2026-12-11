/**
 * Modal dialog in which a chair renames the meeting. Opened from the title in
 * the nav (`MeetingTitle`). Saving an empty field resets the title to the
 * meeting's ID, which the empty field shows as its placeholder. The dialog
 * closes once the server accepts the title.
 */

import { useId, useState } from 'react';
import { MAX_MEETING_TITLE_LENGTH } from '@tcq/shared';
import { useNativeDialog, dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { DialogError } from './DialogError.js';

interface RenameMeetingDialogProps {
  open: boolean;
  /** The meeting's ID, which an empty title becomes. */
  meetingId: string;
  /** The meeting's title when the dialog opens. */
  currentTitle: string;
  onClose: () => void;
}

export function RenameMeetingDialog({ open, meetingId, currentTitle, onClose }: RenameMeetingDialogProps) {
  const { dialogRef, renderContents } = useNativeDialog(open, onClose);
  const { submit, error } = useSubmission({ open, inDialog: true });
  const inputId = useId();

  // Each opening starts from the meeting's current title, not from whatever
  // was typed last time, since another chair may have renamed the meeting in
  // between. Reset during render on the closed → open transition; the
  // contents can outlive a close (they stay mounted through the exit
  // animation), so remounting them can't be relied on to reset the draft.
  const [draft, setDraft] = useState('');
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(currentTitle);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Rename meeting"
      className="tcq-dialog w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                 border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 p-6 text-left
                 shadow-lg dark:shadow-stone-950/50"
    >
      {renderContents && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit('meeting:setTitle', { title: draft.trim() }, onClose);
          }}
        >
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200">Rename meeting</h2>
            <button
              type="button"
              onClick={onClose}
              className="text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 cursor-pointer text-lg"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          <label htmlFor={inputId} className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">
            Meeting title
          </label>
          <input
            id={inputId}
            ref={dialogAutoFocus}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_MEETING_TITLE_LENGTH}
            // Firefox would otherwise offer past titles in a dropdown that
            // covers the buttons below, swallowing a click meant for them.
            autoComplete="off"
            placeholder={meetingId}
            className="w-full border border-field rounded px-3 py-2 text-sm
                       dark:bg-stone-700 dark:text-stone-100"
          />
          <p className="mt-1 mb-4 text-xs text-stone-500 dark:text-stone-400">Leave empty to use the meeting ID.</p>
          <DialogError error={error} />
          <div className="flex gap-3 justify-end">
            <button
              type="button"
              onClick={onClose}
              className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                         transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                         hover:bg-teal-800 transition-colors cursor-pointer"
            >
              Save
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
