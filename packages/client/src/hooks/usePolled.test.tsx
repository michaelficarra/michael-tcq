import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { POLL_INTERVAL_MS } from '../lib/clock.js';
import { usePolled } from './usePolled.js';

/** A response to `fetch`, whose answer the test gives when it chooses. */
interface PendingResponse {
  answer: (body: unknown) => Promise<void>;
  fail: () => Promise<void>;
}

describe('usePolled', () => {
  const mockFetch = vi.fn();
  /** The wall clock, in epoch milliseconds, just past the start of a 10-second tick. */
  let clock: number;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new Date(2026, 11, 2, 9, 0, 0, 500).getTime();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Move the wall clock on by `ms`, firing the timers due in that time. */
  async function advance(ms: number) {
    await act(async () => {
      clock += ms;
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** Make the next request wait for the test to answer it. */
  function pendingResponse(): PendingResponse {
    let settle!: (response: Response | Promise<never>) => void;
    mockFetch.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    return {
      answer: (body) => act(async () => settle({ ok: true, json: () => Promise.resolve(body) } as Response)),
      fail: () => act(async () => settle(Promise.reject(new TypeError('Failed to fetch')))),
    };
  }

  /** Answer the next request with `body`. */
  function respondWith(body: unknown) {
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(body) });
  }

  it('asks once mounted, then again at each 10-second tick of the wall clock', async () => {
    respondWith(['first']);
    const { result } = renderHook(() => usePolled<string[]>('/api/things'));
    expect(result.current).toMatchObject({ data: undefined, status: 'loading' });
    await act(async () => {});
    expect(result.current).toMatchObject({ data: ['first'], status: 'loaded' });
    expect(mockFetch).toHaveBeenCalledWith('/api/things', expect.anything());

    // Mounted half a second into a tick, so the next one is 9.5 seconds away.
    respondWith(['second']);
    await advance(9_400);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await advance(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual(['second']);

    respondWith(['third']);
    await advance(POLL_INTERVAL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result.current.data).toEqual(['third']);
  });

  it('asks in step with everything else polling, whenever each began', async () => {
    respondWith('a');
    respondWith('b');
    renderHook(() => usePolled<string>('/api/a'));
    await advance(3_000);
    renderHook(() => usePolled<string>('/api/b'));
    expect(mockFetch).toHaveBeenCalledTimes(2);

    respondWith('a');
    respondWith('b');
    await advance(6_600);
    expect(mockFetch.mock.calls.slice(2).map(([url]) => url)).toEqual(['/api/a', '/api/b']);
  });

  it.each([
    ['no answer', () => mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
    ['an error', () => mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: () => Promise.reject() })],
  ])('says that it failed, given %s, until a request succeeds, then keeps what that brought', async (_, fail) => {
    fail();
    const { result } = renderHook(() => usePolled<string[]>('/api/things'));
    await act(async () => {});
    expect(result.current).toMatchObject({ data: undefined, status: 'failed' });

    respondWith(['arrived']);
    await advance(POLL_INTERVAL_MS);
    expect(result.current).toMatchObject({ data: ['arrived'], status: 'loaded' });

    fail();
    await advance(POLL_INTERVAL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result.current).toMatchObject({ data: ['arrived'], status: 'loaded' });
  });

  it('keeps a change made on the page over an answer that was already on its way', async () => {
    respondWith(['before']);
    const { result } = renderHook(() => usePolled<string[]>('/api/things'));
    await act(async () => {});

    const inFlight = pendingResponse();
    await advance(POLL_INTERVAL_MS);
    act(() => result.current.set((previous) => [...(previous ?? []), 'changed']));
    await inFlight.answer(['before']);
    expect(result.current.data).toEqual(['before', 'changed']);

    // A request sent after the change brings what the server has since.
    respondWith(['after']);
    await advance(POLL_INTERVAL_MS);
    expect(result.current.data).toEqual(['after']);
  });

  it('keeps an answer over an older one that arrives after it', async () => {
    const slow = pendingResponse();
    const { result } = renderHook(() => usePolled<string>('/api/things'));
    respondWith('newer');
    await advance(POLL_INTERVAL_MS);
    expect(result.current.data).toBe('newer');

    await slow.answer('older');
    expect(result.current.data).toBe('newer');
  });

  it('doesn’t count an older request’s failure once a newer one has answered', async () => {
    const slow = pendingResponse();
    const { result } = renderHook(() => usePolled<string>('/api/things'));
    respondWith('newer');
    await advance(POLL_INTERVAL_MS);
    await slow.fail();
    expect(result.current).toMatchObject({ data: 'newer', status: 'loaded' });
  });

  it('stops asking once told that nobody is signed in, keeping what it has', async () => {
    respondWith('first');
    const { result } = renderHook(() => usePolled<string>('/api/things'));
    await act(async () => {});
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 });
    await advance(POLL_INTERVAL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    await advance(3 * POLL_INTERVAL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ data: 'first', status: 'loaded' });
  });

  it('stops asking, and abandons its request, once unmounted', async () => {
    respondWith('first');
    const { unmount } = renderHook(() => usePolled<string>('/api/things'));
    await act(async () => {});
    const inFlight = pendingResponse();
    await advance(POLL_INTERVAL_MS);
    const [, init] = mockFetch.mock.calls[1] as [string, RequestInit];

    unmount();
    expect(init.signal?.aborted).toBe(true);
    await inFlight.answer('late');
    await advance(3 * POLL_INTERVAL_MS);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
