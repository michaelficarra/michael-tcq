import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { PreferencesModal } from './PreferencesModal.js';
import { PreferencesProvider, usePreferences } from '../contexts/PreferencesContext.js';
import { __resetSavedTopicsCacheForTests, SAVED_TOPICS_MAX } from '../hooks/useSavedTopics.js';
import { registerNotificationWorker } from '../lib/notifications.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';

// Saved topics are kept for whoever is signed in.
vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: { provider: 'github', accountId: 'alice', handle: 'alice', name: 'Alice' } }),
}));

// Record service-worker registration rather than attempt it; how registration
// itself behaves is covered by `lib/notifications.test.ts`.
vi.mock('../lib/notifications.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/notifications.js')>()),
  registerNotificationWorker: vi.fn(),
}));

/** Replace the setup.ts matchMedia stub so that the device matches 1 media
 *  query, such as the one for a dark colour scheme, and no other. Undone by
 *  the `vi.unstubAllGlobals()` in afterEach. */
function stubSystemSetting(setting: string) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === setting,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

/** Shim to trigger the modal open from inside the provider, mirroring how the
 *  hamburger or the `,` shortcut would open it in the real app. */
function Opener() {
  const { openPreferences } = usePreferences();
  return (
    <>
      <button onClick={() => openPreferences()}>open</button>
      <button onClick={() => openPreferences('saved-topics')}>open at saved topics</button>
    </>
  );
}

