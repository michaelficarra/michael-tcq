/**
 * The running poll, the content of the active-poll modal.
 *
 * The poll's topic, if it has one, heads it. Below that are how long the
 * poll has been open and how many people have voted, with the chair's Copy
 * Results and Stop Poll at the end of the line, where they stay in reach
 * however many options the poll has. Then each option is a row: its emoji
 * and label, a bar for its count, and the count. The bars are scaled to the
 * leading option (see `PollResultBar`), so they don't show how much of the
 * room voted; the voter count does.
 *
 * Clicking a row toggles the user's reaction to that option, and the rows
 * the user has chosen are highlighted and ticked. Hovering a row shows the
 * names of the users who chose it.
 */

import { userKey, type UserKey } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { CountUpTimer } from './CountUpTimer.js';
import { CopyButton } from './CopyButton.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { PollResultBar } from './PollResultBar.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';

const SELECTED_ROW = 'border-teal-400 dark:border-teal-600 bg-teal-50 dark:bg-teal-900/30';
const UNSELECTED_ROW =
  'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-50 dark:hover:bg-stone-800';

export function PollReactions() {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();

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
  const voters = new Set(poll.reactions.map((reaction) => reaction.userId)).size;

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
      {poll.topic && (
        <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200">
          <InlineMarkdown>{poll.topic}</InlineMarkdown>
        </h2>
      )}

      <div className="mt-1 mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm text-stone-600 dark:text-stone-300">
          {/* An empty className drops the timer's own size and colour, so it
              matches the voter count beside it. */}
          <CountUpTimer since={poll.startTime} className="" /> ·{' '}
          <span>
            {voters} voter{voters !== 1 ? 's' : ''}
          </span>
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
              className={`col-span-full grid grid-cols-subgrid items-center rounded-lg border px-3 py-2 text-left text-sm
                          transition-colors cursor-pointer ${isSelected ? SELECTED_ROW : UNSELECTED_ROW}`}
            >
              <span className="flex gap-2 text-stone-800 dark:text-stone-100">
                <span className="shrink-0">{option.emoji}</span>
                <span className="min-w-0 wrap-break-word">
                  <LocalisedText>{option.label}</LocalisedText>
                </span>
              </span>
              <PollResultBar count={count} mostVotes={mostVotes} />
              <span className="flex items-center justify-end gap-1.5 font-semibold tabular-nums text-stone-700 dark:text-stone-200">
                {/* Always laid out, so ticking a row doesn't widen the count
                    column and shorten every bar. */}
                <span aria-hidden="true" className={isSelected ? 'text-teal-700 dark:text-teal-300' : 'invisible'}>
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
