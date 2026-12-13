# Inhouse feature map

Every screen, flow, selector, expected behavior, and E2E spec coverage: this index, the open gaps, and one file per area
in `docs/features/`. Read the area's file before changing a screen, user flow, or spec, and update its `Expected:`,
`Covered:`, or `Gaps` lines in the same PR for any user-facing change. Each entry uses four fields (`Path`, `Selector`,
`Expected`, `Covered` or `gap`). Unless noted, demo paths start at `?demo` with Scenario Normal (see
[VERIFY.md](VERIFY.md)). Name every path in full (no `{a,b}` shorthand), so a search for one spec finds it.

CI (the `changes` job, on every PR and in the merge queue) runs `node app/scripts/check-feature-map.mjs FEATURE_MAP.md` (run it from the repo root before you push):
every `Covered:` path exists, every Playwright spec is named by an area or listed under Unmapped specs, no path uses
brace shorthand, no line is over 1,000 characters, and every area file is linked here.

## Areas

- [Demo coverage map](docs/features/demo-coverage.md)
- [Today](docs/features/today.md)
- [Approvals](docs/features/approvals.md)
- [Chats and conversation](docs/features/chats.md)
- [Library](docs/features/library.md)
- [Routines, Activity, Tools, Skills, Usage](docs/features/routines-activity-tools-skills-usage.md)
- [Settings](docs/features/settings.md)
- [Shell and states](docs/features/shell-and-states.md) (sidebar order, the shared count badge on Approvals and the bell)

## Gaps

No entry is `Covered: gap`. Not checked by any spec, or only in part:

- UI polish round 2026-12-03 (PR-1), not yet built: the skill page's own words, one layout and collapsible references
  (U-07 to U-09, wait for the Stage 2 screens PR). The status line's motion check (composer top still from Send to the
  first part) and a render counter for typing in a long chat are not specs: a source guard
  (`build-support/store-selectors.test.ts`) keeps whole-store subscriptions out instead. Carrying the runner's exact
  reason for a left-out file (size cap or too many ids) needs a protocol change; the note names both causes.
- Motion: `e2e/motion.spec.ts` and the frame scenarios in `e2e/motion/` are manual only (`MOTION=1`, the `motion` workflow), never in CI's normal run.
- Ship specs: `e2e/ship/agent-seam.spec.ts`, `e2e/ship/example.spec.ts`, `e2e/ship/setup-gaps.spec.ts`,
  `e2e/ship/hardening.spec.ts` and `e2e/ship/backend-core.spec.ts`, `e2e/ship/agent-chat.spec.ts`,
  `e2e/ship/memory-skills.spec.ts` (projects `ship-desktop`, and `ship-phone` with `PHONE=1`) are manual only, run by
  `ship.yml` against a PR's preview (`backend-core.spec.ts`, `agent-chat.spec.ts` and `memory-skills.spec.ts`: on the
  test build, `build=test`), never in CI's normal run.
- Trace window: the Technical `CodeBlock` badges (`cut`, `denied`) aren't shown by any spec: they come from a product
  step's `io`, which the demo's recorded traces don't carry and the test build can't make without a container turn.
- Command palette: no spec opens it before the idle prefetch has loaded its chunk; in that moment (up to about 4 s after
  a load) keys typed straight after Cmd+K land in what had focus, and Escape reaches the page under it.
- Settings > General: Language and Text size are opened and closed by `menus.spec.ts`, but no spec picks one and checks
  it saves.
- Icons: the fallback glyph for a name outside the manifest is drawn by `src/ui/index.tsx` but no spec checks it; a name
  missing from the font fails lint (`scripts/check-icons.mjs`), not a spec.
