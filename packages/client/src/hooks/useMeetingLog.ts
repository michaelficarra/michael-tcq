/**
 * Fetches and live-updates a meeting's log via the REST endpoint
 * `GET /api/meetings/:id/log`, refreshing in response to `log:dirty`
 * Socket.IO events. The log is intentionally *not* on `MeetingState` — keeping it off the realtime channel is the whole point
 * of the decoupled-log architecture, since the log dominates broadcast
 * size for long meetings.
 *
 * Triggers for a fetch:
 *   1. Initial mount (full fetch with no cursor).
 *   2. Receipt of a `log:dirty` event while mounted (incremental fetch
 *      using the cursor + ETag the client already has).
 *   3. Socket reconnect, in case a `log:dirty` was sent during the
 *      disconnect window.
 *   4. `document.visibilitychange` becoming visible — defensive fetch
 *      covering any `log:dirty` lost to background-tab throttling.
 *   5. A while after a fetch that failed, until one succeeds. Nothing else
 *      may trigger one: the log of a concluded meeting no longer changes.
 *
 * The cursor (`?since=<lastEntryId>`) keeps the response body limited
 * to new entries only. The server answers 410 if it has no such entry, as
 * when it restarted before saving it, and the whole log is then fetched
 * again. The `If-None-Match` header lets the server short-circuit to a 304 when
 * nothing has changed (the racy "two `log:dirty` events for one append"
 * case).
 */

import { useEffect, useRef, useState } from 'react';
import type { LogEntry } from '@tcq/shared';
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
 * the last batch. Returns a function that fetches whatever has been added since.
 * A fetch that fails is reported to `onFailure`, and tried again later.
 *
 * Fetches run one at a time, as each asks for what comes after the last. An
 * answer may be out of date by the time it arrives, so a call made during a
 * fetch isn't ignored, but makes 1 more fetch follow it.
 */
function followLog(
  meetingId: string,
  signal: AbortSignal,
  onEntries: (entries: LogEntry[], isWholeLog: boolean) => void,
  onFailure: () => void,
) {
  // The ID of the last entry received, and the ETag of the answer it came in.
  let cursor: string | null = null;
  let etag: string | null = null;

  /** Fetch whatever comes after the last entry received. Throws if it can't. */
  async function fetchNewEntries(): Promise<void> {
    const url = new URL(`/api/meetings/${meetingId}/log`, window.location.origin);
    if (cursor !== null) url.searchParams.set('since', cursor);
    const headers: Record<string, string> = etag === null ? {} : { 'If-None-Match': etag };
    const res = await fetch(url.toString(), { headers, credentials: 'same-origin', signal });
    // The server has lost the entry to carry on from, so start again.
    if (res.status === 410 && cursor !== null) {
      cursor = null;
      etag = null;
      return fetchNewEntries();
    }
    // Nothing is new.
    if (res.status === 304) return;
    if (!res.ok) throw new Error(`Fetching the log failed with status ${res.status}`);
    const entries = (await res.json()) as LogEntry[];
    if (signal.aborted) return;
    onEntries(entries, cursor === null);
    cursor = entries.at(-1)?.id ?? cursor;
    etag = res.headers.get('ETag') ?? etag;
  }

  let fetching = false;
  let stale = false;
  // How many fetches in a row have failed, and the timer for the next try.
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(retryTimer));

  return async function refresh(): Promise<void> {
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
  };
}

export function useMeetingLog(meetingId: string | undefined): UseMeetingLogResult {
  const socket = useSocket();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<LogStatus>('loading');
  // Fetches what has been added to the log being followed. A ref, so that the
  // listeners below needn't be replaced along with it.
  const refreshRef = useRef(() => {});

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
    const refresh = followLog(
      meetingId,
      controller.signal,
      (received, isWholeLog) => {
        setEntries((prev) => (isWholeLog ? received : [...prev, ...received]));
        setStatus('loaded');
      },
      // Once loaded, what's on screen stays, and is only a little behind.
      () => setStatus((prev) => (prev === 'loaded' ? prev : 'failed')),
    );
    refreshRef.current = () => void refresh();
    void refresh();
    return () => controller.abort();
  }, [meetingId]);

  // Refresh when the server says that the log has grown, and, defensively, when
  // the socket reconnects, as it may have said so while we were disconnected.
  useEffect(() => {
    if (!socket) return;
    const refresh = () => refreshRef.current();
    socket.on('log:dirty', refresh);
    socket.on('connect', refresh);
    return () => {
      socket.off('log:dirty', refresh);
      socket.off('connect', refresh);
    };
  }, [socket]);

  // Defensive refetch when the tab becomes visible: browsers may throttle
  // background tabs aggressively enough to drop or delay socket-event
  // handlers, so a single visibility-driven fetch guarantees catch-up.
  useEffect(() => {
    const handler = () => {
      if (!document.hidden) refreshRef.current();
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);

  return { entries, status };
}
