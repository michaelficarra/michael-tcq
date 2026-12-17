/**
 * Wire payload schemas and event-shape types for the Socket.IO transport.
 *
 * Every client-to-server payload is described as a Zod schema so the server
 * can validate at the boundary with `Schema.safeParse(payload)` and the
 * TypeScript types are derived via `z.infer`. Authority checks (isChair,
 * isOwner) live in the handlers — they aren't shape validation.
 *
 * Keep the Zod messages user-facing: they're shown as-is in the UI when
 * the server emits an `error` event after a rejected parse.
 */

import { z } from 'zod';
import { QUEUE_ENTRY_TYPES } from './constants.js';
import { normaliseGithubUsername, canonicalUserRef, isolate, joinLines } from './helpers.js';
import { cleanBlockMarkdown, cleanInlineMarkdown, type CleanedMarkdown } from './markdown.js';
import type {
  ActivePoll,
  AgendaEntry,
  AgendaItem,
  CurrentContext,
  LogEntry,
  MeetingQueueState,
  MeetingState,
  MeetingStatus,
  PointOfOrder,
  PollRequest,
  QueueEntry,
  Reaction,
  User,
  UserKey,
} from './types.js';
import {
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_FILE_BYTES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_CHAIRS,
  MAX_CLIENT_ERROR_MESSAGE_LENGTH,
  MAX_CLIENT_ERROR_STACK_LENGTH,
  MAX_CONCLUSION_LENGTH,
  MAX_ID_LENGTH,
  MAX_IMPORT_URL_LENGTH,
  MAX_MEETING_TITLE_LENGTH,
  MAX_POLL_OPTION_EMOJI_LENGTH,
  MAX_POLL_OPTION_LABEL_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_POLL_TOPIC_LENGTH,
  MAX_PRESENTERS_PER_ITEM,
  MAX_PROLOGUE_EPILOGUE_LENGTH,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_TOPIC_LENGTH,
  MAX_SESSION_NAME_LENGTH,
  MAX_USER_HANDLE_LENGTH,
  MAX_PROVIDER_LENGTH,
  MAX_ACCOUNT_ID_LENGTH,
  MAX_USER_REF_LENGTH,
  utf8ByteLength,
} from './limits.js';

/**
 * Common envelope for every typed state-mutation delta. The `version`
 * lets clients detect missed deltas (gap between expected and received)
 * and request a `state:resync`. `users` carries every user record that is
 * new or has changed since the last delta, so that the client has one for
 * everybody that the meeting refers to. `lastActivityTime` is the meeting's
 * new `OperationalState.lastActivityTime`, absent from a delta that doesn't
 * count as activity, as when somebody has only come or gone.
 */
interface DeltaEnvelope {
  version: number;
  lastActivityTime?: string;
  users?: Record<UserKey, User>;
}

/**
 * Payload for `participant:joined`: somebody connected to the meeting for the
 * first time, or under a new name or photo, which `users` then carries.
 */
export type ParticipantJoinedDelta = DeltaEnvelope & { userId: UserKey };

/** Payload for `chairs:updated` — chair list replaced wholesale. */
export type ChairsUpdatedDelta = DeltaEnvelope & { chairIds: UserKey[] };

/**
 * Payload for `meeting:titleSet` — the meeting's new title, which is its ID
 * when a chair saved an empty one.
 */
export type MeetingTitleSetDelta = DeltaEnvelope & { value: string };

/**
 * Payload for `agenda:added` — new agenda item or session header.
 *
 * An item added after all the others pauses a meeting that had concluded, for
 * a chair to resume with it. `current` then says so, so that no page has the
 * item in a meeting that is still over. A session changes nothing but the agenda.
 *
 * `afterId` says where the entry went, mirroring the request that added
 * it: absent means it was appended, null means it went first, and an id
 * means it went just after that entry.
 */
export type AgendaAddedDelta = DeltaEnvelope & PausedPlace & { entry: AgendaEntry; afterId?: string | null };

/**
 * Payload for `agenda:edited` — replacement entry for an existing
 * agenda position. Sending the whole entry (rather than a partial diff)
 * keeps the client reducer simple and the wire size is still small
 * (~100 B) since the data shape is shallow.
 */
export type AgendaEditedDelta = DeltaEnvelope & {
  id: string;
  entry: AgendaEntry;
};

/**
 * What goes with a change to which entries the agenda has, or their order:
 * `current`, but only while the meeting is paused, as the change can be what
 * paused it (see `AgendaAddedDelta`), or can take away the entry that gives the
 * place it is paused at (see `placeWithout`).
 */
type PausedPlace = { current?: CurrentContext };

/**
 * Payload for `agenda:deleted`: the deleted entry, which is never the current
 * agenda item, as that can't be deleted.
 */
export type AgendaDeletedDelta = DeltaEnvelope & PausedPlace & { id: string };

/** Payload for `agenda:reordered` — full new ordering of agenda entry ids. */
export type AgendaReorderedDelta = DeltaEnvelope & PausedPlace & { orderedIds: string[] };

/**
 * Payload for `agenda:prologueSet` — full replacement of the agenda's
 * prologue markdown. `value` is the new string, or `undefined` when the
 * chair cleared the section. Mirrors `agenda:epilogueSet`.
 */
export type AgendaPrologueSetDelta = DeltaEnvelope & { value: string | undefined };

/** Payload for `agenda:epilogueSet` — same shape as `agenda:prologueSet`. */
export type AgendaEpilogueSetDelta = DeltaEnvelope & { value: string | undefined };

/**
 * Payload for `queue:added`. `position` is the index into
 * `queue.orderedIds` where the entry was inserted (priority-corrected
 * by the server).
 */
export type QueueAddedDelta = DeltaEnvelope & { entry: QueueEntry; position: number };

/**
 * Payload for `queue:edited` — replacement entry for an existing queue id. It
 * is sent when the entry is edited, and when its author's connection goes or
 * comes back while they are still writing its topic.
 */
export type QueueEditedDelta = DeltaEnvelope & {
  id: string;
  entry: QueueEntry;
};

/** Payload for `queue:removed`. */
export type QueueRemovedDelta = DeltaEnvelope & { id: string };

/**
 * Payload for `queue:supported` — the entry's full, updated list of +1s,
 * empty once the last is withdrawn.
 */
export type QueueSupportedDelta = DeltaEnvelope & { id: string; supporters: UserKey[] };

/**
 * Payload for `queue:reordered`: the queue's new order. `updatedEntries`
 * replaces any entries whose type changed with the move: one dropped as
 * another type (see `MeetingManager.reorderQueueEntry`), or one a chair
 * retyped that moved to keep the queue in priority order (see
 * `MeetingManager.editQueueEntry`). Replacing, rather than patching, the
 * entry carries fields the change cleared, such as `pending`.
 */
export type QueueReorderedDelta = DeltaEnvelope & {
  orderedIds: string[];
  updatedEntries?: Record<string, QueueEntry>;
};

/** Payload for `queue:closedChanged`. */
export type QueueClosedChangedDelta = DeltaEnvelope & { closed: boolean };

/**
 * Payload for `speaker:advanced`, sent when a chair calls the next speaker
 * and when one undoes that. `current` and `queue` change together
 * (next-speaker pops the queue head and updates current, and undoing it
 * does the reverse), so they travel as one delta to avoid the client
 * observing a torn state.
 * `lastAdvancementBy` mirrors the same field on `OperationalState` —
 * it's per-event metadata clients use for cooldown heuristics, so we
 * carry it on the delta rather than persisting it.
 */
export type SpeakerAdvancedDelta = DeltaEnvelope & {
  current: CurrentContext;
  queue: MeetingQueueState;
  lastAdvancementBy: UserKey;
};

/**
 * Payload for `speaker:edited`, sent when a queue entry that has since been
 * called is edited, when its author gives up on writing its topic, and when
 * their connection goes or comes back before they have. The topic is held in
 * up to 3 places in `current` (the speaker, the topic under discussion, and the
 * turn in the topic group), so they travel together.
 */
