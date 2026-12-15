/**
 * The points of order that are up, and what the viewer can do about them, for
 * each place that shows them: the card on the Queue tab, the lines above the
 * other tabs, and the lines over the queue once the card has scrolled away
 * (see `PointsOfOrder`).
 *
 * MeetingBody provides it around every tab. It keeps whether the viewer is
 * writing the reason for their own, rather than leaving that to the card or
 * line that has the field, as they may change tab partway through. The place
 * they leave then gives up the field, and the one they come to takes it over,
 * with whatever was typed (see `TopicDraftsContext`). As nobody can have more
 * than 1 up, there is only ever 1 field.
 *
 * On phones, the field is in the sheet that a queue entry's topic is written in,
 * over whichever tab is open (see `FormSheet`).
 */
/* eslint-disable react-refresh/only-export-components */

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { PointOfOrder } from '@tcq/shared';
import { countSupporters, MAX_SUPPORTERS, meetingConcluded, userKey } from '@tcq/shared';
import { SheetedTopicEditor } from '../components/SheetedTopicEditor.js';
import type { TopicEditorEntry } from '../components/TopicEditor.js';
import { useAbandonEntry } from '../hooks/useAbandonEntry.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { usePointOfOrderGuard, type PointOfOrderGuard } from '../hooks/usePointOfOrderGuard.js';
import type { Unavailable } from '../lib/unavailable.js';
import { useMeetingState } from './MeetingContext.js';
import { useSocket } from './SocketContext.js';
import { useTopicEditing } from './TopicDraftsContext.js';
import { useFormsInSheet } from './FormSheetContext.js';

interface PointsOfOrderValue extends Pick<PointOfOrderGuard, 'cooldownReason' | 'holdWhatMoved'> {
  /** Why the buttons on them can't be used, if they can't: without a connection, or while the guard holds them. */
  unavailable: Unavailable;
  /** Those that are up and that the viewer may see, oldest first. */
  points: readonly PointOfOrder[];
  /**
   * Whether each is seen only by the chairs and whoever raised it, as once the
   * meeting has concluded. The server sends `points` to nobody else then.
   */
  chairsOnly: boolean;
  /** The id of the viewer's own while they are writing its reason, and otherwise null. */
  writingId: string | null;
  /** Whether they write it in the sheet, rather than in place. */
  writesInSheet: boolean;
  /** Start writing the reason for the viewer's own, or go on with it. */
  write: () => void;
  /** Close the field once the server has the reason. */
  finishWriting: () => void;
  /** Close the field without saving it, which takes down one that has no reason yet. */
  cancelWriting: () => void;
  /** Take one down: the viewer's own, or, for a chair, any that has been dealt with. */
  takeDown: (id: string) => void;
  /** Give one a +1, or withdraw it. */
  support: (id: string, supported: boolean) => void;
  /** Whether the meeting holds as many +1s as it can. */
  atSupportLimit: boolean;
}

const NONE: readonly PointOfOrder[] = [];

const PointsOfOrderContext = createContext<PointsOfOrderValue>({
  points: NONE,
  chairsOnly: false,
  writingId: null,
  writesInSheet: false,
  write: () => {},
  finishWriting: () => {},
  cancelWriting: () => {},
  takeDown: () => {},
  support: () => {},
  atSupportLimit: false,
  cooldownReason: undefined,
  holdWhatMoved: () => {},
  unavailable: undefined,
});

export function usePointsOfOrder(): PointsOfOrderValue {
  return useContext(PointsOfOrderContext);
}

/** A point of order as `TopicEditor` takes whatever it edits, with its reason for a topic. */
export function editorEntryOf({
  id,
  userId,
  reason,
  pending,
}: PointOfOrder): TopicEditorEntry & Pick<PointOfOrder, 'userId'> {
  return { id, userId, type: 'point-of-order', topic: reason, pending };
}

interface PointsOfOrderProviderProps {
  /** Whether the meeting is being presented, with nothing to write in until it isn't. */
  presenting: boolean;
  children: ReactNode;
}

export function PointsOfOrderProvider({ presenting, children }: PointsOfOrderProviderProps) {
  const { meeting, user, addedHere } = useMeetingState();
  const socket = useSocket();
  const writesInSheet = useFormsInSheet();
  const abandon = useAbandonEntry('pointOfOrder:abandon');
  const disconnected = useDisconnectedReason();
  const { cooldownReason, unavailable, attempt, expectRemoval, holdWhatMoved } = usePointOfOrderGuard();

  const points = meeting?.pointsOfOrder ?? NONE;
  const own = user ? points.find(({ userId }) => userId === userKey(user)) : undefined;
  const composing = own?.pending === true && addedHere.has(own.id);
  // Its raiser may always edit it, chair or not.
  const [writing, setWriting] = useTopicEditing(own?.id ?? null, composing, true);

  const finishWriting = () => setWriting(false);
  const cancelWriting = () => {
    if (own?.pending) {
      expectRemoval(own.id);
      abandon(own.id);
    }
    setWriting(false);
  };

  // Whichever tab is opened has the field in its turn, with the focus if the
  // field had it at that moment (see `TopicEditor`). Pressing the tab, or a
  // link to it, would otherwise take it first. The keyboard's way to a tab is
  // left alone, as whoever is on the tabs may be on the way to another.
  const follows = own !== undefined && writing && !writesInSheet;
  useEffect(() => {
    if (!follows) return;
    const keepFocus = (e: MouseEvent) => {
      const pressed = e.target instanceof Element && e.button === 0 ? e.target.closest('a[href^="#"]') : null;
      if (pressed && document.activeElement?.matches('[data-follows-tabs]')) e.preventDefault();
    };
    document.addEventListener('mousedown', keepFocus);
    return () => document.removeEventListener('mousedown', keepFocus);
  }, [follows]);

  const value: PointsOfOrderValue = {
    points,
    chairsOnly: meeting !== null && meetingConcluded(meeting.current),
    writingId: own && writing ? own.id : null,
    writesInSheet,
    write: () => setWriting(true),
    finishWriting,
    cancelWriting,
    takeDown: (id) =>
      attempt(() => {
        expectRemoval(id);
        socket?.emit('pointOfOrder:remove', { id });
      }),
    support: (id, supported) => socket?.emit('pointOfOrder:support', { id, supported }),
    atSupportLimit: meeting !== null && countSupporters(meeting) >= MAX_SUPPORTERS,
    cooldownReason,
    holdWhatMoved,
    unavailable: disconnected ?? unavailable,
  };

  return (
    <PointsOfOrderContext value={value}>
      {children}
      {own && writing && writesInSheet && !presenting && (
        <SheetedTopicEditor
          key={own.id}
          entry={editorEntryOf(own)}
          called={false}
          onSaved={finishWriting}
          onCancel={cancelWriting}
        />
      )}
    </PointsOfOrderContext>
  );
}
