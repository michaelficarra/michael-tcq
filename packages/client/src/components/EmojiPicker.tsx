/**
 * Emoji picker with search, categories, and skin tones: a React wrapper
 * around emoji-picker-element's `<emoji-picker>` custom element.
 *
 * The picker reads its data, which covers every Emoji version through the
 * latest, from a copy bundled with the client rather than from a CDN, and
 * caches it in IndexedDB. It hides any emoji the browser can't render, so
 * the newest emoji appear only where the platform's fonts can draw them.
 */

import { useEffect, useEffectEvent, useRef } from 'react';
import { Picker } from 'emoji-picker-element';
import emojiDataUrl from 'emoji-picker-element-data/en/emojibase/data.json?url';

/** The picker's height in CSS pixels, exported so that callers can position it within the viewport. */
export const EMOJI_PICKER_HEIGHT = 400;

interface EmojiPickerProps {
  /** Called with the chosen emoji, including any skin tone. */
  onSelect: (emoji: string) => void;
}

/** Renders the picker and focuses its search field. */
export function EmojiPicker({ onSelect }: EmojiPickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const select = useEffectEvent(onSelect);

  useEffect(() => {
    const picker = new Picker({ dataSource: emojiDataUrl });
    // Left to itself, the element follows the OS colour scheme. Match
    // TCQ's own theme instead, which the Preferences modal can override.
    picker.classList.add(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    picker.style.height = `${EMOJI_PICKER_HEIGHT}px`;
    picker.addEventListener('emoji-click', (event) => {
      // Only custom emoji lack `unicode`, and this picker has none.
      if (event.detail.unicode) select(event.detail.unicode);
    });
    containerRef.current!.append(picker);
    // A hidden element can't take focus, and a caller may show the picker's
    // container, such as a popover, in an effect that runs after this one.
    // Waiting a frame lets that happen first.
    const frame = requestAnimationFrame(() => {
      picker.shadowRoot!.querySelector<HTMLInputElement>('input[type="search"]')!.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      picker.remove();
    };
  }, []);

  return <div ref={containerRef} />;
}
