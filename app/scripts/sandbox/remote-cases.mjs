// The sandbox run's check of what actually ran (sandbox-test-deploy.yml's "Specs against the deployment", CH-50):
//   node <main checkout>/app/scripts/sandbox/remote-cases.mjs --report <playwright json> --root <the PR's app folder> \
//     --gated "<the files the gate grep found>" --skip "<AGENT_SKIP files>" --containers <true|false> --per-file <1|0> \
//     <the spec files run...>
// main's code (pr-code checks it out from the dispatched commit), Node builtins only.
//
// Two guards, side by side until the tag one has shown parity on real runs (codebase-health A-6):
//  - the current one: at least one test ran, and with --per-file 1 (the agent set, or `only`) a test ran in every file
//    run. Its gap: a file with two remote cases can lose one (a new skip, a broken gate) and stay green.
//  - the tag one: every test tagged @remote (it runs only on the per-PR deployment) in the files run must have run, not
//    skipped, and each file the source tags must show a @remote test in the report. Files in AGENT_SKIP are left out
//    (their remote block skips on a deployed build by design), and nothing here applies without containers.
//  - parity, from the PR's source: the files the deployment gate grep found (AGENT_GATE, passed in as --gated so this is
//    the exact set the run used) and the files that tag a test @remote are the same set, so a new remote test can't join
//    one guard and miss the other. And per test: each gate in those files (GATE_IN_SOURCE, which must equal AGENT_GATE)
//    sits in a test, hook or describe that carries the tag, so an untagged gated test can't hide in a tagged file.
// The executed ids and every skip reason go to the job summary.
//
// A head from before the tags has neither the tags nor chat-kit's check for them, and gets the current guard alone with
// a warning. Any tag, or the check, turns the rest on, and one without the other is an error, so a later edit to either
// can't quietly switch the tag guard off. The fallback ends with #961: remove it once no open PR predates #960.
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TAG = '@remote'
const TAG_IN_SOURCE = /(['"`])@remote\1/
/** The deployment gate, as the workflow's AGENT_GATE greps it (remote-cases.test.mjs holds the two equal). */
export const GATE_IN_SOURCE = /needsContainer\(\)|\.skip\(!process\.env\.E2E_TEST_BUILD_REMOTE[,)]/
/** The text in e2e/api/chat-kit.ts that shows its needsContainer() requires the tag. */
export const MARKER = `includes('${TAG}')`

/** Every test in a Playwright JSON report: its id, file, project, status, tags (with their @) and skip reasons. */
export function testsOf(report) {
  const out = []
  const walk = (suite, titles) => {
    const here = suite.title && !/\.spec\.ts$/.test(suite.title) ? [...titles, suite.title] : titles
    for (const spec of suite.specs ?? []) {
      const tags = (spec.tags ?? []).map(t => (t.startsWith('@') ? t : `@${t}`))
      for (const t of spec.tests ?? []) {
        const annotations = [...(t.annotations ?? []), ...(t.results ?? []).flatMap(r => r.annotations ?? [])]
        const reasons = [...new Set(annotations.filter(a => a.type === 'skip').map(a => a.description ?? '(no reason given)'))]
        out.push({ id: `${t.projectName} › ${spec.file} › ${[...here, spec.title].join(' › ')}`, file: spec.file, project: t.projectName, status: t.status, tags, reasons })
      }
    }
    for (const s of suite.suites ?? []) walk(s, here)
  }
  for (const s of report.suites ?? []) walk(s, [])
  return out
}

const inFile = (spec, t) => Boolean(t.file) && (spec === t.file || spec.endsWith(`/${t.file}`))

/**
 * The verdict. `chosen`: the spec files run (paths like e2e/api/x.spec.ts); `perFile`: each must show a test that ran;
 * `gated` and `tagged`: the source's files by the grep and by the tag; `marker`: chat-kit.ts requires the tag;
 * `untagged`: gates whose test isn't tagged (scanSource). Returns { errors, warnings, lines }.
 */
export function checkRemote({ report, chosen, perFile, containers, agentSkip, gated, tagged, marker = true, untagged = [] }) {
  const errors = []
  const warnings = []
  const lines = []
  const tests = testsOf(report)
  const { expected = 0, unexpected = 0, flaky = 0, skipped = 0 } = report.stats ?? {}
  lines.push(`ran ${expected + unexpected + flaky} tests (${expected} passed, ${unexpected} failed, ${flaky} flaky), ${skipped} skipped`)

  // The current guard.
  if (expected + unexpected + flaky === 0) errors.push('no test ran (all skipped or none matched)')
  if (perFile) {
    for (const spec of chosen) {
      const mine = tests.filter(t => inFile(spec, t))
      if (!mine.some(t => t.status !== 'skipped')) errors.push(`${spec}: no test ran (${mine.length} listed, all skipped)`)
    }
  }

  // Adopted: any tag, or chat-kit's check for them. One without the other is a mistake, never an old head.
  const adopted = marker || tagged.length > 0
  if (!adopted) warnings.push(`this head predates the ${TAG} tags (no spec tags one and its e2e/api/chat-kit.ts doesn't require one), so only the current guard ran: merge main for the tag guard and the parity check`)
  if (tagged.length > 0 && !marker) errors.push(`specs tag tests ${TAG}, but e2e/api/chat-kit.ts no longer shows needsContainer() requiring the tag (${MARKER}): keep that check, or update MARKER in app/scripts/sandbox/remote-cases.mjs with it`)
  if (marker && tagged.length === 0) errors.push(`e2e/api/chat-kit.ts requires ${TAG}, but no api or real spec tags a test ${TAG} (a tag went missing)`)
  if (adopted) errors.push(...untagged)

  // The tag guard.
  if (containers && adopted) {
    for (const spec of chosen) {
      if (agentSkip.includes(spec)) continue
      const remote = tests.filter(t => inFile(spec, t) && t.tags.includes(TAG))
      if (tagged.includes(spec) && remote.length === 0) errors.push(`${spec}: its source tags a test ${TAG}, but no ${TAG} test is in the report (a remote case went missing)`)
      for (const t of remote.filter(x => x.status === 'skipped')) errors.push(`${t.id}: tagged ${TAG}, but it skipped on the deployment (${t.reasons.join('; ') || 'no reason given'})`)
    }
  }

  // Parity of the two guards' sources.
  if (adopted) for (const f of gated) if (!tagged.includes(f)) errors.push(`${f}: the deployment gate grep finds it, but no test in it is tagged ${TAG} (tag each test that runs only on the deployment)`)
  if (adopted) for (const f of tagged) if (!gated.includes(f)) errors.push(`${f}: it tags a test ${TAG}, but the deployment gate grep doesn't find it (gate it with needsContainer() or test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...))`)

  // What ran, and why the rest didn't.
  const ran = tests.filter(t => t.status !== 'skipped')
  const why = new Map()
  for (const t of tests.filter(x => x.status === 'skipped')) for (const r of t.reasons.length ? t.reasons : ['(no reason given)']) why.set(r, [...(why.get(r) ?? []), t.id])
  const remoteRan = ran.filter(t => t.tags.includes(TAG)).length
  lines.push(`${remoteRan} of ${tests.filter(t => t.tags.includes(TAG)).length} ${TAG} tests ran; ${ran.length - remoteRan} untagged tests ran`)
  lines.push('', '<details><summary>Executed ids</summary>', '', ...ran.map(t => `- ${t.status === 'expected' ? '' : `(${t.status}) `}${t.id}${t.tags.includes(TAG) ? ` ${TAG}` : ''}`), '', '</details>')
  lines.push('', '<details><summary>Skip reasons</summary>', '', ...[...why].flatMap(([r, ids]) => [`- ${r} (${ids.length})`, ...ids.map(id => `  - ${id}`)]), '', '</details>')
  return { errors, warnings, lines }
}

const DECL = /^\s*test((?:\.[A-Za-z]+)*)\s*\(/
/** What a line declares: a test, a hook or a describe, or null (test.step, test.info, describe.configure, the rest). */
const declares = line => {
  const d = DECL.exec(line)
  if (!d) return null
  if (/^(\.(only|fixme|fail|slow|skip))?$/.test(d[1])) return 'test'
  if (/^\.(beforeAll|beforeEach|afterAll|afterEach)$/.test(d[1])) return 'hook'
  if (/^\.describe(\.(only|fixme|skip|serial|parallel))*$/.test(d[1])) return 'describe'
  return null
}
const indentOf = line => /^\s*/.exec(line)[0].length
const skippable = line => !line.trim() || /^\s*(\/\/|\*|\/\*)/.test(line)

/**
 * Each gate in a spec's text, with the test, hook or describe it sits in, found by indentation (the specs are formatted).
 * A gate is covered when that test, or a describe around it, carries the tag in its declaration (the lines up to its
 * `=>`). A gate in a hook covers its describe's tests, so the describe must carry it. A needsContainer() call outside any
 * test is a helper's: chat-kit's throw covers whichever test calls it. Returns error lines.
 */
export function untaggedGates(text, file) {
  const lines = text.split('\n')
  const header = i => {
    const out = []
    for (let k = i; k < Math.min(lines.length, i + 8); k++) { out.push(lines[k]); if (lines[k].includes('=>')) break }
    return out.join('\n')
  }
  const errors = []
  const allTests = () => lines.flatMap((l, i) => (declares(l) === 'test' ? [i] : []))
  lines.forEach((line, at) => {
    const found = GATE_IN_SOURCE.exec(line)
    if (!found || skippable(line)) return
    const gate = found[0] === 'needsContainer()' ? found[0] : 'test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...)'
    const where = `${file}:${at + 1}`
    // The declarations around the gate, innermost first.
    const around = []
    let ind = indentOf(line)
    for (let i = at - 1; i >= 0 && ind > 0; i--) {
      if (skippable(lines[i]) || indentOf(lines[i]) >= ind) continue
      ind = indentOf(lines[i])
      const kind = declares(lines[i])
      if (kind) around.push({ i, kind, tagged: TAG_IN_SOURCE.test(header(i)) })
    }
    const describes = around.filter(d => d.kind === 'describe')
    const inner = around.find(d => d.kind !== 'describe') ?? null
    if (inner?.kind === 'test') {
      if (!inner.tagged && !describes.some(d => d.tagged)) errors.push(`${where}: ${gate} gates the test at line ${inner.i + 1}, but it isn't tagged ${TAG}: give it, or its describe, { tag: '${TAG}' }`)
    } else if (inner?.kind === 'hook') {
      if (!describes.some(d => d.tagged)) errors.push(`${where}: ${gate} in the hook at line ${inner.i + 1} gates every test in its block, so its describe must be tagged ${TAG}`)
    } else if (describes.length) {
      if (!describes.some(d => d.tagged)) errors.push(`${where}: ${gate} gates the describe at line ${describes[0].i + 1}, but it isn't tagged ${TAG}`)
    } else if (gate !== 'needsContainer()') {
      // Outside every test: at the top of the file it gates them all; inside a helper, no line here can say which.
      if (indentOf(line) > 0) errors.push(`${where}: ${gate} sits outside any test, so no tag can be checked for it: move it into the test, or call needsContainer()`)
      else for (const i of allTests()) if (!TAG_IN_SOURCE.test(header(i))) errors.push(`${where}: ${gate} at the top of the file gates every test, but the test at line ${i + 1} isn't tagged ${TAG}`)
    }
  })
  return errors
}

/**
 * From the PR's source: the api and real spec files that tag a test @remote, whether chat-kit.ts requires the tag, and
 * the untagged gates in the `gated` files (the gate grep's own list, never re-derived here).
 */
export function scanSource(root, gated) {
  const tagged = []
  for (const dir of ['e2e/api', 'e2e/real']) {
    for (const name of readdirSync(join(root, dir), { recursive: true }).map(String).filter(n => n.endsWith('.spec.ts')).sort()) {
      const file = join(root, dir, name)
      if (TAG_IN_SOURCE.test(readFileSync(file, 'utf8'))) tagged.push(relative(root, file))
    }
  }
  const untagged = gated.flatMap(f => untaggedGates(readFileSync(join(root, f), 'utf8'), f))
  const marker = readFileSync(join(root, 'e2e/api/chat-kit.ts'), 'utf8').includes(MARKER)
  return { tagged, marker, untagged }
}

function parseArgs(argv) {
  const f = { files: [] }
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(report|root|gated|skip|containers|per-file)$/.exec(argv[i])
    if (!m) { f.files.push(argv[i]); continue }
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`)
    f[m[1]] = argv[++i]
  }
  for (const k of ['report', 'root', 'gated', 'containers', 'per-file']) if (f[k] === undefined) throw new Error(`--${k} is required`)
  return f
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const f = parseArgs(process.argv.slice(2))
    const gated = f.gated.split(/\s+/).filter(Boolean)
    const { tagged, marker, untagged } = scanSource(f.root, gated)
    const { errors, warnings, lines } = checkRemote({
      report: JSON.parse(readFileSync(f.report, 'utf8')),
      chosen: f.files,
      perFile: f['per-file'] === '1',
      containers: f.containers === 'true',
      agentSkip: (f.skip ?? '').split(/\s+/).filter(Boolean),
      gated,
      tagged,
      marker,
      untagged,
    })
    console.log(lines[0])
    console.log(lines[1])
    for (const w of warnings) console.log(`::warning::${w}`)
    for (const e of errors) console.log(`::error::${e}`)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['## Specs against the deployment', '', ...errors.map(e => `- **error:** ${e}`), ...warnings.map(w => `- **warning:** ${w}`), ...lines, ''].join('\n'))
    if (errors.length) process.exitCode = 1
  } catch (err) {
    console.log(`::error::remote-cases: ${err?.message ?? err}`)
    process.exitCode = 1
  }
}
