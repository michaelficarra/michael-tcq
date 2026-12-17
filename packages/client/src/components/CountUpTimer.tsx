/**
 * A live count-up timer that displays elapsed time since a given timestamp.
 * Updates every second. Shows M:SS for under an hour, H:MM:SS for an hour+.
 */

import { useNow } from '../lib/clock.js';
import { displayLocale, repeatMark } from '../lib/timeFormat.js';

interface CountUpTimerProps {
  /** ISO timestamp to count up from. */
  since: string;
  /** Classes for the timer, in place of its default small grey text. */
  className?: string;
}

/** Format elapsed milliseconds as M:SS or H:MM:SS. */
// eslint-disable-next-line react-refresh/only-export-components
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(seconds).padStart(2, '0');

  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function CountUpTimer({ since, className = 'text-xs text-body' }: CountUpTimerProps) {
  const now = useNow();
  const start = new Date(since);
  return (
    <span
      className={`tabular-nums ${className}`}
      title={`Since ${start.toLocaleString(displayLocale())}${repeatMark(start.getTime())}`}
    >
      {formatElapsed(now - start.getTime())}
    </span>
  );
}
