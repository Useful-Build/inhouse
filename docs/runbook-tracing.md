# Tracing runbook

How to go from a user report to the trace, what the spans mean, how long traces live, how to turn Langfuse on for a
brand, and what to do when export fails. Plan: [tracing and observability](plans/2026-12-08-tracing/plan.md).
Decision: [0034](decisions/0034-staff-traces-carry-content.md). Other brand operations are in
[runbook-backend.md](runbook-backend.md).

Two places hold traces:

- **Workers Observability** in the brand's own Cloudflare account: every request, turn, egress call, outbox send and
  scheduled task as spans and logs. No chat content. Kept 7 days.
- **Langfuse Cloud (US)**, one project per brand: each turn as one trace with full content (model input and output,
  tool arguments and results), credentials scrubbed. Staff only. Deleted after 90 days.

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
| `task.<name>` | One scheduled `BrandAgent` task (for example `task.langfuse-retention`, `task.outbox-sweep`) |
| `connect.<step>` | One step of connecting a tool (sign-in start, callback, token exchange). Carries our refusal code and the vendor's error code |

Common attributes: `inhouse.request_id`, `inhouse.turn_id`, `inhouse.chat_id`, `inhouse.route`, `inhouse.outcome`.
Never a credential: if you see one, treat it as a leak (rotate the key per [runbook-backend.md](runbook-backend.md),
then fix the scrubber).

## Retention

| Store | How long | How |
|---|---|---|
| Workers Logs and Traces | 7 days | Cloudflare's own window, in the brand's account |
| Langfuse traces | 90 days | The `langfuse-retention` task in each brand's `BrandAgent` deletes them |
| Langfuse access window | 30 days on Hobby, 90 on Core | The plan only hides older data (UI and the Observations API v2 read window); it deletes nothing, which is why the task exists |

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
  ships to a brand.

Log lines to look for (Workers Observability, filter on `event`):

- `langfuse_retention_done` with `deleted` (0 when nothing was old enough; no call was made then).
- `langfuse_retention_failed` with `step` (`read`, `delete` or `run`) and `reason` (`status:<code>` or an error class
  such as `TimeoutError`). No key or response body is ever logged. `status:429` logs as a warning, everything else as
  an error.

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
3. The ops repo sets the product Worker secret `TRACE_EXPORT_KEY` to `base64(public:secret)` for that brand, through
   its own workflow (or a T3 secret card running `wrangler secret put`, which deploys a version).
4. Check the brand's agreement names Langfuse (ClickHouse, Inc.) as a subprocessor, data stored in the US. A brand that
   refuses runs with the secret unset (export off).
5. Verify: send one chat message. Within a minute, the brand's Langfuse project shows one trace for that turn. The next
   day, the Worker logs one `langfuse_retention_done`.

To turn it off: delete the secret (`wrangler secret delete TRACE_EXPORT_KEY` through the ops repo). Export and the delete
task both stop. Traces already in Langfuse stay until deleted by hand or by turning the secret back on.

To rotate: create the new key, set the secret, check one new trace lands, then delete the old key in Langfuse.

## When export fails or Langfuse is down

- Turns are never slowed or failed by export. Spans are sent fire-and-forget (`waitUntil`, 5 s timeout), never retried
  in a loop. A turn's outcome and the in-product trace (route 33) don't depend on Langfuse.
- What you lose is the Langfuse copy of those turns. Workers Observability still has every span for 7 days.
- Check [Langfuse status](https://status.langfuse.com) first. Then filter Workers logs for the exporter's failure
  event (its name is to be confirmed when the exporter lands): a burst of `status:401` or `status:403` means a bad or revoked key (rotate it); `status:413` means a request
  over Langfuse's size limit (a bug in the cut, file it in `docs/backlog.md`); `TimeoutError` or `5xx` means Langfuse is
  slow or down (wait).
- Turns that ran while Langfuse was down aren't backfilled.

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
- `Tool timeouts`: `egress.hub` spans with a timeout outcome, grouped by connector, with duration (the
  `inhouse.outcome` value for a timeout is pending: set the filter once the spans land).
- `Failed writes`: `outbox.send` spans with an error outcome.
- `Export failures`: log events from the exporter's failure event (name pending, as above), count per hour (alert when over 10% of turns).
- `Langfuse retention`: events `langfuse_retention_done` and `langfuse_retention_failed`, last 7 days (one a day is
  healthy).

Export failures never reach Langfuse, so Langfuse can't alert on them: check the `Export failures` query in the weekly
look, or use a Cloudflare notification on it where the account offers one.
