/**
 * A contents list (see `ContentsList`) for a window without room for one beside
 * the document: a button, and the dialog that it opens with the list in it. On
 * phones the dialog is a sheet along the bottom of the screen (see `.tcq-sheet`
 * in index.css), which a swipe down on its top closes too.
 *
 * Following a link closes it, and leaves the reader at the section, as
 * following one in the list beside the document does.
 */

import { useState, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { headingButton, textButton } from '../lib/buttonStyles.js';
import { Dialog } from './Dialog.js';
import { ListIcon } from './icons.js';
import { SheetHandle } from './SheetHandle.js';

/** `children` is the list, a `ContentsList` with `inSheet`. It is rendered only while the dialog is open. */
export function ContentsSheet({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const swipe = useSheetSwipe({ direction: 'down', onSwipe: close, follow: (header) => header.closest('dialog') });

  // A modal that nobody could see would still hold the rest of the page.
  // Adjusted while rendering.
  const hidden = useTabHidden();
  if (hidden && open) close();

  function handleClick(e: MouseEvent) {
    if (!(e.target as Element).closest('a')) return;
    // As in `tabLinkClick`, a modified click opens the link somewhere else.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // The browser follows the link once this returns, which includes moving the
    // focus to the section. It can't while the dialog is open, as the rest of
    // the page is inert, and closing the dialog moves the focus to the button.
    // So the dialog has to have closed by then.
    flushSync(close);
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={headingButton}>
        <ListIcon className="mr-1 inline-block size-3 align-[-0.125em]" />
        Contents
      </button>
      <Dialog
        open={open}
        onClose={close}
        label="Contents"
        size="md"
        padding=""
        className="tcq-sheet flex-col open:flex"
      >
        <div onClick={handleClick} className="flex min-h-0 flex-col">
          {/* The sheet's top, which a swipe down lowers on phones. */}
          <div {...swipe} className="shrink-0 px-4 pt-2 pb-1 max-sm:touch-none max-sm:select-none sm:pt-4">
            <SheetHandle className="mb-3 sm:hidden" />
            <div className="flex items-baseline justify-between gap-4">
              <h2
                {...dialogTitleFocus}
                className="text-lg font-semibold text-stone-800 outline-none dark:text-stone-200"
              >
                Contents
              </h2>
              {/* The padding, which the margins make up for, gives a finger more to press. */}
              <button type="button" onClick={close} className={`-my-3 -mr-3 p-3 ${textButton}`}>
                Close
              </button>
            </div>
          </div>
          {children}
        </div>
      </Dialog>
    </>
  );
}
