# Design Guide

How TCQ looks is decided in a few shared places, so that whoever adds a control chooses from what there is. TypeScript refuses a button without a look, ESLint refuses styles that a shared one replaces and names the one to use, and the e2e tests measure every dialog and form. This guide says where the choices are, and covers what those checks can't.

## Where the choices are

| For                         | Use                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A button                    | `ActionButton`, whose `look` says what it is for, and `size` where it is                                       |
| A link drawn as a button    | `buttonClasses(look, size)`                                                                                    |
| A text field, or a `select` | `textField` with `fieldSize` or `selectSize`, in a `Field` if it has a label                                   |
| A dialog                    | `Dialog`, with a `DialogHeader`; or `ConfirmDialog`, to ask before something is deleted or overwritten         |
| A menu                      | `DropdownMenu`                                                                                                 |
| A tooltip                   | A `title`, or a `Tooltip` if it needs more than text, such as a `PeopleList`                                   |
| A heading in capitals       | `sectionHeading` or `subheading`                                                                               |
| A page                      | `PageFrame` and `PageContent`                                                                                  |
| A colour, corner, or size   | The names in `packages/client/src/index.css`, such as `text-label`, `bg-tint`, `rounded-control`, and `p-page` |

All but the last are in `packages/client/src/components/ui/`, where a comment on each option says when to use it.

**When nothing fits**, add an option there, named for what it is for and with a comment on when to use it, instead of styling 1 control where it is used. An exception to a lint rule says why in its `eslint-disable` comment.

## Choosing a button

- A form, a dialog, or a bar has at most 1 `primary` button: what most people came to do. `danger` or `overwrite` takes its place if it deletes or overwrites something.
- A button is `small` where it is about 1 thing among several, as in a notice, a heading's row, or a row of a list. In a dialog or on the page, it is the regular size, however little it matters: a quieter `look` says that.
- Where buttons end a line, as at the foot of a dialog or the end of a row in a list, the one that goes ahead is last: after **Cancel**, and after anything that drops or deletes. Where they follow a field from its start, as in an inline form, it is first, beside the field.
- A button that can't be used stays where it is, and its `unavailable` says why when it is pressed.

## Colour

- Colours are opaque. A translucent one is another colour on each surface, and has to be checked on every one of them, so a tint is named in `index.css` and has 1 value in each theme. Only what is meant to be seen through is translucent: a shadow, the page behind an open dialog, and what is on its way in or out.
- A whole control or row is faded, with `opacity-50` or the like, if it can't be used or is past, as that reaches the pictures and emoji in it too. Text that is fainter than the rest has a fainter colour instead.
- A coloured bar along the left of something says whose it is, or that it can’t wait: teal for what is the reader’s own, and red for a Point of Order. Anything else has a label, or an outline. Every bar is a `left-edge-*`.
- Each type of entry has 1 icon and 1 colour, from `entryTypes.tsx`, wherever it is shown.
- Nothing is told apart by its colour alone. The high contrast themes have few colours, and Windows' contrast themes replace them all.

## Text that people write

A name, a topic, or a title can be in a right-to-left script, such as Arabic, which would draw the digits and punctuation beside it on its other side. So whatever somebody wrote is isolated from TCQ's own words, wherever it is shown:

- On the page, it goes in a `<bdi>`, without the quotation marks or the number beside it. `InlineMarkdown`, `BlockMarkdown`, `UserName`, and `UserBadge` see to that themselves. An element that holds nothing else can have `dir="auto"` instead.
- In a string, such as a `title`, a toast, or an option of a `select`, it goes through `isolate` from `@tcq/shared`. `namesIn` does that for a list of people.
- What cuts it short is the element that isolates it, as in `<InlineMarkdown className="truncate">`, inside a `flex` one. If the element around it did, right-to-left text would lose its beginning. A heading or a control laid out so needs an `aria-label` as well (`label` in `DialogHeader`), as a screen reader would otherwise hear spaces between its pieces.
- A field for it has `dir="auto"`.

What TCQ reads back, such as a copied queue or an agenda file, is left as it was written.

## Headings and regions

Screen readers move around a page by its headings and its regions, which change nothing on screen:

