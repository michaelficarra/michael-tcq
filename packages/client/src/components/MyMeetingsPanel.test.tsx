import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { MyMeetingSummary } from '@tcq/shared';
import { MyMeetingsPanel } from './MyMeetingsPanel.js';
import { formatFullTimestamp } from '../lib/timeFormat.js';

// Mock useAuth so the panel has a signed-in user without a real AuthProvider.
const signedIn = vi.hoisted(() => ({ accountId: '1' }));
vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({
    user: { provider: 'github', accountId: signedIn.accountId, handle: 'alice', name: 'Alice', organisation: '' },
    mockAuth: false,
    switchUser: async () => {},
  }),
}));

const mockFetch = vi.fn();
beforeEach(() => {
  signedIn.accountId = '1';
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
});

const plenary: MyMeetingSummary = {
  id: 'bright-pine-lake',
  title: 'TC39 112th plenary',
  lastActivity: '2026-04-22T09:00:00.000Z',
  currentConnections: 42,
  status: 'in-progress',
  currentAgendaItemName: '**Iterator helpers** for Stage 4',
  role: 'chair',
};
const editorsCall: MyMeetingSummary = {
  id: 'calm-wave-fox',
  title: 'ECMA-262 editors’ call',
  lastActivity: '2026-04-20T09:00:00.000Z',
  currentConnections: 0,
  status: 'not-started',
  role: 'presenter',
};
// Created without a title, so titled with its ID; nothing is under discussion.
// The caller only joined it, as they did the other untitled meeting.
const untitledLive: MyMeetingSummary = {
  id: 'quiet-river-otter',
  title: 'quiet-river-otter',
  lastActivity: '2026-04-18T09:00:00.000Z',
  currentConnections: 1,
  status: 'not-started',
};
const untitledQuiet: MyMeetingSummary = {
  id: 'slow-dune-hare',
  title: 'slow-dune-hare',
  lastActivity: '2026-04-13T12:00:00.000Z',
  currentConnections: 0,
  status: 'in-progress',
};
const lastPlenary: MyMeetingSummary = {
  id: 'late-night-owl',
  title: 'TC39 111th plenary',
  lastActivity: '2026-02-21T09:00:00.000Z',
  currentConnections: 0,
  status: 'concluded',
};

/** Render the panel with the server reporting `meetings`, in that order. */
function renderPanel(meetings: MyMeetingSummary[] = [plenary, editorsCall, untitledLive, untitledQuiet, lastPlenary]) {
  mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(meetings) });
  return render(
    <MemoryRouter>
      <MyMeetingsPanel />
    </MemoryRouter>,
  );
}

/** The list item for the meeting whose link is named `title`. */
function itemFor(title: string): HTMLElement {
  return screen.getByRole('link', { name: title }).closest('li')!;
}

/** The heading of each list on the page, in order, with the titles of the meetings under it. */
async function findLists(): Promise<[heading: string, titles: string[]][]> {
  return (await screen.findAllByRole('region')).map((list) => [
    within(list).getByRole('heading').textContent,
    within(list)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ]);
}

