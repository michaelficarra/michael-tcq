/**
 * Remembers which queue entries were added in this window, so that refreshing
 * the page while writing the topic of one opens its editor again (see
 * `MeetingContextState.addedHere`).
 *
 * They are in `sessionStorage`, which a refresh keeps and no other window
 * shares, except that a duplicated tab starts with a copy. An ID is never used
 * again, so those of every meeting the window has been in are kept together,
 * and none need be taken out.
 */

const STORAGE_KEY = 'tcq:added-here';

/** The IDs of the entries added in this window. */
export function readAddedHere(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    // Storage is unavailable, or holds something that this didn't write.
    return new Set();
  }
}

export function writeAddedHere(ids: ReadonlySet<string>): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Without storage, the author can still open the editor from the entry's menu.
  }
}
