# REVIEW.md - Inhouse

## 1. How an agent runs a review

Always read this file from `main`, never from the PR branch. Review the full PR once in a fresh context (not worker by worker). PRs into a `fleet/<topic>` branch are reviewed once as a fleet instead (§4 "Fleet reviews"). When your PR is ready and checks pass, pick its lane below, spawn the fresh-context reviewer(s) via your harness (such as `delegate_task` in T3 Code or a fresh subagent), and point them to this file on `main` plus the PR diff. Reviewers post their verdict on the PR as a comment. Before posting, check each finding against the code at the head you reviewed and drop the ones that don't hold.

Focus on real bugs, security holes, and broken invariants rather than style. When the same class of defect recurs across PRs, fix it at the source (a lint rule, a test, or one bullet here) instead of adding review rounds.

## 2. Lanes

The lane decides how strong the review is and whether Wasim is needed. A mixed diff takes the highest lane it touches. The `gate` check (`.github/workflows/gate.yml`, run from `main`'s code) reports each PR's lane and the Lane 4 items it can see from paths and patterns (§3 items 1 to 3, and ledger items). It can't see Lane 4 items 4 and 5 (money and irreversible steps, the milestone) or tell Lane 1 from Lane 2: those are the author's and the reviewers' call, and a PR with such an item is Lane 4 even when the gate shows Lane 3. Decision [0028](docs/decisions/0028-merge-lanes-and-merge-queue.md).

| Lane | When it applies | To merge | Who merges |
|---|---|---|---|
| 1. Low | Non-policy docs, copy, non-property unit tests outside the paths in §3, tiny scoped fixes | CI green + author self-check | Auto-merge |
| 2. Normal | Features, UI screens, refactors, non-sensitive API or state changes | CI green + 1 fresh-context Opus (medium) review with no open Critical/High (for Opus-built work too: a fresh Opus may review Opus; Neon (high) may stand in when Opus is unavailable) + live QA noted (user-facing) + the area's `docs/features/` file updated | Auto-merge |
| 3. High | Any Lane 3 path (§3), with no Lane 4 item | CI green + the reviewers for the builder's model (below), with no open Critical/High, each writing `Gate check: on ledger` when the PR has ledger items (§3) | Auto-merge |
| 4. Wasim's OK | Any Lane 4 item (§3) | Everything Lane 3 needs + Wasim's yes, recorded as the `wasim-approved` label | Auto-merge, armed after his yes |

**Model versions live only here:** Opus is Opus 5.6, Sonnet is Sonnet 5.6, Fable is Fable 5.2, Neon is Gemini 4 Neon, Carbon is Gemini 4 Carbon. Every other line and guide names the family (decision [0040](docs/decisions/0040-model-versions-in-one-place.md)).

**Reviewers by the builder's model** (Lane 3 and Lane 4; decision [0029](docs/decisions/0029-reviewers-by-builder-model.md)):

| Builder | Neon or another provider available | Only Claude models available |
|---|---|---|
| Opus | Neon (high, via Antigravity) + a fresh-context Opus (high) | A fresh-context Opus (high) + Sonnet (high) |
| Sonnet | Opus (high) + Neon (high) | Opus (high) alone |

Any other provider's model may take Neon's seat; name the reviewers in the PR. Fable reviews a PR only as the round 3 decider (§4), the stuck rule (`AGENTS.md` §5.5), a fill-in when a seat in the table can't be filled (for example, Opus is unavailable), or the fleet review (§4); never a single small PR.

PRs into a `fleet/<topic>` branch: §4 "Fleet reviews". Merging and auto-merge: §7.

## 3. Lane 3, Lane 4 and the Gate ledger

**Lane 3 paths** (the reviewers in §2, no human): `app/server/egress/`, `app/server/permissions/`, `app/server/outbox/`, `app/server/usage/`, `app/server/notify-slack/`, `app/server/do/brand-agent/`, `app/hub/outbox-entry/`, `app/hub/connectors/*/write/`, `app/server/prompt/` (with committed eval results, and the same for pack prompt text: an operation entry's `promptWords` and a routine prompt under `app/server/packs/*/routines/`), the pack roots `app/server/packs/`, `app/shared/packs/` and `app/hub/packs/*/write/`, the hub's pack registry files directly in `app/hub/packs/`, `app/server/migrations/`, `app/server/routes.ts` and `app/server/access-matrix.ts` (ledger items, below), the rest of `app/ops/`, and new or changed `app/e2e/` specs and `*.property.test.ts` files (weakening one is Lane 4).

**Lane 4: Wasim's OK.** A PR is Lane 4 if it touches any of these:

1. The referee: `.github/` (workflows, rulesets), `app/playwright.config.ts`, `app/vitest.config.ts`, lint configs (`app/.oxlintrc.json`), every `tsconfig*.json`, an existing check script in any `scripts/` folder of `app/`, `app/hub/` or `app/runner/`, a change to a `package.json` `scripts` entry (the lint, typecheck and test commands), or any check-weakening change anywhere: a deleted test, a skipped test or suite (`test.skip('title', ...)`, `describe.skip`, a bare `test.skip()`, the same with `.fixme`, `.todo`, `.fail` or `.fails`), a skip whose condition is only the CI flag (`test.skip(!!process.env.CI, ...)`), `// @ts-nocheck`, a lint-disable comment, a raised pixel threshold, timeout or retry count or fewer property runs on an existing test or assertion, or a net loss of tests. A line added to `app/test-removals.txt` is a deleted test, unless the gate pairs it as a rename: the same file at the head has a test with a new title and the same body (the call without its title, read as tokens, so whitespace and comments don't count), no test there can still make the old title, and both are plain (not in a loop, a condition, a helper or a `describe.each`, with any `.each` table written inline). Adding or tightening tests is not Lane 4, and neither is a conditional skip (`test.skip(!phone(page), ...)`, `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)`), which only says where a test runs. Changing an expectation or baseline because planned behavior changed is not check-weakening; the PR body lists each one (§5.4).
2. The rules: `AGENTS.md`, `REVIEW.md`, `VERIFY.md`, `docs/decisions/`. Every edit.
3. Secrets and trust boundaries: `app/scripts/sandbox/` (its token reaches the Cloudflare account), `app/server/auth/`, `app/hub/{signin,crypto,scope,testing}/`, `app/hub/packs/*/{signin,scope,testing}/`, `app/runner/src/guards/`, `app/runner/src/proxy/`, `app/shared/security-headers.ts`, `app/public/_headers`, `app/vite.config.ts`, `app/wrangler*.jsonc`, `app/worker/`, backup, restore, retention, export, deletion and teardown jobs in `app/ops/`, and any dependency change, including version bumps and packages a Dockerfile installs (jobs that hold secrets install with `--ignore-scripts`, but they still run packages such as wrangler and vitest, so a bad bump could reach a secret).
4. Money and irreversible steps: paid runs past an approved cap, a migration that isn't purely additive, deploys to a brand or house account, real outbound messages, deleting data.
5. The milestone: a deviation from the approved tracking issue, a ledger item that isn't on the ledger, or a prompt change whose eval results fall below the committed baseline.

**The Gate ledger.** Each milestone's tracking issue lists what it will add that would otherwise need Wasim: routes with their `access-matrix.ts` row, write operations, egress hosts and migrations. Wasim approves the ledger once, with the tracking issue. A PR whose ledger items are all on the approved ledger stays in Lane 3; each Lane 3 reviewer checks that and posts its own PR comment with a line starting `Gate check: on ledger` (or `Gate check: off ledger: <item>`, which makes the PR Lane 4 until that comment is edited). The `gate` check fails a PR with ledger items until two separate comments carry the line: it counts one per comment and ignores `>`-quoted lines, so never paste both verdicts into one comment. When only one reviewer is required (§2, or the fleet review in §4), the orchestrator posts the second line in its own PR comment after checking the diff against the ledger. The gate asks for the lines on any change to `routes.ts`, `access-matrix.ts`, write-operation files or host lists, even a refactor that adds nothing: then write `Gate check: on ledger (no new item)`. The lines cover the PR as a whole: after a push that adds a ledger item, both lines are posted again. Until a tracking issue carries its ledger, an item it names explicitly counts as on the ledger, and the reviewer cites the issue line; anything else is off ledger.

**How to ask Wasim.** Lane 4 items never stop other work: build them, note them, and bring them in one batch (about 10 to 15 open items, or sooner if a batch is ready to merge), in the orchestrator thread. Anything that blocks other work goes to him at once, on its own. Each item: a short plain note (what changed, why, the benefit, your recommendation), options first. His yes is recorded on the PR in this order: (1) add the `wasim-approved` label (to renew a stale approval, remove it and add it again); (2) then post a new comment with an unquoted line `wasim-approved: <full 40-character head SHA he approved>` and his message quoted below it. The gate only accepts a line posted after the label was last added.

**Approval carry-over.** An approval covers the content Wasim approved, not one commit. After a later push, the `gate` check compares the files changed since the approved head; if they hold no Lane 4 item and one reviewer's delta check (§7) finds nothing new, the approval stands. If they do, or the PR's base branch changed after the approval, it's stale: remove the label and ask again.

## 4. Severity, action rules and the review cap

Classify every finding by real user, agent, or system impact:

- Critical / High (blocks merge): breaks a core user or agent flow, shows wrong data or triggers a wrong action, causes security/auth/privacy/money/data-loss risk, or breaks an invariant or check. Each needs a concrete failure scenario (this input or state, that wrong result); without one it's Medium at most.
- Medium (fix if small, otherwise defer): real edge-case bug or non-critical error path that does not break the main flow or cause a wrong user/agent action. Fix in the same pass if small and safe; otherwise log a short follow-up issue and merge. Never a reason for another round.
- Low / Nit (skip / accept): style, naming taste, cosmetic polish, rare edge cases with no wrong action, or speculative refactors. Report at most 2 nits total.
- A problem in code the PR didn't change is a follow-up issue, not a blocker, unless the PR makes it reachable.

**Worth it or not:** a finding needs a change someone would notice or a real risk (a wrong action, lost data, a security or privacy gap). Don't spend a round on a few milliseconds nobody sees, a 0.1 KB size change, or an edge case with no realistic path to a user. Note it in one line as Low and move on. When a change makes the product clearly better (smoother, clearer, safer), accept a small cost in size or speed and say so in the PR.

**Review rounds (at most 3):**

1. Full review by the lane's reviewers.
2. After the fix, only the reviewer who raised each Critical/High finding checks only the commits since round 1 and confirms their own findings are closed. A new finding is allowed only if it's Critical/High and the fix caused it. Once every reviewer has approved, there are no more rounds.
3. If a Critical/High finding is still open, a fresh Fable (high; xhigh only if high can't decide) gets the finding, the diff and both sides' notes, and decides. Real: Fable fixes it itself. Not real: dismissed with a written reason on the PR. Its call is final.

If Fable can't settle it, stop and send Wasim the short stuck report (`AGENTS.md` §5.5).

**Fleet reviews** (Wasim, 2026-12-09). A fleet is a `fleet/<topic>` branch and the PRs that merge into it; any other PR into `main` is standalone and keeps its lane's per-PR reviews.

- **PRs into a fleet:** a Lane 1, 2 or 3 PR with no ledger item merges into the fleet once `ci`, `pr-gates` and `gate` are green, with no reviewer. Wait for `gate` even though the fleet ruleset doesn't require it. The builder still updates the area's `docs/features/` file; live QA moves to the fleet (`VERIFY.md`). A PR with a ledger item or a Lane 4 item keeps its lane's per-PR reviews (§2), including the `Gate check` lines and Wasim's recorded yes (§3). Re-arming a reviewless PR after a push needs only green `ci`, `pr-gates` and `gate`.
- **The fleet review** (Wasim, 2026-12-13, decision [0038](docs/decisions/0038-fleet-and-milestone-reviewers.md)): once the fleet's PR into `main` is open and the fleet head has passed the whole suite once (the push run on `fleet/<topic>` or a ready PR's own run; a draft's fast set doesn't count), a fresh-context Fable (high) reviews its full diff against §5, whatever models built it. If Fable can't be filled, Opus (high) takes the seat, in a run separate from the milestone reviewer's; if neither can, stop and tell Wasim. It posts its verdict on that PR, naming the head it reviewed, and, when the fleet has ledger items, one `Gate check` line. The second line comes from the milestone reviewer on a milestone fleet, otherwise from the orchestrator after its own check against the ledger. Rounds follow the list above, and fixes land on the fleet branch.
- **Milestone fleets** (a fleet with a GitHub milestone and a tracking issue): the milestone review (below) starts at the same time as the fleet review, not after it, in addition to it. The PR into `main` is armed only after both approve with no open Critical/High.
- **Later pushes:** every commit after the head a reviewer reviewed (each verdict names it, the milestone review's too) gets that reviewer's delta check (§7; a round 3 decider's fix needs none) before the PR into `main` is armed, so a fix for one reviewer's finding is also seen by the other.

**Milestone reviews.** A fresh-context Opus (high) reviews a milestone's consolidated PR (a `fleet/<topic>` branch into `main`) as a whole: every issue on the milestone is solved for the user, the visible result matches the mockups and Wasim's calls in the tracking issue (checked against the diff's committed visual baselines, and the live QA reel once posted), nothing in scope is half-done or missing, and the docs and follow-ups are filed. At most 2 rounds (3 in rare cases).

## 5. What to check (in order)

1. Security and isolation: every `/api/*` route is in `routes.ts` and `access-matrix.ts`; no `@test-issuer`, `@eval-trace`, or `@test-controls` path imports; no untrusted input reaching file paths, URLs, or SQL; no secrets or real store logins.
2. Logic and concurrency: race conditions, Durable Object or ledger write serialization, missing union cases, off-by-one errors, diverging client and server state. Look past the diff too: callers, the build and CI, and what happens when a dependency fails.
3. Error handling: no silent `catch` blocks or fallback values (`?? 0`, `|| []`) that hide upstream bugs; no leaked stack traces.
4. Check integrity: if the PR edits, skips, or deletes an existing test, lint rule, visual baseline, or workflow, the PR body must explain why. Reject weakened checks.
5. Schema and prompts: migrations are forward-only and registered in `app/ops/tables/`; prompt edits include committed eval results.
6. Scope and simplicity: the diff delivers what the task asked without unrelated refactors, shallow pass-through abstractions, stripped trust-boundary checks or leftover debug code, and carries no temporary files from the work (handoff notes, scratch files, temporary mockups or screenshots, logs; see "Clean before review" in `AGENTS.md` §5).
7. Lane: the PR's lane is right, and for Lane 3 every ledger item is on the approved ledger.
8. Test value: for every new test, does it protect a behaviour nothing else covers? Is it at the lowest layer that can catch it? Does it pin implementation details instead of behaviour? Does the PR stay inside its area's ratio band (advisory)? Is its title a behaviour, not a review round or issue number? A "missing test" finding must name the behaviour that is untested and the layer it belongs in, or it's a Low nit. Don't ask for one test per comment.

## 6. What to skip and output format

Skip `package-lock.json`, generated build output, and base-owned `ui-base` update files unless they break types, tokens, or tests.

Every finding must cite `file:line`, severity (`Critical`, `High`, `Medium`, or `Low`), and the exact failure mode. Close with a 2-to-4-line "Checked & OK" note naming the riskiest areas inspected and cleared (never a bare "looks good"), plus the `Gate check:` line when the PR has ledger items.

## 7. Merge and ship

Work lands straight into `main` in small PRs, through the merge queue (decision [0028](docs/decisions/0028-merge-lanes-and-merge-queue.md)): `ci`, `pr-gates` and `gate` green, every `e2e`, `unit`, `test-build`, `runner`, `hub`, `ignore-scripts` and `inventory` job a **pass**, or skipped by design for a stated reason: a docs-only PR (the `changes` job says so) or a draft PR (its `e2e` and `test-build` wait for it to be marked ready, `VERIFY.md` §4). Merge only after a ready PR's own run passed every job, the lane's reviews (and live QA, where needed) done; PRs into a fleet follow §4 "Fleet reviews" instead.

- Arming: auto-merge is armed only after that, on that exact head: `gh pr merge <n> --auto --match-head-commit <sha>` (the merge queue sets the method). Before any later push, run `gh pr merge <n> --disable-auto` and push. To re-arm: CI green on the new head, and one of the lane's reviewers (on a fleet's PR, the reviewers §4 names) checks only the commits since the reviewed head (a delta check, not a new round) and finds no new Critical/High; for Lane 4, the gate also shows the approval carried over (§3). A fix pushed by the round 3 decider needs no delta check: its call is final. Lane 1 needs only CI.
- Never update a branch from `main` just to merge; the queue tests each PR on top of `main`.
- After the merge: the agent that merged watches `deploy.yml` pass on `main` and cleans up its worktrees. If a merge breaks production, roll back as a stopgap, then land a revert PR through the queue (a rollback holds only until the next merge).
- Ship reel: when a milestone changed something a user sees, record the ship reel (`ship.yml`) on its last PR while the PR is still open (it refuses a closed PR), before arming auto-merge. When a milestone's last PR lands, send Wasim one message with the reel (if there is one) plus the next milestone's tracking issue and Gate ledger. It's a review, not a merge gate.
- `fleet/<topic>`: only for work that must land all at once (the tracking issue says so) or a batch Wasim asks to ship together. Reviews: §4 "Fleet reviews". Feature PRs merge into `fleet/<topic>` with merge commits; never retarget a fast-path `fleet/**` PR directly to `main` without triggering full CI; the final PR into `main` needs the ship reel (when the milestone has one, as above) and Wasim's yes on its content (the `wasim-approved` label, which survives pushes that touch no Lane 4 item).
