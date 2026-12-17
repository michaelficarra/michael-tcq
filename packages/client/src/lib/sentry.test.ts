import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getIsolationScope } from '@sentry/react';
import { startSentry, type ErrorTracker } from './sentry.js';

const EVENT_ID = '0123456789abcdef0123456789abcdef';

describe('Sentry’s SDK in the page', () => {
  const mockFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  let tracker: ErrorTracker;

  // As in a page, the SDK starts once, and wraps the page's `fetch` for good.
  beforeAll(() => {
    vi.stubGlobal('fetch', mockFetch);
    tracker = startSentry();
  });

  afterAll(() => void vi.unstubAllGlobals());

  beforeEach(() => {
    mockFetch.mockReset().mockImplementation(async () => new Response(null, { status: 204 }));
    getIsolationScope().clearBreadcrumbs();
  });

  afterEach(() => document.body.replaceChildren());

  /** Report an error, and return the event that the server is sent for it. */
  async function capture(error: unknown = new TypeError('nothing there'), componentStack?: string) {
    mockFetch.mockClear();
    tracker.capture({ kind: 'render', error, componentStack, eventId: EVENT_ID });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('/api/client-errors/event');
    // The server refuses an event in any other form (see `readErrorEvent` in its
    // `sentry.ts`), so if a new version of the SDK changes it, so must that.
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/x-sentry-envelope');
    const parts = (init?.body as string).split('\n').map((line) => JSON.parse(line));
    expect(parts).toHaveLength(3);
    expect(parts[1]).toMatchObject({ type: 'event' });
    return parts[2];
  }

  it('sends an error to TCQ’s own server, under the ID it was given', async () => {
    const event = await capture();
    expect(event).toMatchObject({
      event_id: EVENT_ID,
      exception: {
        values: [{ type: 'TypeError', value: 'nothing there', mechanism: { type: 'render', handled: true } }],
      },
    });
    expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
  });

  it('says which component an error was in, as places in the code that Sentry can find in the source', async () => {
    const componentStack = `
    at Queue (https://tcq.example/assets/page-D4_x.js:1:2345)
    at div (<anonymous>)
    at MeetingTab (https://tcq.example/assets/page-D4_x.js:1:6789)`;
    const { exception } = await capture(undefined, componentStack);
    const [component, error] = exception.values;
    expect(exception.values).toHaveLength(2);
    expect(component.type).toBe('React ErrorBoundary TypeError');
    // The innermost is last, as with calls.
    expect(component.stacktrace.frames).toMatchObject([
      { function: 'MeetingTab', filename: 'https://tcq.example/assets/page-D4_x.js', lineno: 1, colno: 6789 },
      { function: 'div', filename: '<anonymous>' },
      { function: 'Queue', filename: 'https://tcq.example/assets/page-D4_x.js', lineno: 1, colno: 2345 },
    ]);
    // The error itself stays last, which is what Sentry names the issue after.
    expect(error).toMatchObject({ type: 'TypeError', mechanism: { type: 'render', handled: true } });
  });

  it('includes the errors that led to it', async () => {
    const event = await capture(new Error('outer', { cause: new RangeError('inner') }));
    expect(event.exception.values.map(({ type }: { type: string }) => type)).toEqual(['RangeError', 'Error']);
  });

  it('says which of the app’s messages came before it, by name alone', async () => {
    tracker.noteSocketEvent('sent', 'queue:add');
    tracker.noteSocketEvent('received', 'queue:added');
    expect((await capture()).breadcrumbs).toMatchObject([
      { category: 'socket.sent', message: 'queue:add' },
      { category: 'socket.received', message: 'queue:added' },
    ]);
  });

  it('says what was clicked, but nothing that could hold what somebody wrote', async () => {
    const button = document.createElement('button');
    button.id = 'entry-1';
    button.type = 'button';
    button.className = 'primary hover:underline';
    const written = 'Temporal for stage 4';
    for (const name of ['aria-label', 'title', 'name', 'alt']) button.setAttribute(name, written);
    button.textContent = written;
    document.body.append(button);
    button.click();

    const { breadcrumbs } = await capture();
    expect(breadcrumbs).toHaveLength(1);
    expect(breadcrumbs[0]).toMatchObject({ category: 'ui.click' });
    // Nor every class that applies only at times, of which most controls have many.
    expect(breadcrumbs[0].message).toContain('button#entry-1.primary[');
    expect(breadcrumbs[0].message).toContain('[type="button"]');
    expect(JSON.stringify(breadcrumbs)).not.toContain('Temporal');
  });

  it('says what was asked of the server, other than by Socket.IO and these reports', async () => {
    await fetch('/api/my-meetings');
    await fetch('/api/client-errors', { method: 'POST' });
    const request = new XMLHttpRequest();
    request.open('GET', `${window.location.origin}/socket.io/?EIO=4&transport=polling&sid=abc`);
    const finished = new Promise((resolve) => request.addEventListener('loadend', resolve));
    request.send();
    await finished;

    const { breadcrumbs } = await capture();
    expect(breadcrumbs).toMatchObject([{ category: 'fetch', data: { url: '/api/my-meetings', status_code: 204 } }]);
  });

  it('says which tab the page was on, and which were opened before', async () => {
    window.history.replaceState(null, '', '/meeting/calm-foxes-hide#agenda');
    window.history.pushState(null, '', '#queue');
    const { breadcrumbs, request } = await capture();
    expect(breadcrumbs.at(-1)).toMatchObject({
      category: 'navigation',
      data: { from: '/meeting/calm-foxes-hide#agenda', to: '/meeting/calm-foxes-hide#queue' },
    });
    expect(request.url).toBe(window.location.href);

    window.history.pushState(null, '', '/');
    window.history.replaceState(null, '', '#admin');
    expect((await capture()).breadcrumbs.at(-1)).toMatchObject({ data: { from: '/', to: '/#admin' } });
  });

  it('keeps only the latest of what came before', async () => {
    for (let i = 0; i < 60; i++) tracker.noteSocketEvent('received', `event ${i}`);
    const { breadcrumbs } = await capture();
    expect(breadcrumbs).toHaveLength(50);
    expect(breadcrumbs.at(-1).message).toBe('event 59');
  });
});
