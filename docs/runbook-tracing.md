# Tracing runbook

How to go from a user report to the trace, what the spans mean, how long traces live, how to turn Langfuse on for a
brand, and what to do when export fails. Plan: [tracing and observability](history/2026-12-08-tracing/plan.md).
Decision: [0034](decisions/0034-staff-traces-carry-content.md). Other brand operations are in
[runbook-backend.md](runbook-backend.md).

Two places hold traces:

- **Workers Observability** in the brand's own Cloudflare account: every request, turn, egress call, outbox send and
  scheduled task as spans and logs. No chat content. Kept 7 days.
- **Langfuse Cloud (US)**, one project per brand: each turn as one trace with full content (the person's message, the
  answer, and each model call's input and output, which carry the tool arguments and results), credentials scrubbed.
  Staff only. Deleted after 90 days. One exception: a task that read a customer's details from Shopify (a name, an
  email) sends its traces with their shape, timing and cost and no content. Every content field reads
  `[left out: this task read customer details]` or is absent, from the lookup's own call onwards, and the lookup's
  arguments and result are never kept at all. Which tasks those are is in `customer_data_reads`.

Ground rules: no Langfuse key, Cloudflare token or trace content goes in chat, an issue, a log line or this repo. Keys
go through a T3 secret card or the ops repo.

## Find a turn's trace

You need one of: the **request id** (the response header on every `/api` call, and on client error reports), the
**turn id**, or the **chat id** (the chat's URL).

**In Workers Observability** (brand account, Workers & Pages, the product Worker, Observability):

1. Open Traces (or Events for logs) and set the time range around the report.
2. Filter on one attribute: `inhouse.request_id`, `inhouse.turn_id` or `inhouse.chat_id`. Exact match.
3. Open the `api.request` root span. Its children show where the time went and which step failed
   (`inhouse.outcome`, `http.response.status_code`).
4. For errors, also check Issues: an exception carries its request id.

**In Langfuse** (`https://us.cloud.langfuse.com`, the brand's project):

- **By turn id:** the trace id is derived from the turn id (`traceIdOf` in `app/server/trace/langfuse.ts`: SHA-256 of
  the turn id, first 32 hex characters). Compute it locally, `printf '%s' '<turnId>' | shasum -a 256 | cut -c1-32`, and
  open `Traces` with that id, or search it.
- **By chat id:** open `Sessions` and filter on the chat id. Every turn of the chat replays in order.
- **By person:** `Users` is keyed by member id (display name alongside).
- **By request id:** find the turn id first in Workers Observability (step 2 above), then use the turn id.

A trace older than 90 days is gone on purpose (see Retention). A Workers span older than 7 days is gone too; then the
turn's own rows in the product (route 33, the run's trace) are what's left.

## What each span means

Span names are dotted lower case. Attributes use the `inhouse.` prefix, plus OTel names where one exists.

| Span | What it covers |
|---|---|
| `api.request` | One `/api` request in the Worker, from Access check to response. Root of everything that request does |
| `turn.start` | `BrandAgent` admitting a turn: queue, pause and budget checks, then handing it to the runner |
| `egress.model` | One model call through the egress (AI Gateway to Anthropic). Carries `gen_ai.request.model`; in Langfuse it's a generation with tokens and cost |
| `egress.hub` | One read tool call to the connector hub. Outcome, connector, tool name and duration. A failed tool shows as ERROR with the tool's own error text in Langfuse |
| `egress.action` | One write request from the agent that becomes an outbox action (an approval may follow) |
| `outbox.send` | The approved write actually sent to the vendor. A failed write here followed by a `finished` turn is the #1108 pattern |
| `outbox.send.detached` | The rest of a send whose hub call was still out after 5 s (`outbox.send` ends there with `in_flight`): the answer, its stored result and the log. Carries the action id and the same outcome as `outbox.send`, so a `needs_check` after a hung write shows as ERROR here |
| `task.<name>` | One scheduled `BrandAgent` task (for example `task.langfuse-retention`, `task.outbox-sweep`) |
| `connect.<step>` | One step of connecting a tool (sign-in start, callback, token exchange). Carries our refusal code and the vendor's error code |
| `usage.reserve` | The turn's start hold on the usage ledger. `inhouse.reserved_micro` is the amount; a refused hold is outcome `refused` (`cap_reached`, `job_budget`) |
| `model.gate` | The gate's admission of one model call in the BrandAgent: `inhouse.wait_ms`, `inhouse.worst_micro`, and the answer as outcome (`granted`, `busy`, a refusal, or `count`: held on its byte bound it didn't fit, so the egress counts it and asks again). With `ADMIT_ONE_CALL`, `inhouse.bound` is `bytes` or `counted`, and a grant's `inhouse.unheld` is true when it rode (granted as its extend went to the ledger); a ride the ledger refused logs `model_ride_refused` and is cut. A logged `egress_model_over_bound` (`held_input`, `real_input`) is a call that read more input than its worst case held; it is still priced from its usage. A logged `egress_model_refused` (`call`: `count` or `message`, `status`, `account`) is the model service refusing one; `account: true` means our credit, billing or spend limit (a 401 means our key), so every task fails until that's fixed. A count's 408, 409 or 429 is logged too, then sent again, except at a spend limit. A body that isn't the API's own adds its `shape`, `keys`, `error_keys` and `errors` (each item's `code` and `keys`), never any text |
| `usage.extend`, `usage.close`, `usage.settle` | The ledger's later steps for a turn: a model call's extra hold, its close, and the turn's settle. `inhouse.ledger_hold_micro` is the amount, `inhouse.call_id` the model call |
| `mcp.call` | In the hub's own Worker: one call to a connected tool's server. Carries `inhouse.request_id`, `inhouse.mode` (read or write) and the hub's failure class as `inhouse.outcome` |

