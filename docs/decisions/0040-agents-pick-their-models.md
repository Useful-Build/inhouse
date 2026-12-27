# 0040. The agent picks its workers and reviewers, within limits

- Status: accepted, 2026-12-21 (Wasim)
- Items 2, 3, 5 and 7 replaced by [0041](0041-build-loop-then-ship-loop.md), 2026-12-27
- Replaces: [0029](0029-reviewers-by-builder-model.md) items 1 to 3 (reviewers by the builder's model)
- Amends: [0038](0038-fleet-and-milestone-reviewers.md) (its two parallel reviews stay; Fable no longer does the fleet review)
- Rules: `AGENTS.md` §5, `REVIEW.md` §2 and §4

## Context

The guides fixed which model reviews which builder's work, at which effort, on about six lines. Every model launch made
them stale: Opus 5.6 and Sonnet 5.6 shipped on 2026-12-21 and the lines still said 5.5. Fixed seats also cost time when a
model was unavailable or too strong for the change. Wasim asked to give the agent the choice of worker and effort.

What the evidence supports keeping is independence, not a roster. A model from another family finds different bugs, and a
fresh context doesn't inherit the builder's blind spots. The 5.6 models also post more review comments, so findings need
a check before they're posted.

## Decision

1. The agent that owns the work decides whether to build it or start workers, and picks each worker's and reviewer's model
   and effort. Defaults live in the global setup (`~/.agents/docs/models/current.md`), not in this repo.
2. The limits: a reviewer has a fresh context and wrote none of the PR. Reviewers are Opus, Sonnet or
   Neon; another model, never Carbon or Fable, may stand in for the second seat when one is unavailable. A Lane 2 reviewer is a different model from the builder, so Sonnet may review Opus's
   work alone (0029 judged an older Sonnet too weak for that). Lane 3 and 4 get two different models,
   neither the builder's, from different providers when one is available; a model never reviews
   its own work, not even in a fresh run. If several models built it, each part needs a reviewer whose model didn't write it. No lane requires an Opus seat any more. Effort follows how hard the review is: medium for most, high for a tough one.
3. The lanes, the number of reviews, the Gate ledger, the 3-round cap and Wasim's Lane 4 approval don't change, with two
   exceptions that add a review: a Sonnet-built Lane 3 PR always gets two reviewers (with only Claude models available it
   had one), and so does a fleet without a milestone.
4. A reviewer checks each finding against the code before posting it. A builder who disputes a Critical/High sends the
   evidence back to that reviewer and never dismisses it alone.
5. Fable is the last resort, for a finding or bug no other model could solve: one round at xhigh to investigate and fix,
   then a fresh Opus reviews the fix (it used to need no check). Fable does no fleet, milestone or routine review. The
   stuck rule tries a different model first. A re-run that only confirms a failure no longer counts as an attempt.
6. Both `Gate check` lines come from the two reviewers. The orchestrator used to post the second when one reviewer was
   enough; that case no longer exists.
7. If the limits can't be met, the PR waits for Wasim. The milestone review may now go to round 3 like any other.

## Consequences

- A new version changes no line in this repo. A new model family does.
- Reviews can differ in depth from PR to PR. The PR names its reviewers, so a weak pick is visible. If bugs start reaching
  `main` past a review, put a floor back on the lane where it happened.
- Older records keep the models they were written with.
