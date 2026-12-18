import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { MAX_QUEUE_ENTRIES, MAX_QUEUE_ENTRIES_PER_USER, userKey, type MeetingState, type User } from '@tcq/shared';
import { SpeakerControls } from './SpeakerControls.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { AuthProvider } from '../contexts/AuthContext.js';
import { makeMeeting as buildMeeting, makePoll, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { __resetSavedTopicsCacheForTests } from '../hooks/useSavedTopics.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';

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
 * Meetings here default to being under way, with the viewer a participant.
 * With no agenda item current, a notice and Point of Order are all the row
 * holds, which is a rule with tests of its own.
 */
function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting({ ...overrides, current: { ...RUNNING_CURRENT, ...overrides?.current } });
}

function renderControls(meeting: MeetingState, onAddEntry = vi.fn(), onSavedTopic = vi.fn(), onRequestPoll = vi.fn()) {
  return {
    onAddEntry,
    onSavedTopic,
    onRequestPoll,
    ...render(
      <TestMeetingProvider meeting={meeting} user={testUser}>
        <PreferencesProvider>
          <SpeakerControls
            onAddEntry={onAddEntry}
            onRaisePointOfOrder={vi.fn()}
            onSavedTopic={onSavedTopic}
            onRequestPoll={onRequestPoll}
          />
        </PreferencesProvider>
      </TestMeetingProvider>,
    ),
  };
}

/** Expect the row to hold nothing but a line reading `notice`, and Point of Order, which works. Returns the line. */
function expectOnlyPointOfOrder(notice: string): HTMLElement {
  const group = screen.getByRole('region', { name: 'Queue entry types' });
  const line = group.querySelector('p')!;
  // The whole line, as one notice ends with another.
  expect(line.textContent?.replace(/\s+/g, ' ')).toBe(notice);
  expect(
    within(group)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent),
  ).toEqual(['Point of Order']);
  expectAvailable(within(group).getByRole('button', { name: 'Point of Order' }));
  return line;
}

/** The same, for the notice of a closed queue, whose padlock marks it as somebody's decision. */
function expectClosed() {
  const line = expectOnlyPointOfOrder('The queue is closed. You can still raise a Point of Order.');
  expect(line.querySelector('svg')).toBeInTheDocument();
}

