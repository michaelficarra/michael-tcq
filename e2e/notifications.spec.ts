import { test, expect } from './fixtures.js';
import {
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  addAgendaItem,
  startMeeting,
  addQueueEntry,
  raisePointOfOrder,
  advanceAgenda,
  openSecondContext,
  createStartedMeeting,
  expectDismissed,
  startDefaultPoll,
} from './helpers.js';
import { installNotificationMock, getNotifications, clearNotifications, setNotificationPermission } from './mocks.js';

/**
 * Browser-notification preferences.
 *
 * Displaying a notification is stubbed (`installNotificationMock`), whether
 * through the service worker or the `Notification` constructor, so each one
 * is recorded into `window.__notifications` and read back with
 * `getNotifications`. Permission is programmable per-test.
 *
 * The hook that fires notifications (`useMeetingNotifications`) lives on
 * the meeting page, so all tests navigate to a meeting first.
 */

test.describe('Notifications — permission flow', () => {
  test('first enabling notifications prompts for permission and persists when granted', async ({ page }) => {
    await installNotificationMock(page, 'default');
    // Configure the mock to grant permission when requestPermission is called.
    await page.addInitScript(() => {
      const Notif = (
        window as unknown as { Notification: { requestPermission: () => Promise<NotificationPermission> } }
      ).Notification;
      const original = Notif.requestPermission;
      Notif.requestPermission = async () => {
        const result: NotificationPermission = 'granted';
        await original.call(Notif); // no-op recording
        localStorage.setItem('permission-requests', String(Number(localStorage.getItem('permission-requests')) + 1));
        (
          window as unknown as { __setNotificationPermission: (p: NotificationPermission) => void }
        ).__setNotificationPermission(result);
        return result;
      };
    });

    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    const toggle = prefs.getByLabel('Notifications', { exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem('permission-requests'))).toBe('1');
  });

  test('first enabling notifications stays off when permission is denied', async ({ page }) => {
    await installNotificationMock(page, 'default');
    // Configure denial.
    await page.addInitScript(() => {
      const Notif = (
        window as unknown as { Notification: { requestPermission: () => Promise<NotificationPermission> } }
      ).Notification;
      Notif.requestPermission = async () => {
        localStorage.setItem('permission-requests', String(Number(localStorage.getItem('permission-requests')) + 1));
        (
          window as unknown as { __setNotificationPermission: (p: NotificationPermission) => void }
        ).__setNotificationPermission('denied');
        return 'denied';
      };
    });

    await createMeeting(page);
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    const toggle = prefs.getByLabel('Notifications', { exact: true });
    // .check() asserts the box becomes checked, which doesn't happen here
    // (denial flips it back off). Use a raw click and assert the end state,
    // once the browser has been asked.
    await toggle.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('permission-requests'))).toBe('1');
    await expect(toggle).not.toBeChecked();
  });

  test('revoking permission later self-heals the preference back to off', async ({ page }) => {
    await installNotificationMock(page, 'granted');
    await createMeeting(page);
    // Turn the toggle on.
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    const toggle = prefs.getByLabel('Notifications', { exact: true });
    await toggle.check();
    await expect(toggle).toBeChecked();
    await page.locator('body').press('Escape');
    await expectDismissed(page, 'Preferences');

    // Now revoke at the browser level and trigger a state change in-page.
    await setNotificationPermission(page, 'denied');
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item', 'admin');

    // Re-open Preferences — the toggle should have flipped off without any
    // notification firing.
    await page.locator('body').press(',');
    await expect(prefs.getByLabel('Notifications', { exact: true })).not.toBeChecked();
    const fired = await getNotifications(page);
    expect(fired).toEqual([]);
  });
});

