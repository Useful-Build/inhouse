import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { budgetLines, describeMode, readPropMode } from './shared/testing/prop-budget.ts'
import { BINDING_FREE_FILES } from './server/testing/binding-free.ts'
import UnitShardSequencer from './build-support/unit-shard-sequencer.ts'

// Property tests live in src/**/*.property.test.ts, the other unit tests (the contract suite, the formatter tests) in
// src/**/*.test.ts, the build helpers' tests (the demo deploy redirect) in build-support/. The Playwright specs in e2e/ are never picked up here
// (the test build's helpers in e2e/support/ have unit tests of their own, which are).
// The product Worker's tests live beside their code: server/**/*.test.ts run in the Workers runtime (the `server`
// project, @cloudflare/vitest-plugin's cloudflareTest() on wrangler.test.jsonc, with a local D1 that has the real
// migrations applied: server/testing/apply-migrations.ts). Everything else runs in node (the `node` project), the
// scripts' own tests in scripts/**/*.test.mjs. Call 9 (2026-11-20): @cloudflare/vitest-plugin 1.6.0 (2026-11-05, the
// latest at least two weeks old) has peer vitest ^4.1.0 || ^5.0.0 and brings its own wrangler, so no node:sqlite adapter.
// Its workerd (1.20261104, beside the repo's own 1.20261113) supports compatibility dates up to 2026-11-11, below
// wrangler.test.jsonc's 2026-11-13, so the server tests run at 2026-11-11 on an older workerd than the test build.
// That pin was checked against 2026-11-13 only: when wrangler.test.jsonc's date moves, this config refuses to load until
// someone re-checks the plugin's workerd (a newer plugin two weeks old may support the date: then drop compatibilityDate).
const PIN_CHECKED_AGAINST = '2026-11-13'
const testConfigDate = /"compatibility_date"\s*:\s*"([^"]+)"/.exec(readFileSync(new URL('./wrangler.test.jsonc', import.meta.url), 'utf8'))?.[1]
if (testConfigDate !== PIN_CHECKED_AGAINST) {
  throw new Error(
    `vitest.config.ts: wrangler.test.jsonc's compatibility_date is ${testConfigDate ?? 'missing'}, but the server project's ` +
    `2026-11-11 pin was checked against ${PIN_CHECKED_AGAINST}. Re-check which dates @cloudflare/vitest-plugin's workerd ` +
    'supports, then update the pin and PIN_CHECKED_AGAINST.',
  )
}
// P8's backup, retention, export and deletion jobs (ops/{backup,retention,export,delete}) and C1's coverage of P3 to P5's
// stores (ops/coverage) run in the Workers runtime.
const OPS_JOB_TESTS = ['ops/{backup,retention,export,delete,coverage}/**/*.test.ts']
// Both projects' first setup file: sets fast-check's global seed to this run's seed (build-support/prop-seed.ts), handed
// over with `provide` below (each project's), so a run reads this run's value.
const PROP_SEED = 'build-support/prop-seed.ts'
// Every run has one property seed and prints it (CH-33): PROP_SEED (VITE_PROP_SEED, its old name, is the same thing), or
// one drawn here. Written back to the environment so a second read of this config in the same run keeps it.
const propSeed = process.env.PROP_SEED || process.env.VITE_PROP_SEED || String(randomInt(-(2 ** 31), 2 ** 31))
process.env.PROP_SEED = propSeed
// The property budget (CH-27, shared/testing/prop-budget.ts): the mode is read once, checked, printed with every tier's
// count, and handed to both projects (shared/testing/prop-runs.ts reads it).
// Printed once a run (Vitest reads this config twice).
const propMode = readPropMode(process.env)
// The planted-fault check (CH-30, scripts/planted-faults.mjs): PLANTED_FAULT=<id> plants one known outbox bug through
// server/testing/planted-faults.ts, and every property stops at its first failure (build-support/prop-seed.ts).
const plantedFault = process.env.PLANTED_FAULT ?? ''
if (!process.env.PROP_BUDGET_PRINTED) console.log([
  `Property seed ${propSeed} (replay: PROP_SEED=${propSeed}). Property budget: ${describeMode(propMode)}.`,
  ...budgetLines(propMode),
  ...(plantedFault ? [`Planted fault: ${plantedFault} (server/testing/planted-fault-list.ts). Properties stop at their first failure.`] : []),
].join('\n'))
process.env.PROP_BUDGET_PRINTED = '1'
// app/, so build-support/prop-seed.ts keys each property's seed by its file's path under it.
const propProvide = { propSeed, propMode: JSON.stringify(propMode), plantedFault, propRoot: fileURLToPath(new URL('./', import.meta.url)) }
// The unit-internals A/B switches (codebase health round, CH-46), every one off unless its variable is set. targeted.yml's
// unit mode sets them (its `switches` input, scripts/targeted-unit.mjs) to compare a whole unit run with and without
// each; ci.yml sets none. A value outside its pattern stops the config, so a typo never runs the default silently.
//  - UNIT_MAX_WORKERS=2..8: Vitest's maxWorkers (unset: Vitest's own, available CPUs minus one).
//  - UNIT_NODE_NO_ISOLATE=1: the node project runs its files without a fresh module graph each (isolate: false).
//  - UNIT_DEPS_OPTIMIZER=<pkg>,...: the node project pre-bundles these packages with Vitest's deps.optimizer.ssr, for this
//    run only (the bundle sits in node_modules/.vite of the job's own checkout; no cache carries it to another run).
//  - UNIT_SERVER_PURE=1: the server files in server/testing/binding-free.ts run in their own Workers project,
//    server-pure, with every binding but no migrations applied. Its canary (server/testing/binding-free.canary.test.ts)
//    fails in the wrong runtime, and a file there that needs a migrated table fails on the missing table.
function unitSwitch(name: string, pattern: RegExp): string | undefined {
  const value = process.env[name]
  if (value === undefined || value === '') return undefined
  if (!pattern.test(value)) throw new Error(`vitest.config.ts: ${name}=${JSON.stringify(value)} doesn't match ${pattern}`)
  return value
}
const maxWorkers = unitSwitch('UNIT_MAX_WORKERS', /^[2-8]$/)
const nodeNoIsolate = unitSwitch('UNIT_NODE_NO_ISOLATE', /^1$/) === '1'
const depsOptimizer = unitSwitch('UNIT_DEPS_OPTIMIZER', /^[@a-z0-9][\w@./-]*(,[@a-z0-9][\w@./-]*)*$/)?.split(',')
const serverPure = unitSwitch('UNIT_SERVER_PURE', /^1$/) === '1'
const alias = {
  // The demo client entry, as in tsconfig.app.json; vite.config.ts picks it by mode.
  '@client': fileURLToPath(new URL('./src/agent/client.demo.ts', import.meta.url)),
  '@sample': fileURLToPath(new URL('./src/agent/sample-data', import.meta.url)),
  // W1's test issuer, as in the test build (vite.config.ts): its tests import the real one.
  '@test-issuer': fileURLToPath(new URL('./server/auth/test-issuer.ts', import.meta.url)),
  // The scripted model, as in the test build (vite.config.ts).
  '@scripted-model': fileURLToPath(new URL('./test/scripted-model/index.ts', import.meta.url)),
  // P4's test-build controls (server/ops/test-controls.ts), as in the test build (vite.config.ts).
  '@test-controls': fileURLToPath(new URL('./server/ops/test-controls.ts', import.meta.url)),
  // The test shop override (server/egress/test-shop.ts), as in the test and eval builds (vite.config.ts).
  '@test-shop': fileURLToPath(new URL('./server/egress/test-shop.ts', import.meta.url)),
  // P5 W5's test-fakes hook (server/ops/test-fakes.ts), as in the test build (vite.config.ts).
  '@test-fakes': fileURLToPath(new URL('./server/ops/test-fakes.ts', import.meta.url)),
  // The eval trace, as in the eval build (vite.config.ts): its tests import the real one. Code that reads it is switched by
  // `__INHOUSE_EVAL_BUILD__` (false below), so every other test sees a product build.
  '@eval-trace': fileURLToPath(new URL('./server/eval-trace/on.ts', import.meta.url)),
  '@': fileURLToPath(new URL('./src', import.meta.url)),
}

