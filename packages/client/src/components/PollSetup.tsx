/**
 * Poll setup form — shown to chairs when they click "Create Poll", and to
 * everyone else when they click "Request Poll". Allows adding, removing,
 * and editing the response options before starting (or proposing) the
 * poll.
 *
 * In `mode: 'start'` submitting emits `poll:start` and the poll begins
 * immediately. In `mode: 'request'` the identical configuration is sent
 * as `poll:request` instead — it lands in the chairs' pending-requests
 * list and only becomes a poll once a chair approves it. In
 * `mode: 'approve'` the form is pre-filled from a pending request
 * (`initial`) and submitting emits `poll:approveRequest` with the chair's
 * (possibly edited) configuration.
 *
 * Each option has an emoji, chosen with an emoji picker, and a label. A
 * newly added option starts with a random emoji that no other option
 * uses. Minimum 2 options required.
 *
 * A new poll starts from the default options in the PRD
 * (`DEFAULT_POLL_OPTIONS`).
 */

import { useState, useCallback, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import {
  DEFAULT_POLL_OPTIONS,
  MAX_POLL_OPTIONS,
  MAX_POLL_OPTION_LABEL_LENGTH,
  MAX_POLL_TOPIC_LENGTH,
} from '@tcq/shared';
import type { PollRequest, User } from '@tcq/shared';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { usePopover } from '../hooks/usePopover.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { DialogError } from './DialogError.js';
import { EMOJI_PICKER_HEIGHT, EmojiPicker } from './EmojiPicker.js';
import { UserBadge } from './UserBadge.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { randomEmoji } from '../lib/randomEmoji.js';

/** A draft option being configured before the poll starts. */
interface DraftOption {
  /** Temporary client-side key for React rendering. */
  key: number;
  emoji: string;
  label: string;
}

/**
 * Vertical box model shared by every control in an option row: a border,
 * `py-1`, and a `leading-5` line. Each control is then exactly as tall as a
 * single-line label, whatever its own font size, so the emoji button and
 * the remove button line up with the label's first line. A label that
 * wraps grows downwards and leaves them at the top.
 */
const OPTION_ROW_BOX = 'border py-1 leading-5';

/** Counter for generating unique keys for draft options. */
let nextKey = 0;

/** Rapid repeated submits (double-click, Enter twice) within this window are ignored. */
const SUBMIT_DEBOUNCE_MS = 400;

/** Create the default set of draft options from the shared constants. */
function createDefaults(): DraftOption[] {
  return DEFAULT_POLL_OPTIONS.map((opt) => ({
    key: nextKey++,
    emoji: opt.emoji,
    label: opt.label,
  }));
}

/**
 * Single-line-looking text field that wraps and grows with its content
 * instead of scrolling horizontally, so a long poll topic or option label
 * is readable in full — which matters most when a chair is reviewing a
 * participant's request before approving it. Newlines aren't part of a
 * topic/label: Enter submits the surrounding form (like an <input>), and
 * pasted line breaks are collapsed to spaces.
 */
function AutoGrowTextarea({
  value,
  onChange,
  className = '',
  ...rest
}: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'rows'> & {
  value: string;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // jsdom reports 0 — leave the browser default height in that case.
    // scrollHeight excludes the borders, but the height is set on a
    // border-box element, so add them back.
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [value]);

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  }

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={handleKeyDown}
      className={`resize-none overflow-hidden ${className}`}
      {...rest}
    />
  );
}

