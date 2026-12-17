import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RATE_LIMITS } from './rateLimit.js';
import { createSentryRelay, readErrorEvent, type ErrorEvent } from './sentry.js';
import { mockUserFromLogin } from './mockUser.js';
import { toSessionUser } from './session.js';
import { captureLog } from './test/captureLog.js';

const EVENT_ID = '0123456789abcdef0123456789abcdef';
const USER = toSessionUser(mockUserFromLogin('alice'));

/** An event as the SDK in the page makes it, with some of what it adds that Sentry isn't to have. */
const SDK_EVENT = {
  event_id: EVENT_ID,
  timestamp: 1_800_000_000.5,
  platform: 'javascript',
  level: 'error',
  exception: {
    values: [
      {
        type: 'TypeError',
        value: 'nothing there',
        mechanism: { type: 'render', handled: true },
        stacktrace: {
          frames: [
            {
              filename: 'https://tcq.example/assets/react.js',
              function: 'render',
              lineno: 1,
              colno: 200,
              in_app: true,
            },
            { filename: 'https://tcq.example/assets/page.js', function: 'Queue', lineno: 1, colno: 30, in_app: true },
          ],
        },
      },
    ],
  },
  breadcrumbs: [
    { timestamp: 1_800_000_000, category: 'socket.sent', message: 'queue:add', level: 'info' },
    {
      timestamp: 1_800_000_000.1,
      type: 'http',
      category: 'fetch',
      data: { method: 'GET', url: '/api/me', status_code: 200, __span: 'internal' },
    },
  ],
  contexts: { culture: { timezone: 'Europe/London' } },
  request: {
    url: 'https://tcq.example/meeting/calm-foxes-hide?secret=1#queue',
    headers: { Referer: 'https://mail.example/inbox', 'User-Agent': 'Claimed Browser' },
  },
  user: { email: 'alice@example.com', ip_address: '192.0.2.1' },
  extra: { draft: 'what somebody typed' },
};

/** An envelope of 1 event, as the SDK sends it. */
function envelope(event: object = SDK_EVENT, type = 'event') {
  const header = {
    event_id: EVENT_ID,
    sent_at: '2027-01-15T08:00:01.000Z',
    dsn: 'https://placeholder@tunnel.invalid/1',
  };
  return [header, { type }, event].map((part) => JSON.stringify(part)).join('\n');
}

describe('reading an event from the page', () => {
  it('keeps only what Sentry may have', () => {
    const event = readErrorEvent(envelope());
    expect(event).toEqual({
      event_id: EVENT_ID,
      sent_at: '2027-01-15T08:00:01.000Z',
      timestamp: SDK_EVENT.timestamp,
      exception: SDK_EVENT.exception,
      breadcrumbs: [
        SDK_EVENT.breadcrumbs[0],
        { ...SDK_EVENT.breadcrumbs[1], data: { method: 'GET', url: '/api/me', status_code: 200 } },
      ],
      request: { url: 'https://tcq.example/meeting/:id#queue' },
    });
  });

  it.each([
    ['/meeting/calm-foxes-hide', '/meeting/:id'],
    ['/meeting/Calm-Foxes-Hide#log/0b5c', '/meeting/:id#log'],
    ['/api/meetings/calm-foxes-hide/preview', '/api/meetings/:id/preview'],
    ['/api/admin/meetings/calm-foxes-hide/restore', '/api/admin/meetings/:id/restore'],
    ['/api/admin/premium-users/github%3A12345', '/api/admin/premium-users/:id'],
    ['/api/users/autocomplete?q=alice&limit=5', '/api/users/autocomplete'],
    ['https://tcq.example/auth/github/callback?code=abc&state=def', 'https://tcq.example/auth/github/callback'],
    ['/api/me', '/api/me'],
  ])('leaves what names a meeting or a person out of the address %s', (address, scrubbed) => {
    const event = readErrorEvent(
      envelope({
        ...SDK_EVENT,
        exception: { values: [{ type: 'Error', value: `Fetching ${address} failed. Why? (See ${address})` }] },
        breadcrumbs: [{ category: 'navigation', data: { from: address, to: address } }],
        request: { url: address },
      }),
    );
    expect(event?.request?.url).toBe(scrubbed);
    expect(event?.breadcrumbs?.[0].data).toEqual({ from: scrubbed, to: scrubbed });
    expect(event?.exception.values[0].value).toBe(`Fetching ${scrubbed} failed. Why? (See ${scrubbed})`);
  });

  it('leaves the positions in a stack as they are, as Sentry needs them to find the source', () => {
    // The components that the error was in, which the SDK gives as an error that led to it.
    const component = {
      type: 'React ErrorBoundary TypeError',
      value: 'nothing there',
      mechanism: { type: 'chained', handled: true, source: 'cause', exception_id: 1, parent_id: 0 },
      stacktrace: {
        frames: [
          { filename: '<anonymous>', function: 'div', in_app: true },
          {
            filename: 'https://tcq.example/assets/page-D4_x.js',
            function: 'Queue',
            lineno: 1,
            colno: 2345,
            in_app: true,
          },
        ],
      },
    };
    const values = [component, ...SDK_EVENT.exception.values];
    const event = readErrorEvent(envelope({ ...SDK_EVENT, exception: { values } }));
    expect(event?.exception.values).toEqual(values);
  });

  it('keeps the error if what came before it, or the page it was on, isn’t as expected', () => {
    const event = readErrorEvent(envelope({ ...SDK_EVENT, breadcrumbs: [{ message: 1 }], request: 'a page' }));
    expect(event).toEqual({
      event_id: EVENT_ID,
      sent_at: '2027-01-15T08:00:01.000Z',
      timestamp: SDK_EVENT.timestamp,
      exception: SDK_EVENT.exception,
    });
  });

  it.each([
    ['nothing', ''],
    ['what isn’t JSON', 'not\nan\nenvelope'],
    ['another kind of item', envelope(SDK_EVENT, 'session')],
    ['more than 1 item', `${envelope()}\n{"type":"event"}\n${JSON.stringify(SDK_EVENT)}`],
    ['an event without an error', envelope({ ...SDK_EVENT, exception: undefined })],
    ['an event with no errors', envelope({ ...SDK_EVENT, exception: { values: [] } })],
    ['an event with an ID of another form', envelope({ ...SDK_EVENT, event_id: 'event-1' })],
    ['a body of another type', {}],
  ])('refuses %s', (_, body) => {
    expect(readErrorEvent(body)).toBeNull();
  });
});

