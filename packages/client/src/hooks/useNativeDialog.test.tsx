import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { dialogAutoFocusAtEnd, dialogTitleFocus, useNativeDialog } from './useNativeDialog.js';

/**
 * Renders an always-mounted <dialog> driven by the hook, mirroring how real
 * modals use it. Relies on the jsdom showModal/close stub in src/test/setup.ts
 * (jsdom implements neither natively).
 */
function Harness({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { dialogRef, renderContents } = useNativeDialog(open, onClose);
  return (
    <dialog ref={dialogRef} aria-label="Test">
      {renderContents && <p>contents</p>}
    </dialog>
  );
}

describe('useNativeDialog', () => {
  it('opens and closes the dialog in step with the `open` prop', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness open={false} onClose={onClose} />);

    // Closed: display:none → excluded from the a11y tree, contents not rendered.
    expect(screen.queryByRole('dialog', { name: 'Test' })).not.toBeInTheDocument();
    expect(screen.queryByText('contents')).not.toBeInTheDocument();

    act(() => rerender(<Harness open onClose={onClose} />));
    expect(screen.getByRole('dialog', { name: 'Test' })).toBeInTheDocument();
    expect(screen.getByText('contents')).toBeInTheDocument();
  });

  it('keeps contents mounted while animating closed (content-gating)', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness open onClose={onClose} />);
    expect(screen.getByText('contents')).toBeInTheDocument();

    // On close the dialog hides immediately, but contents stay mounted through
    // the exit transition (no `transitionend`/timeout has fired yet).
    act(() => rerender(<Harness open={false} onClose={onClose} />));
    expect(screen.queryByRole('dialog', { name: 'Test' })).not.toBeInTheDocument();
    expect(screen.getByText('contents')).toBeInTheDocument();
  });

  it('bridges a platform `close` event back to onClose', () => {
    const onClose = vi.fn();
    render(<Harness open onClose={onClose} />);
    act(() => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Test' }).close());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open when the `close` event of an earlier closing arrives after it has reopened', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness open onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Test' });
    act(() => rerender(<Harness open={false} onClose={onClose} />));
    act(() => rerender(<Harness open onClose={onClose} />));
    onClose.mockClear();

    // Browsers queue the event rather than firing it from within close().
    act(() => {
      dialog.dispatchEvent(new Event('close'));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('enables declarative light dismiss with closedby="any"', () => {
    render(<Harness open onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Test' })).toHaveAttribute('closedby', 'any');
  });
});

describe('dialogTitleFocus', () => {
  /** A dialog whose title mounts once `loaded`, as lazily loaded contents do. */
  function LateTitle({ open, loaded }: { open: boolean; loaded: boolean }) {
    const { dialogRef, renderContents } = useNativeDialog(open, () => {});
    return (
      <dialog ref={dialogRef} aria-label="Test">
        {renderContents && (loaded ? <h2 {...dialogTitleFocus}>Title</h2> : <p>Loading…</p>)}
      </dialog>
    );
  }

  it('leaves the focusing to showModal, which focuses the title as the dialog opens', () => {
    const { rerender } = render(<LateTitle open={false} loaded />);

    act(() => rerender(<LateTitle open loaded />));
    expect(screen.getByRole('heading', { name: 'Title' })).toHaveFocus();
  });

  it('focuses a title that mounts after its dialog has opened', () => {
    const { rerender } = render(<LateTitle open loaded={false} />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();

    act(() => rerender(<LateTitle open loaded />));
    expect(screen.getByRole('heading', { name: 'Title' })).toHaveFocus();
  });
});

describe('dialogAutoFocusAtEnd', () => {
  const TEXT = 'Half a tho';

  /** A dialog that opens on text to carry on from. */
  function Draft({ open }: { open: boolean }) {
    const { dialogRef, renderContents } = useNativeDialog(open, () => {});
    return (
      <dialog ref={dialogRef} aria-label="Test">
        {renderContents && <textarea ref={dialogAutoFocusAtEnd} defaultValue={TEXT} />}
      </dialog>
    );
  }

  /** Open dialogs as Safari does, which puts the caret at the start once it has focused the field. */
  function openAsSafari() {
    const showModal = HTMLDialogElement.prototype.showModal;
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      showModal.call(this);
      this.querySelector('textarea')!.setSelectionRange(0, 0);
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts in the field, with the caret after its text, each time the dialog opens', () => {
    openAsSafari();
    const { rerender } = render(<Draft open />);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox');
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([TEXT.length, TEXT.length]);

    // Reopened while it still animates closed, it keeps the same field.
    act(() => rerender(<Draft open={false} />));
    act(() => rerender(<Draft open />));
    expect(screen.getByRole('textbox')).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([TEXT.length, TEXT.length]);
  });
});
