import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  THEMES,
  applyTheme,
  getTheme,
  persistTheme,
  resolvePalette,
  tracksSystem,
  watchSystem,
  type Theme,
} from './theme.js';

const root = document.documentElement;

beforeEach(() => {
  localStorage.clear();
  root.classList.remove('dark', 'high-contrast');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Replace the setup.ts matchMedia stub with a device that has the given
 * settings. Returns a function that changes 1 of them, as a user would while
 * the page is open.
 */
function stubDevice({ dark = false, highContrast = false } = {}) {
  const queries = {
    '(prefers-color-scheme: dark)': dark,
    '(prefers-contrast: more)': highContrast,
  };
  type Query = keyof typeof queries;
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('matchMedia', (query: Query) => {
    if (!listeners.has(query)) listeners.set(query, new Set());
    return {
      get matches() {
        return queries[query];
      },
      addEventListener: (_: 'change', listener: () => void) => listeners.get(query)!.add(listener),
      removeEventListener: (_: 'change', listener: () => void) => listeners.get(query)!.delete(listener),
    };
  });
  return (query: Query, matches: boolean) => {
    queries[query] = matches;
    for (const listener of listeners.get(query) ?? []) listener();
  };
}

describe('resolvePalette', () => {
  const off = { systemDark: false, systemHighContrast: false, randomDark: false };
  const on = { systemDark: true, systemHighContrast: true, randomDark: true };

  // The themes that name a palette, whatever the device or the coin says.
  const pinned: [Theme, boolean, boolean][] = [
    // theme, dark, highContrast
    ['light', false, false],
    ['dark', true, false],
    ['high-contrast-light', false, true],
    ['high-contrast-dark', true, true],
  ];

  for (const [theme, dark, highContrast] of pinned) {
    it(`${theme} is the same on every device`, () => {
      expect(resolvePalette(theme, off)).toEqual({ dark, highContrast });
      expect(resolvePalette(theme, on)).toEqual({ dark, highContrast });
    });
  }

  for (const systemDark of [false, true]) {
    for (const systemHighContrast of [false, true]) {
      // The coin flip must make no difference to the themes that follow the device.
      for (const randomDark of [false, true]) {
        const inputs = { systemDark, systemHighContrast, randomDark };
        const device =
          `a ${systemDark ? 'dark' : 'light'} device that asks for ${systemHighContrast ? 'more' : 'no more'} contrast ` +
          `and a ${randomDark ? 'dark' : 'light'} coin flip`;

        it(`system follows both settings of ${device}`, () => {
          expect(resolvePalette('system', inputs)).toEqual({ dark: systemDark, highContrast: systemHighContrast });
        });

        it(`inverse-system inverts the colour scheme, but not the contrast, of ${device}`, () => {
          expect(resolvePalette('inverse-system', inputs)).toEqual({
            dark: !systemDark,
            highContrast: systemHighContrast,
          });
        });

        it(`the random themes ignore ${device}, other than the coin flip`, () => {
          expect(resolvePalette('random', inputs)).toEqual({ dark: randomDark, highContrast: false });
          expect(resolvePalette('inverse-random', inputs)).toEqual({ dark: !randomDark, highContrast: false });
        });
      }
    }
  }
});

describe('tracksSystem', () => {
  it('is true only for the themes derived from the OS setting', () => {
    expect(THEMES.filter(tracksSystem)).toEqual(['system', 'inverse-system']);
  });
});

describe('applyTheme', () => {
  it('marks the page with each part of the palette, and clears the marks of the last', () => {
    applyTheme('high-contrast-dark');
    expect([...root.classList].sort()).toEqual(['dark', 'high-contrast']);

    applyTheme('high-contrast-light');
    expect([...root.classList]).toEqual(['high-contrast']);

    applyTheme('dark');
    expect([...root.classList]).toEqual(['dark']);

    applyTheme('light');
    expect([...root.classList]).toEqual([]);
  });

  it('reads both of the device’s settings for the system theme', () => {
    stubDevice({ dark: true, highContrast: true });
    applyTheme('system');
    expect([...root.classList].sort()).toEqual(['dark', 'high-contrast']);
  });

  // The coin flip is module-level and unpredictable by design, so these assert
  // the properties that hold whichever way it landed.
  it('applies opposite palettes for random and inverse-random', () => {
    applyTheme('random');
    const drawnDark = root.classList.contains('dark');

    applyTheme('inverse-random');
    expect(root.classList.contains('dark')).toBe(!drawnDark);
  });

  it('keeps the same palette when random is re-applied within a page load', () => {
    applyTheme('random');
    const drawnDark = root.classList.contains('dark');

    // A per-call Math.random() would fail this within a few iterations.
    for (let i = 0; i < 20; i++) {
      applyTheme('random');
      expect(root.classList.contains('dark')).toBe(drawnDark);
    }
  });
});

describe('watchSystem', () => {
  it('reports a change to either of the device’s settings, until unsubscribed', () => {
    const change = stubDevice();
    const onChange = vi.fn();
    const unsubscribe = watchSystem(onChange);

    change('(prefers-color-scheme: dark)', true);
    expect(onChange).toHaveBeenCalledTimes(1);
    change('(prefers-contrast: more)', true);
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    change('(prefers-color-scheme: dark)', false);
    change('(prefers-contrast: more)', false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('getTheme', () => {
  it('defaults to system when nothing is stored', () => {
    expect(getTheme()).toBe('system');
  });

  it('round-trips every selectable theme through localStorage', () => {
    for (const theme of THEMES) {
      persistTheme(theme);
      expect(getTheme()).toBe(theme);
    }
  });

  it('falls back to system for an unrecognised stored value', () => {
    // e.g. a preference written by a newer build, then rolled back.
    localStorage.setItem('tcq-theme-preference', 'solarized');
    expect(getTheme()).toBe('system');
  });
});
