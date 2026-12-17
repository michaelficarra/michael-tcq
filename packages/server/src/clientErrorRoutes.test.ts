import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import session from 'express-session';
import { MAX_CLIENT_ERROR_EVENT_BYTES, type User } from '@tcq/shared';
import { githubUser } from './auth/githubUser.js';
import { clientErrorRoutes } from './clientErrorRoutes.js';
import { getErrorCount } from './errorBuffer.js';
import { errorHandler } from './errorHandler.js';
import { RATE_LIMITS } from './rateLimit.js';
import { toSessionUser } from './session.js';
import { captureLog } from './test/captureLog.js';

const TEST_USER: User = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: '' });
const EVENT_ID = '0123456789abcdef0123456789abcdef';

/** Closes whatever a test started, the latest first. */
let closers: (() => void)[];
/** What the stand-in for Sentry was sent. */
let received: string[];

beforeEach(() => {
  closers = [];
  received = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of closers.reverse()) close();
});

/** Start `app` on a port of its own, and resolve with its address. */
async function listen(app: express.Express): Promise<string> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const address = server.address();
      resolve(`http://localhost:${typeof address === 'object' && address ? address.port : 0}`);
    });
    closers.push(() => server.close());
  });
}

/**
 * Start the routes as the server mounts them, with `user` signed in, or nobody,
 * passing errors on to a stand-in for Sentry unless `configured` is false.
 */
async function start({ configured = true, user = TEST_USER as User | null } = {}) {
  const standIn = express();
  standIn.use(express.text({ type: '*/*' }), (req, res) => {
    received.push(req.body);
    res.json({});
  });
  const sentry = await listen(standIn);
  vi.stubEnv('SENTRY_DSN', configured ? `${sentry.replace('//', '//publickey@')}/12345` : '');

  const app = express();
  // So that a test can say which address a request is from, as Caddy does.
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (user) req.session.user = toSessionUser(user);
    next();
  });
  app.use('/api', clientErrorRoutes());
  app.use(errorHandler);
  return listen(app);
}

