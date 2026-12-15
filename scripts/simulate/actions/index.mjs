// The catalogue of everything that people do in a simulated meeting.
//
// Each action has:
//  - `name`, as the action log and the reports call it;
//  - `role`, if only those with it can do it: a `'chair'` or an `'admin'`;
//  - `timesPerMeeting`, how often it happens in a real meeting, and, for what
//    chairs do to prepare one, `timesBeforehand`;
//  - `fuel`, how much of it the action uses up;
//  - `paced`, if it happens when it's due rather than by being drawn;
//  - `isAlone`, if it only looks at how things are, so it has nothing to race;
//  - `isRaced`, if it can be in a race though it happens on a page alone;
//  - `choose(context)`, which decides the details from what is on the person's
//    screen, or returns null if it offers no way to do it;
//  - `api(context, params)`, which does what was chosen through the API;
//  - `prepare(context, params)`, which, once it's certain to be done, gives the
//    details that take some preparation, in place of `params`;
//  - `sends(params)`, what a page should send in doing it, if that isn't the
//    same as the API driver does;
//  - `isPossible(meeting)`, if it has a key that does nothing while the meeting
//    has nothing for it to do; and
//  - `formRoute`, if only 1 of its ways of being done in a browser has something
//    to fill in, for whoever is to be caught half-way through it.
//
// Its ways of being done in a browser are in `BROWSER_ROUTES`, below, by the
// name under which it's exported. Every action needs both drivers, so one
// without an entry there is a mistake. What no page offers a way to do is
// `'absent'`: the observers check what each page does offer. What happens on a
// page alone, which no API client could do, is in `views.mjs`, with `isPageOnly`.

import * as admins from './admins.mjs';
import * as agenda from './agenda.mjs';
import * as forbidden from './forbidden.mjs';
import * as home from './homeRoutes.mjs';
import * as imports from './imports.mjs';
import * as meeting from './meeting.mjs';
import * as points from './points.mjs';
import * as polls from './polls.mjs';
import * as queue from './queue.mjs';
import * as routes from './routes.mjs';
import * as views from './views.mjs';
import * as writing from './writing.mjs';
import { isChair } from '../room.mjs';

const BROWSER_ROUTES = {
  newTopic: routes.enterQueue,
  reply: routes.enterQueue,
  question: routes.enterQueue,
  finishWriting: routes.finishWriting,
  postStatement: routes.composeStatement,
  postSaved: routes.postSaved,
  support: routes.supportEntry,
  editOwn: routes.editEntry,
  editAny: routes.editEntry,
  // Whoever is called while they are still writing finishes it, in the card. Otherwise, the card offers no way to.
  editTurn: 'absent',
  deleteOwn: routes.deleteEntry,
  deleteAny: routes.deleteEntry,
  deferOwn: routes.moveEntry,
  moveAny: routes.moveEntry,
  changeType: routes.retypeEntry,
  closeQueue: routes.toggleQueue,
  restoreQueue: routes.restoreQueue,
  restoreLeftBehind: routes.restoreFromLog,
  nextSpeaker: routes.callNext,
  undoNextSpeaker: routes.undoNext,

  raisePoint: routes.raisePoint,
  editPoint: routes.editPoint,
  withdrawPoint: routes.takeDownPoint,
  dealWithPoint: routes.takeDownPoint,
  supportPoint: routes.supportPoint,

  vote: routes.voteInPoll,
  startPoll: routes.createPoll,
  stopPoll: routes.endPoll,
  requestPoll: routes.askForPoll,
  withdrawRequest: routes.withdraw,
  approveRequest: routes.approve,
  dismissRequest: routes.dismiss,

  addItem: routes.createItem,
  addSession: routes.createSession,
  editItem: routes.changeItem,
  editSession: routes.changeSession,
  moveEntry: routes.placeEntry,
  deleteItem: routes.deleteFromAgenda,
  deleteSession: routes.deleteFromAgenda,
  writePrologue: routes.writeSection('prologue'),
  writeEpilogue: routes.writeSection('epilogue'),
  nextAgendaItem: routes.advance,
  writeUnsupported: routes.concludeUnsupported,
  editConclusion: routes.correctConclusion,
  editSavedQueue: routes.writeSavedQueue,
  importFromUrl: routes.importUrl,
  importFromFile: routes.importFile,

  rename: routes.renameMeeting,
  readTab: routes.turnToTab,
  addChair: routes.appointChair,
  removeChair: routes.dropChair,
  seeOwnMeetings: home.seeMeetings,
  signInAgain: home.signInAgain,

  appointAnyone: routes.appointChair,
  dismissAnyone: routes.dropChair,
  grantPremium: home.addPremium,
  revokePremium: home.removePremium,
  watchDashboard: home.seeDashboard,
  trespass: 'absent',
  openTooMany: 'absent',

  // These are done to the connection rather than to the page.
  leave: 'connection',
  loseConnection: 'connection',
  useSeveralTabs: 'connection',
  ...Object.fromEntries(Object.keys(forbidden).map((name) => [name, 'absent'])),
};

export const ACTIONS = Object.entries({
  ...meeting,
  ...agenda,
  ...queue,
  ...writing,
  ...points,
  ...polls,
  ...imports,
  ...admins,
  ...forbidden,
  ...views,
})
  .filter(([, action]) => action.fuel !== undefined)
  .map(([key, action]) => {
    const browser = BROWSER_ROUTES[key] ?? action.browser;
    if (!browser || !(action.api || action.isPageOnly))
      throw new Error(`“${action.name}” needs both an API driver and a browser one`);
    // In place, as actions are also used by their own names.
    return Object.assign(action, { browser });
  });
/** Whether `person` may do an action, going by the meeting as they see it. */
export const isFor = ({ role }, person, meeting) =>
  role === undefined || (role === 'admin' ? person.admin === true : isChair(meeting, person.key));

export { admins, agenda, forbidden, imports, meeting, points, polls, queue, views, writing };
