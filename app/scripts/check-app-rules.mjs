// Inhouse's own token rules, on top of ui-base's scripts/check-tokens.mjs (which checks colors and token overrides).
// App-owned: ui-base's update leaves this file alone. It fails on:
//   1. Tailwind arbitrary values (`w-[330px]`, `bg-x/[4.5%]`, `[overflow-wrap:anywhere]`) in .ts and .tsx, except in
//      the base-owned shadcn components (src/components/ui/). Variants (`data-[state=open]:`, `[&_svg]:`, `has-[...]:`)
//      are fine;
//   2. inline `style` props in .tsx that carry a literal (a number, a quoted string, a var(--...)), also as a fallback
//      (`?? 20`, `|| 20`, `&& 20`) or a ternary branch. Values computed at runtime (a bar's height from data, a
//      position from state) are fine.
//   3. fixed waits in the E2E specs (e2e/**/*.ts): `waitForTimeout(`, any `setTimeout` or `setInterval` (a promise
//      holding one, an alias, `promisify`), the `timers` module in any form, `scheduler.wait(`, `Atomics.wait`. Wait
//      for a condition (an `expect` or `expect.poll`), or move time with the Clock API (`page.clock.install()`,
//      `page.clock.runFor(ms)`). `test.setTimeout(` and `page.clock.*` are fine. No allow list.
//   4. the mock's storage keys, sample data and module in the E2E specs: any `inhouse.demo.` key, the UI session key or the theme key (`inhouse.theme`), any
//      `sample-data` or `@sample` reference, and the mock module (`agent/mock`), in e2e/ outside e2e/support/. Specs read
//      names and seed or read back state through `fx` (e2e/support/fx.ts). A literal guard, not a wall (see the rule's
//      code); build-support/check-app-rules.test.ts runs it on the probes in scripts/check-app-rules-probes/.
//   5. wall-clock reads in unit tests: `performance.now()`, `process.hrtime`, or an elapsed time taken from `Date.now()`
//      (`Date.now() - started` or `ended - started`, where each name was set from `Date.now()`), in a test file or a
//      `testing/` folder of any suite (UNIT_DIRS below: the app's, the hub's, the runner's, the evals'). A CI runner is slower and busier than a laptop, so a limit in milliseconds fails
//      there on code that hasn't changed: hold the work as a count, or time it in the deep tier through
//      shared/testing/wall-clock.ts. A timestamp (`nowMs: Date.now()`) and fake time (`vi.setSystemTime`) are fine.
//      Exceptions are the `wallClock` list in the allow file, each with a reason.
// Exceptions live in scripts/check-app-rules.allow.json, each with a reason. An entry nothing uses fails too.
// Run: npm run lint:tokens (part of npm run lint).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// Optional arguments: the src/ folder to check (default: this app's src/) and the e2e/ folder (default: this app's e2e/;
// the probe test points it at a probe folder).
const root = process.argv[2] ? process.argv[2].replace(/\/?$/, '/') : new URL('../src/', import.meta.url).pathname
const allow = JSON.parse(readFileSync(new URL('./check-app-rules.allow.json', import.meta.url), 'utf8'))
const problems = []
for (const e of [...allow.files, ...allow.classes]) if (!e.reason?.trim()) problems.push(`check-app-rules.allow.json: ${e.path ?? e.class} has no reason`)
// Content art (a picture rather than UI): skipped by both rules. Counts the hits each entry stands in for.
const ALLOWED = new Map(allow.files.map(e => [e.path, 0]))
// Exact arbitrary class strings that can't be a token or a scale step.
const ALLOWED_CLASSES = new Map(allow.classes.map(e => [e.class, 0]))
// Base-owned shadcn components: kept close to upstream, so their arbitrary values stay.
const BASE = 'components/ui/'

const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : [])

