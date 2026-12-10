/**
 * PRD → Limits. Each test acts as a fresh, non-admin user (`rl-<random>`),
 * since rate limits are per user, last a day, and don't apply to the
 * default `admin` user.
 */

import { test, expect, type Page } from '@playwright/test';
import { io } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import {
  addAgendaItem,
  addQueueEntry,
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  openNewMeeting,
  openSecondContext,
  startMeeting,
  switchUser,
  waitForHomePage,
} from './helpers.js';

/** A username no other test (or run) uses. */
function freshUsername(): string {
  return `rl-${Math.random().toString(36).slice(2, 10)}`;
}

/** Sign in as a fresh user and return their username. */
async function signInAsFreshUser(page: Page): Promise<string> {
  const username = freshUsername();
  await waitForHomePage(page);
  await switchUser(page, username);
  return username;
}

test.describe('Rate limits', () => {
  test('a user who has created 5 meetings today is told when they can create another', async ({ page }) => {
    const username = await signInAsFreshUser(page);
    for (let i = 0; i < 5; i++) {
      const res = await page.request.post('/api/meetings', { data: { chairs: [{ handle: username }] } });
      expect(res.status()).toBe(201);
    }

    const popover = await openNewMeeting(page);
    await popover.getByRole('button', { name: 'Start meeting' }).click();

    await expect(page.getByRole('alert')).toContainText(
      'You can create at most 5 meetings a day. Try again in 24 hours.',
    );
    await expect(page).not.toHaveURL(/\/meeting\//);
    // The popover stays open, keeping what the user typed.
    await expect(popover).toBeVisible();
  });

  test('a chair who has imported 15 agendas today is told when they can import another', async ({ page }) => {
    await signInAsFreshUser(page);
    const meetingId = await createMeeting(page);
    const source = JSON.stringify([{ type: 'topic', name: 'Imported' }]);
    for (let i = 0; i < 15; i++) {
      const res = await page.request.post(`/api/meetings/${encodeURIComponent(meetingId)}/import-agenda-file`, {
        data: { source },
      });
      expect(res.status()).toBe(200);
    }

    await goToAgendaTab(page);
    await page.getByLabel('Agenda file').setInputFiles({
      name: 'agenda.json',
      mimeType: 'application/json',
      buffer: Buffer.from(source),
    });

    await expect(page.getByRole('alert')).toContainText('You can import at most 15 agendas a day. Try again in');
  });
});

test.describe('Size limits', () => {
  test('a poll can have at most 50 options', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 1');
    await startMeeting(page);
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const dialog = page.getByRole('dialog');
    const add = dialog.getByRole('button', { name: '+ Add Option' });

    while (await add.isEnabled()) await add.click();

    await expect(dialog.getByLabel('Option label')).toHaveCount(50);
    await expect(add).toHaveAttribute('title', 'A poll can have at most 50 options');
  });
});

test.describe('Per-meeting limits', () => {
  test('a participant who is not a chair can have at most 30 entries in the queue', async ({ page, browser }) => {
    const meetingId = await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 1');
    await startMeeting(page);

    const username = freshUsername();
    const { context, page: participant } = await openSecondContext(browser, meetingId, { asUser: username });
    try {
      // Fill the participant's share of the queue over a socket of their
      // own: through the UI, each entry is two actions, which would run
      // into the per-user rate limit.
      const baseURL = new URL(participant.url()).origin;
      const cookie = (await context.cookies())
        .filter((c) => baseURL.includes(c.domain))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');
      const socket = io(baseURL, { transports: ['websocket'], extraHeaders: { cookie }, parser: msgpackParser });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('state', () => resolve());
          socket.once('connect_error', reject);
          socket.emit('join', meetingId);
        });
        for (let i = 0; i < 30; i++) {
          const ack = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
            socket.emit('queue:add', { type: 'topic', topic: `Topic ${i}` }, resolve),
          );
          expect(ack).toEqual({ ok: true });
        }
      } finally {
        socket.disconnect();
      }

      await goToQueueTab(participant);
      await expect(participant.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(30);
      await addQueueEntry(participant, 'New Topic');

      await expect(participant.getByRole('alert')).toContainText('You can have at most 30 entries in the queue');
    } finally {
      await context.close();
    }
  });
});
