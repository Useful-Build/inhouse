// scripts/check-product-build.mjs part 4: the test-build proof is always hard (exit 1 when the test build has no canary),
// whatever the server folder holds. Part 6: the eval trace in the eval build only. Part 7: the test shop. Part 8: the test
// issuer's header. Part 10: the diagram frame's wrapper page and its `_headers` block. Part 11: the side panel's viewers
// out of the first load. Builds are fixtures in temp dirs.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { SCRIPTED_MODEL_CANARY } from '../test/scripted-model/index.ts'
import { TEST_CONTROLS_CANARY } from '../server/ops/test-controls.ts'
import { EVAL_TRACE_CANARY } from '../server/eval-trace/on.ts'
import { TEST_SHOP_CANARY } from '../server/egress/test-shop.ts'
import { TEST_ASSERTION_HEADER } from '../server/auth/test-issuer.ts'
import { TEST_FAKES_CANARY } from '../server/ops/test-fakes.ts'

const script = fileURLToPath(new URL('./check-product-build.mjs', import.meta.url))
const CANARY = 'INHOUSE_TEST_ISSUER_CANARY_7f3c'
/** Part 8: the test and eval builds name the test issuer's header (authenticate.ts reads it behind Access). */
const HEADER = 'X-Inhouse-Test-Assertion'
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

/** Part 10: public/_headers as the build copies it to client/_headers, the wrapper page's block included. */
const HEADERS = readFileSync(fileURLToPath(new URL('../public/_headers', import.meta.url)), 'utf8')
const WRAPPER = { 'client/_headers': HEADERS, 'client/diagram-wrapper.html': '<!DOCTYPE html><html data-diagram-wrapper>' }

/**
 * Part 11: a client output whose first load (index.html's script and what it imports statically) carries no viewer, with
 * PDF.js, Shiki and the highlighter in a chunk it loads later (`import("./PdfView.js")`), the chat's picture popup in
 * another, and SheetJS's worker file.
 */
const VIEWERS = {
  files: {
    'client/assets/index.js': 'import"./shell.js";const v=()=>import("./PdfView.js"),w=()=>import("./ImageWindow.js");',
    'client/assets/shell.js': 'export const a=1',
    'client/assets/PdfView.js': 'export default 1',
    'client/assets/ImageWindow.js': 'export default 1',
    'client/assets/xlsx.worker-Ab12.js': 'self.onmessage=null',
  },
  chunks: {
    'assets/index.js': ['src/main.tsx'],
    'assets/shell.js': ['src/App.tsx', 'src/lib/highlight-lang.ts'],
    'assets/PdfView.js': ['node_modules/pdfjs-dist/build/pdf.mjs', 'node_modules/react-pdf/dist/index.js', 'node_modules/shiki/dist/core.mjs', 'node_modules/@shikijs/core/dist/index.mjs', 'src/lib/highlight.ts', 'src/screens/chat/panel/PdfView.tsx'],
    'assets/ImageWindow.js': ['src/screens/chat/ImageWindow.tsx', 'src/lib/svg-size.ts'],
  },
}
const VIEWER_SCRIPT = '<script type="module" crossorigin src="/assets/index.js"></script>'

/** A build folder as the Vite plugin writes it: client/, client-modules.json, client-chunks.json, one Worker folder, server-modules.json. */
function build(dir, { html = '<p>ok</p>', clientModules = ['src/main.tsx'], workerJs = 'export default {}', serverModules = ['server/index.ts'], extra = {}, wrapper = WRAPPER, viewers = VIEWERS } = {}) {
  for (const [rel, text] of Object.entries(wrapper)) put(join(dir, rel), text)
  put(join(dir, 'client/index.html'), html + VIEWER_SCRIPT)
  put(join(dir, 'client-modules.json'), JSON.stringify(clientModules))
  for (const [rel, text] of Object.entries(viewers.files)) put(join(dir, rel), text)
  if (viewers.chunks) put(join(dir, 'client-chunks.json'), JSON.stringify(viewers.chunks))
  put(join(dir, 'inhouse_product/wrangler.json'), '{}')
  put(join(dir, 'inhouse_product/index.js'), workerJs)
  put(join(dir, 'server-modules.json'), JSON.stringify(serverModules))
  for (const [rel, text] of Object.entries(extra)) put(join(dir, rel), text)
  return dir
}

// The eval build as vite.config.ts makes it: the eval trace's module in its graph and its canary in its Worker.
const EVAL = 'inhouse-eval-trace-canary-5d1e8a40'
const EVAL_MODULE = 'server/eval-trace/on.ts'
const EVAL_OK = { workerJs: `const f = 'eval (${EVAL})'; const h = '${HEADER}'`, serverModules: ['server/index.ts', EVAL_MODULE, 'server/eval-trace/off.ts'] }