// ---------- arbitrary values ----------
// Each [...] group in a line (nested brackets kept together) is a variant when a `:` follows it (`data-[x]:`,
// `[&_svg]:`, `group-data-[x]/name:`), an arbitrary value after `-` or `/` (`w-[3px]`, `bg-x/[4.5%]`), and an
// arbitrary property when it holds `prop:value` with no spaces (`[overflow-wrap:anywhere]`).
const CLASS_EDGE = /[\s'"`{}()]/
const arbitrary = line => {
  const found = []
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '[') continue
    let d = 0, j = i
    for (; j < line.length; j++) { if (line[j] === '[') d++; else if (line[j] === ']' && --d === 0) break }
    if (j >= line.length) break
    const inner = line.slice(i + 1, j), before = line[i - 1] ?? ' ', after = line.slice(j + 1)
    const isVariant = /^(?:\/[\w-]+)?:/.test(after)
    const isValue = (before === '-' || before === '/') && /[a-z0-9]/i.test(line[i - 2] ?? '')
    const isProperty = (CLASS_EDGE.test(before) || before === ':') && /^-{0,2}[a-z][a-z-]*:[^\s]+$/.test(inner)
    if (!isVariant && (isValue || isProperty)) {
      let a = i, b = j + 1
      while (a > 0 && !CLASS_EDGE.test(line[a - 1])) a--
      while (b < line.length && !CLASS_EDGE.test(line[b])) b++
      found.push(line.slice(a, b))
    }
    i = j
  }
  return found
}

