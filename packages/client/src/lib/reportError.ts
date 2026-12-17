/**
 * Telling the server of errors in the app. Nobody who could fix them would
 * otherwise hear of them, as they happen in somebody else's browser. Each is
 * reported twice: here, for the server's log, and by Sentry's SDK
 * (`sentry.ts`), which says more about it, for the server to pass on to Sentry
 * if it has a project there. Both give it the same ID. The log has it even if
 * the SDK can't be loaded, or is what went wrong.
 */

import { MAX_CLIENT_ERROR_MESSAGE_LENGTH, MAX_CLIENT_ERROR_STACK_LENGTH, type ClientErrorBody } from '@tcq/shared';
import type { ErrorReport, ErrorTracker } from './sentry.js';

/**
 * The most errors reported before the page is loaded again. The first few tell
 * what is wrong, and later ones mostly follow from them. The server's own limit
 * (`clientErrors` in its `rateLimit.ts`) allows for a few pages that reach this.
 */
export const MAX_REPORTS = 5;

/** The errors reported so far, each as its message and stack. */
const reported = new Set<string>();

/** Sentry's SDK, once it has loaded. */
let tracker: ErrorTracker | null = null;

/** Whether the SDK has been asked for. */
let startingTracker = false;

/** The errors from before the SDK loaded, at most `MAX_REPORTS`, to tell it of once it has. */
const untracked: ErrorReport[] = [];

/** Load Sentry's SDK, unless the page has already, to describe every error so far and from now on. */
export async function startErrorTracking(): Promise<void> {
  if (startingTracker) return;
  startingTracker = true;
  try {
    const { startSentry } = await import('./sentry.js');
    tracker = startSentry();
    for (const report of untracked.splice(0)) tracker.capture(report);
  } catch {
    // The server's log still has every error.
  }
}

/**
 * Load Sentry's SDK once the page's own files have loaded, so as not to hold
 * them up. It doesn't wait for React to draw anything, as a page that can't be
 * drawn is the error that most needs reporting.
 */
export function trackErrorsOnceLoaded(): void {
  if (document.readyState === 'complete') void startErrorTracking();
  else window.addEventListener('load', () => void startErrorTracking(), { once: true });
}

/** Keep the name of a Socket.IO message, to tell Sentry what came before an error. */
export function noteSocketEvent(direction: 'sent' | 'received', name: string): void {
  tracker?.noteSocketEvent(direction, name);
}

/** A new ID for an error, in the form that Sentry has for them. `crypto.randomUUID` is missing without HTTPS. */
function newEventId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Report an error, unless this page has reported the same one already: a tab
 * that can't be shown is tried again whenever the meeting changes.
 * `componentStack` is React's account of where it was.
 */
export function reportClientError(kind: ClientErrorBody['kind'], error: unknown, componentStack?: string): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  // Browser extensions run their own scripts in the page.
  if (stack?.includes('-extension://')) return;

  const identity = `${message}\n${stack}`;
  if (reported.size >= MAX_REPORTS || reported.has(identity)) return;
  reported.add(identity);

  const eventId = newEventId();
  const body: ClientErrorBody = {
    kind,
    message: message.slice(0, MAX_CLIENT_ERROR_MESSAGE_LENGTH),
    stack: stack?.slice(0, MAX_CLIENT_ERROR_STACK_LENGTH),
    componentStack: componentStack?.slice(0, MAX_CLIENT_ERROR_STACK_LENGTH),
    path: window.location.pathname.slice(0, MAX_CLIENT_ERROR_MESSAGE_LENGTH),
    eventId,
  };
  fetch('/api/client-errors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // The user may well reload the page, or leave it, at once.
    keepalive: true,
  }).catch(() => {
    // There is nobody else to tell.
  });

  // Last, so that the log has the error even if the SDK fails.
  const report: ErrorReport = { kind, error, componentStack, eventId };
  if (tracker) tracker.capture(report);
  else untracked.push(report);
}

/**
 * Report every error from now on that nothing catches, until `signal` aborts.
 * Those in rendering are reported by the `ErrorBoundary` that catches them.
 */
export function reportUncaughtErrors(signal?: AbortSignal): void {
  // Without an error, the event is a browser's warning, such as of a
  // ResizeObserver with more to do, or is from another site's script.
  window.addEventListener('error', ({ error }) => error && reportClientError('uncaught', error), { signal });
  window.addEventListener('unhandledrejection', ({ reason }) => reportClientError('rejection', reason), { signal });
}
