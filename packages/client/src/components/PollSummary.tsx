/**
 * The running poll in brief, which stays on the Queue tab while the poll
 * itself is hidden (see `PollReactions`) and brings it back with **Vote**.
 *
 * - **`PollPill`**, on wider screens, sits at the end of the now card's
 *   agenda strip: "Poll · 12 voted", then Vote.
 * - **`PollBar`**, on phones, is a row at the foot of the tab, above the
 *   chair dock: a grab handle, then "Poll", how long the poll has run, how
 *   many have voted, and Vote. A swipe up raises the poll too, as the
 *   handle suggests.
 *
 * Both render for as long as a poll runs, open or hidden; CSS shows the one
 * that suits the screen. While the poll is open it covers them, but they
 * stay mounted: the open poll's dialog gives focus back to the Vote that
 * opened it as it closes, and the page doesn't shift as the poll is hidden
 * and shown. In each, a pseudo-element stretches Vote over the whole pill or
 * bar, so all of it can be clicked, while assistive technology finds one
 * button named Vote, described by the summary beside it.
 */

import { useId } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { countVoters } from '../lib/poll.js';
import { CountUpTimer } from './CountUpTimer.js';
import { ChartBarIcon, ChevronDownIcon } from './icons.js';

interface PollSummaryProps {
  /** Show the hidden poll. */
  onShow: () => void;
}

/** The grab handle at the top of the poll's sheet and bar on phones. */
export function SheetHandle({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`mx-auto h-1 w-9 rounded-full bg-stone-300 dark:bg-stone-600 ${className}`} />
  );
}

/** The poll's pill in the now card's agenda strip, shown on wider screens. */
export function PollPill({ onShow, className = '' }: PollSummaryProps & { className?: string }) {
  const { meeting } = useMeetingState();
  const summaryId = useId();
  if (!meeting?.poll) return null;

  return (
    <div
      className={`relative hidden items-center gap-1.5 rounded-full border border-teal-300 bg-teal-50 py-0.5 pr-0.5 pl-2
                  text-xs font-medium text-teal-800 transition-colors has-[button:hover]:bg-teal-100 sm:inline-flex
                  dark:border-teal-700 dark:bg-teal-950/40 dark:text-teal-200 dark:has-[button:hover]:bg-teal-950/70
                  ${className}`}
    >
      <ChartBarIcon className="h-3.5 w-3.5 shrink-0" />
      <span id={summaryId}>Poll · {countVoters(meeting.poll)} voted</span>
      <button
        type="button"
        onClick={onShow}
        aria-describedby={summaryId}
        className="cursor-pointer rounded-full bg-teal-700 px-2.5 py-0.5 font-semibold text-white
                   after:absolute after:inset-0 after:rounded-full
                   focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                   dark:focus-visible:ring-offset-stone-900"
      >
        Vote
      </button>
    </div>
  );
}

/** The poll's bar at the foot of the Queue tab, shown on phones. */
export function PollBar({ onShow }: PollSummaryProps) {
  const { meeting } = useMeetingState();
  const summaryId = useId();
  // The poll's dialog is light-dismissed by a pointerup outside it, and the
  // pointerup that ends the swipe is one. Shown during it, the dialog would
  // close again at once, so it is shown once the swipe's events are over.
  const swipe = useSheetSwipe({ direction: 'up', onSwipe: () => window.setTimeout(onShow) });
  if (!meeting?.poll) return null;
  const poll = meeting.poll;

  return (
    <section
      aria-label="Poll"
      {...swipe}
      className="relative touch-none border-t border-stone-200 bg-white px-4 pt-1.5 pb-2.5 select-none
                 shadow-[0_-4px_6px_-2px_rgb(0_0_0/0.06)] sm:hidden dark:border-stone-700 dark:bg-stone-900"
    >
      <SheetHandle />
      <div className="mt-1.5 flex items-center gap-2">
        <ChartBarIcon className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-300" />
        <p id={summaryId} className="min-w-0 flex-1 truncate text-sm text-stone-600 dark:text-stone-300">
          <span className="text-xs font-bold tracking-wider text-teal-800 uppercase dark:text-teal-200">Poll</span>{' '}
          {/* An empty className drops the timer's own size and colour, so
              it matches the voter count beside it. */}
          <CountUpTimer since={poll.startTime} className="" /> · {countVoters(poll)} voted
        </p>
        <button
          type="button"
          onClick={onShow}
          aria-describedby={summaryId}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-teal-700 px-3 py-1.5 text-sm
                     font-semibold text-white transition-colors after:absolute after:inset-0 hover:bg-teal-800
                     focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                     dark:focus-visible:ring-offset-stone-900"
        >
          Vote
          {/* Points up: the poll rises from here. */}
          <ChevronDownIcon className="h-4 w-4 rotate-180" />
        </button>
      </div>
    </section>
  );
}
