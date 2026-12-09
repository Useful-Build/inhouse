# House QA journeys

Reusable live-QA flows for the house deployment, run after each house release (`VERIFY.md` §5, stage 3). Each file is one journey, written for the global `live-qa` skill (`~/.agents/skills/live-qa`): `aside repl` JavaScript with the skill's `qa` helper in scope, role, label and text locators only, under about 100 s each.

House is the production test on Wasim's test stores, so these flows act like a real user: they send chats, approve or deny cards, create and switch routines, and connect tools. The skill's limits still hold: no typing passwords, codes or card numbers; no real-money payments or plan changes; anything created carries a `QA` name; the setup is left as found (a routine a flow creates is switched off before it ends).

## Run them

```bash
node qa/house/run.mjs --target "$(gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops)" core-chat
```

- `--target` is the house origin. It's never written into this repo: each flow says `__TARGET__` and `run.mjs` fills it into a temp copy, and scrubs it from what it prints.
- Name one or more batches or flow files. Every flow in one call films into one run folder, `verify/<branch>/qa/<UTC stamp>-house-<names>/` (gitignored), and `run.mjs` builds one `qa-reel.mp4`, `raw.mp4`, `steps/` and `report.md` from them.
- `--run <dir>` picks the folder, `--interval <ms>` overrides every flow's frame interval, `--title` names the report.
- Exit: 0 PASS, 1 a flow failed or crashed, 2 nothing filmed, 3 the captioned reel didn't render (the evidence is intact), 75 another QA run is using Aside.
- One Aside run at a time. A run opens a tab in Wasim's main Aside window, so tell him if he's at the Mac.
- Then follow the skill: look at every still and a contact sheet of the reel, re-run a failed flow once into `<run>-rerun` (fails again: a finding; passes: flaky, with both reels), and report the verdict first.
- Reels stay local. One leaves the Mac only with Wasim's OK.

## Batches

| Batch | Flows | Old QA check |
|---|---|---|
| `smoke` | `smoke-tools.js`: Tools opens with its Connected and Not connected sections | (proves the flows run) |
| `core-chat` | `chat-answer.js` | A. A chat answer streams, finishes and survives a reload |
| | `chat-read-notion.js`, `chat-read-paypal.js` | F. A read tool call: the progress line and the finished steps show that tool's logo |
| | `chat-approval-wait.js` | F2. A Stripe read: if an approval card appears, approve it and check the 5 s countdown |
| | `chat-question-card.js` | G. A question card: listed on Approvals, answered in chat, still answered after a reload |
| | `routine-from-chat.js` | I. A routine made in chat: Created card on, appears on Routines without a reload, switched off |
| `tools` | `composer-tools-menu.js` | B. The composer's tools menu: logos (not initials), per-chat switches, the stacked chip |
| | `tools-page.js` | C. Tools sections and counts, unfinished rows' buttons, each connected tool's Overview and Permissions |
| | `connect-deferred-xero.js` | D. A deferred vendor gets the calm "isn't available yet" message, no vendor sign-in |
| | `connect-klaviyo.js`, `connect-customerio.js` | The connect retry: Continue, vendor consent, Review the tools, Confirm and connect |
| `files-look` | `side-panel-files.js` | H at 1440. Saved files open in the side panel; header buttons, Download menu, resize line |
| | `side-panel-1100.js` | H at 1100. The sidebar keeps its width and the panel gives way, then grows back at 1440 |
| | `look-and-feel.js` | L. Every screen at 1440 and 1100: no raw markdown, unclamped text, initials for logos, empty areas |
| | `routine-runs.js` | K. Each routine's run history: failed or lost runs in the last 24 h, with their reasons (read-only) |

Old check E (connect from chat) and J (errors throughout) aren't separate flows: every flow logs page errors and failed requests into `report.md`, and the reel shows any error banner.

Limits to know when reading a report:

- live-qa films only the flow's own tab. `routine-from-chat.js` checks the second Routines tab without filming it, and a vendor that signs in through a popup (not the same tab) can't be clicked through: report that connect as blocked.
- A connect flow stops at a vendor sign-in form. Ask Wasim to sign in to the vendor in Aside, then run it again.
- Logos are `<img alt="">`, so a check can only tell a logo from initials, not the right logo from a wrong one. Judge which logo from the stills.
- `side-panel-1100.js` continues in the chat `side-panel-files.js` made: run them in that order, in one call.

## Charter

Write `charter.md` in the run folder before filming:

```markdown
# House QA <YYYY-MM-DD HH:MM UTC>

- Target: house (HOUSE_BRAND_ORIGIN), build <main SHA the release deployed>
- Stage: 3, after the house release of <PR numbers or SHA range>
- What changed: <one line per PR in the release, with its acceptance checks>
- Batches: <smoke, core-chat, tools, files-look>, plus <a flow for each changed area that no batch covers>
- Writes allowed: house is the production test on test stores; anything a real user can do, QA-named.
  Never: passwords, codes or card numbers, real-money payments, plan changes.
- Left as found: <QA routines switched off, extra unfinished connects removed>
- Time budget: <minutes>
```

## Writing or fixing a flow

- Learn the screen first, read-only: `aside repl` with `(await snapshot(pg, { interactive: true })).tree`. Then use `getByRole`, `getByLabel` and `getByText`; never snapshot refs, CSS classes or test ids.
- Streaming answers: wait for the finish, not the first token. The composer shows a `Stop` button while the agent works and `Send` again when it's done, so `qa.waitFor(stop, ...)` then `qa.waitFor(stop, ..., { state: "hidden" })`, then check the answer. A flow with a long answer sets `// qa-interval: 1000` so its frames don't flood stdout.
- Keep each flow under about 100 s: Aside stops a script at 120 s and the segment counts as crashed. Split a long journey into two files.
- A failure caused by the flow (a renamed button, a wrong guess about the page) is a test bug: fix the flow and film again into a fresh run folder.
- Check with `node --check qa/house/<flow>.js` before filming.

## Manual: Langfuse traces

Not a flow (it's another site and it's read-only). After the core-chat batch, open Langfuse (`us.cloud.langfuse.com`, project `inhouse-house`) in Aside, open Traces and find the last hour's traces whose input contains "QA check". Open the one for `chat-read-notion.js` and note: the user message, the answer, model calls with token counts and cost, and the tool steps, and that no secret, password, API key or token is visible. Change no setting and create or reveal no keys.