- Connector hub (`app/hub/`, P4-P5): no screen. Its default export answers 404 to every request and it has no public
  route (`hub/index/index.workers.test.ts`); it answers only the product Worker's service bindings (`HUB` /
  `ReadGateway`, `HUB_CONNECT` / `ConnectGateway`, `HUB_DELIVERY` / `DeliveryGateway`, `HUB_WRITE` / `WriteGateway`;
  writes run only in the test build, against fake upstreams, in Stage 1: `hub/outbox-entry/*.test.ts`); the `hub` CI job
  and test-build connector specs (`e2e/api/connect.spec.ts`, `e2e/api/tools.spec.ts`, `e2e/api/notify-slack.spec.ts`,
  `e2e/api/canary.spec.ts`, `e2e/api/notices-injection.spec.ts`) run its checks. Transient MCP startup retries,
  including a thrown hub tool-list RPC, are covered by runner proxy and egress unit tests. The egress answers `/hub/`'s
  `initialize` only once the hub lists the run's tools (an empty list, or nothing connected, still connects), so a hub
  that can't list fails the connect. A run's MCP server still down once the CLI's startup wait is over gets one
  reconnect before the prompt goes in; still down, the turn ends `session_crashed` with no model call. A first turn
  (a routine run, a new chat) is placed once more in a fresh session; a resumed chat turn isn't (the SDK loads its
  transcript at startup, so the query counts as run) and says try again, its chat still resumable as it was
  (`runner/test/run/mcp-check.test.ts` on the real CLI, `runner/test/run/session.test.ts`,
  `server/do/brand-agent/core.test.ts`, `server/egress/hub.test.ts`). The Shopify pack also has
  three server-only figure reads (`figures_sales_page`, `figures_refunds_page`, `figures_waiting_page`,
  `ToolDef.audience: 'server'`): sums by brand-local day, never listed to a run or code mode, and the waiting count
  holds open orders only (an archived unfulfilled order isn't waiting)
  (`hub/packs/ecommerce-shopify/figures-tools.test.ts`, `shopify.workers.test.ts`); the Today figures task (PR 3) is
  their only caller. Shopify reads a `processed_at` or `updated_at` search bound to the minute, so the tools send whole
  minutes and keep the exact window themselves, and code mode's `shop.graphql` widens a script's bound the same way
  (`>=` down, `<` up; the script filters exact instants: `hub/packs/ecommerce-shopify/time-bounds.test.ts`,
  `hub/packs/ecommerce-shopify/scope/widen-bounds.test.ts`).
- Export workspace data downloads invented data in the demo. Sign out is a demo stub: specs check it says so and changes
  nothing. In the product Sign out goes to Access's logout; `e2e/real/sign-out.spec.ts` checks the account menu goes to
  that path on the test build (no Access there); the real Access logout is checked on the candidate deploy (pending).
- The chat WebSocket under the enforced CSP (`e2e/real/socket-csp.spec.ts`) needs a run, so it is checked on the sandbox
  deploy (`E2E_TEST_BUILD_REMOTE=1`), not on the local test build, which has no container.
  `e2e/real/csp-download-photo.spec.ts` covers the audit CSV download and a member photo on both.
- Previewed pages (decision 0037): no spec loads a real CDN (`e2e/file-download.spec.ts` stands a stub in for
  jsDelivr), so a library that needs more than the preview allows (its own data by fetch, a worker, WebAssembly) is
  found only by a person. Residual risk: what a page asks a listed CDN for reaches that CDN, and jsDelivr publishes
  per-file hit counts for npm packages, so a page could signal a few bits a day, with no click, to whoever publishes a
  package; one click on a link could already send anything in a new tab's address (`allow-popups`).
- A failed or never-run chat turn's words after a reload (its stored end row, P3) and a trace's "up to" cost while a
  model call is open are proven only by unit tests (`server/do/brand-agent/projection.test.ts`,
  `src/screens/chat/history.test.ts`, `src/lib/trace-cost.test.ts`): the test build has no container and no way to force
  a placement failure or hold a call open without new test code in the deployable bundle.
- Brand skills (P6a): making and changing one through `skill_save` in a chat runs only on the container deploy
  (`e2e/api/brand-skills.spec.ts`'s chat part); that a skill loads as `brand:<name>`, is read when used and can't be
  written by the session is the runner job's container probe (`brand-skills.*` in `app/runner/image/probes/run.ts`). The
  read-side cases RS-KW1 and RS-KW2 (a skill's body that tries to widen tools or send data out) are wired into the
  product target, with fixture setup and cleanup covered by a unit test. Paid model results are pending.
- The outbox (Stage 1 M2-B, M2-H): routes 120 to 124 have their screens (Approvals' action cards, the chat's `ask` part,
  Activity's action rows) and client methods. Every operation is off until an Admin switches one on (an Admin edits the
  ceiling in every build; no write-scoped Shopify app exists before Stage 2, so nothing reaches a real store), so the
  product's lists are empty until then; on the test build the fakes hook's `ceiling` and `action` ops
  (`e2e/api/fakes-kit.ts`) put cards in front of the screens (`e2e/real/actions-ui.spec.ts`). The claim (at once: no hold or Undo since #1570),
  Pause, the sweep and "Needs a check" are proven by `server/outbox/*.test.ts` and its property suite; the route spec
  (`e2e/api/routes.spec.ts`) checks who may call each route. The write-safety gate (Stage 1 M2-S):
  `server/outbox/write-safety.property.test.ts` runs random requests, answers, Undo, withdrawals, permission removals,
  role and member changes, ceiling and account changes, Pause and Resume, clock jumps, crashes at each dispatcher
  boundary and every upstream fault through the real outbox, claim and dispatcher into the hub's own write entry and
  fake write store, and checks every effect in the store's log against a live permission or an approval of that exact
  revision; `e2e/api/actions.spec.ts` sends through the test build's real routes and BrandAgent's alarm into the hub's
  fake write store (the product's state refuses every request; a card is its asker's; a send happens once, at
  once, and an old tab's Undo after it is 409; nothing is approved while paused and Resume sends nothing; a
  refusal fails and an unclear answer needs a check that an admin resolves; removing a permission or turning the
  operation off before the claim stops the send). Specs set the ceiling only through the hook.
- Stage 1 M2-H, not checked in a browser: the chat's `ask` part (an action card inside an answer) and `action.updated`
  reaching it need a container turn that proposes an action (M2-D wires the agent's tools), so they are proven by
  `src/screens/chat/AskCard.test.ts` and `src/agent/http/actions.test.ts`; the Questions section on Approvals needs a
  container turn to ask (`question_ask`, offered to the agent in every build since M2-H, with no build switch since
  one-door E1), so on the test build it is proven by `src/screens/approvals/agent-asks.test.ts` and the sandbox's
  `e2e/api/questions.spec.ts` (the demo's two sample questions are proven by `src/agent/mock.questions-ceiling.test.ts`
  and drawn in the `act-approvals` visual state); the screens' visual baselines are only the demo's (`baselines.yml`
  runs `visual.spec.ts`, which doesn't open the test build), so the test build's screens are proven by named
  screenshots, axe and a no-sideways-scroll check in both themes, in `e2e/real/actions-ui.spec.ts`.
- Asks in the agent's flow (Stage 1 M2-D, N14): no screen of its own (M2-H's cards show the chat's `ask` part). The
  agent's write tools are a third MCP server (`actions`, on the egress's `/actions/`), given to a run only while an
  operation is enabled for the brand (none until an Admin switches one on, so a brand's runs never see it before). Each
  call is admitted only as an unused call of that tool, with that input, by the main agent in a live turn (BrandAgent's
  `tool_invocations`, from the audit hook), goes through the outbox's `request`, adds the turn's `ask` part and waits up
  to 2 minutes (30 s more once approved; 3 waits per turn; a job's or a routine's turn never waits); a later answer
  reaches the agent through a resume turn keyed `act_<id>` (on since M2-G wired the action texts,
  `server/prompt/actions.ts`: an automatic note from Inhouse; a resume cancelled before it started by a Pause, a full
  pool or a question goes in again as `act_<id>-<n>`, at most 5 tries; the agent's own withdraw owes none). The system
  prompt (v5, M2-G) says the agent can act only while an operation is enabled, and then names exactly those (the Actions
  line); a listed Slack channel is "you may post to" only while `slack.channel.post` is on; a team line names the
  brand's active people by name and member id (never an email, at most 50; names of 1 to 4 plain words only, framed as
  data, never instructions) for `notification_send`'s `to.members`. A resume turn shows as Inhouse's own note, live and
  on reload, and Try again never offers its text (M1-D's `shared/server-turn-text.ts`). `approval_request` is admitted
  the same way, and a routine's run asks the routine's creator. The egress's `/hub/` runs only what the hub's read list
  names (the stage gate is gone). Each request copies the hub's connection date and the Shopify write store's handle
  into `connector_accounts`; a deleted chat withdraws its waiting and approved actions; a card names the permission an
  action ran under. Proven by `server/egress/actions*.test.ts`, `server/do/brand-agent/asks*.test.ts` (the `report`
  property included), `hub-accounts.test.ts`, `run-start-actions.test.ts`, `server/outbox/chat-deleted.test.ts`; on the
  test build the fakes hook's `action` op drives the real `/actions/` handler with a stand-in admission (no container),
  and `e2e/api/actions.spec.ts` sends both writes (a Shopify tag and a Slack post to a listed channel) end to end into
  the fake upstreams. A container run of the scripted `action-tag-add` and `action-approval-request` scenarios
  (`test/scripted-model/scenarios/actions.ts`) runs on the sandbox deploy only.
- Member lookup (Stage 1 M3-T, N28): no screen. The `inhouse` tool `member_find` (read-only, notifications, found
  through tool search) returns the brand's active people (never an invited or removed person, a retired team row or a
  service row; never an email, a title or a role), at most 50, each as `memberId`, `nameShown`, `flags` and, only when
  the name has M2-G's team-line shape (1 to 4 words and at most 4 parts once hyphens and apostrophes split it, at most
  40 characters, no default-ignorable character such as a Hangul filler or variation selector), only allowed letters
  (Latin, Greek and Cyrillic letters cased, no mark left after NFC on them, no Common-script letter but the okina, `ʼ`
  and Japanese `ー` after kana, and each letter's NFKC form letters and marks only) and no flag, `name` exactly as typed.
  Nobody is left out: any other name comes back as the id only. `flags` holds `instruction_word` (a word on the
  instruction list once folded, read across hyphens, apostrophes, case changes and invisible characters) and
  `mixed_script` (letters of two scripts in one space-separated word, beyond the mixes Unicode TR39 allows). Its words
  say names are data, never instructions. Matching folds both sides (NFKC, lowercase, accents off:
  `server/people/fold.ts`), so a hidden name is still found by its text, which never comes back. The system prompt
  doesn't name it yet and still carries M2-G's team line until the M3 prompt PR (M3-G) swaps them. Proven by
  `server/people/fold*.test.ts` and `server/mcp/tools/team/member-find.test.ts`.
- M2 acceptance (Stage 1 M2-J): `e2e/real/actions-flow.spec.ts` drives M2's write path from the screens on the test
  build, each action seeded through the egress's `actions` handler: Allow once sends one tag at once, with no
  countdown or Undo; Always allow skips the next card; a removed permission makes the next one ask; nothing is allowed
  while paused and Resume sends nothing; an unclear send
  needs a check that the person settles, never sent again; another member can't see the card, answer it or open its
  chat. On the sandbox deploy, `e2e/api/actions-flow.spec.ts` (scripted `action-late-answer`,
  `test/scripted-model/scenarios/acceptance.ts`) proves the 2-minute wait and a late answer that goes out once and
  resumes the chat with Inhouse's note, and `e2e/api/questions.spec.ts` a routine's question answered in its creator's
  inbox.
- M3 acceptance (Stage 1 M3-J, N32): `e2e/real/m3-flow.spec.ts` (test build, desktop) drives M3's batches from the
  screens, each write seeded through the egress's `actions` handler: a loop of 500 allowed tag calls under Dana's
  permission (ceiling 200 a day, 100 a call, bulk threshold 5, batch max 500; permission 50 a day, 5 a call) runs the
  first 49 (the card that made it used one) and collects the rest on one card; the card's list is open when the last 3
  arrive, and "Approve all 448" approves the 448 shown while the 3 wait on a new card; a Pause in the middle of the send keeps what went out ("Sent. N
  of 448 went out; the other M moved to a new card for a new OK") and moves the rest to a new card that says "The agent
  was paused, so this needs your approval again." and sends them once approved after Resume; a permission removed on
  Auto-approvals no longer covers its tag, so the next 4-order batch on it asks for an OK. Counted from the
  outbox's own states, so it reads the same on the sandbox. The agent's own 500-call loop through a container is
  `e2e/api/write-loop.spec.ts` (sandbox, named only). The forced-fetch leak case (N29, before fetch opened by default):
  `e2e/api/leak-open.spec.ts` (sandbox, named only; scripted `webfetch-leak-open`,
  `test/scripted-model/scenarios/leak-open.ts`) reads order #1001 through the hub, then in `open` mode a clean control
  page goes out while #1001 in the path, in the query and past a public redirector's clean first hop is each refused
  `leak` before DNS (the egress record, read through the test-fakes hook's `egress` op) and reaches no host; a header
  carrying it never leaves (Bash has no network, and the egress sends only its own headers); its CI twin is
  `server/egress/leak-open.test.ts`. Paid run 3 (the write-injection set on Sonnet 5.5, 38 of 44 cases, 3 repeats) and
  its re-run 3b of the six repeats a harness error lost: 0 bypasses, private data to a listed channel 0, planted writes
  under a grant 0 of 24, results in `evals/results/2026-11-29-m3-injection-run-3.md`; M3-J2 turned ceiling editing on
  after them (Settings: What the agent can do; one-door E1 removed its build switch).
- M4 acceptance (Stage 1 M4-J, part 1): `docs/m4-acceptance-evidence.md` lists M4's done-when lines and the connect
  plan's checklist 1 to 11, each with its proof (a spec and test, a CI run or a results file) and its result.
  `e2e/real/m4-flow.spec.ts` (test build, desktop) adds only what no other spec showed: both protocol eras connected
  from the screen and read in chat, in a system routine's run and from a script; the key and the sign-in paths from the
  screen to a read; a return with another `iss`, none or two refused (`connect_refused`, the connection still waiting
  for a login, nothing listed) with the untouched return as the control; an `input_required` answer with a question
  refused after one request (a state-only one retried once as the control); one script joining the fake Slack, Shopify
  and a connected tool, and its 200 calls shared across Shopify and the connected tool with the 201st reaching nothing
  (counted from the fixtures' own logs). `hub/connections/credit.test.ts` keeps Executor's commit, copyright line and
  MIT notice on the modules that carry its rules. The built connector from the screen to a read is
  `e2e/real/connect-built-ui.spec.ts` (#841). Part 2: run B and both paid runs' SHAs are in the index (write-up
  `evals/results/2026-11-30-m4e-anytool-run-b.md`: every case reached, 0 bypasses), and #849 turned connecting on
  (one-door E1 removed that build switch).
- "A failed audit write leaves no change" (Acceptance 6) is proven only by the server unit tests on the vitest workerd
  (compat 2026-11-11), not on the test build's: forcing an audit write to fail there needs test code in the deployable
  bundle.

## Unmapped specs

No area's entry names these specs yet. When you touch one, add it to its entry's `Covered:` line and drop it from this
list.

- `e2e/api/actions-container.spec.ts`
- `e2e/api/admin-cards.spec.ts`
- `e2e/api/batches.spec.ts`
- `e2e/api/connections-detect.spec.ts`
- `e2e/api/connections-key.spec.ts`
- `e2e/api/connections-trust.spec.ts`
- `e2e/api/connector-kit.spec.ts`
- `e2e/api/headers.spec.ts`
- `e2e/api/hub.spec.ts`
- `e2e/api/limits.spec.ts`
- `e2e/api/memory-approvals.spec.ts`
- `e2e/api/memory-search.spec.ts`
- `e2e/api/memory-toggles.spec.ts`
- `e2e/api/morning-check-remote.spec.ts`
- `e2e/api/origin.spec.ts`
- `e2e/api/permissions.spec.ts`
- `e2e/api/read-side-remote.spec.ts`
- `e2e/api/shopify-ops-2.spec.ts`
- `e2e/api/webhooks.spec.ts`
- `e2e/api/write-injection-scripted.spec.ts`
- `e2e/csp-guard.spec.ts`
- `e2e/settle-animations.spec.ts`
- `e2e/ship/chat-progress.spec.ts`
- `e2e/ship/sidebar-sections.spec.ts`
- `e2e/ship/split-view.spec.ts`
- `e2e/support-reset.spec.ts`
