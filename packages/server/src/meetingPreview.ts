/**
 * The public lookup behind the sign-in page. Someone who follows a meeting's
 * link while signed out is shown which meeting it leads to, and whether it is
 * live, before they sign in. The home page's Join form uses it too, to check
 * that a meeting exists before going to it.
 */

import type { RequestHandler } from 'express';
import { meetingConcluded, type MeetingPreview } from '@tcq/shared';
import type { MeetingManager } from './meetings.js';
import { RateLimiter, RATE_LIMITS, allowRequest } from './rateLimit.js';
import { getActiveConnectionCount } from './socket.js';

/**
 * Handles `GET /api/meetings/:id/preview`, which must be mounted ahead of
 * `requireAuth` (see `publicRoutes`). The response is a `MeetingPreview` built field by field, so
 * that nothing added to the meeting's state becomes public by accident.
 *
 * With nobody signed in to count against, lookups are limited per client
 * address. Every lookup counts, including those that find no meeting, so that
 * the limit also bounds how fast someone can guess at meeting IDs.
 */
export function createMeetingPreviewHandler(meetingManager: MeetingManager): RequestHandler<{ id: string }> {
  const limiter = new RateLimiter({ name: 'meeting_preview', ...RATE_LIMITS.meetingPreview });

  return (req, res) => {
    const address = req.ip ?? 'unknown';
    if (
      !allowRequest(res, limiter, address, (retryIn) => `Too many meeting lookups. Try again in ${retryIn}.`, {
        logFields: { ip: address },
      })
    ) {
      return;
    }

    // As for signed-in users, a soft-deleted meeting looks the same as one
    // that never existed.
    const meeting = meetingManager.get(req.params.id);
    if (!meeting || meeting.deletedAt !== undefined) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    const connections = getActiveConnectionCount(meeting.id);
    const live = connections > 0 && !meetingConcluded(meeting.current);
    const preview: MeetingPreview = {
      title: meeting.title,
      ...(live ? { liveConnections: connections } : {}),
    };
    res.json(preview);
  };
}
