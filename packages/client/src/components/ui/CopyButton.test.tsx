import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { CopyButton } from './CopyButton.js';

// navigator.clipboard doesn't exist in jsdom; install a spy we can drive per
// test. writeText resolves by default (success path); individual tests make it
// reject to exercise the failure path.
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CopyButton', () => {
  it('copies the text from getText and confirms with role="status"', async () => {
    render(
      <CopyButton look="neutral" getText={() => 'New Topic: hello (alice)'}>
        Copy queue
      </CopyButton>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy queue' }));
    });

    expect(writeText).toHaveBeenCalledWith('New Topic: hello (alice)');
    const confirmation = screen.getByRole('status');
    expect(confirmation).toHaveTextContent('Copied');
    // Rendered as a top-layer popover, not a plain span.
    expect(confirmation).toHaveAttribute('popover', 'manual');
  });

  it('evaluates getText at click time (live state), not at render time', async () => {
    let queue = 'first';
    render(
      <CopyButton look="neutral" getText={() => queue}>
        Copy queue
      </CopyButton>,
    );

    queue = 'second';
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy queue' }));
    });

    expect(writeText).toHaveBeenCalledWith('second');
  });

  it('shows a "Couldn’t copy" alert when the clipboard write is denied', async () => {
    writeText.mockReturnValueOnce(Promise.reject(new Error('denied')));
    render(
      <CopyButton look="neutral" getText={() => 'anything'}>
        Copy results
      </CopyButton>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy results' }));
    });

    const failure = screen.getByRole('alert');
    expect(failure).toHaveTextContent('Couldn’t copy');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('auto-dismisses the confirmation after ~1.5s', async () => {
    vi.useFakeTimers();
    render(
      <CopyButton look="neutral" getText={() => 'x'}>
        Copy queue
      </CopyButton>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy queue' }));
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    // Just before the deadline it's still up; right after, it's gone.
    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
