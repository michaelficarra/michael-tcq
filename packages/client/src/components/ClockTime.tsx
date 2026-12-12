import { formatClockTime, formatFullTimestamp } from '../lib/timeFormat.js';

/** An instant's wall-clock time, with the full date and time on hover. */
export function ClockTime({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatFullTimestamp(iso)}>
      {formatClockTime(iso)}
    </time>
  );
}
