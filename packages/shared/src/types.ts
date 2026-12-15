import { z } from 'zod';

export interface User {
  /**
   * The authentication provider this account belongs to — equal to the
   * `id` of the `AuthenticationProvider` that produced it (one of
   * `'github'`, `'orcid'`, `'google'`, `'microsoft'`; plus `'placeholder'`
   * for unresolved free-text names). Together with `accountId` it forms the
   * canonical `UserKey` (`userKey(user)`).
   */
  provider: string;
  /**
   * Provider-defined stable account identifier. The provider decides what
   * this is: GitHub uses the numeric user id, Google and Microsoft the OIDC
   * `sub`, ORCID the iD. Opaque to everything outside the provider — never
   * parse it, only compare and key on it.
   */
  accountId: string;
  /**
   * Human-readable login / handle, when the provider has one distinct from
   * `accountId` (GitHub does; ORCID, Google, and Microsoft do not). Display-
   * and entry-only — never used to compute the key. Optional precisely
   * because not every provider exposes a handle.
   */
  handle?: string;
  name: string;
  organisation: string;
  /**
   * Provider-supplied avatar URL. Required: the client renders it directly
   * (falling back to a generic silhouette when empty or on load error)
   * rather than synthesising a provider-specific URL, since avatars are not
   * uniformly derivable across providers (GitHub's is derivable from the
   * handle, Google's is an opaque URL, ORCID has none). May be the empty
   * string for a provider/account with no avatar.
   */
  avatarUrl: string;
  /**
   * Provider-supplied email address, when the provider exposes one and it's
   * useful as a human-readable identifier. Optional and display-only: it is
   * surfaced in the user-badge hover tooltip (via `userLabel`) for handle-less
   * providers like Google, whose `accountId` is an opaque numeric `sub` that
   * means nothing to a human. Currently populated only for Google. Note this
   * rides in broadcast meeting state and is therefore visible to every
   * participant who hovers the badge — only set it where that exposure is
   * acceptable. Never used to key or match a user (`userKey` ignores it).
   */
  email?: string;
  /**
   * Whether this user belongs to the premium tier — server-stamped at
   * broadcast time from the admin-managed premium list (persisted in
   * the AppSettings document, mutated via the admin panel), never
   * stored on the meeting itself. Omitted entirely (rather than set to
   * `false`) for non-premium users to keep state and delta payloads
   * small; clients MUST treat absence as `false`. Gates premium-tier
   * features generally, not just the animated queue-entry border that
   * was the first such feature.
   */
  isPremium?: boolean;
}

/**
 * A canonical user key, made of the user's provider and account, such as
 * `github:12345`. Produced by `userKey(user)` or `asUserKey(s)`; consumed as a
 * Record key and as cross-references throughout `MeetingState`. The provider
 * prefix lets accounts from different providers coexist in one meeting without
 * colliding. TypeScript accepts neither a plain `string` nor a bare handle
 * where a user key is expected.
 */
export type UserKey = `${string}:${string}`;

/**
 * One result from the username-autocomplete directory: a provider-neutral
 * `User` (carrying its own provider, accountId, handle, name, organisation,
 * and avatar) plus an optional source badge for the dropdown. Returned by
 * `GET /api/users/autocomplete`. The fuzzy matcher scores handle / name /
 * organisation only — never the opaque `accountId`.
 */
export interface DirectorySuggestion {
  user: User;
  /** Source tier — lets the client render an "in this meeting" / "org" badge. */
  badge?: 'meeting' | 'org';
}

