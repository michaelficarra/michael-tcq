/**
 * Modal dialog in which a chair renames the meeting. Opened from the title in
 * the nav (`MeetingTitle`). Saving an empty field resets the title to the
 * meeting's ID, which the empty field shows as its placeholder. The dialog
 * closes once the server accepts the title.
 */

import { useId, useState } from 'react';
import { MAX_MEETING_TITLE_LENGTH } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { textField } from '../lib/inputStyles.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { DialogHeader } from './DialogHeader.js';
import { DialogError } from './DialogError.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';

interface RenameMeetingDialogProps {
  open: boolean;
  /** The meeting's ID, which an empty title becomes. */
  meetingId: string;
  /** The meeting's title when the dialog opens. */
  currentTitle: string;
  onClose: () => void;
}

export function RenameMeetingDialog({ open, meetingId, currentTitle, onClose }: RenameMeetingDialogProps) {
  const { submit, error } = useSubmission({ open, inDialog: true });
  const disconnected = useDisconnectedReason('save this');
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
    <Dialog open={open} onClose={onClose} label="Rename meeting" size="md">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit('meeting:setTitle', { title: draft.trim() }, onClose);
        }}
      >
        <DialogHeader title="Rename meeting" onClose={onClose} focusTitle={false} className="mb-3" />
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
          className={`${textField} w-full px-3 py-2`}
        />
        <p className="mt-1 mb-4 text-xs text-stone-500 dark:text-stone-400">Leave empty to use the meeting ID.</p>
        <DialogError error={error} />
        <div className="flex gap-3 justify-end">
          <button type="button" onClick={onClose} className={textButton}>
            Cancel
          </button>
          <ActionButton type="submit" unavailable={disconnected} className={`${primaryButton} px-4 py-1.5`}>
            Save
          </ActionButton>
        </div>
      </form>
    </Dialog>
  );
}
