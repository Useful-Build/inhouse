// The quarantine lane (CH-26, decision D8 = B): a Playwright test that flakes can stop blocking for a few days while it
// is fixed, in the open. It still runs and prints its result on every run; only its failure stops failing the run
// (e2e/support/quarantine-reporter.mjs, in the CI steps that set INHOUSE_QUARANTINE=1). The terms, held here:
// - one file, app/quarantine.json, at most 5 entries, each with its test, issue, owner, the day it went in and its expiry;
// - an entry expires at most 3 working days after it went in, and `npm run lint` (so `ci`) fails once one is past it;
// - never a do-not-touch test (the codebase health plan's section 6): no API, real, smoke, ship or product spec, no
//   phone smoke, a11y, visual, CSP or diagram-engine spec, and never the connect spec's refresh racing a disconnect;
// - Playwright tests only: an entry names `e2e/<file>.spec.ts:<line>`, the line a `test(` starts on (a unit test has no
//   lane yet, so naming one fails instead of doing nothing);
// - going in and coming out are both PRs; coming out needs 20 green repeats (VERIFY.md section 4).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_ENTRIES = 5
export const MAX_WORKING_DAYS = 3

/** Tests the lane never takes: the do-not-touch list's Playwright part. Each is fixed the same day instead. */
export const DO_NOT_TOUCH = [
  { pattern: /^e2e\/api\//, why: 'an API spec (routes, the access matrix, the outbox, injection, isolation)' },
  { pattern: /^e2e\/(real|smoke|ship|product)\//, why: 'a test-build, smoke, ship or product spec' },
  { pattern: /^e2e\/phone-smoke\.spec\.ts:/, why: 'the phone smoke' },
  { pattern: /(^|\/)a11y[^/]*\.spec\.ts:/, why: 'an a11y spec' },
  { pattern: /(^|\/)visual[^/]*\.spec\.ts:/, why: 'a visual spec' },
  { pattern: /(^|\/)csp[^/]*\.spec\.ts:/, why: 'a CSP spec' },
  { pattern: /^e2e\/diagram-engines\.spec\.ts:/, why: 'the Firefox and WebKit diagram cases' },
]

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TEST_ID = /^e2e\/[\w./-]+\.spec\.ts:[1-9]\d*$/
const FIELDS = ['test', 'issue', 'owner', 'added', 'expires']

const asDay = (s) => (typeof s === 'string' && DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s) ? s : null)

/** The day `n` working days (Monday to Friday) after `day`, as YYYY-MM-DD. */
export function addWorkingDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`)
  let left = n
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1)
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) left--
  }
  return d.toISOString().slice(0, 10)
}

/**
 * Every way `file` (the parsed app/quarantine.json) breaks the terms, as plain sentences; none means it holds.
 * `today` is YYYY-MM-DD (UTC); `appDir` is where `e2e/` lives, to check each entry names a test that exists.
 */
export function quarantineProblems(file, today, appDir) {
  if (typeof file !== 'object' || file === null || Array.isArray(file) || !Array.isArray(file.entries)) return ['quarantine.json: an object with an `entries` array']
  const extra = Object.keys(file).filter(k => k !== 'entries')
  const problems = extra.map(k => `quarantine.json: no field "${k}" beside entries`)
  const { entries } = file
  if (entries.length > MAX_ENTRIES) problems.push(`quarantine.json: ${entries.length} entries, at most ${MAX_ENTRIES}`)
  const seen = new Set()
  entries.forEach((e, i) => {
    const at = `entry ${i + 1}`
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return problems.push(`${at}: an object`)
    for (const k of Object.keys(e)) if (!FIELDS.includes(k)) problems.push(`${at}: no field "${k}"`)
    for (const k of ['test', 'issue', 'owner']) if (typeof e[k] !== 'string' || e[k].trim() === '') problems.push(`${at}: "${k}" is a non-empty string`)
    const added = asDay(e.added)
    const expires = asDay(e.expires)
    if (!added) problems.push(`${at}: "added" is a YYYY-MM-DD day`)
    if (!expires) problems.push(`${at}: "expires" is a YYYY-MM-DD day`)
    if (added && added > today) problems.push(`${at}: added ${added}, after today (${today})`)
    if (added && expires && expires > addWorkingDays(added, MAX_WORKING_DAYS)) problems.push(`${at}: expires ${expires}, more than ${MAX_WORKING_DAYS} working days after ${added}`)
    if (expires && expires < today) problems.push(`${at}: expired on ${expires} (today is ${today}): fix the test or take it out by PR`)
    if (typeof e.test !== 'string') return
    if (seen.has(e.test)) problems.push(`${at}: ${e.test} is listed twice`)
    seen.add(e.test)
    if (!TEST_ID.test(e.test)) return problems.push(`${at}: "${e.test}" isn't e2e/<file>.spec.ts:<line> (the lane takes Playwright tests only)`)
    for (const d of DO_NOT_TOUCH) if (d.pattern.test(e.test)) problems.push(`${at}: ${e.test} is ${d.why}, on the do-not-touch list: fix it the same day`)
    const [path, line] = [e.test.slice(0, e.test.lastIndexOf(':')), Number(e.test.slice(e.test.lastIndexOf(':') + 1))]
    if (path.split('/').includes('..')) return problems.push(`${at}: ${e.test} leaves e2e/`)
    const abs = join(appDir, path)
    if (!existsSync(abs)) return problems.push(`${at}: ${path} doesn't exist`)
    const text = readFileSync(abs, 'utf8').split('\n')[line - 1] ?? ''
    if (!/\btest(\.(only|fixme|fail|slow))?\(/.test(text)) problems.push(`${at}: line ${line} of ${path} doesn't start a test(`)
    if (/connect\.spec\.ts$/.test(path) && /refresh racing a disconnect/.test(text)) problems.push(`${at}: the refresh racing a disconnect is never quarantined`)
  })
  return problems
}

/** Reads and checks the quarantine file: its entries when it holds, else throws with every problem. */
export function liveQuarantine(path, today, appDir) {
  const file = JSON.parse(readFileSync(path, 'utf8'))
  const problems = quarantineProblems(file, today, appDir)
  if (problems.length > 0) throw new Error(`app/quarantine.json breaks the lane's terms:\n- ${problems.join('\n- ')}`)
  return file.entries
}

/**
 * Whether a failed run passes once its quarantined tests stop blocking: only when it failed for test failures alone
 * (no error outside a test) and every failed test is a live entry. `failed` are the failed tests' ids.
 */
export function quarantineHolds(failed, entries, otherErrors) {
  if (otherErrors > 0 || failed.length === 0) return false
  const live = new Set(entries.map(e => e.test))
  return failed.every(id => live.has(id))
}
