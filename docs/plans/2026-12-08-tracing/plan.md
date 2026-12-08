# Plan: tracing and observability

Plan, 2026-12-08. All decisions taken by Wasim the same day (section 9). Due diligence only: no product
code, no sign-ups, no spend.
Read against `main` at `96b91f4ee`. Paths are under `app/` unless they start with `docs/`. Hosts are named only when
they are a vendor's public endpoint. Every vendor fact below was read on **2026-12-08** from the vendor's own docs or
pricing page (sources in section 10), through Exa on Executor.

## 1. Goal

See what happens in Inhouse without digging through the backend: each request, each agent run (model calls, tool and
MCP calls, approvals, errors, time and cost), background jobs and the browser's errors, in a dashboard. Find a bug from
its trace, then fix it with a test.

Two rules shape everything below:

1. **Each brand runs in its own Cloudflare account** (one Worker, one D1, one R2, one hub per brand). The account is
   already a hard tenant boundary.
2. **Wasim is each brand's in-house developer.** He runs, connects, fixes and improves the agent, and sees what an
   agency working closely with the brand would see. Decision 0032 already allows this: "staff reach chat contents only
   from the backend, under the data agreement". The trace store is staff backend tooling, so **traces carry full
   content** (prompts, responses, tool arguments and results), the same as a standard agent trace (section 2.1). What
   stays out: credentials and secrets (always), and brand users (Members and Admins don't get the trace store, since
   0032 says they never read another person's run).

## 2. Recommendation

**Two layers, no new npm dependency, and no change to the runner container.**

1. **Backbone: Cloudflare Workers Observability, inside each brand's own account.** Turn on Workers traces (they
   cover fetch, D1, R2, Durable Object and RPC calls automatically), add custom spans at the hook points in
   section 5, and carry one request id end to end. Data never leaves the brand's account. It costs about $0 at our
   volume. Exceptions are grouped automatically (the "Issues" dataset). Who sees it: only staff with access to the
   brand's Cloudflare account.
2. **Agent-run view: Langfuse Cloud, US region (decided), one project per brand, full content.** The Worker already
   sees every model call with its full request and response (`server/egress/model.ts`), every hub and write call
   with arguments and answer (`egress/hub.ts`, `egress/actions.ts`) and every SDK message, including built-in tool
   results (`core-ingest.ts`). It sends each span to Langfuse as OTLP over HTTP with `fetch` when the span ends, after
   a secret scrubber. The trace id is derived from the turn id, so spans sent from different places join into one
   trace. Langfuse gives the agent dashboard: each turn as a tree, each chat as a session replay, cost per turn,
   failed tools, slow calls, across all brands in one org.

### 2.1 Do we get standard agent tracing? Yes

The standard is the OpenTelemetry GenAI semantic conventions: one `invoke_agent` span per run, a `chat` span per model
call and an `execute_tool` span per tool call. Metadata is always recorded; prompts, system prompts, tool schemas, tool
arguments and tool results are recorded when content capture is on. That is what LangSmith, Langfuse, Phoenix,
Copilot and the Claude Agent SDK's own telemetry show. This plan captures all of it:

| Standard trace element | We get it | From where |
|---|---|---|
| Agent run span (turn), its outcome, total time and cost | Yes | `core-start.ts:114` to `:211` |
| Each model call: model, input, output and cache tokens, cost, first-byte and total time, finish reason, retries | Yes | `egress/model.ts:45` (exact, at the API boundary) and `model_calls` |
| Each model call's full input (system prompt, messages, tool schemas) and output (text, thinking, tool calls) | Yes | The request body and the streamed response at `egress/model.ts` |
| Each tool call: name, arguments, result, error flag, time | Yes for MCP and write tools (the Worker runs them); yes for built-in tools (Bash, Read, WebFetch) from the SDK stream, with timing from message arrival | `egress/hub.ts:249`, `egress/actions.ts:370`, `core-ingest.ts:102` |
| Subagents nested under the tool that spawned them | Yes | `parent_tool_use_id` in the SDK stream |
| Approvals and human waits | Yes, better than standard (who decided, the wait, the outcome) | `outbox/store.ts:152`, `egress/actions.ts:513` |
| Sessions (all turns of one chat) and users | Yes: session = chat id, user = member id | `chat-ids.ts`, `members.ts` |
| Errors with full message and stack | Yes | Every span records its exception |
| Prompt version | Yes, as metadata | `SYSTEM_PROMPT_VERSION` (`server/prompt/system.ts`) |
| Hook and permission-wait timing inside the CLI | Not in phases 1 to 4 | Phase 5 (SDK telemetry) if ever needed |

Langfuse also builds the agent graph, a chat-style message view (it shows each repeated message once) and lets us
score a trace or add it to a dataset. A failing trace becomes an eval case, which is how traces improve the agent.

Two limits: Langfuse Cloud takes at most 5 MB per request, and one model call's input can be large (the whole
conversation is resent each call). The exporter sends one span per request and cuts any single attribute at 1 MB with
a marker. The full transcript stays in R2 in the brand's account, so nothing is lost.

**Why this and not the others:**

- Cloudflare's own layer is free, already on, tenant-isolated by account, and needs no vendor or DPA. But it has no
  agent view (no generations, tokens or tool trees), and it can't take OTLP in, only export out.
