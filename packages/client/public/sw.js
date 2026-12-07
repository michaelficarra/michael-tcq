// @ts-check

/**
 * TCQ's service worker. Its only jobs are to display the notifications that an
 * open meeting page generates (see `src/lib/notifications.ts`), which some
 * browsers, such as Chrome on Android, will only show through a service worker,
 * and to handle clicks on them.
 *
 * It deliberately has no `fetch` handler: TCQ has no offline mode, and without
 * one the browser never needs to start the worker to load a page. Nor does it
 * have a `push` handler: notifications come from the open meeting page, never
 * from the server.
 *
 * Served as-is from `public/` rather than bundled, so it's a classic script
 * type-checked through JSDoc (`tsconfig.sw.json`).
 */

const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

// Take over from an older version straight away, rather than once every TCQ
// tab has closed. That's safe because the worker keeps no state or caches that
// pages could come to disagree with.
worker.addEventListener('install', (event) => {
  event.waitUntil(worker.skipWaiting());
});

// Bring the notification's meeting to the front.
worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/', worker.location.origin);
  event.waitUntil(focusOrOpen(url));
});

/**
 * Focus a tab showing `url`'s page, or open one if there is none (e.g. the
 * meeting's tab has been closed since the notification was shown). When
 * several tabs show it, the most recently focused one wins.
 *
 * @param {URL} url
 */
async function focusOrOpen(url) {
  // Tabs opened before this worker activated aren't controlled by it, but
  // they're TCQ tabs all the same. `matchAll` lists windows in most recently
  // focused order.
  const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((client) => new URL(client.url).pathname === url.pathname);
  if (existing) {
    await existing.focus();
  } else {
    await worker.clients.openWindow(url.href);
  }
}
