/**
 * Fetches and live-updates a meeting's log via the REST endpoint
 * `GET /api/meetings/:id/log`, refreshing in response to `log:dirty` and
 * `log:reset` Socket.IO events. The log is intentionally *not* on
 * `MeetingState` — keeping it off the realtime channel is the whole point
 * of the decoupled-log architecture, since the log dominates broadcast
 * size for long meetings.
 *
 * Triggers for a fetch:
 *   1. Initial mount (full fetch with no cursor).
 *   2. Receipt of a `log:dirty` event while mounted (incremental fetch
 *      using the cursor + ETag the client already has).
 *   3. Receipt of a `log:reset` event while mounted: an entry was removed,
 *      which no cursor can express, so fetch the whole log again.
 *   4. Socket reconnect — likewise a full fetch, in case a `log:dirty` or
 *      a `log:reset` was sent during the disconnect window.
 *   5. `document.visibilitychange` becoming visible — defensive fetch
 *      covering any `log:dirty` lost to background-tab throttling.
 *
 * The cursor (`?since=<lastEntryId>`) keeps the response body limited
 * to new entries only. The `If-None-Match` header lets the server
 * short-circuit to a 304 when nothing has changed (the racy "two
 * `log:dirty` events for one append" case).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogEntry } from '@tcq/shared';
import { useSocket } from '../contexts/SocketContext.js';

export interface UseMeetingLogResult {
  entries: LogEntry[];
  loading: boolean;
}

export function useMeetingLog(meetingId: string | undefined): UseMeetingLogResult {
  const socket = useSocket();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  // Refs (not state) for cursor/ETag so callbacks are stable and don't
  // tear down/rebuild socket listeners every fetch.
  const cursorRef = useRef<string | null>(null);
  const etagRef = useRef<string | null>(null);
  // Incremented each time the log is to be fetched afresh. Every reset
  // returns the cursor to `null`, but this count never repeats, so a
  // fetch can tell whether a reset happened while it was in flight.
  const resetCountRef = useRef(0);

  const fetchLog = useCallback(async () => {
    if (!meetingId) return;
    // Snapshot the reset count and cursor at fetch start, and compare
    // both again once the response body has been read. If either has
    // moved on, the payload is stale and we drop it:
    //   - The reset count goes up whenever the mount effect clears the
    //     log, including for the same meeting again when React
    //     StrictMode runs that effect twice, and whenever `refetchAll`
    //     runs. A payload requested before a reset belongs to another
    //     meeting, duplicates what the reset's own fetch will bring, or
    //     may hold an entry that has been removed.
    //   - The cursor moves on when another fetch appends entries, as
    //     when a `log:dirty` push arrives while the mount fetch is in
    //     flight. A payload requested from the old cursor overlaps the
    //     entries that fetch appended.
    const resetCountAtStart = resetCountRef.current;
    const cursorAtStart = cursorRef.current;
    const url = new URL(`/api/meetings/${meetingId}/log`, window.location.origin);
    if (cursorAtStart !== null) {
      url.searchParams.set('since', cursorAtStart);
    }
    const headers: Record<string, string> = {};
    if (etagRef.current !== null) {
      headers['If-None-Match'] = etagRef.current;
    }
    let res: Response;
    try {
      res = await fetch(url.toString(), { headers, credentials: 'same-origin' });
    } catch {
      // Network errors are transient — the next `log:dirty` or visibility
      // change will retry. We deliberately don't surface this in the UI.
      return;
    }
    // 304: client is up to date; nothing to do.
    if (res.status === 304) return;
    if (!res.ok) return;
    const newEntries = (await res.json()) as LogEntry[];
    // Nothing between this check and the updates below may yield to the
    // event loop, or a reset or another fetch could make the payload
    // stale in the gap.
    if (resetCountRef.current !== resetCountAtStart || cursorRef.current !== cursorAtStart) return;
    // Fetched without a cursor, the payload is the whole log, so it takes
    // the place of any entries still showing from before a reset.
    if (cursorAtStart === null) {
      setEntries(newEntries);
    } else if (newEntries.length > 0) {
      setEntries((prev) => [...prev, ...newEntries]);
    }
    cursorRef.current = newEntries.at(-1)?.id ?? cursorAtStart;
    const newEtag = res.headers.get('ETag');
    if (newEtag !== null) {
      etagRef.current = newEtag;
    }
  }, [meetingId]);

  // Fetch the whole log again, keeping the entries on screen until it comes.
  const refetchAll = useCallback(() => {
    resetCountRef.current++;
    cursorRef.current = null;
    etagRef.current = null;
    void fetchLog();
  }, [fetchLog]);

  // Initial fetch on mount (and whenever the meeting id changes — e.g.
  // a chair switching between meetings in the same tab). Resetting
  // local state synchronously inside the effect is the explicit intent
  // here: the previous meeting's entries should not flash on screen
  // while the new meeting's first fetch is in flight.
  useEffect(() => {
    if (!meetingId) return;
    resetCountRef.current++;
    cursorRef.current = null;
    etagRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional reset on meeting change
    setEntries([]);
    setLoading(true);
    let cancelled = false;
    void fetchLog().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [meetingId, fetchLog]);

  // Push-driven refetch on `log:dirty` from the server.
  useEffect(() => {
    if (!socket) return;
    const handler = () => {
      void fetchLog();
    };
    socket.on('log:dirty', handler);
    return () => {
      socket.off('log:dirty', handler);
    };
  }, [socket, fetchLog]);

  // Full refetch when the server removes an entry, and, defensively, on
  // socket reconnect: either event may have been emitted while the socket was
  // disconnected, and only the whole log shows what a removal took away.
  useEffect(() => {
    if (!socket) return;
    socket.on('log:reset', refetchAll);
    socket.on('connect', refetchAll);
    return () => {
      socket.off('log:reset', refetchAll);
      socket.off('connect', refetchAll);
    };
  }, [socket, refetchAll]);

  // Defensive refetch when the tab becomes visible: browsers may throttle
  // background tabs aggressively enough to drop or delay socket-event
  // handlers, so a single visibility-driven fetch guarantees catch-up.
  useEffect(() => {
    const handler = () => {
      if (!document.hidden) void fetchLog();
    };
    document.addEventListener('visibilitychange', handler);
    return () => {
      document.removeEventListener('visibilitychange', handler);
    };
  }, [fetchLog]);

  return { entries, loading };
}
