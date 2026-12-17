// Pull in the ES2025 Intl type slice for `Intl.DurationFormat` (used below)
// without changing the emit target. Types only — no runtime polyfill.
/// <reference lib="es2025.intl" />
import type {
  AgendaEntry,
  AgendaItem,
  AgendaItemStartedLog,
  CurrentContext,
  MeetingQueueState,
  MeetingState,
  MeetingStatus,
  QueueEntryType,
  SavedQueueEntry,
  Session,
  User,
  UserKey,
} from './types.js';
import { QUEUE_ENTRY_LABELS, QUEUE_ENTRY_PRIORITY } from './constants.js';
import { withEomMarker } from './eom.js';
import {
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_POINTS_OF_ORDER,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_ENTRIES_PER_USER,
} from './limits.js';

/**
 * Derive the canonical user key from a User-like object: the
 * `${provider}:${accountId}` pair (e.g. `github:12345`). This is the
 * single source of truth for how users are keyed in the
 * MeetingState.users map. The provider supplies an `accountId` already in
 * its canonical form (e.g. GitHub's numeric user id), so no normalisation
 * happens here.
 */
export function userKey(user: { provider: string; accountId: string }): UserKey {
  return `${user.provider}:${user.accountId}` as UserKey;
}

/**
 * Brand an already-canonical `${provider}:${accountId}` string as a
 * UserKey. Use this at trust boundaries — for example, when accepting a
 * key string from a wire payload and using it to index `meeting.users`.
 * The caller is asserting that the string is equivalent to what
 * `userKey()` would produce from the corresponding `User` object. Note
 * this is NOT for branding a bare handle: a typed-in login must be
 * resolved to a `User` (and thus a `{provider, accountId}`) first.
 */
export function asUserKey(s: string): UserKey {
  return s as UserKey;
}

// -- Right-to-left text --------------------------------------------------

/**
 * A character that makes the text around it run from right to left: a letter of
 * Hebrew, Arabic, or any other right-to-left script, or a control character
 * that has the same effect on others.
 */
const RIGHT_TO_LEFT =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}\u200F\u202B\u202E\u2067]/u;

/**
 * `text`, which somebody typed, to go in a string among other text, such as a
 * tooltip, a notification, or an option of a list. Right-to-left text would
 * otherwise take the digits and punctuation beside it for its own, and draw them
 * on its other side. So it goes between U+2068 and U+2069, which can't be seen,
 * and have it laid out by itself, in the direction of its first letter. Text with
 * nothing to isolate is left as it is.
 *
 * On a page, an element does the same, and leaves nothing in text that is copied
 * from it: `<bdi>`, or `dir="auto"` on one that is there already. Text that TCQ
 * reads back, such as Copy queue's, isn't isolated, as the characters would
 * become part of what it reads.
 */
export function isolate(text: string): string {
  return RIGHT_TO_LEFT.test(text) ? `\u2068${text}\u2069` : text;
}

/**
 * Format a user's identity for a hover title / tooltip — always suffixed with
 * the provider so the same display name from two different providers is
 * distinguishable. The identifier is the most human-readable handle available:
 * the `@handle` when the provider has one (mirroring the mention convention),
 * else the email when one is known, else the bare account id. Examples:
 * `@alice · github`, `someone@gmail.com · google`, `0000-0002-1825-0097 · orcid`.
 *
 * Note for GitHub: `accountId` is the numeric GitHub user id, so the label
 * deliberately shows the `@handle` (login), not the id. For handle-less
 * providers whose `accountId` is opaque (Google's numeric `sub`), the email —
 * when the provider supplied one — is far more recognisable than the id.
 */
export function userLabel(user: Pick<User, 'provider' | 'accountId' | 'handle' | 'email'>): string {
  const identifier = user.handle ? `@${isolate(user.handle)}` : (user.email ?? user.accountId);
  return `${identifier} · ${user.provider}`;
}

/**
 * The name to show for a user wherever they are displayed: their display
 * name, falling back to their handle and then their account id when the
 * provider supplied no usable name. Pair it with `userLabel` for the hover
 * text that tells apart two people of the same name.
 */