**In Langfuse**, one trace per turn (trace id from the turn id, session = chat id, user = member id, the display name
in the trace's metadata as `member_name`). Its observations:

| Observation | What it covers |
|---|---|
| `turn` (agent) | The root. Input is the person's message, output the final answer (or the structured output). Attributes: the turn, run, chat and request ids, `inhouse.outcome` (`done`, `interrupted`, `stopped` or `failed`; `cancelled` when the turn has no outcome but a cancel reason), `inhouse.failure` or `inhouse.cancel_why`, model, prompt version, job and source, queue wait, and the ledger: `inhouse.reserved_micro`, `inhouse.settled_micro`, `inhouse.ledger` (`settled` or `released`). Only `failed` is ERROR: a person's stop is not a failure |
| `<model>` (generation) | One model call, sent by the egress when the call closes: the request (system, messages, tools), the answer (text, thinking, tool calls), tokens with cache read and write, and the cost the ledger booked. ERROR when cut, refused or failed (`inhouse.close`); `inhouse.call_id` matches `usage.extend`. Time to first token is the answer's first byte. An input over 1 MB loses its oldest messages, whole, behind a `{ "cut": "<n> earlier messages left out" }` marker, so the messages the call answered stay |
| `<tool name>` (tool) | One tool call from `turn_trace`: `inhouse.outcome` `ok`, `error`, `denied` or `unknown` (no result yet, such as a deferred call). It starts when the Worker got the call and ends that plus its real length (`inhouse.t.ms`, from the call to its result in the SDK's stream), with `inhouse.t.audit_ms` its audit's wait (with `AUDIT_BACKGROUND`, a call that can't propose a write waits only for the root to take its record, which goes to the Worker in the background, unless 8 records already wait unstored; the container log's `audit_lost` marks a record still refused after two more tries, which ends the turn); a call the runner didn't time (a v9 runner, no result) stays a moment. Input is the call's arguments as JSON text, output its result's text, or for a failure the tool's error text; each is scrubbed of credentials and cut at 2 KiB, and one turn keeps at most 256 KiB of arguments and results (`[cut]` marks a cut field; the generations around the call hold the whole content). A subagent's calls nest under its `Agent` call. A deferred call's outcome lands in the parked turn's trace when the resume turn settles; the resume's root names it in `inhouse.resumes_turn_id` |
| `approval` | An outbox action that waited for a person (verdict `ask` or `exact`), from proposed to its final state. `inhouse.decision` is its state, `inhouse.wait_ms` the wait, `inhouse.error_code` a failed send's code; ERROR when it failed or needs a check. An answer, lapse or send result that lands after the turn's trace went out re-sends this span (same id, so Langfuse updates it in place) |
| `hook.deny`, `hook.defer` | A permission hook that stopped or parked a tool call (allows aren't sent) |

The turn's trace is sent once its money is settled, never before. A turn whose start hold never landed (`cap_reached`,
`job_budget`) is never sent: it has no `usage_turns` row, so the delete task could never find it. Neither is a turn whose
settle the ledger dropped (`ledger_call_dropped`: no `usage_turns` row, as after a D1 restore); its generations were
already sent at each call's close, which is why a restore needs the cleanup under Retention. The root also carries the
turn's timing record as `inhouse.t.*` (below).

Common attributes: `inhouse.request_id`, `inhouse.turn_id`, `inhouse.chat_id`, `inhouse.route`, `inhouse.outcome`.
Never a credential: if you see one, treat it as a leak (rotate the key per [runbook-backend.md](runbook-backend.md),
then fix the scrubber).

## A turn's timing

Where a turn's time went, as numbers and fixed codes only (no text, names or ids), under `inhouse.t.` keys. Nothing new is stored: the
times ride on the spans above and on the turn's `turn.finished` chat event.

| Where | Attributes |
|---|---|
| `turn.live` | Each start step's ms: `inhouse.t.files_ms`, `model_check_ms`, `prompt_ms`, `facts_ms`, `actions_ms`, `reserve_ms`, `skills_ms`, `mint_ms`, `place_ms` (every placement of the start, summed) and `place_queue_ms` (the wait between them, when the first one was queued: no runner free, or a container start that failed). `place_queue_ms` runs from one placement's end to the next one's start, so it holds the retry's own skills read and mint. Every runner that was asked and didn't take the turn logs `place_try` (`answer`, `ms`, `cold`), queued or not, and the turn's record lists each placement (`placements`). A step the start skipped (no attachments, a fixed prompt) has none. The six reads (`files` to `actions`, and `skills`) run side by side (`START_PARALLEL`), so their sum can pass `inhouse.start_ms`; the slowest of them is what the start waited for. With them side by side, the reserve starts once the files and model checks pass (and the facts give the zone), beside the prompt build. `inhouse.start_ms` is the whole claim-to-live time, gaps included |
| `runner.boot` | A cold start's split: `inhouse.t.start_ms` (until the container was started) and `inhouse.t.protocol_ms` (until its server answered `/protocol`). Absent when the container was already up |
| `runner.keep_warm` | The kept-warm runner's alarm and app open (`RUNNER_KEEP_WARM`, [runbook-backend.md](runbook-backend.md)): `inhouse.outcome` is `running` (its limit re-armed, or the container ended when no turn can use it), `starting` (it started the container, so a `runner.boot` span is its child) or `draining` (a drain is on: nothing done) |
| `runner.boot_marks` | A v10 container's own start, from `GET /boot` (asked once per new container, never waited on): `inhouse.t.ca_wait_ms` (the entrypoint's certificate wait), `node_start_ms`, `listen_ms`. A miss logs `boot_marks_failed` |
| `egress.model` | The call's checks before the send: `inhouse.t.token_ms`, `settings_ms`, `count_ms`, `room_ms`, `admit_ms`, `confirm_ms`, and `inhouse.t.asked_max_tokens` (what the CLI asked for, before any clamp). With `ADMIT_ONE_CALL` every check is one BrandAgent call (`admitModel`): its time is `admit_ms` (two calls' when the request was counted), `count_ms` is the upstream count when one ran, and the rest are 0. `inhouse.bound` says what the worst case was held on: `bytes` (the loose byte bound, no count) or `counted` |
| `egress.hub` | `inhouse.t.member_ms` (the acting member read), `list_ms` (the hub's list), `call_ms` (the hub's call); a step that didn't run has none, and neither does a read the turn cache answered (`HUB_TURN_CACHE`: the acting member and a tool's listing, read once per turn for 5 minutes at most; the acting member is read ahead, in the background, by the turn's first call that is no tool call, so a first tool call with `member_ms` found that read not landed, on another isolate, or failed, logged `egress_acting_ahead_failed`; a connect's list, which answers every `tools/list` of its turn and person in the same isolate, the CLI's and then the root's baseline, `inhouse.connect_hit` true). A connect's own span says what the list it read weighs and whether it was kept (`inhouse.connect_bytes`, `inhouse.connect_kept`): one over the per-read cap is not kept, and every list of its turn then reads the hub (`connect_hit` false) |
| Langfuse `turn` | Whether a session was ready for the turn, on every turn: `inhouse.t.ready` (`kept`, `ahead` or `cold`), and why not: `inhouse.t.cold_why`, `inhouse.t.prestart`, `inhouse.t.launch_differs`, `inhouse.t.tools_removed` (codes, below). The record's totals: `inhouse.t.turn_ms`, `start_ms`, each start step, `inhouse.t.mark.<mark>` for the runner's marks, the SDK's `ttft_ms`, `time_to_request_ms`, `duration_api_ms`, the tool and model call counts, and `unaccounted_ms`. A turn that ended `session_crashed` says how: `inhouse.t.exit.<field>` when its session process ended without an end event (exit `code` or `signal` number, `exit_ms`, `channel_closed_ms`, `killed_ms` when the root killed it, `last_line_ms`, `lines`, `last_kind` (0 none, 1 ready, 2 query_started, 3 live, 4 event, 5 audit, 6 idle, 7 unreadable), stderr and stdout bytes, the container's free and total memory; the container log's `session_exit` line carries the same), `inhouse.t.mcp_down.<server>` (its status) and `inhouse.t.mcp_down_ms` when the run's tools didn't connect, `inhouse.t.sdk_end.*` for how the SDK ended the query (`result` kind, `api_status`, `own_limit` when our own gate gave that status (`input_too_long`, `budget_wait`), `num_turns`, the `retries` and `errors` counts and `last_error`, the SDK's error kind), `inhouse.t.store.*` for the run's session store calls (each op's count and `<op>_slowest_ms`, `failed`, `last_failed_status` (0: no answer), the SDK's `mirror_errors` and the `checkpoint` end: `ok`, `failed`, `cut` or `skipped`), and `inhouse.ended_by` when the server ended it itself (`container_exited`, `runner_lost`, `runner_unreachable`, `start_deadline` or `requeues`). A turn with none of these and no container marks was ended before the runner said anything |

