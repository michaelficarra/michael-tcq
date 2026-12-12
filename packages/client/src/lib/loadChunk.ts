/**
 * Loading the parts of the app that are kept out of its main bundle.
 *
 * Every build names its files after their content, and a deploy replaces the
 * files of the build before it. So a page that was loaded before a deploy asks
 * for files that no longer exist, unless it had already loaded them.
 */

/** When this tab last reloaded to fetch a missing part, in epoch milliseconds. */
const RELOADED_AT_KEY = 'tcq:chunk-reload';

/**
 * The least time between two such reloads. If the part is still missing so
 * soon after one, reloading won't bring it back.
 */
const RELOAD_INTERVAL_MS = 60_000;

/**
 * How long a page that is being left has to go before it's taken to be
 * staying, as when the user stops the navigation.
 */
const LEAVING_MS = 10_000;

/** Whether the tab may reload now, noting that it does. */
function mayReload(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT_KEY)) < RELOAD_INTERVAL_MS) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
    return true;
  } catch {
    // Without storage, nothing would stop the tab from reloading forever.
    return false;
  }
}

/** Whether loading the page again would get an answer from TCQ. */
async function pageAvailable(): Promise<boolean> {
  try {
    return (await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}

/**
 * Load a part of the app, for `React.lazy`. If it can't be loaded, the page is
 * reloaded to get the current build, and the returned promise never settles,
 * so whatever is shown while loading stays until then. The load fails only if
 * a reload wouldn't help: the server can't be reached, or the tab has just
 * reloaded for this already.
 *
 * Firefox gives up on whatever a page is loading as soon as the user leaves
 * it. The part isn't missing then, and a reload would cancel the navigation,
 * so a page that is being left is given time to go first.
 */
export async function loadChunk<T>(load: () => Promise<T>, reload = () => window.location.reload()): Promise<T> {
  let leaving = false;
  const noteLeaving = () => {
    leaving = true;
  };
  // Listened for only while loading, as some browsers don't keep a page that
  // listens for this event ready for the Back button.
  window.addEventListener('beforeunload', noteLeaving);
  try {
    return await load();
  } catch (error) {
    if (leaving) await new Promise((resolve) => setTimeout(resolve, LEAVING_MS));
    if (!(await pageAvailable()) || !mayReload()) throw error;
    reload();
    return new Promise<never>(() => {});
  } finally {
    window.removeEventListener('beforeunload', noteLeaving);
  }
}
