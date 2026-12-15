/**
 * User-selector combobox: a text input backed by an autocomplete dropdown of
 * fuzzy matches from the searcher's provider directory. Commits a
 * `SelectedUser` — `{ user }` for a picked account, `{ handle }` for free text.
 *
 * Two modes:
 *   - `mode="single"` — emits one `SelectedUser` on selection.
 *     Used for the chair-add input and the dev user-switcher.
 *   - `mode="multi"` — chip/tag input. Each commit (Enter or comma) turns
 *     the typed or picked value into a token, which can be removed.
 *
 * The dropdown is a *suggestion* layer, not a constraint: pressing Enter
 * or comma on a value that doesn't match any suggestion still commits the
 * raw text as a `{ handle }`. The free-text path is GitHub-handle-shaped —
 * the input is normalised via `normaliseGithubUsername` and the server
 * validates it against the GitHub username charset — so an unmatched value
 * resolves as a GitHub account if one exists, else becomes a placeholder
 * presenter (handle-less providers have no typeable identifier to commit).
 *
 * Network behaviour: queries the server only after 250ms of typing
 * inactivity. This protects both our endpoint and the upstream provider
 * search budget (e.g. GitHub's 30 req/min/user). The latest in-flight result
 * wins; stale responses are dropped via a request id so a slow earlier query
 * cannot overwrite a faster later one.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { normaliseGithubUsername, userDisplayName, userKey, MAX_USER_HANDLE_LENGTH } from '@tcq/shared';
import type { DirectorySuggestion, User, UserSelection } from '@tcq/shared';
import { phoneField } from '../lib/inputStyles.js';
import { isComposing } from '../lib/typing.js';
import { UserAvatar } from './UserBadge.js';
import { CircleXIcon } from './icons.js';

/**
 * A value the combobox can commit. Two shapes mirroring `UserSelection`
 * but carrying the full `User` (rather than just an identity) when a
 * suggestion was picked, so chips can render the avatar / display name
 * without a second lookup:
 *   - `{ user }`   — a concrete account picked from the directory dropdown.
 *   - `{ handle }` — free text typed without picking a suggestion.
 */
export type SelectedUser = { user: User } | { handle: string };

/**
 * Reduce a committed `SelectedUser` to the provider-neutral `UserSelection`
 * wire shape. A picked account contributes its `{ provider, accountId }`
 * identity; free text contributes its `{ handle }`. The server re-resolves
 * either form to a full profile, so we never send display fields.
 */
// This module's primary export is the UserCombobox component; the small
// SelectedUser helper lives alongside it because it's tightly coupled to the
// component's value contract. Fast-refresh's "components only" rule doesn't
// apply to a pure helper.
// eslint-disable-next-line react-refresh/only-export-components
export function toUserSelection(sel: SelectedUser): UserSelection {
  return 'user' in sel ? { provider: sel.user.provider, accountId: sel.user.accountId } : { handle: sel.handle };
}

interface AutocompleteResponse {
  suggestions: DirectorySuggestion[];
}

const DEBOUNCE_MS = 250;
const DROPDOWN_LIMIT = 10;

// Reuse one AbortController per consumer of fetchSuggestions — see hook.
type SuggestionsState = {
  loading: boolean;
  results: DirectorySuggestion[];
};