const workersRuntime = () =>
  cloudflareTest(async () => ({
    wrangler: { configPath: './wrangler.test.jsonc' },
    miniflare: {
      compatibilityDate: '2026-11-11',
      bindings: { TEST_MIGRATIONS: await readD1Migrations(fileURLToPath(new URL('./server/migrations', import.meta.url))) },
      // Test-only: the restore's target. A second local D1, never in any wrangler config.
      d1Databases: { RESTORE_DB: '00000000-0000-4000-8000-000000000002' },
      // wrangler.test.jsonc binds the hub's ReadGateway as HUB (p4-h1.md OC 4), and workerd refuses to start
      // with a binding to a Worker it doesn't run. The server tests never reach the hub (H1's route takes a
      // `ReadGatewayLike` it's handed), so HUB here is a stand-in that answers 503 and names itself.
      // HUB_CONNECT (the hub's ConnectGateway) likewise; connect.test.ts hands its handlers a fake gateway.
      serviceBindings: {
        HUB: () => new Response('HUB is a stand-in in the server tests (vitest.config.ts)', { status: 503 }),
        HUB_CONNECT: () => new Response('HUB_CONNECT is a stand-in in the server tests (vitest.config.ts)', { status: 503 }),
        // HUB_DELIVERY (the hub's DeliveryGateway) likewise; the notify tests hand the server a fake gateway.
        HUB_DELIVERY: () => new Response('HUB_DELIVERY is a stand-in in the server tests (vitest.config.ts)', { status: 503 }),
        // HUB_WRITE (the hub's WriteGateway) likewise; outbox tests hand the dispatcher a fake gateway.
        HUB_WRITE: () => new Response('HUB_WRITE is a stand-in in the server tests (vitest.config.ts)', { status: 503 }),
      },
    },
  }))

