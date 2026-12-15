# Meeting simulation

Simulates whole TCQ meetings, with people who behave much as they do in real ones, and reports anything that anybody in them finds wrong. Everything left to chance comes from a seed, so the same seed gives the same meeting.

Tests check one behaviour at a time. Here, features meet: somebody's entry is called as they edit it, a chair's rights go while their import waits, the server is redeployed in the middle of a poll. What participants mostly watch for is what a human tester would: that an action did its job, **and changed nothing else**.

```sh
npm run simulate -- --seed=48213 --fuel=5000 --api-participants=40 --browser-participants=1
```

| Argument                 | Meaning                                                                          | Default                     |
| ------------------------ | -------------------------------------------------------------------------------- | --------------------------- |
| `--seed`                 | Everything that is left to chance                                                | A random one, printed first |
| `--fuel`                 | How much happens before the meeting ends; 0 for one that goes on until it's told | 5000, or about 3 days       |
| `--api-participants`     | People who use the API, at least 2                                               | 40                          |
| `--browser-participants` | People who use the real app, in headless Chromium                                | 1                           |
| `--replay`               | Repeat an action log, in place of all of the above                               | None                        |

Ctrl+C ends the meeting as it would end by itself, with the final checks. A 2nd one stops it at once.

| Exit code | Meaning                                                                           |
| --------- | --------------------------------------------------------------------------------- |
| 0         | The meeting ended, and nobody noticed anything wrong                              |
| 1         | The meeting ended, and somebody did                                               |
| 2         | It had to stop early, because of bad arguments or because the meeting can't go on |

A meeting that stops early still lists what had been noticed by then, and a server that stops by itself is listed as a problem too.

It needs no server running: it starts its own, with a simulated clock, simulated sign-in providers, and an agenda site of its own. Nothing leaves the computer. `npm run simulate` builds the client first, as the browsers use the built app.

## When it finds something

It prints what somebody noticed, with 2 ways to come to it again, and carries on. `again` starts from the seed, and works on any computer with the same commit. `replay` repeats the action log, which is in `.data/simulations/<seed>/` with everything else:

| File            | What it has                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------- |
| `actions.jsonl` | Everything that anybody did, in order: what they saw, the steps they took, and what was sent |
| `server.jsonl`  | The server's own log, each line marked with the action (`n`) it belongs to                   |
| `documents/`    | Each agenda document as it was served or imported                                            |
| `problem-<n>/`  | What was expected, what there was instead, the page, and the server's latest log lines       |

To find the shortest way to cause a problem, replay the log, delete lines that look unrelated, and replay it again for as long as the problem is still there:

```sh
npm run simulate -- --replay=.data/simulations/48213/actions.jsonl
```

A replay does what the lines say, at the same times, and chooses nothing afresh, so deleting a line changes nothing about the others. A line about something that is no longer there, because the line that made it is gone, is skipped and listed.

To see whether a problem needs a page, change the person's `client` in the 1st line between `api` and `browser`. Everybody then does the same things at the same times, through the other client, except for what only a page can do, or doesn't offer, which is skipped. A seed can't answer this, as people with a browser are interrupted, and take time over what they do, so the same seed gives another meeting without one.

A report is either a mistake in TCQ or a mistake in what the simulation expects. The PRD decides which. Don't loosen an expectation unless the PRD says that what happened is right.

## How it works

The server runs in a process of its own, as in production apart from what `serverPreload.mjs` patches from outside: the clock, the rate limits (which are off), the requests to providers and agenda sites, the store, and the **gate**, where everything that reaches the server waits. `engine.mjs` lets 1 thing through the gate at a time, waits until nothing is moving, and compares everything before and after. So each change belongs to whatever caused it, and anything left over is a side effect. Two people's actions can meet in any order that the seed likes, and whatever waits inside the server, as a lookup does, waits at the gate as well.

Where the agenda has sessions, the meeting pauses between them, and the chairs resume it after a break of a few minutes, after lunch, or the next morning. They put what is left of some unfinished items off until later, now and then have another item than the next one start, and write the queues that others will start with. They import the same agenda again as it changes, with more of it on their own agenda already each time, and choose what to add.

The meeting ends as a real one does: the turn and the poll end, and the chairs conclude it. Then everybody leaves, and the server is restarted, to check that what it had saved is what everybody saw.

What is expected comes from models written from the PRD, which import nothing of TCQ's, so that a mistake there can't hide itself here:

| File                        | What it says                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `room.mjs`                  | What each action does to a meeting. Whatever a rule doesn't mention must not change       |
| `httpRules.mjs`             | The same for requests                                                                     |
| `reading.mjs`               | What a chair has to choose from once an agenda to import has been read                    |
| `invariants.mjs`            | What holds for every meeting, whatever was done to it                                     |
| `observe/shows.mjs`         | What a page should say, given what it has been sent                                       |
| `observe/menus.mjs`         | What each menu should offer                                                               |
| `observe/notifications.mjs` | What a page should notify its owner of                                                    |
| `observe/home.mjs`          | What the home page, its Admin tab, and the login page should say                          |
| `observe/layout.mjs`        | What holds for every page's layout, such as that nothing is covered, cut off, or adrift   |
| `footprints.mjs`            | What may change on a page whose owner is doing nothing, such as focus or a draft, and why |

The rest:

| File                                                    | Role                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `run.mjs`, `simulation.mjs`                             | The command, and the course of a meeting                                                                                 |
| `actions/`                                              | Everything that people do, and how to do it in a browser (`routes.mjs`, `homeRoutes.mjs`, `views.mjs`, with `hands.mjs`) |
| `people/`                                               | Who is in the meeting, and what they write                                                                               |
| `attendance.mjs`                                        | Arriving, leaving, lost connections, and what happens to the whole room                                                  |
| `draw.mjs`, `races.mjs`                                 | What happens next, and which 2 actions meet                                                                              |
| `apiClient.mjs`, `browserClient.mjs`, `pageNetwork.mjs` | Somebody's connection, through the API or a page                                                                         |
| `pastime.mjs`, `random.mjs`                             | Simulated time, and seeded chance                                                                                        |
| `agendaSite.mjs`, `providers.mjs`                       | The site that serves agendas, with its oddities, and the sign-in providers                                               |
| `actionLog.mjs`, `replay.mjs`                           | Writing the action log, and reading it back                                                                              |
| `serverProcess.mjs`, `serverPreload.mjs`                | Running the server, and what is patched inside it                                                                        |
| `serverFaults.mjs`, `pageFaults.mjs`                    | Faults to plant with `--fault`, to check that somebody notices them                                                      |

### Weights and fuel

An action's weight is the square root of how often it happens in a real meeting (`timesPerMeeting`), so common things stay common while rare ones still meet. Each meeting also has habits of its own: it does without about 1 in 5 kinds of action, and has much more of another 1 in 5. 1 in 5 steps is a race between 2 people instead, where every possible pair is as likely as another, and pairs that this meeting hasn't seen go first. 1 in 17 has a crowd of up to 12 do the same thing at once, such as voting, while somebody else does another.

Somebody who uses a browser may be interrupted in the middle of something, most often with something typed or chosen that they haven't sent yet. Others go on meanwhile, and most of the time 1 of them changes or takes away the very thing that the form is about. Many races over something with a form are run like this too, with the form filled in as the other person acts. Whoever was interrupted may look at another tab or present the meeting, for a moment or until they carry on, and may vote or give a +1. What they had typed has to be there still. A chair may call them while they are writing their entry, so that they finish it in the card that says who is speaking, and may cut their turn short by mistake and undo that. Some lose their connection as they write, or reload the page, and finish once they are back, as whoever never comes back leaves the typing indicator for everybody to see. Somebody whose field goes while they are typing in it types the rest of the word before they notice, which mustn't run as shortcuts. Others press something while they are disconnected, which has to say why it can't be used. Screens fall behind as well, for seconds or minutes, and whoever is behind acts on what they still see.

Those who use a browser also scroll through the tabs to read, and stay where they get to, as somebody reading the middle of a list is who notices a page that loses their place. What they are reading has to stay where it is as others change what is above it, as does a row that they are writing in or have picked up to move. What stands in for a card that has scrolled away has to be there, and say what the card does.

People also do the same thing in different ways: with the mouse or the keyboard, by a button, a menu, a drag, or a shortcut, with a double click or a key held down, and typing key by key or all at once. The seed chooses among every way that an action has.

Most of the bugs that only a page can show need its owner to be in the middle of something. So the people in as many places after the 1st as there are browsers, or in 1 place if there are none, act more often than the rest, whichever client they use.

The 1st person who uses a browser starts as a participant, and is given an item to present and made a chair part-way through, so that 1 browser sees both sides. Each browser has a window size of its own, from a phone to a wide screen, and a time zone of its own. 1 in 5 is on a system that asks for more contrast, and 3 in 10 meetings start just before the clocks change in one of those zones.

What goes wrong around a deploy depends on what hadn't been saved by then, so the store slows down for some minutes before half of them, while the chairs carry on. Saves fail now and then too. In 1 meeting in 4, so may adding an entry to the log.

Each action uses a fixed amount of `fuel`, roughly in proportion to how long it takes to run. Fuel decides only when the meeting ends: more of it with the same seed gives the same meeting, continued. Many short runs find more than 1 long one.

