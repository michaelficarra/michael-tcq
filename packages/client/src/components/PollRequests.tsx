/**
 * The Queue tab's Poll requests section: the pending requests for polls that
 * the viewer may see, and the dialog in which a chair reviews one, or its
 * requester revises it.
 */

import { Suspense, useState, useCallback, useId, useMemo } from 'react';
import { userKey, type PollRequest } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { POLL_REQUEST_COOLDOWN_REASON, type PollRequestGuard } from '../hooks/usePollRequestGuard.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { UserBadge } from './UserBadge.js';
import { LazyPollSetup } from './LazyPollSetup.js';
import { sectionHeading } from '../lib/headingStyles.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { STOP_RUNNING_POLL_REASON } from '../lib/poll.js';
import { pressAnywhere } from '../lib/pressAnywhere.js';
import type { Unavailable } from '../lib/unavailable.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';

interface PollRequestsProps {
  /**
   * The meeting's one guard on the poll-request actions (see
   * `usePollRequestGuard`), whose cooldown also locks the Queue tab, and the
   * footer below it, while this section shifts the layout (see MeetingBody).
   */
  requestGuard: PollRequestGuard;
}

/** The pending poll requests the viewer may see, and the dialog for reviewing one. */
export function PollRequests({ requestGuard }: PollRequestsProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();
  const disconnected = useDisconnectedReason();
  const ownerKey = user ? userKey(user) : null;

  // Pending poll requests this user should see: chairs see every request
  // (they're the ones who act on them); a participant sees only their own,
  // so the list can't become a second, noisier queue for the room.
  const pollRequests = meeting?.pollRequests;
  const visiblePollRequests = useMemo(
    () => (pollRequests ?? []).filter((r) => isChair || r.requesterId === ownerKey),
    [pollRequests, isChair, ownerKey],
  );

  // The request open in the review dialog (chairs: review/edit/approve;
  // requesters: revise/withdraw), snapshotted at open time. The
  // live list may change underneath it: if the same requester revises
  // their request (which replaces it under a new id), the dialog keeps
  // showing the snapshot the chair was reading and offers to load the
  // revision; if the request is gone entirely (dismissed by another
  // chair, withdrawn, agenda advanced) the dialog closes.
  const [review, setReview] = useState<PollRequest | null>(null);
  const liveReviewRequest = review ? visiblePollRequests.find((r) => r.id === review.id) : undefined;
  const reviewRevision =
    review && !liveReviewRequest ? visiblePollRequests.find((r) => r.requesterId === review.requesterId) : undefined;
  const reviewRequest = liveReviewRequest ?? reviewRevision;
  // Closed for good, or a revision that its requester was sending meanwhile,
  // which arrives as a new request, would open it again.
  if (review && !reviewRequest) setReview(null);
  const openReview = useCallback((request: PollRequest) => setReview(request), []);
  const closeReview = useCallback(() => setReview(null), []);

  const holdReason = requestGuard.coolingDown ? POLL_REQUEST_COOLDOWN_REASON : undefined;
  const dropUnavailable: Unavailable = disconnected ?? holdReason ?? (requestGuard.disabled || undefined);

  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;

  return (
    <>
      {visiblePollRequests.length > 0 && (
        <section aria-labelledby="poll-requests-heading" data-focus-home="">
          <h2 id="poll-requests-heading" className={`mb-1 select-none ${sectionHeading}`}>
            Poll requests
          </h2>
          <ul className="pl-3 space-y-1.5 max-sm:pl-0 max-sm:space-y-2">
            {visiblePollRequests.map((request) => (
              <PollRequestRow
                key={request.id}
                request={request}
                requester={meeting.users[request.requesterId]}
                isChair={isChair}
                onOpen={() => openReview(request)}
                openUnavailable={disconnected}
                dismissUnavailable={dropUnavailable}
                onDismiss={() =>
                  requestGuard.guard(request.id, () => socket?.emit('poll:dismissRequest', { id: request.id }))
                }
              />
            ))}
          </ul>
        </section>
      )}

      {/* Poll request review modal — the same setup form pre-filled from a
          pending request. Chairs can edit and approve (or dismiss);
          requesters can revise (or withdraw) their own. */}
      <Dialog
        open={reviewRequest !== undefined}
        onClose={closeReview}
        label={isChair ? 'Review poll request' : 'Edit poll request'}
        size="xl"
        padding=""
      >
        {reviewRequest && (
          <Suspense fallback={<div className="p-6 text-stone-600 dark:text-stone-400">Loading&hellip;</div>}>
            <LazyPollSetup
              // Keyed on the snapshot so the form re-seeds only when a
              // different request (or a loaded revision) is opened.
              key={review!.id}
              mode={isChair ? 'approve' : 'request'}
              initial={review!}
              // If the requester revised the request, the snapshot's id is
              // gone server-side; approve their live request with exactly
              // what the chair sees in the form.
              approveRequestId={reviewRequest.id}
              requester={meeting.users[review!.requesterId]}
              notice={
                reviewRevision
                  ? {
                      text: 'The requester has revised this request.',
                      actionLabel: 'Load revision',
                      onAction: () => setReview(reviewRevision),
                    }
                  : undefined
              }
              // A meeting runs one poll at a time, so the server refuses to
              // approve a second.
              submitDisabledReason={isChair && meeting.poll ? STOP_RUNNING_POLL_REASON : holdReason}
              // Route the submit through the guard so a double-click (or a
              // click during another user's change) can't approve twice
              // or approve a revision the chair hasn't seen.
              beforeSubmit={() => {
                let allowed = false;
                requestGuard.guard(reviewRequest.id, () => {
                  allowed = true;
                });
                return allowed;
              }}
              secondaryAction={{
                label: isChair ? 'Dismiss request' : 'Withdraw request',
                unavailable: dropUnavailable,
                onClick: () =>
                  requestGuard.guard(reviewRequest.id, () => {
                    socket?.emit('poll:dismissRequest', { id: reviewRequest.id });
                    closeReview();
                  }),
              }}
              onCancel={() => closeReview()}
              onSubmitted={() => closeReview()}
            />
          </Suspense>
        )}
      </Dialog>
    </>
  );
}

