# End-to-End Tests

These are Playwright-based end-to-end conformance tests. They verify that the application behaves as described in [`docs/PRD.md`](../docs/PRD.md) — the PRD is the sole source of truth for what is tested here.

## Running

```sh
npm run test:e2e
```

Playwright builds TCQ, then starts the compiled server, which serves the built client, on port 3001 against a fresh temporary data directory, so a running `npm run dev` is neither needed nor used. [`docs/CONTRIBUTING.md`](../docs/CONTRIBUTING.md#end-to-end-tests) covers setup and useful flags.

## Structure

Each test file corresponds to a section of the PRD:

| File                                | PRD sections                                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth-and-home.spec.ts`             | Authentication, Home Page, Navigation (user menu), Admin Tools                                                                                       |
| `multi-tab-auth.spec.ts`            | Authentication (Cross-Tab Session Sync)                                                                                                              |
| `meetings-and-navigation.spec.ts`   | Meetings, Meeting Flow, Navigation                                                                                                                   |
| `page-frame.spec.ts`                | Navigation, for what every page has in common                                                                                                        |
| `meeting-title-and-share.spec.ts`   | Meetings (Meeting Title, Sharing a Meeting)                                                                                                          |
| `agenda.spec.ts`                    | Agenda (including Chair Management, Import & Export, and Sessions)                                                                                   |
| `pause-between-sessions.spec.ts`    | Meetings (Pausing Between Sessions), Agenda (Where the Meeting Paused)                                                                               |
| `carry-over.spec.ts`                | Meetings (Coming Back to an Item Later), Agenda (Saved Queues), Queue (Copy and Restore Queue), Log                                                  |
| `agenda-prologue-epilogue.spec.ts`  | Agenda (Agenda Prologue and Epilogue)                                                                                                                |
| `autocomplete.spec.ts`              | Agenda (Username Autocomplete)                                                                                                                       |
| `queue.spec.ts`                     | Queue                                                                                                                                                |
| `undo-next-speaker.spec.ts`         | Queue (Queue Advancement), Toasts                                                                                                                    |
| `agenda-beside-queue.spec.ts`       | Queue (The Agenda Beside the Queue)                                                                                                                  |
| `saved-topics.spec.ts`              | Queue (Saved Topics)                                                                                                                                 |
| `points-of-order.spec.ts`           | Points of Order                                                                                                                                      |
| `polls.spec.ts`                     | Polls                                                                                                                                                |
| `log.spec.ts`                       | Log                                                                                                                                                  |
| `admin-premium-users.spec.ts`       | Admin Tools (Premium Users), User Roles (Premium-tier users)                                                                                         |
| `keyboard-shortcuts-and-ui.spec.ts` | Keyboard Shortcuts, Accessibility (focus), Error Handling, Real-Time Updates, Display Names & Avatars                                                |
| `preferences.spec.ts`               | Preferences, Themes                                                                                                                                  |
| `notifications.spec.ts`             | Notifications                                                                                                                                        |
| `presentation-mode.spec.ts`         | Presentation Mode                                                                                                                                    |
| `phone-layout.spec.ts`              | Navigation, Queue (Entering the Queue, Chair Dock, Current Agenda Item), Agenda (Agenda Management, Agenda Display, Sessions), and Toasts, on phones |
| `contrast.spec.ts`                  | Accessibility (contrast), in all 4 themes                                                                                                            |
| `dark-theme.spec.ts`                | Themes (what matches in the light theme matches in the dark one)                                                                                     |
| `focus.spec.ts`                     | Accessibility (focus, as the control that has it goes away)                                                                                          |
| `form-layout.spec.ts`               | Dialogs (how each is closed, and where focus then goes), and the shared layout of forms, which the PRD leaves out                                    |
| `unavailable-buttons.spec.ts`       | Accessibility (why a button can't be used), Real-Time Updates (nothing pressed while disconnected is sent later)                                     |
| `right-to-left-text.spec.ts`        | Right-to-Left Text                                                                                                                                   |
| `form-validation.spec.ts`           | Accessibility (inline validation)                                                                                                                    |
| `multi-context.spec.ts`             | Real-Time Updates and Toasts, across 2 browser contexts                                                                                              |
| `version-update.spec.ts`            | Real-Time Updates (new-version banner)                                                                                                               |
| `limits.spec.ts`                    | Limits                                                                                                                                               |

`fixtures.ts` provides `test` and `expect` in place of `@playwright/test`, keeping browsers from reaching any other site, so that no test depends on one. `helpers.ts` contains shared utilities (creating meetings, adding agenda items, etc.), and `mocks.ts` stand-ins for browser APIs the tests need to control (fullscreen, notifications, the colour-scheme media query, the clock, and the clipboard).

## Browsers

Tests run against Chromium, Firefox, and WebKit (Safari). Tests run in parallel with a concurrency limit derived from the number of CPU cores.
