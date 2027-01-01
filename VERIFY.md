# VERIFY.md - Inhouse

## 1. Verification principle

Never call a change done from reading code alone. Prove it with the checks §4 lists for its change type, plus live QA where §5 asks for it, and report the exact commands and outputs. If you skipped a check, say which one and why. When a bug escapes, add a test or lint rule so it cannot return.

## 2. What tests to write

- E2E tests: for a user flow that no lower layer can prove, drive it in Playwright with `retries: 0`, `forbidOnly` enforced in CI (`!!process.env.CI`), and zero fixed sleeps (`waitForTimeout` is banned by lint; use web-first assertions or `page.clock`). Update the area's `docs/features/` file for any user-facing change.
- Property tests (`fast-check`): for parsers, reducers, storage round-trips, and state logic, define invariants and failure modes before coding instead of writing trivial after-the-fact unit tests.
- Differential tests: when migrating a system or swapping a mock for a real implementation, run old and new on the same inputs and diff the outputs.

Test rules (a test is code someone has to read, run and fix, so each one earns its place):

- One test per behaviour, at the lowest layer that can catch it. Don't repeat a unit or API case in Playwright.
- Extend an existing property or case table before adding a new example test. A bug fix adds one regression case, not a new file.
- Name a test after the behaviour. A review round, a severity or an issue number goes in the commit message, never in the title.
- Don't test a fake beyond one conformance check per fake.
- No wall-clock assertions (`performance.now()`, `Date.now()`, elapsed-time limits). Use a fake clock or an operation count; a timed scaling check belongs in the deep tier. `npm run lint` refuses a clock read in test code.
- No one-shot layout read inside `expect(...)` in a spec (`expect(await row.boundingBox())`): poll it, `await expect.poll(() => <the read>)`. `npm run lint` refuses a new one (`docs/ci.md`).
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

**Bundle budget:** it guards against creep and libraries sneaking in, not single bytes. The merge queue builds several PRs together, so the budget needs room for their sum: a raise goes to the next 5 KB step that leaves at least 5 KB over the measured size, with the reason in `check-bundle.mjs`, and no trimming rounds under 1 KB. A jump of 5 KB or more usually means a new library came in with the first load; one that fits in the room passes this check. The entry tests in `app/build-support/` and `check-product-build.mjs` keep the known heavy libraries out; a new one that fits is caught by nothing.

## 3. Booting and driving Inhouse

The build, preview and Playwright commands below run in CI and on cloud runners (`AGENTS.md` §4). Run all commands in `app/`. Override `E2E_PORT` (default 5193), `E2E_PRODUCT_PORT` (5194), or `E2E_TEST_BUILD_PORT` (8787) in parallel worktrees so ports never clash. Note that `vite build --mode product*` skips `tsc`, so always run `npm run typecheck` too. Never run a demo build and a product build (or a preview) concurrently in the same checkout.

