import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Response } from 'express';
import { githubUser } from './auth/githubUser.js';
import { toSessionUser } from './session.js';
import { RateLimiter, formatRetryAfter, allowRequest, allowUserRequest, withinUserLimit } from './rateLimit.js';

/** A limiter on a hand-driven clock. */
function makeLimiter(limit: number, windowMs: number) {
  let t = 0;
  const limiter = new RateLimiter({ name: 'test', limit, windowMs, now: () => t });
  return {
    limiter,
    at(time: number) {
      t = time;
      return limiter;
    },
  };
}

describe('RateLimiter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows up to the limit within the window, then rejects', () => {
    const { at } = makeLimiter(3, 1000);
    expect(at(0).consume('a')).toEqual({ allowed: true });
    expect(at(10).consume('a')).toEqual({ allowed: true });
    expect(at(20).consume('a')).toEqual({ allowed: true });
    expect(at(30).consume('a').allowed).toBe(false);
  });

  it('frees a slot once the oldest hit leaves the window, and reports when', () => {
    const { at } = makeLimiter(2, 1000);
    at(0).consume('a');
    at(400).consume('a');
    const rejected = at(500).consume('a');
    expect(rejected).toEqual({ allowed: false, retryAfterMs: 500, firstRejection: true });
    // The hit at t=0 expires at t=1000.
    expect(at(999).consume('a').allowed).toBe(false);
    expect(at(1000).consume('a')).toEqual({ allowed: true });
    // Now the hits are at 400 and 1000, so the next slot opens at 1400.
    expect(at(1001).consume('a')).toMatchObject({ allowed: false, retryAfterMs: 399 });
  });

  it('does not record rejected attempts, so flooding cannot extend a lockout', () => {
    const { at } = makeLimiter(2, 1000);
    at(0).consume('a');
    at(100).consume('a');
    for (let t = 200; t < 1000; t += 50) at(t).consume('a');
    expect(at(1000).consume('a')).toEqual({ allowed: true });
  });

  it('flags only the first rejection of each run', () => {
    const { at } = makeLimiter(1, 1000);
    at(0).consume('a');
    expect(at(1).consume('a')).toMatchObject({ allowed: false, firstRejection: true });
    expect(at(2).consume('a')).toMatchObject({ allowed: false, firstRejection: false });
    expect(at(1000).consume('a')).toEqual({ allowed: true });
    expect(at(1001).consume('a')).toMatchObject({ allowed: false, firstRejection: true });
  });

  it('counts a request as several if asked, all or none of them', () => {
    const { at } = makeLimiter(5, 1000);
    expect(at(0).consume('a', 2).allowed).toBe(true);
    expect(at(100).consume('a', 2).allowed).toBe(true);
    // Only 1 of these 3 would fit, until the 2 at t=0 expire.
    expect(at(200).consume('a', 3)).toEqual({ allowed: false, retryAfterMs: 800, firstRejection: true });
    expect(at(200).consume('a', 1).allowed).toBe(true);
    // Nor do all 5 fit until the last of those before them expires.
    expect(at(300).consume('a', 5)).toMatchObject({ allowed: false, retryAfterMs: 900 });
    expect(at(1200).consume('a', 5).allowed).toBe(true);
  });

  it('can check a request without recording it', () => {
    const { at } = makeLimiter(2, 1000);
    at(0).consume('a');
    expect(at(100).check('a')).toEqual({ allowed: true });
    expect(at(100).check('a', 2)).toEqual({ allowed: false, retryAfterMs: 900, firstRejection: true });
    // Neither check took the slot that is left.
    expect(at(200).consume('a')).toEqual({ allowed: true });
    expect(at(300).check('a')).toEqual({ allowed: false, retryAfterMs: 700, firstRejection: true });
  });

  it('counts a check in the run of rejections that consume reports', () => {
    const { at } = makeLimiter(1, 1000);
    at(0).consume('a');
    expect(at(1).check('a')).toMatchObject({ allowed: false, firstRejection: true });
    expect(at(2).consume('a')).toMatchObject({ allowed: false, firstRejection: false });
    // A check that is allowed ends the run.
    expect(at(1000).check('a')).toEqual({ allowed: true });
    at(1000).consume('a');
    expect(at(1001).check('a')).toMatchObject({ allowed: false, firstRejection: true });
  });

  it('keeps an independent budget per key', () => {
    const { at } = makeLimiter(1, 1000);
    expect(at(0).consume('a').allowed).toBe(true);
    expect(at(0).consume('b').allowed).toBe(true);
    expect(at(0).consume('a').allowed).toBe(false);
  });

  it('forgets keys whose hits have all expired', () => {
    const { at } = makeLimiter(5, 1000);
    at(0).consume('a');
    at(0).consume('b');
    expect(at(0).size).toBe(2);
    // The next consume after a full window sweeps out idle keys.
    at(1500).consume('c');
    expect(at(1500).size).toBe(1);
  });

  it('reads the clock late, so fake timers control the default', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    const limiter = new RateLimiter({ name: 'test', limit: 1, windowMs: 1000 });
    expect(limiter.consume('a').allowed).toBe(true);
    expect(limiter.consume('a').allowed).toBe(false);
    vi.setSystemTime(1000);
    expect(limiter.consume('a').allowed).toBe(true);
  });
});

