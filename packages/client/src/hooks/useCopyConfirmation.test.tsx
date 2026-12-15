import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useCopyConfirmation } from './useCopyConfirmation.js';

// navigator.clipboard doesn't exist in jsdom; install a spy per test.
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

describe('useCopyConfirmation', () => {
  /**
   * Copies from a button that disappears once used, as a menu item does when
   * its menu closes, anchoring the confirmation to a separate element.
   */
  function VanishingCopy() {
    const anchorRef = useRef<HTMLSpanElement>(null);
    const [used, setUsed] = useState(false);
    const { copy, confirmation } = useCopyConfirmation();
    return (
      <>
        <span ref={anchorRef}>Anchor</span>
        {!used && (
          <button
            type="button"
            onClick={() => {
              copy('copied text', anchorRef.current);
              setUsed(true);
            }}
          >
            Copy
          </button>
        )}
        {confirmation}
      </>
    );
  }

  it('confirms above the given anchor, outliving the control that copied', async () => {
    render(<VanishingCopy />);
    const rect = { top: 200, left: 100, width: 40, height: 20, bottom: 220, right: 140, x: 100, y: 200 };
    vi.spyOn(screen.getByText('Anchor'), 'getBoundingClientRect').mockReturnValue({ ...rect, toJSON: () => rect });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });

    expect(writeText).toHaveBeenCalledWith('copied text');
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
    const confirmation = screen.getByRole('status');
    expect(confirmation).toHaveTextContent('Copied');
    // Centred on the anchor, and just above it, as the box has no size here.
    expect(confirmation).toHaveStyle({ top: '194px', left: '120px' });
  });

  it('confirms below the anchor when asked to', async () => {
    function CopyBelow() {
      const buttonRef = useRef<HTMLButtonElement>(null);
      const { copy, confirmation } = useCopyConfirmation('below');
      return (
        <>
          <button ref={buttonRef} type="button" onClick={() => copy('copied text', buttonRef.current)}>
            Copy
          </button>
          {confirmation}
        </>
      );
    }
    render(<CopyBelow />);
    const rect = { top: 200, left: 100, width: 40, height: 20, bottom: 220, right: 140, x: 100, y: 200 };
    vi.spyOn(screen.getByRole('button', { name: 'Copy' }), 'getBoundingClientRect').mockReturnValue({
      ...rect,
      toJSON: () => rect,
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });

    expect(screen.getByRole('status')).toHaveStyle({ top: '226px', left: '120px' });
  });

  it('moves inside the window when, centred on an anchor at its edge, it would overhang it', async () => {
    render(<VanishingCopy />);
    // An anchor flush with the right edge of jsdom's 1024px window, as the
    // phone layout's chair dock ⋯ is, and a 70px confirmation centred on it.
    const anchor = { top: 200, left: 990, width: 30, height: 20, bottom: 220, right: 1020, x: 990, y: 200 };
    vi.spyOn(screen.getByText('Anchor'), 'getBoundingClientRect').mockReturnValue({
      ...anchor,
      toJSON: () => anchor,
    });
    const box = { top: 170, left: 970, width: 70, height: 24, bottom: 194, right: 1040, x: 970, y: 170 };
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      ...box,
      toJSON: () => box,
    });

    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      });
      // 1024 - 8 - 70: it keeps 8px clear of the edge.
      expect(screen.getByRole('status')).toHaveStyle({ left: '946px' });
    } finally {
      measure.mockRestore();
    }
  });

  /** A copy button inside a scroll container, beside a text field. */
  function CopyInScroller() {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const { copy, confirmation } = useCopyConfirmation();
    return (
      <div data-testid="scroller">
        <input aria-label="Field" defaultValue="a long value" />
        <button ref={buttonRef} type="button" onClick={() => copy('copied text', buttonRef.current)}>
          Copy
        </button>
        {confirmation}
      </div>
    );
  }

  /** Put the copy button that far down the window. */
  function placeButton(top: number) {
    vi.spyOn(screen.getByRole('button', { name: 'Copy' }), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(100, top, 40, 20),
    );
  }

  async function copyInScroller() {
    render(<CopyInScroller />);
    placeButton(200);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
  }

  it('is dismissed by a scroll that moves its anchor', async () => {
    await copyInScroller();
    placeButton(150);
    act(() => {
      fireEvent.scroll(screen.getByTestId('scroller'));
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('is dismissed by a scroll of the page', async () => {
    await copyInScroller();
    placeButton(150);
    act(() => {
      fireEvent.scroll(document);
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  // WebKit scrolls a text field back to its start when it loses focus, so
  // moving from the field to the copy button fires a scroll event that
  // doesn't move the button at all.
  it('survives a scroll that leaves its anchor where it was', async () => {
    await copyInScroller();
    act(() => {
      fireEvent.scroll(screen.getByLabelText('Field'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
  });

  // As something is added above, browsers scroll by as much as it takes up, to
  // keep what is being read where it is.
  it('survives a scroll that keeps its anchor where it was', async () => {
    await copyInScroller();
    act(() => {
      fireEvent.scroll(screen.getByTestId('scroller'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
  });
});