export interface AgendaItem {
  kind: 'item';
  id: string;
  name: string;
  /**
   * Ordered list of presenter user keys; may be empty. When non-empty,
   * the first presenter becomes the initial speaker on advancement;
   * when empty, advancement leaves the floor open (no current speaker).
   */
  presenterIds: UserKey[];
  /**
   * Duration in milliseconds. For current/future items this is the chair's
   * estimate, entered in whole minutes; for past (completed) items it is the
   * exact elapsed time, written back on completion. A value that isn't a
   * whole number of minutes always comes from a completion, either directly
   * or carried through an agenda export and re-import. Clients round to the
   * nearest minute for display (see `roundToMinutes`) but sum the exact
   * values, so per-item rounding never accumulates into session totals.
   */
  durationMs?: number;
  /**
   * Free-form conclusion for this agenda item. A chair sets it in the
   * next-agenda-item confirmation dialog at the moment the agenda is advanced
   * past this item, and chairs and the item's presenters edit it after that
   * from the Log tab (see `ConclusionEditedLog`). Empty string and absent are
   * equivalent and both mean "no conclusion".
   */
  conclusion?: string;
  /**
   * The queue this item starts with, in order: what was left of it when a chair
   * carried the item over from an earlier one (see `NextAgendaItemPayload`), or
   * whatever a chair has saved here since. It becomes the meeting's queue, and
   * leaves the item, as the item becomes current, so the current item never has
   * one. Absent, never empty, when there is nothing to restore.
   */
  savedQueue?: SavedQueueEntry[];
}

/**
 * A named time block that groups a contiguous run of agenda items by
 * capacity. Sessions are display-only: they're interleaved with agenda
 * items in the same ordered list but are not themselves agenda items —
 * advancement skips over them, and the items they visually "contain" are
 * derived from the run that follows them in the agenda.
 */
export interface Session {
  kind: 'session';
  id: string;
  name: string;
  /** Capacity in minutes — a positive integer. */
  capacity: number;
}

/**
 * An entry in the agenda list: either an agenda item or a session header.
 * Discriminated on `kind` (`'item' | 'session'`); use the
 * `isSession` / `isAgendaItem` helpers in `./helpers.ts`.
 */
export type AgendaEntry = AgendaItem | Session;

/**
 * Source of truth for the set of queue entry types. The `QueueEntryType`
 * alias is derived via `z.infer` and the `QUEUE_ENTRY_TYPES` constant in
 * `./constants.ts` is derived via `.options` — single definition, no drift.
 */
export const QueueEntryTypeSchema = z.enum(['question', 'reply', 'topic']);
export type QueueEntryType = z.infer<typeof QueueEntryTypeSchema>;

export interface QueueEntry {
  id: string;
  type: QueueEntryType;
  topic: string;
  userId: UserKey;
  /**
   * True while the author is in the initial editing state — i.e. they have
   * just added the entry and have not yet saved or cancelled. While true,
   * clients render a typing-indicator (bouncing dots) in place of `topic`.
   * Cleared by any `queue:edit` of the entry; the entry itself is removed by
   * `queue:abandon`. If the entry is called first, the flag goes with it (see
   * `CurrentSpeaker.pending`).
   *
   * Says nothing of edits to an entry that has been saved: while its author
   * or a chair is making one, everyone else still sees the topic as it was.
   *
   * Optional so meetings persisted before this field was introduced
   * rehydrate as non-pending without migration.
   */
  pending?: boolean;
  /**
   * True while the entry is `pending` and its author has no connection to the
   * meeting, on any device, so clients say so after the typing-indicator. The
   * author keeps their place, and can finish the entry once they are back. Set
   * only when true, and cleared along with `pending`.
   */
  disconnected?: boolean;
  /**
   * True when the author doesn't need to speak: the chair reads the topic
   * out and moves on. Never set by clients directly — the server infers it
   * from an EOM marker the author typed into the topic (see
   * `splitEomMarker`), strips the marker from `topic`, and re-derives the
   * flag whenever the topic is edited. Set only when true, so meetings
   * persisted before this field existed need no migration.
   */
  eom?: boolean;
  /**
   * The users who have +1'd this entry, oldest first, so others can agree
   * with an EOM topic instead of queuing the same thing again. Only EOM
   * entries can be +1'd, and never by their author. Any change to the
   * topic's text clears the list, since a +1 agreed with the old wording;
   * changing only the type or position keeps it. Set only when non-empty,
   * so meetings persisted before this field existed need no migration.
   */
  supporters?: UserKey[];
}

