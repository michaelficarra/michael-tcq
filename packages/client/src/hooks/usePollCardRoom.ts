/**
 * Stops the page from moving as the poll's card goes away.
 *
 * A tab's content ends in as much space as the card takes up (see
 * `.tcq-poll-card-room` in index.css). Without the card, that space goes too.
 * If the tab was scrolled into it, the browser would then have to scroll back
 * by up to the height of the card, taking whatever the viewer was reading or
 * typing with it. So such a tab keeps the space until it has been scrolled out
 * of sight.
 */

import { useEffect } from 'react';

/** The height of the card's place while it is open (see `usePublishedHeight`). */
export const POLL_CARD_HEIGHT = '--tcq-poll-card-height';
/** On a tab's scroller, the height of the space that it keeps without the card. */
const KEPT_ROOM = '--tcq-poll-card-room-kept';

/** The length in px that a custom property is set to in `style`, or 0. */
const lengthIn = ({ style }: HTMLElement, property: string) => parseFloat(style.getPropertyValue(property)) || 0;

/** Whether `scroller` is scrolled further than it could be if `room` px were gone from the end of its content. */
const reaches = ({ scrollTop, scrollHeight, clientHeight }: HTMLElement, room: number) =>
  scrollTop > Math.max(0, scrollHeight - room - clientHeight);

function dropRoomOnceUnused(e: Event) {
  const scroller = e.currentTarget as HTMLElement;
  if (reaches(scroller, lengthIn(scroller, KEPT_ROOM))) return;
  scroller.style.removeProperty(KEPT_ROOM);
  scroller.removeEventListener('scroll', dropRoomOnceUnused);
}

/**
 * Call this in the card, before it publishes its height, so that this still
 * finds the space there when the card goes.
 */
export function usePollCardRoom(): void {
  useEffect(
    () => () => {
      for (const scroller of document.querySelectorAll<HTMLElement>('[data-tab-scroller]')) {
        // It may have kept some since an earlier poll.
        const room = Math.max(lengthIn(document.documentElement, POLL_CARD_HEIGHT), lengthIn(scroller, KEPT_ROOM));
        if (!reaches(scroller, room)) continue;
        scroller.style.setProperty(KEPT_ROOM, `${room}px`);
        scroller.addEventListener('scroll', dropRoomOnceUnused, { passive: true });
      }
    },
    [],
  );
}
