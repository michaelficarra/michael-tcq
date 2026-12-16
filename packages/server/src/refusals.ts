/**
 * What the server says when it refuses a request for a reason that has nothing
 * to do with what was asked. Each reaches whoever asked as it stands, so they
 * are worded as the rest of the app is (see docs/DESIGN.md).
 */

/** The request's session has ended, or never began. */
export const SIGNED_OUT_MESSAGE = 'You’re signed out. Sign in, and try again.';

/** The request came from somebody who isn't an admin. */
export const ADMINS_ONLY_MESSAGE = 'Only admins can do that.';

/** What was sent isn't in the form that this version of the server takes, as from a page that an older one served. */
export const NOT_UNDERSTOOD_MESSAGE =
  'Couldn’t do that, as the server didn’t understand it. Reload the page, and try again.';