function run({ server = {}, productTest = {}, product: productOpts = {}, productEval = EVAL_OK, demoWrapper = WRAPPER, demoViewers = VIEWERS } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'check-product-build-'))
  const product = build(join(tmp, 'product'), productOpts)
  // The demo build trips parts 1 to 3: a marker canary, a mock module and a public-demo/ file.
  const demo = build(join(tmp, 'demo'), { html: 'inhouse-canary:mock', clientModules: ['src/agent/mock.ts'], extra: { 'client/avatars/a.png': 'x' }, wrapper: demoWrapper, viewers: demoViewers })
  const test = build(join(tmp, 'product-test'), productTest)
  // null: no eval build folder at all.
  const evalBuild = productEval === null ? join(tmp, 'product-eval') : build(join(tmp, 'product-eval'), productEval)
  const serverDir = join(tmp, 'server')
  mkdirSync(serverDir)
  for (const [rel, text] of Object.entries(server)) put(join(serverDir, rel), text)
  return spawnSync('node', [script, '--product', product, '--demo', demo, '--product-test', test, '--product-eval', evalBuild, '--server', serverDir], { encoding: 'utf8' })
}

const PROOF_FAILED = `no "${CANARY}" in the test build`

test.each([
  ['nothing test-issuer shaped anywhere', {}],
  ['server/auth/test-issuer.ts exists', { server: { 'auth/test-issuer.ts': 'export {}' } }],
  ['the canary is in a file under server/', { server: { 'auth/other.ts': `export const c = '${CANARY}'` } }],
  ['the test build lists a test-issuer module', { productTest: { serverModules: ['server/index.ts', 'server/auth/test-issuer.ts'] } }],
])('%s: the proof fails with no canary in the test build', (_name, setup) => {
  const r = run(setup)
  expect(r.stderr).toContain(PROOF_FAILED)
  expect(r.stdout).not.toContain('note  server bundle')
  expect(r.status).toBe(1)
})

