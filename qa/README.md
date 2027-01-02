# Live QA journeys

Reusable flows for the global `live-qa` skill (`~/.agents/skills/live-qa`), one journey per file: `aside repl` JavaScript with the skill's `qa` helper in scope, role, label and text locators only, each under about 100 s. `VERIFY.md` §5 decides what runs where. Live QA runs once, on house, after each house release:

- `qa/preview/` was written for a PR's preview (the demo build: fake data, no sign-in). It runs there only when Wasim asks. `look-and-feel.js` also runs on house after each release.
- The PR sandbox has no live-qa: Aside can't sign in there and there's no live model. CI's Playwright E2E proves those product flows on seeded data.
- `qa/house/` runs on house after each house release: what needs a real model, real vendors or real store data.

live-qa needs Aside on Wasim's Mac. These never run on cloud runners (`needs-local`).

## Run them

```bash
node qa/run.mjs --target "$(gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops)" release chat files vendors
node qa/run.mjs --target "$(gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops)" speed   # the speed bench, below
node qa/run.mjs --target <the PR's preview origin> preview
```

- `--target` is the origin. It's never written into this repo: each flow says `__TARGET__` and `run.mjs` fills it into a temp copy, and scrubs it from what it prints. `flow.js@Klaviyo` also fills the flow's `__ARG__`.
- Name batches or flow files. One call films every flow into one fresh run folder, `verify/<branch>/qa/<UTC stamp>-<names>/` in the main checkout (gitignored), and builds one `qa-reel.mp4`, `raw.mp4`, `steps/` and `report.md`. `--run <dir>` picks the folder (it must be empty), `--interval <ms>` overrides every flow's frame interval, `--title` names the report.
- Exit: 0 PASS, 1 a flow failed or crashed or the speed bench failed, 2 nothing filmed, 3 the captioned reel didn't render (the evidence is intact), 5 the speed bench was inconclusive, 64 usage, 75 another QA run holds the Aside lock (`~/.live-qa-aside.lock`; a lock whose process is gone is taken over), 130 stopped by Ctrl-C or SIGTERM (temp copies and the lock are removed).
- One Aside run at a time. A run opens tabs in Wasim's main Aside window, so tell him if he's at the Mac.
- Then follow the skill: look at every still and a contact sheet of the reel, and re-run a failed flow once into a fresh folder (fails again: a finding; passes: flaky, with both reels). A speed bench over budget or off its path is a finding at once. Report the verdict first. In PR text and comments write `house`, never its origin. Reels and reports stay local; one leaves the Mac only with Wasim's OK.

## Batches

