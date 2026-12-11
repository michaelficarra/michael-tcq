interface StatusProps {
  title: string;
  /** Text colour classes. */
  tone: string;
  /** Background colour class of the dot. */
  dot: string;
  word: string;
  /** Number of connections to show after the word, if any. */
  connections?: number;
  /** Whether to let the number of connections, if any, stand for the word, leaving the word to screen readers. */
  short?: boolean;
  /** Whether to announce changes of the word to screen readers. */
  announce?: boolean;
}

/** What a number of connections counts, in words. */
function connectionsInWords(connections: number): string {
  return `${connections} active participant connection${connections === 1 ? '' : 's'}`;
}

/**
 * The look of every status here: a coloured dot, a word, and the number of
 * connections in parentheses. The word, not the colour, carries the meaning,
 * so it reads the same to colour-blind and screen-reader users. Where room is
 * short (see `short`), the number can stand for "Live", the only word that has
 * one. A screen-reader suffix says what the number counts. Only the word is a
 * live region, so a lost connection is announced but people joining and
 * leaving are not.
 */
function Status({ title, tone, dot, word, connections, short = false, announce = false }: StatusProps) {
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 text-sm font-medium cursor-default ${tone}`}>
      <span aria-hidden="true" className={`w-2 h-2 rounded-full transition-colors ${dot}`} />
      {/* The word goes only where the count is there to stand for it: the dot alone would leave its colour to say
          whether the meeting is live. */}
      <span
        role={announce ? 'status' : undefined}
        className={short && connections !== undefined ? 'sr-only' : undefined}
      >
        {word}
      </span>
      {connections !== undefined && (
        <>
          {/* Digits of equal width, so that the status changes width only when the count gains or loses a digit.
              The margin narrows the row's gap to about a word space, so that the count reads as part of the label. */}
          <span aria-hidden="true" className="-ml-0.5 tabular-nums">
            {short ? connections : `(${connections})`}
          </span>
          <span className="sr-only"> — {connectionsInWords(connections)}</span>
        </>
      )}
    </span>
  );
}

/** The word and colours that mean "live", for a connection and for a meeting alike. */
const LIVE = { word: 'Live', tone: 'text-green-700 dark:text-green-400', dot: 'bg-green-500' };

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

/**
 * The viewer's connection to the meeting in words: "Live", "Disconnected", or
 * "Connecting…". Shown in the nav, and in the bottom-right corner during
 * presentation mode, where the nav is hidden. While connected, the number of
 * active connections to the meeting follows the word.
 */
export function ConnectionStatus({
  connected,
  activeConnections,
  connecting = false,
  short = false,
}: ConnectionStatusProps) {
  if (connected) {
    const connections = activeConnections > 0 ? activeConnections : undefined;
    const title = connections === undefined ? 'Connected' : `Connected — ${connectionsInWords(connections)}`;
    return <Status {...LIVE} title={title} connections={connections} short={short} announce />;
  }
  if (connecting) {
    return (
      <Status
        word="Connecting…"
        title="Connecting to server"
        tone="text-stone-500 dark:text-stone-400"
        dot="bg-stone-400"
        announce
      />
    );
  }
  return (
    <Status
      word="Disconnected"
      title="Disconnected from server"
      tone="text-red-700 dark:text-red-400"
      dot="bg-red-500"
      announce
    />
  );
}

/**
 * That a meeting is live, with its number of connections, to someone who isn't
 * in it, such as a visitor deciding whether to sign in. It looks as the
 * meeting's own `ConnectionStatus` will once they join.
 */
export function MeetingLiveStatus({ connections }: { connections: number }) {
  return <Status {...LIVE} title={connectionsInWords(connections)} connections={connections} />;
}