- Langfuse is the best agent view that fits us. It is OpenTelemetry-native (OTLP over HTTP), MIT open source
  (self-hostable later with no lock-in), with a US region (AWS us-west-2, Oregon) for our US clients, SOC 2 Type II,
  ISO 27001, a DPA and project-scoped keys.
  It needs no LangChain and has a Claude Agent SDK integration. It's owned by ClickHouse, Inc. now, which lowers
  vendor risk.
- We build spans in the Worker instead of turning on the Claude Agent SDK's own OpenTelemetry. The SDK's traces are
  still beta (names "may change"), and it drops data silently on export errors and on a killed process. The
  container has no internet, so it would need a new egress route and an auth key the agent's Bash could read. The
  Worker already holds the exact content, timing and usage of every model and tool call, and it is the one trusted
  place to scrub secrets. The SDK telemetry stays an option for later (section 7, phase 5).
- LangSmith works without LangChain via OTLP, but it charges per seat and per trace, with self-hosting only on
  Enterprise. Braintrust is eval-first ($249 Pro). Arize AX's free and Pro tiers (25k and 50k spans) are far below
  our volume. Helicone is a proxy in the model path and was just acquired ("details to come"). Sentry, Honeycomb and
  Grafana are strong general tracing tools but show agent runs weaker than Langfuse and duplicate what Cloudflare
  gives us free. Details are in section 3.

## 3. Comparison

"Fit" means fit with Workers and Durable Objects, Anthropic direct through AI Gateway, the Claude Agent SDK in a
container, and no LangChain.

| Tool | Fit | OpenTelemetry | Agent view | Price at our scale (sec. 4) | Free tier / self-host | Residency, DPA, SOC 2 | Redaction | Retention | Lock-in |
|---|---|---|---|---|---|---|---|---|---|
| **Workers Observability** (logs, traces, Issues) | Native. Auto spans for fetch, D1, R2, DO, RPC, alarms. Custom spans via `tracing` from `cloudflare:workers` | Exports OTLP traces and logs to destinations; can't receive OTLP | Weak: no gen_ai view | ~$0 per brand account | Free: 0.5 GB/day. Paid: 50 GB ingest + 10 GB-month included, then $0.25/GB and $0.10/GB-month. Not self-hostable (it's in our own account) | Data stays in the brand's account; follows the Customer Metadata Boundary when set; Cloudflare DPA already covers us | Ours, in code (we choose what we log) | 7 days (30, 90, 365 "planned") | Low: OTLP export |
| **AI Gateway logs** | Already in the model path (`egress/gateway.ts:31`), payload logging off | Logs land in Workers Logs for accounts made after 2026-09-24 | Per call: model, tokens, cost, status, duration | $0 (in the shared allowance) | Same as above | Same as above | `cf-aig-collect-log-payload: false` already set | 7 days (Workers Logs) | Low |
| **Claude Agent SDK / Claude Code OTel** | Built into the CLI the runner spawns; no install | Native OTLP: traces (beta), metrics, log events | Good: `interaction`, `llm_request`, `tool`, `tool.blocked_on_user`, `tool.execution`, hooks, subagents | $0 itself; cost is the backend | n/a | n/a | Strong defaults: prompts, tool input and tool content off unless `OTEL_LOG_*` set | n/a | None |
| **Langfuse** (recommended) | Good. OTLP/HTTP ingest; no SDK needed from a Worker | Native OTLP (HTTP protobuf or JSON, not gRPC); `gen_ai.*` spans become generations | Best fit: sessions (chats), generations, tool trees, cost, users | Core ~$34 now, ~$150 at 10x | Hobby free (50k units, 30-day access, 2 users). Self-host free (MIT) but needs Postgres, ClickHouse, Redis, S3: ~9 CPU / 22 GiB minimum; retention policies and server-side masking are Enterprise-only when self-hosted | EU (Ireland), US, JP, HIPAA regions; DPA; SOC 2 Type II, ISO 27001, ISO 27701 | Client-side masking (we do it in the Worker); server-side masking Enterprise-only | Cloud: access window 30 days (Hobby), 90 (Core), 3 years (Pro). Deletion policies (min 3 days) only on Pro and up | Low: OTLP in, MIT code, export API |
| **LangSmith** | Works via OTLP; has an Anthropic and Claude Agent SDK integration | OTLP ingest | Good | Plus $39/seat + traces past 10k/mo (rate not on the pricing page, calculator only) | Developer: 5k traces/mo, 1 seat. Self-host and hybrid: Enterprise only | US or EU cloud; DPA and SOC 2 not checked | ABAC can hide PII from users (Enterprise) | Base 14 days, extended 180 days (priced higher) | Medium: proprietary server |
| **Braintrust** | OTLP and SDKs; strongest at evals | Yes | Good, eval-centric | Starter $0 (1 GB, 14 days) now; Pro $249 at 10x | Self-host data plane: BYOC or existing self-hosted, Enterprise | DPA published; SOC 2 not checked (trust center); BYOC keeps data in our cloud | Ours, client-side | 14 days (Starter), 30 (Pro, +$0.50/GB-month) | Medium |
| **Arize Phoenix / AX** | OTLP via OpenInference; has a Claude Agent SDK instrumentation (Node, so not for the Worker) | Native | Good | AX Pro $50 covers only 50k spans; we need ~160k+ | Phoenix self-host free, no feature gates, SQLite or Postgres; on DigitalOcean or AWS credits (Cloudflare has no managed Postgres or persistent container disk) | AX: SOC 2 Type II, GDPR, US, EU or CA region. Phoenix: our own infra | Ours | Phoenix: policies by days or count (default forever). AX: 15 or 30 days | Low (Phoenix, open source) |
| **Helicone** | Proxy in front of Anthropic; would sit beside AI Gateway | Partial | Request-level | Pro $79/mo + usage | Free 1 GB; open source | SOC 2 and HIPAA on Team ($799) | Proxy sees every payload | 1 month (free) | Medium. Just acquired, "details to come": avoid |
| **Sentry** | Cloudflare SDK instruments Workers, DOs, D1, R2, Queues; Anthropic SDK integration (Node), not the CLI | Accepts OTLP | Medium (Agents dashboard, gen_ai spans from the Anthropic SDK only) | Team $29: 5M spans, 50k errors, 5 GB logs included; 10x ~$60 | Developer free (1 user) | US (Iowa) or EU (Frankfurt), fixed at org creation; SOC 2, ISO 27001, HIPAA | PII management, data scrubbing | Plan-based | Medium. Adds an npm dependency in the Worker |
| **Honeycomb** | Listed Workers OTLP destination | Native | Medium (Agent Timeline) | Free: 20M events/mo covers us; Pro from $150 | Free forever plan | US or EU; SOC 2 Type II, GDPR, HIPAA, DPA | Ours, or in an OTel Collector | Not checked | Low (OTLP) |
| **Grafana Cloud** (Tempo) | Listed Workers OTLP destination | Native | Weak for agents | Free: 50 GB traces/mo, 14 days | Free tier; self-host Tempo (heavy) | EU and SOC 2 not checked | Ours | 14 days free, 30 days Pro | Low (OTLP) |

