import { useCoarseNow } from '../lib/clock.js';
import { formatClockTime, formatFullTimestamp, formatTimeAndDay } from '../lib/timeFormat.js';

/** An instant's wall-clock time, with the full date and time on hover. */
export function ClockTime({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatFullTimestamp(iso)}>
      {formatClockTime(iso)}
    </time>
  );
}

/** As `ClockTime`, followed by the day unless that is today: "05:02 PM yesterday". */
export function TimeAndDay({ iso }: { iso: string }) {
  const now = useCoarseNow();
  return (
    <time dateTime={iso} title={formatFullTimestamp(iso)}>
      {formatTimeAndDay(iso, now)}
    </time>
  );
}
