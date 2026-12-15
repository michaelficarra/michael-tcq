/**
 * Preferences modal — a theme selector, switches for keyboard shortcuts and
 * notifications (with a checkbox per notification event), and the
 * saved-topics editor, each a row of its own. Reached from the hamburger
 * menu, the saved-topics dropdown's "Edit…" entry, or via the `,` keyboard
 * shortcut.
 *
 * Persists changes to localStorage immediately (no Save button).
 *
 * `showPreferences` from PreferencesContext says whether it is open.
 */

import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { DndContext, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import { MAX_QUEUE_TOPIC_LENGTH } from '@tcq/shared';
import { usePreferences, type NotificationPrefs } from '../contexts/PreferencesContext.js';
import { ADDABLE_EMOJI, ADDABLE_LABELS, ADDABLE_TYPES, type AddableType } from '../lib/addable.js';
import { THEMES, type Theme } from '../lib/theme.js';
import { fieldSize, selectSize } from '../lib/inputStyles.js';
import { notificationsSupported } from '../lib/notifications.js';
import { useReasonHint } from '../hooks/useReasonHint.js';
import { useSavedTopics, type SavedTopic } from '../hooks/useSavedTopics.js';
import { useDragSensors } from '../hooks/useDragSensors.js';
import { listAnnouncements } from '../lib/listAnnouncements.js';
import { prefersReducedMotion } from '../lib/reducedMotion.js';
import { closestPlace } from '../lib/keyboardPlaces.js';
import { restrictToList } from '../lib/restrictToList.js';
import { slidesAside } from '../lib/rowStyles.js';
import { isComposing } from '../lib/typing.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { DragHandle } from './DragHandle.js';
import { DialogHeader } from './DialogHeader.js';
import { KeyboardShortcutsSwitch } from './KeyboardShortcutsDialog.js';
import { RemoveButton } from './RemoveButton.js';
import { SettingSwitch } from './SettingSwitch.js';

// Exhaustive by construction: a new entry in THEMES won't type-check until it
// is given a label here, and the picker renders straight from THEMES.
const THEME_LABELS: Record<Theme, string> = {
  light: 'Light',
  dark: 'Dark',
  'high-contrast-light': 'High contrast light',
  'high-contrast-dark': 'High contrast dark',
  system: 'System',
  'inverse-system': 'Inverse system',
  random: 'Random',
  'inverse-random': 'Inverse random',
};

const NOTIFICATION_OPTIONS: { key: keyof NotificationPrefs; label: string }[] = [
  { key: 'onMyTurnToSpeak', label: 'When your queue entry is next' },
  { key: 'onMyAgendaItemNext', label: 'When your agenda item is next' },
  { key: 'onMeetingStarted', label: 'When the meeting has started' },
  { key: 'onAgendaAdvance', label: 'When the agenda advances' },
  { key: 'onPollStarted', label: 'When a poll has started' },
  { key: 'onClarifyingQuestionOnMyTopic', label: 'When a clarifying question is raised on your topic' },
  { key: 'onPointOfOrder', label: 'When a point of order is raised' },
  { key: 'onPollRequested', label: 'When a poll is requested (chairs only)' },

  { key: 'onAgendaItemOverrun', label: 'When the current agenda item exceeds its time estimate' },
];

export function PreferencesModal() {
  const {
    showPreferences,
    closePreferences,
    shortcutsEnabled,
    setShortcutsEnabled,
    theme,
    setTheme,
    notificationsEnabled,
    setNotificationsEnabled,
    notificationPrefs,
    setNotificationPrefs,
    focusSection,
  } = usePreferences();

  const notificationsUnavailable = notificationsSupported() ? undefined : 'Your browser doesn’t support notifications.';
  // Why the kinds of notification can't be chosen. One bubble does for all of
  // their checkboxes, as only one can be pressed at a time.
  const notificationChoiceUnavailable =
    notificationsUnavailable ?? (notificationsEnabled ? undefined : 'Turn on Notifications to choose which you get');
  const { explain: explainChoice, hint: choiceHint } = useReasonHint(notificationChoiceUnavailable);

  // Section refs so we can scroll a deep-linked section into view on open.
  const savedTopicsSectionRef = useRef<HTMLElement | null>(null);

  // When opened with a focusSection (e.g. from the saved-topics
  // dropdown), scroll that section into view. Both stay the same until the
  // dialog closes, so this happens once for each opening.
  useEffect(() => {
    if (!showPreferences || focusSection == null) return;
    if (focusSection === 'saved-topics') {
      savedTopicsSectionRef.current?.scrollIntoView({
        block: 'start',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }, [showPreferences, focusSection]);

  return (
    <Dialog open={showPreferences} onClose={closePreferences} label="Preferences" size="lg" padding="px-6 pt-6 pb-2">
      <DialogHeader title="Preferences" onClose={closePreferences} />

      {/* Each row but the first pads itself above and below, so the dialog's
              short bottom padding plus the last row's makes up the usual p-6. */}
      <div className="divide-y divide-stone-200 dark:divide-stone-700">
        <section className="pb-4">
          <label className="flex items-center justify-between gap-4 text-sm text-stone-800 dark:text-stone-200">
            Theme
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as Theme)}
              className={`${selectSize} cursor-pointer rounded-control border border-field bg-white text-sm text-stone-700
                          dark:bg-stone-800 dark:text-stone-200`}
            >
              {THEMES.map((value) => (
                <option key={value} value={value}>
                  {THEME_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="py-4">
          <KeyboardShortcutsSwitch enabled={shortcutsEnabled} onChange={setShortcutsEnabled} />
        </section>

        <section className="py-4">
          <SettingSwitch
            label="Notifications"
            description={notificationsUnavailable ?? 'Alerts from this browser while the meeting is open in a tab.'}
            checked={notificationsEnabled}
            onChange={setNotificationsEnabled}
            unavailable={notificationsUnavailable}
          />
          <div className="mt-3 ml-1 flex flex-col gap-1.5">
            {NOTIFICATION_OPTIONS.map((option) => (
              <label
                key={option.key}
                className={`inline-flex items-start gap-2 text-sm text-stone-600 dark:text-stone-400 ${notificationsEnabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-50 contrast-more:opacity-100'}`}
              >
                <input
                  type="checkbox"
                  checked={notificationPrefs[option.key]}
                  onChange={(e) =>
                    notificationsEnabled
                      ? setNotificationPrefs({ ...notificationPrefs, [option.key]: e.target.checked })
                      : explainChoice(e.currentTarget)
                  }
                  aria-disabled={!notificationsEnabled}
                  className={`mt-0.5 ${notificationsEnabled ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                />
                {option.label}
              </label>
            ))}
          </div>
          {choiceHint}
        </section>

        <SavedTopicsSection sectionRef={savedTopicsSectionRef} />
      </div>
    </Dialog>
  );
}

// ----- Saved topics editor -----

interface SavedTopicsSectionProps {
  sectionRef: React.RefObject<HTMLElement | null>;
}

function SavedTopicsSection({ sectionRef }: SavedTopicsSectionProps) {
  const { topics, add, update, setType, remove, reorder, max } = useSavedTopics();
  // When the user adds a new row, focus its input so they can type
  // immediately. Tracked here rather than inside the row component so
  // the focus survives the re-render that adding a row triggers.
  const [autoFocusId, setAutoFocusId] = useState<string | null>(null);

  const sensors = useDragSensors();
  const announcements = useMemo(() => listAnnouncements(topics.map(({ id, text }) => ({ id, name: text }))), [topics]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    reorder(String(active.id), String(over.id));
  }

  function handleAdd() {
    // Seed an empty row and focus it. The row removes itself if the user
    // leaves it without typing anything, so an abandoned add doesn't leave
    // junk in the list.
    const newId = add('');
    if (newId) setAutoFocusId(newId);
  }

  return (
    <section ref={sectionRef} aria-labelledby="saved-topics-heading" className="py-4">
      <h3 id="saved-topics-heading" className="text-sm text-stone-800 dark:text-stone-200">
        Saved topics
      </h3>
      <p className="mt-0.5 mb-3 text-xs text-stone-500 dark:text-stone-400">
        Pre-written queue topics you can post with one click. The dropdown beside each sets the priority it joins the
        queue as.
      </p>
      <DndContext
        sensors={sensors}
        collisionDetection={closestPlace}
        modifiers={[restrictToVerticalAxis, restrictToList]}
        onDragEnd={handleDragEnd}
        accessibility={{ announcements }}
      >
        <SortableContext items={topics.map((r) => r.id)} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col gap-1" aria-label="Saved topics">
            {topics.map((r) => (
              <SortableSavedTopicRow
                key={r.id}
                topic={r}
                autoFocus={r.id === autoFocusId}
                onAutoFocusConsumed={() => setAutoFocusId(null)}
                onCommit={(text) => update(r.id, text)}
                onTypeChange={(type) => setType(r.id, type)}
                onDelete={() => remove(r.id)}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <ActionButton
        onClick={handleAdd}
        unavailable={topics.length >= max ? `You can have at most ${max} saved topics` : undefined}
        className="mt-2 border border-stone-300 dark:border-stone-600 rounded px-3 py-1 text-xs font-medium
                   text-stone-600 dark:text-stone-400 transition-colors cursor-pointer
                   not-aria-disabled:hover:bg-stone-100 dark:not-aria-disabled:hover:bg-stone-800
                   aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
      >
        Add saved topic
      </ActionButton>
    </section>
  );
}

interface SortableSavedTopicRowProps {
  topic: SavedTopic;
  autoFocus: boolean;
  onAutoFocusConsumed: () => void;
  /** Called with new text to save, which is never blank. */
  onCommit: (text: string) => void;
  onTypeChange: (type: AddableType) => void;
  onDelete: () => void;
}

function SortableSavedTopicRow({
  topic,
  autoFocus,
  onAutoFocusConsumed,
  onCommit,
  onTypeChange,
  onDelete,
}: SortableSavedTopicRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: topic.id });
  const [draft, setDraft] = useState(topic.text);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Keep the input in sync when the persisted value changes underneath
  // (e.g. another tab updates it). Avoid clobbering an in-progress edit
  // by only re-syncing while the input isn't focused.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setDraft(topic.text);
  }, [topic.text]);

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
      onAutoFocusConsumed();
    }
  }, [autoFocus, onAutoFocusConsumed]);

  /** Save what was typed, or put back the saved text if that was nothing. */
  function handleBlur() {
    const text = draft.trim();
    // The field stays the active element while another window has the focus.
    // Someone who cleared it may have gone there for the text to paste in.
    if (text === '' && document.activeElement === inputRef.current) return;
    setDraft(text || topic.text);
    if (text !== '' && text !== topic.text) onCommit(text);
  }

  /** Remove a new row left without any text, but not while going from one control of it to another. */
  function handleRowBlur(e: FocusEvent<HTMLLIElement>) {
    if (topic.text !== '' || draft.trim() !== '') return;
    const row = e.currentTarget;
    // The second is for switching to another window, as in `handleBlur`.
    const stillInRow = row.contains(e.relatedTarget) || row.contains(document.activeElement);
    if (!stillInRow) onDelete();
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (isComposing(e.nativeEvent)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      inputRef.current?.blur();
    } else if (e.key === 'Escape') {
      // Keep the browser from closing the dialog, as the user only wants to
      // revert this row.
      e.preventDefault();
      e.stopPropagation();
      // Leaving the field saves its draft, so put the saved text back first.
      flushSync(() => setDraft(topic.text));
      inputRef.current?.blur();
    }
  }

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      onBlur={handleRowBlur}
      className={`flex items-center gap-1 bg-white dark:bg-stone-900 rounded-control px-1 py-0.5 ${slidesAside}`}
    >
      <DragHandle
        label={`Drag to reorder: ${plainDisplayText(topic.text)}`}
        className="px-1"
        attributes={attributes}
        listeners={listeners}
      />
      <input
        ref={inputRef}
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        aria-label="Saved topic text"
        placeholder="Saved topic text"
        maxLength={MAX_QUEUE_TOPIC_LENGTH}
        className={`${fieldSize} min-w-0 flex-1 rounded-control border border-field bg-white text-sm text-stone-700
                    dark:bg-stone-800 dark:text-stone-200`}
      />
      {/* Priority selector. Shows the entry-type emoji only to stay compact;
          the human label rides along as each option's accessible name/title. */}
      <select
        value={topic.type}
        onChange={(e) => onTypeChange(e.target.value as AddableType)}
        aria-label="Saved topic priority"
        title={ADDABLE_LABELS[topic.type]}
        className={`${selectSize} shrink-0 cursor-pointer rounded-control border border-field bg-white text-sm text-stone-700
                    dark:bg-stone-800 dark:text-stone-200`}
      >
        {ADDABLE_TYPES.map((type) => (
          <option key={type} value={type} aria-label={ADDABLE_LABELS[type]} title={ADDABLE_LABELS[type]}>
            {ADDABLE_EMOJI[type]}
          </option>
        ))}
      </select>
      <RemoveButton onClick={onDelete} aria-label="Delete saved topic" />
    </li>
  );
}
