import { setImmediate as nextTurn } from 'node:timers/promises';
import type { AgendaDocumentEntry, DirectorySuggestion, MeetingState, User } from '@tcq/shared';
import {
  placeholderUser,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_PRESENTERS_PER_ITEM,
  MAX_SESSION_NAME_LENGTH,
  MAX_USER_HANDLE_LENGTH,
} from '@tcq/shared';
import { providerById } from './auth/registry.js';
import { MAX_MEETING_USERS } from './meetings.js';
import type { Searcher } from './auth/provider.js';

/**
 * Turn resolved directory hits into `User` objects for agenda items. Names
 * missing from `resolvedPresenters` (0 or 2+ directory matches) become
 * placeholder users recording the free-text name.
 */
export function mapImportedPresenters(names: string[], resolvedPresenters: Map<string, DirectorySuggestion>): User[] {
  return names.map((name) => {
    const hit = resolvedPresenters.get(name.trim().toLowerCase());
    return hit ? hit.user : placeholderUser(name);
  });
}

/** The names of an imported entry's presenters, of which a session has none. */
export function presentersOf(entry: AgendaDocumentEntry): string[] {
  return (entry.type === 'topic' && entry.presenters) || [];
}

/** How many presenters `resolveImportedPresenters` looks up before letting other work run. */
const LOOKUPS_PER_TURN = 50;

/** How many characters of an entry's name `importLimitError` quotes. */
const NAME_PREVIEW_LENGTH = 40;

/**
 * Why an agenda that has been read, or what was chosen from one, can't be
 * imported into any meeting, or null if it can. It may have more entries than
 * an agenda can, or break one of the limits the socket schemas apply to agenda
 * items and sessions added by hand, in which case this names the first
 * offending entry by its position. Imports bypass those schemas, so they are
 * checked both as an agenda is read, for the chair to hear of it before
 * choosing anything, and before anything is added.
 */
export function importLimitError(entries: AgendaDocumentEntry[]): string | null {
  if (entries.length > MAX_AGENDA_ENTRIES) {
    return `The document has more than ${MAX_AGENDA_ENTRIES} entries, the most that an agenda can have`;
  }
  for (const [index, entry] of entries.entries()) {
    const preview =
      entry.name.length > NAME_PREVIEW_LENGTH ? `${entry.name.slice(0, NAME_PREVIEW_LENGTH)}…` : entry.name;
    const which = `Entry ${index + 1} (“${preview}”)`;
    const maxName = entry.type === 'session' ? MAX_SESSION_NAME_LENGTH : MAX_AGENDA_ITEM_NAME_LENGTH;
    if (entry.name.length > maxName) {
      return `${which} has a name longer than ${maxName.toLocaleString('en-US')} characters`;
    }
    const minutes = entry.type === 'session' ? entry.capacity : (entry.duration ?? 0);
    if (minutes > MAX_AGENDA_MINUTES) {
      return `${which} is longer than ${MAX_AGENDA_MINUTES.toLocaleString('en-US')} minutes`;
    }
    const presenters = presentersOf(entry);
    if (presenters.length > MAX_PRESENTERS_PER_ITEM) {
      return `${which} has more than ${MAX_PRESENTERS_PER_ITEM} presenters`;
    }
    if (presenters.some((name) => name.length > MAX_USER_HANDLE_LENGTH)) {
      return `${which} has a presenter name longer than ${MAX_USER_HANDLE_LENGTH} characters`;
    }
  }
  return null;
}

/** The different presenter names in an import, as `resolveImportedPresenters` tells them apart. */
function presenterNames(entries: AgendaDocumentEntry[]): Set<string> {
  return new Set(entries.flatMap(presentersOf).map((name) => name.trim().toLowerCase()));
}

/**
 * Whether an import names more presenters than a meeting has room for people.
 * Checked before looking anyone up, as each lookup searches the importer's
 * whole directory. Several names can turn out to be one person, so the exact
 * check, `capacityError`, still has to follow.
 */
export function namesTooManyPresenters(entries: AgendaDocumentEntry[]): boolean {
  return presenterNames(entries).size > MAX_MEETING_USERS;
}

/**
 * Roughly how many bytes `entries` will add to a meeting's serialised
 * state: their own JSON plus an allowance per entry for the ids, keys, and
 * user records the agenda adds around them. Used against the meeting's
 * size budget, which leaves room for estimates like this to fall short.
 */
export function estimateImportBytes(entries: AgendaDocumentEntry[]): number {
  const PER_ENTRY_OVERHEAD_BYTES = 200;
  return Buffer.byteLength(JSON.stringify(entries)) + entries.length * PER_ENTRY_OVERHEAD_BYTES;
}

/**
 * The users an import will record in the meeting, for its capacity check:
 * the presenters each item will be given once `resolvedPresenters` is
 * applied.
 */
export function importedUsers(
  entries: AgendaDocumentEntry[],
  resolvedPresenters: Map<string, DirectorySuggestion>,
): User[] {
  return entries.flatMap((entry) => mapImportedPresenters(presentersOf(entry), resolvedPresenters));
}

/**
 * Resolve unique presenter names through the importer's provider directory,
 * dispatched via the same `providerById` path as the autocomplete handler
 * so import resolution matches what the dropdown would show for the same
 * searcher (enabled-agnostic, so the GitHub seed directory still answers in
 * mock-auth mode). A provider with no directory resolves nothing and every
 * presenter falls through to a placeholder at {@link mapImportedPresenters}
 * time.
 *
 * Make sure the importer's org directory is in cache before resolving.
 * `warmDirectory` is fire-and-forget at OAuth login, and the org-members
 * cache is in-process only — so a restarted instance, a login from this
 * morning paired with an import this afternoon (cache TTL elapsed), or
 * simply an import seconds after first login can all leave tier 2 empty
 * when resolution runs. Awaiting here guarantees tier 2 is populated and
 * matches what the autocomplete dropdown would see. The helper coalesces
 * concurrent refreshes and is a no-op in mock-auth mode (no access token),
 * so this is cheap when the cache is already warm.
 *
 * Resolution uses the local directory only (tier 1 + tier 2 — meeting users
 * and the importer's org members; global search is intentionally skipped).
 * When a name yields exactly one match, the imported item is bound to that
 * real user; otherwise (0 or 2+ matches) {@link mapImportedPresenters} keeps
 * free-text placeholder behaviour. Resolution is per-name, so presenters
 * within a single item can be a mix of resolved and placeholder entries.
 * Names appearing across multiple entries are resolved once.
 *
 * Each lookup searches the whole directory, so other work gets a turn after
 * every `LOOKUPS_PER_TURN` of them.
 */
export async function resolveImportedPresenters(
  importer: Searcher,
  meeting: MeetingState,
  entries: AgendaDocumentEntry[],
): Promise<Map<string, DirectorySuggestion>> {
  const directory = providerById(importer.user.provider)?.directory;
  await directory?.warmDirectory(importer);

  const resolved = new Map<string, DirectorySuggestion>();
  const seenKeys = new Set<string>();
  for (const entry of entries) {
    for (const raw of presentersOf(entry)) {
      const dedupKey = raw.trim().toLowerCase();
      if (dedupKey.length === 0 || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      const hit = directory?.resolvePresenterFromDirectory(importer, raw, meeting) ?? null;
      if (hit) resolved.set(dedupKey, hit);
      if (seenKeys.size % LOOKUPS_PER_TURN === 0) await nextTurn();
    }
  }
  return resolved;
}
