/**
 * Where sessions are kept in production: the `sessions` collection of the
 * Firestore database, through the `firestore-store` package.
 */

import type { Firestore } from '@google-cloud/firestore';
import session from 'express-session';
import firestoreStore from 'firestore-store';
import { sessionDocParser } from './sessionDocParser.js';

export function createFirestoreSessionStore(database: Firestore): session.Store {
  // A connect-style factory, which makes the class from express-session's own.
  const FirestoreStore = firestoreStore(session);
  const store = new FirestoreStore({
    database,
    collection: 'sessions',
    // Custom parser writes a top-level `expireAt` Timestamp so the Firestore
    // TTL policy on `sessions.expireAt` can prune expired session docs. See
    // sessionDocParser.ts for the buffer rationale.
    parser: sessionDocParser,
  });
  // With a `touch` method, express-session calls it for every request that
  // leaves the session as it was, to put off its expiry, and this one writes
  // the whole document to do so. There is nothing to put off: the browser
  // gives up its cookie 7 days after the session last changed, whether or
  // not the user has visited since.
  store.touch = undefined;
  return store;
}
