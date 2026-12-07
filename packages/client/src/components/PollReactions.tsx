/**
 * Poll reactions panel — displays during an active poll.
 *
 * Shows a button for each custom option with its emoji, label, and
 * reaction count. Clicking a button toggles the user's reaction.
 * Hovering shows a tooltip with the names of users who reacted.
 *
 * Chairs also see a "Copy Results" button that copies a summary
 * of the results to the clipboard, sorted by count descending.
 */

import { userKey } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { CountUpTimer } from './CountUpTimer.js';
import { CopyButton } from './CopyButton.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';

export function PollReactions() {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();

  if (!meeting || !meeting.poll || meeting.poll.options.length === 0) {
    return null;
  }
  const poll = meeting.poll;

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
    // Build a sorted summary: count reactions per option, sort descending
    const results = poll.options
      .map((option) => {
        const count = poll.reactions.filter((r) => r.optionId === option.id).length;
        return { emoji: option.emoji, label: option.label, count };
      })
      .sort((a, b) => b.count - a.count);

    return results.map((r) => `${r.emoji} ${r.label}: ${r.count}`).join('\n');
  }

  return (
    <div>
      {/* Poll topic and timer */}
      <div className="flex items-center gap-3 mb-4">
        {poll.topic && (
          <p className="text-stone-800 dark:text-stone-200 font-medium">
            <InlineMarkdown>{poll.topic}</InlineMarkdown>
          </p>
        )}
        <span className="ml-auto">
          <CountUpTimer since={poll.startTime} />
        </span>
      </div>

      {/* Reaction buttons */}
      <div className="flex flex-wrap gap-3 justify-center" role="group" aria-label="Poll reactions">
        {poll.options.map((option) => {
          // Count how many users reacted to this option
          const reactionsForOption = poll.reactions.filter((r) => r.optionId === option.id);
          const count = reactionsForOption.length;

          // Check if the current user has reacted to this option
          const isSelected = user && reactionsForOption.some((r) => r.userId === userKey(user));

          // Build the tooltip showing who reacted
          const names = reactionsForOption.map((r) => meeting.users[r.userId]?.name ?? r.userId).join(', ');
          const label = localiseDateTimes(option.label);

          return (
            <button
              key={option.id}
              onClick={() => handleReact(option.id)}
              title={names || label}
              aria-label={`${label}: ${count}`}
              aria-pressed={!!isSelected}
              className={`flex flex-col items-center px-3 py-2 rounded-lg border
                         transition-colors cursor-pointer min-w-[5rem]
                         ${
                           isSelected
                             ? 'border-teal-400 dark:border-teal-600 bg-teal-50 dark:bg-teal-900/30'
                             : 'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-50 dark:hover:bg-stone-800'
                         }`}
            >
              {/* Label above the emoji */}
              <span className="text-[10px] font-medium text-stone-500 dark:text-stone-400 mb-0.5 leading-tight">
                <LocalisedText>{option.label}</LocalisedText>
              </span>
              {/* Emoji and count */}
              <span className="text-lg leading-none">{option.emoji}</span>
              <span className="text-xs font-semibold text-stone-600 dark:text-stone-400 mt-0.5">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Chair actions — Copy Results and Stop Poll */}
      {isChair && (
        <div className="flex gap-2 mt-5 justify-center">
          <CopyButton
            getText={resultsAsText}
            className="border border-stone-300 dark:border-stone-600 rounded px-3 py-1 text-sm
                       text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer"
          >
            Copy Results
          </CopyButton>
          <button
            onClick={() => socket?.emit('poll:stop')}
            className="bg-red-600 hover:bg-red-700 dark:bg-red-700 dark:hover:bg-red-800 text-white rounded px-3 py-1 text-sm
                       transition-colors cursor-pointer"
          >
            Stop Poll
          </button>
        </div>
      )}
    </div>
  );
}
