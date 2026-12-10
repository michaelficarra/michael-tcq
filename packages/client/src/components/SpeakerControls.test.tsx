import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import type { MeetingState, User } from '@tcq/shared';
import { SpeakerControls } from './SpeakerControls.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { AuthProvider } from '../contexts/AuthContext.js';
import { makeMeeting as buildMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { __resetSavedTopicsCacheForTests } from '../hooks/useSavedTopics.js';

// jsdom has no layout, so every row fits in it. Tests of a row that doesn't
// say here how many steps it takes to fit; the measuring is covered in
// useStepsToFit.test.tsx, and in a real browser in e2e/queue.spec.ts.
const fit = vi.hoisted(() => ({ steps: 0 }));
vi.mock('../hooks/useStepsToFit.js', () => ({
  useStepsToFit: (maxSteps: number) => [() => {}, Math.min(fit.steps, maxSteps)],
}));

const testUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

/**
 * Meetings here default to being under way — with no agenda item current,
 * Point of Order is the only addable type and every other control is disabled,
 * which is its own rule (covered in the "no current agenda item" describe at
 * the bottom) rather than what most of these tests are about.
 */
function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting({ ...overrides, current: { ...RUNNING_CURRENT, ...overrides?.current } });
}

function renderControls(meeting: MeetingState, onAddEntry = vi.fn(), onSavedTopic = vi.fn()) {
  return {
    onAddEntry,
    onSavedTopic,
    ...render(
      <TestMeetingProvider meeting={meeting} user={testUser}>
        <PreferencesProvider>
          <SpeakerControls onAddEntry={onAddEntry} onSavedTopic={onSavedTopic} />
        </PreferencesProvider>
      </TestMeetingProvider>,
    ),
  };
}

/**
 * Expect the row to give `reason` in place of New Topic, Reply, and
 * Clarifying Question, leaving Saved and Point of Order beside it.
 */
function expectBlocked(reason: string) {
  const group = screen.getByRole('group', { name: 'Queue entry types' });
  expect(within(group).getByText(/You can still raise a Point of Order/)).toHaveTextContent(
    `${reason}. You can still raise a Point of Order.`,
  );
  expect(
    within(group)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent),
  ).toEqual(['Saved topics', expect.stringMatching(/^Point of Order/)]);
}

beforeEach(() => {
  // Each test gets a clean saved-topics cache so a previous test's
  // mutations don't leak into the next.
  localStorage.clear();
  __resetSavedTopicsCacheForTests();
});

