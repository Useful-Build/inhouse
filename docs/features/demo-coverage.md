# Demo coverage map

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

What proves each demo screen in a browser, and where each unique behaviour of a deleted mock-only spec went (codebase
health round, CH-36 to CH-39). A behaviour of the demo agent (what it says, what it makes) is a unit test on the mock; a
browser check stays only for what needs a page.

How the browser layers work, for every screen below:

- Smoke: `e2e/visual.spec.ts` opens each state of `e2e/states.ts` (`openState`) and waits for its `ready` text, so each
  page has its role and its result before any shot. Light and dark, desktop.
- Visual: one baseline per state and theme, the same `STATES` list. A state with `*` below is also scanned by axe in
  `e2e/a11y.spec.ts` (WCAG 2.1 A and AA, light and dark).
- Phone smoke: `e2e/phone-smoke.spec.ts` only (Today opens with no sideways scroll, the drawer opens and closes, New
  chat opens). Every other 390 px check is frozen behind `PHONE=1` (decision 0031; CH-34 moved the 390 px blocks of 8
  desktop specs there; 4 tests in `chat-bubbles.spec.ts` and `live-scroll.spec.ts` that only used 390 px as a small
  screen run at 1440 in the default run).
- Cross-engine: `e2e/diagram-engines.spec.ts` and `e2e/diagram-states.spec.ts` draw a chat's diagrams in Firefox and
  WebKit as well (projects `diagram-firefox`, `diagram-webkit`). Chats are the only screen with diagrams.

| Screen | `ready` smoke (role, result) | States (`*` = axe) | Cross-engine |
|---|---|---|---|
| Today | heading "3 things need you today." (`act-today`), Welcome / Loading / Quiet day / Cap reached / Check failed variants | act-today*, act-first-day, act-setup-hidden*, act-quiet-day*, act-check-failed*, act-loading, act-cap-today, pop-notifications*, pop-account*, pop-team-bug*, pop-help-guide*, chat-empty | none |
| Approvals | "Needs your approval" | act-approvals*, act-approvals-empty*, act-approvals-first-day*, act-approvals-loading*, pop-problem-panel*, act-today-approved* | none |
| Chats | "Kestrel delivery times" (All tasks), a chat's own first line | act-chat-stuck* and 17 more chat states (the batch, jobs, web, the write cards, a proposed team rule, ticket refund and its steps), act-chats-all*, act-chats-select*, pop-batch-sheet*, pop-trace* | diagram engines and states |
| Library | "Library" | act-library*, library-folder-menu*, library-search*, library-deleted*, library-1100*, act-library-first-day*, act-library-loading*, act-library-select*, act-library-viewer* | none |
| Routines | "Routines" | act-routines*, act-routine-delete* | none |
| Activity | "Activity" | act-activity* | none |
| Tools | "Store and shipping" | act-tools*, act-tool-shopify*, act-tool-disconnected, act-channel-slack*, act-slack-link*, pop-slack-channels*, act-tool-larkdesk*, act-tool-ledgerline*, act-tool-tidewell*, act-tool-quillbay* (Check failed), pop-connect-key, pop-connect-app, pop-connect-open, pop-connect-refused, act-tool-disconnected-unreadable | none |
| Skills | "Ideas for Shopify brands" | act-skills*, act-skill-sharing*, act-skill-references, act-skill-share-question*, act-skill-loading, act-skill-reference-open | none |
| Usage | "Breakdown" | act-usage*, act-usage-cap | none |
| Settings | "Profile" and each tab's heading | act-settings-general*, -memory, -audit, -data, act-memory-you, -permissions*, -ceiling*, -slack*, -models*, -websites*, -spend*, pop-settings-dropdown* | none |

What the demo's routines and checks show, and the unit test that proves each (`src/agent/mock.routine-runs.test.ts`
unless named):

- The built-in morning check: four times a day (7:30 AM, 11:30 AM, 2:00 PM and 6:00 PM) in every Today scene, its
  runs per scenario, each with a report; its demo duration (1m 58s) and tool count (6) match its trace.
- Team routines: a run that drafted an approval (Held orders check), a run that saved files with a picture and
  draws a chart in its report (Weekly numbers report), quiet runs that fold, and a run private to its maker that waits on a question (Refund ticket watch).
- Today's findings open the report of the run that found them; Busy morning's tools and picks agree with its Tools page
  (`src/agent/mock-scenes.test.ts`).

The mock-only demo specs, and what covers each behaviour that is no longer a browser check. Each covering test is
matched to the deleted assertions by its title and body. A row marked Kept names what stayed in a browser because
nothing else proves it.

