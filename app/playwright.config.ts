import { defineConfig, devices } from '@playwright/test'
import type { PlaywrightTestProject } from '@playwright/test'
import { existsSync } from 'node:fs'
import { TEST_BUILD_HUB_CONFIG, TEST_BUILD_WORKER_CONFIG, testAccessConfig, testBuildPort, testIssuerJwks } from './e2e/support/test-build/issuer.ts'

// No Mac runs Playwright (AGENTS.md §4: E2E, a11y and visual run in GitHub CI, never locally): on macOS a run refuses
// unless CI is set. Listing tests (`--list`, as scripts/test-ids.mjs does) starts no browser or server, so it stays
// allowed. No lock exempts it: the heavy lock's one laptop exception is `npm run dev`, which doesn't load this file.
if (process.platform === 'darwin' && !process.env.CI && !process.argv.includes('--list')) {
  throw new Error('Playwright runs in GitHub CI, never on a Mac (AGENTS.md §4). Push and read the CI logs and artifacts; to re-check some tests, dispatch targeted.yml (VERIFY.md §4).')
}

// Artifacts go to VERIFY_DIR when it's set, else to e2e-artifacts/. Runs against the
// production build.
const out = process.env.VERIFY_DIR ?? 'e2e-artifacts'
const port = Number(process.env.E2E_PORT ?? 5193)
const regression = /(visual|a11y)\.spec/
// The 30 fps motion check has its own project, added only when MOTION=1 (the `motion` workflow sets it), so
// `npm run test:e2e` and CI never run it: e2e/motion.spec.ts and the frame scenarios in e2e/motion/. Those named
// *.real.spec.ts run on the test build, in `motion-real` (MOTION=1 with E2E_TEST_BUILD).
const motion = /motion\.spec|e2e[\\/]motion[\\/].*\.spec\.ts$/
const motionReal = /e2e[\\/]motion[\\/].*\.real\.spec\.ts$/
// The visual baselines are Linux only (-linux.png). On macOS outside a container the visual projects match no test, so
// nothing is compared and no -darwin.png is written. `npm run test:visual:linux` runs them in the Playwright image.
const noVisual = process.platform === 'darwin'
if (noVisual && process.env.TEST_WORKER_INDEX === undefined) {
  console.warn('Visual tests are skipped on macOS: the baselines are Linux only. Run `npm run test:visual:linux` (Playwright Docker image) instead.')
}
const ci = !!process.env.CI
// Phone support is FROZEN (docs/decisions/0031-desktop-first-phone-frozen.md). The phone projects (`phone`, `visual-phone`,
// `real-phone`, `ship-phone`) stay registered under their usual conditions (SHIP, E2E_TEST_BUILD), so a command that names
// one still works, but unless PHONE=1 they match no test (`phoneGate`): no default run (CI, `npm run test:e2e`) pays for
// them. The one phone check that always runs is `phone-smoke` (e2e/phone-smoke.spec.ts). To unfreeze: set PHONE=1 on the
// e2e step and test-build job in ci.yml, add --project=real-phone to ci.yml's test-build and sandbox-test-deploy.yml, add
// --project=ship-phone to ship.yml, restore visual-phone in package.json's test:visual*, run baselines with phone=true.
// The full steps are in decision 0031.
const phoneOn = process.env.PHONE === '1'
const phoneGate = phoneOn ? {} : { testIgnore: /.*/ }
const phoneSmoke = /phone-smoke\.spec/
const phoneUse = { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: false }
// The diagram frame in Firefox and WebKit as well as Chromium. Diagrams used to be drawn in Chromium alone,
// and the frame leans on how an engine loads srcdoc pages and reports their loads. These two projects run the diagram
// specs only (`diagramEngines`), and only with E2E_ENGINES=1, which CI's e2e step sets (its Playwright image has every
// engine), so a local run needs no extra browsers. Run: E2E_ENGINES=1 npx playwright test --project=diagram-firefox --project=diagram-webkit.
const diagramEngines = /diagram-(engines|states)\.spec/
const engineProjects: PlaywrightTestProject[] = process.env.E2E_ENGINES === '1'
  ? [
      { name: 'diagram-firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } }, testMatch: diagramEngines },
      { name: 'diagram-webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } }, testMatch: diagramEngines },
    ]
  : []
// The ship specs (e2e/ship/) have their own projects, added only when SHIP=1 (the `ship` workflow sets it), so
// `npm run test:e2e` and CI never run them. Video is always on at the viewport's size and the browser is slowed so a
// person can follow it.
const ship = /e2e[\\/]ship[\\/]/
// The product build's specs (e2e/product/) run only in the `product` project, added only when E2E_PRODUCT=1, so no run
// builds the product until CI gains its product step. It serves dist-product/ (npm run build:product) on its own port
// with `wrangler dev` on the build's own Worker config: the Cloudflare plugin's .wrangler/deploy/config.json redirect,
// which `vite preview` follows, stays on the demo build (vite.config.ts). Every other project ignores e2e/product/.
// Run: npm run build:product && E2E_PRODUCT=1 npx playwright test --project=product.
const product = /e2e[\\/]product[\\/]/
const productPort = Number(process.env.E2E_PRODUCT_PORT ?? 5194)
const productURL = `http://localhost:${productPort}`
// The TEST BUILD's specs (P2, p2-design section 10): e2e/api/ (the `api` project, Playwright `request`) and e2e/real/
// (the `real-desktop` project, and `real-phone`, which runs only with PHONE=1, a browser with the CSP guard). Added only when E2E_TEST_BUILD=1; every
// other project ignores both folders. They run against dist-product-test/ (npm run build:product-test) under
// `wrangler dev` with a fresh local D1 (migrated and seeded first) and this run's test issuer key.
// Run: npm run build:product-test && E2E_TEST_BUILD=1 E2E_PREBUILT=1 npx playwright test --project=api --project=real-desktop (PHONE=1 makes --project=real-phone run tests)
// e2e/smoke/ (the `smoke` project, below) is ignored by every other project the same way, so it joins this pattern.
// E2E_TEST_BUILD_REMOTE: the same projects against a test build deployed elsewhere (the private ops repo's per-PR
// test-deploy workflow): BASE_URL is its one origin and TEST_ISSUER_PRIVATE_JWK_FILE that
// deploy's private key (e2e/support/test-build/issuer.ts reads both). No local server starts and no prebuilt build
// is needed; a test that reads or writes the local D1 (e2e/api/db.ts) skips itself there.
const testBuild = /e2e[\\/](api|real|smoke)[\\/]/
const testBuildRemote = !!process.env.E2E_TEST_BUILD_REMOTE
const testBuildOn = !!process.env.E2E_TEST_BUILD || testBuildRemote
if (testBuildRemote) {
  const missing = ['BASE_URL', 'TEST_ISSUER_PRIVATE_JWK_FILE'].filter(name => !process.env[name])
  if (missing.length > 0) throw new Error(`E2E_TEST_BUILD_REMOTE=1 runs against a deployed test build and needs ${missing.join(', ')}.`)
}
const testBuildPortNumber = testBuildPort()
const visualMatch = noVisual ? { testIgnore: /.*/ } : { testMatch: /visual\.spec/, testIgnore: [ship, product, testBuild] }
// E2E_NO_VISUAL=1: the visual-desktop project matches no test. ci.yml's e2e shards set it, since its visual job runs that
// project on its own (on a push to fleet/** a changed shot there warns and leaves a baseline patch instead of failing).
const visualDesktopMatch = process.env.E2E_NO_VISUAL === '1' ? { testIgnore: /.*/ } : visualMatch
// Visual shots draw text with greyscale anti-aliasing only. Chromium uses LCD (subpixel) anti-aliasing for text on a
// layer it doesn't composite and greyscale on one it does, and which elements it composites can differ from run to run
// (a chat's composer came out greyscale in some full-shard runs, LCD in the baseline). One mode makes the text the same
// whatever the layers.
const greyscaleText = { launchOptions: { args: ['--disable-lcd-text'] } }
const shipUse = (width: number, height: number) => ({
  ...devices['Desktop Chrome'],
  viewport: { width, height },
  video: { mode: 'on' as const, size: { width, height } },
  trace: 'on' as const,
  screenshot: 'off' as const,
  launchOptions: { slowMo: 1600 }, // a pause after every action so a person can follow; under ~3 s (a 4 s toast is checked)
})
const shipProjects: PlaywrightTestProject[] = process.env.SHIP
  ? [
      { name: 'ship-desktop', use: shipUse(1440, 900), testMatch: /e2e[\\/]ship[\\/].*\.spec\.ts$/, testIgnore: testBuild, timeout: 300_000 },
      { name: 'ship-phone', use: { ...shipUse(390, 844), hasTouch: true, isMobile: false }, testMatch: /e2e[\\/]ship[\\/].*\.spec\.ts$/, testIgnore: testBuild, timeout: 300_000, ...phoneGate },
    ]
  : []
// BASE_URL: run against a deployed preview. No local server then.
const baseURL = process.env.BASE_URL || `http://localhost:${port}`
const motionUse = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, trace: 'off' as const, screenshot: 'off' as const, video: 'on' as const }
const motionProject: PlaywrightTestProject[] = process.env.MOTION
  ? [
      { name: 'motion', use: motionUse, testMatch: motion, testIgnore: [testBuild, motionReal] },
      ...(testBuildOn ? [{ name: 'motion-real', use: motionUse, testMatch: motionReal }] : []),
    ]
  : []
const productProject: PlaywrightTestProject[] = process.env.E2E_PRODUCT
  ? [{ name: 'product', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: productURL }, testMatch: /e2e[\\/]product[\\/].*\.spec\.ts$/ }]
  : []