function useSuggestions(meetingId: string | undefined) {
  const [state, setState] = useState<SuggestionsState>({ loading: false, results: [] });
  // requestId guards against out-of-order responses: a slow earlier request
  // resolving after a fast later one would otherwise stomp the latest results.
  const requestIdRef = useRef(0);

  const fetchFor = useCallback(
    (query: string) => {
      // Skip the network entirely on an empty query — the dropdown shouldn't
      // appear until the user types at least one character. Bumping the
      // request id also invalidates any in-flight earlier query so its late
      // response can't repopulate the dropdown.
      if (query.trim().length === 0) {
        requestIdRef.current++;
        setState({ loading: false, results: [] });
        return;
      }
      const myId = ++requestIdRef.current;
      setState((s) => ({ ...s, loading: true }));
      const params = new URLSearchParams({ q: query, limit: String(DROPDOWN_LIMIT) });
      if (meetingId) params.set('meetingId', meetingId);
      fetch(`/api/users/autocomplete?${params}`)
        .then((res) => (res.ok ? (res.json() as Promise<AutocompleteResponse>) : { suggestions: [] }))
        .catch(() => ({ suggestions: [] as DirectorySuggestion[] }))
        .then((body) => {
          // Drop stale responses — only the most recently fired request wins.
          if (myId !== requestIdRef.current) return;
          setState({ loading: false, results: body.suggestions });
        });
    },
    [meetingId],
  );

  const reset = useCallback(() => {
    requestIdRef.current++;
    setState({ loading: false, results: [] });
  }, []);

  return { ...state, fetchFor, reset };
}

interface CommonProps {
  /** Optional meeting context — biases tier-1 suggestions to this meeting's users. */
  meetingId?: string;
  /** Placeholder text for the input. */
  placeholder?: string;
  /** ARIA label for the input. */
  ariaLabel?: string;
}

interface SingleProps extends CommonProps {
  mode: 'single';
  /** Initial input text. Display-only — never a committed selection. */
  initialValue?: string;
  /**
   * Called when the user commits a value: presses Enter on the input or
   * selects a suggestion. A picked suggestion yields `{ user }`; free text
   * yields `{ handle }`.
   */
  onCommit: (selection: SelectedUser) => void;
  /** Called when the user presses Escape on the input. */
  onCancel?: () => void;
  /** Extra classes for the input element. */
  inputClassName?: string;
  /**
   * Extra classes for the positioning wrapper around the input. The wrapper
   * is `inline-block` by default (compact, content-width — right for the
   * dev user-switcher and chair-add inputs); pass `w-full` here when the
   * field should fill its container (e.g. so a long placeholder is readable).
   */
  wrapperClassName?: string;
  /** Whether to autofocus the input on mount. */
  autoFocus?: boolean;
  /** Disables the input. */
  disabled?: boolean;
  /**
   * Whether to commit nothing for now, as while the page is disconnected. The
   * user can go on typing, and commit it later.
   */
  held?: boolean;
  /** The ID of an element that says more about the input, such as why it is disabled or held. */
  describedBy?: string;
}

interface MultiProps extends CommonProps {
  mode: 'multi';
  /** Current list of committed selections. Controlled by the parent. */
  values: SelectedUser[];
  /** Called when the selection list changes (added or removed). */
  onChange: (next: SelectedUser[]) => void;
  /**
   * Called as the user types, with what committing the typed text would add,
   * or null if nothing. A form submitted with text still in the input should
   * include it, as the user has no reason to think it was left out.
   */
  onTypedChange: (typed: SelectedUser | null) => void;
  /** Text to start with in the input, for one that takes over from another. */
  initialText?: string;
  /**
   * The most selections allowed. Once reached, the input stops accepting
   * text (selections can still be removed) and says why.
   */
  maxValues?: number;
}

export type UserComboboxProps = SingleProps | MultiProps;

export function UserCombobox(props: UserComboboxProps) {
  if (props.mode === 'multi') return <MultiCombobox {...props} />;
  return <SingleCombobox {...props} />;
}

/**
 * Identity key for a committed selection, used to dedupe chips. A picked
 * account keys on its canonical `userKey` (`provider:accountId`); free
 * text keys on its lowercased handle. The `user:` / `handle:` prefixes
 * keep the two namespaces from colliding.
 */
function selectionKey(sel: SelectedUser): string {
  return 'user' in sel ? `user:${userKey(sel.user)}` : `handle:${sel.handle.toLowerCase()}`;
}

// -- What both variants share --------------------------------------------

