/**
 * The preferences dialog (`PreferencesModal`), whose code is kept out of the
 * main bundle, as it brings the drag-and-drop library with it.
 *
 * It loads as soon as this is rendered, which should be once the page that the
 * user came for is, rather than when they first open it. They may have lost
 * their connection by then, or a deploy may have replaced the file, for which
 * `loadChunk` would reload the page that they are in the middle of using.
 */

import { usePreferences } from '../contexts/PreferencesContext.js';
import { lazyPage } from '../lib/lazyPage.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { Dialog } from './ui/Dialog.js';
import { DialogHeader } from './ui/DialogHeader.js';

const preferencesModal = lazyPage(() => import('./PreferencesModal.js').then((m) => m.PreferencesModal));

export function LazyPreferences() {
  if (!preferencesModal.useLoaded()) return null;
  return (
    <ErrorBoundary fallback={<PreferencesUnavailable />}>
      <preferencesModal.Page />
    </ErrorBoundary>
  );
}

/** Takes the dialog's place if its code couldn't be loaded, so that opening it doesn't seem to do nothing. */
function PreferencesUnavailable() {
  const { showPreferences, closePreferences } = usePreferences();
  return (
    <Dialog open={showPreferences} onClose={closePreferences} label="Preferences" size="lg">
      <DialogHeader title="Preferences" onClose={closePreferences} />
      <p className="text-body">Couldn’t load your preferences. Reload the page to try again.</p>
    </Dialog>
  );
}