export type SpeakerEditedDelta = DeltaEnvelope & { current: CurrentContext };

/**
 * Payload for `agenda:advanced`. Bundles every field the agenda-advance
 * handler mutates: a fresh `current`; the `queue`, which is empty unless the
 * item now current had one saved with it, which it then no longer has; as
 * `finished`, the item it ended, if any, which now has its exact realised
 * `durationMs` and its conclusion; as `nextItemId`, the item that the chair
 * chose to come next, if they chose one, which is now just after `finished`;
 * and, as `continuation`, the item added to come back to `finished` later, if
 * the chair asked for one, and the entry it goes just after, once the chosen
 * item has moved. It also means that any running poll is closed, and any
 * pending poll requests are gone, as they were about that item.
 * `log:appended` goes alongside this with the accompanying log entries.
 */
export type AgendaAdvancedDelta = DeltaEnvelope & {
  current: CurrentContext;
  queue: MeetingQueueState;
  finished?: AgendaItem;
  nextItemId?: string;
  continuation?: { entry: AgendaItem; afterId: string };
  lastAdvancementBy: UserKey;
};

/**
 * Payload for `conclusion:edited`: the conclusion of an item that has finished
 * was corrected, added, or removed. `log:appended` brings the new version. The
 * item on the agenda, with that conclusion, is `entry`, unless only the log
 * keeps the conclusion, as the item has left the agenda or finished again
 * since. Without it, the delta still brings the time of the change, and any
 * user records that the log entry needs.
 */
export type ConclusionEditedDelta = DeltaEnvelope & { entry?: AgendaItem };

/** Payload for `pointOfOrder:raised`, which puts it after any others. */
export type PointOfOrderRaisedDelta = DeltaEnvelope & { pointOfOrder: PointOfOrder };

/**
 * Payload for `pointOfOrder:edited` — the whole of one whose reason has been
 * written or reworded, or whose raiser's connection has gone or come back while
 * they are still writing it.
 */
export type PointOfOrderEditedDelta = DeltaEnvelope & { pointOfOrder: PointOfOrder };

/** Payload for `pointOfOrder:supported`, as `queue:supported` is for a queue entry. */
export type PointOfOrderSupportedDelta = DeltaEnvelope & { id: string; supporters: UserKey[] };

/** Payload for `pointOfOrder:removed`: a chair has dealt with it, or its raiser has withdrawn it. */
export type PointOfOrderRemovedDelta = DeltaEnvelope & { id: string };

/**
 * Payload for `pointsOfOrder:visible`: every point of order that the recipient
 * may now see, in place of those they had. Once the meeting has concluded, only
 * chairs and its raiser may see one. So each client is sent this as the meeting
 * concludes or resumes with any up, and, in between, in place of each change to
 * one that they can't see. The latter leaves their list as it was, but brings
 * them the version and the time of the change, as any delta does.
 */
export type VisiblePointsOfOrderDelta = DeltaEnvelope & { pointsOfOrder: PointOfOrder[] };

/**
 * Payload for `poll:started`. When the poll was started by approving a
 * participant's request, `requestId` names the request that was consumed
 * so clients drop it from `pollRequests` in the same delta.
 */
export type PollStartedDelta = DeltaEnvelope & { poll: ActivePoll; requestId?: string };

/**
 * Payload for `poll:requested` — a participant proposed (or revised) a
 * poll. Replaces any earlier pending request from the same requester.
 *
 * Not a versioned delta: pending requests are only ever sent to the
 * meeting's chairs and to the requester, so they can't sit on the
 * room-wide version sequence without leaving gaps for everyone else.
 * Non-chairs never receive other participants' requests at all — not even
 * that one exists — so the list can't be used as a side channel.
 */
export interface PollRequestedEvent {
  request: PollRequest;
}

/**
 * Payload for `poll:requestRemoved` — a pending request was dismissed by
 * a chair or withdrawn by its requester. Not versioned; same audience as
 * `poll:requested`.
 */
export interface PollRequestRemovedEvent {
  id: string;
}

/** Payload for `poll:stopped`. */
export type PollStoppedDelta = DeltaEnvelope;

/** Payload for `poll:reacted` — full updated reactions array. */
export type PollReactedDelta = DeltaEnvelope & { reactions: Reaction[] };

/** The message for a string field longer than its limit (see `limits.ts`). */
const tooLongMessage = (field: string, max: number) =>
  `${field} must be at most ${max.toLocaleString('en-US')} characters.`;

/** The message for an array with more elements than its limit. */
const tooManyMessage = (things: string, max: number) => `At most ${max.toLocaleString('en-US')} ${things} are allowed.`;

/**
 * Non-empty trimmed string with a human-readable "required" message,
 * capped at `max` characters.
 */
const requiredTrimmed = (field: string, max: number, tooLong = tooLongMessage(field, max)) =>
  z.string().trim().min(1, `${field} is required.`).max(max, tooLong);

/**
 * Transform of a markdown field's text into what is stored for it (see
 * `cleanInlineMarkdown`), refusing it for the reason that `clean` gives. An
 * empty field has nothing to clean.
 */
const cleaned =
  (field: string, clean: (text: string) => CleanedMarkdown) =>
  (text: string, ctx: z.RefinementCtx): string => {
    if (text.length === 0) return text;
    const result = clean(text);
    if (result.ok) return result.value;
    ctx.addIssue({ code: 'custom', message: `${field}: ${result.reason}` });
    return z.NEVER;
  };

/**
 * Non-empty trimmed string that must also parse as inline markdown using
 * only the supported subset (see `markdown.ts`). Used for fields whose
 * value is rendered back through `InlineMarkdown` on the client.
 *
 * The pipeline is: trim → require non-empty → sanitise (escape any
 * disallowed HTML / image / bad-URL link to its literal source, and the
 * character that marks a single line as a block construct) →
 * validate residual markdown-level issues. Sanitisation runs first so
 * the validator never sees HTML-shaped problems — those become visible
 * text, not save failures. The validator still surfaces a specific
 * reason — e.g. *"Lists are not supported."* — for the issues it does
 * catch (block constructs over several lines in inline context).
 */
const markdownString = (field: string, max: number, requiredMsg = `${field} is required.`) =>
  z
    .string()
    .trim()
    .min(1, requiredMsg)
    .max(max, tooLongMessage(field, max))
    .transform(cleaned(field, cleanInlineMarkdown));

/**
 * Optional markdown string used by edit-style payloads: when the field
 * is provided it must be non-empty AND valid markdown; when omitted the
 * existing value is left unchanged.
 */
