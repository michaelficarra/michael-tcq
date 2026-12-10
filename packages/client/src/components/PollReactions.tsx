/**
 * The running poll, the content of the active-poll dialog: a dialog centred
 * over whichever tab is open on wider screens, and a sheet risen from the
 * bottom edge on phones (see `.tcq-sheet` in index.css).
 *
 * The poll's topic heads it ("Poll" if it has none), beside **Hide**, which
 * puts the poll away for this viewer until they bring it back with the Vote
 * in `PollPill` or `PollBar`. The heading is where focus starts as the dialog
 * opens (see `dialogTitleFocus`): a focus ring on an option would look like a
 * vote already cast, and a stray Space would cast one, or hide the poll. On
 * phones a grab handle tops the sheet, and a swipe down on the handle or the
 * heading hides the poll too.
 *
 * Below are how long the poll has been open and how many people have voted,
 * with the chair's Copy Results and Stop Poll at the end of the line, where
 * they stay in reach however many options the poll has. Then each option is
 * a row: its emoji and label, a bar for its count, and the count. The bars
 * are scaled to the leading option (see `PollResultBar`), so they don't show
 * how much of the room voted; the voter count does.
 *
 * Clicking a row toggles the user's reaction to that option. A row the user
 * has chosen is filled teal, ticked, and labelled in bold, so that it never
 * looks like a row that only has focus, which is drawn with the app's focus
 * ring alone. Hovering a row shows the names of the users who chose it.
 */

import { userKey, type UserKey } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { countVoters } from '../lib/poll.js';
import { CountUpTimer } from './CountUpTimer.js';
import { CopyButton } from './CopyButton.js';
import { MinusIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { SheetHandle } from './PollSummary.js';
import { PollResultBar } from './PollResultBar.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';

const SELECTED_ROW = 'border-teal-600 dark:border-teal-500 bg-teal-50 dark:bg-teal-900/30';
const UNSELECTED_ROW =
  'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-50 dark:hover:bg-stone-800';

interface PollReactionsProps {
  /** Hide the poll from this viewer. */
  onHide: () => void;
}

export function PollReactions({ onHide }: PollReactionsProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();
  // The sheet follows the swipe down, and stays where it is let go as it
  // closes, rather than jumping back first.
  const swipe = useSheetSwipe({ direction: 'down', onSwipe: onHide, follow: (header) => header.closest('dialog') });

  if (!meeting || !meeting.poll || meeting.poll.options.length === 0) {
    return null;
  }
  const poll = meeting.poll;
  const viewerKey = user ? userKey(user) : undefined;

  // Who chose each option, by option ID.
  const reactorsByOption = new Map<string, UserKey[]>(poll.options.map((option) => [option.id, []]));
  for (const reaction of poll.reactions) {
    reactorsByOption.get(reaction.optionId)?.push(reaction.userId);
  }
  const countOf = (optionId: string) => reactorsByOption.get(optionId)?.length ?? 0;
  const mostVotes = Math.max(0, ...poll.options.map((option) => countOf(option.id)));

  /** Toggle a reaction for the current user on the given option. */
  function handleReact(optionId: string) {
    socket?.emit('poll:react', { optionId });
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
    <div>
      {/* The sheet's top, which a swipe down lowers on phones. */}
      <div {...swipe} className="max-sm:touch-none max-sm:select-none">
        <SheetHandle className="mb-3 sm:hidden" />
        <div className="flex items-start gap-3">
          <h2
            {...dialogTitleFocus}
            className="min-w-0 flex-1 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200"
          >
            {poll.topic ? <InlineMarkdown>{poll.topic}</InlineMarkdown> : 'Poll'}
          </h2>
          <button
            type="button"
            onClick={onHide}
            className="mt-0.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-stone-300 px-2 py-0.5
                       text-sm text-stone-600 transition-colors hover:bg-stone-100 dark:border-stone-600 dark:text-stone-300
                       dark:hover:bg-stone-800"
          >
            <MinusIcon className="h-4 w-4" />
            Hide
          </button>
        </div>
      </div>

      <div className="mt-1 mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-stone-600 dark:text-stone-300">
          {/* An empty className drops the timer's own size and colour, so it
              matches the voter count beside it. */}
          <CountUpTimer since={poll.startTime} className="" /> · <span>{countVoters(poll)} voted</span>
        </p>
        {isChair && (
          <div className="ml-auto flex gap-2">
            <CopyButton
              getText={resultsAsText}
              className="border border-stone-300 dark:border-stone-600 rounded px-3 py-1 text-sm
                         text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer"
            >
              Copy Results
            </CopyButton>
            <button
              type="button"
              onClick={() => socket?.emit('poll:stop')}
              className="bg-red-600 hover:bg-red-700 dark:bg-red-700 dark:hover:bg-red-800 text-white rounded px-3 py-1 text-sm
                         transition-colors cursor-pointer"
            >
              Stop Poll
            </button>
          </div>
        )}
      </div>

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
          const names = reactors.map((key) => meeting.users[key]?.name ?? key).join(', ');
          const label = localiseDateTimes(option.label);

          return (
            <button
              key={option.id}
              type="button"
              onClick={() => handleReact(option.id)}
              title={names || label}
              aria-label={`${label}: ${count}`}
              aria-pressed={isSelected}
              // At least 44px tall on phones, to suit a thumb.
              className={`col-span-full grid grid-cols-subgrid items-center rounded-lg border px-3 py-2 text-left text-sm
                          transition-colors cursor-pointer max-sm:min-h-11 ${isSelected ? SELECTED_ROW : UNSELECTED_ROW}`}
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
            </button>
          );
        })}
      </div>
    </div>
  );
}
