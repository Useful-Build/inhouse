// The product build check (P1, C8; part 4 P2; part 5 the hub, P4; part 6 the eval build; part 7 the test shop, P4;
// part 8 the test issuer's header). Run in app/ after `npm run build`,
// `npm run build:product`, `npm run build:product-test` and `npm run build:product-eval`:
//   node scripts/check-product-build.mjs                      checks dist-product/ (must pass) and dist/ (must fail)
//   node scripts/check-product-build.mjs --product DIR --demo DIR --product-test DIR --product-eval DIR   other folders
//   ... --server DIR   the server source part 4 looks in for the test issuer (default server/; its tests use fixtures)
// The product build ships no sample data, mock code, demo controls or demo clock. Three client-output parts (1 to 3), each run on both builds:
//   1. Canary strings in the client output: the sample brand's and people's names, the brand's email domain and the user's
//      email (read from src/agent/sample-data/) and a
//      marker constant each from the mock (mock-saved.ts), demo-controls.ts and demo-clock.ts. Unique strings only, never common words or
//      method names a library also uses.
//   2. The module graph: the build writes every module id it bundled to <build>/client-modules.json (vite.config.ts,
//      writeModuleList). Fails when a module under src/agent/sample-data/, or mock (mock.ts or any mock-*.ts part), demo-controls, demo-clock or client.demo,
//      is in it. A string scan alone can't prove a tree-shaken or renamed import is gone.
//   3. Copied files: no file of public-demo/ (the demo-only public files; its top-level entries make the pattern) in the client output.
// The same three parts run on the demo build and must each FAIL there: a check that passes on the demo scanned the wrong
// folder or looks for the wrong thing, so it can't go green by accident. Exit code 0 only when the product build is clean
// and every part caught the demo.
//   4. The server bundle scan: the deployable Worker output (the product build's Worker folder, the one with a
//      wrangler.json beside client/, which `wrangler deploy -c <it>/wrangler.json` uploads as built) holds no test-issuer
//      canary (INHOUSE_TEST_ISSUER_CANARY_7f3c) and no `test-issuer` module in its graph (<build>/server-modules.json).
//      Its proof is the test build (dist-product-test/), where the canary MUST always be found: with no canary there
//      the scan proves nothing, and the check fails.
//      P3 PR0: the same for the scripted model (app/test/scripted-model/, `@scripted-model` in vite.config.ts): its canary
//      (SCRIPTED_MODEL_CANARY) and its modules never in the deployable Worker, and its canary always in the test build.
//      P4 wave 4: the same for the test-build controls (server/ops/test-controls.ts, `@test-controls`, route 67): their
//      canary (TEST_CONTROLS_CANARY) and module never in the deployable Worker, and the canary always in the test build.
//   5. The hub (P4, p4-h1.md OC 4): the connector hub is its own Worker, reached only through the HUB service binding. No
//      module under hub/ in either Worker's graph, and a server source may name a hub file only as `import type` of
//      hub/index/contract.ts (plain types, erased at build). The hub's own bundles keep their scan (check-hub-build.mjs).
//   6. The eval trace (p3-eval-observability rev 2, rec 1): `@eval-trace` resolves to server/eval-trace/on.ts in the eval
//      build only (vite.config.ts). Its canary (EVAL_CANARY) and that module are in neither the deployable Worker nor the
//      test build's (built from PR code on every PR); the eval build must carry both, or the scan proves nothing; and the
//      eval build carries no scripted model (it runs the real model).
//   7. The test shop override (P4, the morning-check set run remotely): `@test-shop` resolves to server/egress/test-shop.ts
//      in the test and eval builds only (vite.config.ts). That module, its canary (TEST_SHOP_CANARY) and the hub option's
//      name (`testShopHost`, hub/index/contract.ts) are nowhere in the deployable Worker; the test and eval builds must carry
//      the canary and the module, or the scan proves nothing.
//   8. The test issuer's header (the eval deployment behind Access): X-Inhouse-Test-Assertion, which test and eval builds'
//      authenticate.ts reads the test issuer's JWT from, is named nowhere in the deployable Worker (any case), and is in
//      the test and the eval builds, or the scan proves nothing.
//   9. The test-fakes hook (P5 W5, route 76): `@test-fakes` resolves to server/ops/test-fakes.ts in the test build only
//      (vite.config.ts), not in the eval build, which is deployed. That module (which calls notification_send as a named
//      member and the hub's ReadGateway with a run scope), its canary (TEST_FAKES_CANARY) and that run scope's
//      synthetic principal (`m_test_fakes`) are in neither the deployable Worker nor the eval build, source maps
//      included; the test build must carry all three, or the scan proves nothing. (Part 9: P4 holds parts 7, the test shop, and 8, the test issuer's header.)
//  10. The diagram frame's wrapper page (P6, #935 review): the product and the demo client output each hold
//      diagram-wrapper.html and, in their _headers, the `/diagram-wrapper` block exactly as public/_headers has it (its
//      own policy, with `frame-src 'none'`, in place of the app's; build-support/diagram-frame.test.ts pins that block to
//      DIAGRAM_WRAPPER_HEADERS). A build that would serve the page without it fails here, before it can deploy.
//  11. The side panel's viewers (PDF.js and react-pdf, SheetJS, Shiki, and the views and highlighter that use them) and
//      the chat's picture popup (with its SVG size reader) are in no chunk of the first load, in the product and the
//      demo build: the first load is index.html's scripts and what they import statically, as check-bundle.mjs reads
//      it, and each chunk's modules come from <build>/client-chunks.json (vite.config.ts, writeModuleList). Each build
//      must also carry PDF.js, Shiki, the highlighter and the picture popup in some later chunk and SheetJS's worker
//      file, or the scan proves nothing.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { firstLoadFiles } from './first-load.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  if (i === -1) return fallback
  if (!args[i + 1] || args[i + 1].startsWith('--')) { console.error(`check-product-build: ${name} needs a folder.`); process.exit(2) }
  return resolve(args[i + 1])
}
const productDir = flag('--product', join(root, 'dist-product'))
const demoDir = flag('--demo', join(root, 'dist'))
const productTestDir = flag('--product-test', join(root, 'dist-product-test'))
const productEvalDir = flag('--product-eval', join(root, 'dist-product-eval'))
const serverDir = flag('--server', join(root, 'server'))

