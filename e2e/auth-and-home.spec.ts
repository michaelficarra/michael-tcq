import { test, expect, type Page } from './fixtures.js';
import {
  waitForHomePage,
  createMeeting,
  switchUser,
  goToAgendaTab,
  addAgendaItem,
  startMeeting,
  advanceAgenda,
  openMeeting,
  openManageChairs,
  openNewMeeting,
  openSecondContext,
  expectNavTabsLevelWith,
  freshUsername,
} from './helpers.js';

test.describe('Authentication / Login', () => {
  test('mock auth auto-logs in as default user', async ({ page }) => {
    await waitForHomePage(page);
    // The nav bar should show the "Admin" display name
    await expect(page.getByRole('navigation')).toContainText('Admin');
  });

  test('unauthenticated users see the login page', async ({ page }) => {
    // Log out first to clear mock auth
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();
    // In mock-auth (dev) mode the single login button is the distinct teal
    // "Enter dev mode" button rather than a real provider button.
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();
  });

  test('after logout, visiting / shows the login page', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Explicitly navigate to / again
    await page.goto('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();
  });

  test('visiting /auth/github re-authenticates after logout', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Re-authenticate via the mock auth flow
    await page.goto('/auth/github');
    await waitForHomePage(page);
    await expect(page.getByRole('navigation')).toContainText('Admin');
  });

  test('logging in from a meeting deep-link returns to that meeting', async ({ page }) => {
    // Create a meeting while logged in so we have a real id, then log out
    // and deep-link back to it — the LoginPage should preserve the URL so
    // clicking the dev-mode login button returns us to the same meeting page
    // instead of the home page.
    const id = await createMeeting(page);
    await page.goto('/auth/logout');
    await page.waitForURL('/');

    await page.goto(`/meeting/${encodeURIComponent(id)}`);
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();

    await page.getByRole('link', { name: 'Enter dev mode' }).click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    // The meeting page renders (Queue tab is the default).
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
  });

  test("a signed-out visitor at a meeting's link sees which meeting it is, and that it is live", async ({
    page,
    browser,
  }) => {
    // This page stays in the meeting, which keeps it live.
    const id = await createMeeting(page, { title: 'TC39 112th plenary' });
    await expect(page.getByTitle('Connected — 1 active participant connection')).toBeVisible();

    const context = await browser.newContext();
    const visitor = await context.newPage();
    await visitor.goto('/auth/logout');
    await visitor.waitForURL('/');
    await visitor.goto(`/meeting/${encodeURIComponent(id)}`);
    await expect(visitor.getByRole('heading', { level: 1, name: 'TC39 112th plenary' })).toBeVisible();
    await expect(visitor.getByTitle('1 active participant connection')).toContainText('Live(1)');
    await expect(visitor.getByText('Welcome to TCQ')).toHaveCount(0);

    await visitor.getByRole('link', { name: 'Enter dev mode' }).click();
    await expect(visitor.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
    await context.close();
  });

  test('a signed-out visitor at a link to no meeting is told before signing in', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await page.goto('/meeting/no-such-meeting');
    const heading = page.getByRole('heading', { level: 1, name: 'There’s no meeting called “no-such-meeting”' });
    await expect(heading).toBeVisible();

    // Signing in leads to the same news, now with a way to correct the ID.
    await page.getByRole('link', { name: 'Enter dev mode' }).click();
    await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toHaveValue('no-such-meeting');
    await expect(heading).toBeVisible();
  });

  test('the sign-in page fits the narrowest phones without scrolling sideways', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await page.goto(`/meeting/${'a'.repeat(200)}`);
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();
    expect(await page.getByRole('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

/**
 * Regression coverage for #57 — "dual y scroll".
 *
 * The app is a fixed-height shell: <html>, <body> and #root are all pinned,
 * and each page owns exactly one internal <main> scroller. When a page sized
 * itself with `min-h-screen` (100vh) it exceeded #root's 100dvh on any browser
 * with retracting chrome, spilled out, and produced a second document-level
 * scrollbar alongside the inner one.
 *
 * jsdom performs no layout, so these invariants can only be checked in a real
 * browser — the unit suite in packages/client/src/App.test.tsx guards the
 * classes, and these guard the actual behaviour.
 *
 * Caveat worth knowing before trusting these: the 100vh/100dvh divergence
 * itself is NOT reproducible here. It needs retracting browser chrome, which
 * no Playwright engine emulates — headless, the two units always resolve
 * equal. So what these cover is the *consequences* that are reproducible: the
 * shell pins overflow so the document can never scroll, and each page keeps a
 * working internal scroller. The "root uses h-dvh, not min-h-screen" half of
 * the fix is guarded by the unit test instead.
 */
test.describe('Full-height page scrolling', () => {
  // True when the document itself has somewhere to scroll — i.e. a
  // document-level scrollbar, which this app must never produce.
  const documentScrolls = (page: Page) =>
    page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollHeight > root.clientHeight || document.body.scrollHeight > document.body.clientHeight;
    });

  test('the shell pins overflow so the document can never scroll', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await page.setViewportSize({ width: 600, height: 400 });
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();

    // Previously <html> set only `overflow-x: hidden`, leaving overflow-y at
    // `visible` — which the spec then computes to `auto`, making the document
    // a scroll container and letting any spill become a second scrollbar.
    // All three levels must now be pinned on both axes. #root uses `clip`
    // rather than `hidden` so that it isn't a scroll container at all (#61):
    // `hidden` still permits programmatic scrolling, e.g. by `scrollIntoView`.
    const overflow = await page.evaluate(() => {
      const read = (el: Element) => {
        const s = getComputedStyle(el);
        return `${s.overflowX}/${s.overflowY}`;
      };
      return {
        html: read(document.documentElement),
        body: read(document.body),
        root: read(document.getElementById('root')!),
      };
    });
    expect(overflow).toEqual({ html: 'hidden/hidden', body: 'hidden/hidden', root: 'clip/clip' });

    // #root must also be the containing block for absolutely positioned
    // descendants; otherwise they escape its clipping and can still give the
    // document scrollable overflow.
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('root')!).position)).toBe('relative');

    expect(await documentScrolls(page)).toBe(false);
  });

  test('the login card stays reachable when it overflows a short viewport', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Short enough that the card genuinely exceeds the available height, so
    // the internal scroller has to engage.
    await page.setViewportSize({ width: 600, height: 200 });
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();

    const main = page.getByRole('main');
    // The <main> — not the document — absorbs the overflow.
    const overflows = await main.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(overflows).toBe(true);
    expect(await documentScrolls(page)).toBe(false);

    // And the overflow is actually reachable. This is what `m-auto` buys over
    // `justify-center`, which would strand the top of the card above the
    // scrollport's origin where scrollTop can never reach it.
    const scrolledTo = await main.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(scrolledTo).toBeGreaterThan(0);
    // The sign-in button is the bottom-most content — scrolling must expose it.
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeInViewport();
  });

  test('the home page does not produce a document-level scrollbar', async ({ page }) => {
    // Same shell invariant on an authenticated route.
    await waitForHomePage(page);
    await page.setViewportSize({ width: 600, height: 400 });
    await expect(joinField(page)).toBeVisible();

    expect(await documentScrolls(page)).toBe(false);
  });
});

