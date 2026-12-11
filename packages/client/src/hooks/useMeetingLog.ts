/**
 * A meeting's log, fetched from `GET /api/meetings/:id/log` and kept up to
 * date. The log isn't part of `MeetingState`, which the server sends in full
 * to everyone who joins or resyncs, as it would come to dwarf the rest.
 *
 * The server sends each addition to the log as it is made (`log:appended`),
 * saying which entry it follows. The log is fetched, in whole or from the
 * last entry held, only:
 *   1. when the hook mounts;
 *   2. when an addition follows an entry that isn't the last one held;
 *   3. when the socket reconnects, or the page becomes visible, as additions
 *      may have been missed while it was disconnected or throttled; and
 *   4. a while after a fetch that failed, until one succeeds, as nothing else
 *      may prompt one: the log of a concluded meeting no longer changes.
 */

import { useEffect, useRef, useState } from 'react';
import type { LogAppended, LogEntry } from '@tcq/shared';
import { useSocket } from '../contexts/SocketContext.js';
import { retryDelay } from '../lib/retryDelay.js';

/**
 * Whether the log has been fetched. Until it is `loaded`, having no entries
 * doesn't mean that the log is empty. `failed` means that the first fetch
 * failed, and is being tried again.
 */
export type LogStatus = 'loading' | 'failed' | 'loaded';

export interface UseMeetingLogResult {
  entries: LogEntry[];
  status: LogStatus;
}

/**
 * Start following a meeting's log, passing each batch of entries to `onEntries`
 * as it arrives, along with whether it is the whole log or only what comes after
 * the last batch. Returns `refresh`, which fetches whatever has been added since,
 * and `receive`, which takes what the server sends as it is added. A fetch that
 * fails is reported to `onFailure`, and tried again later.
 *
 * Fetches run one at a time, as each asks for what comes after the last. An
 * answer may be out of date by the time it arrives, so either call made during
 * a fetch isn't ignored, but makes 1 more fetch follow it.
 */
function followLog(
  meetingId: string,
  signal: AbortSignal,
  onEntries: (entries: LogEntry[], isWholeLog: boolean) => void,
  onFailure: () => void,
) {
  // The ID of the last entry received, null if the log was empty, or undefined
  // if it has yet to be fetched.
  let cursor: string | null | undefined;

  /** Fetch whatever comes after the last entry received. Throws if it can't. */
  async function fetchNewEntries(): Promise<void> {
    const url = new URL(`/api/meetings/${meetingId}/log`, window.location.origin);
    if (cursor) url.searchParams.set('since', cursor);
    const res = await fetch(url.toString(), { credentials: 'same-origin', signal });
    // The server has lost the entry to carry on from, so start again.
    if (res.status === 410 && cursor) {
      cursor = undefined;
      return fetchNewEntries();
    }
    if (!res.ok) throw new Error(`Fetching the log failed with status ${res.status}`);
    const entries = (await res.json()) as LogEntry[];
    if (signal.aborted) return;
    if (entries.length > 0 || !cursor) onEntries(entries, !cursor);
    cursor = entries.at(-1)?.id ?? cursor ?? null;
  }

  let fetching = false;
  let stale = false;
  // How many fetches in a row have failed, and the timer for the next try.
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(retryTimer));

  async function refresh(): Promise<void> {
    stale = true;
    if (fetching) return;
    clearTimeout(retryTimer);
    fetching = true;
    while (stale && !signal.aborted) {
      stale = false;
      try {
        await fetchNewEntries();
        failures = 0;
      } catch {
        if (signal.aborted) break;
        failures++;
        onFailure();
        if (!stale) retryTimer = setTimeout(() => void refresh(), retryDelay(failures));
      }
    }
    fetching = false;
  }

  /** Add the entries that the server has just logged, if they follow on from those received. */
  function receive({ afterId, entries }: LogAppended): void {
    if (fetching || afterId !== cursor) return void refresh();
    cursor = entries.at(-1)?.id ?? cursor;
    onEntries(entries, false);
  }

  return { refresh: () => void refresh(), receive };
}

export function useMeetingLog(meetingId: string | undefined): UseMeetingLogResult {
  const socket = useSocket();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<LogStatus>('loading');
  // The log being followed. A ref, so that the listeners below needn't be
  // replaced along with it.
  const followedRef = useRef<ReturnType<typeof followLog>>(undefined);

  // Follow the log from the start on mount, and again whenever the meeting
  // changes. Resetting local state synchronously inside the effect is the
  // explicit intent here: the previous meeting's entries should not flash on
  // screen while the new meeting's first fetch is in flight.
  useEffect(() => {
    if (!meetingId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional reset on meeting change
    setEntries([]);
    setStatus('loading');

    const controller = new AbortController();
    const followed = followLog(
      meetingId,
      controller.signal,
      (received, isWholeLog) => {
        setEntries((prev) => (isWholeLog ? received : [...prev, ...received]));
        setStatus('loaded');
      },
      // Once loaded, what's on screen stays, and is only a little behind.
      () => setStatus((prev) => (prev === 'loaded' ? prev : 'failed')),
    );
    followedRef.current = followed;
    followed.refresh();
    return () => controller.abort();
  }, [meetingId]);

  // Take what the server adds to the log, and fetch what it may have added while
  // the socket was disconnected.
  useEffect(() => {
    if (!socket) return;
    const receive = (appended: LogAppended) => followedRef.current?.receive(appended);
    const refresh = () => followedRef.current?.refresh();
    socket.on('log:appended', receive);
    socket.on('connect', refresh);
    return () => {
      socket.off('log:appended', receive);
      socket.off('connect', refresh);
    };
  }, [socket]);

  // Defensive refetch when the tab becomes visible: browsers may throttle
  // background tabs aggressively enough to drop or delay socket-event
  // handlers, so a single visibility-driven fetch guarantees catch-up.
  useEffect(() => {
    const handler = () => {
      if (!document.hidden) followedRef.current?.refresh();
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);

  return { entries, status };
}
