import { afterEach, describe, it, expect, vi } from 'vitest';
import { humanId } from 'human-id';
import { generateMeetingId } from './meetingId.js';
import { MeetingManager } from './meetings.js';
import { githubUser } from './auth/githubUser.js';
import { InMemoryStore } from './test/inMemoryStore.js';

// The real generator, which a test can tell to give certain IDs first.
vi.mock('human-id', async (importOriginal) => {
  const real = await importOriginal<typeof import('human-id')>();
  return { ...real, humanId: vi.fn(real.humanId) };
});

afterEach(() => {
  vi.mocked(humanId).mockReset();
});

describe('generateMeetingId', () => {
  it('produces a 4-word lowercase hyphenated ID', () => {
    const id = generateMeetingId(() => false);
    const parts = id.split('-');
    expect(parts.length).toBe(4);
    for (const part of parts) {
      expect(part).toMatch(/^[a-z]+$/);
    }
  });

  it('produces different IDs on subsequent calls', () => {
    // With 300M combinations, getting duplicates in 20 tries is near-impossible
    const ids = new Set<string>();
    for (let i = 0; i < 20; i++) {
      ids.add(generateMeetingId(() => false));
    }
    expect(ids.size).toBeGreaterThan(1);
  });

  it('tries another ID while the one it tried is taken', () => {
    vi.mocked(humanId).mockReturnValueOnce('taken-otters-swim-quickly').mockReturnValueOnce('free-otters-swim-quickly');
    const isCollision = vi.fn((id: string) => id === 'taken-otters-swim-quickly');

    expect(generateMeetingId(isCollision)).toBe('free-otters-swim-quickly');
    expect(isCollision.mock.calls).toEqual([['taken-otters-swim-quickly'], ['free-otters-swim-quickly']]);
  });

  it('gives up after 10 tries', () => {
    const isCollision = vi.fn(() => true);
    expect(() => generateMeetingId(isCollision)).toThrow('Failed to generate a unique meeting ID after 10 attempts');
    expect(isCollision).toHaveBeenCalledTimes(10);
  });

  it('gives a new meeting an ID that no other meeting has', () => {
    vi.mocked(humanId)
      .mockReturnValueOnce('brave-otters-swim-quickly')
      .mockReturnValueOnce('brave-otters-swim-quickly')
      .mockReturnValueOnce('calm-foxes-hide-quietly');
    const manager = new MeetingManager(new InMemoryStore());
    const chair = githubUser({ id: 1, login: 'chair' });

    expect(manager.create([chair]).id).toBe('brave-otters-swim-quickly');
    expect(manager.create([chair]).id).toBe('calm-foxes-hide-quietly');
  });

  it('only contains lowercase letters and hyphens', () => {
    for (let i = 0; i < 50; i++) {
      const id = generateMeetingId(() => false);
      expect(id).toMatch(/^[a-z]+(-[a-z]+)+$/);
    }
  });
});
