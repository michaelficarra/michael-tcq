import { useCoarseNow } from '../lib/clock.js';
import { formatClockTime, formatFullTimestamp, formatLocalDateTime, formatTimeAndDay } from '../lib/timeFormat.js';

interface ClockTimeProps {
  iso: string;
  /** Whether to put the date before the time: "Thu, Jan 28, 01:29 PM". */
  withDate?: boolean;
}

/** An instant's wall-clock time, kept on 1 line, with the full date and time on hover. */
export function ClockTime({ iso, withDate = false }: ClockTimeProps) {
  return (
    <time dateTime={iso} title={formatFullTimestamp(iso)} className="whitespace-nowrap">
      {withDate ? formatLocalDateTime(Date.parse(iso), { hasSeconds: false }) : formatClockTime(iso)}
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