Notes:

- Cells marked "not checked" weren't confirmed in an official doc in this pass. Check them before choosing that tool.
- Workers tracing is in open beta. Its span and attribute names may change, and spans with no I/O can show 0 ms
  (the runtime doesn't advance time without I/O).

## 4. Costs

**Volume assumptions** (no real numbers were read for this plan; checked against Langfuse's usage page after the first month, D7):

| | Now | 10x |
|---|---|---|
| Brand deployments | 3 | 10 to 30 |
| Agent turns per month (all brands) | 9,000 (300/day) | 90,000 |
| API requests per brand per day | 10,000 | 100,000 |
| Langfuse units per turn (1 trace + ~6 model calls + ~8 tools + ~3 approvals and hub steps) | ~18 | ~18 |

**Monthly cost:**

| Option | Now | 10x | Notes |
|---|---|---|---|
| Workers Observability (per brand account, Workers Paid) | $0 | ~$0 to $3 | ~4 GB/month per account now (traces + logs), ~40 GB at 10x, inside 50 GB ingest and ~43 GB of storage allowance |
| AI Gateway logs | $0 | $0 | Same shared allowance |
| **Langfuse Cloud Core** ($29 + $8 per 100k units past 100k) | **~$34** (162k units) | **~$150** (1.6M units) | Recommended start. "Lower with volume" at scale |
| Langfuse Cloud Pro ($199 + same units) | ~$204 | ~$320 | Only if we need automatic deletion (section 6.4) |
| Langfuse self-hosted (OSS) on AWS credits | ~$250 to $400 in credits | ~$400 to $700 in credits | Estimate from the minimum specs, not a quote. Plus our ops time. No retention policies without an Enterprise key |
| Phoenix self-hosted on DigitalOcean credits | ~$40 in credits | ~$80 to $150 in credits | Estimate (one droplet + managed Postgres). We run it, patch it and back it up |
| LangSmith Plus (2 seats) | ~$78 | $78 + ~80k traces at the unpublished rate | |
| Sentry Team | $29 | ~$60 | Overlaps with Workers Observability |
| Honeycomb Free | $0 | $0 (to 20M events) | Weak agent view |

**Recommended spend: $0 for phases 1 and 2 (Cloudflare, plus Langfuse Hobby on the sandbox only), then about $34 a
month (Core) once brand projects go live, about $150 at 10x.** That needs Wasim's yes (section 9).

## 5. Hook points (audit of `main`)

**Topology.** One product Worker per brand (`server/index.ts`), one `BrandAgent` Durable Object per brand (turns, runs,
events, model gate, scheduler alarm, sockets), `Runner` DOs `runner-0..N` each owning a Cloudflare Container running
the Claude Agent SDK 0.3.328, and a hub Worker reached only by service binding. The container has no internet: all its
traffic comes back into the Worker through `Egress`, `WebEgress` and `DenyEgress` (`server/do/runner/runner.ts:349`).
There are no cron triggers, queues or `scheduled()` handlers; every job is a `BrandAgent` alarm task.

**What exists today:**

- Every `wrangler*.jsonc` has only `observability: { enabled: true }` (logs, no traces): product `:106`, test `:86`,
  eval `:118`, hub `:23`, hub test `:19`, demo `wrangler.jsonc:15`.
- Structured `console.*({ event, ... })` logs with `safeError` (error name only). The hub has an allowlisted
  logger (`hub/index/log.ts:63`). The runner writes JSON to stdout (`runner/src/main.ts:14`).
- **An in-product trace already exists:** `shared/contract/trace.ts`, built from DO tables `turn_trace` and
  `model_calls` (`server/do/brand-agent/runs-read.ts:108`), served as route 33 (`server/api/runs.ts:200`) to the
  run's owner only.
- **Browser error reporting already exists:** `src/state/report-error.ts:48` (window errors and unhandled
  rejections), `ErrorBoundary.tsx:18`, posted to route 21 `/api/client-error` (`worker/client-error.ts:112`, logged
  at `:123`).
- Health signals: `server/ops/signals/index.ts:14` (runs, pool, usage, routines, data, egress, outbox).
- `@eval-trace` is a build-only alias (`vite.config.ts:246`): the eval build stores tool inputs in `turn_trace` for 7
  days. Product builds get `off.ts`.

**Hook points.** Each gets a span (S) or an attribute on the enclosing span (A).

| Area | Where | What to record |
|---|---|---|
| Request root | `server/index.ts:62` (request id minted) | S `http.request`: route id, status, principal role, request id. Return the id as a response header |
| Auth | `server/auth/authenticate.ts:104`, refusals logged at `:53` | A refusal reason (`auth_refused` code), never the token |
| Route and access | `server/api.ts:43` (Origin `:57`, route `:63`, matrix `:65`, gate `:72`, handler `:77`) | S per handler: route number, matrix row, outcome |
| Turn submit | `server/api/runs.ts:151`, then `do/brand-agent/index.ts:299`, `core-start.ts:36` | Pass request id into `SubmitTurn` (`ports.ts:216` lacks it) |
| Run lifecycle | `core-start.ts:114` (run id), `:121` (turn id), `:211` `run.finished`, `:245` start steps, `:433` place, `:535` go live | S `turn` (root of the Langfuse trace): outcome, cost, queue wait, start steps |
| Runner placement | `server/do/runner/pool.ts:138`, `runner.ts:172` admit (15 s), `:330` boot, `:398` exit | S `runner.admit`, `runner.boot`; A container exit reason |
| Ingest | `core-ingest.ts:102`, `:211` `mapSdk`, `:233` `turn_trace`, `:289` terminal | Pair `tool_use` with `tool_result` and its `is_error` (today dropped, see 5.1) |
| Stop and watchdog | `core-state.ts:339` fence, `core.ts:262` interrupt, `:283` stop, `:50` watchdog | A why a turn ended |
| Model call | `server/egress/model.ts:45` (admit `:140`, send `:288`, release `:261`, timeouts `:283`, `:361`, no usage `:332`) | S `gen_ai.chat`: model, input, output and cache tokens, cost, first-byte and total time, status |
| AI Gateway link | `server/egress/gateway.ts:31` | Add `cf-aig-metadata` with the turn id so gateway logs join the trace |
| Model gate and ledger | `do/brand-agent/gate.ts:132`, `:195`; `usage/ledger.ts:137`, `:237` | A gate wait, reserve and settle amounts |
| Hub read call | `server/egress/hub.ts:249` (log `:253`), `:411` `callTool`, `:413` isError | S `tool.call`: connector, tool name, outcome code, ms. Pass the turn's request id in `CallerScope` (today a fresh UUID, `:87`) |
| Hub side | `hub/index/index.ts:101`, `:121` `hub_call`; `hub/connectors/mcp/sdk.ts:446`, `:478`, `:517` | S `mcp.call`: timeout class, `tool_error` vs transport error |
| Write tools | `server/egress/actions.ts:370`, `:427`, `:436` admit, `:513` wait (120 s, `asks.ts:48`) | S `tool.write`: mode, approval wait, outcome |
| Approvals | `server/outbox/store.ts:152` decide, `permissions/decide.ts:84`, `server/api/actions.ts:103` answer | S `approval`: who decided (role only), wait time, decision |
| Outbox | `server/outbox/dispatch.ts:134`, `:215` (hub 90 s), `:233` `outbox_send`; `hub/outbox-entry/entry.ts:52`; sweep `outbox/sweep.ts:42` | S `outbox.send`: attempt, outcome, `needs_check` |
| Sign-in | `server/api/connect.ts:106` (`failConnect` `:123`, empty catch `:138`); `hub/oauth/flow.ts:423`, `:641`, `:648`, `:876`; `hub/signin/signin.ts:387`, `:410` | S `connect`: step, refusal code (`hub/connections/refusal.ts:16`), vendor error code only |
| Inhouse MCP server | `server/mcp/server/index.ts:138`, `:157` `mcp_tool_failed` | S per tool, outcome |
| Socket | `server/api/socket.ts:28`; `sockets.ts:157` open, `:211` attach, `:273` push, `:312` `runStarted`; `index.ts:206` empty `webSocketError` | A attach, resume seq, close code; log socket errors |
| Scheduler | `index.ts:127` alarm, `scheduler.ts:314`, `:278` per task, `:144` quarantine; `tasks/index.ts:35`; routines `routines/tick.ts:65`, `:311` | S `task.<name>`: outcome, attempts, quarantine |
| Client | `src/agent/http/transport.ts:143` (fetch), `src/agent/http/stream/socket.ts:59` (reconnect), `src/state/store-helpers.ts:22` (`logFailure` is `console.warn` only) | Send the request id header on reports; report `logFailure`s and socket attach failures to route 21 |
| Runner (optional, phase 5) | `runner/src/session/core.ts:502` `query()`, hooks `runner/src/guards/options.ts:305`, audit hook `guards/audit.ts:122` | SDK OTel through a new egress route only if Worker-side spans prove too coarse |

**IDs that tie traces together.** There is no brand or team id: the deployment is the brand, so the Langfuse
project is the brand. Chat (`shared/contract/chat-ids.ts:7`), run `r_` (`:14`), turn `t_` (`:17`), message (`:20`),
member (`members.ts:10`), action (`actions.ts:12`), routine (`audit.ts:93`), job (`jobs.ts:8`). Langfuse mapping:
trace = turn, session = chat, user = member id. Gaps: the request id stops at the
Worker (not in `submitTurn`, the socket or the response). The egress mints a new id per hub call. The proxy's header
allowlist (`runner/src/proxy/server.ts:30`) would drop a `traceparent`. Phase 1 fixes the first two; the third only
matters for phase 5.

### 5.1 Gaps the audit found (fix in phase 1 or 2)

1. **Tool results are never recorded.** `mapSdkMessage` keeps only assistant `tool_use` blocks
   (`server/do/brand-agent/map-events.ts:21`); a `tool_result` with `is_error` is dropped. The trace (and the UI)
   can't tell a failed tool from one that worked. This is the root of the #1108 class.
2. Errors swallowed or logged without detail: `server/api/connect.ts:138` (empty catch), `egress/hub.ts:412`
   (`binding_failed` only), `hub/index/index.ts:72` and `outbox-entry/entry.ts:55` (`hub_internal`, no request id),
   `do/brand-agent/index.ts:206` (empty `webSocketError`), `core-start.ts:237`, `:492`, `:501` (`void` promises),
   `src/state/store-helpers.ts:22` (never reported).
3. `mcp_call` is defined in the hub log allowlist (`hub/index/log.ts:15`) but never emitted.
4. Timeouts that end in an unclear state: outbox `needs_check` (`hub-call.ts:65`), audit hook 12 s blocks the tool,
   runner admit 15 s becomes `ambiguous`.

## 6. Privacy, secrets and isolation

### 6.1 What a trace holds

Traces hold full content for staff debugging. The rule is simple: **business content in, credentials out.**

| Kind | In the trace (Langfuse, staff only) | Never anywhere |
|---|---|---|
| IDs | chat, run, turn, action, routine and member ids; member display name as Langfuse user name (D8, decided) | |
| Model calls | model, tokens, cost, timing, full input and output (cut at 1 MB per attribute) | the API key, the AI Gateway token, the run token |
| Tools | name, connector, arguments, result, error text, timing | OAuth access and refresh tokens, API keys, store logins, cookies |
| Sign-in | every step, our refusal code, the vendor's `error` and `error_description` | authorization `code`, `state`, PKCE verifier, client secrets |
| Requests | route, status, role, path | `Authorization` and `Cf-Access-Jwt-Assertion` headers, cookies |
| Files | name, type, size, R2 key | file bytes (a link to the in-app file instead) |

### 6.2 Secret scrubbing

1. **At the source:** the exporter never reads the headers or fields that hold credentials. It builds spans from
   typed fields, plus the request and response bodies, which hold no credentials (`gatewayRequest` already strips
   `x-api-key` and `authorization`, `egress/gateway.ts:31`).
2. **Scrubber as a backstop** on every string: bearer tokens, JWTs, `sk-ant-` and other vendor key prefixes, Shopify
   (`shpat_`, `shpss_`) and Slack (`xox*`) tokens, OAuth `code`, `state` and `code_verifier` parameters, private
   keys, and the brand's own secret values (the exporter knows the Worker secrets and replaces any exact match).
   Each hit becomes `[secret:<kind>]`.
3. **Proven by a property test** (fast-check): random content with embedded secrets of every kind goes in; no secret
   comes out, and content without secrets comes out unchanged (the scrubber must not eat normal text).
4. **Workers auto spans** (fetch, D1) stay in the brand's account. Phase 1 checks they don't record a credential (a
   fetch URL with a token in its query, for example) and turns that span kind off if one does.
5. **The OAuth callback's URL in auto spans.** Workers' automatic request span records `url.full`, so the OAuth
   callback's one-time `code` and `state` (`GET /api/connect/callback?state=...&code=...`) may land in Workers traces,
   in the brand's own account, as they already land in Workers Logs invocation lines today. We can't redact a runtime
   attribute from code. The code is single-use and already redeemed by the time the span is stored, and traces keep 7
   days. Phase 1 acceptance check 5 confirms what the sandbox records; revisit if Cloudflare adds URL redaction
   (`docs/backlog.md`).

### 6.3 Tenant isolation

- **In the brand's account:** the Cloudflare account is the boundary.
- **Langfuse:** one project per brand, plus one for the sandbox. Keys are project-scoped. Each brand's Worker holds
  only its own project's key (a Worker secret, set by the ops repo), so one brand's deployment can't write to or read
  another's project. The key never enters the runner container, so the agent's Bash can't read it.
- **Staff views:** Langfuse RBAC on Core is org-wide. That's fine while staff is Wasim (and people he trusts with
  every brand). Per-project roles need the $300 Teams add-on on Pro; revisit when staff grows.

### 6.4 Who can see traces, and for how long

- **Staff only:** Wasim and named staff, with SSO or 2FA on the Langfuse org. Brand Members and Admins don't get
  Langfuse; in the product, each person keeps seeing only their own run trace (route 33).
- **Retention:** Workers Logs and Traces 7 days. Langfuse: Core keeps a 90-day access window but deletes nothing.
  With content in traces we should delete, so a small `BrandAgent` task calls Langfuse's delete API for traces
  older than 90 days (D6, decided). Pro ($199) does this natively. Confirmed 2026-12-08: the Observations API v2 read
  window is 30 days on Hobby and 90 on Core, so the task can't list old traces. It computes their ids instead
  (`traceIdOf` over this brand's `usage_turns` rows older than 90 days, a cursor in its task payload) and sends one bulk
  `DELETE /api/public/traces` (up to 1,000 ids) a day per brand, at a per-brand minute. Deletion is async (about 15
  minutes) and limited per organization (50 calls a day on Hobby, 200 on Core). Project keys are project-scoped; the
  key needs Full access (the only preset described as all write rights), a Lane 4 item. Runbook:
  [runbook-tracing.md](../../runbook-tracing.md).
- **Data agreement:** each brand agreement names Langfuse (ClickHouse, Inc.) as a subprocessor, data stored in the
  US (D4, decided). That's what makes this "under the data agreement" in 0032's words.
- **A short decision record** (Lane 4, rules) states that staff trace content is backend access under the data
  agreement, so no future review reads it as a 0032 breach.

### 6.5 Lanes (`REVIEW.md` section 3)

| Change | Lane |
|---|---|
| `observability.traces` in `wrangler*.jsonc` | 4 (trust boundary) |
| The Langfuse key per brand and its secret name | 4 (secrets) |
| The decision record on staff trace content | 4 (rules) |
| The exporter's egress host (Langfuse US) and the exporter module | Gate ledger item; Lane 3 for `server/egress/`, `server/do/brand-agent/`, `server/outbox/` edits |
| Request id through `submitTurn`, `CallerScope`, response header | 3 (`brand-agent`, `routes.ts` if touched) |
| `tool_result` pairing in `map-events.ts` and `turn_trace` | 3 |
| The scrubber and its property tests | 3 (new `*.property.test.ts`) |
| Client reporting changes | 2 |
| Runner OTel (phase 5) | 4 (`runner/src/proxy/`, `guards/`) |
| Spending money (Core plan) | Wasim's yes |

**Gate ledger for this plan:** (1) egress host `us.cloud.langfuse.com` from the product Worker; (2) Worker secret
`TRACE_EXPORT_KEY` (name to confirm); (3) no new `/api` route, no migration and no write operation. The existing route
21 takes the new client report kinds without a new row.

## 7. Phases

Each phase lands as small PRs through the merge queue. Proof runs in CI and on the sandbox deploy (`VERIFY.md`).

**Size.** A medium milestone, about 8 PRs, built on `fleet/tracing` (or this branch) and proven on the sandbox
before anything reaches `main`:

| PR | Phase | Lane | Main risk |
|---|---|---|---|
| 1. Request id end to end + swallowed errors logged | 1 | 3 | touches `brand-agent` RPC types |
| 2. Workers traces on + custom spans | 1 | 4 (`wrangler*.jsonc`) | auto spans leaking a credential |
| 3. `tool_result` pairing in `turn_trace` and the in-product trace | 2 | 3 | the #1108 fix lands here |
| 4. Scrubber + property tests | 2 | 3 | false positives eating text |
| 5. Exporter + Langfuse US egress host + secret, sandbox only | 2 | 4 (secret, ledger host) | never slowing a turn |
| 6. Decision record: staff trace content | 2 | 4 (rules) | none |
| 7. Dashboards, alerts, delete job, runbook | 3 | 3 | Langfuse alert and delete APIs |
| 8. Browser breadcrumbs | 4 | 2 | report volume |

Roughly 3 to 5 working days of agent build time plus CI and reviews. Phases 1 and 2 (the first traces in Langfuse
from the sandbox) are about 2 to 3 of those days. Wasim's OK is needed once, in one batch, for PRs 2, 5 and 6.

### Phase 1: Cloudflare backbone (in-account, $0)

1. `observability.traces.enabled` and `logs` on in the product and hub configs (test, eval and demo match), with
   `head_sampling_rate: 1` to start.
2. One request id from `server/index.ts:62` through `submitTurn`, the socket, `CallerScope` (replacing the fresh
   UUID at `egress/hub.ts:87`) and the outbox, returned as a response header.
3. Custom spans (`tracing.enterSpan`) at the section 5 hook points for the Worker, `BrandAgent`, egress, outbox,
   scheduler and hub.
4. `cf-aig-metadata` with the turn id on model calls.
5. The swallowed errors in 5.1 item 2 logged with their request id; `mcp_call` emitted.

Acceptance:

1. On the sandbox, one chat turn shows in Workers Observability from `/api` through `BrandAgent`, egress model calls
   and a hub tool call. The `/api` request and the `BrandAgent` work are one trace. Egress spans (`egress.model`,
   `egress.hub`, `egress.action`) start their own traces, since the container starts those calls through its outbound
   intercept, and join the turn by `inhouse.request_id` and `inhouse.turn_id`: filter on the turn id across traces.
2. A forced hub timeout shows a span with the timeout class and duration, findable by filtering on the turn id.
3. A forced exception appears under Issues with its request id.
4. The response carries the request id header, and `/api/client-error` reports carry it.
5. A grep test over exported span attributes on the sandbox finds no JWT, bearer token, OAuth code or API key
   (auto-instrumented spans checked).
6. Product build size and bundle guards unchanged; no new npm dependency.

### Phase 2: tool outcomes and the full agent trace

1. `map-events.ts` pairs `tool_use` with `tool_result` and keeps `is_error` and the error text in `turn_trace`. The
   in-product trace (route 33) shows a failed step as failed.
2. The scrubber with its property tests (fast-check).
3. An exporter: each span is posted to Langfuse (OTLP JSON over HTTP, `x-langfuse-ingestion-version: 4`) when it
   ends, with `waitUntil` and a 5 s timeout. The trace id comes from the turn id, so the model route, the hub route,
   the outbox and `BrandAgent` all join one trace without passing context. Session = chat id, user = member id, on
   every span. A failed export is logged and counted, never retried in a loop and never blocks a turn.
4. Content: model input and output from `egress/model.ts` (the response stream is read through a tee, capped at
   1 MB), tool arguments and results from the hub and actions routes, built-in tool results from the SDK stream.
5. Off by default; on per brand by setting the secret. Sandbox first, on Langfuse Hobby.

Acceptance:

1. A turn where a tool answers `isError: true` shows that step as failed in the in-product trace and as an ERROR span
   in Langfuse, with the tool's own error text.
2. A Langfuse trace for one sandbox turn shows the agent graph: the turn, each model call with its full input and
   output and tokens and cost matching `model_calls` to the cent, each tool call with arguments and result, a
   subagent nested under its tool, and an approval with its wait.
3. The chat's turns replay as one Langfuse session.
4. The scrubber property test passes; a sandbox turn that reads a connected tool shows no token, key or OAuth value in
   its Langfuse trace (checked with a search for the sandbox secrets' values).
5. Turning Langfuse off (or pointing it at a dead host) changes no turn outcome or latency (an E2E on the sandbox).
6. A turn with a 3 MB tool result exports without a 413 (the cut marker is visible).
7. The sandbox project's keys can't read or write a brand project (checked once by hand, noted in the PR).

### Phase 3: dashboards and alerts

1. Langfuse dashboards: failed tool rate by connector, timeouts by class, run duration p50 and p95, cost per turn,
   turns ending `finished` after a failed write.
2. Alerts to Wasim's email or Slack for: a failed write followed by a finished turn, a timeout rate over 5% in an
   hour, an export failure rate over 10%.
3. A short runbook section in `docs/runbook-backend.md`: from a user report to the trace (request id or chat id) to
   the logs in the brand's account.

Acceptance:

1. Replaying the #1108 scenario on the sandbox raises the "failed write, finished turn" alert within 15 minutes.
2. The runbook walk-through finds a seeded bug from its request id in under 5 minutes.

### Phase 4: browser side

1. Client reports (route 21) carry the request id, build id, route and the last 10 breadcrumbs (route changes,
   socket attach and detach, `run.started` seen, store refetches). No content.
2. `store-helpers.ts` `logFailure` and socket attach failures reported, rate-limited.

Acceptance:

1. A run started on the server for an open chat that the client never attaches to (the #769 class) shows as a
   "run.started, no attach in 10 s" report.
2. Report volume stays under 1 per minute per open tab in a soak.

### Phase 5 (optional): SDK telemetry from the runner

Only if Worker-side spans miss something we need (permission-wait time inside the CLI, built-in tool timing,
subagent nesting). It means `CLAUDE_CODE_ENABLE_TELEMETRY` and the beta tracing flag in the runner env, with all
`OTEL_LOG_*` content gates unset, and an `/otel/` egress route where the Worker authenticates, applies the same
allowlist and forwards. Lane 4.

## 8. Would this week's bugs have been caught?

| Bug | Caught? | How, and the limit |
|---|---|---|
| #1108 tool failed, agent said "Done" | **Yes, after phase 2** | A failed tool span followed by a `finished` turn is a query and an alert. It wouldn't have caught it today: `map-events.ts:21` drops `tool_result`, so the outcome isn't recorded anywhere. Tracing doesn't judge the agent's wording; it flags the pattern, and the trace shows the tool's error and the agent's reply side by side |
| #1109 tool timeouts | **Yes, phase 1** | Durations cluster at 45 s, 20 s and 15 s ceilings; `needs_check` counts per connector. The clearest win |
| #1101 sign-in refused, vendor error dropped | **Mostly, phase 1** | The `connect` span carries our refusal code and the vendor's `error` code, so "refused, reason X" counts would show. The root cause (we threw the vendor detail away) still needs code reading |
| #1102 address refusals | **Mostly, phase 1** | Refusal codes by reason (query on address, redirect) show which rules fire for real users. Whether a rule is right is a product call |
| #769 and the routines page needing a refresh | **Partly, phase 4** | Server traces show the run started; only client breadcrumbs show the open chat never attached. Stale client state with no error is hard to see from traces. E2E tests are the real guard |
| Bundle size | **No** | Build-time. The CI bundle guards are the right tool |
| Slides pre-flight bypasses | **No** | A logic gap, not a runtime error. Tests and review catch it. A trace would show only "deck made" |
| Flaky tests | **No** | Production tracing doesn't see CI. Playwright traces and CI artifacts are the tool |

**What tracing doesn't catch:** wrong-but-successful answers (that's evals), logic gaps with no error, UI that renders
wrong without an error, build and test problems, and anything in a request we sampled out. With content in traces,
the agent's reasoning (its text and thinking) is there to read, but deciding whether a choice was right is still a
person's or an eval's job.

## 9. Decisions

**Decided by Wasim on 2026-12-08:**

1. Agent-run view: **Langfuse Cloud, US region**, one project per brand. Cloudflare tracing in each brand's account
   is the backbone.
2. Budget: **$0 now** (Cloudflare, Langfuse Hobby on the sandbox), **Core later** (~$34 a month, ~$150 at 10x). The
   upgrade still waits for his explicit yes.
3. **Hosted**, not self-hosted.
4. **Staff see full content.** Wasim works as each brand's in-house developer. Traces keep everything needed to
   debug and improve the agent; only credentials are scrubbed.

5. **D4:** brand agreements name Langfuse (ClickHouse, Inc.) as a subprocessor, data stored in the US.
6. **D6:** a small `BrandAgent` task deletes Langfuse traces older than 90 days (phase 3; confirm Langfuse's delete
   API then). No Pro plan.
7. **D7:** build on section 4's volume assumptions. Langfuse's usage page gives the real numbers after the first
   month, before the Core upgrade.
8. **D8:** Langfuse user = member id, with the member's display name.

Wasim already has a Langfuse Cloud US account. Keys never go in chat or the repo: the sandbox key goes in as a Worker
secret through a secret card, brand keys through the ops repo.

Nothing here signs up for a service or spends money. Each paid step waits for an explicit yes.

## 10. Sources (all read 2026-12-08)

- Cloudflare: [Observability pricing](https://developers.cloudflare.com/observability/pricing/) (effective 2026-12-01),
  [datasets](https://developers.cloudflare.com/observability/logs/datasets/),
  [OTel export](https://developers.cloudflare.com/workers/observability/opentelemetry-export/),
  [destinations](https://developers.cloudflare.com/observability/export/opentelemetry/),
  [traces](https://developers.cloudflare.com/workers/observability/traces/),
  [spans and attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/),
  [known limitations](https://developers.cloudflare.com/workers/observability/traces/known-limitations/),
  [custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/),
  [AI Gateway pricing](https://developers.cloudflare.com/ai-gateway/reference/pricing/),
  [AI Gateway limits](https://developers.cloudflare.com/ai-gateway/reference/limits/).
- OpenTelemetry: [GenAI observability](https://opentelemetry.io/blog/2026/genai-observability/) (GenAI semantic conventions).
- Claude: [Agent SDK observability](https://code.claude.com/docs/en/agent-sdk/observability),
  [Claude Code monitoring](https://code.claude.com/docs/en/monitoring-usage).
- Langfuse: [pricing](https://langfuse.com/pricing), [billable units](https://langfuse.com/docs/administration/billable-units),
  [self-host pricing](https://langfuse.com/pricing-self-host), [license keys](https://langfuse.com/self-hosting/license-key),
  [scaling](https://langfuse.com/self-hosting/configuration/scaling), [security](https://langfuse.com/security),
  [data retention](https://langfuse.com/docs/administration/data-retention),
  [masking](https://langfuse.com/docs/observability/features/masking),
  [OTel endpoint](https://langfuse.com/integrations/native/opentelemetry),
  [messages](https://langfuse.com/docs/observability/features/messages), [API limits](https://langfuse.com/faq/all/api-limits),
  [agent graphs](https://langfuse.com/docs/observability/features/agent-graphs), [sessions](https://langfuse.com/docs/observability/features/sessions),
  [Claude Agent SDK](https://langfuse.com/integrations/frameworks/claude-agent-sdk-js).
- Langfuse, for the delete task (read 2026-12-08): [OpenAPI spec, API version 4](https://cloud.langfuse.com/generated/api/openapi.yml)
  (`DELETE /api/public/traces`), [data deletion](https://langfuse.com/docs/administration/data-deletion),
  [public API](https://langfuse.com/docs/api-and-data-platform/features/public-api), [RBAC and API keys](https://langfuse.com/docs/administration/rbac),
  [key permissions](https://langfuse.com/changelog/2026-10-16-project-api-key-permissions),
  [alerts](https://langfuse.com/docs/observability/features/alerts).
- LangSmith: [pricing](https://www.langchain.com/pricing), [usage and billing](https://docs.langchain.com/langsmith/usage-and-billing),
  [OTel](https://docs.langchain.com/langsmith/trace-with-opentelemetry), [self-hosted](https://docs.langchain.com/langsmith/self-hosted),
  [enterprise](https://docs.langchain.com/langsmith/enterprise).
- Braintrust: [pricing](https://www.braintrust.dev/pricing), [retention](https://docs.braintrust.dev/admin/data-management/retention),
  [architecture](https://docs.braintrust.dev/admin/deployment/architecture), [security](https://docs.braintrust.dev/security),
  [DPA](https://www.braintrust.dev/legal/dpa).
- Arize: [pricing](https://arize.com/pricing/), [Phoenix self-hosting](https://arize.com/docs/phoenix/self-hosting),
  [architecture](https://arize.com/docs/phoenix/self-hosting/architecture),
  [retention](https://arize.com/docs/phoenix/settings/data-retention).
- Helicone: [pricing](https://www.helicone.ai/pricing), [home](https://www.helicone.ai/) (acquisition notice).
- Sentry: [pricing](https://sentry.io/pricing/), [data location](https://docs.sentry.io/organization/data-storage-location/),
  [Durable Objects](https://docs.sentry.io/platforms/javascript/guides/cloudflare/features/durableobject/),
  [Anthropic for Node](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/anthropic/).
- Honeycomb: [pricing](https://www.honeycomb.io/pricing), [usage](https://docs.honeycomb.io/get-started/manage-costs/how-honeycomb-calculates-usage),
  [compliance](https://docs.honeycomb.io/security-compliance/compliance-data-privacy), [trust center](https://trust.honeycomb.io/).
- Grafana: [pricing](https://grafana.com/pricing/), [traces pricing](https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/traces/).
