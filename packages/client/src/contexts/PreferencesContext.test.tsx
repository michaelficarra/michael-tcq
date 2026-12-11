/**
 * Tests for how PreferencesContext reads what it finds in localStorage, which
 * an earlier version of the app may have written. What each preference does is
 * covered with the component or hook that it affects.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { PreferencesProvider, usePreferences } from './PreferencesContext.js';

const STORAGE_KEY = 'tcq-notification-prefs';

/** The notification preferences that the app starts with when `stored` is in localStorage. */
function prefsFrom(stored: string | null) {
  if (stored !== null) localStorage.setItem(STORAGE_KEY, stored);
  return renderHook(() => usePreferences(), { wrapper: PreferencesProvider }).result.current.notificationPrefs;
}

beforeEach(() => {
  localStorage.clear();
});

describe('stored notification preferences', () => {
  it('keeps each stored choice, and gives a preference added since then its default', () => {
    const defaults = prefsFrom(null);
    const stored: Partial<typeof defaults> = { ...defaults, onAgendaAdvance: false, onPointOfOrder: true };
    delete stored.onMyTurnToSpeak;
    expect(prefsFrom(JSON.stringify(stored))).toEqual({ ...defaults, onAgendaAdvance: false, onPointOfOrder: true });
  });

  it.each(['null', '3', '[]', '{"onAgendaAdvance":null}', '{'])('falls back to the defaults, given %s', (stored) => {
    const defaults = prefsFrom(null);
    expect(prefsFrom(stored)).toEqual(defaults);
  });
});
