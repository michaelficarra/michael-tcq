import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import * as reportError from '../lib/reportError.js';
import { AuthProvider, useAuth } from './AuthContext.js';

// Mock fetch globally — every test stubs the responses it expects.
const mockFetch = vi.fn();

// In-memory BroadcastChannel implementation used in tests. The real
// BroadcastChannel API does not deliver messages between instances in the
// same browsing context, which makes it hard to write a same-window test
// asserting that AuthProvider's outgoing post is received by another
// listener. The mock relaxes that constraint and delivers asynchronously
// (via a microtask) to mirror the real API's async semantics.
class MockBroadcastChannel {
  static byName = new Map<string, Set<MockBroadcastChannel>>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  readonly name: string;

  constructor(name: string) {
    this.name = name;
    if (!MockBroadcastChannel.byName.has(name)) {
      MockBroadcastChannel.byName.set(name, new Set());
    }
    MockBroadcastChannel.byName.get(name)!.add(this);
  }

  postMessage(data: unknown) {
    const peers = MockBroadcastChannel.byName.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === this || peer.closed) continue;
      queueMicrotask(() => {
        peer.onmessage?.({ data });
      });
    }
  }

  close() {
    this.closed = true;
    MockBroadcastChannel.byName.get(this.name)?.delete(this);
  }

  static reset() {
    MockBroadcastChannel.byName.clear();
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
  MockBroadcastChannel.reset();
  mockFetch.mockReset();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const ALICE = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};
const BOB = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

function mockMeOnce(
  user: typeof ALICE | null,
  opts: { mockAuth?: boolean; isAdmin?: boolean; reportsErrors?: boolean } = {},
) {
  if (user === null) {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 });
  } else {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ ...user, ...opts, mockAuth: !!opts.mockAuth, isAdmin: !!opts.isAdmin }),
    });
  }
}

function CurrentUser() {
  const { user, loading } = useAuth();
  if (loading) return <span>loading</span>;
  return <span>{user ? user.handle : 'anon'}</span>;
}

describe('AuthContext when the server fails to answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Let `ms` pass, and everything that it sets off finish. */
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  const renderCurrentUser = () =>
    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

  it.each([
    ['an error', () => mockFetch.mockResolvedValueOnce({ ok: false, status: 503 })],
    ['no answer', () => mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ])('keeps loading after %s, rather than asking to sign in, and tries again', async (_, fail) => {
    fail();
    fail();
    mockMeOnce(ALICE);
    renderCurrentUser();
    await wait(0);
    expect(screen.getByText('loading')).toBeInTheDocument();

    await wait(10_000);
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('keeps the current user, here and in other tabs, until it hears otherwise', async () => {
    mockMeOnce(ALICE);
    renderCurrentUser();
    await wait(0);
    const otherTab = new BroadcastChannel('tcq:auth');
    const heard = vi.fn();
    otherTab.onmessage = heard;

    mockFetch.mockResolvedValueOnce({ ok: false, status: 502 });
    otherTab.postMessage({ type: 'auth-changed' });
    await wait(0);
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(localStorage.getItem('tcq:auth:id')).toBe('github:alice');

    mockMeOnce(null);
    await wait(10_000);
    expect(screen.getByText('anon')).toBeInTheDocument();
    expect(heard).toHaveBeenCalledTimes(1);
    otherTab.close();
  });
});

describe('AuthContext and error tracking', () => {
  /** Show the page to someone, or to nobody, and wait until it knows who. */
  async function open(user: typeof ALICE | null, reportsErrors?: boolean) {
    const start = vi.spyOn(reportError, 'startErrorTracking').mockResolvedValue();
    mockMeOnce(user, reportsErrors === undefined ? {} : { reportsErrors });
    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByText(user ? user.handle : 'anon')).toBeInTheDocument());
    // The page shows who is signed in before the effects that follow from it run.
    await act(async () => {});
    return start;
  }

  afterEach(() => void vi.restoreAllMocks());

  it('starts it where the server passes errors on', async () => {
    expect(await open(ALICE, true)).toHaveBeenCalled();
  });

  it.each([
    ['the server doesn’t pass errors on', ALICE],
    ['nobody is signed in', null],
  ])('never downloads it where %s', async (_, user) => {
    expect(await open(user)).not.toHaveBeenCalled();
  });
});