describe('passing events on to Sentry', () => {
  /** What the stand-in for Sentry was sent. */
  let received: { url: string | undefined; contentType: string | undefined; parts: Record<string, unknown>[] }[];
  /** How it answers. */
  let answer: { status: number; headers?: Record<string, string> };
  let standIn: Server;
  let dsn: string;
  let log: ReturnType<typeof captureLog>;

  beforeEach(async () => {
    vi.stubEnv('SESSION_SECRET', 'a-secret');
    received = [];
    answer = { status: 200 };
    standIn = createServer(async (req: IncomingMessage, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      received.push({
        url: req.url,
        contentType: req.headers['content-type'],
        parts: body
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      });
      res.writeHead(answer.status, answer.headers).end('{}');
    });
    await new Promise<void>((resolve) => standIn.listen(0, '127.0.0.1', resolve));
    dsn = `http://publickey@127.0.0.1:${(standIn.address() as AddressInfo).port}/12345`;
    log = captureLog();
  });

  afterEach(async () => {
    log.restore();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    standIn.closeAllConnections();
    await new Promise((resolve) => standIn.close(resolve));
  });

  /** An event of an error that no other number gives. */
  function eventNumber(n: number): ErrorEvent {
    const frame = { filename: 'https://tcq.example/assets/page.js', function: `fn${n}`, lineno: 1, colno: n };
    return readErrorEvent(
      envelope({
        ...SDK_EVENT,
        exception: { values: [{ type: 'Error', value: 'broken', stacktrace: { frames: [frame] } }] },
      }),
    )!;
  }

  const relayTo = (address: string) => createSentryRelay(address)!;

  it('sends the event as Sentry expects it, with what only the server knows', async () => {
    vi.stubEnv('GIT_SHA', 'abc123');
    vi.stubEnv('NODE_ENV', 'production');
    await relayTo(dsn).send(readErrorEvent(envelope())!, USER, 'Example Browser');

    expect(received).toHaveLength(1);
    const { url, contentType, parts } = received[0];
    expect(url).toBe('/api/12345/envelope/');
    expect(contentType).toBe('application/x-sentry-envelope');
    expect(parts).toHaveLength(3);
    const [header, item, event] = parts;
    // When the browser sent it, by its own clock, lets Sentry correct that clock.
    expect(header).toEqual({ event_id: EVENT_ID, sent_at: '2027-01-15T08:00:01.000Z', dsn });
    expect(item).toEqual({ type: 'event' });
    expect(event).toMatchObject({
      event_id: EVENT_ID,
      platform: 'javascript',
      release: 'tcq@abc123',
      environment: 'production',
      request: { headers: { 'User-Agent': 'Example Browser' } },
      // Or Sentry takes the server's own address, and where that is, to be the user's.
      sdk: { settings: { infer_ip: 'never' } },
      user: { geo: {} },
    });
    expect(event).not.toHaveProperty('sent_at');
  });

  it('says nothing of whose it is for somebody who isn’t signed in, nor where they are', async () => {
    await relayTo(dsn).send(eventNumber(1), undefined, 'Example Browser');
    expect(received[0].parts[2].user).toEqual({ geo: {} });
  });

  it('tells users apart without saying who they are', async () => {
    const relay = relayTo(dsn);
    const bob = toSessionUser(mockUserFromLogin('bob'));
    await relay.send(eventNumber(1), USER);
    await relay.send(eventNumber(2), USER);
    await relay.send(eventNumber(3), bob);
    const users = received.map(({ parts }) => parts[2].user);
    expect(users[0]).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/), geo: {} });
    expect(users[1]).toEqual(users[0]);
    expect(users[2]).not.toEqual(users[0]);

    // The same accounts give other IDs on a server with another secret, so
    // nobody can work out whose an ID is by trying every account.
    vi.stubEnv('SESSION_SECRET', 'another-secret');
    await relay.send(eventNumber(4), USER);
    expect(received[3].parts[2].user).not.toEqual(users[0]);
  });

  it('sends the same error only so many times a day, so that 1 bug can’t use up the day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const relay = relayTo(dsn);
    const { limit, windowMs } = RATE_LIMITS.sentrySameError;
    for (let i = 0; i < limit + 5; i++) await relay.send(eventNumber(1), USER);
    expect(received).toHaveLength(limit);
    await relay.send(eventNumber(2), USER);
    expect(received).toHaveLength(limit + 1);
    expect(log.entries('rate_limited')).toEqual([expect.objectContaining({ limiter: 'sentry_same_error' })]);

    vi.setSystemTime(Date.now() + windowMs + 1);
    await relay.send(eventNumber(1), USER);
    expect(received).toHaveLength(limit + 2);
  });

  it('sends only so many in all each day, which the free plan has room for', async () => {
    const relay = relayTo(dsn);
    const { limit } = RATE_LIMITS.sentryEvents;
    for (let i = 0; i < limit + 5; i++) await relay.send(eventNumber(i), USER);
    expect(received).toHaveLength(limit);
    expect(log.entries('rate_limited')).toEqual([expect.objectContaining({ limiter: 'sentry_events' })]);
    expect(31 * limit).toBeLessThanOrEqual(5_000);
  });

  it.each([
    ['for as long as Sentry says', { 'Retry-After': '120' }, 120],
    ['for a minute if Sentry doesn’t say how long', undefined, 60],
  ])('stops sending once Sentry says it has too many, %s', async (_, headers, seconds) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const relay = relayTo(dsn);
    answer = { status: 429, headers };
    await relay.send(eventNumber(1), USER);
    answer = { status: 200 };
    vi.setSystemTime(Date.now() + seconds * 1000 - 1);
    await relay.send(eventNumber(2), USER);
    expect(received).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await relay.send(eventNumber(3), USER);
    expect(received).toHaveLength(2);
  });

  it('logs that Sentry refused an event, or couldn’t be reached, as no more than a warning', async () => {
    answer = { status: 400 };
    await relayTo(dsn).send(eventNumber(1), USER);
    expect(log.entries('sentry_refused')).toEqual([expect.objectContaining({ severity: 'WARNING', status: 400 })]);

    // Nothing listens on port 1.
    await relayTo('http://publickey@127.0.0.1:1/12345').send(eventNumber(1), USER);
    expect(log.entries('sentry_unreachable')).toEqual([expect.objectContaining({ severity: 'WARNING' })]);
  });

  it.each(['', undefined])('does nothing without a DSN (%j)', (unset) => {
    vi.stubEnv('SENTRY_DSN', unset);
    expect(createSentryRelay()).toBeNull();
    expect(log.entries()).toEqual([]);
  });

  it.each(['not an address', 'https://sentry.example/12345', 'https://publickey@sentry.example/', 'ftp://key@host/1'])(
    'warns of a DSN that it can’t use, without logging it (%s)',
    (wrong) => {
      expect(createSentryRelay(wrong)).toBeNull();
      expect(log.entries('sentry_dsn_invalid')).toHaveLength(1);
      expect(JSON.stringify(log.entries())).not.toContain(wrong);
    },
  );
});
