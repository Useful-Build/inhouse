# Roadmap

Rough themes, in order. Not plans: when we pick one up, it gets a plan in `docs/plans/`, then a build. Small deferred
fixes and bugs live in [docs/backlog.md](docs/backlog.md). When a theme's build lands, mark it Done here with its plan
and merge PR.

## Now: tools, connect and chat

Every MCP tool available, one-click tool catalog, connect from chat, side panel for rich output, asks in the chat, the
chat scroll fix, and the rest of the Phase 9 list.

- Plan: [open tools, a one-click catalog and the chat fixes](docs/plans/2026-12-07-open-tools-and-chat-fixes.md)
  (#1043), decision [0033](docs/decisions/0033-connected-tools-switch-is-the-approval.md). Building.

## Next: fast, reliable and correct

Make Inhouse feel fast and never surprise the user.

- **Speed: chat latency (first priority).** Sonnet, Opus and Haiku answer fast in Claude itself, yet a chat in
  Inhouse waits a long time before the model starts and before the answer lands. The cause is in our system, not the
  model. Measure each step of a chat turn from send to first token to last token (Langfuse traces and Cloudflare
  observability), compare the same prompt in Claude as the baseline, and find the root causes: anything that runs
  before the model call (container start, sign-in and grant checks, context and tool loading, prompt size), between
  tool calls, and between the model and the screen (streaming, buffering). Remove each hurdle until a turn starts and
  finishes close to Claude's own speed, then guard the times so they can't regress.
- **Tool choice across many tools (priority).** House has 10 tools connected, some with hundreds of actions each.
  Check that the agent finds and picks the right tool and action for a real task and then uses it properly: a set of
  everyday tasks per connected tool, scored on whether the right call was made with the right inputs, plus the wrong
  picks and misses. Fix what fails (tool search, names and descriptions, how many tools the model sees at once) and
  keep the set as an eval to rerun whenever tools or the agent's prompt change.
- **Tracing and observability.** Every request, agent run, tool call and approval in a trace, so bugs are found
  from traces. Plan: [tracing](docs/plans/2026-12-08-tracing/plan.md) (Cloudflare tracing per brand plus Langfuse
  Cloud US).
- **Restrictiveness audit: balanced, not locked down.** Inhouse is an internal tool for a brand's own trusted team, not
  a public agent. Walk the whole setup (connect, sign-in, tools, permissions, approvals, the agent's limits, uploads,
  pages) and list every restriction. Compare each one with other agents (Claude, ChatGPT, OpenBot and the like) and
  ask: does it guard a real boundary (secrets, one brand's data kept from another, money, private network), or a
  rare edge case that doesn't matter for a trusted team? Keep the real boundaries; loosen or remove the rest for a
  more useful agent and a smoother experience, writing down each trade-off we accept. Many of today's rules will
  likely never fire and were added out of habit.
- **Speed: 10x faster navigation.** Opening a chat, switching between chats, loading old chats and moving between pages should feel instant. Measure today's times, target 10x faster, and guard the budgets so they can't regress.
- **Efficiency.** Fewer model calls and tokens per answer, lighter bundles, cheaper backend work.
- **Product behaviour.** Walk every main flow as an Admin and a Member and fix whatever surprises.
- **Bugs.** A full sweep, each fix with a test that would have caught it.
- **Quality bar.** Every fix proven by real checks (E2E, evals, perf budgets), not by looking right once.

## Later

- **One door, Release 2.** The database clean-up, after Release 1's second-person checks
  ([plan](docs/plans/2026-12-06-one-door-two-roles.md)).
- **Catalog, round two.** Tools that need a registered app, added per client and then reused.
- **Connection, the rest.** Live Shopify writes and Slack on the house, the Shopify events webhook with a queue, and
  M6's house acceptance set ([master plan](docs/plans/2026-11-24-master-plan.md) section 8).
- **Proving it live.** The full paid eval sweep, a house soak with writes, a long job and a container kill, a restore
  drill and runbook rehearsals, and a fresh-account install (master plan section 9).
- **Operator tools.** One place to see every brand's health, spend, errors, agent quality and grants, and to roll fixes
  out safely (master plan section 10).
- **Persistent staging copy of house.** Not scheduled. A fixed address with test stores, real keys and real vendor
  accounts; each fleet PR deploys there, full live QA moves to the fleet PR, and house QA shrinks to a ~5 minute deploy
  smoke (`VERIFY.md` §5).

## Done

- **Stage 1: one powerful agent.** M1 to M4, M7 and M6's lab half ([master plan](docs/plans/2026-11-24-master-plan.md)
  section 7; M6 write-up [here](app/evals/results/2026-12-02-m6-capability.md)).
- **Phase 9 fixes, packages P1a to P13** (merged between #929 and #953), and the codebase health round (CH items,
  merged between #955 and #999).
- **Today redesign** (#936, #939, #946) and **dictation** in the composer (#933).
- **One door, Release 1.** One sign-in, two roles ([plan](docs/plans/2026-12-06-one-door-two-roles.md),
  [decision 0032](docs/decisions/0032-one-door-two-roles.md), #1038).
