import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { KeyboardShortcuts } from './KeyboardShortcuts.js';
import { PreferencesModal } from './PreferencesModal.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import type { Shortcut } from '../hooks/useKeyboardShortcuts.js';

/** Simulate a keydown on the window, where the shortcut listener lives.
 *  Wrapped in act() so the resulting state update flushes before assertions. */
function pressKey(key: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

/** Renders the component alongside the real PreferencesModal, mirroring the
 *  app tree — the modal is what the `,` shortcut ultimately opens. */
function renderShortcuts(props: { pageShortcuts?: Shortcut[]; isChair?: boolean } = {}) {
  return render(
    <PreferencesProvider>
      <KeyboardShortcuts {...props} />
      <PreferencesModal />
    </PreferencesProvider>,
  );
}

const shortcutsDialog = () => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' });
const preferencesDialog = () => screen.queryByRole('dialog', { name: 'Preferences' });

beforeEach(() => {
  localStorage.clear();
});

describe('KeyboardShortcuts', () => {
  describe('the General group, available on every authenticated surface', () => {
    it('opens the shortcuts dialogue on "?"', () => {
      renderShortcuts();
      expect(shortcutsDialog()).not.toBeInTheDocument();

      pressKey('?');

      expect(shortcutsDialog()).toBeInTheDocument();
    });

    it('opens the shortcuts dialogue with its title focused, rather than a control', () => {
      renderShortcuts();
      pressKey('?');

      expect(within(shortcutsDialog()!).getByRole('heading', { name: 'Keyboard shortcuts' })).toHaveFocus();
    });

    it('opens the preferences modal on ","', () => {
      renderShortcuts();
      expect(preferencesDialog()).not.toBeInTheDocument();

      pressKey(',');

      expect(preferencesDialog()).toBeInTheDocument();
    });

    it('lists only the General shortcuts when the page contributes none', () => {
      renderShortcuts();
      pressKey('?');

      const dialog = shortcutsDialog()!;
      expect(dialog).toHaveTextContent('General');
      // One row per key: '?' and ',' and nothing else.
      const keys = [...dialog.querySelectorAll('kbd')].map((el) => el.textContent);
      expect(keys).toEqual(['?', ',']);
    });
  });

  describe('page-specific shortcuts', () => {
    // Module-scope constant rather than an inline literal: the component
    // memoises on this identity, so a fresh array per render would resubscribe.
    const pageShortcuts: Shortcut[] = [
      { key: 'n', description: 'New Topic', action: vi.fn(), category: 'Queue' },
      { key: 's', description: 'Next Speaker', action: vi.fn(), category: 'Queue', chairOnly: true },
    ];

    it('fires the page action for its key', () => {
      const action = vi.fn();
      renderShortcuts({ pageShortcuts: [{ key: 'n', description: 'New Topic', action, category: 'Queue' }] });

      pressKey('n');

      expect(action).toHaveBeenCalledTimes(1);
    });

    it('lists page shortcuts above the General group', () => {
      renderShortcuts({ pageShortcuts, isChair: true });
      pressKey('?');

      const keys = [...shortcutsDialog()!.querySelectorAll('kbd')].map((el) => el.textContent);
      expect(keys).toEqual(['n', 's', '?', ',']);
    });

    it('hides chair-only shortcuts from non-chairs', () => {
      renderShortcuts({ pageShortcuts, isChair: false });
      pressKey('?');

      const dialog = shortcutsDialog()!;
      expect(dialog).toHaveTextContent('New Topic');
      expect(dialog).not.toHaveTextContent('Next Speaker');
    });

    it('lists each category under its own heading', () => {
      renderShortcuts({ pageShortcuts, isChair: true });
      pressKey('?');

      const dialog = within(shortcutsDialog()!);
      expect(dialog.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Queue', 'General']);
      expect(dialog.getByRole('region', { name: 'Queue' })).toHaveTextContent('New Topic');
      expect(dialog.getByRole('region', { name: 'General' })).toHaveTextContent('This list');
    });
  });

  describe('the enable switch', () => {
    const shortcutsSwitch = () => within(shortcutsDialog()!).getByRole('switch', { name: 'Keyboard shortcuts' });

    it('is on by default and says what it does', () => {
      renderShortcuts();
      pressKey('?');

      expect(shortcutsSwitch()).toBeChecked();
      expect(shortcutsSwitch()).toHaveAccessibleDescription('Ignored while you type in a text field.');
      expect(shortcutsDialog()).toHaveTextContent('Keyboard shortcuts: On');
    });

    it('turns shortcuts off, persisting the choice and dimming the list', () => {
      renderShortcuts();
      pressKey('?');

      fireEvent.click(shortcutsSwitch());

      expect(shortcutsSwitch()).not.toBeChecked();
      expect(localStorage.getItem('tcq-keyboard-shortcuts-enabled')).toBe('false');
      expect(shortcutsDialog()).toHaveTextContent('Keyboard shortcuts: Off');
      expect(within(shortcutsDialog()!).getByRole('region', { name: 'General' }).parentElement).toHaveClass(
        'opacity-40',
      );
    });
  });

  describe('when shortcuts are disabled', () => {
    beforeEach(() => {
      localStorage.setItem('tcq-keyboard-shortcuts-enabled', 'false');
    });

    it('does not act on "?" or ","', () => {
      renderShortcuts();

      pressKey('?');
      pressKey(',');

      expect(shortcutsDialog()).not.toBeInTheDocument();
      expect(preferencesDialog()).not.toBeInTheDocument();
    });
  });
});
