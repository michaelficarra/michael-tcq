import { Router, text, type Response } from 'express';
import type { Server } from 'socket.io';
import type {
  AgendaDocumentEntry,
  MeetingState,
  MyMeetingSummary,
  PremiumUsersResponse,
  ReadAgendaResponse,
  ClientToServerEvents,
  ServerToClientEvents,
} from '@tcq/shared';
import {
  canonicalMeetingId,
  ClientErrorBodySchema,
  CreateMeetingBodySchema,
  ImportAgendaBodySchema,
  ReadAgendaBodySchema,
  ReadAgendaFileBodySchema,
  PremiumUserBodySchema,
  SwitchUserBodySchema,
  isAgendaItem,
  currentAgendaItem,
  meetingStatus,
  userKey,
  utf8ByteLength,
  MAX_AGENDA_FILE_BYTES,
  MAX_CLIENT_ERROR_EVENT_BYTES,
  MAX_USER_HANDLE_LENGTH,
} from '@tcq/shared';
import { canonicaliseMeetingId } from './meetingId.js';
import { TOO_MANY_PARTICIPANTS_MESSAGE, type MeetingManager } from './meetings.js';
import { isMockAuthEnabled } from './mockAuth.js';
import { providerById } from './auth/registry.js';
import { resolveSelections } from './resolveUser.js';
import { DEFAULT_AUTOCOMPLETE_LIMIT } from './githubDirectory.js';
import { resolvePremiumUsers } from './premiumDirectory.js';
import { mockUserFromLogin } from './mockUser.js';
import { getActiveConnectionCount, decorateMeetingForClient, emitFullState, broadcastPremiumChange } from './socket.js';
import { AgendaParseError, parseAgendaInWorker } from './agendaParser.js';
import { loadAgendaJson } from './parseAgendaImport.js';
import {
  estimateImportBytes,
  importedUsers,
  importLimitError,
  namesTooManyPresenters,
  resolveImportedPresenters,
} from './importAgendaEntries.js';
import type { ParsedAgendaItem } from './parseAgenda.js';
import { applyImport } from './slotImportedItems.js';
import { toSessionUser, toClientUser, type SessionUser } from './session.js';
import { getRecentErrors, getErrorCount } from './errorBuffer.js';
import { info, notice, warning, serialiseError } from './logger.js';
import { attributionFields, truncateForLog } from './socketLogger.js';
import { getHttpCounters } from './httpCounters.js';
import { getSocketCounters } from './socketCounters.js';
import type { AppSettingsManager } from './appSettingsManager.js';
import { RateLimiter, RATE_LIMITS, allowUserRequest } from './rateLimit.js';
import { ADMINS_ONLY_MESSAGE, NOT_UNDERSTOOD_MESSAGE, SIGNED_OUT_MESSAGE } from './refusals.js';
import { fetchPublicText, PublicFetchError, type PublicFetchFailure } from './publicFetch.js';
import { createSentryRelay, readErrorEvent, SENTRY_ENVELOPE_TYPE } from './sentry.js';

/** The largest agenda document fetched for a URL import. TC39's are up to 17 KB. */
const MAX_IMPORT_DOCUMENT_BYTES = 128 * 1024;

/** How long a URL import's fetch may take, redirects included. */
const IMPORT_FETCH_TIMEOUT_MS = 10_000;

/** The HTTP status reported for each way a URL import's fetch can fail. */
const IMPORT_FETCH_FAILURE_STATUS: Record<PublicFetchFailure, number> = {
  disallowed: 400,
  'too-large': 413,
  timeout: 502,
  'too-many-redirects': 502,
  'bad-status': 502,
  network: 502,
};

/** Why an import was refused for a meeting at, or about to pass, its size budget. */
const IMPORT_TOO_BIG_MESSAGE =
  'Couldn’t import this, as it would take the meeting past its size limit. Delete agenda items or other content first.';

/** Why an agenda of more than `max` bytes is refused. */
const tooLargeMessage = (max: number) => `Couldn’t import the agenda, as it’s larger than ${max / 1024} KB.`;

