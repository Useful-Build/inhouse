# How CI runs

The mechanics behind `VERIFY.md` §3 and §4: which job runs what, the sandbox deploy, the test inventory, the deep tier and
the scorecard. The rules (what must pass, when to re-run, what a PR body shows) stay in `VERIFY.md` and `REVIEW.md`; this
file only says how the pipeline does it, and the workflow files' own headers win when they disagree.

## Jobs

- Builds, bundle guards, product and test-build projects (CI): every `e2e` job runs the demo build; `e2e (1/4)` also runs typecheck, lint and `check-bundle.mjs`, `e2e (3/4)` the product, test and eval builds, `check-product-build.mjs` and the `product` project, and the `unit` job the unit suite (`npm run test:unit`); the two `test-build` legs run the `api` and `smoke` projects (`test-build (api)`) and `real-desktop` (`test-build (real)`; `real-phone` only with `PHONE=1`); the `hub` job runs the hub bundles and their guards.
- Test-build legs: CI's `test-build` is two jobs on separate runners, `test-build (api)` (fresh-install migrations, the config refusals, the `api` project, the release smoke) and `test-build (real)` (the `real-desktop` project, the contract suite on the real client), each on its own fresh test build. Their artifacts are `playwright-test-build-api` and `playwright-test-build-real`.
- E2E sharding: the four `e2e` jobs run `npx playwright test --fully-parallel --shard=n/4` over the default projects.

## Sandbox deploy

Container features (chats, routines, evals): local test build cannot run container Bash. Deploy to sandbox via `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha>` (this repo, GitHub's hosted runners; PRs run in parallel). By default it runs the agent set after drain and warm-up: every `e2e/api` and `e2e/real` spec that calls `needsContainer()` or `test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)`, found at the PR head (minus `brand-skills`, whose container block skips on a deployed build); write a new deploy-only gate in one of those two forms, or the run fails, and tag that test (or its describe) `{ tag: '@remote' }`: every `@remote` test in the files run must run there, not skip, and the gated files must be exactly the tagged ones, and each gate must sit in a tagged test or describe (`needsContainer()` also throws on an untagged test anywhere). The run's summary lists the executed ids, the skip reasons and where the time went (image, deploy wait, migrate, warm-up, specs). Only `-f full=true` equals the old ops run; `-f only="api/runs.spec.ts real/socket-csp.spec.ts"` narrows it, `-f full=true` runs every api and real spec, `-f specs=false` only deploys. It sets `E2E_TEST_BUILD_REMOTE=1`, `BASE_URL` and `TEST_ISSUER_PRIVATE_JWK_FILE` itself. `sandbox-test-deploy-cleanup.yml` deletes the deployment when the PR closes. After a failure, dispatch again rather than re-running. Ship recordings and the morning check still run from the ops repo (`gh workflow run test-deploy -R Useful-Build/inhouse-ops -f pr=<N> -f sha=<full-sha> -f containers=true [-f ship_spec=<file>]`); don't dispatch both repos for the same PR at once. Paid real-model runs require Wasim's OK.

The sandbox's D1 database is created with `primary_location_hint: 'enam'` (`app/scripts/sandbox/cloudflare.mjs`): left to default it lands near the deploy runner while the Durable Objects start near the test runner, and two deployments of the same code then differ by about 100 ms on every object-to-database read, which makes their bench numbers incomparable (`app/e2e/real/speed-bench.spec.ts` header).

## Test inventory and removed tests

- Test inventory: every CI Playwright run writes a JSON report, the `unit` job its `unit-inventory` artifact, and each test-build leg its `inventory/` folder. A change to CI's layout (a job split, a moved project, a skip rule) shows `node scripts/test-inventory.mjs compare --before <old run's inventories> --after <new run's>` with an empty diff in its PR body, or names each id that moved and where it runs now. Collect Vitest ids with `node scripts/vitest-collect.mjs <dir> <out>` (`vitest list`'s default static parse doesn't expand `.each` rows or loops, and its `--no-static-parse` writes nothing when a lazy import outlives a file's collection).
- Removed tests: `ci`'s `inventory` job collects the test ids of app's Vitest and Playwright projects and the hub's and the runner's (`scripts/test-ids.mjs`) at the base and the head of every PR and queue group, and fails on any id the head lost. Vitest ids are collected by loading each file as a run does (`scripts/vitest-collect.mjs`), so every `.each`/`.for` row, test made in a loop and skipIf/runIf test is its own id; Playwright's come from `--list`. It doesn't see a test that only exists under an env no `ci.yml` job sets (`PHONE`, a real origin), and it reads a title's fast-check seed or UUID as one id. A change that removes or renames a test declares it by adding a line to `app/test-removals.txt` (`<project>|<file> -- <why, and what covers it now>` when the file is gone whole, else `<project>|<file>|<exact title> -- ...`, one line per test; its header). Each added line is a Lane 4 item for the gate. The job's summary lists what was removed, declared (and how many ids each line excused) and added: paste it into the PR body. Locally: `node scripts/test-ids.mjs <app dir> <out>` on both checkouts, then `node scripts/test-inventory.mjs removed --base ... --head ... --declared <file>`.

