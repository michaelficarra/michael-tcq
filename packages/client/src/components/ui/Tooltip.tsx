/**
 * A tooltip that holds more than text, such as a list of participants with
 * their avatars (see `PeopleList`). For text alone, use a `title`, which the
 * browser draws.
 *
 * It behaves much as a `title` does: it shows once the pointer has rested on
 * what it is about, goes when the pointer presses that, gives way to the
 * `title` of anything inside that, and describes it to screen readers, whether
 * or not it is showing. It also shows for keyboard focus, and goes on Esc.
 *
 * Unlike a `title`, the pointer can rest on it, as a long list in it scrolls.
 * So it stays while the pointer is on it, and goes once the pointer has left
 * both it and what it is about (see `useLeaveGrace`). It covers whatever is
 * beside what it is about, such as the next of a list of options, but never
 * what it is about itself. A click on it puts it away, as whoever clicks it is
 * most likely after what it covers. It leaves the focus where it is (see
 * `useBubbleFocus`).
 *
 * It is a native `popover="manual"`, rendered beside what it is about and so
 * inside any dialog that holds that, like `ReasonHint`, which explains why.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useBubbleFocus } from '../../hooks/useBubbleFocus.js';
import { useLeaveGrace } from '../../hooks/useLeaveGrace.js';
import { useMenuPlacement } from '../../hooks/useMenuPlacement.js';
import { bubble } from './bubbleStyles.js';

/**
 * How long the pointer rests, or the focus stays, before the tooltip shows, in
 * ms. Longer than browsers wait to show a `title`, as the tooltip covers what
 * is beside what it is about, which a pointer that has only slowed down on its
 * way there would then have to go round.
 */
export const TOOLTIP_DELAY_MS = 800;

/** What the element that a tooltip is about needs. */
interface TooltipAnchorProps {
  'aria-describedby': string | undefined;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onPointerDown: () => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

interface TooltipProps {
  /** What it says. While this is null, there is no tooltip. */
  content: ReactNode;
  /**
   * What screen readers hear of it, where the text of `content` reads badly
   * run together, as the lines of a list do. Defaults to that text.
   */
  description?: string;
  /**
   * Draws the element that it is about, which takes `anchorProps` and has no
   * `title`. If that element is swapped for another, give the tooltip another `key`.
   */
  children: (anchorProps: TooltipAnchorProps) => ReactNode;
}

export function Tooltip({ content, description, children }: TooltipProps) {
  const id = useId();
  const descriptionId = useId();
  const bubbleRef = useRef<HTMLDivElement>(null);
  const hasContent = content !== null;
  const { anchor, handlers, bubbleHandlers, dismiss } = useTooltipAnchor(hasContent, bubbleRef);
  const describedBy = description === undefined ? id : descriptionId;
  return (
    <>
      {children({ 'aria-describedby': hasContent ? describedBy : undefined, ...handlers })}
      {hasContent && (
        <TooltipBubble id={id} bubbleRef={bubbleRef} anchor={anchor} onDismiss={dismiss} handlers={bubbleHandlers}>
          {content}
        </TooltipBubble>
      )}
      {/* Hidden, as it is for screen readers alone, which still read a hidden element that describes another. */}
      {hasContent && description !== undefined && (
        <span id={descriptionId} hidden>
          {description}
        </span>
      )}
    </>
  );
}

/** What the tooltip itself listens for. */
interface TooltipBubbleHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onClick: () => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
}

/** Whether `element` holds what the focus has gone to. */
const holdsFocus = (element: Element | null, { relatedTarget }: FocusEvent) =>
  relatedTarget instanceof Node && element !== null && element.contains(relatedTarget);

/**
 * When a tooltip shows.
 *
 * @param hasContent Whether it has anything to say.
 * @param bubbleRef The tooltip, which can have the focus too (see `useBubbleFocus`).
 */