const fail = msg => { console.error(`check-product-build: ${msg}`); process.exit(2) }
const readJson = rel => JSON.parse(readFileSync(join(root, 'src/agent/sample-data', rel), 'utf8'))

// ---------- the canaries ----------
const MARKERS = ['inhouse-canary:mock', 'inhouse-canary:demo-controls', 'inhouse-canary:demo-clock']
// Full names and the brand's name from the sample data itself, so the list follows the data. A name is only a canary at
// two words or more: a one-word name could be anything a library says.
const sampleNames = () => {
  const meta = readJson('meta.json')
  const people = readJson('people-and-rules.json')
  const names = [meta.brand?.name, meta.currentUser?.name, ...(people.members ?? []).map(m => m.name)]
  const full = [...new Set(names.filter(n => typeof n === 'string' && /\s/.test(n.trim())).map(n => n.trim()))]
  if (!full.some(n => n === meta.brand?.name)) fail('src/agent/sample-data/meta.json has no brand name to use as a canary.')
  if (full.length < 3) fail(`only ${full.length} sample names found in src/agent/sample-data/ to use as canaries; the data's shape changed.`)
  return full
}
// The sample brand's email domain and the signed-in person's address: unique strings the product has no reason to carry.
const sampleEmails = () => {
  const meta = readJson('meta.json')
  const found = [meta.brand?.emailDomain, meta.currentUser?.email].filter(e => typeof e === 'string' && e.trim())
  if (found.length < 2) fail('src/agent/sample-data/meta.json has no brand.emailDomain or currentUser.email to use as canaries.')
  return found.map(e => e.trim())
}
const CANARIES = [...sampleNames(), ...sampleEmails(), ...MARKERS]