test('the issuer exists and the test build has the canary: the proof passes', () => {
  const r = run({ server: { 'auth/test-issuer.ts': `export const c = '${CANARY}'` }, productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'` } })
  expect(r.stdout).toContain('ok    server bundle: caught the test build')
  expect(r.status).toBe(0)
})

// P3 PR0: the scripted model (app/test/scripted-model/) never ships, and once the server imports it the test build must
// carry its canary. The canary is written out here, and checked against the module's own constant and the script's.
const SCRIPTED = 'inhouse-scripted-model-canary-7f3c9b21'
const ISSUER_OK = { server: { 'auth/test-issuer.ts': `export const c = '${CANARY}'` }, productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'` } }

test('a mock part (any src/agent/mock-*.ts) in the product graph fails like mock.ts itself', () => {
  for (const id of ['src/agent/mock.ts', 'src/agent/mock-core.ts', 'src/agent/mock-check-rules.ts']) {
    const r = run({ ...ISSUER_OK, product: { clientModules: ['src/main.tsx', id] } })
    expect(r.stdout + r.stderr).toContain(`module ${id}`)
    expect(r.status).toBe(1)
  }
})

test('the scripted canary is the module\'s and the script\'s', () => {
  expect(SCRIPTED_MODEL_CANARY).toBe(SCRIPTED)
  expect(readFileSync(script, 'utf8')).toContain(`const SCRIPTED_CANARY = '${SCRIPTED}'`)
})

test.each([
  ['its canary in the deployable Worker', { workerJs: `const c = '${SCRIPTED}'` }],
  ['its module in the deployable Worker\'s graph', { serverModules: ['server/index.ts', 'test/scripted-model/index.ts'] }],
])('the scripted model ships: %s fails the check', (_name, product) => {
  const r = run({ ...ISSUER_OK, product })
  // P4 wave 4: the message names the test controls too (was "has the test issuer or the scripted model").
  expect(r.stderr).toContain('has the test issuer, the scripted model or the test controls')
  expect(r.status).toBe(1)
})

test('the server imports @scripted-model: the test build must carry its canary', () => {
  const server = { ...ISSUER_OK.server, 'egress/model.ts': "import { createScriptedModel } from '@scripted-model'" }
  const without = run({ ...ISSUER_OK, server })
  expect(without.stderr).toContain(`the server imports @scripted-model but the test build`)
  expect(without.status).toBe(1)
  const withIt = run({ server, productTest: { workerJs: `const c = '${CANARY}'; const s = '${SCRIPTED}'; const h = '${HEADER}'` } })
  expect(withIt.stdout).toContain('ok    server bundle: caught the scripted model in the test build.')
  expect(withIt.status).toBe(0)
})

test('nothing imports @scripted-model yet: a note, and a test build without its canary passes', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('note  scripted model: no server source imports @scripted-model yet')
  expect(r.status).toBe(0)
  // A test file importing it doesn't count: only what the Worker can bundle.
  const testOnly = run({ ...ISSUER_OK, server: { ...ISSUER_OK.server, 'egress/model.test.ts': "import { x } from '@scripted-model'" } })
  expect(testOnly.status).toBe(0)
})

// P4 wave 4 (p4-w6.md OC 2): the test-build controls (server/ops/test-controls.ts, `@test-controls`, route 67) never ship,
// and once the server imports them the test build must carry their canary. The canary is written out here.
const CONTROLS = 'inhouse-test-controls-canary-5d81e0a7'
const IMPORTS_CONTROLS = { ...ISSUER_OK.server, 'ops/alarm-now.ts': "import { runAlarmNow } from '@test-controls'" }

test('the controls canary is the module\'s and the script\'s', () => {
  expect(TEST_CONTROLS_CANARY).toBe(CONTROLS)
  expect(readFileSync(script, 'utf8')).toContain(`const CONTROLS_CANARY = '${CONTROLS}'`)
})

test.each([
  ['its canary in the deployable Worker', { workerJs: `const c = '${CONTROLS}'` }],
  ['its module in the deployable Worker\'s graph', { serverModules: ['server/index.ts', 'server/ops/test-controls.ts'] }],
])('the test controls ship: %s fails the check', (_name, product) => {
  const r = run({ ...ISSUER_OK, product })
  expect(r.stderr).toContain('has the test issuer, the scripted model or the test controls')
  expect(r.status).toBe(1)
})

test('the off stand-in in the deployable Worker\'s graph passes', () => {
  const r = run({ ...ISSUER_OK, product: { serverModules: ['server/index.ts', 'server/ops/test-controls-off.ts'] } })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
})

test('the server imports @test-controls: the test build must carry their canary', () => {
  const without = run({ ...ISSUER_OK, server: IMPORTS_CONTROLS })
  expect(without.stderr).toContain('the server imports @test-controls but the test build')
  expect(without.status).toBe(1)
  const withIt = run({ server: IMPORTS_CONTROLS, productTest: { workerJs: `const c = '${CANARY}'; const t = '${CONTROLS}'; const h = '${HEADER}'` } })
  expect(withIt.stdout).toContain('ok    server bundle: caught the test controls in the test build.')
  expect(withIt.status).toBe(0)
})

test('the routine tick\'s hook alone (routines/tick.ts) also makes the test build carry the controls\' canary', () => {
  const r = run({ ...ISSUER_OK, server: { ...ISSUER_OK.server, 'routines/tick.ts': "import { afterTickBatch } from '@test-controls'" } })
  expect(r.stderr).toContain('the server imports @test-controls but the test build')
  expect(r.status).toBe(1)
})

// P4 (p4-h1.md OC 4): the hub is its own Worker. The product Worker names hub/index/contract.ts as types only.
test.each([
  ['a hub module in the deployable Worker\'s graph', { product: { serverModules: ['server/index.ts', 'hub/index/contract.ts'] } }, 'the product Worker reaches hub code'],
  ['a hub module in the test build\'s graph', { productTest: { workerJs: `const c = '${CANARY}'`, serverModules: ['server/index.ts', 'hub/signin/index.ts'] } }, "the test build's product Worker bundles hub modules"],
  ['a value import of the contract', { server: { 'egress/hub.ts': "import { ReadGateway } from '../../hub/index/contract.ts'" } }, "egress/hub.ts: import { ReadGateway } from '../../hub/index/contract.ts'"],
  ['an inline type import of the contract (kept as an import)', { server: { 'egress/hub.ts': "import { type ReadGateway } from '../../hub/index/contract.ts'" } }, 'egress/hub.ts: import { type ReadGateway }'],
  ['a type import of another hub file', { server: { 'egress/hub.ts': "import type { HubError } from '../../hub/index/errors.ts'" } }, 'hub/index/errors.ts'],
  ['a type re-export of the contract', { server: { 'egress/hub.ts': "export type { ReadGateway } from '../../hub/index/contract.ts'" } }, 'export type { ReadGateway }'],
  ['a dynamic import of a hub file', { server: { 'egress/hub.ts': "const m = await import('../../hub/index/index.ts')" } }, "import('../../hub/index/index.ts'"],
])('the hub: %s fails the check', (_name, setup, says) => {
  const r = run({ ...ISSUER_OK, ...setup, server: { ...ISSUER_OK.server, ...setup.server } })
  expect(r.stderr).toContain(says)
  expect(r.status).toBe(1)
})

test('the hub: `import type` of hub/index/contract.ts (with or without .ts, over lines) passes', () => {
  const server = {
    ...ISSUER_OK.server,
    'egress/hub.ts': "import type { ReadGateway } from '../../hub/index/contract.ts'",
    'egress/hub-two.ts': "import type {\n  CallerScope,\n  HubResult,\n} from '../../hub/index/contract'",
    'egress/hub.test.ts': "import { x } from '../../hub/index/index.ts'",
  }
  const r = run({ ...ISSUER_OK, server })
  expect(r.stderr).toBe('')
  expect(r.stdout).toContain('ok    hub: no hub module in the deployable Worker')
  expect(r.status).toBe(0)
})

// Review fold (#237): a build with no server-modules.json gets the clean "is missing" message, not a crash in the hub check.
test.each([['product'], ['productTest']])('no server-modules.json in the %s build: exit 2 with "is missing"', which => {
  const tmp = mkdtempSync(join(tmpdir(), 'check-product-build-'))
  const dirs = { product: build(join(tmp, 'product')), demo: build(join(tmp, 'demo'), { html: 'inhouse-canary:mock', clientModules: ['src/agent/mock.ts'], extra: { 'client/avatars/a.png': 'x' } }), productTest: build(join(tmp, 'product-test'), { workerJs: `const c = '${CANARY}'` }) }
  rmSync(join(dirs[which], 'server-modules.json'))
  const serverDir = join(tmp, 'server')
  mkdirSync(serverDir)
  const r = spawnSync('node', [script, '--product', dirs.product, '--demo', dirs.demo, '--product-test', dirs.productTest, '--server', serverDir], { encoding: 'utf8' })
  expect(r.stderr).toContain('server-modules.json is missing')
  expect(r.stderr).not.toContain('ENOENT')
  expect(r.status).toBe(2)
})

// Part 6 (p3-eval-observability rev 2, rec 1): the eval trace (`@eval-trace`, server/eval-trace/on.ts) is in the eval build
// and nowhere else; the eval build has no scripted model. Ways it can fail, written down first:
//  1. the eval trace's canary or module reaches the deployable Worker;
//  2. it reaches the test build (built from PR code on every PR, so its `io` path must not ride along);
//  3. the eval build has no canary or no module, so the scan proves nothing (it scanned the wrong folder, or the alias
//     stopped resolving to on.ts);
//  4. the eval build carries the scripted model (a paid eval would grade it);
//  5. the canary or module path written here drifts from the module's, the script's and vite.config.ts's alias.
test('the eval canary is the module\'s and the script\'s (failure 5)', () => {
  expect(EVAL_TRACE_CANARY).toBe(EVAL)
  expect(readFileSync(script, 'utf8')).toContain(`const EVAL_CANARY = '${EVAL}'`)
})

test('the eval module path is the real file and the one vite.config.ts aliases (failure 5)', () => {
  const source = readFileSync(script, 'utf8')
  const path = /const EVAL_MODULE_PATH = '([^']+)'/.exec(source)?.[1]
  expect(path).toBe(EVAL_MODULE)
  const app = fileURLToPath(new URL('..', import.meta.url))
  expect(existsSync(join(app, path))).toBe(true)
  expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain(`'./${path}'`)
})