/** The same, for the plain line that stands in the row while no agenda item is current. */
function expectIdle(notice: string) {
  expect(expectOnlyPointOfOrder(notice).querySelector('svg')).not.toBeInTheDocument();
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

  it('can’t reply while there is no current topic, and says what to do instead', () => {
    // Reply keeps its place in the row so the buttons after it don't shift
    // as topics come and go.
    const { onAddEntry } = renderControls(makeMeeting());
    const reply = screen.getByRole('button', { name: 'Reply' });
    const reason =
      'You can reply once a New Topic has been called. For now, add a New Topic or ask a Clarifying Question.';
    expectUnavailable(reply, reason);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(reply);
    expectExplained(reason);
    expect(onAddEntry).not.toHaveBeenCalled();
  });

  it('adds 1 entry for a double click', () => {
    const { onAddEntry } = renderControls(makeMeeting());
    const newTopic = screen.getByRole('button', { name: 'New Topic' });
    // Browsers count the clicks made in quick succession in `detail`.
    fireEvent.click(newTopic, { detail: 1 });
    fireEvent.click(newTopic, { detail: 2 });
    expect(onAddEntry).toHaveBeenCalledOnce();

    fireEvent.click(newTopic, { detail: 1 });
    expect(onAddEntry).toHaveBeenCalledTimes(2);
  });

  describe('at the queue’s limits', () => {
    /** A queue of `count` New Topics, all added by `owner`. */
    const queueOf = (count: number, owner: User) => {
      const ids = Array.from({ length: count }, (_, i) => `q${i}`);
      const entry = { type: 'topic' as const, topic: 'A topic', userId: userKey(owner) };
      return { orderedIds: ids, entries: Object.fromEntries(ids.map((id) => [id, { id, ...entry }])), closed: false };
    };
    const buttons = () => ['New Topic', 'Clarifying Question'];

    it('disables every entry type, with the reason, for a participant with as many entries as they may have', () => {
      renderControls(makeMeeting({ queue: queueOf(MAX_QUEUE_ENTRIES_PER_USER, testUser) }));
      // This isn't in the queue.
      expectAvailable(screen.getByRole('button', { name: 'Point of Order' }));
      for (const name of buttons()) {
        expectUnavailable(
          screen.getByRole('button', { name }),
          `You can have at most ${MAX_QUEUE_ENTRIES_PER_USER} entries in the queue.`,
        );
      }
    });

    // Or Reply would suggest types that can't be added either.
    it('says that the queue is full rather than that there is nothing to reply to', () => {
      renderControls(makeMeeting({ queue: queueOf(MAX_QUEUE_ENTRIES, testUser) }));
      expectUnavailable(
        screen.getByRole('button', { name: 'Reply' }),
        `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.`,
      );
    });

    it('leaves the entry types enabled with 1 entry fewer', () => {
      renderControls(makeMeeting({ queue: queueOf(MAX_QUEUE_ENTRIES_PER_USER - 1, testUser) }));
      for (const name of buttons()) expectAvailable(screen.getByRole('button', { name }));
    });

    it('lets a chair add more than that, until the queue is full', () => {
      const chairing = { chairIds: [userKey(testUser)] };
      const { unmount } = renderControls(
        makeMeeting({ ...chairing, queue: queueOf(MAX_QUEUE_ENTRIES_PER_USER, testUser) }),
      );
      for (const name of buttons()) expectAvailable(screen.getByRole('button', { name }));
      unmount();

      renderControls(makeMeeting({ ...chairing, queue: queueOf(MAX_QUEUE_ENTRIES, testUser) }));
      for (const name of buttons()) {
        expectUnavailable(
          screen.getByRole('button', { name }),
          `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.`,
        );
      }
    });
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
    expectAvailable(reply);
    // The tooltip repeats the topic as plain text, not its Markdown source.
    expect(reply).toHaveAttribute('title', 'Reply to: An active topic');
    fireEvent.click(reply);
    expect(onAddEntry).toHaveBeenCalledWith('reply');
  });

  it('doesn’t take the placeholder of a topic that is still being written for what Reply replies to', () => {
    const turn = { userId: 'github:alice' as const, topic: 'New Topic', startTime: '2026-01-01T00:00:00.000Z' };
    renderControls(
      makeMeeting({
        current: {
          ...RUNNING_CURRENT,
          speaker: { ...turn, id: 'turn', type: 'topic', source: 'queue', pending: true },
          topic: { ...turn, speakerId: 'turn' },
        },
      }),
    );
    expect(screen.getByRole('button', { name: 'Reply' })).toHaveAttribute(
      'title',
      'Reply to: New Topic (still being written)',
    );
  });

  it('orders the buttons by how often they are used, with Point of Order last', () => {
    renderControls(makeMeeting());
    const group = screen.getByRole('region', { name: 'Queue entry types' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['New Topic', 'Reply', 'Clarifying Question', 'Saved topics', 'Request poll', 'Point of Order']);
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

  it('is a region of the page, which screen readers can jump to by its name', () => {
    renderControls(makeMeeting());
    expect(screen.getByRole('region', { name: 'Queue entry types' })).toBeInTheDocument();
  });

  it('says the queue is closed to a non-chair in place of every button but Point of Order', () => {
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    renderControls(meeting);
    expectClosed();
  });

  it('keeps the entry types for a chair while the queue is closed', () => {
    const meeting = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true }, chairIds: ['github:alice'] });
    renderControls(meeting);

    expectAvailable(screen.getByRole('button', { name: 'New Topic' }));
    expectAvailable(screen.getByRole('button', { name: 'Clarifying Question' }));
    expectAvailable(screen.getByRole('button', { name: 'Point of Order' }));
    expect(screen.queryByText(/You can still raise a Point of Order/)).not.toBeInTheDocument();
  });

  it('renders the saved-topics trigger button alongside the entry-type buttons', () => {
    renderControls(makeMeeting());
    expect(screen.getByRole('button', { name: 'Saved topics' })).toBeInTheDocument();
  });

  // -- Request poll --

  it('opens the poll request form for a participant', () => {
    const { onRequestPoll } = renderControls(makeMeeting());
    const button = screen.getByRole('button', { name: 'Request poll' });
    expect(button).toHaveTextContent('Request poll');
    fireEvent.click(button);
    expect(onRequestPoll).toHaveBeenCalledTimes(1);
  });

  it('leaves Request poll out for a chair, who creates polls from the chair dock', () => {
    renderControls(makeMeeting({ chairIds: ['github:alice'] }));
    expect(screen.getByRole('button', { name: 'Saved topics' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request poll' })).not.toBeInTheDocument();
  });

  it('keeps Request poll in its place while a poll runs, disabled, with the reason', () => {
    renderControls(makeMeeting({ poll: makePoll() }));
    const button = screen.getByRole('button', { name: 'Request poll' });
    expectUnavailable(button, 'A poll is already running.');
  });

  // -- No current agenda item: nothing to queue (issue #54) --
  //
  // `buildMeeting` (rather than the local `makeMeeting`) is used here so the
  // fixture keeps its pre-start `current`.

  it('says what can be added until the meeting starts, in place of the entry types', () => {
    // Queue explicitly open, so this can only be the no-agenda-item rule.
    renderControls(buildMeeting({ queue: { entries: {}, orderedIds: [], closed: false } }));
    expectIdle('Until the meeting starts, you can only raise a Point of Order.');
  });

  it('says so to a chair too — unlike the closed-queue rule', () => {
    // Queue closed too, so this also pins which reason wins.
    renderControls(buildMeeting({ chairIds: ['github:alice'], queue: { entries: {}, orderedIds: [], closed: true } }));
    expectIdle('Until the meeting starts, you can only raise a Point of Order.');
  });

  it('says what can be added until a paused meeting resumes', () => {
    renderControls(buildMeeting({ current: pausedAfter('item-1') }));
    expectIdle('Until the meeting resumes, you can only raise a Point of Order.');
  });

  it('says what can still be added once the meeting has concluded', () => {
    // Past-final: `startedAt` set, no agenda item current.
    renderControls(buildMeeting({ current: { topicSpeakers: [], startedAt: '2026-01-01T00:00:00.000Z' } }));
    expectIdle('You can still raise a Point of Order. Only the chairs will see it.');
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
    expect(screen.getByRole('region', { name: 'Queue entry types' }).querySelector('kbd')).toBeNull();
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

/** The row within a real AuthProvider, as an element that `rerender` can update. */
function controlsWithAuth(meeting: MeetingState, onAddEntry = vi.fn(), onSavedTopic = vi.fn()) {
  return (
    <AuthProvider>
      <TestMeetingProvider meeting={meeting} user={testUser}>
        <PreferencesProvider>
          <SpeakerControls
            onAddEntry={onAddEntry}
            onRaisePointOfOrder={vi.fn()}
            onSavedTopic={onSavedTopic}
            onRequestPoll={vi.fn()}
          />
        </PreferencesProvider>
      </TestMeetingProvider>
    </AuthProvider>
  );
}

async function renderControlsWithAuth(meeting: MeetingState, onAddEntry = vi.fn(), onSavedTopic = vi.fn()) {
  const result = render(controlsWithAuth(meeting, onAddEntry, onSavedTopic));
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

  it('is worked by key, from its first topic', async () => {
    stubMe();
    await renderControlsWithAuth(makeMeeting());
    const trigger = screen.getByRole('button', { name: 'Saved topics' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menuitem', { name: 'EOM 👍 I support this.' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: /Edit saved topics/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(trigger).toHaveFocus();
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
    expectUnavailable(item, expect.stringMatching(/^You can reply once a New Topic has been called/));

    // Choosing it says why, and leaves the menu open to choose another.
    fireEvent.click(item);
    expect(onSavedTopic).not.toHaveBeenCalled();
    expectExplained('You can reply once a New Topic has been called.');
    expect(item).toBeInTheDocument();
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
    expectAvailable(item);
    fireEvent.click(item);
    expect(onSavedTopic).toHaveBeenCalledWith('Good point', 'reply');
  });

  it('raises a point of order from a saved topic, unless the user has one up', async () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([{ id: 'p', text: 'I can’t hear', type: 'point-of-order' }]),
    );
    stubMe();
    const { onSavedTopic, rerender } = await renderControlsWithAuth(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
    const item = () => screen.getByRole('menuitem', { name: /I can’t hear/ });
    fireEvent.click(item());
    expect(onSavedTopic).toHaveBeenCalledWith('I can’t hear', 'point-of-order');

    const point = { id: 'p1', userId: userKey(testUser), reason: 'A', raisedAt: '2026-01-01T00:00:00.000Z' };
    rerender(controlsWithAuth(makeMeeting({ pointsOfOrder: [point] })));
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
    expectUnavailable(item(), 'You already have a Point of Order up. Edit that one instead.');
  });

  it('closes the open menu when the queue closes, as its button goes', async () => {
    stubMe();
    const { rerender } = await renderControlsWithAuth(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
    expect(screen.getByRole('menu', { name: 'Saved topics' })).toBeInTheDocument();

    rerender(controlsWithAuth(makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } })));
    expect(screen.queryByRole('menu', { name: 'Saved topics' })).not.toBeInTheDocument();

    // Reopening the queue brings back the button, with its menu still closed.
    rerender(controlsWithAuth(makeMeeting()));
    expect(screen.getByRole('button', { name: 'Saved topics' })).toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: 'Saved topics' })).not.toBeInTheDocument();
  });

  it('renders the empty-state message when the user has deleted every entry', async () => {
    // Pre-seed an empty list so the hook doesn't add the default back.
    localStorage.setItem('tcq:saved-topics:github:alice', JSON.stringify([]));
    stubMe();
    await renderControlsWithAuth(makeMeeting());

    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));

    expect(screen.getByText(/You have no saved topics/)).toBeInTheDocument();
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
    const group = screen.getByRole('region', { name: 'Queue entry types' });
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

  it('shortens one thing at a time, Request poll first and Point of Order’s label last', () => {
    const [topic, reply, question] = ['New Topic N', 'Reply R', 'Clarifying Question C'];
    expect(rowAfter(0)).toEqual([topic, reply, question, 'Saved', 'Request poll', 'Point of Order P']);
    expect(rowAfter(1)).toEqual([topic, reply, question, 'Saved', '(icon)', 'Point of Order P']);
    expect(rowAfter(2)).toEqual([topic, reply, question, '(icon)', '(icon)', 'Point of Order P']);
    expect(rowAfter(3)).toEqual([topic, reply, 'Question C', '(icon)', '(icon)', 'Point of Order P']);
    expect(rowAfter(4)).toEqual(['Topic N', reply, 'Question C', '(icon)', '(icon)', 'Point of Order P']);
    expect(rowAfter(5)).toEqual(['Topic', 'Reply', 'Question', '(icon)', '(icon)', 'Point of Order']);
    expect(rowAfter(6)).toEqual(['Topic', 'Reply', 'Question', '(icon)', '(icon)', '(icon)']);
  });

  it('starts with Saved for a chair, who has no Request poll to shorten', () => {
    const chaired = makeMeeting({ chairIds: ['github:alice'] });
    expect(rowAfter(0, chaired)).toEqual([
      'New Topic N',
      'Reply R',
      'Clarifying Question C',
      'Saved',
      'Point of Order P',
    ]);
    expect(rowAfter(1, chaired)).toEqual([
      'New Topic N',
      'Reply R',
      'Clarifying Question C',
      '(icon)',
      'Point of Order P',
    ]);
    expect(rowAfter(5, chaired)).toEqual(['Topic', 'Reply', 'Question', '(icon)', '(icon)']);
  });

  it('shortens only Point of Order beside the notice', () => {
    const closed = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    expect(rowAfter(0, closed)).toEqual(['Point of Order P']);
    expect(rowAfter(1, closed)).toEqual(['Point of Order']);
    expect(rowAfter(2, closed)).toEqual(['(icon)']);
  });

  it('keeps every button’s name, and names the icon-only ones on hover', () => {
    fit.steps = 6;
    renderControls(makeMeeting());
    for (const name of ['New Topic', 'Reply', 'Clarifying Question']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    for (const name of ['Saved topics', 'Request poll', 'Point of Order']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('title', name);
    }
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveAttribute('aria-keyshortcuts', 'n');
  });

  it('wraps the notice only once the button beside it is as short as it gets', () => {
    const closed = makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } });
    const notice = () => screen.getByText(/You can still raise a Point of Order/).closest('p')!;

    fit.steps = 1;
    const { unmount } = renderControls(closed);
    expect(notice()).toHaveClass('whitespace-nowrap');
    unmount();

    fit.steps = 2;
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
          <SpeakerControls
            onAddEntry={onAddEntry}
            onRaisePointOfOrder={vi.fn()}
            onSavedTopic={vi.fn()}
            onRequestPoll={vi.fn()}
            compact
          />
        </PreferencesProvider>
      </TestMeetingProvider>,
    ),
  };
}

