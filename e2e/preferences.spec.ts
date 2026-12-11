import { test, expect } from './fixtures.js';
import { createMeeting, waitForHomePage } from './helpers.js';
import { installMatchMediaMock, setSystemDark } from './mocks.js';

/**
 * Preferences modal: opened via the hamburger menu or the `,` shortcut.
 * Exposes the keyboard-shortcut toggle, notification toggles, and the
 * Theme select. Choices persist immediately to localStorage.
 *
 * The `system` theme reads `prefers-color-scheme`, so we stub `matchMedia`
 * via `installMatchMediaMock` and flip it with `setSystemDark` for
 * deterministic assertions.
 */

test.describe('Preferences modal', () => {
  test('opens from the hamburger menu', async ({ page }) => {
    await createMeeting(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  test('opens via the "," keyboard shortcut', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  // The dialog is a native modal <dialog>, so the platform provides Esc and
  // back-gesture dismissal, light dismiss, focus trapping, and focus
  // restoration. These tests pin those behaviours down in real browsers
  // (jsdom can't simulate them, so the component tests only cover the wiring).

  test('Escape dismisses the modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(prefs).not.toBeVisible();
  });

  test('the ✕ button dismisses the modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    await prefs.getByRole('button', { name: 'Close' }).click();
    await expect(prefs).not.toBeVisible();
  });

  test('light dismiss: clicking the backdrop dismisses the modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    // Click the top-left backdrop region — well outside the centred content
    // box. Handled by `closedby="any"` where supported, and by the JS
    // outside-click fallback in Safari.
    await page.mouse.click(8, 300);
    await expect(prefs).not.toBeVisible();
  });

  test('clicking inside the content box does not dismiss the modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    await prefs.getByRole('heading', { name: 'Preferences' }).click();
    // A closing dialog can stay visible while it fades, but can't be used.
    await prefs.getByRole('button', { name: 'Add saved topic' }).click();
    await expect(prefs.getByLabel('Saved topic text').last()).toBeFocused();
  });

  test('focus is trapped inside the dialog and restored to the opener on close', async ({ page }) => {
    await createMeeting(page);
    // Give a known element focus so we can assert restoration lands back on it.
    const queueTab = page.getByRole('tab', { name: 'Queue' });
    await queueTab.focus();

    await page.keyboard.press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    // showModal() moves focus into the dialog and traps it there; Tabbing a
    // few times must never escape the dialog subtree.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await prefs.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }

    // Escape from a control that leaves it to the dialog: a saved topic's
    // field, which the Tabs may have reached, keeps it to cancel its edit.
    await prefs.getByRole('button', { name: 'Close' }).focus();
    await page.keyboard.press('Escape');
    await expect(prefs).not.toBeVisible();
    // Native focus restoration returns focus to the element that opened it.
    await expect(queueTab).toBeFocused();
  });

  test('opened from the hamburger menu, returns focus to the menu button on close', async ({ page }) => {
    await createMeeting(page);
    const menuButton = page.getByRole('button', { name: 'Open menu' });
    await menuButton.click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(prefs).not.toBeVisible();
    // The menu item that opened the modal closed with the menu.
    await expect(menuButton).toBeFocused();
  });

  test('Escape while editing a saved topic does not dismiss the modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    // Add a fresh saved topic and start editing it. The mock-auth user
    // already has a seeded topic, so target the newly-appended row via
    // .last() to avoid a strict-mode clash with the existing input.
    await prefs.getByRole('button', { name: 'Add saved topic' }).click();
    const input = prefs.getByLabel('Saved topic text').last();
    await input.fill('A topic');

    // Esc inside the row's text input is handled locally by the row (which
    // calls preventDefault), so it must not reach the dialog as a close
    // request — the modal stays open for continued editing.
    await input.press('Escape');
    await prefs.getByRole('button', { name: 'Add saved topic' }).click();
    await expect(input).toBeFocused();
  });

  test('clicking outside the hamburger dropdown dismisses it', async ({ page }) => {
    await createMeeting(page);
    await page.getByLabel('Open menu').click();
    await expect(page.getByRole('menuitem', { name: 'Preferences' })).toBeVisible();

    // Click somewhere on the page body that is not the menu.
    await page.mouse.click(10, 200);
    await expect(page.getByRole('menuitem', { name: 'Preferences' })).not.toBeVisible();
  });

  test('the shortcuts toggle mirrors the ? dialog state', async ({ page }) => {
    await createMeeting(page);
    // Disable via Preferences modal first.
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Keyboard shortcuts').uncheck();
    await expect(prefs.getByLabel('Keyboard shortcuts')).not.toBeChecked();
    // Close via Escape, and wait for the modal to finish closing before
    // reaching for the menu behind it.
    await page.locator('body').press('Escape');
    await expect(prefs).not.toBeVisible();

    // The shortcuts dialog can still be opened — but `?` is now disabled.
    // Re-enable from the preferences modal via hamburger menu.
    await page.getByLabel('Open menu').click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    await prefs.getByLabel('Keyboard shortcuts').check();
    await expect(prefs.getByLabel('Keyboard shortcuts')).toBeChecked();
    // Close the preferences modal, and let the close finish before pressing
    // `?`. First, wait for the exit animation: the native <dialog> stays
    // mounted, so an un-named getByRole('dialog') below would transiently
    // match the still-fading Preferences dialog alongside the shortcuts one.
    await page.locator('body').press('Escape');
    await expect(prefs).not.toBeVisible();
    // Then wait for focus to leave it: the switch just clicked may have
    // focus (a click focuses it on Linux), and the shortcut handler ignores
    // keys typed into a form control. WebKit and Firefox hide a closed
    // <dialog> at once, so the check above doesn't show that focus has left.
    await expect(page.locator('dialog:focus-within')).toHaveCount(0);

    // Now `?` should open the keyboard shortcuts dialog, and its switch
    // should be on too.
    await page.locator('body').press('?');
    const shortcutsDialog = page.getByRole('dialog');
    await expect(shortcutsDialog).toBeVisible();
    await expect(shortcutsDialog.getByRole('switch', { name: 'Keyboard shortcuts' })).toBeChecked();
  });
});