export function userDisplayName(user: Pick<User, 'name' | 'handle' | 'accountId'>): string {
  return user.name?.trim() || user.handle || user.accountId;
}

/**
 * How many +1s a meeting holds, as `MAX_SUPPORTERS` counts them: on points of
 * order, on queue entries, whether queued or saved with an agenda item, and on
 * the current topic group's speakers, whose +1s the log will record. The
 * current speaker and topic aren't counted: each holds a copy of one advanced
 * entry's +1s, which were within the cap when it was queued. Once a topic
 * group is logged, its +1s leave the count.
 */
export function countSupporters(meeting: Pick<MeetingState, 'agenda' | 'queue' | 'current' | 'pointsOfOrder'>): number {
  let count = 0;
  for (const item of meeting.agenda.filter(isAgendaItem)) {
    for (const entry of item.savedQueue ?? []) count += entry.supporters?.length ?? 0;
  }
  for (const point of meeting.pointsOfOrder ?? []) {
    count += point.supporters?.length ?? 0;
  }
  for (const entry of Object.values(meeting.queue.entries)) {
    count += entry.supporters?.length ?? 0;
  }
  for (const speaker of meeting.current.topicSpeakers) {
    count += speaker.supporters?.length ?? 0;
  }
  return count;
}

/**
 * Whether an entry of `type` keeps the queue in priority order at insertion
 * index `index` of `others`, the types of the queue's other entries in
 * order (the entry itself left out): the entry directly above it mustn't be
 * of lower priority, nor the one directly below it of higher priority.
 *
 * Only the neighbours are checked. In a queue in priority order that is the
 * same as checking every entry above and below, and it lets an entry still
 * move around a queue whose order is already broken.
 */
export function queueTypeFits(others: readonly QueueEntryType[], index: number, type: QueueEntryType): boolean {
  const priority = QUEUE_ENTRY_PRIORITY[type];
  const above = others[index - 1];
  const below = others[index];
  return (
    (above === undefined || QUEUE_ENTRY_PRIORITY[above] <= priority) &&
    (below === undefined || QUEUE_ENTRY_PRIORITY[below] >= priority)
  );
}

/**
 * The index the entry at `index` moves to when a chair changes its type to
 * `type`, given the queue's types in order (the entry's current type, at
 * `index`, is ignored). It moves past as few entries as keep the queue in
 * priority order: a promoted entry up to the end of its new type's group,
 * behind those already of that type, and a demoted one down to the start of
 * it, still ahead of those it was ahead of. In a queue in priority order,
 * that is where a stable sort by priority would put it.
 */
export function indexAfterTypeChange(types: readonly QueueEntryType[], index: number, type: QueueEntryType): number {
  const others = [...types.slice(0, index), ...types.slice(index + 1)];
  const priority = QUEUE_ENTRY_PRIORITY[type];
  let to = index;
  while (to > 0 && QUEUE_ENTRY_PRIORITY[others[to - 1]] > priority) to--;
  if (to === index) {
    while (to < others.length && QUEUE_ENTRY_PRIORITY[others[to]] < priority) to++;
  }
  return to;
}

/**
 * The refusal of a move that the queue has no place for. The client offers no
 * such move, so the queue must have changed since it was offered.
 */
export const QUEUE_CHANGED_REASON = 'Couldn’t move the entry, as the queue just changed. Try again.';

/**
 * Why `mover` may not move the queue entry at `from` so that it lands at
 * index `to` (counted once it has moved) as an entry of `type`, or null if
 * they may. `queue` gives the queue's types and owners in order. The server
 * checks every `queue:reorder` with this, and the client offers only the
 * drops it allows, so the two can't disagree.
 *
 * Whoever moves it, `type` must fit where the entry lands (see
 * {@link queueTypeFits}). A chair may make any such move. A participant may
 * move only their own entries: down freely, keeping or lowering the type, as
 * that only defers them; up only across their own entries, never ahead of
 * someone else's; and to a higher-priority type only one no higher than the
 * highest-priority entry of theirs that the move passes. So a participant
 * can't raise their entry's type without moving it, for instance by
 * dropping it on the far side of a group header.
 */