test('the eval build carries the eval trace and the others don\'t: the check passes', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('ok    eval trace: not in the deployable Worker')
  expect(r.stdout).toContain('ok    eval trace: not in the test build')
  expect(r.stdout).toContain('ok    eval trace: caught the eval build')
  expect(r.status).toBe(0)
})

test.each([
  ['its canary in the deployable Worker', 'product', { workerJs: `const f = 'eval (${EVAL})'` }, 'the deployable Worker'],
  ['its module in the deployable Worker\'s graph', 'product', { serverModules: ['server/index.ts', EVAL_MODULE] }, 'the deployable Worker'],
  ['its canary in the test build', 'productTest', { workerJs: `const c = '${CANARY}'; const f = '${EVAL}'` }, 'the test build'],
  ['its module in the test build\'s graph', 'productTest', { workerJs: `const c = '${CANARY}'`, serverModules: ['server/index.ts', EVAL_MODULE] }, 'the test build'],
])('the eval trace ships: %s fails the check (failures 1, 2)', (_name, where, opts, label) => {
  const r = run({ ...ISSUER_OK, [where]: opts })
  expect(r.stderr).toContain(`FAIL  eval trace: ${label}`)
  expect(r.status).toBe(1)
})

test.each([
  ['no canary', { workerJs: 'export default {}', serverModules: ['server/index.ts', EVAL_MODULE] }],
  ['no module', { workerJs: `const f = 'eval (${EVAL})'`, serverModules: ['server/index.ts', 'server/eval-trace/off.ts'] }],
])('the eval build has %s: the scan proves nothing and fails (failure 3)', (_name, productEval) => {
  const r = run({ ...ISSUER_OK, productEval })
  expect(r.stderr).toContain('FAIL  eval trace: the eval build')
  expect(r.status).toBe(1)
})

