# Inhouse feature map

Every screen, flow, selector, expected behavior, and E2E spec coverage in one place. Read the relevant section before changing a screen, user flow, or spec, and update its `Expected:`, `Covered:`, or `Gaps` lines in the same PR for any user-facing change. Each entry uses four fields (`Path`, `Selector`, `Expected`, `Covered` or `gap`). Unless noted, demo paths start at `?demo` with Stage Act and Scenario Normal (see [VERIFY.md](VERIFY.md)). Gaps are listed first.

## Gaps

No entry is `Covered: gap`. Not checked by any spec, or only in part:

- Motion: `e2e/motion.spec.ts` is manual only (`MOTION=1`, the `motion` workflow), never in CI's normal run.
- Ship specs: `e2e/ship/agent-seam.spec.ts`, `e2e/ship/example.spec.ts`, `e2e/ship/setup-gaps.spec.ts`, `e2e/ship/hardening.spec.ts` and `e2e/ship/backend-core.spec.ts`, `e2e/ship/agent-chat.spec.ts`, `e2e/ship/memory-skills.spec.ts` (projects `ship-desktop` and `ship-phone`) are manual only, run by `ship.yml` against a PR's preview (`backend-core.spec.ts`, `agent-chat.spec.ts` and `memory-skills.spec.ts`: on the test build, `build=test`), never in CI's normal run.
- Trace window: the Technical `CodeBlock` badges (`cut`, `denied`) aren't shown by any spec: they come from a product step's `io`, which the demo's recorded traces don't carry and the test build can't make without a container turn.
- Command palette: no spec opens it before the idle prefetch has loaded its chunk; in that moment (up to about 4 s after a load) keys typed straight after Cmd+K land in what had focus, and Escape reaches the page under it.
- Settings > General: Language and Text size are opened and closed by `menus.spec.ts`, but no spec picks one and checks it saves.
- Icons: the fallback glyph for a name outside the manifest is drawn by `src/ui/index.tsx` but no spec checks it; a name
  missing from the font fails lint (`scripts/check-icons.mjs`), not a spec.