/**
 * A queue entry put by with an agenda item, until that item is reached (see
 * `AgendaItem.savedQueue`). It is given an ID as it joins the queue, and nobody
 * is still writing it. It names its author by key, like any entry, so that the
 * queue can be restored without looking anybody up.
 */
export type SavedQueueEntry = Omit<QueueEntry, 'id' | 'pending' | 'disconnected'>;

/**
 * A problem with the meeting itself, such as that nobody can hear the
 * presenter, for the chairs to deal with at once. It is no part of the
 * discussion: it has no place in the queue, whoever is speaking keeps the
 * floor, and the log doesn't record it. It stays up, through every change of
 * speaker and agenda item, until a chair has dealt with it or its raiser
 * withdraws it. Nobody has more than one up at a time.
 */
export interface PointOfOrder {
  id: string;
  /** Who raised it. */
  userId: UserKey;
  /**
   * What is wrong, as inline markdown. While `pending`, it is only the default
   * (see `DEFAULT_POINT_OF_ORDER_REASON`).
   */
  reason: string;
  /** ISO timestamp of when it was raised. */
  raisedAt: string;
  /**
   * True until its raiser first saves a reason. Everyone is told of it as it is
   * raised, so clients show a typing-indicator in place of `reason` until then.
   * Set only when true.
   */
  pending?: boolean;
  /** As the queue entry's `disconnected`, while its raiser is still writing. */
  disconnected?: boolean;
  /**
   * The users who have +1'd it, having the same problem, oldest first. Never
   * its raiser, and none while it is `pending`. Rewording it clears the list.
   * Set only when non-empty.
   */
  supporters?: UserKey[];
}

/**
 * A single option in a poll. Each poll can have a custom set of
 * options (minimum 2). The emoji is the visual identifier; the
 * label is the human-readable description.
 */
export interface PollOption {
  id: string;
  emoji: string;
  label: string;
}

/**
 * A user's reaction to a poll option.
 * Each user can select at most one of each option (toggle behaviour).
 */
export interface Reaction {
  /** The ID of the PollOption this reaction is for. */
  optionId: string;
  userId: UserKey;
}

// -- Log entry types --

/** A speaker turn within a topic group. */
export interface TopicSpeaker {
  userId: UserKey;
  type: QueueEntryType;
  topic: string;
  /** Copied from the queue entry's `eom`; set only when true. */
  eom?: boolean;
  /** Copied from the queue entry's `supporters`; set only when non-empty. */
  supporters?: UserKey[];
  /** ISO timestamp when this speaker started. */
  startTime: string;
  /** Duration in ms, set when the next speaker is advanced. Absent for the current speaker. */
  duration?: number;
}

interface LogEntryBase {
  /**
   * Stable identifier for this log entry. Says where the entries after it
   * belong, both when they are sent as they are logged (see `LogAppended`)
   * and when a client asks for what it missed
   * (`GET /api/meetings/:id/log?since=<id>`).
   */
  id: string;
  /** ISO timestamp when this event occurred. */
  timestamp: string;
}

export interface MeetingStartedLog extends LogEntryBase {
  type: 'meeting-started';
  chairId: UserKey;
}

export interface AgendaItemStartedLog extends LogEntryBase {
  type: 'agenda-item-started';
  chairId: UserKey;
  /**
   * The started item's `AgendaItem.id`, so the Log tab can number the item
   * as the agenda currently does, and tell whether the item the log last
   * started is the current one. Absent from entries logged before it was
   * recorded.
   */
  itemId?: string;
  itemName: string;
  itemPresenterIds: UserKey[];
}

