/**
 * Tests for `useMeetingLog` — the hook that fetches a meeting's log over
 * REST and refetches it from a cursor whenever the server pushes
 * `log:dirty`.
 *
 * `fetch` is stubbed so that each call's response, and separately each
 * response's body, stays pending until the test releases it. That lets a
 * test hold several fetches at chosen points to reproduce how they
 * interleave over a real network.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { asUserKey, type LogEntry } from '@tcq/shared';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { createMockSocket } from '../test/mockSocket.js';
import { useMeetingLog } from './useMeetingLog.js';

/** A single call to the stubbed `fetch`, awaiting its response. */
interface FetchCall {
  url: URL;
  headers: Record<string, string>;
  response: PromiseWithResolvers<Response>;
}

/** Replaces `fetch` with a stub that records each call and leaves it pending. */
function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const response = Promise.withResolvers<Response>();
      calls.push({ url: new URL(url), headers: init.headers as Record<string, string>, response });
      return response.promise;
    }),
  );
  return calls;
}

/**
 * A 200 response carrying the server's ETag for `latestId`, whose body is
 * read only once `body` settles.
 */
function logResponse(latestId: string, body: Promise<LogEntry[]>): Response {
  return {
    status: 200,
    ok: true,
    headers: new Headers({ ETag: `"${latestId}"` }),
    json: () => body,
  } as unknown as Response;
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

  it('fetches only the entries after its cursor once it has some', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    calls[0].response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
    await settle();

    act(() => deliver('log:dirty'));
    expect(calls).toHaveLength(2);
    expect(calls[1].url.searchParams.get('since')).toBe('log-1');
    expect(calls[1].headers['If-None-Match']).toBe('"log-1"');

    calls[1].response.resolve(logResponse('log-2', Promise.resolve([meetingStarted('log-2')])));
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2']);
  });

  it('gets an entry added while a fetch was under way, and each entry once', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    // The server answers the first fetch, then 2 entries are added one after
    // the other, and only then does the answer arrive, without them.
    act(() => deliver('log:dirty'));
    act(() => deliver('log:dirty'));
    expect(calls).toHaveLength(1);
    calls[0].response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
    await settle();

    expect(calls).toHaveLength(2);
    expect(calls[1].url.searchParams.get('since')).toBe('log-1');
    calls[1].response.resolve(
      logResponse('log-3', Promise.resolve([meetingStarted('log-2'), meetingStarted('log-3')])),
    );
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2', 'log-3']);
    expect(calls).toHaveLength(2);
  });

  it('fetches again after a fetch that failed, when the log changed meanwhile', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    act(() => deliver('log:dirty'));
    calls[0].response.reject(new TypeError('Failed to fetch'));
    await settle();
    calls[1].response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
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

        calls.at(-1)!.response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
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
    calls[0].response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
    await act(() => vi.advanceTimersByTimeAsync(0));

    act(() => deliver('log:dirty'));
    calls[1].response.reject(new TypeError('Failed to fetch'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current).toMatchObject({ status: 'loaded', entries: [{ id: 'log-1' }] });

    expect(calls[2].url.searchParams.get('since')).toBe('log-1');
    calls[2].response.resolve(logResponse('log-2', Promise.resolve([meetingStarted('log-2')])));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-2']);
  });

  for (const event of ['log:reset', 'connect']) {
    it(`replaces its entries with the whole log on ${event}, as one may have been removed`, async () => {
      const calls = stubFetch();
      const { socket, deliver } = createMockSocket();
      const { result } = renderMeetingLog(socket);
      calls[0].response.resolve(
        logResponse('log-3', Promise.resolve(['log-1', 'log-2', 'log-3'].map((id) => meetingStarted(id)))),
      );
      await settle();

      act(() => deliver(event));
      expect(calls).toHaveLength(2);
      expect(calls[1].url.searchParams.get('since')).toBeNull();
      expect(calls[1].headers).not.toHaveProperty('If-None-Match');
      // What's on screen stays until the new log arrives.
      expect(result.current.entries).toHaveLength(3);

      calls[1].response.resolve(
        logResponse('log-3', Promise.resolve(['log-1', 'log-3'].map((id) => meetingStarted(id)))),
      );
      await settle();
      expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-3']);

      // Later entries are appended from the new cursor as usual.
      act(() => deliver('log:dirty'));
      expect(calls[2].url.searchParams.get('since')).toBe('log-3');
    });
  }

  // As when a laptop wakes: the page becomes visible, and fetches, before the
  // socket reconnects, so it hasn't heard of the removal.
  it('replaces its entries with the whole log when the last one it has was removed', async () => {
    const calls = stubFetch();
    const { socket } = createMockSocket();
    const { result } = renderMeetingLog(socket);
    calls[0].response.resolve(
      logResponse('removed', Promise.resolve([meetingStarted('log-1'), meetingStarted('removed')])),
    );
    await settle();

    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(calls[1].url.searchParams.get('since')).toBe('removed');
    calls[1].response.resolve(new Response('{}', { status: 410 }));
    await settle();

    expect(calls[2].url.searchParams.has('since')).toBe(false);
    expect(calls[2].headers).not.toHaveProperty('If-None-Match');
    calls[2].response.resolve(
      logResponse('log-3', Promise.resolve([meetingStarted('log-1'), meetingStarted('log-3')])),
    );
    await settle();
    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1', 'log-3']);
  });

  it('discards a fetch that was in flight when an entry was removed', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    act(() => deliver('log:reset'));
    calls[1].response.resolve(logResponse('log-1', Promise.resolve([meetingStarted('log-1')])));
    await settle();
    // The first fetch read the log while it still held the removed entry.
    calls[0].response.resolve(
      logResponse('removed', Promise.resolve([meetingStarted('log-1'), meetingStarted('removed')])),
    );
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1']);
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

    calls[0].response.resolve(logResponse('meeting-1-log-1', Promise.resolve([meetingStarted('meeting-1-log-1')])));
    await settle();
    calls[1].response.resolve(logResponse('meeting-2-log-1', Promise.resolve([meetingStarted('meeting-2-log-1')])));
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['meeting-2-log-1']);
  });
});
