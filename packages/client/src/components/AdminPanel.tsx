/**
 * Admin panel — shown on the home page's Admin tab for users with admin
 * privileges. Lists all active meetings with connection and activity
 * statistics and a delete button for each.
 */

import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../contexts/ToastContext.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { ConfirmDialog } from './ConfirmDialog.js';

interface MeetingInfo {
  id: string;
  createdAt: string;
  participantUsernames: string[];
  currentConnections: number;
  lastConnection: string;
  lastActivity: string;
  /** ISO timestamp of the soft-delete, or null when the meeting is live. */
  deletedAt: string | null;
}

export function AdminPanel({ refreshTick }: { refreshTick: number }) {
  const { showToast } = useToast();
  const [meetings, setMeetings] = useState<MeetingInfo[]>([]);
  const [loading, setLoading] = useState(true);
  // Whether the list has ever arrived. Until it has, an empty one means nothing.
  const [loaded, setLoaded] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  // The contents linger through the close animation, but `deleteConfirm` is
  // nulled on close — retain the last id (store-info-from-previous-render
  // state) so the message doesn't blank out mid-fade.
  const [retainedDeleteId, setRetainedDeleteId] = useState<string | null>(null);
  if (deleteConfirm !== null && deleteConfirm !== retainedDeleteId) setRetainedDeleteId(deleteConfirm);
  const deleteId = deleteConfirm ?? retainedDeleteId;

  /** Fetch the list of meetings from the admin endpoint. */
  const fetchMeetings = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/meetings');
      if (res.ok) {
        setMeetings(await res.json());
        setLoaded(true);
      }
    } catch {
      // Keep showing the last list that arrived, as the next refresh may succeed.
    } finally {
      setLoading(false);
    }
  }, []);

  // Refresh cadence is owned by the parent AdminSection so this panel and
  // the DiagnosticsPanel beside it actually fetch on the same tick rather
  // than drifting apart on independent intervals.
  useEffect(() => {
    // Intentional polled fetch; the eventual setState updates are async,
    // not synchronous within the effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchMeetings();
  }, [fetchMeetings, refreshTick]);

  /**
   * Ask the server to delete or restore a meeting, and once it has, update the
   * meeting's row at once. The next refresh brings the server's own timestamp.
   * If it can't be done, the row stays as it is and a toast says so.
   */
  async function setDeleted(meetingId: string, deleted: boolean) {
    const url = `/api/admin/meetings/${encodeURIComponent(meetingId)}`;
    const request = deleted ? fetch(url, { method: 'DELETE' }) : fetch(`${url}/restore`, { method: 'POST' });
    const succeeded = await request.then(
      (res) => res.ok,
      () => false,
    );
    if (!succeeded) {
      showToast({ message: `Failed to ${deleted ? 'delete' : 'restore'} ${meetingId}` });
      return;
    }
    const deletedAt = deleted ? new Date().toISOString() : null;
    setMeetings((prev) => prev.map((m) => (m.id === meetingId ? { ...m, deletedAt } : m)));
  }

  /** Delete a meeting after confirmation. Its row stays in the list, struck through. */
  async function handleDelete(meetingId: string) {
    await setDeleted(meetingId, true);
    setDeleteConfirm(null);
  }

  /** Format the last connection time for display. */
  function formatLastConnection(m: MeetingInfo): ReactNode {
    if (!m.lastConnection) return 'never';
    if (m.lastConnection === 'now') return `now (${m.currentConnections})`;
    return <RelativeTime timestamp={m.lastConnection} />;
  }

  if (loading) {
    return null;
  }

  return (
    <div className="mt-8">
      <h2 className="text-sm font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-3">
        Active Meetings
      </h2>

      {meetings.length === 0 ? (
        <p className="text-sm text-stone-600 dark:text-stone-300 italic">
          {loaded ? 'No active meetings.' : 'Couldn’t load the meetings. Trying again every few seconds…'}
        </p>
      ) : (
        <div className="bg-white dark:bg-stone-900 rounded-lg shadow-sm dark:shadow-stone-950/50 border border-stone-200 dark:border-stone-700 overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 text-left">
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400">Meeting ID</th>
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400">Created</th>
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400">Last Connection</th>
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400">Last Activity</th>
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400">Participants</th>
                <th className="px-4 py-2 font-medium text-stone-600 dark:text-stone-400"></th>
              </tr>
            </thead>
            <tbody>
              {meetings.map((m) => {
                const isDeleted = m.deletedAt !== null;
                // `line-through` is applied to each data cell (not the
                // <tr>) on purpose: CSS text-decoration painted on an
                // ancestor renders *through* descendants and can't be
                // undone by `no-underline` on the child, so striking
                // the row would strike the Restore button too. Cell-
                // level decoration leaves the action column clean.
                const struck = isDeleted ? 'line-through text-stone-600 dark:text-stone-300' : '';
                return (
                  <tr
                    key={m.id}
                    className="border-b border-stone-100 dark:border-stone-700 last:border-b-0 hover:bg-stone-100 dark:hover:bg-stone-800/50 transition-colors"
                  >
                    <td className={`px-4 py-2 ${struck}`}>
                      {isDeleted ? (
                        <span className="font-medium">{m.id}</span>
                      ) : (
                        <Link
                          to={`/meeting/${m.id}`}
                          className="text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium transition-colors"
                        >
                          {m.id}
                        </Link>
                      )}
                    </td>
                    <td className={`px-4 py-2 text-stone-600 dark:text-stone-400 ${struck}`}>
                      {m.createdAt ? <RelativeTime timestamp={m.createdAt} /> : '—'}
                    </td>
                    <td className={`px-4 py-2 text-stone-600 dark:text-stone-400 ${struck}`}>
                      {formatLastConnection(m)}
                    </td>
                    <td className={`px-4 py-2 text-stone-600 dark:text-stone-400 ${struck}`}>
                      <RelativeTime timestamp={m.lastActivity} />
                    </td>
                    <td
                      className={`px-4 py-2 text-stone-600 dark:text-stone-400 cursor-help ${struck}`}
                      title={m.participantUsernames.join('\n')}
                    >
                      {m.participantUsernames.length}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {isDeleted ? (
                        <button
                          onClick={() => setDeleted(m.id, false)}
                          className="text-xs text-stone-600 dark:text-stone-300 hover:text-teal-700 dark:hover:text-teal-400
                                     transition-colors cursor-pointer"
                        >
                          Restore
                        </button>
                      ) : (
                        <button
                          onClick={() => setDeleteConfirm(m.id)}
                          className="text-xs text-stone-600 dark:text-stone-300 hover:text-red-700 dark:hover:text-red-400
                                     transition-colors cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={deleteConfirm !== null}
        title="Delete Meeting"
        body={
          <>
            Are you sure you want to delete meeting <strong>{deleteId}</strong>? This will disconnect all participants
            and hide it from their meeting lists. You can restore it from this panel until the meeting eventually ages
            out via the standard retention policy.
          </>
        }
        confirmLabel="Delete"
        confirmVariant="red"
        onCancel={() => setDeleteConfirm(null)}
        onConfirm={() => deleteConfirm !== null && handleDelete(deleteConfirm)}
      />
    </div>
  );
}
