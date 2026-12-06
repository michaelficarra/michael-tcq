import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MyMeetingsPanel } from './MyMeetingsPanel.js';
import { formatFullTimestamp } from '../lib/timeFormat.js';

// Mock useAuth so the panel has a signed-in user without a real AuthProvider.
vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({
    user: { provider: 'github', accountId: '1', handle: 'alice', name: 'Alice', organisation: '' },
    mockAuth: false,
    switchUser: async () => {},
  }),
}));

const mockFetch = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
});

const connectedActivity = '2026-04-22T09:00:00.000Z';
const idleActivity = '2026-04-13T12:00:00.000Z';

const sampleMeetings = [
  { id: 'bright-pine-lake', lastActivity: connectedActivity, currentConnections: 3 },
  { id: 'calm-wave-fox', lastActivity: idleActivity, currentConnections: 0 },
];

function renderPanel() {
  mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(sampleMeetings) });
  return render(
    <MemoryRouter>
      <MyMeetingsPanel />
    </MemoryRouter>,
  );
}

describe('MyMeetingsPanel', () => {
  it('shows the last activity followed by the live connection count when clients are connected', async () => {
    renderPanel();

    await waitFor(() => {
      const time = screen.getByTitle(formatFullTimestamp(connectedActivity));
      expect(time.closest('td')).toHaveTextContent(/^.+ \(3 active\)$/);
    });
  });

  it('shows only the last activity when nobody is connected', async () => {
    renderPanel();

    await waitFor(() => {
      const time = screen.getByTitle(formatFullTimestamp(idleActivity));
      expect(time.closest('td')!.textContent).toBe(time.textContent);
    });
  });
});