/** The home page's field for joining a meeting by link or ID. */
function joinField(page: Page) {
  return page.getByRole('textbox', { name: 'Meeting link or ID' });
}

/** The home page's button that opens the New meeting popover. */
function newMeetingButton(page: Page) {
  return page.getByRole('button', { name: 'New meeting' });
}

test.describe('Home Page', () => {
  test('joins or starts a meeting from one row', async ({ page }) => {
    await waitForHomePage(page);
    const join = page.getByRole('button', { name: 'Join' });
    await expect(join).toBeVisible();
    await expect(newMeetingButton(page)).toBeVisible();
    // The title is asked for only once New meeting is pressed.
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The field, Join, and New meeting share one row.
    const [field, joinBox, newBox] = await Promise.all(
      [joinField(page), join, newMeetingButton(page)].map((locator) => locator.boundingBox()),
    );
    const middle = (box: typeof field) => box!.y + box!.height / 2;
    expect(Math.abs(middle(joinBox) - middle(field))).toBeLessThanOrEqual(1);
    expect(Math.abs(middle(newBox) - middle(field))).toBeLessThanOrEqual(1);
    expect(newBox!.x).toBeGreaterThan(joinBox!.x);
  });

  test('on a phone, New meeting moves below the field without widening the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForHomePage(page);
    const [field, newBox] = await Promise.all([joinField(page).boundingBox(), newMeetingButton(page).boundingBox()]);
    expect(newBox!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
    // It spans the row, beneath the field and Join.
    expect(newBox!.x).toBeCloseTo(field!.x, 0);
    const main = page.getByRole('main');
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test('Join shows error for non-existent meeting ID', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('textbox', { name: 'Meeting link or ID' }).fill('nonexistent-meeting-id');
    await page.getByRole('button', { name: 'Join' }).click();
    await expect(page.getByText('Meeting not found')).toBeVisible();
  });

  test('Join opens the meeting a pasted link points to', async ({ page, baseURL }) => {
    const id = await createMeeting(page);
    await waitForHomePage(page);
    await page
      .getByRole('textbox', { name: 'Meeting link or ID' })
      .fill(`${baseURL}/meeting/${encodeURIComponent(id)}#agenda`);
    await page.getByRole('button', { name: 'Join' }).click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
  });

  test('"Start meeting" creates a meeting and redirects', async ({ page }) => {
    const id = await createMeeting(page);
    expect(id).toBeTruthy();
    expect(page.url()).toContain(`/meeting/${encodeURIComponent(id)}`);
  });

  test.describe('New meeting popover', () => {
    test('opens with its title field focused', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await expect(newMeetingButton(page)).toHaveAttribute('aria-expanded', 'true');
      await expect(popover.getByLabel('Title')).toBeFocused();
      await expect(popover.getByText("You'll be its first chair, and can rename it later.")).toBeVisible();
    });

    test('sits below its button, lined up with its right edge', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      const [button, box] = await Promise.all([newMeetingButton(page).boundingBox(), popover.boundingBox()]);
      expect(box!.y).toBeGreaterThan(button!.y + button!.height);
      expect(box!.x + box!.width).toBeCloseTo(button!.x + button!.width, 0);
    });

    test('Enter in the title field creates the meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await popover.getByLabel('Title').fill('E2E plenary');
      await popover.getByLabel('Title').press('Enter');
      await page.waitForURL(/\/meeting\/[^#]+#agenda$/);
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
    });

    test('Esc closes it and returns focus to New meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await page.keyboard.press('Escape');
      await expect(popover).toHaveCount(0);
      await expect(newMeetingButton(page)).toBeFocused();
      await expect(newMeetingButton(page)).toHaveAttribute('aria-expanded', 'false');
    });

    test('Cancel closes it and returns focus to New meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await popover.getByRole('button', { name: 'Cancel' }).click();
      await expect(popover).toHaveCount(0);
      await expect(newMeetingButton(page)).toBeFocused();
    });

    test('clicking outside it closes it', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await page.getByRole('main').click({ position: { x: 5, y: 5 } });
      await expect(popover).toHaveCount(0);
    });

    test('pressing New meeting again closes it rather than reopening it', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await newMeetingButton(page).click();
      await expect(popover).toHaveCount(0);
    });

    test('opens with an empty title each time', async ({ page }) => {
      await waitForHomePage(page);
      let popover = await openNewMeeting(page);
      await popover.getByLabel('Title').fill('Abandoned');
      await popover.getByRole('button', { name: 'Cancel' }).click();
      popover = await openNewMeeting(page);
      await expect(popover.getByLabel('Title')).toHaveValue('');
    });
  });

  test('has Home and Help tabs', async ({ page }) => {
    await waitForHomePage(page);
    await expect(page.getByRole('tab', { name: 'Home' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Help' })).toBeVisible();
  });

  test('clicking Help tab shows help content', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Help' }).click();
    // Help tab should now be selected and show help content
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    // The URL fragment tracks the active tab so the view is bookmarkable.
    await expect(page).toHaveURL(/#help$/);
    // The Home tab's content is replaced.
    await expect(joinField(page)).not.toBeVisible();
  });

  test('visiting /#help directly lands on the Help tab', async ({ page }) => {
    // Note: don't use waitForHomePage here — it goto('/') and would clobber the hash.
    await page.goto('/#help');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    await expect(joinField(page)).not.toBeVisible();
  });

  test('the active-tab underline slides to align with the selected tab', async ({ page }) => {
    await waitForHomePage(page);

    // The sliding underline is the decorative aria-hidden element inside the tablist.
    const indicator = page.getByRole('tablist', { name: 'Home views' }).locator('[aria-hidden="true"]');

    // Polls until the underline has settled aligned to the named tab — i.e. its x and
    // width match the tab's (within a px or two). This both waits out the slide animation
    // and ignores the underline's 0-width initial state, then returns the settled left x.
    const settledUnderTab = async (tabName: string): Promise<number> => {
      let x = NaN;
      await expect
        .poll(async () => {
          const tab = await page.getByRole('tab', { name: tabName }).boundingBox();
          const ind = await indicator.boundingBox();
          if (!tab || !ind) return false;
          x = ind.x;
          return Math.abs(ind.x - tab.x) <= 2 && Math.abs(ind.width - tab.width) <= 2;
        })
        .toBe(true);
      return x;
    };

    // Initially the underline sits under the default-active Home tab.
    const homeX = await settledUnderTab('Home');

    // Switching to Help moves the underline rightward to sit under the Help tab.
    await page.getByRole('tab', { name: 'Help' }).click();
    const helpX = await settledUnderTab('Help');

    // It actually moved (slid) rightward, rather than staying put.
    expect(helpX).toBeGreaterThan(homeX);
  });

  test('the tab labels sit level with the logo and the user name', async ({ page }) => {
    await waitForHomePage(page);

    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expectNavTabsLevelWith(page, [
      nav.getByText('TCQ', { exact: true }),
      nav.getByRole('button', { name: 'Admin', exact: true }),
    ]);
  });

  // Tabs are rendered as <a href="#…"> so that the browser's "open in new
  // tab" gestures work on them; the React onClick handler only intercepts a
  // plain left-click. This uses Ctrl/Cmd-click, which every engine Playwright
  // drives opens in a new tab. Middle-click needs nothing more from the app
  // than the link itself, and headless WebKit follows it in the same tab.
  test('Ctrl/Cmd-clicking a tab opens that view in a new browser tab without changing the current one', async ({
    page,
    context,
  }) => {
    await waitForHomePage(page);

    const newPagePromise = context.waitForEvent('page');
    await page.getByRole('tab', { name: 'Help' }).click({ modifiers: ['ControlOrMeta'] });
    const newPage = await newPagePromise;
    await newPage.waitForLoadState();

    // The new tab lands on the Help view (via hash → tab init in HomePage).
    await expect(newPage).toHaveURL(/#help$/);
    await expect(newPage.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');

    // The original tab is unaffected — still on Home.
    await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');

    await newPage.close();
  });
});

/**
 * The server learns that a page has left a meeting a moment later, so the home
 * page that replaced it may still count its own connection. The home page asks
 * again every 10 seconds, so expectations about who is connected wait longer.
 */
const UNTIL_REFRESHED = { timeout: 15_000 };

/** The home page's list of live meetings. */
function liveNow(page: Page) {
  return page.getByRole('region', { name: 'Live now' });
}

/** The home page's list of meetings nobody is connected to. */
function recent(page: Page) {
  return page.getByRole('region', { name: 'Recent' });
}

test.describe('Live now and Recent meetings', () => {
  test('are hidden for a user with no associated meetings', async ({ page }) => {
    await waitForHomePage(page);
    // The lists are empty from the moment the user changes, so wait for the
    // server to say what is in them.
    const answered = page.waitForResponse(async (response) => {
      if (!response.url().endsWith('/api/my-meetings')) return false;
      return (await response.json()).length === 0;
    });
    await switchUser(page, freshUsername());
    await answered;
    await expect(page.getByRole('heading', { name: 'Live now' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
  });

  test('list a meeting the user just left under Recent, linked to it', async ({ page }) => {
    // Default mock auth user ('admin') is the chair of the new meeting, so
    // their UserKey lands in `meeting.users` and the lists surface it. Left
    // untitled, the meeting's link is named by its unique ID.
    const id = await createMeeting(page, { title: '' });
    await waitForHomePage(page);
    const link = recent(page).getByRole('link', { name: id });
    await expect(link).toBeVisible(UNTIL_REFRESHED);
    await link.click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    expect(page.url()).toContain(`/meeting/${encodeURIComponent(id)}`);
  });

  test("open a recent meeting from its row's Rejoin button", async ({ page }) => {
    // A user of this test's own, so meetings that parallel tests create don't
    // join the lists and shift the row as it's clicked.
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    const id = await createMeeting(page, { title: '' });
    await waitForHomePage(page);
    const rejoin = recent(page)
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: id }) })
      .getByText('Rejoin');
    // The button is drawn under the title link's overlay, which takes the
    // click; forcing skips Playwright's refusal to click a covered element.
    await rejoin.click({ force: true });
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
  });

  test('show when a meeting nobody has open was last active', async ({ page }) => {
    await waitForHomePage(page);
    // Created over REST, so nobody ever joins it.
    const res = await page.request.post('/api/meetings', { data: { chairs: [{ handle: 'admin' }] } });
    expect(res.ok()).toBe(true);
    const { id } = await res.json();

    await waitForHomePage(page);
    const row = recent(page)
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: id }) });
    await expect(row.locator('time')).toBeVisible();
    await expect(liveNow(page).getByRole('link', { name: id })).toHaveCount(0);
  });

  test('list a meeting under Live now, with its connection count, while anyone has it open', async ({
    page,
    browser,
  }) => {
    const id = await createMeeting(page, { title: '' });
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      // Leaving the meeting leaves the second context as its only connection.
      await waitForHomePage(page);
      const row = liveNow(page)
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      await expect(row).toContainText('Live · 1 connected', UNTIL_REFRESHED);
      await expect(row.getByText('Chair', { exact: true })).toBeVisible();
      await expect(row).toContainText('Rejoin');
      await expect(row).not.toContainText('Now:');
      await expect(recent(page).getByRole('link', { name: id })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test("show a live meeting's agenda item under discussion", async ({ page, browser }) => {
    const id = await createMeeting(page, { title: '' });
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers for **Stage 4**');
    await startMeeting(page);
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      await waitForHomePage(page);
      const row = liveNow(page)
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      await expect(row).toContainText('Now: Iterator helpers for Stage 4');
    } finally {
      await second.context.close();
    }
  });

  test("give a live meeting's title the whole row on a phone, with its status beside Rejoin", async ({
    page,
    browser,
  }) => {
    const id = await createMeeting(page, { title: '' });
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers');
    await startMeeting(page);
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      await page.setViewportSize({ width: 390, height: 844 });
      await waitForHomePage(page);
      const row = liveNow(page)
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      const title = row.getByRole('link', { name: id });
      const status = row.getByText('Live · 1 connected');
      const now = row.getByText('Now: Iterator helpers');
      const rejoin = row.getByText('Rejoin');
      await expect(status).toBeVisible(UNTIL_REFRESHED);

      // Retried, as the page takes a moment to lay itself out anew.
      await expect(async () => {
        const [statusBox, nowBox, rejoinBox] = await Promise.all(
          [status, now, rejoin].map((locator) => locator.boundingBox()),
        );
        const middle = (box: typeof statusBox) => box!.y + box!.height / 2;
        expect(statusBox!.y).toBeGreaterThanOrEqual(nowBox!.y + nowBox!.height);
        expect(Math.abs(middle(statusBox) - middle(rejoinBox))).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 5_000 });

      // A wider window moves the status up beside the title.
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(async () => {
        const [statusBox, titleBox, nowBox] = await Promise.all(
          [status, title, now].map((locator) => locator.boundingBox()),
        );
        expect(statusBox!.y + statusBox!.height).toBeLessThanOrEqual(nowBox!.y);
        expect(statusBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
        expect(statusBox!.y + statusBox!.height).toBeGreaterThan(titleBox!.y);
      }).toPass({ timeout: 5_000 });
    } finally {
      await second.context.close();
    }
  });

  test('tag a meeting Presenter for whoever presents in it, and leave it untagged for someone who only joined', async ({
    page,
    browser,
  }) => {
    // Long enough that, on a phone, its tag may not fit beside it. The
    // browser projects share a server, so each finds its own row by link.
    const id = await createMeeting(page, { title: 'ECMA-262 editors’ call' });
    const linkTo = (p: Page) => p.locator(`a[href="/meeting/${id}"]`);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers', 'homepresenter');
    const attendee = await openSecondContext(browser, id, { asUser: 'homeattendee' });
    try {
      await expect(attendee.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      // The chair still has the meeting open, so it's live.
      await waitForHomePage(attendee.page);
      const row = liveNow(attendee.page)
        .getByRole('listitem')
        .filter({ has: linkTo(attendee.page) });
      await expect(row).toContainText('Live · 1 connected', UNTIL_REFRESHED);
      await expect(row.getByText(/^(Chair|Presenter)$/)).toHaveCount(0);
    } finally {
      await attendee.context.close();
    }

    await waitForHomePage(page);
    await switchUser(page, 'homepresenter');
    const row = recent(page)
      .getByRole('listitem')
      .filter({ has: linkTo(page) });
    const tag = row.getByText('Presenter', { exact: true });
    await expect(tag).toBeVisible(UNTIL_REFRESHED);
    await expect(row.getByText('Chair', { exact: true })).toHaveCount(0);

    // On a phone the tag sits beside the title or, when it doesn't fit, on a
    // line of its own, flush with the title.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(async () => {
      const [titleBox, tagBox] = await Promise.all([linkTo(page).boundingBox(), tag.boundingBox()]);
      if (tagBox!.y >= titleBox!.y + titleBox!.height) {
        expect(tagBox!.x).toBeCloseTo(titleBox!.x, 0);
      } else {
        expect(tagBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width);
      }
    }).toPass({ timeout: 5_000 });
  });

  test('list a concluded meeting under Recent, even while someone has it open', async ({ page, browser }) => {
    const id = await createMeeting(page, { title: '' });
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Closing remarks');
    await startMeeting(page);
    await advanceAgenda(page);
    await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      await waitForHomePage(page);
      await expect(recent(page).getByRole('link', { name: id })).toBeVisible();
      await expect(liveNow(page).getByRole('link', { name: id })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Admin Tab', () => {
  // Default mock-auth user is "admin" and `.env.test` sets ADMIN_USERNAMES=admin,
  // so the test browser starts logged in as an admin. Switching to any other
  // login (e.g. "testuser") gives us a non-admin to exercise the hidden case.

  test('Admin tab is visible for admin users', async ({ page }) => {
    await waitForHomePage(page);
    await expect(page.getByRole('tab', { name: 'Admin' })).toBeVisible();
  });

  test('clicking Admin tab shows Active Meetings and Diagnostics panels', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveAttribute('aria-selected', 'true');
    // The two panels (with their renamed headers — no "Admin —" prefix) replace the Home tab's content
    await expect(page.getByRole('heading', { name: 'Active Meetings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Diagnostics' })).toBeVisible();
    await expect(joinField(page)).not.toBeVisible();
  });

  test("Active Meetings lists each meeting's last activity alongside its last connection", async ({ page }) => {
    const id = await createMeeting(page);
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();

    await expect(page.getByRole('columnheader', { name: 'Last Connection' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Last Activity' })).toBeVisible();
    // Creating the meeting counts as activity, so its Last Activity cell
    // (the 4th column) shows a time.
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: id }) });
    await expect(row.getByRole('cell').nth(3).locator('time')).toBeVisible();
  });

  test('Admin tab is hidden for non-admin users', async ({ page }) => {
    await waitForHomePage(page);
    await switchUser(page, 'testuser');
    // The Admin tab button is conditionally rendered, so it isn't in the DOM at all —
    // toHaveCount(0) is more reliable than not.toBeVisible() for absent elements.
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveCount(0);
    // The other two tabs are still present.
    await expect(page.getByRole('tab', { name: 'Home' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Help' })).toBeVisible();
  });

  test('losing admin status while on Admin tab falls back to Home', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    await expect(page.getByRole('heading', { name: 'Active Meetings' })).toBeVisible();
    // Switching user triggers a full page reload, so the new HomePage instance
    // initialises with activeTab='home'. (If the fallback ever needs to handle
    // an in-place admin downgrade, the useEffect in HomePage covers it too.)
    await switchUser(page, 'testuser');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveCount(0);
    await expect(joinField(page)).toBeVisible();
  });

  test('visiting /#admin directly lands on the Admin tab for admin users', async ({ page }) => {
    // Note: don't use waitForHomePage here — it goto('/') and would clobber the hash.
    await page.goto('/#admin');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Active Meetings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Diagnostics' })).toBeVisible();
  });

  test('visiting /#admin as a non-admin falls back to the Home view', async ({ page }) => {
    // Switch to a non-admin user first, then try to deep-link to /#admin.
    await waitForHomePage(page);
    await switchUser(page, 'testuser');
    await page.goto('/#admin');
    // The Admin tab button isn't rendered and the Home view shows
    // instead. The URL hash isn't asserted: depending on whether the browser
    // treats the goto as a hashchange (in-session correction triggers and the
    // hash flips back to #home) or a full reload (no rewrite on initial mount,
    // hash stays #admin), either is acceptable — what matters is that the
    // user sees the Home view rather than a broken Admin one.
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveCount(0);
    await expect(joinField(page)).toBeVisible();
  });
});

test.describe('Admin soft-delete and restore', () => {
  // Each test starts as the default mock-auth user 'admin' (an admin via
  // .env.test's ADMIN_USERNAMES) and creates a fresh meeting so the
  // delete/restore cycle is independent from anything else on the list.

  // The delete confirmation is a native modal <dialog>: Esc dismisses it
  // (a close request) without deleting anything.
  test('pressing Escape dismisses the delete confirmation without deleting', async ({ page }) => {
    const id = await createMeeting(page);

    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const row = page.getByRole('row').filter({ hasText: id });
    await row.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: /confirm deletion/i });
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    // The meeting is untouched — its ID link is still live (not soft-deleted)
    // when the page asks the server anew.
    await page.reload();
    await expect(row.getByRole('link', { name: id })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete' })).toBeVisible();
  });

  test('clicking Delete soft-deletes the meeting: row stays struck-through with a Restore action', async ({ page }) => {
    const id = await createMeeting(page);

    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const row = page.getByRole('row').filter({ hasText: id });
    await expect(row).toBeVisible();

    // Open delete dialog and confirm
    await row.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: /confirm deletion/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete' }).click();

    // Row sticks around (soft delete) — meeting-ID link is replaced by
    // a plain span, and a Restore button appears in its place.
    await expect(row).toBeVisible();
    await expect(row.getByRole('link', { name: id })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Restore' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  });

  test('soft-deleted meeting is no longer joinable (deep-link shows not-found)', async ({ page }) => {
    const id = await createMeeting(page);

    // Soft-delete the meeting from the admin panel
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const row = page.getByRole('row').filter({ hasText: id });
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row.getByRole('button', { name: 'Restore' })).toBeVisible();

    // Direct navigation falls through to the meeting-not-found UI rather
    // than the live meeting page — the server refuses to join a socket to a
    // meeting that has `deletedAt` set, as if it never existed.
    await page.goto(`/meeting/${id}`);
    await expect(page.getByRole('heading', { name: `There’s no meeting called “${id}”` })).toBeVisible();
  });

  test('deleting a meeting tells whoever has it open', async ({ page, browser }) => {
    const id = await createMeeting(page);
    const participant = await openSecondContext(browser, id, { asUser: 'alice' });
    try {
      const res = await page.request.delete(`/api/admin/meetings/${id}`);
      expect(res.ok()).toBe(true);
      await expect(participant.page.getByRole('heading', { name: `There’s no meeting called “${id}”` })).toBeVisible();
    } finally {
      await participant.context.close();
    }
  });

  test("soft-deleted meeting disappears from the home page's meeting lists", async ({ page }) => {
    // Left untitled, the meeting's link is named by its unique ID.
    const id = await createMeeting(page, { title: '' });
    // A meeting that stays, whose link shows that the lists have loaded.
    const res = await page.request.post('/api/meetings', { data: { chairs: [{ handle: 'admin' }] } });
    const { id: keptId } = await res.json();

    // The newly-created meeting surfaces in the lists while live.
    await waitForHomePage(page);
    await expect(recent(page).getByRole('link', { name: id })).toBeVisible(UNTIL_REFRESHED);

    // Soft-delete via the admin panel.
    await page.getByRole('tab', { name: 'Admin' }).click();
    const adminRow = page.getByRole('row').filter({ hasText: id });
    await adminRow.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(adminRow.getByRole('button', { name: 'Restore' })).toBeVisible();

    // Back on Home, the deleted meeting is gone from the lists.
    await page.getByRole('tab', { name: 'Home' }).click();
    await expect(recent(page).getByRole('link', { name: keptId })).toBeVisible();
    await expect(page.getByRole('link', { name: id })).toHaveCount(0);
  });

  test('Restore brings a soft-deleted meeting back to live state', async ({ page }) => {
    const id = await createMeeting(page);

    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const row = page.getByRole('row').filter({ hasText: id });

    // Delete
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row.getByRole('button', { name: 'Restore' })).toBeVisible();

    // Restore — single-click, no confirmation since the action is reversible.
    await row.getByRole('button', { name: 'Restore' }).click();

    // Row reverts: link reinstated, Delete button back, Restore gone.
    await expect(row.getByRole('link', { name: id })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Restore' })).toHaveCount(0);

    // And the meeting is joinable again — the meeting page now loads
    // through to the live view (default tab is Queue) instead of falling
    // through to the not-found UI.
    await page.goto(`/meeting/${id}`);
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: /There’s no meeting/ })).toHaveCount(0);
  });
});

