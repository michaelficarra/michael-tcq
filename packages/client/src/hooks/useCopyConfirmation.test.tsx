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
    // Top-centre of the anchor; CSS lifts the box above that point.
    expect(confirmation).toHaveStyle({ top: '200px', left: '120px' });
  });
});
