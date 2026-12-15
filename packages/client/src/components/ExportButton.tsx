/**
 * The small outlined Export button that saves a tab's content to a file:
 * the Log's minutes and the Agenda. One component, so the two tabs offer
 * export the same way. Hidden in presentation mode, and on paper.
 */

import { headingButton } from '../lib/buttonStyles.js';

export function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={headingButton}>
      Export
    </button>
  );
}
