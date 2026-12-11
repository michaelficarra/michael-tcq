import type { Server, Socket } from 'socket.io';
import type { ZodType } from 'zod';
import type {
  Ack,
  AgendaItem,
  ClientToServerEvents,
  LogEntry,
  PollRequest,
  ServerToClientEvents,
  User,
  UserKey,
  MeetingState,
} from '@tcq/shared';
import { toPlainUser, type SessionUser } from './session.js';
import {
  MEETING_NOT_FOUND_ERROR,
  userKey,
  buildUserRefIndex,
  userMatchesIndex,
  AgendaAddPayloadSchema,
  AgendaDeletePayloadSchema,
  AgendaEditPayloadSchema,
  AgendaReorderPayloadSchema,
  AgendaSetEpiloguePayloadSchema,
  AgendaSetProloguePayloadSchema,
  SessionAddPayloadSchema,
  SessionDeletePayloadSchema,
  SessionEditPayloadSchema,
  ChairAddPayloadSchema,
  ChairRemovePayloadSchema,
  MeetingSetTitlePayloadSchema,
  NextAgendaItemPayloadSchema,
  NextSpeakerPayloadSchema,
  PollApproveRequestPayloadSchema,
  PollReactPayloadSchema,
  PollRequestIdPayloadSchema,
  PollRequestPayloadSchema,
  PollStartPayloadSchema,
  QueueAddPayloadSchema,
  QueueRestorePayloadSchema,
  QueueEditPayloadSchema,
  QueueRemovePayloadSchema,
  QueueSupportPayloadSchema,
  QueueReorderPayloadSchema,
  QueueSetClosedPayloadSchema,
  QUEUE_ENTRY_DEFAULT_TOPICS,
  meetingConcluded,
  meetingNotRunningReason,
  queueBlockReason,
  queueMoveError,
  QUEUE_CHANGED_REASON,
  queueEntryAsText,
} from '@tcq/shared';
import type { MeetingManager } from './meetings.js';
import { ensureUser, MEETING_FULL_MESSAGE } from './meetings.js';
import { resolveOneSelection, resolveSelections, resolveUserRef } from './resolveUser.js';
import type { AppSettingsManager } from './appSettingsManager.js';
import { info, warning, error as logError, serialiseError, formatLatency } from './logger.js';
import { denormalisePayload, attributionFields, truncateForLog } from './socketLogger.js';
import { recordStateResync } from './socketCounters.js';
import { RateLimiter, RATE_LIMITS, formatRetryAfter } from './rateLimit.js';

/**
 * The most Socket.IO connections one user may hold open at once, across all
 * their tabs, windows, and devices. Admins are exempt.
 */
export const MAX_SOCKETS_PER_USER = 20;

/**
 * The most queue entries an `agenda-item-finished` log entry lists in its
 * `remainingQueue`; the rest are summarised in one closing line. Keeps each
 * log document small whatever the size of the queue.
 */
const REMAINING_QUEUE_SNAPSHOT_LIMIT = 100;

/** Why an agenda item or session wasn't added: another chair deleted the entry it was to follow. */
const ADDED_AFTER_MISSING_MESSAGE = 'The agenda entry to add after no longer exists';

/**
 * Events that add content to a meeting, and so are refused once it is over
 * its size budget (see `MeetingManager.isOverSizeBudget`). Everything else —
 * deletions, reorders, advances, poll reactions, joining — stays allowed, so
 * an oversized meeting can still be run and cleaned up. Some events add
 * content only with certain payloads; `addsContent` handles those.
 */
const CONTENT_ADDING_EVENTS: ReadonlySet<string> = new Set<keyof ClientToServerEvents>([
  'agenda:add',
  'agenda:edit',
  'agenda:setPrologue',
  'agenda:setEpilogue',
  'meeting:setTitle',
  'session:add',
  'session:edit',
  'queue:add',
  'queue:edit',
  'queue:restore',
  'poll:start',
  'poll:request',
  'poll:approveRequest',
]);

/**
 * Events whose client shows the error in a refusing ack itself, so whose
 * handlers answer through `answerTo`. A refused event outside this set also
 * gets an `error` event, which the client shows as a toast, as its handler
 * would have sent.
 */
const ACK_REPORTED_EVENTS: ReadonlySet<string> = new Set<keyof ClientToServerEvents>([
  'agenda:add',
  'agenda:edit',
  'agenda:setPrologue',
  'agenda:setEpilogue',
  'meeting:nextAgendaItem',
  'meeting:setTitle',
  'session:add',
  'session:edit',
  'queue:edit',
  'queue:restore',
  'queue:undoNext',
  'poll:start',
  'poll:request',
  'poll:approveRequest',
]);

/**
 * The events that Socket.IO raises on a socket itself. Its default parser
 * refuses them from a client, but the MessagePack parser lets them through,
 * and a `disconnect` handler can't tell a client's claim from the real thing.
 */
const SOCKET_IO_EVENTS: ReadonlySet<string> = new Set([
  'connect',
  'connect_error',
  'disconnect',
  'disconnecting',
  'newListener',
  'removeListener',
]);

/** The answer to a message from a socket that is in no meeting, or whose meeting has gone. */
const NOT_IN_MEETING_MESSAGE = 'You are not in a meeting';

/**
 * Whether an inbound event adds content to the meeting. Advancing the
 * agenda only does when it records a conclusion, and a `queue:support`
 * only when it gives a +1 rather than withdrawing one.
 */
function addsContent(event: string, payload: unknown): boolean {
  if (event === 'meeting:nextAgendaItem') {
    const conclusion = (payload as { conclusion?: unknown } | null | undefined)?.conclusion;
    return typeof conclusion === 'string' && conclusion.trim().length > 0;
  }
  if (event === 'queue:support') {
    return (payload as { supported?: unknown } | null | undefined)?.supported === true;
  }
  return CONTENT_ADDING_EVENTS.has(event);
}

/**
 * The queue as text for an `agenda-item-finished` log entry, or undefined
 * when the queue is empty. Each entry is one line, the same as Copy Queue
 * writes it (see `queueEntryAsText`), so Restore Queue can read it back.
 *
 * At most `REMAINING_QUEUE_SNAPSHOT_LIMIT` entries are listed. A final
 * "…and N more" line counts the rest; having no type label, it is skipped
 * by Restore Queue.
 */
function remainingQueueText(meeting: MeetingState): string | undefined {
  const ids = meeting.queue.orderedIds;
  if (ids.length === 0) return undefined;
  const lines = ids
    .slice(0, REMAINING_QUEUE_SNAPSHOT_LIMIT)
    .map((id) => queueEntryAsText(meeting.queue.entries[id], meeting.users));
  if (ids.length > REMAINING_QUEUE_SNAPSHOT_LIMIT) {
    lines.push(`…and ${ids.length - REMAINING_QUEUE_SNAPSHOT_LIMIT} more`);
  }
  return lines.join('\n');
}

/**
 * The 2 ways a handler answers a message: `accept` once its change is made,
 * or `refuse` with a user-facing reason. Both answer through the message's
 * ack. Without one, as from a script, a refusal is an `error` event instead.
 *
 * The sender's form closes when its message is accepted, so a handler
 * accepts before it broadcasts the change, as messages arrive in the order
 * they are sent. The other way round, a form would still be open as its own
 * change arrived: an agenda prologue's editor would take it for another
 * chair's edit, and a new poll would open on top of its setup form.
 */
function answerTo(socket: TypedSocket, ack: Ack | undefined) {
  // The type is only the client's word for it.
  const answer = typeof ack === 'function' ? ack : undefined;
  return {
    accept: () => answer?.({ ok: true }),
    refuse: (message: string) => {
      if (answer) answer({ ok: false, error: message });
      else socket.emit('error', message);
    },
  };
}

/**
 * Validate a wire payload against its Zod schema. On failure, call `refuse`
 * with a user-facing message and return null so the caller can early-return.
 */
function parsePayload<T>(schema: ZodType<T>, payload: unknown, refuse: (message: string) => void): T | null {
  const result = schema.safeParse(payload);
  if (!result.success) {
    refuse(result.error.issues[0]?.message ?? 'Invalid payload');
    return null;
  }
  return result.data;
}

// Presenter/chair selection resolution lives in `resolveUser.ts`
// (`resolveSelections`), provider-neutrally. The handlers below feed it the
// `UserSelection[]` from the wire.

// -- Log helpers --

/**
 * Finalise the duration of the last speaker in the current topic group.
 * Called before advancing to the next speaker or changing agenda items.
 */
function finaliseLastSpeakerDuration(meeting: MeetingState, now: string): void {
  const speakers = meeting.current.topicSpeakers;
  if (speakers.length > 0) {
    const last = speakers[speakers.length - 1];
    if (last.duration === undefined) {
      last.duration = new Date(now).getTime() - new Date(last.startTime).getTime();
    }
  }
}

/**
 * Finalise the current topic group into a TopicDiscussedLog entry
 * and append it to the meeting log. Resets the topic-group accumulator.
 * Returns the appended entry, or null if there was no topic group to
 * finalise.
 */
function finaliseTopicGroup(
  meetingManager: MeetingManager,
  meeting: MeetingState,
  chairId: UserKey,
  now: string,
): LogEntry | null {
  if (meeting.current.topicSpeakers.length === 0) return null;

  finaliseLastSpeakerDuration(meeting, now);

  const speakers = meeting.current.topicSpeakers;
  const firstStart = new Date(speakers[0].startTime).getTime();
  const duration = new Date(now).getTime() - firstStart;

  const stored = meetingManager.appendLog(meeting.id, {
    type: 'topic-discussed',
    timestamp: speakers[0].startTime,
    chairId,
    topicName: speakers[0].topic,
    speakers: [...speakers],
    duration,
  });

  meeting.current.topicSpeakers = [];
  return stored;
}

/**
 * Collect distinct participant user IDs from topic-discussed log entries
 * that occurred after a given timestamp (the agenda item start).
 * Excludes Point of Order speakers.
 */
function collectParticipantIds(
  meetingManager: MeetingManager,
  meeting: MeetingState,
  sinceTimestamp: string,
): UserKey[] {
  const seen = new Set<UserKey>();

  // Gather from finalised topic groups
  for (const entry of meetingManager.getLog(meeting.id)) {
    if (entry.type !== 'topic-discussed') continue;
    if (entry.timestamp < sinceTimestamp) continue;
    for (const speaker of entry.speakers) {
      if (speaker.type === 'point-of-order') continue;
      seen.add(speaker.userId);
    }
  }

  // Also include speakers from the current (not yet finalised) topic group
  for (const speaker of meeting.current.topicSpeakers) {
    if (speaker.type === 'point-of-order') continue;
    seen.add(speaker.userId);
  }

  return [...seen];
}

