# AGENTS.md - Inhouse

## 1. What this repo is

Inhouse is a React 19 single-page app served by Cloudflare Workers for brand operations. It ships a demo build on invented sample data and a product build backed by a Cloudflare Worker, Durable Objects, D1, R2, a container runner, and an isolated connector hub.

## 2. Repo guides (read when relevant)

This file stays short on purpose (CI holds it to a byte budget). The root guides are the files below; load the matching guide before acting in its area:

- `VERIFY.md`: how to boot, seed, run every test suite, and run live QA / visual proof.
- `REVIEW.md`: merge lanes, the Lane 4 list (Wasim's OK), the Gate ledger, severity rules, the review cap, the PR review workflow, and merging and auto-merge (always read from `main`).
- `DESIGN.md`: design bar, `ui-base` tokens, dark mode, components, and UI copy rules.
- `FEATURE_MAP.md` (index) and `docs/features/` (one file per area): every screen, flow, selector, expected behavior, E2E spec coverage, and known gaps. Read the area's file before changing a UI screen, user flow, or E2E spec; update its `Expected`, `Covered`, or `Gaps` lines in the same PR for any user-facing change.
- `ROADMAP.md`: the themes in order (Now, Next, Later, Done). `docs/backlog.md`: the one list of open fixes, bugs and deferred findings.
- Deep reference lives in `docs/` only (read only when working in that area); `docs/README.md` indexes it: architecture, data map, runbooks, how CI runs (`docs/ci.md`), decisions, active plans (`docs/plans/`) and finished ones (`docs/history/`). Do not add extra guide files to the repo root.
- Global overrides: this repo intentionally has no `.agents/skills/verify` directory (`VERIFY.md` and `FEATURE_MAP.md` replace it; do not recreate it). `REVIEW.md` and Section 5 below set the review lanes and round limits here, over any global review skill.

## 3. Stack and layout

React 19, TypeScript, Vite, Tailwind v4, shadcn/ui on Radix, zustand, Cloudflare Workers, Playwright, Vitest with fast-check, oxlint. Node 26 (`app/.nvmrc`), npm.

- `app/src/`: SPA code. `agent/` holds the `AgentClient` seam, mock client, and `http/` real client. `ui/` holds app wrappers; `components/ui/` is base-owned.
- `app/shared/`: zod schemas and shared types for everything the client and server exchange.
- `app/server/`: product Worker (auth, D1 layer, API handlers, Durable Objects, migrations, prompts).
- `app/hub/` and `app/runner/`: standalone packages with their own `package.json` and test suites.
- Packs (M7): a pack is three sibling folders under one id, `app/shared/packs/<id>/` (data), `app/server/packs/<id>/` and `app/hub/packs/<id>/`. Files directly in each `packs/` folder are the registries. Core code imports registries only, never a file inside a pack, and a pack never imports a registry (oxlint `no-restricted-imports`; tests and `testing/` folders are exempt). Cross-pack imports between pack ids are not lint-enforced yet (deferred until a second real pack).
- `app/e2e/`, `app/evals/`, `app/ops/tables/`: Playwright specs, eval harness, and storage registry.

## 4. Commands

Run in `app/` unless noted. Ports, env flags, and sandbox commands are in `VERIFY.md`; which CI job runs what is in `docs/ci.md`.

**Where checks run (the laptop rule; the other guides point here):** on Wasim's laptop (a 16 GB Mac), run only the light checks (typecheck, lint, unit and property tests, hub and runner unit tests), through `~/.agents/tools/light-lock.sh` so parallel sessions don't run out of memory. Builds (the Worker and hub bundles included), bundle guards, E2E, a11y, visual baselines, Docker, the product and test-build projects, and screenshots or live QA run in GitHub CI on the PR (or on the PR's preview or sandbox deploy), never locally. Read results from the CI logs and artifacts. Cloud and CI runners may run everything and skip the locks. The one exception on the laptop: `npm run dev` only when Wasim asks to see the app on localhost, through `~/.agents/tools/heavy-lock.sh`.

- Dev (laptop only when Wasim asks): `npm run dev` (port 5173)
- Typecheck and lint (local): `npm run typecheck && npm run lint`
- Unit and property tests (local): `npm run test:unit` (Vitest + in-process workerd)
- Hub and runner unit tests (local): `cd app/hub && npm run typecheck && npm run test:node`; `cd app/runner && npm test`
- Builds (CI): `npm run build` (demo), `npm run build:product`, `npm run build:product-test`, `npm run build:product-eval`
- Bundle and config guards (CI): `node scripts/check-product-build.mjs`, `node scripts/check-hub-build.mjs`, `node scripts/check-hub-config.mjs wrangler.hub.jsonc`
- E2E, a11y and visual (CI): the four `e2e (n/4)` jobs split the default Playwright projects (desktop, phone-smoke, visual-desktop, a11y, and the diagram specs in Firefox and WebKit), and `e2e (3/4)` also builds the product and runs the `product` project; the phone projects are frozen and run only with `PHONE=1` (decision 0031); baselines update through `baselines.yml`. To re-check only some tests in CI, dispatch `targeted.yml` (`VERIFY.md` §4)

## 5. How work lands here

Work end to end without check-ins on routine steps. Use one strong model by default; fan out subagents only when a task cleanly splits into independent files. Fleet repo: no: `fleet/<topic>` is only an integration branch name here (`REVIEW.md` §7), and nothing merges with `--admin`.

1. Branch and commits: always work on a feature branch (never commit or push directly to `main`). Use conventional commits. Every non-merge commit must end with a trailer-only last paragraph containing `Verified: <what you ran>` (no blank line between trailers; `.githooks/commit-msg` enforces this locally after `npm install` in `app/`, and `pr-gates` enforces it in CI).
2. Build and prove: keep edits surgical, fail loud, and keep code **simple, not simpler** (fewest concepts, layers and branches; prefer deep modules over shallow pass-throughs; never strip trust-boundary validation, auth checks, strict types, error propagation or handling for states real data can produce). **Ambition goes into depth, not size:** deliver the sharpest, cleanest version of exactly what was asked, and put bigger out-of-scope ideas in a short "Ideas not done" note at the end instead of the diff. Run the light checks locally before opening a PR, let CI run the heavy suites, and do targeted live QA on the PR's preview or sandbox deploy before merge (`VERIFY.md`). Never silence errors or weaken an existing check to make a change pass. Update the area's `docs/features/` file for any user-facing change. When a plan's build lands, the same PR (or the docs PR right after it) marks its theme Done in `ROADMAP.md`, with links to the plan and the merge PR, and updates the feature map. A finding you don't fix in the PR goes in `docs/backlog.md`, never only in a gitignored note. Re-runs follow `VERIFY.md` §4 (narrow to fix, wide to prove, once; never a full CI run to prove a small fix). Paid evals still need Wasim's OK on the cap.
3. Clean before review: before asking for review (and again before merge), remove what only served the work on this branch: handoff notes, scratch files, temporary mockups and screenshots, logs, debug code, and work-in-progress notes or TODOs this branch added. Temporary material lives in gitignored `verify/<branch>/` or outside the repo, never in a commit. What stays is what the base branch needs: code, tests, baselines, feature map and docs updates, plans and the active multi-PR tracker, design references a plan or doc links to, decision records, and committed eval results. A finished multi-PR tracker moves to `docs/history/`. Run `git diff --name-status <base>...HEAD` against the PR's base branch and drop any file that doesn't belong.
4. Review by lane: follow `REVIEW.md` on `main`. Lane 1 (Low) needs no separate reviewer. Lane 2 (Normal) gets 1 fresh-context review. Lane 3 (High) gets the reviewers for the builder's model (`REVIEW.md` §2: Opus, Neon and Sonnet; Fable 5.2 only for escalation and milestone reviews). Only Lane 4 items (the referee, the rules, secrets and trust boundaries, money and irreversible steps, the plan) need Wasim's OK; batch them, and send blockers at once. Reviews stop at 3 rounds (`REVIEW.md` §4).
5. Stuck rule: if a check or bug fails twice (for CI, 1 fix push or re-run = 1 round per check; CI environment config is Lane 4), escalate once to **Fable 5.2 (high)** (or **Gemini 4 Carbon** if Fable is unavailable). If it still fails, stop and send Wasim a short plain report (what failed, what you tried, why it is stuck, user impact).
6. Merge and ship: work lands straight into `main` in small PRs through the merge queue (decision 0028). The merge steps live in one place, `REVIEW.md` §7: the checks that must pass, arming auto-merge on the exact head, rollback, the ship reel and `fleet/<topic>` branches. The agent that merged watches `deploy.yml` pass on `main` and cleans up its worktrees.
7. Audits: an auditor (read-only) gives every finding its root cause (file and line), a concrete proposed fix and the test that proves it, and saves its report as its own file in gitignored `verify/audits/` (`<date>-<topic>-<auditor>.md`, listed in that folder's `README.md`); raw reports stay there. Each audit round gets one plan and tracker (`<date>-<topic>-plan.md`) that turns the reports into numbered items with status, builder, PR and verification. Once Wasim approves it, the plan is committed to `docs/plans/` (to `docs/history/` when the round ends), unless it holds security detail (an open weakness, a way past a check, a live leak): that one goes to the private ops repo. Items still open when the round ends go in `docs/backlog.md`. The implementer isn't bound by a proposed fix: when it thinks one is wrong or weaker than another way, it asks that auditor in a new review task (the finding, the proposed fix, its objection and its alternative), they settle the fix, and the tracker records what was agreed and why.

## 6. Repo invariants (do not break)

- Auth boundary: every `/api/*` route passes through Access JWT, Origin check, `server/routes.ts`, and `server/access-matrix.ts`.
- One door, two roles (decision 0032): one host and one Access app per brand, and a person is a Member or an Admin. No other actor, role, host or sign-in exists. Chats are private to each person, Admins included; our own people are ordinary Admins.
- Build isolation: import the test issuer only as `@test-issuer`, eval trace only as `@eval-trace`, and test controls only as `@test-controls`. Never import them by file path.
- Never-collapse boundaries: simplification passes (such as the global `simplify-pass` skill) preserve `server/routes.ts`, `server/access-matrix.ts`, pack registries directly in `app/{shared,server,hub}/packs/`, the build-isolation aliases above, the D1 storage layer, and Durable Object classes required by Cloudflare Workers.
- Comments: explain why, not what. No PR numbers, review rounds, plan item ids or audit section references in code or test comments; they belong in the commit message. Licences and tool pragmas stay.
- Secrets and environment: keep account IDs, hosts, store logins, and secrets out of this repo. Never run bare `env`, `printenv`, or `set` in shell commands (pass env vars inline instead so session tokens never print to logs).
- Data and migrations: sample data stays 100% invented. Migrations in `app/server/migrations/` are forward-only (never drop or rename in the release that stops using a column). Register every new D1 table, DO store, or R2 prefix in `app/ops/tables/`.
- Hub isolation: code bundled into `app/hub/` from outside it (such as `app/test/upstreams/`) imports no npm packages. The hub never exposes a public route.
- Prompts and evals: eval results are versioned and never deleted. Any edit to `app/server/prompt/`, or to pack prompt text (an operation entry's `promptWords`, a routine prompt under `app/server/packs/*/routines/`), runs the eval suite and the morning-check set (`VERIFY.md`) and commits the results files.
- CI and deploys: never enable GitHub Actions cache in workflows (if adding `packageManager` or `devEngines.packageManager` to `app/package.json`, add `package-manager-cache: false` to every `setup-node` step first). Candidate deploys go to the separate sandbox account only; nothing from `fleet/*` deploys to house or a brand account. Never deploy production from a laptop (`deploy.yml` owns production; brand releases run from the private ops repo).