## Count guards

Unit tests with counting fakes that fail when a change adds work to a hot path. They have no clock, run in the normal `unit` and `runner` jobs on every PR (so they block a merge) and add nothing to `test-build`. Timed budgets on the sandbox are a separate part (the bench spec). Each failure says which path grew and what to do: `shared/testing/count-guard.ts` builds the message, and the pinned numbers sit in the test file the message names.

| Path | Pinned in | What is counted |
|---|---|---|
| The start of a warm follow-up turn (before the model call) | `server/do/brand-agent/start-counts.test.ts`, `start-parallel.property.test.ts`, `server/prompt/connection-state.test.ts` | D1 reads and reads in a row over the shipped reads, calls to the pool and the ledger, rounds of awaited steps; every read starts before any answers |
| Before a model call | `server/egress/admit-one-call.test.ts` | BrandAgent calls (one hop), upstream requests, settings reads |
| A connected tool call | `server/egress/hub-counts.test.ts`, `hub.test.ts` (turn cache), `runner/test/run/audit-background.test.ts` | hub listings, acting-member reads, BrandAgent calls per call and its audit entry, leak guard lookups; the audit entry is not awaited for a call that can't propose a write |
| A chat opening, and the first load | `server/api/chat-open-counts.test.ts`, `src/state/chat-open.test.ts`, `src/agent/http/first-load-counts.test.ts` | D1 reads and reads in a row on route 24, requests when a chat opens (cold and after a hover), requests of the first load and that all start before any answer |
| A streamed text delta | `server/do/brand-agent/live-writes.test.ts` | SQL writes in the BrandAgent and D1 writes while 500 deltas reach a socket (none) |
| The end of a turn, as the chat grows | `server/egress/store-delta-counts.test.ts` | R2 reads and writes at 10, 50, 100 and 200 turns (flat) |
| A kept turn | `runner/test/run/keep.test.ts`, `session-kept.test.ts`, `runner/test/store/kept-turns.test.ts` | processes spawned, session users, session starts, store reads per turn at 50 and 200 turns |
| A kept turn's tools check | `runner/test/run/session-kept.test.ts`, `server/egress/tools-list-counts.test.ts` | tool server reconnects when no list moved (none), list reads per server (one) and in flight together (all); per `tools/list` on `actions` and `apps`: D1 reads and reads in a row, BrandAgent calls, hub listings |

To change a count on purpose: change the number in the file the message names, in the same PR as the change that moved it, and say in the PR body what the path does now, why the extra work is worth it (or what the change saved) and where it runs. A count going down is a change too: lower the number so the guard keeps the saving. Never loosen a count to pass; take the work out or move it to the background. A guard for a new hot path follows the same shape: counting fakes (`server/testing/counting-d1.ts` for D1), a pinned number and `countGuard(path, what, file)` as the assertion message.

## Deep tier and scorecard

- The deep tier (`deep.yml`, nightly on main): the unit suite in 10 seed shares, each budgeted property and each with no count of its own at 1,000 draws or more across them, a property with a fixed count of its own at 10 times it (the ones under 100 are pinned in `scripts/prop-fixed-runs.test.mjs`), the deep-only tests, and the planted-fault check `scripts/planted-faults.mjs` on 2 fixed seeds.
- `scorecard.yml`'s Monday `scorecard` job reports push to green, runner wait, job-minutes, cancelled runs and failed queue groups for the last 7 days (`node scripts/ci-scorecard.mjs`, the method in its header).

## Targeted runs

Every input, with examples, is in the header of `.github/workflows/targeted.yml`; when to use one is `VERIFY.md` §4. The `unit` job's summary prints the same metrics a targeted unit run does (setup time, SQL, workers, time by project, peak memory). Watch a targeted run with `gh run watch <id> --interval 30 --exit-status` in the background (dispatched runs don't notify).
