/**
 * User preferences — keyboard-shortcut enablement, theme, and the
 * open/close state of the Preferences modal. All values persist to
 * localStorage and are applied immediately.
 *
 * Lives at the App level because the hamburger (in UserMenu) renders on
 * multiple pages and needs to open the same modal regardless of route.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { getShortcutsEnabled, setShortcutsEnabled as persistShortcutsEnabled } from '../hooks/useKeyboardShortcuts.js';
import { registerNotificationWorker, requestNotificationPermission } from '../lib/notifications.js';
import {
  applyTheme,
  currentPalette,
  getTheme,
  persistTheme,
  tracksSystem,
  watchSystem,
  type Theme,
} from '../lib/theme.js';

export type { Theme };

export interface NotificationPrefs {
  /** Fire when a queue entry authored by the current user is called, giving them the floor. */
  onCalledToSpeak: boolean;
  /** Fire when a queue entry authored by the current user reaches the head of the queue, before it is called. */
  onMyTurnToSpeak: boolean;
  /** Fire when the agenda item after the current one is owned by the current user. */
  onMyAgendaItemNext: boolean;
  /** Fire once when the meeting starts (the first agenda item becomes active). */
  onMeetingStarted: boolean;
  /** Fire when the current agenda item changes after the initial start. */
  onAgendaAdvance: boolean;
  /** Fire when a chair starts a poll. */
  onPollStarted: boolean;
  /**
   * Fire when a participant requests a poll that needs chair approval.
   * Only meaningful for chairs (the hook checks), so off by default.
   */
  onPollRequested: boolean;

  /** Fire when someone raises a clarifying question while you are the current topic author. */
  onClarifyingQuestionOnMyTopic: boolean;
  /** Fire when a point of order is raised (by someone other than you). */
  onPointOfOrder: boolean;
  /** Fire when the current agenda item crosses its estimated deadline. Off by default. */
  onAgendaItemOverrun: boolean;
}

const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  onCalledToSpeak: true,
  onMyTurnToSpeak: true,
  onMyAgendaItemNext: true,
  onMeetingStarted: true,
  onAgendaAdvance: true,
  onPollStarted: true,
  onPollRequested: false,
  onClarifyingQuestionOnMyTopic: true,
  onPointOfOrder: false,
  onAgendaItemOverrun: false,
};

const NOTIFICATIONS_ENABLED_STORAGE_KEY = 'tcq-notifications-enabled';
const NOTIFICATION_PREFS_STORAGE_KEY = 'tcq-notification-prefs';

function getNotificationsEnabled(): boolean {
  try {
    const stored = localStorage.getItem(NOTIFICATIONS_ENABLED_STORAGE_KEY) === 'true';
    if (!stored) return false;
    // Reconcile with actual browser permission on load — if it was revoked in
    // browser settings since the last session, flip the preference back to off
    // so the UI doesn't claim notifications are on when they can't fire.
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      localStorage.setItem(NOTIFICATIONS_ENABLED_STORAGE_KEY, 'false');
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function persistNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NOTIFICATIONS_ENABLED_STORAGE_KEY, String(enabled));
  } catch {
    // Silently fail if localStorage is unavailable
  }
}

/**
 * The stored choices, with the default for each that isn't there, such as a
 * preference added since they were stored.
 */
function getNotificationPrefs(): NotificationPrefs {
  const prefs = { ...DEFAULT_NOTIFICATION_PREFS };
  try {
    const stored = JSON.parse(localStorage.getItem(NOTIFICATION_PREFS_STORAGE_KEY) ?? 'null');
    for (const name of Object.keys(prefs) as (keyof NotificationPrefs)[]) {
      if (typeof stored?.[name] === 'boolean') prefs[name] = stored[name];
    }
  } catch {
    // Use the defaults if what is stored can't be read.
  }
  return prefs;
}

function persistNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Silently fail if localStorage is unavailable
  }
}

/**
 * Section identifiers used by `openPreferences` to scroll the modal to a
 * particular section when it opens. Extend this union when new sections
 * grow their own deep-link callers.
 */
export type PreferencesSection = 'saved-topics';

