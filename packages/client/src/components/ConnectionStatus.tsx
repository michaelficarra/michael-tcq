/**
 * The meeting's connection status in words: "Live", "Disconnected", or
 * "Connecting…", after a coloured dot. The word, not the colour, carries the
 * meaning, so it reads the same to colour-blind and screen-reader users.
 * Where room is short (see `short`), the connection count can stand for
 * "Live", as neither of the other two states has one.
 *
 * Shown in the nav, and in the bottom-right corner during presentation mode,
 * where the nav is hidden. While connected, the number of active connections
 * to the meeting follows the word in parentheses; the tooltip and a
 * screen-reader suffix say what the number counts. Only the word is a live
 * region, so a lost connection is announced but people joining and leaving
 * are not.
 */

interface ConnectionStatusProps {
  connected: boolean;
  /**
   * Number of active socket connections in the meeting room, this one
   * included; 0 until the server first sends it, when no count is shown.
   */
  activeConnections: number;
  /**
   * True until the meeting first loads. A missing connection then means it
   * hasn't been made yet rather than that it was lost, so the label says
   * "Connecting…" instead of "Disconnected".
   */
  connecting?: boolean;
  /** Shorten "Live (12)" to "12", leaving "Live" to screen readers. */
  short?: boolean;
}

export function ConnectionStatus({
  connected,
  activeConnections,
  connecting = false,
  short = false,
}: ConnectionStatusProps) {
  const showCount = connected && activeConnections > 0;
  const count = `${activeConnections} active participant connection${activeConnections === 1 ? '' : 's'}`;

  let word: string;
  let title: string;
  let tone: string;
  let dot: string;
  if (connected) {
    word = 'Live';
    title = showCount ? `Connected — ${count}` : 'Connected';
    tone = 'text-green-700 dark:text-green-400';
    dot = 'bg-green-500';
  } else if (connecting) {
    word = 'Connecting…';
    title = 'Connecting to server';
    tone = 'text-stone-500 dark:text-stone-400';
    dot = 'bg-stone-400';
  } else {
    word = 'Disconnected';
    title = 'Disconnected from server';
    tone = 'text-red-700 dark:text-red-400';
    dot = 'bg-red-500';
  }

  return (
    <span title={title} className={`inline-flex items-center gap-1.5 text-sm font-medium cursor-default ${tone}`}>
      <span aria-hidden="true" className={`w-2 h-2 rounded-full transition-colors ${dot}`} />
      {/* The word goes only where the count is there to stand for it: the dot alone would leave its colour to say
          whether the meeting is live. */}
      <span role="status" className={short && showCount ? 'sr-only' : undefined}>
        {word}
      </span>
      {showCount && (
        <>
          {/* Digits of equal width, so that the status changes width only when the count gains or loses a digit.
              The margin narrows the row's gap to about a word space, so that the count reads as part of the label. */}
          <span aria-hidden="true" className="-ml-0.5 tabular-nums">
            {short ? activeConnections : `(${activeConnections})`}
          </span>
          <span className="sr-only"> — {count}</span>
        </>
      )}
    </span>
  );
}
