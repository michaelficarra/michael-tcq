/**
 * Tests for the service worker in `public/sw.js`.
 *
 * The worker is served as-is rather than bundled, so it can't be imported
 * like a module. Instead, each test runs its source as a classic script in a
 * fresh `node:vm` context, the way a browser loads it, with a fake
 * `ServiceWorkerGlobalScope` as `self`, then dispatches events to the
 * listeners it registered.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const source = readFileSync(join(import.meta.dirname, '../public/sw.js'), 'utf8');

/** A window client as `clients.matchAll` reports it. */
interface FakeWindowClient {
  url: string;
  focus: ReturnType<typeof vi.fn>;
}

function windowClient(path: string): FakeWindowClient {
  return { url: `https://tcq.example.com${path}`, focus: vi.fn(async () => {}) };
}

/**
 * Load the worker into a fake global scope. `windows` is what
 * `clients.matchAll` resolves to, most recently focused first.
 */
function loadWorker(windows: FakeWindowClient[] = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const scope = {
    location: new URL('https://tcq.example.com/sw.js'),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: vi.fn(async () => {}),
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => null),
    },
  };
  runInNewContext(source, { self: scope, URL });

  /** Dispatch an event, then wait for whatever it passed to `waitUntil`. */
  async function dispatch(type: string, event: object): Promise<void> {
    const pending: Promise<unknown>[] = [];
    const listener = listeners.get(type);
    expect(listener, `no ${type} listener`).toBeDefined();
    listener!({ ...event, waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
    await Promise.all(pending);
  }

  /** Click a notification whose `data.url` is `url`; returns the notification. */
  async function click(url: string) {
    const notification = { data: { url }, close: vi.fn() };
    await dispatch('notificationclick', { notification });
    return notification;
  }

  return { scope, dispatch, click };
}

describe('service worker', () => {
  it('takes over from an older version as soon as it installs', async () => {
    const { scope, dispatch } = loadWorker();
    await dispatch('install', {});
    expect(scope.skipWaiting).toHaveBeenCalled();
  });

  it("focuses the meeting's most recently focused tab when a notification is clicked", async () => {
    const elsewhere = windowClient('/meeting/other-meeting');
    const recent = windowClient('/meeting/m#queue');
    const older = windowClient('/meeting/m#agenda');
    const { scope, click } = loadWorker([elsewhere, recent, older]);

    const notification = await click('/meeting/m');

    expect(notification.close).toHaveBeenCalled();
    expect(scope.clients.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
    expect(recent.focus).toHaveBeenCalled();
    expect(older.focus).not.toHaveBeenCalled();
    expect(elsewhere.focus).not.toHaveBeenCalled();
    expect(scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('opens the meeting when none of the open tabs shows it', async () => {
    const home = windowClient('/');
    const other = windowClient('/meeting/other-meeting');
    const { scope, click } = loadWorker([home, other]);

    const notification = await click('/meeting/m');

    expect(notification.close).toHaveBeenCalled();
    expect(home.focus).not.toHaveBeenCalled();
    expect(other.focus).not.toHaveBeenCalled();
    expect(scope.clients.openWindow).toHaveBeenCalledWith('https://tcq.example.com/meeting/m');
  });
});
