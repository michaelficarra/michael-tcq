/**
 * The public lookup behind the sign-in page. Someone who follows a meeting's
 * link while signed out is shown which meeting it leads to, and whether it is
 * live, before they sign in. The home page's Join form uses it too, to check
 * that a meeting exists before going to it.
 */

import type { RequestHandler } from 'express';
import { meetingConcluded, type MeetingPreview } from '@tcq/shared';
import type { MeetingLookups } from './meetingLookups.js';
import { getActiveConnectionCount } from './socket.js';

/**
 * Handles `GET /api/meetings/:id/preview`, which must be mounted ahead of
 * `requireAuth` (see `publicRoutes`). The response is a `MeetingPreview` built field by field, so
 * that nothing added to the meeting's state becomes public by accident.
 *
 * With nobody signed in to count against, lookups that find no meeting are
 * limited per client address (see `MeetingLookups`).
 */
export function createMeetingPreviewHandler(lookups: MeetingLookups): RequestHandler<{ id: string }> {
  return (req, res) => {
    const meeting = lookups.findForRequest(res, req.params.id, { address: req.ip ?? 'unknown' });
    if (!meeting) return;

    const connections = getActiveConnectionCount(meeting.id);
    const live = connections > 0 && !meetingConcluded(meeting.current);
    const preview: MeetingPreview = {
      title: meeting.title,
      ...(live ? { liveConnections: connections } : {}),
    };
    res.json(preview);
  };
}