test.each([
  ['its canary', { workerJs: `const f = 'eval (${EVAL})'; const s = '${SCRIPTED}'` }],
  ['its module', { ...EVAL_OK, serverModules: [...EVAL_OK.serverModules, 'test/scripted-model/index.ts'] }],
])('the scripted model in the eval build (%s) fails the check (failure 4)', (_name, productEval) => {
  const r = run({ ...ISSUER_OK, productEval })
  expect(r.stderr).toContain('FAIL  eval trace: the eval build carries the scripted model')
  expect(r.status).toBe(1)
})

test('no eval build folder: a usage failure (exit 2), never a pass (failure 3)', () => {
  const r = run({ ...ISSUER_OK, productEval: null })
  expect(r.stderr).toContain('product-eval build folder')
  expect(r.status).toBe(2)
})

// Part 7: the test shop override (server/egress/test-shop.ts, `@test-shop`). Ways it can fail, written down first: the
// deployable Worker carries its module, its canary or the hub option's name (the product could then send an override);
// once the server imports `@test-shop`, the test or the eval build lacks the canary or the module, so the scan proves
// nothing; the script's canary or module path drifts from the module's and vite.config.ts's alias.
const SHOP = 'inhouse-test-shop-canary-9c4e17b2'
const SHOP_MODULE = 'server/egress/test-shop.ts'
const SHOP_IMPORT = { 'egress/index.ts': "import { withTestShop } from '@test-shop'" }
const shopIn = (opts) => ({ ...opts, workerJs: `${opts.workerJs ?? ''}; const t = '${SHOP}'; o.testShopHost = h`, serverModules: [...(opts.serverModules ?? ['server/index.ts']), SHOP_MODULE] })
const SHOP_OK = { server: { ...ISSUER_OK.server, ...SHOP_IMPORT }, productTest: shopIn(ISSUER_OK.productTest), productEval: shopIn(EVAL_OK) }

test('the test shop canary and module are the module\'s, the script\'s and the alias\'s (part 7)', () => {
  expect(TEST_SHOP_CANARY).toBe(SHOP)
  const source = readFileSync(script, 'utf8')
  expect(source).toContain(`const TEST_SHOP_CANARY = '${SHOP}'`)
  expect(source).toContain("const TEST_SHOP_OPTION = 'testShopHost'")
  const app = fileURLToPath(new URL('..', import.meta.url))
  expect(existsSync(join(app, SHOP_MODULE))).toBe(true)
  expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain(`'./${SHOP_MODULE}'`)
  expect(readFileSync(join(app, 'hub/index/contract.ts'), 'utf8')).toContain('export type CallToolOptions = { testShopHost?: string }')
})
test('the test and eval builds carry the override and the deployable Worker doesn\'t: the check passes (part 7)', () => {
  const r = run(SHOP_OK)
  expect(r.stdout).toContain('ok    test shop: not in the deployable Worker')
  expect(r.stdout).toContain('ok    test shop: caught the test build.')
  expect(r.stdout).toContain('ok    test shop: caught the eval build.')
  expect(r.status).toBe(0)
})
test.each([
  ['its canary', { workerJs: `const t = '${SHOP}'` }],
  ['the option\'s name', { workerJs: 'o.testShopHost = h' }],
  ['its module', { serverModules: ['server/index.ts', SHOP_MODULE] }],
])('the deployable Worker carrying %s fails the check (part 7)', (_label, product) => {
  const r = run({ ...SHOP_OK, product })
  expect(r.stderr).toContain('FAIL  test shop: the deployable Worker')
  expect(r.status).toBe(1)
})
test('the off stand-in in the deployable Worker\'s graph passes (part 7)', () => {
  const r = run({ ...SHOP_OK, product: { serverModules: ['server/index.ts', 'server/egress/test-shop-off.ts'] } })
  expect(r.stdout).toContain('ok    test shop: not in the deployable Worker')
  expect(r.status).toBe(0)
})
test.each([
  ['the test build', 'no "inhouse-test-shop-canary-9c4e17b2"', { productTest: { ...ISSUER_OK.productTest, serverModules: ['server/index.ts', SHOP_MODULE] } }],
  ['the test build', 'no server/egress/test-shop.ts module', { productTest: { workerJs: `const c = '${CANARY}'; const t = '${SHOP}'` } }],
  ['the eval build', 'no "inhouse-test-shop-canary-9c4e17b2"', { productEval: { ...EVAL_OK, serverModules: [...EVAL_OK.serverModules, SHOP_MODULE] } }],
  ['the eval build', 'no server/egress/test-shop.ts module', { productEval: { ...EVAL_OK, workerJs: `${EVAL_OK.workerJs}; const t = '${SHOP}'` } }],
])('the server imports @test-shop and %s has %s: the scan proves nothing (part 7)', (label, missing, opts) => {
  const r = run({ ...SHOP_OK, ...opts })
  expect(r.stderr).toContain(`FAIL  test shop: the server imports @test-shop but ${label}`)
  expect(r.stderr).toContain(missing)
  expect(r.status).toBe(1)
})
test('nothing imports @test-shop: a note, and builds without it pass (part 7)', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('note  test shop: no server source imports @test-shop')
  expect(r.status).toBe(0)
})

