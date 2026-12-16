import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MAX_MEETING_TITLE_LENGTH, type MeetingPreview } from '@tcq/shared';
import { AuthProvider } from './contexts/AuthContext.js';
import { PreferencesProvider } from './contexts/PreferencesContext.js';
import { ToastProvider } from './contexts/ToastContext.js';
import { LoginPage } from './pages/LoginPage.js';
import { HomePage } from './pages/HomePage.js';
import App from './App.js';
import { expectExplained, expectUnavailable } from './test/availability.js';

// Mock fetch globally for these tests. URL-routed rather than FIFO so the
// HomePage's background `<MyMeetingsPanel/>` fetch can't accidentally consume
// a response queued for the user-driven action a test is about to drive.
const mockResponses = new Map<string, unknown[]>();
const mockFetch = vi.fn(async (url: string, _init?: unknown) => {
  const queue = mockResponses.get(url);
  if (queue && queue.length > 0) return queue.shift();
  // Default: no meetings for the home page's meeting lists, so they stay
  // hidden in tests that don't care; everything else explicitly opts in.
  if (url === '/api/my-meetings') return { ok: true, json: () => Promise.resolve([]) };
  return undefined;
});

function queueResponse(url: string, response: unknown) {
  let queue = mockResponses.get(url);
  if (!queue) {
    queue = [];
    mockResponses.set(url, queue);
  }
  queue.push(response);
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockClear();
  mockResponses.clear();
});

// Mock useNavigate, cleared before each test like fetch.
const mockNavigate = vi.fn();
beforeEach(() => mockNavigate.mockClear());
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

function renderHomePage() {
  // Simulate an authenticated user for HomePage tests. /api/my-meetings is
  // covered by the URL-routed default ([]).
  queueResponse('/api/me', {
    ok: true,
    json: () =>
      Promise.resolve({
        provider: 'github',
        accountId: 'alice',
        handle: 'alice',
        name: 'Alice',
        organisation: 'ACME',
        avatarUrl: 'https://github.com/alice.png?size=80',
      }),
  });

  return render(
    <PreferencesProvider>
      <ToastProvider>
        <MemoryRouter>
          <AuthProvider>
            <HomePage />
          </AuthProvider>
        </MemoryRouter>
      </ToastProvider>
    </PreferencesProvider>,
  );
}

