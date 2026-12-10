import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { PHONE_MEDIA_QUERY, usePhoneLayout } from './usePhoneLayout.js';
import { matchPhone } from '../test/matchPhone.js';

function Layout() {
  return <p>{usePhoneLayout() ? 'phone' : 'wide'}</p>;
}

/**
 * A `matchMedia` whose phone query can be flipped, firing `change` at its
 * listeners as a browser does when the window crosses the breakpoint.
 */
function fakeMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const matchMedia = vi.fn((query: string) => ({
    get matches() {
      return query === PHONE_MEDIA_QUERY && matches;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    matchMedia,
    listeners,
    set(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

let restore: (() => void) | undefined;

afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
});

describe('usePhoneLayout', () => {
  it('is the same condition as Tailwind’s max-sm: variant', () => {
    expect(PHONE_MEDIA_QUERY).toBe('(width < 40rem)');
  });

  it('is false on a wide screen, as in jsdom by default', () => {
    render(<Layout />);
    expect(screen.getByText('wide')).toBeInTheDocument();
  });

  it('is true while the phone query matches', () => {
    restore = matchPhone(true);
    render(<Layout />);
    expect(screen.getByText('phone')).toBeInTheDocument();
  });

  it('follows the window across the breakpoint', () => {
    const fake = fakeMatchMedia(false);
    vi.stubGlobal('matchMedia', fake.matchMedia);
    render(<Layout />);
    expect(screen.getByText('wide')).toBeInTheDocument();

    act(() => fake.set(true));
    expect(screen.getByText('phone')).toBeInTheDocument();
    act(() => fake.set(false));
    expect(screen.getByText('wide')).toBeInTheDocument();
  });

  it('stops listening once unmounted', () => {
    const fake = fakeMatchMedia(false);
    vi.stubGlobal('matchMedia', fake.matchMedia);
    const { unmount } = render(<Layout />);
    expect(fake.listeners.size).toBe(1);
    unmount();
    expect(fake.listeners.size).toBe(0);
  });
});