export default defineConfig({
  resolve: { alias },
  // The test and eval builds' compile-time switches (vite.config.ts): off here, as in the product build; the release is `test`.
  define: { __INHOUSE_TEST_BUILD__: 'false', __INHOUSE_EVAL_BUILD__: 'false', __RELEASE_SHA__: JSON.stringify('test') },
  test: {
    // Fails a hang fast. The heaviest properties (brand-agent A9, questions Q1 to Q5) take 3 to 5 s on a laptop and timed
    // out here on a runner up to 8 times slower under load, so they run time-boxed inside it with a floor of runs
    // (server/testing/time-boxed.ts, CH-16). Never raised to make a slow test pass.
    testTimeout: 25_000,
    // When CONTRACT_REAL_ORIGIN is set (e2e/support/test-build/serve.ts, CI's test-build contract step), the live
    // contract files (`agent.contract.test.ts`, `targets/real/watch.live.test.ts`) share one `wrangler dev` instance
    // and one local D1 SQLite file, and write directly to that file via `node:sqlite` (`seedWaitingMemory`,
    // `seedUnreadNotice`). Miniflare's local D1 runs inside a workerd Durable Object (`D1DatabaseObject`) with no
    // `busy_timeout` for an external OS process holding `BEGIN IMMEDIATE`, so parallel test files fail with
    // `D1_ERROR: database is locked: SQLITE_BUSY` and race on shared routines/files/notices. Serialise test files
    // whenever CONTRACT_REAL_ORIGIN is set; normal `npm run test:unit` runs stay parallel.
    fileParallelism: !process.env.CONTRACT_REAL_ORIGIN,
    // Under --shard with UNIT_TIMINGS set (ci.yml's unit jobs), the shards split by measured time; otherwise Vitest's own.
    sequence: { sequencer: UnitShardSequencer },
    ...(maxWorkers ? { maxWorkers: Number(maxWorkers) } : {}),
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: [
            'src/**/*.property.test.ts', 'src/**/*.test.ts', 'build-support/**/*.test.ts', 'e2e/support/**/*.test.ts',
            'ops/**/*.test.ts', 'shared/**/*.test.ts', 'evals/**/*.test.ts', 'scripts/**/*.test.mjs',
            // The planted leak build-support/unhandled-errors.test.ts runs vitest on (CH-25); never in the suite itself.
            ...(process.env.INHOUSE_LEAK_PROBE === '1' ? ['build-support/leak-probe/*.probe.ts'] : []),
          ],
          // P8's ops jobs import `cloudflare:test`, so they run in the `server` project.
          // The hub's two script tests use Node's built-in runner (node:test) and run in the `hub` CI job with `node --test`
          // (P4, fleet/watch); vitest finds no suite in them.
          exclude: ['**/node_modules/**', ...OPS_JOB_TESTS, 'scripts/check-hub-build.test.mjs', 'scripts/check-hub-config.test.mjs'],
          environment: 'node',
          // This run's property seed (PROP_SEED, printed above); the demo engine's background loads, awaited before a file ends.
          setupFiles: [PROP_SEED, 'src/agent/testing/settle-engine.ts'],
          // The contract suite's real target (src/agent/contract/targets.ts reads it with `inject`): the test build's
          // origin, set by e2e/support/test-build/serve.ts. Read here from the environment, so it can't be dropped on the way.
          provide: { contractRealOrigin: process.env.CONTRACT_REAL_ORIGIN ?? '', ...propProvide },
          // Node 24.11.1 has a V8 garbage-collector bug: a mark-compact pass crashes with SIGSEGV
          // (ClearStaleLeftTrimmedPointerVisitor) when it meets a baseline (Sparkplug) frame. The property tests hit it on long
          // strings (6 of 10 runs of 1000 cases). Turning Sparkplug off passed 8 of 8. CI runs Node 26; the flag is for local
          // Node 24.11.1, which engines >=24 allows. Remove it once the supported floor is past the bug (check by running
          // VITE_PROP_RUNS=1000 npm run test:unit ten times without the flag).
          execArgv: ['--no-sparkplug'],
          ...(nodeNoIsolate ? { isolate: false } : {}),
          ...(depsOptimizer ? { deps: { optimizer: { ssr: { enabled: true, include: depsOptimizer } } } } : {}),
        },
      },
      {
        extends: true,
        plugins: [workersRuntime()],
        test: {
          name: 'server',
          // The Workers-pool leak probe (build-support/unhandled-errors.test.ts), collected only with INHOUSE_LEAK_PROBE=1.
          include: ['server/**/*.test.ts', ...OPS_JOB_TESTS, ...(process.env.INHOUSE_LEAK_PROBE === '1' ? ['build-support/leak-probe/*.workers-probe.ts'] : [])],
          ...(serverPure ? { exclude: ['**/node_modules/**', ...BINDING_FREE_FILES] } : {}),
          setupFiles: [PROP_SEED, 'server/testing/apply-migrations.ts', 'server/testing/timer-throws.ts'],
          provide: { ...propProvide, migrated: true },
        },
      },
      // CH-46's no-migration project (UNIT_SERVER_PURE=1 only): the same runtime and bindings, no migrations.
      ...(serverPure
        ? [{
            extends: true,
            plugins: [workersRuntime()],
            test: { name: 'server-pure', include: [...BINDING_FREE_FILES], setupFiles: [PROP_SEED, 'server/testing/timer-throws.ts'], provide: { ...propProvide, migrated: false } },
          }]
        : []),
    ],
  },
})
