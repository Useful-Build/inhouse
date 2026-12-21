# 0040. Model versions live in one place, Lane 2 reviews run at medium

- Status: proposed, 2026-12-21 (accepted when Wasim approves the PR)
- Amends: [0029](0029-reviewers-by-builder-model.md) and [0038](0038-fleet-and-milestone-reviewers.md) (model versions and
  the Lane 2 effort; who reviews what stays the same)

## Context

Claude Opus 5.6 and Sonnet 5.6 shipped on 2026-12-21. The guides named 5.5 in eight places. CodeRabbit's review benchmark
has Opus 5.6 catching 73.0% of known issues at low effort and 75.5% at high (5.5: 39.2% at low). It also posts more
findings that are wrong: 38.5% precision at high, against 54.7% for 5.5. Both kinds of model still miss effects outside
the diff, build and CI problems, and behaviour under failure.

## Decision

1. `REVIEW.md` §2 holds the model versions. Every other line and guide names the family (Opus, Sonnet, Fable, Neon).
2. The Lane 2 review runs at medium. Lane 3, Lane 4, fleet and milestone reviews stay at high, where a missed bug costs
   more than the extra reading.
3. A reviewer checks each finding against the code before posting it.

## Consequences

- The next model launch changes one line.
- Records before this one keep the versions they were written with.
- The benchmark is CodeRabbit's, not ours. If Lane 2 bugs start reaching `main`, raise the effort again.