describe('App', () => {
  it('shows the page at its address as soon as the sign-in check answers', async () => {
    let answerSignIn!: () => void;
    queueResponse(
      '/api/me',
      new Promise((resolve) => {
        answerSignIn = () =>
          resolve({ ok: true, json: () => Promise.resolve({ provider: 'github', accountId: 'alice', name: 'Alice' }) });
      }),
    );
    render(<App />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();

    // The page's code loads alongside the check, which takes longer.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // In a browser, React keeps a loading screen that Suspense shows for at
    // least 300 ms. Here it takes it down at once, so watch for it.
    const shown: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) for (const node of addedNodes) shown.push(node.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await act(async () => answerSignIn());
    observer.disconnect();

    expect(screen.getByRole('textbox', { name: 'Meeting link or ID' })).toBeInTheDocument();
    expect(shown.filter((text) => text.includes('Loading…'))).toEqual([]);
  });
});

describe('LoginPage', () => {
  // LoginPage reads useLocation() to attach the current URL to the login
  // link as a returnTo param, so every render needs a Router context.
  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <LoginPage />
      </MemoryRouter>,
    );
  }

  it('renders the TCQ branding', () => {
    renderAt('/');
    expect(screen.getByText('TCQ')).toBeInTheDocument();
  });

  it('sizes its shell to the dynamic viewport and scrolls internally', () => {
    // Regression (#57): the page root used `min-h-screen` (100vh), which on
    // mobile exceeds #root's 100dvh and spills out into a second,
    // document-level scrollbar. The shell must track the *visible* viewport
    // and keep its own scroller so the document never scrolls.
    // jsdom does no layout, so this can only assert the classes; the real
    // no-double-scrollbar behaviour is covered in e2e/auth-and-home.spec.ts.
    const { container } = renderAt('/');

    const shell = container.firstElementChild!;
    expect(shell).toHaveClass('h-dvh');
    expect(shell).not.toHaveClass('min-h-screen');

    // `min-h-0` is what lets the flex child actually shrink below its content
    // size — without it `overflow-y-auto` never engages.
    const main = screen.getByRole('main');
    expect(main).toHaveClass('overflow-y-auto', 'min-h-0');
  });

  it('renders a "Sign in with GitHub" link without returnTo on the root path', async () => {
    // The login page renders a button per configured provider, fetched
    // from /api/auth/providers.
    queueResponse('/api/auth/providers', {
      ok: true,
      json: () => Promise.resolve({ providers: [{ id: 'github', label: 'GitHub' }] }),
    });
    renderAt('/');
    const link = await screen.findByText('Sign in with GitHub');
    expect(link).toBeInTheDocument();
    // No returnTo param: "/" is already the default post-login redirect.
    expect(link.closest('a')).toHaveAttribute('href', '/auth/github');
  });

  it('includes a returnTo param when rendered at a non-root deep link', async () => {
    queueResponse('/api/auth/providers', {
      ok: true,
      json: () => Promise.resolve({ providers: [{ id: 'github', label: 'GitHub' }] }),
    });
    renderAt('/meeting/foo');
    const link = await screen.findByText('Sign in with GitHub');
    expect(link.closest('a')).toHaveAttribute('href', '/auth/github?returnTo=%2Fmeeting%2Ffoo');
  });

  it('renders a branded, logo-bearing button per configured provider', async () => {
    // All four providers enabled — the page renders one button each, in
    // provider order (GitHub → ORCID → Google → Microsoft), each linking to its
    // own /auth/:id route and carrying its brand colour + an inline SVG logo.
    queueResponse('/api/auth/providers', {
      ok: true,
      json: () =>
        Promise.resolve({
          providers: [
            { id: 'github', label: 'GitHub' },
            { id: 'orcid', label: 'ORCID' },
            { id: 'google', label: 'Google' },
            { id: 'microsoft', label: 'Microsoft' },
          ],
        }),
    });
    renderAt('/');

    const githubLink = (await screen.findByText('Sign in with GitHub')).closest('a');
    const orcidLink = screen.getByText('Sign in with ORCID').closest('a');
    // Every provider button reads "Sign in with {label}" — GitHub and ORCID via
    // the default template, Google and Microsoft via their mandated `text`
    // override (whose copy happens to match the default).
    const googleLink = screen.getByText('Sign in with Google').closest('a');
    const microsoftLink = screen.getByText('Sign in with Microsoft').closest('a');

    expect(githubLink).toHaveAttribute('href', '/auth/github');
    expect(orcidLink).toHaveAttribute('href', '/auth/orcid');
    expect(googleLink).toHaveAttribute('href', '/auth/google');
    expect(microsoftLink).toHaveAttribute('href', '/auth/microsoft');

    // Each uses its official brand colour (GitHub charcoal, ORCID green; Google
    // and Microsoft both use a white variant). All four carry a grey border for
    // a consistent edge — Google keeps its mandated #747775, the rest #8c8c8c.
    expect(githubLink).toHaveClass('bg-[#24292f]', 'border-[#8c8c8c]');
    expect(orcidLink).toHaveClass('bg-[#a6ce39]', 'border-[#8c8c8c]');
    expect(googleLink).toHaveClass('bg-white', 'border-[#747775]');
    expect(microsoftLink).toHaveClass('bg-white', 'border-[#8c8c8c]');

    // Each button carries an inline brand SVG mark.
    expect(githubLink?.querySelector('svg')).toBeInTheDocument();
    expect(orcidLink?.querySelector('svg')).toBeInTheDocument();
    expect(googleLink?.querySelector('svg')).toBeInTheDocument();
    expect(microsoftLink?.querySelector('svg')).toBeInTheDocument();
  });

  it('renders the mock pseudo-provider as a distinct dev-mode button', async () => {
    // In dev (mock-auth) mode the providers endpoint returns the `mock`
    // pseudo-provider. The button must read "Enter dev mode" (not "Sign in
    // with …"), use TCQ teal, and carry a caption flagging it as mock auth.
    queueResponse('/api/auth/providers', {
      ok: true,
      json: () => Promise.resolve({ providers: [{ id: 'mock', label: 'Dev Mode' }], mockAuth: true }),
    });
    renderAt('/');

    const link = (await screen.findByText('Enter dev mode')).closest('a');
    expect(link).toHaveAttribute('href', '/auth/mock');
    expect(link).toHaveClass('bg-teal-700');
    // No "Sign in with …" phrasing for the dev button.
    expect(screen.queryByText(/Sign in with/)).not.toBeInTheDocument();
    // The mock-auth caption is shown beneath the button.
    expect(screen.getByText('Mock authentication — no OAuth provider is configured.')).toBeInTheDocument();
  });

  describe("at a meeting's link", () => {
    /** Renders the page at the link to `bright-pine-lake`, whose lookup is answered with `preview`. */
    function renderAtMeeting(preview: unknown) {
      queueResponse('/api/auth/providers', {
        ok: true,
        json: () => Promise.resolve({ providers: [{ id: 'github', label: 'GitHub' }] }),
      });
      queueResponse('/api/meetings/bright-pine-lake/preview', preview);
      return renderAt('/meeting/bright-pine-lake');
    }

    /** A successful lookup. */
    const found = (preview: MeetingPreview) => ({ ok: true, status: 200, json: () => Promise.resolve(preview) });

    it('names the meeting, and says how many are connected to it, as its own page does', async () => {
      renderAtMeeting(found({ title: 'TC39 112th plenary', liveConnections: 12 }));
      expect(await screen.findByRole('heading', { level: 1, name: 'TC39 112th plenary' })).toBeInTheDocument();
      expect(screen.getByText('Sign in to join')).toBeInTheDocument();
      expect(screen.getByText('Live')).toBeInTheDocument();
      expect(screen.getByText('(12)')).toBeInTheDocument();
      // The visitor isn't connected, so the tooltip doesn't claim it.
      expect(screen.getByTitle('12 active participant connections')).toBeInTheDocument();
      expect(screen.queryByText('Welcome to TCQ')).not.toBeInTheDocument();
      // Signing in goes on to the meeting.
      expect((await screen.findByText('Sign in with GitHub')).closest('a')).toHaveAttribute(
        'href',
        '/auth/github?returnTo=%2Fmeeting%2Fbright-pine-lake',
      );
    });

    it('gives only the title of a meeting that is not live', async () => {
      renderAtMeeting(found({ title: 'TC39 112th plenary' }));
      expect(await screen.findByRole('heading', { name: 'TC39 112th plenary' })).toBeInTheDocument();
      expect(screen.queryByText('Live')).not.toBeInTheDocument();
    });

    it('says before signing in that the link leads to no meeting', async () => {
      renderAtMeeting({ ok: false, status: 404 });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'There’s no meeting called “bright-pine-lake”' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Check the link for a typing mistake, or sign in to find your meetings.'),
      ).toBeInTheDocument();
      expect(await screen.findByText('Sign in with GitHub')).toBeInTheDocument();
    });

    it('falls back to the usual welcome when the lookup is refused or fails', async () => {
      const { unmount } = renderAtMeeting({ ok: false, status: 429 });
      expect(await screen.findByText('Welcome to TCQ')).toBeInTheDocument();
      unmount();

      renderAtMeeting(Promise.reject(new TypeError('Failed to fetch')));
      expect(await screen.findByText('Welcome to TCQ')).toBeInTheDocument();
      expect(await screen.findByText('Sign in with GitHub')).toBeInTheDocument();
    });

    it('offers to sign in before it knows which meeting the link leads to', async () => {
      let answer!: (response: unknown) => void;
      renderAtMeeting(new Promise((resolve) => (answer = resolve)));
      expect(await screen.findByText('Sign in with GitHub')).toBeInTheDocument();
      expect(screen.getByText('Sign in to join')).toBeInTheDocument();
      expect(screen.getByText('Loading the meeting’s name…')).toBeInTheDocument();
      expect(screen.queryByText('Welcome to TCQ')).not.toBeInTheDocument();

      await act(async () => answer(found({ title: 'TC39 112th plenary' })));
      expect(screen.getByRole('heading', { name: 'TC39 112th plenary' })).toBeInTheDocument();
      expect(screen.queryByText('Loading the meeting’s name…')).not.toBeInTheDocument();
      expect(screen.getByText('Sign in with GitHub')).toBeInTheDocument();
    });

    it('looks up no meeting anywhere else', async () => {
      renderAt('/');
      expect(await screen.findByText('Welcome to TCQ')).toBeInTheDocument();
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/providers']);
    });
  });
});

