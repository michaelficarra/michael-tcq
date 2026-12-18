import type { Server, Socket } from 'socket.io';
import type { ZodType } from 'zod';
import type {
  Ack,
  AdvanceResponse,
  ClientToServerEvents,
  DeltaEventName,
  ForViewer,
  LogEntry,
  MeetingDeltas,
  PointOfOrder,
  PollRequest,
  PollRequestedEvent,
  PollRequestRemovedEvent,
  QueueRestorePayload,
  ServerToClientEvents,
  User,
  UserKey,
  MeetingState,
  VisiblePointsOfOrderDelta,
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
  AgendaSetSavedQueuePayloadSchema,
  SessionAddPayloadSchema,
  SessionDeletePayloadSchema,
  SessionEditPayloadSchema,
  ChairAddPayloadSchema,
  ChairRemovePayloadSchema,
  MeetingSetTitlePayloadSchema,
  NextAgendaItemPayloadSchema,
  ConclusionEditPayloadSchema,
  NextSpeakerPayloadSchema,
  PollApproveRequestPayloadSchema,
  PollReactPayloadSchema,
  PollRequestIdPayloadSchema,
  PollRequestPayloadSchema,
  PollStartPayloadSchema,
  QueueAddPayloadSchema,
  QueueRestorePayloadSchema,
  QueueEditPayloadSchema,
  QueueAbandonPayloadSchema,
  QueueRemovePayloadSchema,
  QueueSupportPayloadSchema,
  QueueReorderPayloadSchema,
  QueueSetClosedPayloadSchema,
  PointOfOrderRaisePayloadSchema,
  PointOfOrderEditPayloadSchema,
  PointOfOrderSupportPayloadSchema,
  PointOfOrderRemovePayloadSchema,
  PointOfOrderAbandonPayloadSchema,
  QUEUE_ENTRY_DEFAULT_TOPICS,
  canonicalMeetingId,
  eventCost,
  meetingConcluded,
  meetingNotRunningReason,
  queueBlockReason,
  queueMoveError,
  QUEUE_CHANGED_REASON,
} from '@tcq/shared';
import type { MeetingLookup, MeetingLookups } from './meetingLookups.js';
import type { MeetingManager } from './meetings.js';
import { ensureUser, findCalledEntry, hasUnsentUsers, MEETING_FULL_MESSAGE, takeUnsentUsers } from './meetings.js';
import { resolveOneSelection, resolveSelections, resolveUserRef } from './resolveUser.js';
import type { AppSettingsManager } from './appSettingsManager.js';
import { info, warning, error as logError, serialiseError, formatLatency } from './logger.js';
import { attributionFields, denormalisePayload, handleEvent, logRefusal, truncateForLog } from './socketLogger.js';
import { recordStateResync } from './socketCounters.js';
import { RateLimiter, RATE_LIMITS, formatRetryAfter, type RateLimitResult } from './rateLimit.js';
import { NOT_UNDERSTOOD_MESSAGE } from './refusals.js';

/**
 * The most Socket.IO connections one user may hold open at once, across all
 * their tabs, windows, and devices. Admins are exempt.
 */
export const MAX_SOCKETS_PER_USER = 20;

/** The ID of the meeting that a client asks to join, or undefined if what it sent isn't an ID. */
function requestedMeetingId(sent: unknown): string | undefined {
  return typeof sent === 'string' ? canonicalMeetingId(sent) : undefined;
}

/** Why an agenda item or session wasn't added: another chair deleted the entry it was to follow. */
const ADDED_AFTER_MISSING_MESSAGE = 'Couldn’t add this, as another chair just deleted the entry above it. Try again.';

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
  'pointOfOrder:raise',
  'pointOfOrder:edit',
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
const NOT_IN_MEETING_MESSAGE = 'Couldn’t do that, as you’re not in the meeting. Reload the page, and try again.';

/** The answer to a message about a point of order that a chair has dealt with, or its raiser has withdrawn. */
const POINT_OF_ORDER_GONE_MESSAGE = 'Couldn’t do that, as the Point of Order is no longer up.';

/**
 * Whether an inbound event adds content to the meeting. Advancing the agenda
 * only does when it records a conclusion or adds a continuation, editing a
 * conclusion only when it isn't being removed, saving a queue with an agenda
 * item only when it isn't being emptied, and a message about a +1 only when it
 * gives one rather than withdrawing it.
 */
function addsContent(event: string, payload: unknown): boolean {
  if (event === 'meeting:nextAgendaItem' || event === 'conclusion:edit') {
    const { conclusion, continuation } = (payload ?? {}) as { conclusion?: unknown; continuation?: unknown };
    return (typeof conclusion === 'string' && conclusion.trim().length > 0) || continuation !== undefined;
  }
  if (event === 'agenda:setSavedQueue') {
    const entries = (payload as { entries?: unknown } | null | undefined)?.entries;
    return Array.isArray(entries) && entries.length > 0;
  }
  if (event === 'queue:support' || event === 'pointOfOrder:support') {
    return (payload as { supported?: unknown } | null | undefined)?.supported === true;
  }
  return CONTENT_ADDING_EVENTS.has(event);
}

/**
 * The ways a handler answers a message: `accept` once its change is made,
 * `refuse` with a user-facing reason, or `decline` without one, when the
 * sender is sent the meeting instead, which shows them why. Each answers
 * through the message's ack and nothing else, and the client shows a refusal
 * there itself. Without an ack, a refusal is an `error` event instead, which
 * the client shows as a toast, and a message declined goes unanswered. Both
 * are logged.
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
    accept: (details: Omit<AdvanceResponse, 'ok' | 'error'> = {}) => answer?.({ ok: true, ...details }),
    refuse: (message: string) => {
      logRefusal(message);
      if (answer) answer({ ok: false, error: message });
      else socket.emit('error', message);
    },
    decline: () => {
      logRefusal('The sender’s copy of the meeting was out of date.');
      answer?.({ ok: false });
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
    refuse(result.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE);
    return null;
  }
  return result.data;
}

// Presenter/chair selection resolution lives in `resolveUser.ts`
// (`resolveSelections`), provider-neutrally. The handlers below feed it the
// `UserSelection[]` from the wire.

/**
 * Send everyone in a meeting the entries just added to the end of its log.
 * Nothing is sent if there are none, as when the log is full.
 *
 * Call this before broadcasting the change that they record. The Log tab shows
 * the topic being discussed from the meeting's state, and one that has ended
 * from the log, so the other way round it would briefly show neither.
 */
function emitLogAppended(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  meetingId: string,
  entries: LogEntry[],
): void {
  if (entries.length === 0) return;
  const afterId = meetingManager.getLog(meetingId).at(-entries.length - 1)?.id ?? null;
  io.to(meetingId).emit('log:appended', { afterId, entries });
}

/**
 * Broadcast a change of speaker that `actorId` made, whether by calling the
 * next speaker or by undoing that, and persist it straight away, since
 * speaker changes are high-value events.
 */
