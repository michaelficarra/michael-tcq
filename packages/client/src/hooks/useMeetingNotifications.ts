/**
 * Browser notifications for meeting state transitions.
 *
 * The server sends typed delta events, which the client applies to its local
 * MeetingState (via `applyDelta`). This hook watches that state rather than
 * the events: it diffs the previous snapshot against the current one inside a
 * useEffect and fires a notification when one of the configured transitions
 * occurs, so the same rules hold whether a change arrives as a delta or as a
 * full-state resync. Overrunning an agenda item's estimate is the exception:
 * it's a matter of time passing, so it's driven by a timer. Notifications are
 * displayed through `lib/notifications.ts`.
 *
 * Every open tab of a meeting runs this hook, so each gives its notifications
 * a tag (see `notify`) that lets the browser show one notification per event
 * however many tabs fire it.
 *
 * Only mounted on the meeting page (where MeetingContext exists).
 */

import { useEffect, useRef } from 'react';
import type { AgendaItem, MeetingState } from '@tcq/shared';
import { isAgendaItem, meetingConcluded, roundToMinutes, userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { showNotification } from '../lib/notifications.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { nameIn } from '../lib/userNames.js';

/**
 * Show a notification about the meeting `meetingId`; clicking it brings that
 * meeting's tab to the front.
 *
 * `event` identifies this occurrence of the event, and becomes part of the
 * notification's tag. Showing a notification whose tag is already on screen
 * replaces it without alerting again, which is what stops several tabs from
 * notifying about one event several times. So `event` must be built only from
 * server-assigned state, which every tab sees the same, and must still differ
 * between separate occurrences, or a later one would silently replace an
 * earlier one rather than alert.
 *
 * The body is rendered as plain text. Topics, item names, and conclusions are
 * user-authored markdown, but the Web Notifications API shows `body` verbatim
 * with no markup support, so raw `[label](url)` syntax would leak through.
 * Running it through the markdown parser pulls out just the readable text
 * (links become their label), and zoned date-times are shown in the
 * viewer's time zone, as they are on the page.
 */
function notify(meetingId: string, event: string, title: string, body: string): void {
  showNotification(title, {
    body: plainDisplayText(body),
    tag: `${meetingId}:${event}`,
    data: { url: `/meeting/${encodeURIComponent(meetingId)}` },
  });
}

/**
 * The agenda item immediately after the current one, or the first one before
 * the meeting starts. `undefined` if there is none, as once the meeting has
 * concluded. Session headers are skipped — they're not agenda items and should
 * never be the next thing to advance to.
 */
function nextAgendaItem(state: MeetingState): AgendaItem | undefined {
  if (meetingConcluded(state.current)) return undefined;
  let searchFrom: number;
  if (state.current.agendaItemId) {
    const idx = state.agenda.findIndex((e) => isAgendaItem(e) && e.id === state.current.agendaItemId);
    if (idx === -1) return undefined;
    searchFrom = idx + 1;
  } else {
    searchFrom = 0;
  }
  for (let i = searchFrom; i < state.agenda.length; i++) {
    const entry = state.agenda[i];
    if (isAgendaItem(entry)) return entry;
  }
  return undefined;
}

/** IDs of queue entries with type 'point-of-order'. */
function pointOfOrderIds(state: MeetingState): Set<string> {
  const ids = new Set<string>();
  for (const id of state.queue.orderedIds) {
    if (state.queue.entries[id]?.type === 'point-of-order') ids.add(id);
  }
  return ids;
}

export function useMeetingNotifications(): void {
  const { meeting, user } = useMeetingState();
  const { notificationsEnabled, setNotificationsEnabled, notificationPrefs } = usePreferences();
  const prevRef = useRef<MeetingState | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = meeting;

    // Skip when there's nothing to diff yet (first load, or not joined).
    if (!prev || !meeting || !user) return;
    if (!notificationsEnabled) return;

    // Permission was granted when the top-level toggle was enabled; if it's
    // since been revoked in browser settings, self-heal the preference back
    // to off so the UI stops claiming notifications are on.
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      void setNotificationsEnabled(false);
      return;
    }

    const me = userKey(user);

    // Undoing an advance returns the current speaker's entry to the queue,
    // under the same id. It isn't newly raised, so it isn't announced as such.
    const returnedId = prev.current.speaker?.id;

    // 1. Your queue entry is now next (head of the queue changed, and it's yours).
    if (notificationPrefs.onMyTurnToSpeak) {
      const prevHead = prev.queue.orderedIds[0];
      const nextHead = meeting.queue.orderedIds[0];
      if (prevHead !== nextHead && nextHead) {
        const entry = meeting.queue.entries[nextHead];
        // An entry can reach the head more than once, e.g. when a point of
        // order jumps ahead of it and then takes the floor, so the current
        // speaker turn tells occurrences apart. That turn seldom changes while
        // the entry stays at the head: the server changes it by advancing the
        // head of the queue (this entry) or the agenda (which clears the
        // queue), and otherwise only by undoing an advance. So every tab tags
        // an occurrence the same, however many deltas it handles per render.
        // An entry that an undo returns to the head gets the tag it had there
        // before, so if its author still has that notification on screen,
        // this one quietly takes its place.
        if (entry && entry.userId === me) {
          notify(
            meeting.id,
            `queue-next:${nextHead}:${meeting.current.speaker?.id ?? ''}`,
            "You're up next",
            entry.topic,
          );
        }
      }
    }

    // 2. Your agenda item is next (upcoming item changed, and you are one
    //    of its presenters). Fires on each co-presenter's client independently.
    if (notificationPrefs.onMyAgendaItemNext) {
      const prevNext = nextAgendaItem(prev);
      const next = nextAgendaItem(meeting);
      // Likewise, the current agenda item's start time tells occurrences
      // apart, and can't change while this item stays next: only advancing
      // the agenda changes it, which makes this item current.
      if (next && next.id !== prevNext?.id && next.presenterIds.includes(me)) {
        notify(
          meeting.id,
          `agenda-next:${next.id}:${meeting.current.agendaItemStartTime ?? ''}`,
          'Your agenda item is next',
          next.name,
        );
      }
    }

    // 3. Meeting started / agenda advanced. Both are current.agendaItemId
    //    transitions, but the first one is treated as "meeting started" and
    //    subsequent changes, including the item that resumes a concluded
    //    meeting, are "agenda advanced" — they are mutually exclusive so the
    //    user never gets both for one event.
    if (prev.current.agendaItemId !== meeting.current.agendaItemId && meeting.current.agendaItemId) {
      const current = meeting.agenda.find(
        (entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === meeting.current.agendaItemId,
      );
      if (current) {
        const occurrence = `${current.id}:${meeting.current.agendaItemStartTime ?? ''}`;
        if (!prev.current.agendaItemId && !meetingConcluded(prev.current)) {
          if (notificationPrefs.onMeetingStarted) {
            notify(meeting.id, `meeting-started:${occurrence}`, 'Meeting started', `First item: ${current.name}`);
          }
        } else if (notificationPrefs.onAgendaAdvance) {
          notify(meeting.id, `agenda-advanced:${occurrence}`, 'Agenda advanced', `Now discussing: ${current.name}`);
        }
      }
    }

    // 3a. A poll was just started (meeting.poll transitioned from absent to present).
    // Suppress for the chair who initiated it — they pressed the button and
    // don't need to be notified about their own action.
    if (notificationPrefs.onPollStarted && !prev.poll && meeting.poll && meeting.poll.startChairId !== me) {
      const body = meeting.poll.topic ? `Topic: ${meeting.poll.topic}` : 'A poll is now open.';
      // A poll has no id; its start time identifies it.
      notify(meeting.id, `poll-started:${meeting.poll.startTime}`, 'Poll started', body);
    }

    // 3a'. A participant requested a poll and you are a chair — the whole
    //      point of the request flow is that a chair notices it. Fires once
    //      per new request id; the requester isn't notified about their own.
    if (notificationPrefs.onPollRequested && meeting.chairIds.includes(me)) {
      const prevIds = new Set((prev.pollRequests ?? []).map((r) => r.id));
      for (const request of meeting.pollRequests ?? []) {
        if (prevIds.has(request.id) || request.requesterId === me) continue;
        const requesterName = nameIn(meeting.users, request.requesterId);
        notify(
          meeting.id,
          `poll-requested:${request.id}`,
          'Poll requested',
          request.topic ? `${requesterName} · ${request.topic}` : requesterName,
        );
      }
    }

    // 3b. A clarifying question was raised while you are the current topic author.

    if (notificationPrefs.onClarifyingQuestionOnMyTopic && meeting.current.topic?.userId === me) {
      // Find any newly-added 'question' entries that aren't yours.
      const prevIds = new Set(Object.keys(prev.queue.entries));
      for (const id of meeting.queue.orderedIds) {
        if (prevIds.has(id) || id === returnedId) continue;
        const entry = meeting.queue.entries[id];
        if (!entry || entry.type !== 'question' || entry.userId === me) continue;
        const authorName = nameIn(meeting.users, entry.userId);
        notify(meeting.id, `clarifying-question:${id}`, 'Clarifying question', `${authorName} · ${entry.topic}`);
      }
    }

    // 4. A point of order has been raised by someone other than you.
    if (notificationPrefs.onPointOfOrder) {
      const prevIds = pointOfOrderIds(prev);
      for (const id of pointOfOrderIds(meeting)) {
        if (prevIds.has(id) || id === returnedId) continue;
        const entry = meeting.queue.entries[id];
        if (!entry || entry.userId === me) continue;
        const authorName = nameIn(meeting.users, entry.userId);
        notify(meeting.id, `point-of-order:${id}`, 'Point of order', `${authorName} · ${entry.topic}`);
      }
    }
  }, [meeting, user, notificationsEnabled, setNotificationsEnabled, notificationPrefs]);

  // 5. Agenda item overrun — schedule a timer to fire when the current agenda
  //    item crosses its estimate. Unlike the other notifications, this is a
  //    time-based event rather than a state diff, so it uses setTimeout. Any
  //    change to the item id, its name, its duration, or the start time tears
  //    down and reschedules; permission / preference changes do the same.
  const meetingId = meeting?.id;
  const currentAgendaId = meeting?.current.agendaItemId;
  const currentAgendaItem = currentAgendaId
    ? meeting?.agenda.find((e): e is AgendaItem => isAgendaItem(e) && e.id === currentAgendaId)
    : undefined;
  const currentEstimateMs = currentAgendaItem?.durationMs;
  const currentItemName = currentAgendaItem?.name;
  const currentItemStartTime = meeting?.current.agendaItemStartTime;

  useEffect(() => {
    if (!notificationsEnabled) return;
    if (!notificationPrefs.onAgendaItemOverrun) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!meetingId || !currentAgendaId || !currentEstimateMs || !currentItemStartTime || !currentItemName) return;

    const startMs = Date.parse(currentItemStartTime);
    if (Number.isNaN(startMs)) return;
    const deadlineMs = startMs + currentEstimateMs;
    const delay = deadlineMs - Date.now();
    // Don't fire retroactively: if the item was already overrun when the page
    // loaded (or when the timer becomes enabled), skip — the user likely knows.
    if (delay <= 0) return;

    const timeoutId = window.setTimeout(() => {
      notify(
        meetingId,
        `overrun:${currentAgendaId}:${currentItemStartTime}`,
        'Time limit reached',
        `"${currentItemName}" has passed its ${roundToMinutes(currentEstimateMs)}-minute estimate.`,
      );
    }, delay);

    return () => window.clearTimeout(timeoutId);
  }, [
    meetingId,
    currentAgendaId,
    currentItemName,
    currentItemStartTime,
    currentEstimateMs,
    notificationsEnabled,
    notificationPrefs.onAgendaItemOverrun,
  ]);
}