interface SuggestionInputOptions {
  meetingId: string | undefined;
  /** Text to start with. No suggestions are fetched for it until the user edits it. */
  initialText?: string;
  /** The keys that commit the typed text, or the suggestion highlighted. */
  commitKeys: readonly string[];
  /** Leave these people out of the suggestions. */
  isTaken?: (user: User) => boolean;
  /** Commit nothing for now, and keep the text. */
  held?: boolean;
  /** Called with each person committed. The text is then cleared. */
  onCommit: (selection: SelectedUser) => void;
  /** Called whenever the text changes, including when it is cleared. */
  onTextChange?: (text: string) => void;
  /** The element the suggestions line up beneath. */
  anchorRef: RefObject<HTMLElement | null>;
}

/**
 * The text input of a user selector and its list of suggestions: what is typed,
 * the people it might mean, the keys that move among them, and committing one.
 * Render `list` after the element that `anchorRef` holds, and spread
 * `inputProps` onto the input.
 */
function useSuggestionInput({
  meetingId,
  initialText = '',
  commitKeys,
  isTaken,
  held = false,
  onCommit,
  onTextChange,
  anchorRef,
}: SuggestionInputOptions) {
  const [text, setTextState] = useState(initialText);
  function setText(next: string) {
    setTextState(next);
    onTextChange?.(next);
  }
  // Pre-filled inputs (e.g. the dev user-switcher prefilled with the current
  // username) shouldn't fetch suggestions or open the dropdown until the
  // user has actually edited the value.
  const [edited, setEdited] = useState(false);
  const [open, setOpen] = useState(false);
  // -1 means "nothing highlighted": committing then takes the typed text
  // verbatim. The user has to press ArrowDown to bring focus into the
  // dropdown and start picking suggestions.
  const [highlighted, setHighlighted] = useState(-1);
  const suggestions = useSuggestions(meetingId);
  const listboxId = useId();

  // Schedule a fetch on every change after the debounce window.
  const { fetchFor } = suggestions;
  useEffect(() => {
    if (!edited) return;
    const timer = setTimeout(() => fetchFor(text), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, edited, fetchFor]);

  const results = isTaken ? suggestions.results.filter(({ user }) => !isTaken(user)) : suggestions.results;
  /** Whether the suggestions are on screen: while open, and only if there are any to show. */
  const showing = open && edited && text.trim().length > 0 && results.length > 0;
  const highlightedUser = showing ? results[highlighted]?.user : undefined;

  function commit(selection: SelectedUser) {
    if (held) return;
    onCommit(selection);
    setText('');
    suggestions.reset();
    setHighlighted(-1);
    setOpen(false);
  }

  /** Commit the typed text as a bare handle (skips empty after normalisation). */
  function commitText() {
    const handle = normaliseGithubUsername(text);
    if (handle) commit({ handle });
  }

  /**
   * Handles the keys that work the list. Closing the list is marked handled, so
   * that it doesn't also cancel the form or dialog around the input; the next
   * Escape does that.
   */
  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isComposing(e.nativeEvent)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      // The first press moves from -1 to the first suggestion, and later ones
      // stop at the last.
      setHighlighted((h) => Math.min(h + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      // Stops at -1 ("back to typed text"), so ArrowUp past the first
      // suggestion releases focus from the dropdown without wrapping.
      setHighlighted((h) => Math.max(h - 1, -1));
    } else if (commitKeys.includes(e.key)) {
      e.preventDefault();
      if (highlightedUser) commit({ user: highlightedUser });
      else commitText();
    } else if (e.key === 'Escape') {
      if (showing) e.preventDefault();
      setOpen(false);
    }
  }

  return {
    text,
    inputProps: {
      type: 'text',
      value: text,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setText(e.target.value);
        setEdited(true);
        setOpen(true);
        // Typing should never silently change which suggestion a commit takes.
        setHighlighted(-1);
      },
      onFocus: () => setOpen(true),
      // Dismisses the dropdown, and never commits: the typed text stays for the
      // user to commit. The delay lets a mousedown on a suggestion register
      // before the dropdown unmounts.
      onBlur: () => setTimeout(() => setOpen(false), 120),
      onKeyDown: handleKeyDown,
      maxLength: MAX_USER_HANDLE_LENGTH,
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-controls': showing ? listboxId : undefined,
      'aria-expanded': showing,
      'aria-activedescendant': highlightedUser ? `${listboxId}-${highlighted}` : undefined,
      autoComplete: 'off',
    },
    list: showing && (
      <SuggestionList
        id={listboxId}
        results={results}
        highlighted={highlighted}
        onPick={({ user }) => commit({ user })}
        onHover={setHighlighted}
        anchorRef={anchorRef}
      />
    ),
  } as const;
}

