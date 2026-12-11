/**
 * Login page — shown when the user is not authenticated.
 *
 * Says where signing in leads: to the meeting whose link the visitor followed,
 * named and marked as live if it is, or else to TCQ. A link to no meeting is
 * reported here, rather than only after signing in.
 *
 * Below that is a "Sign in with …" button per configured
 * authentication provider (fetched from `/api/auth/providers`), each
 * redirecting to `/auth/:id` to start that provider's OAuth flow. In
 * mock-auth (dev) mode the endpoint returns a single `mock` pseudo-provider,
 * which renders as a distinct teal "Enter dev mode" button (with a caption
 * flagging it as mock auth) so it's never mistaken for a real provider — and
 * still offers a way back in after an explicit logout.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useMatch } from 'react-router-dom';
import type { MeetingPreview } from '@tcq/shared';
import { Logo } from '../components/Logo.js';
import { GitHubMark, OrcidMark, DiscordMark, GoogleMark, MicrosoftMark, DevMark } from '../components/BrandLogos.js';
import { MeetingLiveStatus } from '../components/ConnectionStatus.js';

interface AuthProvider {
  id: string;
  label: string;
}

interface Brand {
  className: string;
  logo: ReactNode;
  /** Full button text. When omitted the button reads "Sign in with {label}". */
  text?: string;
  /** Small caption rendered beneath the button (e.g. the dev-mode warning). */
  caption?: string;
}

/**
 * Per-provider button styling. Real providers use their official brand colour
 * with a contrasting mark (white on GitHub's charcoal; dark on ORCID's green,
 * since white on `#a6ce39` fails contrast; white on Discord's Blurple; dark text
 * on Google's mandated white variant). The dev `mock` pseudo-provider deliberately looks *unlike* a real
 * provider: TCQ teal, a code-bracket glyph, and explicit "dev mode" wording so
 * nobody mistakes it for a production login.
 */
const PROVIDER_BRAND: Record<string, Brand> = {
  github: {
    className: 'bg-[#24292f] text-white border border-[#8c8c8c] hover:bg-[#2b3137]',
    logo: <GitHubMark />,
  },
  orcid: {
    className: 'bg-[#a6ce39] text-[#1f2328] border border-[#8c8c8c] hover:bg-[#99be33]',
    logo: <OrcidMark />,
  },
  discord: {
    // Discord's Blurple (#5865F2) brand button: white text and white Clyde
    // mark (via currentColor), sharing the common neutral border. White-on-
    // Blurple is a sanctioned Discord logo variant, so no hard-coded fill.
    className: 'bg-[#5865F2] text-white border border-[#8c8c8c] hover:bg-[#4752c4]',
    logo: <DiscordMark />,
  },
  google: {
    // Google's "Sign in with Google" white variant: white background, dark
    // text, thin grey border (#747775). Permitted in both light and dark mode;
    // the text and the multi-colour "G" mark are mandated by the branding
    // guidelines, so the text is set here and the mark is never recoloured.
    className: 'bg-white text-[#1f1f1f] border border-[#747775] hover:bg-[#f8f9fa]',
    logo: <GoogleMark />,
    text: 'Sign in with Google',
  },
  microsoft: {
    // Microsoft's "Sign in with Microsoft" light variant: white background,
    // grey border (#8c8c8c) and text (#5e5e5e). Both the text and the
    // four-colour squares mark are mandated by the branding guidelines, so the
    // text is set here and the mark is never recoloured.
    className: 'bg-white text-[#5e5e5e] border border-[#8c8c8c] hover:bg-[#f3f3f3]',
    logo: <MicrosoftMark />,
    text: 'Sign in with Microsoft',
  },
  mock: {
    className: 'bg-teal-700 text-white hover:bg-teal-800',
    logo: <DevMark />,
    text: 'Enter dev mode',
    caption: 'Mock authentication — no OAuth provider is configured.',
  },
};

const NEUTRAL_BRAND: Brand = {
  className: 'bg-stone-800 text-white hover:bg-stone-900 dark:bg-stone-200 dark:text-stone-900 dark:hover:bg-stone-300',
  logo: null,
};

/** How long to wait for a meeting's lookup before offering to sign in without it. */
const MEETING_LOOKUP_TIMEOUT_MS = 3000;

/** What is known of the meeting whose link the visitor followed. */
type LinkedMeeting =
  | { status: 'pending' }
  | { status: 'found'; preview: MeetingPreview }
  /** The server knows no such meeting. */
  | { status: 'missing' }
  /** The visitor didn't follow a meeting's link, or the lookup failed. */
  | { status: 'unknown' };

