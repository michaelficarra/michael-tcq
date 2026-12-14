/**
 * Keeps the presented agenda (see PresentedAgenda) scrolled to where the
 * meeting is: the current item, the one it will resume with while it is
 * paused, or the last one once it has concluded, with the items either side of
 * it (see `followScrollTop`). Before the meeting starts, that is the top of the
 * list.
 *
 * It scrolls whenever the agenda moves on. It scrolls again when anything
 * that moves the rows changes: the agenda itself, or the size of the list or
 * of its contents, as when the browser takes a moment to enter fullscreen. In
 * between, someone can scroll the list by hand to look ahead, and those
 * lesser changes then leave it where they put it, until the agenda next moves
 * on.
 *
 * The list always starts at the top of a row, never partway down one. Near
 * the end of the agenda, where too little is left below that row to scroll
 * it to the top, the hook makes up the difference with blank space.
 */

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { MeetingState } from '@tcq/shared';
import { meetingConcluded } from '@tcq/shared';
import { followScrollTop, type RowEdges } from '../lib/followAgenda.js';

/** Which of the rows to keep in view a row is, as its `data-place`: `current` is the item followed. */
export type AgendaRowPlace = 'session' | 'previous' | 'current' | 'next';

interface FollowRefs {
  /** The element that scrolls. It must be positioned, for its rows to give their place in it as their offset. */
  listRef: RefObject<HTMLElement | null>;
  /** Everything in it but the blank space. The rows to keep in view are marked with `data-place`. */
  contentRef: RefObject<HTMLElement | null>;
  /** An empty element after that, for the blank space. */
  spaceRef: RefObject<HTMLElement | null>;
}

export function useFollowAgenda(
  { listRef, contentRef, spaceRef }: FollowRefs,
  { agenda, current }: Pick<MeetingState, 'agenda' | 'current'>,
): void {
  // The agenda moves on when either of these changes.
  const currentItemId = current.agendaItemId;
  const concluded = meetingConcluded(current);

  // Where this last scrolled the list to, and the sizes that it was then.
  const followedRef = useRef({ top: 0, height: 0, contentHeight: 0 });
  // Whether someone has scrolled the list elsewhere since the agenda moved on.
  const strayedRef = useRef(false);

  const follow = useCallback(() => {
    const list = listRef.current;
    const content = contentRef.current;
    const space = spaceRef.current;
    if (!list || !content || !space || strayedRef.current) return;

    const edgesOf = (place: AgendaRowPlace): RowEdges | undefined => {
      const row = content.querySelector<HTMLElement>(`[data-place="${place}"]`);
      return row ? { top: row.offsetTop, bottom: row.offsetTop + row.offsetHeight } : undefined;
    };
    const followed = edgesOf('current');
    // The list fades out over its bottom padding (see `.tcq-fade-end`).
    const fade = parseFloat(getComputedStyle(list).paddingBottom) || 0;
    const top = followed
      ? followScrollTop(
          { session: edgesOf('session'), previous: edgesOf('previous'), current: followed, next: edgesOf('next') },
          list.clientHeight - fade,
        )
      : 0;

    const contentEnd = content.offsetTop + content.offsetHeight + fade;
    space.style.height = `${Math.max(0, top + list.clientHeight - contentEnd)}px`;
    list.scrollTop = top;
    // Read back, as a browser may round it.
    followedRef.current = { top: list.scrollTop, height: list.clientHeight, contentHeight: list.scrollHeight };
  }, [listRef, contentRef, spaceRef]);

  // Before paint, so that the list is never seen in the wrong place.
  useLayoutEffect(() => {
    strayedRef.current = false;
    follow();
  }, [currentItemId, concluded, follow]);
  useLayoutEffect(() => {
    follow();
  }, [agenda, follow]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const content = contentRef.current;
    if (!list || !content) return;

    const onScroll = () => {
      const followed = followedRef.current;
      // The browser scrolls the list itself to suit a change of size, which
      // isn't anyone straying: the observer below follows it.
      if (list.clientHeight !== followed.height || list.scrollHeight !== followed.contentHeight) return;
      strayedRef.current = Math.abs(list.scrollTop - followed.top) > 1;
    };
    list.addEventListener('scroll', onScroll, { passive: true });

    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(follow);
    observer?.observe(list);
    observer?.observe(content);
    return () => {
      list.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [listRef, contentRef, follow]);
}