/**
 * Notify all sockets in a meeting room that the log has new entries.
 * The payload carries only the latest entry id; clients fetch the
 * actual data via `GET /api/meetings/:id/log?since=<theirCursor>`.
 * No-op when `latestId` is null, which happens when an attempted
 * `appendLog` returned null (e.g. the meeting was just removed).
 */
function emitLogDirty(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingId: string,
  latestId: string | null,
): void {
  if (latestId === null) return;
  io.to(meetingId).emit('log:dirty', latestId);
}

/**
 * Broadcast a change of speaker that `actorId` made, whether by calling the
 * next speaker or by undoing that, and persist it straight away, since
 * speaker changes are high-value events.
 */
function emitSpeakerChange(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  meeting: MeetingState,
  actorId: UserKey,
  trigger: 'speaker_advanced' | 'speaker_advance_undone',
): void {
  meeting.operational.lastAdvancementBy = actorId;
  emitDelta(io, meetingManager, meeting.id, 'speaker:advanced', {
    current: meeting.current,
    queue: meeting.queue,
    lastAdvancementBy: actorId,
    // The actor's User record may have just been refreshed by `ensureUser`,
    // so carry it on the delta so the client cache picks up the latest
    // profile.
    users: { [actorId]: meeting.users[actorId] },
  });
  // Mirror the historical full-state broadcast behaviour: clear
  // `lastAdvancementBy` after the emit so it only ever rides on the
  // immediately-following delta.
  delete meeting.operational.lastAdvancementBy;

  meetingManager.syncOne(meeting.id).catch((err) => {
    logError('meeting_sync_failed', { meetingId: meeting.id, trigger, error: serialiseError(err) });
  });
}

/** A Socket with our typed events and session user attached. */
type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

/**
 * Tracks how many sockets are connected to each meeting. Ephemeral — reset
 * when the process restarts. Persisted connection statistics (max
 * concurrent, last connection time) live on `meeting.operational` so they
 * survive restarts.
 */
const meetingClientCounts = new Map<string, number>();

/** Current active-connection count for a meeting (0 if unknown). */
export function getActiveConnectionCount(meetingId: string): number {
  return meetingClientCounts.get(meetingId) ?? 0;
}

/**
 * Broadcast the full `MeetingState` to all sockets in a meeting's room.
 * Reserved for the resync path: bulk operations like agenda import
 * where a single full-state emit is cheaper than dozens of typed deltas.
 * The initial-join and `state:resync` replies use `socket.emit('state',
 * ...)` directly to send to a single socket rather than the whole room.
 *
 * Mutation handlers should use `emitDelta` instead so connected clients
 * receive only the changed fields rather than the entire `MeetingState`.
 */
export function emitFullState(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  meetingId: string,
  appSettings: AppSettingsManager,
): void {
  const meeting = meetingManager.get(meetingId);
  if (meeting) {
    if (meeting.pollRequests && meeting.pollRequests.length > 0) {
      // Pending poll requests make the snapshot viewer-specific (only
      // chairs and each requester see them), so emit per socket.
      for (const s of roomSockets(io, meetingId)) {
        s.emit('state', decorateMeetingForClient(meeting, appSettings, getSocketUser(s)));
      }
    } else {
      // Nothing viewer-specific: one room broadcast, as before.
      io.to(meetingId).emit('state', decorateMeetingForClient(meeting, appSettings, undefined));
    }
    // Clear after broadcasting so it only applies to the broadcast that
    // immediately follows the handler that set it. Without this, a stale
    // value could be misattributed if a future code path changes the
    // current speaker without explicitly setting operational.lastAdvancementBy.
    delete meeting.operational.lastAdvancementBy;
  }
}

/**
 * Broadcast the consequences of an admin add/remove on the premium-user
 * list to every meeting room where the affected user is present.
 *
 * Scoped, not global: only rooms whose `meeting.users` map contains the
 * username are re-broadcast, so a list change affecting a user not in
 * any meeting fires no socket traffic at all. We ride on `emitFullState`
 * (rather than introducing a bespoke delta event) because:
 *   - `decorateMeetingForClient` already re-runs `stampPremium` from the
 *     manager on every emit, so a full-state broadcast naturally picks
 *     up the new flag for every user in the room.
 *   - Adding a new delta variant would touch the shared event interface,
 *     `applyDelta`, and three call sites for a feature that fires only
 *     when an admin toggles the list — too much surface for too little
 *     benefit.
 *
 * Note: `emitFullState` clears `lastAdvancementBy` as a side effect. Fine
 * for this code path because we never set it here; mentioned because
 * future readers might wonder why we picked the bulk path.
 */
export function broadcastPremiumChange(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  // The canonical premium reference whose flag changed (a GitHub handle or a
  // `provider:id`). Re-broadcast every meeting that contains a matching user.
  premiumRef: string,
): void {
  const index = buildUserRefIndex([premiumRef]);
  for (const meeting of meetingManager.listAll()) {
    if (Object.values(meeting.users).some((u) => userMatchesIndex(u, index))) {
      emitFullState(io, meetingManager, meeting.id, appSettings);
    }
  }
}

/** The set of `ServerToClientEvents` that participate in version sequencing. */
type DeltaEventName =
  | 'chairs:updated'
  | 'meeting:titleSet'
  | 'agenda:added'
  | 'agenda:edited'
  | 'agenda:deleted'
  | 'agenda:reordered'
  | 'agenda:prologueSet'
  | 'agenda:epilogueSet'
  | 'queue:added'
  | 'queue:edited'
  | 'queue:removed'
  | 'queue:supported'
  | 'queue:reordered'
  | 'queue:closedChanged'
  | 'speaker:advanced'
  | 'agenda:advanced'
  | 'poll:started'
  | 'poll:stopped'
  | 'poll:reacted';

type DeltaEventPayload<E extends DeltaEventName> = Parameters<ServerToClientEvents[E]>[0];

/**
 * Emit a versioned state-mutation delta to every socket in a meeting's
 * room. Handles the per-meeting version bump and short-circuits if the
 * meeting has been removed in the time between the handler starting
 * and reaching the emit.
 *
 * Every delta reports a change someone made to the meeting, so this is
 * also where those changes are recorded as activity for the retention
 * sweep (`MeetingManager.recordActivity`).
 */
function emitDelta<E extends DeltaEventName>(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  meetingId: string,
  event: E,
  payload: Omit<DeltaEventPayload<E>, 'version'>,
): void {
  const version = meetingManager.bumpVersion(meetingId);
  if (version === null) return;
  meetingManager.recordActivity(meetingId);
  // Socket.IO's typed `emit` resolves to a per-event signature derived
  // from `ServerToClientEvents[E]`, and TypeScript can't reconcile the
  // 15-arm discriminated union here. The public `payload` type above
  // still gives the call site full type safety; we route through `any`
  // only at the emit boundary.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (io.to(meetingId).emit as (event: E, payload: any) => void)(event, { ...payload, version });
}

/**
 * Stamp `isPremium: true` on a User if and only if they belong to the
 * premium tier (per the admin-managed list held by `AppSettingsManager`).
 * Non-premium users pass through by reference unchanged — we never write
 * `isPremium: false`, since absence is the default and keeps state/delta
 * payloads small (client treats absent as false).
 */
function stampPremium(u: User, appSettings: AppSettingsManager): User {
  return appSettings.isPremium(u) ? { ...u, isPremium: true } : u;
}

/**
 * Produce a wire-shaped copy of the meeting state for `viewer`: same
 * structure, but without the poll requests that aren't for them, and with
 * each User in `users` decorated via `stampPremium` so premium-tier
 * membership is visible to every client. Every copy of a meeting sent to a
 * client must come from here.
 *
 * The source meeting is never mutated — important because it's the live
 * in-memory record. Non-premium users are reused by reference, so this
 * is cheap when no premium participants are present.
 */
export function decorateMeetingForClient(
  meeting: MeetingState,
  appSettings: AppSettingsManager,
  viewer: SessionUser | undefined,
): MeetingState {
  const decoratedUsers: Record<UserKey, User> = {};
  for (const [k, u] of Object.entries(meeting.users)) {
    decoratedUsers[k as UserKey] = stampPremium(u, appSettings);
  }
  const decorated = { ...meeting, users: decoratedUsers };
  if (!meeting.pollRequests) return decorated;
  // Pending poll requests are only for chairs and their own requester.
  // Drop the rest entirely (not a stub): even knowing that someone has a
  // pending request, and when, would be usable as a side channel.
  const visible = meeting.pollRequests.filter((r) => canSeePollRequest(r, meeting, viewer));
  if (visible.length > 0) return { ...decorated, pollRequests: visible };
  delete decorated.pollRequests;
  return decorated;
}

/**
 * Whether `viewer` may see pending poll request `r` at all: chairs see
 * every request, a participant sees only their own.
 */
function canSeePollRequest(r: PollRequest, meeting: MeetingState, viewer: SessionUser | undefined): boolean {
  if (!viewer) return false;
  const key = userKey(viewer);
  return r.requesterId === key || meeting.chairIds.includes(key);
}

/**
 * Every socket currently in a meeting's room (synchronous; single-node
 * adapter). Defensive about the adapter shape so callers holding a
 * minimal `io` (some route tests) degrade to "no sockets" rather than
 * throwing.
 */
function roomSockets(io: Server<ClientToServerEvents, ServerToClientEvents>, meetingId: string): TypedSocket[] {
  const ids = io.sockets?.adapter?.rooms?.get(meetingId);
  if (!ids) return [];
  const out: TypedSocket[] = [];
  for (const id of ids) {
    const s = io.sockets.sockets.get(id);
    if (s) out.push(s);
  }
  return out;
}

/**
 * Send an unversioned poll-request event (`poll:requested` /
 * `poll:requestRemoved`) to exactly the sockets allowed to see `request`:
 * the meeting's chairs and the requester. Everyone else receives nothing.
 */
function emitToPollRequestAudience<E extends 'poll:requested' | 'poll:requestRemoved'>(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meeting: MeetingState,
  request: PollRequest,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): void {
  for (const s of roomSockets(io, meeting.id)) {
    if (!canSeePollRequest(request, meeting, getSocketUser(s))) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (s.emit as (event: E, payload: any) => void)(event, payload);
  }
}

/**
 * Build a small `users` map containing just the User records relevant to
 * a delta — used to piggy-back newly-introduced user records onto the
 * delta that first referenced them. The client merges these into its
 * locally-cached `users` so it can render badges immediately without an
 * extra fetch. Idempotent; passing already-known users is harmless.
 *
 * Each User is run through `stampPremium` so deltas carry the premium
 * flag on the same broadcast boundary as full-state emits, and reduced to
 * their profile, since callers pass the acting session user.
 */