/** Looks up the meeting with this ID. Never rejects, as signing in must work whatever happens here. */
async function lookUpMeeting(meetingId: string): Promise<LinkedMeeting> {
  try {
    const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/preview`, {
      signal: AbortSignal.timeout(MEETING_LOOKUP_TIMEOUT_MS),
    });
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) return { status: 'unknown' };
    return { status: 'found', preview: await res.json() };
  } catch {
    return { status: 'unknown' };
  }
}

/** Looks up the meeting a visitor followed a link to, once; `meetingId` is undefined anywhere else. */
function useLinkedMeeting(meetingId: string | undefined): LinkedMeeting {
  // Kept with the ID it answers for, so that an answer is never shown for another meeting.
  const [answer, setAnswer] = useState<{ meetingId: string; linked: LinkedMeeting } | null>(null);

  useEffect(() => {
    if (meetingId === undefined) return;
    let cancelled = false;
    lookUpMeeting(meetingId).then((linked) => {
      if (!cancelled) setAnswer({ meetingId, linked });
    });
    return () => {
      cancelled = true;
    };
  }, [meetingId]);

  if (meetingId === undefined) return { status: 'unknown' };
  return answer?.meetingId === meetingId ? answer.linked : { status: 'pending' };
}

const HEADING_CLASSES =
  'text-2xl font-semibold text-balance [overflow-wrap:anywhere] text-stone-800 dark:text-stone-200';

/** The text above the sign-in buttons, which says where signing in leads. */
function Welcome({ linked, meetingId }: { linked: LinkedMeeting; meetingId: string | undefined }) {
  if (linked.status === 'found') {
    const { title, liveConnections } = linked.preview;
    return (
      <>
        <p className="mb-1 text-stone-500 dark:text-stone-400">Sign in to join</p>
        <h1 className={HEADING_CLASSES}>{title}</h1>
        {liveConnections !== undefined && (
          <p className="mt-1">
            <MeetingLiveStatus connections={liveConnections} />
          </p>
        )}
      </>
    );
  }
  if (linked.status === 'missing') {
    return (
      <>
        <h1 className={`mb-2 ${HEADING_CLASSES}`}>There’s no meeting called “{meetingId}”</h1>
        <p className="text-balance text-stone-500 dark:text-stone-400">
          Check the link for a typing mistake, or sign in to find your meetings.
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className={`mb-2 ${HEADING_CLASSES}`}>Welcome to TCQ</h1>
      <p className="text-stone-500 dark:text-stone-400">A structured meeting discussion queue.</p>
    </>
  );
}

export function LoginPage() {
  // Preserve whatever deep-link the user landed on so the server's auth
  // handler can redirect back here after OAuth completes. For "/" we skip
  // the query param — it's the default redirect target.
  const { pathname, search, hash } = useLocation();
  const current = `${pathname}${search}${hash}`;
  const returnToQuery = current === '/' ? '' : `?returnTo=${encodeURIComponent(current)}`;

  // The page is rendered outside the app's routes, whatever the URL, so it
  // matches the meeting page's route for itself.
  const meetingId = useMatch('/meeting/:id')?.params.id;
  const linked = useLinkedMeeting(meetingId);

  const [providers, setProviders] = useState<AuthProvider[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/providers')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('failed'))))
      .then((data: { providers?: AuthProvider[] }) => {
        if (!cancelled) setProviders(data.providers ?? []);
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="h-dvh bg-stone-50 dark:bg-stone-900 text-stone-900 dark:text-stone-100 flex flex-col">
      <header className="shrink-0 border-b border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-6 py-3">
        <Logo className="text-2xl" />
      </header>

      {/*
       * The page's single scroll container. The card is centred with `m-auto`
       * rather than `justify-center`: in a scroll container, centring via
       * justify-content pushes overflow above the scrollport's origin, where
       * scrolling can't reach it. Auto margins collapse to 0 once free space
       * runs out, so centring degrades into top-alignment and the whole card
       * stays reachable on a short viewport.
       */}
      <main className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {/* Held back until the meeting's lookup settles: the text above the
            buttons decides where they sit, and they mustn't move under the
            pointer as it arrives. */}
        {linked.status !== 'pending' && (
          <div className="text-center m-auto w-full max-w-xl px-6 py-8">
            <div className="mb-6">
              <Welcome linked={linked} meetingId={meetingId} />
            </div>
            {/* A width of their own, so that a long title above doesn't stretch them. */}
            <div className="mx-auto flex w-72 max-w-full flex-col items-stretch gap-3">
              {(providers ?? []).map((provider) => {
                const brand = PROVIDER_BRAND[provider.id] ?? NEUTRAL_BRAND;
                return (
                  <div key={provider.id} className="flex flex-col items-stretch gap-1.5">
                    <a
                      href={`/auth/${provider.id}${returnToQuery}`}
                      className={`inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg font-medium
                                 transition-colors ${brand.className}`}
                    >
                      {brand.logo}
                      {brand.text ?? `Sign in with ${provider.label}`}
                    </a>
                    {brand.caption ? (
                      <p className="text-xs text-stone-500 dark:text-stone-400">{brand.caption}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
