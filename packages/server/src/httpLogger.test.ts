import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { getHttpCounters, resetHttpCounters } from './httpCounters.js';
import { httpLogger } from './httpLogger.js';
import { captureLog } from './test/captureLog.js';

/** The field from which the VM's logging agent fills in an entry's `httpRequest`. */
const HTTP = 'logging.googleapis.com/http_request';

async function listen(app: express.Express): Promise<{ baseUrl: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://localhost:${addr.port}`,
        close: () => server.close(),
      });
    });
  });
}

describe('httpLogger middleware', () => {
  let capture: ReturnType<typeof captureLog>;
  let baseUrl: string;
  let close: () => void;

  beforeEach(async () => {
    capture = captureLog();
    const app = express();
    app.use((req, _res, next) => {
      // Inject a faux session for the authenticated test route — real
      // sessions are populated by express-session upstream, but we bypass
      // that here to keep the test hermetic. Cast through unknown so the
      // fake session shape isn't force-fit to express-session's augmented
      // SessionData type.
      if (req.path === '/me') {
        (
          req as unknown as {
            session: { user: { provider: string; accountId: string; handle: string; isAdmin: boolean } };
          }
        ).session = {
          user: { provider: 'github', accountId: 'octocat', handle: 'octocat', isAdmin: false },
        };
      }
      next();
    });
    app.use(httpLogger);
    app.get('/api/health', (_req, res) => {
      res.json({ status: 'ok' });
    });
    app.get('/ok', (_req, res) => {
      res.status(200).send('ok');
    });
    app.get('/me', (_req, res) => {
      res.status(200).send('me');
    });
    app.get('/notfound', (_req, res) => {
      res.status(404).send('nope');
    });
    app.get('/boom', (_req, res) => {
      res.status(500).send('boom');
    });
    app.get('/never', () => {});
    app.get('/half', (_req, res) => {
      res.write('half');
    });
    app.get('/api/my-meetings', (req, res) => {
      res.status(req.query.signedOut === undefined ? 200 : 401).json([]);
    });
    ({ baseUrl, close } = await listen(app));
  });

  afterEach(() => {
    close();
    capture.restore();
  });

  it('emits a structured INFO entry with a GCP-shaped httpRequest for 200 responses', async () => {
    await fetch(`${baseUrl}/ok`);
    // Allow res.on('finish') to run before asserting — the listener runs
    // on the next microtask after the body is flushed.
    await new Promise((r) => setImmediate(r));

    const entries = capture.entries('http_request');
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.severity).toBe('INFO');
    expect(entry[HTTP].requestMethod).toBe('GET');
    expect(entry[HTTP].requestUrl).toBe('/ok');
    expect(entry[HTTP].status).toBe(200);
    expect(entry[HTTP].protocol).toMatch(/^HTTP\//);
    expect(entry[HTTP].latency).toMatch(/^\d+\.\d{9}s$/);
    expect(entry.user).toBeUndefined();
  });

  it('groups authenticated user fields under a nested user sub-struct', async () => {
    await fetch(`${baseUrl}/me`);
    await new Promise((r) => setImmediate(r));

    const entry = capture.entries('http_request')[0];
    expect(entry?.user).toEqual({ provider: 'github', accountId: 'octocat', handle: 'octocat', isAdmin: false });
    // Top-level should NOT have the individual fields — attribution stays grouped.
    expect(entry?.provider).toBeUndefined();
    expect(entry?.accountId).toBeUndefined();
    expect(entry?.handle).toBeUndefined();
    expect(entry?.isAdmin).toBeUndefined();
  });

  it('escalates severity to WARNING for 4xx and ERROR for 5xx', async () => {
    await fetch(`${baseUrl}/notfound`);
    await fetch(`${baseUrl}/boom`);
    await new Promise((r) => setImmediate(r));

    const entries = capture.entries('http_request');
    const not = entries.find((e) => e[HTTP].status === 404);
    const boom = entries.find((e) => e[HTTP].status === 500);
    expect(not?.severity).toBe('WARNING');
    expect(boom?.severity).toBe('ERROR');
  });

  it('skips /api/health to avoid log spam from uptime probes', async () => {
    await fetch(`${baseUrl}/api/health`);
    await new Promise((r) => setImmediate(r));

    const entries = capture.entries('http_request');
    expect(entries).toHaveLength(0);
  });

  it('leaves out the code and state with which somebody signs in, wherever an address has them', async () => {
    await fetch(`${baseUrl}/ok?code=secret-code&iss=issuer&state=secret-state`, {
      headers: { Referer: 'https://tcq.example.com/auth/github/callback?state=secret-state&code=secret-code' },
    });
    await new Promise((r) => setImmediate(r));

    const [entry] = capture.entries('http_request');
    expect(JSON.stringify(entry)).not.toContain('secret');
    expect(entry[HTTP].requestUrl).toBe('/ok?code=REDACTED&iss=issuer&state=REDACTED');
    expect(entry[HTTP].referer).toBe('https://tcq.example.com/auth/github/callback?state=REDACTED&code=REDACTED');
  });

  it.each([
    ['before any answer', '/never', 499],
    ['part of the way through the answer', '/half', 200],
  ])('logs a request that the browser gives up on %s, without counting it as answered', async (_when, path, status) => {
    resetHttpCounters();
    const leaving = new AbortController();
    const request = fetch(`${baseUrl}${path}`, { signal: leaving.signal }).then((res) => res.text());
    setTimeout(() => leaving.abort(), 100);
    await expect(request).rejects.toThrow();

    const entry = await vi.waitFor(() => {
      const [first] = capture.entries('http_request');
      expect(first).toBeDefined();
      return first;
    });
    // Leaving a page is no fault of anybody's.
    expect(entry).toMatchObject({ severity: 'INFO', aborted: true, [HTTP]: { requestUrl: path, status } });
    expect(getHttpCounters().total).toBe(0);
  });

  it('keeps what open pages ask for over and over out of the way, unless it is refused', async () => {
    await fetch(`${baseUrl}/api/my-meetings`);
    await fetch(`${baseUrl}/api/my-meetings?signedOut`);
    await new Promise((r) => setImmediate(r));
    expect(capture.entries('http_request').map((e) => e.severity)).toEqual(['DEBUG', 'WARNING']);
  });
});