function usersRecordFor(users: User[], appSettings: AppSettingsManager): Record<UserKey, User> {
  const out: Record<UserKey, User> = {};
  for (const u of users) {
    out[userKey(u)] = stampPremium(toPlainUser(u), appSettings);
  }
  return out;
}

/**
 * Register Socket.IO event handlers.
 *
 * Each socket goes through this flow:
 * 1. Connect — session is available via the shared Express middleware.
 * 2. `join` — client sends a meeting ID; socket joins that room and
 *    receives the full current state.
 * 3. (Future steps add more event handlers here for queue/agenda actions.)
 * 4. Disconnect — decrement the client count; start cleanup timer if zero.
 */
export function registerSocketHandlers(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
): void {
  // Both are keyed per user and shared by all of a user's sockets, so
  // opening more tabs doesn't buy a bigger budget.
  const eventLimiter = new RateLimiter({ name: 'socket_events', ...RATE_LIMITS.socketEvents });
  const connectionsPerUser = new Map<UserKey, number>();

  /**
   * Read the log of the meeting that a socket is about to join, if it isn't in
   * memory already. A failure is only logged, as `joinMeeting` finds that the
   * log is missing.
   */
  const prepareLog = async (meetingId: string): Promise<void> => {
    if (meetingManager.isDeleted(meetingId)) return;
    try {
      await meetingManager.loadLog(meetingId);
    } catch (err) {
      logError('log_load_failed', { meetingId, error: serialiseError(err) });
    }
  };

  // The handlers below read and add to the meeting's log without waiting for
  // it, so this waits for it first. The client isn't told that it's connected
  // until then, and holds on to anything it sends.
  io.use((socket, next) => {
    const meetingId: unknown = socket.handshake.auth.meetingId;
    if (!getSocketUser(socket) || typeof meetingId !== 'string') {
      next();
      return;
    }
    void prepareLog(meetingId).then(() => next());
  });

  io.on('connection', (socket: TypedSocket) => {
    // The user was attached to the session by the mock auth (or real OAuth later).
    // Socket.IO shares the Express session via middleware configured in index.ts.
    const user = getSocketUser(socket);
    if (!user) {
      warning('socket_unauthenticated', { socketId: socket.id });
      socket.disconnect(true);
      return;
    }

    // Cap the connections one user holds open. Admins are neither capped
    // nor counted. The count is released in the `disconnect` handler.
    const connectionKey = user.isAdmin ? null : userKey(user);
    if (connectionKey !== null) {
      const open = connectionsPerUser.get(connectionKey) ?? 0;
      if (open >= MAX_SOCKETS_PER_USER) {
        warning('socket_connection_limit', { socketId: socket.id, ...attributionFields(user) });
        socket.emit(
          'error',
          `You have too many TCQ tabs or windows open (at most ${MAX_SOCKETS_PER_USER}). Close some to carry on here.`,
        );
        socket.disconnect(true);
        return;
      }
      connectionsPerUser.set(connectionKey, open + 1);
    }

    // The meeting the client names in its handshake. The socket joins it at
    // the end of this handler.
    const requested: unknown = socket.handshake.auth.meetingId;
    const handshakeMeetingId = typeof requested === 'string' ? requested : undefined;

    info('socket_connected', {
      socketId: socket.id,
      ...attributionFields(user),
      ...(handshakeMeetingId !== undefined ? { meetingId: truncateForLog(handshakeMeetingId) } : {}),
    });

    // Track which meeting this socket has joined (at most one). The client can
    // join another at any time, so a handler that awaits must copy this first
    // and use only the copy: otherwise, it would finish in a meeting where it
    // never checked what the user may do. Their role can change during the wait
    // too, so a handler that has yet to make its change must check that again.
    let joinedMeetingId: string | null = null;

    /** Refuse a message that takes no ack, so that can't be answered through one (see `answerTo`). */
    const sendError = (message: string) => socket.emit('error', message);

    // Close the connection of a client that sends one of Socket.IO's own
    // events, as the default parser does. No honest client can, as the client
    // library refuses to send them.
    socket.use(([event], next) => {
      if (!SOCKET_IO_EVENTS.has(event)) {
        next();
        return;
      }
      warning('socket_reserved_event', { socketId: socket.id, event, ...attributionFields(user) });
      socket.disconnect(true);
    });

    // Limits middleware: drops an event that's over the user's rate limit,
    // or that would add content to a meeting over its size budget. Runs
    // before the logger below, so a flood of dropped events isn't logged.
    // A dropped event with an ack is answered through it (every ack is an
    // `Ack`), and the client is sent an `error` toast unless it reports the
    // ack's error itself — for the rate limit, only on the first rejection of
    // a run.
    socket.use((packet, next) => {
      const [event, ...args] = packet as [string, ...unknown[]];
      const last = args.at(-1);
      const ack = typeof last === 'function' ? (last as Ack) : undefined;
      const refuse = (message: string, notify: boolean) => {
        if (ack) ack({ ok: false, error: message });
        if (notify && !(ack && ACK_REPORTED_EVENTS.has(event))) socket.emit('error', message);
      };

      if (!user.isAdmin) {
        const result = eventLimiter.consume(userKey(user));
        if (!result.allowed) {
          if (result.firstRejection) {
            warning('rate_limited', { limiter: eventLimiter.name, event, ...attributionFields(user) });
          }
          refuse(
            `You're making changes too quickly. Try again in ${formatRetryAfter(result.retryAfterMs)}.`,
            result.firstRejection,
          );
          return;
        }
      }

      if (joinedMeetingId && addsContent(event, args[0]) && meetingManager.isOverSizeBudget(joinedMeetingId)) {
        refuse(MEETING_FULL_MESSAGE, true);
        return;
      }

      next();
    });

    // Per-event logger — fires once per inbound packet before dispatch.
    // Logs the event name, the payload arguments (minus any ack
    // callbacks, which aren't serialisable), and a convenience top-level
    // `meetingId`. Entity IDs inside the payload are denormalised — we
    // look each one up in the meeting state and substitute the entity
    // itself, so a line like `agenda:reorder` shows the full agenda item
    // being moved rather than an opaque UUID. The payload hasn't been
    // validated yet, so what's logged is cut down to size first.
    socket.use((packet, next) => {
      const [event, ...args] = packet as [string, ...unknown[]];
      // Drop functions (ack callbacks) from the serialised payload.
      const rawArgs = args.filter((a) => typeof a !== 'function');
      const firstArg = rawArgs[0];
      const meetingId =
        typeof firstArg === 'string'
          ? firstArg
          : firstArg && typeof firstArg === 'object' && 'meetingId' in firstArg
            ? (firstArg as { meetingId?: string }).meetingId
            : undefined;
      // Resolve the meeting: prefer the already-joined room, fall back
      // to the meetingId on the payload (covers the initial `join`).
      const meeting =
        (joinedMeetingId ? meetingManager.get(joinedMeetingId) : undefined) ??
        (meetingId ? meetingManager.get(meetingId) : undefined);
      const loggedArgs = rawArgs.map((a) => truncateForLog(denormalisePayload(event, a, meeting)));
      const start = process.hrtime.bigint();
      next();
      // `next()` is synchronous for middleware — handler dispatch happens
      // after middleware chain completes. We log the event here; handler
      // latency isn't measurable from this vantage point since handlers
      // are registered via socket.on and run asynchronously.
      const latency = formatLatency(process.hrtime.bigint() - start);
      info('socket_event', {
        event,
        socketId: socket.id,
        ...attributionFields(user),
        ...(meetingId ? { meetingId: truncateForLog(meetingId) } : {}),
        // Single-arg events (like `join: meetingId`) flatten to one value;
        // multi-arg events keep the array form so positional relationships
        // are preserved.
        args: loggedArgs.length === 1 ? loggedArgs[0] : loggedArgs,
        middlewareLatency: latency,
      });
    });

    /**
     * Refuse to move an agenda entry or a queue entry. The client draws a move
     * without waiting for the answer, so the error comes with the meeting as
     * it is, which puts everything back where it belongs.
     */
    const refuseMove = (message: string) => {
      sendError(message);
      const meeting = joinedMeetingId && meetingManager.get(joinedMeetingId);
      if (meeting) socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
    };

    // Queue entries this socket added via the interactive (pending) path
    // and which haven't been finalised yet. On disconnect we finalise any
    // still-pending entries with the default-for-type topic so the row
    // doesn't get stuck on a bouncing-dots typing indicator for every
    // remaining participant. Entries are removed from this set when the
    // socket finalises them or when they're noticed to be no longer
    // pending (edit/remove from elsewhere clears the flag).
    const pendingEntryIds = new Set<string>();

    // --- join ---
    // Add the socket to the meeting's Socket.IO room and send it the full
    // current state. The app's client names its meeting in the handshake,
    // and is joined to it once every handler is registered (below); the
    // `join` event serves other clients, such as the seed and load-test
    // scripts.
    const joinMeeting = (meetingId: string) => {
      const meeting = meetingManager.get(meetingId);
      // Soft-deleted meetings are indistinguishable from non-existent
      // ones over the socket transport — the admin DELETE handler
      // proactively boots any sockets that were already joined, so the
      // only callers that hit this branch are clients deep-linking to
      // a stale id.
      if (!meeting || meeting.deletedAt !== undefined) {
        socket.emit('error', MEETING_NOT_FOUND_ERROR);
        return;
      }

      if (!meetingManager.isLogLoaded(meetingId)) {
        // The client tries again a little later.
        socket.emit('error', 'The server couldn’t load this meeting. Trying again…');
        socket.disconnect(true);
        return;
      }

      // Leave any previously joined meeting room
      if (joinedMeetingId) {
        socket.leave(joinedMeetingId);
        decrementClientCount(io, joinedMeetingId, meetingManager);
      }

      // Join the new meeting room
      joinedMeetingId = meetingId;
      socket.join(meetingId);
      incrementClientCount(io, meetingId, meetingManager);

      // Record this user in the persisted participants list if they
      // haven't already joined. Distinct from `users`, which also grows
      // when someone is referenced in an agenda item or queue entry even
      // without connecting.
      const joinerKey = userKey(user);
      if (!meeting.participantIds.includes(joinerKey)) {
        meeting.participantIds.push(joinerKey);
        meetingManager.markDirty(meetingId);
      }

      // Also record the joining user in `meeting.users` so they surface in
      // the username-autocomplete tier-1 candidates (people in the same
      // meeting). Without this, a user who connects but never grabs the
      // floor / is named on an agenda item / enters the queue would be
      // invisible to tier 1 even though they're sitting in the room.
      // `ensureUser` overwrites in place, so refreshing on every join also
      // picks up display-name / company changes between sessions.
      ensureUser(meeting, user);

      // Tell the client which deploy this server came from, so that a page
      // from before it can reload. `K_REVISION` is set by scripts/deploy.sh,
      // so it is absent in local development, where no page needs to.
      socket.emit('server:revision', { revision: process.env.K_REVISION ?? null });

      // Send the full current state to this socket only
      socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
    };
    socket.on('join', (meetingId) => {
      // Join at once if possible, so that events sent straight after this one
      // find the socket in the meeting.
      if (!meetingManager.has(meetingId) || meetingManager.isLogLoaded(meetingId)) {
        joinMeeting(meetingId);
        return;
      }
      void prepareLog(meetingId).then(() => {
        if (socket.connected) joinMeeting(meetingId);
      });
    });

    // --- state:resync ---
    // Client noticed a gap in the delta-version sequence and wants a
    // fresh full-state snapshot. Reply only to the requesting socket so
    // we don't re-broadcast to clients that are already up to date.
    // Also bumps a server-wide counter — in steady state this should be
    // near-zero per meeting; a rising count is the canary for a delta
    // reducer silently mis-applying state on the client side.
    socket.on('state:resync', () => {
      if (!joinedMeetingId) return;
      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      recordStateResync();
      socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
    });

    /**
     * Whether this user may change who chairs the meeting, telling them if
     * not. Chairs may, and so may admins.
     */
    const mayChangeChairs = (meetingId: string): boolean => {
      if (user.isAdmin || meetingManager.isChair(meetingId, user)) return true;
      sendError('Only chairs or admins can change the chairs');
      return false;
    };

    /**
     * Tell everyone who the chairs are now that `changed` has become or
     * stopped being one. That gives them a different set of pending poll
     * requests (all of them as a chair, only their own otherwise), so they
     * are also sent a fresh, correctly filtered snapshot.
     */
    const broadcastChairs = (meeting: MeetingState, changed: User) => {
      emitDelta(io, meetingManager, meeting.id, 'chairs:updated', {
        chairIds: meeting.chairIds,
        users: usersRecordFor([changed], appSettings),
      });
      for (const s of roomSockets(io, meeting.id)) {
        const viewer = getSocketUser(s);
        if (viewer && userKey(viewer) === userKey(changed)) {
          s.emit('state', decorateMeetingForClient(meeting, appSettings, viewer));
        }
      }
    };

    // --- meeting:addChair ---
    // Adding somebody who is a chair already changes nothing, as another
    // chair may just have added them too.
    socket.on('meeting:addChair', async (payload) => {
      if (!joinedMeetingId) return;
      const meetingId = joinedMeetingId;
      if (!mayChangeChairs(meetingId)) return;
      const parsed = parsePayload(ChairAddPayloadSchema, payload, sendError);
      if (!parsed) return;

      const added = await resolveOneSelection(user, meetingManager.get(meetingId), parsed.user);
      if (!added) {
        sendError('No such user was found');
        return;
      }
      // The sender may have stopped being a chair during the lookup.
      const meeting = meetingManager.get(meetingId);
      if (!meeting || !mayChangeChairs(meetingId)) return;
      if (meeting.chairIds.includes(userKey(added))) return;
      const full = meetingManager.capacityError(meetingId, { chairs: 1, users: [added] });
      if (full) {
        sendError(full);
        return;
      }
      meetingManager.addChair(meetingId, added);
      broadcastChairs(meeting, added);
    });

    // --- meeting:removeChair ---
    // A chair can't remove themselves, which also keeps the meeting from
    // losing its last one. An admin can do both.
    socket.on('meeting:removeChair', (payload) => {
      if (!joinedMeetingId || !mayChangeChairs(joinedMeetingId)) return;
      const parsed = parsePayload(ChairRemovePayloadSchema, payload, sendError);
      if (!parsed) return;
      const key = userKey(parsed);
      if (!user.isAdmin && key === userKey(user)) {
        sendError('You cannot remove yourself as a chair');
        return;
      }
      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting || !meetingManager.removeChair(joinedMeetingId, key)) return;
      broadcastChairs(meeting, meeting.users[key]);
    });

    // --- meeting:setTitle ---
    // Chair renames the meeting. A blank title (the schema trims it) resets
    // it to the meeting's ID, so the delta carries the title as stored.
    socket.on('meeting:setTitle', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can rename the meeting');
        return;
      }
      const parsed = parsePayload(MeetingSetTitlePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = meetingManager.setTitle(joinedMeetingId, parsed.title);
      if (value === null) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'meeting:titleSet', { value });
    });

    // --- agenda:add ---
    // Chair adds a new agenda item. Presenters arrive as `UserSelection`s and
    // are resolved provider-neutrally via `resolveSelections` (picked accounts
    // re-resolved against the provider; unmatched free text → placeholders).
    socket.on('agenda:add', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      const meetingId = joinedMeetingId;
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can add agenda items');
        return;
      }

      const parsed = parsePayload(AgendaAddPayloadSchema, payload, refuse);
      if (!parsed) return;
      const { name, presenters: presenterSelections } = parsed;

      const agendaFull = meetingManager.capacityError(meetingId, { agendaEntries: 1 });
      if (agendaFull) {
        refuse(agendaFull);
        return;
      }

      const meeting = meetingManager.get(meetingId);
      const resolved = resolveSelections(user, meeting, presenterSelections);
      // Sync-when-possible: the await is only paid when at least one
      // presenter required a provider lookup, preserving the synchronous
      // handler ordering everywhere else.
      const presenters = resolved instanceof Promise ? await resolved : resolved;
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can add agenda items');
        return;
      }
      const overCapacity = meetingManager.capacityError(meetingId, { agendaEntries: 1, users: presenters });
      if (overCapacity) {
        refuse(overCapacity);
        return;
      }

      // The schema already constrains duration to a positive whole number of
      // minutes; undefined = no estimate.
      const entry = meetingManager.addAgendaItem(meetingId, name, presenters, parsed.duration, parsed.afterId);
      if (!entry) {
        refuse(ADDED_AFTER_MISSING_MESSAGE);
        return;
      }

      // Past-final auto-activation: the manager mutates `current`/`queue`
      // atomically with the add when the meeting was past-final. Detect
      // it by checking whether the new item is now the current one —
      // then mirror the advance handler's side-effects (log
      // `agenda-item-started`, stamp `lastAdvancementBy`, bundle the
      // fresh state into the delta so clients apply it atomically).
      const meetingAfter = meetingManager.get(meetingId);
      const autoActivated = meetingAfter !== undefined && meetingAfter.current.agendaItemId === entry.id;

      let logIdToEmit: string | null = null;
      let chairId: UserKey | undefined;
      if (autoActivated) {
        chairId = ensureUser(meetingAfter, user);
        const startedEntry = meetingManager.appendLog(meetingId, {
          type: 'agenda-item-started',
          timestamp: meetingAfter.current.agendaItemStartTime ?? new Date().toISOString(),
          chairId,
          itemId: entry.id,
          itemName: entry.name,
          itemPresenterIds: entry.presenterIds,
        });
        if (startedEntry) logIdToEmit = startedEntry.id;
        meetingAfter.operational.lastAdvancementBy = chairId;
      }

      // The chair's User record always rides along on auto-activation so
      // any profile changes propagate to client caches. Plain presenter records cover the
      // standard "added an item with new presenters" case.
      const usersForDelta: Record<UserKey, User> = usersRecordFor(presenters, appSettings);
      if (autoActivated && chairId) usersForDelta[chairId] = meetingAfter.users[chairId];

      accept();
      emitDelta(io, meetingManager, meetingId, 'agenda:added', {
        entry,
        afterId: parsed.afterId,
        current: autoActivated ? meetingAfter.current : undefined,
        queue: autoActivated ? meetingAfter.queue : undefined,
        lastAdvancementBy: autoActivated ? chairId : undefined,
        users: usersForDelta,
      });
      if (autoActivated) {
        delete meetingAfter.operational.lastAdvancementBy;
        emitLogDirty(io, meetingId, logIdToEmit);
        // Auto-activation is a high-value event (it transitions the
        // meeting from past-final back into in-progress) — persist
        // immediately like the advance handler.
        meetingManager.syncOne(meetingId).catch((err) => {
          logError('meeting_sync_failed', {
            meetingId: meetingId,
            trigger: 'agenda_added_auto_activated',
            error: serialiseError(err),
          });
        });
      }
    });

    // --- agenda:edit ---
    // Chair edits an existing agenda item's name, presenters, or duration.
    socket.on('agenda:edit', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      const meetingId = joinedMeetingId;
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can edit agenda items');
        return;
      }

      const parsed = parsePayload(AgendaEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      const updates: { name?: string; presenters?: User[]; durationMinutes?: number | null } = {};

      if (parsed.name !== undefined) updates.name = parsed.name;

      if (parsed.presenters !== undefined) {
        const meeting = meetingManager.get(meetingId);
        const resolved = resolveSelections(user, meeting, parsed.presenters);
        updates.presenters = resolved instanceof Promise ? await resolved : resolved;
        if (!meetingManager.isChair(meetingId, user)) {
          refuse('Only chairs can edit agenda items');
          return;
        }
        const tooManyPeople = meetingManager.capacityError(meetingId, { users: updates.presenters });
        if (tooManyPeople) {
          refuse(tooManyPeople);
          return;
        }
      }

      if (parsed.duration !== undefined) {
        // null clears the duration; 0 or negative also clears it
        updates.durationMinutes = parsed.duration === null || parsed.duration <= 0 ? null : parsed.duration;
      }

      const edited = meetingManager.editAgendaItem(meetingId, parsed.id, updates);
      if (!edited) {
        refuse('Agenda item not found');
        return;
      }

      const meeting = meetingManager.get(meetingId);
      const entry = meeting?.agenda.find((e) => e.id === parsed.id);
      if (!entry) return;
      accept();
      emitDelta(io, meetingManager, meetingId, 'agenda:edited', {
        id: parsed.id,
        entry,
        users: updates.presenters ? usersRecordFor(updates.presenters, appSettings) : undefined,
      });
    });

    // --- agenda:delete ---
    // Chair removes an agenda item by ID.
    socket.on('agenda:delete', (payload) => {
      if (!joinedMeetingId) return;
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        socket.emit('error', 'Only chairs can delete agenda items');
        return;
      }

      const parsed = parsePayload(AgendaDeletePayloadSchema, payload, sendError);
      if (!parsed) return;

      // The current agenda item is off-limits — the chair must advance
      // (Next Agenda Item) to move off it before it can be deleted.
      // Emit a distinct error so the UI can explain why if it somehow
      // sends the request despite hiding the button.
      const meetingBefore = meetingManager.get(joinedMeetingId);
      if (meetingBefore?.current.agendaItemId === parsed.id) {
        socket.emit('error', 'Cannot delete the current agenda item');
        return;
      }

      const deleted = meetingManager.deleteAgendaItem(joinedMeetingId, parsed.id);
      if (!deleted) {
        socket.emit('error', 'Agenda item not found');
        return;
      }

      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:deleted', {
        id: parsed.id,
        currentCleared: false,
      });
    });

    // --- agenda:reorder ---
    // Chair reorders agenda items by moving one from oldIndex to newIndex.
    socket.on('agenda:reorder', (payload) => {
      if (!joinedMeetingId) return;
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuseMove('Only chairs can reorder agenda items');
        return;
      }

      const parsed = parsePayload(AgendaReorderPayloadSchema, payload, refuseMove);
      if (!parsed) return;

      const reordered = meetingManager.reorderAgendaItem(joinedMeetingId, parsed.id, parsed.afterId);
      if (!reordered) {
        refuseMove('The agenda has changed — the entry was not moved');
        return;
      }

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:reordered', {
        orderedIds: meeting.agenda.map((e) => e.id),
      });
    });

    // --- agenda:setPrologue ---
    // Chair sets or clears the agenda prologue (block markdown shown
    // above the agenda list). Empty or whitespace-only input is
    // normalised to "cleared" — saving with an empty editor is the
    // documented way to delete.
    socket.on('agenda:setPrologue', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can edit the agenda prologue');
        return;
      }
      const parsed = parsePayload(AgendaSetProloguePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = parsed.prologue && parsed.prologue.length > 0 ? parsed.prologue : undefined;
      const ok = meetingManager.setPrologue(joinedMeetingId, value);
      if (!ok) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:prologueSet', { value });
    });

    // --- agenda:setEpilogue ---
    // Same shape as `agenda:setPrologue` but for the epilogue section.
    socket.on('agenda:setEpilogue', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can edit the agenda epilogue');
        return;
      }
      const parsed = parsePayload(AgendaSetEpiloguePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = parsed.epilogue && parsed.epilogue.length > 0 ? parsed.epilogue : undefined;
      const ok = meetingManager.setEpilogue(joinedMeetingId, value);
      if (!ok) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:epilogueSet', { value });
    });

    // --- session:add ---
    // Chair adds a new session header, appended or placed by `afterId`.
    socket.on('session:add', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can add sessions');
        return;
      }

      const parsed = parsePayload(SessionAddPayloadSchema, payload, refuse);
      if (!parsed) return;

      const agendaFull = meetingManager.capacityError(joinedMeetingId, { agendaEntries: 1 });
      if (agendaFull) {
        refuse(agendaFull);
        return;
      }

      const session = meetingManager.addSession(joinedMeetingId, parsed.name, parsed.capacity, parsed.afterId);
      if (!session) {
        refuse(ADDED_AFTER_MISSING_MESSAGE);
        return;
      }
      // Sessions are agenda entries — they share the `agenda:added` channel.
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:added', { entry: session, afterId: parsed.afterId });
    });

    // --- session:edit ---
    // Chair edits an existing session's name or capacity.
    socket.on('session:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can edit sessions');
        return;
      }

      const parsed = parsePayload(SessionEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      const updates: { name?: string; capacity?: number } = {};
      if (parsed.name !== undefined) updates.name = parsed.name;
      if (parsed.capacity !== undefined) updates.capacity = parsed.capacity;

      const edited = meetingManager.editSession(joinedMeetingId, parsed.id, updates);
      if (!edited) {
        refuse('Session not found');
        return;
      }

      const meeting = meetingManager.get(joinedMeetingId);
      const entry = meeting?.agenda.find((e) => e.id === parsed.id);
      if (!entry) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:edited', { id: parsed.id, entry });
    });

    // --- session:delete ---
    // Chair removes a session header. Contained agenda items are left
    // alone — containment is a client-side display concept.
    socket.on('session:delete', (payload) => {
      if (!joinedMeetingId) return;
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        socket.emit('error', 'Only chairs can delete sessions');
        return;
      }

      const parsed = parsePayload(SessionDeletePayloadSchema, payload, sendError);
      if (!parsed) return;

      const deleted = meetingManager.deleteSession(joinedMeetingId, parsed.id);
      if (!deleted) {
        socket.emit('error', 'Session not found');
        return;
      }

      // Sessions can't be the current agenda item (only items can), so
      // `currentCleared` is always false here.
      emitDelta(io, meetingManager, joinedMeetingId, 'agenda:deleted', {
        id: parsed.id,
        currentCleared: false,
      });
    });

    // --- queue:add ---
    // Any authenticated user can add themselves to the speaker queue.
    // Chairs add entries on others' behalf with `queue:restore` instead.
    //
    // For `type: 'reply'`, the client sends the speakerId of the CurrentTopic
    // it saw as a precondition. This guards the race where the chair advances
    // the agenda (which clears the topic) or advances onto a different topic
    // between the user clicking Reply and this handler running — we reject
    // rather than attach the reply to the wrong topic.
    socket.on('queue:add', async (payload, ack?) => {
      // ack is optional — older clients may emit without a callback.
      const respond = typeof ack === 'function' ? ack : () => {};

      if (!joinedMeetingId) return;

      const parsed = parsePayload(QueueAddPayloadSchema, payload, sendError);
      if (!parsed) {
        respond({ ok: false, error: 'Invalid payload' });
        return;
      }

      const addMeeting = meetingManager.get(joinedMeetingId);

      // Reject discussion entries while no agenda item is current, as there is
      // nothing to raise them about, and, except from chairs, while the queue
      // is closed. Point of Order is exempt: procedural interruptions are
      // always permitted. This gate sits above every other check on purpose.
      const blocked = addMeeting && queueBlockReason(addMeeting, meetingManager.isChair(joinedMeetingId, user));
      if (blocked && parsed.type !== 'point-of-order') {
        socket.emit('error', blocked);
        respond({ ok: false, error: blocked });
        return;
      }

      // Precondition check for replies: the topic the user intended to reply
      // to must still be the current topic. `undefined` in the payload means
      // the client didn't send the precondition — treat that as a mismatch
      // for replies so stale clients can't silently bypass the guard. There
      // must also actually be a current topic — a reply with no topic to
      // reply to is nonsensical regardless of what the client claimed.
      if (parsed.type === 'reply') {
        const currentSpeakerId = addMeeting?.current.topic?.speakerId ?? null;
        const claimedSpeakerId = parsed.currentTopicSpeakerId ?? null;
        const noActiveTopic = currentSpeakerId === null;
        const preconditionMismatch =
          parsed.currentTopicSpeakerId === undefined || currentSpeakerId !== claimedSpeakerId;
        if (noActiveTopic || preconditionMismatch) {
          // Re-broadcast state to the stale client so it reconciles.
          if (addMeeting) socket.emit('state', decorateMeetingForClient(addMeeting, appSettings, user));
          const message = noActiveTopic
            ? 'No topic is currently active - you can not reply'
            : 'Topic has changed — your reply was not added';
          socket.emit('error', message);
          respond({ ok: false, error: message });
          return;
        }
      }

      // Chairs aren't held to the per-person cap: they manage the queue for
      // everyone, and their own entries are rare.
      const queueFull = meetingManager.capacityError(joinedMeetingId, {
        queueEntries: 1,
        queueOwner: meetingManager.isChair(joinedMeetingId, user) ? undefined : userKey(user),
      });
      if (queueFull) {
        socket.emit('error', queueFull);
        respond({ ok: false, error: queueFull });
        return;
      }

      // Decide whether this is a "pending initial-edit" add or a finished
      // add. We honour the client's `pending` flag; when set, we also stamp
      // the default-for-type topic so the entry has a sensible value to fall
      // back to if the author cancels (Escape/empty Save).
      const isPendingAdd = parsed.pending === true;
      const topic = parsed.topic ?? (isPendingAdd ? QUEUE_ENTRY_DEFAULT_TOPICS[parsed.type] : '');
      if (!topic) {
        // Non-pending adds without a topic are invalid (the schema lets it
        // through because pending omits it). Surface a clear error rather
        // than persisting an empty topic.
        socket.emit('error', 'Topic is required');
        respond({ ok: false, error: 'Topic is required' });
        return;
      }

      const entry = meetingManager.addQueueEntry(joinedMeetingId, parsed.type, topic, user, isPendingAdd);
      if (!entry) {
        socket.emit('error', 'Failed to add queue entry');
        respond({ ok: false, error: 'Failed to add queue entry' });
        return;
      }

      // Track for disconnect-finalise. Only the socket that created the
      // pending entry tracks it; if the user has another tab open with the
      // editor, that other tab is unaffected by this socket's disconnect.
      // Entries that have since left the queue some other way (removed,
      // cleared by an advance) are forgotten first, so the set only ever
      // holds live pending entries however many this socket creates.
      if (isPendingAdd) {
        for (const id of pendingEntryIds) {
          if (!meetingManager.getQueueEntry(joinedMeetingId, id)?.pending) pendingEntryIds.delete(id);
        }
        pendingEntryIds.add(entry.id);
      }

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      const position = meeting.queue.orderedIds.indexOf(entry.id);
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:added', {
        entry,
        position,
        users: usersRecordFor([user], appSettings),
      });
      respond({ ok: true });
    });

    // --- queue:restore ---
    // A chair re-adds a copied queue ("Restore Queue") on behalf of its
    // original authors, in one message. The restore is accepted or refused
    // as a whole and the outcome reported through the ack, which the client
    // surfaces itself (so no `error` event is emitted when there's an ack).
    //
    // Unlike `queue:add`, a restore skips the reply precondition (restoring
    // is a deliberate chair action, not a UI race) and isn't held to the
    // per-person cap (the entries are other people's). It is refused while
    // no agenda item is current, Points of Order included: restoring a
    // queue only makes sense against the item it was captured from.
    socket.on('queue:restore', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      const meetingId = joinedMeetingId;
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can restore the queue');
        return;
      }

      const parsed = parsePayload(QueueRestorePayloadSchema, payload, refuse);
      if (!parsed) return;
      const { entries } = parsed;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      const notRunning = meetingNotRunningReason(meeting.current);
      if (notRunning) {
        refuse(notRunning);
        return;
      }

      // Check there's room before spending lookups on the authors…
      const queueFull = meetingManager.capacityError(meetingId, { queueEntries: entries.length });
      if (queueFull) {
        refuse(queueFull);
        return;
      }

      // Resolve each distinct author once. An entry without one is the
      // restoring chair's own.
      const refs = [...new Set(entries.flatMap((e) => (e.asUsername === undefined ? [] : [e.asUsername])))];
      const authors = new Map<string, User>(
        await Promise.all(refs.map(async (ref) => [ref, await resolveUserRef(user, meeting, ref)] as const)),
      );
      const entryUsers = entries.map((e) => (e.asUsername === undefined ? user : authors.get(e.asUsername)!));

      // …and again once they're resolved, as the meeting and its chairs may
      // have changed during the lookups.
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can restore the queue');
        return;
      }
      const overCapacity =
        meetingNotRunningReason(meeting.current) ??
        meetingManager.capacityError(meetingId, { queueEntries: entries.length, users: entryUsers });
      if (overCapacity) {
        refuse(overCapacity);
        return;
      }

      entries.forEach((e, i) => meetingManager.addQueueEntry(meetingId, e.type, e.topic, entryUsers[i]));

      // One full-state broadcast rather than a `queue:added` delta per
      // entry, as for a bulk agenda import. Like an import, it bypasses
      // `emitDelta`, so it records its activity itself.
      meetingManager.recordActivity(meetingId);
      accept();
      emitFullState(io, meetingManager, meetingId, appSettings);
    });

    // --- queue:edit ---
    // Edit an existing queue entry's topic or type. The entry owner
    // can edit their own entry; chairs can edit any entry.
    socket.on('queue:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(QueueEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      // Check permissions: owner can edit their own, chairs can edit any
      const entry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      if (!entry) {
        refuse('Queue entry not found');
        return;
      }

      const isOwner = entry.userId === userKey(user);
      const isChairUser = meetingManager.isChair(joinedMeetingId, user);
      if (!isOwner && !isChairUser) {
        refuse('You can only edit your own queue entries');
        return;
      }

      const updates: { topic?: string; type?: import('@tcq/shared').QueueEntryType } = {};
      if (parsed.topic !== undefined) updates.topic = parsed.topic;
      if (parsed.type !== undefined) {
        if (!isChairUser) {
          refuse('Only chairs can change entry types');
          return;
        }
        // Retyping is the back door around the queue:add gate — a Point of
        // Order is the only entry that can exist while no agenda item is
        // current, so it must not be convertible into a discussion entry there.
        const editMeeting = meetingManager.get(joinedMeetingId);
        const notRunning = editMeeting && meetingNotRunningReason(editMeeting.current);
        if (notRunning && parsed.type !== 'point-of-order') {
          refuse(notRunning);
          return;
        }
        updates.type = parsed.type;
      }

      const indexBefore = meetingManager.get(joinedMeetingId)?.queue.orderedIds.indexOf(parsed.id);
      const edited = meetingManager.editQueueEntry(joinedMeetingId, parsed.id, updates);
      if (!edited) {
        refuse('Queue entry not found');
        return;
      }

      // `editQueueEntry` clears the `pending` flag for us when the entry
      // was in the initial-edit state — editing the topic constitutes
      // finalising the composition. We still need to drop the id from the
      // per-socket disconnect-cleanup set so the eventual disconnect
      // doesn't try to delete the now-finalised entry.
      if (entry.pending) pendingEntryIds.delete(parsed.id);

      const updatedEntry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      const queueAfter = meetingManager.get(joinedMeetingId)?.queue;
      if (!updatedEntry || !queueAfter) return;
      accept();
      // A new type that doesn't fit where the entry was moves it. Then one
      // delta carries both the new order and the retyped entry, so no client
      // ever draws the entry under its new type in its old place.
      if (queueAfter.orderedIds.indexOf(parsed.id) !== indexBefore) {
        emitDelta(io, meetingManager, joinedMeetingId, 'queue:reordered', {
          orderedIds: [...queueAfter.orderedIds],
          updatedEntries: { [parsed.id]: updatedEntry },
        });
        return;
      }
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:edited', {
        id: parsed.id,
        entry: updatedEntry,
      });
    });

    // --- queue:support ---
    // Anyone but its author gives or withdraws a +1 on an EOM entry.

    socket.on('queue:support', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(QueueSupportPayloadSchema, payload, sendError);
      if (!parsed) return;

      const entry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      if (!entry) {
        socket.emit('error', 'Queue entry not found');
        return;
      }
      if (!entry.eom) {
        socket.emit('error', "Only EOM entries can be +1'd");
        return;
      }
      if (entry.userId === userKey(user)) {
        socket.emit('error', "You can't +1 your own queue entry");
        return;
      }
      if (parsed.supported) {
        const capacity = meetingManager.capacityError(joinedMeetingId, { supporters: 1 });
        if (capacity) {
          socket.emit('error', capacity);
          return;
        }
      }

      // Null means the +1 was already as asked, so there's nothing to send.
      const supporters = meetingManager.setQueueEntrySupport(joinedMeetingId, parsed.id, user, parsed.supported);
      if (!supporters) return;
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:supported', {
        id: parsed.id,
        supporters,
        // A new supporter may be someone other clients have no record of.
        ...(parsed.supported ? { users: usersRecordFor([user], appSettings) } : {}),
      });
    });

    // --- queue:remove ---
    // A user can remove their own queue entry; a chair can remove any entry.
    socket.on('queue:remove', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(QueueRemovePayloadSchema, payload, sendError);
      if (!parsed) return;

      // Check permissions: user can remove their own entry, chairs can remove any
      const entry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      if (!entry) {
        socket.emit('error', 'Queue entry not found');
        return;
      }

      const isOwner = entry.userId === userKey(user);
      const isChairUser = meetingManager.isChair(joinedMeetingId, user);
      if (!isOwner && !isChairUser) {
        socket.emit('error', 'You can only remove your own queue entries');
        return;
      }

      meetingManager.removeQueueEntry(joinedMeetingId, parsed.id);
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:removed', { id: parsed.id });
    });

    // --- queue:reorder ---
    // Move a queue entry, as the type it was dropped as. Chairs can move any
    // entry anywhere it fits; participants can defer their own entries, and
    // move them up only across their own (see `queueMoveError`).
    socket.on('queue:reorder', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(QueueReorderPayloadSchema, payload, refuseMove);
      if (!parsed) return;

      const meeting = meetingManager.get(joinedMeetingId);
      const entry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      if (!meeting || !entry) {
        refuseMove(QUEUE_CHANGED_REASON);
        return;
      }

      // Where the entry lands, counted once it has moved, as
      // `reorderQueueEntry` places it: taken out, then put back just after
      // `afterId`, or at the top when that is null.
      const { orderedIds, entries } = meeting.queue;
      const others = orderedIds.filter((id) => id !== parsed.id);
      const afterIndex = parsed.afterId === null ? -1 : others.indexOf(parsed.afterId);
      if (parsed.afterId !== null && afterIndex === -1) {
        refuseMove(QUEUE_CHANGED_REASON);
        return;
      }
      const moveError = queueMoveError(
        { types: orderedIds.map((id) => entries[id].type), owners: orderedIds.map((id) => entries[id].userId) },
        orderedIds.indexOf(parsed.id),
        afterIndex + 1,
        parsed.type,
        { isChair: meetingManager.isChair(joinedMeetingId, user), key: userKey(user) },
      );
      if (moveError) {
        refuseMove(moveError);
        return;
      }
      // Like retyping through queue:edit, a move mustn't turn the only entry
      // that can exist while no agenda item is current, a Point of Order,
      // into a discussion entry.
      const notRunning = meetingNotRunningReason(meeting.current);
      if (notRunning && parsed.type !== entry.type && parsed.type !== 'point-of-order') {
        refuseMove(notRunning);
        return;
      }

      const typeBefore = entry.type;
      const reordered = meetingManager.reorderQueueEntry(joinedMeetingId, parsed.id, parsed.afterId, parsed.type);
      if (!reordered) {
        refuseMove(QUEUE_CHANGED_REASON);
        return;
      }

      // Only include `updatedEntries` if the entry's type changed — clients
      // can otherwise infer the new shape from existing local state plus the
      // new ordering.
      const movedAfter = meeting.queue.entries[parsed.id];
      const updatedEntries = movedAfter && movedAfter.type !== typeBefore ? { [parsed.id]: movedAfter } : undefined;
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:reordered', {
        orderedIds: [...meeting.queue.orderedIds],
        updatedEntries,
      });
    });

    // --- queue:setClosed ---
    // Chair opens or closes the queue to new entries from non-chair users.
    socket.on('queue:setClosed', (payload) => {
      if (!joinedMeetingId) return;
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        socket.emit('error', 'Only chairs can open or close the queue');
        return;
      }
      const parsed = parsePayload(QueueSetClosedPayloadSchema, payload, sendError);
      if (!parsed) return;
      meetingManager.setQueueClosed(joinedMeetingId, parsed.closed);
      emitDelta(io, meetingManager, joinedMeetingId, 'queue:closedChanged', {
        closed: parsed.closed,
      });
    });

    // --- queue:next ---
    // Advances to the next speaker (chair-only). Uses a precondition check on
    // the current speaker entry ID to prevent double-advancement. Uses an ack
    // callback so the client can detect conflicts.
    socket.on('queue:next', (payload, ack?) => {
      // ack is optional — clients may emit without a callback
      const respond = typeof ack === 'function' ? ack : () => {};

      if (!joinedMeetingId) return;
      const meetingId = joinedMeetingId;
      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;

      const parsed = parsePayload(NextSpeakerPayloadSchema, payload, sendError);
      if (!parsed) {
        respond({ ok: false, error: 'Invalid payload' });
        return;
      }

      const actorId = userKey(user);
      if (!meetingManager.isChair(meetingId, user)) {
        respond({ ok: false, error: 'Only chairs can advance the speaker' });
        return;
      }

      // Precondition check: reject if someone already advanced the speaker.
      // The client sends the CurrentSpeaker id it saw; if it doesn't match
      // the server's current speaker, the view is stale.
      if (parsed.currentSpeakerEntryId !== (meeting.current.speaker?.id ?? null)) {
        // Client's view is stale — send current state so it can update
        socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
        respond({ ok: false, error: 'Speaker already advanced' });
        return;
      }

      const now = new Date().toISOString();
      ensureUser(meeting, user);

      // Copy the floor before anything below changes it, so that this advance
      // can be undone. The one before can't be from here on.
      meetingManager.forgetSpeakerAdvance(meetingId);
      const { speaker, topic, topicSpeakers } = meeting.current;
      const before = structuredClone({ speaker, topic, topicSpeakers });

      // Peek at the next speaker before advancing (to decide on topic grouping)
      const nextEntryId = meeting.queue.orderedIds[0];
      const nextEntry = nextEntryId ? meeting.queue.entries[nextEntryId] : undefined;

      // Finalise the previous speaker's duration
      finaliseLastSpeakerDuration(meeting, now);

      // If the next speaker starts a new topic, finalise the current topic group
      let topicLogId: string | null = null;
      if (nextEntry && nextEntry.type === 'topic') {
        const topicEntry = finaliseTopicGroup(meetingManager, meeting, actorId, now);
        if (topicEntry) topicLogId = topicEntry.id;
      }

      const newSpeaker = meetingManager.nextSpeaker(meetingId);

      // Add the new speaker to the current topic group (skip point-of-order)
      if (newSpeaker && newSpeaker.type !== 'point-of-order') {
        meeting.current.topicSpeakers.push({
          userId: newSpeaker.userId,
          type: newSpeaker.type,
          topic: newSpeaker.topic,
          ...(newSpeaker.eom ? { eom: true } : {}),
          ...(newSpeaker.supporters ? { supporters: [...newSpeaker.supporters] } : {}),
          startTime: now,
        });
        meetingManager.markDirty(meetingId);
      }

      // With nobody speaking and nobody queued, nothing changed to undo.
      const undoable = before.speaker !== undefined || newSpeaker !== null;
      if (undoable) {
        meetingManager.recordSpeakerAdvance(meetingId, { before, entry: nextEntry, logEntryId: topicLogId });
      }

      emitSpeakerChange(io, meetingManager, meeting, actorId, 'speaker_advanced');
      emitLogDirty(io, meetingId, topicLogId);
      respond({ ok: true, ...(undoable ? { turnId: newSpeaker?.id ?? null } : {}) });
    });

    // --- queue:undoNext ---
    // Undoes the last queue:next (chair-only), with the same precondition and
    // ack as queue:next, so that a chair whose view is out of date can't undo
    // an advance they haven't seen.
    socket.on('queue:undoNext', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meeting = joinedMeetingId ? meetingManager.get(joinedMeetingId) : undefined;
      if (!meeting) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(NextSpeakerPayloadSchema, payload, refuse);
      if (!parsed) return;

      if (!meetingManager.isChair(meeting.id, user)) {
        refuse('Only chairs can undo Next Speaker');
        return;
      }

      const result = meetingManager.undoNextSpeaker(meeting.id, parsed.currentSpeakerEntryId);
      if (!result.ok) {
        refuse(result.error);
        return;
      }

      emitSpeakerChange(io, meetingManager, meeting, ensureUser(meeting, user), 'speaker_advance_undone');
      if (result.logEntryId !== null) {
        meetingManager.removeLogEntry(meeting.id, result.logEntryId);
        io.to(meeting.id).emit('log:reset');
      }
      accept();
    });

    // --- poll:start ---
    // Chair starts a poll with custom options.
    // Minimum 2 options required; each must have emoji and label.
    socket.on('poll:start', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can start a poll');
        return;
      }

      const parsed = parsePayload(PollStartPayloadSchema, payload, refuse);
      if (!parsed) return;

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      if (meeting.poll) {
        refuse('A poll is already running — stop it before starting another');
        return;
      }

      meetingManager.startPoll(
        joinedMeetingId,
        parsed.options,
        ensureUser(meeting, user),
        parsed.topic || undefined,
        parsed.multiSelect !== false,
      );

      const updated = meetingManager.get(joinedMeetingId);
      if (!updated?.poll) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'poll:started', { poll: updated.poll });
    });

    // --- poll:stop ---
    // Chair stops the poll. Clears all reactions and appends a poll-ran log entry.
    socket.on('poll:stop', () => {
      if (!joinedMeetingId) return;
      const meetingId = joinedMeetingId;
      if (!meetingManager.isChair(meetingId, user)) {
        socket.emit('error', 'Only chairs can stop a poll');
        return;
      }

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;

      const now = new Date().toISOString();
      const chairId = ensureUser(meeting, user);

      // Build the log entry before stopPoll clears the active poll
      const poll = meeting.poll;
      let pollLog: LogEntry | null = null;
      if (poll) {
        // Single pass over reactions: tally distinct voters and per-option
        // counts together. The previous form filtered reactions once per
        // option, which is O(reactions × options) — a one-pass aggregation
        // is O(reactions + options) and behaves better as polls scale.
        const voterSet = new Set<string>();
        const counts = new Map<string, number>();
        for (const r of poll.reactions) {
          voterSet.add(r.userId);
          counts.set(r.optionId, (counts.get(r.optionId) ?? 0) + 1);
        }

        // Build results sorted by count descending
        const results = poll.options
          .map((opt) => ({
            emoji: opt.emoji,
            label: opt.label,
            count: counts.get(opt.id) ?? 0,
          }))
          .sort((a, b) => b.count - a.count);

        pollLog = meetingManager.appendLog(meetingId, {
          type: 'poll-ran',
          timestamp: poll.startTime,
          startChairId: poll.startChairId,
          endChairId: chairId,
          ...(poll.requesterId ? { requesterId: poll.requesterId } : {}),
          topic: poll.topic,

          duration: new Date(now).getTime() - new Date(poll.startTime).getTime(),
          totalVoters: voterSet.size,
          results,
        });
      }

      meetingManager.stopPoll(meetingId);

      emitDelta(io, meetingManager, meetingId, 'poll:stopped', {});
      emitLogDirty(io, meetingId, pollLog?.id ?? null);
    });

    // --- poll:react ---
    // Any authenticated user can toggle a reaction on a poll
    // check option. Sending the same option ID again removes it.
    socket.on('poll:react', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PollReactPayloadSchema, payload, sendError);
      if (!parsed) return;

      const toggled = meetingManager.toggleReaction(joinedMeetingId, parsed.optionId, user);
      if (!toggled) {
        socket.emit('error', 'Poll is not active or option is invalid');
        return;
      }

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting?.poll) return;
      emitDelta(io, meetingManager, joinedMeetingId, 'poll:reacted', {
        reactions: [...meeting.poll.reactions],
      });
    });

    // --- poll:request ---
    // Any participant proposes a fully-configured poll for a chair to
    // approve, while the queue is open to them. Same validation as
    // poll:start. One pending request per user — a new one replaces the
    // requester's earlier request.
    socket.on('poll:request', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(PollRequestPayloadSchema, payload, refuse);
      if (!parsed) return;

      // A new request is refused whenever the queue takes only Points of
      // Order. A revision, which replaces the requester's own pending request,
      // isn't: closing the queue leaves pending requests for the chairs to
      // consider, so their authors may still correct them.
      const requestMeeting = meetingManager.get(joinedMeetingId);
      const blocked = requestMeeting && queueBlockReason(requestMeeting, meetingManager.isChair(joinedMeetingId, user));
      if (blocked && !requestMeeting.pollRequests?.some((r) => r.requesterId === userKey(user))) {
        refuse(blocked);
        return;
      }

      const request = meetingManager.requestPoll(
        joinedMeetingId,
        parsed.options,
        user,
        parsed.topic || undefined,
        parsed.multiSelect !== false,
      );
      if (!request) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      // Poll-request events are unversioned, so they bypass `emitDelta`
      // and record their activity directly.
      meetingManager.recordActivity(joinedMeetingId);
      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      accept();
      // Chairs and the requester only. Carry the requester's User record so
      // chairs can render their badge on the request row immediately.
      emitToPollRequestAudience(io, meeting, request, 'poll:requested', {
        request,
        users: usersRecordFor([meeting.users[request.requesterId]], appSettings),
      });
    });

    // --- poll:approveRequest ---
    // Chair starts a poll from a pending request, optionally with edits
    // (any PollStartPayload field overrides the requester's proposal).
    // The request is consumed in the same delta (`requestId` on
    // poll:started) so clients never see the poll running with its
    // request still listed.
    socket.on('poll:approveRequest', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      if (!meetingManager.isChair(joinedMeetingId, user)) {
        refuse('Only chairs can approve a poll request');
        return;
      }

      const parsed = parsePayload(PollApproveRequestPayloadSchema, payload, refuse);
      if (!parsed) return;

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;

      const request = meetingManager.getPollRequest(joinedMeetingId, parsed.id);
      if (!request) {
        refuse('That poll request is no longer pending');
        return;
      }
      if (meeting.poll) {
        refuse('A poll is already running — stop it before approving another');
        return;
      }

      const chairId = ensureUser(meeting, user);
      // Chair edits win over the proposal field-by-field. An explicitly
      // empty topic override clears it (same convention as poll:start).
      const options = parsed.options ?? request.options.map((o) => ({ emoji: o.emoji, label: o.label }));
      const topic = parsed.topic !== undefined ? parsed.topic || undefined : request.topic;
      const multiSelect = parsed.multiSelect ?? request.multiSelect;
      meetingManager.startPoll(joinedMeetingId, options, chairId, topic, multiSelect, request.requesterId);

      meetingManager.removePollRequest(joinedMeetingId, request.id);

      const updated = meetingManager.get(joinedMeetingId);
      if (!updated?.poll) return;
      accept();
      emitDelta(io, meetingManager, joinedMeetingId, 'poll:started', {
        poll: updated.poll,
        requestId: request.id,
      });
    });

    // --- poll:dismissRequest ---
    // Drop a pending request without starting it. Chairs can dismiss any
    // request; a participant can withdraw their own.
    socket.on('poll:dismissRequest', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PollRequestIdPayloadSchema, payload, sendError);
      if (!parsed) return;

      const request = meetingManager.getPollRequest(joinedMeetingId, parsed.id);
      if (!request) {
        socket.emit('error', 'That poll request is no longer pending');
        return;
      }

      const isOwn = request.requesterId === userKey(user);
      if (!isOwn && !meetingManager.isChair(joinedMeetingId, user)) {
        socket.emit('error', 'Only chairs can dismiss a poll request');
        return;
      }

      if (!meetingManager.removePollRequest(joinedMeetingId, request.id)) return;
      meetingManager.recordActivity(joinedMeetingId);
      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      emitToPollRequestAudience(io, meeting, request, 'poll:requestRemoved', { id: request.id });
    });

    // --- meeting:nextAgendaItem ---
    // Chair starts the meeting (first agenda item) or advances to the next one.
    // Uses a precondition check on the current agenda item ID to prevent
    // double-advancement, and persists immediately as a high-value mutation.
    // Uses an ack callback so the client can detect conflicts.
    socket.on('meeting:nextAgendaItem', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      const meetingId = joinedMeetingId;
      if (!meetingManager.isChair(meetingId, user)) {
        refuse('Only chairs can advance the agenda');
        return;
      }

      const parsed = parsePayload(NextAgendaItemPayloadSchema, payload, refuse);
      if (!parsed) return;

      // Precondition check: reject if another chair already advanced the agenda.
      // The client sends the currentAgendaItemId it sees; if it doesn't match
      // the server's current agenda item, another chair has already acted.
      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      if (parsed.currentAgendaItemId !== (meeting.current.agendaItemId ?? null)) {
        socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
        refuse('Another chair already advanced the agenda');
        return;
      }
      // A concluded meeting has no current item, just as one yet to start, so
      // the precondition can't tell a chair who still sees the latter.
      if (meetingConcluded(meeting.current)) {
        socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
        refuse('This meeting has concluded');
        return;
      }

      const now = new Date().toISOString();
      const chairId = ensureUser(meeting, user);
      const isFirstItem = !meeting.current.agendaItemId;
      const outgoingItem = meetingManager.getCurrentAgendaItem(meetingId);
      const outgoingStartTime = meeting.current.agendaItemStartTime;

      // Track the most recently appended log entry id so we can emit a
      // single log:dirty at the end with the final cursor — clients
      // catch up on every prior append in one fetch.
      let latestLogId: string | null = null;
      // Collect any agenda items the handler mutates so we can carry
      // them in the `agenda:advanced` delta's `agendaUpdates` map.
      const agendaUpdates: Record<string, Partial<AgendaItem>> = {};

      // Finalise log entries for the outgoing agenda item
      if (outgoingItem && outgoingStartTime) {
        // Finalise the current topic group
        const topicEntry = finaliseTopicGroup(meetingManager, meeting, chairId, now);
        if (topicEntry) latestLogId = topicEntry.id;

        // Collect participants from all topic groups during this item
        const participantIds = collectParticipantIds(meetingManager, meeting, outgoingStartTime);

        const remainingQueue = remainingQueueText(meeting);

        const durationMs = new Date(now).getTime() - new Date(outgoingStartTime).getTime();

        // Replace the outgoing item's estimate with the exact elapsed time.
        // It is deliberately left unrounded: clients sum completed items'
        // durations into session totals, and rounding each one would
        // accumulate into a phantom overflow. Rounding happens only for
        // display.
        outgoingItem.durationMs = durationMs;

        // Persist the chair's conclusion onto the outgoing item, if provided.
        // Trim and treat empty as "no conclusion" so revisits start from a
        // clean slate when cleared. `undefined` (field omitted) leaves any
        // existing conclusion untouched — but in the dialog flow the client
        // always sends the field, so this branch only matters for callers
        // that emit without a conclusion (e.g. tests).
        let conclusionForLog: string | undefined;
        if (parsed.conclusion !== undefined) {
          const trimmed = parsed.conclusion.trim();
          outgoingItem.conclusion = trimmed.length > 0 ? trimmed : undefined;
          conclusionForLog = outgoingItem.conclusion;
        } else {
          conclusionForLog = outgoingItem.conclusion;
        }

        // Capture the outgoing item's mutated fields for the delta.
        agendaUpdates[outgoingItem.id] = {
          durationMs: outgoingItem.durationMs,
          conclusion: outgoingItem.conclusion,
        };

        // Append agenda-item-finished
        const finishedEntry = meetingManager.appendLog(meetingId, {
          type: 'agenda-item-finished',
          timestamp: now,
          chairId,
          itemName: outgoingItem.name,
          duration: durationMs,
          participantIds,
          remainingQueue,
          conclusion: conclusionForLog,
        });
        if (finishedEntry) latestLogId = finishedEntry.id;
      }

      // nextAgendaItem seeds current.speaker, current.topicSpeakers (with the
      // first presenter introducing), and resets the queue. Its internal
      // timestamp may be a few ms off from `now` captured above — acceptable
      // for display / duration purposes.
      const advanceResult = meetingManager.nextAgendaItem(meetingId);
      if (advanceResult.kind === 'none') {
        refuse('No more agenda items');
        // Even if we can't advance, prior appendLog calls (topic group
        // finalisation, agenda-item-finished) may have produced log
        // entries that connected clients should learn about.
        emitLogDirty(io, meetingId, latestLogId);
        return;
      }

      // Past-final transition: the chair advanced past the last item to
      // record its conclusion. No new agenda-item-started log (no item
      // to introduce) — the outgoing item's conclusion is the only
      // signal. The cleared `current` rides on the same delta as the
      // outgoing item's agendaUpdates.
      if (advanceResult.kind === 'advanced') {
        // Append meeting-started or agenda-item-started
        if (isFirstItem) {
          const startedEntry = meetingManager.appendLog(meetingId, {
            type: 'meeting-started',
            timestamp: now,
            chairId,
          });
          if (startedEntry) latestLogId = startedEntry.id;
        }

        const itemStartedEntry = meetingManager.appendLog(meetingId, {
          type: 'agenda-item-started',
          timestamp: now,
          chairId,
          itemId: advanceResult.item.id,
          itemName: advanceResult.item.name,
          itemPresenterIds: advanceResult.item.presenterIds,
        });
        if (itemStartedEntry) latestLogId = itemStartedEntry.id;
      }

      meeting.operational.lastAdvancementBy = chairId;
      meetingManager.markDirty(meetingId);
      accept();
      emitDelta(io, meetingManager, meetingId, 'agenda:advanced', {
        current: meeting.current,
        queue: meeting.queue,
        agendaUpdates: Object.keys(agendaUpdates).length > 0 ? agendaUpdates : undefined,
        lastAdvancementBy: chairId,
        // Carry the chair's current User record, which `ensureUser` may
        // have just refreshed, so that client caches pick it up.
        users: { [chairId]: meeting.users[chairId] },
      });
      delete meeting.operational.lastAdvancementBy;
      emitLogDirty(io, meetingId, latestLogId);

      // Persist immediately — agenda advancement is a high-value event
      meetingManager.syncOne(meetingId).catch((err) => {
        logError('meeting_sync_failed', {
          meetingId: meetingId,
          trigger: 'agenda_advanced',
          error: serialiseError(err),
        });
      });
    });

    // --- disconnect ---
    socket.on('disconnect', (reason) => {
      info('socket_disconnected', {
        socketId: socket.id,
        ...attributionFields(user),
        reason,
        ...(joinedMeetingId ? { meetingId: joinedMeetingId } : {}),
      });

      // Remove any queue entries this socket left in the initial-editing
      // state. Without this, an author who closes their tab mid-compose
      // would strand a typing-indicator on every participant's screen
      // forever. This mirrors the Escape/Cancel path (delete the entry).
      // Race guards: skip ids whose entry is already gone or no longer
      // pending (e.g. the author finalised via a queue:edit from this or
      // another tab before the disconnect was processed).
      if (joinedMeetingId && pendingEntryIds.size > 0) {
        for (const entryId of pendingEntryIds) {
          const current = meetingManager.getQueueEntry(joinedMeetingId, entryId);
          if (!current || !current.pending) continue;
          if (meetingManager.removeQueueEntry(joinedMeetingId, entryId)) {
            emitDelta(io, meetingManager, joinedMeetingId, 'queue:removed', {
              id: entryId,
            });
          }
        }
        pendingEntryIds.clear();
      }

      if (joinedMeetingId) {
        decrementClientCount(io, joinedMeetingId, meetingManager);
      }

      if (connectionKey !== null) {
        const remaining = (connectionsPerUser.get(connectionKey) ?? 1) - 1;
        if (remaining > 0) connectionsPerUser.set(connectionKey, remaining);
        else connectionsPerUser.delete(connectionKey);
      }
    });

    // Join the meeting named in the handshake before returning. Socket.IO has
    // already told the client it is connected, so the client may be sending
    // events, including any it buffered while connecting. They are handled
    // once this function returns, and the handlers above drop events from a
    // socket that is in no meeting.
    if (handshakeMeetingId !== undefined) joinMeeting(handshakeMeetingId);
  });
}

