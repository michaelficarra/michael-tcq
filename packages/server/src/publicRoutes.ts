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
import { createMeetingPreviewHandler } from './meetingPreview.js';
import type { MeetingManager } from './meetings.js';
import { versionHandler } from './versionRoute.js';

/** Paths that are never pages of the client: whatever is mounted later answers them, or nothing does. */
const NOT_A_PAGE = /^\/(?:api|auth|socket\.io)\//;

/** `clientDist` is where the client was built to. It needn't exist: in development, Vite serves the client. */
export function publicRoutes(clientDist: string, meetingManager: MeetingManager): Router {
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
  router.get('/api/meetings/:id/preview', createMeetingPreviewHandler(meetingManager));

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

  // A file that the build doesn't have, as when a page that was loaded before
  // a deploy asks for part of the build before it. It isn't a page, so the
  // catch-all below mustn't answer with one.
  router.use('/assets', (_req, res) => {
    res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Not found');
  });

  // Catch-all: serve index.html for client-side routing (e.g. /meeting/:id).
  // Uses a middleware instead of router.get('*') for Express 5 compatibility.
  // The client sends HEAD requests to find out whether a page can be loaded.
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    // The same revalidate-each-load policy as above applies, since this
    // response is what bootstraps every fresh tab and must pick up new chunk
    // hashes.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: clientDist }, (err) => {
      // If the file doesn't exist (dev mode), just skip
      if (err) next();
    });
  });

  return router;
}
