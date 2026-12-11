/**
 * Auto-updating relative time display rendered as a <time> element.
 * Uses the shared 15-second clock, so every instance on the page ticks at once.
 */

import { useCoarseNow } from './clock.js';
import { formatFullTimestamp, relativeTime } from './timeFormat.js';

export function RelativeTime({ timestamp, className }: { timestamp: string; className?: string }) {
  const now = useCoarseNow();
  return (
    <time dateTime={timestamp} title={formatFullTimestamp(timestamp)} className={className}>
      {relativeTime(timestamp, now)}
    </time>
  );
}