function renderWithModal() {
  return render(
    <PreferencesProvider>
      <Opener />
      <PreferencesModal />
    </PreferencesProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  __resetSavedTopicsCacheForTests();
  document.documentElement.classList.remove('dark', 'high-contrast');
  vi.mocked(registerNotificationWorker).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PreferencesModal', () => {
  it('does not render until opened', () => {
    renderWithModal();
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
  });

  it('renders when opened', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    expect(screen.getByRole('dialog', { name: 'Preferences' })).toBeInTheDocument();
  });

  it('opens with its title focused, rather than a setting', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    expect(screen.getByRole('heading', { name: 'Preferences' })).toHaveFocus();
  });

  it.each([
    ['smoothly', false, 'smooth'],
    ['at once for someone who prefers reduced motion', true, 'auto'],
  ] as const)('scrolls to the section it was opened for %s', (_how, reduced, behavior) => {
    const restore = matchMediaQuery('(prefers-reduced-motion: reduce)', reduced);
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    try {
      renderWithModal();
      fireEvent.click(screen.getByText('open at saved topics'));
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ behavior }));
    } finally {
      scrollIntoView.mockRestore();
      restore();
    }
  });

  it('toggling the shortcuts switch persists to localStorage', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const toggle = screen.getByRole('switch', { name: 'Keyboard shortcuts' });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem('tcq-keyboard-shortcuts-enabled')).toBe('false');
  });

  it('selecting Dark theme persists and adds the dark class to <html>', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    fireEvent.change(screen.getByRole('combobox', { name: /Theme/ }), { target: { value: 'dark' } });

    expect(localStorage.getItem('tcq-theme-preference')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('selecting Light theme persists and removes the dark class from <html>', () => {
    document.documentElement.classList.add('dark');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    fireEvent.change(screen.getByRole('combobox', { name: /Theme/ }), { target: { value: 'light' } });

    expect(localStorage.getItem('tcq-theme-preference')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it.each([
    ['High contrast light', 'high-contrast-light', false],
    ['High contrast dark', 'high-contrast-dark', true],
  ])('selecting %s persists and marks <html> for it', (label, value, dark) => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const select = screen.getByRole('combobox', { name: /Theme/ });
    expect(within(select).getByRole('option', { name: label })).toHaveValue(value);

    fireEvent.change(select, { target: { value } });

    expect(localStorage.getItem('tcq-theme-preference')).toBe(value);
    expect(document.documentElement).toHaveClass('high-contrast');
    expect(document.documentElement.classList.contains('dark')).toBe(dark);

    // Choosing a theme of ordinary contrast takes the mark away again.
    fireEvent.change(select, { target: { value: 'light' } });
    expect(document.documentElement).not.toHaveClass('high-contrast');
  });

  it('selecting System renders high contrast while the OS asks for more contrast', () => {
    stubSystemSetting('(prefers-contrast: more)');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const select = screen.getByRole('combobox', { name: /Theme/ });

    fireEvent.change(select, { target: { value: 'dark' } });
    expect(document.documentElement).not.toHaveClass('high-contrast');

    fireEvent.change(select, { target: { value: 'system' } });
    expect(document.documentElement).toHaveClass('high-contrast');
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('selecting Inverse system renders dark while the OS is light', () => {
    // The setup.ts matchMedia stub reports `prefers-color-scheme: dark` as
    // false, i.e. a light OS scheme — which Inverse system flips to dark.
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    fireEvent.change(screen.getByRole('combobox', { name: /Theme/ }), {
      target: { value: 'inverse-system' },
    });

    expect(localStorage.getItem('tcq-theme-preference')).toBe('inverse-system');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('selecting Inverse system renders light while the OS is dark', () => {
    stubSystemSetting('(prefers-color-scheme: dark)');
    document.documentElement.classList.add('dark');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    fireEvent.change(screen.getByRole('combobox', { name: /Theme/ }), {
      target: { value: 'inverse-system' },
    });

    expect(localStorage.getItem('tcq-theme-preference')).toBe('inverse-system');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('Random and Inverse random select opposite palettes', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const select = screen.getByRole('combobox', { name: /Theme/ });

    fireEvent.change(select, { target: { value: 'random' } });
    expect(localStorage.getItem('tcq-theme-preference')).toBe('random');
    const drawnDark = document.documentElement.classList.contains('dark');

    fireEvent.change(select, { target: { value: 'inverse-random' } });
    expect(localStorage.getItem('tcq-theme-preference')).toBe('inverse-random');
    expect(document.documentElement.classList.contains('dark')).toBe(!drawnDark);

    // Switching back lands on this page load's original draw, not a re-roll.
    fireEvent.change(select, { target: { value: 'random' } });
    expect(document.documentElement.classList.contains('dark')).toBe(drawnDark);
  });

  // The native dialog funnels every platform-driven dismissal (Esc, the
  // Android back gesture, light dismiss) through a single `close` event,
  // which the modal mirrors back into closePreferences. jsdom implements
  // none of those platform behaviours, so here we assert the wiring around
  // the `close` event; the real Esc / outside-click / focus-trap behaviour is
  // exercised against a browser in e2e/preferences.spec.ts.
  it('the dialog `close` event dismisses the modal', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    // As the browser does, for Esc or a click outside.
    act(() => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Preferences' }).close());

    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
  });

  it('the close X button dismisses the modal', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
  });

  // The outside-click fallback (used when the browser lacks `closedby`, which
  // is the case under jsdom) closes the dialog only when the click lands on
  // the backdrop — i.e. the dialog element is the target and the pointer is
  // outside its content box. jsdom reports a zero-sized getBoundingClientRect,
  // so coordinates clearly off-origin count as "outside".
  it('a backdrop click (outside the content box) dismisses the modal', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const dialog = screen.getByRole('dialog', { name: 'Preferences' });

    fireEvent.click(dialog, { clientX: 9999, clientY: 9999 });

    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
  });

  it('clicking inside the dialog content does not dismiss it', () => {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    // A click whose target is a child (the heading) is ignored by the
    // outside-click fallback, so the modal stays open.
    fireEvent.click(screen.getByRole('heading', { name: 'Preferences' }));

    expect(screen.getByRole('dialog', { name: 'Preferences' })).toBeInTheDocument();
  });
});

describe('PreferencesModal — saved topics', () => {
  /** Each saved topic's field, in the order listed. */
  const fields = () => screen.queryAllByRole<HTMLInputElement>('textbox', { name: 'Saved topic text' });
  const DEFAULT_TEXT = '👍 I support this. (EOM)';

  /** What is stored, rather than what a field shows. */
  const storedTexts = () =>
    (JSON.parse(localStorage.getItem('tcq:saved-topics:github:alice') ?? '[]') as { text: string }[]).map(
      (t) => t.text,
    );

  /** Open the preferences and type `text` over the first saved topic, leaving the field focused. */
  function typeOverFirst(text: string) {
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const [field] = fields();
    act(() => field.focus());
    fireEvent.change(field, { target: { value: text } });
    return field;
  }

  it('saves what was typed on Enter', () => {
    const field = typeOverFirst('Strongly agree');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).not.toHaveFocus();
    expect(storedTexts()).toEqual(['Strongly agree']);
  });

  it('puts back what was saved on Escape', () => {
    const field = typeOverFirst('Strongly agree');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).not.toHaveFocus();
    expect(field).toHaveValue(DEFAULT_TEXT);
    expect(storedTexts()).toEqual([DEFAULT_TEXT]);
  });

  it.each(['Enter', 'Escape'])('leaves %s to an input method that is composing text', (key) => {
    const field = typeOverFirst('にほんご');
    fireEvent.keyDown(field, { key, isComposing: true });
    expect(field).toHaveFocus();
    expect(field).toHaveValue('にほんご');
  });

  it.each(['', '   '])('puts back what was saved when left as %j', (text) => {
    const field = typeOverFirst(text);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(fields()).toHaveLength(1);
    expect(fields()[0]).toHaveValue(DEFAULT_TEXT);
    expect(storedTexts()).toEqual([DEFAULT_TEXT]);
  });

  it(`can’t be added past ${SAVED_TOPICS_MAX}, and says so`, () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify(
        Array.from({ length: SAVED_TOPICS_MAX }, (_, i) => ({ id: `t${i}`, text: `T${i}`, type: 'topic' })),
      ),
    );
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const add = screen.getByRole('button', { name: 'Add saved topic' });
    const reason = `You can have at most ${SAVED_TOPICS_MAX} saved topics.`;
    expectUnavailable(add, reason);
    fireEvent.click(add);
    expectExplained(reason);
    expect(fields()).toHaveLength(SAVED_TOPICS_MAX);
  });

  describe('a new one', () => {
    /** Open the preferences and add a row, whose field then has the focus. */
    function addRow() {
      renderWithModal();
      fireEvent.click(screen.getByText('open'));
      fireEvent.click(screen.getByRole('button', { name: 'Add saved topic' }));
      const field = fields()[1];
      expect(field).toHaveFocus();
      return field;
    }

    it('is kept once something is typed in it', () => {
      const field = addRow();
      fireEvent.change(field, { target: { value: 'Strongly agree' } });
      act(() => field.blur());
      expect(storedTexts()).toEqual([DEFAULT_TEXT, 'Strongly agree']);
    });

    it('is removed when left blank', () => {
      const field = addRow();
      act(() => field.blur());
      expect(fields()).toHaveLength(1);
      expect(storedTexts()).toEqual([DEFAULT_TEXT]);
    });

    it('is removed on Escape', () => {
      const field = addRow();
      fireEvent.change(field, { target: { value: 'Strongly ag' } });
      fireEvent.keyDown(field, { key: 'Escape' });
      expect(fields()).toHaveLength(1);
      expect(storedTexts()).toEqual([DEFAULT_TEXT]);
    });

    it('stays while its type is chosen before its text', () => {
      const field = addRow();
      const type = screen.getAllByRole('combobox', { name: 'Saved topic type' })[1];
      act(() => type.focus());
      expect(type).toHaveDisplayValue('New Topic');
      fireEvent.change(type, { target: { value: 'question' } });
      expect(type).toHaveDisplayValue('Clarifying Question');
      expect(fields()).toHaveLength(2);

      act(() => field.focus());
      fireEvent.change(field, { target: { value: 'What about Safari?' } });
      act(() => field.blur());
      expect(storedTexts()).toEqual([DEFAULT_TEXT, 'What about Safari?']);
    });

    it('is removed when its type is chosen and then no text', () => {
      addRow();
      const type = screen.getAllByRole('combobox', { name: 'Saved topic type' })[1];
      act(() => type.focus());
      act(() => type.blur());
      expect(fields()).toHaveLength(1);
    });
  });
});

describe('PreferencesModal — notifications section', () => {
  function stubNotification(permission: NotificationPermission, requested: NotificationPermission = permission) {
    const ctor = vi.fn();
    vi.stubGlobal(
      'Notification',
      Object.assign(ctor, {
        permission,
        requestPermission: vi.fn(async () => requested),
      }),
    );
    return ctor;
  }

  it('shows the Notifications switch off by default', () => {
    stubNotification('default');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    expect(toggle).not.toBeChecked();
  });

  it('says to turn on Notifications before choosing which you get', () => {
    stubNotification('default');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    const subToggle = screen.getByRole('checkbox', { name: 'When your queue entry is next' });
    expect(subToggle).toBeInTheDocument();
    expectUnavailable(subToggle);

    const wasChecked = (subToggle as HTMLInputElement).checked;
    fireEvent.click(subToggle);
    expectExplained('Turn on Notifications to choose which you get.');
    expect((subToggle as HTMLInputElement).checked).toBe(wasChecked);
  });

  it('enabling Notifications when permission is granted persists and activates sub-toggles', async () => {
    stubNotification('default', 'granted');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    expect(localStorage.getItem('tcq-notifications-enabled')).toBe('true');
    const subToggle = screen.getByRole('checkbox', { name: 'When your queue entry is next' });
    expectAvailable(subToggle);
    expectAvailable(screen.getByRole('checkbox', { name: 'When a Point of Order is raised' }));
  });

  it('offers a notification when it’s your turn to speak, and stores whether you want it', () => {
    stubNotification('granted');
    localStorage.setItem('tcq-notifications-enabled', 'true');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const subToggle = screen.getByRole('checkbox', { name: 'When it’s your turn to speak' });
    expect(subToggle).toBeChecked();
    fireEvent.click(subToggle);
    expect(subToggle).not.toBeChecked();
    expect(JSON.parse(localStorage.getItem('tcq-notification-prefs')!)).toMatchObject({ onCalledToSpeak: false });
  });

  it('registers the notification service worker once Notifications is enabled', async () => {
    stubNotification('default', 'granted');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));
    expect(registerNotificationWorker).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('switch', { name: 'Notifications' }));

    await waitFor(() => expect(registerNotificationWorker).toHaveBeenCalled());
  });

  it('registers the notification service worker on load when Notifications was already on', () => {
    stubNotification('granted');
    localStorage.setItem('tcq-notifications-enabled', 'true');
    renderWithModal();
    expect(registerNotificationWorker).toHaveBeenCalled();
  });

  it('enabling Notifications when permission is denied leaves the toggle off', async () => {
    stubNotification('default', 'denied');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    fireEvent.click(toggle);

    // Wait a tick for the async permission flow to resolve.
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(localStorage.getItem('tcq-notifications-enabled')).toBe('false');
  });

  it('toggling a sub-pref persists to tcq-notification-prefs', async () => {
    stubNotification('granted');
    localStorage.setItem('tcq-notifications-enabled', 'true');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    // Point of order defaults to off; check that toggling it on persists.
    const pooCheckbox = screen.getByRole('checkbox', { name: 'When a Point of Order is raised' });
    expect(pooCheckbox).not.toBeChecked();
    fireEvent.click(pooCheckbox);

    expect(pooCheckbox).toBeChecked();
    const persisted = JSON.parse(localStorage.getItem('tcq-notification-prefs') ?? '{}');
    expect(persisted.onPointOfOrder).toBe(true);
  });

  it('reconciles the top-level preference to off on load when permission was revoked', () => {
    // Previous session: notifications were enabled.
    localStorage.setItem('tcq-notifications-enabled', 'true');
    // Since then, the user revoked permission in browser settings.
    stubNotification('denied');

    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem('tcq-notifications-enabled')).toBe('false');
  });

  it('leaves the toggle off when permission is already denied', async () => {
    stubNotification('denied');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    expectAvailable(toggle);
    // Clicking tries to enable, but permission is already denied, so it stays off.
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it('says what the switch does, and shows its state in words', () => {
    stubNotification('default');
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    expect(screen.getByRole('switch', { name: 'Notifications' })).toHaveAccessibleDescription(
      'Alerts from this browser while the meeting is open in a tab.',
    );
    expect(screen.getByRole('dialog', { name: 'Preferences' })).toHaveTextContent('Notifications: Off');
  });

  it('disables the switch, and says why, when the browser has no notifications', () => {
    vi.stubGlobal('Notification', undefined);
    renderWithModal();
    fireEvent.click(screen.getByText('open'));

    const toggle = screen.getByRole('switch', { name: 'Notifications' });
    expectUnavailable(toggle);
    expect(toggle).toHaveAccessibleDescription('Your browser doesn’t support notifications.');
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expectExplained('Your browser doesn’t support notifications.');
  });
});
