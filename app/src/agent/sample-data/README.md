# The demo's sample data

All invented. Only the mock agent reads these files (`data.ts` and the `mock-*.ts` files beside it). Notes live here, not in the JSON: most of it is in the demo's first load, which has a size budget (`scripts/check-bundle.mjs`).

## activity.json

Today is built from live state (docs/features/routines-activity-tools-skills-usage.md). These are the fixed lines: the morning check first, then the routines that ran today (no recorded steps, so no trace). In the morning line, {read} and {readNames} are filled in from the tools read, and {result} is what its routine says of its last run. `by` is { text, times }: each {key:time} in text is times[key], a sample time like "-4d 10:12".

## audit-log.json

Only changes to how the agent is allowed to work. Work itself belongs in Activity. Pausing the agent adds a row at the top.

## chats.json

Every chat in the sidebar and in See all, newest first by "at" (the mock checks it): days from the demo's Monday and a local time ("-1d 16:40" is Sunday at 4:40 PM). The app shows today a time, the six days before a weekday, older a date. The stuck-orders chat plays the seed thread in seed-thread.json. Every agent turn names its own trace in traces.json. "openedAt" is when the person last opened it (the not-read dot shows when "at", its last answer, is later); a chat without one was opened at its "at". All invented. Numbers match problems.json, tools.json, library.json and usage.json.

## check-rules.json

The team's rules for the store check, as people made them on Today with "Not a problem". today-scenes.json's `leftOut` names one by its id, which has the server's form. A rule for a stock kind lists its SKUs. All invented.

## help.json

Help and guides, opened from the account menu. Short answers, written for the Northline team. Invented.

## memory.json

The Memory page's lines, newest first: the team's and Sam's own, each with who said it and when. `previous` is what an approved change replaced. `waiting` is what an admin decides on: `rule` with `proposed` or `retiring` is about a team line, `text` alone is a new one, and `note` is what an admin should know first.

## problems.json

- `sev`: dot color: #b23c22 = urgent (red), #b97a14 = soon (amber)
- `cost`: money figure shown on the card
- `costNote`: label for the figure
- `rule`: the card back's "The rule:", the fixed definition the check found it by
- `due`: the card's clock note, a short time phrase ("Waiting 4 days"); the band (now, today or this week) comes from sev and area in code
- `next`: suggested next step
- `question`: a finding's one short question, which Ask Inhouse on Today puts in the composer (the product's is its kind's fixed question)
- `found`: the finding as [text, sourceNumber] pairs; sourceNumber links to sources[].n
- `draftedAt`: when the agent made the problem's draft or finding, like "0d 06:08": what Approvals sorts by
- `draft`: the change the agent asks you to approve (a finding has none: its suggestion is `next`)
- `draft.money / draft.customer`: sensitive: card shows Review, never one-tap Approve
- `draft.rev`: reversible: a change that can be put back later
- `draft.cta`: label of the approve button
- `draft.approver / draft.ask`: usual approver note and the ask-them action
- `draft.memory`: team-memory note shown on the draft
- `done`: Run: what your Inhouse agent did by itself (present = handled in Run), as { text, times }: each {key:time} or {key:weekday} in text is times[key], a sample time like "0d 06:04"; times.at is when it did it
- `wait`: what waits for a person
- `partial`: Run: your Inhouse agent did part (done) and the rest waits (wait)
- `draft.runTitle / runLines / doneNote`: Run version of a partial draft (doneNote as { text, times }, like done)
- `foundBy`: the routine that found it, when that isn't the morning check
- `doneText`: confirmation text after approval
- `runDoneText`: confirmation text in Run for a partial draft
- `facts`: up to 3 facts for the review panel's strip: label, value, note, source (a sources[].n), tone "bad" for the bad news; shortLabel and shortNote are the phone's wording
- `draft.kind / summary`: what the draft is ("Slack post") and one sentence for the Today card's draft sheet
- `draft.amount`: the money approving it moves: { money, direction: spend | claim }, shown as "Spends $9,600" or "Claims $1,240"
- `draft.destination / to`: a short name for where it goes (the panel's progress line), and who the document goes to (its From and To)
- `draft.items`: a draft with several lines, as { name, qty, each }: the panel draws them as a table

## routines.json

- `need`: lowest stage index (0 Watch, 1 Act, 2 Run)
- `money`: drafts always wait, even in Run
- `builtIn`: set up by Inhouse: listed under Built-in checks
- `drafts`: a run of it has drafted an approval (Drafts for your approval, else Read only)
- `last`: the newest run: `last.tools` are the tools its steps called (their logo keys), `last.write` is 'slack' when it posted to Slack or 'tools' when it changed another tool, and `last.openQuestion` says who it waits on, never the question
- `runs`: recent runs, newest first, as the routine panel lists them (outcome: running, done, failed or skipped; trace: recorded steps; summary: what it did in the server's fixed words; quiet: it found nothing to do; privateTo: only that person reads it, so it has no report). What each other run wrote is in routine-reports.json

## scenarios.json

Demo switches. In production these are real states.

## skills.json

- `need`: lowest stage index
- `mine`: made by the brand team in a task
- `body`: the skill's SKILL.md, frontmatter included: in skill-bodies.json by skill name, loaded when a skill's page opens
- `tools`: tool keys it reads
- `routines`: names of the routines that use it
- `updatedAt`: when it last changed
- `versions`: saved versions, newest first

## tools.json

- `ex`: example questions on the tool page
- `read`: what your Inhouse agent reads (Watch)
- `draft`: what your Inhouse agent drafts for approval (Act)
- `run`: what your Inhouse agent does by itself (Run)
- `conn`: how it is connected
- `catalog.need`: lowest stage index that includes it (0 Watch, 1 Act, 2 Run)
- `channels`: where the team hears from the agent (decision D6): not a tool it reads. need is the stage it starts at; since is when it was connected
- `details.acts`: a write operation on this tool is on, so the agent may draft changes for approval (the product's `acts`). As in the product, only Shopify has one (#654)
- `details.connection`: a tool connected by address (Stage 1 M4-U2b, decision D3): its list row and page read this summary and sample-data/connections.json's detail. Never in `connected`, as in the product. Only the Normal scenario has them; Tool disconnected says it couldn't read them (`connectionsUnreadable`)

## usage.json

Each breakdown row: [name, sub-line, dollars, conversations]. Every breakdown sums to totalDollars and 412 conversations.

## usage-history.json

Earlier months for the Usage month picker, newest first, in the same shape as usage.json. None yet: the first tool was connected on Nov 2, so November is the first month with spend.

## seed-thread.json

The stuck-orders chat, which `chats.json` names as `"seedThread"`. Apart from `chat-script.json` because it is in the first load and the scripted answers load with the chat engine.
