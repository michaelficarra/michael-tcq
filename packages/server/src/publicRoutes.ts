/**
 * Everything the server answers alike for everyone, whoever they are: the
 * client's files, and the few endpoints that need nobody to be signed in.
 *
 * Mount this before the session middleware. Looking up a session reads the
 * session store, in production a Firestore document, and opening a page makes
 * several of these requests.
 */

import { sep } from 'node:path';
import express, { Router } from 'express';
import { authProvidersHandler } from './auth.js';
import { canonicaliseMeetingId } from './meetingId.js';
import type { MeetingLookups } from './meetingLookups.js';
import { createMeetingPreviewHandler } from './meetingPreview.js';
import { versionHandler } from './versionRoute.js';

/** Paths that are never pages of the client: whatever is mounted later answers them, or nothing does. */
const NOT_A_PAGE = /^\/(?:api|auth|socket\.io)\//;

/** `clientDist` is where the client was built to. It needn't exist: in development, Vite serves the client. */
export function publicRoutes(clientDist: string, lookups: MeetingLookups): Router {
  const router = Router();

  router.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Returns the deployed commit SHA, or 204 in dev.
  router.get('/api/version', versionHandler);

  // The login options, for the login page.
  router.get('/api/auth/providers', authProvidersHandler);

  // What the login page shows of the meeting a visitor followed a link to.
  router.param('id', canonicaliseMeetingId);
  router.get('/api/meetings/:id/preview', createMeetingPreviewHandler(lookups));

  router.use((req, _res, next) => {
    next(NOT_A_PAGE.test(req.path) ? 'router' : undefined);
  });

  router.use(
    express.static(clientDist, {
      setHeaders(res, filePath) {
        // Vite emits content-hashed filenames under /assets, so they're
        // safely immutable for a year. Anything else (favicon, robots, the
        // index.html that occasionally comes through here) must revalidate
        // each load so a deploy isn't pinned behind a stale cache entry.
        if (filePath.includes(`${sep}assets${sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.endsWith(`${sep}index.html`)) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  // A meeting's address without the ID, as somebody might type in search of
  // their meetings, which the home page lists: only in lower case, with or
  // without a slash at the end, unlike the routes below. Browsers would keep a
  // permanent redirect, but a later deploy may make this a page.
  router.get(/^\/meeting\/?$/, (_req, res) => {
    res.redirect(302, '/');
  });

  // The client's pages, which are the routes in its `App.tsx`. Express matches
  // them as the client's router does, in any letter case and with or without a
  // slash at the end. GET routes answer HEAD too, which the client sends to
  // find out whether a page can be loaded.
  router.get(['/', '/meeting/:id'], (_req, res, next) => {
    // The same revalidate-each-load policy as above applies, since this
    // response is what bootstraps every fresh tab and must pick up new chunk
    // hashes.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: clientDist }, (err) => {
      // Without a build, as in development, where Vite serves the client, the
      // pages are left to whatever is mounted after this router.
      if (err) next('router');
    });
  });

  // Anything else gets a 404 rather than a page: an address that the client has
  // no page for, such as one below a meeting's, where it would show nothing at
  // all, or a file that the build doesn't have, as when a page loaded before a
  // deploy asks for part of the build before it. A later deploy may have
  // either, so the answer mustn't be kept.
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Not found');
  });

  return router;
}
