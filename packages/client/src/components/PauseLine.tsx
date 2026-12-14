import { TimeAndDay } from './ClockTime.js';
import { PauseIcon } from './icons.js';

/**
 * The row of the Agenda tab's list that shows where a paused meeting stopped:
 * a line across the list, between what has finished and what is to come,
 * saying since when (`since`, an ISO timestamp). The tab opens at it, as it
 * does at the current item, whose marker class it shares (see AgendaPanel).
 */
export function PauseLine({ since }: { since: string }) {
  const rule = <span aria-hidden="true" className="flex-1 border-t border-teal-600/50 dark:border-teal-400/50" />;
  return (
    <li
      className="tcq-agenda-current-item my-3 flex items-center gap-3 px-2 text-sm font-semibold text-teal-800
                 dark:text-teal-300"
    >
      {rule}
      <PauseIcon className="size-3" />
      <span>
        Paused since <TimeAndDay iso={since} />
      </span>
      {rule}
    </li>
  );
}
