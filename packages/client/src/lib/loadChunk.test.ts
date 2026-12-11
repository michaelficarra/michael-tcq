import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadChunk } from './loadChunk.js';

describe('loadChunk', () => {
  const missing = () => Promise.reject(new Error('Failed to fetch dynamically imported module'));
  const reload = vi.fn();
  const answerWith = (answer: () => Promise<{ ok: boolean }>) => vi.stubGlobal('fetch', vi.fn(answer));

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    reload.mockClear();
    answerWith(async () => ({ ok: true }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Whether loading a missing part has failed, rather than waiting for the page to reload. */
  async function fails(): Promise<boolean> {
    const settled = vi.fn();
    loadChunk(missing, reload).then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    return settled.mock.calls.length > 0;
  }

  it('gives the loaded part, without reloading', async () => {
    expect(await loadChunk(async () => 'part', reload)).toBe('part');
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads the page when the part is missing, and fails if it still is afterwards', async () => {
    expect(await fails()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(await fails()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads again for a later deploy', async () => {
    await fails();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await fails()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('fails, without reloading, while the server cannot be reached', async () => {
    answerWith(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await fails()).toBe(true);
    answerWith(async () => ({ ok: false }));
    expect(await fails()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });
});
