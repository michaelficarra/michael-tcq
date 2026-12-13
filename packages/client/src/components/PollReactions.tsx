/**
 * The running poll, wherever it is drawn: `compact` in the card beside the
 * page's content on wider screens (see `PollCard`), and otherwise in the
 * active-poll dialog, which is a sheet risen from the bottom edge on phones
 * (see `.tcq-sheet` in index.css) and centred in presentation mode.
 *
 * The poll's topic heads it ("Poll" if it has none), beside **Hide**, which
 * puts the poll away for this viewer until they bring it back with the Vote
 * in `PollBar`. The heading is where focus starts as the dialog
 * opens (see `dialogTitleFocus`): a focus ring on an option would look like a
 * vote already cast, and a stray Space would cast one, or hide the poll. On
 * phones a grab handle tops the sheet, and a swipe down on the handle or the
 * heading hides the poll too.
 *
 * Below are how long the poll has been open and how many people have voted.
 * Then each option is a row: its emoji and label, a bar for its count, and
 * the count. The bars are scaled to the leading option (see `PollResultBar`),
 * so they don't show how much of the room voted; the voter count does.
 *
 * The chair's Copy Results and Stop Poll are in a footer below the options,
 * so that Stop Poll, which ends the poll for everyone, is well away from Hide.
 *
 * Options that don't fit scroll, under a scrollbar that always shows (see
 * `ScrollPane`), between the header and the footer, which stay put. The
 * question takes up at most a quarter of the screen's height, to leave room
 * for the options, and scrolls by itself if it is longer.
 *
 * Clicking a row toggles the user's reaction to that option. A row the user
 * has chosen is filled teal, ticked, and labelled in bold, so that it never
 * looks like a row that only has focus, which is drawn with the app's focus
 * ring alone. Hovering a row shows the names of the users who chose it.
 * Without a connection, the rows are greyed out, as is Stop Poll.
 */

import type { RefObject } from 'react';
import { userKey, type UserKey } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { countVoters } from '../lib/poll.js';
import { ActionButton } from './ActionButton.js';
import { CountUpTimer } from './CountUpTimer.js';
import { CopyButton } from './CopyButton.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { PollResultBar } from './PollResultBar.js';
import { ScrollPane } from './ScrollPane.js';
import { SheetHandle } from './SheetHandle.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';
import { nameIn } from '../lib/userNames.js';

const SELECTED_ROW = 'border-teal-600 dark:border-teal-500 bg-teal-50 dark:bg-teal-900/30';
const UNSELECTED_ROW =
  'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 ' +
  'not-aria-disabled:hover:bg-stone-50 dark:not-aria-disabled:hover:bg-stone-800';

interface PollReactionsProps {
  /** Hide the poll from this viewer. */
  onHide: () => void;
  /** Draw it for the card, which is narrower than the dialog and, unlike it, takes no focus as it opens. */
  compact?: boolean;
  /** Set to the heading when `compact`, for the card's owner to focus. */
  titleRef?: RefObject<HTMLHeadingElement | null>;
}