export interface AgendaItemFinishedLog extends LogEntryBase {
  type: 'agenda-item-finished';
  chairId: UserKey;
  itemName: string;
  /** Duration in ms from when the item started to when it was advanced. */
  duration: number;
  /** Distinct users who spoke during this item. */
  participantIds: UserKey[];
  /**
   * Text serialisation of the remaining queue entries at the time the
   * agenda item was advanced, if the queue was non-empty.
   * Format: "Type: topic (username)" per line.
   */
  remainingQueue?: string;
  /**
   * Conclusion text snapshot, captured at the moment of advancement.
   * Absent (or empty) when the chair left the conclusion field blank.
   * Any `ConclusionEditedLog` for this entry replaces it.
   */
  conclusion?: string;
}

/**
 * A chair, or one of the item's presenters, corrected, added, or removed the
 * conclusion of an agenda item that had finished (see `mayEditConclusion`).
 * The log is a record of what happened, so the conclusion that this replaces
 * stays where it was: in the `agenda-item-finished` entry, or in an earlier one
 * of these. The last of them has the conclusion as it stands.
 */
export interface ConclusionEditedLog extends LogEntryBase {
  type: 'conclusion-edited';
  /**
   * Whoever made the change, who may be a presenter rather than a chair. It
   * has the same name as in other entries because saved logs use it.
   */
  chairId: UserKey;
  /**
   * The `id` of the `agenda-item-finished` entry whose conclusion this is. An
   * item that was discussed more than once has one for each time.
   */
  finishedId: string;
  /** The whole of the new conclusion. Absent when the chair removed it. */
  conclusion?: string;
}

export interface TopicDiscussedLog extends LogEntryBase {
  type: 'topic-discussed';
  chairId: UserKey;
  topicName: string;
  speakers: TopicSpeaker[];
  /** Duration in ms from the first speaker to when the topic was finalised. */
  duration: number;
}

export interface PollRanLog extends LogEntryBase {
  type: 'poll-ran';
  startChairId: UserKey;
  endChairId: UserKey;
  /**
   * The participant whose poll request the chair approved to start this
   * poll. Absent when the chair configured the poll themselves.
   */
  requesterId?: UserKey;

  /** The poll topic/question, if one was provided. */
  topic?: string;
  /** Duration in ms from poll start to poll stop. */
  duration: number;
  /** Number of distinct users who voted. */
  totalVoters: number;
  /**
   * Whether each voter could choose several options, so that the counts can
   * add up to more than `totalVoters`. Absent from entries logged before it was
   * recorded.
   */
  multiSelect?: boolean;
  /** Results: each option's label, emoji, and count, sorted by count descending. */
  results: { emoji: string; label: string; count: number }[];
}

/**
 * A chair undid Next Speaker. The log is a record of what happened, so the
 * turn that was cut short stays in it, in the topic group before this. The
 * speaker who got the floor back, if anybody had it, carries on in a new one.
 */
export interface NextSpeakerUndoneLog extends LogEntryBase {
  type: 'next-speaker-undone';
  chairId: UserKey;
}

export type LogEntry =
  | MeetingStartedLog
  | AgendaItemStartedLog
  | AgendaItemFinishedLog
  | ConclusionEditedLog
  | TopicDiscussedLog
  | PollRanLog
  | NextSpeakerUndoneLog;

/**
 * The active poll for a meeting. Present when a poll is running;
 * absent when no poll is active.
 */
export interface ActivePoll {
  /** The options for the poll. Each has an emoji, a label, and a unique ID. */
  options: PollOption[];
  /** Reactions to the poll options. */
  reactions: Reaction[];
  /** ISO timestamp when the poll was started. */
  startTime: string;
  /** The user key of the chair who started the poll. */
  startChairId: UserKey;
  /** The topic/question for the poll, if one was provided. */
  topic?: string;
  /** Whether the poll allows selecting multiple options. */
  multiSelect: boolean;
  /**
   * The participant whose poll request the chair approved to start this
   * poll (see `PollRequest`). Absent when a chair configured the poll
   * directly.
   */
  requesterId?: UserKey;
}

