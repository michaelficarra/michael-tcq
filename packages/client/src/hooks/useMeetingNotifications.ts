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
import type { MeetingState, QueueEntry } from '@tcq/shared';
import { currentAgendaItem, formatShortDuration, isolate, nextAgendaItem, roundToMinutes, userKey } from '@tcq/shared';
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
 * The body is shown verbatim, so whatever markdown goes in it is given as plain
 * text (see `written`).
 */
function notify(meetingId: string, event: string, title: string, body: string): void {
  showNotification(title, {
    body,
    tag: `${meetingId}:${event}`,
    data: { url: `/meeting/${encodeURIComponent(meetingId)}` },
  });
}

/**
 * A topic or an item's name, as it goes in the body of a notification. It is
 * user-authored markdown, but the Web Notifications API has no markup support,
 * so raw `[label](url)` syntax would leak through. Running it through the
 * markdown parser pulls out just the readable text (links become their label),
 * and zoned date-times are shown in the viewer's time zone, as they are on the
 * page. It is also isolated from the rest of the body.
 */
function written(markdown: string): string {
  return isolate(plainDisplayText(markdown));
}

/**
 * Who added a queue entry, or raised a point of order, and what they wrote.
 * While they are still typing, there is only a stand-in for that, which is left
 * out.
 */