| Batch | Flow | What it proves |
|---|---|---|
| `preview` | `preview/look-and-feel.js` | Every main screen at 1440 and 1100 px: no raw markdown or overflow; stills to judge layout (the one raw-markdown check) |
| | `preview/tools-and-composer.js` | Tools' sections (Needs you, then one per category), the composer's count and menu matching the connected tools, logos not initials, unfinished entries' buttons and Remove (the one count and logo check) |
| | `preview/found-to-fixed.js` | Today's fix button, one card for the whole fix, Change something, a new version, one yes and the counted line in Handled today; a fix that stops halfway and the card for what's left; the Slack morning summary's question; the 24 changes in Shopify's Permissions |
| | `preview/results.js` | Monday's line on Today opens last week in Results; October's line, the records behind each figure, the refunds adding up to the amount beside them; nothing claimed before the first check |
| | `preview/rules.js` | Not a problem asks why, a reason becomes a rule once its sentence is confirmed, the rules are listed, Undo brings the card back; what a rule left out has its line on Today and the rule can be removed |
| | `preview/reorder.js` | the low stock card's order-by date, quantity and cost, the sum behind it, one purchase order answered alone, then its file and the message to send, with nothing sent to the supplier |
| | `preview/approvals-page.js` | the list and the open request, three like requests on one answer with one left out, moving, opening and answering from the keyboard, a refund always on its own |
| | `preview/first-check.js` | day one waits for Shopify and not a time, then "Starting soon", then live progress tool by tool with what was found so far |
| `release` | `house/release-landed.js` | Access sign-in and main's Tools layout with the real connections. Every house run adds a step for the release's own visible change (`VERIFY.md` §5) |
| | `preview/look-and-feel.js@1440`, `@1100` | The same sweep as on the preview, on house's real data. Read-only |
| | `house/library-previews.js` | PDF and deck cards in Library draw their previews (an image that loaded), with no CSP or blob error in the console. Read-only
| | `house/tools-catalog.js` | Tools lists all 12 open catalog connectors with logos (connected ones under Connected), never a Connect for a closed entry; a catalog entry's Connect dialog opens and is closed without continuing; the first frames never offer Connect for a connected tool. Read-only
| `chat` | `house/chat-answer.js` | A real answer streams, finishes and survives a reload (the one real-answer check) |
| | `house/chat-helpers-crew.js` | A turn with two helpers: the status line counts them ("2 helpers are looking into it", "1 of 2 helpers has reported back"), a row per helper with its house, each row says "Done, N steps" and opens to what it found (never the SDK's hand-back frame or a tools-used tag), and the finished steps row says "2 helpers looked into it" with the houses lined up; survives a reload
| | `house/chat-read.js@Notion`, `@PayPal`, `@Stripe` | Each real vendor read: no approval card (one fails at once and is answered No), and the steps carry the vendor's logo. Stripe's generic read runs freely since #1965; the hub refuses only a call that expands a card's number or CVC |
| | `house/chat-approval.js` | A store write's approval card (no card fails), with Change something beside No; approving sends it at once, with no countdown and no Undo |
| | `house/chat-question-card.js` | A question in the composer: listed on Approvals, answered in my own words in chat, still answered after a reload |
| | `house/chat-question-steps.js` | A card of several questions: "Question 1 of N" in the composer and on Approvals, picking moves on and Back goes back, no empty answer bubble above the card, a reload on question 2 keeps question 2 and the first pick, and the answers go together into one reply that uses each |
| | `house/routine-from-chat.js` | A routine made in chat: on, shown in another open Routines tab without a reload, then off; deleted at the end (switched off first), whatever happened |
| | `house/chat-unread-dot.js` | A task that finishes while I'm on Tools gets the not-read dot (the row says "Finished, not read yet"), opening it clears it, a reload keeps it read; Stop is red while the agent works |
| | `house/new-task-refresh.js` | A reload of New Task shows its own frame (title and composer) from the first frames, never the Library's skeleton; title, 12px, line, 26px, composer (film at 100 ms) |
| | `house/today-composer.js` | Today arrives with its composer at rest (a pill), and the Model menu keeps it at rest; a field click opens it; presses inside the open box off the field (the strip beside the tools, the line over them) keep it open on every frame; a press outside rests it; New Task's composer is as wide as Today's; a question sent from Today opens the task it starts (one QA question)
| `files` | `house/side-panel-html.js` | A saved HTML file opens by itself, once, in the side panel, with its header and resize line |
| | `house/side-panel-md-csv.js` | Markdown and CSV files preview in the panel; at 1100 px the panel gives way, not the sidebar |
| | `house/chat-file-no-nudge.js` | A CSV made from the store's real orders is saved with no "shall I go ahead?" in plain text, and opens with rows |
| | `house/chat-pdf-report.js` | The PDF skill: a one-page report of last week's orders is saved and opens in the side panel (judge title, table and no raw markdown from the stills) |
| `vendors` | `house/connect-deferred-xero.js` | A deferred vendor gets the calm "isn't available yet" notice from house's server (the demo has no connect flow) |
| | `house/connect-detect-google.js` | Google Drive's official Workspace MCP address asks for a sign-in, never says connected; closed at the sign-in, nothing left behind |
| | `house/connect.js@Klaviyo`, `@Customer.io` | A real connect: consent, connected with the default levels, then one entry left |
| | `house/routine-runs.js` | No failed, lost, missed or partly unread run in the last 24 h (up to 6 routines) |
| `fix` | `house/fix-from-today.js@start`, `@card`, `@change`, `@approve`, `@result`, `@undo`, `@release`, `@tidy` | A real problem fixed from Today, one journey in stages (below): the card's button, one card, Change something, a new version, one yes, the counted line on Today and in the task, then the undo |
| `worth` | `house/results.js` | Results on the brand's own records: every figure above 0 opens a list that matches it, shown in full, and nothing claims money saved. Read-only |
| | `house/check-rules.js@rule`, `@check`, `@after` | A calm card's No becomes a rule I confirm; a real store check runs with it; Today says what it left out; the rule is removed at the end |
| | `house/reorder.js@plan`, `@facts`, `@order`, `@message`, `@close` | The reorder plan in a task, the facts told once, one purchase order on a card I approve, its file and the supplier's message for me to send; closed as never sent. Run it after a store check has read stock |
| | `house/approvals-page.js@ask1`, `@ask2`, `@answer` | Two like requests are one row and one card, reached from the keyboard, and one No answers both; no order is changed |
| `slack` | `house/slack.js@settings`, `@ask`, `@followup`, `@dm`, `@file`, `@approve`, `@change`, `@refund` | Inhouse in Slack, in Slack's own web page (below): on and linked, a question in a channel (working within 3 s by Slack's clock, the answer, the link to its task), a follow-up without the tag, a DM, a chart and a CSV, a card approved with its counted result, Change something then No, and a refund that only opens in Inhouse |
| (on demand) | `house/slack.js@summary` | Fix this on the morning summary's post starts the fix in a thread |
| `speed` | `house/speed-chat.js@1` ... `@4`, `house/speed-tool.js@1` ... `@6` | The speed bench (below): each send's time from the Send press to the first words, on the path its case is about, against `qa/speed-budgets.json`. A run over budget fails |
| (on demand) | `house/speed-idle.js@<task id>` | The bench's idle case: a follow-up in a task idle for 15 minutes or more finds a resumed session waiting |
| `klaviyo-speed` | `house/chat-klaviyo-speed.js@1` ... `@5` | A first-of-turn Klaviyo read in a new task each: the turn's trace numbers. The trace shows a tool call as 0ms, so take each call's own time from Langfuse (`mcp__apps__klaviyo_get_lists`, its latency); target under 5 s |
| (on demand) | `house/tools-remove-reconnect.js@Klaviyo` | Remove asks first and takes the tool off Connected; connecting it again drafts "What it's for" ("Drafted from Klaviyo's actions.") with the trust offer ticked; Done saves and the page shows the line. In no batch: Remove signs Inhouse out of the vendor, and Klaviyo's consent can lead to its own login, which only Wasim can pass. Run it with him at hand; a run that starts with the vendor removed only reconnects it |
| (manual) | Langfuse traces, below | Real traces from the house project |

