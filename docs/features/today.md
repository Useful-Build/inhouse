# Today

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

In the product build Today, Activity, the bell, the Library and Routines are real, backed by the API (P4 routes 52 to
66, and route 86 for a routine's own runs), not demo data. The `?demo` entries below describe the demo build. Product
proof: `e2e/api/today.spec.ts`, `e2e/api/activity.spec.ts`, `e2e/api/bell.spec.ts`, `e2e/api/library.spec.ts`,
`e2e/api/routines.spec.ts` on the test build and the ship spec `e2e/ship/watch.spec.ts` (S1 to S8).

Today: the page frame and header (Today and New Task redesign)
  Path:     Today on a computer, in every state
  Selector: `[data-today-frame]` > `[data-today-header]`, `[data-today-middle]`, `[data-bottom-dock]`;
            `[data-today-date]`, `[data-today-status]`, `[data-check-line]`, `[data-approvals-line]`, `[data-today-side]`,
            `[data-today-stake]`, the progress ring (`role="img"`, "N of M handled today"), the band dots (group "Cards by
            band"), `[data-check-dots]`, `[data-tool-notice]`
  Expected: the header (full width, 44px inset from the page's edges, padding 40 44 0 at the window's top on 1440 x 900;
            the top bar floats over it and shows no title on Today) holds the long date ("Monday, December 14"), the greeting h1 with the headline under it in
            muted text ("6 things need you today."), and a status row: a 7px dot per check of the day (`role="img"`, "Checks
            today: 7:30 AM done, ... and 6:00 PM still to come", a tooltip too: filled once it ran, outlined while it's to
            come, amber for one that stopped; a weekend's one check is one dot) with "Checked 2:00 PM. Next at 6:00 PM."
            from `check.lastAt` and `check.nextAt` (the check's own time, not the minute it ended; the routine's last and
            next when the server sends neither; every "Last full check" on Today is `check.lastAt` too, not the
            time the figures were read, which a check that then fails also writes; with no `lastAt` it's that time,
            except beside a status card, where no time is named), or while a check runs (even a Run now outside a scheduled
            slot, with cards open too) "The <time> check started. Usually done in about 3 minutes." (hiding an earlier check's
            notice while it runs), or the amber line with its fix for a status card or a store that isn't
            connected (no line when the store's login ran out: the banner under it says it, with Reconnect); a partial read keeps the line with the areas it missed ("The 7:30 AM check couldn't read
            everything: refunds, returns."); and the Approvals chip ("{n} waiting for you · Open Approvals", hidden at 0,
            counting what the sidebar badge counts). A tool the check couldn't read at all (`skippedTools`) has its own
            row under the header, in the warning tint: for an admin "Klaviyo needs reconnecting, so email checks were
            skipped at 2:00 PM." with "Reconnect Klaviyo" (opens the tool), or "Stripe wasn't read at 2:00 PM, so payment
            checks were skipped." with "Check again" when Tools shows it working now, whatever stopped the check then; for a member "Klaviyo wasn't read at
            2:00 PM. Ask Sara to reconnect Klaviyo." with no button. Several tools with one reason share a row ("Open
            Tools"). The row goes by the brand's own connection of that tool, never a person's own of the same vendor:
            its state, its name and the tool the button opens. The server records each skipped tool's reason (`login_expired`, `paused`, `unavailable`, or `not_read`) on the slot and
            serves it on `GET /api/today`. A tool an Admin switched off for the check is never one of these: the
            clear day's receipt (a passed check with no figure says its limit under its name: "Over 3 days", then "None") lists it as its own row, "<Tool>, Off for this check" (`data-receipt-off`, from
            `offTools`), while the brand still has it connected. A page left open past the next check's time reads again until that check shows,
            and once more 13 minutes after its time (also on a page opened within those minutes), so a check that never started gets its status card without a reload. The date, the greeting (morning from midnight, afternoon from 12:00, evening from 17:00, all on the brand's clock) and
            every relative time are redrawn at the top of each hour and when the page is shown again. With cards the right side shows the money at stake (the sum of the
            live cards that lead with money, so it can be checked against the cards: one that leads with a count is never in it, even with
            an amount; "at stake" when it covers every card, else "at stake in 3 of 6", with "plus N in another
            currency" for amounts it can't add; no card that leads with money: no sum and no words in its place), a 52px progress ring
            (handled of all today's cards) and a pill of band dots (Now, Today, This Week; one dot a card, the front one
            wide; a click turns the ring to it; a handled card's dot is in the brand colour and opens Handled today on that card). The middle row takes the rest of the
            window. The frame is a size container: the header's top air, the status row's top margin and the composer dock's
            bottom air ease down with the frame's own height from their board values at 1440 x 900 to short-window floors,
            and the ring (stage, dock and hint) scales continuously between 0.76 and 1 to fit the room left between the
            header and the composer, giving the freed room back so its dock and hint stay above the composer at any height;
            while the composer is open the ring's 0.94 lift composes with that scale, its lift is capped to the room above
            the switch (so the switch stays in view on short windows) and its hint folds away, keeping the
            combined scale at or above 0.76, and nothing scrolls under the dock (1280 x 720 open fits at the floor with its
            margin giving back the last few pixels, at most the lift's 14px). As a long draft grows the composer (to its
            8-line cap) the middle gets what's left and the ring refits down to its floor; past that the middle scrolls,
            kept at its end while composing, so the front card's actions stay in view above the composer and nothing is
            cut under it; handled lists and scenes keep their
            readable text and scroll by design rather than shrinking, inside the panel below the switch so the switch stays
            visible and the composer stays at the foot, their composer lift capped to the room above the switch. Where the
            open composer leaves the ring no room even at its floor, the greeting and the right side step aside, then the
            header's notices if it still doesn't fit, so the switch stays in view (a draft over 3 lines keeps the header); all stay readable to a screen reader and
            return once the composer closes (after the click that closed it, so that click lands). The app's banner
            (a tool is disconnected, the spending limit reached) sits in the header under the status row, not above the
            page, so it arrives with the tools read without pushing the greeting down. The composer is docked at the foot in every state (cards, scenes, loading,
            errors), the same element throughout, so its text and focus survive the lists loading. A list (findings,
            tools or routines) that failed shows its own error with Retry, never a quiet day or day one; a status card
            from the server ("The 7:30 AM check didn't finish") is the amber line with its fix ("Run the check again",
            "View routine", "Open Connectors"), beside a skipped tool's own row too (that row stands in for the line only when
            the check missed nothing but the tools the rows name, `toolRowsSayIt`), and the headline says "Your store wasn't checked today."; the phone keeps its
            stacked list and its old header (decision 0031).
            In a scene the headline and status row are the scene's own (src/screens/today/scene-head.ts): Checking
            "Checking your tools now." with "The <time> check started. Usually done in about 3 minutes." (an earlier failed
            check's notice stays hidden while it runs); Clear the headline with the quiet check line; All handled
            "Nothing else needs you today." with the check line and the cards' own right side ("$0.00", "nothing left at stake"; the ring alone when no handled card led with money); Day one "The first check runs as soon as <Store> is
            connected." (or "<Store> is connected. The first check starts within a minute or two."; in amber, what holds it and
            what to do: the agent paused, the check off or deleted, the store paused in Plugins > Connectors, the spending limit reached or not set); Check stopped "The 2:00 PM check stopped early." over "Stopped
            2:03 PM. Last full check 11:30 AM.", with no button beside it (the card has the fix); Checks paused the
            status card's words, or "Disconnected <when>" (Store disconnected says the login expired, as the banner does); Couldn't load "Couldn't reach Inhouse."
  Covered:  e2e/today-ring.spec.ts, e2e/today-redesign.spec.ts, e2e/dots-and-today.spec.ts, e2e/app.spec.ts,
            e2e/today-scenes.spec.ts (each scene's headline and status), e2e/today-fit.spec.ts (Ask Inhouse at 1100 x 700 keeps the switch in view with the composer's card attached, also with a tool disconnected, and one click works from the empty focused composer; short windows fit the ring
            and scroll below its floor, the open composer composes its lift with the fit scale and fits at 1280 x 720 with the
            switch visible, a 12-line pasted draft at 1440 x 900 and 1280 x 800 keeping the front card's actions in view
            above the grown composer, 1100 x 800, 1440 x 800 and 2560 x 1440 for the ring, handled list and a scene, the header's 44px
            insets on a wide screen, the paused pill clearing the header's right side), e2e/real/list-states.spec.ts,
            src/state/today.test.ts (the ring's order, the handled list, the skipped notice, a partial read against a
            whole skip), src/state/today-day.test.ts (the day's dots, the line, the tool rows by role), src/screens/today/scene-head.test.ts, src/screens/today/ring.property.test.ts (the at-stake total and its note), src/screens/today/fit.property.test.ts (the fit scale and the open margin's cap), src/screens/today/fit.pin.test.ts (a long draft stays pinned to the end while the open motion finishes), src/shell/asks-count.test.ts, src/screens/today/clock.test.ts (the hour turns the greeting and the date; the read once a check counts as missed)
  Gaps:     the board sets the font's `ss01` alternates; the app's type doesn't, so a few glyphs differ. The board's
            inline icons are the app's Material glyphs at the board's sizes. The demo's top-right switches still float
            over the header's right corner on Today. A dot says "done" for every time up to the last check that ended: which
            earlier check of the day ran isn't served.

Today: To do and Handled today (Wave 4)
  Path:     Today on a computer, with cards or once every card is handled
  Selector: `[data-today-switch]` (tablist "Today's cards", tabs "To do" and "Handled today" with `[data-tab-count]`),
            `[data-today-view="todo|handled|list|scene"]`, `[data-ring-hint]` with `[data-ring-undo]` and
            `[data-undo-count]`, `[data-dock-note]`, `[data-ring-back-to-do]`, the list `[data-scene=handled]` with
            `[data-handled][data-reason]` and `[data-back-banner]`
  Expected: the switch is centred above the ring, and opening the composer lifts the switch and the cards together, so
            the gap between them is the same open or at rest; the arrow keys, Home and End move between its tabs, and Handled today
            is disabled at 0. Its count bumps once as a card joins (not under reduced motion). Done, Tomorrow and Not a
            problem move the front card to Handled today, newest first, with its state and time. Sending an Ask Inhouse
            question does too ("Asked Inhouse", with its task); opening the composer, or taking the card out of it, doesn't.
            The line under the dock reads "Done: <title>. Undo", and from the second one "· 3 to undo, or press ⌘Z" (Ctrl+Z
            elsewhere). Undo and the keys walk back through this visit's cards one at a time, newest first, also after the
            composer opened or a task was visited; the keys are the field's own while someone types, and a dialog's while
            one is open. A refused write puts the card back where it was. Handled today is the same ring with its side cards
            0.12 darker; a stamp takes the band's place (Done, Back Tomorrow, Not a problem, Closed, Asked Inhouse, in plain gray), and the dock
            holds "Done at 2:16 PM", Open task (an asked card) and Bring back to To do, which stays on the next card until
            none is left. Once nothing is to do, the day's handled cards are a list ("You handled all 8 cards today", "Next
            check at 6:00 PM. Anything new lands here.") with an 8px gap below the switch: state (in its stamp's words), tools, title (wrapping up
            to two lines), time and Undo. Undoing keeps the list: the row
            reads "Back on Today" with Redo, and a banner says how many are back with "Show it" or "Show them", which brings
            the ring. A card a new check finds brings the ring by itself
  Covered:  src/screens/today/today-page.test.ts (the page over the demo's agent: the switch, Undo by button and keys, the
            list, an asked card, what a member gets), src/state/today-visit.test.ts (the history, refusals, an asked card's
            task), src/state/today-day.test.ts (every card in exactly one list), e2e/today-ring.spec.ts,
            e2e/today-scenes.spec.ts, e2e/today-fit.spec.ts (the handled list's gap below the switch, the switch to front
            card gap the same with the composer open)
  Expected: Today shows "Asked Inhouse" to everyone. Only the asker in the original browser sees Open task.
            The server stores a flag with Done. The task link stays local (`inhouse.ui.todayAsked.v1`, three days).
  Covered:  server/today/today.test.ts, src/agent/http/today.test.ts and src/state/today-day.test.ts
  Gaps:     Activity still records Done. Older cards have no shared flag.

Today: the ring of cards (Today and New Task redesign)
  Path:     Today on a computer with findings
  Selector: the stage `[data-ring-stage]` ("Findings ring. Use the left and right arrow keys to turn it."), cards
            `[data-finding]` (the front one `article[data-front]`, the only one exposed), `[data-ring-flip]`,
            `[data-ring-back]`, the dock (toolbar "Card actions"), `[data-ring-ask]`, `[data-ring-hint]`
  Expected: the morning check's findings stand in a 3D ring (400 x 388 cards, 40° apart on a 590px radius, perspective
            1800 at 50% 32%; with under 960px of page beside the sidebar the ring is smaller round a front card that keeps its size and
            its type, 50° apart on 440px, and under 820px 55° apart on 395px, so no card runs under the sidebar or off the window
            from 1024 wide up: `--ring-radius` and `--ring-spread` in src/index.css; a floor shadow, side cards veiled by an overlay rather than faded), ordered by band (now,
            today, this week; `band` from the server, else red is now, amber Stock this week unless its order-by day has
            come, other amber today). The
            ring turns 0.8s and each card 0.7s; past the last card it wraps on round the back the short way. The front
            card tilts toward the pointer with a sheen. A card's front: band chip, New ("New since the 11:30 AM check") or
            Moved Up ("Moved to Now at the 2:00 PM check"; neither on a handled card), area, "How I found this" led by up to three tool logos (they
            show nowhere else on the card; the button's name lists every tool), title, sub (up to 3 lines, fewer, in whole lines, when the card is full), three facts (labels and
            values line up across the three; the label row is as tall as the longest label, up to 2 lines, and a value takes
            up to 3 lines, the detail giving up a line for the third, or 2 when that would leave the detail none, one still cut off saying itself in full in a tooltip), the number that matters for its problem with its words small after it on the same
            baseline ("$1,235.94 at stake", "4 units short", "2.8% bounced"; `[data-card-lead]`, one line of text for a
            screen reader; words that don't fit beside the clock note go under the number whole, and a counted
            problem this check gave no number, or a money one with no amount, shows nothing there, never a placeholder: its title says it), its clock note (amber for Now, "Found at 11:30 AM"
            on a new card) and the suggestion, led by the logo's house standing still (a fix's other states keep their dots, person, check, error or lock); its back (front card only): every source ("Loop · Returns", "Read 41
            returns"), "The rule:", what the check saw (legacy prose as one sentence, else its found rows), "First found at the 7:30 AM check." (and
            when it moved to Now), "Read only, nothing was changed." (a back with more than fits
            fades at the bottom edge until the end of the scroll, and takes a tab stop, "What I found", so the keys
            scroll it; one that fits has neither), Open check report (`#/routines/<id>/runs/<chat>`, when
            the card has `runChatId`) and Steps (admins). `runChatId` is served on `GET /api/today` so Open check report links straight to the check's
            run report in both the demo and the product. A source row shows its record ID even when it is all digits (a legacy citation number stays hidden);
            a legacy prose finding reads as one sentence, not label and value rows; and a cross-tool card shows every one of its found rows on the back too.
            Turn by drag (0.18° a pixel, snapping on release), the Left and Right keys
            on the focused stage, the dock's arrows, a band dot, or a click on a side card. The dock: Tomorrow (snooze),
            Not a problem (asks why, then dismisses: "Today: Not a problem, and the check's rules"), Done, then Ask Inhouse, which attaches the card to the composer with a short
            question in the field (the demo's Busy morning has the board's own words per card, the product one fixed
            question per problem kind, `PROBLEM_KINDS[kind].ask`), its facts going with the question as its quote,
            opens and focuses it, and reads "In the composer" until the card leaves it (a second press takes it out).
            A send from Today's composer opens the task it starts, as New Task's does (Wasim, 2026-12-15): it shows in
            Recent tasks as running, Today's field is empty when the person comes back, and a Reply set in another chat
            doesn't ride along. The hint line (`aria-live="polite"`) reads "N of M. Drag to spin, or use the arrow
            keys.", and the Undo line after a set-aside ("Today: To do and Handled today"). Setting the last card aside
            hands over to the day's list with the composer in place.
            While the composer is open the switch and the ring lift together (translateY -14px, the ring at scale .94
            from its top, 0.45s) and the hint folds away, so nothing overlaps at 1440 x 900 and the gap between the switch
            and the cards never changes; opening eases up in one smooth move and closing eases back the same way (the fit
            reads the settled layout, so nothing jumps mid-morph); the switch and a list or scene lift together by -12px (capped to the room above
            the switch), the scene at scale .96. With reduced motion nothing
            turns, tilts, lifts or fades. A card opens no review window on a computer (its back replaces it); a draft's
            About row on Approvals still does
  Covered:  src/screens/today/today-page.test.ts (a long back fades and takes the keys), e2e/today-ring.spec.ts (the board's numbers dark and light, every way to turn, the flip, each dock action
            with Undo, Ask Inhouse and its send staying on Today, the partly checked morning, the hand-over, reduced
            motion, long facts on the tightest card: two-line values, a product's name with its code whole, nothing off the card, the tooltip), e2e/page-actions.spec.ts,
            e2e/composer-flex.spec.ts, e2e/problem-panel.spec.ts, e2e/visual.spec.ts and e2e/a11y.spec.ts
            (`act-today-busy`, `act-today-partly`, `act-today-ask`, and `act-today-busy` at 1100 x 900, 1280 x 800 and 1920 x 1080 in
            e2e/visual.spec.ts), e2e/today-fit.spec.ts (every card inside the page at 1024, 1100 and 1200 wide, the sidebar open and
            collapsed, and the front card's size kept), src/screens/today/card-note.test.ts (the house on a suggestion), src/screens/today/card-lines.test.ts (the lines the values and the detail share),
            src/screens/today/ring.property.test.ts (the
            shortest turn, every card of a 1 to 15 card day inside any page from 772px, the wrap's nearest angle, the veil, the drag snap, what a card leads with, the header's sum and its
            note), src/screens/today/today-page.test.ts (the header with money on some cards, on none, and all handled)
  Gaps:     the demo's Busy morning bands its cards by the contract's rule, so its fourth card is the open returns
            (Today) and the size-chart refunds sit in Today too, where the board draws the refunds as This Week, a band
            none of its cards has. The Normal scenario's suggestions are lowercase phrases written for "Suggested: ...",
            so they read lowercase in the card's suggestion box. With under about 760px of page (a window narrower than 1024 with the
            sidebar open) the side cards still run past the edges. When a card moved to Now isn't served, only that it did: Moved Up
            names the last check. A cross-tool card's sources can't say which tool each came from, so they wear
            all of the card's logos

Today: first-day checklist and Hide setup
  Path:     Today on day one -> Hide setup; "Finish setup"; Tools -> Show setup
  Selector: `[data-setup]`, `[data-setup-step]`, `[data-hide-setup]`, `[data-finish-setup]`, Tools `[data-show-setup]`
  Expected: setup, reconnect notices and status cards name active Admins by first name, or say "Ask an admin" if none is
            named. A status card's next step does so for a Member only: an Admin reads the step itself ("Check the Shopify
            connection"), in the product and the demo.
  Covered:  src/screens/today-connect.test.ts, src/state/today-day.test.ts and server/today/today.test.ts
  Expected: day one shows "Let's get your Inhouse agent ready." and a checklist (connect the store: Connect for whoever
            may connect tools (Tools' own answer, `can.editTechnical`), which opens the store's Tools page, being
            connected ("Connecting today" when the store has a setup date, as its row on Tools says, else "Being
            connected"), done; the first check: After Shopify, Starting soon (or Paused, Off, Deleted, Limit reached, No limit set, Didn't finish), done; invite the team: admins only, optional) in
            place of any "0 of 0 tools connected"; Hide setup leaves "Start with a question." and "Finish setup · N
            steps left" under the greeting, lasts through a reload (kept in this browser, per person:
            `inhouse.ui.setupHidden.v1`), and both "Finish setup" and Tools' Show setup bring it back; anyone else reads
            "Ask Sara to connect Shopify." under the store step, with no button; Hide setup moves focus to "Finish
            setup", and Finish setup back to Hide setup; the checklist goes once the store's first check is in (the
            optional team step doesn't keep it), and a hidden flag is cleared then; Tools offers Show setup only once
            Today's lists are read; the composer stays docked at the foot while the checklist shows or hides. The demo's
            First day and Setup hidden scenarios start it shown and hidden
  Covered:  e2e/today-redesign.spec.ts, e2e/data-states.spec.ts, e2e/visual.spec.ts, src/state/today.test.ts,
            src/state/setup-hidden.test.ts, src/screens/today-connect.test.ts (the store step's Connect and its note:
            the demo never leaves the store unconnected on day one)

Today: the first check starts by itself
  Path:     Today on day one, once the store is connected
  Selector: `[data-setup-step=check]`, then `[data-scene=checking]`
  Expected: the server makes one Run now of the store check as soon as the store's connection is live, and an open Today
            moves from day one to Checking without a reload. Shopify has no connect event (its credentials are the
            deployment's), so the routine tick looks every minute until the brand has had its first check, signing the
            store in with one small read, and every 5 minutes for a store connected later. Once per connection (its date
            in the hub), and never for a shop that had a good check. It doesn't start while the brand is paused, the check
            is off, the store is paused in Connectors or the month's budget is spent, and does within a minute of that ending.
  Covered:  server/routines/first-check.test.ts (any order of connect, disconnect, pause, switch and pass; a crash at every
            call), src/state/today.test.ts and src/screens/today/scene-head.test.ts (the words), e2e/today-scenes.spec.ts,
            e2e/api/today.spec.ts (the real hub and store, needs containers)
  Gaps:     two shops the hub names no handle for (no write app) count as one shop; a first check that fails or is lost
            isn't tried again before the next scheduled one; once retention has removed every check of a connection, a
            check switched back on starts a first check again

Today and New Task: sample questions
  Path:     Today with no cards; blank New Task
  Selector: `[data-prompt-bento]`, `[data-prompt-card]`, `[data-prompt-routine]`
  Expected: one table for the product and the demo (src/state/sample-questions.ts): no store gives the three no-tools
            questions and no routine; Shopify gives three questions from its pool, turning by the brand's local date
            (never random), skipping a topic that has a card today, and Slack takes the last place; a helpdesk or 3PL
            adds nothing yet; no store question asks past the 60 days of orders every connection can read; the weekly
            routine opens as an editable draft in a new chat, never a scheduled job;
            Today's composer reads "Ask about orders, stock, refunds or sales" with Shopify connected and "Message
            Inhouse" with none. Tool pages keep their own example questions
  Covered:  e2e/today-redesign.spec.ts, src/state/sample-questions.test.ts

Today: failed morning check (product)
  Path:     Today before the current day's morning check has run or is late
  Selector: the check's "didn't finish" card
  Expected: if the previous local date's latest check failed, its card is still visible (before the deadline on a due
            day, all day on a day off, never from two days back, never with no routine). A morning with no known failure
            stays empty before the deadline. After the deadline, a missing check shows the usual "hasn't run today"
            card. A check that ended because the model service refused it or didn't answer (by the API status the runner
            recorded; stored as `model_unavailable`) says so: "The model service wasn't available. Nothing from that run
            was saved." with "Run the check again", never "check the Shopify connection", and names no tool as what
            failed; the amber line says it too. One our own limit ended says that instead, in the same places: "The check
            read more than the model can take in one run." (`input_too_long`) or "The check waited too long for its
            budget." (`budget_wait`). Any other failed check, and every one stored before this, reads as before.
            A scheduled check the model service ended tries once more by itself, 45 minutes after it ended
            (`server/routines/retry.ts`), and until then the card and the amber line say so: "It tries again by itself
            at 8:20 AM." The second try is a run of its own (slot key plus `|retry`) under the first one's time. There is
            only ever one, and none once the check is switched off, edited or deleted, a later scheduled check or a Run
            now took its place (a Run now that failed too doesn't), or the check's 2 hours to catch up are over. On a
            paused brand the second try is refused like any run. No other failure gets one. The bell and the alerts
            channel still hear of the first failure at once.
  Covered:  server/today/view.test.ts, server/today/model-down.test.ts, server/routines/retry.test.ts (with a
            property over any order), src/state/today.test.ts
  Gaps:     the status can't tell a refusal at the account's limit from a request the service found wrong (both 400),
            so those say the model service wasn't available too (our own size limit is told
            apart), and get the second try too. The run's report still says "Run the check again.". The demo's failed check shows the other cause

Today: four store checks a day (product, Today build 2 PR 1; four since 0913)
  Path:     Today, the bell, Activity, `GET /api/today`
  Selector: the cards of the shown run; the "hasn't run" card; the bell's check notices
  Expected: the "Store check" (formerly the morning check; migrations 0900 and 0913 move the seeded row unless an admin
            changed its schedule) runs daily at 07:30 and on weekdays also at 11:30, 14:00 and 18:00 in the brand's
            zone (`more_days_mask`; any schedule edit clears it), catching up for 2 hours, so a late run never lands
            beside the next one. It runs on the brand's default model, never below Sonnet 5.6 (today no mode can run on less);
            a resume in its chat whose asking turn is gone runs on the same rule (a team routine keeps the default;
            `routines/brand.ts` `SYSTEM_ROUTINE_FLOOR`). When a check starts, an open Today is told at once (`problems`)
            and shows its Checking scene without waiting for its next read. A card's key is its problem
            kind (8 kinds; `<kind>-<suffix>` is put back to its kind, any other key is invalid; the kind sets the area
            and corrects a severity it doesn't take). One card per kind a day: a later run updates its text and sources
            and keeps its first time (`draftedAt`); a kind a later complete run doesn't find leaves; an incomplete later
            run keeps the earlier cards of the kinds read from the areas it couldn't read, and the day's first run keeps the
            newest valid run's of the week before the same way (so a weekend with no check, or a day whose checks all
            failed, loses none; unmarked, its detail starts "Still open from Mon, Jun 1, not checked again." or, from an
            earlier check of the day, "Still open from 7:30 AM, not checked again."; it stays in the header's count and
            at stake, since nothing says it's over; its window says the day it was checked, "on Mon, Jun 1 at 7:31 AM"; not one
            whose fix closed since it was found), so an open dispute stays while Stripe needs a sign-in; a failed or invalid run
            changes nothing; snooze and "Not a problem" hold for the day, unless the card turns red after it, or a product
            becomes late on an already-red low-stock card (a later check, or a supply fact a person saved): then it's back
            on Today while it's red, without being marked moved up when it was already red, until someone sets it aside
            again (a product that's only due, or another set of model `sources` examples, leaves it hidden). Long
            card text cut to a limit breaks at a word boundary when spaces are present. The bell rings only for ids not yet stored
            that day ("The store check found N things" first, then "A later check found N new"). Past a later time's
            deadline with no run, the card names that time ("The 11:30 AM check hasn't run"); a first time moved later
            after the day's scheduled check already had its turn isn't owed that day. `GET /api/today` adds
            `newAt` (cards a later check of today found first, with when) and `check: { lastAt, nextAt }` (the shown
            run's end and the schedule's next time; null when the check is off; a check that is on with no time in 32
            days fails loud); the header's dots and line and a card's New read them.
  Covered:  server/today/checks.test.ts (incl. the dedupe model property), server/today/view.test.ts,
            server/today/normalise.test.ts, server/routines/slots.more-days.test.ts,
            server/routines/store.test.ts, server/routines/tick.test.ts, ops/soak/collect.test.ts, e2e/api/today.spec.ts

Today: the morning summary in Slack (product)
  Path:     no screen of its own: a post in the channel picked in Settings -> Notifications ("Morning summary")
  Expected: after the day's first store check ends, however it ended, one post built from Today's cards with no model
            call: "3 things need the team today" in bold, a line per card, and a link "Open Today". A quiet day is the one
            line "Nothing needs the team today. Open Today". A check that failed, had no store or left something unread
            never reads as quiet: it says the store wasn't checked, or "Not checked: refunds, Klaviyo.". A line is the
            card's kind in fixed words with its number ("Negative stock: 2 units short"), never its title, so no
            product, customer or order is named. A card Today kept because its tool couldn't be read is a line and in the count,
            with its age and no number ("Disputes near their deadline (still open from Mon, Jun 1, not checked again)"), so
            the post never says no problems were found while one is open. A card on Today only because its fix from an earlier day is still open
            isn't counted: one line at the end says "1 fix from an earlier day is still open.". It goes through the outbox under the
            permission the pick gave. Once a day: a retry, a restart, a later check, or a send that failed or is unclear
            never posts a second. While the brand or Slack is paused it tries again every 10 minutes, for up to 2 hours after
            the check; past the day's limit of Slack posts it waits as a card.
            When the model service ended the check and its second try is still to come, nothing is posted until that
            try ends, or a Run now gives a result first. If the second try never comes (the routine was edited or
            switched off, the brand was paused, its window passed) or its run is lost, the post says the store wasn't
            checked, from ten minutes after the try was due.
            In a channel Inhouse works in (Plugins > Connectors > Slack), Inhouse posts it itself and each line whose card is on Today
            has "Fix this". A press starts the fix as Today's button does, as the linked person who pressed, in a new
            thread of its own in the channel, where only whole-team tools are used. Anyone not linked, a guest or a
            person from another company gets the same private answer as for a message. A private line says so when
            someone else is on it or had it looked into, it isn't on Today any more, it needs a set-up step first, or
            it couldn't start here. A fix its presser started in the app stays in the app.
            If Slack plainly refuses Inhouse there (it was taken out of the channel), the brand's Slack connection posts
            the summary, without the buttons.
            The post Inhouse made follows Today for the rest of the day, a few seconds behind. A line whose card is
            handled is ticked, says how and has no button: "✓ Negative stock: 2 units short · Fixed". The words are
            Fixed (every change went through, no order is on hold and no purchase order's stock is on its way), Closed (a fix that ended any other way, or isn't done any more), Done, Set aside, or No longer found (a later check
            read that kind of problem in full and found none). A check with the tool off, skipped or partly read, or a rule that left the kind out, ticks nothing: when in
            doubt the line stays open. While Today says nothing of a kind, a handled line keeps its word (a card set aside and then dropped by a check too, seen before or not) and an open one has no button. It never says who handled it or why. An Undo, or a check that finds the problem again, brings the line and its button
            back. The title counts: "1 of 4 handled today", then "All 4 handled today". The line about fixes from
            earlier days is counted again and goes at none. The next day the buttons go, once, on the summary as it last was that day (nothing done after midnight counts), and it isn't touched
            again. A post with no problems, and one the brand's Slack connection made, never changes. An edit Slack fails is tried again;
            one it refuses for good is given up. No second summary is ever posted.
  Covered:  server/today/summary.test.ts, server/today/summary-retry.test.ts, server/slack/fix.test.ts, server/slack/summary-redraw.test.ts (the edits), hub/outbox-entry/gateway.test.ts (the escaping, and who posted it), shared/notify/bound.test.ts
  Gaps:     a day whose only check never ends (missed, or lost) posts nothing. A tool an Admin switched off for the check isn't named.
            Cards past the check's own limit aren't counted. A line whose card changed between the check and the send
            has no button and is never ticked. The edits in a real Slack channel are checked by live QA only.

Today: the store's figures (product, Today build 2 PR 3)
  Path:     `GET /api/today` `summary`
  Selector: `[data-figures]`, `[data-figure="sales|waiting|refunds"]`, `[data-as-of]` on a quiet Today (Today build 1's
            figures)
  Expected: the check's end schedules the `today-figures` task, which reads the closed brand-local days of D-14..D-1 not
            yet read in this zone through the hub's three figure reads and stores them (`today_figure_days`, migration
            0901): sales (`totalPriceSet` of orders not cancelled or test, by processed day) and refunds (by refund
            day), in the shop currency's minor unit; a day not read is null, never 0. Waiting orders are read at every
            check. A big store fills over re-armed runs (40 pages a run, 60 s apart, at most 3 runs a check; a rate
            limit re-arms at the hub's retry time). The summary (`today_summaries`) gives sales for D-7..D-1 with the
            week before, refunds with their share of sales (null on zero sales), and the waiting count with the oldest
            order's time; a figure with any unread day is null, mixed currencies give null, a refused read leaves its
            figure null (logged) until the next check, an order with more than 10 refunds leaves those days' refunds
            null, and all three null writes no summary. Every run stores the sales days it fully passed, so a store too
            big for one check fills over several. Once a day, after the new day and the summary are written, it reads the older
            days' sales again, newest first, so an order cancelled since its day was stored leaves them, and writes the summary
            again; whatever stops that keeps the rows there were. The day's picks are dealt after that run, so they agree with the
            figures it ends with. A check that ends well keeps what its picks were dealt from, so a later check that fails still
            leaves the sales change to be picked again. Stored refunds are never read again: an order past 60 days
            answers no longer, and its refund would vanish. A paused hub writes nothing; a tool or argument the hub refuses as
            ours (`invalid_args`, `unknown_tool`) throws. `summary` is the newest one up to 7 days old, else null; with
            no Shopify or a disconnected one the check clears it and the stored days (another shop reads its own), a paused
            store keeps them, and a failed turn on a store that isn't connected schedules no figures. An overtaken check run stores no cards (a later check's
            find still rings). The product's Today shows `summary` as its figures on a quiet day (or a check that didn't
            finish), each beside its question; with none, the sample questions.
  Covered:  server/today/figures-task.test.ts (incl. the figures property across 23- and 25-hour days in JPY, USD and
            KWD), server/today/today.test.ts, server/today/checks.test.ts,
            hub/packs/ecommerce-shopify/figures-store.test.ts, src/agent/http/today.test.ts, e2e/api/today.spec.ts,
            e2e/real/today-figures.spec.ts (the stored summary on the product's Today)
  Gaps:     without `read_all_orders`, a refund on an order more than 60 days old isn't visible (Shopify's limit), so refunds can be
            short as the waiting orders can; an order cancelled later on the day a check read its day's sales stays in until
            the next day's first check; in a store too big for one run, cancellations found by a later run change the figures and
            not the picks already dealt; a refund counted on an earlier day than its order was cancelled stays in; a brand pointed at another shop with no check in between keeps the old shop's days
            until the next check that finds no store (an operator step)

Today: what to reorder (the low stock card, supply facts and the agent's supply tools)
  Path:     Today -> the low stock card -> "How I found this", "Prepare the order" or "Add delivery days"; a chat -> "what
            should I reorder?", "Kestrel takes 14 days to deliver" (`supply_get`, `supply_save`)
  Selector: the ring's card; `[data-card-chart]` on its front; `[data-reorder-sum]` on its back; `[data-fact-value]`; the dock's main button
  Expected: the card is worked out in code, never by the model (a low stock item in its result is dropped). When a store
            check's turn is submitted, the `stock-reads` task starts beside it: it reads the units each variant sold on the
            closed brand-local days of D-14..D-1 not yet stored in this zone (`stock_sales_days`), then the stock of every
            variant they sold or an open purchase order waits for (`stock_levels`), through two reads only the server can call (`stock_sales_page`,
            `stock_levels_page`). 40 pages a run, 60 s apart, at most 3 runs a check; a rate limit re-arms at the hub's
            retry time, and each run stores the days it fully passed, so the next check reads on from there. The reads hold up no
            other work: a change approved meanwhile is sent at once, and the check's end still waits for them. Once a day it then
            reads the older days again, newest first and at most 10 pages a run, so an order cancelled since its day was stored
            stops counting; whatever stops that keeps the rows, and the plan, there were.
            The sum (`shared/reorder.ts`): a day's units are those of the 14 days / the days it could sell (every day it
            sold, and each other day since Shopify says the variant was made that no check saw it sold out, kept in
            `stock_out_days`; a variant that sells at zero stock is never kept from selling); on its way is the larger of
            Shopify's incoming and our own open purchase orders; days left = (available + on its way) / a day,
            rounded down; the order-by date is the run-out date less the delivery days, and the card shows once it is
            today or earlier ("Today, Nov 16", or "Nov 12, passed"). The words are read on the brand's own day, so a card read after
            midnight counts from the new day (title, big number, facts, note and the back's other products; a run-out day that
            has gone says "was due to run out"), while the sum on its back stays as it was counted; the order covers the delivery and 30 days after, less what is there and coming, raised to the
            minimum order and then to whole packs; the cost is that times the unit cost. A product that went a day or more without a sale,
            as when it's sold out or not on sale yet (`paceMayBeLow`; never a slow seller's ordinary gap), may sell
            faster than those days say: the card's back says so, and `supply_get` marks it for the agent to ask first. Amber, or red when any of them
            runs out before a delivery ordered today could land. One card: the variant to order first leads and its back
            lists the others (20 at most, then a count). A variant sold out, oversold, deleted or that Shopify doesn't
            count isn't on it. When a product on the card could sell on only some of the days, the sum is sent as
            `reorderShort`, so a tab opened before a deploy still reads Today: until it reloads, its card keeps the
            title, note and facts, and its back shows the sources, rule and findings in place of the sum.
            A team rule for low stock takes out the products whose SKU it names, one by one: the rest make
            the card, with its lead, sum and colour worked out without them, and Today says how many each rule left out (urgent
            when one of them was late). With every product left out there is no card, and low stock isn't clear.
            Whole-supplier saves also keep delivery days, minimum order and pack size in `supplier_supply` for later
            products. Each product's own saved terms take precedence. In `product_supply`, a person's word beats Shopify's vendor and unit cost, and a vendor
            that is the shop's own name is no supplier. A fact nobody gave is never filled in: the card names it ("Delivery
            days: Not known"), shows nothing that depends on it, its note asks for it and its button adds it. Without
            delivery days the line is 7 days of stock or less.
            Reads that didn't finish by the check's end keep the earlier card, and the check says it couldn't read "stock
            levels" (no bell or alert when that is all it missed); a paused store keeps it too, and a store that isn't
            connected any more loses its stored sales and stock, never what a person said.
            `supply_get` gives any chat or routine the same plan, what's due first, up to 100 products an answer and the rest
            page by page (`skip`); the card's button has the agent read every page before it asks or orders. Asked for SKUs
            of one supplier, it distinguishes a different supplier from an unknown SKU. A SKU or supplier lookup
            includes known products without sales in 14 days, with the time of the last stock read and no pace or suggested
            quantity. A stated quantity can still be ordered. The low stock card uses recent sellers only. Its sales and stock come from one
            read: until a check has both, it answers from the read before, as of that day. A read of an earlier day says how many
            days old it is and that later sales and deliveries aren't in it, and one more than 3 days old makes no purchase order
            until a store check reads the stock again. `supply_save` keeps what a
            person said for up to 200 products by SKU, or for every product of one supplier, all of a call or none. It
            refuses a value that isn't a positive whole number or a price in the shop's currency, a SKU nobody sold or that
            two products share, and a routine. It is refused in a chat that read a customer's details. When a save replaces values saved before, its answer lists them (the product,
            the old value, who set it and when; 200 products at most, those with their own terms first, then a count), and
            `supply_get` says who set each saved fact and when. A save is one Activity line under the person's name, needs no approval, and
            updates the rule counts and works today's card out again. If no order is due, the card leaves Today and
            the original finding stays in the history. The demo's Busy morning shows the card with every fact
            The card draws its lead product's stock between the facts and the big number: a solid line over the days before the
            card's own (14 at most), then dashed to an open dot on the day it runs out, with "12 left today" on the line and the
            dates under it ("12 left on Nov 16" on a card read a later day). Nothing on it can be pressed, and a screen reader
            hears it as a sentence. The `stock-reads` task records each counted product's units by store and brand-local day as it
            reads them (`stock_day_levels`, migration 0967, kept 16 days): the day keeps its newest read, and the line's last
            point is the number the card counts. A store connected to read only has its line
            too: its days are kept by its connection date, which a token renewal doesn't change, so it starts again after a disconnect
            and a new connection, or when the store gets its write app. With
            fewer than 3 days recorded before the card's own, or days that don't read, the card is as it was without a line, with no frame and no words about it. With stock on its
            way, the line is of the units on hand: it ends on the day those are gone at the card's pace, reads "6 on hand today, 60 on the way",
            and tells a screen reader the same; the title's day still counts those on the way. However far off the end is, the days read
            keep a third of the line's width. The line never
            costs the card a word, and its code loads after the card, which holds the line's room from the start (without one if the code won't load): a card with one sits tighter above it (`card-chart` in src/index.css), and where the detail
            would still lose a line, as under a two-line title with three lines of detail, the card has no line and its usual spacing
  Covered:  shared/reorder.test.ts (the sum against a search that knows only the rule, over year ends, leap days and clock
            changes; the card's words with each fact missing and read after its day; any card fits what Today stores), server/stock/task.test.ts
            (the stored days against the store's own list whatever the pages and rate limits, a property),
            server/stock/check.test.ts (the two sources, a property; the card at a check's end; the team's rules),
            server/stock/day-levels.test.ts (the days recorded, by store, and how long they stay), shared/stock-days.test.ts,
            src/charts/small-line.test.ts, src/screens/today/stock-chart.test.ts, src/screens/today/stock-card-loading.test.ts and src/screens/today/stock-card.test.ts (the card's line, before and after its code loads, and the
            card without one), e2e/today-ring.spec.ts and the `act-today-stock` state (e2e/visual.spec.ts, e2e/a11y.spec.ts),
            server/mcp/tools/supply/supply.test.ts, the days a variant could sell (server/stock/task.test.ts),
            server/today/problem.test.ts and src/agent/http/today.test.ts (an open tab's read, a key a newer server adds),
            e2e/ship/worth-it.spec.ts (the reel: S1),
            hub/packs/ecommerce-shopify/stock-tools.test.ts, src/screens/today/today-page.test.ts (the button, the facts and
            the back), hub/packs/ecommerce-shopify/morning-check-set.test.ts (the graded shops by the same rule)
  Gaps:     a product is known once it has sold and a check has read it, so facts for one that never sold are refused. A person's saved price in
            another currency stays if the shop changes currency. The daily read again covers about 30 pages of 40 orders a check, so
            a store with more keeps cancellations in its older days, and it runs beside the check's own reads. A store that keeps its products at 11 to 40 locations has the stock
            of about 1,000 variants read in a check, at 41 to 140 about 350 and at more about 110 (250 locations at most): past that there's no plan. A day no check read, one from before these records began
            and one spent as a draft still count, so a pace over them may read low: it is marked, not corrected. It isn't marked for a sell-out of a
            day or two that is back in stock, or for a product with one selling day, and the card's back says it of its lead
            product only. The Normal scenario's low stock card keeps its older words. The stock line starts with the first check after the
            release that added it and draws straight over a day no check read

Today: the purchase order (made in Inhouse, sent by a person)
  Path:     Today -> the low stock card -> "Prepare the order", or a task -> "order 996 of RIDGE-30"
            (`purchase_order_create` on the `actions` server) -> the card -> "Approve"; a task -> "PO-7 came in", "I never
            sent PO-7" (`purchase_order_close`)
  Selector: the approval card in the task and in Approvals (`[data-order-rows]`, `[data-order-expected]`, and
            `[data-order-line]` once answered); the file chip under the answer; `[data-md-message]` with "Copy message"
  Expected: the agent names the products and how many, and the day when the person gave one. The server fills in the
            supplier, SKU, title, unit cost and expected day from what `supply_get` shows, and refuses, with nothing
            asked, an order with a fact missing, two suppliers or two currencies, saying which. It also refuses a product on
            another order that waits for its answer or is being made, in any task (low stock and sold out are fixed in tasks
            of their own), without saying whose. For this task's own waiting order it has the agent take that one back first, to
            ask again with the change. A product on an open order made since the agent last read the plan is refused too, naming
            the order: it reads the plan again and orders what is still short, or what the person still wants, so a top-up goes through. The tool is there once the
            store's stock was read. The card is always an exact approval ("Approve" or "No", never "Always allow"), the
            asker's own to answer, and says each line, the total, the expected day and "Nothing is sent to the supplier.
            You get the file and a message to send."
            The yes makes one order, numbered PO-1, PO-2 and on (`purchase_orders`, `purchase_order_lines`), and one
            spreadsheet, "PO-7 Kestrel Supply.xlsx", in the task and the Library, all or nothing; a second yes or a retry
            makes nothing more. No connected tool is called and nothing leaves Inhouse. The agent then writes the message
            to the supplier in the task, for the person to copy. While it waits the card is a table (item with its SKU, units,
            each, cost, the first 10 products and "Show N more", then the total) with "Expected Mon, Nov 30, if approved today";
            once answered it's one line ("3 items, $34,470, expected 14 days after approval") and what came of it ("PO-7 is ready,
            expected Nov 30."). The delivery days count from the approval, for the order, its file and what is on its way. A day the
            person named is kept ("Expected Mon, Nov 30, 14 days from today"); approved after that day has passed, no order is made
            and the card says why. It never says it goes out or
            moves money: "Being made", "Not made", "You said no. No order was made." One that stopped halfway asks what became of
            it and takes only the answer Inhouse's own record of the order bears out. The message is a ` ```message ` block,
            drawn as "Message to send" with its words as written. Its total counts in Results as a purchase order.
            An open order counts as on its way until the end of its expected day, less what already came in, so the low
            stock card doesn't come back the next day. Past that day it no longer counts, and the card that comes back
            says "PO-7 was due Nov 30. Tell me if it came in." What came in is the stock there now, plus what sold since,
            less the stock when it was ordered. The order's own day isn't counted as sold (part of it came before the stock
            was read), so an order can read low by that day's sales. Which of two orders a delivery belongs to can't be told
            from the stock, so an order has a count of its own only while no other order of the product overlaps it: a
            newer one, an older one still open, one a person closed on or after the day of this one's first stock read, or
            one the count closed whose expected day hadn't passed by then (one never sent doesn't overlap). Orders that
            overlap never close by themselves, and a person says when each came in. Until its day, what is still out across
            all of them counts as on its way, once: for each of them, its units and the newer ones' less what came in since
            its own stock read, the largest of those, and never more than the units of the ones not yet due. An order made
            on a later day than the stock read it starts from counts whole as on its way until its day, and so do the orders
            that overlap it: what landed between the two can't be told from its own units. An order closes by itself at a
            check's end once nine tenths of every line came in by that count, or when a person says it came in, wasn't sent
            or was cancelled (one Activity line each; never in a routine)
  Covered:  server/stock/orders.test.ts (one approval makes one order and one file, a property; the next check doesn't ask
            again; late and part deliveries; orders that overlap and an order
            alone, two properties; every refusal; the file), server/egress/purchase-order.test.ts
            (the tool's listing, the wait and the agent's words), server/mcp/tools/supply/supply.test.ts,
            the write-safety and permission properties (server/outbox, server/permissions),
            src/screens/chat/AskCard.order.test.ts, src/screens/chat/markdown/message.test.ts, src/agent/mock.fixes.test.ts
            (the demo's Busy morning: the low stock card's button to the file and the message)
  Gaps:     What came in is
            worked out from the stock counts, so a return or a stock correction after the order counts as coming in. The
            last tenth of an order the count closed, landing after its day, can count as a small new order's. So can stock
            that lands on the order's own day, after that day's stock read. Orders that overlap can read high by the units
            a closed one among them never brought (cancelled, or closed short). Two orders for one
            product asked for at the same instant can both get a card. A closed order can't be opened again

Today: card data and scene fields (Today and New Task redesign, contract)
  Path:     `GET /api/today` items and its scene fields; `PUT /api/today/:id/aside` `done`; the demo's scenarios
  Selector: none yet (the redesigned screens read these; until then nothing on screen changes)
  Expected: each item carries `band` (now, today or week: red is now, amber Stock is the week until its order-by day,
            other amber is today),
            `rule` (the card back's "The rule:", fixed per problem kind in `shared/contract/today-kinds.ts`, written
            from the morning check prompt's definitions; a key from before the kinds has none), `question` (Ask
            Inhouse's short question, fixed per kind in the same table) and `due` (the clock
            note from `since` in whole days elapsed: "Waiting 5 days" for orders and returns, "Started 2 days ago" for
            refunds and stock; null with no start or one after now), all from fixed tables (`shared/today-cards.ts`),
            never model text; `headline` (what the card leads with: its words, singular and plural, and what the
            number may be are fixed per kind in the same table, `PROBLEM_KINDS[k].headline`; the check gives only
            `number`, and one its kind's rule can't give is dropped and counted, the card kept. A money kind (late,
            unpaid, disputes, payouts, fraud, refunds, declined payments) leads with `cost`, in the currency the store or tool
            gave it in, whatever "Display currency" says (only a code that is no currency is dropped). A part-paid order counts only what is still owed. A flow break leads with the
            store's orders of the last 24 hours ("4 orders without a flow email"), a stopped flow with its days
            without a send. A number counts exactly what the kind's rule counts (different customers and orders, the biggest
            cluster, the spiking product); its range is held before rounding, and revenue per ad dollar shows a whole
            percent. An email delivery card leads with the measure that caught it: "2.8% bounced", else "2.4% marked as spam",
            else "-55% open rate"; the check names the measure, so its words never come from the number's size. A counted kind the
            check gave no number (a flow stopped under a day) has a null
            `headline` and shows no big number, never its `cost`; a card stored before the check gave numbers, or of a kind
            now unknown, has none at all, and shows its `cost` "at stake" (counted in the header) or nothing); `costNote` stays for the card back; with no facts of its own an item's first 3 `found`
            rows are its `facts`. `done` is a set-aside reason (migration 0911 rebuilds `today_aside` to widen its
            CHECK): it hides for good like a dismissal, writes the `today_done` Activity line and the
            `today.set_aside` audit line, and Undo (null) brings the card back. The answer adds `handled` (the shown
            run's items set aside on the brand's local today, each with its record; a status card is never one),
            `previous`, `progress`, `receipt`, `skippedTool` and `picks` (cards `{ id, kind, tool, tag, question,
            fact, minutes, icon, schedule }` in sets of up to 5, the first today's); the client reads every one with a
            default of nothing to show, so a rollback still opens Today. A trace on a handled or previous item goes
            only where a card's would (`mayReadRoutineTrace`). The client keeps `handled` in step with a set-aside: a
            hidden item joins it at once (never a status card), the server's record replaces the guess, and an Undo or
            a refused write takes it back out; after a reload a handled card's Undo and Redo still work (its item is
            read from `handled`). The picks' fixed texts live in
            `shared/picks.ts`: each lead kind's question (with the lead's value and a plain one), the starter
            questions of Shopify, Stripe, Klaviyo, Gorgias, ShipBob, Loop, Triple Whale and Slack (what each reads, no
            number), the routines, and the no-tools and unreadable sets; a starter set takes one question per readable tool, strongest (the store) in
            the middle, then the first routine those tools can run, and one tool's logo on every card becomes topics.
            The demo has a scenario for every scene: Busy morning (the board's six findings across Shopify and
            Stripe, in all three bands, its picks from Shopify, Gorgias and Triple Whale), Partly checked (Stripe not read: its card gone, the `incomplete` card and
            `skippedTool`), Checking now (`progress`), Quiet day (`receipt` and picks), All handled (`handled`), First
            day, Check failed (yesterday's cards in `previous`), Store disconnected, Couldn't load, and for New Task
            Normal (picks), First check due (no picks: the starter set), Shopify only
            (topics) and Tools unreadable; New Task's paused state is the demo's Pause. Every demo Today scene uses the
            four-check schedule (7:30 AM every day, and 11:30 AM, 2:00 PM and 6:00 PM on weekdays; four dots in the
            header when the day has checks to come): Normal's check at 7:30 AM, and Quiet day, All handled, Partly
            checked, Check failed, Busy morning and Checking now at their 7:30 AM slots (Busy morning's 7:30 AM check
            found one more card and moved one to Now; its other cards are kept from yesterday's check). The demo's
            Morning check run and its report match its trace: 1 minute 58 seconds and 6 tools. A demo finding's Open
            check report opens the report of the run that found it (`runChatId`). Routine schedules read in 12-hour
            time ("Every Monday, 8:00 AM"), never the board's 24-hour. The scenes' data (`sample-data/today-scenes.json`,
            built in `src/agent/mock-scenes.ts`) is its own chunk, loaded after Today's first load, so it costs the
            initial JS nothing; until it lands a scenario of its own reads as still loading
  Covered:  shared/today-cards.test.ts, shared/picks.test.ts, server/today/view.test.ts (the Problem mapping),
            server/today/today.test.ts (done, the handled list and its traces, the answer's keys),
            src/agent/http/today.test.ts (the handled list in step), src/state/derive.first-day.test.ts,
            src/agent/mock.routine-runs.test.ts (each scenario's cards and the report they open),
            server/activity/checks.test.ts, e2e/no-persona.spec.ts (every scenario)
  Gaps:     the demo's Couldn't load can't recover with Try again

Today: more tools than the store (product contract)
  Path:     the morning check's end (`server/today/check.ts`, `server/today/coverage.ts`, `shared/contract/today-kinds.ts`);
            `GET /api/today`; the egress `hub` route's read budget (`server/egress/read-budget.ts`)
  Selector: none of its own ("Today: the page frame and header", "the ring of cards" and "scenes" draw them)
  Expected: the check's kinds are Shopify's eight (low stock is the server's, see "what to reorder") plus fixed kinds for Stripe, Klaviyo, Gorgias, ShipBob,
            Loop and Triple Whale and three cross-tool kinds, each with fixed words (area, rule, question, optional fix
            and threshold note), the tools it needs and the `(tool, area)` units it reads. Prompt v4 tells the model
            every kind with its thresholds, the cross-tool kinds (each needing every tool it names, returned beside
            any single-tool card on the same records), each tool's source names, every lead kind with its own tool
            and every gap (a Shopify area bare, another tool's `<tool>:<area>`); it reads only the connected tools,
            calls only read tools, joins tools only in its own reasoning (never one tool's text in another's call)
            and copies no ticket, note or customer text into a card. The multi-tool eval fails with
            `never read <tool>` if a connected tool is enabled but never called, even during an outage.
            An expected gap excuses only that tool's `not_read` mark. Today shows up to 15 cards a day, one per kind
            (`ITEMS_MAX`): the prompt (v7) reads that number from the constant and asks for the red ones first, then the
            amber ones, and the key of every kind it dropped in `more`; the wire schema is the full result (every kind,
            area, gap, lead kind and tool) with the same cap, and always asks for `more` (kind keys only). So 15 items stay under the 64 KiB structured-output cap, the wire tells the model tighter text
            limits than the server reads back: 80 characters for a `found` cell and 100 for a source's text (the
            server still takes 160 of each, as earlier results stored). A result past the cap is cut to it with the
            red items kept first, then the amber ones, each in the model's order, so a red card is never dropped
            while an amber one stays, and each cut kind joins `more` (counted "N over the cap"). Finding more than the
            cap is no failure: the run keeps its own coverage, says "found 18 things; showing 15" (Activity "found 18
            things", no routine-failed line, bell or alert, no amber line on Today), its report says Today shows the 15
            most urgent and lists the other kinds by name, and the earlier cards of those kinds stay on Today, so no
            kind that holds reads as clear. An older run's "found more than 15 things; showing 15" still reads back as
            before. Every text at its wire limit in a 3-byte script can't fit the cap (a result over it saves
            nothing); any count of items at up to twice real card lengths in any script does. A card or lead of another tool stands only when the
            turn made an allowed call to each tool its kind needs (dropped and counted "N unread"); Shopify's eight and
            its leads keep the no-store-call backstop. A run's summary names the tools it checked only when there is
            more than the store ("; checked Shopify, Stripe"), and its receipt lists the kinds of those tools, so a
            Shopify-only brand's receipt is still its eight; another tool's gap reads "Stripe disputes". An
            incomplete run keeps the earlier cards of every unit it couldn't read, whatever the tool, an earlier day's too. Cards wear their
            kind's tools as logos and its fixed `fix` and `actionKind`; `skippedTools` names each tool with no unit
            read (`skippedTool` stays its first), `durationMs` the shown run's length, `escalatedIds` the cards a later
            run of the day found red after amber (marked on the row by the upsert). New Task asks one plain question
            of a connection no table names, in its saved name and about line.
            The check runs whenever the store or any readable brand-wide connection is connected: with no store it
            reads the other tools (the store's kinds and leads need the store, so they drop), clears the store's
            figures and figure days and reads none, and keeps its picks; with nothing connected it is `not_connected`,
            unless Shopify is paused, which is reported paused and keeps its figures, figure days, picks and open cards
            even when no other tool is readable, while a brand whose only check-kind connections can't be read now (an
            expired login, paused or unavailable) gets an incomplete run naming each tool and its reason, so Today
            words the reconnect by role and never says Shopify isn't connected. Skipped tools come from the hub's state and the turn's calls, never the model: a connection
            whose login ended (`login_expired`), paused or `unavailable`, or one readable but never called or with
            every unit a gap (`not_read`); they are stored on the slot and served as `skippedTools`, mark their kinds
            `notRead` on the receipt, and keep their earlier cards on a complete run too, while a tool it read clears
            the cards it didn't find again. A result that left a connected tool `not_read` is incomplete, with every
            unit of that tool a gap beside any gap it named itself, so Today's card names it ("couldn't read
            everything: Klaviyo flows, Klaviyo campaigns"); that holds for the store too (its own cards still keep
            their backstop), and the store is held to it area by area: orders, products, stock, refunds and returns
            each need a read of their own that answered (`products_search` reads the stock too; a script counts for
            none), so an area the turn skipped is a gap even when the result says complete. A tool whose every call
            failed counts as never read (the BrandAgent's record of the turn's steps, `failedTools`); one that failed
            and then worked was read. When that alone made a complete run incomplete, no unread area or tool was tried and failed, and the run read at least one check tool,
            it writes its "didn't go fully" Activity line but rings no Admin and posts nothing to the alerts channel
            (`noAlert` on the handler's output); a run that read nothing, or none of its check tools (only a script,
            say), still does. With no store, whether there is anything to read goes by the hub's word on each
            connection, never a short tool list. A paused, signed-out or
            unanswering tool leaves a complete run complete. A tool list the hub marks short (`partial`: a connection
            it couldn't read in time) is read once more by the end, and only once by `progress` (so a hanging
            connection holds `GET /api/today` for one 3 s list deadline, and a later read of the running check lists it
            once it answers); still short, a readable
            connection with no tool on it is `unavailable` for that run, never `not_read`, and the end goes through
            rather than retrying. A tool switched off for the run (the slot's `toolsOff`, served as
            `offTools`) is none of that: no receipt row of its kinds, no gap, no skipped tool, and its earlier cards
            leave (docs/features/routines-activity-tools-skills-usage.md, "the tools the store check reads"). A stopped run stores the source it was reading and the ones it read
            before (`stoppedMeta`, with its failed card); each card's `runChatId` is the chat of the run that found
            it. The sales-change lead's percent and figures come from the day's stored summary (the same weeks as
            the Sales figure): none under a 10% move, the model's dropped. The day's first check (a weekend's only
            one) ends before that date's figures are read, so the figures task after it deals that run's picks again,
            from the same inputs, with the sales change the summary gives (stored once as a `today_picks` row of its
            own, `<slot>#sales`, which route 57 serves over the run's first; the table stays insert-only for backups);
            the run's report, written at its end, doesn't list it.
            While a check runs, `progress` lists the store's four sources, then one per other connected tool. In a
            check's turn, each connection by address gets at most 30 allowed calls within 4 minutes of its first;
            past that the call is refused in fixed words telling the model to move on and name the gap
  Covered:  shared/contract/today-kinds.test.ts, server/today/coverage.test.ts, server/today/view.test.ts (more tools
            than the store), server/today/normalise.test.ts, server/today/today.test.ts (more tools than the store),
            server/today/picks.test.ts (a tool no table names), shared/picks.test.ts, shared/day-picks.test.ts,
            shared/contract/today.test.ts (the full wire terms), server/do/brand-agent/runs-read.test.ts (`failedTools`),
            server/today/store-areas.test.ts, server/today/multi-tool.test.ts (a tool never read makes the run incomplete and rings no one; a run that read nothing still alerts; a short tool list read again, then `unavailable`),
            server/egress/read-budget.test.ts, server/packs/ecommerce-shopify/routines/morning-check.test.ts (prompt
            v6: the cap from the constant, red first, the dropped kinds in `more`, what each kind's number or cost
            counts), server/freeze/prompts.test.ts (the
            routine golden), shared/contract/today.test.ts (15 items at every wire limit fit under 60 KiB, and don't at
            the server's limits; any count of items at up to twice real lengths in a 1- to 4-byte script, with every
            other kind in `more`, fits, a property), server/today/normalise.test.ts (the cut keeps red first for any
            order and any cap, a property; any count of kinds at any text length in any script is each a card or in
            `more` once, the cap holds and the run stays complete, a property), shared/check-report.test.ts (the report
            counts the kinds past the cap and lists them), server/today/multi-tool.test.ts (the day's first check gets
            its sales change once the figures task stores the summary, once; none with orders unread),
            the graded sets' busy day (`evals/morning-check/expected.ts`: `busy-day`, the store's eight kinds at once,
            and `tools-busy-day`, 22 kinds across the store and five tools with 10 red, graded on exactly 15 items
            with every red one and a summary that found all of them, and failing when the server had to cut; in both sets
            every card must lead with the oracle's number, and its title or line below must say the same one;
            `clean-test-orders`, a store whose only late order and refunds are test ones, which the check leaves out of everything;
            hub/testing/morning-check-tools.test.ts and
            hub/packs/ecommerce-shopify/morning-check-set.test.ts hold both to the oracles,
            evals/morning-check/tools.test.ts the grading), the graded `tools-switched-off` case (Klaviyo connected
            with data that would fire, and switched off in `t:check_off`: it passes only with no call to Klaviyo's
            connection, no card and no gap from it, and a run report that says Klaviyo is switched off;
            evals/morning-check/tools.test.ts holds the grading, the report line read back and the tools door's
            setting, hub/testing/morning-check-tools.test.ts that the data would fire if read)
  Gaps:     prompt v8 has no paid graded run yet: the eval deployment takes only `main`'s head and the per-PR
            sandboxes run the scripted model, so the run follows the fleet onto `main`, with its results file in a
            follow-up PR before any brand release. That paid run takes the Shopify set only, so the multi-tool set
            (the busy day past the cap and the switched-off tool among it) has never had one (#2187). The busy day
            leaves out `mer-drop`: Triple Whale takes a sign-in only, so no graded case can connect it (the oracle
            test adds its data and finds all 23 kinds). The wire limits count characters and the cap
            counts bytes: the runner refuses a `StructuredOutput` call over the cap and tells the model to write shorter
            (`runner/src/session/structured-size.ts`, `structured-size.test.ts`), so only a run whose every retry is still over
            saves nothing, and no paid run has seen the model act on that refusal; the progress card needs the hub's lists while a check runs (a hub that can't answer shows the store's
            sources); a script's reads count for no tool by name, so a check whose turn read a tool only through
            `code_run` (its prompt says never to) is incomplete for that tool, the store included: the check leaves
            code mode's tools out of the hub's list it reads (the hub lists them under the store's connector, and
            without the store while a trusted connection has a read tool), so they never count as the store read or
            connected, and a run that only scripted alerts

Today: the scenes' data from the server (product, Today and New Task redesign)
  Path:     `GET /api/today` `previous`, `skippedTool`, `progress`, `receipt`
  Selector: none yet (the redesigned scenes read these)
  Expected: when the shown run is from an earlier date and a card of today says the check failed or hasn't run, the
            shown run's open items move from `items` to `previous` (only the status card stays listed, so the page
            shows the check that stopped, never yesterday's cards as today's); setting one aside works as on any card,
            and its trace goes only where a card's would.
            A run of today that failed after an earlier valid one keeps that one's cards as today's. Beside a store
            that isn't connected or a check that's off today, yesterday's open items are withheld from both `items`
            and `previous`: only that status card is listed, so Today shows the paused scene. `skippedTool` is `shopify` only with an
            `incomplete` card that names every store area (a partial read names its areas on the card instead). `progress` is set while today's newest slot
            is claimed or started: its start, the store's four sources (Orders, Stock, Returns, Refunds) while the store is
            connected and one per other connected check tool, from the turn's allowed `PreToolUse` reads of those sources in call order (`tool_calls` names them
            `mcp__apps__orders_search` and so on; any other call moves nothing): done once a later read moved on,
            reading for the newest read's source, waiting before any read; `found` and `reads` are null (the check returns its finds and
            figures only at the end). `receipt` lists all 8 kinds for the shown run: found when the run has an item of
            that kind (set aside or not), notRead when a gap covers an area it needs or the team's rules left out all it
            found of the kind, else clear, with no note yet
  Covered:  server/today/view.test.ts (literal timelines), server/today/today.test.ts (route 57 over the test D1, a
            previous card's trace for a Member and an Admin)
  Gaps:     a source's "what was read" and the found-so-far count wait for figures from the check's own reads; the
            receipt has no per-kind figure ("3, none over 3 days") until the figures task stores one

Today: scenes with no finding cards (Today and New Task redesign)
  Path:     Today when the morning check gave no cards: the demo's Checking now, Quiet day, All handled, First day, First
            check due, Check failed, Store disconnected and Couldn't load
  Selector: `[data-scene="checking|clear|handled|first|failed|paused|error|loading"]`, each card `[data-scene-card]`
            (`[data-source]`, `[data-receipt]`, `[data-figure]`, `[data-worth-a-look]`, `[data-receipt-tool]`, `[data-handled]`,
            `[data-setup-step]`, `[data-stop-row]`, `[data-keep]`)
  Expected: one scene in the page's centre, picked by `sceneOf` (src/state/today-scene.ts) from the page's kind
            (`todayKind`), the status card that matters most (`checkStatus`) and `todayScene`: a list that failed is the
            error whatever else is known; a running check (`progress`) comes before day one and a stopped check; then
            day one, a stopped check (`failed`, `notRun`, or `incomplete` with nothing found: never a clear day), checks
            paused (`notConnected`, `off`, or an established store disconnected with no status card), every card of
            today's run set aside today (`handled` plus this visit's own set-asides), else the clear day. Each scene is
            the board's (TodayScene.dc.html) on the `today-slab` face (radius 26), Geist with tabular figures:
            Checking: "Checking Now", "N of M tools", "Reading your connected tools", one row per tool (logo, name, what it
            reads, then a tick, a spinner or a dot), a tool that can't be read now with why ("Sign-in expired, skipped" for
            an admin, "Skipped, an admin needs to reconnect it" for a member), "N found so far" (left out while the check
            can't say), "The cards from 11:30 AM stay until this ends.", and two dimmed cards turned toward it with a sweep.
            Clear: "All Clear", "The 2:00 PM check" ("Yesterday's 6:00 PM check" when it wasn't today's), "Took 3 min", "I ran 18 checks across 6 tools. None need you." (the real
            counts of what was read), a row for each tool it couldn't read with its fix, then a row per tool ("8 checks
            passed") that opens to its checks, the first one open (a kind the run found reads "Handled"; a check that missed
            only whole tools other than the store, paused, signed out or not answering, is still clear); with no recent run
            (`receipt` null) no count and no All Clear: "Next Check", "No recent check to show." and when the next
            check runs; the store's figures from the last full check (Sales, To ship, Refunds; one it
            couldn't read is left out), each with its tool's logo and starting at the top of its tile, over a line that says the Sales figure's own change ("Sales
            are up 12% on last week, worked out from your Shopify orders."), and "Worth a look" (the day's leads, never a
            starter question or a topic, and not the sales change while Sales shows it), each with its line ("Out within
            14 days."), each putting its question in the composer, never sending it;
            a lead's fact and question read plainly as New Task's (the sales change rounds its percent and says rise or drop). All handled: "Today: To do and Handled
            today"; never an Approvals draft or a status card. Day one: "Get
            Ready" with `setupSteps` (Connect Shopify for whoever may connect tools, Invite people for an admin) and Hide
            setup (hidden: "Finish setup" and the chips), the example morning with the next check's time and the check's 8 kinds by name, then "Try asking" chips (the
            no-tools questions, cut at a word to the board's length) that fill the composer. Check stopped: "Check
            Stopped" (or "Not Checked", "Partly Checked"), the status card's own words, when it stopped and how far in
            ("2:03 PM, 3 minutes in"), what failed, what was read before it and what wasn't, with their logos
            (`stoppedMeta`; a multi-area tool names just the tool when its exact area isn't known; without it, when it stopped, was due or which tool wasn't read, and the last full check), "Run the check now" (a spinner and "Checking now" once taken)
            with "View routine" (the Store check's own panel), or "View routine" alone for someone who can't run it ("Run the check now" refreshes the
            list once taken, and while a check runs the product reads it again every 4 seconds while the tab is shown,
            so the sources move); beside it "Still open from 11:30 AM" (or the day), the cards still open
            from the last full check (`previous`), each with its band and tools, asking where it stands now. Checks paused:
            "Checks Paused", "I can't read your store until Shopify is back", the 8 checks paused, the tools still
            working, "Reconnect Shopify" (whoever may connect tools) and "Open Connectors"; beside it a question for each
            other tool read now (none, and the card stands alone, when no other tool has questions, as in the demo). The check off: the status card's words with "View routine". Couldn't load: one centred
            card with Try again (the list's own retry; none for an error a retry can't fix). The lists still being
            read: the dimmed cards (closer in on a narrow page, so both stay inside it), "Loading your day." under the greeting and a hidden "Loading". Reduced motion stops the spinners and the sweep. Under about
            770px of room (a 1024px window with the sidebar) the two columns stack. "Run the check now" can't be pressed
            twice.
            `useSceneMeter` gives the header the scene's figure, note and ring (src/screens/today/use-scene.ts). The
            scenes load on demand (src/screens/today/scenes/Body.tsx), outside Today's first-load budget
  Covered:  src/screens/today/small-labels.test.ts (the small labels' words and no capitals or wide spacing), e2e/today-scenes.spec.ts (each scene in both themes with its board numbers and a shot, the composer fills,
            Undo and Redo, Run the check now, Open Connectors, reduced motion), e2e/today-redesign.spec.ts (Hide setup,
            Setup hidden), e2e/visual.spec.ts (act-today-checking, act-today-handled, act-today-paused,
            act-today-error, act-quiet-day, act-quiet-day-off (a tool switched off for the check), act-check-failed, act-first-day, act-setup-hidden, act-loading) and
            e2e/a11y.spec.ts (the same but act-first-day and act-loading), src/state/today-day.test.ts (the tools of a running, a stopped and a clear check, the sales line, a lead's gauge),
            src/state/today-scene.test.ts (every kind and cause, the handled list, Worth a look, what still works, the meter and a day with no recent run),
            src/state/vendor-tools.test.ts (what still works in the product's tool shape)
  Gaps:     the tools still working read "Stripe, Klaviyo and Slack" (no Oxford comma rule), not the board's "Stripe, Klaviyo, Slack";
            the board's own glyphs are the app's Material
            ones (check, progress_activity, arrow_forward, dark_mode) and a drawn `cloud_off` and `priority_high`; day
            one keeps Hide setup beside its steps left (the board has none); the phone keeps its layout (decision 0031).
            Only a product's days of stock has a gauge: the other leads' facts carry no one number and line. A lead's
            fact is the check's own words, not figured in code

Today: the day's picks (morning check v2)
  Path:     the morning check's run ends -> `today_picks` (migration 0912) -> `GET /api/today` `picks`
  Selector: none yet (New Task's card fan, the empty chat list and the clear day's "Worth a look" read it when built)
  Expected: the check (prompt v7) returns `leads` beside `items`: at most 8, each `{ kind, tool, fact, value }`, the
            kind from the fixed `LEAD_KINDS`, `tool` the kind's own tool (`LEADS[k].tool`), `fact` a short figure it read (shown as the card's fact line in
            the check's own words: nothing in code works the figure out again), `value` only the sales
            change's size as an unsigned percent (`LEAD_VALUE`, "12.4%"; the fact says rise or fall), any other value
            none, so no model or store text reaches a question; its strongest first, taken only from what it read for
            the problem kinds (slow stock alone reads orders back 30 days). A bad lead (unknown kind or tool, empty
            fact, wrong type, a second of a kind, past the eighth) is dropped and counted ("N leads dropped" in the
            run's fixed tail), never fatal; a result with no list has none. Each lead kind names the store areas it
            reads (`LEADS[k].reads`): an incomplete run drops every lead whose areas hit a gap, and a run with no store
            call keeps no leads whatever it claimed, before the picks and the stored leads. A gap only a lead reads
            (Slack's messages: no problem kind reads Slack) drops that lead and is named in the run's report, but never
            makes the run incomplete, so a Slack search the model got wrong is no failed check. After a
            valid run the end batch stores the run's leads and the sets built from them (`shared/day-picks.ts`), once
            per slot (a re-delivered end inserts nothing); an overtaken, failed, invalid or not-connected run stores
            none. The sets: each takes one question per readable tool in turn until it has 4 (a tool's leads, then
            its starter questions, a starter a lead already asks left out), the leads first in their order then the
            starters, laid out strongest in the middle; then that set's routine (the first set the first routine the
            tools can run). The readable tools are the built-in ones the hub's tool list names (Shopify) and those
            connected by address that are everyone's, live, not paused and offer a read tool (mode read, not hidden),
            by the vendor their exact address earns
            (the logo Tools shows: Stripe, Klaviyo, Slack); a failed connection list throws so the end is retried. The
            demo's picks are built the same way from each scenario's sample leads (`today-scenes.json` `picks`), for
            the tools its own tool data reads by the same rule and against its own Today cards (Normal reads Shopify,
            ShipBob and Gorgias, and its readable custom connection Larkdesk with its saved line, so its repeat customers
            lead stands in the middle beside a ShipBob and a Gorgias starter and Larkdesk's one question fills the
            fourth card; Quiet day's Worth a look starts with its orders waiting lead). A lead whose Today area has a card from
            the run (or whose area the run couldn't read) is left out; a starter of such an area is asked after its
            tool's other questions. Later sets are what Shuffle deals, until every question is used; no card or question shows twice, never more than 5 a set. Route 57
            serves the shown run's picks (the newest valid run's), so a refresh never deals new cards; null with no
            shown run or none stored, or once a check finds the store gone (its not-connected end also deletes the
            stored picks). The question texts are the fixed tables of `shared/picks.ts`, never the model's
  Covered:  shared/day-picks.test.ts (the pick rules, examples and properties), server/today/picks.test.ts (stored
            once per run, overtaken and failed runs store none, served all day, none after the store is gone), server/today/normalise.test.ts
            (leads), server/today/multi-tool.test.ts (a Slack-only gap keeps the run complete and drops its lead), server/packs/ecommerce-shopify/routines/morning-check.test.ts,
            src/agent/mock-scenes.test.ts (the demo's picks are the builder's)

Today: last week's line on Mondays, and Results
  Path:     Today on a Monday -> "Open Results"; Activity -> Results; the command palette; `#/results`;
            `GET /api/results?period=2026-12` or `week-<Monday>` (route 190)
  Selector: `[data-last-week]`; `[data-results-sentence]` (the page's one line), `[data-results-figures]` with
            `[data-results-figure=found|approved|done|held]` (a button only when it has records), `[data-results-period]`, buttons
            "Earlier month" and "Next month" (or week), radiogroup "Show a month or a week", regions "Fixes to look at" and
            "Money on your records", the proof's dialog `[data-results-proof]` with `[data-results-row]`
  Expected: on the brand's Monday, once Today's lists are in and setup is done, one line in the date's row says what last week came to
            and how the fixes of the week before held ("Last week: 6 problems found, 8 changes made, 4 of 5
            earlier fixes held."); it takes no height, so the cards never move for it; nothing to say shows no line. Results shows a
            month (this one first) or a week (last week first) as one line, four figures and two lists. The line is the first of these
            that's true: fixes came back, changes didn't happen, changes need a check, every fix held (only once all are judged), every change went through,
            changes are on the way, problems found, no new problems. The figures are problems found, changes approved, went
            through, and of the fixes whose 7 days are over, how many held ("Too early" before any are). Each figure with records
            opens them; a zero is plain text. Under them, "Fixes to look at" lists the fixes that didn't hold with a badge ("Came
            back", "Check after Nov 19" or "Can't tell", which keeps its reason in the row), and "Money on your records" lists each kind of money. A problem opens the
            check that found it, a change the asker's own task, a fix its starter's task or the check that settles it.
            "by you" only when every yes was this person's, else "by your team". The server counts it all from stored records, never an
            estimate: a problem is one kind from its first find until a check that read its area doesn't find it; a change
            counts record by record and only on a person's yes (a standing permission's is no one's yes), and a connected tool's read that
            asked first is no change; a fix counts from when all its changes had gone through, whatever its task
            changes later (`today_fixes.fixed_at_ms`), and never for a purchase order (its stock is on the way) or while it has orders on hold: those
            count only as changes; it held when
            the first check after its 7 days, and none before it, found the records it started from again, else it came back, is too early, or can't
            be told (`server/results/results.ts`); when a team's rule left some of its kind out of the checks that would have told and none of them found it, its row says
            a rule left some out and it isn't counted among the fixes that could have held; money is only what a change that went out carried, per currency, never summed across them. A
            card's title and amount show only to who may open the card, a task only to its owner; a step a halfway stop left out counts as not done, and so do the changes a stopped batch moved to a new card, until a person says yes to them there or on a later card. The arrows stop at the first
            check's month and at today; a period with no check says so
  Covered:  server/results/results.property.test.ts (every number recounted from the records on the real database, in three zones),
            server/today/fix-close.test.ts (what counts as a fix),
            src/screens/results/words.property.test.ts (the figures against their lists, the line, the periods, the demo's sample),
            e2e/results.spec.ts, e2e/api/matrix.spec.ts (route 190), e2e/states.ts `act-results`,
            src/state/today.test.ts (a member who has left is "a former member")
  Gaps:     a read approved before 22 December 2026 carries no mark, so it still counts as a change; a fix whose outcome had moved on
            before migration 0945 stays out of Results, as does one from before it whose line now shows an order held later, and one the
            previous release closed in the minutes between that migration and the new release going live; a hold released in Shopify itself or
            from another task isn't seen, so its fix stays out of Results; when the card a stopped batch's changes moved to is
            answered in part and then stops too before any of it went out, the changes that answer left out aren't counted on the first yes; a problem gone and found again within one day counts as one (a day keeps one card per kind); a card whose finds name 10
            records may have more, so a fix of it that isn't seen again by name reads "Can't tell"; an approval that lapsed before anything went
            out waits for a new yes, so the first one isn't counted

Today: a problem being fixed (product contract)
  Path:     `POST /api/today/:id/fix` (route 179); `GET /api/today` `fixes`; `PUT /api/today/:id/aside`
  Selector: none (the screen is the next entry)
  Expected: a Member or an Admin starts a fix from a card. The server claims the card's kind in `today_fixes` (one open fix
            per kind, held by a unique index), makes a task of theirs named "Fix: <problem>" and sends its first message,
            which is server text (`server/prompt/fix.ts`): the kind's rule, and to read every matching record now rather
            than trust the card, leaving out what the team's open rules for that kind leave out and saying how many (a reorder
            goes by the plan's own marks). A fix of returns not restocked is also told which units earlier fixes added (item,
            location, units, day), so it never proposes them again unless the person says they're different items. It also asks for the whole fix on one card, what stops the problem and what it already
            touched; for a new card with the whole fix when the person asks for a change; after a fix that stopped, for what was
            done, what failed and what never ran, and one new card for only what may be asked for again; and to call an order on hold "on hold, not
            shipped", never fixed or done (the prompt's words; Today's line below no longer claims nothing shipped). The answer is `{ taskId }`; while the fix is working or waiting the starter's next
            click only opens the same task, and someone else's gets a 409 whose `current` is the fix as they may see it. A bad body, a model that's off or a paused
            brand is refused with nothing claimed.
            `fixes` holds each open fix by its card's id: `state`, `by` (a member id), `startedAt` (the
            last start), `taskId` (the starter's only; null for everyone else, Admins included) and, only while `waiting`,
            `waitingFor`: `starter` when the person who started it can answer anything it waits on, else `admin`. `state` is read from the task each time, never
            stored: `waiting` when an unexpired card or question of it, or an unclear send, needs a person, `working` while a run is live, a check-back
            is due, an action is going out or the fix was started under 15 seconds ago, `answered` when its
            agent's first end since the start was a good one with nothing proposed, else `stopped`. That first end is stored once,
            with its time, and only starting the fix again clears it: a question the person asks in the task later, answered,
            failed or left with a question nobody answers, never changes what the card says once the agent is done, or takes its button away. The
            starter's click on their own stopped fix sends a new turn in the same task; anyone else's closes it as replaced
            and gets their own task, unless something in the old task began to wait or go out meanwhile (then it's a 409).
            When the BrandAgent can't answer, Today still opens and its fixes read as `working` (`waiting` where a card or
            question waits); a fix whose stored item is gone is logged and left out.
            A card with an open fix is always in `items`, over midnight and after a check that no longer finds it; its
            stored item isn't deleted by retention meanwhile. Setting the card aside closes the fix (its task stays) and withdraws the cards still waiting in it (each says "Its
            problem was set aside on Today, so this was withdrawn."; one already approved, or being sent, keeps its course, and is withdrawn too if its
            approval lapses, never sent back to wait). From then on the task can't ask for a change ("This fix was set
            aside or marked done on Today, so nothing was asked or sent. Any further change needs a new task."), so
            Done pressed while the agent works leaves nothing to approve; and
            an Undo doesn't open it again: a card only its fix kept listed stays in `handled` that day, and an Undo lists it
            again for the rest of the day, with no fix. In a fix's task every change waits for a card, open or closed by its result (Approvals:
            "every change in a fix asks first").
            Results are counted from the task's changes, item by item (`server/today/fix-result.ts`), never from the
            agent's words: `fixes[id].result` and, for a fix that closed by its result in the last day, `fixed` hold a
            `verdict` and a `line` of counts only ("38 of 40 done. 2 were declined."), the same for everyone. Only
            `verdict: 'done'` ("All 40 changes done.") may be shown as done or fixed, and never for orders a fix put on hold:
            those read "3 orders on hold. What’s left won’t ship until the holds are released." ("Part of it had already shipped." or "Part of 2 of them had already shipped." after it when the hold found a shipment), each order counted once however many tries it took, by the newest answer about it ("2 of 3 orders", "No order is confirmed on hold.", then "2 other
            changes done." beside them), are never "Confirmed", never count an order only someone else holds, and count as ordinary changes once released. A screen
            shows the `line` for them, whatever the verdict. A setting that was already right
            is named as that, and closes the fix as `cleared`. A change sent back with "Change
            something" counts as sent back until the task proposes anything after it, then not at all; a plain No stays declined.
            One that went through in part only (some of an order's shipments) never counts as done, even marked sent.
            The exact same change made again after it didn't go out counts once, as the later try. Once a fix was started again
            and proposed something, what its earlier tries proposed and never sent (failed, declined, withdrawn, expired) isn't
            counted, however different the new change is; what went out, is unclear or came back with an error still is, and so
            are the orders a call or a batch was refused that no newer change names. A fix closes when its
            agent's turn finished and nothing is left to change, or when a later check read the area and no longer found
            it ("Nothing was changed. The 2:00 PM check didn't find it any more."). A finished one gets "Confirmed at the
            2:00 PM check." once, only for kinds whose rule reads what is so now (`clearMeansFixed`). After the last
            change's result the resume note gives the agent the counts and tells it to read the records again.
            Found again: a check that began after a fix closed, or after its agent answered, found the kind's problem. The time a
            check began is what counts, never when it saved: one already reading as the fix finished may hold what it saw before
            it (`today_items.found_claimed_at_ms`; a check that couldn't read the area doesn't move it). Until then the
            kind's card, whichever day's card the fix was started from, stays handled: `fixed[].cardId` names it, and is
            null once it's found again, when the card is back in `items` with its button and the closed fix stays in `fixed`.
            An `answered` fix shows on its card, and a change proposed later in its task is still counted on it. Once a later
            check finds the problem again the card has its button and no fix, even while the agent works on a question in the
            old task; pressing it closes the answered one as replaced
            and makes a new task. A later check that read the area and found nothing closes it as `cleared`.
            `can` says what the button on each problem card can do for this viewer, by card id: `agent`, `needs_setup` (the
            first step in the way, who takes it and its words: "Ask Sam to reconnect Gorgias.") or `guide` (only a person
            can; the agent prepares it). Each kind's action and the ability it needs are fixed
            (`shared/contract/today-actions.ts`). A tool's change that is switched off is said as what it lets the agent do, then
            the switch by the title the tool's page shows ("Let your Inhouse agent write to customers in Gorgias (turn on
            “Create ticket” in Plugins > Connectors).", `shared/turn-on-tool.ts`, the demo's too). It is worked out from stored facts (`server/today/can.ts`), never by
            calling a tool or the store; for a change to the store it asks the hub which permissions the store gave (the
            hub asks Shopify again at most every 5 minutes while one is missing), so a missing one is named before anyone
            presses. After the brand connects another store, the last one's permissions are never used: they are unknown
            until the new store answers with its own. A paused or disconnected store isn't contacted for them or for its
            currency. An `agent` card may carry `text`, said instead of its next step: "Overselling was already stopped on
            TRJ-M. What’s left is to count the stock, and hold or tag the orders." with the button "Handle what’s left",
            once every record the card lists was stopped (or paused, for a bad batch) by a change sent from Inhouse in the
            last 30 days and not undone since (`server/today/stopped.ts`); and "Orders can’t be put on hold yet." with who
            adds the permission, when holding is allowed and the store gave neither permission for it; and on returns not
            restocked, "Inhouse already added 6 units to stock in a fix of this. Shopify keeps listing those returns, and
            processing one puts its units in stock again. For units already added, process the return in Shopify without
            restocking.", for units a fix of that kind sent in the last 30 days: a stock
            change can't mark a return as processed, so the card comes back. One whose outcome is unclear is said beside
            them: "and may have added 2 more". The card's own fix is now to process the return
            (`shopify.return.process`, which restocks its items and needs the store's `write_returns` permission), so a
            return fixed that way leaves Shopify's list; those words stay for the stock changes sent before. The demo's Partly
            checked scenario shows the first. With no Gorgias connected, messages to customers are the person's to send and the
            agent writes them to copy. A card whose answer isn't known (the hub can't answer, a tool is down) is left out.
  Covered:  server/today/fixes.property.test.ts (two people starting, stopping, midnight and new checks in any order),
            server/today/fixes.test.ts, server/today/fix-result.property.test.ts (any mix of changes),
            server/today/fix-close.test.ts (closing, a later check, the resume note), server/outbox/fix-set-aside.test.ts
            (set aside while a change is asked, waits, lapses or is being sent), server/api/today-fix.test.ts (the route on the real BrandAgent),
            server/today/can.test.ts (every kind connected, off, untrusted, without a permission and not connected; a stop
            done, undone, unclear, in another store or on another variant; units an earlier fix restocked; the store's permissions),
            hub/outbox-entry/shopify-scopes.test.ts (which permissions the hub reports, after a store change too, and when
            it asks again), hub/outbox-entry/shopify-ops-2.test.ts (no currency read from a paused or disconnected store),
            e2e/real/today-fix.spec.ts (the store takes a permission away: the card names it to a Member and an Admin before a press),
            server/prompt/fix.test.ts, server/auth/matrix.test.ts and
            e2e/api/matrix.spec.ts (route 179); what the agent does with its instructions: evals/agent-e2e (the paid evals
            E2E-G1 to G7: two changes on one card, 11 orders on one card, a hold the store refused, 2 of 11 refused, a
            change asked for, a problem already gone), their grading in evals/agent-e2e/fix-grade.test.ts, and the
            harness against the real database in server/today/fix-door.test.ts and server/outbox/group/eval-fix.test.ts
  Gaps:     an open Today isn't told when an agent stops partway through its changes (the page reads again every 10 s
            while a fix works); starting a fix writes no Activity line;
            once an answered fix is replaced, a change proposed later in its task shows in Approvals only;
            a third try that proposes nothing can count the first try's expired step again (only the last start is stored);
            with an older hub, or before the write app's first grant, a Shopify permission the store never gave is known only
            after a change was refused for it, in full or in part, and for a day;
            a card names its records by SKU or title, so a done stop is matched on that exact name: a record with neither, or
            a list of 10, reads as before, two variants with one SKU can't be told apart when only one was ever changed from
            Inhouse, and overselling switched on again in Shopify itself isn't seen (the agent reads the store when it starts);
            a second fix of returns not restocked isn't told in its first message which units an earlier one added (only the
            card says it);
            Gorgias is the only helpdesk `can` knows; starting a fix isn't refused by `can`; the paid evals can't play a
            tool error on a change marked sent, or midnight during a fix (unit tests hold both), and their sample store
            never changes after a write, so they don't grade what the agent says its last read showed;
            whether a fix's report is honest is graded by no rule: a person reads each of the evals' answers beside the write log

Today: the team's rules for the store check (server)
  Path:     `GET`, `POST` and `DELETE /api/today/rules` (routes 191 to 193); `PUT /api/today/:id/aside` `why`; `GET /api/today`
            `leftOut` and a card's `leaveOut`; the store check's next slot and its run's report
  Expected: a rule leaves matching records out of one problem kind and does nothing else: "Ignore preorders in late orders". It
            is a kind, words (one line, at most 80 characters, none that don't show) and, for the stock kinds only, 1 to
            10 SKUs. A Member or an Admin lists, adds and removes any of them; a service token can't. The same rule added twice is one
            (`added` false), 40 may be open (then 400 `invalid`, reason `check_rules_full`), and each add and each remove writes
            one audit line (`today.rule_added`, `today.rule_removed`) and one Activity line. A removed rule keeps its row.
            Each slot, a Run now too, is made with the rules open then, in its text and in its pinned submit, so a
            re-submit is the same and a rule added or removed since changes the next check. The turn gets them as one block
            before its "Now:" line: each on a line of ours that names its kind, the team's words in quotes as a
            description, never an instruction. The turn returns `ignored`: the rule's number, its kind, how many records it
            left out and the severity they would have had.
            Nothing leaves Today unsaid. An entry counts only for a rule on that slot, for that rule's kind; any
            other makes the kind unread (the run is incomplete and its earlier card stays). What was left out is `leftOut` on Today and a
            line of the run's report ("Left out by your rule: 2 late orders", an urgent one first and called urgent), and
            a kind left out whole is `notRead` on the receipt, never clear. A sold-out or oversold card whose every SKU the rules name goes
            even when the turn returned it, counted the same way, but only when its list is shown to be whole: it says how many
            SKUs it covers (a "SKUs" row, asked for when a rule names SKUs) and lists that many, and a sold-out card counts no more
            products than that. One more SKU, or a card that can't show it, stays.
            `why` is kept with a dismissal only and leaves with its Undo; `rule` names the rule that press made, which any Undo of
            that dismissal removes in the same write, by whoever pressed it (only a rule the same person made in the last 10 minutes, tied to no other card). A card's `leaveOut` is the kind, and the SKUs, a rule from it is about
  Covered:  server/today/rules.test.ts (the real routes, tick, run's end and Today over the test D1, with the property that no
            kind a turn named leaves Today without its line), shared/contract/today-reasons.test.ts (every kind's three reasons,
            the sentences, the line), server/today/normalise.test.ts, the eval case `tools-team-rule`
            (evals/morning-check)
  Gaps:     the morning summary in Slack doesn't say what a rule left out; words are
            judged by the model, only SKUs by code


Today: fixing a problem from its card
  Path:     Today on a computer -> a card -> the dock's main button -> its task -> the approval card -> back on Today
  Selector: `[data-fix-note]` on the card (`role="status"` on the front one, `role="alert"` for a refusal), `[data-ring-main]`
            in the dock (toolbar "Card actions"), `[data-ring-hint]`; Handled today: `[data-band-chip]`, `[data-dock-note]`,
            `[data-handled][data-reason="closed"]` in the list
  Expected: a card named in `can` has a main button with the server's label beside Tomorrow, Not a problem, Done and Ask
            Inhouse; the line under the dock then says "Nothing changes until you approve it." for one the agent can do.
            For `guide` the note says the next step and "I'll prepare it and walk you through it." When a step is missing the
            note is the server's sentence for it, and the button takes the step ("Connect Gorgias", "Open Gorgias", "Open
            settings"), only for whoever can take it. A card left out of `can` with no fix is as it was.
            A press starts the fix on the composer's model and opens its task (if the person is still on Today); "Starting"
            holds the button meanwhile, so two presses send one. A refusal is said in the note until the next press (paused,
            model off, restarting, too many at once); a teammate who was first shows on the card, with a toast that names them.
            The note says where it stands: "Your Inhouse agent is working on it." or "Dana Kim is on it."; "It's waiting for
            your answer." ("their answer", "an admin's answer") with Review the fix for its starter, or Open Approvals for an
            Admin when only an Admin can answer; a stopped one offers Try again to anyone. One
            whose agent only answered says "Your Inhouse agent answered in its task. Nothing was changed." with no main button:
            Open task for its starter, and Done, Tomorrow and Not a problem for everyone. The server's counted line follows
            when there is one. Only the starter gets Open task. While a fix works or waits, Done alone takes the card off
            Today, and its Undo brings it back with no fix.
            A finished fix moves its card to Handled today: stamped Closed whatever its verdict (orders put on hold are `done` too),
            with the server's line and who started it under the title, in place of the old problem's detail and number, and
            Open task for its starter. It can't
            be brought back, and it stays there when a later check finds the problem again and its card is back To do. Today
            never says "fixed" by itself. The task opens on its own first line with "Starting" until the agent begins, or on
            the loading state before that, never on New Task's screen. The page follows without a reload (the notice of a
            start, a close or an approval, and a read every 10 s while a fix works).
            The demo: Normal's oversold jacket plays the whole story (press, one card with two steps, Change something, a
            new version with a third, one yes, "All 7 changes done."); its low stock card is only answered, and has its button
            back once the store check is run again;
            Busy morning's low stock card orders what it says it needs (one yes, the file and the message). It also shows a guide, a missing step, a teammate at work and a stopped fix, whose Try again runs a
            fix that stops at its second step and then offers what is left. In memory only, as the demo's
            tasks are: a reload starts the card afresh
  Covered:  e2e/today-fix.spec.ts (the demo's story and states; axe and screenshots in light and dark), e2e/real/today-fix.spec.ts
            (a stopped fix taken over on the test build, and the teammate's open Today following; a fix that stopped halfway counted
            as on its card on both people's Today, still To do; one only answered), src/screens/today/fix-look.test.ts,
            src/screens/chat/fix-opens.test.ts (every change of the page as the task opens), src/agent/mock-scenes.test.ts (the
            scenes' dates against the demo's clock),
            src/screens/today/start-fix.test.ts, src/screens/today/today-page.test.ts, src/state/today-day.test.ts,
            src/agent/http/today.test.ts, src/agent/mock.fixes.test.ts, server/outbox/demo-parity.test.ts (the demo's cards
            and counted lines are the server's), e2e/ship/found-to-fixed.spec.ts (the reel: S1 and S2); live QA:
            qa/preview/found-to-fixed.js and, on the real product, qa/house/fix-from-today.js
  Gaps:     the phone's Today shows no fix (phone work is frozen); the demo drafts the same new version whatever change is asked for; no
            check in the demo finds a finished problem again

Today: Not a problem, and the check's rules
  Path:     Today on a computer -> a card -> the dock's Not a problem; the line for what was left out, "See the rules", or
            Routines > the built-in check > Rules -> the window "Rules for the check"
  Selector: the card's back `[data-ring-why]`: `[data-reason]`, `[data-own-reason]`, `[data-rule-sentence]`, `[data-save-rule]`;
            `[data-left-out]` (`urgent` or `calm`); the sheet's `[data-check-rules]`; the window's `[data-check-rule]`
            (`open` or `removed`)
  Expected: Not a problem turns the card to "Why isn't this a problem?": the kind's three reasons, a field for a few words
            (80 characters) and Just this once, which sets the card aside and makes no rule. Pressing it again, or Back to the
            card, turns the card back with nothing set aside. A card no rule can be made from (the check's own status card, an older server's)
            is set aside at once, with no question; one of a kind only a newer server names offers Just this once alone. A reason or the person's words shows the rule as one sentence ("Ignore preorders in late
            orders."; a person's own words in quotes; a stock kind names its SKUs): Save the rule makes it and sets the card
            aside, Just this once only keeps the reason. A save that answers after the card was handled or left the front
            changes no card and takes its rule back. A refused save keeps the card and says so; at 40 rules it says
            to remove one, with See the rules. The line under the dock then says "Rule saved. The 11:30 AM check follows it."
            with Undo, which brings the card back and removes the rule that press made (never one a teammate had saved).
            After the last card the same line stands under the day's list, or under a running check. The list's Undo and Handled
            today's Bring back take the rule back the same way, and the list's Redo saves it again. If setting the card aside
            is refused, the rule that press made is taken back (one already there stays). A Redo overtaken by a newer answer
            on its card takes its just-saved rule back and changes nothing; at 40 rules it says to remove one first
            What the shown check left out is always on Today, whatever it shows: "Left out by your rule: 2 late orders" under the ring, a
            list or a scene, in red when an urgent one is in it; a press opens the rules. On a clear day the
            receipt says "Left out by your rule" on that kind's row, never that it passed, and nothing on the page says all clear,
            all caught up or nothing found: the headline is "Nothing outside your rules needs you today."
            The window lists every open rule with who made it, when, and what it left out at the last check. Remove strikes it out and says which
            check stops using it; Undo puts it back. Members and Admins alike
            The demo: Normal's check left out 2 late orders by one of its three rules; its rules are in memory, and Reset demo
            brings the first three back. Activity shows each rule added or removed, and its dismissal or snooze line names
            the card's title ("Dismissed: {title}") and has Undo. In the product that line names the card's kind in fixed words ("Dana Kim dismissed the late orders card on Today", from the card's key, never
            its title, which later checks and saved facts rewrite; a card row gone reads "... an item on Today");
            that line has no Undo, so Handled today's Bring back is the way back.
            The phone's More menu and the problem panel ask the same question. The dock's Undo line on Today (a toast on a
            phone), and Bring back, also remove the rule made with that dismissal, after a reload and for a teammate too: the
            server ties the rule to the dismissal it was saved with, and removes both in one write. From the problem panel's window, "Dismissed
            for today." or "Rule saved." (with Undo) shows once the server has taken the dismissal; a refused one shows
            only the refusal.
  Covered:  e2e/today-ring.spec.ts (the flow, and the line to the window with axe and screenshots in light and dark),
            src/screens/today/not-a-problem.test.ts (no message for a refused dismissal),
            src/screens/today/today-page.test.ts, src/overlays/ProblemPanel.test.ts, src/overlays/check-rules.test.ts, src/agent/http/today.test.ts; the server
            side is "Today: the team's rules for the store check (server)"
  Gaps:     after a reload the list's Redo sets the card aside again without its rule; a rule saved before this release
            isn't tied to its dismissal, so only an Undo in the same visit removes it

Today: snooze and dismiss
  Path:     Today -> the dock's Tomorrow or Not a problem (the phone: the card's "···" menu)
  Selector: the dock's buttons (the phone: card menu items), Approvals badge
  Expected: the card leaves Today and Approvals, the badge agrees, a reload keeps it, Reset demo clears it; on a
            computer Undo is in the hint line, on a phone in a toast. A card set aside while it was calm is back once it
            turns red that day
  Covered:  e2e/page-actions.spec.ts, e2e/today-ring.spec.ts; the return of a red card: server/today/checks.test.ts,
            server/today/view.test.ts, server/mcp/tools/supply/supply.test.ts

Today: the composer that opens
  Path:     Today -> click into the composer, type, or the dock's Ask Inhouse (a blank New Task uses the same box, held open:
            "Chat: New Task's composer" in chats.md)
  Selector: `[data-composer][data-composer-flex="rest"|"open"]`, `[data-composer-rest-note]`, the field "Ask Inhouse",
            the card chip `[data-composer-about]` with "Remove the card from this question"
  Expected: on a computer, the composer is one 720px column on every screen (`--app-composer-width`, centred under a
            chat's 880px messages); at rest a 56px pill (radius 28): + (40px round, filled) on the left, the field on one
            line ("Ask about orders, stock, refunds or sales" with Shopify read, else "Message Inhouse"), then the model,
            Dictate and Send (36px), the field ending 2px clear of the model picker whatever its name; no tools stack, and
            the hidden stack is out of the tab order and the accessibility tree. Only the field opens the box (focus in the
            textarea, or words in it), plus an attached card, a file dragged over it or the page's hold (a blank New Task):
            it opens to 110px (146px with a card chip), radius 24, the field 44px tall 52px above the foot, + 34px
            outlined with the tools stack (24px round logo tiles, +N) fading in beside it, its label (some tools off or not
            read) truncating 4px short of the model. The field grows with its text up to the same 8-line cap as a chat's
            field (`--app-composer-input-max`): its extra height grows the field, the rows over it (the attached chip) and
            the box by that extra, keeping the bottom-anchored morph (buttons stay at the foot), and past the cap it
            scrolls with the top fade; clearing the text to empty with focus kept shrinks the field and box back to the
            open height at once, measured without the height transition holding the old height. Attach + and its menu
            (in the product, the file picker it opens: "Chat: Google Drive and Slack stubs" in chats.md), the model picker,
            Dictate, their portaled menus, focus returning to a trigger, and files, notes or dictation over the field are
            quiet holds: at rest they leave the pill collapsed (the page doesn't lift or shrink the ring), and in an open
            box they keep it open, including while a menu closes and focus returns to its trigger (by Escape, Enter or
            picking an item), unless the person is already in the field, which keeps it (src/components/Composer.menu-focus.test.ts).
            At rest files show in the field's slot as one compact chip (`2 files ×`, or the name
            when one; error tone for rejected) whose × removes all and stays at rest; a rejected chip's × (Dismiss)
            clears only the rejected files, so accepted files show again with their own ×. Dictating
            keeps the pill, with its hint in that slot; on Finish the box opens if a voice was heard, before the text lands ("Chat:
            Dictate" in chats.md). The box also opens for dictation's setup panel, and closes with it. A
            dictation error at rest shows in the slot with Dismiss, without focusing the field. Arrival is at rest: a
            focus request or attached card from before the composer mounted doesn't replay, so Today comes back as the
            collapsed pill (open, not focused, with draft words or an unsent Ask Inhouse card and its question and facts,
            and the page's h1 takes focus). One bottom-anchored morph, 0.42s `cubic-bezier(.2,.8,.2,1)`, the outer height
            and its foot padding too, so the page reflows smoothly on open and close; none under reduced motion. A press on
            its own ground (a gap, a line, the empty box's Send) keeps it open with the field focused,
            never a flicker; a press on one of its buttons keeps it open with focus on that button. It closes when focus leaves it with the field empty and
            no card, on Escape from the field or any of its buttons (same rule; not while a menu is open), and after a
            send. Removing a file, a rejected file or a dictation error in the open box hands focus to the field. Enter
            sends, Shift+Enter is a new line. Ask Inhouse attaches the card ("About: <title>") over its question, opens
            the box and puts the caret at the end; nothing is sent until the person sends it; removing the card takes its
            question out too without handling the card, while sending marks it asked. The unsent card and its question
            survive leaving Today and coming back, and a reload restores both (a malformed saved card is dropped). While Today
            couldn't load, a restored card leaves its question as a plain draft; once it loads, the card attaches again if the
            question is unchanged. The page hears
            `onOpen` in the same commit as the box's change (a layout effect), so the lift and the morph start together,
            a close by a press elsewhere waiting for the release and its click for both, so the cards ease one way,
            and the ring fit settles on the page's final layout (frame less header, dock padding and the composer's
            target height) instead of reading mid-morph sizes; a send opens the task it starts. The phone
            keeps its box (decision 0031)
  Covered:  e2e/composer-flex.spec.ts (each part's place at rest, open and with the chip against the board's numbers,
            dark and light, with shots; focus, words, Escape, Tab and a menu; presses inside the open box never closing it;
            closing a menu from an open empty box keeping it open; a rejected rest chip dismissing alone; arrival at rest
            after a focus request by the sidebar, Approvals and Back; Attach files and the model picker by pointer and
            keyboard staying at rest under a MutationObserver; a 900px window's placeholder and tools label clear of the
            model; a long paste growing the field to the same 8-line cap and the composer to one 720px width on Today, a
            blank New Task and a started chat at 1280 and 1440; deleting a long draft while focused shrinking Today's and
            New Task's box back to 110px; the chip and its send; reduced motion), e2e/dictation.spec.ts (Dictate recording at rest, opening
            on Finish, and silence or an error staying at rest under a MutationObserver),
            e2e/today-ring.spec.ts (the unsent Ask Inhouse card returning through Approvals, removing its chip after
            visiting a task leaving the card to do, and its send handling the card), src/components/Composer.test.ts
            (focus requests don't replay on mount, requests while mounted focus, a store reset doesn't, draft words and a
            restored card open without focus, clearing a long draft while focused shrinking the box to its open height),
            src/components/composer-open.property.test.ts (the open rule with quiet
            holds and the box's height), src/screens/today/fit.property.test.ts (the settled room the fit reads),
            src/state/session.property.test.ts (the attached Today card saved and restored,
            malformed dropped), e2e/real/composer-tools-ui.spec.ts, e2e/problem-panel.spec.ts,
            e2e/motion/today-composer.spec.ts (frame-by-frame open and close at 1440 x 900 and 1280 x 800: the front card
            and switch move one way only, with no single-frame step over 6px), src/screens/today/today-composer-close.test.ts (a press
            elsewhere closes the box and the page together, after its release)
  Gaps:     the board draws its own icons; the composer uses the app's Material glyphs at the board's sizes, and the chip's
            mark is `link` (the board's open-in-new glyph isn't in the app's icon font). The page makes room while the box is
            open: "Today: the ring of cards"

Today: open a card (phone)
  Path:     Today on a phone -> tap the card
  Selector: one real button per card, the "···" menu is separate
  Expected: the problem panel opens; the menu doesn't open it. On a computer the ring's card turns over instead
            ("Today: the ring of cards")
  Covered:  e2e/today-approvals-phone.spec.ts (PHONE=1)

Today: composer logo row
  Path:     Today -> composer
  Selector: tool logos, "+N" chip
  Expected: 3 logos, a +N chip for the rest, and the count is real (in the button's name); the label is written out only
            when it says what the logos can't: no tools connected, some off in this chat, or some not read yet. The row
            and the "Tools read in this chat" menu (a chat's composer too) list the built-in tools the agent reads now,
            then each tool connected by address that is live and not paused (`chatTools`): everyone's, and the reader's
            own personal ones (route 70 lists no one else's); the counts are the Tools page's (every connection that has
            worked is connected; the demo's Normal day reads 7 with Larkdesk). A connection's tile is the Tools page's
            mark (`ToolMark`): the vendor logo its exact address earned (`connection.logo`), in the menu and the stack,
            else the tool's own icon the hub fetched (`connection.icon`, served by route 176), else its initials in the
            menu and its first letter in the round stack (the next tile covers a second); never an image by its key,
            which has no file, and never a broken one (a failed icon keeps the letters).
            The switches are each chat's own: a new chat starts with every tool on, and Today's (or a new chat's)
            switches go with the chat its first question starts. A tool switched off in the menu is sent with the
            message by its hub account id (`connectionsOff` on route 29: a connection's `mcp:<slug>`, a built-in tool's
            `shopify:store`). A connection's turn neither lists, calls nor scripts its reads, nor lists or takes its
            writes (the hub's `connectionsOff` scope and the actions route), nor has a script propose to it, and the turn's
            prompt names no switched-off tool among the connected apps or as a connection, but on its own line as
            switched off for this message, which the person can switch back on in the tools menu (never "No apps are
            connected yet." or "say the store isn't connected" for it; eval case N10 sends the store switched off). A store the team paused, or whose login needs fixing, is on a line of
            its own too, as set up but not usable now and why, so the agent never says it isn't connected. So
            is a tool connected by address that is paused, or whose sign-in or key needs doing again (someone's own only
            in their own tasks), with where to fix it. Shopify's ended login is
            said to be Inhouse support's to fix, since its page has no way to sign in. When the changes
            it may make couldn't be read, it says that and asks for the message again. A built-in
            tool's reads aren't listed or run, and code mode runs only as it does without Shopify (beside a trusted
            connection, with `shop.graphql` and `tools.shopify` refused and no Shopify write proposed); the turns that carry on that message (a question's
            resume, a job's next steps, an approval's resume) keep the list. A write to a built-in tool (a Slack
            post, a Shopify change: its own tool, `approval_request` for one, a script's proposal) while that tool
            is switched off is left out of the actions list and refused with a plain reason naming the tool, and `notification_send`'s post to a listed channel goes to the bell instead.
            Try again on a send that didn't go resends its first list under its key, whatever the switches say now. With
            no tool read now but one connected (a paused connection, say), the menu says "Your Inhouse agent can't read
            any of your tools right now.", never "No tools are connected yet." beside "0 of 1 tools connected". However many tools, the menu's label and Manage tools stay
            put and the list (`[data-tools-scroll]`) shows about six and a half rows, then scrolls inside with a slim
            light thumb; the arrow keys bring each switch they reach into view, so every switch stays reachable
  Covered:  e2e/dots-and-today.spec.ts (Larkdesk's first letter in the stack; with the sample's 7 tools the list
            scrolls under the fixed label and Manage tools, and the arrow keys bring the last switch into view), src/components/tool-tile.test.ts (a
            known-logo connection's logo in the menu and the stack; one letter in the stack), e2e/data-states.spec.ts,
            e2e/real/composer-tools-ui.spec.ts (test build: a live connection listed with its initials and no image,
            switched off and named in the send's `connectionsOff`; on Today too; a paused one isn't listed),
            src/state/derive.chat-tools.test.ts (the empty note agrees with the counts; built-in ids sent), src/state/chat-run.test.ts (Try
            again keeps the list; the switches are per chat), hub/registry/connections.test.ts and
            hub/codemode/proposals.test.ts (a built-in tool switched off, code mode included), server/prompt/connected.test.ts (the
            prompt names no switched-off app or connection as connected, only as switched off; a paused store and why;
            nothing switched off renders as before; the changes unread), evals/cases.test.ts and evals/product.test.ts (N10: the store switched off for the
            message, its grading and the harness's switch), server/api/tools.test.ts (owner-only personal connections),
            shared/contract/runs.test.ts, server/do/brand-agent/core.test.ts (the turn's grant carries the list),
            server/do/brand-agent/p6-seams.test.ts, jobs/engine.test.ts and server/do/brand-agent/asks.test.ts (the resume and continuation
            turns carry it), server/egress/hub.test.ts (the hub's scope), server/egress/mcp-writes.test.ts (no write
            listed or taken; a Slack post refused), server/egress/script-proposals.test.ts (nothing admitted or proposed
            to it; a Slack proposal refused), server/mcp/tools/approvals/tools.test.ts and notifications/send.test.ts
            (Slack refused, the bell instead), hub/connections/read.test.ts (not listed, run or proposed to),
            hub/index/schemas.test.ts
  Gaps:     a Shopify write the model calls directly is still listed and taken while Shopify is switched off (#1405)
