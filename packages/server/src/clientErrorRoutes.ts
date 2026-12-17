/**
 * Reports of errors in people's browsers, which nobody who could fix them would
 * otherwise hear of. They are taken from anyone, signed in or not, as the
 * sign-in page is the first that a newcomer sees of TCQ.
 *
 * Mount these after the session middleware, so that a report from somebody
 * who is signed in says whose it is, but before `requireAuth`.
 *
 * POST /api/client-errors — Log an error in the app in somebody's browser
 * POST /api/client-errors/event — Pass the same error on to Sentry
 */

import { Router, text, type Request, type Response } from 'express';
import { ClientErrorBodySchema, MAX_CLIENT_ERROR_EVENT_BYTES } from '@tcq/shared';
import { warning } from './logger.js';
import { allowRequest, allowUserRequest, RateLimiter, RATE_LIMITS } from './rateLimit.js';
import { NOT_UNDERSTOOD_MESSAGE } from './refusals.js';
import { createSentryRelay, readErrorEvent, SENTRY_ENVELOPE_TYPE } from './sentry.js';
import './session.js';
import { attributionFields, truncateForLog } from './socketLogger.js';

const tooMany = (retryIn: string) => `Too many reports. Try again in ${retryIn}.`;

/**
 * Spend one of the sender's reports from `limiter`, answering 429 if none are
 * left: one of their own if they are signed in, or else one of their address's,
 * which everybody who isn't signed in there shares.
 */
function allowReport(req: Request, res: Response, limiter: RateLimiter): boolean {
  const user = req.session.user;
  if (user) return allowUserRequest(res, limiter, user, tooMany);
  const address = req.ip ?? 'unknown';
  // Prefixed so that no address can be taken for a user's key.
  return allowRequest(res, limiter, `address ${address}`, tooMany, { logFields: { ip: address } });
}

export function clientErrorRoutes(): Router {
  const router = Router();

  const logLimiter = new RateLimiter({ name: 'client_errors', ...RATE_LIMITS.clientErrors });
  // Each error is reported to both endpoints, so this one needs as many.
  const eventLimiter = new RateLimiter({ name: 'client_error_events', ...RATE_LIMITS.clientErrors });

  /** Passes errors in the app on to Sentry, or is null if this server has none to pass them on to. */
  const sentry = createSentryRelay();

  // Log the error. It is a warning, not an error, as anyone can send whatever
  // they like, and the admins' list of recent errors is short.
  router.post('/client-errors', (req, res) => {
    const parsed = ClientErrorBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    if (!allowReport(req, res, logLimiter)) return;
    const user = req.session.user;
    warning('client_error', {
      clientError: parsed.data,
      userAgent: truncateForLog(req.get('user-agent')),
      ...(user && attributionFields(user)),
    });
    res.status(204).end();
  });

  // Pass the same error on to Sentry, as its SDK in the page describes it. The
  // path names neither Sentry nor its format, as ad blockers look for both.
  router.post(
    '/client-errors/event',
    text({ type: SENTRY_ENVELOPE_TYPE, limit: MAX_CLIENT_ERROR_EVENT_BYTES }),
    (req, res) => {
      // Every page sends them, whether or not there is anywhere to send them on
      // to, and an error status would show in its console.
      if (!sentry) {
        res.status(204).end();
        return;
      }
      const event = readErrorEvent(req.body);
      if (!event) {
        res.status(400).json({ error: NOT_UNDERSTOOD_MESSAGE });
        return;
      }
      if (!allowReport(req, res, eventLimiter)) return;
      // Nothing in the page depends on whether Sentry gets it, so don't wait.
      void sentry.send(event, req.session.user, req.get('user-agent'));
      res.status(204).end();
    },
  );

  return router;
}
