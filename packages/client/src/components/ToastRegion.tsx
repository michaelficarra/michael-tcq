/**
 * Renders the toast queue as a stack of `popover="manual"` elements anchored
 * bottom-right. In presentation mode the connection status sits in that
 * corner too, so a toast covers it while shown; the toast is the more
 * urgent of the 2, and it soon goes.
 *
 * `manual` is the right popover state for toasts: it has no light-dismiss, so
 * interacting elsewhere on the page won't close them, and several can coexist.
 * Each toast promotes itself to the top layer on mount via `showPopover()` —
 * the same callback-ref → state → effect dance as {@link usePopover} — and
 * funnels every platform-driven close (the native close button, the
 * auto-dismiss timer, Esc) back through `onDismiss` so React state stays in
 * sync.
 *
 * A toast with an action, such as Undo, shows how long is left to take it, as
 * a bar that shrinks along its bottom edge. While the user is pointing at such
 * a toast, or has keyboard focus in it, the time stops, and the bar with it.
 *
 * Stacking: top-layer popovers ignore their DOM parent, so we can't lay them
 * out with a flex container. Each toast reports its measured height (via a
 * ResizeObserver, mirroring useSlidingTabUnderline) and the region translates
 * each one up by the cumulative height of the newer toasts below it. We do this
 * in JS rather than with `sibling-index()` — that's not Baseline yet, and it
 * couldn't account for variable-height (multi-line) toasts anyway.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefCallback } from 'react';
import type { Toast, ToastAction, ToastVariant } from '../contexts/ToastContext.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { KeyHint } from './KeyHint.js';

/** Vertical gap between stacked toasts, in px. */
const STACK_GAP = 12;

/** The colours of each variant's card, and of its close button. */
const VARIANT_STYLES: Record<ToastVariant, { card: string; close: string }> = {
  error: {
    card: 'bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300',
    close: 'text-red-700 hover:text-red-900 dark:text-red-500 dark:hover:text-red-300',
  },
  warning: {
    card: 'bg-amber-50 dark:bg-amber-900/30 border-amber-300 dark:border-amber-500/60 text-amber-900 dark:text-amber-200',
    close: 'text-amber-700 hover:text-amber-900 dark:text-amber-400 dark:hover:text-amber-200',
  },
  // Dark on the light theme and raised on the dark one, to stand apart from
  // the page it covers without the colour of something gone wrong. Neither
  // theme's focus ring shows up on it, so it has its own.
  neutral: {
    card: '[--tcq-focus-ring:var(--color-teal-300)] bg-stone-800 dark:bg-stone-700 border-stone-800 dark:border-stone-600 text-stone-50 dark:text-stone-100',
    close: 'text-stone-300 hover:text-white',
  },
};

type PopoverToggleEvent = Event & { newState: 'open' | 'closed' };

interface ToastRegionProps {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  // Measured height of each toast, keyed by id. Updated by ToastItem via
  // onMeasure as content lays out or wraps.
  const [heights, setHeights] = useState<Record<string, number>>({});

  const handleMeasure = useCallback((id: string, height: number) => {
    setHeights((prev) => (prev[id] === height ? prev : { ...prev, [id]: height }));
  }, []);
  // Note: a removed toast's height entry lingers in `heights`, but offsets are
  // computed only from the live `toasts` array below, so stale entries never
  // affect layout — and the count is bounded by toasts shown in a session.

  // Cumulative upward offset for each toast: the newest (last in the array)
  // sits at the corner with offset 0; older toasts are pushed up by the height
  // (plus gap) of every toast below them.
  const offsets: Record<string, number> = {};
  let running = 0;
  for (let i = toasts.length - 1; i >= 0; i--) {
    const toast = toasts[i];
    offsets[toast.id] = running;
    running += (heights[toast.id] ?? 0) + STACK_GAP;
  }

  return (
    <>
      {toasts.map((toast) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          offset={offsets[toast.id]}
          onDismiss={onDismiss}
          onMeasure={handleMeasure}
        />
      ))}
    </>
  );
}

interface ToastItemProps {
  toast: Toast;
  offset: number;
  onDismiss: (id: string) => void;
  onMeasure: (id: string, height: number) => void;
}

