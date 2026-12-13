/**
 * Why a control that changes the meeting can't be used while the connection is
 * down, or undefined while there is one. Every such control asks, whether it
 * sends the change itself or opens the form or dialog that does, and puts this
 * ahead of any other reason it has (see `Unavailable`):
 *
 *     const disconnected = useDisconnectedReason();
 *     <ActionButton unavailable={disconnected ?? otherReason}>
 *
 * A control that changes nothing, such as one that copies the queue, needn't.
 *
 * @param action What can be done once the connection is back, in the words that
 *   `disconnectedReason` takes.
 */

import { useConnected } from '../contexts/MeetingContext.js';
import { disconnectedReason } from '../lib/unavailable.js';

export function useDisconnectedReason(action?: string): string | undefined {
  return useConnected() ? undefined : disconnectedReason(action);
}
