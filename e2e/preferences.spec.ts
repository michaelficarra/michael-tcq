import { test, expect, type Page } from './fixtures.js';
import { createMeeting, expectDismissed, waitForHomePage } from './helpers.js';
import { installMatchMediaMock, setSystemDark } from './mocks.js';

/**
 * Preferences modal: opened via the hamburger menu or the `,` shortcut.
 * Exposes the keyboard-shortcut toggle, notification toggles, and the
 * Theme select. Choices persist immediately to localStorage.
 *
 * The `system` theme reads `prefers-color-scheme`, so we stub `matchMedia`
 * via `installMatchMediaMock` and flip it with `setSystemDark` for
 * deterministic assertions. It also reads `prefers-contrast`, which the stub
 * passes through to the browser, where `setSystemContrast` sets it.
 */

/**
 * Change the contrast that the browser says its OS asks for. Playwright's
 * Firefox, unlike a real one, doesn't tell the page until another setting
 * changes, so this changes one that the theme doesn't depend on, and back.
 */
async function setSystemContrast(page: Page, contrast: 'more' | 'no-preference') {
  await page.emulateMedia({ contrast });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

test.describe('Preferences modal', () => {
  test('opens from the hamburger menu', async ({ page }) => {
    await createMeeting(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  // The dialog is a native modal <dialog>, so the platform provides Esc and
  // back-gesture dismissal, light dismiss, focus trapping, and focus
  // restoration. These tests pin those behaviours down in real browsers
  // (jsdom can't simulate them, so the component tests only cover the wiring),
  // for every dialog, as they all share the code that opens and closes them.

  test('Escape, the ✕ button, and a click outside each dismiss the modal', async ({ page }) => {
    await createMeeting(page);
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    for (const dismiss of [
      () => page.keyboard.press('Escape'),
      () => prefs.getByRole('button', { name: 'Close' }).click(),
      // Well outside the centred content box. Handled by `closedby="any"` where
      // supported, and by the JS outside-click fallback in Safari.
      () => page.mouse.click(8, 300),
    ]) {
      await page.locator('body').press(',');
      await expect(prefs).toBeVisible();
      await dismiss();
      await expectDismissed(page, 'Preferences');
    }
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

    // showModal() moves focus into the dialog and makes the rest of the page
    // inert, so that nothing behind it can take focus.
    expect(await prefs.evaluate((d) => d.matches(':modal') && d.contains(document.activeElement))).toBe(true);
    await queueTab.focus();
    expect(await prefs.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    expect(await prefs.evaluate((d) => d.contains(document.activeElement))).toBe(true);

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

  test('System and Inverse System follow the OS contrast setting', async ({ page }) => {
    const html = page.locator('html');
    const highContrast = /(^|\s)high-contrast(\s|$)/;
    const dark = /(^|\s)dark(\s|$)/;
    await waitForHomePage(page);
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const theme = page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Theme');

    // Each applies live. Inverse System inverts only the colour scheme.
    for (const { label, isDark } of [
      { label: 'System', isDark: false },
      { label: 'Inverse System', isDark: true },
    ]) {
      await theme.selectOption({ label });
      await expect(html).not.toHaveClass(highContrast);
      await setSystemContrast(page, 'more');
      await expect(html).toHaveClass(highContrast);
      if (isDark) await expect(html).toHaveClass(dark);
      else await expect(html).not.toHaveClass(dark);
      await setSystemContrast(page, 'no-preference');
      await expect(html).not.toHaveClass(highContrast);
    }

    // A theme that was chosen by name doesn't.
    await setSystemContrast(page, 'more');
    await expect(html).toHaveClass(highContrast);
    await theme.selectOption({ label: 'Light' });
    await expect(html).not.toHaveClass(highContrast);

    // Nor does it wait for the setting.
    await setSystemContrast(page, 'no-preference');
    await theme.selectOption({ label: 'High Contrast Dark' });
    await expect(html).toHaveClass(highContrast);
    await expect(html).toHaveClass(dark);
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