- Demo app: `npm run dev` (port 5173, demo switches on), `npm run preview` (Vite default port 4173), or `npm run build && npx vite preview --port 5193 --strictPort` (matches Playwright's default `E2E_PORT`; open `http://localhost:5193/?demo#/today` for the demo switches). Routes are hashes (`#/today`, `#/library`, `#/approvals`, `#/routines`, `#/activity`, `#/tools`, `#/skills`, `#/usage`, `#/settings/<tab>`, `#/chats/all`, `#/chats/<id>`). Specs seed state via `fx.seed({ scenario, theme, demo })` in `app/e2e/support/fx.ts`, never raw `localStorage`.
- Product build check (CI's `e2e (3/8)` job): run `npm run build` (demo), `npm run build:product`, `npm run build:product-test`, and `npm run build:product-eval`, scan with `node scripts/check-product-build.mjs`, then run `E2E_PRODUCT=1 E2E_PREBUILT=1 npx playwright test --project=product`.
- Test build (Worker + hub; CI's `test-build` job runs it): `npm run build:product-test`, then `E2E_TEST_BUILD=1 npx playwright test --project=api --project=real-desktop`. Starts a fresh migrated/seeded local D1 (`.wrangler/test-build`) and the connector hub on recorded Shopify fixtures (`app/test/upstreams/shopify/`, no real store login). One origin: `http://brand.localhost:<port>` (one Access app; any other host reaching the Worker is refused). Outside Playwright: `node e2e/support/test-build/serve.ts -- <command>`.
- Container features (chats, routines, evals): the local test build can't run container Bash, so they run on the sandbox deploy: `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha>`. A test that needs a deployed build gates itself with `needsContainer()` or `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)` and is tagged `{ tag: '@remote' }`, or the run fails. After a failure, dispatch again rather than re-running. Paid real-model runs need Wasim's OK. Inputs, what runs by default, and what still runs from the ops repo: `docs/ci.md` "Sandbox deploy".

## 4. Checks by change type

Light checks run on the laptop and everything else in CI (`AGENTS.md` §4): push, then read the results from the CI logs and artifacts. Which job runs what: `docs/ci.md`.

- Any TS, app, or server code (local): `npm run typecheck && npm run lint && npm run test:unit`
- Before push: `npm install` in `app/` installs the hooks. `pre-push` runs the `pr-gates` checks and the changed-test-file removal check, and refuses on a failure. It's an early check; `inventory` in CI is the proof (`docs/ci.md`).
- UI screen or component (CI): the `desktop`, `phone-smoke` and `a11y` Playwright projects run inside the eight `e2e (n/8)` jobs (an eighth each, by time), and `visual-desktop` in the `visual` job. For visual proof, see §5. Update Linux baselines only from CI's rendering (the `visual` job's `visual-baseline-patch` artifact, or `baselines.yml`), and only for intentional changes after inspecting every changed PNG (never commit `-darwin.png`).
- Hub or runner (local, light): `cd app/hub && npm run typecheck && npm run test:node` (plus `cd app && node --test scripts/check-hub-config.test.mjs`); `cd app/runner && npm test && npm run typecheck && npm run check:zod`. In `app/hub/`, `npm run test:workers`, `npm run bundle`, and `npm run bundle:test`, plus `check-hub-build.mjs` and `check-hub-config.mjs` in `app/`, run in CI's `hub` job.
- Docs-only PRs: when every changed file is a `.md` outside `app/` and `.github/` that no code in `app/` names by path, CI's `changes` job skips every suite and `ci` passes in about a minute (the PR has no preview).
- Draft PRs: open PRs as drafts while iterating. A draft runs only the fast set, and `ci` passes on it only while it's a draft. Marking it ready runs the whole suite on the same commit, and so does every later push; the merge queue always runs everything. Prove a fix on a draft with a targeted run.
- Test inventory: a change to CI's layout (a job split, a moved project, a skip rule) shows an empty `test-inventory.mjs compare` diff in its PR body, or names each id that moved and where it runs now (`docs/ci.md` "Test inventory and removed tests").
- Removed or renamed tests: declare each one in a file of your change's own in `app/test-removals/`, named after the branch (format in its `README.txt`), or `inventory` fails. One file per change, so two PRs never conflict there. Each added line is Lane 4 unless the gate pairs it as a pure rename (`REVIEW.md` §3). Paste the job's summary into the PR body.
- Prompts and evals:
  - Eval harness: dry run with `node evals/run.ts --target fake --out <dir>` (no model, no cost). Real runs (`--target product --paid --budget <usd>`) require Wasim's OK; commit results under `app/evals/results/`.
  - Morning-check set: run `node evals/morning-check/run.mjs --target <origin> --out-dir evals/morning-check/results --sha <git-sha> --issuer-key-file <key> --aud <aud>` with `INHOUSE_EVAL_D1_NAME`, `INHOUSE_EVAL_WRANGLER_CONFIG`, and `CF_SANDBOX_ACCOUNT_ID` inline (see `run.mjs` header; `--cases` is `partial`, never a pass). Commit results in `app/evals/morning-check/results/<date>-<sha>.json`. After squash into `main`, re-run against the eval brand. That graded run also needs `--budget <usd>` (Wasim's OK on the amount; the brand's own cap is `MORNING_CHECK_CAP` in `evals/morning-check/remote.ts`), plus `INHOUSE_EVAL_ORIGIN` and the Access variables named in the `run.mjs` header.
- Release smoke (read-only, CI): CI's `test-build (api-1)` leg runs `E2E_TEST_BUILD=1 npx playwright test --project=smoke` on every PR into `main`. Against a live release it runs from the ops repo or another CI runner, with `SMOKE_BASE_URL=<url>` and the Access service-token env vars (`SMOKE_CLIENT_ID`, `SMOKE_CLIENT_SECRET`, `MONITOR_CLIENT_ID`, `MONITOR_CLIENT_SECRET`).

### Re-runs: narrow to fix, wide to prove, once

The full suite is the proof, and it runs once, on the final commit, started by the pipeline: the PR's own required run, or the merge queue's run. Never dispatch a full `ci` run to prove a small fix; prove it with a targeted run and let the PR's required run (or the merge queue's) be the full proof.

1. While coding, run only what you touch: `npx vitest run <file>`, `-t "<name>"`, or `npx vitest related <changed files> --run` (static imports only, so it's for speed, never the final word).
2. Before every push, run the full light set once (`npm run typecheck && npm run lint && npm run test:unit`, plus hub or runner if touched). Put the `Verified:` trailer in before the first push; never push an empty commit just to fix it.
3. Push once, with every fix batched. Don't push while a CI run on the branch is still going and nothing has failed yet (each push cancels it; the global push guard enforces this). Watch with `gh pr checks <n> --watch --interval 30 --fail-fast` as one background command, so the first failed job wakes you. Never poll GitHub in a loop without a sleep: every agent shares one account's API limit.
4. When something fails, read it first (`gh run view <id> --log-failed`, the Playwright report and trace in the `playwright-*` artifact), then sort it by facts:
   - Infra: the job produced no test results (cancelled, time limit, install or runner failure). `gh run rerun <id> --failed` once (it re-runs the whole job). The sandbox refuses re-runs: dispatch it again with `only=`. If a job sits within 15% of its time limit on green runs, fix the split instead of re-running.
   - Real: the failed tests fail again on the same commit in a targeted run with `repeat_each=5` (mixed results count as real). For a Vitest failure (unit, property, server), repeat the file 5 times on the laptop (`npx vitest run <file>` through the light lock); or in CI with a targeted unit run (5 below, `kind=unit`, `repeat_each=5`); for the CI-only contract suite on the real client, which `targeted.yml` doesn't cover yet (#466), the one failed-job re-run is the repeat. Fix every failure from that run, push once, and start a targeted run on the new commit at the same time as the PR's own run.
   - Flaky: the failed tests pass 5 of 5 on the same commit. Re-run the failed job once and open an issue with the test name and run link. Never add retries and never edit the test to pass. A second flake of the same test within 7 days is fixed that day in its own PR (prove the fix with `repeat_each=20`, or 20 targeted unit runs).
   - Property failure: a test a random seed fails is a real bug until the seed replays green, never a flake. Replay it with `prop_seed` set to the run seed the run printed first (`Property seed <n>`), not the property's own `with seed=` one.
   - The flake ledger files flakes for you. A flaky `desktop` test can stop blocking for up to 3 working days through `app/quarantine.json` (Lane 4 in and out; out needs 20 green repeats). Never quarantine a do-not-touch test or the only witness of a behaviour. Terms: `docs/ci.md` "Flakes and quarantine".
5. Targeted runs in CI: `gh workflow run targeted --ref <branch>` with the inputs its header lists (`.github/workflows/targeted.yml`): one Playwright project narrowed to specs, a grep or a failed run's failures, `kind=unit` for Vitest files, or `kind=runner` for the runner package's tests (`cpu=25` or `cpu=12` runs them on a machine slowed to about half or a fifth of its speed, where a test near its time limit fails); `repeat_each` at most 20. It's never a required check; it replaces extra full runs, never the full run. Watch it with `gh run watch <id> --interval 30 --exit-status` in the background (dispatched runs don't notify).

A sandbox `full=true` is right only when the diff touches shared plumbing a narrow run can't vouch for: `playwright.config.ts`, `vitest.config.ts`, `e2e/support/`, `e2e/states.ts`, `vite.config.ts`, `app/shared/` schemas, migrations, `wrangler*.jsonc`, lockfiles, the Playwright image, `app/test/upstreams/`, sample data, or design tokens and global CSS. Otherwise the sandbox runs the agent set.

## 5. Live QA, visual proof, and milestones

- Live QA runs with the global `live-qa` skill (`~/.agents/skills/live-qa`): it drives Wasim's signed-in Aside browser, films each journey and returns a captioned reel plus a pass/fail report. `aside exec` is for lookups only, never for QA. live-qa needs Aside on the Mac, so it never runs on a cloud or CI runner. It runs in one place: on house, once per house release (decision [0041](docs/decisions/0041-build-loop-then-ship-loop.md)):
  - The PR preview (before merge; the Workers Preview: demo build, fake data, no sign-in): no live-qa. The link is there for Wasim to click while he decides, beside CI's E2E and visual baselines and the PR's screenshots. The flows in `qa/preview/` run only when he asks. A user-facing PR's body has a `Check on production:` line, the exact steps that show the change on house, or "not visible" with the reason.
  - The PR sandbox (§3: real build, seeded data): no live-qa. Aside can't sign in there (the test sign-in is a header made from a private key) and there's no live model, so the sandbox stage is CI's Playwright E2E on seeded data, which already proves those product flows deterministically.
  - Before release: no live-qa. The merge queue runs CI on the merged result.
  - Releasing house: a merge into `main` deploys only the demo (`deploy.yml`). House changes only through `gh workflow run house-release -R Useful-Build/inhouse-ops`. A release names the commit it was reviewed at (`-f version=<full SHA>`); `-f version=vX.Y.Z` releases a version, and an empty `version` builds `main`'s head (either is on `main`'s history). `-f dry_run=true` proves the build without touching house. Run it alone (nothing else on the ops runner). PRs may merge into `main` while it runs: the release stays on the commit it named. "Releasing house" in that repo's `AGENTS.md` says how to find the `main` commit house runs: a green run may be a dry run, and a failed one may be live. That commit is where the next release review starts; the newest version release is only the last one that passed house QA.
  - House (after each house release, which may carry PRs from several build loops): every landed PR's `Check on production` steps, the look-and-feel sweep, and everything that needs a real model or real vendors: a real answer, vendor reads, an approval card going out at once, a question card, a routine made in chat (on, then off), files made in chat in the side panel, vendor connects and routine runs on real store data. Flows and batches: `qa/house/` ([README](qa/README.md)). Every house run also checks the release landed: `release-landed.js` plus a step for that release's own visible change, which is mandatory (the house checks alone can't tell which build is live). The report gives every landed PR a result: works, fails or not visible. A brand release waits until this QA passed or Wasim says so.
  - Cutting a version (decision [0042](docs/decisions/0042-semver-releases-after-house-qa.md)): the version is `version` in `app/package.json`, and a PR raises it before the house release (PATCH for fixes only, MINOR for a compatible feature). When house QA passes, the ship loop's agent makes the tag and the GitHub Release together, on the commit QA tested, with plain notes in a file: `gh release create vX.Y.Z -R Useful-Build/inhouse --target <full sha> --title vX.Y.Z --notes-file <file>`. Check first that `app/package.json` at that commit says `X.Y.Z`, and that the tag doesn't exist yet (`gh api repos/Useful-Build/inhouse/git/ref/tags/vX.Y.Z` answers 404), because `gh release create` uses an existing tag as it is and ignores `--target`. If the tag exists, stop. If QA fails, nothing is tagged. A version's tag is never moved or reused.

    | Journey | Stage |
    |---|---|
    | Each landed PR's `Check on production` steps | House |
    | Every screen at 1440 and 1100 px: layout, copy, raw markdown, overflow | House (`preview/look-and-feel.js`, aimed at house) |
    | Tools list and composer tools menu: sections, counts, logos | House (`tools-catalog.js`) and CI's Playwright E2E |
    | Product flows on seeded data | PR sandbox: CI's Playwright E2E, no live-qa |
    | The release landed, with its own visible change | House (`release`) |
    | Real answers, vendor reads, approval card, question card, routine from chat | House (`chat`) |
    | Files made in chat, in the side panel at 1440 and 1100 px | House (`files`) |
    | Deferred vendor notice, vendor connects, routine runs on real store data | House (`vendors`) |
    | Inhouse in Slack: a question, a follow-up, a DM, a file, cards, a refund | House (`slack`, when it changed) |
    | How fast a send feels: a new task, a follow-up, a tool read, against budgets | House (`speed`, after every release) |
    | Langfuse traces of house chats | House (manual) |

  - The speed bench runs after every house release: `node qa/run.mjs --target ... speed`, started after 15 quiet minutes on house. It times each send from the Send press to the first words and checks the path it took (the session started ahead, the kept session, no tool server connecting again) against the budgets in `qa/speed-budgets.json` (a median and a worst run per case). Over budget or off its path is a FAIL and a finding: name the cause (the release, or a vendor whose tools changed in the middle of the run), then fix it or roll the release back; never re-run until it passes. INCONCLUSIVE (exit 5) means the run measured nothing: film it again. Budgets change only by a reviewed edit ([README](qa/README.md) "Speed bench").
  - A bug fix's proof before merge is the test that failed without it. The fix is filmed on house after the release that ships it.
  - A failure on house becomes an issue naming the PR that caused it. A broken core flow, wrong data, or a security or privacy risk is rolled back or reverted first, and that flow is checked again. Anything else waits for the next build loop.
  - House is the production test on Wasim's test stores, so house QA may do anything a real user can: send chats, approve or deny cards, create and switch routines, connect and remove tools, change settings. The skill's limits still hold: no typing passwords, codes or card numbers; no real-money payments or plan changes; what a flow creates in Inhouse (chats, routines, files) carries a `QA` name, and the setup is left as it was found.
  - QA runs in a fresh context, never the PR's builder. A speed bench over budget or off its path is a finding at once (above). Any other failure is re-run once: fails again, it's a finding; passes on the re-run, it's reported as flaky with both reels, never as a pass.
  - Look and feel: the full sweep runs on house. The tester also judges every reel's stills for unclamped text, raw markdown or symbols, empty areas, clipped labels and initials where a logo should be.
  - Proof on each landed PR: a comment `Live QA: PASS - <what was verified>` (or `FAIL`, with its issue) plus the reel's local path. In any PR text or comment, write `house`, never its origin. Reels and reports stay local under gitignored `verify/<branch>/qa/` in the main checkout; a reel leaves the Mac only with Wasim's OK.
- Visual proof (UI changes): every CI run uploads its Playwright output as artifacts (which holds what: `docs/ci.md` "Screenshots and artifacts"). Fix any clipping, overflow, contrast or wrapping issue you find in them:
  - Any UI change: look at the screenshots of the screens you changed in the `playwright-shard-<n>` artifacts, and at the visual baselines for each state in light and dark at 1440px. Phone is frozen ([decision 0031](docs/decisions/0031-desktop-first-phone-frozen.md)).
  - Intentional UI change: adopt the new PNGs with the command the `visual` job's summary prints, or `gh workflow run baselines --ref <branch>`. Look at each one before you commit it, desktop only unless phone was asked.
  - Failing run: look at the expected, actual and diff images in the same artifacts.
  - Flow check: use the PR's Workers Preview URL (the demo build, up 2 to 3 minutes after the push). Check its comment says `ci` passed on this commit. For product or container behavior, use the PR sandbox deploy (§3).
  - Animated transitions: check frame by frame, not with spaced screenshots: `gh workflow run motion --ref <branch>` uploads 30 fps video and per-frame JSON as the `motion` artifact.
  - Keep any artifacts you download in gitignored `verify/<branch>/`.
- `ship.yml` recordings (`gh workflow run ship -f pr=<n> -f spec=<file>`): only when Wasim asks.
