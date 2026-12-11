# 0034. Staff traces carry full content; credentials never

- Status: accepted, 2026-12-08 (Wasim's decisions of 2026-12-08)
- Clarifies: [0032](0032-one-door-two-roles.md) item 4 ("our staff reach chat contents only from the backend, under
  the data agreement")
- Plan: [Tracing and observability](../history/2026-12-08-tracing/plan.md)

## Context

Inhouse is adding tracing: Cloudflare Workers tracing in each brand's own account, and an agent-run view in Langfuse
Cloud (US region, one project per brand). A useful agent trace holds content: each model call's input and output and
each tool call's arguments and result. That is the standard every agent tracing tool shows.

0032 says no one reads another person's chat, run or trace, Admins included, and that our staff reach chat contents
only from the backend, under the data agreement. Wasim works as each brand's in-house developer: he runs, connects,
fixes and improves the agent, and sees what an agency working closely with the brand would see.

## Decision

1. **The trace store is staff backend tooling.** Staff reading a trace is the backend access 0032 allows, under the
   data agreement. It isn't a new way for a brand user to read another person's chat.
2. **Traces carry full content:** prompts, system prompts, responses, thinking, tool arguments, tool results and
   error text, so staff can debug and improve the agent.
3. **Credentials never:** API keys, OAuth tokens and codes, `state` and PKCE values, store logins, session tokens,
   private keys and the brand's own secret values are scrubbed before any span leaves the Worker, proven by a property
   test.
4. **Brand users don't get the trace store.** Members and Admins keep seeing only their own run's trace in the product
   (0032 unchanged).
5. **One Langfuse project per brand,** keyed per brand; the key never enters the runner container.
6. **Retention:** Workers Logs and Traces 7 days; Langfuse traces deleted after 90 days.
7. **Data agreement:** each brand's agreement names Langfuse (ClickHouse, Inc.) as a subprocessor, data stored in the
   US.

## Consequences

- Bugs like a tool failing while the agent said "Done" are found from the trace, with the tool's own error beside the
  agent's reply.
- A brand's content now leaves its Cloudflare account for Langfuse. Item 7 covers it; a brand that refuses it runs
  with export off (no secret set).
- Staff with Langfuse access see every brand's traces until per-project roles are bought; staff stays small and
  trusted.
