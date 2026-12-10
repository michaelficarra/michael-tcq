/**
 * The caller's meetings, shown on the home page below the row for joining or
 * starting a meeting, for any authenticated user, so a returning user can
 * find their way back into meetings they've taken part in (as a chair,
 * presenter, or queue speaker, or by joining). Meetings anyone is connected to right now, unless
 * they have concluded, are listed under **Live now**, saying what is being
 * discussed and how many are connected; the rest are listed under
 * **Recent**, with when each was last active. Both lists lead each row with
 * the meeting's title, and keep the server's most-recently-active-first
 * order.
 */

import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { userKey, type MyMeetingSummary } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

const HEADING_CLASSES = 'text-sm font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-3';

/** Both lists are drawn alike: one bordered box, with a rule between its rows. */
const LIST_CLASSES = `divide-y divide-stone-200 dark:divide-stone-700 overflow-hidden rounded-lg border border-stone-200
                      dark:border-stone-700 bg-white dark:bg-stone-800 shadow-sm`;

/** A row, positioned so its title's link can stretch over it (see `MeetingLink`), and highlighted on hover. */
const ROW_CLASSES = 'relative px-4 py-3 transition-colors hover:bg-stone-100 dark:hover:bg-stone-700/60';

export function MyMeetingsPanel() {
  // The dev user-switcher updates the AuthContext in place rather than
  // reloading the page (see AuthContext's BroadcastChannel comment), so
  // we re-key our fetch on the current user's key. Without this, the
  // previous user's meetings would linger here until the next 10-s tick.
  const { user } = useAuth();
  const userId = user ? userKey(user) : undefined;
  const [meetings, setMeetings] = useState<MyMeetingSummary[]>([]);
  const [loading, setLoading] = useState(true);

  /** Fetch the caller's meetings from the server. */
  const fetchMeetings = useCallback(async () => {
    try {
      const res = await fetch('/api/my-meetings');
      if (res.ok) {
        setMeetings(await res.json());
      }
    } catch {
      // Silently fail — the panel is best-effort discovery; a transient
      // network blip shouldn't paint an error onto the home page.
    } finally {
      setLoading(false);
    }
  }, []);

  // Re-fetch on mount, on each identity change, and every 10 s while
  // mounted, which is also how meetings move between the two lists.
  // Resetting `meetings` and `loading` synchronously when the identity
  // changes hides the previous user's meetings for the brief window before
  // the new user's data arrives, instead of letting them flash through.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMeetings([]);
    setLoading(true);
    if (userId === undefined) return;
    fetchMeetings();
    const interval = setInterval(fetchMeetings, 10_000);
    return () => clearInterval(interval);
  }, [userId, fetchMeetings]);

  // Hide everything until the first fetch resolves and when the caller has
  // no associated meetings — empty lists are just noise on the join screen
  // for a brand-new user.
  if (loading || meetings.length === 0) {
    return null;
  }

  // A concluded meeting isn't live, even while people still have it open.
  const isLive = (m: MyMeetingSummary) => m.currentConnections > 0 && !m.concluded;
  const live = meetings.filter(isLive);
  const recent = meetings.filter((m) => !isLive(m));

  return (
    <div className="mt-8 space-y-8">
      {live.length > 0 && (
        <section aria-labelledby="live-meetings-heading">
          <h2 id="live-meetings-heading" className={HEADING_CLASSES}>
            Live now
          </h2>
          <ul className={LIST_CLASSES}>
            {live.map((m) => (
              <LiveMeetingRow key={m.id} meeting={m} />
            ))}
          </ul>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recent-meetings-heading">
          <h2 id="recent-meetings-heading" className={HEADING_CLASSES}>
            Recent
          </h2>
          <ul className={LIST_CLASSES}>
            {recent.map((m) => (
              <RecentMeetingRow key={m.id} meeting={m} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * The meeting's title, linking to the meeting. Its `::after` stretches over
 * the nearest positioned ancestor, the row, so all of it is clickable while
 * screen readers meet a single link, named by the title. The focus ring is
 * drawn inside that overlay, where the list's clipping corners can't cut it
 * off.
 */
function MeetingLink({ meeting, className }: { meeting: MyMeetingSummary; className: string }) {
  return (
    <Link
      to={`/meeting/${encodeURIComponent(meeting.id)}`}
      className={`min-w-0 [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-none
                  focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-teal-500 ${className}`}
    >
      {meeting.title}
    </Link>
  );
}

/** A meeting someone is connected to right now, marked by a haloed green dot before its title. */
function LiveMeetingRow({ meeting }: { meeting: MyMeetingSummary }) {
  const count = `${meeting.currentConnections} active participant connection${meeting.currentConnections === 1 ? '' : 's'}`;
  return (
    <li className={ROW_CLASSES}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {/* Centred on the title's first line, which is 24px tall. */}
          <span
            aria-hidden="true"
            className="mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-4 ring-green-500/20"
          />
          <MeetingLink meeting={meeting} className="text-base font-semibold text-stone-900 dark:text-stone-100" />
        </div>
        {/* Raised above the link's overlay, so hovering it shows what the count counts. */}
        <span
          title={count}
          className="relative z-10 shrink-0 inline-flex items-center gap-1.5 rounded-full bg-green-50 px-2.5 py-0.5 text-sm
                     font-medium text-green-700 cursor-default dark:bg-green-950/60 dark:text-green-400"
        >
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-green-500" />
          <span>
            Live
            <span aria-hidden="true"> · {meeting.currentConnections}</span>
            <span className="sr-only">, {count}</span>
          </span>
        </span>
      </div>
      {/* Indented past the dot, to line up with the title. */}
      <div className="mt-1.5 flex items-end justify-between gap-3 pl-5">
        <p className="min-w-0 text-sm text-stone-700 dark:text-stone-300 [overflow-wrap:anywhere]">
          {meeting.currentAgendaItemName !== undefined && (
            <>
              <span className="text-stone-500 dark:text-stone-400">Now:</span>{' '}
              {plainDisplayText(meeting.currentAgendaItemName)}
            </>
          )}
        </p>
        <RejoinButton live />
      </div>
    </li>
  );
}

/** A meeting nobody is connected to, with when it was last active. */
function RecentMeetingRow({ meeting }: { meeting: MyMeetingSummary }) {
  return (
    <li className={`${ROW_CLASSES} flex items-center justify-between gap-4`}>
      <div className="min-w-0">
        <MeetingLink meeting={meeting} className="block font-medium text-stone-900 dark:text-stone-100" />
        {/* A meeting titled with its ID would repeat it. */}
        {meeting.title !== meeting.id && (
          <p className="text-sm text-stone-500 dark:text-stone-400 [overflow-wrap:anywhere]">{meeting.id}</p>
        )}
      </div>
      {/* Stacked on phones, to leave the title more of the row. */}
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
        <RelativeTime timestamp={meeting.lastActivity} className="text-sm text-stone-600 dark:text-stone-400" />
        <RejoinButton live={false} />
      </div>
    </li>
  );
}

/**
 * "Rejoin", drawn as a button but hidden from screen readers, because the
 * title's link already covers the whole row. A live meeting's is filled
 * teal; a recent one's, less urgent, is outlined, at the same height.
 */
function RejoinButton({ live }: { live: boolean }) {
  const colours = live
    ? 'bg-teal-700 py-1 text-white dark:bg-teal-600'
    : 'border border-stone-300 bg-white py-[3px] text-stone-700 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200';
  return (
    <span aria-hidden="true" className={`shrink-0 rounded px-3 text-sm font-medium ${colours}`}>
      Rejoin
    </span>
  );
}
