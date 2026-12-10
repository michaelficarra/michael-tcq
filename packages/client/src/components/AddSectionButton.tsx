import { PlusIcon } from './icons.js';

/**
 * The look of the agenda's quiet "+ …" buttons, which add something where
 * it will appear: "+ Prologue" and "+ Epilogue" here, and "+ Session" on an
 * empty agenda (`AgendaAddBar`).
 */
export const ADD_LINK_CLASSES =
  'inline-flex items-center gap-1 text-sm font-medium text-teal-700 dark:text-teal-400 ' +
  'hover:text-teal-800 dark:hover:text-teal-300 hover:underline cursor-pointer';

/**
 * "+ Prologue" / "+ Epilogue": opens the editor for an agenda section that
 * is unset. Each sits where its section appears, the prologue's above the
 * agenda and the epilogue's below it.
 */
export function AddSectionButton({ kind, onClick }: { kind: 'prologue' | 'epilogue'; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Add ${kind}`} className={ADD_LINK_CLASSES}>
      <PlusIcon className="w-4 h-4" />
      {kind === 'prologue' ? 'Prologue' : 'Epilogue'}
    </button>
  );
}
