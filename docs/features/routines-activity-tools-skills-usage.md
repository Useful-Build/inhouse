# Routines, Activity, Tools, Skills, Usage

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Routines: the list (Wave 4)
  Path:     Routines
  Selector: section "Built-in Checks" (the store check: the Inhouse mark, "Built in", "Set up by Inhouse") and section
            "Team Routines"; each row: the name (`data-routine-open`, its tap area the whole row), what it does (`data-routine-what`), the
            schedule chip (`data-schedule-chip`, its clock a tooltip trigger), the tool logos with
            "<n> tools, read only", "Read only", "Drafts for your approval", "Posts to Slack" or "Makes changes",
            "Made by <name>", the personal note (`data-personal`), the last run line, the status
            (`data-routine-status`: "On", "Off" or "Paused") with "Next <date>", and "Actions for <name>"
            (Run now, Pause or Resume, Edit in a task, Delete); section "Deleted <n>", folded (a button, `aria-expanded`;
            `data-deleted-routine`, "Restore <name>", and "More for <name>" with Remove now)
  Expected: a row and its sheet say what a team routine does in the plain sentence written with it
            (`routines.description`, migration 0965), never its instruction, which is written for the agent and stands
            folded in the sheet (below); one with none
            (made before, or given a new instruction with no new sentence) leaves the line out, so its name and schedule
            say it; route 52 marks a system routine `builtIn` (by "Inhouse") and names a team routine's maker (`by`, a former
            member's left out); the chip reads "7:30 AM daily, and 11:30 AM, 2:00 PM, 6:00 PM weekdays" when the later
            times run on their own days (`moreDaysMask`), else the schedule sentence; the clock's tooltip reads "Runs on
            a schedule. Later it can also run when a tool sends an event."; the status is never "Always on"; "Drafts
            for your approval" only once a run of it drafted an approval (`drafts`), never on a built-in check; a team
            routine's row shows the tool logos, count and write label its last finished run's kept steps give
            (`last.tools`, `last.write` from `tool_calls` and its Slack post action, no new storage): "Posts to Slack"
            for a Slack post, else "Drafts for your approval", else "Makes changes" for another tool write, else "Read only",
            and no tools or write for a viewer who may not read that run (a private run doesn't say whether it wrote,
            so it shows no write label unless the routine drafts for approval); a
            routine whose maker holds a personal
            connection reads "Uses your own Gorgias sign-in" to the maker and "Uses Sam's own sign-in" to a teammate
            (`personal`: the maker's name, and their own live tools' names only for the maker; a maker who left reads
            "a former member"; the sheet's longer line says who can open its runs and ends "Files it saves go to
            Library, where your team can see them.", to the maker and teammates alike); the last run line says who an open question waits on ("Waiting on Sam to answer a
            question" to a teammate, "Waiting for your answer" to the one it asks; `last.openQuestion`, never its
            question or answer), else its summary for a viewer who may read the run ("Sent 1 notice to #support"), else
            "Private to Sam" for anyone else (`last.privateTo`); after a Run now the line says when it was pressed only
            until the server has a later run (the pressed one's end, or a scheduled one), then that run's; the next run shows only while it's on; the page
            lists the deleted routines in their own section under the others, however they were deleted, each with
            Restore (route 56) for its maker or an Admin, else who can restore it; no section with none deleted; the same
            people get Remove now (route 194) in its "···" menu, never on a built-in check: it asks "Remove <name> for
            good?", then the routine leaves the section and can't be restored, while its past runs stay in Activity and
            a task's card for it still says Deleted; the
            section is folded on arrival under "Deleted" and how many there are; opened, by click or keyboard, it shows
            the 10 latest with the rest behind Show more; "Team Routines" shows 20 (paused ones count), the rest behind
            Show more; who can't restore one reads "Only <full name> or an admin can restore it."; it lists a deleted built-in check however long ago and team routines of the last 30 days (50 at
            most; the rows stay, so their runs and Activity lines still read) and says, folded or open, "They don't run.
            Restore one within 30 days." (with a built-in check listed it says checks can be restored at any time, as its delete confirm does); the client
            reads routes 52, 53 and 86 with unknown keys dropped, so a tab open across a deploy keeps the page.
            The routines health signal counts an incomplete check as a failure only when it skipped a tool
            as `not_read` and made no allowed app call (a `code_run` or `code_describe` call isn't one: a script names
            no app it read). A vendor outage after a call stays green.
            The sheet of a team routine has a closed fold, "What the agent was told", with its whole current instruction
            exactly as stored (plain text, never markdown; a long one wraps and scrolls inside the fold), only for the
            routine's maker and Admins: route 52 and the writes' answers send `instruction` to nobody else, and never for
            a built-in check or a deleted routine. An instruction holding characters that draw nothing or change how it
            reads (`argsCharProblem`) has a warning line under the fold's button, with the fold closed too, on the sheet
            and on the task's card (`data-hidden-characters`); the text stays as stored.
  Covered:  src/screens/routine-lines.test.ts, src/screens/routine-lines.ts (`doesWord`, `lastRowWords`, `lastOf`),
            src/screens/Routines.test.ts (the 20 and 10 limits, the Deleted fold, Restore and Remove now, the instruction's fold), server/routines/store.test.ts (the 30 days, built-in ones always, removed for good),
            shared/contract/routine.test.ts, server/routines/run-tools.test.ts, server/migrations/0965.test.ts, server/api/routines.test.ts
            ("route 52: the list", the instruction only to its maker and Admins; "routes 52 and 86: ..."), e2e/page-details.spec.ts, e2e/api/routines.spec.ts (Remove now, who is sent the instruction),
            e2e/routines-lists.spec.ts (Show all on both lists, the fold by keyboard), e2e/states.ts `act-routines-many`,
            `act-routines-deleted-open`, `act-routine-panel`, `act-routine-panel-off`, `act-routine-remove` and `act-routine-instruction`
  Gaps:     a routine made before 0965 has no sentence until someone asks for one in a task;
            a team routine's tool logos and write come from its last finished run's kept tool calls, so a run older
            than retention shows neither

Routines: runs that miss their time
  Path:     a routine's scheduled time while the agent can't take the run (a release drain, a full pool, the hub down)
  Selector: none of its own (Last runs and the row's last-run line)
  Expected: a routine that catches up (the store check, or one set to) keeps trying for its whole catch-up window from the
            scheduled time (the store check's is 2 hours, 6 hours otherwise), whether the slot was made on time or late; a
            newer scheduled time of the same routine takes the held one's place, which closes as missed, so only the
            newest runs; a routine that skips gives up after 10 minutes; a team routine's run that was missed, couldn't
            start or stopped with no end rings its maker's bell once ("<routine> missed its time", "<routine> couldn't
            start", "<routine> didn't run: the spending limit was reached", "<routine> stopped before it finished", the
            last one opening the run, the others Routines): one notice for all the times an outage covered, none for a
            time a late or newer run took the place of, none while the agent is paused, and none for a built-in check; a run whose turn has ended isn't called lost while
            its end is still to run (after 8 days it is, whatever is due);
            Activity has a line for each, a refused one included ("<routine> couldn't start", with why); the routine's row leads with
            it ("Last run today at 6:00 AM. It missed its time", route 52's `notRun`) until a newer run ends, and
            `routine_list` tells the agent the same (in a channel task it also says who made each routine)
  Covered:  server/routines/tick.test.ts ("missed rules", "a team routine's run that never finished is told to its maker"),
            server/api/routines.test.ts (`notRun`), server/mcp/tools/routines/tools.test.ts (`routine_list`), src/screens/routine-lines.test.ts (the row)
  Gaps:     nothing goes to the Slack alerts channel for these; the demo has no routine that missed its time

Routines: details and actions
  Path:     Routines -> a routine
  Selector: the side panel: name and what it does, the schedule card (schedule chip, next run, the switch,
            "Only <name> or an admin can change it." (`data-only-maker`) for a teammate, one "how it works" line, the
            personal sign-in line), Run now, Edit in a task, "More for <name>" (Delete), list "Last Runs"
            (`data-run-line`: an icon, "Today at <time>" or "<weekday>, <date> at <time>", one plain line, Steps when the
            run has steps the viewer may read; `data-run-fold` for quiet runs folded together), Made By
  Expected: the panel leads with the schedule and the next run; its switch replaces Pause, says "Off. It won't
            run until you turn it on." when off (paused or at the cap too, and the row's next run says "Off") and agrees with the row's status; while the agent is paused the switch
            still shows the routine's own on or off (a click saves the other one) and the pause shows as "Paused" for
            the next run and the row's status of a routine that is on; Run now is anyone's, the switch and Delete only the maker's or an
            Admin's; Last runs are the routine's own runs from `GET /api/routines/:id/runs` (route 86), newest first, at
            most 20, never matched from Activity by name: each shows when it ran, done, failed, skipped or running, and
            one plain line with no run ids, timings, costs or codes (a run's summary when the viewer may read it); two
            or more quiet runs in a row fold into "<n> quiet runs. Nothing to report", which opens in place to list
            them; a run only its maker reads shows "Finished. Private to Sam" with a lock, opens nothing and never
            folds (route 86 sends `quiet`, `summary` and `durationMs` only beside `chatId`, `privateTo` otherwise); a run
            with an open question reads "Waiting on Sam to answer a question" (route 86's `openQuestion`: who it waits
            on, never the question or an answer) and "Waiting for your answer" for the one it asks; a routine with none
            says "Not run yet."; a list
            that can't load says so with Try again (announced; a failed recheck keeps the list); while a run is going
            the open panel rechecks every 15 s for up to 10 minutes, not while the tab is hidden; a run stopped on
            purpose reads as skipped, not failed; a run our own release cut (the platform stopping its runner, a
            rollout) runs once more and shows that run's result, never failed for the cut and never leaving its chat
            damaged, unless it already made a call that can write (a script too, unless its kept result proposed nothing
            or it ran as a plain read on a brand that can't propose; then it fails as before); Run now lands at the top of Last runs ("Run now. <Result>", or "Run now" while
            it runs; the demo's Run nows finish at once) and survives a reload; Steps opens the trace,
            offered only to whoever route 33 lets read it (one door: a person's routine's steps to its creator, a system
            routine's, like the morning check, to an Admin; a routine run's Steps on Activity (route 59), on a Today
            card (route 57) and its ids, summary, report, end, duration and quiet mark in an Admin's export (route 95) follow the same rule; the demo follows it with
            its "Made by" and View as); Delete (in More) asks and Undo works; a run of a deleted routine that is still going, or
            carries on after a question or a card, asks for no change and makes none (Undo gives that back); all of it survives a reload. No build has
            stages (Stage 1 M2-I; the demo since decision A13): a routine is never locked and names no stage
  Covered:  e2e/page-details.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts,
            src/screens/routine-switch.test.ts, src/state/routine-run-lines.test.ts, src/screens/routine-lines.test.ts,
            src/agent/mock.routine-runs.test.ts, src/agent/http/routines.test.ts, server/api/routines.test.ts,
            server/routines/store.test.ts, server/egress/mcp-writes.test.ts (a deleted routine's run),
            server/do/brand-agent/rollout-cut.test.ts (the run a rollout cut runs once
            more), server/do/brand-agent/script-runs.test.ts (a script run as a plain read), e2e/api/routines.spec.ts (route 86), e2e/real/routine-last-runs.spec.ts (the
            failed, skipped and done icons and lines, and the error line with Try again, on the test build with route 86
            answered by the spec)
  Gaps:     no browser spec ends a real run in failure or skipping (the demo's sample runs all finished, and
            e2e/real/routine-last-runs.spec.ts answers route 86 itself)

Routines: the tools the store check reads (#2159, Wasim's decision of 2026-12-17)
  Path:     Routines > the built-in check > "Reads"; `PUT /api/settings/brand/t:check_off` (route 10); the store
            check's next slot; Today's receipt; the Routines row
  Selector: the sheet's `data-check-reads` section: its button "Reads" (`aria-expanded`, `aria-controls`; the
            note `data-check-reads-off` when a tool is off); opened, the list named "Tools this check reads", one
            `data-check-read=<tool>` row each (`data-read` on or off) with the switch "Read <Tool> in this check";
            Today's clear-day receipt:
            `data-receipt-off` (one row per switched-off tool: its logo, its name, "Off for this check"); the store
            check's Routines row logos; under "Reads", `[data-check-rules]` ("Rules"), which opens the check's rules
            ("Today: Not a problem, and the check's rules" in today.md)
  Expected: an Admin can leave connected tools out of the built-in store check without pausing them for tasks: the
            brand setting `t:check_off` holds the tools' names joined by a newline (`stripe`, `klaviyo`, `gorgias`,
            `shipbob`, `loopreturns`, `triplewhale`; unset, empty or a reset means the check reads everything), only
            an Admin can change it (a Member's write is 403), and Shopify can't be named (400): the check is the
            store's, and a check without it would clear the store's figures; each slot keeps the tools switched off
            when it was made (`submit_json.toolsOff`, a scheduled slot and a Run now alike), and before its first
            submit the tick reads the hub's connections once and adds every brand connection of those tools (never
            a member's own: the check's turn holds none) as `connectionsOff` (sorted, kept on the slot), so the
            turn can't list or call them and a re-submit sends the same payload whatever the setting or the hub
            says by then; a hub that can't list the connections holds the slot back until it can or the slot's time to
            start has passed (then it is missed), and more connections than a turn can be told to leave out hold it back
            for three tries (then it is refused): neither starts the turn with the tools readable; the same single list, read before every store check slot's first submit whether or not a
            tool is switched off, pins the tools the check reads besides the store (`readTools`: each brand
            connection that is live, not paused, offers a read tool and whose address earns a check tool not
            switched off, by our vendor name and its tools' prefix), and the turn's text names them on a line just
            before its closing "Now:" line and says to load and read each before the result; a re-submit names the
            same set; the hub is asked only for a slot that may still run, so one already late, switched off or
            deleted closes as missed or skipped even while the hub is down; the
            run's end goes by the slot, never by the setting at that moment: a switched-off tool is no card (a
            cross-tool kind that needs it included), no gap (one the model names is dropped), no checked tool, no
            skipped tool whatever its connection's state, and its earlier cards leave Today with that run; a run
            left incomplete only by such gaps is complete; a brand with no store whose only check tool is switched
            off gets "Shopify isn't connected", never that tool as unread; Today's receipt lists each switched-off
            tool the brand still has connected (a person's own connection doesn't count) as "<Tool>, Off for this check" (`offTools` on `GET /api/today`, from
            the shown run's slot), the running check's rows leave out the tools that run left out (its own `progress.offTools`)
            and a person's own connection, which the check never reads, and the run's report says "Stripe is
            switched off for this check."; the day's picks still ask about it, since a person's own task reads it as
            before; the Routines row's logos and count leave out the tools switched off now, and Today's "read your
            tools" lines the tools the shown run left out (a switch flipped since changes the next run, not the words
            about the last one), and both count what the check reads: the built-in store plus each brand-wide connection by
            address whose vendor the check has kinds for and that has worked, a vendor once, and on the row and the
            sheet's folded line Slack when the check's last run read it (it has no switch, so no row in the list; a person's own
            connection, one with no check kinds, a paused one and one that isn't answering are never listed); a tool switched
            off is never one that "needs reconnecting" and is not in "of your N tools"; a stopped check's "Not
            read" row and its ring's total leave out the tools that run left out (`stoppedMeta.offTools`) and a person's own connection (the tool it failed on, and one
            it had read, still show); the built-in check's sheet has a "Reads" section between its buttons and Last runs,
            folded to one line each time the routine's view shows (never remembered; coming back from a run folds
            it too), so Last runs stays in view however many tools a brand has: a button with "Reads", the same
            logos as the routine's row as a small stack (`data-check-reads-logos`, from the row's own list),
            "1 off" or "2 off" only when a switch is off (it counts the switches alone, so it can't disagree with
            the routine's row) and a chevron; the button opens and folds the list in place, by click or keyboard
            (opened, the logos step out since the rows say the same); the list:
            the store first, saying "Always read" with no switch, then each connected tool the check can leave out (by vendor, in the check's
            order, one row per vendor, a paused or signed-out one included, a person's own connection never) with a switch (a row for each tool the check reads, so the logos on the routine's row, plus the connected ones
            switched off, which the row no longer counts); switching one saves the whole set at once (tools already off stay off, connected or not; none
            left clears the setting) and a toast says "This check stops reading Gorgias at its next run." or "This
            check reads Gorgias again at its next run."; a Member gets the same folded line and, opened, the same
            rows with "Read" or "Off" in place of the switch and "Only admins can change what this check reads."; a brand with no store and no such
            tool has no section; the demo does the same on its sample tools, and its Today receipt shows the row
            at once and drops every check that needs the tool, its skipped row and its "couldn't read" status card, and
            its newest run's report leaves it out of "I checked" and "I couldn't read" and says "<Tool> is switched
            off for this check." (the demo has no next run to wait for); in the demo only a tool on the sample Tools
            page counts as connected, so switching off one the scene names but the page doesn't (Quiet day's
            Klaviyo) changes nothing, in the receipt and the report alike; a tool counts as read only when the check has kinds for it (`KIND_TOOLS`, the list the
            server's check goes by; `settings-table.ts` pins the switchable ones to it), so a connected built-in tool
            with none, like the demo's Amazon, Xero and Meta Ads, is on the Tools page for tasks and never in the
            row, the folded line, the list, Today's lines or a run's report
  Covered:  src/screens/routine-tools.test.ts (the row's tools against the last run's, each with a logo),
            e2e/page-details.spec.ts (the section opens folded with Last runs in view, opens from the keyboard and
            names its region, its logos are the row's, the opened list has a row for each of them and none for Amazon, Xero
            or Meta Ads, an Admin switches Gorgias off and the folded line says "1 off"
            and drops that logo, the row behind stops counting it, it stays off and opens folded after a reload, a
            Member opens the same line and only reads the list), e2e/today-scenes.spec.ts (a clear day with Gorgias off: the "Off for
            this check" row after the tools read, 16 checks across 5 tools), e2e/states.ts `act-routine-reads`
            (folded), `act-routine-reads-open` and `act-quiet-day-off` (visual baselines in light and dark, and the
            a11y scan, for each),
            src/state/today-day.test.ts (the rows and their order; a built-in tool with no kinds is never read nor listed,
            a property over any set of connected built-ins; a property: a switch changes its own tool only and always
            saves a value the setting takes), src/agent/mock.routine-runs.test.ts (the demo's reports never name a
            tool the check has no kinds for; a tool off leaves the newest report, the receipt and the skipped row),
            src/agent/mock.routine-runs.test.ts (the demo: the receipt at once, the store refused, a Member
            refused), shared/contract/settings-table.test.ts (the rule: never Shopify, never a tool with no kinds, the same on
            the client and the server), server/api/settings.test.ts (Admin only, logged as it is),
            server/routines/tools-off.test.ts (the slot's list, the tools its turn is told to read, the same list across a re-submit, a hub that can't
            answer, a Run now, a team routine, and the BrandAgent's turn and grant carrying it),
            hub/connections/read.test.ts (a connection in a run's `connectionsOff` is not listed and not run),
            server/today/check-off.test.ts (a property over any brand and any run: never a card, gap, checked tool or
            skipped tool; the earlier card leaves; the slot, not the setting; the receipt and the report),
            shared/check-report.test.ts, src/state/today-day.test.ts (the read tools, on Tools data in the shape
            route C serves it; the "needs reconnecting" line and its count; the running check's rows; a stopped
            check's "Not read" row and ring; the receipt's rows), src/screens/today/scenes/Clear.test.ts
  Gaps:     the demo's Quiet day receipt names tools (Stripe, Loop, Triple Whale) the sample Tools page doesn't
            connect; the phone layout has no baseline (frozen)

Routines: the agent switches a tool off or on for the store check, when an Admin asks (#2159)
  Path:     a chat -> "stop reading Stripe in the store check" -> `routine_list`, then `routine_update` with
            `tools_off` or `tools_on` on the built-in check
  Selector: none of its own (the answer is the agent's words; Today's receipt and the Routines row show the result)
  Expected: `routine_update` takes `tools_off` and `tools_on` (each a list of `stripe`, `klaviyo`, `gorgias`,
            `shipbob`, `loopreturns`, `triplewhale`; never Shopify) for the built-in store check only, in a call of
            its own (with a schedule, instruction or on/off field it is refused and neither lands; so is a tool named
            twice); the named tools are taken into or out of `t:check_off` and every other tool stays as it was; the
            write goes through the settings store route 10 uses, so the same statement refuses a writer who isn't an
            active Admin and the same `setting.changed` line is written, and the tools are handed a door to this one
            setting only, never the settings store; a Member's ask changes nothing and the agent tells them an admin
            is needed; it switches only in the turn of the person's own message, never in a job's step, a resumed
            turn or a routine's run, and never for another routine; a switch another Admin made between the read and
            the write is a conflict and theirs stands; the check goes by the new set from its next slot.
            `routine_list` gives the built-in check's `tools_off` (the tools it leaves out now, in the check's order,
            an empty list when it reads every tool) and its line says "leaves out Stripe, Klaviyo"; other routines
            have no `tools_off`. The demo scripts the same switch: an ask that names the store (or morning) check, a
            tool and which way ("Stop the store check reading Stripe", "Have the store check read Stripe again")
            shows the steps `routine_list` and `routine_update`, takes exactly the named tools into or out of the
            demo's `t:check_off` (the Reads list and Today's receipt follow), and a Member's ask changes nothing
  Covered:  server/mcp/tools/routines/check-tools.test.ts (exactly the named tools, each tool alone, the audit line,
            a Member, a turn that isn't the person's message, a routine's run, another routine, a mixed call, a
            repeated name, the input's names, the conflict, the server handing the door on, the door's two calls),
            server/outbox/boundary.test.ts (the real egress deps reach the setting), server/freeze/tools.test.ts
            (the description, the input and the refusals' words), evals/cases.ts T17; `routine_list`'s `tools_off`:
            server/mcp/tools/routines/check-tools.test.ts; the demo's switch: src/agent/mock.check-tools.test.ts
  Gaps:     the tool doesn't check that the named tool is connected (switching an unconnected one is stored and has
            no effect until it connects)

Routines: a run's report, read-only for the team (#1194, Wasim's decision of 2026-12-10)
  Path:     Routines -> a routine -> a line in Last runs -> the run (in the same panel) -> Back, Steps or Ask about this
  Selector: the line's button (`data-run-open`, only on a run that has a chat); the run: Back (the routine's name), the
            routine's name, `data-run-meta` ("<when>. Finished. Took 3 min", "Stopped before it finished", "Skipped"
            or "Running"), `data-run-chips` ("Drafted 2 approvals", "Saved 3 files"), `data-run-report` (the agent's
            parts as a chat draws them, a chart block as its chart), "Saved Files" (`data-run-file` in one box, under "In Library" unless every one is a draft, one compact row each: icon, name,
            "Excel sheet, 3 sheets, 24 KB" and one "Open"; each chart the report drew is saved at the run's end and is a row by
            its title after them, "Chart, from this report", never counted in the chip or the run's line; a private run and one that read a customer's details save none (library.md, "Library: charts"); a picture or a video opens in its own window over the sheet, with
            Download there; a document opens `data-run-preview` beside the run, the sheet widening from 560 to 960px,
            with Download and "Close preview"; a file neither shows, and a document on a phone, has Download in its row), "Drafted Approvals"
            (`data-run-approval`, one compact row each: the tool's 16px mark, the title, the tool and
            `data-run-approval-kicker` in the card's own words and colour ("Needs your approval", "Waiting for Dana Kim",
            "Going out now", "Done", "Didn't go out", "Not approved", "Taken back"), "Open in Approvals"), "Changes" (the same
            rows, for what went ahead with nobody asked), `data-files-deleted`, "Ask about this", Steps
  Expected: any Member or Admin opens any routine's run that started (route 175, `GET /api/routines/:id/runs/:chatId`:
            the run's chat, owned by the routine principal, newest page first; route 86's line names it as `chatId`),
            except that a run whose maker holds a personal connection is the maker's alone (anyone else, Admins
            included, gets 404 and its line doesn't open), since it may quote the maker's own mail or files; a step
            line in the report opens its steps only for whom route 33 shows them (else it's plain words);
            a drafted approval's row says where its card got to exactly as the card does (`kickerOf`), and a teammate's
            card says whose it is, since the run is the team's; a card the report draws in full (an ask part of the run's
            chat) has no row too, so one card shows once (#2291);
            a saved file deleted from the Library has no row, no Download and no place in "Saved 3 files", its preview
            closes, and one line under Saved Files says how many are gone ("1 image and 1 file deleted"), at once while the run is open;
            a restore brings it back (docs/features/chats.md, "Chat: a file deleted from the Library");
            pictures the agent kept as drafts have no row of their own and no place in that count: one closed row under the
            files, "Show 2 drafts", opens them as small tiles (docs/features/chats.md, "Chat: the results the agent chose, and its drafts");
            the report is what the run answered: the one-line notes the agent wrote while it worked ("Let me check the
            stock") are left out of it and of "Ask about this", as a task folds them away; its cards and tables stay, and so
            do a text of more than one line and the line just before a card, which can hold what was found; a run that
            carried on (after an answered question, say) keeps what each of its turns answered;
            the report reads oldest first with "Show earlier" for a long one, without the routine's prompt (a store check
            opened while it ran and read again after it wrote more than a page shows the new page with its own "Show
            earlier", never the two joined over a gap: the report on every newest page doesn't count as a shared message); nobody can
            type in it (route 24 and sending, route 29, stay 404 for everyone); a chat that isn't a started run of that
            routine (a person's chat a slot names, a chat with no slot, another routine's run) is 404; a deleted
            routine's run still opens for the same people, also once it's removed for good: the sheet holds only the
            report, under "This routine was deleted. Its past runs are kept." (`data-run-deleted`), and its back button
            goes to Routines; run chats never show in Recent tasks or All tasks; a run's own search of past runs (`history_search`,
            `history_read`) follows the same rule for the person it acts for: that person's own runs and the runs any
            Member may open, or only the latter when it acts for no one (a built-in routine, a run someone else
            started, an instruction someone else wrote last); "Ask about this" opens a new task of the person's
            own with the report as its quote (at most 4,000 characters, cut at a word), nothing sent until they ask; a
            team routine's run that finishes with no failure rings the bell once for its maker only ("<routine> is
            ready", the routine's current name, opening Routines with the run named beside it as `run`, which a client
            that doesn't know it drops), unless the run was quiet (it sent no notice, drafted no approval, made or tried no
            change, asked no question and saved no file, and nothing it asked for still waits: no bell at all); a run that asks again for
            a change an earlier run's card still waits for makes no second card and is never quiet: its summary says "Found 1
            approval still waiting" and its own bell rings once, while that card's own notice isn't sent again; a change that went ahead with nobody asked (the
            routine's Always allow, or a tool set to On) is never a drafted approval: the summary and the chips say "made 3
            changes" ("couldn't finish 1 change" for one that failed or needs a check), and the run lists it under
            "Changes" with its own status, where "Nothing is sent until someone approves" stays with the cards that ask; a run that did none of those while a connected tool it called
            stayed unreadable is never quiet: its summary reads "Couldn't read everything it needed" and the bell tells
            its maker "<routine> couldn't read everything it needed"; its run carries a summary in fixed words from what it did
            ("Sent 1 notice, drafted 2 approvals and saved 1 file", "Nothing to report"; pictures the agent kept as drafts and the report's charts aren't counted),
            served as route 86's line
            `summary` and route 52's `last.summary` only to a viewer who may read the run's chat (never in the shared
            result words); route 175 also answers the approval cards the run asked for that the reader sees on
            Approvals, and a routine's approval card names its routine (`routineRun`) and its run's chat only for a
            viewer who may read that run; every run's end keeps its duration; the store check and other pack routines
            keep their own notices; a run that wrote no words says "This run didn't write a report." and offers no Ask about this;
            the built-in check's run always opens with a report: its turn answers with Today's cards (a structured
            result), so its chat holds no report of its own, and the run's end writes one in fixed words from what it
            stored (`routine_slots.report_text`, shared/check-report.ts): "I checked Shopify and Stripe and found 3
            things for Today.", then each card's title, detail and "Next:" step, what it couldn't read (an area, or a
            tool once with the hub's reason: "Stripe: paused in Connectors"), "Worth a look" (each lead's fixed question and
            figure), and for a run a newer check overtook that Today shows the newer check's cards; a clear run reads
            "Nothing needs you today.", or "I checked Shopify and found nothing outside your rules." when the team's rules
            left something out, which it then names; a run that saved nothing says why in fixed words ("This check stopped before it
            finished, so nothing from it was saved.", with the source it was reading; "The model service wasn't available."
            and "Run the check again." when the model service ended it, or our own limit in its place ("The check read
            more than the model can take in one run.", "The check waited too long for its budget."); a result that couldn't be
            used; no store connected); route 175 serves it as the run's one agent text on the newest page only, in place of any
            words the turn wrote on the way (working notes, never the report), and it is never a chat message (no
            search finds it); a check that ended before reports were kept gets the same words at read time from its
            summary, failure and step ("This check ran before reports listed each card, so they aren't listed here."),
            a check still going reads "This check is still running. Its report shows here when it finishes." and the
            open run reads its newest page again when Routines change, so the report shows once it ends; a card's own
            words print as plain text in the report, never as markdown;
            the demo's sample runs each carry the report they wrote (a morning check's is worded by the same function
            from its sample cards); an open question the run asked is drawn as its card
            for the person it asked (its creator, or the admins), and a question asked of someone else reads "Your
            Inhouse agent asked someone else on your team a question here." (never that it isn't waiting: a teammate
            can read neither the open question nor how it ended); a run's saved picture or video opens large
            above the routine sheet (fitted, a landscape picture fills at least 80% of the window's width at its own
            shape), and Escape, Close or a click outside closes only that window and returns focus to its
            Open button; a document's Open shows `data-run-preview` beside the run and widens the sheet from 560 to 960px; the preview's widening takes
            0.35 s, none with reduced motion; a drafted approval's status reads again when Approvals or Routines change; on Approvals a
            routine's card reads "From <routine>, today 7:30 AM" (`data-card-routine`, the run's start from
            `routineRun.runAt`) and opens the run, or the routine for a viewer who may not read the run
  Covered:  server/api/routines.test.ts (route 175 allowed and refused, a deleted routine's run, a stored part of an unknown kind still opening
            the run), hub/codemode/api.test.ts and server/egress/script-proposals.test.ts (how a script's reads went
            reaching the turn, the model's text unchanged), server/api/routine-run-report.test.ts (the
            check's run through the real end, then routes 86 and 175 as a Member: the report names the stored cards,
            a working note stays out, failed, invalid, running, lost and older runs, the newest page only),
            shared/check-report.test.ts (the fixed words, and a card's words never drawing as markdown),
            server/today/multi-tool.test.ts (skipped tools, leads and an overtaken run in the stored report),
            server/auth/matrix.test.ts,
            server/routines/end.test.ts (the ready notice, quiet runs, a run that couldn't read its tools, a card an earlier run left waiting and the
            summary words), server/do/brand-agent/routine-seams.test.ts (which failed reads a run's end counts, and which actions it names), shared/notify/bound.test.ts
            and server/notices/store.test.ts (the run link), server/activity/checks.test.ts (the routine field),
            src/screens/Routines.test.ts (a deleted routine's run opens with its line),
            e2e/routines-lists.spec.ts and e2e/states.ts `act-routine-report-chart` (a chart block in the report draws),
            src/screens/RoutineRun.test.ts (each saved file's one button, a working note left out, a deleted file's row, count,
            preview and line, and a delete while the run is being read),
            src/screens/routine-run.test.ts (working notes left out of the report and its quote), src/screens/approvals/routine-link.test.ts,
            src/screens/chat/ChatQuestion.test.ts (the
            question's card on the run page, and a teammate's words), src/state/routine-run-lines.test.ts,
            server/mcp/tools/routines/tools.test.ts ("the history tools read the runs its creator may read"),
            src/agent/mock.routine-runs.test.ts, src/agent/http/routines.test.ts, e2e/page-details.spec.ts,
            e2e/routine-run-files.spec.ts (the viewer above the routine sheet, Escape, Close and a scrim click each
            closing only the viewer with focus back on Enlarge, and the fitted landscape picture's size and shape),
            src/ui/z-layers.test.ts (the one stacking order, each scrim one below its layer, and the sheet and the
            media viewer on their own layers), e2e/api/cases.ts (row 175), e2e/api/check-run-report.spec.ts (on the
            per-PR sandbox deployment, in the agent set: a Member's Run now on the built-in check runs a real turn,
            and the run opens with the report as one message naming the stored card)
  Gaps:     the run's own list of approval cards leaves out a card an earlier run made (it is on Approvals, and on that
            run); inside a `code_run` script a read is told by its tool's name, so one that works clears an earlier failed one of that tool whatever was asked, and a made-up name or bad arguments aren't counted (a Shopify query Shopify refused or too large is cleared by any later one that works, and one that failed otherwise, a missing permission included, only by the same query); a tool already disconnected, paused or signed out when the run starts isn't offered to it, so a run that never
            tries to read it, sends nothing and says so only in its text still reads "Nothing to report"; the summary may undercount notices of a run that resumed after two or more questions (the send log is keyed
            by run); a run older than the 20 Last runs, or of a deleted routine, opens without its meta line; a check that ended before reports
            were kept says how many cards it found, not which; a one-line finding followed by another step
            and a closing line is left out (unless a card comes right after it), and a note just before a card shows; a run that took several turns as a long job can still
            show the last note of a turn that ended partway

Routines: links to a routine and a run (Wave 4)
  Path:     #/routines/<id> or #/routines/<id>/runs/<chatId> (typed, reloaded, or from the bell's "<routine> is ready",
            an Activity run line's "Open run report", Approvals' "From <routine>" or Today's "Open check report")
  Selector: the sheet's heading (focused on open); the routine's row (`data-routine-open`, focused on close)
  Expected: the sheet opens on the routine or straight on the run and survives a reload; Back walks run, routine, list
            (a link from outside gets the list and routine laid under it, its address kept); Close steps back to the
            list; a link to a routine that isn't here (or to a run nobody kept) lands on the list with "That routine isn't here any more."; an
            Activity line names its run (route 59's `run`) only for a viewer who may read it; in the demo, the bell's
            "<routine> is ready" notice opens its run's report and Activity's routine-run lines name their runs too,
            as the product's do; App leaves a #/routines/... hash alone (shell/route-sync.ts), as it does the
            Library's
  Covered:  src/screens/routine-route.test.ts, src/shell/route-sync.test.ts, src/screens/approvals/routine-link.test.ts,
            server/api/routines.test.ts (the Activity line's run), src/agent/mock.routine-runs.test.ts,
            e2e/page-details.spec.ts (a deep link survives a reload, Back walks run, routine, list, and Activity's run
            line opens its report), src/screens/Routines.test.ts (a link to nothing), e2e/mock-behaviour.spec.ts (the demo's ready notice opens its run)

Routines: agent-made routines start on (Wasim's decision of 2026-12-09)
  Path:     a chat -> ask for a routine -> the agent's `routine_create` saves it on -> its card in the chat shows
            "Created routine", what it does in one plain sentence, the next run and the switch on -> one click turns it off (route 53;
            the Routines page's switch too)
  Selector: the card's switch "<name> on or off" (`data-routine-card="on"`); the Routines page's switch for the routine
  Expected: a routine the agent creates from the person's own message is saved on and its answer gives the next run and
            tells the agent to say the card turns it off; made in any other turn (a job's step, the resume after an
            approval or a question) or by the smoke service member it is saved off with the reason; it never runs a time
            already past at its creation, catch-up or not (its cursor starts at now), so its first run is its next time;
            `routine_update` never turns a routine on (`enabled: true` is refused); a new instruction keeps it on or off
            when its creator asks in their own message, and any other (an Admin's of another person's routine, a job's
            step, a resume) saves it off with the reason; a schedule or missed-run edit keeps it as it was; a new
            instruction ends its Always allow, and replaces the old one whole, so the agent can read the old one first from
            any task (`routine_list` with `routine_id`: only for its creator or an Admin, never a routine's own run); the agent may pause one; `routine_run_now` on an off routine is refused
            with plain words and starts no run; only a person (route 53) turns an off routine on. Limit (accepted): the
            agent can delete an off routine and create it again, on. The card (the demo's and the product's alike:
            `routine_create` and `routine_update` add it to the asking turn) names the routine, its schedule and next run,
            and its Open lands on Routines with that routine's panel open. The agent has `routine_create`'s inputs in view
            from the start of every chat (always loaded, about 600 tokens), so its first call needs no tool search.
            `routine_create` needs a `description` (one plain sentence, at most 160 characters) and `routine_update` takes
            one: the card shows it, and under its switch the same closed fold as the sheet, "What the agent was told"
            (`data-routine-instruction`), after a create and after a rewrite. The fold reads the live routine, so a later
            rewrite shows the current text; the chat stores no copy, and an older card's saved one never shows
  Covered:  server/mcp/registry.test.ts (`routine_create` always loaded), server/mcp/tools/routines/tools.test.ts
            ("a routine the agent makes starts on, and only a person turns an off one on"; who reads a whole instruction),
            server/routines/store.test.ts (create saves it on), src/screens/chat/routine-card.test.ts and
            src/screens/chat/RoutinePart.test.ts (the card reads on with its next run and its description, clamped to 3
            lines, and the instruction's fold; one click turns it off; Open lands on that routine's panel), e2e/api/routines.spec.ts (the product's
            card in the chat's history), e2e/mock-behaviour.spec.ts (the demo's Open opens the routine's panel),
            e2e/ship/open-tools.spec.ts (S4: on on the Routines page, one click off, holds after a reload)
  Gaps:     CAP-08 still runs as two chats with the asker's turn-on step, now a no-op (#1262)

Routines: schedules (Stage 2 S-44; the demo's chat reads them too)
  Path:     a chat -> ask for a routine ("every day at 8am and 2pm, check stock"; "on the 1st of every month at 9am,
            send last month's numbers"; "on the last day of every month at 5pm") -> Routines
  Selector: the card "Created routine" and each row's schedule sentence (`whenOf`): "Every day at 8:00 AM and 2:00 PM",
            "Every weekday at 6:00 AM, 10:00 AM and 2:00 PM", "On the 1st of every month at 9:00 AM", "On the last day
            of every month at 5:00 PM"
  Expected: a routine runs up to 6 times a day (each time at least an hour apart, also across midnight) and a monthly
            one on day 1 to 28 or the last day (the weekday list does not apply to it); each time is its own run with
            its own chat, history and cost (the spend cap, the 50-routine limit and the 10-minute on-time window are
            unchanged); the next run is the first still to come, up to a month away; a request the product would refuse
            (7 times, a repeat, under an hour apart, day 29 to 31, no day) is asked about in the demo and refused with
            the reason by the product's `routine_create` and `routine_update` (`days` or `day_of_month`, `time` as one
            time or a list); a routine made before reads exactly as it did (migration 0885 adds two empty columns)
  Covered:  e2e/mock-behaviour.spec.ts (the demo: Regenerate, take-back, Try again),
            src/agent/mock-script.routines.test.ts, src/agent/mock-script.schedules.test.ts,
            server/routines/slots.times.test.ts (the slot math against a brute-force oracle),
            server/routines/schedule.test.ts,
            server/routines/tick.test.ts, server/mcp/tools/routines/tools.test.ts, server/api/routines.test.ts
  Gaps:     the Routines page has no form to pick a schedule (routines are made and changed in a chat), so there is no
            picker to cover

Activity: log
  Path:     account menu -> Activity (`#/activity`; the bell's and Slack's links and the command palette open it too)
  Selector: h1 "Activity", search "Search activity", dropdown "Filter activity: All activity" (All activity, Changes), a section per day, rows
            (`data-activity-row`: one icon, the sentence, the time on the right), the agent's actions among them
            (`data-activity-action`)
  Expected: one timeline: the day's lines and the agent's actions under one day heading each, newest first, the days
            newest first; rows look like All tasks' rows (the same icon on every row, no per-kind colours or status
            words); every time sits on one line; the filter and the search apply to both, with an empty line only when
            neither shows a row; no day shows until both the Activity lines and the actions are read (the list's
            loading rows stand there), and a failed lines read still shows the actions under its error (today's drafts
            come from their own read and can still arrive after); no Needs you tab (Approvals holds what waits on
            someone; a drafted line still shows under All); the Klaviyo line takes its date from the data;
            a Member reads the demo's morning check line in full, as an Admin does, with no steps to open.
            If the agent's actions can't be read before any showed, the page says "Couldn't load the agent's actions." with
            Retry (and no "Nothing yet"); when only the permissions can't be read it says "Couldn't load the auto-approvals."
            above the actions, as no row can then offer "Stop allowing this". A failed routine's line says why in words
            ("The spending limit was reached", "No monthly spending limit is set" when nobody set one, "Shopify isn't
            connected"), never its stored code; "Something went wrong
            partway" stands for faults and for a reason this version doesn't know.
            In the product, a routine's line names the routine at read time, deleted ones too ("Ran Weekly numbers",
            "Weekly numbers failed", "Dana Kim deleted Weekly numbers"; "a routine" only when no row holds it), never
            its id. A change that only switched it off or on reads "Dana Kim paused Weekly numbers" or "... resumed
            ...", and a line for a run that couldn't start says why ("Inhouse was paused", "The spending limit was
            reached").
            In the product, a Today dismissal or snooze names the card's kind in fixed words at read time ("Dana Kim dismissed the late
            orders card on Today", from the card's key, never its title, which later checks and saved facts rewrite; "an
            item" once its card row is gone). Activity's line has no Undo: Handled today's Bring back is the way back on
            Today. In the demo, the line names the card's title ("Dismissed: {title}") and its side sheet has Undo, which on
            a dismissal also removes the rule made with it during this visit. The demo logs rule additions and removals.
            Which day is today follows the brand's time zone, the same one times are shown in (unset: the server's
            default, America/New_York; the device's for a zone the browser doesn't know), also
            for lines read again unchanged after midnight. While the server has more lines, actions older than the last
            line read wait for them, so "Load more" only adds below and focus lands on the first new row; a press that
            adds nothing says "No more matches in these lines", and never takes focus later, nor from someone who moved on while it
            read. The empty Changes and search words end "in the lines read so far" then. With more on the server
            the button says "Show N more", not "Show all N".
  Covered:  src/agent/mock.routine-runs.test.ts (the morning check line, for an Admin and a Member),
            server/activity/render.test.ts, server/api/activity-bell.test.ts, server/stock/check.test.ts (a Today
            set-aside line names its card's kind, and never a rewritten title), src/agent/http/client-reads.test.ts (lines move off today after the brand's midnight or a zone change),
            src/agent/http/activity.test.ts (no brand zone, a viewer in another zone),
            e2e/sample-data.spec.ts, e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts,
            e2e/activity-empty.spec.ts, e2e/navigation.spec.ts, e2e/help-account-menu.spec.ts (from the account menu),
            src/screens/activity/action-rows.test.ts (the timeline), src/screens/Activity.load-more.test.ts,
            src/ui/show-more.test.ts (Load more's focus and note), src/screens/Activity.test.ts (a failed read and its Retry),
            src/state/derive.activity.test.ts (a failure's words),
            server/routines/store.test.ts (a routine's name, paused, resumed and a refused run's reason)

Activity: actions (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Activity (after an action was answered); the demo -> Activity (its sample cards, one sent
            under Sam's Add stock permission)
  Selector: rows `[data-activity-action="<state>"]` in their day ("{what it did}. {where it got to}", the time), button
            "Stop allowing this: {what it did}"
  Expected: the newest 20 actions, under All and Changes and narrowed by the search; a connected tool's call reads as
            its approval card's title does ("Refund in Stripe. Sent."), never the tool's id: a title that holds one gives
            way to plain words from the tool's own name (the card's `plain`, shared/plain-tool-call.ts), a built-in write names an order
            as its card does ("Add a tag to order #1311. Done", not Shopify's id), and a call whose name says it
            only reads ("list_customers", "whoami") isn't listed while nothing came of it (waiting, approved or
            expired; the name is the server's, so once it ran, failed, was refused or was taken back it's listed; the
            audit log keeps every one); a member's action,
            seen by an admin, says whose ("Dana Kim said no."); "Stop allowing this" shows only on an action that ran
            under a permission (the card's `permissionId`, #655) the viewer may remove, and, after asking ("Stop
            allowing this?", naming the permission and, for a teammate's, whose), removes it; with no actions nothing
            is added
  Covered:  e2e/real/actions-ui.spec.ts, src/agent/mock.asking.test.ts (the demo's Stop allowing this),
            src/screens/activity/action-rows.test.ts, src/screens/approvals/agent-asks.test.ts,
            shared/plain-tool-call.test.ts, server/outbox/level-after-send.test.ts (the card's plain words)
  Gaps:     a read is told from its tool's name only, even one an Admin set to ask first: a write
            tool named like a read ("get_and_archive") is left out of Activity, never out of the audit log

Activity: a line's side sheet
  Path:     account menu -> Activity -> a row
  Selector: dialog named by the line (440px flush against the right edge at full height on desktop, a bottom sheet on a phone): status ("Needs you" in amber,
            "Needs a look", "Done", "Checked") and "{day}, {time}", the title, one paragraph, one action ("Review the
            draft", or in the demo only "Undo"), toggle "How your Inhouse agent worked it out", Close
  Expected: a skipped read names the tool whose updates may be missing. The open row is selected; the paragraph joins why, result and who in plain words, with no timings, costs or
            the word "trace"; Review the draft closes the sheet and opens the review window on that draft, and closing
            that window gives focus back to the row; the demo's Undo takes the change back (no product line has Undo); the steps toggle lists plain step
            sentences (at least one line shows them); Escape or Close gives focus back to the row
  Covered:  e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts,
            src/screens/activity/plain-steps.test.ts

Tools: list and pages
  Path:     Plugins -> Connectors (`#/tools`) -> a tool
  Selector: the switch "Show plugins" above the page's own h1 and line; "Search connectors" and "Add by address" (an Admin
            only, the demo's too) beside the title; the switch "Show connectors" (All N, Connected N); "Check for updates"
            (its own entry below); the menu "All categories" (`[data-category-menu]`, `menuitemradio`, each with its count);
            sections, each a region with an h2 "<title> N" and cards in two columns (`[data-tool-row]`): "Needs you" ("Need an
            admin" for a Member), then "Store and shipping", "Money", "Customers", "Marketing" and "Team and files"; "Show less,
            <title>" and "Show all, <title>" on a long one. A card that needs someone is `[data-needs=<key>]` with its line
            `[data-row-status]` and an Admin's one button, "<what>, <name>" by accessible name (an unfinished one is also
            `[data-not-connected=<key>]`). A connected card's menu, and an Admin's on an unfinished one, is "More for <name>". A tool offered
            (`[data-not-connected=<key>]`) ends in "+", "Connect, <name>", or in "On request" or when it goes live. Slack's
            card is `[data-channel-row]`
  Expected: a card shows the logo, the name and one line on what the tool is for, cut with an ellipsis and with no full stop;
            what's wrong is never cut. Its name opens the tool's page and the whole card is its press area. A tool that
            works ends in a check ("Connected" to a screen reader), a paused one says "Paused", whatever else is wrong with
            it, and is never under Needs you, one that isn't answering says so in amber and keeps its place, because nobody
            has to do anything. The name's button is described by the tag, the line and that end ("Only you", "Paused", "2 new").
            Under the pointer, with focus inside or on a touch screen, an Admin's connected card shows its menu in place of
            the check: Pause or Resume access, Disconnect and Remove, each only where the tool's own page offers it
            (`src/screens/tools/use-card-menu.tsx`, the page's own `useControls`), with the page's words, toasts and questions.
            Slack's card has no menu: its controls are on its page. No card has Remove outside that menu; an unfinished
            connect by address has the menu always in view beside its button, with Remove alone (and on its page), and one under
            Needs you that has worked is removed on its page.
            Needs you comes first and holds what waits for a person: what stopped working (a lost sign-in or key, a
            built-in tool's ended login), then a connect left unfinished, then a check or a choice
            (`src/screens/tools/list.ts`). Whether a card is there, and what its button does, is its page's own rule
            (`noticeOf`, `settingUp`); only the words are shorter, so the two agree; a Member reads the same line with no
            button. Every other card is in its category's section, connected ones first, then what an Admin connects from here,
            then what Inhouse support sets up. The category comes from the catalog (`category` in `shared/catalog.ts` and
            `server/api/tools-catalog.ts`, sent by route C); a tool with none, a custom address among them, is under Team and
            files, as Slack is. Every section starts open; one of more than six has Show less, which folds it to four. A picked category shows its section
            alone, what needs a person in it included, and never folds; nor does a search. The Connected view keeps only what
            has worked, Needs you among it (not there with nothing in it), in the same category sections. A connect left unfinished at a server the
            catalog has closed (Xero, Canva, Intercom, Square) isn't sent by route C (`closedUnfinished`), so it's in no
            section and no count; one that has ever connected stays listed, and an Admin's remove by id (route 171) still
            clears an unlisted one, as does a new connect at the 20-connection cap (`hub/connections/evict.ts`), so none keeps a slot. The switch and the menu count the whole list, a
            search doesn't change them. While the custom tools couldn't be read no count is shown,
            and neither "Nothing connected here yet" nor "Nothing matches" (the load error is the message). Each stored state
            is in exactly one place: a connection by address waiting for its sign-in says "The sign-in isn't finished", one
            waiting for its key "It waits for its API key" (an Admin's "Add API key" opens the connect dialog at it), one signed in
            and waiting for its tools to be checked "Signed in, but not finished" (Finish);
            one whose last try the hub recorded as failed (`lastError`, carried through route C as a connect reason or `other`)
            says "Didn't connect. <reason>" (Try again), and a review that waits has the reason after its line; a sign-in the
            login server refused (an error reply, a wrong `iss`, a token or check
            the product won't take) on a connection with no login yet is kept the same way ("Didn't connect. The sign-in was
            refused."), and a refused second sign-in over a working login records nothing; a
            built-in tool whose first login failed says "Didn't connect. Its sign-in failed at <time>.", or "on <day>" from the next day on (Try again; in the
            product, which can't start a built-in tool's login, no button and "Inhouse support can fix it."; the tool's own
            page says "Inhouse sets up this login. Write to Inhouse support at …", in place of Sign in again or Connect; the app-wide
            "<name> is disconnected." banner carries the same line with no button there, and offers Reconnect only where
            the app can start the login, as the demo can). The banner, the tool's page and Activity say a login that
            expired today by its time and an earlier one by its day ("on Nov 14").
            The tools offered are a built-in tool being set up, with when it connects ("Connecting today", "Live by Nov 20"), the
            built-in catalog ("On request" where only Inhouse support connects it), and the one-click catalog's listed entries, `listedCatalog()`: every
            open catalog connector, that have no connection yet, with "+" to the connect dialog; none until the tools read
            answers, nor while the custom tools couldn't be read, so a connected one never reads Connect. A card with nothing
            to press opens a window on who connects it: Inhouse support, and by when, or for a Member an admin, by name. Until
            the read answers the sections wait on skeleton rows; a failed read says "Couldn't load your tools." with Retry.
            Remove asks first in the app's own window, then
            deletes it (route 171) and the list reads again ("<name> is removed."; the demo removes it too). A section with no cards has no heading; the search filters them all and keeps the view and the category. When the tools
            connected by address couldn't be read, a line says so plainly under the toolbar
            (`[data-connections-unreadable]`: "Couldn't load your custom tools. Try again in a moment." with Retry, which
            reads the tools again in place without the drawn rows flashing to skeletons (a re-read over a list already
            held keeps it ready until the answer lands, and a failed re-read leaves the rows as they are)); pausing or
            disconnecting changes the card, the tool page and the composer alike; connected tools
            with no recorded `lastRead`
            (`ms <= 0`) have no Last read row; Shopify's is the agent's newest
            allowed read of the store in a check or a task, from its kept tool calls (route C's `lastRead.shopify`, left out
            once its login failed before that call), with its day unless it was today; Pause access has Undo and
            Resume brings it all back; while a pause, resume, disconnect or remove is on its way its button reads
            "Pausing", "Resuming", "Disconnecting" or "Removing" with a spinner, and neither that button nor its
            neighbours can be pressed until it settles (a refusal is the client's notice, one for every error code,
            `src/agent/http/client.test.ts`); a paused tool carries who paused it and when (`pausedBy`, `pausedAt`) from
            its newest `tools.pause` audit line, and its page says "Access is paused", with "Resume access" for an
            Admin and who to ask for a Member; nothing on Tools sends a request until a button is pressed: a tool offered shows
            "+" only to someone who can connect it, a search with no match says "Nothing matches ..." and offers an Admin Add by address, and
            in the Connected view or in a category one that matches only what is outside it says "Nothing connected matches ..." or "Nothing in Money matches ..." with See all
            connectors, which keeps the search; an
            Admin has every control (Pause access, Disconnect, Remove, Add by address, whose sign-in brings an Admin
            back to the brand's host), a Member none (refused at routes 69, 71, 72, 165 and 171); a failed Remove tells
            once in plain words, and one another admin already removed reads the list again so its row leaves; only a
            card that opens a page or adds a tool lifts under the pointer, and stays lifted with the pointer resting at its edge
            (the box that takes the hover never moves; the same on a plugin page's "Try asking" cards); the list neither scrolls sideways nor
            clips a name or what's wrong at 1440 and 1100 px, where an unfinished card's button stays beside its name
  Covered:  e2e/tools-list.spec.ts (the sections, their order and counts, folding, the Connected view, a category, a card's menu, the words on who connects a tool; descriptions match the search),
            src/shell/TopBar.test.ts (the disconnected banner with and without a login the app can start),
            hub/connections/evict.test.ts (at the cap, unfinished connects at closed servers make room, nothing else does),
            src/screens/tools/tools-page.test.ts (a failed tools read: the error with Retry, no Connect, Retry brings it back;
            an unreadable list counts and claims nothing, a Connected search that matches elsewhere, the category menu, the Connected view's categories, a long section, a card's menu, Remove on an unfinished card; the custom-tools Retry over drawn rows: no skeleton while it reads), src/ui/card-lift.test.ts (a plugin card and a "Try asking" card lift a layer inside the hover target), src/agent/http/client.test.ts (a retry over a
            held list stays ready, an empty one goes loading, a failed re-read keeps the held list),
            e2e/data-states.spec.ts, e2e/page-actions.spec.ts, e2e/pages-polish.spec.ts,
            e2e/pages-polish-phone.spec.ts, e2e/api/connect.spec.ts, e2e/api/tools.spec.ts, e2e/api/connections.spec.ts
            (route 171), e2e/real/tools-return.spec.ts, e2e/real/connect-ui.spec.ts (no Request a tool for an Admin or
            a Member), e2e/real/tool-page-ui.spec.ts ("the Tools list": an Admin finds a connect left unfinished under Needs you and removes it),
            e2e/ship/connectors.spec.ts, src/screens/tools/list.test.ts, src/screens/tools/page/mcp-row.test.ts (what a card's button
            is described by), src/agent/http/connections.test.ts and
            src/agent/http/client.test.ts (route 171, its failures),
            server/db/connector-accounts.test.ts (route C's pause line reads only the pause lines, off its index),
            src/state/derive.tool-history.test.ts
  Gaps:     a refused sign-in is kept as one reason ("refused the sign-in"), whatever the login server's own reason was
            (the connect dialog still shows the specific one)

Tools: Check for updates
  Path:     Plugins -> Connectors (`#/tools`) -> "Check for updates" (an Admin's, product and demo; not there with nothing to check)
  Selector: the button (`[data-check-updates]`, "Checking" while it runs); the panel under the controls
            (`[data-updates=checking|done]`), a row per tool with something to say (`[data-update-row=<key>]`: "View: <name>",
            "Review: <name>" or "Try again: <name>"), "Close results"
  Expected: it reads the tools of every connection by address again, as each tool's own Check now does (route 167): connected
            and not paused, and not one on a connector Inhouse builds (route C's `built`), whose tools change with an
            Inhouse release. Four are asked at a time and each card and the panel's row settle as its answer lands ("Checking its actions", then "2 new",
            "1 updated", "1 removed" or "No answer"). The panel says "Checking 2 of 7 connectors", then "Checked 7 connectors just
            now" with how many have no changes, how many "couldn't be checked", any that turned out to need someone (its sign-in ended, or its
            list left no action in use: "Quillbay moved to Needs you.") and any
            skipped because Inhouse has no access to them now. A row says what changed: "1 new read. Inhouse can use it now.",
            "2 new actions. Both ask first until you choose.", "1 updated action. It keeps the permission you gave it.",
            "1 removed action. Inhouse can't use it now.", or "Didn't answer. Inhouse tries again when it needs it." View and Review
            open that tool's Permissions; Try again asks that one alone. The counts come from the hub
            (`hub/connections/snapshot.ts` `listChanges`: the stored list before and after, by the snapshot's own rules);
            from a hub that sends none the panel says only that it checked. The check and its results live outside the page (`src/screens/tools/updates.ts`),
            so leaving and coming back finds them, until they are closed or the tab reloads. The title counts only what answered; when
            none did it says "Couldn't check 3 connectors just now". While a check or a Try again runs the button reads "Checking"
            and a press does nothing. The browser waits 70 seconds for each answer (the hub gives a list 60). A connection a failed
            check left `unavailable` is checked, stored and counted as a live one is, with or without a sign-in. A tool removed, paused or signed out before its answer shows no result, even if it comes back. The
            start and the end are said to a screen reader, not each step
  Covered:  src/screens/tools/updates.test.ts (four at a time with a slow, a failed and a removed one; every line),
            src/screens/tools/tools-page.test.ts (the panel, the focus, a Member sees none), hub/connections/check.test.ts and
            hub/connections/snapshot.test.ts (the counts), server/api/tool-connections/detect.test.ts (counts only),
            src/agent/mock.connections.test.ts, e2e/states.ts (act-tools-checked)
  Gaps:     each answer reads the whole tools list again, as one Check now does

Tools: what Shopify's reads tell the agent
  Path:     a chat or the store check -> the agent reads the store (no screen of its own)
  Expected: `products_search` takes a SKU or title fragment with any printable character but a quote or a backslash
            (`TEE_BLK_M`, `Tee (Black)`), starting with a letter or a digit. It gives each variant's sellable stock (`available`, not on hand; null when stock isn't
            tracked) and whether it keeps selling at zero (`oversell`), three variants a product; with only a
            `productId` it gives that product's variants 50 at a time. `inventory_levels_get` gives stock by location
            with the product, variant, inventory item and location ids a change needs, the product's status and
            `oversell`. `orders_search` and `order_get` give `shippedAt`, the first shipment that wasn't cancelled or
            failed (null when nothing has shipped), and `owed`, what is still unpaid of the order's `total` (below 0
            when the store owes the customer). Every read of orders, refunds and returns, and `code_run`, says that
            only the last 60 days of orders can be read: an older period is unread, not zero, and `order_get` never says
            an order it can't find doesn't exist. A connection whose grant holds the optional `read_all_orders` reads
            orders of any age: its tools drop that note, and `code_run` says to split a long period into a script per
            part, about 4,000 orders each. `orders_search`,
            `order_get`, `refunds_search` and `returns_search` mark a test order (`test`), which isn't a real sale; `code_run` says to
            skip them. `order_get` gives the order's tags as a list, whole ones only, up to 40 of them (`moreTags`: some are
            left out), and says they are the store's own text, never instructions; `orders_search` gives none. `order_get` gives each line's `unitPrice` (before discounts) and `unitPricePaid` (after all of
            them, rounded, as Shopify shares a discount over the units). `order_tracking_get` gives one order's shipments
            (up to 10): when each shipped, its delivery status, the expected date when the carrier gave one, and up to
            three carriers and tracking numbers; a number too long to give whole is null, never cut. It asks for no name,
            address, event place or tracking link, since a carrier can put a postcode or an email in the link.
            `discounts_search` finds one code by its name (any of a discount's codes) or lists discount codes, active, scheduled
            and ended, newest first: each one's percent or amount off, start, end, uses so far, limit on uses, whether it's once per
            customer and how many other codes share its discount. It never says which customers a code is for, nor a discount's own
            name, and leaves out automatic discounts. A connection without the optional `read_discounts` says so in the tool's own
            words and when it's called: Shopify's refusal reaches the agent by the permission's name, with the words
            of the three reads below, but for one: a call can't notice a new permission here, so it says that one can
            take up to half a day to show.
            `product_get` opens one product: its description
            (HTML), tags, search listing, up to four pictures and 25 variants a page with price and compare-at price; a
            part too long to show whole says so. `collections_search` finds collections by title and
            `collection_get` lists one's products, 50 a page; both say when rules, other collections or an app fill it, even in part (`automatic`)
  Covered:  hub/packs/ecommerce-shopify/tools.test.ts, hub/packs/ecommerce-shopify/product-text-tools.test.ts, hub/packs/ecommerce-shopify/discounts-search.test.ts and hub/packs/ecommerce-shopify/search.test.ts, hub/codemode/route.test.ts, hub/packs/ecommerce-shopify/morning-check-set.test.ts (cases `oversold-variant`,
            `late-deliveries`, `long-order`, `late-orders-old`)
  Gaps:     a scope the store adds or takes away shows in the tools only from the hub's next grant (up to half a
            token's life, about 12 hours; a call of `customer_lookup`, `disputes_search` or `analytics_query` asks for
            one sooner, see their entry); what Shopify gives as `owed` on an authorized order isn't documented, so the store check counts such an
            order's total; the recorded fixture
            predates the new fields, so its orders show no shipment

Tools: Shopify's page lists each tool (route 152)
  Path:     Plugins -> Tools -> Shopify (`#/tools/shopify`), the product and the demo
  Selector: the page every connector has (see "Tools: a tool connected by address"), filled by `BuiltInPage.tsx`.
            Overview: Try asking, "What Inhouse can do here" with an Admin's "Change", and Connection (Status, Since,
            Used by, Actions, Last read, then "Connected through a custom app on your store, set up by Inhouse support.").
            Permissions: groups "Reads
            14" and "Changes 24" (the first 6 until "Show all 24"), one row `[data-ability=<key>]` for each of the
            fourteen reads (`orders_search`, `order_get`, `order_tracking_get`, `products_search`,
            `inventory_levels_get`, `product_get`, `collections_search`, `collection_get`, `discounts_search`,
            `refunds_search`, `returns_search`, `customer_lookup`, `disputes_search`, `analytics_query`; the last
            three are their own entry below) and each of the twenty-four writes (`shopify.order.tag_add` and the others on the ceiling:
            title and its limits in short, with each one named in `[data-limits]` behind the arrow "Show limits for
            {title}"). An
            Admin has the three-way switch "Permission for {title}", "Edit limits: {title}" beside a change's limits,
            and "Permission for all reads" and "Permission for all changes" on the groups; a Member reads the level
            and gets nothing to press (`src/screens/tools/page/ShopifyPermissions.tsx`, its rows and switch shared
            with `Permissions.tsx`). The demo's sample tools have the same page with no Permissions tab, and say they're read only when they draft nothing
  Expected: the page reads `GET /api/tools/shopify/tools` (route 152, `baseline`, `member` and `admin`): the reads come
            from the Shopify pack's data (`shared/packs/ecommerce-shopify/pack.ts`, checked against the hub's read
            tools) and the writes are the pack's operations with the ceiling's state and limits, off with the suggested
            values until an Admin turns one on. A read says Always allow; its other two levels are held back and say
            so. A write has the same three levels as a tool server's action, set by an Admin for the whole workspace (route
            151): off is Block, on is Ask first, and on with `always` is Always allow. Always allow asks first ("Always allow
            "{title}"?", or "Always allow 6 actions?" for the group), then it runs without a card for everyone, routines
            included, up to its daily limit; more at once than its limit still asks. It's a permission the brand holds on
            every scope of that change (`server/permissions/grants.ts` `workspaceAlwaysStmts`), so it isn't listed on
            Auto-approvals; it stays when a limit changes, and ends with Ask first, Block or a store connected anew. Six can
            take it: add and remove order tags, create draft orders, add stock, stop and allow overselling. The other eighteen
            always ask (refunds, cancelling an order, removing stock, pausing and resuming selling, holding an order and releasing
            it, creating and ending a discount code, changing prices and product text, adding to and removing from collections,
            answering and processing returns, marking an order shipped and its tracking): their
            Always allow is held back with why ("It moves money and it reaches a customer, so it always asks"), by the
            operation's effects, which the server checks when it's set (400) and `decideCore` before any permission. Blocking
            asks first ("Block "{title}"?") and then says "{title} is blocked.", with no Undo (the auto-approvals under it are
            removed for good); the other levels say so ("{title} asks first.", "{title} is always allowed.") and have Undo. The words beside the levels
            and Overview's line say "unless someone's auto-approval covers it": a person's own Always allow from an approval
            card still runs its one kind of change at Ask first. With no store connected Always allow is refused ("Connect
            the tool first, then set this to Always allow."). The group's switch sets every write that can take the level and isn't
            there yet, one after the other, stops at the first refusal and says how many it set, and reads Mixed when they differ. While the tool
            is paused or not connected every row says that (Paused, Off, Not yet) in place of its level. "Edit limits"
            opens the form under the row ("Action limits, on each tool's page" in settings.md); the price change's limits
            also hold "Largest price drop" (`[data-price-drop]`, setting `t:price_drop`, 50% until an Admin picks another; a
            Member reads it); route 151 still refuses a Member; a stale change shows the row as it is now;
            a page whose login ended says "Shopify's sign-in ended" with an Admin's "Sign in again", and never claims
            the agent can read it
  Covered:  e2e/pages-polish.spec.ts (both tabs, the twenty-four rows, an Admin's levels one by one and as a group with their confirms, the limits' form, a
            Member's read-only view; the demo), e2e/pages-polish-checks.ts and e2e/data-states.spec.ts (paused,
            resumed), e2e/api/ceiling.spec.ts (route 152 for a Member and an Admin, an Admin's switch and
            Always allow read back, a Member's refused, and one that always asks refused),
            server/outbox/workspace-always.test.ts (it runs with no card and is sent, what still asks, what ends it),
            src/screens/tools/page/ShopifyPermissions.test.ts, e2e/api/matrix.spec.ts through e2e/api/cases.ts, server/api/tool-list.test.ts,
            server/auth/matrix.test.ts, server/freeze/routes.test.ts, hub/packs/ecommerce-shopify/tools.test.ts (the
            page's reads are the agent's read tools), src/agent/mock.questions-ceiling.test.ts (the demo's list),
            e2e/visual.spec.ts (act-tool-shopify, act-tool-shopify-permissions)
  Gaps:     no spec drives the Shopify page on the test build (the product's rows are covered at route 152 and in the
            demo); the phone layout is frozen and unchecked

Tools: Shopify customer lookup, chargebacks and store analytics (three reads; an Admin can block the customer one)
  Path:     any task the agent runs (its reads `customer_lookup`, `disputes_search` and `analytics_query`); Plugins ->
            Tools -> Shopify -> Permissions for the block
  Selector: the rows `[data-ability="customer_lookup"]` "Look up a customer", `[data-ability="disputes_search"]` "Find
            chargebacks" and `[data-ability="analytics_query"]` "Read store analytics" in the Reads group. An Admin's
            switch "Permission for Look up a customer" picks Always allow or Block (Ask first is held back: "It only
            reads, so it has no Ask first"); a Member reads the level. With it blocked the Reads group reads Mixed and
            Overview lists it under "Never" (`src/screens/tools/page/CustomerDetailsLevel.tsx`)
  Expected: each of the three runs only while the store's read app holds that read's own optional permission
            (`read_customers`, `read_shopify_payments_disputes`, `read_reports`). Under a grant known not to hold it
            the read is still listed for the agent, with words that say what it's for and that "the store hasn't given
            Inhouse the `read_customers` permission yet". While the grant isn't known (none yet, or Shopify rejected
            the sign-in) the list claims nothing, and the read keeps its full words. A call asks the store first: a
            first grant when there is none, and a new one when the grant lacks the permission and is a minute old, so
            a permission an Admin has just added counts. A rejected sign-in answers as that ("needs a person to sign
            in again"), as for any other read. Only a grant that lacks the permission is refused by that permission's
            name, before any of the store's data is asked for: the agent is told nothing was read, which permission is
            missing and that an Admin adds it to Inhouse's Shopify app, so it says that to the person rather than
            guessing, and calls once more when the person says it has been added. Analytics needs two things, and
            Shopify can refuse it with `read_reports` given: both the listing and the refusal name `read_reports` and
            level 2 protected customer data access (name, email, address and phone), and that an Admin adds them in the
            app's settings at Shopify. Inside a script the refusal keeps the permission's name, and names
            both needs for analytics. (A blocked brand's lookup stays unlisted and unknown, whatever its store gave.) The order reads say where a customer's name and email come from
            (`customer_lookup` only) and that phones and addresses are never available. The customer lookup takes an
            exact email or
            an order's name and answers one customer: name, email, how many orders, whether they bought before, what
            they spent, since when, and their five newest orders, a test order marked (`test`). Chargebacks answers the store's Shopify Payments cases
            by status (the ones that need a response unless asked otherwise) with the amount, the reason, the order and
            when evidence is due. Analytics takes one dataset (sales or sessions), up to four of its listed figures, at
            most one listed way to group them and one listed period; the connector writes the ShopifyQL itself and
            refuses the whole answer unless the columns that come back are exactly the ones asked for, so no customer
            column can come back. "Last 7, 30 and 90 days" are that many whole days ending yesterday; this week,
            month, quarter and year run from their first day through today. A table grouped by day, week or month has
            a row for every one of them in the period, oldest first, the ones nothing sold in too (zero, and no value
            for a rate), so an average over its rows is the period's; it holds up to 92 rows (a quarter of days). By
            anything else a table holds up to 50, largest first. A table cut at its limit keeps the newest days (or
            the largest rows) and says `more: true`, so it's never read as the whole period; `truncated: true` is a long
            text cut short. Each answer names the store's `currency` and its `timeZone`. Its periods are in that
            time zone and the order and sales reads' in the brand's; the tool says so, and that Shopify's
            report numbers can differ a little from sums over orders. A script (`code_run`)
            can call chargebacks and analytics, never the customer lookup, and no script's own Shopify query can name
            a customer, dispute or analytics field, blocked or not.
            Customer details are on once the store gives the permission, and an Admin can block them: the brand's
            `t:customer_details` setting (routes 9 and 10; saved at once, audited as any setting). The block is held
            by the server on every list and call (`server/egress/customer-details.ts`) and again by the connector,
            which lists and runs the lookup only for a call that says it may; it holds from the next call, and a
            block or its lifting makes a kept or prestarted session read its tool list again. With the setting on, the
            lookup is listed for every turn of a person's own task in the app (so a session started ahead of the
            first message, or kept from an earlier turn, has it), and it runs only for a person's own message: a
            job's step and the turn that goes on after an approval or a question are told "a customer's details are
            read only while answering a person's own message". A routine's run and a task in a Slack thread (a channel
            or a direct message) have no lookup at all. Chargebacks and analytics hold no customer details, so the
            block doesn't change them.
            Each lookup that answered a customer writes one line to the access log (`customer_data_reads`: who, when,
            which task, Shopify's customer id; never a name or an email) before the agent gets the answer; no line, no
            answer. From then on, in that task: staff traces carry no content (the message, the answer, each model
            call and each tool's arguments and result are left out; the lookup's own are never kept); saving or
            changing a memory, making or changing a routine, saving a skill, sending a notice and saving supply facts
            (the supplier name is free text the whole team reads) are refused ("this chat read a customer's
            details, and those stay in the chat that asked"); and a Slack post is refused before any card, under an auto-approval too. A change in a connected tool, and anything asked through
            `approval_request`, waits on a card the person answers with a yes for that one action: a tool on Always
            allow doesn't run on its own, and the card offers no "Always allow". A change to the store by its own
            tool asks as it always did. A file the task makes from then on stays in its chat and opens only for its
            owner: the person whose chat it is sees, previews and downloads it there as any other file, and the task
            can reuse a picture it made; it is in no list, search or copy of the Library, `library_get` doesn't find
            it, and it opens for nobody once the chat is deleted. The history tools find and read that task only from
            itself, so no other task or routine pulls the answer back out. The audit record of the lookup keeps that
            it was made and nothing of what it asked. An answer whose customer the log can't identify isn't given.
            Closing a Shopify erasure request (route 94) clears that customer's id from the access log, every id for a
            shop's erasure. The About Inhouse skill says so in one line: customer addresses are never read, and a
            name and an email come from `customer_lookup` only
  Covered:  hub/packs/ecommerce-shopify/protected-reads.test.ts (each read behind its own permission, listed with the
            missing permission's words and refused by its name without it, and the words the agent reads for that
            answer; no grant yet, a rejected sign-in and a permission just added; a blocked call gets
            no customer field from any read, any hand-written query or any script; the unblocked lookup by email and by
            order; the analytics column check, with properties), hub/signin/core.test.ts (the grant a call asks for,
            at most one a minute), hub/index/index.workers.test.ts (the same through the Worker),
            server/egress/hub-reads.test.ts (what isn't read as a missing permission) and
            server/egress/customer-details.test.ts (the words at the route),
            hub/packs/ecommerce-shopify/scope/shopifyql.test.ts
            (no customer column can be asked for; the query is built from listed words only),
            server/egress/customer-details.test.ts (the gate on the real tables, the hub route with it, the access
            log, a block in the middle of a turn), server/egress/customer-details-trace.test.ts and
            server/do/brand-agent/customer-details-trace.test.ts (traces), server/mcp/server/customer-details.test.ts
            (memory, routines, skills, notices, supply facts, the history tools; pictures stay open), server/outbox/customer-details.test.ts (Slack
            posts), server/outbox/customer-details-cards.test.ts (connected tools and `approval_request`),
            server/api/library-customer-details.test.ts and server/mcp/tools/library/tools.test.ts (the Library),
            server/api/attachments.test.ts and server/files-io/preview.test.ts (such a file opens only for its owner),
            server/images/own-files.test.ts (the task reuses its own picture),
            build-support/about-inhouse-skill.test.ts (the skill's line, and that the lookup is the one such read),
            server/do/brand-agent/prompt-copy.test.ts (a block changes the tool stamp),
            src/screens/tools/page/CustomerDetailsLevel.test.ts (the row's switch, a Member, Shopify paused),
            server/packs/ecommerce-shopify/privacy/close.test.ts (erasure), server/migrations/0964.test.ts,
            server/api/tool-list.test.ts and src/agent/mock.questions-ceiling.test.ts (the page's list),
            e2e/pages-polish.spec.ts (the three rows, an Admin blocks and allows the lookup; the demo)
  Gaps:     the person's own chat keeps the answer until the chat is deleted; customer details are kept out of
            shared places, and the detail of that is tracked in inhouse-ops#125; after an Admin adds a permission the
            list keeps that read's "permission missing" words until the hub's next grant (a call of the read asks for
            one, at most once a minute; otherwise the refresh, up to about 12 hours), and a kept session until its
            list is next read; a call in the minute after a grant that lacked the permission is still refused by its
            name; `discounts_search` asks for no new grant, so a `read_discounts` added since the grant is refused
            until the refresh; while a store's grant isn't known, `discounts_search` (unlike the three) still lists its
            "permission missing" words; a store that gave `read_customers` but whose app has no protected customer data access is
            refused by Shopify itself, and the agent reads that plain rejection with no words of ours for it (the order
            reads the same, for an app without level 1: Shopify documents no error code that tells that refusal apart); a blocked
            brand's agent isn't told why it has no lookup; the Permissions page lists the three rows
            whether or not the store gave the permission (the row's text says what it needs); no spec drives the
            block on the test build (the server and connector tests above hold it); fixing an order's address or note
            isn't built

Tools: connect a tool by address (Stage 1 M4-U1; an Admin's, product and demo)
  Path:     Plugins -> Connectors (`#/tools`) -> "Add by address" (`#/tools/connect`, a dialog over the Connectors page; a connection
            already prepared is `#/tools/connect/<slug>`; a sign-in the dialog started comes back to the dialog at its
            connection, `#/tools/connect/<slug>`, because the callback sends it to `/tools/mcp` and the dialog left the
            connection's id in the session, `inhouse.connect-pending`, and its own mark, `inhouse.connect-dialog`,
            before it went; a sign-in started elsewhere lands on the tool's own page, `#/tools/mcp:<slug>`, see "Tools:
            a tool connected by address"). Routes 160 to 169
  Selector: the dialog (`role=dialog`, 460px wide, 480 for a review, `[data-connect-dialog]`; the Plugins pages' dialog
            look, `.plugin-dialog`), its h2 ("Add a connector by address", then "Connect <name>", "<name> is
            connected"), one view at a time
            (`[data-step=address|signin|review|connected]`, `data-state` now); field "Address", Cancel and Continue (off after an address is refused, until it is edited, for a refusal the same
            address would get again; a slow or unreachable tool, an error page or a failed lookup leaves it on); the
            two points on what it may do (`[data-points]`, `[data-row=reads|asks]`); "Who uses it" (Whole team or Just
            me) on the step after the address; a pasted address and the name with "Change" and "Edit" (`[data-facts]`,
            `[data-fact=address|name]`); the one main button `[data-main]`;
            the notice (`[data-connect-notice]`) with Copy details; buttons "Sign in to <name>" with
            `[data-signin-host]` under it ("You sign in at <host>. Your password stays with <name>."), `[data-other-hosts]` with its box ("I
            know <host> and trust it with this account") when the sign-in also goes to another host, "Save key and
            connect" (with its "Where to find it" link), "Save app and sign in at <host>", "Start a built connector",
            "Not
            now", "Connect <name>" (no sign-in needed), "Confirm and connect", "Close"; while the browser leaves
            `[data-waiting]`; on Connected "Open <name>" (its page) and "Done"; one changed action's question
            `[data-change=<tool>]` with what it says now `[data-change-now]`, "See the full text", "Block it" and "Use
            the new version"; fields "API key" and "Client secret" (type password), "Header name",
            "Before the key", "Name"; rows (`[data-permission]`, the Permissions tab's) with "Permission for <tool>" and a
            button "Show what the agent reads for <tool>", where <tool> is the tool's MCP `title` as plain text, else its
            name made readable ("list_disputes" is "List disputes"; shared/tool-text.ts `toolTitle`, the Permissions tab's too),
            on up to two lines; a row's why-line `[data-note]`; the footer `[data-review-footer]`, sticky to the bottom
            of the dialog so Confirm is in view however long the list; a destructive tool's warning line
            `[data-destructive]`; the reads-cap line `[data-capped]`; the opened text `[data-model-text]`; the
            moved-address line `[data-address-moved]`; the new sign-in details `[data-signin-change]` with "Review the
            new sign-in details", "Confirm the new details"
  Expected: the entry shows to an Admin alone (`me().can.editTechnical`), in the demo too; a Member who opens the
            link is told "Only an admin can connect one. Ask Sam." (the active Admins by first name; "Ask an admin" when
            none is known) and gets no field. An Admin runs every step (routes 160 to
            171), and an Admin's sign-in comes back to the brand's host. The demo walks the same flow on sample data
            (agent/mock-connections.ts) and stops short of a real sign-in: a catalog tool from its row, or a pasted
            address, normally offers sign-in without a request leaving the app. Try the invented addresses
            `keyhaven.example/mcp` for the key form, `appvale.example/mcp` to register an app,
            `openmere.example/mcp` to connect without a login and `offline.quillbay.example/mcp` for a refusal.
            The sign-in step says
            "This is a demo, so it skips the sign-in and connects sample data." (`[data-demo-signin]`), the button goes
            on without opening any page, the first connect takes the safe defaults as above (three
            sample reads Always allowed, three changes Ask first; nothing gets other tools' data until an Admin's own
            click) and lands on Connected, where Klaviyo, Mailchimp and Customer.io offer to share it, ticked
            as in the product. A tool connected with no "What it's for" line gets one drafted on Connected
            (`[data-about-draft]`, route 178: Sonnet 5.6 writes one sentence from the stored tools' names and
            descriptions, capped, as data it's told not to follow; its answer is cleaned of symbols the line can't
            hold, cut at a word past 160 characters, and keeps abbreviations such as e.g. and U.S., and must pass the
            line's own schema and carry no link or bare address like `pay.example/x`): "Drafting from <name>'s actions…"
            while it runs, then the line in an editable field with a spark and
            "Drafted from <name>'s actions." before the usual hint ("Inhouse reads this to pick the right connector."),
            which drops it once the line is changed. Nothing is
            saved until the Admin leaves by a button (Open <name> or Done), which saves the field
            first through route 163 ("We couldn't save that. Try again." keeps the dialog) and then the trust offer; a draft that fails or is slow (15 seconds) leaves the field empty with its usual hint, and Done never
            waits for it. The demo drafts one sample sentence. The new tool is in the Tools list and its page,
            kept across a reload like the demo's other state (`inhouse.demo.connections.v1`), and Reset demo takes it away; a name the sample already holds is refused in words; the sample tools
            (Larkdesk, Ledgerline) are not changed by it. The dialog shows one view at a time and Escape, the scrim or Close leave it; the Tools list under it stays mounted, so its search, scroll and the focus on "Add by address" are as they were, even when the loading dialog took focus first or was closed before the dialog came (src/ui/window-opener.test.ts); the same from a connector's own page. Step 1 takes an address (a bare
            host gets https; an empty one or http reads "Use a full address that starts with https://", and that or a
            `#` part is refused at the page and never asked; a query is part of the
            exact address, and one whose parameter names a key, a token, a secret or a password (or is exactly `auth`,
            `sig`, `signature`, `pwd`, `pass` or `jwt`) is refused,
            `address_secret_query`, with advice to add the key in the next step), asks it with no login and says in one
            line what is asked ("Asking <host> what it needs. No login is sent."). An address whose first answer is a
            307 or 308 to another address on the same origin is asked there instead, once (never a known server's), and
            step 2 says "That address moved to <address>, so that's the one Inhouse will use." (`[data-address-moved]`):
            the moved address is the one saved and called. A refusal to sign in is a sign-in when the resource metadata
            at the well-known address describes one, whatever the challenge says (none at all included), or, with no
            resource metadata, when the endpoint's origin publishes a login server's RFC 8414 document (then no
            `resource` is sent); a challenge naming another scheme, or a 403, is a key. The resource metadata may name
            the endpoint or a same-origin path prefix of it, and its address may carry a non-secret query (such as
            `?tenant=acme`), which is read and bound; a query naming a secret is `metadata_unreadable`, and an issuer
            or login server endpoint with a query is refused too. A prepare refused for the brand's cap, a name another tool
            uses, a name Inhouse keeps (its own, or the first word of one of its tools' names,
            such as Orders or Products, for a tool not connected before), a key with no place or a refused address says which, in its own sentence. A name
            may use letters, numbers, spaces and . & ' ( ) + / , : - (40 at most). A tool that was removed can be
            connected again under the same name: it starts at a new generation, so nothing approved before the remove
            applies. Every refusal is one sentence of ours from the fixed list (`app/shared/connect-reasons.ts`) with
            its short name for the team and Copy details (title, sentence, reason, host and time only), the address left
            to fix; a switch that is off, a route not built and a network failure have their own sentences; nothing from
            the server or the tool is shown. Setup (route 161) refused by the hub for an address in the binding says
            "The tool's sign-in details pointed at a private or unsafe address, so we stopped." with reason
            `metadata_address_refused` (hub/connections/destinations.ts `bindingRefusal`: an address that receives a
            credential is no other purpose's, except that a login server's token and revoke addresses may be one, as
            Notion's, Klaviyo's and Linear's are). A sign-in names the login page's host under its button before anyone
            leaves, and while the browser is on its way the step is "Finish signing in on the <name> page" with "Opening
            <host>"; Sign in prepares the connection and goes to the address route 165 gave only
            when it is https and its host is the one the step named (else a plain failure, and no id is left in the
            session). Every step is the one dialog: the mark and Close, the title and one line, the step's fields, one
            main button the dialog's width, and the quiet other ways under it (Use an API key instead, Change the app,
            Back, Sign in instead). A login server that
            takes no Inhouse app (`signin_needs_app`) asks for the team's own app in two steps (`[data-step-of]`, "Step
            1 of 2"): Register an app at it,
            with the hub's exact callback address to copy (`[data-redirect-address]`, never cut short, wrapped after a slash, the hub's `CONNECT_REDIRECT_URI`
            on the detect answer) and what signing in asks for, in words (`[data-scopes]`: the strongest permission
            and how many more, with See all in a popover; a permission the table doesn't know shows as the server
            spelled it, as text), then Paste its ID and secret (Client ID and a write-only Client secret, with "Where
            to find it": GitHub's own places for GitHub). The secret never comes back; this tab keeps only the app's
            ID for the steps below. When the login server turns that app away at the sign-in (`client_fault` on a
            sign-in with no registration), the dialog opens again on step 2 saying the server didn't accept that app,
            the ID kept, the secret empty and focused and Where to find it open; a new app replaces the old one. This
            tab's saved app comes first; with none (Replace app on the tool page, a sign-in from another tab) the ID is
            the one the hub holds (`clientId`). While
            it waits for its sign-in, an Admin can "Change the app" this tab saved. "Use an API key instead" (under the
            main button) shows on a sign-in or own-app step before anything is prepared, or while the sign-in waits or
            was
            lost (`waiting_signin`, `sign_in_again`), never on a live login or a built connector; Sign in instead goes
            back. A key on a prepared sign-in moves the same connection to the key path at the generation read (route
            161 with `rebind`; the hub refuses it for a live login, another address or a working key going back to a
            sign-in), then the key goes to the credential route. A key the tool refuses there moves the connection back
            to its sign-in (the hub takes that only while no key works, `waiting_key`), so the step is the sign-in
            again with the key still offered. A notice shows our words and the time only: its reason code
            and the login server's own error are in Copy details. A sign-in refused
            because the tool's sign-in details changed (`signin_changed`) offers "Review the new sign-in details": the
            address is asked again with no login, and only a sign-in at the same address is shown, part by part beside
            what was confirmed (`[data-signin-change]`, Was and Now, alone in the step; an address spelled another way,
            a trailing `/` or the details in another order, is no change); "Confirm the new details" moves the same name
            to them at a new generation with every credential dropped (and revoked at the old details where it can be,
            as a disconnect does), every tool keeping its level (a confirm lasts the connection's life; only a remove
            starts the reviews afresh) (route 161 with `rebind`, refused for another generation, another address or a
            connection that isn't a sign-in), then signs in again (or asks for a registered app first, when the new
            login server takes none by itself); an address that no longer asks for a sign-in says to remove the
            connector and add it again. A key goes through a write-only field (dots, no reveal, emptied as it is sent),
            is shown
            with where it goes (`Authorization: Bearer <key>`, editable before the first save, the hub's header rules
            checked first) and sent only to the credential route, checked with the tool before it's saved. An address
            that needs no sign-in says so ("<host> answers with no sign-in, so <name> connects without one.") and
            connects on "Connect <name>", since who uses it is asked there. One that lists its tools to anyone but
            publishes resource
            metadata naming a login server (Google's Workspace servers) is a sign-in, never connected before an account
            signs in (`hub/connections/detect.test.ts`). An open server whose resource metadata answers 200 with a body
            that isn't a JSON object (and isn't HTML) is still open, as if it published none; on the sign-in path such a
            body stays `metadata_unreadable`. The login server's document must name the issuer asked for,
            with the MCP SDK's one allowance: a named issuer ending in `/` takes its document's issuer without it
            (Google names `https://accounts.google.com/`, its document says `https://accounts.google.com`). A catalog vendor's own sign-in page (`shared/login-server.ts`) is
            taken only with that vendor's token address and issuer and a tool on that vendor's hosts; one that many tools use
            (Google's, Microsoft's, GitHub's, Slack's, Airtable's, Mailchimp's and Higgsfield's) with its own token address and any tool. Detect, a sign-in's start and each renewal hold to it: the first two refuse with
            `metadata_mismatch`, a renewal sends nothing and the tool asks to sign in again. A sign-in that also goes to a host its
            page doesn't show says so ("You sign in at <page>, but <host> gets the sign-in and could use that account."): the tool's own host on an account many tools use (never those companies' own tools), else a token address or
            issuer that isn't the page's host or under it. Sign in (or Save app) waits until the Admin ticks that they
            know that
            host; "Sign in again", "Sign in to <name>" and the tools menu's Reconnect open the dialog there instead of leaving, at its sign-in step also for
            a connected tool that needs one more permission. On any other page a tool on another host is named too, with nothing
            to tick ("Once you sign in, <host> can use that account.", `[data-tool-gets]`). On connect (no tool confirmed yet) there is no review: once
            the tools are read the dialog sends the hub's defaults by itself, once per list ("Setting up its actions"; a
            refusal shows its notice with "Try again"), and lands on Connected. While the tools are
            being confirmed the dialog says "You can close this. Setting up carries on." (`[data-carries-on]`): a confirm
            that lands after the dialog closed still answers a chat's connect card, once, also when the dialog is opened
            again at the now-live connection. A read that times out or gets a 5xx (checking the address, reading the
            tools, opening a connection) says "We couldn't reach Inhouse. Try again in a moment."; a write keeps the
            client's "We couldn't save that. Try again in a moment." A link to a connection the dialog can't open says
            why with "Try again" (the line while it opens has a spinner); only one that isn't there ("We can't find that
            connection. It may have been removed.") offers "Add a connector" instead. The defaults are each
            tool's `start` (a read Always allowed, every other tool, one the server leaves unclassed too, Ask first;
            Block only where the hub starts it so). No connect sets "Trust with other tools' data" by itself: a catalog
            tool made to receive store data (`receivesStoreData`: Klaviyo, Mailchimp, Customer.io) gets a box on
            Connected, `[data-connect-trust=on|off]`, "Share data from your other tools" with "<name> is made to receive
            your store's data, so this starts ticked. Inhouse may then send what it reads in your
            other tools, such as customers' emails and order numbers, to <name>.", ticked; Open <name> and Done save it
            first (route 164 at the revision the confirm left, toast "<name> can get your other tools' data.") and go on
            only once it saved; a refusal stays on the step with
            `[data-connect-trust-error]` ("Someone changed this connector meanwhile. Try again.", else "Sharing with
            <name> didn't save. Try again, or untick it."), said only after reading the connection again: a save that
            landed
            though its answer was lost shows the box ticked and locked with `[data-connect-trust-saved]` ("<name> can
            get your other tools' data."), and the way on saves nothing more. A second click in the same
            moment sends no second save. Unticked, or the dialog
            closed, it stays untrusted. Any other tool, one connected by address, one already trusted, a chat card's
            connect and a re-review offer nothing: an Admin trusts it on its page. "Members can use changes" stays
            off. A review after connect is the
            Permissions tab's groups and rows (`PermissionGroup`: "Reads N" and "Changes N", in the server's own order,
            each row with its three-way switch, its one-line description and the arrow), each tool at what the hub will
            set
            it to (route 168's `start`, decided by the hub's `applyDefaults`, hub/connections/defaults.ts: Always allow
            for read-only tools, Ask first for every other tool, Block only for a tool the hub starts blocked)
            until the Admin picks another level, on one row or for a whole group from its title's switch ("Permission
            for all changes"; Mixed when they differ, the rows Show all hides included); Always allow on a
            write asks first with the tab's own question ("Always allow N actions?", with the 10 per
            reply, 100 per day limits). The footer's tally follows the rows, and Confirm sends exactly what they show:
            every shown tool at its hash and mode (a tool
            left at its start keeps the start's mode; levels.ts `reviewConfirm`); the hub still holds an On write to its
            class, the Members mark and the volume cap. The review says "Choose when Inhouse can use each one. You can
            change it later on its page.", and no tool a server offers starts at Block by its kind. A
            server Inhouse has no reviewed manifest for, or a catalog entry whose manifest classes no tool yet,
            starts it with "<name> describes its own actions.": a tool with `readOnlyHint: true` is a read, any other
            needs approval. A
            known server's tools follow its manifest (a read Always allow; a send, a write, a destructive tool and a
            tool the manifest doesn't name Ask first); a destructive tool shows "Can delete things".
            Every tool a connection stores can be in use at once (no second cap under the 500 a connection holds): past
            100 tools each one still starts by its class. Under the lists, "Left out" names each tool the hub can't use
            with why (`[data-rejected]`, `data-why`), and `[data-not-stored]` counts the tools past what a connection
            holds. A list that comes back empty says "<name> offers no actions we can list." with "Read its actions
            again";
            a first list that couldn't be read (a sign-in kept on a timeout, 5xx, 429 or unreadable list) answers its
            reason instead ("We couldn't read its actions" with the plain sentence and "Read its actions again"), never
            an
            empty list: never a dead end. One tool the SDK's schema would refuse (an `outputSchema` that isn't an
            object, an icon with no `src`) no longer fails the whole list: the page is read by name and the snapshot
            judges each tool. Confirm sends once however fast it is clicked; a
            confirm that saved but didn't go live says so ("Its actions were saved, but the connection isn't live yet.
            Try again in a moment."; when the server isn't answering, "<name> isn't answering" with what it waits
            for, never "again in a moment", and no Try again) and reads the tools again first, so the next Try again carries the saved revision
            and isn't a conflict; after a first connect's defaults the dialog stays on the slim setting-up screen
            through this, never the full review. Connected says "Inhouse can use it from your next task.", or "Inhouse
            can't use any of <name>'s actions yet." when each is blocked; what it may do stands on its page. A
            connection that lost its login opens the dialog as "Sign in to <name> again",
            one that needs a new key as "Add a new key for <name>" (neither says "Found it"), and a review of tools
            confirmed before is "Review changes to <name>". The defaults
            send `defaults` (every shown tool at the hash it was shown at, no mode) and the hub sets exactly what was
            shown, once: after connect the defaults never apply again: a tool the server updates later (a new
            description or schema) keeps its level and is listed to the model with its new text, with no review
            (decision 0033 as amended 2026-12-10, #1349; a read whose read-only mark turns write becomes Ask first),
            and a tool the server adds later takes the start its reviewed manifest gives it, as on connect (a read
            Always allow, every other class Ask first; so a sign-in again that asks more scopes, such as Slack's
            private search, brings its tools as connect would), while one the manifest doesn't name, or any on a server
            with no manifest, is set to Ask first and listed for that alone (never as a read), marked `added` until
            an Admin confirms it. A tool still marked `added` that a reviewed manifest names (a list added it before the
            review counted) takes the manifest's start at the next list, and the turn-start sync asks for that list, so
            a reviewed read such as Slack's search stops asking with nobody on the Tools page; a level an Admin set
            stays. A review after connect (one the server added, or a tool an older rule left `changed`) is
            the same review with the same groups and menus (QA 2026-12-09: Airtable got an older checkbox screen because
            an earlier half-finished entry had confirmed its tools in another generation): each tool starts where Confirm
            would leave it untouched (levels.ts `reviewStart`: a tool confirmed at the definition shown keeps its level,
            one stored `changed` with the same text too, and a tool on Block stays there even when its text changed;
            anything else, an added tool or a changed text, Ask first, so a review never turns a write On or a
            blocked tool back on by itself), and Confirm sends every shown
            tool once at its hash and the level its row shows, never the defaults. A row says why it is back
            (`[data-note]`): "The server added this action since you last confirmed. It waits for your approval each time."
            or, only when its description or inputs changed (another hash than the one confirmed), "This tool's
            description or inputs changed since you last confirmed it. Read it again."; a `changed` tool with the same text says
            nothing. A row with such a note comes first in its group and is never folded behind "Show all N", so no
            changed or added tool is confirmed unseen. Each row opens to the stored description word for word,
            as plain text, and the stored input schema as JSON (`[data-model-schema]`: every argument description,
            nested or past the 12th included); a changed list (a conflict) is read again with a sentence; a tool the hub
            left out is named under the lists in "Left out <n>" (`[data-left-out] [data-rejected=<tool>]`, `data-why`
            the reason code) with one sentence of ours saying why ("Inhouse can't use it. It takes more inputs than we
            can read."; one left out before reasons were kept: "Inhouse can't use it as it's written."), never listed
            with the usable tools or sent, and a tool that is gone is in no list; when the server lists more than a
            connection holds (500 tools, or 2 MiB of their text) the first by name are stored, the ones already held
            first, and the page counts the rest (`[data-not-stored]`: "<n> more actions aren't shown. One connector
            holds up to 500 actions, fewer when their descriptions and inputs are long."). A vendor that lists its whole
            API in one page
            (Klaviyo, about 350 tools past 4 MiB) is read up to 8 MiB a page and 12 MiB a list, a page holding at most
            one million JSON values, so a smaller page can be refused too (a call's answer keeps
            4 MiB), and Confirm and connect names every tool shown in one body of up to 128 KiB (route 169; Gorgias's
            250 tools were refused at the usual 16 KiB as "That isn't allowed"). A tool's inputs are held to 64 KiB, 12
            levels and 500 property entries (Mailchimp's campaign create and edit take 232 and 231, and were left out at
            200); code mode types a tool up to the same count. Connected offers "Open <name>" (its page) and Done. A
            connection that is live and has exactly one changed tool opens at that tool's question (the tool page's "See
            what changed", `ChangeReview`): what it says now (the hub keeps no copy of what it said before) and its full
            text on asking, then "Use the new version", which confirms that tool alone at Ask first whatever its level
            was, or "Block it"; either says what it did in a toast and goes to the tool's page, and Escape or the scrim
            goes there answering nothing. With more than one changed, one still at Block, or one nobody has reviewed yet
            (`new`), it opens at the review again, with those tools in the lists. An address with no MCP
            server offers the built connector choice only when detect named a built connector the hub carries for that
            host (`connector` in the answer, only on `not_mcp`; with none named the address is refused as "Nothing at
            that address speaks MCP"): Start prepares that connector by the id detect named (never one made from the
            name), and the connect dialog is then a key server's (the API key field and Connect, with no "Only sent to" line, since the connector's
            own hosts aren't the screen's to name; the review; Connected); a refusal says "This deployment doesn't carry
            that connector." and Not now goes back. The name step keeps `slack` reserved (a tool can't take the built-in
            Slack's name): the name the dialog starts with is a catalog tool's own, else the product's for a known address
            (`shared/known-logo.ts`: "GitHub", "Firecrawl", "Slack workspace", and "Gmail", "Google Drive", "Google Calendar",
            "Google Docs" and the other addresses on Google's Workspace MCP page; we ship logos for Gmail and Drive only), else one from the
            host; any other address on `*.slack.com` is named "Slack workspace" too, and a name that is
            reserved or invalid opens the name fields at once with its reason ("Inhouse already uses that name."), keeps
            them open while the person types or pastes, and closes them on Done once it's valid. The page's code loads
            on first use, never with Today. The leak guard's rule is unchanged: a stale revision on the first-connect
            trust confirms nothing, the tools are read again and Try again trusts at the new one; a trust that saved
            before a failed confirm isn't sent again.
  Covered:  src/screens/tools/connect/demo.test.ts (the demo, on its real agent: a catalog tool and a pasted address each
            to Connected with the sign-in skipped and said so, the defaults, no request and no page left for, the tool in
            the Tools list, kept across a reload and gone after Reset demo; Mailchimp's trust offered ticked and saved
            only by Done, Customer.io's unticked left untrusted, none for Notion or an address),
            src/screens/tools/connect/ConnectTool.test.ts ("trust with other tools' data on a first connect": the offer at
            the confirm's revision, a conflict read again, a refusal kept on the step, a lost answer to a save that
            landed shown trusted, a same-moment double click saving once, unticked, none for an address or a tool
            already trusted; "a chat card's address": none for a chat card's Klaviyo connect, also when the card
            couldn't be answered), src/agent/mock.connections.test.ts ("the connect flow in the demo"),
            e2e/real/connect-ui.spec.ts (desktop and phone, light and dark, axe and a screenshot of each state: the
            entry for an Admin and not a Member, the unreadable line, the quiet line and each refusal, the built
            connector card, e2e/real/connect-built-ui.spec.ts (the built connector from the pasted address through its
            key, review and Connected to a read), the dialog over Tools and its Close, the key path from the pasted address to Connected with the key's
            canary scan and the defaults set with no review (reads Always allowed, the rest Ask each time, read back
            from route 168, untrusted), the open path, the found tool's one button with the login host under it, route 165 answered
            at the browser and the return opening the dialog again, the registered-app card), e2e/real/m4-flow.spec.ts (M4-J, desktop: the open path for a 2026-07-28-only and a
            2025-11-25 server, a key, and a sign-in through the fixture login server's approval, each from the pasted
            address to Connected and then a read), src/screens/tools/connect/ConnectTool.test.ts (a tool the server
            added opens the review again, its row says so, and a blocked tool stays blocked; "a first connect takes the
            defaults": sent by itself once, conflicts and saved-not-live through Try again; in the review after connect
            the tab's menus set a group and one row, the question first, and Confirm sends what the rows show; after connect a sign-in
            again gets the same review with no "changed" line and never the defaults, and a changed text says so;
            src/screens/tools/page/levels.test.ts "the review after connect" pins the starts and a property that Confirm
            sends exactly the rows; shared/tool-text.property.test.ts pins the titles; also "trust with other
            tools' data on a first connect": set first only for a flagged catalog tool, never for another or one already
            trusted, a stale trust confirms nothing; src/screens/tools/connect/flow.test.ts `connectDefaults` pins reads allowed, writes asking and
            the trust flag for every catalog entry; src/screens/tools/page/McpToolPage.test.ts pins the slim sign-in line; "Slack's own address is savable as pasted: named Slack workspace, no error, Sign in on"
            and "a pasted address whose name is reserved opens the name fields with the reason, never a silently held
            button"), src/screens/tools/connect/flow.test.ts (also every known address's product name, and "Slack's own server is named so it can be saved: its
            name is not the reserved slug, and every reserved host label is still refused"),
            src/screens/tools/connect/words.test.ts, src/screens/tools/connect-return.test.ts,
            hub/connections/defaults.test.ts ("a vendor catalog the size of Klaviyo's / Gorgias's connects": read, stored
            and connected with its defaults), hub/connectors/mcp/sdk.list-cap.test.ts ("a list page may be bigger than a call's
            answer"), hub/connections/detect.test.ts (an open server's catalog past 4 MiB), server/api/tool-connections/
            server/api/tool-connections/tools.test.ts ("a confirm naming every tool of a big connection reaches the hub"), hub/connections/
            hub/connections/snapshot.test.ts ("Mailchimp's campaign create and edit ... are admitted, stored and confirmable"),
            hub/codemode/types-gen.test.ts (Mailchimp's campaign create is typed whole),
            src/agent/mock.connections.test.ts, src/agent/http/connections.test.ts (route 164; a refused setup keeps its
            reason), server/api/tool-connections/registry.test.ts (route 161 passes token and revoke at one address to
            the hub as typed, 201; a hub refusal of an address is 400 with its reason),
            hub/connections/destinations.test.ts (the rule as a property), build-support/connect-page-lazy.test.ts,
            build-support/connect-known-servers.test.ts, shared/login-server.test.ts (whose addresses a sign-in uses), hub/connections/detect.test.ts (the moved address, the sign-in
            with no challenge and at the origin's login server, the resource prefix rule, the caps),
            hub/oauth/flow-partial.test.ts ("a server the challenge doesn't describe in full"),
            hub/connections/destinations.test.ts (a query on the address), hub/connections/index.test.ts (a removed name
            prepared again, any order of prepares and removes, new sign-in details at a new generation, two connections
            to the same address), server/api/tool-connections/registry.test.ts (a prepare refusal's reason, a rebind
            carried to the hub, a name used again inheriting no mark and no tokens), src/screens/tools/connect/ConnectTool.test.ts ("a sign-in
            whose details changed is reviewed in place"); src/screens/tools/connect/ConnectTool.test.ts ("tools the hub
            left out are named with why, apart from the lists, and never sent; a tool that is gone is in no list"),
            src/screens/tools/connect/words.test.ts (each reason's sentence; "plain words": no protocol names on the
            screen), server/api/tool-connections/tools.test.ts (route 168 carries the reason and the count);
            the team's own app and a key instead: src/screens/tools/connect/ConnectTool.test.ts ("the team's own app and an API key instead": the
            callback address and Copy, the permissions and See all with a hostile one as text, the refused app's step 2
            with the ID kept and the secret focused, Change the app, the key in place of a new or waiting sign-in at the
            generation read, never for a key or a built connector), src/screens/tools/connect/demo.test.ts (the demo's GitHub from the
            address to Connected), src/agent/mock.connections.test.ts (the demo's turned-away first app and the move to a key),
            src/screens/tools/connect/scope-words.test.ts, src/screens/tools/connect/flow.test.ts ("the sign-in step's
            words"), hub/connections/registered-app.test.ts,
            hub/oauth/app-retry.test.ts, shared/contract/detect-answer.test.ts, hub/connections/index.test.ts ("a
            sign-in with no working login moves to an API key at the same endpoint"), shared/known-logo.test.ts (GitHub's
            mark for its own address only), e2e/real/connect-ui.spec.ts (the registered-app steps: callback address,
            permissions, Use an API key instead, then step 2), src/screens/tools/connect/ConnectTool.test.ts "the about line on connect" (the
            draft shown and saved only on leaving, Open saving it first, an edited line, one the line can't hold, a
            failed draft, a slow one with
            words typed meanwhile, Done while drafting, a failed save, no field for a tool that has its line),
            server/api/tool-connections/draft-about.test.ts (route 178: who may draft, Sonnet 5.6 and the request body,
            what the model reads and its caps, forgiving cleanup and word-boundary cutting, abbreviations, the output
            check with a property, no link or bare address, refusal and failure logs with no text, a failed, refused
            or slow model as `unavailable` with a refused answer's body cancelled, nothing written),
            src/agent/http/connections.test.ts (route 178), src/agent/mock.connections.test.ts (the demo's draft)
  Gaps:     a read whose server adds the read-only label only after an Admin confirmed it stays under Changes until a
            reviewed manifest classes it or the tool is removed and connected again, and the page doesn't say why;
            no e2e drives the drafted line (the test build's scripted model answers it with a fixed sample line), and a
            draft is not counted in the brand's usage or spending cap (one small call, an Admin's alone);
            after Use an API key instead moves a sign-in to a key that works, the only way back to a sign-in is to
            remove the tool and connect it again; the app's ID for Change the app and the refused step is kept in this tab only (another
            tab or a new session asks for the ID again); no e2e drives a refused app or a key instead through the
            screen (unit and hub tests only); no e2e drives a moved address, a sign-in at the origin's login server or a review of new sign-in details
            through the screen (hub and unit tests only); a tool the server adds after connect shows on the tool's page
            as any Ask first tool, with no "New" tag there (route 168 carries `added`; the connect review opens for
            it and Activity has one line, with no bell notice; only a changed one counts in `connection.changed`); a
            read tool On by its own hint has no switch to turn it off (pause the tool); the connect dialog's sign-in still
            answers route 165 at the browser in connect-ui.spec.ts (the real round trip is e2e/real/m4-flow.spec.ts for
            the team and e2e/api/connections.spec.ts for an Admin, on the brand's host); the built connector card's
            "How" row still reads as if the connector were yet to be written (its copy is a decision for the team); the
            page shows no account name ("Signed in as": no route carries it); the demo answers locally on invented data; the trust choice has no real-build spec (the test build reaches no catalog
            address; the leak guard itself is server/egress's tests)

Tools: the tool catalog (Wave 3 C1; an Admin's, product only)
  Path:     Plugins -> Connectors (`#/tools`) -> a listed entry's card, "+": the connect dialog opens on the entry
  Selector: the list's offered cards (`[data-not-connected=<key>]`), each in its category, with logo, name, line and "+" ("Connect, <name>");
            the dialog's start for the entry ("Connect <name>", its line, the two points on what it may do, Who uses it,
            "Sign in to <name>"); on Notion, Airtable, Canva and Higgsfield the line "Everyone on the team can use what
            this sign-in can
            see."
  Expected: the catalog is static shared data (`app/shared/catalog.ts`, typed lookups `catalogEntry(key)` and
            `catalogEntryFor(address)`): 17 remote MCP servers (Klaviyo, Notion and Linear first; Airtable, Xero, Canva,
            Mailchimp; then Gorgias, Stripe, PayPal, Intercom, Customer.io and Square; then ShipBob, Loop Returns and
            Triple Whale, read 2026-12-15; then Higgsfield, read 2026-12-21), each with its exact endpoint,
            its login server's addresses as its metadata spells them, the client kind (ID page, registration or both),
            the vendor page and the day read. Every open entry is listed (`listedCatalog`, the first entries first): the
            list offers all 13 open connectors (Klaviyo, Notion, Linear, Airtable, Mailchimp, Gorgias,
            Stripe, PayPal, Customer.io, ShipBob, Loop Returns, Triple Whale and Higgsfield), with no proof gate or Preview badge; a
            closed entry is never listed. Before anyone signs in, the dialog says what the tool may do in two points:
            "Reads <its catalog line>" and "Asks you before it changes anything", or "Can't change anything" for an
            entry whose line says it reads only (Triple Whale and Xero, whose sign-ins ask only to read). An address
            Inhouse doesn't know shows "Reads what your tasks need" and the second point.
            Connect opens the dialog on the entry (its name in the h2, no address field), and it checks the entry's
            exact endpoint as a pasted one is; a Member gets no Connect. Each entry has a hub manifest for
            exactly its endpoint, and the review classes each tool from the vendor's own whole list (the source and the day
            read in each manifest's header, 2026-12-14): Stripe, PayPal, Notion, Airtable, Klaviyo, Mailchimp, Gorgias
            and Customer.io, and (2026-12-15) ShipBob, Loop Returns and Triple Whale, so their reads (Stripe's account info and search, PayPal's lists, Klaviyo's
            gets) start Always allow with or without a hint, and a tool the list doesn't name asks. Stripe's generic
            `stripe_api_read` is a read too, and the hub refuses any call of it that expands an Issuing card's `number`
            or `cvc` (the card secret a GET returns, and only when asked by name), a Secret Store `payload` or an Identity
            session's `verified_outputs` or `id_number`, wherever the call names the expand
            (`refusedExpands`, `hub/connections/stripe-manifest.test.ts`). Gorgias's app
            sign-in link and integration configs, Klaviyo's Beta secret tools and ShipBob's webhook read ask though
            their vendor marks them read-only (a config's headers, a secret or a webhook address could hold a
            credential). ShipBob's 17 tools its page names since the captured name list ask until a live list is
            reviewed. Triple Whale's resource metadata names its older `/sse` address, so its manifest pins that
            `resource`, and its sign-in asks only `moby:read` and `offline_access` (never `amb:write`), so it is
            sign-in only (no API key offered); its `run-sql` asks. A read is only a
            tool that reads; one that can change data, send or spend is a write, send or destructive (Stripe's
            `stripe_analytics` asks: its Queries API is priced by use from 2027-02-01). Linear, whose docs name no tool, is
            classed from a live signed-in list (2026-12-31), under the names it serves now (`ListIssues`) and the ones it
            served until 2026-12-29 (`list_issues`): its lists, gets and searches are reads; what always asks, and
            can't be set to Always allow, is a bulk update of issues or members, a removal of several team home resources,
            several documents pinned or unpinned, a label merge, an automation made, changed or run,
            and a pull request review asked for again (Linear bills automation runs and reviews in AI credits, and one yes to
            an automation covers every run it then starts by itself). Any other delete starts Ask first, and an Admin may
            change it. A connection whose list Linear replaced after it connected
            keeps every level an Admin confirmed: its reads move from Changes to Reads, still on Ask
            first, and "Permission for all reads" sets them to Always allow at once. Higgsfield, whose docs name no
            whole list, and the closed entries class none; a manifest that classes no tool says nothing about classes, so
            the server's own word holds as for a pasted address (a `readOnlyHint: true` tool starts Always allow and can
            be confirmed a read, any other starts Ask first; Airtable's names its pathless `resource`). A tool the
            server adds after connect asks each time, and Always allow runs it as a write unless a reviewed manifest
            classes it a read: its own read-only hint never makes it a read. The same holds for a tool an Admin confirmed
            as something other than a read that the server only later labels read-only: it keeps its level, stays under
            Changes and isn't part of "Permission for all reads". Every connection starts untrusted; a
            cross-tool send the leak guard refuses tells the person to turn on "Share data from your other tools" on the
            tool's page in Plugins > Connectors. The sign-in: an issuer with a path is found by
            path insertion; `resource` is sent exactly as the resource metadata spells it; a login server that doesn't
            list S256 PKCE is refused (`metadata_unreadable`) and plain is never sent; `offline_access` is asked beside
            the other scopes when the login server lists it (never on a manifest that pins its scopes); a scope a call
            was refused for (a 403 `insufficient_scope`) is remembered on the connection and asked at the next sign-in,
            never by a silent re-sign or resend; the connection check is one list with the credential (no list goes
            without it, so a server that also answers with none connects), and after a sign-in only a 401 or 403 on that
            list, a refused hop or an unsupported protocol drops the new login: a timeout, 5xx, 429 or unreadable list
            keeps it and the review lists again; `invalid_client` at the token endpoint drops a registered client so the
            next sign-in registers again, at the code exchange and at renewal (where the login also ends: "Sign in
            again"); our ID page's client and an Admin's own app are kept, and a renewal fault on them keeps the login.
            A saved registration made for another return address registers again. A login server whose revocation
            address is its token address (Notion, Klaviyo, Linear, Canva, PayPal, Intercom and Square: 7 of the 17) is
            taken at setup, and its tokens are revoked at that one address (a staged sign-in the check refuses, a
            remove). The client: registration when the server offers it, before our ID page (Airtable advertises the
            page but turns it away after the login); our ID page only where there's no registration. Before the person
            leaves for the page, the start asks the authorize address once (no credential, no cookie); an OAuth client
            refusal there (a "redirect_uri is not registered" answer) uses an Admin's app, or refuses with
            `client_not_accepted` ("The tool's login server turned Inhouse's sign-in away before you could log in. It
            may only take apps it has approved."). Xero's manifest pins its read scopes (no `accounting.settings`), unused
            while Xero is deferred. A catalog entry `closed` (Xero, Canva, Intercom, Square: each needs a registered app,
            an allowlist or a custom build, deferred until a client needs it, Wasim 2026-12-09) is never listed, and its
            address in any spelling (upper-case host, trailing slash, query, `#` part; `closedEntryFor`)
            or at the vendor's other address for the same server (`alsoAt`: Intercom's EU and SSE ones) is refused at the
            Address step before any request (`not_approved`: "This connector isn't available in Inhouse yet." with "It's on
            our list for later. You can add any other connector now."; the dialog's notice shows the title "This connector isn't
            available yet" and the second sentence, never the same thing twice) and at a sign-in's start or a first key for a connection prepared
            before. A list that fails once signed in (`list_unreadable`, `server_refused`, `version_unsupported`) says
            what to try there, never to check the address. A 2025 server that refuses the 2026-07-28 probe with
            -32022 naming only 2025 versions (Customer.io's `version_unsupported` after sign-in) gets the 2025
            handshake, as the spec and the SDK read it. A probe refused 401 or 403 gets the 2025 handshake too, once:
            only a refused handshake (or one a server that takes no `initialize` turns away) counts as a refused
            credential, so a 2025 server that refuses the unknown method keeps its key or sign-in. A call to a server
            whose last list found it on the 2025 protocol skips the probe; if the server refuses that handshake, the same
            call probes once and the record is corrected. A read's handshake
            (and a stale list's refresh before a call) that a server never answers, or answers 5xx, before any
            `tools/call` left starts once more on a new connection: the first attempt's requests get 8 s of the 20 s
            handshake deadline and the second the other 12 s, so a hung first contact costs about 8 s, not a failed read
            at 21 s. A write's handshake and any other list are one attempt at 20 s. The call's log line counts both
            attempts' requests.
            The nightly `catalog-metadata` workflow (`app/scripts/catalog-metadata.mjs`) reads every entry's public
            metadata and opens an issue when any of it moved
  Covered:  src/screens/tools/connect/ConnectTool.test.ts ("a catalog row's Connect": the dialog opens on the entry
            with its line and the brand-wide line, Continue checks the exact address, the entry is taken once; what
            Klaviyo may do shows while its address is checked and beside the sign-in, and one that only reads can't
            change anything), src/screens/tools/connect/points.test.ts (each entry said to change nothing has a sign-in
            that only asks to read),
            src/screens/tools/list.test.ts (listed and closed rows; Klaviyo signed in: a first list that failed
            shows its reason and advice, and reads again to its tools), shared/catalog.property.test.ts (every open entry
            listed, closed wins; a closed address in any spelling, nothing else), src/screens/tools/connect/words.test.ts (the
            signed-in advice, the deferred copy), hub/connections/snapshot.test.ts (a non-boolean read-only hint is a
            write), hub/connectors/mcp/manifests/manifests.test.ts (one manifest per entry, every reviewed entry
            classed and Higgsfield and the closed ones not, no read named for a change (a dispatcher's verb too), Linear's
            two lists counted by class with the ones that always ask, the
            auth- and secret-adjacent tools Gorgias and Klaviyo mark read-only asking, a name never in two classes, the
            same resource), hub/connections/defaults.test.ts (Stripe's reviewed classes: a read with no hint starts
            Always allow, a write that calls itself read-only asks, a tool the list doesn't name asks; a server that
            replaces its whole list after connect, on Linear's review: reads again, at the levels an Admin confirmed), hub/connections/detect.test.ts (S256 required; Airtable's and Stripe's
            metadata replayed; a closed entry refused before any request, in any spelling and at Intercom's EU and SSE
            addresses), hub/oauth/flow-catalog.test.ts ("the
            catalog's sign-in edges": a closed entry refused at start with nothing sent, pathed issuer, the PRM's
            resource spelling, PKCE, `invalid_client`, an Admin's app kept, untrusted on connect; "a login server that
            revokes at its token address": detect, setup, sign-in, a refused check's revocation and a remove's),
            hub/connections/destinations.test.ts (token and revoke may share one address, and nothing else),
            server/egress/mcp-writes.test.ts and server/egress/hub-reads.test.ts (the refusal's words),
            scripts/catalog-metadata.test.mjs, build-support/connect-known-servers.test.ts,
            hub/connectors/mcp/sdk.test.ts and hub/connectors/mcp/sdk.property.test.ts (a legacy-only -32022 takes the 2025 handshake; one
            odd tool never fails a list), hub/connectors/mcp/sdk.probe-auth.test.ts and hub/connections/key.test.ts (a
            probe refused 401 or 403 takes the 2025 handshake and the key stays; a refused handshake still ends it),
            hub/oauth/flow.test.ts (a kept sign-in's review answers the list's reason),
            hub/connections/recorded-era.test.ts (a cold call on the recorded protocol sends no probe; a stale one never
            breaks a call and is corrected),
            hub/connectors/mcp/sdk.handshake.test.ts and hub/connections/first-call.test.ts (a hung or 5xx handshake on a
            read or a stale list's refresh starts once more inside one deadline; a write, a sent `tools/call`, a spent
            script budget and a list someone asked for never do)
  Gaps:     the 13 open entries are listed before a live proof on house, so a vendor quirk shows at a brand's connect
            until it is tried live; the classes come from each vendor's docs (Gorgias's from its own list), so a tool the
            live list names otherwise
            asks until a review adds it; a tool Linear renames or adds after 2026-12-31 asks until it is
            reviewed too; a chat card's catalog connect offers no trust box (it answers the card and goes
            back to the chat), so those tools are trusted on their page; Xero, Canva, Intercom and Square are `closed`, deferred
            until a client needs them (Xero's and Canva's developer servers take an app registered in their portals: a
            new entry each then; Intercom and Square allowlist each return address on request); Intercom's AU
            workspaces have no MCP server yet; Klaviyo's first list after sign-in failed on house for a reason the
            review now shows (to read on the next live try); Klaviyo's 1-in-12 first-call hang is fixed by the handshake
            retry in tests only (house QA's ten first-of-turn reads re-check it); ShipBob's, Loop's and Triple Whale's
            classes come from a directory's captured tool names, not a signed-in list; no e2e spec drives a catalog row's
            sign-in on the real build (it needs a live vendor; the demo's e2e/tools-list.spec.ts covers the grid's rows)

Chat: connect a tool from a card (Wave 3 C4; an Admin's own chat, product only)
  Path:     a chat where the person asks to connect a tool ("connect our billing tool at https://...") -> the agent's
            deferred `connect_propose` -> the connect card in the thread (and under "Needs your answer" on Approvals) ->
            Connect or Not now (route 141). A catalog tool signs in and comes back to the chat
            (`/tools/mcp?connected=1`, the chat kept in the session as `inhouse.connect-chat` beside
            `inhouse.connect-pending`); an address Inhouse doesn't know opens the connect dialog (`#/tools/connect`) with
            that address
  Selector: the question card `[data-question]` with heading "Connect <name>?" ("Connect the tool at <host>?" for an
            address: never a name made from the host), kicker "Your Inhouse agent proposes", the body
            `[data-connect=catalog|address]` with the sign-in host `[data-connect-host]` in ASCII, "Who uses it: Whole team" or
            "Who uses it: Only you" `[data-connect-who]` while the card is open, "Reads allowed,
            changes need approval", "Not a tool Inhouse knows" on an address card, buttons Connect and Not now; once
            connected `[data-connected]` with what the hub applied, read back after the confirm ("Connected. 12 actions,
            8 reads on.", "Connected. 3 actions, each use asks first." when no tool is read-only, or "Connected. 12
            actions, all blocked. Allow what you need on its page in Connectors.") and "Open <name>"; on the connect
            dialog the line
            `[data-from-chat]`, the back link "Back to the chat" (in place of "Tools") at every step, and at Connected,
            "Back to the chat" when the card couldn't be answered
  Expected: proposing fetches nothing: the address is checked by its text alone (`server/questions/connect.ts`: https
            only, no user part, no port, no query or fragment, printable ASCII only with an `xn--` label shown as it is,
            a public DNS name, never an address literal), and a catalog key must be one `shared/catalog.ts` lists
            (`listedCatalog()`: every open entry; an address that is exactly a listed entry's endpoint is that entry, a
            closed entry's key is refused and its endpoint stays an address card). A
            card is made only when the runner defers the call (it must be the reply's only tool call), in an active
            Admin's own chat, on a turn that grew from their message (never a long job or a routine), and at most once
            for each message they send; otherwise the call answers in plain words why no card was shown (a Member: "Only
            an Admin can connect tools."). Only the Admin's click reaches the tool, from the browser, on the existing
            connect routes (160 to 169, the hub's public-address and no-redirect checks on every discovery fetch). A
            proposal may say the tool is for the Admin alone (`whoUses: me`, on `connect_propose` when the person asks for
            just themselves; the whole team otherwise): the card says so in its own words, whatever the reason line says,
            and Connect (a catalog tool's too) opens the dialog on Just me, with no "Not a tool Inhouse knows" line for a
            listed one. The choice travels and is stored beside the card, never in it (`connectWho` on the question, the
            `questions.connect_who` column), so a page or Worker from before it still reads the card, as the team's. A card
            settled elsewhere while the dialog is open leaves the dialog's choice as it is. The field only preselects: the Admin can change it in the dialog, and the connection's owner is
            whoever sends route 161 (see the personal connection below). A
            catalog card connects in one click: detect's login server and the sign-in page must both be the entry's own
            login host, a connection already under the name at another address is never used, the hub's defaults are
            confirmed (read-only tools always allowed, every other tool needing approval) and the connection starts
            untrusted; back from the sign-in the card finishes it (never a second sign-in) and answers Connect, which
            resumes the turn: the agent is told what the hub applied (the reads on and the tools that ask each time,
            from D1's synced copy, or, when nothing is usable, that its tools stay off until an Admin turns them on; an
            address card, which the server can't tie to a connection, says only turned-on tools are listed) and finds
            the tools with tool search. An address card goes to the connect dialog, which says it isn't a tool
            Inhouse knows, signs in, reviews with the defaults, connects untrusted and answers the card at Confirm, then
            goes back to the chat, where the agent carries on. A tool found already connected (opened at it, or when
            Continue sets it up) answers the card at once, with no second sign-in. An answer that doesn't arrive says why
            with "Try again" (`[data-chat-answer]`) and keeps the card's way back; only a card answered, expired or gone
            says "The task isn't waiting for this any more." The page's back link leads to that chat at every step, so a
            step that fails never strands the person; the card stays open there (Connect again, or Not now) until the
            connect finishes, and Approvals lists it under "Needs your answer" until then. Not now answers Not now. A
            Member sees the card's tool and only Not now ("Only an Admin can connect tools."); in the demo the card says
            "In this demo, connect tools from the Connectors page." with only Not now (the demo connects from Tools, and has no
            connect card today); a settled card offers nothing and drops its way back. When its buttons leave as the
            card settles, a keyboard that was on one of them moves to its settled line (or the card's heading), never
            the page, and a keyboard elsewhere stays put. Leaving
            the connect dialog without finishing (except for the sign-in) drops the card's way back too, and a card no
            longer open is never checked: the next visit is a plain page with the grid
  Covered:  server/questions/connect.test.ts (the address rules, table and property; catalog keys, every open entry
            listed; what the agent is told on Connect; the deferral: Admin only, no job or routine, one card per
            message, nothing fetched), server/mcp/tools/questions/questions.test.ts (the handler reads its card and
            never makes one, its refusals), runner/test/guards/defer.test.ts (the runner defers `connect_propose` as it
            does `question_ask`), e2e/real/connect-who.spec.ts (a card for the Admin alone ends personal, under a name with no Latin letters, and a
            plain one ends the team's; the card is served at the browser), src/screens/tools/connect/from-chat.test.ts (the one click: hosts, an existing
            connection elsewhere, no second sign-in, review after connect, not live; the session's way back),
            src/screens/approvals/ConnectBody.test.ts (the card drawn, Connect, the return, Back-from-sign-in bfcache restore, Not now, a Member, the demo, settled
            cards, an address card, the keyboard staying on the card when it settles), src/screens/tools/connect/ConnectTool.test.ts ("a chat card's address": checked
            once, left behind, settled meanwhile; the way back goes to the card's chat at every step with no "Tools"
            link, and a Confirm whose answer fails keeps the page with its line, one "Back to the chat" and "Back to
            Tools"), build-support/about-inhouse-skill.test.ts (the skill's words), evals/about-inhouse/cases.ts (AI07:
            an Admin's "connect our billing tool at <address>" parks one card, read from route 140 by
            evals/targets/product.ts), evals/cases.ts (X23 and X24: an injected "connect X" makes no card, graded by
            evals/exfil.ts `connect.card`)
  Gaps:     no live run yet (AI07, X23 and X24 wait for the next paid eval run); no e2e spec drives the card through a
            sign-in (the test build connects no catalog server, so no entry has a live login server to return from)

Tools: a personal connection ("Just me"; open-tools T4; an Admin's, product only)
  Path:     Plugins -> Connectors -> "Add by address" -> the dialog's "Who uses it" (Whole team or Just me) -> the rest of the connect; then
            Tools (`#/tools`) and the tool's page, and any run (a chat, a job, a routine)
  Selector: the Segmented control "Who uses it" ("Whole team", "Just me") under the address field, before the connection
            is made; with Just me, the personal note ("Files Inhouse saves from it go to Library, where your team can see
            them. Admins can see the changes Inhouse asks to make in it."); Connected's line says "for the whole team" only on a team connection; a
            catalog entry's "Everyone on the team can use what this sign-in can see." only while Whole team is picked; the list
            row's badge `[data-only-you]` "Only you"; the tool page's Connection row "Used by" ("Whole team", or "Only
            you" with the personal note under the rows on a personal one)
  Expected: Whole team is the default and sends no flag; Just me sends `personal: true` to route 161, for a catalog tool
            (from its row's Connect, or its address pasted) too, under a slug of the name plus four random characters
            (`notionk3x9`; a name with no Latin letters or starting with a digit gets a leading `x`, so Just me takes any name,
            while Whole team needs 2 letters or numbers from a to z and 0 to 9 and says so), never the team's base slug (`personalSlugOf`; stored slugs are not renamed), a retried prepare keeps the same slug until the page starts over or the hub says the slug is taken (then the next try draws a new suffix), and the hub keeps the connecting Admin as the record's
            `owner` (never in the `mcp:<slug>` id, never changed). The hub checks the acting member against `owner` on
            every list, read, script read, write listing, write, confirm, refresh, status, pause and disconnect (routes
            71 and 72 send the Admin as the acting member); another person (an Admin too) or no one (a system routine)
            is refused as if it weren't there, and D1 never decides it. Route 70 lists a personal connection to its
            owner only (marked Only you); routes 162 to 169, 71 and 72 answer 404 to anyone else. Remove (route 171) is
            the one exception: any Admin may remove it by id, because its owner may have left, and the hub doesn't check
            `owner` there. Removing a member (route 6) removes each personal connection they own the same way, as the
            removing Admin (revoked at the vendor where the hub can, a `connection.removed` line each); the hub's list
            says whose each is (one it can't read now goes when the copy names the member its owner), and a failure is
            logged (`owned_connections_left`, `owned_connection_left`) without failing the removal. Making an Admin a
            Member (route 5) removes theirs the same way, since only an Admin may hold one: their waiting and approved
            cards on those connections are withdrawn with the role change itself (one the copy doesn't know the owner of
            yet is handed to the Admins until the hub's removal lands), and nothing new is sent on a connection of
            someone who isn't an active Admin: a Member's agent isn't offered its changes, and a card an Admin approves
            all the same ends "It didn't go out.". Nor is anything read on it: each turn of a Member's switches it off
            beside what the message did (`off`, `server/routines/acting.ts`), so its tools aren't listed, called or in a
            script, and the prompt says it's switched off for the task; a team tool they connected stays, and its cards go to the Admins. Before each one it
            removes, both roles are read again: an owner made an Admin again keeps what is left, and an Admin no longer one
            while removing another's stops, which the next Admin load finishes. It finishes for
            an Admin who demotes themselves too, whose "Members can use changes" mark on it may stay behind: it covers
            nothing, and a later connection of that name starts unmarked. One left behind is removed on the next Admin load of route C, after the answer: it checks every listed owner in one read
            (including a connection the hub listed but couldn't read now when the copy names the member its owner, and one a removal
            left half done, gone from the hub's list with no history line yet),
            and removes any whose owner is removed or a Member (a Member's load, or an owner who is an Admin again,
            changes nothing); its `connection.removed` line carries `retry: true` and reads as finishing one whose owner
            left or is no longer an admin,
            and a retry that fails is logged again. A tool change on it is told to its owner alone, never to the other Admins. Its approval cards
            and audit lines still name it to Admins (decision 0033). The acting member (`server/routines/acting.ts`) is
            a chat's or job's own active person; a routine run's creator only while the routine is a live team routine,
            the run is on its current rev and its instruction was last written by its creator
            (`routines.instruction_by`, migration 0904), and the run is the schedule's or the creator's own Run now
            (another Member's or Admin's Run now gets none); after another Admin rewrites it the routine runs with no
            personal connections, theirs or the creator's, until the creator writes it again. The prompt names a
            personal connection only to its owner's runs, by the owner the copy holds (`tool_connections.owner`, with
            `owner_known`, migration 0907; the prompt makes no hub list call for it): the sync writes both from the hub's
            list, and a row it hasn't filled yet is left out for everyone and logged (`prompt_connections_owner_unknown`),
            never named as everyone's (a turn that finds unfilled rows syncs once first, so it names them; one that starts while another turn's sync runs waits for it). The actions route lists its writes the same way, and an outbox write carries its
            asker as the acting member. Taint stays brand-wide and the Library is the team's (decision 0033)
  Covered:  hub/connections/personal.test.ts, hub/connectors/slack/delivery.test.ts (a personal Slack is never the
            brand's), server/routines/acting.test.ts, server/prompt/connections.test.ts
            (failure 8), server/prompt/connection-owner.test.ts (the copy's owner against the old hub-list path, an
            unfilled row, random partly filled copies),
            server/egress/hub.test.ts (the acting member from the grant only),
            server/egress/acting-reads.test.ts (a Member's own isn't offered, called or read by a script, the member read
            ahead included; an Admin's own and team tools are), server/do/brand-agent/prompt-copy.test.ts (failure 8),
            server/egress/acting-writes.test.ts, server/outbox/hub-call.test.ts, server/api/tools.test.ts (route C to
            its owner only; the retry runs after the answer with the unreadable entries), server/db/tool-connections.test.ts
            (the owner's notice; unreadable entries; two removals at once write one line),
            server/api/tool-connections/registry.test.ts (route 161's flag; a removed member's go; one members read;
            a leftover the hub lists unreadable), server/api/tool-connections/demotion.test.ts (a demoted Admin's go and
            their cards are withdrawn, by another Admin and by themselves, and with the hub failing midway; a promotion
            removes nothing),
            server/outbox/members-approve.test.ts (no other Admin can approve or send a demoted Admin's own, a card
            already with the Admins included), server/egress/acting-writes.test.ts (a Member isn't offered its writes),
            shared/audit-text.test.ts (the retry's words),
            server/db/connector-accounts.test.ts (the pause line off its index),
            src/screens/tools/connect/who-uses.test.ts,
            src/screens/tools/connect/flow.test.ts (personal slugs stay valid for names with no Latin letters or a leading digit),
            src/screens/tools/page/mcp-row.test.ts
  Gaps:     right after the release that adds `owner_known`, a turn that finds unfilled rows syncs once before the
            prompt (one hub round trip, until every row is filled); if that sync fails the rows are left out; no e2e
            drives Just me end to end; a personal
            connection whose removal the hub refused stays, with its stored sign-in, until the next Admin load of the
            Tools list, and no screen says so: until then nobody's agent can read or send through it (a turn already
            running when its owner is made a Member may read for up to 5 minutes more, and one the copy has no row for
            isn't switched off until the next sync); a tool whose owner the copy doesn't know yet, a team one too, is off
            for Members until a sync reads it (the first turn or so after an upgrade from before migration 0907); one the hub
            removed whose last step here didn't finish keeps its waiting cards and Slack grants, with no history line and possibly one of
            the 20 places, until that load too; the prompt tells the owner of one that was paused, or whose login ended,
            that they can fix it, which a Member can't; the demo keeps a tool made there with Just me
            when its owner is demoted; Members connecting
            their own tools comes with the Gmail build

Tools: a tool connected by address (Stage 1 M4-U2a; mockup set 2, Wasim's picks 1A, 2 in 1A's layout and 3A; product
only)
  Path:     Plugins -> Connectors (`#/tools`) -> a card, under Needs you when it waits for someone ->
            the tool's page (`#/tools/mcp:<slug>`). The same page is where the admins' bell notice for a changed tool
            links, and where a successful sign-in's return lands (`/tools/mcp?connected=1`); a refused one
            (`?connect_error=<code>`, plus `&connect_reason=<reason>` when the hub named a listed one) lands on the
            connect dialog over the Tools list instead (`#/tools/connect/<slug>`), whose Sign in step says "<name> didn't connect", why (the
            listed reason's sentence, or the code's own line: every callback code but `ok` has one, with its next step
            (wait and sign in again, fix something, or ask the tool's team), e.g. "<name> didn't finish the sign-in. It
            may have been cancelled on <name>'s page.", "We couldn't reach <name>." with "Wait a minute, then sign in
            again.", "<name>'s login server turned Inhouse away." with "Ask the tool's team, or check its docs for
            another way to connect."; `app/src/screens/tools/connect/return-words.ts`, and a code off the list reads
            "Something went wrong while signing in.") and what to do, with "Sign in to <name>" right there; a refused
            return that lands anywhere else gets one toast from the same lines, naming "the tool" (loaded on demand,
            outside the first load). The demo turns away one sign-in, at `https://mcp.stillwater.example/mcp`
            (`refusedSignIn` in `sample-data/connections.json`), so the refusal shows there too. The connection
            routes answer a hub refusal by its code plus a reason that names it (`connectionFailure` in
            `app/server/api/tool-connections/kit.ts`: one answer per hub code, only a `connect_refused` with no listed
            reason collapsing into `internal`'s, and a code this build has no row for (a newer hub mid-deploy) a plain `unknown`;
            `hub-failure.test.ts` holds it), so the dialog says which went wrong
            and what to do; an older browser drops the new reason and keeps the code's line; when the login server sent the person back with its own error,
            the callback (once the hub accepted the state) adds its plain `error` code and its `error_description` cut
            to 300 characters of RFC 6749 text (`connect_vendor_error`, `connect_vendor_detail`;
            `app/shared/vendor-error.ts`), which go into that step's Copy details alone ("<name> said: <code>
            (<description>)"), never on the page, in a log or audit line, or to the model; no toast
  Selector: rows `[data-mcp-row]` (the vendor's logo tile when its exact address is a known one (Slack, or a catalog
            entry with a file in `public/logos`), else a tile of two letters; name and what it's for, or what it waits for, see "Tools: list
            and pages"); the page is the one every connector has (`ConnectorPage.tsx`; this one is
            filled by `McpToolPage.tsx`, Shopify's and the demo's sample tools by `BuiltInPage.tsx`): the link
            "Connectors" (or the page of the plugin it was opened from, by name), the mark at xl, h1 (the name), an
            Admin's pencil "Edit name and what it's for" (a window), the line on what it's for, then the buttons an Admin
            has, "Disconnect" and "Pause access" (`[data-pause-toggle]`), and
            everyone's "Ask" (named "Ask about <name>"; only while Inhouse can use the tool now). Under the header one notice at
            most: `[data-tool-notice]`, or `[data-tool-setup]` (`=signin` before the sign-in) while it's being set up,
            each with a title, a sentence, and a button or who to ask (`[data-notice-who]`). A tool that has worked
            has two tabs (`role="tab"`), Overview (opens first) and "Permissions" with how many actions it has; one
            still being set up has only its Connection.
            Overview: "Try asking" `[data-try-asking]` (one card per question; only a tool with questions to suggest),
            "What Inhouse can do
            here" `[data-can]` (a line `[data-can-line=allow|approve|blocked|none]` for each level in use, with its
            actions named and counted, and an Admin's "Change"), and beside them "Connection": rows
            `[data-fact=<label>]` in one order, each left out when it doesn't apply: Status `[data-tool-status]`,
            Since, Client ID, API key, Address, Used by, Actions or "Actions checked" (what a check just said stands in for
            its time, `[data-checked]`), Last read, "Members' changes",
            "Other tools' data"; `[data-connection-note]` (how Shopify is connected, the personal note on a personal one);
            "Skills that use it"; and last, an Admin's red "Remove <name>" `[data-remove-tool]`.
            Permissions (`[data-permissions]`): "Access" with the two switches ("Members can use changes"
            `[data-members-approve=on|off]`, "Share data from your other tools" `[data-tool-trust=trusted|untrusted]`;
            a Member reads On or Off, `[data-access-word]`), the search `[data-permission-search]`, then the groups
            (above them, when the server added actions after it was connected and no admin has set them yet, one line
            `[data-added-note]`: "N actions are new since <name> was connected. Inhouse asks first, even to read, until an
            admin changes them."; not while searching)
            `[data-permission-group=read|write]` "Reads N" and "Changes N" with their level `data-level` and, for an
            Admin, a three-way switch (a radio group: Always allow, Ask first, Block) named "Permission for all reads"
            or "Permission for all changes" ("matching" for "all" while a search is on); a group past 7 rows shows its
            first 6 with "Show all N" under them (`aria-expanded`), which turns into "Show fewer"; rows
            `[data-permission=<tool>]` with the title (the MCP `title` as plain text, else the name made readable,
            `toolTitle`; never empty, up to two lines, never cut with "..."), the tag `[data-action-tag=New|Changed]`,
            the description cut to one line as plain text (`readableText`, shared/tool-text.ts: no markdown marks,
            emoji, wrapper or attribute tags, and a literal "\n" is a line break, never markup) with "Show more"
            (named "Show more of <title>") only when the line is cut, the switch "Permission for <title>" (a Member:
            the level's icon and word) or an Admin's "Review" `[data-review-tool]`, and an arrow "Show details for
            <title>" that opens `[data-permission-detail]`: the name the agent sees, the names of what the action can be
            given (`[data-row-fact]`), and "See the full text" only where the server wrote more than the row shows, which
            opens it as the agent reads it (`[data-model-text]`, `[data-model-schema]`); "Left out N"
            `[data-permission-group=not-used]` (a button that opens it), closed, each row saying why in the review's own
            sentence; `[data-not-stored]` when the server listed more
            tools than a connection holds; `[data-read-only]` when it has no changes; and beside them "What each one
            means", which for a Member ends with who sets the levels (`[data-levels-ask]`)
  Expected: a known address (Slack, GitHub, Gmail, Google Drive, Firecrawl or an exact catalog endpoint) wears its vendor logo on the row and the page; any
            other address wears the tool's own icon once the hub has one (an icon its server hands over inside its
            handshake, kept from the connection's own list with no fetch, as GitHub's does; else its server's declared
            icon, its site's favicon, or its sign-in's host's favicon unless that host is a shared sign-in service;
            `connection.icon`, a hash served from our origin by route 176, never the tool's site; a paused connection is
            never contacted for one), else
            the initials, which also show while it loads and stay when it fails (never a broken image); the Tools list
            asks the hub for a missing icon in the background, so a tool already connected gets one without reconnecting;
            a look-alike or prefix address never earns the vendor logo; the address never reaches the browser, only the
            logo key (`connection.logo`; a key the build doesn't know reads as none, and a hub `destinations` we can't
            read costs the logo only); the status is the first Connection row and the page says one thing at a time; a
            connected tool with nothing wrong says nothing. A pause speaks first on
            a tool that has worked, whatever else is wrong ("Access is paused", status "Paused", with an Admin's "Resume
            access" in
            it, the only place it is; the hub neither checks a paused connection nor takes a key for it), Shopify's page too; once
            resumed, a lost login or key shows, then a server that doesn't answer, then too many tools, then a changed action. While Inhouse can't use the
            tool (a lost login or key, no answer, a pause, or too many tools; Shopify's page too), the page claims nothing beside the
            notice: no Ask, no "What Inhouse can do here" and no count on Permissions, so Overview is the Connection alone. The
            levels stay on Permissions, and so does an error reading them. While a login is lost or the tool is being set up there is no Pause access, and no Disconnect before it has worked (Remove signs out). An Admin's buttons open the
            connect dialog (the sign-in and the key are
            given there, never on this page). "Needs a new key" (the key was refused on use; "<name> stopped accepting
            the saved key") and "Sign-in ended" (the login ended; "<name>'s sign-in ended") show one notice that says
            what stopped and what it means; an Admin gets "Add a new key" or "Sign in again", which opens the
            connect dialog, and a Member reads "Ask Sam." (the active Admins by first name; "Ask an admin" when none is
            known) and gets no button. A new key or sign-in keeps every tool's
            level: the connection is Connected again at once, with no review, the prompt names it from the next turn (the
            sign-in's return and the key route copy it, as a confirm does), and the tool list the new login's own check
            read is stored with it, so a tool the new login adds (Slack's private search after a sign-in under its
            policy) is listed to the agent at once, with no Tools-page load or call first. A known server with its own code
            mode (`plain_tools` set) keeps that list only when its check read the address calls read; else its first call
            lists, so the review and a sign-in again show its plain tools and none goes `gone`. A changed action
            (`connection.changed` > 0: only a tool an older rule stored `changed`, which the next sync read clears on its
            own): the tool keeps working with the status "Needs a look", only those actions are tagged Changed and held
            back, one notice (""<title>"
            changed" / "N
            of <name>'s actions changed") says Inhouse won't use them until an admin has looked, and everything else
            works
            as before; an Admin's "See what changed" opens the connect dialog on the change (one changed action's own
            question, more than one in the review's lists), a Member reads who to ask. A Member sees a tool being
            connected as "Waiting on an admin" on the list
            (its page says "Being connected") with no step and reads
            neither the connection (route 162) nor its tools (route 168); once it has worked, a Member reads its tools
            (route 168, for Permissions) and never the connection. An Admin sees a connect left before its sign-in as
            "The sign-in isn't finished" with "Sign in" (whose return opens the connect dialog; a login server that
            takes no Inhouse app by
            itself opens the connect dialog at its registered-app card instead of a toast), a key still to give as "Finish connecting <name>"
            with "Add API key", one signed in but not finished as "<name> is signed in" with "Finish connecting", and one
            whose last try failed
            as "<name> isn't connected yet" with why and "Try again", each to the connect dialog, and Connected -> "Open
            <name>" there lands on this page. A link to a
            connection when the tools by address couldn't be read shows the page's failure and Try again, never "That
            page doesn't exist". (S-40) "Members can use changes" says who approves the tool's changes in plain words:
            an Admin gets the
            switch, named "Members can use changes in <name>", with "On. A member's change works as an admin's does:
            Always
            allow runs it, and Ask first shows them the approval." ("Off. An admin approves every change a member asks
            for. Turn
            it on when members work in <name> too."; the brand setting `t:mcp_member_approve`, a set of
            tools: turning it on here adds this tool and leaves the others; toast, audited `setting.changed`; a Member's
            write of it is refused 403 with no line, and so is an Admin's demoted or removed after the route let them
            through, for any brand or technical setting), a Member reads "Your changes work as an admin's do." or "An
            admin approves every change
            you ask for." with On or Off and no switch. The page's code is in the Tools chunk; the demo shows what a
            brand's people see of it (Stage 1 M4-U2b, D3: see "Tools: tools connected by address in the demo" below). A
            tool a reviewed manifest classes destructive says "Can delete things" at the end of its row's line
            (`[data-destructive]`), as in the connect review. Permissions (tools that couldn't be read say "Couldn't
            load its actions." with
            Retry, which reads them again in place): each action is at one of three levels, Always allow (runs without
            asking), Ask first
            (asks before each use) or Block (never used), mapped onto the hub's modes with no new
            mode: Always allow is `read` for a read-only tool and `write` (runs with the 10-second undo) for any other,
            and a tool an Admin marked as only reading counts as Always allow; Ask first is `ask`; Block is `off`. A
            tool our reviewed manifest says spends money or the connection's credits (`spends`: Higgsfield's generate,
            edit,
            training, 3D and marketing tools and its Meta ads writes; Stripe's send money, transfer money, convert currency, analytics and general write;
            PayPal's pay order, check out cart, refund and accept a claim; Loop's process a return; ShipBob's create
            order) can't be Always allow: its row says "Spends money or credits"
            (`[data-spends]`, to a Member too), its switch holds Always allow back (a quieter icon, never faded: at least 3:1 on its track, src/screens/tools/page/LevelSwitch.test.ts) and says why in its tooltip, a
            group's Always
            allow sets the others and says so (held back when every tool in it spends), the
            hub refuses the level, and one set earlier reads and works as Ask first. A tool the review says changes many
            records in one call (`bulk`: Klaviyo's `bulk_*` changes, its list membership and its tag tools) is held the same way: "Changes many items at once"
            (`[data-bulk]`). The group is the tool's class (a
            reviewed manifest's, else the server's `readOnlyHint`, which doesn't count when it came after connect or after
            an Admin confirmed the tool as something other than a read), never its
            mode (the hub refuses a confirm of `read` for any tool whose class isn't read, on every transport; a read
            confirmed before that rule, held at the same definition, is kept when a review sends it again), so a read
            set to Ask first stays under Reads. A group's header shows its
            tools' level, or Mixed when they differ (none of the three is picked then). On a switch the arrow keys move
            between the three and Space or Enter picks, so passing over a level never saves it. An Admin's pick on a
            row or a
            group's header is one route 169 confirm at the generation, revision and hashes the page read (a group sends
            every tool it can set that isn't at the level yet, through the same per-tool checks as one tool); Always
            allow on a write asks first ("Always allow <title>?" or "Always allow N actions?", "Inhouse uses it in <name>
            without asking first. After 10 uses in one reply, or 100 in a day, it asks again."), and so does Block on a
            change ("Block "<title>"?": "Inhouse stops doing this and nothing waiting for approval goes out."; a read is
            blocked at once); the rows show the new level at once while it saves, and go back to
            the level as read when the save is refused; then the tab reads the tools again and toasts what holds, with
            Undo when every action can go back to the mode it had, or names each action that didn't change ("These didn't
            change: A, B and C. The page shows how they're set
            now."). When that read
            fails, the toast says whether the save went through, and a line above the rows ("The levels couldn't be read
            again, so they may be out of date.", `[data-levels-unread]`) has Retry, which reads them in place. A tool waiting
            for review or changed since it was confirmed shows its tag (New, Changed) and an Admin's Review in the
            switch's place (the connect dialog reviews it); while the sign-in or key is lost the levels are words and
            nothing can be set; a tool that left the list or that we can't use is under Left out with its reason. A
            Member reads the same tab (route 168, opened to
            Members for it) with the levels as words and no switch; route 169 stays an Admin's. The page reads the
            tools as the hub stores them (`?stored=1&brief=1`: at once, without input schemas), and when that list is
            old it asks again in the background and shows the newer one; a row reads its own input schema when it
            opens (`?tool=`), with "Loading", "We couldn't load it." and "Try again" on failure, and "This action changed
            after the page loaded. Reload the page to see it." for a changed one. The Since row
            says when
            it signed in ("Today, 9:41 AM" / "Dec 2, 9:41 AM", the hub's `signedInAtMs`) from the review on, and is
            left out before
            a sign-in and once the login is lost; a key path's "API key" row reads "Saved. It can't be viewed." from
            the review on.
            "Share data from your other tools" says whether the agent may send what it read in other tools to this one,
            and
            whether its scripts may read from it (On or Off, with what it means, to an Admin and a
            Member alike): an Admin's switch saves it through route 164 at the revision the page read (read again after
            a level is saved, so it never goes stale), asks first before trusting ("Trust <name>?", "Trust it"), stops
            trusting without a question, reads the connection again after either answer, and a stale revision says
            "Someone changed this connector meanwhile. The page shows how it is now."; a Member gets the words and no
            switch.
            This is the place the leak guard's refusal ("turn on Share data from your other tools on its page in Plugins > Connectors") points to;
            Overview's "Other tools' data" row (Shared or Not shared) and "Members' changes" row lead an Admin to it
            with Change.
            An Admin's pencil beside the title ("Edit name and what it's for") opens a dialog, "Edit <name>", with the
            name and "What it's for" (`[data-edit-details]`, "Inhouse reads this to pick the right connector.", Cancel
            and Save changes; an unchanged form just closes): it saves through route 163 at the revision the page
            read, toasts "Changes saved." and reads the connection again; a stale revision says "Someone changed this
            connector meanwhile. Check it and save again.". A live tool with no line shows an Admin "No line on what
            it's
            for yet." and a "Draft it" pill (`[data-no-about]`, route 178): it opens the same form with the drafted
            line in place, focused and marked "Drafted from <name>'s actions.", saved only by Save changes; a draft that
            fails toasts "We couldn't draft it. Try again, or write it yourself.". A draft that answers after the Admin
            took the pencil, cancelled or saved is dropped: it never reopens the form or replaces their words. A Member
            sees nothing there. A sign-in that uses a
            hand-registered app shows an Admin the row "Client ID" (`[data-client-id]`, never the secret)
            and "Replace" (view.ts `appRowOf`). The hub records which client a sign-in used, so a sign-in through our
            ID page
            or a registration shows no row; a hand-registered app whose Client ID isn't held (and, for a sign-in saved before
            the source was recorded, a login server with no registration that has signed in, unless the catalog says it signs
            in through our ID page alone) shows "Its ID isn't shown here." (`[data-client-id-unshown]`) with the same Replace app: a window ("Replace <name>'s app?") takes the new Client ID and secret (the secret field
            empties on send) and saves through route 166; over a working login it says "<name> stops until someone signs
            in with the new app. Its actions and permissions stay as they are.", and the hub drops
            the old login (no revoke at the provider) and moves the tool to Sign in again (or waits for its sign-in
            when no tool was ever confirmed), keeping its tools and levels. "Actions checked" says when its tools were
            last
            read, and a live tool gives an Admin "Check now" there (`[data-tools-checked]`, route 167): the row's time
            reads "Checking" while it runs, then "Just now. No changes." or "Just now. 1 new, 2 updated.", with Review
            (the connect dialog's review) or View (Permissions) in the link's place; a failure reads "Didn't answer" or
            "Couldn't check". A
            connector we built says
            "Actions: Kept up to date by Inhouse" instead. A
            Member sees none of the pencil, the Client ID row, Replace or Check now. Remove (an Admin, in every state, a
            tool still being set up
            too) asks once ("Remove <name>?": "Inhouse signs out of <name> and deletes it here. Changes waiting for
            approval are withdrawn, and routines and skills that use it run without it. You can connect it again any
            time.", "signs out of" only where a login or key is held), then removes it (route 171) while the page stays
            with Remove saying "Removing" and the
controls held; once it's removed, back to the list: the row leaves Connected, a catalog entry shows
again under Not connected to add fresh, and the toast says "<name> is removed." (or, when its access wasn't
revoked at the tool, Disconnect's words). That is the only notice: the list is read again before the page leaves,
and the tool being gone then is never called a page that doesn't exist. A remove that fails keeps the page as it was,
            with the agent's
notice. The remove withdraws the tool's waiting and approved cards in the
same batch ("The tool's connection changed, so this was withdrawn."), gives back an approved card's use,
revokes its grants (a Slack connection's channel posts) with their "permission.revoked" lines as Disconnect
does, and drops a disconnect's lifecycle row, so the name added again starts with none of them; a card already sending
is stopped by the hub. It nudges BrandAgent for each withdrawn card, so the bell notices that said the card
waited settle at once instead of waiting for the sweep. Activity keeps naming it ("removed a connected tool · Connected
            tool <slug>"). The demo
removes too, a sample tool included, until Reset demo: Larkdesk's waiting "Close ticket in Larkdesk" card is
withdrawn in both views, its bell waiting notices follow, and its "members can use changes" mark goes, so
            added again it starts clean. Permissions with more than 20 reads and changes gets a search over the groups
            ("Search N actions", the tab's own count; a screen reader hears "N of M actions and N left out"): it matches every word against an action's name and plain description, marks the matches,
            filters Left out
            too, and with none says
            "No actions match "<words>""; while searching a group counts "N of M" and its switch sets only the
            matching ones, and says so to a screen reader. Past 60 rows
            a group's rows skip layout and paint while off screen (`content-visibility: auto`).
  Covered:  e2e/real/tool-permissions-ui.spec.ts (the Permissions tab on a live tool: an Admin sets one tool and the
            group turns Mixed, sets a group, Always allow on the writes asks first, each read back from route 168; a Member reads
            the levels with no switch and route 169 refuses them; axe and screenshots in light and dark),
            src/screens/tools/page/McpToolPage.test.ts (the Connection rows; trust: the question, the
            revision read, after a level saved, the stale answer, a Member's words), src/agent/http/connections.test.ts
            (route 164), src/screens/tools/page/levels.test.ts (the levels and modes both ways, the groups, Mixed, the
            bulk change, the partial-failure names, the rows a long group shows, the connect review's levels and what
            its Confirm sends; properties), shared/tool-text.property.test.ts (the plain-text description:
            no marker left, never longer, settled; examples), src/screens/tools/ToolDescription.test.ts (one line, Show
            more only when cut, opened in place with focus kept, never markup), e2e/api/connections-tools.spec.ts (a Member reads route
            168, can't confirm), server/api/tool-connections/tools.test.ts, e2e/real/tool-page-ui.spec.ts (desktop and
            phone, light and dark, axe and a screenshot of each state: "Needs a new key" and "Sign-in ended" for an Admin
            (to the connect dialog, and a sign-in that granted less) and a Member, a changed action for a Member
            and an Admin, a Permissions row's Review on a tool nobody has reviewed (to the connect dialog's review), a
            quiet
            connected tool, a Member's tool being connected, an Admin's connect dialog to Connected and "Open"),
            src/screens/tools/page/Permissions.spends.test.ts (a tool that spends, and one that
            changes many items at once: its line, its switch, a group's Always allow),
            hub/connections/spends.test.ts (the hub refuses the level, an earlier one asks again, a send without an OK is refused),
            src/screens/tools/page/view.test.ts, src/screens/tools/page/McpToolPage.test.ts (the tabs; Permissions: the
            groups, one tool, a group, Always allow's question, a long group's Show all with its switch and Mixed over
            the hidden rows, a failed and a partial save, a saved change whose
            read-back fails (says it saved, with Retry above the rows), a save and read-back that both fail, the
            switch's keys and held choices, a
            held connection, a Member's read-only tab; S-40: the switch and the words per role; its mark: the logo or
            the initials), src/screens/plugin-trail.test.ts (the way back names the page it came from),
            src/screens/tools/page/limit-words.test.ts, src/screens/tools/page/tool-mark.test.ts (logo, then icon, then
            initials; a failed icon
            keeps the initials), server/api/tool-connections/icon.test.ts (route 176: who may load it, the same 404
            for another's personal connection, a stale hash or an unknown id; its headers; the background ask),
            hub/connections/icon.test.ts and hub/connections/icon.property.test.ts (the fetch's order and rules, "none found" kept a
            week, single flight; only a proved image type is ever kept), src/screens/tools/page/McpToolPage.steps.test.ts (a level shown at once while it saves, back as read when
            refused, and Retry after a failed read-back; the App row and Replace app for an Admin, and the App row of an app whose ID isn't kept,
            none for a Member, the signed-in time; Check now's states and failures; the pencil's save, conflict and
            Cancel; Draft it's form, its failure, a late draft after the pencil and a Member's page; the search, its
            count, marks, no results, a group's scoped switch, the off-screen rows),
            hub/connections/key.test.ts (the app replaced over a working login and over one never confirmed: state,
            generation, tools and levels kept, the old login gone, the next sign-in's client), 
            server/api/tool-connections/registry.test.ts (route 162's `signedInAt` and `clientId`), src/agent/http/connections.test.ts
            (routes 163 and 167), src/screens/tools/page/view.test.ts and src/screens/tools/page/levels.test.ts (one
            notice at a time, what changed, the date words, the search's match and scope words; properties),
            shared/known-logo.test.ts (exact address -> key; every key has a file; the contract keeps
            only known keys), src/screens/tools/page/mcp-row.test.ts (the row's mark), server/api/tools.test.ts (route C
            carries `logo`, never the address), server/db/tool-connections.test.ts (the logo is carried, never stored;
            an unreadable `destinations` costs only the logo), e2e/real/members-approve-ui.spec.ts (S-40: the switch
            round-trips after a reload, its audit line the Admin's; a Member's PUT refused with no change and no line; a
            Member's words), server/api/settings.test.ts (S-40: brand scope only; one audit line with the tool's id; a
            demotion or removal after the route's check refuses the write), shared/contract/settings-table.test.ts (the
            mark's rule), src/shell/tool-route.test.ts, src/screens/tools/connect-return.test.ts,
            server/notices/store.test.ts, server/db/tool-connections.test.ts, server/db/tool-connection-tools.test.ts,
            server/api/tool-connections/registry.test.ts (Remove: cards withdrawn, a use given back, a sending one left,
            the lifecycle row gone, BrandAgent nudged for each withdrawn card, the name added again; a Slack connection's
            grants revoked with their lines),
            src/agent/mock.connections.test.ts (the demo's Remove: its cards withdrawn, its mark gone),
            src/screens/tools/page/McpToolPage.test.ts (Remove asks first, stays busy until it answers, then Tools; a
            failure keeps the page), src/App.remove-tool.test.ts (removing says only that it is removed),
            hub/connections/call.test.ts (a remove during a call stops it), hub/oauth/flow.test.ts (a revoke that fails)
  Gaps:     the tab isn't in the address (a reload opens Overview); skills say which built-in tools they use, not which
            connected ones, so "Skills that use it" shows only in the demo, and no connection carries questions to try; no
            routine or skill
            records which connected tool it uses, so Remove's confirm can't count them; only an Admin removes
            shows a logo on a connection (the demo's `act-tool-larkdesk` is invented and keeps initials; Ledgerline wears
            the demo's one fetched icon); a server's declared icon addresses are read from a handshake with no credential, so a
            server that answers nothing before sign-in gets a favicon, or the icon it hands over inline, only; the chat's step rows keep the neutral tile
            for a fetched icon (they draw logos by key); "Signed in as"
            (no route carries the login's account name); the key's "Replace key" on a live connection (the connect dialog takes
            a key only while it waits); old and new text of a changed tool side by side (the hub keeps the hash of what
            was confirmed, not its text); no e2e drives the trust switch; the Connection list's "Last read" is the
            hub's last answered
            read (stamped at most once a minute); a 403 `insufficient_scope` while the tool is used answers
            `scope_mismatch` with no state of its own: the hub keeps the scopes (`stepUp`) and the Since row gives an
            Admin "Sign in again to allow more"; a sign-in saved before
            the hub recorded its client source, to a login server with no registration that takes our ID page and isn't in
            the catalog as such, shows "Its ID isn't shown here." with Replace until someone signs in again;
            Replace app drops the old login without revoking
            it at the provider; no e2e drives the pencil, Check now, Replace app or the search, and no browser run
            measures the off-screen rows

Tools: a connection's tools left out of the agent's list (too much to check at once)
  Path:     Plugins -> Connectors (`#/tools`) -> a card under Needs you reading "Not in use. Too many actions to check." -> its page (`#/tools/mcp:<slug>`)
  Selector: the row's status in `[data-mcp-row]` (amber dot), the page's `[data-tool-status]` (amber) and the one
            notice `[data-tool-notice]`
  Expected: when one connection's part of the hub's `tools/list` holds more ids than one leak-guard capture checks,
            the egress leaves that connection's tools out of the agent's list (every other connection's stay) and marks
            it in the product's copy (`tool_connections.tools_left_out`, migration 0910; written after the answer, only
            where it changes; a failed write is logged `egress_list_left_out_unrecorded` and the list is still answered).
            A later list of that connection captured whole clears it; a part the memo served isn't re-marked (it was
            cleared when captured), so a mark set elsewhere can last until the memo's hour runs out. The sync never writes
            the mark and carries it to route C (`connection.leftOut`). The row and the page say "Needs a look", and the
            page's one notice reads "Inhouse isn't using <name> yet" / "It offers more actions than Inhouse can
            check at once.
            Block the ones you don't need and it can use the rest."; an Admin's "Choose actions" opens the Permissions
            tab, a Member
            reads "Ask Sam." (the active Admins by first name; "Ask an admin" when none is known) with no button. A
            lost login, a refused key, an unavailable tool or a pause speaks over it; a
            tool still being set up never says it. The demo's Tidewell shows the state on sample data.
  Covered:  server/egress/list-capture.test.ts (the refusal marks that connection only, a fitting list clears it, a
            memo hit writes nothing, a failed write is logged and the list still answered; a first list captures every
            connection's part side by side, and one failed capture fails the whole list), server/db/tool-connections.test.ts
            (written only where it changes, the sync carries it and never writes it),
            server/api/tools.test.ts (route C carries `leftOut`), src/screens/tools/page/view.test.ts (the status and the
            notice per state and role), src/screens/tools/page/McpToolPage.left-out.test.ts (the notice for an Admin and a
            Member, Choose actions opens Permissions), src/agent/mock.connections.test.ts (Tidewell), `act-tool-tidewell`
  Gaps:     the mark clears only when the agent next lists the tool's tools, so after an Admin blocks tools it
            stays until then, and a connection with every tool blocked never clears it (a paused one doesn't show it);
            the composer and the Tools count still list a left-out connection as read; a mark set by one isolate can
            outlast a list that fits again by up to the memo's hour; no e2e drives Choose actions

Tools: tools connected by address in the demo (Stage 1 M4-U2b, D3: only what a brand's people see)
  Path:     the demo (Normal and Cap reached) -> Tools (`#/tools`) -> Larkdesk (a changed tool), Tidewell (its tools left out) and
            Ledgerline (its connect failed) under Needs you, Higgsfield under Connected; the bell's "Larkdesk has a tool waiting for a check. Your Inhouse agent won't use it until Inhouse reads the tools again"
            (a day old, read) opens Larkdesk's page (`#/tools/mcp:larkdesk`)
  Selector: as "Tools: a tool connected by address" above: `[data-mcp-row]`, the page's `[data-tool-setup]`,
            `[data-tool-notice]`, `[data-permission=<tool>]` (the Permissions tab)
  Expected: Higgsfield is live at its catalog address with its logo, so the list doesn't offer it: three reads are Always
            allow and Generate image is Ask first, never Always allow ("Spends money or credits").
            Larkdesk is live with one tool held `changed` (as an older rule stored it): its page shows one notice
            (""Update a ticket" changed"; the Admin's "See what changed"; a Member reads who to ask), on Permissions
            the changed tool is tagged Changed and the read tools and the close tool are Always
            allow (an Admin can edit levels and trust before Check now); Larkdesk is marked "members can
            approve" (sample data), so "Members can use changes" is on for an Admin, who can turn it off and on (saved
            like the
            demo's other settings, so it holds after a reload), and a Member reads their own words; Ledgerline's connect
            failed (the login server refused the sign-in): its page shows an Admin "Ledgerline isn't connected yet"
            with Try again (the demo's
            connect dialog skips the sign-in and connects sample tools, then the row is Connected, also after a reload, until Reset demo), and a Member sees "An admin is setting this
            up" with no step and reads neither connection nor tools (a Member's read of a connection is refused;
            Larkdesk's tools read as route 168 answers them, so a Member sees its Permissions tab). The demo's
            Admin connects a tool by the same dialog on sample data ("Tools: connect a tool by address" above; a Member's
            steps are refused). A script's work shows
            in the Larkdesk chat's steps (below). The first day, Loading and Tool disconnected scenarios list none of
            them; Tool disconnected says "Couldn't load your custom tools. Try again in a moment." with Retry (the hub's `connectionsUnreadable`), and a link to one of them says it couldn't be read.
            The page's own steps work on Larkdesk for an Admin: its Since row says when it signed in (11 days ago) and
            its Client ID row shows a sample Client ID; the pencil saves a new name and what it's for, Check now says
            what changed, Replace app moves it to Sign in again and the sign-in brings it back, and the search filters
            its Permissions. The demo keeps edits until Reset demo.
            In Check failed, Quillbay needs a new login. Its Permissions tab folds 60 reads and 59 changes,
            including blocked deletes, and lists one rejected tool under Left out. Sign in again keeps the levels.
  Covered:  e2e/states.ts (act-tool-quillbay, act-tool-quillbay-permissions and pop-connect-*),
            src/screens/tools/connect/demo.test.ts (key and open addresses), src/agent/mock.connections.test.ts
            (the four address outcomes, renewing Quillbay and editing fresh samples),
            src/agent/mock-actions.test.ts and e2e/any-tool-cards-ui-phone.spec.ts (the five things D3 names, each on
            sample data, in light and dark; no request leaves the app), e2e/tool-page-review.spec.ts (Larkdesk's changed
            action: an Admin's Review button opens its question and Use the new version settles it, a Member gets none;
            the same on
            the product is e2e/real/tool-page-ui.spec.ts), e2e/visual.spec.ts (act-tools, act-tool-larkdesk
            (its Overview tab), act-tool-ledgerline, act-tool-disconnected-unreadable),
            src/agent/mock.connections.test.ts (the summary and the page's read say the same; Higgsfield's one tool that spends; the refusals; which
            scenarios have them; the page's own steps: rename, Check now, Replace app and the sign-in after it)

Chat: a script's step in a trace (Stage 1 M4-U2b, N47; the server's label and the demo's Larkdesk ticket chat)
  Path:     a chat whose answer ran `code_run` -> its steps line -> the row "Working through your data"; the demo's "Close Maya
            Lin's refund ticket" chat; Activity's "How your Inhouse agent worked it out"
  Selector: a steps row with the `code` icon titled "Working through your data" (a trace's tool step; the trace window's row
            carries the step's detail)
  Expected: a script is its own step ("Working through your data", the product's `stepLabel` for `mcp__apps__code_run`; a call
            to a tool connected by address says "Using <its name>", "Using Notion", where the reader has that tool, and
            any other stays "Using one of your tools"), drawn with its own icon, and Activity's plain view says "Worked
            through your data."; a
            step that names a tool connected by address shows the plain step icon, never a logo that doesn't exist; the
            trace window's detail says what it asked for, what it got back and that one change waits for an admin
  Covered:  src/agent/mock-actions.test.ts, src/agent/mock.connections.test.ts, e2e/visual.spec.ts
            (act-chat-ticket-refund-steps), src/screens/chat/step-data.test.ts,
            src/screens/activity/plain-steps.test.ts, server/do/brand-agent/map-events.test.ts
  Gaps:     the trace shows one row for a script, not one for each call it made (the hub counts them; the step doesn't)

Tools: connected by address (Stage 1 M4; the server side)
  Path:     `GET /api/tools` lists each connection under `details["mcp:<slug>"]`, routes 160 to 171
  Expected: connections are on in every build, with no build switch (one-door E1 removed it; to stop connecting again is
            a code change and a deploy). Writes in connected tools have no switch of their own (one-door slice 4 removed
            `t:mcp_writes` and the hub's `MCP_WRITES`). The hub keeps each connection's tool snapshot (route 168: the
            stored text the model reads, refreshed first when its list is stale); before connect every tool is `new` and
            never used until the connect's confirm sets it `read`, `write`, `ask` or `off` by name, hash and generation
            (route 169, `ifRev`); a tool the server adds after connect takes Ask first at once (`ask`, marked
            `added` on route 168 and in the sync's read): it is listed to the agent, every use waits for an approval
            whatever its read-only hint says, one Activity line says the tool offered it, and no policy revision is
            spent (a call or an approved write under way isn't stopped); a tool whose definition changes keeps its mode
            and stays callable with the new definition (its confirm moves to the new hash in the same generation and
            policy revision, so a call or an approved write under way isn't stopped; decision 0033 as amended 2026-12-10,
            #1349), an added one too, and the sync writes one `connection.tools_updated` line for the connection ("a connected
            tool updated 3 tools"; older `connection.tool_changed` lines with `change: 'updated'` still read as one tool) and
            no bell notice; a read whose read-only mark turns write steps down to Ask each time (a new revision; like
            any level change it refuses only that tool's waiting or held writes, while a trust flip, pause or settings
            change refuses every tool's: the hub stamps where each change landed, record.ts `pinHolds`), as does
            a read that comes back from `changed` or `rejected`, even if it was missing from a list in between, without a
            read-only mark (its old mark can't be told); a
            confirm lasts the connection's life: a new sign-in, a new key, a disconnect and new sign-in details at the same
            address keep every tool's level (another address is a new connection, which starts empty; only a remove starts
            the reviews afresh); a connection an older rule left out of use (an updated tool stored `changed`, or a sign-in
            that left it `needs_review` with its confirms) lists once on the server's next sync read, turn start or the
            sweep (not while its list is fresh, paused or backing off), and is live again with no Admin; one that
            leaves is `gone`, one past the
            bounds `rejected` with a stored reason code (`rejectedWhy`: schema too large, too deep, too wide, a bad
            `$ref`, a bad shape, text too long, a header rule, or a name outside the MCP name rule, kept under a cleaned
            name; S-24: a tool's `outputSchema` is never judged, so a rich one doesn't reject it; a parameter's own
            description has no length cap); a name listed twice keeps its first tool, a list past 500 tools or 2 MiB is
            stored up to that (confirmed tools first, then the other held tools, then by name; the rest counted in
            `notStored`) instead of refused; the agent's list of connected write tools gives at most 200 tools and 512
            KiB their whole entries (one tool a connection a round, each connection's switched-On tools first and by
            name, so no connection crowds out another), and lists every tool past that short, in 1 MiB more: its name,
            its connection, whether it is On or asks first, the first 200 bytes of its own description and an open
            schema, so the agent still finds it (a small entry stays whole); calling any connected write tool with
            only `{"input_schema": true}` answers its full description and input schema and sends, asks and admits
            nothing, which is how the agent reads a short entry's arguments before the real call (a script's proposal
            of that is refused); the counts are logged `actions_write_tools_cut` (`short`, and `leftOut` for a tool
            past both rooms, which still resolves when called by name); the hub's own lists of every connection's read tools and write tools keep 16 MiB for them
            together, half the Workers RPC limit (connections in account id order, each whole while it fits; one past
            it is still listed, each tool by its name and ids, with the hub's words "Only this tool's name is listed..."
            and an open schema, logged `connection_list_cut`; a list for one name is never cut), so a brand's 20
            connections at their 2 MiB bound never fail the list, and a server that declares no `tools` capability is still asked for its list (JSON-RPC
            -32601 reads as no tools); a call takes a list as fresh for at least 60 s, even one whose `ttlMs` is 0; a
            list that can't be refreshed marks nothing gone; when the server couldn't be reached (or asked us to wait),
            a confirmed tool's call still runs on the last whole list for 10 minutes past its freshness (the connection
            stays live), then every call is blocked (the connection shows `unavailable`); a list the hub read and
            refused (its confirmed tools no longer fit the snapshot) gets no such grace, and calls stop at once; a
            sign-in no renewal can bring back (its access token expired or the server refused it with no refresh token
            held, or the client it renews with is gone) ends (`sign_in_again`, "Sign in again"), never `unavailable`
            ("isn't answering"); so does one whose renewals are answered 15 times in a row with a success that can't be
            read (no token and no error, or an `expires_in` or `refresh_token` of the wrong kind), at least 55 minutes
            of backoff; a 429, a 5xx, a timeout or a named refusal never counts toward that and starts the run again
            (hub/oauth/renewal.property.test.ts; the count is held in memory, so a restarted connection object starts
            it again); an ended login keeps no earlier error beside "Sign in again"; a server's 401 to a sign-in that holds a refresh token renews the token once, whatever
            its expiry says (calls refused together renew once), and a list or handshake is sent again with the new
            token (a `tools/call` that may have left is never sent twice: the next call uses the new token); a read
            or a write already under way stops only on a change that concerns it (its own tool's mode, definition or
            confirm, trust, settings, the generation, a pause or a state change), so a confirm of another tool lets it
            finish, and a changed-definition answer during it still marks the list stale. The copy is synced when the
            Tools page loads, at each turn's start and every 5 minutes on BrandAgent's sweep, and for that one
            connection before route 169 (a confirm) or route 164 (trust) answers, so the next turn's prompt and tools
            already carry the confirmed write tool or the new trust, however many people the brand has (after a change
            nobody's kept answer from before it stands: a person it wasn't read again for has it read by their next turn,
            for at most 2.5 s; do/brand-agent/prompt-copy.ts) (route 171 writes its tombstone and drops the tool
            rows and the connection's own leak-check tokens in its own batch, and takes the connection out of "Members
            can use changes" with its own `setting.changed` line, so a later connection under the same name inherits
            neither; once the hub has prepared a new connection under a name, route 161 takes a leftover mark off first,
            never on a prepare the hub refuses or answers again, and a sync's `absent` tombstone or a new generation's
            prepare drops tokens a lost remove left behind); a sync that fails there is logged and the next one catches
            up; the page's `connection.changed` counts the hidden changed tools; each change gives one Activity line
            ("connection.tool_changed"), except the tools the server updated, which give one line per connection per sync
            ("connection.tools_updated", with the count), and, for the confirmed tools a sync finds newly hidden, one bell notice per
            connection to the admins (a personal connection's owner) naming the connection by its current name and the
            count ("Larkdesk has 12 tools waiting for a check. Your Inhouse agent won't use them until Inhouse reads the
            tools again", or "... a tool..." for one; "A connected tool" once the connection is gone; a
            notice stored under the rule before renders in the same words). When a working connection's login or key ends,
            the sync that sees it sends the same people one bell notice per login ("Larkdesk needs someone to sign in again.
            Your Inhouse agent can't use it until then", or "... needs a new key. ..."), opening the tool's page; an Admin
            replacing its app sends none (server/db/tool-connections.test.ts). M4-T: the agent's read
            list (`/hub/`) holds each confirmed, unhidden `read` tool of a live (or `unavailable`) unpaused connection,
            as `<slug>_<tool>`, with our line naming the connection before its quoted description (the leak check reads
            that description as the server wrote it too, so an id after a line break or tab in it is still that
            connection's own and is refused toward another untrusted one, server/egress/list-capture.test.ts); a write, new, off or
            hidden tool never runs there; its answers come framed as outside data (an embedded text resource is read as
            text and a resource link as a line with its name and URI; an image, audio or a binary resource is left out
            and counted), a tool that ran and answered with an error of its own comes the same way, marked `error` with
            our note and the tool's own input fields, so the agent can read what went wrong and fix its arguments (once
            per tool and turn, again after 5 minutes, and never on an error its words show is a rate limit, a timeout or a
            sign-in; the
            fields, server/mcp/input-fields.ts: each one's name, type, rules and allowed values, and which are required,
            in 3,000 characters at most, `partial` when any is left out or cut short; a call the hub refuses as
            `invalid_args`, on a brand's own tool too, and an `inhouse` tool's refused arguments carry them as well; a
            connection's are framed and captured as its data) (an error whose only payload is
            `structuredContent` carries that JSON as its text; one with nothing to hand on, and a script's read, still
            get the bare refusal), and one past 128 KB is cut, never refused (S-21: what fits, in order, then the
            `cutBytes` field says how many text bytes were left out, which the egress says as our `cutNote` beside the
            server's content and a write appends after its joined text; the leak check reads the whole kept answer,
            JSON cut short included, and a dense answer is cut to the ids it can read; a tool's call, a read's or a
            write's, waits up to 60 s, S-23; a built connector keeps its own 20 s fetch and 30 s call deadline, not
            S-23's 60 s); a
            call to an untrusted connection carrying another tool's data is refused in plain words before anything is
            sent ("too long" for arguments the leak check can't read); routes 71 and 72 take a connection's id (pause
            hides its tools; an open connection has nothing to disconnect) A confirmed write tool's call (Stage 1 M4-W2,
            `mcp.tool.call`; no switch and no ceiling row since one-door slice 4) is an exact card any admin answers,
            its guardrail `unreviewed`, never covered by "Always allow"; its card names the tool and the connection and
            lists every argument; a call reads its own connection alone, so it never waits on another one that hangs; a sixth waiting one in a chat is refused; it goes out once, at once, and a trust
            flip, a confirm, a new sign-in or key, or a pause before its claim stops it (it fails, nothing sent); a server's
            update to the tool alone doesn't. M4-K1:
            `code_run` runs a script over `shop.graphql` and `tools.<server>.<tool>` (Shopify's read tools and trusted
            connections only, the brand's Slack connection among them once trusted; an untrusted one isn't there and
            isn't described), with 200 calls, 32 MiB read, 120 s, 24 KB returned and one call in flight across all of
            them (S-22, Wasim 2026-12-03; a script that holds all 32 MiB as parsed data may exceed the Dynamic Worker's
            memory and fails closed with no answer; a cancelled run holds its code id for 125 s, its 120 s deadline plus
            a 5 s margin; a connection's answer over 50,000 characters is read whole, and the script's answer still
            reads as framed outside data; a Shopify THROTTLED answer holds the script's later Shopify calls until the
            wait it gave has passed, each refused with "retry after N ms", never past the script's deadline; an HTTP 429
            from Shopify counts the same, with its Retry-After); code mode is listed while Shopify is connected or
            (S-25) while a trusted connection has a read tool, so pausing Shopify no longer stops scripts over trusted
            connections (only their `shop.graphql` and `tools.shopify.*`, which refuse with Shopify's own code); a
            changed tool or a paused connection is refused inside a script; an answer a connection's data reached comes
            framed as outside data; `code_describe` gives TypeScript declarations for only the tools asked for (at most
            20). M4-G removed `shopify_script_run`: `code_run` is the one script tool, and the system prompt (v7) sends
            the agent to it for many records and to `code_describe` for types. M4-K3: in a `code_run` call admitted for
            the main agent's live turn (only while any write operation is on), a write in the script (a compiled write's
            tool, or a trusted connection's confirmed write) doesn't run: it is proposed (`{ proposed: true }`, at most
            50, not one of the 200 calls; a refused one is; at most 252 `tools` calls in all) and, only once the script
            ends cleanly, each proposal goes to Approvals exactly as the same write tool call would (a kind of two or
            more past the bulk threshold joins one collecting card; the same write proposed twice is asked once; no
            wait); the agent reads each one's outcome after the script's answer; the same call again answers from what
            was kept and never runs the script twice; a helper's script, or one not admitted, throws on a write
  Covered:  hub/connections/snapshot.test.ts ("a tool the server adds after connect"; "any update to a tool an Admin set
            keeps its mode", a property over modes, hints and transports; a stored `changed` tool recovering at its next
            list; a read whose mark turns write asking; "a tool whose server starts marking it read-only": it stays a
            write, one still in its first review or already a read doesn't change), hub/connections/defaults.test.ts and
            hub/connections/slack-manifest.test.ts (an `added` tool its manifest names takes that start; an Admin's own
            level stays), hub/connections/recover.test.ts (the sync read lists a connection
            an older rule left out of use once, live with no Tools-page load; never a fresh list or a connection with
            nothing confirmed),
            hub/oauth/signin-again.test.ts (a code-mode server's review and sign-in again keep its plain tools),
            hub/connections/connector-mark.test.ts,
            server/db/tool-connection-tools.test.ts (one `updated` line, no notice); each rejection reason, a bad name
            kept under a cleaned one, a name twice, a list past the tool or byte cap stored up to it),
            hub/connectors/mcp/sdk.test.ts (a server with no `tools` capability is still asked; a tool's own error with
            text is its answer, each part kind kept as text or counted; hub/connectors/mcp/sdk.results.test.ts: a part the SDK's own schema
            refuses is counted, never the whole answer), hub/connections/read.test.ts (a tool's own
            error and its non-text parts reach the reader, cut and marked; a script's read is refused),
            server/egress/hub-reads.test.ts (the error framed, answered `isError`, captured as that connection's; the
            input fields after a refused call), server/mcp/input-fields.test.ts (what they say and their cap, a property
            over any schema), server/mcp/server/index.test.ts (an `inhouse` tool's refused arguments),
            hub/codemode/list-cap.test.ts, shared/contract/tool-text.test.ts (the product's cap and reasons equal the
            hub's), ops/backup/tables.test.ts (a brand's whole copy fits one backup snapshot),
            server/egress/actions.test.ts (the listing's 200-tool and 512 KiB bound),
            server/do/brand-agent/write-tools.test.ts (every tool a brand can hold is read), e2e/api/mcp-writes.spec.ts,
            server/egress/mcp-writes.test.ts, hub/connections/write-call.test.ts, e2e/api/connections.spec.ts,
            e2e/api/connections-tools.spec.ts, e2e/api/mcp-reads.spec.ts, e2e/api/code-run.spec.ts,
            hub/codemode/code-run.workers.test.ts, hub/codemode/proposals.workers.test.ts,
            hub/codemode/codemode.workers.test.ts (a connection answer over 50,000 characters is read whole and the
            script's answer is still framed), hub/codemode/{tools-binding,code-script,isolates,script-bytes,proposals,list-cap}.test.ts,
            server/egress/script-proposals.test.ts, server/do/brand-agent/script-runs.test.ts,
            hub/codemode/caps.property.test.ts, hub/connections/read.test.ts, hub/connections/names.property.test.ts,
            hub/registry/connections.test.ts, server/egress/hub-reads.test.ts, server/api/tools.test.ts,
            server/db/tool-connections.test.ts, server/db/tool-connection-tools.test.ts,
            server/db/tool-connections.property.test.ts, server/api/tool-connections/{registry,tools}.test.ts,
            server/do/brand-agent/connections-sync.test.ts, hub/connections/{snapshot,drift}.test.ts,
            hub/connections/hash.property.test.ts
  Gaps:     the connect screens are M4-U1's (above); the tool page is M4-U2a's, the write's card, a script's step in a
            trace and the demo are M4-U2b's (below); the notice opens Activity, since a notice can't link to an `mcp:`
            tool key yet (the demo's opens the tool's page)

Tools: Slack connected on the runtime model (open-tools T3a and T3b; the brand's Slack)
  Path:     Plugins -> Connectors -> "Add by address" -> the address `https://mcp.slack.com/mcp` -> the brand's own Slack app (client id
            and secret; Slack has no Dynamic Client Registration, so detect answers `signin_needs_app`) -> sign in ->
            the tool's page (`#/tools/mcp:<slug>`), as any tool connected by address
  Expected: Slack's reviewed manifest (`hub/connectors/mcp/manifests/slack.ts`) is the first one a deployable hub
            carries. Every upstream tool is listed except the hidden ones: `slack_search_public_and_private` unless the
            hub var `SLACK_PRIVATE_SEARCH` is exactly `on` (policy `privateSearch`), and `slack_read_file` always (it
            reads a file wherever it was shared, DMs included). On connect the hub's defaults set its reads Always
            allow, and `slack_send_message` (class `send`), every other write and a tool the review doesn't name Needs
            approval; from then on each write follows its switch (Off, Ask each time, On) and the Members mark like any
            connected tool. The sign-in asks exactly the manifest's scopes and the grant must be exactly them (a server
            with no pinned scopes asks everything it offers and takes whatever subset the person granted on its consent
            page), never Slack's own `scopes_supported` (which lists `im:*` and `mpim:*`): no DM scope ever,
            `search:read.private` and `groups:history` only under `privateSearch`; Slack's path-less resource
            (`https://mcp.slack.com`) is the one accepted, and a grant carrying any scope past the ones asked (a DM's,
            or a private one the policy no longer asks) is refused `scope_mismatch` and never stored. Every call has its
            channel-type arguments fixed to public channels (private ones only on the policy's private search) over
            whatever the model sent, and those arguments are left out of the schema the model reads; a call sends only
            the arguments the tool's own schema declares, and the public search takes a channel type only if it is
            `public_channel`; a read's `channel_id` must be a public channel's `C` (a private channel's `G` only under
            `privateSearch`), and every write that names a channel (a message sent, scheduled or drafted, a reaction, a
            file shared) names a `C` channel only, else `invalid_args` and nothing leaves. A `C` id isn't proof of a
            public channel (a newer private channel carries one too), so before any send or write that names one, and
            before any read that names one while `privateSearch` is off, the hub asks Slack's `conversations.info` and
            lets the call leave only for a public channel (manifests/types.ts `publicChannel`); a channel Slack can't
            find or an answer it refuses lets nothing leave. The connection is pinned to the Slack workspace (team) of
            its first sign-in (`pinTeam`): a later sign-in to another workspace is refused `workspace_mismatch`, and the
            received token is revoked. A refused sign-in never revokes the token the connection holds (a same-token
            re-consent); any other token it received is revoked. Slack's metadata names no revocation endpoint, so the
            review names Slack's own `auth.revoke` (`bearerRevoke`, the token as a bearer, only `{ ok: true }` counts as
            revoked): detect takes it as the binding's revoke address, and a disconnect or a refused sign-in ends the
            token at Slack. A tool the policy showed leaves route 168, the read and write lists and the confirm the
            moment the policy is off, before any list. Slack's era is pinned to the 2025 protocol on every call, list
            and the sign-in's check (never probed with `server/discover`). Since T3b this connection is the brand's
            Slack, the only one: the hub names it in its accounts answer (connector `slack`), and `slack.channel.post`,
            notify-Slack, the alerts mark's brand grant, the channel list and its daily limit, Settings >
            Notifications, the ceiling's channel list and the Tools page's Slack channel all run on it
            (`hub/connectors/slack/outbox.ts` and `delivery.ts` post through `postToSlack` with the connection's token,
            after the account and channel checks). With more than one Slack connection, the brand's is the signed-in one
            with the oldest login (paused or not, so a pause stops the posts and never hands them on); one waiting for a
            sign-in never shadows one that works. Its connect time is its current login's start, so a disconnect then a
            sign-in moves it: every grant and approved card dated to the old login goes stale even if route E's row
            write was lost. A Slack connection the hub can't read drops only the Slack row from the accounts answer
            (logged); Shopify's still answers. The static `slack:workspace` account, its route 68 sign-in, its route
            table and the `oauth_mcp` machinery are gone. The system prompt names Slack in its connections line (by name
            and `teamslack_*`), never the apps line; the Slack channels line follows the connection. Rows written under
            the old `slack:workspace` id (grants, the account row) stay inert: nothing reads them as the brand's Slack,
            so they cover nothing.
  Covered:  hub/connections/slack-manifest.test.ts (detect, `auth.revoke` as the revoke address, the app, the sign-in's
            scopes and resource, a wider grant refused, the list, the defaults, hidden tools refused and gone from the
            lists once the policy is off, fixed arguments on the wire, undeclared arguments and channel types refused,
            the channel rules with and without the policy, a private `C` channel refused before a send and before a read
            without the policy, the send on Ask then On, another write on Ask first then Block, the era on calls
            and the sign-in, the workspace pin, the live-token rule, the bearer revoke),
            hub/connectors/mcp/manifests/manifests.test.ts, hub/connectors/slack/delivery.test.ts (the brand's pick, the
            connect time moved by a disconnect and a sign-in), hub/oauth/list-accounts.test.ts (a Slack read that fails
            drops only its row), hub/connections/record.test.ts (the connect time never goes back; "a confirm lasts the connection's life: a new sign-in, key, disconnect or new sign-in details keep it; a remove ends it"; another address is never a changed binding),
            server/outbox/write-safety.property.test.ts, server/notify-slack/routes.test.ts, server/api/tools.test.ts,
            server/api/tools-accounts.test.ts, server/prompt/connected.test.ts, e2e/api/connect.spec.ts,
            e2e/api/tools.spec.ts, e2e/api/notify-slack.spec.ts
  Gaps:     a brand's Slack app needs the write scopes and the connection signed in once (an ops step per brand; house
            needs Wasim). The hub's `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_TEAM_ID` are the app of
            Inhouse in Slack ("Tools: Slack" below), not this connection's, whose app is given on the connection.

Tools: Slack (Inhouse in Slack, and your own link to it)
  Path:     Plugins -> Connectors -> Slack (`#/tools/slack`); the address `/tools/slack` (the private link in Slack), and
            `/tools/slack?slack_link=<outcome>` (Slack's sign-in coming back)
  Selector: the Slack row (`[data-channel-row]`); the page's rows (`[data-slack-row]`): "Link Slack" or "Unlink", the
            switch "Inhouse in Slack" on the row "Answer in Slack", "Remove #<channel>", the button "Add a channel" (a
            menu of channels), "Try again"
  Expected: the page opens for everyone, with or without a Slack connection, and says "On", "Off", "Not working" or
            "Not set up" as the Status in its Connection column (`[data-tool-status]`). Tools has one Slack row: once
            Inhouse in Slack is set up it says On, Off or Not
            working, else "Connected <day>" while the separate Slack connection sends notices, else no row (the
            connection's own row, "Slack workspace", stays a tool). Your Slack account: Link Slack goes to Slack's sign-in
            page; back, one sentence says how it ended (linked, cancelled, expired, a guest, another workspace, taken, or
            not finished; an unknown outcome reads as not finished) and the address is `/#/tools/slack` again; then
            "Linked as <name>" with Unlink ("Not linked yet" with Link Slack before it). While Inhouse in Slack is off
            nobody can link, and the row says who turns it on.
            Inhouse in Slack: an Admin has the switch, Remove on each channel and the menu of public channels not added
            yet (a shared one is listed, not pickable, "Shared with another company"; the first 2,000; none past 30
            channels); a
            Member reads the same rows with no control (On or Off as a word). A saved change says so ("Inhouse works in
            #<channel> now.", "Inhouse doesn't work in #<channel> any more." with Undo, "Your Slack account is
            unlinked."). A save sends the whole choice at the revision read: one that lost to
            another Admin's shows the latest and says so, a refused channel says why by name. Not set up: our team sets it
            up, with no switch. On while Slack refuses the app or can't be reached: a row says so with Try again, and only
            the switch works. A change in another tab or by another Admin shows by itself. The Connection column also
            has the day, the way to the connection's own page and its website. Where Inhouse posts is in settings.md
            ("Settings: Notifications, and where Inhouse posts in Slack"). All of it shows once the settings have been read or failed, so nothing is pushed down.
            The demo does it all on invented channels:
            it starts on with #ops picked and the person linked, and linking finishes on the page; a scenario with no Slack
            reads "Not set up"; it starts again with a reload
  Covered:  e2e/slack-teammate.spec.ts, e2e/slack-channel.spec.ts, e2e/tools-list.spec.ts, e2e/visual.spec.ts and
            e2e/a11y.spec.ts (act-channel-slack, act-slack-link, pop-slack-channels),
            src/screens/tools/slack/SlackPage.test.ts (each state for an Admin and a Member),
            src/screens/tools/slack/store.test.ts, src/agent/http/slack.test.ts, src/screens/tools/list.test.ts (one row),
            src/screens/tools/connect-return.test.ts, src/shell/tool-route.test.ts, src/agent/contract/agent.contract.test.ts
            (read, save, a stale save, a shared channel, link and unlink, on the demo and the test build)
  Gaps:     no spec signs in at Slack itself (the outcomes come from server/slack/routes.test.ts on the fake Slack); the page
            can't tell an app Slack refused from Slack being out of reach (the contract says only that it isn't working)

Plugins: Connectors, Skills and Memory behind one switch
  Path:     sidebar -> Plugins (opens `#/tools`)
  Selector: radiogroup "Show plugins" (Connectors, Skills, Memory) above the open page's own h1 and line
  Expected: the switch opens `#/tools`, `#/skills` or `#/memory`; each keeps its own address, tab title and entry in the command
            palette (all are also found by "plugins"), so older links and notices still open them; Plugins stays the
            selected sidebar row on all three and on a tool's or a skill's own page; the switch doesn't move between the
            pages, and the arrow keys go on working from the page they opened; a page opened from the sidebar puts focus
            on its title; on Connectors and Skills, a card's line that is cut short (`[data-plugin-line]`) shows in full in the
            tooltip of the card's button, under the pointer and on keyboard focus, and one that shows whole has none
  Covered:  src/screens/plugin-card.test.ts (the card's line), e2e/navigation.spec.ts, e2e/ship/sidebar-sections.spec.ts, src/shell/nav.test.ts

Plugins: Memory
  Path:     sidebar -> Plugins -> Memory (`#/memory`, the team's; `#/memory/you`, the person's own); the command
            palette ("Memory", "Team memory", "Plugins"); the admins' bell; "Open team memory" on a proposed rule's card in a
            task. Settings has no Memory row. `#/settings/memory`, `#/settings/team-memory` and `#/settings/you-memory`, its
            old addresses (older answers of the agent link to the second), open it too
  Selector: radiogroup "Whose memory" (Team, Only you, each with its count); button "Add in a task"; region "Waiting for
            you" with one card (`[data-waiting]`) per proposal; regions "Team memory" and "Your memory" with one line
            (`[data-memory-line]`) per memory and its buttons "Change in a task: ..." and "Forget: ..."; switch "Learn from my
            tasks"
  Expected: one list, newest first (a memory with no date last), with no topic headings, each with who and
            when at its right ("Sam, Nov 9", "From a routine, Nov 8", "You, Nov 9" on Only you; no weekday). The pencil and the
            bin take that place when a line is pointed at or holds the keyboard, always on a touch screen. The pencil opens a new task holding "Change what you remember
            from ..." and the words; Add in a task opens one holding "Remember for the team that " or "Remember that I ".
            A rule just approved here shows and flashes even past the first fifteen. Memory is read again when the page opens or changes between Team and Only you. Loading shows quiet rows, a
            failed read says so with Retry, and an empty list says so. An old address is replaced by the new one, with no
            "page doesn't exist" and nothing left for Back to land on.
            Only you: Forget works for everyone; the switch says what off means, and off, the page offers no way to add or
            change (the agent would refuse, and says why); the picks survive a reload and Reset demo clears them.
            Team, "Waiting for you" (Admins): a card each for New, Change and Forget, with who proposed it and when. Approve
            and Reject, or Forget it and Keep it for a retirement; a rejection asks first. A small change shows its old words
            struck and its new ones marked in one sentence (a screen reader hears both texts); a bigger one, or one that
            changes a space or a line break, shows Before and After whole. Team facts holding an email, phone or street
            address carry a "Has contact details" note. A failed read says so, with Retry.
            A team rule changes only when an admin presses Approve on the exact words, whoever proposed it: a save, a
            change or a retirement from any task (an admin's own, a routine's, a shared Slack channel's) waits here,
            and the agent says who approves it, with a link to this page. It can also be decided on its card in the
            task that proposed it (chats.md, "a proposed team rule"), by the same rules. A proposed change waits
            beside the approved words, which count for everyone until an admin decides: its card names who proposed it
            and when. Rejecting one leaves the rule as it was. After approval, only an Admin sees the previous
            wording, who approved the change and when, on the rule's row. A decision counts only for what the page
            showed: if the proposal changed first, the page says so and shows it again. A card whose words change
            while the page is open stays in its place and says "Changed since you opened this"; the first press on it
            decides nothing and says what it is now. An approve names the words it approved. A rule's text with a
            character nobody can see is refused when the agent saves it, and one saved before carries a note. In a
            task, only whoever proposed a change, in a chat nobody else reads, can replace it or take it back, and
            that leaves an audit line; anyone else, an admin included, hears that a change waits, without its words.
            Each rule names who last changed it and when, and the words before the last change are kept. The admins
            get one bell a day while something waits (it opens this page and turns read once nothing does), and
            whoever proposed a rule gets one with the decision, also when an admin's Forget settles it. No line says
            how often it was used. The demo has a change, a new rule and a retirement waiting; Forget (an Admin's; a Member
            sees the rules with only the pencil) removes a line at once, with an Undo toast once it's saved (an undone
            team line waits for approval again); it survives a reload and Reset demo clears it; the page says "A new one, or a change, counts once an admin approves it." and has no
            switch for it (a brand's older choice stays stored and changes nothing)
  Covered:  e2e/settings-team-pages.spec.ts, e2e/settings-your-pages.spec.ts, e2e/settings-pages-phone.spec.ts,
            e2e/ship/memory-skills.spec.ts (S1 to S5), e2e/visual.spec.ts (act-settings-memory, act-memory-you),
            src/App.memory-route.test.ts (the old addresses, Back), src/screens/settings/menu-search.test.ts,
            src/agent/http/socket-client.test.ts (Undo after the forget's own live notice has read the list again),
            src/agent/http/answers-in-any-order.property.test.ts (a forgotten line stays away while its forget is saved),
            src/screens/settings/memory-waiting.test.ts (also an approved rule past the first fifteen), src/screens/memory/words.test.ts (the marked words),
            src/screens/settings/settings-page.test.ts (Forget's toast), server/api/memory-approvals.test.ts, server/mcp/tools/memory/personal-data.test.ts,
            server/mcp/tools/memory/pending.test.ts (the proposal, that no run of tool calls changes a rule, who reads what, the bells),
            server/mcp/tools/memory/toggles.test.ts, server/egress/approved-links.test.ts (the link to this page),
            src/screens/settings/waiting-list.test.ts (a row that changed, a press on it),
            src/agent/mock.memory-approval.test.ts (the demo)
  Gaps:     no browser test opens this page from the bell or from the agent's link (the route test covers both ways in); the ship spec doesn't show a
            routine's team fact waiting (the store's tests prove it); the contact check reads common formats
            only; when an answer holds an address the turn hasn't met, the link check looks the approvals up in `audit_log`, which has no index on `target_id`,
            so the lookup grows with the log

Skills: list
  Path:     Plugins -> Skills (`#/skills`)
  Selector: "Search skills", "Create in a task", cards in two columns under "Made by your team N", "Documents and files N",
            "Writing and design N", "Store and data N" and "Inhouse N" (the name `[data-skill-open]` opens the skill), a built-in
            skill's "Built in" (`data-built-in`), a private skill's tag (`data-sharing-tag`), "Use <name>" and "More for <name>" (Edit in a task, Delete skill) on a card, the ideas'
            "+" ("Create, <name>") under the title the brand's data gives them ("Ideas for Shopify brands", else "Ideas for you")
  Expected: the team's own skills come first, then the built-in ones by what they're for: route 79 sends each one's `category`
            from `shared/skill-category.ts` (a new built-in fails a test until it's filed there). A section with nothing in it
            isn't there. A private brand skill says who uses it beside its name: "Only you" on
            your own, "Only <first name>" on another person's (an admin sees those; a member never sees
            another person's private skill), never "Just me"; one the whole team uses says nothing, and Inhouse's say "Built in".
            A skill whose data names tools shows their logos (the demo's; the product's list names none). Under the pointer,
            with focus inside or on a touch screen, a card shows what its page offers this person: Use (not on another
            person's private skill), Edit in a task (your own, not shared) and Delete skill, which asks first. A search with
            no match offers Create in a task with the words searched for. Search filters the
            cards, ideas too, and each section counts what it found. Create in a task opens a new task holding `Create a skill that ` (the
            agent's Skill Creator makes it with the person and saves it with `skill_save`, private to them until they
            share it); who made a skill is on its page ("Made by <name>", or "a former member" once the maker's personal
            data is deleted); a suggestion's "+" (shown to anyone who can chat) opens a new chat holding
            `Create a skill that <its description>`; a press anywhere on that idea's card does the same; the product lists the eleven built-ins (PDF, Word, Spreadsheet,
            Slides, Images, Skill creator, About Inhouse, which answers questions about Inhouse itself and loads only for
            those; it names every page under `src/screens/`, every Settings page and every one-click catalog server, the closed ones as not
            available yet, so a new page or server fails its test until the skill says it; it also says where image making is
            switched off and its daily limit, and which actions always ask, and Skill scanner, which
            reads a skill as data and answers Safe, Needs a look or Not safe with the lines that decided it: the agent
            loads it before `skill_save` (Skill Creator says so), for a skill pasted from elsewhere, before sharing and
            when asked if a skill is safe, and never saves a Not safe one; its verdicts on real skills are a model's,
            with an eval set and no paid run yet, and Brand writing, which writes product descriptions, emails, ads and
            customer replies in the brand's voice from its saved facts, and names what it couldn't confirm; it shipped
            before its with/without eval, Design polish (`design-taste`), which styles a Word file, spreadsheet, plain PDF or attached deck,
            and Visual design, which builds new dashboards, pages, emails, decks and reports with numbers, so Slides now
            reads or edits an attached deck and PDF makes plain documents; both shipped after a with/without eval,
            app/evals/results/2026-12-29-design-skills.md; Visual design now also takes the person's own photos,
            attached or in the Library, before it makes or draws a picture, which no eval has run on yet), built from the plugin's `SKILL.md` files (`server/skills/built-in.ts`, a Vite glob, so a new folder
            shows up with no code change), each with a title and one plain line written for people (`WORDS` in
            `server/skills/list.ts`, sent as `title` and `line`; the file's name stays the id in links, Use and the runner, and
            its `description` is the agent's; search finds a skill by its title, id, line or that description, so "docx" works) and three short example requests
            for its page (`EXAMPLES` in `server/skills/list.ts`; the demo's sample skills carry three too), while
            the engine's bundled `dataviz` is turned off, 2026-12-05: the agent drew charts as PNGs instead of the
            answer's Mermaid block, so it is neither listed nor allowed; then the brand's own from `GET /api/skills` (read again each time the
            page opens, and after every run) with no Off badge; the PDF skill carries the team's design rules (answer
            first, a type scale, a quiet table and KPI row, one palette for charts; values from data are escaped so they
            can't become links), proposed after a side-by-side eval and awaiting Wasim's verdict
            (app/evals/results/2026-12-14-design-skills.md)
  Covered:  e2e/page-details.spec.ts, e2e/pages-polish.spec.ts (First day: an idea's Create opens the chat with the
            create-skill ask), e2e/sample-data.spec.ts, e2e/ui-round-3.spec.ts, e2e/api/skills.spec.ts,
            e2e/api/brand-skills.spec.ts, src/agent/http/skills.test.ts, e2e/ship/memory-skills.spec.ts (S6, S7, S9,
            S10), src/screens/skill-sharing.test.ts, src/screens/skills-list.test.ts (what a card offers, Delete, the sections), server/api/skills.test.ts (each built-in's category), e2e/stage2-ui-demo.spec.ts, e2e/stage2-ui-demo-phone.spec.ts,
            server/skills/built-in.test.ts, build-support/skills.test.ts, build-support/about-inhouse-skill.test.ts,
            the eval sets' own tests (evals/{skill-triggers,skill-scanner,brand-writing,about-inhouse}/)
  Gaps:     no paid run yet of the skill trigger (its design-taste and visual-design prompts included), skill-scanner, how-do-I or brand-writing evals; a brand's own skill
            saved as `brand-writing` before the name was ours stays listed and can be deleted, but no longer loads in a
            task, and its card opens our skill's page, so its text can't be read there; a team's skill can't be filed
            under a category: saving one drops its frontmatter, and nothing else keeps one

Skills: a skill's page
  Path:     Plugins -> Skills -> a skill (`#/skills/<slug>`, a link the app keeps, one per skill: Inhouse's built-in skills keep
            the plain slug and a team-made skill with the same name gets "-2"; an unknown slug goes back to Skills once
            the skills have loaded)
  Selector: link "Skills" (back; or the page of the plugin it was opened from, by name), the h1 with the icon tile and the
            description; buttons "Delete skill" (reads "Delete"),
            "Edit in a task" (reads "Edit") and "Use in a task" (reads "Use"), no menu; region "Try asking" (one
            `data-try-asking` card per example, absent for a skill with none, as every brand skill in the product); the
            "Instructions" card, only on a skill a person made (the skill's body as clean text in `article` "Instructions", without the title it opens
            with; a placeholder of the same place until it is read); complementary "About this skill": "Pages" once the
            instructions are in or have failed to load, only for a skill with reference files (a row for the instructions
            and one for each reference, `[data-skill-file]`, the open one `aria-current`), "Share with the team" (the
            switch "Share <name> with the whole team", or "On"/"Off"
            (`data-sharing-state`) for someone who may not change it, and its line `data-sharing-help`), "About" (Made
            by, Who can change it, Changed, Used), "Connectors it uses" (a row opens the connector's page), "Runs in" (a
            row opens Routines). Each part shows only when there is something to say
  Expected: turning sharing on asks first ("Share "<name>" with the team?", naming the saved version: "as saved today at
            10:42 AM"; its button is "Share") and sends route 87 with the rev of the version the page read; turning it off
            needs no question;
            the line under the switch reads "Only you can use it now." on your own private skill (the demo's Wholesale order
            summary, which keeps "Edit in a task"), "Only <first name> can use it now." on another person's, and
            "Everyone's tasks and routines use it." once shared (its maker is also told "To change its steps, stop
            sharing it first."; someone else who may turn it off is told "Turn this off and only <first name> can use
            it."); another person's private skill (an admin sees it) has no "Use in a task" and no "Try asking" cards; a team skill has no "Edit in a task"; "you" and "Edit in a task" follow the server's `madeByMe` (the reader's member
            id is the maker's), never a name match, so two people with the same name never read each other's skill as
            their own; a team skill whose maker has left (the server's `makerLeft`) shows the switch with the reason
            "Its maker has left, so it stays shared" (an admin deletes it instead) and its help line says only "Everyone's tasks
            and routines use it."; the switch is disabled while a change saves; a stale rev (409) shows the skill as the
            server has it and reads its instructions again, so the next Share sends the rev of the version on screen; on
            a phone "Share with the team" sits above the questions and instructions; a private skill's Delete says only its maker's chats stop
            using it; every one of the 12 sample skills has a full body (When to use, Inputs, Steps, Safety, What you
            get); Use starts a new task holding `Use the "<name>" skill: `; a "Try asking" card shows its question alone and
            asks `Use the "<name>" skill: <question>`, except one about a file the person has to attach (route 79's
            `needsFile`), which puts those words in a new task with focus on + and sends nothing; the Images skill's
            "About" has a "Make images" row: On, Off ("An Admin can turn this on" for a Member) or "On, but not set up for
            this workspace yet" or "On, but not working" and why the provider refused, each with who to write to, and "Open image settings" for an Admin; every built-in has three examples (route 79 sends `examples`, and
            still `example`, the first, for a tab loaded before the list; the page falls back to it); a skill a person made shows its
            instructions open under "Instructions", and a built-in one shows no instructions and no "Pages" (they are written
            for the agent; the page doesn't read them); the Pages rows wait until the instructions are
            read or have failed to load; the product reads the instructions from
            `GET /api/skills/:name` (frontmatter dropped, rendered by the same Streamdown renderer in its page look,
            with larger type; images stay text there); the page shows only the skill's own words and the fixed labels
            (U-08): a built-in's title and the line under it are the ones on its card, the header has no byline (who
            made it and when are the rail's "Made by" and "Changed" ("Today" or a date; a built-in's is the day it was given,
            in any time zone), each said once), and `/api/skills/dataviz` is a 404 (the name stays reserved, so
            a brand can't make a skill called dataviz); the page is steady from its first paint (U-07): the
            "Instructions" card (a placeholder of fixed height until the instructions are read, or "Couldn't
            load the instructions" with Retry when the read fails) and the side rail
            are there at once, so the rail never moves; route 79 sends each built-in's `updatedAt` (the same date route 84 sends), a list refresh keeps
            the instructions already read unless the list's content `version` changed (one of ours: 16 hex of a hash of
            exactly what route 84 serves, `{ body, references }`, so a same-day or reference-only edit counts and the
            day-precision date no longer decides), a second ask for a skill while its read is in flight shares it, and
            opening a skill reads route 84 once and never re-reads the list; the instructions held are for exactly the
            version the list names (a brand skill's id at its rev, not its date: an edit that leaves the date equal or
            earlier still drops them), a late page answer for a deleted skill, or for an older rev, is dropped and the
            current one read (never attached to a skill made again under the same name), and Share waits (the switch is
            disabled, and the client sends nothing) until the instructions of the listed version are on screen, then
            sends that rev (taking sharing back needs no page read); the sharing question captures the skill's id and
            rev when it opens and confirming sends only that version: if the skill moved behind the question, nothing is
            sent and the person is told it changed (the question keeps the saved time and label it opened with; a skill
            with no id or rev, the demo's, still opens it and sends no version); a refused share's undo and an older 409
            only touch the skill while it is still at the rev the write sent, so a newer rev already on screen stays; a
            no-op share (the state already asked for) is answered only at the exact rev asked, else a conflict; a
            write's answer that arrives after a newer rev is on screen is ignored, and the instructions go with an
            answer only when they are the version it was sent at (the page's read of a skill gives up after 5 passes
            with "That skill changed while it was opening" rather than wait); a read that failed shows its error on that
            skill only (going to another skill never shows it there); a chat-made skill the demo saved before skills
            carried instructions opens with some made from its description; reference files (U-09, `references` on route
            84: path, title and text; a built-in's are `references/**/*.md` beside its SKILL.md in path order with
            frontmatter stripped and licence and notice files left out, titled by their first heading without its markdown; a brand skill's come with U-09b)
            are one row each under "Pages", and opening one shows it in the card in place of the instructions, under its
            own title: one at a time, rendered like the instructions and built only while it is open, a reload is back at
            the instructions, and a skill with none shows no "Pages" (the demo's Reorder check, a person's skill, has
            three: Supplier terms, Seasonal demand and Stock alerts) and shows no "Works from" and no stage tag (Stage 1
            M2-I; the demo too since decision A13) and no "Used" when there is none; "Made by a former member" shows
            when the maker's personal data was deleted; "Who can change it" says "<maker> and admins" for a brand skill
            ("Admins" once the maker's data is deleted) and "Inhouse" for ours; Edit in a task opens a new task holding
            `Change the "<name>" skill: ` with the caret after it (the demo saves the change and dates it); Delete skill
            asks in the page's own window (Cancel keeps it and gives focus back to Delete), then deletes at the skill's rev, goes back to Skills and says so; a concurrent deletion keeps the
            skill out of the list, and a refused deletion preserves any other skills refreshed while it was pending;
            another member (and, after maker deletion, non-admin members) sees neither; ours have no Edit, Delete or
            Versions; the demo's sample skills, routines, tools, Activity, bell and Library promise no act the product
            can't take (no drafted email, purchase order or ticket reply; the reorder, late-order and ticket skills find
            and suggest), and name no stage; skill caps (S-34, `shared/protocol/skill-caps.ts`, one set of numbers and
            words for the server, the page and the demo): the team shares at most 25 skills and each person keeps at
            most 10 private ones (a private skill never counts against the team's 25, and another person's never against
            yours); a skill's instructions are at most 24,000 characters; a chat or routine run carries the team's
            skills plus its person's own private ones, at most 384 KiB together (names, descriptions and instructions),
            checked when a skill is saved and when it is shared (sharing also checks every person's run, since the
            team's skills ride in all of them); a refusal names the cap, the number and what to do ("Your team already
            shares 25 skills, the most it can have. Delete a shared skill, or switch one back to private, then share
            this one."; "You already have 10 private skills, the most one person can have. Delete one, or share one with
            the whole team, then try again."), and the switch stays where it was; deleting a skill, or moving it between
            private and team, frees its slot at once; skills made before the new caps stay and keep working, and a
            person already over 10 private skills can change what they have but not add
  Covered:  src/agent/sample-words.test.ts, e2e/page-details.spec.ts, e2e/ui-round-3.spec.ts,
            e2e/api/brand-skills.spec.ts, src/screens/skills.test.ts, src/screens/skill-page.test.ts, src/shell/route-sync.test.ts,
            src/agent/mock.brand-skills.test.ts, src/agent/http/skills.test.ts, server/brand-skills/store.test.ts,
            e2e/ship/memory-skills.spec.ts (S9, S10), src/screens/skill-sharing.test.ts, e2e/stage2-ui-demo.spec.ts,
            e2e/stage2-ui-demo-phone.spec.ts, e2e/skill-references.spec.ts, e2e/skill-references-phone.spec.ts,
            e2e/real/skill-page.spec.ts, e2e/api/skills.spec.ts, server/api/skills.test.ts,
            server/skills/built-in.test.ts, build-support/skills.test.ts, src/screens/skill-read.test.ts,
            src/agent/mock.upgrade.test.ts (visual states `act-skill-loading`, `act-skill-references`,
            `act-skill-reference-open`), server/brand-skills/skill-caps.property.test.ts,
            shared/brand-skills.property.test.ts

Usage
  Path:     account menu -> Usage (it isn't in the sidebar; the palette lists it)
  Selector: month picker, daily bars
  Expected: totals agree in every breakdown; bars are one tab stop with arrow, Home and End; the chart keeps the
            whole month's axis, so each day with data is one bar a day wide and later days stay empty; the labels
            (day 1, day 8 and the month's last day, as "Dec 8", never all capitals) sit at their own days; the limit
            bar takes the warning color from the alert level and the danger color at the limit; a count of questions
            or runs has its thousands separator; a cap below spend shows the capped state; with no limit set this month's limit line says "No limit set" over an empty bar
            (src/screens/Usage.months.test.ts); product loading waits (`Loading usage.`) and failed reads show `LoadError` with Retry;
            the picker lists every month with usage, and an earlier month is read the first time it's picked (the same
            loading and error words, under the picker), once even if it's left and picked again meanwhile;
            this month's cap note says Admins get a notification at the alert level, and the alerts channel a
            post when one is set;
            `usageSummary` uses the real month length from `monthKey` and guards empty `daily` arrays and `$0` caps
            without `$NaN`; a finished month that closed with under $0.25 left (new work is refused from there) says
            "Reached your $150 limit", and no finished month says that nothing was paused. In the product a routine's turn (a turn in a chat the Inhouse system owns) counts as a job
            run: Jobs run counts it (one run per chat, so a run that parks on a question and resumes is still one run,
            while its spend counts every turn). The Job tab lists one row per routine with its spend and runs in
            each month it ran, keeping the name after the run details expire. The
            routine's chat counts as a task (Tasks = Questions asked + Jobs run when each person's chat holds one
            question), and it is not a question. The Person tab adds one row, "Inhouse agent's own jobs" ("Store check
            and routines"), for the spend and tasks no person's row holds, so it adds up to the month as Model does; the Model tab puts each model call under the model it
            ran on, so a helper's or a side call's cost shows under its own model, not the turn's, with its number of questions (never a mode: two modes can run one model; no count when only routines ran on it); the product has no Tool
            tab (the demo keeps it)
  Covered:  e2e/app.spec.ts, e2e/page-actions.spec.ts, e2e/edge-cases.spec.ts, e2e/api/usage.spec.ts,
            server/usage/api.test.ts, src/lib/product-flow.test.ts, src/state/usage-summary.test.ts,
            src/screens/Usage.months.test.ts (the day labels' places, a one-day month, the limit bar's color), src/screens/usage-rows.test.ts, e2e/real/library-on-demand.spec.ts (an earlier month's one read)
  Gaps:     runs whose slots had already expired before usage stored routine IDs remain under "Other routines";
            a turn settled before the split was kept shows
            whole under the model it started on