function summaryOf(
  meeting: MeetingState,
  { userId, pending }: Pick<QueueEntry, 'userId' | 'pending'>,
  text: string,
): string {
  const author = isolate(nameIn(meeting.users, userId));
  return pending ? author : `${author} · ${written(text)}`;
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

    // 1. Your queue entry was called, so the floor is yours. The author of an
    //    EOM entry isn't to speak, and the turn that opens your own agenda item
    //    comes with the agenda advancing, which has its own notification.
    //    Suppress for a chair who called themselves, as they pressed the button.
    const speaker = meeting.current.speaker;
    if (
      notificationPrefs.onCalledToSpeak &&
      speaker &&
      speaker.id !== prev.current.speaker?.id &&
      speaker.userId === me &&
      speaker.source === 'queue' &&
      !speaker.eom &&
      meeting.operational.lastAdvancementBy !== me
    ) {
      // An entry keeps its id if it's called again after an undo, so the start
      // of the turn tells occurrences apart. An undo that gives the floor back
      // restores the turn with the start it had, and so the tag it had.
      notify(
        meeting.id,
        `called:${speaker.id}:${speaker.startTime}`,
        'It’s your turn to speak',
        written(speaker.topic),
      );
    }

    // 2. Your queue entry is now next (head of the queue changed, and it's yours).
    if (notificationPrefs.onMyTurnToSpeak) {
      const prevHead = prev.queue.orderedIds[0];
      const nextHead = meeting.queue.orderedIds[0];
      if (prevHead !== nextHead && nextHead) {
        const entry = meeting.queue.entries[nextHead];
        // An entry can reach the head more than once, e.g. when a clarifying
        // question jumps ahead of it and then takes the floor, so the current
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
            'You’re up next',
            written(entry.topic),
          );
        }
      }
    }

    // 3. Your agenda item is next (upcoming item changed, and you are one
    //    of its presenters). Fires on each co-presenter's client independently.
    if (notificationPrefs.onMyAgendaItemNext) {
      const prevNext = nextAgendaItem(prev);
      const next = nextAgendaItem(meeting);
      // Likewise, when the current agenda item started, or the meeting
      // paused, tells occurrences apart. An item that stays next as the
      // meeting pauses isn't a new occurrence, so nothing is said then.
      if (next && next.id !== prevNext?.id && next.presenterIds.includes(me)) {
        notify(
          meeting.id,
          `agenda-next:${next.id}:${meeting.current.agendaItemStartTime ?? meeting.current.paused?.since ?? ''}`,
          'Your agenda item is next',
          written(next.name),
        );
      }
    }

    // 4. Meeting started / agenda advanced. Both are current.agendaItemId
    //    transitions, but the first one is treated as "meeting started" and
    //    subsequent changes, including the item that resumes a paused or
    //    concluded meeting, are "agenda advanced" — they are mutually exclusive
    //    so the user never gets both for one event.
    if (prev.current.agendaItemId !== meeting.current.agendaItemId && meeting.current.agendaItemId) {
      const current = currentAgendaItem(meeting);
      if (current) {
        const occurrence = `${current.id}:${meeting.current.agendaItemStartTime ?? ''}`;
        if (!prev.current.agendaItemId && prev.current.startedAt === undefined) {
          if (notificationPrefs.onMeetingStarted) {
            // A page that slept through the start can find the meeting further on.
            const isFirst = meeting.current.agendaItemStartTime === meeting.current.startedAt;
            const body = `${isFirst ? 'First item' : 'Now discussing'}: ${written(current.name)}`;
            notify(meeting.id, `meeting-started:${occurrence}`, 'Meeting started', body);
          }
        } else if (notificationPrefs.onAgendaAdvance) {
          notify(
            meeting.id,
            `agenda-advanced:${occurrence}`,
            'Agenda advanced',
            `Now discussing: ${written(current.name)}`,
          );
        }
      }
    }

    // 4a. A poll was just started (meeting.poll transitioned from absent to present).
    // Suppress for the chair who initiated it — they pressed the button and
    // don't need to be notified about their own action.
    if (notificationPrefs.onPollStarted && !prev.poll && meeting.poll && meeting.poll.startChairId !== me) {
      const body = meeting.poll.topic ? `Topic: ${written(meeting.poll.topic)}` : 'A poll is now open.';
      // A poll has no id; its start time identifies it.
      notify(meeting.id, `poll-started:${meeting.poll.startTime}`, 'Poll started', body);
    }

    // 4a'. A participant requested a poll and you are a chair — the whole
    //      point of the request flow is that a chair notices it. Fires once
    //      per new request id; the requester isn't notified about their own.
    if (notificationPrefs.onPollRequested && meeting.chairIds.includes(me)) {
      const prevIds = new Set((prev.pollRequests ?? []).map((r) => r.id));
      for (const request of meeting.pollRequests ?? []) {
        if (prevIds.has(request.id) || request.requesterId === me) continue;
        const requesterName = isolate(nameIn(meeting.users, request.requesterId));
        notify(
          meeting.id,
          `poll-requested:${request.id}`,
          'Poll requested',
          request.topic ? `${requesterName} · ${written(request.topic)}` : requesterName,
        );
      }
    }

    // 4b. A clarifying question was raised while you are the current topic author.

    if (notificationPrefs.onClarifyingQuestionOnMyTopic && meeting.current.topic?.userId === me) {
      // Find any newly-added 'question' entries that aren't yours.
      const prevIds = new Set(Object.keys(prev.queue.entries));
      for (const id of meeting.queue.orderedIds) {
        if (prevIds.has(id) || id === returnedId) continue;
        const entry = meeting.queue.entries[id];
        if (!entry || entry.type !== 'question' || entry.userId === me) continue;
        notify(meeting.id, `clarifying-question:${id}`, 'Clarifying Question', summaryOf(meeting, entry, entry.topic));
      }
    }

    // 5. A point of order has been raised by someone other than you, since the
    //    meeting last changed here. One that is new to this page can be older:
    //    only chairs see those that are up while the meeting has concluded, and
    //    if it is then continued, everyone is sent them.
    if (notificationPrefs.onPointOfOrder) {
      const prevIds = new Set(prev.pointsOfOrder?.map(({ id }) => id));
      for (const point of meeting.pointsOfOrder ?? []) {
        if (prevIds.has(point.id) || point.userId === me) continue;
        if (point.raisedAt <= prev.operational.lastActivityTime) continue;
        const body = summaryOf(meeting, point, point.reason);
        notify(meeting.id, `point-of-order:${point.id}`, 'Point of Order', body);
      }
    }
  }, [meeting, user, notificationsEnabled, setNotificationsEnabled, notificationPrefs]);

  // 6. Agenda item overrun — schedule a timer to fire when the current agenda
  //    item crosses its estimate. Unlike the other notifications, this is a
  //    time-based event rather than a state diff, so it uses setTimeout. Any
  //    change to the item id, its name, its duration, or the start time tears
  //    down and reschedules; permission / preference changes do the same.
  const meetingId = meeting?.id;
  const currentAgendaId = meeting?.current.agendaItemId;
  const currentItem = meeting ? currentAgendaItem(meeting) : undefined;
  const currentEstimateMs = currentItem?.durationMs;
  const currentItemName = currentItem?.name;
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
        'Over its estimate',
        `“${written(currentItemName)}” is over its ${formatShortDuration(roundToMinutes(currentEstimateMs))} estimate.`,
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
