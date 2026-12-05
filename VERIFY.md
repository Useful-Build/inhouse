# VERIFY.md - Inhouse

## 1. Verification principle

Never call a change done from reading code alone. Prove it by running the real app and automated checks, and report the exact commands and outputs. If you skipped a check, say which one and why. When a bug escapes, add a test or lint rule so it cannot return.

## 2. What tests to write

- E2E tests first: drive real user flows in Playwright with `retries: 0`, `forbidOnly` enforced in CI (`!!process.env.CI`), and zero fixed sleeps (`waitForTimeout` is banned by lint; use web-first assertions or `page.clock`). Update `FEATURE_MAP.md` for any user-facing change.
- Property tests (`fast-check`): for parsers, reducers, storage round-trips, and state logic, define invariants and failure modes before coding instead of writing trivial after-the-fact unit tests.
- Differential tests: when migrating a system or swapping a mock for a real implementation, run old and new on the same inputs and diff the outputs.

The test map (where each kind runs; decision 0028). Catch each bug at the lowest group that can catch it:

| Group | What | Where |
|---|---|---|
| A. Laptop checks | Typecheck, lint (oxlint + the house scripts), unit tests, property tests and server tests in workerd: all one command, `npm run test:unit`; plus the hub and runner unit tests | Laptop (light lock) and CI |
| B. Build tripwires | Bundle budget, product build scan, hub bundle and config checks, config refusals, fresh-install migrations, the runner image and its guard probes | CI |
| C. Browser and API | Demo app projects (`desktop`, `phone-smoke`, `visual-desktop`, `a11y`, `product`; the phone projects are frozen, set `PHONE=1` to run them) and the test build (`api`, `real-desktop`, `smoke`, the contract suite on the real client) | CI |
| D. Real world | Sandbox deploy, deploy smoke, hourly monitor, nightly live checks, evals (fake target free; paid needs Wasim's OK on the cap) | Cloud |

## 3. Booting and driving Inhouse

The build, preview and Playwright commands below run in GitHub CI and on cloud runners, not on Wasim's laptop (see §4 and §6). The one exception: `npm run dev` (through `~/.agents/tools/heavy-lock.sh`) when Wasim asks to see the app on localhost. Run all commands in `app/`. Override `E2E_PORT` (default 5193), `E2E_PRODUCT_PORT` (5194), or `E2E_TEST_BUILD_PORT` (8787) in parallel worktrees so ports never clash. Note that `vite build --mode product*` skips `tsc`, so always run `npm run typecheck` too. Never run a demo build and a product build (or a preview) concurrently in the same checkout.

- Demo app: `npm run dev` (port 5173, demo switches on; on the laptop only when Wasim asks), `npm run preview` (Vite default port 4173), or `npm run build && npx vite preview --port 5193 --strictPort` (matches Playwright's default `E2E_PORT`; open `http://localhost:5193/?demo#/today` for Stage and Scenario controls). Routes are hashes (`#/today`, `#/library`, `#/approvals`, `#/routines`, `#/activity`, `#/tools`, `#/skills`, `#/usage`, `#/settings/<tab>`, `#/chats/all`, `#/chats/<id>`). Specs seed state via `fx.seed({ stage, scenario, theme, demo })` in `app/e2e/support/fx.ts`, never raw `localStorage`.
- Product build check (CI's `e2e (3/4)` job): run `npm run build` (demo), `npm run build:product`, `npm run build:product-test`, and `npm run build:product-eval`, scan with `node scripts/check-product-build.mjs`, then run `E2E_PRODUCT=1 E2E_PREBUILT=1 npx playwright test --project=product`.
- Test build (Worker + hub; CI's `test-build` job runs it, not the laptop): `npm run build:product-test`, then `E2E_TEST_BUILD=1 npx playwright test --project=api --project=real-desktop`. Starts a fresh migrated/seeded local D1 (`.wrangler/test-build`) and the connector hub on recorded Shopify fixtures (`app/test/upstreams/shopify/`, no real store login). Origins: `http://brand.localhost:<port>` and `http://inhouse.localhost:<port>`. Outside Playwright: `node e2e/support/test-build/serve.ts -- <command>`.
- Container features (chats, routines, evals): local test build cannot run container Bash. Deploy to sandbox via `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha>` (this repo, GitHub's hosted runners; PRs run in parallel). By default it runs the agent set after drain and warm-up: every `e2e/api` and `e2e/real` spec that calls `needsContainer()` or `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)`, found at the PR head (minus `brand-skills`, whose container block skips on a deployed build); write a new deploy-only gate in one of those two forms, or the run fails. Only `-f full=true` equals the old ops run; `-f only="api/runs.spec.ts real/socket-csp.spec.ts"` narrows it, `-f full=true` runs every api and real spec, `-f specs=false` only deploys. It sets `E2E_TEST_BUILD_REMOTE=1`, `BASE_URL`, `TEST_BUILD_INHOUSE_URL` and `TEST_ISSUER_PRIVATE_JWK_FILE` itself; don't run them from the laptop. `sandbox-test-deploy-cleanup.yml` deletes the deployment when the PR closes. After a failure, dispatch again rather than re-running. Ship recordings and the morning check still run from the ops repo (`gh workflow run test-deploy -R Useful-Build/inhouse-ops -f pr=<N> -f sha=<full-sha> -f containers=true [-f ship_spec=<file>]`); don't dispatch both repos for the same PR at once. Paid real-model runs require Wasim's OK.

## 4. Checks by change type

On the laptop, run only the light checks. Everything heavier runs in GitHub CI on the PR: push, then read the results from the CI logs and artifacts.

- Any TS, app, or server code (local): `npm run typecheck && npm run lint && npm run test:unit`
- UI screen or component (CI): the `desktop`, `phone-smoke`, `visual-desktop` and `a11y` Playwright projects run inside the four `e2e (n/4)` jobs (one quarter each). For visual proof, see §5. Update Linux baselines only through `baselines.yml`, and only for intentional changes after inspecting every changed PNG (never commit `-darwin.png`).
- Builds, bundle guards, product and test-build projects (CI): never run locally. Every `e2e` job runs the demo build; `e2e (1/4)` also runs typecheck, lint and `check-bundle.mjs`, `e2e (3/4)` the product, test and eval builds, `check-product-build.mjs` and the `product` project, and `e2e (4/4)` the unit suite; the `test-build` job runs the `api`, `real-*` and `smoke` projects; the `hub` job runs the hub bundles and their guards.
- Hub or runner (local, light): `cd app/hub && npm run typecheck && npm run test:node` (plus `cd app && node --test scripts/check-hub-config.test.mjs`); `cd app/runner && npm test && npm run typecheck && npm run check:zod`. In `app/hub/`, `npm run test:workers`, `npm run bundle`, and `npm run bundle:test`, plus `check-hub-build.mjs` and `check-hub-config.mjs` in `app/`, run in CI's `hub` job (or under the heavy lock), not locally.
- Docs-only PRs: when every changed file is a `.md` outside `app/` and `.github/` that no code in `app/` names by path, CI's `changes` job skips every suite and `ci` passes in about a minute (the PR has no preview).
- Fleet PRs: a PR into `fleet/<topic>` runs only CI's `fast`, `hub`, `runner` and `ignore-scripts` jobs; `e2e` and `test-build` are skipped. The heavy suites run on the push to `fleet/<topic>` (each merge) and on the final `fleet/<topic>` PR into `main`.
- Prompts and evals:
  - Eval harness: dry run with `node evals/run.ts --target fake --out <dir>` (no model, no cost). Real runs (`--target product --paid --budget <usd>`) require Wasim's OK; commit results under `app/evals/results/`.
  - Morning-check set: run `node evals/morning-check/run.mjs --target <origin> --out-dir evals/morning-check/results --sha <git-sha> --issuer-key-file <key> --aud <aud>` with `INHOUSE_EVAL_D1_NAME`, `INHOUSE_EVAL_WRANGLER_CONFIG`, and `CF_SANDBOX_ACCOUNT_ID` inline (see `run.mjs` header; `--cases` is `partial`, never a pass). Commit results in `app/evals/morning-check/results/<date>-<sha>.json`. After squash into `main`, re-run against the eval brand (bounded by its $40 spending cap).
- Release smoke (read-only, CI): CI's `test-build` job runs `E2E_TEST_BUILD=1 npx playwright test --project=smoke` on every PR into `main`. Against a live release it runs from the ops repo or another CI runner, never the laptop, with `SMOKE_BASE_URL=<url>` and the Access service-token env vars (`SMOKE_CLIENT_ID`, `SMOKE_CLIENT_SECRET`, `MONITOR_CLIENT_ID`, `MONITOR_CLIENT_SECRET`).

### Re-runs: narrow to fix, wide to prove, once

The full suite is the proof, and it runs once, on the final commit, started by the pipeline: the PR's own required run, the merge queue's run, or the push to `fleet/<topic>`. Never dispatch a full `ci` run to prove a small fix.

1. While coding, run only what you touch: `npx vitest run <file>`, `-t "<name>"`, or `npx vitest related <changed files> --run` (static imports only, so it's for speed, never the final word).
2. Before every push, run the full light set once (`npm run typecheck && npm run lint && npm run test:unit`, plus hub or runner if touched). Put the `Verified:` trailer in before the first push; never push an empty commit just to fix it.
3. Push once, with every fix batched. Don't push while a CI run on the branch is still going and nothing has failed yet (each push cancels it; the global push guard enforces this). Watch with `gh pr checks <n> --watch --interval 30 --fail-fast` as one background command, so the first failed job wakes you. Never poll GitHub in a loop without a sleep: every agent shares one account's API limit.
4. When something fails, read it first (`gh run view <id> --log-failed`, the Playwright report and trace in the `playwright-*` artifact), then sort it by facts:
   - Infra: the job produced no test results (cancelled, time limit, install or runner failure). `gh run rerun <id> --failed` once (it re-runs the whole job). The sandbox refuses re-runs: dispatch it again with `only=`. If a job sits within 15% of its time limit on green runs, fix the split instead of re-running.
   - Real: the failed tests fail again on the same commit in a targeted run with `repeat_each=5` (mixed results count as real). For a Vitest failure (unit, property, server), repeat the file 5 times on the laptop (`npx vitest run <file>` through the light lock); for the CI-only contract suite on the real client, which `targeted.yml` doesn't cover yet (#466), the one failed-job re-run is the repeat. Fix every failure from that run, push once, and start a targeted run on the new commit at the same time as the PR's own run.
   - Flaky: the failed tests pass 5 of 5 on the same commit. Re-run the failed job once and open an issue with the test name and run link. Never add retries and never edit the test to pass. A second flake of the same test within 7 days is fixed that day in its own PR (prove the fix with `repeat_each=20`).
5. Targeted runs in CI: `gh workflow run targeted --ref <branch> -f project=<project>` with `-f failed_run=<run id>` (re-runs exactly that run's failures with `--last-failed`), or `-f specs="<paths under app/e2e>"` and `-f grep="<name>"`, plus `-f repeat_each=<n>` (at most 20). It's never a required check; it replaces extra full runs, never the full run. Watch it with `gh run watch <id> --interval 30 --exit-status` in the background (dispatched runs don't notify).

A full run before merging a fleet PR (or a sandbox `full=true`) is right only when the diff touches shared plumbing a narrow run can't vouch for: `playwright.config.ts`, `vitest.config.ts`, `e2e/support/`, `e2e/states.ts`, `vite.config.ts`, `app/shared/` schemas, migrations, `wrangler*.jsonc`, lockfiles, the Playwright image, `app/test/upstreams/`, sample data, or design tokens and global CSS. The sandbox runs the agent set by default and `full=true` once on a milestone's final commit.

## 5. Targeted live QA, visual proof, and milestones

- Targeted live QA (every user-facing or agent-behavior PR, before merge): run the PR itself on its Workers Preview deployment URL (or the PR sandbox deploy for container/agent behavior), never a local build, and exercise the exact flow or bug you changed like a real user. Confirm it works end to end before merging to `main`, and note the proof in the PR or report (for example: `Live QA: PASS - reproduced X, verified fix works on Y`). No separate QA subagent is needed.
- Visual proof (UI changes): every CI run that isn't cancelled uploads its Playwright output as the `playwright-shard-<n>` and `playwright-test-build` artifacts. On a green run the shard artifacts hold the named screenshots specs take of the screens they test (`page.screenshot` into `outputPath`, mostly light, at the spec's width); `playwright-test-build` holds reports only. On a failing run both also hold the failure screenshots, traces and videos. Fix any clipping, overflow, contrast, or wrapping issue you find in these:
  - Any UI change: download the `playwright-shard-<n>` artifacts and inspect the screenshots of the screens you changed. For every state in light and dark at 1440px (phone is frozen, [decision 0031](docs/decisions/0031-desktop-first-phone-frozen.md); `phone-smoke` is its only check), use the visual baselines below (`visual.spec.ts` covers each state in both themes).
  - Intentional UI change: run `gh workflow run baselines --ref <branch>`. It uploads the new Linux PNGs as the `visual-baselines` artifact. Download them into `app/e2e/visual.spec.ts-snapshots/`, look at each one and commit them. Then inspect each changed PNG in the PR's file view (GitHub shows before and after).
  - Failing run: inspect the expected, actual and diff images in the same artifacts.
  - Flow check: use the PR's Workers Preview URL (the demo build, deployed by `preview.yml` after `ci` passes). For product or container behavior, use the ops-repo sandbox deploy (§3).
  - Animated transitions: check frame by frame, not with spaced screenshots. Run `gh workflow run motion --ref <branch>` (no inputs); it records 30 fps video and per-frame JSON at desktop (the 390px loop runs only with `PHONE=1`) and uploads them as the `motion` artifact, even on failure.
  - Keep any artifacts you download in gitignored `verify/<branch>/`.
- Milestone QA only: reserve full multi-screen acceptance checklists and `ship.yml` video recordings (`gh workflow run ship -f pr=<n> -f spec=<file>`) for major milestone releases or big features, not everyday PRs.

## 6. Local machine guardrails

Wasim's laptop (a 16 GB Mac) runs only light checks (`typecheck`, `lint`, `test:unit`, hub and runner unit tests), through `~/.agents/tools/light-lock.sh` so parallel sessions don't run out of memory. Heavy jobs (builds, the Worker and hub bundles, Playwright, Docker, visual baselines, QA screenshots) run in GitHub CI, never on the laptop. The one exception: a dev server (through `~/.agents/tools/heavy-lock.sh`) when Wasim asks to see the app on localhost. Cloud and CI runners run everything and skip the locks.
