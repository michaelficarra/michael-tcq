/**
 * Passing errors in people's browsers on to Sentry, which groups them, shows
 * where in the source they were, and sends an email about each new one.
 *
 * Sentry's SDK in the page (the client's `lib/sentry.ts`) sends them here, not
 * to Sentry, for 3 reasons. Ad blockers stop what goes to Sentry. Whoever has
 * the address that Sentry takes them at could use up its quota. And Sentry is
 * another company, so what it is told is decided here: the fields named in
 * `ErrorEventSchema` and nothing else, with no address that names a meeting or
 * a person, and an ID for the user that only this server can trace to them.
 *
 * All of it is off unless `SENTRY_DSN` is set. Events are in Sentry's envelope
 * format: https://develop.sentry.dev/sdk/foundations/envelopes/
 */

import { createHmac } from 'node:crypto';
import { ClientErrorEventIdSchema, userKey } from '@tcq/shared';
import { z } from 'zod';
import { PROVIDER_TIMEOUT_MS } from './auth/provider.js';
import { serialiseError, warning } from './logger.js';
import { RATE_LIMITS, RateLimiter } from './rateLimit.js';
import type { SessionUser } from './session.js';

/** The type of an envelope's request body. */
export const SENTRY_ENVELOPE_TYPE = 'application/x-sentry-envelope';

/** How long to send nothing after Sentry says that it has had too many, if it doesn't say how long. */
const DEFAULT_PAUSE_SECONDS = 60;

/** The first line of an envelope, less what the server fills in itself. */
const EnvelopeHeaderSchema = z.object({
  /** When the browser sent it, by its own clock, which Sentry uses to correct the event's times. */
  sent_at: z.iso.datetime().optional(),
});

const ItemHeaderSchema = z.object({ type: z.literal('event') });

/**
 * What Sentry may be told of an error. Zod leaves out every key that isn't
 * here, so whatever else the SDK sends, now or in a later version, goes no
 * further. Before adding a key, check that it can't name a person or a meeting,
 * or hold what somebody wrote in one.
 *
 * The error is worth having without the rest, so if either of the last 2 keys
 * isn't as expected, only that key is left out.
 */
