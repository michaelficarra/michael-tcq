import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ShareMeetingDialog } from './ShareMeetingDialog.js';

const MEETING_ID = 'brave-otters-swim-quickly';

// navigator.clipboard doesn't exist in jsdom; install a spy per test.
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

function renderDialog({ title = MEETING_ID }: { title?: string } = {}) {
  return render(<ShareMeetingDialog open meetingId={MEETING_ID} title={title} onClose={() => {}} />);
}

const meetingLink = () => `${window.location.origin}/meeting/${MEETING_ID}`;

describe('ShareMeetingDialog', () => {
  it('offers the meeting link', () => {
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'Invite participants' })).toHaveAttribute('open');
    expect(screen.getByLabelText('Meeting link')).toHaveValue(meetingLink());
  });

  it('URI-encodes the meeting ID in the link', () => {
    render(<ShareMeetingDialog open meetingId="odd id" title="odd id" onClose={() => {}} />);
    expect(screen.getByLabelText('Meeting link')).toHaveValue(`${window.location.origin}/meeting/odd%20id`);
  });

  it('copies the link and confirms below the button, clear of the close button above it', async () => {
    renderDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    });
    expect(writeText).toHaveBeenCalledWith(meetingLink());
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
    expect(screen.getByRole('status')).toHaveAttribute('data-side', 'below');
  });

  it('shows the meeting ID and a QR code for the link', () => {
    renderDialog();
    // The heading has it too, as the meeting’s title.
    expect(screen.getByText(MEETING_ID, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QR code for the meeting link' })).toBeInTheDocument();
  });

  it('names the meeting in its heading', () => {
    renderDialog({ title: 'TC39 plenary' });
    expect(screen.getByRole('heading')).toHaveTextContent('Invite participants to TC39 plenary');
  });
});