describe('HomePage', () => {
  /** Opens the Create meeting popover once the signed-in user, who will chair the meeting, has loaded, and returns it. */
  async function openNewMeeting() {
    await screen.findByText('Alice');
    fireEvent.click(await screen.findByRole('button', { name: 'Create meeting' }));
    return screen.getByRole('dialog', { name: 'Create meeting' });
  }

  /** The popover's submit button. */
  const createMeetingButton = () =>
    within(screen.getByRole('dialog', { name: 'Create meeting' })).getByRole('button', { name: 'Create meeting' });

  it('joins or creates a meeting from one row, without cards', async () => {
    renderHomePage();
    const newMeeting = await screen.findByRole('button', { name: 'Create meeting' });
    expect(screen.getByRole('textbox', { name: 'Meeting link or ID' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join' })).toBeInTheDocument();
    expect(newMeeting).toHaveAttribute('aria-haspopup', 'dialog');
    expect(newMeeting).toHaveAttribute('aria-expanded', 'false');
    // The title is asked for only once Create meeting is pressed.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Title/)).not.toBeInTheDocument();
  });

  // -- Join --

  it('has a field for a meeting link or ID, and a Join button', async () => {
    renderHomePage();
    await waitFor(() => {
      expect(screen.getByLabelText('Meeting link or ID')).toBeInTheDocument();
    });
    const input = screen.getByLabelText('Meeting link or ID');
    expect(input).toHaveAttribute('placeholder', 'Paste a meeting link or ID');
    // No form-history dropdown, which would cover the buttons beside it.
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(screen.getByRole('button', { name: 'Join' })).toBeInTheDocument();
  });

  it('navigates to the meeting page on successful join', async () => {
    renderHomePage();
    await waitFor(() => {
      expect(screen.getByLabelText('Meeting link or ID')).toBeInTheDocument();
    });

    // Mock the meeting lookup
    queueResponse('/api/meetings/bright-pine-lake/preview', { ok: true, json: () => Promise.resolve({}) });

    fireEvent.change(screen.getByLabelText('Meeting link or ID'), {
      target: { value: 'bright-pine-lake' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/meeting/bright-pine-lake');
    });
  });

  it('joins the meeting a pasted link points to', async () => {
    renderHomePage();
    await waitFor(() => {
      expect(screen.getByLabelText('Meeting link or ID')).toBeInTheDocument();
    });

    queueResponse('/api/meetings/bright-pine-lake/preview', { ok: true, json: () => Promise.resolve({}) });

    fireEvent.change(screen.getByLabelText('Meeting link or ID'), {
      target: { value: ' https://tcq.example.com/meeting/bright-pine-lake#agenda ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/meeting/bright-pine-lake');
    });
  });

  it('shows an error when meeting is not found', async () => {
    renderHomePage();
    await waitFor(() => {
      expect(screen.getByLabelText('Meeting link or ID')).toBeInTheDocument();
    });

    queueResponse('/api/meetings/no-such-meeting/preview', { ok: false, status: 404 });

    fireEvent.change(screen.getByLabelText('Meeting link or ID'), {
      target: { value: 'no-such-meeting' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));

    await waitFor(() => {
      expect(
        screen.getByText('Couldn’t find that meeting. Check its link or ID for a typing mistake.'),
      ).toBeInTheDocument();
    });
  });

  // -- Create meeting --

  it('opens a popover asking for an optional title, focused', async () => {
    renderHomePage();
    const dialog = await openNewMeeting();
    expect(screen.getByRole('button', { name: 'Create meeting', expanded: true })).toBeInTheDocument();

    const titleInput = screen.getByLabelText(/Title/);
    expect(dialog).toContainElement(titleInput);
    expect(titleInput).toHaveFocus();
    expect(titleInput).toHaveAttribute('maxLength', String(MAX_MEETING_TITLE_LENGTH));
    // No form-history dropdown, which would cover the buttons below.
    expect(titleInput).toHaveAttribute('autocomplete', 'off');
    expect(titleInput).toHaveAccessibleDescription('You’ll be its first chair, and can rename it later.');
  });

  it('creates a meeting with the current user as chair and navigates to it', async () => {
    renderHomePage();
    await openNewMeeting();

    queueResponse('/api/meetings', {
      ok: true,
      json: () => Promise.resolve({ id: 'calm-wave-fox' }),
    });

    fireEvent.click(createMeetingButton());

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ provider: 'github', accountId: 'alice' }] }),
      });
      expect(mockNavigate).toHaveBeenCalledWith('/meeting/calm-wave-fox#agenda');
    });
  });

  it('sends the meeting title, trimmed, when one is entered', async () => {
    renderHomePage();
    await openNewMeeting();

    queueResponse('/api/meetings', {
      ok: true,
      json: () => Promise.resolve({ id: 'calm-wave-fox' }),
    });

    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: '  TC39 plenary ' } });
    fireEvent.click(createMeetingButton());

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ provider: 'github', accountId: 'alice' }], title: 'TC39 plenary' }),
      });
    });
  });

  it('creates the meeting when the title field submits its form, as Enter does', async () => {
    renderHomePage();
    await openNewMeeting();

    queueResponse('/api/meetings', {
      ok: true,
      json: () => Promise.resolve({ id: 'calm-wave-fox' }),
    });

    const titleInput = screen.getByLabelText<HTMLInputElement>(/Title/);
    fireEvent.change(titleInput, { target: { value: 'TC39 plenary' } });
    fireEvent.submit(titleInput.form!);

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/meeting/calm-wave-fox#agenda');
    });
  });

  it('creates 1 meeting however often its button is pressed, and says so', async () => {
    renderHomePage();
    await openNewMeeting();
    // The request isn't answered.
    queueResponse('/api/meetings', new Promise(() => {}));

    fireEvent.click(createMeetingButton());
    const creating = await screen.findByRole('button', { name: 'Creating…' });
    expectUnavailable(creating, 'Your meeting is being created.');
    fireEvent.click(creating);
    expectExplained('Your meeting is being created.');
    expect(mockFetch.mock.calls.filter(([url]) => url === '/api/meetings')).toHaveLength(1);
  });

  it('closes on Cancel and returns focus to Create meeting', async () => {
    renderHomePage();
    await openNewMeeting();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const newMeeting = screen.getByRole('button', { name: 'Create meeting' });
    expect(newMeeting).toHaveFocus();
    expect(newMeeting).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on Esc and returns focus to Create meeting', async () => {
    renderHomePage();
    await openNewMeeting();

    fireEvent.keyDown(screen.getByLabelText(/Title/), { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create meeting' })).toHaveFocus();
  });

  it('closes when Create meeting is pressed again', async () => {
    renderHomePage();
    await openNewMeeting();

    fireEvent.click(screen.getByRole('button', { name: 'Create meeting', expanded: true }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows an error and stays open when meeting creation fails', async () => {
    renderHomePage();
    await openNewMeeting();

    queueResponse('/api/meetings', {
      ok: false,
      json: () => Promise.resolve({ error: 'Something went wrong' }),
    });

    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'TC39 plenary' } });
    fireEvent.click(createMeetingButton());

    await waitFor(() => {
      expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    });
    // Still open, with the title kept, so the user can try again.
    expect(screen.getByRole('dialog', { name: 'Create meeting' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Title/)).toHaveValue('TC39 plenary');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
