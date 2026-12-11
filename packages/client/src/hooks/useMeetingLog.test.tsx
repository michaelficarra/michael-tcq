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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A single call to the stubbed `fetch`, awaiting its response. */
interface FetchCall {
  url: URL;
  headers: Record<string, string>;
  response: Deferred<Response>;
}

/** Replaces `fetch` with a stub that records each call and leaves it pending. */
function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const response = deferred<Response>();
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

  it('appends entries once when two fetches from the same cursor overlap', async () => {
    const calls = stubFetch();
    const { socket, deliver } = createMockSocket();
    const { result } = renderMeetingLog(socket);

    // A `log:dirty` push arrives while the mount fetch is still in flight,
    // so both fetches ask for the whole log.
    act(() => deliver('log:dirty'));
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.url.searchParams.get('since'))).toEqual([null, null]);

    // Both responses arrive before either body has been read, as when the
    // second response's headers come in while the first body is streaming.
    const firstBody = deferred<LogEntry[]>();
    const secondBody = deferred<LogEntry[]>();
    calls[0].response.resolve(logResponse('log-1', firstBody.promise));
    calls[1].response.resolve(logResponse('log-1', secondBody.promise));
    await settle();

    firstBody.resolve([meetingStarted('log-1')]);
    secondBody.resolve([meetingStarted('log-1')]);
    await settle();

    expect(result.current.entries.map((entry) => entry.id)).toEqual(['log-1']);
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
