/**
 * The meeting's connection status in words: "Live", "Disconnected", or
 * "Connecting…", after a coloured dot. The word, not the colour, carries the
 * meaning, so it reads the same to colour-blind and screen-reader users.
 *
 * Shown in the nav, and in the bottom-right corner during presentation mode,
 * where the nav is hidden. While connected, the tooltip and a screen-reader
 * suffix give the number of active connections to the meeting. Only the word
 * is a live region, so a lost connection is announced but people joining
 * and leaving are not.
 */

interface ConnectionStatusProps {
  connected: boolean;
  /** Number of active socket connections in the meeting room. */
  activeConnections: number;
  /**
   * True until the meeting first loads. A missing connection then means it
   * hasn't been made yet rather than that it was lost, so the label says
   * "Connecting…" instead of "Disconnected".
   */
  connecting?: boolean;
}

export function ConnectionStatus({ connected, activeConnections, connecting = false }: ConnectionStatusProps) {
  const count = `${activeConnections} active participant connection${activeConnections === 1 ? '' : 's'}`;

  let word: string;
  let title: string;
  let tone: string;
  let dot: string;
  if (connected) {
    word = 'Live';
    title = `Connected — ${count}`;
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
      <span role="status">{word}</span>
      {connected && <span className="sr-only"> — {count}</span>}
    </span>
  );
}
