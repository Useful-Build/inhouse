# Tracker: tracing build

Plan: [plan.md](plan.md). Integration branch: `fleet/tracing` (cut from `main` at `96b91f4ee`). Every PR targets
`fleet/tracing` and merges with a merge commit. `fleet/tracing` goes to `main` only after the open-tools milestone has
landed and Wasim says go. Wasim gave a standing OK for this milestone's Lane 4 items on 2026-12-08.

## Shared contracts (every builder codes against these)

All new tracing code lives in `app/server/trace/`. One module per concern:

- `server/trace/span.ts` (PR 2): the in-account span helper over `tracing` from `cloudflare:workers`.
  `withSpan<T>(name: string, attrs: Record<string, string | number | boolean | undefined>, fn: (span: Span) => T): T`
  and `markError(span, err)`. Span names are dotted lower case (`api.request`, `turn.start`, `egress.model`,
  `egress.hub`, `egress.action`, `outbox.send`, `task.<name>`, `connect.<step>`). Attribute keys use the `inhouse.`
  prefix (`inhouse.request_id`, `inhouse.turn_id`, `inhouse.chat_id`, `inhouse.route`, `inhouse.outcome`), plus
  OTel names where one exists (`gen_ai.request.model`, `http.response.status_code`). Never a credential.
- `server/trace/scrub.ts` (PR 4): `scrubSecrets(text: string, known: readonly string[]): string` and
  `scrubDeep(value: unknown, known: readonly string[]): unknown` (strings inside arrays and objects, keys kept). A hit
  becomes `[secret:<kind>]`. `known` is the exact secret values the Worker holds (shorter than 8 characters ignored).
- `server/trace/langfuse.ts` (PR 5): pure OTLP builder and sender for Langfuse.
  `traceIdOf(turnId): string` (32 hex, from SHA-256 of the turn id) and `spanIdOf(turnId, key): string` (16 hex,
  from SHA-256 of `turnId + key`), so any place in the Worker can name a span in the turn's trace without passing
  context. `TraceSpan` (turn id, key, parent key, name, observation type `agent | generation | tool | span | event`,
  start and end ms, status and message, attributes, input, output, chat id, member id, member name, model and usage
  for generations). `toOtlpJson(spans, resource)` and `sendSpans(spans, config, fetch)`: scrubs every input, output
  and string attribute with `scrubDeep`, and only then cuts any attribute over 1 MB with a marker (a cut first could
  drop a private key's END line, and a key without one is scrubbed to its blank line or the end of its string), keeps
  each request under 4 MB, 5 s timeout, returns `'sent' | 'failed'`, never throws. Endpoint is fixed:
  `https://us.cloud.langfuse.com/api/public/otel/v1/traces`, built from `LANGFUSE_HOST` in `server/egress/langfuse.ts`
  so the egress gate sees it. Auth from the Worker secret `TRACE_EXPORT_KEY`
  (Langfuse's `base64(public:secret)`); no secret, no export.
- The delete job (PR 9) finds a trace by its turn's `usage_turns` row (D1): PR 7 exports a turn's spans only once its
  start hold has landed (`ports.usage.reserve` answered), or that trace is never deleted. PR 9 carries a local copy of
  `traceIdOf` (pinned by the same `'abc'` test vector); PR 7 makes it import the one in `langfuse.ts`.

## PRs

| # | What | Lane | Builder | Branch | PR | Status | Verified |
|---|---|---|---|---|---|---|---|
| 0 | Plan, tracker, ROADMAP and docs index | 1 | orchestrator | `docs/tracing-plan` | #1119 | merged | docs only |
| 1+2 | Phase 1: request id end to end, swallowed errors logged, Workers traces on, `span.ts`, spans at hook points, `cf-aig-metadata` | 4 | Opus 5.5 | `feat/tracing-backbone` | #1125 | merged | light checks; Opus and Sonnet review, Opus delta; CI |
| 3 | `tool_result` pairing in `turn_trace` and the in-product trace (the #1108 class) | 3 | Gemini Hydrogen, fixes Opus 5.5 | `feat/tracing-tool-outcomes` | #1123 | merged | light checks; Sonnet and Opus review, Opus delta; CI |
| 4 | `scrub.ts` and its property tests | 3 | Opus 5.5, round 3 fixes Fable 5.2 | `feat/tracing-scrub` | #1122 | merged | light checks, 1,000-run properties, targeted deep run; Neon and Opus review, Opus round 2, Fable round 3; CI |
| 5 | `langfuse.ts` (pure builder and sender) and its tests | 3 | Opus 5.5 | `feat/tracing-langfuse` | #1121 | merged | light checks; Opus and Neon review, Opus delta; CI |
| 6 | Decision record: staff trace content | 4 | orchestrator | `docs/tracing-decision` | #1120 | merged | docs only |
| 7 | Wire the exporter: generations, tools, approvals, turn root; `TRACE_EXPORT_KEY`. Also the hook points phase 1 left out: usage ledger reserve and settle amounts (`usage/ledger.ts`), the request id on the hub-side `mcp.call` span | 4 | Opus 5.5 | `feat/tracing-export` | #1130 | merged (#1130), review round 1 fixed (person deletion reaches Langfuse, approvals re-sent after the turn, a dropped settle sends nothing, cut inputs keep the newest messages); #1122's scrubber and #1121's exporter merged in, `scrub.ts` now drops a known value cut at a string's end and finds known values before percent-decoding; required test: a `cap_reached` turn and a `job_budget` turn make no Langfuse calls (a refused turn has no `usage_turns` row, so a trace exported for it would never be deleted; export only after the start hold lands); timeout outcome is `lost` (`mcp.call`) and `upstream_unavailable` (`egress.hub`). Sandbox checklist before the first brand key: (1) the three delete probe calls (row 9) each answer 2xx; (2) a re-sent span updates in place: send one span twice with a changed status, Langfuse shows one observation with the new status; (3) check whether `wrangler secret put` after `deploy --containers-rollout=immediate` rolls the containers again (the first CI deploy's logs) and that the key is live; (4) one chat turn shows as one trace (root, its generations and tools under it); (5) no secret in exported spans: search the sandbox project for each sandbox secret value; (6) the person-deletion caller passes the key (runbook) | typecheck, lint, unit (app and hub) |
| 8 | Browser breadcrumbs on route 21, and route 21's request id (phase 1 acceptance 4's second half; #1124 owns it, not #1125) | 2 | Sonnet 5.5 | `feat/tracing-client-breadcrumbs` | #1124 | merged | typecheck, lint, unit; Opus review and delta |
| 9 | Delete job (90 days), dashboards and alerts notes, runbook | 3 | Opus 5.5 | `feat/tracing-retention` | #1127 | merged; PR 7 (merged) re-checked the runbook's "Find a turn's trace", "What each span means", "When export fails" (the exporter's failure event name) and the saved queries (the timeout `inhouse.outcome` value); sandbox check before the first brand key, three delete calls on the sandbox project, each expecting 2xx: (a) a known id older than the read window (and gone afterwards), (b) an id never stored, (c) the same id twice; the first run starts at a 90-day floor, so only turns after the exporter shipped are ever sent | typecheck, lint, unit (`server/trace`, `server/do/brand-agent`) |

## Human steps for Wasim

1. Langfuse Cloud US: create projects `inhouse-sandbox` (now) and one per brand (at release). Give the sandbox
   project's key through the secret card the orchestrator opens. Never paste it in chat.
