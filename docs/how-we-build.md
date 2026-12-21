# How this repo is built

Inhouse is built by AI coding agents. A person sets the goal, approves milestones and decisions, and watches a recording
before anything big ships. Agents write the code, the tests and the reviews. This page explains how that
works here, and what went wrong along the way.

The pieces live in the repo, so you can check each claim against the files and the PR history.

## What the agents read first

The repo keeps 5 core markdown files in the root so any model or cloud runner loads what it needs without external skill plumbing:

- **[AGENTS.md](../AGENTS.md)** is always loaded: layout, commands, workflow, and repo invariants.
- **[REVIEW.md](../REVIEW.md)** holds the merge lanes, the Lane 4 list, the Gate ledger, severity rules, the review cap, and the fresh-context PR review workflow (always read from `main`).
- **[VERIFY.md](../VERIFY.md)** says how to boot, seed, drive, test, and run live QA on the app.
- **[DESIGN.md](../DESIGN.md)** defines the design bar, `ui-base` ownership, hard token rules, dark mode, and UI copy voice.
- **[FEATURE_MAP.md](../FEATURE_MAP.md)** lists what each screen does, as a path, selector, expected result, and `Covered:` specs, with a `Gaps` section at the top. An agent changing a screen reads its entry and updates it in the same PR.
- **The [Roadmap issue](https://github.com/Useful-Build/inhouse/issues/1317)** lists the themes in order under Now, Next, Later and Done; each theme is its own issue labelled `theme`. When a milestone's build lands, its PR closes the theme's issue, the Roadmap issue gets the tick with links to the tracking issue and the merge PR, and the same PR updates `FEATURE_MAP.md`.
- **[Issues labelled `backlog`](https://github.com/Useful-Build/inhouse/issues?q=is%3Aissue+is%3Aopen+label%3Abacklog)** are the one list of open fixes, bugs and deferred review findings, each with an `area:` label. A finding of Medium or higher that a PR doesn't fix becomes an issue (what's wrong, where, and where it came from), never only a gitignored note; the PR that fixes it closes it. Keep hosts, account ids, run ids, emails and secrets out of issues: the repo is public.
- **A milestone** is its issues, a GitHub milestone and one tracking issue that lists the waves and PRs. There are no plan files: Wasim approves the tracking issue and the build starts. Finished and superseded plans live in [docs/history/](history/). [docs/README.md](README.md) indexes the rest.

## The change loop

1. **One agent owns the task end to end** on a feature branch. It builds the work itself or starts workers, and owns the result either way.
2. **Each commit says how it was verified.** The last paragraph of the commit message holds only trailers, and one of
   them is `Verified:`, for example `Verified: tsc, lint, unit locally; e2e and visual in CI`. The `pr-gates` check fails a
   commit without it.
3. **CI runs everything.** Type check, lint, unit and property tests, builds, the default Playwright projects, the product project and the test-build specs (the frozen phone projects run only with `PHONE=1`, decision 0031), on every PR into `main`. A PR that
   changes an existing check (a spec, a baseline, a lint rule, a workflow) is flagged, and its description has to say
   why. A check is never loosened to make a change pass.
4. **Live QA and reviews by lane.** Every user-facing or agent-behavior PR into `main` gets live QA on its preview before merge (a fleet's PR covers the PRs inside it), run with the `live-qa` skill in a fresh context (the sandbox's product flows are proven by CI's Playwright E2E); the proof is `Live QA: PASS - <what>` plus the reel's local path (`VERIFY.md` §5). Reviews scale by lane (`REVIEW.md`, always read from `main`): Low-risk PRs need CI + self-check only; Normal PRs get 1 fresh-context review; High (Lane 3) PRs get 2 from different models, picked by the agent that owns the PR ([0040](decisions/0040-agents-pick-their-models.md)); only Lane 4 items (the referee, the rules, secrets and trust boundaries, money and irreversible steps, the plan) need Wasim's OK ([0028](decisions/0028-merge-lanes-and-merge-queue.md)).
5. **Merge and deploy.** When CI and reviews are clean, auto-merge puts the PR in `main`'s merge queue, which tests it on top of `main` and the PRs ahead of it, squash-merges it, and `deploy.yml` ships the demo. Brand releases run from the private ops repo.

## Integration branches and milestone releases

Work lands straight into `main` in small PRs by default ([0028](decisions/0028-merge-lanes-and-merge-queue.md)). Work that must land all at once uses an integration branch, `fleet/<topic>`, cut from `main`
([0010](decisions/0010-integration-branch-per-project.md)). Feature PRs merge into it with merge commits. Rulesets make
it real: no direct pushes, a PR and the required checks, no bypass even for the admin account
([0013](decisions/0013-rulesets-as-committed-json.md)).

The final PR from `fleet/<topic>` into `main` goes through the ship gate
([0016](decisions/0016-ship-recording-and-exact-sha-approval.md)):

1. Full CI (through the merge queue), and a final review of the whole branch by lane (`REVIEW.md`).
2. One live QA for the whole fleet, on the final commit's preview ([0011](decisions/0011-workers-previews-from-trusted-workflow.md)); the PRs into it had none. House QA follows the release (`VERIFY.md` §5).
3. `ship.yml` records the milestone's browser scenarios on desktop (phone is frozen, decision 0031) into one `reel.mp4`, with the SHA on every title card.
4. The owner watches the reel and approves its content in chat; the approval is recorded as the `wasim-approved`
   label and survives later pushes that touch no Lane 4 item ([0028](decisions/0028-merge-lanes-and-merge-queue.md)).
5. Auto-merge is armed with `--match-head-commit <sha>` and the queue squash-merges it. The squash message ends in a
   `Verified:` trailer.

The setup project ([plan](history/2026-11-19-setup-gaps.md), PR #30) was the first to land this way.

## What we learned

Each of these is in the PR history.

- **Reviews found two ways a PR could reach the preview token.** The preview pipeline (#19) deploys a build that a PR
  controls, from a job that holds a Cloudflare token. Review rounds on the first version caught two holes. A PR could
  change the wrangler config inside its own build, or leave files that wrangler reads at deploy time (a `.env` can point it at another API host). And a source map comment in a built
  file could make wrangler read a file outside the build and upload it. The fix treats the build as hostile: only
  plain files under `dist/` pass, the generated config must match `main`'s field by field, wrangler runs with no
  `.env` and no endpoint overrides, and every source map must be a plain sibling file. The tests behind it ran more
  than a hundred good and bad samples.
- **Removing a fixed wait made a test race.** #17 replaced a one-second sleep in the sidebar tooltip test with the
  page clock. The second half of the test then failed every time locally and once in CI: tooltip state from the first
  hover carried over. #20 waits for Radix's own tooltip open event instead and runs the second check on a fresh page.
  The lint rule against fixed waits stayed.
- **A squash message broke the trailer check for later PRs.** The squash messages of #18 and #19 put an "Approved
  by" line inside the trailer block, so git no longer parsed `Verified:` as a trailer. When `main` was brought into
  the integration branch (#22), `pr-gates` saw those commits again and failed, and history can't be rewritten. #23
  made `pr-gates` skip commits already on `main`, and the rule now says the last paragraph holds only trailers.
- **One-shot layout checks flake after a resize.** A phone check read the page width once, right after a viewport
  change, before the layout settled. It failed once in CI. #24 made every such check poll until the layout settles,
  with the same assertion.
- **A reel that's right can still be too fast.** The first ship reel was correct but too quick to follow. #31 slowed
  it 3 to 4 times. #27 fixed title cards that drew wrapped lines on top of each other. A recording is for a person, so
  a person's review of it is part of the check.
- **Write the rule into a check.** Advice in `AGENTS.md` didn't stop throwaway commits reaching `main`. Rulesets did.
  The same for fixed waits: #9 removed them once, and they came back until #17 added a lint rule.

## Where to look

- [Architecture](architecture.md): the app, the Worker, CI, previews and deploys.
- [Decision records](decisions/README.md): why each piece is the way it is.
- [Runbooks](runbook.md): the demo Worker, and [the backend runbook](runbook-backend.md) for brand operations.
- [Docs index](README.md): everything else.
- [docs/history/](history/): finished trackers, kept as they were.
