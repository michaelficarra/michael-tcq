/**
 * Every button in the app. It looks like what it is for, its `look`, at the
 * size of where it is, its `size` (see buttonStyles.ts). The client's lint rules
 * refuse a plain `<button>` elsewhere.
 *
 * Its action can't always be taken. While it can't, the button is greyed out,
 * and pressing it says why, in a bubble (see `useReasonHint`). The reason is its
 * tooltip too. A `<button disabled>` takes neither clicks nor focus, so there
 * would be no telling why. This one is marked with `aria-disabled` instead, and
 * ignores its presses itself. That also keeps the keyboard focus on a button
 * that can't be used for a moment after it is pressed. A `custom` look says how
 * it is drawn then with the `aria-disabled:` and `not-aria-disabled:` variants.
 */

import type { ComponentProps, MouseEvent } from 'react';
import { useReasonHint } from '../../hooks/useReasonHint.js';
import type { Unavailable } from '../../lib/unavailable.js';
import { buttonClasses, type ButtonStyle } from './buttonStyles.js';

export type ActionButtonProps = Omit<ComponentProps<'button'>, 'disabled' | 'aria-disabled'> &
  ButtonStyle & {
    /** Why the button can't be used at the moment; it can while this is undefined. */
    unavailable?: Unavailable;
  };

export function ActionButton({
  look,
  size,
  className = '',
  unavailable,
  onClick,
  title,
  type = 'button',
  ...props
}: ActionButtonProps) {
  const { explain, hint } = useReasonHint(unavailable);

  function handleBlockedClick(e: MouseEvent<HTMLButtonElement>) {
    // Keeps a submit button from submitting its form. Pressing Enter in one of
    // the form's fields clicks the button too, so that is answered as well.
    e.preventDefault();
    // `detail` counts the clicks made in quick succession. The later ones of a
    // double click say nothing: either the first has said it already, or the
    // first is what made the button unavailable.
    if (e.detail <= 1) explain(e.currentTarget);
  }

  const blocked = unavailable !== undefined;
  return (
    <>
      <button
        {...props}
        type={type}
        className={`${buttonClasses(look, size)} ${className}`}
        aria-disabled={blocked}
        title={typeof unavailable === 'string' ? unavailable : title}
        onClick={blocked ? handleBlockedClick : onClick}
      />
      {hint}
    </>
  );
}
