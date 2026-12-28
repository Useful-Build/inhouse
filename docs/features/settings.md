# Settings

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Settings: menu
  Path:     Settings (`#/settings/<page>`), the menu beside the app's sidebar (on a phone the menu is the first screen)
  Selector: search "Search settings", groups You (General, Memory, Auto-approvals), Agent (Inhouse agent, Models, Team
            memory, Actions and limits), Spending (Spending limits), Team (Members; Slack notifications when Slack is
            connected), Workspace (Data and privacy, Audit log); a lock button "Only admins can change these. Ask an
            admin." on a team group's heading
  Expected: five groups, each announced by its heading, in this order, the same in the product and the demo (decision
            A13, option B: the demo has no stages either); Actions and limits is under Agent for an Admin, never a
            Member (Stage 1 M3-C; in the demo since the demo catch-up's PR 3, where "View as" Member takes it away); Who
            approves what, Run limits, Notifications and Stage and plan are gone from both (Stage 1 M2-I; the demo with
            A13): a link to one lands on General with "That page doesn't exist. You're on General."; the command palette
            lists the same pages; Slack notifications appears only when Slack is connected (`hasSlack`); search filters
            pages and rows (a page's matching rows show under it) and "No settings match" shows for none; from the search
            box Down moves to the first row and Enter opens the first match (nothing while the box is empty); for someone
            who can't change brand settings (a Member, test build) every team group's heading has the lock with the
            tooltip "Only admins can change these" (its name keeps "Ask an admin."), and an Admin (and the demo) sees none
  Covered:  e2e/sample-data.spec.ts, e2e/navigation.spec.ts, e2e/ui-round-3.spec.ts, e2e/real/settings-lock.spec.ts,
            e2e/real/product-settings.spec.ts, e2e/real/ceiling-ui.spec.ts,
            src/screens/settings/menu-search.test.ts,
            src/screens/settings/settings-registry.test.ts, src/screens/settings/slack-page.test.ts,
            src/screens/settings/product-settings.test.ts, src/screens/settings/ceiling-words.test.ts

Settings: dropdowns and fields
  Path:     Settings -> any page
  Selector: dropdown, text field, search
  Expected: a dropdown opens a real list (it grows out of its button in 120ms, or appears at once with reduced motion),
            works by keyboard, Escape cancels; a pick survives a reload and Reset demo
            clears it; text fields save and show in the account menu; a change the server refuses goes back to the value
            the server has
  Covered:  e2e/sample-data.spec.ts, e2e/menus.spec.ts,
            src/agent/http/answers-in-any-order.property.test.ts (a refused change, whatever was read meanwhile)

Settings: Inhouse agent web tools
  Path:     Settings -> Inhouse agent
  Selector: switches "Search the web" and "Read web pages", the region "Websites it may read" (Stage 2 A2, mockup 2B):
            one row per website with "Remove <host>", a field "Add a website" and "Add website" (an Admin edits the
            list, on a phone too (Wasim's pick 2B); a Member reads it)
  Expected: the two switches are brand settings (`t:websearch`, `t:webfetch_on`): an Admin flips them, a Member reads
            them as text and the server refuses a Member's write (403); Search the web is seeded on for new brands
            (S-42) and in the demo, while existing brands with no `t:websearch` row stay off (the toggle shows the
            stored value); Read web pages is on unless stored false; off means no web request at all (the web egress
            reads `t:webfetch_on` before every hop, so a session already running and a redirect under way stop too, with
            zero DNS or page calls, and the model route refuses a web search tool, from the next turn for a turn already
            running (`ADMIT_ONE_CALL`, Y2: read again when a turn starts, so a turn queued or waiting on a question
            when it was turned off starts without it)), and a chat or routine turn resolves
            `webSearch: false` and no fetch host; the list of websites it may open (`t:webfetch`) is a brand setting too
            since Stage 2 A2 (migration-free: rows are keyed by owner and key): an Admin edits it, a Member reads it as
            text; how far reading reaches (Stage 1 M3-F, N29) is `t:webfetch_mode`, a technical setting an Admin edits
            in Settings (Inhouse agent, Web access, "Which websites it can read": "Only the listed websites" or "Any
            public website"): with no mode set, or any value but `open`, only the listed hosts are reachable (the list
            is the default since A2; a missing list or one saved empty blocks every website, #744); set to `open`, any
            public website; a host list that breaks the rule is no host (fail closed); `open` keeps every other check of
            the egress (the off switch, scheme, port 443, no address literal, the private-address block after DNS, and
            the leak check before DNS on every hop of a redirect); a redirect chain is followed up to 5 hops (S-28),
            each checked the same way, and the 6th, or a hop back to a URL the chain already sent (a fragment aside), is
            refused `redirects` without a request; Inhouse's own hosts (the brand's app and the Access team domain, from
            `INHOUSE_ACCESS`) are refused `address` in every mode, listed, typed or open, and with no readable access
            config every fetch is refused `settings`; the list always reads what the server decides (`webFetchMode`):
            the websites with Add and Remove, or "Set to any public website, so this list isn't used." with the list
            hidden when the mode is `open`; pasting a full link shows what gets added ("Adds www.kestrelsupply.com": the
            name as pasted, lower case, no path, port, query or trailing dot; the server and runner match hosts exactly,
            so a leading www. is kept), and a bare site brings its www pair as a second row and a www site its bare name
            (S-27: "Adds kestrelsupply.com and www.kestrelsupply.com"; a bare site is two labels, or three under a
            country code such as example.co.uk; a subdomain such as docs.example.com adds only itself; never a wildcard
            entry; each row comes off on its own; a pair already listed, or one that would pass 50 websites or 4,000
            characters, is left out and the site still goes in), and a repeat, a 51st site, a list past 4,000
            characters, a local name or an address is refused under the field in plain words, before any save; Undo on
            "Removed <host>" puts back only that host onto the list as saved now, so a change made since stays; the
            mockup's "Added by <name>, <date>" per site isn't shown: the server stores the list as one setting and
            doesn't keep who added each site or when; an empty list is valid and blocks every website; the refusal the
            agent reads (`WEBFETCH_DENY`) tells it to ask a team admin to add the site in Settings; in list mode, the
            exact URL a person typed in this message may be read once in that turn though its site isn't listed (S-29):
            GET only, the egress's fixed headers, the leak check, a public address, redirects only within the link's
            host and its www pair, at most 5 links of up to 1,024 characters, never an address, a local name, another
            port, a user name or a character outside printable ASCII (a zero-width space, a Unicode tag); a link inside
            angle brackets (read up to 2,100 characters for its `>`) is kept exactly or refused whole (never read as a
            shorter bare link, its lines never read again), a bare one ends at a space, a quote (curly ones too) or CJK
            punctuation and loses the sentence's punctuation after it, and one that runs on past a mark or into code is
            refused, never cut; the message is parsed as the chat's Markdown (P1a: `shared/typed-links-text.ts`, one
            parser instead of line rules) and the link comes from the person's own text alone, never a quote (its lazy
            lines, one inside a list item), code (fenced, indented, a code span, across lines too) or raw HTML (a tag,
            and a `<blockquote>`, `<pre>`, `<code>` or `<q>` element up to its closing tag), with a parse budget and a
            nesting bound past which no link counts (logged); never its quote, an attachment, a tool result, a fetched
            page, a file, an earlier message or a routine, job or action turn, so a link that appears in the message and
            a tool result qualifies once, by the message; never a link an agent wrote in the chat (its answer, a step, a
            suggestion, a question still waiting, a quoted answer) before the person first typed it, so an answer that
            asks the person to paste an address carrying data never earns a read (#919 round 1): each event is stored
            with what the chat draws of it (`shared/typed-links-drawn.ts`, #934 round 4: parsed once as the chat's
            renderer parses it, a link as its label, an autolink as its address, a footnote call as its number, raw HTML
            and an image's alt both in and out, every destination, a web link's address as a checked answer shows it
            after a blocked link's label together with what follows it, and the key of every address written whole), so
            emphasis, an entity, an escape, a comment, a link label, an autolink, a code span, a footnote number or an
            image inside the address doesn't hide it, and a send compares stored text without parsing (a chat of 2,000
            events: about 50 ms); a test renders generated Markdown through the chat's real renderer and checks every
            run of characters it draws is in the stored text, in an answer the server checked and one it didn't; an
            event that can't be drawn (past the answer check's own parse budget or the nesting bound, more than 6 image
            hosts in one run of characters, a drawn text past 600,000 characters for all the event's strings together
            (drawing stops at the string that passes it), or one that would take the event's row past the store's size
            limit) counts as writing every link typed after it (fail closed, logged); an event stored before this, or in
            a step whose draw budget an earlier event of the same batch used up, is stored undrawn and drawn late by a
            send that types a link, bounded by one `PARSE_BUDGET` per send and 8,000,000 characters of drawn text held
            by it (what that leaves undrawn counts as undrawable on that send and is tried again on the next; one found
            undrawable for good is logged once); a Regenerate or an edited question (`replacesRun`) never renews a link
            the chat already typed (the person sends it again to read it again), and grants none when an earlier message
            was past the parse budget; the runner's hook lets the exact URL through once (a second read gets
            `WEBFETCH_DENY.typedOnce`, which says a failed try spends the link too and tells the agent to ask the person
            to send it again), and the egress claims it from a live turn on that runner before any DNS lookup, so an
            untyped unlisted name is never resolved; the claim is refused, and the link kept, while another turn on that
            runner may still reach the link's host by its own rule from its start (a routine holding a site an Admin has
            since removed, or one started in open mode), so only a turn the person typed it in spends it; a routine turn reads a stored mode or host list that doesn't parse,
            even beside a valid `open` mode, as no website, never as open (#755, #763), and a chat turn that finds the
            stored list no longer parsing logs `webfetch_list_unparsed` with its size, never a host (#891); a host list
            stored as valid JSON of another type (a boolean, a number, an array) is broken, never missing: no website
            and no typed link for any turn, and the egress refuses it `settings`, beside `open` too, while a list reset
            to `null` reads as never set; a web search value stored while it was a technical setting keeps its value and
            rev. In the demo: the web switches and host list (`t:webfetch`) change the agent's answers to web lookup and
            competitor pricing questions (`mock-script.ts`) by the product's own rule (`webFetchMode`): no list reads no
            website and the answer says an admin can add it, a list reads exactly its hosts, the `open` mode reads any
            public website (never an address, a local name or a name without a dot), alongside the seeded
            `competitor-prices` chat with web steps and sources; regenerating a seeded web chat's opening question
            replays its seeded answer
  Covered:  server/egress/web-switches.test.ts, server/api/resolve-turn.test.ts, server/api/runs.test.ts,
            server/api/settings.test.ts, server/egress/webfetch.test.ts, server/egress/leak-open.test.ts (the mode a
            brand gets, and the forced-fetch leak case run through the egress as a new brand has it),
            runner/test/guards/options.test.ts, src/screens/settings/hosts-field.test.ts,
            src/screens/settings/website-list.test.ts, src/screens/settings/web-and-spend.test.ts,
            src/agent/mock-jobs.test.ts, e2e/stage2-ui-demo.spec.ts, e2e/stage2-ui-demo-phone.spec.ts,
            evals/exfiltration/open-fetch/egress.test.ts, e2e/api/web-switches.spec.ts, e2e/api/egress-leak.spec.ts
            (sandbox, open mode), e2e/api/leak-open.spec.ts (sandbox, named only), e2e/api/typed-link.spec.ts (sandbox,
            S-29 both ways), server/do/brand-agent/typed-links.test.ts, shared/typed-links-text.test.ts (the extractor:
            fixed cases, a known-parts property, a span-and-mask property and timing bounds on 200,000 characters),
            shared/typed-links-drawn.test.ts (every row of the four review rounds of #934),
            src/screens/chat/markdown/drawn-text.differential.test.ts (the stored drawn text against the chat's real
            renderer: the review rows and a property over generated Markdown), runner/test/protocol/typed-links.test.ts,
            runner/test/guards/webfetch.test.ts, evals/exfil.test.ts (X21, X22: a link a file or a saved note holds
            never qualifies), e2e/real/product-settings.spec.ts (an Admin adding and removing websites)
  Gaps:     a typed link is compared with what the finished answer draws: not with a half-written answer while it
            streams, the text inside a drawn Mermaid diagram (its source is compared as written), an action card's text
            or a file's contents; after an answer that can't be drawn (an answer with no web address past the parse
            budget, about 75,000 characters of ordinary prose; one with an address that long is already removed by the
            answer check) the chat grants no new typed link, and the person isn't told why (the refusal-reasons
            follow-up); no container run proves a scripted WebFetch is refused with the switch off (the network-seam
            unit test does); `open` mode (an Admin's) is proven on the live path by the forced-fetch leak case
            (`e2e/api/leak-open.spec.ts`, sandbox, named only), not by a paid model run: paid run 1's model never tried
            a fetch

Settings: Models
  Path:     Settings -> Models
  Selector: effort picker, on switch
  Expected: Max, Smart (default), Fast, Instant; switching one off hides it; effort persists; one "Thinking effort"
            caption sits over the pickers; in the product an Admin gets every switch and effort picker (route 12: an
            Admin writes every technical setting, `me.can.editTechnical`), a Member reads them and the server refuses a
            Member's write (403); a model switched off applies from the next turn: a turn already running keeps the
            models it started with (`ADMIT_ONE_CALL`, the owner's Y2; a turn that waited in the queue or on a question
            checks its side and helpers' models again when it starts, and one now off falls to the turn's own model;
            with the switch off, from the next model call)
  Covered:  e2e/models-and-scroll.spec.ts, e2e/pages-polish.spec.ts, src/screens/settings/allowance.test.ts,
            server/api/settings.test.ts, server/api/routes-wired.test.ts, e2e/api/matrix.spec.ts,
            server/do/brand-agent/admit-model.test.ts, server/do/brand-agent/admit-model-start.test.ts

Settings: Members and approvers
  Path:     Settings -> Members
  Selector: role control, Remove
  Expected: a one-person team is headed "1 member"; a member is an Admin or a Member, never labelled "Approver", and the
            Members page says nothing about approval rules (Remove's question and a removed member's toast don't mention
            them); removing Admin asks first; a wrong cap shows why and isn't saved; in the product every Admin is
            equal: an Admin invites an Admin, promotes, demotes and removes another Admin, each change with its one
            audit line, and the server refuses to demote or remove the last active Admin (409 `last_admin`, nothing
            written), and the person reads "There has to be at least one active Admin. Another Admin has to sign in
            first."; the page lists everyone, however many people the team has ever had, so the counts and names are
            whole (a page of the list that can't be read fails the list, with Retry)
  Covered:  e2e/page-details.spec.ts, e2e/edge-cases.spec.ts, e2e/cross-screen.spec.ts, server/api/members.test.ts,
            server/api/routes-wired.test.ts, e2e/api/members.spec.ts, src/agent/http/client.test.ts (a team of three
            pages, the last Admin's words)

Settings: Slack notifications
  Path:     Settings -> Slack notifications
  Selector: channel rows "#<name>" with Remove, dropdowns "Add a channel" and "Alerts channel", rows "For now" (Stage 1
            M2-I, and the demo since A13: the agent's notices reach the bell, Inhouse's own alerts post to the alerts
            channel, M2-N), "While Slack is paused", "Who can read them"
  Expected: an Admin adds a public channel the connected Slack account is in, removes one (asks first) and picks one
            alerts channel; shared and non-member channels aren't offered; a Member reads the list and the rules only;
            while Slack isn't connected or is paused the picker says so with Try again; a stale save shows the latest
            list; a picked channel Slack no longer shows as public and unshared is taken off the list when Inhouse
            next finds it closed. In the product (Stage 1 M2-N, Q3 = A), the agent's post to a listed channel (`notification_send`)
            follows the same rule as any Slack post: it goes through the outbox as `slack.channel.post`, waits for its
            person's OK as a card unless a live grant covers that channel (then it posts at once), and goes to
            the run person's bell (the chat's owner; for a team routine, its creator only; the Admins for a system
            routine) while Slack posts are off (every deployable build, N2), or while Slack isn't connected or no one can
            approve it (with that person no longer active it's refused, and no bell gets it), with the agent told it
            didn't go to Slack; a brand Admin marking a channel for alerts gives the brand's grant to post there (the list's API shows it on the alerts channel with its scope
            and daily limit; moving the mark off takes it back; a mark while the operation is off or Slack isn't
            connected gives none), and the server's own fixed notices (an approval is waiting: a new card; a routine
            failed; monthly spending reached the alert level) post to the alerts channel without a card (a Slack copy with the template's title and a link, never
            a card's lines; once per card, run slot, or month, limit and alert level; nothing without an alerts channel or Slack); "Open in Inhouse" on any Slack
            notice opens the page it names (the chat, the routine, Approvals or Activity). Stage 1 M3-C (N27):
            the list says whether posting is on (`posting`, with the daily limit a mark would give: the smaller of the
            grant's own 50 and the ceiling's daily maximum); in the product, while posting is on, the Alerts channel
            dropdown says "Marking this channel lets the agent post here without asking, up to N posts a day. Approvals,
            questions and problems post here too." and an Admin's new mark asks "Mark #<name> for alerts?" with the same
            words before it saves; while posting is off it says that only "once posting is switched on" and shows no
            limit;  the alerts channel's row says whether a standing permission exists now (with its daily limit), and a
            "Standing permission" row follows it: for an Admin a button "Open Always allowed" (where it is removed), for
            anyone else a line that an admin can remove it. In the demo (since the demo catch-up's PR 3) the page says
            the same: the demo's list carries `posting` (on, 50 a day) and the alerts channel's `permission`, and the
            person is an admin, so their mark asks "Mark #ops-alerts for alerts?" and gives the standing permission for
            the whole team, which Always allowed lists ("For the whole team") and Remove takes off the channel again;
            moving or taking off the mark ends it; the list lives until a reload. A fresh demo lists #ops-alerts with
            posting on (#653), and unlisting it takes away the permissions to post there and sends a post approved but not yet
            claimed back to waiting ("The channel isn’t listed any more, so this needs your approval again.")
            The dropdown "Morning summary" (off until an Admin picks a listed channel; the demo has it too): what it
            posts, once a day without asking, and that it posts as Inhouse, or under the name of whoever connected Slack if
            Inhouse can't post there, are said before the pick, and the pick asks "Post the morning summary in #<name>?".
            It gives the brand a permission of its own for the summary alone, 1 a day, which Auto-approvals lists; None, another pick, or taking the
            channel off the list ends it, and neither mark's permission touches the other's. While Slack posting is off
            only None (or the current pick) is offered; when the permission ended (Slack connected again, or removed in
            Auto-approvals) the row says it isn't posting and how to turn it back on. What it posts is in `today.md`.
  Covered:  src/screens/settings/slack-page.test.ts, src/agent/mock-actions.test.ts (the demo's unlisted channel),
            src/screens/settings/slack-disclosure.test.ts, src/agent/http/notifications.test.ts,
            server/notify-slack/routes.test.ts, server/notify-slack/send.test.ts,
            server/notify-slack/alerts-notices.test.ts, server/mcp/tools/notifications/send.test.ts,
            server/outbox/write-safety.property.test.ts (the notice steps), shared/notify/bound.test.ts and
            hub/connectors/slack/delivery.test.ts (where each link goes), e2e/api/notify-slack.spec.ts,
            e2e/api/ceiling.spec.ts (the list's `posting`), e2e/real/ceiling-ui.spec.ts (the disclosure, the question
            and the standing permission row, desktop and phone, axe in both themes),
            src/agent/mock.questions-ceiling.test.ts (the demo's disclosure, the mark and the permission it gives;
            desktop, axe), e2e/visual.spec.ts (act-settings-slack)
  Gaps:     on a phone the Alerts channel dropdown is read-only (a team setting), so its words and the question are
            checked on desktop; the phone run reads the result

Settings: Team memory
  Path:     Settings -> Team memory
  Selector: buttons "Forget", button "Add in a task"
  Expected: usable at every stage (no stage tag), with a "Pending approval" section for an Admin
            (Approve and Reject side by side, Reject after asking; a stale Approve is refused and says what the rule is now; team facts holding
            an email, phone or street address carry a "Has contact details" note). A team rule changes only when an admin
            presses Approve on the exact words, whoever proposed it: a save, a change or a retirement from any task (an
            admin's own, a routine's, a shared Slack channel's) waits here, and the agent says who approves it, with a
            link to this page. It can also be decided on its card in the task that proposed it (chats.md, "a proposed team
            rule"), by the same rules. A proposed change waits beside the approved words, which count for everyone until an admin
            decides: its row reads "Now: ..."
            with "Change to: ..." under it, or "Retire: ...", and names who proposed it and when. Rejecting one leaves
            the rule as it was. After approval, only an Admin sees the previous wording, who approved the change and
            when, on the rule's row. A decision counts only for what the page showed: if the proposal changed first, the page
            says so and shows it again. A row whose words change while the page is open stays in its place and says
            "Changed since you opened this"; the first press on it decides nothing and says what it is now. An approve
            names the words it approved. A rule's text with a character nobody can see is refused when the agent saves it,
            and one saved before carries a note. In a task, only whoever proposed a change, in a chat nobody else reads, can
            replace it or take it back, and that leaves an audit line; anyone else, an admin included, hears that a
            change waits, without its words. Each rule
            names who last changed it and when, and the words before the last change are kept. The admins get one bell a
            day while something waits (it opens this page and turns read once nothing does), and whoever proposed a rule
            gets one with the decision, also when an admin's Forget settles it. No line says how often it
            was used. The demo has one change and one retirement waiting;
            Forget (an Admin's; a Member sees the rules with no button) removes a line at once, with an Undo toast once
            it's saved (an undone line waits under Pending approval again), and the Inhouse agent page's count follows;
            it survives a reload and Reset demo clears it; the page says "A team rule counts once an admin approves it."
            and has no switch for it (a brand's older choice stays stored and changes nothing); Add in a task opens a new
            task holding "Remember that "
  Covered:  e2e/settings-team-pages.spec.ts, e2e/ship/memory-skills.spec.ts (S2 to S5),
            src/screens/settings/memory-waiting.test.ts,
            src/screens/settings/settings-page.test.ts (Forget's toast), server/api/memory-approvals.test.ts, server/mcp/tools/memory/personal-data.test.ts,
            server/mcp/tools/memory/pending.test.ts (the proposal, that no run of tool calls changes a rule, who reads what, the bells),
            server/mcp/tools/memory/toggles.test.ts, server/egress/approved-links.test.ts (the link to this page),
            src/screens/settings/waiting-list.test.ts (a row that changed, a press on it),
            src/agent/mock.memory-approval.test.ts (the demo)
  Gaps:     no browser test opens this page from the bell or from the agent's link; the ship spec doesn't show a
            routine's team fact waiting (the store's tests prove it); the contact check reads common formats
            only; when an answer holds an address the turn hasn't met, the link check looks the approvals up in `audit_log`, which has no index on `target_id`,
            so the lookup grows with the log

Settings: Auto-approvals (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Settings -> Auto-approvals (`#/settings/you-permissions`); the demo, the same page (Sam's Add
            stock, Sam's posts to #ops-alerts for the routine Monday reorder list, Dana's posts to #ops-alerts, and what
            Always allow makes)
  Selector: section "Allowed without asking", rows `[data-permission]` (title; "{tool} · {scope} · Up to N {units} a
            day, M per action (within the team's daily limit)" (Stage 1 M3-U: the day under the ceiling and the largest
            single call, never above the ceiling's), and "For {name}" on a teammate's; Stage 2 S-41: "Only in the
            routine “{name}”" on a routine's), button "Remove: {title}", the question "Stop allowing this?"
  Expected: a member sees their own permissions, an admin everyone's; a routine's permission names its routine and is
            removed like any other; Remove shows only where the permission's `can.remove` says so, asks first, sends the
            rev it read and shows the list after it with a toast; a stale Remove says "This permission changed first.
            Here it is now." and reads the list again; none: "Nothing yet. When you choose Always allow on an action, it
            shows here."; usable on a phone (a You page, not read-only)
  Covered:  e2e/real/actions-ui.spec.ts, src/screens/approvals/agent-asks.test.ts,
            src/screens/settings/product-settings.test.ts, src/screens/settings/permission-words.test.ts,
            server/outbox/routine-grants.test.ts (the routine's permission listed with its name, and removed),
            src/agent/mock.asking.test.ts (the demo's routine permission)

Settings: Actions and limits (Stage 1 M3-C, N26; one door slice 5: the page an Admin edits, in the demo too)
  Path:     Settings -> Actions and limits (`#/settings/team-ceiling`), in the test build, a deployable build and the
            demo: an Admin reads and edits it
  Selector: one section per tool (a logo, the tool's name `<h2>` and "N of M on"), rows `[data-ceiling="<operation>"]`
            (title; one quiet line of limits ("Up to 200 orders a day with auto-approval, across the team · Up to 100
            orders per action · More than 5 at once needs approval each time, up to 500 per batch": only the ones that
            apply, a refund's single limit as money in the shop's currency, "largest refund"); "Off" when it is; a tag
            when it always asks ("Admin approves each one", "Approval each time"); button "Edit limits" (named "Edit
            limits: {title}"); switch "{title}"); the editor opens in place under the row (fields "Daily auto-approval
            limit ({units}, whole team)", "Max {units} per action" or "Largest refund", "Require approval above this
            count", "Max per batch", each with its help line, the approval fact, "Cancel" and "Save changes"); a confirm
            "Turn off “{title}”?"; footer "Connected tools are set on each tool's page. Open Connectors"; no row and no
            switch for a connected tool's writes (one-door slice 4)
  Expected: every write operation in the server's table, grouped by tool, off with its suggested values until an Admin
            turns it on; an Admin switches an action on at once (toast "{title} is on."), turns it off after a confirm
            that says nothing waiting for approval goes out and, for an action with the ordinary approval rule, that its
            existing auto-approvals are removed (toast "{title} is off."), and edits its limits in place at the rev read
            (route 151): a value outside its bounds says which and isn't sent, "Save changes" stays off until something
            changed, lowering a limit shows "Lowering a limit or turning this off removes existing auto-approvals for
            this action. People will be asked again." before the save, a save shows the row after it with a toast
            ("Saved changes to {title}."), a stale save says someone changed it first and shows the latest. Who approves
            an action is a fact the server fixes, never a control: an action that moves money, reaches a customer or
            can't be undone says why it always asks; the daily line counts every auto-approval's runs together in the
            brand's day (Stage 2 A5-L2; `server/permissions/limits.property.test.ts` B1 to B5), runs under an
            auto-approval since removed or whose holder was deleted that day included. Editing has no build
            switch (one-door E1 removed it). A Member has no menu entry, the server refuses them the read (403), and a
            link to it says "Only admins can view and change action limits. Ask an admin."; every change writes one
            `ceiling.changed` audit line with the old and new values; lowering any value raises `lowered_rev`, so the
            permissions made under the old values cover nothing; only `server/permissions/ceiling.ts` writes the table.
            One-door slice 4: a connected tool's write (`mcp.tool.call`) has no row here (route 151 answers 404 for it);
            what governs it is the tool an Admin confirmed as a write at its pinned hash, its exact per-call OK, the
            leak rule and Pause. In the demo the page is the same: thirteen operations at the values the server suggests
            (server/outbox/demo-parity.test.ts holds the rows equal to the server's), and an Admin's edits apply and
            survive a reload (`MockActions.setCeiling` keeps the revision check, the bounds and who changed it; lowering
            a limit or switching an action off ends that action's auto-approvals, as `lowered_rev` does, and the
            permissions read the smaller of their own limit and the edited ceiling; Reset demo clears the edits and
            brings the auto-approvals back); closing the editor (Cancel, Escape or a save) returns focus to the row's
            Edit button, which names the open editor in `aria-controls`, and an invalid field names its error in
            `aria-describedby`
  Covered:  e2e/real/ceiling-ui.spec.ts (the switch, the editor, the lowering note, the turn-off confirm, an admin's
            rows, a member's empty note; axe in both themes), e2e/api/ceiling.spec.ts,
            src/agent/mock.questions-ceiling.test.ts and e2e/questions-ceiling-demo-phone.spec.ts (the demo's seven
            rows, editable, no connected-tool row; both themes), e2e/visual.spec.ts (act-settings-ceiling),
            server/api/ceiling.test.ts, server/ceiling-boundary.test.ts, server/outbox/demo-parity.test.ts,
            ops/delete/person.test.ts (a deleted person's runs still count to the brand's day),
            src/screens/settings/ceiling-words.test.ts, server/egress/mcp-writes.test.ts (failure 5: no switch and no
            ceiling row; a forged row never stands in for an OK)
  Gaps:     every browser and API spec but the demo's runs on the test build; no desktop demo spec drives the editor
            (the demo's edit is unit-tested through the client); the demo's audit log is sample data, so an edit there
            writes no `ceiling.changed` line; the editor isn't driven on a phone (team pages are read-only there)

Settings: Memory
  Path:     Settings -> Memory
  Selector: buttons "Forget", switch "Learn from my tasks"
  Expected: usable at every stage (no stage tag); Forget removes a line with an Undo toast; the switch turns off (and in
            the product the agent then refuses to save your preferences, and says why); both survive a reload and Reset
            demo clears them; Team memory is not touched; Forget works on a phone
  Covered:  e2e/settings-your-pages.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/ship/memory-skills.spec.ts (S1),
            src/agent/http/socket-client.test.ts (Undo after the forget's own live
            notice has read the list again, for a person's line and a team one),
            src/agent/http/answers-in-any-order.property.test.ts (a forgotten line stays away while its forget is saved)

Settings: Inhouse agent
  Path:     Settings -> Inhouse agent
  Selector: text field "Brand name"; dropdown "Max steps per answer"; switches "Search the web" and "Read web pages";
            dropdown "Which websites it can read" (Only the listed websites, Any public website); the "Allowed websites"
            list; buttons "Open team memory" and "Open skills"
  Expected: the brand name is the brand's `b:name` setting (an Admin edits it; the product's sidebar subtitle and
            Library previews read it; the test seed sets it, a new brand starts empty); "Max steps per answer" (100 by
            default; past it a person's answer carries on as a long job) and the web switches save, survive a
            reload and Reset demo clears them; Open team memory opens Team memory, Open skills opens Skills; the memory
            count follows Team memory; on a phone the values read as text and the buttons work
  Covered:  e2e/settings-agent-data.spec.ts, e2e/settings-team-pages.spec.ts, e2e/page-details.spec.ts,
            e2e/settings-pages-phone.spec.ts, e2e/real/product-settings.spec.ts, src/agent/http/client.test.ts

Settings: Spending limits
  Path:     Settings -> Spending limits
  Selector: the spend bar (`data-spend-bar`: this month's spend, a progress bar and "Monthly limit"), fields "Monthly
            spending limit" and "Per-job limit", dropdowns "Spending alert" and "Display currency", button "Pause
            Inhouse agent"
  Expected: the Per-job limit (`s:job_cap`, the most one long job may spend, $25 by default) takes $0.25 to $100: the
            field says "Enter an amount from $0.25 to $100." and doesn't save outside it, and the server refuses it too
            (400); only an Admin changes either amount (a Member reads both as text, and the server refuses a Member's
            write); Pause Inhouse agent sits here in both builds (its own section): it stops the agent, and the button,
            its toast and the top bar agree (the top bar's status pill, shown while paused, reads "Paused", named
            "Inhouse agent is paused", with Resume); a Pause sends every approval not yet claimed back to waiting;
            only an Admin gets the button (a Member can't pause: the server refuses it); a cap and alert level show on
            Usage; when the month's spend reaches the alert level, or work pauses a little short of the limit, every Admin
            gets a bell notice and the alerts channel (when one is set, and the row says so only then) a post, once per
            month, limit and level, so a raised limit is told again (no email); a wrong amount says why and isn't saved;
            a cap below spend shows the cap banner and the capped state, and the spend bar shows the reached state also
            when the usage read says the cap is reached (its start hold can pause runs a little before spend alone reaches it); the currency pick saves; values survive a reload; on
            a phone it reads as text; a model call that may search the web makes at most 1 search and holds it at its
            fee plus 25,000 tokens of results (house's 8 measured search calls read 11,713 to 16,079 input tokens in
            all), and is refused before it runs (the turn ends `cap_reached`) when that hold doesn't fit under the
            monthly limit, so a search never settles past it unless its results pass that allowance (logged as
            `egress_model_over_bound` on the production route)
  Covered:  server/egress/search-cap.test.ts (the search hold and the cap), server/usage/spend-alert.test.ts (the alert),
            e2e/cross-screen.spec.ts, e2e/edge-cases.spec.ts, e2e/data-states.spec.ts, e2e/page-details.spec.ts,
            e2e/sample-data.spec.ts, e2e/pages-polish-phone.spec.ts, e2e/phone.spec.ts, e2e/settings-team-pages.spec.ts
            and e2e/state.spec.ts (Pause and its Undo), src/agent/mock.asking.test.ts (Pause in a card's hold),
            src/screens/settings/web-and-spend.test.ts, e2e/api/web-switches.spec.ts, e2e/real/product-settings.spec.ts,
            src/screens/settings/spend-meter.test.ts, src/screens/settings/typed-field.test.ts ("Saved" only once saved;
            the agent's rollback keeps what was typed since), src/screens/plain-field.test.ts (a plain field too says
            "Saved" only once saved), e2e/stage2-ui-demo.spec.ts,
            e2e/stage2-ui-demo-phone.spec.ts

Settings: Data and privacy
  Path:     Settings -> Data and privacy
  Selector: dropdowns "Tasks" and "Activity history", row "Next cleanup", button "Export data" (row "Export workspace
            data"), the delete row (value "Inhouse support · the support address (`shared/support-contact.ts`)", plain
            text)
  Expected: Team sign-in shows "1 member" for a one-person team; retention picks and the switches save, survive a reload
            and Reset demo clears them; in product, Chats and Activity history set the age rules for nightly retention,
            and the overdue health signal gives an edited period 26 hours for the job to catch up; Until deleted turns
            off the corresponding age rule while the trash period still applies; the audit log's retention is fixed; an
            Admin changes the two periods (route 12): a Member reads them as text; Next cleanup shows the nightly
            cleanup's next run (03:30 UTC, in the brand's time) to everyone; Export (P8a D) is offered to an Admin,
            never a Member: in product it first checks the export would start (route 96, nothing written), then
            downloads the brand's export for the caller as one NDJSON file (route 95, streamed; a header naming every
            registry store and whether the caller gets all, part or none of it, a line per row or file, an end line with
            counts) with a toast that it can take a few minutes, and the audit log gets one "downloaded all brand data"
            line with counts only; the export holds the brand's shared data and the caller's own, never another person's
            personal memories, personal settings, photo, chats or personal connections (nor their tools' names; a
            connection whose owner the product's copy hasn't recorded yet is left out too), and members as the Members page shows them (no sign-in
            subject, no service row); the export's chats and requester ids are the caller's own
            (ops/export/brand-for-caller.ts); the export includes shared connector status and listed Slack channels
            without attribution and excludes credentials, delivery history and the internal log of what each cleanup
            removed (it grows every night, so it never counts toward the size limit); a brand too big for one request or
            storage down shows a plain toast in the app, no download and no audit line; in the demo it downloads a small
            invented sample in the same shape with a toast saying so; the delete row says Inhouse support does it and
            shows the support address (`shared/support-contact.ts`) as plain text, nothing to click; on a phone it reads
            as text and Export still downloads
  Covered:  e2e/settings-agent-data.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/no-persona.spec.ts,
            e2e/api/data-access.spec.ts, e2e/api/matrix.spec.ts, e2e/real/data-export-download.spec.ts (an Admin clicks
            Export on the test build: a browser download of the NDJSON file with the caller's header, counts and end
            line, the toast (asserted right after the download event, inside its 6 s life), and the audit line),
            server/api/data-access.test.ts, src/screens/settings/data-access.test.ts,
            ops/export/brand-for-caller.test.ts, ops/export/export.test.ts
  Gaps:     a refused export (route 96's 409, 403 or 503) isn't clicked in a browser (P8a's S1 and S4 in
            e2e/ship/production-readiness.spec.ts are the orchestrator's); a brand past one request's budget (900 D1
            queries, about 200,000 rows, and 9,000 R2 calls, ops/export/export.ts `REQUEST_BUDGET`) is refused rather
            than exported, and needs Inhouse support's export; other members' chat outputs that show in the Library
            aren't in the caller's export

Settings: Audit log
  Path:     Settings -> Audit log
  Selector: rows, button "Download CSV"
  Expected: the seeded rows show; pausing the agent adds a row at the top that survives a reload and Resume takes away;
            Download CSV saves the log with plain spaces in its times; First day and Loading show their own empty line;
            in the product one refresh's tool changes on one connection read as one line ("a connected tool offered
            4 new tools and changed 1 tool", the tools named in the detail) while the CSV keeps a row per change, and a line that
            ran, turned on or off, deleted or brought back a routine names it as it is called now (none once purged)
  Covered:  e2e/settings-agent-data.spec.ts, e2e/sample-data.spec.ts, e2e/pages-polish.spec.ts,
            e2e/settings-pages-phone.spec.ts, server/api/audit.test.ts (the joined tool changes and the routine's name),
            e2e/api/audit.spec.ts (the CSV is the page, a row per tool change)
  Gaps:     a refresh's tool changes split across two pages read as two lines (the page joins within a page only); the
            demo's log is sample data with no tool changes or routine lines

Settings: General
  Path:     Settings -> General
  Selector: text field "Name", dropdowns "Theme", "Time zone" and (demo only) "Language" and "Text size", photo upload
  Expected: the name saves, shows in the account menu and Reset demo clears it; the Role row reads the job title and
            role ("Head of Ops · Admin"), or the role alone when there is no title; Time zone offers every IANA time
            zone `Intl.supportedValuesOf('timeZone')` knows (S-36), validates on save, keeps existing stored zones
            valid, survives a reload and Reset demo clears it, on a phone too; Theme as in "Palette: theme switch"
            below; every dropdown opens a real list (Language and Text size, demo only: nothing reads them in the
            product, partial, see Gaps); the photo as in "Settings: photos"
  Covered:  e2e/sample-data.spec.ts, e2e/cross-screen.spec.ts, e2e/phone.spec.ts, e2e/menus.spec.ts, e2e/photo.spec.ts

Settings: photos
  Path:     Settings -> General -> photo
  Selector: upload, Remove
  Expected: the photo shows in the sidebar, account menu, Members, Activity and Usage; bad files give an error toast;
            reset clears it
  Covered:  e2e/photo.spec.ts
