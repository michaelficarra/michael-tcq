/**
 * Telling the server of errors in the app, for its log. Nobody who could fix
 * them would otherwise hear of them, as they happen in somebody else's browser.
 * The server takes reports only from people who are signed in.
 */

import { MAX_CLIENT_ERROR_MESSAGE_LENGTH, MAX_CLIENT_ERROR_STACK_LENGTH, type ClientErrorBody } from '@tcq/shared';

/**
 * The most errors reported before the page is loaded again. The first few tell
 * what is wrong, and later ones mostly follow from them. The server's own limit
 * (`clientErrors` in its `rateLimit.ts`) allows for a few pages that reach this.
 */
export const MAX_REPORTS = 5;

/** The errors reported so far, each as its message and stack. */
const reported = new Set<string>();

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

  const body: ClientErrorBody = {
    kind,
    message: message.slice(0, MAX_CLIENT_ERROR_MESSAGE_LENGTH),
    stack: stack?.slice(0, MAX_CLIENT_ERROR_STACK_LENGTH),
    componentStack: componentStack?.slice(0, MAX_CLIENT_ERROR_STACK_LENGTH),
    path: window.location.pathname.slice(0, MAX_CLIENT_ERROR_MESSAGE_LENGTH),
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