/**
 * A fully-configured poll that a participant has proposed and that is
 * waiting for a chair to approve. Approving it starts a poll with exactly
 * these options/topic/mode; dismissing it (or the requester withdrawing
 * it) drops it. Each user holds at most one pending request per meeting —
 * a newer request from the same user replaces their earlier one.
 */
export interface PollRequest {
  id: string;
  /** The participant who proposed the poll. */
  requesterId: UserKey;
  /** The proposed topic/question, if one was provided. */
  topic?: string;
  /** Whether the proposed poll allows selecting multiple options. */
  multiSelect: boolean;
  /** The proposed options. Each has an emoji, a label, and a unique ID. */
  options: PollOption[];
  /** ISO timestamp when the request was made. */
  requestedAt: string;
}

/**
 * The current speaker holding the floor. Generated when an agenda item
 * starts (source 'agenda') or when a queue entry is advanced (source
 * 'queue'). For agenda-sourced speakers, no queue entry backs this —
 * the struct is the sole representation of the speaker turn.
 */
export interface CurrentSpeaker {
  /**
   * Unique ID for this speaker turn. Used for advancement preconditions. A
   * turn that began as a queue entry has that entry's ID, so a `queue:edit`
   * of the entry still finds it here.
   */
  id: string;
  /** User key of the speaker. */
  userId: UserKey;
  /** Entry type describing the speaker turn. Agenda-sourced turns are always 'topic'. */
  type: QueueEntryType;
  /** The topic / message for this speaker turn. */
  topic: string;
  /**
   * Copied from the queue entry's `pending`: the speaker was called before
   * they had saved a topic for a new entry, and may still be writing it, so
   * clients go on showing a typing-indicator in place of `topic`. Cleared by
   * any `queue:edit` of the entry, and by `queue:abandon`, which both leave
   * them the floor. Set only when true.
   */
  pending?: boolean;
  /** As the queue entry's `disconnected`, while the speaker is still writing. */
  disconnected?: boolean;
  /** Copied from the queue entry's `eom`; set only when true. Never set on agenda-sourced turns. */
  eom?: boolean;
  /**
   * Copied from the queue entry's `supporters` when it was advanced; set
   * only when non-empty. +1s are only given in the queue, so from then on
   * the list can only be dropped, when the topic is reworded.
   */
  supporters?: UserKey[];
  /** Origin of this speaker turn. */
  source: 'agenda' | 'queue';
  /** ISO timestamp when this speaker took the floor. */
  startTime: string;
}

/**
 * The current topic under discussion. Set when a 'topic'-type speaker is
 * advanced; cleared when the agenda item changes. Independent of the
 * current speaker: clarifying questions and replies don't change the
 * topic.
 */
export interface CurrentTopic {
  /**
   * Turn id of the speaker who introduced this topic. Equal to the
   * `CurrentSpeaker.id` active at the moment the topic was set — the UI
   * uses this to decide whether the current speaker is still the topic
   * introducer (don't show the topic section separately) or a later
   * question or reply (do show it).
   */
  speakerId: string;
  /** User key of the topic owner (whoever introduced the topic). */
  userId: UserKey;
  /** The topic name. */
  topic: string;
  /** Copied from the introducing queue entry's `eom`; set only when true. */
  eom?: boolean;
  /** Copied from the introducing queue entry's `supporters`; set only when non-empty. */
  supporters?: UserKey[];
  /** ISO timestamp when this topic was introduced. */
  startTime: string;
}

/** Queue state for the current agenda item. */
export interface MeetingQueueState {
  /** All queue entries for the current agenda item, keyed by entry ID. */
  entries: Record<string, QueueEntry>;
  /** Ordered list of queue entry IDs for speakers waiting to speak. */
  orderedIds: string[];
  /** Whether the queue is closed to new entries from non-chair users. */
  closed: boolean;
}

