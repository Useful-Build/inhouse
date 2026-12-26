// The hub bundle scan (P4, hub PR0). Run in app/ after `npm run bundle` and `npm run bundle:test` in app/hub/:
//   node scripts/check-hub-build.mjs                          checks dist-hub/ (must pass) and dist-hub-test/ (must fail)
//   node scripts/check-hub-build.mjs --deploy DIR --test DIR  other bundle folders
// The deployable hub carries no test seam: app/hub/testing/ (and the recorded upstreams it bundles from
// app/test/upstreams/) is reached only inside `if (__INHOUSE_HUB_TEST__ && ...)`, which wrangler.hub.jsonc defines as
// "false" so esbuild drops it. Two parts, each run on both bundles:
//   1. The canaries: HUB_TEST_CANARY's value (read from app/hub/testing/index.ts), the recorded Shopify upstream's
//      SHOPIFY_UPSTREAM_CANARY (read from app/test/upstreams/shopify/server.ts), each in any output file but the
//      metafile, and the recorded MCP upstream's MCP_UPSTREAM_CANARY (P5, read from app/test/upstreams/mcp/server.ts).
//      MCP_FIXTURES_CANARY (read from app/test/upstreams/mcp/index.ts), M4's fixture servers, login
//      server and REST API, which only the test bundle's seam registers. Its runtime code names it (the unknown-host
//      answer), so the test bundle must hold it in a script, not only in a source map.
//      Each is read from its source, so the scan and the code can't drift.
//      The name EvalWriteGateway (EVAL_WRITE_GATEWAY, read from app/hub/testing/eval-write.ts's class),
//      the eval deployment's credential-free write log, which only the test bundle's main module exports.
//      EVAL_SLACK_CANARY (read from app/hub/testing/eval-slack.ts), the eval deployment's fake Slack
//      workspace, which only the test bundle's seam reads from the eval D1. The module names it in runtime code, so the
//      test bundle must hold it in a script (.js), not only in a source map: otherwise a leak of the module into
//      a bundle would show only in its map.
//      Stage 1 M4-E (N51's run B): EVAL_FIXTURES_CANARY (read from app/hub/testing/eval-fixtures.ts), the eval
//      deployment's fixture log and switches, which only the test bundle's seam reads and writes in the eval D1. Its
//      runtime code names it, so the test bundle must hold it in a script, not only in a source map.
//      The test-fakes hook: HUB_FAKES_CANARY (read from app/hub/testing/fakes.ts), and the names in FAKES_GLOBALS, which
//      must sit only inside `if (false)` blocks of the deployable script (the define's dead branches: wrangler doesn't
//      minify, so their text stays). So the deployable hub's ConnectGateway.testFakes and SignIn.testFireAlarm can only
//      refuse.
//   2. The module graph: the esbuild metafile `wrangler deploy --dry-run --metafile` writes (<dir>/bundle-meta.json).
//      Fails when any input sits in a `testing/` folder anywhere under app/hub/ (app/hub/testing/, and later ones such
//      as app/hub/registry/testing/), under app/test/upstreams/, or is a test module (`*.test.ts`). A string scan alone
//      can't prove a renamed or tree-shaken import is gone.
//   3. Stage 1 M4-C1: the official MCP client's modules the hub must never carry, in either bundle: its stdio entry
//      and `cross-spawn` (a child process), its Node shim and the AJV validator it loads (the hub runs on workerd, whose
//      export condition picks `shimsWorkerd`), the `validators/*` entries, `ajv` itself, and the official server (a dev
//      dependency for tests). Unlike parts 1 and 2 this one must be clean in BOTH bundles (the test bundle is built from
//      the same sources), so it is proven by its fixtures (deploy-sdk-*, and a test bundle carrying one) instead.
// The metafile's `outputs`, resolved from app/ only, must all be files in the scanned folder: wrangler 4.158.0 resolves `deploy --outdir`
// against the config's folder (esbuild's absWorkingDir) but writes the README and the metafile against the shell's,
// so a relative --outdir once put the script one level away from the folder scanned. hub/package.json passes absolute
// paths; this rule catches the split if it comes back.
// Both parts must FAIL on the test bundle (wrangler.hub.test.jsonc, define "true"): a check that passes there scanned
// the wrong folder or looks for the wrong thing. Exit 0 only when the deployable bundle is clean and every part caught
// the test bundle. Exit 1 for a refusal, 2 when it can't run (usage, a missing or unreadable file, a malformed
// metafile, outputs outside the folder). Modelled on check-product-build.mjs. No dependencies: the hub's CI job doesn't
// install app/. scripts/check-hub-build.test.mjs runs it on fixture bundles (scripts/check-hub-build-fixtures/).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const hubDir = join(root, 'hub')

