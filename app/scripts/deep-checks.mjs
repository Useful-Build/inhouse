#!/usr/bin/env node
// deep.yml's check on the deep-only tests (codebase health round, CH-28, the decider's ruling on PR-2, #968's review):
// every deep-only test must have run and passed in the deep job that switches it on. Two switches, each a gate:
//   DEEP            shared/testing/wall-clock.ts, on when VITE_PROP_RUNS >= 1000: the link files' timed checks (PR-2
//                   #957), run by deep.yml's `timed` job;
//   DEEP_SHARE_ONE  shared/testing/prop-runs.ts, on in the deep tier's first share: a deep-only test whose draws are
//                   the same in every share (CH-32's seed -203137931 rerun), run by deep.yml's share 1.
// The tests are read from the source of every test file the unit run holds (ROOTS below, vitest.config.ts's two
// projects; scripts/prop-fixed-runs.test.mjs reads the same folders). A gate is imported under its own name and used only as `it.runIf(<gate>)('<title>'`, `test.runIf(...)` or `describe.runIf(...)`, with a fixed title; any other
// use of DEEP, DEEP_SHARE_ONE or DEEP_TIER (its old name) outside an import fails (OTHER_USES names the one helper
// allowed to read DEEP, by count), so no deep-only test can hide from the list. Each gate's count is pinned (EXPECTED below), so a deleted test fails until the pin moves with it, and
// each link file must hold a DEEP test. Each test is listed with its status: passed, failed, skipped or missing (in
// the source, not in the run's inventory). Any but passed fails the run.
//
// In app/: node scripts/deep-checks.mjs files [gate]            the test files that hold the gate's tests, one a line
//          node scripts/deep-checks.mjs check <inventory> [gate] each of the gate's tests and its status (stdout and
//                                                                 GITHUB_STEP_SUMMARY). The gate defaults to DEEP.
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalTitle, toInventory } from './test-inventory.mjs'

/**
 * Each gate's deep-only tests, counted. Move it with the tests: a test added or deleted fails the check until then.
 * DEEP: the 11 timed link-parse checks ("rows of blanks in a diagram are read once" among them). DEEP_SHARE_ONE: the
 * answer-links rerun at the seed that failed on main, and the trace scrubber's two sweeps against its baseline (the fixed seeds and the nightly window). DEEP also counts the
 * tool-text check that a long line of any mark is read in linear time, the trace scrubber's CPU budget against its
 * baseline, the helper finding's markdown strip finishing adversarial 256 KiB results in linear time, the diagram frame's
 * style lines, the eval graders' two text patterns and long canary runs, and the leak check tokenizer's two.
 */
export const EXPECTED = { DEEP: 20, DEEP_SHARE_ONE: 3 }
export const GATES = Object.keys(EXPECTED)

/** The link files: each must hold at least one DEEP test (PR-2 moved their timed checks to the deep tier). */
export const LINK_FILES = [
  'shared/answer-links.test.ts',
  'shared/typed-links-drawn.test.ts',
  'shared/typed-links-text.test.ts',
  'server/do/brand-agent/typed-links.test.ts',
  'src/screens/chat/answer-links.render.test.ts',
]
/**
 * Uses of a gate that aren't a test's, allowed by file, at most this many: PR-2's brand-agent timing helper reads DEEP
 * to measure only when its deep-only test runs (server/do/brand-agent/typed-links.test.ts, its `half` calibration).
 * They run inside that test and define none. Any more fails, as anywhere else.
 */
export const OTHER_USES = { 'server/do/brand-agent/typed-links.test.ts': 2 }

/** The folders scanned (the unit run's test files, vitest.config.ts's two projects), and what a test file is. */
export const ROOTS = ['shared', 'server', 'src', 'build-support', 'e2e/support', 'ops', 'evals', 'scripts']
const TEST_FILE = /\.test\.(ts|tsx|mjs)$/
/** Test files whose gate names are text in sample sources, not uses: this check's own tests. */
export const SAMPLES = ['scripts/deep-checks.test.mjs']

const NAMES = /\b(DEEP|DEEP_SHARE_ONE|DEEP_TIER)\b/g
const RUN_IF = /\b(it|test|describe)\.runIf\((DEEP|DEEP_SHARE_ONE)\)\(\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3/g

/**
 * An import statement, whole and no more: its bindings (a default, `* as x`, `{ ... }`, or a default with one of the
 * other two) and its source, or a bare side-effect import. Nothing past its own source can be blanked with it.
 */
const IMPORT = /^[ \t]*import\s+(?:type\s+)?(?:(?:[\w$]+\s*,\s*)?(?:\{[^{}]*\}|\*\s*as\s+[\w$]+)|[\w$]+)\s*from\s*(['"])[^'"\n]+\1|^[ \t]*import\s*(['"])[^'"\n]+\2/gm
const ALIASED = /\b(DEEP|DEEP_SHARE_ONE|DEEP_TIER)\s+as\b/

/** The source with its comments and import statements blanked (their line count kept), where a gate's name is free. */
function code(text, file) {
  const blank = m => m.replace(/[^\n]/g, ' ')
  const src = text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead) => lead + ' '.repeat(m.length - lead.length))
  return src.replace(IMPORT, m => {
    // An alias would let `runIf(<another name>)` hide a deep-only test from the list.
    if (ALIASED.test(m)) throw new Error(`${file}: imports a gate under another name (${ALIASED.exec(m)[0]} ...); import it as itself`)
    return blank(m)
  })
}

