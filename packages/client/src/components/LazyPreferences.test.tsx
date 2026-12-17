/**
 * When the preferences dialog's code loads, and what happens if it can't. Each
 * test starts with nothing loaded, as a page does, so the app is imported anew.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

/** Called as the dialog's code loads. */
const onLoad = vi.fn();

beforeEach(() => {
  vi.resetModules();
  onLoad.mockReset();
  vi.doMock('./PreferencesModal.js', async (importOriginal) => {
    onLoad();
    return importOriginal();
  });
});

afterEach(() => {
  vi.doUnmock('./PreferencesModal.js');
  vi.unstubAllGlobals();
});

/** Show the home page, for whoever `user` is, or the sign-in page if they are nobody. */
async function renderApp(user: object | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/me') return { ok: user !== null, status: user ? 200 : 401, json: async () => user };
      if (url === '/api/my-meetings' || url === '/api/auth/providers') return { ok: true, json: async () => [] };
      // As for a page that has lost its connection.
      throw new TypeError('Failed to fetch');
    }),
  );
  const { default: App } = await import('../App.js');
  await act(async () => render(<App />));
}

/**
 * Wait for the dialog's code to arrive, or fail to. Its `<dialog>` is on the
 * page from then on, closed, where roles can't find it by its name.
 */
async function dialogReady() {
  const dialog = () => document.querySelector('dialog[aria-label="Preferences"]');
  await waitFor(() => expect(dialog()).toBeInTheDocument(), { timeout: 10_000 });
}

const ALICE = { provider: 'github', accountId: 'alice', name: 'Alice' };

describe('the preferences dialog', () => {
  it('is left out of the sign-in page, which can’t open it', async () => {
    await renderApp(null);
    expect(await screen.findByText('TCQ')).toBeInTheDocument();
    expect(onLoad).not.toHaveBeenCalled();
  });

  it('is ready before anyone opens it, as they may have lost their connection by then', async () => {
    await renderApp(ALICE);
    await dialogReady();

    fireEvent.keyDown(document.body, { key: ',' });
    const dialog = screen.getByRole('dialog', { name: 'Preferences' });
    expect(within(dialog).getByLabelText('Theme')).toBeInTheDocument();
  });

  it('says so if it couldn’t be loaded, and leaves the page as it is', async () => {
    onLoad.mockImplementation(() => {
      throw new Error('missing');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderApp(ALICE);
    expect(await screen.findByRole('textbox', { name: 'Meeting link or ID' })).toBeInTheDocument();
    await dialogReady();

    fireEvent.keyDown(document.body, { key: ',' });
    const dialog = screen.getByRole('dialog', { name: 'Preferences' });
    expect(dialog).toHaveTextContent('Couldn’t load your preferences.');
    expect(screen.getByRole('textbox', { name: 'Meeting link or ID', hidden: true })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).not.toBeInTheDocument();
  });
});
