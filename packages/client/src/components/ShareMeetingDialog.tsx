/**
 * The "Invite people" dialog, opened from Share in the hamburger menu. It
 * offers the meeting's link with a Copy link button, the meeting ID in large
 * type for anyone joining by hand, and a QR code for people in the room.
 */

import { Fragment, type ReactNode } from 'react';
import { dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { Dialog } from './Dialog.js';
import { DialogHeader } from './DialogHeader.js';
import { CopyButton } from './CopyButton.js';
import { QrCode } from './QrCode.js';
import { subheading } from '../lib/headingStyles.js';
import { meetingUrl } from '../lib/meetingLink.js';
import { primaryButton } from '../lib/buttonStyles.js';
import { fieldSize } from '../lib/inputStyles.js';

interface ShareMeetingDialogProps {
  open: boolean;
  meetingId: string;
  /** The meeting's title. */
  title: string;
  onClose: () => void;
}

/**
 * The meeting ID with a line-break opportunity after each hyphen, so a long
 * ID in large type wraps between its words rather than mid-word.
 */
function breakableId(id: string): ReactNode {
  return id.split('-').map((word, i, words) =>
    i < words.length - 1 ? (
      <Fragment key={i}>
        {word}-<wbr />
      </Fragment>
    ) : (
      word
    ),
  );
}

export function ShareMeetingDialog({ open, meetingId, title, onClose }: ShareMeetingDialogProps) {
  const link = meetingUrl(meetingId);

  return (
    <Dialog open={open} onClose={onClose} label="Invite people" size="2xl">
      <DialogHeader
        title={
          <>
            Invite people <span className="text-sm font-normal text-stone-500 dark:text-stone-400">to {title}</span>
          </>
        }
        onClose={onClose}
        focusTitle={false}
      />

      <div className="flex gap-2">
        <input
          ref={dialogAutoFocus}
          type="text"
          readOnly
          value={link}
          aria-label="Meeting link"
          // Selected on focus, so the link is ready to copy by hand too.
          onFocus={(e) => e.currentTarget.select()}
          className={`${fieldSize} min-w-0 flex-1 rounded-control border border-field bg-stone-50 text-sm text-stone-800
                      dark:bg-stone-800 dark:text-stone-100`}
        />
        <CopyButton
          getText={() => link}
          // Above the button, the confirmation would cover the dialog's
          // close button.
          confirmationPlacement="below"
          className={`${primaryButton} shrink-0 px-4 py-2`}
        >
          Copy link
        </CopyButton>
      </div>

      <div className="mt-5 pt-5 border-t border-stone-200 dark:border-stone-700 flex flex-col sm:flex-row items-center gap-5">
        <QrCode
          value={link}
          label="QR code for the meeting link"
          className="w-48 h-48 shrink-0 rounded-control border border-stone-200 dark:border-stone-700"
        />
        <div className="min-w-0 text-center sm:text-left">
          <p className={subheading}>Meeting ID</p>
          <p className="text-2xl leading-tight font-bold text-stone-900 dark:text-stone-100">
            {breakableId(meetingId)}
          </p>
          <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
            Join at {window.location.host} with this ID, or scan the code.
          </p>
        </div>
      </div>
    </Dialog>
  );
}