test.describe('Notifications — events', () => {
  test("a notification fires when the user's queue entry reaches the head", async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Ahead of Bob');
    const bob = await openSecondContext(browser, meetingId, {
      asUser: 'bob',
      init: (context) => installNotificationMock(context, 'granted'),
    });
    try {
      await bob.page.locator('body').press(',');
      await bob.page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
      await bob.page.locator('body').press('Escape');
      await goToQueueTab(bob.page);
      await clearNotifications(bob.page);

      // Behind someone else, Bob isn't up next yet.
      await addQueueEntry(bob.page, 'New Topic', "Bob's topic");
      await expect(bob.page.getByRole('list', { name: 'Queued speakers' })).toContainText("Bob's topic");
      expect(await getNotifications(bob.page)).toEqual([]);

      // Once the entry ahead is called, Bob's is the head of the queue.
      await page.getByRole('button', { name: 'Next speaker' }).click();
      await expect.poll(async () => (await getNotifications(bob.page)).map((n) => n.title)).toEqual(['You’re up next']);
    } finally {
      await bob.context.close();
    }
  });

  test('a notification fires when a chair calls the user to speak', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, {
      asUser: 'bob',
      init: (context) => installNotificationMock(context, 'granted'),
    });
    try {
      await bob.page.locator('body').press(',');
      await bob.page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
      await bob.page.locator('body').press('Escape');
      await goToQueueTab(bob.page);
      await addQueueEntry(bob.page, 'New Topic', "Bob's topic");
      await expect.poll(async () => (await getNotifications(bob.page)).map((n) => n.title)).toEqual(['You’re up next']);
      await clearNotifications(bob.page);

      // Bob already knows that the entry is next, and now hears that it has been called.
      await page.getByRole('button', { name: 'Next speaker' }).click();
      await expect
        .poll(async () => (await getNotifications(bob.page)).map((n) => [n.title, n.options?.body]))
        .toEqual([['It’s your turn to speak', "Bob's topic"]]);
    } finally {
      await bob.context.close();
    }
  });

  test('"Meeting started" notification fires on the initial transition; agenda-advance does not also fire', async ({
    page,
  }) => {
    await installNotificationMock(page, 'granted');
    await createMeeting(page);

    // Admin enables notifications.
    await page.locator('body').press(',');
    await page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
    await page.locator('body').press('Escape');

    await goToAgendaTab(page);
    await addAgendaItem(page, 'First', 'admin');
    await clearNotifications(page);
    await startMeeting(page);

    await expect
      .poll(async () => (await getNotifications(page)).some((n) => n.title === 'Meeting started'))
      .toBeTruthy();
    // Mutually exclusive: no "Agenda advanced" notification on the first transition.
    const fired = await getNotifications(page);
    expect(fired.some((n) => n.title === 'Agenda advanced')).toBe(false);
  });

  test('"Agenda advanced" notification fires on subsequent advances', async ({ page }) => {
    await installNotificationMock(page, 'granted');
    const meetingId = await createMeeting(page);

    await page.locator('body').press(',');
    await page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
    await page.locator('body').press('Escape');

    await goToAgendaTab(page);
    await addAgendaItem(page, 'First', 'admin');
    await addAgendaItem(page, 'Second', 'admin');
    await startMeeting(page);

    // Clear after the initial "Meeting started" fires.
    await clearNotifications(page);
    await advanceAgenda(page);
    await expect
      .poll(async () => (await getNotifications(page)).some((n) => n.title === 'Agenda advanced'))
      .toBeTruthy();

    // It's shown through the service worker, tagged with the meeting so
    // other tabs' copies replace it, and clicking it leads to the meeting.
    const advanced = (await getNotifications(page)).find((n) => n.title === 'Agenda advanced')!;
    expect(advanced.via).toBe('service-worker');
    expect(advanced.options?.tag).toMatch(new RegExp(`^${meetingId}:agenda-advanced:`));
    expect(advanced.options?.data).toEqual({ url: `/meeting/${meetingId}` });
  });

  test('every open tab of a meeting tags the same event identically', async ({ page }) => {
    await installNotificationMock(page, 'granted');
    const meetingId = await createMeeting(page);

    await page.locator('body').press(',');
    await page.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
    await page.locator('body').press('Escape');

    await goToAgendaTab(page);
    await addAgendaItem(page, 'First', 'admin');
    await addAgendaItem(page, 'Second', 'admin');
    await startMeeting(page);

    // A second tab in the same browser shares the notification preference.
    const secondTab = await page.context().newPage();
    await installNotificationMock(secondTab, 'granted');
    await secondTab.goto(`/meeting/${encodeURIComponent(meetingId)}`);
    await expect(secondTab.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

    await clearNotifications(page);
    await advanceAgenda(page);

    const advancedTag = async (tab: typeof page) =>
      (await getNotifications(tab)).find((n) => n.title === 'Agenda advanced')?.options?.tag;
    await expect.poll(() => advancedTag(page)).toBeTruthy();
    await expect.poll(() => advancedTag(secondTab)).toBe(await advancedTag(page));
  });

  test('"Poll started" notification fires for participants but not the chair who started it', async ({
    page,
    browser,
  }) => {
    await installNotificationMock(page, 'granted');
    const meetingId = await createStartedMeeting(page);

    // Admin enables notifications too — to verify they're NOT notified of the
    // poll, though they are of the point of order that follows it.
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Notifications', { exact: true }).check();
    await prefs.getByLabel('When a Point of Order is raised').check();
    await page.locator('body').press('Escape');

    // Bob joins from his own context, with the notification mock installed
    // before its first navigation.
    const { context: bobContext, page: bobPage } = await openSecondContext(browser, meetingId, {
      asUser: 'bob',
      init: (context) => installNotificationMock(context, 'granted'),
    });
    try {
      // Notifications fire on changes to the meeting, so Bob must have it
      // loaded before the poll starts: a poll already present in the state he
      // loads is not a change.
      await expect(bobPage.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      // Bob enables notifications.
      await bobPage.locator('body').press(',');
      await bobPage.getByRole('dialog', { name: 'Preferences' }).getByLabel('Notifications', { exact: true }).check();
      await bobPage.locator('body').press('Escape');

      await clearNotifications(page);
      await clearNotifications(bobPage);

      // Admin starts a poll.
      await startDefaultPoll(page);

      // Bob receives the notification.
      await expect
        .poll(async () => (await getNotifications(bobPage)).some((n) => n.title === 'Poll started'))
        .toBeTruthy();
      // Admin (the chair who started it) does not: the first that Admin hears
      // of is something that happens later.
      await raisePointOfOrder(bobPage, 'What are we voting on?');
      await expect.poll(async () => (await getNotifications(page)).map((n) => n.title)).toEqual(['Point of Order']);
    } finally {
      await bobContext.close();
    }
  });

  test('point-of-order and overrun notifications are off by default', async ({ page }) => {
    await installNotificationMock(page, 'granted');
    await createMeeting(page);

    // Admin enables the top-level toggle. Per-event toggles default to on
    // EXCEPT point-of-order and agenda-item-overrun (off by default).
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Notifications', { exact: true }).check();
    await expect(prefs.getByLabel('When a Point of Order is raised')).not.toBeChecked();
    await expect(prefs.getByLabel('When the current agenda item goes over its estimate')).not.toBeChecked();
  });

  test('point-of-order notification fires when enabled and another user raises one', async ({ page, browser }) => {
    await installNotificationMock(page, 'granted');
    const meetingId = await createStartedMeeting(page);

    // Admin enables notifications, and turns on those of points of order.
    await page.locator('body').press(',');
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await prefs.getByLabel('Notifications', { exact: true }).check();
    await prefs.getByLabel('When a Point of Order is raised').check();
    await page.locator('body').press('Escape');

    // Bob (second context) raises a point of order. We don't need the
    // notification mock in bob's context since we're only asserting admin's
    // notifications, so openSecondContext is fine here.
    const { context: bobContext, page: bobPage } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await raisePointOfOrder(bobPage, 'Off topic');

      await expect
        .poll(async () => (await getNotifications(page)).some((n) => n.title === 'Point of Order'))
        .toBeTruthy();
    } finally {
      await bobContext.close();
    }
  });
});
