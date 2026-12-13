/**
 * The agenda's sessions as sections that can be linked to, as the list of
 * them beside the agenda does (see `AgendaContents`).
 */

/**
 * The prefix of the element IDs of the agenda's sessions, which are also URL
 * fragments: `#agenda/…` opens the Agenda tab at that session (see
 * `tabOfFragment`).
 */
export const AGENDA_SECTION_ID_PREFIX = 'agenda/';

/** The element ID of a session's header. */
export function sessionSectionId(sessionId: string): string {
  return `${AGENDA_SECTION_ID_PREFIX}${sessionId}`;
}
