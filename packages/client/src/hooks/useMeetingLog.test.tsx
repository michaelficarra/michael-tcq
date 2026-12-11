/**
 * Tests for `useMeetingLog` — the hook that fetches a meeting's log over
 * REST, adds the entries that the server then sends as they are logged, and
 * fetches whatever it missed.
 *
 * `fetch` is stubbed so that each call's response, and separately each
 * response's body, stays pending until the test releases it. That lets a
 * test hold several fetches at chosen points to reproduce how they
 * interleave over a real network.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { asUserKey, type LogAppended, type LogEntry } from '@tcq/shared';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { createMockSocket } from '../test/mockSocket.js';
import { useMeetingLog } from './useMeetingLog.js';

/** A single call to the stubbed `fetch`, awaiting its response. */
interface FetchCall {
  url: URL;
  response: PromiseWithResolvers<Response>;
}

/**
 * Replaces `fetch` with a stub that records each call and leaves it pending,
 * until the test answers it or, as a real fetch does, its signal aborts it.
 */
function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const response = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () =>
        response.reject(new DOMException('The operation was aborted.', 'AbortError')),
      );
      calls.push({ url: new URL(url), response });
      return response.promise;
    }),
  );
  return calls;
}

/** A 200 response with the log entries that have `ids`. */
function logResponse(...ids: string[]): Response {
  return Response.json(ids.map(meetingStarted));
}

/** What the server sends when the entries with `ids` are logged after the one with `afterId`. */
function appended(afterId: string | null, ...ids: string[]): LogAppended {
  return { afterId, entries: ids.map(meetingStarted) };
}

function meetingStarted(id: string): LogEntry {
  return {
    id,
    type: 'meeting-started',
    timestamp: '2026-01-01T10:00:00Z',
    chairId: asUserKey('github:alice'),
  };
}

/** Renders the hook for `meeting-1`; `rerender({ meetingId })` switches meetings. */
function renderMeetingLog(socket: TypedSocket) {
  const wrapper = ({ children }: { children: ReactNode }) => <SocketContext value={socket}>{children}</SocketContext>;
  return renderHook(({ meetingId }) => useMeetingLog(meetingId), {
    wrapper,
    initialProps: { meetingId: 'meeting-1' },
  });
}