// Part 8: the test issuer's header (eval behind Access). Ways it can fail, written down first: the deployable Worker names
// it, in any case (its authenticate.ts would read a second token source); the test or the eval build lacks it, so the
// scan proves nothing and the eval build can't sign its people in behind Access; the script's name drifts from the module's.
test('the header is the module\'s and the script\'s (part 8)', () => {
  expect(TEST_ASSERTION_HEADER).toBe(HEADER)
  expect(readFileSync(script, 'utf8')).toContain(`const TEST_ASSERTION = '${HEADER}'`)
})
test('the test and eval builds name the header and the deployable Worker doesn\'t: the check passes (part 8)', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('ok    test issuer\'s header: not in the deployable Worker')
  expect(r.stdout).toContain('ok    test issuer\'s header: caught the test build.')
  expect(r.stdout).toContain('ok    test issuer\'s header: caught the eval build.')
  expect(r.status).toBe(0)
})
test.each([HEADER, HEADER.toLowerCase()])('the deployable Worker naming %s fails the check (part 8)', (name) => {
  const r = run({ ...ISSUER_OK, product: { workerJs: `h.get('${name}')` } })
  expect(r.stderr).toContain('FAIL  test issuer\'s header: the deployable Worker')
  expect(r.status).toBe(1)
})
test.each([
  ['the test build', { productTest: { workerJs: `const c = '${CANARY}'` } }],
  ['the eval build', { productEval: { ...EVAL_OK, workerJs: `const f = 'eval (${EVAL})'` } }],
])('%s without the header fails: the scan proves nothing (part 8)', (label, opts) => {
  const r = run({ ...ISSUER_OK, ...opts })
  expect(r.stderr).toContain(`FAIL  test issuer's header: no "${HEADER}" in ${label}`)
  expect(r.status).toBe(1)
})