interface PollSetupProps {
  /**
   * `'start'` (chairs): submit starts the poll. `'request'` (everyone
   * else): submit proposes it for chair approval. `'approve'` (chairs
   * reviewing a pending request): submit starts the poll from the
   * request, edits included. Defaults to `'start'`.
   */
  mode?: 'start' | 'request' | 'approve';
  /**
   * A pending request to pre-fill the form from. Required in `'approve'`
   * mode; in `'request'` mode it lets a requester revise their own
   * pending request (re-submitting replaces it server-side).
   */
  initial?: PollRequest;
  /** The `initial` request's author, shown in the header when known. */
  requester?: User;
  /**
   * The pending request id to approve in `'approve'` mode. Defaults to
   * `initial.id`; the review dialog passes the requester's live request id
   * when `initial` has since been superseded by a revision, so approving
   * runs exactly what the chair sees in the form.
   */
  approveRequestId?: string;
  /**
   * Disable the submit button with an explanation — e.g. while another
   * poll is already running, so a request can't be approved on top of it.
   */
  submitDisabledReason?: string;
  /**
   * Optional destructive secondary action rendered next to Cancel —
   * "Dismiss request" for a reviewing chair, "Withdraw" for the requester.
   */
  secondaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  /**
   * Called just before sending; return `false` to swallow the submit
   * (used by the review dialog's debounce/cooldown guard). The form's
   * own rapid-resubmit debounce applies regardless.
   */
  beforeSubmit?: () => boolean;
  /**
   * A notice shown under the header with a single action — used by the
   * review dialog when the requester revises the request mid-review
   * ("Load revision"). The form contents are left alone until the action
   * is taken.
   */
  notice?: { text: string; actionLabel: string; onAction: () => void };
  onCancel: () => void;
  /** Called once the server has accepted the form (poll started, request sent, or request approved). */
  onSubmitted: () => void;
}

/** Turn a pending request's options into editable drafts. */
function draftsFrom(request: PollRequest): DraftOption[] {
  return request.options.map((opt) => ({ key: nextKey++, emoji: opt.emoji, label: opt.label }));
}

