import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { MeetingState, User } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { PollReactions } from './PollReactions.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { makeMeeting as buildMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
  avatarUrl: 'https://github.com/alice.png?size=80',
};
const otherUser: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: '',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides, { id: 'test', users: { 'github:alice': chairUser }, chairIds: ['github:alice'] });
}

/**
 * Render a component inside a presentation-mode wrapper.
 * The `.presentation-mode` class on the wrapper activates the CSS
 * hiding rules for elements tagged with `.presentation-hidden`.
 */
function renderInPresentationMode(ui: React.ReactElement) {
  return render(<div className="presentation-mode">{ui}</div>);
}

function wrapWithProviders(
  ui: React.ReactElement,
  meeting: MeetingState,
  user: User = chairUser,
  socket: TypedSocket | null = null,
) {
  return (
    <TestMeetingProvider meeting={meeting} user={user}>
      <PreferencesProvider>
        <SocketContext value={socket}>{ui}</SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );
}

describe('Presentation mode', () => {
  describe('QueuePanel', () => {
    /**
     * Render the Queue tab, with the footer below it, as presentation mode
     * does: laid out for a projector (`presenting`) inside the
     * `.presentation-mode` wrapper.
     */
    function renderPresentingQueue(meeting: MeetingState, user: User = chairUser, presenting = true) {
      return renderInPresentationMode(
        wrapWithProviders(
          <MeetingBody
            activeTab="queue"
            onTabChange={() => {}}
            presenting={presenting}
            nextSpeaker={{ advance: () => {}, disabled: false, undo: () => {} }}
            onAddEntry={() => {}}
            onSavedTopic={() => {}}
          />,
          meeting,
          user,
        ),
      );
    }

    it('leaves out the speaker entry type buttons', () => {
      renderPresentingQueue(makeMeeting());
      expect(screen.queryByRole('group', { name: 'Queue entry types' })).toBeNull();
    });

    it('leaves out the Start Meeting button', () => {
      renderPresentingQueue(
        makeMeeting({ agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }] }),
      );
      expect(screen.queryByRole('button', { name: 'Start Meeting' })).toBeNull();
    });

    it('leaves out the Next Agenda Item button', () => {
      renderPresentingQueue(
        makeMeeting({
          agenda: [
            { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
            { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
          ],
          current: { topicSpeakers: [], agendaItemId: '1' },
        }),
      );
      expect(screen.queryByRole('button', { name: 'Next Agenda Item' })).toBeNull();
    });

    it('leaves out the chair dock and its Next Speaker button', () => {
      renderPresentingQueue(
        makeMeeting({
          users: { 'github:alice': chairUser, 'github:bob': otherUser },
          current: {
            topicSpeakers: [],
            speaker: {
              id: 's1',
              type: 'topic',
              topic: 'Test',
              userId: 'github:bob',
              source: 'queue',
              startTime: '2026-01-01T00:00:00.000Z',
            },
          },
        }),
      );
      expect(screen.queryByRole('region', { name: 'Chair controls' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Next Speaker' })).toBeNull();
    });

    it('shows that a speaker has yet to save a topic, with no editor, even on their own screen', () => {
      const meeting = makeMeeting({
        current: {
          topicSpeakers: [],
          speaker: {
            id: 's1',
            type: 'topic',
            topic: 'New topic',
            userId: 'github:alice',
            pending: true,
            source: 'queue',
            startTime: '2026-01-01T00:00:00.000Z',
          },
        },
      });
      renderPresentingQueue(meeting, chairUser);
      const speaking = within(screen.getByRole('region', { name: 'Speaking' }));
      expect(speaking.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(speaking.queryByText('New topic')).toBeNull();
      expect(screen.queryByRole('textbox')).toBeNull();
    });

    // The room reads the card, and "you" would be everyone in it.
    it('names the speaker as it does for anyone, even on their own screen', () => {
      const meeting = makeMeeting({
        current: {
          topicSpeakers: [],
          speaker: {
            id: 's1',
            type: 'topic',
            topic: 'Memory overhead',
            userId: 'github:alice',
            source: 'queue',
            startTime: '2026-01-01T00:00:00.000Z',
          },
        },
      });
      renderPresentingQueue(meeting, chairUser);
      expect(screen.getByRole('region', { name: 'Speaking' })).toHaveTextContent('Memory overhead');
      expect(screen.queryByText('You’re speaking')).toBeNull();
    });

    it('shows a called EOM entry as a message, even on its author’s own screen', () => {
      const turn = {
        type: 'topic' as const,
        topic: 'I support this.',
        userId: 'github:alice' as const,
        eom: true,
        startTime: '2026-01-01T00:00:00.000Z',
      };
      const meeting = makeMeeting({
        current: { topicSpeakers: [turn], speaker: { ...turn, id: 's1', source: 'queue' } },
      });
      renderPresentingQueue(meeting, chairUser);
      expect(screen.getByRole('region', { name: 'Message from' })).toHaveTextContent(
        /^Message fromAliceEOMI support this\.$/,
      );
      expect(screen.queryByText('Your message')).toBeNull();
    });

    it("leaves out the queue entries' drag handles and actions menus", () => {
      // Two entries, so that a chair could otherwise drag either.
      renderPresentingQueue(
        makeMeeting({
          queue: {
            entries: {
              q1: { id: 'q1', type: 'topic', topic: 'My topic', userId: 'github:alice' },
              q2: { id: 'q2', type: 'topic', topic: 'Other topic', userId: 'github:alice' },
            },
            orderedIds: ['q1', 'q2'],
            closed: false,
          },
        }),
      );
      expect(screen.getByText('My topic')).toBeInTheDocument();
      expect(screen.queryAllByLabelText(/drag to reorder/i)).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Actions for: My topic' })).toBeNull();
    });

    it('keeps queue entry content visible', () => {
      renderPresentingQueue(
        makeMeeting({
          users: { 'github:alice': chairUser, 'github:bob': otherUser },
          queue: {
            entries: { q1: { id: 'q1', type: 'topic', topic: 'Visible topic', userId: 'github:bob' } },
            orderedIds: ['q1'],
            closed: false,
          },
        }),
      );

      const queued = screen.getByRole('list', { name: 'Queued speakers' });
      expect(within(queued).getByText('Visible topic')).toBeInTheDocument();
      expect(within(queued).getByText('Bob')).toBeInTheDocument();
    });

    it('keeps the type headers visible above queue entries', () => {
      renderPresentingQueue(
        makeMeeting({
          users: { 'github:alice': chairUser, 'github:bob': otherUser },
          queue: {
            entries: { q1: { id: 'q1', type: 'topic', topic: 'Test', userId: 'github:bob' } },
            orderedIds: ['q1'],
            closed: false,
          },
        }),
      );

      const header = screen.getByText(/New Topics · 1/).closest('[data-queue-group]');
      expect(header).not.toBeNull();
      expect(header!.closest('.presentation-hidden')).toBeNull();
    });

    it('keeps current speaker info visible', () => {
      renderPresentingQueue(
        makeMeeting({
          users: { 'github:alice': chairUser, 'github:bob': otherUser },
          current: {
            topicSpeakers: [],
            speaker: {
              id: 's1',
              type: 'topic',
              topic: 'Speaking about this',
              userId: 'github:bob',
              source: 'queue',
              startTime: '2026-01-01T00:00:00.000Z',
            },
          },
        }),
      );

      expect(screen.getByText('Speaking about this')).toBeInTheDocument();
      expect(screen.getByText('Bob')).toBeInTheDocument();
    });

    it('draws the now card as the Queue tab does: presenters, organisations, and Up Next', () => {
      const carol: User = { ...otherUser, accountId: 'carol', handle: 'carol', name: 'Carol', organisation: 'ACME' };
      renderPresentingQueue(
        makeMeeting({
          users: { 'github:alice': chairUser, 'github:bob': otherUser, 'github:carol': carol },
          agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:bob'] }],
          current: {
            agendaItemId: '1',
            topicSpeakers: [],
            speaker: {
              id: 's1',
              type: 'topic',
              topic: 'Speaking about this',
              userId: 'github:carol',
              source: 'queue',
              startTime: '2026-01-01T00:00:00.000Z',
            },
          },
          queue: {
            entries: { q1: { id: 'q1', type: 'topic', topic: 'Next topic', userId: 'github:bob' } },
            orderedIds: ['q1'],
            closed: false,
          },
        }),
      );
      expect(within(screen.getByRole('region', { name: 'Agenda Item' })).getByText('Bob')).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Speaking' })).getByText('ACME')).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Up Next' })).getByText('Bob')).toBeInTheDocument();
    });

    it('says only that the meeting has concluded, without what is there to act on', () => {
      renderPresentingQueue(
        makeMeeting({ current: { topicSpeakers: [], startedAt: '2026-01-01T00:00:00.000Z' } }),
        chairUser,
      );
      expect(screen.getByText('This meeting has concluded').closest('.presentation-hidden')).toBeNull();
      for (const control of [
        screen.getByRole('button', { name: 'Export' }),
        screen.getByRole('link', { name: 'Read the Log' }),
        screen.getByRole('link', { name: 'Add an item' }),
      ]) {
        expect(control.closest('.presentation-hidden')).not.toBeNull();
      }
    });

    it('draws the running poll at the scale of the rest of the tab, so the room can read it', () => {
      const meeting = makeMeeting({
        poll: {
          options: [{ id: 'opt-1', emoji: '👍', label: 'Positive' }],
          reactions: [],
          startTime: new Date().toISOString(),
          startChairId: 'github:alice',
          multiSelect: true,
        },
      });
      const { unmount } = renderPresentingQueue(meeting);
      expect(screen.getByLabelText('Active poll', { selector: 'dialog' })).toHaveClass('tcq-stage');
      unmount();

      renderPresentingQueue(meeting, chairUser, false);
      expect(screen.getByRole('region', { name: 'Active poll' }).closest('.tcq-stage')).toBeNull();
    });
  });

  describe('an open form', () => {
    const meeting = makeMeeting({
      agenda: [
        { kind: 'item', id: 'item-1', name: 'First', presenterIds: [] },
        { kind: 'item', id: 'item-2', name: 'Second', presenterIds: [] },
      ],
      current: RUNNING_CURRENT,
      queue: {
        entries: { q1: { id: 'q1', type: 'topic', topic: 'My topic', userId: 'github:alice' } },
        orderedIds: ['q1'],
        closed: false,
      },
    });

    /** The tab with everything around it that a presenting page has. */
    const scene = (activeTab: 'agenda' | 'queue', presenting: boolean) => (
      <div className={presenting ? 'presentation-mode' : ''}>
        {wrapWithProviders(
          <MeetingBody
            activeTab={activeTab}
            onTabChange={() => {}}
            presenting={presenting}
            nextSpeaker={{ advance: () => {}, disabled: false, undo: () => {} }}
            onAddEntry={() => {}}
            onSavedTopic={() => {}}
          />,
          meeting,
        )}
      </div>
    );

    it.each([
      ['agenda', 'Actions for First', 'Agenda item name'],
      ['queue', 'Actions for: My topic', 'Topic description'],
    ] as const)('on the %s tab is still there, as it was, after presenting', (tab, menu, field) => {
      const { rerender } = render(scene(tab, false));
      fireEvent.click(screen.getByRole('button', { name: menu }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox', { name: field }), { target: { value: 'An unfinished thought' } });

      rerender(scene(tab, true));
      expect(screen.queryByRole('textbox', { name: field })).not.toBeInTheDocument();

      rerender(scene(tab, false));
      expect(screen.getByRole('textbox', { name: field })).toHaveValue('An unfinished thought');
    });
  });

  describe('PollReactions', () => {
    it('keeps reaction buttons visible (they have aria-pressed)', () => {
      const options = [
        { id: 'opt-1', emoji: '👍', label: 'Positive' },
        { id: 'opt-2', emoji: '👎', label: 'Negative' },
      ];
      const meeting = makeMeeting({
        poll: {
          options,
          reactions: [],
          startTime: new Date().toISOString(),
          startChairId: 'github:alice',
          multiSelect: true,
        },
      });
      renderInPresentationMode(wrapWithProviders(<PollReactions onHide={() => {}} />, meeting));

      // Reaction buttons should be visible
      expect(screen.getByLabelText(/positive/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/negative/i)).toBeInTheDocument();
    });

    it('shows chair buttons in poll modal even in presentation mode', () => {
      const options = [
        { id: 'opt-1', emoji: '👍', label: 'Positive' },
        { id: 'opt-2', emoji: '👎', label: 'Negative' },
      ];
      const meeting = makeMeeting({
        poll: {
          options,
          reactions: [],
          startTime: new Date().toISOString(),
          startChairId: 'github:alice',
          multiSelect: true,
        },
      });
      renderInPresentationMode(wrapWithProviders(<PollReactions onHide={() => {}} />, meeting, chairUser));

      expect(screen.getByText('Copy Results')).toBeInTheDocument();
      expect(screen.getByText('Stop Poll')).toBeInTheDocument();
    });
  });
});