## A fix from Today

The `fix` batch writes to the test store's Shopify, so film it alone, in order and whole: `node qa/run.mjs --target <house> fix`.

- **Set first, as an Admin on house.** Connectors, Shopify, Permissions: "Add tags to orders", "Remove tags from orders", "Hold orders" and "Release order holds" on Ask first (`@start` stops before it starts anything if one is blocked; block again what was blocked afterwards). Set "Stop overselling", "Pause selling" and "Add stock" to Ask first too, so those cards offer a fix instead of a settings step. In Shopify, Inhouse's write app needs `write_orders` and a fulfillment permission with its read (`write_merchant_managed_fulfillment_orders`, or the third-party one when a fulfillment service ships the order), and `write_products` for the product changes: a missing one only shows as a failed step that names it.
- **The day's problem.** It takes the first card whose fix is a Shopify change, else one the agent can only read or guide on, where it asks for a card itself and notes `NOT CHECKED: the agent's own card`. Today needs one card with a fresh fix button. A stopped fix ("Try again") is left alone, since it may be someone's real task: press Done on it, then Undo, and it starts fresh.
- **What goes out.** Never the agent's own plan: the change asked for replaces it with the tag `qa-fix` and a hold on one unshipped order. A card with any other step, tag or order is answered No.
- **What stays.** `@release` takes both off again; when it fails, do it by hand on the order `@approve` noted. The `QA fix <time> [card]` task, its log lines and the closed card in Handled today stay. The problem wasn't fixed, so a later check may bring it back.
- **Not checked here:** a fix that stops halfway (the preview's flow and CI hold it) and the morning summary's post in Slack.
- A re-run of a failed stage alone works for an hour after `@start`; after that, run the batch again.

## Slack

`node qa/run.mjs --target <house> --slack https://app.slack.com/client/<team>/<channel> slack`, in the test workspace, signed in to Slack in Aside.