/** The deep-only tests in one file's source: [{ gate, kind, title }]. Throws on any other use of a gate's name. */
export function scanSource(text, file, otherUses = OTHER_USES) {
  const src = code(text, file)
  const tests = []
  for (const m of src.matchAll(RUN_IF)) {
    if (m[3] === '`' && m[4].includes('${')) throw new Error(`${file}: a runIf(${m[2]}) test's title is built at run time; give it a fixed one`)
    tests.push({ gate: m[2], kind: m[1], title: m[4].replace(/\\(.)/g, '$1') })
  }
  const uses = [...src.matchAll(NAMES)]
  if (uses.length - tests.length > (otherUses[file] ?? 0) || uses.length < tests.length) {
    const lines = uses.map(u => src.slice(0, u.index).split('\n').length)
    throw new Error(`${file}: ${uses.length} uses of DEEP, DEEP_SHARE_ONE or DEEP_TIER (lines ${lines.join(', ')}), ${tests.length} of them as \`it|test|describe.runIf(<gate>)('<title>'\`: use a gate only that way`)
  }
  return tests
}

/** Every test file under `root`'s scanned folders but the SAMPLES, by its path under `root`. */
export function testFiles(root) {
  const files = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p) }
      else if (TEST_FILE.test(name)) files.push(path.relative(root, p).split(path.sep).join('/'))
    }
  }
  for (const top of ROOTS) walk(path.join(root, top))
  return files.filter(f => !SAMPLES.includes(f)).sort()
}

/**
 * The gate's deep-only tests under `root`: [{ gate, kind, file, title }]. Throws on a stray use of any gate's name in
 * any test file, on a title twice in one file, when the count isn't the pinned one, and (DEEP) when a link file holds none.
 */
export function scan(root, gate = 'DEEP', expected = EXPECTED) {
  if (!GATES.includes(gate)) throw new Error(`no gate ${JSON.stringify(gate)}; the gates are ${GATES.join(', ')}`)
  const all = testFiles(root).flatMap(file => scanSource(readFileSync(path.join(root, file), 'utf8'), file).map(t => ({ ...t, file })))
  const tests = all.filter(t => t.gate === gate)
  const seen = new Set()
  for (const t of tests) {
    const id = `${t.file} › ${t.title}`
    if (seen.has(id)) throw new Error(`${id}: two ${gate} tests with one title in one file; the run's inventory can't tell them apart`)
    seen.add(id)
  }
  if (tests.length !== expected[gate]) {
    throw new Error(`${tests.length} ${gate} tests, ${expected[gate]} expected (scripts/deep-checks.mjs EXPECTED): move the pin with the tests, deliberately`)
  }
  if (gate === 'DEEP') {
    const empty = LINK_FILES.filter(f => !tests.some(t => t.file === f))
    if (empty.length) throw new Error(`no runIf(DEEP) test in ${empty.join(', ')}: the deep tier's timed checks are gone from it`)
  }
  return tests
}

/** Each deep-only test's status in the run's inventory (a describe's: every test under it). */
export function statuses(tests, inventory) {
  return tests.map(t => {
    const title = normalTitle(t.title)
    const hits = inventory.tests.filter(r => r.file === t.file && (t.kind === 'describe'
      ? r.title.startsWith(`${title} > `) || r.title.includes(` > ${title} > `)
      : r.title === title || r.title.endsWith(` > ${title}`)))
    const status = !hits.length ? 'missing' : hits.some(h => h.status === 'failed') ? 'failed' : hits.every(h => h.status === 'passed') ? 'passed' : 'skipped'
    return { ...t, status }
  })
}

export function checkLines(rows, gate = 'DEEP') {
  const bad = rows.filter(r => r.status !== 'passed')
  return {
    ok: rows.length > 0 && bad.length === 0,
    lines: [
      `### Deep-only tests (${gate}): ${bad.length ? `${bad.length} of ${rows.length} not passed` : `all ${rows.length} ran and passed`}`, '',
      '| File | Test | Status |', '|---|---|---|',
      ...rows.map(r => `| \`${r.file}\` | ${r.title} | ${r.status === 'passed' ? 'executed, passed' : r.status === 'failed' ? 'executed, **failed**' : `**${r.status}**`} |`),
    ],
  }
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const root = process.cwd()
  if (cmd === 'files') {
    console.log([...new Set(scan(root, rest[0] ?? 'DEEP').map(t => t.file))].join('\n'))
    return
  }
  const [invPath, gate = 'DEEP'] = rest
  if (cmd !== 'check' || !invPath) throw new Error('usage: node scripts/deep-checks.mjs files [gate] | check <inventory.json> [gate]')
  const { ok, lines } = checkLines(statuses(scan(root, gate), toInventory(JSON.parse(readFileSync(invPath, 'utf8')))), gate)
  console.log(lines.join('\n'))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = ok ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
