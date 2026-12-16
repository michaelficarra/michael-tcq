import { NOT_UNDERSTOOD_MESSAGE } from './refusals.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { errorHandler } from './errorHandler.js';
import { getErrorCount, resetErrorBuffer } from './errorBuffer.js';

function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    if (typeof line === 'string') lines.push(line);
  });
  return {
    restore: () => spy.mockRestore(),
    entries: () => lines.map((l) => JSON.parse(l)),
  };
}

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

describe('errorHandler middleware', () => {
  let capture: ReturnType<typeof captureStdout>;
  let baseUrl: string;
  let close: () => void;

  beforeEach(async () => {
    capture = captureStdout();
    const app = express();
    app.get('/throw', () => {
      throw new Error('synchronous failure');
    });
    app.get('/async-throw', async () => {
      throw new Error('async failure');
    });
    app.post('/json', express.json({ limit: '1kb' }), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    resetErrorBuffer();
    ({ baseUrl, close } = await listen(app));
  });

  afterEach(() => {
    close();
    capture.restore();
  });

  it('responds with 500 JSON and logs an ERROR entry with a stack trace', async () => {
    const res = await fetch(`${baseUrl}/throw`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Couldn’t do that, as something went wrong on the server. Try again.' });

    const entry = capture.entries().find((e) => e.message === 'http_request_error');
    expect(entry).toBeDefined();
    expect(entry.severity).toBe('ERROR');
    expect(entry.httpRequest.status).toBe(500);
    expect(entry.httpRequest.requestMethod).toBe('GET');
    expect(entry.httpRequest.requestUrl).toBe('/throw');
    expect(entry.error.name).toBe('Error');
    expect(entry.error.message).toBe('synchronous failure');
    expect(typeof entry.error.stack).toBe('string');
  });

  it('catches async route errors too (Express 5 behaviour)', async () => {
    const res = await fetch(`${baseUrl}/async-throw`);
    expect(res.status).toBe(500);

    const entry = capture.entries().find((e) => e.message === 'http_request_error');
    expect(entry.error.message).toBe('async failure');
  });

  it.each([
    [
      'an oversized body',
      JSON.stringify('x'.repeat(2048)),
      413,
      'Couldn’t do that, as it was too much to send at once.',
    ],
    ['a malformed body', '{"unterminated', 400, NOT_UNDERSTOOD_MESSAGE],
  ])('passes the client error for %s through, logged as a warning', async (_what, body, status, error) => {
    const res = await fetch(`${baseUrl}/json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });

    const entry = capture.entries().find((e) => e.message === 'http_request_error');
    expect(entry.severity).toBe('WARNING');
    expect(entry.httpRequest.status).toBe(status);
    // A client's mistake isn't a server error, so the admin error buffer stays empty.
    expect(getErrorCount()).toBe(0);
  });
});
