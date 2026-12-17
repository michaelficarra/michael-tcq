/**
 * HTTP request access-logging middleware.
 *
 * Emits one structured log entry per request, shaped for Cloud Logging's
 * special handling of HTTP requests. The VM's logging agent moves the field
 * named `HTTP_REQUEST_FIELD`, which matches LogEntry.HttpRequest, out of the
 * payload to the entry's own `httpRequest`, which the Logs Explorer renders
 * inline.
 *
 *   https://cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry#HttpRequest
 *   https://docs.fluentbit.io/manual/data-pipeline/outputs/stackdriver_special_fields
 *
 * Authenticated user fields (`provider`, `accountId`, `handle`, `isAdmin`)
 * ride alongside at the top level — they're not part of the GCP schema but
 * are the primary thing we'll filter on.
 */

import type { RequestHandler } from 'express';
import { log, formatLatency } from './logger.js';
import { recordHttpResponse } from './httpCounters.js';

/**
 * The field that holds the details of an HTTP request. The agent on
 * Container-Optimized OS is Fluent Bit, which looks for this name, and not for
 * the `httpRequest` that Cloud Run's does.
 */
export const HTTP_REQUEST_FIELD = 'logging.googleapis.com/http_request';

/** Truncate strings we log to avoid unbounded field sizes. */
const USER_AGENT_MAX = 200;

/**
 * The status logged for a request that the browser gave up on before any
 * answer, for which HTTP has none. It is the one that nginx uses.
 */
const CLIENT_CLOSED_REQUEST = 499;

/**
 * Paths that should not be logged. Whatever watches over the server hits
 * `/api/health` very frequently and it would dominate the log volume.
 */
const SKIP_PATHS = new Set(['/api/health']);

/**
 * What every open home page asks for again and again (see `usePolled` in the
 * client). Answers are logged as `DEBUG`, as they would otherwise be most of
 * the log, so that `severity>=INFO` leaves them out.
 */
const POLLED_PATHS = new Set([
  '/api/my-meetings',
  '/api/admin/meetings',
  '/api/admin/diagnostics',
  '/api/admin/premium-users',
]);

/**
 * An address without the values with which a provider sends somebody back to
 * sign in: the code stands for their account until it is used.
 */
function withoutSecrets(url: string): string {
  return url.replace(/([?&](?:code|state)=)[^&#]*/gi, '$1REDACTED');
}

function selectSeverity(status: number): 'INFO' | 'WARNING' | 'ERROR' {
  if (status >= 500) return 'ERROR';
  if (status >= 400) return 'WARNING';
  return 'INFO';
}

/**
 * The details of a request and its response, as a LogEntry.HttpRequest, to
 * merge into a log entry. Exported so the Express error-handling middleware
 * can produce a consistent payload for the error entry it logs alongside the
 * normal access log.
 */
export function buildHttpRequestFields(
  req: {
    method: string;
    originalUrl: string;
    httpVersion: string;
    ip?: string;
    get(name: string): string | undefined;
  },
  status: number,
  latencyNs: bigint,
  responseSize: string | undefined,
): Record<string, unknown> {
  const httpRequest: Record<string, unknown> = {
    requestMethod: req.method,
    requestUrl: withoutSecrets(req.originalUrl),
    status,
    protocol: `HTTP/${req.httpVersion}`,
    latency: formatLatency(latencyNs),
  };

  const userAgent = req.get('user-agent');
  if (userAgent) httpRequest.userAgent = userAgent.slice(0, USER_AGENT_MAX);

  const referer = req.get('referer');
  if (referer) httpRequest.referer = withoutSecrets(referer);

  if (req.ip) httpRequest.remoteIp = req.ip;

  if (responseSize) httpRequest.responseSize = responseSize;

  return { [HTTP_REQUEST_FIELD]: httpRequest };
}

/**
 * Extract the user identity fields to merge into a log entry, if any.
 * Grouped under `user` so attribution stays together and doesn't collide
 * with other top-level fields in Cloud Logging.
 */
export function buildUserFields(req: {
  session?: { user?: { provider?: string; accountId?: string; handle?: string; isAdmin?: boolean } };
}): { user?: { provider?: string; accountId?: string; handle?: string; isAdmin?: boolean } } {
  const u = req.session?.user;
  if (!u) return {};
  return { user: { provider: u.provider, accountId: u.accountId, handle: u.handle, isAdmin: u.isAdmin } };
}

/**
 * Express middleware that logs an access-log entry when the response
 * finishes, or when the connection closes before it does. Must be mounted before the route handlers so every request passes
 * through. It may come before the session middleware, as the user is read only
 * once the response is done.
 */
export const httpLogger: RequestHandler = (req, res, next) => {
  // Bypass health checks to avoid a constant stream of identical entries.
  if (SKIP_PATHS.has(req.path)) {
    next();
    return;
  }

  const start = process.hrtime.bigint();
  const polled = req.method === 'GET' && POLLED_PATHS.has(req.path);

  // Unlike `finish`, this is always emitted, whatever becomes of the response.
  res.on('close', () => {
    const latencyNs = process.hrtime.bigint() - start;
    const contentLength = res.getHeader('content-length');
    // `content-length` from Express may be a number or a string; coerce to
    // the string form GCP expects (HttpRequest.responseSize is an int64).
    const responseSize =
      typeof contentLength === 'number'
        ? String(contentLength)
        : typeof contentLength === 'string'
          ? contentLength
          : undefined;

    if (!res.writableFinished) {
      const status = res.headersSent ? res.statusCode : CLIENT_CLOSED_REQUEST;
      log('INFO', 'http_request', {
        ...buildHttpRequestFields(req, status, latencyNs, responseSize),
        ...buildUserFields(req),
        aborted: true,
      });
      return;
    }

    const severity = selectSeverity(res.statusCode);
    log(polled && severity === 'INFO' ? 'DEBUG' : severity, 'http_request', {
      ...buildHttpRequestFields(req, res.statusCode, latencyNs, responseSize),
      ...buildUserFields(req),
    });

    // Update the diagnostic counters after logging. Health-check skipping
    // happens above, so the uptime probe doesn't pollute these totals.
    recordHttpResponse(res.statusCode);
  });

  next();
};