// ---------- a build's files ----------
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]))
const TEXT = /\.(js|mjs|css|html|json|svg|txt|map)$/

/** A build folder as the Cloudflare Vite plugin writes it: <dir>/client (served files) and <dir>/client-modules.json beside it. */
function open(dir, label) {
  if (!existsSync(dir)) fail(`${label} build folder ${dir} doesn't exist. Run its build first.`)
  const clientDir = [join(dir, 'client'), dir].find(d => existsSync(join(d, 'index.html')))
  if (!clientDir) fail(`${label}: no client/index.html or index.html in ${dir}. The build output changed shape, or it didn't run.`)
  const list = join(clientDir, '..', 'client-modules.json')
  if (!existsSync(list)) fail(`${label}: ${relative(root, list)} is missing. vite.config.ts's writeModuleList writes it at build time.`)
  const modules = JSON.parse(readFileSync(list, 'utf8'))
  if (!Array.isArray(modules) || modules.length === 0) fail(`${label}: ${relative(root, list)} is empty.`)
  return { clientDir, modules, files: walk(clientDir) }
}

// ---------- the three parts: each returns what it found ----------
/** 1. Canaries in the client output. */
function canaries({ files }) {
  const found = []
  for (const f of files.filter(f => TEXT.test(f))) {
    const text = readFileSync(f, 'utf8')
    for (const c of CANARIES) if (text.includes(c)) found.push(`"${c}" in ${relative(root, f)}`)
  }
  return found
}

/** 2. Modules that must not be in the graph. Ids are relative to app/ with forward slashes, maybe with a ?query. */
const FORBIDDEN = /(^|\/)src\/agent\/(sample-data\/|(mock(-[\w-]+)?|demo-controls|demo-clock|client\.demo)\.[cm]?[jt]sx?($|\?))/
function moduleGraph({ modules }) {
  return modules.filter(id => FORBIDDEN.test(id)).map(id => `module ${id}`)
}

/**
 * 3. The demo-only public files (everything under public-demo/) copied into the output. The pattern comes from public-demo/'s
 * own top-level entries, so a new folder there is covered; and any output file at the same path as a public-demo/ file fails.
 */
const PUBLIC_DEMO = join(root, 'public-demo')
if (!existsSync(PUBLIC_DEMO)) fail('public-demo/ is missing: the copied-files check has nothing to compare against.')
// Dotfiles (a Finder .DS_Store) are never demo content and are gitignored, so they're left out on both sides.
const publicDemoTop = readdirSync(PUBLIC_DEMO).filter(n => !n.startsWith('.'))
if (publicDemoTop.length === 0) fail('public-demo/ is empty: the copied-files check has nothing to compare against.')
const publicDemoFiles = new Set(walk(PUBLIC_DEMO).map(f => relative(PUBLIC_DEMO, f).split(sep).join('/')).filter(f => !f.split('/').some(p => p.startsWith('.'))))
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const DEMO_ONLY_TOP = new RegExp(`^(${publicDemoTop.map(escapeRe).join('|')})(/|$)`)
function copiedFiles({ clientDir, files }) {
  return files.map(f => relative(clientDir, f).split(sep).join('/')).filter(p => DEMO_ONLY_TOP.test(p) || publicDemoFiles.has(p)).map(p => `file ${p}`)
}

const PARTS = [
  ['canary strings', canaries],
  ['module graph', moduleGraph],
  ['copied files', copiedFiles],
]

const product = open(productDir, 'product')
const demo = open(demoDir, 'demo')
let bad = false
const show = list => list.slice(0, 5).map(x => `    ${x}`).join('\n') + (list.length > 5 ? `\n    ... and ${list.length - 5} more` : '')

