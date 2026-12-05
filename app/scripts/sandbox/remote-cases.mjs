// The sandbox run's check of what actually ran (sandbox-test-deploy.yml's "Specs against the deployment", CH-50):
//   node <main checkout>/app/scripts/sandbox/remote-cases.mjs --report <playwright json> --root <the PR's app folder> \
//     --gate <AGENT_GATE> --skip "<AGENT_SKIP files>" --containers <true|false> --per-file <1|0> <the spec files run...>
// main's code (pr-code checks it out from the dispatched commit), Node builtins only.
//
// Two guards, side by side until the tag one has shown parity on real runs (codebase-health A-6):
//  - the current one: at least one test ran, and with --per-file 1 (the agent set, or `only`) a test ran in every file
//    run. Its gap: a file with two remote cases can lose one (a new skip, a broken gate) and stay green.
//  - the tag one: every test tagged @remote (it runs only on the per-PR deployment) in the files run must have run, not
//    skipped, and each file the source tags must show a @remote test in the report. Files in AGENT_SKIP are left out
//    (their remote block skips on a deployed build by design), and nothing here applies without containers.
//  - parity, from the PR's source: the files the deployment gate grep finds (AGENT_GATE) and the files that tag a test
//    @remote are the same set, so a new remote test can't join one guard and miss the other.
// The executed ids and every skip reason go to the job summary. A head from before the tags (its e2e/api/chat-kit.ts
// doesn't require @remote) gets the current guard alone, with a warning that says so: merging main turns the rest on.
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TAG = '@remote'
const TAG_IN_SOURCE = /(['"`])@remote\1/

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
 * `gated` and `tagged`: the source's files by the grep and by the tag. Returns { errors, lines }.
 */
export function checkRemote({ report, chosen, perFile, containers, agentSkip, gated, tagged, adopted = true }) {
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

  if (!adopted) warnings.push(`this head predates the ${TAG} tags (its e2e/api/chat-kit.ts doesn't require one), so only the current guard ran: merge main for the tag guard and the parity check`)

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

/** The PR's api and real spec files: those the gate grep matches, and those that tag a test @remote. */
export function scanSource(root, gate) {
  const re = new RegExp(gate)
  const gated = []
  const tagged = []
  for (const dir of ['e2e/api', 'e2e/real']) {
    for (const name of readdirSync(join(root, dir), { recursive: true }).map(String).filter(n => n.endsWith('.spec.ts')).sort()) {
      const file = join(root, dir, name)
      const text = readFileSync(file, 'utf8')
      const rel = relative(root, file)
      if (re.test(text)) gated.push(rel)
      if (TAG_IN_SOURCE.test(text)) tagged.push(rel)
    }
  }
  const adopted = readFileSync(join(root, 'e2e/api/chat-kit.ts'), 'utf8').includes(`includes('${TAG}')`)
  return { gated, tagged, adopted }
}

function parseArgs(argv) {
  const f = { files: [] }
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(report|root|gate|skip|containers|per-file)$/.exec(argv[i])
    if (!m) { f.files.push(argv[i]); continue }
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`)
    f[m[1]] = argv[++i]
  }
  for (const k of ['report', 'root', 'gate', 'containers', 'per-file']) if (f[k] === undefined) throw new Error(`--${k} is required`)
  return f
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const f = parseArgs(process.argv.slice(2))
    const { gated, tagged, adopted } = scanSource(f.root, f.gate)
    const { errors, warnings, lines } = checkRemote({
      report: JSON.parse(readFileSync(f.report, 'utf8')),
      chosen: f.files,
      perFile: f['per-file'] === '1',
      containers: f.containers === 'true',
      agentSkip: (f.skip ?? '').split(/\s+/).filter(Boolean),
      gated,
      tagged,
      adopted,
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
