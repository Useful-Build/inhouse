# 0038. Fable reviews the fleet diff, Opus the milestone, both at once

- Status: accepted, 2026-12-13 (Wasim, in the UI polish 2 orchestrator thread)
- Replaced by [0041](0041-build-loop-then-ship-loop.md), 2026-12-27
- Amends: [0029](0029-reviewers-by-builder-model.md) item 3 (who reviews a milestone's consolidated PR) and the fleet
  review of 2026-12-09 (`REVIEW.md` §4)

## Context

A fleet's PR into `main` had two review stages, one after the other: a fresh Opus and a fresh Sonnet on the full diff
(the fleet review), then Fable on the milestone (0029 item 3). On UI polish 2 the second stage started only after the
first had finished, which added its whole run to the time from a green fleet to the merge.

## Decision

Wasim, 2026-12-13: "The fleet diff will be reviewed by Fable instead of Sonnet and Opus, but milestone review will be
done by Opus."

1. **The fleet review** is one fresh-context Fable 5.2 (high) on the full diff, against `REVIEW.md` §5.
2. **The milestone review** is a fresh-context Opus 5.5 (high) on the milestone as a whole: every issue solved for the
   user, the result matching the tracking issue's decisions and mockups, nothing half-done, docs and follow-ups filed.
3. **Both start together**, once the fleet PR is open and the fleet head has passed the whole suite once. The PR is
   armed only after both approve. `REVIEW.md` §4 has the details (fallback seats, `Gate check` lines, delta checks).

0029's other items stand, including Fable's review of a milestone plan before it locks.

## Consequences

- A fleet's reviews take the time of the slower one, not the sum of both.
- The diff still gets a strong line-level reviewer, and the milestone a separate one with a different question.
- A milestone fleet with ledger items gets its two `Gate check` lines from its two reviewers.
