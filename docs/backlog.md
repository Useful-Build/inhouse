# Backlog

The one list of open work that isn't a planned theme: deferred review findings, known bugs, flakes and small
follow-ups. Themes and their order live in [ROADMAP.md](../ROADMAP.md); a theme in progress has its plan in
[plans/](plans/).

How to use it:

- Add a line when a review, a test run or a live check finds something you don't fix in the same PR. Say what's wrong,
  where (file or spec), and where it came from (PR, review round, live test).
- Remove the line in the PR that fixes it, and name the PR or commit in that PR's body. Done items don't stay here.
- Keep hosts, account ids, run ids, emails and secrets out of this file. It's public.

Seeded on 2026-12-07 from the Phase 9 list. Items fixed by the Phase 9 packages (P1a to P13) and the codebase-health
round were checked against `main` and dropped.

## One door leftovers

- **Release 2 (PR 11)**: migration `0902_drop_inhouse_actor.sql` and the last clean-up
  ([plan](plans/2026-12-06-one-door-two-roles.md) sections 4 and 5.5). Waits for Release 1's live QA step 12 (the
  second-person checks as a Member and a second Admin) on the house.
- **Eval Access app**: it still names the stale `-eval-team` destination. Remove it (ops, dashboard).
- **Diagrams in Firefox behind Access**: the Bypass app on `/diagram-frame.js` (ops #63) is in place; the Firefox
  re-test on the house is still to do.
- **`/diagram-frame.js/<anything>`** serves the app shell under that Bypass app, since Access paths cover sub-paths (no
  data; its scripts stay behind Access). Answer 404 under `/diagram-frame.js/`, or serve the frame script by exact
  path only.

## Security and privacy

- **An agent-made routine needs no person's yes** (Stage 2 trust audit, M2): injected text in a person's chat can create
  a routine, or rewrite one of theirs, that runs on its schedule as that person, with only their On writes, the caps and
  Members' marks (`server/mcp/tools/routines/index.ts`). Accepted by Wasim on 2026-12-09: a routine asked for in the
  person's own message starts on, and its creator's rewrite from their own message keeps its on or off. The
  off-by-default fix shipped and was narrowed. Known limit: the agent can delete a routine the person switched off and
  create it again, and the new one starts on like any create (the same accepted risk). What still holds: a routine made
  or rewritten anywhere else (a job's step, a service member, another person's rewrite) is off until a person turns it
  on; the card shows every create and rewrite with its instruction and a one-click off; a new instruction ends the
  routine's Always allow; and the agent can't turn an off routine on or run it.
- **Links inside files** written through `/files/` aren't run through the answer-link check (from #921 and #948).
  Needs a decision: refuse the save or rewrite the link, and what an export of order links should do.
- **Open-path 404 rests on Access's URL normalization** (#1083): the Worker 404s every spelling of `/oauth/client.json`
  and `/diagram-frame.js` it sees, but it is unverified whether Access normalizes double-encoded (`%252F`) and
  repeated-slash spellings before it matches its Bypass paths. Live QA on house: probe `/oauth/client.json%252Fx` and
  `//oauth/client.json/x` unauthenticated and confirm Access asks for sign-in or the Worker returns 404.
- **OAuth callback `code` and `state` in Workers traces**: the automatic request span records `url.full`, so
  `/api/connect/callback`'s one-time code and state can land in the brand's own Workers traces (7 days), as in Workers
  Logs today (tracing plan section 6.2 item 5). Revisit when Cloudflare offers URL or attribute redaction for auto
  spans, or move the callback's parameters out of the query.
- **Tool error text isn't scrubbed** (tracing PR 3 review): `turn_trace.error_text` keeps a failed tool's raw text (up to
  2 KiB), shown to the turn's owner in Technical. Route it through `scrubSecrets` once `server/trace/scrub.ts` lands, at
  write time and at read time (route 33) for rows written before it.
- **Provenance is prompt-only**: a token-free address copied from a record passes the leak check (#921).
- **Typed links across turns** (#919, skipped in #934): a routine whose WebFetch rule passed at start can spend a
  person's typed grant for the same URL on the same runner after an admin removes the host. Neither runner nor
  container generation identifies the turn, so binding needs a turn id.
- **`cut here: N more bytes`** (`hub/registry/cut.ts`) sits inside content the server controls, so a server can forge
  it. Add an envelope field in Inhouse's words (#902).
- **Hub and code mode limits** (#902): built connectors keep the 20 s fetch and 30 s deadline, not covered by S-23; a
  script that holds all 32 MiB may exceed the Dynamic Worker's memory (fails closed; document it); a cancelled run
  holds its code id for 125 s; check on a real runner that an answer over 50,000 characters still reads as framed.
- **`invalid-args-words.ts`**: `fieldOf` can print any key matching `FIELD_NAME` from a future `z.record`, and the
  custom-message regex could pass a future refine built from input. Allow-list both before adding record schemas
  (#899).
- **Diagram style scanner** (`src/diagram-frame/style-addresses.ts`): a directive across lines (`class%%{a⏎}%%Def`), one
  that ends early by Mermaid's own pattern, and a second statement on one line without `;` can hide a style statement.
  Pinned as known gaps in `style-addresses.test.ts`; the frame policy and `tidySvg` still stop the load. Fix: one
  `mermaidDirectiveEnd` matching Mermaid 12.3's pattern (#952, #935).
- **Diagram figure text**: `tidySvg` should refuse a figure whose text holds a web address the source doesn't spell
  (a date axis can draw a token's digits). The source reading in `diagram-links.test.ts` needs auditing on every
  Mermaid upgrade (#953).
- **A line break inside a Mermaid init directive value** draws as two rows but reads as one (directives are dropped
  before the break reading). Pre-existing, the generator doesn't reach it (#978).
- **Diagram frame residuals** (#923): `<link rel=preconnect>` and dns-prefetch aren't governed by CSP; the frame's
  timers are response deadlines, not execution limits, so a synchronous render can block them.

## Answer links

- **Ordinary diagrams removed**: a clean address followed directly by `<br/>` or diagram syntax
  (`A["https://shop.example.test"]-->B[Done]`) and a link with no path in a round, curly, circle or hexagon node can
  remove the whole diagram (found in #965). Fix: read a label's own end from its opening delimiter. Not overly strict
  is the rule here.
- **Small dense diagrams** sit close to the parse budget, and an overflow removes the whole answer. Watch the margin
  when the readings change (#995).
- `server/egress/answer-links.ts`: an overflow-only batch still calls the typed-link RPC; skip the lookup when no
  non-overflowed scan has candidates (#921).
- Resource sort and the fallback binary search in `answer-links.ts` aren't metered; span validation checks content and
  delimiters, not token identity (tests only). Derive spans from parser source coordinates (#921).
- Route and property tests wire `answerUrlLeaks: url => store.checkUrl(url)`, so the real store never sees the written
  spelling; pass it through (#921).
- The SDK resume transcript (`runner/src/store/adapter.ts`) is stored without the answer-link check. Only the SDK reads
  it; documented in #948, keep it that way unless it's ever shown.

## Permissions, outbox and spend

- **Web search can settle past the cap** (pre-existing): at $9.60 spent, a search quoted at $0.37 reserves $0.40 and
  can bill $0.408. Reserve against an enforceable bound or refuse search when it can't fit; decide whether a strict
  cap is a release requirement (#922).
- **Stale low quote**: when another turn frees money between the room read and admission, the call still goes out
  clamped. Needs the egress to send both the clamped and full worst case (#922, deferred in #949). Also the race where
  a turn's end lands before its release.
- **A clamped call near the 2,048-token floor** can end short with no notice; add a "close to your cap" note below
  about 8k, or raise the floor for thinking modes (#922).
- Check that Instant turns and routines are never told to "pick a cheaper model" (#922; `cheaper-mode.ts`).
- Cite the doc for the `budget_tokens` claim, or lower `thinking.budget_tokens` below the clamped value (#922).
- **The house's first message hit the per-message ceiling** (live test, 2026-12-05): a Fast chat stopped with "about
  $0.002 of $5.32 left"; regenerating worked. Find out whether the turn really spent it or the per-call worst-case
  holds filled the ceiling.
- **Brand-wide day sum**: index `permission_grants(operation)` for it (#892). Person deletion removes the holder's
  `permission_grants` rows the same day, so that day's sum loses their units (`ops/delete/rules.ts`, rare).
- `server/permissions/members-approve.ts`: make "0 never matches" structural (`AND mark_rev > 0`); the `0898.test.ts`
  check should also forbid `SET ... mark_rev =`; reword the `batch/answer.ts` and `send.ts` comments (#938).
- `remainderStmts` copies the exact card's `scope_key` into a collecting remainder row (harmless today); the covers
  line ignores `bulk_threshold`; confirm Shopify's tag NFC behaviour against `canonicalTags` (#894).
- **notify-slack, removed member**: `send.ts` `runPerson` falls back to 'admins' when the chat owner is no longer
  active, so a private chat's Slack text can reach every Admin's bell. Return `owner_inactive` for a non-system scope
  (one-door slice 1 review).
- **Member changes don't re-check the caller at commit**: `invite`, re-invite, `changeRole` and `remove` in
  `server/db/members.ts` don't check the caller is still an active Admin, so a demoted Admin's slow request can still
  land. Add a live-caller guard in each statement, 403 on refusal (one-door slice 2 review).
- Admin-versus-second-Admin refusal unit tests on the write and control routes 23, 25 to 31, 39 and 49 (one-door slice 1
  review).
- **An outbox send doesn't carry its turn's request id**: the send is its own scheduler task (`server/outbox/dispatch.ts`
  `outboxSend`), often after a person's approval, and mints `outbox-send-<uuid>` for `WriteRequest.requestId`. The
  action's own rows and audit lines from the turn do carry it (`egress/actions.ts`). Joining the send needs the request
  id stored on `outbox_actions` (a migration); until then join by action id (tracing phase 1).
- **An approval that comes after the wait gives the agent no answer**: a connected tool's call that needs approval
  hands its answer to the turn only while that turn waits (`server/egress/actions.ts` `sentResult`, 120 s and 30 s more
  once approved). Approved later, the resume turn (`server/do/brand-agent/asks.ts`) carries the ref alone ("<tool> ran"),
  so a lookup on a server that marks nothing read-only returns nothing. The resume's text is the person's turn, not
  outside data, so the answer can't ride there: let the `approvals` tool's view return it framed and captured as that
  connection's (2026-12-08 vendor live test, N2).
- **The prompt still says only a switched-On call's answer comes back** (`server/prompt/actions.ts`
  `CONNECTED_WRITE_WORDS`): an approved call's does too now, and the tool's listed description says so. Word it with the
  next prompt edit, which runs the evals (2026-12-08 vendor live test, N2).

## Files, Library and skills

- `server/mcp/tools/library/index.ts`: a raw markup row refused by `exact` is told "a type that can't be brought into a
  chat"; give it its own hint ("needs to be re-saved"). No real data triggers it today (#916).
- `server/files/store.ts`: `capped` is a false positive when the match list ends at exactly `scanMax` rows; read one
  row past the cap (#930).
- Runner outputs guard: a refusal suggestion can hold dot segments for synthetic `inputs/f_<id>-..` names (still
  denied), and `.mcp.json/<sub>` falls to the broad Edit allow before the kernel refuses it (#873).
- `runner/image/lib/chart.umd.min.js` still ends with a `sourceMappingURL` line; strip it when inlining. Optionally
  vendor the python-pptx wheel. Spreadsheet formula injection is advisory only (no save-time scan) (#907).
- Chat file notes after a reload: the `file.refused` note (a file the agent made that wasn't saved) and the
  `files.restored` "left out" note are live only (`src/screens/chat/view.ts`, the BrandAgent emits them and stores
  neither), so a page reload drops them; the saved files' chips stay (route 24's `files`). Storing them needs a stored
  row per note (an end-row style event in `chat_messages`) (live test on the house deployment, chat files reload fix).
- Built-in skill pages: retire `SkillPageV1Schema` and the `X-Inhouse-Skill-Page` header after one release cycle
  (#918). The Share dialog shows the live date and label, not the captured ones; `Skills.tsx` uses a dummy
  `{ id: '', rev: 0 }` in the demo.

- SheetJS (`xlsx`) is vendored from cdn.sheetjs.com (`app/vendor/xlsx-0.20.3.tgz`), so `npm audit` and Dependabot
  don't cover it: check https://cdn.sheetjs.com and its advisories by hand on each SheetJS release, and bump it as
  `docs/adopted-libraries.md` says.
- Deck previews (`app/runner/src/files/convert.ts`): watch TDF's security advisories and Debian's `libreoffice` tracker
  for an OOXML Impress CVE, and bump the pinned tarball as `docs/adopted-libraries.md` says; if Debian ships a patched
  build again, moving back to it saves owning the patching. No CJK font is installed, so Japanese, Chinese or Korean text
  in a deck shows blank in its preview (Noto CJK adds about 100 MB). Conversions aren't limited across sessions: several
  decks at once on one runner each take up to 1 GiB; if that ever bites, a runner-wide queue, or the research's phase 2
  (the same conversion in its own scale-to-zero Container with no network).
- Slides skill (`app/runner/image/plugin/skills/slides/SKILL.md`): its `fit()` sets a placeholder's left and width
  only, and python-pptx then writes y=0 and cy=0 for it, so a title can sit at the slide's top with no height (in
  PowerPoint and in the PDF preview alike). Keeping the layout's top and height fixes it; held out of the slides preview
  PR, which keeps the agent's decks unchanged.
- File cards don't say how many sheets a workbook has or pages a PDF has ("Excel sheet · 3 sheets · 24 KB"): that
  needs each file read for its card, or the count stored at save.

## Chat and screens

- **Chat titles, slow side model** (fleet review of #1175): a title call still out when the turn has its result gets
  `TITLE_GRACE_MS` (2 s) beside the end's saves, then is cut and the chat keeps its first message
  (`runner/src/session/core.ts`). Nothing asks again later, so a chat whose side model answered slowly once never gets
  its short title. If that shows up in the `chat_title_failed` logs, name it off the run (a Worker task after the turn).
- Demo "tool changed" notice still uses the old per-tool wording: `src/agent/sample-data/notifications.json` (the
  Larkdesk notice) and `src/agent/mock.connections.test.ts` say "A connected tool changed...", while the product now
  sends one notice per connection ("Larkdesk changed a tool..."). Move them to the new wording, and the demo Tools entry
  in `docs/features/routines-activity-tools-skills-usage.md`, after #1166 merges (both change the pop-notifications
  baselines). From the per-connection notice PR.
- Side panel page frame (`src/screens/library/Previews.tsx` `PageFrame`): a link in a saved page with no `target` sends
  the frame itself to the address, which the app's `frame-src` refuses, so the frame shows the browser's refusal until
  the page is opened again. Options: the agent's page guidance asks for `target="_blank"`, or the preview stamps a
  `<base target="_blank">`. No browser test opens a new tab from a page yet (the demo page has no link). From the
  split-view PR.

- **Fold a single progress note** ("1 update · 8 steps") like two or more, so the answer card stands alone. Approved
  by Wasim on 2026-12-05; `src/screens/chat/bubbles.ts` still keeps one note as a bubble.
- **Routine card in the product**: only the demo sends a `routine` part. `routine_create` and `routine_update` should
  return a card (name, schedule, next run, Open) as the demo does.
- **"Switched to <model>"** shows only after the answer ends; stamp the picked model when the run starts.
- **Composer prefill**: "Edit in a chat" on a routine or skill leaves the caret at the start; put it at the end.
- **Diagrams**: two figures in one chat are both labelled "Diagram 1"; the diagram actions sit above the figure (check
  the spec); no e2e measures a diagram's size, so add the ready-made test from the #1002 review to
  `e2e/diagram-types.spec.ts`.
- **Scroll**: a scrollbar drag may leave following on, since the follow gate treats pointerdown as resume (#975).
  `Parts.tsx` `min-h-lh` assumes a one-line status line; `LiveSteps.tsx` has nothing to anchor on with only the status
  line in view (#898).
- **Live updates, what's left**: an invited person's first sign-in sends no `members` notice (the bind is in the
  sign-in path), so the Invited tag clears only on the next focus. A routine's run history (`Routines.tsx`) and a long
  job's card (`JobStatus.tsx`) still re-check on a timer as well as on the notice; drop the timers once the notices
  have a release behind them. `usage` is read twice at the end of a person's own run (the run's end and the notice).
  The connect card's one-off question read, a skill page's own read and the batch sheet aren't on the notice. The
  saved screen state (`localStorage`) is last-tab-wins across two tabs. An older chat page being scrolled to
  (`loadHistory` with `more`) while a read after a gap replaces the thread (more than a page was written meanwhile)
  lands in front of the new page with the turns between missing; drop it when the thread's cursor has moved. A
  refused sign-in return (`GET /api/connect/callback`) still sends `tools` to every tab (one read each); send it only
  when the return connected something. A socket that dies before the server's first `pong` (the page's first 35
  seconds) isn't found by the heartbeat. While a page loads, a change made between a list's first read and the
  socket's first open is told to no one in that tab (a first open is no catch-up), and a notice for a list whose
  first read is still out is dropped (`refreshList` reads again only a list that is ready): both wait for the next
  notice or focus.
- A tag holding curly quotes can still read ambiguously on a card even with the display escape (#937, #952).
- **Composer tool switches** (from #1082): switching off a built-in tool (Shopify) in "Tools read in this chat" is
  still the screen's alone; only tools connected by address reach the run (`connectionsOff`). A built-in needs the hub's
  compiled reads and `code_run` to honour it too. The switches are also one map for the session, not per chat, though
  the menu says "in this chat". Chats' empty state (`Chats.tsx`, `readingTools`) still names built-in tools only.

## Evals and prompts

- **`pool_full`**: eval-run counts `cancel:pool_full` as a fail; runs were lost on 2026-12-05 and 12-06. Count it as not
  run and retry once, or size the eval pool against `RUNNER_POOL`.
- **Dictation**: join hyphenated digit groups ("104-42") in `cleanDictation`; store product names as the
  `initial_prompt`; measure punctuation on a few real recordings, not the synthetic set
  (`evals/results/2026-12-05-dictation-accuracy.md`).
- **Charts**: images in a chat show as small file previews and can't be enlarged. Part of the side panel theme in
  [ROADMAP.md](../ROADMAP.md).
- `evals/capability/fake.ts`: the fake's `cardKind` doesn't model the server's `kindOf`, so a fake CAP-08 can't catch
  that drift; `cards.ts` doc wording reads as if "once" were a kind of Approve (#928).
- `server/api/skills.test.ts`: the digest tests don't compare `version` with the bytes route 84 serves (#929).
- **CAP-08 still runs the old off-by-default shape**: since 2026-12-09 a routine asked for in the person's own chat
  starts on, so its asker's turn-on step (`personTurnsRoutinesOn`, `evals/capability/product.ts` `routinesOn`) finds
  nothing to do on the product target. The fake target (`evals/capability/fake.ts`, `runner.test.ts`) still models
  "saved off", and the second chat still says "I turned on". Make CAP-08 one chat (make it, then run it once) and drop
  the step, with an eval run to re-baseline.
- **Switched-off connections in the prompt** (from #1082): the turn's prompt may still name a connection switched off
  for the message (its tools aren't listed or run). Pass `connectionsOff` to the prompt's apps line (an eval run).
- **System routine model floor** (`server/routines/brand.ts` `SYSTEM_ROUTINE_FLOOR`, from the store check on Haiku):
  with Sonnet switched off, a brand on Instant still runs the store check on Haiku 5.5 (the floor doesn't try Opus or
  Max). A deferred call's resume in the store check's chat (`asksDeps` `defaultSettings`) runs on the brand's default,
  not the floor. The morning-check eval has only been graded on Sonnet 5.5; no run shows how team routines fare on
  Instant at Low effort.
- `server/prompt/turn-context.test.ts`: the margin test still uses `badName`; `too_large` is the longest reason now,
  and the property bound isn't a true bound (#910).

## Hub and Shopify

- **A failed connect by address reads as unfinished**: the Tools list's Not connected rows can't say "Didn't connect" with
  a reason for a connection by address, because the hub's `lastError` (hub/connections/record.ts) isn't in the listing
  route C syncs (`summaryOf`, `RuntimeConnection` in server/api/tools.ts). Carry its code (as a `connect-reasons` code
  where one fits) to `ToolConnectionDetail` and map it in `src/screens/tools/list.ts` (the Tools list two-sections PR).
- `figures_waiting_page` counts archived unfulfilled orders as waiting: add a `status:open` search key (scope
  widening, ledger) and filter (#932).
- `hub/packs/ecommerce-shopify/figures-tools.test.ts`: the title says "and on a test order" but no spec has one;
  retitle or add it (#932).
- Tool page "Last read" for a tool connected by address: route C (`app/server/api/tools.ts`) has no recorded read time
  for an MCP connection, so the page shows none (the 2026-12-08 vendor live test asked for it). Record the last
  successful read per connection (hub or D1 copy) and show it in the page's Connection list.
- Personal connections: one whose owner is removed stays (no run uses it, and no screen lists it to anyone) until an
  Admin removes it by id. List orphans to Admins for removal, or remove them with the member. Each also counts toward
  the brand's 20 connections where other Admins can't see it, so the cap can refuse with no visible reason.
- Personal connections: the prompt reads the hub's `listConnections` on every turn with a connection, to know whose each
  is. If that read shows up in turn start time, copy `owner` into `tool_connections` (an additive migration).
- Scope step-up: the hub remembers a 403 `insufficient_scope`'s scopes on the record (`stepUp`) and the next sign-in
  asks them, but the tool page doesn't say so. Add `stepUp` to the hub's `ConnectionView`, carry it through the server's
  connection read, and show "Sign in again to allow this" on the tool page's sign-in line (audit row #22).
- Vendors deferred until a client needs them (`closed` in `app/shared/catalog.ts`; refused `not_approved`, "isn't
  available yet", at the Address step; Wasim, 2026-12-09): Xero's `mcp.xero.com` takes only client IDs it has
  allow-listed (audit idea 5); Canva's `mcp.canva.com` refuses our return address; Intercom and Square check registered
  return addresses against an allowlist. When a client needs one: register an Inhouse app in Xero's or Canva's developer
  portal and add its developer server (`api.xero.com/mcp/v1`, `api.canva.com/connect/v1/mcp`, both "register an app"
  connects) as a new catalog entry; or ask Intercom's support or Square's allowlist form to allow each brand's return
  address, then drop `closed` (2026-12-09 connect QA).
- Klaviyo: on house its first tool list after sign-in failed for a reason the review hid as "offers no tools" (now shown
  with the reason); read it on the next live try and fix what it names (2026-12-09 connect QA).
- Connect wizard: a vendor entry left half-connected by an earlier try (Gorgias, Airtable) shows "Signed in at <host>"
  and "Reading its tools" for a moment before the browser leaves for the vendor's page, and failed tries stay in the
  Tools list as "Being connected" with no reason shown (2026-12-09 connect QA, report items 3 and 9).
- A sign-in connection that holds a refresh token and whose server answers 401 to its access token (revoked, or
  expired early) records the list as failed and shows `unavailable` ("isn't answering"), and no renewal is tried
  until the token's own expiry (`listFailed` in hub/connections/snapshot.ts). Renew once on that 401 and end the login
  if the renewal fails; a login with no refresh token already ends there (`endLoginAfter`, 2026-12-09 Mailchimp check).
- Mailchimp's sign-in gave no refresh token on house (2026-12-09: no renewal was ever tried, and its tools stopped once
  the access token expired), so it now asks for a new sign-in each time the token runs out. Its metadata lists no
  `offline_access`; find out on a live sign-in how long its token lasts and whether asking `offline_access` gets a
  refresh token.
- No aggregate byte cap across a brand's up to 20 connections in `connectionReads.list` (`hub/connections/read.ts`),
  `listWriteToolsMethod` (`hub/connections/write.ts`) or the `tools/list` answers, so 20 connections at 2 MiB each can pass
  Workers' 32 MiB RPC limit (it already could, at about 34 MiB, before the larger tool bounds). Past it, listing fails and
  every MCP write is refused. Add an aggregate cap or page per call (hub tool bounds PR, review round 1).
- `McpToolPage`: on an already-live connection with no changed tools, re-listed `new` tools show as "Waiting for review"
  with no button to open the review, which is only reachable at `#/tools/connect/<slug>`. Add a "Review" button to that
  state (hub tool bounds PR, house QA).

## Tests and CI

- `runner/test/run/lifecycle.test.ts` fails or flakes on the Mac; check it in CI.
- `.github/workflows/targeted.yml`: the comment says the phone projects "exist only with PHONE set"; they now match no
  test unless `PHONE=1` (#927).
- `e2e/live-scroll.spec.ts` "row above grows" hit twice in a day before #975; watch for a repeat.
- `e2e/visual.spec.ts`: a hairline on a near-white ground is under the compare's per-pixel threshold (Playwright's
  default 0.2), so it can come or go unseen. The 1440x900 baselines from #1161 (`act-today` and others with the full
  sidebar) lack the sidebar's foot divider (`#efefef` on `#fafafa`) that the app draws there, and still pass. Refresh
  them with `--update-snapshots=all` in one batch, or lower `threshold` for the visual projects and see what it costs
  in noise. From the #1166 review.
- `scripts/gate/lanes.mjs`: the new egress host check scans only `server/egress/`, `hub/connectors/` and `hub/packs/`
  (`EGRESS_CODE`), so a literal outside host anywhere else in `app/server/` (for example `server/trace/`) passes
  unseen. Widen it to all product server code and prove it with a `lanes.test.mjs` case: a new
  `'https://x.example.com'` in `app/server/trace/a.ts` yields an `adds an egress host` ledger item. Referee change
  (Lane 4), and the gate runs from `main`. From the #1127 review.

- `app/src/state/started-chat.test.ts` "one question from Today makes one chat" failed once in a full local `test:unit` run
  ("the answer ended: expected [ 'chat-new-...' ] to deeply equal []") and passed alone; likely timing under load.

## Tracing

- **Scrubber: a cut known value holding `%XX`** (`server/trace/scrub.ts`, exporter review): a known value like
  `Ab%41%42...` cut by a size cap keeps most of itself, since the cut-start rule runs on decoded text. Fix: also run
  `cutKnownStart` on the text before percent-decoding. Test: cut such a value at every offset from 8.
- **Scrubber: a credential name before a known value, in text with a `%`** (`server/trace/scrub.ts:653`, exporter
  review): `Bearer PREFIXhunter2hunter2 %20` with known `hunter2hunter2` gives `Bearer PREFIX[secret:known] %20`, so the
  part in front of the known value leaks. Fix: let the credential-name rule run on the text before known values are
  replaced, or widen the hit to the name's whole value. Test: that input scrubs to `Bearer [secret:...]`.
- **Scrubber: a percent-encoded known value with a non-ASCII character** is never caught, even whole. Worker secrets
  are ASCII in practice. Fix: encode known values with `encodeURIComponent` for the percent form. Test: a known value
  with `é`, percent-encoded.
- Index `usage_turns(created_at_ms, turn_id)` (forward-only migration, no new table to register) if the table passes
  about 1M rows: the daily Langfuse delete read scans it for the oldest 1,000 turns past 90 days, and an index adds a
  write to every start hold (`ledger.reserve`), so it isn't worth it before then.
- Langfuse tool spans carry no arguments, no result and no duration: `turn_trace` records a call's start and outcome
  only (the arguments and results are in the generations around it). Follow-up: send `tool` spans from the egress
  (`egress/hub.ts`, `egress/actions.ts`), which know the arguments, the result and the real start and end; the
  `turn_trace` spans then stay as the fallback for built-in tools. From the exporter PR (`feat/tracing-export`).
- A subagent's model calls (generations) sit at the trace's root, not under its `Agent` tool span: the egress doesn't
  know the tool use id a call runs under. From the exporter PR.
- A `BrandAgent` evicted between a turn's settle and its Langfuse send loses that turn's root and tool spans: the send
  is held only by `waitUntil`. A durable fix is a `trace-export:<turnId>` due task written in the settle's own step and
  sent from the alarm, but its send (up to 5 s) would then sit in the scheduler's 10 s pass budget; not worth it at
  this rate. From the exporter PR.
- Person deletion has no production caller yet (`ops/delete/person.ts`); its caller must pass the Langfuse key so a
  deleted person's traces go too. A gate before the first brand key (`docs/runbook-tracing.md`). When that caller
  becomes a scheduler task, cap the delete batches it sends per pass (person deletion has no total deadline). From the
  exporter PR.
- A late approval re-send can race the turn's own trace send, so an older approval state may land last in Langfuse.
  The window is the few seconds between settle and send; accept unless it shows up. From the exporter PR.
- `fitMessages` turns the whole conversation into JSON on every model call before the call's lease is released
  (`egress/model.ts`); move it into the export sink's promise if model-call latency shows it. From the exporter PR.
- **Scrubber: credentials that still pass** (`server/trace/scrub.ts`, scrubber round 3 review). Each survives today:
  command flags with a space (`--password x`, `--token x`, `--api-key x`, `mysql -pX`, and `["--token", "x"]` in
  `scrubDeep`); plural and short field names (`tokens`, `secrets`, `api_keys`, `bearer`, `auth`, `pwd`, `jwt`,
  `signature`, `accessKey`, `access_key`, `STRIPE_KEY`, `{api: {key}}`); `sig=` and `X-Amz-Signature=` in signed URLs
  and `AccountKey=` in a connection string; vendor keys with no rule (SendGrid `SG.`, Meta `EAA`, GitLab `glpat-`,
  npm `npm_`, Hugging Face `hf_`, Notion `ntn_`, WooCommerce `ck_`/`cs_`, Twilio `AC...:...`, Klaviyo `pk_` outside a
  header); a token as the URL user with no password (`https://<token>` then `@host`); `cookie=a=b; c=d` (stops at the
  first `;`); `Authorization: <letters only>` with no scheme; `Authorization: Bearer` with the token on the next line;
  a two-part `eyJ...` JWT with no signature; a known value in base64 or with `\u002f` escapes; letters-only
  `password: <value>` under 65 characters.
- **Scrubber: ordinary text it eats** (`server/trace/scrub.ts`, scrubber round 3 review; decision 0034 makes this a
  cost): code after a credential name (`const password = req.body.password;`, `apiKey: process.env.API_KEY,`,
  `const token = tokenizer.encode(text)`, `password: z.string().min(8)`, `fetch(url, {credentials: "include"})`);
  analytics and chat session ids (`session_id`, `ga_session_id`, `sessionId: chat_...`); `{"token":" Hello"}` in
  logprobs; `nextSyncToken` (a cursor); `xoxo-valentines-candle-set` (the `xox[a-z]-` rule needs a digit);
  `docker run -u 1000:1000`; `Basic Tier12345678 plan`; `we use cookies=yes`; `authorization: Basic plan needed`;
  `Authorization: handled automatically` and `Authorization: expired 2026-12-08` (after an unlisted scheme word, a
  12+ letter word or one with a digit reads as a credential); a truncated key with a blank line inside its body keeps
  the part after it (by design, exporter scrubs before it cuts).
- **Scrubber: inputs outside its types** (`server/trace/scrub.ts`, scrubber round 3 review):
  `scrubSecrets(undefined, [])` and `scrubSecrets(text, null)` throw, and `scrubDeep` passes a `bigint` through so a
  later `JSON.stringify` throws. The exporter (tracing PR 5) must pass strings and an array, or `scrubSecrets` should
  guard and `scrubDeep` should write a bigint as a string.
- **Scrubber: time tests are generated, not adversarial** (`server/trace/scrub.test.ts`, scrubber round 3 review): the
  hostile inputs repeat one unit, and the 100 KB ceiling misses a quadratic scan with a small constant. Add units that
  nest one pattern inside another's value (a name inside a truncated key, a BEGIN line inside a BEGIN line) and a
  fuzzer over fragment pairs with the doubling check in the deep tier.

- **Scrubber: a known value that holds `%XX`, shown JSON-escaped, passes** (`server/trace/scrub.ts` `knownNeedles`,
  scrubber round 3 fix run): known `K#%00 \.0 ^` written as `K#%00 \\.0 ^` survives, because the text is
  percent-decoded before the scan and no needle is the escaped form decoded after. S1 finds it at 1,000 runs
  (`PROP_SEED=-1144046101`). Add the needle (escape, then decode) and replay that seed.
- **Scrubber: the deep doubling check is noisy on a loaded machine** (`server/trace/scrub.test.ts`): it read 3.3 and
  4.5 on inputs that are linear (a backslash run before `\"cookie\":`, `Bearer ` repeated) on a laptop at load 28.
  Watch it in `deep.yml`; take the best of several timings if it flakes there.
- **Scrubber: not idempotent on a JWT start glued to a percent-encoded Authorization header** (`server/trace/scrub.ts`):
  S3 found `a=1&b=eyJabcd.eyJabcd.authorization%3A%22Basic+connect+https%3A%2F%2Fu%3A!*0*a~~.%40db.example.com%2Fx+now`
  (no known values; property seed 563566538 at 1,000 runs). The first scrub leaves `Basic+connect+...`, the second turns
  it into `[secret:bearer]`. The text is half-formed, so nothing leaks on the second pass; make the first pass take it.
- **Scrubber: a known value cut inside a `%XX` it holds** (`server/trace/scrub.ts` `cutKnownStart`): the cut rule counts
  characters in the decoded text, and a value holding `%XX` decodes twice, so a cut of 8 or more of its characters can
  read as fewer and stay. Same root as the `%XX` known-value item above.

## Ops repo

- `eval-run.yml`, morning-check suite: the paid step passes only `--budget` and `--model` to `run.mjs`, so `cases` and
  `reps` are checked but never forwarded. Forward them, or refuse them for that suite.
- `house-release.yml`: add `--max-time` and retries to the runner image upload to R2 (two runs hung at the 30 minute
  job limit on 2026-12-06).
- `house-release.yml`'s access smoke (`access-check.mjs --house`) still uses plain `fetch`, so a "no such host" the
  runner cached can fail it. Use `authoritativeFetch` as predrain and warm-up do (ops #62).
