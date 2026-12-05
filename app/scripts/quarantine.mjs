// The quarantine lane (CH-26, decision D8 = B): a Playwright test that flakes can stop blocking for a few days while it
// is fixed, in the open. It still runs and prints its result on every run; only its failure in the `desktop` project
// stops failing the run (e2e/support/quarantine-reporter.mjs, in the CI steps that set INHOUSE_QUARANTINE=1). Terms:
// - one file, app/quarantine.json, Lane 4 in the gate (scripts/gate/lanes.mjs): muting a test needs Wasim's OK;
// - at most 5 entries, each with its spec file, its full test title, an issue (`#<number>`), an owner, the day it went in
//   and its expiry; `npm run lint` (so `ci`) fails once one is past its expiry or kept more than 3 working days;
// - the title is the test's describe titles and its own title joined by " › ", all plain strings: it must match exactly
//   one test in the file, never one inside a loop (one entry would mute every case the loop makes);
// - never a do-not-touch test (the codebase health plan's section 6): no API, real, smoke, ship or product spec, no
//   phone smoke, a11y, visual or CSP spec, no spec the Firefox or WebKit projects run (read from playwright.config.ts),
//   and never the connect spec's refresh racing a disconnect;
// - going in and coming out are both PRs; coming out needs 20 green repeats (VERIFY.md section 4).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_ENTRIES = 5
export const MAX_WORKING_DAYS = 3
/** The one project whose failures the lane forgives (the demo quarters' Chromium desktop run). */
export const FORGIVEN_PROJECT = 'desktop'
export const TITLE_SEPARATOR = ' › '

/** Spec files the lane never takes: the do-not-touch list's Playwright part. Each is fixed the same day instead. */
export const DO_NOT_TOUCH = [
  { pattern: /^e2e\/api\//, why: 'an API spec (routes, the access matrix, the outbox, injection, isolation)' },
  { pattern: /^e2e\/(real|smoke|ship|product)\//, why: 'a test-build, smoke, ship or product spec' },
  { pattern: /^e2e\/phone-smoke\.spec\.ts$/, why: 'the phone smoke' },
  { pattern: /(^|\/)a11y[^/]*\.spec\.ts$/, why: 'an a11y spec' },
  { pattern: /(^|\/)visual[^/]*\.spec\.ts$/, why: 'a visual spec' },
  { pattern: /(^|\/)csp[^/]*\.spec\.ts$/, why: 'a CSP spec' },
]

const DAY = /^\d{4}-\d{2}-\d{2}$/
const SPEC = /^e2e\/[\w./-]+\.spec\.ts$/
const ISSUE = /^#[1-9]\d*$/
const FIELDS = ['file', 'title', 'issue', 'owner', 'added', 'expires']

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
 * The testMatch patterns of the projects that run a browser engine other than Chromium, read from the config's text:
 * each project spreading `devices['Desktop Firefox']` or `devices['Desktop Safari']` names a `testMatch` constant, and
 * that constant is a regex literal. Throws when the config no longer reads that way, so the refusal can't go quiet.
 */
export function engineMatchers(configText) {
  const lines = configText.split('\n').filter(l => /devices\['Desktop (?:Firefox|Safari)'\]/.test(l))
  if (lines.length === 0) throw new Error('quarantine: playwright.config.ts has no Firefox or WebKit project to read')
  return lines.map(l => {
    const name = /testMatch:\s*([A-Za-z_$][\w$]*)/.exec(l)?.[1]
    if (!name) throw new Error(`quarantine: an engine project in playwright.config.ts names no testMatch constant: ${l.trim()}`)
    const lit = new RegExp(`const ${name} = /(.+)/([a-z]*)\\s*$`, 'm').exec(configText)
    if (!lit) throw new Error(`quarantine: playwright.config.ts has no regex literal for ${name}`)
    return new RegExp(lit[1], lit[2])
  })
}

/**
 * A spec's text with comments, and the insides of strings, templates and regex literals, blanked (same length, so
 * brackets match and indices hold), plus every string or template literal by its start: its value and whether it has
 * a `${}` (a title that changes per case).
 */
function mask(text) {
  const out = [...text]
  const lits = new Map()
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ' }
  let last = ''
  let word = ''
  for (let i = 0; i < text.length;) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '/') { const j = text.indexOf('\n', i); const end = j < 0 ? text.length : j; blank(i, end); i = end; continue }
    if (c === '/' && text[i + 1] === '*') { const j = text.indexOf('*/', i + 2); const end = j < 0 ? text.length : j + 2; blank(i, end); i = end; continue }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      let expr = false
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j += 2
        else if (c === '`' && text[j] === '$' && text[j + 1] === '{') {
          expr = true
          let depth = 1
          j += 2
          while (j < text.length && depth > 0) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++ }
        } else j++
      }
      lits.set(i, { value: text.slice(i + 1, j).replace(/\\(.)/g, '$1'), expr })
      blank(i + 1, j)
      i = j + 1
      last = c
      word = ''
      continue
    }
    if (c === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last) || word === 'return' || word === 'typeof')) {
      let j = i + 1
      let cls = false
      while (j < text.length && text[j] !== '\n' && (cls || text[j] !== '/')) {
        if (text[j] === '\\') j++
        else if (text[j] === '[') cls = true
        else if (text[j] === ']') cls = false
        j++
      }
      blank(i + 1, j)
      i = j + 1
      last = '/'
      word = ''
      continue
    }
    if (/[\w$]/.test(c)) word = /[\w$]/.test(last) ? word + c : c
    if (!/\s/.test(c)) last = c
    i++
  }
  return { code: out.join(''), lits }
}