/**
 * Where a meeting paused, and when. It pauses between sessions, and when a chair
 * adds an item to it after it has concluded. While an item is current, its id
 * also says how far through the agenda the meeting is; this says so while none
 * is.
 */
export interface MeetingPause {
  /**
   * ID of the agenda entry that the meeting paused after, or null for the top
   * of the agenda. It resumes with the first item after that. As a place rather
   * than a record of what was last discussed, this stays where it is when the
   * entry there is moved or deleted (see `placeOnceMoved`).
   */
  afterId: string | null;
  /**
   * ISO timestamp of when the meeting paused, which is when its last item ended,
   * even if it had concluded until an item was added.
   */
  since: string;
}

/**
 * Current context for the in-progress agenda item. Present fields depend
 * on progress: none of them are set before the meeting starts; agendaItemId
 * is set once the first agenda item is advanced to; speaker is set while
 * someone holds the floor; topic is set once a 'topic'-type turn has run.
 */
export interface CurrentContext {
  /** ID of the current agenda item, if the meeting is in progress. */
  agendaItemId?: string;
  /** ISO timestamp when the current agenda item started. */
  agendaItemStartTime?: string;
  /**
   * ISO timestamp of when the meeting first advanced past "not started".
   * Stamped on the first successful advance and never cleared, so it
   * persists across the past-final transition (when the chair advances
   * past the last item and `agendaItemId` becomes undefined again).
   * Absent only when the meeting has never been started.
   */
  startedAt?: string;
  /** Set only while the meeting is paused, when no agenda item is current. */
  paused?: MeetingPause;
  /** Who is currently holding the floor, if anyone. */
  speaker?: CurrentSpeaker;
  /** What topic is being discussed, if any. */
  topic?: CurrentTopic;
  /**
   * Speakers in the current (not-yet-finalised) topic group. Accumulated
   * as speakers are advanced; finalised into a TopicDiscussedLog entry
   * when a new topic starts or the agenda item changes.
   */
  topicSpeakers: TopicSpeaker[];
}

/**
 * How far along a meeting is. One that is paused is still in progress.
 */
export type MeetingStatus = 'not-started' | 'in-progress' | 'concluded';

/**
 * Operational / ephemeral plumbing that isn't part of the user-facing
 * domain: used by the server for lifecycle and by the client for
 * advancement-cooldown heuristics.
 */
export interface OperationalState {
  /**
   * User key of the chair who triggered the most recent speaker or agenda
   * advancement. Clients use this to distinguish self-initiated advances
   * (no cooldown) from those triggered by another chair (cooldown applied).
   */
  lastAdvancementBy?: UserKey;
  /**
   * ISO timestamp of the most recent connection event — set both when a
   * client connects and when the last client disconnects. Surfaced on the
   * admin dashboard as the "last connection" timestamp while no one is
   * currently connected. Empty when no one has ever connected.
   */
  lastConnectionTime: string;
  /**
   * ISO timestamp of the most recent interaction with the meeting: its
   * creation, or any change someone made to it (see
   * `MeetingManager.recordActivity`). Merely connecting doesn't count.
   * The server deletes the meeting `MEETING_EXPIRY_MS` after it, which the
   * Log of a concluded meeting gives the date of. It is also surfaced as
   * "last activity" on the home page's My Meetings list and the admin
   * dashboard.
   *
   * Each delta brings a client's copy up to date. What isn't sent as one, such
   * as a poll request, leaves it behind until the next.
   */
  lastActivityTime: string;
  /**
   * Highest concurrent socket-connection count ever observed for this
   * meeting. Persisted so it survives restarts. Not currently surfaced in
   * the UI — retained as a historical metric for future use.
   */
  maxConcurrent: number;
  /**
   * Monotonically increasing counter bumped on every state-mutating
   * broadcast (full-state emit *or* typed delta event). Lets a client
   * detect a missed delta — if the next delta's version skips an
   * expected value, the client requests a `state:resync`. Persists with
   * the rest of the operational state so a server restart resumes from
   * the last persisted version rather than restarting numbering.
   */
  version: number;
  /**
   * Only in a meeting that was saved while paused: the ID of the agenda entry
   * just after its place (see `MeetingPause.afterId`), or null at the end of the
   * agenda. The server adds it to what it saves, and takes it off as it starts.
   */
  pausedBeforeId?: string | null;
}

