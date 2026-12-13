/**
 * On phones, the way from a queue entry to the sheet that its topic is written
 * in (see `TopicSheet`). The entry's row, or the now card once it has been
 * called, decides whether its editor is open, as it does on wider screens (see
 * `useTopicEditing`), but hands the editor over rather than drawing it. The
 * reason for a point of order is written in the same sheet, whose editor
 * `PointsOfOrderProvider` hands over.
 */

import { createContext, useContext } from 'react';
import type { UserKey } from '@tcq/shared';
import type { TopicEditorEntry } from '../components/TopicEditor.js';

/** An open editor, as the row or card that it belongs to hands it over. */
export interface SheetedEditor {
  /**
   * Which opening of the editor this is, and where. One that takes over from
   * another, as when the entry is called, starts from the draft that the other
   * left (see `TopicDraftsContext`).
   */
  opening: string;
  /** The entry, or the turn it became once it was called, or the point of order. */
  entry: TopicEditorEntry & { userId: UserKey };
  /** Whether the entry has been called. */
  called: boolean;
  /**
   * Whether it is on a tab that isn't showing. An open modal would be out of
   * place over another tab, so the sheet waits for the tab to come back.
   */
  hidden: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

/** Hands an editor to the sheet, and returns a function that takes it back. */
export type HandToSheet = (editor: SheetedEditor) => () => void;

/** Null where there is no sheet, as on wider screens, where each editor is drawn in place. */
export const TopicSheetContext = createContext<HandToSheet | null>(null);

export function useTopicSheet(): HandToSheet | null {
  return useContext(TopicSheetContext);
}