const PAIRS = { '(': ')', '[': ']', '{': '}' }
/** The index of the bracket closing the one at `open`, in masked code. */
function closing(code, open) {
  const stack = []
  for (let k = open; k < code.length; k++) {
    const c = code[k]
    if (PAIRS[c]) stack.push(PAIRS[c])
    else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return code.length
      if (stack.length === 0) return k
    }
  }
  return code.length
}

const nextNonSpace = (code, k) => { while (k < code.length && /\s/.test(code[k])) k++; return k }

/** The span a statement starting at `k` covers: to the first `;` or line end outside brackets. */
function statementEnd(code, k) {
  let depth = 0
  for (let j = k; j < code.length; j++) {
    const c = code[j]
    if (PAIRS[c]) depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return j; depth-- }
    else if (depth === 0 && (c === ';' || c === '\n')) return j
  }
  return code.length
}

/**
 * Every test a spec defines: its full title (describe titles and its own, or null when any of them isn't a plain
 * string) and whether it sits inside a loop (`for`, `while`, `.forEach`, `.map`, `.flatMap`).
 */
export function specTests(text) {
  const { code, lits } = mask(text)
  const firstLit = (paren) => lits.get(nextNonSpace(code, paren + 1)) ?? null
  const describes = []
  for (const m of code.matchAll(/(?<![\w$.])(?:test\.describe(?:\.(?:only|skip|fixme|serial|parallel))*|describe)\s*\(/g)) {
    const paren = m.index + m[0].length - 1
    const lit = firstLit(paren)
    if (lit) describes.push({ from: paren, to: closing(code, paren), lit })
  }
  const loops = []
  for (const m of code.matchAll(/\.(?:forEach|map|flatMap)\s*\(/g)) {
    const paren = m.index + m[0].length - 1
    loops.push({ from: paren, to: closing(code, paren) })
  }
  for (const m of code.matchAll(/(?<![\w$.])(?:for|while)\s*\(/g)) {
    const head = closing(code, m.index + m[0].length - 1)
    const body = nextNonSpace(code, head + 1)
    loops.push({ from: m.index, to: code[body] === '{' ? closing(code, body) : statementEnd(code, body) })
  }
  const tests = []
  for (const m of code.matchAll(/(?<![\w$.])test(?:\.(?:only|skip|fixme|fail|slow))?\s*\(/g)) {
    const paren = m.index + m[0].length - 1
    const own = firstLit(paren)
    if (!own) continue // `test.skip(condition)` and the like: not a test of its own
    const chain = [...describes.filter(d => d.from < paren && paren < d.to).sort((a, b) => a.from - b.from).map(d => d.lit), own]
    tests.push({
      title: chain.some(l => l.expr) ? null : chain.map(l => l.value).join(TITLE_SEPARATOR),
      inLoop: loops.some(l => l.from < paren && paren < l.to),
    })
  }
  return tests
}

/**
 * Every way `file` (the parsed app/quarantine.json) breaks the terms, as plain sentences; none means it holds.
 * `today` is YYYY-MM-DD (UTC); `appDir` is where `e2e/` and playwright.config.ts live.
 */
export function quarantineProblems(file, today, appDir) {
  if (typeof file !== 'object' || file === null || Array.isArray(file) || !Array.isArray(file.entries)) return ['quarantine.json: an object with an `entries` array']
  const extra = Object.keys(file).filter(k => k !== 'entries')
  const problems = extra.map(k => `quarantine.json: no field "${k}" beside entries`)
  const { entries } = file
  if (entries.length > MAX_ENTRIES) problems.push(`quarantine.json: ${entries.length} entries, at most ${MAX_ENTRIES}`)
  const engines = entries.length > 0 ? engineMatchers(readFileSync(join(appDir, 'playwright.config.ts'), 'utf8')) : []
  const seen = new Set()
  entries.forEach((e, i) => {
    const at = `entry ${i + 1}`
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return problems.push(`${at}: an object`)
    for (const k of Object.keys(e)) if (!FIELDS.includes(k)) problems.push(`${at}: no field "${k}"`)
    for (const k of ['file', 'title', 'owner']) if (typeof e[k] !== 'string' || e[k].trim() === '') problems.push(`${at}: "${k}" is a non-empty string`)
    if (typeof e.issue !== 'string' || !ISSUE.test(e.issue)) problems.push(`${at}: "issue" is an issue reference, #<number>`)
    const added = asDay(e.added)
    const expires = asDay(e.expires)
    if (!added) problems.push(`${at}: "added" is a YYYY-MM-DD day`)
    if (!expires) problems.push(`${at}: "expires" is a YYYY-MM-DD day`)
    if (added && added > today) problems.push(`${at}: added ${added}, after today (${today})`)
    if (added && expires && expires > addWorkingDays(added, MAX_WORKING_DAYS)) problems.push(`${at}: expires ${expires}, more than ${MAX_WORKING_DAYS} working days after ${added}`)
    if (expires && expires < today) problems.push(`${at}: expired on ${expires} (today is ${today}): fix the test or take it out by PR`)
    if (typeof e.file !== 'string' || typeof e.title !== 'string') return
    const id = `${e.file}${TITLE_SEPARATOR}${e.title}`
    if (seen.has(id)) problems.push(`${at}: ${id} is listed twice`)
    seen.add(id)
    if (!SPEC.test(e.file)) return problems.push(`${at}: "${e.file}" isn't e2e/<file>.spec.ts (the lane takes Playwright tests only)`)
    if (e.file.split('/').includes('..')) return problems.push(`${at}: ${e.file} leaves e2e/`)
    for (const d of DO_NOT_TOUCH) if (d.pattern.test(e.file)) problems.push(`${at}: ${e.file} is ${d.why}, on the do-not-touch list: fix it the same day`)
    if (engines.some(re => re.test(e.file))) problems.push(`${at}: ${e.file} runs in the Firefox or WebKit project, on the do-not-touch list: fix it the same day`)
    if (/refresh racing a disconnect/.test(e.title)) problems.push(`${at}: the refresh racing a disconnect is never quarantined`)
    const abs = join(appDir, e.file)
    if (!existsSync(abs)) return problems.push(`${at}: ${e.file} doesn't exist`)
    const matches = specTests(readFileSync(abs, 'utf8')).filter(t => t.title === e.title)
    if (matches.length !== 1) return problems.push(`${at}: "${e.title}" matches ${matches.length} tests in ${e.file}, it must match exactly one (describe titles and the test's own, joined by "${TITLE_SEPARATOR}")`)
    if (matches[0].inLoop) problems.push(`${at}: "${e.title}" is a test inside a loop in ${e.file}: one entry would mute every case it makes`)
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

/** An entry's id, as the reporter builds one from a failed test: its file, then its full title. */
export const entryId = (e) => `${e.file}${TITLE_SEPARATOR}${e.title}`

/**
 * Whether a failed run passes once its quarantined tests stop blocking: only when it failed for test failures alone
 * (no error outside a test) and every failed test failed in the forgiven project and is a live entry. `failed` are
 * the failed tests, each with its project and its id (file, then full title).
 */
export function quarantineHolds(failed, entries, otherErrors) {
  if (otherErrors > 0 || failed.length === 0) return false
  const live = new Set(entries.map(entryId))
  return failed.every(f => f.project === FORGIVEN_PROJECT && live.has(f.id))
}