/** Lets every pending promise continuation run and React commit the result. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('useMeetingLog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('adds the entries that the server sends, without fetching', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1'));
    await settle();

    act(() => deliver('log:appended', appended('log-1', 'log-2', 'log-3')));
    act(() => deliver('log:appended', appended('log-3', 'log-4')));
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2', 'log-3', 'log-4']);
    expect(calls).toHaveLength(1);
  });

  it('adds the first entries of an empty log', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse());
    await settle();
    expect(result.current).toEqual({ entries: [], status: 'loaded' });

    act(() => deliver('log:appended', appended(null, 'log-1')));
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1']);
    expect(calls).toHaveLength(1);
  });

  it('fetches what it missed when the entries sent don’t follow on from those it has', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1'));
    await settle();

    act(() => deliver('log:appended', appended('log-2', 'log-3')));
    expect(calls[1].url.searchParams.get('since')).toBe('log-1');
    calls[1].response.resolve(logResponse('log-2', 'log-3'));
    await settle();
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2', 'log-3']);
  });

  it('gets an entry added while a fetch was under way, and each entry once', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    // The server answers the first fetch, then 2 entries are added one after
    // the other, and only then does the answer arrive, without them.
    act(() => deliver('log:appended', appended('log-1', 'log-2')));
    act(() => deliver('log:appended', appended('log-2', 'log-3')));
    expect(calls).toHaveLength(1);
    calls[0].response.resolve(logResponse('log-1'));
    await settle();

    expect(calls).toHaveLength(2);
    expect(calls[1].url.searchParams.get('since')).toBe('log-1');
    calls[1].response.resolve(logResponse('log-2', 'log-3'));
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2', 'log-3']);
    expect(calls).toHaveLength(2);
  });

  it('fetches again after a fetch that failed, when the log changed meanwhile', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    act(() => deliver('log:appended', appended(null, 'log-1')));
    calls[0].response.reject(new TypeError('Failed to fetch'));
    await settle();
    calls[1].response.resolve(logResponse('log-1'));
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1']);
    expect(result.current.status).toBe('loaded');
  });

  describe('when the first fetch fails', () => {
    const failures: [string, (call: FetchCall) => void][] = [
      ['by not reaching the server', (call) => call.response.reject(new TypeError('Failed to fetch'))],
      ['with an error from the server', (call) => call.response.resolve(new Response('{}', { status: 503 }))],
    ];
    for (const [how, fail] of failures) {
      it(`${how}, says so, and tries again until it has the log`, async () => {
        vi.useFakeTimers();
        const calls = stubFetch();
        const { result } = renderMeetingLog(createMockSocket().socket);
        expect(result.current.status).toBe('loading');

        for (let attempt = 1; attempt <= 3; attempt++) {
          fail(calls.at(-1)!);
          await act(() => vi.advanceTimersByTimeAsync(0));
          expect(result.current.status).toBe('failed');
          expect(calls).toHaveLength(attempt);
          await act(() => vi.advanceTimersByTimeAsync(30_000));
          expect(calls).toHaveLength(attempt + 1);
        }

        calls.at(-1)!.response.resolve(logResponse('log-1'));
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(result.current.status).toBe('loaded');
        expect(result.current.entries).toHaveLength(1);

        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(calls).toHaveLength(4);
      });
    }

    it('tries again at once when the page is shown, rather than waiting', async () => {
      const calls = stubFetch();
      renderMeetingLog(createMockSocket().socket);
      calls[0].response.reject(new TypeError('Failed to fetch'));
      await settle();

      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(calls).toHaveLength(2);
    });

    it('stops trying once the page is left', async () => {
      vi.useFakeTimers();
      const calls = stubFetch();
      const { unmount } = renderMeetingLog(createMockSocket().socket);
      calls[0].response.reject(new TypeError('Failed to fetch'));
      await act(() => vi.advanceTimersByTimeAsync(0));

      unmount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toHaveLength(1);
    });
  });

  it('keeps what it has when a later fetch fails, and tries that again too', async () => {
    vi.useFakeTimers();
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1'));
    await act(() => vi.advanceTimersByTimeAsync(0));

    act(() => deliver('connect'));
    calls[1].response.reject(new TypeError('Failed to fetch'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current).toMatchObject({ status: 'loaded', entries: [{ id: 'log-1' }] });

    expect(calls[2].url.searchParams.get('since')).toBe('log-1');
    calls[2].response.resolve(logResponse('log-2'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2']);
  });

  it('fetches what it missed when the socket reconnects', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1'));
    await settle();

    act(() => deliver('connect'));
    expect(calls[1].url.searchParams.get('since')).toBe('log-1');
    calls[1].response.resolve(logResponse('log-2'));
    await settle();
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2']);
  });

  it('keeps the same list when nothing was missed, so that the log isn’t rendered again', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1'));
    await settle();
    const { entries } = result.current;

    act(() => deliver('connect'));
    calls[1].response.resolve(logResponse());
    await settle();
    expect(result.current.entries).toBe(entries);
  });

  it('replaces its entries with the whole log when the server has lost the last one it has', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(logResponse('log-1', 'lost'));
    await settle();

    // As when the server restarts before it has saved an entry.
    act(() => deliver('connect'));
    expect(calls[1].url.searchParams.get('since')).toBe('lost');
    calls[1].response.resolve(new Response('{}', { status: 410 }));
    await settle();

    expect(calls[2].url.searchParams.has('since')).toBe(false);
    // What's on screen stays until the new log arrives.
    expect(result.current.entries).toHaveLength(2);
    calls[2].response.resolve(logResponse('log-1', 'log-3'));
    await settle();
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-3']);

    // Later entries follow on from the new one as usual.
    act(() => deliver('log:appended', appended('log-3', 'log-4')));
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-3', 'log-4']);
  });

  it('counts a fetch for the previous meeting, cut short by a switch, as no failure', async () => {
    const calls = stubFetch();
    const { socket } = createMockSocket();
    const { result, rerender } = renderMeetingLog(socket);

    rerender({ meetingId: 'meeting-2' });
    await settle();
    expect(result.current.status).toBe('loading');

    calls[1].response.resolve(logResponse('meeting-2-log-1'));
    await settle();
    expect(result.current).toEqual({ status: 'loaded', entries: [meetingStarted('meeting-2-log-1')] });
    expect(calls).toHaveLength(2);
  });

  it('discards a fetch for the previous meeting that completes after a switch', async () => {
    const calls = stubFetch();
    const { socket } = createMockSocket();
    const { result, rerender } = renderMeetingLog(socket);

    // Both meetings' fetches start from an empty cursor, so the cursor
    // alone can't tell meeting-1's response from meeting-2's.
    rerender({ meetingId: 'meeting-2' });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/api/meetings/meeting-1/log',
      '/api/meetings/meeting-2/log',
    ]);
    expect(calls.map((call) => call.url.searchParams.get('since'))).toEqual([null, null]);

    calls[0].response.resolve(logResponse('meeting-1-log-1'));
    await settle();
    calls[1].response.resolve(logResponse('meeting-2-log-1'));
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['meeting-2-log-1']);
  });
});