- **Set first, as an Admin on house.** Tools > Slack on, with the channel picked, Inhouse invited to it in Slack and the signed-in Slack account linked. "Add tags to orders" on.
- **What goes out.** Messages in that channel and to Inhouse, all starting "QA Slack", and the qa-check tag on the test store's two newest orders. The refund, the second card and whatever a fix proposes are answered No.
- **`@summary`** needs a morning summary posted in the channel `--slack` names: run Morning check on house first, with that channel picked for it.
- `@followup` goes on in `@ask`'s thread, no older than an hour.
- **Not checked here** (tests hold them): forged and old requests, a repeat delivery, a double click, an outdated card, someone not linked, a guest, a Member on an Admin's card.

## Speed bench

The `speed` batch guards how fast a send feels on house. It runs after every house release (`VERIFY.md` §5), and a run that breaks a budget fails.

- **What it measures.** `lib/speed-probe.js` (put in front of each speed flow by its `qa-include` line) records, in the page and in memory only, the Send press, each chat-socket message's arrival, each step's tool name and the turn's timing record (numbers only). `speed-check.mjs` takes, per send, **first words** (Send press to the first words on the page: what a person feels) and **to the model** (the message reaching the server to the first request to the model: the part that is ours, without the model's own wait), and a tool read's slowest tool call.
- **The cases** (`speed-budgets.json`, a median and a worst-run budget each): a new task's first send, a follow-up, a tool read as a follow-up, a tool read in a new task, and a follow-up after 15 minutes idle (on demand: `speed-check` prints its command with the task's id).
- **The path is part of the case.** A new task's first send must run on the session started ahead of it, a follow-up on the task's kept session, and no tool server may connect again before the message goes in. A send off its path fails whatever its time: the 16 s first answers of 2026-12-17 were on the right session with two servers connecting again.
- **The report says why.** Every send's Path column says what served it (`ready: kept`, `ahead` or `cold`), why when it was cold, and what became of the page's signal (`docs/runbook-tracing.md` lists the codes).
- **Inconclusive is not a pass.** The bench's own surroundings can spoil a sample: sessions are started ahead for 4 tasks opened in a row per person and then one every 30 s (`run.mjs` waits 35 s before each speed flow, its `qa-gap` line), and a container holds 16 waiting sessions for up to 15 minutes. So start after 15 quiet minutes on house, with nothing else using it. A spoiled sample, or too few good ones, ends the run INCONCLUSIVE (exit 5): film again, and never read it as a pass.
- **A flow cut short still counts.** Each flow notes the probe's dump after every send (the last one is the flow's), so a send that hangs, or a flow stopped at Aside's time limit, leaves what it measured and fails on it. A case left with too few sends is inconclusive.
- **The idle case** is a run of its own, 15 minutes later (`speed-idle.js@<task id>`); `run.mjs` judges that run on the idle case's budget alone, and its second send still fails it when that send failed or left its path. An idle task with no resumed session waiting fails, and the fail names the runner's reason and what became of the page's signal: read both before blaming the release.
- **Judge a run again**, or several together: `node qa/speed-check.mjs <run folder>...` (exit 0 within budget, 1 failed, 3 inconclusive; `--cases <case,...>` judges only those). It writes `speed.md` and `speed.json` into the first run folder.
- **Budgets change by a reviewed edit only.** `--propose` prints what a run would propose (a quarter over each median, half over each worst run) and writes nothing. Tighten them when a change makes a case faster; raise one only with the reason in the PR. A breach is fixed or explained, never re-run until it passes.
- The judge's own tests are `app/scripts/speed-check.test.mjs` (CI's unit job).

## Limits to know when reading a report

