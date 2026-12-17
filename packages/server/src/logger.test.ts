import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { log, info, warning, error, critical, serialiseError, formatLatency } from './logger.js';
import { getRecentErrors, getErrorCount, resetErrorBuffer } from './errorBuffer.js';

function captureStdout(): {
  restore: () => void;
  lines: () => string[];
} {
  const lines: string[] = [];
  // The logger emits one JSON string per call via `console.log`. console.log
  // appends its own newline outside the captured argument, so `lines` holds
  // the JSON content without trailing whitespace.
  const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    if (typeof line === 'string') lines.push(line);
  });
  return {
    restore: () => spy.mockRestore(),
    lines: () => lines,
  };
}

describe('logger.log', () => {
  let capture: ReturnType<typeof captureStdout>;
  let originalGitSha: string | undefined;

  beforeEach(() => {
    capture = captureStdout();
    originalGitSha = process.env.GIT_SHA;
    delete process.env.GIT_SHA;
  });

  afterEach(() => {
    capture.restore();
    if (originalGitSha === undefined) delete process.env.GIT_SHA;
    else process.env.GIT_SHA = originalGitSha;
  });

  it('writes a single JSON line with the core fields', () => {
    log('INFO', 'hello', { foo: 1 });
    const lines = capture.lines();
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]);
    expect(entry.severity).toBe('INFO');
    expect(entry.message).toBe('hello');
    expect(entry.service).toBe('tcq');
    expect(entry.foo).toBe(1);
    // RFC3339 timestamp — Date parses it back without error
    expect(Number.isFinite(new Date(entry.time).getTime())).toBe(true);
    expect(entry.gitSha).toBeUndefined();
  });

  it('includes gitSha when GIT_SHA env var is set', () => {
    process.env.GIT_SHA = 'abc123';
    info('deployed', {});
    const entry = JSON.parse(capture.lines()[0]);
    expect(entry.gitSha).toBe('abc123');
  });

  it('uses the convenience wrappers with the right severity', () => {
    warning('watch_out', { reason: 'x' });
    const entry = JSON.parse(capture.lines()[0]);
    expect(entry.severity).toBe('WARNING');
    expect(entry.reason).toBe('x');
  });

  describe('errorBuffer mirroring', () => {
    beforeEach(() => {
      resetErrorBuffer();
    });

    it('records ERROR entries to the buffer', () => {
      const before = getErrorCount();
      error('boom', { foo: 1 });
      expect(getErrorCount()).toBe(before + 1);
      const [entry] = getRecentErrors();
      expect(entry.severity).toBe('ERROR');
      expect(entry.message).toBe('boom');
    });

    it('records CRITICAL entries to the buffer', () => {
      critical('on_fire');
      const [entry] = getRecentErrors();
      expect(entry.severity).toBe('CRITICAL');
      expect(entry.message).toBe('on_fire');
    });

    it('does not record INFO/WARNING entries', () => {
      info('routine');
      warning('soft');
      expect(getErrorCount()).toBe(0);
      expect(getRecentErrors()).toHaveLength(0);
    });
  });
});

describe('serialiseError', () => {
  it('preserves name, message, and stack for Error instances', () => {
    const err = new Error('boom');
    const out = serialiseError(err);
    expect(out.name).toBe('Error');
    expect(out.message).toBe('boom');
    expect(typeof out.stack).toBe('string');
  });

  it('keeps what a failed request failed on, which its own message leaves out', async () => {
    // A port that nothing listens on.
    const failed = await fetch('http://127.0.0.1:59999/').catch((err: unknown) => err);
    const out = serialiseError(failed);
    expect(out.message).toBe('fetch failed');
    expect(out.cause).toMatchObject({ code: 'ECONNREFUSED', message: expect.stringContaining('127.0.0.1:59999') });
  });

  it('keeps the code of an error that has one, whether a string or a number', () => {
    expect(serialiseError(Object.assign(new Error('gone'), { code: 'ENOENT' })).code).toBe('ENOENT');
    // As Firestore's errors have.
    expect(serialiseError(Object.assign(new Error('14 UNAVAILABLE'), { code: 14 })).code).toBe(14);
    expect(serialiseError(new Error('plain'))).not.toHaveProperty('code');
  });

  it('keeps the errors that an AggregateError gathers, such as 1 for each address tried', () => {
    const out = serialiseError(new AggregateError([new Error('over IPv6'), new Error('over IPv4')], 'all failed'));
    expect(out.errors?.map((e) => e.message)).toEqual(['over IPv6', 'over IPv4']);
  });

  it('stops at some depth, as an error can be its own cause', () => {
    const err = new Error('loop');
    err.cause = err;
    expect(() => JSON.stringify(serialiseError(err))).not.toThrow();
  });

  it('handles string throws', () => {
    const out = serialiseError('not an error');
    expect(out.name).toBe('NonErrorString');
    expect(out.message).toBe('not an error');
  });

  it('handles null and undefined', () => {
    expect(serialiseError(null).message).toBe('null');
    expect(serialiseError(undefined).message).toBe('undefined');
  });

  it('handles plain object throws', () => {
    const out = serialiseError({ a: 1 });
    expect(out.name).toBe('NonError');
    expect(out.message).toBe('{"a":1}');
  });
});

describe('formatLatency', () => {
  it('formats whole seconds', () => {
    expect(formatLatency(2_000_000_000n)).toBe('2.000000000s');
  });

  it('pads sub-second fractions', () => {
    // 50 ns → 0.000000050s (left-padded)
    expect(formatLatency(50n)).toBe('0.000000050s');
  });

  it('handles mixed seconds and nanoseconds', () => {
    expect(formatLatency(1_500_000_000n)).toBe('1.500000000s');
  });

  it('clamps negative values to zero', () => {
    expect(formatLatency(-5n)).toBe('0.000000000s');
  });
});