for (const [name, run] of PARTS) {
  const inProduct = run(product)
  if (inProduct.length) {
    bad = true
    console.error(`FAIL  ${name}: the product build (${relative(root, productDir)}) has what it must not:\n${show(inProduct)}`)
  } else console.log(`ok    ${name}: clean in the product build.`)
  const inDemo = run(demo)
  if (!inDemo.length) {
    bad = true
    console.error(`FAIL  ${name}: found nothing in the demo build (${relative(root, demoDir)}), so it proves nothing: it scanned the wrong folder or looks for the wrong thing.`)
  } else console.log(`ok    ${name}: caught the demo build (${inDemo.length} hit${inDemo.length === 1 ? '' : 's'}).`)
}

// ---------- 4. the server bundle scan ----------
const SERVER_CANARY = 'INHOUSE_TEST_ISSUER_CANARY_7f3c'
const TEST_ISSUER_MODULE = /test-issuer/
/** app/test/scripted-model/index.ts's SCRIPTED_MODEL_CANARY (check-product-build.test.mjs keeps the two equal). */
const SCRIPTED_CANARY = 'inhouse-scripted-model-canary-7f3c9b21'
const SCRIPTED_MODULE = /(^|\/)test\/scripted-model\//
/** app/server/ops/test-controls.ts's TEST_CONTROLS_CANARY (check-product-build.test.mjs keeps the two equal). */
const CONTROLS_CANARY = 'inhouse-test-controls-canary-5d81e0a7'
/** The real controls module only: the off stand-in (test-controls-off.ts) is what the deployable Worker bundles. */
const CONTROLS_MODULE = /(^|\/)server\/ops\/test-controls\.ts($|\?)/
/** The server's own sources (tests aside). */
const serverSources = () => (existsSync(serverDir) ? walk(serverDir).filter(f => /\.(ts|mts|js|mjs)$/.test(f) && !/\.test\.[a-z]+$/.test(f)) : [])
/** The Worker folder of a product build: the one subfolder (not client/) holding a wrangler.json. */
function workerDir(dir, label) {
  if (!existsSync(dir)) fail(`${label} build folder ${dir} doesn't exist. Run its build first.`)
  const found = readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name !== 'client' && existsSync(join(dir, d.name, 'wrangler.json')))
    .map(d => join(dir, d.name))
  if (found.length !== 1) fail(`${label}: expected one Worker folder with a wrangler.json in ${relative(root, dir)}, found ${found.length}.`)
  return found[0]
}
/** The module ids in a Worker's graph (<build>/server-modules.json, vite.config.ts). */
function serverModules(dir) {
  const list = join(dir, '..', 'server-modules.json')
  if (!existsSync(list)) fail(`${relative(root, list)} is missing. vite.config.ts's writeServerModuleList writes it in product builds.`)
  const modules = JSON.parse(readFileSync(list, 'utf8'))
  if (!Array.isArray(modules) || !modules.some(id => /(^|\/)server\/index\.ts$/.test(id))) fail(`${relative(root, list)} doesn't list server/index.ts: it's not the product Worker's graph.`)
  return modules
}
/** The needles in a Worker's files (its source maps included), and the modules in its graph that match one of `modules`. */
function scan(dir, needles, modules, { anyCase = false } = {}) {
  const fold = text => (anyCase ? text.toLowerCase() : text)
  const hits = []
  for (const f of walk(dir).filter(f => TEXT.test(f))) {
    const text = fold(readFileSync(f, 'utf8'))
    for (const n of needles) if (text.includes(fold(n))) hits.push(`"${n}" in ${relative(root, f)}`)
  }
  for (const id of serverModules(dir)) if (modules.some(re => re.test(id))) hits.push(`module ${id}`)
  return hits
}
/** What `hits` lack: each needle, and any module when `module` names one. Empty when the scan is proven. */
const lacks = (hits, needles, module) => [
  ...needles.filter(n => !hits.some(h => h.startsWith(`"${n}"`))).map(n => `no "${n}"`),
  ...(module === undefined || hits.some(h => h.startsWith('module ')) ? [] : [`no ${module} module`]),
]
const serverScan = dir => scan(dir, [SERVER_CANARY, SCRIPTED_CANARY, CONTROLS_CANARY], [TEST_ISSUER_MODULE, SCRIPTED_MODULE, CONTROLS_MODULE])
/** Hub modules in a Worker's graph (ids are relative to app/, so the hub's files start with hub/). */
const HUB_MODULE = /^hub\//
const hubModules = dir => serverModules(dir).filter(id => HUB_MODULE.test(id)).map(id => `module ${id}`)
/** The only hub file a server source may name, and only as `import type`. */
const HUB_CONTRACT = /(^|\/)hub\/index\/contract(\.ts)?$/
/** Every import or re-export of a hub file in the server's sources but `import type` of hub/index/contract.ts. */
function hubImports() {
  const found = []
  const statement = /\b(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g
  for (const f of serverSources()) {
    for (const m of readFileSync(f, 'utf8').matchAll(statement)) {
      const spec = m[3] ?? m[4]
      if (!/(^|\/)hub\//.test(spec)) continue
      if (m[1] === 'import' && m[2] && HUB_CONTRACT.test(spec)) continue
      found.push(`${relative(root, f)}: ${m[0].replace(/\s+/g, ' ')}`)
    }
  }
  return found
}
const productWorker = workerDir(productDir, 'product')
const inServer = serverScan(productWorker)
const hubIn = [...hubImports(), ...hubModules(productWorker)]
if (hubIn.length) {
  bad = true
  console.error(`FAIL  hub: the product Worker reaches hub code other than \`import type\` of hub/index/contract.ts:\n${show(hubIn)}`)
} else console.log('ok    hub: no hub module in the deployable Worker, and the server names hub/index/contract.ts as types only.')
if (inServer.length) {
  bad = true
  console.error(`FAIL  server bundle: the deployable Worker (${relative(root, productWorker)}) has the test issuer, the scripted model or the test controls:\n${show(inServer)}`)
} else console.log(`ok    server bundle: no test issuer, no scripted model and no test controls in the deployable Worker (${relative(root, productWorker)}).`)
const testWorker = workerDir(productTestDir, 'product-test')
const inTest = serverScan(testWorker)
const hubInTest = hubModules(testWorker)
if (hubInTest.length) {
  bad = true
  console.error(`FAIL  hub: the test build's product Worker bundles hub modules (the hub runs as its own Worker):\n${show(hubInTest)}`)
}
// The proof is always required: the test build must carry each canary, or the scan proves nothing.
for (const [what, canary] of [['test issuer', SERVER_CANARY], ['scripted model', SCRIPTED_CANARY], ['test controls', CONTROLS_CANARY]]) {
  if (lacks(inTest, [canary]).length) {
    bad = true
    console.error(`FAIL  server bundle: no "${canary}" in the test build (${relative(root, testWorker)}), so the scan proves nothing for the ${what}.`)
  } else console.log(`ok    server bundle: caught the ${what} in the test build.`)
}

// ---------- 6. the eval trace ----------
/** app/server/eval-trace/on.ts's EVAL_TRACE_CANARY (check-product-build.test.mjs keeps the two equal). */
const EVAL_CANARY = 'inhouse-eval-trace-canary-5d1e8a40'
/** vite.config.ts's `@eval-trace` target in the eval build (check-product-build.test.mjs pins it to the real file and the alias). */
const EVAL_MODULE_PATH = 'server/eval-trace/on.ts'
const EVAL_MODULE = new RegExp('(^|/)' + escapeRe(EVAL_MODULE_PATH) + '($|\\?)')
const evalTraceScan = dir => scan(dir, [EVAL_CANARY], [EVAL_MODULE])
for (const [label, dir] of [['the deployable Worker', productWorker], ['the test build', testWorker]]) {
  const trace = evalTraceScan(dir)
  if (trace.length) {
    bad = true
    console.error(`FAIL  eval trace: ${label} (${relative(root, dir)}) has the eval trace:\n${show(trace)}`)
  } else console.log(`ok    eval trace: not in ${label} (${relative(root, dir)}).`)
}
const evalWorker = workerDir(productEvalDir, 'product-eval')
const inEval = evalTraceScan(evalWorker)
const missing = lacks(inEval, [EVAL_CANARY], EVAL_MODULE_PATH)
if (missing.length) {
  bad = true
  console.error(`FAIL  eval trace: the eval build (${relative(root, evalWorker)}) has ${missing.join(' and ')}, so the scan proves nothing.`)
} else console.log(`ok    eval trace: caught the eval build (${inEval.length} hits).`)
const scriptedInEval = scan(evalWorker, [SCRIPTED_CANARY], [SCRIPTED_MODULE])
if (scriptedInEval.length) {
  bad = true
  console.error(`FAIL  eval trace: the eval build carries the scripted model (${relative(root, evalWorker)}):\n${show(scriptedInEval)}`)
} else console.log('ok    eval trace: no scripted model in the eval build.')

// ---------- 7. the test shop override ----------
/** app/server/egress/test-shop.ts's TEST_SHOP_CANARY (check-product-build.test.mjs keeps the two equal). */
const TEST_SHOP_CANARY = 'inhouse-test-shop-canary-9c4e17b2'
/** hub/index/contract.ts's CallToolOptions field: only the test and eval builds ever send it. */
const TEST_SHOP_OPTION = 'testShopHost'
/** The real module only: the off stand-in (test-shop-off.ts) is what the deployable Worker bundles. */
const TEST_SHOP_MODULE = /(^|\/)server\/egress\/test-shop\.ts($|\?)/
/** The override's canary and option name in a Worker's files, and its module in the Worker's graph. */
const testShopScan = dir => scan(dir, [TEST_SHOP_CANARY, TEST_SHOP_OPTION], [TEST_SHOP_MODULE])
const testShopInProduct = testShopScan(productWorker)
if (testShopInProduct.length) {
  bad = true
  console.error(`FAIL  test shop: the deployable Worker (${relative(root, productWorker)}) has the test shop override:\n${show(testShopInProduct)}`)
} else console.log(`ok    test shop: not in the deployable Worker (${relative(root, productWorker)}).`)
for (const [label, dir] of [['the test build', testWorker], ['the eval build', evalWorker]]) {
  const missing = lacks(testShopScan(dir), [TEST_SHOP_CANARY], 'server/egress/test-shop.ts')
  if (missing.length) {
    bad = true
    console.error(`FAIL  test shop: ${label} (${relative(root, dir)}) has ${missing.join(' and ')}, so the scan proves nothing.`)
  } else console.log(`ok    test shop: caught ${label}.`)
}

// ---------- 8. the test issuer's header ----------
/**
 * app/server/auth/test-issuer.ts's TEST_ASSERTION_HEADER (check-product-build.test.mjs keeps the two equal): test and eval
 * builds read the test issuer's JWT from it behind Access. It must never name itself in the deployable Worker (whose
 * authenticate.ts reads Cf-Access-Jwt-Assertion alone), and must be in the test and eval builds, or the scan proves nothing.
 */
const TEST_ASSERTION = 'X-Inhouse-Test-Assertion'
/** Files of a Worker that name the header, in any case. */
const assertionScan = dir => scan(dir, [TEST_ASSERTION], [], { anyCase: true })
const assertionInProduct = assertionScan(productWorker)
if (assertionInProduct.length) {
  bad = true
  console.error(`FAIL  test issuer's header: the deployable Worker (${relative(root, productWorker)}) names it:\n${show(assertionInProduct)}`)
} else console.log(`ok    test issuer's header: not in the deployable Worker (${relative(root, productWorker)}).`)
for (const [label, dir] of [['the test build', testWorker], ['the eval build', evalWorker]]) {
  if (!assertionScan(dir).length) {
    bad = true
    console.error(`FAIL  test issuer's header: no "${TEST_ASSERTION}" in ${label} (${relative(root, dir)}), so the scan proves nothing (and the build can't sign in behind Access).`)
  } else console.log(`ok    test issuer's header: caught ${label}.`)
}

// ---------- 9. the test-fakes hook ----------
/** app/server/ops/test-fakes.ts's TEST_FAKES_CANARY (check-product-build.test.mjs keeps the two equal). */
const TEST_FAKES_CANARY = 'inhouse-test-fakes-canary-6b2f90d4'
/** The synthetic principal the hook's `hub` op calls the ReadGateway as (test-fakes.ts): a run scope only it builds. */
const TEST_FAKES_PRINCIPAL = 'm_test_fakes'
/** The real module only: the off stand-in (test-fakes-off.ts) is what every other build bundles. */
const TEST_FAKES_MODULE = /(^|\/)server\/ops\/test-fakes\.ts($|\?)/
/** The hook's canary and synthetic principal in a Worker's files (its source maps included), and its module in the graph. */
const testFakesScan = dir => scan(dir, [TEST_FAKES_CANARY, TEST_FAKES_PRINCIPAL], [TEST_FAKES_MODULE])
for (const [label, dir] of [['the deployable Worker', productWorker], ['the eval build', evalWorker]]) {
  const hits = testFakesScan(dir)
  if (hits.length) {
    bad = true
    console.error(`FAIL  test fakes: ${label} (${relative(root, dir)}) has the test-fakes hook:\n${show(hits)}`)
  } else console.log(`ok    test fakes: not in ${label} (${relative(root, dir)}).`)
}
const fakesMissing = lacks(testFakesScan(testWorker), [TEST_FAKES_CANARY, TEST_FAKES_PRINCIPAL], 'server/ops/test-fakes.ts')
if (fakesMissing.length) {
  bad = true
  console.error(`FAIL  test fakes: the test build (${relative(root, testWorker)}) has ${fakesMissing.join(' and ')}, so the scan proves nothing.`)
} else console.log('ok    test fakes: caught the test build.')

// ---------- 10. the diagram frame's wrapper page ----------
const WRAPPER_PATH = '/diagram-wrapper'
const WRAPPER_FILE = 'diagram-wrapper.html'
/** The header lines of a `_headers` file's block for `path` (each trimmed), or null without one. */
function headersBlock(text, path) {
  const lines = text.split('\n')
  const start = lines.findIndex(l => l.trimEnd() === path)
  if (start === -1) return null
  const out = []
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line) || !line.trim()) break
    out.push(line.trim())
  }
  return out
}
const sourceBlock = headersBlock(readFileSync(join(root, 'public/_headers'), 'utf8'), WRAPPER_PATH)
if (!sourceBlock?.length) fail(`public/_headers has no ${WRAPPER_PATH} block to check the builds against.`)
function wrapperScan({ clientDir }) {
  const problems = []
  if (!existsSync(join(clientDir, WRAPPER_FILE))) problems.push(`no ${WRAPPER_FILE}`)
  const headersFile = join(clientDir, '_headers')
  const built = existsSync(headersFile) ? headersBlock(readFileSync(headersFile, 'utf8'), WRAPPER_PATH) : null
  if (!built) problems.push(`no ${WRAPPER_PATH} block in ${existsSync(headersFile) ? '_headers' : 'a _headers file (there is none)'}`)
  else if (JSON.stringify(built) !== JSON.stringify(sourceBlock)) problems.push(`a ${WRAPPER_PATH} block in _headers that isn't public/_headers' own`)
  return problems
}
for (const [label, build, dir] of [['the product build', product, productDir], ['the demo build', demo, demoDir]]) {
  const problems = wrapperScan(build)
  if (problems.length) {
    bad = true
    console.error(`FAIL  diagram wrapper: ${label} (${relative(root, dir)}) has ${problems.join(' and ')}, so it would serve the diagram frame's wrapper page without its own policy.`)
  } else console.log(`ok    diagram wrapper: ${label} serves it under its own block.`)
}