function useTooltipAnchor(
  hasContent: boolean,
  bubbleRef: RefObject<HTMLElement | null>,
): {
  /** The element that it is about, while it shows; otherwise null. */
  anchor: HTMLElement | null;
  /** What that element listens for. */
  handlers: Omit<TooltipAnchorProps, 'aria-describedby'>;
  /** What the tooltip listens for. */
  bubbleHandlers: TooltipBubbleHandlers;
  /** Put it away until the pointer or the focus comes back. It is always the same function. */
  dismiss: () => void;
} {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  /** The wait before it shows. */
  const timerRef = useRef<number | undefined>(undefined);
  /** Whether it was dismissed, and the pointer and the focus haven't left since. */
  const dismissedRef = useRef(false);
  const { leave, stay } = useLeaveGrace(() => setAnchor(null));

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const close = useCallback(() => {
    window.clearTimeout(timerRef.current);
    stay();
    setAnchor(null);
  }, [stay]);
  const dismiss = useCallback(() => {
    dismissedRef.current = true;
    close();
  }, [close]);

  function openSoon(element: HTMLElement) {
    window.clearTimeout(timerRef.current);
    if (!dismissedRef.current) timerRef.current = window.setTimeout(() => setAnchor(element), TOOLTIP_DELAY_MS);
  }

  const handlers: Omit<TooltipAnchorProps, 'aria-describedby'> = {
    // Each move starts the wait again, so that it shows only to a pointer that has come to rest.
    onPointerMove: ({ pointerType, target, currentTarget }) => {
      if (pointerType === 'touch') return;
      const titled = (target as Element).closest('[title]');
      if (titled && currentTarget.contains(titled)) close();
      else if (anchor) stay();
      else if (hasContent) openSoon(currentTarget);
    },
    onPointerLeave: () => {
      dismissedRef.current = false;
      if (anchor) {
        window.clearTimeout(timerRef.current);
        leave();
      } else close();
    },
    onPointerDown: dismiss,
    onFocus: ({ currentTarget }) => {
      // A press leaves the focus on what it pressed too.
      if (hasContent && currentTarget.matches(':focus-visible')) openSoon(currentTarget);
    },
    onBlur: (e) => {
      // As a press on its scrollbar takes it there.
      if (holdsFocus(bubbleRef.current, e)) return;
      dismissedRef.current = false;
      close();
    },
  };
  const bubbleHandlers: TooltipBubbleHandlers = {
    onPointerEnter: stay,
    onPointerLeave: leave,
    onClick: close,
    onBlur: (e) => {
      if (!holdsFocus(bubbleRef.current, e) && !holdsFocus(anchor, e)) close();
    },
  };
  return { anchor, handlers, bubbleHandlers, dismiss };
}

interface TooltipBubbleProps {
  id: string;
  bubbleRef: RefObject<HTMLDivElement | null>;
  /** What to place it beside, while it shows; otherwise null. */
  anchor: HTMLElement | null;
  /** Called on Esc. It must stay the same function while the bubble shows. */
  onDismiss: () => void;
  /** What it listens for. */
  handlers: TooltipBubbleHandlers;
  children: ReactNode;
}

/** The bubble, which is there while it is closed too, as a hidden element can still describe another. */
function TooltipBubble({ id, bubbleRef, anchor, onDismiss, handlers, children }: TooltipBubbleProps) {
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  const open = anchor !== null;
  useMenuPlacement(open, bubbleRef, anchorRef, 'centre', { follow: true });
  // Before the effect below, so that the focus is given back before the tooltip hides.
  const focusProps = useBubbleFocus(bubbleRef, open);

  // `useMenuPlacement` opens it, and leaves closing it to its caller.
  useLayoutEffect(() => {
    const element = bubbleRef.current;
    if (open) return () => element?.hidePopover();
  }, [open, bubbleRef]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Cancelled, and kept from everything else, so that a dialog that it is in stays open.
      e.preventDefault();
      e.stopPropagation();
      onDismiss();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [open, onDismiss]);

  return (
    <div
      ref={bubbleRef}
      id={id}
      popover="manual"
      role="tooltip"
      {...handlers}
      {...focusProps}
      className={`${bubble} max-w-[min(30rem,calc(100vw-1rem))]`}
    >
      {children}
    </div>
  );
}