describe('MyMeetingsPanel', () => {
  it('lists meetings by where each stands: those in progress, then coming up, then concluded', async () => {
    // The server's order, by last activity, has no bearing on that of the lists.
    renderPanel([lastPlenary, editorsCall, plenary]);

    expect(await findLists()).toEqual([
      ['In progress', ['TC39 112th plenary']],
      ['Coming up', ['ECMA-262 editors’ call']],
      ['Concluded', ['TC39 111th plenary']],
    ]);
  });

  it('puts the meetings that people are in first in their list, and otherwise keeps the server’s order', async () => {
    const live = (id: string): MyMeetingSummary => ({ ...untitledLive, id, title: id });
    const quiet = (id: string): MyMeetingSummary => ({ ...live(id), currentConnections: 0 });
    renderPanel([quiet('quiet-1'), live('live-1'), quiet('quiet-2'), live('live-2')]);

    expect(await findLists()).toEqual([['Coming up', ['live-1', 'live-2', 'quiet-1', 'quiet-2']]]);
  });

  it('links each live row to its meeting, and says what is being discussed there', async () => {
    renderPanel();

    const link = await screen.findByRole('link', { name: 'TC39 112th plenary' });
    expect(link).toHaveAttribute('href', '/meeting/bright-pine-lake');
    const row = itemFor('TC39 112th plenary');
    expect(row).toHaveTextContent('Now: Iterator helpers for Stage 4');
    // Rejoin is drawn as a button, but the title link already covers the row.
    expect(within(row).getByText('Rejoin')).toHaveAttribute('aria-hidden', 'true');
  });

  it('says in words that a live meeting is live and how many are connected, with nothing left to hover', async () => {
    renderPanel();

    await screen.findAllByRole('region');
    const many = itemFor('TC39 112th plenary');
    expect(within(many).getByText('Live · 42 connected')).toBeInTheDocument();
    expect(within(itemFor('quiet-river-otter')).getByText('Live · 1 connected')).toBeInTheDocument();
    expect(many.querySelector('[title]')).toBeNull();
  });

  it('leads a live row with its title, with no status marker before it', async () => {
    renderPanel();

    const link = await screen.findByRole('link', { name: 'TC39 112th plenary' });
    // The first element that isn't one of the link's ancestors.
    const first = Array.from(itemFor('TC39 112th plenary').querySelectorAll('*')).find(
      (element) => element === link || !element.contains(link),
    );
    expect(first).toBe(link);
  });

  it('tags a meeting the caller chairs or presents in, and leaves the rest untagged', async () => {
    renderPanel();

    await screen.findAllByRole('region');
    expect(within(itemFor('TC39 112th plenary')).getByText('Chair', { exact: true })).toBeInTheDocument();
    expect(within(itemFor('ECMA-262 editors’ call')).getByText('Presenter', { exact: true })).toBeInTheDocument();
    for (const title of ['quiet-river-otter', 'slow-dune-hare']) {
      expect(within(itemFor(title)).queryByText(/^(Chair|Presenter)$/)).not.toBeInTheDocument();
    }
  });

  it('leaves out the Now line while no agenda item is under discussion', async () => {
    renderPanel();

    await screen.findByRole('link', { name: 'quiet-river-otter' });
    expect(itemFor('quiet-river-otter')).not.toHaveTextContent('Now:');
  });

  it("shows a quiet meeting's ID beneath its title, unless the ID is its title, and when it was last active", async () => {
    renderPanel();

    await screen.findByRole('link', { name: 'ECMA-262 editors’ call' });
    const titled = itemFor('ECMA-262 editors’ call');
    expect(within(titled).getByText('calm-wave-fox')).toBeInTheDocument();
    expect(within(titled).getByTitle(formatFullTimestamp(editorsCall.lastActivity)).tagName).toBe('TIME');
    expect(screen.getByRole('link', { name: 'ECMA-262 editors’ call' })).toHaveAttribute(
      'href',
      '/meeting/calm-wave-fox',
    );

    expect(within(itemFor('slow-dune-hare')).getAllByText('slow-dune-hare')).toHaveLength(1);
  });

  it('offers to rejoin a meeting that nobody is in too, less prominently than a live one', async () => {
    renderPanel();

    await screen.findByRole('link', { name: 'ECMA-262 editors’ call' });
    // Like a live row's, it's drawn as a button that the title's link covers.
    const quietRejoin = within(itemFor('ECMA-262 editors’ call')).getByText('Rejoin');
    expect(quietRejoin).toHaveAttribute('aria-hidden', 'true');
    // Outlined, where a live row's is filled teal.
    expect(quietRejoin).toHaveClass('border');
    expect(quietRejoin).not.toHaveClass('bg-teal-700');
    expect(within(itemFor('TC39 112th plenary')).getByText('Rejoin')).toHaveClass('bg-teal-700');
  });

  it('never says that a concluded meeting is live, even while people are still connected to it', async () => {
    renderPanel([{ ...lastPlenary, currentConnections: 2 }]);

    expect(await findLists()).toEqual([['Concluded', ['TC39 111th plenary']]]);
    const row = itemFor('TC39 111th plenary');
    expect(row).not.toHaveTextContent('Live');
    expect(within(row).getByTitle(formatFullTimestamp(lastPlenary.lastActivity)).tagName).toBe('TIME');
  });

  it('leaves out each list that has no meetings', async () => {
    for (const [meeting, heading] of [
      [plenary, 'In progress'],
      [editorsCall, 'Coming up'],
      [lastPlenary, 'Concluded'],
    ] as const) {
      const { unmount } = renderPanel([meeting]);
      expect(await findLists()).toEqual([[heading, [meeting.title]]]);
      unmount();
    }
  });

  it('never lists the meetings of the user before, however late they arrive', async () => {
    let answerFirst: (response: unknown) => void = () => {};
    mockFetch.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    const tree = () => (
      <MemoryRouter>
        <MyMeetingsPanel />
      </MemoryRouter>
    );
    const { rerender } = render(tree());

    signedIn.accountId = '2';
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([editorsCall]) });
    rerender(tree());
    expect(await screen.findByRole('link', { name: editorsCall.title })).toBeInTheDocument();

    await act(async () => answerFirst({ ok: true, json: () => Promise.resolve([plenary]) }));
    expect(screen.queryByRole('link', { name: plenary.title })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: editorsCall.title })).toBeInTheDocument();
  });

  it('renders nothing for a user with no meetings', async () => {
    const { container } = renderPanel([]);
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/my-meetings', expect.anything()));
    expect(container).toBeEmptyDOMElement();
  });
});
