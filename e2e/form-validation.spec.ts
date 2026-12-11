/**
 * E2E coverage for interaction-deferred form validation.
 *
 * Native form controls style their `:user-invalid` / `:user-valid` state and
 * mirror it to `aria-invalid` (via the app-wide `useAriaInvalidSync` bridge).
 * The key behaviours that need a real browser (jsdom implements neither the
 * pseudo-classes nor the constraint-validation timing, nor applies the
 * stylesheet) are:
 *   - no error state on a fresh, untouched required field;
 *   - the error appears, in red, only after the user leaves the field empty;
 *   - it clears the instant a valid value is entered, which a required field
 *     confirms in green, and an optional one doesn't.
 *
 * Exercised on the form for a new agenda item: its required "Agenda Item
 * Name" field and its optional "Estimate".
 */

import { test, expect, type Locator } from './fixtures.js';
import { expectVisible } from './contrast.js';
import { createMeeting } from './helpers.js';

/** The hue that a field's border is drawn in, once any transition has finished. */
function borderHue(field: Locator): Promise<'red' | 'green' | 'neutral'> {
  return field.evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(el.getAnimations().map((animation) => animation.finished));
    // A canvas converts any CSS colour, `oklch()` included, to sRGB.
    const context = document.createElement('canvas').getContext('2d')!;
    context.fillStyle = getComputedStyle(el).borderBottomColor;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    if (red > green + 64 && red > blue + 64) return 'red';
    if (green > red + 64 && green > blue + 32) return 'green';
    return 'neutral';
  });
}

test('required field defers its invalid state until interaction, then clears on fix', async ({ page }) => {
  await createMeeting(page); // lands on the Agenda tab as chair

  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const name = page.getByLabel('Agenda Item Name');
  await expect(name).toBeVisible();

  // Fresh field: no premature error, neither visually nor in the a11y tree.
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  expect(await name.evaluate((el) => el.matches(':user-invalid'))).toBe(false);
  expect(await borderHue(name)).toBe('neutral');

  // Interact then leave it empty (type a char, delete it, blur). The browser
  // now considers the required field user-invalid.
  await name.fill('x');
  await name.fill('');
  await name.blur();

  expect(await name.evaluate((el) => el.matches(':user-invalid'))).toBe(true);
  expect(await borderHue(name)).toBe('red');
  await expectVisible(name, 'border');
  // The bridge mirrors the visual state to assistive tech.
  await expect(name).toHaveAttribute('aria-invalid', 'true');

  // Entering a valid value clears both the visual and the ARIA error.
  await name.fill('Discuss TC39 process');
  expect(await name.evaluate((el) => el.matches(':user-valid'))).toBe(true);
  expect(await borderHue(name)).toBe('green');
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
});

test('an optional field shows an invalid value in red, and a valid one as it was', async ({ page }) => {
  await createMeeting(page);
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const estimate = page.getByLabel('Estimate');

  await estimate.fill('-1');
  await estimate.blur();
  expect(await borderHue(estimate)).toBe('red');

  await estimate.fill('30');
  expect(await estimate.evaluate((el) => el.matches(':user-valid'))).toBe(true);
  expect(await borderHue(estimate)).toBe('neutral');
});