// ---------- inline styles ----------
// Splits `src` at top-level occurrences of the characters in `seps`, skipping strings, templates and brackets.
const splitTop = (src, seps) => {
  const parts = []; let depth = 0, quote = null, start = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (depth === 0 && seps.includes(c)) { parts.push([src.slice(start, i), start]); start = i + 1 }
  }
  parts.push([src.slice(start), start])
  return parts
}
const LITERAL = /^(?:-?\d[\d.]*|'[^']*'|"[^"]*"|`[^`$]*`)$/
// Splits `src` at top-level `op` (a `?` that is not `??` or `?.`).
const splitOp = (src, op) => {
  const parts = []; let depth = 0, quote = null, start = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (depth === 0 && src.startsWith(op, i) && !(op === '?' && (src[i + 1] === '?' || src[i + 1] === '.' || src[i - 1] === '?'))) {
      parts.push(src.slice(start, i)); start = i + op.length; i += op.length - 1
    }
  }
  parts.push(src.slice(start))
  return parts
}
// A style value carries a literal when it is one, holds a var(--...), or picks between branches (ternaries, nested too)
// or falls back (`??`, `||`, `&&`) to one.
const carriesLiteral = value => {
  let v = value.trim()
  if (LITERAL.test(v) || v.includes('var(--')) return true
  // A value wrapped in one pair of parentheses: look inside.
  if (v.startsWith('(') && v.endsWith(')') && splitOp(v, '?').length === 1 && !splitOp(v, '||')[1] && !splitOp(v, '??')[1]) {
    let d = 0
    for (let i = 0; i < v.length; i++) { if (v[i] === '(') d++; else if (v[i] === ')' && --d === 0 && i < v.length - 1) { d = -1; break } }
    if (d === 0) return carriesLiteral(v.slice(1, -1))
  }
  const q = splitOp(v, '?')
  if (q.length > 1) return splitOp(q.slice(1).join('?'), ':').some(carriesLiteral)
  for (const op of ['||', '??', '&&']) {
    const parts = splitOp(v, op)
    if (parts.length > 1) return parts.slice(1).some(carriesLiteral)
  }
  return false
}
const inlineStyles = text => {
  const found = []
  for (const m of text.matchAll(/\bstyle(?:=\{\{|:\s*\{)/g)) {
    const open = m.index + m[0].length - 1
    let d = 0, k = open
    for (; k < text.length; k++) { if (text[k] === '{') d++; else if (text[k] === '}' && --d === 0) break }
    const body = text.slice(open + 1, k)
    for (const [prop, at] of splitTop(body, ',')) {
      const p = prop.trim()
      if (!p || p.startsWith('...')) continue
      const colon = splitTop(p, ':')
      if (colon.length < 2) continue
      if (carriesLiteral(colon.slice(1).map(c => c[0]).join(':'))) {
        const index = open + 1 + at + prop.indexOf(p)
        found.push([text.slice(0, index).split('\n').length, p])
      }
    }
  }
  return found
}

const hits = { arbitrary: [], style: [] }
for (const file of walk(root)) {
  const rel = relative(root, file)
  const text = readFileSync(file, 'utf8')
  const found = { arbitrary: [], style: [] }
  text.split('\n').forEach((line, i) => {
    if (rel.startsWith(BASE) || /^\s*(\/\/|\*|\/\*)/.test(line)) return
    for (const c of arbitrary(line)) {
      // A use inside an allowed file is covered by the file's entry: it doesn't keep a class entry alive.
      if (ALLOWED_CLASSES.has(c)) { if (!ALLOWED.has(rel)) ALLOWED_CLASSES.set(c, ALLOWED_CLASSES.get(c) + 1) }
      else found.arbitrary.push(`src/${rel}:${i + 1}  ${c}`)
    }
  })
  if (rel.endsWith('.tsx')) for (const [ln, p] of inlineStyles(text)) found.style.push(`src/${rel}:${ln}  style ${p.replace(/\s+/g, ' ')}`)
  if (ALLOWED.has(rel)) { ALLOWED.set(rel, found.arbitrary.length + found.style.length); continue }
  hits.arbitrary.push(...found.arbitrary)
  hits.style.push(...found.style)
}
for (const [path, n] of ALLOWED) {
  if (!existsSync(join(root, path))) problems.push(`check-app-rules.allow.json: ${path} doesn't exist; remove it`)
  else if (!n) problems.push(`check-app-rules.allow.json: ${path} breaks neither rule; remove it`)
}
for (const [c, n] of ALLOWED_CLASSES) if (!n) problems.push(`check-app-rules.allow.json: ${c} is not used anywhere; remove it`)

// ---------- fixed waits in e2e ----------
const e2eDir = process.argv[3] ? process.argv[3].replace(/\/?$/, '/') : new URL('../e2e/', import.meta.url).pathname
const waits = []
// Blanks comments (keeping newlines, so line numbers stay right). Regex literals (after `( , = : [ ! & | ? { } ;`,
// `return` or at the start) are skipped to their closing `/` so quotes inside them don't open a string; '...' and "..."
// end at a newline. With blank=true the contents of strings and regex literals are blanked too (quotes kept).
const stripComments = (src, blank = false) => {
  let out = '', quote = null, last = ''
  const put = (s, keep) => { out += keep || !blank ? s : s.replace(/[^\n]/g, ' '); }
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (quote) {
      if (c === '\\') { put(c + (src[++i] ?? '')); continue }
      if (c === quote || (c === '\n' && quote !== '`')) { quote = null; out += c; last = c; continue }
      put(c); continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; last = c }
    else if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; i-- }
    else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2), stop = end < 0 ? src.length : end + 2
      out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop - 1
    } else if (c === '/' && (last === '' || '(,=:[!&|?{};'.includes(last) || out.trimEnd().endsWith('=>') || /(?:^|[^\w$.])return$/.test(out.trimEnd()))) {
      let j = i + 1, cls = false
      for (; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') j++
        else if (src[j] === '[') cls = true
        else if (src[j] === ']') cls = false
        else if (src[j] === '/' && !cls) break
      }
      put(src.slice(i, j + 1)); i = j; last = '/'
    } else { out += c; if (!/\s/.test(c)) last = c }
  }
  return out
}
// Timers outside the test's own timeout: any setTimeout or setInterval (called, aliased, promisified, handed to a
// promise) except `test.setTimeout(...)` and `page.clock.*`. Run on code with strings blanked.
const TIMERS = /(?<!\b(?:test|clock)\s*\.\s*)\bset(?:Timeout|Interval)\b/
// Run on code with strings kept (a module name is a string).
const FIXED_WAITS = [
  /\bwaitForTimeout\b/, // page.waitForTimeout(...) and page['waitForTimeout'](...)
  /['"`](?:node:)?timers(?:\/promises)?['"`]/, // the timers module in any form: import, import(), require()
  /\bscheduler\s*\.\s*wait\s*\(/,
  /\bAtomics\s*\.\s*wait\b/,
]
if (existsSync(e2eDir)) for (const file of walk(e2eDir)) {
  const text = readFileSync(file, 'utf8'), code = stripComments(text), lines = text.split('\n')
  const seen = new Set()
  const add = ln => {
    if (seen.has(ln)) return
    seen.add(ln)
    waits.push([`e2e/${relative(e2eDir, file)}`, ln, `e2e/${relative(e2eDir, file)}:${ln}  ${lines[ln - 1].trim()}`])
  }
  for (const re of FIXED_WAITS) for (const m of code.matchAll(new RegExp(re.source, re.flags + 'g'))) add(code.slice(0, m.index).split('\n').length)
  const blanked = stripComments(text, true)
  for (const m of blanked.matchAll(new RegExp(TIMERS.source, 'g'))) add(blanked.slice(0, m.index).split('\n').length)
}
waits.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1]))
for (let i = 0; i < waits.length; i++) waits[i] = waits[i][2]

