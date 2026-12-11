import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

import type { MeetingState, QueueEntry, QueueEntryType, User } from '@tcq/shared';
import { PresentedQueue } from './PresentedQueue.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

const bob: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: '',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

const USERS = { 'github:alice': alice, 'github:bob': bob };

/** Entries of the given types, in order, numbered from 1 in their topics ("Topic 1", "Topic 2", …). */
function entriesOf(...types: QueueEntryType[]): QueueEntry[] {
  return types.map((type, i) => ({ id: `e-${i + 1}`, type, topic: `Topic ${i + 1}`, userId: 'github:bob' }));
}

function meetingWith(entries: QueueEntry[]): MeetingState {
  return makeMeeting({
    users: USERS,
    current: RUNNING_CURRENT,
    queue: {
      entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
      orderedIds: entries.map((entry) => entry.id),
      closed: false,
    },
  });
}

function renderQueue(entries: QueueEntry[], { connected = true, current = RUNNING_CURRENT } = {}) {
  return render(
    <TestMeetingProvider meeting={{ ...meetingWith(entries), current }} connected={connected}>
      <PresentedQueue entries={entries} />
    </TestMeetingProvider>,
  );
}

const list = () => screen.getByRole('list', { name: 'Queued speakers' });

/** The group header for entries of `type`, if one is drawn. */
const headerFor = (type: QueueEntryType) => document.querySelector<HTMLElement>(`[data-queue-group="${type}"]`);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PresentedQueue', () => {
  it('shows the first five entries, numbered, and how many more there are', () => {
    renderQueue(entriesOf('reply', 'topic', 'topic', 'topic', 'topic', 'topic', 'topic'));
    const rows = within(list()).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    rows.forEach((row, i) => {
      expect(row).toHaveTextContent(String(i + 1));
      expect(within(row).getByText(`Topic ${i + 1}`)).toBeInTheDocument();
    });
    expect(screen.queryByText('Topic 6')).toBeNull();
    expect(screen.getByText('+ 2 more')).toBeInTheDocument();
  });

  it('says nothing more while every entry is shown', () => {
    renderQueue(entriesOf('topic', 'topic'));
    expect(screen.queryByText(/more$/)).toBeNull();
  });

  it('counts each group in full, even where only some of its entries are shown', () => {
    renderQueue(entriesOf('reply', 'topic', 'topic', 'topic', 'topic', 'topic', 'topic'));
    expect(headerFor('reply')).toHaveTextContent('Replies · 1');
    expect(headerFor('topic')).toHaveTextContent('New Topics · 6');
  });

  it('heads only the groups that have an entry shown', () => {
    renderQueue(entriesOf('question', 'question', 'reply', 'reply', 'reply', 'topic', 'topic'));
    expect(headerFor('question')).toHaveTextContent('Clarifying Questions · 2');
    expect(headerFor('reply')).toHaveTextContent('Replies · 3');
    expect(headerFor('topic')).toBeNull();
  });

  it("reads each entry's type out to screen readers, as the headers are hidden from them", () => {
    renderQueue(entriesOf('reply'));
    expect(headerFor('reply')).toHaveAttribute('aria-hidden', 'true');
    expect(within(list()).getByRole('listitem')).toHaveTextContent('Reply: Topic 1');
  });

  it("draws each entry's author under its topic, as the Queue tab does: avatar, name, and organisation", () => {
    renderQueue([{ id: 'e-1', type: 'topic', topic: 'Topic 1', userId: 'github:alice' }]);
    const row = within(list()).getByRole('listitem');
    expect(within(row).getByText('Alice')).toBeInTheDocument();
    expect(within(row).getByText('ACME')).toBeInTheDocument();
    expect(row.querySelector(`img[src="${alice.avatarUrl}"]`)).not.toBeNull();
  });

  it("marks a premium author's entry, as the Queue tab does", () => {
    const entries: QueueEntry[] = [
      { id: 'e-1', type: 'topic', topic: 'Topic 1', userId: 'github:alice' },
      { id: 'e-2', type: 'topic', topic: 'Topic 2', userId: 'github:bob' },
    ];
    render(
      <TestMeetingProvider
        meeting={{ ...meetingWith(entries), users: { ...USERS, 'github:alice': { ...alice, isPremium: true } } }}
      >
        <PresentedQueue entries={entries} />
      </TestMeetingProvider>,
    );
    const [premium, regular] = within(list()).getAllByRole('listitem');
    expect(premium.querySelector('.premium-border')).not.toBeNull();
    expect(regular.querySelector('.premium-border')).toBeNull();
  });

  it('offers nothing to act on, even to a viewer who could edit, +1, or reorder an entry', () => {
    const entries: QueueEntry[] = [
      { id: 'e-1', type: 'topic', topic: 'Topic 1', userId: 'github:alice', eom: true, supporters: ['github:bob'] },
      { id: 'e-2', type: 'topic', topic: 'Topic 2', userId: 'github:bob' },
    ];
    render(
      <TestMeetingProvider meeting={meetingWith(entries)} user={bob}>
        <PresentedQueue entries={entries} />
      </TestMeetingProvider>,
    );
    expect(within(list()).queryAllByRole('button')).toEqual([]);
    expect(within(list()).queryByLabelText(/^Drag to reorder/)).toBeNull();
  });

  it('shows an EOM entry with its label and +1s', () => {
    renderQueue([
      {
        id: 'e-1',
        type: 'topic',
        topic: 'I support this.',
        userId: 'github:bob',
        eom: true,
        supporters: ['github:alice'],
      },
    ]);
    const row = within(list()).getByRole('listitem');
    expect(within(row).getByText('EOM')).toBeInTheDocument();
    expect(within(row).getByRole('group', { name: '+1s' })).toBeInTheDocument();
    // The +1s are a record here: nobody can give or withdraw one.
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it("shows nothing of the +1s on an EOM entry nobody has +1'd", () => {
    renderQueue([{ id: 'e-1', type: 'topic', topic: 'I support this.', userId: 'github:bob', eom: true }]);
    const row = within(list()).getByRole('listitem');
    expect(within(row).getByText('EOM')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('👍');
  });

  it('shows an entry still being written as being composed', () => {
    renderQueue([{ id: 'e-1', type: 'topic', topic: 'New Topic', userId: 'github:bob', pending: true }]);
    expect(within(list()).getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
    expect(within(list()).queryByText('New Topic')).toBeNull();
  });

  it('says when the queue is empty', () => {
    renderQueue([]);
    expect(screen.getByText('The queue is empty.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Queued speakers' })).toBeNull();
  });

  it('leaves an empty queue unsaid while no agenda item is current, but keeps the connection status', () => {
    const { unmount } = renderQueue([], { current: { topicSpeakers: [] } });
    expect(screen.queryByText('The queue is empty.')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Speaker Queue' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Live');
    unmount();

    // A Point of Order can still be raised then.
    renderQueue(entriesOf('point-of-order'), { current: { topicSpeakers: [] } });
    expect(within(list()).getByText('Topic 1')).toBeInTheDocument();
  });

  it('carries the connection status, as the nav that otherwise does is hidden', () => {
    const { unmount } = renderQueue(entriesOf('topic'));
    expect(screen.getByRole('status')).toHaveTextContent('Live');
    unmount();

    renderQueue(entriesOf('topic'), { connected: false });
    expect(screen.getByRole('status')).toHaveTextContent('Disconnected');
  });

  it("hides rows that don't fit whole, and counts them among those not shown", () => {
    // The list ends 300px down, and each row is 100px tall, so only the
    // first 3 rows fit; the 4th and 5th would be cut off.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rows = [...document.querySelectorAll('[data-presented-row]')];
      const bottom = this.tagName === 'OL' ? 300 : (rows.indexOf(this) + 1) * 100;
      return { top: 0, left: 0, right: 0, bottom, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
    });
    renderQueue(entriesOf('question', 'question', 'question', 'topic', 'topic', 'topic', 'topic'));

    const rows = within(list()).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByText(/^Topic/).textContent)).toEqual(['Topic 1', 'Topic 2', 'Topic 3']);
    for (const topic of ['Topic 4', 'Topic 5']) {
      const row = screen.getByText(topic).closest('li');
      expect(row).toHaveAttribute('aria-hidden', 'true');
      expect(row?.className).toContain('invisible');
    }
    // The New Topics group starts at the 4th row, so its header goes too.
    expect(headerFor('topic')?.className).toContain('invisible');
    expect(headerFor('question')?.className).not.toContain('invisible');
    expect(screen.getByText('+ 4 more')).toBeInTheDocument();
  });
});
