import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientErrorBodySchema, MAX_CLIENT_ERROR_MESSAGE_LENGTH, MAX_CLIENT_ERROR_STACK_LENGTH } from '@tcq/shared';

describe('reporting errors to the server', () => {
  const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<unknown>>();
  let reporting: typeof import('./reportError.js');
  let stopListening: AbortController;

  beforeEach(async () => {
    mockFetch.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', mockFetch);
    // What has been reported is remembered for as long as the page is open.
    vi.resetModules();
    reporting = await import('./reportError.js');
    stopListening = new AbortController();
    reporting.reportUncaughtErrors(stopListening.signal);
  });

  afterEach(() => {
    stopListening.abort();
    vi.unstubAllGlobals();
  });

  /** The reports sent, each of which must be one that the server accepts. */
  const sent = () =>
    mockFetch.mock.calls.map(([url, init]) => {
      expect(url).toBe('/api/client-errors');
      return ClientErrorBodySchema.parse(JSON.parse(init.body as string));
    });

  /** Raise the event with which a browser tells a page of a promise that nothing handled. */
  function rejectUnhandled(reason: unknown) {
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
  }

  it('says what went wrong and on which page, without the rest of the address', () => {
    window.history.replaceState(null, '', '/meeting/calm-foxes-hide?secret=1#queue');
    const error = new TypeError('nothing there');
    reporting.reportClientError('render', error, 'at Queue');
    expect(sent()).toEqual([
      {
        kind: 'render',
        message: 'TypeError: nothing there',
        stack: error.stack,
        componentStack: 'at Queue',
        path: '/meeting/calm-foxes-hide',
        eventId: expect.any(String),
      },
    ]);
  });

  it('reports errors that nothing caught, and promises that nothing handled', () => {
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('thrown') }));
    rejectUnhandled(new Error('rejected'));
    rejectUnhandled('just text');
    expect(sent()).toMatchObject([
      { kind: 'uncaught', message: 'Error: thrown' },
      { kind: 'rejection', message: 'Error: rejected' },
      { kind: 'rejection', message: 'just text' },
    ]);
  });

  it('leaves out what isn’t an error of the app’s', () => {
    // As browsers warn of a ResizeObserver with more to do, or of a script whose errors are hidden.
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));
    const foreign = new Error('from an extension');
    foreign.stack = 'Error: from an extension\n    at chrome-extension://abcdef/inject.js:1:1';
    window.dispatchEvent(new ErrorEvent('error', { error: foreign }));
    expect(sent()).toEqual([]);
  });

  it('reports each error once, however often it comes back', () => {
    // A tab that can't be shown is tried again whenever the meeting changes.
    const error = new Error('again');
    for (let i = 0; i < 3; i++) reporting.reportClientError('render', error);
    expect(sent()).toHaveLength(1);
  });

  it('stops after a few, so that a page that keeps failing doesn’t keep sending', () => {
    for (let i = 0; i < 50; i++) reporting.reportClientError('render', new Error(`number ${i}`));
    expect(sent()).toHaveLength(reporting.MAX_REPORTS);
  });

  it('cuts down what is too long to send', () => {
    const error = new Error('m'.repeat(2 * MAX_CLIENT_ERROR_MESSAGE_LENGTH));
    error.stack = 's'.repeat(2 * MAX_CLIENT_ERROR_STACK_LENGTH);
    reporting.reportClientError('render', error, 'c'.repeat(2 * MAX_CLIENT_ERROR_STACK_LENGTH));
    expect(sent()).toHaveLength(1);
  });

  it('says nothing more if the report can’t be sent', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    reporting.reportClientError('render', new Error('offline'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  describe('Sentry’s SDK', () => {
    const tracker = { capture: vi.fn(), noteSocketEvent: vi.fn() };
    const startSentry = vi.fn(() => tracker);

    beforeEach(() => {
      vi.clearAllMocks();
      mockFetch.mockResolvedValue({ ok: true });
      vi.doMock('./sentry.js', () => ({ startSentry }));
    });

    afterEach(() => {
      vi.doUnmock('./sentry.js');
      vi.restoreAllMocks();
    });

    /** Let whatever the page started run as far as it can. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('is asked for once the page’s own files have loaded, whether or not it could be drawn', async () => {
      vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
      reporting.trackErrorsOnceLoaded();
      await settle();
      expect(startSentry).not.toHaveBeenCalled();

      window.dispatchEvent(new Event('load'));
      await vi.waitFor(() => expect(startSentry).toHaveBeenCalledTimes(1));
      window.dispatchEvent(new Event('load'));
      await settle();
      expect(startSentry).toHaveBeenCalledTimes(1);
    });

    it('is asked for at once if the page has loaded already', async () => {
      vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete');
      reporting.trackErrorsOnceLoaded();
      await vi.waitFor(() => expect(startSentry).toHaveBeenCalledTimes(1));
    });

    it('tells Sentry’s SDK of each error too, under the same ID', async () => {
      await reporting.startErrorTracking();
      const error = new TypeError('nothing there');
      reporting.reportClientError('render', error, 'at Queue');
      const [{ eventId }] = sent();
      expect(tracker.capture.mock.calls).toEqual([[{ kind: 'render', error, componentStack: 'at Queue', eventId }]]);
    });

    it('tells it of those from before it had loaded, once', async () => {
      const early = new Error('early');
      reporting.reportClientError('uncaught', early);
      expect(startSentry).not.toHaveBeenCalled();

      // Asking for it again changes nothing.
      await Promise.all([reporting.startErrorTracking(), reporting.startErrorTracking()]);
      await reporting.startErrorTracking();
      expect(startSentry).toHaveBeenCalledTimes(1);
      const [{ eventId }] = sent();
      expect(tracker.capture.mock.calls).toEqual([[{ kind: 'uncaught', error: early, eventId }]]);
    });

    it('holds it to the same limits as the log', async () => {
      await reporting.startErrorTracking();
      const error = new Error('again');
      for (let i = 0; i < 3; i++) reporting.reportClientError('render', error);
      expect(tracker.capture).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 50; i++) reporting.reportClientError('render', new Error(`number ${i}`));
      expect(tracker.capture).toHaveBeenCalledTimes(reporting.MAX_REPORTS);
    });

    it('tells it of the app’s messages, which go nowhere until it has loaded', async () => {
      reporting.noteSocketEvent('sent', 'queue:add');
      await reporting.startErrorTracking();
      reporting.noteSocketEvent('received', 'queue:added');
      expect(tracker.noteSocketEvent.mock.calls).toEqual([['received', 'queue:added']]);
    });

    it('tells the server’s log first, in case the SDK is what is broken', async () => {
      await reporting.startErrorTracking();
      tracker.capture.mockImplementationOnce(() => {
        throw new Error('the SDK is broken');
      });
      expect(() => reporting.reportClientError('render', new Error('ours'))).toThrow('the SDK is broken');
      expect(sent()).toMatchObject([{ message: 'Error: ours' }]);
    });

    it('goes on telling the server’s log if it can’t be loaded', async () => {
      startSentry.mockImplementationOnce(() => {
        throw new TypeError('Failed to fetch dynamically imported module');
      });
      await reporting.startErrorTracking();
      reporting.reportClientError('render', new Error('later'));
      expect(sent()).toMatchObject([{ message: 'Error: later' }]);
    });
  });
});
