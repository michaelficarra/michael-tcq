import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../contexts/ToastContext.js';
import { JoinMeetingForm } from './JoinMeetingForm.js';

const mockFetch = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
});

/** Render the form with a meeting ID in its field, and press Join. */
function join() {
  render(
    <MemoryRouter>
      <ToastProvider>
        <Routes>
          <Route path="/" element={<JoinMeetingForm initialInput="calm-wave-fox" />} />
          <Route path="/meeting/:id" element={<p>In the meeting</p>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Join' }));
}

describe('JoinMeetingForm', () => {
  it('goes to a meeting that exists, having asked for no more than its preview', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    join();
    expect(await screen.findByText('In the meeting')).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledWith('/api/meetings/calm-wave-fox/preview');
  });

  // A phone would otherwise capitalise an ID, or correct its spelling.
  it('asks for the ID to be left as it is typed', () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <JoinMeetingForm />
        </ToastProvider>
      </MemoryRouter>,
    );
    const field = screen.getByLabelText('Meeting link or ID');
    expect(field).toHaveAttribute('autocapitalize', 'none');
    expect(field).toHaveAttribute('autocorrect', 'off');
    expect(field).toHaveAttribute('spellcheck', 'false');
  });

  it('says that there is no such meeting only when the server says so', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });
    join();
    expect(
      await screen.findByText('Couldn’t find that meeting. Check its link or ID for a typing mistake.'),
    ).toBeInTheDocument();
  });

  it('passes on why the server turned the lookup down', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: () => Promise.resolve({ error: 'You’ve looked up too many meetings that don’t exist. Try again in 5m.' }),
    });
    join();
    expect(
      await screen.findByText('You’ve looked up too many meetings that don’t exist. Try again in 5m.'),
    ).toBeInTheDocument();
  });

  it.each([
    ['the server fails', () => mockFetch.mockResolvedValueOnce({ ok: false, status: 502 })],
    ['the server can’t be reached', () => mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ])('says that it couldn’t find out when %s, keeping the ID to try again with', async (_, fail) => {
    fail();
    join();
    expect(await screen.findByText('Couldn’t look up the meeting. Try again.')).toBeInTheDocument();
    expect(
      screen.queryByText('Couldn’t find that meeting. Check its link or ID for a typing mistake.'),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Meeting link or ID')).toHaveValue('calm-wave-fox');
  });
});