/** The error a URL import reports for a failed fetch. */
function importFetchErrorMessage(err: PublicFetchError): string {
  switch (err.reason) {
    case 'disallowed':
      return err.message;
    case 'too-large':
      return tooLargeMessage(MAX_IMPORT_DOCUMENT_BYTES);
    default:
      return `Couldn’t read the agenda, as ${err.message}. Check the address, and try again.`;
  }
}

/**
 * REST routes for meeting management.
 *
 * POST /api/meetings    — Create a new meeting
 * GET  /api/meetings/:id — Get a meeting's current state
 * GET  /api/me          — Get the current authenticated user
 * POST /api/meetings/:id/read-agenda — Read the agenda at a markdown URL, to choose from
 * POST /api/meetings/:id/read-agenda-file — Read the agenda in a JSON file, to choose from
 * POST /api/meetings/:id/import-agenda — Add entries chosen from an agenda that was read
 * POST /api/client-errors — Log an error in the app in the user's browser
 * POST /api/client-errors/event — Pass the same error on to Sentry
 */
export function createMeetingRoutes(
  meetingManager: MeetingManager,
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  appSettings: AppSettingsManager,
): Router {
  const router = Router();

  // Per-user rate limits (see rateLimit.ts). Reading from a URL and from a file
  // share one budget: both are a way of loading a whole agenda.
  const meetingCreationLimiter = new RateLimiter({ name: 'meeting_creation', ...RATE_LIMITS.meetingCreation });
  const agendaReadLimiter = new RateLimiter({ name: 'agenda_read', ...RATE_LIMITS.agendaImport });
  const agendaImportLimiter = new RateLimiter({ name: 'agenda_import', ...RATE_LIMITS.agendaImport });
  const autocompleteLimiter = new RateLimiter({ name: 'autocomplete', ...RATE_LIMITS.autocomplete });
  const clientErrorLimiter = new RateLimiter({ name: 'client_errors', ...RATE_LIMITS.clientErrors });
  // Each error is reported to both endpoints, so this one needs as many.
  const clientErrorEventLimiter = new RateLimiter({ name: 'client_error_events', ...RATE_LIMITS.clientErrors });

  /** Passes errors in the app on to Sentry, or is null if this server has none to pass them on to. */
  const sentry = createSentryRelay();

  /** Spend one of the user's readings of an agenda, or of their imports, answering 429 if none are left. */
  const allowImport = (res: Response, limiter: RateLimiter, user: SessionUser) =>
    allowUserRequest(
      res,
      limiter,
      user,
      (retryIn) => `You can import at most ${RATE_LIMITS.agendaImport.limit} agendas a day. Try again in ${retryIn}.`,
    );

  /**
   * Check an agenda that has been read before a chair is offered its entries,
   * answering 422 or 413 and returning false if they couldn't all be imported
   * into an empty meeting. Whether this one has room for them is checked once
   * they are chosen, as most of them may be on its agenda already.
   */
  const canBeOffered = (res: Response, entries: AgendaDocumentEntry[]): boolean => {
    const error = importLimitError(entries);
    if (error) {
      res.status(422).json({ error });
      return false;
    }
    // What is chosen is sent back to be added, and a request can carry little
    // more than the largest file. A document at a URL can be larger.
    if (utf8ByteLength(JSON.stringify(entries)) > MAX_AGENDA_FILE_BYTES) {
      res.status(413).json({ error: tooLargeMessage(MAX_AGENDA_FILE_BYTES) });
      return false;
    }
    return true;
  };

  /**
   * Check the entries chosen for an import against the agenda's limits before
   * anything is resolved or added, answering 422 or 413 and returning false if
   * they break one.
   */
  const importFits = (res: Response, meetingId: string, entries: AgendaDocumentEntry[]): boolean => {
    const error =
      importLimitError(entries) ??
      meetingManager.capacityError(meetingId, { agendaEntries: entries.length }) ??
      (namesTooManyPresenters(entries) ? TOO_MANY_PARTICIPANTS_MESSAGE : null);
    if (error) {
      res.status(422).json({ error });
      return false;
    }
    if (meetingManager.isOverSizeBudget(meetingId, estimateImportBytes(entries))) {
      res.status(413).json({ error: IMPORT_TOO_BIG_MESSAGE });
      return false;
    }
    return true;
  };

  /**
   * The meeting that `user` wants to import an agenda into, or to read one for,
   * answering 404 or 403 and returning null if there is none or only others may
   * do so: chairs can, and so can admins.
   */
  const meetingToImportInto = (res: Response, meetingId: string, user: SessionUser): MeetingState | null => {
    const meeting = meetingManager.get(meetingId);
    if (!meeting || meeting.deletedAt !== undefined) {
      res.status(404).json({ error: 'Meeting not found' });
      return null;
    }
    if (!meetingManager.isChair(meetingId, user) && !user.isAdmin) {
      res.status(403).json({
        error: 'Only chairs can import an agenda.',
        user: userKey(user),
        chairs: meeting.chairIds,
      });
      return null;
    }
    return meeting;
  };

  /**
   * Check everything about an import again once its presenters are resolved,
   * answering and returning false if it can no longer go ahead. Looking them
   * up can take a while, so the meeting may have changed since the first
   * checks. The caller must add the import without awaiting anything in
   * between, or another import could pass this check before the first one takes
   * up its space.
   */
  const importStillFits = (
    res: Response,
    user: SessionUser,
    meetingId: string,
    entries: AgendaDocumentEntry[],
    resolved: Awaited<ReturnType<typeof resolveImportedPresenters>>,
  ): boolean => {
    if (!meetingToImportInto(res, meetingId, user) || !importFits(res, meetingId, entries)) return false;
    const tooManyPeople = meetingManager.capacityError(meetingId, { users: importedUsers(entries, resolved) });
    if (tooManyPeople) {
      res.status(422).json({ error: tooManyPeople });
      return false;
    }
    return true;
  };

  // Every `:id` is a meeting's.
  router.param('id', canonicaliseMeetingId);

  // Return the currently authenticated user from the session.
  // Includes a `mockAuth` flag so the client knows whether to show
  // the dev user-switcher UI, and `reportsErrors` if it is to load Sentry's SDK.
  router.get('/me', (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }
    // toClientUser strips the OAuth access token (server-only) before serialising.
    res.json({
      ...toClientUser(user, appSettings),
      mockAuth: isMockAuthEnabled(),
      ...(sentry ? { reportsErrors: true } : {}),
    });
  });

  // --- Dev-only: switch the mock user ---
  // Allows changing the logged-in identity during development without
  // OAuth. Only available when mock auth is active.
  router.post('/dev/switch-user', (req, res) => {
    if (!isMockAuthEnabled()) {
      res.status(404).json({ error: 'Not available' });
      return;
    }

    const parsed = SwitchUserBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    const { username } = parsed.data;

    // Resolve via the mock-user helper so logins that match a TC39 seed
    // entry pick up the real display name and company; everyone else
    // falls back to login-as-name with no organisation. The login maps to
    // a stable `github:<id>` key across restarts (seed id, else a
    // deterministic hash of the login).
    const user = mockUserFromLogin(username);

    req.session.user = toSessionUser(user);
    // Any token is the last user's, from a login before mock auth was on.
    delete req.session.accessToken;
    delete req.session.mockLoggedOut;
    // Route through toClientUser for consistency with /api/me.
    res.json(toClientUser(req.session.user, appSettings));
  });

  // --- GitHub username autocomplete ---
  // Used by every input that accepts a GitHub username. Returns up to
  // `limit` users in three deduped tiers:
  //   1. users in the same meeting as the searcher (when `meetingId` is given),
  //   2. members of any organisation the searcher belongs to,
  //   3. global GitHub user search via the searcher's OAuth token.
  // See packages/server/src/githubDirectory.ts for the algorithm.
  router.get('/users/autocomplete', async (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    const q = typeof req.query.q === 'string' ? req.query.q : '';
    if (q.length > MAX_USER_HANDLE_LENGTH) {
      res.status(400).json({ error: `Search text must be at most ${MAX_USER_HANDLE_LENGTH} characters.` });
      return;
    }
    if (!allowUserRequest(res, autocompleteLimiter, user, (retryIn) => `Too many searches. Try again in ${retryIn}.`)) {
      return;
    }
    const meetingIdRaw = typeof req.query.meetingId === 'string' ? req.query.meetingId : undefined;
    const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
    // Clamp to a sane window — protects the upstream GitHub call from a
    // pathological per_page=10000 and the response from blowing up.
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 25) : DEFAULT_AUTOCOMPLETE_LIMIT;

    const meeting = meetingIdRaw ? meetingManager.get(canonicalMeetingId(meetingIdRaw)) : undefined;
    // Dispatch to the searcher's provider directory (enabled-agnostic so the
    // GitHub seed directory still answers in mock-auth mode). A provider with
    // no directory capability returns nothing.
    const directory = providerById(user.provider)?.directory;
    const suggestions = directory ? await directory.searchUsers({ user, session: req.session }, q, meeting, limit) : [];
    res.json({ suggestions });
  });

  // Create a new meeting. The body carries `chairs` as a list of
  // `UserSelection`s (typically just the creator's own identity). Each is
  // resolved through the provider — an account selection is re-resolved to an
  // authoritative profile, a free-text handle via the provider's handle lookup.
  // An optional `title` names the meeting; a blank one leaves it untitled.
  router.post('/meetings', async (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    const parsed = CreateMeetingBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }

    const { limit } = RATE_LIMITS.meetingCreation;
    if (
      !allowUserRequest(
        res,
        meetingCreationLimiter,
        user,
        (retryIn) => `You can create at most ${limit} meetings a day. Try again in ${retryIn}.`,
      )
    ) {
      return;
    }

    // No meeting exists yet, so resolution falls to the acting user / provider.
    const chairs = await resolveSelections(user, undefined, parsed.data.chairs);

    if (chairs.length === 0) {
      res.status(400).json({ error: 'Couldn’t create the meeting, as it needs at least 1 chair.' });
      return;
    }

    const meeting = meetingManager.create(chairs, parsed.data.title);
    info('meeting_created', { meetingId: meeting.id, ...attributionFields(user) });
    res.status(201).json(decorateMeetingForClient(meeting, appSettings, user));
  });

  // List the meetings the current user is associated with — surfaced on the
  // home page so a returning user can see, and link straight back into,
  // meetings they've previously taken part in. A meeting matches when the
  // caller's UserKey appears either in `meeting.users` (chair, presenter, or
  // anyone ever queued) or in `meeting.participantIds` (anyone who has joined
  // via socket). The participantIds branch is a near-subset of the users
  // branch in normal flows, but checking both is cheap and protects against
  // any code path that adds a participant without populating the users map.
  // Each entry carries what the home page needs to tell meetings apart (see
  // `MyMeetingSummary`): the title; `lastActivity`, the ISO timestamp of the
  // meeting's most recent interaction (`operational.lastActivityTime`);
  // `currentConnections`, the number of sockets connected right now; whether
  // the meeting has yet to start, is in progress, or has concluded; the name of
  // the agenda item under discussion, if any; and the caller's role, if they
  // chair the meeting or present in it.
  router.get('/my-meetings', (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    const key = userKey(user);
    const matches: MyMeetingSummary[] = [];
    for (const meeting of meetingManager.listAll()) {
      // Hide soft-deleted meetings — once an admin deletes a meeting it
      // should disappear from every non-admin surface, including the
      // home-page rediscovery list.
      if (meeting.deletedAt !== undefined) continue;
      if (key in meeting.users || meeting.participantIds.includes(key)) {
        const currentItem = currentAgendaItem(meeting);
        const role = meeting.chairIds.includes(key)
          ? 'chair'
          : meeting.agenda.some((entry) => isAgendaItem(entry) && entry.presenterIds.includes(key))
            ? 'presenter'
            : undefined;
        matches.push({
          id: meeting.id,
          title: meeting.title,
          lastActivity: meeting.operational.lastActivityTime,
          currentConnections: getActiveConnectionCount(meeting.id),
          status: meetingStatus(meeting.current),
          ...(currentItem ? { currentAgendaItemName: currentItem.name } : {}),
          ...(role ? { role } : {}),
        });
      }
    }

    // Most recently active first. ISO timestamps sort lexicographically.
    matches.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));

    res.json(matches);
  });

  // --- Get a meeting's log ---
  // The log is kept apart from the meeting's state, which is sent in full to
  // everyone who joins, as it only grows. Clients fetch it here on opening
  // the meeting, are sent whatever is added to it (`log:appended`), and
  // fetch what they missed with `?since=<entryId>`, which returns only the
  // entries after that one. If the log has no such entry, the answer is 410,
  // and the client starts again without it: given the whole log here, it
  // would add it to the entries it has.
  router.get('/meetings/:id/log', async (req, res) => {
    const meetingId = req.params.id;
    if (!meetingManager.has(meetingId) || meetingManager.isDeleted(meetingId)) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    await meetingManager.loadLog(meetingId);

    const since = typeof req.query.since === 'string' ? req.query.since : undefined;
    const entries = meetingManager.getLogSince(meetingId, since);
    if (!entries) {
      res.status(410).json({ error: 'Couldn’t find that entry in the Log.' });
      return;
    }

    // Lets a browser that has fetched this before, as when the page is
    // reloaded, skip the body if the log hasn't grown. Entries are only ever
    // added, so the latest one's id identifies the whole log.
    const etag = `"${meetingManager.getLog(meetingId).at(-1)?.id ?? ''}"`;
    res.set('ETag', etag);
    // The response is the same for every authenticated participant, but
    // access is auth-gated by the session middleware — `private` keeps
    // it out of shared caches (CDNs, corporate proxies) so the data
    // never reaches a party who hasn't been through auth. `no-cache` lets
    // the browser keep its copy, but has it round-trip the ETag before
    // using it. A browser that skips that when someone presses Back shows
    // an older log only until the client asks for what comes after it, as
    // it does on connecting to the meeting.
    res.set('Cache-Control', 'private, no-cache');
    if (req.header('If-None-Match') === etag) {
      res.status(304).end();
      return;
    }

    res.json(entries);
  });

  // --- Import an agenda: read it, then add what the chair chooses from it ---

  router.post('/meetings/:id/read-agenda', async (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    const meetingId = req.params.id;
    if (!meetingToImportInto(res, meetingId, user)) return;

    const bodyParse = ReadAgendaBodySchema.safeParse(req.body);
    if (!bodyParse.success) {
      res.status(400).json({ error: bodyParse.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    let url = bodyParse.data.url;

    // Transform GitHub blob URLs to raw.githubusercontent.com URLs
    // e.g. https://github.com/tc39/agendas/blob/main/2026/03.md
    //   → https://raw.githubusercontent.com/tc39/agendas/main/2026/03.md
    // The part after "blob" can be a branch, a tag, or, in a permalink, a commit.
    const blobMatch = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([^/]+)\/(.+)$/);
    if (blobMatch) {
      url = `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
    }

    // Validate URL
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      res.status(400).json({ error: 'Couldn’t read that address. Check it, and try again.' });
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      res.status(400).json({ error: 'You can only import from an address that starts with https:// or http://.' });
      return;
    }

    if (meetingManager.isOverSizeBudget(meetingId)) {
      res.status(413).json({ error: IMPORT_TOO_BIG_MESSAGE });
      return;
    }
    if (!allowImport(res, agendaReadLimiter, user)) return;

    // Only the host, as the rest of an address can hold a password or a key.
    const logFailure = (reason: PublicFetchFailure | 'unparseable', err: Error) =>
      warning('agenda_read_failed', {
        meetingId,
        host: parsed.hostname,
        reason,
        error: serialiseError(err),
        ...attributionFields(user),
      });

    // Fetch the markdown, from public addresses only (see publicFetch.ts).
    let markdown: string;
    try {
      markdown = await fetchPublicText(url, {
        maxBytes: MAX_IMPORT_DOCUMENT_BYTES,
        timeoutMs: IMPORT_FETCH_TIMEOUT_MS,
      });
    } catch (err) {
      if (!(err instanceof PublicFetchError)) throw err;
      logFailure(err.reason, err);
      res.status(IMPORT_FETCH_FAILURE_STATUS[err.reason]).json({ error: importFetchErrorMessage(err) });
      return;
    }

    let items: ParsedAgendaItem[];
    try {
      items = await parseAgendaInWorker(markdown);
    } catch (err) {
      if (!(err instanceof AgendaParseError)) throw err;
      logFailure('unparseable', err);
      res.status(422).json({ error: err.message });
      return;
    }
    if (items.length === 0) {
      res.status(422).json({ error: 'Couldn’t find any agenda items at that address.' });
      return;
    }

    const entries = items.map((item): AgendaDocumentEntry => ({ type: 'topic', ...item }));
    if (!canBeOffered(res, entries)) return;
    res.json({ entries } satisfies ReadAgendaResponse);
  });

  router.post('/meetings/:id/read-agenda-file', (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    if (!meetingToImportInto(res, req.params.id, user)) return;

    const bodyParse = ReadAgendaFileBodySchema.safeParse(req.body);
    if (!bodyParse.success) {
      res.status(400).json({ error: bodyParse.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }

    const parsed = loadAgendaJson(bodyParse.data.source);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { entries } = parsed;
    if (!canBeOffered(res, entries)) return;
    if (!allowImport(res, agendaReadLimiter, user)) return;
    res.json({ entries } satisfies ReadAgendaResponse);
  });

  router.post('/meetings/:id/import-agenda', async (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }

    const meetingId = req.params.id;
    const meeting = meetingToImportInto(res, meetingId, user);
    if (!meeting) return;

    const bodyParse = ImportAgendaBodySchema.safeParse(req.body);
    if (!bodyParse.success) {
      res.status(400).json({ error: bodyParse.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }

    const { entries, slotIntoSessions } = bodyParse.data;
    if (!importFits(res, meetingId, entries)) return;
    if (!allowImport(res, agendaImportLimiter, user)) return;

    // Presenter resolution and placement: see resolveImportedPresenters
    // (importAgendaEntries.ts) and applyImport (slotImportedItems.ts).
    const resolved = await resolveImportedPresenters({ user, session: req.session }, meeting, entries);
    await meetingManager.loadLog(meetingId);
    // The chair cancelled during the lookups, which can take several seconds.
    if (res.closed) return;
    if (!importStillFits(res, user, meetingId, entries, resolved)) return;

    const added = applyImport(meetingManager, meetingId, entries, resolved, slotIntoSessions);
    // `emitFullState` also serves broadcasts that aren't interactions, so it
    // doesn't record activity itself the way `emitDelta` does.
    meetingManager.recordActivity(meetingId);
    // A single full-state emit is cheaper than an `agenda:added` delta for
    // each entry.
    emitFullState(io, meetingManager, meetingId, appSettings);

    res.json({ imported: added.items, sessions: added.sessions });
  });

  // Log an error in the app in the user's browser, which nobody who could fix
  // it would otherwise hear of. It is a warning, not an error, as anyone can
  // send whatever they like, and the admins' list of recent errors is short.
  router.post('/client-errors', (req, res) => {
    const user = req.session.user;
    if (!user) {
      res.status(401).json({ error: SIGNED_OUT_MESSAGE });
      return;
    }
    const parsed = ClientErrorBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    if (!allowUserRequest(res, clientErrorLimiter, user, (retryIn) => `Too many reports. Try again in ${retryIn}.`)) {
      return;
    }
    warning('client_error', {
      clientError: parsed.data,
      userAgent: truncateForLog(req.get('user-agent')),
      ...attributionFields(user),
    });
    res.status(204).end();
  });

  // Pass the same error on to Sentry, as its SDK in the page describes it. The
  // path names neither Sentry nor its format, as ad blockers look for both.
  router.post(
    '/client-errors/event',
    text({ type: SENTRY_ENVELOPE_TYPE, limit: MAX_CLIENT_ERROR_EVENT_BYTES }),
    (req, res) => {
      const user = req.session.user;
      if (!user) {
        res.status(401).json({ error: SIGNED_OUT_MESSAGE });
        return;
      }
      if (!sentry) {
        res.status(404).json({ error: 'Not available' });
        return;
      }
      const event = readErrorEvent(req.body);
      if (!event) {
        res.status(400).json({ error: NOT_UNDERSTOOD_MESSAGE });
        return;
      }
      if (
        !allowUserRequest(res, clientErrorEventLimiter, user, (retryIn) => `Too many reports. Try again in ${retryIn}.`)
      ) {
        return;
      }
      // Nothing in the page depends on whether Sentry gets it, so don't wait.
      void sentry.send(event, user, req.get('user-agent'));
      res.status(204).end();
    },
  );

  // --- Admin endpoints ---

  // List all active meetings with connection and activity statistics.
  router.get('/admin/meetings', (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }

    const meetings: {
      id: string;
      createdAt: string;
      participantUsernames: string[];
      currentConnections: number;
      lastConnection: string;
      /** ISO timestamp of the most recent interaction (the retention clock). */
      lastActivity: string;
      /** ISO timestamp when soft-deleted, or null when live. */
      deletedAt: string | null;
    }[] = [];

    // participantIds, lastConnectionTime, and lastActivityTime live on the
    // persisted meeting state so they survive server restarts;
    // currentConnections is live socket-room state maintained in memory.
    // Participant keys are resolved to handles here so the client can
    // render them without access to the full meeting users map.
    // Soft-deleted meetings are included so the admin panel can render
    // them (struck-through) and offer Restore.
    for (const meeting of meetingManager.listAll()) {
      const current = getActiveConnectionCount(meeting.id);
      meetings.push({
        id: meeting.id,
        createdAt: meeting.createdAt,
        // Handle for GitHub users; display name for handle-less providers
        // (Google/Microsoft/ORCID), so the admin tooltip never shows an opaque
        // `provider:accountId` key. Key only as a last resort if unresolved.
        participantUsernames: meeting.participantIds.map((key) => {
          const u = meeting.users[key];
          return u?.handle ?? u?.name ?? key;
        }),
        currentConnections: current,
        lastConnection: current > 0 ? 'now' : meeting.operational.lastConnectionTime,
        lastActivity: meeting.operational.lastActivityTime,
        deletedAt: meeting.deletedAt ?? null,
      });
    }

    res.json(meetings);
  });

  // Operational diagnostics for admins — surfaced on the home page so
  // operators can spot problems without shelling into Cloud Logging.
  // The shape is intentionally a single snapshot to keep the client
  // polling logic simple; refresh cadence lives on the client.
  router.get('/admin/diagnostics', (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }

    const allMeetings = meetingManager.listAll();
    // Sum unique participants across meetings (per-meeting unique, not
    // global unique — a user in two meetings counts twice). This matches
    // how `participantIds` is used elsewhere and keeps the aggregation cheap.
    let totalParticipants = 0;
    let totalMeetingConnections = 0;
    for (const m of allMeetings) {
      totalParticipants += m.participantIds.length;
      totalMeetingConnections += getActiveConnectionCount(m.id);
    }

    const uptimeSeconds = Math.floor(process.uptime());
    const mem = process.memoryUsage();
    // CPU time only ticks while the kernel actually schedules this process,
    // so it lags wall-clock uptime. The gap is a useful signal of how active
    // the server has been.
    const cpu = process.cpuUsage();
    const cpuSeconds = (cpu.user + cpu.system) / 1_000_000;

    res.json({
      process: {
        uptimeSeconds,
        cpuSeconds,
        nodeVersion: process.version,
        gitSha: process.env.GIT_SHA ?? null,
        memory: {
          rss: mem.rss,
          heapUsed: mem.heapUsed,
          heapTotal: mem.heapTotal,
          external: mem.external,
        },
      },
      meetings: {
        totalActive: allMeetings.length,
        totalParticipants,
        totalConnections: totalMeetingConnections,
      },
      sockets: {
        // `engine.clientsCount` includes connections that haven't joined a
        // meeting room yet, so it's strictly ≥ totalConnections above.
        // Defensively read it: the test harness passes a stub `io` without
        // an `engine`, and we don't want diagnostics to break those tests.
        totalClients: io.engine?.clientsCount ?? 0,
        // Cumulative count of `state:resync` requests since process
        // start. Should stay near zero — a rising number suggests the
        // delta-broadcast path is dropping or mis-applying events and
        // clients are repeatedly self-healing.
        ...getSocketCounters(),
      },
      // Cumulative HTTP traffic since process start. Health-probe hits
      // are excluded — the counter increments inside httpLogger, which
      // skips `/api/health`.
      http: getHttpCounters(),
      // Persistence health from the periodic 30-s sync sweep. A
      // `lastSyncFailedAt` newer than `lastSyncSucceededAt` (or a
      // growing `dirtyCount`) means the store is failing silently.
      persistence: meetingManager.getPersistenceHealth(),
      errors: {
        totalSinceStart: getErrorCount(),
        recent: getRecentErrors(),
      },
    });
  });

  // Soft-delete a meeting (admin only). Marks the meeting as deleted —
  // it stays in the store (and on the admin list, struck-through) so it
  // can be restored, and the 90-day retention sweep eventually reaps it.
  // Any currently-connected sockets are evicted so they fall through to
  // the meeting page's not-found UI.
  router.delete('/admin/meetings/:id', async (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }

    const meetingId = req.params.id;
    const ok = await meetingManager.softDelete(meetingId);
    if (!ok) {
      // Either the meeting doesn't exist or it was already deleted —
      // surface as 404 in both cases.
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    // Boot anyone currently sitting in the room. `disconnectSockets(true)`
    // closes the underlying connection rather than just leaving the room,
    // so connected clients see their socket go away and the existing
    // disconnect / not-found UI handles the rest.
    io.in(meetingId).disconnectSockets(true);
    res.json({ ok: true });
  });

  // --- Premium-user list (admin only) ---
  // Runtime-managed replacement for the former `PREMIUM_USERNAMES` env
  // var. Add/remove operations persist eagerly through the
  // `AppSettingsManager` and trigger a scoped re-broadcast to any
  // meeting rooms the affected user is sitting in, so badges/glow flip
  // on/off live without a page refresh.

  router.get('/admin/premium-users', async (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }
    // Should the list be unreadable, answer with an error, not an empty list.
    await appSettings.ensureLoaded();
    const response: PremiumUsersResponse = { users: await resolvePremiumUsers(appSettings.getPremiumUsernames()) };
    res.json(response);
  });

  router.post('/admin/premium-users', async (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }
    const parsed = PremiumUserBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    // `addPremiumUsername` returns the canonical form when a new row was
    // added, or null when the username was already present (idempotent —
    // admins double-clicking shouldn't see an error). We only broadcast
    // on an actual change so a repeated click doesn't generate spurious
    // socket traffic.
    const added = await appSettings.addPremiumUsername(parsed.data.username);
    if (added !== null) {
      notice('premium_user_added', { premiumUser: added, ...attributionFields(user) });
      broadcastPremiumChange(io, meetingManager, appSettings, added);
    }
    const response: PremiumUsersResponse = { users: await resolvePremiumUsers(appSettings.getPremiumUsernames()) };
    res.json({ ok: true, ...response });
  });

  router.delete('/admin/premium-users/:username', async (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }
    // Validate the path param through the same schema so an admin can't
    // remove garbage shapes. `decodeURIComponent` already happened in
    // Express's param parsing.
    const parsed = PremiumUserBodySchema.safeParse({ username: req.params.username });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? NOT_UNDERSTOOD_MESSAGE });
      return;
    }
    // `removePremiumUsername` returns the canonical reference that was
    // removed (or null if it wasn't present); broadcast on an actual change.
    const removed = await appSettings.removePremiumUsername(parsed.data.username);
    if (removed !== null) {
      notice('premium_user_removed', { premiumUser: removed, ...attributionFields(user) });
      broadcastPremiumChange(io, meetingManager, appSettings, removed);
    }
    const response: PremiumUsersResponse = { users: await resolvePremiumUsers(appSettings.getPremiumUsernames()) };
    res.json({ ok: true, ...response });
  });

  // Restore a soft-deleted meeting (admin only). Clears `deletedAt`
  // and persists immediately so the meeting becomes joinable again on
  // the next refresh.
  router.post('/admin/meetings/:id/restore', async (req, res) => {
    const user = req.session.user;
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: ADMINS_ONLY_MESSAGE });
      return;
    }

    const meetingId = req.params.id;
    const ok = await meetingManager.undelete(meetingId);
    if (!ok) {
      // 404 covers both "doesn't exist" and "wasn't deleted" — the
      // admin panel only surfaces Restore for rows it just saw with
      // a `deletedAt`, so either condition means the panel is stale.
      res.status(404).json({ error: 'Meeting not found or not deleted' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