function ToastItem({ toast, offset, onDismiss, onMeasure }: ToastItemProps) {
  // Track the node as state so the effects below re-run once it mounts.
  const [el, setEl] = useState<HTMLElement | null>(null);
  const popoverRef = useCallback<RefCallback<HTMLElement>>((node) => setEl(node), []);

  // Keep latest callbacks without re-running the listener effects on every
  // render (callers pass fresh closures).
  const onDismissRef = useRef(onDismiss);
  const onMeasureRef = useRef(onMeasure);
  useEffect(() => {
    onDismissRef.current = onDismiss;
    onMeasureRef.current = onMeasure;
  });

  // Promote to the top layer once mounted. Wrapped in try/catch: showPopover
  // throws if the element isn't connected yet or is already showing.
  useEffect(() => {
    if (!el) return;
    try {
      el.showPopover();
    } catch {
      /* not connected yet, or already shown */
    }
  }, [el]);

  // Funnel platform-driven closes (close button, auto-dismiss, Esc) back into
  // the queue. dismissToast is idempotent, so the implicit close fired when
  // React unmounts the element after removal is a harmless no-op.
  useEffect(() => {
    if (!el) return;
    const onToggle = (e: Event) => {
      if ((e as PopoverToggleEvent).newState === 'closed') onDismissRef.current(toast.id);
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [el, toast.id]);

  // A toast takes the focus with it when it goes, so it hands it back to
  // wherever it came from: as the toast is closed, whose button is in it, or
  // as React removes it, which a layout effect's cleanup is in time for.
  const cameFromRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const handFocusBack = () => {
      if (el.contains(document.activeElement)) cameFromRef.current?.focus({ preventScroll: true });
    };
    const onBeforeToggle = (e: Event) => {
      if ((e as PopoverToggleEvent).newState === 'closed') handFocusBack();
    };
    el.addEventListener('beforetoggle', onBeforeToggle);
    return () => {
      el.removeEventListener('beforetoggle', onBeforeToggle);
      handFocusBack();
    };
  }, [el]);

  // Whether the user is on the toast, which holds one with an action open.
  const [pointerOver, setPointerOver] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const paused = toast.action !== undefined && (pointerOver || focusInside);

  // Auto-dismiss timer. Hiding the popover fires `toggle` → onDismiss, so
  // removal flows through the same path as a manual close. Pausing clears the
  // timer and keeps what was left of it for when it resumes.
  const remainingMsRef = useRef(toast.durationMs);
  useEffect(() => {
    const remainingMs = remainingMsRef.current;
    if (!el || remainingMs === null || paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => {
      try {
        el.hidePopover();
      } catch {
        /* already hidden */
      }
    }, remainingMs);
    return () => {
      window.clearTimeout(timer);
      remainingMsRef.current = Math.max(remainingMs - (Date.now() - startedAt), 0);
    };
  }, [el, paused]);

  // Report height to the region so it can lay out the stack. useLayoutEffect so
  // the offset is set before paint (no first-frame overlap), plus a
  // ResizeObserver to catch later reflow (e.g. a long message wrapping).
  // ResizeObserver is absent in jsdom and very old browsers, so guard it — the
  // one-shot measurement above still runs.
  useLayoutEffect(() => {
    if (!el) return;
    onMeasureRef.current(toast.id, el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => onMeasureRef.current(toast.id, el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, toast.id]);

  const styles = VARIANT_STYLES[toast.variant];

  return (
    <div
      id={toast.id}
      ref={popoverRef}
      popover="manual"
      // role="alert" (assertive) for errors, "status" (polite) otherwise.
      role={toast.variant === 'error' ? 'alert' : 'status'}
      data-paused={paused || undefined}
      onPointerEnter={() => setPointerOver(true)}
      onPointerLeave={() => setPointerOver(false)}
      onFocus={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) cameFromRef.current = e.relatedTarget as HTMLElement | null;
        // Only keyboard focus counts: a click also leaves focus on the button it
        // pressed, which would hold the toast open after the pointer has gone.
        setFocusInside(e.target.matches(':focus-visible'));
      }}
      onBlur={() => setFocusInside(false)}
      style={{ '--toast-offset': `${offset}px` } as React.CSSProperties}
      // Wider with an action, whose button would otherwise leave too little
      // room for a message naming someone to stay on one line.
      className={`tcq-toast flex justify-between gap-3 overflow-hidden rounded border px-4 py-2 text-sm shadow-lg ${
        toast.action ? 'w-[min(26rem,calc(100vw-2rem))] items-center' : 'w-[min(22rem,calc(100vw-2rem))] items-start'
      } ${styles.card}`}
    >
      <span className="min-w-0 flex-1 wrap-anywhere">{toast.message}</span>
      {toast.action && <ToastActionButton action={toast.action} />}
      {/* Declarative dismissal: the invoker hides its own containing popover. */}
      <button
        type="button"
        popoverTarget={toast.id}
        popoverTargetAction="hide"
        className={`shrink-0 cursor-pointer ${toast.action ? '' : 'ml-2'} ${styles.close}`}
        aria-label="Dismiss notification"
      >
        ✕
      </button>
      {toast.action && toast.durationMs !== null && (
        <span
          aria-hidden="true"
          className="tcq-toast-time"
          style={
            {
              '--toast-duration': `${toast.durationMs}ms`,
              '--toast-seconds': Math.ceil(toast.durationMs / 1000),
            } as React.CSSProperties
          }
        />
      )}
    </div>
  );
}

/** A toast's action, with its shortcut's key if it has one. */
function ToastActionButton({ action }: { action: ToastAction }) {
  const shortcutProps = useKeyShortcutProps(action.shortcut ?? '');
  return (
    <button
      type="button"
      onClick={action.onAction}
      {...(action.shortcut ? shortcutProps : {})}
      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-current/60 px-2.5 py-1
                 font-medium transition-colors hover:bg-white/10"
    >
      {action.label}
      {action.shortcut && <KeyHint shortcut={action.shortcut} />}
    </button>
  );
}
