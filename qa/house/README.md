# House QA journeys

Reusable live-QA flows for the house deployment, run after each house release (`VERIFY.md` §5, stage 3). Each journey runs at the cheapest stage that can prove it, so house covers only what needs house: the real Access sign-in, real model answers, real vendor reads and connects, real store data, and a short "the release landed" check. Everything a PR's preview or sandbox can prove is owned there instead (table below).

Each file is one journey for the global `live-qa` skill (`~/.agents/skills/live-qa`): `aside repl` JavaScript with the skill's `qa` helper in scope, role, label and text locators only, under about 100 s each.

House is the production test on Wasim's test stores, so these flows act like a real user: they send chats and connect tools. The skill's limits still hold: no typing passwords, codes or card numbers; no real-money payments or plan changes; anything created carries a `QA` name; the setup is left as found.

## Run them

```bash
node qa/run.mjs --target "$(gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops)" release chat vendors
```

- `--target` is the origin. It's never written into this repo: each flow says `__TARGET__` and `run.mjs` fills it into a temp copy, and scrubs it from what it prints.
- Name batches or flow files. Every flow in one call films into one run folder, `verify/<branch>/qa/<UTC stamp>-<names>/` (gitignored), and `run.mjs` builds one `qa-reel.mp4`, `raw.mp4`, `steps/` and `report.md`.
- `--run <dir>` picks the folder, `--interval <ms>` overrides every flow's frame interval, `--title` names the report.
- Exit: 0 PASS, 1 a flow failed or crashed, 2 nothing filmed, 3 the captioned reel didn't render (the evidence is intact), 75 another QA run is using Aside.
- One Aside run at a time. A run opens a tab in Wasim's main Aside window, so tell him if he's at the Mac.
- Then follow the skill: look at every still and a contact sheet of the reel (that's also the look-and-feel pass on what house shows), re-run a failed flow once into `<run>-rerun` (fails again: a finding; passes: flaky, with both reels), and report the verdict first.
- Reels stay local. One leaves the Mac only with Wasim's OK.

## House batches

| Batch | Flow | Why it needs house |
|---|---|---|
| `release` | `release-landed.js` | The real Access sign-in, and main's current Tools layout with the real connections: the release landed |
| `chat` | `chat-answer.js` | A real model answer streams, finishes and survives a reload (old check A) |
| | `chat-read-notion.js`, `chat-read-paypal.js`, `chat-read-stripe.js` | Real vendor reads: the progress line, steps and sources name the vendor (old checks F and F2's read) |
| `vendors` | `connect-klaviyo.js`, `connect-customerio.js` | Real vendor consent, Review the tools, Confirm and connect (the connect retry) |
| | `routine-runs.js` | Real routine runs on real store data: no failed or lost runs in the last 24 h (old check K) |
| (manual) | Langfuse traces, below | Real traces from the house project |

## Owned by another stage

These journeys from the old QA prompt are proven on the PR, not on house. On a PR, QA films the changed flow plus the 2-5 journeys next to it, never the full list.

| Journey (old check) | Stage | Draft flow |
|---|---|---|
| Every screen at 1440 and 1100 px: raw markdown, unclamped text, empty areas, clipped labels (L) | PR preview | `qa/preview/look-and-feel.js` |
| Composer tools menu: logos, per-chat switches, the stacked chip (B) | PR sandbox | `qa/sandbox/composer-tools-menu.js` |
| Tools sections, counts, unfinished rows, Overview and Permissions (C) | PR sandbox | `qa/sandbox/tools-page.js` |
| A deferred vendor's "isn't available yet" notice (D) | PR sandbox | `qa/sandbox/connect-deferred-xero.js` |
| Approval card and its 5 s hold (F2) | PR sandbox | `qa/sandbox/chat-approval-wait.js` |
| Question card, on Approvals and answered in chat (G) | PR sandbox | `qa/sandbox/chat-question-card.js` |
| Routine from chat, live update, switched off (I) | PR sandbox | `qa/sandbox/routine-from-chat.js` |
| Side panel files, and the 1100 px split (H) | PR sandbox | `qa/sandbox/side-panel-files.js`, `qa/sandbox/side-panel-1100.js` |

The `qa/preview/` and `qa/sandbox/` flows were written against house's screens and have not run on their stage yet. Their first run there adapts the data they expect (house's Notion, PayPal and Stripe, its recent QA chats) to that build's demo or seeded data; check the sandbox's test sign-in works in Aside before relying on them. Run one with `node qa/run.mjs --target <the PR's preview or sandbox origin> qa/sandbox/<flow>.js`.

## Limits to know when reading a report

- A connect flow stops at a vendor sign-in form. Ask Wasim to sign in to the vendor in Aside, then run it again. A vendor that signs in through a popup (not the same tab) can't be clicked through: report that connect as blocked.
- The vendor consent button is found by its usual names (Allow, Authorize, Approve, Accept, Continue). If a vendor words it differently, fix the flow after the first run.
- Logos are `<img alt="">`, so a check can only tell a logo from initials, not the right logo from a wrong one. Judge which logo from the stills.

## Charter

Write `charter.md` in the run folder before filming:

```markdown
# House QA <YYYY-MM-DD HH:MM UTC>

- Target: house (HOUSE_BRAND_ORIGIN), build <main SHA the release deployed>
- Stage: 3, after the house release of <PR numbers or SHA range>
- What changed: <one line per PR in the release>; what of it only house can show
- Batches: release, chat, vendors, plus <a copy of release-landed.js with a step for the release's visible change>
- Writes allowed: house is the production test on test stores; anything a real user can do, QA-named.
  Never: passwords, codes or card numbers, real-money payments, plan changes.
- Left as found: <extra unfinished connects removed, QA data named>
- Time budget: <minutes>
```

## Writing or fixing a flow

- Learn the screen first, read-only: `aside repl` with `(await snapshot(pg, { interactive: true })).tree`. Then use `getByRole`, `getByLabel` and `getByText`; never snapshot refs, CSS classes or test ids.
- Streaming answers: wait for the finish, not the first token. The composer shows a `Stop` button while the agent works and `Send` again when it's done, so `qa.waitFor(stop, ...)` then `qa.waitFor(stop, ..., { state: "hidden" })`, then check the answer. A flow with a long answer sets `// qa-interval: 500` or `1000` so its frames don't flood stdout.
- Keep each flow under about 100 s: Aside stops a script at 120 s and the segment counts as crashed. Split a long journey into two files.
- A failure caused by the flow (a renamed button, a wrong guess about the page) is a test bug: fix the flow and film again into a fresh run folder.
- Check with `node --check qa/house/<flow>.js` before filming.

## Manual: Langfuse traces

Not a flow (it's another site and it's read-only). After the `chat` batch, open Langfuse (`us.cloud.langfuse.com`, project `inhouse-house`) in Aside, open Traces and find the last hour's traces whose input contains "QA check". Open the one for `chat-read-notion.js` and note: the user message, the answer, model calls with token counts and cost, and the tool steps, and that no secret, password, API key or token is visible. Change no setting and create or reveal no keys.