export interface MeetingState {
  id: string;
  /** ISO timestamp of when the meeting was first created. */
  createdAt: string;
  /**
   * ISO timestamp of when the meeting was soft-deleted by an admin, or
   * absent when the meeting is live. Soft-deleted meetings are hidden
   * from `My Meetings`, cannot be joined, and reject all non-admin REST
   * and socket access with a "not found" response — but they remain
   * visible to admins (rendered with a strikethrough on the Active
   * Meetings list) and can be restored. The normal 90-day retention
   * sweep keyed on `operational.lastActivityTime` is the eventual
   * reaper that hard-deletes them from the persistent store.
   */
  deletedAt?: string;
  /**
   * Chair-chosen plain-text name for the meeting, shown in the nav and the
   * Share dialog. Never empty: a meeting created without a title, or renamed
   * to an empty one, is titled with its ID. The server gives meetings
   * persisted before titles existed their ID as they're restored.
   */
  title: string;
  /**
   * Distinct UserKeys of everyone who has joined this meeting via a socket
   * connection. Unlike `users`, which accumulates anyone referenced in the
   * meeting (chairs set at creation, agenda-item presenters, queue
   * entrants, etc.), this list only grows when a user actually connects.
   * Used for the admin dashboard participant count and the exported-log
   * participant summary.
   */
  participantIds: UserKey[];
  /** Lookup map of all users who have participated in this meeting, keyed by their canonical UserKey (`${provider}:${accountId}`). */
  users: Record<UserKey, User>;
  chairIds: UserKey[];
  /**
   * Ordered list of agenda entries. May contain a mix of agenda items and
   * session headers; use the helpers in `./helpers.ts` to discriminate.
   */
  agenda: AgendaEntry[];
  /**
   * Free-form chair-authored markdown displayed above the agenda. Block
   * markdown is supported (see `validateBlockMarkdown` in `./markdown.ts`).
   * Absent / undefined means "unset" — clients render nothing in the
   * prologue slot, except for chairs, who see a placeholder.
   */
  prologue?: string;
  /**
   * Free-form chair-authored markdown displayed below the agenda. Same
   * shape and semantics as `prologue`.
   */
  epilogue?: string;
  /** Queue state: entries, ordering, and the closed flag. */
  queue: MeetingQueueState;
  /** Current-agenda-item context: speaker, topic, and timing. */
  current: CurrentContext;
  /** The active poll, if one is running. */
  poll?: ActivePoll;
  /**
   * Participant-proposed polls awaiting chair approval, oldest first.
   * Absent (never an empty array) when there are none, so meetings
   * persisted before this field existed rehydrate without migration and
   * the Firestore round-trip stays tidy. Cleared whenever the agenda
   * advances — a request is a temperature check on the *current* item.
   */
  pollRequests?: PollRequest[];
  /**
   * Points of order that have yet to be dealt with, oldest first. Absent (never
   * an empty array) when there are none, like `pollRequests`. Unlike those, they
   * outlast the agenda item that they were raised in, and can be raised before
   * the meeting starts, while it is paused, and after it concludes. Once it has
   * concluded, a client has only those that its user may see: all of them for a
   * chair, and otherwise their own.
   */
  pointsOfOrder?: PointOfOrder[];
  /** Operational plumbing (advancement attribution, last-connection tracking). */

  operational: OperationalState;
}
