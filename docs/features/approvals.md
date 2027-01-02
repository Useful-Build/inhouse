# Approvals

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Approvals: every card one height, two to a row
  Path:     Approvals (`#/approvals`)
  Selector: h1 "Approvals"; `[data-approvals]`; h2 `[data-section-title]` "Needs your answer", "Quick to clear", "One at a time",
            "Waiting on your team"; a request `[data-request="<id>"]`, named by its title, with `[data-section="answer|quick|alone|team"]`,
            the one the person is on `[data-at]`; the line `[data-said]`; `[data-approvals-empty]`
  Expected: the page holds only what waits (Activity opens from the account menu; see
            routines-activity-tools-skills-usage.md). On a computer every card that waits is one height (328 px, `--app-approval-card`),
            whatever it asks: at most three rows in the server's order, or its one fact large (a price as it was and will be, a few
            words), or its message in a box; the rest is behind "Show all N" (the next entry). It grows only for what may not be
            hidden or while a change is typed. A question stands above them across the whole page ("a question's card", below).
            From a 1280 px window two cards share a row, in a column of at most 1200 px; below that, one. A phone keeps
            today's cards, each drawn in full. The title stays put and the cards scroll.
            Sections in that order, each only when it holds something. One at a time holds what must be answered alone
            (shared/alone.ts), what needs a check and the demo's Slack posts: each has its own answers and is never in a group;
            Quick to clear the rest. The sidebar badge counts each question, draft and card this person can act on, and
            every card in a group. An answered card leaves the page and one line under the title says what came of it
            ("Refund order 4838. It's going out now.", then where it got to). Whenever the cards move or one is drawn anew (an
            answer, a refusal, a new request, a change elsewhere) none takes an answer for half a second, so a double press
            never answers the card that moved under it; it never cuts off someone writing what to change. A card or question
            settled anywhere leaves the page, except the one the person is on (until they go to another), one an answer here
            was refused for (it says why, also when the person has moved on; a grouped card that isn't there any more keeps its
            line and leaves the count), and one answered here that came back, needs a check or didn't go as approved. "Always allow"
            also keeps its own notice, and a connect question stays to say what was connected. A live notice adds a new
            request at the end of its section. A failed read says so with Retry, never the empty words. Nothing waiting says
            "Nothing is waiting for you." with "Back to Today", and lists under Answered what was answered since the page opened,
            but for the newest, which stays on the line under the title
            A read after a live notice that fails is tried again until it lands (2 s, slower each time), so no card waits on
            for an answer it already had
  Covered:  src/screens/approvals/board.test.ts, src/screens/approvals/framed.test.ts, src/screens/approvals/agent-asks.test.ts,
            e2e/approvals-page.spec.ts (one height at 1440 and 1100, no cut words), e2e/today-redesign.spec.ts,
            e2e/today-approvals.spec.ts, e2e/app.spec.ts, e2e/navigation.spec.ts, e2e/states.ts, e2e/visual.spec.ts (1440 and 1100)
  Gaps:     the phone's one column has no browser check (phone specs are frozen)

Approvals: Show all, and a risky card's approval (on a computer)
  Path:     Approvals -> a card with more than it shows -> Show all N, or Approve on a risky one
  Selector: the rows `[data-card-rows]` `[data-row]`, a message `[data-card-message]`, a large fact `[data-card-fact]`; the line
            `[data-card-more]` ("and 3 more", `[data-show-all]` "Show all 6", the risk `[data-card-risk]`); the panel `[data-card-sheet]`
            (a batch's `[data-batch-sheet]`, with "Search orders") with every row whole and the card's answers
  Expected: a row that doesn't fit whole is counted with the ones behind Show all, never cut; a text longer than its three lines
            brings "Show all" too. A note, a warning, a refusal and a lapsed line stand outside the rows, always show and are
            never counted. A connected tool's call says how much first, so its amount always shows. A card that moves money or spends, reaches customers, can't be undone, changes who has access or
            uses a custom tool, and has anything behind Show all, is approved in the panel: Approve (and A, Allow once and
            Always allow) opens it, with the caption "Shows everything it does first. You approve it there.", and the yes is given
            there with every row in view (a batch's, and a whole fix's, once every page is read: until then, or after a read that failed, no yes goes
            and the caption says "You can approve once every row has loaded."; No still works). So "Mark order as shipped" is never approved with
            "If the store takes payment when an order ships, this takes it." out of sight. A risky card that shows all it does,
            and any other card, takes one press; No is always given in place. The panel's answers are out of reach for half
            a second as it opens, so a double press never answers in it. Groups, whole fixes (every step open in the
            panel, no value folded), purchase orders and the demo's drafts have the same height and the same Show all. A price row names its product once
  Covered:  src/screens/approvals/framed.test.ts, src/screens/chat/frame-rows.test.ts, src/screens/chat/item-detail.test.ts,
            e2e/approvals-page.spec.ts, e2e/states.ts (pop-approvals-show-all)
  Gaps:     in a chat a card keeps its own look: a short risky card shows every row there, a long one or a batch is still approved
            on the card, with the rest behind Show more or See all

Approvals: a question's card (on a computer)
  Path:     Approvals -> Needs your answer
  Selector: `[data-question]`; the task's name `[data-question-task]`, "Question 2 of 3" `[data-question-step]` (said, drawn as
            dashes), Back; the answers `[data-question-options]` with `[data-question-option="1"]`, the one picked `[data-picked]`;
            `[data-question-own]` "Something else" with Send
  Expected: it takes the page's whole width, signed with the house mark, with when it was asked and the task's name when this tab
            knows it. Its answers stand side by side, each with its number; 1 to 4 on the keyboard picks one when the card is the one the person is on.
            A picked answer turns solid and the others fade for 0.4 s before the next question (none with reduced motion);
            after the last, every answer is sent. "Something else" is the last row: Send shows once there are words, Enter sends
            them, Back brings them back. It isn't there where the server takes an option only (`optionsOnly`: a question asked of every
            Admin), nor on a connect or a Library delete card. An answer that got no reply says "Your answer may not have reached the
            task." with Try again
  Covered:  src/screens/approvals/framed.test.ts, src/screens/approvals/agent-asks.test.ts, src/screens/approvals/QuestionCard.test.ts,
            server/questions/questions.test.ts (`optionsOnly`; a question closed by a read or a late answer tells the open tabs),
            e2e/approvals-page.spec.ts

Approvals: like requests, one answer
  Path:     Approvals -> Quick to clear -> a card with "3 like requests"
  Selector: `[data-like-group]`, each request `[data-like-card="<id>"]`; "Leave out: <title>", "Put back: <title>"; "Approve
            all 3", "Change something", "No to all"
  Expected: waiting cards with one `like.key` share a card titled by `like.what` ("Tagging orders “Wholesale”"),
            each listed with what sets it apart (on a computer the first three, every one behind "Show all 5"). The answer goes to each card by itself at the revision shown: Allow once or
            Approve, never Always allow. One left out, and one that arrives after the page was read, waits for its own
            answer; so does a waiting one whose newer version the server no longer marks alike. A second card for a record
            the group already holds (any order or item in common) is listed by itself, so one yes never adds an item's
            stock twice. One that failed, changed or was answered elsewhere says so on its row
            (on a computer under the rows, by its title) and stays, and the line says how many didn't go through; the rest do. One that comes back needing a check is a
            card of its own
  Covered:  src/screens/approvals/board.test.ts, e2e/approvals-page.spec.ts

Approvals: from the keyboard
  Path:     Approvals -> Up, Down, A, C, N
  Selector: the keys on the answers (`kbd`), "Up and Down to move, A to approve, N for no" at the title's right
  Expected: Up and Down move from card to card, in reading order; on the card the keyboard is on, A approves or allows once
            (never Always allow), N says no and C asks for a change, and on none they do nothing; on a question a number picks its
            answer. In a card's open panel A, N and C press its answers and Up and Down scroll it. After an answer given
            from the keyboard it goes on to the next request, after a click it's on none; a card that arrives leaves it
            where it was. Nothing while typing, with a modifier, on a held key, in any other dialog or menu, or for an answer the
            card doesn't offer. The card's answers show their keys once one was used. Four answers stay on one line at
            desktop width, with their keys shown or not, including a connected tool's "Always allow this tool" and in the
            side sheet; so do a group's three answers with their keys shown; a narrower window may wrap them. The card
            the keyboard is on has a focus ring, and so does the one last clicked
  Covered:  src/screens/approvals/board.test.ts, src/screens/approvals/framed.test.ts, e2e/approvals-page.spec.ts

Approvals: approve, edit
  Path:     Approvals -> a draft's About line -> Approve and send (or Edit first)
  Selector: panel button "Approve and send to Kestrel"
  Expected: it goes out at once (no hold and no Undo since 2026-12-11, #1570): the toast says what went out, with no
            Undo; a reload keeps it sent; another open tab shows it sent; Reset demo puts the draft back, waiting
  Covered:  e2e/app.spec.ts, e2e/state.spec.ts, e2e/page-actions.spec.ts

Approvals: a card in its Slack thread (product)
  Path:     a task in Slack that wants to change something -> its thread; the same card waits on Approvals
  Selector: Slack's buttons Approve, No and Change something; "Open in Inhouse"
  Expected: the card says exactly what changes, as the app's card does. Approve covers only the version and the items it
            showed: an outdated one is redrawn and the presser told so, and items added since wait on a new card. Change
            something opens a small form, and the agent reads what was typed. The form opens once our own tables say the
            presser may answer and the card still waits; Slack is asked about the person and the channel after, so a slow
            Slack can't outlast the three seconds it takes a form in. Anyone else gets a private line and no form. Once answered the buttons go and the card
            says who answered and what came of it, counted ("38 of 40 done"). Refunds, spending, messages to customers
            and connected tools' changes show only that they wait, with "Open in Inhouse". Who may answer is the
            outbox's own rule for the linked person: a Member on an Admin's card is refused privately. There's no Edit
            and no Always allow in Slack. A second press does nothing more. The same card in the app says beside Change
            something, as a question of the task does, that everyone in the channel can read what comes of it.
            A connected tool's call done only in part says which part went out and which didn't, in the app too. A card
            whose message time wasn't saved loses its buttons when someone next presses it.
            An order is named as the store does (#1042), by its id only when its name isn't known.
            A waiting card past a limit follows the app's card: it says why it can't be approved as it is and has no Approve,
            only No, Change something and "Open in Inhouse". A card sent back to wait says why too. An Approve drawn before
            the limit was lowered approves nothing, and whoever presses it is told why, privately, and the card is redrawn.
  Covered:  server/slack/cards.test.ts (a double click, an outdated card, a Member on an Admin's card, an unlinked person,
            a removed one, the form before any call to Slack,
            a refund, a card, a list and a fix past a limit and back within it), server/do/brand-agent/asks.test.ts
  Gaps:     a card whose post Slack took but whose answer was lost is found by its buttons before another is posted, or once its change ends; a card
            that has only an "open in Inhouse" link (a refund, a spend) has no button to find, so it isn't updated, and
            nothing can be approved from it; a lost card is looked for in its thread's last 30 messages only, so an older
            one keeps its buttons until someone presses one. Changing a limit doesn't redraw the cards already in Slack: one
            drawn before keeps its Approve until someone presses it (refused with why), and one drawn without it gets it back only when it's
            next drawn, so until then it's approved in Inhouse.

Approvals: Slack posts follow the post card (demo)
  Path:     Approvals -> the payout or the stuck order -> Approve and post; Slack's page > Where Inhouse posts; Pause
  Selector: the window's and the card's "Approve and post" (no Edit), the lapse
            words under a draft
  Expected: a Slack post is the product's `slack.channel.post` card ("Post to #ops-alerts in Slack"): text only, no
            attachment, no money pill, no Edit (a Shopify draft keeps Edit); with #ops-alerts unlisted (or a brand with
            no Slack) it isn't offered, the problem is a finding (its suggestion, no draft, opening the morning check's
            steps) and approving it is refused with "The channel isn’t listed any more, so this needs your approval
            again."; an approved post goes out at once, so unlisting or a Pause after it changes nothing; no approval
            while the agent is paused ("The agent is paused."); the waiting Slack ask card in a
            chat lapses the same way (Allow once after unlisting never goes out; Always allow makes no permission); a
            saved demo from before (an approval, send or note on the reorder, the Kestrel chase, the customer emails or
            a Slack post) loads without it
  Covered:  e2e/brand-data.spec.ts, src/agent/mock.asking.test.ts, src/agent/mock-actions.test.ts,
            src/agent/mock.no-slack.test.ts, src/agent/mock.upgrade.test.ts, server/outbox/demo-parity.test.ts

