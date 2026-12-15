/**
 * The poll on wider screens, while it runs and for a while once it has closed:
 * a card in the bottom-right corner, above the meeting's footer, on whichever
 * tab is open. It holds the same contents as the poll's dialog on phones and in
 * presentation mode (`PollReactions`), but the page around it stays in use, so
 * that a participant can follow and join the queue, and a chair can run the
 * meeting, with the poll in view.
 *
 * So it is a landmark rather than a `<dialog>`: an open dialog, modal or not,
 * suspends the page's keyboard shortcuts (see `useKeyboardShortcuts`). Like a
 * toast, it is announced to screen readers as it appears, and as it closes, and
 * doesn't take focus.
 *
 * MeetingBody renders it between the tabs' scroller and the footer, where it
 * takes up no height itself and the card rises from the footer's top edge.
 * The card lies over the tab's content, below the nav bar, any points of
 * order, and the speaker strip. Menus, toasts, and dialogs are in the top
 * layer, and so above it.
 *
 * While open, the card publishes the height it takes up, with a gap above
 * and below it, as `--tcq-poll-card-height` (see `usePublishedHeight`). In
 * index.css, the toasts read it to stack above the card, and the tabs to let
 * their last rows scroll clear of it. When it goes, a tab that was scrolled that
 * far stays where it is (see `usePollCardRoom`).
 */

import { useRef, type ComponentProps, type RefObject } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { POLL_CARD_HEIGHT, usePollCardRoom } from '../hooks/usePollCardRoom.js';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { PollReactions } from './PollReactions.js';

interface OpenPollCardProps extends Omit<ComponentProps<typeof PollReactions>, 'compact'> {
  /** Set to the card's title, for focus to go to when the viewer brings the poll back. */
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** Set to wherever the focus was before it came into the card, for it to go back to. */
  cameFromRef: RefObject<HTMLElement | null>;
}

interface PollCardProps extends OpenPollCardProps {
  /** Show the card: whether there is a poll, running or just closed, that this viewer hasn't put away. */
  open: boolean;
}

/** The card, and its announcement. Always render it, as a live region announces only what changes in it. */
export function PollCard({ open, ...props }: PollCardProps) {
  const { meeting, closedPoll } = useMeetingState();
  // A poll that this viewer had hidden closes without a word, as it does on screen.
  const poll = meeting?.poll ?? (open ? closedPoll : undefined);
  const news = meeting?.poll ? 'Poll started' : 'Poll closed';
  const announcement = poll && (poll.topic ? `${news}: ${plainDisplayText(poll.topic)}` : news);

  return (
    <div className="relative z-20">
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {open && <OpenPollCard {...props} />}
    </div>
  );
}

function OpenPollCard({ cameFromRef, ...contents }: OpenPollCardProps) {
  const closed = !useMeetingState().meeting?.poll;
  const placeRef = useRef<HTMLDivElement>(null);
  usePollCardRoom();
  usePublishedHeight(placeRef, POLL_CARD_HEIGHT);

  return (
    // The card's place, whose padding is the gaps, and lets clicks through to
    // the tab. The tallest card leaves room for the top bar and 2.5rem, for the
    // gaps, in all of which a toast fits above it. Every tab but Queue has the
    // points of order and the speaker strip below the top bar, which the card
    // mustn't cover either.
    <div ref={placeRef} className="pointer-events-none absolute right-page bottom-0 w-88 py-4">
      <section
        aria-label={closed ? 'Closed poll' : 'Active poll'}
        onFocus={(e) => {
          // Nowhere, if the page moved the focus here from something that it removed.
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
            cameFromRef.current = e.relatedTarget as HTMLElement;
          }
        }}
        className="pointer-events-auto flex
                   max-h-[calc(100dvh-var(--spacing-top-bar)-2.5rem-var(--tcq-top-strips-height,0px)-var(--tcq-dock-height,0px))]
                   flex-col overflow-y-auto rounded-panel border border-stone-200 bg-white shadow-xl transition-[opacity,translate]
                   duration-200 ease-out motion-reduce:transition-none dark:border-stone-700 dark:bg-stone-900
                   dark:shadow-stone-950/50 starting:translate-y-2 starting:opacity-0"
      >
        <PollReactions compact {...contents} />
      </section>
    </div>
  );
}
