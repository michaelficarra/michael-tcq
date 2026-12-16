/**
 * Express error-handling middleware.
 *
 * Catches errors that propagate from route handlers (thrown synchronously
 * or via `next(err)`) and emits a structured log entry before responding.
 * Express 5 automatically funnels rejected-promise returns from route
 * handlers into this chain too.
 *
 * Errors that carry a 4xx `status` — the body parser's 413 for an
 * oversized body and 400 for a malformed one — are the client's mistake:
 * they're answered with that status and logged as warnings, so they stay
 * out of the admin error buffer. Anything else is a server fault, answered
 * with 500 and logged as an error.
 *
 * The httpLogger's `finish` listener still emits the normal access-log
 * entry for the response. This handler's entry is in addition and
 * carries the serialised stack trace.
 */

import type { ErrorRequestHandler } from 'express';
import { error as logError, warning, serialiseError } from './logger.js';
import { buildHttpRequestField, buildUserFields } from './httpLogger.js';
import { NOT_UNDERSTOOD_MESSAGE } from './refusals.js';

/** The client-error status an error carries, if it carries one. */
function clientErrorStatus(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  const status = clientErrorStatus(err) ?? 500;
  const log = status === 500 ? logError : warning;
  log('http_request_error', {
    httpRequest: buildHttpRequestField(req, status, 0n, undefined),
    ...buildUserFields(req),
    error: serialiseError(err),
  });
  if (res.headersSent) {
    // Headers already flushed — delegate to Express's default, which aborts
    // the connection. Nothing else we can safely do here.
    next(err);
    return;
  }
  const message =
    status === 500
      ? 'Couldn’t do that, as something went wrong on the server. Try again.'
      : status === 413
        ? 'Couldn’t do that, as it was too much to send at once.'
        : NOT_UNDERSTOOD_MESSAGE;
  res.status(status).json({ error: message });
};
