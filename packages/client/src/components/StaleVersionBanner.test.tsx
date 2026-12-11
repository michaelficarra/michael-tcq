import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { StaleVersionBanner } from './StaleVersionBanner.js';

// That the page reloads at the end of the countdown is covered by
// e2e/version-update.spec.ts, as jsdom can't reload.
describe('StaleVersionBanner', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('counts down the seconds until the page reloads', () => {
    render(<StaleVersionBanner />);
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Reloading in 10 seconds');
    act(() => void vi.advanceTimersByTime(1000));
    expect(banner).toHaveTextContent('Reloading in 9 seconds');
    act(() => void vi.advanceTimersByTime(8000));
    expect(banner).toHaveTextContent('Reloading in 1 second…');
  });
});
