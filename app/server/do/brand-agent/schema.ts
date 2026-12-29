// The BrandAgent's own tables (p3-design 4.1), created if absent on every start (additive, inside the constructor's
// blockConcurrencyWhile). The scheduler and the run tokens create their own (`due_tasks`, `run_tokens`); the pool its
// `pool_*`. Columns beyond 4.1 and why:
// - `turns.count_tokens_calls`: the CLI's own count_tokens calls (count-tokens.ts, the PR 2 handoff's obligation 3);
// - `turns.claimed_at_ms` (the latest claim: the ambiguous path's 45-minute bound), `requeues`, `pool_queued`,
//   `fence_*`, `grace_until_ms`, `ending_since_ms`, `watch_json`: the recovery rules of
//   1.3 and the fence of 4.6, so nothing that must happen after a reset lives only in memory;
// - `turns.saw_checkpoint`, `mirror_error`, `deferred_json`: 4.5's session rules (a `deferred` counts only with a
//   later checkpoint; a `mirror_error` wins over any checkpoint);
// - `turns.start_json`: the turn's RunStart without its token, so a placement retry mints a fresh token and places the
//   same start (no token in any row); `settled`: the turn's hold was given back (the `call-lease` task);
// - `turns.parts_n`, `steps_n`: the per-turn part and step counters behind the ids `<turnId>.<n>` and `<turnId>.s<n>`;
// - `chat_state.checkpoint_last_uuid_index`: R3's `lastUuidIndex`, passed back in `expect`;
// - `turn_effects`: 4.2.6's awaited side effects (file confirms), one at a time per turn, keyed `(turn_id, seq)`;
// - `turn_trace`: audit and step records for the trace (route 33), never parts; `outcome` ('ok' | 'error') and
//   `error_text` (capped to 2 KiB) are paired onto a `tool_use` step row from its `tool_result` (`NULL` on older rows);
// - `authority`: the object's removed-member set (4.3, 4.10);
// - `live_recent`: the lists the object told in the last 30 seconds, so a socket that opens after a page's first reads hears of them (sockets.ts);
// - `turn_rows`: a final turn's D1 rows, fixed at its end (4.8, projection.ts), so a retry replays the same ones;
// - `chat_deletion`: each chat route 27 deleted or route 28 restored, with a D1 rev the chat had while deleted (the
//   delete's own, or the one the restore read; a newer delete or a restore at least as new replaces it): `submitTurn`
//   refuses a deleted one, so a send that read the chat in D1 before the delete committed can't start a turn in it;
// - PR 2b, the model gate (8.2): `model_calls` and `ledger_queue` as 4.1, plus `model_calls.n` (the turn's arrival
//   order: FIFO without trusting the clock), `money_wait` (sent back to wait for money: decided again only once a
//   sibling closes), `closed_at_ms` (the trace's end of a call); `turns.ledger_hold_micro` (4.1: the ledger's last
//   answer), `start_hold_micro` (the reserve's answer, the floor of every close's hold), `ledger_fails` and
//   `ledger_retry_at_ms` (a ledger call that failed is sent again from the `call-lease` task, never given up);
//   `chat_state.damaged_at_ms` (the `session_damaged` signal counts damage in the last 24 hours); `turns.runner_cost_micro`
//   (the terminal event's `costUsd`, passed to settle as a cross-check only, never booked).
// - PR 5 (the routine seams): `turns.output_format_json` (the run's structured-output format, into `RunStart`),
//   `on_end_json` (the `{ kind, id }` task the turn's final step ensures), `structured_output_json` (the terminal
//   event's value, at most 64 KiB); added to an older table by `ALTER TABLE` below.
// - PR 6 (the P6 seams): `turns.resume_json` (a resume turn's `{ questionId, decision, toolUseId }`, for protocol v3's
//   `RunStart.deferred`); `turns.abandoned` (a deferred turn whose wait was given up before it was final: its end fires
//   `cancelled` with this reason, and no later checkpoint parks it again); `chat_state.waiting_json` now holds
//   `{ questionId, turnId, toolUseId, toolName, input }` (no older shape exists on a deployed object: pre-launch).
// - A9 (the platform stop): `turns.held_json`, an un-asked `failed stopped|session_crashed` that came before anything
//   ran (or a task turn's un-asked `failed stopped` after it ran: jobs/rules.ts `rerunsAfterStop`), held without a
//   `turn.finished` until `released` says whether the turn is placed once more (core.ts `terminal`).
// - P8a S (the Watch switches): `turns.web_search`, `'on'` when the turn may search the web (the brand's
//   `t:websearch`, a brand setting an Admin flips since M1-F, seeded on for new brands in S-42), else NULL (off; every turn stored before it is off).
// - P5 (#337 review): `turns.prompt_version`, the system prompt version the turn's start sent (the current version
//   built, 2 the static fallback; null for a fixed prompt), beside `start_json`; `turns.prompt_apps`,
//   the JSON list of the apps its built line named as connected (null for the fallback or a fixed prompt).
// - Stage 1 M1-B (N3, N4, jobs/): `jobs`, one row per job (the fence: `gen`, `pending_n`, `judged_n`; jobs/types.ts
//   names each column); on `turns`: `job_id` and `job_n` (the job a turn belongs to and its place, 0 for the root),
//   `cut_cause` (`job_cut`, `job_deadline` or `message`: the server's own interrupt, written in the step that asks it),
//   `person_stop` (the turn's task was ended while the turn was there: a person's stop or interrupt, or its job cancelled;
//   called-off.ts), `recovered` (N4: a
//   killed turn whose session stayed resumable at its checkpoint) and `source` (`person` for route 29, `job`,
//   `question` for a resume, `task` for any other in-object submit; NULL on a turn stored before M1-B).
// - `turns.stopped_past`: on an answer's turn, 1 when a person stopped a turn that had the answered call to run, once
//   another had worked on past it and crashed (core-state.ts `holdCall`): the answer is off for that call though its own
//   task goes on. On a turn stored before it, what the rule before it said then: any later turn stopped, any turn past the call.
// - Stage 1 M1-P: `turns.subagent_model`, the API id the `researcher` helper runs on (route 29's
//   `pickSubagentModel`); set, the turn's start carries both helpers and its run grant lets the model through. NULL (a
//   routine's turn, a turn stored before M1-P): no helpers.
// - Stage 2 prompt v9: `turns.web_fetch_on`, `'off'` when an Admin had reading web pages off as the turn was sent,
//   so the prompt's web line says why the turn has no host; NULL (on, or a turn stored before v9) reads as on. Wording
//   only: the reach is `web_fetch_json`, as before. `turns.refused_more`, the files the runner refused past the first 50
//   it names (`file_refused_more`'s count), for the next turn's not-saved line.
// - S-29: `turns.web_fetch_typed_json`, the JSON list of the exact links the turn's person typed in their message that it
//   hasn't read yet (typed-links.ts), set only on a person's own send in list mode; the egress's claim takes a link out
//   as it reads it (core.ts `claimTypedLink`), and the list goes NULL when empty. NULL: none (every turn stored before it).
// - `turns.connections_off_json`: the JSON list of the tools the person switched off for this message, by hub account
//   id (a connection's `mcp:<slug>`, a built-in tool's `shopify:store`), sorted. The run grant carries it, so the hub neither lists nor runs them for the turn. NULL: none.
// - `turns.request_id`: the `/api` request that sent the turn (route 29's `X-Request-Id`), a resume's parked turn's, or
//   the turn's own id when no request sent it. The run grant carries it, so the turn's hub calls and outbox writes name
//   the same request its logs and spans do. NULL: a turn stored before it.
// - `turns.quotes_json`: the price quotes the turn's reads of connected tools answered with (quotes.ts), so the card of a
//   call that carries only a quote's ref can say what it makes and costs. NULL: none (every turn stored before it).
// - `turns.titled`: 0 when the turn's start asked for the chat's short title (`titleFrom`), 1 once a usable one came.
//   A chat's second turn asks again, once, when its first is still 0 (`titleFromOf`). NULL: no title asked, or a turn
//   stored before it (never asked again).
// - `turns.notes_stamp`: a hash of the saved notes the chat's session holds once this turn's checkpoint is in: its own
//   when its message carried them, else the ones the session had. The checkpoint copies it to `chat_state.notes_stamp`,
//   so a turn that ended before the model saw its notes leaves them to be sent again. NULL: the session holds none.
// - `chat_state.tool_list_session`: the session that started with `TOOL_LIST_CACHE` on, whose model calls carry the list
//   of connected tools in `system` for its whole life (egress/tool-list.ts). The id, not a flag: a Worker without this
//   column (a rollback) that starts the chat's next session leaves the old id here, which then matches no session.
// - `chat_state.dropped_calls`: the JSON list of the session's deferred calls whose question was closed unanswered
//   (a long job that ended: Cancel job, a Pause). The store still ends in them, so every later run of the session is told to leave them
//   out of what its CLI loads (`DROP_CALLS_HEADER`): resumed from them, it would run the call again. NULL: none.
// - `turns.audit_stored_json`: the `[hook, tool use id]` of each audit entry whose `tool_calls` row was written, so the
//   turn's end can say how many the runner took and never stored without reading D1. NULL: none.
// - `turns.ledger_reach_micro`: what the turn could hold in all as of the ledger's last word on its room (that room plus
//   the turn's hold then: the reserve's answer, or a `headroom` read), and `ledger_reach_at_ms` when; the gate's quarter
//   rule reads it instead of a read of its own while it's fresh (gate.ts). NULL: not known (a turn stored before it), so
//   the next loose call reads the room.
//   `model_calls.ride`: a loose call granted before its extend was answered (gate.ts): `out` while that extend is out,
//   `held` once it was granted, `refused` once it was refused or failed with storage down (the call was cut). NULL: held
//   before it was granted.

