// The home page: what it shows of everybody's meetings, and of the server to
// admins, and what it should. As `page.mjs` and `shows.mjs` are for a meeting's
// own page, `readHome` reads it, and the rest works out what it should say.

/* global document, location */

import { Matching, concluded, currentItem, isChair, started } from '../room.mjs';
import { anyOf, formatted, line } from './shows.mjs';

/** Runs in the login page, at a meeting's link, and gives what it says of the meeting. */
export function readLogin() {
  const live = document.querySelector('main')?.textContent.match(/Live\D*(\d+)/)?.[1];
  return { heading: document.querySelector('h1')?.textContent, live: live && Number(live) };
}

/** The home page's lists of somebody's meetings, by their headings, in the order that they are shown. */
const LISTS = { 'in-progress': 'In progress', 'not-started': 'Coming up', concluded: 'Concluded' };

/** Runs in the page. It can use nothing from outside itself. */
export function readHome() {
  const text = (element) => element?.innerText.replace(/\s+/g, ' ').trim();
  const headed = (title) => [...document.querySelectorAll('h2')].find((h2) => h2.textContent === title)?.parentElement;
  const isAdminTab = document.querySelector('[role=tab][aria-selected=true]')?.textContent === 'Admin';
  return {
    tabs: [...document.querySelectorAll('[role=tab]')].map(text),
    address: location.pathname,
    // Each list is a section, labelled by its heading, as the Help tab’s parts are too, but only a list links to meetings.
    lists: [...document.querySelectorAll('section[aria-labelledby]:has(a[href^="/meeting/"])')].map((section) => ({
      // Its words, rather than the capitals that it is drawn in.
      heading: document.getElementById(section.getAttribute('aria-labelledby'))?.textContent,
      meetings: [...section.querySelectorAll('li')].map(text),
    })),
    admin: isAdminTab
      ? {
          meetings: [...(headed('Active meetings')?.querySelectorAll('tbody tr') ?? [])].map(text),
          premium: [...document.querySelectorAll('ul[aria-label="Premium users"] button')].map((button) =>
            button.ariaLabel.replace(/^Remove /, ''),
          ),
        }
      : undefined,
  };
}

/** How long ago something was, which isn't checked. */
const AGO = { ways: ['(how long ago)'], pattern: '(?:\\d+[smhd]ago|justnow)' };

/** What somebody is to a meeting, as its tag says. */
function roleIn(meeting, key) {
  if (isChair(meeting, key)) return 'chair';
  return meeting.agenda.some(({ presenterIds }) => presenterIds?.includes(key)) ? 'presenter' : undefined;
}

/**
 * The meetings that `key` should be offered, with the most recently active first,
 * as `GET /api/my-meetings` gives them. `meetings` are all of the server's, each
 * with how many `connections` it has.
 */
export function meetingsOf(key, meetings) {
  return meetings
    .filter(({ meeting }) => meeting.deletedAt === undefined)
    .filter(({ meeting }) => meeting.participantIds.includes(key) || key in meeting.users)
    .sort((a, b) => b.meeting.operational.lastActivityTime.localeCompare(a.meeting.operational.lastActivityTime))
    .map(({ meeting, connections }) => ({
      id: meeting.id,
      title: meeting.title,
      lastActivity: meeting.operational.lastActivityTime,
      currentConnections: connections,
      status: statusOf(meeting),
      currentAgendaItemName: currentItem(meeting)?.name,
      role: roleIn(meeting, key),
    }));
}

/** How far along a meeting is: those in progress "have started and haven't concluded, including those that are paused." */
function statusOf(meeting) {
  if (!started(meeting)) return 'not-started';
  return concluded(meeting) ? 'concluded' : 'in-progress';
}

const TAGS = { chair: 'Chair', presenter: 'Presenter' };

/**
 * What the home page should show to `person`, on a computer in `zone`: their
 * meetings in "3 lists, by how far along the meeting is", leaving out any list
 * that has none. "Within each list, live meetings come first, and meetings are
 * otherwise ordered most-recently-active first."
 */
export function homeShows(person, meetings, zone) {
  const own = meetingsOf(person.key, meetings);
  const isLive = (one) => one.currentConnections > 0 && one.status !== 'concluded';
  const rowOf = (one) => {
    const { id, title, role, currentConnections, currentAgendaItemName } = one;
    if (!isLive(one)) return line(title, TAGS[role], title !== id && id, AGO, 'Rejoin');
    return line(
      title,
      TAGS[role],
      `Live · ${currentConnections} connected`,
      currentAgendaItemName !== undefined && ['Now:', formatted(currentAgendaItemName, zone)],
      'Rejoin',
    );
  };
  return Object.entries(LISTS).flatMap(([status, heading]) => {
    const listed = own.filter((one) => one.status === status);
    if (listed.length === 0) return [];
    const ordered = [...listed.filter(isLive), ...listed.filter((one) => !isLive(one))];
    return [{ heading, meetings: ordered.map(rowOf) }];
  });
}

/** What the Admin tab should show. `premium` is who has it, by key, and `keyByReference` reads how it names them. */
export function adminShows(meetings, premium, keyByReference) {
  return {
    meetings: new Matching(
      `${meetings.length} meetings`,
      (rows) =>
        rows?.length === meetings.length &&
        meetings.every(({ meeting, connections }) => {
          const row = line(
            meeting.id,
            AGO,
            connections > 0 ? `now (${connections})` : anyOf('never', '') && AGO,
            AGO,
            String(meeting.participantIds.length),
            meeting.deletedAt === undefined ? 'Delete' : 'Restore',
          );
          return rows.some((said) => row.test(said));
        }),
    ),
    premium: new Matching(
      [...premium].sort().join(', ') || 'nobody',
      (references) => references?.map(keyByReference).sort().join() === [...premium].sort().join(),
    ),
  };
}
