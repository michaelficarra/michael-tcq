/**
 * The page at a link to no meeting: the link has a mistake in it, or the
 * meeting has been deleted. It offers the 2 likely ways on: correcting the ID,
 * which starts in the join field, or going to one of the user's own meetings,
 * both just as on the home page.
 *
 * It stands in for the whole meeting page, which has no meeting to show tabs,
 * a connection status, or shortcuts for.
 */

import { Link } from 'react-router-dom';
import { JoinMeetingForm } from './JoinMeetingForm.js';
import { KeyboardShortcuts } from './KeyboardShortcuts.js';
import { Logo } from './Logo.js';
import { MyMeetingsPanel } from './MyMeetingsPanel.js';
import { TopBar } from './TopBar.js';
import { UserMenu } from './UserMenu.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { userBadgeContent } from '../lib/userNames.js';

export function MeetingNotFound({ meetingId }: { meetingId: string }) {
  const { user } = useAuth();
  // The top bar's only step is to hide the user's name, which their avatar
  // stands for, as on the home page. What is left fits the narrowest phones.
  const [rowRef, steps] = useStepsToFit(1, userBadgeContent(user));

  return (
    <div className="h-dvh flex flex-col bg-stone-50 dark:bg-stone-900 text-stone-900 dark:text-stone-100">
      <TopBar rowRef={rowRef} className="justify-between gap-3">
        {/* The link's padding makes the bar as tall as the other pages', and the logo draws its focus ring. */}
        <Link to="/" className="group flex shrink-0 items-center py-3 focus-visible:outline-none">
          <Logo className="rounded-control text-xl group-focus-visible:focus-ring sm:text-2xl" />
        </Link>
        <div className="flex shrink-0 items-stretch">
          <UserMenu avatarOnly={steps > 0} />
        </div>
      </TopBar>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-6 sm:pt-12">
          {/* The ID is whatever the address bar held, so it may be long, with nowhere to break. */}
          <h1 className="mb-2 text-2xl font-semibold text-balance [overflow-wrap:anywhere] text-stone-800 dark:text-stone-200">
            There’s no meeting called “{meetingId}”
          </h1>
          <p className="mb-4 text-stone-600 dark:text-stone-300">
            Check the link for a typing mistake. Meetings are also deleted some time after their last use.
          </p>
          <JoinMeetingForm initialInput={meetingId} />
          <MyMeetingsPanel />
        </div>
      </main>

      {/* The app-wide General group alone (`?` and `,`). */}
      <KeyboardShortcuts />
    </div>
  );
}