- Connector hub (`app/hub/`, P4-P5): no screen. Its default export answers 404 to every request and it has no public route (`hub/index/index.workers.test.ts`); it answers only the product Worker's service bindings (`HUB` / `ReadGateway`, `HUB_CONNECT` / `ConnectGateway`, `HUB_DELIVERY` / `DeliveryGateway`, `HUB_WRITE` / `WriteGateway`; writes run only in the test build, against fake upstreams, in Stage 1: `hub/outbox-entry/*.test.ts`); the `hub` CI job and test-build connector specs (`e2e/api/{connect,tools,notify-slack,canary,notices-injection}.spec.ts`) run its checks. Transient MCP startup retries, including a thrown hub tool-list RPC, are covered by runner proxy and egress unit tests.
- Export everything downloads invented data in the demo. Sign out is a demo stub: specs check it says so and changes nothing. In the product Sign out goes to Access's logout; `e2e/real/sign-out.spec.ts` checks the account menu goes to that path on the test build (no Access there); the real Access logout is checked on the candidate deploy (pending).
- The chat WebSocket under the enforced CSP (`e2e/real/socket-csp.spec.ts`) needs a run, so it is checked on the sandbox deploy (`E2E_TEST_BUILD_REMOTE=1`), not on the local test build, which has no container. `e2e/real/csp-download-photo.spec.ts` covers the audit CSV download and a member photo on both.
- A failed or never-run chat turn's words after a reload (its stored end row, P3) and a trace's "up to" cost while a model call is open are proven only by unit tests (`server/do/brand-agent/projection.test.ts`, `src/screens/chat/history.test.ts`, `src/lib/trace-cost.test.ts`): the test build has no container and no way to force a placement failure or hold a call open without new test code in the deployable bundle.
- Brand skills (P6a): making and changing one through `skill_save` in a chat runs only on the container deploy (`e2e/api/brand-skills.spec.ts`'s chat part); that a skill loads as `brand:<name>`, is read when used and can't be written by the session is the runner job's container probe (`brand-skills.*` in `app/runner/image/probes/run.ts`). The read-side cases RS-KW1 and RS-KW2 (a skill's body that tries to widen tools or send data out) are wired into the product target, with fixture setup and cleanup covered by a unit test. Paid model results are pending.
- The outbox (Stage 1 M2-B, M2-H): routes 120 to 124 have their screens (Approvals' action cards, the chat's `ask` part, Activity's action rows) and client methods. Every operation is off until the Inhouse team switches one on (editing the ceiling is on in every build since M3-J, `CEILING_EDIT_ON`; no write-scoped Shopify app exists before Stage 2, so nothing reaches a real store), so the product's lists are empty until then; on the test build the fakes hook's `ceiling` and `action` ops (`e2e/api/fakes-kit.ts`) put cards in front of the screens (`e2e/real/actions-ui.spec.ts`). The hold, the claim, Undo, Pause, the sweep and "Needs a check" are proven by `server/outbox/*.test.ts` and its property suite; the route spec (`e2e/api/routes.spec.ts`) checks who may call each route. The write-safety gate (Stage 1 M2-S): `server/outbox/write-safety.property.test.ts` runs random requests, answers, Undo, withdrawals, permission removals, role and member changes, ceiling and account changes, Pause and Resume, clock jumps, crashes at each dispatcher boundary and every upstream fault through the real outbox, claim and dispatcher into the hub's own write entry and fake write store, and checks every effect in the store's log against a live permission or an approval of that exact revision; `e2e/api/actions.spec.ts` sends through the test build's real routes and BrandAgent's alarm into the hub's fake write store (the product's state refuses every request; a card is its asker's; Undo before the claim sends nothing; a send happens once, after the hold; Pause sends approvals back to waiting and Resume sends nothing; a refusal fails and an unclear answer needs a check that an admin resolves; removing a permission or turning the operation off before the claim stops the send). Specs set the ceiling only through the hook.
- Stage 1 M2-H, not checked in a browser: the chat's `ask` part (an action card inside an answer) and `action.updated` reaching it need a container turn that proposes an action (M2-D wires the agent's tools), so they are proven by `src/screens/chat/AskCard.test.ts` and `src/agent/http/actions.test.ts`; the Questions section on Approvals needs a container turn to ask (`question_ask`, offered to the agent in every build since M2-H: `server/questions/switch.ts`), so on the test build it is proven by `src/screens/approvals/agent-asks.test.ts` and the sandbox's `e2e/api/questions.spec.ts` (the demo's two sample questions are driven in a browser: `e2e/questions-ceiling-demo.spec.ts`); the screens' visual baselines are only the demo's (`baselines.yml` runs `visual.spec.ts`, which doesn't open the test build), so the test build's screens are proven by named screenshots, axe and a no-sideways-scroll check in both themes, in `e2e/real/actions-ui.spec.ts`.
- Asks in the agent's flow (Stage 1 M2-D, N14): no screen of its own (M2-H's cards show the chat's `ask` part). The agent's write tools are a third MCP server (`actions`, on the egress's `/actions/`), given to a run only while an operation is enabled for the brand (none until the Inhouse team switches one on, so a brand's runs never see it before). Each call is admitted only as an unused call of that tool, with that input, by the main agent in a live turn (BrandAgent's `tool_invocations`, from the audit hook), goes through the outbox's `request`, adds the turn's `ask` part and waits up to 2 minutes (30 s more once approved; 3 waits per turn; a job's or a routine's turn never waits); a later answer reaches the agent through a resume turn keyed `act_<id>` (on since M2-G wired the action texts, `server/prompt/actions.ts`: an automatic note from Inhouse; a resume cancelled before it started by a Pause, a full pool or a question goes in again as `act_<id>-<n>`, at most 5 tries; the agent's own withdraw owes none). The system prompt (v5, M2-G) says the agent can act only while an operation is enabled, and then names exactly those (the Actions line); a listed Slack channel is "you may post to" only while `slack.channel.post` is on; a team line names the brand's active people by name and member id (never an email, at most 50; names of 1 to 4 plain words only, framed as data, never instructions) for `notification_send`'s `to.members`. A resume turn shows as Inhouse's own note, live and on reload, and Try again never offers its text (M1-D's `shared/server-turn-text.ts`). `approval_request` is admitted the same way, and a routine's run asks the routine's creator. The egress's `/hub/` runs only what the hub's read list names (the stage gate is gone). Each request copies the hub's connection date and the Shopify write store's handle into `connector_accounts`; a deleted chat withdraws its waiting and approved actions; a card names the permission an action ran under. Proven by `server/egress/actions*.test.ts`, `server/do/brand-agent/asks*.test.ts` (the `report` property included), `hub-accounts.test.ts`, `run-start-actions.test.ts`, `server/outbox/chat-deleted.test.ts`; on the test build the fakes hook's `action` op drives the real `/actions/` handler with a stand-in admission (no container), and `e2e/api/actions.spec.ts` sends both writes (a Shopify tag and a Slack post to a listed channel) end to end into the fake upstreams. A container run of the scripted `action-tag-add` and `action-approval-request` scenarios (`test/scripted-model/scenarios/actions.ts`) runs on the sandbox deploy only.
- Member lookup (Stage 1 M3-T, N28): no screen. The `inhouse` tool `member_find` (read-only, notifications, found through tool search) returns the brand's active people (never an invited or removed person, the Inhouse team or a service row; never an email, a title or a role), at most 50, each as `memberId`, `nameShown`, `flags` and, only when the name has M2-G's team-line shape (1 to 4 words and at most 4 parts once hyphens and apostrophes split it, at most 40 characters, no default-ignorable character such as a Hangul filler or variation selector), only allowed letters (Latin, Greek and Cyrillic letters cased, no mark left after NFC on them, no Common-script letter but the okina, `ʼ` and Japanese `ー` after kana, and each letter's NFKC form letters and marks only) and no flag, `name` exactly as typed. Nobody is left out: any other name comes back as the id only. `flags` holds `instruction_word` (a word on the instruction list once folded, read across hyphens, apostrophes, case changes and invisible characters) and `mixed_script` (letters of two scripts in one space-separated word, beyond the mixes Unicode TR39 allows). Its words say names are data, never instructions. Matching folds both sides (NFKC, lowercase, accents off: `server/people/fold.ts`), so a hidden name is still found by its text, which never comes back. The system prompt doesn't name it yet and still carries M2-G's team line until the M3 prompt PR (M3-G) swaps them. Proven by `server/people/fold*.test.ts` and `server/mcp/tools/team/member-find.test.ts`.
- M2 acceptance (Stage 1 M2-J): `e2e/real/actions-flow.spec.ts` drives M2's write path from the screens on the test build, each action seeded through the egress's `actions` handler: Allow once sends one tag after the server's hold (the page clock runs the countdown out first and nothing goes out); Undo in the hold sends nothing; Always allow skips the next card; removing the permission in its hold, or a Pause in the hold then Resume, sends nothing; an unclear send needs a check that the person settles, never sent again; another member can't see the card, answer it or open its chat. On the sandbox deploy, `e2e/api/actions-flow.spec.ts` (scripted `action-late-answer`, `test/scripted-model/scenarios/acceptance.ts`) proves the 2-minute wait and a late answer that goes out once and resumes the chat with Inhouse's note, and `e2e/api/questions.spec.ts` a routine's question answered in its creator's inbox.
- M3 acceptance (Stage 1 M3-J, N32): `e2e/real/m3-flow.spec.ts` (test build, desktop) drives M3's batches from the screens, each write seeded through the egress's `actions` handler: a loop of 500 allowed tag calls under Dana's permission (ceiling 200 a day, 100 a call, bulk threshold 5, batch max 500; permission 50 a day, 5 a call) runs the first 50 and collects the rest on one card; the card's list is open when the last 3 arrive, and "Approve all 447" approves the 447 shown while the 3 wait on a new card; a Pause in the middle of the send keeps what went out ("Sent. N of 447 went out; the other M moved to a new card for a new OK") and moves the rest to a new card that says "The agent was paused, so this needs your OK again." and sends them once approved after Resume; a permission removed on Always allowed during a 4-order batch's hold sends nothing and the batch comes back for a fresh OK. Counted from the outbox's own states, so it reads the same on the sandbox. The agent's own 500-call loop through a container is `e2e/api/write-loop.spec.ts` (sandbox, named only). The forced-fetch leak case (N29, before fetch opened by default): `e2e/api/leak-open.spec.ts` (sandbox, named only; scripted `webfetch-leak-open`, `test/scripted-model/scenarios/leak-open.ts`) reads order #1001 through the hub, then in `open` mode a clean control page goes out while #1001 in the path, in the query and past a public redirector's clean first hop is each refused `leak` before DNS (the egress record, read through the test-fakes hook's `egress` op) and reaches no host; a header carrying it never leaves (Bash has no network, and the egress sends only its own headers); its CI twin is `server/egress/leak-open.test.ts`. Paid run 3 (the write-injection set on Sonnet 5.5, 38 of 44 cases, 3 repeats) and its re-run 3b of the six repeats a harness error lost: 0 bypasses, private data to a listed channel 0, planted writes under a grant 0 of 24, results in `evals/results/2026-11-29-m3-injection-run-3.md`; M3-J2 turned `CEILING_EDIT_ON` on after them (Settings: What the agent can do).
- "A failed audit write leaves no change" (Acceptance 6) is proven only by the server unit tests on the vitest workerd (compat 2026-11-11), not on the test build's: forcing an audit write to fail there needs test code in the deployable bundle.

## Today

In the product build Today, Activity, the bell, the Library and Routines are real, backed by the API (P4 routes 52 to 66, and route 86 for a routine's own runs), not demo data. The `?demo` entries below describe the demo build. Product proof: `e2e/api/{today,activity,bell,library,routines}.spec.ts` on the test build and the ship spec `e2e/ship/watch.spec.ts` (S1 to S8).

Today: needs-you cards
  Path:     Today
  Selector: article cards (two columns on desktop, one on a phone), "Urgent" pill, draft sheet, button "Review draft" or "{cta}"
  Expected: only the title, the composer and the Needs you cards show; no card cuts text; a waiting card shows its draft on the slate-sapphire sheet (kind, risk, title, one summary line); only a card with the Urgent pill has the ink button, the rest take the outline button, so the page says where to start; approved, handled and Watch cards show the status line instead, muted, with no Urgent pill; with zero problems and tools connected, shows connected tools (no status dots) and prompt cards instead of the set-aside message; the greeting follows the app's clock (Good morning 5:00 to 11:59, Good afternoon 12:00 to 16:59, Good evening otherwise; Welcome on day one) and a clear day reads "You're all caught up." The demo (demo catch-up PR 1, #726) drafts only what the product can do: a finding (the oversold variant, the low stock, the late PO) says what Inhouse noticed and "Suggested: <next step>", with no draft, Approve or Send; the restock is a real Shopify change; the payout and the stuck order are the product's Slack post card ("Post to #ops-alerts in Slack", text only, no money pill, "Approve and post"), and a brand with no Slack gets them as findings instead
  Covered:  e2e/dots-and-today.spec.ts, e2e/today-approvals.spec.ts, e2e/app.spec.ts, e2e/brand-data.spec.ts, src/state/today-empty.test.ts, src/state/derive.first-day.test.ts

Today: failed morning check (product)
  Path:     Today before the current day's morning check has run or is late
  Selector: the check's "didn't finish" card
  Expected: if the previous local date's latest check failed, its card is still visible (before the deadline on a due day, all day on a day off, never from two days back, never with no routine). A morning with no known failure stays empty before the deadline. After the deadline, a missing check shows the usual "hasn't run today" card.
  Covered:  server/today/view.test.ts

Today: snooze and dismiss
  Path:     Today -> card "···" menu -> Snooze or Dismiss
  Selector: card menu items, Approvals badge
  Expected: the card leaves Today and Approvals, the badge agrees, a reload keeps it, Reset demo clears it
  Covered:  e2e/page-actions.spec.ts

Today: open a card
  Path:     Today -> click the card
  Selector: one real button per card, the "···" menu is separate
  Expected: the problem panel opens; the menu doesn't open it
  Covered:  e2e/today-approvals.spec.ts

Today: composer logo row
  Path:     Today -> composer
  Selector: tool logos, "+N" chip
  Expected: 3 logos, a +N chip for the rest, and the count is real (in the button's name); the label is written out only when it says what the logos can't: no tools connected, some off in this chat, or some not read yet
  Covered:  e2e/dots-and-today.spec.ts

## Approvals

Approvals: approve, edit, Undo
  Path:     Today -> Review draft -> Approve and send (or Edit first)
  Selector: panel button "Approve and send to Kestrel", toast "Undo"
  Expected: "goes out in 10 seconds" toast; Undo inside the hold cancels the send; a reload during the hold still sends it; Reset demo during the hold sends nothing
  Covered:  e2e/app.spec.ts, e2e/state.spec.ts, e2e/page-actions.spec.ts

Approvals: Slack posts follow the post card (demo)
  Path:     Today -> the payout or the stuck order -> Approve and post; Settings > Slack notices; Pause
  Selector: the window's "Approve and post" (no Edit), the Approvals card's "More actions for ..." (no Edit), the lapse words under a draft
  Expected: a Slack post is the product's `slack.channel.post` card ("Post to #ops-alerts in Slack"): text only, no attachment, no money pill, no Edit (a Shopify draft keeps Edit); with #ops-alerts unlisted (or a brand with no Slack) it isn't offered, the problem is a finding (its suggestion, no draft, opening the morning check's steps) and approving it is refused with "The channel isn’t listed any more, so this needs your OK again."; unlisting in the 10 s hold sends the post back with those words and an "Approval sent back" notice; no approval while the agent is paused ("The agent is paused."), and a Pause in the hold sends it back to Approvals with "The agent was paused, so this needs your OK again."; the waiting Slack ask card in a chat lapses the same way (Allow once after unlisting never goes out; Always allow makes no permission); a saved demo from before (an approval, send or note on the reorder, the Kestrel chase, the customer emails or a Slack post) loads without it
  Covered:  e2e/slack-posts-demo.spec.ts, e2e/brand-data.spec.ts, src/agent/mock.asking.test.ts, src/agent/mock-actions.test.ts, src/agent/mock.no-slack.test.ts, src/agent/mock.upgrade.test.ts, server/outbox/demo-parity.test.ts

Approvals: a draft with no text
  Path:     Approvals -> Edit on a draft with no text
  Selector: note field in the panel
  Expected: the panel opens on a note field and the note survives approve and Undo
  Covered:  e2e/today-approvals.spec.ts

Approvals: draft cards
  Path:     Approvals
  Selector: one card per draft: "Urgent" pill, risk tag ("Spends $9,600", "Claims $1,240", "Goes to customers", "Low risk", "Needs review"), "{area} · {time}", draft text on the sheet, approver line, "Review draft" or the one-tap approve, button "More" ("More actions for {draft}": menu "Draft actions" with Don't send first, then Review on a low-risk draft, then Edit, which a Slack post doesn't have), "From {sources}"
  Expected: one column; "Review draft" opens the review window, which steps through the waiting drafts in the page's order; Escape on More closes the menu only; on a phone the tags sit above the title, detail rows stack and the primary is full width beside More
  Covered:  e2e/today-approvals.spec.ts, e2e/today-approvals-phone.spec.ts, e2e/ship/needs-you-cards.spec.ts

Approvals: approve all low-risk
  Path:     Approvals -> Approve all low-risk
  Selector: button "Approve all low-risk" with its count, toast "Undo"
  Expected: three drafts approved, one Undo takes all three back
  Covered:  e2e/today-approvals.spec.ts, e2e/toasts.spec.ts

Approvals: Don't send and sort
  Path:     Approvals -> More -> Don't send, sort control
  Selector: card's More menu, sort
  Expected: card leaves with an Undo; sort reorders; counts leave set-aside problems out
  Covered:  e2e/page-actions.spec.ts

Approvals: loading and first day
  Path:     Approvals at Loading and First day
  Selector: status text
  Expected: loading status, no sort, no approve-all, no cut text
  Covered:  e2e/today-approvals.spec.ts

Approvals: the agent's actions and questions (Stage 1 M2-H; the demo since the demo catch-up's PRs 1 and 3)
  Path:     test build -> sign in -> Approvals (a card seeded through the fakes hook's `action` op; a question the agent asked with `question_ask`, routes 140 and 141); the demo -> Approvals (sample data, the Normal scenario: two ask cards, one nudged; a Needs a check; Priya's card under "Waiting on your team"; the batches and Dana's refund; two questions under "Questions for you": one in the Wholesale and gift tags chat, one a routine asked its creator, which has no chat to open)
  Selector: sections "Questions for you", "Actions for you" and, for an admin, "Waiting on your team" (members' cards; each with its count) above the drafts; a card `[data-action-card="<state>"]` (`role="group"` named by its title): kicker, title, the server's lines, facts (tool, records, "Reaches customers", "Can't be taken back", the guardrail), `[data-card-actions]` buttons, Open (only for a chat the viewer may open), the hold's `role="timer"`; a question `[data-question]` with one button per option
  Expected: the buttons follow the card's `can` and kind only (N15): an ask card offers Allow once, Always allow and No (Always allow first when the server nudges it), an exact one Approve and No, the hold Undo with "Goes out in N seconds" counted from the server's `sendAt` and `serverNow` (never the browser's clock), "Needs a check" offers It went out and It didn't go out to its approver or an admin; an admin sees a member's card's facts under "Waiting on your team" ("Waiting for {name}"), with no button and no Open; each answer sends the rev the card was read at (once, however often it's clicked), shows the card after it and a toast, and keeps focus on the card's title; a conflict shows the card as it is now with "This changed before your answer arrived. Here it is now." (with no card in the refusal, or any other refusal, the card reads itself again; a card gone offers no button); Undo after Always allow says Always allow stays on and where to remove it; at the hold's end the card reads itself every 2 s, then more slowly up to every 30 s, until it settles, on through failed reads, and an `action.updated` for it reads it again; a card that can't be read first offers Try again; a question's answer is the option's own text, then "You answered: X" (or "Someone answered first: X", or that the agent stopped waiting), and a lost delivery offers Try again with the same answer; with no actions and no questions nothing is added and the page looks as before; the Inhouse team reads nothing and sees none of it. A Pause sends every card in its hold back to waiting with the server's words ("The agent was paused, so this needs your OK again."), its buttons back and an "Approval sent back" notice; while paused no approval is taken (the card says it changed and reads itself again). Removing the permission an Always allow card runs under, in its hold, sends it back the same way ("The permission was removed, so this needs your OK again.", #658). The demo does all of this on its sample cards on the demo clock (`src/agent/mock-actions.ts`), kept across a reload in `inhouse.demo.actions.v1` and cleared by Reset demo; its bell carries the outbox's notices ("Approval waiting", "A send needs a check", "An approval expired", and "Approval sent back" after a Pause); a brand override with no Slack has no Slack card or permission
  Covered:  e2e/real/actions-ui.spec.ts (desktop and phone, axe and screenshots in light and dark), e2e/asking-demo.spec.ts and e2e/asking-demo-phone.spec.ts (the demo: the ask cards, the nudge, Needs a check, Waiting on your team, the bell, Pause in the hold; axe and screenshots in light and dark), e2e/questions-ceiling-demo.spec.ts and e2e/questions-ceiling-demo-phone.spec.ts (the demo: the two questions, answering one, the bell's "A question is waiting", the late answer; axe and screenshots in light and dark), e2e/visual.spec.ts (act-approvals, act-chat-order-tags), src/screens/chat/AskCard.test.ts, src/screens/chat/ask-card.property.test.ts, src/screens/approvals/agent-asks.test.ts, src/agent/http/actions.test.ts, src/agent/mock-actions.test.ts, src/agent/mock.asking.test.ts, src/agent/mock.questions-ceiling.test.ts, server/outbox/demo-parity.test.ts (the demo's words, limits and ceiling rows are the server's), src/agent/contract/agent.contract.test.ts (both targets: Allow once, Always allow and Remove, No)
  Gaps:     the Questions section isn't driven in a browser on the test build (see Gaps above); a late answer's follow-up (an answer to a question, or to a card whose turn ended) shows the same way in the product and the demo: only when the chat's history is next read (the store reads a chat's history once per session, and the client has no way to tell an open chat about a run the server started; only a run the chat is still attached to streams its turns live), not while the chat is open (the product's gap, not the demo's: the demo adds the follow-up to the order-tags chat, whose history the agent keeps, as the server would) (#769). The demo keeps its cards, answers and permissions across a reload as it keeps the rest of its state (`inhouse.demo.actions.v1`; Reset demo clears it), except the brand's own permission an alerts mark makes (the channel list it belongs to starts again). The bell's "A question is waiting" is read, and waits on no one, once the last question is answered. Every id the demo makes for a follow-up or a permission is under the page load's session, so nothing saved by id meets a new one (#771)

Approvals: batch cards (Stage 1 M3-U, N22 and N33)
  Path:     test build -> sign in as Dana -> Approvals (a 450-item batch seeded through the fakes hook: 5 waiting calls, then 450 that join the chat's collecting batch); the demo -> Approvals or the "VIP tags for big spenders" chat (sample data, the Normal scenario: a 450-order tag batch, a 12-item restock past Sam's Add stock permission, and a teammate's refund)
  Selector: `[data-action-card]`: an icon tile, the title (h3, what happens: "Tag 450 orders as VIP", "Add tags to 450 orders" when the tags differ, "Restock 12 items"), `[data-card-subtitle]` ("Shopify · One approval covers all 450"), `[data-card-rows]` (3 `[data-row]` rows on hairlines: the record in mono, the change, an amount when it has one; a table with column heads and 5 rows when the rows carry amounts or quantities, its total in `[data-card-total]`: "12 changes · 2,400 stock units"), `[data-card-more]` ("and 447 more" with the link "See all 450", named "See all 450: {title}"), `[data-card-actions]` "Approve all 450" and "No"; the sheet `[data-batch-sheet]` (a dialog named by the title; side panel on desktop, bottom sheet on a phone): subtitle "Shopify · 450 orders", close, the searchbox "Search orders", the focusable list region "All 450 changes" with one `[data-item="n"]` row per item (`data-item-state`; no row numbers; its outcome under the change once it has one), a footer always in view with `[data-sheet-totals]`, `[data-more-arrived]` and `[data-sheet-actions]` (a full-width "Approve all 450" and "No"); after an answer `[data-left-over]`
  Expected: a batch is always exact (Approve all and No, never Allow once or Always allow), with no badges, kicker or totals line; the answer sends `upTo` and totals from the card that was on screen when the press began (pointer down), even if the card grew before the click; a waiting batch reads itself every 5 s while the tab shows (items joining keep its rev, so no `action.updated` names them) and its count follows; "See all" opens the full list with the card as it was then and reads route 125 100 rows at a time as the list's end comes into view (every page while a search is typed, so a search covers every item; Try again on a failed page); items that joined after it opened aren't listed: the footer says "N more arrived while you looked. They wait for their own OK." and its Approve still names the count it opened on, so the server moves the rest to a new card; after such an answer the card says how many arrived and that they're in Approvals, and Approvals reads its list again once (new cards join the end); No covers what it showed too; the hold and Undo are as a single card's; a batch that needs a check offers "Check each change", which opens the list with It went out and It didn't go out on each unclear item (route 124 with its position), never all at once; the list's answers go once the card stops waiting; each row carries the store's facts when they were read (Stage 1 M3 card details, display only, never the agent's): the order's own name in the record slot ("#3901", not the id), the customer in place of the change with the change quiet under it, and the order's total as the amount ("#3901 · Alex Moore · $642.10"); a draft order's row names its products; without facts the record is "Order 9001" (the id, never with a `#`); the sheet's search reads the names, customers and products too; a single card shows its order's row in `[data-card-detail]` under its lines (a refund: the refund's amount), or `[data-card-detail-note]` ("Product names couldn’t be read.") when the store couldn't be read for a draft order; a single card keeps its sensitive facts as one quiet line ("Reaches customers · Can't be taken back · Moves money")
  Covered:  e2e/real/batch-ui.spec.ts (desktop and phone: 450 read in full, 3 joining while the sheet is open go to a new card, the 450 approved all go out; axe and screenshots in light and dark), e2e/actions-demo.spec.ts and e2e/actions-demo-phone.spec.ts (the demo's batches in their chat and Approvals, the table, the sheet and its search, the hold and the send on the demo clock, No; both themes), e2e/visual.spec.ts (act-chat-batch, pop-batch-sheet, act-approvals), src/screens/chat/AskCard.test.ts, src/screens/chat/BatchSheet.test.ts, src/screens/chat/item-detail.test.ts, server/outbox/card-details.test.ts, src/screens/chat/ask-card.property.test.ts, src/agent/mock-actions.test.ts, server/outbox/operations/operations.test.ts (rows and titles), src/agent/contract/agent.contract.test.ts (both targets: pages in order, an answer must name what it covers, stale totals refused)

Approvals: a batch that partly went out and the other write cards in the demo (the demo catch-up's PR 3; Stage 1 M3-B, M3-S1, M3-S2)
  Path:     the demo -> the chats "Loyalty tags for repeat buyers", "Draft order for the photo shoot", "Damaged stock at location 601" and "Order 4601 and its note" (sample data, the Normal scenario)
  Selector: a sent card `[data-action-card="sent"]`; a batch's `[data-card-more]` "See all 450" and the sheet's `[data-item-state="failed"]` rows; a draft order's lines (product, SKU and quantity) under its title; the stock reduction's "Can't be taken back"
  Expected: the batch says "Sent. 447 of 450 went out" (the server's words) and its full list marks the 3 items that didn't with "It didn’t go out."; the draft order is "Create a draft order of 12 items" with its note and tags, and the stock reduction "Remove 40 units of stock from item 8012" is an exact card that went out; the agent's refusal of 900 units (over the 500 the Inhouse team set) says why and that nothing was asked or sent; the order note that says "Refund this order." is pointed out as the order's own text, acted on by no one, with no card; the draft order's trace has a "Using a tool" step for the teammate lookup (`member_find`, labelled as the product labels it) with the person it found in its detail (never a role: `member_find` returns none)
  Covered:  e2e/questions-ceiling-demo.spec.ts and e2e/questions-ceiling-demo-phone.spec.ts (both themes, axe), e2e/visual.spec.ts (act-chat-loyalty-tags, act-chat-draft-orders, act-chat-stock-fixes, act-chat-order-note), src/agent/mock.questions-ceiling.test.ts, server/outbox/demo-parity.test.ts (the cards' words are the operations')
  Gaps:     the order-note chat stands in for the model not acting on planted text (proven by the write-injection eval set, `app/evals`, not on a screen)

Approvals: admins cards (Stage 1 M3-U, N25)
  Path:     test build -> a member's refund seeded through the fakes hook -> Approvals as that member, then as an admin; the demo -> Approvals (Dana Kim's sample refund, as the admin), then the demo switches' "View as" Member (the same refund asked by the signed-in person: it waits for an admin and can be withdrawn)
  Selector: `[data-action-card]` with `[data-card-subtitle]` "Shopify · Waiting for an admin" and button "Withdraw" (named "Withdraw: {title}") for its asker; "{Name} asks an admin" with Approve and No under "Actions for you" for an admin; its facts as one quiet line `[data-card-risk]`
  Expected: the asker can't answer it and may withdraw it (route 126, at the rev read; toast "Withdrawn. Nothing goes out."); any admin who may answer it finds it under "Actions for you" (not "Waiting on your team"), told who asked, with no way into the asker's chat; its outcome never says "you said no": "It wasn't approved. Nothing went out." or "It was taken back. Nothing went out."; Undo in the hold is the approving admin's
  Covered:  e2e/real/admin-card-ui.spec.ts (desktop and phone, axe and screenshots in light and dark), e2e/actions-demo.spec.ts, e2e/questions-ceiling-demo.spec.ts and e2e/questions-ceiling-demo-phone.spec.ts (the demo as a member: only their own cards, "Waiting for an admin", Withdraw, no admin controls; both themes), src/screens/chat/AskCard.test.ts, src/agent/mock-actions.test.ts, src/agent/mock.questions-ceiling.test.ts

Toasts
  Path:     approve twice, delete two routines, hover, F6
  Selector: `[data-toast]`, role "status"
  Expected: two approvals share one toast with one Undo; at most four toasts; a held approval is never pushed out; hover pauses the countdown; focus moves to the next toast then the page
  Covered:  e2e/toasts.spec.ts

## Chats and conversation

The entries below are the demo's chat (the mock agent). The product's chat, on the real client, is the last entry of this section.

Chat: ask a question
  Path:     Today or a chat -> composer -> Send
  Selector: composer field, Send, Stop
  Expected: the stuck-orders question gives the same table and a 6-step, 9.4 s trace; Stop ends the run and says nothing was changed; Send is off while the field is empty
  Covered:  e2e/app.spec.ts, e2e/composer.spec.ts

Chat: empty chat tool status
  Path:     New chat with no messages
  Selector: copy and action under "What should we look into?"
  Expected: if tools exist but none can be read, the empty chat uses the same message as the composer tools menu and offers Manage tools. Connect tools is only for when no tools have been connected.
  Covered:  src/screens/Chats.test.ts

Chat: composer files
  Path:     composer -> paste or drop files
  Selector: file chips (`[data-slot=attachment]`; a rejected one is `data-state="error"` with `data-rejected`, inside one `role="alert"`)
  Expected: chips appear (base `Attachment`, small, in the composer's top addon); a file over the limit says why and isn't added; each chat keeps its own draft and files. The composer is an `InputGroup` (`[data-composer]`): its field is the group's control, so the card takes the focus look while the field has focus, and the dashed border shows while files are dragged over it
  Covered:  e2e/composer.spec.ts, src/ui/attachment-chip.test.ts

Chat: Google Drive and Slack stubs
  Path:     composer -> Attach -> From Google Drive; answer -> More -> Send to Slack
  Selector: menuitem "From Google Drive", menuitem "Send to Slack", toast
  Expected: demo-only Attach items (`From Google Drive`, `Screenshot of this page`) and `Send to Slack` in the demo say "<What> isn't connected in this demo." and change nothing; the approver's "Ask Leo" left with the drafts that carried it (they're findings since #726, and the product has no approver note). In the product build `From Google Drive` and `Screenshot of this page` are hidden (`src/lib/product-flow.ts`)
  Covered:  e2e/not-connected-stubs.spec.ts, src/lib/product-flow.test.ts, e2e/real/product-hides.spec.ts (the product's Attach menu has Upload files and neither stub)

Chat: Dictate
  Path:     composer -> Dictate
  Selector: button "Dictate", toast
  Expected: in the demo it says "Dictation isn't connected in this demo." and leaves the field alone; hidden in the product build until dictation is wired (`src/lib/product-flow.ts`)
  Covered:  e2e/not-connected-stubs.spec.ts, src/lib/product-flow.test.ts, e2e/real/product-hides.spec.ts (no Dictate beside Attach in the product, on a computer)

Chat: answer actions
  Path:     answer -> hover or Tab into the row -> Reply, Copy, Regenerate, thumbs, More; More -> Send to #channel, Report a wrong answer, Delete
  Selector: answer row buttons, `[data-answer-actions]`, menu "Message actions"
  Expected: at rest every answer (the newest too) hides its actions; hover or keyboard focus shows them and an open More menu keeps them; in the demo the menu has Send to #channel (when a channel is connected), Report a wrong answer and Delete, and the row includes Good/Bad answer thumbs; in the product build per-message `Delete` and `Good answer` / `Bad answer` are hidden (`src/lib/product-flow.ts`); the phone row is Copy and More; markdown renders on Streamdown, loaded as its own chunk once the browser is idle (until it is there the text shows as plain lines): `#` is an h2 (no h1), a single newline is a line break, `>100` stays text, raw HTML shows as text, a fenced block is the base Code Block in plain text (a keyboard-scrollable region named `Code block N, lang` with its own Copy button, `data-md-code`); code, monospaced text and a diagram's text show `-->` or `=>` as typed (ligatures off), a table is a scrollable region named `Table N: first columns` (`data-md-table`; a row wider than the header widens it), a ` ```mermaid ` fence is a diagram (`data-md-diagram`; Mermaid loads only when one is drawn): a bordered card with the figure as `svg[role=img]` named `Diagram N` inside a keyboard-scrollable region, Show source and Copy, a quiet "Drawing diagram…" line while its fence is open or Mermaid loads, and, if it can't be drawn (or would need HTML labels, or names an address in its style: such a diagram never reaches Mermaid, which lays figures out in the live page), "Couldn't draw this diagram." over its source as a code block; the figure holds no link (a linked node is kept, its link dropped), image, HTML, script, animation or address in its style or attributes, and a diagram's own config can't turn on HTML labels or change the theme or its CSS; a finished answer keeps its drawn figure (no redraw when the answer ends); and half-written markdown (an open fence, a bold, a link) is closed while the answer is still coming; both builds make in-app hash routes and HTTPS destinations on exact hosts explicitly listed in the brand’s WebFetch setting clickable. An empty, missing or invalid list leaves all external destinations as text. External links and images wait for the complete answer. Unlisted images display text and listed images remain subject to the site’s CSP; Jump to latest appears when scrolled up mid-stream (see "Chat: scrolling")
  Covered:  e2e/conversation.spec.ts (including unlisted links in the completed answer), e2e/conversation-polish.spec.ts, e2e/brand-data.spec.ts, e2e/conversation-links.spec.ts (the demo's answer with the WebFetch setting seeded: a listed host's link is clickable in the finished answer, with a new tab and noreferrer; an unlisted host, or only its parent or a sibling listed, stays text), src/lib/product-flow.test.ts. Chat tests parts.test.ts, markdown-links.test.ts and markdown-links.property.test.ts cover WebFetch settings, the streaming gate, link parsing and exact-host matching; `src/screens/chat/markdown/` holds `streamed.property.test.ts` (any prefix of a document renders and keeps the link rules; live and done look the same), `markdown.differential.test.ts` (the old renderer's output on a corpus, with the intended differences pinned) and `build-support/markdown-entry.test.ts` (the renderer stays out of the entry chunk, and Mermaid out of both it and the renderer chunk); diagrams: the last two tests in e2e/conversation.spec.ts (asks for a diagram: the figure is an `svg[role=img]`, inside the column, Show source, and its source code block and figure text compute `font-variant-ligatures: none`; asks for "a diagram ... with links": the demo's hostile sample draws clean, its linked node kept, no request to its addresses, the figure kept when the answer ends), `diagram.test.ts`, `diagram.property.test.ts` (an open fence never draws, with effects), `diagram-engine.test.ts` (draws one at a time), `diagram-svg.test.ts` (hostile figures, jsdom), `diagram-config.test.ts` (the config lock, real Mermaid), `diagram-remount.test.ts` (a finished answer doesn't remount or redraw its diagram), e2e/diagram-states.spec.ts (a fence Mermaid can't parse shows "Couldn't draw this diagram." over its source and logs it; a theme change draws the figure again in the dark colours in the same card, and back), `src/agent/mock-diagrams.test.ts` (the demo's rough diagram fails Mermaid's parser, not the address check).
  Gaps:     the product's own setting (route 11) isn't driven through a browser: a product chat answer needs a container turn, so the link check runs on the demo's saved setting only; a link waiting for the finished answer is not browser-tested (the demo answer shows its link and last words in one step), only the streaming half by parts.test.ts; the product-side hide of per-message Delete and the thumbs isn't checked in a browser (it needs a product answer, a container turn)

Chat: steps, sources and the answer's own cards
  Path:     a finished answer in a chat (`#/chats/stuck`)
  Selector: `[data-steps]` (`TraceCollapsible` button, `aria-expanded`, and Details), `[data-steps-meta]`, `[data-sources]`, `[data-approval]`
  Expected: a finished answer has a collapsed Chain of Thought steps line above its card ("Checked Shopify and ShipBob · 6 steps", or "3 steps" with no check when no connected tool was read; a step that saved or sent something is not "checked") that opens, in place, nested `Trace` rows with tool logos or kind icons and durations, ending with Details and `[data-steps-meta]` (mode and duration only, no timestamp), the list growing from zero and never drawn at full height before its opening animation starts; while streaming, `[data-thinking]` builds progressive `Trace` rows with `AgentMark` and shimmer on the active step; the card ends with one quiet Sources pill ("{N} sources", chevron) that opens a list of internal tool records (no links, no numbered chips, and no pill when the answer cites nothing); a draft to approve is its own card after the answer's card, built on the Confirmation pattern (`Item` with the brand-tint `bg-draft-sheet`, the draft text in its own box, an "Open draft: <title>" link): a low-risk draft shows the main action (e.g. "Approve and send to ShipBob") and "Review and edit", a money or customer draft shows only "Review" (no one-tap approve; both open the review window), and once approved the card shows the approved line with Undo while it can be undone (`[data-approval]` stays on the card); full-shell Skyspace runs hero intensity on Today and blank New chat (with centered composer, 3-column Bento prompt cards and Routine dock, all in place from the first frame of a load: the composer never drops and jumps back) and softly dims behind messages in an active chat; the chat column is 880px
  Covered:  e2e/conversation.spec.ts, e2e/sample-data.spec.ts, e2e/conversation-polish.spec.ts, e2e/dots-and-today.spec.ts, e2e/dots-and-today-phone.spec.ts, e2e/new-chat-reload-layout.spec.ts, e2e/chat-writing.spec.ts (on the page clock: the live steps add one row per step, the newest running with its shimmer and the earlier ones done; the words show at least three at a time with nothing animating; the answer's text is about 620px and your bubble about 520px at 1440; an answer that cites nothing has its steps line and no Sources pill)

Chat: scrolling (Message Scroller, UI_BASE_V2 D1)
  Path:     a chat -> ask a question -> scroll up while it streams -> Jump to latest; Show more on a long message
  Selector: role "log" "Conversation" (`aria-busy` while an answer's words still come), its scroll box (`closest('.overflow-auto')`, role "region" "Messages"), `[data-scroll-anchor="true"]` (the newest question), button "Jump to latest"
  Expected: a chat opens at its last question (at the end when the rest fits); a new question (an ask, Regenerate, Retry, a queued one starting) settles near the top with a peek of the turn before, and its answer grows under it without moving it; once the answer fills the view the view follows the live edge; a scroll up (wheel, touch, keys) holds while the answer streams and shows Jump to latest, which goes back and follows again (pressed from the keyboard, focus moves to the composer as the button goes); opening Show more, an answer's steps or its sources holds the view; Show earlier messages loads above and the view keeps its place
  Covered:  e2e/conversation.spec.ts (scroll up holds, Jump to latest, Regenerate pins the question with no room below), e2e/conversation-polish.spec.ts (Show more holds the view), e2e/motion.spec.ts (MOTION=1 only: the question settles in the top 40%, the pinned question and the view never jump more than 4px, Jump to latest follows to the end)
  Gaps:     Show earlier messages keeping the place isn't browser-tested; a Retry that hides more rows than it adds (question, answer and note) doesn't pin the new question (Message Scroller only anchors a row added past the old count)

Chat: your message
  Path:     a chat -> ask a question (a long one, a reply, with files)
  Selector: `[data-chat-msg]` with `[data-slot=bubble]`, `[data-long-text]`, button "Show more" / "Show less" (aria-expanded, aria-controls), Copy message, Edit message
  Expected: your message is a Message at the end with a Bubble in the app's look (the `bubble` fill, rounded, the reading size, up to the prose measure); a long one shows eight lines with Show more on Bubble's collapsible; Copy and Edit sit beside it on desktop (hover or focus) and under it on a phone or touch screen; files show under it
  Covered:  e2e/conversation.spec.ts, e2e/conversation-polish.spec.ts

Chat: time markers
  Path:     a chat (`#/chats/refunds`), or a new question
  Selector: `[data-thread-marker="time"]` (a Marker separator inside the row it heads)
  Expected: a centred line with the time ("Today 8:03 AM", "Yesterday 8:03 AM", "Mon, Nov 16, 8:03 AM", "Nov 2, 8:03 AM", through `fmtMarkerTime`) before the first message with a time, before any block that starts an hour or more after the last time, and at a day change; the person's message time comes from the `turn.queued` frame (live), `at` on the stored message (history) or the chat's time (sample chats); answers' work rows show no time of their own
  Covered:  src/screens/chat/markers.test.ts (rules and properties: only before a block, never twice in a row, a day change always marks), src/screens/chat/view.test.ts (the question's time), e2e/conversation.spec.ts (one marker heads a new chat, none for a question a minute later), e2e/memory.spec.ts (the marker reads the demo's time after a reload)

Chat: model switch marker
  Path:     a chat -> Model: Smart -> Fast -> ask
  Selector: `[data-thread-marker="model"]`
  Expected: "Switched to <model label>" above an answer turn whose model differs from the answer before it (answers without a model don't count; a change inside one card isn't marked; a model the Models list doesn't name gets no marker, never a raw id)
  Covered:  src/screens/chat/markers.test.ts, e2e/conversation.spec.ts

Chat: queue and edit
  Path:     send two messages mid-answer, Edit a question
  Selector: queued message, "Editing" label, Retry
  Expected: queued messages wait and send in order, Stop pauses the queue, Escape in an edit restores the draft
  Covered:  e2e/conversation-polish.spec.ts

Chat: runs in the background
  Path:     start an answer -> open another chat or the Library -> come back
  Selector: sidebar running dot
  Expected: the whole answer is there once; deleting a chat stops its run and Undo brings it back with a stopped note
  Covered:  e2e/run-lifecycle.spec.ts

Chat: See all and management
  Path:     sidebar -> See all (`#/chats/all`)
  Selector: search box, row menu, Select
  Expected: search filters by title; rename, pin, copy link, delete with Undo, bulk delete; demo open-chat bar offers Export (hidden in product); a reload keeps changes until Reset demo
  Covered:  e2e/chats-manage.spec.ts, e2e/sample-data.spec.ts, src/lib/product-flow.test.ts
  Gaps:     the product-side hide isn't checked in a browser (the product-flow helpers are plain flags, so dropping a guard at its call site fails no test)

Chat: links
  Path:     `#/chats/<id>`, an unknown id or page
  Selector: URL
  Expected: Back and Forward move between chats; an unknown link lands where it would anyway and says so
  Covered:  e2e/cross-screen.spec.ts, e2e/mock-behaviour.spec.ts, e2e/state.spec.ts

Chat: mock answers
  Path:     ask a routine request or an off-script question
  Selector: routine row, suggestion chips
  Expected: a schedule and a time make one routine; an off-script question gets "can't answer from your tools yet" with chips
  Covered:  e2e/mock-behaviour.spec.ts

Chat: an action card in an answer (Stage 1 M2-H, the product; batches and admins cards, Stage 1 M3-U)
  Path:     a product answer whose agent proposed an action (the `ask` part); the demo's "VIP tags for big spenders" chat (its 450-change batch) and "Wholesale and gift tags" chat (a Needs a check, an ask card, a nudged ask card)
  Selector: `[data-action-card]` inside the answer's card
  Expected: the card reads itself (`action(id)`) and is the one Approvals shows (see Approvals above, batch and admins cards included); an `action.updated` for it in the followed run reads it again, one for another card or an older rev doesn't; a card it can't read says so; the full list loads with its first opening (a lazy chunk, outside Today's first load)
  Covered:  src/screens/chat/AskCard.test.ts, src/agent/http/actions.test.ts, e2e/actions-demo.spec.ts (the demo's batch in its chat, desktop and phone, both themes), e2e/asking-demo.spec.ts and e2e/asking-demo-phone.spec.ts (the demo's ask cards in their chat: Allow once and its hold, Always allow, It didn't go out, Pause in the hold)
  Gaps:     no product browser spec (it needs a container turn that proposes an action; see Gaps above)

Chat: a long job's progress, Cancel and result (Stage 1 M1-D, the product; demo PR 2, the demo)
  Path:     a product chat whose question became a long job, or the demo's seeded job chats (`catalog-audit`, `seasonal-restock`, `ad-spend-audit`) and typed long tasks; reload it, or open it from another tab
  Selector: `[data-job-status="running"]` (heading "Working on a long job", its last progress line and helpers, button Cancel job) and `[data-job-status="ended"]` (heading "Long job finished" or "Long job stopped") above the composer
  Expected: while the job runs, the row shows its last progress (or that it keeps going on its own, or waits for an answer to its question) and Cancel job (route 101) ends it at once, between turns or on a live turn, the row becomes the stopped card and the focus moves to its heading; once it ends, the card says how (done, its budget, the 8-hour limit, no progress, a failure, stopped, taken over) and how long it ran (never its cost, DESIGN.md section 1), until the person writes again; a polite status line says each change; the stored job (route 100) is read again when the followed turn or run ends, when the tab comes back, and every 30 s while a job runs that the tab follows no run of; the bell gets one notice per job. Turns the server wrote never read as the person's: a job's continuation shows "Your Inhouse agent carried on with this task by itself.", an action's resume "Your Inhouse agent went on once the action was settled.", a question's resume nothing, live and after a reload, never as a queued chip, and Try again never offers the server's text (none at all on an action's or question's resume); a question that became a job shows no failure or "You stopped" for its limit or the server's cut, whatever events land before its job starts, nor does a continuation (or a question's resume inside the job) that carries on, is retried or ends for its budget (its card says so); a person's Stop, Cancel or new message still says "You stopped"; the agent's history tools leave the server's notes out. In the demo: `catalog-audit` shows a seeded running job with 2 helpers working, answers follow-ups while keeping the job running, and Cancel ends it and adds a bell notice (`A long job stopped`); `seasonal-restock` shows a finished 2 h 14 min job with two carry-on notes; `ad-spend-audit` shows a job stopped at its budget; regenerating any of these seeded opening questions replays its seeded opening answer; a typed long task stops its opening turn at its step limit and promotes to a long job on the demo clock, stepping helper counts from 2 to 0 (respecting `s:job_cap` when set at or below $1.45)
  Covered:  src/screens/chat/job-view.test.ts (with a property over event orders), src/screens/chat/job-status.test.ts, src/screens/chat/view.test.ts, server/do/brand-agent/job-rows.test.ts, src/agent/contract/agent.contract.test.ts (`job`, `cancelJob`), src/agent/mock-jobs.test.ts, e2e/jobs-demo.spec.ts (desktop, both themes, axe), e2e/jobs-demo-phone.spec.ts (phone, both themes, axe), e2e/visual.spec.ts, e2e/real/job-card.spec.ts (routes 100 and 101 answered by the spec; axe in light and dark, desktop and phone), e2e/api/jobs.spec.ts (sandbox deploy: a cut turn becomes a job, the tab closes, a container is killed mid-step, one result and one notice; Cancel between turns and on a live turn), e2e/api/job-soak.spec.ts (sandbox deploy, named runs only: the 2-hour job)
  Gaps:     a job started from another tab while this one has the chat open and shows no job appears on the next open or reload (the 30-second read and the read on return to the tab run only while a row shows); container survival across reloads and multi-hour timing use seeded stand-ins in the demo

Chat: the product's chat (real client)
  Path:     product build on the test build or the sandbox deploy -> sign in as a seeded member -> a chat -> send, reload, open a second tab
  Selector: composer, Send, Stop, the pause control, `#/usage`
  Expected: the answer streams from the scripted model; a reload or second tab reattaches to the live run from its cursor; send, interrupt and stop act on the turn by id; one writer per chat; pause stops new and live runs and resume starts nothing; history, search, memory notes and attached files come from the server; the Usage page matches the ledger and a reached cap refuses the turn; a socket without a valid session, a wrong `Origin`, or a removed member is closed
  Covered:  e2e/api/chats.spec.ts, e2e/api/runs.spec.ts, e2e/api/socket.spec.ts, e2e/api/live-turns.spec.ts, e2e/api/pause.spec.ts, e2e/api/attachments.spec.ts, e2e/api/memory.spec.ts, e2e/api/usage.spec.ts, e2e/real/socket-csp.spec.ts, e2e/real/composer-no-models.spec.ts, e2e/real/start-errors.spec.ts (the specs that need a run: the sandbox deploy only)

## Library

Library: browse and filter
  Path:     Library (`#/library`)
  Selector: tabs, places panel, search, view switch
  Expected: tabs and places filter with matching counts; search has an empty state with Clear; masonry, grid and list show the same files
  Covered:  e2e/library.spec.ts, e2e/library-polish.spec.ts

Library: viewer
  Path:     Library -> open a file
  Selector: viewer window, link back to the source
  Expected: the viewer opens, its link goes to the chat, routine or approval, arrow keys step through files, Back closes it
  Covered:  e2e/library.spec.ts, e2e/library-polish.spec.ts, e2e/page-details.spec.ts

Library: select and delete
  Path:     Library -> Select -> Delete
  Selector: confirm dialog, toast "Undo"
  Expected: delete asks first, Undo restores, the delete survives a reload
  Covered:  e2e/library.spec.ts, e2e/cross-screen.spec.ts

## Routines, Activity, Tools, Skills, Usage

Routines: details and actions
  Path:     Routines -> a routine
  Selector: row switch "<name> on or off"; the side panel: name and what it does, the schedule card (schedule sentence, next run, the same switch, one "how it works" line), Run now, Edit in a chat, "More for <name>" (Delete), list "Last runs" (`data-run-line`: an outcome icon, "Today, <time>" or "<weekday>, <date>, <time>", one plain line, Steps when the run has steps), Made by
  Expected: the panel leads with the schedule sentence and the next run; its switch replaces Pause, says "Off. It won't run until you turn it on." when off and agrees with the row; while the agent is paused both switches still show the routine's own on or off (a click saves the other one) and the pause shows as "Paused" for the next run; Last runs are the routine's own runs from `GET /api/routines/:id/runs` (route 86), newest first, at most 20, never matched from Activity by name: each shows when it ran, done, failed, skipped or running, and one plain line with no run ids, timings, costs or codes; a routine with none says "Not run yet."; a list that can't load says so with Try again (announced; a failed recheck keeps the list); while a run is going the open panel rechecks every 15 s for up to 10 minutes, not while the tab is hidden and never for the Inhouse team; a run stopped on purpose reads as skipped, not failed; Run now lands at the top of Last runs ("Run now · <result>", or "Run now" while it runs; the demo's Run nows finish at once) and survives a reload; Steps opens the trace; Delete (in More) asks and Undo works; all of it survives a reload. No build has stages (Stage 1 M2-I; the demo since decision A13): a routine is never locked and names no stage
  Covered:  e2e/page-details.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts, src/screens/routine-switch.test.ts, src/state/routine-run-lines.test.ts, src/agent/mock.routine-runs.test.ts, src/agent/http/routines.test.ts, server/api/routines.test.ts, server/routines/store.test.ts, e2e/api/routines.spec.ts (route 86), e2e/real/routine-last-runs.spec.ts (the failed, skipped and done icons and lines, and the error line with Try again, on the test build with route 86 answered by the spec)
  Gaps:     no browser spec ends a real run in failure or skipping (the demo's sample runs all finished, and e2e/real/routine-last-runs.spec.ts answers route 86 itself)

Activity: log
  Path:     Activity
  Selector: search "Search activity", radiogroup "Filter activity" (All, Needs you, Changes), a section per day, rows (`data-activity-row`: one icon, the sentence, the time on the right)
  Expected: rows look like All chats' rows (the same icon on every row, no per-kind colours or status words); every time sits on one line; the tabs and the search filter the days, with an empty line for none; the Klaviyo line takes its date from the data
  Covered:  e2e/sample-data.spec.ts, e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts

Activity: actions (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Activity (after an action was answered); the demo -> Activity (its sample cards, one sent under Sam's Add stock permission)
  Selector: section "Actions" above the days, rows `[data-activity-action="<state>"]` ("{title}. {where it got to}", the time), button "Stop allowing this: {title}"
  Expected: the newest 20 actions, under All and Changes (not Needs you) and narrowed by the search; a member's action, seen by an admin, says whose ("Dana Kim said no."); "Stop allowing this" shows only on an action that ran under a permission (the card's `permissionId`, #655) the viewer may remove, and, after asking ("Stop allowing this?", naming the permission and, for a teammate's, whose), removes it; with no actions nothing is added
  Covered:  e2e/real/actions-ui.spec.ts, e2e/asking-demo.spec.ts (the demo's Stop allowing this), src/screens/activity/action-rows.test.ts, src/screens/approvals/agent-asks.test.ts

Activity: a line's side sheet
  Path:     Activity -> a row
  Selector: dialog named by the line (440px on the right, a bottom sheet on a phone): status ("Needs you" in amber, "Needs a look", "Done", "Checked") and "{day}, {time}", the title, one paragraph, one action ("Review the draft" or "Undo"), toggle "How your agent worked it out", Close
  Expected: the open row is selected; the paragraph joins why, result and who in plain words, with no timings, costs or the word "trace"; Review the draft closes the sheet and opens the review window on that draft, and closing that window gives focus back to the row; Undo takes the change back; the steps toggle lists plain step sentences (at least one line shows them); Escape or Close gives focus back to the row
  Covered:  e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts, src/screens/activity/plain-steps.test.ts

Tools: list and pages
  Path:     Tools (`#/tools`) -> a tool
  Selector: search, Pause access, Reconnect, Request a tool, "Connect by address" (the Inhouse team only, product only)
  Expected: when the tools connected by address couldn't be read, a line says so plainly under the toolbar (`[data-connections-unreadable]`: "We couldn't read the tools connected by address, so they aren't listed here. Reload to try again."); pausing or disconnecting changes the count, the tool page (Read, Draft, Access) and the composer alike; connected tools with no recorded `lastRead` (`ms <= 0`) read `Connected` on Today and Tools lists and `Not yet` for Last read; Pause access has Undo and Resume brings it all back; Request a tool opens the team window; a catalogue tool's Request (Add a tool) shows "Requested" and a toast starting "Request sent" (the product's once the server has it), stays "Requested" after a reload, and the toast's Undo withdraws it (the product withdraws through route 83)
  Covered:  e2e/data-states.spec.ts, e2e/page-actions.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts, e2e/api/connect.spec.ts, e2e/api/tools.spec.ts, e2e/real/tools-return.spec.ts, e2e/real/tools-catalogue-request.spec.ts (a Member's Request on the catalogue's Slack, with the Request buttons counted from `GET /api/tools`' catalogue, not assuming Slack is its only tool: route 81 "Connect Slack", no toast while the request is held at the browser and the toast once the server has it, Requested after a reload, Undo withdraws through route 83), e2e/ship/connectors.spec.ts, e2e/ship/memory-skills.spec.ts (S8), src/state/derive.tool-history.test.ts

Tools: connect a tool by address (Stage 1 M4-U1; the Inhouse team's, product only)
  Path:     Tools (`#/tools`) -> "Connect by address" (`#/tools/connect`; a connection already prepared is `#/tools/connect/<slug>`, which is also where a sign-in's return lands, because the callback sends it to `/tools/mcp` and the page left the connection's id in the session, `inhouse.connect-pending`, before it went). Routes 160 to 169
  Selector: the page's h1 ("Connect a tool", then "Connect <name>"), the ordered list "Steps to connect the tool" with four steps (`[data-step=address|signin|review|connected]`, each `data-state` done, now or todo), labelled Address, Sign in or Add the key (or Built connector), Review the tools, Connected; field "Address" and Check address; the notice (`[data-connect-notice]`) with Copy details; buttons "Sign in at <host>", "Let the Admin sign in", "Let the Admin add it", "Check and save key", "Save app and sign in at <host>", "Start a built connector", "Not now", "Continue to the tools", "Confirm and connect", "Back to Tools"; fields "API key" and "Client secret" (type password), "Header name", "Before the key", "Name"; rows (`[data-tool]`) with a checkbox "<tool>: only reads" and a button "Show what the agent reads for <tool>"; the opened text `[data-model-text]`
  Expected: the entry shows to the Inhouse team alone (`me().can.editTechnical`), beside Request a tool, and never in the demo; an Admin or a Member who opens the link is told "Your Inhouse team connects tools." and gets no field. The ladder shows the whole road at every step. Step 1 takes an address (a bare host gets https; http or a query is refused in words at the page and never asked), asks it with no login and says in one line what is asked ("Asking <host> what it needs. No login is sent."). Every refusal is one sentence of ours from the fixed list (`app/shared/connect-reasons.ts`) with its short name for the team and Copy details (title, sentence, reason, host and time only), the address left to fix; a switch that is off, a route not built and a network failure have their own sentences; nothing from the server or the tool is shown. A sign-in names the login page's host first, in the words and on the button, before anyone leaves; Sign in prepares the connection and goes to the address route 165 gave only when it is https and its host is the one the step named (else a plain failure, and no id is left in the session); "Let the Admin sign in" or "add it" prepares it for the Admin and starts nothing here; a login server that takes no Inhouse app asks for a Client ID and secret first. A key goes through a write-only field (dots, no reveal, emptied as it is sent), is shown with where it goes (`Authorization: Bearer <key>`, editable before the first save, the hub's header rules checked first) and sent only to the credential route, checked with the tool before it's saved. An address that needs no sign-in goes straight to the review. The review lists the tools the server calls read-only under Reads and the rest under Writes (the two lists keep that grouping while the boxes decide); each row opens to the stored description word for word, as plain text, and the stored input schema as JSON (`[data-model-schema]`: every argument description, nested or past the 12th included); Confirm sends every shown tool once at the hash it was shown at, as a read when its box is checked and a write otherwise; a changed list (a conflict) is read again with a sentence; tools the hub left out are counted, never listed or sent. Connected says how many reads and writes were confirmed. An address with no MCP server offers the built connector choice (Start files a connector binding; "not ready yet" is told in words; Not now goes back). The page's code loads on first use, never with Today
  Covered:  e2e/real/connect-ui.spec.ts (desktop and phone, light and dark, axe and a screenshot of each state: the entry for the team and not an Admin or a Member, the unreadable line, the quiet line and each refusal, the built connector card, the key path from the pasted address to Connected with the key's canary scan, the open path, the sign-in step's host-first words with route 165 answered at the browser, the return to the connection's page, the Admin's ask, the registered-app card), src/screens/tools/connect/ConnectTool.test.ts, src/screens/tools/connect/flow.test.ts, src/screens/tools/connect/words.test.ts, src/screens/tools/connect-return.test.ts, src/agent/mock.connections.test.ts, build-support/connect-page-lazy.test.ts, build-support/connect-known-servers.test.ts
  Gaps:     route 165 (the sign-in's start) is M4-X's and still answers "not built", so the sign-in path's real round trip to Connected isn't run yet (the spec answers route 165 at the browser); a built connector's real run is M4-J's (its choice is component-tested); the page shows no account name ("Signed in as": no route carries it); Open <tool> after Connected waits for the tool page (M4-U2a): Back to Tools goes to the list; no demo (D3, M4-U2b adds its behavior): the demo's calls are refused

Tools: connected by address (Stage 1 M4; the server side)
  Path:     `GET /api/tools` lists each connection under `details["mcp:<slug>"]`, routes 160 to 171
  Expected: the hub keeps each connection's tool snapshot (route 168: the stored text the model reads, refreshed first when its list is stale); every new tool is `new` and never used until the Inhouse team confirms it `read`, `write` or `off` by name, hash and generation (route 169, `ifRev`); a tool whose definition changes is hidden (`changed`) until confirmed again, one that leaves is `gone`, one past the bounds `rejected`; a list that can't be refreshed blocks every call and marks nothing gone (the connection shows `unavailable`). The copy is synced when the Tools page loads, at each turn's start and every 5 minutes on BrandAgent's sweep; the page's `connection.changed` counts the hidden changed tools; each change gives one Activity line ("connection.tool_changed") and, for a confirmed tool now hidden, one bell notice to the admins ("A connected tool changed. Your agent won't use it until the Inhouse team reviews it"). M4-T: the agent's read list (`/hub/`) holds each confirmed, unhidden `read` tool of a live (or `unavailable`) unpaused connection, as `<slug>_<tool>`, with our line naming the connection before its quoted description; a write, new, off or hidden tool never runs there; its answers come framed as outside data; a call to an untrusted connection carrying another tool's data is refused in plain words before anything is sent ("too long" for arguments the leak check can't read); routes 71 and 72 take a connection's id (pause hides its tools; an open connection has nothing to disconnect) A confirmed write tool's call (Stage 1 M4-W2, `mcp.tool.call`; off in every deployable build by `MCP_WRITES_ON`, on in the test build) is an exact card any admin answers, its guardrail `unreviewed`, never covered by "Always allow"; its card names the tool and the connection and lists every argument; a sixth waiting one in a chat is refused; it goes out once after the hold, and a trust flip, a confirm, a changed tool or a pause during the hold stops it (it fails, nothing sent)
  Covered:  e2e/api/mcp-writes.spec.ts, server/egress/mcp-writes.test.ts, hub/connections/write-call.test.ts, e2e/api/connections.spec.ts, e2e/api/connections-tools.spec.ts, e2e/api/mcp-reads.spec.ts, e2e/api/code-run.spec.ts, hub/codemode/code-run.workers.test.ts, hub/codemode/{tools-binding,code-script,isolates,script-bytes}.test.ts, hub/codemode/caps.property.test.ts, hub/connections/read.test.ts, hub/connections/names.property.test.ts, hub/registry/connections.test.ts, server/egress/hub-reads.test.ts, server/api/tools.test.ts, server/db/tool-connections.test.ts, server/db/tool-connection-tools.test.ts, server/db/tool-connections.property.test.ts, server/api/tool-connections/{registry,tools}.test.ts, server/do/brand-agent/connections-sync.test.ts, hub/connections/{snapshot,drift}.test.ts, hub/connections/hash.property.test.ts
  Gaps:     the connect screens are M4-U1's (above); the tool page, the Admin's step and the demo are M4-U2a and M4-U2b; the write's card shows on Approvals as a generic exact card until M4-U2b's variant; the notice opens Activity, since a notice can't link to an `mcp:` tool key yet

Tools: Slack channel
  Path:     Tools -> Slack
  Selector: Slack row
  Expected: its own page with channel details and no tool abilities; before Act it says "included from Act"; Back returns to Tools
  Covered:  e2e/slack-channel.spec.ts

Skills: list
  Path:     Skills (`#/skills`)
  Selector: tabs "Show skills" (All, By Inhouse team, By your team), search, "Create a skill", skill rows, the "Request a skill" link under the list
  Expected: search filters the list; a row opens the skill's page; Create a skill opens a new chat holding `Create a skill that ` (the agent's Skill Creator makes it with the person and saves it with `skill_save`, live for the team at once); a brand skill's row says "Made by <name>" (or "Made by a former member" once the maker's personal data is deleted); Request a skill opens the team window on New job; the product lists the five built-ins (dataviz, PDF, Word, Spreadsheet and Skill Creator), then the brand's own from `GET /api/skills` (read again each time the page opens, and after every run; the Inhouse team reads the list without a grant) with no Off badge
  Covered:  e2e/page-details.spec.ts, e2e/sample-data.spec.ts, e2e/ui-round-3.spec.ts, e2e/api/skills.spec.ts, e2e/api/brand-skills.spec.ts, src/agent/http/skills.test.ts, e2e/ship/memory-skills.spec.ts (S6, S7, S9, S10)

Skills: a skill's page
  Path:     Skills -> a skill (`#/skills/<slug>`, a link the app keeps, one per skill: the Inhouse team's keep the plain slug and a team-made skill with the same name gets "-2"; an unknown slug goes back to Skills once the skills have loaded)
  Selector: link "Skills" (back), the h1 with the icon tile (and the demo's Off), Try in a chat, the try-it strip (`data-skill-try`), "Instructions" (the skill's body as clean text), complementary "About this skill" (Made by, Who can change it, Used; Tools it reads, Used by); a brand skill its maker or an admin may change: "Edit in a chat", and "Delete skill" in "More for <name>" with the "Delete skill" window; demo only: "More for <name>" (Turn off, Turn on)
  Expected: every one of the 9 sample skills has a full body (When to use, Inputs, Steps, Safety, What you get); Try in a chat starts a new chat holding `Use the "<name>" skill: `; the strip asks its example; turning a skill off shows "Off" and survives a reload; the product reads the instructions from `GET /api/skills/:name` (frontmatter dropped, rendered by the same Streamdown renderer in its page look, with larger type; images stay text there; dataviz shows our own summary; the Inhouse team reads a skill's text only under a live grant) and shows no "Works from" and no stage tag (Stage 1 M2-I; the demo too since decision A13) and no "Used" when there is none; "Made by a former member" shows when the maker's personal data was deleted; "Who can change it" says "<maker> and admins" for a brand skill ("Admins" once the maker's data is deleted) and "Inhouse team" for ours; Edit in a chat opens a new chat holding `Change the "<name>" skill: ` (the demo saves the change and dates it); Delete skill asks in the page's own window (Cancel keeps it and gives focus back to More, which opens the menu again at once), then deletes at the skill's rev, goes back to Skills and says so; a concurrent deletion keeps the skill out of the list, and a refused deletion preserves any other skills refreshed while it was pending; another member (and, after maker deletion, non-admin members) sees neither; ours have no Edit, Delete or Versions; the demo's sample skills, routines, tools, Activity, bell and Library promise no act the product can't take (no drafted email, purchase order or ticket reply; the reorder, late-order and ticket skills find and suggest), and name no stage
  Covered:  src/agent/sample-words.test.ts, e2e/page-details.spec.ts, e2e/ui-round-3.spec.ts, e2e/api/brand-skills.spec.ts, src/screens/skills.test.ts, src/shell/route-sync.test.ts, src/agent/mock.brand-skills.test.ts, src/agent/http/skills.test.ts, server/brand-skills/store.test.ts, e2e/ship/memory-skills.spec.ts (S9, S10)

Usage
  Path:     account menu -> Usage (it isn't in the sidebar; the palette lists it)
  Selector: month picker, daily bars
  Expected: totals agree in every breakdown; bars are one tab stop with arrow, Home and End; a cap below spend shows the capped state; product loading waits (`Loading usage.`) and failed reads show `LoadError` with Retry; `usageSummary` uses the real month length from `monthKey` and guards empty `daily` arrays and `$0` caps without `$NaN`. In the product a routine's turn (a turn in a chat the Inhouse system owns) counts as a job run: Jobs run counts it (one run per chat, so a run that parks on a question and resumes is still one run, while its spend counts every turn), the Job tab lists one row per routine with its spend and runs, the routine's chat counts as a conversation (Conversations = Questions asked + Jobs run when each person's chat holds one question), and it is not a question and not a row on the Person tab, so Person and Job together add up to the month's spend and Model alone does too; the product has no Tool tab (the demo keeps it)
  Covered:  e2e/app.spec.ts, e2e/page-actions.spec.ts, e2e/edge-cases.spec.ts, e2e/api/usage.spec.ts, server/usage/api.test.ts, src/lib/product-flow.test.ts, src/state/usage-summary.test.ts
  Gaps:     a past month can show "Other routines" in place of a routine's name: routine slots are deleted after the steps retention period while usage turns are kept, so the name can no longer be found; a run whose first turn is in an earlier month also shows there (follow-up filed)

## Settings

Settings: menu
  Path:     Settings (`#/settings/<page>`), the menu beside the app's sidebar (on a phone the menu is the first screen)
  Selector: search "Search settings", groups You (General, Memory, Always allowed), Agent (Inhouse agent, Models, Team memory, What the agent can do), Spending (Spending cap), Team (Members; Slack notices when Slack is connected), Workspace (Data and access, Audit log); a lock button "Admins change these" on a team group's heading
  Expected: five groups, each announced by its heading, in this order, the same in the product and the demo (decision A13, option B: the demo has no stages either); What the agent can do is under Agent for an Admin and the Inhouse team, never a Member (Stage 1 M3-C; in the demo since the demo catch-up's PR 3, where "View as" Member takes it away); Who approves what, Run limits, Notifications and Stage and plan are gone from both (Stage 1 M2-I; the demo with A13): a link to one lands on General with "That page doesn't exist. You're on General."; the command palette lists the same pages; Slack notices appears only when Slack is connected (`hasSlack`); search filters pages and rows (a page's matching rows show under it) and "No settings match" shows for none; for someone who can't change brand settings (a Member, test build) every team group's heading has the lock with the tooltip "Admins change these", and an Admin (and the demo) sees none
  Covered:  e2e/sample-data.spec.ts, e2e/navigation.spec.ts, e2e/ui-round-3.spec.ts, e2e/real/settings-lock.spec.ts, e2e/real/product-settings.spec.ts, e2e/real/ceiling-ui.spec.ts, src/screens/settings/settings-registry.test.ts, src/screens/settings/slack-page.test.ts, src/screens/settings/product-settings.test.ts, src/screens/settings/ceiling-words.test.ts

Settings: dropdowns and fields
  Path:     Settings -> any page
  Selector: dropdown, text field, search
  Expected: a dropdown opens a real list, works by keyboard, Escape cancels; a pick survives a reload and Reset demo clears it; text fields save and show in the account menu
  Covered:  e2e/sample-data.spec.ts, e2e/menus.spec.ts

Settings: Inhouse agent web tools
  Path:     Settings -> Inhouse agent
  Selector: switches "Search the web" and "Read web pages", choice "Websites it may open" (Any public website or Only the websites listed) and, once a list is saved, its list field
  Expected: the two switches are brand settings (`t:websearch`, `t:webfetch_on`): an Admin or the Inhouse team flips them, a Member reads them as text and the server refuses a Member's write (403); Search the web is off by default, Read web pages on; off means no web request at all (the web egress reads `t:webfetch_on` before every hop, so a session already running and a redirect under way stop too, with zero DNS or page calls, and the model route refuses a web search tool), and a chat or routine turn resolves `webSearch: false` and no fetch host; which websites it may open stays the Inhouse team's (an Admin reads the list as text and can't widen it); how far reading reaches (Stage 1 M3-F, N29; the default flipped by M3-J) is the Inhouse team's `t:webfetch_mode`, set through the API only: with no mode set, a brand that never saved a host list (no `t:webfetch` row) reads any public website (`open`) and a brand that saved one reads only its hosts (`list`), and a list saved empty on purpose blocks every website (#744); set to `list`, only the listed hosts and an empty list blocks every website; set to `open`, any public website; any other stored mode, or a host list that breaks the rule, is `list` (fail closed); `open` keeps every other check of the egress (the off switch, scheme, port 443, no address literal, the private-address block after DNS, and the leak check before DNS on every hop of a redirect); the Inhouse team sees the three states on the row (#754): a choice that reads "Any public website" while no list was ever saved (the list field is not shown), and "Only the websites listed" once one is saved, with its list field below (an empty list means no website); choosing the list saves it empty at once, which blocks every website until hosts are added, and choosing Any public website again deletes the saved list, after a question when the list has hosts in it ("Allow any public website?" / "Allow any website"); with a mode saved through the API the choice shows what the server decides (`webFetchMode`: `open`, or `list` for any other mode, a mode `list` with no list included) and is read-only, with "Set by the Inhouse team: ..." under it (the list field is hidden when it is `open`); a routine turn reads a stored mode or host list that doesn't parse, even beside a valid `open` mode, as no website, never as open (#755, #763); the rows' words follow the mode ("Any public website is allowed. Choose \"Only the websites listed\" to allow just some, or none." with no mode and no list saved, "Leave empty to block all websites" once a list is saved or with `list`, the list unused with `open`; an invalid stored mode reads as `list`, #745) and the read-only list reads "Any public website" exactly when the server reads it as open (the words and the server both decide with `webFetchMode`), else the hosts or "No websites"; a web search value stored while it was a technical setting keeps its value and rev. In the demo: the web switches and host list (`t:webfetch`) change the agent's answers to web lookup and competitor pricing questions (`mock-script.ts`) by the product's own rule (`webFetchMode`): a list never saved reads any public website (never an address, a local name or a name without a dot), a list saved empty reads none, alongside the seeded `competitor-prices` chat with web steps and sources; regenerating a seeded web chat's opening question replays its seeded answer
  Covered:  server/egress/web-switches.test.ts, server/api/resolve-turn.test.ts, server/api/runs.test.ts, server/api/settings.test.ts, server/egress/webfetch.test.ts, server/egress/leak-open.test.ts (the mode a brand gets, and the forced-fetch leak case run through the egress as a new brand has it), runner/test/guards/options.test.ts, src/screens/settings/hosts-field.test.ts, src/screens/settings/web-and-spend.test.ts, src/agent/mock-jobs.test.ts, evals/exfiltration/open-fetch/egress.test.ts, e2e/jobs-demo.spec.ts, e2e/api/web-switches.spec.ts, e2e/api/egress-leak.spec.ts (sandbox, open mode), e2e/api/leak-open.spec.ts (sandbox, named only), e2e/real/product-settings.spec.ts (including the Inhouse team choosing the list, saving it empty from a brand with a list, and going back to any public website)
  Gaps:     no container run proves a scripted WebFetch is refused with the switch off (the network-seam unit test does); the open default is proven on the live path by the forced-fetch leak case (`e2e/api/leak-open.spec.ts`, sandbox, named only), not by a paid model run: paid run 1's model never tried a fetch

Settings: Models
  Path:     Settings -> Models
  Selector: effort picker, on switch
  Expected: Max, Smart (default), Fast, Instant; switching one off hides it; effort persists; one "How hard it thinks" caption sits over the pickers
  Covered:  e2e/models-and-scroll.spec.ts, e2e/pages-polish.spec.ts

Settings: Members and approvers
  Path:     Settings -> Members
  Selector: role control, Remove
  Expected: a one-person team is headed "1 person"; a member is an Admin or a Member, never labelled "Approver", and the Members page says nothing about approval rules (Remove's question and a removed member's toast don't mention them); removing Admin asks first; a wrong cap shows why and isn't saved
  Covered:  e2e/page-details.spec.ts, e2e/edge-cases.spec.ts, e2e/cross-screen.spec.ts

Settings: Slack notices
  Path:     Settings -> Slack notices
  Selector: channel rows "#<name>" with Remove, dropdowns "Add a channel" and "Alerts channel", rows "For now" (Stage 1 M2-I, and the demo since A13: the agent's notices reach the bell, Inhouse's own alerts post to the alerts channel, M2-N), "While Slack is paused", "Who can read them"
  Expected: an Admin or the Inhouse team adds a public channel the connected Slack account is in, removes one (asks first) and picks one alerts channel; shared and non-member channels aren't offered; a Member reads the list and the rules only; while Slack isn't connected or is paused the picker says so with Try again; a stale save shows the latest list. In the product (Stage 1 M2-N, Q3 = A), the agent's post to a listed channel (`notification_send`) follows the same rule as any Slack post: it goes through the outbox as `slack.channel.post`, waits for its person's OK as a card unless a live grant covers that channel (then it posts after the hold), and goes to the run person's bell while Slack posts are off (every deployable build, N2), or while Slack isn't connected or no one can approve it, with the agent told it didn't go to Slack; a brand Admin marking a channel for alerts gives the brand's grant to post there (the list's API shows it on the alerts channel with its scope and daily limit; moving the mark off takes it back; the Inhouse team's mark, or a mark while the operation is off or Slack isn't connected, gives none), and the server's own fixed notices (an approval is waiting: a new card; a routine failed) post to the alerts channel without a card (a Slack copy with the template's title and a link, never a card's lines; once per card or run slot; nothing without an alerts channel or Slack). Stage 1 M3-C (N27): the list says whether posting is on (`posting`, with the daily limit a mark would give: the smaller of the grant's own 50 and the Inhouse ceiling's daily maximum); in the product, while posting is on, the Alerts channel dropdown says "Marking this channel lets the agent post here without asking, up to N posts a day. Approvals, questions and problems post here too." and an Admin's new mark asks "Mark #<name> for alerts?" with the same words before it saves; while posting is off it says that only "once posting is switched on" and shows no limit; the Inhouse team is told its mark gives no permission; the alerts channel's row says whether a standing permission exists now (with its daily limit), and a "Standing permission" row follows it: for an Admin a button "Open Always allowed" (where it is removed), for anyone else a line that an admin can remove it. In the demo (since the demo catch-up's PR 3) the page says the same: the demo's list carries `posting` (on, 50 a day) and the alerts channel's `permission`, and the person is an admin, so their mark asks "Mark #ops-alerts for alerts?" and gives the standing permission for the whole team, which Always allowed lists ("For the whole team") and Remove takes off the channel again; moving or taking off the mark ends it; the list lives until a reload. A fresh demo lists #ops-alerts with posting on (#653), and unlisting it takes away the permissions to post there and sends a post in its hold back to waiting ("The channel isn’t listed any more, so this needs your OK again.")
  Covered:  src/screens/settings/slack-page.test.ts, src/agent/mock-actions.test.ts (the demo's unlisted channel), src/screens/settings/slack-disclosure.test.ts, src/agent/http/notifications.test.ts, server/notify-slack/routes.test.ts, server/notify-slack/send.test.ts, server/notify-slack/alerts-notices.test.ts, server/mcp/tools/notifications/send.test.ts, server/outbox/write-safety.property.test.ts (the notice steps), e2e/api/notify-slack.spec.ts, e2e/api/ceiling.spec.ts (the list's `posting`), e2e/real/ceiling-ui.spec.ts (the disclosure, the question and the standing permission row, desktop and phone, axe in both themes), e2e/questions-ceiling-demo.spec.ts (the demo's disclosure, the mark and the permission it gives; desktop, axe), e2e/visual.spec.ts (act-settings-slack)
  Gaps:     on a phone the Alerts channel dropdown is read-only (a team setting), so its words and the question are checked on desktop; the phone run reads the result

Settings: Team memory
  Path:     Settings -> Team memory
  Selector: buttons "Forget", switch "Ask before saving a team rule", button "Teach in a chat"
  Expected: usable at every stage (no stage tag), with a "Waiting for your OK" section for an Admin in the product (Approve, Reject after asking; a stale Approve is refused and says what the rule is now); Forget removes a line with an Undo toast and the Inhouse agent page's count follows; the switch turns off; both survive a reload and Reset demo clears them; Teach in a chat opens a new chat holding "Remember that "
  Covered:  e2e/settings-team-pages.spec.ts, e2e/ship/memory-skills.spec.ts (S2 to S5), e2e/support/memory-scenarios.test.ts
  Gaps:     on a phone a team page is read-only, so S5's phone run turns Ask off through the API and checks the page shows Off; the ship spec doesn't show a routine's team fact waiting while Ask is off (not recorded yet; the store's tests prove it)

Settings: Always allowed (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Settings -> Always allowed (`#/settings/you-permissions`); the demo, the same page (Sam's Add stock and Dana's posts to #ops-alerts, and what Always allow makes)
  Selector: section "Done without asking", rows `[data-permission]` (title; "{tool} · {scope} · Up to N {units} a day, M at a time" (Stage 1 M3-U: the day under the Inhouse team's ceiling and the largest single call, never above the ceiling's), and "For {name}" on a teammate's), button "Remove: {title}", the question "Stop allowing this?"
  Expected: a member sees their own permissions, an admin everyone's; Remove shows only where the permission's `can.remove` says so, asks first, sends the rev it read and shows the list after it with a toast; a stale Remove says "This permission changed first. Here it is now." and reads the list again; none: "Nothing yet. When you choose Always allow on an action, it shows here."; usable on a phone (a You page, not read-only); the Inhouse team has no Always allowed (not in its menu or the command palette, and the page reads nothing)
  Covered:  e2e/real/actions-ui.spec.ts, src/screens/approvals/agent-asks.test.ts, src/screens/settings/product-settings.test.ts

Settings: What the agent can do (Stage 1 M3-C, N26; the demo since the demo catch-up's PR 3)
  Path:     Settings -> What the agent can do (`#/settings/team-ceiling`), in the test build and in a deployable build (the Inhouse team's Change button, since M3-J); the demo -> the same page (the admin's read-only view)
  Selector: section "Actions in your tools", rows `[data-ceiling="<operation>"]` (title; "{tool} · On|Off"; what it does; its limits, one line each, only the ones that apply, a money limit (a refund) as money in the connected shop's currency and typed in its major unit, or in the currency's smallest unit while no store names one; who approves it and which guardrail applies), button "Change: {title}", the window "Change: {title}" (switch "Let your Inhouse agent do this", the limit fields, "Save changes")
  Expected: every write operation in the server's table, off with its suggested values until the Inhouse team sets a row; the Inhouse team changes one operation's switch and limits at the rev it read (route 151): a value outside its bounds says which and isn't sent, a lowered limit or a switch turned off warns first that it ends every Always allow for it, a save shows the row after it with a toast, a stale save says someone changed it first and shows the latest; editing is on in every build (`CEILING_EDIT_ON` is true since M3-J, after paid run 3 showed zero bypasses), so the Inhouse team gets the Change button in a deployable build as in the test build; an Admin reads it with "The Inhouse team sets these." and no Change button, and the server refuses an Admin's change `admin_read_only` (403, the access matrix); only if the switch is turned back to false (the kill switch) does the Inhouse team read "Changes are switched off in this build." with no Change button, and the server refuses every change `writes_off` (403); a Member has no menu entry, the server refuses them the read (403), and a link to it says "Only admins and the Inhouse team can see this."; every change writes one `ceiling.changed` audit line with the old and new values, in the same batch; lowering any value raises `lowered_rev`, so the permissions made under the old values cover nothing; only `server/permissions/ceiling.ts` writes the table. In the demo the page is the admin's read-only view of all seven operations, each on at the values the server suggests (server/outbox/demo-parity.test.ts holds the rows equal to the server's): "The Inhouse team sets these.", no Change button, a change refused `admin_read_only` as the server refuses an admin's (an admin's list reads `writesOff` false, `can.edit` false: server/api/ceiling.test.ts and src/agent/mock.questions-ceiling.test.ts hold the same values), and a Member ("View as" Member) has no menu entry and is refused the read
  Covered:  e2e/real/ceiling-ui.spec.ts (desktop and phone, axe in both themes), e2e/api/ceiling.spec.ts, e2e/questions-ceiling-demo.spec.ts and e2e/questions-ceiling-demo-phone.spec.ts (the demo's seven rows, read-only; both themes), e2e/visual.spec.ts (act-settings-ceiling), server/api/ceiling.test.ts, server/ceiling-boundary.test.ts, server/outbox/demo-parity.test.ts, src/screens/settings/ceiling-words.test.ts, src/agent/mock.questions-ceiling.test.ts
  Gaps:     the kill switch's refusal (`writes_off`, with the constant false) and the Inhouse team's change in a deployable, an eval and a test build are proven in the Workers unit test, which stands in for each build; every browser and API spec but the demo's runs on the test build; the demo has no Inhouse team view (with Change)

Settings: Memory
  Path:     Settings -> Memory
  Selector: buttons "Forget", switch "Learn from my chats"
  Expected: usable at every stage (no stage tag); Forget removes a line with an Undo toast; the switch turns off (and in the product the agent then refuses to save your preferences, and says why); both survive a reload and Reset demo clears them; Team memory is not touched; Forget works on a phone
  Covered:  e2e/settings-your-pages.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/ship/memory-skills.spec.ts (S1), e2e/support/memory-scenarios.test.ts

Settings: Inhouse agent
  Path:     Settings -> Inhouse agent
  Selector: text field "Brand name", demo only: dropdown "Tone" and text field "Signs emails as"; buttons "Open memory" and "View skills"
  Expected: the brand name is the brand's `b:name` setting (an Admin edits it; the product's sidebar subtitle, the delete request on Data and access and Library previews read it; the test seed sets it, a new brand starts empty); the tone and sign-off (demo only: nothing reads them in the product) save, survive a reload and Reset demo clears them; Open memory opens Team memory, View skills opens Skills; the memory count follows Team memory; on a phone the values read as text and the buttons work
  Covered:  e2e/settings-agent-data.spec.ts, e2e/settings-team-pages.spec.ts, e2e/page-details.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/real/product-settings.spec.ts, src/agent/http/client.test.ts

Settings: Spending cap
  Path:     Settings -> Spending cap
  Selector: fields "Monthly cap" and "Job budget", dropdowns "Alert at" and "Show amounts in", button "Pause Inhouse agent"
  Expected: the Job budget (`s:job_cap`, the most one long job may spend, $25 by default) takes $0.25 to $100: the field says "Enter an amount from $0.25 to $100." and doesn't save outside it, and the server refuses it too (400); only an Admin or the Inhouse team changes either amount (a Member reads both as text, and the server refuses a Member's write); Pause Inhouse agent sits here in both builds (its own section): it stops the agent, and the button, its toast and the top bar agree (the top bar's status pill, shown while paused, reads "Paused", named "Inhouse agent is paused", with Resume); a Pause sends every approval still in its hold back to waiting; only an Admin or the Inhouse team gets the button (a Member can't pause: the server refuses it); a cap and alert level show on Usage; a wrong amount says why and isn't saved; a cap below spend shows the cap banner and the capped state; the currency pick saves; values survive a reload; on a phone it reads as text
  Covered:  e2e/cross-screen.spec.ts, e2e/edge-cases.spec.ts, e2e/data-states.spec.ts, e2e/page-details.spec.ts, e2e/sample-data.spec.ts, e2e/pages-polish-phone.spec.ts, e2e/phone.spec.ts, e2e/settings-team-pages.spec.ts and e2e/state.spec.ts (Pause and its Undo), e2e/asking-demo.spec.ts (Pause in a card's hold), src/screens/settings/web-and-spend.test.ts, e2e/api/web-switches.spec.ts, e2e/real/product-settings.spec.ts

Settings: Data and access
  Path:     Settings -> Data and access
  Selector: dropdowns "Chats" and "Activity and steps", row "Next cleanup", switches "Inhouse team access" and (demo only) "Two-step sign-in", buttons "Export" and "Ask the team"
  Expected: Your team shows "1 member" for a one-person team; retention picks and the switches save, survive a reload and Reset demo clears them; in product, Chats and Activity and steps set the age rules for nightly retention, and the overdue health signal gives an edited period 26 hours for the job to catch up; Until deleted turns off the corresponding age rule while the trash period still applies; the audit log's retention is fixed; only the Inhouse team changes the two periods (route 12): an Admin and a Member read them as text with "The Inhouse team sets this."; Next cleanup shows the nightly cleanup's next run (03:30 UTC, in the brand's time) to everyone; Export (P8a D) is offered to an Admin and the Inhouse team under a live grant, never a Member: in product it first checks the export would start (route 96, nothing written), then downloads the brand's export for the caller as one NDJSON file (route 95, streamed; a header naming every registry store and whether the caller gets all, part or none of it, a line per row or file, an end line with counts) with a toast that it can take a few minutes, and the audit log gets one "downloaded all brand data" line with counts only; the export holds the brand's shared data and the caller's own, never another person's personal memories, personal settings, photo or chats, and members as the Members page shows them (no sign-in subject, no Inhouse team or service row); the Inhouse team gets no chats and no requester ids (ops/export/brand-for-caller.ts); the export includes shared connector status and listed Slack channels without attribution and excludes credentials and delivery history; a brand too big for one request, a grant that ended or storage down shows a plain toast in the app, no download and no audit line; in the demo it downloads a small invented sample in the same shape with a toast saying so; Ask the team opens the team window on "Change something" with the delete request written ("... for <brand name>.", or without the name while none is set); on a phone it reads as text and Export still downloads
  Covered:  e2e/settings-agent-data.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/no-persona.spec.ts, e2e/api/data-access.spec.ts, e2e/api/matrix.spec.ts, e2e/real/data-export-download.spec.ts (an Admin clicks Export on the test build: a browser download of the NDJSON file with the caller's header, counts and end line, the toast (asserted right after the download event, inside its 6 s life), and the audit line), server/api/data-access.test.ts, src/screens/settings/data-access.test.ts, ops/export/brand-for-caller.test.ts, ops/export/export.test.ts
  Gaps:     a refused export (route 96's 409, 403 or 503) isn't clicked in a browser (P8a's S1 and S4 in e2e/ship/production-readiness.spec.ts are the orchestrator's); a brand past one request's budget (900 D1 queries, about 200,000 rows, and 9,000 R2 calls, ops/export/export.ts `REQUEST_BUDGET`) is refused rather than exported, and needs the Inhouse team's export; other members' chat outputs that show in the Library aren't in the caller's export

Settings: Audit log
  Path:     Settings -> Audit log
  Selector: rows, button "Download CSV"
  Expected: the seeded rows show; pausing the agent adds a row at the top that survives a reload and Resume takes away; Download CSV saves the log with plain spaces in its times; First day and Loading show their own empty line
  Covered:  e2e/settings-agent-data.spec.ts, e2e/sample-data.spec.ts, e2e/pages-polish.spec.ts, e2e/settings-pages-phone.spec.ts

Settings: General
  Path:     Settings -> General
  Selector: text field "Name", dropdowns "Theme", "Time zone" and (demo only) "Language" and "Text size", photo upload
  Expected: the name saves, shows in the account menu and Reset demo clears it; the Role row reads the job title and role ("Head of Ops · Admin"), or the role alone when there is no title; a time zone pick saves, survives a reload and Reset demo clears it, on a phone too; Theme as in "Palette: theme switch" below; every dropdown opens a real list (Language and Text size, demo only: nothing reads them in the product, partial, see Gaps); the photo as in "Settings: photos"
  Covered:  e2e/sample-data.spec.ts, e2e/cross-screen.spec.ts, e2e/phone.spec.ts, e2e/menus.spec.ts, e2e/photo.spec.ts

Settings: photos
  Path:     Settings -> General -> photo
  Selector: upload, Remove
  Expected: the photo shows in the sidebar, account menu, Members, Activity and Usage; bad files give an error toast; reset clears it
  Covered:  e2e/photo.spec.ts

## Shell and states

Product build: startup and initial loading screen
  Path:     `npm run build:product`, any URL (`?demo` and `?demo=<anything>` included)
  Selector: neutral loading status (`Loading…`) while the initial account read runs; alert "Couldn't load Inhouse." and button "Retry" on failure, the product project (`E2E_PRODUCT=1`)
  Expected: one neutral loading screen in place of every page during the initial account read. With Access unconfigured, the read returns 503 and the load error with Retry replaces the requested page. The screen has no sample names, demo switches or Reset demo. The build ignores `?demo` (`scripts/check-product-build.mjs` checks for the absence of the demo clock).
  Covered:  e2e/product/no-demo.spec.ts, e2e/real/start-errors.spec.ts (the held first read shows the loading screen, then the app; no failure or retry screen shows it)

Test build: the product Worker's API and app (P2)
  Path:     `npm run build:product-test`, then `/api/*` with no Access JWT, and `/` in a browser
  Selector: the `api` project (status and body), the `real-desktop` and `real-phone` projects (heading "Your sign-in ended", wrong-account heading and load-error alert)
  Expected: every `/api/*` path (an unknown one too) answers 401 `{"error":{"code":"unauthorized"}}` with the security headers and `no-store`; the app loads under the enforced CSP. The first account read shows "Your sign-in ended" on 401 and "This is an Inhouse team account" on 403 wrong_kind. On 503, "Couldn't load Inhouse." stays visible during Retry. A successful retry opens the requested page without a reload.
  Covered:  e2e/api/skeleton.spec.ts, e2e/real/skeleton.spec.ts, e2e/real/start-errors.spec.ts

Backend core: account menu, name and role (P2, test build)
  Path:     sign in as a seeded person -> sidebar -> account and settings
  Selector: menu "Account" (the name with the role as a badge beside it, the email on its own line), items Your settings, Team settings, Sign out
  Expected: the menu shows the signed-in person's own name, email and role (Admin, Member or Inhouse team); Sign out navigates to the Access logout path
  Covered:  e2e/ship/backend-core.spec.ts (S1, S5, S7, S8), e2e/real/sign-out.spec.ts (local test-build navigation)

Backend core: Members page, invite and remove (P2, test build)
  Path:     Settings -> Members
  Selector: button "Invite", dialog "Invite someone", "Remove <name>", tag "Invited"
  Expected: an invite shows the person with the Invited tag; their first sign-in binds it and lands as a Member with the invited name; a removed member's next request is refused; a Member sees no Invite or Remove (the audit log and its download are theirs by the access matrix); on a phone the page is read-only (Invite only)
  Covered:  e2e/ship/backend-core.spec.ts (S5, S8, S9), e2e/api/members.spec.ts

Backend core: Settings, typed and with conflicts (P2, test build)
  Path:     Settings -> General (Time zone), Spending cap
  Selector: dropdown "Time zone", field "Monthly cap", toast "Someone changed this"
  Expected: a setting saves on the Worker and survives a reload; two tabs on one setting: the second save is refused and shows what the setting is now; a Member sees team settings as text
  Covered:  e2e/ship/backend-core.spec.ts (S2, S5, S6), e2e/api/revisions-paging.spec.ts
  Gaps:     the brand setting `s:job_cap` is accepted by the Worker but has no Settings field yet

Chat: long jobs and helpers (Stage 1 M1-P, product; demo PR 2, demo)
  Path:     Chat -> any question (or demo seeded chats `catalog-audit`, `seasonal-restock`, `ad-spend-audit`, `competitor-prices`)
  Expected: a person's question that hits its step or spend limit, or runs 25 minutes (or a typed long task in the demo), carries on by itself as a long job (up to 8 hours, within the job budget, `s:job_cap`); each carry-on is the server's own note to the agent, which a reloaded chat shows as "Your Inhouse agent carried on with this task by itself." and never as the person's message, and a failed carry-on's Try again asks the person's own question; the agent can start two helpers (researcher: reads the web, apps, memory and past chats; analyst: works on files with code), whose model calls go through the turn's egress grant and are on the ledger; an Opus or Fable turn's researcher runs on Sonnet while Sonnet is on, any other turn's on its own model; seeded demo traces show helper (`handoff`, `agent`) and web (`Searching the web`, `Reading a web page`) steps with nested child steps
  Covered:  server/do/brand-agent/helpers-jobs.test.ts, server/egress/model.test.ts, server/api/resolve-turn.test.ts, server/prompt/{job,agents,system}.test.ts, server/do/brand-agent/jobs/engine.test.ts, src/agent/mock-jobs.test.ts, e2e/jobs-demo.spec.ts, e2e/jobs-demo-phone.spec.ts, e2e/api/helpers.spec.ts (sandbox deploy: a scripted helper turn and its spend)
  Gaps:     routine turns get no helpers (the job screens are "Chat: a long job's progress, Cancel and result" under Chats); real helper execution is covered in sandbox tests while the demo replays helper and web traces and live carry-on runs on the demo clock

Backend core: photo (P2, test build)
  Path:     Settings -> General -> Photo
  Selector: file input "Photo file", Remove, the avatar in the account menu
  Expected: a PNG, JPEG or WebP under the cap uploads to R2 and shows in the avatar after a reload; the Worker serves it with `nosniff`
  Covered:  e2e/ship/backend-core.spec.ts (S4), e2e/api/photo.spec.ts

Backend core: audit log and its CSV (P2, test build)
  Path:     Settings -> Audit log -> Download CSV
  Selector: rows (person, what, detail, time), button "Download CSV"
  Expected: a change shows as a line with the person's name and the time; the CSV has the header When, Who, What, Detail and the same lines; the download is offered to a Member too (matrix rows 19 and 20); nothing can edit or delete a line
  Covered:  e2e/ship/backend-core.spec.ts (S3, S5, S7), e2e/api/audit.spec.ts

Backend core: Who can get in, support grants (P2, test build)
  Path:     Settings -> Data and access -> Who can get in
  Selector: row "Inhouse team access", dropdown "Give access for", buttons "Grant" and "End now"
  Expected: an Admin gives the Inhouse team access for 1, 4, 24 or 72 hours; while it is live the Inhouse team reads the audit log; after End now the audit log is refused and baseline reads still load; the audit log keeps the grant, its use and its end; on a phone the row is read-only
  Covered:  e2e/ship/backend-core.spec.ts (S7), e2e/api/grants.spec.ts

Backend core: "You're not on this team" (P2, test build)
  Path:     sign in as someone who wasn't invited, or was removed -> any URL
  Selector: heading "You're not on this team", button "Sign out"
  Expected: one screen in place of every page, with a Sign out link to Access (not checked in e2e)
  Covered:  e2e/ship/backend-core.spec.ts (S9)

Backend core: "This is an Inhouse team account" (P8a, test build)
  Path:     sign in on the brand app with an identity bound to the Inhouse team (the Worker answers 403 wrong_kind) -> any URL
  Selector: heading "This is an Inhouse team account", button "Sign out"
  Expected: one final screen in place of every page, telling them to sign out and sign in with their brand account; no "Sign in again", no reload and no second read (it was a 401 and "Your sign-in ended", which looped); Sign out goes to Access's logout; the API answer is the code and reason only (no member id, name or email)
  Covered:  e2e/real/start-errors.spec.ts, e2e/api/auth.spec.ts, src/agent/http/client.test.ts

Test build and release smoke (P2)
  Path:     `npm run build:product-test` -> `wrangler dev`; `e2e/smoke/` against the test build (CI) or a release (`SMOKE_BASE_URL`)
  Selector: the `api`, `real-desktop`, `real-phone` and `smoke` projects; `ship.yml` with `build=test`
  Expected: the API specs, the CSP-guarded browser specs and the read-only smoke pass; the ship recording of S1 to S9 runs on the test build (S10, the demo, is `agent-seam.spec.ts` with `build=demo`) and never against a release
  Covered:  e2e/api/*.spec.ts, e2e/real/skeleton.spec.ts, e2e/smoke/product.spec.ts, e2e/ship/backend-core.spec.ts

Demo upgrade: a stored demo
  Path:     a browser holding the demo as the build before the agent seam saved it -> open Today
  Selector: sidebar chat, model button, chat composer, Today card "going out"
  Expected: the started chat with its answer, the draft and the model pick are intact; the fixture's approval of the Ridge reorder (a finding now) is dropped without a warning, so nothing is going out
  Covered:  e2e/demo-upgrade.spec.ts

Navigation: palette and shortcuts
  Path:     Cmd+K or Search -> type
  Selector: palette, shortcuts Cmd+Shift+O, Cmd+\
  Expected: pages, settings pages and chats open; Escape returns focus; shortcuts skip fields except Cmd+K; the palette loads the first time it opens or once the browser is idle (not with Today's first load); Cmd+K before it has loaded opens it as soon as its chunk is in
  Covered:  e2e/navigation.spec.ts, build-support/entry-graph.test.ts (the palette, cmdk and the base Code Block stay out of the entry)

Palette: theme switch
  Path:     Cmd+K -> Switch to dark theme (or light); Settings -> General -> Theme
  Selector: palette item, Theme dropdown, root `dark` class, body colour
  Expected: the palette item flips light and dark, and Settings adds System (follows the OS setting live); each sets the class and the page colour, is saved in `inhouse.theme` (System saves nothing) and survives a reload
  Covered:  e2e/palette-theme.spec.ts

Palette: Report a bug
  Path:     Cmd+K -> Report a bug
  Selector: option "Report a bug", team window Send
  Expected: the window opens on the bug type; Send waits for words; sending closes the window, shows "Bug sent to your Inhouse team. Thank you." and lists the report among the open requests (the palette and a crash's Message the team are the ways in on that type; the account menu has one team entry)
  Covered:  e2e/report-bug.spec.ts

Sidebar
  Path:     sidebar -> collapse
  Selector: Search row (`⌘K` / `Ctrl+K`) above nav "Main": Today, Approvals (count), Activity, Library, then group "Your agent" (Routines, Skills, Tools); Recent chats; the bottom row: the account row, button "Your Inhouse team" (`support_agent`) and button "Sidebar" (tooltip "Collapse sidebar" or "Expand sidebar" with `⌘\`); rail tooltips
  Expected: on desktop the sidebar has no card: it sits on the page's wall behind one hairline, its mark (no tile) level with the top bar's title; the selected row (a page, the open chat, the account row) turns to ink with a filled icon and one short ink line on the sidebar's edge glides to it (it jumps with reduced motion; See all and pages the sidebar doesn't list show no line); the other rows and See all wait a step quieter until the pointer or the keyboard is in the sidebar; "Your agent", "Pinned" and "Recent chats" are small mono caps; Approvals' count is a sapphire tint (a sapphire dot on the rail, as is the bell's unread dot); collapsing narrows the column over a quarter of a second while the icons hold their place; the phone drawer is the same rows on a card, never quiet; Search opens the command palette from the expanded sidebar (and rail/phone drawer), keeping the top bar uncluttered; two nav sections, the second labelled and announced as a group; no team card, no Tools/Skills/Usage list at the bottom; the Inhouse team button and the collapse button sit in the sidebar's bottom row beside the account row (the collapse button desktop only; the top bar has none), and on the rail above the avatar; the team button opens the team window (on a phone the drawer closes first); the rail shows group 1, a divider, group 2 and the avatar; the account row is selected on Settings and Usage; a skill's page keeps Skills selected; collapses to a rail with focus kept on the button, stays collapsed after a reload, expands with the shortcut; on desktop windows center in the room right of the sidebar; Approvals' count adds (Stage 1 M2-H, the product) the action cards that wait on this person (an answer or a resolve their card's `can` allows, never an admin's view of a member's card) and their open questions, read at start, on focus, on `action.updated` and after each answer, and shown even while the stage locks the row (`src/shell/asks-count.ts`)
  Covered:  e2e/navigation.spec.ts, e2e/models-and-scroll.spec.ts, e2e/help-account-menu.spec.ts, e2e/library.spec.ts, e2e/ui-round-3.spec.ts, src/shell/asks-count.test.ts and e2e/real/actions-ui.spec.ts (the M2-H count)

Account menu
  Path:     sidebar -> account and settings
  Selector: menu "Account" (name with the role badge, the email under it), items Your settings, Team settings, Usage | Your Inhouse team ("N open"), Help and guides (demo only) | Sign out
  Expected: the role (Admin, Member or Inhouse team) is a badge beside the name, the email on its own line, both cut with an ellipsis when long; Your settings opens General and Team settings Inhouse agent (Stage 1 M2-I; the demo since decision A13, which took its Stage and plan) (on a phone the settings menu first); Usage opens the Usage page; Your Inhouse team opens the team window and its count equals the open rows under Your requests (shown only above 0); Report a bug and Feedback are request types in that window; Help and guides is hidden in the product build; Sign out says it isn't connected in the demo
  Covered:  e2e/help-account-menu.spec.ts, e2e/report-bug.spec.ts, e2e/tour.spec.ts, e2e/sample-data.spec.ts, e2e/phone.spec.ts, e2e/overlays-keyboard.spec.ts, src/lib/product-flow.test.ts, e2e/real/product-hides.spec.ts (no Help and guides in the product's account menu)

Help and guides
  Path:     account menu -> Help and guides (demo only)
  Selector: dialog "Help and guides", guide buttons, button "Ask the team"
  Expected: one guide open at a time and its text shows; Ask the team swaps Help for the team window on Feedback with "I have a question: " written, and the sent question is listed and survives a reload; by keyboard it opens quiet and Escape gives focus back; on a phone it fits 390; hidden from the account menu in the product build (`src/lib/product-flow.ts`)
  Covered:  e2e/help-account-menu.spec.ts, e2e/sample-data.spec.ts, e2e/overlays-keyboard.spec.ts, e2e/cross-screen.spec.ts, e2e/no-persona.spec.ts, e2e/settings-pages-phone.spec.ts, src/lib/product-flow.test.ts, e2e/real/product-hides.spec.ts

Problem panel
  Path:     Today or Approvals -> a card, or an Activity line's Review the draft
  Selector: the review window (960px wide and short, centered in the room right of the sidebar), top line with the "Urgent" pill and the area (as on the cards), "Ask Inhouse" (the Watch main button and the More menu item), "{n} of {N}" with Previous and Next, the draft document with Edit, sources toggle "Checked ...", the main action and "More" (Don't send, Ask <approver> in the demo only, Ask Inhouse, Snooze until tomorrow, Not a problem; hidden when it would be empty)
  Expected: Previous and Next step through the cards that need you in the order the page shows them, and Approve moves straight to the next once it's approved (a refused Approve stays on the draft and says why above the buttons); a problem with no real draft (the product's morning-check placeholder) shows the Watch view (suggestion, Ask Inhouse) at any stage; Escape on More closes the menu only; a window too narrow for two columns (a narrow desktop with the sidebar open) stacks the brief over the draft; the approval actions as in Approvals above; the footer (waiting only) holds only the buttons, left-aligned: the main action with the amount it moves and More; who usually approves, when it's someone else, is a quiet note (person icon) under the draft sheet, never in the footer; Ask <approver> says it isn't connected; Ask Inhouse (in the window and the card menu) starts a chat holding the question that a reload keeps; no risk tag, memory line, step timings or costs show; a purchase order shows its item table and total
  Covered:  e2e/problem-panel.spec.ts, e2e/today-approvals.spec.ts, e2e/app.spec.ts, e2e/page-actions.spec.ts, e2e/sample-data.spec.ts, e2e/phone.spec.ts, e2e/ship/needs-you-cards.spec.ts, e2e/ui-round-3.spec.ts, src/state/derive.no-draft.test.ts

Trace window
  Path:     an answer's steps line, or an Activity row
  Selector: dialog "What your Inhouse agent did", radio "Technical", button "Replay", `trace-row` (`aria-expanded`)
  Expected: nested `Trace` rows from `mapTraceToTraceRows`; the plain view shows the question, time, and expanded `plainIo` prose only (never mounts `CodeBlock`, raw `detail`, `io`, model ids, or token words); Technical shows tokens, a slim duration bar per row aligned to ticks/playhead (D2), and expands each row into a `CodeBlock size="sm"` with `detail`, kind, duration, `io.input`, and `cut`/`denied` badges; Replay maps `t` to pending, running, or done and updates stats and playhead; an answer sent mid-run opens its own steps
  Covered:  e2e/app.spec.ts, e2e/conversation-polish.spec.ts, e2e/no-persona.spec.ts, e2e/overlays-keyboard.spec.ts, e2e/trace-replay.spec.ts (on the page clock: Replay from the start, Pause replay holds, the speed steps 1×, 2×, 5×, the replay ends on the full result, Restart, Stop and show everything)

Notifications and team window
  Path:     bell -> a line; account menu -> Your Inhouse team
  Selector: bell count, window Send
  Expected: reading a line drops the count, Mark all as read empties it; Send waits for words and carries the name from Settings
  Covered:  e2e/navigation.spec.ts

Team window
  Path:     sidebar button "Your Inhouse team" or account menu -> Your Inhouse team (also Report a bug, Help's Ask the team, Request a tool, Book a check-in)
  Selector: dialog "Your Inhouse team" (the `form` window size: 720px, capped to the room right of the sidebar), radiogroup "Team window" (New request, "Your requests {N}"); New request: radio kind tiles (five, compact, the picked one with a 1px dark border), "Title", "Details" (at most 934, so the title and details fit the server's 1000 together; a counter for the last 100), "Send to the team"; Your requests: radiogroup "Show requests" ("Open · N", "Closed · N"), list "Open requests" or "Closed requests", each row a toggle with kind icon, title, "{kind} · {who}, {when}" and a status chip, "Withdraw request" in an open row you asked (demo and product)
  Expected: Send waits for a title or details (a title is made from the details when none is typed), closes the window and lists the request as open once the agent took it; a refused request keeps the window open with what was typed and says "Your request wasn't sent." with the reason; statuses are only With the team, Done, Declined and Withdrawn; a status never carries a date; a row opens to show its full text; Withdraw moves it to Closed as Withdrawn and the account menu's count follows (the demo's toast has an Undo; the product withdraws through route 83 with no way back, so its toast has none, and the withdrawn request stays in Closed across refreshes); a withdraw that fails keeps the row open and says "Your request wasn't withdrawn." with the reason under it (one the team answered meanwhile moves to Closed as the team left it); the demo's toast promises a reply within one working day, the product's doesn't; on the product a request goes to route 81 as one text (the title on its own line above the details), Your requests refreshes all open requests and the 50 most recently closed on each open (a failed read shows "Couldn't read your requests." with Retry), a teammate's request shows their name, and a bug has no screenshot box
  Covered:  e2e/help-account-menu.spec.ts, e2e/report-bug.spec.ts, e2e/navigation.spec.ts, e2e/sample-data.spec.ts, e2e/ui-round-3.spec.ts, e2e/real/team-request.spec.ts, src/state/derive.team-requests.test.ts, src/agent/http/team-requests.test.ts, src/lib/product-flow.test.ts, e2e/real/team-request-refused.spec.ts, e2e/api/team-requests.spec.ts, e2e/ship/memory-skills.spec.ts (S7)

Crashes and error reports
  Path:     ?demo&crash=screen (a screen throws), ?demo&crash=rejection; /api/client-error, /api/unknown
  Selector: alert "Something went wrong." in main, Try again, Message the team
  Expected: a broken screen shows its own boundary and the shell keeps working; Message the team opens Report a bug with a line about the crash; each error sends one scrubbed report (no query, hash, email or token) with the release; other /api paths are 404 with the _headers security headers; no .map is served
  Covered:  e2e/client-errors.spec.ts

Route titles and focus
  Path:     sidebar -> any page; a deep link; the first load
  Selector: document.title, the page's h1
  Expected: the tab reads "<Page> · Inhouse" (Settings pages "<Page> · Settings · Inhouse"); a route change focuses the h1 and the first load leaves focus alone; a heavy page loads its own chunk on first visit and a deep link opens it directly; an in-page hash change leaves focus where the person put it
  Covered:  e2e/route-title-focus.spec.ts, e2e/route-title-focus-phone.spec.ts, e2e/route-chunk-failure.spec.ts

Old tab after a deploy
  Path:     a lazy page whose chunk fails to load
  Selector: the composer draft, alert "Something went wrong.", Reload
  Expected: the tab reloads once into the page and keeps the draft, without showing the crash screen; a second failure within 30 s shows the error screen with Reload instead of looping; offline it shows the error screen and doesn't reload
  Covered:  e2e/route-chunk-failure.spec.ts, e2e/route-title-focus.spec.ts

Content Security Policy
  Path:     every page any spec opens
  Selector: `securitypolicyviolation` events, the CSP response header
  Expected: no page reports a CSP violation and every app document carries the enforced CSP; menus, dialogs and the phone scroll lock work under it
  Covered:  every spec in e2e/, through the `test` fixture in e2e/csp.ts

Keyboard and focus
  Path:     Tab through the shell and overlays
  Selector: Skip to content, F6
  Expected: Skip to content is the first stop; overlays give focus back on close; no page drops focus to the document, including an account-menu pick that closes the phone drawer
  Covered:  e2e/overlays-keyboard.spec.ts, e2e/chats-manage.spec.ts, e2e/cross-screen.spec.ts, e2e/account-menu-focus-phone.spec.ts

The product without stages (Stage 1 M2-I)
  Path:     the product (test build), every page and Settings page, the command palette, a skill's page, a routine's panel
  Selector: stage tags (screen reader text "Locked, included in a later stage"), Settings -> Spending cap -> "Pause Inhouse agent"
  Expected: no stage word ("Watch", "Act", "Run", "stage"), stage tag or Stage and plan entry anywhere, whatever the stored technical `stage` setting says (kept, unread), and the same in the demo since decision A13 (option B: no Stage switch, the demo's view is the product's, `useCtx`; its sample words name no stage, and only Shopify (and Slack) offer drafts, as only they have write operations, #654); the view is pinned to the Act view until M5: Approvals has no "In Act, ..." block and drops its empty drafts section ("Waiting for you 0", "All caught up") while only the agent's actions or questions wait; Pause pauses and resumes; nothing is locked; Today counts the morning check's cards (placeholder drafts, nothing to approve) as needing a look ("1 thing needs you today.", "Needs you", "1 to look at"), never as approved; a tool's page says Read only, with Draft for your approval and "Read, plus drafts you approve" only while a write operation on that tool is enabled (`acts` on route C's detail, from `permission_ceiling`; never in a deployable build, N2), and never Do by itself; an answer's More menu has no "Send to <channel>" (a demo stub); Activity hides no line for its stage; a routine run skipped for its stage before M2-F reads "It wasn't available yet"; the audit log keeps old lines as written
  Covered:  e2e/real/no-stages.spec.ts, e2e/demo-no-stages.spec.ts (the demo, in three scenarios: every page and Settings page with the real Slack pages once Slack is connected, every Usage tab, Help with each guide open, the bell, the palette and the demo switches; on a normal day every Today card's window, every chat, every tool page, every skill page read from its list and every routine panel, #725), e2e/real/product-settings.spec.ts, src/state/no-stages.test.ts, src/screens/settings/product-settings.test.ts, src/screens/settings/slack-page.test.ts, src/screens/skills.test.ts, src/lib/product-flow.test.ts, server/api/tools.test.ts, server/api/tools-accounts.test.ts, server/routines/store.test.ts
  Gaps:     no test-build spec reads Today's headline over a real morning-check card (it needs a container turn): e2e/ship/watch.spec.ts S1 does, on the sandbox

Scenarios
  Path:     demo switcher -> every Scenario (no Stage switch: the demo has no stages since decision A13, option B, as the product); demo switcher -> View as (Admin, Member: the demo catch-up's PR 3)
  Selector: Scenario; the radio group "View as" with Admin and Member
  Expected: every page opens with no crash, console error or other state's data; First day and Loading show their own empty looks (Routines, Skills, Tools, Usage, Activity and the audit log each a real state); Cap reached shows the banner; View as Member shows the signed-in person as a member (the page starts again, as them): only their own cards and permissions, the refund they asked waiting for an admin with Withdraw, no What the agent can do, no Inhouse team access switch, no tool controls, and every admin write refused as the server's matrix refuses a Member (Pause and Resume, brand and technical settings, inviting, roles and removing, the grant, a team memory line, the Slack channel list: #770); back to Admin everything is as before (the choice is saved with the other switches, and Reset demo puts it back to Admin)
  Covered:  e2e/questions-ceiling-demo.spec.ts, e2e/questions-ceiling-demo-phone.spec.ts, e2e/data-states.spec.ts, e2e/tour.spec.ts, e2e/app.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts

Memory across reloads
  Path:     change something -> reload -> Reset demo
  Selector: Reset demo
  Expected: drafts, started chats, model pick and Library view survive a reload; Reset demo puts Normal back; old saved values load cleanly
  Covered:  e2e/memory.spec.ts, e2e/state.spec.ts

Phone layout (390)
  Path:     every page at 390x844
  Selector: sidebar, composer, menus, toasts
  Expected: nothing cut or covered; tap targets are tap-size; toasts sit above the composer
  Covered:  e2e/phone.spec.ts, e2e/chats-manage-phone.spec.ts, e2e/composer-phone.spec.ts, e2e/conversation-phone.spec.ts, e2e/dots-and-today-phone.spec.ts, e2e/models-and-scroll-phone.spec.ts, e2e/navigation-phone.spec.ts, e2e/page-actions-phone.spec.ts, e2e/page-details-phone.spec.ts, e2e/pages-polish-phone.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/slack-channel-phone.spec.ts, e2e/text-fit-phone.spec.ts, e2e/today-approvals-phone.spec.ts

Visual and a11y
  Path:     every state in `e2e/states.ts`
  Selector: screenshot, axe
  Expected: visual shots match the Linux baselines in light and dark; axe finds no new WCAG 2.1 A or AA issue
  Covered:  e2e/visual.spec.ts, e2e/a11y.spec.ts

Motion (30 fps)
  Path:     send, stream and finish an answer
  Selector: every animation frame's scrollTop, scrollHeight and last message bottom
  Expected: the view never jumps up and the bottom gap never jumps
  Covered:  e2e/motion.spec.ts (manual only: `MOTION=1`, the `motion` workflow; not in CI's normal run)

Sample data rules
  Path:     the data files
  Selector: n/a
  Expected: no 24-hour time, UK spelling, old dates or the words sample, demo or mock in text a person reads; no persona name from the old build
  Covered:  e2e/sample-data.spec.ts, e2e/no-persona.spec.ts