class Fatal extends Error {}
const fail = msg => { throw new Fatal(msg) }

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  if (i === -1) return fallback
  if (!args[i + 1] || args[i + 1].startsWith('--')) fail(`${name} needs a folder.`)
  return resolve(args[i + 1])
}
const read = path => {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    fail(`can't read ${path}: ${e.message}`)
  }
}

// ---------- the canaries, from their sources ----------
// The test-fakes hook (W5, hub/testing/fakes.ts): its canary, and the names it shares with code outside hub/testing/ (the
// singleton `__test-fakes__` SignIn DO in signin/signin.ts and oauth/entry.ts, the log queue in index/log.ts). Each needle
// is a quoted string or a call site (`.name(`), never a bare method name: the deployable SignIn class still defines the
// refusing `testFakesOp` / `testGetVars` / `testRecordConnectBody` / `testAppendLogs` methods, but every string and call
// to them sits in a branch the deployable define drops. The deployable bundle must hold none of these outside an
// `if (false)` block; the test bundle must hold every one (a needle it lacks means the name changed and the guard went
// stale). The names are fixed here: the code under hub/ is what must match them.
const FAKES_GLOBALS = [
  '__inhouseHubTestLogs',
  '"__test-fakes__"',
  '"test-fakes:vars"',
  '"X-Inhouse-Test-Throw"',
  '.testFakesOp(',
  '.testGetVars(',
  '.testRecordConnectBody(',
  '.testAppendLogs(',
]

/** Each canary: its part's name, the source that holds it, the constant's name (or its own pattern), and `inScript` when the
 *  test bundle must hold it in a script. */
const constant = name => [`export const ${name} = '...'`, new RegExp(`export const ${name} = '([^']+)'`)]
const CANARIES = [
  ['canary string', 'hub/testing/index.ts', constant('HUB_TEST_CANARY')],
  ['shopify upstream canary', 'test/upstreams/shopify/server.ts', constant('SHOPIFY_UPSTREAM_CANARY')],
  ['shopify write upstream canary', 'test/upstreams/shopify/write/server.ts', constant('SHOPIFY_WRITE_UPSTREAM_CANARY')],
  ['mcp upstream canary', 'test/upstreams/mcp/server.ts', constant('MCP_UPSTREAM_CANARY')],
  ['mcp fixtures canary', 'test/upstreams/mcp/index.ts', constant('MCP_FIXTURES_CANARY'), 'inScript'],
  ['test-fakes canary', 'hub/testing/fakes.ts', constant('HUB_FAKES_CANARY')],
  ['eval write gateway', 'hub/testing/eval-write.ts', ['export class EvalWriteGateway extends WorkerEntrypoint', /export class (EvalWriteGateway) extends WorkerEntrypoint/]],
  ['eval slack canary', 'hub/testing/eval-slack.ts', constant('EVAL_SLACK_CANARY'), 'inScript'],
  ['eval fixtures canary', 'hub/testing/eval-fixtures.ts', constant('EVAL_FIXTURES_CANARY'), 'inScript'],
]
const readCanaries = () => CANARIES.map(([label, file, [shape, pattern], inScript]) => {
  const value = read(join(root, file)).match(pattern)?.[1]
  if (!value) fail(`no \`${shape}\` in ${file}, so there's no ${label} to look for; its shape changed.`)
  return { label, file, value, inScript: inScript !== undefined }
})