## Adding to it

**A new action** goes in `actions/`. It needs an `api` driver, and in `actions/index.mjs` every series of browser steps that could attempt it, or `'absent'` if the app offers none. Say what it should do in `room.mjs`, taken from the PRD. The simulation refuses to start if a driver is missing, and stops at an event that no rule covers.

**Something new on a page** needs adding to `observe/page.mjs`, which reads it, and `observe/shows.mjs`, which says what it should be.

**More for people to say, or to put on the agenda,** goes in [`sampleContent.mjs`](../lib/sampleContent.mjs), which the seed script uses as well, or in `people/content.mjs` if only the simulation has a use for it. The simulation works out for itself how markdown reads (`formatted` in `observe/shows.mjs`), and knows only the forms that its sample text has. A test checks that it reads each sample as TCQ does.

**A check is only worth something if it can fail,** so try it on a fault. `--fault='<name>'` plants one of those in `serverFaults.mjs` or `pageFaults.mjs`, and `--until-noticed` ends the meeting as soon as anybody notices anything.

**A new cause for a page to change by itself**, such as a dialog that closes when what it's about is deleted, goes in `footprints.mjs`, with the PRD's reason for it, in the PRD's own words. A test checks that they are still there.

There is only 1 seed, and every person's chance, every page's, and the server's come from it. The same seed has to give the same meeting on any computer, however busy it is:

- Whatever is left to chance must come from a stream named after what it is for (`random.fork`), never from one that others share.
- Nothing may depend on how long something took. Anybody who waits for an answer does so through `waitFor` or `engine.outlast`, with a way to tell whether the answer is still to come, so that no time passes while they are only slow to notice it.
- Once a page is given what was held back from it, its owner does nothing on it until `link.rest()`. What they come upon would depend on how fast the page is otherwise.
- A page that is sent elsewhere looks as though it had nothing to do until it asks for where it's going. So whatever sends one goes through `#setOff` in `browserClient.mjs`, and nothing else goes on meanwhile.
- `waitFor` may let others go on with the meeting, starting at once. So if there is something to do before the page is on its way, such as finding the link to follow, do that first, inside `waitHere`, which lets time pass but nobody else act.

To check, run a seed several times at once, with enough browsers to keep the computer busy, and compare the action logs. Something that goes wrong in 1 run out of 20 looks like a seed that has changed, so do this as well when a test of a planted fault stops noticing it.

2 things are left to the computer:

- **Which of 2 things that reach a page at the same moment it deals with first.** Now and then, a page takes a step more or less because of that. On a computer that is many times slower than usual, some of what people with a browser do may also take a fraction of a second more or less of the meeting's time.
- **How long to wait for something that may never come.** A page that does nothing can't say so. Once it has run everything that was waiting for its turn (`link.rest()`), however long that took, it has 1 second of real time to send what its owner did, and 2 seconds to show what it has been given. The other limits are constants ending in `_MS`, each with a comment that says "in real time", and most are only reached when something is stuck. If a report says that something didn't appear or wasn't sent, run it again before looking further.

## What it doesn't cover

- Rate limits, which are off, and scale, which the [load test](../load-test/README.md) covers.
- A server that is killed outright. The PRD accepts the loss of the last 30 seconds' changes then.
- A page that is opened while the server is down, as it has nowhere to come from. Pages that are already open do live through restarts.
- Failures other than those of saves: a log that can't be read, a sign-in provider that gives errors, and a save that fails as the server stops.
- Faults that only a picture shows, such as colour and alignment.
- The short form of a GitHub issue's address, such as `tc39/ecma262#3776`. No sample text has one, as the PRD doesn't say whether plain text, as in a notification, should have the short form too.
- What shows only under the pointer, such as who voted for an option.
- Why a control can't be used, unless it's for want of a connection.
- More than 1 tab of a meeting in the same browser. People who use the API do have several, and may stay signed in on another device under a name that they have since changed. The home page is opened in 2 tabs at once, as somebody else signs in.
- Devices that have touch alone, which have no handles to drag by. Pages as narrow as a phone's do, and those on them move things from menus.
- Scrolling the agenda by hand while it's presented.
- Finishing a topic in the card after losing the connection, which is there to be done but hardly ever comes up. People do finish topics there when they are called as they write.
- The emoji picker. Polls use the emoji that the form starts with.
- Swiping a phone's sheet away, and turning a phone on its side with a form open, which moves the form between the sheet and its place on the page.
- What happens as a meeting nears the limits that take hundreds of things to reach: 600 entries on the agenda, 400 in the queue, and 2,000 people. Somebody does queue as many as 1 person may.
- Firefox and WebKit.
