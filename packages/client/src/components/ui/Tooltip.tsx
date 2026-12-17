/**
 * A tooltip that holds more than text, such as names with their premium marks.
 * For text alone, use a `title`, which the browser draws.
 *
 * It behaves as a `title` does: it shows once the pointer has rested on what it
 * is about, goes when the pointer leaves or presses, gives way to the `title` of
 * anything inside that, and describes it to screen readers, whether or not it is
 * showing. It also shows for keyboard focus, and goes on Esc.
 *
 * The pointer goes straight through it. A bubble that held the pointer would
 * stay over whatever it covers, such as the next of a list of options, and take
 * the press of somebody on their way there.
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
} from 'react';
import { useMenuPlacement } from '../../hooks/useMenuPlacement.js';
import { bubble } from './bubbleStyles.js';

/** How long the pointer rests, or the focus stays, before the tooltip shows, in ms. About as long as browsers wait. */
export const TOOLTIP_DELAY_MS = 500;

/** What the element that a tooltip is about needs. */
interface TooltipAnchorProps {
  'aria-describedby': string | undefined;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onPointerDown: () => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

interface TooltipProps {
  /** What it says. While this is null, there is no tooltip. */
  content: ReactNode;
  /**
   * Draws the element that it is about, which takes `anchorProps` and has no
   * `title`. If that element is swapped for another, give the tooltip another `key`.
   */
  children: (anchorProps: TooltipAnchorProps) => ReactNode;
}

export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const hasContent = content !== null;
  const { anchor, handlers, dismiss } = useTooltipAnchor(hasContent);
  return (
    <>
      {children({ 'aria-describedby': hasContent ? id : undefined, ...handlers })}
      {hasContent && (
        <TooltipBubble id={id} anchor={anchor} onDismiss={dismiss}>
          {content}
        </TooltipBubble>
      )}
    </>
  );
}

/**
 * When a tooltip shows.
 *
 * @param hasContent Whether it has anything to say.
 */
function useTooltipAnchor(hasContent: boolean): {
  /** The element that it is about, while it shows; otherwise null. */
  anchor: HTMLElement | null;
  /** What that element listens for. */
  handlers: Omit<TooltipAnchorProps, 'aria-describedby'>;
  /** Put it away until the pointer or the focus comes back. It is always the same function. */
  dismiss: () => void;
} {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  /** Whether it was dismissed, and the pointer and the focus haven't left since. */
  const dismissedRef = useRef(false);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const close = useCallback(() => {
    window.clearTimeout(timerRef.current);
    setAnchor(null);
  }, []);
  const dismiss = useCallback(() => {
    dismissedRef.current = true;
    close();
  }, [close]);

  function openSoon(element: HTMLElement) {
    window.clearTimeout(timerRef.current);
    if (!dismissedRef.current) timerRef.current = window.setTimeout(() => setAnchor(element), TOOLTIP_DELAY_MS);
  }
  function leave() {
    dismissedRef.current = false;
    close();
  }

  const handlers: Omit<TooltipAnchorProps, 'aria-describedby'> = {
    // Each move starts the wait again, so that it shows only to a pointer that has come to rest.
    onPointerMove: ({ pointerType, target, currentTarget }) => {
      if (pointerType === 'touch') return;
      const titled = (target as Element).closest('[title]');
      if (titled && currentTarget.contains(titled)) close();
      else if (hasContent && !anchor) openSoon(currentTarget);
    },
    onPointerLeave: leave,
    onPointerDown: dismiss,
    onFocus: ({ currentTarget }) => {
      // A press leaves the focus on what it pressed too.
      if (hasContent && currentTarget.matches(':focus-visible')) openSoon(currentTarget);
    },
    onBlur: leave,
  };
  return { anchor, handlers, dismiss };
}

interface TooltipBubbleProps {
  id: string;
  /** What to place it beside, while it shows; otherwise null. */
  anchor: HTMLElement | null;
  /** Called on Esc. It must stay the same function while the bubble shows. */
  onDismiss: () => void;
  children: ReactNode;
}

/** The bubble, which is there while it is closed too, as a hidden element can still describe another. */
function TooltipBubble({ id, anchor, onDismiss, children }: TooltipBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  const open = anchor !== null;
  useMenuPlacement(open, bubbleRef, anchorRef, 'centre', { follow: true, mayCoverAnchor: true });

  // `useMenuPlacement` opens it, and leaves closing it to its caller.
  useLayoutEffect(() => {
    const element = bubbleRef.current;
    if (open) return () => element?.hidePopover();
  }, [open]);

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
      className={`${bubble} pointer-events-none max-w-[min(30rem,calc(100vw-1rem))]`}
    >
      {children}
    </div>
  );
}