describe('formatRetryAfter', () => {
  it.each([
    [1, '1s'],
    [1_000, '1s'],
    [1_001, '2s'],
    [59_000, '59s'],
    [59_001, '1m'],
    [60_000, '1m'],
    [60_001, '2m'],
    [59 * 60_000, '59m'],
    [59 * 60_000 + 1, '1h'],
    [61 * 60_000, '2h'],
    [23 * 3_600_000, '23h'],
  ])('%i ms → %s', (ms, text) => {
    expect(formatRetryAfter(ms)).toBe(text);
  });
});

/** A stand-in for an Express response that records what was sent. */
function fakeResponse() {
  const sent: { status?: number; headers: Record<string, string>; json?: unknown; text?: string } = { headers: {} };
  const res = {
    set(name: string, value: string) {
      sent.headers[name] = value;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.json = body;
      return res;
    },
    type(t: string) {
      sent.headers['Content-Type'] = t;
      return res;
    },
    send(body: string) {
      sent.text = body;
      return res;
    },
  };
  return { res: res as unknown as Response, sent };
}

describe('allowRequest', () => {
  it('passes requests within the limit without touching the response', () => {
    const { limiter } = makeLimiter(1, 60_000);
    const { res, sent } = fakeResponse();
    expect(allowRequest(res, limiter, 'k', (t) => `wait ${t}`)).toBe(true);
    expect(sent).toEqual({ headers: {} });
  });

  it('sends a JSON 429 with Retry-After once the limit is reached', () => {
    const { limiter, at } = makeLimiter(1, 60_000);
    at(0);
    allowRequest(fakeResponse().res, limiter, 'k', (t) => `wait ${t}`);
    at(30_000);
    const { res, sent } = fakeResponse();
    expect(allowRequest(res, limiter, 'k', (t) => `Try again in ${t}.`)).toBe(false);
    expect(sent.status).toBe(429);
    expect(sent.headers['Retry-After']).toBe('30');
    expect(sent.json).toEqual({ error: 'Try again in 30s.' });
  });

  it('can reply in plain text, for routes reached by top-level navigation', () => {
    const { limiter } = makeLimiter(0, 60_000);
    const { res, sent } = fakeResponse();
    expect(allowRequest(res, limiter, 'k', (t) => `Try again in ${t}.`, { plainText: true })).toBe(false);
    expect(sent.status).toBe(429);
    expect(sent.text).toBe('Try again in 1m.');
    expect(sent.json).toBeUndefined();
  });
});

describe('allowUserRequest', () => {
  it('limits non-admins by user key', () => {
    const { limiter } = makeLimiter(1, 60_000);
    const alice = toSessionUser(githubUser({ id: 1, login: 'alice' }));
    const bob = toSessionUser(githubUser({ id: 2, login: 'bob' }));
    expect(allowUserRequest(fakeResponse().res, limiter, alice, () => 'no')).toBe(true);
    expect(allowUserRequest(fakeResponse().res, limiter, alice, () => 'no')).toBe(false);
    expect(allowUserRequest(fakeResponse().res, limiter, bob, () => 'no')).toBe(true);
  });

  it('exempts admins entirely', () => {
    const { limiter } = makeLimiter(0, 60_000);
    const admin = { ...toSessionUser(githubUser({ id: 3, login: 'root' })), isAdmin: true };
    expect(allowUserRequest(fakeResponse().res, limiter, admin, () => 'no')).toBe(true);
    expect(limiter.size).toBe(0);
  });
});

describe('withinUserLimit', () => {
  it('counts non-admins by user key, and exempts admins', () => {
    const { limiter } = makeLimiter(1, 60_000);
    const alice = toSessionUser(githubUser({ id: 1, login: 'alice' }));
    const admin = { ...toSessionUser(githubUser({ id: 3, login: 'root' })), isAdmin: true };
    expect(withinUserLimit(limiter, alice)).toBe(true);
    expect(withinUserLimit(limiter, alice)).toBe(false);
    expect(withinUserLimit(limiter, admin)).toBe(true);
    expect(limiter.size).toBe(1);
  });
});
