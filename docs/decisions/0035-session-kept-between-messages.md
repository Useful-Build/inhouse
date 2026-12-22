# 0035. A chat's session process is kept between its messages

- Status: accepted, 2026-12-10 (Wasim's Y5 "session kept alive for 5 minutes", and his standing yes of 2026-12-10 for
  the Lane 4 list and the ledger, D3). Idle limit raised from 5 to 15 minutes the same day, on that standing yes (P12's
  PR, with [0036](0036-session-started-ahead.md)).
- Amended: 2026-12-22, item 1 and the consequences: a container holds 16 waiting sessions, those started ahead
  included, not 8 (`KEEP_MAX`), and the person holding the most places gives up the one that has waited longest, not
  simply the oldest (see [0036's amendment](0036-session-started-ahead.md#amendment-2026-12-22)).
- Plan: [Speed, P11](../history/2026-12-10-speed/plan.md#p11-keep-the-session-alive-between-messages)

## Context

Until now one session process ran one turn. Every message paid for a new process, a new CLI and a new `query()`: on the
S3 baseline the container's `spawn` came at 264 ms and its `first_request` at 2,345 ms, so about 2.1 s of each warm
follow-up went to starting things the last turn had already started.

The Agent SDK's streaming input mode runs one long `query()` fed by a generator, one `result` per message. The runner
can keep the chat's process after a clean turn and hand it the chat's next message.

## Decision

1. **The lifetime.** After a clean turn (a `success` result, no deferred call, no interrupt or stop, the files saved and
   the store checkpointed) the session process says `idle` and waits for its chat's next message, 15 minutes at most (`KEEP_IDLE_MS`; 5 at
   first, raised because a person's next message often comes later than that).
   At most 8 are kept per container, the oldest ended first, and a full session pool ends the oldest rather than refuse
   a new run. One process runs at most 20 turns (`KEEP_MAX_TURNS`) and lives at most 30 minutes from its first turn's
   end (`KEEP_MAX_AGE_MS`); past either the next start is fresh. `/health` `live` doesn't count them. A deploy drain
   (the root's stop) ends them all.
2. **When a start may take it.** Only the same chat's start, on the same session id, with an identical launch (every
   start field but the turn's own: `runId`, `prompt`, `attachments`, `resume`, `expect`, `titleFrom` and `keepSession`;
   a field added later counts as launch) and the same protocol version, whose `expect` equals the checkpoint the process
   reported at its last turn's end, and only while the process is alive (one that spoke, was killed or exited is never
   taken). A requeued turn expects the transcript before it, so it never takes the process. A deferred
   call's resume (no message) and a start with typed links never take one and are never kept. Any other start ends the
   kept process, releases its user, then starts fresh.
3. **Between turns it is in no run.** Its user maps to no token, so the proxy refuses whatever it calls, and the call
   ends it; that holds from the moment it says `idle`, while its turn's audit entries are still flushed. Anything it
   sends on the local channel ends it, and nothing is sent to it (a late audit answer for its last turn goes nowhere).
   Anything its query says after the next run came and before that run's message went in fails the run. Each turn has its own run token, swapped in by the root for
   the process's user, as today.
4. **Each turn is still a turn.** The file restore (and on a later turn, first, the regular files in `inputs/` and
   `outputs/` that the chat doesn't hold go: one the person deleted, one the save refused; amended 2026-12-11: on every
   turn's restore, a fresh process's first too, as a warm container's folder for the chat holds what its last run there
   left), the tool servers' check (below), the files save, the checkpoint, the audit flush before `released` and the per-turn limits (the
   files count, the turn's tool calls, the deadline) all run per turn. The store checkpoint checks and reports only the
   turn's own entries, and with the delta check its base moves to the last part the turn before saw. The SDK resets
   `maxTurns` per message, and reports each result's `usage` and `num_turns` for that message alone, so both stay per
   turn; its `total_cost_usd` is the query's running total.
5. **The SDK's budget on a kept query (a check-weakening, approved under the standing yes of 2026-12-10).**
   - What it did: each process's `query()` got `maxBudgetUsd` = the turn's ceiling, so the SDK itself ended a turn whose
     own estimated cost passed it (`error_max_budget_usd`). It was a second stop, on the runner, behind the ledger.
   - What changes: the SDK counts that budget per `query()` call, across every message of a streaming one (Agent SDK
     agent loop, "Turns and budget", read 2026-12-10, and checked on the pinned CLI 2.1.328: a $5 budget let turn 1 end
     at $2 and cut turn 2 at $6). A kept query starts with `KEEP_BUDGET_TURNS` (5) ceilings, and a process is taken only
     while its spend so far plus one full ceiling fits under that. So on a kept turn the SDK's check is a cap over up to
     5 turns, not a per-turn one. A kept turn is never cut earlier than a fresh one, and a different ceiling is a
     different launch (a fresh process).
   - Why it is safe: what a turn may spend is held by the Worker's ledger, per turn, as before. Every model call goes
     through the egress and is admitted against the turn's own `usage_turns` row and its per-model ceiling
     (`server/usage/ledger.ts`); the runner's `costUsd` is a cross-check, never booked. A kept turn is a new turn there
     like any other. `server/egress/kept-turn-ceiling.test.ts` proves a chat's second turn is refused at its own
     ceiling, with the same allowance a fresh turn gets, while the kept query's SDK budget had over 3 ceilings left.
   - The terminal event's `costUsd` stays the turn's own: a kept turn reports the query's total less the turns before.
6. **The tool servers' check on a later turn (amended 2026-12-10, on the standing yes of that day).** Before the run
   goes to the kept process, the root reads each server's `tools/list` under the new grant, side by side (a list that
   fails is read once more at once), and compares each tool's entry (name, description, schema) with the lists its CLI
   was last given (read once its first turn's CLI was up, then at each kept turn) and with the tool names the CLI said
   it held when it went idle. The pinned CLI keeps every tool entry the earlier turns sent in the model's request,
   even after a reconnect (a tool gone stays listed; a changed description stays the old one), so:
   - a list that lost a tool or changed one, lacks a tool the CLI holds, or can't be read whole, ends the kept process;
     the run starts fresh on the same start (user released, then checked again), so the model sees the list as it is
     and the person sees nothing. The record's `container.tools_removed` says why, and the runner logs
     `kept_session_ended` with `why: tools_removed`;
   - a list that only gained tools keeps the process: the session connects that server again, and the CLI announces
     the new tools to the model;
   - otherwise no server is connected again. One the CLI doesn't hold connected, or that lacks a tool the root read, is
     connected again; one whose reconnect throws fails the turn before its message (as a server that is down), and the
     process is not kept.
7. **Two switches, read per start.** All of it sits behind `SESSION_KEEP` (`server/speed-switches.ts`). The Worker
   says `keepSession: true` on each turn's start while it is on (dropped below `SPEED_VERSION`), and the runner keeps or
   takes a process only when that start says so and its own `INHOUSE_SESSION_KEEP` is on. A start without it ends the
   chat's kept process and runs fresh. Off, every run is as before.

## Consequences

- A follow-up within 15 minutes on the same settings skips the user, skills, spawn, SDK start and tool server start.
- State in the process (the CLI's memory of the turn) lives on between messages of the same chat and person (Y5). The
  chat's history and files already did. So does the shell's folder: a `cd` on one turn holds on the next, where a fresh
  process starts in the work folder (checked on the real CLI). Scratch files outside `inputs/` and `outputs/` also stay
  until the process ends, in the work folder and the user's own home and temp folder (the live CLI's state and the
  sandbox's sockets are there; no other session can read them). Amended 2026-12-11: what the user left where another
  user can reach it (its files in the shared temp folders, its SysV objects) goes at each kept turn's end, before the
  turn's `released`; a wipe that fails ends the process, and its release wipes the user whole.
- A kept process holds its user and about 190 to 260 MB until it is taken or ended. The cap of 8 bounds that per
  container.
- A kept process is ended by a group kill, never a graceful input end: with no token, the CLI's closing appends
  (`last-prompt`, `cost-state`) would be refused anyway. Every turn's conversation is flushed before its `result`, and a
  fresh process resumes such a store (`runner/test/store/kept-differential.test.ts`, on the real CLI).
- The turn's save (result to `save`, about 1.9 s on S3) is not changed here.

## Rollback

Set `SESSION_KEEP` to false in `server/speed-switches.ts` and release the Worker. It takes effect on each chat's next
message: the start no longer says `keepSession`, so the runner ends that chat's kept process and runs fresh, and keeps
nothing after it, in every container, warm ones included. The rest end on their idle limit (15 minutes).
