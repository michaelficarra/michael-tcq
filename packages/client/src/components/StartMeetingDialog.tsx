/**
 * Asks a chair to confirm that they mean to start the meeting. Starting it is
 * for everyone, and can't be undone, yet **Start meeting** is the only button in
 * the chair dock for as long as the agenda is being prepared, which can be days.
 *
 * It names the item that the meeting will start on, as the dialog that ends an
 * item does (see `AdvanceAgendaConfirm`), and follows changes to the agenda
 * while it is open. There is nothing to fill in, so it opens with its title
 * focused (see `dialogTitleFocus`), and pressing Enter twice on **Start meeting**
 * doesn't confirm it.
 */

import { useId } from 'react';
import { nextAgendaItem } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useLastShown } from '../hooks/useLastShown.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { ActionButton } from './ActionButton.js';
import { AgendaStepSummary, SummaryItem, SummaryRow } from './AgendaStepSummary.js';
import { Dialog } from './Dialog.js';
import { DialogError } from './DialogError.js';

interface StartMeetingDialogProps {
  /** Whether the dialog is open, which it can be only while the meeting has yet to start and has an item to start on. */
  open: boolean;
  /** Called once the server has started the meeting, and however the dialog is dismissed. */
  onClose: () => void;
}

export function StartMeetingDialog({ open, onClose }: StartMeetingDialogProps) {
  const { meeting } = useMeetingState();
  const { submit, error } = useSubmission({ open, inDialog: true });
  const disconnected = useDisconnectedReason();
  const bodyId = useId();

  // As the dialog animates closed, the meeting may have started, and a later
  // item be the next one.
  const shown = useLastShown(open ? meeting : null);
  const starting = shown && nextAgendaItem(shown);

  return (
    <Dialog open={open} onClose={onClose} label="Start meeting" describedBy={bodyId} size="md">
      {starting && (
        <>
          <h3
            {...dialogTitleFocus}
            className="mb-3 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200"
          >
            Start meeting
          </h3>
          <div id={bodyId}>
            <AgendaStepSummary>
              <SummaryRow term="Starting">
                <SummaryItem
                  item={starting}
                  number={agendaItemNumbers(shown.agenda).get(starting.id)}
                  users={shown.users}
                />
              </SummaryRow>
            </AgendaStepSummary>
            <p className="mb-4 text-sm text-stone-700 dark:text-stone-200">
              You’ll start it for everyone now. Its clock begins, and the Log records the time.
            </p>
          </div>
          <DialogError error={error} />
          <div className="flex justify-end gap-3">
            <button type="button" onClick={onClose} className={textButton}>
              Cancel
            </button>
            <ActionButton
              // That no item is current goes along as a precondition, so that the
              // server refuses if another chair has started the meeting first.
              onClick={() => submit('meeting:nextAgendaItem', { currentAgendaItemId: null }, onClose)}
              unavailable={disconnected}
              className={`${primaryButton} px-4 py-1.5`}
            >
              Start meeting
            </ActionButton>
          </div>
        </>
      )}
    </Dialog>
  );
}