| Ledger row | Was | Each unique behaviour, and where it is proven now |
|---|---|---|
| L-03 | `mock-behaviour.spec.ts`, 12 "Mock:" tests | Deleted 7 (question makes no routine; a routine's time and name; no-comma times; several times a day and a day of the month; the time right after the schedule wins; the off-script answer; a seeded chat's own answer): `src/agent/mock-script.routines.test.ts` (parse and answer through `buildScript`), `mock-script.schedules.test.ts` (the sentence), `src/screens/chat/copy.test.ts` (a copy carries a plain space). Kept 5: Regenerate updates its routine and the ask for a time; take-back and its Undo toast; Try again after a failed answer; a chip's click asks its question; the weekly report notification opens its chat. They need the page (Routines count, the toast, the click). The 2 "Links:" tests stay. |
| L-04 | `jobs-demo.spec.ts` | The job states in light and dark with axe: `act-chat-job-running`, `-finished`, `-budget` in `visual.spec.ts` and `a11y.spec.ts`; Cancel moves focus to "Long job stopped": `e2e/real/job-card.spec.ts`. Typed long task, follow-up while running, Cancel and the bell, Pause, Delete and Undo, helper traces, web switches: `src/agent/mock-jobs.test.ts`. Script-step and web rendering: `act-chat-web`, `pop-trace`. |
| L-05 | `questions-ceiling-demo.spec.ts` | The two questions, answers, the late answer, the partly sent batch, the member's view, the ceiling rows, the alerts channel permission, a reload keeping answers: `src/agent/mock.questions-ceiling.test.ts`. Their screens: `act-approvals`, `act-settings-ceiling`, `act-settings-slack`, the write-card chat states, and `e2e/real/ceiling-ui.spec.ts`. |
| L-06 | `asking-demo.spec.ts` | Allow once, Always allow, Remove, Needs a check, a Pause after an approval, Stop allowing this: `src/agent/mock.asking.test.ts`, `src/agent/mock-actions.test.ts`, `src/screens/chat/AskCard.test.ts`, and `e2e/real/actions-ui.spec.ts` for the same screens on the product. "No stage" in the demo: `src/agent/mock.asking.test.ts` ("has no stage") and `e2e/support/sample-data.test.ts`. |
| L-07 | `actions-demo.spec.ts` | The batch's pages, Approve all (sent at once), No, none on day one: `src/agent/mock-actions.test.ts`; its screens: `act-chat-batch`, `pop-batch-sheet`, `act-approvals`, and `e2e/real/batch-ui.spec.ts`. |
| L-08 | `any-tool-cards-ui.spec.ts` | Larkdesk and Ledgerline by address, a tool that changed, the unreviewed write's card, Approve and No, the member's twin, the mark: `src/agent/mock-actions.test.ts`, `src/agent/mock.connections.test.ts`, `src/screens/chat/AskCard.test.ts`, `src/screens/tools/page/McpToolPage.test.ts`; screens: `act-tool-larkdesk`, `act-tool-ledgerline`, `act-tool-disconnected-unreadable`, `act-chat-ticket-refund`, `e2e/real/connect-ui.spec.ts`, `tool-page-ui.spec.ts`, `connected-write-card-ui.spec.ts`, `members-approve-ui.spec.ts`. The script step in a trace: `src/screens/chat/step-data.test.ts` ("the ticket chat's script step") and `act-chat-ticket-refund-steps`. |
| L-09 | `sample-data.spec.ts` | The 8 "Data:" tests (no browser) moved to `e2e/support/sample-data.test.ts`, unchanged, plus a check that no sample text names a stage. The other 14 tests drive Settings dropdowns, search, chats, Usage and Help in a browser. **Kept**: no other test does that. |
| L-10 | `demo-no-stages.spec.ts` | Every sample text and every string the demo agent's code writes (mock files and `DevSwitcher.tsx`) has no stage word: `e2e/support/sample-data.test.ts` (a planted word in a JSON file, a mock answer or a switch label fails it); the product's walk of the same pages: `e2e/real/no-stages.spec.ts`; the logic: `src/state/no-stages.test.ts`. |
| L-11 | `stage2-ui-demo.spec.ts` | Deleted the Websites test: `src/screens/settings/website-list.test.ts`, `website-list-undo.test.ts` (the pair, duplicates, refusals, Undo onto the list as it is now), `e2e/real/product-settings.spec.ts` (add, reload, a refused name). **Kept**: the 3 skill-sharing tests (tags, sharing asks first, "Edit in a task") and the spending-cap test (the bar, and a new cap showing in it once saved): `act-skill-share-question` and `act-settings-spend` draw them, nothing asserts them. |
| L-12 | `slack-posts-demo.spec.ts` | A Slack post has no Edit and a paused Approve says "It wasn't approved, and nothing went out. The agent is paused." in the window (rendered over the real mock, planted faults fail it): `src/overlays/ProblemPanel.test.ts`; refused while paused, and a Pause after an approval leaves it sent: `src/agent/mock.asking.test.ts` ("the Slack posts on Today follow the product's post card"); `src/screens/settings/slack-page.test.ts`. |
| L-13 | `data-states.spec.ts` | **Kept**: the First day and Loading crawl over 15 pages, and the pause, disconnect, $50 cap and Slack-channel agreement across screens have no other check. |
| L-14 | `memory.spec.ts` | **Kept**: reload persistence of drafts, a started chat, the model pick, the Library view, a chat answering at reload and the demo clock has no other check (`src/agent/http/memory.test.ts` is the product client's, not the demo's). |
| L-15 | `tour.spec.ts` | Every page and scenario of its 22 stops and the four pop-ups are states in `e2e/states.ts` with the same `ready` text; the account menu's team item: `navigation.spec.ts`, `help-account-menu.spec.ts`. |
| L-16 | `settle-animations.spec.ts`, `support-reset.spec.ts` | **Kept**: they test the helpers on a blank page and with two tabs; the specs that use the helpers only fail on a helper fault as a flake. |