// Part 9: the test-fakes hook (server/ops/test-fakes.ts, `@test-fakes`, route 76). Ways it can fail, written down first:
// the deployable Worker or the eval build (deployed) carries its module or its canary (the impersonating `notify` and
// run-scoped `hub` ops could then run there); once the server imports `@test-fakes`, the test build lacks the canary
// or the module, so the scan proves nothing; the script's canary or module path drifts from the module's and the alias's.
const FAKES = 'inhouse-test-fakes-canary-6b2f90d4'
const FAKES_MODULE = 'server/ops/test-fakes.ts'
const FAKES_IMPORT = { 'ops/fakes-hook.ts': "import { runTestFakesInWorker } from '@test-fakes'" }
const PRINCIPAL = 'm_test_fakes'
const FAKES_OK = { server: { ...ISSUER_OK.server, ...FAKES_IMPORT }, productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'; const f = '${FAKES}'; const p = '${PRINCIPAL}'`, serverModules: ['server/index.ts', FAKES_MODULE] } }

test('the test-fakes canary and module are the module\'s, the script\'s and the alias\'s (part 9)', () => {
  expect(TEST_FAKES_CANARY).toBe(FAKES)
  const source = readFileSync(script, 'utf8')
  expect(source).toContain(`const TEST_FAKES_CANARY = '${FAKES}'`)
  expect(source).toContain(`const TEST_FAKES_PRINCIPAL = '${PRINCIPAL}'`)
  expect(readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), FAKES_MODULE), 'utf8')).toContain(`memberId: '${PRINCIPAL}'`)
  const app = fileURLToPath(new URL('..', import.meta.url))
  expect(existsSync(join(app, FAKES_MODULE))).toBe(true)
  // The alias picks the real module for the test build alone (PRODUCT_TEST), never the eval build.
  expect(readFileSync(join(app, 'vite.config.ts'), 'utf8')).toContain(`'@test-fakes': fileURLToPath(new URL(mode === PRODUCT_TEST ? './${FAKES_MODULE}' : './server/ops/test-fakes-off.ts'`)
})
test('the test build carries the hook and the deployable Worker and the eval build don\'t: the check passes (part 9)', () => {
  const r = run(FAKES_OK)
  expect(r.stdout).toContain('ok    test fakes: not in the deployable Worker')
  expect(r.stdout).toContain('ok    test fakes: not in the eval build')
  expect(r.stdout).toContain('ok    test fakes: caught the test build.')
  expect(r.status).toBe(0)
})
test.each([
  ['the deployable Worker', 'its canary', { product: { workerJs: `const f = '${FAKES}'` } }],
  ['the deployable Worker', 'its module', { product: { serverModules: ['server/index.ts', FAKES_MODULE] } }],
  ['the eval build', 'its canary', { productEval: { ...EVAL_OK, workerJs: `${EVAL_OK.workerJs}; const f = '${FAKES}'` } }],
  ['the eval build', 'its module', { productEval: { ...EVAL_OK, serverModules: [...EVAL_OK.serverModules, FAKES_MODULE] } }],
  ['the deployable Worker', 'the synthetic principal in its script', { product: { workerJs: `const p = '${PRINCIPAL}'` } }],
  ['the deployable Worker', 'the synthetic principal in its source map', { product: { extra: { 'inhouse_product/index.js.map': `{"sourcesContent":["memberId: '${PRINCIPAL}'"]}` } } }],
  ['the eval build', 'the synthetic principal in its source map', { productEval: { ...EVAL_OK, extra: { 'inhouse_product/index.js.map': `{"sourcesContent":["${PRINCIPAL}"]}` } } }],
])('%s carrying %s fails the check (part 9)', (label, _what, opts) => {
  const r = run({ ...FAKES_OK, ...opts })
  expect(r.stderr).toContain(`FAIL  test fakes: ${label}`)
  expect(r.status).toBe(1)
})
test('the off stand-in in the deployable Worker\'s graph passes (part 9)', () => {
  const r = run({ ...FAKES_OK, product: { serverModules: ['server/index.ts', 'server/ops/test-fakes-off.ts'] } })
  expect(r.stdout).toContain('ok    test fakes: not in the deployable Worker')
  expect(r.status).toBe(0)
})
test.each([
  ['no "inhouse-test-fakes-canary-6b2f90d4"', { productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'; const p = '${PRINCIPAL}'`, serverModules: ['server/index.ts', FAKES_MODULE] } }],
  ['no "m_test_fakes"', { productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'; const f = '${FAKES}'`, serverModules: ['server/index.ts', FAKES_MODULE] } }],
  ['no server/ops/test-fakes.ts module', { productTest: { workerJs: `const c = '${CANARY}'; const h = '${HEADER}'; const f = '${FAKES}'; const p = '${PRINCIPAL}'` } }],
])('the server imports @test-fakes and the test build has %s: the scan proves nothing (part 9)', (missing, opts) => {
  const r = run({ ...FAKES_OK, ...opts })
  expect(r.stderr).toContain('FAIL  test fakes: the server imports @test-fakes but the test build')
  expect(r.stderr).toContain(missing)
  expect(r.status).toBe(1)
})
test('nothing imports @test-fakes: a note, and builds without it pass (part 9)', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('note  test fakes: no server source imports @test-fakes')
  expect(r.status).toBe(0)
})

// Part 10 (P6, #935 review): a build that would serve the diagram frame's wrapper page without its own `_headers` block
// (so without its `frame-src 'none'`) fails before it can deploy. The passing fixtures above carry public/_headers as built.
const WRAPPER_BLOCK = /\n\/diagram-wrapper\n(?:[ \t]+[^\n]*\n)+/
test('the real public/_headers has the wrapper block the fixtures rely on', () => {
  expect(HEADERS).toMatch(WRAPPER_BLOCK)
})

test.each([
  ['no _headers file', { 'client/diagram-wrapper.html': WRAPPER['client/diagram-wrapper.html'] }, "no /diagram-wrapper block in a _headers file (there is none)"],
  ['a _headers file without the block', { ...WRAPPER, 'client/_headers': HEADERS.replace(WRAPPER_BLOCK, '\n') }, 'no /diagram-wrapper block in _headers'],
  ['the block with the app policy back', { ...WRAPPER, 'client/_headers': HEADERS.replace('/diagram-wrapper\n  ! Content-Security-Policy\n', '/diagram-wrapper\n') }, "a /diagram-wrapper block in _headers that isn't public/_headers' own"],
  ['no wrapper page', { 'client/_headers': HEADERS }, 'no diagram-wrapper.html'],
])('part 10: a product build with %s fails', (_name, wrapper, said) => {
  const r = run({ ...ISSUER_OK, product: { wrapper } })
  expect(r.stderr).toContain(`FAIL  diagram wrapper: the product build`)
  expect(r.stderr).toContain(said)
  expect(r.status).toBe(1)
})

test('part 10: a demo build without the block fails too', () => {
  const r = run({ ...ISSUER_OK, demoWrapper: { 'client/diagram-wrapper.html': WRAPPER['client/diagram-wrapper.html'] } })
  expect(r.stderr).toContain('FAIL  diagram wrapper: the demo build')
  expect(r.status).toBe(1)
})

test('part 10: both builds with the page and the block pass it', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('ok    diagram wrapper: the product build serves it under its own block.')
  expect(r.stdout).toContain('ok    diagram wrapper: the demo build serves it under its own block.')
})

// Part 11: the side panel's viewers (PDF.js, react-pdf, SheetJS, Shiki, and the views and highlighter on them) load with
// no chunk of Today's first load, and each build carries them later, or the scan proves nothing.
const withChunk = (file, ids) => ({ ...VIEWERS, chunks: { ...VIEWERS.chunks, [file]: [...VIEWERS.chunks[file], ...ids] } })
test.each([
  ['PDF.js in the entry chunk', withChunk('assets/index.js', ['node_modules/pdfjs-dist/build/pdf.mjs']), 'node_modules/pdfjs-dist/build/pdf.mjs in assets/index.js'],
  ['SheetJS in a chunk the entry imports', withChunk('assets/shell.js', ['node_modules/xlsx/xlsx.mjs']), 'node_modules/xlsx/xlsx.mjs in assets/shell.js'],
  ['a Shiki package in a chunk the entry imports', withChunk('assets/shell.js', ['node_modules/@shikijs/langs/dist/sql.mjs']), 'node_modules/@shikijs/langs/dist/sql.mjs in assets/shell.js'],
  ['the highlighter in a chunk the entry imports', withChunk('assets/shell.js', ['src/lib/highlight.ts']), 'src/lib/highlight.ts in assets/shell.js'],
  ['the PDF view in the entry chunk', withChunk('assets/index.js', ['src/screens/chat/panel/PdfView.tsx']), 'src/screens/chat/panel/PdfView.tsx in assets/index.js'],
  ["the chat's picture popup in a chunk the entry imports", withChunk('assets/shell.js', ['src/screens/chat/ImageWindow.tsx']), 'src/screens/chat/ImageWindow.tsx in assets/shell.js'],
  ["the SVG size reader in a chunk the entry imports", withChunk('assets/shell.js', ['src/lib/svg-size.ts']), 'src/lib/svg-size.ts in assets/shell.js'],
])('part 11: a product build with %s fails', (_name, viewers, said) => {
  const r = run({ ...ISSUER_OK, product: { viewers } })
  expect(r.stderr).toContain('FAIL  viewers: the product build')
  expect(r.stderr).toContain(said)
  expect(r.status).toBe(1)
})

test('part 11: a leak in the demo build fails too', () => {
  const r = run({ ...ISSUER_OK, demoViewers: withChunk('assets/shell.js', ['node_modules/react-pdf/dist/index.js']) })
  expect(r.stderr).toContain('FAIL  viewers: the demo build')
  expect(r.status).toBe(1)
})

test.each([
  ['no PDF.js in any chunk', { ...VIEWERS, chunks: { ...VIEWERS.chunks, 'assets/PdfView.js': ['node_modules/shiki/dist/core.mjs', 'src/lib/highlight.ts'] } }, 'has no PDF.js in a later chunk'],
  ['no Shiki in any chunk', { ...VIEWERS, chunks: { ...VIEWERS.chunks, 'assets/PdfView.js': ['node_modules/pdfjs-dist/build/pdf.mjs', 'src/lib/highlight.ts'] } }, 'has no Shiki in a later chunk'],
  ['no picture popup in any chunk', { ...VIEWERS, chunks: { ...VIEWERS.chunks, 'assets/ImageWindow.js': ['src/lib/svg-size.ts'] } }, 'has no src/screens/chat/ImageWindow.tsx in a later chunk'],
  ["no SheetJS worker file", { files: Object.fromEntries(Object.entries(VIEWERS.files).filter(([f]) => !f.includes('xlsx'))), chunks: VIEWERS.chunks }, "has no SheetJS's worker file"],
])('part 11: a product build with %s proves nothing and fails', (_name, viewers, said) => {
  const r = run({ ...ISSUER_OK, product: { viewers } })
  expect(r.stderr).toContain(said)
  expect(r.status).toBe(1)
})

test('part 11: a build without client-chunks.json stops the check', () => {
  const r = run({ ...ISSUER_OK, product: { viewers: { files: VIEWERS.files } } })
  expect(r.stderr).toContain('client-chunks.json is missing')
  expect(r.status).toBe(2)
})

test('part 11: both builds with the viewers loaded later pass it', () => {
  const r = run(ISSUER_OK)
  expect(r.stdout).toContain('ok    viewers: the product build loads none of them with Today.')
  expect(r.stdout).toContain('ok    viewers: the demo build loads none of them with Today.')
  expect(r.status).toBe(0)
})
