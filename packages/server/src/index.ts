// Load environment-specific .env file from the project root before anything else.
// When run via `npm run dev -w packages/server`, cwd is packages/server,
// so we resolve relative to this file's location (src/) → up to project root.
import { join } from 'node:path';
import dotenv from 'dotenv';
const projectRoot = join(import.meta.dirname, '../../..');
const envSuffix =
  process.env.NODE_ENV === 'production' ? 'production' : process.env.NODE_ENV === 'test' ? 'test' : 'development';
// `quiet` drops dotenv's startup banner, an unstructured stderr line that would
// otherwise sit among the structured entries from `logger.ts`.
dotenv.config({ path: join(projectRoot, `.env.${envSuffix}`), quiet: true });

import express from 'express';
import session from 'express-session';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import msgpackParser from 'socket.io-msgpack-parser';
import type { ClientToServerEvents, ServerToClientEvents } from '@tcq/shared';
import { MAX_SOCKET_MESSAGE_BYTES } from '@tcq/shared';
import './session.js'; // session type augmentation
import { MeetingManager } from './meetings.js';
import { FileMeetingStore } from './fileStore.js';
import { FirestoreMeetingStore } from './firestoreStore.js';
import type { MeetingStore } from './store.js';
import { AppSettingsManager } from './appSettingsManager.js';
import { FileAppSettingsStore, FirestoreAppSettingsStore, type AppSettingsStore } from './appSettingsStore.js';
import { createMeetingRoutes } from './routes.js';
import { createAuthRoutes } from './auth.js';
import { enabledProviders } from './auth/registry.js';
import { requireAuth } from './requireAuth.js';
import { mockAuth, isMockAuthEnabled } from './mockAuth.js';
import { refreshSessionUser } from './session.js';
import { securityHeaders } from './securityHeaders.js';
import { registerSocketHandlers } from './socket.js';
import { publicRoutes } from './publicRoutes.js';
import { httpLogger } from './httpLogger.js';
import { errorHandler } from './errorHandler.js';
import { saveBeforeExit } from './shutdown.js';
import { info, error as logError, critical, serialiseError } from './logger.js';

const app = express();
const httpServer = createServer(app);

const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  // In production, the client is served from the same Express server (same
  // origin), so no CORS configuration is needed. In development, the Vite
  // dev server proxies Socket.IO requests from a different port, so we
  // allow any localhost origin.
  cors:
    envSuffix === 'production'
      ? undefined
      : {
          origin: (origin, callback) => {
            if (!origin || /^https?:\/\/localhost(:\d+)?$/.test(origin)) {
              callback(null, true);
            } else {
              callback(new Error('Not allowed by CORS'));
            }
          },
          credentials: true,
        },
  // Enable WebSocket per-message deflate. Socket.IO v4 disables it by
  // default (most apps send many small messages where compression is a
  // net loss), but TCQ's large messages — the full MeetingState a socket
  // receives when it joins or resyncs, and deltas carrying whole agenda
  // items, queue entries, and user records — are dominated by repetitive
  // structure (user keys, entry shapes) that compresses well. The
  // threshold skips compression for anything under 1 KB so acks and
  // small deltas stay uncompressed.
  perMessageDeflate: { threshold: 1024 },
  // Replace the default JSON parser with MessagePack. Encodes typed
  // values directly (a number is a few bytes, not a decimal string;
  // a boolean is one byte, not "true"), so payloads are 20–40 % smaller
  // before compression kicks in. The client must be configured with
  // the same parser — see `packages/client/src/hooks/useSocketConnection.ts`.
  parser: msgpackParser,
  // Refuse (by disconnecting) any single message larger than this. The
  // largest message the schemas accept — a full chair list or poll — fits
  // well within it; the 1 MB default would let one message take a meeting
  // past Firestore's document limit in one go.
  maxHttpBufferSize: MAX_SOCKET_MESSAGE_BYTES,
});

