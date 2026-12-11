/**
 * The poll setup form (`PollSetup`), loaded on first use to keep the emoji
 * picker and its data out of the main bundle. The dialogs that show the form
 * (creating or requesting a poll in MeetingBody, reviewing a request in
 * QueuePanel) share this one lazy component.
 */

import { lazy } from 'react';
import { loadChunk } from '../lib/loadChunk.js';

export const LazyPollSetup = lazy(() =>
  loadChunk(() => import('./PollSetup.js').then((m) => ({ default: m.PollSetup }))),
);
