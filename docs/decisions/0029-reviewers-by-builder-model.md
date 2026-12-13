# 0029. Reviewers by the builder's model, Fable for escalation and milestones

- Status: accepted, 2026-12-01
- Amends: [0028](0028-merge-lanes-and-merge-queue.md) items 1 and 2 (who the High reviewers are and who posts the ledger lines) and item 7 (the round 3 decider)
- Rules: `AGENTS.md` §5, `REVIEW.md` §2 and §4

## Context

From 0028 on, every Lane 3 and Lane 4 PR got Fable 5.2 (high) plus Gemini 4 Neon (high). In M7 that was most PRs, and
Fable's usage limit ran down fast on small, mechanical changes that Opus and Neon reviewed just as well. Fable earned
its place on the bigger calls: its final review of the M7 plan found 15 real problems, two of them build-breaking ones
the first reviewer missed. Sonnet alone is not strong enough to check Opus's work.

## Decision

1. **Reviewers follow the builder's model.**

   | Builder | Neon or another provider available | Only Claude models available |
   |---|---|---|
   | Opus 5.5 | Gemini 4 Neon (high) + a fresh-context Opus 5.5 (high) | A fresh-context Opus 5.5 (high) + Sonnet 5.5 (high) |
   | Sonnet 5.5 | Opus 5.5 (high) + Gemini 4 Neon (high) | Opus 5.5 (high) alone |

   Any other provider's model may take Neon's seat. A fresh-context Opus may review Opus's work. Lane 2 keeps one
   fresh-context Opus 5.5 (high) review, for Opus-built work too; Neon may stand in when Opus is unavailable. When only one reviewer is required
   and the PR has ledger items, the orchestrator posts the second `Gate check:` line after its own check, so the
   `gate` check needs no change.
2. **Fable 5.2 is for escalation**: the round 3 decider (at high, xhigh only if high can't decide), the stuck rule
   (`AGENTS.md` §5.5), and a last-resort fill-in when a seat in the table can't be filled (for example, Opus is unavailable). It never reviews a single small PR.
3. **Fable 5.2 also reviews milestones** (the consolidated PR's review amended by [0038](0038-fleet-and-milestone-reviewers.md): Opus reviews the milestone, Fable the fleet diff): each milestone plan before it locks, and a milestone's consolidated PR (a
   `fleet/<topic>` branch into `main`), at high, at most 2 rounds (3 in rare cases).
4. **The ship reel** (`AGENTS.md` §5.6) is recorded only when a milestone changed something a user sees. A refactor
   milestone (M7) has nothing new to show.

## Consequences

- Fable's usage goes to the calls where it changes the result: a stuck finding, a plan, a milestone's final PR (its fleet diff, not the milestone, since 0038).
- Lane 3 and 4 PRs keep two strong reviewers from different viewpoints whenever another provider is available.
- When Neon is down, a Sonnet-built Lane 3 PR merges on one Opus review. That's a deliberate trade: Opus is the
  stronger checker, and the gate, the golden-file tests and CI still apply.
- Wasim set this on 2026-11-30 and 2026-12-01 in the Stage 1 build thread.
