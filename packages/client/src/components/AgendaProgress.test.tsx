import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MS_PER_MINUTE } from '@tcq/shared';
import { AgendaProgress } from './AgendaProgress.js';

describe('AgendaProgress', () => {
  beforeEach(() => {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
  });

  /** The start time `ms` before the pinned "now". */
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  /** The bar's fill: the only element whose width is set inline. */
  const fill = (container: HTMLElement) => container.querySelector<HTMLElement>('[style*="width"]');

  it('shows the elapsed time against the estimate', () => {
    render(<AgendaProgress since={ago(12 * MS_PER_MINUTE + 41_000)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(screen.getByText('12:41')).toBeInTheDocument();
    expect(screen.getByText('of 30m')).toBeInTheDocument();
  });

  it('fills the bar in proportion to the time used', () => {
    const { container } = render(<AgendaProgress since={ago(15 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(fill(container)?.style.width).toBe('50%');
    expect(fill(container)?.className).not.toContain('bg-red');
  });

  it('keeps the timer in its default style under the estimate', () => {
    render(<AgendaProgress since={ago(MS_PER_MINUTE)} estimateMs={5 * MS_PER_MINUTE} />);
    const timer = screen.getByText('1:00');
    expect(timer.className).not.toContain('font-bold');
    expect(timer.className).not.toContain('text-red');
  });

  it('fills the bar and turns it and the timer red once over the estimate', () => {
    const { container } = render(<AgendaProgress since={ago(35 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(fill(container)?.style.width).toBe('100%');
    expect(fill(container)?.className).toContain('bg-red');
    const timer = screen.getByText('35:00');
    expect(timer.className).toContain('font-bold');
    expect(timer.className).toContain('text-red-700');
  });

  it('shows only the elapsed time when there is no estimate', () => {
    const { container } = render(<AgendaProgress since={ago(60 * MS_PER_MINUTE)} />);
    const timer = screen.getByText('1:00:00');
    expect(timer.className).not.toContain('font-bold');
    expect(fill(container)).toBeNull();
    expect(screen.queryByText(/^of /)).toBeNull();
    expect(screen.queryByText(/expected to end by/)).toBeNull();
  });

  it('treats an estimate of zero as no estimate', () => {
    const { container } = render(<AgendaProgress since={ago(30 * MS_PER_MINUTE)} estimateMs={0} />);
    expect(fill(container)).toBeNull();
    expect(screen.queryByText(/expected to end by/)).toBeNull();
  });

  it('shows "expected to end by HH:MM" when under the estimate, same day', () => {
    // 10 min elapsed of a 60-min estimate: the deadline, 09:50, is today.
    render(<AgendaProgress since={new Date(2026, 4, 1, 8, 50, 0).toISOString()} estimateMs={60 * MS_PER_MINUTE} />);
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}/)).toBeInTheDocument();
    expect(screen.queryByText(/tomorrow|\bon\b/)).toBeNull();
  });

  it('shows "expected to end by HH:MM tomorrow" when the deadline crosses midnight', () => {
    vi.setSystemTime(new Date(2026, 4, 1, 23, 30, 0));
    // Started just now; the deadline is 00:30 the next day.
    render(<AgendaProgress since={new Date(2026, 4, 1, 23, 30, 0).toISOString()} estimateMs={60 * MS_PER_MINUTE} />);
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}.*tomorrow/)).toBeInTheDocument();
  });

  it('shows "expected to end by HH:MM on <date>" when the deadline is several days out', () => {
    vi.setSystemTime(new Date(2026, 4, 1, 12, 0, 0));
    render(
      <AgendaProgress since={new Date(2026, 4, 1, 12, 0, 0).toISOString()} estimateMs={3 * 24 * 60 * MS_PER_MINUTE} />,
    );
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}.* on .+/)).toBeInTheDocument();
    expect(screen.queryByText(/tomorrow/)).toBeNull();
  });

  it('drops the annotation once over the estimate, leaving the elapsed time to say so', () => {
    const { container } = render(<AgendaProgress since={ago(35 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(container.textContent).toBe('35:00 of 30m');
  });

  describe("in the current item's row of the Agenda tab", () => {
    const row = (elapsedMs: number, estimateMs?: number) =>
      render(<AgendaProgress layout="row" since={ago(elapsedMs)} estimateMs={estimateMs} />).container;

    it('says how much of the estimate is left, in place of when the item should end', () => {
      const container = row(15 * MS_PER_MINUTE, 30 * MS_PER_MINUTE);
      expect(container.textContent).toBe('15:00 of 30m15m remaining');
      expect(screen.getByText('15m remaining').className).not.toContain('text-red');
      expect(fill(container)?.style.width).toBe('50%');
    });

    it('says how far over its estimate the item has run', () => {
      const container = row(52 * MS_PER_MINUTE + 23_000, 30 * MS_PER_MINUTE);
      expect(container.textContent).toBe('52:23 of 30m22m over');
      expect(screen.getByText('22m over').className).toContain('text-red');
      expect(fill(container)?.className).toContain('bg-red');
    });

    it.each([
      ['29:30', 29.5, '1m remaining'],
      ['29:45', 29.75, '0m remaining'],
      // The time is already red, though it would be 0m over.
      ['30:29', 30 + 29 / 60, '0m remaining'],
      ['30:30', 30.5, '1m over'],
    ])('at %s of 30m, rounds to the nearest minute', (time, minutes, text) => {
      const container = row(minutes * MS_PER_MINUTE, 30 * MS_PER_MINUTE);
      expect(container.textContent).toBe(`${time} of 30m${text}`);
    });

    it('shows only the time elapsed when there is no estimate', () => {
      const container = row(12 * MS_PER_MINUTE + 41_000);
      expect(container.textContent).toBe('12:41 elapsed');
      expect(fill(container)).toBeNull();
    });
  });
});