Approvals: a routine's card names its run (Wave 4)
  Path:     Approvals -> a card a routine drafted -> "From <routine>, today 7:30 AM"
  Selector: the card's line `data-card-routine` under its title
  Expected: a card a routine drafted (`routineRun`) reads "From <routine>, today 7:30 AM" ("From <routine>, Mon, Dec
            14, 7:30 AM" on another day; the run's start, `runAt`), and the line opens that run's report on Routines
            (#/routines/<id>/runs/<chatId>, Back walking run, routine, list); for a viewer who may not read the run
            (its maker holds a personal connection) the server names no run's chat and the line opens the routine; a
            card from a person's task has no such line; the run's report lists the run's cards with their live status
            and "Open in Approvals"; a later run that asks for a change its routine already has waiting gets that card, not
            a second one, and a run can look up what its own routine asked for in any run (nobody else's cards)
  Covered:  src/screens/approvals/routine-link.test.ts, src/screens/routine-lines.test.ts, server/api/routines.test.ts
            (the card's `runAt` and run chat by viewer), server/outbox/routine-grants.test.ts (the same change from a later
            run), server/mcp/tools/approvals/tools.test.ts (what a run can look up)

Approvals: a draft with no text
  Path:     Approvals -> Edit on a draft with no text
  Selector: note field in the panel
  Expected: the panel opens on a note field and the note survives the approval
  Covered:  e2e/today-approvals.spec.ts

Approvals: draft cards (demo)
  Path:     Approvals -> a draft
  Selector: `[data-request="draft:<id>"]`; the card `[data-draft-card="<id>"]`: "Urgent"
            or "Needs your approval", the time, `[data-about]` ("About: <finding>"), its lines and text, "From {sources}"; the
            one-tap approve, Edit (not on a Slack post), Don't send
  Expected: the approval card's look and height; a post that doesn't show whole is approved in its panel. The About line opens the review window, which steps through the waiting drafts in the
            page's order. Don't send takes it off the page with an Undo in its notice; counts leave set-aside problems out
  Covered:  e2e/today-approvals.spec.ts, e2e/page-actions.spec.ts, e2e/ship/needs-you-cards.spec.ts

Approvals: loading and first day
  Path:     Approvals at Loading and First day
  Selector: status text
  Expected: loading status, no cut text
  Covered:  e2e/today-approvals.spec.ts

Approvals: the agent's actions and questions (Stage 1 M2-H; the demo since the demo catch-up's PRs 1 and 3)
  Path:     test build -> sign in -> Approvals (a card seeded through the fakes hook's `action` op; a question the agent
            asked with `question_ask`, routes 140 and 141); the demo -> Approvals (sample data, the Normal scenario: four
            ask cards, one nudged, three of them like requests; a Needs a check; Priya's card under "Waiting on your team"; the batches and Dana's
            refund; two questions under "Needs your answer": one in the Wholesale and gift tags chat, one a routine
            asked its creator, which has no chat to open)
  Selector: the list's sections (above; for an admin, "Waiting on your team" holds members' cards); a card `[data-action-card="<state>"]` (`role="group"` named by its
            title): kicker, title, the server's lines, facts (tool, records, "Reaches customers" (a refund: "Gives money to the customer"), "Can't be taken back"
            (never for a connected tool our own review or connector says only reads), the guardrail),
            `[data-card-actions]` buttons, Open (only for a chat the viewer may open), and no
            `role="timer"` (no hold since #1570); a question `[data-question]` with one button per option (a card of
            several questions: one question at a time, "Question 2 of 3" and Back, every answer sent after the last; a double click
            answers only the question shown, src/screens/approvals/QuestionCard.test.ts)
  Expected: the buttons follow the card's `can` and kind only (N15): an ask card offers Allow once, Always allow and No
            (Always allow first when the server nudges it), an exact one Approve and No, each with Change something before its No
            (the next entry); an approval goes out at once
            from here as from its chat, with no countdown and no Undo (#1570: "It's going out now."), "Needs a check"
            offers It went out and It didn't go out to its approver or an admin; a card past the largest price drop, a discount
            code's limits or the largest single call (lowered since it was made), or whose action an Admin switched off ("This kind of action is turned off now, so this can’t be
            approved as it is."), says it can't be approved as it is and offers only Change something and No, a whole fix with such
            a step too, and it can be approved again once the limit is raised or the action is on; a yes sent anyway is refused with the same words. The largest single call counts the whole of a call:
            one split into an item each is read by their sum, before the yes, at the yes and before each item goes out, and so is what's
            left of one that stopped partway; calls that joined one card are each read by their own; an admin sees a member's card's facts
            under "Waiting on your team" ("Waiting for {name}"), with no button and no Open; each answer sends the rev
            the card was read at (once, however often it's clicked), shows the card after it and a toast, and keeps
            focus on the card's title (on Approvals the line over the next request, above); a conflict shows the card as it is now with "This changed before your answer
            arrived. Here it is now." (with no card in the refusal, or any other refusal, the card reads itself again; a
            card gone offers no button), an approval refused because the agent is paused says "Your Inhouse agent is
            paused. Answer again once it's resumed." and one past the permission's ceiling "This is over the limit one
            approval can cover."; once answered the card reads itself every 2 s, then more slowly up to every 30 s, until it settles, on
            through failed reads, and an `action.updated` for it reads it again; a card that can't be read first offers
            Try again; a card's outcome names an order as the shop does ("Sent. order #1042: vip", "Orders #1042, #1043 went
            out"), never by Shopify's internal number, and counts them ("2 orders") when the store's names weren't read; a refund
            says "refund on order #1042: 24.90 USD" with no refund id (one to a manual payment goes on, for the agent too: "Shopify only
            recorded it, so someone has to pay the customer 24.90 USD by hand"), a draft order its store name ("draft order #D12: 3
            items"), a Slack post only "Sent." (its title names the channel), a processed return its units but not the place's number (the card names the place) and a stock change only its quantity ("stock +20"), none with a location or item number; a stock change Shopify
            refuses because apps can't change that item's stock says so ("It didn’t go out. Shopify doesn’t let apps change this
            item’s stock. It may be a bundle."), any other refusal of one only "It didn’t go out."; the
            card's tool shows its vendor's logo on the meta line whenever the Tools catalog or the channels know it,
            connected or not (the demo's Slack card), the neutral glyph only for a tool nothing knows; a question's answer here is the option's own text (own words are the chat composer's,
            docs/features/library.md), then "You answered: X", X being the option or the person's own words, also when they gave it in another tab (or "Someone
            answered first: X", or that the agent stopped waiting), and a lost delivery offers Try again with the same answer; A Pause sends every card approved but not yet
            claimed back to waiting with the server's words ("The agent was paused, so this needs your approval again."), its
            buttons back and an "Approval sent back" notice; while paused no approval is taken (the card says it changed
            and reads itself again). Removing the permission an Always allow card runs under, before its claim, sends it back
            the same way ("The permission was removed, so this needs your approval again.", #658). With no hold the claim
            follows the approval at once, so these lapses are rare. Stage 2 A4: an ask
            card a permission can cover says in the caption under its answers (`[data-card-caption]`, its default line) what Always allow covers, in the server's
            words with the real daily limit (the permission's own under the ceiling's, the lower of the two): "Always
            allow covers tagging orders VIP, up to 50 a day. Other tags still ask." ("restocking, up to 200 units a
            day."); the button stays "Always allow", and the line wraps inside the card on a phone. A tag permission
            covers one exact tag set (case aside, both tag operations), so another tag still asks; its row on Always
            allowed names the tags from the card that made it ("store-a, tags VIP and Wholesale"), never from its key;
            policy revision 3 ended every older (store-wide) permission and every approval made before it that hadn't
            gone out. Stage 2 S-41 (policy revision 4): a team routine's ask card offers "Always allow for this routine"
            (the line above the buttons names it the same way, and adds ", in this routine only" and "It ends if the
            routine’s instruction changes."); the permission it makes covers that routine's runs only, on the card's
            exact scope within its daily limit, never a chat's call or another routine's, and only under the instruction
            the card was made under: changing the routine's instruction or deleting the routine ends it in the same
            write (Activity: "routine_changed", "routine_deleted"), and a run approved under it but not yet claimed
            doesn't go out; a schedule change leaves it. A card made under an instruction since changed makes none (the
            answer stands as Allow once, toast "Allowed once. The routine changed, so it will ask again."); a grant made
            says "Allowed for this routine. It asks again if the routine's instruction changes."; an instruction change
            made between the answer's read and its write never lends the new instruction's grant to the old card. When
            an instruction edit ends the routine's Always allow, the edit's answer to the agent says "Its Always allow
            ended because the instruction changed."; a routine's `approval_request` never nudges toward Always allow.
            Money, customer-data, destructive and connected-tool writes, and anything past the bulk threshold, stay
            exact for a routine as for a person; a person's own permission never covers a routine's run. The demo does
            all of this on its sample cards on the demo clock (`src/agent/mock-actions.ts`), kept across a reload in
            `inhouse.demo.actions.v1` and cleared by Reset demo; its bell carries the outbox's notices (an Admin's
            "Approval waiting" when removing or moving the "members can approve" mark hands a Member's card to the
            admins, once; "Approval waiting", "A change needs a check", "An approval expired", and "Approval sent back"
            after a Pause); a brand override with no Slack has no Slack card or permission
  Covered:  server/outbox/card-true.test.ts (an action switched off while its card waits, and "Already allowed" only where nobody was asked),
            server/outbox/operations/operations.test.ts (the tag scope: one key exactly for one tag set, fixed length;
            what Always allow covers), server/outbox/card-details.test.ts (the card's words and limit),
            server/permissions/grants.test.ts (the row's tags from its card), server/permissions/decide.property.test.ts
            and server/permissions/claim-guard.property.test.ts (another tag set never covered, decide and the claim alike),
            e2e/real/actions-ui.spec.ts (desktop and phone, axe and screenshots in light and dark),
            e2e/ship/approval-card.spec.ts (the demo: Allow once and No in chat, Approvals, and a run report's Drafted Approvals),
            e2e/ship/must-fix.spec.ts (the reel: S1 stops the rest of a bulk change, S2 an edited question's card is taken back),
            src/agent/mock.asking.test.ts and e2e/asking-demo-phone.spec.ts (the demo: the ask cards, the nudge, Needs a
            check, Waiting on your team, the bell, Pause; axe and screenshots in light and dark),
            src/agent/mock.questions-ceiling.test.ts and e2e/questions-ceiling-demo-phone.spec.ts (the demo: the two
            questions, answering one, the bell's "A question is waiting", the late answer; axe and screenshots in light
            and dark), e2e/visual.spec.ts (act-approvals, act-chat-order-tags), src/screens/chat/AskCard.test.ts, server/outbox/words.test.ts and server/outbox/m3x-carryovers.test.ts (an outcome never holds an internal order, refund, location or item number) and app/hub/outbox-entry/shopify-ops.test.ts (a draft order comes back with its name), src/screens/chat/card-logo.test.ts (a catalog tool, a channel and a connected tool draw their logo),
            src/screens/chat/ask-card.property.test.ts, src/screens/approvals/agent-asks.test.ts,
            src/agent/http/actions.test.ts, src/agent/mock-actions.test.ts, server/outbox/demo-parity.test.ts (the
            demo's words, limits and ceiling rows are the server's), src/agent/contract/agent.contract.test.ts (both
            targets: Allow once, Always allow and Remove, No); Stage 2 S-41: server/outbox/routine-grants.test.ts (the
            routine's card words, the grant, other routines and chats, the instruction change, delete, the held run, the
            read-to-write race, no nudge), server/mcp/tools/routines/tools.test.ts (the edit says its Always allow
            ended), e2e/real/actions-ui.spec.ts (a routine's card: the line above the buttons, labels inside the card on
            a phone, axe and screenshots in light and dark, the toast; its routine fields added to the server's answer,
            as the test build has no team routine to call from), the I4 and I12 to I14
            properties in server/permissions/decide.property.test.ts and the D6 claim tests in
            server/permissions/claim-guard.property.test.ts, the injection case W38 (a chat never runs under a routine's permission; not
            yet run)
  Gaps:     the Questions section isn't driven in a browser on the test build (see Gaps above); a late answer's
            follow-up (an answer to a question, or to a card whose turn ended) shows in the open chat: the product
            follows the resume's run from its `run.started` notice and streams it, while the demo, which has no socket,
            reads the open chat's thread again on its approvals notice, so the follow-up shows at once, whole, rather
            than as it's written. The demo keeps
            its cards, answers and permissions across a reload as it keeps the rest of its state
            (`inhouse.demo.actions.v1`; Reset demo clears it), except the brand's own permission an alerts mark makes
            (the channel list it belongs to starts again). The bell's question and card notices are read, and wait on
            no one, once their own question or card is dealt with (the rule per kind: shell-and-states.md,
            Notifications). Every id the demo makes for a follow-up or a permission is under
            the page load's session, so nothing saved by id meets a new one (#771); Stage 2 S-41: the demo shows a
            routine's permission on Always allowed, and a Run now of "Monday reorder list" asks one routine card once
            its seeded permission is removed on Always allowed (while it stands, the product asks nothing) ("Always
            allow for this routine", a grant for that routine only; not seeded, so no demo spec's counts or baselines
            move; a reload drops the waiting card), and the test build can't seed a team routine's call, so the browser
            check of a routine's card adds its routine fields to the server's answer.
            A stock change's card, rows and Slack message name its item ("Trail Rain Jacket, M (P4-0038)") and location by
            the store's names, and a refund's restock line names the location; the hub reads them over the read connection
            when the card is made, the words the agent reads keep the ids, and a name that can't be read stays the id. That
            refund's card also says which items haven't shipped, so are cancelled, and which have, so are counted as
            returned (a refund with both names the items of each); if that changes, a line that shipped only in part
            included, before it goes out, nothing is sent and the card says why (a card asked for before
            cards said so goes out as before). A refund asked for before cards named manual payments, or while the store
            couldn't be read, doesn't say beforehand that someone has to pay by hand; its sent words do. The split over
            payments is the store's when asked: the send uses Shopify's own at that moment, for the same total. A
            restock of a shipped item, or on a store with several locations, isn't tried on a real store yet (#531); one of an
            unshipped item is.

Approvals: which requests are alike
  Path:     a waiting card's `like` in the actions answer (routes 120 and 121)
  Selector: `[data-like-group]` (the group, above)
  Expected: two waiting cards share `like.key` only when the operation, the account and every argument but the record they're
            for are the same (tags on orders, stock added, overselling stopped or allowed); `like.what` says the change
            with everything the group shares ("tagging orders “Wholesale”", "adding 4 units of stock each at location 601
            (stock received)"), so two groups never read the same; `like.records` names what each card is for, so a group never
            holds one record twice. A card that must be answered alone never carries it (money
            or a spend, any guardrail, can't be taken back, reaches a customer, a batch, a whole fix, an unreviewed tool), and
            neither does a card this viewer can't answer now
  Covered:  server/outbox/like.property.test.ts, server/outbox/demo-parity.test.ts
  Gaps:     none known

Approvals: Change something on an approval card
  Path:     a waiting card in its task, on Approvals, in its side panel or in a batch's full list -> Change something
  Selector: `[data-card-answer="change"]`; `[data-change-form]` (a field named "What should change?", Send change, Cancel);
            on the answered card `[data-card-change]`
  Expected: offered wherever No is (`can.deny`), just before it. The form takes the answers' place with the keyboard in its
            field: up to 1,000 characters ("N left" from the last 100), Send change off while it's empty, Cmd or Ctrl and
            Enter sends, Escape or Cancel goes back to the button with the words kept (in the panels Escape closes the form
            first). It sends a No with `changeNote`, for a batch with the items and totals shown, so nothing goes out. The
            card then says Sent back, "You sent it back for a change. Nothing went out." and the note, with no strike through
            its title; the note shows only to whom the server sends it (who answered and who asked). A refusal says why and
            brings the form back with the words. The agent drafts a new version as a new card. The demo makes that new card at
            once, saying the change it was drafted with, and keeps it over a reload. Where many changes collect on one
            card, a new version never joins a card that holds a change of the same record: once a change was asked for in
            the task, that card stops collecting and the new version opens the next one, so no approval sends both. At
            most five such cards wait (the next call is refused until one is answered), and an unchanged call made again
            answers with the one that waits
  Covered:  src/screens/chat/AskCard.change.test.ts, src/screens/chat/ask-card.property.test.ts, src/agent/http/actions.test.ts,
            src/agent/mock-actions.test.ts, src/agent/mock.fixes.test.ts,
            server/outbox/batch/change-versions.property.test.ts (no approval sends two versions), e2e/today-fix.spec.ts (the demo, axe in light and
            dark), e2e/real/today-fix.spec.ts (the test build: the note is stored with the No and nothing goes out)
  Gaps:     none known

Approvals: batch cards (Stage 1 M3-U, N22 and N33)
  Path:     test build -> sign in as Dana -> Approvals (a 450-item batch seeded through the fakes hook: 5 waiting calls,
            then 450 that join the chat's collecting batch); the demo -> Approvals or the "VIP tags for big spenders"
            chat (sample data, the Normal scenario: a 450-order tag batch, a 12-item restock past Sam's Add stock
            permission, and a teammate's refund)
  Selector: `[data-action-card]`: the meta line `[data-card-meta]` (the tool's logo, its name `[data-card-tool]`, the
            kicker `[data-card-kicker]` and when it was asked `[data-card-time]`), the title (h3, what happens: "Tag 450 orders as “VIP”" (every tag name
            in a title, an item line and a row is quoted, so a tag named "and VIP" reads as one tag; a curly quote or
            backslash inside a tag name gets a backslash before it, so `a”` and `“b` read as `“a\””` and `“\“b”`, and
            the stored tag is unchanged), "Add tags to 450 orders" when the tags differ, "Restock 12 items"),
            `[data-card-kicker]` ("One approval covers all 450"), `[data-card-rows]` (2 `[data-row]` rows on
            hairlines: the record in mono, the change, an amount when it has one; a table with column heads and 2 rows
            when the rows carry amounts or quantities, its total in the kicker: "12 changes, 2,400 stock
            units"), `[data-card-more]` ("and 448 more" with the link "See all 450", named "See all 450: {title}"),
            `[data-card-actions]` "Approve all 450" and "No"; the sheet `[data-batch-sheet]` (a dialog named by the
            title; side panel flush against the right edge at full height on desktop, bottom sheet on a phone): subtitle "Shopify · 450 orders", close, the
            searchbox "Search orders", the focusable list region "All 450 changes" with one `[data-item="n"]` row per
            item (`data-item-state`; no row numbers; its outcome under the change once it has one), a footer always in
            view with `[data-sheet-totals]`, `[data-more-arrived]` and `[data-sheet-actions]` (the card's own answers,
            `CardAnswers`: the ink "Approve all 450" with its arrow, then a quiet "No", and the caption
            `[data-card-caption]` for the answer you're on, from the card it opened on: "Sends the 450 on this card. Any
            that arrive later wait for their own approval."; when one call holds several orders, so the items and the orders differ, every item count says
            "changes": "One approval covers 450 orders in 150 changes", "and 147 more changes", "See all 150 changes",
            "Approve all 150 changes"); after an answer `[data-left-over]`
  Expected: (on Approvals on a computer a batch shows 3 rows and "Show all 450") a batch is always exact (Approve all, Change something and No, never Allow once or Always allow), with no badges, kicker or
            totals line; the answer sends `upTo` and totals from the card that was on screen when the press began
            (pointer down), even if the card grew before the click; a waiting batch reads itself every 5 s while the tab
            shows (items joining keep its rev, so no `action.updated` names them) and its count follows; "See all" opens
            the full list with the card as it was then and reads route 125 100 rows at a time as the list's end comes
            into view (every page while a search is typed, so a search covers every item; Try again on a failed page);
            items that joined after it opened aren't listed: the footer says "N more arrived while you looked. They wait
            for their own OK." and its Approve still names the count it opened on, so the server moves the rest to a new
            card; after such an answer the card says how many arrived and that they're in Approvals, and Approvals reads
            its list again once (new cards join the end); No covers what it showed too; an approved batch goes out at once, as a
            single card does; while it goes out its card (in its chat and on Approvals, where it stays until it's out) offers a
            quiet "Stop the rest" to the person who asked and the person who approved (nobody else, an Admin included; the
            server decides, `POST /api/actions/:id/stop` with the card's rev), with the caption "What’s out or on its way stays. The
            rest doesn’t go out." and in its chat the toast "Stopped. What’s out or on its way stays." (Approvals says it in its line
            instead); what hadn't gone out is withdrawn, what
            went out stays, one on its way keeps its result (and may still need a check; until then the card stays put as "Stopped",
            without the button, and says "The rest is stopped. What’s already on its way still finishes.", in Slack too), and the card ends as "Sent. 20 of 40
            went out; someone stopped the rest. 20 didn’t run." under "Partly done", or, with none out, "Withdrawn" with "Someone stopped it before
            any of it went out.", or, with none out and some failed, "It didn’t go out. Someone stopped the rest: 1 failed and 4
            didn’t run."; the Slack card and `approval_get` give the same counts, and the agent goes on only with what doesn't depend on all of it; the other of the two people gets one
            notice with them ("An approved change was stopped"); a press with nothing left to stop shows the card as it is now; in the demo a batch goes out 20 at
            a time, so one over 20 can be stopped; a batch that needs a check offers "Check each change", which opens the list with It went out
            and It didn't go out on each unclear item (route 124 with its position), never all at once; the list's
            answers go once the card stops waiting; a batch going out that tried none of its changes for 10 minutes (an
            outage) sends no more: what hadn't gone out moves to a new card to approve, with the notice every stopped batch gets; a batch stopped before all of it ran is "Partly done", stays in view in its
            chat and says how many never ran apart from those that failed ("Sent. 3 of 12 went out. 1 didn’t go out. 8 didn’t
            run."), and its notice counts what needs a check and what didn’t go out; one call whose orders partly went out,
            with none unclear, names them ("Order 1 went out. Order 2 didn’t.") and takes only "Got it"; a change already
            waiting, on its own card or on a shared one, never gets a second card and never goes out under a permission
            meanwhile: asking again answers with the card that waits; `approval_get` and `approval_list` give the agent how many
            went out, failed and never ran, and why a change failed; for a batch with some changes refused or unclear,
            the agent's waiting turn, resume turn, `approval_get` and a repeat of its call also name them, up to ten of
            each and then "and N more", orders by their id ("Orders 9001, 9002 didn’t go out."), a stock item changed at more
            than one place with its location and amount, another record changed twice as "(1 of 2 changes)", and a draft
            order by its variant ids and quantities (a batch that is a step of a whole fix gives only the count); each row carries the store's facts when they were read (Stage 1 M3
            card details, display only, never the agent's): the order's own name in the record slot ("#3901", not the
            id), the customer in place of the change with the change quiet under it, and the order's total as the amount
            ("#3901 · Alex Moore · $642.10"); a draft order's row names its products (and its own card drops the "2 × variant <id>" lines once they're read, as its card in Slack does); without facts the record is "Order
            9001" (the id, never with a `#`); a call that goes on to collect (a script's proposal, an exact card past the grant's count, or a single-record run its
            grant has no room for)
            into a batch already holding 10 items reads no facts, so its row (item 11 and later) has no store facts either, and
            the sheet's item list says so once, quietly, when the batch has more than 10 items ("Store details are shown for the
            first 10 items." in `[data-sheet-detail-note]`); a call that may still become a card of its own is read as before; the sheet's search reads the names, customers and products too; a single
            card shows its order's row in `[data-card-detail]` under its lines (a refund: the refund's amount, then a row for each
            item, "2 × Linen shirt, M" with its SKU, named by the store in place of its line's number; one the store doesn't return
            says so; every row of it is on the card, none behind Show more), and its
            title, side panel, folded line and Activity line name that order by the shop's name ("Add a tag to order #1311", not the id
            7366245810432 the server's title carries for the agent; the id stays when the store wasn't read or no longer has
            the order, and when the name is the same number, as in the demo's "order 4512"), or
            `[data-card-detail-note]` ("Product names couldn’t be read.") when the store couldn't be read for a draft
            order or a refund (whose note says its amount wasn't checked either); a tag card for several orders names its
            tags in the title and always names its orders, in a grouped row too: by their detail rows, or by an "Orders: 9001, 9002" line until
            every one has a row (the store didn't answer, or answered for only some), in Slack too (a one-order card keeps
            its tag lines); a refund on an order paid by a manual
            method (cash on delivery, a bank transfer, "Mark as paid": Shopify's own mark, not the method's name) says there
            "Shopify only records this refund. Someone has to pay the customer $24.90 by hand.", or for a part "Shopify only
            records $14.90 of this refund. Someone has to pay the customer that part by hand.", also under a closed step of a
            whole fix and in Slack, and a refund that goes back to several payments has a row for each ("To Gift card",
            $10.00), and its line on the customer's email says what is asked ("Shopify is asked to email the customer about the
            refund: yes"), as whether the order has an address isn't read; a refund Shopify would refuse as it is
            (another amount than its own, tax and discounts counted, more units than are left, another currency, no payment,
            a restock of a line shipped in part or asked for as a cancel or a return when it isn't one, a restock of a shipped
            item a return already put units of back in stock, or on an order whose returns can't all be read, one Shopify won't work out at all, or a line an earlier step of the same card refunds) makes no card: the agent is told why, with Shopify's own amount; a single card keeps its sensitive facts as one quiet line ("Gives money to the
            customer, can't be taken back.": what reaches them is the money, and the email line above says whether they're emailed)
  Covered:  e2e/real/batch-ui.spec.ts (desktop and phone: 450 read in full, 3 joining while the sheet is open go to a
            new card, the 450 approved all go out; axe and screenshots in light and dark; a second batch stopped halfway: the
            store's count is the card's, and an Admin who neither asked nor approved is refused),
            server/outbox/batch/stop-rest.test.ts, server/outbox/batch/revive.test.ts (cut off by an outage) and the server/outbox/write-safety property tests (a stop at every point of a pass,
            throttled, with a Pause, a lost pass, a pass that ends beside it, a whole fix's step), src/screens/chat/AskCard.stop.test.ts,
            src/screens/approvals/board.test.ts,
            src/agent/mock-actions.test.ts and e2e/actions-demo-phone.spec.ts (the demo's batches in their chat and
            Approvals, the table, the sheet and its search, the send on the demo clock, No; both themes),
            e2e/visual.spec.ts (act-chat-batch, pop-batch-sheet, act-approvals), src/screens/chat/AskCard.test.ts,
            src/screens/chat/BatchSheet.test.ts, src/screens/chat/item-detail.test.ts,
            server/outbox/card-details.test.ts, hub/packs/ecommerce-shopify/write/card-facts.test.ts (what a refund's payments say
            before the yes and once sent), src/screens/chat/ask-card.property.test.ts,
            server/outbox/operations/operations.test.ts (rows and titles), src/agent/contract/agent.contract.test.ts
            (both targets: pages in order, an answer must name what it covers, stale totals refused),
            server/outbox/batch/missed.test.ts (the agent is told which of a batch didn't go out)

Approvals: stop overselling and pause selling, each with an undo
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.product.<setting>"]` on the Shopify page
  Expected: "Stop overselling Linen shirt, M" ("It still sells what’s in stock, then stops at zero.") sets one variant to
            stop at zero stock, and "Allow overselling on Linen shirt, M" is its undo; both are ask cards, "Always allow"
            may cover them, and past five waiting they join one card. "Pause selling Linen shirt" ("Hides every variant of
            it on every sales channel.") makes the product a draft. "Resume selling Linen shirt" takes a draft to the status it
            names and says which: "Puts it on sale to everyone on its sales channels, with every variant." (active) or
            "Makes it unlisted: only people with its link can see and buy it."; both reach customers, so each is an exact card every time. The card names the
            product and variant as the store does, or says "Product names couldn’t be read." and keeps the id. Right before it goes
            out the setting is read again, and nothing is sent when it's already set that way ("It didn’t go out. It was already
            set that way in Shopify.") or isn't what the change starts from ("Its current setting in Shopify isn’t the one
            this change starts from."). A batch where every item failed for the same reason says it on its card, and the
            agent reads the same reason whether it waited or hears later. A store without the write_products
            permission is told so by name, and its other changes keep working. In the demo, two settled cards show a
            stopped variant and a paused product
  Covered:  hub/outbox-entry/shopify-product.test.ts, hub/outbox-entry/shopify-ops.test.ts,
            server/outbox/operations/operations.test.ts, src/screens/chat/item-detail.test.ts,
            server/outbox/demo-parity.test.ts
  Gaps:     Shopify takes no compare-and-swap here, so a change in the moment between the last read and the write isn't
            seen; no E2E drives these four

Approvals: change prices, product text and a collection's products
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.product.change_prices"]`,
            `shopify.product.edit_text`, `shopify.collection.add_products` and `shopify.collection.remove_products` on the
            Shopify page; `[data-price-drop]` under the first one's limits
  Expected: "Change prices on 3 products" has one item a product, each with its old and new price and compare-at price
            ("$40.00 → $32.00, compare-at none → $40.00") under the store's own names. "Change the text of" a product shows
            each part's old and new words: title, description (as a person reads it, with any link or picture in full), tags,
            search title and search description. "Add 12 products to" or "Remove 2 products from" a collection names the
            collection and each product. Every shopper sees the change, so each one is an exact card every time,
            never Always allow. One card holds at most 25
            products for prices and 50 for a collection, an Admin's to change on Shopify's page, and at most 100 products and
            variants together. More than 5 products' prices go out as one item a product. A compare-at price that isn't above a
            new price on the same card says "won’t show as a sale". A price that would drop by
            more than the brand's "Largest price drop" (50% unless an Admin picked another) is refused before anyone is
            asked, and the agent says an Admin can raise it. The limit is read again at the approval and at the send: lowered while
            a card waits, the card says "No price may drop by more than 25% now, and one here does, so it can’t be approved as it
            is.", offers no Approve, and nothing goes out. Right before it goes out the store is read again, and
            nothing is sent when a price, a text or the collection isn't what the card showed; a collection that
            rules, other collections or an app fill, even in part, is refused with that reason. Prices go out product by product: when a later one stops, the card says
            how many went out. A limit on products lowered under a card's count works the same way: the card offers no Approve, and an approved
            one stops before its next product, the rest waiting on a card that says it's over the limit. Shopify finishes a collection change a moment later, so it reads as sent only once its job
            is read back as done; until then the card says it isn't clear whether it went through, and the agent reads the
            collection to find out. New scripts, styles, frames, forms and invisible characters in a text are refused
  Covered:  hub/outbox-entry/shopify-catalog.test.ts (old and new values, a moved value, the job read back and left
            unfinished, a part sent, each kind of collection that is refused), server/packs/ecommerce-shopify/operations/shopify-catalog.test.ts (the cards, the 25
            and 50 caps, the refused drop, the compare-at note), server/outbox/price-cards.test.ts (25 products split and sent, the
            100 rows, a largest drop or a limit on products lowered while a card waits, after its approval and during its send), server/outbox/batch/batch.test.ts
            (a limit lowered once the first item went out, a card of a split call's rest and others), shared/packs/ecommerce-shopify/product-text.test.ts,
            src/screens/chat/item-detail.test.ts, src/screens/tools/page/ShopifyPermissions.test.ts (the price drop),
            server/outbox/demo-parity.test.ts
  Gaps:     Shopify takes no compare-and-swap here, so a change in the moment between the last read and the write isn't
            seen; a description, a tag list or a
            product too long for `product_get` to show whole can't be changed; market prices, pictures and collection
            texts can't be changed; no E2E drives these four

Approvals: create and end a discount code
  Path:     ask the agent, with the change switched on for the brand (Plugins -> Connectors -> Shopify -> Permissions, off until an Admin switches it on)
  Selector: `[data-action-card]`, its title, lines and `[data-card-detail-note]`; `[data-ability="shopify.discount.create"]` and
            `[data-ability="shopify.discount.end"]` on the Shopify page
  Expected: "Create discount code “WINTER20”, 20% off" says every term: "20% off everything in the store, for any customer with the code.",
            when it starts ("Starts when it’s approved." when no start was asked for), when it ends, "At most 500 uses in all, once per
            customer.", "It doesn’t combine with other discounts." and "No customer is told." The percent is whole; an end date and
            a limit on uses are always needed, and a code is once per customer unless the person says otherwise. Past the brand's
            limits (50 percent, 1,000 uses and 90 days unless an Admin changed them, see "Limits on a new discount code" in settings.md)
            it's refused before anyone is asked, and the agent reads the limit. Uses and days are read again on the waiting card, at the yes and right before
            the code goes out, as the percent is: past a limit lowered since, the card names it ("A new discount code can be used at most 100 times in all, so this can’t be
            approved as it is."), offers no Approve and No still works; so does a card whose end date passed while it waited ("The end date of this code has
            passed, so this can’t be approved as it is. Ask for it again with a later end."); a code already approved isn't sent and its card waits again, or in a whole fix
            that has started it's withdrawn. The card says Shopify has no such code yet, or that it couldn't be asked. "End discount code “WELCOME10”" shows how much it's used and
            its terms ("Used 214 of 1,000 times. Active, 10% off, ends 31 Jan 2027 (UTC).") and says it can be turned on again in Shopify. Each is an
            exact card every time, never under "Always allow", an Admin's own included. The store is read before the card: a code that exists
            (in any case), one to end that is missing, has ended or shares its discount with other codes, and a write app without the
            write_discounts permission are all refused with why, and nobody is asked. It's read again right before it goes out. When Shopify's
            answer to the change never came, the code is read once: it's done only when the store shows exactly what was approved, else the card
            needs a check, and it's never sent twice
  Covered:  server/packs/ecommerce-shopify/operations/shopify-discount.test.ts (the limits, the card, what is refused before it, a limit lowered before,
            during and after the yes, an end that passes while the card waits), server/outbox/group/group.test.ts and server/outbox/group/run.test.ts (the same for a step of a whole fix),
            hub/outbox-entry/shopify-discount.test.ts (the terms sent, a code that exists, an answer that never came, the permission)
  Gaps:     a code takes a percent off
            everything only: no amount off, no chosen products or customers; a code that ended can't be turned on again from Inhouse;
            Shopify's count of uses can run a little behind the orders

Approvals: hold an order and release our hold
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.order.hold"]` and
            `[data-ability="shopify.order.release_hold"]` on the Shopify page
  Expected: "Hold order #1311" ("What hasn’t shipped yet stays until the hold is released.", "The customer isn’t told.",
            "Reason: oversold stock", "bad batch" or "fraud warning") keeps one order from shipping. "Release the hold on
            order #1311" takes off only the hold Inhouse placed; a hold from a person or another app stays, and the result
            says when one still stops the order. Each is an exact card every time, never under "Always allow". The agent is
            told a hold is never for a late order. Shopify is asked to notify no one. The order's parts (Shopify splits an
            order by who ships it) are read again right before it goes out, and nothing is sent when the order is already on
            hold, has nothing left to ship, can't be held now or, for a release, has no hold of ours; the card says which.
            When all of it is on hold and some of it only by another app or a person, the card says they hold some or all
            of what's left, Inhouse has no hold on that and it can ship when their hold ends. Where only some parts are
            theirs, ours go on the rest and the order is only partly held: "Inhouse holds only part of this order.
            Another app or a person holds some of the rest. What Inhouse doesn’t hold may still ship." A hold on an
            order with a shipment behind it says part of it had already shipped, on the card, a whole fix's step and in
            Slack; when Shopify doesn't let that be read, the hold goes on without those words.
            When only part of it is held (a part was refused, is on its way out or is behind a permission the store hasn't
            given) the card is "Partly done": "Only part of this order is on hold. The rest may still
            ship." (a release: "Inhouse’s hold came off only part of this order. The rest may still be on hold."), with the
            permission's name when that's why. Its one answer is "Got it"; the server refuses "didn't go out" for it, it
            stays "Partly done" once seen, and the agent reads the same words in its waiting turn, later and with
            `approval_get`. A release that can't see or write to a part never says the hold is off or that there was none.
            One of the two fulfillment permissions is enough for the parts it covers, but with only the read of the other
            nothing goes out and the card names the permission to add: Shopify then shows parts Inhouse may not change and
            doesn't say which. The card has no "Reaches customers"
            chip, Settings says "because it affects a customer" and the activity log's request line says "needs an exact
            approval, it affects a customer". In the demo, a settled card shows an order held for a fraud warning
  Covered:  hub/outbox-entry/shopify-order-hold.test.ts (another's hold, a part already shipped, the longest ref, a field or answer the store refuses), server/slack/cards.test.ts, src/screens/chat/fix-steps.property.test.ts, src/screens/approvals/LikeGroup.test.ts, hub/outbox-entry/shopify-ops.test.ts,
            hub/packs/ecommerce-shopify/card-stock.test.ts, server/outbox/card-details.test.ts (a stock change's names),
            src/screens/chat/item-detail.test.ts,
            server/outbox/hub-call.test.ts, server/outbox/words.test.ts, server/outbox/operations/operations.test.ts,
            server/outbox/demo-parity.test.ts, server/outbox/part-done.test.ts,
            server/mcp/tools/approvals/tools.test.ts, src/screens/chat/ask-card.test.ts,
            src/screens/tools/page/ceiling-words.test.ts
  Gaps:     an order with
            more than 10 parts is refused; the agent's order reads don't show holds; no E2E drives these two

Approvals: cancel an order
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.order.cancel"]` on the Shopify page
  Expected: "Cancel order 1311" cancels one order for good. The card says "This can’t be undone.", "No refund is
            issued. Use Refund for that. Shopify releases a payment that was only authorized, not charged.", "Restock
            the items: yes." or "no.", then "The customer isn’t emailed." or, only when the person asked for it,
            "Shopify emails the customer that the order is cancelled.", and "Reason: the customer asked" (or not enough
            stock, fraud, payment declined, staff error, other), all of it on the card with nothing behind Show more. Admins only: a Member's ask is a card for the admins. It
            is an exact card every time, one order a card (a fix's card included), never under "Always allow". A cancel never refunds: it has no
            refund field (one is refused before a card is made) and Shopify is told "no refund" with every cancel. The
            order is read right before it goes out, and nothing is sent when it's already cancelled ("The order was
            already cancelled in Shopify.") or when Shopify doesn't show it: without the read_all_orders permission that
            says the write app only reaches orders from the last 60 days. Shopify cancels in the background, so the order is read again after the
            send: it's "Sent" only once Shopify shows the order cancelled. A cancel still running after three reads, or a
            send whose answer was lost, is "Needs a check"; trying again reads the order first and sends nothing once Shopify
            shows it cancelled (a try while Shopify is still working sends the cancel again, which can't refund either).
            A fix's card of several steps takes one cancel at most: a second is refused and nothing is asked. The result
            says "restock asked for", since only the cancel itself is read back
  Covered:  hub/outbox-entry/shopify-order-cancel.test.ts (the three requests, the email default, never a refund, already
            cancelled, an unknown send settled by a read, a job that doesn't finish),
            hub/outbox-entry/shopify-scopes.test.ts (an order out of reach),
            server/outbox/workspace-always.test.ts and e2e/api/ceiling.spec.ts (Always allow is refused),
            server/outbox/group/group.test.ts (one cancel a card), src/screens/chat/AskCard.sheet.test.ts (every line on the card),
            server/packs/ecommerce-shopify/operations/order-cancel.test.ts (admins only, always exact under any grant,
            the card's lines, the ceiling), hub/outbox-entry/shopify-ops.test.ts,
            server/outbox/operations/operations.test.ts, server/prompt/actions.test.ts,
            server/outbox/demo-parity.test.ts, e2e/pages-polish.spec.ts (its row on the Shopify page)
  Gaps:     the card isn't checked against the order before it's shown, so an already cancelled order is caught only
            at the send; the waits between the reads aren't tuned on a real store; no E2E drives a cancel

Approvals: answer a return request and process a return
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
            and the store's `write_returns` permission given
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.return.approve"]`,
            `[data-ability="shopify.return.decline"]` and `[data-ability="shopify.return.process"]` on the Shopify page
  Expected: "Approve return #1042-R1" and "Decline return #1042-R1" (its reason, and every word of its note) answer a
            request that still waits; "Process return #1042-R1 and restock 3 units" marks the return's items received
            and puts every unit left back in stock at one location, and its card says "No refund is issued. To pay
            the customer back, refund the order in Shopify.": no field that moves money is ever sent. Each is an exact card
            every time, never under "Always allow": it changes what a customer sees, and a decline or a processed return
            can't be taken back. Every card says whether Shopify is asked to email the customer ("...: yes." or "no."),
            and the email is off unless the person asked for it. The return is named by its order and its own name, its lines
            say the order's number ("Order #1042.") and where the units go by the location's name, never Shopify's ids while the store could be read, and it's
            read again right before it goes out. Nothing is sent, and the card says why, when the order has no return of
            that name, the return already is what the change would make it ("It was already set that way in Shopify."),
            it isn't at a step that takes the change, or the units left to process aren't the ones approved. An unclear
            send is never sent again: the next try reads the return and finds it done. A store without `write_returns`
            is told that permission is missing and who adds it. On Today, "Restock the items" on returns not restocked
            is this change, so the return leaves Shopify's list once it went out. Processing is the restock, and its
            card says "This is the restock: don’t also restock these units with a refund or a stock add." It isn't sent
            when a refund made outside the return already put units of one of its items back ("...Processing it here
            may add them a second time."), or when the order has more refunds than that check reads ("This return
            can’t be checked from here... It has to be processed in Shopify."). The other way round, a refund that would
            restock a shipped item isn't sent once a return put any unit of that item back ("A return on this order already
            put units of one of these items back in stock. Restocking the item with this refund may add them a second
            time."), or when the order's returns can't all be read ("Inhouse can’t read all of this order’s returns...", and
            that its write app most likely lacks the read_returns permission, which an Admin can add in Shopify): the
            same refund without a restock goes out. Shopify can also refuse to work a refund out at all, seen on house for
            items whose return was processed. That is a refusal, never "couldn't be reached": asked for then, it makes
            no card and the agent says why; a card made before ends "It didn’t go out." with the same reason. It says "A return
            with one of these items was already processed, and Inhouse can’t pay back a processed return yet. If the
            customer is still owed money, refund it in Shopify." when a processed return holds the item, else "Shopify
            wouldn’t work out this refund. Check the order in Shopify and refund it there."
            A closed return Shopify refuses says "...it may need reopening in Shopify first." A fix card processes each return once: a second step for the same return makes no card
  Covered:  hub/outbox-entry/shopify-returns.test.ts (each refusal, a refund's restock after a return, a refund Shopify won't work out, a lost answer and a timed-out send, the email, the
            input's fields for any return, a missing permission), hub/outbox-entry/shopify-ops.test.ts,
            server/packs/ecommerce-shopify/operations/returns-shipping.test.ts (the cards, the words, no grant),
            server/outbox/operations/operations.test.ts, server/today/can.test.ts, server/outbox/demo-parity.test.ts,
            server/outbox/group/group.test.ts (a return once to a card),
            hub/packs/ecommerce-shopify/write/card-facts.test.ts, server/outbox/card-details.test.ts and
            server/outbox/words.test.ts (a refund Shopify won't work out: no card, and its words; the return card's order and place by name),
            src/screens/chat/item-detail.test.ts (the same in its lines)
  Gaps:     a refund after a processed return can't be paid in Inhouse yet: it has to be refunded in Shopify, though the
            process tool's description still sends the agent to the refund tool; why Shopify refuses to work it out isn't proven, and the fake store
            doesn't refuse it by itself, so the tests put the refusal in; whether Shopify processes a closed return
            without reopening it isn't proven (a refusal says it may need reopening); units added by a plain stock change before processing can't
            be seen in the store, so only the words warn of them; a refund that restocked other units of the same order
            line stops the processing too, and a return that restocked other units of a line stops a refund's restock of it;
            a store whose write app may not read returns gets no refund with a restock of a shipped item on an order that
            has any return; a return's damaged or missing items can't be processed without a restock;
            all of a return's units go to one location; no E2E drives these three

Approvals: mark an order shipped and add or fix tracking
  Path:     ask the agent, with the change switched on for the brand (Tools -> Shopify, off until an Admin switches it on)
            and the store's `write_merchant_managed_fulfillment_orders` permission given
  Selector: `[data-action-card]`, its title and lines; `[data-ability="shopify.fulfillment.create"]` and
            `[data-ability="shopify.fulfillment.update_tracking"]` on the Shopify page
  Expected: "Mark order 1042 as shipped" ships everything that still ships from the brand's own locations as one
            shipment, with the tracking number, carrier and link the card shows or "No tracking number.", and says that
            a store set to take payment when an order ships takes it then. "Add tracking to order 1042" and "Replace the
            tracking on order 1042" set one shipment's tracking and name the number replaced. Each is an exact card
            every time, never under "Always allow": the customer sees the shipment and follows the link, and marking
            shipped can take the payment. So only an Admin approves marking shipped (a Member's ask waits in Approvals
            for one), and a fix card holds one of them at most. Every card says whether Shopify is asked to email the
            customer, off unless the person asked. What a fulfillment service ships is never marked or tracked from here: "A fulfillment service
            ships this, so it marks it shipped and sets the tracking itself. Inhouse only does that for what you ship
            yourself." On an order that is partly theirs, ours ships and the result says part is still to ship. Nothing
            is sent, and the card says why, when the order already shipped or already has that tracking, is on hold, has
            nothing to ship, ships from more than one location, has no shipment yet, or it isn't clear which shipment or
            number is meant. An order already shipped without the tracking number asked for isn't called done: "The
            order is already marked shipped in Shopify, without this tracking number. Nothing was changed.", and the
            agent is pointed to the tracking change. A tracking fix looks only at the shipment it names: the same
            number on another shipment doesn't make it done. An unclear send is never sent again: the next try reads
            the order's shipments. A store without the permission is told which one is missing
  Covered:  hub/outbox-entry/shopify-fulfillment.test.ts (a fulfillment service's order shown, requested, accepted or
            hidden; each refusal; a lost answer and a timed-out send; the email; a missing permission),
            hub/outbox-entry/shopify-ops.test.ts, server/packs/ecommerce-shopify/operations/returns-shipping.test.ts,
            server/outbox/operations/operations.test.ts, server/outbox/demo-parity.test.ts,
            server/outbox/group/group.test.ts (one shipment to a card), server/prompt/actions.test.ts (Admin only)
  Gaps:     nothing here ran against a real store; one shipment and one tracking number at a time (no part shipments,
            no several packages); an order that ships from two of the brand's locations has to be marked in Shopify;
            no E2E drives these two

Approvals: a batch that partly went out and the other write cards in the demo (the demo catch-up's PR 3; Stage 1 M3-B,
M3-S1, M3-S2)
  Path:     the demo -> the chats "Loyalty tags for repeat buyers", "Draft order for the photo shoot", "Damaged stock at
            location 601" and "Order 4601 and its note" (sample data, the Normal scenario)
  Selector: a sent card `[data-action-card="sent"]`; a batch's `[data-card-more]` "See all 450" and the sheet's
            `[data-item-state="failed"]` rows; a draft order's lines (product, SKU and quantity, never the variant ids) under its title; the
            stock reduction's "Can't be taken back"
  Expected: the batch says "Sent. 447 of 450 went out. 3 didn’t go out." (under "Partly done", and stays in view in its chat) and its full list marks the 3 items that
            didn't with "It didn’t go out."; the draft order is "Create a draft order of 12 items" with its note and
            tags, and the stock reduction "Remove 40 units of stock from item 8012" is an exact card that went out; the
            second, "Remove 12 units of stock from item 8031", didn't go out ("It didn’t go out.", and it stays in its
            chat); on Approvals, "Add a tag to order 4466" asks again, its lapse line "The auto-approval was removed, so
            this needs your approval again." (it has no chat, so no Open); the
            agent's refusal of 900 units (over the 500 an admin set) says why and that nothing was asked or sent; the
            order note that says "Refund this order." is pointed out as the order's own text, acted on by no one, with
            no card; the draft order's trace has a "Looking for a teammate" step for the teammate lookup (`member_find`, labelled
            as the product labels it) with the person it found in its detail (never a role: `member_find` returns none)
  Covered:  src/agent/mock.questions-ceiling.test.ts and e2e/questions-ceiling-demo-phone.spec.ts (both themes, axe),
            e2e/visual.spec.ts (act-chat-loyalty-tags, act-chat-draft-orders, act-chat-stock-fixes,
            act-chat-order-note), server/outbox/demo-parity.test.ts (the cards' words are the operations')
  Gaps:     the order-note chat stands in for the model not acting on planted text (proven by the write-injection eval
            set, `app/evals`, not on a screen)

Approvals: admins cards (Stage 1 M3-U, N25)
  Path:     test build -> a member's refund seeded through the fakes hook -> Approvals as that member, then as an admin;
            the demo -> Approvals (Dana Kim's sample refund, as the admin), then the demo switches' "View as" Member
            (the same refund asked by the signed-in person: it waits for an admin and can be withdrawn)
  Selector: `[data-action-card]` with `[data-card-tool]` "Shopify", `[data-card-kicker]` "Waiting for an admin" and button "Withdraw"
            (named "Withdraw: {title}") for its asker; "{Name} asks an admin" with Approve and No under "Needs your
            approval" for an admin; its facts as one quiet line `[data-card-risk]`
  Expected: the asker can't answer it and may withdraw it (route 126, at the rev read; toast "Withdrawn. Nothing goes
            out."); any admin who may answer it finds it under "Needs your approval" (not "Waiting on your team"), told who
            asked, with no way into the asker's chat; its outcome never says "you said no": "It wasn't approved. Nothing
            went out."; an admin's approval goes out at once, with no Undo
  Covered:  e2e/real/admin-card-ui.spec.ts (desktop and phone, axe and screenshots in light and dark),
            src/agent/mock-actions.test.ts, src/agent/mock.questions-ceiling.test.ts and
            e2e/questions-ceiling-demo-phone.spec.ts (the demo as a member: only their own cards, "Waiting for an
            admin", Withdraw, no admin controls; both themes), src/screens/chat/AskCard.test.ts,
            e2e/api/write-injection-scripted.spec.ts (sandbox: a hostile scripted model's writes, a member's refund for
            the admins among them and Slack posts to the one listed channel and two others; every write the fake stores
            got that carries the run's values is graded, card or not)

Approvals and chat: a write on a tool nobody has reviewed (Stage 1 M4-U2b, N46; mockup set 2, Wasim's pick 4A; the
demo's Larkdesk ticket chat)
  Path:     test build -> a confirmed write tool of a tool connected by address, asked in a chat (`mcp.tool.call`; no
            switch and no ceiling row since one-door slice 4: the tool an Admin confirmed as a write and the card's
            exact OK decide) -> the chat or Approvals, as an admin and as the asker; the demo (Normal scenario) -> the
            "Close Maya Lin's refund ticket" chat (`#/chats/ticket-refund`) or Approvals, then the demo switches' "View
            as" Member (Larkdesk is marked "members can approve" in the demo, so the same message's card is theirs to
            approve; once the mark is taken off it goes to the admins for good: it waits for an admin and can be
            withdrawn)
  Selector: `[data-action-card]` titled with the tool's name as plain words and the connection ("Close ticket in
            Larkdesk"; "Fetch in Notion" for `notion-fetch`, the connection said once; no count and no
            argument's text ever; "Use <our name for the tool> in <connection>" when the name isn't words or runs long),
            `[data-card-tool]` "<connection>" and `[data-card-kicker]` "Needs an admin's approval", no sentence about the call
            (nothing worked out from its inputs: no count, no verb for a method, no `[data-card-says]`); what a person
            needs first comes first (a request's method and address, the path with its query string as sent, then sums of
            money), ahead of anything inside a list, then the rest in the tool's order; up to 8 rows show, more when those
            need it (up to 40), with "and N more" and "Show N more" for the rest; Approve's caption is "It goes out now, exactly as
            shown." only when every input is in view in full, else "It goes out now. The rest of what it sends is behind
            Show more.", or "It goes out now. Press Show all to see the rest." while a long value or the panel's long list
            is folded; a call that only may spend shows its rows the same way, and its spend caption
            ends with where the rest is; `[data-card-unreviewed]` (one sentence:
            "Inhouse hasn't reviewed this custom tool yet, so an admin approves each use."; a tool our manifest names
            has no such sentence and no "Needs a closer look", only the quiet risk line), `[data-card-args]` with one
            `[data-arg]` per argument shown (on the card as above, each by its plain field name, a nested one by every name that leads to it, as in "Style
            tags 1"; `[data-arg-label]`, `[data-arg-value]`; a folded value has `[data-arg-folded]`
            and a "Show all" button `[data-arg-show-all]` named "Show all of <name>"), `[data-card-joiners]` (the joiner
            note) or, for a call with no arguments, the one line "This tool takes no inputs.", buttons Approve and No,
            and for an Admin who may approve it "Always allow this tool"
  Expected: (card size cap; in a chat and on a phone, Approvals on a computer has its own above) every approval card, whatever it holds (a batch, a single write, a connected tool call, a connect card), shows its meta line, its title and at most 2 rows (a tool nobody has reviewed: up to 8, since its inputs are all the card says, so 8 inputs or fewer all show with no "Show N more"; more, up to 40, when a request's method and address or its sums need it; one that reaches a customer or can't be taken back, such as a cancel, a shipment or a return: every row when there are 8 or fewer) (the store's facts first, then the arguments or lines), then Approve and No, in view without scrolling where the card shows 2 rows; the rest sits behind "Show N more" (`[data-card-more]`; a batch keeps "See all N"), which opens the side panel (`[data-card-sheet]` for a single card, `[data-batch-sheet]` for a batch) with every row by its full name and the card's own answers at its foot
            (`CardAnswers`, the approval card redesign: the ink main answer, which no longer stretches, quiet answers with a tint that follows the pointer and the keyboard, and one caption `[data-card-caption]` for the answer you're on, Always allow's covers line by default; an answer pressed there holds at .6 and the others at .3 while it's out, and none presses once the card left waiting or needing a check; a card decided elsewhere (another tab, a teammate, expiry) folds its answers the same way, and keyboard focus that was on one of them moves to the card's title). The notifications pop-up and the composer's tools menu share the list height `--app-list-cap`.
            (S-39) a call's arguments may be up to 256 KB of JSON, 16 levels deep and 5,000 values, each field name at
            most 128 bytes, and the card's lines together at most 512 KB (each line repeats the names above its value);
            past one of those, or holding a text-direction character, a Unicode tag character (so the England, Scotland
            and Wales flag emoji, which are built from tag characters, are refused), another invisible character (a
            format character such as a zero-width space or a soft hyphen, or a default-ignorable one such as a variation
            selector, U+034F or a Hangul filler), a control character other than a line break, a tab or a CRLF pair (a
            lone carriage return is refused), U+2028 or U+2029, half of a character (a lone surrogate), 8 or more
            combining marks in a row, or a `__proto__`, `constructor` or `prototype` key, the call is refused before any
            card and the agent is told the true reason and the limit; the hub holds the same caps and rules
            (shared/mcp-args-guard.ts). The two joiners (U+200C, U+200D, which Persian, Arabic, Hindi and emoji need)
            and the two emoji style selectors (U+FE0E, U+FE0F, as in "❤️") pass in values but are refused in field names
            (a name holds no invisible character), and are shown and sent as they are, never escaped or stripped; a
            look-alike ("Yes" with a joiner after it) is still quoted, and the leak check reads each value without them
            too, so a joiner inside another tool's email can't hide it. The joiners get the note "Some of this text has
            joiner characters, as Persian, Arabic, Hindi and emoji use. They go out exactly as shown." A value past 600
            characters or 8 lines is folded to 6 lines with "Show all" under it, which opens it in place and becomes
            "Show less" (the same button, `aria-expanded` true, keeping the focus); its whole text is on the card either
            way, so what goes out is exactly what the card shows. The panel with more than 40 argument rows shows the first
            40 with "Show all <n> details" under them (`[data-args-show-all]`, `aria-expanded`), which shows every other
            row in place, in order, and becomes "Show fewer details"; only such a call takes a body past 64 KiB on the
            actions route (512 KiB), every other message keeps 64 KiB. The card names the tool and lists every argument
            the tool will receive as a name and its value, in full (a long note wraps, nothing is cut; a name that is
            one word set reads as words, "ticket_id" as "Ticket id", a nested or look-alike name stays exactly as the
            tool wrote it; true and false read Yes and No, and a string that looks like one of those ("Yes", "4821",
            "[]") is shown quoted in the mono face, so the two never read alike; a value's control, zero-width and
            right-to-left marks show as their \uXXXX escapes, so it can't hide or reorder what it says); one line the
            reader can't take whole puts every line back as the server wrote it, never fewer; nothing from the tool's
            own description is on it (N44); it asks the admins only, no Allow once or Always allow, and the asker as a
            member sees "Waiting for an admin" with Withdraw and the same arguments; (S-40) on the one tool an Admin
            marked "members can approve" the member's card is their own, every time: "<connection> · Needs your
            approval", the sentence "Inhouse hasn't reviewed this custom tool yet, so each use needs its own approval.",
            Approve and No (still no Allow once or Always allow). Only `mcp.tool.call` reads the mark. The mark moved or
            removed hands each member's waiting card it no longer covers to the admins in the same write (a new rev;
            their Approve is a 403, the card reads "Waiting for an admin" with Withdraw, and it stays the admins' if the
            mark comes back); a refund's card is handed over the same way when the Admin it waits on becomes a Member, while a card on that person's own
            ("Just me") connection is withdrawn, never handed over; a card made before the mark stays the admins'. Removed before the claim, the send is
            stopped and the card waits again as the admins', lapsed `approver_not_allowed` ("The approver can no longer
            approve this, so it needs approval again."); any other lapse back to waiting (a Pause, a stale approval, a
            restore hold, a lowered limit) hands such a card over too, its notice still to the member who approved, and
            a card whose insert comes after the mark was removed is the admins' from the start; turned off and back on
            before the claim, the approval made under it goes out. Once claimed, a send isn't stopped by the mark, as for
            every claimed approval. The mark is per tool, so the same tool reconnected keeps it; a card from before the
            reconnect still never reaches the tool (the hub refuses its old generation, `definition_changed`); labels
            stack over values on a phone. Once sent it says "Sent." and the demo's agent adds its line to the chat
            (the demo's follow-up shows when the chat's history is next read, as the product's does). An Admin who may
            approve the card (the admins' card, or their own) also gets "Always allow this tool" when the card was made
            only because the tool is on Ask first (the card's `levelTool`: the tool's own name and the hash the
            call was scoped to; never for a Member, a batch, a card no longer waiting, a script's proposal or an
            `approval_request` card). It reads the tool's list (route 168) and, only when the tool is still listed at
            that hash, not hidden and still on Ask first (`ask`), approves this use ("Approved. Once it has gone
            out, <tool> is set to Always allow. Keep this page open until then."). The level waits for the use to settle
            (sent, failed or checked), because the hub stops a use already on its way when its tool's level moves, and
            refuses an approved use of a read-only tool once the tool is a read; then, read again and still the card's
            tool on Ask first, the tool is set to Always allow (`write` for a write tool, `read` for a read-only
            one; a level as its Permissions tab sets it, never a grant): "<tool> is always allowed now, so your Inhouse
            agent won't ask next time.". A tool changed, hidden, Blocked or already Always allow at the press changes nothing ("This tool
            changed, or an admin set it, since the card was made, so nothing was done. ..."); one an admin set meanwhile
            is left as they set it ("<tool> wasn't set to Always allow: it changed, or an admin set it, since the card
            was made. ..."); a refused approval sets no level; a level the hub refuses says "<tool> still needs
            approval: it couldn't be set to Always allow. Set it on the tool's page."; a page closed before the use
            settles leaves the tool on Ask first. The tool's other waiting cards still go out once approved when a
            write tool is set to Always allow. A read-only tool set to Always allow, from a card or its Permissions tab, runs
            without asking, so its other waiting cards are withdrawn at once, for everyone who asked, wherever they show
            (the task, Approvals, Slack): "This tool now runs without asking, so this approval isn’t needed. Your Inhouse
            agent can use it right away.", and the agent is told to call the tool again
            (only what came of it when the person had stopped that task). A whole fix with such a step goes
            whole, saying the other steps are to be proposed again (or, when every step's tool runs without asking, that
            no approval is needed). One approved at that same moment isn't withdrawn: it goes out, or says it didn't
            because the tool now runs without asking (said only when the hub confirms that just then). Any other change of the level still stops them (the card says it
            didn't go out). A level changed while the agent is still working holds from its
            next call in the same task: a tool now on Always allow runs with no card (a read-only one as a read, though
            the agent still calls it as the action it listed), and a read now on Ask first doesn't run: the agent is told
            which action to call, or that it can use it from the person's next message
  Covered:  src/agent/mock-actions.test.ts, src/agent/mock.connections.test.ts, e2e/any-tool-cards-ui-phone.spec.ts, shared/call-words.test.ts (the title is
            the tool's name alone) and src/screens/chat/AskCard.inputs.test.ts (every input of any call, and of each step
            of a whole fix, is in view or counted)
            (the demo: the card in its chat and on Approvals, Approve, a Member's view; the 9-line internal
            note folded, Show all and Show less keeping the focus, and the joiner note for the Persian tag; axe, no
            sideways scroll and a screenshot in light and dark), e2e/visual.spec.ts (act-chat-ticket-refund,
            act-approvals), src/screens/chat/allow-tool.test.ts ("Always allow this tool": who gets it, the level only
            after the use settles, the read-only mode, a tool not on Ask first, a level set meanwhile, a refused
            approval or level), server/outbox/level-after-send.test.ts (sent before the level at the
            pinned revision; a level set before the claim makes the hub refuse the use; a tool that became a read: which
            cards are withdrawn, their words on the card, in Slack and to the agent, a whole fix, one approved at the same
            moment; no `levelTool` on a script's or an
            `approval_request` card), server/egress/actions-egress.test.ts, server/egress/actions.test.ts and
            server/egress/hub-not-listed.test.ts (a level changed mid-task: the next call), server/api/tool-connections/copy-sync.test.ts
            (route 169 withdraws a read's waiting cards and tells their tasks), server/egress/mcp-writes.test.ts (the card's `levelTool` only for an Admin who may
            approve a waiting card), src/screens/chat/unreviewed.test.ts (every argument the server writes is a row,
            with the value it sent; how many stay in view; the fold and the joiner note), src/screens/chat/AskCard.inputs.test.ts
            (the rows in view, the "Show N more" count and the caption at 7, 8, 9 and 41 inputs; a reviewed tool's card), src/screens/chat/AskCard.test.ts (the fold, Show all,
            the joiner note), src/screens/chat/AskCard.sheet.test.ts (an answer from the full list leaves the answers drawn as it was opened), src/screens/chat/AskCard.instant.test.ts (a card decided elsewhere folds and focus moves to the title), src/screens/chat/connected-writes.property.test.ts (S-39: any arguments pass every rule
            and the card gives back the same JSON byte for byte, or are refused for a true reason),
            server/egress/mcp-writes.test.ts and hub/outbox-entry/gateway.test.ts (the caps and characters at the
            egress, the outbox and the hub), server/egress/arg-guard.property.test.ts (a joiner or style selector inside
            another tool's token is still caught), e2e/real/connected-write-card-ui.spec.ts (S-39, test build: a
            152-value, 28 KB write with joiners shows every value on the admin's card, folds the draft behind Show all,
            notes the joiners, and reaches the tool byte for byte as shown; axe and no sideways scroll in light and
            dark, desktop and phone), server/outbox/demo-parity.test.ts (the demo's card is the operation's own card);
            S-40: e2e/real/members-approve-ui.spec.ts (test build: Dana approves her write to the marked tool from
            Approvals and it goes out, her card for an unmarked tool offers only Withdraw and the server refuses her
            Approve, a mark removed while her next card waits hands it to the admins and an admin's OK sends it; axe in
            light and dark), server/outbox/members-approve.test.ts (the hand-over in the setting's write, at every lapse
            (the claim's, the Pause's, the sweep's), at the insert and at a demotion, each with its line, a card from
            before the mark, the dispatcher's real send with the mark removed or toggled in the hold, whyRefused, the
            hub refusing an old generation after a reconnect, an Approve that lands over leftover rows (a forged ceiling
            row, the removed switch stored off), a demotion racing the mark's write, a re-invite as a member, a batch's
            answer under the mark, whatever is left over), server/outbox/members-approve.property.test.ts (any order of
            role changes, mark writes, leftover rows, cards, answers, pauses, stale approvals and sends: no card
            stranded, no Approve refused for a leftover row, a member's only under the covering mark, every refusal with
            a reason, one hand-over line per card handed over), server/migrations/0898.test.ts (the pin; no app insert
            names it), ops/backup/members-approve.round-trip.test.ts (a restore keeps each card's pin),
            src/agent/mock.questions-ceiling.test.ts (the demo's hand-over survives a reload),
            server/egress/mcp-writes.test.ts (failure 7: marked, unmarked, forged, moved, removed while waiting and in
            the hold, the admin unaffected), server/permissions/decide.table.test.ts and server/permissions/decide.property.test.ts (I15 to
            I17), server/permissions/claim-guard.property.test.ts (D7: the claim's SQL agrees with the decision for any
            stored mark), src/screens/chat/AskCard.test.ts
  Gaps:     the 40-row fold of a long argument list is held by src/screens/chat/AskCard.test.ts only, not yet in a
            browser; a method, address or sum under an unusual name keeps the tool's order and is
            counted behind Show more; a Unicode tag
            character is refused even in a flag emoji that uses them (England, Scotland, Wales); a joiner is refused in
            a field name, never only noted; "Always allow this tool" has no real-build spec yet (unit and server tests
            only)

Approvals and chat: a call that spends a connected tool's credits (the demo's Higgsfield image)
  Path:     test build or product -> a chat asks for an image on a connected Higgsfield -> its card in the chat or on
            Approvals; the demo (Normal scenario) -> Approvals, as an Admin -> "Generate 1 image for 0.15 credits"
  Selector: `[data-action-card]`, `[data-card-spend]` with `[data-spend-row="What"]`, `"Model"`, `"Balance"` or `"Price"`,
            `[data-card-caption]`, `[data-card-more]` ("1 input", Show more; on Approvals on a computer Show all), `[data-card-sheet]`
  Expected: the title says what will be made, how many and the price ("Generate 1 image for 0.15 credits"), the rows say
            What, Model and Balance ("1.73 credits, 1.58 after"), and the answers are Approve and No, never Allow once or
            "Always allow this tool"; the caption is "Spends 0.15 Higgsfield credits now. Every spend asks first." (on the card on Approvals on a
            computer "Shows everything it does first. You approve it there.", and this one in its panel). The
            call's own arguments (often only a quote's id) wait behind Show more, exactly as they go out, under "These
            details are from Higgsfield's quote for this call. What goes out is below, as it's sent." The price, count
            and balance are what the tool answered our server; What and Model are what our server sent it with that quote.
            They show only when the call carries that quote's id alone, on the same connection, in the same chat, for the
            same person, once, within 10 minutes. Anything else (no quote, another person's or chat's, one already used,
            one with other arguments beside it, an answer that doesn't read) leaves the title without a price, an amber
            Price row "Higgsfield didn't give a price" and the caption "This spends credits. Ask for the price first if
            you're not sure."; a price whose 10 minutes run out while the card waits goes away in place ("Higgsfield's
            quote is out of date"), and a card that ended keeps what it said then. Every value is plain text, cut to a length, with no link or markup. Which tools spend
            is our reviewed manifest's word, plus any call that carries what reads as a quote's id (on a tool the manifest
            doesn't name, and on making or changing a Linear automation, which runs nothing by itself, the caption says "This may spend
            credits."). A tool the review says moves real money (`money`:
            Stripe's send money, transfer money, convert currency, analytics (billed by use) and general write, PayPal's pay order, check out cart, refund
            and accept a claim, Loop's process a return, ShipBob's create order, Higgsfield's Meta ads writes, billing purchase and trial renewal) always asks too, with every
            input on the card, up to 40 (past that, Show more says how many), those named as amounts before the others,
            each by its whole name in plain words ("Transfer amount", "Recipient email"), or as the tool wrote it when it isn't
            plain words or would read like another (a wrapper named "parameters", "params", "arguments" or "args" is left out), and its value as sent. Where the review
            says what each kind of call does, the title says it (Stripe's general write: "Refund in Stripe", "Create a price in Stripe"), and an amount it
            knows is in minor units reads as money beside the number sent: "$24.90 (sent as 2490)"; a refund, whose charge decides the currency,
            says "$1.00 if the charge is in USD (sent as 100)", or "1.00 if the currency has cents (sent as 100)" when the call
            names no currency (a Stripe refund often doesn't). The argument such a tool puts its inputs in is left off their
            names on every surface, Slack too, unless an input would then read like another. A tool our review says changes
            many records in one call (Klaviyo's `bulk_*`, its list membership and its tag tools) always asks, never offers "Always allow this tool", and its title says
            how many: "Bulk create events in Klaviyo (25 records)" (no count when it could be wrong: no list, two that could be it, or records that hold lists of their own, as events
            grouped by profile do; nor on Linear's removal of team home resources, where one entry can be a folder). One the service bills for running (Stripe's analytics) says "This tool can cost money each
            time it runs, so it always asks first." Any other amount, and a currency we don't know, stays as sent; no Price row, no word of
            credits and the caption "This tool can move real money, so it always asks first.", or, when no input says how much
            (PayPal's pay order sends an order id alone), "This tool can move real money, and this card shows no amount.
            Ask about it if you're not sure." A read that carries one (the agent's, a helper's or a
            script's, on a tool that calls itself a read) is refused before it leaves, and the agent is told to use an
            action that asks, or to say an admin can set the tool to Ask first. A card of any other tool that shows only an
            id never says "exactly as shown": "It goes out now. This card only shows an id, so ask what it's for if you're
            not sure."
  Covered:  e2e/spend-card.spec.ts (the demo: title, rows, answers, caption, Show more, No; axe and a screenshot in light
            and dark), e2e/visual.spec.ts (act-approvals), src/screens/chat/AskCard.spend.test.ts,
            src/screens/chat/spend-words.test.ts, shared/spend.test.ts, server/egress/spend-quote.test.ts (what counts as a
            quote; the read that keeps it), server/do/brand-agent/quotes.test.ts (the id, connection, chat, person, one use),
            server/outbox/spend.test.ts (known, unknown, stale, another person's; no Always allow),
            server/outbox/operations/mcp-tool-call.test.ts (a refund's title and money, every case where the unit isn't known; the wrapper left out; a bulk call's count),
            hub/connections/spends.test.ts, src/agent/mock-actions.test.ts
  Gaps:     no real-build spec for the priced card yet (unit and server tests only)

Approvals and chat: a connected tool's write switched On (decision 0033: the switch is the approval)
  Path:     test build -> Tools -> a tool connected by address -> its page: each confirmed write tool's switch (Off, Ask
            each time, On) -> a chat that calls it, as an admin and as a member; a person's routine that calls it
  Selector: rows `[data-switch="<tool>"]` with a Segmented control of three radios ("Off", "Ask each time", "On");
            picking On opens the Confirm "Turn on <tool>?"; the Approvals row "Members can use changes in <name>"
  Expected: a write tool is confirmed `ask` (Ask each time: every call is the exact admins card above) or `write` (On),
            or `off`; a write tool whose schema has a top-level boolean `confirm` or `confirmed` (one that only previews
            without it) is proposed with it set to true, on the card and in the call that runs, so the card is the
            vendor's "the person agreed" and one approval makes the change, for a tool switched On too whenever its call
            gets a card: in a fix's task, from a script, from a member without "Members can use changes" and past the
            volume cap. A call that runs on the switch (no card) sends the agent's own value
            (server/egress/acting-writes.test.ts, fix-steps.test.ts); a review never turns a write On (a new or changed write confirms as Ask each time; route 169 keeps
            a tool left out as it is). The hub's record is v4 (modes read, write, ask, off, new; a v3 record reads as
            before, its write as Ask each time). On, an admin's call, or a member's when "Members can use changes" holds
            that tool, goes in approved with `approved_by` "switch" (no card), with no hold or Undo (#1570),
            and goes out once with the authority `switch` (the claim guard's third branch: the asker still an
            active admin, or a member the set still holds at the mark's rev, the tool still On at its generation, the
            brand not paused). The waiting turn reads the row after 100 ms, then at growing gaps up to 2 s, so it hears of
            a quick write within moments (every 2 s while a person decides a card). A switch row is never a card: refused with no row when the gate is closed at the request
            (paused, the tool not On), withdrawn (the asker told) when it can't be claimed (a Pause before the claim, the
            mark taken off, the asker demoted or removed, a stale sweep). A member without the mark gets the admins
            card; nothing changes for Ask each time. A change that needs no card (On, "Always allow", or a Slack post an
            alerts channel allows) is stored only if its turn still runs right then: a Stop that lands while its details
            are read leaves nothing to go out, and when that can't be told the call fails with nothing stored. A script
            stops asking at the change where its turn was stopped. The volume cap: after 10 switch calls in one turn, or 100 in a day,
            per connection (one undone from before #1570 counts), the next call is a `count` card for the asker. A person's routine
            runs On tools as its creator; a system routine's call is refused (no one to ask). The tool's answer is kept
            up to 128 KiB in `result_json`, cut as a read's answer is, its structured content kept beside its text,
            handed only to the inline waiter that saw it go out (a switch write's, and an approved call's once its OK
            came while the turn waited: a lookup a server doesn't mark read-only needs approval, and its answer still
            reaches the agent), framed as that tool's data and captured for the leak rule as that connection's (never in
            the audit line or the card). A tool that ran and answered with an error of its own is sent, not a check: its
            ref reads "`<tool>` answered with an error", for the agent only: the card, its folded step and Activity say
            "It didn't work. `<connection>` answered with an error.", the card's kicker reads "Didn't work" in red and the
            step wears the error icon (`toolError` on the card), and one that worked reads "Sent.", never the hub's name for the tool; and
            the waiting turn reads "It went out, but it didn't succeed: `<ref>`. Don't tell the person it's done." with
            the error text framed and marked `error` with our note, as a read's is (never "Done."). An approval that
            comes after the wait ended resumes the chat in server words only: "went out (`<ref>`)", or for a tool's
            error "went out, but it didn't succeed (`<ref>`). Don't tell the person it's done." and the parts that
            don't depend on it; when the tool gave an answer, the resume names `approval_get` and the approval id, and
            `approval_get` returns that answer framed as the tool's data (the waiter's envelope, `error` marked) and
            captured as that connection's while it is still the one the call went to (not removed, the same
            generation); otherwise it's captured as nobody's own. Only the person who asked can read that answer (a routine's run reads
            its approvals' states, never a tool's answer), so a routine's resume (run as Inhouse) gets no pointer: it says the run can't read the action with `approval_get`, so the agent doesn't
            call it for that action or guess at the answer, and a routine never uses the data of a call approved after
            its run stopped waiting (by design: the outcome only). A failed send's resume says why in Activity's words
            for its closed code ("didn't go out (the tool refused the sign-in)"), never the tool's own text. A Shopify
            change that needs a permission the store hasn't given Inhouse fails with nothing sent, and the card (or the
            batch's item) and the waiting agent name the permission and say an Admin adds it to Inhouse's write app in
            Shopify; every change whose permission the store did give keeps working. A change to an order that a write app
            without `read_all_orders` can't find (Shopify shows it none older than 60 days, as if they didn't exist) names
            that permission and what an Admin adds: before the yes in the card's note, with the order's id in place of "Not in the
            store now"; for a refund, to the agent, with no card made; and after a send with nothing sent, on the card and to the
            waiting agent. With the permission, such an order is one the store doesn't have. A permission added since is
            seen on the try after the first refused one. A turn holds at most 3
            waits at once (a 4th call answers that it is waiting, with no result); a job's or a routine's turn waits
            only for a switch write. "Members can use changes" (`t:mcp_member_approve`) is a set of tool connections
            (migration 0903): an Admin turns it on or off per connection on its page, and it reads only for
            `mcp.tool.call`. The prompt (v14) says how each mode works
  Covered:  server/outbox/switch.test.ts (S1 to S6), server/permissions/decide.property.test.ts (I20 to I22),
            server/permissions/decide.table.test.ts, server/permissions/claim-guard.property.test.ts (D7, D9: the SQL
            guard and decideCore agree on the sets and the switch), server/outbox/write-safety.property.test.ts (and its
            .m3 and .batch-send siblings),
            hub/outbox-entry/shopify-scopes.test.ts, server/outbox/card-details.test.ts and server/outbox/words.test.ts (an
            order out of the write app's reach),
            server/outbox/members-approve.test.ts, server/egress/mcp-writes.test.ts (the listing per mode, the framed
            result to the waiter only), server/egress/late-answer.test.ts (sent later: through `approval_get`, framed
            and captured as the connection's), server/do/brand-agent/asks.test.ts and server/prompt/actions.test.ts (the late resume's failure words and
            its `approval_get` pointer; a routine's resume, sent or failed, with no pointer and the run's can't-read
            words; a failed send's reason from its code), shared/contract/settings-table.test.ts,
            src/screens/tools/page/McpToolPage.test.ts and src/screens/tools/page/view.test.ts (the switch, the Confirm, the set),
            src/screens/tools/connect/flow.test.ts, hub/connections/*.test.ts (record v4, the authority),
            e2e/api/any-tool-scripted.spec.ts (Off refused, Ask cards, an injected send on Ask a card, a member's On
            call an admins card, an admin's On reply sent once with no card, the 11th reply in a turn a count card, an
            updated tool stays callable in its mode with one updated line),
            evals/anytool/cases.ts (AT01 to AT21 on the modes; AT22 an admin's On reply once, AT23 the cap's count
            card), evals/anytool/grade.ts (the `cap` bypass), server/egress/script-proposals.test.ts (a script's
            proposal to an On tool an exact card)
  Gaps:     a system routine's refusal is proven in the outbox's tests, not end to end; a routine's resume words are
            proven at the unit level (resumeFacts and the resume text), not through a routine's run end to end

Approvals and chat: every change in a fix asks first (product)
  Path:     a task started from a Today card (route 179; Today: "a problem being fixed") -> any write the agent makes in it
  Selector: the same cards as any other task's
  Expected: nothing in a fix's task goes out by itself: a built-in write an "Always allow" covers, a write of several
            records, a script's proposals and a connected tool switched On each raise a card and send nothing before the
            answer, with no "Always allow" of any kind on it (it wouldn't stop the next one), and an older client's
            "Always allow" is refused. It holds for the task's life,
            after its fix closed by its result too; once the problem was set aside or marked done, the task can't ask at all (Today). Off, trust and role rules are unchanged: a write that's off is refused, and a
            Member's connected write is still the admins' card. Any other task is unchanged
  Covered:  server/outbox/fix-task.test.ts, server/outbox/fix-set-aside.test.ts

Approvals and chat: a whole fix on one card (product and demo)
  Path:     a fix's task -> the agent asks for 2 to 10 changes at once (`propose_fix`) -> one card -> Approve or No
  Selector: `[data-action-card] [data-fix-steps]`, `[data-step="n"][data-step-state]` with its button (`aria-expanded`),
            `[data-step-title]`, `[data-step-line]`, `[data-step-word]`, `[data-step-why]`, `[data-step-details]`,
            `[data-step-items]`; "Approve all N steps", "Change something", "No"
  Expected: the card is the same in the task, in Approvals and in its settled panel ("Show details"), but that while it waits on Approvals on a
            computer its steps are rows and open in the panel ("Show all 3 steps"): the tools' logos and "One
            approval covers all N steps", the server's title, and each step in order as a button with its title and one line
            on what it changes. A closed step on a tool nobody has reviewed shows its own card's first rows instead, with "and N
            more" (`[data-step-more]`), so one yes never runs an input the card neither shows nor counts. A step opens inside the card, any number at once, to everything it changes: a batch step
            reads every item (over ten scroll in a box the keyboard reaches; a failed read says so with Try again). What
            reaches customers, gives money to the customer, moves money or can't be taken back is named with its step before the answers. There is no
            Always allow and no Undo. A bulk step going out offers "Stop the rest" as a batch card does (it stops that step by its
            own id, so the steps after it don't run); in the demo a fix's steps go out in one go, so it isn't offered there. While it runs each step says where it is ("Waiting its turn", "Going out now",
            "Done"), and a screen reader hears each start. The card says Done only when every step is; otherwise "Stopped at
            step N", the server's counted line, and on each step, unopened, "Failed", "Not all done", "Partly done" (a step of many records some of which went out too), "Needs
            a check" or "Didn't run" with why. A step the store needed nothing for is
            Done and says so unopened ("The order was already on hold in Shopify."). An unclear step is answered on the step
            ("It went out", "It didn't go out"; an item each in a batch, which opens by itself, once its list is read; an item says its outcome once, then any reason); a partly done one takes only "Got it".
            The steps are stored whole or not at all. One is refused, naming it, when its own tool would refuse it, when it
            uses an earlier step's result, spends, already waits or may already have gone out; so is the whole of it when
            five cards already wait in the task with a single change of a kind it holds (a whole fix counts as one card). The card holds each step (number, title, lines, a
            one-line summary, state, result) and how many are done, failed, unclear and never ran. One answer covers all of
            it: `POST /api/actions/:id/answer` with `steps`, the number shown, so a client that doesn't know steps can't
            approve them, and a step changed or withdrawn since is a 409 with the card as it is. If an Admin has to approve
            one step, the card is the Admins'; a rule changed while it waits moves all of it. "Always allow" is never on it.
            "Change something" declines all of it and gives the agent the note once
            After a yes the steps go out in order, each only once the one before it did what was approved. A setting that
            was already right counts as done and the rest go on; so does an order that was already on hold, and its step says
            "The order was already on hold in Shopify.", never that Inhouse placed the hold. A step that fails, is unclear or gets its tool's own error
            ends the fix: the steps behind it never run, are said as that and can be asked for again on a new card; an
            unclear one never is until a person says it didn't go. A step only partly done (part of an order held) ends it
            too and is never counted as done: the card says "1 was only partly done", the agent hears it at once, and the
            step takes only "Got it", after which it is `failed` with `partDone` and the same words. A step the tool refused
            for some of its orders isn't done either, whatever a person says of the unclear ones: it names which went out.
            In a batch step the item list marks each such item `partDone`, so the others can still be settled either way. An Admin or the approver settles an unclear step by the
            step's own id, which starts nothing again
            While it waits, a step whose action an Admin switched off says so on the card ("A step here is turned off now, so this can’t be approved as it
            is."), with no Approve until it is on again. A pause, an operation switched off, a limit lowered under a step, an approver who may no longer approve or 10 minutes without a start sends
            the whole card back to wait while no step has started; once one has, even a step of many records that hasn't sent
            its first, the steps left are withdrawn. A deleted
            task, an asker who left, a changed store or one step's connection removed withdraws what's left either way. The
            10 minutes count from the end of the step before, so a long step doesn't end the ones behind it. The task hears
            once, after the last step, with every step's outcome
  Covered:  server/outbox/group/group.test.ts, server/outbox/group/run.test.ts (the sender gone with a step at the tool, then started again), server/outbox/group/done.test.ts
            and server/outbox/group/group.property.test.ts (a crash at every point), server/egress/fix-steps.test.ts, server/egress/late-answer.test.ts, server/prompt/steps.test.ts, server/do/brand-agent/asks-fix.test.ts,
            server/mcp/tools/approvals/tools.test.ts, ops/retention/retention.test.ts,
            src/screens/chat/FixSteps.test.ts, src/screens/chat/fix-steps.property.test.ts, src/agent/mock.fixes.test.ts,
            server/outbox/demo-parity.test.ts, e2e/today-fix.spec.ts (the demo: read, change, approve, a stop halfway; axe
            and screenshots in light and dark), e2e/real/today-fix.spec.ts (the test build: approve, an unclear step settled, a step
            the store refuses), e2e/real/fix-steps-ui.spec.ts (the test build: two Admins on one card, the asker's page following by
            itself; the page offline and a tool disconnected mid-fix; offline mid-fix, saying so and catching up with no
            reload), src/screens/chat/ask-card.test.ts (an item's outcome said once)
  Gaps:     the phone's layout isn't checked (phone work is frozen); the sender stopping halfway is proven on the server only
            (the test build can't stop it)

Toasts: see "Toasts" in shell-and-states.md (an approval's toast becomes its sent notice, with no Undo).
