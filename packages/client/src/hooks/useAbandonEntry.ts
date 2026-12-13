/**
 * Gives up on writing the topic of a new queue entry, as its author cancels.
 * The server takes the entry out of the queue, or, if it has been called,
 * leaves its author the floor (see `queue:abandon`). The same goes for the
 * reason for a new point of order, which the server takes down (see
 * `pointOfOrder:abandon`).
 *
 * The author's editor closes at once, so if the server didn't hear, everyone
 * else would wait for a topic that nobody is writing. It doesn't hear without a
 * connection, as nothing is kept to send later (see `useSocketConnection`), nor
 * over one that has been lost without the page having noticed. So the next full
 * copy of the meeting, which the server sends over each new connection, is
 * searched for the entry, and if it is still unfinished, the server is told
 * again. Being told twice is harmless, as by then it has nothing to give up on.
 */

import type { MeetingState } from '@tcq/shared';
import { useSocket } from '../contexts/SocketContext.js';
import { useTopicDrafts } from '../contexts/TopicDraftsContext.js';

/**
 * Whether `meeting` still has what `entryId` names, with nothing saved for it:
 * an entry, in the queue or on the floor, or a point of order.
 */
function isUnfinished({ queue, current, pointsOfOrder = [] }: MeetingState, entryId: string): boolean {
  const { speaker } = current;
  const writing =
    queue.entries[entryId] ??
    (speaker?.id === entryId ? speaker : undefined) ??
    pointsOfOrder.find(({ id }) => id === entryId);
  return writing?.pending === true;
}

/** Returns a function that gives up on an entry, or on what `event` says. */
export function useAbandonEntry(
  event: 'queue:abandon' | 'pointOfOrder:abandon' = 'queue:abandon',
): (entryId: string) => void {
  const socket = useSocket();
  const drafts = useTopicDrafts();

  return function abandonEntry(entryId) {
    if (!socket) return;
    socket.emit(event, { id: entryId });
    socket.once('state', (meeting) => {
      // A draft means that the author has opened the editor again since.
      if (isUnfinished(meeting, entryId) && !drafts.get(entryId)) abandonEntry(entryId);
    });
  };
}