const PORT = Number(process.env.PORT ?? 3000);
// In production, accept connections only from the same machine, where Caddy
// passes on everyone else's. Someone who got past it would avoid HTTPS, and
// could pose as any address, as the server takes Caddy's word for where a
// request came from.
const HOST = process.env.NODE_ENV === 'production' ? '127.0.0.1' : undefined;
const SESSION_SECRET = process.env.SESSION_SECRET ?? 'dev-secret-replace-me';
const STORE_TYPE = process.env.STORE ?? 'file';

/** How long to wait before another attempt to load the app settings. */
const APP_SETTINGS_RETRY_MS = 30_000;

// --- Persistence layer selection ---
// "file" (default) writes JSON files to .data/meetings/ — for local dev.
// "firestore" uses Google Cloud Firestore — for production.

let meetingStore: MeetingStore;
let appSettingsStore: AppSettingsStore;
let sessionStore: session.Store | undefined;

if (STORE_TYPE === 'firestore') {
  // Firestore for both meeting state and sessions.
  // Credentials are auto-discovered: the VM's service account in production,
  // Application Default Credentials (`gcloud auth application-default login`)
  // in local development.
  const { Firestore } = await import('@google-cloud/firestore');
  const { createFirestoreSessionStore } = await import('./firestoreSessionStore.js');

  // Use the FIRESTORE_DATABASE_ID env var if set, otherwise default.
  // Named databases (e.g. "mtcq-db") require this to be specified.
  const databaseId = process.env.FIRESTORE_DATABASE_ID;
  const firestoreOpts = databaseId ? { databaseId } : {};
  meetingStore = new FirestoreMeetingStore(firestoreOpts);
  appSettingsStore = new FirestoreAppSettingsStore(firestoreOpts);
  sessionStore = createFirestoreSessionStore(new Firestore(firestoreOpts));
} else {
  // File-based store for local development
  const dataDir = process.env.DATA_DIR ?? join(process.cwd(), '.data', 'meetings');
  info('file_store_initialised', { dataDir });
  const fileStore = new FileMeetingStore(dataDir);
  await fileStore.init();
  meetingStore = fileStore;
  // App settings live alongside the meetings directory, not inside it,
  // so `FileMeetingStore.loadAll` doesn't try to parse them as a meeting.
  appSettingsStore = new FileAppSettingsStore(join(dataDir, '..', 'app-settings.json'));
  // sessionStore left as undefined — uses express-session's default MemoryStore
}

const meetingManager = new MeetingManager(meetingStore);
const appSettingsManager = new AppSettingsManager(appSettingsStore);

// --- Session middleware (shared between Express and Socket.IO) ---

const sessionMiddleware = session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: sessionStore,
  cookie: {
    // Only use secure cookies in production (behind HTTPS).
    // NODE_ENV is set to 'production' in the Dockerfile.
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    // Secondary CSRF defence behind the OAuth `state` nonce: the browser won't
    // attach the session cookie to cross-site requests. `lax` (not `strict`)
    // still sends it on the top-level navigation back from the OAuth provider's
    // callback redirect, which is exactly the flow we need to keep working.
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
});

// Trust the Cloud Run reverse proxy so secure cookies work
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// --- Express middleware ---

// Send security headers (e.g. Referrer-Policy, to avoid leaking meeting links)
// on every response. Mounted first so it covers auth, API, and static assets.
app.use(securityHeaders);

// Structured access logging — emits a GCP HttpRequest-shaped entry when each
// response finishes, by when the middleware below has found the user, if the
// request has one.
app.use(httpLogger);

// The client's files and the endpoints for everyone, before the session
// middleware so that they don't look up a session. In production, the client
// is served from here; in development, the Vite dev server serves it.
app.use(publicRoutes(join(import.meta.dirname, '../../client/dist'), meetingManager));

app.use(express.json());
app.use(sessionMiddleware);

// Bring the session's user up to date. Mounted right after the session
// middleware and before mock auth, and on the Socket.IO engine path too (see
// below), so that WebSocket handshakes see the same user.
app.use(refreshSessionUser);

// Mock auth: when no authentication provider is configured, inject a fake
// user so features work without an OAuth App. Does nothing otherwise.
app.use(mockAuth);

// --- Auth routes (no requireAuth — these handle the login flow) ---

