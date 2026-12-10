# 0036. A new chat's session process is started ahead of its first message

- Status: accepted, 2026-12-10 (the orchestrator's decision "A plus D" on Wasim's standing yes of 2026-12-10 for the
  Lane 4 list and the ledger; ledger item R1)
- Plan: [Speed, P12](../plans/2026-12-10-speed/plan.md#p12-start-ahead-on-open-and-typing)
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

1. **Only new chats.** The browser makes the chat id when the new-chat page opens (the same `chat-new-…` ids as
   before) and keeps it for the page's first question. It says `prepare { chatId, model }` on the chat socket it
   already holds open: on page open and on the first key typed (a new chat's composer, or Today's, whose question
   starts a chat), at most once a minute from a tab. Only a v2 socket sends it; nothing the person typed goes with it.
   A model picked after it was said isn't said again: the first question then starts fresh, as before.
2. **The Worker's checks (ledger R1).** The object reads the message only from a person's v2 socket. It counts one a
   minute per person and drops the rest unread. It accepts an id with no chat yet, or the caller's own chat with no
   turns, never another person's, a deleted one, or an id another person holds. It then holds the id for that person
   for 60 s (`prestart_chats`, with the session id the spare is started under). While the hold stands another person's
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
   pool ends a spare before any kept process.
5. **When a start may take it.** The chat's first run only (no resume, no `expect`, a message), with an identical launch
   (`launchKey`: every start field but the turn's own, the session id and the protocol version included) and the same
   keep. Anything else ends the spare, releases its user and runs fresh. The turn that took it says so in its timing
   record (`container.spare: true`); its tool servers reconnect under the turn's token before its message goes in.
6. **Switches.** `SESSION_PRESTART` (`server/speed-switches.ts`): off, the object reads, holds and sends nothing for a
   `prepare`. The runner's own `INHOUSE_SESSION_PRESTART` (set from it at each container start): off, `POST /spares` is
   refused and no spare is taken. The route exists only at `SPEED_VERSION`.
7. **P11's idle limit (D).** Raised from 5 to 15 minutes (`KEEP_IDLE_MS`) in the same change, on the same standing yes.
   The cap of 8 and the 20-turn, 30-minute life stay.

## Consequences

- A new chat's first message in a warm container can skip the user, the skills, the spawn and the CLI's start, when it
  comes within 60 s of the signal and on the default model the page opened with.
- One signal a minute per person: new chats opened back to back within a minute mostly start fresh. The bench's S2
  reports the runs that took a spare apart from those that didn't (`S2-spare`, `S2-fresh`, `spare_taken`).
- A spare holds a user and about 190 to 260 MB for at most 60 s; 2 per container at most.
- A chat opened from the list gets no spare (it has turns: the kept process of 0035 covers its next message).
- The demo has no socket and no spare: nothing there changes.

## Rollback

Set `SESSION_PRESTART` to false in `server/speed-switches.ts` and release the Worker. The object stops reading the
signal at once; spares already up end on their 60 s. To undo D alone, set `KEEP_IDLE_MS` back to 5 minutes in
`app/runner/src/session/keep.ts`.
