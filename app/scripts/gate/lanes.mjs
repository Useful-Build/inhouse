// The gate check's rules (Part 3 and Part 4 Q2 of the test and merge policy). Pure: no I/O. run.mjs reads the PR
// through the GitHub API and hands it here; .github/workflows/gate.yml runs run.mjs from main, never from the PR.
//
// The lanes: 1 Low and 2 Normal can't be told apart by path, so they are reported together as "Lane 1/2". Lane 3
// (Sensitive) is a path list: two AI reviewers, no human. Lane 4 needs Wasim's OK: the referee (CI, test, lint and type
// configs, existing check scripts, any check-weakening pattern), the rules (AGENTS.md, REVIEW.md, VERIFY.md,
// docs/decisions), secrets and trust boundaries, dependencies, and irreversible jobs. Ledger items (new migrations, route
// changes, egress hosts, write ops) pass on two reviewer "Gate check: on ledger" lines, or become Lane 4 on a
// "Gate check: off ledger" line. When a rule can't be sure, it flags, and says why.
//
// Inputs are GitHub's PR file objects ({ filename, status, previous_filename, patch, changes }); a changed package.json
// also carries `before` and `after` (its text at the merge base and at the head, null when absent). `sources` holds the
// same two texts for each test file a declared removal names (renameSourcePaths), so a pure rename isn't Lane 4.

import { declaredTest, renameVerdicts } from './renames.mjs'

export const APPROVAL_LABEL = 'wasim-approved'
/** Comment authors whose "Gate check:" and "wasim-approved:" lines count (the repo is public: anyone else's are ignored). */
export const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

/**
 * Whether a note's author can speak for the repo: a trusted author_association, or `trusted: true`, which run.mjs sets
 * after checking the author's repo permission (admin, maintain or write). The built-in GITHUB_TOKEN can't see private
 * org membership, so it reports a private member's comments as CONTRIBUTOR; the permission check covers them.
 */
export const isTrusted = c => TRUSTED_ASSOCIATIONS.has(c.author_association) || c.trusted === true

/**
 * Whether a repo permission (the `permission` field of GET collaborators/{login}/permission) lets its holder speak for
 * the repo. Only admin and write: the API reports maintain as write, triage as read, and a bot or an outsider as read or
 * none, so none of those count.
 */
export const permissionCanSpeak = permission => permission === 'admin' || permission === 'write'
export const GATE_CHECKS_NEEDED = 2
/** Property tests below this many runs are check-weakening when added. */
export const MIN_NUM_RUNS = 100

export const isTestFile = path => /\.(test|spec)\.[^/]+$/.test(path)
/** Test code outside test files: kits and helpers in testing folders. */
const inTestingDir = path => /(?:^|\/)testing\//.test(path)
const LINT_CONFIG = /(?:^|\/)(?:\.?oxlintrc[^/]*|\.?eslintrc[^/]*|(?:eslint|oxlint)\.config\.[^/]+)$/
const TS_CONFIG = /(?:^|\/)tsconfig[^/]*\.json$/
const TEST_CONFIG = /(?:^|\/)(?:playwright|vitest)\.config\.[cm]?[jt]s$/
/** Where numeric loosening counts: tests, specs, e2e code, test folders, and test, lint and type configs. */
export const isCheckFile = path => isTestFile(path) || TEST_CONFIG.test(path) || LINT_CONFIG.test(path) || TS_CONFIG.test(path) ||
  /^app\/e2e\//.test(path) || /(?:^|\/)(?:test|tests|testing|__tests__)\//.test(path)