export function PollSetup({
  mode = 'start',
  initial,
  requester,
  approveRequestId,
  submitDisabledReason,
  secondaryAction,
  beforeSubmit,
  notice,
  onCancel,
  onSubmitted,
}: PollSetupProps) {
  // Ignore a second submit within this window (double-click, Enter twice).
  const lastSubmitRef = useRef(0);
  const isRequest = mode === 'request';
  const isApprove = mode === 'approve';

  const { submit, error } = useSubmission({ inDialog: true });
  const [topic, setTopic] = useState(initial?.topic ?? '');
  const [multiSelect, setMultiSelect] = useState(initial?.multiSelect ?? true);
  const [options, setOptions] = useState<DraftOption[]>(() => (initial ? draftsFrom(initial) : createDefaults()));

  /** Key of the option whose emoji picker is open, or null if none. */
  const [pickerOpenFor, setPickerOpenFor] = useState<number | null>(null);
  /** Viewport position for the emoji picker popover. */
  const [pickerPos, setPickerPos] = useState<{ top: number; left: number } | null>(null);
  /** The emoji button that opened the picker, for returning focus to it on Esc. */
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const {
    popoverRef: pickerPopoverRef,
    triggerProps: pickerTriggerProps,
    consumeTriggerClick: consumePickerTriggerClick,
  } = usePopover(pickerOpenFor !== null, () => setPickerOpenFor(null));

  /** Open the picker positioned relative to the clicked button. */
  const openPicker = useCallback(
    (key: number, button: HTMLButtonElement) => {
      // If this click is the tail of the gesture that just light-dismissed
      // the open picker, leave it closed rather than reopen it.
      if (consumePickerTriggerClick() || pickerOpenFor === key) {
        setPickerOpenFor(null);
        return;
      }
      const rect = button.getBoundingClientRect();
      const margin = 8;
      // Open to the right of the button, aligned to its top, shifted up if needed to fit
      const top = Math.min(rect.top, window.innerHeight - EMOJI_PICKER_HEIGHT - margin);
      const left = rect.right + 4;
      setPickerPos({ top, left });
      pickerTriggerRef.current = button;
      setPickerOpenFor(key);
    },
    [pickerOpenFor, consumePickerTriggerClick],
  );

  /** Update a single option's field. */
  function updateOption(key: number, field: 'emoji' | 'label', value: string) {
    setOptions((prev) => prev.map((opt) => (opt.key === key ? { ...opt, [field]: value } : opt)));
  }

  /** Remove an option by its key. */
  function removeOption(key: number) {
    setOptions((prev) => prev.filter((opt) => opt.key !== key));
  }

  /** Add a new option at the end, with a random emoji that no other option uses. */
  function addOption() {
    setOptions((prev) =>
      prev.length >= MAX_POLL_OPTIONS
        ? prev
        : [...prev, { key: nextKey++, emoji: randomEmoji(new Set(prev.map((opt) => opt.emoji))), label: '' }],
    );
  }

  /** Start (or request) the poll with the configured options. */
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Enter in a text field submits the form even while its button is disabled.
    if (submitDisabledReason !== undefined) return;

    // Filter to valid options (non-empty emoji and label)
    const validOptions = options.filter((opt) => opt.emoji.trim() && opt.label.trim());

    if (validOptions.length < 2) return;

    const now = Date.now();
    if (now - lastSubmitRef.current < SUBMIT_DEBOUNCE_MS) return;
    if (beforeSubmit && !beforeSubmit()) return;
    lastSubmitRef.current = now;

    const payload = {
      topic: topic.trim() || undefined,
      multiSelect,
      options: validOptions.map((opt) => ({
        emoji: opt.emoji.trim(),
        label: opt.label.trim(),
      })),
    };
    // Same payload shape in every mode — a request is a poll that hasn't
    // been approved yet, and approving sends the reviewed configuration
    // back so any chair edits are what actually runs.
    if (isApprove && initial) {
      submit('poll:approveRequest', { id: approveRequestId ?? initial.id, ...payload }, onSubmitted);
    } else if (isRequest) {
      submit('poll:request', payload, onSubmitted);
    } else {
      submit('poll:start', payload, onSubmitted);
    }
  }

  const heading = isApprove
    ? 'Review Poll Request'
    : isRequest
      ? initial
        ? 'Edit Poll Request'
        : 'Request Poll'
      : 'Create Poll';
  const submitLabel = isApprove
    ? 'Approve & Start Poll'
    : isRequest
      ? initial
        ? 'Update Request'
        : 'Request Poll'
      : 'Start Poll';

  // Count valid options for the minimum-2 check
  const validCount = options.filter((opt) => opt.emoji.trim() && opt.label.trim()).length;

  return (
    <form onSubmit={handleSubmit} className="p-6">
      {/* Header: title + close (✕). Cancel lives here, not in the footer,
          so the footer's rightmost button is always the "continue" action.
          Focus starts on the title, which a stray Enter can't press, as
          it would the ✕ (see dialogTitleFocus). */}
      <div className="flex items-start justify-between gap-4 mb-3">
        <h3 {...dialogTitleFocus} className="text-lg font-semibold text-stone-800 outline-none dark:text-stone-200">
          {heading}
        </h3>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close"
          className="text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 cursor-pointer text-lg leading-none -mr-1 -mt-0.5"
        >
          ✕
        </button>
      </div>
      {notice && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3 rounded border border-amber-300 dark:border-amber-700
                     bg-amber-50 dark:bg-amber-900/30 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
        >
          <span className="flex-1">{notice.text}</span>
          <button
            type="button"
            onClick={notice.onAction}
            className="text-sm font-medium border border-amber-400 dark:border-amber-600 rounded px-2 py-0.5
                       hover:bg-amber-100 dark:hover:bg-amber-800/50 transition-colors cursor-pointer"
          >
            {notice.actionLabel}
          </button>
        </div>
      )}
      {initial && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-stone-600 dark:text-stone-400 mb-3">
          Requested by
          <UserBadge user={requester} size={18} className="text-stone-800 dark:text-stone-200" />
          <RelativeTime timestamp={initial.requestedAt} className="text-xs text-stone-500 dark:text-stone-400" />
        </p>
      )}

      {/* Poll topic (optional) */}
      <AutoGrowTextarea
        value={topic}
        onChange={setTopic}
        placeholder="Poll topic (optional)"
        aria-label="Poll topic"
        maxLength={MAX_POLL_TOPIC_LENGTH}
        className="block w-full border border-field rounded px-2 py-1 text-sm mb-3
                   dark:bg-stone-700 dark:text-stone-100"
      />

      {/* Selection mode */}
      <label className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400 mb-3 cursor-pointer select-none">
        <input type="checkbox" checked={multiSelect} onChange={(e) => setMultiSelect(e.target.checked)} />
        Allow selecting multiple options
      </label>

      {/* Option list */}
      <div className="space-y-2 mb-3">
        {options.map((opt) => (
          <div key={opt.key} className="flex items-start gap-2 relative">
            {/* Emoji picker button, drawn as a field to match the label beside it */}
            <button
              type="button"
              onClick={(e) => openPicker(opt.key, e.currentTarget)}
              {...pickerTriggerProps}
              aria-label="Choose emoji"
              className={`${OPTION_ROW_BOX} border-field rounded px-2 text-center text-lg w-12
                         dark:bg-stone-700 dark:text-stone-100 cursor-pointer
                         hover:bg-stone-50 dark:hover:bg-stone-600 transition-colors`}
            >
              {opt.emoji || '😀'}
            </button>

            {/* Label input */}
            <AutoGrowTextarea
              value={opt.label}
              onChange={(value) => updateOption(opt.key, 'label', value)}
              placeholder="Label"
              aria-label="Option label"
              maxLength={MAX_POLL_OPTION_LABEL_LENGTH}
              className={`${OPTION_ROW_BOX} border-field rounded px-2 text-sm flex-1 min-w-0
                         dark:bg-stone-700 dark:text-stone-100`}
            />

            {/* Remove button — disabled if we'd go below 2 */}
            <button
              type="button"
              onClick={() => removeOption(opt.key)}
              disabled={options.length <= 2}
              className={`${OPTION_ROW_BOX} border-transparent text-xs text-stone-600 dark:text-stone-300 enabled:hover:text-red-600 dark:enabled:hover:text-red-400 transition-colors
                         cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed`}
              aria-label="Remove option"
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {pickerOpenFor !== null && pickerPos && (
        // Native popover, for the top layer: the dialog's open animation
        // gives it a transform, which would otherwise make the dialog the
        // containing block of this fixed-position box and offset it by the
        // dialog's own position. The platform also provides light dismiss.
        <div
          ref={pickerPopoverRef}
          popover="auto"
          className="tcq-popover fixed"
          style={{ top: pickerPos.top, left: pickerPos.left }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            // Esc should close just the picker and return focus to the
            // button that opened it, as Chromium and Firefox do for a
            // popover. Safari also closes the dialog behind it, which
            // cancelling the keydown stops, and has no focus to return
            // because clicking a button there doesn't focus it.
            e.preventDefault();
            e.currentTarget.hidePopover();
            pickerTriggerRef.current?.focus();
          }}
        >
          <EmojiPicker
            onSelect={(emoji) => {
              updateOption(pickerOpenFor, 'emoji', emoji);
              setPickerOpenFor(null);
            }}
          />
        </div>
      )}

      {/* Add option button */}
      <button
        type="button"
        onClick={addOption}
        disabled={options.length >= MAX_POLL_OPTIONS}
        title={options.length >= MAX_POLL_OPTIONS ? `A poll can have at most ${MAX_POLL_OPTIONS} options` : undefined}
        className="text-sm text-teal-700 dark:text-teal-400 enabled:hover:text-teal-800 dark:enabled:hover:text-teal-300 transition-colors cursor-pointer mb-3
                   disabled:opacity-50 disabled:cursor-not-allowed"
      >
        + Add Option
      </button>

      <DialogError error={error} />

      {/* Footer: destructive secondary action (if any) on the left, the
          primary "continue" action furthest right. Any disabled-reason
          note sits between them. */}
      <div className="flex items-center gap-3 border-t border-stone-100 dark:border-stone-700 pt-3">
        {secondaryAction && (
          <button
            type="button"
            onClick={secondaryAction.onClick}
            disabled={secondaryAction.disabled}
            className="text-sm text-stone-600 dark:text-stone-300 enabled:hover:text-red-600 dark:enabled:hover:text-red-400 transition-colors cursor-pointer
                       disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {secondaryAction.label}
          </button>
        )}
        {submitDisabledReason && (
          <p className="ml-auto text-xs text-right text-stone-500 dark:text-stone-400">{submitDisabledReason}</p>
        )}
        <button
          type="submit"
          disabled={validCount < 2 || submitDisabledReason !== undefined}
          title={submitDisabledReason}
          className={`${submitDisabledReason ? '' : 'ml-auto '}bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                     enabled:hover:bg-teal-800 transition-colors cursor-pointer
                     disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