// ---------- mock storage keys, sample data and the mock module in e2e ----------
// Only e2e/support/ (the fixtures layer) may name the mock's storage keys or import its sample data or its module.
// A literal guard, not a wall: a key built from pieces ('inhouse.' + 'demo.') or a path assembled at run time gets past it,
// and review covers that. Every app key in a spec goes through `fx`, the theme preference (`inhouse.theme`) too: seed it
// with `fx.seed({ theme })`, change it mid-test with `fx.setTheme(theme)`.
const seam = []
// An app-owned storage key (`inhouse.demo.`, `inhouse.ui.`, `inhouse.crash.`, `inhouse.preload-reload`, `inhouse.theme`), the
// sample data in any form (`sample-data` with or without a slash, the `@sample` alias) or the mock module (`agent/mock`,
// any extension, or the `@client` alias, its entry point).
const SEAM_HIT = /inhouse\.(?:demo|ui|crash)\.|inhouse\.theme\b|inhouse\.preload-reload|sample-data|@sample|@client|agent\/mock\b/
if (existsSync(e2eDir)) for (const file of walk(e2eDir)) {
  const rel = `e2e/${relative(e2eDir, file)}`
  if (rel.startsWith('e2e/support/')) continue
  const lines = stripComments(readFileSync(file, 'utf8'), false).split('\n')
  const found = lines.flatMap((line, i) => SEAM_HIT.test(line) ? [`${rel}:${i + 1}  ${line.trim()}`] : [])
  seam.push(...found)
}
// The sample-data read helper is for the sample data's own spec only: any other spec must get names through `fx`, so
// it still works against a real client that has no sample data.
if (existsSync(e2eDir)) for (const file of walk(e2eDir)) {
  const rel = `e2e/${relative(e2eDir, file)}`
  if (rel === 'e2e/sample-data.spec.ts' || rel.startsWith('e2e/support/')) continue
  if (/support\/sample-reads/.test(readFileSync(file, 'utf8'))) problems.push(`${rel}: imports e2e/support/sample-reads, which only e2e/sample-data.spec.ts may use; get names through \`fx\``)
}