/** Lane 4 by path alone (any status). Order matters only for the reason shown. */
const LANE4_PATHS = [
  [/^\.github\//, 'the referee: CI workflows and repo settings'],
  [/^app\/(?:hub\/|runner\/)?(?:playwright|vitest)\.config\.[cm]?[jt]s$/, 'the referee: a test config'],
  [/^app\/quarantine\.json$/, 'the referee: the quarantine list (a test that stops blocking)'],
  [LINT_CONFIG, 'the referee: a lint config'],
  [/^\.gitattributes$/, 'the referee: what the size gate counts (linguist-generated files)'],
  [TS_CONFIG, 'the referee: a TypeScript config'],
  [/^app\/scripts\/sandbox\//, 'secrets: the sandbox deploy scripts'],
  [/^(?:AGENTS|REVIEW|VERIFY)\.md$/, 'the rules'],
  [/^docs\/decisions\//, 'the rules: a decision record'],
  [/^app\/server\/auth\//, 'trust boundary: auth'],
  [/^app\/hub\/(?:signin|crypto|scope|testing)\//, 'trust boundary: the hub'],
  // The same hub trust folders keep their lane once they move under a pack.
  [/^app\/hub\/packs\/[^/]+\/(?:signin|scope|testing)\//, 'trust boundary: the hub'],
  [/^app\/runner\/src\/(?:guards|proxy)\//, 'trust boundary: the runner'],
  // The runner's WebFetch deny list. The egress scan only sees hosts added, so a suffix taken out needs the path.
  [/^app\/shared\/protocol\/webfetch-hosts\.ts$/, 'trust boundary: the runner'],
  [/^app\/shared\/security-headers\.ts$/, 'trust boundary: security headers'],
  [/^app\/public\/_headers$/, 'trust boundary: security headers'],
  [/^app\/vite\.config\.ts$/, 'trust boundary: the build seams'],
  [/^app\/wrangler[^/]*\.jsonc$/, 'trust boundary: a Worker config'],
  [/^app\/worker\//, 'trust boundary: the Worker'],
  [/^app\/ops\/(?:backup|restore|retention|export|delete|teardown)\//, 'irreversible: a backup, restore, retention, export, deletion or teardown job'],
  [/(?:^|\/)package-lock\.json$/, 'dependency change'],
]

/**
 * Lane 3 by path (any status): code that can send, spend, leak, change store data or change the database. A ledger item
 * elsewhere is Lane 3 too. Check-weakening in these files is still Lane 4.
 */
const LANE3_PATHS = [
  /^app\/server\/(?:egress|permissions|outbox|usage|notify-slack|migrations)\//,
  // The agent core's own guards: model spend, run tokens, removed members, which writes exist, and its tables.
  /^app\/server\/do\/brand-agent\/(?:gate|admit-model|tokens|authority|write-tools|schema)\.ts$/,
  // A pack's vendor privacy webhooks (their signature check is the only sign-in) and its data deletion.
  /^app\/server\/packs\/[^/]+\/privacy\//,
  /^app\/server\/(?:routes|access-matrix)\.ts$/,
  /^app\/hub\/outbox-entry\//,
  /^app\/hub\/connectors\/[^/]+\/write\//,
  /^app\/hub\/packs\/(?:[^/]+\/write\/|writes\.ts$)/,
]

const MIGRATIONS = /^app\/server\/migrations\//
const ROUTES = /^app\/server\/(?:routes|access-matrix)\.ts$/
// Every product folder that can hold an outbound host or host list: all server and hub code, and the runner's source (its proxy and fetch guards). Tests and testing kits are skipped by the caller.
const EGRESS_CODE = /^app\/(?:server|hub|runner\/src)\//
// A write operation keeps its ledger item when it moves under a pack (the pack data that declares its key, and the server's registry of operation entries).
const WRITE_OPS = /^app\/(?:(?:hub\/connectors\/[^/]+\/write|server\/outbox\/operations|server\/packs\/[^/]+\/operations|hub\/packs\/[^/]+\/write|shared\/packs)\/|server\/packs\/operations\.ts$)/
/** Type declarations (generated ones quote doc links) and goldens (snapshots of output) fetch nothing. */
const NEVER_FETCHES = /\.d\.ts$|\/goldens\//
/** The check scripts folders: existing files there are the referee. */
const SCRIPTS = /^app\/(?:hub\/|runner\/|runner\/harness\/)?scripts\//
const PACKAGE_JSON = /(?:^|\/)package\.json$/
const DOCKERFILE = /(?:^|\/)Dockerfile(?:\.(?!dockerignore$)[^/]*)?$/

/** Statuses that make a new file at `filename` (a rename counts only when it moves in from elsewhere). */
const isNew = (f, dir) => f.status === 'added' || f.status === 'copied' || (f.status === 'renamed' && !dir.test(f.previous_filename ?? ''))

/**
 * A unified-diff patch (GitHub's `patch`: hunks only) as hunks: `lines` is the new file's view (context and added lines,
 * as { line, text, added }), `old` the old file's view ({ text, removed }), `added` ([{ line, text }]), `removed` ([text]).
 */
export function parsePatch(patch) {
  const hunks = []
  let hunk = null
  let next = 0
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) { hunk = { lines: [], old: [], added: [], removed: [] }; hunks.push(hunk); next = Number(h[1]); continue }
    if (!hunk) continue
    const text = raw.slice(1)
    if (raw.startsWith('+')) {
      hunk.added.push({ line: next, text })
      hunk.lines.push({ line: next++, text, added: true })
    } else if (raw.startsWith('-')) {
      hunk.removed.push(text)
      hunk.old.push({ text, removed: true })
    } else if (!raw.startsWith('\\')) {
      hunk.lines.push({ line: next++, text, added: false })
      hunk.old.push({ text, removed: false })
    }
  }
  return hunks
}

// ---- A small expression reader --------------------------------------------------------------------------------------

/** Skips a string or template starting at text[i]; returns the index of its closing quote, or -1 when it doesn't close. */
function skipString(text, i) {
  const q = text[i]
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') { j++; continue }
    if (text[j] === q) return j
    if (q === '`' && text[j] === '$' && text[j + 1] === '{') {
      const end = skipExpr(text, j + 2, '}')
      if (end < 0) return -1
      j = end
      continue
    }
    if (q !== '`' && text[j] === '\n') return -1
  }
  return -1
}

/** Reads from text[i] to the bracket `close` at depth 0; returns its index, or -1 (no close, or a comment or regex). */
function skipExpr(text, i, close) {
  let depth = 0
  for (let j = i; j < text.length; j++) {
    const c = text[j]
    if (c === "'" || c === '"' || c === '`') {
      const end = skipString(text, j)
      if (end < 0) return -1
      j = end
    } else if (c === '/') return -1
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) {
      if (depth === 0) return c === close ? j : -1
      depth--
    }
  }
  return -1
}

/**
 * The top-level arguments of a call whose `(` is at text[open], as trimmed source strings; or { unsure } when the call
 * doesn't close in the text given or holds something the reader won't guess at (a comment or a regex).
 */
export function callArgs(text, open) {
  const end = skipExpr(text, open + 1, ')')
  if (end < 0) return { unsure: text.slice(open).includes('/') ? 'a comment or regex in its arguments' : "its arguments don't close where the diff shows them" }
  const args = []
  let depth = 0
  let start = open + 1
  for (let j = open + 1; j < end; j++) {
    const c = text[j]
    if (c === "'" || c === '"' || c === '`') j = skipString(text, j)
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) { args.push(text.slice(start, j).trim()); start = j + 1 }
  }
  // A trailing comma leaves no argument.
  const last = text.slice(start, end).trim()
  if (last) args.push(last)
  return { args }
}

const STRING_LITERAL = /^(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\$]|\$(?!\{))*`)$/
/** A literal: its value is fixed, so a condition made of one is no condition. */
const LITERAL = /^!*\s*(?:true|false|null|undefined|NaN|-?\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\$]|\$(?!\{))*`|\[\s*\]|\{\s*\})$/
const isFunction = arg => /^(?:async\b|function\b)/.test(arg) || /^(?:\([^]*?\)|[\w$]+)\s*=>/.test(arg)

// ---- Skips ----------------------------------------------------------------------------------------------------------
// A skip that removes a test is check-weakening: a skipped, todo or expected-to-fail declaration (`test.skip('t', fn)`,
// `it.todo('t')`, `it.fails('t', fn)`, `it.skip.each(...)`), an unconditional call (`test.skip()`, `test.skip(true)`, any
// literal first argument, `it.skipIf(1)`, `it.runIf(false)`), and a skip picked by a literal condition
// (`(true ? test.skip : test)`). A conditional skip is not: a first argument that isn't a literal (an identifier, a call,
// a negation, a Playwright callback), whatever the reason after it, and a test picked by a real condition
// (`(cond ? test : test.skip)('t', fn)`). Only `test`, `it` and `describe` chains count (`tour.skip()` is app code).
// A condition on the CI flag alone is no condition where the checks run: `test.skip(!!process.env.CI, ...)` skips on
// every CI run, so it's flagged, and so is one whose direction can't be read (`process.env.CI === 'true'`). The other
// way round (`test.skip(!process.env.CI, ...)`, which runs in CI) and a condition that reads anything else are fine.

const CHAIN = /(?<![\w$.])(test|it|describe)((?:\s*\.\s*[A-Za-z_$][\w$]*)+)/g
const SKIP_MEMBERS = new Set(['skip', 'fixme', 'fail', 'fails', 'todo'])
const IF_MEMBERS = new Set(['skipIf', 'runIf'])

function describeSkip(member) {
  if (member === 'todo') return 'a todo test (.todo)'
  if (member === 'fails' || member === 'fail') return `an expected-to-fail test (.${member})`
  return `a skipped test or suite (.${member})`
}

const CI_FLAG = /\bprocess\.env\.(?:CI|GITHUB_ACTIONS)\b|\bprocess\.env\[\s*(['"])(?:CI|GITHUB_ACTIONS)\1\s*\]/g
const CI_FLAG_ALONE = /^(!*)(?:Boolean)?\(*(?:process\.env\.(?:CI|GITHUB_ACTIONS)|process\.env\[(['"])(?:CI|GITHUB_ACTIONS)\2\])\)*$/

/**
 * How a condition that reads only the CI flag turns out in CI: 'true', 'false', or 'unsure' when its direction can't be
 * read. null when the condition reads anything else (or doesn't read the flag).
 */
function inCi(cond) {
  if (!cond.match(CI_FLAG)) return null
  const rest = cond.replace(CI_FLAG, '').replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '').replace(/\b(?:true|false|null|undefined|Boolean|typeof)\b|\d+/g, '')
  if (/[\w$]/.test(rest)) return null
  const alone = CI_FLAG_ALONE.exec(cond.replace(/\s+/g, ''))
  if (!alone) return 'unsure'
  return alone[1].length % 2 === 0 ? 'true' : 'false'
}

/** Why a skip on the CI flag alone removes the test from CI, or null. `skipsWhen`: the condition's value that skips. */
function ciSkip(cond, skipsWhen, name, picked = false) {
  const ci = inCi(cond)
  if (!ci) return null
  if (ci === 'unsure') return `a ${name} ${picked ? 'picked ' : ''}on the CI flag alone (${cond}) (kept: can't tell which way it goes)`
  if (ci !== String(skipsWhen)) return null
  return picked ? `a ${name} always picked in CI (${cond})` : `a ${name} that always skips in CI (${cond})`
}

/** The condition before the `?` of the ternary a value sits in (the text after the last `(`, `=`, `,`, `;` or return). */
const ternaryCondition = before => before.slice(0, before.lastIndexOf('?')).replace(/^[^]*(?:[(=,;]|\breturn\b)/, '').trim()

// ---- Directives -----------------------------------------------------------------------------------------------------
// A lint disable or @ts-nocheck is live where it starts a comment, so naming one in a string or mid-sentence isn't
// check-weakening. Missing a live one is the worse mistake: a comment marker is dismissed only when it surely sits in a
// string, or behind the `//` of a whole-line comment.

const DIRECTIVE = /^(?:(?:oxlint|eslint)-disable|@ts-nocheck\b)/
/** What a string literal can follow. A backtick first on its line may be closing a template from above. */
const OPENS_STRING = /(?:[([{,=:+?|&]|=>|\breturn)$/
/** What can follow a string's closing quote. */
const AFTER_STRING = /^\s*(?:$|[)\]},;:+.?|&=!]|\/[/*]|(?:as|satisfies)\b)/

/** Whether text[at] surely sits in a string. A `/` outside one (a comment, a regex) or an odd quote leaves it unsure. */
function inString(text, at) {
  for (let i = 0; i < at; i++) {
    if (text[i] === '/') return false
    if (!'\'"`'.includes(text[i])) continue
    const before = text.slice(0, i).trimEnd()
    if (!OPENS_STRING.test(before) && (before || text[i] === '`')) return false
    const end = skipString(text, i)
    if (end < 0 || !AFTER_STRING.test(text.slice(end + 1))) return false
    if (end > at) return true
    i = end
  }
  return false
}

/** The live directive on an added line, or null. */
function directiveIn(text) {
  // The line's own start (a block comment opened above, or `#`), then each `//` and `/*`.
  const starts = [0]
  const first = text.trimStart()
  if (!first.startsWith('//') || first.includes('*/')) {
    for (const m of text.matchAll(/\/(?=[/*])/g)) if (!inString(text, m.index)) starts.push(m.index)
  }
  for (const at of starts) {
    const found = DIRECTIVE.exec(text.slice(at).replace(/^[\s/*#]*/, ''))
    if (found) return found[0]
  }
  return null
}

/**
 * Why the new-file line at view[i] weakens a check by skipping, or null. `view` is the hunk's new-file lines (context and
 * added), so a call that spans lines is read with the lines after it.
 */
export function skipIn(view, i) {
  const text = view[i].text
  const directive = directiveIn(text)
  if (directive) return directive === '@ts-nocheck' ? 'a @ts-nocheck' : 'a lint disable comment'
  for (const m of text.matchAll(CHAIN)) {
    const members = m[2].split('.').map(s => s.trim()).filter(Boolean)
    const at = members.findIndex(x => SKIP_MEMBERS.has(x) || IF_MEMBERS.has(x))
    if (at < 0) continue
    const member = members[at]
    const name = `.${member}`
    // `it.skip.each(...)`, `test.describe.skip.serial(...)`: a skipped declaration.
    if (at < members.length - 1) return describeSkip(member)
    const afterChain = m.index + m[0].length
    const rest = text.slice(afterChain)
    if (rest.trimStart().startsWith('(')) {
      // Read the call with the lines after it (up to 30), so arguments split over lines are seen whole.
      const joined = [text, ...view.slice(i + 1, i + 31).map(l => l.text)].join('\n')
      const call = callArgs(joined, afterChain + rest.indexOf('('))
      if (call.unsure) return `a ${name}( call (kept: ${call.unsure}, so it can't be read as conditional)`
      const [first, ...others] = call.args
      if (IF_MEMBERS.has(member)) {
        if (first === undefined || LITERAL.test(first)) return `a ${name}( with a literal condition (${first ?? 'none'})`
        const ci = ciSkip(first, member === 'skipIf', `${name}(`)
        if (ci) return ci
        continue
      }
      if (first === undefined) return `an unconditional skip (${name}())`
      if (first === '...') return `a ${name}( with its first argument left out (kept: can't tell it's conditional)`
      // A string title, a template with ${} included (a string is never a condition), declares a test.
      if (STRING_LITERAL.test(first) || first.startsWith('`')) return describeSkip(member)
      if (LITERAL.test(first)) return `an unconditional skip (${name}(${first}))`
      // A condition takes one reason at most; more arguments, or a function after the first, declare a test.
      if (!isFunction(first) && (others.length > 1 || others.some(isFunction))) return `${describeSkip(member)} whose title isn't a string literal`
      const ci = ciSkip(first, true, `${name}(`)
      if (ci) return ci
      continue
    }
    // A value: only a test picked by a real condition (`cond ? test : test.skip`) is conditional.
    const before = text.slice(0, m.index)
    if (/[?:]\s*$/.test(before) && before.includes('?')) {
      const cond = ternaryCondition(before)
      if (LITERAL.test(cond)) return `a ${name} picked by a literal condition (${cond})`
      // The skip sits after the `?` (picked when the condition is true) or after the `:` (picked when it's false).
      const ci = ciSkip(cond, /\?\s*$/.test(before), name, true)
      if (ci) return ci
      continue
    }
    return `a ${name} used as a value (kept: can't tell it's conditional)`
  }
  return null
}

// ---- Test declarations ----------------------------------------------------------------------------------------------
// `test(`, `it(` and `describe(`, with the chains that still declare one: `test.describe(`, `it.each(rows)(`,
// `test.prop([arb])(`, `describe.skipIf(cond)(`; and a property test under any import name (`fcTest.prop([arb])(`).
// Not `test.describe.configure(`, `test.setTimeout(` or `test.step(`.

const DECL = '(?:(?:test|it|describe)(?:\\s*\\.\\s*(?:describe|serial|parallel|concurrent|sequential|only|each|for|prop|skipIf|runIf))*|[A-Za-z_$][\\w$]*\\s*\\.\\s*prop)\\s*\\('
const TEST_DECL = new RegExp(`(?<![\\w$.])${DECL}`, 'g')
/** A line that begins a declaration (so not one in a comment or a string). */
const OPENS_DECL = new RegExp(`^\\s*${DECL}`)
const countDecls = lines => lines.reduce((n, text) => n + [...text.matchAll(TEST_DECL)].length, 0)

/** A line that only closes brackets: a diff may show a new block's last line as context (it matched an older `})`). */
const ONLY_CLOSES = /^[\s)\]};,]*$/
/** What a regex literal can follow; a `/` after anything else is a division. */
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|void|await|yield))$/

/**
 * The index of the line on which the brackets opened from the start of view[j] are all closed again, or -1 when they
 * don't close in this hunk or the reader meets something it won't guess at (an unclosed string or regex). Strings,
 * templates (with their `${}`), comments and regex literals are skipped.
 */
function closesAt(view, j) {
  let depth = 0
  let comment = false
  let template = false
  /** The depths at which a template's `${` opened, innermost last. */
  const holes = []
  for (let k = j; k < view.length; k++) {
    const text = view[k].text
    for (let p = 0; p < text.length; p++) {
      const c = text[p]
      if (comment) { if (c === '*' && text[p + 1] === '/') { comment = false; p++ } continue }
      if (template) {
        if (c === '\\') p++
        else if (c === '`') template = false
        else if (c === '$' && text[p + 1] === '{') { holes.push(depth++); template = false; p++ }
        continue
      }
      if (c === '/' && text[p + 1] === '/') break
      if (c === '/' && text[p + 1] === '*') { comment = true; p++; continue }
      if (c === '`') { template = true; continue }
      if (c === "'" || c === '"' || c === '/') {
        if (c === '/' && !BEFORE_REGEX.test(text.slice(0, p).trimEnd())) continue
        // A string or a regex ends on its own line (a `/` inside a regex's [class] doesn't end it).
        let q = p + 1
        for (let inClass = false; q < text.length; q++) {
          if (text[q] === '\\') q++
          else if (c === '/' && text[q] === '[') inClass = true
          else if (c === '/' && text[q] === ']') inClass = false
          else if (text[q] === c && !inClass) break
        }
        if (q >= text.length) return -1
        p = q
        continue
      }
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) {
        if (--depth < 0) return -1
        if (c === '}' && holes.at(-1) === depth) { holes.pop(); template = true }
      }
    }
    if (depth === 0) return k
  }
  return -1
}

/**
 * Whether the added line at view[i] is surely part of a newly added test: an added line begins a declaration at or above
 * it, that declaration's brackets close at or below it, and every line of the block is added (bar a line that only
 * closes brackets). `view` is the hunk's new-file lines. So a declaration the diff doesn't show whole, or one dropped
 * above lines that were there before (a new suite around existing tests), is not taken as new.
 */
function inNewTest(view, i) {
  for (let j = i; j >= 0; j--) {
    if (!OPENS_DECL.test(view[j].text)) continue
    const end = closesAt(view, j)
    if (end >= i && view.slice(j, end + 1).every(l => l.added || ONLY_CLOSES.test(l.text))) return true
  }
  return false
}

// ---- Numeric settings -----------------------------------------------------------------------------------------------
// Adding or tightening a test is never check-weakening; loosening an existing one is. In check files only (tests, specs,
// e2e code, test folders, test, lint and type configs):
// - On a modified line (a removed and an added line in the same hunk with the same key or call): a raised timeout,
//   retries, retry, threshold, maxDiffPixels or maxDiffPixelRatio (by key suffix: testTimeout counts), a timeout set to 0
//   (no limit), a raised test.setTimeout, a lowered numRuns, and a changed value that can't be read.
// - On an added line with nothing removed to compare: retries or retry above 0, any maxDiffPixels, maxDiffPixelRatio or
//   threshold, a numRuns below 100 or unreadable, and any test.setTimeout or testInfo.setTimeout. An unreadable retries
//   or retry counts only in a test, it, describe or configure call, or in a call the hunk changes (`retry` is also a
//   field of product data here). An added `timeout:` key never counts (a new wait or assertion carries one).
// - Those added lines are let through only where the test is surely new: the file is new, or the line is part of a newly
//   added test (inNewTest) in a hunk that removes no declaration (a removed one may be the same test renamed or
//   re-indented) and no call of the same name. So a new test with `test.setTimeout(180_000)` or `numRuns: 30` never
//   counts, and `test.describe.configure({ retries: 2 })` dropped into an existing spec does.
// Values are read as numbers or products of numbers (`60 * 1000`, `60_000`). Product code (`MAX_INFRA_RETRIES = 3`, a
// busy_timeout) is not a check file and never counts.

const LOOSEN_KINDS = ['maxdiffpixelratio', 'maxdiffpixels', 'threshold', 'retries', 'retry', 'timeout', 'numruns']
const kindOf = key => LOOSEN_KINDS.find(k => key.toLowerCase().endsWith(k)) ?? null
/** Keys that are check-weakening as soon as they're added (exact names: `lowStockThreshold` in a fixture is not). */
const NEW_IS_LOOSER = new Set(['maxDiffPixels', 'maxDiffPixelRatio', 'threshold'])
const SETTING = /([A-Za-z_$][\w$]*)\s*(?::|(?<![=!<>])=(?![=>]))\s*/g
const SET_TIMEOUT = /(?<![\w$.])((?:test|testInfo)\.setTimeout)\s*\(/g
/** Calls whose `retries` or `retry` option is the test runner's: `it('x', { retry: 3 }, fn)`, `test.describe.configure(`. */
const RUNNER_CALL = /^(?:test|it|describe)(?:\.[\w$]+)*$/

/** A number, or a product of numbers; null when it can't be read. */
export function evaluate(expr) {
  const parts = expr.split('*').map(p => p.trim().replace(/^\((.*)\)$/, '$1').trim())
  if (!parts.every(p => /^\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(p))) return null
  return parts.reduce((a, p) => a * Number(p.replaceAll('_', '')), 1)
}
/** A value that is certainly not a number: a function, a string, a boolean, an object or array literal, a type. */
const notNumber = v => isFunction(v) || STRING_LITERAL.test(v) || /^(?:true|false|null|undefined)$/.test(v) || /^[[{]/.test(v) ||
  /^(?:number|string|boolean|bigint|unknown|any|never|void)\b/.test(v)

/** The call a position on a line sits inside (`toHaveScreenshot`, `fc.assert`), or null when it's in none on that line. */
function enclosingCall(text, pos) {
  let depth = 0
  for (let j = pos - 1; j >= 0; j--) {
    const c = text[j]
    if (')]}'.includes(c)) depth++
    else if ('([{'.includes(c)) {
      if (depth > 0) { depth--; continue }
      if (c !== '(') continue
      const name = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/.exec(text.slice(0, j))
      return name ? name[1].replace(/\s+/g, '') : null
    }
  }
  return null
}

/** Each loosening setting on a line, in order: [{ key, kind, raw, value, call }] (value null when it can't be read). */
function settings(line) {
  if (/^\s*(?:\*|\/\*|\/\/|#)/.test(line)) return []
  const text = line.replace(/(^|\s)\/\/.*$/, '$1')
  const out = []
  for (const m of text.matchAll(SETTING)) {
    const kind = kindOf(m[1])
    if (!kind) continue
    const start = m.index + m[0].length
    // The value runs to the next top-level , ; ) } ] or the end of the line.
    let depth = 0
    let j = start
    for (; j < text.length; j++) {
      const c = text[j]
      if (c === "'" || c === '"' || c === '`') { const e = skipString(text, j); if (e < 0) { j = text.length; break } j = e; continue }
      if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) { if (depth === 0) break; depth-- }
      else if ((c === ',' || c === ';') && depth === 0) break
    }
    const raw = text.slice(start, j).trim()
    if (!raw || notNumber(raw)) continue
    const value = evaluate(raw)
    // Options are passed as properties (`retries: n`); an assignment (`const retry = toolOf(...)`) counts only with a
    // number, since an unreadable one is a local variable, not a setting.
    if (value === null && !m[0].includes(':')) continue
    out.push({ key: m[1], kind, raw, value, call: enclosingCall(text, m.index) })
  }
  for (const m of text.matchAll(SET_TIMEOUT)) {
    const call = callArgs(text, m.index + m[0].length - 1)
    const raw = call.unsure ? '...' : (call.args[0] ?? '')
    out.push({ key: m[1], kind: 'timeout', raw, value: evaluate(raw), setTimeout: true })
  }
  return out
}

/** Why a setting on an added line, with nothing removed to compare, loosens a check; null when it doesn't. */
function addedLoosening(s, inChangedCall) {
  if (s.setTimeout) return `adds ${s.key}(${s.raw})`
  if (s.key === 'retries' || s.key === 'retry') {
    if (s.value !== null) return s.value > 0 ? `${s.key} raised from 0 to ${s.raw}` : null
    return inChangedCall || RUNNER_CALL.test(s.call ?? '') ? `adds ${s.key} with a value that can't be read (${s.raw})` : null
  }
  if (NEW_IS_LOOSER.has(s.key)) return `adds ${s.key}: ${s.raw}`
  if (s.key === 'numRuns' && (s.value === null || s.value < MIN_NUM_RUNS)) {
    return `adds numRuns: ${s.raw}, ${s.value === null ? "a value that can't be read" : `below ${MIN_NUM_RUNS}`}`
  }
  return null
}

/** The check-weakening items in one hunk of a check file: loosened numeric settings. `newFile`: the file is added. */
function loosenedIn(hunk, newFile) {
  const found = []
  const removed = new Map()
  for (const text of hunk.removed) for (const s of settings(text)) removed.set(s.key, [...(removed.get(s.key) ?? []), s])
  // A removed declaration may be an added one's old self (renamed, re-indented), so no added test here is surely new.
  const rewritesTests = countDecls(hunk.removed) > 0
  hunk.lines.forEach(({ line, text, added }, i) => {
    if (!added) return
    for (const s of settings(text)) {
      const was = removed.get(s.key)?.shift()
      const at = `(line ${line})`
      if (was) {
        if (was.raw === s.raw) continue
        if (s.value === null || was.value === null) { found.push(`check-weakening: ${s.key} changed to a value that can't be read (${s.raw}) ${at}`); continue }
        // A timeout of 0 is no limit at all, the loosest value there is.
        if (s.kind === 'timeout' && s.value === 0) { if (was.value !== 0) found.push(`check-weakening: ${s.key} changed from ${was.raw} to ${s.raw}, which is no limit ${at}`); continue }
        const loosened = s.kind === 'numruns' ? s.value < was.value : s.value > was.value
        if (loosened) found.push(`check-weakening: ${s.key} ${s.kind === 'numruns' ? 'lowered' : 'raised'} from ${was.raw} to ${s.raw} ${at}`)
        continue
      }
      // Added with nothing removed. The call it sits in on this line may be an existing one the hunk changes.
      const last = s.call?.split('.').at(-1).replaceAll('$', '\\$')
      const inChangedCall = Boolean(last) && hunk.removed.some(t => new RegExp(`(?<![\\w$])${last}\\s*\\(`).test(t))
      const why = addedLoosening(s, inChangedCall)
      if (!why || newFile) continue
      const inNew = !inChangedCall && inNewTest(hunk.lines, i)
      if (inNew && !rewritesTests) continue
      const note = inNew ? ' (kept: the hunk also removes a test, so this one may be that test rewritten)' : s.setTimeout ? ' outside a newly added test' : ''
      found.push(`check-weakening: ${why}${note} ${at}`)
    }
  })
  return found
}

// ---- Hosts ----------------------------------------------------------------------------------------------------------
// A host is a quoted string with a URL scheme, or a dotted name ending in a common top-level domain (dotted event names
// like 'egress.denied' and file names like './x.ts' are not hosts).
const TLDS = new Set(('com net org io dev app co ai cloud shop store me info biz xyz tech so sh gg ly to tv fm us uk ca au de fr nl eu jp in ' +
  'es it se ch no dk fi pl br mx nz ie be at pt site online page link run host email').split(' '))
const QUOTED = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g
const HOST = /^(?:(?:https?|wss?):\/\/)?(?:\*\.|\.)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z][a-z0-9-]{0,62}))(?::\d+)?(?:[/?#].*)?$/i
const HOST_LIST = /allowedHosts|\bhosts\b|HOSTS/

/** Slack Web API methods that end like a domain. Exact strings, so a URL or any other `.info` name is still a host. */
const SLACK_METHODS = new Set(['conversations.info', 'users.info', 'files.info'])

function hostOf(s) {
  if (SLACK_METHODS.has(s)) return null
  const m = HOST.exec(s)
  if (!m) return null
  if (!/^(?:https?|wss?):\/\//i.test(s) && !TLDS.has(m[2].toLowerCase())) return null
  return m[1].toLowerCase()
}

// ---- Packages and Dockerfiles ---------------------------------------------------------------------------------------

const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides']
const sortedJson = v => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))
const differs = (before, after, key) => sortedJson(before?.[key] ?? null) !== sortedJson(after?.[key] ?? null)

/** A package.json's Lane 4 reasons: its dependency blocks or its scripts (the lint, typecheck and test commands) changed. */
function packageChanges(f) {
  if (f.before === undefined || f.after === undefined) throw new Error(`${f.filename}: the package.json text (before and after) wasn't fetched`)
  let before, after
  try {
    before = f.before === null ? {} : JSON.parse(f.before)
    after = f.after === null ? {} : JSON.parse(f.after)
  } catch {
    return ['dependency change: a package.json that can\'t be read']
  }
  const reasons = []
  if (DEP_KEYS.some(k => differs(before, after, k))) reasons.push('dependency change')
  if (differs(before, after, 'scripts')) reasons.push('test or lint command change')
  return reasons
}

const INSTALLS = /\b(?:apt-get\s+(?:-\S+\s+)*install|apt\s+install|apk\s+(?:-\S+\s+)*add|npm\s+(?:ci|install|i)\b|pip3?\s+install|yarn\s+(?:add|install)|pnpm\s+(?:add|install|i)\b)/

/**
 * Whether a Dockerfile hunk view changes an instruction that installs packages. Lines joined by a trailing `\` are one
 * instruction; a changed line in an instruction that may have begun above the hunk can't be judged, so it's flagged.
 */
function dockerInstallChange(view, changed) {
  const instructions = []
  let inst = []
  for (const l of view) {
    inst.push(l)
    if (!/\\\s*$/.test(l.text)) { instructions.push(inst); inst = [] }
  }
  if (inst.length) instructions.push(inst)
  return instructions.some((ins, n) => {
    if (!ins.some(l => l[changed])) return false
    if (INSTALLS.test(ins.map(l => l.text).join('\n'))) return true
    return n === 0 && /^\s/.test(ins[0].text) && !/^\s*(?:#|$)/.test(ins[0].text)
  })
}

// ---- One file -------------------------------------------------------------------------------------------------------

// Files the API may give no patch for that can't hide a check-weakening line: binaries, and data or prose (eval results).
const UNSCANNED_OK = /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|pdf|zip|gz|mp4|webm|mov|wasm|json|jsonl|ndjson|csv|txt|md|svg)$/i

/**
 * The inventory job's declared removals (app/scripts/test-inventory.mjs `removed`): the first file, and the folder where
 * each change adds a file of its own, so two changes never edit the same lines.
 */
export const TEST_REMOVALS = 'app/test-removals.txt'
export const TEST_REMOVALS_DIR = 'app/test-removals/'
/** What ci.yml's inventory job and pre-push.mjs read added lines from. Every file under the folder counts, whatever its name. */
export const REMOVALS_PATHS = [TEST_REMOVALS, TEST_REMOVALS_DIR]
/** Any path git reads for those two: were the first file's name a folder, git would read the files in it too. */
export const isRemovalsFile = path => path === TEST_REMOVALS || path.startsWith(`${TEST_REMOVALS}/`) || path.startsWith(TEST_REMOVALS_DIR)
/** The ways a removals file can change whose patch shows every line CI reads as added. */
const READ_WHOLE = new Set(['added', 'modified', 'removed'])

/** The added lines of a patch that declare a removal (not a comment or a blank line), as { line, text }. */
const declarationLines = hunks => hunks.flatMap(h => h.added).filter(({ text }) => text.trim() && !text.trim().startsWith('#'))

/** The declarations a PR adds, in every removals file it touches, as { path, line, text }. */
const addedDeclarations = files => files.filter(f => isRemovalsFile(f.filename) && typeof f.patch === 'string')
  .flatMap(f => declarationLines(parsePatch(f.patch)).map(l => ({ ...l, path: f.filename })))

/**
 * The test files that the declarations a PR adds name and that the PR changes in place: run.mjs reads each at the merge
 * base and at the head (as `sources`), and renames.mjs pairs a removed test with a renamed one there.
 */
export function renameSourcePaths(files) {
  const modified = new Set(files.filter(f => f.status === 'modified').map(f => f.filename))
  return [...new Set(addedDeclarations(files).map(l => declaredTest(l.text).path).filter(p => p && modified.has(p)))]
}

/**
 * Each removals file's verdicts (renames.mjs), by its path. Every added line of the PR is judged in one pass: judged file
 * by file, one renamed test would pair with a removal declared in each.
 */
function removalVerdicts(files, sources) {
  const lines = addedDeclarations(files)
  const byPath = new Map()
  renameVerdicts(lines, sources).forEach((v, i) => byPath.set(lines[i].path, [...(byPath.get(lines[i].path) ?? []), v]))
  return byPath
}

/**
 * The verdicts for the lines added since an approved head, judged with the PR's other lines and after them. Judged
 * alone, or first, a removal declared after the approval would pair with the renamed test an approved line had taken,
 * wherever in its file, or in which file, the new line was put.
 */
function carriedVerdicts(deltaFiles, files, sources) {
  const same = (a, b) => a.path === b.path && a.line === b.line && a.text === b.text
  const since = addedDeclarations(deltaFiles)
  const own = addedDeclarations(files)
  const ordered = [...own.filter(l => !since.some(s => same(s, l))), ...own.filter(l => since.some(s => same(s, l)))]
  const verdicts = renameVerdicts(ordered, sources)
  const byPath = new Map()
  for (const l of since) {
    const at = ordered.findIndex(o => same(o, l))
    byPath.set(l.path, [...(byPath.get(l.path) ?? []), at < 0 ? { line: l.line, why: "it isn't among the lines the PR's own diff adds, so it can't be judged with them" } : verdicts[at]])
  }
  return byPath
}

/**
 * One file's items: { lane4: [reason], lane3: bool, ledger: [reason], renamed: [note], tests: { removed, added } }.
 * `verdicts`: see removalVerdicts.
 */
function scanFile(f, verdicts) {
  const lane4 = []
  const ledger = []
  const renamed = []
  const paths = [f.filename, f.previous_filename].filter(Boolean)
  for (const path of paths) {
    for (const [re, reason] of LANE4_PATHS) if (re.test(path)) { lane4.push(reason); break }
  }
  // Existing check scripts: a change, a deletion, or a move away. New files in a scripts folder (outside sandbox/) aren't.
  if ((SCRIPTS.test(f.filename) && !isNew(f, SCRIPTS)) || (f.previous_filename && SCRIPTS.test(f.previous_filename))) {
    lane4.push('the referee: an existing check script')
  }
  // A deleted test, or a test renamed into a name that isn't one.
  if ((f.status === 'removed' && isTestFile(f.filename)) || (f.status === 'renamed' && isTestFile(f.previous_filename ?? '') && !isTestFile(f.filename))) {
    lane4.push('check-weakening: deletes a test file')
  }
  if (PACKAGE_JSON.test(f.filename) && !f.filename.includes('node_modules/')) lane4.push(...packageChanges(f))
  // Migrations are forward-only: a new file is a ledger item, a change to an existing one is Lane 4.
  if (MIGRATIONS.test(f.filename) || (f.previous_filename && MIGRATIONS.test(f.previous_filename))) {
    if (MIGRATIONS.test(f.filename) && isNew(f, MIGRATIONS)) ledger.push('new migration')
    else lane4.push('irreversible: changes or removes an existing migration')
  }
  if (ROUTES.test(f.filename)) ledger.push('route or access-matrix change')
  const productCode = !isTestFile(f.filename) && !inTestingDir(f.filename)
  if (WRITE_OPS.test(f.filename) && productCode) ledger.push(isNew(f, WRITE_OPS) ? 'new write op' : 'write op change')

  const lane3 = paths.some(p => LANE3_PATHS.some(re => re.test(p)))
  const tests = { removed: 0, added: 0 }

  if (typeof f.patch === 'string') {
    const hunks = parsePatch(f.patch)
    const checkFile = isCheckFile(f.filename)
    for (const hunk of hunks) {
      hunk.lines.forEach((l, i) => {
        if (!l.added) return
        const why = skipIn(hunk.lines, i)
        if (why) lane4.push(`check-weakening: adds ${why} (line ${l.line})`)
      })
      if (checkFile) lane4.push(...loosenedIn(hunk, f.status === 'added'))
    }
    if (isTestFile(f.filename)) {
      tests.removed = countDecls(hunks.flatMap(h => h.removed))
      tests.added = countDecls(hunks.flatMap(h => h.added.map(a => a.text)))
    }
    if (MIGRATIONS.test(f.filename)) {
      for (const { line, text } of hunks.flatMap(h => h.added)) {
        if (!/^\s*--/.test(text) && /\b(?:DROP|RENAME|UPDATE|DELETE)\b/i.test(text)) lane4.push(`irreversible: non-additive migration (line ${line})`)
      }
    }
    if (EGRESS_CODE.test(f.filename) && !NEVER_FETCHES.test(f.filename) && productCode) {
      const hostsIn = lines => new Set(lines.flatMap(text => [...text.matchAll(QUOTED)].map(m => hostOf(m[2])).filter(Boolean)))
      const added = hostsIn(hunks.flatMap(h => h.added.map(a => a.text)))
      const removed = hostsIn(hunks.flatMap(h => h.removed))
      const fresh = [...added].filter(h => !removed.has(h)).sort()
      if (fresh.length) ledger.push(`adds an egress host: ${fresh.join(', ')}`)
      if (hunks.some(h => [...h.added.map(a => a.text), ...h.removed].some(t => HOST_LIST.test(t)))) ledger.push('changes a host list line (allowedHosts, hosts or HOSTS)')
    }
    // A declared test removal (ci.yml's inventory job lets each added line excuse removed test ids), unless the test
    // was only renamed in its own file: the same body under a new title (renames.mjs).
    for (const v of verdicts.get(f.filename) ?? []) {
      if (v.why) lane4.push(`check-weakening: declares a test removal in ${f.filename} (line ${v.line}): ${v.why}`)
      else renamed.push(`line ${v.line}: renamed to ${v.renamed}`)
    }
    if (DOCKERFILE.test(f.filename) && hunks.some(h => dockerInstallChange(h.lines, 'added') || dockerInstallChange(h.old, 'removed'))) {
      lane4.push('dependency change: a Dockerfile install line')
    }
  } else if (f.status !== 'removed' && (f.changes ?? 1) > 0 && (!UNSCANNED_OK.test(f.filename) || isRemovalsFile(f.filename))) {
    // A removals file is a .txt, but its added lines excuse removed tests: never let one through unread.
    lane4.push('no diff from the API to scan (too large): read it by hand')
  }
  // The API's patch for a moved or copied file holds only what changed from the file it came from (nothing, when it's the
  // same), and none for a file that only changed its kind (a file made a link), while ci.yml reads every line of a file
  // that's new at its path as a declaration. Any way of changing the API may name later is held the same.
  if (isRemovalsFile(f.filename) && !READ_WHOLE.has(f.status)) {
    lane4.push(`check-weakening: a file at a test removals path, where every line declares a removal, was ${f.status}, not added or edited: read it by hand`)
  }
  return { lane4: [...new Set(lane4)], lane3, ledger: [...new Set(ledger)], renamed, tests }
}

export const NET_LOSS_PATH = '(the PR\'s test files)'

/**
 * Every file's items, as { lane4: [{ path, reason }], lane3: [path], ledger: [{ path, reason }], renamed: [{ path, reason }] }.
 * `sources`: see renameSourcePaths. `verdicts`: see removalVerdicts.
 */
export function scan(files, sources = {}, verdicts = removalVerdicts(files, sources)) {
  const out = { lane4: [], lane3: [], ledger: [], renamed: [] }
  const tests = { removed: 0, added: 0 }
  for (const f of files) {
    const s = scanFile(f, verdicts)
    for (const reason of s.lane4) out.lane4.push({ path: f.filename, reason })
    for (const reason of s.renamed) out.renamed.push({ path: f.filename, reason })
    for (const reason of s.ledger) out.ledger.push({ path: f.filename, reason })
    if (s.lane3) out.lane3.push(f.filename)
    tests.removed += s.tests.removed
    tests.added += s.tests.added
  }
  if (tests.removed > tests.added) {
    out.lane4.push({ path: NET_LOSS_PATH, reason: `check-weakening: net loss of tests (${tests.removed} test, it or describe declarations removed, ${tests.added} added)` })
  }
  return out
}

// ---- Comments -------------------------------------------------------------------------------------------------------

/** Review states that stand: a dismissed review was withdrawn, and a pending one isn't submitted yet. */
const STANDING_REVIEWS = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'])

/**
 * The PR's notes whose lines can count, as { body, author_association, at }: its issue comments, and its reviews that
 * still stand. A dismissed review's "Gate check:" or "wasim-approved:" line counts no more.
 */
export function notes(issueComments, reviews) {
  return [...issueComments, ...reviews.filter(r => STANDING_REVIEWS.has(r.state))]
    .map(c => ({ body: c.body ?? '', author_association: c.author_association, login: c.user?.login ?? null, at: c.created_at ?? c.submitted_at ?? null }))
}

/** A comment line without leading list and emphasis marks; null for a quoted line (`>`), which never counts. */
const bare = line => (/^\s*>/.test(line) ? null : line.replace(/^[\s*_`-]+/, ''))
const commentLines = c => (c.body ?? '').split(/\r?\n/).map(bare).filter(l => l !== null)

/** The reviewer "Gate check:" lines: how many trusted comments say "on ledger", and whether any says "off ledger". */
export function gateChecks(comments) {
  let on = 0
  let off = false
  for (const c of comments) {
    if (!isTrusted(c)) continue
    const lines = commentLines(c)
    if (lines.some(l => /^Gate check:\s*off ledger\b/i.test(l))) off = true
    if (lines.some(l => /^Gate check:\s*on ledger\b/i.test(l))) on++
  }
  return { on, off }
}

/**
 * Why `sha` isn't a commit in the PR, or null when it is, read from GitHub's compare API (it has no 250-commit cap, unlike
 * the PR's commit list). In the PR means in the head's history (`approved...head` is ahead or identical) and not in the
 * base's (`base...approved` is ahead or diverged, not behind or identical). Fails closed: a compare that throws, or an
 * unexpected status, is a reason.
 * - head, base: the PR's head and base SHAs.
 * - status(from, to): the `status` of `GET repos/{repo}/compare/{from}...{to}`; it may throw.
 */
export function whyNotInPr(sha, { head, base, status }) {
  let toHead, fromBase
  try {
    toHead = sha === head ? 'identical' : status(sha, head)
    fromBase = status(base, sha)
  } catch (e) {
    return `GitHub couldn't compare it: ${String(e?.stderr || e?.message || e).trim().split('\n')[0]}`
  }
  if (toHead === 'behind' || toHead === 'diverged') return "it isn't in the head's history"
  if (toHead !== 'ahead' && toHead !== 'identical') return `comparing it with the head gave an unexpected status ${JSON.stringify(toHead)}`
  if (fromBase === 'behind' || fromBase === 'identical') return "it's already in the base branch"
  if (fromBase !== 'ahead' && fromBase !== 'diverged') return `comparing it with the base gave an unexpected status ${JSON.stringify(fromBase)}`
  return null
}

/**
 * The head Wasim approved: the SHA in the latest trusted PR comment or review line `wasim-approved: <40-hex sha>` made at
 * or after the label was last added. It must be a commit in the PR, and the base branch must not have changed since.
 * - labeledAt: when the label was last added (ISO), or null.
 * - comments: issue comments and reviews, as { body, author_association, at } (`at`: created or submitted, ISO).
 * - notInPr(sha): why the SHA isn't a commit in the PR, or null when it is (run.mjs passes whyNotInPr).
 * - baseChangedAt: when the PR's base branch was changed (ISO list).
 * Returns { sha }, { needsLine: true } or { problem }.
 */
export function approvedHead({ labeledAt, comments = [], notInPr, baseChangedAt = [] }) {
  if (!labeledAt) return { problem: `no record of when the ${APPROVAL_LABEL} label was added` }
  const at = Date.parse(labeledAt)
  if (baseChangedAt.some(t => Date.parse(t) > at)) return { problem: 'the base branch changed after the label was added' }
  let latest = null
  for (const c of comments) {
    if (!isTrusted(c) || !c.at || Date.parse(c.at) < at) continue
    for (const l of commentLines(c)) {
      const m = /^wasim-approved:\s*([0-9a-f]{40})(?![0-9a-z])/i.exec(l)
      if (m && (!latest || Date.parse(c.at) >= Date.parse(latest.at))) latest = { at: c.at, sha: m[1].toLowerCase() }
    }
  }
  if (!latest) return { needsLine: true }
  const why = notInPr(latest.sha)
  if (why !== null) return { problem: `the approved SHA ${latest.sha.slice(0, 12)} isn't a commit in this PR: ${why}` }
  return { sha: latest.sha }
}

const item = i => `${i.path}: ${i.reason}`

/**
 * The verdict for one PR.
 * - files: the PR's file list (see the header).
 * - labels: the PR's label names.
 * - comments: issue comments and reviews, as { body, author_association }.
 * - approvedDeltaFiles: when the label is on and a line names the approved head, the files changed since that head ([]
 *   when it is still the head); null otherwise. Only files the PR still changes count: any other file is as it is on
 *   the base (after a merge from main, main's own changes drop out).
 * - approvalNeedsLine: the label is on but no `wasim-approved: <sha>` line names the approved head.
 * - approvalProblem: why the approval can't stand (the base changed, the SHA isn't in the PR), or null.
 * - incomplete: why the file list is incomplete (too many files), or null.
 * - sources: the texts of the test files the PR's declared removals name, at the merge base and the head
 *   (renameSourcePaths); a line whose file isn't here stays Lane 4.
 */
export function classify({ files, labels = [], comments = [], approvedDeltaFiles = null, approvalNeedsLine = false, approvalProblem = null, incomplete = null, sources = {} }) {
  const found = scan(files, sources)
  const checks = gateChecks(comments)
  const lane4 = [...found.lane4]
  if (incomplete) lane4.push({ path: '(the PR)', reason: `file list incomplete: ${incomplete}` })
  const ledger = found.ledger
  if (checks.off) for (const l of ledger) lane4.push({ path: l.path, reason: `off the ledger: ${l.reason}` })

  const lane = lane4.length ? 'Lane 4' : found.lane3.length || ledger.length ? 'Lane 3' : 'Lane 1/2'
  const failures = []
  if (ledger.length && !checks.off && checks.on < GATE_CHECKS_NEEDED) {
    failures.push(`needs ${GATE_CHECKS_NEEDED} reviewer lines starting "Gate check: on ledger" (has ${checks.on}) for: ${ledger.map(item).join('; ')}`)
  }

  const labeled = labels.includes(APPROVAL_LABEL)
  let approval
  if (!lane4.length) approval = labeled ? 'not needed (label present)' : 'not needed'
  else if (!labeled) {
    approval = 'missing'
    failures.push(`needs Wasim's OK for the Lane 4 items: after his yes in chat, add the ${APPROVAL_LABEL} label, then a PR comment line \`${APPROVAL_LABEL}: <sha>\` naming the head he approved, quoting his yes`)
  } else if (approvalProblem) {
    approval = 'stale'
    failures.push(`approval is stale: ${approvalProblem}; ask Wasim again and re-add the label`)
  } else if (approvalNeedsLine || approvedDeltaFiles === null) {
    approval = 'no approved head named'
    failures.push(`add the line \`${APPROVAL_LABEL}: <sha>\` naming the approved head (in a PR comment made at or after the label)`)
  } else {
    const prPaths = new Set(files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean)))
    const since = approvedDeltaFiles.filter(f => prPaths.has(f.filename) || (f.previous_filename && prPaths.has(f.previous_filename)))
    const delta = scan(since, sources, carriedVerdicts(since, files, sources))
    const deltaLane4 = [...delta.lane4, ...(checks.off ? delta.ledger.map(l => ({ path: l.path, reason: `off the ledger: ${l.reason}` })) : [])]
    if (deltaLane4.length) {
      approval = 'stale'
      failures.push(`approval is stale: ${deltaLane4.map(item).join('; ')}; ask Wasim again and re-add the label`)
    } else approval = approvedDeltaFiles.length ? 'approved (carried over: no Lane 4 item since)' : 'approved'
  }
  return { lane, lane4, lane3: found.lane3, ledger, renamed: found.renamed, gateChecks: checks, approval, pass: failures.length === 0, failures }
}

/** The verdict as Markdown: for the job summary and the log. */
export function report(result, { pr, head, approvedSha } = {}) {
  const out = []
  out.push(`## gate: ${result.lane}, ${result.pass ? 'pass' : 'fail'}`)
  if (pr) out.push('', `PR #${pr}${head ? ` at \`${head.slice(0, 12)}\`` : ''}, judged by main's rules (app/scripts/gate/lanes.mjs).`)
  if (result.failures.length) {
    out.push('', '### Fails because')
    for (const f of result.failures) out.push(`- ${f}`)
  }
  out.push('', '### Lane 4 items (need Wasim\'s OK)')
  out.push(...(result.lane4.length ? result.lane4.map(i => `- \`${i.path}\`: ${i.reason}`) : ['- none']))
  out.push('', '### Ledger items (need 2 "Gate check: on ledger" lines)')
  out.push(...(result.ledger.length ? result.ledger.map(i => `- \`${i.path}\`: ${i.reason}`) : ['- none']))
  out.push(`- Gate check lines: ${result.gateChecks.on} on ledger${result.gateChecks.off ? ', and an "off ledger" line (ledger items are Lane 4)' : ''}`)
  const lane4Paths = new Set(result.lane4.map(i => i.path))
  const lane3Only = result.lane3.filter(p => !lane4Paths.has(p))
  if (result.renamed?.length) {
    out.push('', '### Declared removals that are only renames (the same body under a new title: not Lane 4)')
    out.push(...result.renamed.map(i => `- \`${i.path}\` ${i.reason}`))
  }
  out.push('', '### Lane 3 paths (not listed above)')
  out.push(...(lane3Only.length ? lane3Only.map(p => `- \`${p}\``) : ['- none']))
  out.push('', `### Approval (the ${APPROVAL_LABEL} label plus a \`${APPROVAL_LABEL}: <sha>\` line)`, `- ${result.approval}`)
  if (approvedSha) out.push(`- approved head: \`${approvedSha.slice(0, 12)}\``)
  return out.join('\n')
}
