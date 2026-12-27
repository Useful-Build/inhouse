# 0041. Fleets build PRs and stop; landing is a second step

- Status: proposed, 2026-12-27 (accepted when Wasim approves the PR that adds it)
- Narrows: [0010](0010-integration-branch-per-project.md) (integration branches) and [0038](0038-fleet-and-milestone-reviewers.md)
  (its two parallel reviews) to work that must land whole
- Rules: `AGENTS.md` §5, `REVIEW.md` §2, §4 and §7, `VERIFY.md` §5

## Context

A fleet merged its PRs into a `fleet/<topic>` branch and offered Wasim one big PR. PR #2839 changed 243 files, so his only
choice was all or nothing, and someone had to be there for the merge, the release and the QA. He wants to start a fleet at
any hour, read the PRs when he has time and pick which ones merge. Live QA also ran twice, on the preview and on house.

## Decision

1. A fleet opens separate PRs into `main`, 5 to 10 and at most 12, that each work alone. Each gets its lane's reviews before
   Wasim sees it. The fleet merges nothing.
2. Wasim picks in chat. The picked PRs of all fleets go through the merge queue one by one.
3. One reviewer then reads the diff since the last house release, only for PRs that break each other.
4. One house release, then one live QA on house that checks every landed PR. The preview stays as a link to click.
5. A `fleet/<topic>` branch is only for work that must land whole.

## Why

- **Separate PRs, not one branch.** Only separate PRs can be refused one at a time.
- **The queue, not our own batch.** A combined batch fails when any one PR fails. The queue already tests each PR on top of
  `main` and the PRs ahead of it.
- **At most 12.** On 2026-12-27, with about 30 PRs open, a job waited up to 28 minutes for a runner (under a minute on a
  quiet day), and one person can't judge 30 PRs well.
- **The check across PRs stays.** On #2839 the bug review found a High that two PRs caused together, which neither PR's own
  review could have seen.
- **House, not the preview.** The preview is a demo build with fake data and no model. House runs the real product on
  Wasim's test stores, and brands get nothing until its QA passed.

## Consequences

- Each PR now has its own review, so a fleet runs more reviews, each on a much smaller diff.
- A layout bug that CI's visual baselines miss is found after the merge instead of before. It reaches house, not a brand.
- Picked PRs can conflict with each other. Planning keeps the same files in one PR, and landing fixes the rest.
