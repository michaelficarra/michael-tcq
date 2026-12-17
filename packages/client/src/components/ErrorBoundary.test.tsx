import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as reportError from '../lib/reportError.js';
import { ErrorBoundary } from './ErrorBoundary.js';

function Explosive({ fails }: { fails: boolean }) {
  if (fails) throw new Error('Failed to render');
  return <p>Rendered</p>;
}

describe('ErrorBoundary', () => {
  // React reports every caught error to the console.
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it('shows the fallback in place of children that fail, and leaves the rest of the page', () => {
    render(
      <>
        <p>Beside it</p>
        <ErrorBoundary fallback={<p>Fallback</p>}>
          <Explosive fails />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByText('Fallback')).toBeInTheDocument();
    expect(screen.getByText('Beside it')).toBeInTheDocument();
  });

  it('reports what failed, and where among the components', () => {
    const report = vi.spyOn(reportError, 'reportClientError').mockImplementation(() => {});
    render(
      <ErrorBoundary fallback={<p>Fallback</p>}>
        <Explosive fails />
      </ErrorBoundary>,
    );
    expect(report).toHaveBeenCalledExactlyOnceWith(
      'render',
      expect.objectContaining({ message: 'Failed to render' }),
      expect.stringContaining('Explosive'),
    );
  });

  it('tries again only when its reset key changes', () => {
    const scene = (resetKey: number, fails: boolean) => (
      <ErrorBoundary resetKey={resetKey} fallback={<p>Fallback</p>}>
        <Explosive fails={fails} />
      </ErrorBoundary>
    );
    const { rerender } = render(scene(1, true));
    rerender(scene(1, false));
    expect(screen.getByText('Fallback')).toBeInTheDocument();
    rerender(scene(2, false));
    expect(screen.getByText('Rendered')).toBeInTheDocument();
    rerender(scene(3, true));
    expect(screen.getByText('Fallback')).toBeInTheDocument();
  });
});