export function queueMoveError(
  queue: { types: readonly QueueEntryType[]; owners: readonly UserKey[] },
  from: number,
  to: number,
  type: QueueEntryType,
  mover: { isChair: boolean; key: UserKey | null },
): string | null {
  const { types, owners } = queue;
  const others = [...types.slice(0, from), ...types.slice(from + 1)];
  if (from < 0 || from >= types.length || to < 0 || to > others.length || !queueTypeFits(others, to, type)) {
    return QUEUE_CHANGED_REASON;
  }
  if (mover.isChair) return null;

  if (owners[from] !== mover.key) return 'You can only reorder your own queue entries.';
  // The entries the move passes on its way up: those now at to..from-1.
  const passed = to < from ? types.slice(to, from) : [];
  if (owners.slice(to, from).some((owner) => owner !== mover.key)) {
    return 'You can only move your entry above your own entries.';
  }
  if (QUEUE_ENTRY_PRIORITY[type] < QUEUE_ENTRY_PRIORITY[types[from]]) {
    const highestPassed = Math.min(...passed.map((passedType) => QUEUE_ENTRY_PRIORITY[passedType]));
    if (QUEUE_ENTRY_PRIORITY[type] < highestPassed) {
      return 'You can only change your entry to the type of an entry of yours that it moves above.';
    }
  }
  return null;
}

/**
 * Provider id for an unverified, free-text presenter — a name a chair typed
 * (or an agenda import produced) that didn't resolve to a real account. It
 * is not a real authentication provider; it exists so such entries get a
 * stable, collision-free `UserKey` (`placeholder:<lowercased-name>`) that
 * can't clash with a real provider's account id (e.g. a numeric GitHub id).
 */
export const PLACEHOLDER_PROVIDER = 'placeholder';

/**
 * Build a placeholder `User` for an unresolved free-text presenter name.
 * Keyed distinctly per name; carries no avatar. The directory skips these
 * because their provider isn't a real one.
 */
export function placeholderUser(name: string): User {
  return {
    provider: PLACEHOLDER_PROVIDER,
    accountId: name.toLowerCase(),
    handle: name,
    name,
    organisation: '',
    avatarUrl: '',
  };
}

// -- The queue as text ---------------------------------------------------

/**
 * How a user is named in text that Restore queue reads back: by handle for a
 * GitHub user, which is what a bare name there means, and by key for anyone
 * else with an account, as their handle could be someone else's on GitHub.
 * Someone without an account has only the name they were entered by.
 */
function textUserRef(user: User): string {
  const byName = user.provider === GITHUB_PROVIDER || user.provider === PLACEHOLDER_PROVIDER;
  return (byName && user.handle) || userKey(user);
}

