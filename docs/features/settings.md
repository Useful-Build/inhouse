# Settings

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Settings: menu
  Path:     Settings (`#/settings/<page>`): on a computer the app's sidebar shows as its icon rail and Settings' own menu
            sits beside it; on a phone the menu is the first screen
  Selector: the "Settings" title over the search "Search settings"; Personal (Account, Auto-approvals); for an Admin,
            Workspace, admins only (General, Members; Models, Web access, Notifications; Spending, Data and privacy,
            Change history); for a Member, Workspace (About this workspace)
  Expected: Settings opens with the rail; its Sidebar button and `⌘\` expand and collapse it there for that visit only:
            how the person keeps their sidebar isn't changed, and leaving Settings brings it
            back; the Settings menu stays where it is on every page: its list and the page each
            scroll on their own with the app's slim scrollbar, and nothing around them scrolls; nothing scrolls sideways from
            1440 to 1024px, nor at 864px with the sidebar expanded, where Models' cards stand one under another and an image model's price goes under its name
            and a row whose control doesn't fit beside its words puts it under them; the menu
            is the same in the product and the demo, and the command palette lists the same pages. A Member's link to a
            workspace page opens About this workspace, and an Admin's link to that opens General. Old ids keep working:
            `team-agent` opens General, `team-ceiling` opens Shopify's page on Permissions, a memory id opens Memory
            under Plugins; an id that never was lands on Account with "That page doesn't exist." Search filters pages and
            rows (a page's matching rows show under it; a row opens its page and lights up there) and says so when
            nothing matches; from the search box Down moves to the first row and Enter opens the best match, one named
            what was typed before one that only mentions it (nothing
            while the box is empty)
  Covered:  e2e/settings-side-by-side.spec.ts, e2e/sample-data.spec.ts, e2e/navigation.spec.ts, e2e/ui-round-3.spec.ts,
            e2e/real/settings-lock.spec.ts, e2e/real/product-settings.spec.ts,
            src/shell/rail.test.ts, src/screens/settings/menu-search.test.ts, src/screens/settings/settings-registry.test.ts,
            src/screens/settings/product-settings.test.ts, src/shell/route-sync.test.ts, src/App.memory-route.test.ts

Settings: dropdowns and fields
  Path:     Settings -> any page
  Selector: dropdown, text field, search
  Expected: a dropdown opens a real list (it grows out of its button in 120ms, or appears at once with reduced motion),
            works by keyboard, Escape cancels; a pick survives a reload and Reset demo
            clears it; a typed field saves on Enter or when it loses focus, and Escape puts back what was saved; "Saved"
            shows for a moment beside a row's control once the server took it (thinking, the website choice and the theme
            show the new pick itself instead), never for a refused change, which goes back to
            the value the server has
  Covered:  e2e/sample-data.spec.ts, e2e/menus.spec.ts,
            src/agent/http/answers-in-any-order.property.test.ts (a refused change, whatever was read meanwhile)

Settings: Image Models
  Path:     Settings -> Models -> Image Models
  Selector: the switch "Make images" on the section's title; the list: "Default" with the dropdown "Default image model",
            then a row per model (`data-model`: name, what it's for, "Default" on the default's, "Make default: <name>"
            on a row that's on, shown under the pointer and with keyboard focus, the price of one image (dimmed while it's off), "Quality for <name>: <quality> <price>"
            on the three GPT Image models (Low, Medium, High, Extra high or Max) and Nano Banana (its size), a switch);
            the dropdown "Images a day" (200, 500 or 1,000) and the row "Background removal"
  Expected: a brand setting (`t:images`), on unless an Admin turns it off; a Member reads it as text and the server refuses
            their write (403). Off, `make_image` and `remove_background` refuse from the next call and say an Admin
            turned it off. A brand makes up to 500 pictures a day (Berlin time) unless an Admin picks 200 or 1,000
            (any other value is refused, and one saved before, 50 or 100, reads as 500), cut-outs included, and each one counts toward the monthly spending limit; the row says how many were made
            today (route 9's `imagesToday`). Every choice is a brand setting (`im:default`, `im:<model>:on`,
            `im:<model>:quality`, `im:day`), an Admin's, that the server reads at each call: the default makes a picture
            whose call names no model (FLUX 3.1 until an Admin picks another), each model's quality is its own and is what a call that names none gets, and a model that's off is refused
            with the ones that are on. What the agent reads of `make_image` lists only those (`tools/list`), and is word for
            word the usual list for a brand that chose nothing. Turning the default off asks which model takes over; the last
            one on can't go off. Recraft V4.1 Vector (logos and icons as SVG files, $0.08) alone is off until an Admin turns it on. The price follows the quality. Names and prices come from `shared/image-models.ts`, which a
            test holds equal to what the server uses; switched off, the list and the two rows go. Searching Settings for "image", "images" or "picture" finds
            it. A warning over the list says when it's on but not set up for this workspace
            (route 9's `imagesReady`), with who to write to. When the provider refuses a picture for the account's sake (no
            credits, a login it didn't accept, not allowed), the warning gives that reason, in open tabs
            too, until a picture works (route 9's `imageRefusal`); one bad prompt, a short outage or a refusal that
            can be one model's alone (unless it's the default model's) says nothing here. "Open image settings" elsewhere lands on this group's title
  Covered:  e2e/chat-images.spec.ts, e2e/api/make-image.spec.ts, server/mcp/tools/images/tools.test.ts,
            server/images/make.test.ts (the day's limit, 500 when none was set, which refusals are kept), server/images/refusal.test.ts (kept, served, cleared), src/screens/settings/web-and-spend.test.ts (the row's words),
            src/screens/settings/menu-search.test.ts (search, the link's landing), server/api/settings.test.ts (`imagesReady`,
            `imagesToday`), server/egress/images.test.ts (each choice as stored), server/mcp/server/index.test.ts (the list),
            server/do/brand-agent/prompt-copy.test.ts (a chat already open reads the new list),
            src/screens/settings/settings-page.test.ts, e2e/settings-side-by-side.spec.ts (the list)
  Gaps:     no eval has run with another default or a model off, so how well the agent follows them isn't measured;
            the demo's pictures are drawn ahead, so they say Muse Image 2.0 whatever is chosen;
            a refusal shows only after a picture was tried, and stays after it's put right until the next one works; no E2E
            spec opens Settings after a refusal

Settings: Web access
  Path:     Settings -> Web access
  Selector: the switch "Search the web"; the choice "Websites Inhouse may open" (Any public website, Only websites you
            list, None), which writes `t:webfetch_on` and `t:webfetch_mode`; under "Only websites you list", its list:
            one row per website with "Remove <host>", a field "Add a website" and the button "Add" (an Admin edits the
            list, on a phone too (Wasim's pick 2B); a Member reads it)
  Expected: the two switches are brand settings (`t:websearch`, `t:webfetch_on`): an Admin flips them, a Member reads
            them as text and the server refuses a Member's write (403); Search the web is off until an Admin turns
            it on (a brand with no `t:websearch` row reads as off; the toggle shows the stored value) and on in the demo and
            the test build's seed; opening websites is on unless stored false ("None"); off means no web request at all (the web egress
            reads `t:webfetch_on` before every hop, so a session already running and a redirect under way stop too, with
            zero DNS or page calls, and the model route refuses a web search tool, from the next turn for a turn already
            running (`ADMIT_ONE_CALL`, Y2: read again when a turn starts, so a turn queued or waiting on a question
            when it was turned off starts without it)), and a chat or routine turn resolves
            `webSearch: false` and no fetch host; the list of websites it may open (`t:webfetch`) is a brand setting too
            since Stage 2 A2 (migration-free: rows are keyed by owner and key): an Admin edits it, a Member reads it as
            text; how far reading reaches (Stage 1 M3-F, N29) is `t:webfetch_mode`, a technical setting an Admin edits
            here ("Only websites you list" or "Any public website"): with no mode set, or any value but `open`, only the listed hosts are reachable (the list
            is the default since A2; a missing list or one saved empty blocks every website, #744); set to `open`, any
            public website; a host list that breaks the rule is no host (fail closed); `open` keeps every other check of
            the egress (the off switch, scheme, port 443, no address literal, the private-address block after DNS, and
            the leak check before DNS on every hop of a redirect); a redirect chain is followed up to 5 hops (S-28),
            each checked the same way, and the 6th, or a hop back to a URL the chain already sent (a fragment aside), is
            refused `redirects` without a request; Inhouse's own hosts (the brand's app and the Access team domain, from
            `INHOUSE_ACCESS`) are refused `address` in every mode, listed, typed or open, and with no readable access
            config every fetch is refused `settings`; the list always reads what the server decides (`webFetchMode`):
            the websites with Add and Remove, and no list while the mode is `open`; pasting a full link shows what gets added ("Adds www.kestrelsupply.com": the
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

Settings: Task Models
  Path:     Settings -> Models -> Task Models
  Selector: a card per mode (`data-model`), Fast, Smart, Expert, as the message box orders them: the logo's house in a pose
            of its own, its switch, name and line, the one menu "Model and thinking for <mode>" (each model with a line on
            what it's good for, then Thinking as five bars from Quicker to Deeper) and "Make default: <mode>", pressed on the
            default's, which reads "Default"; the ring `[data-default-ring]`; the line "New tasks start on <default>."
  Expected: Expert runs Opus 5.6 at Extra high, Smart (default) Opus 5.6 at Medium, Fast Sonnet 5.6 at Medium, until an
            Admin picks another model (Fable 5.2 is there to pick; no mode ships on it) or effort.
            A saved effort outlives a change of model: a brand that saved High for Expert runs Opus 5.6 at High. The model
            is a technical setting (`tm:<mode>:model`: `fable`, `opus` or `sonnet`; a mode's id only looks like
            a model, so `fable` is Expert); a value with no priced model behind it counts as not set, and so does `haiku`,
            which older rows may hold. The default is saved by name (`g:mode`), Expert's as "Max", the name it had; both read
            as Expert. Instant (`haiku`) is gone: a default saved as Instant reads as Smart, a new message on it is refused
            (`model_off`) and the page reads its mode list again, and work stored on it (a queued message, an answered
            question, a job, a claimed routine run) starts on the default. Only Usage and Change history still name it. On a
            phone the message box says what each mode runs on. The cost words under a name ("Costs the most.", "Costs the least.") show
            only while the mode runs the model it ships on. A new model or effort applies from the next message: a task already going (a
            question's or an approval's answer, a check-back, a background job's next step) finishes on the model and
            effort it started with, at that model's price and ceiling. An Opus or Fable turn's `researcher`
            helper still runs on Sonnet 5.6, whatever Fast runs on; switching Fast off turns that off too. Background calls
            (a new task's name, the engine's own small jobs) run on Sonnet 5.6 whatever is on or off. Make default makes one the default for new tasks, and the
            ring slides to its card (at once with reduced motion); a default another Admin moved first is told by its shown
            name ("It's now Expert"); switching one off hides it from the message box, greys its house and leaves "Off. Nobody
            can pick it." on its card, and switching the default off asks which one takes over, each with its use, before
            "Turn it off"; the last one on can't go off; effort persists; in
            the product an Admin gets every switch, model and effort picker (route 12: an
            Admin writes every technical setting, `me.can.editTechnical`), a Member reads them and the server refuses a
            Member's write (403); a model switched off applies from the next turn: a turn already running keeps the
            models it started with (`ADMIT_ONE_CALL`, the owner's Y2; a turn that waited in the queue or on a question
            checks its helpers' model again when it starts, and one now off falls to the turn's own model;
            with the switch off, from the next model call)
  Covered:  e2e/models-and-scroll.spec.ts, e2e/pages-polish.spec.ts, src/screens/settings/allowance.test.ts,
            server/api/settings.test.ts, server/api/routes-wired.test.ts, e2e/api/matrix.spec.ts,
            server/do/brand-agent/admit-model.test.ts, server/do/brand-agent/admit-model-start.test.ts,
            server/model/catalog.test.ts, server/api/models.test.ts, server/api/resolve-turn.test.ts,
            server/do/brand-agent/asks-model.test.ts, server/do/brand-agent/{p6-seams,check-back,model-check}.test.ts,
            server/do/brand-agent/jobs/engine.test.ts, src/state/derive.modes.test.ts,
            src/screens/settings/settings-page.test.ts (the cards, the menu, the question, the notice)
  Gaps:     none known

Settings: Members
  Path:     Settings -> Members
  Selector: button "Invite someone", role control, a "..." menu with Remove
  Expected: the invite window says Inhouse doesn't email the person and that the team's sign-in (Cloudflare Access) must
            allow their work email; name and job title stop at 80 characters; "Invite to team" adds them with the Invited tag, and the toast says nobody was
            emailed; a refused invite says why once: in the window, with what was typed kept, or as a toast
            that names the person if the window was closed meanwhile; a one-person team reads "1 person" under the title; the last active Admin's role is text, not a choice; a member is an Admin or a Member, never labelled "Approver", and the
            Members page says nothing about approval rules (Remove's question and a removed member's toast don't mention
            them); removing Admin asks first and says the tools they connected for "Just me" are removed (in the product they go
            with the role, see Tools: a personal connection); a wrong cap shows why and isn't saved; in the product every Admin is
            equal: an Admin invites an Admin, promotes, demotes and removes another Admin, each change with its one
            audit line, and the server refuses to demote or remove the last active Admin (409 `last_admin`, nothing
            written), and the person reads "There has to be at least one active Admin. Another Admin has to sign in
            first."; the page lists everyone, however many people the team has ever had, so the counts and names are
            whole (a page of the list that can't be read fails the list, with Retry)
  Covered:  e2e/page-details.spec.ts, e2e/edge-cases.spec.ts, e2e/cross-screen.spec.ts, server/api/members.test.ts,
            server/api/routes-wired.test.ts, e2e/api/members.spec.ts, src/agent/http/client.test.ts (a team of three
            pages, the last Admin's words), src/screens/settings/InviteDialog.test.ts (what the window and toast say, one
            error for a refusal), src/screens/settings/members-page.test.ts (what the question says about "Just me" tools)
  Gaps:     Inhouse doesn't add the person to the brand's sign-in policy or email them: an Admin does both

Settings: Notifications, and where Inhouse posts in Slack
  Path:     Settings -> Notifications (always there); Plugins -> Connectors -> Slack -> Where Inhouse posts
  Selector: on Notifications, dropdowns "Alerts" and "Morning summary" and the switch "Post there without asking", or
            "Slack isn't connected" with "Connect Slack"; on Slack's page, `[data-slack-posting]`: the posting action with
            its switch and "Edit limits" (an Admin's), a row per channel with Remove, "Add a channel to post in"
  Expected: an Admin adds a public channel the connected Slack account is in and removes one (asks first) on Slack's
            page, and picks the alerts and summary channels on Notifications (a channel that isn't listed yet is listed
            by the same save); shared and non-member channels aren't offered; a Member reads the channels on Slack's page
            and has no Notifications page;
            while Slack isn't connected or is paused the page says so; a stale save shows the latest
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
            grant's own 50 and the ceiling's daily maximum); picking an alerts channel asks "Send alerts to #<name>?" and
            says before it saves that everyone there can read them and that Inhouse can also post there without asking, up
            to N messages a day, or, while posting is off, once posting to Slack is turned on (no limit shown);
            the switch "Post there without asking" (shown while posting is on and alerts have a channel) then turns that
            permission off and on again, with its daily limit while it is on: the alerts and the morning summary stay as
            they are, and Auto-approvals lists it and can remove it too. With Slack not connected it says it couldn't. In the demo the page says
            the same: the demo's list carries `posting` (on, 50 a day) and the alerts channel's `permission`, and the
            person is an admin, so their pick gives the permission for
            the whole team, which Auto-approvals lists and Remove takes off the channel again;
            moving or taking off the mark ends it; the list lives until a reload. A fresh demo lists #ops-alerts with
            posting on (#653), and unlisting it takes away the permissions to post there and sends a post approved but not yet
            claimed back to waiting ("The channel isn’t listed any more, so this needs your approval again.")
            The dropdown "Morning summary" (off until an Admin picks a listed channel; the demo has it too): what it
            posts, once a day without asking, and that it posts as Inhouse, or under the name of whoever connected Slack if
            Inhouse can't post there, are said before the pick, and the pick asks "Post the morning summary in #<name>?".
            It gives the brand a permission of its own for the summary alone, 1 a day, which Auto-approvals lists; Off, another pick, or taking the
            channel off the list ends it, and neither mark's permission touches the other's. While Slack posting is off
            only Off (or the current pick) is offered; when the permission ended (Slack connected again, or removed in
            Auto-approvals) the row says it isn't posting and how to turn it back on. What it posts is in `today.md`.
  Covered:  src/screens/settings/slack-page.test.ts, src/agent/mock-actions.test.ts (the demo's unlisted channel),
            src/screens/settings/slack-disclosure.test.ts, src/agent/http/notifications.test.ts,
            server/notify-slack/routes.test.ts, server/notify-slack/send.test.ts,
            server/notify-slack/alerts-notices.test.ts, server/mcp/tools/notifications/send.test.ts,
            server/outbox/write-safety.property.test.ts (the notice steps), shared/notify/bound.test.ts and
            hub/connectors/slack/delivery.test.ts (where each link goes), e2e/api/notify-slack.spec.ts,
            e2e/api/ceiling.spec.ts (the list's `posting`), e2e/real/ceiling-ui.spec.ts (the question,
            the posting switch and Slack's own page, axe in both themes),
            src/agent/mock.questions-ceiling.test.ts (the demo's disclosure, the mark and the permission it gives;
            desktop, axe), e2e/visual.spec.ts (act-settings-slack)
  Gaps:     on a phone the Alerts dropdown is read-only (a team setting), so its question is checked on desktop

Settings: Auto-approvals (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Settings -> Auto-approvals (`#/settings/you-permissions`); the demo, the same page (Sam's Add
            stock, Sam's posts to #ops-alerts for the routine Monday reorder list, Dana's posts to #ops-alerts, and what
            Always allow makes)
  Selector: sections Yours and Your team, rows `[data-permission]` (the tool's logo, or the teammate's photo; title;
            "{scope} · Up to N {units} a day, M at a time": the day under the ceiling and the largest single call, never
            above the ceiling's; a routine's names its routine), button "Remove: {title}", the question "Ask first from
            now on?"
  Expected: a member sees their own permissions, an admin everyone's; a routine's permission names its routine and is
            removed like any other; Remove shows only where the permission's `can.remove` says so, asks first, sends the
            rev it read and shows the list after it with a toast (neither the question nor the toast promises a card, since another
            auto-approval may still cover it); a stale Remove says "This permission changed first.
            Here it is now." and reads the list again; none: "Nothing yet."; usable on a phone (a You page, not read-only);
            an Admin's Always allow on Shopify's page is a level there, not listed here
  Covered:  e2e/real/actions-ui.spec.ts, src/screens/approvals/agent-asks.test.ts,
            src/screens/settings/product-settings.test.ts, src/screens/settings/permission-words.test.ts,
            server/outbox/routine-grants.test.ts (the routine's permission listed with its name, and removed),
            src/agent/mock.asking.test.ts (the demo's routine permission)

Limits on a new discount code
  Path:     Plugins -> Connectors -> Shopify -> Permissions -> "Create discount codes" -> "Show limits for Create discount codes", in the product and the demo
  Selector: `[data-discount-limit="t:discount_uses"]` and `[data-discount-limit="t:discount_days"]`, each a picker named "Most uses of one code" or
            "Longest a code may last"
  Expected: an Admin picks the most uses one code may have (100 to 10,000, 1,000 to start with) and how long it may last (7 to 365 days, 90 to
            start with); each saves at once with a toast ("A new code can last at most 30 days.") and one audit line. A Member reads both. The
            largest percent is the row's own limit ("Edit limits", 50 to start with). A setting that was reset or isn't on its list is the
            default, never no limit. A lower one applies at once to a code that waits for a yes or was approved and hasn't gone out (approvals.md)
  Covered:  src/screens/tools/page/ShopifyPermissions.test.ts, server/packs/ecommerce-shopify/operations/shopify-discount.test.ts
  Gaps:     no browser spec picks one

Action limits, on each tool's page
  Path:     Plugins -> Connectors -> Shopify -> Permissions (`#/settings/team-ceiling` opens it), and Slack's page (Where
            Inhouse posts), in the product and the demo: an Admin edits them, a Member reads Shopify's
  Selector: an action's row, open: its limits as facts (only the ones that apply; a refund's single limit as money in the
            shop's currency), the approval fact `[data-approval-fact]`, and for an Admin "Edit limits" (named "Edit
            limits: {title}"), which opens the form `[data-limits-form="<operation>"]` in the same place (each field with
            its help line, "Cancel", "Save limits")
  Expected: a value outside its bounds says which and isn't sent; "Save limits" stays off until something changed;
            lowering a limit says "Lowering a limit ends the auto-approvals under it. People are asked again." before the
            save (on a change at Always allow, "Lowering a limit ends people's own auto-approvals under it. This stays on
            Always allow."); a save goes at the revision read (route 151), shows the row after it and says "Saved the limits for
            {title}."; a stale save says someone changed it first and shows the latest; closing the form (Cancel, Escape
            or a save) returns focus to "Edit limits", and an invalid field names its error in `aria-describedby`. Who
            approves an action is a fact the server fixes, never a control: an action that moves money, reaches a customer
            or can't be undone says why it always asks. The daily line counts every auto-approval's runs together in the
            brand's day (`server/permissions/limits.property.test.ts` B1 to B5), runs under an auto-approval since removed
            or whose holder was deleted that day included. The server refuses a Member the read (403); every change writes
            one `ceiling.changed` line with the old and new values; lowering any value raises `lowered_rev`, so the
            permissions made under the old values cover nothing; only `server/permissions/ceiling.ts` writes the table. A
            connected tool's write (`mcp.tool.call`) has no row here (route 151 answers 404 for it). The demo has the same
            operations at the values the server suggests (server/outbox/demo-parity.test.ts holds the rows equal), its
            edits survive a reload and Reset demo clears them
  Covered:  e2e/real/ceiling-ui.spec.ts, e2e/api/ceiling.spec.ts, src/agent/mock.questions-ceiling.test.ts,
            server/api/ceiling.test.ts, server/ceiling-boundary.test.ts, server/outbox/demo-parity.test.ts,
            ops/delete/person.test.ts (a deleted person's runs still count to the brand's day),
            src/screens/tools/page/ceiling-words.test.ts, src/screens/tools/page/ShopifyPermissions.test.ts,
            src/screens/tools/slack/SlackPage.test.ts, server/egress/mcp-writes.test.ts (no switch and no ceiling row; a
            forged row never stands in for an OK)
  Gaps:     the demo's change history is sample data, so an edit there writes no `ceiling.changed` line

