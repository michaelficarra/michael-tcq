/**
 * A field for 1 line of text, which wraps and grows with its content instead
 * of scrolling sideways, so that a long poll topic, option label, or queue
 * topic can be read in full. That matters most when a chair is reviewing a
 * participant's poll request before approving it, or on a phone, which has
 * little width. Line breaks aren't part of the text: Enter submits the form
 * the field is in, as it does from an `<input>`, and pasted ones become spaces.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type RefCallback,
  type TextareaHTMLAttributes,
} from 'react';

interface AutoGrowTextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  /** How many lines tall it is to begin with. */
  rows?: number;
  /** Whether something limits its height, so that longer text scrolls inside it. */
  scrolls?: boolean;
  /** Called with the field as it mounts. What it returns is called before the field goes. */
  ref?: RefCallback<HTMLTextAreaElement>;
}

/**
 * The legacy `keyCode` of any key press that an input method is using. Safari
 * reports the Enter that confirms composed text, such as Japanese, only after
 * the composition has ended, with `isComposing` false, so this alone tells it
 * from an Enter that should submit.
 */
const KEY_IN_COMPOSITION = 229;

/** Make the field as tall as its text. */
function fitHeight(field: HTMLTextAreaElement): void {
  field.style.height = 'auto';
  // It is 0 while the field isn't displayed, and in jsdom; leave the browser's
  // default height then. `scrollHeight` excludes the borders, but the height
  // is set on a border-box element, so add them back.
  if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
}

export function AutoGrowTextarea({
  value,
  onChange,
  rows = 1,
  scrolls = false,
  ref,
  className = '',
  ...rest
}: AutoGrowTextareaProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const setField = useCallback(
    (field: HTMLTextAreaElement) => {
      fieldRef.current = field;
      const cleanUp = ref?.(field);
      return () => {
        if (cleanUp) cleanUp();
        fieldRef.current = null;
      };
    },
    [ref],
  );

  useLayoutEffect(() => {
    if (fieldRef.current) fitHeight(fieldRef.current);
  }, [value]);

  // The text also wraps differently as the width changes, which it does from
  // nothing when a dialog that the field is in opens.
  useEffect(() => {
    const field = fieldRef.current;
    if (!field || typeof ResizeObserver === 'undefined') return;
    let width = field.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (field.offsetWidth === width) return;
      width = field.offsetWidth;
      fitHeight(field);
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, []);

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === KEY_IN_COMPOSITION) return;
    e.preventDefault();
    // Through its button, as in a single-line field, so that the button says
    // why if it can't be.
    e.currentTarget.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  }

  return (
    <textarea
      ref={setField}
      rows={rows}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={handleKeyDown}
      className={`resize-none ${scrolls ? 'overflow-y-auto' : 'overflow-hidden'} ${className}`}
      {...rest}
    />
  );
}
