import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { MyMeetingSummary } from '@tcq/shared';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { ToastProvider } from '../contexts/ToastContext.js';
import { MeetingNotFound } from './MeetingNotFound.js';

// jsdom has no layout, so every row fits in it. Tests of a top bar that
// doesn't say here how many steps it takes to fit; the measuring is covered in
// useStepsToFit.test.tsx, and in a real browser in
// e2e/meetings-and-navigation.spec.ts.
const fit = vi.hoisted(() => ({ steps: 0 }));
vi.mock('../hooks/useStepsToFit.js', () => ({
  useStepsToFit: (maxSteps: number) => [() => {}, Math.min(fit.steps, maxSteps)],
}));

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({
    user: { provider: 'github', accountId: '1', handle: 'alice', name: 'Alice', organisation: '' },
    mockAuth: false,
    switchUser: async () => {},
  }),
}));

/** The meetings the server knows, by ID, and the caller's own. */
let known: Set<string>;
let mine: MyMeetingSummary[];
beforeEach(() => {
  known = new Set(['bright-pine-lake']);
  mine = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/my-meetings'
        ? { ok: true, json: () => Promise.resolve(mine) }
        : known.has(url.replace('/api/meetings/', '').replace('/preview', ''))
          ? { ok: true, status: 200 }
          : { ok: false, status: 404 },
    ),
  );
});
afterEach(() => {
  fit.steps = 0;
  vi.unstubAllGlobals();
});

function renderNotFound(meetingId = 'bright-pine-lke') {
  return render(
    <PreferencesProvider>
      <ToastProvider>
        <MemoryRouter initialEntries={['/not-found']}>
          <Routes>
            <Route path="/not-found" element={<MeetingNotFound meetingId={meetingId} />} />
            <Route path="/meeting/bright-pine-lake" element={<p>The meeting</p>} />
            <Route path="/" element={<p>Home</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </PreferencesProvider>,
  );
}

const joinField = () => screen.getByRole('textbox', { name: 'Meeting link or ID' });

describe('MeetingNotFound', () => {
  it('says which meeting doesn’t exist, and why that may be', () => {
    renderNotFound();
    expect(
      screen.getByRole('heading', { level: 1, name: 'There’s no meeting called “bright-pine-lke”' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Check the link for a typing mistake. Meetings are also deleted some time after their last use.',
      ),
    ).toBeInTheDocument();
  });

  it('joins the meeting once its ID is corrected', async () => {
    renderNotFound();
    expect(joinField()).toHaveValue('bright-pine-lke');
    fireEvent.change(joinField(), { target: { value: 'bright-pine-lake' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findByText('The meeting')).toBeInTheDocument();
  });

  it('says so, and stays, when the corrected ID is wrong too', async () => {
    renderNotFound();
    fireEvent.change(joinField(), { target: { value: 'bright-pin-lake' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(
      await screen.findByText('Couldn’t find that meeting. Check its link or ID for a typing mistake.'),
    ).toBeInTheDocument();
    expect(joinField()).toHaveValue('bright-pin-lake');
  });

  it('lists the user’s own meetings beneath, by where each stands, as the home page does', async () => {
    mine = [
      {
        id: 'quiet-river-otter',
        title: 'TC39 112th plenary',
        lastActivity: '2026-04-22T09:00:00.000Z',
        currentConnections: 3,
        status: 'in-progress',
        currentAgendaItemName: 'Iterator join for Stage 3',
      },
      {
        id: 'calm-wave-fox',
        title: 'Editors’ call',
        lastActivity: '2026-04-20T09:00:00.000Z',
        currentConnections: 0,
        status: 'not-started',
      },
    ];
    renderNotFound();
    const inProgress = await screen.findByRole('region', { name: 'In progress' });
    const comingUp = screen.getByRole('region', { name: 'Coming up' });
    expect(within(inProgress).getByRole('link', { name: 'TC39 112th plenary' })).toBeInTheDocument();
    expect(inProgress).toHaveTextContent('Live · 3 connected');
    expect(within(comingUp).getByRole('link', { name: 'Editors’ call' })).toBeInTheDocument();
    expect(joinField().compareDocumentPosition(inProgress)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('links the logo to the home page', async () => {
    renderNotFound();
    fireEvent.click(screen.getByRole('link', { name: 'TCQ' }));
    expect(await screen.findByText('Home')).toBeInTheDocument();
  });

  it('leaves the user’s name to screen readers where the top bar is short of room', () => {
    const { unmount } = renderNotFound();
    expect(screen.getByText('Alice').closest('.sr-only')).toBeNull();
    unmount();

    fit.steps = 1;
    renderNotFound();
    expect(screen.getByText('Alice').closest('.sr-only')).toBeInTheDocument();
  });
});