import { TURN_ROWS_TABLE } from './projection.ts'
import { LIVE_RECENT_TABLE } from './sockets.ts'
import { createPrestartTables } from './prestart-hold.ts'

export function createAgentTables(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, owner_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('live', 'ended')), last_seq INTEGER NOT NULL DEFAULT 0,
    started_at_ms INTEGER NOT NULL, ended_at_ms INTEGER)`)
  sql.exec('CREATE INDEX IF NOT EXISTS runs_chat ON runs(chat_id, state)')
  sql.exec(`CREATE TABLE IF NOT EXISTS turns (turn_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, chat_id TEXT NOT NULL,
    owner_id TEXT NOT NULL, ord INTEGER NOT NULL, client_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
    gen INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK (state IN ('queued', 'starting', 'live', 'ending', 'ended', 'cancelled')),
    priority TEXT NOT NULL CHECK (priority IN ('now', 'next', 'later')), text TEXT NOT NULL, quote TEXT,
    attachments_json TEXT NOT NULL, model TEXT NOT NULL, picker_id TEXT NOT NULL, side_model TEXT NOT NULL,
    effort TEXT NOT NULL, max_turns INTEGER NOT NULL, web_fetch_json TEXT, answer_position TEXT NOT NULL,
    runner TEXT, runner_last_seq INTEGER NOT NULL DEFAULT -1, session_id TEXT,
    last_push_ms INTEGER, last_progress_ms INTEGER, starting_deadline_ms INTEGER, placed INTEGER NOT NULL DEFAULT 0,
    pool_queued INTEGER NOT NULL DEFAULT 0, query_ran INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0,
    interrupt_asked INTEGER NOT NULL DEFAULT 0, budget_wait_since_ms INTEGER, requeues INTEGER NOT NULL DEFAULT 0,
    fenced INTEGER NOT NULL DEFAULT 0, grace_until_ms INTEGER, ending_since_ms INTEGER, watch_json TEXT,
    saw_checkpoint INTEGER NOT NULL DEFAULT 0, mirror_error INTEGER NOT NULL DEFAULT 0, deferred_json TEXT,
    start_json TEXT, settled INTEGER NOT NULL DEFAULT 0, ledger_hold_micro INTEGER NOT NULL DEFAULT 0,
    start_hold_micro INTEGER NOT NULL DEFAULT 0, ledger_fails INTEGER NOT NULL DEFAULT 0, ledger_retry_at_ms INTEGER,
    runner_cost_micro INTEGER, parts_n INTEGER NOT NULL DEFAULT 0,
    steps_n INTEGER NOT NULL DEFAULT 0, count_tokens_calls INTEGER NOT NULL DEFAULT 0,
    outcome TEXT, failure TEXT, cancel_why TEXT, output_format_json TEXT, on_end_json TEXT, structured_output_json TEXT,
    resume_json TEXT, abandoned TEXT, held_json TEXT, web_search TEXT, prompt_version INTEGER, prompt_apps TEXT,
    job_id TEXT, job_n INTEGER, cut_cause TEXT, person_stop INTEGER NOT NULL DEFAULT 0, recovered INTEGER NOT NULL DEFAULT 0, stopped_past INTEGER NOT NULL DEFAULT 0, source TEXT,
    subagent_model TEXT, web_fetch_on TEXT, refused_more INTEGER NOT NULL DEFAULT 0, web_fetch_typed_json TEXT, cap_cut INTEGER NOT NULL DEFAULT 0, cheaper_on INTEGER NOT NULL DEFAULT 1, connections_off_json TEXT, request_id TEXT, titled INTEGER, asked_job_id TEXT, quotes_json TEXT, held_prompt INTEGER NOT NULL DEFAULT 0,
    script_reads_json TEXT,
    pos_from INTEGER, pos_to INTEGER, d1_flushed INTEGER NOT NULL DEFAULT 0, ledger_reach_micro INTEGER, ledger_reach_at_ms INTEGER,
    created_at_ms INTEGER NOT NULL, claimed_at_ms INTEGER, started_at_ms INTEGER, ended_at_ms INTEGER,
    UNIQUE (chat_id, client_key))`)
  // PR 5's, PR 6's, A9's, P5's and P8a S's columns on an object whose `turns` predates them (CREATE IF NOT EXISTS leaves an existing table as it is).
  const have = new Set(sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('turns')").toArray().map(r => r.name))
  for (const col of ['output_format_json', 'on_end_json', 'structured_output_json', 'resume_json', 'abandoned', 'held_json', 'web_search']) {
    if (!have.has(col)) sql.exec(`ALTER TABLE turns ADD COLUMN ${col} TEXT`)
  }
  if (!have.has('prompt_version')) sql.exec('ALTER TABLE turns ADD COLUMN prompt_version INTEGER')
  if (!have.has('prompt_apps')) sql.exec('ALTER TABLE turns ADD COLUMN prompt_apps TEXT')
  // Stage 1 M1-B's columns, the same way (a pre-M1 object keeps its rows; each new column reads NULL or 0 on them).
  for (const col of ['job_id', 'cut_cause', 'source']) if (!have.has(col)) sql.exec(`ALTER TABLE turns ADD COLUMN ${col} TEXT`)
  if (!have.has('job_n')) sql.exec('ALTER TABLE turns ADD COLUMN job_n INTEGER')
  for (const col of ['person_stop', 'recovered']) if (!have.has(col)) sql.exec(`ALTER TABLE turns ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`)
  // Stage 1 M1-P's column, the same way (NULL on an older turn: it gets no helpers).
  if (!have.has('subagent_model')) sql.exec('ALTER TABLE turns ADD COLUMN subagent_model TEXT')
  // Prompt v9's column, the same way (NULL on an older turn: read as on).
  if (!have.has('web_fetch_on')) sql.exec('ALTER TABLE turns ADD COLUMN web_fetch_on TEXT')
  // How the turn's scripts' reads went, the same way (NULL on an older turn: none noted).
  if (!have.has('script_reads_json')) sql.exec('ALTER TABLE turns ADD COLUMN script_reads_json TEXT')
  if (!have.has('refused_more')) sql.exec('ALTER TABLE turns ADD COLUMN refused_more INTEGER NOT NULL DEFAULT 0')
  // S-29's column, the same way (NULL on an older turn: no typed link).
  if (!have.has('web_fetch_typed_json')) sql.exec('ALTER TABLE turns ADD COLUMN web_fetch_typed_json TEXT')
  // S-45 round 1's column, the same way (0 on an older turn: no clamped call was cut at the cap).
  if (!have.has('cap_cut')) sql.exec('ALTER TABLE turns ADD COLUMN cap_cut INTEGER NOT NULL DEFAULT 0')
  // Whether the cheapest mode was on when the turn started (1 on an older turn: as before), so a cap failure never names a mode the brand switched off.
  if (!have.has('cheaper_on')) sql.exec('ALTER TABLE turns ADD COLUMN cheaper_on INTEGER NOT NULL DEFAULT 1')
  // The connections switched off for the message, the same way (NULL on an older turn: none).
  if (!have.has('connections_off_json')) sql.exec('ALTER TABLE turns ADD COLUMN connections_off_json TEXT')
  // The request id, the same way (NULL on an older turn).
  if (!have.has('request_id')) sql.exec('ALTER TABLE turns ADD COLUMN request_id TEXT')
  // The title's mark, the same way (NULL on an older turn: never asked again).
  if (!have.has('titled')) sql.exec('ALTER TABLE turns ADD COLUMN titled INTEGER')
  // The turn's price quotes, the same way (NULL on an older turn: none).
  if (!have.has('quotes_json')) sql.exec('ALTER TABLE turns ADD COLUMN quotes_json TEXT')
  // The turn's reach, the same way (NULL on an older turn: its next loose call reads the room).
  if (!have.has('ledger_reach_micro')) sql.exec('ALTER TABLE turns ADD COLUMN ledger_reach_micro INTEGER')
  if (!have.has('ledger_reach_at_ms')) sql.exec('ALTER TABLE turns ADD COLUMN ledger_reach_at_ms INTEGER')
  // The job a resume's asking turn was in, the same way (NULL on an older turn: in no job).
  if (!have.has('asked_job_id')) sql.exec('ALTER TABLE turns ADD COLUMN asked_job_id TEXT')
  // The saved notes' mark, the same way (NULL on an older turn: its chat's next message carries them).
  if (!have.has('notes_stamp')) sql.exec('ALTER TABLE turns ADD COLUMN notes_stamp TEXT')
  // Whether the saved session holds what the turn's start said. An older turn takes its checkpoint mark, so a result
  // it was given isn't told again.
  if (!have.has('held_prompt')) {
    sql.exec('ALTER TABLE turns ADD COLUMN held_prompt INTEGER NOT NULL DEFAULT 0')
    sql.exec('UPDATE turns SET held_prompt = saw_checkpoint')
  }
  sql.exec('CREATE INDEX IF NOT EXISTS turns_run ON turns(run_id, state)')
  sql.exec('CREATE INDEX IF NOT EXISTS turns_state ON turns(state)')
  sql.exec('CREATE INDEX IF NOT EXISTS turns_owner ON turns(owner_id, state)')
  sql.exec('CREATE INDEX IF NOT EXISTS turns_job ON turns(job_id) WHERE job_id IS NOT NULL')
  sql.exec(`CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, owner_id TEXT NOT NULL,
    root_turn_id TEXT NOT NULL, last_turn_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('running', 'waiting', 'ended')),
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'budget', 'cancelled', 'time', 'stuck', 'taken_over')),
    gen INTEGER NOT NULL DEFAULT 0, pending_n INTEGER NOT NULL, judged_n INTEGER NOT NULL DEFAULT 0,
    next_kind TEXT NOT NULL DEFAULT 'carry' CHECK (next_kind IN ('carry', 'cut')), opened INTEGER NOT NULL DEFAULT 0,
    started_at_ms INTEGER NOT NULL, deadline_ms INTEGER NOT NULL, infra_retries INTEGER NOT NULL DEFAULT 0,
    idle_steps INTEGER NOT NULL DEFAULT 0, progress_json TEXT, ended_at_ms INTEGER, cost_micro INTEGER,
    result_sent INTEGER NOT NULL DEFAULT 0, end_cause TEXT CHECK (end_cause IN ('month_cap')), CHECK ((state = 'ended') = (outcome IS NOT NULL)))`)
  // When a waiting job began to wait on a person (null while it runs): the 8-hour clock doesn't count that time.
  const jobCols = new Set(sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('jobs')").toArray().map(r => r.name))
  if (!jobCols.has('waiting_since_ms')) sql.exec('ALTER TABLE jobs ADD COLUMN waiting_since_ms INTEGER')
  // Turns in a row that ended on text without the done line (jobs/rules.ts `MAX_UNFINISHED`).
  if (!jobCols.has('text_ends')) sql.exec('ALTER TABLE jobs ADD COLUMN text_ends INTEGER NOT NULL DEFAULT 0')
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_live ON jobs(chat_id) WHERE state != 'ended'")
  sql.exec('CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner_id, state)')
  sql.exec(`CREATE TABLE IF NOT EXISTS events (run_id TEXT NOT NULL, seq INTEGER NOT NULL, turn_id TEXT,
    at_ms INTEGER NOT NULL, json TEXT NOT NULL, drawn TEXT, undrawable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (run_id, seq))`)
  // What the chat draws of the strings an agent wrote in the event, made once when it is stored
  // (shared/typed-links-drawn.ts `drawEvent`); `undrawable` 1 when a string couldn't be drawn. `drawn` NULL is an event
  // stored before the column, or in a step whose draw budget an earlier event had used up: the first send that types a
  // link draws it then, and keeps it.
  const eventCols = new Set(sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('events')").toArray().map(r => r.name))
  if (!eventCols.has('drawn')) sql.exec('ALTER TABLE events ADD COLUMN drawn TEXT')
  if (!eventCols.has('undrawable')) sql.exec('ALTER TABLE events ADD COLUMN undrawable INTEGER NOT NULL DEFAULT 0')
  sql.exec(`CREATE TABLE IF NOT EXISTS chat_state (chat_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, live_run_id TEXT,
    session_id TEXT, provider TEXT,
    session TEXT NOT NULL DEFAULT 'none' CHECK (session IN ('none', 'resumable', 'waiting', 'damaged')),
    checkpoint_main_entries INTEGER, checkpoint_last_uuid TEXT, checkpoint_last_uuid_index INTEGER, waiting_json TEXT,
    next_pos INTEGER NOT NULL DEFAULT 0, last_at_ms INTEGER NOT NULL, last_input_tokens INTEGER, damaged_at_ms INTEGER)`)
  if (!sql.exec("SELECT name FROM pragma_table_info('chat_state')").toArray().some(r => r.name === 'notes_stamp')) {
    sql.exec('ALTER TABLE chat_state ADD COLUMN notes_stamp TEXT')
  }
  if (!sql.exec("SELECT name FROM pragma_table_info('chat_state')").toArray().some(r => r.name === 'tool_list_session')) {
    sql.exec('ALTER TABLE chat_state ADD COLUMN tool_list_session TEXT')
  }
  if (!sql.exec("SELECT name FROM pragma_table_info('chat_state')").toArray().some(r => r.name === 'dropped_calls')) {
    sql.exec('ALTER TABLE chat_state ADD COLUMN dropped_calls TEXT')
  }
  if (!have.has('audit_stored_json')) sql.exec('ALTER TABLE turns ADD COLUMN audit_stored_json TEXT')
  // Whether a Stop holds for an answered call. An older answer takes it from its chat's turns as they are, so a Stop from
  // before the column holds on.
  if (!have.has('stopped_past')) {
    sql.exec('ALTER TABLE turns ADD COLUMN stopped_past INTEGER NOT NULL DEFAULT 0')
    sql.exec(`UPDATE turns SET stopped_past = 1 WHERE resume_json IS NOT NULL
      AND EXISTS (SELECT 1 FROM turns s WHERE s.chat_id = turns.chat_id AND s.person_stop = 1 AND s.claimed_at_ms IS NOT NULL AND s.rowid > turns.rowid)
      AND EXISTS (SELECT 1 FROM turns p JOIN chat_state c ON c.chat_id = p.chat_id AND c.session_id = p.session_id
        WHERE p.chat_id = turns.chat_id AND p.query_ran = 1 AND p.parts_n + p.steps_n > 0
          AND json_extract(p.start_json, '$.expect.mainEntries') = c.checkpoint_main_entries)`)
  }
  sql.exec('CREATE TABLE IF NOT EXISTS flags (key TEXT PRIMARY KEY, value)')
  sql.exec(`CREATE TABLE IF NOT EXISTS turn_effects (turn_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
    json TEXT NOT NULL, PRIMARY KEY (turn_id, seq))`)
  sql.exec(`CREATE TABLE IF NOT EXISTS turn_trace (turn_id TEXT NOT NULL, n INTEGER NOT NULL, at_ms INTEGER NOT NULL,
    json TEXT NOT NULL, outcome TEXT, error_text TEXT, PRIMARY KEY (turn_id, n))`)
  const traceCols = new Set(sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('turn_trace')").toArray().map(r => r.name))
  if (!traceCols.has('outcome')) sql.exec('ALTER TABLE turn_trace ADD COLUMN outcome TEXT')
  if (!traceCols.has('error_text')) sql.exec('ALTER TABLE turn_trace ADD COLUMN error_text TEXT')
  sql.exec(`CREATE TABLE IF NOT EXISTS authority (kind TEXT NOT NULL CHECK (kind IN ('member')), id TEXT NOT NULL,
    at_ms INTEGER NOT NULL, PRIMARY KEY (kind, id))`)
  // One door (plan 5.3): the support grant is gone. An object made before keeps its old CHECK (it allows 'grant' too) and
  // may hold ended-grant rows and `grant-expiry` tasks; both go here, once each start (idempotent). A task of a kind the
  // registry no longer knows would be quarantined and turn the runs signal red. `due_tasks` is the scheduler's table
  // (absent on a new object until the scheduler makes it). PR 11 deletes these lines.
  sql.exec("DELETE FROM authority WHERE kind = 'grant'")
  if (sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'due_tasks'").toArray().length > 0) {
    sql.exec("DELETE FROM due_tasks WHERE kind = 'grant-expiry'")
  }
  sql.exec(`CREATE TABLE IF NOT EXISTS model_calls (turn_id TEXT NOT NULL, call_id TEXT NOT NULL, n INTEGER NOT NULL,
    model TEXT NOT NULL, input_tokens INTEGER NOT NULL, max_tokens INTEGER NOT NULL, modifiers_json TEXT NOT NULL,
    worst_micro INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'deciding', 'granted', 'inflight', 'done', 'cut', 'freed')),
    money_wait INTEGER NOT NULL DEFAULT 0, arrived_at_ms INTEGER NOT NULL, admitted_at_ms INTEGER, granted_at_ms INTEGER,
    lease_until_ms INTEGER, closed_at_ms INTEGER, close_sent INTEGER NOT NULL DEFAULT 0,
    close_answered INTEGER NOT NULL DEFAULT 0, usage_json TEXT, micro INTEGER, loose INTEGER NOT NULL DEFAULT 0,
    ride TEXT CHECK (ride IN ('out', 'held', 'refused')), tool INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (turn_id, call_id), UNIQUE (turn_id, n))`)
  // A call admitted on its loose byte bound (`ADMIT_ONE_CALL`), added the same way (0 on an older row: a counted call).
  if (!sql.exec("SELECT name FROM pragma_table_info('model_calls')").toArray().some(r => r.name === 'loose')) {
    sql.exec('ALTER TABLE model_calls ADD COLUMN loose INTEGER NOT NULL DEFAULT 0')
  }
  // A call granted beside its extend (gate.ts), the same way (NULL on an older row: held before it was granted).
  if (!sql.exec("SELECT name FROM pragma_table_info('model_calls')").toArray().some(r => r.name === 'ride')) {
    sql.exec("ALTER TABLE model_calls ADD COLUMN ride TEXT CHECK (ride IN ('out', 'held', 'refused'))")
  }
  // A tool's own paid call, whose refusal doesn't end the turn (gate.ts), the same way (0 on an older row: a model call). On
  // the row, since a call being decided outlives a reset.
  if (!sql.exec("SELECT name FROM pragma_table_info('model_calls')").toArray().some(r => r.name === 'tool')) {
    sql.exec('ALTER TABLE model_calls ADD COLUMN tool INTEGER NOT NULL DEFAULT 0')
  }
  sql.exec('CREATE INDEX IF NOT EXISTS model_calls_state ON model_calls(state)')
  sql.exec(`CREATE TABLE IF NOT EXISTS ledger_queue (turn_id TEXT NOT NULL, n INTEGER NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('extend', 'close', 'settle')), call_id TEXT, args_json TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'answered')), answer_json TEXT, PRIMARY KEY (turn_id, n))`)
  sql.exec("CREATE INDEX IF NOT EXISTS ledger_queue_open ON ledger_queue(state) WHERE state != 'answered'")
  sql.exec(TURN_ROWS_TABLE)
  sql.exec(LIVE_RECENT_TABLE)
  sql.exec(`CREATE TABLE IF NOT EXISTS chat_deletion (chat_id TEXT PRIMARY KEY, deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    rev INTEGER NOT NULL, at_ms INTEGER NOT NULL)`)
  createPrestartTables(sql)
}