test.describe('User Badge in Nav', () => {
  test('user badge with avatar and name is visible in the navigation bar', async ({ page }) => {
    await waitForHomePage(page);
    const nav = page.getByRole('navigation');
    // Badge should show an avatar image and the user's name
    await expect(nav.locator('img').first()).toBeVisible();
    await expect(nav).toContainText('Admin');
  });

  test('user badge is visible on the meeting page nav bar', async ({ page }) => {
    const id = await createMeeting(page);
    await page.goto(`/meeting/${id}`);
    const nav = page.getByRole('navigation');
    await expect(nav.locator('img').first()).toBeVisible();
    await expect(nav).toContainText('Admin');
  });
});

test.describe('Mock Auth User Switcher', () => {
  test('clicking username opens an input for switching users', async ({ page }) => {
    await waitForHomePage(page);
    const nav = page.getByRole('navigation');
    // Click the username button in the nav
    await nav.getByRole('button').filter({ hasText: 'admin' }).click();
    // The switcher input is now a UserCombobox (role=combobox).
    await expect(nav.getByRole('combobox')).toBeVisible();
  });

  test('switching user changes the displayed identity', async ({ page }) => {
    await waitForHomePage(page);
    const nav = page.getByRole('navigation');
    // Open the user switcher
    await nav.getByRole('button').filter({ hasText: 'admin' }).click();
    const input = nav.getByRole('combobox');
    await input.fill('testuser');
    await input.press('Enter');
    // Wait for the identity to update
    await expect(nav).toContainText('testuser');
  });
});