const optionalMarkdownString = (field: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${field} can’t be empty.`)
    .max(max, tooLongMessage(field, max))
    .transform(cleaned(field, cleanInlineMarkdown))
    .optional();

/**
 * The topic of a queue entry: markdown on 1 line. The app's field for it has no
 * line breaks either. `queueEntryAsText` gives each entry a line, so one in a
 * topic would pass for the start of another entry once the text is read back.
 */
const queueTopic = z.string().overwrite(joinLines).pipe(markdownString('Topic', MAX_QUEUE_TOPIC_LENGTH));

/**
 * Optional markdown string that also accepts the empty string as a way
 * to clear the value (used for `conclusion` and the poll `topic`).
 * Sanitisation + validation are skipped when empty. `.optional()` wraps
 * the whole transform chain so the property type stays optional in
 * inferred `z.object` shapes.
 */
const clearableMarkdownString = (field: string, max: number) =>
  z.string().trim().max(max, tooLongMessage(field, max)).transform(cleaned(field, cleanInlineMarkdown)).optional();

/**
 * Optional *block* markdown string that also accepts the empty string
 * as a way to clear the value. Used for the agenda prologue/epilogue,
 * which support multi-paragraph + lists + headings + the rest of the
 * block allowlist (see `markdown.ts`). Sanitisation + validation are
 * skipped when empty; `.optional()` wraps the chain so the property
 * type stays optional.
 */
const clearableBlockMarkdownString = (field: string, max: number) =>
  z.string().trim().max(max, tooLongMessage(field, max)).transform(cleaned(field, cleanBlockMarkdown)).optional();

/**
 * GitHub-username field: accepts an optional leading `@` and surrounding
 * whitespace, normalises to the bare username, then enforces non-empty.
 * The error `msg` surfaces in the UI when the field is empty after
 * normalisation (e.g. the user sent only whitespace or a bare `@`). The
 * field also carries free-text names, so it is capped at the free-text
 * handle limit rather than GitHub's own 39 characters.
 */
const githubUsername = (msg = 'Username is required.') =>
  z
    .string()
    .transform(normaliseGithubUsername)
    .pipe(z.string().min(1, msg).max(MAX_USER_HANDLE_LENGTH, tooLongMessage('A username', MAX_USER_HANDLE_LENGTH)));

/** An account, named by the 2 parts of its user key. */
const AccountSchema = z.object({
  provider: z.string().min(1).max(MAX_PROVIDER_LENGTH, tooLongMessage('Provider', MAX_PROVIDER_LENGTH)),
  accountId: z.string().min(1).max(MAX_ACCOUNT_ID_LENGTH, tooLongMessage('Account ID', MAX_ACCOUNT_ID_LENGTH)),
});

/**
 * A user reference committed from a user selector (chair/presenter inputs).
 * Two shapes:
 *   - `{ provider, accountId }` — a concrete account picked from the
 *     provider directory. Identity only: the server re-resolves it to a
 *     full profile (via the provider), so we never trust client-supplied
 *     display fields or avatar URLs.
 *   - `{ handle }` — free text the user typed without picking a suggestion.
 *     The server resolves it via the searcher's provider's handle lookup
 *     (GitHub today), falling back to an unverified placeholder.
 */
export const UserSelectionSchema = z.union([AccountSchema, z.object({ handle: githubUsername() })]);
export type UserSelection = z.infer<typeof UserSelectionSchema>;

/** Over-limit message for an agenda item's presenter list. */
const presentersTooMany = tooManyMessage('presenters per agenda item', MAX_PRESENTERS_PER_ITEM);

/** Over-limit message for a chair list. */
const chairsTooMany = tooManyMessage('chairs', MAX_CHAIRS);

/** A whole number of minutes, for an agenda item's estimate or a session's capacity. */
const agendaMinutes = (field: string) =>
  z
    .number()
    .int()
    .max(MAX_AGENDA_MINUTES, `${field} must be at most ${MAX_AGENDA_MINUTES.toLocaleString('en-US')} minutes.`);

// -- Payloads for client-to-server events --

/** The ID of something the server created, such as a queue entry, sent back to name it. */
const EntityIdSchema = z.string().max(MAX_ID_LENGTH, tooLongMessage('ID', MAX_ID_LENGTH));

const QueueEntryTypeSchema = z.enum(QUEUE_ENTRY_TYPES);

/**
 * Where a new agenda item or session goes: omitted appends it, null puts
 * it first, and an id puts it just after that entry. The server refuses
 * an id that names no entry, as another chair may have deleted it.
 */
const addedAfterId = EntityIdSchema.nullable().optional();

/** Payload for adding a new agenda item. */
export const AgendaAddPayloadSchema = z.object({
  name: markdownString('Agenda item name', MAX_AGENDA_ITEM_NAME_LENGTH),
  presenters: z.array(UserSelectionSchema).max(MAX_PRESENTERS_PER_ITEM, presentersTooMany),
  /**
   * Estimated duration in whole minutes; omit for no estimate. The server
   * stores it as `AgendaItem.durationMs`.
   */
  duration: agendaMinutes('Estimate').positive().optional(),
  afterId: addedAfterId,
});
export type AgendaAddPayload = z.infer<typeof AgendaAddPayloadSchema>;

/** Payload for deleting an agenda item. */
export const AgendaDeletePayloadSchema = z.object({
  id: EntityIdSchema,
});
export type AgendaDeletePayload = z.infer<typeof AgendaDeletePayloadSchema>;

/**
 * Payload for reordering an agenda item. The item identified by `id` is
 * moved to the position immediately after `afterId`. If `afterId` is null,
 * the item is moved to the beginning of the agenda.
 */
export const AgendaReorderPayloadSchema = z.object({
  id: EntityIdSchema,
  afterId: EntityIdSchema.nullable(),
  /**
   * The current item as the chair saw it, null if none, when the place was
   * chosen for being the next to come. The server refuses the move if another
   * chair has advanced the agenda since, as the meeting would already be past
   * that place. Omitted when the place was chosen for itself.
   */
  currentAgendaItemId: EntityIdSchema.nullable().optional(),
});
export type AgendaReorderPayload = z.infer<typeof AgendaReorderPayloadSchema>;

/**
 * Payload for editing an existing agenda item (chair only). All fields are
 * optional; omitted fields leave that attribute unchanged. `duration` is in
 * whole minutes (stored as `AgendaItem.durationMs`); `null`, 0, or a
 * negative value explicitly clears a previously-set duration. Clients omit
 * whatever the chair didn't change, so that an edit can't undo what another
 * chair has changed since the form was opened, or replace a completed item's
 * exact realised duration by its rounded display value.
 */
export const AgendaEditPayloadSchema = z.object({
  id: EntityIdSchema,
  name: optionalMarkdownString('Agenda item name', MAX_AGENDA_ITEM_NAME_LENGTH),
  // Omitted = unchanged; an empty array explicitly clears the presenter list.
  presenters: z.array(UserSelectionSchema).max(MAX_PRESENTERS_PER_ITEM, presentersTooMany).optional(),
  duration: agendaMinutes('Estimate').nullable().optional(),
});
export type AgendaEditPayload = z.infer<typeof AgendaEditPayloadSchema>;

/**
 * Payload for setting (or clearing) the agenda prologue (chair only).
 * Empty string clears the section — server normalises empty/whitespace
 * to "no prologue" and broadcasts the cleared state to all clients.
 */
export const AgendaSetProloguePayloadSchema = z.object({
  prologue: clearableBlockMarkdownString('Prologue', MAX_PROLOGUE_EPILOGUE_LENGTH),
});
export type AgendaSetProloguePayload = z.infer<typeof AgendaSetProloguePayloadSchema>;

/** Payload for setting (or clearing) the agenda epilogue (chair only). */
export const AgendaSetEpiloguePayloadSchema = z.object({
  epilogue: clearableBlockMarkdownString('Epilogue', MAX_PROLOGUE_EPILOGUE_LENGTH),
});
export type AgendaSetEpiloguePayload = z.infer<typeof AgendaSetEpiloguePayloadSchema>;

/** Payload for adding a new session header (chair only). */
export const SessionAddPayloadSchema = z.object({
  name: markdownString('Session name', MAX_SESSION_NAME_LENGTH),
  /** Capacity in minutes — positive integer. */
  capacity: agendaMinutes('Capacity').positive(),
  afterId: addedAfterId,
});
export type SessionAddPayload = z.infer<typeof SessionAddPayloadSchema>;

/**
 * Payload for editing an existing session header (chair only). All fields
 * are optional; omitted fields leave that attribute unchanged.
 */
export const SessionEditPayloadSchema = z.object({
  id: EntityIdSchema,
  name: optionalMarkdownString('Session name', MAX_SESSION_NAME_LENGTH),
  capacity: agendaMinutes('Capacity').positive().optional(),
});
export type SessionEditPayload = z.infer<typeof SessionEditPayloadSchema>;

/** Payload for deleting a session header. */
export const SessionDeletePayloadSchema = z.object({
  id: EntityIdSchema,
});
export type SessionDeletePayload = z.infer<typeof SessionDeletePayloadSchema>;

/**
 * Payload for editing an existing queue entry: its topic, its type, or both. Any
 * edit counts as its author having finished writing it, so one of neither is
 * refused.
 */
export const QueueEditPayloadSchema = z
  .object({
    id: EntityIdSchema,
    topic: queueTopic.optional(),
    type: QueueEntryTypeSchema.optional(),
  })
  .refine(({ topic, type }) => topic !== undefined || type !== undefined, {
    message: 'An edit needs a topic or a type',
  });
export type QueueEditPayload = z.infer<typeof QueueEditPayloadSchema>;

/**
 * Payload for adding the current user to the queue. Adding entries on
 * someone else's behalf goes through `queue:restore` instead.
 */
export const QueueAddPayloadSchema = z.object({
  type: QueueEntryTypeSchema,
  /**
   * The entry's topic. Optional: when omitted, the server uses the default
   * topic for the type (see `QUEUE_ENTRY_DEFAULT_TOPICS`). The interactive
   * add path leaves this off because the author hasn't typed anything yet.
   */
  topic: queueTopic.optional(),
  /**
   * When true, the entry is added in the "pending initial edit" state — its
   * topic is shown to all participants as a typing-indicator (bouncing dots)
   * until the author finalises it with a `queue:edit`.
   */
  pending: z.boolean().optional(),
  /**
   * Precondition for `type: 'reply'` — the `speakerId` of the CurrentTopic
   * the client saw when the user initiated the reply. The server rejects the
   * add when this doesn't match the current topic's speakerId (i.e. the
   * chair advanced to a different topic, or the agenda moved on and cleared
   * the topic). `null` means the client saw no topic. Ignored for non-reply
   * types.
   */
  currentTopicSpeakerId: EntityIdSchema.nullable().optional(),
});
export type QueueAddPayload = z.infer<typeof QueueAddPayloadSchema>;

/** One line of a Restore queue paste, or of a queue saved with an agenda item. */
const QueueRestoreEntrySchema = z.object({
  type: QueueEntryTypeSchema,
  topic: queueTopic,
  /**
   * Who the entry is for. Either a bare GitHub handle / free-text name, or
   * a provider-qualified `provider:accountId` key (what Copy queue writes
   * for the users of every other provider); the server
   * (`resolveUserRef`) branches on the colon and falls back to a
   * placeholder for an unknown ref. When omitted, the entry is the
   * restoring chair's own. The validator only strips an `@`/whitespace and
   * requires non-emptiness — deliberately not the GitHub charset, so keys
   * and free-text names both pass.
   */
  asUsername: githubUsername().optional(),
});

/**
 * Payload for "Restore queue" (chair only): re-add a previously copied
 * queue, entry by entry, on behalf of the original authors. Sent as one
 * message so a restore is a single action rather than a burst of
 * `queue:add`s, and so the server can accept or reject it as a whole.
 */
export const QueueRestorePayloadSchema = z.object({
  entries: z
    .array(QueueRestoreEntrySchema)
    .min(1, 'There’s nothing to restore.')
    .max(MAX_QUEUE_ENTRIES, tooManyMessage('queue entries', MAX_QUEUE_ENTRIES)),
});
export type QueueRestorePayload = z.infer<typeof QueueRestorePayloadSchema>;

/**
 * Payload for replacing the queue saved with an agenda item (chair only; see
 * `AgendaItem.savedQueue`), in full. No entries leaves the item without one.
 * Like a `queue:restore`, it can be too large to send, which the client checks.
 */
export const AgendaSetSavedQueuePayloadSchema = z.object({
  id: EntityIdSchema,
  entries: z.array(QueueRestoreEntrySchema).max(MAX_QUEUE_ENTRIES, tooManyMessage('queue entries', MAX_QUEUE_ENTRIES)),
});
export type AgendaSetSavedQueuePayload = z.infer<typeof AgendaSetSavedQueuePayloadSchema>;

/** Payload for removing a queue entry. */
export const QueueRemovePayloadSchema = z.object({
  id: EntityIdSchema,
});
export type QueueRemovePayload = z.infer<typeof QueueRemovePayloadSchema>;

/** Payload for giving up on writing a new queue entry's topic. */
export const QueueAbandonPayloadSchema = z.object({
  id: EntityIdSchema,
});
export type QueueAbandonPayload = z.infer<typeof QueueAbandonPayloadSchema>;

/**
 * Payload for giving or withdrawing a +1 on an EOM queue entry. It names
 * the state the sender wants rather than toggling, so a repeated or
 * replayed message changes nothing.
 */
export const QueueSupportPayloadSchema = z.object({
  id: EntityIdSchema,
  supported: z.boolean(),
});
export type QueueSupportPayload = z.infer<typeof QueueSupportPayloadSchema>;

/** Payload for opening or closing the queue to non-chair entries. */
export const QueueSetClosedPayloadSchema = z.object({
  closed: z.boolean(),
});
export type QueueSetClosedPayload = z.infer<typeof QueueSetClosedPayloadSchema>;

/**
 * Payload for reordering a queue entry: move it to just after `afterId`
 * (or to the top when null), as an entry of `type`. The type travels with
 * the move because the same place can take two: an entry dropped between a
 * run of Replies and a run of New Topics ends the Replies if it was dropped
 * above the New Topics header, or starts the New Topics if below it. Chairs
 * may move any entry; participants only their own, within the limits of
 * `queueMoveError`.
 */
export const QueueReorderPayloadSchema = z.object({
  id: EntityIdSchema,
  afterId: EntityIdSchema.nullable(),
  type: QueueEntryTypeSchema,
});
export type QueueReorderPayload = z.infer<typeof QueueReorderPayloadSchema>;

/**
 * Payload for raising a point of order, as the current user. With a `reason`,
 * as from a saved topic, it is raised complete. Without one, it is `pending`:
 * its raiser goes on to write the reason, and sends it with
 * `pointOfOrder:edit`.
 */
export const PointOfOrderRaisePayloadSchema = z.object({
  reason: optionalMarkdownString('Reason', MAX_QUEUE_TOPIC_LENGTH),
});
export type PointOfOrderRaisePayload = z.infer<typeof PointOfOrderRaisePayloadSchema>;

/** Payload for writing, or rewording, the reason for the sender's own point of order. */
export const PointOfOrderEditPayloadSchema = z.object({
  id: EntityIdSchema,
  reason: markdownString('Reason', MAX_QUEUE_TOPIC_LENGTH),
});
export type PointOfOrderEditPayload = z.infer<typeof PointOfOrderEditPayloadSchema>;

/** Payload for giving or withdrawing a +1 on a point of order, as `queue:support` does on a queue entry. */
export const PointOfOrderSupportPayloadSchema = z.object({
  id: EntityIdSchema,
  supported: z.boolean(),
});
export type PointOfOrderSupportPayload = z.infer<typeof PointOfOrderSupportPayloadSchema>;

/** Payload for taking down a point of order. */
export const PointOfOrderRemovePayloadSchema = z.object({
  id: EntityIdSchema,
});
export type PointOfOrderRemovePayload = z.infer<typeof PointOfOrderRemovePayloadSchema>;

/** Payload for giving up on writing the reason for a new point of order. */
export const PointOfOrderAbandonPayloadSchema = z.object({
  id: EntityIdSchema,
});
export type PointOfOrderAbandonPayload = z.infer<typeof PointOfOrderAbandonPayloadSchema>;

/**
 * Payload for starting a poll with custom options. Each option has an emoji
 * and a human-readable label. The server assigns unique IDs. Minimum 2
 * options are required.
 */
export const PollStartPayloadSchema = z.object({
  topic: clearableMarkdownString('Poll topic', MAX_POLL_TOPIC_LENGTH),
  multiSelect: z.boolean().optional(),
  options: z
    .array(
      z.object({
        emoji: requiredTrimmed(
          'Each option must have an emoji and a label.',
          MAX_POLL_OPTION_EMOJI_LENGTH,
          tooLongMessage('A poll option emoji', MAX_POLL_OPTION_EMOJI_LENGTH),
        ),
        label: requiredTrimmed(
          'Each option must have an emoji and a label.',
          MAX_POLL_OPTION_LABEL_LENGTH,
          tooLongMessage('A poll option label', MAX_POLL_OPTION_LABEL_LENGTH),
        ),
      }),
    )
    .min(2, 'At least 2 poll options are required.')
    .max(MAX_POLL_OPTIONS, tooManyMessage('poll options', MAX_POLL_OPTIONS)),
});
export type PollStartPayload = z.infer<typeof PollStartPayloadSchema>;

/**
 * Payload for proposing a poll for chair approval. Identical in shape to
 * `PollStartPayloadSchema` — a request is a fully-configured poll that
 * simply hasn't been started yet.
 */
export const PollRequestPayloadSchema = PollStartPayloadSchema;
export type PollRequestPayload = z.infer<typeof PollRequestPayloadSchema>;

/** Payload for dismissing (or withdrawing) a pending poll request by ID. */
export const PollRequestIdPayloadSchema = z.object({
  id: EntityIdSchema,
});
export type PollRequestIdPayload = z.infer<typeof PollRequestIdPayloadSchema>;

/**
 * Payload for approving a pending poll request. The chair reviews the
 * request in the poll setup form and may edit it before approving, so
 * every `PollStartPayload` field is accepted as an optional override;
 * anything omitted falls back to what the requester proposed. Overrides
 * go through the same validation as `poll:start`.
 */
export const PollApproveRequestPayloadSchema = PollStartPayloadSchema.partial().extend({
  id: EntityIdSchema,
});
export type PollApproveRequestPayload = z.infer<typeof PollApproveRequestPayloadSchema>;

/**
 * Payload for choosing an option of the running poll, or withdrawing the
 * choice. Like `QueueSupportPayloadSchema`, it names the state the sender wants
 * rather than toggling, so a repeated message changes nothing.
 */
export const PollReactPayloadSchema = z.object({
  optionId: EntityIdSchema,
  reacted: z.boolean(),
});
export type PollReactPayload = z.infer<typeof PollReactPayloadSchema>;

/**
 * A meeting title: plain text, trimmed, and capped. The empty string means
 * "untitled" — it clears the title on rename and is ignored on creation.
 */
const MeetingTitleSchema = z
  .string()
  .trim()
  .max(MAX_MEETING_TITLE_LENGTH, tooLongMessage('Meeting title', MAX_MEETING_TITLE_LENGTH));

/**
 * Payload for renaming the meeting (chair only). An empty title resets it to
 * the meeting's ID.
 */
export const MeetingSetTitlePayloadSchema = z.object({
  title: MeetingTitleSchema,
});
export type MeetingSetTitlePayload = z.infer<typeof MeetingSetTitlePayloadSchema>;

/** Payload for making somebody a chair. */
export const ChairAddPayloadSchema = z.object({ user: UserSelectionSchema });
export type ChairAddPayload = z.infer<typeof ChairAddPayloadSchema>;

/** Payload for removing a chair, named by their account. */
export const ChairRemovePayloadSchema = AccountSchema;
export type ChairRemovePayload = z.infer<typeof ChairRemovePayloadSchema>;

/**
 * Payload for advancing to the next speaker, and for undoing that. Includes
 * the CurrentSpeaker id seen by the client as a precondition — the server
 * rejects if another chair already changed the current speaker.
 */
export const NextSpeakerPayloadSchema = z.object({
  currentSpeakerEntryId: EntityIdSchema.nullable(),
});
export type NextSpeakerPayload = z.infer<typeof NextSpeakerPayloadSchema>;

/**
 * Payload for advancing to the next agenda item. Includes the current
 * agenda item id as a precondition — the server rejects if another chair
 * already advanced to a different agenda item.
 */
export const NextAgendaItemPayloadSchema = z.object({
  currentAgendaItemId: EntityIdSchema.nullable(),
  /**
   * Conclusion text for the outgoing agenda item, captured from the
   * confirmation dialog. Empty string clears any previously stored
   * conclusion. Omitted when the meeting is being started (no outgoing
   * item) — the server ignores it in that case.
   */
  conclusion: clearableMarkdownString('Conclusion', MAX_CONCLUSION_LENGTH),
  /**
   * Asks for an item to be added to come back to the outgoing one later, with
   * its presenters and what is left of its queue (see `AgendaItem.savedQueue`).
   * The server names it (see `continuationName`), puts it just after the entry
   * `afterId`, and refuses the whole step if it can't. Ignored, like the
   * conclusion, when there is no outgoing item.
   */
  continuation: z
    .object({
      afterId: EntityIdSchema,
      /** Its estimate in whole minutes; omit for no estimate. */
      duration: agendaMinutes('Estimate').positive().optional(),
    })
    .optional(),
  /**
   * The item to come next, if the chair chose one, in place of whichever does by
   * the agenda. The server moves it to just after the outgoing item, so it
   * starts at once, even where the meeting would otherwise have paused. It
   * refuses the whole step if the item is no longer to come. Ignored, like the
   * conclusion, when there is no outgoing item.
   */
  nextItemId: EntityIdSchema.optional(),
});
export type NextAgendaItemPayload = z.infer<typeof NextAgendaItemPayloadSchema>;

/** Payload for changing the conclusion of an agenda item that has finished. */
export const ConclusionEditPayloadSchema = z.object({
  /** The ID of the `agenda-item-finished` log entry whose conclusion it is. */
  finishedId: EntityIdSchema,
  /**
   * The ID of the log entry with the version of the conclusion that the sender
   * last saw: `finishedId`, or the last `conclusion-edited` entry for it. The
   * server refuses the edit if there has been another since, so that nobody
   * can replace what somebody else wrote without knowing.
   */
  latestId: EntityIdSchema,
  /** The whole of the new conclusion. An empty string removes it. */
  conclusion: clearableMarkdownString('Conclusion', MAX_CONCLUSION_LENGTH).unwrap(),
});
export type ConclusionEditPayload = z.infer<typeof ConclusionEditPayloadSchema>;

/**
 * The server's answer to a message sent with an `Ack`. On success, `ok` is
 * true. On rejection, `ok` is false with an error message.
 */
export interface AdvanceResponse {
  ok: boolean;
  /**
   * Why the message was refused, to show its sender. Absent when `ok` is false
   * only for a `queue:next` that another advance beat, whose sender is sent
   * the meeting instead, which shows them what happened.
   */
  error?: string;
  /**
   * Sent for a `queue:next` that can be undone: the id of the turn it began,
   * or null if it only ended one. Absent when it changed nothing, as nobody
   * was speaking or queued.
   */
  turnId?: string | null;
  /**
   * Sent for a `queue:add`: the id of the entry it added. So the window that
   * added it, and no other that its author has open, can let them write its
   * topic.
   */
  entryId?: string;
  /** Sent for a `pointOfOrder:raise`: the id of the new one, for the same reason. */
  pointOfOrderId?: string;
}

/**
 * Socket.IO acknowledgement callback, through which the server answers a
 * message. Every message that carries something its sender typed takes one,
 * so that the form it was typed in can stay open until it is accepted.
 */
export type Ack = (response: AdvanceResponse) => void;

// -- REST payloads --

/** POST /api/meetings — create a new meeting. */
export const CreateMeetingBodySchema = z.object({
  chairs: z.array(UserSelectionSchema).min(1, 'At least 1 chair is required.').max(MAX_CHAIRS, chairsTooMany),
  title: MeetingTitleSchema.optional(),
});
export type CreateMeetingBody = z.infer<typeof CreateMeetingBodySchema>;

/**
 * The ID that a page gives an error in the app, in the form that Sentry has
 * for its events, as the error has the same one there if it is sent on.
 */
export const ClientErrorEventIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

/** POST /api/client-errors — tell the server of an error in the app in this browser, for its log. */
export const ClientErrorBodySchema = z.object({
  /** Whether a component couldn't be rendered, nothing caught the error, or nothing handled a promise's rejection. */
  kind: z.enum(['render', 'uncaught', 'rejection']),
  message: z.string().max(MAX_CLIENT_ERROR_MESSAGE_LENGTH),
  stack: z.string().max(MAX_CLIENT_ERROR_STACK_LENGTH).optional(),
  /** The components that the error was in, innermost first. */
  componentStack: z.string().max(MAX_CLIENT_ERROR_STACK_LENGTH).optional(),
  /** The path of the page. */
  path: z.string().max(MAX_CLIENT_ERROR_MESSAGE_LENGTH),
  /** Finds the error in Sentry, and finds this entry from there. */
  eventId: ClientErrorEventIdSchema.optional(),
});
export type ClientErrorBody = z.infer<typeof ClientErrorBodySchema>;

/** POST /api/dev/switch-user — switch the mock identity (dev mode only). */
export const SwitchUserBodySchema = z.object({
  username: githubUsername('Username is required.'),
});
export type SwitchUserBody = z.infer<typeof SwitchUserBodySchema>;

/** Says which field an entry of `kind` in an agenda document can't have, and leaves its other faults to their fields. */
const unknownField = (kind: string) => (issue: { code: string; keys?: string[] }) =>
  issue.code === 'unrecognized_keys' ? `“${isolate(issue.keys?.[0] ?? '')}” isn’t a field of a ${kind}.` : undefined;

const DOCUMENT_CAPACITY = 'Session capacity must be a positive whole number of minutes.';

/** A session in an agenda document. Its `capacity` is in whole minutes. */
const agendaDocumentSession = z.strictObject(
  {
    type: z.literal('session'),
    name: z.string('Session name is required.').trim().min(1, 'Session name is required.'),
    capacity: z.number(DOCUMENT_CAPACITY).int(DOCUMENT_CAPACITY).positive(DOCUMENT_CAPACITY),
  },
  { error: unknownField('session') },
);

const DOCUMENT_PRESENTERS = 'Presenters must be a list of names.';
const DOCUMENT_DURATION = 'Duration must be a positive number of minutes.';

/**
 * An item in an agenda document. Hand-written documents give its `duration` in
 * whole minutes, but fractions are accepted because the export writes a
 * completed item's exact realised duration unrounded, so that re-importing it
 * reproduces the same session totals.
 */
const agendaDocumentTopic = z.strictObject(
  {
    type: z.literal('topic'),
    name: z.string('Topic name is required.').trim().min(1, 'Topic name is required.'),
    presenters: z
      .array(z.string(DOCUMENT_PRESENTERS).trim().min(1, DOCUMENT_PRESENTERS), DOCUMENT_PRESENTERS)
      .optional(),
    duration: z.number(DOCUMENT_DURATION).positive(DOCUMENT_DURATION).optional(),
  },
  { error: unknownField('topic') },
);

/**
 * An agenda as a document, which an export writes, a file import reads, and an
 * import from a URL is turned into: an array of entries, each discriminated by
 * `type` as either a session header or a topic, as flat as the agenda itself.
 * There is no nesting and no field aliasing, and unknown fields are rejected.
 * The messages are for whoever wrote the document, and the server adds which
 * entry is at fault (see `parseAgendaDocument`). It checks the sizes of what is
 * in each entry separately (see `importLimitError`).
 */
export const AgendaDocumentSchema = z
  .array(
    z.discriminatedUnion('type', [agendaDocumentSession, agendaDocumentTopic], 'Type must be “session” or “topic”.'),
    'An agenda must be a list of entries.',
  )
  .min(1, 'At least 1 entry is required.');
export type AgendaDocumentEntry = z.infer<typeof AgendaDocumentSchema>[number];

/** POST /api/meetings/:id/read-agenda — read the agenda at a URL, for a chair to choose what to add from it. */
export const ReadAgendaBodySchema = z.object({
  url: requiredTrimmed('URL', MAX_IMPORT_URL_LENGTH),
});
export type ReadAgendaBody = z.infer<typeof ReadAgendaBodySchema>;

/** POST /api/meetings/:id/read-agenda-file — the same of a JSON file. */
export const ReadAgendaFileBodySchema = z.object({
  source: z
    .string()
    .trim()
    .min(1, 'Agenda file source is required.')
    .refine((source) => utf8ByteLength(source) <= MAX_AGENDA_FILE_BYTES, {
      message: `Couldn’t import the agenda, as it’s larger than ${MAX_AGENDA_FILE_BYTES / 1024} KB.`,
    }),
});
export type ReadAgendaFileBody = z.infer<typeof ReadAgendaFileBodySchema>;

/** The answer to either of those. */
export interface ReadAgendaResponse {
  entries: AgendaDocumentEntry[];
}

/** POST /api/meetings/:id/import-agenda — add the entries that a chair has chosen from an agenda that was read. */
export const ImportAgendaBodySchema = z.object({
  entries: AgendaDocumentSchema.max(MAX_AGENDA_ENTRIES, `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`),
  /** When true, place imported items into existing sessions that still have capacity. */
  slotIntoSessions: z.boolean().optional(),
});
export type ImportAgendaBody = z.infer<typeof ImportAgendaBodySchema>;

/**
 * An admin/premium user reference. Accepts either:
 *   - a bare GitHub handle (GitHub's login rules: 1–39 chars, alphanumeric
 *     or hyphen, no leading/trailing hyphen; a leading `@` is stripped), or
 *   - a provider-qualified id `provider:rest` (provider is `[a-z][a-z0-9-]*`;
 *     `rest` is a non-empty, whitespace-free account id — or, for `github:`,
 *     a handle).
 * Rejects obvious garbage at the API boundary; outputs the canonical form
 * (`canonicalUserRef`) stored and compared server-side.
 */
const userRef = z
  .string()
  .max(MAX_USER_REF_LENGTH, tooLongMessage('A username or provider:id', MAX_USER_REF_LENGTH))
  .superRefine((raw, ctx) => {
    const ref = canonicalUserRef(raw);
    if (ref === null) {
      ctx.addIssue({ code: 'custom', message: 'A username or provider:id is required.' });
      return;
    }
    const colon = ref.indexOf(':');
    if (colon === -1) {
      if (ref.length > 39 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(ref)) {
        ctx.addIssue({ code: 'custom', message: 'That isn’t a GitHub username.' });
      }
      return;
    }
    const provider = ref.slice(0, colon);
    const rest = ref.slice(colon + 1);
    if (!/^[a-z][a-z0-9-]*$/.test(provider))
      ctx.addIssue({ code: 'custom', message: `“${isolate(provider)}” isn’t the name of a provider.` });
    if (rest.length === 0 || /\s/.test(rest))
      ctx.addIssue({ code: 'custom', message: `“${isolate(rest)}” isn’t an account ID.` });
  })
  .transform((raw) => canonicalUserRef(raw) as string);

/**
 * POST /api/admin/premium-users — add a user to the premium tier list.
 * Admin only; idempotent (re-adding an existing entry is a no-op success).
 * Accepts a GitHub handle or a provider-qualified id (see `userRef`).
 */
export const PremiumUserBodySchema = z.object({
  username: userRef,
});
export type PremiumUserBody = z.infer<typeof PremiumUserBodySchema>;

/**
 * One entry in the premium-user list: the canonical stored reference plus a
 * best-effort resolved profile for display. `ref` is the stable, lowercased
 * canonical form (a bare GitHub handle or `provider:accountId`) used as the
 * identity key for add/remove; `user` is the resolved `User` (real display
 * name + avatar where the provider could be reached, otherwise a display-only
 * fallback built from the ref) used to render the badge.
 */
export interface PremiumUser {
  ref: string;
  user: User;
}

/**
 * Shape of the responses from the admin premium-user endpoints. `users` is
 * sorted lexicographically by `ref` (the canonical lowercased form) so clients
 * can rely on a stable order for change detection.
 */
export interface PremiumUsersResponse {
  users: PremiumUser[];
}

/**
 * One entry in the `GET /api/my-meetings` response: a meeting the caller is
 * associated with, which the home page lists by its `status`, and as live while
 * anyone is connected to it and it hasn't concluded.
 */
export interface MyMeetingSummary {
  id: string;
  title: string;
  /** ISO timestamp of the meeting's most recent interaction. */
  lastActivity: string;
  /** Number of sockets connected to the meeting right now. */
  currentConnections: number;
  /** Which of the home page's lists the meeting is in. */
  status: MeetingStatus;
  /** Name (inline markdown) of the agenda item under discussion; absent while none is. */
  currentAgendaItemName?: string;
  /**
   * The caller's role in the meeting: `'chair'` if they chair it, otherwise
   * `'presenter'` if they present any of its agenda items. Absent for anyone
   * else, such as someone who only joined or queued.
   */
  role?: 'chair' | 'presenter';
}

/**
 * The `GET /api/meetings/:id/preview` response: what the sign-in page shows
 * someone who followed a meeting's link while signed out. Anyone who has the
 * link can read it without signing in, so it holds only what the page needs to
 * show that the link is the right one.
 */
export interface MeetingPreview {
  title: string;
  /**
   * Number of sockets connected to the meeting right now. Absent unless the
   * meeting is live, which, as on the home page, means that anyone is
   * connected and that it hasn't concluded.
   */
  liveConnections?: number;
}

// -- Event interfaces --

/** Entries added to a meeting's log, in order. */
export interface LogAppended {
  /**
   * The id of the entry they follow, or null if they are the first. A client
   * whose own last entry is another has missed something, and fetches what it
   * lacks from `GET /api/meetings/:id/log?since=<id>`.
   */
  afterId: string | null;
  entries: LogEntry[];
}

/**
 * Every change to a meeting that its clients are sent, by the name of its
 * event. Each carries a per-meeting monotonic `version` (see
 * `OperationalState.version`), which shows a client when it has missed one
 * (see `followMeeting`).
 *
 * To add a change, name it here and say how it's applied in `applyDelta`, and
 * everything that sends, receives, or tests changes follows.
 */
export interface MeetingDeltas {
  'participant:joined': ParticipantJoinedDelta;
  'chairs:updated': ChairsUpdatedDelta;
  'meeting:titleSet': MeetingTitleSetDelta;
  'agenda:added': AgendaAddedDelta;
  'agenda:edited': AgendaEditedDelta;
  'agenda:deleted': AgendaDeletedDelta;
  'agenda:reordered': AgendaReorderedDelta;
  'agenda:prologueSet': AgendaPrologueSetDelta;
  'agenda:epilogueSet': AgendaEpilogueSetDelta;
  'queue:added': QueueAddedDelta;
  'queue:edited': QueueEditedDelta;
  'queue:removed': QueueRemovedDelta;
  'queue:supported': QueueSupportedDelta;
  'queue:reordered': QueueReorderedDelta;
  'queue:closedChanged': QueueClosedChangedDelta;
  'speaker:advanced': SpeakerAdvancedDelta;
  'speaker:edited': SpeakerEditedDelta;
  'agenda:advanced': AgendaAdvancedDelta;
  'conclusion:edited': ConclusionEditedDelta;
  'pointOfOrder:raised': PointOfOrderRaisedDelta;
  'pointOfOrder:edited': PointOfOrderEditedDelta;
  'pointOfOrder:supported': PointOfOrderSupportedDelta;
  'pointOfOrder:removed': PointOfOrderRemovedDelta;
  'pointsOfOrder:visible': ForViewer<VisiblePointsOfOrderDelta>;
  'poll:started': PollStartedDelta;
  'poll:stopped': PollStoppedDelta;
  'poll:reacted': PollReactedDelta;
}

export type DeltaEventName = keyof MeetingDeltas;

type DeltaEvents = { [E in DeltaEventName]: (delta: MeetingDeltas[E]) => void };

declare const madeForViewer: unique symbol;

/**
 * Something the server has made for the client it sends it to, or for any
 * client, leaving out what they mustn't see, such as other people's poll
 * requests. Only the server's `decorateMeetingForClient`,
 * `emitToPollRequestAudience`, and `visiblePointsOfOrder` make one, so that it
 * can't send anything else in its place. To a client, it is what it would
 * otherwise be.
 */
export type ForViewer<T> = T & { readonly [madeForViewer]: true };

/** Events the server sends to connected clients. */
export interface ServerToClientEvents extends DeltaEvents {
  /**
   * Full meeting state — sent on initial join, on automatic reconnect,
   * and in response to a client-initiated `state:resync` request. The
   * realtime mutation path uses the typed delta events further down
   * this interface; `state` is reserved for the resync codepath.
   */
  state: (state: ForViewer<MeetingState>) => void;

  /** Error message — sent when a client action fails validation. */
  error: (message: string) => void;

  /**
   * Current socket-connection count for the meeting room. Sent to every
   * socket in the room after a join or disconnect. Counts socket
   * connections (not unique users), so multiple tabs from the same user
   * each contribute 1.
   */
  activeConnections: (count: number) => void;

  /**
   * The revision (`K_REVISION`) of the deploy this server process came
   * from, sent once per socket on join. Every deploy restarts the server
   * under a new revision, so a client that reconnects to a revision other
   * than the first it heard knows that its page is from before the deploy,
   * and reloads. `revision` is `null` when the server wasn't deployed, as
   * in local development.
   */
  'server:revision': (info: { revision: string | null }) => void;

  /**
   * Sent to everyone in a meeting whenever something is added to its log.
   * Not part of the versioned delta stream, as the log isn't part of
   * `MeetingState`: `afterId` says where the entries belong instead.
   */
  'log:appended': (appended: LogAppended) => void;

  // ---- Unversioned, audience-scoped (chairs + requester only) ----
  'poll:requested': (event: ForViewer<PollRequestedEvent>) => void;
  'poll:requestRemoved': (event: ForViewer<PollRequestRemovedEvent>) => void;
}

/** Events clients send to the server. */
export interface ClientToServerEvents {
  /**
   * Request a full-state replay. Sent when a delta event arrives with a
   * `version` greater than `lastSeen + 1` — i.e. the client missed at
   * least one delta and needs to resync. The server responds by emitting
   * `state` with the current full `MeetingState` (including the latest
   * `operational.version`) to just the requesting socket.
   */
  'state:resync': () => void;

  /** Edit an existing agenda item (chair only). */
  'agenda:edit': (payload: AgendaEditPayload, ack?: Ack) => void;

  /**
   * Make somebody a chair, or stop them being one. Chair or admin only, and
   * only an admin may remove themselves. Each changes 1 chair, rather than
   * sending the whole list, so that chairs who change it at the same time
   * don't undo each other's changes.
   */
  'meeting:addChair': (payload: ChairAddPayload) => void;
  'meeting:removeChair': (payload: ChairRemovePayload) => void;

  /**
   * Rename the meeting, or reset its title to the meeting's ID by sending an
   * empty string. Chair only. The server trims the title and broadcasts the
   * resulting title in a `meeting:titleSet` delta.
   */
  'meeting:setTitle': (payload: MeetingSetTitlePayload, ack?: Ack) => void;

  /**
   * Edit an existing queue entry (owner or chair). When the targeted
   * entry is in the "pending initial-edit" state, the server additionally
   * clears the `pending` flag — editing the topic constitutes finalising.
   *
   * An entry can be edited until its turn on the floor ends, so that whoever
   * is called while writing can finish. Once it has been called, only its
   * topic can change. With neither a topic nor a type, the edit finalises a
   * pending entry with the default topic for its type.
   */
  'queue:edit': (payload: QueueEditPayload, ack?: Ack) => void;

  /** Add a new agenda item (chair only). */
  'agenda:add': (payload: AgendaAddPayload, ack?: Ack) => void;

  /**
   * Replace the queue saved with an agenda item (chair only). Refused for the
   * current item, whose queue is the meeting's.
   */
  'agenda:setSavedQueue': (payload: AgendaSetSavedQueuePayload, ack?: Ack) => void;

  /** Delete an agenda item by ID (chair only). */
  'agenda:delete': (payload: AgendaDeletePayload) => void;

  /**
   * Reorder an agenda entry (item or session) to a new position (chair
   * only). Items and sessions share the same id-space and the same
   * reorder protocol.
   */
  'agenda:reorder': (payload: AgendaReorderPayload) => void;

  /**
   * Set (or clear, by sending an empty string) the agenda prologue —
   * free-form chair-authored markdown displayed above the agenda. Chair
   * only. The server normalises empty/whitespace-only input to "cleared"
   * and broadcasts an `agenda:prologueSet` delta with `value: undefined`.
   */
  'agenda:setPrologue': (payload: AgendaSetProloguePayload, ack?: Ack) => void;

  /** Set (or clear) the agenda epilogue. Same shape as `agenda:setPrologue`. */
  'agenda:setEpilogue': (payload: AgendaSetEpiloguePayload, ack?: Ack) => void;

  /** Add a new session header (chair only), at the end of the agenda unless `afterId` says where. */
  'session:add': (payload: SessionAddPayload, ack?: Ack) => void;

  /** Edit an existing session header (chair only). */
  'session:edit': (payload: SessionEditPayload, ack?: Ack) => void;

  /**
   * Delete a session header by ID (chair only). Does not delete the
   * agenda items that were visually contained within it.
   */
  'session:delete': (payload: SessionDeletePayload) => void;

  /**
   * Start the meeting by advancing to the first agenda item, or advance
   * to the next agenda item if the meeting is already in progress.
   * Chair only. The agenda item's first presenter becomes the current speaker.
   * Includes precondition (current agenda item ID) to prevent double-advancement.
   */
  'meeting:nextAgendaItem': (payload: NextAgendaItemPayload, ack: Ack) => void;

  /**
   * Correct, add, or remove the conclusion of an agenda item that has
   * finished. Only for chairs and the item's presenters (see
   * `mayEditConclusion`). What it replaces stays in the log, which gains a
   * `conclusion-edited` entry, and the item on the agenda changes to match,
   * if this is the last time it finished. Sending the conclusion as it
   * already is changes nothing, and is accepted.
   */
  'conclusion:edit': (payload: ConclusionEditPayload, ack?: Ack) => void;

  /**
   * Add the current user to the speaker queue. The entry is automatically
   * inserted at the correct position based on type priority. Any
   * authenticated user can do this. For `type: 'reply'`, the server uses
   * `currentTopicSpeakerId` as a precondition and rejects when the topic
   * has moved on — callers pass an ack to detect this, and to learn the new
   * entry's id.
   */
  'queue:add': (payload: QueueAddPayload, ack?: Ack) => void;

  /**
   * Chair only: re-add a copied queue on behalf of its original authors
   * ("Restore queue"). Accepted or rejected as a whole; the ack reports
   * which.
   */
  'queue:restore': (payload: QueueRestorePayload, ack?: Ack) => void;

  /**
   * Remove an entry from the speaker queue. A user can remove their own
   * entry; a chair can remove any entry.
   */
  'queue:remove': (payload: QueueRemovePayload) => void;

  /**
   * The author of a new entry gives up on writing its topic. It leaves the
   * queue, or if it has been called, they keep the floor with the default
   * topic for its type. Changes nothing if the entry has a saved topic, or has
   * gone, as the author's page may not have heard yet.
   */
  'queue:abandon': (payload: QueueAbandonPayload) => void;

  /**
   * Give or withdraw a +1 on an EOM queue entry. Anyone but the entry's
   * author can; entries that aren't EOM can't be +1'd.
   */
  'queue:support': (payload: QueueSupportPayload) => void;

  /**
   * Move a queue entry to a new position, as the type it is dropped as. A
   * chair can move any entry; a participant can move only their own, and not
   * ahead of anyone else's (see `queueMoveError`).
   */
  'queue:reorder': (payload: QueueReorderPayload) => void;

  /**
   * Open or close the queue to new entries from non-chair users.
   * Chair only. When closed, only chairs can add queue entries.
   */
  'queue:setClosed': (payload: QueueSetClosedPayload) => void;

  /**
   * Advance to the next speaker. Chair only. Pops the first entry from
   * the queue and makes that person the current speaker. If the entry
   * type is "topic", it also becomes the current topic. If the queue is
   * empty, clears the current speaker.
   * Includes precondition (current speaker entry ID) to prevent double-advancement.
   */
  'queue:next': (payload: NextSpeakerPayload, ack: Ack) => void;

  /**
   * Undo the last `queue:next`, whichever chair sent it. Chair only. Brings
   * back the turn it ended and returns the entry it called to the queue.
   * Possible until the next advancement of the speaker or the agenda, and
   * only once for each `queue:next`. The ack says why when it's refused.
   */
  'queue:undoNext': (payload: NextSpeakerPayload, ack: Ack) => void;

  /**
   * Raise a point of order. Anyone can, whatever the state of the meeting and
   * its queue, unless they already have one up (see
   * `pointOfOrderBlockReason`). The ack gives the id of the new one.
   */
  'pointOfOrder:raise': (payload: PointOfOrderRaisePayload, ack?: Ack) => void;

  /** Write or reword the reason for a point of order. Only its raiser can. */
  'pointOfOrder:edit': (payload: PointOfOrderEditPayload, ack?: Ack) => void;

  /** Give or withdraw a +1 on a point of order. Anyone but its raiser can, once its reason is written. */
  'pointOfOrder:support': (payload: PointOfOrderSupportPayload) => void;

  /**
   * Take down a point of order: its raiser withdraws it, or a chair has dealt
   * with it. Does nothing if it has gone already, as when 2 chairs do so at
   * once.
   */
  'pointOfOrder:remove': (payload: PointOfOrderRemovePayload) => void;

  /**
   * The raiser of a new point of order gives up on writing its reason, which
   * takes it down. Changes nothing if it has a saved reason, or has gone, as
   * their page may not have heard yet.
   */
  'pointOfOrder:abandon': (payload: PointOfOrderAbandonPayload) => void;

  /**
   * Start a poll with custom options (chair only), at least 2 of them.
   * Refused while another poll is running.
   */
  'poll:start': (payload: PollStartPayload, ack?: Ack) => void;

  /** Stop a poll (chair only). Clears all reactions. */
  'poll:stop': () => void;

  /**
   * Choose an option of the running poll, or withdraw that choice. Anybody in
   * the meeting can.
   */
  'poll:react': (payload: PollReactPayload) => void;

  /**
   * Propose a fully-configured poll for a chair to approve. Any
   * authenticated user can do this. Each user holds at most one pending
   * request — a new one replaces their earlier one. Same shape and
   * validation as `poll:start`.
   */
  'poll:request': (payload: PollRequestPayload, ack?: Ack) => void;

  /**
   * Approve a pending poll request (chair only): starts a poll with the
   * request's options/topic/mode — or the chair's edited versions, if any
   * override fields are present — and removes the request. The poll is
   * still attributed to the original requester. Rejected while another
   * poll is already running.
   */
  'poll:approveRequest': (payload: PollApproveRequestPayload, ack?: Ack) => void;

  /**
   * Remove a pending poll request without starting it. Chairs can dismiss
   * any request; a participant can withdraw their own.
   */
  'poll:dismissRequest': (payload: PollRequestIdPayload) => void;
}