// ---------- a bundle's files ----------
const METAFILE = 'bundle-meta.json'
const walkUnsafe = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walkUnsafe(join(dir, d.name)) : [join(dir, d.name)]))
const walk = dir => {
  try {
    return walkUnsafe(dir)
  } catch (e) {
    fail(`can't list ${dir}: ${e.message}`)
  }
}
const under = (p, dir) => p === dir || p.startsWith(dir + sep)
const bare = id => id.replace(/^[a-z-]+:/, '').split('?')[0]
/** esbuild writes metafile input paths relative to its working directory, which may be app/ or app/hub/. */
const candidates = id => {
  const path = bare(id)
  return isAbsolute(path) ? [path] : [resolve(root, path), resolve(hubDir, path)]
}
/** An output path, from app/ (the config's folder, esbuild's absWorkingDir) only. */
const outputPath = id => resolve(root, bare(id))

function open(dir, label) {
  if (!existsSync(dir)) fail(`${label} bundle folder ${dir} doesn't exist. Run its bundle script in app/hub/ first.`)
  const meta = join(dir, METAFILE)
  if (!existsSync(meta)) fail(`${label}: ${relative(root, meta)} is missing. The bundle scripts pass --metafile; was it built another way?`)
  let parsed
  try {
    parsed = JSON.parse(read(meta))
  } catch (e) {
    fail(`${label}: ${relative(root, meta)} isn't JSON: ${e.message}`)
  }
  if (parsed === null || typeof parsed !== 'object') fail(`${label}: ${relative(root, meta)} isn't a metafile object.`)
  const inputs = Object.keys(parsed.inputs ?? {})
  if (inputs.length === 0) fail(`${label}: ${relative(root, meta)} lists no inputs.`)
  const outputs = Object.keys(parsed.outputs ?? {})
  if (outputs.length === 0) fail(`${label}: ${relative(root, meta)} lists no outputs.`)
  // Outputs resolve against app/ only (esbuild's working directory is the config's folder): a second base would let a
  // stale same-named file in the scanned folder stand in for an output that landed elsewhere.
  const away = outputs.filter(id => {
    const out = outputPath(id)
    return !(under(out, dir) && existsSync(out))
  })
  if (away.length) fail(`${label}: the metafile's outputs aren't in ${dir}, so this folder isn't what was built: ${away.join(', ')}`)
  const files = walk(dir).filter(f => f !== meta)
  if (!files.some(f => /\.[cm]?js$/.test(f))) fail(`${label}: no .js file in ${dir}; the bundle didn't run or changed shape.`)
  return { inputs, files }
}

// ---------- the two parts: each returns what it found ----------
/**
 * 1. A canary in any output file (the script, its source map, anything else wrangler wrote). Each file is read once and
 * kept for every canary: re-reading the multi-MB bundle and map once per canary made node 26.13.1 hang at exit (a
 * worker thread never joined, about 3 runs in 4), so the scan allocates each file's text one time.
 */
const texts = new Map()
const textOf = f => {
  if (!texts.has(f)) texts.set(f, read(f))
  return texts.get(f)
}
/** The test fixtures' own domain (test/upstreams/mcp/wire.ts FIXTURE_DOMAIN): in no deployable bundle. */
const FIXTURE_HOST_CANARY = 'mcp-fixtures.example.com'
const canary = value => ({ files }) => files.filter(f => textOf(f).includes(value)).map(f => `"${value}" in ${relative(root, f)}`)

/**
 * 2. Forbidden modules in the metafile's inputs: an input counts when it resolves, from app/ or app/hub/, into a
 * `testing/` folder anywhere under app/hub/, under app/test/upstreams/, under the connector kit's own non-connector folders
 * (Stage 1 M4-P2: app/connector-kit/example/, template/, tests/ and scripts/: the worked example is the test build's alone),
 * or to a test module (a node_modules/ path is a dependency's own business: a package's testing/ folder isn't ours). A real
 * connector lives in its own folder, app/connector-kit/<name>/ (README.md), and its entry in BUILT_CONNECTORS is what a
 * deployable bundle carries: that is allowed, and each such entry is its own Lane 4 PR. A pack's test-only files that sit
 * outside a `testing/` folder count too: app/hub/packs/<id>/test-kit.ts or a test-kit/ folder (the pack's tests' helpers)
 * and anything under app/hub/packs/<id>/measure/ (code mode's measured scripts and their oracle). A pack author adding a
 * new test-only file outside these names puts it under `testing/` or adds a rule here.
 */