describe('AuthContext cross-tab sync', () => {
  it('seeds the localStorage marker on first read without broadcasting', async () => {
    mockMeOnce(ALICE);
    // Observer attaches before the provider mounts so we can assert it
    // never receives a message during the initial bootstrap.
    const observer = new BroadcastChannel('tcq:auth');
    const received = vi.fn();
    observer.onmessage = received;

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());
    // Drain microtasks so any erroneously queued broadcast would have arrived.
    await act(async () => {
      await Promise.resolve();
    });

    expect(localStorage.getItem('tcq:auth:id')).toBe('github:alice');
    expect(received).not.toHaveBeenCalled();
    observer.close();
  });

  it('does not broadcast when the marker matches the fetched user', async () => {
    localStorage.setItem('tcq:auth:id', 'github:alice');
    mockMeOnce(ALICE);

    const observer = new BroadcastChannel('tcq:auth');
    const received = vi.fn();
    observer.onmessage = received;

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());
    await act(async () => {
      await Promise.resolve();
    });

    expect(received).not.toHaveBeenCalled();
    observer.close();
  });

  it('broadcasts when the fetched identity differs from the marker (e.g., post-login bootstrap)', async () => {
    // Simulate Tab A returning from /auth/github — last-known identity was
    // logged-out, the fresh /api/me reveals a logged-in user.
    localStorage.setItem('tcq:auth:id', '');
    mockMeOnce(ALICE);

    const observer = new BroadcastChannel('tcq:auth');
    const received = vi.fn();
    observer.onmessage = received;

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());
    await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
    expect(received.mock.calls[0]?.[0]?.data).toEqual({ type: 'auth-changed' });
    expect(localStorage.getItem('tcq:auth:id')).toBe('github:alice');
    observer.close();
  });

  it('broadcasts a logout (user key → empty) when the marker held a previous user', async () => {
    localStorage.setItem('tcq:auth:id', 'github:alice');
    mockMeOnce(null);

    const observer = new BroadcastChannel('tcq:auth');
    const received = vi.fn();
    observer.onmessage = received;

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('anon')).toBeInTheDocument());
    await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem('tcq:auth:id')).toBe('');
    observer.close();
  });

  it('refetches /api/me when an auth-changed message arrives on the channel', async () => {
    localStorage.setItem('tcq:auth:id', 'github:alice');
    mockMeOnce(ALICE);
    // Second fetch — peer broadcast indicates identity may have changed.
    mockMeOnce(BOB);

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

    // A peer tab updates the marker (this is what the broadcasting tab
    // would have done before posting) so the receiver doesn't re-broadcast
    // and create a feedback loop.
    localStorage.setItem('tcq:auth:id', 'github:bob');
    const peer = new BroadcastChannel('tcq:auth');
    peer.postMessage({ type: 'auth-changed' });

    await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());
    expect(mockFetch).toHaveBeenCalledTimes(2);
    peer.close();
  });

  it('ignores an earlier answer that arrives after a later one', async () => {
    let answerFirst!: (response: unknown) => void;
    mockFetch.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    mockMeOnce(BOB);

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );
    // Another tab signs in as Bob while the first answer is on its way.
    const peer = new BroadcastChannel('tcq:auth');
    peer.postMessage({ type: 'auth-changed' });
    await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());

    await act(async () => answerFirst({ ok: true, json: () => Promise.resolve({ ...ALICE }) }));
    expect(screen.getByText('bob')).toBeInTheDocument();
    peer.close();
  });

  it('switchUser triggers a broadcast when the identity changes', async () => {
    localStorage.setItem('tcq:auth:id', 'github:alice');
    mockMeOnce(ALICE);
    // Sequence triggered by switchUser():
    //   POST /api/dev/switch-user → fetchMe() → /api/me returns BOB.
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(BOB) });
    mockMeOnce(BOB);

    function SwitchHarness() {
      const { user, switchUser } = useAuth();
      return (
        <>
          <span>{user?.handle ?? 'anon'}</span>
          <button onClick={() => switchUser('bob')}>switch</button>
        </>
      );
    }

    const observer = new BroadcastChannel('tcq:auth');
    const received = vi.fn();
    observer.onmessage = received;

    render(
      <AuthProvider>
        <SwitchHarness />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());

    await act(async () => {
      screen.getByRole('button', { name: 'switch' }).click();
    });

    await waitFor(() => expect(screen.getByText('bob')).toBeInTheDocument());
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/dev/switch-user',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ username: 'bob' }) }),
    );
    await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
    expect(received.mock.calls[0]?.[0]?.data).toEqual({ type: 'auth-changed' });
    expect(localStorage.getItem('tcq:auth:id')).toBe('github:bob');
    observer.close();
  });

  it('renders without throwing when BroadcastChannel is unavailable', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    localStorage.setItem('tcq:auth:id', '');
    mockMeOnce(ALICE);

    render(
      <AuthProvider>
        <CurrentUser />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('alice')).toBeInTheDocument());
    expect(localStorage.getItem('tcq:auth:id')).toBe('github:alice');
  });
});