export function PollReactions({ onHide, compact = false, titleRef }: PollReactionsProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();
  const cannotVote = useDisconnectedReason('vote');
  const disconnected = useDisconnectedReason();
  // The sheet follows the swipe down, and stays where it is let go as it
  // closes, rather than jumping back first.
  const swipe = useSheetSwipe({ direction: 'down', onSwipe: onHide, follow: (header) => header.closest('dialog') });

  if (!meeting || !meeting.poll || meeting.poll.options.length === 0) {
    return null;
  }
  const poll = meeting.poll;
  const viewerKey = user ? userKey(user) : undefined;
  // The same for the header, the options, and the footer, whose edges line up.
  const paddingX = compact ? 'px-4' : 'px-4 sm:px-6';

  // Who chose each option, by option ID.
  const reactorsByOption = new Map<string, UserKey[]>(poll.options.map((option) => [option.id, []]));
  for (const reaction of poll.reactions) {
    reactorsByOption.get(reaction.optionId)?.push(reaction.userId);
  }
  const countOf = (optionId: string) => reactorsByOption.get(optionId)?.length ?? 0;
  const mostVotes = Math.max(0, ...poll.options.map((option) => countOf(option.id)));

  /** Choose the given option for the current user, or withdraw their choice of it. */
  function handleReact(optionId: string, reacted: boolean) {
    socket?.emit('poll:react', { optionId, reacted });
  }

  /**
   * The poll results as text — each option on its own line with its emoji,
   * label, and count, sorted by count descending. Fed to {@link CopyButton},
   * which owns the clipboard write and the "Copied" confirmation.
   */
  function resultsAsText(): string {
    return poll.options
      .map((option) => ({ emoji: option.emoji, label: option.label, count: countOf(option.id) }))
      .sort((a, b) => b.count - a.count)
      .map((r) => `${r.emoji} ${r.label}: ${r.count}`)
      .join('\n');
  }

  return (
    <div className="flex min-h-0 flex-col">
      {/* The sheet's top, which a swipe down lowers on phones. */}
      <div
        {...swipe}
        className={`shrink-0 max-sm:touch-none max-sm:select-none ${paddingX} ${compact ? 'pt-4' : 'pt-2 sm:pt-6'}`}
      >
        <SheetHandle className="mb-3 sm:hidden" />
        <div className="flex items-start">
          <ScrollPane className="max-h-[25dvh] min-w-0 flex-1" contentClassName="pr-4">
            {/* A question long enough to scroll is for a finger to scroll,
                not to swipe the sheet down by. That needs stating on the
                heading, because a scroller turns touch scrolling back on for
                what is inside it, whatever the elements around it say. */}
            <h2
              {...(compact ? { ref: titleRef, tabIndex: -1 } : dialogTitleFocus)}
              className={`font-semibold text-stone-800 outline-none max-sm:touch-none max-sm:in-data-overflows:touch-auto
                          dark:text-stone-200 ${compact ? 'text-base' : 'text-lg'}`}
            >
              {poll.topic ? <InlineMarkdown>{poll.topic}</InlineMarkdown> : 'Poll'}
            </h2>
          </ScrollPane>
          <button
            type="button"
            onClick={onHide}
            // Filled, and without an icon: an outline around a lone symbol
            // would look like a shortcut's keycap (see `KeyHint`).
            className="shrink-0 cursor-pointer rounded bg-stone-100 px-3 py-1 text-sm font-medium text-stone-700
                       transition-colors hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-200
                       dark:hover:bg-stone-700"
          >
            Hide
          </button>
        </div>
      </div>

      <p className={`mt-1 mb-2 shrink-0 text-sm text-stone-600 dark:text-stone-300 ${paddingX}`}>
        {/* An empty className drops the timer's own size and colour, so it
            matches the voter count beside it. */}
        <CountUpTimer since={poll.startTime} className="" /> · <span>{countVoters(poll)} voted</span>
      </p>

      {/* While the options scroll, a rule like the footer's marks the edge
          they scroll under. In a window too short for the rest of the poll
          and 2 options, they stop shrinking, and the whole dialog or card
          scrolls. */}
      <ScrollPane
        className="min-h-24 border-stone-200 data-overflows:border-t dark:border-stone-700"
        contentClassName={`pt-2 pb-4 ${paddingX} ${isChair || compact ? '' : 'sm:pb-6'}`}
      >
        {/* Each row is a subgrid of this grid, so the bars all start where the
            longest label ends, which is at most 60% of the way across. */}
        <div
          role="group"
          aria-label="Poll reactions"
          className="grid grid-cols-[fit-content(60%)_1fr_auto] gap-x-3 gap-y-1.5"
        >
          {poll.options.map((option) => {
            const reactors = reactorsByOption.get(option.id) ?? [];
            const count = reactors.length;
            const isSelected = viewerKey !== undefined && reactors.includes(viewerKey);
            const names = reactors.map((key) => nameIn(meeting.users, key)).join(', ');
            const label = localiseDateTimes(option.label);

            return (
              <ActionButton
                key={option.id}
                onClick={() => handleReact(option.id, !isSelected)}
                unavailable={cannotVote}
                title={names || label}
                aria-label={`${label}: ${count}`}
                aria-pressed={isSelected}
                // At least 44px tall on phones, to suit a thumb.
                className={`col-span-full grid grid-cols-subgrid items-center rounded-lg border px-3 text-left text-sm
                            transition-colors cursor-pointer aria-disabled:cursor-not-allowed
                            aria-disabled:opacity-50 max-sm:min-h-11 ${compact ? 'py-1.5' : 'py-2'}
                            ${isSelected ? SELECTED_ROW : UNSELECTED_ROW}`}
              >
                <span className="flex gap-2 text-stone-800 dark:text-stone-100">
                  <span className="shrink-0">{option.emoji}</span>
                  {/* The hidden `::after`, a bold copy of the label, keeps the
                      label as wide as it is in bold, so choosing the longest
                      option doesn't widen the label column and move every bar. */}
                  <span
                    data-label={label}
                    className={`min-w-0 wrap-break-word after:invisible after:block after:h-0 after:overflow-hidden
                                after:font-semibold after:content-[attr(data-label)] ${isSelected ? 'font-semibold' : ''}`}
                  >
                    <LocalisedText>{option.label}</LocalisedText>
                  </span>
                </span>
                <PollResultBar count={count} mostVotes={mostVotes} />
                <span
                  className={`flex items-center justify-end gap-1.5 font-semibold tabular-nums ${
                    isSelected ? 'text-teal-700 dark:text-teal-300' : 'text-stone-700 dark:text-stone-200'
                  }`}
                >
                  {/* Always laid out, so ticking a row doesn't widen the count
                      column and shorten every bar. */}
                  <span aria-hidden="true" className={isSelected ? undefined : 'invisible'}>
                    ✓
                  </span>
                  <span className="min-w-[2ch] text-right">{count}</span>
                </span>
              </ActionButton>
            );
          })}
        </div>
      </ScrollPane>

      {isChair && (
        <div
          className={`flex shrink-0 justify-end gap-2 border-t border-stone-200 py-3 dark:border-stone-700 ${paddingX}`}
        >
          <CopyButton
            getText={resultsAsText}
            className="border border-stone-300 dark:border-stone-600 rounded px-3 py-1 text-sm
                       text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer"
          >
            Copy Results
          </CopyButton>
          <ActionButton
            onClick={() => socket?.emit('poll:stop')}
            unavailable={disconnected}
            className="bg-red-600 not-aria-disabled:hover:bg-red-700 dark:bg-red-700 dark:not-aria-disabled:hover:bg-red-800
                       text-white rounded px-3 py-1 text-sm transition-colors cursor-pointer
                       aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            Stop Poll
          </ActionButton>
        </div>
      )}
    </div>
  );
}