// The product server never builds: a build here would run beside the demo's `npm run build`, and the two share the
// Cloudflare plugin's deploy redirect. It serves the dist-product/ that `npm run build:product` wrote beforehand (CI's
// product step runs that first) and fails here, before any server starts, when it's missing. Since P2 the product build
// is the product Worker (server/, wrangler.product.jsonc), so its Worker config sits under inhouse_product/.
const productWorkerConfig = 'dist-product/inhouse_product/wrangler.json'
if (process.env.E2E_PRODUCT && !existsSync(new URL(productWorkerConfig, import.meta.url))) {
  throw new Error(`E2E_PRODUCT=1 serves the prebuilt product build, and ${productWorkerConfig} is missing. Run \`npm run build:product\` first.`)
}
if (testBuildOn && !testBuildRemote && !existsSync(new URL(TEST_BUILD_WORKER_CONFIG, import.meta.url))) {
  throw new Error(`E2E_TEST_BUILD=1 serves the prebuilt test build, and ${TEST_BUILD_WORKER_CONFIG} is missing. Run \`npm run build:product-test\` first.`)
}
const testBuildProjects: PlaywrightTestProject[] = testBuildOn
  ? [
      { name: 'api', testMatch: /e2e[\\/]api[\\/].*\.spec\.ts$/ },
      { name: 'real-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testMatch: /e2e[\\/]real[\\/].*\.spec\.ts$/ },
      { name: 'real-phone', use: phoneUse, testMatch: /e2e[\\/]real[\\/].*\.spec\.ts$/, ...phoneGate },
    ]
  : []
// The release smoke (e2e/smoke/, request only, read only): on the test build with E2E_TEST_BUILD=1 (CI), or against a
// release with SMOKE_BASE_URL (no local servers then, like BASE_URL). See the spec's header. Recording is off for this
// project, always: on a release the requests carry Access service-token headers, and a trace, video or report would
// keep them.
const smokeProject: PlaywrightTestProject[] = testBuildOn || process.env.SMOKE_BASE_URL
  ? [{ name: 'smoke', testMatch: /e2e[\\/]smoke[\\/].*\.spec\.ts$/, use: { trace: 'off', video: 'off', screenshot: 'off' } }]
  : []
// E2E_PREBUILT (CI): serve the build already in dist/ instead of building again.
const demoServer = {
  command: `${process.env.E2E_PREBUILT ? '' : 'npm run build && '}npx vite preview --port ${port} --strictPort`,
  url: `http://localhost:${port}`,
  reuseExistingServer: false,
  timeout: 180_000,
}
const productServer = {
  // `--local`: remote bindings off. The product config binds Workers AI (the egress's gateway, p3-design 8.2), which
  // `wrangler dev` otherwise serves through a remote proxy session that needs a Cloudflare login; the specs make no model call.
  command: `npx wrangler dev --local --config ${productWorkerConfig} --port ${productPort}`,
  url: productURL,
  reuseExistingServer: false,
  timeout: 180_000,
}
// The test build's server: a fresh local D1 (prepare.mjs migrates and seeds it), then `wrangler dev` on the test build's
// own Worker config with this run's public JWKS and INHOUSE_ACCESS on this run's port, both as --var (wrangler keeps
// everything after the first ':' as the value). The private key stays in the test runner (e2e/support/test-build/issuer.ts).
// P4 wave 4: the hub's test config rides along as the second config (issuer.ts, TEST_BUILD_HUB_CONFIG).
const testBuildServer = () => ({
  command: [
    'node e2e/support/test-build/prepare.mjs &&',
    `npx wrangler dev --config ${TEST_BUILD_WORKER_CONFIG} --config ${TEST_BUILD_HUB_CONFIG} --port ${testBuildPortNumber} --persist-to .wrangler/test-build`,
    `--var 'TEST_ISSUER_JWKS:${testIssuerJwks()}'`,
    `--var 'INHOUSE_ACCESS:${JSON.stringify(testAccessConfig())}'`,
  ].join(' '),
  url: `http://localhost:${testBuildPortNumber}`,
  reuseExistingServer: false,
  timeout: 180_000,
})
// BASE_URL: run the demo projects against a deployed preview, with no local demo server (SMOKE_BASE_URL: the release smoke, same). E2E_TEST_BUILD: a run of the
// test build's projects only, so no demo server either (the test-build CI job has no demo build to serve).
const webServers = [
  ...(process.env.BASE_URL || process.env.SMOKE_BASE_URL || testBuildOn ? [] : [demoServer]),
  ...(process.env.E2E_PRODUCT ? [productServer] : []),
  ...(testBuildOn && !testBuildRemote ? [testBuildServer()] : []),
]

// Playwright workers per run, 1 unless E2E_WORKERS says more (1 to 4; any other value stops the run, so a typo can't pass as 1).
// The default is what every run has used; a targeted run (.github/workflows/targeted.yml `workers`) trials more. One count
// covers every project in the run, so a run of the demo's quarters can't give the visual project fewer than the rest.
const workers = (() => {
  const v = process.env.E2E_WORKERS
  if (v === undefined || v === '') return 1
  if (!/^[1-4]$/.test(v)) throw new Error(`E2E_WORKERS must be 1 to 4, got "${v}"`)
  return Number(v)
})()

export default defineConfig({
  testDir: './e2e',
  // Playwright specs only: e2e/support/**/*.test.ts are Vitest unit tests (vitest.config.ts runs them).
  testMatch: /\.spec\.ts$/,
  timeout: 60_000,
  fullyParallel: false,
  retries: 0,
  workers,
  forbidOnly: ci,
  outputDir: `${out}/results`,
  // On CI also a JSON report, the run's test inventory (scripts/test-inventory.mjs): ci.yml checks each run's with it and
  // keeps it in the run's artifact, so a layout change can show it ran exactly the tests it ran before. Never against a
  // live release (SMOKE_BASE_URL): nothing more of that run is written down than already is. The quarantine reporter acts
  // only where CI sets INHOUSE_QUARANTINE=1 (scripts/quarantine.mjs has the lane's terms).
  reporter: [
    ['list'], ['html', { outputFolder: `${out}/report`, open: 'never' }],
    ...(ci && !process.env.SMOKE_BASE_URL ? [['json', { outputFile: `${out}/report.json` }] as const] : []),
    ['./e2e/support/quarantine-reporter.mjs'],
  ],
  use: {
    baseURL,
    // In CI, keep traces and screenshots of failed tests only, and no video: the trace already holds a snapshot of every
    // step, and recording every test's video cost time on each one (codebase health round, CH-11).
    trace: ci ? 'retain-on-failure' : 'on',
    video: ci ? 'off' : 'on',
    screenshot: ci ? 'only-on-failure' : 'on',
  },
  // The regression suite (visual.spec.ts, a11y.spec.ts) runs in its own projects only. A shot fails past 100 changed
  // pixels, a fixed count, so one missing icon fails even on a tall full-page shot.
  expect: { toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixels: 100 } },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testIgnore: [/phone/, regression, motion, ship, product, testBuild] },
    // The frozen phone specs (PHONE=1 only), and the smoke spec, which always runs (see phoneOn above).
    { name: 'phone', use: phoneUse, testMatch: /phone/, testIgnore: [phoneSmoke, ship, product, testBuild], ...phoneGate },
    { name: 'phone-smoke', use: phoneUse, testMatch: phoneSmoke },
    { name: 'visual-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, ...greyscaleText }, ...visualDesktopMatch },
    { name: 'visual-phone', use: { ...phoneUse, ...greyscaleText }, ...visualMatch, ...phoneGate },
    { name: 'a11y', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testMatch: /a11y\.spec/, testIgnore: [ship, product, testBuild] },
    ...engineProjects,
    // Videos and the per-frame JSON go to <out>/results. Run: MOTION=1 npx playwright test --project=motion, and on the
    // test build MOTION=1 E2E_TEST_BUILD=1 E2E_PREBUILT=1 npx playwright test --project=motion-real.
    ...motionProject,
    // Run: SHIP=1 BASE_URL=<preview> npx playwright test --project=ship-desktop (PHONE=1 makes --project=ship-phone run tests).
    ...shipProjects,
    ...productProject,
    // Run: see testBuild above.
    ...testBuildProjects,
    ...smokeProject,
  ],
  webServer: webServers.length ? webServers : undefined,
})