Settings: General (the workspace's)
  Path:     Settings -> General
  Selector: row "Logo" with "Upload logo" ("Change logo" and "Remove logo" once there is one); text field "Brand name";
            dropdown "Time zone"; "Pause Inhouse" with its button
  Expected: the logo is the brand's own picture (`/api/brand/logo`, an Admin's to change): PNG, JPG or WebP up to 5 MB, sent
            at most 256 px on its longer side, never cropped or stretched; it shows at once in the row and over the workspace's
            part of Settings' menu (a Member's About this workspace too) and nowhere else, with "Saved" once the server took it;
            the brand's first letter shows with no logo and when it doesn't load; a file it can't use is refused beside the
            button and a refused save goes back to the logo there was; each change is in the change history;
            the brand name is the brand's `b:name` setting (the product's sidebar subtitle and Library previews read it;
            the test seed sets it, a new brand starts empty); Time zone offers every IANA time zone
            `Intl.supportedValuesOf('timeZone')` knows (S-36), validates on save and keeps existing stored zones valid;
            both survive a reload and Reset demo clears them; Pause stops the agent for the whole team, and the button,
            its toast and the top bar agree (the top bar's status pill, shown while paused, reads "Paused", named
            "Inhouse agent is paused", with Resume); a Pause sends every approval not yet claimed back to waiting; only an
            Admin gets the page and the button (the server refuses a Member's pause); Version reads the app's version and
            its short commit, `1.0.0 (abc1234)`, as text (also on About this workspace; the demo has no Version row)
  Covered:  e2e/settings-logo.spec.ts, e2e/api/brand-logo.spec.ts, src/screens/settings/logo-row.test.ts and
            server/api/brand-logo.test.ts (the logo), e2e/settings-agent-data.spec.ts,
            e2e/settings-team-pages.spec.ts and e2e/state.spec.ts (Pause and its Undo),
            e2e/page-details.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/real/product-settings.spec.ts,
            src/agent/http/client.test.ts, src/agent/mock.asking.test.ts (Pause in a card's hold),
            src/screens/settings/product-settings.test.ts (Version, and none in the demo)

Settings: About this workspace
  Path:     a Member's Settings -> About this workspace (`#/settings/team-about`)
  Selector: "How Inhouse is set up" (default model, making images, websites it may open, time zone, how long tasks are
            kept, version), People
  Expected: everything reads as text, with who to ask for a change; an Admin's link to it opens General
  Covered:  src/screens/settings/product-settings.test.ts, e2e/real/settings-lock.spec.ts

Settings: Spending
  Path:     Settings -> Spending
  Selector: the spend bar (`data-spend-bar`: this month's spend, a progress bar with the alert's mark), fields "Monthly
            limit" and "Limit for one background job", dropdown "Alert", button "See who used what"
  Expected: with no limit set (the server reads it as $0 and runs nothing) the field is empty and says "There's no limit
            yet, so nothing runs. Set one to start.", the bar says "No limit set" with no alert mark, and the banner "No
            spending limit is set." with "Set spending limit"; See who used what opens Usage; the background job limit (`s:job_cap`, the most one long job may spend, $25 by default) takes $0.25 to $100: the
            field says "Enter an amount from $0.25 to $100." and doesn't save outside it, and the server refuses it too
            (400); only an Admin changes either amount (a Member reads both as text, and the server refuses a Member's
            write); with no limit set, a task asked says "No monthly spending limit is set.", its turn "No monthly
            spending limit is set, so this answer didn't run. An admin can set one in Settings > Spending." (a limit
            reset while it answers: "so this answer stopped"), and Activity and the run's line on Routines say "No
            monthly spending limit is set", never that a limit was reached (the turn ends `no_limit`; rows from a limit
            that was reached keep their words); a cap and alert level show on
            Usage; when the month's spend reaches the alert level, or work pauses a little short of the limit, every Admin
            gets a bell notice and the alerts channel (when one is set, and the row says so only then) a post, once per
            month, limit and level, so a raised limit is told again (no email); a wrong amount says why and isn't saved;
            a cap below spend shows the cap banner and the capped state, and the spend bar shows the reached state also
            when the usage read says the cap is reached (its start hold can pause runs a little before spend alone reaches it); values survive a reload; on
            a phone it reads as text; a model call that may search the web makes at most 1 search and holds it at its
            fee plus 25,000 tokens of results (house's 8 measured search calls read 11,713 to 16,079 input tokens in
            all), and is refused before it runs (the turn ends `cap_reached`, or `no_limit` with no limit
            set) when that hold doesn't fit under the
            monthly limit, so a search never settles past it unless its results pass that allowance (logged as
            `egress_model_over_bound` on the production route)
  Covered:  server/egress/search-cap.test.ts (the search hold and the cap), server/usage/spend-alert.test.ts (the alert),
            e2e/cross-screen.spec.ts, e2e/edge-cases.spec.ts, e2e/data-states.spec.ts, e2e/page-details.spec.ts,
            e2e/sample-data.spec.ts, e2e/pages-polish-phone.spec.ts, e2e/phone.spec.ts, e2e/settings-team-pages.spec.ts,
            src/screens/settings/web-and-spend.test.ts, e2e/api/web-switches.spec.ts, e2e/real/product-settings.spec.ts,
            src/screens/settings/SpendBar.test.ts (no limit set), src/shell/TopBar.test.ts (the banner with none),
            server/usage/ledger.test.ts, server/do/brand-agent/core.test.ts, server/do/brand-agent/routine-seams.test.ts,
            server/routines/end.test.ts, server/routines/store.test.ts, src/screens/chat/view.test.ts,
            src/state/derive.activity.test.ts (the refusal with no limit set),
            src/screens/settings/spend-meter.test.ts, src/screens/settings/typed-field.test.ts ("Saved" only once saved;
            the agent's rollback keeps what was typed since), src/screens/settings/saved.test.ts (when
            "Saved" shows), e2e/stage2-ui-demo.spec.ts,
            e2e/stage2-ui-demo-phone.spec.ts
  Gaps:     a long job ended because the limit was reset while it ran still says the team reached its limit