- The connect dialog's buttons read "Continue" (after an address) and "Sign in to <Vendor>"; Klaviyo's consent button is "Approve".
- A connect stops at a vendor's sign-in or sign-up form (an email, username or password field) and presses nothing there: `connect.js` reports a failed `SKIPPED: not signed in at the vendor` check, `tools-remove-reconnect.js` fails with `BLOCKED`. A form that draws more than 1.5 s after the consent button can still get one press, with nothing typed. Ask Wasim to sign in to the vendor in Aside, then run it again. A vendor already connected is reported as a failed `SKIPPED` check: disconnect it on house first to test the connect. A vendor that signs in through a popup (not the same tab) can't be clicked through: report that connect as blocked. The consent button is found by its usual names (Allow, Authorize, Approve, Accept, Continue); a vendor that words it differently needs the flow fixed after its first run.
- Before a house run, check that house's sign-in in Aside is still valid. An expired session lands every flow on the Cloudflare Access login page: the batches report FAIL or exit 1, and the speed bench measures nothing. A run where no send reached the app is not a result. If the sign-in expires partway, what was measured before it stands, and a breach among it is still a finding. Either way, sign in to house in Aside again, wait the 15 quiet minutes and start over.
- `fix`, `reorder.js`, `chat-unread-dot.js` and `look-and-feel.js` find their task in the sidebar, so Recent Tasks must be unfolded there (Aside keeps a fold between runs).
- live-qa films only the flow's own tab. `routine-from-chat.js` checks the second Routines tab without filming it.
- Logos are `<img alt="">`, so a check tells a logo from initials, not the right logo from a wrong one: judge which logo from the stills. The demo's invented vendors (Larkdesk, Ledgerline, Tidewell) have no logo, so their initials are expected.
- What a flow creates in Inhouse (chats, routines, files) carries a `QA` name. A vendor connection keeps its vendor's name.

## Charter

Write `charter.md` in the run folder before filming:

```markdown
# House QA <YYYY-MM-DD HH:MM UTC>

- Target: house (HOUSE_BRAND_ORIGIN), build <main SHA the release deployed>
- Stage: house, after the release of <PR numbers or SHA range>
- What changed: <one line per PR in the release>; what of it only house can show
- The release's visible change: <the screen or text that proves this build is live>, filmed as a step in a copy of release-landed.js
- Batches: release, chat, files, vendors
- Writes allowed: anything a real user can do on the test stores. Never: passwords, codes or card numbers, real-money payments, plan changes.
- Left as found: the QA routine deleted, one entry per vendor
- Time budget: <minutes>
```

## Writing or fixing a flow

- Learn the screen first, read-only: `aside repl` with `(await snapshot(pg, { interactive: true })).tree`. Then use `getByRole`, `getByLabel` and `getByText`; never snapshot refs, CSS classes or test ids.
- Accessible names can join words with no space ("ShopifyOrders, …") and times use a narrow no-break space, so match a row by its name's start (`/^Shopify/`) or its text (`filter({ hasText })`), not by a pattern across its parts.
- Aside's Playwright differs in places, each seen on house:
  - `pg.url()` drops the `#route` after a reload, so read `location.hash`.
  - `isChecked()` is always false on a `role=switch` button, so read `aria-checked`.
  - A relative xpath locator throws `DOMException`, so walk the DOM in `evaluate`.
  - `filter({ has })` needs a page-rooted locator.
  - `goBack()` waits for a page load a hash route never fires, so call `history.back()`.
  - A name pattern ending in `$` can miss when an icon's ligature word sits in the button ("5 stepschevron_right").
- Streaming answers: wait for the finish, not the first token. The composer shows a `Stop` button while the agent works and `Send` again when it's done, so `qa.waitFor(stop, ...)` then `qa.waitFor(stop, ..., { state: "hidden" })`. A flow with a long answer sets `// qa-interval: 500` or `1000` so its frames don't flood stdout.
- Keep each flow's timeouts under about 100 s in total and cap any loop at a fixed count: Aside stops a script at 120 s and the segment counts as crashed.
- A check must be able to fail. A flow that can't do its journey (already connected, no card) says so with a failed check, never a pass.
- Clean up in `try`/`finally` when a flow leaves something running (a routine, a second tab).
- A failure caused by the flow (a renamed button, a wrong guess about the page) is a test bug: fix the flow and film again into a fresh run folder.
- Check with `node --check <flow>.js` before filming.

## Manual: Langfuse traces

Not a flow (it's another site and it's read-only). After the `chat` batch, open Langfuse (`us.cloud.langfuse.com`, project `inhouse-house`) in Aside, open Traces and find the last hour's traces whose input contains "QA check". Open the one for the Notion read and note: the user message, the answer, model calls with token counts and cost, and the tool steps, and that no secret, password, API key or token is visible. Change no setting and create or reveal no keys.
