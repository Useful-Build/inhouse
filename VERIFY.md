# VERIFY.md - Inhouse

## 1. Verification principle

Never call a change done from reading code alone. Prove it by running the real app and automated checks, and report the exact commands and outputs. If you skipped a check, say which one and why. When a bug escapes, add a test or lint rule so it cannot return.

## 2. What tests to write

- E2E tests first: drive real user flows in Playwright with `retries: 0`, `forbidOnly` enforced in CI (`!!process.env.CI`), and zero fixed sleeps (`waitForTimeout` is banned by lint; use web-first assertions or `page.clock`). Update the area's `docs/features/` file for any user-facing change.
- Property tests (`fast-check`): for parsers, reducers, storage round-trips, and state logic, define invariants and failure modes before coding instead of writing trivial after-the-fact unit tests.
- Differential tests: when migrating a system or swapping a mock for a real implementation, run old and new on the same inputs and diff the outputs.

Test rules (a test is code someone has to read, run and fix, so each one earns its place):

- One test per behaviour, at the lowest layer that can catch it. Don't repeat a unit or API case in Playwright.
- Extend an existing property or case table before adding a new example test. A bug fix adds one regression case, not a new file.
- Name a test after the behaviour. A review round, a severity or an issue number goes in the commit message, never in the title.
- Don't test a fake beyond one conformance check per fake.
- No wall-clock assertions (`performance.now()`, `Date.now()`, elapsed-time limits). Use a fake clock or an operation count; a timed scaling check belongs in the deep tier.
- Property tests take their run counts from the tier resolver in `shared/testing/prop-runs.ts` (`runs(tier)`), not a hard-coded number.
- Don't write a source-text scan as a test when an oxlint rule can do the job.
- A bug fix shows its regression test failing on the old code (say how in the PR body or the `Verified:` trailer), then passing with the fix.

The test map (where each kind runs; decision 0028). Catch each bug at the lowest group that can catch it:

| Group | What | Where |
|---|---|---|
| A. Laptop checks | Typecheck, lint (oxlint + the house scripts), unit tests, property tests and server tests in workerd: all one command, `npm run test:unit`; plus the hub and runner unit tests | Laptop (light lock) and CI |
| B. Build tripwires | Bundle budget, product build scan, hub bundle and config checks, config refusals, fresh-install migrations, the runner image and its guard probes | CI |
| C. Browser and API | Demo app projects (`desktop`, `phone-smoke`, `visual-desktop`, `a11y`, `product`; the phone projects are frozen, set `PHONE=1` to run them) and the test build (`api`, `real-desktop`, `smoke`, the contract suite on the real client) | CI |
| D. Real world | Sandbox deploy, deploy smoke, hourly monitor, nightly live checks, evals (fake target free; paid needs Wasim's OK on the cap) | Cloud |

## 3. Booting and driving Inhouse

The build, preview and Playwright commands below run in CI and on cloud runners (`AGENTS.md` §4). Run all commands in `app/`. Override `E2E_PORT` (default 5193), `E2E_PRODUCT_PORT` (5194), or `E2E_TEST_BUILD_PORT` (8787) in parallel worktrees so ports never clash. Note that `vite build --mode product*` skips `tsc`, so always run `npm run typecheck` too. Never run a demo build and a product build (or a preview) concurrently in the same checkout.

- Demo app: `npm run dev` (port 5173, demo switches on), `npm run preview` (Vite default port 4173), or `npm run build && npx vite preview --port 5193 --strictPort` (matches Playwright's default `E2E_PORT`; open `http://localhost:5193/?demo#/today` for the demo switches). Routes are hashes (`#/today`, `#/library`, `#/approvals`, `#/routines`, `#/activity`, `#/tools`, `#/skills`, `#/usage`, `#/settings/<tab>`, `#/chats/all`, `#/chats/<id>`). Specs seed state via `fx.seed({ scenario, theme, demo })` in `app/e2e/support/fx.ts`, never raw `localStorage`.
- Product build check (CI's `e2e (3/4)` job): run `npm run build` (demo), `npm run build:product`, `npm run build:product-test`, and `npm run build:product-eval`, scan with `node scripts/check-product-build.mjs`, then run `E2E_PRODUCT=1 E2E_PREBUILT=1 npx playwright test --project=product`.
- Test build (Worker + hub; CI's `test-build` job runs it): `npm run build:product-test`, then `E2E_TEST_BUILD=1 npx playwright test --project=api --project=real-desktop`. Starts a fresh migrated/seeded local D1 (`.wrangler/test-build`) and the connector hub on recorded Shopify fixtures (`app/test/upstreams/shopify/`, no real store login). One origin: `http://brand.localhost:<port>` (one Access app; any other host reaching the Worker is refused). Outside Playwright: `node e2e/support/test-build/serve.ts -- <command>`.
- Container features (chats, routines, evals): the local test build can't run container Bash, so they run on the sandbox deploy: `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha>` (this repo, GitHub's hosted runners; PRs run in parallel). A test that needs a deployed build gates itself with `needsContainer()` or `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)` and is tagged `{ tag: '@remote' }`, or the run fails. What it runs by default, its inputs and its summary: `docs/ci.md`. It sets `E2E_TEST_BUILD_REMOTE=1`, `BASE_URL` and `TEST_ISSUER_PRIVATE_JWK_FILE` itself. After a failure, dispatch again rather than re-running. Ship recordings and the morning check still run from the ops repo (`gh workflow run test-deploy -R Useful-Build/inhouse-ops -f pr=<N> -f sha=<full-sha> -f containers=true [-f ship_spec=<file>]`); don't dispatch both repos for the same PR at once. Paid real-model runs require Wasim's OK.

## 4. Checks by change type

Light checks run on the laptop and everything else in CI (`AGENTS.md` §4): push, then read the results from the CI logs and artifacts. Which job runs what: `docs/ci.md`.

- Any TS, app, or server code (local): `npm run typecheck && npm run lint && npm run test:unit`
- UI screen or component (CI): the `desktop`, `phone-smoke`, `visual-desktop` and `a11y` Playwright projects run inside the four `e2e (n/4)` jobs (one quarter each). For visual proof, see §5. Update Linux baselines only through `baselines.yml`, and only for intentional changes after inspecting every changed PNG (never commit `-darwin.png`).
- Hub or runner (local, light): `cd app/hub && npm run typecheck && npm run test:node` (plus `cd app && node --test scripts/check-hub-config.test.mjs`); `cd app/runner && npm test && npm run typecheck && npm run check:zod`. In `app/hub/`, `npm run test:workers`, `npm run bundle`, and `npm run bundle:test`, plus `check-hub-build.mjs` and `check-hub-config.mjs` in `app/`, run in CI's `hub` job.
- Docs-only PRs: when every changed file is a `.md` outside `app/` and `.github/` that no code in `app/` names by path, CI's `changes` job skips every suite and `ci` passes in about a minute (the PR has no preview).
- Fleet PRs: a PR into `fleet/<topic>` runs only CI's `fast`, `unit`, `hub`, `runner`, `ignore-scripts` and `inventory` jobs; `e2e` and `test-build` are skipped. The heavy suites run on the push to `fleet/<topic>` (each merge) and on the final `fleet/<topic>` PR into `main`.
- Draft PRs (decision D7, 2026-12-05): open PRs as drafts while iterating. A draft PR into `main` runs the same fast set as a fleet PR (`fast`, `unit`, `hub`, `runner` without its image, `ignore-scripts`, `inventory`), and `ci` passes on it while the PR is still a draft (`ci` reads the PR's live state: a re-run of a draft run after the PR was marked ready fails). Marking it ready for review runs the whole suite on the same commit (and every later push does); the merge queue always runs everything. Prove a fix on a draft with a targeted run, and mark the PR ready only when it is ready to be reviewed and merged.
- Test inventory: a change to CI's layout (a job split, a moved project, a skip rule) shows `node scripts/test-inventory.mjs compare --before <old run's inventories> --after <new run's>` with an empty diff in its PR body, or names each id that moved and where it runs now. Where each run writes its inventory: `docs/ci.md`.
- Removed tests: `ci`'s `inventory` job fails on any test id the PR's head lost against its base. A change that removes or renames a test declares it by adding a line to `app/test-removals.txt` (`<project>|<file> -- <why, and what covers it now>` when the file is gone whole, else `<project>|<file>|<exact title> -- ...`, one line per test; its header). Each added line is a Lane 4 item for the gate. The job's summary lists what was removed, declared (and how many ids each line excused) and added: paste it into the PR body. How ids are collected, what the job can't see, and the local commands: `docs/ci.md`.
- Prompts and evals:
  - Eval harness: dry run with `node evals/run.ts --target fake --out <dir>` (no model, no cost). Real runs (`--target product --paid --budget <usd>`) require Wasim's OK; commit results under `app/evals/results/`.
  - Morning-check set: run `node evals/morning-check/run.mjs --target <origin> --out-dir evals/morning-check/results --sha <git-sha> --issuer-key-file <key> --aud <aud>` with `INHOUSE_EVAL_D1_NAME`, `INHOUSE_EVAL_WRANGLER_CONFIG`, and `CF_SANDBOX_ACCOUNT_ID` inline (see `run.mjs` header; `--cases` is `partial`, never a pass). Commit results in `app/evals/morning-check/results/<date>-<sha>.json`. After squash into `main`, re-run against the eval brand (bounded by its $40 spending cap).
- Release smoke (read-only, CI): CI's `test-build (api)` leg runs `E2E_TEST_BUILD=1 npx playwright test --project=smoke` on every PR into `main`. Against a live release it runs from the ops repo or another CI runner, with `SMOKE_BASE_URL=<url>` and the Access service-token env vars (`SMOKE_CLIENT_ID`, `SMOKE_CLIENT_SECRET`, `MONITOR_CLIENT_ID`, `MONITOR_CLIENT_SECRET`).

### Re-runs: narrow to fix, wide to prove, once

The full suite is the proof, and it runs once, on the final commit, started by the pipeline: the PR's own required run, the merge queue's run, or the push to `fleet/<topic>`. Never dispatch a full `ci` run to prove a small fix; prove it with a targeted run and let the PR's required run (or the merge queue's) be the full proof.

1. While coding, run only what you touch: `npx vitest run <file>`, `-t "<name>"`, or `npx vitest related <changed files> --run` (static imports only, so it's for speed, never the final word).
2. Before every push, run the full light set once (`npm run typecheck && npm run lint && npm run test:unit`, plus hub or runner if touched). Put the `Verified:` trailer in before the first push; never push an empty commit just to fix it.
3. Push once, with every fix batched. Don't push while a CI run on the branch is still going and nothing has failed yet (each push cancels it; the global push guard enforces this). Watch with `gh pr checks <n> --watch --interval 30 --fail-fast` as one background command, so the first failed job wakes you. Never poll GitHub in a loop without a sleep: every agent shares one account's API limit.
4. When something fails, read it first (`gh run view <id> --log-failed`, the Playwright report and trace in the `playwright-*` artifact), then sort it by facts:
   - Infra: the job produced no test results (cancelled, time limit, install or runner failure). `gh run rerun <id> --failed` once (it re-runs the whole job). The sandbox refuses re-runs: dispatch it again with `only=`. If a job sits within 15% of its time limit on green runs, fix the split instead of re-running.
   - Real: the failed tests fail again on the same commit in a targeted run with `repeat_each=5` (mixed results count as real). For a Vitest failure (unit, property, server), repeat the file 5 times on the laptop (`npx vitest run <file>` through the light lock); or in CI with a targeted unit run (5 below, `kind=unit`, `repeat_each=5`); for the CI-only contract suite on the real client, which `targeted.yml` doesn't cover yet (#466), the one failed-job re-run is the repeat. Fix every failure from that run, push once, and start a targeted run on the new commit at the same time as the PR's own run.
   - Flaky: the failed tests pass 5 of 5 on the same commit. Re-run the failed job once and open an issue with the test name and run link. Never add retries and never edit the test to pass. A second flake of the same test within 7 days is fixed that day in its own PR (prove the fix with `repeat_each=20`, or 20 targeted unit runs). A test a random seed fails is a real bug until the seed replays green, never a flake: replay it with `prop_seed` set to the run seed (every unit run prints it first, `Property seed <n>`, with each property tier's count; not the property's own `with seed=` one, see 5 below). The deep tier (`deep.yml`, nightly on main; what it runs: `docs/ci.md`) opens one `deep` issue when it fails; replay a share with the `PROP_TIER`, `PROP_SHARE` and `PROP_SEED` its summary prints.
   - The flake ledger counts for you: `scorecard.yml`'s daily `ledger` job reads every failed merge-queue group, names its failed tests with any seed and path, and opens one `flake` issue per test whose group its PR requeued unchanged and passed. A second hit within 7 days adds `flake-due` with the owner (the test's area) and the due date, that day.
   - Quarantine lane (decision D8): `app/quarantine.json`, checked by `npm run lint` (`scripts/check-quarantine.mjs`, terms in `scripts/quarantine.mjs`). A quarantined test still runs and reports on every PR and queue run; only its failure in the `desktop` project stops blocking. At most 5 entries, each with the spec file, the full test title, its `flake` issue, an owner and an expiry at most 3 working days out; lint fails when an entry is past its expiry. Never for a test on the do-not-touch list (`DO_NOT_TOUCH` in `scripts/quarantine.mjs`: API, real, smoke, ship and product specs, the phone smoke, a11y, visual and CSP specs, and any spec the Firefox or WebKit projects run) and never for a test that is the only witness of a behaviour. In and out by PR (Lane 4); out needs 20 green repeats.
5. Targeted runs in CI: `gh workflow run targeted --ref <branch>` with the inputs its header lists (`.github/workflows/targeted.yml`): one Playwright project narrowed to specs, a grep or a failed run's failures, or `kind=unit` for Vitest files; `repeat_each` at most 20; for a property failure, `prop_seed` is the run seed the failed run printed first, never the seed a failing property prints. It's never a required check; it replaces extra full runs, never the full run. Watch it with `gh run watch <id> --interval 30 --exit-status` in the background (dispatched runs don't notify).

A full run before merging a fleet PR (or a sandbox `full=true`) is right only when the diff touches shared plumbing a narrow run can't vouch for: `playwright.config.ts`, `vitest.config.ts`, `e2e/support/`, `e2e/states.ts`, `vite.config.ts`, `app/shared/` schemas, migrations, `wrangler*.jsonc`, lockfiles, the Playwright image, `app/test/upstreams/`, sample data, or design tokens and global CSS. The sandbox runs the agent set by default and `full=true` once on a milestone's final commit.

## 5. Live QA, visual proof, and milestones

- Live QA runs with the global `live-qa` skill (`~/.agents/skills/live-qa`): it drives Wasim's signed-in Aside browser, films each journey and returns a captioned reel plus a pass/fail report. `aside exec` is for lookups only, never for QA. Its three stages, mapped to Inhouse:
  - Stage 1, before merge (every user-facing or agent-behavior PR, fleet PRs included), on the PR's own deploy, never a local build:
    - The PR preview (the Workers Preview: demo build, fake data, §3's flow check) for screens, layout, look and feel, copy, and flows that need no sign-in or real data.
    - The PR sandbox (§3: real build, test sign-in, seeded data) for product flows on seeded data: chat with seeded answers, approvals, routines on and off, tools page lists, the files panel.
    - A PR films only the changed flow or bug plus the 2-5 journeys next to it, never the full suite; a bug fix films the bug first (on house when only house shows it), then the fix.
  - Stage 2, before release: skipped. The merge queue runs CI on the merged result, and house deploys `main`.
  - Stage 3, after each house release: the house deployment (its origin is the ops variable `HOUSE_BRAND_ORIGIN`, read with `gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops`; never write it into this repo). Only what needs house: the real Access sign-in, real model answers, real vendor connects and sign-ins (Klaviyo, Customer.io, Stripe and so on), real store data, and deploy, secrets and migrations having landed, plus a short "the release landed" check. Its reusable flows and batches are `qa/house/` ([README](qa/house/README.md)); they never repeat a journey the preview or sandbox proves.
  - No journey runs at two stages. Each runs at the cheapest stage that can prove it:

    | Journey | Stage |
    |---|---|
    | Every screen at 1440 and 1100 px: layout, copy, raw markdown, unclamped text, empty areas, clipped labels | PR preview |
    | Composer tools menu, tools page lists, a deferred vendor's notice | PR sandbox |
    | Approval cards and their hold, question cards, routines from chat and on/off, the files side panel | PR sandbox |
    | The release landed: Access sign-in, main's build live with the real connections | House (`release`) |
    | Real model answers and real vendor reads (Notion, PayPal, Stripe) | House (`chat`) |
    | Real vendor connects (Klaviyo, Customer.io) and routine runs on real store data | House (`vendors`) |
    | Langfuse traces of house chats | House (manual) |

  - House is the production test on Wasim's test stores, so house QA may do anything a real user can: send chats, approve or deny cards, create and switch routines, connect and remove tools, change settings. The skill's limits still hold: no typing passwords, codes or card numbers; no real-money payments or plan changes; anything created carries a `QA` name, and the setup is left as it was found.
  - QA runs in a fresh context, never the PR's builder. A failure is re-run once: fails again, it's a finding; passes on the re-run, it's reported as flaky with both reels, never as a pass.
  - Look and feel: the 1440 and 1100 px sweep belongs to the PR preview. At every stage the reviewer still judges each reel's stills for unclamped text, raw markdown or symbols, empty areas, clipped labels and initials where a logo should be.
  - Proof in the PR: `Live QA: PASS - <what was verified>` plus the reel's local path. Reels stay local under gitignored `verify/<branch>/qa/`; a reel leaves the Mac only with Wasim's OK.
- Visual proof (UI changes): every CI run that isn't cancelled uploads its Playwright output as the `playwright-shard-<n>`, `playwright-test-build-api` and `playwright-test-build-real` artifacts. On a green run the shard artifacts hold the named screenshots specs take of the screens they test (`page.screenshot` into `outputPath`, mostly light, at the spec's width); the test-build artifacts hold reports only. On a failing run they also hold the failure screenshots and traces (CI records no video; the trace holds a snapshot of every step). Fix any clipping, overflow, contrast, or wrapping issue you find in these:
  - Any UI change: download the `playwright-shard-<n>` artifacts and inspect the screenshots of the screens you changed. For every state in light and dark at 1440px (phone is frozen, [decision 0031](docs/decisions/0031-desktop-first-phone-frozen.md); `phone-smoke` is its only check), use the visual baselines below (`visual.spec.ts` covers each state in both themes).
  - Intentional UI change: run `gh workflow run baselines --ref <branch>`. It uploads the new desktop Linux PNGs as the `visual-baselines` artifact (add `-f phone=true` for the frozen phone ones, only when asked). Download them into `app/e2e/visual.spec.ts-snapshots/`, look at each one and commit only the desktop PNGs unless phone was asked. Then inspect each changed PNG in the PR's file view (GitHub shows before and after).
  - Failing run: inspect the expected, actual and diff images in the same artifacts.
  - Flow check: use the PR's Workers Preview URL (the demo build, deployed by `preview.yml` after `ci` passes). For product or container behavior, use the ops-repo sandbox deploy (§3).
  - Animated transitions: check frame by frame, not with spaced screenshots. Run `gh workflow run motion --ref <branch>` (add `-f phone=true` for the 390px loop); it records 30 fps video and per-frame JSON at desktop (the 390px loop runs only with `PHONE=1`) and uploads them as the `motion` artifact, even on failure.
  - Keep any artifacts you download in gitignored `verify/<branch>/`.
- Milestone QA only: reserve full multi-screen acceptance checklists and `ship.yml` video recordings (`gh workflow run ship -f pr=<n> -f spec=<file>`) for major milestone releases or big features, not everyday PRs.
