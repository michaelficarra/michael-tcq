import { randomUUID } from 'node:crypto';
import type {
  AgendaEntry,
  AgendaItem,
  ConclusionEditPayload,
  CurrentContext,
  CurrentSpeaker,
  LogEntry,
  MeetingQueueState,
  MeetingState,
  NextAgendaItemPayload,
  PointOfOrder,
  PollRequest,
  QueueEntry,
  QueueEntryType,
  Reaction,
  SavedQueueEntry,
  Session,
  TopicSpeaker,
  User,
  UserKey,
} from '@tcq/shared';
import {
  MS_PER_MINUTE,
  QUEUE_ENTRY_PRIORITY,
  MAX_AGENDA_ENTRIES,
  MAX_CHAIRS,
  MAX_SUPPORTERS,
  DEFAULT_POINT_OF_ORDER_REASON,
  countSupporters,
  isAgendaItem,
  isSameUserRecord,
  introductionTopic,
  continuationName,
  continuationNameError,
  currentAgendaItem,
  itemsToCome,
  nextAgendaItem,
  passedEntries,
  endsSession,
  mayEditConclusion,
  meetingConcluded,
  placeOnceMoved,
  placeWithout,
  userKey,
  splitEomMarker,
  indexAfterTypeChange,
  queueTypeFits,
  queueCapacityReason,
  pointOfOrderBlockReason,
} from '@tcq/shared';
import type { MeetingStore } from './store.js';
import { generateMeetingId } from './meetingId.js';
import { info, notice, warning, error as logError, serialiseError } from './logger.js';
import { recordUser } from './knownUsers.js';
import { isPlainUser, toPlainUser } from './session.js';
import type { LogEntryInput } from './logEntries.js';
import {
  agendaItemFinished,
  agendaItemStarted,
  endLastTurn,
  findConclusion,
  pollRan,
  topicDiscussed,
} from './logEntries.js';

/**
 * Whose records in each meeting are new, or have changed, since its clients
 * were last sent it or a change to it. The next one to be sent carries them.
 */
const unsentUsers = new WeakMap<MeetingState, Set<UserKey>>();

/**
 * Register a user in a meeting's users map, returning their canonical key.
 * Always updates the stored user so name/organisation changes are picked up.
 * Also records the user in the server-wide known-users cache — this is the
 * single central write for meeting participants, so the cache stays current
 * with every chair add, presenter, queue entry, and reaction.
 *
 * Only the user's profile is stored: the meeting is sent to everyone in it,
 * and callers pass the acting session user, which holds an access token.
 */
export function ensureUser(meeting: MeetingState, user: User): UserKey {
  const key = userKey(user);
  const known = meeting.users[key];
  meeting.users[key] = toPlainUser(user);
  if (!known || !isSameUserRecord(known, meeting.users[key])) {
    unsentUsers.set(meeting, (unsentUsers.get(meeting) ?? new Set()).add(key));
  }
  recordUser(user);
  return key;
}

/** Whether `meeting` has user records that its clients haven't been sent. */
export function hasUnsentUsers(meeting: MeetingState): boolean {
  return unsentUsers.has(meeting);
}

/** The user records of `meeting` that its clients haven't been sent, which the caller is about to send. */
export function takeUnsentUsers(meeting: MeetingState): User[] {
  const keys = unsentUsers.get(meeting) ?? [];
  unsentUsers.delete(meeting);
  return Array.from(keys, (key) => meeting.users[key]);
}

/**
 * Find a queue entry by an ID a client sent, or undefined if there is none.
 * Entries are held in a plain object, where looking up a name that every
 * object inherits, such as `__proto__`, finds something all objects share.
 * Editing that as if it were an entry would change every object on the
 * server, so only the object's own keys count.
 */
export function findQueueEntry(meeting: MeetingState, entryId: string): QueueEntry | undefined {
  const { entries } = meeting.queue;
  return Object.hasOwn(entries, entryId) ? entries[entryId] : undefined;
}

/**
 * The current turn, if it began as the queue entry `entryId`, whose ID it
 * keeps. A presenter's opening turn never was an entry, so it isn't found.
 */
export function findCalledEntry(meeting: MeetingState, entryId: string): CurrentSpeaker | undefined {
  const { speaker } = meeting.current;
  return speaker?.source === 'queue' && speaker.id === entryId ? speaker : undefined;
}

/**
 * What a queue entry holds wherever it is kept, from the topic as typed. An EOM
 * marker in it is stripped and recorded as the `eom` flag instead, which is only
 * stamped when true, so that most entries serialise without it.
 */
function entryFrom(type: QueueEntryType, typed: string, userId: UserKey): SavedQueueEntry {
  const { topic, eom } = splitEomMarker(typed);
  return { type, topic, userId, ...(eom ? { eom: true } : {}) };
}

/** The entries of `queue` in order, to save with an agenda item. One still being written is saved as it stands. */
function savedEntries({ orderedIds, entries }: MeetingQueueState): SavedQueueEntry[] {
  return orderedIds.map((id) => {
    const { type, topic, userId, eom, supporters } = entries[id];
    return { type, topic, userId, ...(eom ? { eom } : {}), ...(supporters ? { supporters } : {}) };
  });
}

/** Whether 2 entries say the same thing from the same person. */
function isSameStatement(a: SavedQueueEntry, b: SavedQueueEntry): boolean {
  return a.userId === b.userId && a.type === b.type && a.topic === b.topic && !a.eom === !b.eom;
}

/** An open queue of the `saved` entries, in order, each with an ID of its own. */
function queueOf(saved: readonly SavedQueueEntry[]): MeetingQueueState {
  const queued = saved.map((entry): QueueEntry => ({ id: randomUUID(), ...entry }));
  return {
    entries: Object.fromEntries(queued.map((entry) => [entry.id, entry])),
    orderedIds: queued.map(({ id }) => id),
    closed: false,
  };
}

/**
 * A queue entry, the turn that it became once it was called, or a point of
 * order, whose topic or reason may still be being written.
 */
type Writing = Pick<QueueEntry, 'userId' | 'pending' | 'disconnected'>;

/** Stop waiting for `writing` to be written, as its author has saved it or given up. */
function stopWaiting(writing: Writing): void {
  delete writing.pending;
  delete writing.disconnected;
}

/**
 * Note on `writing`, if `author` is still writing it, whether they are
 * connected (see `QueueEntry.disconnected`). Returns whether that is news.
 */
function markConnected(writing: Writing | undefined, author: UserKey, connected: boolean): boolean {
  if (!writing?.pending || writing.userId !== author) return false;
  if (connected === !writing.disconnected) return false;
  if (connected) delete writing.disconnected;
  else writing.disconnected = true;
  return true;
}

/** What a queue entry has in common with everything that copies its topic once it is called. */
type TopicCopy = Pick<QueueEntry, 'topic' | 'eom' | 'supporters'>;

/**
 * Give `copy` the topic that someone `typed`. Its `eom` flag is worked out
 * afresh from the markers, as `addQueueEntry` does, so removing the marker
 * clears the flag. Its +1s agreed with the old wording, so text that differs
 * drops them, as does no longer being EOM; saving the same text keeps them.
 */
function setTopic(copy: TopicCopy, typed: string): void {
  const { topic, eom } = splitEomMarker(typed);
  if (topic !== copy.topic || !eom) delete copy.supporters;
  copy.topic = topic;
  if (eom) copy.eom = true;
  else delete copy.eom;
}

/**
 * Give (`supported`) or withdraw the +1 of `key` on whatever `holder` is. A new
 * +1 goes after the earlier ones, and the list is dropped once the last is
 * withdrawn. Returns the list as it then is, or null if it was already as asked.
 */
function setSupport(holder: { supporters?: UserKey[] }, key: UserKey, supported: boolean): UserKey[] | null {
  const current = holder.supporters ?? [];
  if (current.includes(key) === supported) return null;
  const next = supported ? [...current, key] : current.filter((k) => k !== key);
  if (next.length > 0) holder.supporters = next;
  else delete holder.supporters;
  return next;
}

/** Give a meeting these points of order, or none: the list is absent rather than empty. */
function setPointsOfOrder(meeting: MeetingState, points: PointOfOrder[]): void {
  if (points.length > 0) meeting.pointsOfOrder = points;
  else delete meeting.pointsOfOrder;
}