Settings: Data and privacy
  Path:     Settings -> Data and privacy
  Selector: dropdowns "Tasks" and "Activity"; Where it lives (Store data, Tasks and files, What models see); button
            "Export data"; "Delete this workspace" with "Ask support"
  Expected: a shorter period asks first, since it deletes what is older; retention picks save, survive a reload
            and Reset demo clears them; in product, Chats and Activity history set the age rules for nightly retention,
            and the overdue health signal gives an edited period 26 hours for the job to catch up; Until deleted turns
            off the corresponding age rule while the trash period still applies; the change history is never deleted, and the page says so; an
            Admin changes the two periods (route 12); Export (P8a D) is offered to an Admin,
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
            invented sample in the same shape with a toast saying so; the delete row says Inhouse support does it, with
            the support address (`shared/support-contact.ts`), which it copies; on a phone it reads
            as text and Export still downloads
  Covered:  e2e/settings-agent-data.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/no-persona.spec.ts,
            e2e/api/data-access.spec.ts, e2e/api/matrix.spec.ts, e2e/real/data-export-download.spec.ts (an Admin clicks
            Export on the test build: a browser download of the NDJSON file with the caller's header, counts and end
            line, the toast (asserted right after the download event, inside its 6 s life), and the audit line),
            server/api/data-access.test.ts, src/screens/settings/data-access.test.ts,
            ops/export/brand-for-caller.test.ts, ops/export/export.test.ts
  Gaps:     a refused export (route 96's 409, 403 or 503) isn't clicked in a browser; a brand past one request's
            budget (900 D1 queries, about 200,000 rows, and 9,000 R2 calls, ops/export/export.ts `REQUEST_BUDGET`) is
            refused rather than exported, and needs Inhouse support's export; other members' chat outputs that show in
            the Library aren't in the caller's export

Settings: Change history
  Path:     Settings -> Change history (an Admin's)
  Selector: rows, button "Download CSV"
  Expected: a row reads "<name> <what they did>", or, for a line about the agent, an action or a connected tool, a sentence
            of its own ("The agent asked for an approval") with the person in the detail; the seeded rows show; pausing the agent adds a row at the top that survives a reload and Resume takes away;
            Download CSV saves the log, its times in the
            brand's time zone (the demo: the device's) with the zone named in the "When" column's header and a plain space in every
            cell; in the product a download that fails (offline, refused, storage down) says so on the page and saves
            nothing; First day and Loading show their own empty line;
            in the product one refresh's tool changes on one connection read as one line ("a connected tool offered
            4 new tools and changed 1 tool", the tools named in the detail) while the CSV keeps a row per change, and a line that
            ran, turned on or off, deleted or brought back a routine names it as it is called now (none once its row is gone; Remove now keeps it);
            an ask for a connected tool Inhouse reviewed never says it isn't reviewed yet, as its card doesn't
  Covered:  e2e/settings-agent-data.spec.ts, e2e/sample-data.spec.ts, e2e/pages-polish.spec.ts,
            e2e/settings-pages-phone.spec.ts, server/api/audit.test.ts (the joined tool changes and the routine's name),
            server/db/audit-read.test.ts (whom a line names, a reviewed tool's ask), src/screens/settings/audit-row.test.ts, e2e/api/audit.spec.ts (the CSV is the page, a row per tool change),
            src/screens/settings/data-access.test.ts (what a failed download says),
            src/screens/settings/history-download.test.ts (one toast), src/agent/http/transport-crumbs.test.ts (a cut-off file), e2e/real/change-history-csv.spec.ts (a failed
            download stays in the app)
  Gaps:     a refresh's tool changes split across two pages read as two lines (the page joins within a page only); the
            demo's log is sample data with no tool changes or routine lines

Settings: Account
  Path:     Settings -> Account (`#/settings/you-general`)
  Selector: the photo, text field "Name", Email, Role; the theme cards (Match my computer, Light, Dark); This computer
            (Dictation, with Remove once its model is on this computer)
  Expected: the name saves, shows in the account menu and Reset demo clears it; Email and Role read as text (a Member's
            Role names who can change it); Theme as in "Palette: theme switch"; removing dictation takes its model off
            this computer, and the next dictation downloads it again; the photo as in "Settings: photos"
  Covered:  e2e/sample-data.spec.ts, e2e/cross-screen.spec.ts, e2e/phone.spec.ts, e2e/menus.spec.ts,
            e2e/photo.spec.ts, src/dictation/device-engine.test.ts (removing the model)

Settings: photos
  Path:     Settings -> Account -> photo
  Selector: upload, Remove
  Expected: the photo shows in the sidebar, account menu, Members, Activity and Usage; bad files give an error toast;
            reset clears it
  Covered:  e2e/photo.spec.ts