app.use('/auth', createAuthRoutes());

// --- Protected API routes ---

app.use('/api', requireAuth, createMeetingRoutes(meetingManager, io, appSettingsManager));

// Error-handling middleware must be registered last so it catches errors
// from every route and middleware above.
app.use(errorHandler);

// --- Socket.IO ---

// Share the Express session with Socket.IO so that WebSocket connections
// are authenticated using the same session cookie.
io.engine.use(sessionMiddleware);

// Bring the session's user up to date on the socket handshake too, before
// mock auth — otherwise a returning user's WebSocket would carry one that is
// still in an old shape, or still an admin.
io.engine.use(refreshSessionUser);

// Apply mock auth to socket handshake requests (only effective when no
// provider is configured — otherwise it's a no-op).
io.engine.use(mockAuth);

// Register all Socket.IO event handlers (join, disconnect, etc.)
registerSocketHandlers(io, meetingManager, appSettingsManager);

// --- Start ---

// --- Process-level error handlers ---
// Cloud Run recycles the instance on exit(1), which is safer than letting
// the process continue in an undefined state after an uncaught error. We
// log a CRITICAL entry first so the cause shows up in Cloud Logging even
// though the exit will terminate any buffered writes.
process.on('uncaughtException', (err) => {
  critical('uncaught_exception', { error: serialiseError(err) });
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  critical('unhandled_rejection', { error: serialiseError(reason) });
  process.exit(1);
});

async function start() {
  // Log which modes are active
  info('server_starting', { persistence: STORE_TYPE });
  // 'oauth' when real providers are configured, 'mock' for the dev auto-login,
  // and 'none' when neither applies (e.g. a production deploy missing its OAuth
  // credentials) — that state fails closed, so surface it loudly in the logs.
  const providerIds = enabledProviders().map((p) => p.id);
  info('auth_mode', {
    mode: providerIds.length > 0 ? 'oauth' : isMockAuthEnabled() ? 'mock' : 'none',
    providers: providerIds,
  });

  // Restore any persisted meetings from the store. If this fails
  // (e.g. Firestore not yet set up), log the error but continue
  // starting — the server should still be reachable so Cloud Run's
  // health check passes and we can diagnose via logs.
  try {
    await meetingManager.restore();
  } catch (err) {
    logError('restore_failed', { error: serialiseError(err) });
  }

  // Load admin-managed app settings (currently: the premium-tier user list).
  // The server starts even if that fails, as it only costs premium users
  // their badge until a later attempt succeeds.
  const loadAppSettings = async () => {
    try {
      await appSettingsManager.ensureLoaded();
    } catch (err) {
      logError('appsettings_load_failed', { error: serialiseError(err) });
      setTimeout(() => void loadAppSettings(), APP_SETTINGS_RETRY_MS).unref();
    }
  };
  await loadAppSettings();

  // Start periodic sync (writes dirty meetings to the store every 30 seconds)
  meetingManager.startPeriodicSync();

  saveBeforeExit(io, meetingManager);

  // Start periodic expiry sweep (removes meetings with no interaction in 90 days)
  meetingManager.startExpirySweep();

  // Surface EADDRINUSE with a banner before exiting — concurrently
  // interleaves output from both workspaces during `npm run dev`, so the
  // structured `critical` log line is easy to miss. Without this, the
  // server dies silently while Vite keeps running and proxying /auth and
  // /api requests to whatever other process is squatting on PORT.
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error('');
      console.error('==================================================================');
      console.error(`  Port ${PORT} is already in use.`);
      console.error('  Another process (perhaps a previous `npm run dev`) is bound to');
      console.error(`  this port. Stop it (e.g. \`lsof -ti:${PORT} | xargs kill\`) and try again.`);
      console.error('==================================================================');
      console.error('');
      process.exit(1);
    }
    critical('server_error', { error: serialiseError(err) });
    process.exit(1);
  });

  httpServer.listen({ port: PORT, host: HOST }, () => {
    info('server_listening', { port: PORT });
  });
}

start().catch((err) => {
  critical('startup_failed', { error: serialiseError(err) });
  process.exit(1);
});
