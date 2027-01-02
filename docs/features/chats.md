# Chats and conversation

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

The entries below are the demo's chat (the mock agent). The product's chat, on the real client, is the last entry of
this section.

Chat: ask a question
  Path:     Today or a chat -> composer -> Send
  Selector: composer field, Send, Stop
  Expected: the stuck-orders question gives the same table and a 6-step, 9.4 s trace; Stop ends the run and says
            "You stopped your Inhouse agent.", as no end of an answer claims that nothing was changed (it may have made
            a change, or have one going out); a change the stopped answer asked for keeps its card, which says how it
            went, and never starts a turn that carries the task on, whether it settled before the Stop or after it (an
            answer that failed still gets that one turn). The agent hears how such a change came out at the start of the
            next turn that reads it, once it's settled; until then each turn's start says it's still waiting for an
            answer (with its approval id), on its way out, or can't be confirmed until someone checks it, and the same
            after a job's Cancel. A change that has settled is said before those still open, and when not all fit, the
            line says how many more still wait. "Change something" on such a card starts one turn, for the new draft only,
            never the rest of the task, and a Stop on that turn ends it and what's queued behind it. When that turn can't
            start yet and the person writes first, their answer's turn is told the change and it isn't drafted a second
            time. A task is the person's message and all that follows from it (its changes' results, its questions'
            answers, its check-backs, its long job) until their next message, and Stop on any turn of it, or Cancel on its job, ends the
            whole task: none of its turns runs on or starts, one that waits included (an answer's turn too, also when the
            Stop lands before that turn exists, and a check-back's), a change the stopped turn still asks for is refused, "Always
            allow" or not, and the Stop is said once: a turn that only waited shows nothing. An answer given
            before the Stop is never given to the agent after it, whichever turn has the session: the next message, one
            already running, or the next step of a long job the question wasn't part of (that turn reads that the task was
            stopped, and carries on with its own). A Stop on a later message that took the answer in after a crash, or was to,
            ends the answer's task too (never a long job still going beside it), and so does a Pause that ends its long job. The next message, one already queued
            or one typed later, gets its own answer in a fresh session (the chat keeps its messages, and the agent is told
            it was restarted and gets the saved notes again). The session stays for a long job that lives in the task, and when a
            turn had already worked on past the answer and then crashed, so that work isn't lost: then a Stop on the next
            message ends that message only, and a change the crashed turn had asked for still gets its follow-up. A message sent
            meanwhile is no Stop: the agent takes the answer in first, then reads it. A Delete chosen on a card deletes
            nothing once its task is stopped or cancelled after that choice; one chosen after an earlier Stop goes ahead. A
            card another message still waits on, not stopped, still gets its result, and an answer asked for in that result's
            turn stands. That follow-up finishes its own task only: its start tells the agent that something else in the chat
            was stopped, also when the Stop came while the follow-up waited. A question answered after the Stop (or answered again then, when the first press never reached the agent; an answer
            written in Slack counts from when it was written, whoever hands it on; one written before the Stop starts nothing, and Slack tells them to ask again) begins work of its own: what it asks for is followed up, and a
            second Stop on what was left of the old task leaves it, and any long job it became, alone; Retry on the note keeps those cards; a file the stop kept from
            being saved is named under the note, and the agent's next turn is told; Send is off while the field is empty;
            while the agent works Stop is a red circle with a white
            square (`--app-stop`, 5:1 and up in both themes), never the ink Send circle, and the grey Queue button beside
            it keeps its look; the field grows with its text up to 8 lines (`--app-composer-input-max`), then scrolls
            with its top fade, and shrinks back as soon as the text is deleted even while the field keeps focus; the
            composer is one 720px column (`--app-composer-width`), centred under the 880px messages
  Covered:  e2e/app.spec.ts, e2e/composer.spec.ts, src/screens/chat/view.test.ts and src/screens/chat/history.test.ts (the words of each
            end, live and after a reload), src/screens/chat/bubbles.test.ts (what Retry hides),
            server/do/brand-agent/asks-stop.test.ts (a change's result after a Stop, a cancelled job, a limit and a
            damaged session; a Stop on a turn that carries a task on; the message after a Stop on an answered question's
            turn, or on a later one that was to take the answer in, after one that worked past it and crashed, and beside a long job; a shared card), server/do/brand-agent/stop-per-task.test.ts beside it (the orders of events a mark on one turn missed: a stored
            answer kept from a job's next step, a running message and the message after a Pause; an answer's turn that never
            starts; a Delete still on its way; a change asked for after the Stop; check-backs; one note; what a Stop leaves
            alone), server/do/brand-agent/stop-per-task.property.test.ts (random orders: nothing of a stopped task acts, the next task is untouched), server/do/brand-agent/stop-held-call.test.ts (a Stop
            after a turn worked past the answer and crashed), server/mcp/tools/questions/questions.test.ts (what the
            agent reads for a stopped answer), server/slack/conversation.test.ts (an answer from Slack tried again, by its own delivery or by the question list), server/do/brand-agent/saved-notes.test.ts (the notes after that Stop) and server/do/brand-agent/asks-owed.test.ts beside it (what the
            next turn is told; "Change something" after a Stop, its own Stop, a change told once, a check-back refused
            in that turn, and results kept by older turns),
            server/questions/library-delete.test.ts (Delete on a card, then Stop),
            src/screens/chat/result-view.test.ts and server/do/brand-agent/projection.test.ts (a result's turn that never ran), server/do/brand-agent/core.test.ts (a file a stop kept from being saved)
  Gaps:     files the agent had finished but not yet saved when Stop was pressed are named, not kept; a Stop on
            the result of a change that two messages asked for ends both messages' tasks, the later one's other changes included; a change drafted
            again after a Stop and "Change something" starts no turn once it's approved, and goes out all the same (both #2738)

Chat: its title in the top bar
  Path:     Today or New Task -> ask a question -> the chat's top bar
  Selector: `[data-topbar-title]`, the chat's row in Recent tasks
  Expected: a new chat is made with the short cut of its first question (the demo's rule below, `shortTitleOf`), never the
            whole question; a first question of at most 8 words in one sentence is its own title. A title made from the
            question or by the side model starts with a capital (`capitalFirst`: "what sold best?" reads "What sold
            best?"), unless its first word mixes cases (iPhone, eBay); a name the person types is never changed. While the first answer
            is being written the top bar and the sidebar's row draw a quiet bar where the title goes (`data-naming`; the
            words stay in it for a screen reader), so a long question is never a wall of text that snaps to a title. A
            chat opened by its link before the chat list names it shows the same bar in the top bar, never an empty
            title, unless the list or the chat's own read failed (deleted, not found); on a reload every open chat shows the bar until the list is in, so a
            chat started in this browser never shows the words it was made with before the server's title. A reload while the title is made ends the bar: the chat shows
            its cut. Once
            the run ends the chat shows its title with no reload: the side model's short topic (2 to 6 words, no quotes,
            wrapping tags or trailing stop), or, when that answer didn't come, the cut it was made with. A rename of the person's own shows
            at once. In the demo the title is the question itself when it's
            one sentence of at most 8 words, else its first real sentence cut to 6 words without the greeting or "Can
            you" (`shortTitleOf`, no model). In the product the runner asks the run's side model (Sonnet 5.6, at Low) once, beside
            the first answer, through the same egress gate, ledger and trace as the turn (`runner/src/session/title.ts`);
            the Worker cleans the words (`cleanTitle`) and saves them only while the chat has no title of the person's
            own, then tells the owner's sockets (`chat`). A rename always wins and is never replaced; a failed or
            unusable answer keeps the first question (logged: `chat_title_failed`, `chat_title_unusable`), and the
            chat's second turn asks once more with the first question (an answer cut after `TITLE_GRACE_MS` included;
            `turns.titled` marks a title asked and come); after that no message names the chat again.
            An older name saved whole in `<title>` tags shows without them wherever the task is named (the lists, the
            header, the Library); what's stored doesn't change, and a name the person typed shows as typed
  Covered:  src/state/chat-title.test.ts (a question that fits is the title whole; the cut; the longest title is the
            server's; the demo's short titles; property: every question gives a title the server takes, and a short
            title names itself again the same), shared/chat-title.test.ts (quotes, labels, markdown, wrapping tags and stops off; a
            refusal, an answer or a blank is no title; property: one clean line within the caps; `capitalFirst`: a capital first,
            mixed-case first words kept, property: only that letter changes; `shownTitle`: an older name's tags off, any other name kept),
            server/db/ensure-chat.test.ts and server/api/library.test.ts (such a name as the lists and the Library read it), server/do/brand-agent/chat-title.test.ts (only a chat's first turn asks, and its second once when the first's title never came; a rename is never replaced; an unusable answer or an
            unasked title changes nothing; the owner is told), runner/test/session/title.test.ts and
            runner/test/run/session.test.ts (the call's shape, its failures, the event before the run's end),
            runner/test/run/audit.test.ts (v9 on the wire), e2e/file-download.spec.ts (an 82-character question shows a bar,
            never the question, then its short title), src/state/started-chat.test.ts (a long question's chat is made with its cut and
            shows the bar until its run ends, or a reload), src/shell/TopBar.test.ts (an open chat not listed yet, or one
            started here while the list is read, shows the bar, never its first message; a failed list or a listed chat
            doesn't), e2e/real/live-updates.spec.ts (the product's title replaces the
            placeholder in the open top bar and sidebar, no reload; `@remote`)
  Gaps:     chats started before this change keep the 40-character titles they were saved with, and chats started
            before the short titles keep their first question; a chat whose first turn was stopped before it started
            keeps its first question (the next turn isn't the chat's first)

Chat: status line while it works (U-01, U-13, U-18)
  Path:     any chat -> Send
  Selector: `[data-thinking]` (the line, its state in `data-status`: `starting`, `thinking`, `step`, `writing`,
            `held`, `waiting`), `svg[data-mark]` (its dots, their move in `data-mark`: those states, or a step's
            `reading`, `working`, `searching`, `writing`; `data-seam` once they changed move), `[data-elapsed]` (its task
            clock, "· 12s"), `[data-live-words]` (the answer's words as they're written),
            `[data-queued]` (chips), composer `[data-composer-send]`
  Expected: the "Quiet line" look: the same three muted dots in every state, light and dark (`WorkDots.tsx`), no logo of
            ours and no glow, then a tool's logo in its own colours, the words (15px, medium, a soft highlight that passes
            and rests) and a quiet task clock. The dots say the state by how they move: Starting rises in a wave,
            Thinking orbits and melts into one, a step that reads pulses over a scanning underline, one that works
            something out juggles, one that searches circles, Writing (and a step that writes a file or proposes a
            change) draws a short stroke, a wait on a person sits still and nudges every 3s, a notice's hold is dim and
            breathes. A step's move comes from the tool it called (`moveOf` in `step-data.ts`), never from its words, and
            a tool the app doesn't know works it out. On a change of move the dots fold into the middle one and split
            into the next (.6s); two steps with the same move carry on without it. New words roll up from below as the
            old ones leave above (.5s). With reduced motion the dots sit still in a row and the words change in place.
            Once the turn ends the steps row starts with the same dots: they fold into a small grey check, once, when the
            turn ends in front of the reader, and the check is already there for a turn from history or a row drawn
            again; a turn that was stopped, cut off or failed shows them low with the middle one amber, seen live or
            opened later (its stored outcome). Opened, each finished step reads in the past ("Looked at your Shopify",
            `past-words.ts`) after its tool's logo or a check.
            The clock ("· 12s", "· 1m 5s", from its first whole second, ticking each second): how
            long the person's task has run, from their message (`task-clock.ts`: anchored on their turn, so it never
            starts again at a new step, card, answer or the turn a card's answer resumes, and never counts back; a
            reload or a chat first opened mid-task counts from the message's time on the frames' clock
            (`state/frame-clock.ts`), so a browser clock ahead of or behind the server's carries the same elapsed
            time, and a mid-session clock correction while awake moves the gap with it (a forward step across
            sleep is ignored so a replayed frame doesn't drag it back); switching to another chat and back
            mid-task carries the clock on; a chat opened on a question asked days ago
            shows none). A new task, and the next message in one that has ended, starts at zero from the press on Send,
            whatever other tasks this tab follows. A card in the turn speaks in the line, with the clock still counting: "Waiting for your
            OK" (the person can answer it), "Waiting for an admin's approval" (they can't), "Sending your OK" from the
            press on Approve (the card shows the answer on that frame, before the server's reply, and the keyboard moves
            to the card's heading on that frame; a read already out at the press, answering at the same revision, never
            brings the buttons back over it; a refusal puts the card back, with the keyboard still on the card), then
            "Thinking" until the turn moves on. A question that ended the turn leaves "Waiting for your
            answer" under it; the click on an answer shows the pick on its own frame, and the line says Getting started until
            the turn the answer resumes takes over (the demo resumes too, with a reply per option). Once the server has taken the send (its answer, never a
            timer) the line says Getting started; then the run's own states: Thinking while a model call has no words yet, a
            step's words (below) until its call is answered, Writing your answer as the answer's first words come. Those words then take the line's place, a few words at a time (the same paced reveal as a
            stored answer), set as an answer but inert (no link of any kind, `#/` included, no picture loaded, and the
            block is `inert`: a code fence's scroll box and Copy take no focus and are no tab stop; a ` ```mermaid `
            fence is the diagram's box, "Drawing diagram…", never its source as code) until their stored part, checked by
            the server, takes over in the same element: each block is one note from its first live word to its stored
            form (keyed as the live block, `liveKeyOf`), so its text, its code block's colours and its diagram box stay
            put, the reveal carries on where it was, and links and the diagram come in place. The last note stepping up
            into the answer card at the turn's end keeps its element too. Any later stored event of the turn, its
            end (done or cancelled) or the person's Stop drops them at once (in the demo too: Stop while the words come
            ends the turn there, with "You stopped" and none of the rest of the answer). Each batch of words redraws only
            the live notes (each note reads its own block, `useLiveBlock`; the thread follows the line's kind and which
            blocks show, never their words), so a batch costs the same in a chat of 5 rows and of 500. A step, a part or the
            turn's end redraws the thread, but no finished answer's words are parsed again unless its own words, links or
            diagram numbers change. A step's end is stored with the answer (`step.ended`), so a chat opened mid-answer
            goes on to Thinking as one that watched does; with several steps at once the newest still at work names the
            line, and a helper's steps end with the helper. Live words are never stored: a reload or a second tab joining late gets the words not yet
            stored from the server's memory, with Stop, and they carry on until the turn ends; an old server
            shows the stored parts as before (socket `v=2`; a `v=1` socket gets no live frames). A step's own
            words replace the state
            (a step says the work and the tool, with the tool's logo: "Reading orders in Shopify" while it runs, "Read
            orders in Shopify" once done. The store's reads take their words from their pack (`step` in `pack.ts`). A
            connection whose exact address we reviewed (`REVIEWED_VENDORS`) says its read from our own word lists, never
            the server's text ("Searching messages in Slack", `shared/step-later.ts`; a name with no listed word,
            "Looking things up in …"; Higgsfield's price check says "Checking a price in Higgsfield"), and its change as "Getting a change ready in …"
            (finished: "Made a change in …" once it went out, under Always allow or an OK given while the task waited
            (`step.ran`), else "Got a change ready in …"); a tool that only reads but is set to ask first says "Asking to read
            in …", then "Asked to read in …", or "Read from …" once it went out; one that failed or was refused says "Reading from …" in red, never that it asked (our own review
            or connector says which tools only read; on the server's word alone it keeps the change words). A call that only asks a
            connected tool what it takes (no card is made) says "Looking up a tool's inputs in …", then "Looked up …". Any other connection by address
            says "Using <its name>", and a call to nothing known "Using one of your tools". The line, the steps list,
            the helpers' rows, the trace window, Activity and what a screen reader hears all say the same, from the call
            the step keeps (`stepWords`), so past tasks read this way too. A finished list leaves out "Picking the right
            tool" unless it failed or is the only step (`workSteps`; the trace window keeps it). A call that failed or
            was refused is never said as done: the server marks its step (`step.failed`), and its row keeps the running
            words in red with the error icon, the same while the tab watches, in a reopened task and in a helper's list;
            Activity's line keeps those words too, in red. A connected tool that ran and answered with an error counts as
            failed. An older step with no kept result claims none: "Worked on a change in …", "Worked on saving a
            memory"); every step label uses the plain
            words in `shared/step-words.ts` (the server picks them from the tool's name: a command is "Working it out",
            a script "Working through your data", a skill "Following your skill", memory "Checking what it remembers",
            and so on; a step that changes something says "Working on …", so its finished "Worked on …" is true even
            when the call was refused, and a request for an OK or a team message says "Preparing …"); old labels kept in past traces read the same way through the one alias map in
            `shared/step-later.ts`, loaded with the connected words just after the chat's code (`stepLater`; whatever drew a step before that draws
            it again, and a failed load is tried by the next to mount), with "Reading {Tool}" as "Looking at your {Tool}" and "Asking to change {Tool}" as "Getting a change
            ready in {Tool}"; a step that uses any connected tool shows
            that tool's logo, resolved as the Tools page does (`toolLogo`: a built-in tool's key, a connection's earned
            `connection.logo`, its raw call `mcp__apps__<id>_…` traced to the built-in `<id>` or `mcp:<id>`, `toolOfCall`),
            else the neutral tool tile (`KIND_ICON.tool`), never initials; a step that uses no tool (thinking, writing,
            a web or memory search) shows none, and a connection's name ("Web", "Memory") never claims one by its words;
            the steps list and the sources row use the same mapping, the steps list also once the turn is over (a stored
            step keeps its call), and a finished row with no logo has a check; what the steps line and the sources pill
            open to loads on demand (`StepsLists.tsx`, outside Today's first load): at idle once the shell has painted and
            on the header's hover or focus, and a header opens only once it's loaded, so its list never shows empty and
            the header never changes size (a failed load says "Couldn't load this list. Try again." in a toast and
            the next click loads again); the line goes the moment the answer's
            words show and a later step brings it back; the pool and budget notices are said in the line, so the dock
            never changes height; the run's first message is never a "Queued" chip (it shows once, in the thread), and a
            message behind a turn the server wrote (a check-back, a fix from Today) stays a chip until its own turn; Stop
            during the start-up stops that turn ("You stopped your Inhouse agent."); at `turn.finished` the composer
            says Send and the sidebar row's edge light goes, even while the run is still released; never "Reading your question…";
            the demo leaves 400 ms between `turn.queued` and `turn.started` and its steps use the server's words
  Covered:  src/screens/chat/LiveSteps.test.ts (each state's move, a step's from its tool; the seam on a change of move and
            never on the first; the old words only drawn by CSS; the clock's first second on a busy page),
            src/screens/chat/step-data.test.ts (`moveOf`),
            src/screens/chat/Steps.test.ts (the steps row's dots: still from history, once in view, amber when cut or stored as stopped), src/screens/chat/past-words.test.ts (every step label has a past), src/screens/chat/failed-step.test.ts and
            server/do/brand-agent/step-failed.test.ts (a failed or refused step, live and reopened),
            hub/connections/step-words.test.ts (every registry tool and every read a manifest classes has its own words),
            src/screens/chat/step-data.test.ts (work and tool, old labels, running and finished, finding a tool left out),
            src/screens/chat/view.test.ts (starting turn, status words, property over event orders),
            server/do/brand-agent/reload.property.test.ts (random tasks on the real engine: a tab that watched, one that
            reloaded in the middle and one opened after show the same messages, files, steps, helpers, cards and job end;
            its fixed scripts include a late question card in a turn that only left a note and its end line),
            src/screens/chat/status.test.ts (the line's precedence, card and question waits, a step's words ending with
            the step in a chat opened mid-answer), server/do/brand-agent/step-failed.test.ts (`step.ended`: every answered
            call, in the replay to a tab that joins mid-answer, none for a helper's own),
            src/screens/chat/task-clock.test.ts (the anchor; send, a new task beside another one's replayed frames, the next message after an ended task, reload, switching chats and back, a follow-on task, a waiting question,
            a browser clock ahead of the server's, a demo reload, and a corrected browser clock; property:
            the clock never counts back over any order of tasks), src/screens/chat/card-fold.test.ts (`cardWaitOf`),
            src/screens/chat/AskCard.instant.test.ts (the answer on the press's frame, focus on the heading from that frame;
            a same-revision read never undoes it; a refusal puts the card back),
            src/screens/chat/carry-on.test.ts, src/screens/chat/ComposerQuestion.test.ts (the pick marked, a refused
            answer taken back), src/agent/mock.chat-question.test.ts (the demo's reply turn), e2e/chat-live-turn.spec.ts
            (every frame: the clock on every frame of the line from its first second and never back, through a
            question's wait and the resumed turn; from the click on an answer to the whole reply, on every frame the
            line or the start of the reply, live or stored, no blank frame allowed), src/screens/chat/live-render-counts.test.ts (count
            guard: a batch of words redraws neither the thread nor its rows, in a chat of 20 rows; a whole answer parses none
            of the 5 finished ones above it, which still follow the website list and their diagrams' numbers),
            e2e/chat-writing.spec.ts (the dots' move and seam at each state, the check at the end; the demo's Stop while
            the words come; no focus in the words' code block),
            src/state/live-words.test.ts (any split of the
            words, a lost frame, a stored event dropping them, the block a part takes over), src/screens/chat/markdown-links.test.ts (live words
            inert, a mermaid fence as the waiting box), src/screens/chat/live-to-stored.test.ts (a block's note, first
            text node and code block are the same nodes from live to stored and into the answer card),
            e2e/real/stream-words.spec.ts (at the swap frame the same first text node, height within 4 px),
            src/agent/mock.live-words.test.ts (the demo's states and words before each part),
            server/do/brand-agent/live-order.test.ts and server/do/brand-agent/sockets.test.ts (frames kept between the same stored events, only
            to the owner's caught-up `v=2` sockets, and the words a reloaded page gets), server/do/brand-agent/live-writes.test.ts (a delta reaches the
            socket with no SQL or D1 write), server/egress/routes.test.ts (the live lane, 410 with the switch off; the runner touched
            at most once a minute, never awaited), runner/test/run/live.test.ts, runner/test/run/pusher.test.ts and runner/test/run/session.test.ts
            (frames from the SDK's deltas, the lane's batching and pause, the end before the title),
            e2e/real/stream-words.spec.ts (the scripted model's `stream-words` scenario, sandbox deploy only),
            src/state/chat-run.test.ts (no chip in the start-up window, Stop before `turn.started`, `isAnswering`),
            shared/step-words.test.ts (every old label reads as its new plain words, the two templated labels, the
            labels that stay), e2e/chat-writing.spec.ts, e2e/real/run-status.spec.ts (fake socket holding `turn.started`
            and `run.finished`), server/do/brand-agent/map-events.test.ts and src/screens/chat/step-data.test.ts (U-13; "a
            call to a tool connected by address names the tool", old stored labels read new before the script and generic
            checks, a script step keeps its icon, also the trace window's "Tools used", one per tool),
            src/overlays/TraceWindow.test.ts (a stored trace step reads in the new words),
            build-support/no-invented-status.test.ts, e2e/visual.spec.ts (`chat-status-line`: the line on a step with its
            tool's logo in its own colours, light and dark, 1440)
  Gaps:     with the `STREAM_LIVE` switch off (server/speed-switches.ts; a Worker release, warm containers included:
            the live route answers 410 from the next batch, and the next message's start has no `live`) no live frame
            is sent: no line shows between
            Send and the server's answer to it, then Getting started until the first step or the answer's stored words; a reload or a reopened chat mid-answer shows no live words for the block being written until its stored part
            only when the server no longer holds it (it restarted or slept, no page was following when the words were
            made, or the block passed 64,000 characters); words are streamed only for the main agent's
            text, never its thinking or a helper's; the demo streams words only to a tab that follows the run, and
            not for a scripted refusal; after a reload, a message a pause cancelled, or a long job's step a Cancel
            stopped, stands above the answer it waited behind, a message about to be answered stands below a newer one
            that went before it though the open tab has it above, a tab reloaded while a long job waited
            on its question says the answer's own failure as if there were no job, and a long job's step
            cut by a message that was taken back says "You stopped your Inhouse agent." though the open tab didn't
            (`KNOWN_FAULTS` in reload.property.test.ts)

Chat: notes as bubbles, folded at turn end (U-02, option B)
  Path:     any chat -> a question the agent answers in several steps (the demo: "Which products will run out before
            Black Friday?"; with a table between two notes: "Which purchase orders are running late?")
  Selector: `[data-note]` (a live note), `[data-answer-card]`, `[data-steps][data-folded]`, `[data-fold-note]`,
            `[data-pending-turn]`
  Expected: while live each text part is its own bubble in the answer card's look from its first word (one colour
            for the agent's words, notes included, Wasim 2026-12-14), so nothing changes colour while the turn runs or
            when it ends; a tool call the model starts writing after one (the runner says Thinking as the call starts,
            before its step is stored, #1767), a step, or later words put the status line's Thinking under it, and each card sits where it came,
            the status line under the newest; a table, work row, error or stage line between notes keeps the notes'
            inset (cards keep their full width). One narrow exception (#2355): a note whose next step is a code mode
            call (`code_run`, `code_describe`; the demo: "Show me a chart of revenue by channel") is about the agent's
            code, not for the person, so it is never a bubble: from the start it sits in the live steps row ("Worked",
            the element the row stays at the end); bubbles.ts `rowNotesOf`. The opened row, live or ended, leaves that
            note's words out when they are 120 characters or fewer (a longer one is likely a finding and stays) and lists the steps after it ("Worked through your data"); every other note and card shows.
            Only the live step events tie a note to a step, so after a reload, or for a turn that ran while the chat wasn't open, the opened row shows every note. At turn end the last text part steps up into the answer card (the same
            element, its top still from its first part to after the run ends, also when the reader scrolled meanwhile),
            every note before the answer folds into the steps row (a single note too, so the answer card stands alone),
            a turn with no words has no answer card around a question it asked (it stands on its own, as it did live:
            the composer asks it, so a card of it alone was an empty bubble),
            which says how long the turn worked ("Worked for 1m 28s"; a stored turn's row from the steps summary its
            page carries (route 24's `steps`: how many steps, how long), final in the chat's first frame with no trace
            read, its trace read ahead when the pointer rests on the row or the Sources, they take focus or are pressed,
            and at the latest when they open (a failed read opens nothing; the steps row keeps its label with "Couldn't
            load the steps." and Retry beside it, the Sources say it in a toast); a
            turn this tab saw end from its runs' traces, "Worked" until they are all read, or for good when one can't
            be, so live and a reload say the same; the opened list's foot says the mode) (the
            row shows at once, and the opened list shows the live steps even once the trace is read; a turn that showed
            no step live and ended done (a plain answer) shows its row at once too, "Worked" until its trace is read,
            so the answer never moves, and its list comes from the trace, so Details stay reachable), which opens to each note with the
            steps it led to, then Details; a draft or action
            card after the answer's words stays its own card (never inside the answer card) and keeps its element and
            state across the turn's end; the answer card's Sources cover every table of the turn; Copy, Reply and Report
            a wrong answer take the answer card's words, not the folded notes; on a new chat's first question the card
            slides into place (no room is added above the question); reduced motion skips the slide; the question bubble
            and the answer's row keep their elements from Send to the end (the pending turn is a row from Send); each
            note joins the log once
            A turn the person stopped, or one cut off, that had written words ends like a done one: its row and its
            answer card from that moment. No worded control in a chat has a tooltip (a card's buttons, a question's
            options, a work row): its words say what it does. Only some icon-only ones do, in a word or two (Copy, Edit,
            Reply, Regenerate, Download, Attach or Upload files, Dictate, Tools, Send when done); Close, Jump to latest, the ratings,
            More, the model, Send and Stop have none (the shell's Tooltips entry).
  Covered:  e2e/chat-bubbles.spec.ts (a note just before a code mode call is never a bubble, the steps row is there
            while live and opens without it), src/screens/chat/StepsLists.test.ts (a short such note is left out, a long one stays; other notes,
            cards and steps stay; a turn from history shows every note), src/screens/chat/bubbles.test.ts (`rowNotesOf`: only a note whose next step is a
            code mode call; progress notes before other steps stay bubbles),
            e2e/chat-live-turn.spec.ts (the answer's box the same on every frame from its first word to the end),
            src/screens/chat/parts.test.ts (the work row has no tooltip),
            src/screens/chat/bubbles.test.ts (layout, slot keys across the turn end, the answer's words, the row's
            "Worked for" words; property: every part once and in order, no card in the answer card, no answer card
            around a question with no words),
            runner/test/run/live.test.ts (Thinking when a tool call starts after words in a call, once, never a helper's), src/screens/chat/step-data.test.ts (`stepsShown`),
            src/screens/chat/Steps.test.ts (a stored row's label from its summary, no trace read; the trace read on open,
            or ahead on hover or press with no second read; a failed read keeps the row, with Retry; a plain answer
            this tab saw end has its row before its trace), e2e/real/chat-steps-live-end.spec.ts (a plain answer's row
            in every frame from its turn's end with route 33 held, the answer card 0 px moved; ended done, stopped or
            interrupted),
            src/agent/mock.steps-summary.test.ts (the demo's pages carry the same summaries), e2e/real/chat-steps-first-frame.spec.ts
            (every row final in the first frame with rows, no trace read until a row opens),
            src/ui/agent/fold-hold.test.ts (live scroll position, first question slides with no room added, its room
            handed to the reader right after its move), src/screens/chat/view.test.ts (`turnSteps`),
            src/state/chat-run.test.ts (the demo's table between notes), e2e/chat-bubbles.spec.ts (per-frame sampler:
            three bubbles live, card top constant, same nodes, each note added once, reduced motion; no room above a new
            chat's first question), e2e/visual.spec.ts (`chat-bubbles` live, folded, open; `chat-bubbles-table` live,
            folded; light, dark, 1440, 390)

Chat: helpers in the thread (#1797, the helpers' houses #2082)
  Path:     any chat -> Send a task the agent splits across helpers (the demo: a question with "helpers" or "in
            parallel", e.g. "Use helpers to find why refunds are up")
  Selector: `[data-thinking][data-status="helpers"]` (the status line of a turn with helpers), `[data-helpers-head]` (its
            sentence, an `aria-expanded` button), `[data-helpers]` (the rows), `[data-helper]` (one row, its state as the
            value: `working`, `done`, `failed`, `stopped`), `[data-helper-name]`, `[data-helper-step]` (its line),
            `[data-helper-steps]`, `[data-helper-step-state]` (its opened steps), `[data-helper-finding]` (what an
            opened row's helper found), `svg[data-face][data-state]` (a helper's house: `thinking`, `working`, `done` or
            `stopped`), `[data-crew]` (the steps row's houses), `[data-steps-label]`
  Expected: from the first helper's start until the answer's words come, the status line is the helpers': one sentence, the task clock and a chevron, over a row per helper. It starts open; a person who closes it
            finds it closed for the rest of the turn, even after a held notice or a waiting card takes the line and the run
            steps on, and either keeps the reader's place. The sentence: "3 helpers
            are looking into it", then "1 of 3 helpers has reported back" and "2 of 3 helpers have reported back" as each ends
            (finished or not), then "Putting it together". It has no working dots, as the houses show the work. A card, a notice or a wait takes the line as in any turn.
            A row, 34px on one line: the helper's house (20px), its name (the main agent's own short description of it, shown
            only as text, cleaned and cut to 80 characters by the server), its newest step, rolling up on a change with the
            shimmer, and its seconds at the right; then, done, "Done, 4 steps" ("Done" when no steps were counted) with how long it took.
            On a phone the words go under the name. Its one-line finding, when the server sent one, is first in the opened row (plain text only, the first whole sentence of its report, else its first line, inside the Agent
            SDK's hand-back frame and never the frame or its tools-used tag, markdown stripped, any raw tool call named
            by the quoted plain step words the steps list uses for it, known secrets
            scrubbed; a title, list item or table row with no full stop isn't run into it, a lead-in ending in a colon
            keeps what it introduces, a list item's sentence is taken only when no other line has one, and a decimal,
            "a.m.", "No. 1042" or a stop inside brackets doesn't end it; cut to 140 characters at a word boundary outside brackets). One that failed says why in amber (a short plain-text reason, capped to 140 characters, never markdown or a
            link; its opened row then says "Stopped after N steps"), else "Stopped after N steps" or "Didn't finish", with Try again,
            which puts "Try Pull Klaviyo flows again" in the composer (under a draft already there) and never sends; or,
            when the turn was stopped, a quiet "Stopped" (or "Stopped after N steps" when the server sent progress). While
            working with progress counts from the server, the line shows the done-so-far count ("19 steps", or
            "<step> · 19 steps"; never an estimated total). A click on a row opens its steps: a check and the past tense for
            a finished one, a spinner on the current one, an amber dot (grey when the turn was stopped) where it was cut
            off; a step whose call failed or was refused is red with the error icon, in the running words.
            The house (`HelperFace.tsx`) is the logo's own (`shell/mark-shapes.ts`) as a bare outline, never in the logo's tile,
            the same for every helper. Thinking, before its first step, it looks around; working, it reads line by line; done,
            it looks up, hops once and light fills it, its eyes open apart from a blink; stopped or failed, it's grey and
            leans. The finish plays once when it happens in view; a house drawn after its helper ended only holds its pose. Motion is CSS only; with reduced motion each state keeps its
            still pose and nothing rolls or fades up.
            As the answer's words start, the rows fold into the steps row, the same row the turn ends with: the
            houses leave their rows and line up, still, in place of the dots (`line-up.ts`; with reduced motion they're there at
            once), then "3 helpers looked into it" plus " · 1 couldn't finish" when any failed and, once the turn ends, how long
            it took, or "Stopped · 3 helpers" on a stopped turn (a helper still working then
            reads Stopped, or Didn't finish on a failed turn). It opens to the same rows in their final states above the
            usual steps. So the houses show in one place at a time.
            Per-helper seconds are the one step timing the chat shows (DESIGN_APP.md), from the frames'
            times: a working helper's read the browser's clock on the frames' clock (`state/frame-clock.ts`, the gap
            between a frame's time and its arrival, a newer live frame's and a corrected browser clock's step moving
            it, ignoring a forward step across sleep), so a browser clock ahead of the server's, behind it or corrected mid-session shows the
            same seconds, a helper seen starting live counts from when it was seen and one replayed from its frame's time.
            Data: the server reads the main agent's `Agent` calls in the runner's `sdk` events (`description` is the
            name, `subagent_type` the kind) and sends `helper.started` after the call's step, `step.helper` on each
            step a helper makes (its `parent_tool_use_id`), `helper.progress` with the done-so-far step count (from
            recorded helper steps and SDK `task_progress` messages without double-counting), and `helper.ended` (done, or
            failed on an error result) when the call answers, with `summary` on a done result or `reason` on a failed
            result (both cleaned, secret-scrubbed and capped, never on a result cut by the runner's cap), plus `steps`; no
            runner or runner protocol change, and nothing about what a helper may do. The view
            keeps a turn's helper frames as they came (`helperFrames`); the line, the rows and the steps row's words
            are worked out from them in their own chunk, outside Today's first load. A chat opened after the turn ended
            (a reload, another tab) draws the same steps row: the server keeps each helper's name and kind with its
            `Agent` step's trace record, its progress (`helperProgress`) and its end (with its finding or reason and step
            count) as records of their own, so the trace's step carries `helper` (name, kind, optional `steps`, how and
            when it ended, its finding or reason), the trace and the stored answer's steps
            summary carry the turn's end outcome (a stopped turn says "Stopped · 3 helpers" and a failed turn's
            unfinished helpers read Didn't finish) and the summary its helper counts ("3 helpers looked into it · 1
            couldn't finish" once the helpers' chunk is in); opening the row lists the rows in their final states (the demo keeps
            its turns' helpers with their run, so a reload's trace has them and its finding too). Each step a helper
            made carries its id (`by`), and the summary each helper's first tool and end (`crew`), so a reopened turn
            keeps its houses' poses, folded and open, and its rows open to their steps. A chat's page that holds a helper turn
            shows only once the helpers' code is in (`store-history.ts`, like the action card's), so a reload's steps row
            says "3 helpers looked into it" with its houses in its first frame, never "Worked for 27s" first. The
            opened steps list says "Thinking" for a model call an older trace labels by its id, never the id, and keeps a model call's own words ("Wrote the answer"); an image model's call has no row of its
            own there (the image tool's step says it), and Details' Plain view says "Worked on your images" for it; it
            reads a run of rows with the same plain words and no tool logo as one ("Using Kestrel Desk, 5 times").
  Covered:  server/do/brand-agent/map-events.test.ts (which calls start a helper, its name and kind word, the finding's
            first whole sentence, a raw tool call named in plain step words, markdown stripped and a cut outside brackets), server/do/brand-agent/helper-name.property.test.ts (a name is clean,
            within the cap, idempotent; a finding has no markdown or known secret and never passes its cap),
            server/do/brand-agent/helpers-live.test.ts (the events in order, progress counts from tool steps and
            task_progress without double-counting, ends after a restart, a truncated result, the finding from a done
            result and capped scrubbed reason from a failed one, old traces without steps or reason, the helpers kept
            with the trace),
            server/do/brand-agent/runs-read.test.ts (a stopped or failed turn's outcome on its trace and summary),
            shared/contract/trace.test.ts (a step's helper, finding, steps and reason), shared/contract/runs.test.ts
            (the frames' caps, helper.progress, steps and reason caps), src/agent/mock.helpers-reload.test.ts (the demo's summary, trace and finding after a reload),
            src/screens/chat/view.test.ts (`helperFrames` through a turn: steps, ends, stopped and failed turns),
            src/screens/chat/helpers.test.ts (every line's words, finding, step counts and failure reasons; old traces
            unchanged; a working helper's seconds with the browser's clock ahead, behind, on a replay and after a correction; a reopened turn's outcome), src/state/frame-clock.test.ts (the gap, a replayed frame older or after sleep never widens it, a browser clock corrected in either direction moves it, throws before any frame),
            src/screens/chat/HelpersLine.test.ts (open by default and closed for the turn, each helper counted back, the
            house's pose through a helper's life, its one finish, step counts and plain-text failure reasons, the finding, Try again and a draft, the opened steps, the folded
            houses, their line-up and the turn's time), src/screens/chat/LiveSteps.test.ts (rows closed by the person stay closed after a held notice), src/state/history.test.ts (a page with a helper turn waits for the helpers' code), src/screens/chat/step-data.test.ts (a model call reads Thinking; an image model's call has no row in the list and no id; repeated plain steps fold),
            e2e/chat-helpers.spec.ts (the demo: open rows and their houses, the sentence, the finding, Try again, a
            row's steps, the fold, a stop, the stopped turn after a reload, reduced motion, an axe scan in light and dark),
            e2e/visual.spec.ts `chat-helpers` (the rows while one works and one didn't finish), `chat-helpers-done` (the houses lined up) and
            `chat-helpers-done-open` (the rows after), light and dark
  Gaps:     a chat whose server or demo run kept no step links has rows that open only to a finding. The chat gets no event for a helper that waits to start, and a
            helper can't ask the person, so those two poses of the design aren't drawn.

Chat: answered questions and settled approvals fold into the steps (#1398)
  Path:     #/chats/order-tags (the demo's ask cards) -> No, or Allow once and its hold; any chat -> "... ask me ..."
            (the demo's question) -> an option
  Selector: `[data-steps][data-folded]`, `[data-fold-card]`, `[data-fold-outcome]`, `[data-action-card]`,
            `[data-question]`
  Expected: a question or an approval card that still waits (or is going out or needing a
            check) stays where it came, and so does an approval that failed or expired (the person sees "Didn't go out"
            where it was asked) and a batch that went out in part (it says "Sent. 447 of 450 went out. 3 didn’t go out." under "Partly done"; a batch that went
            out whole folds); once its question is answered (or expired, withdrawn) or its approval settled (sent,
            said no to, taken back, withdrawn) it leaves the thread, live or ended (an approval that settles while
            shown, by a press here or an answer landing, first stays 1.5 s so its last words show, counted from when the
            person saw it settled (a No shows "Not approved" on the press, so it folds 1.5 s after the press, not after
            the server's word); while that beat runs the card shows the settled card the thread knows at once, even if its
            own read is still out; one read already settled leaves at once), and
            its turn's steps row opens to two steps of its own after the steps before it: "Asked you: <question>" and
            "You answered: <answer>", or "Asked you to approve: <title>" ("Already allowed: <title>" for a change that went out with nobody asked; the tool under it, and "See all N" opening the
            batch's full list) and how it ended in the server's words; the demo's draft card folds once approved (Open
            draft under it); a card's state is the server's (the chat's page carries the cards it asks for, route 24
            `cards`: each action card the person may see and each question asked of them, settled or still open, so a cold open or a reload
            draws each card or its fold in the chat's first frame, the code of every card (action, question, draft, table, skill, routine) loaded before such a page
            shows (a demo task's cards too; if that load fails the task shows anyway and the card loads again, and a second failure shows "This page didn't load" with Reload); else its own read by id; then what its card reads), so a reload shows the same thread, and a card
            not read yet is left out of an ended turn until it is known (never shown and then pulled); a card open when last read is read again on returning to a chat, and drawn as it was last
            read until then (it leaves only if that read says it settled); a card read before in this tab (a chat opened
            again, a far row back in view) draws as it was last read from its first frame and reads itself again behind
            it on every mount, so "Loading the action." and "Loading the question." (this one only after a second, and never once the composer asks the question) show only for a card neither read
            in this tab nor carried by its page (and the action's loading card holds a usual card's height, 320 px); a question card drawn that way
            holds its answers until its read lands; an approval drawn that way
            keeps its buttons in place but they send nothing until a read sent after the last change heard (an
            `action.updated` for it, Approvals changed) lands (it may have been decided anywhere since), and a read that
            fails says so where its buttons were, with Try again, in a row of the same height (what Always allow covers
            stays in place, unseen); a card with nothing to press (failed, expired, a sent batch) holds nothing and keeps
            its words through a failed read again; the card takes the thread's
            read of it while that is out, or one just read (its page, or the read an ended turn draws its card on;
            within 2 seconds, `FRESH_MS`), one request not two, unless a change was heard since that read went out (a
            newer `action.updated`, Approvals changed); one store keeps each action's card (card-fold.ts), so the
            card and its fold never disagree; a question's settled read goes out with the open list only for
            one last read settled (one in the open list is never read by its id); an approval answered with the keyboard keeps the focus on its title and stays in the thread until the keyboard leaves it, then folds; one answered with the mouse (or any other card) that folds while it holds the focus hands it to the composer; routine cards, files,
            pages, tables, diagrams and answers never fold; Approvals and Activity are unchanged; a demo scenario that shows no agent actions (Tool disconnected, Cap reached, Quiet day, Check failed) lists none of the chats that hold a card
  Covered:  src/screens/chat/bubbles.test.ts (settled cards leave the layout for the row, after the notes before them;
            a card not read yet; property: every part once, settled cards in order in the row), src/screens/chat/
            src/screens/chat/card-fold.test.ts (read once, settled states only, failed and expired stay, a partly failed batch stays, a newer card wins, a card settled while shown holds its beat (a No counts it from the press), src/screens/chat/AskCard.revisit.test.ts (a settled card the store knows shows at once while the card's own read is out), a failed read
            keeps the card, an open card read again per thread mount and drawn as last read meanwhile, a read out or just
            landed dropped once a change is heard; a page's carried cards known before any read, an older one never
            replacing a newer, none from an old server), server/api/chats-cards.test.ts (route 24 carries only the
            cards the caller may see and the questions that settled), src/agent/mock.page-cards.test.ts (the demo's page
            carries the same cards its card routes read), src/screens/chat/kept-cards.test.ts (each question's last
            read kept for the tab, 500 at most), src/state/history.test.ts and src/screens/chat/made-part.test.ts (a page
            waits for its card's code; a demo task stops waiting when the load fails),
            src/screens/chat/AskCard.revisit.test.ts and src/screens/chat/ChatQuestion.test.ts (a card read before draws from its first
            render and reads again, its buttons held until then, and until a read sent after a heard change lands; a failed
            read again says so with Try again in the buttons' row, and says nothing on a card with nothing to press; an open
            question isn't read by its id), src/screens/chat/AskCard.switch.test.ts (chat A, B, then A in one thread
            with the approval denied elsewhere: a press before the read again sends nothing, then it shows denied),
            e2e/card-revisit.spec.ts (every frame of a return to order-tags, and of a reload on it: its waiting
            approval there, no loading line for it or the question),
            src/screens/chat/ask-card.test.ts (a partly failed batch's words),
            src/screens/chat/fold-words.test.ts (the steps' words), e2e/chat-fold.spec.ts (No, Allow once through its
            hold: each leaves live; answered with the keyboard, the ring on the card's title in both themes, and the card there until Tab; a question answered from the composer never shows in the thread; the row holds each,
            the same after a reload; 1440, 1100), e2e/question-composer.spec.ts (the order-tags question answered in the
            composer or on Approvals folds into its turn's steps)
  Gaps:     no visual baseline of an opened row with a folded card yet (baselines are made on the fleet)

Chat: a connected tool's pictures and videos are kept
  Path:     a chat where the agent reads a connected image or video tool's result, or a person approves a write whose answer
            names its files (Higgsfield, connected by its address:
            Ads Studio's `ads_studio_run_progress` and `ads_studio_get_run`, and Generate Image and Generate Video's
            `job_status` and `jobs_wait`); the demo shows the outcome with "Make product shots of the
            Trail Shell Jacket" (the invented Brightframe tool's picture and clip, saved under the names the product
            gives a tool's files, `brightframe-<10 hex>.<ext>`, and the project's tool link)
  Selector: `[data-output-figure]`, `[data-output-image]`, `[data-output-video]` (the cards of "what the agent made")
  Expected: a tool that makes pictures or videos answers with addresses that stop working within hours, so Inhouse keeps
            the files instead of linking them: when a read of a reviewed tool names full files on a host its review
            lists (the hub's manifest: `mediaHosts`, and per tool the path that holds the full file as its last keys,
            `mediaFields`; a thumbnail or preview address, an echoed input on another path, prose, another host or an
            unreviewed tool saves nothing; on a read whose review names a finished status, `mediaDone`, only an item
            whose own `status` is that value saves: Higgsfield's `completed`, so a queued, running or failed job, or one
            with no status of its own, is never fetched), the
            product fetches each once with no credential (https, the exact listed host, a public DNS answer, no port or
            user, a redirect only on the same host and at most 3, each request recorded in `egress_fetches`), reads its
            type from its bytes (PNG, JPEG, WEBP, GIF, MP4 or WebM; never an SVG, a page or a document) and saves it as
            one of the turn's output files within the turn's caps (50 MiB a file, 50 files and 200 MiB an answer; a body
            with no declared length, the wrong one or no room is refused with nothing kept); it shows under the answer
            and in the Library like a file the agent made, while the turn still runs; the agent is told the saved names
            (`<tool>-<10 hex>.<ext>`) and to refer to them, never to the tool's own addresses, and how many weren't
            saved: refused for good (too large, no picture or video, no room), failed in a way another read may not (a
            server error, a timeout, an address that ran out), not reached yet, or past the 32 files taken from one
            answer (the same read never saves those); a poll that names the same files again under new signatures, or a
            job read again under the same unsigned address, fetches nothing (one file has one name in a chat), and two
            reads at once save and show a file once; a file deleted in the Library (in its trash) is neither named as in
            the Library nor fetched again, and the agent is told it has since been deleted from the Library and not to
            offer it (restored, it counts as held again); one read saves at most 8 new files within 40 seconds, 15
            seconds a file at most, and the next read saves the rest; a file that fails takes no other file's turn (the
            next read tries it after the files not tried yet); a save that finishes after Stop shows nothing and is
            dropped; a failed save never fails the tool's answer, and the agent is told to say so; a file's signed
            address is never a clickable link (a tool's links are only its app's pages, `linkHosts`: higgsfield.ai for
            Higgsfield); a run restores videos last, so they are what its restore budget leaves out. An approved write (or one
            sent on its switch) whose answer names files on a reviewed path saves them the same way, once the action says
            sent, in the chat that asked and under the turn that asked, though that turn may be over; a deleted chat takes
            none, and no later read retries them, so a file that fails or is past the 8 is not saved. A picture a reviewed
            tool's answer carries itself (an MCP `image` part, base64; only a tool `mediaFields` names) is saved the same
            way from those bytes, with nothing fetched and no host asked: at most 4 an answer, 3 MiB each, a PNG, JPEG,
            WEBP or GIF by its bytes, named `<tool>-<10 hex of its bytes>.<ext>`; one past those bounds is counted as
            dropped, and the whole answer is still held to the hub's 4 MiB a call, so larger pictures together refuse
            the read as before; a script's read and an unreviewed server keep none
  Covered:  server/outbox/tool-links.test.ts (a sent write's media saved, shown and kept out of the row; a deleted
            chat), e2e/ship/media-links.spec.ts (the ship reel: the demo's tool picture and videos, the viewer, the
            check-back and the toasts), server/egress/media.property.test.ts (host, redirect, size and type properties on the real D1 and R2; a
            repeat poll, two reads at once, 8 a read, one failure among several, bad or stalled files ahead of good
            ones, a host that never answers, a turn that is over), server/egress/hub-media.test.ts (the saved names
            beside the answer, a failed save still answers the read and says so), server/do/brand-agent/core.test.ts
            (the file is confirmed and shown during the turn, in save order, never after it ended or was stopped),
            server/egress/files.test.ts (videos last in the restore listing), server/files-io/caps.test.ts,
            hub/connections/media.test.ts and hub/connections/read-media.test.ts (only the reviewed full-file key on a listed host, also
            from an answer cut to its size; Higgsfield's job reads in the house trace's shapes: only completed items,
            only the result path, only the listed host, one address per generation on every read, nothing from
            `show_generations`), hub/connectors/mcp/manifests/manifests.test.ts (Higgsfield's hosts, paths and finished
            statuses; no media host is ever a link host), hub/connectors/mcp/result-urls.test.ts and
            hub/connectors/mcp/result-urls.property.test.ts (the one walk over a result's whole-value addresses, each with its last keys
            and the status of the object holding each key, shared with the tool links); inline pictures:
            hub/connectors/mcp/sdk.results.test.ts (which parts are kept and counted), hub/connections/read-media.test.ts (reviewed
            only, reads and writes), server/egress/hub-media.test.ts (saved by its bytes, nothing fetched)
  Gaps:     no reviewed server has been seen returning an inline picture, so none is proven live; a finished status
            (`mediaDone`) isn't asked of an inline part; no E2E drives a live image tool (it would spend the vendor's credits): the save is proven by the unit and
            property tests and by live QA on house; `ads_studio_get_run` is reviewed from the same
            run's shape but was not seen carrying a picture; no reviewed manifest names a write
            tool in `mediaFields` yet, so no live write saves a file until one is reviewed; the agent is not told the saved
            names of a write's files; Higgsfield's `show_generations` saves
            nothing (it lists the account's latest generations, a teammate's too on a shared connection), so a result
            the agent only reads there shows no file: it is saved once the agent reads that job with `job_status` or
            `jobs_wait`; a save follows the job the agent reads, not who started it, so on a shared connection a
            teammate's job read by its id is saved to this chat (every member can already see the shared account's
            generations)

Chat: what the agent made (S-50, S-51)
  Path:     an answer with a saved image or video (demo: "Make product shots of the Trail Shell Jacket"), or a table
  Selector: `[data-output-figure]`, `[data-output-image]`, `[data-output-video]`, the window "Image: <name>" or
            "Video: <name>" holding `[data-media-viewer]`, `[data-md-table] td[data-cell]`
  Expected: a PNG, JPEG, WEBP or GIF the agent or a connected tool saved shows under its answer in the grid of the entry
            below, whole in a square tile with its Download on it; one alone is the same card, at most 380 px wide; from the
            task's own signed-in file route (route 41: same origin, no CSP change, and it still serves a picture saved
            again later under the same name, so the earlier answer keeps its own), and an SVG it saved shows the same way from its
            preview route (route 172, rebuilt script-free at save); an MP4 or WebM video shows in a framed card as a
            player with the browser's own controls (`playsInline`, `preload="metadata"`, opened on its first frame),
            loaded only once the card is near the screen, from the file's download route, which answers byte ranges
            (206 with `Content-Range`, 416 past the end, `Accept-Ranges`, an `ETag` from the stored hash, `If-Range`), so
            it starts and seeks without the whole file; pictures and videos never open in the side panel; a click on a
            picture, or a video's Enlarge button ("Enlarge <name>"), opens the media viewer, a full-screen window
            ("Image: <name>" or "Video: <name>") over everything but a toast: the whole picture as large as the window
            allows (an SVG at the shape its own tag gives, its viewBox when it has no width and height), Zoom in and
            Zoom out (also + and -, a wheel or a pinch; a picture up to twice its own pixels), a video with the
            browser's controls from the second its card had reached (the card stops), Previous and Next (or the arrow
            keys, or a swipe) through the answer's other pictures and videos, Download and Close, each button and the "1 of 3" counter on a
            pill of its own so it reads on any picture (a disabled one lies flat and faint); Escape, Close, a click
            outside the picture or a pull down closes it alone (a sheet, panel or file window under it stays) and focus
            goes back to what opened it; it stays on the picture it shows when an earlier one arrives, and closes if that one
            leaves the answer; a video keeps its file card below, a picture has none (its Download is on it)
            unless it can't be read, when its card offers it instead; a video the browser can't play is left out; the
            pictures show again after a reload (the history names the turn's files); in a table a text cell wraps at a readable width and a number, amount or date
            stays on one line, and a `<br>` between two items in a cell breaks the line (any other HTML shows as written)
  Covered:  e2e/real/run-status.spec.ts (inline image), e2e/real/chat-files-reload.spec.ts (the picture after a reload),
            e2e/file-download.spec.ts (the demo's saved SVG as one card with one Download; the viewer: its shape, Zoom in and
            out, Download, Escape, a click outside, Close, focus back; the demo's product shots, a connected tool's
            picture and clip with the project's tool link: the WebM clip plays in place, Enlarge stops the card and asks for the clip from its second, paging, the file cards),
            e2e/routine-run-files.spec.ts (the viewer above the routine sheet, Escape, Close and a scrim click each
            closing only the viewer, and the fitted landscape picture's size and shape),
            src/ui/z-layers.test.ts (the one stacking order and the media viewer on its own layer over a sheet or a
            window),
            server/files-io/range.property.test.ts (the range rules against a byte-slice oracle),
            server/api/attachments.test.ts and server/api/library.test.ts (206, 416 and the access checks on both
            routes), shared/files/sniff.test.ts (MP4 and WebM told from their bytes),
            src/screens/chat/OutputMedia.test.ts (a video loads only near the screen, one that can't play is left out,
            what Enlarge hands the viewer), src/screens/chat/ImageWindow.test.ts (the viewer's own icons, Zoom out disabled, the open picture stays when an earlier
            one arrives and the viewer closes when it leaves),
            src/screens/chat/PictureGrid.test.ts (a tool's one picture), src/screens/chat/markdown/table-cells.test.ts
  Gaps:     a video reaches a chat only as a connected tool's saved file (below): a person can't attach one and the
            agent can't save one itself (MP4 and WebM are not on that list); the demo's Worker
            answers byte ranges for its sample videos and recording (server/demo-video-range.test.ts); CI
            plays only the WebM sample (the MP4's card is checked as far as the browser reading it without
            an error, where that browser says it plays H.264, and the Firefox and WebKit projects run the diagram specs
            only): H.264 playback in real browsers is live QA's

Chat: pictures the agent makes
  Path:     an answer that uses the built-in `make_image`, `remove_background` or `show_images` tool; the demo: "Make four Riviera prints"
            (the third fails), "Make ten Riviera prints" and "Make two Riviera prints and put them on a page" (the
            pictures are material for the page, so the chat draws none of them)
  Selector: the list "Images"; `[data-picture="waiting"|"ready"|"failed"]` on each tile, `[data-light]` while it's covered,
            `[data-arriving]` as the light opens onto it, `canvas[data-drawn]` where the light moves; "Enlarge <name>", "Edit image <n>", "Download <name>", "Retry image <n>",
            "Show all <n>"; the viewer's `[data-viewer-foot]`; the status line's `[data-count]`
  Expected: the rule for the picture-making motion (the places, the light, the count and "Working on your images"): it
            shows only for a picture that will stand in the chat as the answer's own result. Pictures the agent makes as
            material for a file of the same answer (a page, a PDF, a deck; the agent says so on the call with
            `for_file`) get no place, no light and no count, and aren't drawn under the answer: the status line says the
            plain step "Making images for your file" until they're in, the steps list keeps "Made images for your
            file", the file's card is the result (or the picture the agent put them together into), and the pictures
            are drafts from the start: kept with the task, and not in the Library's list. One of them that fails leaves no tile and no Retry while the file may
            still come and once it's saved: the agent is told which and why and says so in its answer; only "Image making isn't set up yet" still shows in the chat, with
            an Admin's link to Settings. If such an answer ends without saving a file that isn't one of those pictures
            (the agent changed its mind, or the file failed), the pictures are drawn under it after all, still, with
            no light over them, so nothing that was made is hidden; that is decided turn by turn, and only once the run is over
            or has gone on to its next turn, because a saved file can reach the chat just after its answer ends. The agent reads the rule in the two
            tools' words and in the images, PDF, slides, Word and visual design skills. A call that doesn't say what
            its pictures are for is drawn as the answer's own, as follows.
            An answer that made more pictures than it delivers ends with `show_images`: the agent names its results, in
            order ("Choosing your images", then "Chose your images"), and every other picture an image tool made in that answer is a
            draft. A picture its own code saved in its folder and it didn't name is no draft: it shows after the results, in the chat,
            the Library and Slack, so the agent is told to delete the working copies it isn't delivering. The choice reaches an open chat as one change, once every picture it names is saved (one the agent made in its own
            folder is saved by the choice, and not again at the end), and a reload reads the same. The results are in the Library and the drafts
            aren't; the agent can still work on a draft in a later answer, and whoever could open the file still can. Naming
            them again replaces the first choice. A result the agent changes afterwards keeps its place with the new picture, and
            the old one is a draft. A picture that comes after the choice shows after the results too. Only this answer's pictures can be named: one that came back
            unchanged from an earlier answer is refused before it's sent, and the earlier answer keeps it. A Stop, or a message sent
            to go now, that comes before the choice is stored leaves nothing of it. With no choice (it was forgotten, the answer was stopped or it failed first) every picture
            counts as a result; so do the drafts of an answer that has nothing else, in the chat, in Slack and in a routine's count. A result deleted from the Library is still the answer's, so no draft takes its place.
            A Slack thread gets the results first, in the agent's order, and no draft or deleted file.
            As soon as the call starts, a place per picture asked for shows under the status line ("Working on your
            images"), at the shape asked for; window light covers each place: sun (moonlight in the dark theme) through
            the two windows of the Inhouse mark onto a wall, past an olive branch moving in one breeze across the grid. Once a
            picture can be drawn, whatever order they come in, it shows where the light falls, then the light opens until
            all of it is lit (3 s), with "2 of 4 ready" at the line's end, counting only the calls still at work. Each picture opens its own place the moment it's
            saved, while the answer goes on: no tile is ever added beside the places. Where the browser says it has no graphics chip to
            draw it with, the light is still and fades off the picture; with less motion asked for it's still and a picture is
            simply there. The line says "Working on your images" only
            while a picture is still to come: once every image call of the answer has shown its places and each place
            has its picture or its reason (or the call was refused), the line says "Thinking" until the answer's next
            step or words, so an answer that goes on to a page, a PDF or a deck never says it works on pictures that
            are on screen; the same in a chat opened or reloaded while the answer runs. A place whose picture's word was
            lost goes once every image call so far was answered (`step.ended`), not at the answer's end. The grid is three to a row, two when the
            answer is narrower than 520 px; one picture alone is at most 380 px wide; past six pictures it folds to the
            first six (four when narrow) with a strip of the newest and Show all, so a picture made later shows there as it comes. On each tile: Enlarge (the whole tile),
            Edit and Download, both always showing, side by side at its foot, on a picture the agent made and on one saved
            any other way (a chart, a copy, a connected tool's photo, an SVG); a video has no Edit; no file card repeats a
            picture. The viewer adds the place in the set ("2 of 3") and "Use as reference" for each still picture, with
            the shape and the model for one the agent made ("4:5 · FLUX 3.1");
            that and Edit attach the picture to the person's next message and put the caret in the box. A picture that
            doesn't come leaves its reason in its place (the model refused it, couldn't make it, took too long, was too
            busy, failed, or "Made and paid for, but couldn't be saved") and, once the answer is over, Retry, which sends "Try the image
            "riviera-prints-7c1e40-3" again." as the person's message: the picture's own name, which the agent was given
            too, so it's the right one among several calls (with "a different description" for one the model refused). Where image
            making isn't set up there's no Retry and no tile: a short line in the list "Images not made" says so, one for
            each such picture, or just one when none of the answer's pictures could be made. The first such line
            says to write to Inhouse support, and an Admin's also links to the switch in Settings ("Open image settings"). No Edit or Retry in a task
            from Slack, in the grid or the viewer. In an answer narrower than 335 px Edit is its pencil alone, without the word. A Stop leaves only the pictures that came. A picture the model made that couldn't be saved (its
            download or its save failed) is paid for all the same, and so is one a Stop cut off after it was made. It
            is kept for 20 hours: Retry, or the same request made again in that task, fetches that picture instead of
            making a new one, and nothing more is charged or asked of a spending limit. It comes under the name its
            empty place had, with the ending of its type, however many tries it took. Once it's saved in the task, every place it
            left empty goes away with its Retry, in that answer and in earlier ones, at once and after a reload; a picture that
            is still missing keeps its place and its Retry. It is given up once its
            address says it's gone, or after 3 tries that failed (a Stop is no try): the agent then says a new one
            costs again, and makes one only when asked. The agent is told when a call only fetched a picture or only
            tried to, so it never says such a call was charged. A
            reload shows the same places, pictures and reasons. Pictures whose price doesn't fit what's left of a spending
            limit (the month's, one answer's or the background job's) aren't started and no place shows: the agent is told
            which limit and that fewer, smaller or cheaper ones may fit, and the answer goes on. On the product every picture
            and cut-out is made through OpenRouter, with the key stored on the brand's AI Gateway, and booked at what
            OpenRouter says it billed. The brand's default model makes them (FLUX 3.1 until an Admin picks another) unless the agent picks one that suits the job better;
            a GPT Image picture may take 2 minutes on Sunburst at Medium or High and on Flare at Extra high or Max, and 4 on Sunburst at Extra high or Max. One call makes at most 5 of the 4-minute ones; with over 4 MB of photos to work from, at most 3 of those and 6 of the 2-minute ones. More are refused before any is paid for;
            on FLUX, a photo over 16.7 megapixels or under 256 pixels on a side is refused before it's paid for, and the agent makes a copy that fits. Muse alone goes straight to OpenRouter over the account's public egress, with a key
            of the Worker's own (OpenRouter refuses Muse through the gateway); on an account without that binding or key no
            Muse picture is started, nothing is charged, no place shows and the agent is told Muse isn't set up and to use
            another model. A refusal of Muse's own key (wrong, out of credits or at its limit) is Muse's alone: the agent
            is told Muse isn't working right now and to use another model, the chat line says Muse's key was refused or has reached its limit and
            an Admin can switch Muse off in Settings > Models (a refusal with no word from OpenRouter only says the picture didn't come
            through), and Settings keeps nothing of it, as a Muse
            picture takes back nothing Settings kept of the gateway's key. An edit with no shape asked for takes the shape nearest to its first picture's that the
            model makes; a masked FLUX edit keeps the picture's framing, not its exact pixel size. A picture's name ends in the
            type its bytes are (.png, .jpg, .webp, .svg), whatever was asked for: neither Nano Banana nor the cut-out can be asked for one. Recraft V4.1 Vector (off
            until an Admin turns it on) makes SVG files: each is cleaned before it's saved (no script, event handler, outside address or
            foreignObject), shows in the grid, the viewer and the Library from the Library's script-free preview route at
            its own shape; an SVG from any other model, or over 5 MiB, isn't kept. Once it's on, asking for a logo, an icon or
            a simple mark goes to it; while it's off, the agent writes an SVG itself
            only when they ask for an SVG, and says a model they named is off and that an Admin can turn it on
  Covered:  e2e/chat-images.spec.ts, e2e/visual.spec.ts (chat-images, chat-images-ten), e2e/api/make-image.spec.ts (the
            product's turn, on a deployment with containers), src/screens/chat/PictureGrid.test.ts (also that
            no stylesheet rule starts Edit's word out unseen or hides Edit until a pointer is over its picture; Edit on a saved
            picture in the grid and the viewer, none on a video or in a task the person can't write in),
            src/screens/chat/made-images.test.ts (also which pictures are drawn: none made for a file, whether the file
            comes before the turn's end or after; all of them when the run ends with no file; one turn's file and
            another's pictures; the not-set-up line; the empty place of a picture fetched later gone, in the same answer and an
            earlier one, while one still missing stays; a place whose word was lost gone once its call is answered), src/screens/chat/status.test.ts (the image step's line ends with its
            pictures: one, several, a second call, a refused one, inside a file's making, made for a file),
            server/do/brand-agent/map-events.test.ts and src/screens/chat/past-words.test.ts (the for-a-file step's
            words), server/mcp/tools/images/tools.test.ts (the call says what its pictures are for, what the agent
            reads back, and each refusal of a choice), server/images/choose.test.ts (the choice: what the Library gains, a second one, a picture changed
            after it, another answer's picture refused, a deleted result still one),
            server/images/choose-restored.test.ts (the choice after a backup and a restore), server/images/own-files.test.ts (a draft worked on in a later answer), server/slack/conversation.test.ts (what a thread
            gets), runner/test/run/session.test.ts (a chosen picture sent before the call and saved once, an earlier answer's refused), server/do/brand-agent/reload.property.test.ts (live and reloaded alike),
            server/do/brand-agent/pictures-live.test.ts (the server's own events, one by one, in the browser's reducer: each
            picture in its place, none of those made for a file, the choice as one change, and none of it after a Stop), e2e/motion/pictures.real.spec.ts (every frame of two
            pictures arriving on the test build; by hand and nightly, not in a PR's run),
            server/images/make.test.ts (what is asked of each model, the day's limit, cost, Stop, a failure at its place,
            what each OpenRouter error reads as, the bytes kept as they came), server/images/make-endings.test.ts (a name that ends in the type of its bytes), server/images/vector.test.ts (an SVG cleaned, its shape and price, which are kept), server/images/owed.test.ts (a picture
            paid for that didn't reach the task is fetched again by the same call and never bought twice, under the
            name it first had; when it is given up; a vector model's SVG the same way, cleaned, and one that can't be made safe never kept),
            server/images/route.test.ts (which way out each model takes, and what a refusal of Muse's own key leaves alone), server/egress/images.test.ts (the request to the gateway, and Muse's own way out), server/model/image-models.test.ts (prices and request shapes),
            server/images/budget.test.ts and server/do/brand-agent/gate.test.ts (little of the limit left)
  Gaps:     a Stop in the moment the choice is being written finds it made: it's whole, and shown. Two choices at the same moment
            can reach an open chat in the other order than they were stored, until a reload. Once every result of an answer was deleted
            and its 30 days are over, its drafts are all it has and show as its results. The pictures of an answer with
            nothing but drafts made for a file show in the chat but not in the Library. Whether the agent names its results when it should is known only from the paid
            eval (evals/images I13, not run yet). Edit on a saved picture (one no image tool made) and its absence in a Slack task are unit-tested only, with
            no browser spec. Whether the agent says `for_file` when it should is its own judgement from the tool's words: no eval
            measures it, so it is only known once seen on house. When it leaves it out, the pictures are drawn in the
            chat with their motion, as before; when it says it for a picture that was the answer and saves another
            file too, that picture is a draft, behind the row under the file's card. A picture made for a file in one answer and used in a
            later one is the first answer's own picture: so too when the agent asks a question between the pictures
            and the file, or a long job makes them in one of its turns and the file in the next. An answer that failed before any words, read again after a
            reload, draws its for-a-file pictures above its file's card (its steps aren't read back then). When one
            answer makes pictures of both kinds at once, the count ("1 of 2 ready") can stand beside "Making images for
            your file". The line says the newest step, so when the agent starts another step beside the image call (a
            script for the PDF), it says that one's words and not "Making images for your file".
            A request that went out and never answered is booked whole and has no address to fetch from, so a new try
            costs again; so does a picture that came inside the answer and couldn't be saved (every model is asked for
            an address), and one whose Worker ended between taking it back and saving it. The Retry button itself
            doesn't say when a new picture would cost again: the agent's answer does.
            No test asks a live model for a picture (it costs money), so what OpenRouter does with a mask, whether a live agent picks Recraft Vector for a logo (evals/images I12, paid, not run yet), how close Recraft Vector keeps to the colors it's given and how long Sunburst takes at Max (2 to 3 minutes in others' tests)
            are only known from its docs; that Muse's way out reaches
            OpenRouter is proven on a deployment only (one Muse picture on house). On an account not set up for Muse it
            is still in the tool's list, so a try with it is refused first.

Chat: the results the agent chose, and its drafts
  Path:     an answer whose agent said which of its pictures are the results, and in what order (`pick` on each file; the
            live event `images.chosen`; demo: "Make Riviera prints and pick the best eight"); a routine run's sheet
  Selector: the list "Images" (the results); `[data-drafts]`: the row's button "Show <n> drafts" / "Hide <n> drafts" and,
            open, the list "Drafts"; "Edit draft <n>", "Retry draft <n>", "Enlarge <name>", "Download <name>"
  Expected: the results show in the agent's order, six first as ever, then any picture it never chose (one made later, one it
            left out). Under them one closed row, "Show 13 drafts" ("Show 1 draft"), with the quiet words "Pictures made
            along the way"; open, the drafts are small tiles with what any picture has on it. A picture that failed goes in with the
            drafts, uncounted, and stays after the results when there are none (none made, or none that can be read: then there's no row). In an answer with no choice nothing changes: every
            picture shows as it was made and there's no row; the same for one stopped before the choice, and for one
            that saved only drafts. A deleted result leaves its place empty, never to a draft, and a deleted draft isn't
            counted in the row; both count in the line that says how many are deleted. Pictures made for a page, a PDF or a
            deck are drafts from the start: nothing shows of them until the file's card is there, then the row comes with it, under the card.
            Live, the grid changes once: it stays as it is until every result can be drawn, 2 s at most, then
            the results take their order and the rest go behind the row. A result that wasn't in that spot fades up where it
            stands (with less motion asked for it's simply there), one that was stays still, and nothing above the grid
            moves. With Show all open the drafts start open. A choice that is the first thing to draw (only pictures
            made for a file, or saved by the agent's own code) waits the same way, with nothing there until then. A second choice
            changes it once more, and only what it moved; a drafts row already there stays still. The keyboard stays on the same
            control of the same picture, or goes to the first result when that picture is behind the row or folded away (only
            focus that shows: after a mouse press nothing is focused, so no tooltip opens). A
            reload, another tab or coming back to the task shows the same at once, with no motion. In the large viewer the
            results are one set and the drafts another, each with its own count, and a picture open through the change stays open.
            A chosen picture no image model made fills its tile at its own shape, as a made one does, once the server has
            its size; without one it's whole inside a square. A routine run's sheet lists the results in order, each with its row, then
            the same drafts row (no Edit there), and "Saved 3 files" leaves the drafts out
  Covered:  e2e/chat-images.spec.ts (every frame of the demo's fourteen pictures: the old order, then the new one, no result
            blank, the grid never gone, nothing above moving, the keyboard kept; the row, axe; the task opened again), e2e/visual.spec.ts (chat-images-drafts: working, settled, closed,
            open), src/screens/chat/made-images.test.ts (who is a result and who a draft at each moment, live and stored),
            src/screens/chat/PictureGrid.test.ts (the wait, what it loads held until drawn, the one change, what fades, a second choice, the keyboard, the row, the strip,
            a saved picture's shape), src/screens/chat/live-to-stored.test.ts (the demo's answer read back),
            src/screens/chat/AnswerFiles.test.ts (under a page's card; a choice with nothing drawn before it), src/screens/RoutineRun.test.ts (a run's sheet)
  Gaps:     the demo keeps an answer's pictures in the page only, so its browser spec opens the task again and doesn't load the
            page again. A draft that can't be read gets a file card among the answer's, as any picture does. A picture the agent
            turned (a phone photo's own rotation) has no stored size, so it's the one in a square. Closing the large
            viewer after the change puts the keyboard back on the picture it was opened from only if that one didn't move. The demo's
            pictures are static files, so that a saved file's loaded picture is reused and not fetched again at the change is unit-tested only

Chat: a file deleted from the Library
  Path:     an answer that saved pictures or files -> one is deleted on the Library page, by the agent's Delete card or by a
            teammate, or restored from Recently deleted (demo: "Make ten Riviera prints", then "Delete three of the
            prints from the Library" and Delete on the card)
  Selector: `[data-files-deleted]`
  Expected: the answer draws nothing of a deleted file: no picture, no file card, no Download, and the side panel closes
            if it showed the file. One quiet line under what's left says how many are gone: "1 image deleted", "3 images deleted", "1
            file deleted" for anything that isn't a picture, "2 images and 1 file deleted" for both. With every file
            gone the line stands alone under the words. A restore puts each picture back in its own place. Both show at
            once in every open tab, in a task that is open or was opened before, and the same after a reload, for
            everyone who can see the task, its owner too, whoever deleted it. The large viewer closes only when the picture on screen goes, and a restore never opens it. The same in a routine run's sheet: the
            count beside Saved Files leaves the deleted ones out. The files brought into the agent's folder for the
            next turn leave out the deleted ones, and a restored one comes back. An answer with nothing deleted looks
            as it did. Who may open a file's address hasn't changed: a task's owner can still open a deleted one they have the
            address of, and nobody else can. A picture that exists but can't be read still has its file card
  Covered:  e2e/chat-images.spec.ts (three of ten, then the rest), e2e/visual.spec.ts (chat-images-deleted),
            e2e/api/library.spec.ts (a teammate's delete and restore reach two tabs),
            src/screens/chat/AnswerFiles.test.ts (the line's words, all deleted, a restore in place, nothing deleted),
            src/screens/chat/made-images.test.ts (no place for a deleted picture), src/state/file-marks.test.ts (every open
            tab and older pages, a page read before the notice, the side panel, the demo),
            src/screens/RoutineRun.test.ts (a run's sheet), server/files-io/store.test.ts and server/api/library.test.ts
            (the history's mark), server/api/routes-wired.test.ts and server/mcp/tools/library/delete.test.ts (a person's and the
            agent's delete name their files all the way to the notice), server/egress/files.test.ts (the next turn's folder), server/api/attachments.test.ts
            (an earlier version of a picture is still served)
  Gaps:     an SVG saved again under the same name still shows as a file card in the earlier answer: its preview comes from
            the Library, which serves only the newest. A delete made while a tab's connection was down shows there once
            the task is read again, but an older page of its history already on screen keeps the file until a reload.
            A reload while an answer is still running can show a file of it that was just deleted until the next reload.
            A delete that lands between a page reading the task and its connection opening shows once the task is read
            again: a new connection hears that the Library changed, not which files.
            The line goes, with the files, when the trash is emptied (up to 30 days)

Chat: a saved file's card
  Path:     an answer that saved a file (demo: "Make a dashboard of this week's numbers")
  Selector: `[data-file-card]` (`data-open` while the panel shows it), its button "Open <name>" (`[data-file-open]`,
            `aria-current` while open), "Download <name>"
  Expected: each file the answer saved is one card under it (one per row, up to 448px): a tile in the type's colour with
            its icon (a page, a sheet, a PDF, a picture, else a document), the name on one line and a quiet line with
            its kind and size ("HTML page · 6 KB", "Excel sheet · 11 KB", "PDF", "Markdown", "JSON", "Text file", "Word
            document", "PNG image", "ZIP file"); a workbook and a PDF the agent saved say how many sheets or pages between the
            two ("Excel sheet · 3 sheets · 24 KB", "PDF · 1 page · 1.2 MB"; hidden sheets aren't counted, as the side panel doesn't
            show them), and nothing when the save couldn't tell; a deck says "Slides · 6 slides · 117 KB" once its preview is ready,
            "Slides · 117 KB · Getting the preview ready" while its answer is live and "Slides · 117 KB · No preview for
            this one. Download it to open in PowerPoint." when none came, and its downloads are "Download PowerPoint"
            plus "Download PDF" once its preview is ready; on a desktop the whole card of a file the side panel shows
            opens it there, with a hover step and a focus ring around the card, and the one the panel shows has a
            sapphire edge and tint; Download is its own button on the right with a tooltip; on a phone, and for a type
            that only downloads, the card has Download alone; a person's own attachments keep the small chip
  Covered:  e2e/file-download.spec.ts (Open from the card, the open card, Download, the kind line of each kind),
            src/lib/file-meta.test.ts (the kind words, the sheet and page counts), runner/test/files/files.test.ts (counting at save,
            unreadable files), src/lib/svg-size.test.ts (an SVG's own size), e2e/visual.spec.ts
            (`chat-side-panel`, light and dark)
  Gaps:     the title is the file's name: a page's own `<title>` isn't read for it; no sheet or page count for a
            person's attachment, a Library copy, a file saved before counting began or one a connected tool made

Chat: side panel (desktop)
  Path:     a chat -> ask for a page or a sheet (demo: "Make a dashboard of this week's numbers"; "... uses a CDN
            library"; "Save the numbers in every format" for a workbook, a PDF, Markdown, JSON and a text file) -> the
            panel opens beside the chat; or a saved file's card -> Open <name>
  Selector: `[data-side-panel]` (region "File: <name>", `data-full` at full screen), its frame "Preview of <name>",
            `role=note` (the outside-load note), the radio group "Sheet" (a workbook's sheets), `[data-pdf-view]` and
            its `[data-pdf-page]` groups "Page N of <name>", `[data-panel-markdown]` (article "<name>"),
            `[data-panel-code]` (region "Contents of <name>", `data-highlighted` once coloured), `[data-panel-note]`,
            separator "Resize panel", `[data-panel-header]`, a PDF's group "Pages" ("Previous page", "Next page", `[data-pdf-at]`), buttons "Full screen" /
            "Exit full screen", "Download <name>", "Close"; the card's button "Open <name>"; `[data-preview-loading]`
            while a file loads
  Expected: the panel sits flush beside the chat at full height, edge to edge, with no radius or shadow; its header is a
            plain type icon and the file's name (its card in the chat says the kind and size), level with the chat's
            title in the top bar, then Full screen, Download and Close as bare glyphs, with no line under it; the footer's words sit in the middle;
            Download's tooltip says "Download", Exit full screen's names Esc, Close has none; a deck's Download opens a menu of
            PowerPoint and PDF, each with a line on when to pick it ("Download PowerPoint", "Download PDF" by name);
            while any file loads (a page, a sheet, a workbook, a PDF, Markdown or code) the panel shows the app's
            loading look (the mark and "Loading…", as on first open), never a blank grey box; a file the panel shows (an HTML page, a CSV or Excel sheet, a PDF, a Markdown file, or JSON, code or plain
            text) the agent saves opens as the right half of a split beside the chat by itself, only for a live `file`
            event of a turn a send from this tab asked for (a question, a Regenerate or an edit), in the chat the person
            has open on the Chats page, on a desktop, once per file id; an answer that saves several opens it on its
            first, and a later answer's file takes its place; never for a chat's history, a turn this tab follows after
            a reload or another tab's question (a followed run replays its frames from the first, which can't be told
            from live ones), a phone, another chat or another page; closed (Close), it stays closed for that file; the
            file's card ("Open <name>", desktop only) opens it again. After a reload the chat's history names the files
            each of its turns saved (route 24's `files`), so the same cards (Open and Download), and a saved picture
            under its answer, come back as they were live, each once (a turn read on two history pages, or a run
            followed after the reload, adds none twice), and the panel still doesn't open by itself; a file deleted from
            the Library since keeps its chip (its chat's owner can still download it, route 41), and its page preview or
            picture, read from the Library, says "Couldn't load the preview. Download it instead." or hides, as it does
            live. The split: the panel runs the window's full height from the page's column to the window's right edge
            (the top bar stays over the chat), separated at rest by a full-height 1px `border` hairline (the handle);
            at full screen the panel carries its own left hairline (`border-l`); the split is one
            react-resizable-panels group with the sidebar and the page's column (`src/shell/split.tsx`, shadcn's
            Resizable), always mounted, so the chat isn't remounted as the panel opens; a handle on that edge (a
            soft `border-strong` line on hover, a stronger `faint` one while dragging, an ink line on keyboard focus) drags it, even across the page in
            the frame, and takes the library's keys: ArrowLeft (wider) and ArrowRight (narrower) by a twentieth of the
            window, End (the panel at its narrowest, 360px) and Home (the chat at its least); its `aria-valuenow` is the
            chat column's share in percent; the chat always keeps 380px; the panel keeps its pixel width when the window
            resizes; it opens at 65% of the room beside the sidebar (772px at
            1440), wider than the chat, and once a person sizes it that width is kept in this browser instead (only a resize of
            the panel itself keeps it: a drag on the sidebar's handle never saves the panel's fitted width). When that
            width leaves the chat less than 380px beside the sidebar (a mid-size window, say 1100px, or a window
            narrowed with the panel open), the panel narrows instead (never under 360px, `splitWidths`), and only then
            the sidebar (never under 200px), and it widens back to its kept width as the window does (`fitWidths`); the
            split never drops the sidebar to its rail on its own, and a resize keeps only the width of the pane whose
            handle was used, at once (a drag that carries on into the pane beyond never changes that pane's kept width). Full screen
            covers the chat (top bar and composer hidden and out of the tab order, kept as they were) up to the sidebar,
            which stays; Exit full screen, Escape outside the page's frame (a window or a menu takes its own Escape, and
            a key in the frame stays the page's) or Close bring the chat back. Full screen belongs to its file: the
            panel opening another chat's or another file's (by hand or by itself) opens beside the chat. In a window too
            narrow for the sidebar (or its rail), a 380px chat and a 360px panel (761 to 939px with the sidebar out),
            the panel shows at full screen with no Full screen button, Close the only way back, until the window has
            room again. A page shows in the Library's `PageFrame` from route 172, edge to edge, and the person can use
            it as any page: its sandbox (`PAGE_SANDBOX`, the frame's attribute and the route's CSP alike) is
            `allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads`, never
            `allow-same-origin`, `allow-top-navigation` or `allow-modals`, under the preview's policy (`PAGE_CSP`: the
            listed CDNs, cdnjs and Tailwind's, and Google Fonts load, storage lives in the page's memory, an Export
            button saves its file; dialogs and print do nothing; `connect-src 'none'` and `form-action 'none'` still
            stop every fetch and post; a link
            meant for a new tab opens there as an ordinary tab); no new route, Bypass or `srcdoc`; a sheet is the app's
            own table (quoted commas, line ends and doubled quotes kept in their cells, the first 500 rows with "Showing
            the first 500 of N rows. Download to see all." past them, else "N rows"); an Excel workbook (`.xlsx`) is
            read by SheetJS in a worker, off the page's thread, as a tab per visible sheet (a hidden sheet isn't shown)
            with the same table and line, each cell as Excel shows it (its number format kept: "$9,120.00", "1.6%", "Nov
            7, 2026"), never its formula, a formula the file holds no value for (as the agent's own workbooks can) marked
            "Not calculated" with a line under the table to open the file in Excel, only its first 50 columns read ("Showing the first 50 of N columns."), and a
            workbook over 8 MB, or over 64 MB once unzipped, says it's too large and points to Download, as does one
            whose zip headers could make the reader unzip more than that (a local header that disagrees with the
            central directory, a zip64 size that disagrees with the directory, or an entry that claims no bytes but
            holds a non-empty stream; a zip64 size that matches the directory or fills its 32-bit sentinel, and an
            empty deflated entry, are read, and an entry written with a data descriptor, as LibreOffice does, is read
            by its directory's sizes), and one the reader can't finish in 10 s says "Couldn't load the sheet."; a PDF is its pages at the panel's width (PDF.js
            through react-pdf, from the file's bytes, no WebAssembly, no links or form fields, its character maps and
            standard fonts from the app's own `/pdfjs/` files), its text selectable, each page drawn as it comes near
            the view, straight on the card (a deck's slides each in a frame), the first 50 pages ("Showing the first 50
            of N pages. Download to see all." past them), under them "Page N of M" between Previous page and Next page,
            which follows the scroll and takes a step at a time to the last page (one page says "1 page"), a PDF with a password says so and points to Download, a broken one says "Couldn't load the PDF." (also one that opens but whose first page can't be read),
            and one over 32 MB says it's too large without being fetched; a Markdown file is a page of text (the app's
            renderer, its file look: a page's type with the chat's link rules, so a link to a host the brand lists for
            web fetches opens in a new tab, any other address shows as text, and no picture loads), its first 256 KB
            ("Showing the first 256 KB. Download to see all."); JSON is laid out two spaces deep (as it is if it doesn't
            parse) and, with code and plain text, shows with line numbers, coloured by the app's highlighter (Shiki, one
            module with the chat's code blocks) when its language is known (a line past 2,000 characters, or a text past
            50,000, stays plain); these read the first 2 MB and show the first 5,000 lines ("Showing the first 2 MB." or
            "Showing the first 5,000 lines.", then "Download to see all."); each of those views is its own chunk, none
            in the first load (`scripts/check-product-build.mjs` part 11); pictures never open in the panel (they
            enlarge under their answer); DOCX, PPTX and every other type stay a download; a page whose saved text names
            an outside address it would load as it opens (a script, a style sheet, a picture, a frame, media, an outside
            `url()` or `@import`; never an `<a href>` link, an inline script's text, a `data:` picture or an address
            under a source the preview's policy lists, `PAGE_SOURCES`) shows "This page tried to load something from
            the internet that Inhouse blocks." above the frame, read from the saved
            page through the same route (the frame's CSP is what blocks; the note only says why part of the page is
            missing); the press on a file card that opens the panel starts its file's read and loads the panel's chunks
            at once (a mouse or pen as its main button goes down, a touch on its tap, so a scroll reads nothing; a read
            that fails before the panel takes it is dropped), and the view takes that read (`panel/early-read.ts`), so the read no longer waits for the chunks;
            one press reads the file once (the click after a mouse press starts no second read once the view has taken
            the first; Try again, or the file opened again after a press on another, reads afresh);
            the panel has Full screen, Download and Close; a read of the file that fails, or doesn't answer within 30 s
            of its start (from the press for a read the press started; `PANEL_READ_DEADLINE_MS`, so no read can hold
            "Loading…" longer, whatever it waits on), says "Couldn't load the sheet (PDF, slides or file). Try again, or download it instead."
            with Try again, which reads it again, and a file that can't be shown once read (a broken PDF, a page with no
            address) says "Couldn't load the PDF (page or file). Download it instead."; on a phone nothing changes (the chip downloads, decision 0031)
  Covered:  src/state/pane-width.test.ts (`splitFits` at the edges; `splitWidths` as a property: everything fits, each
            pane keeps its least, the panel gives way first; `fitWidths`: no fit with the rail, a closed or forced panel or a
            window under the split's least, a narrowed panel widening back, and a fit that asks for no other), src/state/side-panel.test.ts (the opening rule as a
            table, full screen kept only for its own file, once per file, an answer's first file, the chip; on the store
            with the demo agent: this tab's question opens it once and closed it stays closed, a file another tab's
            question saved, replayed when this tab follows the run, doesn't), src/screens/chat/files.property.test.ts
            (the chips after a reload: live events, history pages with a turn on two, and a followed run's replay give
            every turn the same files, each once), src/state/history.test.ts (the demo's saved files come back with its
            history as the live view had them; two pages sharing a turn), server/api/chats.test.ts (route 24 names its
            page's turns' saved files, oldest first: a superseded one stays its turn's; a pending one, an attachment or
            another chat's never shows), e2e/real/chat-files-reload.spec.ts (test build: a live answer's page, sheet and
            picture, then a reload: the chips and the picture are back, the panel stays shut, the chips open it),
            e2e/real/chat-file-counts.spec.ts (sandbox container: a 3-sheet workbook and 2-page PDF made with openpyxl
            and reportlab show "3 sheets" and "2 pages" on their file cards live and after a reload),
            src/screens/chat/panel/outside.test.ts (what counts as an outside load), src/screens/chat/panel/use-read.test.ts
            (a failed read offers Try again, which loads and reads it again; a file that can't be shown offers only
            Download), src/screens/chat/panel/early-read.test.ts (a press reads ahead once what a view reads whole, the
            view takes it once, another file's view never does, one that failed untaken is dropped, the click after its press
            starts no second read; a read that never answers fails at the deadline, timed from the press, and an untaken
            one is dropped then; it imports nothing Today's first load holds),
            src/screens/chat/FileCard.test.ts (a touch going down on a file card starts no read, its tap does; a mouse's
            main button going down does, another button doesn't),
            src/screens/chat/panel/csv.property.test.ts (the CSV reader round-trips quoted fields over every line end,
            with a byte order mark and a final line end, and keeps only the first rows while counting all),
            src/screens/chat/panel/xlsx-read.test.ts (formats kept, a formula's value, one with no stored value
            marked while a stored 0 stays 0, hidden sheets left out, an empty sheet, a broken file, a stray cell far
            to the right read only to 50 columns; property: the first rows read back and every row counted, from
            workbooks SheetJS writes), src/screens/chat/panel/xlsx-run.test.ts (too large zipped, unzipped or a
            mismatched zip64 size, local headers that disagree with the directory, an entry that claims no bytes,
            zip64 extras that agree, an empty deflated entry, one written with a data descriptor read by its
            directory's sizes, not a zip, the reader's deadline; property: the zip size read never throws),
            src/screens/chat/panel/text-cut.test.ts (the line and Markdown caps; property: the lines kept are the
            file's own), src/screens/chat/panel/too-large.test.ts (a PDF over the cap isn't fetched),
            src/screens/chat/panel/PdfView.test.ts (a PDF whose first page can't be read says so),
            src/screens/chat/markdown-links.test.ts (a saved file links only to listed hosts), src/lib/highlight.test.ts
            (fence and file names to grammars, token kinds, a long unterminated line stays plain and fast; property: the
            highlighted text is the code, every language), src/state/side-panel.test.ts (the kind of each type),
            src/agent/http/library.test.ts (the preview address), e2e/file-download.spec.ts (the demo: the page opens by
            itself in its sandbox, the sheet saved with it doesn't take its place, Close then the card opens it again,
            the CSV as a table, the picture enlarges; the workbook opens by itself, its two sheets and not the hidden
            one, formats kept; the PDF's two pages and their text; the Markdown page, its listed link in a new tab and
            an unlisted one as text; a locked and a broken PDF; the JSON laid out and coloured; the text file; the split
            edge to edge, 65% of the room at first, a drag both ways across the frame, the chat's 380px, the keys, the width kept
            on reopening; Full screen up to the sidebar, Escape in the frame kept by the page, Escape outside and Exit
            full screen, Close at full screen; at 1100px the sidebar keeps 252px and the chat 380px, on opening and after a resize; a
            hover and a click inside the demo page; the CDN page: its chart library comes from the CDN with no referrer
            and draws, its sort kept in localStorage and its Export CSV work, its logo from an unlisted host is blocked,
            the note says so and no request reaches that host; a link in a page with no target opens a new tab, a
            `download` link saves), src/state/pane-width.test.ts (the saved width read,
            clamped and kept; blocked storage), server/api/library.test.ts and e2e/api/library.spec.ts (the route's
            sandbox), e2e/library.spec.ts and e2e/real/html-preview-sandbox.spec.ts (the frame's sandbox),
            e2e/visual.spec.ts (`chat-side-panel`: the page and the sheet, light and dark, 1440),
            e2e/live-scroll.spec.ts (the panel opening by itself while the answer's words are still being revealed,
            after the reader moved off the question: the view holds, the row they were on stays in view)
  Gaps:     the demo forgets a chat started in it when the page reloads, so the reload's chips are proven on the test
            build only (e2e/real/chat-files-reload.spec.ts, its stored turn played by the spec); a turn this tab didn't
            send (after a reload, or another tab's question in this chat) never opens the panel by itself, even for a
            file saved after this tab joined: telling live frames from the attach's replay needs the attach's last seq
            in the client, not done; a long job's continuation turns are the server's, so a page one of them saves never
            opens by itself (its card does); the outside-load note is read from the saved text in the browser, not
            marked at save, and an address under a listed source counts as loaded whatever loads it (a frame or a video
            from a listed CDN is still blocked, only not explained); the preview's stamp (never stored) has a rule so a link
            with no `target` opens in a new tab and an in-page `#` or a `download` link stays (e2e/file-download.spec.ts);
            the demo's page has no link; with `allow-popups` a page can open an
            outside address in a new tab after a click, carrying what the page itself shows in the address (no cookie,
            storage or app data: the frame's origin stays opaque)

Chat: a deck's PDF preview in the side panel (desktop)
  Path:     a chat -> ask for slides (demo: "Make this week's numbers into slides") -> the deck's card says the preview
            is being made, then the panel opens on its PDF preview; or the card -> Open <name>
  Selector: `[data-file-line]` on the card, with "Download PowerPoint" and (once the preview is ready) "Download PDF";
            in the panel `[data-pdf-view]`, `[data-pdf-page="N"]` (group "Page N of <name>"), the group "Pages" ("Page 1
            of 6"), the header's one "Download" button, whose menu holds "Download PowerPoint" and "Download PDF"
  Expected: when the agent saves a `.pptx` (made as before, unchanged), the runner converts it to PDF with LibreOffice
            (pre-flighted, sandboxed, no network) and keeps the PDF beside the deck (never a second card); the card
            reads "Getting the preview ready" while the answer is live, then "Slides · N slides · size", and the panel
            opens by itself as it does for any file it shows, in the PDF viewer as is (every slide a page, the viewer's
            own page note, nothing more); the card and the panel both offer Download PowerPoint (the deck) and Download
            PDF (route 174, named after the deck): the card as two buttons, the panel's header as one Download glyph
            (the same as Full screen's and Close's family and size) with a menu of the two (the button stays enabled
            while a download runs and the items wait, so focus comes back to it after a pick); a deck with no preview (refused, failed, a Worker below protocol v8)
            keeps its card with "No preview for this one", Download PowerPoint only, and doesn't open in the panel
  Covered:  e2e/file-download.spec.ts (the preparing line, the count, the PDF in the panel, both downloads from the card
            and the panel), src/lib/file-meta.test.ts (the three lines), src/state/side-panel.test.ts (a deck opens only
            with a preview), server/files-io/preview.test.ts (the preview PUT, the ledger's word, route 174),
            runner/test/files/convert.test.ts (the pre-flight, the sandbox's command line, the private copy),
            runner/test/files/files.test.ts (sent after the deck, its pages or null), runner/test/run/audit.test.ts (v8
            only), the container probe `deck-preview` (a python-pptx deck converted in the image; one with macros
            refused)
  Gaps:     no CJK font in the image (such text shows blank in the preview); a phone has no side panel, so a deck there
            only downloads

Lists while read, after a failed read (U-03, U-04, U-05)
  Path:     Today, Approvals, Skills, Routines, Activity, Library, All tasks, the bell, a chat, a routine, the trace
            window
  Selector: `[data-list-loading]`, `role=alert` "Couldn't load …" with Retry, `[data-chat-loading]`,
            `[data-runs-loading]`
  Expected: Today never shows the day-one screen while its tools, cards or routines are read (its skeleton does); a
            page's "nothing here" words show only when its own list is read and empty; a failed read says so with Retry,
            and Retry reads it again; the bell shows two quiet skeleton rows ("Loading notifications" to a screen
            reader) while its list is read; the composer shows no "No model yet" while models are read and none is known
            (Send waits; models already known, as in the demo's Loading scenario, send as usual), and says "Couldn't load
            your models." with Retry when they can't be read; the sidebar says "Couldn't load your tasks." with Retry; no
            page says the spending limit is reached before the usage is read; a settings page shows the counts and
            choices of its lists (members, saved lines, skills, models, this month's spend, the change history's "No changes
            yet") once they're read, and Notifications keeps its own page while the tools are; Activity
            says when today's drafts couldn't load; a link to a skill or a file keeps its address while the list can't
            be read, and Retry opens it; a stored chat, and a
            chat the address names that the list doesn't hold (yet), shows a quiet loading state in the thread's rhythm (a
            question, a steps line, three lines of text) from the first frame after the open until its history is in,
            never the new-task screen (nor while its first turn is still to begin: nothing is stored yet, and its run has shown
            nothing), and "Couldn't load this task. Try again" when nothing could be read; a link to a
            chat the server doesn't have, or that was deleted since, keeps that loading state while the app says
            "That task isn't available" and moves on to the newest chat (its rows never show); a chat Recent tasks
            still lists whose read finds it gone shows "Couldn't load this task. Try again"; a part of a type this
            tab's build doesn't know (a tab left open across a deploy, or a task read after a rollback) is one quiet line
            in its turn, "Reload to see this part" with a Reload button, stored or as it arrives live, and the rest of the
            task (or, for a tab open across a deploy, of a routine's run) shows as ever; a known part with a bad shape
            still fails the read, and is skipped live; a routine's Last runs has a small skeleton; the trace window opens at once with "Loading the steps…", and a
            failed read offers Retry (not kept for good); an answer's steps are read when its row comes near the view;
            Activity's empty words show only when neither its action rows nor its lines show anything
  Covered:  src/App.sweep.missing.test.ts (every page with each of its answers held, failed and given again: nothing false,
            and Retry brings the page back), src/App.sweep.test.ts (every page over every kind of answer the server may
            give: no crash, broken value or raw code), src/state/derive.first-day.test.ts (incl. a property over list states), src/screens/chat/traces.test.ts,
            e2e/real/list-states.spec.ts, e2e/activity-empty.spec.ts, e2e/no-persona.spec.ts (the bell's skeleton and a
            send in the Loading scenario); a gone or deleted chat: src/state/chat-known.test.ts, src/state/chat-open.test.ts,
            e2e/real/start-errors.spec.ts; a first turn still to begin: src/screens/chat/fix-opens.test.ts;
            a part this build doesn't know: src/agent/http/chat-client.test.ts, src/agent/http/routines.test.ts,
            src/agent/http/socket-client.test.ts (live), src/screens/chat/unknown-part.test.ts
  Gaps:     after the server is rolled back, a routine's run that holds a part the older server doesn't know still shows
            "Couldn't load this run": that server refuses the part itself (#2746)

Chat: near and at the spending cap (S-45)
  Path:     the demo (Cap reached) -> any chat -> Send; product: a brand with little of its monthly cap left
  Selector: the cap notice and the turn's error line
  Expected: at the cap (less than the $0.25 start hold left) the question gets the notice "Your team has reached its
            spending limit." and is cancelled with "Your team has reached its spending limit, so this answer didn't
            run." (demo and server alike); with no monthly limit set, the notice is "No monthly spending limit is set."
            and the question is cancelled with "No monthly spending limit is set, so this answer didn't run. An admin
            can set one in Settings > Spending." (a limit reset while an answer runs ends it with "so this answer
            stopped", and a picture tool then says no picture can be made until an Admin sets one); with some cap left, a step whose `max_tokens` worst case doesn't fit is sent
            with `max_tokens` clamped to the room left (down to 2,048, priced at the clamped value; never a step that
            can run web search), and a step sent clamped shows the notice "You're close to your spending limit, so
            this answer may be cut short." once in the turn, and a step that can't fit even then, or an answer the clamp cut short whose every
            continuation was cut too, ends the answer with "There isn't enough left of this month's spending limit for
            this model, so this answer stopped. Pick a cheaper model, like Fast, and ask again, or an admin can raise
            the monthly spending limit in Settings." when the person's turn is in a mode above Fast and the brand
            has Fast on, on a weaker model than the turn's, else "There isn't enough left of this month's spending limit, so this answer stopped. An
            admin can raise the monthly spending limit in Settings." A step held on its rough size goes out while the
            ledger raises the answer's hold beside it; when the limit refuses that, the step is stopped and booked at
            its worst case, and the answer's later steps are checked before they go out, so a team passes its limit by
            at most one step per running answer
  Covered:  e2e/memory.spec.ts and e2e/no-persona.spec.ts (demo at the cap), src/screens/chat/view.test.ts and
            src/screens/chat/history.test.ts (the words, the close-to-cap notice), src/agent/contract/agent.contract.test.ts (the mock's cancel),
            server/egress/model.test.ts, server/egress/model-close.test.ts, server/egress/spend-hold.test.ts and
            server/do/brand-agent/gate.test.ts (the clamp, the close-to-cap notice, the cap's cut and the hold at a
            tight cap through settlement),
            server/do/brand-agent/cheaper-mode.test.ts, server/usage/ledger.test.ts (headroom),
            runner/test/run/max-tokens.test.ts (the real CLI on a cut answer); the step sent beside its hold:
            server/do/brand-agent/admit-model.test.ts, server/do/brand-agent/admit-model.property.test.ts and server/egress/admit-one-call.test.ts
  Gaps:     the demo has no scenario for the near-cap failure words; a helper's call isn't clamped while a sibling holds
            money (it waits for the sibling at admission); a step clamped to the room stays clamped when another answer frees
            money between the room read and its hold

Chat: the model service refuses or can't measure a step
  Path:     product: any task, while the model service is refusing or not answering
  Selector: the turn's error line
  Expected: a step goes out only when its size is known: from its bytes when they fit the 650,000-token limit, else from
            the model service's own count. Only a step whose count is over the limit says "This task is too long for the
            model to read. Start a new task to carry on." When the count is refused and the bytes don't fit the
            limit or the room left for the turn, the step ends with the model service's own reason; a refusal about our
            credit, billing, spend limit or key says "The model service isn't taking requests right now. Try again
            later." and nothing about the account. A step, or its count, at a spend limit ends at once and isn't sent again;
            at our AI Gateway's own limit it says "The service's spending limit is reached, so your Inhouse agent can't
            answer right now. Write to Inhouse support at ...", alone, without the engine's "API Error: 400". A request the
            model itself declines never moves to another model: it's asked once more on the same one. When that ends the turn,
            the task says "The AI model declined this request. Try rephrasing it, or start a new task." (for a turn nobody
            typed, a routine's or a follow-up's, only the first sentence) above "Your Inhouse agent couldn't finish this
            answer.", and the steps so far are charged; a turn that goes on and answers says
            nothing about it. Any other rate limit is sent again by the engine. A count that's rate
            limited, down or unreadable is sent again by the engine, and ends with "The model service didn't answer. Try
            again in a moment." only when that keeps failing. Nothing is held or charged for a step that didn't go out, or
            for one refused before the model ran: the model service's own error, or a 401, 402, 404, 413 or 429 from it or
            the gateway. An error that can follow a finished answer (a 5xx, or a 400 or 403 that isn't the model service's
            own) is charged at the step's worst case
  Covered:  server/egress/count-answers.property.test.ts (every count answer at sizes on both sides of the limit),
            server/egress/admit-one-call.test.ts, server/egress/model.test.ts, server/egress/model-close.test.ts (every
            status and body, and the gateway's spend limit), server/do/brand-agent/map-events.test.ts (our limit's sentence alone, a declined request's sentence), runner/test/run/model-refusal.test.ts (the
            real CLI stays on the turn's model), server/do/brand-agent/gate.test.ts (a declined turn's end and its spend)
            and server/egress/spend-hold.test.ts (a turn refused 11 times)
  Gaps:     the engine shows the others after its own "API Error: <status>"; the demo has no scenario for them; a store check
            that failed this way doesn't run again by itself

Chat: empty chat tool status
  Path:     New Task with no messages
  Selector: copy and action under "What should we work on today?" (`[data-new-task]`). On a computer the approved board
            (NewTaskFinal): the title (32px, 1.15, -0.028em), 12px, its line (15px), 26px, the composer, 22px, the ideas
            (`[data-pick-label]`, the fan, the hint), one group centred in the room under the top bar (60px more at its
            foot, as the board centres it under its 38px header), in an 880px column. On the phone the title, 8px, its
            line, 24px, the composer, 20px, the sample questions, the free height split 2:3 (decision 0031, frozen)
  Expected: "I can work in ..." names the tools the composer's menu lists (built-in, then connected by address): all of
            them up to four ("I can work in Shopify, Klaviyo and Gorgias."), else the first three and "and N more of
            your tools.", where "N more" is a link that opens Tools (`workInLine`). On a computer, with no tools
            connected: "No tools are connected yet. Connect tools"; connected and none readable: "I can't read any of
            your tools right now. Manage tools", each link inline and underlined (no outline button, no logos in the
            line); while the tools are read, no line (its height kept); if that read fails, no line. On the phone, tools
            that exist but can't be read use the composer menu's message and offer Manage tools; Connect tools is only
            for when no tools have been connected
  Covered:  src/screens/Chats.test.ts, src/state/derive.work-in.test.ts, src/state/new-task-ideas.test.ts,
            e2e/conversation.spec.ts (five tools: three named and "2 more" opens Tools), e2e/new-task-fan.spec.ts

Chat: New Task's ideas (the card fan)
  Path:     New Task with no messages, on a computer -> under the composer
  Selector: the label row `[data-pick-label]` (sparkle, bold label, muted note, then with more than one set the quiet
            counter `[data-pick-count]` ("1 of 3", `aria-live="polite"`) and Shuffle "Shuffle, show other ideas"; the
            row is 30px either way), the fan `[data-pick-fan]` (each card `[data-pick-card=<kind>]` in a `[data-pick-slot]`), the hint
            `[data-pick-hint]` (`aria-live="polite"`); src/screens/chat/PickFan.tsx, the set from
            src/state/new-task-ideas.ts (`newTaskIdeas`), the cards from src/state/new-task-sets.ts, the texts from
            shared/picks.ts, the hint and counter words from src/screens/chat/fan-words.ts; every mark (sparkle,
            Shuffle, grip, arrows, topic tiles, the routine's clock) is an `<Icon>` from `DRAWN_ICONS` (`pick_*`); the fan and its cards load on demand (src/screens/chat/fan-chunk.ts, read ahead at idle),
            not with Today
  Expected: the state from its real trigger (HANDOFF-newtask §6): picks (readable tools and route 57's `picks`: "For you ·
            Picked from your tools this week", the day's 4 questions and a routine, Shuffle walks the sets; a set with
            any card (a lead, a topic or a routine) needing a tool paused or disconnected since is left out, and with none
            left the starter set shows), starter
            (readable tools, no picks yet: "Your own picks come after the first check", each tool's template whose fact
            says what it reads, and a routine), Shopify only ("Picked from your store this week" for the day's leads, or
            "Questions for your store" when the starters fill the set, topic tiles instead of one logo five times, the
            composer's Shopify logo alone), none ("To get started · No tools needed for these",
            Connect Shopify in the middle, no routine), unreadable ("While your tools are off · These work without
            them", Reconnect <tool> first with when its login failed, or Resume <tool> when paused, no routine), paused
            (the paused notice over the composer, `role="status"`; the label row and cards at 42%, `inert`; hint "The ideas
            come back when an Admin resumes the agent."; a lost connection or another notice over the composer fades them
            the same way; the hint itself stays readable). Which tools are readable is one rule for the demo and the product
            (`vendorTools`, src/state/derive.ts): a built-in tool connected and live, or a connection by address that
            works, by its vendor (the product keys those `mcp:<slug>`, so the vendor is the logo Tools shows); a stopped
            one names the fix (Reconnect, or Resume when paused; a lost login wins over a pause), and its card draws the tool's mark as Tools does (the vendor logo, its own icon or its initials), never a logo file named by its `mcp:` key. While the tools are read, or the fan's code loads: the title
            and composer with five empty card slots; the reload frame draws the same slots. Cards: 202 x 232, radius 22, 206px apart (closer in a narrow window), each
            `translateY(|d| x 12px) rotate(d x 1.8deg)` from the middle one, the strongest in the middle; the `today-slab`
            face; a 22px tile (`LogoTile` or the board's topic glyph), the tag, the question (16px, 600),
            the fact (12.5px), a divider, the time and a round arrow. The tag stays on one line, the question takes up to four and the fact what that leaves (four, three or two), each ending in an ellipsis, so the foot always shows; a card with anything cut says it whole in a tooltip. A lead that joins two tools (`also` on the card)
            shows both logos, the second tucked 7px under the first on a card-coloured ring, and shows only while both
            tools read. The sales change says its direction and a whole percent from the fact's two figures ("Why did
            sales drop 12% this week?" over "Sales dropped 12%: $16,210 against $18,420."), never "100.0% change"; a
            fact without two figures keeps its words and the question's percent is rounded. A tool connected by address
            gets its own card from the name and "What it's for" line an Admin saved, from the check's picks (in the demo
            too: Normal, Quiet day and Busy morning include Larkdesk's card from its saved line) and, before the first
            check, from its description (the same line). The routine stays last. Hover lifts a card 14px and straightens it, the
            arrow turns primary. Click, Enter or Space puts the question in the composer, focused, the caret at the end
            ("In the composer. Edit it, then send."; the routine: "... Send it and we set up the routine together.");
            clearing the composer puts the first hint back, and words typed after it keep it;
            a card doesn't drag: a press that moves and ends on the card is still a click. Typing
            your own words fades the label row and fan to 38%; clearing brings them back. Shuffle gathers and deals the
            next set 60ms apart, and its counter follows ("2 of 3"), back to "1 of 3" after the last. Connect and Fix open Tools (Fix at the tool's page). A card never sends
            by itself. Each card is one button named "<tag>: <question>"; a card
            reached by the keyboard sits over its neighbours. Reduced motion: no deal or lift. The empty list of chats offers the same set's 3 strongest questions as chips
  Covered:  src/state/new-task-ideas.test.ts (each state's trigger, the two fixed mismatches, Shopify's topics, every
            set fits the fan, picks that outlive their tools, strongest-first and an empty set, the sales change said
            plainly, a two-tool lead, a custom tool's card),
            src/state/vendor-tools.test.ts (the product's `mcp:` connections: readable vendors, starters, picks and the
            fix), src/screens/chat/pick-tool.test.ts (the fix card's mark and Resume or Reconnect, one or two logos),
            src/screens/chat/fan-words.test.ts (the counter wraps, the hint resets), server/today/picks.test.ts (no picks once the store is gone), e2e/new-task-fan.spec.ts (each state in both themes with geometry and
            shots, click, keyboard, hover, a press and drag that does nothing, Connect and Fix, the typing fade,
            Shuffle, its counter, the hint reset, paused, reduced motion, the longest words keeping the foot inside and read whole in the tooltip), e2e/new-chat-reload-layout.spec.ts (the slots and cards in every frame,
            the composer steady), e2e/visual.spec.ts and e2e/a11y.spec.ts (`chat-empty`, `chat-empty-starter`,
            `-shopify`, `-none`, `-unreadable`, `-paused`)
  Gaps:     Send turns the blank page into the chat (the first send opens it), so the board's "Asked. The answer opens
            in a new chat." line has no page to show on; the hint copy for a lost connection and for other notices is
            this build's ("The ideas come back when the connection does.", "... when the agent can answer again."); no
            spec drives the spending-limit or connection-lost fade (no demo scenario shows those notices on a blank
            New Task); Today's no-card scenes read the same picks in their own build. No lead kind joins two tools yet
            (the server's leads each read one), so no card carries `also` and no spec shows two logos

Chat: New Task's composer
  Path:     New Task with no messages -> composer
  Selector: `[data-composer][data-composer-flex="open"]`, the field "Message Inhouse"
  Expected: on a computer, the box that opens (today.md "Today: the composer that opens"), held open: 110px, radius 24,
            + outlined, the tools stack the agent reads (none when it reads none), and focus leaving or Escape never closes
            it; one 720px composer width (`--app-composer-width`) on Today, a blank New Task and a started chat, centred
            under the chat's 880px message column (which keeps its width), even when the picked cards widen the column;
            the field grows with its text to the same 8-line cap as the chat's field, past the cap scrolling with the
            fade, and shrinks back to the open height when its text is cleared with focus kept; the reload frame is the
            same 110px box. Its first send turns it into the chat's box (the same element,
            focus kept). An open chat keeps the chat's box (720px); the phone keeps its box (decision 0031)
  Covered:  e2e/composer-flex.spec.ts (also a long paste at 1280 and 1440 on Today, a blank New Task and a started chat),
            e2e/new-chat-reload-layout.spec.ts

Chat: the mode picker
  Path:     the message box on Today, a blank New Task or a task -> "Model: Smart"
  Selector: `[data-composer-model]`; the pop-up is the dialog "Model" with `[data-mode-switch]` (a radio group "Model"),
            `[data-mode-pill]` and `[data-mode-glass]`
  Expected: on a computer, one small switch: Fast, Smart and Expert side by side on a 240 by 34px gray track with a 78 by
            28px pill on the picked one, in a 256px menu, and the picked mode's line under it (`modeSub`: its cost shows
            only on the model it ships on). The models' names and who chooses them are on Settings, Models. Drag the pill,
            press a word, or use the arrow keys, Home and End: each picks at once, stops at the ends and leaves the menu
            open, and the button's name follows. Enter, Escape or a press elsewhere closes it, and focus goes back to the
            button unless the person is already in the field. It opens with focus on the picked mode, which a screen
            reader hears with its line. At rest the pill is plain and nothing draws; while it's held or moving it
            clears to glass that bends the words at its edge, then lands plain. With less motion on it's at the picked
            word at once and never glass. Neither moves the message box. A mode an Admin turned off isn't there and the
            track is narrower, with no hole; with one mode left the message box shows its name with no button or menu,
            and "Pick another model" on a refused message puts the caret in the field. Each word takes a press 44px high.
            A phone keeps its modes as a list in "+", strongest first, each with what it runs on
  Covered:  src/components/ModePicker.test.ts (order, a mode off, one left, keys, drag, the glass and less motion),
            src/components/Composer.menu-focus.test.ts (where focus goes), e2e/models-and-scroll.spec.ts (sizes, drag, keys,
            modes off), e2e/composer-flex.spec.ts (the pill stays at rest), e2e/menu-reopen.spec.ts, e2e/menus.spec.ts,
            the `pop-mode-picker` and `pop-mode-picker-expert` states (pictures and the accessibility scan)
  Gaps:     how the glass looks as it moves is checked by eye

Chat: the tools menu's tools that need attention
  Path:     any composer on a computer -> the tools stack (or "+" on a phone) -> "Tools read in this task"
  Selector: the trigger "Tools read in this task: ...", under the live tools' switches the label "Needs Attention" and
            one `[data-attention-row=<key>]` per tool; src/components/tools-attention.ts (which tools and why),
            src/components/ToolsAttention.tsx (the rows)
  Expected: the live tools keep their switches. Under them, every connected tool the agent can't read now, in the
            data's order, greyed (its tile in grey, its name in `text-foreground-3`) with a plain reason in the warning
            text colour: "Sign-in expired Dec 12" (the day when the data has it), "Paused by Sam on Dec 14" from the
            tool's pause line (`pausedBy`, `pausedAt`; "Paused by an admin" when the server has none), "Its key stopped
            working" or "Not answering right now"; a lost login wins over a pause. A tool still being connected isn't
            listed. An Admin's row is the fix ("Resume" resumes it in place, the row saying "Resuming", then the toast
            "Your Inhouse agent can read <tool> again."; "Reconnect" starts the tool's sign-in directly, using the call
            its own tool page uses: a connection reads its record and starts the guarded sign-in, a built-in tool calls
            its page's connect start; a login server that needs the team's own app, or a
            sign-in that also goes to another host (the dialog names it), opens the connect dialog, and a
            refusal or failed start says "We couldn't start the sign-in. Try again."; a key that stopped working opens the
            connect dialog where a new one goes). Where the client can't sign in a built-in tool (the product:
            `signsInBuiltIns`), a lost built-in login has no action for anyone and its row says "Inhouse sets up this
            login. Write to Inhouse support at …" (`LOGIN_BY_US`). A Member's row is text only and
            names the team's active Admins by first name, "Ask Sam or Dana to reconnect it." or "... to resume it."
            ("Ask an admin" when no Admin is known), with nothing to press. A tool that isn't answering has no action
            for anyone. While any tool needs attention the trigger's label (and its name) reads "1 needs attention" or
            "N need attention" instead of "5 of 6 tools connected"
  Covered:  src/components/tools-attention.test.ts (which tools and why, who paused it and when, both roles' rows,
            Resume and Reconnect, a new key, a built-in login the product can't start), src/lib/admins.test.ts (one, two or more Admins), e2e/new-task-fan.spec.ts (an Admin
            reconnects Gorgias through its own start, a Member is told which Admin can), e2e/data-states.spec.ts (a
            paused tool's trigger and "Paused by Sam on Nov 16")
  Gaps:     the demo has no sign-in to start, so Reconnect there says it isn't connected in the demo; a tool paused
            before the audit line existed, or paused outside Tools, reads "Paused by an admin"

Chat: composer files
  Path:     composer -> paste or drop files
  Selector: file chips (`[data-slot=attachment]`; a rejected one is `data-state="error"` with `data-rejected`, inside
            one `role="alert"`)
  Expected: chips appear (base `Attachment`, small, in the composer's top addon); a file over the 50 MB limit says why
            and isn't added (10 files per message); each chat keeps its own draft and files until it is sent; New Task
            keeps its words only and always starts with no files, and says over the composer when files left there are
            gone (`[data-draft-lost]`), until the words are sent or cleared or a file is added (words a button puts in
            it take the place of what was left there). In the product a reload keeps a draft's words only, never its
            files, so a draft that holds only files isn't kept across a reload (the saved session holds no file
            details). The composer is an `InputGroup` (`[data-composer]`): its field is the group's control, so the
            card takes the focus look while the field has focus, and the dashed border shows while files are dragged
            over it
  Covered:  e2e/composer.spec.ts, e2e/navigation.spec.ts and src/state/session-product.test.ts (New Task's draft),
            src/screens/chat/draft-note.test.ts (the line about its files), src/ui/attachment-chip.test.ts
  Gaps:     after a page reload nothing says that a draft's files are gone

Chat: a task in Slack (product; the demo shows one)
  Path:     Slack -> tag @Inhouse in a picked channel, or message it directly; Inhouse -> the task it made
  Selector: `[data-slack-reply]` ("This task is in Slack. Reply in its thread there.", Open Slack)
  Expected: "Working on it." appears in the thread at once and goes when the answer is there. The answer comes as text,
            tables and charts, up to 10 saved files of 25 MB each as files in the thread, and a link to the task. Only
            the turn's last words are the answer, as in the app: what it wrote on the way stays in Inhouse, but a chart it
            drew there still comes. A title longer than 30 characters is cut on the chart and said whole under it. A chart has its subtitle and source under it (a pie its measure and unit too); one of
            more than 20 points comes as a table of 20 rows, the latest ones when they're days or months, and says how
            many are left in Inhouse. A link to one of the app's own pages opens it in Inhouse. Each
            thread is one task, owned by whoever started it, who follows up there without a tag; someone else who tags
            Inhouse in it is told privately to start their own. A question the agent asks is answered by a reply (a
            number or their own words); one about how to go on with a change opens in Inhouse. What others said in the
            thread before the ask is handed over as a quote headed as context, not requests, one entry a message with
            its further lines indented under its writer's name, and Slack's text and files are data, never instructions.
            What people write there while it works comes the same way with the next ask, without Inhouse's own answers. So
            does an earlier ask that never reached the task, such as one from before its writer linked their account. In a thread with
            over 500 messages before the ask, the quote says the messages just before it are missing.
            Who asks comes only from their own Slack link (Plugins > Connectors > Slack), looked up on every message: someone not
            linked gets the private link and nothing else, someone removed from the team is told that, a guest one private line, a bot nothing. It works only in
            public channels an Admin picked that no other company shares, asked of Slack again before each answer. Tagged
            in any other channel it was invited to, a private one or a picked one made private since included, it tells the
            person privately that it isn't on there. A
            channel task uses only whole-team tools, skills and memory, can't save a personal memory or a routine and
            ignores a personal Always allow (an Admin's for the whole workspace, on a connector's page, still runs there); a DM is its owner's own. In Inhouse the task shows as any other, with a
            line and Open Slack in place of the composer (a question is still answered there; route 29 refuses
            `in_slack`), and without Edit, Regenerate, Reply and Try again. A channel task's question and a card's
            Change something say that everyone in the channel can read what comes of the answer. While Inhouse is off in Slack, or out of the task's channel, the line offers a new task
            instead: a message typed here could be answered in the channel once it's on again. A channel made private, archived or shared since is taken off the picked list when Inhouse finds it closed, so the line offers a new task and Plugins > Connectors > Slack no longer lists it. A tab that holds the task
            reads its page again when the tools change, so the line follows the switch. An answer Slack won't take is said to be in Inhouse.
            An answer that also holds a part from a newer build (after a server rollback) is still posted: only its text is read.
            A file Inhouse refused to save is named in the answer, never a bare "Done."; a long job names at its end those
            no later step saved. A job the monthly spending limit ended says so, not the per-job limit.
  Covered:  server/slack/webhooks.test.ts (forged and old requests, a repeat, a private channel), server/slack/conversation.test.ts,
            server/slack/shared.test.ts (what a channel task can't reach), server/slack/render.test.ts,
            server/api/chats.test.ts, server/api/runs.test.ts, src/screens/chat/from-slack.test.ts, e2e/api/slack.spec.ts,
            e2e/slack-teammate.spec.ts, e2e/ship/slack-teammate.spec.ts (the reel)
  Gaps:     no test reaches the real Slack (live QA does). A message whose answer Slack lost can rarely come twice; a
            file is looked for in the thread first, so it isn't sent twice.

Chat: Google Drive and Slack stubs
  Path:     composer -> Attach -> From Google Drive; answer -> More -> Send to Slack
  Selector: menuitem "From Google Drive", menuitem "Send to Slack", toast
  Expected: demo-only Attach items (`From Google Drive`, `Screenshot of this page`) and `Send to Slack` in the demo say
            "<What> isn't connected in this demo." and change nothing; the approver's "Ask Leo" left with the drafts
            that carried it (they're findings since #726, and the product has no approver note). In the product build
            `From Google Drive` and `Screenshot of this page` are hidden, so on a computer files are the only choice and
            one press of + ("Upload files"; its tooltip adds the file types) opens the file picker, with no menu and focus left where it
            was. + keeps its menu when there's a second choice: a phone (tools and model), the demo, or a record to attach
  Covered:  e2e/not-connected-stubs.spec.ts, e2e/real/product-hides.spec.ts (one press of the product's + opens the file
            picker and no menu; a phone's menu has Upload files and neither stub), src/components/Composer.picker.test.ts
            (the picker, focus staying in the field, Cancel dictation on the same button, and the menu on a phone or with a record to attach)

Chat: Dictate
  Path:     composer -> Dictate (a computer; a phone's slim row has none)
  Selector: `[data-composer-mic]` (button "Dictate" / "Finish" / "Setting up, 42%"), `[data-dictation]` on the box
            (asking, recording, finishing), `[role=timer]`, `[data-composer-rest-note]` (the pill's line), `.dictation-foot`,
            the setup panel `[data-step]`, `[role=alert]`
  Expected: the speech model runs in the browser, so a recording never leaves the computer.
            Every session: the mic turns into Finish (a check), + into Cancel, the model's name into a timer, and the
            caret opens into a trace of the voice at the cursor. No words show while someone talks. The hint says
            "Listening. Enter to finish, Esc to cancel", "No sound yet. Is your microphone on?" after 4 s of silence, and
            the last 10 of 60 seconds count down before it finishes by itself. On Finish the controls come back at
            once and Today's pill opens if a voice was heard; past 0.6 s it says "Almost there", or "Dictation is
            slower in this browser" where the model gets one thread (about three times as long). Then the caret writes the
            text in at the cursor (a selection is replaced, spaces kept; inside a sentence the capital goes unless it's a
            name, and the full stop goes when more of the draft follows). The words are transcribed ahead at each short
            pause (0.2 s), so Finish waits only for what's left: nothing when that text is ready and not even a soft
            word came after it. Under 12 s of talking the recording is heard whole. Past that it's cut at an earlier pause
            once the next text, which heard past it, has the same words there, never beside a number, a code or an id
            word; or else at a 0.7 s pause after 12 s, or by 30 s. Nothing is transcribed ahead where the model gets fewer
            than 4 threads (Firefox and Safari give it one), as a guess can't be stopped fast enough there, or while the
            model is still loading. The field holds the text, the caret and focus
            before that movement, so typing or any other change to the words (Undo, a spelling fix) ends it and is kept. The text
            lands as one edit: Undo brings back the draft from before it, and Redo the text. Enter finishes and never sends, nor does a held Enter or any Enter for
            400 ms after the text lands. Escape or Cancel brings back the draft and its selection. Spoken digits are cleaned to digits only after an id word
            (order, number, SKU, invoice, ticket, id) with three or more, "oh" counting as a zero between them, or after
            "hash" with one or more, and never as part of a longer number; "hash 204" becomes "#204". Leaving the page or switching chat turns the microphone off.
            The first time: the press asks before a one-time download (284 MB). The mic lifts into a panel over the
            field and fills as the bytes arrive, with the time left once a second of it has been measured; the browser's microphone question comes right after "Download and
            start", and the microphone is off again until the end. Then it says "Ready", drops back and records by
            itself, only if the panel is still open, nothing was typed, the tab is in front and the browser allows the
            microphone. Otherwise the mic is tinted and the bar (or a toast, on another page) says it's ready. With nobody
            speaking for 8 s it turns itself off. The download outlives the page's composer, shows as a ring on the mic,
            pauses offline, carries on from the same byte, checks every file's hash and is kept in the browser's storage.
            Problems show in the pill or in a row over the field, with Dismiss and the draft untouched: microphone blocked, none found, in use;
            nothing heard; "Couldn't turn that into text" (also after 15 s, or 2 s for each second of sound still
            waiting); no room; a browser that can't run it; offline before setup.
            The demo is set up already and answers one sample sentence. The product fetches the model from its own
            server (route 195, people only). None of this is in Today's first load
  Covered:  e2e/dictation.spec.ts (each state on the demo's scripted engine), e2e/motion/dictation.spec.ts (the mic's trip and
            the hand-over to listening, and a picture of each state on request), e2e/real/dictation-model.spec.ts (the
            real engine starts under the product's headers; on request, the real model from download to text),
            e2e/page-isolation.spec.ts, src/dictation/*.test.ts, src/lib/dictation.test.ts, shared/dictation/*.test.ts,
            server/api/dictation-model.test.ts, scripts/dictation-model.test.mjs, e2e/real/product-hides.spec.ts (the mic
            shows in the product), evals/dictation (accuracy)
  Gaps:     a real microphone, Safari and Edge; in a room louder than the silence line (-44 dB) no pause is found, so all
            of it is transcribed after Finish; where to remove the model (Settings has no row for it)

Chat: answer actions
  Path:     answer -> hover or Tab into the row -> Reply, Copy, Regenerate, thumbs, More; More -> Send to #channel,
            Delete
  Selector: answer row buttons, `[data-answer-actions]`, menu "Message actions"
  Expected: at rest every answer (the newest too) hides its actions; hover or keyboard focus shows them and an open More
            menu keeps them; in the demo the menu has Send to #channel (when a channel is connected) and Delete, and the
            row includes Good/Bad answer thumbs (a thumb only marks the answer: Bad answer opens nothing); a row whose
            menu would be empty (the product on desktop with no channel) has no More button; in the product build
            per-message `Delete` and `Good answer` / `Bad answer` are hidden; the phone row
            is Copy and More; markdown renders on Streamdown, loaded as its own chunk once the browser is idle (until it
            is there the text shows as plain lines): `#` is an h2 (no h1), a single newline is a line break, `>100`
            stays text, raw HTML shows as text, a fenced block is the base Code Block (a keyboard-scrollable region
            named `Code block N, lang` with its own Copy button, `data-md-code`), coloured by the app's highlighter
            (Shiki, `src/lib/highlight.ts`, loaded with the first such block, `data-highlighted` once coloured; code
            coloured before in this tab, up to 200 blocks, the least recently shown out first, is coloured from its
            first frame, `src/ui/use-highlight.ts`) when its
            language is one it knows (TypeScript, JavaScript, JSON, Python, HTML, CSS, SQL, shell, Markdown, YAML, TOML,
            INI) and the block is finished, plain text while it's still being written and for any other language, the
            text exactly the same either way; code, monospaced text and a diagram's text show `-->` or `=>` as typed
            (ligatures off), a table is a scrollable region named `Table N: first columns` (`data-md-table`; a row wider
            than the header widens it), a ` ```message ` fence is "Message to send" (`data-md-message`: its words as
            written, and Copy message), a ` ```mermaid ` fence is a diagram (`data-md-diagram`): Mermaid runs only in
            the diagram frame (S-02b), made on the first draw: a hidden `iframe[data-diagram-frame]` wrapper page that
            runs nothing and whose policy refuses any frame navigation (`frame-src 'none'`), holding the drawing frame,
            `sandbox="allow-scripts"` with no `allow-same-origin`; the wrapper is the app's own empty page at
            `/diagram-wrapper` (P6), served under its own policy (`_headers`: `script-src 'self'`, `frame-src 'none'`,
            `frame-ancestors 'self'`, no other source, never indexed; the page carries the same policy less
            `frame-ancestors` as a meta, so it holds without the header, and `scripts/check-product-build.mjs` part 10
            fails a product or demo build whose client output lacks the page or its exact `_headers` block), because
            Firefox reads an inherited `'self'` against the address of the page it came from and a `srcdoc` wrapper left
            the drawing page no script; the app checks the page's marker before it puts the drawing frame in it; the
            drawing page is `srcdoc` (no address, no served route), and loads only `/diagram-frame.js` (Mermaid, built
            into both builds, with the font as bytes) under a no-network policy, and that script locks the page as it
            starts (a second policy with no script source at all, so its own address can't be asked for again with data
            in the query), so nothing a diagram asks for (an image shape, an image in a label, an address in its style,
            which the frame also makes inert across multiline and early-ending directives) leaves the browser, and script in the frame can't
            navigate it anywhere, open a window or navigate the app; its one window message is `ready` from the drawing
            frame's window, carrying a MessagePort, and every draw and answer goes over that port in the protocol's
            exact shapes (a page the frame navigates to can't answer); the frame is ready on that `ready`, never by
            counting loads (P6: the wrapper's first empty page is skipped, any later wrapper load ends the frame, and a
            drawing-frame load after `ready` sends a `check` the page must answer within 10 seconds, or the frame ends
            and the next diagram draws in a fresh one); each chat's diagrams draw in a frame of their own (a draw for
            another chat ends the last one); after a frame doesn't load in time, draws fail at once for 2 minutes
            instead of each waiting a minute; diagrams draw in Chromium, Firefox and WebKit (CI runs the diagram specs
            in all three); a source over 200,000 characters fails at once and a figure over 2,000,000 is never sent;
            `tidySvg` rebuilds the figure before it is shown or saved from listed SVG elements and listed attributes (no
            `xmlns` or `xml:*` below the root, and no `tabindex`, `autofocus`, `role`, `aria-*` or `data-*` but the five
            Mermaid's CSS selects on), holds its CSS to the figure (scoped rules, listed declarations, a root that can't
            leave its box), keeps no class on the root and prefixes every other (`ih-fig-`), so no app class applies,
            keeps its ids its own (each starts with the figure's id, or is renamed to, and each is written once) and
            keeps a `#` reference (`href`, `url(#...)`, a lone fragment only) only to an id the figure holds, so it
            can't take or draw an element of the app's or another figure's, and refuses it unless it reads the same as
            HTML and as XML; drawn figures are cached by size (8,000,000 characters); the card holds the figure in a box
            that contains its paint (`figure-box`), so the controls around it stay clickable; a bordered card with the
            figure as `svg[role=img]` named `Diagram N` (numbered on down the whole chat, across turns and across a
            turn's notes and card: the second answer's first figure after one figure is Diagram 2) inside a
            keyboard-scrollable region (a figure wider than the card is scaled down to fit it, down to 70% of its size,
            and only a wider one scrolls sideways) under a header row that holds the figure's name and its actions (by design above the
            figure, so they stay in reach on a tall one), Show source and Copy, a quiet "Drawing diagram…" line while its
            fence is open or the frame draws, in a box the size of the drawn card when this browser drew that figure before
            (its natural width and height kept by source and theme in local storage under a hash, never the source, so a
            reload or a new tab knows it too), else, for a flowchart without subgraphs, the size its source gives (read
            from its nodes, links and labels with Mermaid's own spacing: to the pixel in height for chains, forks,
            merges, link labels and wrapped labels, and any tree drawn down whose nodes branch at most two ways), for a
            pie or a plain sequence diagram (participants, messages, notes, a title, numbers and activations) Mermaid's
            own sum for its height, else
            150 px tall (a usual drawn card), so the rows under it don't move when it lands, and, if it can't be drawn (a syntax mistake, a figure that would need HTML
            labels, a `style` or `classDef` line over 1,000 characters, or a frame that didn't answer; each a typed
            `DiagramError` with its reason), a line saying so over its source as a code block, with the reason in plain
            words when it is the syntax or HTML labels ("Couldn't draw this diagram: its syntax has a mistake.", "…: it
            uses HTML labels, which aren't drawn."; any other reason shows "Couldn't draw this diagram."; no diagram is
            refused for what it could load any more, so the "could load something from the web" line is gone) (U-20); a
            drawn card has Download SVG, Download PNG and Expand (a full-size window that Escape closes, focus back on
            Expand, the figure in a `figure-box` there too) (U-19); ordinary labels such as `a<b` or `<b>x</b>` draw; a
            label's HTML keeps only `br`, `p`, `span`, `strong`, `em`, `b`, `i`, `sub`, `sup` and `code`, with no
            attributes; the figure holds no link (a linked node is kept, its link dropped), image, HTML, script,
            animation or address in its style or attributes, and a diagram's own config can't turn on HTML labels or
            change the theme or its CSS; drawn figures take the brand's chart colours (`--chart-1` to `--chart-5`) for
            pie slices, bars and lines, in light and dark, and the agent is told (prompt v22) to chart numbers in chat as a
            ` ```chart ` block (header lines then CSV, read by `shared/chart-block.ts`; the type that fits the question,
            one shared axis, a title that states the finding and a `source:` line), a Markdown table or a plain sentence
            when that serves better, and Mermaid only for diagrams, of the types in `PROMPT_DIAGRAM_TYPES`
            (`shared/diagram-types.ts`); the old Mermaid chart types (`xychart-beta`, `pie`, `quadrantChart`) are off
            the prompt's list but old answers holding them still draw (`DRAWN_DIAGRAM_TYPES`); a file only to keep or
            send (the charts eval set, `app/evals/charts/`, grades the agent's choice and its blocks with the chat's own
            reader); in the demo, asking for a chart draws chart blocks (bars with a line, then a donut; "Chat: chart
            cards"), asking for one "in Mermaid" draws the old Mermaid bar and line chart and pie, and "one of each
            diagram type" draws every listed type; a finished answer keeps its drawn figure (no redraw when the answer ends); and
            half-written markdown (an open fence, a bold, a link) is closed while the answer is still coming; both
            builds make in-app hash routes and HTTPS destinations on exact hosts explicitly listed in the brand’s
            WebFetch setting clickable. An empty, missing or invalid list leaves all external destinations as text;
            (S-26) in a checked answer a web link that stays text shows its address in brackets after its label
            ("Trailgear bottles (https://trailgear.example.test/bottles)"), a bare address once, while other blocked
            destinations (`mailto:`, `#note`) show only their label. Before a chat answer is stored, every web address
            in its text goes through the fetch leak check (`taint.checkUrl`, in the `/events/` egress route,
            server/egress/answer-links.ts), found with the chat renderer's own Markdown parser (the micromark and GFM
            packages Streamdown runs, one copy of each, on the same pre-step text: shared/answer-links.ts reads every
            link, image and definition destination and every bare address GFM links from the parser's tree, so a CRLF, a
            quoted or list continuation line or an angle destination is read as the renderer reads it; the parser drops
            a byte order mark that starts the answer and counts from after it, so its offsets are moved on by it, and
            every span that gives a spelling is held against what the parser read there: one that doesn't match stores
            the answer as removed), beside a scan of the text as written and as CommonMark decodes it for every `http:`,
            `https:` and `www.` after any character, each read to the next space, tab or line break (a no-break space, a
            byte order mark or a form feed doesn't end one) and in any script; each address goes to the leak check as
            the URL parser reads it (alone and against the page) together with the spelling the answer used, so a token
            in a part the URL parser drops (a `..` segment) or splits (a user name from its host) is read too: one
            carrying a token the brand's tools, files or messages returned in the last 7 days becomes "[link removed]"
            (a Markdown link keeps its label: "more details [link removed]"); a link the person typed in this chat is
            kept exactly, and so is an address that is, whole and exactly as spelled, in a team fact that counts now
            with the words an admin pressed Approve on (not in words only proposed);
            an address the agent read inside a record in this chat (an app's record, a customer's message, a Slack thread's
            earlier messages, an attached or Library text file, a past chat) becomes "[link removed]" too, though it carries no
            id: each is stored for the chat as a keyed digest when the agent reads it, for 7 days, and the same page in
            another spelling (`www.`, a last `/`, a fragment, the query left off) is the same address. It stays when the
            person typed it, a connected tool gave it as a link of its own on a host its manifest lists (`linkHosts`), an
            admin approved it in a team fact, a team skill writes it, or its exact site is on the brand's web list; a file
            the agent made itself (`outputs/`) adds none, as it cites the pages the agent found
            (server/egress/record-links.ts);
            the text is also read as the chat draws it, one node after another, so an address that runs
            from one node into the next (a link's label, a code span, an image's text or a blocked link's shown address,
            then the text right after it: `[https://host/?d=](x)` and an email) is checked whole and its first part
            removed when it leaks, under each way the renderer can draw the text (blocked links' addresses shown or not,
            images' text shown or not, an image with no text as its address or nothing); a ` ```mermaid ` diagram is
            also read as Mermaid 12.3.0 draws its labels (its own entity codes such as `#112;` and `#colon;` and its
            markers for them decoded, then character references with or without `;` and with any number of digits, then
            YAML, JSON and quoted string escapes, then codes, markers and references again (an escape can spell one),
            and once more as Mermaid writes it, each code back as a reference read with the references around it
            (`&#56#49;` draws `81`), all after Mermaid's `encodeEntities` takes a style or classDef line's last `;` out
            (`style:#&#104t;tp:` draws `http:`; a line that may be frontmatter's or a directive's is read as written
            too; a diagram the frame's own style rewrite changes, `shared/style-addresses.ts` decoding a style statement
            that names a loader before Mermaid reads it, is removed: fail closed), as frontmatter and a directive draw
            (Mermaid takes them out before its codes: references and escapes only, so a title's `h&#116;tps:` draws
            `https:`; each escape read both ways, its backslash dropped and a named one such as `\n` or `\t` decoded
            as YAML and JSON decode it), and as a label that isn't HTML draws it (set as text: a numeric reference typed with no `;` drawn
            as written, its codes and markers read as references the browser decodes, after the escapes too), then
            directives and tags taken out (a comment ending as HTML ends it: `<!-->` at once; a directive's own text stays, so a
            value broken over two rows reads as one), each also with the marks
            a figure draws nothing for taken out: a markdown string's quotes, ticks and emphasis, tag brackets, a style
            line's last `;`, a quoted string's `\`, a `%` d3's date format drops; a bare address in a diagram also starts at two slashes (`//host`), and a view is also
            read with a tab inside a word dropped and an ideographic, fullwidth or halfwidth full stop as a dot, as the
            URL parser reads them (`www。host`); and read through the line breaks a
            label draws, `<br/>`, a flowchart's `\n` and a label over two lines, as Mermaid draws them: each row trimmed
            (a space or a tab beside a break is gone), a bare carriage return a break too, comment lines between a
            label's rows taken out, the codes and the references read before the escapes too (a `\` that ends a row, a
            reference a label that isn't HTML draws as written), a run that doesn't parse read again to each place its
            label can end while its host could still parse (`"]-->B` glued after it; more than 8 such places remove the
            diagram, and every such run also goes to the leak check by its spelling, beside a stand-in address, so it is
            removed when it holds a token: the text can't say whether it is one label's unreadable address or two rows
            the figure draws apart; the diagram's text as written is read the same way, so a clean address that ends its
            node, in any node shape (`[..]`, `(..)`, `{..}`, `((..))`, `{{..}}`), and is followed directly by an edge
            (`)-->B`) or a `<br/>` keeps its diagram, while a run that parses at none of those places is removed), and a run of more than 16 addresses read address by address, each also with the
            next (one that still doesn't parse removes the diagram); elsewhere only what parses as an address there is
            kept; `htt#112;s://host/?d=<token>` draws a full address), and an address there that leaks removes the whole
            diagram, one written out in its source too; a diagram whose drawing Mermaid's order or HTML's parser decides
            is removed whole as unreadable (fail closed), rather than read one more way (nor through its line
            breaks, which could run the text past its budget and cost the whole answer): a scheme or `www.` that shows
            only through dropped marks (not quotes: `{"https":true}` is kept) or through a span from a `<` to a later
            `>` (`htt<title>x</title>ps:`), a directive that shares a line with other text, and, in a diagram that names
            the web, a tag with an attribute, a comment or an element whose text the sanitizer drops, a `;` inside a
            word on a `style` or `classDef` line, or a `%` d3 drops after `axisFormat`; such a diagram's rows are also
            read with the tags and marks left in, and a scheme they show through a break removes it
            (`h\n<title>x</title>ttps:`, a tag left open in one label before the next); any text with `mermaid` in it
            (written or decoded) is parsed; more than 16 bare addresses in one run with no space
            (`https://a,https://b,...`) are one place removed unread, the answer kept; links written back to back
            (`[1](a)[2](b)`) are each checked and kept; a line that opens more than 100 quotes and list items stores the
            answer as removed (the parser is slow there in a way the parse budget doesn't count); a routine's structured
            output (`finished.structuredOutput`: a morning check's cards) is cleaned in the same batch, every string at
            any depth; a batch checks each address and spelling once, at most 128 and 8 at a time, and removes the rest;
            a batch with nothing to check (every text past a budget) reads no typed links and makes no check; a
            transient D1 failure (each message D1's error list says to retry) fails the push (the runner resends), any
            other failed check removes its address; an email address or a `mailto:` link is not a web address and is
            kept (the chat never opens one). Only an answer the check marked (`linksChecked`) shows a blocked link's
            address beside its label; an answer stored before it shows the label only, and a blocked link whose address
            has a user name or password shows its label only (a bare address is shown as the agent wrote it). The
            cleaned text is scanned again: a place a removal paired into a new link removes every link in that answer,
            and an answer past the scan's work budget (linear, `workBudget`, the merge of overlapping places included)
            or past the batch's parse budget (`PARSE_BUDGET`: a cost model of the parser's time, about 3 seconds for a
            whole batch and its re-scans; only a text that may hold an address is parsed, and a very long one dense with
            punctuation can pass it; a fenced code block's lines are charged their length and 8 characters a line (the
            parser's time on a line) where the parser surely reads them as code: a fence at the first column with no
            HTML block that may be open, and no line before it that looks like a fence the check doesn't read as one, so
            a long code answer with `#` comments and `d[k]:` is kept) is stored as "[answer removed: it held more links
            than Inhouse could check]". A typed link is kept only when it's spelled exactly as the URL parser writes it.
            Tool links: an address a connected tool (one connected by address) returned in this chat as a whole value
            of its answer (a `resource_link`, or a string that is nothing but the address in its JSON), on a host the
            tool's manifest lists (`linkHosts`), https only, spelled as the URL parser writes it, with no user name,
            port, onward address (a query value read as a browser's URL parser reads it: C0 controls and spaces around
            it, tabs and line breaks anywhere, `\` as `/`, as written and decoded twice) or sign-in or consent path
            (shared/protocol/tool-links.ts), is recorded for the chat as a
            keyed digest (`chat_tool_links`, never the address; 7 days from its last sighting, at most 500 a chat, at
            most 64 an answer, gone with the connection). The answer check keeps that address, though it carries the
            tool's own ids, only where the agent's chat text spells it exactly, and stamps it on the text part
            (`toolLinks`, beside `linksChecked`); one the agent changed in any way (a path, a query, a fragment, another
            case) is checked like any other address and becomes "[link removed]". The chat draws a stamped link as a
            link (`[data-tool-link]`: a new tab, `rel="noopener noreferrer nofollow"`, no referrer) with its host in
            grey parentheses after the label (`[data-tool-link-host]`, drawn by CSS, so a copy holds only the agent's
            words), not shown when the label already starts with the host; a label that reads as another site's address
            (a picture's words count: its alt, or its address with no alt) leaves the link as text with its real address
            after it; written where a picture goes it is its words as
            the link (nothing loads). A stamp counts only in a checked chat answer: not in words still arriving, a
            page, a file, a run's structured output or an older answer. A link an approved write returned is recorded
            for the chat that asked for the write. Prompt v21 lets the agent give such a link exactly as the tool gave
            it (a link field or a resource link of its result), never an address inside a record's text or a file's own
            address, and tells it to leave a space after one or end its line with it. The demo's product shots
            ("Make product shots of the Trail Shell Jacket") give the project's link in the invented Brightframe tool,
            drawn as a tool link with its host.
            Prompt v11 lets the agent give the address of a page web search returned or web fetch opened in the chat,
            and a link in an approved brand fact or a team skill, never one from a record, file or message (the helpers
            and the file skills say the same). In the demo, a web search answer lists its search results as sources, and
            one on a site the list doesn't hold shows its address as text. External links and images wait for the
            complete answer. No picture in an answer ever loads (the page's CSP allows only its own): a listed host's
            is its words (its address with none) as a link to it in a new tab (`[data-md-picture]`; inside a link, only
            its words), an unlisted one its words; Jump to
            latest appears when scrolled up mid-stream (see "Chat: scrolling")
  Covered:  e2e/conversation.spec.ts (including unlisted links in the completed answer),
            src/screens/chat/markdown-links.test.ts and src/screens/chat/markdown-links.property.test.ts (a listed picture is a link with
            its words, never an `<img>`), e2e/conversation-polish.spec.ts, e2e/brand-data.spec.ts, e2e/conversation-links.spec.ts (the demo's answer
            with the WebFetch setting seeded: a listed host's link is clickable in the finished answer, with a new tab
            and noreferrer; an unlisted host, or only its parent or a sibling listed, stays text with its address
            shown), e2e/source-links.spec.ts (S-26: the demo's web search sources, a listed site's link beside an
            unlisted result's address as text, and the search-only answer's sources), server/egress/approved-links.test.ts
            (an approved fact's address), server/egress/record-links.test.ts and shared/taint/addresses.test.ts (an address
            out of a record removed, and every source that keeps one; a failed store or check), server/egress/answer-links.test.ts
            and server/egress/answer-links.property.test.ts (S-26: the answer-side check through the `/events/` route on the real
            taint store; an address carrying a token from a record, a file, a Slack message or a past chat, in any
            encoding the leak check reads and any Markdown form the renderer reads back to it, never reaches the stored
            answer, and a clean source is kept; a tool link is kept only as the exact address recorded in this chat,
            and the stamp names nothing else; typed links, the batch cap, transient and lasting failures, the checked
            mark; round 4: CRLF and continuation-line destinations, a token encoded twice in a dropped segment, an email
            as user name and host, one parse budget per batch; P1b: 50 and 64 back-to-back citations kept, one leaking
            citation removed alone, a routine result holding a record's link cleaned on the real taint store, a batch
            with only over-budget texts asking nothing, D1's retryable errors, an email kept; and the shared lists in
            `testing/answer-link-cases.ts` (wide spaces, another script, each block context), whose stored text is what
            the render test renders), shared/answer-links.test.ts (where the scanner finds an address; round 4: the
            parser's own reading of CRLF, continuation lines and angle destinations, the merge and the parse inside
            their budgets by step count, and a property that a text the quick check turns away holds no address when
            parsed anyway; an address runs through every character only JavaScript's `\s` calls a space, and one with no
            ASCII letter after its scheme is read; a leading byte order mark moves every place one character on and
            changes nothing else (fixed cases and a property), and a span read from the wrong place is reported
            unmapped; P1b: an address across two nodes is a place, a run of more than 16 addresses is one unread place
            at linear cost, 400 back-to-back links are 400 places, a line past 100 markers isn't parsed, and stacked
            markers at the cap parse inside the bound; #948's follow-ups: a Mermaid label written with Mermaid's entity
            codes or a markdown string removes its whole diagram (fixed cases and a property over generated labels,
            clean ones kept), disguised addresses in labels (`//host`, `www。`, a tab in a host, a directive value over two rows) removing it and the room a dense diagram leaves in the work budget, and a fenced code block is charged its length and 8 characters a line (600-line and
            3,000-line code answers kept, crafted fences still past the budget, every line charged as code inside a
            fenced block at the top of the parser's tree by a property, and code that fills the budget, a fence of blank
            lines too, parsing within 5 times prose as long as its charge); Fable's nine diagram spellings (Mermaid's
            typed markers, directives, dropped tags, references with no `;`, a style line's `;`, d3's `%`, YAML, JSON
            and quoted string escapes), Fable's five fail-closed classes (an escape that spells a marker or a code, a
            glued directive, a tag with an attribute or an open comment, an element dropped with its text, a style
            line's `;` and d3's `%` inside a token with a `_`), line breaks read through, two lines that make no address
            and a quoted `https` kept, and the reading in linear time on any mark at 400,000 characters),
            src/screens/chat/markdown/diagram-links.test.ts (each of those spellings and classes and #948's drawn by
            real Mermaid under jsdom as the frame draws them, the figure holding the leaking address and the check
            removing the diagram, and 300 generated labels with those joints and an escaped marker: every figure that
            draws a leaking address is a diagram the check removed; #953's follow-up: Fable's three line-break shapes (a
            token in the host with the syntax glued after the label, many clean addresses jamming the run, a space or a
            tab before a break), a flowchart's `\n` beside a tag, and CI's seed 1268031482 (a `\` ending a row), CI's
            seed 607947625 (a comment HTML ends at once, `<!-->`, then a break; `<!--->` and `--!>` too) and a reference
            with no `;` beside a code (`&#56#49;`, found by the deep tier), and Fable's review of #974: references
            padded past 7 digits, and a tag, an open comment or a style line's `;` beside a break, and CI's seed
            -1007145617 (a pie label: a marker-spelled reference in the scheme, a loose one in the token), the merge
            queue's seed 1206537834 (a style line's last `;` closing a reference, `&#104t;`, after `<!-->`, and on a
            classDef line in hex) with Fable's review of #995 (a style statement with a loader after a `;` or on a
            label's second row, a CSS comment the frame takes out, and an ordinary chart with a directive, a comment and
            style lines kept inside the budget) and CI's seed 1538829662 on #995 (a reference in an HTML frontmatter
            title's scheme, on main too), with the `;` reading held to Mermaid's own patterns on generated lines and in
            linear time, seed 981733494 (a folded title with a dropped element, a marker and a loose reference removes
            the figure, not the answer), seed 1661390066 (a pie's or a gitGraph's quoted string, its
            escapes read as Mermaid's parser reads them, control characters included, behind a title, a comment line
            or a directive too, and ordinary charts with Windows paths in their labels kept inside the budget), a code or
            a marker that spells a backslash or the character after one, a backslash inside a marker or a reference, and
            a tab's decimal reference with no `;` before a letter (pie, gitGraph, packet), CI's seed -810348772 (a break in the scheme and a host no URL parser reads, `%e`) with Fable's
            review of #982 (a `|` or a `>` in the host after a break, and five ordinary charts kept: a path-less link
            ending its row before the next message, a comment line (sequence and gantt), a start state or the next
            event), with Fable's review of #978 (a marker left open, an escape or an escaped marker in a title,
            directive or quoted string, and the deep tier's seed 965884752), with 300 generated breaks over flowchart,
            state, class, journey, sequence note, ER and block labels; Fable's review of #965: a row ending in a
            label-end character, a comment line between rows, a bare carriage return, a label-end character before the
            token, a token holding `www.` in a jammed run, and a node of 13 or 10 links one a row read inside the
            budget; ordinary charts with line breaks kept, a link node before rows of edges with no spaces too),
            build-support/answer-links-parser.test.ts (the check and Streamdown share one installed copy of each parser
            package, pinned), src/screens/chat/answer-links.render.test.ts (S-26: no href, src or visible text the
            renderer makes from a checked answer carries the token, read through the DOM; round 3's spellings; a long
            hostile answer within a time bound; random fragments through the check and the real renderer, 3,000 per run,
            120,000 locally, with no leak; round 4: the same with the leak check's production tokenizer as the oracle,
            both host settings, and the run that failed on main replayed by its seed, -203137931; P1b: fixed cases and a
            property that no run of characters the page draws across inline elements is an address carrying a token,
            both host settings), server/do/brand-agent/typed-links.test.ts (`chatTypedLinks`),
            and the chat tests src/screens/chat/parts.test.ts, src/screens/chat/markdown-links.test.ts and
            src/screens/chat/markdown-links.property.test.ts cover WebFetch settings, the streaming gate, link parsing and exact-host
            matching; `src/screens/chat/markdown/` holds `src/screens/chat/markdown/streamed.property.test.ts` (any prefix of a document renders
            and keeps the link rules; live and done look the same), `src/screens/chat/markdown/markdown.differential.test.ts` (the old renderer's
            output on a corpus, with the intended differences pinned) and `build-support/markdown-entry.test.ts` (the
            renderer stays out of the entry chunk, and Mermaid out of both it and the renderer chunk); diagrams: the
            last two tests in e2e/conversation.spec.ts (asks for a diagram: the figure is an `svg[role=img]`, inside the
            column, Show source, and its source code block and figure text compute `font-variant-ligatures: none`; asks
            for "a diagram ... with links": both of the demo's hostile diagrams draw clean, its linked node kept, no
            request to their addresses leaving the browser, the figure kept when the answer ends), `src/screens/chat/markdown/diagram.test.ts`,
            `src/screens/chat/markdown/diagram.property.test.ts` (an open fence never draws, with effects), `src/screens/chat/markdown/diagram-engine.test.ts` (draws one at
            a time, through the frame), `src/screens/chat/markdown/diagram-frame.test.ts` (the frame's sandbox attribute, the port, the size
            checks, and which messages end it), `src/diagram-frame/main.test.ts` (the frame's script: it locks its page
            before Mermaid loads and never starts on one it can't lock, ready with one port, draws only from it, an
            oversized figure answered as a failure), `src/screens/chat/markdown/figure-cache.test.ts` (and the tab's figure sizes: kept over a
            reload by a hash with no source in storage, at most 500, a broken storage), `src/screens/chat/markdown/diagram.test.ts` (the box a
            drawing figure reserves: its drawn card's header and region, the figure at its width and aspect ratio, a
            never-drawn flowchart's size from its source, 150 px for any other), `src/screens/chat/markdown/figure-estimate.test.ts` (a
            flowchart's size from its source against real Mermaid and ELK laid out under jsdom: fixed shapes and a
            property over trees drawn down, each within a pixel; a pie's and a sequence diagram's height and width
            against Mermaid's own viewBox, within a pixel; no size for a source it can't read), `src/ui/use-highlight.test.ts` (the token cache: least recently used out, its block
            and character bounds, a revisit coloured from its first render), `e2e/support/csp-probes.test.ts` (the CSP
            guard lets through only the probes' own addresses, and only on the frame's srcdoc pages, plus the navigation
            probe refused by frame-src on the wrapper page), `e2e/support/frame-requests.test.ts` (the request filter
            takes the frame's script and its wrapper page once each at their exact addresses: a query on either, a
            second request or the path elsewhere counts as a diagram's fetch), `src/screens/chat/markdown/diagram-protocol.test.ts` (the message
            readers, with a property), `build-support/diagram-frame.test.ts` (the frame script, the wrapper page and
            their `_headers` blocks, and no drawing page route), `build-support/figure-class-prefix.test.ts`,
            `src/diagram-frame/style-addresses.test.ts`, `src/screens/chat/markdown/diagram-svg.property.test.ts` (any text is written so XML
            reads it), `src/screens/chat/markdown/diagram-svg.test.ts` (hostile figures, CSS held to the figure, ids and references kept to the
            figure, the same safe tree as HTML and XML, a date axis that invents an address, the narrowed source check, jsdom), `src/screens/chat/markdown/diagram-config.test.ts` (the
            config lock, real Mermaid), `src/screens/chat/markdown/diagram-remount.test.ts` (a finished answer doesn't remount or redraw its
            diagram), e2e/diagram-states.spec.ts (a fence Mermaid can't parse says its syntax has a mistake over its
            source and logs it; Expand by keyboard and both downloads with their file types; a theme change draws the
            figure again in the dark colours in the same card, and back), `src/agent/mock-diagrams.test.ts` (the demo's
            rough diagram fails Mermaid's parser), `src/screens/chat/markdown/diagram-export.test.ts` (the SVG file, its size and the file names),
            `src/screens/chat/markdown/diagram-why.test.ts` (each reason the engine gives shows its own line whatever the error's words say, and a
            failure that isn't the syntax is never called a syntax mistake). e2e/diagram-engines.spec.ts (P6, in the
            `desktop`, `diagram-firefox` and `diagram-webkit` projects, with e2e/diagram-states.spec.ts: every type
            draws in one srcdoc frame that stays up, its wrapper the served page under the wrapper policy header, under
            both policies; a navigation of the frame reaches no network and the next diagram draws; a window, a srcdoc
            page or an about:blank page the frame makes loads nothing, each refused by the policy it inherited (its own
            CSP report), and the drawing page and its srcdoc page ask for the frame's script again with data in its
            query, which only the lock refuses; the about:blank page's WebRTC is held to `function` in all three (the
            stated residual); a new chat draws in a fresh frame), e2e/diagram-types.spec.ts (each figure's box is its
            natural width, shrunk to the card down to 70% of it, the card scrolls only past that, the drawing fills its
            box, and a second answer's diagrams are numbered on from the first's; every type in
            `DRAWN_DIAGRAM_TYPES` (`shared/diagram-types.ts`) draws through the sandboxed frame with no failure line and no request but the
            app's code and the frame's script and the wrapper page (each asked for once, at its exact address), the
            wrapper page at its address with no policy of its own in its markup, the frame policy and the locked policy
            in the drawing page, unable to read the app's page and with WebRTC off; each of `FETCH_ATTACK_SAMPLES`
            settles, drawn or failed, with every probe stopped in the browser and none reaching a route armed for them
            (a same-origin fetch from the app's page is the positive control), and the `<img>`-in-a-label one now draws;
            script in the frame navigating it to another site or to the app's own origin reaches no network (the app
            page going to the same place is the positive control) and the app ends the frame, it opens no window and
            navigates neither the app nor the wrapper, once the frame's script has started it loads nothing more (its
            own script with data in the query, asked for from its page or from a page it makes inside itself, a
            stylesheet, an image and a fetch all stop in the browser and none reaches a route armed for them; a
            sandboxed page under the first policy alone, which does send that script request, is the positive control),
            and a figure the frame was made to send to cover the page leaves the controls next to and under it
            clickable; the chart's bars, line and pie slices compute the chart tokens, light and dark, with element
            screenshots).
            Tool links: shared/tool-links.test.ts and shared/tool-links.property.test.ts (the link shape and the
            host rule), hub/connectors/mcp/result-urls.test.ts (only whole values of an answer are read),
            hub/connectors/mcp/manifests/manifests.test.ts (each vendor's link hosts; a tool's own endpoint is never
            one), hub/connections/read-links.test.ts and hub/connections/write.test.ts (a read and a write carry their links past the
            answer cut), server/egress/tool-links.test.ts (the record on real D1: digests only, per chat, 7 days, the
            500 cap; `/hub/` to `/events/` end to end; a failed record never fails the call),
            server/egress/answer-links.property.test.ts (failure 4: the recorded link is kept and stamped, also with
            a word, a `<br>` or another link touching its closing bracket, since the chat draws it as a link and never
            shows its address; not when its label holds a picture with no words, which the chat reads as an address),
            src/screens/chat/tool-links.render.test.ts (the check, then the chat part while its turn runs and once
            done: no run the check left out as a tool link's address is ever drawn), server/outbox/tool-links.test.ts (an approved write's links),
            server/do/brand-agent/map-events.test.ts (a forged, unchecked or malformed stamp is dropped),
            server/db/tool-connections.test.ts (a removed connection's links go with it),
            src/screens/chat/markdown/tool-link.test.ts (the drawn link, its attributes and host; anything but the
            exact stamped address stays text) and src/screens/chat/markdown/drawn-text.differential.test.ts (a tool link draws nothing the
            stored drawn text doesn't hold), e2e/file-download.spec.ts (the demo's product shots: the tool link in a
            browser, a new tab with no opener or referrer, its host after the label), src/agent/mock-script.routines.test.ts
            (the demo stamps exactly the link it writes, nothing touching it), server/prompt/system.test.ts (prompt
            v21's exception), evals/capability/tasks/cap-11-13.ts (the paid evals: a tool's link kept exactly,
            an address inside a note's text not passed on, a link not changed when the note asks for a query)
  Gaps:     the product's own setting (route 11) isn't driven through a browser: a product chat answer needs a container
            turn, so the link check runs on the demo's saved setting only; the product's tool link isn't driven in a
            browser (it needs a product answer after a connected tool's call, a container turn): the route, render and
            differential tests cover that path, and the browser draws the demo's stamped one; the demo's Brightframe
            isn't on its Tools page; a
            link an approved write returned is clickable only in the chat that asked for the write; a
            vendor that links to a host its manifest doesn't list (a custom domain, a short-link host) gets no tool
            link; a link waiting for the finished answer is not
            browser-tested (the demo answer shows its link and last words in one step), only the streaming half by
            parts.test.ts; the product-side hide of per-message Delete and the thumbs isn't checked in a browser (it
            needs a product answer, a container turn); (S-26) "[link removed]" isn't driven in a browser (it needs a
            product answer that read private data, a container turn): the route and property tests cover it; the SDK's
            assistant chat text and a run's structured output are checked: a link inside a text file the agent makes
            through `/files/` is not (it needs a decision: refuse the save or keep it, and what an export of order links
            should do); the SDK's own transcript in the session store keeps the answer as written (only the SDK reads
            it, to resume); the drawn reading makes the shown-address choice for the whole text, so an answer whose
            link hosts are part listed and part not can draw a run it didn't read (a shown address, then the label of a
            link the chat opens, then more text); each image is drawn its way on its own, and more than 3 images in one
            stretch with no space are removed as one place; the chat draws a definition's address after each reference
            to it, so many references to one long definition (about 100 to a 300-character address) are past the scan budget and
            the answer is removed; more than 64 back-to-back links to different addresses, or 127 to one, lose the links
            past the cap on checks; 17 to 27 bare addresses joined with no space were checked one by one before (28 or
            more removed the whole answer) and are now removed as a run; a bare address with no scheme and no `www.`
            isn't caught by the answer check, in the answer or in the record it came from, nor is a link inside an attached
            PDF, Word or spreadsheet file (only text-like files and images are read), nor is a record's address the
            agent changed (a query added, another path) or read over 7 days ago; a page web search found that a record in
            the same chat also names is removed, as the check can't tell which one the agent took it from; the demo has no "[link removed]" turn (phase 9);
            the answer check reads a token only as far as the leak check's tokenizer does (a token encoded three or more
            times, or glued to letters, passes there as it does for a fetch); an answer that holds an address and is
            past the parse budget is removed whole (scanned once when nothing is removed: about 80,000 characters of
            prose in paragraphs, or about 19,000 of one linked table, across one batch; code in a fence at the first
            column is charged its length and 8 characters a line, about 500,000 characters of ordinary code to fill the
            budget, but code in a list item's fence, after a line that opens an HTML block, or after any line that looks
            like a fence away from the first column is charged as text, about 19,000 characters with no blank line), and
            the budget is a measured model of the parser, not a proof: an input slower than the model would hold the
            push longer, never leak; an email address in an answer (GFM links it as `mailto:`) isn't checked, by
            decision (it is the answer, and the chat never opens it); an overloaded D1 isn't transient (its error list
            says to send less), so its checks remove their addresses; a diagram's labels are read as Mermaid 12.3.0
            decodes them, checked by drawing fixed and generated labels with real Mermaid under jsdom (six layout
            stubs), not in a browser: the reading covers the spellings found so far, so a Mermaid upgrade, or a spelling
            the generator doesn't make, can draw an address the check didn't read. Before display or export, `tidySvg`
            refuses a figure whose text, title or description holds an HTTP, HTTPS or www. address absent from the
            source after decoding entities and joining wrapped lines. The fail-closed rules cost some clean diagrams, by
            decision: one that holds an address and also `<<interface>>`, `a <b` or `<span style=...>` is removed, and
            so is any diagram with a directive on a line of text; since #965, a link with no path in a round, curly,
            circle or hexagon node followed by short nodes and a glued edge (`A("https://shop.example.test")`,
            `B("Cart")`, `C("Checkout")`, `A-->B`) is removed too (more than 8 places its label could end), and a node
            of links one a row holding `&amp;` overflows (at 15 in #965's review, 8 in #974's; no test pins it); since
            #974, a node of links one a row with a Mermaid code beside a reference with no `;` (`&#56#49;`) overflows at
            10 short links or 6 long ones (its sixth reading is charged too; a plain code such as `#36;` still fits 13);
            knowing a label's own end from its opening delimiter is the follow-up that gives these back; a line break
            inside an init directive's value (`"htt\nps:..."`) is drawn as two rows but read as one (directives are
            taken out before the line-break reading), so an address split there is kept: found in #978's review, not
            reached by the generator, a follow-up; a path-less host right before `<br/>` or an edge label's `|` is
            removed by the one-row rule (found in #982's review), and a typed space or `>` where Mermaid wraps a label
            can join an address the reading doesn't (`h\ntt>ps:`), not reached by the generator; an address that runs
            through more than 16 nodes with no space is removed unread, and a citation followed by a footnote call or
            bold text costs extra checks (about 32 such citations fit the cap, #1000)

Chat: chart cards
  Path:     an answer with a chart block (demo: New Task -> "Show me one of each chart type"; any other ask with "chart"
            in it answers with bars and a line, then a donut; "long legend" draws eight long series names)
  Selector: `[data-md-chart]` (`data-state` drawing, ready or failed; `role=figure` named by its title), `[data-chart]`
            (the drawing, its type), radio group "Show as" (Chart, Table), region "<title>, table" (`[data-chart-table]`),
            buttons Copy CSV, Save PNG, Enlarge, Code (`aria-pressed`), region "Chart source", dialog "<title>"
            (`[data-chart-enlarged]`), `[data-chart-source]`
  Expected: a ```` ```chart ```` fence, or one opened with a type word the reader takes (```` ```bar ````, `donut`, ...), is
            read by `shared/chart-block.ts` and drawn as a card (mockup B): title and subtitle top left, a Chart / Table
            switch top right, the chart (src/charts/, its own lazy chunk: nothing loads it, Motion or d3 up front), and a
            foot with the source line and Copy CSV, Save PNG, Enlarge and Code; while the fence is still open the card is
            the same frame at the same height with the header lines read so far and "Drawing chart…" where the chart
            goes (no half-drawn chart, no error flash, no jump when it draws); the entrance plays once, when the finished
            chart first draws (never again for that block in the page: a remount, the notes folding, the window), and
            not at all with reduced motion; a cartesian chart's legend stays one row, the entries that don't fit past
            its right edge behind "+N more" that pages the row on from the first entry that didn't fit until the last
            shows (then "Show first"), so every entry is in reach by pointer and the card keeps the streaming box's height; funnel stages are one solid shape each, and end value labels and bar totals sit clear
            of lines, and of a sideways bar's category name, and a bar's value label at the top of the plot stays inside the
            svg clear of the focus ring; a negative part of a stack is rounded at its far end, with a
            negative total beyond it; a pie or funnel share has one decimal under 10% and is never "0%" for something
            ("<0.1%"), and a slice or stage with no value says "No data" with no share, as does any share measured against
            it (a pie showing a blank slice reads "No data" for its total and gives no shares until that slice is turned
            off, and an Other that folds a blank slice is blank itself); days that fall in two years say their year on the axis, in the tooltip and in the table; Table is a real table of the block's data (the first column's name heads it, dates as the tooltip
            names them, values formatted as the chart's), showing the first 100 rows with "Show all N rows" for the rest,
            and the chart stays drawn behind it;
            from the keyboard a chart is one Tab stop: Left and Right move along the points, slices or stages and Home
            and End jump to the first and last (no wrapping), the tooltip follows, and a polite live region says the
            point's name and value; focusing a line, area or bar chart starts at the last point, and Tab back into a pie
            or funnel returns to the slice or stage last visited;
            Copy CSV copies the data (quoted as the block is written, a label that starts like a formula kept as text
            with a leading `'`) with a "CSV copied" toast; Save PNG saves the card as shown (header, chart, legend,
            source; no buttons) at twice its size in the current theme as `<title>.png` (`chart.png` without one), with
            the page's own fonts and nothing fetched, a label the browser wrapped over two lines drawn line by line, and a legend that doesn't fit cut
            where the card cuts it;
            Enlarge opens the chart larger in a window, Escape closes it and
            focus goes back to Enlarge; in a narrow card (beside an open file) the four buttons wrap two and two and stay
            inside it, and the source line takes its own row before the buttons would squeeze it; Code shows the raw block; a block the reader refuses, or a drawing that throws, is
            "Couldn't draw this chart." with the reader's one-sentence reason over the block's source (a funnel over
            eight stages is refused there with a plain sentence); every label is
            React text, and a source line that is one web address is a link only by the answer's own link rules
            (`linkTarget`, `toolLinkTarget`); a chart in a note before a tool step draws there too; a chart block takes no
            code block's number; a row with more cells than the header, because a label's commas weren't quoted, still
            draws when it reads one way (the label, then one number per series); it is refused when a piece of the label
            is a number ("Visited, 1200, 100%" may be a column the header doesn't name), bar a spaced year that completes
            a date ("Jan 5, 2026"), or when it could read two ways
  Covered:  src/screens/chat/markdown/chart.test.ts (each type, fence words, the streaming box's height against the
            drawn one, whole header lines only, no error while open, the failed card and a throwing drawing, the
            table, Copy CSV, Code, Enlarge and Escape, the entrance once, the source line's link rules, wrapped PNG
            text runs, a PNG's legend cut under "+N more", a funnel over eight stages is refused), src/charts/Chart.test.ts (a lone end label clears its
            last segment, a lifted stack total clears a line point, a top bar's value label inside the svg clear of the focus ring, a funnel stage is one solid shape, a stack's negative
            end, a negative sideways value clear of its name, shares that are small or have no value, days in two years, a crowded legend
            keeps one row and scrolls to its rest, the table first draws 100 rows and reveals the rest, each chart kind's
            arrow, Home and End keys, its one Tab stop and what the live region says),
            shared/chart-block.test.ts (`chartBlockCsv`, a pie or funnel that repeats a label is
            refused, also as a property), shared/chart-block.property.test.ts (labels with unquoted commas, rows that read two
            ways), src/ui/z-layers.test.ts (Enlarge, the chart's and the diagram's, opens on the
            viewer layer, over a routine run's sheet), src/agent/mock-charts.test.ts (the
            demo's blocks, its plain chart answer has no Mermaid fence and its long-legend chart has eight series),
            e2e/chart-card.spec.ts (every type draws, the note's chart in the steps row, streaming height equals drawn
            height, a long legend stays one row at the streaming height and scrolls to its rest, table and back, Copy
            CSV on the clipboard, Code, Enlarge by keyboard, Save PNG's name and size, the failed card, every button inside
            274 and 340 px cards with a readable source line, light and dark), e2e/states.ts `act-chat-charts` (visual light and dark, a11y: the top of
            the chat with the stacked bars as a table), e2e/visual.spec.ts `act-chat-charts-all` (light and dark,
            desktop: the whole chat grown to its height, so the stacked bars with a line, sideways bars, donut, funnel and
            failed card each have a baseline)

Chat: steps, sources and the answer's own cards
  Path:     a finished answer in a chat (`#/chats/stuck`)
  Selector: `[data-steps]` (`TraceCollapsible` button, `aria-expanded`, and Details), `[data-steps-meta]`,
            `[data-sources]`, `[data-approval]`
  Expected: a finished answer has a collapsed Chain of Thought steps line above its card ("Checked Shopify and ShipBob ·
            6 steps", or "3 steps" with no check when no connected tool was read; a step that saved or sent something is
            not "checked") that opens, in place, nested `Trace` rows with tool logos or kind icons and durations, ending
            with Details and `[data-steps-meta]` (the mode only, such as "Smart"; the duration is on the row), the list growing from zero and
            never drawn at full height before its opening animation starts; steps left open while a question waits open again
            by themselves once the resumed turn ends in view and its new trace is read (a read that fails says "Couldn't load the steps." with Retry; a
            row the reader closed, or a turn that ended while they were elsewhere, stays closed); while streaming, `[data-thinking]` is one
            `Trace` row under the newest item with its dots (`WorkDots`) and the newest step's words, shimmering (U-02); the card
            ends with one quiet Sources pill ("{N} sources", chevron) that opens a list of internal tool records (no
            links, no numbered chips, and no pill when the answer cites nothing); a draft to approve is its own card
            after the answer's card, built on the Confirmation pattern (`Item` with the brand-tint `bg-draft-sheet`, the
            draft text in its own box, an "Open draft: <title>" link): a low-risk draft shows the main action (e.g.
            "Approve and send to ShipBob") and "Review and edit", a money or customer draft shows only "Review" (no
            one-tap approve; both open the review window), and once approved the card shows the approved line, with no Undo
            (`[data-approval]` stays on the card); full-shell Skyspace runs hero intensity on
            Today and blank New Task (with its composer, the card fan on a computer or the stacked prompt cards on the
            phone, all in place from the first frame of a load: the composer never drops and jumps back) and softly dims behind messages in
            an active chat; the chat's message column is 880px and its composer 720px
  Covered:  e2e/conversation.spec.ts, e2e/sample-data.spec.ts, e2e/conversation-polish.spec.ts,
            e2e/dots-and-today.spec.ts, e2e/dots-and-today-phone.spec.ts, e2e/new-chat-reload-layout.spec.ts,
            e2e/chat-writing.spec.ts (on the page clock: the status line is one row taking each step's words, running
            with its shimmer; the words show at least three at a time with nothing animating; the answer's text is about
            700px and your bubble about 600px at 1440; an answer that cites nothing has its steps line and no Sources
            pill), src/screens/chat/Steps.test.ts and e2e/chat-fold.spec.ts (steps left open before a question is
            answered are open again when the reply lands)

Chat: the steps window ("What your Inhouse agent did")
  Path:     a steps list's Details, a Today card's back -> Steps, a routine run's Steps, Activity
  Selector: dialog "What your Inhouse agent did", the Plain / Technical switch, `[data-testid="trace-row"]`
  Expected: under the title, the question that was asked; for a routine's run, the routine's name and when it ran
            ("Store check, 6:34 PM", with the day before the time for an earlier day), never its instructions (route 33
            sends the name and time, not the turn's text). Plain view names a model call by the model's name ("Sonnet
            5.6"); Technical keeps the id. A turn the product wrote itself says what it was ("Your Inhouse agent checked back
            on this task by itself."), never its text (`serverTurnTitle`). Opened mid-run, the numbers and steps are read
            again every 5 seconds until the run ends, so they finish right without a reload; after a read that fails the
            next waits twice as long, up to a minute, and the usual 5 seconds are back once one works (a routine's open
            sheet too). A "Problems" (Technical
            "Errors") count above 0 is a button that opens the failed step, moves focus to its row and scrolls to it, the next one on each press.
            A step that asked for approval says "Asked for approval", which stays true once the card is answered. "Waits"
            counts each approval card and question the run put to a person, answered or not, never a change Always allow let through. In Technical view a step with nothing recorded says "Nothing else was recorded for this step.", with
            no Copy
  Covered:  src/overlays/TraceWindow.test.ts, server/do/brand-agent/asks.test.ts (when a run asked a person), server/api/routines.test.ts (route 33),
            server/do/brand-agent/runs-read.test.ts (a server-written turn's title, a running trace),
            src/screens/chat/traces.test.ts (reading a running trace again, the growing wait)

Chat: scrolling (Message Scroller, UI_BASE_V2 D1)
  Path:     a chat -> ask a question -> scroll up while it streams -> Jump to latest; Show more on a long message
  Selector: role "log" "Conversation" (`aria-busy` while an answer's words still come), its scroll box
            (`closest('.overflow-auto')`, role "region" "Messages"), `[data-scroll-anchor="true"]` (the newest
            question), button "Jump to latest"
  Expected: a chat opens at its last question (at the end when the rest fits), except that within a tab a chat the
            reader had scrolled away in comes back with the row they were reading where they left it, in the first frame,
            and the steps, sources and Show more they had open still open (by row, so rows above that changed height don't
            move it; for a chat whose rows are still kept; a reload, a sign-out or another person signing in forgets it;
            a chat left at its end or where it opened opens as it opens); a new question (an ask, Regenerate,
            Retry, a queued one starting) settles near the top with a peek of the turn before, and its answer grows
            under it without moving it, and while the answer is live, or its words are still coming, the view never
            follows its end (U-02, option A: following goes off as the answer goes live, ending any following left from
            before it without moving the view; the question stays where it settled for the whole turn, Jump to latest
            shows once the answer runs below the view and goes to the end once, and the turn's end doesn't scroll to the
            end; a turn with notes still moves the view at the fold, on purpose, to hold the answer card still); a chat
            whose scroll frame opens with an answer already live (a first message in a new chat, a chat opened mid-turn)
            starts with following off, the same; a part whose words haven't started holds a line, so the thread never
            shrinks under a pinned question; the chat's scroll box turns the browser's scroll anchoring off
            (`overflow-anchor: none`), so a Retry from the bottom of a chat after a stopped answer doesn't move the view
            down with the retried answer; after an answer, following stays off until the reader is back at the very end
            (no room held under a pinned question) or taps Jump to latest at rest; with no answer since the chat opened
            it follows as before (a chat that fits opens at its end and stays there); a scroll up (wheel, touch, keys)
            holds while the answer streams and shows Jump to latest, which goes to the end (pressed from the keyboard,
            focus moves to the composer as the button goes); any move the reader makes (a wheel, touch, a scroll key
            with the focus in the thread or on the page, a press in the scrollbar, a drag or a script moving the view
            off the pinned question, or up off the very end at rest, as an overlay scrollbar's drag does, which ends
            following) lets go of the question, so the answer's growth never takes the view back to it,
            and the room held under the question goes as far as the view leaves it or the answer fills it (the view
            doesn't move, and none is left once the thread fills the view, so the end of the thread is the answer's
            end); a chat opened again while its answer is live is the reader's once it has opened at its question; the
            room the fold holds under a turn's answer goes the same way, from the fold on; opening Show more, an
            answer's steps or its sources holds the view (following stops until the reader is back at the end); earlier
            messages load above by themselves as the reader nears the top, and the view keeps its place (a long thread:
            below)
  Covered:  e2e/conversation.spec.ts (scroll up holds, Jump to latest, Regenerate pins the question with no room below),
            e2e/conversation-polish.spec.ts (Show more holds the view), e2e/live-scroll.spec.ts (desktop; the phone runs
            need `PHONE=1`: a wheel while the question is pinned, then the answer runs past the view: no room left under
            it and nothing blank under the answer at the end; a script moving the view while the question is pinned (a
            scrollbar drag) holds to the turn's end; after a turn whose notes fold in a tall view, a drag up past the
            held room and back to the end leaves nothing blank; a chat opened again mid-answer (away to Today and back):
            a drag holds and nothing moves the view down; the side panel opening by itself mid-answer (the thread
            narrows and rewraps) after a drag: the row at the middle of the view is put back where it was, then the view
            holds to the end of the words and never goes down; from the question settling to a second after the answer's last words, with the
            words outgrowing the room under the question after the turn ends, the view and the question don't move a
            pixel, the answer ends below the view, Jump to latest reaches the end; Jump to latest tapped while Stop
            shows reaches the end and the growth after it doesn't take the view down; a Retry from the bottom after a
            stopped partial answer (no room held under a question) is never followed by the browser's scroll anchoring
            and doesn't snap to the end when it ends; the view is checked sample against sample, so a drop at the fold
            followed by a snap back counts as a move down; the first message of a new chat, a diagram drawn after its
            words, at desktop and phone width: nothing moves the view after the turn ends),
            e2e/chat-return.spec.ts (scrolled up with an answer's steps open, away to another chat and back: the
            reader's row within 2 px and the steps open; the same on an answer a page had cut, whole by then; a chat
            left where it opened opens there again),
            src/ui/agent/view-memory.test.ts (a place, open controls and row keys per chat, the place cleared at the
            end, as many chats as are kept, forgotten together), src/state/history-ahead.test.ts (the place and the row
            keys go with the kept chats),
            src/ui/agent/follow-end.test.ts (at rest it follows as before; something opened at the very end holds the view
            while it grows; the pin's peek is passed to Message Scroller;
            after a wheel the room under the question shrinks by what the answer fills and the end turns following back
            on; a script's move off the pin is told to Message Scroller as the reader's and gives back the room it left;
            at rest at the very end of a pinned answer it goes to following the end; a chat mounting with its answer
            live is handed to the reader once pinned, and a drag holds; a press in the scrollbar or a scroll key outside
            a field takes over, a key in a field doesn't; a chat mounting with its answer live keeps it off until the
            reader is at the end; the words outgrowing the pinned room leave it off until the reader is at the end;
            following from before the answer ended without unpinning a new question; Jump while live doesn't turn it on,
            ending at the end does; holdView stops it; a wheel down at the very end at rest moves nothing, so it comes
            back after the frame, a wheel up doesn't bring it back), e2e/motion.spec.ts (MOTION=1 only: the question
            settles in the top 40%, the pinned question and the view never jump more than 4px, Jump to latest goes to
            the end)
  Gaps:     a Retry that hides more rows than it adds (question, answer and note) doesn't pin the new question (Message
            Scroller only anchors a row added past the old count)

Chat: a long thread (more than 100 rows)
  Path:     a chat of 500 messages -> scroll up until every earlier page is in -> scroll through it, with an answer
            streaming and with the side panel opening
  Selector: `[data-chat-msg]` (every row, drawn or not), `[data-chat-msg][data-stub]` (a row far from the view),
            `[data-earlier-pages]` (above the log while there are earlier pages: empty, a "Loading earlier messages"
            spinner, or button "Couldn't load earlier messages. Try again" in a `role="alert"`), `[data-earlier-more]`
            (button "Show earlier messages", drawn only with the focus); the demo's long chat:
            `#/chats/long-thread` (the `longChat` data override, `fx.seed({ demo: { longChat: 250 } })`, 250 questions
            and answers; `longChatParts: 2` splits each answer into that many messages, so a page can start part way
            into a turn)
  Expected: the thread is paged 50 messages at a time and opens at its newest, with one read. The next page is asked
            for by itself once the top of the thread comes within a view of the reader (a scroll up, or a thread that
            doesn't fill the view once it is placed), never while the chat is still being placed at its end, and never
            twice at once; the rows it adds above keep the row the reader is on where it was. The row above the log is
            one height whether it waits, reads or offers a retry, so nothing moves when a read starts or fails. A failed
            read shows "Couldn't load earlier messages. Try again", announced as an alert, and asks again only from that
            button; a retry from the keyboard keeps the focus in the thread while it reads and puts it back on the
            button if the read fails again, unless the reader has moved it elsewhere (the composer) by then. While
            there are earlier pages and no read failed, a "Show earlier messages" button is the thread's first stop with
            Tab (a screen reader finds it too): hidden until it has the focus, then a soft button in the same row. It
            loads the next page, says "Loading earlier messages" while one is out (pressing it then does nothing) and
            keeps the focus through the read, so the next press loads the page before; a keyboard retry that works
            puts the focus on it. A page that starts part way into a turn shows the turn's tail as its own
            top row, and that row keeps its key once the earlier page brings the rest of the turn, so it is never
            drawn again, the view holds and no further page is read without a scroll (`src/screens/chat/row-keys.ts`).
            It keeps the key when the reader leaves the chat and comes back in the same tab (`src/ui/agent/view-memory.ts`),
            so they land on that row with its steps as they left them. A failed first read keeps "Couldn't load this
            task. Try again". Once it holds more than 100 rows
            (`WINDOW_FROM`), a row more than about six views from the view is a stub: an empty row of exactly the height
            it had (a row of its own id, same place in the log), and it is drawn again when it comes within about three views
            (`src/ui/agent/row-window.ts`). The newest 8 rows, a row holding the focus and a row the text selection
            touches are never stubs. So the page
            stays small (about 1,500 elements for 500 messages, not 10,000), a page of earlier messages, a scroll and a
            streamed word cost the same as in a short chat, and no main-thread task passes 200 ms. The reader's place
            never moves: a stub is as tall as its row, and when a returning row is another height (the thread was made
            narrower, or the time marker left the old first row) the view is put back on the row the reader was on. A
            wheel turn moves the row they are on by exactly the turn, also while words stream into the newest turn and
            while the side panel opens. A short thread draws every row, as before. Limits: browser find (and print) see
            only the rows that are drawn; a stub and every other row of a long thread but the newest 8 are drawn
            `aria-live="off"` (a stub and the row that replaces it are different elements, so the attribute is on both,
            and a row that comes back isn't read out as news), and a stub is out of the keyboard order; a row that comes back starts as it first
            drew (an opened Show more or steps list closes). The first page stays 50 messages and rows keep
            `content-visibility` off: on house both measured as no real gain (2026-12-17, #2182: drawing the full first
            page is about 80 ms of a 600-1,000 ms open, most of it the read; `content-visibility` saved about 4 ms)
  Covered:  e2e/long-chat.spec.ts (500 messages in the demo: no task of 200 ms or more while every earlier page loads,
            while the full thread is scrolled end to end and while an answer streams into it, most rows are stubs and
            the page stays under 4,000 elements; every row keeps its place in the thread through a walk of wheel
            turns up and down, each moving the row the reader is on by exactly the turn; the same after the thread
            was made narrower, while an answer streams, and with the side panel opening mid-answer; rows that come back
            at the top are `aria-live="off"` and the newest 8 are not; a row holding the selection stays drawn when the
            view goes far from it; scrolling to the top reads the next page with no button and no click, the row the
            reader was on within 1.5 px as it lands, opening reads one page only, and every page comes in by scrolling
            alone; a chat of two-message turns whose first page starts part way into a turn: the row the reader is on
            within 1.5 px as the earlier page lands, the cut turn's row still in place, and no second page read without
            a scroll), src/screens/chat/row-keys.test.ts (a cut turn keeps its key as the page before it lands, two cut
            turns differ, the turn being answered keeps its Send key), src/ui/agent/earlier-pages.test.ts (asks within a view of the top and not before; nothing while the
            chat is being placed, then a thread that doesn't fill the view asks; no second read while one is out, the
            next once it lands with the top still in range; a failed read never asks by itself, its button (in an
            alert) does; a keyboard retry keeps the focus in the thread and returns it to the button on a second
            failure unless the reader moved it meanwhile, a pointer press doesn't move it; "Show earlier messages" asks,
            does nothing while a read is out and keeps the focus through it, and a keyboard retry that works lands on
            it; one height in every state), e2e/long-chat.spec.ts (Tab from the thread reaches "Show earlier messages",
            drawn with the focus, and it loads a page with the focus kept), src/state/history-pages.property.test.ts (any chat size, page size, asks close
            together and failed reads: the thread is always the chat's newest messages in order, each once, with no
            gap, and all of them once every page is read)
  Gaps:     the same run on the product build is measured by the sandbox bench's S7 (`e2e/real/speed-bench.spec.ts`,
            which lets a page the thread reads by itself land untimed and reports both counts), not by a spec; screen reader and keyboard reading of a long thread aren't
            browser-tested

Chat: your message
  Path:     a chat -> ask a question (a long one, a reply, with files)
  Selector: `[data-chat-msg]` with `[data-slot=bubble]`, `[data-long-text]`, button "Show more" / "Show less"
            (aria-expanded, aria-controls), Copy message, Edit message
  Expected: your message is a Message at the end with a Bubble in the app's look (the `bubble` fill, rounded, the
            reading size, up to the prose measure); a long one shows eight lines with Show more on Bubble's collapsible;
            Copy and Edit sit beside it on desktop (hover or focus) and under it on a phone or touch screen; files show
            under it. Asking a question again in its place (Edit, Regenerate, or Try again on a failed answer) first takes
            back the cards it still has waiting, those of its follow-up turns too, before the new answer starts, also after
            a reload: only the new answer's card can be approved. A card goes whole: a fix with every step, a shared list with
            every item, an earlier question's items on it included. Once part of a list was answered, what's left waits on a
            card of its own: it goes when this question put something on it, and stays when it holds only other questions'.
            One approved, going out or gone keeps its course, a later question's card stays, and so does every card when the
            send is refused. Once the cards are taken back the question is in the chat: a pause that lands at that moment
            cancels it there as it does a waiting message, and a release only makes it wait. Undo brings the old answer back
            with its card reading "Withdrawn": it isn't asked again. The next answer's start tells the agent, once, which card was taken back. Retry on a stopped answer leaves its cards on the
            screen, and waiting
  Covered:  e2e/conversation.spec.ts, e2e/conversation-polish.spec.ts, server/do/brand-agent/replaced-turn.test.ts (which
            cards go and which stay, a list answered in part, a refused send, a pause or a release while they're taken back, a
            send again under its key, what the agent is told of it), src/state/chat-run.test.ts (the turn sent, after
            a reload too; the demo's edited question and its Undo)
  Gaps:     a card a stopped turn
            was still making as the edited question went in (up to about 5 s) can land after it and wait

Chat: time markers
  Path:     a chat (`#/chats/refunds`), or a new question
  Selector: `[data-thread-marker="time"]` (a Marker separator inside the row it heads)
  Expected: a centred line with the time ("Today 8:03 AM", "Yesterday 8:03 AM", "Mon, Nov 16, 8:03 AM", "Nov 2, 8:03
            AM", through `fmtMarkerTime`) before the first message with a time, before any block that starts an hour or
            more after the last time, and at a day change; a turn the server wrote takes its marker above the note it
            opens with ("Your Inhouse agent carried on with this task by itself."), not under it; the person's message
            time comes from the `turn.queued` frame (live), `at` on the stored message (history) or the chat's time
            (sample chats); answers' work rows show no time of their own
  Covered:  src/screens/chat/markers.test.ts (rules and properties: only before a block, never twice in a row, a day
            change always marks), src/screens/chat/view.test.ts (the question's time), e2e/conversation.spec.ts (one
            marker heads a new chat, none for a question a minute later), e2e/memory.spec.ts (the marker reads the
            demo's time after a reload)

Chat: model switch marker
  Path:     a chat -> Model: Smart -> Fast -> ask ("Chat: the mode picker")
  Selector: `[data-thread-marker="model"]`
  Expected: "Switched to <model label>" above an answer turn whose model differs from the answer before it (answers
            without a model don't count; a change inside one card isn't marked; a model the Models list doesn't name
            gets no marker, never a raw id); it shows as soon as the run starts (from `turn.started`, above the status
            line), not when the first part arrives, and is the same marker the first part then brings
  Covered:  src/screens/chat/markers.test.ts, src/screens/chat/view.test.ts, e2e/conversation.spec.ts

Chat: queue and edit
  Path:     send two messages mid-answer, Edit a question
  Selector: queued message, "Editing" label, Retry
  Expected: a message queued over an answer shows above the composer at once and is saved until the agent has it (it
            can be taken back while its file uploads, which ends the upload; its buttons wait only for the agent's
            answer); messages go in the order they were typed, one behind a file still uploading too, also when it's
            asked after the answer above has ended (it waits as a chip; Regenerate and Send now go ahead of it), and
            its answer is followed even when a question sent meanwhile fails. Stop pressed before a question has left
            keeps it unsent, with Try again. A send that failed, or a reload before the agent had it, leaves it Paused
            with Edit, Send now and Remove, and Send now never asks it twice; a reload keeps its words, not its files
            (product). Its failed line has no Try again of its own: the waiting message's Send now is the one way to send
            it. A question in the thread that failed, or whose send hadn't answered, comes back from a reload
            the same way, each of several, whatever the composer holds, but never one that was edited or deleted
            (product); one that had files or a quote says under its words that they weren't kept
            (`[data-queued-lost]`), and still does when Send now fails (in the failed line, when nothing was
            answering). Stop ends that answer only and the queue carries on, and so does Undo of a Regenerate with a
            message queued behind it. Send now keeps the model the message was queued with, after a reload too; one
            refused because that model was turned off goes on the one picked since. Send now, Edit and Remove on a
            message the server holds count once: its buttons are off until the server has taken it out of its queue,
            and come back if that fails (nothing is sent then). A message taken out of the queue leaves nothing in the task,
            no question and no "You stopped your Inhouse agent.", live and after a reload; one stopped while it was being
            answered, or already in the thread as the next one, keeps both. Escape in an edit restores the draft. Asked again after
            a reload (Regenerate, Edit, Retry, Try again), a question keeps its quote and files. Send now ends the
            answer it replaces even before that one started (still getting its runner, or back in the queue after a
            start that didn't take), a fix started from Today too, so it is never answered as well; a long job's step
            it ends that way carries on after the answer; a message queued behind an answer that asks a question waits
            too: it stays a chip (Remove only, no Send now or Edit), the task reads as waiting for the person, and it
            runs after their answer's turn, or once the question expires or is given up; removing one leaves the others
            waiting; however many wait, the answer gets in; a message sent after the answer, while its turn still waits
            to start, queues behind it (Send now too) and the task says Getting started, or what it waits for; a task
            put in the trash meanwhile never runs it
  Covered:  e2e/conversation-polish.spec.ts, server/api/chats.test.ts (a stored file keeps its id),
            src/state/chat-queue.test.ts (the order behind an upload, also once the answer above has ended, a message
            taken back, Stop before a send, a failed send, the queue's model, Try again from the stored thread),
            src/state/session-product.test.ts (a reload before the agent has the message),
            src/screens/Chats.queue-focus.test.ts (where focus goes after Send now and Remove, also on a slow server),
            src/screens/chat/queued-chip.test.ts (the line about lost files and quote),
            server/do/brand-agent/core.test.ts and server/do/brand-agent/jobs/engine.test.ts (a now message before the
            turn it replaces went live), server/questions/questions.test.ts, src/screens/chat/view.test.ts and
            src/state/chat-run.test.ts (a message queued behind a question), src/screens/chat/view.test.ts and
            server/do/brand-agent/projection.test.ts (a message taken out of the queue shows nothing)
  Gaps:     a question ended before it started never reached the agent, so the new message has to stand on its own; the
            chip's missing Send now while a question waits has no browser test; the demo sends a queued message right
            after the question instead of holding it

Chat: runs in the background
  Path:     start an answer -> open another chat or the Library -> come back
  Selector: a working row's `[data-edge-light]` (hidden description "Working now"); a finished row's `[data-unread]`
            ("Finished, not read yet"); a waiting row's `[data-needs-you]` pill ("Needs you")
  Expected: a task working in the background has a 1px light running round its row's rounded edge (sidebar and See
            all) at one even speed (it travels the row's border box with `offset-path`, so a wide row's long sides and
            ends get the same pace), its lap's start taken from the task id so working rows don't move in step; with
            reduced motion, or a browser without a box `offset-path`, it's a still 1px `--border-strong` outline; it
            goes when the turn ends; a turn that ends while its task isn't open leaves a 6px sapphire dot at the row's
            end (it fades in over 220ms, at once with reduced motion) and the title in ink, until the task is opened;
            the open task never gets one; the server keeps when the person last opened each task (`openedAt` on the
            chat list, route 177 `POST /api/chats/:id/opened`, written once per open and again when the open task's
            turn ends, never per render), so a task whose last answer ended after that (by when its end was shown, not when it was stored) carries the dot on every device,
            a turn that ends with no tab open included, and opening it on one device clears it on the others at their
            next list read (the write tells their tabs to read it); a task started here counts as opened as it's
            saved (no separate write); a task on screen in a hidden tab isn't being read: a turn ending there marks it,
            and coming back into view on it writes the open; the open time only moves forward, even when a read from
            before an open lands after it; stored tasks counted as opened at their last answer when this came in; the browser keeps no list;
            the demo's sample has three tasks finished since last opened (Friday's email, Order 4601, Weekly numbers),
            and its opens are kept with the demo's state until Reset demo; a task where a card or question waits
            on the person (the Approvals badge's own lists, matched by the card's or question's `chatId`) shows a
            "Needs you" pill instead, title in ink; one mark per row: Needs you, then working, then not read; on hover
            the "···" button keeps the row's end and the dot or pill moves left of it, the title's start never moves;
            the whole answer is there once; deleting a chat stops its run and Undo brings it back with a stopped note
  Covered:  e2e/run-lifecycle.spec.ts, src/ui/chat-row-state.test.ts (priority, settle rules, the not-read rule as a
            property), src/state/unread.test.ts (server times, one write per open, another device's open, a hidden
            tab, two writes on their way, sign out), src/agent/http/chat-client.test.ts (the open time never goes back,
            no write for a chat not saved yet),
            server/api/chats.test.ts (route 177: own chats only, never back in time, the rev kept),
            e2e/api/matrix.spec.ts (row 177), src/shell/asks-count.test.ts (the tasks that show Needs you)
  Gaps:     a dot from a turn that ended in the demo doesn't survive a reload (the demo keeps no turn's end)

Chat: See all and management
  Path:     sidebar -> See all (`#/chats/all`)
  Selector: search box, row menu, Select
  Expected: search filters by title over every task: the page reads the tasks past the first 50 when it opens, shows a quiet
            row under the list while it does, and "Couldn't load your older tasks." with Retry when a page fails, so "No
            tasks match" is only said once every task is read; rename, pin, copy link, delete with Undo, bulk delete
            (Select all takes every task, however many, and reads "Select all 200" while some aren't showing); demo open-chat bar offers
            Export (hidden in product); a reload keeps changes until Reset demo. "Task pinned", "Task unpinned" and
            "Deleted N tasks" show once the server has taken the change: a refused one shows only the refusal, and N (with
            its Undo) counts only what was deleted
  Covered:  e2e/chats-manage.spec.ts, e2e/real/product-hides.spec.ts (no Export), e2e/sample-data.spec.ts,
            src/screens/chat/ChatList.paging.test.ts (an older task found, a failed page and Retry, a list that couldn't
            be read, Select all over 51 tasks), src/agent/http/chat-client.test.ts (the pages, the pins),
            src/state/store-refusals.test.ts (a refused delete or pin, a delete with one group refused),
            server/api/chats.test.ts (older pinned tasks come with the first page)
  Gaps:     the product-side hide isn't checked in a browser (dropping its guard in TopBar.tsx fails no
            test); a task past the first page deleted in another tab stays listed until
            a reload

Chat: links
  Path:     `#/chats/<id>`, an unknown id or page
  Selector: URL
  Expected: Back and Forward move between chats; an unknown link lands where it would anyway and says so
  Covered:  e2e/cross-screen.spec.ts, e2e/mock-behaviour.spec.ts, src/agent/mock-script.routines.test.ts,
            e2e/state.spec.ts

Chat: mock answers
  Path:     ask a routine request or an off-script question
  Selector: routine row, suggestion chips
  Expected: a schedule and a time make one routine; an off-script question gets "can't answer from your tools yet" with
            chips
  Covered:  e2e/mock-behaviour.spec.ts (a chip's click), src/agent/mock-script.routines.test.ts (the words and the
            chips)

Chat: an action card in an answer (Stage 1 M2-H, the product; batches and admins cards, Stage 1 M3-U)
  Path:     a product answer whose agent proposed an action (the `ask` part); the demo's "VIP tags for big spenders"
            chat (its 450-change batch) and "Wholesale and gift tags" chat (a Needs a check, an ask card, a nudged ask
            card)
  Selector: `[data-action-card]` inside the answer's card
  Expected: the card reads itself (`action(id)`) and is the one Approvals shows (see Approvals above, batch and admins
            cards included); an `action.updated` for it in the followed run reads it again, one for another card or an
            older rev doesn't; a card it can't read says so; the full list loads with its first opening (a lazy chunk,
            outside Today's first load); an approval given here (Allow once, Always allow, Approve, Approve all, Always
            allow this tool) goes out at once, as one on Approvals does: no countdown and no Undo (#1570, 2026-12-11; the
            route still accepts an old tab's `from` and ignores it). The approval card redesign (Dec 18): a meta line (the
            tool's logo and name, the kicker in its state's colour, when it was asked on the server's clock, Open), a title
            that never changes after an answer (struck through on a No or a take back), a hairline `[data-card-line]` that
            fills while the card goes out and completes once it's done, the outcome in its own line `[data-card-outcome]`
            (`aria-live`; a card that's gone says "This isn't there any more." there), the title taking the focus after an
            answer with the app's focus ring when the keyboard gave it (`:focus-visible`), rows, more, says, the risk line and the routine line stepping back to muted-foreground once
            done (`data-out`; by colour, not the board's .6 fade, which broke the contrast floor), and the answers
            (`CardAnswers`) folding away (`[data-card-fold="folded"]`, inert, then gone after the fold), also when the
            card was answered elsewhere; four answers stay on one line at desktop width, in the card and its side sheet,
            with the connected tool's "Always allow this tool" label too; the time moves on each minute from the server's clock; the logo sits on its
            light tile (DESIGN_APP's logo rule); a teammate's card in a run report says whose it is; the answer
            pressed here stays drawn and disabled, its arrow out, while the card goes out, and a card read cold as going
            out draws none; a refusal stays in view after the fold; a failed read again stands in the answers' place
            (`[data-card-actions="failed"]`); before its first read the card is three pulsing bars and "Loading the
            action." (`CardSkeleton`, the same in the chat's stand-in); the kicker rolls between its three words by
            phase (`[data-kicker-word]`, the shown one `[data-card-kicker]`) and the outcome arrives word by word
            (`[data-word]` spans in one live line), the going line lifting away as it does; reduced motion makes every
            change instant
  Covered:  src/screens/chat/AskCard.test.ts, src/screens/chat/AskCard.instant.test.ts (the pressed answer, the fold,
            the refusal after it, the unread look, the kicker's roll and the outcome's words), src/agent/http/actions.test.ts, server/outbox/outbox.test.ts (an approval
            goes out at once, single and batch, and the route's `from` changes nothing), src/agent/mock-actions.test.ts (the demo's
            batch in its chat, desktop and phone, both themes), src/agent/mock.asking.test.ts and
            e2e/asking-demo-phone.spec.ts (the demo's ask cards in their chat: Allow once, Always allow, It didn't go
            out, a Pause after an approval)
  Gaps:     no product browser spec (it needs a container turn that proposes an action; see Gaps above)

Chat: a proposed team rule
  Path:     a task where the agent proposes a team rule, new words for one, or retiring one (the `memory` part); the
            demo's "What to feature in Friday's email" task
  Selector: `[data-rule-card]` (`waiting`, `approved`, `rejected`, `replaced`, `changed`, `withdrawn`, `removed`),
            `[data-rule-was]`, `[data-rule-text]`, buttons "Approve: <words>" and "Reject: <words>"
  Expected: the proposal is a card of its own at the end of the turn that made it, under the answer (also while the
            answer is still being written, whatever came first), in the exact words that would be saved: a change
            shows the old words, then the new, line breaks kept. Asked for again while it waits (the answer regenerated,
            a save retried), that turn shows the card of the proposal that waits, in its stored words, and an
            earlier card of the same proposal leaves the task (Stop then Retry shows one card, not two). An Admin's card reserves room for
            Approve and Reject and their caption while it checks the proposal (e2e/real/chat-open-ahead.spec.ts).
            An Admin has Approve and Reject, the same decision as Plugins > Memory
            at the revision the words had; a note about the words (contact details, a character nobody can see)
            shows too. A Member reads that it waits for an admin, with no buttons. Once decided, here, on Team memory or
            by anyone, the card says how it ended and has no buttons, also after a reload. A proposal that newer words
            replaced can't be approved from its old card: an Admin's card says it changed, shows what waits now and opens
            Team memory for it, a Member's says it was replaced. One taken back says so for good, whatever is proposed
            after it, and so does one whose rule an Admin removed.
            A failed read says so with Try again in the buttons' place. A turn
            the person stopped keeps its card, and an Admin still decides on it: the proposal waits whatever became of the
            turn. A person's own saved facts never show a card. In the demo the card is drawn as it stands from its first
            frame, so opening the task moves no row
  Covered:  e2e/memory-approve.spec.ts (an Admin approves and reloads; a Member has no buttons), e2e/visual.spec.ts
            (`act-chat-team-rule`), src/screens/chat/MemoryCard.test.ts (each state, the press, late and failed reads,
            line breaks, no read once settled), src/screens/chat/open-messages.test.ts (one card per proposal),
            src/screens/chat/bubbles.test.ts (the card under the answer, live and ended),
            server/api/memory-approvals.test.ts (how a proposal stands, and who is given the words),
            server/mcp/tools/memory/tools.test.ts and server/do/brand-agent/proposed-rule.test.ts (the card a tool call
            sends, and an admin pointed at the card, or at Plugins > Memory in Slack), src/agent/mock.memory-approval.test.ts (the demo), src/agent/http/client.test.ts,
            e2e/motion/switch.spec.ts (the demo task opens without a row moving)
  Gaps:     no product browser spec (it needs a container turn that proposes a rule); proposals made before the card
            existed show none; how a settled one ended is read from `audit_log`, which has no index on `target_id`, so
            that read grows with the log; the demo proposes no rule from a typed "Remember that"; in the product the card
            reads how it stands after the thread shows, so an Admin's can grow as its buttons come in

Chat: a long job's progress, Cancel and result (Stage 1 M1-D, the product; demo PR 2, the demo)
  Path:     a product chat whose question became a long job, or the demo's seeded job chats (`catalog-audit`,
            `seasonal-restock`, `ad-spend-audit`) and typed long tasks; reload it, or open it from another tab
  Selector: `[data-job-status="running"]` (heading "Working on a long job", its last progress line and helpers, button
            Cancel job) and `[data-job-status="ended"]` (heading "Long job finished" or "Long job stopped") above the
            composer
  Expected: while the job runs, the row shows its last progress (or that it keeps going on its own, or waits for an
            answer to its question) and Cancel job (route 101) ends it at once, between turns or on a live turn, with any
            turn waiting to carry on from a change's result, and a card its task left open starts none when answered; a job
            that ends while its question waits (Cancel job, a Pause) keeps what the agent remembers of the chat, so the
            next message goes on from it without asking that question again; the row
            becomes the stopped card and the focus moves to its heading; once it ends, the card says how (done, its
            budget, the team's monthly spending limit, the 8-hour limit, no progress, a failure, stopped, taken over) and how long it ran (never its cost,
            DESIGN.md section 1), until the person writes again; a polite status line says each change; the stored job
            (route 100) is read again when the followed turn or run ends, when a chat notice names it (one
            comes at a job's end too, so a job that ends while it waits on its question leaves no row behind), after a
            reconnect and when the tab comes back (no timer, whether or not the socket is open), and a chat started a moment ago is read only after its own save
            answers (never a 404); the bell gets one notice per job. Turns the server wrote never
            read as the person's: a job's continuation shows "Your Inhouse agent carried on with this task by itself.",
            an action's resume "Your Inhouse agent went on once the action was settled.", a question's resume and a
            check-back nothing, live and after a reload, never as a queued chip, and Try again never offers the server's text (none at all
            on an action's or question's resume); a question that became a job shows no failure or "You stopped" for its
            limit or the server's cut, whatever events land before its job starts, nor does a continuation (or a
            question's resume inside the job) that carries on, is retried or ends for its budget (its card says so); the
            turn that picks the task up after the person's answer or an action's result carries on as a job the same way
            when it reaches its limit (#1691), and Try again on that job's failure offers no question; a
            person's Stop, Cancel or new message still says "You stopped"; a job's turn that ends on a note about what
            comes next, not its answer, carries the job on (the answer ends with the line "Task complete."; at most 4
            such turns in a row, then the job ends done as before); a job's turn refused because other tasks hold the
            rest of the month's money waits before its next step (1, 2, 4, 8, then 16 minutes) and, refused a sixth
            time in a row, ends for the monthly limit; that line never shows: a stored answer draws
            without its final done line in the chat (words still being written keep theirs until the turn is
            final), while the stored text keeps it for the engine, and the data export (route 95) keeps rows exactly as stored
            (`withoutJobDoneLine` in `shared/job-done-line.ts`, the engine's own match re-exported by the job
            rules); the agent's history tools leave the server's
            notes out, and reading a past chat gives each of the person's messages with what they quoted (for a task
            started in a Slack thread, what the thread said before) and the names of the files they attached, and a message
            longer than one answer holds (4,000 characters) says where to read on, to its end. A question card's
            questions and answers are read with the chat, and history search matches their words, only for the person
            the card was asked of.
            In the demo: `catalog-audit` shows a seeded running job with 2 helpers working, answers
            follow-ups while keeping the job running, and Cancel ends it and adds a bell notice (`A long job stopped`);
            `seasonal-restock` shows a finished 18 min job with two carry-on notes; `ad-spend-audit` shows a job
            stopped at its budget; regenerating any of these seeded opening questions replays its seeded opening answer, and
            where no job runs there it starts the job again (the turn stops at its limit, the job carries on to the
            chat's last seeded answer); a job ended by Pause, Delete or Cancel keeps its bell notice after a reload;
            a demo scenario that shows no jobs ends a running typed job as cancelled;
            a typed long task stops its opening turn at its step limit and promotes to a long job on the demo clock,
            stepping helper counts from 2 to 0 (respecting `s:job_cap` when set at or below $1.45)
  Covered:  shared/job-done-line.property.test.ts (only a final done line goes, never mid-text, steady),
            src/screens/chat/parts.test.ts (a stored answer draws without the line),
            src/screens/chat/job-view.test.ts (with a property over event orders), src/screens/chat/job-status.test.ts,
            src/agent/http/chat-client.test.ts (the read waits for the chat's save),
            src/screens/chat/view.test.ts, server/do/brand-agent/job-rows.test.ts,
            server/mcp/tools/history/notes.test.ts (what a read of a past chat holds, and questions with their answers),
            server/do/brand-agent/jobs/engine.test.ts and server/do/brand-agent/jobs/rules.test.ts (a note turn carries on, the done line ends it;
            Cancel job and a Pause on a waiting question keep the session), runner/test/store/deferred-resume.test.ts
            (on the real CLI, a message after a closed question gets one answer and never runs the question again),
            src/agent/contract/agent.contract.test.ts (`job`, `cancelJob`), src/agent/mock-jobs.test.ts,
            src/agent/mock-jobs.ending.test.ts,
            e2e/jobs-demo-phone.spec.ts (phone, both themes, axe), e2e/visual.spec.ts, e2e/real/job-card.spec.ts (routes
            100 and 101 answered by the spec; axe in light and dark, desktop and phone), e2e/api/jobs.spec.ts (sandbox
            deploy: a cut turn becomes a job, the tab closes, a container is killed mid-step, one result and one notice;
            Cancel between turns and on a live turn), e2e/api/job-soak.spec.ts (sandbox deploy, named runs only: the
            2-hour job)
  Gaps:     a job started from another tab while this one has the chat open and shows no job appears on the next open or
            reload (the reads on a notice and on return to the tab run only while a row shows); container survival
            across reloads and multi-hour timing use seeded stand-ins in the demo

Chat: a job a connected tool started comes back on its own (check-back)
  Path:     a chat -> ask for something a connected tool makes over time (an image or a video in Higgsfield; the demo:
            "Make a launch video of the Trail Shell Jacket", the invented Brightframe) -> the agent says when it'll look
            again -> the result arrives with no new message
  Selector: none of its own: the agent's sentence, then its next answer in the same chat (the demo's: the clip's
            `[data-file-card]` and `[data-output-video]`)
  Expected: the agent waits once in its turn (the tool's own wait or status read; the hub ends a tool call at 60 s, so
            most images land there). If the job isn't done it calls the `check_back` tool (always loaded, so a turn
            that ends without a tool search, such as an approved action's, still has it) with 1 to 10 whole minutes and
            a note to itself (at most 500 characters: the job, its id, the read to use), tells the person when it'll
            look again and ends its reply. At that time the server opens a turn in the same chat, the way an action's
            result comes back; the chat shows nothing for that turn itself (no bubble, no queued chip, no "checking
            again" line), only its answer: the result, a plain failure, or the next check-back. Rules, all in the
            brand's agent object (`server/do/brand-agent/check-back.ts`): one check-back waits per chat, not counting one whose task was stopped (a second call
            is told when the first is due, which covers every job started there); at most 3 in a row, after which the
            agent says plainly the job is still running and that the person can ask again; a person's new message
            starts a fresh count; never from a routine's run or a long job's step (each is refused with what to say
            instead). The person's Stop on the turn that set one cancels it, and so does one on any turn of its
            task, or Cancel on its long job; one whose turn already waits ends with that Stop, and a Stop on a check-back's
            own turn ends the rest of the task too (the changes the first message asked for included); a turn that fails keeps it. A turn that only drafts a change again after
            a Stop or a Cancel can't set one, and is told so. Any new
            message of theirs in the chat cancels the waiting one too (a retried send of the same message doesn't): the
            agent answers that message and sets a new one if the job still isn't done, so no result is shown twice;
            and one can't be set while their next message already waits behind the turn. A Stop or a new message that
            lands while the check-back is already being opened still wins: no turn opens and it isn't put back. A check-back
            that can't open yet (the brand paused, a release draining, a full queue, the chat waiting on a question) is
            tried again each minute for an hour, then dropped; one whose turn was cancelled before it started for a
            passing cause is sent again with the same text, at most 5 tries. It never opens in a deleted chat, for a
            removed member, or beside a long job that has taken the chat over. The turn runs as the chat's owner on
            the setting turn's model and thinking level, even if an Admin has changed that mode since (the brand's default
            if that mode has been switched off), with the connections they switched off
            still off, and is never "the person asking" (it can't switch a routine on, and no connect card comes from
            it). A check-back turn that hits a limit fails and says so; it doesn't become a long job. The turn's text is
            an automatic note from Inhouse (`server/prompt/check-back.ts`): which check-back of 3 it is, to read the
            status once, show a done result by its saved name, say a failure plainly, set the next one while the chain
            has room or else say it's still running, with the agent's own note quoted last as data. Prompt v21 teaches
            the tool (the tools section: one status read, then `check_back`, never a loop). The demo shows it end to end
            (`src/agent/mock-check-back.ts`): the first answer's steps are ToolSearch, Brightframe's generate and
            jobs_wait, then `check_back`, and it says it'll look again in about 2 minutes; 2 minutes later on the demo's
            clock the chat opens again by itself (a `check_back` turn, announced like the server's `run.started`, nothing
            shown for it) and the next answer reads the job once (`job_status`) and saves the clip
            (brightframe-455835fc45.mp4 and .webm) with the project's tool link; the person's new message before then,
            or their Stop on the turn, cancels it
  Covered:  server/do/brand-agent/check-back.test.ts (the rules above on the object's real SQLite and scheduler),
            server/mcp/tools/check-back/tools.test.ts (the tool's schema and its words for each answer),
            src/screens/chat/check-back-view.test.ts (the live view shows only the answer),
            server/do/brand-agent/tasks/registry.test.ts (the `check-back` task kind), server/mcp/registry.test.ts and
            server/mcp/server/index.test.ts (`check_back` is in the agent's tool list, marked always-load),
            server/prompt/system.test.ts (prompt v21's rule: one status read, then `check_back`, never a loop, none in
            a routine or a long task), server/freeze/tools.test.ts (the tool's words and the check-back turn's text,
            byte for byte), evals/capability/tasks/cap-14.ts (the paid eval: a job a fixture tool started that is
            still running is checked back on once, not polled), src/agent/mock.check-back.test.ts (the demo's steps,
            the turn opening when due and not before, announced, marked `check_back`, stored with no message of the
            person's, its files; a new message or Stop cancels it, a retried send doesn't), e2e/chat-check-back.spec.ts
            (the demo on the page clock: the first answer, nothing before it's due, the clip as a normal answer with no
            message or words for the check-back; a new message before then cancels it)
  Gaps:     no product spec drives a check-back turn end to end (it opens minutes later and needs a container turn):
            the object's tests and the eval's first turn cover it, the turn itself is live QA's (the demo spec drives
            the chat's side); a check-back turn cancelled by a pause shows the same "this question was not asked" note
            an action's resume does; the demo drops a check-back that comes due while the agent is paused (the product
            tries again each minute for an hour) and forgets one waiting when the page reloads

Chat: the saved notes a task starts with (prompt v29)
  Path:     a fact saved in one task (chat, or Plugins > Memory) -> a new task that never mentions it
  Selector: none: the notes are in what the agent reads, never on the page; the steps "Saving a memory" and "Changing a
            memory" show when it saves or changes one, "Proposing a team rule" when a save is for the whole team
  Expected: the agent uses what the brand and the person told it before without being reminded. A session's first message
            ends with the saved facts (`server/mcp/tools/memory/notes.ts`), before Inhouse's time line: the person's own
            first, then the team's, latest change first, each with its month, in up to 6,000 characters. The person's own
            take at most half of that before the team's get their room, then what the team's leave; the last line
            counts what isn't shown and `memory_search` finds it. Later messages carry them again only once they changed,
            and a turn that ended before the agent saw them, or saved only the session it resumed from, leaves them to
            the next one. A routine, and any task in a
            Slack channel (also once the channel is no longer picked), gets the team's facts alone. Waiting facts are
            never in them. A fact holding an id, an email, an order, phone or card number is left out and counted. A fact
            is one line with its square brackets made round, so it can't pass for a line from Inhouse, and it is data: the
            agent applies it, but a step written in it is never taken. A message near the length limit shrinks the notes,
            never the message; beside what came of a change the person stopped, notes that don't fit come with a later
            message. When the facts can't be read the turn starts without them and the agent searches. A
            question's resume and the store check get none. A chat whose session began again tells the agent so once: the
            person still sees the earlier messages, so it reads them with `history_read` (in a Slack channel it asks
            the person to say it again). A fact for the team is told as proposed, with the link where an admin approves it,
            never as saved; until then the agent goes by the person's words in that task only. A lasting rule or correction
            said beside a small task is saved or proposed in the same turn, also with "reply with only ...": the answer
            comes first, as asked, then one short line on what was proposed (prompt v30); an exception for one task isn't
  Covered:  server/mcp/tools/memory/notes.test.ts (who gets which facts, what is left out and counted, one line for each,
            the limit), server/do/brand-agent/saved-notes.test.ts (when they are sent and sent again, a failed read, the
            store check, a routine, a check-back in a shared chat, a long message, the restart line),
            server/do/brand-agent/start-counts.test.ts (the two reads they add to a start), server/prompt/system.test.ts,
            server/mcp/registry.test.ts and server/freeze (the words, byte for byte), src/screens/chat/failed-step.test.ts
            and shared/step-words.test.ts (the steps' words, older ones too); the paid evals: evals/memory/cases.ts (M04,
            M05 and M20 for a rule said in passing) and evals/cases.ts (R01 to R11 and the second chats of E01 and E02 are
            graded on the answer, a search optional; R12 saves more than the notes hold, so it needs one)
  Gaps:     that the agent applies a note unasked, or proposes a rule said in passing, is the model's choice: the paid
            evals measure it, no test does, and prompt v30 has no paid run yet (v29 missed the rule in 6 of 9); the
            notes aren't sent again after a long chat is summarised (`memory_search` finds the facts); past about 70
            facts the rest are found by search only

Chat: the product's chat (real client)
  Path:     product build on the test build or the sandbox deploy -> sign in as a seeded member -> a chat -> send,
            reload, open a second tab
  Selector: composer, Send, Stop, the pause control, `#/usage`
  Expected: the answer streams from the scripted model; a reload or second tab reattaches to the live run from its
            cursor; send, interrupt and stop act on the turn by id; one writer per chat; pause stops new and live runs
            and resume starts nothing; history, search, memory notes and attached files come from the server; a text
            file with more than 5,000 emails, ids or order numbers (up to 200,000, Stage 2 S-18) still reaches the
            agent's work folder, and a web fetch or untrusted tool call carrying any of them is refused as a leak for 7
            days after the file was last read; a file the agent writes with Write or Edit anywhere in its work folder
            but `outputs/` is refused with where it goes, and one whose name is a type the chat can't save
            (`dashboard.html`) is refused with the types it can (S-11), so the person only hears of files they get (M6
            CAP-01); a file the runner refuses after the query is named, with why, at the end of the chat's next turn
            prompt (prompt v10, S-04), and every turn the person starts ends with the time now, the brand's time zone
            and the person's role (S-05); the agent makes PNG charts, data work and slide decks offline (matplotlib,
            pandas, python-pptx; S-09, S-10); the Usage page matches the ledger and a reached cap refuses the turn; a
            socket without a valid session, a wrong `Origin`, or a removed member is closed; a turn the runner ended
            carries its timing record on `turn.finished` (`timing`, numbers only: the start steps, the runner's marks
            and SDK times, each tool call's length and audit wait, each model call's checks before the send, and the
            rest as `unaccounted_ms`; [runbook-tracing.md](../runbook-tracing.md#a-turns-timing)). Opening a chat reads
            its runs and its answers' steps summaries in one BrandAgent call (the turns of the page's 50 positions only;
            a turn whose records can't be read gets none and is logged, never failing the open), then the chat, the
            history page, its files and its question cards in one D1 batch (route 24: two D1 rounds with sign-in; the
            runs before the history);
            the newest history page of a chat is read ahead when the pointer rests on its row for 0.1 s, the row takes
            focus or is pressed, and for the top 5 of Recent tasks once the chat list is in and the page is idle (3 reads
            ahead at once at most, none for a chat already held or a sample chat; one started here is read once it is in the
            chat list), so the open paints from memory; opening a chat starts its read in the open's own change; the
            chat the address names is read as the app starts, beside the first reads and not after the chat list, and a
            chat older than the list's first page is read once (that read is how the app learns it exists); a page shows
            once the markdown renderer is in too, so an answer never shows as raw markdown; the last 10 chats opened (and up to 5 read ahead) stay in the
            tab's memory, nothing of a chat is written to the browser's storage, and they are dropped on sign-out or when
            another person signs in; repeat re-reads of an open chat (gaps, late-card notices) run one at a time with
            one follow-up, never in a pile, and what this tab saw live keeps its place in time, never under a newer answer;
            the live socket stays the truth, so a kept page never hides newer events; a
            new chat's first question leaves beside the chat's save, not after it, carrying the chat's title, and the
            turn saves the chat when it gets there first (one chat either way; another person's chat id is still not
            found); when both fail, Try again saves the chat again before it sends the question and its file
  Covered:  e2e/api/chats.spec.ts, e2e/api/runs.spec.ts, e2e/api/socket.spec.ts, e2e/api/live-turns.spec.ts,
            e2e/api/pause.spec.ts, e2e/api/attachments.spec.ts, e2e/api/leak-file.spec.ts, e2e/api/memory.spec.ts,
            e2e/api/usage.spec.ts, e2e/real/socket-csp.spec.ts, e2e/real/composer-no-models.spec.ts,
            e2e/real/start-errors.spec.ts (the specs that need a run: the sandbox deploy only); the timing record:
            e2e/api/timing.spec.ts (the sandbox deploy only), server/do/brand-agent/turn-timing.test.ts,
            runner/test/run/timing.test.ts; the read order: server/api/chats.test.ts, server/api/chat-open-counts.test.ts; the read ahead, the keep of 10 and its
            limits, coalescing and sign-out: src/state/history-ahead.test.ts, src/state/history-keep.property.test.ts,
            src/state/chat-open.test.ts, src/state/history-gap.test.ts; the heartbeat after sleep:
            src/agent/http/stream/heartbeat.test.ts; e2e/real/chat-open-ahead.spec.ts (a chat opened after the pointer
            rested on its row, or the row took focus, paints with no read of its own; the top 5 read at idle; a chat's
            address read while the chat list is held, with no new-task screen; no raw markdown with the renderer held);
            which chats are read: src/screens/chat/history.test.ts (`chatSource`); the first question beside the save:
            src/agent/http/chat-client.test.ts, server/api/runs.test.ts, src/state/started-chat.test.ts (a save that failed)

Chat: a turn that can't start or whose runner dies (the product)
  Path:     a chat -> send while every runner is busy, during a restart, or as the runner's container dies
  Expected: a container that dies during a turn fails that turn with Try again, and the task carries on from its last
            saved answer (only a task's first turn, or one whose record couldn't be saved, needs Start fresh, which
            also tells the agent, once, how any change that settled meanwhile came out, when it was asked for in the
            last 8 days: past that only its card says so); a message
            waiting for a runner keeps its place and its 60 seconds across a restart, and the container start of the one
            ahead of it doesn't count against them, however many wait; the answer to a question isn't lost to a full
            runner pool, a busy budget, a Pause or a restart: it waits up to 45 minutes (a Pause doesn't count, and
            starts them again) and carries the task on once it can, and a routine's run stays open until then; past
            that it ends as busy; a long job's still ends with its job on a Pause
  Covered:  server/do/brand-agent/core.test.ts, server/do/brand-agent/jobs/engine.test.ts,
            server/do/brand-agent/jobs/rules.test.ts, server/do/runner/pool.test.ts,
            server/do/brand-agent/p6-seams.test.ts and server/questions/questions.test.ts (an answer that waits)
  Gaps:     an answer already being worked on when a Pause comes ends there, as any turn does; one that had reserved its
            start budget keeps that hold through a Pause: past about 2 hours it trips the `usage_stranded` signal, and
            past a month's end it counts in the month it was reserved in (the ledger can't take a returned hold again)

Chat: speed marks and the speed bench
  Path:     any send, chat open, page change or load -> the browser's performance marks; the sandbox deploy -> the bench
  Selector: `performance.getEntriesByName("ih:send")` and the other `ih:` marks (`src/lib/marks.ts`); no screen
  Expected: nothing a person sees changes. Each action sets its marks in the browser's own memory, in milliseconds from navigation
            start: `send`, `send-ack`, `first-frame`, `badge-live`, `first-words`, `last-word` (a send), `chat-open`,
            `chat-painted`, `chat-settled` (a chat asked for; settled is the last DOM, size or scroll change in the page's
            main region before 150 ms of quiet after the paint, none when it keeps changing for 10 s; watched only on a
            page that asks for it, as the bench and the motion checks do), `nav-start`, `nav-painted` (a
            page asked for), `app-shell`, `app-ready` (a load). A mark is set once per action by the first thing that
            qualifies, one entry per name, and sends nothing. The bench prints one JSON line per scenario (S1 to S10) of
            numbers and scenario names only, with a settled number beside each painted one for the chat opens
  Covered:  src/lib/marks.test.ts, src/lib/marks-settled.test.ts, e2e/real/speed-bench.spec.ts (sandbox deploy, named
            runs only: `-f full=true -f only="real/speed-bench.spec.ts"`; it measures and checks only that its turns end
            done, their timing records parse and its marks are set); e2e/real/first-start.spec.ts (sandbox deploy,
            named runs only: `-f full=true -f only="real/first-start.spec.ts"`; how long a stopped kept-warm runner
            stays down with no send, three times; five first starts on a stopped container from the server's own
            timing record, then five more and five on a running container on a brand with house's count of
            connections; it checks that its turns end done, their records parse and each cold run's runner wasn't up)
  Gaps:     the marks' places in
            the app (the store, the thread, the shell) are proved only by the bench's own run, not by a test of their own

Chat: frame checks for switching, opening, reloading, coming back and sending
  Path:     the sidebar to another chat (read ahead, or seen in this tab); the sidebar to a cold chat; a reload of a
            chat's address; a chat left (for another chat or Today) after scrolling up, then opened again; a message
            sent, its answer written and the turn ended, or stopped while its words come
  Selector: no screen of its own; the frame sampler (`e2e/support/frames.ts`) reads `[data-app-loading]` and
            `[data-page-loading]` (the shell loading), `[data-new-task]` (the hero), `[data-chat-loading]` (the thread's
            skeleton), `[data-markdown-loading]` (raw markdown) and the rows (`[data-chat-msg]`, each one's top and height) in every frame
  Expected: nothing a person sees changes; the checks hold the Smooth UI budgets. A switch shows the new chat's rows in the
            first frame after the click, never a blank or skeleton frame, and no row moves more than 2 px. A cold chat shows
            its skeleton in the first frame, swaps once to rows, and no row moves after. A reload's states only move
            forward (blank, shell, skeleton, rows), with no hero or raw markdown frame and a layout shift of at most 0.02
            after the rows. Coming back puts the reader's row within 2 px of where they left it in the first frame. Row
            places are read from the window, so the whole thread moving counts. After the rows show (a switch, coming back,
            a cold chat) no row grows more than 2 px and the layout shifts at most 0.02; the cold chat's newest rows are an
            action's card, a diagram and a turn with no steps summary, the rows most often drawn late. A send keeps the new
            question within 2 px while its answer is written under it; once the turn ends, or ends after Stop, no row moves
            or grows more than 2 px and the layout shifts at most 0.02 (its card, steps row and Sources are there from that
            frame). A budget a flow misses today has today's worst value as its ceiling (`budget`'s last argument) until
            the item that fixes it sets the budget back
  Covered:  e2e/support/frames.test.ts, e2e/motion/switch.spec.ts, e2e/motion/return.spec.ts, e2e/motion/send.spec.ts,
            e2e/motion/cold-open.real.spec.ts, e2e/motion/reload.real.spec.ts (dispatched only: the `motion` workflow,
            MOTION=1; not in CI's normal run); what the reader had open on coming back: e2e/chat-return.spec.ts
  Gaps:     a diagram this browser never drew that isn't a flowchart, a pie or a plain sequence diagram (a flowchart
            with a subgraph, a sequence with a loop, alt, box or a config block, a class, state, ER, Gantt or any other
            type) still holds the 150 px box while it draws; the sequence sums take text 18 px a line as the harness
            measures it, so a browser whose font measures otherwise lands a few pixels off per line; a flowchart across (LR) whose branches fork again lands up to about a node's height off, so
            the rows under it move by that much the first time

Chat: tool calls wait less (audit record and the hub's per-turn read)
  Path:     any turn that calls tools: built-in ones, connected reads (`apps`), and ones that can propose a write
  Selector: no screen; a tool span's `inhouse.t.audit_ms` and `egress.hub`'s `member_ms` and `list_ms` in a turn's trace
  Expected: nothing a person sees changes except speed. With `AUDIT_BACKGROUND` (server/speed-switches.ts) on in both the
            Worker (whose start then says `auditLate`) and the container, a call that can't propose a write runs once the
            container's root holds its audit record, with at most 8 records not stored yet (past that a call waits for its
            own). The root sends the records in order, one at a time, tries a failed one twice more, and flushes them all
            before the turn ends and before it drops the run's token, however the turn ends (done, failed, interrupted,
            stopped, fenced, timed out, the session crashed). A record still not stored ends the turn at once, failed, never
            done; the turn's later calls that can't propose a write are refused. A call that can propose a write
            (`mcp__actions__*`, `approval_request`, `notification_send`, `code_run`: shared/protocol/writes.ts) still waits
            for the Worker to store its record, so its write proposal is admitted at once, and is refused once the
            session has ended. The audit route closes at the turn's `released`, not at its end. With `HUB_TURN_CACHE`, the
            acting member and a connected tool's listing are read once per turn (5 minutes at most; the acting member by
            the turn's first call that is no tool call, so its first tool call doesn't wait for that read): a tool turned off
            mid-turn can still be called until then, and the argument check runs on every call, against the trust read at
            most 5 minutes earlier in the same turn; a tool not listed is asked again on every call, and a write's approval
            runs on every call. A routine's or store check's turn waits for each audit record to be stored, whatever the
            switch says. Either switch off: as before
  Covered:  runner/test/run/audit-background.test.ts (write admission on every interleaving, order, the cap, a retry,
            a lost record ending the turn, a write nacked after the session's end, every end path and a crash, a start
            without `auditLate`, a v9 Worker), server/do/brand-agent/core.test.ts (the audit route through the end and a
            fence; `auditLate` in the start), server/egress/hub.test.ts ("the turn cache": per turn, run, person, acting
            member and switched-off set, expiry, the argument check), server/egress/script-proposals.test.ts (each
            `code_run` admitted and asking)
  Gaps:     our overhead per tool call on S4 is measured on the sandbox bench, not by a test; a container killed with
            records not stored yet loses them (8 at most) and nothing marks the gap (the Worker doesn't compare its trace's
            `audit` events with `tool_calls`)

Chat: a follow-up reuses the chat's session process
  Path:     a follow-up in a chat within 15 minutes of its last answer, on the same settings -> the turn
  Selector: no screen; the turn's container timing (no `skills_write` mark, a `spawn` a few ms after `user`)
  Expected: nothing a person sees changes except speed. With `SESSION_KEEP` (server/speed-switches.ts) on, a clean turn's
            session process waits up to 15 minutes and takes the chat's next message on the same query, when that start's
            launch (every start field but the turn's own) and its checkpoint match; anything else starts fresh, as
            before. Between turns it has no token and anything it does ends it. Each turn keeps its own token, file
            restore, tool check, files save, checkpoint, audit flush and per-turn limits; the Worker's ledger holds each
            turn to its own ceiling. A tool switched off or changed since the last message (or a tool list that can't
            be read) starts the turn on a fresh process, so the agent never sees a tool as it no longer is; a tool
            connected since is offered on the kept one. A list the hub sent short of a slow connection (its read or
            write list) keeps the kept process without a second read: a tool it lacks is unknown, not removed, and the
            next turn reads the lists again. Every turn, a fresh process's too, sees only the chat's files in `inputs/`
            and `outputs/` (one deleted from the chat, or never saved, is gone, even from a warm container's folder for
            the chat). At the end of each turn whose process is kept, what its user left in the shared temp folders goes (a wipe that fails
            ends the process). One difference from a fresh process: the shell's folder carries
            over (a `cd` on one turn holds on the next), and so do scratch files elsewhere in the work folder. Once its
            process has ended, a chat's work folder stays only while its runner's disk has 2 GB free: under that, a start
            first deletes such folders, longest ended first (never one of a running or waiting process), and is refused,
            so it goes to another runner, if the disk is still low. A start on a kept or prestarted
            process on such a disk ends it and takes a new user, so the same applies. The chat's files come back at its next turn. At most
            16 per container (docs/runbook-backend.md says whose goes first, and when memory is short); 20 turns or 30 minutes per process (a waiting one ends at its
            30 minutes; one with 5 or less left at an answer's end still takes a message already waiting, and while sessions
            may be started ahead the ask after the answer replaces it, so the next one is up before the next message). Off (the Worker's switch, read on
            every start): as before from the chat's next message
  Covered:  runner/test/run/keep.test.ts (take, fresh on a changed setting or ceiling, a requeue, another chat, no token
            between turns, a call or a word while idle, failed and deferred turns, both switches off, the idle limit, the
            stop, a stop, interrupt or timeout on a kept turn, a process that died while idle or once taken, two starts at once, a start
            during the audit flush, the cap under parallel chats, a full pool, the audit flush before `released`, a late
            audit answer, the tool lists read per turn, a tool gained, lost or changed, one the CLI holds that the list
            lost, a list unread, paged or refused twice, one failing once read again, a baseline read that throws, a stop
            during the read, the shared temp wipe per kept turn, none for a turn that won't be kept, and one that fails), runner/test/guards/host.test.ts and
            runner/test/guards/users.test.ts (that wipe: shared places only, the live session's own user only),
            runner/test/guards/host.test.ts and runner/test/run/root.test.ts (a low disk: which folders go and which
            never do, and the refused start), runner/test/run/keep.test.ts (a kept process on a low disk),
            runner/test/run/session.test.ts (a fresh process's first turn in a folder an earlier run left), runner/test/run/spare.test.ts (a spare's first turn reads its baseline and the next is kept), runner/test/run/kept-lists.test.ts (the root's read and word on the lists, a short list read
            once and its missing tools kept, the session's check against it), server/egress/tools-list-counts.test.ts (a short
            write list marked and not kept for the turn), runner/test/run/kept-tools.test.ts (the real CLI: no reconnect when nothing gained, a
            tool gained offered, a changed entry not reaching the model on a reconnect, a fresh process without the tool
            switched off), runner/test/run/kept-table.test.ts (the cap as a property, dying, replaced on the same or another user, old, ended at its age limit and a start in that same tick, one near its limit taken by the next start or replaced by a spare ask),
            runner/test/session/keep.test.ts (the launch and checkpoint rules, the caps after a turn, properties), runner/test/run/session-kept.test.ts
            (one query, the budget, `maxTurns`, per-turn cost, limits, files (and runner/test/files/sweep.test.ts), tool calls, live words and timing, the tool
            servers' reconnect against the root's lists, what ends it), runner/test/store/kept-turns.test.ts (each checkpoint its own turn's, the
            delta base moving on), runner/test/store/kept-differential.test.ts (the real CLI: kept against fresh, the
            same stored conversation, per-turn usage, a fresh resume of a kept store, the shell's folder),
            server/egress/kept-turn-ceiling.test.ts (the ledger holds a kept turn),
            server/do/brand-agent/keep-session-start.test.ts (the start says `keepSession` with the switch, a routine's never),
            e2e/api/long-chat-soak.spec.ts (sandbox deploy, named runs only: `-f full=true -f only="api/long-chat-soak.spec.ts"`;
            20 chats of 25 long answers and one of 200 short ones, every turn done, each turn's timing record printed)
  Gaps:     the time saved is measured on the sandbox bench, not by a test. Measured on the sandbox (2026-12-20, the
            long-chat soak): a kept turn reads and writes only its own parts (its start reads nothing; its save, result
            to save, is one delta load, about 1 s at turns 10 and 50 and 1.2 s at 100 and 200, every sandbox store call
            taking about 1 s); a fresh process's start reads the whole stored session (the SDK's resume), which grows
            with the chat, about 70 ms per stored short turn there (2 s at 20 turns, 8 s at 100, 14 s at 180), every 21st
            turn and after 15 idle minutes. One R2 object per append batch, read at most 6 at a time, is what it costs;
            fewer, bigger objects (compaction) is the fix, not built (#2384)

Chat: a chat's session starts before its next message
  Path:     New Task (or typing in Today's composer), or opening a started chat -> the page says the chat's id ahead ->
            the next question; or an answer in a chat whose kept session reached its cap -> the next question
  Selector: no screen; the turn's timing record (`container.spare: true`, no `skills_write` mark)
  Expected: nothing a person sees changes except speed. With `SESSION_PRESTART` (server/speed-switches.ts) on, the
            browser makes the new chat's id when its page opens and says `prepare` (the id and the composer's model,
            nothing typed) on the open socket when the page opens and while the person types, at most once per 35 s for
            each chat from a tab (over the server's 30 s, so none is dropped for arriving early). A new chat's session so
            stays for as long as its first message is being written; one left untouched for over 60 s after its last signal is
            gone, and the first question starts fresh unless a later key has asked again. A started chat's page asks on
            open and on the first key only (its session waits 15 min). Words typed on Today before the models are read are
            said as soon as they are (Today opened with words already in it says so too). A signal said before the socket is open waits for it (the newest one, at most 30 s) and goes out when it opens. The Worker takes one per 30 s for each chat and, per person, 4 in a row and then one per 30 s
            (so three tasks opened in a row are each started ahead), only for an id with no chat or the caller's own chat with no
            turn, asks a runner already up to start a spare (the chat's first launch, with a prestart token that only connects
            and lists its tool servers) and, once one started, holds the id for that person for 60 s (another person's first send naming it
            is not found). A repeat on the same launch gives the unused spare a fresh 60 s. The chat id carries 48
            random bits. The
            first question takes it when its launch is the same (a model picked after the page opened is another launch:
            it starts fresh, as before). At most 4 spares per container and 3 per person: a new chat's lasts 60 s, a resumed one (below) 15 min.
            With all 16 of a container's places held by waiting tasks, a new task's spare takes one: from the person holding
            the most, their longest-waiting task, never one with a turn running or about to run. That task's next message
            starts fresh and works as before.
            The spare's tool servers connect at its start-up under a prestart token (this person, this chat, the list
            methods only, 60 s), so the first question finds them connected (`mcp_ready`, no reconnect) unless a list
            changed since. The page's ask carries what those servers list, hashed (the first turn's own tool stamp, with
            every connection on): a first question with the same stamp takes the lists read at the start-up and reads
            none; any other (a connection made or switched off since, an older Worker, a released answer's ask) reads
            each list once and reconnects what differs. A started chat's page says its own id the same way (on open and on the first key), and every
            released answer of a person's own message (with the session kept) asks too: the Worker sends a resumed spare
            (the chat's session and checkpoint) for the caller's own chat with no turn in flight and a checkpoint, and
            the runner starts it only when it holds no kept process for the chat, or one with 5 minutes or less of its 30 left
            at its answer's end, which it ends for it (`chat_busy` otherwise, the usual case),
            so a kept session that reached its turn, age or budget cap doesn't make the next send start fresh. Its
            prestart token also reads that chat's own transcript (load and list, never append: the SDK loads a resumed
            transcript before it starts the CLI). Only the next resume on that very checkpoint takes it; it waits as long
            as a kept process would (15 min). Off: as before
  Covered:  runner/test/run/spare.test.ts (taken with real processes, no token before the turn, another launch, the
            cap, a busy chat, kept after its turn, a stop or interrupt, switch off, below `SPEED_VERSION`, the root's
            stop, a refresh, a first message while the spare is set up, its setup failing), runner/test/run/spare-table.test.ts (60 s life, a refresh, a message written for up to 5 minutes, the caps, whose place a new task takes, short memory, one process a
            chat, the launch, keep and resume rules, switch off), runner/test/run/kept-table.property.test.ts (opens, sends, finishes, expiries, displacements and restarts in any order:
            never over a cap, never a busy process ended, never another task's), runner/test/run/session-spare.test.ts (the session core's
            spare start), runner/test/store/spare-startup.test.ts (the real CLI asks no model and touches no store before
            its token, and its tools reconnect after), server/do/brand-agent/prestart.test.ts (the launch equals the first
            start's, v1 and smoke sockets, a bad id, once per 30 s a chat and 4 in a row a person, nothing held for a skip, refusal or failure, a chat with a turn, another person's, deleted, held,
            the hold refusing another's send, no chat row left, the switch off; the tool stamp sent with the page's ask, none with a released answer's), runner/test/run/kept-lists.test.ts and runner/test/run/spare.test.ts (an equal stamp reads no list at the first turn: each server listed once; any other reads them), server/do/runner/pool.test.ts and
            server/do/runner/runner.test.ts (`prestart`: no container started, below `SPEED_VERSION` or without the route skipped; a container the keep-warm started
            is asked at once, up and exit reports in any order), server/do/brand-agent/prestart-hold.property.test.ts (a person's signals over any gaps), src/components/Composer.test.ts (five minutes of typing asks every 35 s, none while idle or on
            an emptied field, a started chat once), src/state/prestart.test.ts
            (the id the first question takes, once per 35 s a chat, a send that didn't go, ids made in one millisecond differ), src/agent/http/stream/socket.test.ts
            (only on a v2 socket; one said before the socket opens is held and sent when it opens, the newest only, dropped
            after 30 s), and the timing record saying what became of the signal (`prestart`, `container.spare_why`,
            `container.launch_differs`) and, on every turn, whether a session was ready and why not (`ready`, `container.cold_why`) in
            server/do/brand-agent/prestart.test.ts, server/do/brand-agent/turn-timing.test.ts, server/trace/turn-spans.test.ts and runner/test/run/spare.test.ts; the resumed spare:
            server/egress/prestart-token.test.ts (its token reads its own session only, never appends, calls no tool,
            opens no other route, expires), server/do/brand-agent/prestart.test.ts (a released turn and a started chat's page ask, as a resume
            on the checkpoint the next start uses; refused for another person's chat, a deleted one, a turn in flight,
            no checkpoint; only a person's own message with the session kept), runner/test/run/spare.test.ts (its start-up
            resumes and stays quiet, the next resume takes it with its tools connected and continues the transcript;
            another checkpoint never takes it; a chat in use past its process's 30 minutes starts none when a message comes; a process near that limit takes a
            waiting message, and an ask replaces it), runner/test/run/spare-table.test.ts (the take rule, its 15 min life, its refresh), the real
            CLI's resumed start-up in runner/test/store/spare-startup.test.ts, src/state/prestart.test.ts (a started chat
            says its id)
  Gaps:     the time saved is measured on the sandbox bench (S2-spare, one run per 30 s, and S2-fresh, back to back), not by
            a test; new chats opened faster than the person's signals come back (4 in a row, then one per 30 s), or past the 3 sessions a person may have waiting, start fresh; a first send that is
            admitted before the Worker has finished its checks of the signal starts fresh (`prestart: refused`); a message whose first key came before its kept process reached its 30 minutes, and
            its Send after, starts fresh; a kept
            process pushed out of a full container (16 waiting) gets no resumed spare; a resumed spare, or a
            new chat's kept waiting by typing, outlives its 60 s
            prestart token, so a tool call its CLI makes while idle after that gets the egress's 401, and the take
            connects that server again under the turn's token; with 4 people each writing a new task for minutes, a fifth
            person's new task starts fresh until one of them sends (4 sessions started ahead per container)

Chat: what the agent says about searches, files, paid steps and its own work
  Path:     any task -> the agent's answer; a request that needs an approval -> the card
  Selector: no screen of its own; the answer card and the approval card
  Expected: the agent is told (prompt v26) to try one wider search before it says nothing was found, and then to say where
            it looked and for what period; to say a read that failed as a failed read, never as nothing there; to say in
            one sentence what it's about to do, with the price when it costs anything, and open the approval card in the
            same turn, so the person approves once, on the card, and is never asked to type an OK first; to announce a
            finished file in one or two short sentences (its name, its main finding and the one thing most worth
            checking), saying within the same word limit when a picture in it was made and isn't a photo, or a number
            was assumed (v34), never with a folder path; and to keep notes about its code or tools, and the ids of cards, out of
            what the person reads
  Covered:  server/prompt/system.test.ts (the rules' words), server/freeze (the whole prompt, byte for byte),
            evals/agent-e2e (the paid evals, checked at no cost by evals/agent-e2e/set.test.ts: E2E-A7 a file request, E2E-C3 an empty
            first search with a hit on a wider one, E2E-C4 a failed read, E2E-C5 a true empty, E2E-C6 an answer worked
            out by script, E2E-E5 a paid step)
  Gaps:     these are instructions to a model, so only the paid evals show how often they hold; E2E-C5 grades the place
            named and not the period (the sample tickets carry no dates)

Chat: the prompt cache lasts an hour
  Path:     a follow-up in a chat after a pause of more than 5 minutes and under an hour -> the model call
  Selector: no screen; the Usage page's cost and a turn's cache read and write tokens in its trace
  Expected: nothing a person sees changes except the cost. The container asks the CLI for the 1 hour prompt cache
            (`CLAUDE_CODE_PROMPT_CACHE_TTL` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`, both `1h`), so a follow-up within
            the hour reads the chat's prompt from the cache instead of at full price. A 1 hour write costs 2 times the
            input price (the 5 minute write was 1.25 times), a read stays cheap; the spend gate prices the request at the
            1 hour write rate and the Usage page counts what the call really wrote. A turn nobody follows up costs a little
            more than before. Removing both variables from `sessionEnv()` brings the 5 minute default back
  Covered:  runner/test/run/prompt-cache.test.ts (the real CLI against the scripted model: with the pair its requests
            carry the 1 hour marker and the `extended-cache-ttl` beta, without it they don't),
            server/model/prompt-cache.test.ts (that request is priced at the 1 hour rate and its betas pass the egress;
            every catalogue card's 1 hour write is 2 times its input), runner/test/run/session.test.ts (`sessionEnv`'s names)
  Gaps:     the cache read share on follow-ups (over 80%) needs real model calls: taken on house after the release, not by a test

Chat: new chats share the list of connected tools in the prompt cache
  Path:     a new chat, within an hour of another chat with the same connected tools -> its first model call
  Selector: no screen; a turn's cache read and write tokens in its trace
  Expected: off today, on the eval deployment too (`TOOL_LIST_CACHE` in server/speed-switches.ts is `off`). Switched on,
            nothing a person sees changes except the cost. The CLI writes the names of
            the connected tools after the person's first words, where no other chat's cache holds them; the egress sends
            them as the last `system` block instead, word for word, with a 1 hour cache marker of its own. A chat keeps the
            form its session started with, for its helpers, later messages and new containers too, whatever the switch says
            later. A tool connected or removed during a chat is announced where the CLI puts it, as before. A request
            that isn't as expected goes as the CLI wrote it, and is logged (`egress_tool_list`)
  Covered:  server/egress/tool-list.test.ts (captured requests of the pinned CLI: the move, everything it refuses, names,
            markers, one form for a chat's whole life, the hold, the cost and the trace),
            server/do/brand-agent/tool-list-session.test.ts (which chats are marked, and that the mark never changes),
            runner/test/run/tool-list.test.ts (the pinned CLI itself: a bump that writes the list another way fails)
  Gaps:     what the real API reads from the cache, and whether the agent picks tools as well as before, need paid runs
            (evals/results/2026-12-25-10wh-tool-list.md). The first chat in an hour still writes the list, and so does a
            chat with other tools; after the CLI compacts a chat it writes the list where it did before

Chat: a turn's store check reads only what the turn wrote
  Path:     any turn of a chat that already has stored turns -> the session's start (the SDK loads the transcript) and
            its end (the checkpoint before `released`)
  Selector: no screen; a turn's `sdk_init` and `save` container marks in its trace
  Expected: nothing a person sees changes except speed on long chats. With `STORE_DELTA_CHECK` (server/speed-switches.ts)
            on in the Worker (whose start then says `storeDelta`) and in the container, the SDK's load of a transcript
            also brings its last stored part's id and a fingerprint of the parts up to it (their ids and R2 etags), and
            the checkpoint reads only the parts after it (`StoreLoad.delta`): one request, one listing and the turn's own
            parts, whatever the chat's length. It is the full check's answer exactly: every uuid the run sent is found,
            and `mainEntries` and `lastUuid` count the whole transcript. When a part at or before that one was added,
            removed or rewritten since the load (the fingerprints differ: a late append from an earlier attempt of the
            turn, say), when a run's part sorts at or before it (made before the load; logged `store_clock_behind`),
            or for a key the SDK didn't load, that key gets the full check. A part made after a load sorts after every
            part that load named (its time is at least the last part's millisecond plus one), so a container whose clock
            is behind the last writer's neither stores a part out of order nor overwrites one. An append checks the
            run's token again once its body is read, just before the write: a requeue that revoked it meanwhile gets
            401 and nothing stored, so an earlier attempt's part can't land after the next attempt loaded. A delta load
            counts the whole key against the 64 MB cap, so the turn that crosses it is refused. Every load reads its
            parts up to 16 (2 MiB) ahead instead of one at a time. A part with no entries no longer stalls a load.
            Either switch off, or a v9 Worker: the full check, one part at a time. The plain load names the key's
            last part too (in a response header, so a runner from before it still takes the answer): with the switches
            off a slow container clock still writes after every stored part; a v9 Worker names no last part, so no floor
  Covered:  server/egress/store-delta.test.ts (the delta load, its paging and order, reading ahead, an empty part, a
            refused `after`, the fingerprint, the cap on the whole key, chat A's token against chat B's parts, the plain
            load's last part, the property
            that the delta check accepts exactly when the full check does with the same checkpoint under lost, doubled,
            reordered and silently dropped appends, another writer's part before or after the last one, a history part
            deleted or rewritten mid-run, part ids less than, equal to and greater than the last one, and a loaded
            subagent transcript, and a fresh process resuming after 12 delta-checked turns),
            server/egress/store-delta-counts.test.ts (R2 reads and bytes at a turn's start and end for 10 to 200 stored
            turns, both ways), runner/test/store/delta.test.ts (the root's switch, a v9 start refused, the loads sent, the
            two fallbacks and their logs, a clock behind or equal to the last part's, and the property that a run's
            parts land after every stored part, in order), server/egress/routes.test.ts (an append whose token is
            revoked while its body is read), runner/test/store/adapter-shape.test.ts (the route tests' view of the adapter),
            runner/test/protocol/wire.test.ts and server/do/brand-agent/run-start-switches.test.ts (`storeDelta` in the
            start, dropped for a v9 runner)
  Gaps:     the start still loads the whole transcript (a fresh SDK process needs it; a kept session skips it); its
            seconds and the save's on the sandbox are measured by the bench's run, not by a test

Chat: a long chat's fresh start reads a handful of objects
  Path:     a chat with many stored turns -> a fresh session process (every 21st turn, or after 15 idle minutes) ->
            the SDK's load of the whole transcript
  Selector: no screen; the turn's `sdk_init` container mark, and the soak's resume-load column
            (e2e/api/long-chat-soak.spec.ts)
  Expected: nothing a person sees changes except speed. After a checkpoint's delta load has answered, the Worker copies
            the next run of up to 32 settled parts (at or before the load's `after`, at most 4 MB) into one chunk object
            under the key's `c/` (server/egress/store.ts), written once and never rewritten; no part is deleted. A load
            reads a chunk in place of its parts only while the listed parts from its first to its last are the ids and
            etags its name records, and reads the parts otherwise (a late append or a rewritten part inside it, a part
            gone: logged `store_chunks_stale`). A chunk whose bytes don't match its name is logged
            (`store_chunk_unreadable`) and read as its parts. The answer is byte for byte what the parts alone give; the
            fingerprint, the last part and the 64 MB cap count parts only. A 180-turn chat (450 parts) loads in 16 R2
            reads (14 chunks and 2 parts) where a 40-turn chat read 100 before. A Worker from before chunks lists past
            them (they sit one level below the parts) and reads the parts, so a rollback needs nothing
  Covered:  server/egress/store-chunks.test.ts (the property that every load with chunks answers the bytes the parts
            alone give under appends, same and other retries, late appends, lost parts, racing writers and corrupt
            chunks; a stale chunk and one missing a part ignored; a corrupt one read as parts; written once per run from
            settled parts only; the byte cap; the 64 MB cap on parts only; a 180-turn chat's R2 reads against a 40-turn
            one's), server/egress/store-delta-counts.test.ts (a delta end's chunk after its answer: one run read, one write)
  Gaps:     the seconds on the sandbox are the long-chat soak's (run in CI on the sandbox), not a test's; a chat
            from before this release gets its chunks one per checkpoint load, so its next few fresh starts still read some
            parts
