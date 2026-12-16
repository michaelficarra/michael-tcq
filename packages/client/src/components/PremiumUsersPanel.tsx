/**
 * PremiumUsersPanel — admin-only section for managing the TCQ Premium™
 * user list at runtime, which the server keeps in the `AppSettings` document
 * and changes through `/api/admin/premium-users`.
 *
 * Layout, top to bottom:
 *   1. Section header.
 *   2. Single-mode `UserCombobox` as the *add* input. We deliberately
 *      avoid `mode="multi"` here: chip-input multi mode would render
 *      every premium subscriber inline, which doesn't scale.
 *   3. Scrollable wrapped pill list. Each pill is a `<UserBadge>`
 *      plus a `<RemoveButton>`.
 *
 * State sync follows the same optimistic + 10-second-poll pattern used
 * by AdminPanel for soft-delete: local state updates immediately on
 * commit, and `usePolled` asks for the canonical list every 10 seconds, so
 * any drift heals itself.
 */

import { userKey, userOfRef, type PremiumUser, type PremiumUsersResponse } from '@tcq/shared';
import { useToast } from '../contexts/ToastContext.js';
import { usePolled } from '../hooks/usePolled.js';
import { sectionHeading } from './ui/headingStyles.js';
import { fieldSize, textField } from './ui/inputStyles.js';
import { RemoveButton } from './ui/RemoveButton.js';
import { emptyText } from './ui/textStyles.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, type SelectedUser } from './UserCombobox.js';

/**
 * Reduce a directory selection (or free-text) to the premium reference to
 * store: a GitHub pick → its handle (the back-compat bare form); a non-GitHub
 * pick → its `provider:accountId` key; free text → the typed string (which may
 * itself be a `provider:id`). The server canonicalises and validates it.
 */
function selectionToPremiumRef(sel: SelectedUser): string {
  if (!('user' in sel)) return sel.handle;
  const { user } = sel;
  return user.provider === 'github' ? (user.handle ?? user.accountId) : userKey(user);
}

export function PremiumUsersPanel() {
  const { showToast } = useToast();
  // Resolved entries (canonical ref + display profile), sorted by ref to match
  // the server. The ref is the identity key for dedup/remove; the user drives
  // the badge.
  const { data, status, set } = usePolled<PremiumUsersResponse>('/api/admin/premium-users');
  const entries = data?.users ?? [];

  /** Show a list of entries: the server's, or one changed ahead of its answer. */
  function setEntries(users: PremiumUser[]) {
    set({ users });
  }

  /** Show the canonical list that the server answered a change with. */
  function showList(body: PremiumUsersResponse) {
    setEntries(body.users);
  }

  /** Add a reference — called when the combobox commits. The server
   *  canonicalises (case, `@`, provider prefix); we send the raw value. */
  async function handleAdd(rawUsername: string) {
    const value = rawUsername.trim();
    if (value === '' || entries.some((e) => e.ref === value)) return;
    const previous = entries;
    // Optimistic insert so the pill appears immediately; the placeholder
    // carries only what the reference says until the server's resolved entry
    // (real display name + avatar) replaces it. Sort by ref to match the server.
    const optimistic = [...entries, { ref: value, user: userOfRef(value) }].sort((a, b) => a.ref.localeCompare(b.ref));
    setEntries(optimistic);
    try {
      const res = await fetch('/api/admin/premium-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: value }),
      });
      if (res.ok) {
        const body: PremiumUsersResponse & { ok: true } = await res.json();
        // Replace with the canonical, resolved list — this lets server-side
        // canonicalisation (case, whitespace) and profile resolution take
        // effect immediately rather than waiting for the next poll.
        showList(body);
      } else {
        // Roll back the optimistic add and surface the server message.
        setEntries(previous);
        const body = await res.json().catch(() => ({}));
        showToast({
          message: typeof body.error === 'string' ? body.error : 'Couldn’t add the premium user. Try again.',
        });
      }
    } catch {
      setEntries(previous);
      showToast({ message: 'Couldn’t add the premium user. Try again.' });
    }
  }

  /** Remove a premium user via the ✕ on a pill, keyed by canonical ref. */
  async function handleRemove(ref: string) {
    const previous = entries;
    setEntries(entries.filter((e) => e.ref !== ref));
    try {
      const res = await fetch(`/api/admin/premium-users/${encodeURIComponent(ref)}`, { method: 'DELETE' });
      if (!res.ok) {
        setEntries(previous);
        const body = await res.json().catch(() => ({}));
        showToast({
          message: typeof body.error === 'string' ? body.error : 'Couldn’t remove the premium user. Try again.',
        });
      } else {
        const body: PremiumUsersResponse & { ok: true } = await res.json();
        showList(body);
      }
    } catch {
      setEntries(previous);
      showToast({ message: 'Couldn’t remove the premium user. Try again.' });
    }
  }

  if (status === 'loading') return null;

  return (
    <div>
      <h2 className={`mb-3 ${sectionHeading}`}>Premium users</h2>

      <div className="bg-white dark:bg-stone-900 rounded-card shadow-sm dark:shadow-stone-950/50 border border-stone-200 dark:border-stone-700 p-4 space-y-3">
        <UserCombobox
          mode="single"
          onCommit={(sel: SelectedUser) => handleAdd(selectionToPremiumRef(sel))}
          placeholder="GitHub username or provider:id"
          ariaLabel="Add premium user"
          // Fill the panel width so the full placeholder is readable — the
          // combobox wrapper is content-width (inline-block) by default.
          wrapperClassName="w-full"
          inputClassName={`${textField} ${fieldSize} w-full`}
        />

        {entries.length === 0 ? (
          <p className={emptyText}>
            {status === 'loaded'
              ? 'There are no premium users.'
              : 'Couldn’t load the premium users. Trying again every few seconds…'}
          </p>
        ) : (
          // Scrollable wrapped pill list — works for a handful of pills
          // up to several hundred without virtualisation. If the list
          // grows beyond that, swap in a virtualised renderer. The padding,
          // which the margin makes up for, keeps it from clipping the focus
          // ring of a ✕ at its edge.
          <ul aria-label="Premium users" className="-m-1 flex max-h-64 flex-wrap gap-2 overflow-y-auto p-1">
            {entries.map(({ ref, user }) => (
              <li
                key={ref}
                className="contrast-edge inline-flex items-center gap-1 bg-stone-200 dark:bg-stone-700 rounded-full pl-1 py-0.5 pr-0.5 cursor-default select-none"
              >
                <UserBadge user={user} size={18} />
                <RemoveButton onClick={() => handleRemove(ref)} aria-label={`Remove ${ref}`} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
