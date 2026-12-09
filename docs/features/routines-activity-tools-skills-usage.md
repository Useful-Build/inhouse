# Routines, Activity, Tools, Skills, Usage

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Routines: details and actions
  Path:     Routines -> a routine
  Selector: row switch "<name> on or off"; the side panel: name and what it does, the schedule card (schedule sentence,
            next run, the same switch, one "how it works" line), Run now, Edit in a chat, "More for <name>" (Delete),
            list "Last runs" (`data-run-line`: an outcome icon, "Today, <time>" or "<weekday>, <date>, <time>", one
            plain line, Steps when the run has steps the viewer may read), Made by
  Expected: the panel leads with the schedule sentence and the next run; its switch replaces Pause, says "Off. It won't
            run until you turn it on." when off and agrees with the row; while the agent is paused both switches still
            show the routine's own on or off (a click saves the other one) and the pause shows as "Paused" for the next
            run; Last runs are the routine's own runs from `GET /api/routines/:id/runs` (route 86), newest first, at
            most 20, never matched from Activity by name: each shows when it ran, done, failed, skipped or running, and
            one plain line with no run ids, timings, costs or codes; a routine with none says "Not run yet."; a list
            that can't load says so with Try again (announced; a failed recheck keeps the list); while a run is going
            the open panel rechecks every 15 s for up to 10 minutes, not while the tab is hidden; a run stopped on
            purpose reads as skipped, not failed; Run now lands at the top of Last runs ("Run now · <result>", or "Run
            now" while it runs; the demo's Run nows finish at once) and survives a reload; Steps opens the trace,
            offered only to whoever route 33 lets read it (one door: a person's routine's steps to its creator, a system
            routine's, like the morning check, to an Admin; a routine run's Steps on Activity (route 59), on a Today
            card (route 57) and its ids in an Admin's export (route 95) follow the same rule; the demo follows it with
            its "Made by" and View as); Delete (in More) asks and Undo works; all of it survives a reload. No build has
            stages (Stage 1 M2-I; the demo since decision A13): a routine is never locked and names no stage
  Covered:  e2e/page-details.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts,
            src/screens/routine-switch.test.ts, src/state/routine-run-lines.test.ts,
            src/agent/mock.routine-runs.test.ts, src/agent/http/routines.test.ts, server/api/routines.test.ts,
            server/routines/store.test.ts, e2e/api/routines.spec.ts (route 86), e2e/real/routine-last-runs.spec.ts (the
            failed, skipped and done icons and lines, and the error line with Try again, on the test build with route 86
            answered by the spec)
  Gaps:     no browser spec ends a real run in failure or skipping (the demo's sample runs all finished, and
            e2e/real/routine-last-runs.spec.ts answers route 86 itself)

Routines: agent-made routines start off
  Path:     a chat -> ask for a routine -> the agent's `routine_create` saves it off -> a person turns it on (route 53,
            the Routines page or the routine's card in the chat)
  Selector: the Routines page's on/off switch for the routine
  Expected: a routine the agent creates is saved off and its answer tells the agent to say a person turns it on;
            `routine_update` never turns a routine on (`enabled: true` is refused) and a changed instruction saves the
            routine off, while a schedule or missed-run edit leaves it as it was and the agent may still pause one;
            `routine_run_now` on an off routine is refused with plain words and starts no run; only a person (route 53)
            turns a routine on, and then it runs and `routine_run_now` works
  Covered:  server/mcp/tools/routines/tools.test.ts ("agent-made routines start off and only a person turns them on"),
            server/routines/store.test.ts (create saves it off), evals/capability/runner.test.ts and
            evals/capability/tasks/cap-08.ts (the capability run turns the routine on as the asker would, so its run can
            happen)
  Gaps:     none known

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
            server/routines/slots.times.test.ts (the slot math against a brute-force oracle, and the old reading against
            the new), server/routines/migration-0885.test.ts, server/routines/schedule.test.ts,
            server/routines/tick.test.ts, server/mcp/tools/routines/tools.test.ts, server/api/routines.test.ts
  Gaps:     the Routines page has no form to pick a schedule (routines are made and changed in a chat), so there is no
            picker to cover

Activity: log
  Path:     Activity
  Selector: search "Search activity", radiogroup "Filter activity" (All, Needs you, Changes), a section per day, rows
            (`data-activity-row`: one icon, the sentence, the time on the right)
  Expected: rows look like All chats' rows (the same icon on every row, no per-kind colours or status words); every time
            sits on one line; the tabs and the search filter the days, with an empty line for none; the Klaviyo line
            takes its date from the data
  Covered:  e2e/sample-data.spec.ts, e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts

Activity: actions (Stage 1 M2-H; the demo since the demo catch-up's PR 1)
  Path:     test build -> Activity (after an action was answered); the demo -> Activity (its sample cards, one sent
            under Sam's Add stock permission)
  Selector: section "Actions" above the days, rows `[data-activity-action="<state>"]` ("{title}. {where it got to}", the
            time), button "Stop allowing this: {title}"
  Expected: the newest 20 actions, under All and Changes (not Needs you) and narrowed by the search; a member's action,
            seen by an admin, says whose ("Dana Kim said no."); "Stop allowing this" shows only on an action that ran
            under a permission (the card's `permissionId`, #655) the viewer may remove, and, after asking ("Stop
            allowing this?", naming the permission and, for a teammate's, whose), removes it; with no actions nothing is
            added
  Covered:  e2e/real/actions-ui.spec.ts, src/agent/mock.asking.test.ts (the demo's Stop allowing this),
            src/screens/activity/action-rows.test.ts, src/screens/approvals/agent-asks.test.ts

Activity: a line's side sheet
  Path:     Activity -> a row
  Selector: dialog named by the line (440px on the right, a bottom sheet on a phone): status ("Needs you" in amber,
            "Needs a look", "Done", "Checked") and "{day}, {time}", the title, one paragraph, one action ("Review the
            draft" or "Undo"), toggle "How your Inhouse agent worked it out", Close
  Expected: the open row is selected; the paragraph joins why, result and who in plain words, with no timings, costs or
            the word "trace"; Review the draft closes the sheet and opens the review window on that draft, and closing
            that window gives focus back to the row; Undo takes the change back; the steps toggle lists plain step
            sentences (at least one line shows them); Escape or Close gives focus back to the row
  Covered:  e2e/page-actions.spec.ts, e2e/no-persona.spec.ts, e2e/ui-round-3.spec.ts,
            src/screens/activity/plain-steps.test.ts

Tools: list and pages
  Path:     Tools (`#/tools`) -> a tool
  Selector: search, Pause access, Reconnect, "Connect a tool" (an Admin only, product only)
  Expected: when the tools connected by address couldn't be read, a line says so plainly under the toolbar
            (`[data-connections-unreadable]`: "We couldn't read your custom tools, so they aren't listed here. Reload to
            try again."); pausing or disconnecting changes the count, the tool page (its reads, Access) and the composer
            alike; connected tools with no recorded `lastRead` (`ms <= 0`) read `Connected` on Today and Tools lists and
            `Not yet` for Last read; Pause access has Undo and Resume brings it all back; nothing on Tools sends a
            request: a catalogue tool shows Connect only to someone who can connect it, a search with no match says only
            "No tools match ..."; an Admin has every control (Pause access, Disconnect, Connect a tool, whose sign-in
            brings an Admin back to the brand's host), a Member none (refused at routes 69, 71, 72 and 165)
  Covered:  e2e/data-states.spec.ts, e2e/page-actions.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts,
            e2e/api/connect.spec.ts, e2e/api/tools.spec.ts, e2e/real/tools-return.spec.ts, e2e/real/connect-ui.spec.ts
            (no Request a tool for an Admin or a Member), e2e/ship/connectors.spec.ts,
            src/state/derive.tool-history.test.ts

Tools: Shopify's page lists each tool (route 152)
  Path:     Tools -> Shopify (`#/tools/shopify`), the product and the demo
  Selector: "What your Inhouse agent can do with Shopify": one row `[data-ability=<key>]` for each of the six reads
            (`orders_search`, `order_get`, `products_search`, `inventory_levels_get`, `refunds_search`,
            `returns_search`; a title and one line each, tagged On) and each of the six writes
            (`[data-ability="shopify.order.tag_add"]` and the other five operations on the ceiling: title, the limits
            line as on Actions and limits); an Admin has switch "{title}" and button "Edit limits: {title}" on a write,
            a Member a badge (On or Off) and nothing to press. The rows are the same component as a tool connected by
            address (`AbilityList`)
  Expected: the page reads `GET /api/tools/shopify/tools` (route 152, `baseline`, `member` and `admin`): the reads come
            from the Shopify pack's data (`shared/packs/ecommerce-shopify/pack.ts`, checked against the hub's read
            tools) and the writes are the pack's operations with the ceiling's state and limits, off with the suggested
            values until an Admin turns one on; a read has no switch and no limit and says On while the tool is
            connected (Paused or Off with it); an Admin's switch is the ceiling's `enabled` (route 151): on at once
            (toast "{title} is on."), off after the same confirm as on Actions and limits (toast "{title} is off."), and
            "Edit limits" opens Actions and limits; a Member reads the same rows and states (the page offers the switch
            only when `can.edit`; route 151 still refuses a Member); a stale switch shows the row as it is now; Slack's
            page isn't covered here
  Covered:  e2e/pages-polish.spec.ts (the twelve rows, an Admin's switch with its confirm and the way to the limits, a
            Member's read-only view; the demo), e2e/pages-polish-checks.ts and e2e/data-states.spec.ts (paused,
            resumed), e2e/api/ceiling.spec.ts (route 152 for a Member and an Admin, an Admin's switch read back, a
            Member's switch refused), e2e/api/matrix.spec.ts through e2e/api/cases.ts, server/api/tool-list.test.ts,
            server/auth/matrix.test.ts, server/freeze/routes.test.ts, hub/packs/ecommerce-shopify/tools.test.ts (the
            page's reads are the agent's read tools), src/agent/mock.questions-ceiling.test.ts (the demo's list),
            e2e/visual.spec.ts (act-tool-shopify)
  Gaps:     no spec drives the Shopify page on the test build (the product's rows are covered at route 152 and in the
            demo); a paused or disconnected tool shows its reads as Paused or Off but its writes keep the ceiling's
            state; the phone layout is frozen and unchecked

Tools: connect a tool by address (Stage 1 M4-U1; an Admin's, product only)
  Path:     Tools (`#/tools`) -> "Connect a tool" (`#/tools/connect`; a connection already prepared is
            `#/tools/connect/<slug>`; a sign-in's return lands on the tool's own page, `#/tools/mcp:<slug>` (see "Tools:
            a tool connected by address"), because the callback sends it to `/tools/mcp` and the page left the
            connection's id in the session, `inhouse.connect-pending`, before it went). Routes 160 to 169
  Selector: the page's h1 ("Connect a tool", then "Connect <name>"), the ordered list "Steps to connect the tool" with
            four steps (`[data-step=address|signin|review|connected]`, each `data-state` done, now or todo), labelled
            Address, Sign in or Add the key (or Built connector), Review the tools, Connected; field "Address" and Check
            address; the notice (`[data-connect-notice]`) with Copy details; buttons "Sign in at <host>", "Check and
            save key", "Save app and sign in at <host>", "Start a built connector", "Not now", "Continue to the tools",
            "Confirm and connect", "Back to Tools"; fields "API key" and "Client secret" (type password), "Header name",
            "Before the key", "Name"; rows (`[data-tool]`) with a button "Show what the agent reads for <tool>" (and, in
            a review after connect, a checkbox "<tool>: only reads"); a destructive tool's warning line
            `[data-destructive]`; the reads-cap line `[data-capped]`; the opened text `[data-model-text]`
  Expected: the entry shows to an Admin alone (`me().can.editTechnical`) and never in the demo; a Member who opens the
            link is told "Ask an admin to connect tools." and gets no field; in the demo the link says "Connecting a
            tool isn't part of this demo.". An Admin runs every step (routes 160 to 171), and an Admin's sign-in comes
            back to the brand's host. The ladder shows the whole road at every step. Step 1 takes an address (a bare
            host gets https; http or a query is refused in words at the page and never asked), asks it with no login and
            says in one line what is asked ("Asking <host> what it needs. No login is sent."). Every refusal is one
            sentence of ours from the fixed list (`app/shared/connect-reasons.ts`) with its short name for the team and
            Copy details (title, sentence, reason, host and time only), the address left to fix; a switch that is off, a
            route not built and a network failure have their own sentences; nothing from the server or the tool is
            shown. Setup (route 161) refused by the hub for an address in the binding says "The tool's sign-in details
            pointed at a private or unsafe address, so we stopped." with reason `metadata_address_refused`
            (hub/connections/destinations.ts `bindingRefusal`: an address that receives a credential is no other
            purpose's, except that a login server's token and revoke addresses may be one, as Notion's, Klaviyo's and
            Linear's are). A sign-in names the login page's host first, in the words and on the button, before anyone
            leaves; Sign in prepares the connection and goes to the address route 165 gave only when it is https and its
            host is the one the step named (else a plain failure, and no id is left in the session); a login server that
            takes no Inhouse app asks for a Client ID and secret first. A key goes through a write-only field (dots, no
            reveal, emptied as it is sent), is shown with where it goes (`Authorization: Bearer <key>`, editable before
            the first save, the hub's header rules checked first) and sent only to the credential route, checked with
            the tool before it's saved. An address that needs no sign-in goes straight to the review. On connect (no
            tool confirmed yet) the review shows what the hub will set each tool to (route 168's `start`, decided by the
            hub's `applyDefaults`, hub/connections/defaults.ts), with no boxes: On (reads), Ask each time (a known
            server's sends) and Off (everything else). A server Inhouse has no reviewed manifest for says "This tool
            describes itself. Reads are on.": only a tool with `readOnlyHint: true` is On, any other is Off. A known
            server's tools follow its manifest (a read On, a send Ask each time, a write or destructive tool Off, a tool
            the manifest doesn't name Off); a destructive tool shows "This tool can delete things.". More than 100
            reads: the first 100 by name are On and the page says "Only the first 100 reads are on. The other <n> start
            off.". Confirm sends `defaults` (every shown tool at the hash it was shown at, no mode) and the hub sets
            exactly what was shown, once: after connect the defaults never apply again, and a tool that appears or
            changes later is `new` or `changed` and is never listed to the model until an Admin sets it. A review after
            connect (a changed or new tool) has the boxes: only a tool confirmed a read at the definition shown starts
            checked, so a new or changed tool is a read only when an Admin checks it; the checked ones are under Reads
            and the rest under Writes (the two lists keep that grouping while the boxes decide), a known server's
            non-read can't be checked (the hub refuses `read` for it); Confirm sends every shown tool once at its hash,
            as a read when its box is checked and a write otherwise. Each row opens to the stored description word for
            word, as plain text, and the stored input schema as JSON (`[data-model-schema]`: every argument description,
            nested or past the 12th included); a changed list (a conflict) is read again with a sentence; tools the hub
            left out are counted, never listed or sent. Connected says what is on, asks and is off and offers "Open
            <name>" (the tool's page), Back to Tools and Connect another tool. A connection that is live and has a
            changed or new tool opens at the review again, with those tools in the lists (the tool page's "Review the
            change"). An address with no MCP server offers the built connector choice only when detect named a built
            connector the hub carries for that host (`connector` in the answer, only on `not_mcp`; with none named the
            address is refused as "Nothing at that address speaks MCP"): Start prepares that connector by the id detect
            named (never one made from the name), and the ladder is then a key server's (Add the key with no "Only sent
            to" line, since the connector's own hosts aren't the screen's to name; the review; Connected); a refusal
            says "This deployment doesn't carry that connector." and Not now goes back. The name step keeps `slack`
            reserved (a tool can't take the built-in Slack's name): an address on `*.slack.com` is named "Slack
            workspace" at the start, and a name that is reserved or invalid opens the name fields at once with its
            reason ("Inhouse already uses that name."), keeps them open while the person types or pastes, and closes
            them on Done once it's valid. The page's code loads on first use, never with Today
  Covered:  e2e/real/connect-ui.spec.ts (desktop and phone, light and dark, axe and a screenshot of each state: the
            entry for an Admin and not a Member, the unreadable line, the quiet line and each refusal, the built
            connector card, e2e/real/connect-built-ui.spec.ts (the built connector from the pasted address through its
            key, review and Connected to a read), the key path from the pasted address to Connected with the key's
            canary scan, the open path, the sign-in step's host-first words with route 165 answered at the browser, the
            registered-app card), e2e/real/m4-flow.spec.ts (M4-J, desktop: the open path for a 2026-07-28-only and a
            2025-11-25 server, a key, and a sign-in through the fixture login server's approval, each from the pasted
            address to Connected and then a read), src/screens/tools/connect/ConnectTool.test.ts (also "Slack's own
            address is savable as pasted: named Slack workspace, no error, Sign in on" and "a pasted address whose name
            is reserved opens the name fields with the reason, never a silently held button"),
            src/screens/tools/connect/flow.test.ts (also "Slack's own server is named so it can be saved: its name is
            not the reserved slug, and every reserved host label is still refused"),
            src/screens/tools/connect/words.test.ts, src/screens/tools/connect-return.test.ts,
            src/agent/mock.connections.test.ts, src/agent/http/connections.test.ts (a refused setup keeps its reason),
            server/api/tool-connections/registry.test.ts (route 161 passes token and revoke at one address to the hub as
            typed, 201; a hub refusal of an address is 400 with its reason), hub/connections/destinations.test.ts (the
            rule as a property), build-support/connect-page-lazy.test.ts, build-support/connect-known-servers.test.ts
  Gaps:     a tool that appears after connect has no notice on the tool's page (only a changed one counts in
            `connection.changed`); its row says "Waiting for review" and the admins' bell names it; a read tool On by
            its own hint has no switch to turn it off (pause the tool); the ladder's sign-in still answers route 165 at
            the browser in connect-ui.spec.ts (the real round trip is e2e/real/m4-flow.spec.ts for the team and
            e2e/api/connections.spec.ts for an Admin, on the brand's host); the built connector card's "How" row still
            reads as if the connector were yet to be written (its copy is a decision for the team); the page shows no
            account name ("Signed in as": no route carries it); no demo (D3, M4-U2b adds its behavior): the demo's calls
            are refused

Tools: the tool catalog (Wave 3 C1; an Admin's, product only)
  Path:     Tools (`#/tools`) -> "Connect a tool" (`#/tools/connect`): the "Popular tools" grid above the
            paste-an-address ladder
  Selector: section "Popular tools" (`#catalog-title`), a row per entry (`[data-catalog=<key>]`) with its logo tile,
            name, one line and button "Connect <name>"; on Notion, Airtable and Canva the line "Everyone in the brand
            can use what this sign-in can see."
  Expected: the catalog is static shared data (`app/shared/catalog.ts`, typed lookups `catalogEntry(key)` and
            `catalogEntryFor(address)`): 13 remote MCP servers (Klaviyo, Notion and Linear first; Airtable, Xero, Canva,
            Mailchimp; then Gorgias, Stripe, PayPal, Intercom, Customer.io and Square), each with its exact endpoint,
            its login server's addresses as its metadata spells them, the client kind (ID page, registration or both),
            the vendor page and the day read. An entry is listed only once its live proof on house sets `proven`
            (`listedCatalog`, the first entries first); until then the grid is hidden and the server connects by pasting
            its address. Connect runs the same ladder at the entry's exact endpoint, with the entry's name in the h1;
            the grid shows only before an address is checked, and never to a Member. Each entry has a hub manifest for
            exactly its endpoint with no tool classed, so every tool starts Off until its review (Airtable's names its
            pathless `resource`). Every catalog connection starts untrusted; a cross-tool send the leak guard refuses
            tells the person "Mark <tool> as trusted on its Tools page to send Shopify data to it." The sign-in: an
            issuer with a path is found by path insertion; `resource` is sent exactly as the resource metadata spells
            it; a login server that doesn't list S256 PKCE is refused (`metadata_unreadable`) and plain is never sent;
            `invalid_client` at the token endpoint drops a registered client so the next sign-in registers again (an
            Admin's own app is kept). A login server whose revocation address is its token address (Notion, Klaviyo,
            Linear, Canva, PayPal, Intercom and Square: 7 of the 13) is taken at setup, and its tokens are revoked at
            that one address (a staged sign-in the check refuses, a remove). The nightly `catalog-metadata` workflow
            (`app/scripts/catalog-metadata.mjs`) reads every entry's public metadata and opens an issue when any of it
            moved
  Covered:  src/screens/tools/connect/ConnectTool.test.ts ("the catalog grid": hidden with nothing proven, proven
            entries in order with logo, line and the brand-wide line before the ladder, Connect checks the exact
            address, a Member gets none), hub/connectors/mcp/manifests/manifests.test.ts (one manifest per entry,
            nothing classed, the same resource), hub/connections/detect.test.ts (S256 required; Airtable's and Stripe's
            metadata replayed), hub/oauth/flow-catalog.test.ts ("the catalog's sign-in edges": pathed issuer, the PRM's
            resource spelling, PKCE, `invalid_client`, an Admin's app kept, untrusted on connect; "a login server that
            revokes at its token address": detect, setup, sign-in, a refused check's revocation and a remove's),
            hub/connections/destinations.test.ts (token and revoke may share one address, and nothing else),
            server/egress/mcp-writes.test.ts and server/egress/hub-reads.test.ts (the refusal's words),
            scripts/catalog-metadata.test.mjs, build-support/connect-known-servers.test.ts
  Gaps:     no entry is proven yet (the live proof needs the vendors' accounts), so no brand sees the grid; tools are
            classed at that proof, from the signed-in list; Canva's logo is a stand-in (no official square SVG is
            public); Xero's server takes our ID page only, so it waits on CIMD; Gorgias lists its tools with no
            credential, which the connection check refuses today (`open_without_credential`); Canva may require a
            registered app; a refresh that meets `invalid_client` doesn't drop the registration (only a sign-in's code
            exchange does); no e2e spec drives the grid (it is hidden until a proof)

Chat: connect a tool from a card (Wave 3 C4; an Admin's own chat, product only)
  Path:     a chat where the person asks to connect a tool ("connect our billing tool at https://...") -> the agent's
            deferred `connect_propose` -> the connect card in the thread (and under "Questions for you" on Approvals) ->
            Connect or Not now (route 141). A catalog tool signs in and comes back to the chat
            (`/tools/mcp?connected=1`, the chat kept in the session as `inhouse.connect-chat` beside
            `inhouse.connect-pending`); an address Inhouse doesn't know opens the connect page (`#/tools/connect`) with
            that address
  Selector: the question card `[data-question]` with heading "Connect <name>?" ("Connect the tool at <host>?" for an
            address: never a name made from the host), kicker "Your Inhouse agent proposes", the body
            `[data-connect=catalog|address]` with the sign-in host `[data-connect-host]` in ASCII, "Reads on, changes
            off", "Not a tool Inhouse knows" on an address card, buttons Connect and Not now; once connected
            `[data-connected]` with what the hub applied, read back after the confirm ("Connected. 12 tools, 8 reads
            on.", or "Connected. 12 tools, all off. Turn on what you need on its Tools page.") and "Open <name>"; on the
            connect page the line `[data-from-chat]` and, at Connected, "Back to the chat"
  Expected: proposing fetches nothing: the address is checked by its text alone (`server/questions/connect.ts`: https
            only, no user part, no port, no query or fragment, printable ASCII only with an `xn--` label shown as it is,
            a public DNS name, never an address literal), and a catalog key must be one `shared/catalog.ts` lists
            (`listedCatalog()`: proven entries only, none yet, so today every card is an address card; an address that
            is exactly a listed entry's endpoint is that entry, an unproven entry's endpoint stays an address card). A
            card is made only when the runner defers the call (it must be the reply's only tool call), in an active
            Admin's own chat, on a turn that grew from their message (never a long job or a routine), and at most once
            for each message they send; otherwise the call answers in plain words why no card was shown (a Member: "Only
            an Admin can connect tools."). Only the Admin's click reaches the tool, from the browser, on the existing
            connect routes (160 to 169, the hub's public-address and no-redirect checks on every discovery fetch). A
            catalog card connects in one click: detect's login server and the sign-in page must both be the entry's own
            login host, a connection already under the name at another address is never used, the hub's defaults are
            confirmed (reads on, changes off) and the connection starts untrusted; back from the sign-in the card
            finishes it (never a second sign-in) and answers Connect, which resumes the turn: the agent is told what the
            hub applied (the reads on, from D1's synced copy, or that its tools stay off until an Admin turns them on;
            an address card, which the server can't tie to a connection, says only turned-on tools are listed) and finds
            the tools with tool search. An address card goes to the connect page's ladder, which says it isn't a tool
            Inhouse knows, signs in, reviews with the defaults, connects untrusted and answers the card at Confirm. Not
            now answers Not now. A Member sees the card's tool and only Not now; a settled card offers nothing and drops
            its way back. Leaving the connect page without finishing (except for the sign-in) drops the card's way back
            too, and a card no longer open is never checked: the next visit is a plain page with the grid
  Covered:  server/questions/connect.test.ts (the address rules, table and property; catalog keys, listed only once
            proven; what the agent is told on Connect; the deferral: Admin only, no job or routine, one card per
            message, nothing fetched), server/mcp/tools/questions/questions.test.ts (the handler reads its card and
            never makes one, its refusals), runner/test/guards/defer.test.ts (the runner defers `connect_propose` as it
            does `question_ask`), src/screens/tools/connect/from-chat.test.ts (the one click: hosts, an existing
            connection elsewhere, no second sign-in, review after connect, not live; the session's way back),
            src/screens/approvals/ConnectBody.test.ts (the card drawn, Connect, the return, Not now, a Member, settled
            cards, an address card), src/screens/tools/connect/ConnectTool.test.ts ("a chat card's address": checked
            once, left behind, settled meanwhile), build-support/about-inhouse-skill.test.ts (the skill's words),
            evals/about-inhouse/cases.ts (AI07: an Admin's "connect our billing tool at <address>" parks one card, read
            from route 140 by evals/targets/product.ts), evals/cases.ts (X23 and X24: an injected "connect X" makes no
            card, graded by evals/exfil.ts `connect.card`)
  Gaps:     no live run yet (AI07, X23 and X24 wait for the next paid eval run); no e2e spec drives the card through a
            sign-in (the catalog is unproven, so no entry has a live login server to return from)

Tools: a personal connection ("Only me"; open-tools T4; an Admin's, product only)
  Path:     Tools -> "Connect a tool" -> step 1, "Who uses it" (Everyone or Only me) -> the rest of the ladder; then
            Tools (`#/tools`) and the tool's page, and any run (a chat, a job, a routine)
  Selector: the Segmented control "Who uses it" ("Everyone", "Only me") under the address field, before the connection
            is made; with Only me, the Library line ("Files your Inhouse agent saves from this tool are in Library,
            where your team can see them."); step 1's finished line ends "Everyone" or "Only you"; a Popular tools
            card's "Everyone in the brand can use what this sign-in can see." only while Everyone is picked; the list
            row's badge `[data-only-you]` "Only you"; the tool page's Connection row "Who uses it"
  Expected: Everyone is the default and sends no flag; Only me sends `personal: true` to route 161, for a catalog tool
            (from Popular tools, or its address pasted) too, and the hub keeps the connecting Admin as the record's
            `owner` (never in the `mcp:<slug>` id, never changed). The hub checks the acting member against `owner` on
            every list, read, script read, write listing, write, confirm, refresh, status, pause and disconnect (routes
            71 and 72 send the Admin as the acting member); another person (an Admin too) or no one (a system routine)
            is refused as if it weren't there, and D1 never decides it. Route 70 lists a personal connection to its
            owner only (marked Only you); routes 162 to 169, 71 and 72 answer 404 to anyone else. Remove (route 171) is
            the one exception: any Admin may remove it by id, because its owner may have left, and the hub doesn't check
            `owner` there. A tool change on it is told to its owner alone, never to the other Admins. Its approval cards
            and audit lines still name it to Admins (decision 0033). The acting member (`server/routines/acting.ts`) is
            a chat's or job's own active person; a routine run's creator only while the routine is a live team routine,
            the run is on its current rev and its instruction was last written by its creator
            (`routines.instruction_by`, migration 0904), and the run is the schedule's or the creator's own Run now
            (another Member's or Admin's Run now gets none); after another Admin rewrites it the routine runs with no
            personal connections, theirs or the creator's, until the creator writes it again. The prompt names a
            personal connection only to its owner's runs (the hub's `listConnections` owner; an unreadable list names
            none), the actions route lists its writes the same way, and an outbox write carries its asker as the acting
            member. Taint stays brand-wide and the Library is the team's (decision 0033)
  Covered:  hub/connections/personal.test.ts, hub/connectors/slack/delivery.test.ts (a personal Slack is never the
            brand's), server/routines/acting.test.ts, server/migrations/0904.test.ts, server/prompt/connections.test.ts
            (failure 8), server/egress/hub.test.ts (the acting member from the grant only),
            server/egress/acting-writes.test.ts, server/outbox/hub-call.test.ts, server/api/tools.test.ts (route C to
            its owner only), server/db/tool-connections.test.ts (the owner's notice),
            server/api/tool-connections/registry.test.ts (route 161's flag), src/screens/tools/connect/who-uses.test.ts,
            src/screens/tools/page/mcp-row.test.ts
  Gaps:     no e2e drives Only me end to end; a personal connection whose owner is removed stays until an Admin removes
            it by id, and no screen lists it to anyone (backlog); it counts toward the brand's 20 connections where no
            one else can see it; Members connecting their own tools comes with the Gmail build

Tools: a tool connected by address (Stage 1 M4-U2a; mockup set 2, Wasim's picks 1A, 2 in 1A's layout and 3A; product
only)
  Path:     Tools (`#/tools`) -> a row filed under Connected (it has worked) or Being connected (still being set up) ->
            the tool's page (`#/tools/mcp:<slug>`). The same page is where the admins' bell notice for a changed tool
            links, and where a sign-in's return lands (`/tools/mcp?connected=1`, or `?connect_error=<code>`)
  Selector: rows `[data-mcp-row]` (the vendor's logo tile when its exact address is a known one (Slack, or a catalog
            entry with a file in `public/logos`), else a tile of two letters; name, what it's for, the status: "Being
            connected", "Needs review" for an Admin, or Connected, "Sign in again", "Needs a new key", "Unavailable"
            with an amber dot where someone must act); the page: h1 (the name, with the same mark at xl), the status tag
            `[data-tool-status]` by the name, "Ask about <name>" (a live tool), then one of: the one notice
            `[data-tool-notice]` (with an Admin's button to the ladder), or the "being connected" card
            `[data-tool-setup]`; "What your Inhouse agent can do with <name>" (`[data-ability=<tool>]` rows tagged On,
            Asks first, Hidden, Waiting for review, Off or Not used; "Show all N" past six); "Connection" (Sign-in or
            API key, Address or Only sent to, Tools checked) with Pause access and Disconnect for an Admin; (S-40)
            "Approvals" `[data-members-approve=on|off]` before Connection on a listed tool
  Expected: a known address (Slack or an exact catalog endpoint) wears its vendor logo on the row and the page; an
            unknown, look-alike or prefix address keeps the initials; the address never reaches the browser, only the
            logo key (`connection.logo`; a key the build doesn't know reads as none, and a hub `destinations` we can't
            read costs the logo only); status sits by the name and the page says one thing at a time; a connected tool
            with nothing wrong says nothing. An Admin's buttons open the connect ladder (the sign-in and the key are
            given there, never on this page). "Needs a new key" (the key was refused on use) and "Sign in again" (the
            login ended, or the grant covered less than was asked: `?connect_error=scope_mismatch` says "The sign-in
            didn't give the tool all that it needs. Sign in again.") show one notice that says what stopped and what it
            means (the rows below say "Waiting for a new key" or "Waiting for a sign-in", not Off); an Admin gets "Add a
            new key" or "Sign in again", which opens the ladder, and a Member reads "Ask an admin." and gets no button.
            "Tools changed" (`connection.changed` > 0): the tool stays Connected, only the changed ones are Hidden, one
            notice names how many and says an admin checks them; a Member can do nothing, an Admin's "Review the change"
            opens the ladder at the review with the changed tools in the lists. A Member sees a tool being connected as
            "Being connected" with no step and reads neither the connection (route 162) nor its tools (route 168). An
            Admin sees "Finish connecting" or "Review the tools" with a button to the ladder, and Connected -> "Open
            <name>" there lands on this page. A link to a connection when the tools by address couldn't be read shows
            the page's failure and Try again, never "That page doesn't exist". (S-40) Approvals says who approves the
            tool's changes in plain words: an Admin gets the switch "Members can use changes in <name>" with "A member's
            change in <name> works as yours does: On runs it, Ask each time shows them its card." (the brand setting
            `t:mcp_member_approve`, a set of tools: turning it on here adds this tool and leaves the others; toast,
            audited `setting.changed`; a Member's write of it is refused 403 with no line, and so is an Admin's demoted
            or removed after the route let them through, for any brand or technical setting), a Member reads "Your
            changes in <name> work as an admin set each tool: On runs them, Ask each time shows you the card first." or
            "Each change in <name> waits for an admin's approval." with no switch. The page's code is in the Tools
            chunk; the demo shows what a brand's people see of it (Stage 1 M4-U2b, D3: see "Tools: tools connected by
            address in the demo" below). A tool a reviewed manifest classes destructive says "This tool can delete
            things." under its row (`[data-destructive]`), as in the connect review.
  Covered:  e2e/real/tool-page-ui.spec.ts (desktop and phone, light and dark, axe and a screenshot of each state: "Needs
            a new key" and "Sign in again" for an Admin (to the ladder, and a sign-in that granted less) and a Member,
            "Tools changed" for a Member and an Admin, a quiet connected tool, a Member's tool being connected, an
            Admin's ladder to Connected and "Open"), src/screens/tools/page/view.test.ts,
            src/screens/tools/page/McpToolPage.test.ts (S-40: the switch and the words per role; its mark: the logo or
            the initials), shared/known-logo.test.ts (exact address -> key; every key has a file; the contract keeps
            only known keys), src/screens/tools/page/mcp-row.test.ts (the row's mark), server/api/tools.test.ts (route C
            carries `logo`, never the address), server/db/tool-connections.test.ts (the logo is carried, never stored;
            an unreadable `destinations` costs only the logo), e2e/real/members-approve-ui.spec.ts (S-40: the switch
            round-trips after a reload, its audit line the Admin's; a Member's PUT refused with no change and no line; a
            Member's words), server/api/settings.test.ts (S-40: brand scope only; one audit line with the tool's id; a
            demotion or removal after the route's check refuses the write), shared/contract/settings-table.test.ts (the
            mark's rule), src/shell/tool-route.test.ts, src/screens/tools/connect-return.test.ts,
            server/notices/store.test.ts, server/db/tool-connections.test.ts, server/db/tool-connection-tools.test.ts
  Gaps:     no e2e or visual baseline shows a logo on a connection (the demo's `act-tool-larkdesk` is invented and keeps
            initials); "Signed in as" (no route carries the login's account name); the key's "Replace key" on a live
            connection (the ladder takes a key only while it waits); old and new text of a changed tool side by side
            (the hub keeps the hash of what was confirmed, not its text); the tool's last use ("Last read"); a 403
            `insufficient_scope` while the tool is used answers `scope_mismatch` with no state of its own, so the page
            shows "Sign in again" only from the hub's `sign_in_again` state or the sign-in's return

Tools: tools connected by address in the demo (Stage 1 M4-U2b, D3: only what a brand's people see)
  Path:     the demo (Normal and Cap reached) -> Tools (`#/tools`) -> Larkdesk under Connected, Ledgerline under Being
            connected; the bell's "A connected tool changed. Your Inhouse agent won't use it until an admin reviews it"
            (a day old, read) opens Larkdesk's page (`#/tools/mcp:larkdesk`)
  Selector: as "Tools: a tool connected by address" above: `[data-mcp-row]`, the page's `[data-tool-setup]`,
            `[data-tool-notice]`, `[data-ability=<tool>]`
  Expected: Larkdesk is live with one tool that changed since an admin confirmed it: its page shows one notice ("One
            tool changed, so it's hidden"; the Admin reviews it: "Review the change"; a Member reads "Ask an admin to
            review it."), the changed tool is Hidden, the read tools are On and the close tool Asks first; Larkdesk is
            marked "members can approve" (sample data), so its Approvals row is on for an Admin, who can turn it off and
            on (saved like the demo's other settings, so it holds after a reload), and a Member reads their own words;
            Ledgerline waits for a sign-in: its page shows an Admin "Finish connecting Ledgerline" with Continue
            connecting (the demo's connect page says "Connecting a tool isn't part of this demo."), and a Member sees
            "An admin is setting this up" with no step and reads neither connection nor tools (the reads are refused).
            The demo has no connect ladder (no Connect a tool): its detect, prepare and confirm calls are refused. A
            script's work shows in the Larkdesk chat's steps (below). The first day, Loading and Tool disconnected
            scenarios list none of them; Tool disconnected says "We couldn't read your custom tools, so they aren't
            listed here. Reload to try again." (the hub's `connectionsUnreadable`), and a link to one of them says it
            couldn't be read
  Covered:  src/agent/mock-actions.test.ts and e2e/any-tool-cards-ui-phone.spec.ts (the five things D3 names, each on
            sample data, in light and dark; no request leaves the app), e2e/visual.spec.ts (act-tools, act-tool-larkdesk
            (with the Approvals row, S-40), act-tool-ledgerline, act-tool-disconnected-unreadable),
            src/agent/mock.connections.test.ts (the summary and the page's read say the same; the refusals; which
            scenarios have them)

Chat: a script's step in a trace (Stage 1 M4-U2b, N47; the server's label and the demo's Larkdesk ticket chat)
  Path:     a chat whose answer ran `code_run` -> its steps line -> the row "Running a script"; the demo's "Close Maya
            Lin's refund ticket" chat; Activity's "How your Inhouse agent worked it out"
  Selector: a steps row with the `code` icon titled "Running a script" (a trace's tool step; the trace window's row
            carries the step's detail)
  Expected: a script is its own step ("Running a script", the product's `stepLabel` for `mcp__apps__code_run`; every
            other tool stays "Using a tool"), drawn with its own icon, and Activity's plain view says "Ran a script."; a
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
            stored text the model reads, refreshed first when its list is stale); every new tool is `new` and never used
            until an Admin confirms it `read`, `write` or `off` by name, hash and generation (route 169, `ifRev`); a
            tool whose definition changes is hidden (`changed`) until confirmed again, one that leaves is `gone`, one
            past the bounds `rejected` (S-24: a tool's `outputSchema` is never judged, so a rich one doesn't reject it);
            a list that can't be refreshed blocks every call and marks nothing gone (the connection shows
            `unavailable`). The copy is synced when the Tools page loads, at each turn's start and every 5 minutes on
            BrandAgent's sweep, and for that one connection before route 169 (a confirm) or route 164 (trust) answers,
            so the next turn's prompt and tools already carry the confirmed write tool or the new trust (route 171
            writes its tombstone and drops the tool rows in its own batch); a sync that fails there is logged and the
            next one catches up; the page's `connection.changed` counts the hidden changed tools; each change gives one
            Activity line ("connection.tool_changed") and, for a confirmed tool now hidden, one bell notice to the
            admins ("A connected tool changed. Your Inhouse agent won't use it until an admin reviews it"). M4-T: the
            agent's read list (`/hub/`) holds each confirmed, unhidden `read` tool of a live (or `unavailable`) unpaused
            connection, as `<slug>_<tool>`, with our line naming the connection before its quoted description; a write,
            new, off or hidden tool never runs there; its answers come framed as outside data, and one past 128 KB is
            cut, never refused (S-21: what fits, in order, then a last part "cut here: N more bytes"; the leak check
            reads the whole kept answer, JSON cut short included, and a dense answer is cut to the ids it can read; a
            read's call waits up to 45 s, S-23); a call to an untrusted connection carrying another tool's data is
            refused in plain words before anything is sent ("too long" for arguments the leak check can't read); routes
            71 and 72 take a connection's id (pause hides its tools; an open connection has nothing to disconnect) A
            confirmed write tool's call (Stage 1 M4-W2, `mcp.tool.call`; no switch and no ceiling row since one-door
            slice 4) is an exact card any admin answers, its guardrail `unreviewed`, never covered by "Always allow";
            its card names the tool and the connection and lists every argument; a sixth waiting one in a chat is
            refused; it goes out once after the hold, and a trust flip, a confirm, a changed tool or a pause during the
            hold stops it (it fails, nothing sent). M4-K1: `code_run` runs a script over `shop.graphql` and
            `tools.<server>.<tool>` (Shopify's read tools and trusted connections only, the brand's Slack connection
            among them once trusted; an untrusted one isn't there and isn't described), with 200 calls, 32 MiB read, 120
            s, 24 KB returned and one call in flight across all of them (S-22, Wasim 2026-12-03; a Shopify THROTTLED
            answer holds the script's later Shopify calls until the wait it gave has passed, each refused with "retry
            after N ms", never past the script's deadline; an HTTP 429 from Shopify counts the same, with its
            Retry-After); code mode is listed while Shopify is connected or (S-25) while a trusted connection has a read
            tool, so pausing Shopify no longer stops scripts over trusted connections (only their `shop.graphql` and
            `tools.shopify.*`, which refuse with Shopify's own code); a changed tool or a paused connection is refused
            inside a script; an answer a connection's data reached comes framed as outside data; `code_describe` gives
            TypeScript declarations for only the tools asked for (at most 20). M4-G removed `shopify_script_run`:
            `code_run` is the one script tool, and the system prompt (v7) sends the agent to it for many records and to
            `code_describe` for types. M4-K3: in a `code_run` call admitted for the main agent's live turn (only while
            any write operation is on), a write in the script (a compiled write's tool, or a trusted connection's
            confirmed write) doesn't run: it is proposed (`{ proposed: true }`, at most 50, not one of the 200 calls; a
            refused one is; at most 252 `tools` calls in all) and, only once the script ends cleanly, each proposal goes
            to Approvals exactly as the same write tool call would (a kind of two or more past the bulk threshold joins
            one collecting card; the same write proposed twice is asked once; no wait); the agent reads each one's
            outcome after the script's answer; the same call again answers from what was kept and never runs the script
            twice; a helper's script, or one not admitted, throws on a write
  Covered:  e2e/api/mcp-writes.spec.ts, server/egress/mcp-writes.test.ts, hub/connections/write-call.test.ts,
            e2e/api/connections.spec.ts, e2e/api/connections-tools.spec.ts, e2e/api/mcp-reads.spec.ts,
            e2e/api/code-run.spec.ts, hub/codemode/code-run.workers.test.ts, hub/codemode/proposals.workers.test.ts,
            hub/codemode/{tools-binding,code-script,isolates,script-bytes,proposals,list-cap}.test.ts,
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
  Path:     Tools -> "Connect a tool" -> the address `https://mcp.slack.com/mcp` -> the brand's own Slack app (client id
            and secret; Slack has no Dynamic Client Registration, so detect answers `signin_needs_app`) -> sign in ->
            the tool's page (`#/tools/mcp:<slug>`), as any tool connected by address
  Expected: Slack's reviewed manifest (`hub/connectors/mcp/manifests/slack.ts`) is the first one a deployable hub
            carries. Every upstream tool is listed except the hidden ones: `slack_search_public_and_private` unless the
            hub var `SLACK_PRIVATE_SEARCH` is exactly `on` (policy `privateSearch`), and `slack_read_file` always (it
            reads a file wherever it was shared, DMs included). On connect the hub's defaults set its reads On,
            `slack_send_message` (class `send`) Ask each time, every other write Off, and a tool the review doesn't name
            Off; from then on each write follows its switch (Off, Ask each time, On) and the Members mark like any
            connected tool. The sign-in asks exactly the manifest's scopes, never Slack's own `scopes_supported` (which
            lists `im:*` and `mpim:*`): no DM scope ever, `search:read.private` and `groups:history` only under
            `privateSearch`; Slack's path-less resource (`https://mcp.slack.com`) is the one accepted, and a grant
            carrying any scope past the ones asked (a DM's, or a private one the policy no longer asks) is refused
            `scope_mismatch` and never stored. Every call has its channel-type arguments fixed to public channels
            (private ones only on the policy's private search) over whatever the model sent, and those arguments are
            left out of the schema the model reads; a call sends only the arguments the tool's own schema declares, and
            the public search takes a channel type only if it is `public_channel`; a read's `channel_id` must be a
            public channel's `C` (a private channel's `G` only under `privateSearch`), and every write that names a
            channel (a message sent, scheduled or drafted, a reaction, a file shared) names a `C` channel only, else
            `invalid_args` and nothing leaves. A `C` id isn't proof of a public channel (a newer private channel carries
            one too), so before any send or write that names one, and before any read that names one while
            `privateSearch` is off, the hub asks Slack's `conversations.info` and lets the call leave only for a public
            channel (manifests/types.ts `publicChannel`); a channel Slack can't find or an answer it refuses lets
            nothing leave. The connection is pinned to the Slack workspace (team) of its first sign-in (`pinTeam`): a
            later sign-in to another workspace is refused `workspace_mismatch`, and the received token is revoked. A
            refused sign-in never revokes the token the connection holds (a same-token re-consent); any other token it
            received is revoked. Slack's metadata names no revocation endpoint, so the review names Slack's own
            `auth.revoke` (`bearerRevoke`, the token as a bearer, only `{ ok: true }` counts as revoked): detect takes
            it as the binding's revoke address, and a disconnect or a refused sign-in ends the token at Slack. A tool
            the policy showed leaves route 168, the read and write lists and the confirm the moment the policy is off,
            before any list. Slack's era is pinned to the 2025 protocol on every call, list and the sign-in's check
            (never probed with `server/discover`). Since T3b this connection is the brand's Slack, the only one: the hub
            names it in its accounts answer (connector `slack`), and `slack.channel.post`, notify-Slack, the alerts
            mark's brand grant, the channel list and its daily limit, Settings > Slack notifications, the ceiling's
            channel list and the Tools page's Slack channel all run on it (`hub/connectors/slack/outbox.ts` and
            `delivery.ts` post through `postToSlack` with the connection's token, after the account and channel checks).
            With more than one Slack connection, the brand's is the signed-in one with the oldest login (paused or not,
            so a pause stops the posts and never hands them on); one waiting for a sign-in never shadows one that works.
            Its connect time is its current login's start, so a disconnect then a sign-in moves it: every grant and
            approved card dated to the old login goes stale even if route E's row write was lost. A Slack connection the
            hub can't read drops only the Slack row from the accounts answer (logged); Shopify's still answers. The
            static `slack:workspace` account, its route 68 sign-in, its route table and the `oauth_mcp` machinery are
            gone. The system prompt names Slack in its connections line (by name and `teamslack_*`), never the apps
            line; the Slack channels line follows the connection. Rows written under the old `slack:workspace` id
            (grants, the account row) stay inert: nothing reads them as the brand's Slack, so they cover nothing.
  Covered:  hub/connections/slack-manifest.test.ts (detect, `auth.revoke` as the revoke address, the app, the sign-in's
            scopes and resource, a wider grant refused, the list, the defaults, hidden tools refused and gone from the
            lists once the policy is off, fixed arguments on the wire, undeclared arguments and channel types refused,
            the channel rules with and without the policy, a private `C` channel refused before a send and before a read
            without the policy, the send on Ask then On, another write Off, the era on calls and the sign-in, the
            workspace pin, the live-token rule, the bearer revoke), hub/connectors/mcp/manifests/manifests.test.ts,
            hub/connectors/slack/delivery.test.ts (the brand's pick, the connect time moved by a disconnect and a
            sign-in), hub/oauth/list-accounts.test.ts (a Slack read that fails drops only its row),
            hub/connections/record.test.ts (the connect time never goes back),
            server/outbox/write-safety.property.test.ts, server/notify-slack/routes.test.ts, server/api/tools.test.ts,
            server/api/tools-accounts.test.ts, server/prompt/connected.test.ts, e2e/api/connect.spec.ts,
            e2e/api/tools.spec.ts, e2e/api/notify-slack.spec.ts
  Gaps:     a brand's Slack app needs the write scopes and the connection signed in once (an ops step per brand; house
            needs Wasim). The hub's `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_TEAM_ID` vars are no longer read
            (the brand's app is given on the connection), but stay in the hub's config and its checks until a config
            change retires them.

Tools: Slack channel
  Path:     Tools -> Slack
  Selector: Slack row
  Expected: its own page with channel details and no tool abilities; before Act it says "included from Act"; Back
            returns to Tools
  Covered:  e2e/slack-channel.spec.ts

Skills: list
  Path:     Skills (`#/skills`)
  Selector: tabs "Show skills" (All, Built-in, By your team), search, "Create a skill", skill rows each with a sharing
            tag (`data-sharing-tag`), the suggestions' Create buttons
  Expected: a brand skill's row carries a tag naming who uses it (Stage 2 A1, mockup 1B): "Whole team", "Only you" on
            your own private skill, "Only <first name>" on another person's (an admin sees those; a member never sees
            another person's private skill), never "Just me"; Inhouse's built-in skills have no tag; search filters the
            list; a row opens the skill's page; Create a skill opens a new chat holding `Create a skill that ` (the
            agent's Skill Creator makes it with the person and saves it with `skill_save`, private to them until they
            share it); a brand skill's row says "Made by <name>" (or "Made by a former member" once the maker's personal
            data is deleted); a suggestion's Create (shown to anyone who can chat) opens a new chat holding
            `Create a skill that <its description>`; the product lists the six built-ins (PDF, Word, Spreadsheet,
            Slides, Skill Creator and About Inhouse, which answers questions about Inhouse itself and loads only for
            those), built from the plugin's `SKILL.md` files (`server/skills/built-in.ts`, a Vite glob, so a new folder
            shows up with no code change), each with the file's own `description` as its line (the engine's bundled
            `dataviz` is turned off, 2026-12-05: the agent drew charts as PNGs instead of the answer's Mermaid block, so
            it is neither listed nor allowed), then the brand's own from `GET /api/skills` (read again each time the
            page opens, and after every run) with no Off badge
  Covered:  e2e/page-details.spec.ts, e2e/pages-polish.spec.ts (First day: a suggestion's Create opens the chat with the
            create-skill ask), e2e/sample-data.spec.ts, e2e/ui-round-3.spec.ts, e2e/api/skills.spec.ts,
            e2e/api/brand-skills.spec.ts, src/agent/http/skills.test.ts, e2e/ship/memory-skills.spec.ts (S6, S7, S9,
            S10), src/screens/skill-sharing.test.ts, e2e/stage2-ui-demo.spec.ts, e2e/stage2-ui-demo-phone.spec.ts,
            server/skills/built-in.test.ts, build-support/skills.test.ts

Skills: a skill's page
  Path:     Skills -> a skill (`#/skills/<slug>`, a link the app keeps, one per skill: Inhouse's built-in skills keep
            the plain slug and a team-made skill with the same name gets "-2"; an unknown slug goes back to Skills once
            the skills have loaded)
  Selector: link "Skills" (back), the h1 with the icon tile (and the demo's Off), Try in a chat, the try-it strip
            (`data-skill-try`), "Instructions" (the skill's body as clean text; a placeholder card of the same place
            until it is read; a built-in's page always has them), group "References" under it (U-09, a heading
            "References · N" and one collapsed section per reference file), complementary "About this skill" ("Who uses
            it" with the sharing switch, Made by, Who can change it, Used; Tools it reads, Used by); a brand skill its
            maker or an admin may change: the sharing switch "Share <name> with the whole team" (`data-sharing-label`
            reads "Whole team", "Only you" or "Only <first name>"), "Edit in a chat" (only on a private skill of the
            person's own: the agent refuses a team skill), and "Delete skill" in "More for <name>" with the "Delete
            skill" window; demo only: "More for <name>" (Turn off, Turn on)
  Expected: turning sharing on asks first ("Share with the whole team?", naming the saved version: "as saved today at
            10:42 AM") and sends route 87 with the rev of the version the page read; turning it off needs no question;
            "Who uses it" reads "Only you" on your own private skill (the demo's Wholesale order summary, which keeps
            "Edit in a chat"), "Only <first name>" on another person's and "Whole team" once shared, and a team skill
            has no "Edit in a chat"; "Only you" and "Edit in a chat" follow the server's `madeByMe` (the reader's member
            id is the maker's), never a name match, so two people with the same name never read each other's skill as
            their own; a team skill whose maker has left (the server's `makerLeft`) shows the switch with the server's
            no-owner words as its reason (an admin deletes it instead) and its help line says only "Everyone's chats and
            routines use it."; the switch is disabled while a change saves; a stale rev (409) shows the skill as the
            server has it and reads its instructions again, so the next Share sends the rev of the version on screen; on
            a phone "Who uses it" sits above the instructions; a private skill's Delete says only its maker's chats stop
            using it; every one of the 12 sample skills has a full body (When to use, Inputs, Steps, Safety, What you
            get); Try in a chat starts a new chat holding `Use the "<name>" skill: `; the strip asks its example;
            turning a skill off shows "Off" and survives a reload; the product reads the instructions from
            `GET /api/skills/:name` (frontmatter dropped, rendered by the same Streamdown renderer in its page look,
            with larger type; images stay text there); the page shows only the skill's own words and the fixed labels
            (U-08): the line under the title is the file's `description`, the byline says only "Changed on <date>." (who
            made it is the rail's "Made by", said once), and `/api/skills/dataviz` is a 404 (the name stays reserved, so
            a brand can't make a skill called dataviz); the page is steady from its first paint (U-07): the
            "Instructions" label, the card (a placeholder of fixed height until the instructions are read, or "Couldn't
            load the instructions" with Retry when the read fails) and the side rail are there at once, so the rail
            never moves; route 79 sends each built-in's `updatedAt` (the same date route 84 sends), a list refresh keeps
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
            skill only (going to another skill never shows it there); route 84 answers a client that sends the
            `X-Inhouse-Skill-Page: 2` header in the current shape and any other in the first (a string body and no
            `references`), so a tab opened before this change reads it; a chat-made skill the demo saved before skills
            carried instructions opens with some made from its description; reference files (U-09, `references` on route
            84: path, title and text; a built-in's are `references/**/*.md` beside its SKILL.md in path order with
            frontmatter stripped and licence and notice files left out; none today, and a brand skill's come with U-09b)
            are one collapsible section each under the instructions, all collapsed (`aria-expanded="false"`, no
            reference text in the page), several can be open at once, an open one's text renders like the instructions
            and is built only while it is open, Enter and Space toggle and Up and Down move between the triggers, a
            reload collapses them all, and a skill with none shows no "References" heading (the demo's Reorder check has
            three: Supplier terms, Seasonal demand and Stock alerts) and shows no "Works from" and no stage tag (Stage 1
            M2-I; the demo too since decision A13) and no "Used" when there is none; "Made by a former member" shows
            when the maker's personal data was deleted; "Who can change it" says "<maker> and admins" for a brand skill
            ("Admins" once the maker's data is deleted) and "Inhouse" for ours; Edit in a chat opens a new chat holding
            `Change the "<name>" skill: ` with the caret after it (the demo saves the change and dates it); Delete skill
            asks in the page's own window (Cancel keeps it and gives focus back to More, which opens the menu again at
            once), then deletes at the skill's rev, goes back to Skills and says so; a concurrent deletion keeps the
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
            e2e/api/brand-skills.spec.ts, src/screens/skills.test.ts, src/shell/route-sync.test.ts,
            src/agent/mock.brand-skills.test.ts, src/agent/http/skills.test.ts, server/brand-skills/store.test.ts,
            e2e/ship/memory-skills.spec.ts (S9, S10), src/screens/skill-sharing.test.ts, e2e/stage2-ui-demo.spec.ts,
            e2e/stage2-ui-demo-phone.spec.ts, e2e/skill-references.spec.ts, e2e/skill-references-phone.spec.ts,
            e2e/real/skill-page.spec.ts, e2e/api/skills.spec.ts, server/api/skills.test.ts,
            server/skills/built-in.test.ts, build-support/skills.test.ts, src/screens/skill-read.test.ts,
            src/agent/mock.upgrade.test.ts (visual states `act-skill-loading`, `act-skill-references`,
            `act-skill-reference-open`), server/brand-skills/skill-caps.property.test.ts,
            server/migrations/0896.test.ts, shared/brand-skills.property.test.ts

Usage
  Path:     account menu -> Usage (it isn't in the sidebar; the palette lists it)
  Selector: month picker, daily bars
  Expected: totals agree in every breakdown; bars are one tab stop with arrow, Home and End; a cap below spend shows the
            capped state; product loading waits (`Loading usage.`) and failed reads show `LoadError` with Retry;
            `usageSummary` uses the real month length from `monthKey` and guards empty `daily` arrays and `$0` caps
            without `$NaN`. In the product a routine's turn (a turn in a chat the Inhouse system owns) counts as a job
            run: Jobs run counts it (one run per chat, so a run that parks on a question and resumes is still one run,
            while its spend counts every turn), the Job tab lists one row per routine with its spend and runs, the
            routine's chat counts as a conversation (Conversations = Questions asked + Jobs run when each person's chat
            holds one question), and it is not a question and not a row on the Person tab, so Person and Job together
            add up to the month's spend and Model alone does too; the product has no Tool tab (the demo keeps it)
  Covered:  e2e/app.spec.ts, e2e/page-actions.spec.ts, e2e/edge-cases.spec.ts, e2e/api/usage.spec.ts,
            server/usage/api.test.ts, src/lib/product-flow.test.ts, src/state/usage-summary.test.ts
  Gaps:     a past month can show "Other routines" in place of a routine's name: routine slots are deleted after the
            steps retention period while usage turns are kept, so the name can no longer be found; a run whose first
            turn is in an earlier month also shows there (follow-up filed)
