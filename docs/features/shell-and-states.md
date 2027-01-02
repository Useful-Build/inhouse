# Shell and states

Part of the [feature map](../../FEATURE_MAP.md): read it for the entry format and the map's open gaps.

Product build: startup and initial loading screen
  Path:     `npm run build:product`, any URL (`?demo` and `?demo=<anything>` included)
  Selector: neutral loading status (`Loading…`) while the initial account read runs; alert "Couldn't load Inhouse." and
            button "Retry" on failure, the product project (`E2E_PRODUCT=1`)
  Expected: one neutral loading screen in place of every page during the initial account read (a first visit, or the first
            load after Sign out; a browser that was signed in shows the shell's frame instead, next entry). With Access unconfigured,
            the read returns 503 and the load error with Retry replaces the requested page. The screen has no sample
            names, demo switches or Reset demo. The build ignores `?demo` (`scripts/check-product-build.mjs` checks for
            the absence of the demo clock). The logo stands in the middle over the status (next entry).
            Across a release, an open tab ignores new fields in any answer or live event, at any depth. A missing
            field or a kind it doesn't know is still refused ("Old tab after a deploy").
  Covered:  src/agent/http/client.test.ts (new fields on account, skill and export answers),
            e2e/product/no-demo.spec.ts, e2e/real/start-errors.spec.ts (the held first read shows the loading screen,
            then the app; no failure or retry screen shows it; a link followed during loading opens its page, after a link
            that named a settings tab that doesn't exist too), src/shell/route-sync.test.ts (a hash waiting to be read is pending)

Product build: the startup logo
  Path:     the initial loading screen, then the app
  Selector: the loading screen's logo (`[data-startup-mark]`, `drawing` then `drawn`); on its way, `[data-mark-flight]`;
            where it lands, the sidebar's or the rail's mark (`[data-mark-landing]`)
  Expected: the logo, 88 px in the window's exact middle with "Loading…" under it, draws itself once in 840 ms (the tile comes in,
            the house rises into it, the window blinds open from the sill and the reflections appear) and then stays still. The app never waits for it: once the
            account read answers, the shell is there at once. A finished logo then moves to the sidebar's own 26 px mark in
            420 ms, over a shell that already works (it takes no clicks and no screen reader reads it); the mark keeps its
            place and is hidden only meanwhile. Nothing moves when the logo wasn't finished, after an error or a Retry, with
            no mark on screen (a phone's closed drawer), or with reduced motion (the finished logo stands still from the
            start); a resize, a collapse or the mark moving on the way ends it with the mark in place. It never plays for a
            browser that was signed in (next entries), on a page change or on a later read. Its code is its own chunk
            (`src/shell/handoff-chunk.ts`), so other visits don't load it. The demo never shows it: it has no account
            read to wait for. The design is `src/shell/handoff-motion.ts` on the artwork in `brand/lights-on/`
  Covered:  src/shell/handoff-motion.test.ts (the first and last moment of the drawing and of the way),
            src/App.startup.test.ts (the app in Strict Mode: a slow and a fast read, the sidebar and the rail, each reason
            to skip or stop, an error then Retry, a browser that was signed in), e2e/real/startup-logo.spec.ts (in a
            browser, on a paused clock: where the logo starts and lands, a click while it moves, a resize, a fast read,
            reduced motion, an error, the shell's frame)
  Gaps:     no picture baseline holds the loading screen (the visual project runs the demo, which never shows it), so its
            look in light and dark is checked by eye

The offline line
  Path:     any screen of the app
  Selector: the top bar's `[data-offline-line]` (`role="status"`, always mounted)
  Expected: when the page can't reach Inhouse for 5 seconds (a request got no answer, the browser lost the network or
            the live socket dropped), the top bar says "You're offline. This page shows what it last read." The bar's
            height is fixed, so nothing moves and nothing is covered. A normal reconnect and one lost request never show
            it. While requests go unanswered the page asks again (2 s, doubling to 10 s). Once back, the line goes and
            every list, the open task and its cards are read again, once per return, with no reload. In the demo, which has
            no socket, the Demo switches' "Offline" shows it at once; Reset demo clears it.
  Covered:  src/agent/http/reach.property.test.ts (any order of drops and returns), e2e/real/fix-steps-ui.spec.ts
            (offline during a fix and back, the same page)
  Gaps:     the first reads of a page that starts offline keep their own error screen and Retry; the demo switch isn't
            in a spec; the phone's layout isn't checked (phone work is frozen)

Product build: shell first on a reload
  Path:     any URL, reloaded (or opened again) in a browser where the app last showed for a signed-in member
  Selector: the sidebar (`#sidebar`) with six skeleton rows under Recent tasks (`[data-chat-skeleton]`), the top bar's
            title skeleton on a chat (`[data-topbar-title][data-naming]`), then the page's own loading shape
            (`src/shell/frame-page.tsx`): the thread's skeleton (`[data-chat-loading]`) for a chat's address, New Task's
            title (`[data-new-task]`) over an empty composer (`[data-composer-frame]`), or the page skeleton
            (`[data-page-loading]`) for any other page, Today included; the frame is inert and `aria-busy` while the account read runs
  Expected: the shell's frame paints at once in place of the full-screen loading screen, which shows in no frame. It holds
            no task title, rows, draft or name until the member is known (the saved session and the saved chat list may be
            another member's); the saved chat list paints once `/api/me` has answered (next entry).
            The same shell then takes over without remounting: the account row's name, the rows and the page. The browser
            keeps one flag for it (`inhouse.ui.signedIn`, no content), set when the app shows, removed by Sign out and by
            the signed-out and not-on-team screens, kept through a load error. A wrong flag (the Access session ended, the
            person removed) shows the frame for a moment and then that screen, and the next load shows the plain loading
            screen. A link followed while the frame shows opens its page. New Task draws its frame from the same parts
            as the screen (`screens/chat/new-task.tsx`, the composer's `ComposerFrame`), so the title and the composer
            land where the screen puts them; the demo never shows the frame
  Covered:  e2e/real/shell-first.spec.ts (every frame of a reload with `/api/me` held: the first painted frame is the
            frame with its skeletons, the loading screen in none, nothing acts in it; once `/api/me` answers and the chat
            list is held, the saved rows; a settings page; a list saved for another member never shows and is gone once
            `/api/me` answers), e2e/real/start-errors.spec.ts
            (the flag with a 401, a 403 not on the team and a 503 with Retry; a link followed during the frame),
            src/shell/start-screen.test.ts (when the flag is set, kept and removed), e2e/real/sign-out.spec.ts (Sign out
            removes it), src/shell/frame-page.test.ts (which loading shape each page's frame shows)
  Gaps:     the page skeleton is `wide` (1000 px) while the list pages (Approvals, Routines, Activity, Tools, Skills) are
            `default` (1040 px), so at 1440 px their title lands 20 px left of the skeleton's; the Library and Settings
            have a side menu the skeleton lacks. Today still shows the page skeleton and changes shape when it arrives:
            its own frame waits for Today's redesign. New Task's frame keeps room for the sample questions shown before the
            tools are read: a brand whose tools are in by then shows its own cards and routine, which moves the composer.
            No browser spec films a reload of New Task frame by frame (live QA on house does)

Product build: the saved chat list (paint before the network)
  Path:     `npm run build:product`, any reload in a browser where the app last showed for a signed-in member
  Selector: Recent tasks and Pinned in the sidebar (`[data-chat-row]`); `localStorage` key `inhouse.ui.chatSnapshot`
  Expected: once `/api/me` has answered with the member the list was saved for, the sidebar's chat list paints from the
            list the last load read, without waiting for the chat list (a round trip to the Worker is ~100 ms from
            Germany), then the live list replaces it: the same ids keep their rows, so unchanged chats don't redraw, and
            nothing of the saved list stays that the live one lacks (a chat deleted elsewhere, a new title). Before
            `/api/me` answers the sidebar shows its quiet skeleton rows: the person at the other end of the Access session
            isn't known until then (Access's own cookie isn't readable), so no saved title ever paints for someone it
            might not belong to. The read starts from the entry module (`src/main.tsx`), before React renders, so it
            usually lands well before the chat list. The browser keeps ids, titles, times and pins of the first page
            (50), never a message, under the member's id from `/api/me` and a version number
            (`src/state/chat-snapshot.ts`), written when the live list lands and when a title or pin changes. Only that
            member's own list ever shows; a list saved for another member is removed when `/api/me` names who is signed
            in. Sign out, any 401 (a refused read, a write, a download, or Access's redirect to its login page: the
            transport clears it as the answer arrives) and the signed-out and not-on-team screens remove it. A snapshot
            of another version, or one that doesn't read whole, is dropped and the skeleton rows show as before; a
            storage that refuses is warned about in the console and reads as none. The demo keeps no snapshot.
  Covered:  src/state/chat-snapshot.test.ts (property: a round trip, only the saved member's list shows, 50 at most;
            unknown version and malformed shapes drop; forget; another member signing in; a refusing storage),
            src/agent/http/transport-signed-out.test.ts (every kind of 401 on a read, a write and a download clears it;
            other refusals don't), src/shell/Sidebar.snapshot.test.ts (no saved row before the member is known, the member's
            own after, never another's; the live list replaces it and is saved), e2e/real/shell-first.spec.ts (skeleton
            rows until `/api/me`, then the saved rows with the list held; another member's list never shows and is gone)
  Gaps:     only the sidebar paints from the snapshot: Today and the other pages still show their loading shape until
            their own reads land (their lists are large and shaped by many reads). The paint waits for one round trip
            (`/api/me`) by design. No spec films the swap from saved to live rows frame by frame

Product build: first load reads everything at once
  Path:     `npm run build:product`, any URL while signed in; the speed marks `ih:app-shell` and `ih:app-ready` (`src/lib/marks.ts`)
  Selector: the 17 first reads (`/api/me`, the three `/api/settings/<scope>` and thirteen lists; the Library's is its page's own) in the network log; the
            sidebar's chat list
  Expected: every first read leaves at once, `me` first, so the first screen waits for one round trip instead of three.
            The app shows when `me` and the settings are in, and each list shows when its own read is in, not when the
            last one is (the chat list does not wait for the bell or the tools). A failed `me` is the only state shown
            (signed out, not on the team, or the load error): the other reads go out with it, and their own failures
            are dropped. A list that fails while `me` succeeds shows its own error with Retry once `me` is in. Retry on
            the load error reads everything at once again. The reads leave from the entry module, before React mounts. Of what is read, only
            the chat list's ids, titles, times and pins are saved in the browser for the next load (previous entry, with
            the signed-in flag): a repeat load reads the same 17 and keeps the font files from the browser's own copy (the Fonts entry).
  Covered:  src/agent/http/client.test.ts (all reads start before any answer; the app and the chat list show before the
            slowest list; a list failure that comes before `me` shows after it, and a refused `me` shows only its state),
            src/agent/http/chat-client.test.ts (a refused first read asks no run replay), e2e/real/start-errors.spec.ts
            (the held first read, the 401 and the 503 with Retry)

Test build: the product Worker's API and app (P2)
  Path:     `npm run build:product-test`, then `/api/*` with no Access JWT, and `/` in a browser
  Selector: the `api` project (status and body), the `real-desktop` project, and `real-phone` with `PHONE=1` (heading
            "Your sign-in ended" and load-error alert)
  Expected: every `/api/*` path (an unknown one too) answers 401 `{"error":{"code":"unauthorized"}}` with the security
            headers and `no-store`; the app loads under the enforced CSP. The first account read shows "Your sign-in
            ended" on 401. One Access app, one host: a request sent to any other host that reaches the Worker is 401, a
            token for another Access app's audience is 401, and the client ID page lists one return address (the app's
            `/api/connect/callback`). The two paths Access may open without a sign-in, the client ID page
            (`/oauth/client.json`) and the diagram frame's script (`/diagram-frame.js`), open nothing below them: any
            path under either (`/oauth/client.json/`, `/diagram-frame.js/x`) answers an empty 404 with the security
            headers, never the app's page, while the script itself stays the static asset. On 503, "Couldn't load
            Inhouse." stays visible during Retry. A successful retry opens the requested page without a reload.
  Covered:  e2e/api/skeleton.spec.ts, e2e/api/auth.spec.ts (another host, another app's audience),
            e2e/api/socket.spec.ts (an upgrade on another host), e2e/api/connect-signin.spec.ts (one return address; the
            404 under both open paths), e2e/real/skeleton.spec.ts, e2e/real/start-errors.spec.ts,
            server/auth/authenticate.test.ts, server/auth/config.test.ts, server/api/socket.test.ts,
            server/index.test.ts and scripts/check-product-config.test.mjs (the 404 under both open paths, and each
            product config's routing)
  Gaps:     a deployed test build has no second hostname reaching the same Worker, so the other-host cases run only on
            the local test build; the Access Bypass on the two open paths is the house's (the ops repo), so the test
            build checks only the Worker's half

Fonts: kept in the browser for a week
  Path:     any page; `public/_headers` (`/fonts/*`)
  Selector: `Cache-Control` of `/fonts/geist-variable.woff2` and the other font files
  Expected: a font is kept for a week and a stale copy is used at once while the browser checks for a new one in the
            background, so a repeat load makes no wait on a font. The names carry no hash, so a font is never marked
            immutable: a changed font reaches a returning visitor on their next load after the week or the re-check.
  Covered:  build-support/font-headers.test.ts

Live updates: lists and runs without a reload (S2b, product and test build)
  Path:     sign in -> any page; change something in another tab, as another person, or through the agent (a routine it
            makes, a question it asks, an answer that resumes a chat)
  Selector: the page's own lists (Approvals' cards and questions, the chat's question card, Routines, Chats, Tools, the
            sidebar's Approvals badge); no selector of its own
  Expected: the chat socket stays open while someone is signed in and opens again after its 60-minute lease. After a
            write that succeeds (a route, an `inhouse` MCP tool, or work inside BrandAgent: a run's start and end, a
            routine slot's end, each new revision of an action (its send's result included), a question asked, answered
            or expired, a connection sync that wrote, a job's bell notice) the server sends `{type:'changed', lists}`,
            list names only (an Approvals notice for one chat's card or question also names that chat, to that chat's
            owner's sockets only; everyone else is told it names none of theirs; a Library delete or restore also names
            its files, which everyone may see), and the page reads each named list again
            (twice in a row reads once more, never in parallel). Changing page reads only that page's own list: the bell, the
            open questions and the waiting actions (the sidebar's count) are held by the store, read on their notice
            (the bell also on any card's change) and after a reconnect or the window coming back, never on a page change. On Approvals' notice every open card and the list share one read of the open questions and one of
            the open actions (a notice during a read reads once more after it), and a card reads itself only when its
            revision moved. A chat deleted in another tab leaves the list, and if it's the open one the tab says the task isn't
            available and moves to another (the list is one page, so the chat's own read decides: an older one stays open). A run that starts for this person elsewhere
            (another tab, an answer on Approvals) sends `run.started` to that person's sockets only, and an open chat
            follows it live. The person's chat list goes to their own sockets only; every other list goes to every
            socket. A reconnect, and the window getting focus back (at most once per 30 s), reads every list and the
            active runs again. The Library is read only while its page shows: otherwise a notice, a reconnect or focus reads nothing of it, and opening the page does. A failed notice is logged and never fails the write. The demo has no socket and changes
            nothing here. Every page that shows a list reads it through the same notice, the ones that keep their own
            copy too: Always allowed and Activity's action rows (`permissions`), the action limits and a tool's own
            switches (`permissions`), where notices go (`channels`), the Usage page and the header's spend (`usage`,
            sent when a run ends and when the spending limit changes), a routine's run history, a long job's card,
            memories waiting for review, and a person's own settings in their other tabs (`personal`, to that person
            only). A page mid-save holds a notice until its save answers, so it never drops what the person is doing.
            The audit log reads its new lines while it's open, after any shared change. A tool sign-in that returns
            names `tools`, so the tool shows connected in every tab. An open chat reads its newest stored page again
            after a gap (a socket that reopened, a tab that came back) and keeps the older pages it already scrolled to;
            a change made between a page's first reads and its socket's first open is heard too: the brand's object keeps
            the lists it told in the last 30 seconds (with the owner of a person list) and a socket that opens is told
            those once, so only the lists that changed are read again and a quiet team's first open costs nothing;
            a chat opened by link, outside the list's first page, follows a run that starts elsewhere. The socket
            answers `ping` with `pong` without waking the brand's object; a page that hears nothing for 10 seconds after
            its 25-second ping opens a new socket and catches up. A socket that never answers is replaced once only: the
            page's first silent socket (it may have died before its first answer), or one that goes silent after
            answering; the next socket that is silent from its first ping is left alone (a server from before the
            heartbeat, at load or after a rollback under an open tab, never answers), unless the page itself slept (its ping or
            its wait fired more than 2 minutes late, a closed lid): then even that silent socket is replaced. A question's or an action's card
            that reaches its turn after the turn ended shows in the open chat: a question's card joins the run's stream
            before the run ends, and as a fallback (a hook whose first try failed), when a question or an action changes, the open chat reads its stored thread again, or at the
            end of its run if one is being written in the tab; only the chats the notice names are read, and every chat held
            is read when it names none (an older server, a reconnect). A read behind a list already shown that fails (a laptop
            awake before its network) leaves the list as it is and says so in the console: Always allowed, the action
            limits, a tool's switches, Activity's action rows, memories waiting for review and where notices go; only a
            page with nothing to show says it couldn't load.
  Covered:  server/api.test.ts (a 2xx write notifies, a GET or a 409 doesn't, a failed notice is logged and the write
            answers 200), server/mcp/server/index.test.ts and server/mcp/registry.test.ts (each tool's declared lists; a
            refusal or read notifies nothing), server/do/brand-agent/sockets.test.ts (the two audiences, run start and
            end, questions, unknown names, the lease), server/routines/end.test.ts (a slot's end notifies only after it
            commits), src/agent/http/stream/socket.test.ts and src/agent/http/socket-client.test.ts (kept open, notices
            read the named lists, run.started, the 30 s catch-up, a reopen catches up, the chats an Approvals notice names,
            the bell and a chat's job read on their notice and a reopen and not on a timer),
            src/state/store-live.late-cards.test.ts (only the named chats are read again), src/state/page-reads.test.ts
            (a page change reads its own list, never the bell),
            src/screens/chat/ChatQuestion.test.ts and src/screens/chat/ComposerQuestion.test.ts (a question answered elsewhere leaves the composer and the thread says how it ended),
            src/screens/approvals/open-questions.test.ts and src/screens/approvals/agent-asks.test.ts (one shared read; a question asked
            mid-read still shows), src/screens/chat/AskCard.test.ts (one list read for every open card),
            server/do/brand-agent/asks.test.ts (one notice per new revision; the send's end delivers at once),
            server/questions/questions.test.ts (the expiry's bell row before its notice), e2e/api/socket.spec.ts (the
            two audiences on the real object: a chat notice reaches only its owner, a members notice everyone),
            server/do/brand-agent/sockets-recent.test.ts (a socket that opens within 30 seconds of a change hears the shared
            lists and its own person lists once; a quiet team, or an older change, tells it nothing),
            src/agent/http/live.property.test.ts (which lists a notice makes stale; each listener told once; a read
            never overlaps and the last change is always read; a held notice lands once on release),
            src/agent/http/answers-in-any-order.property.test.ts (whatever order answers, notices and drops arrive in, chats,
            the Library, settings, members, routines, memory, the bell, tools and skills end up as the server has them),
            src/agent/http/stream/heartbeat.test.ts (a silent socket is replaced, a live one kept, a server that never
            answered is left alone), server/api/socket.test.ts (the real object's runtime answers `ping` with `pong`),
            src/state/history-gap.test.ts (an open chat's history after a gap; a chat outside the list follows a run),
            src/state/late-card.test.ts (a card that reached its turn after the turn ended), server/api.test.ts (the
            lists each route names; the sign-in return; an invited person's first sign-in tells `members`),
            server/api/connect.test.ts (a refused sign-in return tells no one), src/agent/http/socket-client.test.ts (a
            notice while a list's first read is out reads it again once it lands; a chat deleted elsewhere stays gone when an
            older answer about it lands late), src/state/started-chat.test.ts (so does one the tab itself started; the open
            one is marked gone, an older one off the list isn't), server/do/brand-agent/sockets.test.ts (`personal` reaches its
            owner only; a run's end names `usage`), src/screens/approvals/agent-asks.test.ts (Always allowed and
            Activity read again on a notice), src/screens/settings/notify-store.test.ts (a quiet read on a notice),
            e2e/real/live-updates.spec.ts (two tabs: an action limit switched in one shows in the other with its audit
            line; a chat made elsewhere joins the sidebar and leaves on delete; sandbox deploy: a routine the agent
            makes appears on the open Routines page, a late answer's reply appears in the open chat)
  Gaps:     a change made between a list's first read and the socket's first open is told to no one in that tab (a
            first open is no catch-up) until the next notice or focus (#1412). Personal settings across tabs have unit coverage
            only. A routine's run history and a long job's card read again
            on those notices, on a reconnect and when the tab comes back, with no timer of their own. The two container specs in `e2e/real/live-updates.spec.ts` run
            only on a sandbox deploy.

Backend core: account menu, name and role (P2, test build)
  Path:     sign in as a seeded person -> sidebar -> account and settings
  Selector: menu "Account" (the name with the role as a badge beside it, the email on its own line), items Settings,
            Activity, Usage, Sign out
  Expected: the menu shows the signed-in person's own name, email and role (Admin or Member); Sign out navigates to the
            Access logout path and removes the saved session (drafts, view choices) from this browser, a change still
            waiting for its save included; another tab's later saves don't bring it back
  Covered:  e2e/ship/backend-core.spec.ts (S1, S5, S7, S8), e2e/real/sign-out.spec.ts (local test-build navigation, the
            saved session gone), src/state/session-product.test.ts

Backend core: Members page, invite and remove (P2, test build)
  Path:     Settings -> Members
  Selector: button "Invite someone", dialog "Invite someone" (fields Name, Work email, Job title, Role; button "Invite
            to team"), "Remove <name>", tag "Invited"
  Expected: an invite shows the person with the Invited tag; their first sign-in binds it and lands as a Member with the
            invited name; a removed member's next request is refused; a Member sees no Invite or Remove (the audit log
            and its download are theirs by the access matrix); on a phone the page is read-only (Invite only)
  Covered:  e2e/ship/backend-core.spec.ts (S5, S8, S9), e2e/api/members.spec.ts

Backend core: Settings, typed and with conflicts (P2, test build)
  Path:     Settings -> General (Time zone), Spending
  Selector: dropdown "Time zone", field "Monthly limit", toast "Someone changed this"
  Expected: a setting saves on the Worker and survives a reload; two tabs on one setting: the second save is refused and
            shows what the setting is now; a Member sees team settings as text
  Covered:  e2e/ship/backend-core.spec.ts (S2, S5, S6), e2e/api/revisions-paging.spec.ts
  Gaps:     the brand setting `s:job_cap` is accepted by the Worker but has no Settings field yet

Chat: long jobs and helpers (Stage 1 M1-P, product; demo PR 2, demo)
  Path:     Chat -> any question (or demo seeded chats `catalog-audit`, `seasonal-restock`, `ad-spend-audit`,
            `competitor-prices`)
  Expected: a person's question that hits its step or spend limit, or runs 25 minutes (or a typed long task in the
            demo), carries on by itself as a long job (up to 8 hours, within the job budget, `s:job_cap`), and so does the
            turn that picks the task up after their answer or an action's result (#1691), unless the job its question
            or action was asked in ended on its budget or its 8 hours, also through further answers, actions and
            check-backs that job's late resume led to (that turn then stops at its limit, as outside a
            job: no new budget or 8 hours; a task asked outside that job, and the person's own message, still become a
            job); time the job spends waiting on the person's answer
            doesn't count toward its 8 hours (the question's 7 days still bound it), and while it waits its deadline
            reads as the time it has left from now; each carry-on
            is the server's own note to the agent, which a reloaded chat shows as "Your Inhouse agent carried on with
            this task by itself." and never as the person's message, and a failed carry-on's Try again asks the person's
            own question; the agent can start two helpers (researcher: reads the web, apps, memory and past chats;
            analyst: works on files with code), whose model calls go through the turn's egress grant and are on the
            ledger; an Opus or Fable turn's researcher runs on Sonnet while Sonnet is on, any other turn's on its own
            model; seeded demo traces show helper (`handoff`, `agent`) and web (`Searching the web`,
            `Reading a web page`) steps with nested child steps
  Covered:  server/do/brand-agent/helpers-jobs.test.ts, server/egress/model.test.ts, server/api/resolve-turn.test.ts,
            server/prompt/{job,agents,system}.test.ts, server/do/brand-agent/jobs/engine.test.ts,
            server/do/brand-agent/jobs/ended-job-resume.test.ts, src/agent/mock-jobs.test.ts, e2e/jobs-demo-phone.spec.ts, e2e/api/helpers.spec.ts (sandbox deploy: a
            scripted helper turn and its spend)
  Gaps:     routine turns get no helpers (the job screens are "Chat: a long job's progress, Cancel and result" under
            Chats); real helper execution is covered in sandbox tests while the demo replays helper and web traces and
            live carry-on runs on the demo clock

Backend core: photo (P2, test build)
  Path:     Settings -> Account -> Photo
  Selector: file input "Photo file", Remove, the avatar in the account menu
  Expected: a PNG, JPEG or WebP under the cap uploads to R2 and shows in the avatar after a reload; the Worker serves it
            with `nosniff`
  Covered:  e2e/ship/backend-core.spec.ts (S4), e2e/api/photo.spec.ts

Backend core: audit log and its CSV (P2, test build)
  Path:     Settings -> Change history -> Download CSV
  Selector: rows (person, what, detail, time), button "Download CSV"
  Expected: a change shows as a line with the person's name and the time; the CSV has the header When, Who, What, Detail
            and the same lines; the page is an Admin's, while the server still answers a Member (matrix rows 19 and 20); nothing can edit or
            delete a line; a connected tool's ask says "it isn't reviewed yet" only while its stored card lacks the reviewed
            mark, and gives no reason once the action is gone
  Covered:  e2e/ship/backend-core.spec.ts (S3, S5, S7), e2e/api/audit.spec.ts, server/db/audit-read.test.ts,
            shared/audit-text.test.ts

Backend core: no support access (one door, test build)
  Path:     Settings -> Data and privacy -> Access
  Selector: no row "Inhouse team access"
  Expected: there is no support access to give: Who can get in shows the team only; nothing signs in as the team: a
            person is a Member or an Admin, and a row of the retired team sign-in signs no one in and never blocks its
            subject from binding an invite (an Admin invite included); an Admin gets the same refusal as a Member on
            another person's chat, run, trace, socket, chat input file and routine run chat, and on another Admin's; an
            old grant or support line in the audit log reads "made a change this version no longer describes"
  Covered:  e2e/api/matrix.spec.ts, e2e/api/socket.spec.ts, server/auth/p3-api-auth.test.ts, server/db/members.test.ts
            (the retired row and an Admin invite), server/api/chats.test.ts, server/api/runs.test.ts,
            server/api/attachments.test.ts, server/do/brand-agent/sockets.test.ts, server/api/audit.test.ts

Backend core: "You're not on this team" (P2, test build)
  Path:     sign in as someone who wasn't invited, or was removed -> any URL
  Selector: heading "You're not on this team", button "Sign out"
  Expected: one screen in place of every page, with a Sign out to Access (not checked in e2e) that removes the saved
            session from this browser first, as the account menu's does
  Covered:  e2e/ship/backend-core.spec.ts (S9)

Test build and release smoke (P2)
  Path:     `npm run build:product-test` -> `wrangler dev`; `e2e/smoke/` against the test build (CI) or a release
            (`SMOKE_BASE_URL`)
  Selector: the `api`, `real-desktop` and `smoke` projects (and `real-phone` with `PHONE=1`); `ship.yml` with
            `build=test`
  Expected: the API specs, the CSP-guarded browser specs and the read-only smoke pass; the ship recording of S1 to S9
            runs on the test build (S10, the demo, is `agent-seam.spec.ts` with `build=demo`) and never against a
            release
  Covered:  e2e/api/*.spec.ts, e2e/real/skeleton.spec.ts, e2e/smoke/product.spec.ts, e2e/ship/backend-core.spec.ts

Demo upgrade: a stored demo
  Path:     a browser holding the demo as the build before the agent seam saved it -> open Today
  Selector: sidebar chat, model button, chat composer, Today card "going out"
  Expected: the started chat with its answer, the draft and the model pick are intact; the fixture's approval of the
            Ridge reorder (a finding now) is dropped without a warning, so nothing is going out
  Covered:  e2e/demo-upgrade.spec.ts

Navigation: palette and shortcuts
  Path:     Cmd+K or Search -> type
  Selector: palette (dialog "Search", 640px), its field "Search pages, tasks and settings" with a Cmd+K chip, tablist
            "Filter" (All, Pages, Tasks, Settings, Actions), the footer's key hints; shortcuts Cmd+Shift+O, Cmd+\
  Expected: it opens on All with New Task selected and lists Actions (New Task with its key chips, the theme switch,
            Reset demo in the demo), Pages in the sidebar's order, then Recent tasks last (the 3 newest, each with a
            short age: "2h", "Yesterday"); settings pages and older tasks join All once you type (typing, or the
            Tasks tab, reads the tasks past the first page: "Loading your older tasks…" while it does, and a row "Couldn't
            load your older tasks. Try again" when a page fails, never "No tasks match." before all are read; while the
            first list itself loads or has failed, All and Tasks say "Loading your tasks…" or offer "Couldn't load your
            tasks. Try again", never "No tasks yet."); Tab and Shift+Tab move
            between the tabs (wrapping) with focus kept in the field, and a click on a tab works too; Pages, Tasks
            (every task, newest first), Settings and Actions each list only their kind, with their first row selected;
            an empty search names the tab ("No settings match."); rows are 32px and the list is a whole number of rows
            high, so it never cuts one; closing and reopening starts on All with an empty field; pages, settings pages
            and tasks open; Escape returns focus; shortcuts skip fields except Cmd+K; the palette
            loads the first time it opens or once the browser is idle (not with Today's first load); Cmd+K before it has
            loaded opens it as soon as its chunk is in
  Covered:  e2e/navigation.spec.ts, src/overlays/palette-view.test.ts,
            src/screens/chat/ChatList.paging.test.ts (older tasks, a failed page and its retry),
            src/overlays/CommandPalette.test.ts (the first list loading, failed and retried),
            src/lib/format.short-ago.test.ts, build-support/entry-graph.test.ts (the palette, cmdk and the base Code
            Block stay out of the entry)

Palette: theme switch
  Path:     Cmd+K -> Switch to dark theme (or light); Settings -> General -> Theme
  Selector: palette item, Theme dropdown, root `dark` class, body colour
  Expected: the palette item flips light and dark, and Settings adds System (follows the OS setting live); each sets the
            class and the page colour, is saved in `inhouse.theme` (System saves nothing) and survives a reload
  Covered:  e2e/palette-theme.spec.ts

Sidebar
  Path:     sidebar -> collapse
  Selector: separator "Resize sidebar" on its right edge (desktop, full sidebar); the head: the mark with "Inhouse" on
            its line and the brand name under it, then buttons "Search" (`⌘K` / `Ctrl+K`, our drawn 20px glyph) and
            "Notifications" (the bell, with its count badge and pop-up); the soft button "New Task" (`[data-new-chat]`,
            its `⌘⇧O` chip `[data-new-chat-keys]` shown on desktop only while the pointer or a keyboard focus ring is on
            it) above nav "Main": Today, Approvals (count), Library, Routines, Plugins, one list with no group label;
            the headings "Pinned" and "Recent Tasks" (buttons); rail: New Task, Search, then the bell; the bottom row: the account row and button "Sidebar" (tooltip "Collapse sidebar" or
            "Expand sidebar" with `⌘\`); rail tooltips; Recent Tasks `[data-side-scroll]` (the rows' scroller)
  Expected: on desktop the sidebar has no card: it sits on the page's wall behind one hairline, its mark (the house in its sapphire tile) level
            with the top bar's title, "Inhouse" on the mark's line and the brand name under it, left-aligned with the
            name; a hovered row takes the sidebar's hover step and the selected row (a page, the open task, the account
            row) a soft fill one step stronger (`bg-fill-hover`), ink text at the rows' regular weight and the same
            outline icon, with no edge marker; the other rows and See all wait a step quieter until the
            pointer or the keyboard is in the sidebar; "Pinned" and "Recent Tasks" are headings in normal
            capitals, 13px medium gray with a chevron after the words (down when open, right when folded); each whole heading
            row is a button (`aria-expanded`) that folds its own group, both open until folded, the choice kept in this browser
            (`inhouse.ui.sideFold.pinned.v1` and `.recent.v1`) across reloads; folded, See all goes with the rows, and the
            Recent Tasks heading shows at its right end a sapphire dot for a hidden new answer and "N need you" ("1 needs you")
            for hidden waiting tasks (Pinned shows neither); "Couldn't load your tasks." stays when folded, and with no tasks under it the Recent Tasks heading can't be
            pressed; a Pin or Unpin into a folded group moves focus to the next or previous row, else that group's heading; no motion with
            reduced motion; Recent Tasks lists the 50 newest unpinned chats and the open one (never more, however many All tasks
            has read); every pinned chat is under Pinned, however old; newest first, so the rows fill the sidebar and scroll inside it, with See all at the end of the
            list on the titles' line; while the chat list is read (a reload, a first visit) Recent tasks shows the list the last load read for this member
            (the saved chat list, once `/api/me` has named them) or, with none saved or the member not yet known, holds six quiet
            rows (`[data-chat-skeleton]`, a row's height and its title's inset each, no pulse, "Loading tasks" to a screen
            reader), and either way no See all and no chat started in this browser, so the rows paint once,
            in their final order, and the Pinned group above it holds the saved pins, or with none saved one quiet row per pin last read for this member, however many (a count
            and a member id kept in this browser, no titles, and kept across sign-out; another member gets no reserved rows;
            a list read that failed keeps the count it had) so the list landing moves nothing; a frame streaming into one chat, or any change to
            the agent's state, redraws no other row (each row compares its own fields; See all's times share one minute
            tick); the scroller (full and rail) shows a slim light thumb on no track (`--app-scroll-thumb`,
            a step darker under the pointer, per theme: the look of every scroller in the app); only Recent tasks' rows and See all scroll, under their heading: the name, New Task,
            the pages, Pinned and the heading stay put (the column scrolls only when those alone are taller than the window); the account row and the collapse button sit under the scroller, always in view
            however long the list, and with one chat the room left is between See all and them; while rows go on
            under them a divider (`border-divider`, `[data-side-foot="under"]`) sits on top of the account row, gone
            at the list's end; Approvals' count is a sapphire tint (a sapphire dot on the rail); the bell carries the same badge with its unread count ("9+" above nine, none at zero) and keeps the name "Notifications, <n> unread",
            and the row is named "Approvals, <n> waiting" (the badge and dot are only drawn);
            collapsing narrows the column over a quarter of a second while the icons hold their place (at once with reduced
            motion, where a page also opens with its columns in place); the phone drawer
            is the same rows on a card, never quiet; "+ New Task" is a full-width soft button (card fill, hairline) above
            Today and is selected (`aria-current="page"`, the selected fill) on a blank new task; Search and the bell sit
            in the head (the bell is no longer in the top bar); Search opens the command palette (rail and phone drawer too; on a phone it closes the drawer first); ⌘⇧O and ⌘\
            work while typing in the composer, and the old chat keeps its draft; deleting the last task focuses New
            task; on a phone a task page's top bar has a New Task icon (44px, chat pages only); two nav sections, the
            second labelled and announced as a group; no team card, no Tools/Skills/Usage list at the bottom; the
            collapse button sits in the sidebar's bottom row beside the account row (desktop only; the top bar has
            none), and on the rail above the avatar; no button opens a team window; the rail shows group 1, a divider,
            group 2 and the avatar; the account row is selected on Settings and Usage; its avatar shows the person's own
            initials from the first paint, before the members list is read (`avatarName`,
            `src/state/avatar-name.test.ts`), never the first letter of their id; a skill's page keeps Skills selected;
            collapses to a rail with focus kept on the button, stays collapsed after a reload, shows as the rail as Settings
            opens whatever the person chose (the button and the shortcut expand it there for that visit; `src/shell/rail.ts`), expands with the
            shortcut; on desktop the full sidebar's right edge resizes it (the split's first handle,
            `src/shell/split.tsx`: a `col-resize` cursor and a soft line on hover (`border-strong`; a little stronger,
            `faint`, while dragging; both handles' line is one rule in `src/index.css`), a drag, ArrowLeft and ArrowRight by a twentieth of the window, End to its widest) from 200px to 420px, 252px at first, keeping its pixel
            width when the window resizes; Home or Enter on the handle, or a drag well past 200px, collapses it to the
            rail as the button does (the choice is kept the same way); the page's column, the room windows center in and
            the Skyspace cove follow it, with both curves inside the main column; the width is kept in this browser and comes back after a collapse and a reload;
            the rail has no handle and the phone drawer keeps its own width; on desktop windows center in the room right
            of the sidebar; Approvals' count adds (Stage 1 M2-H, the product) the action cards that wait on this person
            (an answer or a resolve their card's `can` allows, never an admin's view of a member's card) and their open
            questions, read at start, on focus, on `action.updated` and after each answer (`src/shell/asks-count.ts`)
  Covered:  src/shell/Sidebar.folds.test.ts (each group folds on its own, the folded dot and count, See all, a remount
            keeps it), e2e/navigation.spec.ts (the headings by keyboard and across a reload), e2e/visual.spec.ts
            (`act-sidebar-folded`), e2e/today-redesign.spec.ts (the 20px Search glyph, the New Task keys on hover and focus only),
            e2e/navigation.spec.ts (order, `aria-current`, rail order, ⌘⇧O from the composer), e2e/sample-data.spec.ts
            (Recent tasks lists all 19 sample chats and scrolls in the sidebar, See all at its end, the account row
            fixed; the rail), e2e/data-states.spec.ts (one chat on First day: See all under it, the account row at the
            foot; Loading's six skeleton rows), src/shell/Sidebar.test.ts (50 live frames in one chat and an agent
            state change redraw no other row, a rename redraws its own; a longer list adds no rows; the skeleton rows and their swap; a Pinned hold past six rows, and a failed list
            read that keeps the count),
            e2e/navigation-phone.spec.ts (drawer New Task 44px and closes, top-bar icon on task pages),
            e2e/models-and-scroll.spec.ts, e2e/help-account-menu.spec.ts, e2e/library.spec.ts, e2e/ui-round-3.spec.ts,
            src/shell/asks-count.test.ts and e2e/real/actions-ui.spec.ts (the M2-H count), e2e/navigation.spec.ts and
            src/state/pane-width.test.ts (the resize: hover line and cursor, drag, its widest, the keys, a reload, Home
            to the rail, the rail's lack of a handle, the button's collapse kept after a reload)

Account menu
  Path:     sidebar -> account and settings
  Selector: menu "Account" (name with the role badge, the email under it), items Settings, Activity, Usage |
            Invite a member (Admins only), Theme (group "Theme", menu radios Light, Dark, Match my computer) | Help and guides
            (demo only), Contact support (`[data-support-line]`) | Sign out
  Expected: the role (Admin or Member) is a badge beside the name, the email on its own line, both cut with an ellipsis
            when long; one Settings item, the same for an Admin and a Member, opens Settings on Account (on a phone the
            settings menu first); Activity opens the Activity page; Usage opens the Usage
            page; there is no team entry; Invite a member opens Settings on Members with the invite window
            open, closing it stays there with focus on the account button, and a Member never sees the row; Theme changes
            the look in one pick, saved in this browser like Settings > Account's, and the menu stays open (Up and Down
            reach each choice, Left and Right move along them; Escape closes the menu only, a choice's tooltip showing or not); Contact support shows the support address whole
            (`shared/support-contact.ts`), copies it and says "Support email copied", or says it couldn't and gives the
            address; Help and guides is hidden in the product build; Sign out says it isn't connected in the demo
  Covered:  src/overlays/Menus.test.ts (the copy and its failure, who sees Invite, Theme from the keyboard),
            e2e/help-account-menu.spec.ts, e2e/visual.spec.ts, e2e/sample-data.spec.ts, e2e/phone.spec.ts,
            e2e/overlays-keyboard.spec.ts, e2e/real/product-hides.spec.ts (no Help and
            guides in the product's account menu)

Help and guides
  Path:     account menu -> Help and guides (demo only)
  Selector: dialog "Help and guides", guide buttons, the support line (`[data-support-line]`)
  Expected: one guide open at a time and its text shows; under the guides, "Can't find it? Write to Inhouse support at
            the support address (`shared/support-contact.ts`)." as plain text; by keyboard it opens quiet and Escape
            gives focus back; on a phone it fits 390; hidden from the account menu in the product build
  Covered:  e2e/help-account-menu.spec.ts, e2e/sample-data.spec.ts, e2e/overlays-keyboard.spec.ts,
            e2e/cross-screen.spec.ts, e2e/no-persona.spec.ts, e2e/settings-pages-phone.spec.ts,
            e2e/real/product-hides.spec.ts

Problem panel
  Path:     Today or Approvals -> a card, or an Activity line's Review the draft
  Selector: the review window (960px wide and short, centered in the room right of the sidebar), top line with the
            "Urgent" pill and the area (as on the cards), "Ask Inhouse" (the Watch main button and the More menu item),
            "{n} of {N}" with Previous and Next, the draft document with Edit, sources toggle "Checked ...", the main
            action and "More" (Don't send, Ask <approver> in the demo only, Ask Inhouse, Snooze until tomorrow, Not a
            problem; hidden when it would be empty)
  Expected: Previous and Next step through the cards that need you in the order the page shows them, and Approve moves
            straight to the next once it's approved (a refused Approve stays on the draft and says why above the
            buttons); a problem with no real draft (the product's morning-check placeholder) shows the Watch view
            (suggestion, Ask Inhouse); Escape on More closes the menu only; a window too narrow for two
            columns (a narrow desktop with the sidebar open) stacks the brief over the draft; the approval actions as in
            Approvals above; the footer (waiting only) holds only the buttons, left-aligned: the main action with the
            amount it moves and More; who usually approves, when it's someone else, is a quiet note (person icon) under
            the draft sheet, never in the footer; Ask <approver> says it isn't connected; Ask Inhouse (in the window and
            the card menu) starts a chat holding the card's question, with the finding's facts as its quote (never as part of
            the person's words), that a reload keeps; no risk tag, memory line, step
            timings or costs show; a purchase order shows its item table and total
  Covered:  e2e/problem-panel.spec.ts, e2e/today-approvals.spec.ts, e2e/app.spec.ts, e2e/page-actions.spec.ts,
            e2e/sample-data.spec.ts, e2e/phone.spec.ts, e2e/ship/needs-you-cards.spec.ts, e2e/ui-round-3.spec.ts,
            src/state/derive.no-draft.test.ts

Trace window
  Path:     an answer's steps line, or an Activity row
  Selector: dialog "What your Inhouse agent did", radio "Technical", button "Replay", `trace-row` (`aria-expanded`)
  Expected: nested `Trace` rows from `mapTraceToTraceRows`; the plain view shows the question, time, and expanded
            `plainIo` prose only (never mounts `CodeBlock`, raw `detail`, `io`, model ids, or token words); Technical
            shows tokens, a slim duration bar per row aligned to ticks/playhead (D2), and expands each row into a
            `CodeBlock size="sm"` with `detail`, kind, duration, `io.input`, and `cut`/`denied`/`failed` badges; a timed
            tool call keeps the runner's measured length on its step (clamped to the trace's length); a tool
            step with `outcome: 'error'` renders as failed in both views (`Failed after ...`, or just `Failed` when the
            step has no measured time, `Problems`/`Errors` count, destructive bar/text); the plain view says only "This
            step ran into a problem" and Technical shows its capped `errorText`, scrubbed of credentials (a vendor key, a bearer token, the Worker's own secret values) when it is stored and again when it is read, so an older row reads scrubbed too, with any marker a cut would split in half dropped; a write whose own answer is `failed` or
            `needs_check` counts as failed (the server's words are its `errorText`); a call a hook denied counts once
            (its `fail` step); a deferred call's result pairs onto the asking turn's step; a result over the runner's
            cap keeps its error flag; Replay maps `t` to pending, running, or done and updates stats and playhead; an
            answer sent mid-run opens its own steps; opened from the review window, its Close, a click outside or Escape
            closes the trace alone and the review stays, and the next Escape closes the review
  Covered:  e2e/app.spec.ts, e2e/conversation-polish.spec.ts, e2e/no-persona.spec.ts, e2e/overlays-keyboard.spec.ts,
            e2e/trace-replay.spec.ts (on the page clock: Replay from the start, Pause replay holds, the speed steps 1×,
            2×, 5×, the replay ends on the full result, Restart, Stop and show everything),
            src/overlays/TraceWindow.test.ts (the failed tool step in stock-over-limit, Plain and Technical; it closes alone),
            server/do/brand-agent/runs-read.test.ts (pairing, failed writes, the cap stub, a hook denial, a deferred
            call, error text scrubbed at write and at read, a tool call's measured length)
  Gaps:     a write tool's result over the
            runner's cap shows no outcome (its state was in the dropped part); a `code_run` script's proposed writes
            aren't paired

Notifications
  Path:     sidebar head -> bell -> a line
  Selector: bell count
  Expected: the bell sits beside Search in the sidebar's head (under Search on the rail), its pop-up opens under it (to
            its right on the rail); reading a line drops the count, Mark all as read empties it; agent-sent bell notices
            say which person's task sent them (or that they came from a routine for `m_system` runs); a notice that carries
            words of its own (the agent's message or report, why a job stopped) shows them under its headline and who
            sent it, as plain text with its line breaks (`[data-notice-body]`), cut to three lines with Show more; a
            message with no link of its own opens in place, any other goes to its link; the pop-up is as tall as its list, up to
            560px or the room under the bell less 16px, with the header (Notifications, Mark all as read) fixed and the
            list scrolling under it (`[data-notices-scroll]`). A notice is never taken out of the
            bell: once read it stays as what happened. The rule per kind, for a notice about something waiting on you
            (each turns read for everyone it reached, and its count and "waiting" mark go at once, with no reload or
            reopening the pop-up: the server marks it at the source and tells the open bells to read their list again):
            - "A question is waiting": appears when the agent asks a question (to the person asked, or every admin for a
              question asked of the admins); turns read and stops waiting once the question is answered anywhere (its
              chat, its card, Approvals), expires or is withdrawn (`server/notices/settle.ts` in the question's own batch)
            - "Approval waiting" (an admins card, to every active admin) and "Approval sent back" (a card back to
              waiting): both say they wait while the card does, so "You're all caught up" never shows over them, and
              turn read once the card isn't waiting (answered in its chat or on Approvals, withdrawn, expired). A list
              stopped part way whose items moved to a new card settles with that card. "A change needs a check" waits the
              same way until a person says what happened. A card withdrawn after it was approved (its connection or rules changed, a pause) sends its
              own "Approval sent back", which stays unread: the write didn't go out. "A change needs a check" (a late answer that says which part was done rewrites its words to the card's, with no
              second notice): once it's
              resolved. Each card change reaches the deliver task
              (`server/do/brand-agent/asks.ts`), which marks them and tells the bells
            - "Team memory is waiting for approval" (to every admin, one a day however many rules wait): opens Plugins >
              Memory; turns read once no rule waits (approved, rejected, forgotten or withdrawn), and comes back
              unread if another waits the same day (`server/mcp/tools/memory/notices.ts`)
            - Every other notice (a routine, a job, the store check, a tool, the agent's own message, "A question was
              closed", "An approval expired", "An admin decided on your team memory"): appears when it happens and turns read only when opened or by Mark all
              as read
            The bell, the account menu and the phone's drawer load their panel as the app starts; one opened before it is in
            opens when it arrives, and a load that fails closes it and says "Couldn't open notifications. Reload and try
            again." ("the account menu", "the menu" for the drawer); the next open tries again
            The demo does the same: each question asked in a chat brings its own notice, and the sample's question and
            card notices follow their own question or card (`action` and `question` in `sample-data/notifications.json`)
  Covered:  src/overlays/Menus.test.ts (a notice's own words; the bell, the account menu and the phone's drawer opened before their panel has loaded, and one that fails to load), e2e/navigation.spec.ts, e2e/menus.spec.ts (1440x560: fits the window, header stays, last line reachable),
            e2e/bell-follows-answers.spec.ts (a question asked and answered in a chat; a card resolved in its chat and
            one approved on Approvals: the count drops at once), server/questions/questions.test.ts and
            server/do/brand-agent/asks.test.ts (read at the source), src/agent/mock.chat-question.test.ts and
            src/agent/mock.questions-ceiling.test.ts (the demo)
  Gaps:     notices written before this release don't say they wait, and ones that settled before it stay unread until
            opened or Mark all as read; a question closed while loading the open list, or answered after it closed,
            doesn't refresh open bells

Crashes and error reports
  Path:     ?demo&crash=screen (a screen throws), ?demo&crash=rejection; /api/client-error, /api/unknown
  Selector: alert "Something went wrong." in main, Try again, the support line (`[data-support-line]`)
  Expected: a broken screen shows its own boundary and the shell keeps working; under Try again, "Write to Inhouse
            support at the support address (`shared/support-contact.ts`)." as plain text (the whole-app screen says the
            same); each error sends one scrubbed report (no query, hash, email or token) with the release, the route
            template (only the app's own page, tab and API words; a skill, tool or file name shows as `:id`), the last
            request id and the last 10 breadcrumbs (kinds, ids, codes and times, never text); a store failure, a socket
            attach failure and a run that started for the open chat but wasn't followed in 10 s send one too, at most 1
            per kind a minute and 10 a page load; other /api paths are 404 with the _headers security headers; a
            missing file under /assets/ or /fonts/ is a 404 no browser stores, never the app's page; no .map is served
  Covered:  e2e/client-errors.spec.ts, e2e/api/connect-signin.spec.ts and server/index.test.ts (a missing file in
            the product), src/breadcrumbs.test.ts, src/breadcrumbs.property.test.ts,
            src/report-error.test.ts, src/state/store-live.test.ts, server/client-error.test.ts

Route titles and focus
  Path:     sidebar -> any page; a deep link; the first load
  Selector: document.title, the page's h1
  Expected: the tab reads "<Page> · Inhouse" (Settings pages "<Page> · Settings · Inhouse"); a route change focuses the
            h1 and the first load leaves focus alone; a heavy page loads its own chunk on first visit and a deep link
            opens it directly; a page's chunk also loads on intent, so a first click shows no loading fallback: the
            pointer resting about 100 ms on its nav item (the account row for Settings), a press or keyboard focus
            (`src/lib/intent.ts`, `src/shell/page-chunks.ts`; a touch only on its press); an in-page hash change leaves
            focus where the person put it
  Covered:  e2e/route-title-focus.spec.ts, e2e/route-title-focus-phone.spec.ts, e2e/route-chunk-failure.spec.ts (a
            pointer rest asks for the Library's and Settings' chunks, and their first visits show no fallback),
            src/lib/intent.test.ts, src/shell/Sidebar.test.ts (a nav item's press or focus, the account row)

Old tab after a deploy
  Path:     a lazy page whose chunk fails to load
  Selector: the composer draft, alert "Something went wrong.", Reload
  Expected: the tab reloads once into the page and keeps the draft, without showing the crash screen; a second failure
            within 30 s shows the error screen with Reload instead of looping; offline, or while a file is attached or still
            uploading (only this page holds it, `src/shell/chunk-reload.ts`), it shows the error screen and doesn't reload; a chunk only read ahead (a pointer resting on a nav item or the account row, a press or
            focus there) that fails keeps the tab as it is, unsaved edits included, and going to that page then reloads
            as above (`src/shell/page-chunks.ts` `onlyReadAhead`).
            That error screen says "Your changes are kept.", or with a file held "Your other changes are kept, but an
            attached file won't be." (the whole-app crash screen too); offline it says "You're offline, so reload once
            you're back online."
            A page already open across a deploy reads answers and live events with new fields (they are dropped,
            `src/agent/http/schemas.ts` `lenient`). Each API answer names its build (`X-Release`); once that differs
            from the tab's own, the tab reloads itself at a quiet moment (hidden, or left alone for a minute) with
            nothing typed in any field still on the page (and no used or focused HTML frame), no file held, no answer on its way, no recording out, no write
            still to finish (sent, queued behind another, or its follow-up read), no toast with Undo showing, no
            half-answered card of several questions on Approvals and no dialog or sheet open; once per new build, never for a `dev` build (`src/shell/release-reload.ts`).
            A new enum value or union member can still fail a read until that reload.
  Covered:  e2e/route-chunk-failure.spec.ts (a failed read-ahead keeps typed search text, a failed visit reloads
            even while Settings is still loading in the background),
            src/shell/page-chunks.test.ts (which failures count as only read ahead),
            src/shell/chunk-reload.test.ts (a held file, one reload),
            src/ErrorBoundary.test.ts (what the error screens say with a file held, and offline),
            src/release.test.ts (what holds the new-build reload, a queued write, a write's follow-up read and an Undo
            toast included, and that it still comes once each is done; once per build),
            src/screens/approvals/QuestionCard.test.ts (a half-answered card holds it),
            src/agent/http/lenient-answers.test.ts, src/agent/http/strict-answers.test.ts (new fields at any depth),
            server/index.test.ts (every `/api` answer names its build)
  Gaps:     no browser spec attaches a file and fails a chunk (the demo build's client holds no file), and none
            serves a newer build to an open tab

Content Security Policy
  Path:     every page any spec opens
  Selector: `securitypolicyviolation` events, the CSP response header
  Expected: no page reports a CSP violation and every app document carries the enforced CSP; menus, dialogs and the
            phone scroll lock work under it
  Covered:  every spec in e2e/, through the `test` fixture in e2e/csp.ts

Keyboard and focus
  Path:     Tab through the shell and overlays
  Selector: Skip to content, F6
  Expected: Skip to content is the first stop; overlays give focus back on close; no page drops focus to the document,
            including an account-menu pick that closes the phone drawer
  Covered:  e2e/overlays-keyboard.spec.ts, e2e/chats-manage.spec.ts, e2e/cross-screen.spec.ts,
            e2e/account-menu-focus-phone.spec.ts

Tooltips
  Path:     hover or keyboard focus on an icon-only control; a click that puts a new control under the pointer
  Selector: `[role="tooltip"]`; every tooltip goes through `src/ui/tooltip.tsx` (screens never import
            `components/ui/tooltip`)
  Expected: a tooltip opens after a hover (500 ms) or on keyboard focus, and closes itself after 3 seconds. A focus the
            browser doesn't show (a window putting focus on its Close, a menu giving focus back, a row focused after a
            delete) opens none. None opens at the spot just clicked: after Approve, an answer or Send, the control that
            moves or appears under the resting pointer (Stop, Send when done, a message's actions, a toast's Dismiss)
            shows its tooltip only once the pointer moves more than 8 px. A glyph that says it all has no tooltip, only
            its name: every Close and Dismiss, every "···" menu, Clear search, Menu, Jump to latest, Good and Bad answer,
            the composer's model, Send and Stop (Send keeps "No model yet" while there is none), a file viewer's Previous
            file and Next file. The rest are one or two words: Tools, Send when done, Copy, Edit, Show source, Hide
            source, Copy source, Expand, Open, Download, Notifications, Show all, Back
  Covered:  src/ui/tooltip.test.ts (focus that isn't visible, the pressed spot), src/components/ui/tooltip.test.ts
            (closes after 3 seconds), e2e/overlays-keyboard.spec.ts (a window opens with no Close tooltip; a locked
            switch's reason on keyboard focus), e2e/navigation.spec.ts (a cut title and the rail by their tooltips)
  Gaps:     the pressed-spot rule has no browser spec (a real pointer resting under a folding card); the unit test
            drives Radix with dispatched pointer events

Toasts
  Path:     approve twice, delete routines, hover, F6; any action that confirms itself
  Selector: `[data-toast-stack]` (role "status"), `[data-toast]`, buttons "Undo" and "Dismiss"
  Expected: on a computer the stack sits in the bottom-right corner, 18px from the right, 24px up or 12px above the
            bottom dock (a chat's composer, a selection bar), newest at the bottom; each toast is an ink pill that hugs
            its words up to 360px, then wraps. How
            long one shows comes from what it says, never a caller's number: brief 3 s (confirmations and plain
            notices), Undo 6 s, error 8 s (a failure or refusal), and stays until dismissed only for a step outside the
            app (browser storage full, "Remove the app there too", "Keep this page open until then", a screen that failed
            to load). Pointer over a toast or focus in the stack pauses every countdown. Each approval goes out at once
            and its toast becomes its sent notice, with no Undo; at most four toasts; a notice never pushes out a toast
            with Undo; F6 reaches the newest, and after a keyboard Undo or Dismiss focus moves to the next toast, then
            back. A toast for a delete, a pin or a card set aside from its panel shows only once the server has taken the
            change. A toast takes clicks over a window's scrim. On a phone (frozen) the stack stays centred above the
            composer
  Covered:  e2e/toasts.spec.ts (placement with and without a dock, width, brief and Undo times, hover, F6, the cap),
            e2e/overlays-keyboard.spec.ts
            (F6 and Escape keep the countdown), src/state/store-toasts.test.ts (each tier from what the toast is),
            src/shell/Toasts.test.ts (brief and Undo times; a toast that stays never times out), src/screens/chat/allow-tool.test.ts
            (the waiting "Keep this page open" toast gives way to the set one, or leaves when the level can't be set),
            src/state/store-refusals.test.ts (no success toast for a refused change)
  Gaps:     the error and stays tiers have no browser spec (no demo path fails on purpose); on a page with no dock a
            stack sits over the bottom-right corner of the page (a long list's last visible rows) for its time

The product without stages (Stage 1 M2-I)
  Path:     the product (test build), every page and Settings page, the command palette, a skill's page, a routine's
            panel
  Selector: Settings -> General -> "Pause Inhouse"
  Expected: no stage word ("Watch", "Act", "Run", "stage"), stage tag or Stage and plan entry anywhere, whatever the
            stored technical `stage` setting says (kept, unread), and the same in the demo since decision A13 (option B:
            no Stage switch, the demo's view is the product's, `useCtx`; its sample words name no stage, and only
            Shopify (and Slack) offer drafts, as only they have write operations, #654); Approvals has no "In Act, ..." block and drops its empty drafts section ("Waiting for you 0",
            "All caught up") while only the agent's actions or questions wait; Pause pauses and resumes; nothing is
            locked; Today counts the morning check's cards (placeholder drafts, nothing to approve) as needing a look
            ("1 thing needs you today.", "Needs you", "1 to look at"), never as approved; a tool's page says Read only,
            with Draft for your approval and Access "Reads it, and makes the changes you allow, each after your approval where one is needed" only while a write operation on that tool
            is enabled (`acts` on route C's detail, from `permission_ceiling`; never in a deployable build, N2), and
            never Do by itself; an answer's More menu has no "Send to <channel>" (a demo stub); Activity hides no line
            for its stage; a routine run skipped for its stage before M2-F reads "It wasn't available yet"; the audit
            log keeps old lines as written
  Covered:  e2e/real/no-stages.spec.ts, e2e/support/sample-data.test.ts (no stage word in the sample data) (the demo, in
            three scenarios: every page and Settings page with the real Slack pages once Slack is connected, every Usage
            tab, Help with each guide open, the bell, the palette and the demo switches; on a normal day every Today
            card's window, every chat, every tool page, every skill page read from its list and every routine panel,
            #725), e2e/real/product-settings.spec.ts, src/state/no-stages.test.ts,
            src/screens/settings/product-settings.test.ts, src/screens/settings/slack-page.test.ts,
            src/screens/skills.test.ts, server/api/tools.test.ts,
            server/api/tools-accounts.test.ts, server/routines/store.test.ts
  Gaps:     no test-build spec reads Today's headline over a real morning-check card (it needs a container turn):
            e2e/ship/watch.spec.ts S1 does, on the sandbox

Scenarios
  Path:     demo switcher -> every Scenario (no Stage switch: the demo has no stages since decision A13, option B, as
            the product); demo switcher -> View as (Admin, Member: the demo catch-up's PR 3)
  Selector: Scenario; the radio group "View as" with Admin and Member
  Expected: every page opens with no crash, console error or other state's data; First day and Loading show their own
            empty looks (Routines, Skills, Tools, Usage, Activity and the audit log each a real state); Cap reached
            shows the banner; View as Member shows the signed-in person as a member (the page starts again, as them):
            only their own cards and permissions, the refund they asked waiting for an admin with Withdraw, no Actions
            and limits, no tool controls, and every admin write refused as the server's matrix refuses a Member (Pause
            and Resume, brand and technical settings, inviting, roles and removing, a team memory line, the Slack
            channel list: #770); back to Admin everything is as before (the choice is saved with the other switches, and
            Reset demo puts it back to Admin)
  Covered:  src/agent/mock.questions-ceiling.test.ts, e2e/questions-ceiling-demo-phone.spec.ts, e2e/data-states.spec.ts,
            e2e/visual.spec.ts, e2e/app.spec.ts, e2e/pages-polish.spec.ts, e2e/pages-polish-phone.spec.ts

Memory across reloads
  Path:     change something -> reload -> Reset demo
  Selector: Reset demo
  Expected: drafts, started chats, model pick and Library view survive a reload; Reset demo puts Normal back; old saved
            values load cleanly; two tabs keep each other's changes (a save writes only what its tab changed)
  Product:  the saved session keeps ids, drafts and view choices only: the composer drafts' words (no file details), the words of the person's
            paused queue (no quoted answer or file details, only whether there were any), the model pick, thumbs, the Library view and which messages
            they deleted. Never a chat's messages or a run (the server has them, and its runs go on through a reload). A
            chat started here stays (id, title, time) only until the server confirms its create, and a question whose send
            failed or hasn't answered is kept with its chat's paused queue: a reload before the create answered creates it once the chat list
            is read without it; a chat the server lists is never created again and leaves `started`; nor is one saved for
            another member, even when the list answers before who is signed in. It belongs to the
            member signed in: another member signing in on the browser removes it and its drafts never show. Sign out
            removes it and leaves a signed-out time, so no tab loaded before it saves again. A session saved by a build
            before this rule is removed once (its drafts with it)
  Covered:  e2e/memory.spec.ts, e2e/state.spec.ts, src/state/session.property.test.ts (two tabs); product:
            src/state/session-product.test.ts (property: no message text or file details for any store state; another tab's Sign out; a
            restored started chat; none created for the next member), src/state/started-chat.test.ts (a reload with the create held, a confirmed chat),
            e2e/real/saved-session.spec.ts (no chat text saved, no create on a reload, the draft kept, another member)
  Gaps:     product: a message deleted in the newest chat while no chat is open by its id (a reload onto Today) can be
            forgotten by the next save; drafts of a chat that was deleted stay saved until Sign out

Phone layout (390) - FROZEN 2026-12-05 (docs/decisions/0031-desktop-first-phone-frozen.md): kept working only to
e2e/phone-smoke.spec.ts (opens on Today with no sideways scroll, the drawer, New Task); the specs below run only with
PHONE=1
  Path:     every page at 390x844
  Selector: sidebar, composer, menus, toasts
  Expected: nothing cut or covered; tap targets are tap-size; toasts sit above the composer
  Covered:  e2e/phone.spec.ts, e2e/chats-manage-phone.spec.ts, e2e/composer-phone.spec.ts,
            e2e/conversation-phone.spec.ts, e2e/dots-and-today-phone.spec.ts, e2e/models-and-scroll-phone.spec.ts,
            e2e/navigation-phone.spec.ts, e2e/page-actions-phone.spec.ts, e2e/page-details-phone.spec.ts,
            e2e/pages-polish-phone.spec.ts, e2e/settings-pages-phone.spec.ts, e2e/slack-channel-phone.spec.ts,
            e2e/text-fit-phone.spec.ts, e2e/today-approvals-phone.spec.ts

Visual and a11y
  Path:     every state in `e2e/states.ts`
  Selector: screenshot, axe
  Expected: visual shots match the Linux baselines in light and dark; axe finds no new WCAG 2.1 A or AA issue. The page
            shots let 100 pixels change; the sidebar's Approvals and bell badges, its foot divider and each bell row's
            mark have their own shots that let none (desktop)
  Covered:  e2e/visual.spec.ts, e2e/a11y.spec.ts; e2e/states-a11y.ts (scanned only, no picture: Search, the card
            turned to ask why it isn't a problem, the check's rules, an Activity and a Results sheet, the Library's
            folder and file menus, delete question and Recently deleted, a task's menu, the composer's tools, an enlarged
            chart, Invite, and the disconnect, skill delete and memory reject questions)
  Gaps:     axe doesn't scan the phone filter sheet, the run, image and diagram windows, the side panel, or the
            replace-app and edit-details windows

Layout at every desktop size
  Path:     every state in `e2e/states.ts`, at 1100x700, 1280x800, 1440x900 and 1920x1080
  Selector: every text, control and open pop-up (the rules are in `e2e/support/layout-rules.ts`)
  Expected: nothing scrolls sideways; no text is cut without a sign, spills out of its card, or is shortened with nowhere to
            read the rest; a row of buttons never leaves its last one alone on a second line; every control can be
            reached with nothing over it; what's drawn stays put while the page settles; Escape on a pop-up leaves the
            focus on something real
  Covered:  e2e/layout-sweep.spec.ts (the demo, light)
  Gaps:     the faults there today are the spec's `KNOWN` list, each with its reason

Motion (30 fps)
  Path:     send, stream and finish an answer
  Selector: every animation frame's scrollTop, scrollHeight and last message bottom
  Expected: the view never jumps up and the bottom gap never jumps
  Covered:  e2e/motion.spec.ts (manual only: `MOTION=1`, the `motion` workflow; not in CI's normal run)

Sample data rules
  Path:     the data files
  Selector: n/a
  Expected: no 24-hour time, UK spelling, old dates or the words sample, demo or mock in text a person reads; no persona
            name from the old build
  Covered:  e2e/sample-data.spec.ts, e2e/no-persona.spec.ts

Long lists: a first page, then more
  Path:     Routines (team, Deleted), a routine's Last runs, All tasks, Activity, Approvals (Answered), Library (every
            place), Results (Fixes to look at, the records sheet), Usage's breakdown, Memory
  Selector: the button under the list (`[data-show-more]`): "Show 15 more", "Show all 34" or "Load more"
  Expected: a list shows its first 15 (Deleted routines: 5); "Show 15 more" adds fifteen, "Show all N" the rest once fewer
            than 30 are hidden, and no button with nothing hidden; focus moves to the first newly shown item; a new
            search, filter, tab, place, sort or month starts again from the first page. All tasks and Library still
            search, count and Select all over the whole list, the button naming the count ("Select all 36") when some rows are hidden. Activity reads the server's next 100 lines on "Load more"
            once everything read is shown; a refresh keeps the pages already read.
  Covered:  src/ui/show-more.test.ts, src/screens/Routines.test.ts (Deleted), src/agent/http/client.test.ts (Activity's
            next page), src/screens/chat/ChatList.paging.test.ts (Select all past the first page), e2e/long-lists.spec.ts
  Gaps:     the bell's list, the audit log (it has its own "Load more") and the waiting requests on Approvals show whole

Shell: menus
  Path:     any "..." button, picker or the account button
  Selector: `[data-slot="dropdown-menu-content"]` (`MenuContent` in `src/ui/chrome.tsx`), named on its button by `aria-controls`
  Expected: pressed again while the menu fades out, its button opens it; its button also closes it, and so does a press
            anywhere else, another menu's button included, which opens its own
  Covered:  e2e/menu-reopen.spec.ts, e2e/settings-side-by-side.spec.ts, e2e/menus.spec.ts (where each one lands)
  Gaps:     none