**The record on `turn.finished`** (`timing`, `TurnTimingSchema` in `shared/contract/runs.ts`) is what the browser and the
speed bench read. `turn_ms` runs from the turn's claim to its end event on the Worker's clock. `start` holds the start
steps. `container` holds the runner's marks, each in ms since the runner took the run's `POST /runs`: `user`,
`skills_write`, `spawn`, `restore`, `sdk_init`, `mcp_ready`, `first_request`, `first_delta`, `first_text`, `result`,
`save`, `end`. It also holds the SDK's own numbers and each tool call (`at`, `ms`, `audit_ms`). `model_calls` lists each
call's checks. `unaccounted_ms` is `turn_ms` less the start steps and the runner's run from `user` to `end`: the gaps
between steps and the end event's trip back. It is never spread over the parts. It can go a few ms below 0, by how long
the place step and the runner's run overlap.

On a kept turn (`SESSION_KEEP`, the chat's process taken for its next message) there is no `skills_write`, `spawn` is
when the root sent the run message to the waiting process (a few ms after `user`), and `sdk_init` comes after
`mcp_ready`: the tools check runs before the message goes in, and the SDK's init for the turn follows it. Before the
run goes to the process, the root reads each tool server's `tools/list` with the turn's token, side by side (one request
and one token check each; the kept process's first turn read them once its CLI was up, off the way of its start, and
`apps` answered that read from the list the CLI's connect read when it reached the same egress isolate), and
compares each tool's entry with the lists the CLI was last given, and with the tool names the CLI said it held when it
went idle (`runner/src/server/kept-tools.ts`). A list that fails is read once more at once. A list that lost or changed
a tool (or lacks one the CLI holds), or couldn't be read whole twice, ends the kept process and the run starts fresh:
the record's `container.tools_removed` says why (`tool_removed`, `tool_changed`, `list_unread`, `no_baseline`), and the
runner logs `kept_session_ended` with `why: tools_removed` and a `detail` naming the server (`apps: tool_removed`). The
speed bench prints a scenario's `kept` counts (kept, reconnected, went fresh by reason). Otherwise `restore` to `mcp_ready` is the
session's check (`runner/src/session/tool-lists.ts`): it connects again only a server whose list gained a tool, that
the CLI doesn't hold connected, or whose CLI lacks a tool the root read. The CLI connects servers one after another,
each 3 requests in a row through the Worker. `container.reconnects` counts the reconnects that held (0 when nothing
gained); the runner's log line `mcp_reconnected` names each with why (`gained`, `names`, or the CLI's status such as
`failed`), and `mcp_reconnect_failed` one whose reconnect threw. A reconnect that threw fails the turn before its
message (`session_crashed`, "the run's tools didn't connect"); so would a CLI holding a tool the root no longer read,
which the root's check catches first. A turn
whose CLI connected its servers itself (a fresh start) has no `reconnects`.

On a turn that took a spare (`SESSION_PRESTART`, a new chat's process started ahead of its first message) the record's
`container` says `spare: true`, and a turn that didn't has no `spare` at all. There is no `skills_write` (the spare wrote
them), `spawn` is when the root sent the run message to the spare (a few ms after `user`; the spare's own start came
before the run and isn't timed), `sdk_init` is when the spare's warm CLI took the run (its `startup()` was done before),
and `mcp_ready` comes after it: the tool servers connected at the spare's start-up under its prestart token, and only
one whose list changed since (every one, for a spare that got no token) is reconnected under the turn's token first
(`container.reconnects` counts them), and the root reads their lists for the next
turn once the run's CLI is up. A run whose tool stamp is the spare's (the Worker sent it with the spare) reads no list
before its message: the lists read at the spare's start-up are the turn's and the next turn's. `sdk_init` less `restore` is the run's wait for the spare's own CLI start when the run came before it was done
(the spare says it's ready when its process starts, not when its CLI is up). The speed bench prints it per run as
`spare_taken` (1 or 0). A run that came while its chat's spare
was still being set up waited for that setup first: its `spare_wait` mark is when the wait ended (its `user` comes after),
whether it then took the spare or started fresh (the setup failed). The bench prints it as `spare_wait_ms` (0 when the
run didn't wait).

Whether a session was ready for a turn, and why not, is in the record of every turn, returning ones too. The top-level
`ready` says what served it: `kept` (the chat's session from its last turn), `ahead` (one started before the message) or
`cold` (neither; absent when the run never got as far as a process). On a cold one `container.cold_why` is the runner's
reason: how the chat's last waiting process there ended, in the words of its `kept_session_ended` or `spare_session_ended`
line with `_` for spaces (`idle`, `unused`, `displaced`, `memory`, `full`, `pool`, `another_launch`, `dead`, `tools_removed`...),
`not_kept` (the chat's last turn there ended with its session not kept: stopped, failed, or past what a kept one may
carry, or with 5 minutes or less of its 30 left), `setup_failed`, or `none` (that container knows of none for the chat: a new task, or the container restarted).
The Worker asks for it on each run (`COLD_WHY_HEADER`); a run whose Worker didn't ask says nothing.

The top-level `prestart` (only with `SESSION_PRESTART` on) says what became of the chat's last signal since its last turn
(for up to 15 minutes) at the Worker: `none` (no signal reached it), `in_flight` (its checks hadn't finished), or the outcome
(`started`, `rate_limited`, `refused`, `busy`, `model_off`, `unbuildable`, `no_runner`, `not_running`, `protocol`,
`no_route`, `full`, `chat_busy`, `stopping`, `failed`). On the container side, `container.spare_why` is why a first
run took no spare (`none`: none was there, `setup_failed`, `dead`, `off`, `another_launch`, `another_keep`,
`not_first_run`) and `container.launch_differs` names the start fields that differed on `another_launch` (field names
of letters only, the first 16 sorted; `unknown` when none is left; the runner also logs `spare_launch_differs` with the
same fields). A later turn whose chat's kept process was refused for another launch (its `kept_session_ended` says
`another launch`) has `container.launch_differs` with no `spare_why`, and the runner logs `kept_launch_differs`. The
container's first run has `container.boot`: the boot marks
and `up_ms`, the process's uptime. The speed bench on house (`qa/speed-check.mjs`) prints `ready`, the reason and `prestart` for every send. The sandbox
bench's `S2-spare` (one run per 30 s) and `S2-fresh` (back to back) tally
`prestart` and `spare_why` in a `spare` line.

The runner sends its half only to a Worker at protocol v10 (`SPEED_VERSION`), so a turn on a v9 runner has a record
without `container`. A turn that ended without the runner's own end event (a fence, a held stop) has no record.

## Retention

| Store | How long | How |
|---|---|---|
| Workers Logs and Traces | 7 days | Cloudflare's own window, in the brand's account |
| Langfuse traces | 90 days | The `langfuse-retention` task in each brand's `BrandAgent` deletes them |
| Langfuse access window | 30 days on Hobby, 90 on Core | The plan only hides older data (UI and the Observations API v2 read window); it deletes nothing, which is why the task exists |

**What the Workers window holds that our own stores don't.** Cloudflare's automatic spans record each request's and
each outgoing fetch's full address (`url.full`, `url.query`). So for 7 days, the brand's own Workers Traces and Logs
can hold an OAuth callback's one-time `code` and `state` (spent within seconds, and useless without the sign-in's
verifier) and a connected tool's signed media address (a Higgsfield picture's S3 link, valid about 2 hours). Our own
logs, rows, errors and Langfuse hold neither. Only people with access to the brand's Cloudflare account can read them,
and that access already reaches more than these. Cloudflare offers no attribute redaction, span filter or shorter
retention for traces (checked 2026-12-20 against developers.cloudflare.com/workers/observability/traces/), and turning
traces off would lose the spans speed work reads. Revisit when Cloudflare adds redaction (#1203).

**The delete task** (`app/server/trace/retention.ts`):

- Runs once a day, at a minute between 04:30 and 07:30 UTC that is fixed per brand (from its key's public half), so
  brands don't hit the shared deletion budget at the same instant. The very first run is on the brand's first start
  with this task. No `TRACE_EXPORT_KEY`, no work.
- The first run with a key has no cursor yet. It saves one at 90 days back and sends nothing: this task ships with the
  exporter, so every turn older than that at the start predates it and has no trace. From then on a turn is sent
  once it crosses 90 days.
- Never reads from Langfuse: older traces are outside the API read window (30 or 90 days), so a list would come back
  empty. It reads this brand's turns from D1 (`usage_turns`, one row per turn that reached its start hold, kept for the
  deployment's life), takes up to 1,000 whose start is more than 90 days ago and after its cursor, computes each trace
  id (`traceIdOf`), and sends one bulk `DELETE /api/public/traces`. Langfuse deletes a trace's observations and scores
  with it, asynchronously, usually within 15 minutes.
- The cursor (the last deleted turn's start time and id) lives in the task's own row in `BrandAgent` storage and moves
  only when Langfuse accepts the call. A failed or missed day re-sends the same ids next time; a backlog drains at
  1,000 turns a day. Nothing newer than 90 days is ever read, so it's never sent.
- One run has one 8 s deadline for the D1 read and the call together. A failure is one log line and the task still
  answers done. Never a retry loop.
- Langfuse limits trace deletion per organization per day (50 calls on Hobby, 200 on Core), shared by every brand.
  One call per brand per day fits while the org has fewer brands than that.
- The key is project-scoped, so a brand's task can only delete its own project's traces.
- Any non-2xx answer (the OpenAPI spec lists 400, 401, 403, 404 and 405 with no body shape, and says nothing about ids
  Langfuse doesn't hold) leaves the cursor where it is and logs `status:<code>`. If one id made Langfuse answer 4xx,
  the task fails every day on the same ids and deletes nothing; fix the cause before the backlog grows.
- To be checked in the sandbox project before the first brand gets a key, three delete calls, each expected to answer
  2xx: (a) a known id older than the plan's read window (and that it is gone), (b) an id that was never stored, (c) the
  same id twice. The docs say nothing on any of these. If (b) or (c) answers 4xx, the job needs a change before it
  ships to a brand. `app/scripts/sandbox/langfuse-delete-probe.mjs` makes exactly these three calls ((c) sends (a)'s
  id again, twice in one body) and prints one status code per call, nothing else. Run it by hand from `app/`, with the
  sandbox project's key from a T3 secret card file, never typed:
  `LANGFUSE_KEY="$(cat <secret card file>)" node scripts/sandbox/langfuse-delete-probe.mjs --turn <old turn id>`, with a
  sandbox turn older than the plan's read window (the script derives its trace id with `traceIdOf`), or with the
  32-hex trace id itself in place of `--turn <old turn id>`.

**A deleted person** (`app/ops/delete/person.ts`): the run also deletes every trace of theirs, of any age. It reads
their turn ids from `usage_turns` (kept, so the ids are always there), maps each with `traceIdOf`, and sends bulk
deletes of up to 1,000 ids, each under its own 8 s deadline, stopping at the first refusal. The run still finishes;
its `done` entry in the deletion log has `reason: langfuse_pending` and a `langfuse` count of what went. Re-run the
person's deletion (another plan, then run) once the cause is gone (a `429` resets the next day): it sends their ids
again, and a repeated delete is harmless. Each person needs one call per 1,000 turns from the org's shared daily
deletion budget. Log line: `langfuse_person_delete_failed` with `step` and `reason`, never an id, the key or a body.
The job's caller must pass `langfuse: { key: env.TRACE_EXPORT_KEY }`; nothing calls the job in production yet, so
wiring that caller is a gate before any brand key (see the steps below).

**After a D1 restore**: turns made after the backup point are gone from `usage_turns`, so the delete task never finds
their traces. In the brand's Langfuse project, delete the traces between the backup point and the restore by time
range (Traces, filter on timestamp, select all, delete).

Log lines to look for (Workers Observability, filter on `event`):

- `langfuse_retention_done` with `deleted` (0 when nothing was old enough; no call was made then).
- `langfuse_retention_failed` with `step` (`read`, `delete` or `run`) and `reason` (`status:<code>` or an error class
  such as `TimeoutError`). No key or response body is ever logged. `status:429` logs as a warning, everything else as
  an error.

- `egress_tool_list` with `why` and `turnId`: a chat that keeps its tool list in `system` (`TOOL_LIST_CACHE`) sent a model
  call as the CLI wrote it (`no_list`, `shape`, `twice`, `name`), or moved without a cache marker (`no_marker`).
  `no_list` now and then is a chat the CLI compacted. On every call after a CLI bump, the CLI writes the list another way
  and the saving is gone.

`status:429` means the organization's daily deletion budget is spent; it resets on its own and the same ids go
tomorrow. `status:403` on `delete` means the key isn't allowed to delete: Langfuse doesn't document which key preset
may delete, but only Full access is described as all write rights (see the key step below), so check the key's
preset first.

## Turn Langfuse on for a brand

Nothing about a brand's Langfuse project lives in this repo. Steps:

1. In the Langfuse org (US region), create a project named for the brand. Wasim does this; Langfuse projects are free to
   create, but moving the org from Hobby to Core is a paid step and waits for his explicit yes.
2. In the project's settings, create an API key with **Full access**. Langfuse offers narrower presets (Viewer,
   Developer, Application, Scores ingestion; [RBAC](https://langfuse.com/docs/administration/rbac), read 2026-12-08),
   and Application would be enough for the export alone, but none of them is documented to delete traces, and the delete
   task uses the same key. A key's preset can't be changed later. Note the public and secret key only into the secret
   card, never into chat.
3. The ops repo sets the product Worker secret `TRACE_EXPORT_KEY` to `base64(public:secret)` on one line (`base64 -w0`,
   or `base64 | tr -d '\n'` on macOS; a wrapped key fails every send as `network`) for that brand, through
   its own workflow (or a T3 secret card running `wrangler secret put`, which deploys a version).
4. Check person deletion reaches Langfuse: the caller that runs `runPersonDeletion` for this brand passes the key
   (`langfuse: { key: env.TRACE_EXPORT_KEY }`, above). Until it does, a deleted person's traces stay up to 90 days, so
   no brand key goes in.
5. Check the brand's agreement names Langfuse (ClickHouse, Inc.) as a subprocessor, data stored in the US. A brand that
   refuses runs with the secret unset (export off).
6. Verify: send one chat message. Within a minute, the brand's Langfuse project shows one trace for that turn. The next
   day, the Worker logs one `langfuse_retention_done`.

To turn it off: delete the secret (`wrangler secret delete TRACE_EXPORT_KEY` through the ops repo). Export and the delete
task both stop. Traces already in Langfuse stay until deleted by hand or by turning the secret back on.

To rotate: create the new key, set the secret, check one new trace lands, then delete the old key in Langfuse.

## When export fails or Langfuse is down

- Turns are never slowed or failed by export. Spans are sent fire-and-forget (`waitUntil`, 5 s timeout), never retried
  in a loop. A turn's outcome and the in-product trace (route 33) don't depend on Langfuse.
- What you lose is the Langfuse copy of those turns. Workers Observability still has every span for 7 days.
- Check [Langfuse status](https://status.langfuse.com) first. Then filter Workers logs (the product Worker and its
  `BrandAgent`) on `event` = `trace_export_failed`. Each failed request logs one line, and its `status` says why:
  - `401` or `403`: a bad or revoked key. Rotate it.
  - `timeout` (no answer within 5 s), `network`, or a `5xx`: Langfuse is slow or down. Wait.
  - `413` or `too_large`: a request over Langfuse's size limit. A bug in the cut: file an issue labelled `backlog` and `area: tracing`.
  - `rejected`: Langfuse answered 2xx but refused some spans. `invalid`, `build` or `threw`: a bug in building the
    spans (`build` lines also carry `error`, the error's class). File these as issues with the same labels.
- `trace_export_partial` with `part: d1` (a warning, not a failure): the turn was sent without the person's display
  name and its approvals, because the D1 read failed.
- No `TRACE_EXPORT_KEY`: nothing is built or sent, and nothing is logged.
- Turns that ran while Langfuse was down aren't backfilled.
- A `BrandAgent` evicted (a deploy, a crash) between a turn's settle and its send loses that turn's root and tool
  spans for good: the send is held only by `waitUntil`, not stored. The turn's generations (sent by the egress) stay,
  with no root. Rare; not backfilled.

## Dashboards and alerts to set up

Notes only: set these by hand in the Langfuse and Cloudflare dashboards. Nothing in code calls their config APIs.

**Langfuse dashboards** (per brand project; custom dashboards over Observations):

1. Tool step error rate: count of `tool` observations by level ERROR over all, grouped by connector (`egress.hub`).
2. Failed writes: count of `outbox.send` observations at ERROR, and the traces where one sits in a turn that still
   ended `finished` (the #1108 pattern).
3. Model latency: p50 and p95 latency of generations, grouped by model; time to first token.
4. Cost per brand: total cost per day, and cost per trace (turn) p50 and p95. Cost per brand is the project total.
5. Run duration: trace latency p50 and p95.

**Langfuse alerts** (route to Slack or a webhook; Langfuse alerts don't email). The plan caps alerts per organization (2
on Hobby, 20 on Core), so on Hobby set only the first two:

1. Failed write: `outbox.send` at ERROR, count > 0 in 1 hour.
2. Tool step error rate over 5% in 1 hour.
3. Model p95 latency over 60 s in 1 hour.
4. Cost per day over the brand's daily budget (a monthly cap divided by 30).

**Workers Observability queries to save** (per brand account; Observability, Query builder, Save):

- `Turn by id`: traces where `inhouse.turn_id` equals a value.
- `Request by id`: events and traces where `inhouse.request_id` equals a value.
- `Tool timeouts`: there is no separate timeout value. A connected server that doesn't answer in time is
  `inhouse.outcome` = `lost` on the hub's `mcp.call` span (a dropped answer reads the same), and the product's
  `egress.hub` span shows it as `upstream_unavailable`. Save the hub query: `mcp.call` spans where `inhouse.outcome`
  is `lost`, grouped by `inhouse.tool`, with `inhouse.ms`.
- `Failed writes`: `outbox.send` spans with an error outcome.
- `Export failures`: events where `event` is `trace_export_failed`, count per hour grouped by `status` (alert when
  over 10% of turns).
- `Langfuse retention`: events `langfuse_retention_done` and `langfuse_retention_failed`, last 7 days (one a day is
  healthy).

Export failures never reach Langfuse, so Langfuse can't alert on them: check the `Export failures` query in the weekly
look, or use a Cloudflare notification on it where the account offers one.