// ---------- 11. the side panel's viewers stay out of the first load ----------
const VIEWER_MODULE = /(^|\/)node_modules\/(pdfjs-dist|react-pdf|xlsx|shiki|@shikijs\/[a-z-]+)\//
const VIEWER_SOURCE = /(^|\/)src\/(screens\/chat\/(panel\/(PdfView|Workbook|TextView|xlsx-read|xlsx\.worker)|ImageWindow)|lib\/(highlight|svg-size))\.tsx?($|\?)/
const isViewer = id => VIEWER_MODULE.test(id) || VIEWER_SOURCE.test(id)
/** The client output's files (relative, forward slashes) that load before Today shows. */
function firstLoad(clientDir) {
  try {
    return new Set(firstLoadFiles(clientDir).map(f => relative(clientDir, f).split(sep).join('/')))
  } catch (e) {
    return fail(e.message)
  }
}
function viewerScan({ clientDir, files }) {
  const list = join(clientDir, '..', 'client-chunks.json')
  if (!existsSync(list)) fail(`${relative(root, list)} is missing. vite.config.ts's writeModuleList writes it at build time.`)
  const chunks = Object.entries(JSON.parse(readFileSync(list, 'utf8')))
  const initial = firstLoad(clientDir)
  const unknown = [...initial].filter(f => f.endsWith('.js') && !chunks.some(([file]) => file === f))
  if (unknown.length) fail(`${relative(root, list)} doesn't name ${unknown.join(', ')}, which the first load loads.`)
  const leaks = chunks.filter(([file]) => initial.has(file)).flatMap(([file, ids]) => ids.filter(isViewer).map(id => `${id} in ${file}`))
  const later = chunks.filter(([file]) => !initial.has(file)).flatMap(([, ids]) => ids)
  const missing = [
    ...(later.some(id => /node_modules\/pdfjs-dist\//.test(id)) ? [] : ['PDF.js']),
    ...(later.some(id => /node_modules\/(shiki|@shikijs\/[a-z-]+)\//.test(id)) ? [] : ['Shiki']),
    ...(later.some(id => /(^|\/)src\/lib\/highlight\.ts$/.test(id)) ? [] : ['src/lib/highlight.ts']),
    ...(later.some(id => /(^|\/)src\/screens\/chat\/ImageWindow\.tsx$/.test(id)) ? [] : ['src/screens/chat/ImageWindow.tsx']),
    ...(files.some(f => /xlsx\.worker[-.][^/\\]*\.js$/.test(f)) ? [] : ["SheetJS's worker file"]),
  ]
  return { leaks, missing }
}
for (const [label, build, dir] of [['the product build', product, productDir], ['the demo build', demo, demoDir]]) {
  const { leaks, missing } = viewerScan(build)
  if (leaks.length) {
    bad = true
    console.error(`FAIL  viewers: ${label} (${relative(root, dir)}) loads a side panel viewer with Today:\n${show(leaks)}`)
  } else if (missing.length) {
    bad = true
    console.error(`FAIL  viewers: ${label} (${relative(root, dir)}) has no ${missing.join(', ')} in a later chunk, so the scan proves nothing.`)
  } else console.log(`ok    viewers: ${label} loads none of them with Today.`)
}

process.exit(bad ? 1 : 0)