/**
 * Extract the authenticated user from a socket's handshake session.
 * Returns undefined if no user is set (unauthenticated connection).
 */
function getSocketUser(socket: TypedSocket): SessionUser | undefined {
  // The session is attached to the handshake by the shared session middleware.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const session = (socket.request as any).session;
  return session?.user;
}

/** Increment the count of connected clients for a meeting and record the connection time. */
function incrementClientCount(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingId: string,
  meetingManager: MeetingManager,
): void {
  const current = meetingClientCounts.get(meetingId) ?? 0;
  const next = current + 1;
  meetingClientCounts.set(meetingId, next);
  meetingManager.holdLog(meetingId);

  // Update the persisted last-connection timestamp shown on the admin
  // dashboard (connections don't count as activity for retention), and
  // bump the persisted max-concurrent high-water mark if this connection
  // sets a new record.
  // maxConcurrent isn't currently surfaced in the UI but continues to
  // accumulate so it's available if we decide to expose it again later.
  const meeting = meetingManager.get(meetingId);
  if (meeting) {
    meeting.operational.lastConnectionTime = new Date().toISOString();
    if (meeting.operational.maxConcurrent < next) {
      meeting.operational.maxConcurrent = next;
    }
    meetingManager.markDirty(meetingId);
  }

  broadcastActiveConnections(io, meetingId);
}