// -- Single-select variant -----------------------------------------------

function SingleCombobox({
  meetingId,
  placeholder,
  inputClassName,
  wrapperClassName,
  ariaLabel,
  autoFocus,
  disabled,
  held,
  describedBy,
  initialValue = '',
  onCommit,
  onCancel,
}: SingleProps) {
  const anchorRef = useRef<HTMLInputElement>(null);
  const { inputProps, list } = useSuggestionInput({
    meetingId,
    initialText: initialValue,
    commitKeys: ['Enter'],
    held,
    onCommit,
    anchorRef,
  });

  // When autoFocus is set, also select the existing text so the user can
  // immediately overwrite it.
  const inputRef = useCallback(
    (node: HTMLInputElement | null) => {
      anchorRef.current = node;
      if (node && autoFocus && initialValue) node.select();
    },
    [autoFocus, initialValue],
  );

  return (
    <div className={`relative inline-block ${wrapperClassName ?? ''}`}>
      <input
        ref={inputRef}
        {...inputProps}
        onKeyDown={(e) => {
          inputProps.onKeyDown(e);
          // Closes the suggestions and whatever the input belongs to in 1 press.
          if (e.key === 'Escape' && !isComposing(e.nativeEvent)) onCancel?.();
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        autoFocus={autoFocus}
        // eslint-disable-next-line no-restricted-syntax -- A text field isn't pressed; whoever disables it says why beside it.
        disabled={disabled}
        className={inputClassName}
      />
      {list}
    </div>
  );
}

// -- Multi-select (chip) variant ----------------------------------------

function MultiCombobox({
  meetingId,
  placeholder,
  ariaLabel,
  values,
  onChange,
  onTypedChange,
  initialText,
  maxValues,
}: MultiProps) {
  const full = maxValues !== undefined && values.length >= maxValues;
  const taken = new Set(values.map(selectionKey));

  // The chip wrapper, so the dropdown lines up with the full chip row, not
  // just the inner input.
  const anchorRef = useRef<HTMLDivElement>(null);
  const { text, inputProps, list } = useSuggestionInput({
    meetingId,
    initialText,
    commitKeys: ['Enter', ','],
    isTaken: (user) => taken.has(selectionKey({ user })),
    // A duplicate clears the text too, but adds nothing.
    onCommit: (selection) => {
      if (!full && !taken.has(selectionKey(selection))) onChange([...values, selection]);
    },
    onTextChange: (next) => {
      const handle = normaliseGithubUsername(next);
      onTypedChange(handle && !full && !taken.has(selectionKey({ handle })) ? { handle } : null);
    },
    anchorRef,
  });

  function removeAt(index: number) {
    onChange(values.filter((_, i) => i !== index));
  }

  return (
    <div className="relative">
      {/* The field's frame, around the chips and the text input, draws the
          focus ring for the input, which draws none of its own. A chip's ✕
          rings only itself. */}
      <div
        ref={anchorRef}
        className={`flex flex-wrap items-center gap-1 border border-field rounded
                    px-2 py-1 dark:bg-stone-700 contrast-more:dark:bg-stone-900 has-[input:focus-visible]:focus-ring
                    ${phoneField}`}
      >
        {values.map((v, i) => {
          // A picked `{user}` prefers the handle for display. A free-text
          // `{handle}` has no avatar, so it shows the silhouette: we never
          // synthesise a GitHub avatar URL here, as avatars come only from the
          // directory.
          const user = 'user' in v ? v.user : undefined;
          const label = 'user' in v ? (v.user.handle ?? userDisplayName(v.user)) : v.handle;
          return (
            <span
              key={`${selectionKey(v)}-${i}`}
              // In dark mode the chip is darker than the field around it
              // (`dark:bg-stone-700`), which sets it apart while leaving
              // enough contrast for its text, its ✕, and the ✕'s focus ring.
              // A lighter chip would take that contrast from all three.
              className="contrast-edge inline-flex items-center gap-1 bg-stone-200 dark:bg-stone-800 rounded-full pl-0.5 pr-1 py-0.5 text-xs text-stone-700 dark:text-stone-100 cursor-default select-none"
            >
              <UserAvatar user={user} size={16} />
              <span>{label}</span>
              <button
                type="button"
                onClick={() => removeAt(i)}
                aria-label={`Remove ${label}`}
                // Match the chair pill remove button so the affordance reads
                // identically across the agenda chair list and the presenter
                // chip input.
                className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300 transition-colors cursor-pointer"
              >
                <CircleXIcon className="w-3.5 h-3.5" />
              </button>
            </span>
          );
        })}
        <input
          {...inputProps}
          onChange={full ? undefined : inputProps.onChange}
          onKeyDown={(e) => {
            // Delete the last token when backspacing into an empty input.
            if (e.key === 'Backspace' && text === '' && values.length > 0) removeAt(values.length - 1);
            else inputProps.onKeyDown(e);
          }}
          placeholder={full ? `At most ${maxValues}` : values.length === 0 ? placeholder : ''}
          title={full ? `At most ${maxValues} can be added` : undefined}
          readOnly={full}
          aria-label={ariaLabel}
          className="flex-1 min-w-[6rem] bg-transparent outline-none text-sm max-sm:text-base dark:text-stone-100"
        />
      </div>
      {list}
    </div>
  );
}

// -- Shared dropdown ---------------------------------------------------

interface SuggestionListProps {
  id: string;
  results: DirectorySuggestion[];
  highlighted: number;
  onPick: (suggestion: DirectorySuggestion) => void;
  onHover: (index: number) => void;
  /**
   * The element the dropdown should anchor beneath. Used to compute the fixed
   * coordinates the dropdown is positioned at; the list itself is a top-layer
   * `popover`, so it already escapes ancestor `overflow` clipping and
   * stacking-context z-index caps (the navbar is `sticky z-50` with
   * `overflow-x-auto`, both of which clip a plain absolutely-positioned
   * descendant).
   */
  anchorRef: React.RefObject<HTMLElement | null>;
}

/** Margin between the dropdown and the viewport edge when clamped. */
const VIEWPORT_MARGIN = 8;
/** Vertical gap between the anchor and the dropdown. */
const ANCHOR_GAP = 4;
/** Minimum width of the dropdown (matches the previous `min-w-[14rem]`). */
const MIN_WIDTH = 224;
/** Cap on the dropdown's height — also the max-h tailwind class on the ul. */
const MAX_HEIGHT = 288;

function SuggestionList({ id, results, highlighted, onPick, onHover, anchorRef }: SuggestionListProps) {
  // Two-phase positioning. The first measure (in the effect, before the ul
  // exists) places the dropdown using a MAX_HEIGHT estimate. Once the ul
  // mounts a ResizeObserver re-runs the measurement with the ul's real
  // height — this is critical for the "flip above" placement, where using
  // the estimate would otherwise leave a gap equal to the difference
  // between the estimate and the real height. Position is clamped to the
  // part of the page in view, which a phone's keyboard covers the rest of,
  // so the dropdown never extends past the right/bottom edges;
  // when neither side has room for full height, max-height is capped and
  // the ul scrolls internally. Same shape as the emoji picker in
  // PollSetup.tsx.
  const listElementRef = useRef<HTMLUListElement | null>(null);
  const measureRef = useRef<() => void>(() => {});
  const observerRef = useRef<ResizeObserver | null>(null);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    minWidth: number;
    maxWidth: number;
    maxHeight: number;
  } | null>(null);

  useLayoutEffect(() => {
    function measure() {
      const anchorRect = anchorRef.current?.getBoundingClientRect();
      if (!anchorRect) return;
      const vw = window.innerWidth;
      const viewTop = window.visualViewport?.offsetTop ?? 0;
      const viewBottom = viewTop + (window.visualViewport?.height ?? window.innerHeight);

      // The ul uses `width: max-content` so it sizes to its widest row
      // automatically (display name + company + badge can run long when
      // every field is populated). Clamp the natural size with a floor
      // (anchor width / MIN_WIDTH) so the dropdown never looks narrower
      // than the input it's attached to, and a ceiling (viewport minus
      // edge margins) so it never overflows the screen.
      const minWidth = Math.max(anchorRect.width, MIN_WIDTH);
      const maxWidth = Math.max(MIN_WIDTH, vw - 2 * VIEWPORT_MARGIN);

      // For positioning, use the *rendered* width — the browser has
      // already resolved `max-content` against the min/max bounds, so
      // the bounding rect tells us the real width to clamp `left`
      // against. Falls back to minWidth on the very first pass before
      // the ul mounts; the ResizeObserver re-runs measure with the real
      // width as soon as the ul attaches, correcting any initial
      // estimate.
      const renderedWidth = listElementRef.current?.getBoundingClientRect().width ?? minWidth;

      // Horizontal: prefer left-aligned with the anchor; if the rendered
      // dropdown would overflow the right edge, shift left so the right
      // edge lands on `vw - VIEWPORT_MARGIN`. Then clamp `left >=
      // VIEWPORT_MARGIN` so it never disappears off the left.
      let left = anchorRect.left;
      if (left + renderedWidth > vw - VIEWPORT_MARGIN) left = vw - VIEWPORT_MARGIN - renderedWidth;
      if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;

      // Vertical: measure the ul's actual height if it has rendered.
      // Fall back to MAX_HEIGHT only on the very first pass before the
      // ul exists; the observer corrects this in the next layout tick.
      const measuredHeight = listElementRef.current?.getBoundingClientRect().height ?? MAX_HEIGHT;
      const desiredHeight = Math.min(measuredHeight, MAX_HEIGHT);

      const spaceBelow = viewBottom - anchorRect.bottom - ANCHOR_GAP - VIEWPORT_MARGIN;
      const spaceAbove = anchorRect.top - viewTop - ANCHOR_GAP - VIEWPORT_MARGIN;

      let top: number;
      let maxHeight: number;
      if (desiredHeight <= spaceBelow) {
        // Fits below — preferred placement.
        top = anchorRect.bottom + ANCHOR_GAP;
        maxHeight = spaceBelow;
      } else if (desiredHeight <= spaceAbove) {
        // Doesn't fit below; flip above. The top is anchored to the input
        // and offset upward by the dropdown's *real* height — this is why
        // the ResizeObserver matters: a stale estimate here leaves a gap
        // equal to (estimate − real).
        top = anchorRect.top - ANCHOR_GAP - desiredHeight;
        maxHeight = spaceAbove;
      } else {
        // Doesn't fit either side at full height — go with whichever has
        // more room and let the ul's internal scroll handle the rest.
        if (spaceBelow >= spaceAbove) {
          top = anchorRect.bottom + ANCHOR_GAP;
          maxHeight = Math.max(spaceBelow, 0);
        } else {
          maxHeight = Math.max(spaceAbove, 0);
          top = anchorRect.top - ANCHOR_GAP - maxHeight;
        }
      }

      setPos((prev) => {
        // Avoid pointless state updates that would re-trigger the effect on
        // every scroll tick when nothing actually moved.
        if (
          prev &&
          prev.top === top &&
          prev.left === left &&
          prev.minWidth === minWidth &&
          prev.maxWidth === maxWidth &&
          prev.maxHeight === maxHeight
        ) {
          return prev;
        }
        return { top, left, minWidth, maxWidth, maxHeight };
      });
    }
    measureRef.current = measure;
    measure();
    // `true` so we catch scrolls inside any ancestor scroll container, not
    // just window scrolls — the navbar lives above the agenda tabpanel
    // which has its own scroll context on small viewports.
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    // Whatever moves the anchor without scrolling it, as a point of order
    // raised above its tab does, changes the size of something that it is in.
    const around = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    for (let el = anchorRef.current?.parentElement; el; el = el.parentElement) around?.observe(el);
    return () => {
      around?.disconnect();
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
    };
    // `results.length` participates so a change in row count re-runs the
    // measurement directly (in addition to the ResizeObserver below).
  }, [anchorRef, results.length]);

  // Callback ref on the ul: attach a ResizeObserver as soon as the ul
  // mounts so the *real* size triggers a re-measurement. Without this,
  // the first measure() (which runs before the ul exists) uses MAX_HEIGHT
  // as a placeholder and the dropdown sits ~MAX_HEIGHT above the input
  // when flipped, regardless of the actual ul height. The observer fires
  // synchronously on `observe()`, so the corrected position lands in the
  // very next paint.
  const setListNode = useCallback((node: HTMLUListElement | null) => {
    listElementRef.current = node;
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (node) {
      // Promote to the top layer via the Popover API instead of portaling to
      // <body>: same escape from ancestor `overflow`/`z-index` clipping, but
      // the list stays in the DOM next to its input (so `aria-controls` and
      // focus order are natural). `manual` because the combobox fully owns
      // open/close — light dismiss would fight typing in the input, which is
      // outside the list. React unmounting the node hides it automatically.
      try {
        node.showPopover();
      } catch {
        /* unsupported / already shown */
      }
      // ResizeObserver is unavailable in jsdom and very old browsers; the
      // measurement still re-runs whenever results.length changes (which
      // covers the common "more results just arrived" path), so falling
      // back to no observer is graceful.
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => {
          // Always read from the ref so observer callbacks fired after a
          // dependency change still call the latest measure closure.
          measureRef.current();
        });
        observer.observe(node);
        observerRef.current = observer;
      }
    }
  }, []);

  // Clean up the observer on unmount (the callback ref above only fires
  // on attach/detach of the dom node, which on unmount happens after this
  // effect's cleanup runs — so we need an explicit teardown here too).
  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
    };
  }, []);

  // Where the pointer was when a row last heard from it.
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * Whether the user has moved the pointer. When something appears or scrolls
   * beneath a pointer that is still, browsers report it there too, and that
   * says nothing of what the user wants: they may be typing a name, for Enter
   * to commit as it is.
   */
  function hasMoved({ screenX: x, screenY: y, movementX, movementY }: MouseEvent) {
    const last = pointerRef.current;
    pointerRef.current = { x, y };
    return movementX !== 0 || movementY !== 0 || (last !== null && (last.x !== x || last.y !== y));
  }

  if (!pos) return null;

  // For handle-less providers (e.g. ORCID) we show name + organisation and
  // reveal the opaque account id (the ORCID iD) only to disambiguate rows
  // that share the same (name, organisation) pair.
  const nameAndOrganisation = (user: User) => JSON.stringify([user.name, user.organisation]);
  const nameOrgCounts = new Map<string, number>();
  for (const { user } of results) {
    if (user.handle) continue;
    const key = nameAndOrganisation(user);
    nameOrgCounts.set(key, (nameOrgCounts.get(key) ?? 0) + 1);
  }

  // A login or name too long for the list wraps, anywhere if need be.
  const identifier = 'min-w-0 wrap-anywhere';

  return (
    <ul
      id={id}
      ref={setListNode}
      role="listbox"
      popover="manual"
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        // `max-content` lets the ul size itself to the widest row, with
        // `min-width` keeping it at least as wide as the input it's
        // attached to and `max-width` capping it at the viewport so it
        // never overflows the screen. When even the natural width
        // exceeds the cap, each row truncates its organisation, then wraps
        // the rest.
        width: 'max-content',
        minWidth: pos.minWidth,
        maxWidth: pos.maxWidth,
        maxHeight: pos.maxHeight,
      }}
      className="tcq-popover overflow-auto
                 bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-xl shadow-lg py-1"
    >
      {results.map((suggestion, i) => {
        const user = suggestion.user;
        // A handle-less suggestion shows its account id only when its
        // (name, organisation) pair collides with another row.
        const ambiguous = !user.handle && (nameOrgCounts.get(nameAndOrganisation(user)) ?? 0) > 1;
        const isHighlighted = i === highlighted;
        // Stone-500 falls short of 4.5:1 on the highlight's teal, so the
        // highlighted row's secondary text takes stone-600.
        const secondaryText = `${isHighlighted ? 'text-stone-600' : 'text-stone-500'} dark:text-stone-400`;
        return (
          <li
            key={userKey(user)}
            id={`${id}-${i}`}
            role="option"
            aria-selected={isHighlighted}
            // mousedown rather than click so the input's onBlur (which
            // closes the dropdown) doesn't fire first and remove this <li>
            // from the DOM before its click handler runs. Restricted to the
            // primary button so right-clicks (context menu) and middle-clicks
            // never commit a suggestion.
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              onPick(suggestion);
            }}
            onMouseMove={(e) => {
              if (hasMoved(e)) onHover(i);
            }}
            // The same teal as the current agenda item's row in AgendaPanel,
            // so the "selected" affordance is consistent across the app,
            // including the dimmed dark-mode variant. Text colour matches
            // the standard dark-mode body pairing so rows don't inherit the
            // browser default and lose contrast against the dark dropdown
            // background.
            className={`flex items-center gap-2 px-2 py-1 cursor-pointer text-sm text-stone-700 dark:text-stone-300 ${
              isHighlighted ? 'bg-teal-100 dark:bg-teal-900/50 contrast-more:dark:bg-teal-900' : ''
            }`}
          >
            <UserAvatar user={user} size={20} />
            {user.handle ? (
              // Provider with a handle (GitHub): handle is the primary label,
              // display name follows when it differs.
              <>
                <span className={identifier}>{user.handle}</span>
                {user.name && user.name !== user.handle && (
                  <span className={`${identifier} ${secondaryText}`}>{user.name}</span>
                )}
              </>
            ) : (
              // Handle-less provider (ORCID): name is primary; the account id
              // (iD) appears only to disambiguate a duplicate (name, org) pair.
              <>
                <span className={identifier}>{user.name}</span>
                {ambiguous && user.name !== user.accountId && (
                  <span className={`${secondaryText} text-xs`}>{user.accountId}</span>
                )}
              </>
            )}
            {user.organisation && (
              // Organisation gets a fixed max-width and ellipsis so a long
              // company string doesn't blow out the dropdown's natural
              // width, and gives way first in a list too narrow for the row.
              // Login and display name stay un-truncated — they're the
              // load-bearing identifiers for matching the right user. The
              // parens stay outside the truncation so the closing `)` is
              // always visible.
              <span
                className="flex min-w-0 shrink-999 text-stone-600 dark:text-stone-300 text-xs"
                title={user.organisation}
              >
                (<span className="max-w-[12rem] min-w-0 truncate">{user.organisation}</span>)
              </span>
            )}
            {suggestion.badge && (
              <span
                className={`contrast-edge ml-auto text-[10px] uppercase tracking-wide px-1 py-0.5 rounded shrink-0 ${
                  suggestion.badge === 'meeting'
                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'bg-stone-100 text-stone-600 dark:bg-stone-700 dark:text-stone-300'
                }`}
              >
                {suggestion.badge === 'meeting' ? 'in meeting' : 'org'}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
