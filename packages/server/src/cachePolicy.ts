import type { RequestHandler } from 'express';

/**
 * Has browsers keep no copy of an answer, unless whatever gives the answer
 * sets a `Cache-Control` of its own. Mount this on the API and the sign-in
 * routes, ahead of everything that answers for them.
 *
 * Their answers depend on who is asking and change at any moment, and without
 * a policy each browser makes up its own: a 410 is kept for good, for example.
 * `no-cache`, which lets a browser keep an answer so long as it checks before
 * using it, isn't enough. Firefox doesn't check when someone presses Back, so
 * `/api/me` would go on naming a user whose session has ended.
 */
export const noStoreByDefault: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};