describe('SpeakerControls — compact', () => {
  afterEach(() => {
    fit.steps = 0;
  });

  it('keeps the group, its buttons’ names, and their order', () => {
    renderCompact(makeMeeting());
    const group = screen.getByRole('region', { name: 'Queue entry types' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['New Topic', 'Reply', 'Clarifying Question', 'Saved topics', 'Request poll', 'Point of Order']);
  });

  it('shortens the entry types’ labels to words within their names', () => {
    renderCompact(makeMeeting());
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveTextContent(/^Topic$/);
    expect(screen.getByRole('button', { name: 'Reply' })).toHaveTextContent(/^Reply$/);
    expect(screen.getByRole('button', { name: 'Clarifying Question' })).toHaveTextContent(/^Question$/);
  });

  it('shows Saved, Request poll, and Point of Order as icons, named by their tooltips', () => {
    renderCompact(makeMeeting());
    for (const name of ['Saved topics', 'Request poll', 'Point of Order']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveTextContent(/^$/);
      expect(button).toHaveAttribute('title', name);
    }
  });

  it('turns Reply into its arrow when the row is still too long', () => {
    fit.steps = 1;
    renderCompact(
      makeMeeting({
        current: {
          topicSpeakers: [],
          topic: { speakerId: 'ct-1', userId: 'github:alice', topic: 'A topic', startTime: '2026-01-01T00:00:00.000Z' },
        },
      }),
    );
    const reply = screen.getByRole('button', { name: 'Reply' });
    expect(reply).toHaveTextContent(/^$/);
    // Its tooltip still says what it replies to.
    expect(reply).toHaveAttribute('title', 'Reply to: A topic');
    expect(screen.getByRole('button', { name: 'Clarifying Question' })).toHaveTextContent(/^Question$/);
  });

  it('shows no key hints, though the keys still work', () => {
    renderCompact(makeMeeting());
    const group = screen.getByRole('region', { name: 'Queue entry types' });
    expect(group.querySelector('kbd')).toBeNull();
    expect(screen.getByRole('button', { name: 'New Topic' })).toHaveAttribute('aria-keyshortcuts', 'n');
  });

  it('adds an entry on click', () => {
    const { onAddEntry } = renderCompact(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Clarifying Question' }));
    expect(onAddEntry).toHaveBeenCalledWith('question');
  });

  it('says what to add instead of a Reply, by the labels that the row shows', () => {
    renderCompact(makeMeeting());
    expectUnavailable(
      screen.getByRole('button', { name: 'Reply' }),
      'You can reply once a New Topic has been called. For now, add a Topic or ask a Question.',
    );
  });

  it('says why the queue can’t be joined in place of every button but Point of Order, as the full row does', () => {
    renderCompact(makeMeeting({ queue: { entries: {}, orderedIds: [], closed: true } }));
    expectClosed();
  });

  it('says what can be added until the meeting starts, as the full row does', () => {
    renderCompact(buildMeeting());
    expectIdle('Until the meeting starts, you can only raise a Point of Order.');
  });
});
