/**
 * Detects that TCQ has been redeployed since this page was loaded. Every
 * deploy restarts the server and gives it a new revision, so the page's
 * socket drops, and the server that answers when it reconnects reports a
 * revision other than the first one the page heard.
 */

/**
 * The first revision reported since the page was loaded, or null before any.
 * It outlives each meeting's connection, as going from one meeting to another
 * doesn't load the page again.
 */
let firstRevision: string | null = null;

/**
 * Note the revision a server reports, and return whether it shows that the
 * page is from before a redeploy. A server that wasn't deployed, as in
 * development, reports null, which shows nothing.
 */
export function noteServerRevision(revision: string | null): boolean {
  firstRevision ??= revision;
  return revision !== null && revision !== firstRevision;
}

/** Forget the revision noted, as loading the page would. Tests only. */
export function __resetServerRevisionForTests(): void {
  firstRevision = null;
}