describe('SpeakerControls', () => {
  it('renders New Topic, Clarifying Question, and Point of Order buttons', () => {
    renderControls(makeMeeting());

    expect(screen.getByRole('button', { name: 'New Topic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clarifying Question' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeInTheDocument();
  });

  it('disables the Reply button, with the reason, when there is no current topic', () => {
    // Reply keeps its place in the row so the buttons after it don't shift
    // as topics come and go.
    renderControls(makeMeeting());
    const reply = screen.getByRole('button', { name: 'Reply' });
    expect(reply).toBeDisabled();
    expect(reply).toHaveAttribute('title', 'No active topic to reply to');
  });

  it('enables the Reply button when there is a current topic, naming the topic in its tooltip', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': testUser },
      current: {
        topicSpeakers: [],
        topic: {
          speakerId: 'ct-1',
          userId: 'github:alice',
          topic: 'An **active** topic',
          startTime: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    const { onAddEntry } = renderControls(meeting);
    const reply = screen.getByRole('button', { name: 'Reply' });
    expect(reply).toBeEnabled();
    // The tooltip repeats the topic as plain text, not its Markdown source.
    expect(reply).toHaveAttribute('title', 'Reply to: An active topic');
    fireEvent.click(reply);
    expect(onAddEntry).toHaveBeenCalledWith('reply');
  });

  it('orders the buttons by how often they are used, with Point of Order last', () => {
    renderControls(makeMeeting());
    const group = screen.getByRole('group', { name: 'Queue entry types' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['New Topic', 'Reply', 'Clarifying Question', 'Saved topics', 'Point of Order']);
  });

  it('labels the saved-topics button "Saved"', () => {
    renderControls(makeMeeting());
    expect(screen.getByRole('button', { name: 'Saved topics' })).toHaveTextContent('Saved');
  });

  it('calls onAddEntry with the type on click', () => {
    const { onAddEntry } = renderControls(makeMeeting());

    fireEvent.click(screen.getByRole('button', { name: 'Clarifying Question' }));
    expect(onAddEntry).toHaveBeenCalledWith('question');
  });

  it('calls onAddEntry with topic type for New Topic', () => {
    const { onAddEntry } = renderControls(makeMeeting());

    fireEvent.click(screen.getByRole('button', { name: 'New Topic' }));
    expect(onAddEntry).toHaveBeenCalledWith('topic');
  });

  it('has an accessible group label', () => {
    renderControls(makeMeeting());
    expect(screen.getByRole('group', { name: 'Queue entry types' })).toBeInTheDocument();
  });

  it('says the queue is closed to a non-chair in place of the entry types, beside Saved and Point of Order', () => {
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    renderControls(meeting);

    expectBlocked('The queue is closed');
    // Point of Order is always permitted — procedural interruptions bypass the closed-queue gate.
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });

  it('keeps the entry types for a chair while the queue is closed', () => {
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true }, chairIds: ['github:alice'] });
    renderControls(meeting);

    expect(screen.getByRole('button', { name: 'New Topic' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clarifying Question' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
    expect(screen.queryByText(/You can still raise a Point of Order/)).not.toBeInTheDocument();
  });

  it('renders the saved-topics trigger button alongside the entry-type buttons', () => {
    renderControls(makeMeeting());
    expect(screen.getByRole('button', { name: 'Saved topics' })).toBeInTheDocument();
  });

  it('keeps the saved-topics button enabled when queue is closed (per-item gating handles it)', () => {
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    renderControls(meeting);
    // The button only opens the menu; Point of Order saved topics and the
    // Edit link must stay reachable even when the queue is closed.
    expect(screen.getByRole('button', { name: 'Saved topics' })).toBeEnabled();
  });

  // -- No current agenda item: Point of Order only (issue #54) --
  //
  // `buildMeeting` (rather than the local `makeMeeting`) is used here so the
  // fixture keeps its pre-start `current`.

  it('says the meeting has not started in place of the entry types', () => {
    // Queue explicitly open, so this can only be the no-agenda-item rule.
    renderControls(buildMeeting({ queue: { entries: {}, orderedIds: [], closed: false } }));

    expectBlocked('The meeting has not started');
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });

  it('says so to a chair too — unlike the closed-queue rule', () => {
    // Queue closed too, so this also pins which reason wins.
    renderControls(buildMeeting({ chairIds: ['github:alice'], queue: { entries: {}, orderedIds: [], closed: true } }));

    expectBlocked('The meeting has not started');
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });

  it('says the meeting has concluded in place of the entry types', () => {
    // Past-final: `startedAt` set, no agenda item current.
    renderControls(buildMeeting({ current: { topicSpeakers: [], startedAt: '2026-01-01T00:00:00.000Z' } }));

    expectBlocked('The meeting has concluded');
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });
});

describe('SpeakerControls — key hints', () => {
  it("shows each button's shortcut key while shortcuts are enabled", () => {
    renderControls(makeMeeting());
    for (const [name, key] of [
      ['New Topic', 'n'],
      ['Reply', 'r'],
      ['Clarifying Question', 'c'],
      ['Point of Order', 'p'],
    ]) {
      // The hint is decoration: the button's name stays its label alone.
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-keyshortcuts', key);
      expect(button.querySelector('kbd')).toHaveTextContent(key.toUpperCase());
    }
  });

  it('shows no key hints while shortcuts are disabled', () => {
    localStorage.setItem('tcq-keyboard-shortcuts-enabled', 'false');
    renderControls(makeMeeting());
    expect(screen.getByRole('button', { name: 'New Topic' })).not.toHaveAttribute('aria-keyshortcuts');
    expect(screen.getByRole('group', { name: 'Queue entry types' }).querySelector('kbd')).toBeNull();
  });
});

// ----- Saved topics dropdown -----
//
// These tests wrap the component in a real AuthProvider so `useSavedTopics`
// can key by the user's canonical key. /api/me is stubbed so the provider
// resolves without network. Each render awaits an act() tick so the
// AuthProvider's initial fetch settles before the dropdown reads its
// (now-seeded) list.

function stubMe(username = 'alice'): void {
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url) === '/api/me') {
      return {
        ok: true,
        json: async () => ({
          provider: 'github',
          accountId: username.toLowerCase(),
          handle: username,
          name: username,
          organisation: '',
          avatarUrl: `https://github.com/${username.toLowerCase()}.png?size=80`,
        }),
      } as Response;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;
}

async function renderControlsWithAuth(meeting: MeetingState, onAddEntry = vi.fn(), onSavedTopic = vi.fn()) {
  const result = render(
    <AuthProvider>
      <TestMeetingProvider meeting={meeting} user={testUser}>
        <PreferencesProvider>
          <SpeakerControls onAddEntry={onAddEntry} onSavedTopic={onSavedTopic} />
        </PreferencesProvider>
      </TestMeetingProvider>
    </AuthProvider>,
  );
  // Flush AuthProvider's initial /api/me fetch.
  await act(async () => {});
  return { onAddEntry, onSavedTopic, ...result };
}

describe('SpeakerControls — saved topics dropdown', () => {
  it('opens the dropdown with the seeded default topic on first click', async () => {
    stubMe();
    await renderControlsWithAuth(makeMeeting());
    const trigger = screen.getByRole('button', { name: 'Saved topics' });

    // Dropdown is closed initially.
    expect(screen.queryByRole('menu', { name: 'Saved topics' })).not.toBeInTheDocument();

    fireEvent.click(trigger);

    const menu = screen.getByRole('menu', { name: 'Saved topics' });
    expect(menu).toBeInTheDocument();
    // The default seed should be present, its marker shown as a pill.
    expect(screen.getByRole('menuitem', { name: 'EOM 👍 I support this.' })).toBeInTheDocument();
    // The "Edit…" entry always appears.
    expect(screen.getByRole('menuitem', { name: /Edit saved topics/ })).toBeInTheDocument();
  });

  it('shows an EOM saved topic as a pill followed by the text without its marker', async () => {
    stubMe();
    await renderControlsWithAuth(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    const item = screen.getByRole('menuitem', { name: 'EOM 👍 I support this.' });
    const pill = within(item).getByTitle(/end of message/i);
    const text = within(item).getByText('👍 I support this.');
    expect(pill.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('calls onSavedTopic with the selected text and closes the menu', async () => {
    stubMe();
    const { onSavedTopic } = await renderControlsWithAuth(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    fireEvent.click(screen.getByRole('menuitem', { name: 'EOM 👍 I support this.' }));

    // The seeded default carries the New Topic priority, and is posted with
    // its marker for the server to recognise.
    expect(onSavedTopic).toHaveBeenCalledWith('👍 I support this. (EOM)', 'topic');
    // Selecting closes the dropdown.
    expect(screen.queryByRole('menu', { name: 'Saved topics' })).not.toBeInTheDocument();
  });

  it('disables a Reply-typed saved topic when there is no active topic', async () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([{ id: 'r', text: 'Good point', type: 'reply' }]),
    );
    stubMe();
    const { onSavedTopic } = await renderControlsWithAuth(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    const item = screen.getByRole('menuitem', { name: /Good point/ });
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute('title', 'No active topic to reply to');

    // Clicking the disabled item does nothing.
    fireEvent.click(item);
    expect(onSavedTopic).not.toHaveBeenCalled();
  });

  it('enables a Reply-typed saved topic when a topic is active', async () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([{ id: 'r', text: 'Good point', type: 'reply' }]),
    );
    stubMe();
    const meeting = makeMeeting({
      users: { 'github:alice': testUser },
      current: {
        topicSpeakers: [],
        topic: {
          speakerId: 'ct-1',
          userId: 'github:alice',
          topic: 'Active topic',
          startTime: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    const { onSavedTopic } = await renderControlsWithAuth(meeting);
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    const item = screen.getByRole('menuitem', { name: /Good point/ });
    expect(item).toBeEnabled();
    fireEvent.click(item);
    expect(onSavedTopic).toHaveBeenCalledWith('Good point', 'reply');
  });

  it('when the queue is closed for a non-chair, disables non-Point-of-Order saved topics', async () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([
        { id: 't', text: 'A new topic', type: 'topic' },
        { id: 'p', text: 'Out of order!', type: 'point-of-order' },
      ]),
    );
    stubMe();
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    await renderControlsWithAuth(meeting);
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    const topicItem = screen.getByRole('menuitem', { name: /A new topic/ });
    expect(topicItem).toBeDisabled();
    expect(topicItem).toHaveAttribute('title', 'The queue is closed');
    // Point of Order bypasses the closed-queue gate.
    expect(screen.getByRole('menuitem', { name: /Out of order!/ })).toBeEnabled();
  });

  it('when no agenda item is current, disables non-Point-of-Order saved topics', async () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([
        { id: 't', text: 'A new topic', type: 'topic' },
        { id: 'p', text: 'Out of order!', type: 'point-of-order' },
      ]),
    );
    stubMe();
    // Chair, with the queue explicitly open — neither exempts this rule.
    await renderControlsWithAuth(
      buildMeeting({ chairIds: ['github:alice'], queue: { entries: {}, orderedIds: [], closed: false } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    const topicItem = screen.getByRole('menuitem', { name: /A new topic/ });
    expect(topicItem).toBeDisabled();
    expect(topicItem).toHaveAttribute('title', 'The meeting has not started');
    expect(screen.getByRole('menuitem', { name: /Out of order!/ })).toBeEnabled();
  });

  it('renders the empty-state message when the user has deleted every entry', async () => {
    // Pre-seed an empty list so the hook doesn't add the default back.
    localStorage.setItem('tcq:saved-topics:github:alice', JSON.stringify([]));
    stubMe();
    await renderControlsWithAuth(makeMeeting());

    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    expect(screen.getByText(/No saved topics yet/)).toBeInTheDocument();
    // The Edit entry is still available so the user can recover.
    expect(screen.getByRole('menuitem', { name: /Edit saved topics/ })).toBeInTheDocument();
  });

  it('clicking Edit saved topics focuses the dropdown button, for the modal to return focus to', async () => {
    stubMe();
    await renderControlsWithAuth(makeMeeting());
    const trigger = screen.getByRole('button', { name: 'Saved topics' });
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('menuitem', { name: /Edit saved topics/ }));

    expect(trigger).toHaveFocus();
  });

  // Esc and outside-click dismissal now come from the native `popover="auto"`
  // element, which jsdom doesn't implement — that coverage lives in the
  // Playwright e2e suite (saved-topics.spec.ts) where a real browser drives
  // the platform light dismiss.
});

// ----- Short of room on a wider screen -----

describe('SpeakerControls — shortened to fit', () => {
  afterEach(() => {
    fit.steps = 0;
  });

  /** What each button shows, as its label and its key, after `steps` steps. */
  function rowAfter(steps: number, meeting = makeMeeting()) {
    fit.steps = steps;
    const { unmount } = renderControls(meeting);
    const group = screen.getByRole('group', { name: 'Queue entry types' });
    const shown = within(group)
      .getAllByRole('button')
      .map((button) => {
        const key = button.querySelector('kbd')?.textContent ?? '';
        const label = button.textContent.slice(0, button.textContent.length - key.length);
        return [label || '(icon)', key].filter(Boolean).join(' ');
      });
    unmount();
    return shown;
  }

  it('shortens one thing at a time, Point of Order’s label last', () => {
    expect(rowAfter(0)).toEqual(['New Topic N', 'Reply R', 'Clarifying Question C', 'Saved', 'Point of Order P']);
    expect(rowAfter(1)).toEqual(['New Topic N', 'Reply R', 'Clarifying Question C', '(icon)', 'Point of Order P']);
    expect(rowAfter(2)).toEqual(['New Topic N', 'Reply R', 'Question C', '(icon)', 'Point of Order P']);
    expect(rowAfter(3)).toEqual(['Topic N', 'Reply R', 'Question C', '(icon)', 'Point of Order P']);
    expect(rowAfter(4)).toEqual(['Topic', 'Reply', 'Question', '(icon)', 'Point of Order']);
    expect(rowAfter(5)).toEqual(['Topic', 'Reply', 'Question', '(icon)', '(icon)']);
  });

  it('keeps every button’s name, and names the icon-only ones on hover', () => {
    fit.steps = 5;
    renderControls(makeMeeting());
    for (const name of ['New Topic', 'Reply', 'Clarifying Question', 'Saved topics', 'Point of Order']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Saved topics' })).toHaveAttribute('title', 'Saved topics');
    expect(screen.getByRole('button', { name: 'Point of Order' })).toHaveAttribute('title', 'Point of Order');
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveAttribute('aria-keyshortcuts', 'n');
  });

  it('wraps the notice only once the buttons beside it are as short as they get', () => {
    const closed = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    const notice = () => screen.getByText(/You can still raise a Point of Order/).closest('p')!;

    fit.steps = 4;
    const { unmount } = renderControls(closed);
    expect(notice()).toHaveClass('whitespace-nowrap');
    unmount();

    fit.steps = 5;
    renderControls(closed);
    expect(notice()).not.toHaveClass('whitespace-nowrap');
  });
});

// ----- Compact, in a phone's single row -----

function renderCompact(meeting: MeetingState, onAddEntry = vi.fn()) {
  return {
    onAddEntry,
    ...render(
      <TestMeetingProvider meeting={meeting} user={testUser}>
        <PreferencesProvider>
          <SpeakerControls onAddEntry={onAddEntry} onSavedTopic={vi.fn()} compact />
        </PreferencesProvider>
      </TestMeetingProvider>,
    ),
  };
}

describe('SpeakerControls — compact', () => {
  it('keeps the group, its buttons’ names, and their order', () => {
    renderCompact(makeMeeting());
    const group = screen.getByRole('group', { name: 'Queue entry types' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['New Topic', 'Reply', 'Clarifying Question', 'Saved topics', 'Point of Order']);
  });

  it('shortens the entry types’ labels to words within their names', () => {
    renderCompact(makeMeeting());
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveTextContent(/^Topic$/);
    expect(screen.getByRole('button', { name: 'Reply' })).toHaveTextContent(/^Reply$/);
    expect(screen.getByRole('button', { name: 'Clarifying Question' })).toHaveTextContent(/^Question$/);
  });

  it('shows Saved and Point of Order as icons, named by their tooltips', () => {
    renderCompact(makeMeeting());
    for (const name of ['Saved topics', 'Point of Order']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveTextContent(/^$/);
      expect(button).toHaveAttribute('title', name);
    }
  });

  it('shows no key hints, though the keys still work', () => {
    renderCompact(makeMeeting());
    const group = screen.getByRole('group', { name: 'Queue entry types' });
    expect(group.querySelector('kbd')).toBeNull();
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveAttribute('aria-keyshortcuts', 'n');
  });

  it('adds an entry on click', () => {
    const { onAddEntry } = renderCompact(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Clarifying Question' }));
    expect(onAddEntry).toHaveBeenCalledWith('question');
  });

  it('disables what can’t be added, with the reason, as the full row does', () => {
    renderCompact(makeMeeting());
    const reply = screen.getByRole('button', { name: 'Reply' });
    expect(reply).toBeDisabled();
    expect(reply).toHaveAttribute('title', 'No active topic to reply to');
  });

  it('says why the queue can’t be joined in place of the entry types, as the full row does', () => {
    renderCompact(makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } }));
    expectBlocked('The queue is closed');
    expect(screen.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });
});