const UPSTREAMS = join(root, 'test/upstreams')
const CONNECTOR_KIT_TEST_ONLY = ['example', 'template', 'tests', 'scripts'].map(d => join(root, 'connector-kit', d))
const TEST_MODULE = /\.test\.[cm]?[jt]sx?$/
const PACKS = join(hubDir, 'packs')
const packTestOnly = p => {
  if (!under(p, PACKS)) return false
  const [, ...rest] = relative(PACKS, p).split(sep)
  return rest[0] === 'measure' || (rest[0] === 'test-kit' && rest.length > 1) || (rest.length === 1 && /^test-kit\.[cm]?[jt]sx?$/.test(rest[0]))
}
const forbidden = p =>
  under(p, UPSTREAMS) ||
  packTestOnly(p) ||
  CONNECTOR_KIT_TEST_ONLY.some(d => under(p, d)) ||
  (!p.split(sep).includes('node_modules') &&
    ((under(p, hubDir) && relative(hubDir, p).split(sep).includes('testing')) || TEST_MODULE.test(p)))
/**
 * The [start, end) spans of every `if (false) { ... }` block in a script, or `unclosed` when one never closes, or
 * `ambiguous` when a line inside one is no deeper than its opener. wrangler
 * doesn't minify, so esbuild keeps a branch the define turned into `if (false)` as text (it only skips bundling the
 * imports inside it). esbuild prints the opener alone on its line and the block's `}` at the opener's indentation, so
 * the span is found by lines, never by reading the code: a quote in a regex or a string can't stretch it. A block with
 * no closing line at its indentation fails the part (it would otherwise count the rest of the file as dead).
 */
function deadSpans(text) {
  const spans = []
  const lines = text.split('\n')
  const starts = []
  let at = 0
  for (const line of lines) {
    starts.push(at)
    at += line.length + 1
  }
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(?:\} else )?if \(false\) \{$/.exec(lines[i])
    if (!open) continue
    const close = new RegExp(`^${open[1]}\\}`)
    let j = i + 1
    while (j < lines.length && !close.test(lines[j])) {
      // Every line inside a real block sits deeper than its opener. One that doesn't (an opener-looking line inside a
      // template literal, say) makes the span ambiguous: fail rather than count it dead.
      if (lines[j].trim() !== '' && !lines[j].startsWith(`${open[1]} `)) return { ambiguous: i + 1 }
      j++
    }
    if (j === lines.length) return { unclosed: i + 1 }
    spans.push([starts[i], starts[j] + lines[j].length])
  }
  return { spans }
}
/**
 * The test-fakes hook's globals in a script outside every `if (false)` block (reachable code), and any block that never
 * closes. Scripts only: a source map carries the sources' own text, dead branches included.
 */
const fakesGlobals = ({ files }) =>
  files.filter(f => /\.[cm]?js$/.test(f)).flatMap(f => {
    const text = textOf(f)
    const dead = deadSpans(text)
    if (dead.ambiguous) return [`an \`if (false)\` block at line ${dead.ambiguous} of ${relative(root, f)} has a line no deeper than its opener, so its extent is ambiguous`]
    if (dead.unclosed) return [`an \`if (false)\` block at line ${dead.unclosed} of ${relative(root, f)} never closes at its indentation, so nothing after it can be judged`]
    const hits = []
    for (const n of FAKES_GLOBALS) {
      for (let i = text.indexOf(n); i !== -1; i = text.indexOf(n, i + n.length)) {
        if (!dead.spans.some(([a, b]) => i >= a && i < b)) {
          hits.push(`"${n}" in ${relative(root, f)} outside an \`if (false)\` block`)
          break
        }
      }
    }
    return hits
  })

