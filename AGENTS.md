# AGENTS.md - Inhouse

## 1. What this repo is

Inhouse is a React 19 single-page app served by Cloudflare Workers for brand operations. It ships a demo build on invented sample data and a product build backed by a Cloudflare Worker, Durable Objects, D1, R2, a container runner, and an isolated connector hub.

## 2. Repo guides (read when relevant)

This file stays short on purpose (CI holds it to a byte budget). The root guides are the files below; load the matching guide before acting in its area:

- `VERIFY.md`: how to boot, seed, run every test suite, and run live QA / visual proof.
- `REVIEW.md`: merge lanes, the Lane 4 list (Wasim's OK), the Gate ledger, severity rules, the review cap, the PR review workflow, and merging and auto-merge (always read from `main`).
- `DESIGN.md`: design bar, `ui-base` tokens, dark mode, components, and UI copy rules.
- `FEATURE_MAP.md` (index) and `docs/features/` (one file per area): every screen, flow, selector, expected behavior, E2E spec coverage, and known gaps. Read the area's file before changing a UI screen, user flow, or E2E spec; update its `Expected`, `Covered`, or `Gaps` lines in the same PR for any user-facing change.
- Work lives in GitHub issues: the pinned Roadmap issue (#1317) orders the `theme` issues; open fixes, bugs and findings are `backlog` issues.
- Deep reference lives in `docs/` only (read only when working in that area); `docs/README.md` indexes it: architecture, data map, runbooks, how CI runs (`docs/ci.md`), decisions and history (`docs/history/`). Do not add extra guide files to the repo root.
- Global overrides: this repo intentionally has no `.agents/skills/verify` directory (`VERIFY.md` and `FEATURE_MAP.md` replace it; do not recreate it). `REVIEW.md` and Section 5 below set the review lanes and round limits here, over any global review skill.

## 3. Stack and layout

React 19, TypeScript, Vite, Tailwind v4, shadcn/ui on Radix, zustand, Cloudflare Workers, Playwright, Vitest with fast-check, oxlint. Node 26 (`app/.nvmrc`), npm.

- `app/src/`: SPA code. `agent/` holds the `AgentClient` seam, mock client, and `http/` real client. `ui/` holds app wrappers; `components/ui/` is base-owned.
- `app/shared/`: zod schemas and shared types for everything the client and server exchange.
- `app/server/`: product Worker (auth, D1 layer, API handlers, Durable Objects, migrations, prompts).
- `app/hub/` and `app/runner/`: standalone packages with their own `package.json` and test suites.
- Packs: a pack is three sibling folders under one id, `app/{shared,server,hub}/packs/<id>/`. Files directly in each `packs/` folder are the registries. Core code imports registries only, never a file inside a pack, and a pack never imports a registry (oxlint enforces both; tests and `testing/` folders are exempt) or another pack (not enforced yet).
- `app/e2e/`, `app/evals/`, `app/ops/tables/`: Playwright specs, eval harness, and storage registry.

## 4. Commands

Run in `app/` unless noted. Ports, env flags, and sandbox commands are in `VERIFY.md`; which CI job runs what is in `docs/ci.md`.

**Where checks run (the laptop rule; the other guides point here):** on Wasim's laptop (a 16 GB Mac), run only the light checks (typecheck, lint, unit and property tests, hub and runner unit tests), through `~/.agents/tools/light-lock.sh` so parallel sessions don't run out of memory. Builds (the Worker and hub bundles included), bundle guards, E2E, a11y, visual baselines, Docker, the product and test-build projects, and screenshots run in GitHub CI, never locally; live QA drives Aside against a deployed URL (`VERIFY.md` §5). Read results from the CI logs and artifacts. Cloud and CI runners may run everything and skip the locks. Before a push, on the laptop and in the cloud alike, run only the short set in `VERIFY.md` §4; CI runs the rest. The one exception on the laptop: `npm run dev` only when Wasim asks to see the app on localhost, through `~/.agents/tools/heavy-lock.sh`.

- Dev (laptop only when Wasim asks): `npm run dev` (port 5173)
- Typecheck and lint (local): `npm run typecheck && npm run lint`
- Unit and property tests (Vitest + in-process workerd): `npx vitest run <files>` for what you changed (local), `npm run test:unit` for all of them (CI)
- Hub and runner, for what you changed (local; CI runs all of it): `cd app/hub && npm run typecheck && npm run test:node -- <files>`; `cd app/runner && npm run typecheck && npx vitest run <files>`
- Builds (CI): `npm run build` (demo), `npm run build:product`, `npm run build:product-test`, `npm run build:product-eval`
- Bundle and config guards (CI): `node scripts/check-product-build.mjs`, `node scripts/check-hub-build.mjs`, `node scripts/check-hub-config.mjs wrangler.hub.jsonc`
- E2E, a11y and visual (CI): the `e2e (n/8)` and `visual` jobs; the `visual` patch or `baselines.yml` updates baselines; phone projects are frozen, run only with `PHONE=1` (decision 0031). To re-check only some tests in CI, dispatch `targeted.yml` (`VERIFY.md` §4)

## 5. How work lands here

Work end to end without check-ins on routine steps. Build it yourself or start workers, and pick each one's model and effort: that's your call (`REVIEW.md` §2 has the limits for reviewers). You own the result either way. Nothing merges with `--admin`.

1. Branch and commits: always a feature branch, never `main`. Conventional commits. Every non-merge commit ends with a trailer-only last paragraph containing `Verified: <what you ran>`, with no blank line between trailers (`.githooks/commit-msg` locally, `pr-gates` in CI).
2. Build and prove: surgical edits, fail loud, **simple, not simpler** (fewest concepts, layers and branches; never strip trust-boundary validation, auth checks, strict types, error propagation or handling for states real data can produce). **Ambition goes into depth, not size:** bigger ideas go in an "Ideas not done" note, not the diff. Never silence an error or weaken a check to make a change pass. A PR that changes something `README.md` or `app/README.md` describes updates it in the same PR. Checks and re-runs follow `VERIFY.md` §4, live QA §5. A finding you don't fix becomes a `backlog` issue (a Low one gets one line on the PR instead), except an open security weakness or a live leak, at any severity: that goes in the private ops repo, and you tell Wasim at once. Paid evals need Wasim's OK on the cap.
3. Clean before review, and again before merge: remove what only served the work (handoff notes, scratch files, temporary mockups and screenshots, logs, debug code, TODOs this branch added). Temporary material lives in gitignored `verify/<branch>/` or outside the repo. Run `git diff --name-status <base>...HEAD` and drop what the base branch doesn't need.
4. Review by lane: follow `REVIEW.md` on `main`. Lane 4 items need Wasim's OK, and a build loop's PRs wait for his pick; batch them, and send blockers at once.
5. Stuck rule: if a check or bug still fails after 2 fix attempts (a re-run that only confirms a failure isn't one; CI environment config is Lane 4), hand it to a different model, then to one Fable round (`REVIEW.md` §4, round 3). If it still fails, leave the PR a draft and send Wasim a short plain report (what failed, what you tried, why it is stuck, user impact).
6. Merge and ship: small PRs straight into `main` through the merge queue, by the steps in `REVIEW.md` §7. The agent that merged watches `deploy.yml` pass on `main` and removes its worktrees.
7. Audits: read-only. Each finding has its root cause (file and line), a proposed fix and the test that proves it. Reports stay in gitignored `verify/audits/`, one file each; one tracking issue per round turns them into numbered items, and what's open at the end becomes `backlog` issues. Security detail (an open weakness, a live leak) never goes in either: it stays in the private ops repo, fixed or not. The implementer isn't bound by a proposed fix: if another is better, it settles that with the auditor in a new review task, and the tracking issue records what and why.
8. Milestones: no plan docs or plan reviews. A GitHub milestone and one tracking issue, then separate PRs into `main` that wait for Wasim's pick (the `build-loop` skill builds them; `ship-loop` merges the picked ones, makes one house release and runs one live QA; decision 0041). There are no fleet branches: work that can't be split is one bigger PR. Visual changes still get mockups. The last PR, or a docs PR right after, ticks its theme in issue #1317 with links, and updates the feature map.

## 6. Repo invariants (do not break)

Each rule, what enforces it, and the gap review still covers by hand. A new enforcer ships with a probe that fails on a real past case and passes on `main`; it fails loud, and an exception goes in that check's own allow file, never in a skip.

| Rule | Enforced by | Gap |
|---|---|---|
| Auth boundary: every `/api/*` route passes through Access JWT, Origin check, `server/routes.ts`, and `server/access-matrix.ts`. | `server/auth/matrix.test.ts` (every row against every principal); `e2e/api/routes.spec.ts` (routes and rows agree, each row has a case in `e2e/api/matrix.spec.ts`); `gate` asks for ledger lines on any change to either file. | A route answered outside `routes.ts`: review. |
| One door, two roles (decision 0032): one host and one Access app per brand, and a person is a Member or an Admin. No other actor, role, host or sign-in exists. Chats are private to each person, Admins included; our own people are ordinary Admins. | `RoleSchema` (`shared/contract/me.ts`) has two roles; `build-support/can-roles.test.ts`. | One host and one Access app per brand live in the ops repo's config: review. |
| Build isolation: import the test issuer only as `@test-issuer`, eval trace only as `@eval-trace`, and test controls only as `@test-controls`. Never import them by file path. | `scripts/check-product-build.mjs` (CI) refuses a product build that carries any of them. | An import by file path that never reaches a product bundle: review. |
| Never-collapse boundaries: simplification passes preserve `server/routes.ts`, `server/access-matrix.ts`, pack registries directly in `app/{shared,server,hub}/packs/`, the build-isolation aliases above, the D1 storage layer, and Durable Object classes required by Cloudflare Workers. | The checks on each boundary above, and oxlint's pack import rule. | A pass that merges them while keeping the tests green: review. |
| Comments: explain why, not what. No PR numbers, review rounds, plan item ids or audit section references in code or test comments; they belong in the commit message. Licences and tool pragmas stay. | `scripts/check-comment-ids.mjs` in `pr-gates`, on comment lines a PR adds to code under `app/` (a moved line passes), so that count can only go down. | About 1,300 older comment lines still carry ids; comments outside `app/` code; "why, not what": review. |
| Secrets and environment: keep account IDs, hosts, store logins, and secrets out of this repo. Never run bare `env`, `printenv`, or `set` in shell commands (pass env vars inline instead so session tokens never print to logs). | The global bash guard refuses bare `env`, `printenv` and `set` in agent sessions; `scripts/sandbox/workflows.test.mjs` holds the sandbox token's jobs. | An account ID, host or store login in a commit: review. |
| Data and migrations: sample data stays 100% invented. Migrations in `app/server/migrations/` are forward-only (never drop or rename in the release that stops using a column). Register every new D1 table, DO store, or R2 prefix in `app/ops/tables/`. | `ops/tables/completeness.test.ts` (every table, Durable Object class and R2 prefix has an entry); `e2e/support/sample-data.test.ts`; migrations are a Lane 3 path. | That sample data is invented, and forward-only: review. |
| Hub isolation: code bundled into `app/hub/` from outside it (such as `app/test/upstreams/`) imports no npm packages. The hub never exposes a public route. | `hub/index/index.workers.test.ts` (the default export answers 404); `scripts/check-hub-build.mjs` (CI) keeps test code out of the deployable hub. | An npm import in bundled outside code: review. |
| Prompts and evals: eval results are versioned and never deleted. Any edit to `app/server/prompt/`, or to pack prompt text (an operation entry's `promptWords`, a routine prompt under `app/server/packs/*/routines/`), runs the eval suite and the morning-check set (`VERIFY.md`) and commits the results files. | Review. | That the suites ran and their results are committed, and that no result was deleted: review. |
| CI and deploys: never enable GitHub Actions cache in workflows (if adding `packageManager` or `devEngines.packageManager` to `app/package.json`, add `package-manager-cache: false` to every `setup-node` step first). Candidate deploys go to the separate sandbox account only; nothing from `fleet/*` deploys to house or a brand account. Never deploy production from a laptop (`deploy.yml` owns production; brand releases run from the private ops repo). | `scripts/sandbox/workflows.test.mjs` refuses a cache in a job that holds a secret and any other job naming the sandbox environment; `gate` makes any change to a `package.json` `scripts` entry Lane 4, so a deploy script can't be added without Wasim's OK. | A cache in a job without secrets; `wrangler deploy` typed by hand with a person's own login: review. |
| Laptop: light checks only (§4). | `playwright.config.ts` refuses any macOS run without `CI` (listing tests stays allowed); the global bash guard stops workers starting servers or browsers. | A build or dev server started by hand outside the lock. |
| Clean before review (§5.3). | `scripts/check-scratch-files.mjs` in `pr-gates` refuses an added backup, log, swap or Finder file, a macOS baseline, anything under `verify/` or `.claude/worktrees/`, a hand-off or scratch note, and a new file in the repo root. | Debug code and work-in-progress notes inside kept files: review. |