- What names the page in its top bar is its `<h1>`: the meeting's title, or TCQ's logo on the home page. So a tab's headings, like a dialog's, start at `<h2>`.
- Each row below a meeting's tabs, which stays whichever tab is open, is a `<section>` with an `aria-label`, which makes it a region that a screen reader can jump to.

## Leaving a dialog

A dialog has 1 button to leave it by:

- **Cancel**, beside the button that confirms, if leaving gives something up.
- **Done**, at its foot, if each change in it was made at once.
- A ✕ beside its title, if there is nothing to confirm, as in Preferences, or a sheet that lists where to go.

## Wording

ESLint refuses the words that are wrong wherever they are, such as “Failed to”, and names what to write instead. They are in `REPLACED_WORDS` in `eslint.config.mjs`. These rules are for the rest.

- A control or a heading is capitalised like a sentence: “Create poll”, not “Create Poll”. The 3 types of entry are names, as are Point of Order and the tabs, so they keep their capitals wherever they are: “You can only raise a Point of Order.”, “Read the Log”. The agenda and the queue are also things, which have none: “This removes it from the agenda.”
- What stands alone is created, such as a meeting or a poll, and what goes in a list is added, such as an agenda item. 1 verb goes all the way through: “Add item” opens “Add agenda item”, which ends in **Add** and its hint, “Enter to add”.
- Each thing has 1 name, so that nobody wonders whether 2 names are for 2 things:

  | Say                  | For                                                               | Not                      |
  | -------------------- | ----------------------------------------------------------------- | ------------------------ |
  | **entry**            | what is in the queue                                              | queue item               |
  | **type**             | New Topic, Reply, Clarifying Question, or Point of Order          | priority, kind           |
  | **close**            | ending a poll                                                     | stop, end                |
  | **participant**      | anybody in a meeting; each of their open tabs is a **connection** | person, people, attendee |
  | **voted**            | how many participants took part in a poll, as in “5 voted”        | voters                   |
  | **sign in**, **out** | connecting TCQ to an account, or not                              | log in, log out          |
  | **press**            | using a control, whether with a mouse, a finger, or a key         | click, tap               |
  | **Cancel**           | leaving something as it was                                       | Keep, No                 |

- In a sentence, the name of an agenda item or a session goes in quotation marks, without its number, and no heavier than the words around it: “This ends “Iterator join” now.” Alone, or under a label, it needs no marks. Its number is for finding it on the Agenda, so it comes with the name only where the 2 stand on their own, as in a section’s heading in the Log.
- A time has 1 letter for each unit, after its number: “30s”, “12m”, “1h 30m”, “2d ago”. Beside a field for a number, and for how long the user guide takes to read, it is “min”. What takes longer than it was given is “over”: “5m over”, “over its estimate”, “over capacity”. What is left of a session is “free”.
- A place with nothing in it says so in a whole sentence that names it, in `emptyText`: “The queue is empty.”, “You have no saved topics.”
- A dialog says what its button does in the present, with the button as the subject: “This removes it from the agenda for everyone.”, not “It will be removed…” or “You’ll remove…”. “You” is for what its reader can do: “You can’t undo it.”
- When something fails, say what couldn’t be done, then why or what to do next: “Couldn’t move the entry, as the queue just changed. Try again.” It starts with what the reader was trying to do, as they may have pressed several things since. A rule is “You can’t…”, or “Only chairs can…” if it depends on who is asking. This goes for the server’s messages too, as the app shows them as they are.
- A whole sentence ends with a full stop, even alone, as in a toast or the reason that a button gives. A title, a label, or a placeholder has none, nor does a line of facts with a “·” between them.
- Numbers are digits: “at least 1 entry”. Quotation marks are curly, as apostrophes are.
- Text speaks to whoever reads it: “You can only raise…”, not “Participants can only raise…”.

## Checking a change

Look at it in all 4 themes, on a phone, and in presentation mode if it is shown there. `node scripts/seed-meeting.mjs` makes a meeting whose second and third items are awkward to lay out, one with no presenters and the other with a very long name, and whose last session is empty. A new meeting shows how everything looks with nothing in it.