// -- Poll request row --

interface PollRequestRowProps {
  request: PollRequest;
  requester: import('@tcq/shared').User | undefined;
  isChair: boolean;
  /** Open the request in the review dialog (full text, editable), from Review or Edit. */
  onOpen: () => void;
  /** Why it can't be opened, while there is no connection. */
  openUnavailable: Unavailable;
  /** Dismiss (chair) or withdraw (requester) without opening it. */
  onDismiss: () => void;
  /** Why it can't be dismissed or withdrawn, without a connection, and during the debounce and cooldown. */
  dismissUnavailable: Unavailable;
}

/**
 * The shape both of a poll request's buttons share: 28px tall at the end of
 * its row on wider screens, and on a phone 36px tall, splitting the card's
 * last line between them.
 */
const POLL_REQUEST_BUTTON_CLASSES = `inline-flex h-7 items-center justify-center rounded border bg-white px-2.5 text-xs
  font-medium transition-colors max-sm:h-9 max-sm:flex-1 max-sm:text-sm dark:bg-stone-900`;

/**
 * One pending poll request: who asked, the topic on a single truncated
 * line, the option emoji, how long ago, and 2 buttons. **Review** (**Edit**
 * on the requester's own) opens the review dialog, which shows the full
 * topic and every option in the editable setup form — that's where a chair
 * reads the whole proposal and approves it. **Dismiss** (**Withdraw**)
 * drops the request without opening it.
 *
 * A click anywhere on the request but Dismiss opens it (see `pressAnywhere`),
 * while assistive technology finds one button named Review. Both buttons are
 * described by the requester and topic, which tell one request's buttons from
 * another's.
 *
 * Wider screens lay the request out in a row. On a phone, which has no room
 * for that row, the request becomes a card: the topic on a line of its own,
 * then the requester, emoji, and age, then the 2 buttons side by side.
 */
function PollRequestRow({
  request,
  requester,
  isChair,
  onOpen,
  openUnavailable,
  onDismiss,
  dismissUnavailable,
}: PollRequestRowProps) {
  const requesterId = useId();
  const topicId = useId();
  const describedBy = `${requesterId} ${topicId}`;
  return (
    <li
      onClick={pressAnywhere}
      data-focus-home=""
      className="flex cursor-pointer items-center gap-3 rounded-control border border-stone-200 bg-stone-50
                 py-1 pr-1 pl-3 text-sm transition-colors select-none
                 not-has-[[data-dismiss-request]:hover]:hover:border-teal-500/60
                 not-has-[[data-dismiss-request]:hover]:hover:bg-stone-100 max-sm:flex-wrap max-sm:gap-y-2
                 max-sm:rounded-card max-sm:p-3
                 dark:border-stone-700 dark:bg-stone-800
                 dark:not-has-[[data-dismiss-request]:hover]:hover:bg-stone-700/70"
    >
      {/* Neither this nor the emoji may be wider than the card on a phone, nor
          squeeze the topic out on wider screens, so they wrap instead. */}
      <span id={requesterId} className="max-w-1/3 max-sm:max-w-full">
        <UserBadge user={requester} size={18} className="text-stone-700 dark:text-stone-200" />
      </span>
      <span
        id={topicId}
        className="min-w-32 flex-1 truncate text-stone-800 max-sm:order-first max-sm:basis-full max-sm:font-medium
                   dark:text-stone-100"
      >
        {request.topic ? (
          <InlineMarkdown>{request.topic}</InlineMarkdown>
        ) : (
          <span className="italic text-stone-600 dark:text-stone-300">No topic</span>
        )}
      </span>
      <span
        // On wider screens, as many as 2 lines hold. Opening the request shows them all.
        className="max-w-1/3 text-stone-500 sm:line-clamp-2 max-sm:max-w-full dark:text-stone-400 tracking-wide"
        aria-label={`${request.options.length} options: ${request.options.map((o) => localiseDateTimes(o.label)).join(', ')}`}
      >
        {request.options.map((o) => o.emoji).join(' ')}
      </span>
      <RelativeTime timestamp={request.requestedAt} className="shrink-0 text-xs text-stone-600 dark:text-stone-300" />
      <div className="flex shrink-0 gap-2 max-sm:basis-full">
        <ActionButton
          onClick={onOpen}
          aria-describedby={describedBy}
          unavailable={openUnavailable}
          className={`${POLL_REQUEST_BUTTON_CLASSES} cursor-pointer border-teal-600 text-teal-700
                      not-aria-disabled:hover:bg-teal-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50
                      dark:border-teal-500 dark:text-teal-400 dark:not-aria-disabled:hover:bg-teal-950/40`}
        >
          {isChair ? 'Review' : 'Edit'}
        </ActionButton>
        <ActionButton
          onClick={onDismiss}
          aria-describedby={describedBy}
          unavailable={dismissUnavailable}
          data-dismiss-request
          className={`${POLL_REQUEST_BUTTON_CLASSES} cursor-pointer border-stone-300 text-stone-600
                      not-aria-disabled:hover:bg-stone-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-50
                      dark:border-stone-600 dark:text-stone-400 dark:not-aria-disabled:hover:bg-stone-800`}
        >
          {isChair ? 'Dismiss' : 'Withdraw'}
        </ActionButton>
      </div>
    </li>
  );
}
