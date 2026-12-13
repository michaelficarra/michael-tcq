/**
 * The running poll in brief, which stays in view while the poll itself is
 * hidden (see `PollReactions`) and brings it back with **Vote**: a bar that is
 * the top row of the meeting's footer, below every tab and above the entry
 * buttons and the chair dock. It says "Poll", the question if it has one, how
 * long the poll has run, and how many have voted.
 *
 * On a phone the bar leaves out the question, for room, and has a grab
 * handle: a swipe up raises the poll too, as the handle suggests, since the
 * poll is a sheet there. In presentation mode it is drawn at the scale of the
 * Queue tab's stage, as the poll is, so that the room can read it.
 *
 * On wider screens the open poll is a card that leaves the page in view (see
 * `PollCard`), so the footer leaves the bar out until the card is hidden,
 * rather than show the poll twice. On phones and in presentation mode, where
 * the open poll is a dialog that covers the bar, the bar stays mounted: the
 * dialog gives focus back to the Vote that opened it as it closes, and the
 * page doesn't shift as the poll is hidden and shown. The bar can be clicked
 * anywhere (see `pressAnywhere`), while assistive technology finds one button
 * named Vote, described as the poll's. The description leaves out the time and
 * the count, which change by themselves: some screen readers read a focused
 * control's description again each time it changes.
 */

import { useId, type RefObject } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { countVoters } from '../lib/poll.js';
import { pressAnywhere } from '../lib/pressAnywhere.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { CountUpTimer } from './CountUpTimer.js';
import { ChartBarIcon, ChevronDownIcon } from './icons.js';

/** The grab handle at the top of the poll's sheet and bar on phones. */
export function SheetHandle({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`mx-auto h-1 w-9 rounded-full bg-stone-300 dark:bg-stone-600 ${className}`} />
  );
}

interface PollBarProps {
  /** Show the hidden poll. */
  onShow: () => void;
  /** Draw the bar at the scale of presentation mode's stage. */
  presenting: boolean;
  /** Set to the Vote button, for focus to go to as the bar takes the card's place. */
  voteRef?: RefObject<HTMLButtonElement | null>;
}

export function PollBar({ onShow, presenting, voteRef }: PollBarProps) {
  const { meeting } = useMeetingState();
  const labelId = useId();
  const questionId = useId();
  // The poll's dialog is light-dismissed by a pointerup outside it, and the
  // pointerup that ends the swipe is one. Shown during it, the dialog would
  // close again at once, so it is shown once the swipe's events are over.
  const swipe = useSheetSwipe({ direction: 'up', onSwipe: () => window.setTimeout(onShow) });
  if (!meeting?.poll) return null;
  const poll = meeting.poll;
  // As text, so that clicking any of it shows the poll.
  const question = poll.topic && plainDisplayText(poll.topic);

  return (
    <section
      aria-label="Poll"
      {...swipe}
      onClick={pressAnywhere}
      className={`group/bar cursor-pointer border-t border-stone-200 bg-white px-6 py-1.5 select-none max-sm:touch-none max-sm:px-4
                  max-sm:pb-2.5 dark:border-stone-700 dark:bg-stone-900 ${presenting ? 'tcq-stage' : ''}`}
    >
      <SheetHandle className="sm:hidden" />
      <div className="flex items-center gap-3 max-sm:mt-1.5 max-sm:gap-2">
        <ChartBarIcon className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-300" />
        <p
          className="flex min-w-0 flex-1 items-center gap-3 text-sm whitespace-nowrap text-stone-600 max-sm:gap-1.5
                     dark:text-stone-300"
        >
          <span id={labelId} className="text-xs font-bold tracking-wider text-teal-800 uppercase dark:text-teal-200">
            Poll
          </span>{' '}
          {question && (
            <span
              id={questionId}
              title={question}
              className="min-w-0 truncate font-medium text-stone-800 max-sm:hidden dark:text-stone-100"
            >
              {question}
            </span>
          )}{' '}
          <span className="shrink-0 sm:ml-auto">
            {/* An empty className drops the timer's own size and colour, so
                it matches the voter count beside it. */}
            <CountUpTimer since={poll.startTime} className="" /> · {countVoters(poll)} voted
          </span>
        </p>
        <button
          ref={voteRef}
          type="button"
          onClick={onShow}
          aria-describedby={question ? `${labelId} ${questionId}` : labelId}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-teal-700 px-4 py-1.5 text-sm
                     font-semibold text-white transition-colors group-hover/bar:bg-teal-800 max-sm:px-3"
        >
          Vote
          {/* Points up: the sheet rises from here. */}
          <ChevronDownIcon className="h-4 w-4 rotate-180 sm:hidden" />
        </button>
      </div>
    </section>
  );
}
