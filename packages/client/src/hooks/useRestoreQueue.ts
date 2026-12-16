/**
 * Adds a queue that was kept as text back to the meeting's queue, for the Queue
 * tab's Restore queue and for the remaining queues in the Log.
 */

import { MAX_QUEUE_ENTRIES, type QueueRestorePayload } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { fitsInOneMessage } from '../lib/messageSize.js';
import { useSubmission, type SubmissionOptions } from './useSubmission.js';

/** Why a queue can't be restored while another is being. */
export const QUEUE_BEING_RESTORED = 'The queue is being restored.';

/** @param options As `useSubmission` takes them, for the form or button that restores. */
export function useRestoreQueue(options?: SubmissionOptions): {
  /**
   * Restore `entries` in one `queue:restore`, which the server accepts or
   * refuses as a whole, then call `onRestored` with how many it added. Only as
   * many as the queue has room for are sent. A toast says so if that isn't all
   * of them, or if none can be.
   */
  restore: (entries: QueueRestorePayload['entries'], onRestored: (count: number) => void) => void;
  /** Whether a restore awaits the server's answer. */
  restoring: boolean;
} {
  const { meeting } = useMeetingState();
  const { submit, sending } = useSubmission(options);
  const { showToast } = useToast();

  function restore(all: QueueRestorePayload['entries'], onRestored: (count: number) => void) {
    if (!meeting || sending) return;
    const room = Math.max(0, MAX_QUEUE_ENTRIES - meeting.queue.orderedIds.length);
    if (room === 0) {
      showToast({
        message: `Couldn’t restore the queue, as it already has ${MAX_QUEUE_ENTRIES} entries, the most it can.`,
      });
      return;
    }
    const entries = all.slice(0, room);
    if (!fitsInOneMessage({ entries })) {
      showToast({ message: 'Couldn’t restore this much at once. Restore it in smaller parts.' });
      return;
    }
    const dropped = all.length - entries.length;
    if (dropped > 0) {
      showToast({
        variant: 'warning',
        message:
          `The queue only has room for ${room} more ${room === 1 ? 'entry' : 'entries'}, ` +
          `so the last ${dropped === 1 ? 'one wasn’t' : `${dropped} weren’t`} restored.`,
      });
    }
    submit('queue:restore', { entries }, () => onRestored(entries.length));
  }

  return { restore, restoring: sending };
}
