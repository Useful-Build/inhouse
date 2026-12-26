# 0036. A new chat's session process is started ahead of its first message

- Status: accepted, 2026-12-10 (the orchestrator's decision "A plus D" on Wasim's standing yes of 2026-12-10 for the
  Lane 4 list and the ledger; ledger item R1)
- Amended: 2026-12-22, items 1, 2, 4, 5, 7, the consequences and the rollback: the limits, and what else the code does now (see
  [the amendment](#amendment-2026-12-22))
- Amended: 2026-12-25, item 1: a new chat's page asks again while its first message is being written (see
  [the second amendment](#amendment-2026-12-25))
- Plan: [Speed, P12](../history/2026-12-10-speed/plan.md#p12-start-ahead-on-open-and-typing)
- Builds on: [0035](0035-session-kept-between-messages.md)

## Context

A new chat's first message starts everything from nothing in a warm container: a user, the skills, the process, the
CLI and its tool servers. P11 keeps a chat's process for its next message, which helps follow-ups only. The plan's
P12 starts a process ahead, while the person is still on the new chat's page.

The SDK's `startup()` starts the CLI with its options and no prompt, and hands back a query that takes the first
message later. Checked on the pinned CLI with a gate that refuses everything, as the root's proxy does a uid with no
token: before the turn the CLI asks no model and reads or writes no store, it only tries its tool servers' connects
(refused, and it keeps running); once the token is set, the tool servers reconnect and list their tools, and the turn
reaches the model and the store (`runner/test/store/spare-startup.test.ts`).

## Decision

1. **Only new chats.** The browser makes the chat id when the new-chat page opens (`chat-new-`, its time and 48 random
   bits, so another person can't guess it) and keeps it for the page's first question. It says `prepare { chatId, model }`
   on the chat socket it already holds open: on page open and on the first key typed (a new chat's composer, or Today's,
   whose question starts a chat), at most once every 30 s from a tab. Only a v2 socket sends it; nothing the person typed goes with it.
   A model picked after it was said isn't said again: the first question then starts fresh, as before. A signal said
   before the socket is open (the socket opens after the app is ready, so a fast typist is first) is held, the newest
   only, and sent when the socket opens; one older than 30 s is dropped.
2. **The Worker's checks (ledger R1, rewritten as built).** The object reads the message only from a person's v2 socket.
   It counts one per 30 s per person and drops the rest unread. It accepts an id with no chat yet, or the caller's own
   chat with no turns, never another person's, a deleted one, or an id another person holds. It holds the id for that
   person for 60 s (`prestart_chats`, with the session id the spare is started under) only when the container answered
   that it started a spare: written before the ask, so a send meanwhile is fenced, and put back as it was on a skip, a
   refusal or a failed ask. While the hold stands another person's
   first send naming the id is refused `not_found`, as another person's chat is today. The hold makes no chat row, in
   D1 or the object; an unused one is deleted with a later signal. The chat's first start uses the held session id.
3. **Never a container start.** The pool asks only a runner already `up` (none asleep, starting or cooling, no drain,
   no turn queued), and the Runner object only a container already running whose version it knows and is at
   `SPEED_VERSION` or later; it never negotiates or starts one. Its answer is only logged (`session_prestart`).
4. **The spare (`POST /spares`).** The body is the chat's first start less its token, its message, its attachments and
   its turn fields (`SpareStart`). The root allocates the chat's user, writes the skills, spawns the session process
   with `startup()` and keeps it as a spare: no token, so the proxy refuses whatever it calls, and unlike a kept
   process a refused call doesn't end it (its tool servers' start-up connects are refused by design). Anything it says
   on the local channel ends it. At most 2 per container (`SPARE_MAX`), 60 s each (`SPARE_LIFE_MS`), every exit path
   releasing its user. A spare never ends a kept process to get in, and a chat never has both: a chat with a kept
   process or a live run gets no spare, and a park on a chat holding one ends the spare. A full table or the session
   pool ends a spare before any kept process. The page saying its id again, on the same launch and keep, gives the
   chat's unused spare a fresh 60 s and is answered as started; on another launch the chat is busy. A spare's process
   has 3 s to say it is up (`SPARE_READY_MS`), so a first message waiting on its setup waits no longer than that.
5. **When a start may take it.** The chat's first run only (no resume, no `expect`, a message), with an identical launch
   (`launchKey`: every start field but the turn's own, the session id and the protocol version included) and the same
   keep. Anything else ends the spare, releases its user and runs fresh. The turn that took it says so in its timing
   record (`container.spare: true`); its tool servers reconnect under the turn's token before its message goes in. A
   start that came while the chat's spare was still being set up waited for it, and says so apart (`spare_wait`), taken
   or not.
6. **Switches.** `SESSION_PRESTART` (`server/speed-switches.ts`): off, the object reads, holds and sends nothing for a
   `prepare`. The runner's own `INHOUSE_SESSION_PRESTART` (set from it at each container start): off, `POST /spares` is
   refused and no spare is taken. The route exists only at `SPEED_VERSION`. A container started before this change is
   at `SPEED_VERSION` without the route: it answers 404, which the Runner object reads as a skip (`no_route`), with no
   error and no hold, until the container is replaced.
7. **P11's idle limit (D).** Raised from 5 to 15 minutes (`KEEP_IDLE_MS`) in the same change, on the same standing yes.
   The cap of 8 and the 20-turn, 30-minute life stay.

## Consequences

- A new chat's first message in a warm container can skip the user, the skills, the spawn and the CLI's start, when it
  comes within 60 s of the last signal and on the default model the page opened with.
- One signal per 30 s per person: new chats opened back to back within 30 s mostly start fresh. The bench's S2 is two
  scenarios: `S2-spare` (one run per 30 s, each typed after its page's signal went out) and `S2-fresh` (back to back).
  The timing record says what became of each first message's signal (`prestart`: the Worker's outcome, or `none` when
  none arrived), why no spare was taken (`container.spare_why`), which launch fields differed when the spare's launch
  wasn't the start's (`container.launch_differs`), and the container's first run carries its boot marks
  (`container.boot`). Codes and numbers only.
- A first send admitted before the Worker has finished its checks of the signal finds the id's chat row and the signal
  is refused (`prestart: refused`): the fence stays, so that send starts fresh.
- A spare holds a user and about 190 to 260 MB for at most 60 s; 2 per container at most.
- A chat opened from the list gets no spare (it has turns: the kept process of 0035 covers its next message).
- The demo has no socket and no spare: nothing there changes.

## Amendment, 2026-12-22

Where this differs from the text above, this is what the code does. How to verify each is in
[runbook-backend.md](../runbook-backend.md#sessions-started-ahead-session_prestart).

- **How many.** At most 4 started ahead per container (`SPARE_MAX`, was 2) and 3 for one person (`SPARE_PER_PERSON`).
  They count towards the 16 waiting sessions a container holds, kept ones included (`KEEP_MAX`, was 8).
- **The signal.** One chat's signal counts once per 30 s. A person has 4 in a row, then one comes back every 30 s
  (`PREPARE_BURST`, `PREPARE_EVERY_MS`), in place of one per 30 s per person. A tab says each chat's at most once per 30 s.
- **Started chats too.** A started chat gets a resumed spare when its page opens or its first key is typed, and when a
  person's turn in it is released. It resumes from the chat's checkpoint, holds no id, and waits as long as a kept
  process (15 minutes), not 60 s.
- **The prestart token.** A spare's tool servers connect at start-up under a token that lets them connect and list (a
  resumed spare's also reads that chat's transcript), in place of no token and refused connects.
- **Whose place goes.** A new session may end a waiting one, kept ones included: the person holding the most places
  gives up the one that has waited longest. A new chat's spare is never ended for another spare, and otherwise goes only
  when nothing else waits. This replaces "a spare never ends a kept process to get in" and "a full table or the session
  pool ends a spare before any kept process".
- **Memory.** While anything waits, under 3 GiB free (`KEEP_FREE_BYTES`) ends waiting sessions and starts none ahead.

## Amendment, 2026-12-25

- **Asked again while typing.** A new chat's page says its id on every change that leaves text in the composer, at most
  once per 35 s, not on the first key only. A repeat on the same launch gives the waiting session a fresh 60 s (item 4),
  so a message that takes minutes to write still finds it. A started chat's page asks as before: its session waits 15
  minutes.
- **35 s from the tab, 30 s at the server.** With both at 30 s, a signal that travelled faster than the one before it
  arrived early and was dropped, and steady typing spent the person's allowance as fast as it came back.
- **The 60 s limit stays.** A pause of over 60 s after the last signal still ends the session; the next key asks for
  a new one. A model picked while typing goes with the next signal, and gets a session once the old one has ended.
- **What it costs.** A place is held for as long as the message is being written, not 60 s. Four people writing new
  tasks for minutes hold all 4 (`SPARE_MAX`), and a fifth starts fresh; before, their places came free after 60 s.
  Numbers: `app/evals/results/2026-12-25-10wh-typing-keeps-session.md`.

## Rollback

Set `SESSION_PRESTART` to false in `server/speed-switches.ts` and release the Worker. The object stops reading the
signal at once; spares already up end on their 60 s, a started chat's within 15 minutes. To undo D alone, set `KEEP_IDLE_MS` back to 5 minutes in
`app/runner/src/session/keep.ts`.
