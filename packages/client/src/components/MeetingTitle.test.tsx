import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MAX_MEETING_TITLE_LENGTH, userKey, type MeetingState, type User } from '@tcq/shared';
import { MeetingTitle } from './MeetingTitle.js';
import { answeringSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { SocketContext } from '../contexts/SocketContext.js';

const chair: User = {
  provider: 'github',
  accountId: '1',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
  avatarUrl: '',
};
const participant: User = { ...chair, accountId: '2', handle: 'bob', name: 'Bob' };

function renderTitle({ meeting, user, emit = vi.fn() }: { meeting: MeetingState; user: User; emit?: () => void }) {
  const socket = answeringSocket(emit);
  const ui = (m: MeetingState) => (
    <TestMeetingProvider meeting={m} user={user}>
      <SocketContext value={socket}>
        <MeetingTitle />
      </SocketContext>
    </TestMeetingProvider>
  );
  const result = render(ui(meeting));
  return { ...result, emit, rerenderWith: (m: MeetingState) => result.rerender(ui(m)) };
}

const titled = makeMeeting({ title: 'TC39 plenary' }, { id: 'brave-otters-swim-quickly', chairIds: [userKey(chair)] });

describe('MeetingTitle', () => {
  it('shows the title to participants as plain text, as the page’s main heading', () => {
    renderTitle({ meeting: titled, user: participant });
    expect(screen.getByRole('heading', { level: 1, name: 'TC39 plenary' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('gives chairs a rename button showing the title, as the page’s main heading', () => {
    renderTitle({ meeting: titled, user: chair });
    const heading = screen.getByRole('heading', { level: 1 });
    expect(within(heading).getByRole('button', { name: 'TC39 plenary, rename meeting' })).toBeInTheDocument();
  });

  it('opens a dialog prefilled with the title and saves the new one', () => {
    const { emit } = renderTitle({ meeting: titled, user: chair });
    fireEvent.click(screen.getByRole('button', { name: 'TC39 plenary, rename meeting' }));

    const dialog = screen.getByRole('dialog', { name: 'Rename meeting' });
    const input = screen.getByLabelText('Meeting title');
    expect(dialog).toContainElement(input);
    expect(input).toHaveValue('TC39 plenary');
    expect(input).toHaveAttribute('maxLength', String(MAX_MEETING_TITLE_LENGTH));
    // No form-history dropdown, which would cover the buttons below.
    expect(input).toHaveAttribute('autocomplete', 'off');

    fireEvent.change(input, { target: { value: '112th plenary' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(emit).toHaveBeenCalledWith('meeting:setTitle', { title: '112th plenary' });
    expect(dialog).not.toHaveAttribute('open');
  });

  it('sends an empty title, which the meeting ID replaces, as the empty field suggests', () => {
    const { emit } = renderTitle({ meeting: titled, user: chair });
    fireEvent.click(screen.getByRole('button', { name: 'TC39 plenary, rename meeting' }));

    const input = screen.getByLabelText('Meeting title');
    expect(input).toHaveAttribute('placeholder', 'brave-otters-swim-quickly');
    expect(input).toHaveAccessibleDescription('Leave empty to use the meeting ID.');

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(emit).toHaveBeenCalledWith('meeting:setTitle', { title: '' });
  });

  it('sends nothing when the dialog is cancelled', () => {
    const { emit } = renderTitle({ meeting: titled, user: chair });
    fireEvent.click(screen.getByRole('button', { name: 'TC39 plenary, rename meeting' }));
    fireEvent.change(screen.getByLabelText('Meeting title'), { target: { value: 'Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(emit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });

  it('starts from the current title each time it opens', () => {
    const { rerenderWith } = renderTitle({ meeting: titled, user: chair });
    fireEvent.click(screen.getByRole('button', { name: 'TC39 plenary, rename meeting' }));
    fireEvent.change(screen.getByLabelText('Meeting title'), { target: { value: 'Abandoned draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Another chair renames the meeting while the dialog is closed.
    rerenderWith({ ...titled, title: 'Renamed elsewhere' });
    fireEvent.click(screen.getByRole('button', { name: 'Renamed elsewhere, rename meeting' }));
    expect(screen.getByLabelText('Meeting title')).toHaveValue('Renamed elsewhere');
  });

  it('closes the dialog if the user stops being a chair', () => {
    const { rerenderWith } = renderTitle({ meeting: titled, user: chair });
    fireEvent.click(screen.getByRole('button', { name: 'TC39 plenary, rename meeting' }));
    expect(screen.getByRole('dialog', { name: 'Rename meeting' })).toHaveAttribute('open');

    rerenderWith({ ...titled, chairIds: [] });
    expect(screen.queryByRole('dialog', { name: 'Rename meeting' })).not.toBeInTheDocument();
  });
});