/** `text` with its line breaks, of any kind, turned into spaces. */
export function joinLines(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

/**
 * A queue entry as one line of text, "Type: topic (author)", as written by
 * Copy queue, the log's snapshot of the queue an agenda item left behind, and
 * the editor of the queue saved with one, and read back by Restore queue and
 * that editor. An EOM entry's topic ends in the "(EOM)" marker, which is turned
 * back into the flag.
 */
export function queueEntryAsText(entry: SavedQueueEntry, users: MeetingState['users']): string {
  const author = users[entry.userId];
  const topic = withEomMarker(entry.topic, entry.eom);
  return `${QUEUE_ENTRY_LABELS[entry.type]}: ${topic} (${author ? textUserRef(author) : entry.userId})`;
}

// -- Admin / premium user references -------------------------------------
//
// `ADMIN_USERNAMES` and the premium list let an operator name accounts in
// either of two forms:
//   - a bare handle (e.g. `alice`) — interpreted as a GitHub handle, the
//     backward-compatible form;
//   - a provider-qualified id `provider:rest` (e.g. `github:12345`,
//     `google:1057…`, `orcid:0000-0002-1825-0097`), where `rest` is the
//     account id — and, for GitHub, may instead be a handle (`github:alice`).
//
// GitHub handles/ids are case-insensitive, so we lowercase them; other
// providers' account ids are opaque and case-sensitive, so we preserve them.

const GITHUB_PROVIDER = 'github';

/**
 * Canonicalise a single admin/premium reference for storage and comparison.
 * Returns null for empty/structurally-invalid input. Does not enforce a
 * provider's handle charset — callers validate that at the trust boundary.
 */
export function canonicalUserRef(raw: string): string | null {
  const e = raw.trim();
  if (e === '') return null;
  const colon = e.indexOf(':');
  if (colon === -1) {
    // bare GitHub handle — strip a leading `@` and lowercase.
    const handle = normaliseGithubUsername(e).toLowerCase();
    return handle === '' ? null : handle;
  }
  const provider = e.slice(0, colon).toLowerCase();
  const rest = e.slice(colon + 1);
  if (provider === '' || rest === '') return null;
  // GitHub's `rest` (handle or numeric id) is case-insensitive; everything
  // else is an opaque, case-sensitive account id.
  return provider === GITHUB_PROVIDER ? `${provider}:${rest.toLowerCase()}` : `${provider}:${rest}`;
}

/**
 * The account that a canonical reference names, as far as the reference itself
 * says: a `User` for display until, or unless, the account's profile can be
 * looked up. Its name is the handle or account ID, and it has no avatar. Only a
 * bare reference, which is a GitHub handle, gives it a `handle`.
 */
export function userOfRef(ref: string): User {
  const colon = ref.indexOf(':');
  const unknown = { organisation: '', avatarUrl: '' };
  if (colon === -1) return { provider: GITHUB_PROVIDER, accountId: ref, handle: ref, name: ref, ...unknown };
  const accountId = ref.slice(colon + 1);
  return { provider: ref.slice(0, colon), accountId, name: accountId, ...unknown };
}

/**
 * Pre-indexed admin/premium reference list for O(1) membership checks.
 * `keys` holds canonical `provider:accountId` keys; `githubHandles` holds
 * lowercased GitHub handles (from bare entries and `github:<handle>` entries).
 */
export interface UserRefIndex {
  keys: Set<string>;
  githubHandles: Set<string>;
}

/** Build a `UserRefIndex` from raw reference strings (each canonicalised). */
export function buildUserRefIndex(refs: readonly string[]): UserRefIndex {
  const keys = new Set<string>();
  const githubHandles = new Set<string>();
  for (const raw of refs) {
    const ref = canonicalUserRef(raw);
    if (ref === null) continue;
    const colon = ref.indexOf(':');
    if (colon === -1) {
      githubHandles.add(ref); // canonical bare = lowercased handle
      continue;
    }
    const provider = ref.slice(0, colon);
    const rest = ref.slice(colon + 1);
    keys.add(ref);
    // A `github:<rest>` entry also matches by handle (rest already lowercased).
    if (provider === GITHUB_PROVIDER) githubHandles.add(rest);
  }
  return { keys, githubHandles };
}

/** Whether `user` matches any reference in the index (by key, or — for a
 *  GitHub user — by handle). O(1). */
export function userMatchesIndex(user: Pick<User, 'provider' | 'accountId' | 'handle'>, index: UserRefIndex): boolean {
  if (index.keys.has(userKey(user))) return true;
  return user.provider === GITHUB_PROVIDER && !!user.handle && index.githubHandles.has(user.handle.toLowerCase());
}

/**
 * Normalise a GitHub-username text input by trimming surrounding
 * whitespace and stripping a single leading `@` (with any whitespace
 * between the `@` and the name). Returns the bare username; an empty
 * string indicates the input was nothing but whitespace and/or `@`.
 *
 * Examples:
 *   "alice"       → "alice"
 *   " alice "     → "alice"
 *   "@alice"      → "alice"
 *   " @ alice "   → "alice"
 *   " @ "         → ""
 */
export function normaliseGithubUsername(raw: string): string {
  return raw.trim().replace(/^@\s*/, '');
}

/** Type guard: is this agenda entry a session header? */
export function isSession(entry: AgendaEntry): entry is Session {
  return entry.kind === 'session';
}

/** Type guard: is this agenda entry a regular agenda item? */
export function isAgendaItem(entry: AgendaEntry): entry is AgendaItem {
  return entry.kind === 'item';
}

/**
 * The topic of the opening turn an agenda item's first presenter is given
 * when the item starts. The Log tab recognises the turn by it, to show it as
 * the item's introduction.
 */
export function introductionTopic(itemName: string): string {
  return `Introducing: ${itemName}`;
}

/** What the name of an item's continuation starts with. */
const CONTINUATION_PREFIX = 'Continuation: ';

/**
 * The name of the item that a chair adds to the agenda to come back to the one
 * called `itemName` later. An item can be carried over more than once, and
 * keeps the one prefix.
 */
export function continuationName(itemName: string): string {
  return itemName.startsWith(CONTINUATION_PREFIX) ? itemName : CONTINUATION_PREFIX + itemName;
}

/** Why an item called `itemName` can't have a continuation, or `undefined` when its name leaves room for one's. */
export function continuationNameError(itemName: string): string | undefined {
  return continuationName(itemName).length > MAX_AGENDA_ITEM_NAME_LENGTH
    ? `This item’s name is too long to add “${CONTINUATION_PREFIX.trim()}” to. Shorten it on the Agenda tab first.`
    : undefined;
}

/**
 * Why the queue is not accepting discussion entries right now, or `undefined`
 * when it is. New Topic / Clarifying Question / Reply all presuppose an agenda
 * item to discuss, so none of them are addable while no item is current —
 * before the meeting starts, while it is paused, or after the chair has
 * advanced past the final item.
 *
 * Unlike the queue-closed rule, this one has no chair exemption: the reason is
 * semantic (there's nothing to discuss), not a matter of permission.
 */
export function meetingNotRunningReason(current: CurrentContext): string | undefined {
  if (current.agendaItemId !== undefined) return undefined;
  if (current.paused) return 'The meeting is paused.';
  return meetingConcluded(current) ? 'The meeting has concluded.' : 'The meeting hasn’t started.';
}

/**
 * Why a user can't join the queue right now, or `undefined` when they can: for
 * anyone while no agenda item is current (see `meetingNotRunningReason`, which
 * takes precedence), and for anyone but a chair while the queue is closed.
 * Requesting a poll is subject to the same rule. The client shows the reason in
 * place of the controls it rules out, and the server enforces it.
 */
export function queueBlockReason(
  meeting: Pick<MeetingState, 'current' | 'queue'>,
  isChair: boolean,
): string | undefined {
  const notRunning = meetingNotRunningReason(meeting.current);
  if (notRunning) return notRunning;
  return meeting.queue.closed && !isChair ? 'The queue is closed.' : undefined;
}

/**
 * Why a meeting's queue has no room for `adding` more entries, or `undefined`
 * when it has. `owner` is whoever adds them for themselves, whose own entries
 * are capped too. Leave it out for a chair, who can add on others' behalf. The
 * client disables the entry buttons, and the server enforces it.
 */
export function queueCapacityReason(queue: MeetingQueueState, adding: number, owner?: UserKey): string | undefined {
  if (queue.orderedIds.length + adding > MAX_QUEUE_ENTRIES) {
    return `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.`;
  }
  if (owner === undefined) return undefined;
  const own = queue.orderedIds.filter((id) => queue.entries[id]?.userId === owner).length;
  return own + adding > MAX_QUEUE_ENTRIES_PER_USER
    ? `You can have at most ${MAX_QUEUE_ENTRIES_PER_USER} entries in the queue.`
    : undefined;
}

/**
 * Why `key` can't raise a point of order, or `undefined` when they can, which is
 * whatever the state of the meeting or its queue. Chairs are held to this too.
 * The client's button gives the reason, and the server enforces it.
 */
export function pointOfOrderBlockReason(
  { pointsOfOrder = [] }: Pick<MeetingState, 'pointsOfOrder'>,
  key: UserKey,
): string | undefined {
  if (pointsOfOrder.some((point) => point.userId === key)) {
    return 'You already have a Point of Order up. Edit that one instead.';
  }
  return pointsOfOrder.length >= MAX_POINTS_OF_ORDER
    ? `A meeting can have at most ${MAX_POINTS_OF_ORDER} Points of Order at a time.`
    : undefined;
}

/**
 * The form of a meeting ID that the server knows the meeting by. IDs are
 * generated in lower case, and name the same meeting in any other.
 */
export function canonicalMeetingId(id: string): string {
  return id.toLowerCase();
}

/**
 * Whether the chair has advanced past the final agenda item, leaving no item
 * current after the meeting started. A paused meeting has no current item
 * either, but hasn't concluded, and adding an item after all the others turns a
 * concluded meeting into one (see `MeetingPause`).
 */
export function meetingConcluded(current: CurrentContext): boolean {
  // `startedAt` is never cleared once stamped, so it's what separates the
  // concluded (past-final) state from the pre-start one.
  return current.agendaItemId === undefined && current.startedAt !== undefined && current.paused === undefined;
}

/** How far along the meeting is, from before its start to after its end. */
export function meetingStatus(current: CurrentContext): MeetingStatus {
  if (current.startedAt === undefined) return 'not-started';
  return meetingConcluded(current) ? 'concluded' : 'in-progress';
}

/** What finding a meeting's place in its agenda needs of the meeting. */
type AgendaPosition = { agenda: readonly AgendaEntry[]; current: CurrentContext };

/** The agenda item being discussed, or undefined while none is: before the meeting starts, for one. */
export function currentAgendaItem({ agenda, current }: AgendaPosition): AgendaItem | undefined {
  return agenda.find((entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === current.agendaItemId);
}

/**
 * Whether `user` may change the conclusion of an agenda item that has
 * finished: chairs may, and so may any of the item's presenters. The client
 * offers the editor to whoever may, and the server enforces it.
 *
 * `started` is the log entry that began the item, if the log has one. The
 * item's presenters are those the agenda gives now, so that chairs can put a
 * wrong list right, or those it started with, if it has left the agenda or the
 * log doesn't identify it.
 */
export function mayEditConclusion(
  { agenda, chairIds }: Pick<MeetingState, 'agenda' | 'chairIds'>,
  started: AgendaItemStartedLog | undefined,
  user: UserKey,
): boolean {
  if (chairIds.includes(user)) return true;
  if (!started) return false;
  const item = agenda.filter(isAgendaItem).find((entry) => entry.id === started.itemId);
  return (item?.presenterIds ?? started.itemPresenterIds).includes(user);
}

/** Where the entry with `id` is in `agenda`, or -1 if it isn't there. */
function indexOfEntry(agenda: readonly AgendaEntry[], id: string | null | undefined): number {
  return agenda.findIndex((entry) => entry.id === id);
}

/**
 * How many of the agenda's entries are behind the meeting: those before the
 * current item, or before the place where the meeting paused. That is none of
 * them before it starts, and all of them once it has concluded.
 */
export function passedEntries({ agenda, current }: AgendaPosition): number {
  const { agendaItemId, paused } = current;
  if (agendaItemId !== undefined) return Math.max(0, indexOfEntry(agenda, agendaItemId));
  if (paused) return indexOfEntry(agenda, paused.afterId) + 1;
  return meetingConcluded(current) ? agenda.length : 0;
}

/**
 * The IDs of the sessions that are over: the meeting has gone past every item
 * in them. That leaves the one that the current item is in, and any to come. An
 * import puts nothing in a session that is over, and the agenda no longer marks
 * which of its items were beyond its capacity.
 *
 * `passed` is how many of `entries` are behind the meeting (see
 * `passedEntries`).
 */
export function computePastSessions(entries: readonly AgendaEntry[], passed: number): Set<string> {
  const reached = entries
    .slice(0, passed)
    .filter(isSession)
    .map((session) => session.id);
  // The last session reached is over only if the meeting stands at the end of
  // its run: where the next session starts, or at the end of the agenda.
  const runEnds = passed === entries.length || isSession(entries[passed]);
  return new Set(runEnds ? reached : reached.slice(0, -1));
}

/**
 * The agenda items still to come, in order: those after the current item, all of
 * them before the meeting starts, and those after the place where it paused.
 * There are none once it has concluded. These are the items that a chair can
 * choose from for what comes next.
 */
export function itemsToCome(meeting: AgendaPosition): AgendaItem[] {
  return meeting.agenda
    .slice(passedEntries(meeting))
    .filter(isAgendaItem)
    .filter((item) => item.id !== meeting.current.agendaItemId);
}

/**
 * The agenda item that comes next: the one after the current item, the first
 * before the meeting starts, or while it is paused, the one it resumes with.
 * Undefined on the last item, where advancing concludes the meeting instead,
 * and once the meeting has concluded. Session headers are skipped, as they are
 * never current.
 *
 * Advancing the agenda makes this item current, unless the current item ends a
 * session (see `endsSession`).
 */
export function nextAgendaItem(meeting: AgendaPosition): AgendaItem | undefined {
  return itemsToCome(meeting)[0];
}

/**
 * The session that the agenda entry with `id` is in, which for a session's
 * header is that session. Undefined above the first session, and if there is
 * no such entry.
 */
export function sessionOf(agenda: readonly AgendaEntry[], id: string | null | undefined): Session | undefined {
  return agenda
    .slice(0, indexOfEntry(agenda, id) + 1)
    .filter(isSession)
    .at(-1);
}

/**
 * Whether the current item is the last of its session, with more items to come
 * in a later one. Advancing the agenda then pauses the meeting rather than
 * starting the next item, whose clock would otherwise run through the break.
 *
 * Items above the first session aren't in one, so the meeting carries straight
 * on from them.
 */
export function endsSession(meeting: AgendaPosition): boolean {
  const session = sessionOf(meeting.agenda, meeting.current.agendaItemId);
  const next = nextAgendaItem(meeting);
  return session !== undefined && next !== undefined && sessionOf(meeting.agenda, next.id) !== session;
}

/**
 * `current` for when the entry with `id` leaves its place in `agenda`, whether
 * to move elsewhere or to be deleted. A paused meeting stays where it is: if it
 * paused after that entry, it is now paused after the one before. So a chair
 * can put the item that has just ended off until later without the meeting
 * losing its place.
 */
export function placeWithout(agenda: readonly AgendaEntry[], current: CurrentContext, id: string): CurrentContext {
  const { paused } = current;
  if (paused?.afterId !== id) return current;
  return { ...current, paused: { ...paused, afterId: agenda[indexOfEntry(agenda, id) - 1]?.id ?? null } };
}

/**
 * `current` for when the entry at `oldIndex` in `agenda` moves to `newIndex`,
 * counted without it. A paused meeting stays where it is, as in `placeWithout`.
 * An entry that the meeting has passed, moved to just before that place, as to
 * the bottom of the session that has ended, stays behind the meeting.
 */
export function placeOnceMoved(
  agenda: readonly AgendaEntry[],
  current: CurrentContext,
  oldIndex: number,
  newIndex: number,
): CurrentContext {
  const { paused } = current;
  const { id } = agenda[oldIndex];
  const passed = passedEntries({ agenda, current });
  if (paused && oldIndex < passed && newIndex === passed - 1) return { ...current, paused: { ...paused, afterId: id } };
  return placeWithout(agenda, current, id);
}

export type DurationStyle = 'long' | 'short' | 'narrow';
export type DurationParts = { days?: number; hours?: number; minutes?: number; seconds?: number };

const DURATION_UNITS = ['days', 'hours', 'minutes', 'seconds'] as const;

// Hand-written fallback labels, used only when Intl.DurationFormat is unavailable
// (pre-2025 browsers) or for the all-zero case the native API can't render. Keeps
// us free of any polyfill dependency. `glue` joins a number to its unit label;
// `sep` joins the unit segments together.
const DURATION_FALLBACK = {
  narrow: { sep: ' ', glue: '', d: 'd', h: 'h', m: 'm', s: 's' },
  short: { sep: ', ', glue: ' ', d: 'day', h: 'hr', m: 'min', s: 'sec' },
  long: { sep: ', ', glue: ' ', d: 'day', h: 'hour', m: 'minute', s: 'second' },
} as const;

/**
 * Format a balanced duration as a localised, auto-pluralised string via
 * `Intl.DurationFormat`, with a hand-written fallback when it's unavailable.
 *
 * Callers pass a pre-balanced parts object (zero-valued units are omitted by the
 * native API). Locale is left to the runtime default to honour the viewer's locale.
 *
 * Examples (en): `{minutes:45}, 'narrow' → "45m"`, `{hours:1,minutes:30}, 'narrow' → "1h 30m"`,
 * `{hours:1,minutes:5}, 'short' → "1 hr, 5 min"`.
 */
export function formatDuration(parts: DurationParts, style: DurationStyle): string {
  const present = DURATION_UNITS.filter((u) => parts[u] !== undefined);
  const nonzero = present.filter((u) => parts[u] !== 0);

  // Native path. Skipped for an all-zero duration because Intl.DurationFormat
  // returns "" for it (and throws on a fully empty parts object).
  if (typeof Intl.DurationFormat !== 'undefined' && nonzero.length > 0) {
    return new Intl.DurationFormat(undefined, { style }).format(parts);
  }

  // Manual fallback. For the all-zero case, emit "0<smallest requested unit>".
  const f = DURATION_FALLBACK[style];
  const units = nonzero.length > 0 ? nonzero : [present[present.length - 1] ?? 'seconds'];
  return units
    .map((u) => {
      const n = parts[u] ?? 0;
      const key = u[0] as 'd' | 'h' | 'm' | 's';
      const label = style === 'long' ? `${f[key]}${n === 1 ? '' : 's'}` : f[key];
      return `${n}${f.glue}${label}`;
    })
    .join(f.sep);
}

/**
 * Format a duration in minutes as a short human-friendly string.
 *
 * Examples: `0 → "0m"`, `45 → "45m"`, `60 → "1h"`, `120 → "2h"`, `90 → "1h 30m"`.
 * Callers pass non-negative values.
 */
export function formatShortDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const parts = h === 0 ? { minutes: m } : m === 0 ? { hours: h } : { hours: h, minutes: m };
  return formatDuration(parts, 'narrow');
}

/**
 * Milliseconds per minute. Agenda-item durations are stored in milliseconds
 * (`AgendaItem.durationMs`) but entered by chairs and displayed in whole
 * minutes, as are session capacities.
 */
export const MS_PER_MINUTE = 60_000;

/**
 * Round a millisecond duration to the nearest whole minute, for display.
 * Only ever round at the point of display: sums of agenda durations must be
 * taken over the exact millisecond values.
 */
export function roundToMinutes(ms: number): number {
  return Math.round(ms / MS_PER_MINUTE);
}

/**
 * Whether a run of agenda items totalling `totalMs` overflows a session of
 * `capacityMinutes`. Judged at display precision: an overshoot that rounds to
 * 0m (anything under 30s) does not count, so the agenda never reports an
 * "overflow 0m". This is the single definition of session overflow, shared
 * by the client's containment display and the server's import slotting so
 * that an item slotted into a session is also shown as fitting there.
 */
export function exceedsCapacity(totalMs: number, capacityMinutes: number): boolean {
  return roundToMinutes(totalMs) > capacityMinutes;
}

/**
 * `agenda` as it stands at `now`, in milliseconds since the epoch, for adding
 * up the time its sessions take. The current item's `durationMs` is raised to
 * the time it has taken so far once that is more than its estimate, or from
 * its start when it has none. That is the duration the item is given when the
 * chair moves on, so a total that already counts it doesn't jump then.
 *
 * Returns `agenda` itself while there is nothing to raise, so that work
 * memoised on it is kept. Like `exceedsCapacity`, it's shared by the client's
 * display and the server's import slotting, so that both find the same room
 * in a session.
 */
export function agendaAsOf(
  agenda: AgendaEntry[],
  { agendaItemId, agendaItemStartTime }: Pick<CurrentContext, 'agendaItemId' | 'agendaItemStartTime'>,
  now: number,
): AgendaEntry[] {
  if (agendaItemId === undefined || agendaItemStartTime === undefined) return agenda;
  const item = agenda.find((entry) => entry.id === agendaItemId);
  if (!item || !isAgendaItem(item)) return agenda;
  const elapsedMs = now - Date.parse(agendaItemStartTime);
  if (elapsedMs <= (item.durationMs ?? 0)) return agenda;
  return agenda.map((entry) => (entry === item ? { ...item, durationMs: elapsedMs } : entry));
}
