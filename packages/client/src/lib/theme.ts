/**
 * Theme preference: the stored value, its persistence, and how it maps onto
 * the `dark` and `high-contrast` classes that Tailwind's `dark:` and
 * `contrast-more:` variants key off (see index.css).
 *
 * Lives outside PreferencesContext so `main.tsx` can apply the stored
 * preference eagerly — before React renders, to avoid a flash of light content
 * — without duplicating the computation.
 */

/** Every selectable theme, in the order the Preferences modal lists them. */
export const THEMES = [
  'light',
  'dark',
  'high-contrast-light',
  'high-contrast-dark',
  'system',
  'inverse-system',
  'random',
  'inverse-random',
] as const;

export type Theme = (typeof THEMES)[number];

const THEME_STORAGE_KEY = 'tcq-theme-preference';

// Kept as a single constant because the e2e matchMedia mock intercepts this
// exact string; a divergence here would silently bypass the mock.
const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

/** Matches while the OS asks for more contrast, such as with Increase contrast on a Mac. */
const SYSTEM_HIGH_CONTRAST_QUERY = '(prefers-contrast: more)';

/**
 * One coin flip per page load, shared by `random` and `inverse-random` so the
 * two always resolve to exact opposites of each other. Drawn at module init
 * rather than per call, so re-applying the same preference (switching between
 * the two in the modal, an OS change) reads a stable value instead of
 * re-rolling; a reload draws afresh.
 */
const randomDark = Math.random() < 0.5;

/** The colours to draw the app in, as 2 independent choices: each combination is a palette in index.css. */
interface Palette {
  dark: boolean;
  highContrast: boolean;
}

/** The inputs a preference can be resolved against, threaded in so the resolution stays pure. */
interface PaletteInputs {
  /** Whether the OS reports `prefers-color-scheme: dark`. */
  systemDark: boolean;
  /** Whether the OS reports `prefers-contrast: more`. */
  systemHighContrast: boolean;
  /** This page load's coin flip. */
  randomDark: boolean;
}

function isTheme(value: string | null): value is Theme {
  return (THEMES as readonly (string | null)[]).includes(value);
}

/** The stored preference, or `'system'` if absent, unrecognised, or unreadable. */
export function getTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (isTheme(stored)) return stored;
  } catch {
    // fall through to default
  }
  return 'system';
}

export function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Silently fail if localStorage is unavailable
  }
}

/**
 * Whether the effective palette is derived from the OS settings, and so has to
 * be recomputed whenever one of them changes.
 */
export function tracksSystem(theme: Theme): boolean {
  return theme === 'system' || theme === 'inverse-system';
}

/**
 * Resolve a preference to a concrete palette.
 *
 * `inverse-system` inverts only the colour scheme. Someone who has asked their
 * OS for more contrast needs it whichever way round the colours are.
 */
export function resolvePalette(theme: Theme, inputs: PaletteInputs): Palette {
  switch (theme) {
    case 'light':
      return { dark: false, highContrast: false };
    case 'dark':
      return { dark: true, highContrast: false };
    case 'high-contrast-light':
      return { dark: false, highContrast: true };
    case 'high-contrast-dark':
      return { dark: true, highContrast: true };
    case 'system':
      return { dark: inputs.systemDark, highContrast: inputs.systemHighContrast };
    case 'inverse-system':
      return { dark: !inputs.systemDark, highContrast: inputs.systemHighContrast };
    case 'random':
      return { dark: inputs.randomDark, highContrast: false };
    case 'inverse-random':
      return { dark: !inputs.randomDark, highContrast: false };
  }
}

/** The palette that a preference calls for, with the OS settings as they are now. */
export function currentPalette(theme: Theme): Palette {
  return resolvePalette(theme, {
    systemDark: window.matchMedia(SYSTEM_DARK_QUERY).matches,
    systemHighContrast: window.matchMedia(SYSTEM_HIGH_CONTRAST_QUERY).matches,
    randomDark,
  });
}

/** Apply the effective palette by toggling the `dark` and `high-contrast` classes on <html>. */
export function applyTheme(theme: Theme): void {
  const { dark, highContrast } = currentPalette(theme);
  const { classList } = document.documentElement;
  classList.toggle('dark', dark);
  classList.toggle('high-contrast', highContrast);
}

/** Subscribe to changes of the OS settings that the palette can follow. Returns an unsubscribe function. */
export function watchSystem(onChange: () => void): () => void {
  const queries = [SYSTEM_DARK_QUERY, SYSTEM_HIGH_CONTRAST_QUERY].map((query) => window.matchMedia(query));
  for (const query of queries) query.addEventListener('change', onChange);
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange);
  };
}
