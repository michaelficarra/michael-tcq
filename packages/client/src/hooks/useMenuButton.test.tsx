import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useMenuButton } from './useMenuButton.js';

/** A menu holding each kind of item that the app's menus do, within a list that scrolls. */
function Harness({ onAncestorKeyDown }: { onAncestorKeyDown?: () => void }) {
  const { open, buttonProps, menuProps, close } = useMenuButton('end');
  return (
    <>
      <div data-testid="elsewhere" />
      <div data-testid="list" onKeyDown={onAncestorKeyDown}>
        <button {...buttonProps}>Actions</button>
        {open && (
          <div {...menuProps}>
            <button role="menuitemradio" aria-checked aria-disabled>
              Reply
            </button>
            <button role="menuitemradio" aria-checked={false} onClick={() => close()}>
              New Topic
            </button>
            <a role="menuitem" href="#help">
              Help
            </a>
            <button role="menuitem" onClick={() => close({ returnFocus: false })}>
              Edit
            </button>
          </div>
        )}
      </div>
    </>
  );
}

describe('useMenuButton', () => {
  const button = () => screen.getByRole('button', { name: 'Actions' });

  it('focuses the first item, and moves between items of every kind by key, even one that can’t be used', () => {
    render(<Harness />);
    fireEvent.click(button());
    const reply = screen.getByRole('menuitemradio', { name: 'Reply' });
    expect(reply).toHaveFocus();

    fireEvent.keyDown(reply, { key: 'ArrowDown' });
    const topic = screen.getByRole('menuitemradio', { name: 'New Topic' });
    expect(topic).toHaveFocus();
    fireEvent.keyDown(topic, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Help' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(reply).toHaveFocus();
  });

  it('keeps the keys typed in an open menu from its ancestors, as the shortcuts among them would fire', () => {
    const onAncestorKeyDown = vi.fn();
    render(<Harness onAncestorKeyDown={onAncestorKeyDown} />);
    fireEvent.click(button());
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    expect(onAncestorKeyDown).not.toHaveBeenCalled();
  });

  it('gives focus back to the button as it closes, unless the item chosen puts it elsewhere', () => {
    render(<Harness />);
    fireEvent.click(button());
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'New Topic' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button()).toHaveFocus();

    button().blur();
    fireEvent.click(button());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button()).not.toHaveFocus();
  });

  describe('as something scrolls', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** Put the button that far down the window. */
    const placeButton = (top: number) =>
      vi.spyOn(button(), 'getBoundingClientRect').mockReturnValue(new DOMRect(100, top, 80, 30));

    it('closes if that takes its button away from it, but not if it was something else that scrolled', () => {
      render(<Harness />);
      placeButton(200);
      fireEvent.click(button());
      fireEvent.scroll(screen.getByTestId('elsewhere'));
      expect(screen.getByRole('menu')).toBeInTheDocument();
      placeButton(150);
      fireEvent.scroll(screen.getByTestId('list'));
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('stays open if that keeps its button where it was, as when something is added above', () => {
      render(<Harness />);
      placeButton(200);
      fireEvent.click(button());
      fireEvent.scroll(screen.getByTestId('list'));
      expect(screen.getByRole('menu')).toBeInTheDocument();
    });
  });
});