describe('POST /api/client-errors', () => {
  const REPORT = { kind: 'render', message: 'TypeError: nothing there', stack: 'at Page (index.js:1:1)', path: '/' };

  function report(baseUrl: string, body: object, from = '192.0.2.1') {
    return fetch(`${baseUrl}/api/client-errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Example Browser', 'X-Forwarded-For': from },
      body: JSON.stringify(body),
    });
  }

  it('logs what went wrong in somebody’s browser, without counting it as an error of the server’s', async () => {
    const baseUrl = await start();
    const capture = captureLog();
    const errorsBefore = getErrorCount();
    const res = await report(baseUrl, REPORT);
    capture.restore();
    expect(res.status).toBe(204);
    expect(capture.entries('client_error')).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        clientError: REPORT,
        userAgent: 'Example Browser',
        user: expect.objectContaining({ accountId: '1', handle: 'testuser' }),
      }),
    ]);
    expect(getErrorCount()).toBe(errorsBefore);
  });

  it('logs one from somebody who isn’t signed in, as on the sign-in page', async () => {
    const baseUrl = await start({ user: null });
    const capture = captureLog();
    expect((await report(baseUrl, REPORT)).status).toBe(204);
    capture.restore();
    const [entry] = capture.entries('client_error');
    expect(entry).toMatchObject({ clientError: REPORT, userAgent: 'Example Browser' });
    expect(entry).not.toHaveProperty('user');
  });

  it('logs the ID that the same error has in Sentry', async () => {
    const baseUrl = await start();
    const eventId = '0123456789abcdef0123456789abcdef';
    const capture = captureLog();
    await report(baseUrl, { ...REPORT, eventId });
    capture.restore();
    expect(capture.entries('client_error')).toEqual([expect.objectContaining({ clientError: { ...REPORT, eventId } })]);
  });

  it('refuses anything else', async () => {
    const baseUrl = await start();
    const capture = captureLog();
    expect((await report(baseUrl, { ...REPORT, kind: 'other' })).status).toBe(400);
    capture.restore();
    expect(capture.entries('client_error')).toEqual([]);
  });

  it('limits how many each user can send', async () => {
    const baseUrl = await start();
    const capture = captureLog();
    const { limit } = RATE_LIMITS.clientErrors;
    // Whichever address they send from.
    for (let i = 0; i < limit; i++) expect((await report(baseUrl, REPORT, `192.0.2.${i}`)).status).toBe(204);
    expect((await report(baseUrl, REPORT, '198.51.100.1')).status).toBe(429);
    capture.restore();
    expect(capture.entries('client_error')).toHaveLength(limit);
  });

  it('limits how many can be sent from each address by somebody who isn’t signed in', async () => {
    const baseUrl = await start({ user: null });
    const capture = captureLog();
    const { limit } = RATE_LIMITS.clientErrors;
    for (let i = 0; i < limit; i++) expect((await report(baseUrl, REPORT)).status).toBe(204);
    expect((await report(baseUrl, REPORT)).status).toBe(429);
    expect((await report(baseUrl, REPORT, '198.51.100.1')).status).toBe(204);
    capture.restore();
    expect(capture.entries('rate_limited')).toEqual([expect.objectContaining({ ip: '192.0.2.1' })]);
  });
});

describe('POST /api/client-errors/event', () => {
  const ENVELOPE = [
    { event_id: EVENT_ID },
    { type: 'event' },
    { event_id: EVENT_ID, exception: { values: [{ type: 'TypeError', value: 'nothing there' }] } },
  ]
    .map((part) => JSON.stringify(part))
    .join('\n');

  function post(baseUrl: string, body = ENVELOPE, type = 'application/x-sentry-envelope', from = '192.0.2.1') {
    return fetch(`${baseUrl}/api/client-errors/event`, {
      method: 'POST',
      headers: { 'Content-Type': type, 'User-Agent': 'Example Browser', 'X-Forwarded-For': from },
      body,
    });
  }

  /** The event in each envelope that the stand-in for Sentry was sent. */
  const sentEvents = () => received.map((envelope) => JSON.parse(envelope.split('\n')[2]));

  it('passes an error on to Sentry, with the browser it was in', async () => {
    const baseUrl = await start();
    expect((await post(baseUrl)).status).toBe(204);
    // The browser isn't kept waiting for Sentry's answer.
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(sentEvents()[0]).toMatchObject({
      event_id: EVENT_ID,
      request: { headers: { 'User-Agent': 'Example Browser' } },
      user: { id: expect.stringMatching(/^[0-9a-f]{16}$/) },
    });
  });

  it('passes one on from somebody who isn’t signed in, without saying where they are', async () => {
    const baseUrl = await start({ user: null });
    expect((await post(baseUrl)).status).toBe(204);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(sentEvents()[0].user).toEqual({ geo: {} });
  });

  it('refuses what isn’t an error, and what is too large', async () => {
    const baseUrl = await start();
    const log = captureLog();
    expect((await post(baseUrl, 'nonsense')).status).toBe(400);
    // Pages of other sites can send only a few types without the browser asking first, and not this one.
    expect((await post(baseUrl, ENVELOPE, 'text/plain')).status).toBe(400);
    const padded = (bytes: number) => ENVELOPE + ' '.repeat(bytes - ENVELOPE.length);
    expect((await post(baseUrl, padded(MAX_CLIENT_ERROR_EVENT_BYTES))).status).toBe(204);
    expect((await post(baseUrl, padded(MAX_CLIENT_ERROR_EVENT_BYTES + 1))).status).toBe(413);
    log.restore();
  });

  it.each([
    ['each user', TEST_USER],
    ['each address, for somebody who isn’t signed in', null],
  ])('limits how many can be sent by %s', async (_, user) => {
    const baseUrl = await start({ user });
    const log = captureLog();
    const { limit } = RATE_LIMITS.clientErrors;
    for (let i = 0; i < limit; i++) expect((await post(baseUrl)).status).toBe(204);
    expect((await post(baseUrl)).status).toBe(429);
    log.restore();
  });

  it('drops them quietly where the server has nowhere to send them', async () => {
    const baseUrl = await start({ configured: false });
    // Every page sends them, and an error status would show in its console.
    expect((await post(baseUrl)).status).toBe(204);
    expect((await post(baseUrl, 'nonsense')).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
  });
});
