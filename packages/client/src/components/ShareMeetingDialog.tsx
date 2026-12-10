/**
 * The "Invite people" dialog, opened from Share in the hamburger menu. It
 * offers the meeting's link with a Copy link button, the meeting ID in large
 * type for anyone joining by hand, and a QR code for people in the room.
 */

import { Fragment, type ReactNode } from 'react';
import { useNativeDialog, dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { CopyButton } from './CopyButton.js';
import { QrCode } from './QrCode.js';
import { meetingUrl } from '../lib/meetingLink.js';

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
  const { dialogRef, renderContents } = useNativeDialog(open, onClose);

  const link = meetingUrl(meetingId);

  return (
    <dialog
      ref={dialogRef}
      aria-label="Invite people"
      className="tcq-dialog w-[min(40rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                 border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 p-6 text-left
                 shadow-lg dark:shadow-stone-950/50"
    >
      {renderContents && (
        <>
          <div className="flex items-start justify-between gap-4 mb-4">
            <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200">
              Invite people <span className="text-sm font-normal text-stone-500 dark:text-stone-400">to {title}</span>
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 cursor-pointer text-lg"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          <div className="flex gap-2">
            <input
              ref={dialogAutoFocus}
              type="text"
              readOnly
              value={link}
              aria-label="Meeting link"
              // Selected on focus, so the link is ready to copy by hand too.
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 border border-stone-300 dark:border-stone-600 rounded px-3 py-2 text-sm
                         bg-stone-50 dark:bg-stone-800 text-stone-800 dark:text-stone-100
                         focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
            />
            <CopyButton
              getText={() => link}
              // Above the button, the confirmation would cover the dialog's
              // close button.
              confirmationPlacement="below"
              className="shrink-0 bg-teal-700 text-white px-4 py-2 rounded text-sm font-medium
                         hover:bg-teal-800 transition-colors cursor-pointer
                         focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 dark:focus:ring-offset-stone-900"
            >
              Copy link
            </CopyButton>
          </div>

          <div className="mt-5 pt-5 border-t border-stone-200 dark:border-stone-700 flex flex-col sm:flex-row items-center gap-5">
            <QrCode
              value={link}
              label="QR code for the meeting link"
              className="w-48 h-48 shrink-0 rounded border border-stone-200 dark:border-stone-700"
            />
            <div className="min-w-0 text-center sm:text-left">
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">
                Meeting ID
              </p>
              <p className="text-2xl leading-tight font-bold text-stone-900 dark:text-stone-100">
                {breakableId(meetingId)}
              </p>
              <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
                Join at {window.location.host} with this ID, or scan the code.
              </p>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
