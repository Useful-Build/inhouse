# REVIEW.md - Inhouse

## 1. How an agent runs a review

Always read this file from `main`, never from the PR branch. Review the full PR once in a fresh context (not worker by worker). When your PR is ready and checks pass, pick its lane below, spawn the fresh-context reviewer(s) via your harness (such as `delegate_task` in T3 Code or a fresh subagent), and point them to this file on `main` plus the PR diff. Reviewers post their verdict on the PR as a comment. Before posting, check each finding against the code at the head you reviewed and drop the ones that don't hold.

Focus on real bugs, security holes, and broken invariants rather than style. When the same class of defect recurs across PRs, fix it at the source (a lint rule, a test, or one bullet here) instead of adding review rounds.

## 2. Lanes

The lane decides how strong the review is and whether Wasim is needed. A mixed diff takes the highest lane it touches. The `gate` check (`.github/workflows/gate.yml`, run from `main`'s code) reports each PR's lane and the Lane 4 items it can see from paths and patterns (§3 items 1 to 3, and ledger items). It can't see Lane 4 items 4 and 5 (money and irreversible steps, the milestone) or tell Lane 1 from Lane 2: those are the author's and the reviewers' call, and a PR with such an item is Lane 4 even when the gate shows Lane 3. Decision [0028](docs/decisions/0028-merge-lanes-and-merge-queue.md).

| Lane | When it applies | To merge | Who merges |
|---|---|---|---|
| 1. Low | Non-policy docs, copy, non-property unit tests outside the paths in §3, tiny scoped fixes | CI green + author self-check | Auto-merge |
| 2. Normal | Everything else: features, UI screens, refactors, prompts, new tests, non-sensitive API or state changes | CI green + 1 fresh-context review (below) with no open Critical/High + screenshots and a `Check on production` line (user-facing) + the area's `docs/features/` file updated | Auto-merge |
| 3. Sensitive | Any Lane 3 path (§3), with no Lane 4 item | CI green + 2 fresh-context reviews (below) with no open Critical/High, each writing `Gate check: on ledger` when the PR has ledger items (§3) | Auto-merge |
| 4. Wasim's OK | Any Lane 4 item (§3) | Everything Lane 3 needs + Wasim's yes, recorded as the `wasim-approved` label | Auto-merge, armed after his yes |

**Reviewers** (decision [0041](docs/decisions/0041-build-loop-then-ship-loop.md)). Versions are in `~/.agents/docs/models/current.md`; the PR names who reviewed it.

- Lane 1: none.
- Lane 2: one Opus, medium effort.
- Lane 3 and 4: one Opus and one Sonnet, both medium effort, at the same time.
- A reviewer starts in a fresh context and wrote none of the PR. It may be the same model as the builder.
- If a reviewer isn't available, the PR waits and the report says so. Don't merge on fewer reviews or swap in another model without Wasim's word.

**A build loop's PRs wait for Wasim's pick.** The `build-loop` skill opens separate PRs into `main` and arms none of them. Once CI and the reviews pass on one head, the PR gets the `ready-to-land` label, and its body names that head. A `gate` that's red only because it waits for the reviewers' `Gate check` lines or for Wasim's OK doesn't hold up the reviews, and one that waits only for his OK doesn't hold up the label: the body lists the Lane 4 items instead. Nobody changes the code to get past that. The `ship-loop` skill shows them to Wasim, he picks in chat, and only then is auto-merge armed (§7). His pick isn't a Lane 4 yes unless the message that asked named the PR's Lane 4 items, and that yes is still recorded as §3 says.

## 3. Lane 3, Lane 4 and the Gate ledger

**Lane 3 paths** (sensitive: a mistake here can send, spend, leak, change store data or change the database): `app/server/egress/`, `app/server/permissions/`, `app/server/outbox/`, `app/server/usage/`, `app/server/notify-slack/`, `app/server/migrations/`, `app/server/routes.ts` and `app/server/access-matrix.ts`, `app/hub/outbox-entry/`, `app/hub/connectors/*/write/`, `app/hub/packs/*/write/`, `app/hub/packs/writes.ts`, `app/server/packs/*/privacy/`, the agent core's guards (`gate.ts`, `admit-model.ts`, `tokens.ts`, `authority.ts`, `write-tools.ts` and `schema.ts` in `app/server/do/brand-agent/`), and any other file that holds a write operation or a host list (ledger items, below). A prompt edit is Lane 2 and still needs its committed eval results (`AGENTS.md` §6). A change elsewhere that weakens a check, or that a reviewer finds touches one of these risks, takes the higher lane.

**Lane 4: Wasim's OK.** A PR is Lane 4 if it touches any of these:

1. The referee: `.github/` (workflows, rulesets), `app/playwright.config.ts`, `app/vitest.config.ts`, lint configs (`app/.oxlintrc.json`), every `tsconfig*.json`, an existing check script in any `scripts/` folder of `app/`, `app/hub/` or `app/runner/`, a change to a `package.json` `scripts` entry (the lint, typecheck and test commands), or any check-weakening change anywhere: a deleted test, a skipped test or suite (`test.skip('title', ...)`, `describe.skip`, a bare `test.skip()`, the same with `.fixme`, `.todo`, `.fail` or `.fails`), a skip whose condition is only the CI flag (`test.skip(!!process.env.CI, ...)`), `// @ts-nocheck`, a lint-disable comment, a raised pixel threshold, timeout or retry count or fewer property runs on an existing test or assertion, or a net loss of tests. A file moved or copied into `app/test-removals/` is Lane 4 whole. A line added to a file there (or to `app/test-removals.txt`, where they went before) is a deleted test, unless the gate pairs it as a rename: the same file at the head has a test with a new title and the same body (the call without its title, read as tokens, so whitespace and comments don't count), no test there can still make the old title, and both are plain (not in a loop, a condition, a helper or a `describe.each`, with any `.each` table written inline). Adding or tightening tests is not Lane 4, and neither is a conditional skip (`test.skip(!phone(page), ...)`, `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)`), which only says where a test runs. Changing an expectation or baseline because planned behavior changed is not check-weakening; the PR body lists each one (§5.4).
2. The rules: `AGENTS.md`, `REVIEW.md`, `VERIFY.md`, `docs/decisions/`. Every edit.
3. Secrets and trust boundaries: `app/scripts/sandbox/` (its token reaches the Cloudflare account), `app/server/auth/`, `app/hub/{signin,crypto,scope,testing}/`, `app/hub/packs/*/{signin,scope,testing}/`, `app/runner/src/guards/`, `app/runner/src/proxy/`, `app/shared/protocol/webfetch-hosts.ts`, `app/shared/security-headers.ts`, `app/public/_headers`, `app/vite.config.ts`, `app/wrangler*.jsonc`, `app/worker/`, backup, restore, retention, export, deletion and teardown jobs in `app/ops/`, and any dependency change, including version bumps and packages a Dockerfile installs (jobs that hold secrets install with `--ignore-scripts`, but they still run packages such as wrangler and vitest, so a bad bump could reach a secret).
4. Money and irreversible steps: paid runs past an approved cap, a migration that isn't purely additive, deploys to a brand or house account, real outbound messages, deleting data.
5. The milestone: a deviation from the approved tracking issue, a ledger item that isn't on the ledger, or a prompt change whose eval results fall below the committed baseline.

**The Gate ledger.** Each milestone's tracking issue lists what it will add that would otherwise need Wasim: routes with their `access-matrix.ts` row, write operations, egress hosts and migrations. Wasim approves the ledger once, with the tracking issue. A PR whose ledger items are all on the approved ledger stays in Lane 3; each Lane 3 reviewer checks that and posts its own PR comment with a line starting `Gate check: on ledger` (or `Gate check: off ledger: <item>`, which makes the PR Lane 4 until that comment is edited). The `gate` check fails a PR with ledger items until two separate comments carry the line: it counts one per comment and ignores `>`-quoted lines, so never paste both verdicts into one comment. Both lines come from the PR's two reviewers, never from the builder or the orchestrator. The gate asks for the lines on any change to `routes.ts`, `access-matrix.ts`, write-operation files or host lists, even a refactor that adds nothing: then write `Gate check: on ledger (no new item)`. The lines cover the PR as a whole: after a push that adds a ledger item, both lines are posted again. Until a tracking issue carries its ledger, an item it names explicitly counts as on the ledger, and the reviewer cites the issue line; anything else is off ledger.

**How to ask Wasim.** Lane 4 items never stop other work: build them, note them, and bring them in one batch (about 10 to 15 open items, or sooner if a batch is ready to merge), in the orchestrator thread. Anything that blocks other work goes to him at once, on its own. Each item: a short plain note (what changed, why, the benefit, your recommendation), options first. His yes is recorded on the PR in this order: (1) add the `wasim-approved` label (to renew a stale approval, remove it and add it again); (2) then post a new comment with an unquoted line `wasim-approved: <full 40-character head SHA he approved>` and his message quoted below it. The gate only accepts a line posted after the label was last added.

**Approval carry-over.** An approval covers the content Wasim approved, not one commit. After a later push, the `gate` check compares the files changed since the approved head; if they hold no Lane 4 item and one reviewer's delta check (§7) finds nothing new, the approval stands. If they do, or the PR's base branch changed after the approval, it's stale: remove the label and ask again.

## 4. Severity, action rules and the review cap

Classify every finding by real user, agent, or system impact:

- Critical / High (blocks merge): breaks a core user or agent flow, shows wrong data or triggers a wrong action, causes security/auth/privacy/money/data-loss risk, or breaks an invariant or check. Each needs a concrete failure scenario (this input or state, that wrong result); without one it's Medium at most.
- Medium (fix if small, otherwise defer): real edge-case bug or non-critical error path that does not break the main flow or cause a wrong user/agent action. Fix in the same pass if small and safe; otherwise log a short follow-up issue and merge. Never a reason for another round.
- Low / Nit (skip / accept): style, naming taste, cosmetic polish, rare edge cases with no wrong action, or speculative refactors. Report at most 2 nits total.
- A problem in code the PR didn't change is a follow-up issue, not a blocker, unless the PR makes it reachable.

**Worth it or not:** a finding needs a change someone would notice or a real risk (a wrong action, lost data, a security or privacy gap). Don't spend a round on a few milliseconds nobody sees, a 0.1 KB size change, or an edge case with no realistic path to a user. Note it in one line as Low and move on. When a change makes the product clearly better (smoother, clearer, safer), accept a small cost in size or speed and say so in the PR.

**Review rounds:**

1. Full review by the lane's reviewers.
2. After the fix, only the reviewer who raised each Critical/High finding checks only the commits since round 1 and confirms their own findings are closed. A new finding is allowed only if it's Critical/High and the fix caused it. Once every reviewer has approved, there are no more rounds. If you think a finding is wrong, reply with `file:line` evidence and its reviewer rechecks it in round 2; you never dismiss a Critical/High yourself.
3. If a Critical/High finding is still open after round 2, Fable gets one round (high effort) with the finding, the diff and both sides' notes. Real: Fable finds the root cause and fixes it, then a fresh Opus checks that fix. Not real: Fable dismisses it with a written reason on the PR. Fable does no other reviews.

**Still open after that:** the PR goes back to draft with a "Not solved" section in its body (what's wrong, what was tried, what the choices are), and the loop's report lists it. Wasim decides. Running out of rounds is never an approval.

If review fixes make a PR much bigger, stop and put the question to Wasim instead of growing it.

**Before a house release,** one fresh-context reviewer reads the PRs that landed since the last house release for one thing: where one PR breaks or contradicts another. It's not a review of all of `main` and not a second review of each PR, though it looks harder at the Lane 3 and 4 ones. Wasim names the model and effort when he picks. A Critical/High is fixed in its own PR, by its lane's rules, before the release; the rest become issues.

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

Work lands straight into `main` in small PRs, through the merge queue (decision [0028](docs/decisions/0028-merge-lanes-and-merge-queue.md)): `ci`, `pr-gates` and `gate` green, every `e2e`, `unit`, `test-build`, `runner`, `hub`, `ignore-scripts` and `inventory` job a **pass**, or skipped by design for a stated reason: a docs-only PR (the `changes` job says so) or a draft PR (its `e2e` and `test-build` wait for it to be marked ready, `VERIFY.md` §4). Merge only after a ready PR's own run passed every job, the lane's reviews done, and Wasim's pick for a build loop's PR (§2).

- Arming: auto-merge is armed only after that, on that exact head: `gh pr merge <n> --auto --match-head-commit <sha>` (the merge queue sets the method). Before any later push, run `gh pr merge <n> --disable-auto` and push. To re-arm: CI green on the new head, and one of the lane's reviewers checks only the commits since the reviewed head (a delta check, not a new round) and finds no new Critical/High; for Lane 4, the gate also shows the approval carried over (§3). Fable's round 3 fix gets the fresh Opus review (§4) as its delta check. Lane 1 needs only CI.
- Never update a branch from `main` just to merge; the queue tests each PR on top of `main`.
- After the merge: the agent that merged watches `deploy.yml` pass on `main` and cleans up its worktrees. If a merge breaks production, roll back as a stopgap, then land a revert PR through the queue (a rollback holds only until the next merge).
- Ship reel (`ship.yml`): only when Wasim asks. The live QA reel from house is the usual recording.