function emitSpeakerChange(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meeting: MeetingState,
  actorId: UserKey,
  trigger: 'speaker_advanced' | 'speaker_advance_undone',
): void {
  emitDelta(io, meetingManager, appSettings, meeting.id, 'speaker:advanced', {
    current: meeting.current,
    queue: meeting.queue,
    lastAdvancementBy: actorId,
  });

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
    const { pollRequests = [], pointsOfOrder = [], current } = meeting;
    if (pollRequests.length > 0 || (pointsOfOrder.length > 0 && meetingConcluded(current))) {
      // Pending poll requests make the snapshot viewer-specific (only
      // chairs and each requester see them), as do points of order once the
      // meeting has concluded, so emit per socket.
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
    // That was everyone's record, so the next delta needn't carry any of them.
    takeUnsentUsers(meeting);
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

/** The changes to a single point of order, which not everyone may be able to see. */
type PointOfOrderEventName = Extract<DeltaEventName, `pointOfOrder:${string}`>;

/** What every delta carries, whatever the change. */
type Envelope = Pick<MeetingDeltas[DeltaEventName], 'version' | 'lastActivityTime' | 'users'>;

/** What the sender of a delta gives: all but what every delta carries. */
type DeltaPayload<E extends DeltaEventName> = Omit<MeetingDeltas[E], keyof Envelope>;

interface DeltaOptions {
  /**
   * Whether the change counts as activity in the meeting, for the retention
   * sweep. It does unless somebody has only come or gone.
   */
  isActivity?: boolean;
}

/**
 * Number the next change to a meeting, and make what its delta carries besides
 * the change itself. Every client must then be sent a delta with that version,
 * or it will ask for the whole meeting again. Returns null if the meeting has
 * been removed in the time between the handler starting and reaching the emit.
 *
 * Every delta reports a change someone made to the meeting, so this is
 * also where those changes are recorded as activity for the retention
 * sweep (`MeetingManager.recordActivity`), and clients are told when that
 * was, unless `isActivity` says that this one isn't.
 */
function nextEnvelope(
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meetingId: string,
  { isActivity = true }: DeltaOptions,
): Envelope | null {
  const meeting = meetingManager.get(meetingId);
  const version = meetingManager.bumpVersion(meetingId);
  if (!meeting || version === null) return null;
  if (isActivity) meetingManager.recordActivity(meetingId);
  const activity = isActivity ? { lastActivityTime: meeting.operational.lastActivityTime } : {};
  const unsent = takeUnsentUsers(meeting);
  const users = unsent.length > 0 ? { users: usersRecordFor(unsent, appSettings) } : {};
  return { ...users, ...activity, version };
}

/**
 * Emit a versioned state-mutation delta to every socket in a meeting's
 * room. A change to a point of order goes through `emitPointOfOrderDelta`
 * instead.
 */
function emitDelta<E extends Exclude<DeltaEventName, PointOfOrderEventName>>(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meetingId: string,
  event: E,
  payload: DeltaPayload<E>,
  options: DeltaOptions = {},
): void {
  const envelope = nextEnvelope(meetingManager, appSettings, meetingId, options);
  if (!envelope) return;
  // Socket.IO's typed `emit` resolves to a per-event signature derived
  // from `ServerToClientEvents[E]`, and TypeScript can't reconcile that
  // with a generic `E`. The public `payload` type above
  // still gives the call site full type safety; we route through `any`
  // only at the emit boundary.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (io.to(meetingId).emit as (event: E, payload: any) => void)(event, { ...payload, ...envelope });
}

/**
 * Emit a versioned delta about `point`, as `emitDelta` does for every other
 * change. Once the meeting has concluded, only those who may see the point of
 * order are sent it, and everyone else gets `pointsOfOrder:visible`, which
 * tells them nothing but keeps their version in step.
 */
function emitPointOfOrderDelta<E extends PointOfOrderEventName>(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meetingId: string,
  point: PointOfOrder,
  event: E,
  payload: DeltaPayload<E>,
  options: DeltaOptions = {},
): void {
  const meeting = meetingManager.get(meetingId);
  const envelope = nextEnvelope(meetingManager, appSettings, meetingId, options);
  if (!meeting || !envelope) return;
  const delta = { ...payload, ...envelope };
  // As in `emitDelta`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Emit = (event: E, payload: any) => void;
  if (!meetingConcluded(meeting.current)) {
    (io.to(meetingId).emit as Emit)(event, delta);
    return;
  }
  for (const s of roomSockets(io, meetingId)) {
    const viewer = getSocketUser(s);
    if (canSeePointOfOrder(point, meeting, viewer)) (s.emit as Emit)(event, delta);
    else s.emit('pointsOfOrder:visible', visiblePointsOfOrder(meeting, viewer, envelope));
  }
}

/**
 * Send everyone the points of order that they may see now that the meeting has
 * concluded, which hides them from most people, or has been given another item,
 * which shows them again. Nothing is sent if none are up.
 *
 * Call this before the delta that concludes the meeting, but after one that
 * adds that item. No page then has a concluded meeting with a point of order
 * that its viewer can't see, which it would say only the chairs see.
 *
 * This rather than a fresh `state`, which would also take away the results of
 * a poll that closed as the meeting concluded (see the client's `closedPoll`).
 */
function emitVisiblePointsOfOrder(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meeting: MeetingState,
): void {
  if (meeting.pointsOfOrder === undefined) return;
  const envelope = nextEnvelope(meetingManager, appSettings, meeting.id, {});
  if (!envelope) return;
  for (const s of roomSockets(io, meeting.id)) {
    s.emit('pointsOfOrder:visible', visiblePointsOfOrder(meeting, getSocketUser(s), envelope));
  }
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
 * structure, but without the poll requests and points of order that aren't
 * for them, and with each User in `users` decorated via `stampPremium` so
 * premium-tier membership is visible to every client. Every copy of a
 * meeting sent to a client must come from here, as `ForViewer` makes sure
 * of over a socket.
 *
 * The source meeting is never mutated — important because it's the live
 * in-memory record. Non-premium users are reused by reference, so this
 * is cheap when no premium participants are present.
 */
export function decorateMeetingForClient(
  meeting: MeetingState,
  appSettings: AppSettingsManager,
  viewer: SessionUser | undefined,
): ForViewer<MeetingState> {
  const decoratedUsers: Record<UserKey, User> = {};
  for (const [k, u] of Object.entries(meeting.users)) {
    decoratedUsers[k as UserKey] = stampPremium(u, appSettings);
  }
  const decorated: MeetingState = { ...meeting, users: decoratedUsers };
  // Pending poll requests are only for chairs and their own requester.
  // Drop the rest entirely (not a stub): even knowing that someone has a
  // pending request, and when, would be usable as a side channel.
  const visible = meeting.pollRequests?.filter((r) => canSeePollRequest(r, meeting, viewer)) ?? [];
  if (visible.length > 0) decorated.pollRequests = visible;
  else delete decorated.pollRequests;
  const points = pointsOfOrderFor(meeting, viewer);
  if (points.length > 0) decorated.pointsOfOrder = points;
  else delete decorated.pointsOfOrder;
  return decorated as ForViewer<MeetingState>;
}

/** Whether `viewer` is a chair, or is `userId`, who has sent the chairs something that is for them alone. */
function isChairOrSender(userId: UserKey, meeting: MeetingState, viewer: SessionUser | undefined): boolean {
  if (!viewer) return false;
  const key = userKey(viewer);
  return userId === key || meeting.chairIds.includes(key);
}

/**
 * Whether `viewer` may see pending poll request `r` at all: chairs see
 * every request, a participant sees only their own.
 */
function canSeePollRequest(r: PollRequest, meeting: MeetingState, viewer: SessionUser | undefined): boolean {
  return isChairOrSender(r.requesterId, meeting, viewer);
}

/**
 * Whether `viewer` may see `point`. Everyone may until the meeting concludes.
 * From then on, people come to read its minutes, and a point of order has only
 * the chairs left to reach.
 */
function canSeePointOfOrder(point: PointOfOrder, meeting: MeetingState, viewer: SessionUser | undefined): boolean {
  return !meetingConcluded(meeting.current) || isChairOrSender(point.userId, meeting, viewer);
}

/** The points of order that are up and that `viewer` may see. */
function pointsOfOrderFor(meeting: MeetingState, viewer: SessionUser | undefined): PointOfOrder[] {
  return (meeting.pointsOfOrder ?? []).filter((point) => canSeePointOfOrder(point, meeting, viewer));
}

/** The payload of `pointsOfOrder:visible` for `viewer`. The only way to make one, as `ForViewer` makes sure of. */
function visiblePointsOfOrder(
  meeting: MeetingState,
  viewer: SessionUser | undefined,
  envelope: Envelope,
): ForViewer<VisiblePointsOfOrderDelta> {
  return { pointsOfOrder: pointsOfOrderFor(meeting, viewer), ...envelope } as ForViewer<VisiblePointsOfOrderDelta>;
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

/** What each event about a poll request says, before it is made for a viewer. */
interface PollRequestEvents {
  'poll:requested': PollRequestedEvent;
  'poll:requestRemoved': PollRequestRemovedEvent;
}

/**
 * Send an unversioned poll-request event (`poll:requested` /
 * `poll:requestRemoved`) to exactly the sockets allowed to see `request`:
 * the meeting's chairs and the requester. Everyone else receives nothing.
 * The only way to send one, as `ForViewer` makes sure of.
 */
function emitToPollRequestAudience<E extends keyof PollRequestEvents>(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meeting: MeetingState,
  request: PollRequest,
  event: E,
  payload: PollRequestEvents[E],
): void {
  // Each socket sent it is one allowed to see it.
  const forViewer = payload as ForViewer<PollRequestEvents[E]>;
  for (const s of roomSockets(io, meeting.id)) {
    if (!canSeePollRequest(request, meeting, getSocketUser(s))) continue;
    (s.emit as (event: E, payload: ForViewer<PollRequestEvents[E]>) => void)(event, forViewer);
  }
}

/**
 * The `users` of an event that carries the records of `users`, which clients
 * replace their own records with. Each is run through `stampPremium`, as in a
 * full `state`, and reduced to their profile. Every event's `users` must come
 * from here.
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
 * 1. Connect — the session is available via the shared Express middleware,
 *    and the meeting's log is loaded before the connection completes.
 * 2. Join — the socket joins the room of the meeting its handshake names,
 *    and receives the full current state. It stays in that meeting for as
 *    long as it is connected.
 * 3. Events — the handlers below act on that meeting.
 * 4. Disconnect — decrement the client count; start cleanup timer if zero.
 */
export function registerSocketHandlers(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  meetingManager: MeetingManager,
  appSettings: AppSettingsManager,
  meetingLookups: MeetingLookups,
): void {
  // All are keyed per user, the last 2 in each meeting apart, and shared by all
  // of a user's sockets, so opening more tabs doesn't buy a bigger budget.
  const eventLimiter = new RateLimiter({ name: 'socket_events', ...RATE_LIMITS.socketEvents });
  const pointOfOrderLimiter = new RateLimiter({ name: 'points_of_order', ...RATE_LIMITS.pointsOfOrder });
  const pointOfOrderEditLimiter = new RateLimiter({ name: 'point_of_order_edits', ...RATE_LIMITS.pointOfOrderEdits });
  const connectionsPerUser = new Map<UserKey, number>();

  /** What the lookup of the meeting that each socket's handshake names found, for `joinMeeting`. */
  const handshakeLookups = new WeakMap<object, MeetingLookup>();

  /**
   * Why the log of the meeting that a socket is joining wasn't read for it,
   * when it was refused (see `MeetingLookups.loadLog`), for `joinMeeting` to
   * say.
   */
  const logRefusals = new WeakMap<object, string>();

  /**
   * Look up the meeting that `socket` is about to join for `user`, and have
   * its log read, if it isn't in memory already and the user may cause that.
   * The log is read only once the meeting is found, so that how long a
   * refusal takes doesn't tell whether the meeting exists. A failure to read
   * it is only logged, as `joinMeeting` finds that the log is missing.
   */
  const prepareMeeting = async (socket: object, meetingId: string, user: SessionUser): Promise<void> => {
    const lookup = meetingLookups.find(meetingId, user);
    handshakeLookups.set(socket, lookup);
    if (!('meeting' in lookup) || !lookup.meeting) return;
    try {
      const refused = await meetingLookups.loadLog(meetingId, user);
      if (refused) logRefusals.set(socket, refused.message);
    } catch (err) {
      logError('log_load_failed', { meetingId, error: serialiseError(err) });
    }
  };

  // The handlers below read and add to the meeting's log without waiting for
  // it, so this waits for it first. The client isn't told that it's connected
  // until then, and holds on to anything it sends.
  io.use((socket, next) => {
    const user = getSocketUser(socket);
    const meetingId = requestedMeetingId(socket.handshake.auth.meetingId);
    if (!user || meetingId === undefined) {
      next();
      return;
    }
    void prepareMeeting(socket, meetingId, user).then(() => next());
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
    const handshakeMeetingId = requestedMeetingId(socket.handshake.auth.meetingId);

    info('socket_connected', {
      socketId: socket.id,
      ...attributionFields(user),
      ...(handshakeMeetingId !== undefined ? { meetingId: truncateForLog(handshakeMeetingId) } : {}),
    });

    // The meeting this socket is in, if any: the one its handshake names,
    // which it joins once every handler is registered (see the end of this
    // function), and never leaves for another. A user's role can change while
    // a handler awaits something, so a handler that has yet to make its change
    // after a wait must check again what they may do.
    let joinedMeetingId: string | null = null;

    /** Refuse a message that takes no ack, so that can't be answered through one (see `answerTo`). */
    const sendError = (message: string) => {
      logRefusal(message);
      socket.emit('error', message);
    };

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

    // Have whatever refuses an event, in the middleware below or its handler,
    // log which event that was.
    socket.use(([event], next) =>
      handleEvent(
        {
          event,
          socketId: socket.id,
          ...attributionFields(user),
          ...(joinedMeetingId ? { meetingId: joinedMeetingId } : {}),
        },
        next,
      ),
    );

    /**
     * Count `event` against this user's allowance in `limiter`, which is kept
     * under `key`, logging the first of a run of refusals. Admins have no limits.
     */
    const consumeLimit = (limiter: RateLimiter, key: string, event: string, cost = 1): RateLimitResult => {
      if (user.isAdmin) return { allowed: true };
      const result = limiter.consume(key, cost);
      if (!result.allowed && result.firstRejection) {
        warning('rate_limited', { limiter: limiter.name, event, ...attributionFields(user) });
      }
      return result;
    };

    // Limits middleware: drops an event that's over the user's rate limit,
    // or that would add content to a meeting over its size budget. Runs
    // before the logger below, so a flood of dropped events isn't logged: only
    // the first of a run over the rate limit is, and those over the size
    // budget, of which the rate limit allows few.
    // A dropped event is refused as its handler would refuse it (see
    // `answerTo`): through its ack, if it has one (every ack is an `Ack`), and
    // otherwise by an `error` event — for the rate limit, only on the first
    // rejection of a run.
    socket.use((packet, next) => {
      const [event, ...args] = packet as [string, ...unknown[]];
      const last = args.at(-1);
      const ack = typeof last === 'function' ? (last as Ack) : undefined;
      const refuse = (message: string, notify: boolean) => {
        if (ack) ack({ ok: false, error: message });
        else if (notify) socket.emit('error', message);
      };

      const result = consumeLimit(eventLimiter, userKey(user), event, eventCost(args));
      if (!result.allowed) {
        refuse(
          `You’re making changes too quickly. Try again in ${formatRetryAfter(result.retryAfterMs)}.`,
          result.firstRejection,
        );
        return;
      }

      if (joinedMeetingId && addsContent(event, args[0]) && meetingManager.isOverSizeBudget(joinedMeetingId)) {
        logRefusal(MEETING_FULL_MESSAGE, 'WARNING');
        refuse(MEETING_FULL_MESSAGE, true);
        return;
      }

      next();
    });

    // Per-event logger — fires once per inbound packet before dispatch.
    // Logs the event name, the payload arguments (minus any ack
    // callbacks, which aren't serialisable), and the socket's meeting as a
    // convenience top-level `meetingId`. Entity IDs inside the payload are denormalised — we
    // look each one up in the meeting state and substitute the entity
    // itself, so a line like `agenda:reorder` shows the full agenda item
    // being moved rather than an opaque UUID. The payload hasn't been
    // validated yet, so what's logged is cut down to size first.
    socket.use((packet, next) => {
      const [event, ...args] = packet as [string, ...unknown[]];
      // Drop functions (ack callbacks) from the serialised payload.
      const rawArgs = args.filter((a) => typeof a !== 'function');
      const meetingId = joinedMeetingId;
      const meeting = meetingId ? meetingManager.get(meetingId) : undefined;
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
        // Single-arg events flatten to one value; multi-arg events keep the
        // array form so positional relationships are preserved.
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

    /**
     * Tell everyone whether this user is connected to the meeting, if they are
     * still writing any new queue entries there, or a point of order. An entry
     * keeps its place while its author is away, and a point of order stays up,
     * so this is how the others know why its typing indicator is going on for so
     * long.
     */
    const announceConnected = (meeting: MeetingState, connected: boolean) => {
      const { queued, called, pointOfOrder } = meetingManager.setAuthorConnected(meeting.id, userKey(user), connected);
      const notActivity = { isActivity: false };
      for (const entry of queued) {
        emitDelta(io, meetingManager, appSettings, meeting.id, 'queue:edited', { id: entry.id, entry }, notActivity);
      }
      if (called) {
        const { current } = meeting;
        emitDelta(io, meetingManager, appSettings, meeting.id, 'speaker:edited', { current }, notActivity);
      }
      if (pointOfOrder) {
        emitPointOfOrderDelta(
          io,
          meetingManager,
          appSettings,
          meeting.id,
          pointOfOrder,
          'pointOfOrder:edited',
          { pointOfOrder },
          notActivity,
        );
      }
    };

    // --- join ---
    // Add the socket to the meeting's Socket.IO room and send it the full
    // current state. Every client names its meeting in the handshake, and is
    // joined to it once every handler is registered (below).
    const joinMeeting = (meetingId: string) => {
      // The middleware above looks up the meeting that every handshake names.
      const lookup = handshakeLookups.get(socket) ?? meetingLookups.find(meetingId, user);
      // Closed, so that the client tries again later, as it does when the
      // meeting's log can't be loaded yet.
      if ('refused' in lookup) {
        socket.emit('error', lookup.refused.message);
        socket.disconnect(true);
        return;
      }
      // Soft-deleted meetings are indistinguishable from non-existent
      // ones over the socket transport — the admin DELETE handler
      // proactively boots any sockets that were already joined, so the
      // only callers that hit this branch are clients deep-linking to
      // a stale id, or joining a meeting deleted since it was looked up.
      const meeting = lookup.meeting && meetingManager.get(meetingId);
      if (!meeting || meeting.deletedAt !== undefined) {
        socket.emit('error', MEETING_NOT_FOUND_ERROR);
        return;
      }

      if (!meetingManager.isLogLoaded(meetingId)) {
        // The client tries again a little later.
        socket.emit('error', logRefusals.get(socket) ?? 'Couldn’t load this meeting. Trying again…');
        socket.disconnect(true);
        return;
      }

      // Record the user as a participant, unless they have been here before.
      // Distinct from `users`, which also grows when someone is named on an
      // agenda item, or has an entry restored, without connecting.
      const joinerKey = userKey(user);
      const isNew = !meeting.participantIds.includes(joinerKey);
      if (isNew) meeting.participantIds.push(joinerKey);

      // Also record them in `meeting.users`, even if they never do anything,
      // so that they surface in the username-autocomplete's first candidates
      // (people in the same meeting). Doing so on every join also picks up
      // display-name / company changes between sessions.
      ensureUser(meeting, user);

      // Tell everyone else of them before joining the room, as this client's
      // own copy of the meeting, which follows, already has them in it.
      if (isNew || hasUnsentUsers(meeting)) {
        // Opening a meeting isn't activity in it.
        emitDelta(
          io,
          meetingManager,
          appSettings,
          meetingId,
          'participant:joined',
          { userId: joinerKey },
          { isActivity: false },
        );
      }
      announceConnected(meeting, true);

      joinedMeetingId = meetingId;
      socket.join(meetingId);
      incrementClientCount(io, meetingId, meetingManager);

      // Tell the client which deploy this server came from, so that a page
      // from before it can reload. `K_REVISION` is set by scripts/deploy.sh,
      // so it is absent in local development, where no page needs to.
      socket.emit('server:revision', { revision: process.env.K_REVISION ?? null });

      // Send the full current state to this socket only
      socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
    };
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
     * Whether this user chairs the meeting, refusing if not: only chairs can do
     * `action`, such as "start a poll". A handler that awaits anything, such as
     * a lookup, has to ask again after it, as the chairs may have changed.
     */
    const requireChair = (meetingId: string, action: string, refuse: (message: string) => void): boolean => {
      if (meetingManager.isChair(meetingId, user)) return true;
      refuse(`Only chairs can ${action}.`);
      return false;
    };

    /**
     * The ID of the meeting that this socket is in, for a handler of something
     * that only its chairs can do (see `requireChair`). Refuses and returns null
     * if this user doesn't chair it, or the socket is in no meeting.
     */
    const chairedMeeting = (action: string, refuse: (message: string) => void): string | null => {
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return null;
      }
      return requireChair(joinedMeetingId, action, refuse) ? joinedMeetingId : null;
    };

    /**
     * Find who each line of a queue given as text is by, in order. A line that
     * names nobody is this user's own. Each distinct author is looked up once.
     */
    const authorsOf = async (entries: QueueRestorePayload['entries'], meeting: MeetingState): Promise<User[]> => {
      const refs = [...new Set(entries.flatMap((e) => (e.asUsername === undefined ? [] : [e.asUsername])))];
      const authors = new Map<string, User>(
        await Promise.all(refs.map(async (ref) => [ref, await resolveUserRef(user, meeting, ref)] as const)),
      );
      return entries.map((e) => (e.asUsername === undefined ? user : authors.get(e.asUsername)!));
    };

    /**
     * Whether this user may change who chairs the meeting, telling them if
     * not. Chairs may, and so may admins.
     */
    const mayChangeChairs = (meetingId: string): boolean => {
      if (user.isAdmin || meetingManager.isChair(meetingId, user)) return true;
      sendError('Only chairs or admins can change the chairs.');
      return false;
    };

    /**
     * Tell everyone who the chairs are now that `changed` has become or
     * stopped being one. That gives them a different set of pending poll
     * requests (all of them as a chair, only their own otherwise), and of
     * points of order once the meeting has concluded, so they are also sent a
     * fresh, correctly filtered snapshot.
     */
    const broadcastChairs = (meeting: MeetingState, changed: User) => {
      emitDelta(io, meetingManager, appSettings, meeting.id, 'chairs:updated', {
        chairIds: meeting.chairIds,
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
        sendError('Couldn’t find that user. Check the name, and try again.');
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
        sendError('You can’t remove yourself as a chair.');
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
      const meetingId = chairedMeeting('rename the meeting', refuse);
      if (!meetingId) return;
      const parsed = parsePayload(MeetingSetTitlePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = meetingManager.setTitle(meetingId, parsed.title);
      if (value === null) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'meeting:titleSet', { value });
    });

    // --- agenda:add ---
    // Chair adds a new agenda item. Presenters arrive as `UserSelection`s and
    // are resolved provider-neutrally via `resolveSelections` (picked accounts
    // re-resolved against the provider; unmatched free text → placeholders).
    socket.on('agenda:add', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('add agenda items', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(AgendaAddPayloadSchema, payload, refuse);
      if (!parsed) return;
      const { name, presenters: presenterSelections } = parsed;

      const agendaFull = meetingManager.capacityError(meetingId, { agendaEntries: 1 });
      if (agendaFull) {
        refuse(agendaFull);
        return;
      }

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      const resolved = resolveSelections(user, meeting, presenterSelections);
      // Sync-when-possible: the await is only paid when at least one
      // presenter required a provider lookup, preserving the synchronous
      // handler ordering everywhere else.
      const presenters = resolved instanceof Promise ? await resolved : resolved;
      if (!requireChair(meetingId, 'add agenda items', refuse)) return;
      const overCapacity = meetingManager.capacityError(meetingId, { agendaEntries: 1, users: presenters });
      if (overCapacity) {
        refuse(overCapacity);
        return;
      }

      const wasConcluded = meetingConcluded(meeting.current);
      // The schema already constrains duration to a positive whole number of
      // minutes; undefined = no estimate.
      const entry = meetingManager.addAgendaItem(meetingId, name, presenters, parsed.duration, parsed.afterId);
      if (!entry) {
        refuse(ADDED_AFTER_MISSING_MESSAGE);
        return;
      }

      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:added', {
        entry,
        afterId: parsed.afterId,
        current: meeting.current.paused && meeting.current,
      });
      if (wasConcluded && !meetingConcluded(meeting.current)) {
        emitVisiblePointsOfOrder(io, meetingManager, appSettings, meeting);
      }
    });

    // --- agenda:edit ---
    // Chair edits an existing agenda item's name, presenters, or duration.
    socket.on('agenda:edit', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('edit agenda items', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(AgendaEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      const updates: { name?: string; presenters?: User[]; durationMinutes?: number | null } = {};

      if (parsed.name !== undefined) updates.name = parsed.name;

      if (parsed.presenters !== undefined) {
        const meeting = meetingManager.get(meetingId);
        const resolved = resolveSelections(user, meeting, parsed.presenters);
        updates.presenters = resolved instanceof Promise ? await resolved : resolved;
        if (!requireChair(meetingId, 'edit agenda items', refuse)) return;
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
        refuse('Couldn’t save this, as another chair just deleted the item.');
        return;
      }

      const meeting = meetingManager.get(meetingId);
      const entry = meeting?.agenda.find((e) => e.id === parsed.id);
      if (!entry) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:edited', {
        id: parsed.id,
        entry,
      });
    });

    // --- agenda:setSavedQueue ---
    // Chair replaces the queue that an agenda item will start with. Its
    // authors are looked up now, so that nobody waits for it once the item
    // is reached.
    socket.on('agenda:setSavedQueue', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('edit saved queues', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(AgendaSetSavedQueuePayloadSchema, payload, refuse);
      if (!parsed) return;
      const { id, entries } = parsed;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      const authors = await authorsOf(entries, meeting);

      // The meeting and its chairs may have changed during the lookups.
      if (!requireChair(meetingId, 'edit saved queues', refuse)) return;
      const overCapacity = meetingManager.capacityError(meetingId, { users: authors });
      if (overCapacity) {
        refuse(overCapacity);
        return;
      }

      const item = meetingManager.setSavedQueue(
        meetingId,
        id,
        entries.map(({ type, topic }, i) => ({ type, topic, user: authors[i] })),
      );
      if (!item) {
        refuse(
          id === meeting.current.agendaItemId
            ? 'Couldn’t save this, as the item just started. Its queue is on the Queue tab.'
            : 'Couldn’t save this, as another chair just deleted the item.',
        );
        return;
      }
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:edited', { id, entry: item });
    });

    // --- agenda:delete ---
    // Chair removes an agenda item by ID.
    socket.on('agenda:delete', (payload) => {
      const meetingId = chairedMeeting('delete agenda items', sendError);
      if (!meetingId) return;

      const parsed = parsePayload(AgendaDeletePayloadSchema, payload, sendError);
      if (!parsed) return;

      // The current agenda item is off-limits — the chair must advance
      // (Next agenda item) to move off it before it can be deleted.
      // Emit a distinct error so the UI can explain why if it somehow
      // sends the request despite hiding the button.
      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      if (meeting.current.agendaItemId === parsed.id) {
        sendError('You can’t delete the current agenda item.');
        return;
      }

      const deleted = meetingManager.deleteAgendaItem(meetingId, parsed.id);
      if (!deleted) {
        sendError('Couldn’t delete the item, as another chair already has.');
        return;
      }

      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:deleted', {
        id: parsed.id,
        current: meeting.current.paused && meeting.current,
      });
    });

    // --- agenda:reorder ---
    // Chair moves an agenda entry to just after another, or to the start.
    socket.on('agenda:reorder', (payload) => {
      const meetingId = chairedMeeting('reorder agenda items', refuseMove);
      if (!meetingId) return;

      const parsed = parsePayload(AgendaReorderPayloadSchema, payload, refuseMove);
      if (!parsed) return;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      const { currentAgendaItemId } = parsed;
      if (currentAgendaItemId !== undefined && currentAgendaItemId !== (meeting.current.agendaItemId ?? null)) {
        refuseMove('Couldn’t move that, as the meeting just moved on. Try again.');
        return;
      }

      const reordered = meetingManager.reorderAgendaItem(meetingId, parsed.id, parsed.afterId);
      if (!reordered) {
        refuseMove('Couldn’t move that, as the agenda just changed. Try again.');
        return;
      }

      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:reordered', {
        orderedIds: meeting.agenda.map((e) => e.id),
        current: meeting.current.paused && meeting.current,
      });
    });

    // --- agenda:setPrologue ---
    // Chair sets or clears the agenda prologue (block markdown shown
    // above the agenda list). Empty or whitespace-only input is
    // normalised to "cleared" — saving with an empty editor is the
    // documented way to delete.
    socket.on('agenda:setPrologue', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('edit the agenda prologue', refuse);
      if (!meetingId) return;
      const parsed = parsePayload(AgendaSetProloguePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = parsed.prologue && parsed.prologue.length > 0 ? parsed.prologue : undefined;
      const ok = meetingManager.setPrologue(meetingId, value);
      if (!ok) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:prologueSet', { value });
    });

    // --- agenda:setEpilogue ---
    // Same shape as `agenda:setPrologue` but for the epilogue section.
    socket.on('agenda:setEpilogue', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('edit the agenda epilogue', refuse);
      if (!meetingId) return;
      const parsed = parsePayload(AgendaSetEpiloguePayloadSchema, payload, refuse);
      if (!parsed) return;
      const value = parsed.epilogue && parsed.epilogue.length > 0 ? parsed.epilogue : undefined;
      const ok = meetingManager.setEpilogue(meetingId, value);
      if (!ok) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:epilogueSet', { value });
    });

    // --- session:add ---
    // Chair adds a new session header, appended or placed by `afterId`.
    socket.on('session:add', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('add sessions', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(SessionAddPayloadSchema, payload, refuse);
      if (!parsed) return;

      const agendaFull = meetingManager.capacityError(meetingId, { agendaEntries: 1 });
      if (agendaFull) {
        refuse(agendaFull);
        return;
      }

      const session = meetingManager.addSession(meetingId, parsed.name, parsed.capacity, parsed.afterId);
      if (!session) {
        refuse(ADDED_AFTER_MISSING_MESSAGE);
        return;
      }
      // Sessions are agenda entries — they share the `agenda:added` channel.
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:added', {
        entry: session,
        afterId: parsed.afterId,
      });
    });

    // --- session:edit ---
    // Chair edits an existing session's name or capacity.
    socket.on('session:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('edit sessions', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(SessionEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      const updates: { name?: string; capacity?: number } = {};
      if (parsed.name !== undefined) updates.name = parsed.name;
      if (parsed.capacity !== undefined) updates.capacity = parsed.capacity;

      const edited = meetingManager.editSession(meetingId, parsed.id, updates);
      if (!edited) {
        refuse('Couldn’t save this, as another chair just deleted the session.');
        return;
      }

      const meeting = meetingManager.get(meetingId);
      const entry = meeting?.agenda.find((e) => e.id === parsed.id);
      if (!entry) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:edited', { id: parsed.id, entry });
    });

    // --- session:delete ---
    // Chair removes a session header. Contained agenda items are left
    // alone — containment is a client-side display concept.
    socket.on('session:delete', (payload) => {
      const meetingId = chairedMeeting('delete sessions', sendError);
      if (!meetingId) return;

      const parsed = parsePayload(SessionDeletePayloadSchema, payload, sendError);
      if (!parsed) return;

      const deleted = meetingManager.deleteSession(meetingId, parsed.id);
      if (!deleted) {
        sendError('Couldn’t delete the session, as another chair already has.');
        return;
      }

      const meeting = meetingManager.get(meetingId);
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:deleted', {
        id: parsed.id,
        current: meeting?.current.paused && meeting.current,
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
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(QueueAddPayloadSchema, payload, refuse);
      if (!parsed) return;

      const addMeeting = meetingManager.get(joinedMeetingId);

      // Reject discussion entries while no agenda item is current, as there is
      // nothing to raise them about, and, except from chairs, while the queue
      // is closed. This gate sits above every other check on purpose.
      const blocked = addMeeting && queueBlockReason(addMeeting, meetingManager.isChair(joinedMeetingId, user));
      if (blocked) {
        refuse(blocked);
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
          const message = noActiveTopic
            ? 'You can’t reply until a topic starts.'
            : 'Couldn’t add your Reply, as the topic just changed. Try again.';
          refuse(message);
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
        refuse(queueFull);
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
        refuse('Couldn’t add your entry without a topic. Write one, and try again.');
        return;
      }

      const entry = meetingManager.addQueueEntry(joinedMeetingId, parsed.type, topic, user, isPendingAdd);
      if (!entry) {
        refuse('Couldn’t add your entry. Try again.');
        return;
      }

      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      const position = meeting.queue.orderedIds.indexOf(entry.id);
      accept({ entryId: entry.id });
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:added', {
        entry,
        position,
      });
    });

    // --- queue:restore ---
    // A chair re-adds a copied queue ("Restore queue") on behalf of its
    // original authors, in one message. The restore is accepted or refused
    // as a whole.
    //
    // Unlike `queue:add`, a restore skips the reply precondition (restoring
    // is a deliberate chair action, not a UI race) and isn't held to the
    // per-person cap (the entries are other people's). It is refused while
    // no agenda item is current, as restoring a queue only makes sense
    // against the item it was captured from.
    socket.on('queue:restore', async (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('restore the queue', refuse);
      if (!meetingId) return;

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

      const entryUsers = await authorsOf(entries, meeting);

      // …and again once they're resolved, as the meeting and its chairs may
      // have changed during the lookups.
      if (!requireChair(meetingId, 'restore the queue', refuse)) return;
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
    // can edit their own entry; chairs can edit any entry. An entry that has
    // been called is edited in the same way, under the same ID, until its turn
    // ends, so that an editor opened in the queue can still be saved.
    socket.on('queue:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(QueueEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      // Check permissions: owner can edit their own, chairs can edit any
      const meeting = meetingManager.get(joinedMeetingId);
      const called = meeting && findCalledEntry(meeting, parsed.id);
      const entry = called ?? meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      // A turn keeps the type it was called as, which has already decided
      // what it did to the discussion.
      if (!meeting || !entry || (called && parsed.type !== undefined)) {
        refuse('Couldn’t save this, as the entry is no longer in the queue.');
        return;
      }

      const isOwner = entry.userId === userKey(user);
      const isChairUser = meetingManager.isChair(joinedMeetingId, user);
      if (!isOwner && !isChairUser) {
        refuse('You can only edit your own queue entries.');
        return;
      }

      if (called) {
        meetingManager.editCalledEntry(joinedMeetingId, parsed.id, parsed.topic);
        accept();
        emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'speaker:edited', { current: meeting.current });
        return;
      }

      const updates: { topic?: string; type?: import('@tcq/shared').QueueEntryType } = {};
      if (parsed.topic !== undefined) updates.topic = parsed.topic;
      if (parsed.type !== undefined) {
        if (!isChairUser) {
          refuse('Only chairs can change an entry’s type.');
          return;
        }
        updates.type = parsed.type;
      }

      const indexBefore = meeting.queue.orderedIds.indexOf(parsed.id);
      const edited = meetingManager.editQueueEntry(joinedMeetingId, parsed.id, updates);
      if (!edited) {
        refuse('Couldn’t save this, as the entry is no longer in the queue.');
        return;
      }

      const updatedEntry = meetingManager.getQueueEntry(joinedMeetingId, parsed.id);
      if (!updatedEntry) return;
      accept();
      // A new type that doesn't fit where the entry was moves it. Then one
      // delta carries both the new order and the retyped entry, so no client
      // ever draws the entry under its new type in its old place.
      if (meeting.queue.orderedIds.indexOf(parsed.id) !== indexBefore) {
        emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:reordered', {
          orderedIds: [...meeting.queue.orderedIds],
          updatedEntries: { [parsed.id]: updatedEntry },
        });
        return;
      }
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:edited', {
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
        sendError('Couldn’t do that, as the entry is no longer in the queue.');
        return;
      }
      if (!entry.eom) {
        sendError('You can only +1 an EOM entry.');
        return;
      }
      if (entry.userId === userKey(user)) {
        sendError('You can’t +1 your own queue entry.');
        return;
      }
      if (parsed.supported) {
        const capacity = meetingManager.capacityError(joinedMeetingId, { supporters: 1 });
        if (capacity) {
          sendError(capacity);
          return;
        }
      }

      // Null means the +1 was already as asked, so there's nothing to send.
      const supporters = meetingManager.setQueueEntrySupport(joinedMeetingId, parsed.id, user, parsed.supported);
      if (!supporters) return;
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:supported', {
        id: parsed.id,
        supporters,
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
        sendError('Couldn’t delete the entry, as it’s no longer in the queue.');
        return;
      }

      const isOwner = entry.userId === userKey(user);
      const isChairUser = meetingManager.isChair(joinedMeetingId, user);
      if (!isOwner && !isChairUser) {
        sendError('You can only delete your own queue entries.');
        return;
      }

      meetingManager.removeQueueEntry(joinedMeetingId, parsed.id);
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:removed', { id: parsed.id });
    });

    // --- queue:abandon ---
    // The author of a new entry cancels writing it. By now a save may have been
    // accepted, or the entry called or deleted, without their page having heard,
    // so whether there is anything left to abandon is decided here. If there
    // isn't, they are told nothing, as what they see is about to catch up.
    socket.on('queue:abandon', (payload) => {
      const meeting = joinedMeetingId && meetingManager.get(joinedMeetingId);
      if (!meeting) return;

      const parsed = parsePayload(QueueAbandonPayloadSchema, payload, sendError);
      if (!parsed) return;

      const author = meetingManager.unwrittenBy(meeting.id, parsed.id);
      if (author === null) return;
      if (author !== userKey(user)) {
        sendError('You can only cancel your own queue entries.');
        return;
      }
      const outcome = meetingManager.abandonEntry(meeting.id, parsed.id);
      if (outcome === 'removed') {
        emitDelta(io, meetingManager, appSettings, meeting.id, 'queue:removed', { id: parsed.id });
      } else if (outcome === 'called') {
        emitDelta(io, meetingManager, appSettings, meeting.id, 'speaker:edited', { current: meeting.current });
      }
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
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'queue:reordered', {
        orderedIds: [...meeting.queue.orderedIds],
        updatedEntries,
      });
    });

    // --- queue:setClosed ---
    // Chair opens or closes the queue to new entries from non-chair users.
    socket.on('queue:setClosed', (payload) => {
      const meetingId = chairedMeeting('open or close the queue', sendError);
      if (!meetingId) return;
      const parsed = parsePayload(QueueSetClosedPayloadSchema, payload, sendError);
      if (!parsed) return;
      meetingManager.setQueueClosed(meetingId, parsed.closed);
      emitDelta(io, meetingManager, appSettings, meetingId, 'queue:closedChanged', {
        closed: parsed.closed,
      });
    });

    // --- queue:next ---
    // Advances to the next speaker (chair-only). Uses a precondition check on
    // the current speaker entry ID to prevent double-advancement, and answers
    // with the turn it began, which the chair can undo.
    socket.on('queue:next', (payload, ack?) => {
      const { accept, refuse, decline } = answerTo(socket, ack);
      const meetingId = chairedMeeting('advance the speaker', refuse);
      if (!meetingId) return;
      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;

      const parsed = parsePayload(NextSpeakerPayloadSchema, payload, refuse);
      if (!parsed) return;

      const actorId = userKey(user);
      // Precondition check: reject if someone already advanced the speaker.
      // The client sends the CurrentSpeaker id it saw; if it doesn't match
      // the server's current speaker, the view is stale. Its page has
      // already been sent the advance that beat it, so needs no reason.
      if (parsed.currentSpeakerEntryId !== (meeting.current.speaker?.id ?? null)) {
        decline();
        return;
      }

      // With nobody speaking and nobody queued, there's nothing to change. The
      // advance before this one can still be undone, as its toast offers.
      if (!meeting.current.speaker && meeting.queue.orderedIds.length === 0) {
        accept();
        return;
      }

      ensureUser(meeting, user);
      const { speaker, logged } = meetingManager.nextSpeaker(meetingId, actorId);
      emitLogAppended(io, meetingManager, meetingId, logged);
      accept({ turnId: speaker?.id ?? null });
      emitSpeakerChange(io, meetingManager, appSettings, meeting, actorId, 'speaker_advanced');
    });

    // --- queue:undoNext ---
    // Undoes the last queue:next (chair-only), with the same precondition and
    // ack as queue:next, so that a chair whose view is out of date can't undo
    // an advance they haven't seen.
    socket.on('queue:undoNext', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('undo Next speaker', refuse);
      const meeting = meetingId && meetingManager.get(meetingId);
      if (!meeting) return;

      const parsed = parsePayload(NextSpeakerPayloadSchema, payload, refuse);
      if (!parsed) return;

      const result = meetingManager.undoNextSpeaker(meeting.id, parsed.currentSpeakerEntryId, userKey(user));
      if (!result.ok) {
        refuse(result.error);
        return;
      }

      emitLogAppended(io, meetingManager, meeting.id, result.logged);
      emitSpeakerChange(io, meetingManager, appSettings, meeting, ensureUser(meeting, user), 'speaker_advance_undone');
      accept();
    });

    // --- pointOfOrder:raise ---
    // Anyone who doesn't have one up already can raise a point of order,
    // whatever the state of the meeting and its queue. Without a reason, its
    // raiser goes on to write one.
    socket.on('pointOfOrder:raise', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(PointOfOrderRaisePayloadSchema, payload, refuse);
      if (!parsed) return;

      const blocked = meetingManager.capacityError(joinedMeetingId, { pointOfOrderBy: userKey(user) });
      if (blocked) {
        refuse(blocked);
        return;
      }
      const limit = consumeLimit(pointOfOrderLimiter, `${joinedMeetingId} ${userKey(user)}`, 'pointOfOrder:raise');
      if (!limit.allowed) {
        refuse(`You’re raising Points of Order too often. Try again in ${formatRetryAfter(limit.retryAfterMs)}.`);
        return;
      }

      const pointOfOrder = meetingManager.raisePointOfOrder(joinedMeetingId, user, parsed.reason);
      if (!pointOfOrder) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }
      accept({ pointOfOrderId: pointOfOrder.id });
      emitPointOfOrderDelta(io, meetingManager, appSettings, joinedMeetingId, pointOfOrder, 'pointOfOrder:raised', {
        pointOfOrder,
      });
    });

    // --- pointOfOrder:edit ---
    // The raiser of a point of order writes or rewords its reason. Chairs can't,
    // as the words are somebody else's report of a problem.
    socket.on('pointOfOrder:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      if (!joinedMeetingId) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(PointOfOrderEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      const existing = meetingManager.getPointOfOrder(joinedMeetingId, parsed.id);
      if (!existing) {
        refuse(POINT_OF_ORDER_GONE_MESSAGE);
        return;
      }
      if (existing.userId !== userKey(user)) {
        refuse('You can only edit your own Point of Order.');
        return;
      }
      // Writing its reason for the first time is part of raising it, which was counted.
      if (!existing.pending) {
        const limit = consumeLimit(pointOfOrderEditLimiter, `${joinedMeetingId} ${userKey(user)}`, 'pointOfOrder:edit');
        if (!limit.allowed) {
          refuse(`You’re editing your Point of Order too often. Try again in ${formatRetryAfter(limit.retryAfterMs)}.`);
          return;
        }
      }

      const pointOfOrder = meetingManager.editPointOfOrder(joinedMeetingId, parsed.id, parsed.reason);
      if (!pointOfOrder) return;
      accept();
      emitPointOfOrderDelta(io, meetingManager, appSettings, joinedMeetingId, pointOfOrder, 'pointOfOrder:edited', {
        pointOfOrder,
      });
    });

    // --- pointOfOrder:support ---
    // Anyone who can see it but its raiser gives or withdraws a +1 on a point of
    // order, once it says what they would be agreeing with.
    socket.on('pointOfOrder:support', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PointOfOrderSupportPayloadSchema, payload, sendError);
      if (!parsed) return;

      const meeting = meetingManager.get(joinedMeetingId);
      const point = meetingManager.getPointOfOrder(joinedMeetingId, parsed.id);
      // To somebody it was hidden from as the meeting concluded, it has gone.
      if (!meeting || !point || !canSeePointOfOrder(point, meeting, user)) {
        sendError(POINT_OF_ORDER_GONE_MESSAGE);
        return;
      }
      if (point.userId === userKey(user)) {
        sendError('You can’t +1 your own Point of Order.');
        return;
      }
      if (point.pending) {
        sendError('You can’t +1 a Point of Order until it’s written.');
        return;
      }
      if (parsed.supported) {
        const capacity = meetingManager.capacityError(joinedMeetingId, { supporters: 1 });
        if (capacity) {
          sendError(capacity);
          return;
        }
      }

      // Null means the +1 was already as asked, so there's nothing to send.
      const supporters = meetingManager.setPointOfOrderSupport(joinedMeetingId, parsed.id, user, parsed.supported);
      if (!supporters) return;
      emitPointOfOrderDelta(io, meetingManager, appSettings, joinedMeetingId, point, 'pointOfOrder:supported', {
        id: parsed.id,
        supporters,
      });
    });

    // --- pointOfOrder:remove ---
    // Its raiser withdraws a point of order, or a chair has dealt with it. One
    // that has gone already is as the sender wants it, so they aren't told: 2
    // chairs may well deal with the same one at once.
    socket.on('pointOfOrder:remove', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PointOfOrderRemovePayloadSchema, payload, sendError);
      if (!parsed) return;

      const point = meetingManager.getPointOfOrder(joinedMeetingId, parsed.id);
      if (!point) return;
      if (point.userId !== userKey(user) && !meetingManager.isChair(joinedMeetingId, user)) {
        sendError('Only chairs can take down somebody else’s Point of Order.');
        return;
      }

      meetingManager.removePointOfOrder(joinedMeetingId, parsed.id);
      emitPointOfOrderDelta(io, meetingManager, appSettings, joinedMeetingId, point, 'pointOfOrder:removed', {
        id: parsed.id,
      });
    });

    // --- pointOfOrder:abandon ---
    // The raiser of a new point of order cancels writing its reason. As for
    // `queue:abandon`, it may have been saved or taken down by now without their
    // page having heard, and they are told nothing if so.
    socket.on('pointOfOrder:abandon', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PointOfOrderAbandonPayloadSchema, payload, sendError);
      if (!parsed) return;

      const point = meetingManager.getPointOfOrder(joinedMeetingId, parsed.id);
      if (!point?.pending) return;
      if (point.userId !== userKey(user)) {
        sendError('You can only cancel your own Point of Order.');
        return;
      }

      meetingManager.removePointOfOrder(joinedMeetingId, parsed.id);
      emitPointOfOrderDelta(io, meetingManager, appSettings, joinedMeetingId, point, 'pointOfOrder:removed', {
        id: parsed.id,
      });
    });

    // --- poll:start ---
    // Chair starts a poll with custom options.
    // Minimum 2 options required; each must have emoji and label.
    socket.on('poll:start', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('create a poll', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(PollStartPayloadSchema, payload, refuse);
      if (!parsed) return;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      const notRunning = meetingNotRunningReason(meeting.current);
      if (notRunning) {
        refuse(notRunning);
        return;
      }
      if (meeting.poll) {
        refuse('Couldn’t create the poll, as another is running. Close that one first.');
        return;
      }

      meetingManager.startPoll(
        meetingId,
        parsed.options,
        ensureUser(meeting, user),
        parsed.topic || undefined,
        parsed.multiSelect !== false,
      );

      const updated = meetingManager.get(meetingId);
      if (!updated?.poll) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'poll:started', { poll: updated.poll });
    });

    // --- poll:stop ---
    // Chair stops the poll. Clears all reactions and appends a poll-ran log entry.
    socket.on('poll:stop', () => {
      const meetingId = chairedMeeting('close a poll', sendError);
      if (!meetingId) return;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;

      const logged = meetingManager.stopPoll(meetingId, ensureUser(meeting, user));
      emitLogAppended(io, meetingManager, meetingId, logged);
      emitDelta(io, meetingManager, appSettings, meetingId, 'poll:stopped', {});
    });

    // --- poll:react ---
    // Anybody in the meeting can choose an option of the running poll, or
    // withdraw their choice of it.
    socket.on('poll:react', (payload) => {
      if (!joinedMeetingId) return;

      const parsed = parsePayload(PollReactPayloadSchema, payload, sendError);
      if (!parsed) return;

      const poll = meetingManager.get(joinedMeetingId)?.poll;
      if (!poll?.options.some((option) => option.id === parsed.optionId)) {
        sendError('Couldn’t count your vote, as the poll has closed.');
        return;
      }
      // If the choice was already as asked, there's nothing to send.
      if (!meetingManager.setReaction(joinedMeetingId, parsed.optionId, user, parsed.reacted)) return;
      emitDelta(io, meetingManager, appSettings, joinedMeetingId, 'poll:reacted', {
        reactions: [...poll.reactions],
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

      // A new request is refused whenever the queue can't be joined. A
      // revision, which replaces the requester's own pending request,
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
      // Chairs and the requester only.
      emitToPollRequestAudience(io, meeting, request, 'poll:requested', { request });
    });

    // --- poll:approveRequest ---
    // Chair starts a poll from a pending request, optionally with edits
    // (any PollStartPayload field overrides the requester's proposal).
    // The request is consumed in the same delta (`requestId` on
    // poll:started) so clients never see the poll running with its
    // request still listed.
    socket.on('poll:approveRequest', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('approve a poll request', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(PollApproveRequestPayloadSchema, payload, refuse);
      if (!parsed) return;

      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;

      // Checked first, as another chair may have just started it from this request.
      if (meeting.poll) {
        refuse('Couldn’t approve the request, as a poll is running. Close that one first.');
        return;
      }
      // It may have been withdrawn, dismissed, or replaced by a revision, which has an ID of its own.
      const request = meetingManager.getPollRequest(meetingId, parsed.id);
      if (!request) {
        refuse('Couldn’t create the poll, as the request just changed.');
        return;
      }

      const chairId = ensureUser(meeting, user);
      // Chair edits win over the proposal field-by-field. An explicitly
      // empty topic override clears it (same convention as poll:start).
      const options = parsed.options ?? request.options.map((o) => ({ emoji: o.emoji, label: o.label }));
      const topic = parsed.topic !== undefined ? parsed.topic || undefined : request.topic;
      const multiSelect = parsed.multiSelect ?? request.multiSelect;
      meetingManager.startPoll(meetingId, options, chairId, topic, multiSelect, request.requesterId);

      meetingManager.removePollRequest(meetingId, request.id);

      const updated = meetingManager.get(meetingId);
      if (!updated?.poll) return;
      accept();
      emitDelta(io, meetingManager, appSettings, meetingId, 'poll:started', {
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
        sendError('Couldn’t do that, as the request just changed.');
        return;
      }

      const isOwn = request.requesterId === userKey(user);
      if (!isOwn && !meetingManager.isChair(joinedMeetingId, user)) {
        sendError('Only chairs can dismiss a poll request.');
        return;
      }

      if (!meetingManager.removePollRequest(joinedMeetingId, request.id)) return;
      meetingManager.recordActivity(joinedMeetingId);
      const meeting = meetingManager.get(joinedMeetingId);
      if (!meeting) return;
      emitToPollRequestAudience(io, meeting, request, 'poll:requestRemoved', { id: request.id });
    });

    // --- meeting:nextAgendaItem ---
    // Chair starts the meeting (first agenda item), advances to the next one,
    // pausing at the end of a session, or resumes a paused meeting.
    // Uses a precondition check on the current agenda item ID to prevent
    // double-advancement, and persists immediately as a high-value mutation.
    // Uses an ack callback so the client can detect conflicts.
    socket.on('meeting:nextAgendaItem', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meetingId = chairedMeeting('advance the agenda', refuse);
      if (!meetingId) return;

      const parsed = parsePayload(NextAgendaItemPayloadSchema, payload, refuse);
      if (!parsed) return;

      // Precondition check: reject if another chair already advanced the agenda.
      // The client sends the currentAgendaItemId it sees; if it doesn't match
      // the server's current agenda item, another chair has already acted.
      const meeting = meetingManager.get(meetingId);
      if (!meeting) return;
      if (parsed.currentAgendaItemId !== (meeting.current.agendaItemId ?? null)) {
        refuse('Couldn’t advance the agenda, as another chair just did.');
        return;
      }
      // A concluded meeting has no current item, just as one yet to start, so
      // the precondition can't tell a chair who still sees the latter.
      if (meetingConcluded(meeting.current)) {
        socket.emit('state', decorateMeetingForClient(meeting, appSettings, user));
        refuse('Couldn’t start the meeting, as it has already concluded.');
        return;
      }

      const chairId = userKey(user);
      const { conclusion, continuation: asked, nextItemId } = parsed;
      const result = meetingManager.nextAgendaItem(meetingId, chairId, conclusion, asked, nextItemId);
      if (result.kind === 'none' || result.kind === 'refused') {
        refuse(result.kind === 'none' ? 'Couldn’t start the meeting, as its agenda is empty.' : result.error);
        return;
      }
      const { finished, continuation, logged } = result;
      // Only now, as a refusal sends no delta to tell everyone.
      ensureUser(meeting, user);

      accept();
      emitLogAppended(io, meetingManager, meetingId, logged);
      if (result.kind === 'concluded') emitVisiblePointsOfOrder(io, meetingManager, appSettings, meeting);
      emitDelta(io, meetingManager, appSettings, meetingId, 'agenda:advanced', {
        current: meeting.current,
        queue: meeting.queue,
        finished,
        nextItemId: finished && nextItemId,
        continuation: continuation && asked && { entry: continuation, afterId: asked.afterId },
        lastAdvancementBy: chairId,
      });

      // Persist immediately — agenda advancement is a high-value event
      meetingManager.syncOne(meetingId).catch((err) => {
        logError('meeting_sync_failed', {
          meetingId: meetingId,
          trigger: 'agenda_advanced',
          error: serialiseError(err),
        });
      });
    });

    // --- conclusion:edit ---
    // A chair, or one of the item's presenters, corrects, adds, or removes the
    // conclusion of an item that has finished. The log keeps the one it
    // replaces.
    socket.on('conclusion:edit', (payload, ack?) => {
      const { accept, refuse } = answerTo(socket, ack);
      const meeting = joinedMeetingId && meetingManager.get(joinedMeetingId);
      if (!meeting) {
        refuse(NOT_IN_MEETING_MESSAGE);
        return;
      }

      const parsed = parsePayload(ConclusionEditPayloadSchema, payload, refuse);
      if (!parsed) return;

      if (!meetingManager.mayEditConclusion(meeting.id, parsed.finishedId, user)) {
        refuse('Only chairs or the item’s presenters can edit its conclusion.');
        return;
      }

      const result = meetingManager.editConclusion(meeting.id, parsed, userKey(user));
      if (!result.ok) {
        refuse(result.error);
        return;
      }
      const { item, logged } = result;

      accept();
      if (logged.length === 0) return;
      // Only now, as otherwise no delta would follow to tell everyone.
      ensureUser(meeting, user);
      emitLogAppended(io, meetingManager, meeting.id, logged);
      // Sent even where only the log has changed, for the time of the change.
      emitDelta(io, meetingManager, appSettings, meeting.id, 'conclusion:edited', { entry: item });

      // Persist immediately, as the log entry is, so that a restart can't
      // leave the agenda with the old conclusion.
      meetingManager.syncOne(meeting.id).catch((err) => {
        logError('meeting_sync_failed', {
          meetingId: meeting.id,
          trigger: 'conclusion_edited',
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

      // The user is still connected if they have the meeting open elsewhere, or
      // if this is an old connection that their page has already replaced. By
      // now, this socket has left the meeting's room.
      const meeting = joinedMeetingId && meetingManager.get(joinedMeetingId);
      if (meeting) {
        const connected = roomSockets(io, meeting.id).some((s) => {
          const other = getSocketUser(s);
          return other !== undefined && userKey(other) === userKey(user);
        });
        if (!connected) announceConnected(meeting, false);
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
