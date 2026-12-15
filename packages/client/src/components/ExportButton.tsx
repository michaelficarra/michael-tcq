/**
 * The small outlined Export button that saves a tab's content to a file:
 * the Log's minutes and the Agenda. One component, so the two tabs offer
 * export the same way. Hidden in presentation mode, and on paper.
 */

import { ActionButton } from './ui/ActionButton.js';

export function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <ActionButton onClick={onClick} look="neutral" size="small" className="shrink-0 presentation-hidden">
      Export
    </ActionButton>
  );
}
