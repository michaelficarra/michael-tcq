/**
 * Contains a failure to render. Without a boundary, React removes the whole
 * page when any component throws while rendering, and since most of what is
 * rendered comes from the meeting, every participant would lose it at once.
 *
 * There is one around the whole app (`ErrorPage`), and one around each of the
 * meeting's tabs (`TabBoundary`), so that a tab that fails leaves the others,
 * and the entry buttons and chair dock below them, working.
 */

import { Component, type ReactNode } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { TAB_LABELS, type Tab } from '../lib/meetingTabs.js';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Shown instead of the children once any of them fails to render. */
  fallback: ReactNode;
  /** Rendering the children is tried again whenever this changes. */
  resetKey?: unknown;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean; resetKey: unknown }> {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps({ resetKey }: ErrorBoundaryProps, state: { resetKey: unknown }) {
    return Object.is(resetKey, state.resetKey) ? null : { failed: false, resetKey };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The boundary around one of the meeting's tabs. It tries the tab again each
 * time the meeting changes, as the change may have removed what it failed on.
 */
export function TabBoundary({ tab, hidden, children }: { tab: Tab; hidden: boolean; children: ReactNode }) {
  const { meeting } = useMeetingState();
  return (
    <ErrorBoundary
      resetKey={meeting}
      fallback={
        <div id={`panel-${tab}`} role="tabpanel" aria-label={TAB_LABELS[tab]} hidden={hidden} className="p-4 sm:p-6">
          <div role="alert" className="max-w-xl mx-auto mt-12 text-center">
            <h2 className="text-xl font-semibold text-stone-800 dark:text-stone-200 mb-2">This tab can’t be shown</h2>
            <p className="text-stone-600 dark:text-stone-400">
              Something in the meeting is stopping it from being displayed. The rest of the meeting still works.
            </p>
          </div>
        </div>
      }
    >
      {children}
    </ErrorBoundary>
  );
}

/** Shown in place of the whole app when it fails to render. */
export function ErrorPage() {
  return (
    <main
      role="alert"
      className="h-dvh overflow-y-auto bg-stone-50 dark:bg-stone-900 flex flex-col items-center justify-center p-6 text-center"
    >
      <h1 className="text-xl font-semibold text-stone-800 dark:text-stone-200 mb-2">Something went wrong</h1>
      <p className="text-stone-600 dark:text-stone-400 mb-4">TCQ couldn’t show this page. Reloading may fix it.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium hover:bg-teal-800 transition-colors cursor-pointer"
      >
        Reload
      </button>
    </main>
  );
}
