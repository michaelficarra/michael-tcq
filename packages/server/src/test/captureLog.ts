import { vi } from 'vitest';

/**
 * Keep what the server logs from now on, in place of printing it. Call
 * `restore` afterwards, as tests in the same file share one `console`.
 */
export function captureLog() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    if (typeof line === 'string') lines.push(line);
  });
  return {
    /** Every entry so far, or only those whose `message` is as given. */
    entries: (message?: string) =>
      lines.map((line) => JSON.parse(line)).filter((entry) => message === undefined || entry.message === message),
    restore: () => spy.mockRestore(),
  };
}
