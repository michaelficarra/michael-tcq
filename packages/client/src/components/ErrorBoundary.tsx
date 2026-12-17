/**
 * Contains a failure to render. Without a boundary, React removes the whole
 * page when any component throws while rendering, and since most of what is
 * rendered comes from the meeting, every participant would lose it at once.
 *
 * There is one around the whole app (`ErrorPage`), and one around each of the
 * meeting's tabs (`TabBoundary`), so that a tab that fails leaves the others,
 * and the entry buttons and chair dock below them, working.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { reportClientError } from '../lib/reportError.js';
import { ActionButton } from './ui/ActionButton.js';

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

  componentDidCatch(error: unknown, { componentStack }: ErrorInfo) {
    reportClientError('render', error, componentStack ?? undefined);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The boundary around the contents of one of the meeting's tabs, inside its
 * panel. It tries them again each time the meeting changes, as the change
 * may have removed what they failed on.
 */
export function TabBoundary({ children }: { children: ReactNode }) {
  const { meeting } = useMeetingState();
  return (
    <ErrorBoundary
      resetKey={meeting}
      fallback={
        <div className="w-full p-page">
          <div role="alert" className="max-w-xl mx-auto mt-12 text-center">
            <h2 className="text-xl font-semibold text-title mb-2">This tab can’t be shown</h2>
            <p className="text-body">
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
      <h1 className="text-xl font-semibold text-title mb-2">Something went wrong</h1>
      <p className="text-body mb-4">TCQ couldn’t show this page. Reloading may fix it.</p>
      <ActionButton onClick={() => window.location.reload()} look="primary">
        Reload
      </ActionButton>
    </main>
  );
}
