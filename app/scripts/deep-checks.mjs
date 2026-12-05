#!/usr/bin/env node
// deep.yml's check on the deep-only timed tests (codebase health round, CH-28, and the decider's ruling on PR-2):
// every `it.runIf(DEEP)` / `test.runIf(DEEP)` test in the link files (shared/testing/wall-clock.ts's DEEP, on when
// VITE_PROP_RUNS >= 1000) must have run in the deep run. The tests are read from the source, so a test added there is
// checked without a list to update; each named link file must hold at least one, so a whole file can't drop out. Each
// is listed with its status: passed, failed, skipped or missing (in the source, not in the run's inventory). Any but
// passed fails the run.
//
// In app/: node scripts/deep-checks.mjs files            prints the test files that hold a runIf(DEEP) test, one a line
//          node scripts/deep-checks.mjs check <inventory> lists each test's status (stdout and GITHUB_STEP_SUMMARY)
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalTitle, toInventory } from './test-inventory.mjs'

/** The link files: each must hold at least one deep-only test (PR-2 moved their timed checks to the deep tier). */
export const LINK_FILES = [
  'shared/answer-links.test.ts',
  'shared/typed-links-drawn.test.ts',
  'shared/typed-links-text.test.ts',
  'server/do/brand-agent/typed-links.test.ts',
  'src/screens/chat/answer-links.render.test.ts',
]
/** Where the deep-only tests may be: the link files' families (shared/answer-links*, shared/typed-links-*, ...). */
export const SCANNED = [/^shared\/answer-links[^/]*\.test\.ts$/, /^shared\/typed-links-[^/]*\.test\.ts$/, /^server\/do\/brand-agent\/typed-links\.test\.ts$/, /^src\/screens\/chat\/answer-links[^/]*\.test\.ts$/]

const RUN_IF = /\b(?:it|test)\.runIf\(DEEP\)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g

/** The deep-only tests in one file's source, by title. A title built at run time (a `${}`) can't be checked: refused. */
export function scanSource(text, file) {
  const titles = []
  for (const m of text.matchAll(RUN_IF)) {
    if (m[1] === '`' && m[2].includes('${')) throw new Error(`${file}: a runIf(DEEP) test's title is built at run time; give it a fixed one`)
    titles.push(m[2].replace(/\\(.)/g, '$1'))
  }
  // A runIf(DEEP) the pattern didn't read (a title on a variable, say) would go unchecked.
  const all = (text.match(/\.runIf\(DEEP\)/g) ?? []).length
  if (all !== titles.length) throw new Error(`${file}: ${all} runIf(DEEP) calls, ${titles.length} with a title this check can read`)
  return titles
}

/** Every deep-only test under `root`'s scanned files: [{ file, title }]. Throws when a link file holds none. */
export function scan(root) {
  const files = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p) }
      else {
        const rel = path.relative(root, p).split(path.sep).join('/')
        if (SCANNED.some(r => r.test(rel))) files.push(rel)
      }
    }
  }
  for (const top of ['shared', 'server/do/brand-agent', 'src/screens/chat']) walk(path.join(root, top))
  const tests = files.sort().flatMap(file => scanSource(readFileSync(path.join(root, file), 'utf8'), file).map(title => ({ file, title })))
  const empty = LINK_FILES.filter(f => !tests.some(t => t.file === f))
  if (empty.length) throw new Error(`no runIf(DEEP) test in ${empty.join(', ')}: the deep tier's timed checks are gone from it`)
  return tests
}

/** Each deep-only test's status in the run's inventory. */
export function statuses(tests, inventory) {
  return tests.map(t => {
    const title = normalTitle(t.title)
    const hits = inventory.tests.filter(r => r.file === t.file && (r.title === title || r.title.endsWith(` > ${title}`)))
    const status = !hits.length ? 'missing' : hits.some(h => h.status === 'failed') ? 'failed' : hits.every(h => h.status === 'passed') ? 'passed' : 'skipped'
    return { ...t, status }
  })
}

export function checkLines(rows) {
  const bad = rows.filter(r => r.status !== 'passed')
  return {
    ok: rows.length > 0 && bad.length === 0,
    lines: [
      `### Deep-only timed tests: ${bad.length ? `${bad.length} of ${rows.length} not passed` : `all ${rows.length} ran and passed`}`, '',
      '| File | Test | Status |', '|---|---|---|',
      ...rows.map(r => `| \`${r.file}\` | ${r.title} | ${r.status === 'passed' ? 'executed, passed' : r.status === 'failed' ? 'executed, **failed**' : `**${r.status}**`} |`),
    ],
  }
}

function main() {
  const [cmd, invPath] = process.argv.slice(2)
  const root = process.cwd()
  if (cmd === 'files') {
    console.log([...new Set(scan(root).map(t => t.file))].join('\n'))
    return
  }
  if (cmd !== 'check' || !invPath) throw new Error('usage: node scripts/deep-checks.mjs files | check <inventory.json>')
  const { ok, lines } = checkLines(statuses(scan(root), toInventory(JSON.parse(readFileSync(invPath, 'utf8')))))
  console.log(lines.join('\n'))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = ok ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