const ErrorEventSchema = z.object({
  event_id: ClientErrorEventIdSchema,
  timestamp: z.number().optional(),
  exception: z.object({
    /** The error, after any that led to it, such as the one that the SDK makes of the components it was in. */
    values: z
      .array(
        z.object({
          type: z.string().optional(),
          value: z.string().optional(),
          mechanism: z
            .object({
              type: z.string(),
              handled: z.boolean().optional(),
              source: z.string().optional(),
              exception_id: z.number().optional(),
              parent_id: z.number().optional(),
            })
            .optional(),
          stacktrace: z
            .object({
              /** The call that failed is the last. */
              frames: z
                .array(
                  z.object({
                    filename: z.string().optional(),
                    function: z.string().optional(),
                    lineno: z.number().optional(),
                    colno: z.number().optional(),
                    in_app: z.boolean().optional(),
                  }),
                )
                .optional(),
            })
            .optional(),
        }),
      )
      .min(1),
  }),
  /** What happened in the page before the error, oldest first. */
  breadcrumbs: z
    .array(
      z.object({
        timestamp: z.number().optional(),
        type: z.string().optional(),
        category: z.string().optional(),
        level: z.string().optional(),
        message: z.string().optional(),
        data: z
          .object({
            method: z.string().optional(),
            url: z.string().optional(),
            status_code: z.number().optional(),
            from: z.string().optional(),
            to: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional()
    .catch(undefined),
  /** The page that the error was on. */
  request: z.object({ url: z.string().optional() }).optional().catch(undefined),
});

/** An error in the app, fit to be passed on to Sentry. */
export type ErrorEvent = z.infer<typeof ErrorEventSchema> & z.infer<typeof EnvelopeHeaderSchema>;

/** An address, whole or only its path, within other text: its path, its query, and its fragment. */
const ADDRESS = /((?:https?:\/\/|\/)[^\s?#"'()]*)(?:\?[^\s#"'()]*)?(#[^\s"'()]*)?/g;

/** The parts of a path that are followed by the ID of a meeting, or the name of a user. */
const NAMES_SOMETHING = /(\/(?:meetings?|premium-users)\/)[^/]+/g;

/**
 * Leave what could name a meeting or a person out of every address in `text`:
 * its ID in the path, the whole query, which can hold part of somebody's name,
 * and whatever the fragment has after the name of a tab.
 */
function scrubAddresses(text: string): string {
  return text.replace(ADDRESS, (_, path: string, fragment = '') => {
    const [tab = ''] = /^#\w*/.exec(fragment) ?? [];
    return path.replace(NAMES_SOMETHING, '$1:id') + tab;
  });
}

/** `scrubAddresses` for every string in `value`, however deep. */
function scrubAll<T>(value: T): T {
  if (typeof value === 'string') return scrubAddresses(value) as T;
  if (Array.isArray(value)) return value.map(scrubAll) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, scrubAll(part)])) as T;
}

/**
 * The error in an envelope that the SDK in a page sent, or null if `body` isn't
 * an envelope of exactly 1 error.
 */
export function readErrorEvent(body: unknown): ErrorEvent | null {
  if (typeof body !== 'string') return null;
  // Each part is JSON on a line of its own.
  const lines = body.trimEnd().split('\n');
  if (lines.length !== 3) return null;
  let parts: unknown[];
  try {
    parts = lines.map((line) => JSON.parse(line));
  } catch {
    return null;
  }
  const header = EnvelopeHeaderSchema.safeParse(parts[0]);
  const event = ErrorEventSchema.safeParse(parts[2]);
  if (!header.success || !ItemHeaderSchema.safeParse(parts[1]).success || !event.success) return null;
  return { ...scrubAll(event.data), ...header.data };
}

/** What tells one error from another for `RATE_LIMITS.sentrySameError`: what it is, and where in the code it was. */
function errorIdentity({ exception }: ErrorEvent): string {
  const { type, stacktrace } = exception.values.at(-1)!;
  const { filename, function: name, lineno, colno } = stacktrace?.frames?.at(-1) ?? {};
  return [type, name, filename, lineno, colno].join(' ').slice(0, 300);
}

/**
 * An ID for `user` that is always the same, so that Sentry can count how many
 * people an error affects. Only someone with the server's secret could find out
 * whose it is.
 */
function anonymousId(user: SessionUser): string {
  return createHmac('sha256', process.env.SESSION_SECRET ?? '')
    .update(`sentry ${userKey(user)}`)
    .digest('hex')
    .slice(0, 16);
}

/** Sends errors to 1 project in Sentry, up to the limits in `RATE_LIMITS`. */
export class SentryRelay {
  private readonly sameErrorLimiter = new RateLimiter({ name: 'sentry_same_error', ...RATE_LIMITS.sentrySameError });
  private readonly eventLimiter = new RateLimiter({ name: 'sentry_events', ...RATE_LIMITS.sentryEvents });
  /** Nothing is sent before this time, in epoch milliseconds, as Sentry has said that it has had too many. */
  private pausedUntil = 0;

  /** `endpoint` is where the project that `dsn` names takes envelopes. */
  constructor(
    private readonly dsn: string,
    private readonly endpoint: string,
  ) {}

  /**
   * Pass an error on from `user`, or from somebody who isn't signed in, unless
   * there have been too many. It is in the server's log either way, so a
   * failure is only logged, and as a warning, since the server's own errors
   * send an email.
   */
  async send({ sent_at, ...event }: ErrorEvent, user: SessionUser | undefined, userAgent?: string): Promise<void> {
    if (Date.now() < this.pausedUntil) return;
    if (!this.allow(this.sameErrorLimiter, errorIdentity(event)) || !this.allow(this.eventLimiter, 'all')) return;

    const gitSha = process.env.GIT_SHA;
    const envelope = [
      { event_id: event.event_id, sent_at, dsn: this.dsn },
      { type: 'event' },
      {
        ...event,
        platform: 'javascript',
        level: 'error',
        environment: process.env.NODE_ENV,
        release: gitSha ? `tcq@${gitSha}` : undefined,
        // Sentry works out a location from the address it heard from, even one
        // that it doesn't keep, unless it is given one.
        user: { ...(user && { id: anonymousId(user) }), geo: {} },
        // Sentry works out the browser and its system from this.
        request: { ...event.request, headers: { 'User-Agent': userAgent } },
        // Or Sentry would take the address it heard from, the server's, for the user's.
        sdk: { name: 'tcq', version: '1', settings: { infer_ip: 'never' } },
      },
    ];
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': SENTRY_ENVELOPE_TYPE },
        body: envelope.map((part) => JSON.stringify(part)).join('\n'),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      await res.body?.cancel();
      if (res.ok) return;
      if (res.status === 429) {
        const seconds = Number(res.headers.get('Retry-After')) || DEFAULT_PAUSE_SECONDS;
        this.pausedUntil = Date.now() + seconds * 1000;
      }
      warning('sentry_refused', { status: res.status, eventId: event.event_id });
    } catch (err) {
      warning('sentry_unreachable', { error: serialiseError(err), eventId: event.event_id });
    }
  }

  /** Spend 1 of `limiter`'s events for `key`, logging the first that it refuses. */
  private allow(limiter: RateLimiter, key: string): boolean {
    const result = limiter.consume(key);
    if (!result.allowed && result.firstRejection) {
      warning('rate_limited', { limiter: limiter.name, retryAfterMs: result.retryAfterMs });
    }
    return result.allowed;
  }
}

/**
 * A relay to the project that a DSN names, which is the address that Sentry
 * gives for it: `https://<public key>@<host>/<project ID>`. Null if there is no
 * DSN, or it isn't one.
 */
export function createSentryRelay(dsn = process.env.SENTRY_DSN): SentryRelay | null {
  if (!dsn) return null;
  const url = URL.parse(dsn);
  // A Sentry that doesn't have its host to itself has a path before the ID.
  const [, path, project] = /^(.*)\/(\d+)$/.exec(url?.pathname ?? '') ?? [];
  if (!url || !/^https?:$/.test(url.protocol) || !url.username || !project) {
    warning('sentry_dsn_invalid');
    return null;
  }
  return new SentryRelay(dsn, `${url.origin}${path}/api/${project}/envelope/`);
}
