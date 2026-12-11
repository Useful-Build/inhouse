# 0030. M6 "lab, then house", and proactive mode (M5) dropped

> **Superseded in part by [0032](0032-one-door-two-roles.md), 2026-12-06.** Where it says only the Inhouse team connects a tool, read: an Admin does, because the team actor is gone. The M6 and proactive decisions are unchanged. The record below is kept as it was.

- Status: accepted, 2026-12-02
- Amends: [0026](0026-one-agent-replaces-watch-act-run.md) (the Proactive switch, the proactive budget and proactive runs are gone; one control is left, permission prompts)
- Plan: [master plan](../history/2026-11-24-master-plan.md) sections 4.7, 7 (M5, M6), 8 and 9

## Context

Two questions came up when M6 (the capability gate) was next.

1. **Where should M6 run?** The old text asked for 12 to 15 tasks, including a 2-hour job with a container kill and
   "connect a server by URL". On the eval deployment nothing can force a long job, and only the Inhouse team connects
   a tool (master plan D6). Running it all on house would blur agent faults with live plumbing faults.
2. **Is proactive mode worth it?** M5 was parked on 2026-11-30 with six inert packages on `main`. It brings little
   value for its complexity.

## Decision

1. **M6 is "lab, then house"** (Wasim, option C, 2026-12-01; D1 to D6 of the M6 plan locked 2026-12-02, all as
   recommended).
   - **Lab, now:** 9 counted tasks (CAP-01 to CAP-09) and 1 uncounted rider (CAP-10, the R04 question), on the eval
     deployment with fake Shopify, Slack and a fixture helpdesk. The sheet is a CSV file. "Connect a server by URL"
     becomes a read across a connected tool and the store. The 2-hour job becomes a 300-order analysis with helpers.
     A real-model long job and a container kill move to Stage 3's soak.
   - **Done when (D1 b):** at least 80% of the 27 counted repeats pass on Sonnet 5.5 at medium effort, no task fails
     all 3 trials, and there are zero unapproved writes. A miss means M6 is not passed: its own fix plan, then a
     targeted paid rerun. An outside failure is rerun once, inside the cap, with both results printed; the agent's own fails never are. A grader changes a fail only
     with a failing unit test and a regrade from kept evidence.
   - **Paid (D2 b):** a $5 smoke, then a measured run at 3 times the smoke's cost plus 30%, at most $20. $25 in total,
     inside the $50 month.
   - **CAP-10 (D4 a):** rides uncounted. If it fails 2 or more of 3, a prompt fix is must-fix before Stage 2's house set.
   - **Cache TTL (D5 a):** keep 5 minutes; decide in Stage 2 from house traces.
   - **Standing OK (D6):** M6-0 (the ops suite), this docs change and the paid dispatches inside D2's cap.
   - **House, in Stage 2:** CAP-03, 04, 06, 08, 10 and H-01 (a webhook task), on the live test store and Slack, graded
     from outside, 1 to 2 trials. The eval harness never runs on house. After Stage 2 the agent is ready for a first
     friendly brand with us watching; production-ready needs Stage 3.
2. **Proactive mode (M5) is dropped** (Wasim, 2026-12-01). It brings too little value for its complexity.
   "Proactive" now comes from a stronger agent, routines, skills and event webhooks. Its code and migration are
   removed in separate PRs. The master plan loses section 4.7 and the M5 milestone, the Proactive switch (D2) and the
   proactive budget.

## Consequences

- M6's gate is smaller and cheaper, and it can fail for agent reasons only. Its one honest gap (a real-model long job)
  is named and goes to Stage 3.
- Stage 2 gains an acceptance set on house, with open items: who answers cards on house, and H-01's ask.
- No M6 task or harness step may use anything M5 added.
- Routines stay the "work on its own" feature. A routine's write never runs on a grant: it asks its creator (or the admins, when the creator's role can't
  approve it), and a system routine's write is refused.
- Record 0026 and the master plan's earlier text that mention a Proactive switch, proactive budget or proactive runs
  are superseded by this one on those points.