interface PreferencesContextValue {
  shortcutsEnabled: boolean;
  setShortcutsEnabled: (enabled: boolean) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  /**
   * Whether the theme, as it stands, is a high contrast one. CSS does the
   * drawing (see index.css); this is for code that measures what is drawn.
   */
  highContrast: boolean;
  notificationsEnabled: boolean;
  /** Enable/disable notifications at the top level. When enabling, this prompts
   *  for browser permission; if the user denies, `notificationsEnabled` stays `false`. */
  setNotificationsEnabled: (enabled: boolean) => Promise<void>;
  notificationPrefs: NotificationPrefs;
  setNotificationPrefs: (prefs: NotificationPrefs) => void;
  showPreferences: boolean;
  /** Section the modal should scroll into view as it opens. Cleared when it
   *  closes. */
  focusSection: PreferencesSection | null;
  openPreferences: (focus?: PreferencesSection) => void;
  closePreferences: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [shortcutsEnabled, setShortcutsEnabledState] = useState(getShortcutsEnabled);
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const [highContrast, setHighContrast] = useState(() => currentPalette(getTheme()).highContrast);
  const [notificationsEnabled, setNotificationsEnabledState] = useState(getNotificationsEnabled);
  const [notificationPrefs, setNotificationPrefsState] = useState<NotificationPrefs>(getNotificationPrefs);
  const [showPreferences, setShowPreferences] = useState(false);
  // Section the modal should scroll to on next open. Held in context so a
  // caller (e.g. the saved-topics dropdown) can deep-link into a specific
  // section of the modal without coupling to its internals.
  const [focusSection, setFocusSection] = useState<PreferencesSection | null>(null);

  const setShortcutsEnabled = useCallback((enabled: boolean) => {
    setShortcutsEnabledState(enabled);
    persistShortcutsEnabled(enabled);
  }, []);

  /** Draw the page in a theme, as the OS settings stand. */
  const draw = useCallback((next: Theme) => {
    applyTheme(next);
    setHighContrast(currentPalette(next).highContrast);
  }, []);

  const setTheme = useCallback(
    (next: Theme) => {
      setThemeState(next);
      persistTheme(next);
      draw(next);
    },
    [draw],
  );

  // Enabling prompts for browser permission; if the user doesn't grant it, we
  // leave the preference off so UI never claims notifications are on without
  // actually being allowed to fire them.
  const setNotificationsEnabled = useCallback(async (enabled: boolean) => {
    if (!enabled) {
      setNotificationsEnabledState(false);
      persistNotificationsEnabled(false);
      return;
    }
    const permission = await requestNotificationPermission();
    if (permission === 'granted') {
      setNotificationsEnabledState(true);
      persistNotificationsEnabled(true);
    } else {
      setNotificationsEnabledState(false);
      persistNotificationsEnabled(false);
    }
  }, []);

  const setNotificationPrefs = useCallback((prefs: NotificationPrefs) => {
    setNotificationPrefsState(prefs);
    persistNotificationPrefs(prefs);
  }, []);

  // Notifications are shown through a service worker, so register it whenever
  // they're on: on load if they already were, or once permission is granted.
  // People who never turn notifications on never get a worker installed.
  useEffect(() => {
    if (notificationsEnabled) registerNotificationWorker();
  }, [notificationsEnabled]);

  // When the theme is derived from the OS settings ('system' or its inverse),
  // react live to changes of the OS colour scheme and contrast.
  useEffect(() => {
    if (!tracksSystem(theme)) return;
    return watchSystem(() => draw(theme));
  }, [theme, draw]);

  // Optional `focus` argument scrolls the modal to a named section on open.
  const openPreferences = useCallback((focus?: PreferencesSection) => {
    if (focus !== undefined) setFocusSection(focus);
    setShowPreferences(true);
  }, []);
  const closePreferences = useCallback(() => {
    setShowPreferences(false);
    setFocusSection(null);
  }, []);

  const value: PreferencesContextValue = {
    shortcutsEnabled,
    setShortcutsEnabled,
    theme,
    setTheme,
    highContrast,
    notificationsEnabled,
    setNotificationsEnabled,
    notificationPrefs,
    setNotificationPrefs,
    showPreferences,
    focusSection,
    openPreferences,
    closePreferences,
  };

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used within a PreferencesProvider');
  return ctx;
}