// ---------- wall-clock reads in unit tests ----------
// A literal guard, not a proof: it finds `performance.now(`, `process.hrtime`, and `Date.now()` or a name set from it
// minus another such name. Known gaps: `new Date().getTime()`, `Date.now() - this.start`, and a deadline compare
// (`Date.now() < t0 + n`). An allow-list entry exempts its whole file.
// The folder holding the suites' folders: this app, plus a probe folder read as part of it when the probe
// test names one (so the allow list's entries still exist).
const unitRoot = new URL('../', import.meta.url).pathname
const unitRoots = [unitRoot, ...(process.argv[4] ? [process.argv[4].replace(/\/?$/, '/')] : [])]
const UNIT_DIRS = ['shared', 'server', 'hub', 'src', 'runner', 'evals', 'ops', 'scripts', 'build-support', 'e2e/support', 'connector-kit', 'test']
const ALLOWED_CLOCK = new Map((allow.wallClock ?? []).map(e => [e.path, 0]))
for (const e of allow.wallClock ?? []) if (!e.reason?.trim()) problems.push(`check-app-rules.allow.json: ${e.path} has no reason`)
const walkAll = d => readdirSync(d, { withFileTypes: true }).flatMap(e =>
  e.name === 'node_modules' || e.name === 'check-app-rules-probes' ? [] : e.isDirectory() ? walkAll(join(d, e.name)) : /\.(?:tsx?|mjs)$/.test(e.name) ? [join(d, e.name)] : [])
/** Every regex metacharacter escaped, the backslash first among them. */
const escapeRegExp = s => s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
const isTestCode = rel => /\.test\.(?:tsx?|mjs)$/.test(rel) || /(?:^|\/)testing\//.test(rel)
const clock = []
for (const base of unitRoots) for (const dir of UNIT_DIRS) {
  if (!existsSync(join(base, dir))) continue
  for (const file of walkAll(join(base, dir))) {
    const rel = relative(base, file)
    if (!isTestCode(rel)) continue
    const text = readFileSync(file, 'utf8'), code = stripComments(text, true), lines = text.split('\n')
    const found = new Set()
    const lineOf = i => code.slice(0, i).split('\n').length
    for (const m of code.matchAll(/\bperformance\s*\.\s*now\s*\(|\bprocess\s*\.\s*hrtime\b/g)) found.add(lineOf(m.index))
    // An elapsed time: `Date.now() - name` or `other - name`, where each name was set from `Date.now()` in the same file.
    const starts = new Set([...code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*Date\s*\.\s*now\s*\(\s*\)/g)].map(m => m[1]))
    if (starts.size) {
      const names = [...starts].map(escapeRegExp).join('|')
      for (const m of code.matchAll(new RegExp(`(?:\\bDate\\s*\\.\\s*now\\s*\\(\\s*\\)|(?<![\\w$.])(?:${names}))\\s*-\\s*(?:${names})(?![\\w$])`, 'g'))) found.add(lineOf(m.index))
    }
    if (ALLOWED_CLOCK.has(rel)) { ALLOWED_CLOCK.set(rel, found.size); continue }
    for (const ln of [...found].sort((a, b) => a - b)) clock.push(`${rel}:${ln}  ${lines[ln - 1].trim()}`)
  }
}
for (const [path, n] of ALLOWED_CLOCK) {
  if (!existsSync(join(unitRoot, path))) problems.push(`check-app-rules.allow.json: ${path} doesn't exist; remove it`)
  else if (!n) problems.push(`check-app-rules.allow.json: ${path} reads no wall clock; remove it`)
}

const report = (list, msg) => { if (list.length) console.error(`${list.length} ${msg}\n${list.join('\n')}\n`) }
report(hits.arbitrary, 'arbitrary value(s). Use a scale step (w-82.5 = 330px) or an --app-* token in src/index.css:')
report(hits.style, 'inline style(s) with a literal. Use a class, or compute the value from data:')
report(waits, 'fixed wait(s) in e2e. Wait for a condition (expect, expect.poll) or use the Clock API (page.clock.install(), page.clock.runFor(ms)):')
report(seam, "storage key(s), sample-data or mock-module reference(s) in e2e outside e2e/support/. Go through `fx` (e2e/support/fx.ts):")
report(clock, 'wall-clock read(s) in unit tests. Hold the work as a count, or time it in the deep tier through shared/testing/wall-clock.ts:')
report(problems, 'allow-list problem(s):')
if (hits.arbitrary.length + hits.style.length + waits.length + seam.length + clock.length + problems.length) process.exit(1)
console.log('app rules: no arbitrary values (outside src/components/ui), literal inline styles, fixed waits or mock storage keys and sample data (outside e2e/support) in e2e, or wall-clock reads in unit tests')
