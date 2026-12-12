/**
 * End-to-end coverage for the agenda prologue and epilogue sections —
 * chair-editable, sanitised-markdown blocks rendered above and below the
 * agenda list.
 */

import { test, expect } from './fixtures.js';
import { chooseMenuAction, createMeeting, goToAgendaTab } from './helpers.js';

test.describe('Agenda prologue and epilogue', () => {
  test('chair adds, edits, and clears a markdown prologue', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });

    // Chair sees the prologue button.
    const addPrologue = agendaPanel.getByRole('button', { name: 'Add an agenda prologue' });
    await expect(addPrologue).toBeVisible();

    // Clicking opens an auto-focused textarea with Save/Cancel, and hides the button.
    await addPrologue.click();
    const textarea = agendaPanel.getByRole('textbox', { name: /agenda prologue/i });
    await expect(textarea).toBeFocused();
    await expect(addPrologue).toHaveCount(0);
    await textarea.fill('# Welcome\n\n- bullet one\n- bullet two');

    await agendaPanel.getByRole('button', { name: 'Save', exact: true }).click();

    // The rendered content shows up via BlockMarkdown — heading + list items
    // become real DOM nodes.
    await expect(agendaPanel.getByRole('heading', { level: 1, name: 'Welcome' })).toBeVisible();
    await expect(agendaPanel.getByText('bullet one')).toBeVisible();
    await expect(agendaPanel.getByText('bullet two')).toBeVisible();

    // Delete… in the section's menu opens a confirmation dialogue;
    // confirming clears it, offering the prologue button again.
    await chooseMenuAction(page, 'Prologue actions', 'Delete…');
    const deleteDialog = page.getByRole('dialog', { name: /delete prologue/i });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Delete' }).click();
    await expect(agendaPanel.getByRole('button', { name: 'Add an agenda prologue' })).toBeVisible();
    await expect(agendaPanel.getByText('bullet one')).toHaveCount(0);
  });

  test('the delete confirmation is modal, closes on Esc, and returns focus to the ⋯ button', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });

    await agendaPanel.getByRole('button', { name: 'Add an agenda prologue' }).click();
    await agendaPanel.getByRole('textbox', { name: /agenda prologue/i }).fill('keep me around');
    await agendaPanel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(agendaPanel.getByText('keep me around')).toBeVisible();

    await chooseMenuAction(page, 'Prologue actions', 'Delete…');
    const deleteDialog = page.getByRole('dialog', { name: /delete prologue/i });
    await expect(deleteDialog.getByRole('heading', { name: /delete prologue/i })).toBeFocused();
    // Opened with showModal(), which makes the rest of the page inert, so
    // focus can't leave the dialog.
    expect(await deleteDialog.evaluate((dialog) => dialog.matches(':modal'))).toBe(true);

    await page.keyboard.press('Escape');
    await expect(deleteDialog).toBeHidden();
    // The menu item that opened the dialog closed with the menu.
    await expect(agendaPanel.getByRole('button', { name: 'Prologue actions' })).toBeFocused();

    // As the server has it, which a delete sent by mistake would have changed.
    await page.reload();
    await expect(agendaPanel.getByText('keep me around')).toBeVisible();
  });

  test('chair adds an epilogue and Ctrl+Enter submits', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });

    await agendaPanel.getByRole('button', { name: 'Add an agenda epilogue' }).click();
    const textarea = agendaPanel.getByRole('textbox', { name: /agenda epilogue/i });
    await textarea.fill('thanks **everyone**');

    // Ctrl+Enter inside the textarea saves without clicking Save.
    await textarea.press('ControlOrMeta+Enter');

    await expect(agendaPanel.getByText('thanks')).toBeVisible();
    // The bold subword renders as a real <strong>.
    await expect(agendaPanel.locator('strong', { hasText: 'everyone' })).toBeVisible();
  });
});