/** Decrement the count of connected clients for a meeting. */
function decrementClientCount(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingId: string,
  meetingManager: MeetingManager,
): void {
  const current = meetingClientCounts.get(meetingId) ?? 0;
  const next = Math.max(0, current - 1);
  meetingManager.releaseLog(meetingId);

  if (next === 0) {
    meetingClientCounts.delete(meetingId);
    // The room is now empty — stamp the last-connection timestamp so the
    // admin dashboard can display when the last client left.
    const meeting = meetingManager.get(meetingId);
    if (meeting) {
      meeting.operational.lastConnectionTime = new Date().toISOString();
      meetingManager.markDirty(meetingId);
    }
  } else {
    meetingClientCounts.set(meetingId, next);
  }

  broadcastActiveConnections(io, meetingId);
}

/**
 * Emit the current active-connection count to all sockets in a meeting's room.
 * Called after every increment/decrement so the count each client shows
 * beside its connection status stays up to date.
 * Safe to call after the room has been emptied — socket.io silently
 * no-ops when the room has no members.
 */
function broadcastActiveConnections(io: Server<ClientToServerEvents, ServerToClientEvents>, meetingId: string): void {
  const count = meetingClientCounts.get(meetingId) ?? 0;
  io.to(meetingId).emit('activeConnections', count);
}
