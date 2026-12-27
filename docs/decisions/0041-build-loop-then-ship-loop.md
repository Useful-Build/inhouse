# 0041. Build loop, then ship loop

- Status: accepted, 2026-12-27 (Wasim)
- Replaces: [0010](0010-integration-branch-per-project.md) (integration branches), [0038](0038-fleet-and-milestone-reviewers.md)
  (two reviews of one fleet PR) and [0040](0040-agents-pick-their-models.md) items 2, 3, 5 and 7 (who reviews)
- Rules: `AGENTS.md` §5, `REVIEW.md` §2, §3, §4 and §7, `VERIFY.md` §5

## Context

A fleet merged its PRs into a `fleet/<topic>` branch and offered Wasim one big PR. PR #2839 changed 243 files, so his only
choice was all or nothing, and someone had to be there for the merge, the release and the QA. He wants to start a batch at
any hour, read the PRs when he has time and pick which ones merge. Live QA also ran twice, on the preview and on house.
Moving to separate PRs would have sent about 53 of the last 71 fleet PRs to two reviewers (a rough count by changed paths),
because the high-risk path list was that wide.

## Decision

1. The `build-loop` skill opens separate PRs into `main` that each work alone, and merges nothing. The agent that plans the
   round decides how many PRs and how big. There is no cap and no fleet branch; work that can't be split is one bigger PR.
2. The `ship-loop` skill shows Wasim every ready PR. He picks in chat, and the picked ones go through the merge queue one by
   one.
3. A normal PR gets one Opus review. A sensitive one gets an Opus and a Sonnet. All are medium effort. A fresh context is
   enough, so the reviewer may be the same model as the builder.
4. Two rounds, then one Fable round at high effort, then an Opus check of Fable's fix. What's still open goes to Wasim.
5. The sensitive path list is only what can send, spend, leak, change store data or change the database.
6. One reviewer reads the landed PRs together before the house release, only for PRs that break each other.
7. One live QA per release, on house. The preview stays as a link to click.

## Why

- **Separate PRs, not one branch.** Only separate PRs can be refused one at a time.
- **The merge queue stays.** It tests each PR with the others that are landing. Of its last 200 runs, 59 passed in about a
  minute because the same code was already proven, 120 ran in full (about 18 minutes) and 18 failed.
- **The check across PRs stays.** On #2839 the bug review found a High that two PRs caused together, which neither PR's own
  review could have seen.
- **House, not the preview.** The preview is a demo build with fake data and no model. House runs the real product on
  Wasim's test stores, and brands get nothing until its QA passed.

## Consequences

- A model can miss its own kind of mistake, and a normal PR may now be built and reviewed by the same one. The release
  review and house QA are the backstop.
- Most agent-core code, prompts, other pack code and new tests move from two reviews to one. The agent core's own guards
  (model spend, run tokens, removed members, its write list and tables) and Slack posting keep two.
- A layout bug that CI's visual baselines miss is found after the merge instead of before. It reaches house, not a brand.
- CI still knows `fleet/**` branches. That code can go once the last fleet has landed.
