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
  `https://us.cloud.langfuse.com/api/public/otel/v1/traces`. Auth from the Worker secret `TRACE_EXPORT_KEY`
  (Langfuse's `base64(public:secret)`); no secret, no export.

## PRs

| # | What | Lane | Builder | Branch | PR | Status | Verified |
|---|---|---|---|---|---|---|---|
| 0 | Plan, tracker, ROADMAP and docs index | 1 | orchestrator | `docs/tracing-plan` | | building | |
| 1+2 | Phase 1: request id end to end, swallowed errors logged, Workers traces on, `span.ts`, spans at hook points, `cf-aig-metadata` | 4 | | | | | |
| 3 | `tool_result` pairing in `turn_trace` and the in-product trace (the #1108 class) | 3 | | | | | |
| 4 | `scrub.ts` and its property tests | 3 | | | | | |
| 5 | `langfuse.ts` (pure builder and sender) and its tests | 3 | | | | | |
| 6 | Decision record: staff trace content | 4 | orchestrator | | | | |
| 7 | Wire the exporter: generations, tools, approvals, turn root; `TRACE_EXPORT_KEY` | 4 | | | | waits for 1+2, 3, 4, 5 | |
| 8 | Browser breadcrumbs on route 21 | 2 | | | | | |
| 9 | Delete job (90 days), dashboards and alerts notes, runbook | 3 | | | | waits for 7 | |

## Human steps for Wasim

1. Langfuse Cloud US: create projects `inhouse-sandbox` (now) and one per brand (at release). Give the sandbox
   project's key through the secret card the orchestrator opens. Never paste it in chat.
