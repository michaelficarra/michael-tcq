/**
 * Sentry's SDK, which describes an error in the app along with what happened on
 * the page before it. `reportError.ts` decides which errors it is told of, and
 * is the only module to load this one, once the page's own files have loaded:
 * imported directly, the SDK would be in what every page downloads before it
 * can show anything.
 *
 * What it describes goes to TCQ's own server, which leaves out whatever Sentry
 * isn't to have and sends on the rest (the server's `sentry.ts`). The server
 * can't tell the app's own words from what somebody wrote, though, so that has
 * to be left out here.
 */

import {
  addBreadcrumb,
  BrowserClient,
  breadcrumbsIntegration,
  captureReactException,
  defaultStackParser,
  httpContextIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
  setCurrentClient,
  type Breadcrumb,
} from '@sentry/react';
import type { ClientErrorBody } from '@tcq/shared';

/** The path that the server takes the SDK's events at. */
const EVENTS_PATH = '/api/client-errors/event';

/**
 * The SDK does nothing without the address of a project in Sentry. This isn't
 * one: only the server knows the real one, so that nobody can send there what
 * the server would have refused.
 */
const PLACEHOLDER_DSN = 'https://placeholder@tunnel.invalid/1';

/**
 * What to tell of an attribute of an element that was clicked or typed in: only
 * those that never hold what somebody wrote, as labels and tooltips do. Of its
 * classes, that is only those that always apply, as with the rest (`hover:…`)
 * nobody could read the list.
 */
function maskAttribute(name: string, value: string): string {
  if (name === 'id' || name === 'type') return value;
  if (name !== 'class') return '…';
  return value
    .split(/\s+/)
    .filter((className) => !className.includes(':'))
    .join(' ');
}

/**
 * The requests that say nothing of what happened: Socket.IO's, whose messages
 * are noted by name, and the reports of errors.
 */
const UNREMARKABLE_REQUEST = /\/(?:socket\.io|api\/client-errors)(?:\/|\?|$)/;

/** How much of what came before an error is kept. A busy meeting sends the page several messages a minute. */
const MAX_BREADCRUMBS = 50;

/** An error in the app, and what is known of it. */
export interface ErrorReport {
  kind: ClientErrorBody['kind'];
  error: unknown;
  /** React's account of where it was. */
  componentStack?: string;
  /** The ID it has in the server's log, and is to have in Sentry. */
  eventId: string;
}

/** What the rest of the app may ask of the SDK. */
export interface ErrorTracker {
  capture(report: ErrorReport): void;
  /** Keep the name of a Socket.IO message, as part of what came before whatever goes wrong next. */
  noteSocketEvent(direction: 'sent' | 'received', name: string): void;
}

/**
 * Start following what happens on the page. Only the parts of the SDK that are
 * needed for that are named, so that the build leaves out the rest. In
 * particular, it doesn't look for errors itself, as `reportError.ts` does.
 */
export function startSentry(): ErrorTracker {
  const client = new BrowserClient({
    dsn: PLACEHOLDER_DSN,
    tunnel: EVENTS_PATH,
    transport: makeFetchTransport,
    // A page of another site can't send this type without the browser asking
    // the server first whether it may.
    transportOptions: { headers: { 'Content-Type': 'application/x-sentry-envelope' } },
    stackParser: defaultStackParser,
    integrations: [
      breadcrumbsIntegration({
        dom: { maskAttribute },
        // Each event would otherwise be noted as having come before the next.
        sentry: false,
      }),
      httpContextIntegration(),
      linkedErrorsIntegration(),
    ],
    maxBreadcrumbs: MAX_BREADCRUMBS,
    beforeBreadcrumb,
    dataCollection: { userInfo: false },
    // These count the errors that weren't sent, which nobody would look at.
    sendClientReports: false,
  });
  setCurrentClient(client);
  client.init();

  return {
    capture({ kind, error, componentStack, eventId }) {
      // This gives the components as the stack of an error that led to this
      // one, as Sentry looks up in the source only what is in an error's stack.
      captureReactException(
        error,
        { componentStack },
        {
          event_id: eventId,
          // Only those in rendering are caught, by an error boundary.
          mechanism: { type: kind, handled: kind === 'render' },
        },
      );
    },
    noteSocketEvent(direction, name) {
      addBreadcrumb({ category: `socket.${direction}`, message: name });
    },
  };
}

/** Keep something that happened, unless it is a request that says nothing. */
function beforeBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const { category, data } = breadcrumb;
  if (typeof data?.url === 'string' && UNREMARKABLE_REQUEST.test(data.url)) return null;
  if (category === 'navigation' && data) {
    return { ...breadcrumb, data: { ...data, from: onThisPage(data.from), to: onThisPage(data.to) } };
  }
  return breadcrumb;
}

/**
 * Where the page went, or came from. The app changes tab by its fragment alone
 * (`#queue`), which the SDK takes to be the home page's (`/#queue`). It notes
 * the change before it is made, so the page still has the path it was on.
 * Nothing in the app leads from another page to a tab of the home page, which
 * would look the same.
 */
function onThisPage(address: unknown): unknown {
  if (typeof address !== 'string' || !address.startsWith('/#')) return address;
  return window.location.pathname + address.slice(1);
}