/** Drop duplicate keys, preserving first-occurrence order. */
function dedupeKeys(keys: UserKey[]): UserKey[] {
  const seen = new Set<UserKey>();
  const out: UserKey[] = [];
  for (const k of keys) {
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

/** Whether `insertAgendaEntry` can place an entry after `afterId`. */
function canInsertAfter(meeting: MeetingState, afterId: string | null | undefined): boolean {
  return afterId == null || meeting.agenda.some((e) => e.id === afterId);
}

/**
 * Put a new agenda entry in place: appended when `afterId` is absent,
 * first when it is null, and just after the entry it names otherwise.
 * The caller checks `canInsertAfter` first. Returns the entry's index.
 */
function insertAgendaEntry(meeting: MeetingState, entry: AgendaEntry, afterId: string | null | undefined): number {
  const index =
    afterId === undefined
      ? meeting.agenda.length
      : afterId === null
        ? 0
        : meeting.agenda.findIndex((e) => e.id === afterId) + 1;
  meeting.agenda.splice(index, 0, entry);
  return index;
}

/**
 * An agenda item as persisted before `durationMs` existed: its duration was
 * a `duration` field in whole minutes (for completed items, the elapsed time
 * rounded up).
 */
type LegacyAgendaItem = AgendaItem & { duration?: number };

/**
 * Convert, in place, any agenda items still carrying the legacy whole-minute
 * `duration` field to `durationMs`. Completed items keep their already
 * rounded-up value, since the exact elapsed time was never stored. Returns
 * whether anything changed, so the caller can mark the meeting dirty and
 * have the next sync write the upgraded shape back.
 */
function upgradeAgendaDurations(meeting: MeetingState): boolean {
  let changed = false;
  for (const entry of meeting.agenda) {
    if (!isAgendaItem(entry) || !('duration' in entry)) continue;
    const item = entry as LegacyAgendaItem;
    if (typeof item.duration === 'number') item.durationMs = item.duration * MS_PER_MINUTE;
    delete item.duration;
    changed = true;
  }
  return changed;
}

/**
 * Reduce, in place, any user records saved with more than a profile, as
 * `ensureUser` once stored session users whole, access tokens included.
 * Returns whether anything changed, so the caller can mark the meeting dirty
 * and have the next sync overwrite the saved copy.
 */
function stripServerOnlyUserFields(meeting: MeetingState): boolean {
  let changed = false;
  for (const [key, user] of Object.entries(meeting.users)) {
    if (isPlainUser(user)) continue;
    meeting.users[key as UserKey] = toPlainUser(user);
    changed = true;
  }
  return changed;
}

/** `meeting` as it is to be saved: while paused, with what comes after its place noted, for `restorePlace`. */
function withPlaceNoted(meeting: MeetingState): MeetingState {
  if (!meeting.current.paused) return meeting;
  const pausedBeforeId = meeting.agenda[passedEntries(meeting)]?.id ?? null;
  return { ...meeting, operational: { ...meeting.operational, pausedBeforeId } };
}

/**
 * Put right, in place, the place of a meeting that a server from before meetings
 * could pause has run meanwhile, as one that is rolled back to does. That server
 * keeps `current.paused` as it found it, though a chair may have deleted the item
 * that the meeting paused after, or put it off until later. The meeting would
 * then resume from the top, or skip everything before that item. So the place is
 * instead just before the entry that came next, which `withPlaceNoted` noted.
 * Returns whether it changed, so the caller can mark the meeting dirty.
 */
function restorePlace({ agenda, current, operational }: MeetingState): boolean {
  const { pausedBeforeId } = operational;
  delete operational.pausedBeforeId;
  const { paused } = current;
  if (!paused || paused.afterId === null || pausedBeforeId === undefined) return false;
  const after = agenda.findIndex(({ id }) => id === paused.afterId);
  const before = pausedBeforeId === null ? agenda.length : agenda.findIndex(({ id }) => id === pausedBeforeId);
  if (before === -1 || (after !== -1 && after < before)) return false;
  paused.afterId = agenda[before - 1]?.id ?? null;
  return true;
}

/**
 * A queue entry, or the turn it became, as meetings were saved while a Point of
 * Order was the highest-priority type of entry.
 */
type LegacyEntry = Omit<QueueEntry, 'type'> & { type: QueueEntryType | 'point-of-order'; startTime?: string };

/**
 * Make points of order, in place, of any that were saved in the queue, or with
 * the floor, whose turn then ends. Each keeps its +1s, or goes on waiting for its
 * raiser to write it. Someone with several keeps only their first, as that is
 * all anyone can now have. Returns whether there were any, so the caller can
 * mark the meeting dirty and have the next sync write the result back.
 */
function takePointsOfOrderFromQueue(meeting: MeetingState): boolean {
  const { queue, current } = meeting;
  const isPointOfOrder = (entry: LegacyEntry | undefined) => entry?.type === 'point-of-order';
  const queued = queue.orderedIds.map((id): LegacyEntry => queue.entries[id]).filter(isPointOfOrder);
  const called: LegacyEntry | undefined = isPointOfOrder(current.speaker) ? current.speaker : undefined;
  if (!called && queued.length === 0) return false;

  const points = meeting.pointsOfOrder ?? [];
  for (const { id, userId, topic, pending, supporters, startTime } of called ? [called, ...queued] : queued) {
    if (points.some((point) => point.userId === userId)) continue;
    const raisedAt = startTime ?? new Date().toISOString();
    points.push({
      id,
      userId,
      reason: topic,
      raisedAt,
      ...(pending && { pending }),
      ...(supporters && { supporters }),
    });
  }
  setPointsOfOrder(meeting, points);

  queue.orderedIds = queue.orderedIds.filter((id) => !isPointOfOrder(queue.entries[id]));
  for (const { id } of queued) delete queue.entries[id];
  if (called) delete current.speaker;
  return true;
}

/**
 * Manages the in-memory map of active meetings and coordinates with
 * the persistent store for durability.
 *
 * All reads and mutations go through this class. The persistent store
 * is written to periodically (see `startPeriodicSync`) and on
 * significant events.
 */
/** How long (in ms) a meeting is retained after its most recent interaction. */
const MEETING_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

/**
 * The most user records a meeting's `users` map may hold before chair
 * actions that would record someone new — adding chairs or presenters, or
 * restoring queue entries on others' behalf — are refused. Joining is never
 * refused. Each record's fields are indexed by Firestore, so this also keeps
 * the meeting document well inside Firestore's 40,000 index entries.
 */
export const MAX_MEETING_USERS = 2_000;

/** Why an action that would take a meeting past `MAX_MEETING_USERS` is refused. */
export const TOO_MANY_PEOPLE_MESSAGE = `A meeting can involve at most ${MAX_MEETING_USERS.toLocaleString('en-US')} people`;

/** The most log entries a meeting keeps; later entries are dropped. */
export const MAX_LOG_ENTRIES = 15_000;

/**
 * How much a meeting's log may hold before later entries are dropped, in bytes
 * of UTF-8 JSON. A log is held in memory, and one entry can carry a copy of a
 * long queue, so `MAX_LOG_ENTRIES` alone would let a log outgrow the server.
 * This is dozens of times the log of a week's meeting.
 */
export const MAX_LOG_BYTES = 10 * 1024 * 1024;

/**
 * The serialised size beyond which a meeting refuses to grow (see
 * `isOverSizeBudget`). Firestore rejects documents over 1 MiB, and a single
 * inbound message (at most `MAX_SOCKET_MESSAGE_BYTES`) can take a meeting
 * past the budget before the next check, so the budget leaves room for one.
 * UTF-8 JSON overstates Firestore's own size measure, so this errs on the
 * safe side.
 */
export const MEETING_SIZE_BUDGET_BYTES = 800 * 1024;

/** Why a content-adding action was refused for a meeting over its size budget. */
export const MEETING_FULL_MESSAGE =
  'This meeting has reached its size limit. Delete agenda items, queue entries, or other content to make room.';

/**
 * A proposed addition to a meeting, for `MeetingManager.capacityError`.
 * Every field is optional; only the limits relevant to the fields given
 * are checked.
 */
export interface CapacityChange {
  /** Agenda entries (items or sessions) about to be added. */
  agendaEntries?: number;
  /** Queue entries about to be added. */
  queueEntries?: number;
  /**
   * The non-chair adding `queueEntries` for themselves, whose own entries
   * are also capped. Omitted for chairs, who add on others' behalf.
   */
  queueOwner?: UserKey;
  /** Users about to be recorded in the meeting's `users` map. */
  users?: User[];
  /** +1s about to be given (see `countSupporters`). */
  supporters?: number;
  /** Who is about to raise a point of order, chairs included. */
  pointOfOrderBy?: UserKey;
  /** Chairs about to be added. */
  chairs?: number;
}

/**
 * Outcome of `MeetingManager.nextAgendaItem`. See the method's doc for
 * the meaning of each variant.
 */
export type NextAgendaItemResult =
  | {
      kind: 'advanced';
      /** The item that is now current. */
      item: AgendaItem;
      /** The item this ended, with its duration and conclusion, or undefined if none was current. */
      finished: AgendaItem | undefined;
      /** The item added to come back to `finished` later, if that was asked for. */
      continuation?: AgendaItem;
      /** What was added to the log, for the caller to announce. */
      logged: LogEntry[];
    }
  | {
      kind: 'paused' | 'concluded';
      finished: AgendaItem | undefined;
      continuation?: AgendaItem;
      logged: LogEntry[];
    }
  | { kind: 'none' }
  | {
      kind: 'refused';
      /** Why the item chosen can't come next, or the continuation can't be added, for the chair who asked. */
      error: string;
    };

/** Where the continuation of an agenda item goes, and its estimate in minutes, if any (see `NextAgendaItemPayload`). */
type ContinuationRequest = NonNullable<NextAgendaItemPayload['continuation']>;

/** Outcome of `MeetingManager.editConclusion`. */
export type EditConclusionResult =
  | {
      ok: true;
      /** The item whose conclusion changed on the agenda, or undefined if only the log changed, or nothing did. */
      item: AgendaItem | undefined;
      /** What was added to the log, for the caller to announce. Empty if nothing changed. */
      logged: LogEntry[];
    }
  | {
      ok: false;
      /** Why not, for the chair who asked. */
      error: string;
    };

/** Outcome of `MeetingManager.nextSpeaker`. */
export interface NextSpeakerResult {
  /** Who now has the floor, or null if the queue was empty. */
  speaker: CurrentSpeaker | null;
  /** What was added to the log, for the caller to announce. */
  logged: LogEntry[];
}

/**
 * What a meeting's last Next Speaker changed, for a chair to undo (see
 * `MeetingManager.undoNextSpeaker`).
 */
interface SpeakerAdvance {
  /** The floor as it was: who was speaking, and on what topic. */
  before: Pick<CurrentContext, 'speaker' | 'topic'>;
  /**
   * The entry it called, or undefined if the queue was empty. It is as it left
   * the queue, except that edits to its topic since are made here too (see
   * `MeetingManager.editCalledEntry`).
   */
  entry: QueueEntry | undefined;
}

/** Outcome of `MeetingManager.undoNextSpeaker`. */
export type UndoNextSpeakerResult =
  | {
      ok: true;
      /** What was added to the log, for the caller to announce. */
      logged: LogEntry[];
    }
  | {
      ok: false;
      /** Why not, for the chair who asked. */
      error: string;
    };

/** How long (in ms) a meeting's log stays in memory after its last use. */
const LOG_IDLE_MS = 10 * 60 * 1000; // 10 minutes

/** A meeting's log as held in memory. */
interface MeetingLog {
  entries: LogEntry[];
  /** The total size of `entries`, as `MAX_LOG_BYTES` measures it. */
  bytes: number;
  /** How many connections have the meeting open, each of which may add to the log at any time. */
  holders: number;
  /** When the log was last needed, in ms since the epoch. */
  usedAt: number;
  /** How many of `entries` the store doesn't have: those still being saved, and those in `refused`. */
  unsaved: number;
  /** The entries that the store failed to save, for the next sync to save again. */
  refused: Set<LogEntry>;
}

/** A log just read from the store, or the empty one of a new meeting. */
function newMeetingLog(entries: LogEntry[] = []): MeetingLog {
  const bytes = entries.reduce((total, entry) => total + logEntryBytes(entry), 0);
  return { entries, bytes, holders: 0, usedAt: Date.now(), unsaved: 0, refused: new Set() };
}

/** A turn that gives `speaker` the floor at `startTime`, to add to the current topic group. */
function turnInDiscussion(speaker: CurrentSpeaker, startTime: string): TopicSpeaker {
  return {
    userId: speaker.userId,
    type: speaker.type,
    topic: speaker.topic,
    ...(speaker.eom ? { eom: true } : {}),
    ...(speaker.supporters ? { supporters: [...speaker.supporters] } : {}),
    startTime,
  };
}

/** A meeting's write to the store that is under way. */
interface MeetingSave {
  underWay: Promise<void>;
  /** The save to make after it, if one has been asked for, whose result every caller since then shares. */
  next?: Promise<void>;
}

/** The size of a log entry, as `MAX_LOG_BYTES` measures it. */
function logEntryBytes(entry: LogEntry): number {
  return Buffer.byteLength(JSON.stringify(entry));
}

export class MeetingManager {
  /** The canonical in-memory state for all active meetings. */
  private meetings = new Map<string, MeetingState>();

  /**
   * Per-meeting log entries in append order. Kept off `MeetingState` itself
   * so that the whole log isn't sent to everyone who joins — clients fetch
   * it from `GET /api/meetings/:id/log`, and are then sent each addition
   * (`log:appended`).
   *
   * Logs can be large, and most are of meetings that nobody has open, so a
   * log is here only while it is needed: from `loadLog` until it has been
   * idle for `LOG_IDLE_MS` (see `unloadIdleLogs`).
   */
  private logs = new Map<string, MeetingLog>();

  /**
   * The last Next Speaker of each meeting where it can still be undone. An
   * entry here always describes how the current turn began: anything else
   * that changes the speaker drops it. Kept in memory alone, at most one per
   * meeting, since storing it with the meeting would also broadcast it.
   */
  private speakerAdvances = new Map<string, SpeakerAdvance>();

  /** The logs being read from the store. */
  private logLoads = new Map<string, Promise<void>>();

  /** Tracks which meetings have unsaved changes. */
  private dirty = new Set<string>();

  /** The meetings being saved now, each at most once at a time (see `syncOne`). */
  private saves = new Map<string, MeetingSave>();

  /** The writes to the store that are under way (see `flush`). */
  private pendingWrites = new Set<Promise<void>>();

  /** Meetings whose log has reached `MAX_LOG_ENTRIES` or `MAX_LOG_BYTES` and been reported. */
  private fullLogsReported = new Set<string>();

  /**
   * Most recent periodic-sync wall-clock time (ISO) where the sweep
   * actually wrote ≥1 meeting. No-op sweeps (nothing dirty) do not
   * update this — operators want "Last success" to mean bytes hit the
   * store, not "the timer is alive".
   */
  private lastSyncSucceededAt: string | null = null;

  /** Most recent failed periodic-sync wall-clock time (ISO). */
  private lastSyncFailedAt: string | null = null;

  /** Message from the most recent sync failure (helps spot Firestore outages). */
  private lastSyncError: string | null = null;

  private store: MeetingStore;

  constructor(store: MeetingStore) {
    this.store = store;
  }

  /**
   * Restore meetings from the persistent store into memory, leaving their
   * logs to be read when needed. Called once on server startup.
   *
   * Rejects if the store can't be read, as a server that carried on would
   * tell everyone that their meetings don't exist. A single meeting that
   * can't be restored is skipped, and stays in the store as it is.
   */
  async restore(): Promise<void> {
    const meetings = await this.store.loadAll();
    const now = Date.now();
    const counts = { restored: 0, expired: 0 };
    for (const rawMeeting of meetings) {
      try {
        counts[await this.restoreMeeting(rawMeeting, now)]++;
      } catch (err) {
        logError('meeting_restore_failed', { meetingId: rawMeeting.id, error: serialiseError(err) });
      }
    }

    info('meetings_restored', {
      restored: this.meetings.size,
      expiredAtStartup: counts.expired,
    });
  }

  /** Restore one meeting, or remove it from the store if it has expired. */
  private async restoreMeeting(meeting: MeetingState, now: number): Promise<'restored' | 'expired'> {
    // The backfills below bring meetings saved by earlier versions up to
    // date. A meeting is saved again whenever it changes, and expires after
    // 90 days without changing, so each can go 90 days after it was first
    // deployed: all of them after 2027-04-30.

    // Backfill `operational.lastActivityTime` for meetings persisted
    // before the field existed, from the connection time that used to
    // drive expiry, so their retention deadline carries over unchanged.
    // Done before the expiry check, which reads it.
    if (!meeting.operational.lastActivityTime) {
      meeting.operational.lastActivityTime = meeting.operational.lastConnectionTime || meeting.createdAt;
    }
    if (this.isExpired(meeting, now)) {
      await this.store.remove(meeting.id);
      return 'expired';
    }

    // Convert agenda items persisted with whole-minute `duration`s
    // (before items stored `durationMs`), writing the result back.
    if (upgradeAgendaDurations(meeting)) this.markDirty(meeting.id);
    if (stripServerOnlyUserFields(meeting)) this.markDirty(meeting.id);
    if (takePointsOfOrderFromQueue(meeting)) this.markDirty(meeting.id);
    // Title meetings persisted before titles existed with their ID, as
    // `create` titles a new meeting created without one.
    if (!meeting.title) {
      meeting.title = meeting.id;
      this.markDirty(meeting.id);
    }
    if (restorePlace(meeting)) this.markDirty(meeting.id);
    // Nobody is connected yet, whoever was when the meeting was saved.
    for (const writing of [
      ...Object.values(meeting.queue.entries),
      meeting.current.speaker,
      ...(meeting.pointsOfOrder ?? []),
    ]) {
      if (writing) markConnected(writing, writing.userId, false);
    }
    this.meetings.set(meeting.id, meeting);
    // Rebuild the known-users cache from the persisted participants, so a
    // user referenced in any restored meeting resolves to a real name +
    // avatar after a restart — without needing a provider lookup (which
    // Google can't do). The only post-restart gap is users who logged in
    // but never joined a meeting; they re-populate on their next request.
    for (const user of Object.values(meeting.users)) recordUser(user);

    return 'restored';
  }

  /**
   * Create a new meeting with the given chairs and, optionally, a title.
   * Without one, or with an empty one, the meeting is titled with its ID.
   */
  create(chairs: User[], title?: string): MeetingState {
    const id = generateMeetingId((candidate) => this.meetings.has(candidate));

    const users: Record<string, User> = {};
    const chairIds = chairs.map((c) => {
      const key = userKey(c);
      users[key] = toPlainUser(c);
      // The meeting object doesn't exist yet, so this bypasses `ensureUser`;
      // record the chair in the known-users cache directly to match it.
      recordUser(c);
      return key;
    });

    const now = new Date().toISOString();
    const meeting: MeetingState = {
      id,
      createdAt: now,
      participantIds: [],
      users,
      chairIds,
      title: title || id,
      agenda: [],
      queue: {
        entries: {},
        orderedIds: [],
        closed: true,
      },
      current: {
        topicSpeakers: [],
      },
      operational: {
        // Empty-string sentinel means "no one has ever connected"; the
        // admin meetings list renders this as "never". The field gets
        // stamped with a real ISO timestamp the first time a socket
        // connects.
        lastConnectionTime: '',
        // Creating the meeting is its first interaction, so the retention
        // clock starts now.
        lastActivityTime: now,
        maxConcurrent: 0,
        // Versioning starts at 0; the first state-mutation broadcast bumps
        // to 1 before emitting. Clients use this counter to detect missed
        // deltas (gap → request `state:resync`).
        version: 0,
      },
    };

    this.meetings.set(id, meeting);
    this.logs.set(id, newMeetingLog());
    this.markDirty(id);
    return meeting;
  }

  /**
   * Increment a meeting's `operational.version` and return the new value.
   * Called by every server-side delta or full-state broadcast immediately
   * before emitting, so each emit carries a strictly increasing version.
   * Returns null if the meeting doesn't exist.
   */
  bumpVersion(id: string): number | null {
    const meeting = this.meetings.get(id);
    if (!meeting) return null;
    meeting.operational.version += 1;
    this.markDirty(id);
    return meeting.operational.version;
  }

  /** Get a meeting by ID, or undefined if it doesn't exist. */
  get(id: string): MeetingState | undefined {
    return this.meetings.get(id);
  }

  /** Look up the current agenda item for a meeting, or undefined if none is set. */
  getCurrentAgendaItem(meetingId: string): AgendaItem | undefined {
    const meeting = this.meetings.get(meetingId);
    return meeting && currentAgendaItem(meeting);
  }

  /** List all active meetings. Used by the admin dashboard. */
  listAll(): MeetingState[] {
    return [...this.meetings.values()];
  }

  /** Check whether a meeting exists. */
  has(id: string): boolean {
    return this.meetings.has(id);
  }

  /** Remove a meeting from memory and the persistent store. */
  async remove(id: string): Promise<void> {
    this.meetings.delete(id);
    this.logs.delete(id);
    this.speakerAdvances.delete(id);
    this.dirty.delete(id);
    this.fullLogsReported.delete(id);
    // A save that finished after this would put the meeting back.
    await this.saves.get(id)?.underWay.catch(() => {});
    await this.store.remove(id);
  }

  /**
   * Soft-delete a meeting: stamps `deletedAt` and persists the change
   * straight away. The meeting stays in memory and in the store so
   * admins can still see it and restore it; the normal 90-day expiry
   * sweep keyed on `operational.lastActivityTime` eventually
   * hard-deletes it via `remove`.
   *
   * Returns true on success; false when the meeting doesn't exist or
   * was already soft-deleted (no-op rather than a stamp refresh, so
   * `deletedAt` reflects the *first* deletion). Throws, leaving the
   * meeting as it was, if the change can't be saved.
   */
  async softDelete(id: string): Promise<boolean> {
    const meeting = this.meetings.get(id);
    if (!meeting || meeting.deletedAt !== undefined) return false;
    await this.saveDeletedAt(meeting, new Date().toISOString());
    return true;
  }

  /**
   * Clear a meeting's `deletedAt` flag, returning it to the live set.
   * Named `undelete` rather than `restore` to avoid colliding with the
   * existing zero-arg `restore()` used at server startup to rehydrate
   * the manager from the persistent store. Returns true on success;
   * false when the meeting doesn't exist or isn't currently soft-deleted.
   * Throws, leaving the meeting as it was, if the change can't be saved.
   */
  async undelete(id: string): Promise<boolean> {
    const meeting = this.meetings.get(id);
    if (!meeting || meeting.deletedAt === undefined) return false;
    await this.saveDeletedAt(meeting, undefined);
    return true;
  }

  /**
   * Change a meeting's `deletedAt`, and save it now rather than waiting for
   * the periodic sweep. If that fails, the change is taken back, so that
   * whoever asked for it, who is told that it failed, can ask again.
   */
  private async saveDeletedAt(meeting: MeetingState, deletedAt: string | undefined): Promise<void> {
    const change = (to: string | undefined) => {
      if (to === undefined) delete meeting.deletedAt;
      else meeting.deletedAt = to;
      this.markDirty(meeting.id);
    };
    const before = meeting.deletedAt;
    change(deletedAt);
    try {
      await this.syncOne(meeting.id);
    } catch (err) {
      change(before);
      throw err;
    }
  }

  /** Check whether a meeting has been soft-deleted. */
  isDeleted(id: string): boolean {
    return this.meetings.get(id)?.deletedAt !== undefined;
  }

  // -- Log accessors --

  /**
   * Append a log entry to a meeting's log. Assigns a stable id, stores
   * the entry in memory, and starts persisting it to the store. Returns the
   * stored entry (with its assigned id), for callers to send to clients.
   *
   * The persisted write starts immediately rather than via the dirty
   * flag — log entries are independent appends, not part of the meeting
   * state document, so there's no batching benefit and pushing through
   * straight away gives Firestore a chance to record them before the
   * next process restart. Persistence errors are logged but don't fail
   * the in-memory append: a brief Firestore outage shouldn't break the
   * user-facing flow, mirroring how `sync` swallows write failures. The next
   * sync tries again.
   *
   * Deliberately synchronous, so that a caller can't wait for the write.
   * Logging is 1 step of a larger change, such as advancing the agenda, and
   * another message handled during a wait there would find the change half
   * made.
   *
   * Once a meeting's log holds `MAX_LOG_ENTRIES` or `MAX_LOG_BYTES`, further
   * entries are dropped (returning null, as for a missing meeting) and a
   * warning is logged once.
   *
   * The log must be loaded (see `loadLog`).
   */
  appendLog(meetingId: string, entry: LogEntryInput): LogEntry | null {
    const log = this.loadedLog(meetingId);
    if (!log) return null;
    if (log.entries.length >= MAX_LOG_ENTRIES || log.bytes >= MAX_LOG_BYTES) {
      if (!this.fullLogsReported.has(meetingId)) {
        this.fullLogsReported.add(meetingId);
        warning('meeting_log_full', { meetingId, entries: log.entries.length, bytes: log.bytes });
      }
      return null;
    }
    const stored = { ...entry, id: randomUUID() } as LogEntry;
    log.entries.push(stored);
    log.bytes += logEntryBytes(stored);
    log.usedAt = Date.now();
    log.unsaved++;
    this.saveLogEntry(meetingId, log, stored).catch((err) => {
      logError('log_append_failed', {
        meetingId,
        entryId: stored.id,
        error: serialiseError(err),
      });
    });
    return stored;
  }

  /** Save an entry of a meeting's log, noting whether the store refused it. */
  private async saveLogEntry(meetingId: string, log: MeetingLog, entry: LogEntry): Promise<void> {
    try {
      await this.tracked(this.store.appendLog(meetingId, entry));
      log.unsaved--;
    } catch (err) {
      log.refused.add(entry);
      throw err;
    }
  }

  /**
   * Save the entries of a meeting's log that the store refused, oldest first.
   * The first it refuses again is the last it is asked for, as in an outage it
   * would refuse them all.
   */
  private async saveRefusedEntries(meetingId: string, log: MeetingLog): Promise<void> {
    const entries = log.entries.filter((entry) => log.refused.has(entry));
    // Taken from the log first, so that no other sync saves them as well.
    log.refused.clear();
    for (const [i, entry] of entries.entries()) {
      // The meeting has been removed, along with what the store had of its log.
      if (this.logs.get(meetingId) !== log) return;
      try {
        await this.saveLogEntry(meetingId, log, entry);
      } catch (err) {
        for (const unsaved of entries.slice(i)) log.refused.add(unsaved);
        throw err;
      }
    }
  }

  /** Add to a meeting's log as `appendLog` does, returning whatever was added: nothing, once the log is full. */
  private log(meetingId: string, entry: LogEntryInput): LogEntry[] {
    const stored = this.appendLog(meetingId, entry);
    return stored ? [stored] : [];
  }

  /** Return the full log for a meeting in append order. It must be loaded (see `loadLog`). */
  getLog(meetingId: string): LogEntry[] {
    return this.loadedLog(meetingId)?.entries ?? [];
  }

  /**
   * Read a meeting's log into memory, unless it is there already. Await this
   * before reading or adding to the log, as both are synchronous. Rejects if
   * the log can't be read.
   */
  async loadLog(meetingId: string): Promise<void> {
    if (!this.meetings.has(meetingId)) return;
    const log = this.logs.get(meetingId);
    if (log) {
      log.usedAt = Date.now();
      return;
    }
    let load = this.logLoads.get(meetingId);
    if (!load) {
      load = this.readLog(meetingId).finally(() => this.logLoads.delete(meetingId));
      this.logLoads.set(meetingId, load);
    }
    return load;
  }

  private async readLog(meetingId: string): Promise<void> {
    const entries = await this.store.loadLog(meetingId);
    if (!this.meetings.has(meetingId)) return;
    this.logs.set(meetingId, newMeetingLog(entries));
  }

  /** Whether a meeting's log is in memory, so that it can be read and added to. */
  isLogLoaded(meetingId: string): boolean {
    return this.logs.has(meetingId);
  }

  /** A meeting's log, which it is a mistake in the code to ask for before it is loaded. */
  private loadedLog(meetingId: string): MeetingLog | undefined {
    const log = this.logs.get(meetingId);
    if (!log && this.meetings.has(meetingId)) logError('log_not_loaded', { meetingId });
    return log;
  }

  /** Keep a meeting's log, which must be loaded, in memory until a matching `releaseLog`. */
  holdLog(meetingId: string): void {
    const log = this.loadedLog(meetingId);
    if (log) log.holders++;
  }

  /** End one `holdLog`. */
  releaseLog(meetingId: string): void {
    const log = this.logs.get(meetingId);
    if (!log) return;
    log.holders--;
    log.usedAt = Date.now();
  }

  /**
   * Forget the logs that nobody has needed for `LOG_IDLE_MS`. One with a
   * change that isn't in the store is kept, as reading it back would lose the
   * change.
   */
  unloadIdleLogs(): void {
    const idleSince = Date.now() - LOG_IDLE_MS;
    for (const [id, log] of this.logs) {
      if (log.holders === 0 && log.unsaved === 0 && log.usedAt <= idleSince) this.logs.delete(id);
    }
  }

  /**
   * Return the slice of the log strictly after the entry with id
   * `sinceId`, which is empty if that is the most recent entry. If
   * `sinceId` is undefined, returns the full log. If the log has no such
   * entry, returns undefined: it was lost when the server stopped before
   * saving it.
   */
  getLogSince(meetingId: string, sinceId: string | undefined): LogEntry[] | undefined {
    const log = this.getLog(meetingId);
    if (sinceId === undefined) return log.slice();
    const index = log.findIndex((entry) => entry.id === sinceId);
    return index === -1 ? undefined : log.slice(index + 1);
  }

  /**
   * Record that someone has just interacted with a meeting, restarting its
   * 90-day retention clock (`operational.lastActivityTime`). An interaction
   * is any change the server accepts: every versioned delta (via
   * `emitDelta`), filing, withdrawing, or dismissing a poll request, and
   * importing an agenda. Connecting to, viewing, or leaving a meeting deliberately
   * doesn't count, so a meeting nobody uses expires even if people still
   * open it.
   */
  recordActivity(id: string): void {
    const meeting = this.meetings.get(id);
    if (!meeting) return;
    meeting.operational.lastActivityTime = new Date().toISOString();
    this.markDirty(id);
  }

  /** Mark a meeting as having unsaved changes. */
  markDirty(id: string): void {
    this.dirty.add(id);
  }

  // -- Limits --

  /**
   * Why `change` would take a meeting past one of its count limits, as a
   * user-facing message, or null if it wouldn't (or the meeting doesn't
   * exist). Callers check this before mutating, alongside their authority
   * checks: socket handlers for single additions, and the import and
   * restore paths for bulk ones, which are accepted or refused whole.
   */
  capacityError(meetingId: string, change: CapacityChange): string | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;

    const { agendaEntries = 0, queueEntries = 0, chairs = 0 } = change;
    if (chairs > 0 && meeting.chairIds.length + chairs > MAX_CHAIRS) {
      return `A meeting can have at most ${MAX_CHAIRS} chairs`;
    }
    if (agendaEntries > 0 && meeting.agenda.length + agendaEntries > MAX_AGENDA_ENTRIES) {
      return `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries`;
    }
    if (queueEntries > 0) {
      const queueFull = queueCapacityReason(meeting.queue, queueEntries, change.queueOwner);
      if (queueFull) return queueFull;
    }
    if (change.users && change.users.length > 0) {
      const newcomers = new Set(change.users.map(userKey).filter((key) => !(key in meeting.users)));
      if (Object.keys(meeting.users).length + newcomers.size > MAX_MEETING_USERS) {
        return TOO_MANY_PEOPLE_MESSAGE;
      }
    }
    const { supporters = 0 } = change;
    if (supporters > 0 && countSupporters(meeting) + supporters > MAX_SUPPORTERS) {
      return `A meeting can hold at most ${MAX_SUPPORTERS.toLocaleString('en-US')} +1s at a time`;
    }
    if (change.pointOfOrderBy !== undefined) {
      return pointOfOrderBlockReason(meeting, change.pointOfOrderBy) ?? null;
    }
    return null;
  }

  /**
   * The meeting's size as UTF-8 JSON, which approximates (and slightly
   * overstates) the size of its stored Firestore document. 0 for an
   * unknown meeting.
   */
  serializedSize(meetingId: string): number {
    const meeting = this.meetings.get(meetingId);
    return meeting ? Buffer.byteLength(JSON.stringify(meeting)) : 0;
  }

  /**
   * Whether a meeting has outgrown `MEETING_SIZE_BUDGET_BYTES`, or would
   * once `additionalBytes` more were added. Actions that add content check
   * this first and are refused while it holds; deletions and advances are
   * not, so an oversized meeting can always be cleaned up. Computed on
   * demand rather than cached: only content-adding actions, which are
   * rate-limited, pay for it, and there is no cache to go stale.
   */
  isOverSizeBudget(meetingId: string, additionalBytes = 0): boolean {
    return this.serializedSize(meetingId) + additionalBytes > MEETING_SIZE_BUDGET_BYTES;
  }

  /**
   * Check whether a user is a chair for a given meeting.
   * Returns false if the meeting doesn't exist.
   */
  isChair(meetingId: string, user: User): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;
    return meeting.chairIds.includes(userKey(user));
  }

  // -- Chair management --

  /** Make a user a chair. Returns false if they are one already, or the meeting doesn't exist. */
  addChair(meetingId: string, user: User): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting || meeting.chairIds.includes(userKey(user))) return false;

    meeting.chairIds.push(ensureUser(meeting, user));
    this.markDirty(meetingId);
    return true;
  }

  /**
   * Stop a user being a chair. Returns false if they aren't one, or the
   * meeting doesn't exist. It may leave no chairs, which only an admin does.
   */
  removeChair(meetingId: string, key: UserKey): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting || !meeting.chairIds.includes(key)) return false;

    meeting.chairIds = meeting.chairIds.filter((id) => id !== key);
    this.markDirty(meetingId);
    return true;
  }

  // -- Agenda mutations --

  /**
   * Add a new agenda item. `presenters` may be empty; duplicate keys are
   * de-duplicated preserving first-occurrence order. `afterId` places the
   * item as `insertAgendaEntry` describes. Returns the created item, or
   * null if the meeting doesn't exist or `afterId` names no entry, in
   * which case nothing changes.
   *
   * Auto-activates the item (sets it as the current agenda item,
   * mirroring `nextAgendaItem`'s `advanced` branch) when the meeting is in
   * the past-final state — i.e. the chair has advanced past the last item
   * (`current.startedAt` is set, `current.agendaItemId` is undefined) —
   * and no agenda item follows it. An item inserted before others stays
   * inactive, since activating it would turn every item after it, all
   * already discussed, into upcoming ones. Nor does one added while the
   * meeting is paused start, as a chair has yet to resume it. Callers can
   * detect auto-activation by comparing `meeting.current.agendaItemId`
   * against the returned item id.
   *
   * `durationMinutes` is the item's estimate in minutes, stored as
   * `durationMs`. It is a whole number for anything a chair enters; only a
   * file import passes a fraction, carrying a previously completed item's
   * exact duration from an export. Rounding to the nearest millisecond
   * recovers that exported value exactly.
   */
  addAgendaItem(
    meetingId: string,
    name: string,
    presenters: User[],
    durationMinutes?: number,
    afterId?: string | null,
  ): AgendaItem | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;
    // Checked before `ensureUser` records the presenters, so a refused
    // add leaves the meeting untouched.
    if (!canInsertAfter(meeting, afterId)) return null;

    const presenterIds = dedupeKeys(presenters.map((p) => ensureUser(meeting, p)));

    const item: AgendaItem = {
      kind: 'item',
      id: randomUUID(),
      name,
      presenterIds,
      durationMs: durationMinutes === undefined ? undefined : Math.round(durationMinutes * MS_PER_MINUTE),
    };

    const index = insertAgendaEntry(meeting, item, afterId);

    // Past-final auto-activation: if the meeting has concluded, adding an
    // agenda item after every other one immediately makes it the current item
    // so the chair doesn't have to click an advance button afterwards.
    if (meetingConcluded(meeting.current) && !meeting.agenda.slice(index + 1).some(isAgendaItem)) {
      const now = new Date().toISOString();
      this.activateAgendaItem(meeting, item, now);
    }

    this.markDirty(meetingId);
    return item;
  }

  /**
   * Edit an existing agenda item. Only the provided fields are updated;
   * omitted fields are left unchanged. `durationMinutes` is in whole
   * minutes, as for `addAgendaItem`; pass `durationMinutes: null` to clear
   * the duration. Pass `presenters: []` to clear the presenter list.
   * Returns true if the item was found and updated.
   */
  editAgendaItem(
    meetingId: string,
    itemId: string,
    updates: { name?: string; presenters?: User[]; durationMinutes?: number | null },
  ): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    // Guard on `isAgendaItem` so a session id with the same-shape edit
    // payload can't accidentally mutate a session header here.
    const item = meeting.agenda.find((e): e is AgendaItem => isAgendaItem(e) && e.id === itemId);
    if (!item) return false;

    if (updates.presenters !== undefined) {
      item.presenterIds = dedupeKeys(updates.presenters.map((p) => ensureUser(meeting, p)));
    }
    if (updates.name !== undefined) item.name = updates.name;
    if (updates.durationMinutes === null) {
      item.durationMs = undefined;
    } else if (updates.durationMinutes !== undefined) {
      item.durationMs = updates.durationMinutes * MS_PER_MINUTE;
    }

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Replace the queue saved with an agenda item (see `AgendaItem.savedQueue`),
   * each entry's topic as typed. They are kept in the order that the queue
   * would put them in, which is by type, and otherwise as given. An entry that
   * was saved before, with the same author, type, and topic, keeps its +1s,
   * which agreed with those words.
   *
   * Returns the item, or null, changing nothing, if there is no such item, or it
   * is the current one, whose queue is the meeting's.
   */
  setSavedQueue(
    meetingId: string,
    itemId: string,
    entries: readonly { type: QueueEntryType; topic: string; user: User }[],
  ): AgendaItem | null {
    const meeting = this.meetings.get(meetingId);
    const item = meeting?.agenda.filter(isAgendaItem).find(({ id }) => id === itemId);
    if (!meeting || !item || item.id === meeting.current.agendaItemId) return null;

    // Each passes on its +1s once, so that repeating an entry can't multiply them.
    const before = [...(item.savedQueue ?? [])];
    const saved = entries
      .map(({ type, topic, user }) => {
        const entry = entryFrom(type, topic, ensureUser(meeting, user));
        const index = before.findIndex((old) => isSameStatement(old, entry));
        return index === -1 ? entry : before.splice(index, 1)[0];
      })
      .sort((a, b) => QUEUE_ENTRY_PRIORITY[a.type] - QUEUE_ENTRY_PRIORITY[b.type]);
    if (saved.length > 0) item.savedQueue = saved;
    else delete item.savedQueue;

    this.markDirty(meetingId);
    return item;
  }

  /**
   * Delete an agenda item by ID from a meeting. One that the meeting is paused
   * after can go, and the meeting stays at the same place (see `placeWithout`).
   * Returns true if the item was found and removed. Returns false if the
   * item is the meeting's current agenda item — the chair must advance off
   * it (Next Agenda Item) before it can be deleted.
   */
  deleteAgendaItem(meetingId: string, itemId: string): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    // Refuse to delete the current agenda item — discussion is in progress.
    if (meeting.current.agendaItemId === itemId) return false;

    // Only agenda items — session headers are deleted via `deleteSession`.
    const index = meeting.agenda.findIndex((entry) => isAgendaItem(entry) && entry.id === itemId);
    if (index === -1) return false;

    meeting.current = placeWithout(meeting.agenda, meeting.current, itemId);
    meeting.agenda.splice(index, 1);

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Reorder an agenda entry (item or session) by moving it after another
   * entry. Items and sessions share the same id-space and are reordered
   * through the same protocol — dnd-kit uses a single sortable context
   * for both.
   *
   * Uses entry UUIDs rather than indices to avoid race conditions when
   * two chairs reorder simultaneously. If `afterId` is null, the entry
   * is moved to the beginning of the agenda.
   *
   * A paused meeting stays at the same place in the agenda, even if the entry
   * that it paused after is the one that moves (see `placeOnceMoved`).
   *
   * Returns true if the reorder was valid and applied.
   */
  reorderAgendaItem(meetingId: string, itemId: string, afterId: string | null): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    const itemIndex = meeting.agenda.findIndex((e) => e.id === itemId);
    if (itemIndex === -1) return false;

    const others = meeting.agenda.filter((e) => e.id !== itemId);
    const afterIndex = others.findIndex((e) => e.id === afterId);
    if (afterId !== null && afterIndex === -1) return false;

    // Just after that entry, or first of all.
    const newIndex = afterIndex + 1;
    meeting.current = placeOnceMoved(meeting.agenda, meeting.current, itemIndex, newIndex);
    meeting.agenda.splice(newIndex, 0, ...meeting.agenda.splice(itemIndex, 1));

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Rename the meeting. An empty title resets it to the meeting's ID.
   * Returns the title as stored, or null if the meeting doesn't exist.
   */
  setTitle(meetingId: string, value: string): string | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;
    meeting.title = value || meetingId;
    this.markDirty(meetingId);
    return meeting.title;
  }

  /**
   * Set the agenda prologue — free-form chair-authored markdown shown
   * above the agenda. Pass `undefined` (or the caller already normalised
   * empty/whitespace to undefined) to clear the section. Returns false
   * if the meeting doesn't exist.
   */
  setPrologue(meetingId: string, value: string | undefined): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;
    if (value === undefined) {
      delete meeting.prologue;
    } else {
      meeting.prologue = value;
    }
    this.markDirty(meetingId);
    return true;
  }

  /** Set the agenda epilogue. Same shape as `setPrologue`. */
  setEpilogue(meetingId: string, value: string | undefined): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;
    if (value === undefined) {
      delete meeting.epilogue;
    } else {
      meeting.epilogue = value;
    }
    this.markDirty(meetingId);
    return true;
  }

  // -- Session mutations --

  /**
   * Add a new session header to the agenda, placed as
   * `insertAgendaEntry` describes. Returns the created session, or null
   * if the meeting doesn't exist or `afterId` names no entry.
   */
  addSession(meetingId: string, name: string, capacity: number, afterId?: string | null): Session | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;
    if (!canInsertAfter(meeting, afterId)) return null;

    const session: Session = {
      kind: 'session',
      id: randomUUID(),
      name,
      capacity,
    };

    insertAgendaEntry(meeting, session, afterId);
    this.markDirty(meetingId);
    return session;
  }

  /**
   * Edit an existing session header. Only the provided fields are updated.
   * Returns true if the session was found and updated.
   */
  editSession(meetingId: string, sessionId: string, updates: { name?: string; capacity?: number }): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    const session = meeting.agenda.find((e): e is Session => !isAgendaItem(e) && e.id === sessionId);
    if (!session) return false;

    if (updates.name !== undefined) session.name = updates.name;
    if (updates.capacity !== undefined) session.capacity = updates.capacity;

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Delete a session header by ID. Does not delete any agenda items that
   * were visually contained within it — containment is a purely client-side
   * display concern, so the items' positions in the list are unaffected.
   * Returns true if the session was found and removed.
   */
  deleteSession(meetingId: string, sessionId: string): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    const index = meeting.agenda.findIndex((e) => !isAgendaItem(e) && e.id === sessionId);
    if (index === -1) return false;

    meeting.current = placeWithout(meeting.agenda, meeting.current, sessionId);
    meeting.agenda.splice(index, 1);
    this.markDirty(meetingId);
    return true;
  }

  // -- Meeting flow mutations --

  /**
   * Mutate `meeting.current` and `meeting.queue` to make `item` the new
   * current agenda item. Shared between manual advancement
   * (`nextAgendaItem`) and the past-final auto-activation path in
   * `addAgendaItem` so both produce identical state transitions.
   *
   * Preserves `meeting.current.startedAt` if already set; stamps it
   * with `now` otherwise (i.e. the very first advance starts the
   * meeting clock).
   */
  private activateAgendaItem(meeting: MeetingState, item: AgendaItem, now: string): void {
    this.forgetSpeakerAdvance(meeting.id);

    // When the item has at least one presenter, the first presenter becomes
    // the current speaker and seeds the topic-speakers list. No synthesised
    // queue entry: the CurrentSpeaker struct is the sole representation of
    // this turn. Any co-presenters are not auto-queued — they can self-add.
    // When the item has no presenters, the floor is left open: speaker is
    // undefined and topicSpeakers is empty until someone enters the queue.
    const firstPresenterId = item.presenterIds[0];
    const speaker: CurrentSpeaker | undefined =
      firstPresenterId !== undefined
        ? {
            id: randomUUID(),
            type: 'topic',
            topic: introductionTopic(item.name),
            userId: firstPresenterId,
            source: 'agenda',
            startTime: now,
          }
        : undefined;

    const topicSpeakers: TopicSpeaker[] =
      firstPresenterId !== undefined
        ? [
            {
              userId: firstPresenterId,
              type: 'topic',
              topic: introductionTopic(item.name),
              startTime: now,
            },
          ]
        : [];

    meeting.current = {
      agendaItemId: item.id,
      agendaItemStartTime: now,
      // First-ever advance stamps the meeting start. Idempotent on
      // subsequent advances so it survives the past-final transition.
      startedAt: meeting.current.startedAt ?? now,
      speaker,
      // Topic is cleared on agenda advance — "reply" isn't available until
      // someone actually introduces a topic via the queue.
      topic: undefined,
      topicSpeakers,
    };

    // The queue is re-opened, with what was saved for the item in place of what
    // was about the one before. The saved copy goes, so that it can't come back
    // again if the item does. Mirrored by the client reducer's
    // `agenda:advanced` case.
    meeting.queue = queueOf(item.savedQueue ?? []);
    delete item.savedQueue;
  }

  /**
   * Advance the agenda as `chairId`, ending the current item with
   * `conclusion`, if given, and logging what ended and began. A blank
   * conclusion clears any the item had, and undefined leaves it. A running
   * poll was about the item that is ending, so it ends with it. Four
   * possible outcomes:
   * - `advanced`: stepped forward (including starting the meeting on
   *   the first item). `meeting.current` is mutated to point at the
   *   new item; `startedAt` is stamped on first advance. This is also
   *   how a paused meeting resumes.
   * - `paused`: was on the last item of a session, with more to come in a
   *   later one. No item is current until the next advance, so no clock runs
   *   through the break. `current` and the queue are reset as for
   *   `concluded`, but for `current.paused`, the meeting's place. This isn't
   *   logged: the log shows when each item ran.
   * - `concluded`: was on the last item and there is no further item;
   *   transitions the meeting into the past-final state by clearing
   *   `current.agendaItemId`/`agendaItemStartTime`/`speaker`/`topic`
   *   while preserving `startedAt`. Queue is reset. The chair can now
   *   add a new agenda item (which auto-activates via `addAgendaItem`).
   *   A paused meeting concludes too, if nothing is left to resume with.
   * - `none`: nothing to advance to (empty agenda, or agenda is all
   *   session headers, or meeting already past-final).
   *
   * `continuation` asks for an item to come back to the current one later, with
   * its presenters and what is left of its queue. If that can't be added, there
   * is a fifth outcome, `refused`, and nothing changes, as ending the item
   * would lose the queue that the chair asked to keep.
   *
   * `nextItemId` is the item to come next, in place of whichever does by the
   * agenda. It moves to just after the current one, so it prolongs a session
   * that would have ended, rather than waiting for the meeting to resume. The
   * step is likewise `refused` if that item isn't still to come.
   *
   * The log must be loaded (see `loadLog`).
   */
  nextAgendaItem(
    meetingId: string,
    chairId: UserKey,
    conclusion?: string,
    continuation?: ContinuationRequest,
    nextItemId?: string,
  ): NextAgendaItemResult {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return { kind: 'none' };

    const finished = currentAgendaItem(meeting);
    let added: AgendaItem | undefined;
    if (finished) {
      // Everything that can be refused is checked before anything changes.
      if (nextItemId !== undefined && !itemsToCome(meeting).some((item) => item.id === nextItemId)) {
        return { kind: 'refused', error: 'The agenda has just changed. Check what comes next, and try again.' };
      }
      const error = continuation ? this.continuationError(meeting, finished, continuation) : null;
      if (error !== null) return { kind: 'refused', error };

      // Before the continuation, which may go just after this item. Mirrored by
      // the client reducer's `agenda:advanced` case.
      if (nextItemId !== undefined) this.reorderAgendaItem(meetingId, nextItemId, finished.id);
      // Before working out what comes next, as it may be what comes next: it
      // is then the last item of the meeting that isn't the last any more.
      if (continuation) added = this.addContinuation(meeting, finished, continuation);
    }

    const nextItem = nextAgendaItem(meeting);
    if (!nextItem && meeting.current.agendaItemId === undefined && !meeting.current.paused) return { kind: 'none' };

    const pauses = endsSession(meeting);
    const now = new Date().toISOString();
    const logged: LogEntry[] = [];
    // Before the item's end is logged, as whatever comes after that isn't the
    // item's. Mirrored by the client reducer's `agenda:advanced` case.
    logged.push(...this.endPoll(meeting, chairId, now));
    if (finished) logged.push(...this.finishAgendaItem(meeting, finished, chairId, now, conclusion));

    if (!nextItem || pauses) {
      // Nothing starts: the meeting pauses at the end of the session, or
      // transitions to past-final.
      this.forgetSpeakerAdvance(meetingId);
      meeting.current = {
        topicSpeakers: [],
        startedAt: meeting.current.startedAt,
        ...(pauses && finished ? { paused: { afterId: finished.id, since: now } } : {}),
      };
      meeting.queue = queueOf([]);
      // Pending poll requests were about the item just concluded.
      delete meeting.pollRequests;
      this.markDirty(meetingId);
      return { kind: pauses ? 'paused' : 'concluded', finished, continuation: added, logged };
    }

    if (meeting.current.startedAt === undefined) {
      logged.push(...this.log(meetingId, { type: 'meeting-started', timestamp: now, chairId }));
    }
    this.activateAgendaItem(meeting, nextItem, now);
    logged.push(...this.log(meetingId, agendaItemStarted(nextItem, chairId, now)));
    // Pending poll requests are temperature checks on the outgoing item;
    // they don't carry over. Mirrored by the client reducer's
    // `agenda:advanced` case (see `applyDelta`). Deliberately *not* done
    // in `activateAgendaItem` — the past-final auto-activation path
    // (`agenda:added`) leaves requests alone, and the reducer matches.
    delete meeting.pollRequests;

    this.markDirty(meetingId);
    return { kind: 'advanced', item: nextItem, finished, continuation: added, logged };
  }

  /** Why a continuation of `item` can't be added where `afterId` says, as a user-facing message, or null if it can. */
  private continuationError(meeting: MeetingState, item: AgendaItem, { afterId }: ContinuationRequest): string | null {
    const full = this.capacityError(meeting.id, { agendaEntries: 1 }) ?? continuationNameError(item.name);
    if (full) return full;
    // Another chair may have deleted what it was to follow, or moved it to before
    // the item that is ending, where the meeting would never come to it.
    return meeting.agenda.findIndex((entry) => entry.id === afterId) < passedEntries(meeting)
      ? 'The agenda has just changed. Check where the continuation will go, and try again.'
      : null;
  }

  /** Add an item to the agenda for coming back to `item`, the current one, and save what is left of the queue with it. */
  private addContinuation(
    meeting: MeetingState,
    item: AgendaItem,
    { afterId, duration }: ContinuationRequest,
  ): AgendaItem {
    const savedQueue = savedEntries(meeting.queue);
    const continuation: AgendaItem = {
      kind: 'item',
      id: randomUUID(),
      name: continuationName(item.name),
      presenterIds: [...item.presenterIds],
      ...(duration !== undefined ? { durationMs: duration * MS_PER_MINUTE } : {}),
      ...(savedQueue.length > 0 ? { savedQueue } : {}),
    };
    insertAgendaEntry(meeting, continuation, afterId);
    return continuation;
  }

  /**
   * End `item`, the current agenda item: give it the time it took and the
   * chair's conclusion, and log the topic being discussed and then the item.
   */
  private finishAgendaItem(
    meeting: MeetingState,
    item: AgendaItem,
    chairId: UserKey,
    now: string,
    conclusion: string | undefined,
  ): LogEntry[] {
    const startTime = meeting.current.agendaItemStartTime;
    if (startTime === undefined) return [];
    const logged = this.logTopicGroup(meeting, chairId, now);

    // The item's estimate gives way to the time it took, unrounded, as
    // clients add up finished items for the session totals, and rounding
    // each one would accumulate into an overflow that isn't there.
    item.durationMs = Date.parse(now) - Date.parse(startTime);
    if (conclusion !== undefined) item.conclusion = conclusion.trim() || undefined;

    logged.push(
      ...this.log(meeting.id, agendaItemFinished(meeting, this.getLog(meeting.id), item, startTime, chairId, now)),
    );
    return logged;
  }

  /**
   * Whether `user` may change the conclusion of the agenda item that the log
   * entry `finishedId` ended (see `mayEditConclusion`). Only chairs may if the
   * log has no such entry. The log must be loaded (see `loadLog`).
   */
  mayEditConclusion(meetingId: string, finishedId: string, user: User): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;
    return mayEditConclusion(meeting, findConclusion(this.getLog(meetingId), finishedId)?.started, userKey(user));
  }

  /**
   * Change the conclusion of an agenda item that has finished, as `editorId`,
   * by adding the new one to the log (see `ConclusionEditedLog`). The log must
   * be loaded (see `loadLog`).
   *
   * The agenda shows the conclusion from the last time an item finished, so
   * the item there changes too if this is that one, and it is still on the
   * agenda.
   *
   * An edit to the text that is already there changes nothing, whichever
   * version it follows, so somebody who didn't hear that an edit was saved can
   * save it again. Otherwise, it is refused if the conclusion has changed
   * since the version in `latestId`, and once the log is full, as the log is
   * the only record of what a conclusion used to be.
   */
  editConclusion(
    meetingId: string,
    { finishedId, latestId, conclusion }: ConclusionEditPayload,
    editorId: UserKey,
  ): EditConclusionResult {
    const meeting = this.meetings.get(meetingId);
    const current = meeting && findConclusion(this.getLog(meetingId), finishedId);
    if (!current) return { ok: false, error: 'That agenda item isn’t in the log' };

    const text = conclusion || undefined;
    if (text === current.text) return { ok: true, item: undefined, logged: [] };
    if (latestId !== current.latestId) {
      return { ok: false, error: 'This conclusion has just been changed. Check it before saving yours.' };
    }

    const logged = this.log(meetingId, {
      type: 'conclusion-edited',
      timestamp: new Date().toISOString(),
      chairId: editorId,
      finishedId,
      ...(text !== undefined ? { conclusion: text } : {}),
    });
    if (logged.length === 0) {
      return { ok: false, error: 'This meeting’s log is full, so conclusions can no longer be changed' };
    }

    const item = meeting.agenda.filter(isAgendaItem).find((entry) => entry.id === current.itemId);
    if (item) {
      if (text === undefined) delete item.conclusion;
      else item.conclusion = text;
      this.markDirty(meetingId);
    }
    return { ok: true, item, logged };
  }

  /** End the current topic group at `now`, and log it. Does nothing if nobody has spoken in it. */
  private logTopicGroup(meeting: MeetingState, chairId: UserKey, now: string): LogEntry[] {
    endLastTurn(meeting.current.topicSpeakers, now);
    const entry = topicDiscussed(meeting.current.topicSpeakers, chairId, now);
    meeting.current.topicSpeakers = [];
    return entry ? this.log(meeting.id, entry) : [];
  }

  /**
   * Log that `chairId` resumed a concluded meeting by adding `item`, which
   * is now its current item (see `addAgendaItem`). The log must be loaded.
   */
  logResumption(meeting: MeetingState, item: AgendaItem, chairId: UserKey): LogEntry[] {
    const startTime = meeting.current.agendaItemStartTime ?? new Date().toISOString();
    return this.log(meeting.id, agendaItemStarted(item, chairId, startTime));
  }

  // -- Queue mutations --

  /**
   * Add a new entry to the speaker queue. The entry is inserted at the
   * correct position based on type priority (question > reply > topic).
   * Within the same type, entries are ordered FIFO.
   *
   * An EOM marker in `topic` becomes the entry's `eom` flag (see `entryFrom`),
   * whichever way the entry is added: as a typed topic, a saved topic, or a
   * line of Restore Queue.
   *
   * Returns the created entry, or null if the meeting doesn't exist.
   */
  addQueueEntry(
    meetingId: string,
    type: QueueEntryType,
    topic: string,
    user: User,
    pending: boolean = false,
  ): QueueEntry | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;

    // `pending` is only stamped when true, like `eom`.
    const entry: QueueEntry = {
      id: randomUUID(),
      ...entryFrom(type, topic, ensureUser(meeting, user)),
      ...(pending ? { pending: true } : {}),
    };

    meeting.queue.entries[entry.id] = entry;

    // Find the correct insertion position: after all entries of the same
    // or higher priority type, maintaining FIFO within each type.
    const entryPriority = QUEUE_ENTRY_PRIORITY[type];
    let insertIndex = meeting.queue.orderedIds.length; // default: end
    for (let i = 0; i < meeting.queue.orderedIds.length; i++) {
      const existing = meeting.queue.entries[meeting.queue.orderedIds[i]];
      const existingPriority = QUEUE_ENTRY_PRIORITY[existing.type];
      if (existingPriority > entryPriority) {
        // Found an entry with lower priority — insert before it
        insertIndex = i;
        break;
      }
    }

    meeting.queue.orderedIds.splice(insertIndex, 0, entry.id);
    this.markDirty(meetingId);
    return entry;
  }

  /**
   * Edit an existing queue entry. Only the provided fields are updated;
   * omitted fields are left unchanged. A new type may not fit where the
   * entry is, so the entry then moves as little as keeps the queue in
   * priority order (see `indexAfterTypeChange`). A new topic can change the
   * entry's `eom` flag and drop its +1s (see `setTopic`); a type-only edit
   * leaves both alone. If the entry was in the "pending initial-edit" state,
   * that flag is cleared too — editing a pending entry's topic constitutes
   * finalising the composition. Returns true if the entry was found and
   * updated.
   */
  editQueueEntry(meetingId: string, entryId: string, updates: { topic?: string; type?: QueueEntryType }): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    const entry = findQueueEntry(meeting, entryId);
    if (!entry) return false;

    if (updates.topic !== undefined) setTopic(entry, updates.topic);
    if (updates.type !== undefined && updates.type !== entry.type) {
      const { orderedIds } = meeting.queue;
      const from = orderedIds.indexOf(entryId);
      const to = indexAfterTypeChange(
        orderedIds.map((id) => meeting.queue.entries[id].type),
        from,
        updates.type,
      );
      orderedIds.splice(from, 1);
      orderedIds.splice(to, 0, entryId);
      entry.type = updates.type;
    }
    stopWaiting(entry);

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Edit the topic of the entry `entryId` once it has been called, for as long
   * as its turn lasts, or with no `topic`, settle for the one it has. Either
   * way its speaker is no longer taken to be writing it (see
   * `CurrentSpeaker.pending`). Returns true if it is the current turn.
   *
   * Calling an entry copied its topic to each part of the meeting that shows
   * it, and the log will record one of those, so this changes them all. The
   * entry kept for undoing the call is another, as it would return to the
   * queue.
   */
  editCalledEntry(meetingId: string, entryId: string, topic?: string): boolean {
    const meeting = this.meetings.get(meetingId);
    const speaker = meeting && findCalledEntry(meeting, entryId);
    if (!speaker) return false;

    const { current } = meeting;
    const copies: TopicCopy[] = [speaker];
    if (current.topic?.speakerId === entryId) copies.push(current.topic);
    // The current turn is the last of its topic group.
    const turn = current.topicSpeakers.at(-1);
    if (turn) copies.push(turn);
    const returnable = this.speakerAdvances.get(meetingId)?.entry;
    if (returnable?.id === entryId) {
      copies.push(returnable);
      stopWaiting(returnable);
    }

    stopWaiting(speaker);
    if (topic !== undefined) for (const copy of copies) setTopic(copy, topic);

    this.markDirty(meetingId);
    return true;
  }

  /**
   * The author of the entry `entryId`, if they have yet to save a topic for
   * it, and otherwise null. It may be one still in the queue, one that has been
   * called, or one whose turn has ended but would carry on if a chair undid the
   * advance.
   */
  unwrittenBy(meetingId: string, entryId: string): UserKey | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;
    const holder =
      findQueueEntry(meeting, entryId) ?? findCalledEntry(meeting, entryId) ?? this.endedTurn(meetingId, entryId);
    return holder?.pending ? holder.userId : null;
  }

  /** The turn that the last Next Speaker ended, if it began as the entry `entryId`. */
  private endedTurn(meetingId: string, entryId: string): CurrentSpeaker | undefined {
    const speaker = this.speakerAdvances.get(meetingId)?.before.speaker;
    return speaker?.id === entryId ? speaker : undefined;
  }

  /**
   * Stop waiting for the author of the entry `entryId` to write its topic, as
   * they have given up. An entry in the queue is removed. One that has been
   * called keeps the default topic, since they may well be speaking. One with a
   * saved topic is left alone. Returns which of the first 2 happened, for the
   * caller to announce, or null if nothing that clients can see has changed.
   */
  abandonEntry(meetingId: string, entryId: string): 'removed' | 'called' | null {
    if (this.unwrittenBy(meetingId, entryId) === null) return null;
    if (this.removeQueueEntry(meetingId, entryId)) return 'removed';
    if (this.editCalledEntry(meetingId, entryId)) return 'called';
    const ended = this.endedTurn(meetingId, entryId);
    if (ended) stopWaiting(ended);
    return null;
  }

  /**
   * Note whether `author` is connected to the meeting on each entry that they
   * are still writing, wherever it has got to: the queue, the floor, or the
   * record of the last Next Speaker, from which an undo would bring it back. The
   * same goes for their point of order. Returns what that changed, for the
   * caller to announce: the entries in the queue, whether the current turn is
   * one, and the point of order, if it did.
   *
   * This isn't worth saving by itself, as `restoreMeeting` works it out afresh.
   */
  setAuthorConnected(
    meetingId: string,
    author: UserKey,
    connected: boolean,
  ): { queued: QueueEntry[]; called: boolean; pointOfOrder?: PointOfOrder } {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return { queued: [], called: false };

    const queued: QueueEntry[] = [];
    for (const entry of Object.values(meeting.queue.entries)) {
      if (markConnected(entry, author, connected)) queued.push(entry);
    }
    const called = markConnected(meeting.current.speaker, author, connected);
    const advance = this.speakerAdvances.get(meetingId);
    markConnected(advance?.entry, author, connected);
    markConnected(advance?.before.speaker, author, connected);
    const pointOfOrder = meeting.pointsOfOrder?.find((point) => markConnected(point, author, connected));
    return { queued, called, pointOfOrder };
  }

  /**
   * Remove an entry from the speaker queue.
   * Returns true if the entry was found and removed.
   */
  removeQueueEntry(meetingId: string, entryId: string): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    const index = meeting.queue.orderedIds.indexOf(entryId);
    if (index === -1) return false;

    meeting.queue.orderedIds.splice(index, 1);
    delete meeting.queue.entries[entryId];

    this.markDirty(meetingId);
    return true;
  }

  /** Open or close the queue to new entries from non-chair users. */
  setQueueClosed(meetingId: string, closed: boolean): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;
    meeting.queue.closed = closed;
    this.markDirty(meetingId);
    return true;
  }

  /**
   * Find a queue entry by ID.
   * Returns the entry, or undefined if not found.
   */
  getQueueEntry(meetingId: string, entryId: string): QueueEntry | undefined {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return undefined;
    return findQueueEntry(meeting, entryId);
  }

  /**
   * Advance to the next speaker as `chairId`: end the current turn, and give
   * the floor to the first entry in the queue, which leaves it. An entry of
   * type "topic" also becomes the current topic, and the one before it is
   * logged. If the queue is empty, the floor is left empty.
   *
   * What this changes is kept, so that it can be undone (see
   * `undoNextSpeaker`). The log must be loaded (see `loadLog`).
   */
  nextSpeaker(meetingId: string, chairId: UserKey): NextSpeakerResult {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return { speaker: null, logged: [] };

    const now = new Date().toISOString();
    const { current, queue } = meeting;
    const before = { speaker: current.speaker, topic: current.topic };

    const entryId = queue.orderedIds.shift();
    const entry = entryId === undefined ? undefined : queue.entries[entryId];
    if (entry) delete queue.entries[entry.id];

    endLastTurn(current.topicSpeakers, now);
    const logged = entry?.type === 'topic' ? this.logTopicGroup(meeting, chairId, now) : [];

    current.speaker = undefined;
    if (entry) {
      // A fresh copy for each holder, so that no 2 share an array.
      const called = () => ({
        userId: entry.userId,
        topic: entry.topic,
        ...(entry.eom ? { eom: true } : {}),
        ...(entry.supporters ? { supporters: [...entry.supporters] } : {}),
        startTime: now,
      });
      current.speaker = {
        ...called(),
        id: entry.id,
        type: entry.type,
        source: 'queue',
        // The topic is still the default one, and its author can finish writing
        // it from here (see `editCalledEntry`).
        ...(entry.pending ? { pending: true } : {}),
        ...(entry.disconnected ? { disconnected: true } : {}),
      };
      if (entry.type === 'topic') current.topic = { ...called(), speakerId: entry.id };
      current.topicSpeakers.push(turnInDiscussion(current.speaker, now));
    }

    this.speakerAdvances.set(meetingId, { before, entry });
    this.markDirty(meetingId);
    return { speaker: current.speaker ?? null, logged };
  }

  /** Rule out undoing the last Next Speaker, because the floor is about to change again. */
  private forgetSpeakerAdvance(meetingId: string): void {
    this.speakerAdvances.delete(meetingId);
  }

  /**
   * Undo the last Next Speaker as `chairId`: give the floor back to whoever
   * had it, with their topic and start time, and return the entry it called
   * to the queue. `turnId` is the current turn as the chair saw it, or null if
   * nobody was speaking.
   *
   * This is a step forward to a meeting like the one before, not a step back
   * in time. The turn cut short is logged like any other, then the undo, and
   * the returning speaker carries on in a new turn of a new topic group, which
   * times only what follows. The log must be loaded (see `loadLog`).
   *
   * The entry goes to the front of its type's group. It was at the head of
   * the queue, so only types that come before its own, queued since, can be
   * ahead of it. Everything else that has happened since stays as it is.
   *
   * Refused, changing nothing, when the speaker has changed since the chair
   * looked, when there is no advance to undo, and when putting things back
   * would take the meeting past a limit because of what was added since.
   */
  undoNextSpeaker(meetingId: string, turnId: string | null, chairId: UserKey): UndoNextSpeakerResult {
    const meeting = this.meetings.get(meetingId);
    if (meeting && turnId !== (meeting.current.speaker?.id ?? null)) {
      return { ok: false, error: 'The speaker has already changed' };
    }
    const advance = this.speakerAdvances.get(meetingId);
    if (!meeting || !advance) return { ok: false, error: 'Nothing to undo' };

    const now = new Date().toISOString();
    const { speaker } = advance.before;
    const current: CurrentContext = {
      ...meeting.current,
      ...advance.before,
      topicSpeakers: speaker ? [turnInDiscussion(speaker, now)] : [],
    };
    let { queue } = meeting;
    if (advance.entry) {
      const { entry } = advance;
      const priority = QUEUE_ENTRY_PRIORITY[entry.type];
      const orderedIds = [...queue.orderedIds];
      const index = orderedIds.findIndex((id) => QUEUE_ENTRY_PRIORITY[queue.entries[id].type] >= priority);
      orderedIds.splice(index === -1 ? orderedIds.length : index, 0, entry.id);
      queue = { ...queue, entries: { ...queue.entries, [entry.id]: entry }, orderedIds };
    }

    // Both limits are checked against the result rather than the entry alone,
    // because an undo mostly moves content: an entry's +1s, say, go from the
    // topic's speakers back to the queue.
    const limitError = this.capacityError(meetingId, {
      queueEntries: advance.entry ? 1 : 0,
      supporters: countSupporters({ ...meeting, queue, current }) - countSupporters(meeting),
    });
    if (limitError) return { ok: false, error: limitError };
    const growth =
      Buffer.byteLength(JSON.stringify({ queue, current })) -
      Buffer.byteLength(JSON.stringify({ queue: meeting.queue, current: meeting.current }));
    if (growth > 0 && this.isOverSizeBudget(meetingId, growth)) return { ok: false, error: MEETING_FULL_MESSAGE };

    const logged = [
      ...this.logTopicGroup(meeting, chairId, now),
      ...this.log(meetingId, { type: 'next-speaker-undone', timestamp: now, chairId }),
    ];
    meeting.queue = queue;
    meeting.current = current;
    this.forgetSpeakerAdvance(meetingId);
    this.markDirty(meetingId);
    return { ok: true, logged };
  }

  /**
   * Reorder a queue entry by moving it to the position after another entry,
   * as an entry of `type`.
   *
   * Uses item UUIDs rather than indices to avoid race conditions (same
   * approach as agenda reordering). If `afterId` is null, the entry is
   * moved to the beginning of the queue.
   *
   * The type lets the move say which group the entry joins where two meet
   * (see `QueueReorderPayloadSchema`), which is also how chairs override the
   * automatic priority ordering by dragging. It must keep the queue in
   * priority order where the entry lands (see `queueTypeFits`); who may make
   * the move is the caller's to check (see `queueMoveError`).
   *
   * Returns true if the reorder was valid and applied.
   */
  reorderQueueEntry(meetingId: string, entryId: string, afterId: string | null, type: QueueEntryType): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return false;

    // Find and remove the entry being moved
    const entryIndex = meeting.queue.orderedIds.indexOf(entryId);
    if (entryIndex === -1) return false;

    const entry = meeting.queue.entries[entryId];
    meeting.queue.orderedIds.splice(entryIndex, 1);

    if (afterId === null) {
      // Move to the beginning of the queue
      meeting.queue.orderedIds.unshift(entryId);
    } else {
      // Find the "after" entry in the (now shorter) array
      const afterIndex = meeting.queue.orderedIds.indexOf(afterId);
      if (afterIndex === -1) {
        // afterId not found — put the entry back and report failure
        meeting.queue.orderedIds.splice(entryIndex, 0, entryId);
        return false;
      }
      // Insert immediately after the "after" entry
      meeting.queue.orderedIds.splice(afterIndex + 1, 0, entryId);
    }

    const newIndex = meeting.queue.orderedIds.indexOf(entryId);
    const others = meeting.queue.orderedIds.filter((id) => id !== entryId).map((id) => meeting.queue.entries[id].type);
    if (!queueTypeFits(others, newIndex, type)) {
      meeting.queue.orderedIds.splice(newIndex, 1);
      meeting.queue.orderedIds.splice(entryIndex, 0, entryId);
      return false;
    }
    entry.type = type;

    this.markDirty(meetingId);
    return true;
  }

  // -- Poll mutations --

  /**
   * Start a poll with custom options. Populates `meeting.poll` with the
   * given options (each assigned a unique UUID), start time, chair, topic,
   * and selection mode. Returns false, leaving the meeting as it is, if a
   * poll is already running, as replacing it would discard its reactions.
   */
  startPoll(
    meetingId: string,
    options: { emoji: string; label: string }[],
    startChairId: UserKey,
    topic: string | undefined,
    multiSelect: boolean,
    requesterId?: UserKey,
  ): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting || meeting.poll) return false;

    meeting.poll = {
      options: options.map((opt) => ({
        id: randomUUID(),
        emoji: opt.emoji,
        label: opt.label,
      })),
      reactions: [],
      startTime: new Date().toISOString(),
      startChairId,
      topic,
      multiSelect,
      // Only stamped when the poll came from an approved request, so
      // chair-initiated polls serialise exactly as before.
      ...(requesterId ? { requesterId } : {}),
    };
    this.markDirty(meetingId);
    return true;
  }

  // -- Poll request mutations --

  /**
   * Record a participant's proposal for a poll. Each user holds at most
   * one pending request per meeting: a new request from the same user
   * replaces their earlier one (in place of it in the list order would be
   * surprising — the replacement goes to the end, as the newest ask).
   *
   * Returns the stored request, or null if the meeting doesn't exist.
   */
  requestPoll(
    meetingId: string,
    options: { emoji: string; label: string }[],
    user: User,
    topic: string | undefined,
    multiSelect: boolean,
  ): PollRequest | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;

    // Joining the meeting has recorded them already. Only chairs hear of a
    // request, so it mustn't change anything that everyone else has a copy of.
    const requesterId = userKey(user);
    const request: PollRequest = {
      id: randomUUID(),
      requesterId,
      ...(topic ? { topic } : {}),
      multiSelect,
      options: options.map((opt) => ({ id: randomUUID(), emoji: opt.emoji, label: opt.label })),
      requestedAt: new Date().toISOString(),
    };

    const others = (meeting.pollRequests ?? []).filter((r) => r.requesterId !== requesterId);
    meeting.pollRequests = [...others, request];
    this.markDirty(meetingId);
    return request;
  }

  /** Look up a pending poll request by ID. */
  getPollRequest(meetingId: string, requestId: string): PollRequest | undefined {
    return this.meetings.get(meetingId)?.pollRequests?.find((r) => r.id === requestId);
  }

  /**
   * Remove a pending poll request (approved, dismissed, or withdrawn).
   * When the list empties the key is dropped entirely — `pollRequests`
   * is "absent, never empty" so the client reducer can mirror it exactly.
   *
   * Returns the removed request, or null if it (or the meeting) doesn't
   * exist.
   */
  removePollRequest(meetingId: string, requestId: string): PollRequest | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting?.pollRequests) return null;

    const removed = meeting.pollRequests.find((r) => r.id === requestId);
    if (!removed) return null;

    const remaining = meeting.pollRequests.filter((r) => r.id !== requestId);
    if (remaining.length === 0) {
      delete meeting.pollRequests;
    } else {
      meeting.pollRequests = remaining;
    }
    this.markDirty(meetingId);
    return removed;
  }

  /**
   * Stop the active poll as `chairId`, and log its results. Does nothing if
   * there is no poll. The log must be loaded (see `loadLog`).
   */
  stopPoll(meetingId: string, chairId: UserKey): LogEntry[] {
    const meeting = this.meetings.get(meetingId);
    if (!meeting?.poll) return [];

    const logged = this.endPoll(meeting, chairId, new Date().toISOString());
    this.markDirty(meetingId);
    return logged;
  }

  /** End the running poll, if there is one, at `now`, and log its results. */
  private endPoll(meeting: MeetingState, chairId: UserKey, now: string): LogEntry[] {
    if (!meeting.poll) return [];
    const entry = pollRan(meeting.poll, chairId, now);
    meeting.poll = undefined;
    return this.log(meeting.id, entry);
  }

  /**
   * Give (`supported`) or withdraw a user's +1 on an EOM queue entry (see
   * `setSupport`). Callers check who may +1 the entry; this refuses only
   * entries that aren't EOM, which can't hold +1s.
   *
   * Returns the entry's updated list of +1s, or null if nothing changed:
   * the meeting or entry doesn't exist, the entry isn't EOM, or the user's
   * +1 was already as asked.
   */
  setQueueEntrySupport(meetingId: string, entryId: string, user: User, supported: boolean): UserKey[] | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;
    const entry = findQueueEntry(meeting, entryId);
    if (!entry?.eom) return null;

    const supporters = setSupport(entry, userKey(user), supported);
    if (!supporters) return null;
    ensureUser(meeting, user);
    this.markDirty(meetingId);
    return supporters;
  }

  // -- Points of order --

  /**
   * Raise a point of order for `user`, after any others. Without a `reason`, it
   * has the default one, and is `pending` until `user` writes their own (see
   * `editPointOfOrder`). An EOM marker in the reason is dropped, as it would say
   * only what is true of them all: that nobody is called to speak to it.
   *
   * Callers check whether `user` may raise one (see `capacityError`). Returns
   * it, or null if the meeting doesn't exist.
   */
  raisePointOfOrder(meetingId: string, user: User, reason?: string): PointOfOrder | null {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) return null;

    const point: PointOfOrder = {
      id: randomUUID(),
      userId: ensureUser(meeting, user),
      reason: reason === undefined ? DEFAULT_POINT_OF_ORDER_REASON : splitEomMarker(reason).topic,
      raisedAt: new Date().toISOString(),
      ...(reason === undefined ? { pending: true } : {}),
    };
    setPointsOfOrder(meeting, [...(meeting.pointsOfOrder ?? []), point]);
    this.markDirty(meetingId);
    return point;
  }

  /** Find a point of order by ID. Returns undefined if it, or the meeting, isn't there. */
  getPointOfOrder(meetingId: string, pointId: string): PointOfOrder | undefined {
    return this.meetings.get(meetingId)?.pointsOfOrder?.find((point) => point.id === pointId);
  }

  /**
   * Give a point of order the reason that its raiser wrote. Its +1s agreed with
   * the old wording, so one that differs drops them, as for a queue entry (see
   * `setTopic`). Returns it, or null if it isn't there.
   */
  editPointOfOrder(meetingId: string, pointId: string, typed: string): PointOfOrder | null {
    const point = this.getPointOfOrder(meetingId, pointId);
    if (!point) return null;

    const reason = splitEomMarker(typed).topic;
    if (reason !== point.reason) delete point.supporters;
    point.reason = reason;
    stopWaiting(point);
    this.markDirty(meetingId);
    return point;
  }

  /**
   * Give (`supported`) or withdraw a user's +1 on a point of order. Callers
   * check who may. Returns its updated list of +1s, or null if nothing changed:
   * it isn't there, or the user's +1 was already as asked.
   */
  setPointOfOrderSupport(meetingId: string, pointId: string, user: User, supported: boolean): UserKey[] | null {
    const meeting = this.meetings.get(meetingId);
    const point = this.getPointOfOrder(meetingId, pointId);
    if (!meeting || !point) return null;

    const supporters = setSupport(point, userKey(user), supported);
    if (!supporters) return null;
    ensureUser(meeting, user);
    this.markDirty(meetingId);
    return supporters;
  }

  /** Take down a point of order. Returns whether it was there. */
  removePointOfOrder(meetingId: string, pointId: string): boolean {
    const meeting = this.meetings.get(meetingId);
    if (!meeting || !this.getPointOfOrder(meetingId, pointId)) return false;
    setPointsOfOrder(
      meeting,
      (meeting.pointsOfOrder ?? []).filter((point) => point.id !== pointId),
    );
    this.markDirty(meetingId);
    return true;
  }

  /**
   * Choose (`reacted`) or withdraw an option of the running poll for a user.
   * Where only 1 option may be chosen, it replaces the user's earlier choice.
   *
   * Returns whether anything changed: it doesn't if the meeting, the poll, or
   * the option doesn't exist, or if the user's choice was already as asked.
   */
  setReaction(meetingId: string, optionId: string, user: User, reacted: boolean): boolean {
    const meeting = this.meetings.get(meetingId);
    const poll = meeting?.poll;
    if (!meeting || !poll?.options.some((o) => o.id === optionId)) return false;

    const key = userKey(user);
    const isThis = (r: Reaction) => r.optionId === optionId && r.userId === key;
    if (poll.reactions.some(isThis) === reacted) return false;

    ensureUser(meeting, user);
    if (reacted) {
      if (!poll.multiSelect) poll.reactions = poll.reactions.filter((r) => r.userId !== key);
      poll.reactions.push({ optionId, userId: key });
    } else {
      poll.reactions = poll.reactions.filter((r) => !isThis(r));
    }

    this.markDirty(meetingId);
    return true;
  }

  /**
   * Write all dirty meetings to the persistent store, and the log entries that
   * it refused before. Called periodically.
   *
   * Each meeting's save succeeds or fails on its own, as does each log's: a
   * meeting that can't be written (say, one Firestore rejects) stays dirty and
   * is retried on the next sync, without holding back the others. Returns how
   * many meetings and logs were written, so the periodic timer can skip its log
   * line when there was nothing to do, and which meetings' failed.
   */
  async sync(): Promise<{ saved: number; failures: { meetingId: string; error: unknown }[] }> {
    const saves = [...this.dirty]
      .filter((meetingId) => this.meetings.has(meetingId))
      .map((meetingId) => ({ meetingId, promise: this.syncOne(meetingId) }));
    for (const [meetingId, log] of this.logs) {
      if (log.refused.size > 0) saves.push({ meetingId, promise: this.saveRefusedEntries(meetingId, log) });
    }

    const results = await Promise.allSettled(saves.map((save) => save.promise));
    const failures: { meetingId: string; error: unknown }[] = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') return;
      failures.push({ meetingId: saves[i].meetingId, error: result.reason });
    });
    return { saved: saves.length - failures.length, failures };
  }

  /**
   * Persist a single meeting immediately (for high-value mutations
   * like agenda advancement or speaker changes). On failure the meeting
   * stays dirty for the next periodic sync, and the error is rethrown.
   *
   * If the meeting is being saved already, this saves it again afterwards, as
   * it is by then. 2 saves at once could finish in either order, and so leave
   * the older copy in the store.
   */
  syncOne(id: string): Promise<void> {
    const save = this.saves.get(id);
    if (!save) return this.startSave(id);
    const start = () => this.startSave(id);
    save.next ??= this.tracked(save.underWay.then(start, start));
    return save.next;
  }

  private async startSave(id: string): Promise<void> {
    const meeting = this.meetings.get(id);
    if (!meeting) {
      this.saves.delete(id);
      return;
    }
    // Clear the dirty mark before the save starts, so that a mutation landing
    // while it is under way marks the meeting dirty again rather than being
    // lost when the save completes.
    this.dirty.delete(id);
    const save: MeetingSave = { underWay: this.tracked(this.store.save(withPlaceNoted(meeting))) };
    this.saves.set(id, save);
    try {
      await save.underWay;
    } catch (err) {
      if (this.meetings.has(id)) this.dirty.add(id);
      throw err;
    } finally {
      if (!save.next) this.saves.delete(id);
    }
  }

  /** Note a write to the store as under way until it settles, for `flush` to wait for. */
  private tracked(write: Promise<void>): Promise<void> {
    this.pendingWrites.add(write);
    const settled = () => this.pendingWrites.delete(write);
    write.then(settled, settled);
    return write;
  }

  /**
   * Write everything not yet in the store to it, for when the server stops.
   * Resolves once every write has finished, including those already under way,
   * with the meetings that couldn't be saved.
   */
  async flush(): Promise<{ meetingId: string; error: unknown }[]> {
    // A save under way marks its meeting dirty again if it fails, so `sync`
    // must wait for it to know what is left.
    await Promise.allSettled(this.pendingWrites);
    const { failures } = await this.sync();
    await Promise.allSettled(this.pendingWrites);
    return failures;
  }

  /**
   * Start a periodic sync interval. Returns a cleanup function
   * that stops the interval.
   */
  startPeriodicSync(intervalMs = 30_000): () => void {
    const timer = setInterval(() => {
      this.unloadIdleLogs();
      const start = process.hrtime.bigint();
      this.sync()
        .then(({ saved, failures }) => {
          // A no-op sweep (nothing dirty) is not a "success" worth
          // surfacing: it doesn't prove the store is reachable, and it
          // would mask an outage by repeatedly bumping the timestamp on
          // an idle server. Same gate suppresses the log line — otherwise
          // we'd emit a no-op every 30 s.
          if (saved > 0) {
            this.lastSyncSucceededAt = new Date().toISOString();
            const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
            info('periodic_sync_completed', { count: saved, durationMs });
          }
          for (const { meetingId, error } of failures) {
            this.lastSyncFailedAt = new Date().toISOString();
            this.lastSyncError = error instanceof Error ? error.message : String(error);
            logError('periodic_sync_failed', { meetingId, error: serialiseError(error) });
          }
        })
        .catch((err) => {
          this.lastSyncFailedAt = new Date().toISOString();
          this.lastSyncError = err instanceof Error ? err.message : String(err);
          logError('periodic_sync_failed', { error: serialiseError(err) });
        });
    }, intervalMs);

    return () => clearInterval(timer);
  }

  /**
   * Snapshot of persistence-layer health for the admin diagnostics
   * panel. `dirtyCount` is the *current* unsaved meeting backlog.
   * `lastSyncSucceededAt` is the last periodic sweep that actually
   * wrote ≥1 meeting (no-op sweeps don't count — see the field
   * declaration); `lastSyncFailedAt` / `lastSyncError` capture the
   * last sweep that threw. A `lastSyncFailedAt` more recent than
   * `lastSyncSucceededAt` indicates an ongoing persistence outage;
   * a long-quiet system legitimately shows a stale (or null)
   * `lastSyncSucceededAt` and that is not by itself a problem.
   */
  getPersistenceHealth(): {
    lastSyncSucceededAt: string | null;
    lastSyncFailedAt: string | null;
    lastSyncError: string | null;
    dirtyCount: number;
  } {
    return {
      lastSyncSucceededAt: this.lastSyncSucceededAt,
      lastSyncFailedAt: this.lastSyncFailedAt,
      lastSyncError: this.lastSyncError,
      dirtyCount: this.dirty.size,
    };
  }

  /**
   * Start a periodic sweep that removes expired meetings (no interaction
   * in the last 90 days). Runs once per hour. Returns a cleanup function
   * that stops the interval.
   */
  startExpirySweep(intervalMs = 60 * 60 * 1000): () => void {
    const timer = setInterval(() => {
      const start = process.hrtime.bigint();
      this.removeExpiredMeetings()
        .then(({ scanned, expired }) => {
          const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
          info('expiry_sweep_completed', { scanned, expired, durationMs });
        })
        .catch((err) => {
          logError('expiry_sweep_failed', { error: serialiseError(err) });
        });
    }, intervalMs);

    return () => clearInterval(timer);
  }

  /** Remove all meetings whose last interaction is older than 90 days. */
  private async removeExpiredMeetings(): Promise<{ scanned: number; expired: number }> {
    const now = Date.now();
    const expiredIds: string[] = [];
    let scanned = 0;

    for (const meeting of this.meetings.values()) {
      scanned++;
      if (this.isExpired(meeting, now)) {
        expiredIds.push(meeting.id);
      }
    }

    for (const id of expiredIds) {
      const lastActivityTime = this.meetings.get(id)!.operational.lastActivityTime;
      const ageDays = Math.floor((now - new Date(lastActivityTime).getTime()) / (24 * 60 * 60 * 1000));
      notice('meeting_expired', {
        meetingId: id,
        lastActivityTime,
        ageDays,
      });
      await this.remove(id);
    }

    return { scanned, expired: expiredIds.length };
  }

  /**
   * Check whether a meeting has expired: 90 days have passed since its most
   * recent interaction (see `recordActivity`). Creation counts as one, so a
   * meeting nobody ever touches expires 90 days after it was created.
   */
  private isExpired(meeting: MeetingState, now: number): boolean {
    return now - new Date(meeting.operational.lastActivityTime).getTime() > MEETING_EXPIRY_MS;
  }
}