test.describe('Preferences — Theme', () => {
  test.beforeEach(async ({ page }) => {
    await installMatchMediaMock(page, false);
  });

  test('selecting Dark applies the dark class to <html>', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Theme').selectOption({ label: 'Dark' });

    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);
  });

  test('selecting Light removes the dark class', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Theme').selectOption({ label: 'Dark' });
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);

    await prefs.getByLabel('Theme').selectOption({ label: 'Light' });
    await expect(page.locator('html')).not.toHaveClass(/(^|\s)dark(\s|$)/);
  });

  test('System scheme follows the matchMedia stub', async ({ page }) => {
    await waitForHomePage(page);
    // Start with the System default — light by default in the mock.
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Theme').selectOption({ label: 'System' });

    // Flip the mocked OS to dark — the live `change` listener should apply.
    await setSystemDark(page, true);
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);

    await setSystemDark(page, false);
    await expect(page.locator('html')).not.toHaveClass(/(^|\s)dark(\s|$)/);
  });

  test('Inverse System scheme renders the opposite of the matchMedia stub', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    // The mock starts the OS off as light, so Inverse System should be dark.
    await prefs.getByLabel('Theme').selectOption({ label: 'Inverse System' });
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);

    // Flipping the mocked OS to dark should flip the app the other way, live.
    await setSystemDark(page, true);
    await expect(page.locator('html')).not.toHaveClass(/(^|\s)dark(\s|$)/);

    await setSystemDark(page, false);
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);
  });

  test('Random and Inverse Random render opposite palettes', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    const isDark = () => page.locator('html').evaluate((el) => el.classList.contains('dark'));

    // Which way the coin landed is unpredictable, so assert the relationship
    // between the pair rather than a fixed palette.
    await prefs.getByLabel('Theme').selectOption({ label: 'Random' });
    const drawnDark = await isDark();

    await prefs.getByLabel('Theme').selectOption({ label: 'Inverse Random' });
    await expect.poll(isDark).toBe(!drawnDark);

    // Both draw from one flip per page load, so switching back is stable.
    await prefs.getByLabel('Theme').selectOption({ label: 'Random' });
    await expect.poll(isDark).toBe(drawnDark);
  });

  test('theme choice persists across reload', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Theme').selectOption({ label: 'Dark' });
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);

    await page.reload();
    // The dark class should be re-applied from localStorage on load.
    await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/);
  });
});