// ---------------------------------------------------------------------------
// Admin — chair-list editing and diagnostics content
// ---------------------------------------------------------------------------

test.describe('Admin chair-list bypass and diagnostics', () => {
  test('admin edits the chair list of a meeting they are not a chair of', async ({ page }) => {
    // Create the meeting as a non-admin; admin will never be made a chair.
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    const meetingId = await createMeeting(page);

    // Switch back to admin (default ADMIN_USERNAMES entry).
    await waitForHomePage(page);
    await switchUser(page, 'admin');
    await openMeeting(page, meetingId);
    await goToAgendaTab(page);
    // Admin should be able to manage the chairs even though they are not a
    // chair — admin bypasses the chair-only gate.
    const dialog = await openManageChairs(page);
    await dialog.getByLabel('New chair username').fill('carol');
    await dialog.getByLabel('New chair username').press('Enter');
    await expect(dialog.getByRole('button', { name: 'Remove chair carol' })).toBeVisible();
  });

  test('admin self-removes as the last chair (leaves chair list empty)', async ({ page }) => {
    await waitForHomePage(page);
    // Admin creates the meeting, so admin starts as the sole chair.
    const meetingId = await createMeeting(page);
    await openMeeting(page, meetingId);
    await goToAgendaTab(page);

    // Admins are allowed to remove themselves even when they are the last
    // chair (the regular-chair "must remain ≥1" rule does not apply).
    const dialog = await openManageChairs(page);
    await dialog.getByRole('button', { name: 'Remove chair admin' }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();

    // Chair list should be empty — but the chairs heading itself remains,
    // and the admin can still manage the chairs.
    await expect(dialog.getByRole('button', { name: /^Remove chair/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).not.toBeVisible();
    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
    await expect(agendaPanel.getByRole('heading', { name: 'Chairs' })).toBeVisible();
    await expect(agendaPanel.getByRole('group', { name: 'Chairs' }).getByRole('img')).toHaveCount(0);
    await expect(agendaPanel.getByRole('button', { name: 'Manage chairs' })).toBeVisible();
  });

  test('Diagnostics panel renders sections for uptime, memory, persistence, and recent errors', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const adminTabPanel = page.getByRole('heading', { name: 'Diagnostics' }).locator('..');
    await expect(adminTabPanel).toBeVisible();
    // Uptime row.
    await expect(adminTabPanel.getByText(/Uptime/i)).toBeVisible();
    // Memory metrics surface as RSS / Heap used / Heap total — assert RSS.
    await expect(adminTabPanel.getByText(/RSS/)).toBeVisible();
    // Persistence section.
    await expect(adminTabPanel.getByText(/Persistence|dirty|sync/i).first()).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Hamburger menu — native popover dismissal
//
// The menu is a `popover="auto"` element; outside-click and Esc dismissal come
// from the platform (these can't be exercised in jsdom, so they live here).
// The re-click case guards against the auto-popover race where the trigger's
// light dismiss closes the menu and the same click would reopen it.
// ---------------------------------------------------------------------------

test.describe('Hamburger menu (popover)', () => {
  test('re-clicking the trigger closes the menu (does not reopen it)', async ({ page }) => {
    await waitForHomePage(page);
    const trigger = page.getByRole('button', { name: 'Open menu' });
    const logOut = page.getByRole('menuitem', { name: 'Log out' });

    await trigger.click();
    await expect(logOut).toBeVisible();

    await trigger.click();
    await expect(logOut).toHaveCount(0);
  });

  test('Escape dismisses the menu', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('button', { name: 'Open menu' }).click();
    const logOut = page.getByRole('menuitem', { name: 'Log out' });
    await expect(logOut).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(logOut).toHaveCount(0);
  });

  test('clicking outside dismisses the menu', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('button', { name: 'Open menu' }).click();
    const logOut = page.getByRole('menuitem', { name: 'Log out' });
    await expect(logOut).toBeVisible();

    // Click an empty region away from both the trigger and the menu.
    await page.mouse.click(8, 300);
    await expect(logOut).toHaveCount(0);
  });
});