/** Part 3: the MCP SDK's modules the hub must not carry (paths under node_modules/, matched with forward slashes). */
const SDK_FORBIDDEN = [
  ['the stdio entry', /\/node_modules\/@modelcontextprotocol\/client\/dist\/stdio\./],
  ['the Node shim', /\/node_modules\/@modelcontextprotocol\/client\/dist\/shimsNode\./],
  ['the AJV validator', /\/node_modules\/@modelcontextprotocol\/client\/dist\/ajvProvider-/],
  ['a validators entry', /\/node_modules\/@modelcontextprotocol\/client\/dist\/validators\//],
  ['cross-spawn', /\/node_modules\/cross-spawn\//],
  ['ajv', /\/node_modules\/ajv(-formats)?\//],
  ['the official server', /\/node_modules\/@modelcontextprotocol\/server\//],
]
function sdkModules({ inputs }) {
  const hits = []
  for (const id of inputs) {
    const paths = candidates(id).map(p => p.split(sep).join('/'))
    for (const [what, re] of SDK_FORBIDDEN) if (paths.some(p => re.test(p))) hits.push(`${what}: module ${id}`)
  }
  return hits
}

function moduleGraph({ inputs }) {
  return inputs.filter(id => candidates(id).some(forbidden)).map(id => `module ${id}`)
}

function main() {
  const deployDir = flag('--deploy', join(root, 'dist-hub'))
  const testDir = flag('--test', join(root, 'dist-hub-test'))
  const canaries = readCanaries()

  const PARTS = [
    ...canaries.map(c => [c.label, canary(c.value)]),
    // The fixture domain the kit's example names as its one host. A real connector's host is never this one.
    ['connector fixture host', canary(FIXTURE_HOST_CANARY)],
    ['test-fakes globals', fakesGlobals],
    ['module graph', moduleGraph],
  ]

  const deploy = open(deployDir, 'deployable')
  const testBundle = open(testDir, 'test')
  let bad = false
  const show = list => list.slice(0, 5).map(x => `    ${x}`).join('\n') + (list.length > 5 ? `\n    ... and ${list.length - 5} more` : '')

  for (const [name, run] of PARTS) {
    const inDeploy = run(deploy)
    if (inDeploy.length) {
      bad = true
      console.error(`FAIL  ${name}: the deployable hub bundle (${relative(root, deployDir)}) has what it must not:\n${show(inDeploy)}`)
    } else console.log(`ok    ${name}: clean in the deployable hub bundle.`)
    const inTest = run(testBundle)
    if (!inTest.length) {
      bad = true
      console.error(`FAIL  ${name}: found nothing in the test bundle (${relative(root, testDir)}), so it proves nothing: it scanned the wrong folder or looks for the wrong thing.`)
    } else console.log(`ok    ${name}: caught the test bundle (${inTest.length} hit${inTest.length === 1 ? '' : 's'}).`)
  }

  // Part 3: clean in both bundles.
  for (const [label, bundle, dir] of [['deployable', deploy, deployDir], ['test', testBundle, testDir]]) {
    const found = sdkModules(bundle)
    if (found.length) {
      bad = true
      console.error(`FAIL  mcp sdk modules: the ${label} hub bundle (${relative(root, dir)}) carries what the hub must not:\n${show(found)}`)
    } else console.log(`ok    mcp sdk modules: clean in the ${label} hub bundle.`)
  }

  // Every test-fakes needle must be in the test bundle's script, or the guard has gone stale for it.
  const testScripts = testBundle.files.filter(f => /\.[cm]?js$/.test(f))
  const missing = FAKES_GLOBALS.filter(n => !testScripts.some(f => textOf(f).includes(n)))
  if (missing.length) {
    bad = true
    console.error(`FAIL  test-fakes names: the test bundle (${relative(root, testDir)}) lacks ${missing.map(n => `"${n}"`).join(', ')}, so the guard no longer looks for what the code uses.`)
  } else console.log('ok    test-fakes names: every name is in the test bundle.')

  // A canary its module's runtime code names must be in the test bundle's script itself: one only in the map means the
  // code stopped naming it, and a leak would then show nowhere but the map.
  for (const { label, file, value } of canaries.filter(c => c.inScript)) {
    if (!testScripts.some(f => textOf(f).includes(value))) {
      bad = true
      console.error(`FAIL  ${label} in the script: the test bundle (${relative(root, testDir)}) holds "${value}" in no script, so ${file}'s runtime code no longer names it.`)
    } else console.log(`ok    ${label} in the script: the test bundle's script holds it.`)
  }

  return bad ? 1 : 0
}

// Set process.exitCode and let Node exit naturally instead of calling process.exit(): in Node 26, process.exit() from
// top-level ESM tears down the V8 platform (joining background compiler threads) before disposing the Isolate, which
// deadlocks when a concurrent Maglev job is waiting on the main thread for GC.
try {
  process.exitCode = main()
} catch (e) {
  if (e instanceof Fatal) {
    console.error(`check-hub-build: ${e.message}`)
    process.exitCode = 2
  } else {
    throw e
  }
}
